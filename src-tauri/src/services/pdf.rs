//! PDF inspection — metadata, page geometry, and outline extraction.
//!
//! Uses `lopdf` for structural reads. Rendering is deliberately *not* done
//! here: PDF.js owns rasterisation in the webview, and duplicating it in Rust
//! would mean shipping a second parser plus its fonts for no benefit.
//!
//! What this module owns is the data PDF.js cannot cheaply provide: the
//! document outline, exact page geometry, encryption state, and checksums for
//! duplicate detection.

use std::path::Path;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::errors::{AppError, AppResult};

/// Page geometry in PDF points (1/72 inch), after any inherited rotation.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct PageGeometry {
    pub page_number: u32,
    pub width: f32,
    pub height: f32,
    /// Clockwise rotation in degrees: 0, 90, 180, or 270.
    pub rotation: u32,
}

impl PageGeometry {
    /// The dimensions as displayed, i.e. with rotation applied.
    ///
    /// A 90°/270° rotation swaps the axes. Getting this wrong flips every
    /// landscape page, so it is derived rather than stored.
    pub fn display_size(&self) -> (f32, f32) {
        match self.rotation {
            90 | 270 => (self.height, self.width),
            _ => (self.width, self.height),
        }
    }

    /// The aspect ratio, width / height, as displayed.
    pub fn aspect_ratio(&self) -> f32 {
        let (w, h) = self.display_size();
        if h > 0.0 {
            w / h
        } else {
            0.0
        }
    }

    /// True when the displayed page is wider than it is tall.
    pub fn is_landscape(&self) -> bool {
        let (w, h) = self.display_size();
        w > h
    }
}

/// One entry in the document outline (table of contents).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OutlineEntry {
    pub title: String,
    /// 1-based page number this entry points at.
    pub page_number: u32,
    /// Nesting depth, 0 for top-level entries.
    pub level: u32,
}

/// Everything the library needs to know about a PDF at import time.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct PdfInfo {
    pub page_count: u32,
    pub title: Option<String>,
    pub author: Option<String>,
    pub subject: Option<String>,
    pub keywords: Option<String>,
    pub creator: Option<String>,
    pub producer: Option<String>,
    pub creation_date: Option<String>,
    pub modification_date: Option<String>,
    pub file_size: u64,
    /// Lowercase hex SHA-256 of the whole file; the duplicate-detection key.
    pub hash: String,
    /// PDF version as declared in the header, e.g. `"1.7"`.
    pub version: Option<String>,
    /// True when the file is encrypted and cannot be read without a password.
    pub encrypted: bool,
    pub pages: Vec<PageGeometry>,
}

/// Reads a metadata string out of a dictionary.
///
/// Accepts both `String` (the normal case) and `Name` objects, since some
/// producers emit `<< /Title /SomeName >>`. `Object::as_string` handles the
/// UTF-16BE BOM encoding that virtually every PDF metadata string uses.
///
/// Returns `None` for absent, non-textual, or blank values, so callers never
/// have to distinguish "missing" from "empty".
/// Decode a PDF string that carries a UTF-16 byte-order mark. Returns `None`
/// when there is no BOM or the remaining bytes are not whole code units.
fn decode_utf16_bom(bytes: &[u8]) -> Option<String> {
    let (big_endian, rest) = if bytes.starts_with(&[0xFE, 0xFF]) {
        (true, &bytes[2..])
    } else if bytes.starts_with(&[0xFF, 0xFE]) {
        (false, &bytes[2..])
    } else {
        return None;
    };
    if rest.len() % 2 != 0 {
        return None;
    }
    let units: Vec<u16> = rest
        .chunks_exact(2)
        .map(|pair| {
            if big_endian {
                u16::from_be_bytes([pair[0], pair[1]])
            } else {
                u16::from_le_bytes([pair[0], pair[1]])
            }
        })
        .collect();
    String::from_utf16(&units).ok()
}

fn string_field(dict: &lopdf::Dictionary, key: &[u8]) -> Option<String> {
    let value = dict.get(key).ok()?;

    let text = match value {
        lopdf::Object::String(bytes, _) => {
            let decoded = value.as_string().ok()?.into_owned();
            // Some producers mark a UTF-16 string with a BOM but lopdf still
            // hands back its raw bytes. The result is full of NULs and
            // replacement characters, which showed up as gibberish in the
            // contents panel. Decode the BOM form directly in that case.
            if decoded.contains('\0') || decoded.contains('\u{FFFD}') {
                decode_utf16_bom(bytes).unwrap_or(decoded)
            } else {
                decoded
            }
        }
        lopdf::Object::Name(bytes) => String::from_utf8_lossy(bytes).into_owned(),
        _ => return None,
    };

    let trimmed = text.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Reads a field from the document's trailer `/Info` dictionary.
fn info_field(doc: &lopdf::Document, key: &[u8]) -> Option<String> {
    let info = doc.trailer.get(b"Info").ok()?;
    let info = doc.get_object(as_object_id(info)?).ok()?;
    let info = info.as_dict().ok()?;
    string_field(info, key)
}

/// Reads the `/MediaBox` and `/Rotate` for one page, walking up the
/// inheritance chain because these are frequently set only on the page tree
/// root.
fn page_geometry(doc: &lopdf::Document, page_id: lopdf::ObjectId) -> Option<PageGeometry> {
    let mut media_box = None;
    let mut rotation = None;

    let mut current = Some(page_id);
    // Bounded walk: a malformed file could otherwise point the tree at itself.
    let mut hops = 0;
    while let Some(id) = current {
        let Ok(dict) = doc.get_dictionary(id) else {
            break;
        };

        if media_box.is_none() {
            media_box = resolve_array(doc, dict.get(b"MediaBox"));
        }
        if rotation.is_none() {
            rotation = dict
                .get(b"Rotate")
                .ok()
                .and_then(|o| o.as_i64().ok())
                .map(normalise_rotation);
        }

        if media_box.is_some() && rotation.is_some() {
            break;
        }
        current = dict.get(b"Parent").ok().and_then(as_object_id);
        hops += 1;
        if hops > 32 {
            break;
        }
    }

    let media_box = media_box?;
    let corners: Vec<f64> = media_box
        .iter()
        .filter_map(|o| {
            o.as_float()
                .ok()
                .map(|f| f as f64)
                .or_else(|| o.as_i64().ok().map(|i| i as f64))
        })
        .collect();
    if corners.len() < 4 {
        return None;
    }

    // Take the bounding box of all four corners rather than assuming
    // (0,0)-(w,h); PDFs are free to use any origin.
    let xs = [corners[0], corners[2]];
    let ys = [corners[1], corners[3]];
    let width = (xs[1] - xs[0]).abs() as f32;
    let height = (ys[1] - ys[0]).abs() as f32;

    Some(PageGeometry {
        page_number: 0,
        width,
        height,
        rotation: rotation.unwrap_or(0),
    })
}

/// Resolves a value that may be an indirect reference to an array.
fn resolve_array(
    doc: &lopdf::Document,
    value: Result<&lopdf::Object, lopdf::Error>,
) -> Option<Vec<lopdf::Object>> {
    let obj = value.ok()?;
    match obj {
        lopdf::Object::Array(a) => Some(a.clone()),
        lopdf::Object::Reference(id) => doc.get_object(*id).ok()?.as_array().ok().cloned(),
        _ => None,
    }
}

/// Extracts an object id from a possibly-indirect object.
fn as_object_id(obj: &lopdf::Object) -> Option<lopdf::ObjectId> {
    match obj {
        lopdf::Object::Reference(id) => Some(*id),
        _ => None,
    }
}

/// Reduces any declared `/Rotate` to one of 0/90/180/270.
///
/// Snaps to the nearest quadrant rather than rejecting off-axis values: real
/// producers emit values like 270.0 or -90, and a page that renders sideways is
/// worse than one rendered at a slightly-off angle.
fn normalise_rotation(raw: i64) -> u32 {
    let r = raw.rem_euclid(360);
    match r {
        0..=44 => 0,
        45..=134 => 90,
        135..=224 => 180,
        _ => 270,
    }
}

/// Reads the declared PDF version, e.g. `"1.7"`.
fn header_version(doc: &lopdf::Document) -> Option<String> {
    let version = doc.version.trim();
    if version.is_empty() {
        None
    } else {
        Some(version.to_string())
    }
}

/// Opens `path` and extracts its metadata, page geometry, and checksum.
///
/// # Errors
/// [`AppError::Pdf`] if the file cannot be read or is not a valid PDF;
/// [`AppError::Io`] if the file is missing.
pub fn inspect(path: &Path) -> AppResult<PdfInfo> {
    let bytes = std::fs::read(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            AppError::NotFound(path.display().to_string())
        } else {
            AppError::Io(e)
        }
    })?;

    // Hash the raw bytes: a duplicate is a byte-identical file, regardless of
    // what the metadata claims.
    let hash = hex::encode(Sha256::digest(&bytes));

    let doc = lopdf::Document::load_mem(&bytes)
        .map_err(|e| AppError::Pdf(format!("could not parse {}: {e}", path.display())))?;

    let page_ids: Vec<lopdf::ObjectId> = doc.get_pages().into_values().collect();

    let pages: Vec<PageGeometry> = page_ids
        .iter()
        .enumerate()
        .map(|(i, id)| {
            let mut geometry = page_geometry(&doc, *id).unwrap_or(PageGeometry {
                page_number: 0,
                // A4 is the overwhelmingly common fallback for a broken MediaBox,
                // and beats a zero-size page that renders as nothing at all.
                width: 595.0,
                height: 842.0,
                rotation: 0,
            });
            // PDF page numbering is 1-based throughout the app and the UI.
            geometry.page_number = (i + 1) as u32;
            geometry
        })
        .collect();

    Ok(PdfInfo {
        page_count: pages.len() as u32,
        title: info_field(&doc, b"Title"),
        author: info_field(&doc, b"Author"),
        subject: info_field(&doc, b"Subject"),
        keywords: info_field(&doc, b"Keywords"),
        creator: info_field(&doc, b"Creator"),
        producer: info_field(&doc, b"Producer"),
        creation_date: info_field(&doc, b"CreationDate"),
        modification_date: info_field(&doc, b"ModDate"),
        file_size: bytes.len() as u64,
        hash,
        version: header_version(&doc),
        encrypted: doc.is_encrypted(),
        pages,
    })
}

/// Extracts the document outline (table of contents).
///
/// Returns an empty vector when the document has no `/Outlines`, which is
/// common for scanned and generated files. The outline is walked iteratively
/// with an explicit stack: a malformed file can nest arbitrarily deep, and
/// recursion here would be a stack-overflow crash on hostile input.
pub fn outline(path: &Path) -> AppResult<Vec<OutlineEntry>> {
    let doc = lopdf::Document::load(path)
        .map_err(|e| AppError::Pdf(format!("could not parse {}: {e}", path.display())))?;

    let catalog = match doc.trailer.get(b"Root").ok().and_then(as_object_id) {
        Some(id) => id,
        None => return Ok(Vec::new()),
    };
    let Ok(cat) = doc.get_dictionary(catalog) else {
        return Ok(Vec::new());
    };
    let Some(outlines_id) = cat.get(b"Outlines").ok().and_then(as_object_id) else {
        return Ok(Vec::new());
    };
    let Ok(outlines) = doc.get_dictionary(outlines_id) else {
        return Ok(Vec::new());
    };

    // `get_pages` is already keyed by 1-based page number.
    let page_index: std::collections::HashMap<lopdf::ObjectId, u32> = doc
        .get_pages()
        .into_iter()
        .map(|(page_number, id)| (id, page_number))
        .collect();

    let first = outlines.get(b"First").ok().and_then(as_object_id);
    let Some(first) = first else {
        return Ok(Vec::new());
    };

    let mut entries = Vec::new();
    let mut stack: Vec<(lopdf::ObjectId, u32)> = vec![(first, 0)];
    let mut visited = std::collections::HashSet::new();
    let mut title_budget = 10_000usize;

    while let Some((id, level)) = stack.pop() {
        // Cycles in /Next or /First are malformed but trivially constructible.
        if !visited.insert(id) || title_budget == 0 {
            continue;
        }
        let Ok(node) = doc.get_dictionary(id) else {
            continue;
        };

        if let Some(title) = string_field(node, b"Title") {
            title_budget -= 1;
            let page = resolve_destination_page(&doc, node.get(b"Dest"), &page_index)
                .or_else(|| {
                    // `/A` action dictionaries carry the destination instead.
                    node.get(b"A")
                        .ok()
                        .and_then(as_object_id)
                        .and_then(|a| doc.get_object(a).ok())
                        .and_then(|a| a.as_dict().ok())
                        .and_then(|a| a.get(b"D").ok().cloned())
                        .and_then(|d| resolve_destination_page(&doc, Ok(&d), &page_index))
                })
                .unwrap_or(1);
            entries.push(OutlineEntry {
                title,
                page_number: page,
                level,
            });
        }

        // Depth-first, in document order. A stack pops last-pushed-first, so the
        // sibling link goes on *before* the child link: the child is then
        // popped first, and a chapter's whole subtree is emitted before the
        // next chapter.
        if let Some(next) = node.get(b"Next").ok().and_then(as_object_id) {
            stack.push((next, level));
        }
        if let Some(child) = node.get(b"First").ok().and_then(as_object_id) {
            stack.push((child, level + 1));
        }
    }

    // Already in document order from the depth-first walk; do not re-sort.
    // Sorting by level would hoist every top-level heading above the
    // subsections that belong to it.
    Ok(entries)
}

/// Resolves a `/Dest` array (or a named destination) to a 1-based page number.
fn resolve_destination_page(
    doc: &lopdf::Document,
    dest: Result<&lopdf::Object, lopdf::Error>,
    page_index: &std::collections::HashMap<lopdf::ObjectId, u32>,
) -> Option<u32> {
    let obj = dest.ok()?;
    let arr = match obj {
        lopdf::Object::Array(a) => a.clone(),
        lopdf::Object::Reference(id) => doc.get_object(*id).ok()?.as_array().ok()?.clone(),
        // Named destinations resolve through the /Dests name tree, which this
        // deliberately does not walk — fall back to page 1 rather than guess.
        _ => return None,
    };

    // The first element is the page; explicit page numbers appear as integers.
    let target = arr.first()?;
    match target {
        lopdf::Object::Reference(id) => page_index.get(id).copied(),
        lopdf::Object::Integer(n) => Some(*n as u32),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn utf16_with_a_bom_decodes_without_nul_characters() {
        let title = "Excerpt from A Past Outside of Time";
        let units: Vec<u16> = title.encode_utf16().collect();
        let mut bytes = vec![0xFE, 0xFF];
        for unit in units {
            bytes.extend_from_slice(&unit.to_be_bytes());
        }
        assert_eq!(decode_utf16_bom(&bytes).as_deref(), Some(title));

        let mut little = vec![0xFF, 0xFE];
        for unit in title.encode_utf16() {
            little.extend_from_slice(&unit.to_le_bytes());
        }
        assert_eq!(decode_utf16_bom(&little).as_deref(), Some(title));
        assert_eq!(decode_utf16_bom(b"plain ascii"), None);
    }

    /// Builds a PDF whose outline is:
    ///
    /// ```text
    /// Introduction   (p1, level 0)
    ///   Background   (p1, level 1)
    ///   Scope        (p2, level 1)
    /// Methods        (p3, level 0)
    ///   Data         (p4, level 1)
    ///   Analysis      (p5, level 1)
    ///   Results       (p6, level 1)
    /// Conclusion      (p7, level 0)
    /// ```
    ///
    /// The expected order is document order — each chapter immediately
    /// followed by its own subsections — not grouped by depth.
    fn write_outline_pdf(dir: &Path, name: &str) -> PathBuf {
        // 1 Catalog, 2 Pages, 3 Font, 4 Info,
        // 5 Outlines root, 6..14 outline items, then 3 page objects.
        const ROOT: usize = 5;
        const FIRST_ITEM: usize = 6;
        const LAST_ITEM: usize = 14;
        const ITEMS: [(usize, &str, usize); 9] = [
            (6, "Introduction", 1),
            (7, "Background", 1),
            (8, "Scope", 2),
            (9, "Methods", 3),
            (10, "Data", 4),
            (11, "Analysis", 5),
            (12, "Results", 6),
            (13, "Conclusion", 7),
            (14, "Appendix", 8),
        ];

        let page_count = 10;
        let first_page_obj = 15;

        let mut objects: Vec<String> = Vec::new();
        objects.push("<< /Type /Catalog /Pages 2 0 R /Outlines 5 0 R >>".into());
        objects.push(format!(
            "<< /Type /Pages /Count {page_count} /Kids [{}] >>",
            (first_page_obj..first_page_obj + page_count)
                .map(|n| format!("{n} 0 R"))
                .collect::<Vec<_>>()
                .join(" ")
        ));
        objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into());
        objects
            .push("<< /Length 44 >>\nstream\nBT /F1 12 Tf 72 720 Td (x) Tj ET\nendstream".into());

        // Object 5 is the outline root and must precede the items it owns.
        objects.push(format!(
            "<< /Type /Outlines /First {FIRST_ITEM} 0 R /Last {LAST_ITEM} 0 R /Count {} >>",
            ITEMS.len()
        ));

        // (prev sibling, next sibling, first child) per item, in ITEMS order.
        struct Link(Option<usize>, Option<usize>, Option<usize>);
        let links = [
            Link(None, Some(9), Some(7)),      // Introduction -> Methods
            Link(Some(6), Some(8), None),      // Background  -> Scope
            Link(Some(7), None, None),         // Scope
            Link(Some(6), Some(13), Some(10)), // Methods -> Conclusion
            Link(Some(9), Some(11), None),     // Data -> Analysis
            Link(Some(10), Some(12), None),    // Analysis -> Results
            Link(Some(11), None, None),        // Results
            Link(Some(9), Some(14), None),     // Conclusion -> Appendix
            Link(Some(13), None, None),        // Appendix
        ];

        for (idx, (_num, title, page)) in ITEMS.iter().enumerate() {
            let Link(prev, next, child) = &links[idx];
            // A destination names the page *object*, not the page number:
            // page N (1-based) is object (first_page_obj + N - 1).
            let target = first_page_obj + page - 1;
            let mut dict = format!(
                "<< /Title ({title}) /Parent {ROOT} 0 R /Dest [{target} 0 R /XYZ null null null]"
            );
            if let Some(p) = prev {
                dict.push_str(&format!(" /Prev {p} 0 R"));
            }
            if let Some(n) = next {
                dict.push_str(&format!(" /Next {n} 0 R"));
            }
            if let Some(c) = child {
                dict.push_str(&format!(" /First {c} 0 R /Count 2"));
            }
            dict.push_str(" >>");
            objects.push(dict);
        }

        for _ in 0..page_count {
            objects.push(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] \
                 /Resources << /Font << /F1 3 0 R >> >> /Contents 4 0 R >>"
                    .to_string(),
            );
        }

        let mut out = String::from("%PDF-1.7\n");
        let mut offsets = Vec::with_capacity(objects.len());
        for (i, body) in objects.iter().enumerate() {
            offsets.push(out.len());
            out.push_str(&format!("{} 0 obj\n{body}\nendobj\n", i + 1));
        }
        let startxref = out.len();
        out.push_str(&format!("xref\n0 {}\n", offsets.len() + 1));
        out.push_str("0000000000 65535 f \n");
        for off in &offsets {
            out.push_str(&format!("{off:010} 00000 n \n"));
        }
        out.push_str(&format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{startxref}\n%%EOF\n",
            offsets.len() + 1
        ));

        let path = dir.join(name);
        std::fs::write(&path, out.as_bytes()).unwrap();
        path
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("papyrus-outline-{tag}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn outline_is_returned_in_document_order() {
        let dir = temp_dir("order");
        let path = write_outline_pdf(&dir, "outline.pdf");

        let entries = outline(&path).unwrap();
        let titles: Vec<&str> = entries.iter().map(|e| e.title.as_str()).collect();

        assert_eq!(
            titles,
            vec![
                "Introduction",
                "Background",
                "Scope",
                "Methods",
                "Data",
                "Analysis",
                "Results",
                "Conclusion",
                "Appendix",
            ],
            "a chapter's subsections must follow it, not be hoisted below"
        );
    }

    #[test]
    fn outline_levels_reflect_nesting() {
        let dir = temp_dir("levels");
        let path = write_outline_pdf(&dir, "outline.pdf");

        let entries = outline(&path).unwrap();
        let levels: Vec<u32> = entries.iter().map(|e| e.level).collect();

        assert_eq!(levels, vec![0, 1, 1, 0, 1, 1, 1, 0, 0]);
    }

    #[test]
    fn outline_resolves_target_pages() {
        let dir = temp_dir("pages");
        let path = write_outline_pdf(&dir, "outline.pdf");

        let entries = outline(&path).unwrap();
        let by_title: std::collections::HashMap<&str, u32> = entries
            .iter()
            .map(|e| (e.title.as_str(), e.page_number))
            .collect();

        assert_eq!(by_title.get("Introduction"), Some(&1));
        assert_eq!(by_title.get("Scope"), Some(&2));
        assert_eq!(by_title.get("Methods"), Some(&3));
        assert_eq!(by_title.get("Analysis"), Some(&5));
        assert_eq!(by_title.get("Appendix"), Some(&8));
    }

    #[test]
    fn outline_survives_a_cyclic_next_chain() {
        // /First -> A -> /Next -> B -> /Next -> A. A malformed but trivially
        // constructible file; must terminate rather than hang.
        let dir = temp_dir("cycle");
        let path = dir.join("cycle.pdf");
        let body = "<< /Type /Catalog /Pages 2 0 R /Outlines 5 0 R >>
1 0 obj
<< /Type /Outlines /First 6 0 R /Count 2 >>
endobj
2 0 obj
<< /Type /Pages /Count 0 /Kids [] >>
endobj
6 0 obj
<< /Title (A) /Dest [1 0 R /XYZ null null null] /Parent 5 0 R /Next 7 0 R >>
endobj
7 0 obj
<< /Title (B) /Dest [1 0 R /XYZ null null null] /Parent 5 0 R /Next 6 0 R >>
endobj
trailer
<< /Size 8 /Root 1 0 R >>";
        std::fs::write(&path, body).unwrap();

        // The xref is intentionally absent — lopdf falls back to a full scan.
        let result = outline(&path);
        // Either outcome is acceptable; hanging or panicking is not.
        if let Ok(entries) = result {
            assert!(entries.len() <= 2, "a cycle must not duplicate entries");
        }
    }

    #[test]
    fn rotation_normalises_to_quadrants() {
        assert_eq!(normalise_rotation(0), 0);
        assert_eq!(normalise_rotation(90), 90);
        assert_eq!(normalise_rotation(180), 180);
        assert_eq!(normalise_rotation(270), 270);
        assert_eq!(normalise_rotation(360), 0);
        assert_eq!(normalise_rotation(-90), 270);
        assert_eq!(normalise_rotation(450), 90);
        // Anything between quadrants snaps down rather than failing.
        assert_eq!(normalise_rotation(44), 0);
        assert_eq!(normalise_rotation(46), 90);
    }

    #[test]
    fn rotation_swaps_display_axes() {
        let portrait = PageGeometry {
            page_number: 1,
            width: 595.0,
            height: 842.0,
            rotation: 0,
        };
        assert_eq!(portrait.display_size(), (595.0, 842.0));
        assert!(!portrait.is_landscape());

        let rotated = PageGeometry {
            rotation: 90,
            ..portrait
        };
        assert_eq!(rotated.display_size(), (842.0, 595.0));
        assert!(rotated.is_landscape(), "a 90-rotated A4 is landscape");
    }

    #[test]
    fn display_size_ignores_180_rotation() {
        let page = PageGeometry {
            page_number: 1,
            width: 400.0,
            height: 600.0,
            rotation: 180,
        };
        assert_eq!(page.display_size(), (400.0, 600.0));
    }

    #[test]
    fn aspect_ratio_is_safe_on_a_degenerate_page() {
        let flat = PageGeometry {
            page_number: 1,
            width: 400.0,
            height: 0.0,
            rotation: 0,
        };
        assert_eq!(flat.aspect_ratio(), 0.0, "must not divide by zero");
    }

    #[test]
    fn aspect_ratio_uses_displayed_orientation() {
        let rotated = PageGeometry {
            page_number: 1,
            width: 400.0,
            height: 600.0,
            rotation: 90,
        };
        let (w, h) = rotated.display_size();
        assert!((rotated.aspect_ratio() - w / h).abs() < f32::EPSILON);
    }

    #[test]
    fn missing_file_reports_not_found() {
        let err = inspect(Path::new("definitely-not-here.pdf")).unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
    }

    #[test]
    fn non_pdf_content_reports_a_pdf_error() {
        let dir = std::env::temp_dir().join("papyrus-pdf-tests");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("not-a-pdf.pdf");
        std::fs::write(&path, b"this is plainly not a PDF").unwrap();

        let err = inspect(&path).unwrap_err();
        assert!(matches!(err, AppError::Pdf(_)));

        let _ = std::fs::remove_file(&path);
    }
}

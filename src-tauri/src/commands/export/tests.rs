//! Tests for the export command surface (features 943, 944, 945, 947, 948, 949, 950, 963).
//!
//! Every command is a two-line shell over a private function that takes a
//! [`crate::database::Database`], so those inner functions are exercised here
//! directly — no Tauri runtime required.
//!
//! The fixtures are built here, with `lopdf`, rather than read from the
//! repository: a test that depends on a binary file is a test that breaks
//! when the file is regenerated, and a PDF that says what it is on the
//! inside is easier to reason about than one that has to be trusted.
//!
//! Expected values are derived from the requirement, never from a run of the
//! code under test.

use std::path::{Path, PathBuf};

use rusqlite::params;

use super::*;
use crate::database::models::{AnnotationFilter, AnnotationSort, CreateAnnotationParams};
use crate::database::Database;
use crate::services::{annotations, export};

// ── Fixtures ───────────────────────────────────────────────────────────

/// A directory of this test's own, emptied first.
fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("papyrus-export-{tag}"));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// An in-memory database.
fn db() -> Database {
    Database::open_in_memory().unwrap()
}

/// Builds a PDF with one page per text, each page saying its own text.
fn make_document(page_texts: &[&str]) -> lopdf::Document {
    let mut doc = lopdf::Document::with_version("1.5");
    let pages_id = doc.new_object_id();

    let mut font = lopdf::Dictionary::new();
    font.set("Type", "Font");
    font.set("Subtype", "Type1");
    font.set("BaseFont", "Helvetica");
    let font_id = doc.add_object(font);

    let mut fonts = lopdf::Dictionary::new();
    fonts.set("F1", font_id);
    let mut resources = lopdf::Dictionary::new();
    resources.set("Font", fonts);
    let resources_id = doc.add_object(resources);

    let mut kids: Vec<lopdf::Object> = Vec::new();
    for text in page_texts {
        let content = format!("BT /F1 24 Tf 72 720 Td ({text}) Tj ET\n");
        let content_id = doc.add_object(lopdf::Stream::new(
            lopdf::Dictionary::new(),
            content.into_bytes(),
        ));

        let mut page = lopdf::Dictionary::new();
        page.set("Type", "Page");
        page.set("Parent", pages_id);
        page.set(
            "MediaBox",
            vec![
                lopdf::Object::Integer(0),
                lopdf::Object::Integer(0),
                lopdf::Object::Integer(595),
                lopdf::Object::Integer(842),
            ],
        );
        page.set("Resources", resources_id);
        page.set("Contents", content_id);
        let page_id = doc.add_object(page);
        kids.push(lopdf::Object::Reference(page_id));
    }

    let mut pages = lopdf::Dictionary::new();
    pages.set("Type", "Pages");
    pages.set("Kids", lopdf::Object::Array(kids));
    pages.set("Count", page_texts.len() as i64);
    doc.set_object(pages_id, pages);

    let mut catalog = lopdf::Dictionary::new();
    catalog.set("Type", "Catalog");
    catalog.set("Pages", pages_id);
    let catalog_id = doc.add_object(catalog);
    doc.trailer.set("Root", catalog_id);

    doc
}

/// Writes a PDF with one page per text.
fn write_pdf(dir: &Path, name: &str, page_texts: &[&str]) -> PathBuf {
    let mut doc = make_document(page_texts);
    let path = dir.join(name);
    doc.save(&path).unwrap();
    path
}

/// Writes a PDF whose outline points at the given chapters.
///
/// Each chapter is a title and the 1-based page it starts on.
fn write_pdf_with_outline(
    dir: &Path,
    name: &str,
    page_texts: &[&str],
    chapters: &[(&str, u32)],
) -> PathBuf {
    let mut doc = make_document(page_texts);
    let page_ids: Vec<lopdf::ObjectId> = doc.get_pages().into_values().collect();

    let root_id = doc.new_object_id();
    let mut items: Vec<(lopdf::ObjectId, u32, String)> = Vec::new();
    for (title, page) in chapters {
        let id = doc.new_object_id();
        items.push((id, *page, (*title).to_string()));
    }

    for (index, (id, page, title)) in items.iter().enumerate() {
        let mut item = lopdf::Dictionary::new();
        item.set("Title", lopdf::Object::string_literal(title.clone()));
        item.set("Parent", root_id);
        item.set(
            "Dest",
            vec![
                lopdf::Object::Reference(page_ids[(*page as usize) - 1]),
                lopdf::Object::Name(b"XYZ".to_vec()),
                lopdf::Object::Null,
                lopdf::Object::Null,
                lopdf::Object::Null,
            ],
        );
        if index > 0 {
            item.set("Prev", items[index - 1].0);
        }
        if index + 1 < items.len() {
            item.set("Next", items[index + 1].0);
        }
        doc.set_object(*id, item);
    }

    let mut outline = lopdf::Dictionary::new();
    outline.set("Type", "Outlines");
    outline.set("First", items[0].0);
    outline.set("Last", items[items.len() - 1].0);
    outline.set("Count", items.len() as i64);
    doc.set_object(root_id, outline);

    let catalog_id = doc.trailer.get(b"Root").unwrap().as_reference().unwrap();
    if let Ok(lopdf::Object::Dictionary(catalog)) = doc.get_object_mut(catalog_id) {
        catalog.set("Outlines", root_id);
    }

    let path = dir.join(name);
    doc.save(&path).unwrap();
    path
}

/// Writes a PDF that embeds a font program.
fn write_pdf_with_embedded_font(dir: &Path, name: &str) -> PathBuf {
    let mut doc = lopdf::Document::with_version("1.5");
    let pages_id = doc.new_object_id();

    let program = vec![7u8; 128];
    let program_id = doc.add_object(lopdf::Stream::new(
        lopdf::Dictionary::new(),
        program.clone(),
    ));

    let mut descriptor = lopdf::Dictionary::new();
    descriptor.set("Type", "FontDescriptor");
    descriptor.set("FontName", "EmbeddedSans");
    descriptor.set("FontFile2", program_id);
    let descriptor_id = doc.add_object(descriptor);

    let mut font = lopdf::Dictionary::new();
    font.set("Type", "Font");
    font.set("Subtype", "TrueType");
    font.set("BaseFont", "EmbeddedSans");
    font.set("FontDescriptor", descriptor_id);
    let font_id = doc.add_object(font);

    let mut fonts = lopdf::Dictionary::new();
    fonts.set("F1", font_id);
    let mut resources = lopdf::Dictionary::new();
    resources.set("Font", fonts);
    let resources_id = doc.add_object(resources);

    let content_id = doc.add_object(lopdf::Stream::new(
        lopdf::Dictionary::new(),
        b"BT /F1 24 Tf 72 720 Td (Embedded) Tj ET\n".to_vec(),
    ));

    let mut page = lopdf::Dictionary::new();
    page.set("Type", "Page");
    page.set("Parent", pages_id);
    page.set(
        "MediaBox",
        vec![
            lopdf::Object::Integer(0),
            lopdf::Object::Integer(0),
            lopdf::Object::Integer(595),
            lopdf::Object::Integer(842),
        ],
    );
    page.set("Resources", resources_id);
    page.set("Contents", content_id);
    let page_id = doc.add_object(page);

    let mut pages = lopdf::Dictionary::new();
    pages.set("Type", "Pages");
    pages.set("Kids", vec![lopdf::Object::Reference(page_id)]);
    pages.set("Count", 1);
    doc.set_object(pages_id, pages);

    let mut catalog = lopdf::Dictionary::new();
    catalog.set("Type", "Catalog");
    catalog.set("Pages", pages_id);
    let catalog_id = doc.add_object(catalog);
    doc.trailer.set("Root", catalog_id);

    let path = dir.join(name);
    doc.save(&path).unwrap();
    path
}

/// Writes a PDF that carries an embedded file under the given name.
fn write_pdf_with_embedded_file(dir: &Path, name: &str, embedded_name: &str) -> PathBuf {
    let mut doc = make_document(&["Body"]);
    let content = b"the attached bytes".to_vec();
    let stream_id = doc.add_object(lopdf::Stream::new(
        lopdf::Dictionary::new(),
        content.clone(),
    ));

    let mut ef = lopdf::Dictionary::new();
    ef.set("F", stream_id);
    let ef_id = doc.add_object(ef);

    let mut spec = lopdf::Dictionary::new();
    spec.set("Type", "Filespec");
    spec.set(
        "F",
        lopdf::Object::string_literal(embedded_name.to_string()),
    );
    spec.set(
        "UF",
        lopdf::Object::string_literal(embedded_name.to_string()),
    );
    spec.set("EF", ef_id);
    let spec_id = doc.add_object(spec);

    let mut tree = lopdf::Dictionary::new();
    tree.set(
        "Names",
        vec![
            lopdf::Object::string_literal(embedded_name.to_string()),
            lopdf::Object::Reference(spec_id),
        ],
    );
    let tree_id = doc.add_object(tree);

    let mut names = lopdf::Dictionary::new();
    names.set("EmbeddedFiles", tree_id);
    let names_id = doc.add_object(names);

    let catalog_id = doc.trailer.get(b"Root").unwrap().as_reference().unwrap();
    if let Ok(lopdf::Object::Dictionary(catalog)) = doc.get_object_mut(catalog_id) {
        catalog.set("Names", names_id);
    }

    let path = dir.join(name);
    doc.save(&path).unwrap();
    path
}

/// The CRC-32 of a PNG chunk.
fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for byte in data {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

/// A zlib stream that stores its data without compressing it.
fn zlib_stored(data: &[u8]) -> Vec<u8> {
    let mut out = vec![0x78, 0x01];
    let mut offset = 0usize;
    loop {
        let remaining = data.len() - offset;
        let take = remaining.min(65_535);
        let last = take == remaining;
        out.push(if last { 1 } else { 0 });
        out.extend_from_slice(&(take as u16).to_le_bytes());
        out.extend_from_slice(&(!(take as u16)).to_le_bytes());
        out.extend_from_slice(&data[offset..offset + take]);
        offset += take;
        if last {
            break;
        }
    }
    let (mut a, mut b) = (1u32, 0u32);
    for byte in data {
        a = (a + u32::from(*byte)) % 65_521;
        b = (b + a) % 65_521;
    }
    out.extend_from_slice(&((b << 16) | a).to_be_bytes());
    out
}

/// A PNG chunk: its length, its type, its data and its CRC.
fn png_chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() + 12);
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let mut crc_input = Vec::with_capacity(data.len() + 4);
    crc_input.extend_from_slice(kind);
    crc_input.extend_from_slice(data);
    out.extend_from_slice(&crc32(&crc_input).to_be_bytes());
    out
}

/// A real 2×2 RGB PNG.
fn png_bytes() -> Vec<u8> {
    let mut out = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

    let mut header = Vec::new();
    header.extend_from_slice(&2u32.to_be_bytes());
    header.extend_from_slice(&2u32.to_be_bytes());
    header.push(8); // bit depth
    header.push(2); // colour type: truecolour
    header.push(0); // compression
    header.push(0); // filter
    header.push(0); // interlace
    out.extend_from_slice(&png_chunk(b"IHDR", &header));

    // Two rows, each a filter byte and two RGB pixels.
    let mut raw = Vec::new();
    for _ in 0..2 {
        raw.push(0u8);
        raw.extend_from_slice(&[255, 0, 0, 0, 0, 255]);
    }
    out.extend_from_slice(&png_chunk(b"IDAT", &zlib_stored(&raw)));
    out.extend_from_slice(&png_chunk(b"IEND", &[]));
    out
}

/// A real 16×8 greyscale baseline JPEG.
///
/// The Huffman tables are the simplest a decoder accepts: one code of one
/// bit each, so every block is a zero difference and the end of the block.
fn jpeg_bytes() -> Vec<u8> {
    let mut out: Vec<u8> = vec![0xFF, 0xD8];

    // Quantisation table: one 8-bit table of 64 values.
    out.extend_from_slice(&[0xFF, 0xDB]);
    out.extend_from_slice(&67u16.to_be_bytes());
    out.push(0x00);
    out.extend_from_slice(&[16u8; 64]);

    // Start of frame: 8-bit, 16 wide, 8 tall, one component.
    out.extend_from_slice(&[0xFF, 0xC0]);
    out.extend_from_slice(&11u16.to_be_bytes());
    out.push(8);
    out.extend_from_slice(&8u16.to_be_bytes());
    out.extend_from_slice(&16u16.to_be_bytes());
    out.push(1);
    out.push(1);
    out.push(0x11);
    out.push(0);

    // Two Huffman tables, each a single one-bit code.
    for (class, id) in [(0x00u8, 0x00u8), (0x10, 0x00)] {
        out.extend_from_slice(&[0xFF, 0xC4]);
        out.extend_from_slice(&20u16.to_be_bytes());
        out.push(class | id);
        out.push(1);
        out.extend_from_slice(&[0u8; 15]);
        out.push(0);
    }

    // Start of scan: one component, the whole block range.
    out.extend_from_slice(&[0xFF, 0xDA]);
    out.extend_from_slice(&8u16.to_be_bytes());
    out.push(1);
    out.push(1);
    out.push(0x00);
    out.push(0);
    out.push(63);
    out.push(0);

    // Two blocks: a zero DC difference and the end of the block, each one
    // bit, padded with ones.
    out.push(0x0F);

    out.extend_from_slice(&[0xFF, 0xD9]);
    out
}

/// The image dictionary of the first page of a PDF.
fn first_image_dictionary(doc: &lopdf::Document) -> lopdf::Dictionary {
    let page_id = *doc.get_pages().values().next().expect("a page");
    let page = doc.get_dictionary(page_id).unwrap();
    let resources = page.get(b"Resources").unwrap().as_dict().unwrap();
    let xobjects = resources.get(b"XObject").unwrap().as_dict().unwrap();
    let (_, value) = xobjects.iter().next().expect("an image");
    let id = value.as_reference().unwrap();
    doc.get_object(id)
        .unwrap()
        .as_stream()
        .unwrap()
        .dict
        .clone()
}

/// Registers a document in the library and returns its id.
fn register_document(db: &Database, id: &str, path: &Path) {
    db.conn()
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO documents (id, title, path, hash) VALUES (?1, ?2, ?3, ?4)",
            params![id, "Book", path.to_string_lossy(), format!("hash-{id}")],
        )
        .unwrap();
}

// ── Merge ──────────────────────────────────────────────────────────────

#[test]
fn merging_two_single_page_documents_produces_a_two_page_document() {
    let dir = temp_dir("merge-two");
    let first = write_pdf(&dir, "first.pdf", &["First page"]);
    let second = write_pdf(&dir, "second.pdf", &["Second page"]);
    let out = dir.join("merged.pdf");

    let pages = merge_pdfs_inner(
        &db(),
        vec![
            MergeInput {
                path: first,
                title: "First".into(),
            },
            MergeInput {
                path: second,
                title: "Second".into(),
            },
        ],
        out.to_str().unwrap(),
    )
    .unwrap();

    assert_eq!(pages, 2, "the merged document holds both pages");

    let merged = lopdf::Document::load(&out).unwrap();
    assert_eq!(merged.get_pages().len(), 2);

    // The text comes from the fixtures, not from a run of the merge.
    let text = merged.extract_text(&[1, 2]).unwrap();
    assert!(
        text.contains("First page"),
        "the first page's text must survive the merge, got {text:?}"
    );
    assert!(
        text.contains("Second page"),
        "the second page's text must survive the merge, got {text:?}"
    );
}

#[test]
fn a_merged_document_lists_its_inputs_in_the_table_of_contents() {
    let dir = temp_dir("merge-contents");
    let first = write_pdf(&dir, "first.pdf", &["First page"]);
    let second = write_pdf(&dir, "second.pdf", &["Second page"]);
    let out = dir.join("merged.pdf");

    merge_pdfs_inner(
        &db(),
        vec![
            MergeInput {
                path: first,
                title: "Opening".into(),
            },
            MergeInput {
                path: second,
                title: "Closing".into(),
            },
        ],
        out.to_str().unwrap(),
    )
    .unwrap();

    let entries = crate::services::pdf::outline(&out).unwrap();
    let titles: Vec<&str> = entries.iter().map(|e| e.title.as_str()).collect();
    assert_eq!(titles, vec!["Opening", "Closing"]);
    assert_eq!(entries[0].page_number, 1);
    assert_eq!(entries[1].page_number, 2);
}

#[test]
fn merging_the_same_documents_twice_produces_the_same_file() {
    let dir = temp_dir("merge-idempotent");
    let first = write_pdf(&dir, "first.pdf", &["First page"]);
    let second = write_pdf(&dir, "second.pdf", &["Second page"]);
    let out = dir.join("merged.pdf");

    let inputs = || {
        vec![
            MergeInput {
                path: first.clone(),
                title: "First".into(),
            },
            MergeInput {
                path: second.clone(),
                title: "Second".into(),
            },
        ]
    };

    merge_pdfs_inner(&db(), inputs(), out.to_str().unwrap()).unwrap();
    let once = std::fs::read(&out).unwrap();

    merge_pdfs_inner(&db(), inputs(), out.to_str().unwrap()).unwrap();
    let twice = std::fs::read(&out).unwrap();

    assert_eq!(once, twice, "merging again must not change the result");
}

#[test]
fn a_write_leaves_nothing_behind_but_the_file_it_was_asked_for() {
    let dir = temp_dir("merge-leftovers");
    let first = write_pdf(&dir, "first.pdf", &["First page"]);
    let out = dir.join("merged.pdf");

    merge_pdfs_inner(
        &db(),
        vec![MergeInput {
            path: first,
            title: "First".into(),
        }],
        out.to_str().unwrap(),
    )
    .unwrap();

    let mut written: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    written.sort();
    assert_eq!(
        written,
        vec!["first.pdf".to_string(), "merged.pdf".to_string()],
        "the temporary file the write goes through must not be left behind"
    );
}

#[test]
fn a_failed_merge_leaves_no_file_at_the_output_path() {
    let dir = temp_dir("merge-failure");
    let out = dir.join("merged.pdf");

    let err = merge_pdfs_inner(
        &db(),
        vec![MergeInput {
            path: dir.join("missing.pdf"),
            title: "Missing".into(),
        }],
        out.to_str().unwrap(),
    )
    .unwrap_err();

    assert!(matches!(err, AppError::Pdf(_)));
    assert!(
        !out.exists(),
        "a merge that failed must not leave a file behind"
    );
}

#[test]
fn merging_nothing_is_refused() {
    let dir = temp_dir("merge-empty");
    let out = dir.join("merged.pdf");
    let err = merge_pdfs_inner(&db(), Vec::new(), out.to_str().unwrap()).unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));
}

// ── Split ──────────────────────────────────────────────────────────────

#[test]
fn splitting_by_ranges_writes_one_file_per_range() {
    let dir = temp_dir("split-ranges");
    let source = write_pdf(
        &dir,
        "book.pdf",
        &["Page one", "Page two", "Page three", "Page four"],
    );
    let out_dir = dir.join("parts");

    let written = split_pdf_inner(
        &db(),
        source.to_str().unwrap(),
        &SplitMode::Ranges {
            parts: vec![
                export::SplitPart {
                    name: "Opening".into(),
                    range: "1-2".into(),
                },
                export::SplitPart {
                    name: "Closing".into(),
                    range: "3-4".into(),
                },
            ],
        },
        out_dir.to_str().unwrap(),
    )
    .unwrap();

    assert_eq!(written.len(), 2);

    let first = lopdf::Document::load(&written[0]).unwrap();
    assert_eq!(first.get_pages().len(), 2);
    let first_text = first.extract_text(&[1, 2]).unwrap();
    assert!(first_text.contains("Page one"));
    assert!(first_text.contains("Page two"));
    assert!(
        !first_text.contains("Page three"),
        "the first part must not hold the second range's pages"
    );

    let second = lopdf::Document::load(&written[1]).unwrap();
    assert_eq!(second.get_pages().len(), 2);
    let second_text = second.extract_text(&[1, 2]).unwrap();
    assert!(second_text.contains("Page three"));
    assert!(second_text.contains("Page four"));
}

#[test]
fn a_range_that_runs_off_the_end_stops_the_split_before_anything_is_written() {
    let dir = temp_dir("split-bad-range");
    let source = write_pdf(&dir, "book.pdf", &["Page one", "Page two"]);
    let out_dir = dir.join("parts");

    let err = split_pdf_inner(
        &db(),
        source.to_str().unwrap(),
        &SplitMode::Ranges {
            parts: vec![
                export::SplitPart {
                    name: "Fine".into(),
                    range: "1-1".into(),
                },
                export::SplitPart {
                    name: "Impossible".into(),
                    range: "1-9".into(),
                },
            ],
        },
        out_dir.to_str().unwrap(),
    )
    .unwrap_err();

    assert!(matches!(err, AppError::InvalidArgument(_)));
    let written = std::fs::read_dir(&out_dir)
        .map(|entries| entries.count())
        .unwrap_or(0);
    assert_eq!(written, 0, "no part may be written when the plan is broken");
}

#[test]
fn a_range_that_cannot_exist_is_refused_at_the_boundary() {
    let dir = temp_dir("split-bad-syntax");
    let source = write_pdf(&dir, "book.pdf", &["Page one"]);
    let out_dir = dir.join("parts");

    let err = split_pdf_inner(
        &db(),
        source.to_str().unwrap(),
        &SplitMode::Ranges {
            parts: vec![export::SplitPart {
                name: "Backwards".into(),
                range: "9-2".into(),
            }],
        },
        out_dir.to_str().unwrap(),
    )
    .unwrap_err();

    assert!(matches!(err, AppError::InvalidArgument(_)));
}

#[test]
fn splitting_by_bookmarks_writes_one_file_per_chapter() {
    let dir = temp_dir("split-bookmarks");
    let source = write_pdf_with_outline(
        &dir,
        "book.pdf",
        &["Page one", "Page two", "Page three", "Page four"],
        &[("Chapter One", 1), ("Chapter Two", 3)],
    );
    let out_dir = dir.join("parts");

    let written = split_pdf_inner(
        &db(),
        source.to_str().unwrap(),
        &SplitMode::Bookmarks,
        out_dir.to_str().unwrap(),
    )
    .unwrap();

    assert_eq!(written.len(), 2);

    let first = lopdf::Document::load(&written[0]).unwrap();
    assert_eq!(first.get_pages().len(), 2);
    assert!(first.extract_text(&[1, 2]).unwrap().contains("Page one"));

    let second = lopdf::Document::load(&written[1]).unwrap();
    assert_eq!(second.get_pages().len(), 2);
    assert!(second.extract_text(&[1, 2]).unwrap().contains("Page three"));
}

#[test]
fn splitting_a_document_with_no_bookmarks_says_why() {
    let dir = temp_dir("split-no-bookmarks");
    let source = write_pdf(&dir, "book.pdf", &["Page one"]);
    let out_dir = dir.join("parts");

    let err = split_pdf_inner(
        &db(),
        source.to_str().unwrap(),
        &SplitMode::Bookmarks,
        out_dir.to_str().unwrap(),
    )
    .unwrap_err();

    match err {
        AppError::Export(message) => assert!(
            message.contains("bookmarks") || message.contains("outline"),
            "the error must name the reason, got {message:?}"
        ),
        other => panic!("expected an export error, got {other:?}"),
    }
}

#[test]
fn splitting_by_size_chunks_the_pages() {
    let dir = temp_dir("split-size");
    let source = write_pdf(
        &dir,
        "book.pdf",
        &["Page one", "Page two", "Page three", "Page four"],
    );
    let out_dir = dir.join("parts");

    let written = split_pdf_inner(
        &db(),
        source.to_str().unwrap(),
        &SplitMode::Size { max_pages: 3 },
        out_dir.to_str().unwrap(),
    )
    .unwrap();

    assert_eq!(written.len(), 2);
    assert_eq!(
        lopdf::Document::load(&written[0])
            .unwrap()
            .get_pages()
            .len(),
        3
    );
    assert_eq!(
        lopdf::Document::load(&written[1])
            .unwrap()
            .get_pages()
            .len(),
        1
    );
}

#[test]
fn a_split_block_must_hold_at_least_one_page() {
    let dir = temp_dir("split-size-zero");
    let source = write_pdf(&dir, "book.pdf", &["Page one"]);
    let out_dir = dir.join("parts");

    let err = split_pdf_inner(
        &db(),
        source.to_str().unwrap(),
        &SplitMode::Size { max_pages: 0 },
        out_dir.to_str().unwrap(),
    )
    .unwrap_err();

    assert!(matches!(err, AppError::InvalidArgument(_)));
}

// ── Page extraction ────────────────────────────────────────────────────

#[test]
fn extracting_a_page_range_keeps_only_those_pages() {
    let dir = temp_dir("extract-pages");
    let source = write_pdf(
        &dir,
        "book.pdf",
        &["Page one", "Page two", "Page three", "Page four"],
    );
    let out = dir.join("pages.pdf");

    let count = extract_pages_inner(
        &db(),
        source.to_str().unwrap(),
        "2-3",
        out.to_str().unwrap(),
    )
    .unwrap();
    assert_eq!(count, 2);

    let extracted = lopdf::Document::load(&out).unwrap();
    assert_eq!(extracted.get_pages().len(), 2);
    let text = extracted.extract_text(&[1, 2]).unwrap();
    assert!(text.contains("Page two"));
    assert!(text.contains("Page three"));
    assert!(
        !text.contains("Page one"),
        "a page outside the range must not be in the output"
    );
    assert!(!text.contains("Page four"));
}

#[test]
fn a_range_past_the_end_of_the_document_is_refused() {
    let dir = temp_dir("extract-past-end");
    let source = write_pdf(&dir, "book.pdf", &["Page one", "Page two"]);
    let out = dir.join("pages.pdf");

    let err = extract_pages_inner(
        &db(),
        source.to_str().unwrap(),
        "1-9",
        out.to_str().unwrap(),
    )
    .unwrap_err();

    assert!(matches!(err, AppError::InvalidArgument(_)));
    assert!(!out.exists(), "a refused extraction must not write a file");
}

#[test]
fn a_range_that_cannot_exist_is_refused_before_anything_is_read() {
    let dir = temp_dir("extract-bad-range");
    let source = write_pdf(&dir, "book.pdf", &["Page one"]);
    let out = dir.join("pages.pdf");

    for bad in ["9-2", "0-1", "1", "-1", "a-b"] {
        let err = extract_pages_inner(&db(), source.to_str().unwrap(), bad, out.to_str().unwrap())
            .unwrap_err();
        assert!(
            matches!(err, AppError::InvalidArgument(_)),
            "{bad:?} must be refused"
        );
    }
    assert!(!out.exists());
}

// ── Text ───────────────────────────────────────────────────────────────

#[test]
fn the_text_of_a_document_is_extracted() {
    let dir = temp_dir("text-plain");
    let source = write_pdf(&dir, "book.pdf", &["Hello there", "Second page"]);

    let text = extract_text_inner(&db(), source.to_str().unwrap(), "plain").unwrap();
    assert!(text.contains("Hello there"), "got {text:?}");
    assert!(text.contains("Second page"), "got {text:?}");
}

#[test]
fn the_text_of_a_document_is_exported_as_markdown() {
    let dir = temp_dir("text-markdown");
    let source = write_pdf(&dir, "book.pdf", &["Hello there", "Second page"]);

    let text = extract_text_inner(&db(), source.to_str().unwrap(), "markdown").unwrap();
    assert!(text.contains("## Page 1"), "got {text:?}");
    assert!(text.contains("## Page 2"), "got {text:?}");
    assert!(text.contains("Hello there"), "got {text:?}");
}

#[test]
fn a_document_with_no_text_says_so() {
    let dir = temp_dir("text-empty");
    let mut doc = lopdf::Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let content_id = doc.add_object(lopdf::Stream::new(
        lopdf::Dictionary::new(),
        b"q 1 0 0 1 0 0 cm Q\n".to_vec(),
    ));
    let mut page = lopdf::Dictionary::new();
    page.set("Type", "Page");
    page.set("Parent", pages_id);
    page.set(
        "MediaBox",
        vec![
            lopdf::Object::Integer(0),
            lopdf::Object::Integer(0),
            lopdf::Object::Integer(595),
            lopdf::Object::Integer(842),
        ],
    );
    page.set("Contents", content_id);
    let page_id = doc.add_object(page);
    let mut pages = lopdf::Dictionary::new();
    pages.set("Type", "Pages");
    pages.set("Kids", vec![lopdf::Object::Reference(page_id)]);
    pages.set("Count", 1);
    doc.set_object(pages_id, pages);
    let mut catalog = lopdf::Dictionary::new();
    catalog.set("Type", "Catalog");
    catalog.set("Pages", pages_id);
    let catalog_id = doc.add_object(catalog);
    doc.trailer.set("Root", catalog_id);
    let source = dir.join("scan.pdf");
    doc.save(&source).unwrap();

    let err = extract_text_inner(&db(), source.to_str().unwrap(), "plain").unwrap_err();
    match err {
        AppError::Export(message) => assert!(
            message.contains("no text"),
            "the error must name the reason, got {message:?}"
        ),
        other => panic!("expected an export error, got {other:?}"),
    }
}

#[test]
fn an_unknown_text_format_is_refused() {
    let dir = temp_dir("text-format");
    let source = write_pdf(&dir, "book.pdf", &["Hello there"]);
    let err = extract_text_inner(&db(), source.to_str().unwrap(), "yaml").unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));
}

// ── Fonts ──────────────────────────────────────────────────────────────

#[test]
fn a_font_that_is_not_embedded_is_listed_as_such() {
    let dir = temp_dir("fonts-plain");
    let source = write_pdf(&dir, "book.pdf", &["Hello there"]);

    let fonts = extract_fonts_inner(&db(), source.to_str().unwrap()).unwrap();
    assert_eq!(fonts.len(), 1);
    assert_eq!(fonts[0].name, "Helvetica");
    assert_eq!(fonts[0].subtype, "Type1");
    assert!(!fonts[0].embedded, "a base-14 font is not embedded");
    assert_eq!(fonts[0].size, None);
}

#[test]
fn an_embedded_font_is_listed_with_its_size() {
    let dir = temp_dir("fonts-embedded");
    let source = write_pdf_with_embedded_font(&dir, "book.pdf");

    let fonts = extract_fonts_inner(&db(), source.to_str().unwrap()).unwrap();
    assert_eq!(fonts.len(), 1);
    assert_eq!(fonts[0].name, "EmbeddedSans");
    assert_eq!(fonts[0].subtype, "TrueType");
    assert!(fonts[0].embedded, "the font carries its own program");
    assert_eq!(fonts[0].size, Some(128));
}

// ── Embedded files ─────────────────────────────────────────────────────

#[test]
fn an_embedded_file_is_written_out() {
    let dir = temp_dir("embedded-ok");
    let source = write_pdf_with_embedded_file(&dir, "book.pdf", "notes.txt");
    let out_dir = dir.join("attachments");

    let written =
        extract_embedded_files_inner(&db(), source.to_str().unwrap(), out_dir.to_str().unwrap())
            .unwrap();

    assert_eq!(written.len(), 1);
    assert_eq!(written[0].name, "notes.txt");
    assert_eq!(written[0].size, 18);
    assert_eq!(
        std::fs::read_to_string(&written[0].path).unwrap(),
        "the attached bytes"
    );
}

#[test]
fn an_embedded_file_whose_name_would_escape_the_directory_is_refused() {
    let dir = temp_dir("embedded-escape");
    let source = write_pdf_with_embedded_file(&dir, "book.pdf", "../escape.txt");
    let out_dir = dir.join("attachments");

    let err =
        extract_embedded_files_inner(&db(), source.to_str().unwrap(), out_dir.to_str().unwrap())
            .unwrap_err();

    match err {
        AppError::Export(message) => assert!(
            message.contains("escape"),
            "the error must name the reason, got {message:?}"
        ),
        other => panic!("expected an export error, got {other:?}"),
    }
    assert!(
        !dir.join("escape.txt").exists(),
        "nothing may be written outside the output directory"
    );
}

// ── Annotation export ──────────────────────────────────────────────────

/// A database with one document and one highlight on page 3.
fn annotation_fixture(dir: &Path) -> (Database, String) {
    let source = write_pdf(dir, "book.pdf", &["Page one", "Page two", "Page three"]);
    let db = db();
    register_document(&db, "doc", &source);

    annotations::create(
        &db,
        CreateAnnotationParams {
            document_id: "doc".into(),
            page_number: 3,
            annotation_type: Some("highlight".into()),
            content: Some("my note".into()),
            color: Some("#facc15".into()),
            selected_text: "the highlighted words".into(),
            rects: vec![crate::database::models::AnnotationRect {
                x: 0.1,
                y: 0.2,
                w: 0.3,
                h: 0.04,
            }],
            rotation: Some(0),
            tags: Some(vec!["exam".into()]),
            // The layer and the precise geometry are for the mark kinds that
            // need them; a plain highlight needs neither.
            layer: None,
            geometry: None,
        },
    )
    .unwrap();

    (db, "doc".to_string())
}

#[test]
fn annotations_are_exported_as_csv() {
    let dir = temp_dir("annotations-csv");
    let (db, document_id) = annotation_fixture(&dir);

    let csv = export_annotations_as_inner(&db, &document_id, "csv").unwrap();
    let mut lines = csv.lines();
    assert_eq!(
        lines.next(),
        Some("id,page,type,color,note,text,tags,rects,rotation")
    );
    let row = lines.next().expect("a row per annotation");
    assert!(row.contains("highlight"), "got {row:?}");
    assert!(row.contains("#facc15"), "got {row:?}");
    assert!(row.contains("my note"), "got {row:?}");
    assert!(row.contains("the highlighted words"), "got {row:?}");
    assert_eq!(lines.next(), None, "there is one annotation, so one row");
}

#[test]
fn annotations_are_exported_as_json() {
    let dir = temp_dir("annotations-json");
    let (db, document_id) = annotation_fixture(&dir);

    let json = export_annotations_as_inner(&db, &document_id, "json").unwrap();
    let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
    let rows = parsed.as_array().expect("an array of annotations");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["page"], 3);
    assert_eq!(rows[0]["type"], "highlight");
    assert_eq!(rows[0]["color"], "#facc15");
    assert_eq!(rows[0]["text"], "the highlighted words");
    assert_eq!(rows[0]["note"], "my note");
    assert_eq!(rows[0]["tags"][0], "exam");
}

#[test]
fn annotations_are_exported_as_xfdf() {
    let dir = temp_dir("annotations-xfdf");
    let (db, document_id) = annotation_fixture(&dir);

    let xfdf = export_annotations_as_inner(&db, &document_id, "xfdf").unwrap();
    assert!(xfdf.contains("<xfdf"), "got {xfdf:?}");
    assert!(xfdf.contains("<annotations>"), "got {xfdf:?}");
    assert!(xfdf.contains("</xfdf>"), "got {xfdf:?}");
    assert!(xfdf.contains("page=\"3\""), "got {xfdf:?}");
    assert!(xfdf.contains("color=\"#facc15\""), "got {xfdf:?}");
    assert!(
        xfdf.contains("contents=\"the highlighted words\""),
        "got {xfdf:?}"
    );
    // The page is 595 by 842 points, so a tenth of the way across and a
    // fifth of the way down is 59.50 and 673.60.
    assert!(
        xfdf.contains("rect=\"59.50,639.92,238.00,673.60\""),
        "got {xfdf:?}"
    );
}

#[test]
fn an_unknown_annotation_format_is_refused() {
    let dir = temp_dir("annotations-format");
    let (db, document_id) = annotation_fixture(&dir);

    for bad in ["yaml", "CSv", "CSV", ""] {
        let err = export_annotations_as_inner(&db, &document_id, bad).unwrap_err();
        assert!(
            matches!(err, AppError::InvalidArgument(_)),
            "{bad:?} must be refused"
        );
    }
}

#[test]
fn annotations_are_written_to_a_file() {
    let dir = temp_dir("annotations-file");
    let (db, document_id) = annotation_fixture(&dir);
    let out = dir.join("highlights.csv");

    export_annotations_to_file_inner(&db, &document_id, "csv", out.to_str().unwrap()).unwrap();

    let written = std::fs::read_to_string(&out).unwrap();
    let expected = export_annotations_as_inner(&db, &document_id, "csv").unwrap();
    assert_eq!(written, expected);
}

#[test]
fn a_document_with_no_annotations_exports_an_empty_table() {
    let dir = temp_dir("annotations-empty");
    let source = write_pdf(&dir, "book.pdf", &["Page one"]);
    let db = db();
    register_document(&db, "doc", &source);

    let csv = export_annotations_as_inner(&db, "doc", "csv").unwrap();
    assert_eq!(csv.lines().count(), 1, "the header and nothing else");
}

#[test]
fn exporting_the_annotations_of_an_unknown_document_is_refused() {
    let dir = temp_dir("annotations-unknown");
    let (db, _document_id) = annotation_fixture(&dir);

    let err = export_annotations_as_inner(&db, "no-such-document", "csv").unwrap_err();
    assert!(
        matches!(err, AppError::NotFound(_)),
        "an unknown document must not come back as an empty table"
    );
}

// ── Images to PDF ──────────────────────────────────────────────────────

#[test]
fn a_png_becomes_a_one_page_pdf() {
    let dir = temp_dir("images-png");
    let image = dir.join("picture.png");
    std::fs::write(&image, png_bytes()).unwrap();
    let out = dir.join("images.pdf");

    let pages = images_to_pdf_inner(
        &db(),
        &[image.to_string_lossy().into_owned()],
        out.to_str().unwrap(),
    )
    .unwrap();
    assert_eq!(pages, 1);

    let doc = lopdf::Document::load(&out).unwrap();
    assert_eq!(doc.get_pages().len(), 1);
    let image = first_image_dictionary(&doc);
    assert_eq!(image.get(b"Width").unwrap().as_i64().unwrap(), 2);
    assert_eq!(image.get(b"Height").unwrap().as_i64().unwrap(), 2);
    assert_eq!(
        image.get(b"Filter").unwrap().as_name_str().unwrap(),
        "FlateDecode"
    );
    assert_eq!(
        image.get(b"ColorSpace").unwrap().as_name_str().unwrap(),
        "DeviceRGB"
    );
}

#[test]
fn a_jpeg_becomes_a_one_page_pdf() {
    let dir = temp_dir("images-jpeg");
    let image = dir.join("picture.jpg");
    std::fs::write(&image, jpeg_bytes()).unwrap();
    let out = dir.join("images.pdf");

    let pages = images_to_pdf_inner(
        &db(),
        &[image.to_string_lossy().into_owned()],
        out.to_str().unwrap(),
    )
    .unwrap();
    assert_eq!(pages, 1);

    let doc = lopdf::Document::load(&out).unwrap();
    let image = first_image_dictionary(&doc);
    assert_eq!(image.get(b"Width").unwrap().as_i64().unwrap(), 16);
    assert_eq!(image.get(b"Height").unwrap().as_i64().unwrap(), 8);
    assert_eq!(
        image.get(b"Filter").unwrap().as_name_str().unwrap(),
        "DCTDecode"
    );
    assert_eq!(
        image.get(b"ColorSpace").unwrap().as_name_str().unwrap(),
        "DeviceGray"
    );
}

#[test]
fn two_images_become_two_pages() {
    let dir = temp_dir("images-two");
    let first = dir.join("one.png");
    let second = dir.join("two.png");
    std::fs::write(&first, png_bytes()).unwrap();
    std::fs::write(&second, png_bytes()).unwrap();
    let out = dir.join("images.pdf");

    let pages = images_to_pdf_inner(
        &db(),
        &[
            first.to_string_lossy().into_owned(),
            second.to_string_lossy().into_owned(),
        ],
        out.to_str().unwrap(),
    )
    .unwrap();

    assert_eq!(pages, 2);
    let doc = lopdf::Document::load(&out).unwrap();
    assert_eq!(doc.get_pages().len(), 2);
}

#[test]
fn an_image_in_a_format_that_cannot_be_embedded_says_why() {
    let dir = temp_dir("images-unknown");
    let image = dir.join("picture.bmp");
    std::fs::write(&image, b"BM not really a bitmap").unwrap();
    let out = dir.join("images.pdf");

    let err = images_to_pdf_inner(
        &db(),
        &[image.to_string_lossy().into_owned()],
        out.to_str().unwrap(),
    )
    .unwrap_err();

    match err {
        AppError::Export(message) => assert!(
            message.contains("JPEG") && message.contains("PNG"),
            "the error must name the formats that are supported, got {message:?}"
        ),
        other => panic!("expected an export error, got {other:?}"),
    }
    assert!(!out.exists(), "a refused export must not write a file");
}

#[test]
fn there_must_be_at_least_one_image() {
    let dir = temp_dir("images-none");
    let out = dir.join("images.pdf");
    let err = images_to_pdf_inner(&db(), &[], out.to_str().unwrap()).unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));
}

// ── Boundary checks ────────────────────────────────────────────────────

#[test]
fn an_empty_path_is_refused() {
    let err = require_source_path("   ").unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));
    let err = require_output_path("").unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));
}

#[test]
fn the_annotation_list_is_the_one_the_reader_sees() {
    // The export reads the same list the annotation panel does, so a
    // trashed highlight is not exported.
    let dir = temp_dir("annotations-trash");
    let (db, document_id) = annotation_fixture(&dir);

    let listed = annotations::list(
        &db,
        &document_id,
        &AnnotationFilter::default(),
        AnnotationSort::Page,
    )
    .unwrap();
    assert_eq!(listed.len(), 1);

    annotations::trash(&db, &listed[0].id).unwrap();
    let csv = export_annotations_as_inner(&db, &document_id, "csv").unwrap();
    assert_eq!(
        csv.lines().count(),
        1,
        "the trashed highlight is not exported"
    );
}

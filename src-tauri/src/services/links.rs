//! Reading a PDF's link annotations and resolving their destinations
//! (features 89, 90).
//!
//! Two kinds of link live in a PDF and they are not interchangeable: an
//! *internal* link names a place in the same file, and an *external* link
//! names a URI somewhere else. A link with neither goes nowhere. They are
//! modelled as one union rather than as a pair of optionals, because
//! "internal page 12" and "external https://example.com" and "nothing" are
//! three different things, and a bag of optionals lets a caller say
//! "internal and external at once".
//!
//! ## The external URI is untrusted
//!
//! A URI in a PDF arrives from a file the reader opened, not from the reader.
//! `javascript:` runs code, `data:` carries a payload, `file:` reaches the
//! reader's own disk, and `vbscript:` is the Windows equivalent of the first.
//! [`check_external_uri`] refuses all of them — and every scheme that is not
//! `http`, `https` or `mailto` — and says which scheme it refused and why.
//! The refusal is visible to the reader, because a link that silently does
//! nothing is the failure nobody can detect.
//!
//! The check is deliberately in the backend. A frontend that remembered to
//! call it would be a frontend that could forget to call it.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::library;

/// The URI schemes a link is allowed to point at.
const ALLOWED_SCHEMES: [&str; 3] = ["http", "https", "mailto"];

/// What kind of link the reader is looking at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LinkKind {
    /// Goes to a place inside the same document.
    Internal,
    /// Goes to a URI somewhere else.
    External,
    /// Goes nowhere.
    None,
}

/// Where a link goes.
///
/// A union, not a bag of optionals: exactly one of these is true of any link.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LinkTarget {
    /// A place inside the document.
    Internal {
        /// 1-based page number.
        page: i64,
        /// The y coordinate the destination names, in PDF user space.
        ///
        /// `None` when the destination does not name one — `/Fit`, or a
        /// `/XYZ` whose vertical coordinate is null.
        y: Option<f64>,
    },
    /// A URI outside the document.
    External {
        /// The URI exactly as the file wrote it.
        ///
        /// Untrusted. It is checked by [`check_external_uri`] before anything
        /// opens it.
        uri: String,
    },
    /// Nowhere: the annotation has no destination this reader can follow.
    None,
}

impl LinkTarget {
    /// The affordance to offer the reader for this target.
    ///
    /// Derived rather than stored, so the kind and the target can never
    /// disagree about what a link does.
    pub fn kind(&self) -> LinkKind {
        match self {
            LinkTarget::Internal { .. } => LinkKind::Internal,
            LinkTarget::External { .. } => LinkKind::External,
            LinkTarget::None => LinkKind::None,
        }
    }
}

/// Where on the page a link sits.
///
/// PDF user space: the origin is the bottom-left of the page box and y grows
/// upwards, which is the opposite of the browser's page coordinates. The
/// reader's own rotation is not applied — a rectangle in the file's own frame
/// is what the file says.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct LinkRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// One link annotation on a page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PageLink {
    /// The annotation's identity, as `object-generation`.
    ///
    /// The annotation's object id, which is unique in the document. The PDF
    /// `/NM` name is *not* used: it is optional, and two annotations may
    /// share one.
    pub id: String,
    /// Where the link sits on the page.
    pub rect: LinkRect,
    /// What kind of link it is.
    pub kind: LinkKind,
    /// Where it goes.
    pub target: LinkTarget,
}

/// A destination inside the document, resolved.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ResolvedLink {
    /// 1-based page number.
    pub page: i64,
    /// The y coordinate, in PDF user space, when the destination names one.
    pub y: Option<f64>,
}

/// A parsed PDF, with the page index the destinations need.
struct LoadedDocument {
    document: lopdf::Document,
    /// Page object ids, keyed by 1-based page number.
    pages: std::collections::BTreeMap<u32, lopdf::ObjectId>,
    /// The reverse of `pages`: a page number, keyed by object id.
    page_numbers: std::collections::HashMap<lopdf::ObjectId, u32>,
}

impl LoadedDocument {
    /// Reads a file and indexes its pages.
    fn load(path: &Path) -> AppResult<Self> {
        let bytes = std::fs::read(path).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                AppError::NotFound(path.display().to_string())
            } else {
                AppError::Io(e)
            }
        })?;

        let document = lopdf::Document::load_mem(&bytes)
            .map_err(|e| AppError::Pdf(format!("could not parse {}: {e}", path.display())))?;

        let pages = document.get_pages();
        let page_numbers = pages
            .iter()
            .map(|(number, id)| (*id, *number))
            .collect::<std::collections::HashMap<_, _>>();

        Ok(LoadedDocument {
            document,
            pages,
            page_numbers,
        })
    }

    /// The object id of a 1-based page.
    fn page_object(&self, page: i64) -> AppResult<lopdf::ObjectId> {
        if page < 1 {
            return Err(AppError::InvalidArgument(format!(
                "page {page} does not exist: pages are numbered from 1"
            )));
        }
        self.pages
            .get(&(page as u32))
            .copied()
            .ok_or_else(|| AppError::NotFound(format!("page {page}")))
    }

    /// The link annotations on a page, with the ids that name them.
    ///
    /// Annotations that are not links — a widget, a popup — are skipped, and
    /// a page with no annotations at all is an empty list rather than an
    /// error.
    fn annotations(&self, page_id: lopdf::ObjectId) -> Vec<(lopdf::ObjectId, lopdf::Dictionary)> {
        let Ok(page) = self.document.get_dictionary(page_id) else {
            return Vec::new();
        };
        let Ok(annots) = page.get(b"Annots") else {
            return Vec::new();
        };
        let Ok(array) = annots.as_array() else {
            return Vec::new();
        };

        array
            .iter()
            .filter_map(|object| {
                let id = object.as_reference().ok()?;
                let dictionary = self.document.get_dictionary(id).ok()?;
                Some((id, dictionary.clone()))
            })
            .collect()
    }

    /// The links on a page, ready for the reader.
    fn page_links(&self, page_id: lopdf::ObjectId) -> Vec<PageLink> {
        self.annotations(page_id)
            .into_iter()
            .filter(|(_, dictionary)| {
                dictionary
                    .get(b"Subtype")
                    .ok()
                    .and_then(|value| value.as_name().ok())
                    == Some(&b"Link"[..])
            })
            .map(|(id, dictionary)| {
                let target = self.target_of(&dictionary);
                PageLink {
                    id: annotation_key(id),
                    rect: rect_of(&dictionary),
                    kind: target.kind(),
                    target,
                }
            })
            .collect()
    }

    /// What a link annotation points at.
    fn target_of(&self, dictionary: &lopdf::Dictionary) -> LinkTarget {
        // `/Dest` first: a link with an explicit destination and an action is
        // malformed, and the explicit destination is the one a reader meant.
        if let Ok(dest) = dictionary.get(b"Dest") {
            if let Some(target) = self.internal_target(dest) {
                return target;
            }
        }
        if let Ok(action) = dictionary.get(b"A") {
            if let Some(target) = self.action_target(action) {
                return target;
            }
        }
        LinkTarget::None
    }

    /// The target of a `/Dest` value, when it names a place in the document.
    fn internal_target(&self, dest: &lopdf::Object) -> Option<LinkTarget> {
        let array = match dest {
            lopdf::Object::Array(array) => array.clone(),
            lopdf::Object::Reference(id) => {
                self.document.get_object(*id).ok()?.as_array().ok()?.clone()
            }
            // A named destination: a name or a string that the document's
            // destination dictionary resolves.
            lopdf::Object::Name(name) => self.named_destination(name)?,
            lopdf::Object::String(bytes, _) => self.named_destination(bytes)?,
            _ => return None,
        };
        self.destination_target(&array)
    }

    /// A destination array, resolved to a page and a y coordinate.
    fn destination_target(&self, array: &[lopdf::Object]) -> Option<LinkTarget> {
        let page = self.page_number_for(array.first()?)?;
        Some(LinkTarget::Internal {
            page: i64::from(page),
            y: destination_y(array),
        })
    }

    /// The page a destination names.
    ///
    /// A destination names the page's *object*, not its number; older files
    /// name the number directly.
    fn page_number_for(&self, target: &lopdf::Object) -> Option<u32> {
        match target {
            lopdf::Object::Reference(id) => self.page_numbers.get(id).copied(),
            lopdf::Object::Integer(number) => u32::try_from(*number).ok(),
            _ => None,
        }
    }

    /// The target of an action dictionary.
    fn action_target(&self, action: &lopdf::Object) -> Option<LinkTarget> {
        let dictionary = self.dictionary_of(action)?;
        let kind = dictionary.get(b"S").ok()?.as_name().ok()?;

        match kind {
            b"URI" => {
                let uri = dictionary.get(b"URI").ok()?;
                Some(LinkTarget::External {
                    uri: uri.as_string().ok()?.into_owned(),
                })
            }
            b"GoTo" => {
                let dest = dictionary.get(b"D").ok()?;
                self.internal_target(dest)
            }
            // Everything else — `/JavaScript`, `/Launch`, `/GoToR`,
            // `/SubmitForm`, `/ImportData`, `/Movie`, `/Sound` and the rest —
            // goes nowhere. Some of them can run code, some can open another
            // file, and none of them is a place in this document.
            _ => None,
        }
    }

    /// A dictionary, whether it is inline or behind a reference.
    fn dictionary_of(&self, object: &lopdf::Object) -> Option<lopdf::Dictionary> {
        match object {
            lopdf::Object::Dictionary(dictionary) => Some(dictionary.clone()),
            lopdf::Object::Reference(id) => self.document.get_dictionary(*id).ok().cloned(),
            _ => None,
        }
    }

    /// A named destination, looked up in the document's destination tables.
    fn named_destination(&self, name: &[u8]) -> Option<Vec<lopdf::Object>> {
        let catalog = self.document.catalog().ok()?;

        // The PDF 1.1 style: a flat dictionary on the catalog.
        if let Ok(dests) = catalog.get(b"Dests") {
            if let Some(dictionary) = self.dictionary_of(dests) {
                if let Ok(value) = dictionary.get(name) {
                    if let Some(array) = self.array_of(value) {
                        return Some(array);
                    }
                }
            }
        }

        // The PDF 1.2 style: a name tree under `/Names`.
        if let Ok(names) = catalog.get(b"Names") {
            if let Some(dictionary) = self.dictionary_of(names) {
                if let Ok(dests) = dictionary.get(b"Dests") {
                    return self.name_tree_lookup(dests, name, 0);
                }
            }
        }

        None
    }

    /// Looks a name up in a PDF name tree.
    ///
    /// The walk is bounded: a malformed file can point the tree at itself, and
    /// a name tree that loops would hang the reader on a page.
    fn name_tree_lookup(
        &self,
        node: &lopdf::Object,
        name: &[u8],
        depth: usize,
    ) -> Option<Vec<lopdf::Object>> {
        if depth > 16 {
            return None;
        }
        let dictionary = self.dictionary_of(node)?;

        if let Ok(names) = dictionary.get(b"Names") {
            if let Some(array) = self.array_of(names) {
                // The array alternates name, value, name, value…
                let mut index = 0;
                while index + 1 < array.len() {
                    if let Ok(candidate) = array[index].as_str() {
                        if candidate == name {
                            return self.array_of(&array[index + 1]);
                        }
                    }
                    index += 2;
                }
            }
        }

        if let Ok(kids) = dictionary.get(b"Kids") {
            if let Some(array) = self.array_of(kids) {
                for kid in array {
                    if let Some(found) = self.name_tree_lookup(&kid, name, depth + 1) {
                        return Some(found);
                    }
                }
            }
        }

        None
    }

    /// An array, whether it is inline or behind a reference.
    fn array_of(&self, object: &lopdf::Object) -> Option<Vec<lopdf::Object>> {
        match object {
            lopdf::Object::Array(array) => Some(array.clone()),
            lopdf::Object::Reference(id) => {
                self.document.get_object(*id).ok()?.as_array().ok().cloned()
            }
            _ => None,
        }
    }
}

/// A number in a PDF object, as an `f64`.
///
/// `lopdf`'s own `as_float` narrows to `f32`, which loses the precision a
/// page coordinate can need.
fn number(object: &lopdf::Object) -> Option<f64> {
    match object {
        lopdf::Object::Integer(value) => Some(*value as f64),
        lopdf::Object::Real(value) => Some(f64::from(*value)),
        _ => None,
    }
}

/// The y coordinate a destination names, if it names one.
///
/// `/XYZ` carries a vertical coordinate as its third element and `/FitH` as
/// its second; the rest of the destination types fit the page and name no
/// position.
fn destination_y(array: &[lopdf::Object]) -> Option<f64> {
    let kind = array.get(1)?.as_name().ok()?;
    match kind {
        b"XYZ" => array.get(3).and_then(number),
        b"FitH" => array.get(2).and_then(number),
        _ => None,
    }
}

/// A link annotation's rectangle, normalised to a position and a size.
fn rect_of(dictionary: &lopdf::Dictionary) -> LinkRect {
    let empty = LinkRect {
        x: 0.0,
        y: 0.0,
        width: 0.0,
        height: 0.0,
    };
    let Ok(value) = dictionary.get(b"Rect") else {
        return empty;
    };
    let Ok(corners) = value.as_array() else {
        return empty;
    };
    let corners: Vec<f64> = corners.iter().filter_map(number).collect();
    if corners.len() < 4 {
        return empty;
    }

    let (x1, y1) = (corners[0], corners[1]);
    let (x2, y2) = (corners[2], corners[3]);
    LinkRect {
        x: x1.min(x2),
        y: y1.min(y2),
        width: (x2 - x1).abs(),
        height: (y2 - y1).abs(),
    }
}

/// The identity of an annotation: its object id, as `object-generation`.
fn annotation_key(id: lopdf::ObjectId) -> String {
    format!("{}-{}", id.0, id.1)
}

/// The scheme a URI names, if it names one.
///
/// The cleaning is the point. A browser strips tab and newline from anywhere
/// in a URL and trims leading and trailing whitespace and control
/// characters, so `java\tscript:alert(1)` is a `javascript:` URL to every
/// browser that has ever parsed one. A scheme check that does not do the same
/// cleaning is a scheme check that can be walked around.
fn uri_scheme(uri: &str) -> Option<String> {
    let cleaned: String = uri
        .chars()
        .filter(|c| !matches!(c, '\t' | '\n' | '\r'))
        .collect();
    let cleaned = cleaned.trim_matches(|c: char| c <= ' ' || c == '\u{7f}');

    let colon = cleaned.find(':')?;
    let scheme = &cleaned[..colon];
    if scheme.is_empty() {
        return None;
    }

    let mut characters = scheme.chars();
    let first = characters.next()?;
    if !first.is_ascii_alphabetic() {
        return None;
    }
    if !characters.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')) {
        return None;
    }

    Some(scheme.to_ascii_lowercase())
}

/// The reason a scheme is refused.
fn refusal_for(scheme: &str) -> String {
    match scheme {
        "javascript" => {
            format!("refusing the \"{scheme}\" scheme: it can run code inside the reader")
        }
        "vbscript" => {
            format!("refusing the \"{scheme}\" scheme: it can run code inside the reader")
        }
        "data" => {
            format!("refusing the \"{scheme}\" scheme: it can carry a payload the reader would run")
        }
        "file" => format!("refusing the \"{scheme}\" scheme: it can reach the reader's own files"),
        _ => format!(
            "refusing the \"{scheme}\" scheme: only http, https and mailto links are followed"
        ),
    }
}

/// Checks that a URI from a PDF may be opened (feature 90).
///
/// Refuses `javascript:`, `data:`, `file:`, `vbscript:`, and every other
/// scheme that is not `http`, `https` or `mailto`. The error names the
/// scheme it refused, so the reader can be told why the link was not
/// followed.
///
/// # Errors
/// [`AppError::InvalidArgument`] when the scheme is not allowed.
pub fn check_external_uri(uri: &str) -> AppResult<()> {
    match uri_scheme(uri) {
        Some(scheme) if ALLOWED_SCHEMES.contains(&scheme.as_str()) => Ok(()),
        Some(scheme) => Err(AppError::InvalidArgument(refusal_for(&scheme))),
        None => Err(AppError::InvalidArgument(
            "refusing a link with no scheme: only http, https and mailto links are followed".into(),
        )),
    }
}

/// The link annotations on one page (feature 89).
///
/// A page with no links is an empty list, not an error.
///
/// # Errors
/// [`AppError::NotFound`] if the document or the page is unknown;
/// [`AppError::Pdf`] if the file is not a readable PDF.
pub fn links(db: &Database, document_id: &str, page: i64) -> AppResult<Vec<PageLink>> {
    let document = library::get(db, document_id)?;
    let path = Path::new(&document.path);
    let loaded = LoadedDocument::load(path)?;
    let page_id = loaded.page_object(page)?;
    Ok(loaded.page_links(page_id))
}

/// Resolves one internal link to the page it points at (feature 89).
///
/// # Errors
/// [`AppError::NotFound`] if there is no such link on that page;
/// [`AppError::InvalidArgument`] if the link's destination cannot be
/// resolved. Both name the link: a link that silently does nothing is the
/// failure a reader cannot detect.
pub fn resolve_internal(
    db: &Database,
    document_id: &str,
    page: i64,
    annotation_id: &str,
) -> AppResult<ResolvedLink> {
    let document = library::get(db, document_id)?;
    let path = Path::new(&document.path);
    let loaded = LoadedDocument::load(path)?;
    let page_id = loaded.page_object(page)?;

    let found = loaded
        .annotations(page_id)
        .into_iter()
        .find(|(id, _)| annotation_key(*id) == annotation_id);

    let Some((_, dictionary)) = found else {
        return Err(AppError::NotFound(format!(
            "link {annotation_id} is not on page {page}"
        )));
    };

    match loaded.target_of(&dictionary) {
        LinkTarget::Internal { page, y } => Ok(ResolvedLink { page, y }),
        LinkTarget::External { .. } => Err(AppError::InvalidArgument(format!(
            "link {annotation_id} points outside the document"
        ))),
        LinkTarget::None => Err(AppError::InvalidArgument(format!(
            "the destination of link {annotation_id} could not be resolved"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::models::CreateDocumentParams;
    use lopdf::dictionary;
    use std::path::PathBuf;

    /// Builds a three-page PDF whose first page carries one internal link and
    /// one external link.
    fn write_pdf_with_links(dir: &Path, name: &str) -> PathBuf {
        let mut document = lopdf::Document::with_version("1.7");

        let pages_id = document.new_object_id();
        let font_id = document.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        let content_id = document.add_object(lopdf::Stream::new(
            dictionary! {},
            b"BT /F1 12 Tf 72 720 Td (x) Tj ET".to_vec(),
        ));

        let mut page_ids = Vec::new();
        for _ in 0..3 {
            let page_id = document.add_object(dictionary! {
                "Type" => "Page",
                "Parent" => pages_id,
                "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
                "Resources" => dictionary! {
                    "Font" => dictionary! { "F1" => font_id },
                },
                "Contents" => content_id,
            });
            page_ids.push(page_id);
        }

        // An internal link: a `/Dest` naming the third page and a height.
        let internal_id = document.add_object(dictionary! {
            "Type" => "Annot",
            "Subtype" => "Link",
            "Rect" => vec![10.into(), 20.into(), 110.into(), 40.into()],
            "Border" => vec![0.into(), 0.into(), 1.into()],
            "Dest" => vec![
                lopdf::Object::Reference(page_ids[2]),
                lopdf::Object::Name(b"XYZ".to_vec()),
                lopdf::Object::Null,
                700.into(),
                lopdf::Object::Null,
            ],
        });

        // An external link: a `/URI` action.
        let external_id = document.add_object(dictionary! {
            "Type" => "Annot",
            "Subtype" => "Link",
            "Rect" => vec![200.into(), 300.into(), 260.into(), 320.into()],
            "Border" => vec![0.into(), 0.into(), 1.into()],
            "A" => dictionary! {
                "Type" => "Action",
                "S" => "URI",
                "URI" => lopdf::Object::string_literal("https://example.com/notes"),
            },
        });

        document.objects.insert(
            page_ids[0],
            lopdf::Object::Dictionary(dictionary! {
                "Type" => "Page",
                "Parent" => pages_id,
                "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
                "Resources" => dictionary! {
                    "Font" => dictionary! { "F1" => font_id },
                },
                "Contents" => content_id,
                "Annots" => vec![
                    lopdf::Object::Reference(internal_id),
                    lopdf::Object::Reference(external_id),
                ],
            }),
        );

        document.objects.insert(
            pages_id,
            lopdf::Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => page_ids.iter().map(|id| lopdf::Object::Reference(*id)).collect::<Vec<_>>(),
                "Count" => i64::try_from(page_ids.len()).unwrap(),
            }),
        );

        let catalog_id = document.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        document.trailer.set("Root", catalog_id);

        let path = dir.join(name);
        document.save(&path).unwrap();
        path
    }

    /// Builds a one-page PDF with no annotations at all.
    fn write_pdf_without_links(dir: &Path, name: &str) -> PathBuf {
        let mut document = lopdf::Document::with_version("1.7");
        let pages_id = document.new_object_id();
        let page_id = document.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
        });
        document.objects.insert(
            pages_id,
            lopdf::Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![lopdf::Object::Reference(page_id)],
                "Count" => 1,
            }),
        );
        let catalog_id = document.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        document.trailer.set("Root", catalog_id);

        let path = dir.join(name);
        document.save(&path).unwrap();
        path
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("papyrus-links-{tag}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn library_with(db: &Database, path: &Path) -> String {
        library::create(
            db,
            CreateDocumentParams {
                title: "Linked".into(),
                author: String::new(),
                path: path.display().to_string(),
                hash: "hash-links".into(),
                pages: 3,
                file_size: 0,
                cover_path: None,
                subject: None,
                keywords: None,
                creator: None,
                producer: None,
            },
        )
        .unwrap()
        .id
    }

    #[test]
    fn the_links_on_a_page_are_read_with_their_rectangles() {
        let dir = temp_dir("read");
        let path = write_pdf_with_links(&dir, "links.pdf");
        let db = Database::open_in_memory().unwrap();
        let id = library_with(&db, &path);

        let links = links(&db, &id, 1).unwrap();

        assert_eq!(links.len(), 2);

        let internal = links
            .iter()
            .find(|link| link.kind == LinkKind::Internal)
            .expect("an internal link");
        assert_eq!(internal.rect.x, 10.0);
        assert_eq!(internal.rect.y, 20.0);
        assert_eq!(internal.rect.width, 100.0);
        assert_eq!(internal.rect.height, 20.0);

        let external = links
            .iter()
            .find(|link| link.kind == LinkKind::External)
            .expect("an external link");
        assert_eq!(external.rect.x, 200.0);
        assert_eq!(external.rect.width, 60.0);
    }

    #[test]
    fn an_internal_link_names_the_page_it_points_at() {
        let dir = temp_dir("internal");
        let path = write_pdf_with_links(&dir, "links.pdf");
        let db = Database::open_in_memory().unwrap();
        let id = library_with(&db, &path);

        let links = links(&db, &id, 1).unwrap();
        let internal = links
            .iter()
            .find(|link| link.kind == LinkKind::Internal)
            .unwrap();

        match &internal.target {
            LinkTarget::Internal { page, y } => {
                assert_eq!(*page, 3, "the destination names the third page");
                assert_eq!(*y, Some(700.0));
            }
            other => panic!("expected an internal target, got {other:?}"),
        }
    }

    #[test]
    fn an_external_link_carries_the_uri_the_file_wrote() {
        let dir = temp_dir("external");
        let path = write_pdf_with_links(&dir, "links.pdf");
        let db = Database::open_in_memory().unwrap();
        let id = library_with(&db, &path);

        let links = links(&db, &id, 1).unwrap();
        let external = links
            .iter()
            .find(|link| link.kind == LinkKind::External)
            .unwrap();

        match &external.target {
            LinkTarget::External { uri } => assert_eq!(uri, "https://example.com/notes"),
            other => panic!("expected an external target, got {other:?}"),
        }
    }

    #[test]
    fn a_page_with_no_links_is_an_empty_list() {
        let dir = temp_dir("empty");
        let path = write_pdf_without_links(&dir, "plain.pdf");
        let db = Database::open_in_memory().unwrap();
        let id = library_with(&db, &path);

        let links = links(&db, &id, 1).unwrap();

        assert!(links.is_empty(), "a page without links is not an error");
    }

    #[test]
    fn resolving_an_internal_link_gives_the_page_and_the_height() {
        let dir = temp_dir("resolve");
        let path = write_pdf_with_links(&dir, "links.pdf");
        let db = Database::open_in_memory().unwrap();
        let id = library_with(&db, &path);

        let links = links(&db, &id, 1).unwrap();
        let internal = links
            .iter()
            .find(|link| link.kind == LinkKind::Internal)
            .unwrap();

        let resolved = resolve_internal(&db, &id, 1, &internal.id).unwrap();

        assert_eq!(resolved.page, 3);
        assert_eq!(resolved.y, Some(700.0));
    }

    #[test]
    fn resolving_a_link_that_is_not_there_names_the_link() {
        let dir = temp_dir("missing");
        let path = write_pdf_with_links(&dir, "links.pdf");
        let db = Database::open_in_memory().unwrap();
        let id = library_with(&db, &path);

        let err = resolve_internal(&db, &id, 1, "99-0").unwrap_err();

        assert!(
            err.to_string().contains("99-0"),
            "the error must name the link: {err}"
        );
    }

    #[test]
    fn a_javascript_uri_is_refused_and_the_error_names_the_scheme() {
        let err = check_external_uri("javascript:alert(1)").unwrap_err();

        let message = err.to_string();
        assert!(
            message.contains("javascript"),
            "the error must name the scheme it refused: {message}"
        );
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn a_javascript_uri_split_by_a_tab_is_still_refused() {
        // A browser strips tab and newline from anywhere in a URL, so this is
        // a javascript: URL to every browser that has parsed one.
        let err = check_external_uri("java\tscript:alert(1)").unwrap_err();

        assert!(
            err.to_string().contains("javascript"),
            "the error must name the scheme it refused: {err}"
        );
    }

    #[test]
    fn the_dangerous_schemes_are_all_refused() {
        for uri in [
            "javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "file:///etc/passwd",
            "vbscript:msgbox(1)",
            "ftp://example.com/file",
            "chrome://settings",
        ] {
            let err = check_external_uri(uri).unwrap_err();
            assert!(
                matches!(err, AppError::InvalidArgument(_)),
                "{uri} must be refused"
            );
        }
    }

    #[test]
    fn the_allowed_schemes_are_accepted() {
        for uri in [
            "http://example.com",
            "https://example.com/page?a=1",
            "mailto:someone@example.com",
            "HTTPS://EXAMPLE.COM",
        ] {
            assert!(check_external_uri(uri).is_ok(), "{uri} must be allowed");
        }
    }

    #[test]
    fn a_link_with_no_scheme_is_refused() {
        let err = check_external_uri("example.com/page").unwrap_err();

        assert!(
            err.to_string().contains("no scheme"),
            "the error must say the link had no scheme: {err}"
        );
    }

    #[test]
    fn the_scheme_is_matched_case_insensitively() {
        assert!(check_external_uri("JaVaScRiPt:alert(1)").is_err());
        assert!(check_external_uri("HtTp://example.com").is_ok());
    }
}

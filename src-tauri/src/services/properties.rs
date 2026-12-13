//! Document properties, metadata editing and permission flags (features
//! 109–114).
//!
//! A document's *properties* are facts about the PDF file: the version it
//! declares, how many bytes it is, how many pages it has, how big its first
//! page is, and whether it restricts what a reader may do with it. Those come
//! from the file, never from the library row, because the library row only
//! remembers what the reader renamed the document.
//!
//! The editable *metadata* is the one place the two meet. A field reports the
//! value the reader has set in the library when there is one, and the value the
//! file declares otherwise. A field nobody has set and the file does not
//! declare is **empty**, not absent — a reader looking for the author of an
//! anonymous document has to see that the field exists and is empty, so the
//! panel shows it rather than hiding it.
//!
//! ## Editing renames the document in the library, not in the file
//!
//! [`update_metadata`] writes the library row. It does not rewrite the PDF:
//! writing metadata into a PDF means rewriting the file, which is a different
//! feature (the "save as a flattened copy" work), and doing it here would mean
//! the library and the file could disagree in a way nothing would report. The
//! panel says so in as many words.
//!
//! ## The file is read twice
//!
//! [`pdf::inspect`] extracts the metadata and the geometry; the permission
//! flags live in the file's encryption dictionary, which `inspect` does not
//! expose, so they need a second read. Both reads are of a file the OS has in
//! cache, and the alternative — a second PDF parser — is worse.

use std::path::Path;

use rusqlite::ToSql;
use serde::{Deserialize, Serialize};

use crate::database::models::{Document, PageDimensions};
use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::{library, pdf};

/// Everything the properties panel shows about a document.
///
/// Not `PartialEq`: the shared [`PageDimensions`] model does not derive it,
/// and comparing two properties by hand would be a test that pins the
/// internals rather than the behaviour.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentProperties {
    /// The document's title. Empty when nothing has set one.
    pub title: String,
    /// The document's author. Empty when the document names none.
    pub author: String,
    /// The document's subject. Empty when the document names none.
    pub subject: String,
    /// The document's keywords. Empty when the document names none.
    pub keywords: String,
    /// The application that created the document.
    pub creator: String,
    /// The application that produced the file.
    pub producer: String,
    /// The PDF version the header declares, e.g. `"1.7"`.
    pub version: String,
    /// The file's size in bytes.
    pub file_size: u64,
    /// How many pages the document has.
    pub pages: u32,
    /// The first page's size in PDF points, or `None` for a document with no
    /// pages.
    pub page_dimensions: Option<PageDimensions>,
    /// Whether the file restricts what a reader may do with it.
    pub restricted: bool,
}

/// The metadata fields a reader may edit.
///
/// A closed set, and the reason is the SQL. The column each field writes to
/// comes from [`EditableMetadataField::column`], which is a `match` over these
/// variants and returns a literal — so no caller-supplied string can reach the
/// statement. The alternative, a field name arriving over IPC and being
/// interpolated into an `UPDATE`, is the injection the whitelist pattern in
/// [`crate::services::library`] exists to prevent.
///
/// Named `EditableMetadataField` and not `MetadataField` because the data
/// layer already has a `MetadataField`: that one is the set of fields a
/// *search* can narrow on, and it includes a tag, which is not a column on
/// `documents` at all. Two enums with one name and two meanings is a bug
/// waiting for the place they meet.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EditableMetadataField {
    Title,
    Author,
    Subject,
    Keywords,
    Creator,
    Producer,
}

impl EditableMetadataField {
    /// Every field, in the order the panel shows them.
    pub const ALL: [EditableMetadataField; 6] = [
        EditableMetadataField::Title,
        EditableMetadataField::Author,
        EditableMetadataField::Subject,
        EditableMetadataField::Keywords,
        EditableMetadataField::Creator,
        EditableMetadataField::Producer,
    ];

    /// The `documents` column this field writes.
    ///
    /// Always a literal, never derived from a caller's string.
    fn column(self) -> &'static str {
        match self {
            EditableMetadataField::Title => "title",
            EditableMetadataField::Author => "author",
            EditableMetadataField::Subject => "subject",
            EditableMetadataField::Keywords => "keywords",
            EditableMetadataField::Creator => "creator",
            EditableMetadataField::Producer => "producer",
        }
    }
}

/// A partial edit over the metadata fields.
///
/// Only the fields that are `Some` are written. `None` means "the caller did
/// not mention this field", which is different from "set this field to
/// nothing" — serde reads an absent key and an explicit `null` the same way,
/// so a nullable field cannot say both.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct UpdateMetadataParams {
    pub title: Option<String>,
    pub author: Option<String>,
    pub subject: Option<String>,
    pub keywords: Option<String>,
    pub creator: Option<String>,
    pub producer: Option<String>,
}

impl UpdateMetadataParams {
    /// The value for one field, when the caller set it.
    fn get(&self, field: EditableMetadataField) -> Option<&String> {
        match field {
            EditableMetadataField::Title => self.title.as_ref(),
            EditableMetadataField::Author => self.author.as_ref(),
            EditableMetadataField::Subject => self.subject.as_ref(),
            EditableMetadataField::Keywords => self.keywords.as_ref(),
            EditableMetadataField::Creator => self.creator.as_ref(),
            EditableMetadataField::Producer => self.producer.as_ref(),
        }
    }
}

/// An operation the file forbids.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ForbiddenOperation {
    /// Printing the document.
    Print,
    /// Changing the document's contents.
    Modify,
    /// Copying text and graphics out of the document.
    Copy,
    /// Adding annotations to the document.
    Annotate,
    /// Filling in the document's form fields.
    FillForms,
    /// Extracting the document for a screen reader.
    ExtractForAccessibility,
    /// Inserting, rotating or deleting pages.
    Assemble,
    /// Printing at a resolution higher than 300 dpi.
    PrintHighResolution,
}

/// What the file's encryption dictionary says about it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Permissions {
    /// Whether the file declares an encryption dictionary at all.
    pub encrypted: bool,
    /// Whether the encryption dictionary declares an owner password.
    ///
    /// Read from the dictionary's `/O` entry, which the standard security
    /// handler writes whenever an owner password is set. It does **not** say
    /// whether a *user* password is needed to open the file: that depends on
    /// the revision and the algorithm, and this module does not claim to have
    /// tried it.
    pub owner_password: bool,
    /// The raw `/P` value, when the file declares one.
    pub raw: Option<i64>,
    /// The operations the file forbids, in a stable order.
    pub forbidden: Vec<ForbiddenOperation>,
}

impl Permissions {
    /// Whether the file forbids anything at all.
    pub fn is_restricted(&self) -> bool {
        !self.forbidden.is_empty()
    }
}

/// Bit 3 of `/P`: printing.
const PERMISSION_PRINT: i64 = 1 << 2;
/// Bit 4 of `/P`: modifying the contents.
const PERMISSION_MODIFY: i64 = 1 << 3;
/// Bit 5 of `/P`: copying.
const PERMISSION_COPY: i64 = 1 << 4;
/// Bit 6 of `/P`: adding annotations.
const PERMISSION_ANNOTATE: i64 = 1 << 5;
/// Bit 9 of `/P`: filling in form fields.
const PERMISSION_FILL_FORMS: i64 = 1 << 8;
/// Bit 10 of `/P`: extracting for accessibility.
const PERMISSION_EXTRACT_ACCESSIBILITY: i64 = 1 << 9;
/// Bit 11 of `/P`: assembling the document.
const PERMISSION_ASSEMBLE: i64 = 1 << 10;
/// Bit 12 of `/P`: printing at high resolution.
const PERMISSION_PRINT_HIGH_RESOLUTION: i64 = 1 << 11;

/// The operations a `/P` value forbids.
///
/// The bits are the ones the PDF specification names. The reserved bits are
/// ignored: they carry no permission, and readers disagree about what they
/// should be set to.
fn forbidden_operations(raw: i64) -> Vec<ForbiddenOperation> {
    let mut forbidden = Vec::new();
    if raw & PERMISSION_PRINT == 0 {
        forbidden.push(ForbiddenOperation::Print);
    }
    if raw & PERMISSION_MODIFY == 0 {
        forbidden.push(ForbiddenOperation::Modify);
    }
    if raw & PERMISSION_COPY == 0 {
        forbidden.push(ForbiddenOperation::Copy);
    }
    if raw & PERMISSION_ANNOTATE == 0 {
        forbidden.push(ForbiddenOperation::Annotate);
    }
    if raw & PERMISSION_FILL_FORMS == 0 {
        forbidden.push(ForbiddenOperation::FillForms);
    }
    if raw & PERMISSION_EXTRACT_ACCESSIBILITY == 0 {
        forbidden.push(ForbiddenOperation::ExtractForAccessibility);
    }
    if raw & PERMISSION_ASSEMBLE == 0 {
        forbidden.push(ForbiddenOperation::Assemble);
    }
    if raw & PERMISSION_PRINT_HIGH_RESOLUTION == 0 {
        forbidden.push(ForbiddenOperation::PrintHighResolution);
    }
    forbidden
}

/// Reads the permission flags out of an already-parsed document.
fn permissions_of(document: &lopdf::Document) -> Permissions {
    let Ok(encryption) = document.get_encrypted() else {
        return Permissions {
            encrypted: false,
            owner_password: false,
            raw: None,
            forbidden: Vec::new(),
        };
    };

    let raw = encryption
        .get(b"P")
        .ok()
        .and_then(|value| value.as_i64().ok());
    Permissions {
        encrypted: true,
        owner_password: encryption.has(b"O"),
        forbidden: raw.map(forbidden_operations).unwrap_or_default(),
        raw,
    }
}

/// Reads the permission flags out of a file.
///
/// # Errors
/// [`AppError::NotFound`] if the file is missing; [`AppError::Pdf`] if it is
/// not a readable PDF.
fn permissions_of_path(path: &Path) -> AppResult<Permissions> {
    let bytes = std::fs::read(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            AppError::NotFound(path.display().to_string())
        } else {
            AppError::Io(e)
        }
    })?;

    let document = lopdf::Document::load_mem(&bytes)
        .map_err(|e| AppError::Pdf(format!("could not parse {}: {e}", path.display())))?;

    Ok(permissions_of(&document))
}

/// Turns a missing file into an error that says the file has moved.
///
/// A document whose file has been moved is an error naming the path, not an
/// empty panel: an empty panel says "this PDF has no properties", which is a
/// different and wrong claim.
fn file_error(path: &Path, err: AppError) -> AppError {
    match err {
        AppError::NotFound(_) => AppError::NotFound(format!(
            "the file for this document has moved: {}",
            path.display()
        )),
        other => other,
    }
}

/// The effective value of a metadata field.
///
/// The library row wins when the reader has set it; the file's own value is
/// the fallback. Both are trimmed, and an empty result stays empty rather than
/// becoming absent.
fn effective(library_value: &str, file_value: &Option<String>) -> String {
    if library_value.trim().is_empty() {
        file_value.clone().unwrap_or_default()
    } else {
        library_value.trim().to_string()
    }
}

/// Reads a document's properties (features 109–114).
///
/// # Errors
/// [`AppError::NotFound`] if the document is unknown or its file has moved;
/// [`AppError::Pdf`] if the file is not a readable PDF.
pub fn properties(db: &Database, document_id: &str) -> AppResult<DocumentProperties> {
    let document = library::get(db, document_id)?;
    let path = Path::new(&document.path);

    let info = pdf::inspect(path).map_err(|err| file_error(path, err))?;
    let permissions = permissions_of_path(path).map_err(|err| file_error(path, err))?;

    // The first page's *MediaBox*, not its displayed size: a page's size is a
    // property of the file, and the reader's own rotation is not part of it.
    let page_dimensions = info.pages.first().map(|geometry| PageDimensions {
        width: f64::from(geometry.width),
        height: f64::from(geometry.height),
    });

    Ok(DocumentProperties {
        title: effective(&document.title, &info.title),
        author: effective(&document.author, &info.author),
        subject: effective(&document.subject, &info.subject),
        keywords: effective(&document.keywords, &info.keywords),
        creator: effective(&document.creator, &info.creator),
        producer: effective(&document.producer, &info.producer),
        version: info.version.clone().unwrap_or_default(),
        file_size: info.file_size,
        pages: info.page_count,
        page_dimensions,
        restricted: permissions.is_restricted(),
    })
}

/// Writes the changed metadata fields to the library row (feature 110).
///
/// The file is **not** rewritten: this renames the document in the library and
/// leaves the PDF on disk exactly as it was.
///
/// # Errors
/// [`AppError::InvalidArgument`] if the title would be empty; [`AppError::NotFound`]
/// if the document is unknown.
pub fn update_metadata(
    db: &Database,
    document_id: &str,
    params: &UpdateMetadataParams,
) -> AppResult<Document> {
    // Validated before the database is touched: a document with a blank title
    // is a row nobody can pick out of the sidebar.
    if let Some(title) = &params.title {
        if title.trim().is_empty() {
            return Err(AppError::InvalidArgument("a document needs a title".into()));
        }
    }

    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    let mut assignments: Vec<String> = Vec::new();
    let mut args: Vec<Box<dyn ToSql>> = Vec::new();

    for field in EditableMetadataField::ALL {
        let Some(value) = params.get(field) else {
            continue;
        };
        // The column comes from the closed enum, never from the caller.
        assignments.push(format!("{} = ?{}", field.column(), args.len() + 1));
        args.push(Box::new(value.trim().to_string()));
    }

    // Nothing was named: the document is already in the state the caller asked
    // for, so there is nothing to write.
    if assignments.is_empty() {
        drop(conn);
        return library::get(db, document_id);
    }

    assignments.push("updated_at = datetime('now')".into());
    args.push(Box::new(document_id.to_string()));

    let sql = format!(
        "UPDATE documents SET {} WHERE id = ?{}",
        assignments.join(", "),
        args.len()
    );

    let refs: Vec<&dyn ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let changed = conn.execute(&sql, refs.as_slice())?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("document {document_id}")));
    }

    // Released before the read: `library::get` takes the same mutex, and a
    // std mutex is not reentrant.
    drop(conn);
    library::get(db, document_id)
}

/// Reads what the file says a reader may do with it (feature 114).
///
/// # Errors
/// [`AppError::NotFound`] if the document is unknown or its file has moved;
/// [`AppError::Pdf`] if the file is not a readable PDF.
pub fn permissions(db: &Database, document_id: &str) -> AppResult<Permissions> {
    let document = library::get(db, document_id)?;
    let path = Path::new(&document.path);
    permissions_of_path(path).map_err(|err| file_error(path, err))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::models::CreateDocumentParams;
    use lopdf::dictionary;
    use std::path::PathBuf;

    /// Writes a two-page A4 PDF with the given `/Info` entries.
    fn write_pdf(dir: &Path, name: &str, info: &[(&str, &str)]) -> PathBuf {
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
        for _ in 0..2 {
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

        let pages = dictionary! {
            "Type" => "Pages",
            "Kids" => page_ids.iter().map(|id| lopdf::Object::Reference(*id)).collect::<Vec<_>>(),
            "Count" => i64::try_from(page_ids.len()).unwrap(),
        };
        // The /Info dictionary has to exist before the trailer points at it.
        let info_id = document.new_object_id();
        let mut info_dict = lopdf::Dictionary::new();
        for (key, value) in info {
            info_dict.set(*key, lopdf::Object::string_literal(*value));
        }
        document
            .objects
            .insert(info_id, lopdf::Object::Dictionary(info_dict));

        document
            .objects
            .insert(pages_id, lopdf::Object::Dictionary(pages));

        let catalog_id = document.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        document.trailer.set("Root", catalog_id);
        document.trailer.set("Info", info_id);

        let path = dir.join(name);
        document.save(&path).unwrap();
        path
    }

    /// Writes a PDF that declares an encryption dictionary with the given `/P`.
    fn write_restricted_pdf(dir: &Path, name: &str, permissions: i64) -> PathBuf {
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
        let encrypt_id = document.add_object(dictionary! {
            "Filter" => "Standard",
            "V" => 1,
            "R" => 2,
            "Length" => 40,
            "P" => permissions,
            "O" => lopdf::Object::string_literal("0123456789abcdef0123456789abcdef"),
            "U" => lopdf::Object::string_literal("0123456789abcdef0123456789abcdef"),
        });
        document.trailer.set("Root", catalog_id);
        document.trailer.set("Encrypt", encrypt_id);

        let path = dir.join(name);
        document.save(&path).unwrap();
        path
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("papyrus-properties-{tag}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// An in-memory library with one document pointing at `path`.
    fn library_with(db: &Database, path: &Path, title: &str, author: &str) -> String {
        library::create(
            db,
            CreateDocumentParams {
                title: title.into(),
                author: author.into(),
                path: path.display().to_string(),
                hash: "hash-1".into(),
                pages: 2,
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
    fn the_properties_come_from_the_file() {
        let dir = temp_dir("from-file");
        let path = write_pdf(
            &dir,
            "doc.pdf",
            &[
                ("Title", "On the Ubiquity of Sausages"),
                ("Author", "A. Nonymous"),
            ],
        );
        let db = Database::open_in_memory().unwrap();
        let id = library_with(&db, &path, "On the Ubiquity of Sausages", "A. Nonymous");

        let properties = properties(&db, &id).unwrap();

        assert_eq!(properties.title, "On the Ubiquity of Sausages");
        assert_eq!(properties.author, "A. Nonymous");
        assert_eq!(properties.version, "1.7");
        assert_eq!(properties.pages, 2);
        assert_eq!(
            properties.file_size,
            std::fs::metadata(&path).unwrap().len(),
            "the file size is the file's, not the library row's"
        );
        let dimensions = properties.page_dimensions.expect("a page has dimensions");
        assert_eq!(dimensions.width, 595.0);
        assert_eq!(dimensions.height, 842.0);
        assert!(!properties.restricted);
    }

    #[test]
    fn a_pdf_without_a_title_reports_an_empty_title() {
        let dir = temp_dir("no-title");
        let path = write_pdf(&dir, "doc.pdf", &[]);
        let db = Database::open_in_memory().unwrap();
        let id = library_with(&db, &path, "", "");

        let properties = properties(&db, &id).unwrap();

        assert_eq!(properties.title, "");
        assert_eq!(properties.author, "");
        assert_eq!(
            properties.subject, "",
            "a field the document says nothing about is empty, not absent"
        );
    }

    #[test]
    fn a_document_whose_file_has_moved_is_an_error_naming_the_path() {
        let dir = temp_dir("moved");
        let path = write_pdf(&dir, "doc.pdf", &[]);
        let db = Database::open_in_memory().unwrap();
        let id = library_with(&db, &path, "Gone", "");
        std::fs::remove_file(&path).unwrap();

        let err = properties(&db, &id).unwrap_err();
        let message = err.to_string();
        assert!(
            message.contains("has moved"),
            "the error must say the file moved, not that the PDF has no properties: {message}"
        );
        assert!(
            message.contains(&path.display().to_string()),
            "the error must name the path: {message}"
        );
    }

    #[test]
    fn editing_the_title_renames_the_library_row() {
        let dir = temp_dir("edit");
        let path = write_pdf(&dir, "doc.pdf", &[("Title", "Before")]);
        let db = Database::open_in_memory().unwrap();
        let id = library_with(&db, &path, "Before", "");

        let updated = update_metadata(
            &db,
            &id,
            &UpdateMetadataParams {
                title: Some("After".into()),
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(updated.title, "After");
        assert_eq!(library::get(&db, &id).unwrap().title, "After");
    }

    #[test]
    fn a_blank_title_is_refused() {
        let dir = temp_dir("blank-title");
        let path = write_pdf(&dir, "doc.pdf", &[("Title", "Before")]);
        let db = Database::open_in_memory().unwrap();
        let id = library_with(&db, &path, "Before", "");

        let err = update_metadata(
            &db,
            &id,
            &UpdateMetadataParams {
                title: Some("   ".into()),
                ..Default::default()
            },
        )
        .unwrap_err();

        assert!(matches!(err, AppError::InvalidArgument(_)));
        assert_eq!(
            library::get(&db, &id).unwrap().title,
            "Before",
            "a refused edit must not have half-applied"
        );
    }

    #[test]
    fn naming_no_field_leaves_the_document_alone() {
        let dir = temp_dir("no-fields");
        let path = write_pdf(&dir, "doc.pdf", &[("Title", "Before")]);
        let db = Database::open_in_memory().unwrap();
        let id = library_with(&db, &path, "Before", "");

        let updated = update_metadata(&db, &id, &UpdateMetadataParams::default()).unwrap();

        assert_eq!(updated.title, "Before");
    }

    #[test]
    fn only_the_named_field_is_written() {
        let dir = temp_dir("one-field");
        let path = write_pdf(&dir, "doc.pdf", &[("Title", "Before")]);
        let db = Database::open_in_memory().unwrap();
        let id = library_with(&db, &path, "Before", "The Author");

        update_metadata(
            &db,
            &id,
            &UpdateMetadataParams {
                subject: Some("Sausages".into()),
                ..Default::default()
            },
        )
        .unwrap();

        let document = library::get(&db, &id).unwrap();
        assert_eq!(document.subject, "Sausages");
        assert_eq!(
            document.title, "Before",
            "a field nobody named must not be written"
        );
        assert_eq!(document.author, "The Author");
    }

    #[test]
    fn a_restricted_file_reports_what_it_forbids() {
        let dir = temp_dir("restricted");
        // -5 clears bit 3, which is printing.
        let path = write_restricted_pdf(&dir, "restricted.pdf", -5);
        let db = Database::open_in_memory().unwrap();
        let id = library_with(&db, &path, "Restricted", "");

        let permissions = permissions(&db, &id).unwrap();

        assert!(permissions.encrypted);
        assert!(permissions.owner_password);
        assert_eq!(permissions.raw, Some(-5));
        assert_eq!(permissions.forbidden, vec![ForbiddenOperation::Print]);
        assert!(permissions.is_restricted());

        let properties = properties(&db, &id).unwrap();
        assert!(properties.restricted);
    }

    #[test]
    fn an_unrestricted_encrypted_file_forbids_nothing() {
        let dir = temp_dir("unrestricted");
        // -4 leaves every permission bit set.
        let path = write_restricted_pdf(&dir, "open.pdf", -4);
        let db = Database::open_in_memory().unwrap();
        let id = library_with(&db, &path, "Open", "");

        let permissions = permissions(&db, &id).unwrap();

        assert!(permissions.encrypted);
        assert!(permissions.forbidden.is_empty());
        assert!(!permissions.is_restricted());
    }

    #[test]
    fn a_file_with_no_encryption_dictionary_is_not_encrypted() {
        let dir = temp_dir("plain");
        let path = write_pdf(&dir, "plain.pdf", &[]);
        let db = Database::open_in_memory().unwrap();
        let id = library_with(&db, &path, "Plain", "");

        let permissions = permissions(&db, &id).unwrap();

        assert!(!permissions.encrypted);
        assert!(!permissions.owner_password);
        assert_eq!(permissions.raw, None);
        assert!(permissions.forbidden.is_empty());
    }

    #[test]
    fn every_metadata_field_maps_to_a_documents_column() {
        // The whitelist is the whole of the SQL safety argument, so a field
        // that forgot its column would be a field that cannot be written.
        let columns: Vec<&str> = EditableMetadataField::ALL
            .iter()
            .map(|f| f.column())
            .collect();
        for column in &columns {
            assert!(
                ["title", "author", "subject", "keywords", "creator", "producer"].contains(column),
                "{column} is not a documents column"
            );
        }
        assert_eq!(columns.len(), 6);
    }
}

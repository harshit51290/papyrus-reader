//! Import pipeline — turning a file on disk into a library document.
//!
//! Import is idempotent on the file hash: re-importing the same bytes updates
//! the existing row rather than creating a duplicate, because users drag the
//! same PDF in twice more often than they import two genuinely identical files.

use std::path::Path;

use rusqlite::params;

use crate::database::models::{CreateDocumentParams, Document};
use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::{library, pdf};

/// Outcome of an import, distinguishing new from updated.
#[derive(Debug, Clone)]
pub enum ImportOutcome {
    /// The document was not previously known.
    Created(Document),
    /// An existing row was refreshed from the same file contents.
    Updated(Document),
}

impl ImportOutcome {
    /// The document either way.
    pub fn document(&self) -> &Document {
        match self {
            Self::Created(d) | Self::Updated(d) => d,
        }
    }

    /// True when this import created a new library row.
    pub fn is_new(&self) -> bool {
        matches!(self, Self::Created(_))
    }
}

/// Derives a display title for a document with no embedded metadata.
///
/// Falls back to the file stem, so an unnamed PDF still shows something
/// meaningful in the sidebar rather than "Untitled".
fn title_from_path(path: &Path) -> String {
    path.file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Untitled".to_string())
}

/// Imports a PDF, or refreshes the existing row if its contents are known.
///
/// # Errors
/// [`AppError::Pdf`] if the file is not a readable PDF; [`AppError::NotFound`]
/// if the path does not exist; [`AppError::Duplicate`] if a *different* file
/// already occupies this path.
pub fn import_pdf(db: &Database, path: &Path) -> AppResult<ImportOutcome> {
    let info = pdf::inspect(path)?;

    // Encrypted files cannot be rendered or indexed without a password, so they
    // are rejected at the door rather than added and failing later.
    if info.encrypted {
        return Err(AppError::Pdf(format!(
            "{} is password-protected; enter the password to import it",
            path.display()
        )));
    }

    let path_str = path.to_string_lossy().into_owned();

    // Same bytes already imported? Refresh in place instead of duplicating.
    if let Some(existing) = find_by_hash(db, &info.hash)? {
        let updated = library::update(db, &existing.id, refresh_fields(&info))?;
        return Ok(ImportOutcome::Updated(updated));
    }

    // Different bytes at a path we already track: the file was replaced on disk.
    if let Some(occupant) = find_by_path(db, &path_str)? {
        return Err(AppError::Duplicate(format!(
            "{} is already in the library as \"{}\", with different contents",
            path.display(),
            occupant.title
        )));
    }

    let params = CreateDocumentParams {
        title: info
            .title
            .clone()
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| title_from_path(path)),
        author: info.author.clone().unwrap_or_default(),
        path: path_str,
        hash: info.hash.clone(),
        pages: info.page_count as i64,
        file_size: info.file_size as i64,
        cover_path: None,
        subject: info.subject.clone(),
        keywords: info.keywords.clone(),
        creator: info.creator.clone(),
        producer: info.producer.clone(),
    };

    let created = library::create(db, params)?;
    Ok(ImportOutcome::Created(created))
}

/// Fields refreshed when a known file is re-imported.
///
/// Deliberately excludes title/author/path: those may have been edited by the
/// user, and silently reverting them would destroy their work.
fn refresh_fields(info: &pdf::PdfInfo) -> std::collections::HashMap<String, serde_json::Value> {
    let mut fields = std::collections::HashMap::new();
    fields.insert("pages".to_string(), serde_json::json!(info.page_count));
    fields
}

/// Finds a document by content hash.
fn find_by_hash(db: &Database, hash: &str) -> AppResult<Option<Document>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let id: Option<String> = conn
        .query_row(
            "SELECT id FROM documents WHERE hash = ?1 LIMIT 1",
            params![hash],
            |r| r.get(0),
        )
        .ok();
    drop(conn);
    match id {
        Some(id) => Ok(Some(library::get(db, &id)?)),
        None => Ok(None),
    }
}

/// Finds a document by filesystem path.
fn find_by_path(db: &Database, path: &str) -> AppResult<Option<Document>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let id: Option<String> = conn
        .query_row(
            "SELECT id FROM documents WHERE path = ?1 LIMIT 1",
            params![path],
            |r| r.get(0),
        )
        .ok();
    drop(conn);
    match id {
        Some(id) => Ok(Some(library::get(db, &id)?)),
        None => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Builds a minimal but structurally valid PDF with the given page count.
    ///
    /// Written by hand rather than using a fixture so the suite has no binary
    /// files on disk and the expected values stay readable.
    fn write_pdf(dir: &Path, name: &str, pages: usize, title: Option<&str>) -> std::path::PathBuf {
        // Object numbering must be assigned in the same order objects are emitted,
        // or the xref table points every reference at the wrong body.
        //   1 = Catalog, 2 = Pages, 3 = Font, 4 = content stream,
        //   5..5+pages = Page objects, then the optional Info dictionary.
        let first_page_obj = 5;
        let last_page_obj = 5 + pages - 1;
        let info_num = 5 + pages;

        let kids: Vec<String> = (first_page_obj..=last_page_obj)
            .map(|n| format!("{n} 0 R"))
            .collect();

        let mut objects: Vec<String> = vec![
            format!(
                "<< /Type /Catalog /Pages 2 0 R{} >>",
                if title.is_some() {
                    format!(" /Info {info_num} 0 R")
                } else {
                    String::new()
                }
            ),
            format!(
                "<< /Type /Pages /Count {pages} /Kids [{}] >>",
                kids.join(" ")
            ),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
        ];

        // A content stream is required for a page to be considered well-formed,
        // even though nothing here renders it. It is object 4.
        objects.push(
            "<< /Length 44 >>\nstream\nBT /F1 12 Tf 72 720 Td (Page) Tj ET\nendstream".to_string(),
        );

        for _ in first_page_obj..=last_page_obj {
            objects.push(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] \
                 /Resources << /Font << /F1 3 0 R >> >> /Contents 4 0 R >>"
                    .to_string(),
            );
        }

        if let Some(t) = title {
            objects.push(format!("<< /Title ({t}) /Producer (papyrus-test) >>"));
        }

        // The binary comment marks the file as containing 8-bit data, which
        // some strict parsers require before they will read string objects.
        let mut out = String::from("%PDF-1.7\n");
        out.push_str(
            &[0x25u8, 0xE2, 0xE3, 0xCF, 0xD3, 0x0A]
                .iter()
                .map(|b| *b as char)
                .collect::<String>(),
        );
        let mut offsets = Vec::with_capacity(objects.len());
        for (i, obj) in objects.iter().enumerate() {
            offsets.push(out.len());
            out.push_str(&format!("{} 0 obj\n{obj}\nendobj\n", i + 1));
        }

        let startxref = out.len();
        out.push_str(&format!("xref\n0 {}\n", offsets.len() + 1));
        out.push_str("0000000000 65535 f \n");
        for pos in &offsets {
            out.push_str(&format!("{pos:010} 00000 n \n"));
        }
        out.push_str(&format!(
            "trailer\n<< /Size {} /Root 1 0 R{} >>\nstartxref\n{startxref}\n%%EOF\n",
            offsets.len() + 1,
            if title.is_some() {
                format!(" /Info {info_num} 0 R")
            } else {
                String::new()
            }
        ));

        let path = dir.join(name);
        std::fs::write(&path, out.as_bytes()).unwrap();
        path
    }

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("papyrus-import-{tag}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn imports_a_pdf_and_records_its_metadata() {
        let dir = temp_dir("basic");
        let path = write_pdf(&dir, "sample.pdf", 3, Some("A Test Document"));

        let db = Database::open_in_memory().unwrap();
        let outcome = import_pdf(&db, &path).unwrap();

        assert!(outcome.is_new());
        let doc = outcome.document();
        assert_eq!(doc.title, "A Test Document");
        assert_eq!(doc.pages, 3);
        assert_eq!(doc.producer, "papyrus-test");
        assert!(!doc.hash.is_empty());
    }

    #[test]
    fn falls_back_to_the_filename_when_metadata_is_absent() {
        let dir = temp_dir("notitle");
        let path = write_pdf(&dir, "my-report.pdf", 1, None);

        let db = Database::open_in_memory().unwrap();
        let doc = import_pdf(&db, &path).unwrap().document().clone();

        assert_eq!(doc.title, "my-report");
    }

    #[test]
    fn reimporting_identical_bytes_updates_rather_than_duplicates() {
        let dir = temp_dir("idem");
        let path = write_pdf(&dir, "same.pdf", 2, Some("Same"));

        let db = Database::open_in_memory().unwrap();
        let first = import_pdf(&db, &path).unwrap();
        let second = import_pdf(&db, &path).unwrap();

        assert!(first.is_new());
        assert!(!second.is_new(), "second import must not create a row");
        assert_eq!(first.document().id, second.document().id);

        let total = library::list(&db, Default::default()).unwrap().len();
        assert_eq!(total, 1);
    }

    #[test]
    fn reimport_preserves_user_edited_metadata() {
        let dir = temp_dir("preserve");
        let path = write_pdf(&dir, "edited.pdf", 1, Some("Original Title"));

        let db = Database::open_in_memory().unwrap();
        let created = import_pdf(&db, &path).unwrap().document().clone();

        // Simulate the user renaming it in the UI.
        let mut fields = std::collections::HashMap::new();
        fields.insert("title".to_string(), serde_json::json!("My Own Name"));
        library::update(&db, &created.id, fields).unwrap();

        let again = import_pdf(&db, &path).unwrap();
        assert_eq!(
            again.document().title,
            "My Own Name",
            "re-import must not clobber user edits"
        );
    }

    #[test]
    fn different_bytes_at_a_known_path_are_rejected() {
        let dir = temp_dir("conflict");
        let db = Database::open_in_memory().unwrap();

        let first = write_pdf(&dir, "conflict.pdf", 1, Some("One"));
        import_pdf(&db, &first).unwrap();

        // Same path, different contents (page count differs → different hash).
        let second = write_pdf(&dir, "conflict.pdf", 9, Some("Nine"));
        let err = import_pdf(&db, &second).unwrap_err();

        assert!(
            matches!(err, AppError::Duplicate(_)),
            "expected Duplicate, got {err:?}"
        );
    }

    #[test]
    fn non_pdf_file_is_rejected() {
        let dir = temp_dir("garbage");
        let path = dir.join("garbage.pdf");
        std::fs::write(&path, b"not a pdf at all").unwrap();

        let db = Database::open_in_memory().unwrap();
        let err = import_pdf(&db, &path).unwrap_err();
        assert!(matches!(err, AppError::Pdf(_)));
    }

    #[test]
    fn missing_file_is_reported_as_not_found() {
        let db = Database::open_in_memory().unwrap();
        let err = import_pdf(&db, Path::new("nope.pdf")).unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
    }

    #[test]
    fn page_geometry_is_recorded_per_page() {
        let dir = temp_dir("geom");
        let path = write_pdf(&dir, "geom.pdf", 2, None);

        let info = pdf::inspect(&path).unwrap();
        assert_eq!(info.pages.len(), 2);
        assert_eq!(info.pages[0].page_number, 1);
        assert_eq!(info.pages[1].page_number, 2);
        assert!((info.pages[0].width - 595.0).abs() < 0.5);
        assert!((info.pages[0].height - 842.0).abs() < 0.5);
    }

    #[test]
    fn hash_is_stable_across_reads() {
        let dir = temp_dir("hash");
        let path = write_pdf(&dir, "hash.pdf", 1, None);

        let a = pdf::inspect(&path).unwrap().hash;
        let b = pdf::inspect(&path).unwrap().hash;
        assert_eq!(a, b);
        assert_eq!(a.len(), 64, "SHA-256 renders as 64 hex chars");
    }

    #[test]
    fn outline_is_empty_when_absent() {
        let dir = temp_dir("nooutline");
        let path = write_pdf(&dir, "plain.pdf", 1, None);

        let entries = pdf::outline(&path).unwrap();
        assert!(
            entries.is_empty(),
            "a PDF with no /Outlines yields no entries"
        );
    }
}

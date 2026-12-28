//! Document open / import commands.
//!
//! The file dialog itself lives in the frontend (Tauri's dialog plugin); these
//! commands receive an already-chosen path and do the real work.

use std::path::{Path, PathBuf};
use std::str::FromStr;

use sha2::{Digest, Sha256};
use tauri::{AppHandle, State};
use tauri_plugin_fs::{FilePath, FsExt};

use crate::errors::message;
use crate::services::{import, pdf};
use crate::AppState;

/// Result payload for an import, flattened for the IPC boundary.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ImportResult {
    pub id: String,
    pub title: String,
    pub pages: i64,
    /// True when this import created a new row, false when it refreshed one.
    pub is_new: bool,
}

fn validate_document_path(path: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("a document path is required".into());
    }
    if trimmed.contains('\0') {
        return Err("a document path cannot contain a null byte".into());
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && !matches!(bytes.get(2), Some(b'\\') | Some(b'/'))
    {
        return Err("a drive-relative document path is not allowed".into());
    }
    let pb = PathBuf::from(trimmed);
    if pb
        .components()
        .any(|c| c == std::path::Component::ParentDir)
    {
        return Err("a document path cannot contain '..'".into());
    }
    Ok(pb)
}

/// Whether a picker result is an Android `content://` URI rather than a
/// filesystem path. On Android the dialog plugin returns the picked
/// document's URI string verbatim (percent-encoded document id and all),
/// which a plain `File::open` can only report as missing.
fn is_content_uri(value: &str) -> bool {
    value
        .trim()
        .get(.."content://".len())
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("content://"))
}

/// The file a picked document is materialized to: content-addressed, so
/// picking the same bytes twice reuses one copy and the import pipeline's
/// own hash check then refreshes the existing library row.
fn materialized_path(imports_dir: &Path, bytes: &[u8]) -> PathBuf {
    imports_dir.join(format!("{}.pdf", hex::encode(Sha256::digest(bytes))))
}

/// Writes `bytes` under `imports_dir` at their content-addressed path,
/// creating the directory and writing only when the copy is absent.
fn write_materialized(imports_dir: &Path, bytes: &[u8]) -> Result<PathBuf, String> {
    std::fs::create_dir_all(imports_dir)
        .map_err(|_| "that file could not be saved into the app".to_string())?;
    let target = materialized_path(imports_dir, bytes);
    if !target.is_file() {
        std::fs::write(&target, bytes)
            .map_err(|_| "that file could not be saved into the app".to_string())?;
    }
    Ok(target)
}

/// Reads a picked `content://` document through the fs plugin (which
/// resolves URIs with the Android content resolver) and saves a real copy
/// in the app's own data directory, where every later open can reach it.
fn materialize_content_uri(app: &AppHandle, uri: &str) -> Result<PathBuf, String> {
    let file_path = FilePath::from_str(uri.trim())
        .ok()
        .filter(|p| matches!(p, FilePath::Url(_)))
        .ok_or_else(|| "that file could not be read".to_string())?;
    let bytes = app
        .fs()
        .read(file_path)
        .map_err(|_| "that file could not be read. Pick it again, or copy it to Downloads first and pick it from there.".to_string())?;
    let imports_dir = crate::services::model_store::data_dir().join("imports");
    write_materialized(&imports_dir, &bytes)
}

/// Imports a PDF into the library, or refreshes it if already known.
///
/// A `content://` picker result (Android only) is first copied into the
/// app's data directory; the import then runs on that real path, so the
/// library row, later opens, recent files and the outline all work.
#[tauri::command]
pub fn import_document(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<ImportResult, String> {
    let pb = if is_content_uri(&path) {
        materialize_content_uri(&app, &path)?
    } else {
        validate_document_path(&path)?
    };
    let outcome = import::import_pdf(&state.db, &pb).map_err(message)?;
    let doc = outcome.document();

    Ok(ImportResult {
        id: doc.id.clone(),
        title: doc.title.clone(),
        pages: doc.pages,
        is_new: outcome.is_new(),
    })
}

/// Reads metadata and geometry for a PDF without adding it to the library.
#[tauri::command]
pub fn inspect_pdf(path: String) -> Result<pdf::PdfInfo, String> {
    let pb = validate_document_path(&path)?;
    pdf::inspect(&pb).map_err(message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_uris_are_detected() {
        // The exact shapes the Android picker hands back (percent-encoded
        // document ids from the media and external-storage providers).
        assert!(is_content_uri(
            "content://com.android.providers.media.documents/document/document%3A77417"
        ));
        assert!(is_content_uri(
            "content://com.android.externalstorage.documents/document/primary%3ADownload%2Fpapyrus-demo.pdf"
        ));
        assert!(is_content_uri("CONTENT://example/document/1"));
        assert!(is_content_uri("  content://example/document/1  "));
    }

    #[test]
    fn plain_paths_are_not_content_uris() {
        assert!(!is_content_uri("/storage/emulated/0/Download/book.pdf"));
        assert!(!is_content_uri("C:\\content://not-a-uri.pdf"));
        assert!(!is_content_uri("content:/one-slash-only"));
        assert!(!is_content_uri("contentx://example/document/1"));
        assert!(!is_content_uri(""));
    }

    #[test]
    fn materialized_path_is_named_by_content_hash() {
        let dir = PathBuf::from("imports");
        assert_eq!(
            materialized_path(&dir, b"abc"),
            dir.join("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad.pdf")
        );
        assert_eq!(
            materialized_path(&dir, b""),
            dir.join("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855.pdf")
        );
        // Different bytes never share a target.
        assert_ne!(
            materialized_path(&dir, b"abc"),
            materialized_path(&dir, b"abd")
        );
    }

    #[test]
    fn write_materialized_creates_once_and_reuses() {
        let dir = std::env::temp_dir().join(format!(
            "papyrus-content-import-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let first = write_materialized(&dir, b"%PDF-1.7 fake").expect("first write");
        assert!(first.is_file());
        assert_eq!(std::fs::read(&first).unwrap(), b"%PDF-1.7 fake");
        let second = write_materialized(&dir, b"%PDF-1.7 fake").expect("second write");
        assert_eq!(first, second);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// Reads the document outline (table of contents).
///
/// Returns an empty list for documents without an outline, which the frontend
/// treats as "hide the panel", not as an error.
#[tauri::command]
pub fn read_pdf_outline(path: String) -> Result<Vec<pdf::OutlineEntry>, String> {
    let pb = validate_document_path(&path)?;
    pdf::outline(&pb).map_err(message)
}

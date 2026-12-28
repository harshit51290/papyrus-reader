//! Document open / import commands.
//!
//! The file dialog itself lives in the frontend (Tauri's dialog plugin); these
//! commands receive an already-chosen path and do the real work.

use std::path::PathBuf;

use tauri::State;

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

/// Imports a PDF into the library, or refreshes it if already known.
#[tauri::command]
pub fn import_document(state: State<'_, AppState>, path: String) -> Result<ImportResult, String> {
    let pb = validate_document_path(&path)?;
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

/// Reads the document outline (table of contents).
///
/// Returns an empty list for documents without an outline, which the frontend
/// treats as "hide the panel", not as an error.
#[tauri::command]
pub fn read_pdf_outline(path: String) -> Result<Vec<pdf::OutlineEntry>, String> {
    let pb = validate_document_path(&path)?;
    pdf::outline(&pb).map_err(message)
}

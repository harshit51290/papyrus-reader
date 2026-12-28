//! Export commands — merge, split, extract and interoperability (features
//! 941–950, 963).
//!
//! Thin shells over [`crate::services::export`]: validate, delegate, map
//! the error. Everything with a rule in it lives in the service, so every
//! command body below is a two-line shell over a private function that
//! takes [`crate::database::Database`] and can be unit-tested without a
//! Tauri runtime. See [`crate::commands::export::tests`].
//!
//! Nothing here interpolates a caller string into anything executable. The
//! strings that arrive — a format, a page range, a path — are parsed into a
//! closed type or checked before they are used, because the IPC boundary is
//! where a mistake stops being a wrong answer and starts being a wrong
//! program.

use std::path::PathBuf;

use tauri::State;

use crate::database::Database;
use crate::errors::{message, AppError, AppResult};
use crate::services::export::{
    self, AnnotationFormat, EmbeddedFile, FontInfo, MergeInput, PageRange, SplitMode, TextFormat,
};
use crate::AppState;

/// Result payload for every export command: the IPC boundary carries a bare
/// string error, not an [`AppError`].
pub type CmdResult<T> = Result<T, String>;

// ── Merge ──────────────────────────────────────────────────────────────

/// Merges several PDFs into one document (feature 944).
///
/// Returns the number of pages in the merged document.
#[tauri::command]
pub fn export_merge_pdfs(
    state: State<'_, AppState>,
    inputs: Vec<MergeInput>,
    output: String,
) -> CmdResult<usize> {
    merge_pdfs_inner(&state.db, inputs, &output).map_err(message)
}

/// The body of [`export_merge_pdfs`], without a Tauri runtime.
fn merge_pdfs_inner(db: &Database, inputs: Vec<MergeInput>, output: &str) -> AppResult<usize> {
    let output = require_output_path(output)?;
    export::merge(db, &inputs, &output)
}

// ── Split ──────────────────────────────────────────────────────────────

/// Splits a PDF into several documents (feature 945).
///
/// `mode` says how: by named page ranges, by the document's bookmarks, or
/// into fixed-size blocks. Returns the path of every file written.
#[tauri::command]
pub fn export_split_pdf(
    state: State<'_, AppState>,
    source: String,
    mode: SplitMode,
    out_dir: String,
) -> CmdResult<Vec<String>> {
    split_pdf_inner(&state.db, &source, &mode, &out_dir)
        .map(|paths| {
            paths
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect()
        })
        .map_err(message)
}

/// The body of [`export_split_pdf`], without a Tauri runtime.
fn split_pdf_inner(
    db: &Database,
    source: &str,
    mode: &SplitMode,
    out_dir: &str,
) -> AppResult<Vec<PathBuf>> {
    let source = require_source_path(source)?;
    let out_dir = require_output_path(out_dir)?;

    match mode {
        SplitMode::Ranges { parts } => {
            // The ranges are parsed here, at the boundary, so the service
            // only ever sees a range that could exist.
            let mut ranges: Vec<(String, PageRange)> = Vec::with_capacity(parts.len());
            for part in parts {
                ranges.push((part.name.clone(), PageRange::parse(&part.range)?));
            }
            export::split_by_ranges(db, &source, &ranges, &out_dir)
        }
        SplitMode::Bookmarks => export::split_by_bookmarks(db, &source, &out_dir),
        SplitMode::Size { max_pages } => export::split_by_size(db, &source, *max_pages, &out_dir),
    }
}

// ── Page and text extraction ───────────────────────────────────────────

/// Writes a range of pages to a new PDF (feature 943).
///
/// `range` is written as `first-last`, for example `10-20`.
#[tauri::command]
pub fn export_extract_pages(
    state: State<'_, AppState>,
    source: String,
    range: String,
    output: String,
) -> CmdResult<usize> {
    extract_pages_inner(&state.db, &source, &range, &output).map_err(message)
}

/// The body of [`export_extract_pages`], without a Tauri runtime.
fn extract_pages_inner(db: &Database, source: &str, range: &str, output: &str) -> AppResult<usize> {
    let source = require_source_path(source)?;
    let output = require_output_path(output)?;
    let range = PageRange::parse(range)?;
    export::extract_pages(db, &source, range, &output)
}

/// Extracts the document's text (feature 949).
///
/// `format` is `Plain` or `Markdown`.
#[tauri::command]
pub fn export_extract_text(
    state: State<'_, AppState>,
    source: String,
    format: String,
) -> CmdResult<String> {
    extract_text_inner(&state.db, &source, &format).map_err(message)
}

/// The body of [`export_extract_text`], without a Tauri runtime.
fn extract_text_inner(db: &Database, source: &str, format: &str) -> AppResult<String> {
    let source = require_source_path(source)?;
    let format = TextFormat::parse(format)?;
    export::extract_text(db, &source, format)
}

// ── Fonts and embedded files ───────────────────────────────────────────

/// Lists the fonts the document uses (feature 948).
#[tauri::command]
pub fn export_extract_fonts(
    state: State<'_, AppState>,
    source: String,
) -> CmdResult<Vec<FontInfo>> {
    extract_fonts_inner(&state.db, &source).map_err(message)
}

/// The body of [`export_extract_fonts`], without a Tauri runtime.
fn extract_fonts_inner(db: &Database, source: &str) -> AppResult<Vec<FontInfo>> {
    let source = require_source_path(source)?;
    export::extract_fonts(db, &source)
}

/// Writes the files carried inside the PDF (feature 949).
#[tauri::command]
pub fn export_extract_embedded_files(
    state: State<'_, AppState>,
    source: String,
    out_dir: String,
) -> CmdResult<Vec<EmbeddedFile>> {
    extract_embedded_files_inner(&state.db, &source, &out_dir).map_err(message)
}

/// The body of [`export_extract_embedded_files`], without a Tauri runtime.
fn extract_embedded_files_inner(
    db: &Database,
    source: &str,
    out_dir: &str,
) -> AppResult<Vec<EmbeddedFile>> {
    let source = require_source_path(source)?;
    let out_dir = require_output_path(out_dir)?;
    export::extract_embedded_files(db, &source, &out_dir)
}

// ── Annotation export ──────────────────────────────────────────────────

/// Exports a document's annotations as a string (feature 950).
///
/// `format` is `Csv`, `Json` or `Xfdf`.
#[tauri::command]
pub fn export_annotations_as(
    state: State<'_, AppState>,
    document_id: String,
    format: String,
) -> CmdResult<String> {
    export_annotations_as_inner(&state.db, &document_id, &format).map_err(message)
}

/// The body of [`export_annotations_as`], without a Tauri runtime.
fn export_annotations_as_inner(
    db: &Database,
    document_id: &str,
    format: &str,
) -> AppResult<String> {
    let format = AnnotationFormat::parse(format)?;
    export::export_annotations(db, document_id, format)
}

/// Writes a document's annotations to a file (feature 950).
#[tauri::command]
pub fn export_annotations_to_file(
    state: State<'_, AppState>,
    document_id: String,
    format: String,
    output: String,
) -> CmdResult<()> {
    export_annotations_to_file_inner(&state.db, &document_id, &format, &output).map_err(message)
}

/// The body of [`export_annotations_to_file`], without a Tauri runtime.
fn export_annotations_to_file_inner(
    db: &Database,
    document_id: &str,
    format: &str,
    output: &str,
) -> AppResult<()> {
    let format = AnnotationFormat::parse(format)?;
    let output = require_output_path(output)?;
    export::export_annotations_file(db, document_id, format, &output)
}

// ── Images to PDF ──────────────────────────────────────────────────────

/// Combines images into one PDF, one page per image (feature 963).
#[tauri::command]
pub fn export_images_to_pdf(
    state: State<'_, AppState>,
    images: Vec<String>,
    output: String,
) -> CmdResult<usize> {
    images_to_pdf_inner(&state.db, &images, &output).map_err(message)
}

/// The body of [`export_images_to_pdf`], without a Tauri runtime.
fn images_to_pdf_inner(db: &Database, images: &[String], output: &str) -> AppResult<usize> {
    let output = require_output_path(output)?;
    let paths: Vec<PathBuf> = images.iter().map(PathBuf::from).collect();
    export::images_to_pdf(db, &paths, &output)
}

// ── Boundary checks ────────────────────────────────────────────────────

fn validate_ipc_path(path: &str, label: &str) -> AppResult<PathBuf> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument(format!("a {label} is required")));
    }
    if trimmed.contains('\0') {
        return Err(AppError::InvalidArgument(format!(
            "a {label} cannot contain a null byte"
        )));
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && !matches!(bytes.get(2), Some(b'\\') | Some(b'/'))
    {
        return Err(AppError::InvalidArgument(format!(
            "a drive-relative {label} is not allowed"
        )));
    }
    let pb = PathBuf::from(trimmed);
    if pb
        .components()
        .any(|c| c == std::path::Component::ParentDir)
    {
        return Err(AppError::InvalidArgument(format!(
            "a {label} cannot contain '..'"
        )));
    }
    Ok(pb)
}

/// Checks that a caller gave a safe path to read from.
fn require_source_path(path: &str) -> AppResult<PathBuf> {
    validate_ipc_path(path, "source file path")
}

/// Checks that a caller gave a safe path to write to.
fn require_output_path(path: &str) -> AppResult<PathBuf> {
    validate_ipc_path(path, "output path")
}

#[cfg(test)]
mod tests;

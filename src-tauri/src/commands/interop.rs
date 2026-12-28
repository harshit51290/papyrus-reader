//! The interoperability command surface (features 952, 954, 955, 960, 961,
//! 968, 974, 975).
//!
//! Thin shells over [`crate::services::interop`]: validate, delegate, map
//! the error. Every command body below is a two-line shell over a private
//! function that takes [`crate::database::Database`] and can be unit-tested
//! without a Tauri runtime. See [`crate::commands::interop::tests`].
//!
//! # The boundary
//!
//! Nothing here interpolates a caller string into anything executable. The
//! strings that arrive — a format, a path, a list of ids — are parsed into a
//! closed type or checked before they are used, because the IPC boundary is
//! where a mistake stops being a wrong answer and starts being a wrong
//! program.
//!
//! A **path** is checked before anything is written to it: it must be
//! absolute, it must not climb out of the directory it was meant for with
//! `..`, and it must not carry a null character. A path that tries to escape
//! is refused *by name*, so the reader is told which part of it was wrong.
//!
//! A **file name** is never taken from the caller at all. The Obsidian
//! export derives every note's name from the document's title, so a document
//! called `../../etc/passwd` is written as `etc passwd.md` inside the folder
//! it was aimed at.

use std::path::{Component, PathBuf};

use tauri::State;

use crate::database::Database;
use crate::errors::{message, AppError, AppResult};
use crate::services::interop::{
    self, BibEntry, BibtexImport, CliCommand, CliOutcome, ExportOptions, ExportReport,
    ImportReport, PluginApi,
};
use crate::AppState;

/// Result payload for every interop command: the IPC boundary carries a bare
/// string error, not an [`AppError`].
pub type CmdResult<T> = Result<T, String>;

// ── The Obsidian export (feature 952) ──────────────────────────────────

/// Writes a folder of Obsidian notes, one per document (feature 952).
///
/// `target_dir` is the folder the notes go into; every note's name is
/// derived from its document's title.
#[tauri::command]
pub fn interop_export_obsidian(
    state: State<'_, AppState>,
    document_ids: Vec<String>,
    target_dir: String,
    options: Option<ExportOptions>,
) -> CmdResult<ExportReport> {
    export_obsidian_inner(
        &state.db,
        &document_ids,
        &target_dir,
        options.unwrap_or_default(),
    )
    .map_err(message)
}

/// The body of [`interop_export_obsidian`], without a Tauri runtime.
fn export_obsidian_inner(
    db: &Database,
    document_ids: &[String],
    target_dir: &str,
    options: ExportOptions,
) -> AppResult<ExportReport> {
    let target_dir = require_output_dir(target_dir)?;
    interop::export_obsidian(db, document_ids, &target_dir, options)
}

// ── The Evernote export (feature 954) ──────────────────────────────────

/// Writes an Evernote `.enex` file (feature 954).
#[tauri::command]
pub fn interop_export_enex(
    state: State<'_, AppState>,
    document_ids: Vec<String>,
    output: String,
    options: Option<ExportOptions>,
) -> CmdResult<ExportReport> {
    export_enex_inner(
        &state.db,
        &document_ids,
        &output,
        options.unwrap_or_default(),
    )
    .map_err(message)
}

/// The body of [`interop_export_enex`], without a Tauri runtime.
fn export_enex_inner(
    db: &Database,
    document_ids: &[String],
    output: &str,
    options: ExportOptions,
) -> AppResult<ExportReport> {
    let output = require_output_path(output)?;
    interop::export_enex(db, document_ids, &output, options)
}

// ── The annotations sheet (feature 955) ────────────────────────────────

/// The document's marks as a plain-text sheet (feature 955).
#[tauri::command]
pub fn interop_annotations_sheet(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<String> {
    annotations_sheet_inner(&state.db, &document_id).map_err(message)
}

/// The body of [`interop_annotations_sheet`], without a Tauri runtime.
fn annotations_sheet_inner(db: &Database, document_id: &str) -> AppResult<String> {
    interop::annotations_sheet(db, document_id)
}

// ── Text into a PDF (features 960, 961) ────────────────────────────────

/// Writes a plain-text file as a PDF (feature 960).
#[tauri::command]
pub fn interop_import_text_pdf(text: String, output: String) -> CmdResult<ImportReport> {
    import_text_pdf_inner(&text, &output).map_err(message)
}

/// The body of [`interop_import_text_pdf`], without a Tauri runtime.
fn import_text_pdf_inner(text: &str, output: &str) -> AppResult<ImportReport> {
    let output = require_output_path(output)?;
    interop::import_text_as_pdf(text, &output)
}

/// Writes a Markdown file as a PDF (feature 961).
#[tauri::command]
pub fn interop_import_markdown_pdf(markdown: String, output: String) -> CmdResult<ImportReport> {
    import_markdown_pdf_inner(&markdown, &output).map_err(message)
}

/// The body of [`interop_import_markdown_pdf`], without a Tauri runtime.
fn import_markdown_pdf_inner(markdown: &str, output: &str) -> AppResult<ImportReport> {
    let output = require_output_path(output)?;
    interop::import_markdown_as_pdf(markdown, &output)
}

// ── BibTeX (feature 968) ───────────────────────────────────────────────

/// Reads the citations out of a BibTeX file (feature 968).
///
/// The entries that could be read come back with the entries that could not,
/// each with the reason.
#[tauri::command]
pub fn interop_parse_bibtex(text: String) -> CmdResult<BibtexImport> {
    parse_bibtex_inner(&text).map_err(message)
}

/// The body of [`interop_parse_bibtex`], without a Tauri runtime.
fn parse_bibtex_inner(text: &str) -> AppResult<BibtexImport> {
    interop::parse_bibtex_reporting(text)
}

/// Writes the citations out as a BibTeX file (feature 968).
#[tauri::command]
pub fn interop_write_bibtex(entries: Vec<BibEntry>) -> CmdResult<String> {
    write_bibtex_inner(&entries).map_err(message)
}

/// The body of [`interop_write_bibtex`], without a Tauri runtime.
fn write_bibtex_inner(entries: &[BibEntry]) -> AppResult<String> {
    interop::write_bibtex(entries)
}

// ── The headless command line (feature 974) ────────────────────────────

/// Runs a headless conversion (feature 974).
///
/// The same conversions the app does, without a window.
#[tauri::command]
pub fn interop_convert(command: CliCommand) -> CmdResult<CliOutcome> {
    convert_inner(command).map_err(message)
}

/// The body of [`interop_convert`], without a Tauri runtime.
fn convert_inner(command: CliCommand) -> AppResult<CliOutcome> {
    interop::convert(command)
}

// ── The plugin API (feature 975) ───────────────────────────────────────

/// The surface a plugin may call (feature 975).
#[tauri::command]
pub fn interop_plugin_api() -> CmdResult<PluginApi> {
    plugin_api_inner().map_err(message)
}

/// The body of [`interop_plugin_api`], without a Tauri runtime.
fn plugin_api_inner() -> AppResult<PluginApi> {
    interop::plugin_api()
}

// ── Boundary checks ────────────────────────────────────────────────────

/// Checks a path the caller named, before anything is written to it.
///
/// The path must be absolute, because a relative path would land wherever
/// the process happens to be standing, and it must not climb out of the
/// directory it was meant for. A path that tries to escape is refused *by
/// name*, so the reader is told which part of it was wrong.
fn require_output_path(path: &str) -> AppResult<PathBuf> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument(
            "an output path is required".into(),
        ));
    }
    if trimmed.contains('\0') {
        return Err(AppError::InvalidArgument(
            "an output path cannot contain a null character".into(),
        ));
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && !matches!(bytes.get(2), Some(b'\\') | Some(b'/'))
    {
        return Err(AppError::InvalidArgument(
            "a drive-relative output path is not allowed".into(),
        ));
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err(AppError::InvalidArgument(format!(
            "the output path {trimmed:?} must be absolute"
        )));
    }
    if path
        .components()
        .any(|component| component == Component::ParentDir)
    {
        return Err(AppError::InvalidArgument(format!(
            "the output path {trimmed:?} contains '..', which would leave the directory it was meant for"
        )));
    }
    Ok(path)
}

/// Checks a folder the caller named, before anything is written into it.
///
/// The same rules as a file path. The files written inside it have names the
/// service derives, so they cannot leave it either.
fn require_output_dir(path: &str) -> AppResult<PathBuf> {
    require_output_path(path)
}

#[cfg(test)]
mod tests;

//! Notes commands — the IPC surface for the notes subsystem.
//!
//! Thin shells over [`crate::services::notes`]: validate, delegate, map the
//! error. Every command body below is a two-line shell over a private
//! function that takes [`crate::database::Database`] and can be unit-tested
//! without a Tauri runtime. See [`crate::commands::notes::tests`].
//!
//! Nothing a caller sends is interpolated into a statement. The export format
//! is checked against a closed set of names, and the ids are bound
//! parameters: the IPC boundary is memory-unsafe, not merely wrong.

use tauri::State;

use super::CmdResult;
use crate::database::Database;
use crate::errors::{message, AppError, AppResult};
use crate::services::notes::{
    self, CreateNoteParams, ListNotesParams, Note, NoteGraph, NoteLink, NoteTemplate,
    UpdateNoteParams,
};
use crate::AppState;

// ── The export formats ───────────────────────────────────────────────────

/// The export formats the reader may ask for.
///
/// A closed set. An unknown format is rejected rather than guessed at: a
/// reader who asked for something that does not exist would otherwise be
/// handed a file in a format they did not choose, and the default is the
/// quietest possible version of that bug.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ExportFormat {
    Markdown,
    Html,
    Text,
}

impl ExportFormat {
    /// Parses a caller-supplied format name.
    fn parse(raw: &str) -> Result<Self, AppError> {
        match raw {
            "markdown" => Ok(Self::Markdown),
            "html" => Ok(Self::Html),
            "text" => Ok(Self::Text),
            other => Err(AppError::InvalidArgument(format!(
                "unknown export format {other:?}; expected markdown, html or text"
            ))),
        }
    }
}

// ── Notes ─────────────────────────────────────────────────────────────────

/// Creates a note.
#[tauri::command]
pub fn notes_create(state: State<'_, AppState>, params: CreateNoteParams) -> CmdResult<Note> {
    notes_create_inner(&state.db, params).map_err(message)
}

fn notes_create_inner(db: &Database, params: CreateNoteParams) -> AppResult<Note> {
    notes::create(db, params)
}

/// Edits a note.
#[tauri::command]
pub fn notes_update(
    state: State<'_, AppState>,
    id: String,
    params: UpdateNoteParams,
) -> CmdResult<Note> {
    notes_update_inner(&state.db, &id, params).map_err(message)
}

fn notes_update_inner(db: &Database, id: &str, params: UpdateNoteParams) -> AppResult<Note> {
    notes::update(db, id, params)
}

/// Reads one note.
#[tauri::command]
pub fn notes_get(state: State<'_, AppState>, id: String) -> CmdResult<Note> {
    notes_get_inner(&state.db, &id).map_err(message)
}

fn notes_get_inner(db: &Database, id: &str) -> AppResult<Note> {
    notes::get(db, id)
}

/// Deletes a note.
#[tauri::command]
pub fn notes_delete(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    notes_delete_inner(&state.db, &id).map_err(message)
}

fn notes_delete_inner(db: &Database, id: &str) -> AppResult<()> {
    notes::delete(db, id)
}

/// Lists the notes, pinned first and newest first.
#[tauri::command]
pub fn notes_list(
    state: State<'_, AppState>,
    params: Option<ListNotesParams>,
) -> CmdResult<Vec<Note>> {
    notes_list_inner(&state.db, params.unwrap_or_default()).map_err(message)
}

fn notes_list_inner(db: &Database, params: ListNotesParams) -> AppResult<Vec<Note>> {
    notes::list(db, params)
}

/// The notes whose bodies link to this note.
#[tauri::command]
pub fn notes_backlinks(state: State<'_, AppState>, id: String) -> CmdResult<Vec<NoteLink>> {
    notes_backlinks_inner(&state.db, &id).map_err(message)
}

fn notes_backlinks_inner(db: &Database, id: &str) -> AppResult<Vec<NoteLink>> {
    notes::backlinks(db, id)
}

/// The notes this note links to.
#[tauri::command]
pub fn notes_outgoing_links(state: State<'_, AppState>, id: String) -> CmdResult<Vec<NoteLink>> {
    notes_outgoing_links_inner(&state.db, &id).map_err(message)
}

fn notes_outgoing_links_inner(db: &Database, id: &str) -> AppResult<Vec<NoteLink>> {
    notes::outgoing_links(db, id)
}

/// Every note and every link between them.
#[tauri::command]
pub fn notes_graph(state: State<'_, AppState>) -> CmdResult<NoteGraph> {
    notes_graph_inner(&state.db).map_err(message)
}

fn notes_graph_inner(db: &Database) -> AppResult<NoteGraph> {
    notes::graph(db)
}

/// The note for a date, created the first time it is asked for.
#[tauri::command]
pub fn notes_daily(state: State<'_, AppState>, date: String) -> CmdResult<Note> {
    notes_daily_inner(&state.db, &date).map_err(message)
}

fn notes_daily_inner(db: &Database, date: &str) -> AppResult<Note> {
    notes::daily_note(db, date)
}

/// The templates a note can start from.
#[tauri::command]
pub fn notes_templates() -> CmdResult<Vec<NoteTemplate>> {
    Ok(notes_templates_inner())
}

fn notes_templates_inner() -> Vec<NoteTemplate> {
    notes::TEMPLATES.to_vec()
}

/// Exports notes as one document.
///
/// `format` is one of `markdown`, `html` or `text`; anything else is
/// rejected before the notes are read.
#[tauri::command]
pub fn notes_export(
    state: State<'_, AppState>,
    ids: Vec<String>,
    format: String,
) -> CmdResult<String> {
    notes_export_inner(&state.db, &ids, &format).map_err(message)
}

fn notes_export_inner(db: &Database, ids: &[String], format: &str) -> AppResult<String> {
    match ExportFormat::parse(format)? {
        ExportFormat::Markdown => notes::export_markdown(db, ids),
        ExportFormat::Html => notes::export_html(db, ids),
        ExportFormat::Text => notes::export_text(db, ids),
    }
}

#[cfg(test)]
mod tests;

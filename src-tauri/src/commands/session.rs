//! Command surface for the reader's session (features 18, 81, 82).
//!
//! Thin shells over [`crate::services::session`]: validate, delegate, map
//! the error. Every command body is a two-line shell over a private function
//! that takes [`crate::database::Database`] and can therefore be unit-tested
//! without a Tauri runtime. See [`crate::commands::session::tests`].
//!
//! Nothing here interpolates a caller string into a command. The document id
//! and the fit mode are values handed to the service, which uses them as a
//! bound parameter in a statement and as a token in a closed set; neither
//! reaches SQL as anything but a value, and neither reaches a shell.

use tauri::State;

use crate::commands::CmdResult;
use crate::database::Database;
use crate::errors::{message, AppResult};
use crate::services::session::{self, DocumentPreferences, FitMode, HistoryEntry, Session};
use crate::AppState;

/// The preferences the reader chose for a document (feature 18).
#[tauri::command]
pub fn session_document_preferences(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<DocumentPreferences> {
    session_document_preferences_inner(&state.db, &document_id).map_err(message)
}

/// The body of [`session_document_preferences`], without a Tauri runtime.
fn session_document_preferences_inner(
    db: &Database,
    document_id: &str,
) -> AppResult<DocumentPreferences> {
    session::document_preferences(db, document_id)
}

/// Saves the preferences the reader chose for a document (feature 18).
#[tauri::command]
pub fn session_save_document_preferences(
    state: State<'_, AppState>,
    document_id: String,
    zoom: f64,
    fit_mode: String,
) -> CmdResult<()> {
    session_save_document_preferences_inner(&state.db, &document_id, zoom, &fit_mode)
        .map_err(message)
}

/// The body of [`session_save_document_preferences`], without a Tauri runtime.
fn session_save_document_preferences_inner(
    db: &Database,
    document_id: &str,
    zoom: f64,
    fit_mode: &str,
) -> AppResult<()> {
    let fit_mode = FitMode::parse(fit_mode)?;
    session::save_document_preferences(db, document_id, DocumentPreferences { zoom, fit_mode })
}

/// Records a place the reader has been (features 81, 82).
#[tauri::command]
pub fn session_push_history(
    state: State<'_, AppState>,
    document_id: String,
    page: i64,
    at: String,
) -> CmdResult<()> {
    session_push_history_inner(&state.db, &document_id, page, &at).map_err(message)
}

/// The body of [`session_push_history`], without a Tauri runtime.
fn session_push_history_inner(
    db: &Database,
    document_id: &str,
    page: i64,
    at: &str,
) -> AppResult<()> {
    session::push_history(
        db,
        HistoryEntry {
            document_id: document_id.to_string(),
            page,
            at: at.to_string(),
        },
    )
}

/// A document's location history, newest first (features 81, 82).
#[tauri::command]
pub fn session_history(
    state: State<'_, AppState>,
    document_id: String,
    limit: Option<i64>,
) -> CmdResult<Vec<HistoryEntry>> {
    session_history_inner(&state.db, &document_id, limit).map_err(message)
}

/// The body of [`session_history`], without a Tauri runtime.
fn session_history_inner(
    db: &Database,
    document_id: &str,
    limit: Option<i64>,
) -> AppResult<Vec<HistoryEntry>> {
    session::history(db, document_id, limit)
}

/// Empties a document's location history.
#[tauri::command]
pub fn session_clear_history(state: State<'_, AppState>, document_id: String) -> CmdResult<()> {
    session_clear_history_inner(&state.db, &document_id).map_err(message)
}

/// The body of [`session_clear_history`], without a Tauri runtime.
fn session_clear_history_inner(db: &Database, document_id: &str) -> AppResult<()> {
    session::clear_history(db, document_id)
}

/// Saves the session: the open documents and where the reader was in each.
#[tauri::command]
pub fn session_save(state: State<'_, AppState>, session: Session) -> CmdResult<()> {
    session_save_inner(&state.db, session).map_err(message)
}

/// The body of [`session_save`], without a Tauri runtime.
fn session_save_inner(db: &Database, session: Session) -> AppResult<()> {
    session::save_session(db, session)
}

/// The session, or `None` when there is none.
#[tauri::command]
pub fn session_load(state: State<'_, AppState>) -> CmdResult<Option<Session>> {
    session_load_inner(&state.db).map_err(message)
}

/// The body of [`session_load`], without a Tauri runtime.
fn session_load_inner(db: &Database) -> AppResult<Option<Session>> {
    session::load_session(db)
}

#[cfg(test)]
mod tests;

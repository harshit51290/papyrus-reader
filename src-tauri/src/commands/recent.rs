//! Command surface for the recently-opened list (features 2, 3, 578).
//!
//! Thin shells over [`crate::services::recent`]: validate, delegate, map the
//! error. Every command body is a two-line shell over a private function that
//! takes [`crate::database::Database`] and can therefore be unit-tested without
//! a Tauri runtime. See [`crate::commands::recent::tests`].
//!
//! Nothing here interpolates a caller string into a command. The path and the
//! title are values handed to the service, which stores them inside a JSON
//! document; neither reaches SQL as anything but a bound value, and neither
//! reaches a shell.

use tauri::State;

use crate::commands::CmdResult;
use crate::database::Database;
use crate::errors::{message, AppResult};
use crate::services::recent::{self, RecentFile};
use crate::AppState;

/// The recently-opened documents, newest first.
///
/// `limit` caps how many come back; `None` returns everything the store holds.
#[tauri::command]
pub fn recent_list(state: State<'_, AppState>, limit: Option<i64>) -> CmdResult<Vec<RecentFile>> {
    recent_list_inner(&state.db, limit).map_err(message)
}

/// The body of [`recent_list`], without a Tauri runtime.
fn recent_list_inner(db: &Database, limit: Option<i64>) -> AppResult<Vec<RecentFile>> {
    recent::list_recent(db, limit)
}

/// Records that a document was opened.
///
/// Re-opening a document already in the list moves it to the top rather than
/// adding a second row.
#[tauri::command]
pub fn recent_record_open(
    state: State<'_, AppState>,
    path: String,
    title: String,
) -> CmdResult<()> {
    recent_record_open_inner(&state.db, &path, &title).map_err(message)
}

/// The body of [`recent_record_open`], without a Tauri runtime.
fn recent_record_open_inner(db: &Database, path: &str, title: &str) -> AppResult<()> {
    recent::record_open(db, path, title)
}

/// Empties the list.
#[tauri::command]
pub fn recent_clear(state: State<'_, AppState>) -> CmdResult<()> {
    recent_clear_inner(&state.db).map_err(message)
}

/// The body of [`recent_clear`], without a Tauri runtime.
fn recent_clear_inner(db: &Database) -> AppResult<()> {
    recent::clear_recent(db)
}

/// Removes one entry — the file is gone, or the reader asked for it to be
/// forgotten.
#[tauri::command]
pub fn recent_forget(state: State<'_, AppState>, path: String) -> CmdResult<()> {
    recent_forget_inner(&state.db, &path).map_err(message)
}

/// The body of [`recent_forget`], without a Tauri runtime.
fn recent_forget_inner(db: &Database, path: &str) -> AppResult<()> {
    recent::forget(db, path)
}

#[cfg(test)]
mod tests;

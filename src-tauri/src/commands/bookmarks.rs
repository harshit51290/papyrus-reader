//! Bookmark commands (features 508â€“517).
//!
//! Thin shells over [`crate::services::bookmarks`], on the same terms as the
//! annotation commands are over `annotations`. Every rule â€” the star's
//! idempotence, the trail's cap, the colour check â€” lives in the service, so
//! none of it needs a Tauri runtime to be tested.

use std::collections::BTreeMap;

use tauri::State;

use crate::commands::CmdResult;
use crate::database::models::{
    Bookmark, BookmarkFolder, CreateBookmarkFolderParams, CreateBookmarkParams, ReadingPosition,
    UpdateBookmarkParams,
};
use crate::errors::message;
use crate::services::bookmarks;
use crate::AppState;

/// Lists a document's bookmarks.
///
/// The app's own reading-position bookmark is excluded unless it is asked for:
/// it is bookkeeping, and a reader listing their bookmarks wants the places
/// they chose.
#[tauri::command]
pub fn list_bookmarks(
    state: State<'_, AppState>,
    document_id: String,
    include_auto: Option<bool>,
    folder_id: Option<String>,
) -> CmdResult<Vec<Bookmark>> {
    bookmarks::list(
        &state.db,
        &document_id,
        include_auto.unwrap_or(false),
        folder_id.as_deref(),
    )
    .map_err(message)
}

/// Every bookmark in the document, regardless of folder.
///
/// The panel wants the whole set in one read and groups it on screen; making
/// it call [`list_bookmarks`] once per folder would be a round trip per group
/// to assemble one list.
#[tauri::command]
pub fn all_bookmarks(state: State<'_, AppState>, document_id: String) -> CmdResult<Vec<Bookmark>> {
    bookmarks::list_all(&state.db, &document_id).map_err(message)
}

#[tauri::command]
pub fn get_bookmark(state: State<'_, AppState>, id: String) -> CmdResult<Bookmark> {
    bookmarks::get(&state.db, &id).map_err(message)
}

/// The position the app keeps for the reader's place in the document
/// (feature 515). Absent until the reader has been somewhere.
#[tauri::command]
pub fn reading_position(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<Option<Bookmark>> {
    bookmarks::auto_position(&state.db, &document_id).map_err(message)
}

#[tauri::command]
pub fn create_bookmark(
    state: State<'_, AppState>,
    params: CreateBookmarkParams,
) -> CmdResult<Bookmark> {
    bookmarks::create(&state.db, params).map_err(message)
}

#[tauri::command]
pub fn update_bookmark(
    state: State<'_, AppState>,
    id: String,
    params: UpdateBookmarkParams,
) -> CmdResult<Bookmark> {
    bookmarks::update(&state.db, &id, params).map_err(message)
}

#[tauri::command]
pub fn delete_bookmark(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    bookmarks::delete(&state.db, &id).map_err(message)
}

/// Stars or unstars a page (feature 511).
///
/// `starred` is the state the reader wants, not a toggle, so calling this
/// twice with the same value leaves the page where it was.
#[tauri::command]
pub fn set_page_bookmark(
    state: State<'_, AppState>,
    document_id: String,
    page: i64,
    starred: bool,
) -> CmdResult<Option<Bookmark>> {
    bookmarks::set_quick(&state.db, &document_id, page, starred).map_err(message)
}

/// Records where the reader is (feature 515). One row per document, rewritten
/// as they move.
#[tauri::command]
pub fn save_reading_position(
    state: State<'_, AppState>,
    document_id: String,
    page: i64,
    y_offset: f64,
) -> CmdResult<Bookmark> {
    bookmarks::set_auto_position(&state.db, &document_id, page, y_offset).map_err(message)
}

/// Notes that the reader was on a page (feature 517).
#[tauri::command]
pub fn record_page_visit(
    state: State<'_, AppState>,
    document_id: String,
    page: i64,
) -> CmdResult<()> {
    bookmarks::record_visit(&state.db, &document_id, page).map_err(message)
}

/// The reader's reading trail (feature 517), most recent first.
#[tauri::command]
pub fn reading_history(
    state: State<'_, AppState>,
    document_id: String,
    limit: Option<i64>,
) -> CmdResult<Vec<ReadingPosition>> {
    bookmarks::history(&state.db, &document_id, limit).map_err(message)
}

/// Bookmark counts keyed by page, for the rail's markers (feature 149).
#[tauri::command]
pub fn bookmark_page_counts(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<BTreeMap<i64, i64>> {
    bookmarks::page_counts(&state.db, &document_id).map_err(message)
}

/// The bookmarks on one page (feature 484).
#[tauri::command]
pub fn bookmarks_on_page(
    state: State<'_, AppState>,
    document_id: String,
    page: i64,
) -> CmdResult<Vec<Bookmark>> {
    bookmarks::for_page(&state.db, &document_id, page).map_err(message)
}

// â”€â”€ Folders (feature 510) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

#[tauri::command]
pub fn list_bookmark_folders(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<Vec<BookmarkFolder>> {
    bookmarks::list_folders(&state.db, &document_id).map_err(message)
}

#[tauri::command]
pub fn create_bookmark_folder(
    state: State<'_, AppState>,
    params: CreateBookmarkFolderParams,
) -> CmdResult<BookmarkFolder> {
    bookmarks::create_folder(&state.db, params).map_err(message)
}

/// Deletes a folder. The bookmarks inside are filed, not destroyed.
#[tauri::command]
pub fn delete_bookmark_folder(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    bookmarks::delete_folder(&state.db, &id).map_err(message)
}

//! The library surface: collections, tags, ratings, the trash, duplicates and
//! the statistics panel (features 161–209, 225–227, 233, 239–241).
//!
//! Thin shells over [`crate::services::library`]: validate, delegate, map the
//! error. Anything with a rule in it lives in the service, so every command
//! body below is a two-line shell over a private `*_inner` function that takes
//! [`crate::database::Database`] and can be unit-tested without a Tauri
//! runtime. See [`crate::commands::library::tests`].
//!
//! **No caller string is interpolated into a command.** The strings that reach
//! SQL are bound parameters, and the one string that names a column — the sort
//! field — is chosen from a closed set inside the service. The IPC boundary is
//! memory-unsafe, not merely wrong.

use tauri::State;

use super::CmdResult;
use crate::database::Database;
use crate::errors::{message, AppResult};
use crate::services::library::{
    self, AuthorGroup, Collection, CollectionNode, DuplicateGroup, ExtendedLibraryStats, Goals,
    LibraryFilter, LibraryItem, MissingDocument, SeriesGroup, StorageUsage,
};
use crate::services::study::Streak;
use crate::AppState;

// ── Collections ──────────────────────────────────────────────────────────

/// The collections, as a forest.
#[tauri::command]
pub fn library_list_collections(state: State<'_, AppState>) -> CmdResult<Vec<CollectionNode>> {
    library_list_collections_inner(&state.db).map_err(message)
}

fn library_list_collections_inner(db: &Database) -> AppResult<Vec<CollectionNode>> {
    library::list_collections(db)
}

/// Creates a collection.
#[tauri::command]
pub fn library_create_collection(
    state: State<'_, AppState>,
    name: String,
    description: Option<String>,
    colour: Option<String>,
    icon: Option<String>,
    parent_id: Option<String>,
) -> CmdResult<Collection> {
    library_create_collection_inner(
        &state.db,
        &name,
        description.as_deref(),
        colour.as_deref(),
        icon.as_deref(),
        parent_id.as_deref(),
    )
    .map_err(message)
}

fn library_create_collection_inner(
    db: &Database,
    name: &str,
    description: Option<&str>,
    colour: Option<&str>,
    icon: Option<&str>,
    parent_id: Option<&str>,
) -> AppResult<Collection> {
    library::create_collection(db, name, description, colour, icon, parent_id)
}

/// Renames a collection.
#[tauri::command]
pub fn library_rename_collection(
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> CmdResult<Collection> {
    library_rename_collection_inner(&state.db, &id, &name).map_err(message)
}

fn library_rename_collection_inner(db: &Database, id: &str, name: &str) -> AppResult<Collection> {
    library::rename_collection(db, id, name)
}

/// Changes a collection's colour.
#[tauri::command]
pub fn library_set_collection_colour(
    state: State<'_, AppState>,
    id: String,
    colour: String,
) -> CmdResult<Collection> {
    library_set_collection_colour_inner(&state.db, &id, &colour).map_err(message)
}

fn library_set_collection_colour_inner(
    db: &Database,
    id: &str,
    colour: &str,
) -> AppResult<Collection> {
    library::set_collection_colour(db, id, colour)
}

/// Changes a collection's icon.
#[tauri::command]
pub fn library_set_collection_icon(
    state: State<'_, AppState>,
    id: String,
    icon: String,
) -> CmdResult<Collection> {
    library_set_collection_icon_inner(&state.db, &id, &icon).map_err(message)
}

fn library_set_collection_icon_inner(db: &Database, id: &str, icon: &str) -> AppResult<Collection> {
    library::set_collection_icon(db, id, icon)
}

/// Deletes a collection, unfiling the documents in it.
#[tauri::command]
pub fn library_delete_collection(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    library_delete_collection_inner(&state.db, &id).map_err(message)
}

fn library_delete_collection_inner(db: &Database, id: &str) -> AppResult<()> {
    library::delete_collection(db, id)
}

// ── Tags ─────────────────────────────────────────────────────────────────

/// The tags, with the number of documents carrying each.
#[tauri::command]
pub fn library_list_tags(
    state: State<'_, AppState>,
) -> CmdResult<Vec<crate::database::models::Tag>> {
    library_list_tags_inner(&state.db).map_err(message)
}

fn library_list_tags_inner(db: &Database) -> AppResult<Vec<crate::database::models::Tag>> {
    library::list_tags(db)
}

/// Creates a tag.
#[tauri::command]
pub fn library_create_tag(
    state: State<'_, AppState>,
    name: String,
    colour: Option<String>,
) -> CmdResult<crate::database::models::Tag> {
    library_create_tag_inner(&state.db, &name, colour.as_deref()).map_err(message)
}

fn library_create_tag_inner(
    db: &Database,
    name: &str,
    colour: Option<&str>,
) -> AppResult<crate::database::models::Tag> {
    library::create_tag(db, name, colour)
}

/// Renames a tag.
#[tauri::command]
pub fn library_rename_tag(
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> CmdResult<crate::database::models::Tag> {
    library_rename_tag_inner(&state.db, &id, &name).map_err(message)
}

fn library_rename_tag_inner(
    db: &Database,
    id: &str,
    name: &str,
) -> AppResult<crate::database::models::Tag> {
    library::rename_tag(db, id, name)
}

/// Changes a tag's colour.
#[tauri::command]
pub fn library_set_tag_colour(
    state: State<'_, AppState>,
    id: String,
    colour: String,
) -> CmdResult<crate::database::models::Tag> {
    library_set_tag_colour_inner(&state.db, &id, &colour).map_err(message)
}

fn library_set_tag_colour_inner(
    db: &Database,
    id: &str,
    colour: &str,
) -> AppResult<crate::database::models::Tag> {
    library::set_tag_colour(db, id, colour)
}

/// Deletes a tag, untagging the documents that carried it.
#[tauri::command]
pub fn library_delete_tag(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    library_delete_tag_inner(&state.db, &id).map_err(message)
}

fn library_delete_tag_inner(db: &Database, id: &str) -> AppResult<()> {
    library::delete_tag(db, id)
}

/// Replaces the set of tags on a document.
#[tauri::command]
pub fn library_set_document_tags(
    state: State<'_, AppState>,
    document_id: String,
    tag_ids: Vec<String>,
) -> CmdResult<()> {
    library_set_document_tags_inner(&state.db, &document_id, &tag_ids).map_err(message)
}

fn library_set_document_tags_inner(
    db: &Database,
    document_id: &str,
    tag_ids: &[String],
) -> AppResult<()> {
    library::set_document_tags(db, document_id, tag_ids)
}

// ── Filing documents ─────────────────────────────────────────────────────

/// Files a document in a collection, leaving its other collections alone.
#[tauri::command]
pub fn library_add_to_collection(
    state: State<'_, AppState>,
    document_id: String,
    collection_id: String,
) -> CmdResult<()> {
    library_add_to_collection_inner(&state.db, &document_id, &collection_id).map_err(message)
}

fn library_add_to_collection_inner(
    db: &Database,
    document_id: &str,
    collection_id: &str,
) -> AppResult<()> {
    library::add_to_collection(db, document_id, collection_id)
}

/// Takes a document out of one collection.
#[tauri::command]
pub fn library_remove_from_collection(
    state: State<'_, AppState>,
    document_id: String,
    collection_id: String,
) -> CmdResult<()> {
    library_remove_from_collection_inner(&state.db, &document_id, &collection_id).map_err(message)
}

fn library_remove_from_collection_inner(
    db: &Database,
    document_id: &str,
    collection_id: &str,
) -> AppResult<()> {
    library::remove_from_collection(db, document_id, collection_id)
}

/// Moves a document into a collection, taking it out of the others.
#[tauri::command]
pub fn library_move_to_collection(
    state: State<'_, AppState>,
    document_id: String,
    collection_id: String,
) -> CmdResult<()> {
    library_move_to_collection_inner(&state.db, &document_id, &collection_id).map_err(message)
}

fn library_move_to_collection_inner(
    db: &Database,
    document_id: &str,
    collection_id: &str,
) -> AppResult<()> {
    library::move_to_collection(db, document_id, collection_id)
}

// ── A document's own flags ───────────────────────────────────────────────

/// Sets a document's rating: 0 for unrated, 1 to 5 for the stars.
#[tauri::command]
pub fn library_set_rating(
    state: State<'_, AppState>,
    id: String,
    rating: i64,
) -> CmdResult<LibraryItem> {
    library_set_rating_inner(&state.db, &id, rating).map_err(message)
}

fn library_set_rating_inner(db: &Database, id: &str, rating: i64) -> AppResult<LibraryItem> {
    library::set_rating(db, id, rating)
}

/// Sets a document's read status.
#[tauri::command]
pub fn library_set_read_status(
    state: State<'_, AppState>,
    id: String,
    status: String,
) -> CmdResult<LibraryItem> {
    library_set_read_status_inner(&state.db, &id, &status).map_err(message)
}

fn library_set_read_status_inner(db: &Database, id: &str, status: &str) -> AppResult<LibraryItem> {
    library::set_read_status(db, id, status)
}

/// Stars or unstars a document.
#[tauri::command]
pub fn library_set_favorite(
    state: State<'_, AppState>,
    id: String,
    favorite: bool,
) -> CmdResult<LibraryItem> {
    library_set_favorite_inner(&state.db, &id, favorite).map_err(message)
}

fn library_set_favorite_inner(db: &Database, id: &str, favorite: bool) -> AppResult<LibraryItem> {
    library::set_favorite(db, id, favorite)
}

/// Pins a document above the rest of the library.
#[tauri::command]
pub fn library_pin_document(
    state: State<'_, AppState>,
    id: String,
    pinned: bool,
) -> CmdResult<LibraryItem> {
    library_pin_document_inner(&state.db, &id, pinned).map_err(message)
}

fn library_pin_document_inner(db: &Database, id: &str, pinned: bool) -> AppResult<LibraryItem> {
    library::pin_document(db, id, pinned)
}

/// Hides a document from the library without deleting it.
#[tauri::command]
pub fn library_hide_document(
    state: State<'_, AppState>,
    id: String,
    hidden: bool,
) -> CmdResult<LibraryItem> {
    library_hide_document_inner(&state.db, &id, hidden).map_err(message)
}

fn library_hide_document_inner(db: &Database, id: &str, hidden: bool) -> AppResult<LibraryItem> {
    library::hide_document(db, id, hidden)
}

// ── The trash ────────────────────────────────────────────────────────────

/// Moves a document to the trash.
#[tauri::command]
pub fn library_trash_document(state: State<'_, AppState>, id: String) -> CmdResult<LibraryItem> {
    library_trash_document_inner(&state.db, &id).map_err(message)
}

fn library_trash_document_inner(db: &Database, id: &str) -> AppResult<LibraryItem> {
    library::trash_document(db, id)
}

/// Takes a document out of the trash.
#[tauri::command]
pub fn library_restore_document(state: State<'_, AppState>, id: String) -> CmdResult<LibraryItem> {
    library_restore_document_inner(&state.db, &id).map_err(message)
}

fn library_restore_document_inner(db: &Database, id: &str) -> AppResult<LibraryItem> {
    library::restore_document(db, id)
}

/// Deletes a document for good, index rows included.
#[tauri::command]
pub fn library_purge_document(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    library_purge_document_inner(&state.db, &id).map_err(message)
}

fn library_purge_document_inner(db: &Database, id: &str) -> AppResult<()> {
    library::purge_document(db, id)
}

/// The documents in the trash.
#[tauri::command]
pub fn library_list_trash(state: State<'_, AppState>) -> CmdResult<Vec<LibraryItem>> {
    library_list_trash_inner(&state.db).map_err(message)
}

fn library_list_trash_inner(db: &Database) -> AppResult<Vec<LibraryItem>> {
    library::list_trash(db)
}

// ── Duplicates ───────────────────────────────────────────────────────────

/// The groups of documents that share a content hash.
#[tauri::command]
pub fn library_find_duplicates(state: State<'_, AppState>) -> CmdResult<Vec<DuplicateGroup>> {
    library_find_duplicates_inner(&state.db).map_err(message)
}

fn library_find_duplicates_inner(db: &Database) -> AppResult<Vec<DuplicateGroup>> {
    library::find_duplicates(db)
}

/// Merges duplicates into one document, in one transaction.
#[tauri::command]
pub fn library_merge_duplicates(
    state: State<'_, AppState>,
    keep_id: String,
    remove_ids: Vec<String>,
) -> CmdResult<()> {
    library_merge_duplicates_inner(&state.db, &keep_id, &remove_ids).map_err(message)
}

fn library_merge_duplicates_inner(
    db: &Database,
    keep_id: &str,
    remove_ids: &[String],
) -> AppResult<()> {
    library::merge_duplicates(db, keep_id, remove_ids)
}

// ── Missing files ────────────────────────────────────────────────────────

/// The documents whose file is no longer where the library says it is.
#[tauri::command]
pub fn library_detect_missing_files(state: State<'_, AppState>) -> CmdResult<Vec<MissingDocument>> {
    library_detect_missing_files_inner(&state.db).map_err(message)
}

fn library_detect_missing_files_inner(db: &Database) -> AppResult<Vec<MissingDocument>> {
    library::detect_missing_files(db)
}

// ── Statistics ───────────────────────────────────────────────────────────

/// The library statistics panel's data.
#[tauri::command]
pub fn library_extended_stats(state: State<'_, AppState>) -> CmdResult<ExtendedLibraryStats> {
    library_extended_stats_inner(&state.db).map_err(message)
}

fn library_extended_stats_inner(db: &Database) -> AppResult<ExtendedLibraryStats> {
    library::extended_stats(db)
}

/// The reader's reading streak: the days, and the runs they make.
#[tauri::command]
pub fn library_reading_streak(state: State<'_, AppState>) -> CmdResult<Streak> {
    library_reading_streak_inner(&state.db).map_err(message)
}

fn library_reading_streak_inner(db: &Database) -> AppResult<Streak> {
    library::reading_streak(db)
}

/// The reader's reading goal, and today's progress towards it.
#[tauri::command]
pub fn library_reading_goals(state: State<'_, AppState>) -> CmdResult<Goals> {
    library_reading_goals_inner(&state.db).map_err(message)
}

fn library_reading_goals_inner(db: &Database) -> AppResult<Goals> {
    library::reading_goals(db)
}

/// Sets the daily reading goal.
#[tauri::command]
pub fn library_set_reading_goal(
    state: State<'_, AppState>,
    target_documents: u32,
    target_minutes: u32,
) -> CmdResult<Goals> {
    library_set_reading_goal_inner(&state.db, target_documents, target_minutes).map_err(message)
}

fn library_set_reading_goal_inner(
    db: &Database,
    target_documents: u32,
    target_minutes: u32,
) -> AppResult<Goals> {
    library::set_reading_goal(db, target_documents, target_minutes)
}

/// What the library is using on disk.
#[tauri::command]
pub fn library_storage_usage(state: State<'_, AppState>) -> CmdResult<StorageUsage> {
    library_storage_usage_inner(&state.db).map_err(message)
}

fn library_storage_usage_inner(db: &Database) -> AppResult<StorageUsage> {
    library::storage_usage(db)
}

// ── Grouping ─────────────────────────────────────────────────────────────

/// The documents, grouped by author.
#[tauri::command]
pub fn library_group_by_author(state: State<'_, AppState>) -> CmdResult<Vec<AuthorGroup>> {
    library_group_by_author_inner(&state.db).map_err(message)
}

fn library_group_by_author_inner(db: &Database) -> AppResult<Vec<AuthorGroup>> {
    library::group_by_author(db)
}

/// The documents, grouped by series.
#[tauri::command]
pub fn library_group_by_series(state: State<'_, AppState>) -> CmdResult<Vec<SeriesGroup>> {
    library_group_by_series_inner(&state.db).map_err(message)
}

fn library_group_by_series_inner(db: &Database) -> AppResult<Vec<SeriesGroup>> {
    library::group_by_series(db)
}

// ── Shelves ──────────────────────────────────────────────────────────────

/// The most recently added documents.
#[tauri::command]
pub fn library_recent_documents(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> CmdResult<Vec<crate::database::models::Document>> {
    library_recent_documents_inner(&state.db, limit).map_err(message)
}

fn library_recent_documents_inner(
    db: &Database,
    limit: Option<i64>,
) -> AppResult<Vec<crate::database::models::Document>> {
    library::recent_documents(db, limit)
}

/// The documents the reader was part-way through.
#[tauri::command]
pub fn library_continue_reading(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> CmdResult<Vec<crate::database::models::Document>> {
    library_continue_reading_inner(&state.db, limit).map_err(message)
}

fn library_continue_reading_inner(
    db: &Database,
    limit: Option<i64>,
) -> AppResult<Vec<crate::database::models::Document>> {
    library::continue_reading(db, limit)
}

// ── Listing ──────────────────────────────────────────────────────────────

/// The library, narrowed by a set of filters and ordered by a closed sort.
#[tauri::command]
pub fn library_list_filtered(
    state: State<'_, AppState>,
    filters: Vec<LibraryFilter>,
    sort_field: Option<String>,
    sort_direction: Option<String>,
    limit: Option<i64>,
) -> CmdResult<Vec<LibraryItem>> {
    library_list_filtered_inner(
        &state.db,
        &filters,
        sort_field.as_deref(),
        sort_direction.as_deref(),
        limit,
    )
    .map_err(message)
}

fn library_list_filtered_inner(
    db: &Database,
    filters: &[LibraryFilter],
    sort_field: Option<&str>,
    sort_direction: Option<&str>,
    limit: Option<i64>,
) -> AppResult<Vec<LibraryItem>> {
    library::filter_documents(db, filters, sort_field, sort_direction, limit)
}

// ── Batch actions ────────────────────────────────────────────────────────

/// Tags several documents at once.
#[tauri::command]
pub fn library_batch_tag(
    state: State<'_, AppState>,
    ids: Vec<String>,
    tag: String,
) -> CmdResult<usize> {
    library_batch_tag_inner(&state.db, &ids, &tag).map_err(message)
}

fn library_batch_tag_inner(db: &Database, ids: &[String], tag: &str) -> AppResult<usize> {
    library::batch_tag(db, ids, tag)
}

/// Moves several documents to the trash at once.
#[tauri::command]
pub fn library_batch_delete(state: State<'_, AppState>, ids: Vec<String>) -> CmdResult<usize> {
    library_batch_delete_inner(&state.db, &ids).map_err(message)
}

fn library_batch_delete_inner(db: &Database, ids: &[String]) -> AppResult<usize> {
    library::batch_delete(db, ids)
}

/// Moves several documents into one collection at once.
#[tauri::command]
pub fn library_batch_move(
    state: State<'_, AppState>,
    ids: Vec<String>,
    collection_id: String,
) -> CmdResult<usize> {
    library_batch_move_inner(&state.db, &ids, &collection_id).map_err(message)
}

fn library_batch_move_inner(
    db: &Database,
    ids: &[String],
    collection_id: &str,
) -> AppResult<usize> {
    library::batch_move(db, ids, collection_id)
}

#[cfg(test)]
mod tests;

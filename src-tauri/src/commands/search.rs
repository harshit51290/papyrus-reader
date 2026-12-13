//! Search commands.
//!
//! Indexing is separated from searching: the frontend extracts page text with
//! PDF.js (which has already parsed the document to render it) and pushes it
//! here, so the Rust core never needs a second PDF text parser.
//!
//! Every command is validate → delegate → map error. No SQL, no query parsing
//! and no ranking happens here; that all lives in the services so it can be
//! tested without a Tauri runtime.

use tauri::State;

use super::CmdResult;
use crate::database::models::{SavedSearch, SearchDefinition, SearchHistoryEntry};
use crate::database::Database;
use crate::errors::{message, AppResult};
use crate::services::saved_searches;
use crate::services::search::{
    self, CrossReference, DuplicatePhrase, IndexStatus, SearchHit, SearchOptions, SearchResponse,
    SearchScope,
};
use crate::AppState;

/// Replaces a document's indexed text.
///
/// `pages` is a list of `[page_number, text]` pairs. Pages absent from the list
/// have their previous rows removed, so this is a full replacement rather than
/// an append. Blank pages are ignored.
#[tauri::command]
pub fn index_document_text(
    state: State<'_, AppState>,
    document_id: String,
    pages: Vec<(i64, String)>,
) -> CmdResult<usize> {
    search::index_document(&state.db, &document_id, &pages).map_err(message)
}

/// Full-text search within one document.
///
/// The narrow, document-scoped command, kept for the reader surface that searches
/// inside the open book. It is the one command that reads
/// [`SearchOptions::page`] — it turns that page into a [`SearchScope::Page`] so
/// that scope stays the single place a search says how far it reaches. Callers
/// that want to switch scope at runtime should call [`search`].
#[tauri::command]
pub fn search_document(
    state: State<'_, AppState>,
    document_id: String,
    query: String,
    options: Option<SearchOptions>,
) -> CmdResult<Vec<SearchHit>> {
    let options = options.unwrap_or_default();
    // The frontend sends `page` in the options; it becomes the scope, and the
    // scope is what decides. Round-tripping it here is what lets the existing
    // payload keep working while leaving one interpreter of scope.
    let scope = match options.page {
        Some(page_number) => SearchScope::Page {
            document_id: document_id.clone(),
            page_number,
        },
        None => SearchScope::Document {
            document_id: document_id.clone(),
        },
    };

    search::search(
        &state.db,
        &SearchDefinition {
            query,
            scope,
            target: search::SearchTarget::Text,
            options,
        },
    )
    .map(|response| {
        response
            .groups
            .into_iter()
            .flat_map(|group| group.hits)
            .filter_map(|hit| match hit {
                search::LibraryHit::Text(hit) => Some(hit),
                search::LibraryHit::Metadata { .. } => None,
            })
            .collect()
    })
    .map_err(message)
}

/// Runs a search at any scope (features 546, 547, 548, 561).
///
/// `definition` carries the query, the scope, the target and the options, so the
/// same payload runs a live search, a saved search and a history entry.
#[tauri::command]
pub fn search(
    state: State<'_, AppState>,
    definition: SearchDefinition,
) -> CmdResult<SearchResponse> {
    search::search(&state.db, &definition).map_err(message)
}

/// Number of pages currently indexed for a document.
#[tauri::command]
pub fn indexed_page_count(state: State<'_, AppState>, document_id: String) -> CmdResult<usize> {
    search::indexed_page_count(&state.db, &document_id).map_err(message)
}

// ── Saved searches (feature 555) ────────────────────────────────────────

/// Names a search so the reader can recall it. Fails if the name is taken.
#[tauri::command]
pub fn save_search(
    state: State<'_, AppState>,
    name: String,
    definition: SearchDefinition,
) -> CmdResult<SavedSearch> {
    saved_searches::save(&state.db, &name, &definition).map_err(message)
}

/// Every saved search, oldest first.
#[tauri::command]
pub fn list_saved_searches(state: State<'_, AppState>) -> CmdResult<Vec<SavedSearch>> {
    saved_searches::list(&state.db).map_err(message)
}

/// Deletes a saved search. Returns whether one was actually removed.
#[tauri::command]
pub fn delete_saved_search(state: State<'_, AppState>, id: String) -> CmdResult<bool> {
    saved_searches::delete(&state.db, &id).map_err(message)
}

// ── Search history (feature 556) ────────────────────────────────────────

/// Records a query the reader just ran.
///
/// Recording is a separate command rather than a side effect of [`search`] on
/// purpose: a search that silently rewrote the history would make re-running it
/// an observable mutation, and a reader paging back through results would fill
/// their own history with queries they never meant to keep.
#[tauri::command]
pub fn record_search_history(
    state: State<'_, AppState>,
    definition: SearchDefinition,
) -> CmdResult<SearchHistoryEntry> {
    saved_searches::record_history(&state.db, &definition).map_err(message)
}

/// Recent queries, most recent first.
#[tauri::command]
pub fn list_search_history(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> CmdResult<Vec<SearchHistoryEntry>> {
    saved_searches::history(&state.db, limit).map_err(message)
}

/// Empties the search history. Returns how many rows were removed.
#[tauri::command]
pub fn clear_search_history(state: State<'_, AppState>) -> CmdResult<usize> {
    saved_searches::clear_history(&state.db).map_err(message)
}

// ── The search surface (features 546–568, 596) ───────────────────────────

/// Runs a search at any scope.
///
/// `scope` says how far the search reaches, `options` says how the query is
/// matched, and `query` is what the reader typed. They are three arguments
/// because they are three decisions: a reader who searches the whole library
/// for `cat` and one who searches the page they are on for `cat` asked
/// different questions.
#[tauri::command]
pub fn search_run(
    state: State<'_, AppState>,
    scope: SearchScope,
    options: Option<SearchOptions>,
    query: String,
) -> CmdResult<SearchResponse> {
    search_run_inner(&state.db, scope, options.unwrap_or_default(), query).map_err(message)
}

fn search_run_inner(
    db: &Database,
    scope: SearchScope,
    options: SearchOptions,
    query: String,
) -> AppResult<SearchResponse> {
    search::search_with_options(db, &scope, &options, &query)
}

/// Searches the reader's annotations (feature 549).
///
/// `document_id` narrows the search to one document; without it the whole
/// library's annotations are searched.
#[tauri::command]
pub fn search_annotations_scope(
    state: State<'_, AppState>,
    query: String,
    options: Option<SearchOptions>,
    document_id: Option<String>,
) -> CmdResult<Vec<SearchHit>> {
    search_annotations_inner(&state.db, query, options.unwrap_or_default(), document_id)
        .map_err(message)
}

fn search_annotations_inner(
    db: &Database,
    query: String,
    options: SearchOptions,
    document_id: Option<String>,
) -> AppResult<Vec<SearchHit>> {
    search::search_annotations_in(db, document_id.as_deref(), &query, &options)
}

/// Searches the words the reader has looked up in the dictionary (feature 550).
#[tauri::command]
pub fn search_dictionary_history(
    state: State<'_, AppState>,
    query: String,
    options: Option<SearchOptions>,
) -> CmdResult<Vec<SearchHit>> {
    search_dictionary_history_inner(&state.db, query, options.unwrap_or_default()).map_err(message)
}

fn search_dictionary_history_inner(
    db: &Database,
    query: String,
    options: SearchOptions,
) -> AppResult<Vec<SearchHit>> {
    search::search_dictionary_history(db, &query, &options)
}

/// What the search index holds: documents, pages, and what is still pending
/// (feature 565).
#[tauri::command]
pub fn search_index_status(state: State<'_, AppState>) -> CmdResult<IndexStatus> {
    search_index_status_inner(&state.db).map_err(message)
}

fn search_index_status_inner(db: &Database) -> AppResult<IndexStatus> {
    search::index_status(db)
}

/// Rebuilds the search index from the text already in the database (feature 568).
#[tauri::command]
pub fn search_rebuild_index(state: State<'_, AppState>) -> CmdResult<IndexStatus> {
    search_rebuild_index_inner(&state.db).map_err(message)
}

fn search_rebuild_index_inner(db: &Database) -> AppResult<IndexStatus> {
    search::rebuild_index(db)
}

/// Excludes a path from indexing (feature 569).
#[tauri::command]
pub fn search_exclude_path(state: State<'_, AppState>, path: String) -> CmdResult<()> {
    search_exclude_path_inner(&state.db, path).map_err(message)
}

fn search_exclude_path_inner(db: &Database, path: String) -> AppResult<()> {
    search::exclude_from_index(db, &path)
}

/// The paths excluded from indexing (feature 569).
#[tauri::command]
pub fn search_list_excluded(state: State<'_, AppState>) -> CmdResult<Vec<String>> {
    search_list_excluded_inner(&state.db).map_err(message)
}

fn search_list_excluded_inner(db: &Database) -> AppResult<Vec<String>> {
    search::list_excluded(db)
}

/// Finds the documents a phrase appears in more than once (feature 587).
#[tauri::command]
pub fn search_duplicated_phrases(
    state: State<'_, AppState>,
    phrase: String,
    limit: Option<i64>,
) -> CmdResult<Vec<DuplicatePhrase>> {
    search_duplicated_phrases_inner(&state.db, phrase, limit).map_err(message)
}

fn search_duplicated_phrases_inner(
    db: &Database,
    phrase: String,
    limit: Option<i64>,
) -> AppResult<Vec<DuplicatePhrase>> {
    search::find_duplicated_phrases(db, &phrase, limit)
}

/// Finds the documents that quote this one (feature 588).
#[tauri::command]
pub fn search_cross_references(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<Vec<CrossReference>> {
    search_cross_references_inner(&state.db, document_id).map_err(message)
}

fn search_cross_references_inner(
    db: &Database,
    document_id: String,
) -> AppResult<Vec<CrossReference>> {
    search::cross_references(db, &document_id)
}

/// Renders a search's results as CSV (feature 596).
#[tauri::command]
pub fn search_export_csv(
    state: State<'_, AppState>,
    scope: SearchScope,
    options: Option<SearchOptions>,
    query: String,
) -> CmdResult<String> {
    search_export_csv_inner(&state.db, scope, options.unwrap_or_default(), query).map_err(message)
}

fn search_export_csv_inner(
    db: &Database,
    scope: SearchScope,
    options: SearchOptions,
    query: String,
) -> AppResult<String> {
    search::export_results_csv(db, &scope, &options, &query)
}

#[cfg(test)]
mod tests;

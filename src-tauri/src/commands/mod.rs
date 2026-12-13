//! Tauri command surface.
//!
//! Every function here is a thin shell: validate, delegate to a service, map
//! the error. Keeping them boring is what lets the whole backend be tested
//! without a Tauri runtime.

pub mod analysis;
pub mod annotations;
pub mod bookmarks;
pub mod dictionary;
pub mod documents;
pub mod export;
pub mod insight;
pub mod interop;
pub mod library;
pub mod model_store;
pub mod notes;
pub mod organise;
pub mod properties;
pub mod recent;
pub mod search;
pub mod session;
pub mod study;
pub mod studytools;
pub mod system;
pub mod tts;

use tauri::State;

use crate::database::models::{CreateDocumentParams, ListDocumentsParams};
use crate::errors::message;
use crate::services::library as library_service;
use crate::AppState;

/// Result type for every command body: a bare `String` is what the IPC bridge
/// carries, so `AppError` must be narrowed with [`message`] at the boundary.
pub type CmdResult<T> = Result<T, String>;

// ── Library ────────────────────────────────────────────────────────────

#[tauri::command]
pub fn list_documents(
    state: State<'_, AppState>,
    params: Option<ListDocumentsParams>,
) -> CmdResult<Vec<crate::database::models::Document>> {
    library_service::list(&state.db, params.unwrap_or_default()).map_err(message)
}

#[tauri::command]
pub fn get_document(
    state: State<'_, AppState>,
    id: String,
) -> CmdResult<crate::database::models::Document> {
    library_service::get(&state.db, &id).map_err(message)
}

#[tauri::command]
pub fn create_document(
    state: State<'_, AppState>,
    params: CreateDocumentParams,
) -> CmdResult<crate::database::models::Document> {
    library_service::create(&state.db, params).map_err(message)
}

#[tauri::command]
pub fn update_document(
    state: State<'_, AppState>,
    id: String,
    params: std::collections::HashMap<String, serde_json::Value>,
) -> CmdResult<crate::database::models::Document> {
    library_service::update(&state.db, &id, params).map_err(message)
}

#[tauri::command]
pub fn delete_document(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    library_service::delete(&state.db, &id).map_err(message)
}

#[tauri::command]
pub fn library_stats(
    state: State<'_, AppState>,
) -> CmdResult<crate::database::models::LibraryStats> {
    library_service::stats(&state.db).map_err(message)
}

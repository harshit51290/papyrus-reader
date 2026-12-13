//! Annotation commands — highlights, ink, shapes, notes and stamps
//! (features 451–474, 477–479, 488–494).
//!
//! Thin shells over [`crate::services::annotations`], exactly as the document
//! commands are over `library`. Anything with a rule in it belongs in the
//! service, so that it can be tested without a Tauri runtime.
//!
//! Every command is `validate → delegate → map error`, and every one of them
//! delegates to a private `*_inner` function that takes the database rather
//! than the Tauri state: that is what makes the command surface testable at
//! all, because `State<'_, AppState>` cannot be built outside a running app.

use tauri::State;

use crate::database::models::{
    Annotation, AnnotationFilter, AnnotationSort, CreateAnnotationParams, UpdateAnnotationParams,
};
use crate::database::Database;
use crate::errors::{message, AppResult};
use crate::services::annotations::{self, BurnReport, ImportReport, Layer, Signature};
use crate::AppState;

/// Lists a document's annotations.
///
/// `sort` is passed separately from `filter` so the IPC payload stays two small
/// optional arguments rather than one struct the caller has to fill in.
#[tauri::command]
pub fn list_annotations(
    state: State<'_, AppState>,
    document_id: String,
    filter: Option<AnnotationFilter>,
    sort: Option<AnnotationSort>,
) -> Result<Vec<Annotation>, String> {
    annotations::list(
        &state.db,
        &document_id,
        &filter.unwrap_or_default(),
        sort.unwrap_or_default(),
    )
    .map_err(message)
}

/// Annotations on one page, in reading order (feature 484).
#[tauri::command]
pub fn annotations_on_page(
    state: State<'_, AppState>,
    document_id: String,
    page: i64,
) -> Result<Vec<Annotation>, String> {
    annotations::for_page(&state.db, &document_id, page).map_err(message)
}

/// Live annotation counts keyed by page, for the thumbnail rail (feature 149).
#[tauri::command]
pub fn annotation_page_counts(
    state: State<'_, AppState>,
    document_id: String,
) -> Result<std::collections::BTreeMap<i64, i64>, String> {
    annotations::counts_by_page(&state.db, &document_id).map_err(message)
}

/// Creates a mark (feature 451).
#[tauri::command]
pub fn create_annotation(
    state: State<'_, AppState>,
    params: CreateAnnotationParams,
) -> Result<Annotation, String> {
    annotations::create(&state.db, params).map_err(message)
}

/// Applies a partial update (features 485, 498, 499).
#[tauri::command]
pub fn update_annotation(
    state: State<'_, AppState>,
    id: String,
    params: UpdateAnnotationParams,
) -> Result<Annotation, String> {
    annotations::update(&state.db, &id, params).map_err(message)
}

/// Recolours several annotations at once (feature 487).
#[tauri::command]
pub fn set_annotation_color(
    state: State<'_, AppState>,
    ids: Vec<String>,
    color: String,
) -> Result<usize, String> {
    annotations::set_color(&state.db, &ids, &color).map_err(message)
}

/// Moves an annotation to the trash (feature 486, recoverable via 497).
#[tauri::command]
pub fn trash_annotation(state: State<'_, AppState>, id: String) -> Result<Annotation, String> {
    annotations::trash(&state.db, &id).map_err(message)
}

/// Restores a trashed annotation (feature 497).
#[tauri::command]
pub fn restore_annotation(state: State<'_, AppState>, id: String) -> Result<Annotation, String> {
    annotations::restore(&state.db, &id).map_err(message)
}

/// Deletes an annotation for good.
#[tauri::command]
pub fn delete_annotation(state: State<'_, AppState>, id: String) -> Result<(), String> {
    annotations::purge(&state.db, &id).map_err(message)
}

/// Full-text search over a document's annotations (feature 501).
#[tauri::command]
pub fn search_annotations(
    state: State<'_, AppState>,
    document_id: String,
    query: String,
    limit: Option<i64>,
) -> Result<Vec<Annotation>, String> {
    annotations::search(&state.db, &document_id, &query, limit).map_err(message)
}

/// Renders a document's annotations as Markdown (feature 502).
#[tauri::command]
pub fn export_annotations_markdown(
    state: State<'_, AppState>,
    document_id: String,
    title: String,
) -> Result<String, String> {
    annotations::to_markdown(&state.db, &document_id, &title).map_err(message)
}

// ── Layers (features 477–479) ──────────────────────────────────────────

/// Files a mark in a layer (feature 478).
#[tauri::command]
pub fn annotation_set_layer(
    state: State<'_, AppState>,
    annotation_id: String,
    layer: String,
) -> Result<(), String> {
    annotation_set_layer_inner(&state.db, &annotation_id, &layer).map_err(message)
}

fn annotation_set_layer_inner(db: &Database, annotation_id: &str, layer: &str) -> AppResult<()> {
    annotations::set_layer(db, annotation_id, layer)
}

/// The document's layers and how many marks each holds (feature 479).
#[tauri::command]
pub fn annotation_layers(
    state: State<'_, AppState>,
    document_id: String,
) -> Result<Vec<Layer>, String> {
    annotation_layers_inner(&state.db, &document_id).map_err(message)
}

fn annotation_layers_inner(db: &Database, document_id: &str) -> AppResult<Vec<Layer>> {
    annotations::layers(db, document_id)
}

/// The document's marks, optionally only those in one layer (feature 478).
#[tauri::command]
pub fn annotation_list_by_layer(
    state: State<'_, AppState>,
    document_id: String,
    layer: Option<String>,
) -> Result<Vec<Annotation>, String> {
    annotation_list_by_layer_inner(&state.db, &document_id, layer.as_deref()).map_err(message)
}

fn annotation_list_by_layer_inner(
    db: &Database,
    document_id: &str,
    layer: Option<&str>,
) -> AppResult<Vec<Annotation>> {
    annotations::list_by_layer(db, document_id, layer)
}

// ── Copying a mark (features 488–489) ──────────────────────────────────

/// Copies a mark to another page of the same document (feature 488).
#[tauri::command]
pub fn annotation_copy_to_page(
    state: State<'_, AppState>,
    annotation_id: String,
    page: i64,
) -> Result<Annotation, String> {
    annotation_copy_to_page_inner(&state.db, &annotation_id, page).map_err(message)
}

fn annotation_copy_to_page_inner(
    db: &Database,
    annotation_id: &str,
    page: i64,
) -> AppResult<Annotation> {
    annotations::copy_to_page(db, annotation_id, page)
}

/// Copies a mark to another document (feature 489).
#[tauri::command]
pub fn annotation_copy_to_document(
    state: State<'_, AppState>,
    annotation_id: String,
    target_document_id: String,
) -> Result<Annotation, String> {
    annotation_copy_to_document_inner(&state.db, &annotation_id, &target_document_id)
        .map_err(message)
}

fn annotation_copy_to_document_inner(
    db: &Database,
    annotation_id: &str,
    target_document_id: &str,
) -> AppResult<Annotation> {
    annotations::copy_to_document(db, annotation_id, target_document_id)
}

// ── XFDF and the flattened copies (features 491–494) ───────────────────

/// The document's marks as an XFDF file (feature 491).
#[tauri::command]
pub fn annotation_export_xfdf(
    state: State<'_, AppState>,
    document_id: String,
) -> Result<String, String> {
    annotation_export_xfdf_inner(&state.db, &document_id).map_err(message)
}

fn annotation_export_xfdf_inner(db: &Database, document_id: &str) -> AppResult<String> {
    annotations::export_xfdf(db, document_id)
}

/// Reads an XFDF file into the document (feature 492).
#[tauri::command]
pub fn annotation_import_xfdf(
    state: State<'_, AppState>,
    document_id: String,
    xfdf: String,
) -> Result<ImportReport, String> {
    annotation_import_xfdf_inner(&state.db, &document_id, &xfdf).map_err(message)
}

fn annotation_import_xfdf_inner(
    db: &Database,
    document_id: &str,
    xfdf: &str,
) -> AppResult<ImportReport> {
    annotations::import_xfdf(db, document_id, xfdf)
}

/// Flattens the marks into a copy of the document (feature 493).
#[tauri::command]
pub fn annotation_burn_in(
    state: State<'_, AppState>,
    document_id: String,
    output: String,
) -> Result<BurnReport, String> {
    annotation_burn_in_inner(&state.db, &document_id, &output).map_err(message)
}

fn annotation_burn_in_inner(
    db: &Database,
    document_id: &str,
    output: &str,
) -> AppResult<BurnReport> {
    annotations::burn_in(db, document_id, std::path::Path::new(output))
}

/// Writes a copy of the document without the marks (feature 494).
#[tauri::command]
pub fn annotation_export_clean(
    state: State<'_, AppState>,
    document_id: String,
    output: String,
) -> Result<(), String> {
    annotation_export_clean_inner(&state.db, &document_id, &output).map_err(message)
}

fn annotation_export_clean_inner(db: &Database, document_id: &str, output: &str) -> AppResult<()> {
    annotations::export_clean(db, document_id, std::path::Path::new(output))
}

// ── Saved signatures (feature 473) ─────────────────────────────────────

/// The reader's saved signatures.
#[tauri::command]
pub fn annotation_signatures(state: State<'_, AppState>) -> Result<Vec<Signature>, String> {
    annotation_signatures_inner(&state.db).map_err(message)
}

fn annotation_signatures_inner(db: &Database) -> AppResult<Vec<Signature>> {
    annotations::signatures(db)
}

/// Saves a signature the reader drew.
#[tauri::command]
pub fn annotation_save_signature(
    state: State<'_, AppState>,
    name: String,
    png_base64: String,
) -> Result<Signature, String> {
    annotation_save_signature_inner(&state.db, &name, &png_base64).map_err(message)
}

fn annotation_save_signature_inner(
    db: &Database,
    name: &str,
    png_base64: &str,
) -> AppResult<Signature> {
    annotations::save_signature(db, name, png_base64)
}

/// Forgets a saved signature.
#[tauri::command]
pub fn annotation_delete_signature(state: State<'_, AppState>, id: String) -> Result<(), String> {
    annotation_delete_signature_inner(&state.db, &id).map_err(message)
}

fn annotation_delete_signature_inner(db: &Database, id: &str) -> AppResult<()> {
    annotations::delete_signature(db, id)
}

#[cfg(test)]
mod tests;

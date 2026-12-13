//! Command surface for a document's properties, permissions and links
//! (features 89, 90, 109–114).
//!
//! Thin shells over [`crate::services::properties`] and
//! [`crate::services::links`]: validate, delegate, map the error. Every
//! command body is a two-line shell over a private function that takes
//! [`crate::database::Database`] and can therefore be unit-tested without a
//! Tauri runtime. See [`crate::commands::properties::tests`].
//!
//! Nothing here interpolates a caller string into anything executable. The
//! metadata fields that reach SQL are a closed enum matched to a `match` arm
//! in the service; the URI that reaches the scheme check is a string to be
//! examined, never a command.

use tauri::State;

use crate::commands::CmdResult;
use crate::database::models::Document;
use crate::database::Database;
use crate::errors::{message, AppResult};
use crate::services::links::{self, PageLink, ResolvedLink};
use crate::services::properties::{self, DocumentProperties, Permissions, UpdateMetadataParams};
use crate::AppState;

// ── Properties ─────────────────────────────────────────────────────────

/// Reads a document's properties: its metadata, the PDF version, the file
/// size, the page count, the first page's dimensions and whether it is
/// restricted (features 109–114).
#[tauri::command]
pub fn document_properties(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<DocumentProperties> {
    document_properties_inner(&state.db, &document_id).map_err(message)
}

/// The body of [`document_properties`], without a Tauri runtime.
fn document_properties_inner(db: &Database, document_id: &str) -> AppResult<DocumentProperties> {
    properties::properties(db, document_id)
}

/// Renames the document in the library (feature 110).
///
/// The PDF on disk is not rewritten: writing metadata into a PDF means
/// rewriting the file, which is a different feature.
#[tauri::command]
pub fn document_update_metadata(
    state: State<'_, AppState>,
    document_id: String,
    metadata: UpdateMetadataParams,
) -> CmdResult<Document> {
    document_update_metadata_inner(&state.db, &document_id, &metadata).map_err(message)
}

/// The body of [`document_update_metadata`], without a Tauri runtime.
fn document_update_metadata_inner(
    db: &Database,
    document_id: &str,
    metadata: &UpdateMetadataParams,
) -> AppResult<Document> {
    properties::update_metadata(db, document_id, metadata)
}

/// Reads what the file says a reader may do with it (feature 114).
#[tauri::command]
pub fn document_permissions(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<Permissions> {
    document_permissions_inner(&state.db, &document_id).map_err(message)
}

/// The body of [`document_permissions`], without a Tauri runtime.
fn document_permissions_inner(db: &Database, document_id: &str) -> AppResult<Permissions> {
    properties::permissions(db, document_id)
}

// ── Links ──────────────────────────────────────────────────────────────

/// The link annotations on one page (feature 89).
#[tauri::command]
pub fn document_links(
    state: State<'_, AppState>,
    document_id: String,
    page: i64,
) -> CmdResult<Vec<PageLink>> {
    document_links_inner(&state.db, &document_id, page).map_err(message)
}

/// The body of [`document_links`], without a Tauri runtime.
fn document_links_inner(db: &Database, document_id: &str, page: i64) -> AppResult<Vec<PageLink>> {
    links::links(db, document_id, page)
}

/// Resolves one internal link to the page it points at (feature 89).
#[tauri::command]
pub fn document_resolve_link(
    state: State<'_, AppState>,
    document_id: String,
    page: i64,
    annotation_id: String,
) -> CmdResult<ResolvedLink> {
    document_resolve_link_inner(&state.db, &document_id, page, &annotation_id).map_err(message)
}

/// The body of [`document_resolve_link`], without a Tauri runtime.
fn document_resolve_link_inner(
    db: &Database,
    document_id: &str,
    page: i64,
    annotation_id: &str,
) -> AppResult<ResolvedLink> {
    links::resolve_internal(db, document_id, page, annotation_id)
}

/// Checks that a URI from a PDF may be opened (feature 90).
///
/// The security gate. It refuses `javascript:`, `data:`, `file:`,
/// `vbscript:` and every other scheme that is not `http`, `https` or
/// `mailto`, and the error names the scheme it refused so the reader can be
/// told why the link was not followed.
#[tauri::command]
pub fn document_check_external_uri(uri: String) -> CmdResult<()> {
    document_check_external_uri_inner(&uri).map_err(message)
}

/// The body of [`document_check_external_uri`], without a Tauri runtime.
fn document_check_external_uri_inner(uri: &str) -> AppResult<()> {
    links::check_external_uri(uri)
}

#[cfg(test)]
mod tests;

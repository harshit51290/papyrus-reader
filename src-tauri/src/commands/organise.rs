//! The organiser commands (features 210, 221, 222, 228-232, 234-238, 242-244,
//! 246-250).
//!
//! Thin shells over [`crate::services::organise`], in the shape every command
//! in this app has: validate, delegate, map the error. Each body is two lines
//! and calls a private `*_inner` that takes plain arguments, so the whole
//! command surface can be exercised without a Tauri runtime.
//!
//! # The path rule
//!
//! A path that arrives over IPC is checked before it is read or written. It
//! must be absolute, it must not carry a `..`, and it must be inside one of
//! the directories the app may touch: the app's own data directory, or the
//! reader's home directory. A path that escapes is refused **by name**, so
//! the reader is told which path was the problem.

use std::path::{Path, PathBuf};

use tauri::State;

use crate::commands::CmdResult;
use crate::database::Database;
use crate::errors::{message, AppError, AppResult};
use crate::services::organise::{
    self, ArchiveEntry, BackupReport, CacheStatus, ChecksumResult, ExportFormat, FilenameFields,
    ImportJob, IntegrityReport, OrganiseRule, RestoreReport, RuleEffect, SeriesEntry,
};
use crate::services::system;
use crate::AppState;

// ── The rules ────────────────────────────────────────────────────────────

/// The rules the reader has written.
#[tauri::command]
pub fn organise_rules(state: State<'_, AppState>) -> CmdResult<Vec<OrganiseRule>> {
    rules_inner(&state.db).map_err(message)
}

fn rules_inner(db: &Database) -> AppResult<Vec<OrganiseRule>> {
    organise::rules(db)
}

/// Replaces the rules with these.
#[tauri::command]
pub fn organise_set_rules(
    state: State<'_, AppState>,
    rules: Vec<OrganiseRule>,
) -> CmdResult<Vec<OrganiseRule>> {
    set_rules_inner(&state.db, &rules).map_err(message)
}

fn set_rules_inner(db: &Database, rules: &[OrganiseRule]) -> AppResult<Vec<OrganiseRule>> {
    organise::set_rules(db, rules)
}

/// What the rules would do, if they were applied.
///
/// Nothing is moved: this is the proposal the reader sees before they decide.
#[tauri::command]
pub fn organise_apply_rules(
    state: State<'_, AppState>,
    rules: Vec<OrganiseRule>,
) -> CmdResult<Vec<RuleEffect>> {
    apply_rules_inner(&state.db, &rules).map_err(message)
}

fn apply_rules_inner(db: &Database, rules: &[OrganiseRule]) -> AppResult<Vec<RuleEffect>> {
    organise::apply_rules(db, rules)
}

/// Applies the proposals, and reports how many documents moved.
#[tauri::command]
pub fn organise_apply_effects(
    state: State<'_, AppState>,
    effects: Vec<RuleEffect>,
) -> CmdResult<usize> {
    apply_effects_inner(&state.db, &effects).map_err(message)
}

fn apply_effects_inner(db: &Database, effects: &[RuleEffect]) -> AppResult<usize> {
    organise::apply_effects(db, effects)
}

// ── The filename template ────────────────────────────────────────────────

/// The filename templates the reader has written.
#[tauri::command]
pub fn organise_templates(
    state: State<'_, AppState>,
) -> CmdResult<Vec<organise::FilenameTemplate>> {
    templates_inner(&state.db).map_err(message)
}

fn templates_inner(db: &Database) -> AppResult<Vec<organise::FilenameTemplate>> {
    organise::templates(db)
}

/// Replaces the filename templates with these.
#[tauri::command]
pub fn organise_set_templates(
    state: State<'_, AppState>,
    templates: Vec<organise::FilenameTemplate>,
) -> CmdResult<Vec<organise::FilenameTemplate>> {
    set_templates_inner(&state.db, &templates).map_err(message)
}

fn set_templates_inner(
    db: &Database,
    templates: &[organise::FilenameTemplate],
) -> AppResult<Vec<organise::FilenameTemplate>> {
    organise::set_templates(db, templates)
}

/// Renders a filename template.
#[tauri::command]
pub fn organise_render_filename(pattern: String, fields: FilenameFields) -> CmdResult<String> {
    render_filename_inner(&pattern, &fields).map_err(message)
}

fn render_filename_inner(pattern: &str, fields: &FilenameFields) -> AppResult<String> {
    organise::render_filename(pattern, fields)
}

// ── The series ───────────────────────────────────────────────────────────

/// The books of a series, in the order they should be read.
#[tauri::command]
pub fn organise_series_order(
    state: State<'_, AppState>,
    series_name: String,
) -> CmdResult<Vec<SeriesEntry>> {
    series_order_inner(&state.db, &series_name).map_err(message)
}

fn series_order_inner(db: &Database, series_name: &str) -> AppResult<Vec<SeriesEntry>> {
    organise::series_order(db, series_name)
}

// ── The cache ────────────────────────────────────────────────────────────

/// What the app is caching.
#[tauri::command]
pub fn organise_cache_status(state: State<'_, AppState>) -> CmdResult<CacheStatus> {
    cache_status_inner(&state.db, &system::resolve_data_dir()).map_err(message)
}

fn cache_status_inner(db: &Database, data_dir: &Path) -> AppResult<CacheStatus> {
    organise::cache_status(db, data_dir)
}

/// Empties the cache, and reports how many bytes it gave back.
#[tauri::command]
pub fn organise_clear_cache(state: State<'_, AppState>) -> CmdResult<u64> {
    clear_cache_inner(&state.db, &system::resolve_data_dir()).map_err(message)
}

fn clear_cache_inner(db: &Database, data_dir: &Path) -> AppResult<u64> {
    organise::clear_cache(db, data_dir)
}

// ── The integrity check ──────────────────────────────────────────────────

/// Checks the database with SQLite's own checks.
#[tauri::command]
pub fn organise_integrity_check(state: State<'_, AppState>) -> CmdResult<IntegrityReport> {
    integrity_check_inner(&state.db).map_err(message)
}

fn integrity_check_inner(db: &Database) -> AppResult<IntegrityReport> {
    organise::integrity_check(db)
}

// ── The export ───────────────────────────────────────────────────────────

/// The library, as JSON or as CSV.
#[tauri::command]
pub fn organise_export_database(state: State<'_, AppState>, format: String) -> CmdResult<String> {
    export_database_inner(&state.db, &format).map_err(message)
}

fn export_database_inner(db: &Database, format: &str) -> AppResult<String> {
    organise::export_database(db, ExportFormat::parse(format)?)
}

// ── The backup archive ───────────────────────────────────────────────────

/// Packs the library into one file.
#[tauri::command]
pub fn organise_backup_archive(
    state: State<'_, AppState>,
    output: String,
) -> CmdResult<BackupReport> {
    let data_dir = system::resolve_data_dir();
    backup_archive_inner(
        &state.db,
        &data_dir,
        &output,
        &organise::allowed_roots(&data_dir),
    )
    .map_err(message)
}

fn backup_archive_inner(
    db: &Database,
    data_dir: &Path,
    output: &str,
    roots: &[PathBuf],
) -> AppResult<BackupReport> {
    let path = PathBuf::from(output);
    organise::ensure_in_allowed_roots(&path, roots)?;
    organise::backup_archive(db, data_dir, &path)
}

/// Puts a library back from an archive.
///
/// With `confirmed` false nothing happens at all, and the report says so.
#[tauri::command]
pub fn organise_restore_archive(
    state: State<'_, AppState>,
    archive: String,
    confirmed: bool,
) -> CmdResult<RestoreReport> {
    let data_dir = system::resolve_data_dir();
    restore_archive_inner(
        &state.db,
        &PathBuf::from(archive),
        confirmed,
        &organise::allowed_roots(&data_dir),
    )
    .map_err(message)
}

fn restore_archive_inner(
    db: &Database,
    archive: &Path,
    confirmed: bool,
    roots: &[PathBuf],
) -> AppResult<RestoreReport> {
    // The archive is not even opened when the restore was not confirmed: the
    // check comes first, so "no" means *nothing happened*.
    if !confirmed {
        return organise::restore_archive(archive, db, false);
    }
    organise::ensure_in_allowed_roots(archive, roots)?;
    organise::restore_archive(archive, db, true)
}

// ── The archives ─────────────────────────────────────────────────────────

/// The files inside an archive, read without expanding it.
#[tauri::command]
pub fn organise_browse_archive(path: String) -> CmdResult<Vec<ArchiveEntry>> {
    let data_dir = system::resolve_data_dir();
    browse_archive_inner(&PathBuf::from(path), &organise::allowed_roots(&data_dir)).map_err(message)
}

fn browse_archive_inner(path: &Path, roots: &[PathBuf]) -> AppResult<Vec<ArchiveEntry>> {
    organise::ensure_in_allowed_roots(path, roots)?;
    organise::browse_archive(path)
}

/// Expands an archive into a folder.
#[tauri::command]
pub fn organise_extract_archive(path: String, target: String) -> CmdResult<usize> {
    let data_dir = system::resolve_data_dir();
    let roots = organise::allowed_roots(&data_dir);
    extract_archive_inner(&PathBuf::from(path), &PathBuf::from(target), &roots).map_err(message)
}

fn extract_archive_inner(path: &Path, target: &Path, roots: &[PathBuf]) -> AppResult<usize> {
    organise::ensure_in_allowed_roots(path, roots)?;
    organise::ensure_in_allowed_roots(target, roots)?;
    organise::extract_archive(path, target)
}

// ── The links and the notes ──────────────────────────────────────────────

/// Links two documents as related.
#[tauri::command]
pub fn organise_link_documents(state: State<'_, AppState>, a: String, b: String) -> CmdResult<()> {
    link_documents_inner(&state.db, &a, &b).map_err(message)
}

fn link_documents_inner(db: &Database, a: &str, b: &str) -> AppResult<()> {
    organise::link_documents(db, a, b)
}

/// The documents related to this one.
#[tauri::command]
pub fn organise_related_documents(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<Vec<String>> {
    related_documents_inner(&state.db, &document_id).map_err(message)
}

fn related_documents_inner(db: &Database, document_id: &str) -> AppResult<Vec<String>> {
    organise::related_documents(db, document_id)
}

/// Reads or writes a document's own note.
///
/// With no note the note is read; with a note the note is stored and the value
/// now in force is handed back.
#[tauri::command]
pub fn organise_document_note(
    state: State<'_, AppState>,
    document_id: String,
    note: Option<String>,
) -> CmdResult<String> {
    document_note_inner(&state.db, &document_id, note.as_deref()).map_err(message)
}

fn document_note_inner(db: &Database, document_id: &str, note: Option<&str>) -> AppResult<String> {
    organise::document_note(db, document_id, note)
}

// ── The checksum ─────────────────────────────────────────────────────────

/// The SHA-256 of a file, and whether the library already holds it.
#[tauri::command]
pub fn organise_checksum(state: State<'_, AppState>, path: String) -> CmdResult<ChecksumResult> {
    let data_dir = system::resolve_data_dir();
    checksum_inner(
        &state.db,
        &PathBuf::from(path),
        &organise::allowed_roots(&data_dir),
    )
    .map_err(message)
}

fn checksum_inner(db: &Database, path: &Path, roots: &[PathBuf]) -> AppResult<ChecksumResult> {
    organise::ensure_in_allowed_roots(path, roots)?;
    organise::checksum(db, path)
}

// ── The import queue ─────────────────────────────────────────────────────

/// Puts a file in the import queue.
#[tauri::command]
pub fn organise_enqueue_import(state: State<'_, AppState>, path: String) -> CmdResult<ImportJob> {
    let data_dir = system::resolve_data_dir();
    enqueue_import_inner(
        &state.db,
        &PathBuf::from(path),
        &organise::allowed_roots(&data_dir),
    )
    .map_err(message)
}

fn enqueue_import_inner(db: &Database, path: &Path, roots: &[PathBuf]) -> AppResult<ImportJob> {
    organise::ensure_in_allowed_roots(path, roots)?;
    organise::enqueue_import(db, path)
}

/// Runs a queued import as far as it will go.
#[tauri::command]
pub fn organise_import_progress(state: State<'_, AppState>, id: String) -> CmdResult<ImportJob> {
    import_progress_inner(&state.db, &id).map_err(message)
}

fn import_progress_inner(db: &Database, id: &str) -> AppResult<ImportJob> {
    organise::import_progress(db, id)
}

// ── Printing and sharing ─────────────────────────────────────────────────

/// Prints a document with the system's own print handler.
#[tauri::command]
pub fn organise_print_document(state: State<'_, AppState>, document_id: String) -> CmdResult<()> {
    print_document_inner(&state.db, &document_id).map_err(message)
}

fn print_document_inner(db: &Database, document_id: &str) -> AppResult<()> {
    organise::print_document(db, document_id)
}

/// Hands a document to the system, and hands the path back so the panel can
/// put it on the clipboard.
#[tauri::command]
pub fn organise_share_document(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<String> {
    share_document_inner(&state.db, &document_id).map_err(message)
}

fn share_document_inner(db: &Database, document_id: &str) -> AppResult<String> {
    organise::share_document(db, document_id)
}

/// The formats a database export can be written in.
///
/// Not a command: the frontend needs the closed set to build its picker, and
/// the two lists have to be the same list.
pub fn export_formats() -> Vec<&'static str> {
    vec![ExportFormat::Json.token(), ExportFormat::Csv.token()]
}

/// Refuses an argument that is not a path the app may touch.
///
/// Used by the tests, and by any command that takes a path it does not read
/// straight away.
pub fn refuse_unowned_path(path: &str) -> AppResult<()> {
    let data_dir = system::resolve_data_dir();
    organise::ensure_in_allowed_roots(Path::new(path), &organise::allowed_roots(&data_dir))
}

/// Turns an error into the string the IPC boundary carries.
pub fn map_error(error: AppError) -> String {
    message(error)
}

#[cfg(test)]
mod tests;

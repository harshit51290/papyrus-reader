//! The system commands — the command line, the URI scheme, the settings file,
//! the backups, the log, the performance report, portable mode and the factory
//! reset (features 976-978, 991, 993, 1004-1011, 1027, 1030).
//!
//! Thin shells over [`crate::services::system`] and [`crate::services::backup`],
//! in the shape every command in this app has: validate, delegate, map the
//! error. Each body is two lines and calls a private `*_inner` that takes
//! plain arguments, so the whole command surface can be exercised without a
//! Tauri runtime.
//!
//! # Two commands beyond the panel's list
//!
//! - `system_pending_open` hands over the document the command line named.
//!   The command line is read before the app exists, so the path has to wait
//!   somewhere, and the frontend is the only thing that can act on it.
//! - `system_resolve_uri` validates a `papyrus://` link against the reader's
//!   library. A link arrives from a browser, so the check has to happen where
//!   the library is, not in the browser.

use std::path::{Path, PathBuf};

use tauri::State;

use crate::commands::CmdResult;
use crate::database::Database;
use crate::errors::{message, AppError, AppResult};
use crate::services::backup::{self, Backup};
use crate::services::system::{
    self, LogEntry, LogLevel, MaintenanceReport, PapyrusUri, PerformanceSnapshot, PortableMode,
    ResetPreview, SettingsDiff,
};
use crate::AppState;

/// The most log entries one call may return.
///
/// A bound on what one IPC payload may allocate, not a policy: the log file
/// on a long-running app can be large, and the reader asked for the last
/// screenful.
const MAX_LOG_ENTRIES: usize = 5000;

/// How many log entries one call returns when the caller does not say.
const DEFAULT_LOG_ENTRIES: usize = 500;

// ── Settings ─────────────────────────────────────────────────────────────

/// Every setting, as a JSON file the reader can keep.
#[tauri::command]
pub fn system_export_settings(state: State<'_, AppState>) -> CmdResult<String> {
    export_settings_inner(&state.db).map_err(message)
}

fn export_settings_inner(db: &Database) -> AppResult<String> {
    system::export_settings(db)
}

/// Reads a settings file and reports what it would change.
///
/// With `apply` false nothing is written: the reader sees the diff and
/// decides. With `apply` true the changed settings are written and the
/// refused ones are not.
#[tauri::command]
pub fn system_import_settings(
    state: State<'_, AppState>,
    json: String,
    apply: bool,
) -> CmdResult<SettingsDiff> {
    import_settings_inner(&state.db, &json, apply).map_err(message)
}

fn import_settings_inner(db: &Database, json: &str, apply: bool) -> AppResult<SettingsDiff> {
    system::import_settings(db, json, apply)
}

// ── Diagnostics ──────────────────────────────────────────────────────────

/// What the app knows about its own size and speed.
#[tauri::command]
pub fn system_performance(state: State<'_, AppState>) -> CmdResult<PerformanceSnapshot> {
    performance_inner(&state.db, &system::resolve_data_dir()).map_err(message)
}

fn performance_inner(db: &Database, data_dir: &Path) -> AppResult<PerformanceSnapshot> {
    system::performance_snapshot(db, data_dir)
}

/// The app's log, filtered by level.
///
/// `level` is a floor: `error` returns the errors, and there is nothing
/// louder than an error.
#[tauri::command]
pub fn system_logs(level: Option<String>, limit: Option<usize>) -> CmdResult<Vec<LogEntry>> {
    logs_inner(&system::resolve_data_dir(), level.as_deref(), limit).map_err(message)
}

fn logs_inner(
    data_dir: &Path,
    level: Option<&str>,
    limit: Option<usize>,
) -> AppResult<Vec<LogEntry>> {
    let floor = match level {
        None => None,
        Some(text) => Some(
            LogLevel::parse(text)
                .ok_or_else(|| AppError::InvalidArgument(format!("{text:?} is not a log level")))?,
        ),
    };
    let limit = limit.unwrap_or(DEFAULT_LOG_ENTRIES).min(MAX_LOG_ENTRIES);
    system::log_entries(data_dir, floor, limit)
}

// ── The factory reset ────────────────────────────────────────────────────

/// What a factory reset would delete.
#[tauri::command]
pub fn system_reset_preview(state: State<'_, AppState>) -> CmdResult<ResetPreview> {
    reset_preview_inner(&state.db, &system::resolve_data_dir()).map_err(message)
}

fn reset_preview_inner(db: &Database, data_dir: &Path) -> AppResult<ResetPreview> {
    system::factory_reset_preview(db, data_dir)
}

/// Deletes everything the preview named.
///
/// The `confirmed` flag has to be true. When it is not, nothing is deleted.
#[tauri::command]
pub fn system_factory_reset(state: State<'_, AppState>, confirmed: bool) -> CmdResult<()> {
    factory_reset_inner(&state.db, &system::resolve_data_dir(), confirmed).map_err(message)
}

fn factory_reset_inner(db: &Database, data_dir: &Path, confirmed: bool) -> AppResult<()> {
    system::factory_reset(db, data_dir, confirmed)
}

// ── Portable mode ────────────────────────────────────────────────────────

/// Whether the app is running from a folder it travels with.
#[tauri::command]
pub fn system_portable_mode() -> CmdResult<PortableMode> {
    portable_mode_inner(&system::resolve_data_dir()).map_err(message)
}

fn portable_mode_inner(data_dir: &Path) -> AppResult<PortableMode> {
    system::portable_mode(data_dir)
}

/// Turns portable mode on or off.
#[tauri::command]
pub fn system_set_portable_mode(enabled: bool) -> CmdResult<PortableMode> {
    set_portable_mode_inner(&system::resolve_data_dir(), enabled).map_err(message)
}

fn set_portable_mode_inner(data_dir: &Path, enabled: bool) -> AppResult<PortableMode> {
    system::set_portable_mode(data_dir, enabled)
}

// ── Backups ──────────────────────────────────────────────────────────────

/// Takes a backup now, and prunes the old ones.
#[tauri::command]
pub fn system_backup_now(state: State<'_, AppState>) -> CmdResult<Backup> {
    backup_now_inner(&state.db, &system::resolve_data_dir()).map_err(message)
}

fn backup_now_inner(db: &Database, data_dir: &Path) -> AppResult<Backup> {
    backup::backup(db, data_dir, system::BACKUP_KEEP)
}

/// Every backup on disk, newest first.
#[tauri::command]
pub fn system_list_backups() -> CmdResult<Vec<Backup>> {
    list_backups_inner(&system::resolve_data_dir()).map_err(message)
}

fn list_backups_inner(data_dir: &Path) -> AppResult<Vec<Backup>> {
    backup::list_backups(data_dir)
}

/// Restores a backup over the live database.
///
/// A backup whose schema version is not the app's is refused, and the error
/// names both versions.
#[tauri::command]
pub fn system_restore_backup(state: State<'_, AppState>, path: String) -> CmdResult<()> {
    restore_backup_inner(&state.db, &system::resolve_data_dir(), &PathBuf::from(path))
        .map_err(message)
}

fn restore_backup_inner(db: &Database, data_dir: &Path, path: &Path) -> AppResult<()> {
    backup::restore_backup(db, data_dir, path)
}

// ── The command line and the URI scheme ──────────────────────────────────

/// The document the command line asked for, and forgets it.
///
/// One-shot, so a document is opened once rather than every time the panel
/// is opened.
#[tauri::command]
pub fn system_pending_open() -> CmdResult<Option<String>> {
    Ok(system::take_pending_open().map(|path| path.display().to_string()))
}

/// Runs the database's own maintenance and reports what it reclaimed.
///
/// Feature 1006. The reader sees how many bytes came back and how long it
/// took, so the button is not a black box.
#[tauri::command]
pub fn system_maintenance(state: State<'_, AppState>) -> CmdResult<MaintenanceReport> {
    maintenance_inner(&state.db, &system::resolve_data_dir()).map_err(message)
}

fn maintenance_inner(db: &Database, data_dir: &Path) -> AppResult<MaintenanceReport> {
    system::maintenance(db, data_dir)
}

/// Builds the crash report the reader is about to look at.
///
/// Feature 1011. Nothing is sent: this returns text for the reader to read,
/// edit and copy.
#[tauri::command]
pub fn system_crash_report(
    state: State<'_, AppState>,
    log_lines: Option<usize>,
) -> CmdResult<String> {
    crash_report_inner(&state.db, &system::resolve_data_dir(), log_lines).map_err(message)
}

fn crash_report_inner(
    db: &Database,
    data_dir: &Path,
    log_lines: Option<usize>,
) -> AppResult<String> {
    let lines = log_lines.unwrap_or(200).min(MAX_LOG_ENTRIES);
    Ok(system::crash_report_preview(db, data_dir, lines)?.to_text())
}

/// Whether the reader has opted out of the app's experiments.
///
/// Feature 1027.
#[tauri::command]
pub fn system_ab_opt_out(state: State<'_, AppState>) -> CmdResult<bool> {
    system::ab_test_opt_out(&state.db).map_err(message)
}

/// Sets the experiment opt-out and returns the value now in force.
///
/// Feature 1027.
#[tauri::command]
pub fn system_set_ab_opt_out(state: State<'_, AppState>, opted_out: bool) -> CmdResult<bool> {
    system::set_ab_test_opt_out(&state.db, opted_out).map_err(message)
}

/// Validates a `papyrus://` link against the reader's library.
///
/// A link that names something outside the library comes back as *unknown*
/// with the reason, and the frontend opens nothing.
#[tauri::command]
pub fn system_resolve_uri(state: State<'_, AppState>, uri: String) -> CmdResult<PapyrusUri> {
    resolve_uri_inner(&state.db, &system::resolve_data_dir(), &uri).map_err(message)
}

fn resolve_uri_inner(db: &Database, data_dir: &Path, uri: &str) -> AppResult<PapyrusUri> {
    system::resolve_papyrus_uri(db, data_dir, uri)
}

/// Save a downloaded update asset after checking its published sha256.
#[tauri::command]
pub fn system_save_update(
    file_name: String,
    bytes: Vec<u8>,
    sha256: Option<String>,
) -> CmdResult<crate::services::updates::SavedUpdate> {
    crate::services::updates::save_update(
        &system::resolve_data_dir(),
        &file_name,
        &bytes,
        sha256.as_deref(),
    )
    .map_err(message)
}

/// Download a published update asset, verify its sha256, and save it.
/// This is the one-tap path behind "Update now": the frontend never
/// touches the bytes.
#[tauri::command]
pub fn system_download_update(
    url: String,
    sha256: Option<String>,
) -> CmdResult<crate::services::updates::SavedUpdate> {
    crate::services::updates::download_update(&url, sha256.as_deref()).map_err(message)
}

/// Launch the saved Windows installer. Other platforms get a clear refusal.
#[tauri::command]
pub fn system_install_update(path: String) -> CmdResult<()> {
    crate::services::updates::install_update_in(&path, &system::resolve_data_dir()).map_err(message)
}

#[cfg(test)]
mod tests;

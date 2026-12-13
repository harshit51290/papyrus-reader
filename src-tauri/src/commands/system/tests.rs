//! Tests for the system command surface.
//!
//! These drive the private `*_inner` functions, which take plain arguments
//! and no Tauri runtime, so the whole command surface is exercised without
//! a window. The data directory is a temporary folder in every test, so
//! nothing here reads or writes the reader's real configuration.

use std::path::{Path, PathBuf};

use super::*;
use crate::services::settings;

/// A temporary folder that removes itself when the test ends.
struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(name: &str) -> Self {
        let path =
            std::env::temp_dir().join(format!("papyrus-system-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("a temporary directory");
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

// ── The command line ─────────────────────────────────────────────────────

#[test]
fn the_command_line_names_the_document_to_open() {
    system::remember_pending_open(Some(PathBuf::from("/tmp/a.pdf")));
    let pending = system_pending_open().expect("the pending open is delivered");
    assert_eq!(pending.as_deref(), Some("/tmp/a.pdf"));

    // And only once: the document is opened, not re-opened every time.
    assert_eq!(system_pending_open().expect("nothing is pending"), None);
}

#[test]
fn a_command_line_with_no_document_leaves_nothing_pending() {
    system::remember_pending_open(None);
    assert_eq!(system_pending_open().expect("nothing is pending"), None);
}

// ── The URI scheme ───────────────────────────────────────────────────────

#[test]
fn a_uri_that_tries_to_leave_the_library_is_refused() {
    let db = Database::open_in_memory().expect("an in-memory database");
    let dir = TempDir::new("uri-traversal");

    let uri = resolve_uri_inner(&db, dir.path(), "papyrus://open?file=../../etc/passwd")
        .expect("the link is read");

    match uri {
        PapyrusUri::Unknown { reason } => {
            assert!(
                reason.contains(".."),
                "the reason must name the traversal, got: {reason}"
            );
        }
        other => panic!("the link must be refused, got {other:?}"),
    }
}

#[test]
fn a_uri_naming_a_path_outside_the_library_is_refused() {
    let db = Database::open_in_memory().expect("an in-memory database");
    let dir = TempDir::new("uri-outside");

    // An absolute path that is in neither the data directory nor the
    // library: there is nothing in the library yet. The temporary directory
    // is absolute on every platform, so the check under test is the
    // containment one and not the "is it absolute" one.
    let outside = std::env::temp_dir().join("papyrus-not-in-the-library.pdf");

    let uri = resolve_uri_inner(
        &db,
        dir.path(),
        &format!("papyrus://open?file={}", outside.display()),
    )
    .expect("the link is read");

    match uri {
        PapyrusUri::Unknown { reason } => {
            assert!(
                reason.contains("library"),
                "the reason must say the link was refused, got: {reason}"
            );
        }
        other => panic!("the link must be refused, got {other:?}"),
    }
}

#[test]
fn a_uri_naming_a_file_in_the_data_directory_is_accepted() {
    let db = Database::open_in_memory().expect("an in-memory database");
    let dir = TempDir::new("uri-inside");
    let inside = dir.path().join("book.pdf");

    let uri = resolve_uri_inner(
        &db,
        dir.path(),
        &format!("papyrus://open?file={}", inside.display()),
    )
    .expect("the link is read");

    match uri {
        PapyrusUri::OpenDocument { path } => assert_eq!(path, inside),
        PapyrusUri::Unknown { reason } => panic!("the link must be accepted: {reason}"),
    }
}

// ── The settings file ────────────────────────────────────────────────────

#[test]
fn an_import_with_one_malformed_value_refuses_that_value_and_applies_the_rest() {
    let db = Database::open_in_memory().expect("an in-memory database");
    // An older schema version: the settings table is key and value, so a file
    // from an earlier build still reads.
    let json = r#"{
        "appVersion": "0.1.0",
        "schemaVersion": 1,
        "settings": {
            "theme": "paper",
            "broken": { "nested": true },
            "density": "compact"
        }
    }"#;

    let diff = import_settings_inner(&db, json, true).expect("the file is read");

    assert_eq!(
        diff.rejected.len(),
        1,
        "exactly the one malformed value is refused, got {:?}",
        diff.rejected
    );
    assert_eq!(diff.rejected[0].0, "broken");
    assert!(!diff.rejected[0].1.is_empty(), "a refusal must say why");

    assert!(diff.changed.contains(&"theme".to_string()));
    assert!(diff.changed.contains(&"density".to_string()));

    // The rest applied.
    assert_eq!(settings::get_or_default(&db, "theme", "").unwrap(), "paper");
    assert_eq!(
        settings::get_or_default(&db, "density", "").unwrap(),
        "compact"
    );
    // The refused one did not.
    assert!(settings::get(&db, "broken").unwrap().is_none());
}

#[test]
fn an_import_that_is_not_applied_writes_nothing() {
    let db = Database::open_in_memory().expect("an in-memory database");
    let json = r#"{"appVersion":"0.1.0","schemaVersion":1,"settings":{"theme":"paper"}}"#;

    let diff = import_settings_inner(&db, json, false).expect("the file is read");

    assert_eq!(diff.changed, vec!["theme".to_string()]);
    assert!(
        settings::get(&db, "theme").unwrap().is_none(),
        "a dry run must not write"
    );
}

#[test]
fn an_import_reports_a_value_that_is_already_set_as_unchanged() {
    let db = Database::open_in_memory().expect("an in-memory database");
    settings::set(&db, "theme", "paper").unwrap();
    let json = r#"{"appVersion":"0.1.0","schemaVersion":1,"settings":{"theme":"paper"}}"#;

    let diff = import_settings_inner(&db, json, true).expect("the file is read");

    assert_eq!(diff.unchanged, vec!["theme".to_string()]);
    assert!(diff.changed.is_empty());
}

#[test]
fn a_file_that_is_not_a_settings_file_is_refused_outright() {
    let db = Database::open_in_memory().expect("an in-memory database");
    let error = import_settings_inner(&db, "{ not json", true).unwrap_err();
    assert!(
        error.to_string().contains("not a Papyrus settings file"),
        "got {error}"
    );
}

// ── The factory reset ────────────────────────────────────────────────────

#[test]
fn a_factory_reset_that_was_not_confirmed_deletes_nothing() {
    let db = Database::open_in_memory().expect("an in-memory database");
    settings::set(&db, "theme", "sepia").expect("a setting to lose");
    let dir = TempDir::new("reset-unconfirmed");
    let cache = dir.path().join("cache");
    std::fs::create_dir_all(&cache).expect("a cache folder");
    std::fs::write(cache.join("thumb.png"), b"x").expect("a cached file");

    let error = factory_reset_inner(&db, dir.path(), false).expect_err("the reset refuses");

    assert!(
        error.to_string().contains("not confirmed"),
        "the refusal must say the reset was not confirmed, got {error}"
    );
    assert_eq!(
        settings::get_or_default(&db, "theme", "").unwrap(),
        "sepia",
        "the setting must still be there"
    );
    assert!(
        cache.join("thumb.png").is_file(),
        "the cached file must still be there"
    );
}

#[test]
fn a_confirmed_factory_reset_deletes_what_the_preview_named() {
    let db = Database::open_in_memory().expect("an in-memory database");
    settings::set(&db, "theme", "sepia").expect("a setting to lose");
    let dir = TempDir::new("reset-confirmed");
    let cache = dir.path().join("cache");
    std::fs::create_dir_all(&cache).expect("a cache folder");
    std::fs::write(cache.join("thumb.png"), b"x").expect("a cached file");

    let preview = reset_preview_inner(&db, dir.path()).expect("a preview");
    assert!(preview.settings, "the preview must name the settings");
    assert!(preview.cache, "the preview must name the cache");

    factory_reset_inner(&db, dir.path(), true).expect("the reset runs");

    assert!(
        settings::get(&db, "theme").unwrap().is_none(),
        "the setting the preview named must be gone"
    );
    assert!(
        !cache.join("thumb.png").exists(),
        "the cache the preview named must be gone"
    );
}

// ── The log ──────────────────────────────────────────────────────────────

#[test]
fn a_missing_log_file_is_an_empty_list_rather_than_an_error() {
    let dir = TempDir::new("log-missing");
    let entries = logs_inner(dir.path(), None, Some(50)).expect("the log is read");
    assert!(
        entries.is_empty(),
        "the reader has not hit a problem; there is simply nothing to show"
    );
}

#[test]
fn the_log_is_filtered_by_level() {
    let dir = TempDir::new("log-filter");
    let log = dir.path().join("logs").join("papyrus.log");
    std::fs::create_dir_all(log.parent().unwrap()).expect("a logs folder");
    std::fs::write(
        &log,
        "2026-10-21T06:00:00.000Z|INFO|papyrus_reader::services::system|started\n\
         2026-10-21T06:00:01.000Z|ERROR|papyrus_reader::services::system|exploded\n\
         2026-10-21T06:00:02.000Z|WARN|papyrus_reader::services::system|odd\n",
    )
    .expect("a log file");

    let errors = logs_inner(dir.path(), Some("error"), Some(50)).expect("the log is read");
    assert_eq!(errors.len(), 1);
    assert_eq!(errors[0].level, LogLevel::Error);
    assert!(errors[0].message.contains("exploded"));

    let warnings = logs_inner(dir.path(), Some("warn"), Some(50)).expect("the log is read");
    assert_eq!(
        warnings.len(),
        2,
        "a warn filter keeps the warns and the errors"
    );
}

#[test]
fn a_level_that_is_not_a_level_is_refused() {
    let dir = TempDir::new("log-bad-level");
    let error = logs_inner(dir.path(), Some("shout"), Some(50)).unwrap_err();
    assert!(error.to_string().contains("not a log level"), "got {error}");
}

// ── The backups ──────────────────────────────────────────────────────────

#[test]
fn a_backup_is_taken_and_then_listed() {
    let dir = TempDir::new("backup");
    let db = Database::open(&dir.path().join("papyrus.db")).expect("a database");

    let taken = backup_now_inner(&db, dir.path()).expect("the backup is taken");
    assert!(taken.path.is_file(), "the backup file must exist");
    assert!(taken.size_bytes > 0, "the backup must not be empty");

    let listed = list_backups_inner(dir.path()).expect("the backups are listed");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].path, taken.path);
    assert_eq!(listed[0].size_bytes, taken.size_bytes);
}

#[test]
fn the_oldest_backups_are_pruned_so_only_the_last_few_remain() {
    let dir = TempDir::new("backup-prune");
    let db = Database::open(&dir.path().join("papyrus.db")).expect("a database");

    for _ in 0..3 {
        backup::backup(&db, dir.path(), 2).expect("a backup");
    }

    let listed = list_backups_inner(dir.path()).expect("the backups are listed");
    assert_eq!(listed.len(), 2, "only the last two survive");
}

#[test]
fn a_restore_from_a_path_outside_the_backups_folder_is_refused() {
    let dir = TempDir::new("backup-outside");
    let db = Database::open(&dir.path().join("papyrus.db")).expect("a database");
    let elsewhere = dir.path().join("not-a-backup.db");
    std::fs::write(&elsewhere, b"x").expect("a file");

    let error = restore_backup_inner(&db, dir.path(), &elsewhere).unwrap_err();
    assert!(error.to_string().contains("not a backup"), "got {error}");
}

#[test]
fn a_restore_refuses_a_backup_from_another_schema_version() {
    let dir = TempDir::new("backup-schema");
    let db = Database::open(&dir.path().join("papyrus.db")).expect("a database");
    let taken = backup_now_inner(&db, dir.path()).expect("the backup is taken");

    // A backup from an older Papyrus: the file is real, the schema is not
    // this build's.
    rusqlite::Connection::open(&taken.path)
        .expect("the backup opens")
        .pragma_update(None, "user_version", 1)
        .expect("the version is written");

    let error = restore_backup_inner(&db, dir.path(), &taken.path).unwrap_err();
    let message = error.to_string();
    assert!(
        message.contains("schema 1"),
        "the refusal must name the backup's schema, got {message}"
    );
    assert!(
        message.contains(&crate::database::migrations::CURRENT_VERSION.to_string()),
        "the refusal must name this build's schema, got {message}"
    );
}

// ── The performance report ───────────────────────────────────────────────

#[test]
fn the_performance_report_measures_the_index_and_refuses_to_invent_a_heap_size() {
    let dir = TempDir::new("performance");
    let db = Database::open(&dir.path().join("papyrus.db")).expect("a database");

    let snapshot = performance_inner(&db, dir.path()).expect("a snapshot");

    assert_eq!(
        snapshot.heap_bytes, None,
        "the heap is not measured, so it must not be reported as a number"
    );
    assert!(
        snapshot.index_bytes.is_some(),
        "the search index is measured from the database"
    );
    assert!(
        snapshot.database_bytes.is_some(),
        "the database's size on disk is measured"
    );
}

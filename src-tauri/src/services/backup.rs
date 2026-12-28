//! Dated backups of the reader's database (features 1004, 1005, 1006).
//!
//! # What a backup is
//!
//! A file plus its metadata. The metadata is not decoration: a backup whose
//! schema version does not match the app's is **not restorable**, and the
//! report says so rather than restoring it over the live database and
//! corrupting it.
//!
//! # Why the copy is written to a temporary path
//!
//! The copy is written to a name nothing reads and then renamed into place.
//! A crash halfway through leaves a partial file under a name the app never
//! looks at; a crash halfway through a direct write would leave a truncated
//! file under the name the app *does* look at, and a truncated SQLite file
//! is a corrupt database that looks like a backup.
//!
//! # Why the copy is not a byte copy
//!
//! The live database runs in WAL mode, so a byte copy of the `.db` file can
//! miss the pages still sitting in the write-ahead log. The copy is made with
//! SQLite's own backup API, which reads a consistent snapshot, and then
//! compacted with `VACUUM` so the backup is not carrying the free pages the
//! live database has accumulated (feature 1006).
//!
//! # The files
//!
//! ```text
//! <data dir>/backups/papyrus-20261021T060906Z.db
//! ```
//!
//! The stamp is in the name, so the order of the backups is the order of the
//! names and no file has to be opened to be sorted.

use std::path::{Path, PathBuf};
use std::time::Duration;

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::backup::Backup as SqliteBackup;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::database::migrations::CURRENT_VERSION;
use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::system::{backup_stamp, parse_backup_stamp};

/// The folder backups live in, inside the data directory.
pub fn backups_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("backups")
}

/// One dated backup, and what it carries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Backup {
    /// Where the file is.
    pub path: PathBuf,
    /// When it was taken.
    pub created_at: DateTime<Utc>,
    /// How big it is, in bytes.
    pub size_bytes: u64,
    /// The database schema it carries.
    ///
    /// A backup whose schema version is not the app's cannot be restored, and
    /// the restore refuses it by name.
    pub schema_version: i32,
}

/// The name a backup file gets.
fn backup_file_name(stamp: &str) -> String {
    format!("papyrus-{stamp}.db")
}

/// A file name for a backup taken now, that no other backup is using.
///
/// Two backups in the same millisecond would otherwise share a name, and the
/// second would overwrite the first. The stamp is moved forward a
/// millisecond at a time until the name is free, so the order of the names is
/// still the order of the backups.
fn unique_backup_path(dir: &Path, now: DateTime<Utc>) -> (PathBuf, DateTime<Utc>) {
    let mut stamp = now;
    for _ in 0..1000 {
        let path = dir.join(backup_file_name(&backup_stamp(stamp)));
        if !path.exists() {
            return (path, stamp);
        }
        stamp += TimeDelta::milliseconds(1);
    }
    (dir.join(backup_file_name(&backup_stamp(stamp))), stamp)
}

/// Reads a database file's schema version.
///
/// `None` when the file cannot be opened or is not a database, which is also
/// how a backup that is not restorable announces itself.
pub fn schema_version_of(path: &Path) -> Option<i32> {
    let conn = Connection::open(path).ok()?;
    conn.pragma_query_value(None, "user_version", |row| row.get(0))
        .ok()
}

/// Copies the live database into a dated backup, and prunes the old ones.
///
/// The copy is written to a temporary name and renamed into place, so a
/// failure never leaves a truncated file under the name a backup has.
///
/// `keep` is how many backups survive. At least one is required: a backup
/// routine that deletes the backup it just took is not a backup routine.
pub fn backup(db: &Database, data_dir: &Path, keep: usize) -> AppResult<Backup> {
    if keep == 0 {
        return Err(AppError::InvalidArgument(
            "keep at least one backup, or there is nothing to restore from".to_string(),
        ));
    }

    let dir = backups_dir(data_dir);
    std::fs::create_dir_all(&dir)?;

    let (final_path, created_at) = unique_backup_path(&dir, Utc::now());
    let stamp = backup_stamp(created_at);
    let partial_path = dir.join(format!(".papyrus-{stamp}.db.partial"));

    // A partial left by an earlier crash is not a backup and must not be
    // mistaken for one.
    let _ = std::fs::remove_file(&partial_path);

    copy_database(db, &partial_path)?;

    let schema_version = schema_version_of(&partial_path).unwrap_or(CURRENT_VERSION);
    let size_bytes = std::fs::metadata(&partial_path)
        .map(|m| m.len())
        .unwrap_or(0);

    std::fs::rename(&partial_path, &final_path)?;

    prune(&dir, keep)?;

    Ok(Backup {
        path: final_path,
        created_at,
        size_bytes,
        schema_version,
    })
}

/// Copies the live database to `target`, consistently and compactly.
///
/// The snapshot is taken with SQLite's backup API rather than by copying
/// bytes, so the write-ahead log is included. The copy is then vacuumed, so
/// the backup does not carry the free pages the live database has collected.
fn copy_database(db: &Database, target: &Path) -> AppResult<()> {
    {
        let guard = db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        let mut destination = Connection::open(target)?;
        let snapshot = SqliteBackup::new(&guard, &mut destination)?;
        snapshot.run_to_completion(256, Duration::from_millis(0), None)?;
    }

    // `VACUUM` cannot run inside a transaction and cannot run on a database
    // with an open cursor, so it gets its own connection.
    let compacted = Connection::open(target)?;
    compacted.execute_batch("VACUUM;")?;
    Ok(())
}

/// Deletes the oldest backups until at most `keep` remain.
///
/// The order is the order of the file names, which is the order of the
/// stamps, so the pruning does not depend on the order the filesystem
/// happens to list the directory in.
fn prune(dir: &Path, keep: usize) -> AppResult<()> {
    let mut names: Vec<String> = std::fs::read_dir(dir)?
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| name.starts_with("papyrus-") && name.ends_with(".db"))
        .collect();
    names.sort_by(|a, b| b.cmp(a));

    for name in names.into_iter().skip(keep) {
        let path = dir.join(&name);
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(())
}

/// Every backup on disk, newest first.
///
/// Each one carries its size and the schema version it holds, so the reader
/// can see at a glance that a backup is too old to restore.
pub fn list_backups(data_dir: &Path) -> AppResult<Vec<Backup>> {
    let dir = backups_dir(data_dir);
    if !dir.is_dir() {
        return Ok(Vec::new());
    }

    let mut backups: Vec<Backup> = Vec::new();
    for entry in std::fs::read_dir(&dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with("papyrus-") || !name.ends_with(".db") {
            continue;
        }
        let path = entry.path();
        let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
        let created_at = parse_backup_stamp(&name).unwrap_or_else(|| {
            entry
                .metadata()
                .and_then(|m| m.modified())
                .map(DateTime::<Utc>::from)
                .unwrap_or_else(|_| Utc::now())
        });
        let schema_version = schema_version_of(&path).unwrap_or(-1);
        backups.push(Backup {
            path,
            created_at,
            size_bytes,
            schema_version,
        });
    }

    backups.sort_by_key(|backup| std::cmp::Reverse(backup.created_at));
    Ok(backups)
}

/// Restores a backup over the live database.
///
/// A backup whose schema version is not the app's is refused, and the error
/// names both versions: "this backup is from schema 7, this app reads schema
/// 9" tells the reader what happened, where "the backup could not be
/// restored" does not.
///
/// The path is checked against the backups folder, because it arrives over
/// IPC and a restore is a write.
pub fn restore_backup(db: &Database, data_dir: &Path, path: &Path) -> AppResult<()> {
    let raw = path.to_string_lossy();
    if raw.contains('\0')
        || raw.contains('\\')
        || path
            .components()
            .any(|c| c == std::path::Component::ParentDir)
        || (raw.len() >= 2
            && raw.as_bytes()[0].is_ascii_alphabetic()
            && raw.as_bytes()[1] == b':'
            && !matches!(raw.as_bytes().get(2), Some(b'\\') | Some(b'/')))
    {
        return Err(AppError::InvalidArgument(format!(
            "{} is not a valid backup path",
            path.display()
        )));
    }
    let dir = backups_dir(data_dir);
    if !path.is_file() {
        return Err(AppError::NotFound(format!(
            "there is no backup at {}",
            path.display()
        )));
    }
    let canon_dir = dir.canonicalize().map_err(|_| {
        AppError::InvalidArgument(format!(
            "{} is not a backup in {}",
            path.display(),
            dir.display()
        ))
    })?;
    let canon_path = path.canonicalize().map_err(|_| {
        AppError::InvalidArgument(format!(
            "{} is not a backup in {}",
            path.display(),
            dir.display()
        ))
    })?;
    if !canon_path.starts_with(&canon_dir) {
        return Err(AppError::InvalidArgument(format!(
            "{} is not a backup in {}",
            path.display(),
            dir.display()
        )));
    }
    let path = canon_path.as_path();

    let schema_version = schema_version_of(path).unwrap_or(-1);
    if schema_version != CURRENT_VERSION {
        return Err(AppError::InvalidArgument(format!(
            "that backup carries schema {schema_version}; this version of Papyrus reads \
             schema {CURRENT_VERSION}, so it cannot be restored"
        )));
    }

    {
        let source = Connection::open(path)?;
        let integrity: String = source.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
        if integrity != "ok" {
            return Err(AppError::InvalidArgument(format!(
                "that backup fails its own integrity check ({integrity}), so it was not restored"
            )));
        }
    }

    let source = Connection::open(path)?;
    {
        let mut guard = db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        let restore = SqliteBackup::new(&source, &mut guard)?;
        restore.run_to_completion(256, Duration::from_millis(0), None)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A temporary folder that removes itself when the test ends.
    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(name: &str) -> Self {
            let path =
                std::env::temp_dir().join(format!("papyrus-backup-{name}-{}", std::process::id()));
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

    #[test]
    fn a_backup_carries_the_schema_version_of_the_database_it_copied() {
        let dir = TempDir::new("schema");
        let db = Database::open(&dir.path().join("papyrus.db")).expect("a database");

        let taken = backup(&db, dir.path(), 2).expect("the backup");

        assert_eq!(
            taken.schema_version, CURRENT_VERSION,
            "a backup that cannot be restored must say so in its metadata"
        );
        assert!(
            taken.size_bytes > 0,
            "a backup with no bytes in it is not a backup"
        );
    }

    #[test]
    fn two_backups_taken_at_once_do_not_share_a_name() {
        let dir = TempDir::new("collision");
        let db = Database::open(&dir.path().join("papyrus.db")).expect("a database");

        let first = backup(&db, dir.path(), 5).expect("the first backup");
        let second = backup(&db, dir.path(), 5).expect("the second backup");

        assert_ne!(
            first.path, second.path,
            "the second backup must not overwrite the first"
        );
        assert!(second.path.is_file());
        assert!(first.path.is_file());
    }

    #[test]
    fn a_backup_routine_that_keeps_nothing_is_refused() {
        let dir = TempDir::new("keep-none");
        let db = Database::open(&dir.path().join("papyrus.db")).expect("a database");

        let error = backup(&db, dir.path(), 0).expect_err("keeping nothing is refused");
        assert!(
            error.to_string().contains("keep at least one"),
            "got {error}"
        );
    }

    #[test]
    fn a_partial_file_left_by_a_crash_is_not_a_backup() {
        let dir = TempDir::new("partial");
        let db = Database::open(&dir.path().join("papyrus.db")).expect("a database");
        let taken = backup(&db, dir.path(), 5).expect("the backup");

        // What a crash halfway through a copy leaves behind.
        let partial = backups_dir(dir.path()).join(".papyrus-20261021T060906123Z.db.partial");
        std::fs::create_dir_all(partial.parent().unwrap()).expect("a backups folder");
        std::fs::write(&partial, b"half a database").expect("a partial file");

        let listed = list_backups(dir.path()).expect("the backups are listed");
        assert_eq!(
            listed.len(),
            1,
            "a partial file must never be listed as a backup"
        );
        assert_eq!(listed[0].path, taken.path);
    }

    #[test]
    fn the_backups_are_listed_newest_first() {
        let dir = TempDir::new("order");
        let db = Database::open(&dir.path().join("papyrus.db")).expect("a database");

        let first = backup(&db, dir.path(), 5).expect("the first backup");
        let second = backup(&db, dir.path(), 5).expect("the second backup");

        let listed = list_backups(dir.path()).expect("the backups are listed");
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].path, second.path, "the newest comes first");
        assert_eq!(listed[1].path, first.path);
    }

    #[test]
    fn restoring_a_backup_puts_the_old_rows_back() {
        let dir = TempDir::new("restore");
        let db = Database::open(&dir.path().join("papyrus.db")).expect("a database");
        crate::services::settings::set(&db, "theme", "paper").expect("a setting");

        let taken = backup(&db, dir.path(), 5).expect("the backup");

        crate::services::settings::set(&db, "theme", "midnight").expect("a later setting");
        assert_eq!(
            crate::services::settings::get_or_default(&db, "theme", "").unwrap(),
            "midnight"
        );

        restore_backup(&db, dir.path(), &taken.path).expect("the restore");

        assert_eq!(
            crate::services::settings::get_or_default(&db, "theme", "").unwrap(),
            "paper",
            "the restored database must hold the setting the backup was taken with"
        );
    }
}

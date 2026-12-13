//! The recently-opened list (features 2, 3, 578).
//!
//! A reader who closes a book and opens another one wants the first one back.
//! This service is that list: the paths of the documents that were opened, the
//! title each one was *seen* under, and when it was opened.
//!
//! ## Why the settings table and not a table of its own
//!
//! The list is a handful of rows with no foreign keys, no joins and no query
//! plan worth writing. The `settings` key/value table already exists, already
//! has a JSON value per key, and already has the upsert semantics this needs.
//! A new table would mean a new migration for a list that is read whole and
//! written whole — and the orchestrator reserves the migration numbers, so a
//! slice that needs one has to wait for the integration pass.
//!
//! ## Why the list is ordered by insertion rather than by timestamp
//!
//! `opened_at` has one-second resolution, so two documents opened inside the
//! same second would tie. The stored array *is* the order: `record_open`
//! moves the entry to the front, so "newest first" is a property of the
//! arrangement rather than something a sort has to reconstruct. That is also
//! why re-opening a document moves it rather than adding a second row — a
//! recents list with the same book in it twice is a list of how many times
//! someone opened it, not of what they opened.
//!
//! ## Why the path is never interpolated into anything
//!
//! The path is a caller string. It is stored inside a JSON document and read
//! back out of it; it never reaches SQL as anything but a bound value, and it
//! never reaches a shell. There is no command here that builds a statement
//! out of its arguments, so there is nothing for a hostile path to escape.

use std::path::Path;

use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};

use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::settings;

/// The settings key the list is stored under.
pub const RECENT_KEY: &str = "recent.files";

/// How many documents the list keeps.
///
/// A cap rather than an unbounded list: a recents list that only grows is a
/// list of every file the reader has ever opened, and the entries at the bottom
/// are the ones they will never come back to.
pub const RECENT_LIMIT: usize = 12;

/// One document the reader opened recently.
///
/// A record rather than a path, because the title is what the reader *saw* and
/// the path is only where the bytes are: a file renamed on disk keeps the title
/// it was opened under until it is opened again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecentFile {
    /// Absolute path of the file on disk.
    pub path: String,
    /// The title the reader saw.
    pub title: String,
    /// When it was opened, as an ISO-8601 instant in UTC (`2026-01-31T09:15:00Z`).
    ///
    /// ISO-8601 with the `Z` on purpose: the frontend parses this with
    /// `new Date(...)`, and SQLite's own `datetime('now')` — which has no zone
    /// marker — is read as *local* time by every browser, which is an hour out
    /// twice a year and wrong by the offset the other fifty-one weeks.
    pub opened_at: String,
}

impl RecentFile {
    /// A record for a file that has just been opened.
    pub fn opened(path: &str, title: &str) -> Self {
        Self {
            path: path.to_string(),
            title: display_title(path, title),
            opened_at: Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true),
        }
    }
}

/// The title to show for a file.
///
/// The title the reader saw wins. A blank one falls back to the file's own
/// name, because a row with no title at all is a row the reader cannot pick.
fn display_title(path: &str, title: &str) -> String {
    let trimmed = title.trim();
    if !trimmed.is_empty() {
        return trimmed.to_string();
    }

    let name = Path::new(path)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();

    if name.trim().is_empty() {
        path.to_string()
    } else {
        name
    }
}

/// Reads the stored list, oldest arrangement first as stored: newest first.
///
/// A blob that will not parse reads as an empty list rather than as an error.
/// The list is a convenience — the thing a reader reaches for when they cannot
/// remember which of forty files they meant — and a corrupt blob must not stop
/// the app from starting or from opening a document. The next open rewrites
/// the value, so the corruption does not persist.
fn read(db: &Database) -> AppResult<Vec<RecentFile>> {
    let Some(setting) = settings::get(db, RECENT_KEY)? else {
        return Ok(Vec::new());
    };

    Ok(serde_json::from_str::<Vec<RecentFile>>(&setting.value).unwrap_or_default())
}

/// Writes the list back.
fn write(db: &Database, files: &[RecentFile]) -> AppResult<()> {
    settings::set_json(db, RECENT_KEY, &files)
}

/// The recently-opened documents, newest first.
///
/// `limit` caps how many are returned; `None` returns everything the store
/// holds, which is itself already capped at [`RECENT_LIMIT`]. A limit of zero
/// or less returns nothing, rather than clamping to one: a caller that asked
/// for no rows asked for no rows.
pub fn list_recent(db: &Database, limit: Option<i64>) -> AppResult<Vec<RecentFile>> {
    let files = read(db)?;

    let Some(limit) = limit else {
        return Ok(files);
    };

    if limit <= 0 {
        return Ok(Vec::new());
    }

    Ok(files.into_iter().take(limit as usize).collect())
}

/// Records that a document was opened.
///
/// Re-opening a document already in the list moves it to the top rather than
/// adding a second row, and the list is capped so it cannot grow forever.
///
/// # Errors
/// [`AppError::InvalidArgument`] if the path is blank.
pub fn record_open(db: &Database, path: &str, title: &str) -> AppResult<()> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument(
            "a recently-opened document needs a path".into(),
        ));
    }

    let mut files = read(db)?;
    // Remove the old row first: the entry is replaced, not duplicated.
    files.retain(|file| file.path != trimmed);
    files.insert(0, RecentFile::opened(trimmed, title));
    files.truncate(RECENT_LIMIT);

    write(db, &files)
}

/// Empties the list.
pub fn clear_recent(db: &Database) -> AppResult<()> {
    write(db, &[])
}

/// Removes one entry — the file is gone, or the reader asked for it to be
/// forgotten.
///
/// Removing something that is not in the list is not an error: the reader's
/// intent is "it should not be there", and it is not there.
pub fn forget(db: &Database, path: &str) -> AppResult<()> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument(
            "forgetting a document needs a path".into(),
        ));
    }

    let mut files = read(db)?;
    let before = files.len();
    files.retain(|file| file.path != trimmed);
    if files.len() == before {
        return Ok(());
    }

    write(db, &files)
}

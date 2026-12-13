//! The reader's session: the preferences they chose for a document, the places
//! they have been in it, and the session a crash would lose (features 18, 81,
//! 82).
//!
//! ## Why the settings table and not a table of its own
//!
//! All three of these are small, have no foreign keys, no joins and no query
//! plan worth writing. The `settings` key/value table already exists, already
//! has a JSON value per key, and already has the upsert semantics this needs.
//! A new table would mean a new migration — and the orchestrator reserves the
//! migration numbers, so a slice that needs one has to wait for the
//! integration pass.
//!
//! ## Why one row per document
//!
//! A document's preferences are *its* preferences, and writing one document's
//! must not disturb another's. A single JSON document keyed by document id
//! would have to be read, changed and written back, and the read and the
//! write are two separate round trips: a reader who changed the zoom of one
//! book while another book's preferences were being written would lose one of
//! them. One row per document makes the write a single statement that cannot
//! reach any other row.
//!
//! ## Why a corrupt value reads as the default
//!
//! The preferences are a convenience: a book that opens at 100% instead of
//! 130% is a small annoyance, while a book that will not open at all is a
//! broken app. So a value that will not parse reads as the default, and the
//! next write replaces it. The same reasoning the recently-opened list uses.

use serde::{Deserialize, Serialize};

use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::settings;

/// The settings key the session lives under.
pub const SESSION_KEY: &str = "session.state";

/// How many places the history keeps.
///
/// A cap rather than an unbounded list: a history that only grows is a list of
/// every page the reader has ever been on, and the entries at the bottom are
/// the ones they will never come back to.
pub const HISTORY_LIMIT: usize = 50;

/// The smallest scale a document may be remembered at.
pub const ZOOM_MIN: f64 = 0.25;

/// The largest scale a document may be remembered at.
pub const ZOOM_MAX: f64 = 4.0;

/// The settings key a document's preferences live under.
fn preferences_key(document_id: &str) -> String {
    format!("session.preferences.{document_id}")
}

/// The settings key a document's location history lives under.
fn history_key(document_id: &str) -> String {
    format!("session.history.{document_id}")
}

/// The fit mode the reader chose (features 15, 16, 17).
///
/// A closed set, and the wire tokens are exact: `none`, `width`, `page` and
/// `textColumn`. Anything else is [`AppError::InvalidArgument`] at the
/// boundary, because a runtime lookup table can only produce a default — and
/// the default is the bug.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum FitMode {
    #[serde(rename = "none")]
    None,
    #[serde(rename = "width")]
    Width,
    #[serde(rename = "page")]
    Page,
    #[serde(rename = "textColumn")]
    TextColumn,
}

impl FitMode {
    /// The wire token for a fit mode.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Width => "width",
            Self::Page => "page",
            Self::TextColumn => "textColumn",
        }
    }

    /// Reads a fit mode from its wire token.
    ///
    /// Named `parse` rather than `from_str` so it does not shadow
    /// [`std::str::FromStr`], which is not implemented for this type.
    ///
    /// # Errors
    /// [`AppError::InvalidArgument`] for a token that is not one of ours.
    pub fn parse(value: &str) -> AppResult<Self> {
        match value {
            "none" => Ok(Self::None),
            "width" => Ok(Self::Width),
            "page" => Ok(Self::Page),
            "textColumn" => Ok(Self::TextColumn),
            other => Err(AppError::InvalidArgument(format!(
                "{other:?} is not a fit mode"
            ))),
        }
    }
}

/// What the reader chose for one document (feature 18).
///
/// The zoom is the reader's *scale*, and the fit mode is the arming they chose
/// alongside it. Both are facts about this document and not about the app.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DocumentPreferences {
    /// The scale the document is read at.
    pub zoom: f64,
    /// The fit mode in force.
    pub fit_mode: FitMode,
}

impl Default for DocumentPreferences {
    /// The preferences a document opens with when it has none of its own.
    fn default() -> Self {
        Self {
            zoom: 1.0,
            fit_mode: FitMode::None,
        }
    }
}

/// A place the reader has been.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HistoryEntry {
    /// The document they were in.
    pub document_id: String,
    /// The page they were on, 1-based.
    pub page: i64,
    /// When they were there, as an ISO-8601 instant in UTC.
    pub at: String,
}

/// One open document, and where the reader was in it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionDocument {
    pub document_id: String,
    /// The page they were on, 1-based.
    pub page: i64,
    /// The scale they were reading at.
    pub zoom: f64,
    /// The fit mode they were reading with.
    pub fit_mode: FitMode,
}

/// The open documents, and where the reader was in each.
///
/// The session a crash would lose: the tabs, and the place inside each one.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Session {
    pub documents: Vec<SessionDocument>,
}

/// Checks a document id, and returns it trimmed.
///
/// The id reaches the settings *key*, so it is checked rather than trusted: a
/// blank id would name the same row for every document, and a control
/// character in it would be a strange thing to write into a database.
fn validate_document_id(document_id: &str) -> AppResult<&str> {
    let trimmed = document_id.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument(
            "a document id is required".into(),
        ));
    }
    if trimmed.len() > 128 || trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::InvalidArgument(
            "a document id must be a short printable string".into(),
        ));
    }
    Ok(trimmed)
}

/// Checks a zoom, and returns it.
fn validate_zoom(zoom: f64) -> AppResult<f64> {
    if !zoom.is_finite() || zoom < ZOOM_MIN || zoom > ZOOM_MAX {
        return Err(AppError::InvalidArgument(format!(
            "a zoom must be a number between {ZOOM_MIN} and {ZOOM_MAX}"
        )));
    }
    Ok(zoom)
}

/// The preferences the reader chose for a document (feature 18).
///
/// The default when the document has none: a book that has never been opened
/// is read at its natural size, with no fit mode armed.
pub fn document_preferences(db: &Database, document_id: &str) -> AppResult<DocumentPreferences> {
    let id = validate_document_id(document_id)?;
    let Some(setting) = settings::get(db, &preferences_key(id))? else {
        return Ok(DocumentPreferences::default());
    };
    // A value that will not parse reads as the default rather than as an
    // error: a book that opens at the wrong size is a smaller failure than a
    // book that will not open.
    Ok(serde_json::from_str(&setting.value).unwrap_or_default())
}

/// Saves the preferences the reader chose for a document (feature 18).
///
/// One document's preferences, and only one document's: the write is a single
/// statement against a single row.
///
/// # Errors
/// [`AppError::InvalidArgument`] for a blank document id or a zoom outside
/// the reader's range.
pub fn save_document_preferences(
    db: &Database,
    document_id: &str,
    preferences: DocumentPreferences,
) -> AppResult<()> {
    let id = validate_document_id(document_id)?;
    let zoom = validate_zoom(preferences.zoom)?;
    settings::set_json(
        db,
        &preferences_key(id),
        &DocumentPreferences {
            zoom,
            fit_mode: preferences.fit_mode,
        },
    )
}

/// Reads a document's history, newest first.
fn read_history(db: &Database, key: &str) -> AppResult<Vec<HistoryEntry>> {
    let Some(setting) = settings::get(db, key)? else {
        return Ok(Vec::new());
    };
    Ok(serde_json::from_str(&setting.value).unwrap_or_default())
}

/// Records a place the reader has been (features 81, 82).
///
/// The same page twice is one place with a newer time on it: a history of
/// every scroll would be a list nobody reads.
///
/// # Errors
/// [`AppError::InvalidArgument`] for a blank document id or a page below 1.
pub fn push_history(db: &Database, entry: HistoryEntry) -> AppResult<()> {
    let id = validate_document_id(&entry.document_id)?;
    if entry.page < 1 {
        return Err(AppError::InvalidArgument(
            "a history entry must name a page of at least 1".into(),
        ));
    }

    let key = history_key(id);
    let mut entries = read_history(db, &key)?;
    entries.retain(|existing| existing.page != entry.page);
    entries.insert(
        0,
        HistoryEntry {
            document_id: id.to_string(),
            page: entry.page,
            at: entry.at,
        },
    );
    entries.truncate(HISTORY_LIMIT);

    settings::set_json(db, &key, &entries)
}

/// A document's location history, newest first.
///
/// `limit` caps how many come back; a limit of zero or less returns nothing,
/// because a caller that asked for no rows asked for no rows.
pub fn history(
    db: &Database,
    document_id: &str,
    limit: Option<i64>,
) -> AppResult<Vec<HistoryEntry>> {
    let id = validate_document_id(document_id)?;
    let entries = read_history(db, &history_key(id))?;

    let limited = match limit {
        Some(n) if n <= 0 => Vec::new(),
        Some(n) => entries.into_iter().take(n as usize).collect(),
        None => entries,
    };
    Ok(limited)
}

/// Empties a document's location history.
pub fn clear_history(db: &Database, document_id: &str) -> AppResult<()> {
    let id = validate_document_id(document_id)?;
    settings::delete(db, &history_key(id)).map(|_| ())
}

/// Saves the session.
///
/// # Errors
/// [`AppError::InvalidArgument`] for a document with a blank id, a page below
/// 1 or a zoom outside the reader's range.
pub fn save_session(db: &Database, session: Session) -> AppResult<()> {
    let mut documents = Vec::with_capacity(session.documents.len());
    for document in session.documents {
        let id = validate_document_id(&document.document_id)?.to_string();
        if document.page < 1 {
            return Err(AppError::InvalidArgument(
                "a session document must name a page of at least 1".into(),
            ));
        }
        let zoom = validate_zoom(document.zoom)?;
        documents.push(SessionDocument {
            document_id: id,
            page: document.page,
            zoom,
            fit_mode: document.fit_mode,
        });
    }

    settings::set_json(db, SESSION_KEY, &Session { documents })
}

/// The session, or `None` when there is none.
///
/// A value that will not parse reads as no session: a half-written session
/// must not stop the app from starting.
pub fn load_session(db: &Database) -> AppResult<Option<Session>> {
    let Some(setting) = settings::get(db, SESSION_KEY)? else {
        return Ok(None);
    };
    Ok(serde_json::from_str(&setting.value).ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> Database {
        Database::open_in_memory().unwrap()
    }

    fn entry(document_id: &str, page: i64, at: &str) -> HistoryEntry {
        HistoryEntry {
            document_id: document_id.to_string(),
            page,
            at: at.to_string(),
        }
    }

    // -- the preferences ---------------------------------------------------

    #[test]
    fn a_document_with_no_preferences_opens_at_its_natural_size() {
        let db = database();

        let preferences = document_preferences(&db, "doc-1").unwrap();

        assert_eq!(preferences.zoom, 1.0);
        assert_eq!(preferences.fit_mode, FitMode::None);
    }

    #[test]
    fn a_documents_preferences_come_back() {
        let db = database();

        save_document_preferences(
            &db,
            "doc-1",
            DocumentPreferences {
                zoom: 1.3,
                fit_mode: FitMode::Width,
            },
        )
        .unwrap();

        let preferences = document_preferences(&db, "doc-1").unwrap();
        assert_eq!(preferences.zoom, 1.3);
        assert_eq!(preferences.fit_mode, FitMode::Width);
    }

    #[test]
    fn writing_one_documents_preferences_leaves_another_alone() {
        let db = database();

        save_document_preferences(
            &db,
            "doc-1",
            DocumentPreferences {
                zoom: 1.3,
                fit_mode: FitMode::Width,
            },
        )
        .unwrap();
        save_document_preferences(
            &db,
            "doc-2",
            DocumentPreferences {
                zoom: 2.0,
                fit_mode: FitMode::Page,
            },
        )
        .unwrap();

        assert_eq!(document_preferences(&db, "doc-1").unwrap().zoom, 1.3);
        assert_eq!(document_preferences(&db, "doc-2").unwrap().zoom, 2.0);
    }

    #[test]
    fn a_blank_document_id_is_refused() {
        let db = database();

        let err = document_preferences(&db, "   ").unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn a_zoom_outside_the_readers_range_is_refused() {
        let db = database();

        let err = save_document_preferences(
            &db,
            "doc-1",
            DocumentPreferences {
                zoom: 12.0,
                fit_mode: FitMode::None,
            },
        )
        .unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn a_zoom_that_is_not_a_number_is_refused() {
        let db = database();

        let err = save_document_preferences(
            &db,
            "doc-1",
            DocumentPreferences {
                zoom: f64::NAN,
                fit_mode: FitMode::None,
            },
        )
        .unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn the_fit_mode_is_a_closed_set() {
        assert_eq!(FitMode::parse("none").unwrap(), FitMode::None);
        assert_eq!(FitMode::parse("width").unwrap(), FitMode::Width);
        assert_eq!(FitMode::parse("page").unwrap(), FitMode::Page);
        assert_eq!(FitMode::parse("textColumn").unwrap(), FitMode::TextColumn);

        // Anything else is refused rather than defaulted: a runtime lookup
        // table can only produce a default, and the default is the bug.
        assert!(matches!(
            FitMode::parse("fit-everything").unwrap_err(),
            AppError::InvalidArgument(_)
        ));
    }

    #[test]
    fn a_preference_value_that_will_not_parse_reads_as_the_default() {
        let db = database();
        settings::set(&db, &preferences_key("doc-1"), "{not json").unwrap();

        let preferences = document_preferences(&db, "doc-1").unwrap();
        assert_eq!(preferences.zoom, 1.0);
    }

    // -- the history --------------------------------------------------------

    #[test]
    fn the_history_is_newest_first() {
        let db = database();

        push_history(&db, entry("doc-1", 3, "2026-01-31T09:00:00Z")).unwrap();
        push_history(&db, entry("doc-1", 9, "2026-01-31T09:05:00Z")).unwrap();

        let history = history(&db, "doc-1", None).unwrap();
        let pages: Vec<i64> = history.iter().map(|entry| entry.page).collect();
        assert_eq!(pages, vec![9, 3]);
    }

    #[test]
    fn the_history_is_capped_and_the_oldest_entries_are_the_ones_that_go() {
        let db = database();

        for page in 1..=(HISTORY_LIMIT as i64 + 10) {
            push_history(
                &db,
                entry("doc-1", page, &format!("2026-01-31T09:00:{page:02}Z")),
            )
            .unwrap();
        }

        let history = history(&db, "doc-1", None).unwrap();
        assert_eq!(history.len(), HISTORY_LIMIT);
        assert_eq!(history[0].page, HISTORY_LIMIT as i64 + 10);
        assert!(
            !history.iter().any(|entry| entry.page == 1),
            "the oldest place is the one that falls off"
        );
    }

    #[test]
    fn the_history_is_scoped_to_one_document() {
        let db = database();

        push_history(&db, entry("doc-1", 3, "2026-01-31T09:00:00Z")).unwrap();
        push_history(&db, entry("doc-2", 9, "2026-01-31T09:05:00Z")).unwrap();

        let first = history(&db, "doc-1", None).unwrap();
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].page, 3);
        assert_eq!(first[0].document_id, "doc-1");
    }

    #[test]
    fn the_same_page_visited_twice_is_one_place() {
        let db = database();

        push_history(&db, entry("doc-1", 3, "2026-01-31T09:00:00Z")).unwrap();
        push_history(&db, entry("doc-1", 3, "2026-01-31T09:30:00Z")).unwrap();

        let history = history(&db, "doc-1", None).unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].at, "2026-01-31T09:30:00Z");
    }

    #[test]
    fn a_limit_caps_the_history_without_throwing_the_rest_away() {
        let db = database();

        for page in 1..=5 {
            push_history(&db, entry("doc-1", page, "2026-01-31T09:00:00Z")).unwrap();
        }

        assert_eq!(history(&db, "doc-1", Some(2)).unwrap().len(), 2);
        assert_eq!(history(&db, "doc-1", None).unwrap().len(), 5);
    }

    #[test]
    fn a_limit_of_zero_returns_nothing() {
        let db = database();

        push_history(&db, entry("doc-1", 3, "2026-01-31T09:00:00Z")).unwrap();

        assert!(history(&db, "doc-1", Some(0)).unwrap().is_empty());
    }

    #[test]
    fn clearing_the_history_empties_one_document_only() {
        let db = database();

        push_history(&db, entry("doc-1", 3, "2026-01-31T09:00:00Z")).unwrap();
        push_history(&db, entry("doc-2", 9, "2026-01-31T09:05:00Z")).unwrap();

        clear_history(&db, "doc-1").unwrap();

        assert!(history(&db, "doc-1", None).unwrap().is_empty());
        assert_eq!(history(&db, "doc-2", None).unwrap().len(), 1);
    }

    #[test]
    fn a_page_below_one_is_refused() {
        let db = database();

        let err = push_history(&db, entry("doc-1", 0, "2026-01-31T09:00:00Z")).unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    // -- the session --------------------------------------------------------

    #[test]
    fn there_is_no_session_until_one_is_saved() {
        let db = database();

        assert!(load_session(&db).unwrap().is_none());
    }

    #[test]
    fn a_saved_session_comes_back_with_where_the_reader_was() {
        let db = database();

        save_session(
            &db,
            Session {
                documents: vec![SessionDocument {
                    document_id: "doc-1".into(),
                    page: 42,
                    zoom: 1.3,
                    fit_mode: FitMode::TextColumn,
                }],
            },
        )
        .unwrap();

        let session = load_session(&db).unwrap().unwrap();
        assert_eq!(session.documents.len(), 1);
        assert_eq!(session.documents[0].document_id, "doc-1");
        assert_eq!(session.documents[0].page, 42);
        assert_eq!(session.documents[0].zoom, 1.3);
        assert_eq!(session.documents[0].fit_mode, FitMode::TextColumn);
    }

    #[test]
    fn a_session_with_a_page_below_one_is_refused() {
        let db = database();

        let err = save_session(
            &db,
            Session {
                documents: vec![SessionDocument {
                    document_id: "doc-1".into(),
                    page: 0,
                    zoom: 1.0,
                    fit_mode: FitMode::None,
                }],
            },
        )
        .unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn a_session_that_will_not_parse_reads_as_no_session() {
        let db = database();
        settings::set(&db, SESSION_KEY, "{not json").unwrap();

        assert!(load_session(&db).unwrap().is_none());
    }
}

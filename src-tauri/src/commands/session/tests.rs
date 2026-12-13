//! The command surface for the reader's session (features 18, 81, 82).
//!
//! These tests drive the private `*_inner` functions rather than the Tauri
//! commands, so they run without a Tauri runtime — the same reason the
//! commands are written as two-line shells over them.
//!
//! Every fixture is an in-memory database. Nothing is read from the
//! repository and nothing touches the filesystem: a test that needs a real file
//! is a test that can fail because the machine is busy.

use super::*;

use crate::services::session::{SessionDocument, HISTORY_LIMIT};

/// An in-memory database with the migrations applied.
fn database() -> Database {
    Database::open_in_memory().unwrap()
}

/// The pages in a history, in the order the history holds them.
fn pages(history: &[HistoryEntry]) -> Vec<i64> {
    history.iter().map(|entry| entry.page).collect()
}

// -- the preferences -----------------------------------------------------

#[test]
fn a_document_with_no_preferences_opens_at_its_natural_size() {
    let db = database();

    let preferences = session_document_preferences_inner(&db, "doc-1").unwrap();

    assert_eq!(preferences.zoom, 1.0);
    assert_eq!(preferences.fit_mode, FitMode::None);
}

#[test]
fn a_documents_preferences_come_back_through_the_command() {
    let db = database();

    session_save_document_preferences_inner(&db, "doc-1", 1.3, "width").unwrap();

    let preferences = session_document_preferences_inner(&db, "doc-1").unwrap();
    assert_eq!(preferences.zoom, 1.3);
    assert_eq!(preferences.fit_mode, FitMode::Width);
}

#[test]
fn writing_one_documents_preferences_leaves_another_alone() {
    let db = database();

    session_save_document_preferences_inner(&db, "doc-1", 1.3, "width").unwrap();
    session_save_document_preferences_inner(&db, "doc-2", 2.0, "page").unwrap();

    assert_eq!(
        session_document_preferences_inner(&db, "doc-1")
            .unwrap()
            .zoom,
        1.3
    );
    assert_eq!(
        session_document_preferences_inner(&db, "doc-2")
            .unwrap()
            .zoom,
        2.0
    );
}

#[test]
fn a_fit_mode_that_is_not_one_of_ours_is_refused_at_the_boundary() {
    let db = database();

    let err =
        session_save_document_preferences_inner(&db, "doc-1", 1.0, "fit-everything").unwrap_err();

    assert!(matches!(err, crate::errors::AppError::InvalidArgument(_)));
    // Nothing was written: a refused call leaves the document as it was.
    assert_eq!(
        session_document_preferences_inner(&db, "doc-1")
            .unwrap()
            .zoom,
        1.0
    );
}

#[test]
fn the_text_column_fit_is_one_of_ours() {
    let db = database();

    session_save_document_preferences_inner(&db, "doc-1", 1.0, "textColumn").unwrap();

    assert_eq!(
        session_document_preferences_inner(&db, "doc-1")
            .unwrap()
            .fit_mode,
        FitMode::TextColumn
    );
}

#[test]
fn a_blank_document_id_is_refused() {
    let db = database();

    let err = session_document_preferences_inner(&db, "   ").unwrap_err();

    assert!(matches!(err, crate::errors::AppError::InvalidArgument(_)));
}

#[test]
fn a_zoom_outside_the_readers_range_is_refused() {
    let db = database();

    let err = session_save_document_preferences_inner(&db, "doc-1", 12.0, "none").unwrap_err();

    assert!(matches!(err, crate::errors::AppError::InvalidArgument(_)));
}

// -- the history ---------------------------------------------------------

#[test]
fn a_place_is_recorded_and_comes_back() {
    let db = database();

    session_push_history_inner(&db, "doc-1", 12, "2026-01-31T09:00:00Z").unwrap();

    let history = session_history_inner(&db, "doc-1", None).unwrap();
    assert_eq!(pages(&history), vec![12]);
    assert_eq!(history[0].document_id, "doc-1");
    assert_eq!(history[0].at, "2026-01-31T09:00:00Z");
}

#[test]
fn the_history_is_newest_first() {
    let db = database();

    session_push_history_inner(&db, "doc-1", 3, "2026-01-31T09:00:00Z").unwrap();
    session_push_history_inner(&db, "doc-1", 9, "2026-01-31T09:05:00Z").unwrap();

    let history = session_history_inner(&db, "doc-1", None).unwrap();

    assert_eq!(pages(&history), vec![9, 3]);
}

#[test]
fn the_history_is_capped_and_the_oldest_places_are_the_ones_that_go() {
    let db = database();

    for page in 1..=(HISTORY_LIMIT as i64 + 10) {
        session_push_history_inner(&db, "doc-1", page, "2026-01-31T09:00:00Z").unwrap();
    }

    let history = session_history_inner(&db, "doc-1", None).unwrap();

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

    session_push_history_inner(&db, "doc-1", 3, "2026-01-31T09:00:00Z").unwrap();
    session_push_history_inner(&db, "doc-2", 9, "2026-01-31T09:05:00Z").unwrap();

    assert_eq!(
        pages(&session_history_inner(&db, "doc-1", None).unwrap()),
        vec![3]
    );
    assert_eq!(
        pages(&session_history_inner(&db, "doc-2", None).unwrap()),
        vec![9]
    );
}

#[test]
fn a_limit_caps_the_history_without_throwing_the_rest_away() {
    let db = database();

    for page in 1..=5 {
        session_push_history_inner(&db, "doc-1", page, "2026-01-31T09:00:00Z").unwrap();
    }

    assert_eq!(
        session_history_inner(&db, "doc-1", Some(2)).unwrap().len(),
        2
    );
    assert_eq!(session_history_inner(&db, "doc-1", None).unwrap().len(), 5);
    assert!(session_history_inner(&db, "doc-1", Some(0))
        .unwrap()
        .is_empty());
}

#[test]
fn clearing_the_history_empties_one_document_only() {
    let db = database();

    session_push_history_inner(&db, "doc-1", 3, "2026-01-31T09:00:00Z").unwrap();
    session_push_history_inner(&db, "doc-2", 9, "2026-01-31T09:05:00Z").unwrap();

    session_clear_history_inner(&db, "doc-1").unwrap();

    assert!(session_history_inner(&db, "doc-1", None)
        .unwrap()
        .is_empty());
    assert_eq!(session_history_inner(&db, "doc-2", None).unwrap().len(), 1);
}

#[test]
fn a_page_below_one_is_refused() {
    let db = database();

    let err = session_push_history_inner(&db, "doc-1", 0, "2026-01-31T09:00:00Z").unwrap_err();

    assert!(matches!(err, crate::errors::AppError::InvalidArgument(_)));
}

// -- the session ---------------------------------------------------------

#[test]
fn there_is_no_session_until_one_is_saved() {
    let db = database();

    assert!(session_load_inner(&db).unwrap().is_none());
}

#[test]
fn a_saved_session_comes_back_with_where_the_reader_was() {
    let db = database();

    session_save_inner(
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

    let session = session_load_inner(&db).unwrap().unwrap();
    assert_eq!(session.documents.len(), 1);
    assert_eq!(session.documents[0].document_id, "doc-1");
    assert_eq!(session.documents[0].page, 42);
    assert_eq!(session.documents[0].zoom, 1.3);
    assert_eq!(session.documents[0].fit_mode, FitMode::TextColumn);
}

#[test]
fn a_session_document_with_a_page_below_one_is_refused() {
    let db = database();

    let err = session_save_inner(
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

    assert!(matches!(err, crate::errors::AppError::InvalidArgument(_)));
}

#[test]
fn a_session_document_with_a_blank_id_is_refused() {
    let db = database();

    let err = session_save_inner(
        &db,
        Session {
            documents: vec![SessionDocument {
                document_id: "  ".into(),
                page: 1,
                zoom: 1.0,
                fit_mode: FitMode::None,
            }],
        },
    )
    .unwrap_err();

    assert!(matches!(err, crate::errors::AppError::InvalidArgument(_)));
}

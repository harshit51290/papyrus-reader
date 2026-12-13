//! Command-layer tests for the study-suite IPC surface.
//!
//! Every command is a two-line shell over a private function that takes
//! [`crate::database::Database`], so those inner functions are tested here
//! directly against an in-memory database — no Tauri runtime required.
//! Expected values are derived from the requirement, never from a run of the
//! code under test.

use super::*;
use crate::database::models::{Card, CardKind, CreateCardParams, Deck, ReviewCardParams};
use crate::database::Database;
use crate::services::flashcards;
use rusqlite::params;

fn new_db() -> Database {
    Database::open_in_memory().expect("in-memory database opens")
}

fn make_deck(db: &Database, name: &str) -> Deck {
    flashcards::create_deck(db, name, None).expect("deck is created")
}

fn make_card(db: &Database, deck_id: &str, front: &str) -> Card {
    flashcards::create_card(
        db,
        CreateCardParams {
            deck_id: deck_id.to_string(),
            front: front.to_string(),
            back: String::new(),
            kind: CardKind::Basic,
            saved_word_id: String::new(),
            audio_key: String::new(),
            image_ref: String::new(),
            tags: String::new(),
        },
    )
    .expect("card is created")
}

fn review(card_id: &str, grade: i64) -> ReviewCardParams {
    ReviewCardParams {
        card_id: card_id.to_string(),
        grade,
    }
}

/// Writes a session row with a chosen start date, so a test drives time
/// through the row rather than through a sleep.
fn session_on(db: &Database, started_at: &str, cards: u32) {
    db.conn()
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO study_sessions (id, deck_id, started_at, cards_reviewed, correct)
             VALUES (?1, NULL, ?2, ?3, ?3)",
            params![uuid::Uuid::new_v4().to_string(), started_at, cards as i64],
        )
        .expect("session is written");
}

// ── due list ─────────────────────────────────────────────────────────────

#[test]
fn the_due_list_reports_what_is_due_and_names_the_decks() {
    let db = new_db();
    let german = make_deck(&db, "German");
    let japanese = make_deck(&db, "Japanese");
    make_card(&db, &german.id, "eins");
    make_card(&db, &german.id, "zwei");
    make_card(&db, &japanese.id, "ichi");

    let summary = study_due_today_inner(&db, None).unwrap();
    assert_eq!(summary.total_due, 3, "every new card is born due");
    assert_eq!(summary.decks.len(), 2, "both decks are listed");
    let german_row = summary
        .decks
        .iter()
        .find(|deck| deck.deck_id == german.id)
        .expect("the German deck is listed");
    assert_eq!(german_row.due_now, 2);
    assert_eq!(german_row.deck_name, "German");
}

#[test]
fn the_due_list_can_be_narrowed_to_one_deck() {
    let db = new_db();
    let german = make_deck(&db, "German");
    let japanese = make_deck(&db, "Japanese");
    make_card(&db, &german.id, "eins");
    make_card(&db, &japanese.id, "ichi");

    let summary = study_due_today_inner(&db, Some(&japanese.id)).unwrap();
    assert_eq!(summary.total_due, 1);
    assert_eq!(summary.decks.len(), 1);
    assert_eq!(summary.decks[0].deck_id, japanese.id);
}

#[test]
fn a_missing_deck_is_not_found_rather_than_zeroes() {
    let db = new_db();
    let err = study_due_today_inner(&db, Some("no-such-deck"))
        .unwrap_err()
        .to_string();
    assert!(
        err.starts_with("Not found: "),
        "a phantom deck must not read as an empty deck, got: {err}"
    );
}

// ── streak ───────────────────────────────────────────────────────────────

#[test]
fn the_streak_counts_the_days_the_reader_sat_down() {
    let db = new_db();
    // Three consecutive days, two days ago, today and yesterday.
    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let yesterday = (chrono::Utc::now().date_naive() - chrono::Duration::days(1))
        .format("%Y-%m-%d")
        .to_string();
    let two_days_ago = (chrono::Utc::now().date_naive() - chrono::Duration::days(2))
        .format("%Y-%m-%d")
        .to_string();

    session_on(&db, &format!("{two_days_ago} 09:00:00"), 4);
    session_on(&db, &format!("{yesterday} 09:00:00"), 4);
    session_on(&db, &format!("{today} 09:00:00"), 4);

    let streak = study_streak_inner(&db).unwrap();
    assert_eq!(streak.days.len(), 3);
    assert_eq!(streak.current, 3, "three days in a row");
    assert_eq!(streak.longest, 3);
}

#[test]
fn a_session_with_no_cards_in_it_is_not_a_day_of_study() {
    let db = new_db();
    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    session_on(&db, &format!("{today} 09:00:00"), 0);

    let streak = study_streak_inner(&db).unwrap();
    assert!(streak.days.is_empty());
    assert_eq!(streak.current, 0);
}

// ── heatmap ──────────────────────────────────────────────────────────────

#[test]
fn the_heatmap_counts_reviews_and_keeps_the_quiet_days() {
    let db = new_db();
    let deck = make_deck(&db, "German");
    let card = make_card(&db, &deck.id, "Haus");
    let today = chrono::Utc::now().date_naive();
    let three_days_ago = (today - chrono::Duration::days(3))
        .format("%Y-%m-%d")
        .to_string();
    let two_days_ago = (today - chrono::Duration::days(2))
        .format("%Y-%m-%d")
        .to_string();

    {
        let conn = db.conn().lock().unwrap();
        for (when, count) in [(three_days_ago.as_str(), 2), (two_days_ago.as_str(), 1)] {
            for _ in 0..count {
                conn.execute(
                    "INSERT INTO card_reviews
                        (id, card_id, grade, reviewed_at, ease_after, interval_after)
                     VALUES (?1, ?2, 4, ?3, 2.5, 1.0)",
                    params![
                        uuid::Uuid::new_v4().to_string(),
                        card.id,
                        format!("{when} 09:00:00")
                    ],
                )
                .unwrap();
            }
        }
    }

    let cells = study_heatmap_inner(&db, 7).unwrap();
    assert_eq!(cells.len(), 7, "every day in the window is present");
    assert_eq!(cells.get(&three_days_ago), Some(&2));
    assert_eq!(cells.get(&two_days_ago), Some(&1));
    let quiet = (today - chrono::Duration::days(1))
        .format("%Y-%m-%d")
        .to_string();
    assert_eq!(
        cells.get(&quiet),
        Some(&0),
        "a quiet day is a zero, not a gap"
    );
}

#[test]
fn a_heatmap_of_zero_days_is_rejected_at_the_boundary() {
    let db = new_db();
    let err = study_heatmap_inner(&db, 0).unwrap_err().to_string();
    assert!(
        err.starts_with("Invalid argument: "),
        "a zero-day heatmap must be rejected, got: {err}"
    );
}

// ── weak areas ───────────────────────────────────────────────────────────

#[test]
fn the_weak_areas_are_the_forgotten_cards_and_the_limit_is_honoured() {
    let db = new_db();
    let deck = make_deck(&db, "German");
    for _ in 0..3 {
        let card = make_card(&db, &deck.id, "hard");
        flashcards::review_card(&db, review(&card.id, 0)).unwrap();
    }
    let healthy = make_card(&db, &deck.id, "easy");
    flashcards::review_card(&db, review(&healthy.id, 5)).unwrap();

    let areas = study_weak_areas_inner(&db, Some(&deck.id), 2).unwrap();
    assert_eq!(areas.len(), 2, "the limit is honoured");
    assert!(areas.iter().all(|area| area.deck_id == deck.id));
    assert!(
        areas.iter().all(|area| area.lapses > 0),
        "a card that was never forgotten is not weak"
    );
}

// ── mastery ──────────────────────────────────────────────────────────────

#[test]
fn the_mastery_estimate_counts_the_deck_and_its_mature_cards() {
    let db = new_db();
    let deck = make_deck(&db, "German");
    let fresh = make_card(&db, &deck.id, "fresh");
    let mature = make_card(&db, &deck.id, "mature");
    assert_eq!(fresh.deck_id, deck.id);
    db.conn()
        .lock()
        .unwrap()
        .execute(
            "UPDATE cards SET interval_days = 30, last_reviewed_at = '2026-01-01 09:00:00'
             WHERE id = ?1",
            params![mature.id],
        )
        .unwrap();

    let estimate = study_mastery_estimate_inner(&db, &deck.id).unwrap();
    assert_eq!(estimate.total_cards, 2);
    assert_eq!(estimate.mature_cards, 1);
    assert_eq!(estimate.deck_name, "German");
    assert!(
        estimate.estimated_days_to_mastery > 0,
        "a fresh card is not mature"
    );
}

#[test]
fn a_missing_deck_has_no_mastery_estimate() {
    let db = new_db();
    let err = study_mastery_estimate_inner(&db, "no-such-deck")
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Not found: "));
}

// ── sessions ─────────────────────────────────────────────────────────────

#[test]
fn a_session_is_recorded_and_read_back_by_id() {
    let db = new_db();
    let deck = make_deck(&db, "German");

    let session = study_record_session_inner(
        &db,
        SessionParams {
            id: None,
            deck_id: Some(deck.id.clone()),
            cards_reviewed: 12,
            correct: 9,
            duration_seconds: 600,
            ended_at: None,
        },
    )
    .unwrap();

    assert_eq!(session.cards_reviewed, 12);
    assert_eq!(session.correct, 9);
    assert_eq!(session.duration_seconds, 600);
    assert_eq!(session.deck_id.as_deref(), Some(deck.id.as_str()));

    let sessions = study_list_sessions_inner(&db, 10).unwrap();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].id, session.id);
}

#[test]
fn recording_the_same_session_twice_does_not_double_the_cards() {
    let db = new_db();
    let params = SessionParams {
        id: None,
        deck_id: None,
        cards_reviewed: 5,
        correct: 4,
        duration_seconds: 60,
        ended_at: None,
    };
    let first = study_record_session_inner(&db, params.clone()).unwrap();
    study_record_session_inner(
        &db,
        SessionParams {
            id: Some(first.id.clone()),
            ..params
        },
    )
    .unwrap();

    let sessions = study_list_sessions_inner(&db, 10).unwrap();
    assert_eq!(sessions.len(), 1, "one sitting, one row");
    assert_eq!(sessions[0].cards_reviewed, 5);
}

#[test]
fn a_session_cannot_claim_more_correct_answers_than_cards() {
    let db = new_db();
    let err = study_record_session_inner(
        &db,
        SessionParams {
            id: None,
            deck_id: None,
            cards_reviewed: 3,
            correct: 4,
            duration_seconds: 10,
            ended_at: None,
        },
    )
    .unwrap_err()
    .to_string();
    assert!(err.starts_with("Invalid argument: "));
}

#[test]
fn the_session_list_is_newest_first() {
    let db = new_db();
    session_on(&db, "2026-01-01 09:00:00", 3);
    session_on(&db, "2026-03-01 09:00:00", 3);

    let sessions = study_list_sessions_inner(&db, 10).unwrap();
    assert_eq!(sessions.len(), 2);
    assert_eq!(sessions[0].started_at, "2026-03-01 09:00:00");
    assert_eq!(sessions[1].started_at, "2026-01-01 09:00:00");
}

// ── goals ────────────────────────────────────────────────────────────────

#[test]
fn setting_a_goal_replaces_the_previous_one_for_that_period() {
    let db = new_db();
    study_set_goal_inner(&db, "daily", 20, 0).unwrap();
    let replaced = study_set_goal_inner(&db, "daily", 30, 0).unwrap();

    assert_eq!(replaced.target_cards, 30);
    let progress = study_goal_progress_inner(&db, "daily").unwrap();
    match progress {
        GoalProgress::NotStarted { target, metric } => {
            assert_eq!(target, 30);
            assert_eq!(metric, study::GoalMetric::Cards);
        }
        other => panic!("expected a goal that has not been started, got {other:?}"),
    }
}

#[test]
fn an_unknown_goal_period_is_rejected_by_name_at_the_boundary() {
    let db = new_db();
    for period in ["hourly", "yearly", ""] {
        let err = study_set_goal_inner(&db, period, 10, 0)
            .unwrap_err()
            .to_string();
        assert!(
            err.starts_with("Invalid argument: "),
            "period {period:?} must be rejected, got: {err}"
        );
        let err = study_goal_progress_inner(&db, period)
            .unwrap_err()
            .to_string();
        assert!(
            err.starts_with("Invalid argument: "),
            "period {period:?} must be rejected, got: {err}"
        );
    }
}

#[test]
fn a_reader_with_no_goal_is_told_so_rather_than_shown_a_failed_goal() {
    let db = new_db();
    assert_eq!(
        study_goal_progress_inner(&db, "daily").unwrap(),
        GoalProgress::NoGoal
    );
}

// ── weekly report ────────────────────────────────────────────────────────

#[test]
fn the_weekly_report_totals_the_last_seven_days() {
    let db = new_db();
    let today = chrono::Utc::now().date_naive();
    let today_text = today.format("%Y-%m-%d").to_string();
    let three_days_ago = (today - chrono::Duration::days(3))
        .format("%Y-%m-%d")
        .to_string();

    session_on(&db, &format!("{today_text} 09:00:00"), 10);
    session_on(&db, &format!("{today_text} 10:00:00"), 5);
    session_on(&db, &format!("{three_days_ago} 09:00:00"), 2);

    let report = study_weekly_report_inner(&db).unwrap();
    assert_eq!(report.days.len(), 7, "seven days, empty ones included");
    assert_eq!(report.cards_reviewed, 17);
    assert_eq!(report.sessions, 3);
    assert_eq!(report.days[6].cards_reviewed, 15);
    assert_eq!(report.days[3].cards_reviewed, 2);
    assert_eq!(report.days[0].cards_reviewed, 0, "an empty day is a zero");
}

// ── export and import ────────────────────────────────────────────────────

#[test]
fn the_export_is_one_json_document_carrying_everything() {
    let db = new_db();
    let deck = make_deck(&db, "German");
    make_card(&db, &deck.id, "eins");
    session_on(&db, "2026-01-01 09:00:00", 3);

    let json = study_export_data_inner(&db).unwrap();
    let value: serde_json::Value = serde_json::from_str(&json).expect("the export is JSON");
    assert_eq!(value["decks"].as_array().unwrap().len(), 1);
    assert_eq!(value["cards"].as_array().unwrap().len(), 1);
    assert_eq!(value["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(value["decks"][0]["name"], "German");
}

#[test]
fn the_import_reports_the_count_and_the_reasons() {
    let db = new_db();
    let report = study_import_anki_inner(&db, "front\tback\ttags\nreal\tdata\ttag\n").unwrap();
    assert_eq!(report.imported, 1);
    assert_eq!(report.skipped, 0);

    let report = study_import_anki_inner(&db, "no tab here\nreal\tdata\n").unwrap();
    assert_eq!(report.imported, 1);
    assert_eq!(report.skipped, 1);
    assert!(!report.skips[0].reason.is_empty(), "a skip must say why");
}

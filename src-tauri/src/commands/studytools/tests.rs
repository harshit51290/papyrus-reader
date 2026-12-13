//! Command-layer tests for the study-tools IPC surface.
//!
//! Every command is a two-line shell over a private function that takes
//! [`crate::database::Database`], so those inner functions are tested here
//! directly against an in-memory database — no Tauri runtime required.
//! Expected values are derived from the requirement, never from a run of the
//! code under test.

use super::*;
use crate::database::models::{
    AnnotationRect, CreateAnnotationParams, CreateDocumentParams, Document,
};
use crate::services::{annotations, library, notes};

fn new_db() -> Database {
    Database::open_in_memory().expect("in-memory database opens")
}

fn make_document(db: &Database, title: &str) -> Document {
    library::create(
        db,
        CreateDocumentParams {
            title: title.to_string(),
            author: "A. Reader".into(),
            path: format!("/{title}.pdf"),
            hash: format!("hash-{title}"),
            pages: 10,
            file_size: 100,
            cover_path: None,
            subject: None,
            keywords: None,
            creator: None,
            producer: None,
        },
    )
    .expect("document is created")
}

fn make_highlight(db: &Database, document_id: &str, page: i64, text: &str) {
    annotations::create(
        db,
        CreateAnnotationParams {
            document_id: document_id.to_string(),
            page_number: page,
            annotation_type: Some("highlight".into()),
            selected_text: text.to_string(),
            content: None,
            color: None,
            // An annotation is a mark on the page as well as text, so the
            // highlight is anchored like the reader's own ones are.
            rects: vec![AnnotationRect {
                x: 0.1,
                y: 0.1,
                w: 0.4,
                h: 0.02,
            }],
            rotation: None,
            tags: None,
            layer: None,
            geometry: None,
        },
    )
    .expect("highlight is created");
}

fn highlight_source(document_id: &str) -> ExerciseSource {
    ExerciseSource::Highlights {
        document_id: document_id.to_string(),
        page_number: None,
        label: "Biology".into(),
    }
}

// ── templates ────────────────────────────────────────────────────────────

#[test]
fn the_template_list_carries_the_shipped_shapes() {
    let templates = studytools_templates_inner().unwrap();

    let ids: Vec<&str> = templates.iter().map(|t| t.id.as_str()).collect();
    assert!(ids.contains(&"cornell"));
    assert!(ids.contains(&"sq3r"));

    let cornell = templates
        .iter()
        .find(|t| t.id == "cornell")
        .expect("the Cornell template is shipped");
    assert_eq!(
        cornell.sections.len(),
        3,
        "a cue column, notes and a summary"
    );
    for section in &cornell.sections {
        assert!(!section.hint.is_empty(), "{} has a hint", section.id);
    }
}

// ── exercises ────────────────────────────────────────────────────────────

#[test]
fn the_exercise_command_generates_questions_from_a_highlight() {
    let db = new_db();
    let document = make_document(&db, "Biology");
    make_highlight(
        &db,
        &document.id,
        3,
        "The mitochondria is the powerhouse of the cell and it makes ATP.",
    );

    let exercises = studytools_generate_exercises_inner(
        &db,
        highlight_source(&document.id),
        "fill_blank",
        Some(3),
    )
    .unwrap();

    assert_eq!(exercises.len(), 1, "one highlight, one question");
    assert_eq!(exercises[0].kind, ExerciseKind::FillBlank);
    assert!(exercises[0].prompt.contains("____"));
}

#[test]
fn an_unknown_exercise_kind_is_rejected_at_the_boundary() {
    let db = new_db();
    let err = studytools_generate_exercises_inner(
        &db,
        highlight_source("d1"),
        "multiple_choice",
        Some(3),
    )
    .unwrap_err()
    .to_string();

    assert!(
        err.starts_with("Invalid argument: "),
        "an unknown kind must be rejected, got: {err}"
    );
}

#[test]
fn asking_for_no_questions_is_rejected_at_the_boundary() {
    assert!(matches!(
        exercise_count(Some(0)),
        Err(crate::errors::AppError::InvalidArgument(_))
    ));
    assert_eq!(
        exercise_count(None).unwrap(),
        DEFAULT_EXERCISE_COUNT as usize
    );
    assert_eq!(
        exercise_count(Some(1_000)).unwrap(),
        studytools::MAX_EXERCISES,
        "the count is capped"
    );
}

// ── grading ──────────────────────────────────────────────────────────────

fn fill_blank_request() -> GradeRequest {
    GradeRequest::FillBlank {
        exercise: Exercise {
            id: "fb-1".into(),
            kind: ExerciseKind::FillBlank,
            prompt: "The ____ is the powerhouse of the cell.".into(),
            answer: "The Mitochondrion is the powerhouse of the cell.".into(),
            source: ExerciseSource::Note {
                note_id: "n1".into(),
                label: "Biology".into(),
            },
            blank_index: Some(1),
            accepted: Vec::new(),
        },
        answer: "Mitochondrion".into(),
    }
}

#[test]
fn the_grade_command_says_whether_the_word_was_right() {
    let result = studytools_grade_inner(&fill_blank_request()).unwrap();
    assert_eq!(
        result,
        GradeResult::FillBlank {
            correct: true,
            expected: "Mitochondrion".into(),
        }
    );
}

#[test]
fn the_grade_command_follows_the_answer_not_the_source_text() {
    let GradeRequest::FillBlank { exercise, .. } = fill_blank_request() else {
        panic!("the request is a fill-in-the-blank");
    };
    let wrong = GradeRequest::FillBlank {
        exercise,
        answer: "mitochondrion".into(),
    };

    let result = studytools_grade_inner(&wrong).unwrap();
    assert_eq!(
        result,
        GradeResult::FillBlank {
            correct: false,
            expected: "Mitochondrion".into(),
        }
    );
}

#[test]
fn a_matching_grade_is_a_fraction() {
    let request = GradeRequest::Matching {
        exercise: Exercise {
            id: "mt-1".into(),
            kind: ExerciseKind::Matching,
            prompt: "Match each term to its definition.".into(),
            answer: "a\tone\nb\ttwo".into(),
            source: ExerciseSource::Note {
                note_id: "n1".into(),
                label: "Biology".into(),
            },
            blank_index: None,
            accepted: Vec::new(),
        },
        answers: vec![("a".to_string(), "one".to_string())],
    };

    let result = studytools_grade_inner(&request).unwrap();
    assert_eq!(
        result,
        GradeResult::Matching {
            score: 0.5,
            correct_pairs: 1,
            total_pairs: 2,
        }
    );
}

// ── the focus log ────────────────────────────────────────────────────────

#[test]
fn the_focus_commands_record_and_read_back_a_session() {
    let db = new_db();

    let started = studytools_focus_start_inner(&db, Some(25)).unwrap();
    assert_eq!(started.planned_minutes, 25);
    assert!(started.ended_at.is_none());

    let finished = studytools_focus_finish_inner(&db, &started.id, 1_500, false).unwrap();
    assert_eq!(finished.focused_seconds, 1_500);

    let log = studytools_focus_log_inner(&db).unwrap();
    assert_eq!(log.len(), 1);
    assert_eq!(log[0].id, started.id);
}

#[test]
fn the_focus_command_defaults_to_a_pomodoro() {
    let db = new_db();
    let started = studytools_focus_start_inner(&db, None).unwrap();
    assert_eq!(started.planned_minutes, DEFAULT_PLANNED_MINUTES);
}

#[test]
fn finishing_a_focus_session_that_is_not_in_the_log_is_not_found() {
    let db = new_db();
    let err = studytools_focus_finish_inner(&db, "no-such-session", 60, false)
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Not found: "), "got: {err}");
}

// ── the practice exam ────────────────────────────────────────────────────

#[test]
fn the_practice_exam_command_builds_a_paper_with_a_rubric() {
    let db = new_db();
    let document = make_document(&db, "Biology");
    make_highlight(
        &db,
        &document.id,
        3,
        "The mitochondria is the powerhouse of the cell and it makes ATP.",
    );

    let exam =
        studytools_practice_exam_inner(&db, std::slice::from_ref(&document.id), Some(4)).unwrap();

    assert!(!exam.exercises.is_empty());
    assert_eq!(exam.rubric.len(), exam.exercises.len());
    let total: i64 = exam.rubric.iter().map(|row| row.points).sum();
    assert!(total > 0, "the rubric has to be summable");
}

#[test]
fn the_practice_exam_command_needs_a_document_that_exists() {
    let db = new_db();
    let err = studytools_practice_exam_inner(&db, &["no-such-document".into()], Some(4))
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Not found: "), "got: {err}");
}

// ── the literature matrix ────────────────────────────────────────────────

#[test]
fn the_matrix_command_returns_a_row_per_document() {
    let db = new_db();
    let biology = make_document(&db, "Biology");
    let chemistry = make_document(&db, "Chemistry");
    make_highlight(&db, &biology.id, 3, "Cells make ATP in the mitochondria.");
    notes::create(
        &db,
        notes::CreateNoteParams {
            title: "Energy".into(),
            body: "Mitochondria and respiration".into(),
            document_id: Some(biology.id.clone()),
            ..Default::default()
        },
    )
    .expect("note is created");

    let rows = studytools_literature_matrix_inner(&db, &[biology.id.clone(), chemistry.id.clone()])
        .unwrap();

    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].title, "Biology");
    assert!(rows[0].key_findings.contains("ATP"));
    assert_eq!(rows[1].title, "Chemistry");
    assert!(
        rows[1].key_findings.is_empty(),
        "a document with no marks says so"
    );
}

// ── the study plan ───────────────────────────────────────────────────────

#[test]
fn the_study_plan_command_spreads_the_sessions_over_the_days_left() {
    let exam = (chrono::Utc::now().date_naive() + chrono::Duration::days(6))
        .format("%Y-%m-%d")
        .to_string();

    let plan = studytools_study_plan_inner(&exam, 12, 30).unwrap();

    assert_eq!(plan.days_remaining, 6);
    assert_eq!(plan.days.len(), 6);
    assert_eq!(plan.sessions_per_day, 2);
    assert_eq!(plan.total_minutes, 360);
}

#[test]
fn the_study_plan_command_rejects_a_malformed_date() {
    let err = studytools_study_plan_inner("soon", 5, 25)
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Invalid argument: "), "got: {err}");
}

// ── the Quizlet import ───────────────────────────────────────────────────

#[test]
fn the_quizlet_command_reads_the_cards_and_explains_the_skips() {
    let report = studytools_quizlet_import_inner(
        "mitochondrion,the powerhouse\nno comma here\nribosome,the protein factory\n",
    )
    .unwrap();

    assert_eq!(report.imported, 2);
    assert_eq!(report.skipped, 1);
    assert_eq!(report.skips[0].line, 2);
    assert!(report.cards[0].front.starts_with("mitochondrion"));
}

// ── the calendar export ──────────────────────────────────────────────────

#[test]
fn the_calendar_command_writes_an_icalendar_file() {
    let ics = studytools_calendar_ics_inner(&[CalendarEvent {
        uid: "study-1".into(),
        start: "2026-10-21T09:00:00Z".into(),
        duration_minutes: 25,
        summary: "Biology, part 1\nand part 2".into(),
        description: "Study".into(),
    }])
    .unwrap();

    assert!(ics.starts_with("BEGIN:VCALENDAR"));
    assert!(ics.contains("SUMMARY:Biology\\, part 1\\nand part 2"));
    assert_eq!(ics.split("\r\n").count(), 13);
}

// ── the shuffle ──────────────────────────────────────────────────────────

#[test]
fn the_shuffle_command_is_reproducible_from_its_seed() {
    let ids: Vec<String> = (0..6).map(|n| format!("ex-{n}")).collect();

    let first = studytools_shuffle_inner(&ids, 11).unwrap();
    let second = studytools_shuffle_inner(&ids, 11).unwrap();

    assert_eq!(first, second, "the same seed is the same paper");
    assert_ne!(
        first, ids,
        "a shuffle that changes nothing is not a shuffle"
    );
}

#[test]
fn the_shuffle_command_keeps_every_exercise() {
    let ids: Vec<String> = (0..6).map(|n| format!("ex-{n}")).collect();
    let shuffled = studytools_shuffle_inner(&ids, 3).unwrap();

    let mut before = ids.clone();
    let mut after = shuffled.clone();
    before.sort();
    after.sort();
    assert_eq!(before, after);
}

#[test]
fn a_negative_seed_is_read_as_a_positive_one() {
    let ids: Vec<String> = (0..6).map(|n| format!("ex-{n}")).collect();
    assert_eq!(
        studytools_shuffle_inner(&ids, -1).unwrap(),
        studytools_shuffle_inner(&ids, (1i64 << 32) - 1).unwrap(),
        "the seed wraps into 32 bits"
    );
}

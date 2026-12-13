//! Study-tool commands: the templates, the exercises, the grading, the focus
//! log, the practice exam, the literature matrix, the study plan, the Quizlet
//! import, the calendar export and the shuffle (features 765, 768–794,
//! 797–805, 811, 816–818, 826, 827, 830).
//!
//! Thin shells over [`crate::services::studytools`]: validate, delegate, map
//! the error. Anything with a rule in it lives in the service, so every
//! command body below is a two-line shell over a private function that takes
//! [`crate::database::Database`] and can be unit-tested without a Tauri
//! runtime. See [`crate::commands::studytools::tests`].
//!
//! No caller string is interpolated into a command. The strings that name a
//! kind or a count are checked against a closed set before anything is
//! stored, and every other string is a bound parameter.

use std::str::FromStr;

use tauri::State;

use super::CmdResult;
use crate::database::Database;
use crate::errors::{message, AppResult};
use crate::services::studytools::{
    self, Assessment, CalendarEvent, Exercise, ExerciseKind, ExerciseSource, FocusSession,
    GradeRequest, GradeResult, ImportReport, MatrixRow, StudyPlan, StudyTemplate,
};
use crate::AppState;

/// The number of questions a request asks for when the caller names none.
const DEFAULT_EXERCISE_COUNT: i64 = 5;

/// The number of minutes a focus session plans when the caller names none.
const DEFAULT_PLANNED_MINUTES: i64 = studytools::DEFAULT_FOCUS_MINUTES;

/// Reads an exercise kind from the caller's string.
///
/// An unknown kind is rejected at the boundary: a panel that asked for a kind
/// the app does not have would be asking for a question shape that does not
/// exist, and defaulting to one would answer a different question.
fn exercise_kind(kind: &str) -> AppResult<ExerciseKind> {
    ExerciseKind::from_str(kind)
}

/// Reads a count from the caller's number.
///
/// A count of zero is rejected rather than clamped: "give me no questions" is
/// a request the panel should not make, and answering it with five would
/// hide the mistake.
fn exercise_count(count: Option<i64>) -> AppResult<usize> {
    let count = count.unwrap_or(DEFAULT_EXERCISE_COUNT);
    if count < 1 {
        return Err(crate::errors::AppError::InvalidArgument(
            "an exercise set needs at least one question".into(),
        ));
    }
    Ok(count.min(studytools::MAX_EXERCISES as i64) as usize)
}

/// Reads a seed from the caller's number.
///
/// The seed is 32 bits wide because that is the width the shuffle is defined
/// over: a seed that cannot be represented is not a different paper, it is
/// the same one.
fn shuffle_seed(seed: i64) -> u32 {
    seed.rem_euclid(1 << 32) as u32
}

// ── Templates (features 773–780) ─────────────────────────────────────────

/// The shipped study templates.
#[tauri::command]
pub fn studytools_templates() -> CmdResult<Vec<StudyTemplate>> {
    studytools_templates_inner().map_err(message)
}

fn studytools_templates_inner() -> AppResult<Vec<StudyTemplate>> {
    studytools::templates()
}

// ── Exercises (features 770, 771) ────────────────────────────────────────

/// Generates exercises from the reader's highlights, notes or saved words.
#[tauri::command]
pub fn studytools_generate_exercises(
    state: State<'_, AppState>,
    source: ExerciseSource,
    kind: String,
    count: Option<i64>,
) -> CmdResult<Vec<Exercise>> {
    studytools_generate_exercises_inner(&state.db, source, &kind, count).map_err(message)
}

fn studytools_generate_exercises_inner(
    db: &Database,
    source: ExerciseSource,
    kind: &str,
    count: Option<i64>,
) -> AppResult<Vec<Exercise>> {
    studytools::generate_exercises(db, &source, exercise_kind(kind)?, exercise_count(count)?)
}

// ── Grading (features 770, 771) ──────────────────────────────────────────

/// Grades an answer against an exercise.
#[tauri::command]
pub fn studytools_grade(request: GradeRequest) -> CmdResult<GradeResult> {
    studytools_grade_inner(&request).map_err(message)
}

fn studytools_grade_inner(request: &GradeRequest) -> AppResult<GradeResult> {
    studytools::grade(request)
}

// ── The focus log (features 789, 790, 791, 830) ──────────────────────────

/// Starts a focus session.
#[tauri::command]
pub fn studytools_focus_start(
    state: State<'_, AppState>,
    planned_minutes: Option<i64>,
) -> CmdResult<FocusSession> {
    studytools_focus_start_inner(&state.db, planned_minutes).map_err(message)
}

fn studytools_focus_start_inner(
    db: &Database,
    planned_minutes: Option<i64>,
) -> AppResult<FocusSession> {
    studytools::focus_session(db, planned_minutes.unwrap_or(DEFAULT_PLANNED_MINUTES))
}

/// Finishes a focus session.
#[tauri::command]
pub fn studytools_focus_finish(
    state: State<'_, AppState>,
    id: String,
    focused_seconds: i64,
    interrupted: bool,
) -> CmdResult<FocusSession> {
    studytools_focus_finish_inner(&state.db, &id, focused_seconds, interrupted).map_err(message)
}

fn studytools_focus_finish_inner(
    db: &Database,
    id: &str,
    focused_seconds: i64,
    interrupted: bool,
) -> AppResult<FocusSession> {
    studytools::finish_focus_session(db, id, focused_seconds, interrupted)
}

/// The focus log, newest first.
#[tauri::command]
pub fn studytools_focus_log(state: State<'_, AppState>) -> CmdResult<Vec<FocusSession>> {
    studytools_focus_log_inner(&state.db).map_err(message)
}

fn studytools_focus_log_inner(db: &Database) -> AppResult<Vec<FocusSession>> {
    studytools::focus_log(db)
}

// ── The practice exam (features 781, 782) ────────────────────────────────

/// Builds a practice exam from several documents.
#[tauri::command]
pub fn studytools_practice_exam(
    state: State<'_, AppState>,
    document_ids: Vec<String>,
    count: Option<i64>,
) -> CmdResult<Assessment> {
    studytools_practice_exam_inner(&state.db, &document_ids, count).map_err(message)
}

fn studytools_practice_exam_inner(
    db: &Database,
    document_ids: &[String],
    count: Option<i64>,
) -> AppResult<Assessment> {
    studytools::build_practice_exam(db, document_ids, exercise_count(count)?)
}

// ── The literature matrix (features 784, 785) ────────────────────────────

/// The rows of the literature review matrix for some documents.
#[tauri::command]
pub fn studytools_literature_matrix(
    state: State<'_, AppState>,
    document_ids: Vec<String>,
) -> CmdResult<Vec<MatrixRow>> {
    studytools_literature_matrix_inner(&state.db, &document_ids).map_err(message)
}

fn studytools_literature_matrix_inner(
    db: &Database,
    document_ids: &[String],
) -> AppResult<Vec<MatrixRow>> {
    studytools::literature_matrix(db, document_ids)
}

// ── The study plan (feature 811) ─────────────────────────────────────────

/// Works out a study plan from an exam date.
#[tauri::command]
pub fn studytools_study_plan(
    exam_date: String,
    sessions_available: i64,
    minutes_per_session: i64,
) -> CmdResult<StudyPlan> {
    studytools_study_plan_inner(&exam_date, sessions_available, minutes_per_session)
        .map_err(message)
}

fn studytools_study_plan_inner(
    exam_date: &str,
    sessions_available: i64,
    minutes_per_session: i64,
) -> AppResult<StudyPlan> {
    studytools::study_plan(exam_date, sessions_available, minutes_per_session)
}

// ── The Quizlet import (feature 816) ─────────────────────────────────────

/// Reads a Quizlet CSV export.
#[tauri::command]
pub fn studytools_quizlet_import(csv: String) -> CmdResult<ImportReport> {
    studytools_quizlet_import_inner(&csv).map_err(message)
}

fn studytools_quizlet_import_inner(csv: &str) -> AppResult<ImportReport> {
    studytools::quizlet_cards(csv)
}

// ── The calendar export (feature 802) ────────────────────────────────────

/// Writes calendar events as an iCalendar file.
#[tauri::command]
pub fn studytools_calendar_ics(events: Vec<CalendarEvent>) -> CmdResult<String> {
    studytools_calendar_ics_inner(&events).map_err(message)
}

fn studytools_calendar_ics_inner(events: &[CalendarEvent]) -> AppResult<String> {
    studytools::calendar_ics(events)
}

// ── The shuffle (feature 805) ────────────────────────────────────────────

/// Shuffles exercise identifiers with a seed.
#[tauri::command]
pub fn studytools_shuffle(exercise_ids: Vec<String>, seed: i64) -> CmdResult<Vec<String>> {
    studytools_shuffle_inner(&exercise_ids, seed).map_err(message)
}

fn studytools_shuffle_inner(exercise_ids: &[String], seed: i64) -> AppResult<Vec<String>> {
    studytools::shuffled(exercise_ids, shuffle_seed(seed))
}

#[cfg(test)]
mod tests;

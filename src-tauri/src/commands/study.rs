//! Study-suite commands: the due list, the streak, the heatmap, the weak
//! areas, the mastery estimate, the sessions, the goals, the weekly report and
//! the export (features 762, 766, 767, 806–810, 812–815).
//!
//! Thin shells over [`crate::services::study`]: validate, delegate, map the
//! error. Anything with a rule in it lives in the service, so every command
//! body below is a two-line shell over a private function that takes
//! [`crate::database::Database`] and can be unit-tested without a Tauri
//! runtime. See [`crate::commands::study::tests`].
//!
//! No caller string is interpolated into a command. The only strings that
//! reach SQL are bound parameters, and the strings that name a period are
//! matched against a closed set before anything is stored.

use std::collections::BTreeMap;
use std::str::FromStr;

use tauri::State;

use super::CmdResult;
use crate::database::Database;
use crate::errors::{message, AppResult};
use crate::services::study::{
    self, DueSummary, GoalPeriod, GoalProgress, ImportReport, MasteryEstimate, SessionParams,
    Streak, StudyGoal, StudySession, WeakArea, WeeklyReport,
};
use crate::AppState;

/// The most rows any listing command returns, whatever the caller asks for.
///
/// A caller asking for ten million rows must not be answered with ten million
/// rows.
pub const MAX_LIST_LIMIT: i64 = 1000;

/// The limit used when the caller omits one.
const DEFAULT_LIST_LIMIT: i64 = 50;

/// The heatmap window used when the caller omits one: twelve weeks.
const DEFAULT_HEATMAP_DAYS: u32 = 84;

/// Normalises a caller limit into `[1, MAX_LIST_LIMIT]`.
fn ceiling_limit(limit: Option<i64>) -> i64 {
    limit.unwrap_or(DEFAULT_LIST_LIMIT).clamp(1, MAX_LIST_LIMIT)
}

/// Reads a goal period from the caller's string.
///
/// An unknown period is rejected at the boundary: a goal stored under a period
/// no query knows how to measure would sit in the database forever, showing
/// up in no progress read.
fn goal_period(period: &str) -> AppResult<GoalPeriod> {
    GoalPeriod::from_str(period)
}

// ── Due list (feature 762) ───────────────────────────────────────────────

/// What is due now and what is due today, broken down per deck.
///
/// `deck_id` of `None` covers every deck.
#[tauri::command]
pub fn study_due_today(
    state: State<'_, AppState>,
    deck_id: Option<String>,
) -> CmdResult<DueSummary> {
    study_due_today_inner(&state.db, deck_id.as_deref()).map_err(message)
}

fn study_due_today_inner(db: &Database, deck_id: Option<&str>) -> AppResult<DueSummary> {
    study::due_today(db, deck_id)
}

// ── Streak (feature 767) ─────────────────────────────────────────────────

/// The reader's study streak: the current run of days, the longest run, and
/// every day studied.
#[tauri::command]
pub fn study_streak(state: State<'_, AppState>) -> CmdResult<Streak> {
    study_streak_inner(&state.db).map_err(message)
}

fn study_streak_inner(db: &Database) -> AppResult<Streak> {
    study::streak(db)
}

// ── Heatmap (feature 808) ────────────────────────────────────────────────

/// The per-day review counts for the last `days` days.
///
/// Every day in the window is present, including the days with no reviews.
#[tauri::command]
pub fn study_heatmap(
    state: State<'_, AppState>,
    days: Option<u32>,
) -> CmdResult<BTreeMap<String, u32>> {
    study_heatmap_inner(&state.db, days.unwrap_or(DEFAULT_HEATMAP_DAYS)).map_err(message)
}

fn study_heatmap_inner(db: &Database, days: u32) -> AppResult<BTreeMap<String, u32>> {
    study::heatmap(db, days)
}

// ── Weak areas (feature 810) ─────────────────────────────────────────────

/// The cards the reader is struggling with, worst first.
#[tauri::command]
pub fn study_weak_areas(
    state: State<'_, AppState>,
    deck_id: Option<String>,
    limit: Option<i64>,
) -> CmdResult<Vec<WeakArea>> {
    study_weak_areas_inner(&state.db, deck_id.as_deref(), ceiling_limit(limit)).map_err(message)
}

fn study_weak_areas_inner(
    db: &Database,
    deck_id: Option<&str>,
    limit: i64,
) -> AppResult<Vec<WeakArea>> {
    study::weak_areas(db, deck_id, limit.max(0) as usize)
}

// ── Mastery (feature 809) ────────────────────────────────────────────────

/// How long a deck still needs before every card in it is mature.
#[tauri::command]
pub fn study_mastery_estimate(
    state: State<'_, AppState>,
    deck_id: String,
) -> CmdResult<MasteryEstimate> {
    study_mastery_estimate_inner(&state.db, &deck_id).map_err(message)
}

fn study_mastery_estimate_inner(db: &Database, deck_id: &str) -> AppResult<MasteryEstimate> {
    study::mastery_estimate(db, deck_id)
}

// ── Sessions (feature 766) ───────────────────────────────────────────────

/// Starts a study session, or updates the one already running.
#[tauri::command]
pub fn study_record_session(
    state: State<'_, AppState>,
    params: SessionParams,
) -> CmdResult<StudySession> {
    study_record_session_inner(&state.db, params).map_err(message)
}

fn study_record_session_inner(db: &Database, params: SessionParams) -> AppResult<StudySession> {
    study::record_session(db, params)
}

/// The reader's sessions, newest first.
#[tauri::command]
pub fn study_list_sessions(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> CmdResult<Vec<StudySession>> {
    study_list_sessions_inner(&state.db, ceiling_limit(limit)).map_err(message)
}

fn study_list_sessions_inner(db: &Database, limit: i64) -> AppResult<Vec<StudySession>> {
    study::list_sessions(db, limit)
}

// ── Goals (features 812, 813) ────────────────────────────────────────────

/// Sets the goal for a period, replacing the previous one.
#[tauri::command]
pub fn study_set_goal(
    state: State<'_, AppState>,
    period: String,
    target_cards: u32,
    target_minutes: u32,
) -> CmdResult<StudyGoal> {
    study_set_goal_inner(&state.db, &period, target_cards, target_minutes).map_err(message)
}

fn study_set_goal_inner(
    db: &Database,
    period: &str,
    target_cards: u32,
    target_minutes: u32,
) -> AppResult<StudyGoal> {
    study::set_goal(db, goal_period(period)?, target_cards, target_minutes)
}

/// How far the reader has got towards a goal in a period.
#[tauri::command]
pub fn study_goal_progress(state: State<'_, AppState>, period: String) -> CmdResult<GoalProgress> {
    study_goal_progress_inner(&state.db, &period).map_err(message)
}

fn study_goal_progress_inner(db: &Database, period: &str) -> AppResult<GoalProgress> {
    study::goal_progress(db, goal_period(period)?)
}

// ── Weekly report (feature 813) ──────────────────────────────────────────

/// The reader's last seven days: cards reviewed, minutes studied, the daily
/// breakdown, the streak and the weakest deck.
#[tauri::command]
pub fn study_weekly_report(state: State<'_, AppState>) -> CmdResult<WeeklyReport> {
    study_weekly_report_inner(&state.db).map_err(message)
}

fn study_weekly_report_inner(db: &Database) -> AppResult<WeeklyReport> {
    study::weekly_report(db)
}

// ── Export and import (features 814, 815) ────────────────────────────────

/// Everything the reader has studied, as one JSON document.
#[tauri::command]
pub fn study_export_data(state: State<'_, AppState>) -> CmdResult<String> {
    study_export_data_inner(&state.db).map_err(message)
}

fn study_export_data_inner(db: &Database) -> AppResult<String> {
    study::export_study_data(db)
}

/// Imports an Anki TSV file and reports how many cards landed and why the
/// rest did not.
#[tauri::command]
pub fn study_import_anki(state: State<'_, AppState>, tsv: String) -> CmdResult<ImportReport> {
    study_import_anki_inner(&state.db, &tsv).map_err(message)
}

fn study_import_anki_inner(db: &Database, tsv: &str) -> AppResult<ImportReport> {
    study::import_anki_report(db, tsv)
}

#[cfg(test)]
mod tests;

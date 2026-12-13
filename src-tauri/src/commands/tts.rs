//! Narration commands — read-aloud (features 258, 259, 261, 262, 277–280,
//! 296, 300–302, 305, 347, 348) and the narration surface around it
//! (features 272, 303–331, 349, 350, 355–357, 360).
//!
//! Thin shells over [`crate::services::tts`], exactly as the annotation commands
//! are over `services::annotations`. Every one of them is `async`: Tauri runs
//! async commands on its async runtime rather than on the window thread, which
//! is what keeps a two-second synthesis off the thread that is painting the
//! highlight that goes with it.
//!
//! The bodies contain no `.await`. That is deliberate rather than incidental —
//! it is what guarantees no lock guard in the service layer is held across a
//! suspension point, which is the deadlock this shape exists to prevent.
//!
//! Every command here is a two-line shell over a private `*_inner` function
//! that takes a [`crate::database::Database`], so the whole surface can be
//! exercised without a Tauri runtime. See `commands/tts/tests.rs`.

use std::path::PathBuf;

use tauri::State;

use crate::commands::CmdResult;
use crate::database::models::{EngineInfo, NarrationCacheStats, NarrationPage, NarrationStatus};
use crate::database::Database;
use crate::errors::{message, AppError, AppResult};
use crate::services::tts::{
    self, ExportJob, ExportPlan, ExportResult, HistoryEntry, ImportReport, PronunciationRule,
    SelfTest,
};
use crate::tts::runtime;
use crate::AppState;

/// Loads a document for narration and positions it at `page` (feature 271:
/// the reader's current page).
///
/// Supplying text does not start playback; the reader presses play. Returns the
/// status immediately so the dock can render before any audio exists.
#[tauri::command]
pub async fn tts_open(
    state: State<'_, AppState>,
    document_id: String,
    page: i64,
    text: String,
) -> CmdResult<NarrationStatus> {
    tts::open(&state.db, runtime(), &document_id, page, &text).map_err(message)
}

/// Extends the page window (features 277, 300).
///
/// Called as the reader approaches the end of the window, so a page turn does not
/// outrun the text the backend holds.
#[tauri::command]
pub async fn tts_supply_pages(
    state: State<'_, AppState>,
    document_id: String,
    pages: Vec<NarrationPage>,
) -> CmdResult<NarrationStatus> {
    tts::supply_pages(&state.db, runtime(), &document_id, &pages).map_err(message)
}

/// Starts or resumes playback (features 251, 253, 261, 262).
#[tauri::command]
pub async fn tts_play(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<NarrationStatus> {
    tts::play(&state.db, runtime(), &document_id).map_err(message)
}

/// Suspends playback, keeping the queue so a resume is instant (features 252, 302).
#[tauri::command]
pub async fn tts_pause(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<NarrationStatus> {
    tts::pause(&state.db, runtime(), &document_id).map_err(message)
}

/// Stops and discards everything queued (feature 254).
#[tauri::command]
pub async fn tts_stop(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<NarrationStatus> {
    tts::stop(&state.db, runtime(), &document_id).map_err(message)
}

/// Sets the playback rate, 0.5 to 3.0 (features 261, 262).
///
/// Snapped to the nearest 0.05 and clamped to the range rather than rejected, so
/// a slider dragged past its end gives the end.
#[tauri::command]
pub async fn tts_set_speed(
    state: State<'_, AppState>,
    document_id: String,
    speed: f64,
) -> CmdResult<NarrationStatus> {
    tts::set_speed(&state.db, runtime(), &document_id, speed).map_err(message)
}

/// Skips forward (positive) or backward (negative) by sentences (258, 259).
#[tauri::command]
pub async fn tts_skip(
    state: State<'_, AppState>,
    document_id: String,
    delta: i64,
) -> CmdResult<NarrationStatus> {
    tts::skip(&state.db, runtime(), &document_id, delta).map_err(message)
}

/// Moves to one sentence — click-to-read, and the catch-up on resume (302).
#[tauri::command]
pub async fn tts_seek_utterance(
    state: State<'_, AppState>,
    document_id: String,
    page: i64,
    utterance_index: u32,
) -> CmdResult<NarrationStatus> {
    tts::seek(&state.db, runtime(), &document_id, page, utterance_index).map_err(message)
}

/// What the dock renders, and what scroll-following watches.
///
/// Also the only place the playhead advances, so the highlight moves with the
/// voice rather than with a timer.
#[tauri::command]
pub async fn tts_status(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<NarrationStatus> {
    tts::status(&state.db, runtime(), &document_id).map_err(message)
}

/// Whether the page is following the voice (features 300, 301).
#[tauri::command]
pub async fn tts_is_following() -> CmdResult<bool> {
    Ok(tts::is_following(runtime()))
}

/// What the speech engine is, and whether it can run (features 347, 348).
///
/// Returns a reason rather than an error: read-aloud being unavailable is a
/// state the dock renders, not a failure the caller has to catch.
#[tauri::command]
pub async fn tts_engine_info() -> CmdResult<EngineInfo> {
    Ok(tts::ensure_engine(runtime()))
}

/// The on-disk chunk cache's accounting (features 279, 280).
#[tauri::command]
pub async fn tts_cache_stats(state: State<'_, AppState>) -> CmdResult<NarrationCacheStats> {
    tts::cache_stats(&state.db).map_err(message)
}

/// Empties the chunk cache, returning how many sentences were dropped (280, 281).
#[tauri::command]
pub async fn tts_clear_cache(state: State<'_, AppState>) -> CmdResult<usize> {
    tts::clear_cache(&state.db).map_err(message)
}

/// Reads the reader's selection aloud (feature 272).
///
/// The selection is narrated on its own, and the page highlight is dropped
/// rather than misapplied: a span inside the selection is not a span inside
/// the page.
#[tauri::command]
pub async fn tts_read_selection(
    state: State<'_, AppState>,
    document_id: String,
    page: i64,
    text: String,
) -> CmdResult<NarrationStatus> {
    tts::read_selection(&state.db, runtime(), &document_id, page, &text).map_err(message)
}

/// Writes the narration to a file (features 321–325, 327, 328, 330).
///
/// The format in the plan decides the writer: a WAV is written here, and the
/// compressed formats go through the encoder. A machine with no encoder gets
/// the *unavailable* result naming what is missing, which is an outcome
/// rather than a failure.
#[tauri::command]
pub async fn tts_export(
    state: State<'_, AppState>,
    document_id: String,
    plan: ExportPlan,
    output: String,
) -> CmdResult<ExportResult> {
    export_inner(&state.db, &document_id, &plan, &output).map_err(message)
}

/// The sentences of a page, as the narrator will read them.
///
/// The panel's queue has to agree with the voice about which sentence is
/// number three, so the segmentation comes from here rather than from a
/// second copy in the browser.
#[tauri::command]
pub async fn tts_segment(
    document_id: String,
    page: i64,
    text: String,
) -> CmdResult<Vec<tts::NarrationSegment>> {
    tts::segment_page(&document_id, page, &text).map_err(message)
}

/// The jobs waiting to be exported (feature 329).
#[tauri::command]
pub async fn tts_export_queue(state: State<'_, AppState>) -> CmdResult<Vec<ExportJob>> {
    export_queue_inner(&state.db).map_err(message)
}

/// Adds a job to the export queue (features 326, 329).
///
/// The whole queue comes back, because a queue panel shows the queue rather
/// than the one thing that changed.
#[tauri::command]
pub async fn tts_enqueue_export(
    state: State<'_, AppState>,
    job: ExportJob,
) -> CmdResult<Vec<ExportJob>> {
    enqueue_export_inner(&state.db, job).map_err(message)
}

/// The document's chapters, from its own outline (features 324, 327).
#[tauri::command]
pub async fn tts_chapters(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<Vec<tts::ChapterRange>> {
    chapters_inner(&state.db, &document_id).map_err(message)
}

/// What the reader has listened to, newest first (feature 360).
#[tauri::command]
pub async fn tts_history(
    state: State<'_, AppState>,
    document_id: String,
    limit: usize,
) -> CmdResult<Vec<HistoryEntry>> {
    history_inner(&state.db, &document_id, limit).map_err(message)
}

/// The engine's self-test and its latency (features 349, 350).
#[tauri::command]
pub async fn tts_self_test(state: State<'_, AppState>) -> CmdResult<SelfTest> {
    self_test_inner(&state.db).map_err(message)
}

/// Every pronunciation rule the reader has written (feature 309).
#[tauri::command]
pub async fn tts_pronunciation_rules(
    state: State<'_, AppState>,
) -> CmdResult<Vec<PronunciationRule>> {
    pronunciation_rules_inner(&state.db).map_err(message)
}

/// Adds a pronunciation rule, or replaces the one with the same id (309).
#[tauri::command]
pub async fn tts_add_pronunciation_rule(
    state: State<'_, AppState>,
    rule: PronunciationRule,
) -> CmdResult<PronunciationRule> {
    add_pronunciation_rule_inner(&state.db, rule).map_err(message)
}

/// Removes a pronunciation rule (features 309, 310).
#[tauri::command]
pub async fn tts_remove_pronunciation_rule(
    state: State<'_, AppState>,
    id: String,
) -> CmdResult<bool> {
    remove_pronunciation_rule_inner(&state.db, &id).map_err(message)
}

/// The pronunciation rules as JSON, for the reader to keep a copy of (310).
#[tauri::command]
pub async fn tts_export_pronunciation_rules(state: State<'_, AppState>) -> CmdResult<String> {
    export_pronunciation_rules_inner(&state.db).map_err(message)
}

/// Reads a set of pronunciation rules from JSON and adds them (feature 310).
#[tauri::command]
pub async fn tts_import_pronunciation_rules(
    state: State<'_, AppState>,
    json: String,
) -> CmdResult<ImportReport> {
    import_pronunciation_rules_inner(&state.db, &json).map_err(message)
}

// ── The inner functions ────────────────────────────────────────────────

/// Checks that a caller gave a path to write to.
///
/// The path is data, not a command: it is never handed to a shell, and the
/// encoder receives it in its argument list. What it does get is a check that
/// it is a path at all, because an empty string would otherwise become the
/// current directory.
fn require_output_path(path: &str) -> AppResult<PathBuf> {
    if path.trim().is_empty() {
        return Err(AppError::InvalidArgument(
            "an output path is required".into(),
        ));
    }
    Ok(PathBuf::from(path))
}

/// Writes the narration to a file.
fn export_inner(
    db: &Database,
    document_id: &str,
    plan: &ExportPlan,
    output: &str,
) -> AppResult<ExportResult> {
    let output = require_output_path(output)?;
    if let Some(parent) = output.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }
    if plan.format == tts::ExportFormat::Wav {
        tts::export_wav(db, document_id, plan, &output)
    } else {
        tts::export_with_ffmpeg(db, document_id, plan, &output)
    }
}

/// The export queue.
fn export_queue_inner(db: &Database) -> AppResult<Vec<ExportJob>> {
    tts::export_queue(db)
}

/// Adds a job to the export queue.
fn enqueue_export_inner(db: &Database, job: ExportJob) -> AppResult<Vec<ExportJob>> {
    tts::enqueue_export(db, job)?;
    tts::export_queue(db)
}

/// The document's chapters.
fn chapters_inner(db: &Database, document_id: &str) -> AppResult<Vec<tts::ChapterRange>> {
    tts::chapter_ranges(db, document_id)
}

/// The narration history.
fn history_inner(db: &Database, document_id: &str, limit: usize) -> AppResult<Vec<HistoryEntry>> {
    tts::narration_history(db, document_id, limit)
}

/// The engine's self-test.
fn self_test_inner(db: &Database) -> AppResult<SelfTest> {
    tts::engine_self_test(db)
}

/// The pronunciation rules.
fn pronunciation_rules_inner(db: &Database) -> AppResult<Vec<PronunciationRule>> {
    tts::pronunciation_rules(db)
}

/// Adds a pronunciation rule.
fn add_pronunciation_rule_inner(
    db: &Database,
    rule: PronunciationRule,
) -> AppResult<PronunciationRule> {
    tts::add_pronunciation_rule(db, rule)
}

/// Removes a pronunciation rule.
fn remove_pronunciation_rule_inner(db: &Database, id: &str) -> AppResult<bool> {
    tts::remove_pronunciation_rule(db, id)
}

/// The pronunciation rules as JSON.
fn export_pronunciation_rules_inner(db: &Database) -> AppResult<String> {
    tts::export_narration_rules(db)
}

/// Reads a set of pronunciation rules from JSON.
fn import_pronunciation_rules_inner(db: &Database, json: &str) -> AppResult<ImportReport> {
    tts::import_narration_rules(db, json)
}

#[cfg(test)]
mod tests;

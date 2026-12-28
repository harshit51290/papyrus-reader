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

use tauri::{AppHandle, Emitter, State};

use crate::commands::CmdResult;
use crate::database::models::{EngineInfo, NarrationCacheStats, NarrationPage, NarrationStatus};
use crate::database::Database;
use crate::errors::{message, AppError, AppResult};
use crate::services::tts::{
    self, ExportJob, ExportPlan, ExportResult, HistoryEntry, ImportReport, PronunciationRule,
    SelfTest, VoiceCatalog,
};
use crate::tts::runtime;
use crate::AppState;

/// Runs synchronous blocking TTS/ONNX/eSpeak/ffmpeg/IO work off the async executor.
async fn run_blocking<T, F>(work: F) -> CmdResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> AppResult<T> + Send + 'static,
{
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| {
            message(AppError::Other(format!(
                "narration worker stopped unexpectedly: {e}"
            )))
        })?
        .map_err(message)
}

/// Loads a document for narration and positions it at `page` (feature 271).
#[tauri::command]
pub async fn tts_open(
    state: State<'_, AppState>,
    document_id: String,
    page: i64,
    text: String,
) -> CmdResult<NarrationStatus> {
    let db = state.db.clone();
    run_blocking(move || tts::open(&db, runtime(), &document_id, page, &text)).await
}

/// Extends the page window (features 277, 300).
#[tauri::command]
pub async fn tts_supply_pages(
    state: State<'_, AppState>,
    document_id: String,
    pages: Vec<NarrationPage>,
) -> CmdResult<NarrationStatus> {
    let db = state.db.clone();
    run_blocking(move || tts::supply_pages(&db, runtime(), &document_id, &pages)).await
}

/// Starts or resumes playback (features 251, 253, 261, 262).
#[tauri::command]
pub async fn tts_play(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<NarrationStatus> {
    let db = state.db.clone();
    run_blocking(move || tts::play(&db, runtime(), &document_id)).await
}

/// Suspends playback, keeping the queue so a resume is instant (features 252, 302).
#[tauri::command]
pub async fn tts_pause(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<NarrationStatus> {
    let db = state.db.clone();
    run_blocking(move || tts::pause(&db, runtime(), &document_id)).await
}

/// Stops and discards everything queued (feature 254).
#[tauri::command]
pub async fn tts_stop(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<NarrationStatus> {
    let db = state.db.clone();
    run_blocking(move || tts::stop(&db, runtime(), &document_id)).await
}

/// Sets the playback rate, 0.5 to 3.0 (features 261, 262).
#[tauri::command]
pub async fn tts_set_speed(
    state: State<'_, AppState>,
    document_id: String,
    speed: f64,
) -> CmdResult<NarrationStatus> {
    let db = state.db.clone();
    run_blocking(move || tts::set_speed(&db, runtime(), &document_id, speed)).await
}

/// Skips forward (positive) or backward (negative) by sentences (258, 259).
#[tauri::command]
pub async fn tts_skip(
    state: State<'_, AppState>,
    document_id: String,
    delta: i64,
) -> CmdResult<NarrationStatus> {
    let db = state.db.clone();
    run_blocking(move || tts::skip(&db, runtime(), &document_id, delta)).await
}

/// Moves to one sentence — click-to-read, and the catch-up on resume (302).
#[tauri::command]
pub async fn tts_seek_utterance(
    state: State<'_, AppState>,
    document_id: String,
    page: i64,
    utterance_index: u32,
) -> CmdResult<NarrationStatus> {
    let db = state.db.clone();
    run_blocking(move || tts::seek(&db, runtime(), &document_id, page, utterance_index)).await
}

/// What the dock renders, and what scroll-following watches.
#[tauri::command]
pub async fn tts_status(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<NarrationStatus> {
    let db = state.db.clone();
    run_blocking(move || tts::status(&db, runtime(), &document_id)).await
}

/// Whether the page is following the voice (features 300, 301).
#[tauri::command]
pub async fn tts_is_following() -> CmdResult<bool> {
    Ok(tts::is_following(runtime()))
}

/// What the speech engine is, and whether it can run (features 347, 348).
#[tauri::command]
pub async fn tts_engine_info() -> CmdResult<EngineInfo> {
    run_blocking(|| Ok(tts::ensure_engine(runtime()))).await
}

/// Lists Paradee 8M v1.2 voices plus installed Kokoro voices and engine status.
#[tauri::command]
pub async fn tts_list_voices(
    state: State<'_, AppState>,
    document_id: Option<String>,
) -> CmdResult<VoiceCatalog> {
    let db = state.db.clone();
    run_blocking(move || tts::list_voices(&db, runtime(), document_id.as_deref())).await
}

/// Validates and persists the active narration voice globally or per document.
#[tauri::command]
pub async fn tts_set_voice(
    state: State<'_, AppState>,
    voice: String,
    document_id: Option<String>,
) -> CmdResult<String> {
    let db = state.db.clone();
    run_blocking(move || tts::set_voice(&db, runtime(), &voice, document_id.as_deref())).await
}

/// Downloads and verifies Paradee 8M v1.2 into `<resolve_data_dir()>/voices/paradee/`,
/// then clears cached backend errors and reloads Paradee.
#[tauri::command]
pub async fn tts_install_paradee(app: AppHandle) -> CmdResult<String> {
    let emit = app.clone();
    run_blocking(move || {
        let report = crate::services::model_store::install_paradee(move |progress| {
            let _ = emit.emit(crate::commands::model_store::PROGRESS_EVENT, progress);
        })?;
        if report.cancelled {
            return Err(AppError::Tts("Paradee download was cancelled".into()));
        }
        runtime().reset_backend();
        let data_dir = crate::services::system::resolve_data_dir();
        let backend = runtime().ensure_backend(&data_dir)?;
        Ok(backend.info().backend)
    })
    .await
}

/// Synthesizes and plays a single word using the active backend and voice (feature 387 fallback).
#[tauri::command]
pub async fn tts_speak_word(
    state: State<'_, AppState>,
    word: String,
    voice: Option<String>,
) -> CmdResult<bool> {
    let db = state.db.clone();
    run_blocking(move || tts::speak_word(&db, runtime(), &word, voice.as_deref())).await
}

/// The on-disk chunk cache's accounting (features 279, 280).
#[tauri::command]
pub async fn tts_cache_stats(state: State<'_, AppState>) -> CmdResult<NarrationCacheStats> {
    let db = state.db.clone();
    run_blocking(move || tts::cache_stats(&db)).await
}

/// Empties the chunk cache, returning how many sentences were dropped (280, 281).
#[tauri::command]
pub async fn tts_clear_cache(state: State<'_, AppState>) -> CmdResult<usize> {
    let db = state.db.clone();
    run_blocking(move || tts::clear_cache(&db)).await
}

/// Reads the reader's selection aloud (feature 272).
#[tauri::command]
pub async fn tts_read_selection(
    state: State<'_, AppState>,
    document_id: String,
    page: i64,
    text: String,
) -> CmdResult<NarrationStatus> {
    let db = state.db.clone();
    run_blocking(move || tts::read_selection(&db, runtime(), &document_id, page, &text)).await
}

/// Writes the narration to a file (features 321–325, 327, 328, 330).
#[tauri::command]
pub async fn tts_export(
    state: State<'_, AppState>,
    document_id: String,
    plan: ExportPlan,
    output: String,
) -> CmdResult<ExportResult> {
    let db = state.db.clone();
    run_blocking(move || export_inner(&db, &document_id, &plan, &output)).await
}

/// The sentences of a page, as the narrator will read them.
#[tauri::command]
pub async fn tts_segment(
    document_id: String,
    page: i64,
    text: String,
) -> CmdResult<Vec<tts::NarrationSegment>> {
    run_blocking(move || tts::segment_page(&document_id, page, &text)).await
}

/// The jobs waiting to be exported (feature 329).
#[tauri::command]
pub async fn tts_export_queue(state: State<'_, AppState>) -> CmdResult<Vec<ExportJob>> {
    let db = state.db.clone();
    run_blocking(move || export_queue_inner(&db)).await
}

/// Adds a job to the export queue (features 326, 329).
#[tauri::command]
pub async fn tts_enqueue_export(
    state: State<'_, AppState>,
    job: ExportJob,
) -> CmdResult<Vec<ExportJob>> {
    let db = state.db.clone();
    run_blocking(move || enqueue_export_inner(&db, job)).await
}

/// The document's chapters, from its own outline (features 324, 327).
#[tauri::command]
pub async fn tts_chapters(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<Vec<tts::ChapterRange>> {
    let db = state.db.clone();
    run_blocking(move || chapters_inner(&db, &document_id)).await
}

/// What the reader has listened to, newest first (feature 360).
#[tauri::command]
pub async fn tts_history(
    state: State<'_, AppState>,
    document_id: String,
    limit: usize,
) -> CmdResult<Vec<HistoryEntry>> {
    let db = state.db.clone();
    run_blocking(move || history_inner(&db, &document_id, limit)).await
}

/// The engine's self-test and its latency (features 349, 350).
#[tauri::command]
pub async fn tts_self_test(state: State<'_, AppState>) -> CmdResult<SelfTest> {
    let db = state.db.clone();
    run_blocking(move || self_test_inner(&db)).await
}

/// Every pronunciation rule the reader has written (feature 309).
#[tauri::command]
pub async fn tts_pronunciation_rules(
    state: State<'_, AppState>,
) -> CmdResult<Vec<PronunciationRule>> {
    let db = state.db.clone();
    run_blocking(move || pronunciation_rules_inner(&db)).await
}

/// Adds a pronunciation rule, or replaces the one with the same id (309).
#[tauri::command]
pub async fn tts_add_pronunciation_rule(
    state: State<'_, AppState>,
    rule: PronunciationRule,
) -> CmdResult<PronunciationRule> {
    let db = state.db.clone();
    run_blocking(move || add_pronunciation_rule_inner(&db, rule)).await
}

/// Removes a pronunciation rule (features 309, 310).
#[tauri::command]
pub async fn tts_remove_pronunciation_rule(
    state: State<'_, AppState>,
    id: String,
) -> CmdResult<bool> {
    let db = state.db.clone();
    run_blocking(move || remove_pronunciation_rule_inner(&db, &id)).await
}

/// The pronunciation rules as JSON, for the reader to keep a copy of (310).
#[tauri::command]
pub async fn tts_export_pronunciation_rules(state: State<'_, AppState>) -> CmdResult<String> {
    let db = state.db.clone();
    run_blocking(move || export_pronunciation_rules_inner(&db)).await
}

/// Reads a set of pronunciation rules from JSON and adds them (feature 310).
#[tauri::command]
pub async fn tts_import_pronunciation_rules(
    state: State<'_, AppState>,
    json: String,
) -> CmdResult<ImportReport> {
    let db = state.db.clone();
    run_blocking(move || import_pronunciation_rules_inner(&db, &json)).await
}

// ── The inner functions ────────────────────────────────────────────────

/// Checks that a caller gave a safe non-empty path to write to.
fn require_output_path(path: &str) -> AppResult<PathBuf> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument(
            "an output path is required".into(),
        ));
    }
    if trimmed.contains('\0') {
        return Err(AppError::InvalidArgument(
            "an output path cannot contain a null byte".into(),
        ));
    }
    let pb = PathBuf::from(trimmed);
    if pb
        .components()
        .any(|c| c == std::path::Component::ParentDir)
    {
        return Err(AppError::InvalidArgument(
            "an output path cannot contain '..'".into(),
        ));
    }
    if is_windows_drive_relative(trimmed) {
        return Err(AppError::InvalidArgument(
            "a drive-relative output path is not allowed".into(),
        ));
    }
    Ok(pb)
}

fn is_windows_drive_relative(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() >= 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && !matches!(bytes.get(2), Some(b'\\') | Some(b'/'))
}

/// Writes the narration to a file.
fn export_inner(
    db: &Database,
    document_id: &str,
    plan: &ExportPlan,
    output: &str,
) -> AppResult<ExportResult> {
    let output = require_output_path(output)?;
    let mut plan = plan.clone();
    if let Some(cover) = plan
        .cover_path
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
    {
        let cover_path = require_output_path(cover)?;
        plan.cover_path = Some(cover_path.to_string_lossy().into_owned());
    }
    if let Some(parent) = output.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }
    if plan.format == tts::ExportFormat::Wav {
        tts::export_wav(db, document_id, &plan, &output)
    } else {
        tts::export_with_ffmpeg(db, document_id, &plan, &output)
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

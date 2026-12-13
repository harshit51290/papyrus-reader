//! Insight commands — local document intelligence.
//!
//! Thin shells over [`crate::services::insight`]: validate, delegate, map
//! the error. Anything with a rule in it lives in the service, so every
//! command body below is a two-line shell over a private function that takes
//! [`crate::database::Database`] and can be unit-tested without a Tauri
//! runtime. See [`crate::commands::insight::tests`].
//!
//! The boundary is where the caller's strings are checked. `document_id` must
//! name a document, `length` must be one of three keywords, and every limit
//! is clamped into a range the service can honour. Nothing a caller sends is
//! interpolated into anything.

use tauri::State;

use super::CmdResult;
use crate::database::Database;
use crate::errors::{message, AppError, AppResult};
use crate::services::insight::{self, Insight, SummaryLength};
use crate::AppState;

// ── Limits ─────────────────────────────────────────────────────────────

/// The most rows any listing command returns, whatever the caller asks for.
pub const MAX_INSIGHT_LIMIT: i64 = 200;

/// The default number of key terms.
const DEFAULT_TERM_LIMIT: i64 = 12;

/// The default number of glossary entries.
const DEFAULT_GLOSSARY_LIMIT: i64 = 20;

/// The default number of suggested highlights.
const DEFAULT_HIGHLIGHT_LIMIT: i64 = 12;

/// The default number of difficult words.
const DEFAULT_DIFFICULT_LIMIT: i64 = 25;

/// The default number of quiz questions.
const DEFAULT_QUIZ_COUNT: i64 = 10;

/// Normalises a caller limit into `[1, MAX_INSIGHT_LIMIT]`.
///
/// A caller asking for ten million rows must not be answered with ten
/// million rows, and must not be told off for asking either: the limit is
/// reduced, not rejected.
fn ceiling_limit(limit: Option<i64>, default: i64) -> i64 {
    limit.unwrap_or(default).clamp(1, MAX_INSIGHT_LIMIT)
}

/// Checks that the caller named a document.
fn require_document_id(document_id: &str) -> AppResult<()> {
    if document_id.trim().is_empty() {
        return Err(AppError::InvalidArgument("document id is empty".into()));
    }
    Ok(())
}

// ── Summary ────────────────────────────────────────────────────────────

/// Summarises a document. `length` is `brief`, `detailed` or `outline`.
#[tauri::command]
pub fn insight_summarize(
    state: State<'_, AppState>,
    document_id: String,
    length: String,
) -> CmdResult<Insight<Vec<insight::SummaryLine>>> {
    insight_summarize_inner(&state.db, &document_id, &length).map_err(message)
}

fn insight_summarize_inner(
    db: &Database,
    document_id: &str,
    length: &str,
) -> AppResult<Insight<Vec<insight::SummaryLine>>> {
    require_document_id(document_id)?;
    let length = SummaryLength::from_keyword(length).ok_or_else(|| {
        AppError::InvalidArgument(format!(
            "unknown summary length {length:?}; expected brief, detailed or outline"
        ))
    })?;
    insight::summarize(db, document_id, length)
}

// ── Key terms ──────────────────────────────────────────────────────────

/// The document's key terms, with their scores and the pages they are on.
#[tauri::command]
pub fn insight_key_terms(
    state: State<'_, AppState>,
    document_id: String,
    limit: Option<i64>,
) -> CmdResult<Insight<Vec<insight::KeyTerm>>> {
    insight_key_terms_inner(&state.db, &document_id, limit).map_err(message)
}

fn insight_key_terms_inner(
    db: &Database,
    document_id: &str,
    limit: Option<i64>,
) -> AppResult<Insight<Vec<insight::KeyTerm>>> {
    require_document_id(document_id)?;
    let limit = ceiling_limit(limit, DEFAULT_TERM_LIMIT);
    insight::key_terms(db, document_id, limit as usize)
}

// ── Chapters ───────────────────────────────────────────────────────────

/// The document's chapter headings, proposed rather than asserted.
#[tauri::command]
pub fn insight_auto_chapters(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<Insight<Vec<insight::ChapterProposal>>> {
    insight_auto_chapters_inner(&state.db, &document_id).map_err(message)
}

fn insight_auto_chapters_inner(
    db: &Database,
    document_id: &str,
) -> AppResult<Insight<Vec<insight::ChapterProposal>>> {
    require_document_id(document_id)?;
    insight::auto_chapters(db, document_id)
}

// ── Reading level ──────────────────────────────────────────────────────

/// The document's Flesch–Kincaid reading level, with the counts behind it.
#[tauri::command]
pub fn insight_reading_level(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<Insight<insight::ReadingLevel>> {
    insight_reading_level_inner(&state.db, &document_id).map_err(message)
}

fn insight_reading_level_inner(
    db: &Database,
    document_id: &str,
) -> AppResult<Insight<insight::ReadingLevel>> {
    require_document_id(document_id)?;
    insight::reading_level(db, document_id)
}

// ── Difficult words ────────────────────────────────────────────────────

/// The document's difficult words, each with a rough CEFR band.
#[tauri::command]
pub fn insight_difficult_words(
    state: State<'_, AppState>,
    document_id: String,
    limit: Option<i64>,
) -> CmdResult<Insight<Vec<insight::DifficultWord>>> {
    insight_difficult_words_inner(&state.db, &document_id, limit).map_err(message)
}

fn insight_difficult_words_inner(
    db: &Database,
    document_id: &str,
    limit: Option<i64>,
) -> AppResult<Insight<Vec<insight::DifficultWord>>> {
    require_document_id(document_id)?;
    let limit = ceiling_limit(limit, DEFAULT_DIFFICULT_LIMIT);
    insight::difficult_words(db, document_id, limit as usize)
}

// ── Glossary ───────────────────────────────────────────────────────────

/// A glossary built from the document's key terms.
#[tauri::command]
pub fn insight_auto_glossary(
    state: State<'_, AppState>,
    document_id: String,
    limit: Option<i64>,
) -> CmdResult<Insight<Vec<insight::GlossaryEntry>>> {
    insight_auto_glossary_inner(&state.db, &document_id, limit).map_err(message)
}

fn insight_auto_glossary_inner(
    db: &Database,
    document_id: &str,
    limit: Option<i64>,
) -> AppResult<Insight<Vec<insight::GlossaryEntry>>> {
    require_document_id(document_id)?;
    let limit = ceiling_limit(limit, DEFAULT_GLOSSARY_LIMIT);
    insight::auto_glossary(db, document_id, limit as usize)
}

// ── Highlights ─────────────────────────────────────────────────────────

/// The sentences a reader would most want to keep.
#[tauri::command]
pub fn insight_suggest_highlights(
    state: State<'_, AppState>,
    document_id: String,
    limit: Option<i64>,
) -> CmdResult<Insight<Vec<insight::SummaryLine>>> {
    insight_suggest_highlights_inner(&state.db, &document_id, limit).map_err(message)
}

fn insight_suggest_highlights_inner(
    db: &Database,
    document_id: &str,
    limit: Option<i64>,
) -> AppResult<Insight<Vec<insight::SummaryLine>>> {
    require_document_id(document_id)?;
    let limit = ceiling_limit(limit, DEFAULT_HIGHLIGHT_LIMIT);
    insight::suggest_highlights(db, document_id, limit as usize)
}

// ── Tags ───────────────────────────────────────────────────────────────

/// Suggested tags for the document.
#[tauri::command]
pub fn insight_suggest_tags(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<Insight<Vec<String>>> {
    insight_suggest_tags_inner(&state.db, &document_id).map_err(message)
}

fn insight_suggest_tags_inner(db: &Database, document_id: &str) -> AppResult<Insight<Vec<String>>> {
    require_document_id(document_id)?;
    insight::suggest_tags(db, document_id)
}

// ── Duplicates ─────────────────────────────────────────────────────────

/// Paragraphs the document repeats.
#[tauri::command]
pub fn insight_duplicate_paragraphs(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<Insight<Vec<insight::DuplicateParagraph>>> {
    insight_duplicate_paragraphs_inner(&state.db, &document_id).map_err(message)
}

fn insight_duplicate_paragraphs_inner(
    db: &Database,
    document_id: &str,
) -> AppResult<Insight<Vec<insight::DuplicateParagraph>>> {
    require_document_id(document_id)?;
    insight::duplicate_paragraphs(db, document_id)
}

// ── Terminology drift ──────────────────────────────────────────────────

/// Concepts the document writes two ways.
#[tauri::command]
pub fn insight_terminology_drift(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<Insight<Vec<insight::TermDrift>>> {
    insight_terminology_drift_inner(&state.db, &document_id).map_err(message)
}

fn insight_terminology_drift_inner(
    db: &Database,
    document_id: &str,
) -> AppResult<Insight<Vec<insight::TermDrift>>> {
    require_document_id(document_id)?;
    insight::terminology_drift(db, document_id)
}

// ── Quiz ───────────────────────────────────────────────────────────────

/// Multiple-choice questions built from the document's key terms.
#[tauri::command]
pub fn insight_quiz(
    state: State<'_, AppState>,
    document_id: String,
    count: Option<i64>,
) -> CmdResult<Insight<Vec<insight::QuizQuestion>>> {
    insight_quiz_inner(&state.db, &document_id, count).map_err(message)
}

fn insight_quiz_inner(
    db: &Database,
    document_id: &str,
    count: Option<i64>,
) -> AppResult<Insight<Vec<insight::QuizQuestion>>> {
    require_document_id(document_id)?;
    let count = ceiling_limit(count, DEFAULT_QUIZ_COUNT);
    insight::quiz(db, document_id, count as usize)
}

#[cfg(test)]
mod tests;

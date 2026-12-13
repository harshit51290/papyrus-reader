//! Analysis commands — local document analysis.
//!
//! Thin shells over [`crate::services::analysis`]: validate, delegate, map
//! the error. Anything with a rule in it lives in the service, so every
//! command body below is a two-line shell over a private function that takes
//! [`crate::database::Database`] and can be unit-tested without a Tauri
//! runtime. See [`crate::commands::analysis::tests`].
//!
//! The boundary is where the caller's strings are checked. `document_id` must
//! name a document, a style must be one of the three the service writes, and
//! every limit is clamped into a range the service can honour. Nothing a
//! caller sends is interpolated into anything.

use tauri::State;

use super::CmdResult;
use crate::database::Database;
use crate::errors::{message, AppError, AppResult};
use crate::services::analysis::{self, CitationStyle};
use crate::services::insight::Insight;
use crate::AppState;

// ── Limits ─────────────────────────────────────────────────────────────

/// The most rows any listing command returns, whatever the caller asks for.
pub const MAX_ANALYSIS_LIMIT: i64 = 200;

/// The default number of related concepts.
const DEFAULT_CONCEPT_LIMIT: i64 = 10;

/// The default number of index entries.
const DEFAULT_INDEX_LIMIT: i64 = 100;

/// Normalises a caller limit into `[1, MAX_ANALYSIS_LIMIT]`.
fn ceiling_limit(limit: Option<i64>, default: i64) -> i64 {
    limit.unwrap_or(default).clamp(1, MAX_ANALYSIS_LIMIT)
}

/// Checks that the caller named a document.
fn require_document_id(document_id: &str) -> AppResult<()> {
    if document_id.trim().is_empty() {
        return Err(AppError::InvalidArgument("document id is empty".into()));
    }
    Ok(())
}

// ── Related concepts ───────────────────────────────────────────────────

/// The terms that appear together in the document, and the pages they share.
#[tauri::command]
pub fn analysis_related_concepts(
    state: State<'_, AppState>,
    document_id: String,
    limit: Option<i64>,
) -> CmdResult<Insight<Vec<analysis::RelatedConcept>>> {
    analysis_related_concepts_inner(&state.db, &document_id, limit).map_err(message)
}

fn analysis_related_concepts_inner(
    db: &Database,
    document_id: &str,
    limit: Option<i64>,
) -> AppResult<Insight<Vec<analysis::RelatedConcept>>> {
    require_document_id(document_id)?;
    let limit = ceiling_limit(limit, DEFAULT_CONCEPT_LIMIT);
    analysis::related_concepts(db, document_id, limit as usize)
}

// ── Suggested collections ──────────────────────────────────────────────

/// The collections the document could be filed under, and the rule for each.
#[tauri::command]
pub fn analysis_suggest_collections(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<Insight<Vec<analysis::CollectionSuggestion>>> {
    analysis_suggest_collections_inner(&state.db, &document_id).map_err(message)
}

fn analysis_suggest_collections_inner(
    db: &Database,
    document_id: &str,
) -> AppResult<Insight<Vec<analysis::CollectionSuggestion>>> {
    require_document_id(document_id)?;
    analysis::suggest_collections(db, document_id)
}

// ── Sentiment ──────────────────────────────────────────────────────────

/// How positive or negative the document reads, by a word list.
#[tauri::command]
pub fn analysis_sentiment(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<Insight<analysis::Sentiment>> {
    analysis_sentiment_inner(&state.db, &document_id).map_err(message)
}

fn analysis_sentiment_inner(
    db: &Database,
    document_id: &str,
) -> AppResult<Insight<analysis::Sentiment>> {
    require_document_id(document_id)?;
    analysis::sentiment(db, document_id)
}

// ── Claims ─────────────────────────────────────────────────────────────

/// The sentences that argue a point, support one, or qualify one.
#[tauri::command]
pub fn analysis_claims(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<Insight<Vec<analysis::Claim>>> {
    analysis_claims_inner(&state.db, &document_id).map_err(message)
}

fn analysis_claims_inner(
    db: &Database,
    document_id: &str,
) -> AppResult<Insight<Vec<analysis::Claim>>> {
    require_document_id(document_id)?;
    analysis::claims(db, document_id)
}

// ── The index ──────────────────────────────────────────────────────────

/// An index of the document's terms and the pages they are on.
#[tauri::command]
pub fn analysis_auto_index(
    state: State<'_, AppState>,
    document_id: String,
    limit: Option<i64>,
) -> CmdResult<Insight<Vec<analysis::IndexEntry>>> {
    analysis_auto_index_inner(&state.db, &document_id, limit).map_err(message)
}

fn analysis_auto_index_inner(
    db: &Database,
    document_id: &str,
    limit: Option<i64>,
) -> AppResult<Insight<Vec<analysis::IndexEntry>>> {
    require_document_id(document_id)?;
    let limit = ceiling_limit(limit, DEFAULT_INDEX_LIMIT);
    analysis::auto_index(db, document_id, limit as usize)
}

// ── Citations ──────────────────────────────────────────────────────────

/// The references the document cites, parsed out of its text.
#[tauri::command]
pub fn analysis_extract_citations(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<Insight<Vec<analysis::Citation>>> {
    analysis_extract_citations_inner(&state.db, &document_id).map_err(message)
}

fn analysis_extract_citations_inner(
    db: &Database,
    document_id: &str,
) -> AppResult<Insight<Vec<analysis::Citation>>> {
    require_document_id(document_id)?;
    analysis::extract_citations(db, document_id)
}

/// The document's citations, written in BibTeX, APA or MLA.
///
/// The command takes the **document**, not a list of citations: the references
/// are read out of the document's own text, so nothing a caller sends ends up
/// inside a BibTeX entry. The caller chooses the style and nothing else.
#[tauri::command]
pub fn analysis_convert_citations(
    state: State<'_, AppState>,
    document_id: String,
    style: String,
) -> CmdResult<Vec<String>> {
    analysis_convert_citations_inner(&state.db, &document_id, &style).map_err(message)
}

fn analysis_convert_citations_inner(
    db: &Database,
    document_id: &str,
    style: &str,
) -> AppResult<Vec<String>> {
    require_document_id(document_id)?;
    let style = CitationStyle::from_keyword(style).ok_or_else(|| {
        AppError::InvalidArgument(format!(
            "unknown citation style {style:?}; expected bibtex, apa or mla"
        ))
    })?;
    let Insight::Analysed { value: citations } = analysis::extract_citations(db, document_id)?
    else {
        return Ok(Vec::new());
    };

    analysis::convert_citations(&citations, style)
}

// ── The paper checklist ────────────────────────────────────────────────

/// What a research paper is expected to have, and whether this one has it.
#[tauri::command]
pub fn analysis_paper_checklist(
    state: State<'_, AppState>,
    document_id: String,
) -> CmdResult<Insight<Vec<analysis::PaperCheck>>> {
    analysis_paper_checklist_inner(&state.db, &document_id).map_err(message)
}

fn analysis_paper_checklist_inner(
    db: &Database,
    document_id: &str,
) -> AppResult<Insight<Vec<analysis::PaperCheck>>> {
    require_document_id(document_id)?;
    analysis::paper_checklist(db, document_id)
}

#[cfg(test)]
mod tests;

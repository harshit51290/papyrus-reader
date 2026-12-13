//! Dictionary commands — lookup, saved words, decks and flashcards.
//!
//! Thin shells over [`crate::dictionary::engine`], [`crate::dictionary::matches`]
//! and [`crate::services::{flashcards, saved_words}`]: validate, delegate, map
//! the error. Anything with a rule in it lives in a service, so every command
//! body below is a two-line shell over a private function that takes
//! [`crate::database::Database`] and can be unit-tested without a Tauri
//! runtime. See [`crate::commands::dictionary::tests`].

use tauri::State;

use super::CmdResult;
use crate::database::models::{
    Card, CardWithHistory, CreateCardParams, Deck, DeckStats, DictionaryHistoryEntry,
    DictionaryPack, LookupResult, ReviewCardParams, SaveWordParams, SavedWord, SavedWordFilter,
};
use crate::database::Database;
use crate::dictionary::engine;
use crate::dictionary::matches;
use crate::errors::{message, AppError, AppResult};
use crate::services::{flashcards, saved_words};
use crate::AppState;
use chrono::Utc;
use std::collections::BTreeSet;

// ── Limit ceiling ───────────────────────────────────────────────────────

/// The most rows any listing command returns, whatever the caller asks for.
///
/// A caller asking for ten million cards must not be answered with ten
/// million rows. Limits above this are reduced to it, so the command never
/// answers more than `MAX_LIST_LIMIT` rows and never fails for asking too
/// much.
pub const MAX_LIST_LIMIT: i64 = 1000;

/// The limit used when the caller omits one.
const DEFAULT_LIST_LIMIT: i64 = 50;

/// Normalises a caller limit into `[1, MAX_LIST_LIMIT]`.
fn ceiling_limit(limit: Option<i64>) -> i64 {
    limit.unwrap_or(DEFAULT_LIST_LIMIT).clamp(1, MAX_LIST_LIMIT)
}

// ── Match kinds ─────────────────────────────────────────────────────────

/// The closed set of match kinds `dictionary_match` accepts.
///
/// Anything else is `InvalidArgument` at the boundary: an unknown kind must
/// never silently fall through to wildcard matching, because a reader typing
/// `rhyme` has no way to tell it from `wildcard` except by the results.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum MatchKind {
    Wildcard,
    Crossword,
    Anagram,
    Rhyme,
}

impl MatchKind {
    fn from_str(kind: &str) -> Result<MatchKind, AppError> {
        match kind {
            "wildcard" => Ok(MatchKind::Wildcard),
            "crossword" => Ok(MatchKind::Crossword),
            "anagram" => Ok(MatchKind::Anagram),
            "rhyme" => Ok(MatchKind::Rhyme),
            other => Err(AppError::InvalidArgument(format!(
                "unknown dictionary match kind {other:?}; expected wildcard, crossword, anagram or rhyme"
            ))),
        }
    }
}

fn match_lemmas(kind: MatchKind, pattern: &str, vocabulary: &BTreeSet<String>) -> Vec<String> {
    match kind {
        MatchKind::Wildcard => vocabulary
            .iter()
            .filter(|lemma| matches::wildcard_match(pattern, lemma))
            .cloned()
            .collect(),
        MatchKind::Crossword => vocabulary
            .iter()
            .filter(|lemma| matches::crossword_match(pattern, lemma))
            .cloned()
            .collect(),
        MatchKind::Anagram => matches::anagrams(pattern, vocabulary),
        MatchKind::Rhyme => matches::rhymes(pattern, vocabulary),
    }
}

/// Every distinct lemma in the installed packs.
///
/// Interim: this query lives here until [`crate::dictionary::engine`] exposes
/// a vocabulary source. The engine function is not called yet, so this file
/// compiles on its own; when it lands, replace this call with it. No caller
/// text is interpolated — the only columns read are `lemma` and `pack_id`.
fn installed_lemmas(db: &Database) -> AppResult<BTreeSet<String>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT DISTINCT e.lemma
         FROM dictionary_entries e
         JOIN dictionary_packs p ON p.id = e.pack_id",
    )?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
    let mut lemmas = BTreeSet::new();
    for row in rows {
        lemmas.insert(row?);
    }
    Ok(lemmas)
}

/// Re-reads one saved word after an edit.
///
/// The service layer exposes no get-by-id for saved words, so this lists the
/// saved list and picks the row. The edit commands only call it after their
/// write succeeded, so the row is guaranteed to be there.
fn saved_word_by_id(db: &Database, id: &str) -> AppResult<SavedWord> {
    saved_words::list_saved_words(db, SavedWordFilter::All, None)?
        .into_iter()
        .find(|word| word.id == id)
        .ok_or_else(|| AppError::NotFound(format!("saved word {id}")))
}

// ── Lookup, packs and history ───────────────────────────────────────────

/// Looks `term` up for `language`, offline.
///
/// A miss is `Ok` with `found == false`; an error means the database could
/// not be read. An empty language falls back to English inside the engine.
#[tauri::command]
pub fn dictionary_lookup(
    state: State<'_, AppState>,
    term: String,
    language: String,
) -> CmdResult<LookupResult> {
    dictionary_lookup_inner(&state.db, &term, &language).map_err(message)
}

fn dictionary_lookup_inner(db: &Database, term: &str, language: &str) -> AppResult<LookupResult> {
    engine::lookup(db, term, language)
}

/// Every installed dictionary pack, in name order.
#[tauri::command]
pub fn dictionary_list_packs(state: State<'_, AppState>) -> CmdResult<Vec<DictionaryPack>> {
    dictionary_list_packs_inner(&state.db).map_err(message)
}

fn dictionary_list_packs_inner(db: &Database) -> AppResult<Vec<DictionaryPack>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT id, language, name, kind, version, entry_count, installed_at
         FROM dictionary_packs
         ORDER BY name ASC, id ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(DictionaryPack {
            id: row.get(0)?,
            language: row.get(1)?,
            name: row.get(2)?,
            kind: row.get(3)?,
            version: row.get(4)?,
            entry_count: row.get(5)?,
            installed_at: row.get(6)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Records one lookup in the reader's history, found or not.
#[tauri::command]
pub fn dictionary_record_lookup(
    state: State<'_, AppState>,
    headword: String,
    found: bool,
) -> CmdResult<DictionaryHistoryEntry> {
    dictionary_record_lookup_inner(&state.db, &headword, found).map_err(message)
}

fn dictionary_record_lookup_inner(
    db: &Database,
    headword: &str,
    found: bool,
) -> AppResult<DictionaryHistoryEntry> {
    saved_words::record_lookup(db, headword, found)
}

/// The reader's recent lookups, newest first, capped at `limit`.
#[tauri::command]
pub fn dictionary_list_history(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> CmdResult<Vec<DictionaryHistoryEntry>> {
    dictionary_list_history_inner(&state.db, limit).map_err(message)
}

fn dictionary_list_history_inner(
    db: &Database,
    limit: Option<i64>,
) -> AppResult<Vec<DictionaryHistoryEntry>> {
    let limit = ceiling_limit(limit);
    Ok(saved_words::list_lookup_history(db)?
        .into_iter()
        .take(limit as usize)
        .collect())
}

/// Matches `pattern` against the installed vocabulary for `kind`.
///
/// `kind` is one of `wildcard`, `crossword`, `anagram` or `rhyme`; anything
/// else is rejected before the vocabulary is read. Results are capped at
/// [`MAX_LIST_LIMIT`] so a broad pattern cannot answer more rows than the
/// ceiling allows.
#[tauri::command]
pub fn dictionary_match(
    state: State<'_, AppState>,
    kind: String,
    pattern: String,
    limit: Option<i64>,
) -> CmdResult<Vec<String>> {
    dictionary_match_inner(&state.db, &kind, &pattern, limit).map_err(message)
}

fn dictionary_match_inner(
    db: &Database,
    kind: &str,
    pattern: &str,
    limit: Option<i64>,
) -> AppResult<Vec<String>> {
    let kind = MatchKind::from_str(kind)?;
    let vocabulary = installed_lemmas(db)?;
    let matched = match_lemmas(kind, pattern, &vocabulary);
    let limit = ceiling_limit(limit);
    Ok(matched.into_iter().take(limit as usize).collect())
}

// ── Saved words ─────────────────────────────────────────────────────────

/// Saves a word, or returns the row an earlier save of the same word made.
#[tauri::command]
pub fn dictionary_save_word(
    state: State<'_, AppState>,
    params: SaveWordParams,
) -> CmdResult<SavedWord> {
    dictionary_save_word_inner(&state.db, params).map_err(message)
}

fn dictionary_save_word_inner(db: &Database, params: SaveWordParams) -> AppResult<SavedWord> {
    saved_words::save_word(db, params)
}

/// Saved words for `filter`; `document_id` only narrows the document filter.
#[tauri::command]
pub fn dictionary_list_saved_words(
    state: State<'_, AppState>,
    filter: Option<SavedWordFilter>,
    document_id: Option<String>,
) -> CmdResult<Vec<SavedWord>> {
    dictionary_list_saved_words_inner(
        &state.db,
        filter.unwrap_or(SavedWordFilter::All),
        document_id.as_deref(),
    )
    .map_err(message)
}

fn dictionary_list_saved_words_inner(
    db: &Database,
    filter: SavedWordFilter,
    document_id: Option<&str>,
) -> AppResult<Vec<SavedWord>> {
    saved_words::list_saved_words(db, filter, document_id)
}

/// Deletes a saved word. The cards made from it are not touched.
#[tauri::command]
pub fn dictionary_delete_saved_word(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    dictionary_delete_saved_word_inner(&state.db, &id).map_err(message)
}

fn dictionary_delete_saved_word_inner(db: &Database, id: &str) -> AppResult<()> {
    saved_words::delete_saved_word(db, id)
}

/// Stars or unstars a saved word, then returns the word as stored.
#[tauri::command]
pub fn dictionary_set_saved_word_starred(
    state: State<'_, AppState>,
    id: String,
    starred: bool,
) -> CmdResult<SavedWord> {
    dictionary_set_saved_word_starred_inner(&state.db, &id, starred).map_err(message)
}

fn dictionary_set_saved_word_starred_inner(
    db: &Database,
    id: &str,
    starred: bool,
) -> AppResult<SavedWord> {
    saved_words::set_saved_word_starred(db, id, starred)?;
    saved_word_by_id(db, id)
}

/// Sets (or clears) the reader's note on a saved word, then returns the word
/// as stored.
#[tauri::command]
pub fn dictionary_set_saved_word_note(
    state: State<'_, AppState>,
    id: String,
    note: String,
) -> CmdResult<SavedWord> {
    dictionary_set_saved_word_note_inner(&state.db, &id, &note).map_err(message)
}

fn dictionary_set_saved_word_note_inner(
    db: &Database,
    id: &str,
    note: &str,
) -> AppResult<SavedWord> {
    saved_words::set_saved_word_note(db, id, note)?;
    saved_word_by_id(db, id)
}

// ── Decks and cards ─────────────────────────────────────────────────────

/// Every deck, oldest first.
#[tauri::command]
pub fn dictionary_list_decks(state: State<'_, AppState>) -> CmdResult<Vec<Deck>> {
    dictionary_list_decks_inner(&state.db).map_err(message)
}

fn dictionary_list_decks_inner(db: &Database) -> AppResult<Vec<Deck>> {
    flashcards::list_decks(db)
}

/// Creates a deck. `source` is `manual`, `saved_words` or `import`.
#[tauri::command]
pub fn dictionary_create_deck(
    state: State<'_, AppState>,
    name: String,
    source: Option<String>,
) -> CmdResult<Deck> {
    dictionary_create_deck_inner(&state.db, &name, source.as_deref()).map_err(message)
}

fn dictionary_create_deck_inner(
    db: &Database,
    name: &str,
    source: Option<&str>,
) -> AppResult<Deck> {
    flashcards::create_deck(db, name, source)
}

/// Deletes a deck; its cards and reviews cascade, its saved words do not.
#[tauri::command]
pub fn dictionary_delete_deck(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    dictionary_delete_deck_inner(&state.db, &id).map_err(message)
}

fn dictionary_delete_deck_inner(db: &Database, id: &str) -> AppResult<()> {
    flashcards::delete_deck(db, id)
}

/// Creates a card in a deck, born due with fresh scheduler state.
#[tauri::command]
pub fn dictionary_create_card(
    state: State<'_, AppState>,
    params: CreateCardParams,
) -> CmdResult<Card> {
    dictionary_create_card_inner(&state.db, params).map_err(message)
}

fn dictionary_create_card_inner(db: &Database, params: CreateCardParams) -> AppResult<Card> {
    flashcards::create_card(db, params)
}

/// A deck's cards, due first.
#[tauri::command]
pub fn dictionary_list_cards(state: State<'_, AppState>, deck_id: String) -> CmdResult<Vec<Card>> {
    dictionary_list_cards_inner(&state.db, &deck_id).map_err(message)
}

fn dictionary_list_cards_inner(db: &Database, deck_id: &str) -> AppResult<Vec<Card>> {
    flashcards::list_cards(db, deck_id)
}

/// A deck's due cards, furthest overdue first, capped at `limit`.
#[tauri::command]
pub fn dictionary_due_cards(
    state: State<'_, AppState>,
    deck_id: String,
    limit: Option<i64>,
) -> CmdResult<Vec<Card>> {
    dictionary_due_cards_inner(&state.db, &deck_id, limit).map_err(message)
}

fn dictionary_due_cards_inner(
    db: &Database,
    deck_id: &str,
    limit: Option<i64>,
) -> AppResult<Vec<Card>> {
    flashcards::due_cards(db, deck_id, Utc::now(), ceiling_limit(limit))
}

/// Grades a card 0-5 and returns its new state.
///
/// The grade scale is validated by [`crate::services::flashcards::review_card`];
/// out-of-range grades are rejected there and propagated here. The command
/// does not add a second check: the service already rejects, never clamps, so
/// duplicating the check would add nothing.
#[tauri::command]
pub fn dictionary_review_card(
    state: State<'_, AppState>,
    params: ReviewCardParams,
) -> CmdResult<Card> {
    dictionary_review_card_inner(&state.db, params).map_err(message)
}

fn dictionary_review_card_inner(db: &Database, params: ReviewCardParams) -> AppResult<Card> {
    flashcards::review_card(db, params)
}

/// A card plus every grade the reader ever gave it, oldest first.
#[tauri::command]
pub fn dictionary_card_with_history(
    state: State<'_, AppState>,
    id: String,
) -> CmdResult<CardWithHistory> {
    dictionary_card_with_history_inner(&state.db, &id).map_err(message)
}

fn dictionary_card_with_history_inner(db: &Database, id: &str) -> AppResult<CardWithHistory> {
    flashcards::card_with_history(db, id)
}

/// Suspends or unsuspends a card, then returns the card as stored.
#[tauri::command]
pub fn dictionary_set_card_suspended(
    state: State<'_, AppState>,
    id: String,
    suspended: bool,
) -> CmdResult<Card> {
    dictionary_set_card_suspended_inner(&state.db, &id, suspended).map_err(message)
}

fn dictionary_set_card_suspended_inner(
    db: &Database,
    id: &str,
    suspended: bool,
) -> AppResult<Card> {
    flashcards::set_card_suspended(db, id, suspended)?;
    flashcards::get_card(db, id)
}

/// Progress counts for one deck's study dashboard.
#[tauri::command]
pub fn dictionary_deck_stats(state: State<'_, AppState>, deck_id: String) -> CmdResult<DeckStats> {
    dictionary_deck_stats_inner(&state.db, &deck_id).map_err(message)
}

fn dictionary_deck_stats_inner(db: &Database, deck_id: &str) -> AppResult<DeckStats> {
    flashcards::deck_stats(db, deck_id)
}

/// Exports a deck as Anki tab-separated text.
#[tauri::command]
pub fn dictionary_export_anki(state: State<'_, AppState>, deck_id: String) -> CmdResult<String> {
    dictionary_export_anki_inner(&state.db, &deck_id).map_err(message)
}

fn dictionary_export_anki_inner(db: &Database, deck_id: &str) -> AppResult<String> {
    flashcards::to_anki_tsv(db, deck_id)
}

/// Imports Anki tab-separated text into a deck; returns how many cards landed.
#[tauri::command]
pub fn dictionary_import_anki(
    state: State<'_, AppState>,
    deck_id: String,
    tsv: String,
) -> CmdResult<usize> {
    dictionary_import_anki_inner(&state.db, &deck_id, &tsv).map_err(message)
}

fn dictionary_import_anki_inner(db: &Database, deck_id: &str, tsv: &str) -> AppResult<usize> {
    flashcards::from_anki_tsv(db, deck_id, tsv)
}

/// Turns a saved word into its first card: the headword on the front, the
/// first dictionary gloss on the back.
///
/// The gloss comes from looking the saved word up; a word that is not in any
/// installed pack has no gloss and is rejected by the service.
#[tauri::command]
pub fn dictionary_make_card_from_word(
    state: State<'_, AppState>,
    saved_word_id: String,
    deck_id: String,
) -> CmdResult<Card> {
    dictionary_make_card_from_word_inner(&state.db, &saved_word_id, &deck_id).map_err(message)
}

fn dictionary_make_card_from_word_inner(
    db: &Database,
    saved_word_id: &str,
    deck_id: &str,
) -> AppResult<Card> {
    let word = saved_word_by_id(db, saved_word_id)?;
    let lookup = engine::lookup(db, &word.headword, &word.language)?;
    let gloss = lookup
        .definitions
        .first()
        .and_then(|definition| definition.senses.first())
        .map(|sense| sense.gloss.as_str())
        .unwrap_or("");
    saved_words::make_card_from_saved_word(db, saved_word_id, deck_id, gloss)
}

#[cfg(test)]
mod tests;

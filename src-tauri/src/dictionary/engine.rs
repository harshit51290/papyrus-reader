//! The lookup pipeline: the one module that runs SQL.
//!
//! Everything the reader sees in the word popover comes out of [`lookup`]. The
//! stages are the brief's, in order, and each one is a deliberate decision about
//! what to try before what.
//!
//! # Stage A — the word as clicked
//!
//! The normalised forms are searched against `dictionary_entries.lemma`, joined
//! to `dictionary_packs` so the requested language filters the results. Two forms
//! are tried, in this order:
//!
//! 1. `lowered` — the accents the reader selected, if the pack has them;
//! 2. `stripped` — the same string with diacritics folded, for a pack that
//!    spells `cafe`.
//!
//! The order matters and the two are never unioned: an accented pack answers the
//! accented query, and only a pack without the accent gets the folded one.
//!
//! The result order is total — `frequency_rank`, `pos`, `homograph`, `id` — so
//! two lookups of the same word in the same database render the same list rather
//! than whatever order SQLite felt like. `frequency_rank = 0` means "this pack
//! carries no frequency data" and sorts **after** every known rank, because a
//! word the pack never ranked is not thereby the most frequent word in it.
//!
//! # Stage B — the senses
//!
//! Each entry's senses come back under an explicit `ORDER BY sense_index`. This
//! is the contract the previous bullet promised: sense 1 renders first even if
//! the row was written last.
//!
//! # Stage C — the lemmatised retry
//!
//! Only if stage A found nothing. The candidates from
//! [`crate::dictionary::lemma`] are probed in order, each one an equality query
//! again, and the first hit wins. [`LookupResult::lemma`] is set to the candidate
//! that matched — which is the whole reason `lemma` is a separate field from
//! `query`: the popover can say "you looked up *went*, here is *go*".
//!
//! The candidate list is capped, and so is the number of probes across both
//! normalised forms, because a word with no entry anywhere is the common case
//! (a page full of typos, a name, a number) and it must not cost an unbounded
//! number of queries.
//!
//! # Stage D — suggestions
//!
//! Only on a miss. The vocabulary is every distinct lemma in the installed packs
//! for the language, and [`crate::dictionary::fuzzy::suggest`] picks the closest
//! real words.
//!
//! # A miss is a result
//!
//! `found: false` with an empty `suggestions` is a legitimate answer and is
//! returned as `Ok`. An [`crate::errors::AppError`] means the database could not
//! be read, which is a different thing entirely and must not be confused with
//! "this word is not in the dictionary".

use std::collections::BTreeSet;

use rusqlite::{params, Connection};

use crate::database::models::{Definition, DictionaryEntry, DictionarySense, LookupResult};
use crate::database::Database;
use crate::errors::{AppError, AppResult};

use super::fuzzy;
use super::lemma;
use super::normalize::{normalise, Normalised};

/// Language assumed when the caller does not name one.
const DEFAULT_LANGUAGE: &str = "en";

/// The most lemmatised probes across both normalised forms.
///
/// [`lemma::MAX_CANDIDATES`] bounds one form; an accented query contributes a
/// second form's worth. Twelve indexed equality queries is the ceiling on a
/// word that has no entry at all.
const MAX_LEMMA_PROBES: usize = 12;

/// Looks `query` up for `language`, offline.
///
/// Never fails on "no such word": a miss comes back as a [`LookupResult`] with
/// `found == false`. An error means the database itself could not be read.
pub fn lookup(db: &Database, query: &str, language: &str) -> AppResult<LookupResult> {
    let language = if language.trim().is_empty() {
        DEFAULT_LANGUAGE
    } else {
        language.trim()
    };
    let normalised = normalise(query);

    let mut result = LookupResult {
        // What the popover shows in its heading: the reader's own selection,
        // trimmed, so a lookup is recognisable as *their* word.
        query: query.trim().to_string(),
        // The key actually searched. On a miss this is the best form of the
        // word available, which is the honest thing to report.
        lemma: normalised.lowered.clone(),
        definitions: Vec::new(),
        suggestions: Vec::new(),
        found: false,
    };

    if normalised.is_empty() {
        return Ok(result);
    }

    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    // ── Stage A + B: the word as clicked, accents first ────────────────────
    let exact_keys = exact_keys(&normalised);
    for key in &exact_keys {
        let entries = load_entries(&conn, key, language)?;
        if !entries.is_empty() {
            result.definitions = build_definitions(&conn, entries)?;
            result.lemma = key.clone();
            result.found = true;
            return Ok(result);
        }
    }

    // ── Stage C: one lemma at a time, first hit wins ───────────────────────
    for candidate in lemma_probes(&normalised, &exact_keys) {
        let entries = load_entries(&conn, &candidate, language)?;
        if !entries.is_empty() {
            result.definitions = build_definitions(&conn, entries)?;
            result.lemma = candidate;
            result.found = true;
            return Ok(result);
        }
    }

    // ── Stage D: suggestions from the installed vocabulary ─────────────────
    let vocabulary = load_vocabulary(&conn, language)?;
    if !vocabulary.is_empty() {
        let mut suggestions = fuzzy::suggest(&normalised.lowered, &vocabulary);
        if suggestions.is_empty() && normalised.stripped != normalised.lowered {
            suggestions = fuzzy::suggest(&normalised.stripped, &vocabulary);
        }
        result.suggestions = suggestions;
    }

    Ok(result)
}

/// The keys stage A searches, in order: accents preserved, then folded.
fn exact_keys(normalised: &Normalised) -> Vec<String> {
    let mut keys = vec![normalised.lowered.clone()];
    if normalised.stripped != normalised.lowered {
        keys.push(normalised.stripped.clone());
    }
    keys
}

/// The lemma candidates to probe in stage C, minus anything stage A already
/// tried, capped at [`MAX_LEMMA_PROBES`].
fn lemma_probes(normalised: &Normalised, already_tried: &[String]) -> Vec<String> {
    let mut probes: Vec<String> = Vec::new();
    for key in [&normalised.lowered, &normalised.stripped] {
        if key.is_empty() {
            continue;
        }
        for candidate in lemma::candidates(key) {
            if !already_tried.contains(&candidate) && !probes.contains(&candidate) {
                probes.push(candidate);
            }
        }
    }
    probes.truncate(MAX_LEMMA_PROBES);
    probes
}

/// Stage A: every entry for one key in one language, in a total order.
fn load_entries(
    conn: &Connection,
    lemma_key: &str,
    language: &str,
) -> AppResult<Vec<DictionaryEntry>> {
    let mut stmt = conn.prepare(
        "SELECT e.id, e.pack_id, e.headword, e.lemma, e.pos, e.ipa, e.phonetic, e.audio_key,
                e.syllables, e.stress_index, e.frequency_rank, e.homograph
         FROM dictionary_entries e
         JOIN dictionary_packs p ON p.id = e.pack_id
         WHERE e.lemma = ?1 AND p.language = ?2
         ORDER BY CASE WHEN e.frequency_rank > 0 THEN 0 ELSE 1 END,
                  e.frequency_rank, e.pos, e.homograph, e.id",
    )?;
    let rows = stmt.query_map(params![lemma_key, language], |row| {
        Ok(DictionaryEntry {
            id: row.get(0)?,
            pack_id: row.get(1)?,
            headword: row.get(2)?,
            lemma: row.get(3)?,
            pos: row.get(4)?,
            ipa: row.get(5)?,
            phonetic: row.get(6)?,
            audio_key: row.get(7)?,
            syllables: row.get(8)?,
            stress_index: row.get(9)?,
            frequency_rank: row.get(10)?,
            homograph: row.get(11)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Stage B: one entry's senses, in the order the pack numbered them.
fn load_senses(conn: &Connection, entry_id: &str) -> AppResult<Vec<DictionarySense>> {
    let mut stmt = conn.prepare(
        "SELECT id, entry_id, sense_index, pos, gloss, examples, synonyms, antonyms,
                hypernyms, hyponyms, labels, etymology
         FROM dictionary_senses
         WHERE entry_id = ?1
         ORDER BY sense_index ASC, id ASC",
    )?;
    let rows = stmt.query_map(params![entry_id], |row| {
        Ok(DictionarySense {
            id: row.get(0)?,
            entry_id: row.get(1)?,
            sense_index: row.get(2)?,
            pos: row.get(3)?,
            gloss: row.get(4)?,
            examples: row.get(5)?,
            synonyms: row.get(6)?,
            antonyms: row.get(7)?,
            hypernyms: row.get(8)?,
            hyponyms: row.get(9)?,
            labels: row.get(10)?,
            etymology: row.get(11)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn build_definitions(
    conn: &Connection,
    entries: Vec<DictionaryEntry>,
) -> AppResult<Vec<Definition>> {
    let mut definitions = Vec::with_capacity(entries.len());
    for entry in entries {
        let senses = load_senses(conn, &entry.id)?;
        definitions.push(Definition { entry, senses });
    }
    Ok(definitions)
}

/// Every distinct lemma the installed packs for this language contain.
///
/// Read whole, per miss. The alternative — scoring against a pack's whole word
/// list from disk on every keystroke — is the same work with worse caching, and
/// a `BTreeSet` of a WordNet-sized vocabulary is a few megabytes held for the
/// life of one lookup.
fn load_vocabulary(conn: &Connection, language: &str) -> AppResult<BTreeSet<String>> {
    let mut stmt = conn.prepare(
        "SELECT DISTINCT e.lemma
         FROM dictionary_entries e
         JOIN dictionary_packs p ON p.id = e.pack_id
         WHERE p.language = ?1",
    )?;
    let rows = stmt.query_map(params![language], |row| row.get::<_, String>(0))?;
    let mut vocabulary = BTreeSet::new();
    for row in rows {
        vocabulary.insert(row?);
    }
    Ok(vocabulary)
}

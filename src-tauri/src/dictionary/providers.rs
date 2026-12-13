//! Pack parsing and installation: the three offline dictionary formats, and the
//! one transaction that puts them in the database.
//!
//! # The intermediate shape
//!
//! [`RawEntry`] and [`RawSense`] are deliberately **not** [`DictionaryEntry`] and
//! [`DictionarySense`]. The database rows carry two fields that do not exist
//! until the moment of insertion: the row `id`, which is a fresh UUID, and the
//! `pack_id`, which belongs to a pack row that may not be in the database yet
//! either. A parser that produced a `DictionaryEntry` would have to invent both
//! — a placeholder id that a later stage rewrites, or a pack id threaded through
//! every parsing function for no reason other than to fill a field. Keeping the
//! parse output as its own shape means the parsers are pure `&str` → `Vec<_>`
//! functions with no database, no ids and no notion of a pack, testable against
//! an inline fixture.
//!
//! The other difference is shape, not just identity: a `RawSense` holds a
//! `Vec<String>` per relation, because a parser has no reason to bake in the
//! newline-separated storage convention. `install` joins them once, and the
//! joining is the only place that knows about it.
//!
//! # Idempotency
//!
//! Installing a pack **replaces** it. The transaction deletes the pack's
//! existing entries and re-inserts them from the new parse, so re-importing a
//! corrected extract updates in place instead of tripping the
//! `(pack_id, lemma, pos, homograph)` unique index or leaving half the old
//! definitions behind. The rejected alternative — refusing a duplicate pack id —
//! would make a pack permanently un-updatable, and refusing a duplicate entry
//! *within* one pack is the behaviour that makes a corrupt pack visible: a
//! parser assigns `homograph` so its own output cannot collide, so a collision
//! at insert time means the file contradicted itself.

use std::collections::HashMap;

use rusqlite::params;
use serde_json::Value;

use crate::database::models::DictionaryPack;
use crate::database::Database;
use crate::errors::{AppError, AppResult};

use super::normalize::normalise;

/// One parsed sense, before it has a row.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RawSense {
    /// One-based, contiguous, in the order the pack wrote them.
    pub sense_index: i64,
    pub pos: String,
    pub gloss: String,
    pub examples: Vec<String>,
    pub synonyms: Vec<String>,
    pub antonyms: Vec<String>,
    pub hypernyms: Vec<String>,
    pub hyponyms: Vec<String>,
    /// Register, domain and regional flags (WordNet lexicographer files, Kaikki
    /// tags). Rendered as chips, never matched on.
    pub labels: Vec<String>,
    pub etymology: String,
}

/// One parsed headword, before it has a row.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RawEntry {
    pub headword: String,
    pub pos: String,
    pub ipa: String,
    pub phonetic: String,
    pub audio_key: String,
    pub syllables: i64,
    pub stress_index: i64,
    pub frequency_rank: i64,
    /// Separates two entries that share a lemma *and* a part of speech. The pack
    /// assigns it; the database never invents one.
    pub homograph: i64,
    pub senses: Vec<RawSense>,
}

// ---------------------------------------------------------------------------
// Princeton WordNet
// ---------------------------------------------------------------------------

/// Parses a Princeton WordNet 3.1 pair: the data file (glosses) and the index
/// file (headwords).
///
/// The index line format is
///
/// ```text
/// lemma pos synset_cnt p_cnt [ptr_symbol...] sense_cnt tagsense_cnt offset...
/// ```
///
/// and the two counts are what make it parseable at all: `p_cnt` says how many
/// pointer symbols follow before the sense counts, and `synset_cnt` says how many
/// offsets follow those. Guessing either boundary would mis-read every line the
/// moment a lemma gains a pointer.
///
/// Header and licence lines are indented; data lines start at column zero, which
/// is a cheaper and more reliable test than matching the licence text.
///
/// A sense is a synset offset plus its position in the lemma's list, and its
/// gloss comes from the data file's `... | gloss` tail. The gloss's own quoted
/// examples are left inside the gloss: splitting them out would need a parser for
/// WordNet's quotation convention, and the popover renders them as examples
/// either way.
pub fn parse_wordnet(dict_file: &str, index_file: &str) -> Vec<RawEntry> {
    let synsets = parse_wordnet_synsets(dict_file);
    let mut entries: Vec<RawEntry> = Vec::new();
    let mut homographs: HashMap<(String, String), i64> = HashMap::new();

    for line in index_file.lines() {
        if line.is_empty() || line.starts_with(char::is_whitespace) {
            continue;
        }
        let mut tokens = line.split_whitespace();
        let Some(raw_lemma) = tokens.next() else {
            continue;
        };
        let Some(pos_token) = tokens.next() else {
            continue;
        };
        let Some(synset_cnt) = tokens.next().and_then(|t| t.parse::<usize>().ok()) else {
            continue;
        };
        let Some(pointer_cnt) = tokens.next().and_then(|t| t.parse::<usize>().ok()) else {
            continue;
        };
        // A corrupt count must not make this loop spin over the line's tail.
        let pointer_cnt = pointer_cnt.min(64);
        for _ in 0..pointer_cnt {
            if tokens.next().is_none() {
                break;
            }
        }
        // sense_cnt, tagsense_cnt.
        if tokens.next().is_none() || tokens.next().is_none() {
            continue;
        }
        let offsets: Vec<String> = tokens
            .take(synset_cnt.min(128))
            .map(normalise_offset)
            .collect();
        if offsets.is_empty() {
            continue;
        }

        let headword = raw_lemma.replace('_', " ");
        let pos = wordnet_pos_name(pos_token);
        let key = (normalise(&headword).lowered, pos.clone());
        let homograph = next_homograph(&mut homographs, key);

        let senses = offsets
            .iter()
            .enumerate()
            .map(|(index, offset)| {
                let synset = synsets.get(offset);
                RawSense {
                    sense_index: index as i64 + 1,
                    pos: pos.clone(),
                    gloss: synset.map(|s| s.gloss.clone()).unwrap_or_default(),
                    examples: Vec::new(),
                    synonyms: synset
                        .map(|s| {
                            s.words
                                .iter()
                                .filter(|word| **word != headword)
                                .cloned()
                                .collect()
                        })
                        .unwrap_or_default(),
                    antonyms: Vec::new(),
                    hypernyms: Vec::new(),
                    hyponyms: Vec::new(),
                    labels: Vec::new(),
                    etymology: String::new(),
                }
            })
            .collect();

        entries.push(RawEntry {
            headword,
            pos,
            homograph,
            senses,
            ..RawEntry::default()
        });
    }

    entries
}

/// A WordNet synset: its gloss and its member words.
struct Synset {
    gloss: String,
    words: Vec<String>,
}

/// Indexes the data file by synset offset.
fn parse_wordnet_synsets(data: &str) -> HashMap<String, Synset> {
    let mut synsets = HashMap::new();
    for line in data.lines() {
        if line.is_empty() || line.starts_with(char::is_whitespace) {
            continue;
        }
        let Some((head, gloss)) = line.split_once('|') else {
            continue;
        };
        let tokens: Vec<&str> = head.split_whitespace().collect();
        if tokens.len() < 4 {
            continue;
        }
        let Ok(word_cnt) = tokens[3].parse::<usize>() else {
            continue;
        };
        if word_cnt == 0 || word_cnt > 64 {
            continue;
        }
        let mut words = Vec::with_capacity(word_cnt);
        for index in 0..word_cnt {
            if let Some(word) = tokens.get(4 + index * 2) {
                words.push(word.replace('_', " "));
            }
        }
        synsets.insert(
            normalise_offset(tokens[0]),
            Synset {
                gloss: gloss.trim().to_string(),
                words,
            },
        );
    }
    synsets
}

/// WordNet pads offsets to eight digits; the data and index files disagree about
/// that often enough to normalise both sides.
fn normalise_offset(raw: &str) -> String {
    let trimmed = raw.trim_start_matches('0');
    if trimmed.is_empty() {
        "0".to_string()
    } else {
        trimmed.to_string()
    }
}

/// WordNet's one-letter part of speech, as the word the popover shows.
///
/// The single letters are WordNet's own; `s` is an adjective satellite, which a
/// reader reads as an adjective.
fn wordnet_pos_name(token: &str) -> String {
    match token {
        "n" => "noun",
        "v" => "verb",
        "a" | "s" => "adjective",
        "r" => "adverb",
        other => other,
    }
    .to_string()
}

// ---------------------------------------------------------------------------
// Wiktionary / Kaikki extract
// ---------------------------------------------------------------------------

/// Parses a Kaikki-style Wiktionary extract: one JSON object per line.
///
/// A malformed line is counted and skipped, never a reason to abort. A real
/// extract is gigabytes of machine-generated JSONL with a handful of truncated
/// lines at the end of a shard; failing the whole import over one of them would
/// mean the reader never gets a dictionary, and skipping it costs one word.
/// Blank lines are not malformed and are not counted.
///
/// Senses without a gloss are dropped and the remaining senses are renumbered
/// from one, so `sense_index` is always what the popover numbers its list by.
///
/// A sense object that carries several glosses — uncommon, but real in
/// machine-extracted dumps — expands to one numbered sense per gloss, each
/// keeping that object's examples and relations. The reader then sees each
/// definition on its own numbered line instead of one semicolon-joined run-on.
pub fn parse_wiktionary_json(json: &str) -> Vec<RawEntry> {
    let mut entries = Vec::new();
    let mut skipped = 0usize;
    let mut homographs: HashMap<(String, String), i64> = HashMap::new();

    for line in json.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            skipped += 1;
            continue;
        };
        let Some(headword) = value
            .get("word")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|word| !word.is_empty())
        else {
            skipped += 1;
            continue;
        };

        let pos = value
            .get("pos")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let etymology = value
            .get("etymology_text")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let senses = wiktionary_senses(&value, &pos, &etymology);
        if senses.is_empty() {
            continue;
        }

        let key = (normalise(headword).lowered, pos.clone());
        let homograph = next_homograph(&mut homographs, key);
        entries.push(RawEntry {
            headword: headword.to_string(),
            pos,
            ipa: first_ipa(&value),
            homograph,
            senses,
            ..RawEntry::default()
        });
    }

    if skipped > 0 {
        log::warn!("wiktionary extract: skipped {skipped} malformed line(s)");
    }
    entries
}

fn wiktionary_senses(value: &Value, pos: &str, etymology: &str) -> Vec<RawSense> {
    let mut senses = Vec::new();
    let Some(list) = value.get("senses").and_then(Value::as_array) else {
        return senses;
    };

    for sense in list {
        let glosses = string_list(sense.get("glosses"));
        if glosses.is_empty() {
            continue;
        }
        let mut labels = string_list(sense.get("tags"));
        labels.extend(string_list(sense.get("raw_tags")));
        // Everything except the gloss is shared by every gloss in this object,
        // so it is read once and cloned per gloss instead of re-parsed.
        let examples = sense.get("examples").map(example_texts).unwrap_or_default();
        let synonyms = linked_words(sense.get("synonyms"));
        let antonyms = linked_words(sense.get("antonyms"));
        let hypernyms = linked_words(sense.get("hypernyms"));
        let hyponyms = linked_words(sense.get("hyponyms"));

        for gloss in glosses {
            let sense_index = senses.len() as i64 + 1;
            senses.push(RawSense {
                sense_index,
                pos: pos.to_string(),
                gloss,
                examples: examples.clone(),
                synonyms: synonyms.clone(),
                antonyms: antonyms.clone(),
                hypernyms: hypernyms.clone(),
                hyponyms: hyponyms.clone(),
                labels: labels.clone(),
                etymology: etymology.to_string(),
            });
        }
    }

    senses
}

/// The first IPA pronunciation the extract lists.
///
/// Some entries carry several (British, American, obsolete). One string field
/// holds one; the first is the one Wiktionary lists first.
fn first_ipa(value: &Value) -> String {
    value
        .get("pronunciations")
        .and_then(Value::as_array)
        .and_then(|list| {
            list.iter()
                .filter_map(|item| item.get("ipa").and_then(Value::as_str))
                .map(str::trim)
                .find(|ipa| !ipa.is_empty())
        })
        .unwrap_or_default()
        .to_string()
}

/// A JSON array of either bare strings or `{"word": ...}` objects.
///
/// Kaikki changed this shape between dumps. Both are in the wild, and a parser
/// that only understands one silently drops every relation in a dump from the
/// other era.
fn linked_words(value: Option<&Value>) -> Vec<String> {
    let Some(list) = value.and_then(Value::as_array) else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|item| match item {
            Value::String(text) => Some(text.clone()),
            Value::Object(_) => item.get("word").and_then(Value::as_str).map(str::to_string),
            _ => None,
        })
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
        .collect()
}

/// A JSON array of bare strings.
fn string_list(value: Option<&Value>) -> Vec<String> {
    let Some(list) = value.and_then(Value::as_array) else {
        return Vec::new();
    };
    list.iter()
        .filter_map(Value::as_str)
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
        .collect()
}

/// An array of examples, each either a bare string or `{"text": ...}`.
fn example_texts(value: &Value) -> Vec<String> {
    let Some(list) = value.as_array() else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|item| match item {
            Value::String(text) => Some(text.clone()),
            Value::Object(_) => item.get("text").and_then(Value::as_str).map(str::to_string),
            _ => None,
        })
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
        .collect()
}

// ---------------------------------------------------------------------------
// Custom glossary (feature 408)
// ---------------------------------------------------------------------------

/// Parses a reader-authored glossary: a header row, then `word,definition` or
/// `word,pos,definition`.
///
/// Columns are found by **name**, not by position, so both column sets and any
/// order of them work; a file exported by a spreadsheet with columns swapped
/// still imports. Fields are split by hand rather than by `split(',')` because a
/// definition like `"a bank, where money is kept"` is one field, and because a
/// quoted field may contain the newline that would otherwise end the row.
///
/// Repeated rows for the same word *and* part of speech become additional senses
/// of one entry, not homographs: a glossary author writing `bank,noun,...` twice
/// is writing two meanings of one word, which is what a reader expects to see
/// grouped under one heading.
pub fn parse_glossary_csv(text: &str) -> Vec<RawEntry> {
    let rows = parse_csv_rows(text);
    let Some(header) = rows.first() else {
        return Vec::new();
    };
    let header: Vec<String> = header
        .iter()
        .map(|cell| cell.trim().to_lowercase())
        .collect();

    let Some(word_column) = find_column(&header, &["word", "headword", "term"]) else {
        return Vec::new();
    };
    let Some(definition_column) = find_column(&header, &["definition", "gloss", "meaning"]) else {
        return Vec::new();
    };
    let pos_column = find_column(&header, &["pos", "part of speech", "part_of_speech"]);

    let mut entries: Vec<RawEntry> = Vec::new();
    let mut index: HashMap<(String, String), usize> = HashMap::new();

    for row in rows.iter().skip(1) {
        let Some(word) = row.get(word_column).map(|cell| cell.trim()) else {
            continue;
        };
        let Some(definition) = row.get(definition_column).map(|cell| cell.trim()) else {
            continue;
        };
        if word.is_empty() || definition.is_empty() {
            continue;
        }
        let pos = pos_column
            .and_then(|column| row.get(column))
            .map(|cell| cell.trim().to_string())
            .unwrap_or_default();
        let key = (normalise(word).lowered, pos.clone());

        if let Some(position) = index.get(&key).copied() {
            let entry = &mut entries[position];
            let sense_index = entry.senses.len() as i64 + 1;
            entry.senses.push(RawSense {
                sense_index,
                pos,
                gloss: definition.to_string(),
                ..RawSense::default()
            });
        } else {
            index.insert(key, entries.len());
            entries.push(RawEntry {
                headword: word.to_string(),
                pos,
                senses: vec![RawSense {
                    sense_index: 1,
                    gloss: definition.to_string(),
                    ..RawSense::default()
                }],
                ..RawEntry::default()
            });
        }
    }

    entries
}

/// Splits CSV text into rows of fields, honouring double quotes and `""` escapes.
fn parse_csv_rows(text: &str) -> Vec<Vec<String>> {
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    let mut chars = text.chars().peekable();

    while let Some(c) = chars.next() {
        match c {
            '"' if quoted => {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    quoted = false;
                }
            }
            '"' => quoted = true,
            ',' if !quoted => row.push(std::mem::take(&mut field)),
            '\r' if !quoted => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                row.push(std::mem::take(&mut field));
                rows.push(std::mem::take(&mut row));
            }
            '\n' if !quoted => {
                row.push(std::mem::take(&mut field));
                rows.push(std::mem::take(&mut row));
            }
            _ => field.push(c),
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        rows.push(row);
    }

    // A trailing newline is not a row.
    rows.retain(|candidate| !(candidate.len() == 1 && candidate[0].trim().is_empty()));
    rows
}

fn find_column(header: &[String], names: &[&str]) -> Option<usize> {
    header
        .iter()
        .position(|cell| names.iter().any(|name| cell == name))
}

// ---------------------------------------------------------------------------
// Installation
// ---------------------------------------------------------------------------

/// Installs a parsed pack, replacing any previous install of the same pack id.
///
/// One transaction covers the pack row, every entry and every sense: a failure
/// anywhere leaves the database exactly as it was, which matters because the
/// alternative is a pack row claiming an entry count it does not have.
///
/// Returns the number of entries written.
pub fn install(db: &Database, pack: &DictionaryPack, raws: Vec<RawEntry>) -> AppResult<usize> {
    install_with_id_source(db, pack, raws, || uuid::Uuid::new_v4().to_string())
}

/// [`install`] with an injectable id source.
///
/// Row ids are UUIDs in production; the seam exists so a test can force a
/// primary-key collision halfway through an import and assert that the pack row,
/// the entries written before it and their senses all vanish together.
pub(crate) fn install_with_id_source<F>(
    db: &Database,
    pack: &DictionaryPack,
    raws: Vec<RawEntry>,
    mut next_id: F,
) -> AppResult<usize>
where
    F: FnMut() -> String,
{
    if pack.id.trim().is_empty() {
        return Err(AppError::Dictionary("a pack needs an id".into()));
    }
    if pack.language.trim().is_empty() {
        return Err(AppError::Dictionary(format!(
            "pack {} needs a language",
            pack.id
        )));
    }

    let mut conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let tx = conn.transaction()?;

    tx.execute(
        "INSERT INTO dictionary_packs (id, language, name, kind, version, entry_count, installed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now'))
         ON CONFLICT(id) DO UPDATE SET
             language     = excluded.language,
             name         = excluded.name,
             kind         = excluded.kind,
             version      = excluded.version,
             entry_count  = excluded.entry_count,
             installed_at = excluded.installed_at",
        params![
            pack.id,
            pack.language,
            pack.name,
            pack.kind,
            pack.version,
            raws.len() as i64,
        ],
    )?;
    // Replacing the previous install: the pack row survived the upsert, so its
    // entries did not cascade and have to go explicitly.
    tx.execute(
        "DELETE FROM dictionary_entries WHERE pack_id = ?1",
        params![pack.id],
    )?;

    let mut written = 0usize;
    for raw in &raws {
        let entry_id = next_id();
        tx.execute(
            "INSERT INTO dictionary_entries (id, pack_id, headword, lemma, pos, ipa, phonetic,
                 audio_key, syllables, stress_index, frequency_rank, homograph)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                entry_id,
                pack.id,
                raw.headword,
                normalise(&raw.headword).lowered,
                raw.pos,
                raw.ipa,
                raw.phonetic,
                raw.audio_key,
                raw.syllables,
                raw.stress_index,
                raw.frequency_rank,
                raw.homograph,
            ],
        )?;

        for sense in &raw.senses {
            tx.execute(
                "INSERT INTO dictionary_senses (id, entry_id, sense_index, pos, gloss, examples,
                     synonyms, antonyms, hypernyms, hyponyms, labels, etymology)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    next_id(),
                    entry_id,
                    sense.sense_index,
                    sense.pos,
                    sanitise_line(&sense.gloss),
                    joined(&sense.examples),
                    joined(&sense.synonyms),
                    joined(&sense.antonyms),
                    joined(&sense.hypernyms),
                    joined(&sense.hyponyms),
                    joined(&sense.labels),
                    sanitise_line(&sense.etymology),
                ],
            )?;
        }
        written += 1;
    }

    tx.commit()?;
    drop(conn);
    Ok(written)
}

/// Counts entries sharing a lemma and part of speech, assigning `homograph`.
fn next_homograph(seen: &mut HashMap<(String, String), i64>, key: (String, String)) -> i64 {
    let counter = seen.entry(key).or_insert(0);
    let assigned = *counter;
    *counter += 1;
    assigned
}

/// Collapses whitespace and trims. A gloss with an embedded newline renders as a
/// broken heading, and a relation item with one silently becomes two relations.
fn sanitise_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Joins a multi-valued relation with the newline convention the schema uses,
/// dropping blanks and duplicates.
fn joined(items: &[String]) -> String {
    let mut out: Vec<String> = Vec::new();
    for item in items {
        let line = sanitise_line(item);
        if !line.is_empty() && !out.contains(&line) {
            out.push(line);
        }
    }
    out.join("\n")
}

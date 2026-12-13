//! Tests for the dictionary subsystem.
//!
//! The pure modules (`normalize`, `lemma`, `fuzzy`, `matches`) are exercised
//! directly. The service-shaped ones (`engine`, `providers::install`) run
//! against `Database::open_in_memory()`, the repo's hermetic pattern: no files,
//! no network, no fixtures on disk.
//!
//! Every expectation here is derived from the requirement — what a reader
//! should get — and asserted on observable output: the `LookupResult` the
//! popover renders, the rows a second install leaves behind, the string a
//! function returns. None of it asserts on which helper produced the result, so
//! the rules can be rewritten without rewriting the tests.

use std::collections::BTreeSet;

use crate::database::models::DictionaryPack;
use crate::database::Database;

use super::providers::{self, RawEntry, RawSense};
use super::{engine, fuzzy, lemma, matches, normalise};

// ---------------------------------------------------------------------------
// Fixtures and helpers
// ---------------------------------------------------------------------------

fn pack(id: &str) -> DictionaryPack {
    DictionaryPack {
        id: id.to_string(),
        language: "en".to_string(),
        name: "Test pack".to_string(),
        kind: "glossary".to_string(),
        version: "1".to_string(),
        entry_count: 0,
        installed_at: String::new(),
    }
}

fn sense(index: i64, gloss: &str) -> RawSense {
    RawSense {
        sense_index: index,
        gloss: gloss.to_string(),
        ..RawSense::default()
    }
}

fn sense_with(index: i64, gloss: &str, synonyms: &[&str]) -> RawSense {
    RawSense {
        sense_index: index,
        gloss: gloss.to_string(),
        synonyms: synonyms.iter().map(|s| s.to_string()).collect(),
        ..RawSense::default()
    }
}

fn entry(headword: &str, pos: &str, homograph: i64, senses: Vec<RawSense>) -> RawEntry {
    RawEntry {
        headword: headword.to_string(),
        pos: pos.to_string(),
        homograph,
        senses,
        ..RawEntry::default()
    }
}

fn ranked(mut raw: RawEntry, rank: i64) -> RawEntry {
    raw.frequency_rank = rank;
    raw
}

fn row_count(db: &Database, table: &str) -> i64 {
    db.conn()
        .lock()
        .unwrap()
        .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .unwrap()
}

/// The lemmas the engine fixture installs. Suggestions are checked against this
/// list rather than against a run of the code under test.
const FIXTURE_LEMMAS: &[&str] = &[
    "present", "go", "study", "bank", "separate", "several", "cafe",
];

fn engine_db() -> Database {
    let db = Database::open_in_memory().unwrap();
    providers::install(
        &db,
        &pack("words"),
        vec![
            // Two parts of speech, ranked, plus an unranked one, so the order
            // rule is observable.
            ranked(
                entry("present", "noun", 0, vec![sense(1, "the current moment")]),
                100,
            ),
            ranked(entry("present", "verb", 0, vec![sense(1, "to give")]), 50),
            entry("present", "adjective", 0, vec![sense(1, "being here")]),
            entry(
                "go",
                "verb",
                0,
                vec![sense_with(1, "to move", &["move", "travel"])],
            ),
            entry("study", "verb", 0, vec![sense(1, "to learn")]),
            // One lemma, two homographs: two entries with disjoint senses.
            entry(
                "bank",
                "noun",
                0,
                vec![
                    sense(2, "the edge of a river"),
                    sense(1, "a financial institution"),
                ],
            ),
            entry("bank", "noun", 1, vec![sense(1, "a flight manoeuvre")]),
            entry("separate", "adjective", 0, vec![sense(1, "apart")]),
            entry("several", "adjective", 0, vec![sense(1, "more than two")]),
            entry("cafe", "noun", 0, vec![sense(1, "a coffee house")]),
        ],
    )
    .unwrap();
    db
}

// ---------------------------------------------------------------------------
// normalize
// ---------------------------------------------------------------------------

#[test]
fn strips_a_trailing_english_possessive() {
    assert_eq!(normalise("Dog's").lowered, "dog");
    assert_eq!(normalise("dogs'").lowered, "dogs");
    // The typographic apostrophe a PDF text layer actually carries.
    assert_eq!(normalise("Dog\u{2019}s").lowered, "dog");
}

#[test]
fn strips_wrapping_quotes_and_punctuation() {
    assert_eq!(normalise("\u{201c}Dog,\u{201d}").lowered, "dog");
    assert_eq!(normalise("  (dog)  ").lowered, "dog");
    // Quoting wraps the possessive, so both come off.
    assert_eq!(normalise("\"dog's\"").lowered, "dog");
    // A hyphen is part of the word.
    assert_eq!(normalise("Well-known").lowered, "well-known");
}

#[test]
fn folds_diacritics_only_in_the_stripped_key() {
    let n = normalise("Caf\u{e9}");
    assert_eq!(n.lowered, "caf\u{e9}");
    assert_eq!(n.stripped, "cafe");
    // An unaccented word is its own strip.
    assert_eq!(normalise("cafe").stripped, "cafe");
}

#[test]
fn empty_and_whitespace_only_input_normalise_to_nothing() {
    for query in ["", "   ", "\t\n", "\u{2003}"] {
        let n = normalise(query);
        assert!(n.is_empty(), "{query:?} should be empty");
        assert!(n.stripped.is_empty(), "{query:?} should strip to empty");
    }
}

#[test]
fn cjk_is_left_exactly_as_selected() {
    let n = normalise("\u{300c}\u{8f9e}\u{66f8}\u{300d}");
    assert_eq!(n.lowered, "\u{300c}\u{8f9e}\u{66f8}\u{300d}");
    assert_eq!(n.stripped, "\u{300c}\u{8f9e}\u{66f8}\u{300d}");

    // One cased letter re-enables the ordinary rules.
    let mixed = normalise("PDF \u{8f9e}\u{66f8}");
    assert_eq!(mixed.lowered, "pdf \u{8f9e}\u{66f8}");
}

// ---------------------------------------------------------------------------
// lemma
// ---------------------------------------------------------------------------

#[test]
fn irregular_forms_resolve_to_their_lemma() {
    assert_eq!(lemma::lemma("went"), "go");
    assert_eq!(lemma::lemma("mice"), "mouse");
    assert_eq!(lemma::lemma("children"), "child");
    assert_eq!(lemma::lemma("ran"), "run");
    assert_eq!(lemma::lemma("wives"), "wife");
    assert_eq!(lemma::lemma("better"), "good");
}

#[test]
fn suffix_rules_resolve_the_regular_families() {
    assert_eq!(lemma::lemma("stories"), "story"); // -ies
    assert_eq!(lemma::lemma("cookies"), "cookie"); // the -ie family
    assert_eq!(lemma::lemma("boxes"), "box"); // -es after a sibilant
    assert_eq!(lemma::lemma("dogs"), "dog"); // bare -s
    assert_eq!(lemma::lemma("studied"), "study"); // -ied
    assert_eq!(lemma::lemma("walked"), "walk"); // -ed
    assert_eq!(lemma::lemma("running"), "run"); // -ing, doubled consonant
    assert_eq!(lemma::lemma("making"), "make"); // -ing, restored e
    assert_eq!(lemma::lemma("bigger"), "big"); // -er
    assert_eq!(lemma::lemma("biggest"), "big"); // -est
    assert_eq!(lemma::lemma("happily"), "happy"); // -ly
    assert_eq!(lemma::lemma("quickly"), "quick");
}

#[test]
fn a_word_that_is_already_a_lemma_is_unchanged() {
    assert_eq!(lemma::lemma("look"), "look");
    assert_eq!(lemma::lemma("sheep"), "sheep");
    assert_eq!(lemma::lemma("series"), "series");
    assert_eq!(lemma::lemma("from"), "from");
}

#[test]
fn the_input_is_always_the_first_candidate() {
    for word in ["look", "went", "leaves", "cookies", "running", "present"] {
        let candidates = lemma::candidates(word);
        assert_eq!(
            candidates.first().map(String::as_str),
            Some(word),
            "the exact form must never be displaced: {candidates:?}"
        );
    }
}

#[test]
fn ambiguous_forms_offer_both_lemmas() {
    // leaves is both the plural of leaf and a form of leave.
    let candidates = lemma::candidates("leaves");
    assert!(candidates.contains(&"leave".to_string()), "{candidates:?}");
    assert!(candidates.contains(&"leaf".to_string()), "{candidates:?}");
}

#[test]
fn the_candidate_list_is_capped() {
    let candidates = lemma::candidates("irregularlyingness");
    assert!(!candidates.is_empty());
    assert!(candidates.len() <= lemma::MAX_CANDIDATES);
}

// ---------------------------------------------------------------------------
// fuzzy
// ---------------------------------------------------------------------------

fn vocabulary(words: &[&str]) -> BTreeSet<String> {
    words.iter().map(|w| w.to_string()).collect()
}

#[test]
fn a_transposition_is_corrected_to_a_real_word() {
    let vocab = vocabulary(&["separate", "several", "sever", "serpent"]);
    let suggestions = fuzzy::suggest("seperate", &vocab);

    assert!(
        suggestions.contains(&"separate".to_string()),
        "expected separate, got {suggestions:?}"
    );
    assert!(suggestions.len() <= fuzzy::MAX_SUGGESTIONS);
}

#[test]
fn suggestions_are_always_installed_lemmas() {
    let vocab = vocabulary(&["separate", "several", "sever"]);
    let suggestions = fuzzy::suggest("seperate", &vocab);

    for suggestion in &suggestions {
        assert!(
            vocab.contains(suggestion),
            "{suggestion} is not a real lemma"
        );
        assert_ne!(suggestion, "seperate", "the query is not a correction");
    }
}

#[test]
fn an_empty_vocabulary_suggests_nothing() {
    assert!(fuzzy::suggest("seperate", &BTreeSet::new()).is_empty());
}

// ---------------------------------------------------------------------------
// matches
// ---------------------------------------------------------------------------

#[test]
fn wildcard_matches_runs_and_single_characters() {
    assert!(matches::wildcard_match("c*t", "cat"));
    assert!(matches::wildcard_match("c*t", "carpet"));
    assert!(matches::wildcard_match("c?t", "cat"));
    assert!(!matches::wildcard_match("c?t", "coat"));
    assert!(matches::wildcard_match("*", "anything"));
    assert!(matches::wildcard_match("C*T", "cat"));
    assert!(!matches::wildcard_match("dog", "cat"));
    assert!(matches::wildcard_match("", ""));
    assert!(!matches::wildcard_match("a", ""));
}

#[test]
fn a_pattern_with_regex_metacharacters_is_not_a_regex() {
    // A reader pasting a crossword clue must not get a panic.
    assert!(matches::wildcard_match("c*t(", "cat("));
    assert!(!matches::wildcard_match("c*t(", "cat"));
    assert!(matches::wildcard_match("a[bc]", "a[bc]"));
    assert!(matches::wildcard_match("a(b", "a(b"));
}

#[test]
fn crossword_enforces_the_solution_length() {
    assert!(matches::crossword_match("c?t", "cat"));
    assert!(matches::crossword_match("c*t", "cat"));
    // The grid has three squares; a four-letter answer does not fit.
    assert!(!matches::crossword_match("c*t", "coat"));
    assert!(!matches::crossword_match("c??t", "cat"));
    assert!(!matches::crossword_match("cat", "cats"));
}

#[test]
fn anagrams_are_multiset_equal_and_alphabetical() {
    let vocab = vocabulary(&["listen", "silent", "tinsel", "list", "listening"]);
    let found = matches::anagrams("listen", &vocab);
    assert_eq!(found, vec!["silent".to_string(), "tinsel".to_string()]);
    // The input itself is not an answer to its own anagram search.
    assert!(!found.contains(&"listen".to_string()));
}

#[test]
fn rhymes_rank_by_shared_suffix_then_alphabetically() {
    let vocab = vocabulary(&["station", "ration", "action", "dog", "nation"]);
    let found = matches::rhymes("nation", &vocab);

    // station and ration share "ation"; action shares only "tion".
    assert_eq!(
        found,
        vec![
            "ration".to_string(),
            "station".to_string(),
            "action".to_string()
        ]
    );
    assert!(
        !found.contains(&"nation".to_string()),
        "a word rhymes with itself only in a mirror"
    );
    assert!(!found.contains(&"dog".to_string()));
}

#[test]
fn a_single_shared_letter_is_not_a_rhyme() {
    let vocab = vocabulary(&["cat", "bat"]);
    // `cat` and `bat` share "at" — a rhyme.
    assert_eq!(matches::rhymes("cat", &vocab), vec!["bat".to_string()]);
    // `cat` and `dog` share nothing at the end.
    assert!(matches::rhymes("cat", &vocabulary(&["dog"])).is_empty());
}

// ---------------------------------------------------------------------------
// providers — WordNet
// ---------------------------------------------------------------------------

const WORDNET_INDEX: &str = "\
  1 This software and database is being provided to you, the LICENSEE, by
  License: WordNet 3.1
abandon v 2 0 2 0 01100123 01100234
dog n 1 0 1 0 02086723
nonsense
";

const WORDNET_DATA: &str = "\
01100123 29 v 03 abandon 0 leave 0 | forsake, leave behind
01100234 29 v 02 abandon 0 give_up 0 | give up with the intent of never claiming again
02086723 05 n 01 dog 0 | a domesticated carnivorous mammal
";

#[test]
fn wordnet_index_parses_to_entries_with_one_sense_per_synset() {
    let entries = providers::parse_wordnet(WORDNET_DATA, WORDNET_INDEX);

    // The licence header and the one-token line are skipped, not parsed.
    assert_eq!(entries.len(), 2, "{entries:?}");

    let abandon = entries
        .iter()
        .find(|e| e.headword == "abandon")
        .expect("abandon should be parsed");
    assert_eq!(abandon.pos, "verb");
    assert_eq!(abandon.senses.len(), 2, "two synsets, two senses");
    assert_eq!(abandon.senses[0].sense_index, 1);
    assert_eq!(abandon.senses[0].gloss, "forsake, leave behind");
    assert_eq!(abandon.senses[0].synonyms, vec!["leave".to_string()]);
    assert_eq!(abandon.senses[1].sense_index, 2);
    assert_eq!(
        abandon.senses[1].gloss,
        "give up with the intent of never claiming again"
    );
    // Multi-word lemmas keep their space, not their underscore.
    assert_eq!(abandon.senses[1].synonyms, vec!["give up".to_string()]);

    let dog = entries
        .iter()
        .find(|e| e.headword == "dog")
        .expect("dog should be parsed");
    assert_eq!(dog.pos, "noun");
    assert_eq!(dog.senses.len(), 1);
    assert_eq!(dog.senses[0].gloss, "a domesticated carnivorous mammal");
    assert!(dog.senses[0].synonyms.is_empty(), "dog has no synset peers");
}

// ---------------------------------------------------------------------------
// providers — Wiktionary
// ---------------------------------------------------------------------------

const WIKTIONARY: &str = r#"{"word":"dog","pos":"noun","etymology_text":"From Old English docga.","pronunciations":[{"ipa":"/dɒɡ/"},{"ipa":""}],"senses":[{"glosses":["a domesticated carnivore"],"examples":[{"text":"the dog barked"},"a stray dog"],"synonyms":["hound"],"antonyms":["cat"],"hypernyms":[{"word":"canine"}],"hyponyms":[],"tags":["countable"]}]}
{ this line is not json
{"word":"run","pos":"verb","senses":[{"glosses":["to move fast","to operate"],"synonyms":["sprint"]}]}
{"word":"cat","pos":"noun","senses":[]}
"#;

#[test]
fn a_malformed_wiktionary_line_is_skipped_and_the_rest_survive() {
    let entries = providers::parse_wiktionary_json(WIKTIONARY);

    // dog and run; the malformed line and the gloss-less entry are dropped.
    assert_eq!(entries.len(), 2, "{entries:?}");
    assert!(entries.iter().any(|e| e.headword == "dog"));
    assert!(entries.iter().any(|e| e.headword == "run"));
}

#[test]
fn wiktionary_senses_carry_glosses_examples_and_relations() {
    let entries = providers::parse_wiktionary_json(WIKTIONARY);
    let dog = entries.iter().find(|e| e.headword == "dog").unwrap();

    assert_eq!(dog.pos, "noun");
    assert_eq!(dog.ipa, "/d\u{252}\u{261}/");
    assert_eq!(dog.senses.len(), 1);
    let sense = &dog.senses[0];
    assert_eq!(sense.gloss, "a domesticated carnivore");
    assert_eq!(
        sense.examples,
        vec!["the dog barked".to_string(), "a stray dog".to_string()]
    );
    // Both relation shapes in the wild: bare strings and {"word": ...}.
    assert_eq!(sense.synonyms, vec!["hound".to_string()]);
    assert_eq!(sense.antonyms, vec!["cat".to_string()]);
    assert_eq!(sense.hypernyms, vec!["canine".to_string()]);
    assert_eq!(sense.labels, vec!["countable".to_string()]);
    assert_eq!(sense.etymology, "From Old English docga.");

    let run = entries.iter().find(|e| e.headword == "run").unwrap();
    assert_eq!(run.senses.len(), 2);
    assert_eq!(run.senses[0].sense_index, 1);
    assert_eq!(run.senses[1].sense_index, 2);
    assert_eq!(run.senses[1].gloss, "to operate");
}

// ---------------------------------------------------------------------------
// providers — glossary
// ---------------------------------------------------------------------------

#[test]
fn a_quoted_comma_stays_one_field() {
    let csv =
        "word,pos,definition\n\"bank\",noun,\"a financial institution, where money is kept\"\n";
    let entries = providers::parse_glossary_csv(csv);

    assert_eq!(entries.len(), 1, "{entries:?}");
    assert_eq!(entries[0].headword, "bank");
    assert_eq!(entries[0].pos, "noun");
    assert_eq!(
        entries[0].senses[0].gloss,
        "a financial institution, where money is kept"
    );
}

#[test]
fn repeated_glossary_rows_become_senses_of_one_entry() {
    let csv =
        "word,pos,definition\nbank,noun,a financial institution\nbank,noun,the edge of a river\n";
    let entries = providers::parse_glossary_csv(csv);

    assert_eq!(entries.len(), 1, "one word, one part of speech");
    assert_eq!(entries[0].senses.len(), 2);
    assert_eq!(entries[0].senses[0].gloss, "a financial institution");
    assert_eq!(entries[0].senses[1].gloss, "the edge of a river");
}

#[test]
fn the_two_column_glossary_form_has_no_part_of_speech() {
    let csv = "word,definition\nserendipity,finding something good by accident\n";
    let entries = providers::parse_glossary_csv(csv);

    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].headword, "serendipity");
    assert_eq!(entries[0].pos, "");
    assert_eq!(
        entries[0].senses[0].gloss,
        "finding something good by accident"
    );
}

#[test]
fn a_quoted_field_may_contain_a_newline() {
    let csv = "word,definition\nnote,\"line one\nline two\"\nnext,other\n";
    let entries = providers::parse_glossary_csv(csv);

    assert_eq!(entries.len(), 2, "the quoted newline is not a row break");
    assert_eq!(entries[0].headword, "note");
    // The newline survives parsing: it is inside a quoted field, and keeping
    // field boundaries intact is this parser's whole job. Collapsing it to a
    // space is `install`'s job, which means a reader-authored glossary and a
    // Wiktionary extract reach the database through the same sanitiser.
    assert_eq!(entries[0].senses[0].gloss, "line one\nline two");
    assert_eq!(entries[1].headword, "next");
}

// ---------------------------------------------------------------------------
// providers — install
// ---------------------------------------------------------------------------

#[test]
fn reinstalling_a_pack_replaces_it_instead_of_duplicating() {
    let db = Database::open_in_memory().unwrap();
    let raws = vec![entry(
        "bank",
        "noun",
        0,
        vec![sense(1, "a financial institution")],
    )];

    let first = providers::install(&db, &pack("p1"), raws.clone()).unwrap();
    assert_eq!(first, 1);
    assert_eq!(
        providers::install(&db, &pack("p1"), raws).unwrap(),
        1,
        "a reinstall writes the same number of entries"
    );

    assert_eq!(row_count(&db, "dictionary_entries"), 1);
    assert_eq!(row_count(&db, "dictionary_senses"), 1);
    assert_eq!(row_count(&db, "dictionary_packs"), 1);

    let count: i64 = db
        .conn()
        .lock()
        .unwrap()
        .query_row(
            "SELECT entry_count FROM dictionary_packs WHERE id = 'p1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn a_duplicate_identity_within_one_pack_is_refused_as_a_whole() {
    let db = Database::open_in_memory().unwrap();
    // Same (lemma, pos, homograph) twice: the pack contradicts its own identity
    // index. Nothing is written.
    let raws = vec![
        entry("bank", "noun", 0, vec![sense(1, "a financial institution")]),
        entry("bank", "noun", 0, vec![sense(1, "the edge of a river")]),
    ];

    let error = providers::install(&db, &pack("p1"), raws).unwrap_err();
    assert!(
        matches!(error, crate::errors::AppError::Database(_)),
        "expected a database error, got {error:?}"
    );

    assert_eq!(row_count(&db, "dictionary_entries"), 0);
    assert_eq!(row_count(&db, "dictionary_senses"), 0);
    assert_eq!(row_count(&db, "dictionary_packs"), 0);
}

#[test]
fn a_failure_half_way_through_an_import_rolls_back_everything() {
    let db = Database::open_in_memory().unwrap();
    let raws = vec![
        entry("bank", "noun", 0, vec![sense(1, "a financial institution")]),
        entry("river", "noun", 0, vec![sense(1, "flowing water")]),
    ];

    // Forcing the id source to repeat makes the second entry collide with the
    // first, after the first entry and its sense are already written.
    let error =
        providers::install_with_id_source(&db, &pack("p1"), raws, || "fixed-id".to_string())
            .unwrap_err();
    assert!(
        matches!(error, crate::errors::AppError::Database(_)),
        "expected a database error, got {error:?}"
    );

    assert_eq!(
        row_count(&db, "dictionary_packs"),
        0,
        "the pack row must go"
    );
    assert_eq!(row_count(&db, "dictionary_entries"), 0, "entries must go");
    assert_eq!(row_count(&db, "dictionary_senses"), 0, "senses must go");
}

#[test]
fn a_pack_without_a_language_is_rejected() {
    let db = Database::open_in_memory().unwrap();
    let mut unnamed = pack("p1");
    unnamed.language = "  ".to_string();

    let error = providers::install(&db, &unnamed, vec![]).unwrap_err();
    assert!(matches!(error, crate::errors::AppError::Dictionary(_)));
    assert_eq!(row_count(&db, "dictionary_packs"), 0);
}

// ---------------------------------------------------------------------------
// engine
// ---------------------------------------------------------------------------

#[test]
fn an_exact_hit_returns_every_entry_in_a_total_order() {
    let db = engine_db();
    let result = engine::lookup(&db, "present", "en").unwrap();

    assert!(result.found);
    assert_eq!(result.query, "present");
    assert_eq!(result.lemma, "present");
    assert_eq!(result.definitions.len(), 3, "{:?}", result.definitions);

    // Ranked first, most frequent first; the unranked entry (rank 0 does not
    // mean "most frequent", it means "unknown") sorts last.
    assert_eq!(result.definitions[0].entry.pos, "verb");
    assert_eq!(result.definitions[0].entry.frequency_rank, 50);
    assert_eq!(result.definitions[1].entry.pos, "noun");
    assert_eq!(result.definitions[2].entry.pos, "adjective");
    assert_eq!(result.definitions[0].senses[0].gloss, "to give");

    // Two lookups of the same word must not differ.
    let again = engine::lookup(&db, "present", "en").unwrap();
    assert_eq!(result, again);
}

#[test]
fn senses_come_back_in_sense_index_order() {
    let db = engine_db();
    let result = engine::lookup(&db, "bank", "en").unwrap();

    let noun = &result.definitions[0];
    assert_eq!(noun.entry.homograph, 0);
    assert_eq!(noun.senses.len(), 2);
    // Written 2 then 1; read back 1 then 2.
    assert_eq!(noun.senses[0].sense_index, 1);
    assert_eq!(noun.senses[0].gloss, "a financial institution");
    assert_eq!(noun.senses[1].sense_index, 2);
    assert_eq!(noun.senses[1].gloss, "the edge of a river");
}

#[test]
fn a_homograph_returns_two_entries_with_disjoint_senses() {
    let db = engine_db();
    let result = engine::lookup(&db, "bank", "en").unwrap();

    assert_eq!(result.definitions.len(), 2, "{:?}", result.definitions);
    assert_eq!(result.definitions[0].entry.homograph, 0);
    assert_eq!(result.definitions[1].entry.homograph, 1);
    assert_eq!(result.definitions[1].senses.len(), 1);
    assert_eq!(result.definitions[1].senses[0].gloss, "a flight manoeuvre");

    // Disjoint: the second entry knows nothing about the first's senses.
    assert!(!result.definitions[1]
        .senses
        .iter()
        .any(|s| s.gloss == result.definitions[0].senses[0].gloss));
}

#[test]
fn a_lemmatised_retry_reports_the_lemma_that_matched() {
    let db = engine_db();

    let past = engine::lookup(&db, "went", "en").unwrap();
    assert!(past.found);
    assert_eq!(
        past.query, "went",
        "the heading keeps what the reader clicked"
    );
    assert_eq!(past.lemma, "go", "the field carries what was found");
    assert_eq!(past.definitions.len(), 1);
    assert_eq!(past.definitions[0].entry.headword, "go");
    // Relations round-trip through the newline convention.
    assert_eq!(past.definitions[0].senses[0].synonyms, "move\ntravel");

    let plural = engine::lookup(&db, "studies", "en").unwrap();
    assert!(plural.found);
    assert_eq!(plural.lemma, "study");
}

#[test]
fn an_exact_entry_is_never_displaced_by_a_lemmatised_guess() {
    let db = Database::open_in_memory().unwrap();
    providers::install(
        &db,
        &pack("words"),
        vec![
            entry("look", "verb", 0, vec![sense(1, "to see")]),
            entry("loo", "noun", 0, vec![sense(1, "a toilet")]),
        ],
    )
    .unwrap();

    let result = engine::lookup(&db, "look", "en").unwrap();
    assert_eq!(result.lemma, "look");
    assert_eq!(result.definitions[0].entry.headword, "look");
}

#[test]
fn an_accented_query_falls_back_to_a_pack_without_accents() {
    let db = engine_db();
    let result = engine::lookup(&db, "caf\u{e9}", "en").unwrap();

    assert!(result.found, "café should reach cafe");
    assert_eq!(result.lemma, "cafe");
    assert_eq!(result.definitions[0].entry.headword, "cafe");
}

#[test]
fn a_miss_returns_real_lemmas_as_suggestions() {
    let db = engine_db();
    let result = engine::lookup(&db, "seperate", "en").unwrap();

    assert!(!result.found, "seperate is not in the pack");
    assert!(result.definitions.is_empty());
    assert!(
        result.suggestions.len() <= fuzzy::MAX_SUGGESTIONS,
        "{:?}",
        result.suggestions
    );
    assert!(
        result.suggestions.contains(&"separate".to_string()),
        "expected the typo to be corrected: {:?}",
        result.suggestions
    );
    for suggestion in &result.suggestions {
        assert!(
            FIXTURE_LEMMAS.contains(&suggestion.as_str()),
            "{suggestion} is not a lemma from an installed pack"
        );
    }
}

#[test]
fn a_word_nothing_resembles_is_a_miss_not_an_error() {
    let db = engine_db();
    let result = engine::lookup(&db, "qqqqqqqq", "en").unwrap();

    assert!(!result.found);
    assert!(result.definitions.is_empty());
    assert!(result.suggestions.is_empty(), "{:?}", result.suggestions);
}

#[test]
fn an_empty_selection_is_a_miss_and_never_an_error() {
    let db = engine_db();
    for query in ["", "   ", "--"] {
        let result = engine::lookup(&db, query, "en").unwrap();
        assert!(!result.found, "{query:?}");
        assert!(result.definitions.is_empty());
    }
}

#[test]
fn lookup_is_scoped_to_the_requested_language() {
    let db = engine_db();
    let french = engine::lookup(&db, "present", "fr").unwrap();
    assert!(!french.found, "the pack is English");
    assert!(french.suggestions.is_empty());
}

#[test]
fn an_unknown_word_uses_the_installed_vocabulary_not_the_query() {
    // A correction must be a word the reader's packs actually contain, which is
    // the whole difference between this and an edit of the input string.
    let db = engine_db();
    let result = engine::lookup(&db, "sevrall", "en").unwrap();

    assert!(!result.found);
    for suggestion in &result.suggestions {
        assert!(
            FIXTURE_LEMMAS.contains(&suggestion.as_str()),
            "{suggestion} was invented rather than looked up"
        );
    }
}

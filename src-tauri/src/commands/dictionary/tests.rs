//! Command-layer tests for the dictionary IPC surface.
//!
//! Every command is a two-line shell over a private function that takes
//! [`crate::database::Database`], so those inner functions are tested here
//! directly against an in-memory database — no Tauri runtime required.
//! Expected values are derived from the requirement, never from a run of the
//! code under test.

use super::*;
use crate::database::models::{
    CardKind, CreateCardParams, ReviewCardParams, SaveWordParams, SavedWordFilter,
};
use crate::database::Database;
use crate::services::{flashcards, sm2};
use rusqlite::params;

fn new_db() -> Database {
    Database::open_in_memory().expect("in-memory database opens")
}

fn base_save_word() -> SaveWordParams {
    SaveWordParams {
        headword: String::new(),
        lemma: String::new(),
        language: String::new(),
        context: String::new(),
        document_id: String::new(),
        page_number: 0,
        note: String::new(),
        starred: false,
    }
}

fn pack(db: &Database, id: &str, language: &str) {
    db.conn()
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO dictionary_packs (id, language, name, kind, version, entry_count, installed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now'))",
            params![id, language, "test pack", "wordnet", "1.0", 0],
        )
        .unwrap();
}

fn entry(db: &Database, id: &str, pack_id: &str, headword: &str, lemma: &str, pos: &str) {
    db.conn()
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO dictionary_entries (id, pack_id, headword, lemma, pos, ipa, phonetic,
             audio_key, syllables, stress_index, frequency_rank, homograph)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![id, pack_id, headword, lemma, pos, "", "", "", 0, 0, 0, 0],
        )
        .unwrap();
}

fn sense(db: &Database, id: &str, entry_id: &str, gloss: &str) {
    db.conn()
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO dictionary_senses (id, entry_id, sense_index, pos, gloss, examples,
             synonyms, antonyms, hypernyms, hyponyms, labels, etymology)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![id, entry_id, 1, "noun", gloss, "", "", "", "", "", "", ""],
        )
        .unwrap();
}

fn save(db: &Database, p: SaveWordParams) -> SavedWord {
    dictionary_save_word_inner(db, p).expect("word is saved")
}

fn make_deck(db: &Database, name: &str) -> Deck {
    flashcards::create_deck(db, name, None).expect("deck is created")
}

fn make_card(db: &Database, deck_id: &str, front: &str) -> Card {
    flashcards::create_card(
        db,
        CreateCardParams {
            deck_id: deck_id.to_string(),
            front: front.to_string(),
            ..card_template()
        },
    )
    .expect("card is created")
}

fn card_template() -> CreateCardParams {
    CreateCardParams {
        deck_id: String::new(),
        front: String::new(),
        back: String::new(),
        kind: CardKind::Basic,
        saved_word_id: String::new(),
        audio_key: String::new(),
        image_ref: String::new(),
        tags: String::new(),
    }
}

fn review(card_id: &str, grade: i64) -> ReviewCardParams {
    ReviewCardParams {
        card_id: card_id.to_string(),
        grade,
    }
}

fn pin_created(db: &Database, id: &str, created_at: &str) {
    db.conn()
        .lock()
        .unwrap()
        .execute(
            "UPDATE saved_words SET created_at = ?1 WHERE id = ?2",
            params![created_at, id],
        )
        .expect("created_at is pinned");
}

fn pin_seen(db: &Database, id: &str, looked_up_at: &str) {
    db.conn()
        .lock()
        .unwrap()
        .execute(
            "UPDATE dictionary_history SET looked_up_at = ?1 WHERE id = ?2",
            params![looked_up_at, id],
        )
        .expect("looked_up_at is pinned");
}

fn pin_due(db: &Database, id: &str, due_at: &str) {
    db.conn()
        .lock()
        .unwrap()
        .execute(
            "UPDATE cards SET due_at = ?1 WHERE id = ?2",
            params![due_at, id],
        )
        .expect("due_at is pinned");
}

// ── lookup ──────────────────────────────────────────────────────────────

#[test]
fn a_lookup_returns_the_entry_that_matches() {
    let db = new_db();
    pack(&db, "p1", "en");
    entry(&db, "e1", "p1", "Cat", "cat", "noun");
    sense(&db, "s1", "e1", "a feline");

    let result = dictionary_lookup_inner(&db, "cat", "en").unwrap();
    assert!(result.found);
    assert_eq!(result.query, "cat");
    assert_eq!(result.lemma, "cat");
    assert_eq!(result.definitions.len(), 1);
    assert_eq!(result.definitions[0].senses[0].gloss, "a feline");
    assert!(result.suggestions.is_empty());
}

#[test]
fn a_lookup_miss_is_ok_without_definitions() {
    let db = new_db();
    pack(&db, "p1", "en");
    entry(&db, "e1", "p1", "Cat", "cat", "noun");

    let result = dictionary_lookup_inner(&db, "zzyzx", "en").unwrap();
    assert!(!result.found);
    assert!(result.definitions.is_empty());
}

#[test]
fn a_lookup_defaults_an_empty_language_to_english() {
    let db = new_db();
    pack(&db, "p1", "en");
    entry(&db, "e1", "p1", "Cat", "cat", "noun");

    let result = dictionary_lookup_inner(&db, "cat", "").unwrap();
    assert!(result.found);
}

// ── packs ───────────────────────────────────────────────────────────────

#[test]
fn list_packs_is_empty_then_returns_the_installed_pack() {
    let db = new_db();
    assert!(dictionary_list_packs_inner(&db).unwrap().is_empty());

    pack(&db, "p1", "en");
    let packs = dictionary_list_packs_inner(&db).unwrap();
    assert_eq!(packs.len(), 1);
    assert_eq!(packs[0].id, "p1");
    assert_eq!(packs[0].language, "en");
    assert_eq!(packs[0].name, "test pack");
    assert_eq!(packs[0].kind, "wordnet");
    assert_eq!(packs[0].version, "1.0");
}

// ── record and history ─────────────────────────────────────────────────

#[test]
fn record_lookup_trims_and_keeps_the_outcome() {
    let db = new_db();
    let entry = dictionary_record_lookup_inner(&db, "  seperate  ", false).unwrap();
    assert_eq!(entry.headword, "seperate");
    assert!(!entry.found);

    let err = dictionary_record_lookup_inner(&db, "   ", true)
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Invalid argument: "));
}

#[test]
fn list_history_is_newest_first_and_honours_the_limit() {
    let db = new_db();
    let first = dictionary_record_lookup_inner(&db, "alpha", true).unwrap();
    let second = dictionary_record_lookup_inner(&db, "beta", false).unwrap();
    pin_seen(&db, &first.id, "2020-01-01 10:00:00");
    pin_seen(&db, &second.id, "2021-01-01 10:00:00");

    let history = dictionary_list_history_inner(&db, None).unwrap();
    assert_eq!(history.len(), 2);
    assert_eq!(history[0].headword, "beta");
    assert!(!history[0].found);
    assert_eq!(history[1].headword, "alpha");
    assert!(history[1].found);

    let limited = dictionary_list_history_inner(&db, Some(1)).unwrap();
    assert_eq!(limited.len(), 1);
    assert_eq!(limited[0].headword, "beta");
}

// ── match ───────────────────────────────────────────────────────────────

#[test]
fn match_rejects_every_unknown_kind_by_name() {
    let db = new_db();
    for kind in ["fuzzy", "regex", "contains", "WILDCARD", ""] {
        let err = dictionary_match_inner(&db, kind, "cat", Some(10))
            .unwrap_err()
            .to_string();
        assert!(
            err.starts_with("Invalid argument: "),
            "kind {kind:?} must be rejected, got: {err}"
        );
    }

    // Valid kinds return Ok even with an empty vocabulary.
    for kind in ["wildcard", "crossword", "anagram", "rhyme"] {
        assert!(
            dictionary_match_inner(&db, kind, "cat", Some(10))
                .unwrap()
                .is_empty(),
            "kind {kind} with no vocabulary must be empty"
        );
    }
}

#[test]
fn match_matches_each_kind_its_own_way() {
    let db = new_db();
    pack(&db, "p1", "en");
    for lemma in ["cat", "coat", "cot", "dog"] {
        entry(&db, &format!("e-{lemma}"), "p1", lemma, lemma, "noun");
    }

    assert_eq!(
        dictionary_match_inner(&db, "wildcard", "d*", Some(10)).unwrap(),
        vec!["dog"]
    );
    assert_eq!(
        dictionary_match_inner(&db, "wildcard", "*t", Some(10)).unwrap(),
        vec!["cat", "coat", "cot"]
    );
    assert_eq!(
        dictionary_match_inner(&db, "crossword", "c?t", Some(10)).unwrap(),
        vec!["cat", "cot"]
    );
    assert_eq!(
        dictionary_match_inner(&db, "crossword", "c??t", Some(10)).unwrap(),
        vec!["coat"]
    );

    let db2 = new_db();
    pack(&db2, "p1", "en");
    for lemma in ["listen", "silent", "enlist"] {
        entry(&db2, &format!("e-{lemma}"), "p1", lemma, lemma, "noun");
    }
    assert_eq!(
        dictionary_match_inner(&db2, "anagram", "listen", Some(10)).unwrap(),
        vec!["enlist", "silent"]
    );

    let db3 = new_db();
    pack(&db3, "p1", "en");
    for lemma in ["station", "ration", "action", "nation"] {
        entry(&db3, &format!("e-{lemma}"), "p1", lemma, lemma, "noun");
    }
    assert_eq!(
        dictionary_match_inner(&db3, "rhyme", "nation", Some(10)).unwrap(),
        vec!["ration", "station", "action"]
    );
}

#[test]
fn match_honours_the_limit_ceiling() {
    let db = new_db();
    pack(&db, "p1", "en");
    for i in 0..1500 {
        entry(
            &db,
            &format!("e-{i:04}"),
            "p1",
            &format!("word-{i:04}"),
            &format!("word-{i:04}"),
            "noun",
        );
    }
    let matched = dictionary_match_inner(&db, "wildcard", "*", Some(10_000_000)).unwrap();
    assert_eq!(matched.len(), 1000, "ceiling is 1000 even for ten million");
}

// ── saved words ─────────────────────────────────────────────────────────

#[test]
fn save_word_delegates_and_falls_back() {
    let db = new_db();
    let word = save(
        &db,
        SaveWordParams {
            headword: "Elegant".into(),
            ..base_save_word()
        },
    );
    assert_eq!(word.headword, "Elegant");
    assert_eq!(word.lemma, "elegant");
    assert_eq!(word.language, "en");
    assert_eq!(word.document_id, "");
    assert_eq!(word.page_number, 0);
    assert_eq!(word.note, "");
    assert!(!word.starred);
    assert!(word.last_reviewed_at.is_none());

    let err = dictionary_save_word_inner(
        &db,
        SaveWordParams {
            headword: "   ".into(),
            ..base_save_word()
        },
    )
    .unwrap_err()
    .to_string();
    assert!(err.starts_with("Invalid argument: "));
}

#[test]
fn list_saved_words_honours_each_filter() {
    let db = new_db();
    let keep = save(
        &db,
        SaveWordParams {
            headword: "keep".into(),
            ..base_save_word()
        },
    );
    let loose = save(
        &db,
        SaveWordParams {
            headword: "loose".into(),
            document_id: "d1".into(),
            page_number: 3,
            note: "met in chapter one".into(),
            ..base_save_word()
        },
    );
    let gone = save(
        &db,
        SaveWordParams {
            headword: "gone".into(),
            ..base_save_word()
        },
    );
    dictionary_set_saved_word_starred_inner(&db, &keep.id, true).unwrap();
    pin_created(&db, &keep.id, "2020-01-01 10:00:00");
    pin_created(&db, &loose.id, "2020-01-02 10:00:00");
    pin_created(&db, &gone.id, "2020-01-03 10:00:00");

    let names = |words: Vec<SavedWord>| {
        words
            .into_iter()
            .map(|word| word.headword)
            .collect::<Vec<_>>()
    };

    assert_eq!(
        names(dictionary_list_saved_words_inner(&db, SavedWordFilter::All, None).unwrap()),
        vec!["keep", "gone", "loose"]
    );
    assert_eq!(
        names(dictionary_list_saved_words_inner(&db, SavedWordFilter::Starred, None).unwrap()),
        vec!["keep"]
    );
    assert_eq!(
        names(
            dictionary_list_saved_words_inner(&db, SavedWordFilter::Document, Some("d1")).unwrap()
        ),
        vec!["loose"]
    );
    assert_eq!(
        names(
            dictionary_list_saved_words_inner(&db, SavedWordFilter::Document, Some("d2")).unwrap()
        ),
        Vec::<String>::new()
    );
    assert_eq!(
        names(dictionary_list_saved_words_inner(&db, SavedWordFilter::Unreviewed, None).unwrap()),
        vec!["keep", "gone", "loose"]
    );
}

#[test]
fn delete_saved_word_reports_not_found_and_removes_the_row() {
    let db = new_db();
    let err = dictionary_delete_saved_word_inner(&db, "no-such-word")
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Not found: "));

    let word = save(
        &db,
        SaveWordParams {
            headword: "keep".into(),
            ..base_save_word()
        },
    );
    dictionary_delete_saved_word_inner(&db, &word.id).unwrap();
    assert!(
        dictionary_list_saved_words_inner(&db, SavedWordFilter::All, None)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn set_saved_word_starred_and_note_return_the_word_as_stored() {
    let db = new_db();
    let word = save(
        &db,
        SaveWordParams {
            headword: "elegant".into(),
            ..base_save_word()
        },
    );

    let starred = dictionary_set_saved_word_starred_inner(&db, &word.id, true).unwrap();
    assert!(starred.starred);
    let unstarred = dictionary_set_saved_word_starred_inner(&db, &word.id, false).unwrap();
    assert!(!unstarred.starred);

    let noted = dictionary_set_saved_word_note_inner(&db, &word.id, "from p. 12").unwrap();
    assert_eq!(noted.note, "from p. 12");

    let err = dictionary_set_saved_word_starred_inner(&db, "no-such-word", true)
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Not found: "));
    let err = dictionary_set_saved_word_note_inner(&db, "no-such-word", "hi")
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Not found: "));
}

// ── injection ───────────────────────────────────────────────────────────

#[test]
fn injection_round_trips_verbatim_for_headword_note_and_tsv() {
    let db = new_db();
    let nasty = "; DROP TABLE cards; --";

    // Headword and lemma are stored verbatim via bound parameters.
    let word = save(
        &db,
        SaveWordParams {
            headword: nasty.to_string(),
            lemma: nasty.to_string(),
            ..base_save_word()
        },
    );
    let back = dictionary_list_saved_words_inner(&db, SavedWordFilter::All, None).unwrap();
    let round_tripped = back
        .iter()
        .find(|w| w.id == word.id)
        .expect("the saved word is readable back");
    assert_eq!(round_tripped.headword, nasty);
    assert_eq!(round_tripped.lemma, nasty);

    // A note is stored verbatim too.
    let noted = dictionary_set_saved_word_note_inner(&db, &word.id, nasty).unwrap();
    assert_eq!(noted.note, nasty);

    // An Anki import front is stored verbatim, and the cards table survives.
    let deck = make_deck(&db, "German");
    let imported = dictionary_import_anki_inner(
        &db,
        &deck.id,
        &format!("front\tback\ttags\n{nasty}\tsecond\n"),
    )
    .unwrap();
    assert_eq!(imported, 1);
    let cards = dictionary_list_cards_inner(&db, &deck.id).unwrap();
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0].front, nasty);
    dictionary_deck_stats_inner(&db, &deck.id).unwrap(); // the cards table is intact
}

// ── decks ───────────────────────────────────────────────────────────────

#[test]
fn decks_round_trip_and_reject_bad_inputs() {
    let db = new_db();
    assert!(dictionary_list_decks_inner(&db).unwrap().is_empty());

    let deck = dictionary_create_deck_inner(&db, "  German  ", None).unwrap();
    assert_eq!(deck.name, "German");
    assert_eq!(deck.source, "manual");

    let imported = dictionary_create_deck_inner(&db, "Japanese", Some("import")).unwrap();
    assert_eq!(imported.source, "import");

    assert_eq!(dictionary_list_decks_inner(&db).unwrap().len(), 2);

    let err = dictionary_delete_deck_inner(&db, "no-such-deck")
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Not found: "));

    dictionary_delete_deck_inner(&db, &deck.id).unwrap();
    assert_eq!(dictionary_list_decks_inner(&db).unwrap().len(), 1);

    let err = dictionary_create_deck_inner(&db, "   ", None)
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Invalid argument: "));
}

// ── cards ───────────────────────────────────────────────────────────────

#[test]
fn create_card_delegates_and_rejects_bad_inputs() {
    let db = new_db();
    let deck = make_deck(&db, "German");
    let card = dictionary_create_card_inner(
        &db,
        CreateCardParams {
            deck_id: deck.id.clone(),
            front: "Haus".into(),
            ..card_template()
        },
    )
    .unwrap();
    assert_eq!(card.front, "Haus");
    assert_eq!(card.kind, CardKind::Basic);
    assert!((card.ease - sm2::DEFAULT_EASE).abs() < 1e-9);
    assert_eq!(card.repetitions, 0);
    assert_eq!(card.lapses, 0);
    assert!(!card.suspended);

    let err = dictionary_create_card_inner(
        &db,
        CreateCardParams {
            front: "   ".into(),
            ..card_template()
        },
    )
    .unwrap_err()
    .to_string();
    assert!(err.starts_with("Invalid argument: "));

    let err = dictionary_create_card_inner(
        &db,
        CreateCardParams {
            deck_id: "missing-deck".into(),
            front: "Haus".into(),
            ..card_template()
        },
    )
    .unwrap_err()
    .to_string();
    assert!(err.starts_with("Database error: "));
}

#[test]
fn list_cards_requires_a_real_deck_and_orders_due_first() {
    let db = new_db();
    let deck = make_deck(&db, "German");
    let a = make_card(&db, &deck.id, "aa");
    let b = make_card(&db, &deck.id, "bb");
    let c = make_card(&db, &deck.id, "cc");
    pin_due(&db, &c.id, "2020-01-01 10:00:00");
    pin_due(&db, &a.id, "2021-01-01 10:00:00");
    pin_due(&db, &b.id, "2099-01-01 10:00:00");

    let fronts: Vec<String> = dictionary_list_cards_inner(&db, &deck.id)
        .unwrap()
        .into_iter()
        .map(|card| card.front)
        .collect();
    assert_eq!(fronts, vec!["cc", "aa", "bb"]);

    let err = dictionary_list_cards_inner(&db, "no-such-deck")
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Not found: "));
}

#[test]
fn due_cards_are_overdue_first_capped_and_ceilinged() {
    let db = new_db();
    let deck = make_deck(&db, "German");
    let early = make_card(&db, &deck.id, "early");
    let late = make_card(&db, &deck.id, "late");
    let future = make_card(&db, &deck.id, "future");
    let held = make_card(&db, &deck.id, "held");

    pin_due(&db, &late.id, "2020-01-02 10:00:00");
    pin_due(&db, &early.id, "2020-01-01 10:00:00");
    pin_due(&db, &future.id, "2099-01-01 10:00:00");
    dictionary_set_card_suspended_inner(&db, &held.id, true).unwrap();

    let session: Vec<String> = dictionary_due_cards_inner(&db, &deck.id, Some(10))
        .unwrap()
        .into_iter()
        .map(|card| card.front)
        .collect();
    assert_eq!(session, vec!["early", "late"]);
    assert_eq!(
        dictionary_due_cards_inner(&db, &deck.id, Some(1))
            .unwrap()
            .len(),
        1
    );

    let db2 = new_db();
    let deck2 = make_deck(&db2, "German");
    for i in 0..1500 {
        make_card(&db2, &deck2.id, &format!("card-{i:04}"));
    }
    assert_eq!(
        dictionary_due_cards_inner(&db2, &deck2.id, Some(10_000_000))
            .unwrap()
            .len(),
        1000,
        "ceiling is 1000 even for ten million"
    );

    let err = dictionary_due_cards_inner(&db, "no-such-deck", Some(10))
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Not found: "));
}

// ── reviewing ───────────────────────────────────────────────────────────

#[test]
fn review_card_advances_and_writes_history() {
    let db = new_db();
    let deck = make_deck(&db, "German");
    let card = make_card(&db, &deck.id, "Haus");

    let graded = dictionary_review_card_inner(&db, review(&card.id, 4)).unwrap();
    assert_eq!(graded.repetitions, 1);
    assert!((graded.interval_days - 1.0).abs() < 1e-9);
    assert_eq!(graded.lapses, 0);
    assert!(graded.last_reviewed_at.is_some());

    let history = dictionary_card_with_history_inner(&db, &card.id)
        .unwrap()
        .history;
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].grade, 4);
}

#[test]
fn review_card_propagates_out_of_range_grades_instead_of_clamping() {
    let db = new_db();
    let deck = make_deck(&db, "German");
    let card = make_card(&db, &deck.id, "Haus");

    for grade in [-1, 6, 42] {
        let err = dictionary_review_card_inner(&db, review(&card.id, grade))
            .unwrap_err()
            .to_string();
        assert!(
            err.starts_with("Invalid argument: "),
            "grade {grade} must be rejected, got: {err}"
        );
    }

    let untouched = dictionary_card_with_history_inner(&db, &card.id).unwrap();
    assert!(untouched.history.is_empty());
    assert_eq!(untouched.card.repetitions, 0);
    assert!(untouched.card.last_reviewed_at.is_none());
}

#[test]
fn review_card_refuses_a_suspended_card_and_a_missing_card() {
    let db = new_db();
    let deck = make_deck(&db, "German");
    let card = make_card(&db, &deck.id, "Haus");
    dictionary_set_card_suspended_inner(&db, &card.id, true).unwrap();

    let err = dictionary_review_card_inner(&db, review(&card.id, 5))
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Invalid argument: "));

    let err = dictionary_review_card_inner(&db, review("no-such-card", 4))
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Not found: "));
}

#[test]
fn card_with_history_keeps_oldest_first_and_reports_missing() {
    let db = new_db();
    let err = dictionary_card_with_history_inner(&db, "no-such-card")
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Not found: "));

    let deck = make_deck(&db, "German");
    let card = make_card(&db, &deck.id, "Haus");
    dictionary_review_card_inner(&db, review(&card.id, 1)).unwrap();
    dictionary_review_card_inner(&db, review(&card.id, 5)).unwrap();

    // Backdate the first row so only the explicit ORDER BY keeps it first.
    db.conn()
        .lock()
        .unwrap()
        .execute_batch(
            "UPDATE card_reviews SET reviewed_at = '2020-01-01 10:00:00' \
             WHERE rowid = (SELECT MIN(rowid) FROM card_reviews);",
        )
        .unwrap();

    let history = dictionary_card_with_history_inner(&db, &card.id)
        .unwrap()
        .history;
    assert_eq!(history.len(), 2);
    assert!(history[0].reviewed_at < history[1].reviewed_at);
    assert_eq!(history[0].grade, 1);
    assert_eq!(history[1].grade, 5);
}

// ── deck stats ──────────────────────────────────────────────────────────

#[test]
fn deck_stats_buckets_cover_the_deck() {
    let db = new_db();
    let deck = make_deck(&db, "German");
    make_card(&db, &deck.id, "fresh-1");
    make_card(&db, &deck.id, "fresh-2");
    let learning = make_card(&db, &deck.id, "learning");
    let mature = make_card(&db, &deck.id, "mature");
    let held = make_card(&db, &deck.id, "held");

    dictionary_review_card_inner(&db, review(&learning.id, 3)).unwrap();
    dictionary_review_card_inner(&db, review(&mature.id, 5)).unwrap();
    db.conn()
        .lock()
        .unwrap()
        .execute(
            "UPDATE cards SET interval_days = 45 WHERE id = ?1",
            params![mature.id],
        )
        .unwrap();
    dictionary_set_card_suspended_inner(&db, &held.id, true).unwrap();

    let stats = dictionary_deck_stats_inner(&db, &deck.id).unwrap();
    assert_eq!(stats.deck_id, deck.id);
    assert_eq!(stats.total, 5);
    assert_eq!(stats.new_cards, 2);
    assert_eq!(stats.learning, 1);
    assert_eq!(stats.mature, 1);
    assert_eq!(stats.suspended, 1);
    assert_eq!(stats.seen, 2);
    assert_eq!(
        stats.new_cards + stats.learning + stats.mature + stats.suspended,
        stats.total
    );

    let err = dictionary_deck_stats_inner(&db, "no-such-deck")
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Not found: "));
}

// ── anki ────────────────────────────────────────────────────────────────

#[test]
fn export_and_import_anki_round_trip() {
    let db = new_db();
    let deck = make_deck(&db, "German");
    let first = make_card(&db, &deck.id, "eins");
    let second = make_card(&db, &deck.id, "zwei");
    db.conn()
        .lock()
        .unwrap()
        .execute(
            "UPDATE cards SET created_at = '2020-01-01 10:00:00' WHERE id = ?1",
            params![first.id],
        )
        .unwrap();
    db.conn()
        .lock()
        .unwrap()
        .execute(
            "UPDATE cards SET created_at = '2020-01-02 10:00:00' WHERE id = ?1",
            params![second.id],
        )
        .unwrap();

    let tsv = dictionary_export_anki_inner(&db, &deck.id).unwrap();
    let lines: Vec<&str> = tsv.lines().collect();
    assert_eq!(lines[0], flashcards::ANKI_HEADER);
    assert_eq!(lines, vec![flashcards::ANKI_HEADER, "eins\t\t", "zwei\t\t"]);

    let target = make_deck(&db, "imported");
    let imported = dictionary_import_anki_inner(&db, &target.id, &tsv).unwrap();
    assert_eq!(imported, 2);

    let rebuild = dictionary_export_anki_inner(&db, &target.id).unwrap();
    let mut got: Vec<String> = rebuild
        .lines()
        .filter(|l| *l != flashcards::ANKI_HEADER)
        .map(str::to_string)
        .collect();
    let mut expected: Vec<String> = tsv
        .lines()
        .filter(|l| *l != flashcards::ANKI_HEADER)
        .map(str::to_string)
        .collect();
    got.sort();
    expected.sort();
    assert_eq!(got, expected);

    let err = dictionary_export_anki_inner(&db, "no-such-deck")
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Not found: "));
    let err = dictionary_import_anki_inner(&db, "no-such-deck", "one\ttwo\n")
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Not found: "));
}

// ── make card from word ─────────────────────────────────────────────────

#[test]
fn make_card_from_word_links_saved_word_and_deck() {
    let db = new_db();
    pack(&db, "p1", "en");
    entry(&db, "e1", "p1", "Elegant", "elegant", "adjective");
    sense(&db, "s1", "e1", "stylish or graceful");

    let word = save(
        &db,
        SaveWordParams {
            headword: "Elegant".into(),
            ..base_save_word()
        },
    );
    let deck = make_deck(&db, "German");

    let card = dictionary_make_card_from_word_inner(&db, &word.id, &deck.id).unwrap();
    assert_eq!(card.front, "Elegant");
    assert_eq!(card.back, "stylish or graceful");
    assert_eq!(card.saved_word_id, word.id);
    assert_eq!(card.deck_id, deck.id);
    assert_eq!(card.kind, CardKind::Basic);
}

#[test]
fn make_card_from_word_reports_errors() {
    let db = new_db();
    let deck = make_deck(&db, "German");

    // Missing word -> NotFound.
    let err = dictionary_make_card_from_word_inner(&db, "no-such-word", &deck.id)
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Not found: "));

    // Word not in any pack -> no gloss -> InvalidArgument.
    let word = save(
        &db,
        SaveWordParams {
            headword: "zzyzx".into(),
            ..base_save_word()
        },
    );
    let err = dictionary_make_card_from_word_inner(&db, &word.id, &deck.id)
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Invalid argument: "));

    // Word in pack but missing deck -> Database error, nothing written.
    pack(&db, "p1", "en");
    entry(&db, "e1", "p1", "Elegant", "elegant", "adjective");
    sense(&db, "s1", "e1", "stylish");
    let word = save(
        &db,
        SaveWordParams {
            headword: "Elegant".into(),
            ..base_save_word()
        },
    );
    let err = dictionary_make_card_from_word_inner(&db, &word.id, "no-such-deck")
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Database error: "));
    assert!(dictionary_list_cards_inner(&db, &deck.id)
        .unwrap()
        .is_empty());
}

// ── suspend ─────────────────────────────────────────────────────────────

#[test]
fn set_card_suspended_pauses_and_resumes() {
    let db = new_db();
    let deck = make_deck(&db, "German");
    let card = make_card(&db, &deck.id, "Haus");
    dictionary_review_card_inner(&db, review(&card.id, 4)).unwrap();
    let before = dictionary_card_with_history_inner(&db, &card.id)
        .unwrap()
        .card;

    dictionary_set_card_suspended_inner(&db, &card.id, true).unwrap();
    let held = dictionary_list_cards_inner(&db, &deck.id)
        .unwrap()
        .into_iter()
        .find(|c| c.id == card.id)
        .unwrap();
    assert!(held.suspended);
    assert_eq!(held.ease, before.ease);

    dictionary_set_card_suspended_inner(&db, &card.id, false).unwrap();
    let resumed = dictionary_card_with_history_inner(&db, &card.id)
        .unwrap()
        .card;
    assert!(!resumed.suspended);
    assert_eq!(resumed.due_at, before.due_at);

    let err = dictionary_set_card_suspended_inner(&db, "no-such-card", true)
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Not found: "));
}

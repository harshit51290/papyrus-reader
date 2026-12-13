//! Saved vocabulary and the lookup history (features 401–412, 432, 438).
//!
//! A saved word is the reader's *decision* that a word matters — one row per
//! lemma, per place it was met. Two shapes live here, and they earn their
//! separation:
//!
//! - **`saved_words` is a collection, `dictionary_history` is a log.** A saved
//!   word is edited (starred, noted, eventually turned into a card); a lookup
//!   is written once and never edited again. Collapsing them would make
//!   "words I kept" indistinguishable from "words I typed into the popover,
//!   including the ones that were not found".
//! - **Re-saving is idempotent** (feature 405): the identity index on
//!   `(lemma, language, document_id, page_number)` makes a second save of the
//!   word in the same place return the row that is already there rather than
//!   duplicating it. First save wins, deliberately — the context the reader
//!   met the word in is part of what they chose to keep.
//!
//! The lookup history is a capped, newest-first timeline. The
//! `idx_dict_history_recent` index (`looked_up_at, id`) carries both the
//! meaning and the cap: newest first, and the id tie-breaks two lookups
//! inside one clock second so the order is stable between reads.

use rusqlite::{params, OptionalExtension};

use crate::database::models::{
    Card, CardKind, CreateCardParams, DictionaryHistoryEntry, SaveWordParams, SavedWord,
    SavedWordFilter,
};
use crate::database::Database;
use crate::errors::{AppError, AppResult};

/// How many lookup-history rows the reader's timeline keeps (feature 438).
///
/// Popovers fly open dozens of times a reading session, and an uncapped
/// history would grow forever on disk while nobody reads the bottom of it.
/// The cap keeps the trail to the recent past, which is the part anyone
/// looks at — the same rule bookmarks apply to their reading history.
pub const LOOKUP_HISTORY_LIMIT: i64 = 500;

/// Every saved-word column, in [`SavedWord`]'s field order — the read shape
/// all saved-word queries share.
const WORD_COLUMNS: &str = "id, headword, lemma, language, context, document_id, \
     page_number, note, starred, created_at, last_reviewed_at";

fn map_word(row: &rusqlite::Row<'_>) -> rusqlite::Result<SavedWord> {
    Ok(SavedWord {
        id: row.get(0)?,
        headword: row.get(1)?,
        lemma: row.get(2)?,
        language: row.get(3)?,
        context: row.get(4)?,
        document_id: row.get(5)?,
        page_number: row.get(6)?,
        note: row.get(7)?,
        starred: row.get(8)?,
        created_at: row.get(9)?,
        last_reviewed_at: row.get(10)?,
    })
}

fn map_history(row: &rusqlite::Row<'_>) -> rusqlite::Result<DictionaryHistoryEntry> {
    Ok(DictionaryHistoryEntry {
        id: row.get(0)?,
        headword: row.get(1)?,
        found: row.get(2)?,
        looked_up_at: row.get(3)?,
    })
}

fn lock(db: &Database) -> AppResult<std::sync::MutexGuard<'_, rusqlite::Connection>> {
    db.conn().lock().map_err(|e| AppError::Other(e.to_string()))
}

// ── saved words ──────────────────────────────────────────────────────

/// Saves a word (feature 401), or returns the row an earlier save made.
///
/// The identity is `(lemma, language, document_id, page_number)`, which is
/// what a re-save of the *same* word in the *same* place means. Re-saving
/// keeps the first row exactly as it was — including its context and note —
/// because the reader asked for a word they already kept, and the answer is
/// "here it is", not a conflict.
///
/// A blank `lemma` falls back to the lowercased `headword`: the lookup
/// engine's lemmatiser is not reachable from every path that saves a word
/// (the reader may save straight from a selection), and an empty lemma would
/// make the identity index a no-op for them.
///
/// # Errors
/// [`AppError::InvalidArgument`] when the headword is blank.
pub fn save_word(db: &Database, p: SaveWordParams) -> AppResult<SavedWord> {
    let headword = p.headword.trim().to_string();
    if headword.is_empty() {
        return Err(AppError::InvalidArgument("a word needs a text".into()));
    }
    let lemma = if p.lemma.trim().is_empty() {
        headword.to_lowercase()
    } else {
        p.lemma.trim().to_string()
    };
    // `language` reads as the collection language when the caller leaves it
    // off: the identity index treats a blank language the same way a blank
    // lemma would be treated — as identity that cannot be matched again.
    let language = if p.language.trim().is_empty() {
        "en".to_string()
    } else {
        p.language.trim().to_string()
    };
    let document_id = p.document_id.trim().to_string();
    let page_number = p.page_number.max(0);

    let conn = lock(db)?;

    // First save wins: look before writing, so a re-save is a read rather
    // than a constructed conflict.
    let existing: Option<SavedWord> = conn
        .query_row(
            &format!(
                "SELECT {WORD_COLUMNS} FROM saved_words \
                 WHERE lemma = ?1 AND language = ?2 AND document_id = ?3 AND page_number = ?4"
            ),
            params![lemma, language, document_id, page_number],
            map_word,
        )
        .optional()?;
    if let Some(found) = existing {
        return Ok(found);
    }

    let id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO saved_words (id, headword, lemma, language, context, document_id, \
             page_number, note, starred) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            id,
            headword,
            lemma,
            language,
            p.context,
            document_id,
            page_number,
            p.note,
            i64::from(p.starred)
        ],
    )?;
    conn.query_row(
        &format!("SELECT {WORD_COLUMNS} FROM saved_words WHERE id = ?1"),
        params![id],
        map_word,
    )
    .map_err(Into::into)
}

/// Lists saved words (features 403, 404, 432).
///
/// Starred words lead, then the newest met first, then the id tie-breaks two
/// saves inside one clock second. `filter` is a closed set — see
/// [`SavedWordFilter`] — and `document_id` only matters to
/// [`SavedWordFilter::Document`], which narrows to the words met in one
/// document.
pub fn list_saved_words(
    db: &Database,
    filter: SavedWordFilter,
    document_id: Option<&str>,
) -> AppResult<Vec<SavedWord>> {
    let conn = lock(db)?;

    let mut sql = format!("SELECT {WORD_COLUMNS} FROM saved_words");
    match filter {
        SavedWordFilter::All => {}
        SavedWordFilter::Starred => sql.push_str(" WHERE starred = 1"),
        // `None` reads as the empty document id: a word saved outside any
        // document is a real row of the saved list, not an absence.
        SavedWordFilter::Document => sql.push_str(&format!(
            " WHERE document_id = '{}'",
            document_id.unwrap_or("").replace('\'', "''")
        )),
        SavedWordFilter::Unreviewed => sql.push_str(" WHERE last_reviewed_at IS NULL"),
    }
    sql.push_str(" ORDER BY starred DESC, created_at DESC, id ASC");

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], map_word)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Deletes a saved word.
///
/// The flashcards made from it are *not* touched: a card's `saved_word_id`
/// is provenance, not a live foreign key, so the reader's review history
/// survives a cleanup of the saved list.
///
/// # Errors
/// [`AppError::NotFound`] for a word that does not exist.
pub fn delete_saved_word(db: &Database, word_id: &str) -> AppResult<()> {
    let conn = lock(db)?;
    let changed = conn.execute("DELETE FROM saved_words WHERE id = ?1", params![word_id])?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("saved word {word_id}")));
    }
    Ok(())
}

/// Stars (or unstars) a saved word — the pin to the top of the list
/// (feature 406).
///
/// # Errors
/// [`AppError::NotFound`] for a word that does not exist.
pub fn set_saved_word_starred(db: &Database, word_id: &str, starred: bool) -> AppResult<()> {
    let conn = lock(db)?;
    let changed = conn.execute(
        "UPDATE saved_words SET starred = ?2 WHERE id = ?1",
        params![word_id, i64::from(starred)],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("saved word {word_id}")));
    }
    Ok(())
}

/// Sets (or clears) the reader's note on a saved word (feature 407).
///
/// # Errors
/// [`AppError::NotFound`] for a word that does not exist.
pub fn set_saved_word_note(db: &Database, word_id: &str, note: &str) -> AppResult<()> {
    let conn = lock(db)?;
    let changed = conn.execute(
        "UPDATE saved_words SET note = ?2 WHERE id = ?1",
        params![word_id, note],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("saved word {word_id}")));
    }
    Ok(())
}

/// Turns a saved word into its first flashcard (feature 409).
///
/// The front is the headword, the back is `gloss` — passed in as a parameter
/// so this service stays decoupled from the lookup engine; the caller decides
/// where the definition came from. Either way it is text on the back of a
/// card. The new card carries `saved_word_id`, which is what links the review
/// session back to the word it is teaching and what the feature-432
/// reviewed counts read.
///
/// # Errors
/// [`AppError::InvalidArgument`] for a blank gloss — a card with nothing on
/// the back opens the reader's first review session as an invitation to
/// memorise nothing. [`AppError::NotFound`] for a missing saved word;
/// [`AppError::Database`] when the deck does not exist (the foreign key is
/// what keeps it honest).
pub fn make_card_from_saved_word(
    db: &Database,
    saved_word_id: &str,
    deck_id: &str,
    gloss: &str,
) -> AppResult<Card> {
    if gloss.trim().is_empty() {
        return Err(AppError::InvalidArgument(
            "a card from a saved word needs a gloss on the back".into(),
        ));
    }
    let word = {
        let conn = lock(db)?;
        conn.query_row(
            &format!("SELECT {WORD_COLUMNS} FROM saved_words WHERE id = ?1"),
            params![saved_word_id],
            map_word,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("saved word {saved_word_id}")))?
    };

    crate::services::flashcards::create_card(
        db,
        CreateCardParams {
            deck_id: deck_id.to_string(),
            front: word.headword.clone(),
            back: gloss.to_string(),
            kind: CardKind::Basic,
            saved_word_id: saved_word_id.to_string(),
            audio_key: String::new(),
            image_ref: String::new(),
            tags: String::new(),
        },
    )
}

// ── lookup history (feature 438) ─────────────────────────────────────

/// Records one lookup.
///
/// Words that *were not found* are recorded too: "I looked `seperate` up and
/// got nothing" is exactly what a reader asking *what did I look up before?*
/// means. The table is trimmed to its newest [`LOOKUP_HISTORY_LIMIT`] rows
/// with the same read order the timeline uses, so what a reader just looked
/// up is exactly what survives a cap.
///
/// # Errors
/// [`AppError::InvalidArgument`] for a blank headword.
pub fn record_lookup(
    db: &Database,
    headword: &str,
    found: bool,
) -> AppResult<DictionaryHistoryEntry> {
    let headword = headword.trim().to_string();
    if headword.is_empty() {
        return Err(AppError::InvalidArgument(
            "a lookup history entry needs a word".into(),
        ));
    }

    let id = uuid::Uuid::new_v4().to_string();
    let conn = lock(db)?;
    conn.execute(
        "INSERT INTO dictionary_history (id, headword, found) VALUES (?1, ?2, ?3)",
        params![id, headword, i64::from(found)],
    )?;
    conn.execute(
        "DELETE FROM dictionary_history WHERE id NOT IN (\
             SELECT id FROM dictionary_history \
             ORDER BY looked_up_at DESC, id ASC LIMIT ?1\
         )",
        params![LOOKUP_HISTORY_LIMIT],
    )?;
    conn.query_row(
        "SELECT id, headword, found, looked_up_at FROM dictionary_history WHERE id = ?1",
        params![id],
        map_history,
    )
    .map_err(Into::into)
}

/// The reader's recent lookups, newest first (feature 438).
pub fn list_lookup_history(db: &Database) -> AppResult<Vec<DictionaryHistoryEntry>> {
    let conn = lock(db)?;
    let mut stmt = conn.prepare(
        "SELECT id, headword, found, looked_up_at FROM dictionary_history \
         ORDER BY looked_up_at DESC, id ASC",
    )?;
    let rows = stmt.query_map([], map_history)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// How many saved words the reader has been drilled on (feature 432).
///
/// Returns `("reviewed", n)` and `("unreviewed", m)` — a plain name-count
/// list rather than a struct, because the frontend renders these as two
/// badges, and a struct would be a schema for a shape the UI spells
/// differently next iteration.
///
/// A word is *reviewed* when a card made from it has been graded once: the
/// `last_reviewed_at` stamp written by
/// [`crate::services::flashcards::review_card`] is the signal.
pub fn review_stats(db: &Database) -> AppResult<Vec<(String, i64)>> {
    let conn = lock(db)?;
    conn.query_row(
        "SELECT \
            COALESCE(SUM(CASE WHEN last_reviewed_at IS NOT NULL THEN 1 ELSE 0 END), 0), \
            COALESCE(SUM(CASE WHEN last_reviewed_at IS NULL THEN 1 ELSE 0 END), 0) \
         FROM saved_words",
        [],
        |row| {
            Ok(vec![
                ("reviewed".into(), row.get(0)?),
                ("unreviewed".into(), row.get(1)?),
            ])
        },
    )
    .map_err(Into::into)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::models::SavedWordFilter::{All, Document, Starred, Unreviewed};

    // ── fixture ──────────────────────────────────────────────────────────

    fn db() -> Database {
        Database::open_in_memory().expect("in-memory database opens")
    }

    /// A default save: English, nowhere in particular, nothing on it.
    fn word(headword: &str) -> SaveWordParams {
        SaveWordParams {
            headword: headword.to_string(),
            lemma: headword.to_lowercase(),
            language: "en".into(),
            context: String::new(),
            document_id: String::new(),
            page_number: 0,
            note: String::new(),
            starred: false,
        }
    }

    fn saved(db: &Database, p: SaveWordParams) -> SavedWord {
        save_word(db, p).expect("word is saved")
    }

    fn star(db: &Database, word_id: &str, starred: bool) {
        set_saved_word_starred(db, word_id, starred).expect("star is set");
    }

    /// Pins `created_at` on one saved word. Two saves inside one clock second
    /// tie on `created_at` and only their random uuid breaks the tie, which
    /// no test may rely on.
    fn pin_created(db: &Database, word_id: &str, created_at: &str) {
        db.conn()
            .lock()
            .unwrap()
            .execute(
                "UPDATE saved_words SET created_at = ?1 WHERE id = ?2",
                params![created_at, word_id],
            )
            .expect("created_at is pinned");
    }

    /// Pins `looked_up_at` on one history row, for the same reason.
    fn pin_seen(db: &Database, entry_id: &str, looked_up_at: &str) {
        db.conn()
            .lock()
            .unwrap()
            .execute(
                "UPDATE dictionary_history SET looked_up_at = ?1 WHERE id = ?2",
                params![looked_up_at, entry_id],
            )
            .expect("looked_up_at is pinned");
    }

    // ── saving ───────────────────────────────────────────────────────────

    #[test]
    fn a_word_round_trips_with_its_defaults() {
        let db = db();
        let word = saved(&db, word("Elegant"));
        assert_eq!(word.headword, "Elegant");
        assert_eq!(word.lemma, "elegant");
        assert_eq!(word.language, "en");
        assert_eq!(word.document_id, "");
        assert_eq!(word.page_number, 0);
        assert_eq!(word.note, "");
        assert!(!word.starred);
        assert!(word.last_reviewed_at.is_none());
    }

    #[test]
    fn a_blank_headword_is_rejected() {
        let db = db();
        for blank in ["", "   ", "\t\n"] {
            assert!(
                matches!(
                    save_word(
                        &db,
                        SaveWordParams {
                            headword: blank.into(),
                            ..word("ignored")
                        }
                    ),
                    Err(AppError::InvalidArgument(_))
                ),
                "headword {blank:?} must be rejected"
            );
        }
    }

    #[test]
    fn a_blank_lemma_falls_back_to_the_lowercased_headword() {
        let db = db();
        let word = saved(
            &db,
            SaveWordParams {
                headword: "Determination".into(),
                lemma: String::new(),
                ..word("determination")
            },
        );
        assert_eq!(
            word.lemma, "determination",
            "the identity index cannot match on an empty lemma"
        );
    }

    #[test]
    fn resaving_the_same_word_in_the_same_place_returns_the_first_save() {
        let db = db();
        let first = saved(
            &db,
            SaveWordParams {
                context: "an elegant solution".into(),
                document_id: "d1".into(),
                page_number: 12,
                ..word("elegant")
            },
        );

        let again = saved(
            &db,
            SaveWordParams {
                context: "a completely different sentence".into(),
                document_id: "d1".into(),
                page_number: 12,
                note: "second thoughts".into(),
                starred: true,
                ..word("elegant")
            },
        );

        assert_eq!(again.id, first.id, "first save wins");
        assert_eq!(
            again.context, "an elegant solution",
            "the re-save does not overwrite what the first save kept"
        );
        assert_eq!(again.note, "");
        assert!(!again.starred);

        assert_eq!(list_saved_words(&db, All, None).unwrap().len(), 1);
    }

    #[test]
    fn the_same_word_in_a_different_place_is_a_different_row() {
        let db = db();
        let page_twelve = saved(
            &db,
            SaveWordParams {
                document_id: "d1".into(),
                page_number: 12,
                ..word("elegant")
            },
        );
        let page_thirteen = saved(
            &db,
            SaveWordParams {
                document_id: "d1".into(),
                page_number: 13,
                ..word("elegant")
            },
        );
        assert_ne!(
            page_twelve.id, page_thirteen.id,
            "where the reader met it is part of what they saved"
        );
    }

    #[test]
    fn a_save_outside_the_library_language_takes_the_language_it_gives() {
        let db = db();
        let word = saved(
            &db,
            SaveWordParams {
                language: "  de  ".into(),
                ..word("schön")
            },
        );
        assert_eq!(word.language, "de", "the caller's language is honoured");
    }

    // ── listing and filtering ────────────────────────────────────────────

    #[test]
    fn starred_words_lead_then_the_newest_first() {
        let db = db();
        let aa = saved(&db, word("aa"));
        let bb = saved(&db, word("bb"));
        let cc = saved(&db, word("cc"));
        star(&db, &cc.id, true);

        // Pin the saves' ages so the mandate is observable rather than resting
        // on same-second uuid tie-breaks.
        pin_created(&db, &aa.id, "2020-01-01 10:00:00");
        pin_created(&db, &bb.id, "2020-01-02 10:00:00");

        let names: Vec<String> = list_saved_words(&db, All, None)
            .unwrap()
            .into_iter()
            .map(|w| w.headword)
            .collect();
        assert_eq!(names, vec!["cc", "bb", "aa"], "starred first, then newest");
    }

    #[test]
    fn the_filters_narrow_the_same_one_list() {
        let db = db();
        let keep = saved(&db, word("keep"));
        let loose = saved(
            &db,
            SaveWordParams {
                document_id: "d1".into(),
                page_number: 3,
                note: "met in chapter one".into(),
                ..word("loose")
            },
        );
        star(&db, &keep.id, true);

        let names =
            |words: Vec<SavedWord>| words.into_iter().map(|w| w.headword).collect::<Vec<_>>();

        assert_eq!(
            names(list_saved_words(&db, All, None).unwrap()),
            ["keep", "loose"]
        );
        assert_eq!(
            names(list_saved_words(&db, Starred, None).unwrap()),
            ["keep"],
            "the starred filter is the pinned part of the list"
        );
        assert_eq!(
            names(list_saved_words(&db, Document, Some("d1")).unwrap()),
            ["loose"]
        );
        assert_eq!(
            names(list_saved_words(&db, Document, Some("d2")).unwrap()),
            Vec::<String>::new(),
            "another document has no words yet"
        );
        assert_eq!(
            names(list_saved_words(&db, Unreviewed, None).unwrap()),
            ["keep", "loose"],
            "nothing has been reviewed yet"
        );

        delete_saved_word(&db, &loose.id).unwrap();
        assert_eq!(
            names(list_saved_words(&db, All, None).unwrap()),
            ["keep"],
            "a delete is a delete"
        );
    }

    #[test]
    fn a_document_filter_without_a_document_reads_as_the_empty_document() {
        let db = db();
        saved(&db, word("loose"));
        let words = list_saved_words(&db, Document, None).unwrap();
        assert_eq!(
            words.len(),
            1,
            "a word met nowhere lives in the empty document"
        );
    }

    // ── edits ────────────────────────────────────────────────────────────

    #[test]
    fn a_word_can_be_starred_unstarred_and_noted() {
        let db = db();
        let word = saved(&db, word("elegant"));

        star(&db, &word.id, true);
        assert_eq!(list_saved_words(&db, Starred, None).unwrap().len(), 1);
        star(&db, &word.id, false);
        assert!(list_saved_words(&db, Starred, None).unwrap().is_empty());

        set_saved_word_note(&db, &word.id, "from p. 12, elegant proof").unwrap();
        let words = list_saved_words(&db, All, None).unwrap();
        assert_eq!(words[0].note, "from p. 12, elegant proof");

        set_saved_word_note(&db, &word.id, "").unwrap();
        assert_eq!(list_saved_words(&db, All, None).unwrap()[0].note, "");
    }

    #[test]
    fn edits_report_not_found_for_a_missing_word() {
        let db = db();
        assert!(matches!(
            delete_saved_word(&db, "no-such-word"),
            Err(AppError::NotFound(_))
        ));
        assert!(matches!(
            set_saved_word_starred(&db, "no-such-word", true),
            Err(AppError::NotFound(_))
        ));
        assert!(matches!(
            set_saved_word_note(&db, "no-such-word", "hi"),
            Err(AppError::NotFound(_))
        ));
    }

    // ── making cards ─────────────────────────────────────────────────────

    #[test]
    fn a_saved_word_becomes_a_card_in_a_deck() {
        let db = db();
        let word = saved(
            &db,
            SaveWordParams {
                context: "an elegant solution".into(),
                ..word("elegant")
            },
        );
        let deck = crate::services::flashcards::create_deck(&db, "German", None).unwrap();

        let card =
            make_card_from_saved_word(&db, &word.id, &deck.id, " stylish or graceful ").unwrap();

        assert_eq!(card.front, "elegant", "the headword is the front");
        assert_eq!(card.back, " stylish or graceful ", "the gloss is verbatim");
        assert_eq!(card.saved_word_id, word.id);
        assert_eq!(card.deck_id, deck.id);

        // The linkage is the contract with the review session: grading the
        // card stamps the word.
        crate::services::flashcards::review_card(
            &db,
            crate::database::models::ReviewCardParams {
                card_id: card.id,
                grade: 4,
            },
        )
        .unwrap();
        assert!(list_saved_words(&db, Unreviewed, None).unwrap().is_empty());
    }

    #[test]
    fn a_blank_gloss_is_rejected() {
        let db = db();
        let word = saved(&db, word("elegant"));
        let deck = crate::services::flashcards::create_deck(&db, "German", None).unwrap();
        for blank in ["", "   ", "\t"] {
            assert!(
                matches!(
                    make_card_from_saved_word(&db, &word.id, &deck.id, blank),
                    Err(AppError::InvalidArgument(_))
                ),
                "gloss {blank:?} must be rejected"
            );
        }
        assert!(
            crate::services::flashcards::list_cards(&db, &deck.id)
                .unwrap()
                .is_empty(),
            "a rejected gloss leaves no card behind"
        );
    }

    #[test]
    fn making_a_card_from_a_missing_word_reports_not_found() {
        let db = db();
        let deck = crate::services::flashcards::create_deck(&db, "German", None).unwrap();
        assert!(matches!(
            make_card_from_saved_word(&db, "no-such-word", &deck.id, "stylish"),
            Err(AppError::NotFound(_))
        ));
    }

    #[test]
    fn making_a_card_for_a_missing_deck_is_an_error() {
        let db = db();
        let word = saved(&db, word("elegant"));
        assert!(make_card_from_saved_word(&db, &word.id, "no-such-deck", "stylish").is_err());
        // And nothing was written.
        assert_eq!(list_saved_words(&db, All, None).unwrap().len(), 1);
    }

    // ── lookup history ───────────────────────────────────────────────────

    #[test]
    fn a_lookup_is_recorded_with_its_outcome() {
        let db = db();
        let hit = record_lookup(&db, "elegant", true).unwrap();
        assert_eq!(hit.headword, "elegant");
        assert!(hit.found);

        let miss = record_lookup(&db, "  seperate  ", false).unwrap();
        assert_eq!(miss.headword, "seperate", "the trail keeps what was typed");
        assert!(!miss.found, "not-found lookups are trail, not garbage");

        // Two lookups may land in one clock second; pin the stamps so the
        // newest-first mandate is observable rather than a uuid accident.
        pin_seen(&db, &hit.id, "2020-01-01 10:00:00");
        pin_seen(&db, &miss.id, "2020-01-02 10:00:00");

        let history = list_lookup_history(&db).unwrap();
        assert_eq!(history.len(), 2);
        assert_eq!(history[0].headword, "seperate", "newest first");
        assert!(!history[0].found);
        assert!(history[1].found);
    }

    #[test]
    fn a_blank_lookup_is_rejected() {
        let db = db();
        assert!(matches!(
            record_lookup(&db, "   ", true),
            Err(AppError::InvalidArgument(_))
        ));
        assert!(list_lookup_history(&db).unwrap().is_empty());
    }

    #[test]
    fn the_history_reads_newest_first_even_within_one_second() {
        let db = db();
        let first = record_lookup(&db, "alpha", true).unwrap();
        let second = record_lookup(&db, "beta", true).unwrap();

        // Two lookups inside one clock second tie on `looked_up_at`; the id
        // tie-break only guarantees *a* stable order, so pin the stamps to
        // make the mandate observable.
        pin_seen(&db, &first.id, "2020-01-01 10:00:00");
        pin_seen(&db, &second.id, "2021-01-01 10:00:00");

        let words: Vec<String> = list_lookup_history(&db)
            .unwrap()
            .into_iter()
            .map(|e| e.headword)
            .collect();
        assert_eq!(words, vec!["beta", "alpha"]);
    }

    #[test]
    fn the_history_stays_cap_rows_deep_from_the_newest_end() {
        let db = db();
        let mut first_word = String::new();

        for i in 0..LOOKUP_HISTORY_LIMIT + 1 {
            let entry = record_lookup(&db, &format!("word-{i}"), true).unwrap();
            if i == 0 {
                first_word = entry.headword.clone();
            }
            // Age each row so the trim keeps the *newest* end, not a random
            // uuid slice of one clock second. Three-digit padding keeps the
            // string order equal to the numeric order.
            pin_seen(&db, &entry.id, &format!("2020-01-01 10:00:{i:03}"));
        }

        let history = list_lookup_history(&db).unwrap();
        assert_eq!(history.len() as i64, LOOKUP_HISTORY_LIMIT, "the cap holds");

        let words: Vec<String> = history.into_iter().map(|e| e.headword).collect();
        assert!(
            !words.iter().any(|w| w == &first_word),
            "the oldest lookup falls off the bottom"
        );
        // And both ends of the kept window are the ones the mandate says.
        assert_eq!(
            words.first().unwrap(),
            &format!("word-{LOOKUP_HISTORY_LIMIT}"),
            "the newest end of the window is intact"
        );
        assert_eq!(
            words.last().unwrap(),
            "word-1",
            "the kept window has no gaps"
        );
    }

    #[test]
    fn recording_a_lookup_never_drops_below_the_cap_by_accident() {
        let db = db();
        for i in 0..LOOKUP_HISTORY_LIMIT {
            let entry = record_lookup(&db, &format!("word-{i}"), true).unwrap();
            pin_seen(&db, &entry.id, &format!("2020-01-01 10:00:{i:03}"));
        }
        record_lookup(&db, "one more", true).unwrap();
        // This insert did not trim below the cap: LIMIT keeps the newest, and
        // there was nothing older to delete until the count passed the cap.
        let count = list_lookup_history(&db).unwrap().len() as i64;
        assert_eq!(count, LOOKUP_HISTORY_LIMIT);
    }

    // ── review stats ─────────────────────────────────────────────────────

    #[test]
    fn the_review_counts_follow_the_cards_the_reader_graded() {
        let db = db();
        let word = saved(&db, word("elegant"));
        let deck = crate::services::flashcards::create_deck(&db, "German", None).unwrap();

        let read = |db: &Database| {
            let stats = review_stats(db).unwrap();
            (
                stats.iter().find(|(k, _)| k == "reviewed").unwrap().1,
                stats.iter().find(|(k, _)| k == "unreviewed").unwrap().1,
            )
        };

        assert_eq!(read(&db), (0, 1), "a saved word starts unreviewed");

        let card = make_card_from_saved_word(&db, &word.id, &deck.id, "stylish").unwrap();
        crate::services::flashcards::review_card(
            &db,
            crate::database::models::ReviewCardParams {
                card_id: card.id,
                grade: 4,
            },
        )
        .unwrap();

        assert_eq!(
            read(&db),
            (1, 0),
            "one graded card flips its word to reviewed"
        );
    }

    #[test]
    fn the_counts_always_add_up_to_the_whole_collection() {
        let db = db();
        saved(&db, word("one"));
        saved(&db, word("two"));
        saved(&db, word("three"));

        let stats = review_stats(&db).unwrap();
        let reviewed = stats.iter().find(|(k, _)| k == "reviewed").unwrap().1;
        let unreviewed = stats.iter().find(|(k, _)| k == "unreviewed").unwrap().1;
        assert_eq!(
            reviewed + unreviewed,
            3,
            "every word lands in exactly one of the two counts"
        );
    }
}

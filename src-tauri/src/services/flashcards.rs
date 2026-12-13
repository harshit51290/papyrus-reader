//! Decks, cards and the review session (features 413–432, 761, 762).
//!
//! A reader saves a word they met in a PDF, and the word joins a deck as a
//! card. A review session asks for the cards the reader is *about to forget*
//! — [`due_cards`], the hot path of a session — and a grade moves the card
//! forward through [`sm2::schedule`].
//!
//! Three decisions worth restating, all carrying over from `migrate_v7`'s doc
//! comment:
//!
//! - **The SM-2 state lives on the card row**, because every review reads it.
//!   The `card_reviews` log is the history a learner watches after the fact.
//! - **A review is two writes in ONE transaction** (feature 414): the card's
//!   new state and its history row. A card whose state advanced without a
//!   history row is a bug the learner never notices — the session looks fine
//!   and the trail quietly stops existing.
//! - **`due_at` is stored, not derived.** A new card is born due: the column
//!   default `datetime('now')` stamps the write moment, so the card is in
//!   every due list from the second it exists, and
//!   [`sm2::format_timestamp`] keeps every later write in the same string
//!   shape so the SQL comparison `due_at <= ?` stays meaningful.

use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};

use crate::database::models::{
    Card, CardKind, CardReview, CardWithHistory, CreateCardParams, Deck, DeckStats,
    ReviewCardParams,
};
use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::sm2;

/// The interval a reviewed card needs before the deck stats call it *mature*
/// (features 762, 809, 810). Below it, a card the reader has seen is still
/// learning.
pub const MATURE_DAYS: f64 = 21.0;

/// First line of every Anki export: the column names, in Anki's order.
pub const ANKI_HEADER: &str = "front\tback\ttags";

/// Every card column, in [`Card`]'s field order — the read shape all five
/// card queries share, so a column added later cannot alias half the reads.
const CARD_COLUMNS: &str = "id, deck_id, saved_word_id, front, back, kind, audio_key, \
     image_ref, tags, ease, interval_days, repetitions, lapses, due_at, last_reviewed_at, \
     suspended, created_at";

/// The three-way `kind` on the way out of the database.
///
/// [`CardKind`] is serde-encoded at the IPC boundary, but the column is plain
/// text, so the match lives here rather than in models.rs (a file this module
/// does not own).
fn card_kind_text(kind: CardKind) -> &'static str {
    match kind {
        CardKind::Basic => "basic",
        CardKind::Cloze => "cloze",
        CardKind::ImageOcclusion => "image_occlusion",
    }
}

fn parse_card_kind(text: &str) -> CardKind {
    match text {
        "cloze" => CardKind::Cloze,
        "image_occlusion" => CardKind::ImageOcclusion,
        _ => CardKind::Basic,
    }
}

fn map_card(row: &rusqlite::Row<'_>) -> rusqlite::Result<Card> {
    let kind: String = row.get(5)?;
    Ok(Card {
        id: row.get(0)?,
        deck_id: row.get(1)?,
        saved_word_id: row.get(2)?,
        front: row.get(3)?,
        back: row.get(4)?,
        kind: parse_card_kind(&kind),
        audio_key: row.get(6)?,
        image_ref: row.get(7)?,
        tags: row.get(8)?,
        ease: row.get(9)?,
        interval_days: row.get(10)?,
        repetitions: row.get(11)?,
        lapses: row.get(12)?,
        due_at: row.get(13)?,
        last_reviewed_at: row.get(14)?,
        suspended: row.get(15)?,
        created_at: row.get(16)?,
    })
}

fn map_deck(row: &rusqlite::Row<'_>) -> rusqlite::Result<Deck> {
    Ok(Deck {
        id: row.get(0)?,
        name: row.get(1)?,
        source: row.get(2)?,
        created_at: row.get(3)?,
    })
}

/// Fails with [`AppError::NotFound`] when a deck does not exist.
///
/// Every deck-scoped read goes through this, so a wrong id surfaces as *not
/// found* instead of as an empty number that would read as an empty deck.
fn require_deck(conn: &Connection, deck_id: &str) -> AppResult<()> {
    let found: Option<i64> = conn
        .query_row("SELECT 1 FROM decks WHERE id = ?1", params![deck_id], |r| {
            r.get(0)
        })
        .optional()?;
    found
        .map(|_| ())
        .ok_or_else(|| AppError::NotFound(format!("deck {deck_id}")))
}

fn lock(db: &Database) -> AppResult<std::sync::MutexGuard<'_, Connection>> {
    db.conn().lock().map_err(|e| AppError::Other(e.to_string()))
}

// ── Decks ─────────────────────────────────────────────────────────────

/// Creates a deck (feature 413).
///
/// `source` records how the deck came to exist (`manual`, `saved_words`,
/// `import`); `None` means the reader made it by hand.
///
/// # Errors
/// [`AppError::InvalidArgument`] when the name is blank.
pub fn create_deck(db: &Database, name: &str, source: Option<&str>) -> AppResult<Deck> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::InvalidArgument("a deck needs a name".into()));
    }
    let source = source
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("manual");

    let id = uuid::Uuid::new_v4().to_string();
    let conn = lock(db)?;
    conn.execute(
        "INSERT INTO decks (id, name, source) VALUES (?1, ?2, ?3)",
        params![id, name, source],
    )?;
    conn.query_row(
        "SELECT id, name, source, created_at FROM decks WHERE id = ?1",
        params![id],
        map_deck,
    )
    .map_err(Into::into)
}

/// Lists every deck in creation order.
pub fn list_decks(db: &Database) -> AppResult<Vec<Deck>> {
    let conn = lock(db)?;
    let mut stmt = conn.prepare(
        "SELECT id, name, source, created_at FROM decks ORDER BY created_at ASC, id ASC",
    )?;
    let rows = stmt.query_map([], map_deck)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Deletes a deck.
///
/// The cards go with it, and the review rows go with the cards: both
/// directions are `ON DELETE CASCADE` in `migrate_v7`. A reader deleting a
/// deck made from saved words does *not* lose the saved words — the link is
/// provenance, not ownership.
///
/// # Errors
/// [`AppError::NotFound`] for a deck that does not exist.
pub fn delete_deck(db: &Database, deck_id: &str) -> AppResult<()> {
    let conn = lock(db)?;
    let changed = conn.execute("DELETE FROM decks WHERE id = ?1", params![deck_id])?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("deck {deck_id}")));
    }
    Ok(())
}

// ── Cards ─────────────────────────────────────────────────────────────

/// Creates a card (feature 413).
///
/// The new card is born due: `due_at` takes the column default
/// (`datetime('now')`), so it shows up in the next [`due_cards`] with no
/// bootstrap step. Every other scheduling field takes its schema default:
/// ease 2.5, zero repetitions and lapses.
///
/// # Errors
/// [`AppError::InvalidArgument`] for a blank front, [`AppError::Database`]
/// when the deck does not exist (the foreign key is what keeps it honest).
pub fn create_card(db: &Database, p: CreateCardParams) -> AppResult<Card> {
    if p.front.trim().is_empty() {
        return Err(AppError::InvalidArgument("a card needs a front".into()));
    }

    let id = uuid::Uuid::new_v4().to_string();
    let conn = lock(db)?;
    conn.execute(
        "INSERT INTO cards (id, deck_id, saved_word_id, front, back, kind, audio_key, \
             image_ref, tags) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            id,
            p.deck_id,
            p.saved_word_id,
            p.front,
            p.back,
            card_kind_text(p.kind),
            p.audio_key,
            p.image_ref,
            p.tags,
        ],
    )?;
    conn.query_row(
        &format!("SELECT {CARD_COLUMNS} FROM cards WHERE id = ?1"),
        params![id],
        map_card,
    )
    .map_err(Into::into)
}

/// Reads one card, or `NotFound`.
pub fn get_card(db: &Database, card_id: &str) -> AppResult<Card> {
    let conn = lock(db)?;
    conn.query_row(
        &format!("SELECT {CARD_COLUMNS} FROM cards WHERE id = ?1"),
        params![card_id],
        map_card,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("card {card_id}")))
}

/// Lists a deck's cards.
///
/// `ORDER BY due_at, id` — due first, and the id tie-breaks two cards in the
/// same second so the order is stable between reads.
pub fn list_cards(db: &Database, deck_id: &str) -> AppResult<Vec<Card>> {
    let conn = lock(db)?;
    require_deck(&conn, deck_id)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {CARD_COLUMNS} FROM cards WHERE deck_id = ?1 ORDER BY due_at ASC, id ASC"
    ))?;
    let rows = stmt.query_map(params![deck_id], map_card)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// The work list of a review session (feature 762).
///
/// `suspended = 0` — a card the reader paused stays out of the session — and
/// `due_at <= now`: everything the reader is about to forget *right now*,
/// furthest overdue first, capped at `limit` so a backlog does not swallow
/// the session. `now` is meant to be captured when the session opens; a card
/// created the moment before is due within that same second, because both
/// sides truncate to `YYYY-MM-DD HH:MM:SS`.
///
/// # Errors
/// [`AppError::NotFound`] for a deck that does not exist,
/// [`AppError::InvalidArgument`] for a limit below one.
pub fn due_cards(
    db: &Database,
    deck_id: &str,
    now: DateTime<Utc>,
    limit: i64,
) -> AppResult<Vec<Card>> {
    if limit < 1 {
        return Err(AppError::InvalidArgument(
            "a due list has to ask for at least one card".into(),
        ));
    }

    let conn = lock(db)?;
    require_deck(&conn, deck_id)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {CARD_COLUMNS} FROM cards \
         WHERE deck_id = ?1 AND suspended = 0 AND due_at <= ?2 \
         ORDER BY due_at ASC, id ASC LIMIT ?3"
    ))?;
    let rows = stmt.query_map(
        params![deck_id, sm2::format_timestamp(now), limit],
        map_card,
    )?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Puts a card on hold without deleting its scheduling state (feature 762).
///
/// Suspend is pause, not forget: the ease, the repetitions and the due date
/// all survive, and unsuspending puts the card back exactly where the reader
/// left it.
///
/// # Errors
/// [`AppError::NotFound`] for a card that does not exist.
pub fn set_card_suspended(db: &Database, card_id: &str, suspended: bool) -> AppResult<()> {
    let conn = lock(db)?;
    let changed = conn.execute(
        "UPDATE cards SET suspended = ?2 WHERE id = ?1",
        params![card_id, suspended],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("card {card_id}")));
    }
    Ok(())
}

/// Grades a card (feature 414) and returns its new state.
///
/// Three things write together, in ONE transaction:
///
/// 1. the card's new SM-2 state, from [`sm2::schedule`];
/// 2. its `card_reviews` history row, carrying `ease_after` and
///    `interval_after` so the learner sees what a grade did when it happened;
/// 3. the `saved_words.last_reviewed_at` stamp of the word this card was made
///    from, because that stamp is what the saved list's *reviewed / not yet*
///    counts (feature 432) read.
///
/// # Errors
/// [`AppError::InvalidArgument`] for a grade outside 0–5 (models.rs documents
/// that the scale is rejected, not clamped) and for a suspended card — a
/// suspended card is one the reader asked to leave alone, and a direct grade
/// would silently reschedule it out of its pause. [`AppError::NotFound`] for
/// a missing card.
pub fn review_card(db: &Database, p: ReviewCardParams) -> AppResult<Card> {
    if !(0..=5).contains(&p.grade) {
        return Err(AppError::InvalidArgument(format!(
            "grade {} is outside the 0–5 scale",
            p.grade
        )));
    }

    let now = Utc::now();
    let rated_at = sm2::format_timestamp(now);

    let mut conn = lock(db)?;
    let tx = conn.transaction()?;

    let current: Card = tx
        .query_row(
            &format!("SELECT {CARD_COLUMNS} FROM cards WHERE id = ?1"),
            params![p.card_id],
            map_card,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("card {}", p.card_id)))?;

    if current.suspended {
        return Err(AppError::InvalidArgument(format!(
            "card {} is suspended",
            p.card_id
        )));
    }

    let sched = sm2::schedule(&current, p.grade, now);

    tx.execute(
        "UPDATE cards SET ease = ?2, interval_days = ?3, repetitions = ?4, lapses = ?5, \
             due_at = ?6, last_reviewed_at = ?7 WHERE id = ?1",
        params![
            p.card_id,
            sched.ease,
            sched.interval_days,
            sched.repetitions,
            sched.lapses,
            sched.due_at,
            rated_at,
        ],
    )?;

    tx.execute(
        "INSERT INTO card_reviews (id, card_id, grade, reviewed_at, ease_after, interval_after) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            uuid::Uuid::new_v4().to_string(),
            p.card_id,
            p.grade,
            rated_at,
            sched.ease,
            sched.interval_days,
        ],
    )?;

    if !current.saved_word_id.is_empty() {
        tx.execute(
            "UPDATE saved_words SET last_reviewed_at = ?2 WHERE id = ?1",
            params![current.saved_word_id, rated_at],
        )?;
    }

    tx.commit()?;
    drop(conn);

    get_card(db, &p.card_id)
}

/// A card plus everything the learner ever graded it with.
///
/// The history is read back `ORDER BY reviewed_at, id`: the explicit order is
/// mandatory, because two grades inside one clock second is an ordinary thing
/// in a fast session and SQLite gives no ordering guarantee of its own.
///
/// # Errors
/// [`AppError::NotFound`] for a card that does not exist.
pub fn card_with_history(db: &Database, card_id: &str) -> AppResult<CardWithHistory> {
    let card = get_card(db, card_id)?;

    let conn = lock(db)?;
    let mut stmt = conn.prepare(
        "SELECT id, card_id, grade, reviewed_at, ease_after, interval_after \
         FROM card_reviews WHERE card_id = ?1 ORDER BY reviewed_at ASC, id ASC",
    )?;
    let history = stmt
        .query_map(params![card_id], |row| {
            Ok(CardReview {
                id: row.get(0)?,
                card_id: row.get(1)?,
                grade: row.get(2)?,
                reviewed_at: row.get(3)?,
                ease_after: row.get(4)?,
                interval_after: row.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    Ok(CardWithHistory { card, history })
}

/// The study dashboard's counts for one deck (features 762, 809, 810).
///
/// One read, seven numbers. The buckets do not overlap and together cover the
/// deck plus suspension, so
/// `new_cards + learning + mature + suspended == total` holds; the tests pin
/// it, because an off-by-one here shows up as a dashboard number that quietly
/// stops adding up.
///
/// # Errors
/// [`AppError::NotFound`] for a deck that does not exist — a phantom id
/// reporting zeros would read as an empty deck, which is a real state the
/// reader should be able to tell apart from a typo.
pub fn deck_stats(db: &Database, deck_id: &str) -> AppResult<DeckStats> {
    let now = sm2::format_timestamp(Utc::now());
    let conn = lock(db)?;
    require_deck(&conn, deck_id)?;

    let (total, due_now, new_cards, learning, mature, suspended, seen) = conn.query_row(
        &format!(
            "SELECT \
                COUNT(*), \
                COALESCE(SUM(CASE WHEN suspended = 0 AND due_at <= ?2 THEN 1 ELSE 0 END), 0), \
                COALESCE(SUM(CASE WHEN suspended = 0 AND last_reviewed_at IS NULL \
                     THEN 1 ELSE 0 END), 0), \
                COALESCE(SUM(CASE WHEN suspended = 0 AND last_reviewed_at IS NOT NULL \
                     AND interval_days < {MATURE_DAYS} THEN 1 ELSE 0 END), 0), \
                COALESCE(SUM(CASE WHEN suspended = 0 AND last_reviewed_at IS NOT NULL \
                     AND interval_days >= {MATURE_DAYS} THEN 1 ELSE 0 END), 0), \
                COALESCE(SUM(CASE WHEN suspended = 1 THEN 1 ELSE 0 END), 0), \
                COALESCE(SUM(CASE WHEN last_reviewed_at IS NOT NULL THEN 1 ELSE 0 END), 0) \
             FROM cards WHERE deck_id = ?1"
        ),
        params![deck_id, now],
        |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
                row.get(6)?,
            ))
        },
    )?;

    Ok(DeckStats {
        deck_id: deck_id.to_string(),
        total,
        due_now,
        new_cards,
        learning,
        mature,
        suspended,
        seen,
    })
}

// ── Anki interchange (features 430, 431) ─────────────────────────────

/// Escapes a field for the Anki TSV column layout.
///
/// Anki's text format separates fields with tabs and records with lines, so
/// the writer must render a tab inside a field as `\t`, a newline as `\n`, a
/// carriage return as `\r`, and a literal backslash as `\\`. The backslash
/// comes FIRST — unescaping a `\\` that arrived as `\` + `\t` would
/// otherwise invent a separator that was never typed.
pub fn escape_anki_field(field: &str) -> String {
    let mut out = String::with_capacity(field.len());
    for c in field.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            _ => out.push(c),
        }
    }
    out
}

/// The inverse of [`escape_anki_field`] — feature 431.
///
/// An escape sequence outside the writer's set (a lone backslash, or `\x`)
/// is kept literally, backslash included. This is what makes the functions
/// total in both directions: an exported file always re-imports to its own
/// input, and a hand-edited one degrades to its characters, not to a parse
/// error.
pub fn unescape_anki_field(field: &str) -> String {
    let mut out = String::with_capacity(field.len());
    let mut chars = field.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('t') => out.push('\t'),
                Some('n') => out.push('\n'),
                Some('r') => out.push('\r'),
                Some('\\') => out.push('\\'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Exports a deck as Anki tab-separated text (feature 430).
///
/// One card per line, columns front, back, tags in Anki's order, fields
/// escaped by [`escape_anki_field`], and a header line naming the columns
/// ([`ANKI_HEADER`]). The export is ordered `created_at, id` — the explicit
/// order is what makes two exports of one deck byte-identical, and what
/// makes the format diffable.
pub fn to_anki_tsv(db: &Database, deck_id: &str) -> AppResult<String> {
    let conn = lock(db)?;
    require_deck(&conn, deck_id)?;

    let mut stmt = conn.prepare(
        "SELECT front, back, tags FROM cards WHERE deck_id = ?1 ORDER BY created_at ASC, id ASC",
    )?;
    let rows = stmt.query_map(params![deck_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;

    let mut lines = vec![ANKI_HEADER.to_string()];
    for row in rows {
        let (front, back, tags) = row?;
        lines.push(format!(
            "{}\t{}\t{}",
            escape_anki_field(&front),
            escape_anki_field(&back),
            escape_anki_field(&tags)
        ));
    }

    Ok(lines.join("\n"))
}

/// Imports Anki tab-separated text into a deck (feature 431).
///
/// The return value is the number of cards imported. A malformed line — no
/// tab separator, an empty front, or a tab that makes the column layout
/// unreadable — is counted, logged, and skipped, never fatal: a reader
/// pasting a 200-line export gets 198 cards, not an error dialog.
///
/// # Errors
/// [`AppError::NotFound`] for a deck that does not exist.
pub fn from_anki_tsv(db: &Database, deck_id: &str, tsv: &str) -> AppResult<usize> {
    let mut records = Vec::new();
    let mut skipped = 0usize;

    for (index, raw_line) in tsv.lines().enumerate() {
        // `.lines()` handles `\n` and CRLF lines. The header is skipped on an
        // exact match only, so a deck whose card front really *is* `front`
        // still imports.
        if raw_line == ANKI_HEADER {
            continue;
        }
        let cols: Vec<&str> = raw_line.split('\t').collect();
        let well_formed = matches!(cols.len(), 2 | 3)
            && cols
                .first()
                .map(|c| !unescape_anki_field(c).trim().is_empty())
                .unwrap_or(false);
        if !well_formed {
            skipped += 1;
            log::warn!("anki import line {}: malformed, skipping", index + 1);
            continue;
        }
        let front = unescape_anki_field(cols[0]);
        let back = cols
            .get(1)
            .map(|c| unescape_anki_field(c))
            .unwrap_or_default();
        let tags = cols
            .get(2)
            .map(|c| unescape_anki_field(c))
            .unwrap_or_default();
        records.push(CreateCardParams {
            deck_id: deck_id.to_string(),
            front,
            back,
            kind: CardKind::Basic,
            saved_word_id: String::new(),
            audio_key: String::new(),
            image_ref: String::new(),
            tags,
        });
    }

    // The deck check happens before any write, so a wrong id is a clean
    // NotFound rather than per-card foreign-key failures.
    {
        let conn = lock(db)?;
        require_deck(&conn, deck_id)?;
    }

    let imported = records.len();
    for record in records {
        create_card(db, record)?;
    }

    if skipped > 0 {
        log::warn!("anki import: {skipped} malformed line(s) skipped");
    }
    Ok(imported)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::models::CardKind;

    // ── fixture ──────────────────────────────────────────────────────────

    fn db() -> Database {
        Database::open_in_memory().expect("in-memory database opens")
    }

    fn deck_of(db: &Database, name: &str) -> Deck {
        create_deck(db, name, None).expect("deck is created")
    }

    fn card_of(db: &Database, deck_id: &str, front: &str) -> Card {
        create_card(
            db,
            CreateCardParams {
                deck_id: deck_id.to_string(),
                front: front.to_string(),
                back: String::new(),
                kind: CardKind::Basic,
                saved_word_id: String::new(),
                audio_key: String::new(),
                image_ref: String::new(),
                tags: String::new(),
            },
        )
        .expect("card is created")
    }

    fn rated(card_id: &str, grade: i64) -> ReviewCardParams {
        ReviewCardParams {
            card_id: card_id.to_string(),
            grade,
        }
    }

    /// Re-stamps `due_at` so a test controls the schedule instead of racing
    /// the clock. Cards created in the same second tie on `due_at` and only
    /// their random uuid breaks the tie, which no test may rely on.
    fn pin_due(db: &Database, card_id: &str, due_at: &str) {
        db.conn()
            .lock()
            .unwrap()
            .execute(
                "UPDATE cards SET due_at = ?1 WHERE id = ?2",
                params![due_at, card_id],
            )
            .expect("due_at is pinned");
    }

    // ── decks ────────────────────────────────────────────────────────────

    #[test]
    fn a_deck_round_trips_with_a_manual_source_by_default() {
        let db = db();
        assert_eq!(list_decks(&db).unwrap().len(), 0);

        let deck = deck_of(&db, "German B1");
        assert_eq!(deck.name, "German B1");
        assert_eq!(deck.source, "manual");

        let decks = list_decks(&db).unwrap();
        assert_eq!(decks, vec![deck]);
    }

    #[test]
    fn a_blank_deck_name_is_rejected_but_a_tidy_name_is_trimmed() {
        let db = db();
        assert!(matches!(
            create_deck(&db, "   ", None),
            Err(AppError::InvalidArgument(_))
        ));
        assert!(matches!(
            create_deck(&db, "\t", None),
            Err(AppError::InvalidArgument(_))
        ));

        let deck = create_deck(&db, "  Japanese  ", Some("import")).unwrap();
        assert_eq!(deck.name, "Japanese");
        assert_eq!(deck.source, "import");
    }

    #[test]
    fn a_missing_deck_reports_not_found_on_delete() {
        let db = db();
        assert!(matches!(
            delete_deck(&db, "no-such-deck"),
            Err(AppError::NotFound(_))
        ));
    }

    #[test]
    fn deleting_a_deck_takes_its_cards_and_reviews_but_not_the_saved_word() {
        let db = db();
        let deck = deck_of(&db, "German");

        // The card is born from a saved word and graded once, so the deck
        // leaves cards *and* review rows behind when it goes.
        db.conn()
            .lock()
            .unwrap()
            .execute("INSERT INTO saved_words (id, headword, lemma) VALUES ('sw1', 'elegant', 'elegant')", [])
            .unwrap();
        let card = create_card(
            &db,
            CreateCardParams {
                deck_id: deck.id.clone(),
                front: "elegant".into(),
                saved_word_id: "sw1".into(),
                ..card_template()
            },
        )
        .unwrap();
        review_card(&db, rated(&card.id, 4)).unwrap();
        assert_eq!(list_cards(&db, &deck.id).unwrap().len(), 1);

        delete_deck(&db, &deck.id).unwrap();

        let conn = db.conn().lock().unwrap();
        let cards: i64 = conn
            .query_row("SELECT COUNT(*) FROM cards", [], |r| r.get(0))
            .unwrap();
        let reviews: i64 = conn
            .query_row("SELECT COUNT(*) FROM card_reviews", [], |r| r.get(0))
            .unwrap();
        let words: i64 = conn
            .query_row("SELECT COUNT(*) FROM saved_words", [], |r| r.get(0))
            .unwrap();
        drop(conn);

        assert_eq!(cards, 0, "cards cascade with their deck");
        assert_eq!(reviews, 0, "review rows cascade with their card");
        assert_eq!(words, 1, "the saved word is provenance, not ownership");
    }

    // ── cards ────────────────────────────────────────────────────────────

    #[test]
    fn a_new_card_is_born_due_with_fresh_scheduler_state() {
        let db = db();
        let deck = deck_of(&db, "German");
        let card = card_of(&db, &deck.id, "Haus");

        assert_eq!(card.deck_id, deck.id);
        assert_eq!(card.front, "Haus");
        assert_eq!(card.kind, CardKind::Basic);
        assert!((card.ease - sm2::DEFAULT_EASE).abs() < 1e-9);
        assert_eq!(card.repetitions, 0);
        assert_eq!(card.lapses, 0);
        assert_eq!(card.last_reviewed_at, None);
        assert!(!card.suspended);
        // Due at write time: the list can pick it up immediately.
        let due = card_with_history(&db, &card.id).unwrap();
        assert!(due.history.is_empty());
        let now = Utc::now();
        let parsed = chrono::NaiveDateTime::parse_from_str(&card.due_at, sm2::TIMESTAMP_FORMAT)
            .expect("due_at matches the schema timestamp shape");
        assert!(
            (now.naive_utc() - parsed).num_seconds().abs() < 60,
            "a new card is born due, got {due_at:?}",
            due_at = card.due_at
        );
    }

    #[test]
    fn a_blank_front_is_rejected() {
        let db = db();
        let deck = deck_of(&db, "German");
        let mut p = CreateCardParams {
            deck_id: deck.id,
            front: "  ".into(),
            back: String::new(),
            kind: CardKind::Basic,
            saved_word_id: String::new(),
            audio_key: String::new(),
            image_ref: String::new(),
            tags: String::new(),
        };
        assert!(matches!(
            create_card(&db, p.clone()),
            Err(AppError::InvalidArgument(_))
        ));
        p.front = String::new();
        assert!(matches!(
            create_card(&db, p),
            Err(AppError::InvalidArgument(_))
        ));
    }

    #[test]
    fn a_card_needs_a_real_deck() {
        let db = db();
        // The foreign key is what keeps this honest; without `foreign_keys=ON`
        // this test would pass and the card would be an orphan.
        assert!(create_card(
            &db,
            CreateCardParams {
                deck_id: "missing-deck".into(),
                front: "Haus".into(),
                ..card_template()
            },
        )
        .is_err());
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

    #[test]
    fn get_card_reports_not_found_for_a_missing_id() {
        let db = db();
        assert!(matches!(
            get_card(&db, "no-such-card"),
            Err(AppError::NotFound(_))
        ));
    }

    #[test]
    fn list_cards_orders_due_first_with_a_stable_tiebreak() {
        let db = db();
        let deck = deck_of(&db, "German");
        let a = card_of(&db, &deck.id, "aa");
        let b = card_of(&db, &deck.id, "bb");
        let c = card_of(&db, &deck.id, "cc");

        // Distinct dues remove the uuid tie-break from the result.
        pin_due(&db, &c.id, "2020-01-01 10:00:00");
        pin_due(&db, &a.id, "2021-01-01 10:00:00");
        pin_due(&db, &b.id, "2099-01-01 10:00:00");

        let fronts: Vec<String> = list_cards(&db, &deck.id)
            .unwrap()
            .into_iter()
            .map(|c| c.front)
            .collect();
        assert_eq!(fronts, vec!["cc", "aa", "bb"]);
    }

    #[test]
    fn due_cards_take_what_is_due_now_furthest_overdue_first() {
        let db = db();
        let deck = deck_of(&db, "German");
        let early = card_of(&db, &deck.id, "early");
        let late = card_of(&db, &deck.id, "late");
        let future = card_of(&db, &deck.id, "future");
        let held = card_of(&db, &deck.id, "held");

        pin_due(&db, &late.id, "2020-01-02 10:00:00");
        pin_due(&db, &early.id, "2020-01-01 10:00:00");
        pin_due(&db, &future.id, "2099-01-01 10:00:00");
        set_card_suspended(&db, &held.id, true).unwrap();

        let now =
            chrono::NaiveDateTime::parse_from_str("2020-06-01 10:00:00", sm2::TIMESTAMP_FORMAT)
                .unwrap()
                .and_utc();

        let session: Vec<String> = due_cards(&db, &deck.id, now, 10)
            .unwrap()
            .into_iter()
            .map(|c| c.front)
            .collect();
        assert_eq!(
            session,
            vec!["early", "late"],
            "furthest overdue first; future and suspended stay out"
        );

        // The cap is what keeps a backlog from swallowing a session.
        assert_eq!(
            due_cards(&db, &deck.id, now, 1).unwrap().len(),
            1,
            "the session cap holds"
        );
    }

    #[test]
    fn due_cards_refuse_a_zero_limit_or_a_missing_deck() {
        let db = db();
        let deck = deck_of(&db, "German");
        let now = Utc::now();
        assert!(matches!(
            due_cards(&db, &deck.id, now, 0),
            Err(AppError::InvalidArgument(_))
        ));
        assert!(matches!(
            due_cards(&db, "no-such-deck", now, 10),
            Err(AppError::NotFound(_))
        ));
    }

    #[test]
    fn suspension_pauses_without_erasing_the_schedule() {
        let db = db();
        let deck = deck_of(&db, "German");
        let card = card_of(&db, &deck.id, "Haus");
        review_card(&db, rated(&card.id, 4)).unwrap();
        let before = get_card(&db, &card.id).unwrap();

        set_card_suspended(&db, &card.id, true).unwrap();
        let held = get_card(&db, &card.id).unwrap();
        assert!(held.suspended);
        assert_eq!(held.ease, before.ease);
        assert_eq!(held.interval_days, before.interval_days);
        assert_eq!(held.repetitions, before.repetitions);
        assert_eq!(held.due_at, before.due_at);

        set_card_suspended(&db, &card.id, false).unwrap();
        let resumed = get_card(&db, &card.id).unwrap();
        assert!(!resumed.suspended);
        assert_eq!(
            resumed.due_at, before.due_at,
            "unsuspending resumes, not restarts"
        );
    }

    #[test]
    fn suspending_a_missing_card_reports_not_found() {
        let db = db();
        assert!(matches!(
            set_card_suspended(&db, "no-such-card", true),
            Err(AppError::NotFound(_))
        ));
    }

    // ── reviewing ────────────────────────────────────────────────────────

    #[test]
    fn a_grade_advances_the_card_and_writes_one_history_row() {
        let db = db();
        let deck = deck_of(&db, "German");
        let card = card_of(&db, &deck.id, "Haus");

        let graded = review_card(&db, rated(&card.id, 4)).unwrap();
        assert_eq!(graded.repetitions, 1);
        assert!((graded.interval_days - 1.0).abs() < 1e-9);
        assert_eq!(graded.lapses, 0);
        assert!(graded.last_reviewed_at.is_some());
        // The card comes back due in the future.
        let due = chrono::NaiveDateTime::parse_from_str(&graded.due_at, sm2::TIMESTAMP_FORMAT)
            .expect("due_at matches the schema timestamp shape");
        assert!(due > Utc::now().naive_utc());

        let history = card_with_history(&db, &card.id).unwrap().history;
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].grade, 4);
        assert!((history[0].ease_after - graded.ease).abs() < 1e-9);
        assert!(
            (history[0].interval_after - graded.interval_days).abs() < 1e-9,
            "the history row carries what the grade did"
        );
        assert_eq!(history[0].reviewed_at, graded.last_reviewed_at.unwrap());
    }

    #[test]
    fn a_grade_outside_the_scale_is_rejected_and_writes_nothing() {
        let db = db();
        let deck = deck_of(&db, "German");
        let card = card_of(&db, &deck.id, "Haus");

        for grade in [-1, 6, 42] {
            assert!(
                matches!(
                    review_card(&db, rated(&card.id, grade)),
                    Err(AppError::InvalidArgument(_))
                ),
                "grade {grade} must be rejected, not clamped"
            );
        }

        let history = card_with_history(&db, &card.id).unwrap().history;
        assert!(history.is_empty(), "a rejected grade leaves no history row");
        let untouched = get_card(&db, &card.id).unwrap();
        assert!(untouched.last_reviewed_at.is_none());
    }

    #[test]
    fn a_suspended_card_refuses_a_grade() {
        let db = db();
        let deck = deck_of(&db, "German");
        let card = card_of(&db, &deck.id, "Haus");
        set_card_suspended(&db, &card.id, true).unwrap();

        assert!(
            matches!(
                review_card(&db, rated(&card.id, 5)),
                Err(AppError::InvalidArgument(_))
            ),
            "a suspended card is one the reader asked to leave alone"
        );
        let history = card_with_history(&db, &card.id).unwrap().history;
        assert!(history.is_empty());
    }

    #[test]
    fn grading_a_missing_card_reports_not_found() {
        let db = db();
        assert!(matches!(
            review_card(&db, rated("no-such-card", 4)),
            Err(AppError::NotFound(_))
        ));
    }

    #[test]
    fn the_state_write_and_the_history_row_live_or_die_together() {
        let db = db();
        let deck = deck_of(&db, "German");
        let card = card_of(&db, &deck.id, "Haus");

        // Inject a failure exactly between the two writes: the trigger aborts
        // the history INSERT, and the transaction must take the card's new
        // state down with it.
        {
            let conn = db.conn().lock().unwrap();
            conn.execute_batch(
                "CREATE TRIGGER injected_fail BEFORE INSERT ON card_reviews \
                 BEGIN SELECT RAISE(ABORT, 'injected history failure'); END;",
            )
            .unwrap();
        }

        assert!(review_card(&db, rated(&card.id, 4)).is_err());

        {
            let conn = db.conn().lock().unwrap();
            conn.execute_batch("DROP TRIGGER injected_fail;").unwrap();
        }

        let survived = get_card(&db, &card.id).unwrap();
        assert!(
            survived.last_reviewed_at.is_none(),
            "the card state must roll back with its history row"
        );
        assert!((survived.ease - sm2::DEFAULT_EASE).abs() < 1e-9);
        assert!(card_with_history(&db, &card.id).unwrap().history.is_empty());
    }

    #[test]
    fn grading_a_card_stamps_its_saved_word() {
        let db = db();
        let deck = deck_of(&db, "German");
        db.conn()
            .lock()
            .unwrap()
            .execute("INSERT INTO saved_words (id, headword, lemma) VALUES ('sw1', 'elegant', 'elegant')", [])
            .unwrap();
        let card = create_card(
            &db,
            CreateCardParams {
                deck_id: deck.id,
                saved_word_id: "sw1".into(),
                front: "elegant".into(),
                ..card_template()
            },
        )
        .unwrap();

        review_card(&db, rated(&card.id, 3)).unwrap();

        let stamp: Option<String> = db
            .conn()
            .lock()
            .unwrap()
            .query_row(
                "SELECT last_reviewed_at FROM saved_words WHERE id = 'sw1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            stamp.is_some(),
            "the feature-432 counts read from this stamp; a graded card must leave one"
        );
    }

    #[test]
    fn the_history_reads_back_oldest_first_even_within_one_second() {
        let db = db();
        let deck = deck_of(&db, "German");
        let card = card_of(&db, &deck.id, "Haus");
        review_card(&db, rated(&card.id, 1)).unwrap();
        review_card(&db, rated(&card.id, 5)).unwrap();

        // Force a contradiction of the writing order: the first review's row
        // is backdated so only the explicit ORDER BY keeps it first.
        db.conn()
            .lock()
            .unwrap()
            .execute_batch(
                "UPDATE card_reviews SET reviewed_at = '2020-01-01 10:00:00' \
                 WHERE rowid = (SELECT MIN(rowid) FROM card_reviews);",
            )
            .unwrap();

        let history = card_with_history(&db, &card.id).unwrap().history;
        assert_eq!(history.len(), 2);
        assert!(
            history[0].reviewed_at < history[1].reviewed_at,
            "oldest first is the mandate"
        );
        // The rows stay grade-tagged even after the backdate.
        assert_eq!(history[0].grade, 1);
        assert_eq!(history[1].grade, 5);
    }

    #[test]
    fn card_with_history_reports_not_found_for_a_missing_card() {
        let db = db();
        assert!(matches!(
            card_with_history(&db, "no-such-card"),
            Err(AppError::NotFound(_))
        ));
    }

    // ── deck stats ───────────────────────────────────────────────────────

    #[test]
    fn the_stat_buckets_do_not_overlap_and_cover_the_deck() {
        let db = db();
        let deck = deck_of(&db, "German");

        card_of(&db, &deck.id, "fresh-1");
        card_of(&db, &deck.id, "fresh-2");
        let learning = card_of(&db, &deck.id, "learning");
        let mature = card_of(&db, &deck.id, "mature");
        let held = card_of(&db, &deck.id, "held");

        review_card(&db, rated(&learning.id, 3)).unwrap();
        review_card(&db, rated(&mature.id, 5)).unwrap();
        // The mature card's age is asserted, not waited for: the interval is
        // the bucket key, and pinning it keeps the test out of the clock.
        db.conn()
            .lock()
            .unwrap()
            .execute(
                "UPDATE cards SET interval_days = 45 WHERE id = ?1",
                params![mature.id],
            )
            .unwrap();
        set_card_suspended(&db, &held.id, true).unwrap();

        let stats = deck_stats(&db, &deck.id).unwrap();
        assert_eq!(stats.deck_id, deck.id);
        assert_eq!(stats.total, 5);
        assert_eq!(stats.new_cards, 2, "the fresh cards were never graded");
        assert_eq!(
            stats.learning, 1,
            "a one-day interval is below the 21-day line"
        );
        assert_eq!(stats.mature, 1, "a 45-day interval is past the 21-day line");
        assert_eq!(stats.suspended, 1);
        assert_eq!(stats.seen, 2, "learning + mature");
        assert_eq!(stats.due_now, 2, "the two fresh cards are born due");

        let covered = stats.new_cards + stats.learning + stats.mature + stats.suspended;
        assert_eq!(
            covered, stats.total,
            "every card lands in exactly one bucket"
        );
    }

    #[test]
    fn a_missing_deck_reports_not_found_rather_than_zeroes() {
        let db = db();
        assert!(matches!(
            deck_stats(&db, "no-such-deck"),
            Err(AppError::NotFound(_))
        ));
    }

    // ── Anki interchange ─────────────────────────────────────────────────

    #[test]
    fn an_escaped_field_survives_the_round_trip() {
        let nasty = "multi\tline\ntext \\ with \\backslash and \\t literal";
        let escaped = escape_anki_field(nasty);
        assert_eq!(
            escaped,
            "multi\\tline\\ntext \\\\ with \\\\backslash and \\\\t literal"
        );
        assert_eq!(unescape_anki_field(&escaped), nasty);
    }

    #[test]
    fn the_backslash_escape_comes_first_in_escaping_order() {
        // Unescaping a `\\` written last would first see `\` + `\t` and invent
        // a separator that was never typed.
        let field = "a\\tb";
        assert_eq!(escape_anki_field(field), "a\\\\tb");
        assert_eq!(unescape_anki_field(&escape_anki_field(field)), field);
    }

    #[test]
    fn an_unknown_escape_sequence_degrades_to_its_characters() {
        assert_eq!(unescape_anki_field("\\x"), "\\x");
        assert_eq!(unescape_anki_field("trailing\\"), "trailing\\");
    }

    #[test]
    fn an_export_carries_the_header_and_canonical_order() {
        let db = db();
        let deck = deck_of(&db, "German");
        let first = card_of(&db, &deck.id, "eins");
        let second = card_of(&db, &deck.id, "zwei");

        // Same-second created_at ties on the uuid otherwise; pin the order
        // the export claims to be canonical about.
        let conn = db.conn().lock().unwrap();
        conn.execute(
            "UPDATE cards SET created_at = '2020-01-01 10:00:00' WHERE id = ?1",
            params![first.id],
        )
        .unwrap();
        conn.execute(
            "UPDATE cards SET created_at = '2020-01-02 10:00:00' WHERE id = ?1",
            params![second.id],
        )
        .unwrap();
        drop(conn);

        let tsv = to_anki_tsv(&db, &deck.id).unwrap();
        let lines: Vec<&str> = tsv.lines().collect();
        assert_eq!(lines[0], ANKI_HEADER, "export opens with the column header");
        assert_eq!(lines, vec![ANKI_HEADER, "eins\t\t", "zwei\t\t"]);

        // And the export is a pure function of the deck: run it again.
        assert_eq!(to_anki_tsv(&db, &deck.id).unwrap(), tsv);
    }

    #[test]
    fn an_export_escapes_every_separator_kind() {
        let db = db();
        let deck = deck_of(&db, "German");
        create_card(
            &db,
            CreateCardParams {
                deck_id: deck.id.clone(),
                front: "a\tb\nc".into(),
                back: "x\\y".into(),
                kind: CardKind::Basic,
                tags: "a b".into(),
                ..card_template()
            },
        )
        .unwrap();

        let tsv = to_anki_tsv(&db, &deck.id).unwrap();
        let lines: Vec<&str> = tsv.lines().collect();
        assert_eq!(
            lines.len(),
            2,
            "embedded tabs and newlines stay inside one line"
        );
        assert_eq!(
            lines[1], "a\\tb\\nc\tx\\\\y\ta b",
            "the field separators are escaped, not the records"
        );
    }

    #[test]
    fn an_import_rebuilds_the_deck_it_was_exported_from() {
        let db = db();
        let source = deck_of(&db, "exported");
        create_card(
            &db,
            CreateCardParams {
                deck_id: source.id.clone(),
                front: "a\tb\nc\td".into(),
                back: "back\\slash\nsecond".into(),
                kind: CardKind::Basic,
                tags: "hard".into(),
                ..card_template()
            },
        )
        .unwrap();
        card_of(&db, &source.id, "plain");

        let tsv = to_anki_tsv(&db, &source.id).unwrap();

        let target = deck_of(&db, "imported");
        let imported = from_anki_tsv(&db, &target.id, &tsv).unwrap();
        assert_eq!(imported, 2);

        // Compare content as a set: the export orders by created_at, and the
        // import writes everything inside one clock second.
        let expected = sorted_data_lines(&tsv);
        let rebuild = to_anki_tsv(&db, &target.id).unwrap();
        let got = sorted_data_lines(&rebuild);
        assert_eq!(got, expected, "import must rebuild what export described");
    }

    fn sorted_data_lines(tsv: &str) -> Vec<String> {
        let mut lines: Vec<String> = tsv
            .lines()
            .filter(|l| *l != ANKI_HEADER)
            .map(str::to_string)
            .collect();
        lines.sort();
        lines
    }

    #[test]
    fn importing_a_deck_without_the_header_imports_every_card() {
        let db = db();
        let deck = deck_of(&db, "German");
        let imported = from_anki_tsv(&db, &deck.id, "eins\tzwei\nzwei\tdrei\n").unwrap();
        assert_eq!(imported, 2);

        // The import lands all cards in one clock second, so compare by
        // content, not by list order.
        let cards = list_cards(&db, &deck.id).unwrap();
        let by_front: std::collections::BTreeMap<&str, &str> = cards
            .iter()
            .map(|c| (c.front.as_str(), c.back.as_str()))
            .collect();
        assert_eq!(by_front.get("eins"), Some(&"zwei"));
        assert_eq!(by_front.get("zwei"), Some(&"drei"));
    }

    #[test]
    fn malformed_lines_are_skipped_and_counted_never_fatal() {
        let db = db();
        let deck = deck_of(&db, "German");

        // No tab at all; an empty front; an escaped-but-empty front
        // (the field is a single `\t`, which unescapes to a separator, not
        // to content); a well-formed line that gets through.
        let tsv = "no tab separator\n\tskipped-front\n\\t\\tskipped-back\nreal\tdata\n";
        let imported = from_anki_tsv(&db, &deck.id, tsv).unwrap();
        assert_eq!(imported, 1, "only the well-formed line lands");

        let fronts: Vec<String> = list_cards(&db, &deck.id)
            .unwrap()
            .into_iter()
            .map(|c| c.front)
            .collect();
        assert_eq!(fronts, vec!["real"]);
    }

    #[test]
    fn a_card_whose_front_really_is_the_header_word_still_imports() {
        let db = db();
        let deck = deck_of(&db, "German");
        let imported = from_anki_tsv(
            &db,
            &deck.id,
            &format!("{ANKI_HEADER}\nfront\tthe word front\n"),
        )
        .unwrap();
        assert_eq!(imported, 1, "the header is skipped on an exact match only");
        assert_eq!(list_cards(&db, &deck.id).unwrap()[0].front, "front");
    }

    #[test]
    fn importing_into_a_missing_deck_reports_not_found_before_writing() {
        let db = db();
        assert!(matches!(
            from_anki_tsv(&db, "no-such-deck", "one\ttwo\n"),
            Err(AppError::NotFound(_))
        ));
        assert!(
            list_decks(&db).unwrap().is_empty(),
            "no side effects either"
        );
    }
}

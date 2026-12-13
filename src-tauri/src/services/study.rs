//! The study suite: what is due, what has been done, and how long the rest will
//! take (features 762, 766, 767, 806–810, 812–815).
//!
//! The spaced-repetition engine already exists and is not duplicated here.
//! [`crate::services::sm2`] decides when a card comes back and
//! [`crate::services::flashcards`] owns the card rows and the review log. This
//! module is the layer *above* that: it answers the questions a reader asks
//! about their own study practice rather than about one card.
//!
//! Four decisions carry the whole module, and each one exists because the
//! obvious alternative lies to the reader:
//!
//! - **A session is a period, not a review.** `card_reviews` records events;
//!   `study_sessions` records a period of work. The dashboard's streak and goal
//!   queries read `study_sessions`, so a reader who abandoned a session
//!   halfway still keeps the cards they did review.
//! - **A streak is a set of days, not a number.** "7" cannot distinguish seven
//!   days in a row from seven days this month, so [`Streak`] carries the days
//!   themselves and derives `current` and `longest` from them.
//! - **Goal progress is a union, not a percentage.** A reader with no goal has
//!   not failed a goal, so [`GoalProgress::NoGoal`] is a state of its own and
//!   never a percentage.
//! - **A heatmap cell is a count, and zero is a real value.** A day with no
//!   reviews is `0`, not missing, because the gap is the point of the grid.
//!
//! Everything here is testable without a Tauri runtime: the functions take a
//! [`Database`] and nothing else. Time is driven through the timestamps the
//! caller writes into the rows, never through a sleep.

use std::collections::BTreeMap;
use std::str::FromStr;

use chrono::{Duration, NaiveDate, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::database::models::{Card, CardReview, Deck};
use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::flashcards;
use crate::services::sm2;

/// The most days any heatmap request may ask for.
///
/// A decade of daily cells is already more grid than a reader will look at,
/// and the bound keeps the query from being asked for a range SQLite would
/// have to materialise.
pub const MAX_HEATMAP_DAYS: u32 = 3660;

/// The most rows a session listing returns.
pub const MAX_SESSION_LIMIT: i64 = 1000;

// ── Goal periods ─────────────────────────────────────────────────────────

/// The period a study goal is measured over.
///
/// A closed set rather than a string: the boundary rejects `"hourly"` instead
/// of storing it, so a goal can never land in a period no query knows how to
/// measure.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GoalPeriod {
    Daily,
    Weekly,
    Monthly,
}

impl GoalPeriod {
    /// The number of calendar days the period covers, counting today.
    ///
    /// Weekly is a rolling seven days and monthly a rolling thirty, both
    /// ending today. A rolling window is used rather than a calendar week or a
    /// calendar month so that "the last seven days" — the window the weekly
    /// report describes — is the same window the weekly goal is measured
    /// against.
    pub fn window_days(self) -> i64 {
        match self {
            GoalPeriod::Daily => 1,
            GoalPeriod::Weekly => 7,
            GoalPeriod::Monthly => 30,
        }
    }
}

impl FromStr for GoalPeriod {
    type Err = AppError;

    fn from_str(raw: &str) -> Result<Self, Self::Err> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "daily" => Ok(GoalPeriod::Daily),
            "weekly" => Ok(GoalPeriod::Weekly),
            "monthly" => Ok(GoalPeriod::Monthly),
            other => Err(AppError::InvalidArgument(format!(
                "unknown goal period {other:?}; expected daily, weekly or monthly"
            ))),
        }
    }
}

// ── Goal progress ────────────────────────────────────────────────────────

/// Which of a goal's two targets a progress number is measured against.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GoalMetric {
    /// The count of cards reviewed in the period.
    Cards,
    /// The number of whole minutes studied in the period.
    Minutes,
}

/// How far a goal has got.
///
/// A union rather than a percentage: a percentage can exceed 100 without
/// saying so, and "no goal" is not "0% of a goal". The `metric` names which of
/// the goal's two targets the numbers count, because a ring that renders "12 of
/// 20" without saying whether those are cards or minutes is not a number a
/// reader can act on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum GoalProgress {
    /// The target was reached. `completed` may exceed `target`.
    Complete {
        completed: u32,
        target: u32,
        metric: GoalMetric,
    },
    /// Some, but not all, of the target was reached.
    InProgress {
        completed: u32,
        target: u32,
        metric: GoalMetric,
    },
    /// A goal exists and nothing has been done towards it yet.
    NotStarted { target: u32, metric: GoalMetric },
    /// No goal is set for this period, so nothing has been failed.
    NoGoal,
}

// ── Sessions ─────────────────────────────────────────────────────────────

/// One period of study.
///
/// The reader's own numbers, not the scheduler's: `cards_reviewed` and
/// `correct` are what actually happened during the sitting, and the dashboard
/// reads them rather than counting `card_reviews` rows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StudySession {
    pub id: String,
    /// The deck the session was for, or `None` for a mixed session.
    pub deck_id: Option<String>,
    pub started_at: String,
    /// `None` while the session is still open.
    pub ended_at: Option<String>,
    pub cards_reviewed: u32,
    pub correct: u32,
    pub duration_seconds: u32,
}

/// What to write into a session row.
///
/// `id` of `None` starts a new session; an `id` updates the session that
/// already exists. The counters are absolute — what has happened so far — not
/// deltas, so replaying the same update twice leaves the same row.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionParams {
    /// `None` starts a new session.
    #[serde(default)]
    pub id: Option<String>,
    /// The deck the session was for, or `None` for a mixed session.
    #[serde(default)]
    pub deck_id: Option<String>,
    pub cards_reviewed: u32,
    pub correct: u32,
    pub duration_seconds: u32,
    /// The instant the session ended, or `None` while it is still running.
    #[serde(default)]
    pub ended_at: Option<String>,
}

// ── Dashboard views ──────────────────────────────────────────────────────

/// One deck's share of the due list.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DeckDue {
    pub deck_id: String,
    pub deck_name: String,
    /// Cards due at this instant.
    pub due_now: u32,
    /// Cards due by the end of today.
    pub due_today: u32,
}

/// What is due right now, and what is due today.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DueSummary {
    /// Cards due at this instant, across the scope.
    pub total_due: u32,
    /// Cards due by the end of today, across the scope.
    pub due_today: u32,
    /// One entry per deck in the scope, including the decks with nothing due.
    pub decks: Vec<DeckDue>,
}

/// A card the reader is struggling with.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WeakArea {
    pub card_id: String,
    pub deck_id: String,
    pub deck_name: String,
    /// How many times the reader forgot this card after learning it.
    pub lapses: u32,
    /// The card's SM-2 ease factor: how easily it comes back.
    pub ease: f64,
    /// The card's prompt, so the reader recognises it.
    pub front: String,
}

/// How long a deck still needs before every card in it is mature.
///
/// The estimate carries its own assumptions: the card count, how many cards
/// are already mature, and the mean interval and growth the deck is actually
/// achieving. A bare number would be unreadable — "about a month" says nothing
/// about which month, and nothing about the deck it came from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MasteryEstimate {
    pub deck_id: String,
    pub deck_name: String,
    /// Every card in the deck.
    pub total_cards: u32,
    /// Cards already scheduled at or beyond the mature interval.
    pub mature_cards: u32,
    /// The mean interval, in days, over the cards the reader has reviewed.
    pub mean_interval_days: f64,
    /// The mean ease (growth factor) over the cards the reader has reviewed.
    pub mean_ease: f64,
    /// Days until the last card in the deck is expected to mature.
    pub estimated_days_to_mastery: u32,
}

/// One day of the weekly report.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DayActivity {
    /// `YYYY-MM-DD`.
    pub date: String,
    pub cards_reviewed: u32,
    pub minutes_studied: u32,
    pub sessions: u32,
}

/// The deck that needs the most attention.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WeakDeck {
    pub deck_id: String,
    pub deck_name: String,
    /// Cards in the deck the reader has struggled with.
    pub weak_cards: u32,
    /// Cards in the deck that are due now.
    pub due_now: u32,
}

/// The reader's last seven days.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WeeklyReport {
    /// Seven entries, oldest first.
    pub days: Vec<DayActivity>,
    pub cards_reviewed: u32,
    pub minutes_studied: u32,
    pub total_seconds: u32,
    pub sessions: u32,
    pub streak: Streak,
    /// The deck needing the most attention, or `None` when nothing is weak.
    pub weakest_deck: Option<WeakDeck>,
}

/// The days the reader studied, and the streaks they make.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Streak {
    /// The run of days ending today or yesterday.
    pub current: u32,
    /// The longest run of consecutive days anywhere in `days`.
    pub longest: u32,
    /// Every day studied, ascending, as `YYYY-MM-DD`.
    pub days: Vec<String>,
}

// ── Goals ────────────────────────────────────────────────────────────────

/// A target the reader is working towards.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StudyGoal {
    pub id: String,
    pub period: GoalPeriod,
    /// Cards to review in the period.
    pub target_cards: u32,
    /// Minutes to study in the period.
    pub target_minutes: u32,
    pub created_at: String,
}

// ── Import report ────────────────────────────────────────────────────────

/// One Anki line that did not become a card.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SkippedCard {
    /// The one-based line number in the file the reader pasted.
    pub line: u32,
    /// Why the line was skipped, in words the reader can act on.
    pub reason: String,
}

/// What one Anki import produced.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImportReport {
    pub deck_id: String,
    pub deck_name: String,
    /// Cards that landed.
    pub imported: u32,
    /// Lines that did not.
    pub skipped: u32,
    /// One entry per skipped line.
    pub skips: Vec<SkippedCard>,
}

// ── Helpers ──────────────────────────────────────────────────────────────

fn lock(db: &Database) -> AppResult<std::sync::MutexGuard<'_, Connection>> {
    db.conn().lock().map_err(|e| AppError::Other(e.to_string()))
}

/// Today, in UTC.
///
/// UTC because every timestamp the app writes is UTC: the SQLite defaults are
/// `datetime('now')` and the scheduler writes through
/// [`sm2::format_timestamp`], so a local-time day boundary would disagree
/// with the rows it is meant to bucket.
fn today() -> NaiveDate {
    Utc::now().date_naive()
}

/// The last instant of a day, as the timestamp shape the schema compares.
fn end_of_day(day: NaiveDate) -> String {
    day.and_hms_opt(23, 59, 59)
        .expect("23:59:59 is a valid time of day")
        .format(sm2::TIMESTAMP_FORMAT)
        .to_string()
}

/// The first instant of a day, as the timestamp shape the schema compares.
fn start_of_day(day: NaiveDate) -> String {
    day.and_hms_opt(0, 0, 0)
        .expect("midnight is a valid time of day")
        .format(sm2::TIMESTAMP_FORMAT)
        .to_string()
}

/// The number of days between two `YYYY-MM-DD` days, if they are consecutive.
///
/// `None` when either day does not parse or the gap is not exactly one day.
/// A hand-edited row with a broken date breaks the run rather than silently
/// joining it.
fn days_between(earlier: &str, later: &str) -> Option<i64> {
    let from = NaiveDate::parse_from_str(earlier, "%Y-%m-%d").ok()?;
    let to = NaiveDate::parse_from_str(later, "%Y-%m-%d").ok()?;
    Some((to - from).num_days())
}

/// Whether `later` is the day immediately after `earlier`.
fn is_next_day(earlier: &str, later: &str) -> bool {
    days_between(earlier, later) == Some(1)
}

/// Counts the cards in one deck that are due by `until`, ignoring suspended ones.
///
/// The same predicate [`flashcards::due_cards`] applies — a suspended card is
/// paused, not due — extended from "due now" to "due by the end of today".
fn count_due_until(db: &Database, deck_id: &str, until: &str) -> AppResult<u32> {
    let conn = lock(db)?;
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM cards
         WHERE deck_id = ?1 AND suspended = 0 AND due_at <= ?2",
        params![deck_id, until],
        |row| row.get(0),
    )?;
    Ok(count.max(0) as u32)
}

// ── Due list (feature 762) ───────────────────────────────────────────────

/// What is due now and what is due today (feature 762).
///
/// `deck_id` of `None` covers every deck; a deck id narrows the scope.
///
/// Two numbers, because they are different facts: `total_due` is what the
/// reader can start right now, and `due_today` also counts the cards that
/// come due later in the day. A reader asking "what do I have to do today?"
/// wants the second; a reader asking "can I start now?" wants the first.
///
/// The per-deck due count comes from [`flashcards::due_cards`] so that the
/// predicate — suspended cards are paused, not due — has exactly one
/// definition in the codebase. Its limit is the deck's own card count rather
/// than a fixed cap, because a capped count would quietly under-report a
/// large backlog.
pub fn due_today(db: &Database, deck_id: Option<&str>) -> AppResult<DueSummary> {
    let now = Utc::now();
    let all_decks = flashcards::list_decks(db)?;

    let scoped: Vec<Deck> = match deck_id {
        Some(id) => {
            // `deck_stats` reports a missing deck as NotFound rather than as
            // zeroes: a phantom id reporting "nothing due" reads as an empty
            // deck, which is a real state the reader must be able to tell
            // apart from a typo.
            flashcards::deck_stats(db, id)?;
            all_decks.into_iter().filter(|deck| deck.id == id).collect()
        }
        None => all_decks,
    };

    let today_end = end_of_day(today());
    let mut decks = Vec::with_capacity(scoped.len());
    let mut total_due = 0u32;
    let mut due_today_total = 0u32;

    for deck in scoped {
        let stats = flashcards::deck_stats(db, &deck.id)?;
        // The limit is the deck's card count, so the list is never truncated:
        // a count that silently stopped at a cap would under-report the
        // backlog it exists to describe.
        let due = flashcards::due_cards(db, &deck.id, now, stats.total.max(1))?;
        let due_now = due.len() as u32;
        let due_by_today = count_due_until(db, &deck.id, &today_end)?;

        total_due += due_now;
        due_today_total += due_by_today;

        decks.push(DeckDue {
            deck_id: deck.id,
            deck_name: deck.name,
            due_now,
            due_today: due_by_today,
        });
    }

    Ok(DueSummary {
        total_due,
        due_today: due_today_total,
        decks,
    })
}

// ── Streak (feature 767) ─────────────────────────────────────────────────

/// Computes the streak from a set of studied days.
///
/// Pure, so the rule can be tested against a fixed set of days rather than
/// against the wall clock.
///
/// - `current` is the run of consecutive days ending today or yesterday. A
///   streak survives until the reader has missed a whole day, so a session
///   yesterday still counts today.
/// - `longest` is the longest run anywhere in the set, so a past run is never
///   forgotten because this week's is shorter.
/// - A gap in the middle splits the run: the days `2026-01-01, 2026-01-02,
///   2026-01-04, 2026-01-05` are two streaks of two, not one of four.
pub fn streak_from_days(days: &[String], today: &str) -> Streak {
    let mut longest = 0u32;
    let mut run = 0u32;
    let mut previous: Option<&str> = None;

    for day in days {
        run = match previous {
            Some(prev) if is_next_day(prev, day) => run + 1,
            _ => 1,
        };
        if run > longest {
            longest = run;
        }
        previous = Some(day);
    }

    // The current streak is the run that reaches today (or yesterday, because
    // today is not over yet).
    let mut current = 0u32;
    if let Some(last) = days.last() {
        let yesterday = NaiveDate::parse_from_str(today, "%Y-%m-%d")
            .ok()
            .and_then(|day| day.checked_sub_signed(Duration::days(1)))
            .map(|day| day.format("%Y-%m-%d").to_string());
        let reaches_now = last == today || yesterday.as_deref() == Some(last.as_str());

        if reaches_now {
            let mut back = 1u32;
            for index in (0..days.len().saturating_sub(1)).rev() {
                if is_next_day(&days[index], &days[index + 1]) {
                    back += 1;
                } else {
                    break;
                }
            }
            current = back;
        }
    }

    Streak {
        current,
        longest,
        days: days.to_vec(),
    }
}

/// The reader's study streak (feature 767).
///
/// Computed from [`study_sessions`]: a day counts as studied when it has at
/// least one session with at least one card in it. A session the reader
/// opened and closed without reviewing anything is not a day of study, and one
/// they abandoned halfway still is.
pub fn streak(db: &Database) -> AppResult<Streak> {
    let conn = lock(db)?;
    let mut stmt = conn.prepare(
        "SELECT DISTINCT substr(started_at, 1, 10) AS day
         FROM study_sessions
         WHERE cards_reviewed > 0
         ORDER BY day ASC",
    )?;
    // The rows borrow the statement, which borrows the connection, so the
    // query is finished before the connection is released.
    let days = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;

    let today = Utc::now().format("%Y-%m-%d").to_string();
    Ok(streak_from_days(&days, &today))
}

// ── Heatmap (feature 808) ────────────────────────────────────────────────

/// The per-day review counts for the last `days` days (feature 808).
///
/// Read from `card_reviews`, because the heatmap is a record of *events*:
/// how many reviews the reader made on each day. The session rows would
/// answer a different question — how many sittings — and the two are not the
/// same thing.
///
/// Every day in the window is present, including the days with no reviews.
/// A missing day and a day with zero reviews are the same fact, and the grid
/// has to show the gap.
pub fn heatmap(db: &Database, days: u32) -> AppResult<BTreeMap<String, u32>> {
    if days == 0 {
        return Err(AppError::InvalidArgument(
            "a heatmap needs at least one day".into(),
        ));
    }
    if days > MAX_HEATMAP_DAYS {
        return Err(AppError::InvalidArgument(format!(
            "a heatmap may not span more than {MAX_HEATMAP_DAYS} days"
        )));
    }

    let last = today();
    let first = last
        .checked_sub_signed(Duration::days(days as i64 - 1))
        .ok_or_else(|| AppError::InvalidArgument("that heatmap range is too far back".into()))?;

    let mut counts: BTreeMap<String, u32> = BTreeMap::new();
    {
        let conn = lock(db)?;
        let mut stmt = conn.prepare(
            "SELECT substr(reviewed_at, 1, 10) AS day, COUNT(*) AS n
             FROM card_reviews
             WHERE substr(reviewed_at, 1, 10) >= ?1 AND substr(reviewed_at, 1, 10) <= ?2
             GROUP BY day",
        )?;
        let rows = stmt.query_map(
            params![
                first.format("%Y-%m-%d").to_string(),
                last.format("%Y-%m-%d").to_string()
            ],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        )?;
        for row in rows {
            let (day, count) = row?;
            counts.insert(day, count.max(0) as u32);
        }
    }

    // Fill the window so a day with no reviews is an explicit zero.
    for offset in 0..days as i64 {
        let day = first
            .checked_add_signed(Duration::days(offset))
            .expect("the window is inside the representable range")
            .format("%Y-%m-%d")
            .to_string();
        counts.entry(day).or_insert(0);
    }

    Ok(counts)
}

// ── Weak areas (feature 810) ─────────────────────────────────────────────

/// The cards the reader is struggling with (feature 810).
///
/// A card is weak when the reader has forgotten it at least once
/// (`lapses > 0`) or when its ease has dropped below the default — an ease
/// below 2.5 means the card has taken a grade under four. A card that has
/// only ever been graded four or better is not weak, however young it is.
///
/// The order is total: lapses descending, then ease ascending, then the card
/// id. The same data always produces the same list, so a reader who refreshes
/// the panel does not see the weak areas reshuffle.
pub fn weak_areas(db: &Database, deck_id: Option<&str>, limit: usize) -> AppResult<Vec<WeakArea>> {
    let conn = lock(db)?;
    let sql = "SELECT c.id, c.deck_id, d.name, c.lapses, c.ease, c.front
               FROM cards c
               JOIN decks d ON d.id = c.deck_id
               WHERE (c.lapses > 0 OR c.ease < ?1)
                 AND (?2 IS NULL OR c.deck_id = ?2)
               ORDER BY c.lapses DESC, c.ease ASC, c.id ASC
               LIMIT ?3";
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(params![sm2::DEFAULT_EASE, deck_id, limit as i64], |row| {
        Ok(WeakArea {
            card_id: row.get(0)?,
            deck_id: row.get(1)?,
            deck_name: row.get(2)?,
            lapses: row.get::<_, i64>(3)?.max(0) as u32,
            ease: row.get(4)?,
            front: row.get(5)?,
        })
    })?;
    let areas = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(areas)
}

// ── Mastery estimate (feature 809) ───────────────────────────────────────

/// The days one card still needs before it is mature.
///
/// **The arithmetic.** A card that has already reached the mature interval
/// needs nothing. Otherwise let `i` be its current interval in days and `e`
/// its ease:
///
/// ```text
/// n = ceil( ln(21 / i) / ln(e) )      reviews still needed
/// t = i * (e^(n-1) - 1) / (e - 1)      days until the n-th of them lands
/// ```
///
/// `n` is how many further successful reviews the card needs before its
/// interval reaches 21 days, because SM-2 multiplies the interval by the ease
/// on every success. The card is reviewed today, then again after `i` days,
/// then after `i*e` days, and so on; the sum of that geometric series is `t`.
/// The first review today is why the exponent is `n-1` and not `n`.
///
/// `i` is floored at one day and `e` at the scheduler's minimum of 1.3, so
/// the logarithm is always positive and the denominator is never zero.
fn days_to_maturity(interval_days: f64, ease: f64) -> f64 {
    if interval_days >= flashcards::MATURE_DAYS {
        return 0.0;
    }
    let interval = if interval_days.is_finite() && interval_days > 0.0 {
        interval_days
    } else {
        sm2::MIN_INTERVAL_DAYS
    };
    let growth = if ease.is_finite() && ease > 1.0 {
        ease
    } else {
        sm2::MIN_EASE
    };

    let needed = (flashcards::MATURE_DAYS / interval).ln() / growth.ln();
    let reviews = needed.ceil().max(1.0);
    let days = interval * (growth.powf(reviews - 1.0) - 1.0) / (growth - 1.0);

    if days.is_finite() {
        days.clamp(0.0, sm2::MAX_INTERVAL_DAYS)
    } else {
        sm2::MAX_INTERVAL_DAYS
    }
}

/// How long a deck still needs before every card in it is mature (feature 809).
///
/// The deck's estimate is the *slowest* card's, because a deck is mastered
/// when its last card is.
///
/// The mean interval and the mean ease are taken over the cards the reader has
/// actually reviewed: a never-reviewed card has no interval yet, and averaging
/// its zero in would report a deck that looks slower than it is.
pub fn mastery_estimate(db: &Database, deck_id: &str) -> AppResult<MasteryEstimate> {
    // A deck that does not exist has no estimate: the error is NotFound
    // rather than zeroes, because a phantom id reporting "nothing to do" reads
    // as an empty deck.
    flashcards::deck_stats(db, deck_id)?;

    let mut total_cards = 0u32;
    let mut mature_cards = 0u32;
    let mut reviewed = 0u32;
    let mut interval_sum = 0.0f64;
    let mut ease_sum = 0.0f64;
    let mut slowest = 0.0f64;

    {
        let conn = lock(db)?;
        let mut stmt = conn.prepare(
            "SELECT interval_days, ease, last_reviewed_at FROM cards WHERE deck_id = ?1",
        )?;
        let rows = stmt.query_map(params![deck_id], |row| {
            Ok((
                row.get::<_, f64>(0)?,
                row.get::<_, f64>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })?;

        for row in rows {
            let (interval, ease, last_reviewed) = row?;
            total_cards += 1;
            if interval >= flashcards::MATURE_DAYS {
                mature_cards += 1;
            }
            if last_reviewed.is_some() {
                reviewed += 1;
                interval_sum += interval;
                ease_sum += ease;
            }
            let remaining = days_to_maturity(interval, ease);
            if remaining > slowest {
                slowest = remaining;
            }
        }
    }

    let deck_name = conn_deck_name(db, deck_id)?;

    Ok(MasteryEstimate {
        deck_id: deck_id.to_string(),
        deck_name,
        total_cards,
        mature_cards,
        mean_interval_days: if reviewed == 0 {
            0.0
        } else {
            interval_sum / reviewed as f64
        },
        mean_ease: if reviewed == 0 {
            0.0
        } else {
            ease_sum / reviewed as f64
        },
        estimated_days_to_mastery: slowest.round().max(0.0) as u32,
    })
}

/// A deck's name, for the rows that carry one.
fn conn_deck_name(db: &Database, deck_id: &str) -> AppResult<String> {
    let conn = lock(db)?;
    let name: Option<String> = conn
        .query_row(
            "SELECT name FROM decks WHERE id = ?1",
            params![deck_id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(name.unwrap_or_default())
}

// ── Sessions (feature 766) ───────────────────────────────────────────────

/// Starts a session, or updates the one that is already running (feature 766).
///
/// The counters are absolute. Replaying the same update leaves the same row,
/// so a reader who closes the app mid-session and the app records the session
/// again on the next launch does not double their cards.
pub fn record_session(db: &Database, params: SessionParams) -> AppResult<StudySession> {
    if params.correct > params.cards_reviewed {
        return Err(AppError::InvalidArgument(
            "a session cannot have more correct answers than cards reviewed".into(),
        ));
    }

    // A session filed against a deck that does not exist is a phantom row; the
    // weekly report would count it and no deck list would ever show it.
    if let Some(deck_id) = params.deck_id.as_deref() {
        if !deck_id.trim().is_empty() {
            flashcards::deck_stats(db, deck_id)?;
        }
    }

    // The end instant crosses the boundary, so it is parsed and re-formatted
    // rather than stored as the caller wrote it.
    let ended_at = match params.ended_at.as_deref() {
        Some(raw) if !raw.trim().is_empty() => {
            let parsed = chrono::NaiveDateTime::parse_from_str(raw.trim(), sm2::TIMESTAMP_FORMAT)
                .map_err(|_| {
                AppError::InvalidArgument(
                    "a session end must look like `YYYY-MM-DD HH:MM:SS`".into(),
                )
            })?;
            Some(parsed.format(sm2::TIMESTAMP_FORMAT).to_string())
        }
        _ => None,
    };

    let id = match params.id.as_deref() {
        Some(id) if !id.trim().is_empty() => {
            let conn = lock(db)?;
            let changed = conn.execute(
                "UPDATE study_sessions
                 SET deck_id = ?2, ended_at = ?3, cards_reviewed = ?4, correct = ?5,
                     duration_seconds = ?6
                 WHERE id = ?1",
                params![
                    id,
                    params.deck_id.as_deref().filter(|d| !d.trim().is_empty()),
                    ended_at,
                    params.cards_reviewed as i64,
                    params.correct as i64,
                    params.duration_seconds as i64,
                ],
            )?;
            drop(conn);
            if changed == 0 {
                return Err(AppError::NotFound(format!("study session {id}")));
            }
            id.to_string()
        }
        _ => {
            let new_id = uuid::Uuid::new_v4().to_string();
            let conn = lock(db)?;
            conn.execute(
                "INSERT INTO study_sessions
                    (id, deck_id, started_at, ended_at, cards_reviewed, correct, duration_seconds)
                 VALUES (?1, ?2, datetime('now'), ?3, ?4, ?5, ?6)",
                params![
                    new_id,
                    params.deck_id.as_deref().filter(|d| !d.trim().is_empty()),
                    ended_at,
                    params.cards_reviewed as i64,
                    params.correct as i64,
                    params.duration_seconds as i64,
                ],
            )?;
            new_id
        }
    };

    session_by_id(db, &id)
}

/// One session, by id.
fn session_by_id(db: &Database, id: &str) -> AppResult<StudySession> {
    let conn = lock(db)?;
    let session = conn
        .query_row(
            "SELECT id, deck_id, started_at, ended_at, cards_reviewed, correct, duration_seconds
             FROM study_sessions WHERE id = ?1",
            params![id],
            map_session,
        )
        .optional()?;
    session.ok_or_else(|| AppError::NotFound(format!("study session {id}")))
}

fn map_session(row: &rusqlite::Row<'_>) -> rusqlite::Result<StudySession> {
    Ok(StudySession {
        id: row.get(0)?,
        deck_id: row.get(1)?,
        started_at: row.get(2)?,
        ended_at: row.get(3)?,
        cards_reviewed: row.get::<_, i64>(4)?.max(0) as u32,
        correct: row.get::<_, i64>(5)?.max(0) as u32,
        duration_seconds: row.get::<_, i64>(6)?.max(0) as u32,
    })
}

/// The reader's sessions, newest first (feature 766).
///
/// The `ORDER BY` is explicit because SQLite promises no order without one,
/// and "newest first" is the whole point of the list. The id breaks the tie
/// between two sessions started in the same second.
pub fn list_sessions(db: &Database, limit: i64) -> AppResult<Vec<StudySession>> {
    if limit < 1 {
        return Err(AppError::InvalidArgument(
            "a session list has to ask for at least one row".into(),
        ));
    }
    let conn = lock(db)?;
    let mut stmt = conn.prepare(
        "SELECT id, deck_id, started_at, ended_at, cards_reviewed, correct, duration_seconds
         FROM study_sessions
         ORDER BY started_at DESC, id DESC
         LIMIT ?1",
    )?;
    let rows = stmt.query_map(params![limit.min(MAX_SESSION_LIMIT)], map_session)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

// ── Goals (features 812, 813) ────────────────────────────────────────────

/// Sets the goal for a period, replacing the previous one (feature 812).
///
/// The table has no unique index on `period` — the schema is fenced and no
/// migration may be added — so the upsert is done explicitly: the oldest row
/// for the period is updated and any others are removed. The result is one
/// goal per period, whatever order the calls arrive in.
pub fn set_goal(
    db: &Database,
    period: GoalPeriod,
    target_cards: u32,
    target_minutes: u32,
) -> AppResult<StudyGoal> {
    let conn = lock(db)?;

    let existing: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT id FROM study_goals WHERE period = ?1 ORDER BY created_at ASC, id ASC",
        )?;
        let rows = stmt.query_map(params![goal_period_text(period)], |row| {
            row.get::<_, String>(0)
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };

    let id = match existing.first() {
        Some(id) => {
            conn.execute(
                "UPDATE study_goals SET target_cards = ?2, target_minutes = ?3 WHERE id = ?1",
                params![id, target_cards as i64, target_minutes as i64],
            )?;
            // Any extra rows for the same period are removed, so the period
            // holds exactly one goal.
            for extra in existing.iter().skip(1) {
                conn.execute("DELETE FROM study_goals WHERE id = ?1", params![extra])?;
            }
            id.clone()
        }
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO study_goals (id, period, target_cards, target_minutes)
                 VALUES (?1, ?2, ?3, ?4)",
                params![
                    id,
                    goal_period_text(period),
                    target_cards as i64,
                    target_minutes as i64
                ],
            )?;
            id
        }
    };

    conn.query_row(
        "SELECT id, period, target_cards, target_minutes, created_at
         FROM study_goals WHERE id = ?1",
        params![id],
        map_goal,
    )
    .map_err(Into::into)
}

/// The goal stored for a period, if there is one.
pub fn goal(db: &Database, period: GoalPeriod) -> AppResult<Option<StudyGoal>> {
    let conn = lock(db)?;
    let stored = conn
        .query_row(
            "SELECT id, period, target_cards, target_minutes, created_at
             FROM study_goals WHERE period = ?1
             ORDER BY created_at ASC, id ASC LIMIT 1",
            params![goal_period_text(period)],
            map_goal,
        )
        .optional()?;
    Ok(stored)
}

fn map_goal(row: &rusqlite::Row<'_>) -> rusqlite::Result<StudyGoal> {
    let period_text: String = row.get(1)?;
    Ok(StudyGoal {
        id: row.get(0)?,
        period: GoalPeriod::from_str(&period_text).unwrap_or(GoalPeriod::Daily),
        target_cards: row.get::<_, i64>(2)?.max(0) as u32,
        target_minutes: row.get::<_, i64>(3)?.max(0) as u32,
        created_at: row.get(4)?,
    })
}

/// The stored text of a period, which is what the column holds.
fn goal_period_text(period: GoalPeriod) -> &'static str {
    match period {
        GoalPeriod::Daily => "daily",
        GoalPeriod::Weekly => "weekly",
        GoalPeriod::Monthly => "monthly",
    }
}

/// How far the reader has got towards a goal (features 812, 813).
///
/// The count comes from `study_sessions`, not from `card_reviews`: a goal is
/// about the work the reader did, and a session is the period that work
/// happened in. An abandoned session still counts the cards it contained.
///
/// Which target the numbers measure is decided once and stated: the card
/// target when the goal names one, otherwise the minute target. A goal with
/// neither is no goal at all — the reader has not failed a target of zero.
pub fn goal_progress(db: &Database, period: GoalPeriod) -> AppResult<GoalProgress> {
    let Some(stored) = goal(db, period)? else {
        return Ok(GoalProgress::NoGoal);
    };

    let (metric, target) = if stored.target_cards > 0 {
        (GoalMetric::Cards, stored.target_cards)
    } else if stored.target_minutes > 0 {
        (GoalMetric::Minutes, stored.target_minutes)
    } else {
        return Ok(GoalProgress::NoGoal);
    };

    let (cards, seconds) = period_totals(db, period)?;
    let completed = match metric {
        GoalMetric::Cards => cards,
        GoalMetric::Minutes => minutes_from_seconds(seconds),
    };

    if completed >= target {
        Ok(GoalProgress::Complete {
            completed,
            target,
            metric,
        })
    } else if completed == 0 {
        Ok(GoalProgress::NotStarted { target, metric })
    } else {
        Ok(GoalProgress::InProgress {
            completed,
            target,
            metric,
        })
    }
}

/// The cards and seconds recorded in the current period.
fn period_totals(db: &Database, period: GoalPeriod) -> AppResult<(u32, u32)> {
    let last = today();
    let first = last
        .checked_sub_signed(Duration::days(period.window_days() - 1))
        .ok_or_else(|| AppError::InvalidArgument("that period reaches too far back".into()))?;

    let conn = lock(db)?;
    let (cards, seconds): (i64, i64) = conn.query_row(
        "SELECT COALESCE(SUM(cards_reviewed), 0), COALESCE(SUM(duration_seconds), 0)
         FROM study_sessions
         WHERE started_at >= ?1 AND started_at <= ?2",
        params![start_of_day(first), end_of_day(last)],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    Ok((cards.max(0) as u32, seconds.max(0) as u32))
}

/// Whole minutes, rounded up.
///
/// A reader who spent forty seconds on a card has still spent a minute of
/// their morning on it, and rounding down would report a session of real work
/// as no work at all.
fn minutes_from_seconds(seconds: u32) -> u32 {
    seconds.div_ceil(60)
}

// ── Weekly report (feature 813) ──────────────────────────────────────────

/// The reader's last seven days (feature 813).
///
/// Seven entries, oldest first, including the days with nothing in them: a
/// week with three study days and four empty ones is the shape of the reader's
/// week, and a report that only listed the busy days would hide the gaps.
pub fn weekly_report(db: &Database) -> AppResult<WeeklyReport> {
    let last = today();
    let first = last
        .checked_sub_signed(Duration::days(6))
        .ok_or_else(|| AppError::InvalidArgument("that week reaches too far back".into()))?;

    let mut by_day: BTreeMap<String, (u32, u32, u32)> = BTreeMap::new();
    {
        let conn = lock(db)?;
        let mut stmt = conn.prepare(
            "SELECT substr(started_at, 1, 10) AS day,
                    COALESCE(SUM(cards_reviewed), 0),
                    COALESCE(SUM(duration_seconds), 0),
                    COUNT(*)
             FROM study_sessions
             WHERE substr(started_at, 1, 10) >= ?1 AND substr(started_at, 1, 10) <= ?2
             GROUP BY day",
        )?;
        let rows = stmt.query_map(
            params![
                first.format("%Y-%m-%d").to_string(),
                last.format("%Y-%m-%d").to_string()
            ],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            },
        )?;
        for row in rows {
            let (day, cards, seconds, sessions) = row?;
            by_day.insert(
                day,
                (
                    cards.max(0) as u32,
                    seconds.max(0) as u32,
                    sessions.max(0) as u32,
                ),
            );
        }
    }

    let mut days = Vec::with_capacity(7);
    let mut cards_reviewed = 0u32;
    let mut total_seconds = 0u32;
    let mut sessions = 0u32;
    for offset in 0..7 {
        let date = first
            .checked_add_signed(Duration::days(offset))
            .expect("the week is inside the representable range")
            .format("%Y-%m-%d")
            .to_string();
        let (cards, seconds, count) = by_day.get(&date).copied().unwrap_or((0, 0, 0));
        cards_reviewed += cards;
        total_seconds += seconds;
        sessions += count;
        days.push(DayActivity {
            date: date.clone(),
            cards_reviewed: cards,
            minutes_studied: minutes_from_seconds(seconds),
            sessions: count,
        });
    }

    let streak = streak(db)?;
    let weakest_deck = weakest_deck(db)?;

    Ok(WeeklyReport {
        days,
        cards_reviewed,
        minutes_studied: minutes_from_seconds(total_seconds),
        total_seconds,
        sessions,
        streak,
        weakest_deck,
    })
}

/// The deck needing the most attention, if any deck does.
fn weakest_deck(db: &Database) -> AppResult<Option<WeakDeck>> {
    let now = sm2::format_timestamp(Utc::now());
    let conn = lock(db)?;
    let found = conn
        .query_row(
            "SELECT c.deck_id,
                    d.name,
                    COUNT(*) AS weak_cards,
                    (SELECT COUNT(*) FROM cards c2
                      WHERE c2.deck_id = c.deck_id AND c2.suspended = 0 AND c2.due_at <= ?1)
                       AS due_now
             FROM cards c
             JOIN decks d ON d.id = c.deck_id
             WHERE c.lapses > 0 OR c.ease < ?2
             GROUP BY c.deck_id, d.name
             ORDER BY weak_cards DESC, due_now DESC, d.name ASC, c.deck_id ASC
             LIMIT 1",
            params![now, sm2::DEFAULT_EASE],
            |row| {
                Ok(WeakDeck {
                    deck_id: row.get(0)?,
                    deck_name: row.get(1)?,
                    weak_cards: row.get::<_, i64>(2)?.max(0) as u32,
                    due_now: row.get::<_, i64>(3)?.max(0) as u32,
                })
            },
        )
        .optional()?;
    Ok(found)
}

// ── Export (feature 814) ─────────────────────────────────────────────────

/// Everything the reader has studied, as one JSON document (feature 814).
///
/// Decks, cards, reviews and sessions in one object, so the file can be read
/// by something other than this app without knowing the schema. The rows are
/// read in a stated order so two exports of the same data are the same
/// document.
pub fn export_study_data(db: &Database) -> AppResult<String> {
    let conn = lock(db)?;

    let mut deck_stmt = conn.prepare(
        "SELECT id, name, source, created_at FROM decks ORDER BY created_at ASC, id ASC",
    )?;
    let decks = deck_stmt
        .query_map([], |row| {
            Ok(Deck {
                id: row.get(0)?,
                name: row.get(1)?,
                source: row.get(2)?,
                created_at: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<Deck>>>()?;

    let mut card_stmt = conn.prepare(
        "SELECT id, deck_id, saved_word_id, front, back, kind, audio_key, image_ref, tags,
                ease, interval_days, repetitions, lapses, due_at, last_reviewed_at,
                suspended, created_at
         FROM cards ORDER BY created_at ASC, id ASC",
    )?;
    let cards = card_stmt
        .query_map([], |row| {
            let kind_text: String = row.get(5)?;
            Ok(Card {
                id: row.get(0)?,
                deck_id: row.get(1)?,
                saved_word_id: row.get(2)?,
                front: row.get(3)?,
                back: row.get(4)?,
                kind: match kind_text.as_str() {
                    "cloze" => crate::database::models::CardKind::Cloze,
                    "image_occlusion" => crate::database::models::CardKind::ImageOcclusion,
                    _ => crate::database::models::CardKind::Basic,
                },
                audio_key: row.get(6)?,
                image_ref: row.get(7)?,
                tags: row.get(8)?,
                ease: row.get(9)?,
                interval_days: row.get(10)?,
                repetitions: row.get(11)?,
                lapses: row.get(12)?,
                due_at: row.get(13)?,
                last_reviewed_at: row.get(14)?,
                suspended: row.get::<_, i64>(15)? != 0,
                created_at: row.get(16)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<Card>>>()?;

    let mut review_stmt = conn.prepare(
        "SELECT id, card_id, grade, reviewed_at, ease_after, interval_after
         FROM card_reviews ORDER BY reviewed_at ASC, id ASC",
    )?;
    let reviews = review_stmt
        .query_map([], |row| {
            Ok(CardReview {
                id: row.get(0)?,
                card_id: row.get(1)?,
                grade: row.get(2)?,
                reviewed_at: row.get(3)?,
                ease_after: row.get(4)?,
                interval_after: row.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<CardReview>>>()?;

    let mut session_stmt = conn.prepare(
        "SELECT id, deck_id, started_at, ended_at, cards_reviewed, correct, duration_seconds
         FROM study_sessions ORDER BY started_at ASC, id ASC",
    )?;
    let sessions = session_stmt
        .query_map([], map_session)?
        .collect::<rusqlite::Result<Vec<StudySession>>>()?;

    let document = serde_json::json!({
        "version": 1,
        "exported_at": Utc::now().to_rfc3339(),
        "decks": decks,
        "cards": cards,
        "reviews": reviews,
        "sessions": sessions,
    });

    Ok(serde_json::to_string_pretty(&document)?)
}

// ── Anki import (feature 815) ────────────────────────────────────────────

/// The deck name an import uses when the caller does not name one.
const IMPORT_DECK_PREFIX: &str = "Anki import";

/// Imports an Anki TSV file and reports what happened (feature 815).
///
/// The write itself is [`flashcards::from_anki_tsv`], which owns the format;
/// this function adds the report the reader needs: how many cards landed,
/// how many lines did not, and why each one did not.
///
/// The file carries no deck name, so the deck is created here. The name is
/// "Anki import", and "Anki import 2", "Anki import 3" and so on when the
/// earlier ones are taken — a second paste must not land in the first deck.
pub fn import_anki_report(db: &Database, tsv: &str) -> AppResult<ImportReport> {
    let skips = classify_anki_lines(tsv);

    let deck = flashcards::create_deck(db, &next_import_deck_name(db)?, Some("import"))?;
    let imported = flashcards::from_anki_tsv(db, &deck.id, tsv)?;

    Ok(ImportReport {
        deck_id: deck.id,
        deck_name: deck.name,
        imported: imported as u32,
        skipped: skips.len() as u32,
        skips,
    })
}

/// The lines of an Anki TSV file that cannot become cards, and why.
///
/// The rule is the one [`flashcards::from_anki_tsv`] applies: two or three
/// tab-separated columns, with a front that is not blank after unescaping.
/// The header line is skipped on an exact match, so a card whose front really
/// is the word `front` still imports.
///
/// The two must agree about every line, and the tests pin that: the count
/// [`flashcards::from_anki_tsv`] reports plus the count of skips here equals
/// the number of lines in the file.
fn classify_anki_lines(tsv: &str) -> Vec<SkippedCard> {
    let mut skips = Vec::new();

    for (index, raw_line) in tsv.lines().enumerate() {
        if raw_line == flashcards::ANKI_HEADER {
            continue;
        }
        // The columns are read one at a time rather than collected: Anki rows
        // have two or three of them, and a fourth is the interesting case.
        let mut columns = raw_line.split('\t');
        let first = columns.next().unwrap_or("");
        let second = columns.next();
        let _third = columns.next();
        let fourth = columns.next();

        if second.is_none() {
            skips.push(SkippedCard {
                line: index as u32 + 1,
                reason: "no tab separating the front from the back".into(),
            });
            continue;
        }
        if fourth.is_some() {
            skips.push(SkippedCard {
                line: index as u32 + 1,
                reason: "more than three columns; Anki rows have two or three".into(),
            });
            continue;
        }
        let front = flashcards::unescape_anki_field(first);
        if front.trim().is_empty() {
            skips.push(SkippedCard {
                line: index as u32 + 1,
                reason: "the front is empty".into(),
            });
        }
    }

    skips
}

/// The first free "Anki import" name.
fn next_import_deck_name(db: &Database) -> AppResult<String> {
    let decks = flashcards::list_decks(db)?;
    let taken: Vec<&str> = decks.iter().map(|deck| deck.name.as_str()).collect();

    let mut candidate = IMPORT_DECK_PREFIX.to_string();
    let mut suffix = 2;
    while taken.contains(&candidate.as_str()) {
        candidate = format!("{IMPORT_DECK_PREFIX} {suffix}");
        suffix += 1;
    }
    Ok(candidate)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::models::CreateCardParams;

    fn db() -> Database {
        Database::open_in_memory().expect("in-memory database opens")
    }

    fn deck_of(db: &Database, name: &str) -> Deck {
        flashcards::create_deck(db, name, None).expect("deck is created")
    }

    fn card_of(db: &Database, deck_id: &str, front: &str) -> Card {
        flashcards::create_card(
            db,
            CreateCardParams {
                deck_id: deck_id.to_string(),
                front: front.to_string(),
                back: String::new(),
                kind: crate::database::models::CardKind::Basic,
                saved_word_id: String::new(),
                audio_key: String::new(),
                image_ref: String::new(),
                tags: String::new(),
            },
        )
        .expect("card is created")
    }

    /// Writes a session row with a chosen start date, so a test drives time
    /// through the row rather than through a sleep.
    fn session_on(db: &Database, started_at: &str, cards: u32) -> StudySession {
        let id = uuid::Uuid::new_v4().to_string();
        db.conn()
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO study_sessions (id, deck_id, started_at, cards_reviewed, correct)
                 VALUES (?1, NULL, ?2, ?3, ?3)",
                params![id, started_at, cards as i64],
            )
            .expect("session is written");
        session_by_id(db, &id).expect("session reads back")
    }

    fn day(offset: i64) -> String {
        (Utc::now().date_naive() - Duration::days(offset))
            .format("%Y-%m-%d")
            .to_string()
    }

    // ── streak ───────────────────────────────────────────────────────────

    #[test]
    fn a_gap_in_the_middle_splits_the_streak_in_two() {
        // Derived from the rule, not from a run: 01-01 and 01-02 are
        // consecutive, 01-03 is missing, 01-04 and 01-05 are consecutive. So
        // the longest run is two, and the run ending today (01-05) is two.
        let days = vec![
            "2026-01-01".to_string(),
            "2026-01-02".to_string(),
            "2026-01-04".to_string(),
            "2026-01-05".to_string(),
        ];
        let streak = streak_from_days(&days, "2026-01-05");
        assert_eq!(streak.current, 2);
        assert_eq!(streak.longest, 2);
        assert_eq!(streak.days, days);
    }

    #[test]
    fn a_streak_that_ends_yesterday_is_still_current() {
        // Today is not over yet, so a reader who studied yesterday has not
        // broken their streak.
        let days = vec!["2026-01-03".to_string(), "2026-01-04".to_string()];
        let streak = streak_from_days(&days, "2026-01-05");
        assert_eq!(streak.current, 2);
        assert_eq!(streak.longest, 2);
    }

    #[test]
    fn a_streak_that_ended_two_days_ago_is_broken_but_remembered() {
        let days = vec!["2026-01-01".to_string(), "2026-01-02".to_string()];
        let streak = streak_from_days(&days, "2026-01-05");
        assert_eq!(streak.current, 0, "the current run does not reach today");
        assert_eq!(streak.longest, 2, "the past run is still the longest");
    }

    #[test]
    fn the_longest_run_can_be_longer_than_the_current_one() {
        let days = vec![
            "2026-01-01".to_string(),
            "2026-01-02".to_string(),
            "2026-01-03".to_string(),
            "2026-01-04".to_string(),
            "2026-01-05".to_string(),
            "2026-01-10".to_string(),
        ];
        let streak = streak_from_days(&days, "2026-01-10");
        assert_eq!(streak.current, 1);
        assert_eq!(streak.longest, 5);
    }

    #[test]
    fn no_days_is_no_streak() {
        let streak = streak_from_days(&[], "2026-01-05");
        assert_eq!(streak.current, 0);
        assert_eq!(streak.longest, 0);
        assert!(streak.days.is_empty());
    }

    #[test]
    fn a_day_with_no_cards_reviewed_is_not_a_day_of_study() {
        let db = db();
        session_on(&db, &format!("{} 09:00:00", day(0)), 0);
        session_on(&db, &format!("{} 09:00:00", day(1)), 3);

        let streak = streak(&db).unwrap();
        assert_eq!(
            streak.days,
            vec![day(1)],
            "an empty session is not studying"
        );
        assert_eq!(streak.current, 1);
    }

    #[test]
    fn the_streak_reads_the_sessions_not_the_reviews() {
        let db = db();
        session_on(&db, &format!("{} 09:00:00", day(0)), 4);
        session_on(&db, &format!("{} 09:00:00", day(1)), 4);

        let streak = streak(&db).unwrap();
        assert_eq!(streak.days.len(), 2);
        assert_eq!(streak.current, 2);
    }

    // ── due list ────────────────────────────────────────────────────────

    #[test]
    fn the_due_summary_counts_what_is_due_and_says_which_deck() {
        let db = db();
        let german = deck_of(&db, "German");
        let japanese = deck_of(&db, "Japanese");
        card_of(&db, &german.id, "eins");
        card_of(&db, &german.id, "zwei");
        card_of(&db, &japanese.id, "ichi");

        let summary = due_today(&db, None).unwrap();
        assert_eq!(summary.total_due, 3, "every new card is born due");
        assert_eq!(summary.decks.len(), 2);
        let german_row = summary
            .decks
            .iter()
            .find(|deck| deck.deck_id == german.id)
            .expect("the German deck is listed");
        assert_eq!(german_row.due_now, 2);
        assert_eq!(german_row.deck_name, "German");
    }

    #[test]
    fn a_narrowed_due_summary_only_covers_that_deck() {
        let db = db();
        let german = deck_of(&db, "German");
        let japanese = deck_of(&db, "Japanese");
        card_of(&db, &german.id, "eins");
        card_of(&db, &japanese.id, "ichi");

        let summary = due_today(&db, Some(&japanese.id)).unwrap();
        assert_eq!(summary.total_due, 1);
        assert_eq!(summary.decks.len(), 1);
        assert_eq!(summary.decks[0].deck_id, japanese.id);
    }

    #[test]
    fn a_missing_deck_in_the_due_summary_is_not_found_not_zeroes() {
        let db = db();
        assert!(matches!(
            due_today(&db, Some("no-such-deck")),
            Err(AppError::NotFound(_))
        ));
    }

    #[test]
    fn the_due_count_agrees_with_the_scheduler_s_own_due_list() {
        // The summary counts through `flashcards::due_cards`; this pins that
        // the count and the list the review screen shows are the same fact.
        let db = db();
        let deck = deck_of(&db, "German");
        for front in ["a", "b", "c"] {
            card_of(&db, &deck.id, front);
        }

        let summary = due_today(&db, Some(&deck.id)).unwrap();
        let list = flashcards::due_cards(&db, &deck.id, Utc::now(), 100).unwrap();
        assert_eq!(summary.total_due as usize, list.len());
    }

    // ── heatmap ──────────────────────────────────────────────────────────

    #[test]
    fn the_heatmap_counts_reviews_per_day_and_keeps_the_empty_days() {
        let db = db();
        let deck = deck_of(&db, "German");
        let card = card_of(&db, &deck.id, "Haus");

        // Two reviews on one day, one on another, written straight into the
        // log so the test drives time through the row.
        let conn = db.conn().lock().unwrap();
        for (when, grade) in [
            (format!("{} 09:00:00", day(0)), 4),
            (format!("{} 09:30:00", day(0)), 5),
            (format!("{} 10:00:00", day(2)), 3),
        ] {
            conn.execute(
                "INSERT INTO card_reviews (id, card_id, grade, reviewed_at, ease_after, interval_after)
                 VALUES (?1, ?2, ?3, ?4, 2.5, 1.0)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    card.id,
                    grade,
                    when
                ],
            )
            .unwrap();
        }
        drop(conn);

        let cells = heatmap(&db, 7).unwrap();
        assert_eq!(cells.len(), 7, "every day in the window is present");
        assert_eq!(cells.get(&day(0)), Some(&2));
        assert_eq!(cells.get(&day(2)), Some(&1));
        assert_eq!(cells.get(&day(1)), Some(&0), "a quiet day is a zero");
    }

    #[test]
    fn a_heatmap_of_zero_days_is_rejected() {
        let db = db();
        assert!(matches!(heatmap(&db, 0), Err(AppError::InvalidArgument(_))));
    }

    // ── weak areas ──────────────────────────────────────────────────────

    #[test]
    fn weak_areas_list_the_forgotten_cards_and_nothing_else() {
        let db = db();
        let deck = deck_of(&db, "German");
        let forgotten = card_of(&db, &deck.id, "forgotten");
        let healthy = card_of(&db, &deck.id, "healthy");

        // A forgotten card: graded once, then forgotten. Lapses go to one and
        // the ease drops.
        flashcards::review_card(
            &db,
            crate::database::models::ReviewCardParams {
                card_id: forgotten.id.clone(),
                grade: 4,
            },
        )
        .unwrap();
        flashcards::review_card(
            &db,
            crate::database::models::ReviewCardParams {
                card_id: forgotten.id.clone(),
                grade: 1,
            },
        )
        .unwrap();
        flashcards::review_card(
            &db,
            crate::database::models::ReviewCardParams {
                card_id: healthy.id.clone(),
                grade: 4,
            },
        )
        .unwrap();

        let areas = weak_areas(&db, Some(&deck.id), 10).unwrap();
        assert_eq!(areas.len(), 1, "only the forgotten card is weak");
        assert_eq!(areas[0].card_id, forgotten.id);
        assert_eq!(areas[0].lapses, 1);
        assert_eq!(areas[0].front, "forgotten");
        assert!(areas[0].ease < sm2::DEFAULT_EASE);
    }

    #[test]
    fn weak_areas_are_ordered_by_lapses_then_ease_then_id() {
        let db = db();
        let deck = deck_of(&db, "German");
        let one = card_of(&db, &deck.id, "one-lapse");
        let two = card_of(&db, &deck.id, "two-lapses");

        for (card, grades) in [(&one, vec![4, 1]), (&two, vec![4, 1, 1])] {
            for grade in grades {
                flashcards::review_card(
                    &db,
                    crate::database::models::ReviewCardParams {
                        card_id: card.id.clone(),
                        grade,
                    },
                )
                .unwrap();
            }
        }

        let areas = weak_areas(&db, Some(&deck.id), 10).unwrap();
        assert_eq!(areas.len(), 2);
        assert_eq!(areas[0].card_id, two.id, "more lapses comes first");
        assert_eq!(areas[1].card_id, one.id);
    }

    #[test]
    fn the_weak_area_limit_is_honoured() {
        let db = db();
        let deck = deck_of(&db, "German");
        for _ in 0..3 {
            let card = card_of(&db, &deck.id, "weak");
            flashcards::review_card(
                &db,
                crate::database::models::ReviewCardParams {
                    card_id: card.id.clone(),
                    grade: 0,
                },
            )
            .unwrap();
        }
        assert_eq!(weak_areas(&db, Some(&deck.id), 2).unwrap().len(), 2);
    }

    // ── mastery ──────────────────────────────────────────────────────────

    #[test]
    fn a_deck_of_fresh_cards_estimates_a_long_way_to_mastery() {
        let db = db();
        let deck = deck_of(&db, "German");
        card_of(&db, &deck.id, "eins");

        let estimate = mastery_estimate(&db, &deck.id).unwrap();
        assert_eq!(estimate.total_cards, 1);
        assert_eq!(estimate.mature_cards, 0);
        assert_eq!(
            estimate.mean_interval_days, 0.0,
            "never reviewed, no interval"
        );
        assert!(
            estimate.estimated_days_to_mastery > 0,
            "a fresh card is not mature"
        );
    }

    #[test]
    fn a_fully_mature_deck_estimates_no_more_work() {
        let db = db();
        let deck = deck_of(&db, "German");
        let card = card_of(&db, &deck.id, "eins");
        db.conn()
            .lock()
            .unwrap()
            .execute(
                "UPDATE cards SET interval_days = 30, last_reviewed_at = '2026-01-01 09:00:00' WHERE id = ?1",
                params![card.id],
            )
            .unwrap();

        let estimate = mastery_estimate(&db, &deck.id).unwrap();
        assert_eq!(estimate.mature_cards, 1);
        assert_eq!(estimate.estimated_days_to_mastery, 0);
        assert!((estimate.mean_interval_days - 30.0).abs() < 1e-9);
    }

    #[test]
    fn the_mastery_estimate_grows_as_the_interval_shrinks() {
        // Derived from the arithmetic in `days_to_maturity`: a card already at
        // 20 days needs one review to pass 21, so it matures today; a card at
        // one day needs four.
        let nearly = days_to_maturity(20.0, 2.5);
        let fresh = days_to_maturity(1.0, 2.5);
        assert_eq!(nearly, 0.0, "one review today takes it past 21 days");
        assert!(fresh > nearly);
        assert!(
            (fresh - 9.75).abs() < 0.01,
            "1 + 2.5 + 6.25 days of reviews, got {fresh}"
        );
    }

    #[test]
    fn a_missing_deck_has_no_mastery_estimate() {
        let db = db();
        assert!(matches!(
            mastery_estimate(&db, "no-such-deck"),
            Err(AppError::NotFound(_))
        ));
    }

    // ── sessions ────────────────────────────────────────────────────────

    #[test]
    fn a_session_is_recorded_and_read_back() {
        let db = db();
        let deck = deck_of(&db, "German");

        let session = record_session(
            &db,
            SessionParams {
                id: None,
                deck_id: Some(deck.id.clone()),
                cards_reviewed: 12,
                correct: 9,
                duration_seconds: 600,
                ended_at: None,
            },
        )
        .unwrap();

        assert_eq!(session.cards_reviewed, 12);
        assert_eq!(session.correct, 9);
        assert_eq!(session.duration_seconds, 600);
        assert_eq!(session.deck_id.as_deref(), Some(deck.id.as_str()));
        assert!(session.ended_at.is_none(), "the session is still open");
    }

    #[test]
    fn recording_the_same_session_twice_does_not_double_it() {
        let db = db();
        let params = SessionParams {
            id: None,
            deck_id: None,
            cards_reviewed: 5,
            correct: 4,
            duration_seconds: 60,
            ended_at: None,
        };
        let first = record_session(&db, params.clone()).unwrap();
        let second = record_session(
            &db,
            SessionParams {
                id: Some(first.id.clone()),
                ..params
            },
        )
        .unwrap();

        assert_eq!(second.cards_reviewed, 5, "the counters are absolute");
        assert_eq!(list_sessions(&db, 10).unwrap().len(), 1);
    }

    #[test]
    fn a_session_cannot_have_more_correct_answers_than_cards() {
        let db = db();
        assert!(matches!(
            record_session(
                &db,
                SessionParams {
                    id: None,
                    deck_id: None,
                    cards_reviewed: 3,
                    correct: 4,
                    duration_seconds: 10,
                    ended_at: None,
                }
            ),
            Err(AppError::InvalidArgument(_))
        ));
    }

    #[test]
    fn a_malformed_session_end_is_rejected() {
        let db = db();
        assert!(matches!(
            record_session(
                &db,
                SessionParams {
                    id: None,
                    deck_id: None,
                    cards_reviewed: 1,
                    correct: 1,
                    duration_seconds: 10,
                    ended_at: Some("yesterday".into()),
                }
            ),
            Err(AppError::InvalidArgument(_))
        ));
    }

    #[test]
    fn updating_a_missing_session_reports_not_found() {
        let db = db();
        assert!(matches!(
            record_session(
                &db,
                SessionParams {
                    id: Some("no-such-session".into()),
                    deck_id: None,
                    cards_reviewed: 1,
                    correct: 1,
                    duration_seconds: 10,
                    ended_at: None,
                }
            ),
            Err(AppError::NotFound(_))
        ));
    }

    #[test]
    fn the_session_list_is_newest_first() {
        let db = db();
        session_on(&db, "2026-01-01 09:00:00", 3);
        session_on(&db, "2026-03-01 09:00:00", 3);
        session_on(&db, "2026-02-01 09:00:00", 3);

        let sessions = list_sessions(&db, 10).unwrap();
        assert_eq!(sessions.len(), 3);
        assert_eq!(sessions[0].started_at, "2026-03-01 09:00:00");
        assert_eq!(sessions[1].started_at, "2026-02-01 09:00:00");
        assert_eq!(sessions[2].started_at, "2026-01-01 09:00:00");
    }

    #[test]
    fn a_session_list_has_to_ask_for_at_least_one_row() {
        let db = db();
        assert!(matches!(
            list_sessions(&db, 0),
            Err(AppError::InvalidArgument(_))
        ));
    }

    // ── goals ───────────────────────────────────────────────────────────

    #[test]
    fn setting_a_goal_twice_replaces_the_first() {
        let db = db();
        let first = set_goal(&db, GoalPeriod::Daily, 20, 0).unwrap();
        let second = set_goal(&db, GoalPeriod::Daily, 30, 0).unwrap();

        assert_eq!(first.id, second.id, "the same goal row is updated");
        assert_eq!(second.target_cards, 30);
        assert_eq!(
            goal(&db, GoalPeriod::Daily).unwrap().unwrap().target_cards,
            30
        );
    }

    #[test]
    fn goals_for_different_periods_live_side_by_side() {
        let db = db();
        set_goal(&db, GoalPeriod::Daily, 20, 0).unwrap();
        set_goal(&db, GoalPeriod::Weekly, 100, 0).unwrap();

        assert_eq!(
            goal(&db, GoalPeriod::Daily).unwrap().unwrap().target_cards,
            20
        );
        assert_eq!(
            goal(&db, GoalPeriod::Weekly).unwrap().unwrap().target_cards,
            100
        );
    }

    #[test]
    fn no_goal_is_not_a_failed_goal() {
        let db = db();
        assert_eq!(
            goal_progress(&db, GoalPeriod::Daily).unwrap(),
            GoalProgress::NoGoal
        );
    }

    #[test]
    fn a_goal_with_work_done_is_in_progress_and_then_complete() {
        let db = db();
        set_goal(&db, GoalPeriod::Daily, 10, 0).unwrap();
        assert_eq!(
            goal_progress(&db, GoalPeriod::Daily).unwrap(),
            GoalProgress::NotStarted {
                target: 10,
                metric: GoalMetric::Cards
            }
        );

        session_on(&db, &format!("{} 09:00:00", day(0)), 4);
        assert_eq!(
            goal_progress(&db, GoalPeriod::Daily).unwrap(),
            GoalProgress::InProgress {
                completed: 4,
                target: 10,
                metric: GoalMetric::Cards
            }
        );

        session_on(&db, &format!("{} 10:00:00", day(0)), 7);
        assert_eq!(
            goal_progress(&db, GoalPeriod::Daily).unwrap(),
            GoalProgress::Complete {
                completed: 11,
                target: 10,
                metric: GoalMetric::Cards
            }
        );
    }

    #[test]
    fn a_minutes_only_goal_is_measured_in_minutes() {
        let db = db();
        set_goal(&db, GoalPeriod::Daily, 0, 15).unwrap();
        session_on(&db, &format!("{} 09:00:00", day(0)), 2);

        let progress = goal_progress(&db, GoalPeriod::Daily).unwrap();
        assert_eq!(
            progress,
            GoalProgress::NotStarted {
                target: 15,
                metric: GoalMetric::Minutes
            }
        );
    }

    #[test]
    fn work_from_yesterday_does_not_count_towards_todays_goal() {
        let db = db();
        set_goal(&db, GoalPeriod::Daily, 5, 0).unwrap();
        session_on(&db, &format!("{} 09:00:00", day(1)), 9);

        assert_eq!(
            goal_progress(&db, GoalPeriod::Daily).unwrap(),
            GoalProgress::NotStarted {
                target: 5,
                metric: GoalMetric::Cards
            }
        );
    }

    // ── weekly report ───────────────────────────────────────────────────

    #[test]
    fn the_weekly_report_covers_seven_days_and_totals_the_work() {
        let db = db();
        session_on(&db, &format!("{} 09:00:00", day(0)), 10);
        session_on(&db, &format!("{} 10:00:00", day(0)), 5);
        session_on(&db, &format!("{} 09:00:00", day(3)), 2);

        let report = weekly_report(&db).unwrap();
        assert_eq!(report.days.len(), 7, "seven days, empty ones included");
        assert_eq!(report.cards_reviewed, 17);
        assert_eq!(report.sessions, 3);
        assert_eq!(report.days[6].date, day(0));
        assert_eq!(report.days[6].cards_reviewed, 15);
        assert_eq!(report.days[3].cards_reviewed, 2);
        assert_eq!(report.days[0].cards_reviewed, 0, "an empty day is a zero");
    }

    #[test]
    fn the_weekly_report_names_the_weakest_deck() {
        let db = db();
        let strong = deck_of(&db, "Strong");
        let weak = deck_of(&db, "Weak");
        let card = card_of(&db, &weak.id, "hard");
        for grade in [4, 1] {
            flashcards::review_card(
                &db,
                crate::database::models::ReviewCardParams {
                    card_id: card.id.clone(),
                    grade,
                },
            )
            .unwrap();
        }
        card_of(&db, &strong.id, "fine");

        let report = weekly_report(&db).unwrap();
        let weakest = report.weakest_deck.expect("a deck needs attention");
        assert_eq!(weakest.deck_id, weak.id);
        assert_eq!(weakest.weak_cards, 1);
    }

    #[test]
    fn the_weekly_report_has_no_weakest_deck_when_nothing_is_weak() {
        let db = db();
        let deck = deck_of(&db, "Strong");
        card_of(&db, &deck.id, "fine");

        let report = weekly_report(&db).unwrap();
        assert!(report.weakest_deck.is_none());
    }

    // ── export ──────────────────────────────────────────────────────────

    #[test]
    fn the_export_carries_the_decks_the_cards_and_the_sessions() {
        let db = db();
        let deck = deck_of(&db, "German");
        card_of(&db, &deck.id, "eins");
        session_on(&db, "2026-01-01 09:00:00", 3);

        let json = export_study_data(&db).unwrap();
        let value: serde_json::Value = serde_json::from_str(&json).expect("the export is JSON");
        assert_eq!(value["decks"].as_array().unwrap().len(), 1);
        assert_eq!(value["cards"].as_array().unwrap().len(), 1);
        assert_eq!(value["reviews"].as_array().unwrap().len(), 0);
        assert_eq!(value["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(value["decks"][0]["name"], "German");
    }

    // ── anki import ─────────────────────────────────────────────────────

    #[test]
    fn the_import_report_counts_the_cards_and_explains_the_skips() {
        let db = db();
        let report = import_anki_report(&db, "front\tback\ttags\nreal\tdata\ttag\n").unwrap();
        assert_eq!(report.imported, 1);
        assert_eq!(report.skipped, 0);
        assert!(report.skips.is_empty());
        assert_eq!(report.deck_name, "Anki import");
    }

    #[test]
    fn a_malformed_anki_line_is_skipped_with_a_reason() {
        let db = db();
        let report =
            import_anki_report(&db, "no tab here\n\tdangling front\nreal\tdata\n").unwrap();
        assert_eq!(report.imported, 1);
        assert_eq!(report.skipped, 2);
        assert_eq!(report.skips[0].line, 1);
        assert!(report.skips[0].reason.contains("tab"));
        assert_eq!(report.skips[1].line, 2);
        assert!(report.skips[1].reason.contains("front"));
    }

    #[test]
    fn a_second_import_gets_its_own_deck() {
        let db = db();
        let first = import_anki_report(&db, "a\tb\n").unwrap();
        let second = import_anki_report(&db, "c\td\n").unwrap();
        assert_eq!(first.deck_name, "Anki import");
        assert_eq!(second.deck_name, "Anki import 2");
        assert_ne!(first.deck_id, second.deck_id);
    }

    #[test]
    fn the_import_report_accounts_for_every_line_of_the_file() {
        // The report and the importer must agree about every line: the cards
        // that landed plus the lines that did not is the number of lines.
        let db = db();
        let tsv = "front\tback\ttags\nreal\tdata\ttag\nno tab here\n\tdangling front\nreal\ttwo\tthree\textra\n";
        let report = import_anki_report(&db, tsv).unwrap();
        let data_lines = tsv
            .lines()
            .filter(|line| *line != flashcards::ANKI_HEADER)
            .count();
        assert_eq!(
            report.imported as usize + report.skipped as usize,
            data_lines,
            "every line is either a card or a skip"
        );
        assert_eq!(report.imported, 1);
        assert_eq!(report.skipped, 3);
    }

    // ── goal periods ────────────────────────────────────────────────────

    #[test]
    fn an_unknown_goal_period_is_rejected_by_name() {
        for period in ["hourly", "DAILYISH", ""] {
            let parsed: Result<GoalPeriod, AppError> = period.parse();
            assert!(
                matches!(parsed, Err(AppError::InvalidArgument(_))),
                "period {period:?} must be rejected"
            );
        }
        assert_eq!("daily".parse::<GoalPeriod>().unwrap(), GoalPeriod::Daily);
        assert_eq!("Weekly".parse::<GoalPeriod>().unwrap(), GoalPeriod::Weekly);
        assert_eq!(
            "monthly".parse::<GoalPeriod>().unwrap(),
            GoalPeriod::Monthly
        );
    }
}

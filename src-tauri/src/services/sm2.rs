//! The SM-2 spaced-repetition scheduler (features 414, 761–764).
//!
//! This module is **pure**: no database connection, no nested clock source —
//! every call receives the card's stored state and the instant the grading
//! happened. That is what keeps the algorithm testable against nonsense
//! input and what allows [`crate::services::flashcards::review_card`] to
//! verify (`test:`-style) the exact numbers a learner will see next.
//!
//! The scale is the SM-2 quality scale 0–5 that
//! [`crate::database::models::ReviewCardParams::grade`] already carries:
//!
//! - **0–2 (below 3) means forgotten.** The repetitions counter resets to
//!   zero, the lapse counter increments, the interval resets to one day, and
//!   the ease drops.
//! - **3–5 means remembered.** Each success multiplies the previous interval
//!   by the updated ease; the first interval is the fixed one-day step.
//!
//! The ease update uses the SM-2 formula `EF' = EF + (0.1 - (5-q) × (0.08 +
//! (5-q) × 0.02))` and is floored at [`MIN_EASE`]. The floor is a *scheduling
//! rule*, not a schema constraint — the `migrate_v7` doc comment says exactly
//! that — so it lives here rather than in a `CHECK` on the `cards.ease`
//! column, where a retune of the algorithm would cost a migration.

use chrono::{DateTime, Duration, Utc};

use crate::database::models::Card;

/// SM-2's ease factor for a card that has never been graded.
pub const DEFAULT_EASE: f64 = 2.5;

/// The ease never drops below this, however many grades hit the card.
///
/// See [`migrate_v7`](crate::database::migrations): "ease is clamped to 1.3
/// by the service, not by a CHECK constraint".
pub const MIN_EASE: f64 = 1.3;

/// The smallest interval the scheduler schedules, in days.
///
/// Everything is expressed against this step: the interval after a first
/// success, the interval after a lapse, and the floor for the *previous*
/// interval when it is multiplied on later successes.
pub const MIN_INTERVAL_DAYS: f64 = 1.0;

/// Cap on the scheduled interval, in days (a century).
///
/// The cap is what keeps the function total: without it, a long run of grade-5
/// reviews grows the interval exponentially and the due date eventually walks
/// past what chrono or SQLite can represent. A century with no review is the
/// same thing for any learner.
pub const MAX_INTERVAL_DAYS: f64 = 36_500.0;

/// The timestamp shape every service-layer writer must use for `due_at` and
/// friends.
///
/// `due_at` is compared in SQL (`due_at <= ?1`) and sorted (`ORDER BY
/// due_at`). In SQLite a TEXT column compares *lexicographically*, so every
/// timestamp the app writes must match the shape the schema's other default
/// writers make: `datetime('now')` produces `YYYY-MM-DD HH:MM:SS` (UTC, no
/// timezone suffix, no sub-second digits), at second granularity. This is
/// the format [`migrate_v5`](crate::database::migrations) and
/// [`migrate_v6`](crate::database::migrations) rely on too.
pub const TIMESTAMP_FORMAT: &str = "%Y-%m-%d %H:%M:%S";

/// Format a UTC instant the way SQLite's `datetime('now')` produces one.
///
/// Every writer of `due_at`, `last_reviewed_at` and `looked_up_at` funnels
/// through here so a single place owns the string shape.
pub fn format_timestamp(instant: DateTime<Utc>) -> String {
    instant.format(TIMESTAMP_FORMAT).to_string()
}

/// The complete next state of a card after one grading event.
///
/// Everything [`crate::services::flashcards::review_card`] needs to write
/// back together — the scheduling state *and* the history row's
/// `ease_after` / `interval_after` come from this one value — so the card
/// row and the history row cannot disagree.
#[derive(Debug, Clone, PartialEq)]
pub struct Schedule {
    /// Ease factor after the grade, floored at [`MIN_EASE`].
    pub ease: f64,
    /// Interval until the card is next due, in days.
    pub interval_days: f64,
    /// Successful-review counter after the grade: 0 after a forgotten grade,
    /// strictly increasing with remembered grades.
    pub repetitions: i64,
    /// Times the reader forgot a card they had already learned.
    pub lapses: i64,
    /// The due instant, formatted for SQL string comparison. See
    /// [`TIMESTAMP_FORMAT`].
    pub due_at: String,
}

/// Seconds in a day, kept close to [`MIN_INTERVAL_DAYS`]-shaped math.
const SECONDS_PER_DAY: f64 = 86_400.0;

/// Computes the next state of a card after one grade.
///
/// **Total on purpose.** A nonsense ease, a grade outside 0–5 and a nonsense
/// previous interval all return a *sane* schedule rather than a panic or a
/// `NaN`:
///
/// - An out-of-scale grade is clamped to the nearest end of the scale (the
///   command boundary rejects it before this runs; the pure function has to
///   be safe in scripts and tests, where nothing clamps).
/// - A non-finite or negative ease restarts the card from
///   [`DEFAULT_EASE`] — treating it as a multiplier would make every later
///   interval a multiple of garbage.
/// - A previous interval below [`MIN_INTERVAL_DAYS`] (a zero, a negative, or
///   a `NaN` row edited out from under the app) is treated as the minimum
///   interval when multiplied.
/// - An interval past [`MAX_INTERVAL_DAYS`] is capped, so the due date can
///   always be represented.
/// - If the due date cannot be represented at all, the card is due *now*:
///   that errs toward more practice, never toward silently skipping a card.
pub fn schedule(current: &Card, grade: i64, now: DateTime<Utc>) -> Schedule {
    let grade = grade.clamp(0, 5);

    let base_ease = if current.ease.is_finite() && current.ease >= 0.0 {
        current.ease
    } else {
        DEFAULT_EASE
    };

    // The SM-2 ease update: grade 3 still costs a little ease (−0.14), grade 4
    // is neutral, grade 5 gains (+0.1); the forgotten grades drop far more.
    let missed_points = (5 - grade) as f64;
    let ease_delta = 0.1 - missed_points * (0.08 + missed_points * 0.02);
    let ease = (base_ease + ease_delta).max(MIN_EASE);

    // A card that was previously forgotten (repetitions reset to 0) or has
    // never been graded starts the interval ladder at the fixed first step.
    // Only a card that was successfully reviewed before multiplies its stored
    // interval by the ease.
    if grade < 3 {
        let interval_days = MIN_INTERVAL_DAYS;
        Schedule {
            ease,
            interval_days,
            repetitions: 0,
            lapses: current.lapses.max(0) + 1,
            due_at: format_timestamp(plus_days(now, interval_days)),
        }
    } else {
        let repetitions = current.repetitions.max(0).saturating_add(1);
        let interval_days = if current.repetitions <= 0 {
            MIN_INTERVAL_DAYS
        } else {
            let previous = if current.interval_days.is_finite()
                && current.interval_days >= MIN_INTERVAL_DAYS
            {
                current.interval_days
            } else {
                MIN_INTERVAL_DAYS
            };
            (previous * ease).clamp(MIN_INTERVAL_DAYS, MAX_INTERVAL_DAYS)
        };

        Schedule {
            ease,
            interval_days,
            repetitions,
            lapses: current.lapses.max(0),
            due_at: format_timestamp(plus_days(now, interval_days)),
        }
    }
}

/// `instant` plus `days`, bounded so the function stays total.
///
/// `days` arrives pre-clamped at [`MAX_INTERVAL_DAYS`], so the seconds stay
/// well inside what chrono's `Duration` represents. If the addition still
/// overflows (`now` itself beyond chrono's range), the card falls due now
/// instead of panicking — more practice is always the safe direction.
fn plus_days(instant: DateTime<Utc>, days: f64) -> DateTime<Utc> {
    let seconds = (days * SECONDS_PER_DAY) as i64;
    instant
        .checked_add_signed(Duration::seconds(seconds))
        .unwrap_or(instant)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::models::CardKind;
    use chrono::NaiveDateTime;

    /// A card holding exactly the four pieces of state the scheduler reads.
    fn card(ease: f64, interval_days: f64, repetitions: i64, lapses: i64) -> Card {
        Card {
            id: String::new(),
            deck_id: String::new(),
            saved_word_id: String::new(),
            front: String::new(),
            back: String::new(),
            kind: CardKind::Basic,
            audio_key: String::new(),
            image_ref: String::new(),
            tags: String::new(),
            ease,
            interval_days,
            repetitions,
            lapses,
            due_at: String::new(),
            last_reviewed_at: None,
            suspended: false,
            created_at: String::new(),
        }
    }

    /// Parses a schedule's `due_at` back into an instant, so tests compare
    /// *when* the card comes due rather than which string was produced.
    fn due_instant(due_at: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(due_at, TIMESTAMP_FORMAT).unwrap_or_else(|e| {
            panic!("due_at {due_at:?} does not parse as {TIMESTAMP_FORMAT:?}: {e}")
        })
    }

    fn time() -> DateTime<Utc> {
        Utc::now()
    }

    // ── the grade bands ────────────────────────────────────────────────

    #[test]
    fn a_forgotten_grade_resets_the_card_and_laps_it() {
        // Repetitions reset, the lapse counter moves, the interval goes back
        // to the one-day step, and the ease drops — the whole point of the
        // forgotten band.
        let sched = schedule(&card(2.5, 40.0, 5, 2), 2, time());
        assert_eq!(sched.repetitions, 0);
        assert_eq!(sched.lapses, 3);
        assert_eq!(sched.interval_days, MIN_INTERVAL_DAYS);
    }

    #[test]
    fn every_forgotten_grade_drops_the_ease_by_its_formula_amount() {
        // Derived from the formula, not from a run: q=0 −0.8, q=1 −0.54,
        // q=2 −0.32 from the base ease 2.5. None of these dips below the
        // floor from 2.5, so the raw values should land exactly.
        let expected = [1.7, 1.96, 2.18];
        for (grade, ease) in [(0, expected[0]), (1, expected[1]), (2, expected[2])] {
            let sched = schedule(&card(2.5, 5.0, 3, 0), grade, time());
            assert!(
                (sched.ease - ease).abs() < 1e-9,
                "grade {grade}: got {}",
                sched.ease
            );
        }
    }

    #[test]
    fn the_first_success_schedules_one_day_out() {
        let now = Utc::now();
        let sched = schedule(&card(DEFAULT_EASE, 0.0, 0, 0), 3, now);
        assert_eq!(sched.repetitions, 1);
        assert_eq!(sched.interval_days, 1.0);
        let due = due_instant(&sched.due_at);
        assert!((due - now.naive_utc()).num_seconds() > 86_000);
    }

    #[test]
    fn each_later_success_multiplies_the_previous_interval_by_the_ease() {
        // Grade 4 is neutral on the ease, so the numbers are hand-derivable:
        // the interval ladder is 1 → 2.5 → 6.25 → 15.625 days.
        let mut state = card(DEFAULT_EASE, 0.0, 0, 0);
        for expected in [1.0, 2.5, 6.25, 15.625] {
            let sched = schedule(&state, 4, time());
            assert!((sched.interval_days - expected).abs() < 1e-9);
            state.ease = sched.ease;
            state.interval_days = sched.interval_days;
            state.repetitions = sched.repetitions;
            state.lapses = sched.lapses;
        }
    }

    #[test]
    fn grade_bands_decide_success_and_failure() {
        // 0–2 reset the repetition counter; 3–5 advance it. One trip over the
        // band edge in each direction is enough to pin the rule.
        assert_eq!(schedule(&card(2.5, 1.0, 4, 1), 2, time()).repetitions, 0);
        assert_eq!(schedule(&card(2.5, 1.0, 4, 1), 3, time()).repetitions, 5);
    }

    #[test]
    fn grade_five_gains_ease_and_grade_three_loses_a_little() {
        // From the formula: 2.52 and 2.36 from the base ease.
        assert!((schedule(&card(2.5, 1.0, 1, 0), 5, time()).ease - 2.6).abs() < 1e-9);
        assert!((schedule(&card(2.5, 1.0, 1, 0), 3, time()).ease - 2.36).abs() < 1e-9);
    }

    // ── the ease floor ─────────────────────────────────────────────────

    #[test]
    fn a_long_run_of_bad_grades_never_sinks_the_ease_below_the_floor() {
        let mut state = card(1.31, 1.0, 3, 0);
        for _ in 0..10 {
            let sched = schedule(&state, 0, time());
            assert!(
                sched.ease >= MIN_EASE,
                "ease sank to {} after more bad grades",
                sched.ease
            );
            state.ease = sched.ease;
            state.repetitions = sched.repetitions;
            state.lapses = sched.lapses;
            state.interval_days = sched.interval_days;
        }
        assert_eq!(state.ease, MIN_EASE, "the floor holds exactly");
    }

    #[test]
    fn recoveries_after_the_floor_still_grow_finite_intervals() {
        // From ease stuck at the floor, successes must still produce finite,
        // strictly increasing intervals.
        let mut state = card(MIN_EASE, 1.0, 1, 1);
        let mut previous = 1.0;
        for _ in 1..=6 {
            let sched = schedule(&state, 3, time());
            assert!(sched.interval_days.is_finite());
            assert!(sched.interval_days > previous, "intervals must increase");
            previous = sched.interval_days;
            state.ease = sched.ease;
            state.interval_days = sched.interval_days;
            state.repetitions = sched.repetitions;
            state.lapses = sched.lapses;
        }
    }

    // ── totality on nonsense input ─────────────────────────────────────

    #[test]
    fn an_out_of_scale_grade_clamps_to_the_nearest_end() {
        // 9 behaves like 5 (the ease rises), −7 like 0 (the ease drops hard).
        let high = schedule(&card(2.5, 1.0, 1, 0), 9, time());
        let five = schedule(&card(2.5, 1.0, 1, 0), 5, time());
        assert_eq!(high, five);

        let low = schedule(&card(2.5, 1.0, 1, 0), -7, time());
        let zero = schedule(&card(2.5, 1.0, 1, 0), 0, time());
        assert_eq!(low, zero);
        assert!(
            low.ease.is_finite(),
            "a nonsense grade may not produce non-finite ease"
        );
    }

    #[test]
    fn a_zero_ease_still_produces_a_sane_schedule() {
        // Zero is finite but useless as a multiplier: the eased output is
        // floored at 1.3 and the interval stays finite and grows.
        let sched = schedule(&card(0.0, 1.0, 2, 0), 4, time());
        assert!(sched.ease >= MIN_EASE);
        assert!(sched.interval_days.is_finite() && sched.interval_days >= MIN_INTERVAL_DAYS);
    }

    #[test]
    fn a_non_finite_ease_restarts_from_the_default() {
        let sched = schedule(&card(f64::NAN, 1.0, 2, 0), 4, time());
        assert!((sched.ease - DEFAULT_EASE).abs() < 1e-9);
        assert!(sched.interval_days.is_finite());
    }

    #[test]
    fn a_negative_stored_interval_is_treated_as_the_minimum_ladder_step() {
        // A hand-edited or corrupt row must not schedule the card into the
        // past on its next success.
        let sched = schedule(&card(2.5, -3.0, 2, 0), 4, time());
        assert!(sched.interval_days.is_finite() && sched.interval_days >= MIN_INTERVAL_DAYS);
        let due = due_instant(&sched.due_at);
        assert!(
            due > time().naive_utc(),
            "a success may never be due in the past"
        );
    }

    #[test]
    fn due_at_matches_the_schema_timestamp_shape() {
        // The format is what makes `ORDER BY due_at` and `due_at <= ?` agree
        // with SQL-side defaults; pin the shape itself.
        let sched = schedule(&card(2.5, 0.0, 0, 0), 3, Utc::now());
        assert!(
            sched.due_at.len() == 19
                && sched
                    .due_at
                    .chars()
                    .nth(10)
                    .map(|c| c == ' ')
                    .unwrap_or(false),
            "due_at must be `YYYY-MM-DD HH:MM:SS`, got {:?}",
            sched.due_at
        );
        assert!(due_instant(&sched.due_at) > time().naive_utc());
    }

    #[test]
    fn a_capped_interval_never_overflows_the_due_date() {
        // 30 grade-5 reviews from the floor cannot push the due date out of
        // representable range: it caps at MAX_INTERVAL_DAYS.
        let mut state = card(MIN_EASE, 1.0, 1, 0);
        let mut last_due = String::new();
        for _ in 0..30 {
            let sched = schedule(&state, 5, time());
            state.ease = sched.ease;
            state.interval_days = sched.interval_days;
            state.repetitions = sched.repetitions;
            state.lapses = sched.lapses;
            last_due = sched.due_at;
        }
        assert_eq!(state.interval_days, MAX_INTERVAL_DAYS);
        assert!(
            due_instant(&last_due) > time().naive_utc(),
            "the due date stays in the future"
        );
    }
}

//! Spelling correction that can only suggest words the reader owns.
//!
//! # Why the vocabulary is an argument
//!
//! The obvious implementation edits the query — transpose two letters, drop a
//! duplicate — and offers the result. That is how a reader gets offered
//! `seperate → seperete`, a string that is not in any dictionary and never will
//! be. This module inverts it: it measures every lemma in the **installed packs**
//! against the query and returns only real entries. Suggesting nothing is a
//! correct answer to a word no pack contains; suggesting a word that is not in
//! the dictionary is not.
//!
//! The caller passes a `BTreeSet`, so the input order is already sorted and the
//! result is reproducible: same query, same packs, same five words.
//!
//! # The metric
//!
//! Plain Levenshtein scores `seperate → separate` at two — a deletion plus an
//! insertion — the same it would score a genuinely different word of the same
//! shape. The metric here is **optimal string alignment**: Levenshtein plus a
//! unit cost for transposing two adjacent characters. A one-key slip to the
//! wrong letter order then scores one, and a word that merely shares a prefix
//! does not outrank it.
//!
//! # The filters
//!
//! - A candidate more than [`MAX_DISTANCE`] characters longer or shorter than
//!   the query cannot be within [`MAX_DISTANCE`] edits, so it is skipped before
//!   the edit table is built.
//! - A candidate that is zero edits away *is* the query, and the query is not a
//!   correction of itself.
//! - A one-character query matches half the dictionary; it is not a typo, it is
//!   a keypress.
//!
//! Ranking is edit distance ascending, then distance from the query length
//! ascending, then alphabetical. The last two exist so a tie does not depend on
//! the iteration order of the set.

use std::collections::BTreeSet;

/// The most corrections the popover will show.
pub const MAX_SUGGESTIONS: usize = 5;

/// The furthest edit distance still counted as a correction.
///
/// Two covers the slips a thumb makes on a soft keyboard — one letter struck for
/// another, or an adjacent pair struck in the wrong order — without reaching a
/// word that merely shares a prefix with the query.
const MAX_DISTANCE: usize = 2;

/// A one-character query matches half the dictionary; it is not a typo, it is
/// a keypress.
const MIN_QUERY_LEN: usize = 2;

/// Ranks lemmas from `vocabulary` as corrections for `query`, best first.
///
/// Returns at most [`MAX_SUGGESTIONS`] entries, all of which are keys of
/// `vocabulary` and none of which equals `query` (case-insensitively).
pub fn suggest(query: &str, vocabulary: &BTreeSet<String>) -> Vec<String> {
    let query = query.trim().to_lowercase();
    let query_chars: Vec<char> = query.chars().collect();
    let query_len = query_chars.len();
    if query_len < MIN_QUERY_LEN || vocabulary.is_empty() {
        return Vec::new();
    }

    let mut scored: Vec<(usize, usize, &str)> = Vec::new();
    let mut table = EditTable::new(query_len + MAX_DISTANCE + 1);
    let mut word_chars: Vec<char> = Vec::new();

    for word in vocabulary {
        word_chars.clear();
        word_chars.extend(word.chars());
        let delta = word_chars.len().abs_diff(query_len);
        if delta > MAX_DISTANCE {
            continue;
        }
        if let Some(distance) = table.distance(&query_chars, &word_chars, MAX_DISTANCE) {
            // Zero edits means the candidate *is* the query; a word is not its
            // own correction, so it never reaches the popover.
            if distance > 0 {
                scored.push((distance, delta, word.as_str()));
            }
        }
    }

    scored.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.cmp(b.2))
    });
    scored.truncate(MAX_SUGGESTIONS);

    scored
        .into_iter()
        .map(|(_, _, word)| word.to_string())
        .collect()
}

/// Reusable rows for [`EditTable::distance`].
///
/// A vocabulary is a hundred thousand lemmas and a correction pass visits every
/// one of them; allocating three rows per candidate would be a hundred thousand
/// allocations for a result the popover shows five of. The rows are allocated
/// once at the width of the longest candidate and refilled in place.
struct EditTable {
    /// Row `i - 2`, read only for the transposition case.
    before: Vec<usize>,
    /// Row `i - 1`, the row the current row is built from.
    previous: Vec<usize>,
    /// Row `i`, being written.
    current: Vec<usize>,
}

impl EditTable {
    /// Builds rows wide enough for `width` columns (the query plus
    /// [`MAX_DISTANCE`] slack), with row zero pre-filled.
    fn new(width: usize) -> Self {
        let previous: Vec<usize> = (0..width).collect();
        Self {
            before: vec![0; width],
            previous,
            current: vec![0; width],
        }
    }

    /// Optimal string alignment distance between `a` and `b`, or `None` when it
    /// is greater than `max`.
    ///
    /// Re-seats row zero in place, so one table serves every candidate.
    fn distance(&mut self, a: &[char], b: &[char], max: usize) -> Option<usize> {
        let (rows, columns) = (a.len(), b.len());
        // The cheap filter, repeated here so the function is total on its own:
        // more than `max` characters of length difference is more than `max`
        // edits, however they are spent.
        if rows.abs_diff(columns) > max {
            return None;
        }

        for (column, cell) in self.previous.iter_mut().take(columns + 1).enumerate() {
            *cell = column;
        }

        for row in 1..=rows {
            self.current[0] = row;
            let mut row_minimum = row;
            for column in 1..=columns {
                let substitute = usize::from(!same_letter(a[row - 1], b[column - 1]));
                let mut best = (self.previous[column] + 1)
                    .min(self.current[column - 1] + 1)
                    .min(self.previous[column - 1] + substitute);
                // A transposition costs one, not the two a deletion plus an
                // insertion would charge. This single term is what makes
                // `seperate` reach `separate`.
                if row > 1
                    && column > 1
                    && same_letter(a[row - 1], b[column - 2])
                    && same_letter(a[row - 2], b[column - 1])
                {
                    best = best.min(self.before[column - 2] + 1);
                }
                self.current[column] = best;
                row_minimum = row_minimum.min(best);
            }

            // Every alignment that ends at the bottom-right corner passes
            // through this row, and the row minimum only grows from here, so if
            // it already exceeds `max` the final distance must too. Bailing here
            // is what keeps an all-different candidate from costing a full
            // table.
            if row_minimum > max {
                return None;
            }

            self.before[..=columns].copy_from_slice(&self.previous[..=columns]);
            self.previous[..=columns].copy_from_slice(&self.current[..=columns]);
        }

        let distance = self.previous[columns];
        (distance <= max).then_some(distance)
    }
}

/// Case-insensitive letter comparison, so a vocabulary that kept its original
/// capitalisation is still measured against the folded query.
fn same_letter(a: char, b: char) -> bool {
    a.eq_ignore_ascii_case(&b)
}

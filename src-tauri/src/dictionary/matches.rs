//! Pattern matching for the reading games and study tools (features 442–445).
//!
//! Everything here is pure and stateless: it takes a pattern the reader typed
//! and a vocabulary of lemmas, and answers a question about them. No database,
//! no regex.
//!
//! # Why not a regex
//!
//! The obvious way to answer `c?t` is to build `^c.t$` and hand it to the regex
//! crate. A reader pasting a crossword clue with a stray `(`, `[` or `\` in it —
//! or the fragment `c*t(`, which is a plausible thing to paste — would then get
//! a panic out of `regex` rather than an answer. The matcher below is an
//! iterative backtracking scan over `char`s: `*` is a run of any characters,
//! `?` is exactly one, every other character matches itself, and an unbalanced
//! bracket is just a character that is not in the target. That also makes `?`
//! count Unicode scalar values rather than bytes, so `c?t` does not match a
//! target whose middle character is a multi-byte emoji.

use std::collections::BTreeSet;

/// A suffix shorter than this is not a rhyme, it is a shared last letter.
pub const MIN_RHYME_SUFFIX: usize = 2;

/// Matches `target` against `pattern`, where `*` is any run and `?` is one
/// character. Case-insensitive. Feature 442.
pub fn wildcard_match(pattern: &str, target: &str) -> bool {
    let pattern: Vec<char> = pattern.to_lowercase().chars().collect();
    let target: Vec<char> = target.to_lowercase().chars().collect();

    let mut pat = 0usize;
    let mut text = 0usize;
    // The last `*` seen, and the target position it was allowed to end at. When
    // the rest of the pattern fails, the scan backs up here and lets the star
    // swallow one more character — iterative, so a pathological pattern costs
    // time rather than stack.
    let mut star: Option<usize> = None;
    let mut star_text = 0usize;

    while text < target.len() {
        if pat < pattern.len() && (pattern[pat] == '?' || pattern[pat] == target[text]) {
            pat += 1;
            text += 1;
        } else if pat < pattern.len() && pattern[pat] == '*' {
            star = Some(pat);
            star_text = text;
            pat += 1;
        } else if let Some(star_pat) = star {
            pat = star_pat + 1;
            star_text += 1;
            text = star_text;
        } else {
            return false;
        }
    }

    while pat < pattern.len() && pattern[pat] == '*' {
        pat += 1;
    }
    pat == pattern.len()
}

/// Matches `target` against `pattern` with the solution-length rule of a
/// crossword grid: same wildcards as [`wildcard_match`], but the target must be
/// exactly as long as the pattern. Feature 444.
///
/// `c*t` matches `cat` and refuses `coat`: the box has three squares, and a
/// four-letter answer does not fit however well it reads.
pub fn crossword_match(pattern: &str, target: &str) -> bool {
    pattern.chars().count() == target.chars().count() && wildcard_match(pattern, target)
}

/// Every word in `vocabulary` that is an anagram of `letters`, alphabetical.
/// Feature 443.
///
/// Equality is multiset equality over letters: `listen` and `silent` are the
/// same bag of characters. Punctuation and spaces are ignored on both sides, and
/// the input word itself is not offered back — a reader searching for anagrams
/// of `listen` already knows about `listen`.
pub fn anagrams(letters: &str, vocabulary: &BTreeSet<String>) -> Vec<String> {
    let key = multiset_key(letters);
    if key.len() < 2 {
        return Vec::new();
    }
    let input = letters.trim().to_lowercase();

    vocabulary
        .iter()
        .filter(|word| word.to_lowercase() != input && multiset_key(word) == key)
        .cloned()
        .collect()
}

/// Every word in `vocabulary` that rhymes with `target`, best first. Feature 445.
///
/// "Rhymes" is the longest shared suffix, computed from the end of the word.
/// Ranked by that shared length descending — `station` and `ration` share five
/// characters with `nation` and outrank `action`'s four — then alphabetically,
/// so equal rhymes come back in a stable order. `target` itself is excluded, and
/// a shared single final letter does not count: [`MIN_RHYME_SUFFIX`].
pub fn rhymes(target: &str, vocabulary: &BTreeSet<String>) -> Vec<String> {
    let target: Vec<char> = target
        .trim()
        .to_lowercase()
        .chars()
        .filter(|c| c.is_alphabetic())
        .collect();
    if target.len() < MIN_RHYME_SUFFIX {
        return Vec::new();
    }
    let target_text: String = target.iter().collect();

    let mut scored: Vec<(usize, &str)> = Vec::new();
    for word in vocabulary {
        if word.to_lowercase() == target_text {
            continue;
        }
        let candidate: Vec<char> = word
            .to_lowercase()
            .chars()
            .filter(|c| c.is_alphabetic())
            .collect();
        let shared = shared_suffix_len(&candidate, &target);
        if shared >= MIN_RHYME_SUFFIX {
            scored.push((shared, word.as_str()));
        }
    }

    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(b.1)));
    scored
        .into_iter()
        .map(|(_, word)| word.to_string())
        .collect()
}

/// The number of characters two slices share at their ends.
fn shared_suffix_len(candidate: &[char], target: &[char]) -> usize {
    let mut shared = 0usize;
    while shared < candidate.len()
        && shared < target.len()
        && candidate[candidate.len() - 1 - shared] == target[target.len() - 1 - shared]
    {
        shared += 1;
    }
    shared
}

/// The letters of `text`, lowercased, sorted — an order-independent identity for
/// a multiset of letters.
fn multiset_key(text: &str) -> Vec<char> {
    let mut letters: Vec<char> = text
        .to_lowercase()
        .chars()
        .filter(|c| c.is_alphabetic())
        .collect();
    letters.sort_unstable();
    letters
}

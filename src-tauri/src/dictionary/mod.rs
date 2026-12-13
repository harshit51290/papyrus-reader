//! Offline dictionary lookup — the brain behind the word popover (features
//! 361–382, 391–399, 408, 438, 442–445).
//!
//! # What a reader gets
//!
//! They double-click a word in a PDF and the popover answers three questions
//! without a network round trip: what it means (numbered senses, examples,
//! lexical relations), how it is said (IPA), and what it is related to
//! (synonyms, hypernyms, hyponyms). If they selected the wrong form — `went`
//! for `go`, `Dogs'` for `dog` — they still get the entry, because the lookup
//! never searches for the literal string alone. If they fat-fingered it, the
//! popover offers corrections that are **real words from the installed packs**
//! rather than plausible-looking edits.
//!
//! # The pipeline
//!
//! [`engine::lookup`] runs the stages in this order. Every stage except the
//! last is pure; only `engine` touches the database.
//!
//! ```text
//! 1. normalize   raw selection -> two lookup keys (lowered, diacritic-folded)
//! 2. lemma       the keys       -> an ordered candidate list (input first)
//! 3. engine A    the key        -> dictionary_entries rows, total order
//! 4. engine B    each entry     -> dictionary_senses rows, sense_index order
//! 5. engine C    the candidates -> first candidate that has an entry
//! 6. fuzzy       a miss         -> at most 5 real lemmas from the packs
//! ```
//!
//! Two properties are load-bearing.
//!
//! - **An exact hit is never displaced.** Stage A searches the word the reader
//!   clicked before stage C searches anything derived from it, and the input is
//!   always the first lemma candidate. A pack that spells `look` gets its own
//!   entry, not `loo` or `looke`.
//! - **A miss is a result, not an error.** "No entry for `seperate`" plus the
//!   suggestions is what the popover renders. Returning [`crate::errors::AppError`] for it
//!   would make the UI show a failure where the honest answer is "nothing
//!   here".
//!
//! # The module map
//!
//! ```text
//! normalize.rs  text  two lookup keys. Pure.
//! lemma.rs      key   candidate lemmas. Pure.
//! fuzzy.rs      key   corrections drawn from the installed vocabulary. Pure.
//! matches.rs    key   wildcard / crossword / anagram / rhyme matching. Pure.
//! providers.rs  pack  RawEntry rows, then one transactional install.
//! engine.rs     key   the only module that runs SQL.
//! ```

pub mod engine;
pub mod fuzzy;
pub mod lemma;
pub mod matches;
pub mod normalize;
pub mod providers;

#[cfg(test)]
mod tests;

pub use engine::lookup;
pub use normalize::{normalise, Normalised};

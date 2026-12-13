//! Local document intelligence — everything a document can be asked about
//! without a language model (features 667–671, 687–689, 691, 704–705, 707,
//! 715, 721, 723, 744, 749, 750).
//!
//! # The one idea
//!
//! Every function here is **extractive and deterministic**: the answers are
//! made of the document's own words, chosen by a rule that can be stated and
//! checked. A model can paraphrase; this cannot, and that is the point — a
//! summary line the reader can click back to the page it came from, a key term
//! with the pages it appears on, a reading level with the counts it came
//! from. It runs offline, in milliseconds, on a machine with no GPU, and it is
//! verifiable, which a model call is not.
//!
//! # One text store, not two
//!
//! The page text comes from the FTS5 index that [`crate::services::search`]
//! already maintains — `search_index(document_id, page_number, content)`. There
//! is no second copy of a document's text anywhere in this module, and **no
//! table is added** for any of these analyses: every answer is computed on
//! demand from what the index already holds, or from the document's own
//! metadata.
//!
//! # `ORDER BY` is not optional
//!
//! [`page_texts`] reads the index with an explicit `ORDER BY page_number`. An
//! unordered `SELECT` against a virtual table hands rows over in whatever
//! order the storage engine likes, and every consumer here — the summary
//! order, the chapter list, the duplicate pairs — assumes document order. It
//! is a known trap in this repo (see the quirks list in `README.md`).
//!
//! # The analyses that can fail are a union, not a bag of optionals
//!
//! [`Insight`] distinguishes "the analysis ran" from "the document has no
//! indexed text". A `Option` could not: `None` means both at once, and the
//! reader is shown an empty panel with no way to tell a document with nothing
//! in it from a document that was never indexed.
//!
//! # The heuristic is a heuristic
//!
//! Syllable counting ([`count_syllables`]) is an English approximation, and it
//! is wrong often enough — "queue" and "quiet" defeat it. That is acceptable;
//! what is not acceptable is a *different* approximation on each run, because
//! then two documents' reading levels are not comparable. The heuristic is
//! written down here, once, and used everywhere.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::database::Database;
use crate::errors::{AppError, AppResult};

// ── Wire types ─────────────────────────────────────────────────────────

/// How long a summary should be.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SummaryLength {
    /// Three lines: the document in miniature.
    Brief,
    /// The default. Enough to read in place of the book.
    #[default]
    Detailed,
    /// The longest summary — an outline of the whole document.
    Outline,
}

impl SummaryLength {
    /// How many lines a summary of this length carries.
    ///
    /// Fixed rather than proportional to the document: a reader who asks for a
    /// brief summary of a six-hundred-page book asked for a brief summary, and
    /// quietly handing them forty lines would be answering a different
    /// question. The number of sentences in the document is the other cap.
    pub fn line_count(self) -> usize {
        match self {
            Self::Brief => 3,
            Self::Detailed => 8,
            Self::Outline => 20,
        }
    }

    /// Reads a length from its wire keyword.
    ///
    /// Returns `None` for an unknown keyword rather than a default: a length
    /// the caller did not ask for is a bug at the boundary, and defaulting it
    /// would answer a question nobody asked.
    pub fn from_keyword(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "brief" => Some(Self::Brief),
            "detailed" => Some(Self::Detailed),
            "outline" => Some(Self::Outline),
            _ => None,
        }
    }
}

/// One line of a summary: a sentence of the document, and where it came from.
///
/// A summary is a list of these rather than a string, because the reader has
/// to be able to click a line and land on the page it came from. A string
/// summary cannot be clicked back to anything.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SummaryLine {
    /// 1-based page the sentence is on.
    pub page_number: i32,
    /// The sentence, verbatim from the document.
    pub text: String,
    /// How representative the sentence is. Higher is better.
    pub score: f64,
}

/// A word the document keeps coming back to.
///
/// The score and the page list travel with the term: a term with no pages is
/// not a key term, it is a word.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct KeyTerm {
    /// The term, lower-cased.
    pub term: String,
    /// TF-IDF across the document's own pages. Higher is more characteristic.
    pub score: f64,
    /// The pages the term appears on, ascending.
    pub pages: Vec<i32>,
}

/// A Flesch–Kincaid reading level, with the counts it was computed from.
///
/// The counts are the point: "Grade 11.4" on its own is a number the reader
/// cannot argue with. Beside it, the sentence count, the word count and the
/// syllable count show what produced it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReadingLevel {
    /// Flesch–Kincaid grade level. Negative means the text is easier than
    /// grade one, which is a real answer and not a bug.
    pub grade: f64,
    pub sentences: usize,
    pub words: usize,
    pub syllables: usize,
    /// The words that made it difficult, most difficult first.
    pub difficult_words: Vec<String>,
}

/// A heading the document appears to have.
///
/// A **proposal**, not a fact. Automatic chapter detection is wrong often
/// enough that presenting it as fact would be a lie, so every proposal
/// carries the confidence that produced it and the reader accepts or rejects
/// it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChapterProposal {
    pub title: String,
    /// 1-based page the heading is on.
    pub page_number: i32,
    /// How sure the detector is. Higher is more sure.
    pub confidence: f64,
}

/// A paragraph that appears more than once in the document.
///
/// A *pair*: the paragraph and its twin, with the page each is on.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DuplicateParagraph {
    /// Where the paragraph first appears.
    pub first_page: i32,
    /// Where it appears again.
    pub duplicate_page: i32,
    /// The beginning of the repeated text.
    pub preview: String,
}

/// A rough Common European Framework of Reference band.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CefrBand {
    A1,
    A2,
    B1,
    B2,
    C1,
    C2,
}

/// A word a language learner would struggle with.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DifficultWord {
    pub word: String,
    /// The first page the word appears on.
    pub page_number: i32,
    pub syllables: usize,
    /// A rough band, derived from the same counts as the difficulty score.
    pub cefr: CefrBand,
}

/// A term, and the sentence that best explains it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GlossaryEntry {
    pub term: String,
    /// The sentence the term was defined by.
    pub definition: String,
    /// The page that sentence is on.
    pub page_number: i32,
}

/// The same concept written two ways.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TermDrift {
    /// The first spelling, alphabetically.
    pub first: String,
    /// The second spelling.
    pub second: String,
    /// The pages the first spelling appears on.
    pub first_pages: Vec<i32>,
    /// The pages the second spelling appears on.
    pub second_pages: Vec<i32>,
    pub first_count: usize,
    pub second_count: usize,
}

/// One multiple-choice question.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuizQuestion {
    /// The sentence, with the answer blanked out.
    pub stem: String,
    /// The term that was blanked out.
    pub answer: String,
    /// The wrong answers. **Never** contains the answer.
    pub distractors: Vec<String>,
    /// Every option, in a fixed order.
    pub options: Vec<String>,
    /// The page the stem comes from.
    pub page_number: i32,
}

/// The outcome of an analysis over a document.
///
/// The two arms are genuinely different facts: "the analysis ran and found
/// nothing" and "there was nothing to analyse" both show an empty panel, and
/// a reader who cannot tell them apart cannot tell whether the feature is
/// broken.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum Insight<T> {
    /// The document had text and the analysis ran.
    Analysed { value: T },
    /// The document has no indexed text, so there was nothing to analyse.
    NoText,
}

impl<T> Insight<T> {
    /// The analysed value, or `None` when there was no text to analyse.
    pub fn value(&self) -> Option<&T> {
        match self {
            Self::Analysed { value } => Some(value),
            Self::NoText => None,
        }
    }
}

// ── Constants ──────────────────────────────────────────────────────────

/// Lines in the longest summary.
const SUMMARY_LINES_OUTLINE: usize = 20;

/// How many key terms the glossary draws on before it starts dropping them.
const GLOSSARY_TERM_POOL: usize = 40;

/// How many key terms the quiz draws on before it starts dropping them.
const QUIZ_TERM_POOL: usize = 40;

/// How many options a quiz question offers, including the answer.
const QUIZ_OPTION_COUNT: usize = 4;

/// The most tags a document is given.
const MAX_TAGS: usize = 8;

/// The most tags drawn from the key terms.
const MAX_TERM_TAGS: usize = 6;

/// The most difficult words reported against a reading level.
const READING_LEVEL_DIFFICULT_WORDS: usize = 20;

/// The most terminology-drift pairs reported.
const MAX_DRIFT_PAIRS: usize = 100;

/// Words shorter than this are not paragraphs, and a repeated fragment is not
/// a duplicated paragraph.
const MIN_PARAGRAPH_WORDS: usize = 6;

/// A drift pair must appear at least this many times in total. A pair seen
/// once is noise, not drift.
const MIN_DRIFT_OCCURRENCES: usize = 2;

/// The longest a heading may be, in characters.
const MAX_HEADING_CHARS: usize = 120;

/// The most words a heading may have.
const MAX_HEADING_WORDS: usize = 12;

/// The difficulty score at which a word stops being ordinary.
const DIFFICULTY_THRESHOLD: f64 = 4.0;

/// The fraction of the best sentence's score a highlight must reach.
const HIGHLIGHT_THRESHOLD_FRACTION: f64 = 0.4;

/// A sentence shorter than this is a fragment, not a summary line.
const MIN_SUMMARY_WORDS: usize = 4;

/// Words that may sit inside a title without making it lower case.
const SMALL_WORDS: &[&str] = &[
    "a", "an", "and", "as", "at", "but", "by", "for", "from", "in", "into", "nor", "of", "on",
    "or", "over", "the", "to", "up", "via", "with",
];

/// A small English stopword list.
///
/// Small on purpose. A long stopword list would remove words that carry
/// meaning in a technical document, and a technical document is exactly what
/// this module is asked about.
const STOPWORDS: &[&str] = &[
    "a",
    "about",
    "above",
    "after",
    "again",
    "against",
    "all",
    "am",
    "an",
    "and",
    "any",
    "are",
    "as",
    "at",
    "be",
    "because",
    "been",
    "before",
    "being",
    "below",
    "between",
    "both",
    "but",
    "by",
    "can",
    "cannot",
    "could",
    "did",
    "do",
    "does",
    "doing",
    "done",
    "down",
    "during",
    "each",
    "few",
    "for",
    "from",
    "further",
    "had",
    "has",
    "have",
    "having",
    "he",
    "her",
    "here",
    "hers",
    "herself",
    "him",
    "himself",
    "his",
    "how",
    "i",
    "if",
    "in",
    "into",
    "is",
    "it",
    "its",
    "itself",
    "just",
    "me",
    "more",
    "most",
    "my",
    "myself",
    "no",
    "nor",
    "not",
    "of",
    "off",
    "on",
    "once",
    "only",
    "or",
    "other",
    "our",
    "ours",
    "ourselves",
    "out",
    "over",
    "own",
    "same",
    "she",
    "should",
    "so",
    "some",
    "such",
    "than",
    "that",
    "the",
    "their",
    "theirs",
    "them",
    "themselves",
    "then",
    "there",
    "these",
    "they",
    "this",
    "those",
    "through",
    "to",
    "too",
    "under",
    "until",
    "up",
    "very",
    "was",
    "we",
    "were",
    "what",
    "when",
    "where",
    "which",
    "while",
    "who",
    "whom",
    "why",
    "will",
    "with",
    "would",
    "you",
    "your",
    "yours",
    "yourself",
    "yourselves",
];

/// British and American spellings of the same word.
///
/// A short, practical list rather than an exhaustive one: it covers the pairs
/// that actually show up in mixed-edition documents, and every entry is one a
/// reader would recognise as the same word.
const SPELLING_PAIRS: &[(&str, &str)] = &[
    ("colour", "color"),
    ("colours", "colors"),
    ("behaviour", "behavior"),
    ("behaviours", "behaviors"),
    ("centre", "center"),
    ("centres", "centers"),
    ("organisation", "organization"),
    ("organisations", "organizations"),
    ("organise", "organize"),
    ("organised", "organized"),
    ("organising", "organizing"),
    ("analyse", "analyze"),
    ("analysed", "analyzed"),
    ("analysing", "analyzing"),
    ("recognise", "recognize"),
    ("recognised", "recognized"),
    ("realise", "realize"),
    ("realised", "realized"),
    ("defence", "defense"),
    ("licence", "license"),
    ("practise", "practice"),
    ("travelling", "traveling"),
    ("traveller", "traveler"),
    ("grey", "gray"),
    ("aluminium", "aluminum"),
    ("favour", "favor"),
    ("favourable", "favorable"),
    ("honour", "honor"),
    ("honourable", "honorable"),
    ("labour", "labor"),
    ("neighbour", "neighbor"),
    ("neighbourhood", "neighborhood"),
    ("programme", "program"),
    ("catalogue", "catalog"),
    ("dialogue", "dialog"),
    ("jewellery", "jewelry"),
    ("metre", "meter"),
    ("litre", "liter"),
    ("theatre", "theater"),
    ("fulfil", "fulfill"),
    ("instal", "install"),
    ("skilful", "skillful"),
    ("wilful", "willful"),
    ("sceptical", "skeptical"),
    ("judgement", "judgment"),
    ("acknowledgement", "acknowledgment"),
    ("ageing", "aging"),
    ("cheque", "check"),
    ("cosy", "cozy"),
    ("enquiry", "inquiry"),
    ("tyre", "tire"),
    ("sulphur", "sulfur"),
    ("apologise", "apologize"),
    ("capitalise", "capitalize"),
    ("emphasise", "emphasize"),
    ("specialise", "specialize"),
    ("minimise", "minimize"),
    ("maximise", "maximize"),
    ("characterise", "characterize"),
    ("criticise", "criticize"),
    ("authorise", "authorize"),
    ("civilisation", "civilization"),
];

/// Roman numerals up to thirty, so "MIX" is not read as one.
const ROMAN_NUMERALS: &[&str] = &[
    "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV", "XV",
    "XVI", "XVII", "XVIII", "XIX", "XX", "XXI", "XXII", "XXIII", "XXIV", "XXV", "XXVI", "XXVII",
    "XXVIII", "XXIX", "XXX",
];

/// Number words a heading may use in place of a digit.
const NUMBER_WORDS: &[&str] = &[
    "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven",
    "twelve", "first", "second", "third", "fourth", "fifth", "last",
];

// ── Reading the document ───────────────────────────────────────────────

/// One page of indexed text.
#[derive(Debug, Clone)]
pub(crate) struct PageText {
    pub(crate) page_number: i32,
    pub(crate) text: String,
}

/// The indexed text of a document, in page order.
///
/// The `ORDER BY` is load-bearing: an unordered read of a virtual table
/// returns rows in storage order, and every consumer below assumes document
/// order.
pub(crate) fn page_texts(db: &Database, document_id: &str) -> AppResult<Vec<PageText>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT page_number, content
         FROM search_index
         WHERE document_id = ?1
         ORDER BY page_number ASC",
    )?;
    let rows = stmt.query_map(params![document_id], |row| {
        let page: i64 = row.get(0)?;
        Ok(PageText {
            page_number: i32::try_from(page).unwrap_or(i32::MAX),
            text: row.get(1)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// A document's title and author, or empty strings when the row is gone.
///
/// An orphaned index entry (a document deleted without re-indexing) must not
/// fail an analysis, so a missing row is a blank label rather than an error.
fn document_label(db: &Database, document_id: &str) -> AppResult<(String, String)> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let label = conn
        .query_row(
            "SELECT title, author FROM documents WHERE id = ?1",
            params![document_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()?;
    Ok(label.unwrap_or_default())
}

// ── Words ──────────────────────────────────────────────────────────────

/// The word pattern: letters and numbers, with *internal* hyphens and
/// apostrophes kept together.
///
/// The same definition of a word the frontend uses, so the word count the
/// reader is shown and the word count the reading level is computed from
/// agree.
fn word_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*")
            .expect("the word pattern is a valid regular expression")
    })
}

/// The lower-cased words of a text, in order.
fn tokens(text: &str) -> Vec<String> {
    word_pattern()
        .find_iter(text)
        .map(|m| m.as_str().to_lowercase())
        .collect()
}

/// The stopword set.
fn stopwords() -> &'static HashSet<&'static str> {
    static WORDS: OnceLock<HashSet<&'static str>> = OnceLock::new();
    WORDS.get_or_init(|| STOPWORDS.iter().copied().collect())
}

/// Whether a token is worth counting: a real word, not a stopword.
fn is_content_word(token: &str) -> bool {
    token.chars().count() >= 2
        && token.chars().any(char::is_alphabetic)
        && !stopwords().contains(token)
}

/// A text normalised for comparison: lower case, punctuation out, one space
/// between words.
fn normalise_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut pending_space = false;
    for ch in text.chars() {
        if ch.is_alphanumeric() {
            if pending_space {
                out.push(' ');
                pending_space = false;
            }
            out.extend(ch.to_lowercase());
        } else {
            pending_space = !out.is_empty();
        }
    }
    out
}

// ── Term statistics ────────────────────────────────────────────────────

/// Term statistics for one document, computed across its own pages.
#[derive(Debug, Default)]
pub(crate) struct TermIndex {
    /// TF-IDF score per term.
    pub(crate) scores: HashMap<String, f64>,
    /// Total occurrences of each term.
    pub(crate) counts: HashMap<String, usize>,
    /// How many pages each term appears on.
    pub(crate) doc_freq: HashMap<String, usize>,
    /// The pages each term appears on, ascending.
    pub(crate) pages: HashMap<String, Vec<i32>>,
    /// How many pages the document has.
    pub(crate) page_count: usize,
}

impl TermIndex {
    /// The terms, most characteristic first.
    ///
    /// Ties are broken alphabetically so the order never depends on the hash
    /// map's iteration order — a summary that changes between two runs of the
    /// same document is a summary the reader cannot trust.
    fn ranked_terms(&self, limit: usize) -> Vec<String> {
        let mut ranked: Vec<(&String, &f64)> =
            self.scores.iter().filter(|(_, s)| **s > 0.0).collect();
        ranked.sort_by(|a, b| b.1.total_cmp(a.1).then_with(|| a.0.cmp(b.0)));
        ranked
            .into_iter()
            .take(limit)
            .map(|(term, _)| term.clone())
            .collect()
    }
}

/// Builds the term index for a document's pages.
pub(crate) fn build_term_index(pages: &[PageText]) -> TermIndex {
    let mut index = TermIndex {
        page_count: pages.len(),
        ..Default::default()
    };
    for page in pages {
        let mut seen: HashSet<String> = HashSet::new();
        for token in tokens(&page.text) {
            if !is_content_word(&token) {
                continue;
            }
            *index.counts.entry(token.clone()).or_insert(0) += 1;
            if seen.insert(token.clone()) {
                *index.doc_freq.entry(token.clone()).or_insert(0) += 1;
                index.pages.entry(token).or_default().push(page.page_number);
            }
        }
    }
    for (term, count) in &index.counts {
        let doc_freq = index.doc_freq.get(term).copied().unwrap_or(0);
        index
            .scores
            .insert(term.clone(), tf_idf(*count, doc_freq, index.page_count));
    }
    index
}

/// The TF-IDF of one term across a document's pages.
///
/// The inverse document frequency is `ln(pages / pages_containing)`, so a
/// word on **every** page scores zero: it is a property of the document's
/// shape, not of any one page, and it is not a key term of any of them.
///
/// A one-page document has no page distribution to compare against, so its
/// terms fall back to plain frequency. That is a documented degenerate case
/// rather than an accident: without it, every one-page document would have
/// no key terms at all.
fn tf_idf(count: usize, doc_freq: usize, page_count: usize) -> f64 {
    if page_count <= 1 {
        return count as f64;
    }
    let idf = (page_count as f64 / doc_freq.max(1) as f64).ln();
    count as f64 * idf
}

// ── Sentences ──────────────────────────────────────────────────────────

/// One sentence of the document, with where it came from and what it is worth.
#[derive(Debug, Clone)]
struct ScoredSentence {
    page_number: i32,
    /// Position in the document, 0-based, in reading order.
    order: usize,
    text: String,
    score: f64,
    word_count: usize,
    /// The distinct words of the sentence, for near-duplicate detection.
    token_set: HashSet<String>,
    /// The normalised text, for exact-duplicate detection.
    key: String,
}

/// Splits a document's pages into scored sentences, in reading order.
fn scored_sentences(pages: &[PageText], index: &TermIndex) -> Vec<ScoredSentence> {
    let mut out: Vec<ScoredSentence> = Vec::new();
    for page in pages {
        for segment in crate::tts::segment::segment(&page.text) {
            let words = tokens(&segment.text);
            if words.is_empty() {
                continue;
            }
            let mut total = 0.0;
            for word in &words {
                if let Some(score) = index.scores.get(word) {
                    total += score;
                }
            }
            // The score is the **mean** term score per word, not the sum: a
            // long sentence must not win on volume alone, or the summary of a
            // verbose document is one enormous sentence.
            let score = total / words.len() as f64;
            let token_set: HashSet<String> = words.iter().cloned().collect();
            let key = normalise_text(&segment.text);
            out.push(ScoredSentence {
                page_number: page.page_number,
                order: out.len(),
                text: segment.text,
                score,
                word_count: words.len(),
                token_set,
                key,
            });
        }
    }
    out
}

/// Whether two sentences are near-identical.
///
/// Exact on the normalised text, and near on the word overlap: two summaries
/// that say the same thing in the same order are one summary line, not two.
fn is_near_duplicate(a: &ScoredSentence, b: &ScoredSentence) -> bool {
    if a.key == b.key {
        return true;
    }
    let union = a.token_set.union(&b.token_set).count();
    if union == 0 {
        return false;
    }
    let shared = a.token_set.intersection(&b.token_set).count();
    shared as f64 / union as f64 >= 0.9
}

/// Picks the best `wanted` sentences and returns them in document order.
///
/// The selection is by score; the *order* of the result is document order.
/// A summary that lists its best sentences out of order reads as nonsense —
/// the reader cannot follow the argument it is meant to summarise.
fn select_sentences(candidates: &[ScoredSentence], wanted: usize) -> Vec<ScoredSentence> {
    let mut ranked: Vec<&ScoredSentence> = candidates.iter().collect();
    ranked.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| a.order.cmp(&b.order))
    });
    let mut kept: Vec<&ScoredSentence> = Vec::new();
    for candidate in ranked {
        if kept.len() >= wanted {
            break;
        }
        if candidate.word_count < MIN_SUMMARY_WORDS {
            continue;
        }
        if kept.iter().any(|k| is_near_duplicate(k, candidate)) {
            continue;
        }
        kept.push(candidate);
    }
    kept.sort_by_key(|sentence| sentence.order);
    kept.into_iter().cloned().collect()
}

/// The sentence that mentions `term` most representatively.
fn best_sentence_for<'a>(
    sentences: &'a [ScoredSentence],
    term: &str,
) -> Option<&'a ScoredSentence> {
    sentences
        .iter()
        .filter(|sentence| sentence.token_set.contains(term))
        .max_by(|a, b| {
            a.score
                .total_cmp(&b.score)
                .then_with(|| b.order.cmp(&a.order))
        })
}

// ── Reading level ──────────────────────────────────────────────────────

/// Counts the syllables in an English word.
///
/// **A heuristic**, and deliberately the same one every time: vowel groups
/// (with `y` counted as a vowel), minus a silent trailing `e`, and one
/// syllable for any word shorter than four characters. It is wrong often
/// enough — "queue" and "quiet" defeat it — but a number that is reproducible
/// is worth more than a number that is right, because the reading level of two
/// documents is only comparable if they were measured the same way.
fn count_syllables(word: &str) -> usize {
    let letters: String = word.chars().filter(|c: &char| c.is_alphabetic()).collect();
    if letters.chars().count() < 4 {
        return 1;
    }
    let mut groups = 0usize;
    let mut previous_was_vowel = false;
    for ch in letters.chars() {
        let is_vowel = matches!(ch, 'a' | 'e' | 'i' | 'o' | 'u' | 'y');
        if is_vowel && !previous_was_vowel {
            groups += 1;
        }
        previous_was_vowel = is_vowel;
    }
    if letters.ends_with('e') && groups > 1 {
        groups -= 1;
    }
    groups.max(1)
}

/// How hard a word is, on a scale where 4.0 is the line between "ordinary"
/// and "difficult".
///
/// Length, syllables, and rarity within the document: a word that appears on
/// one page of a many-page document is specialist vocabulary — a name, an
/// acronym, a term of art.
fn difficulty_score(word: &str, syllables: usize, doc_freq: usize, page_count: usize) -> f64 {
    let letters = word.chars().filter(|c: &char| c.is_alphabetic()).count();
    let length_part = letters.saturating_sub(5) as f64 * 0.5;
    let rarity = if doc_freq <= 1 && page_count >= 3 {
        1.0
    } else {
        0.0
    };
    syllables as f64 + length_part + rarity
}

/// The rough CEFR band for a difficulty score.
///
/// The bands are the same scale the difficulty score uses, so a word's band
/// and its score can never disagree.
fn cefr_band(score: f64) -> CefrBand {
    if score < 4.0 {
        CefrBand::A1
    } else if score < 5.5 {
        CefrBand::A2
    } else if score < 7.0 {
        CefrBand::B1
    } else if score < 8.5 {
        CefrBand::B2
    } else if score < 10.0 {
        CefrBand::C1
    } else {
        CefrBand::C2
    }
}

/// The document's difficult words, most difficult first.
fn difficult_words_from(index: &TermIndex, limit: usize) -> Vec<DifficultWord> {
    let mut scored: Vec<(String, f64, i32, usize)> = Vec::new();
    for (term, count) in &index.counts {
        let _ = count;
        if term.chars().count() < 4 {
            continue;
        }
        let syllables = count_syllables(term);
        let doc_freq = index.doc_freq.get(term).copied().unwrap_or(0);
        let score = difficulty_score(term, syllables, doc_freq, index.page_count);
        if score < DIFFICULTY_THRESHOLD {
            continue;
        }
        let page_number = index
            .pages
            .get(term)
            .and_then(|pages| pages.first())
            .copied()
            .unwrap_or(0);
        scored.push((term.clone(), score, page_number, syllables));
    }
    scored.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    scored
        .into_iter()
        .take(limit)
        .map(|(word, score, page_number, syllables)| DifficultWord {
            word,
            page_number,
            syllables,
            cefr: cefr_band(score),
        })
        .collect()
}

// ── Headings ───────────────────────────────────────────────────────────

/// One line of the document's text.
#[derive(Debug, Clone)]
struct LineRef {
    page_number: i32,
    text: String,
}

/// The document's lines, in reading order.
fn collect_lines(pages: &[PageText]) -> Vec<LineRef> {
    let mut out: Vec<LineRef> = Vec::new();
    for page in pages {
        for line in page.text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            out.push(LineRef {
                page_number: page.page_number,
                text: trimmed.to_string(),
            });
        }
    }
    out
}

/// The heading patterns.
struct HeadingPatterns {
    word_numbered: Regex,
    decimal_numbered: Regex,
    roman_numbered: Regex,
    bare_decimal: Regex,
}

fn heading_patterns() -> &'static HeadingPatterns {
    static PATTERNS: OnceLock<HeadingPatterns> = OnceLock::new();
    PATTERNS.get_or_init(|| HeadingPatterns {
        word_numbered: Regex::new(
            r"(?i)^(chapter|part|section|appendix|lesson|module|unit)\s+\S{1,12}$",
        )
        .expect("the chapter pattern is a valid regular expression"),
        decimal_numbered: Regex::new(r"^\d{1,3}(?:\.\d{1,3}){0,3}\.?\s+\S")
            .expect("the numbered pattern is a valid regular expression"),
        roman_numbered: Regex::new(r"^[IVXLCDM]{1,7}\.\s+\S")
            .expect("the roman pattern is a valid regular expression"),
        bare_decimal: Regex::new(r"^\d{1,3}\.?$")
            .expect("the bare-number pattern is a valid regular expression"),
    })
}

/// Whether a word is a number word or a digit a heading may use.
fn is_number_word(token: &str) -> bool {
    NUMBER_WORDS.contains(&token.to_lowercase().as_str())
}

/// Whether a token is a roman numeral the reader wrote as one.
fn is_roman_numeral(token: &str) -> bool {
    ROMAN_NUMERALS.contains(&token)
}

/// The confidence with which a line is a numbered heading, or `None`.
fn numbered_heading_confidence(text: &str) -> Option<f64> {
    let patterns = heading_patterns();
    if patterns.word_numbered.is_match(text) {
        // "Chapter 3" is as unambiguous as a heading gets.
        let rest = text.split_whitespace().nth(1).unwrap_or_default();
        if !rest.is_empty()
            && (rest.chars().all(|c| c.is_ascii_digit())
                || is_roman_numeral(rest.trim_end_matches('.'))
                || is_number_word(rest.trim_end_matches('.')))
        {
            return Some(0.85);
        }
    }
    if patterns.decimal_numbered.is_match(text) {
        return Some(0.72);
    }
    if patterns.roman_numbered.is_match(text) {
        return Some(0.72);
    }
    if patterns.bare_decimal.is_match(text) {
        return Some(0.5);
    }
    let bare = text.trim_end_matches('.');
    if is_roman_numeral(bare) {
        return Some(0.6);
    }
    None
}

/// Whether a line ends with punctuation that says "this is a sentence".
fn ends_with_terminal_punctuation(text: &str) -> bool {
    matches!(
        text.chars().last(),
        Some('.') | Some(',') | Some(';') | Some(':') | Some('!') | Some('?') | Some('…')
    )
}

/// Whether every word of a line is capitalised the way a title is.
fn is_title_case(words: &[&str]) -> bool {
    let mut capitalised = 0usize;
    for word in words {
        if word.chars().next().is_some_and(char::is_uppercase) {
            capitalised += 1;
            continue;
        }
        let lowered = word.to_lowercase();
        if !SMALL_WORDS.contains(&lowered.as_str()) {
            return false;
        }
    }
    capitalised > 0
}

/// Whether a line reads as body text rather than as another heading.
fn looks_like_prose(text: &str) -> bool {
    let words: Vec<&str> = text.split_whitespace().collect();
    if words.len() < 4 {
        return false;
    }
    !is_title_case(&words)
}

/// The confidence with which a line is a heading, or `None` when it is not.
///
/// `next_line` is the line that follows it, which is what separates a heading
/// from an isolated capitalised phrase in the middle of a paragraph.
fn heading_confidence(text: &str, next_line: Option<&str>) -> Option<f64> {
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed.chars().count() < 2 {
        return None;
    }
    if trimmed.chars().count() > MAX_HEADING_CHARS {
        return None;
    }
    let words: Vec<&str> = trimmed.split_whitespace().collect();
    if words.is_empty() || words.len() > MAX_HEADING_WORDS {
        return None;
    }
    if let Some(confidence) = numbered_heading_confidence(trimmed) {
        return Some(confidence);
    }
    // An unnumbered heading: short, no terminal punctuation, title case, and
    // followed by prose. Without the last check every capitalised sentence
    // start in the document becomes a heading.
    if ends_with_terminal_punctuation(trimmed) {
        return None;
    }
    if !is_title_case(&words) {
        return None;
    }
    match next_line {
        Some(next) if looks_like_prose(next) => Some(0.4),
        _ => None,
    }
}

// ── Paragraphs ─────────────────────────────────────────────────────────

/// The paragraphs of a page's text.
///
/// A paragraph is a blank-line separated block. PDF text extraction keeps the
/// line breaks but drops the blank lines, so in a real document a paragraph is
/// usually one extracted line; where blank lines survive, the whole block is
/// one paragraph.
fn paragraphs_of(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut current = String::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if !current.trim().is_empty() {
                out.push(current.trim().to_string());
            }
            current.clear();
            continue;
        }
        if !current.is_empty() {
            current.push(' ');
        }
        current.push_str(trimmed);
    }
    if !current.trim().is_empty() {
        out.push(current.trim().to_string());
    }
    out
}

/// The beginning of a paragraph, for a preview.
fn preview_text(text: &str) -> String {
    const LIMIT: usize = 160;
    if text.chars().count() <= LIMIT {
        return text.to_string();
    }
    let cut: String = text.chars().take(LIMIT).collect();
    format!("{cut}…")
}

// ── Terminology drift ──────────────────────────────────────────────────

/// How often a word appears, and where.
#[derive(Debug, Clone)]
struct WordStat {
    count: usize,
    pages: Vec<i32>,
}

/// The singular forms a plural might have.
fn singular_candidates(word: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if word.len() >= 4 && word.ends_with("ies") {
        out.push(format!("{}y", &word[..word.len() - 3]));
    }
    if word.len() >= 5 && word.ends_with("es") {
        out.push(word[..word.len() - 2].to_string());
    }
    if word.len() >= 4 && word.ends_with('s') && !word.ends_with("ss") {
        out.push(word[..word.len() - 1].to_string());
    }
    out
}

/// The form a word shares a group with.
///
/// The vocabulary decides: "types" and "type" are the same word only when
/// both are in the document. Guessing from the spelling alone would merge
/// "series" with "sery", which is not a word.
fn plural_canonical(word: &str, vocab: &BTreeMap<String, WordStat>) -> String {
    for candidate in singular_candidates(word) {
        if vocab.contains_key(&candidate) {
            return candidate;
        }
    }
    word.to_string()
}

/// The key a hyphenated word shares with its unhyphenated twin.
fn hyphen_key(word: &str) -> String {
    word.chars()
        .filter(|c| *c != '-' && *c != '\u{2019}')
        .collect()
}

/// The groups of words that are the same word written differently.
fn drift_groups(vocab: &BTreeMap<String, WordStat>) -> Vec<Vec<String>> {
    let mut groups: Vec<Vec<String>> = Vec::new();

    let mut plural: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for word in vocab.keys() {
        plural
            .entry(plural_canonical(word, vocab))
            .or_default()
            .push(word.clone());
    }
    groups.extend(plural.into_values().filter(|group| group.len() >= 2));

    let mut hyphen: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for word in vocab.keys() {
        hyphen
            .entry(hyphen_key(word))
            .or_default()
            .push(word.clone());
    }
    groups.extend(hyphen.into_values().filter(|group| group.len() >= 2));

    let mut spelling: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (british, american) in SPELLING_PAIRS {
        if vocab.contains_key(*british) {
            spelling
                .entry((*american).to_string())
                .or_default()
                .push((*british).to_string());
        }
        if vocab.contains_key(*american) {
            spelling
                .entry((*american).to_string())
                .or_default()
                .push((*american).to_string());
        }
    }
    groups.extend(spelling.into_values().filter(|group| group.len() >= 2));

    groups
}

// ── Public API ─────────────────────────────────────────────────────────

/// Summarises a document by picking its most representative sentences.
///
/// Extractive: every line is a sentence of the document, with the page it
/// came from. The length chooses how many lines the summary carries.
pub fn summarize(
    db: &Database,
    document_id: &str,
    length: SummaryLength,
) -> AppResult<Insight<Vec<SummaryLine>>> {
    let pages = page_texts(db, document_id)?;
    if pages.is_empty() {
        return Ok(Insight::NoText);
    }
    let index = build_term_index(&pages);
    let sentences = scored_sentences(&pages, &index);
    let wanted = length.line_count().min(SUMMARY_LINES_OUTLINE);
    let picked = select_sentences(&sentences, wanted);
    Ok(Insight::Analysed {
        value: picked
            .into_iter()
            .map(|sentence| SummaryLine {
                page_number: sentence.page_number,
                text: sentence.text,
                score: sentence.score,
            })
            .collect(),
    })
}

/// The document's key terms, scored by TF-IDF across its own pages.
///
/// The limit is honoured exactly: the list is as long as the document allows
/// and never longer.
pub fn key_terms(
    db: &Database,
    document_id: &str,
    limit: usize,
) -> AppResult<Insight<Vec<KeyTerm>>> {
    let pages = page_texts(db, document_id)?;
    if pages.is_empty() {
        return Ok(Insight::NoText);
    }
    let index = build_term_index(&pages);
    let mut ranked: Vec<(&String, &f64)> = index.scores.iter().filter(|(_, s)| **s > 0.0).collect();
    ranked.sort_by(|a, b| b.1.total_cmp(a.1).then_with(|| a.0.cmp(b.0)));
    let value = ranked
        .into_iter()
        .take(limit)
        .map(|(term, score)| KeyTerm {
            term: term.clone(),
            score: *score,
            pages: index.pages.get(term).cloned().unwrap_or_default(),
        })
        .collect();
    Ok(Insight::Analysed { value })
}

/// Proposes the document's chapter headings.
///
/// A proposal, not a fact: automatic heading detection is wrong often enough
/// that presenting it as fact would be a lie. A document whose text carries
/// no headings yields **no** proposals rather than a guess.
pub fn auto_chapters(db: &Database, document_id: &str) -> AppResult<Insight<Vec<ChapterProposal>>> {
    let pages = page_texts(db, document_id)?;
    if pages.is_empty() {
        return Ok(Insight::NoText);
    }
    let lines = collect_lines(&pages);
    let mut proposals: Vec<ChapterProposal> = Vec::new();
    let mut seen_titles: HashSet<String> = HashSet::new();
    for (index, line) in lines.iter().enumerate() {
        let next_line = lines.get(index + 1).map(|l| l.text.as_str());
        let Some(confidence) = heading_confidence(&line.text, next_line) else {
            continue;
        };
        let title = line.text.trim().to_string();
        let key = normalise_text(&title);
        // A heading is proposed once, at its first appearance. A running
        // header repeats on every page, and a document that lists it once per
        // page is not a document with a hundred chapters.
        if !seen_titles.insert(key) {
            continue;
        }
        proposals.push(ChapterProposal {
            title,
            page_number: line.page_number,
            confidence,
        });
    }
    Ok(Insight::Analysed { value: proposals })
}

/// The document's Flesch–Kincaid reading level, with the counts behind it.
pub fn reading_level(db: &Database, document_id: &str) -> AppResult<Insight<ReadingLevel>> {
    let pages = page_texts(db, document_id)?;
    if pages.is_empty() {
        return Ok(Insight::NoText);
    }
    let index = build_term_index(&pages);
    let sentences = scored_sentences(&pages, &index);

    let mut words = 0usize;
    let mut syllables = 0usize;
    for page in &pages {
        for token in tokens(&page.text) {
            words += 1;
            syllables += count_syllables(&token);
        }
    }
    if words == 0 {
        return Ok(Insight::NoText);
    }
    let sentence_count = sentences.len().max(1);
    let grade = 0.39 * (words as f64 / sentence_count as f64)
        + 11.8 * (syllables as f64 / words as f64)
        - 15.59;
    let difficult = difficult_words_from(&index, READING_LEVEL_DIFFICULT_WORDS);
    Ok(Insight::Analysed {
        value: ReadingLevel {
            grade,
            sentences: sentences.len(),
            words,
            syllables,
            difficult_words: difficult.into_iter().map(|word| word.word).collect(),
        },
    })
}

/// The document's difficult words, with a rough CEFR band each.
pub fn difficult_words(
    db: &Database,
    document_id: &str,
    limit: usize,
) -> AppResult<Insight<Vec<DifficultWord>>> {
    let pages = page_texts(db, document_id)?;
    if pages.is_empty() {
        return Ok(Insight::NoText);
    }
    let index = build_term_index(&pages);
    Ok(Insight::Analysed {
        value: difficult_words_from(&index, limit),
    })
}

/// Builds a glossary from the document's key terms.
///
/// Each term is paired with the sentence that mentions it most
/// representatively — the sentence it was, in effect, defined by.
pub fn auto_glossary(
    db: &Database,
    document_id: &str,
    limit: usize,
) -> AppResult<Insight<Vec<GlossaryEntry>>> {
    let pages = page_texts(db, document_id)?;
    if pages.is_empty() {
        return Ok(Insight::NoText);
    }
    let index = build_term_index(&pages);
    let sentences = scored_sentences(&pages, &index);
    let mut value: Vec<GlossaryEntry> = Vec::new();
    for term in index.ranked_terms(GLOSSARY_TERM_POOL) {
        if value.len() >= limit {
            break;
        }
        let Some(sentence) = best_sentence_for(&sentences, &term) else {
            continue;
        };
        value.push(GlossaryEntry {
            term: term.clone(),
            definition: sentence.text.clone(),
            page_number: sentence.page_number,
        });
    }
    Ok(Insight::Analysed { value })
}

/// The sentences a reader would most want to keep.
///
/// The same ranking as the summary, at a lower threshold, so it offers more
/// than the summary does. Ranked best first: a list of things to keep is a
/// list to pick from, not a list to read.
pub fn suggest_highlights(
    db: &Database,
    document_id: &str,
    limit: usize,
) -> AppResult<Insight<Vec<SummaryLine>>> {
    let pages = page_texts(db, document_id)?;
    if pages.is_empty() {
        return Ok(Insight::NoText);
    }
    let index = build_term_index(&pages);
    let sentences = scored_sentences(&pages, &index);
    let mut ranked: Vec<&ScoredSentence> = sentences
        .iter()
        .filter(|s| s.score > 0.0 && s.word_count >= MIN_SUMMARY_WORDS)
        .collect();
    ranked.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| a.order.cmp(&b.order))
    });
    let best = ranked.first().map(|sentence| sentence.score).unwrap_or(0.0);
    let threshold = best * HIGHLIGHT_THRESHOLD_FRACTION;
    let mut value: Vec<SummaryLine> = Vec::new();
    for sentence in ranked {
        if value.len() >= limit || sentence.score < threshold {
            break;
        }
        value.push(SummaryLine {
            page_number: sentence.page_number,
            text: sentence.text.clone(),
            score: sentence.score,
        });
    }
    Ok(Insight::Analysed { value })
}

/// Suggests tags for the document, from its key terms and its title.
///
/// A small list: a document with thirty tags has none.
pub fn suggest_tags(db: &Database, document_id: &str) -> AppResult<Insight<Vec<String>>> {
    let pages = page_texts(db, document_id)?;
    if pages.is_empty() {
        return Ok(Insight::NoText);
    }
    let index = build_term_index(&pages);
    let (title, _author) = document_label(db, document_id)?;

    let mut tags: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for term in index.ranked_terms(MAX_TERM_TAGS) {
        push_tag(&mut tags, &mut seen, &term);
    }
    for word in tokens(&title) {
        if tags.len() >= MAX_TAGS {
            break;
        }
        if !is_content_word(&word) || word.chars().count() < 3 {
            continue;
        }
        push_tag(&mut tags, &mut seen, &word);
    }
    tags.truncate(MAX_TAGS);
    Ok(Insight::Analysed { value: tags })
}

/// Finds paragraphs the document repeats.
///
/// Only repeats **across** pages are reported: the same line twice on one
/// page is a layout artefact (a running head, a table row), and reporting it
/// would bury the repeats that matter.
pub fn duplicate_paragraphs(
    db: &Database,
    document_id: &str,
) -> AppResult<Insight<Vec<DuplicateParagraph>>> {
    let pages = page_texts(db, document_id)?;
    if pages.is_empty() {
        return Ok(Insight::NoText);
    }
    let mut groups: HashMap<String, Vec<(i32, String)>> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    for page in &pages {
        for paragraph in paragraphs_of(&page.text) {
            let key = normalise_text(&paragraph);
            if key.is_empty() || tokens(&paragraph).len() < MIN_PARAGRAPH_WORDS {
                continue;
            }
            if !groups.contains_key(&key) {
                order.push(key.clone());
            }
            groups
                .entry(key)
                .or_default()
                .push((page.page_number, paragraph));
        }
    }
    let mut value: Vec<DuplicateParagraph> = Vec::new();
    for key in order {
        let Some(occurrences) = groups.get(&key) else {
            continue;
        };
        if occurrences.len() < 2 {
            continue;
        }
        let (first_page, preview) = &occurrences[0];
        for (duplicate_page, _) in occurrences.iter().skip(1) {
            if duplicate_page == first_page {
                continue;
            }
            value.push(DuplicateParagraph {
                first_page: *first_page,
                duplicate_page: *duplicate_page,
                preview: preview_text(preview),
            });
        }
    }
    Ok(Insight::Analysed { value })
}

/// Finds concepts the document writes two ways.
///
/// The same word spelled as a plural and a singular, hyphenated and not, or in
/// the British and the American spelling.
pub fn terminology_drift(db: &Database, document_id: &str) -> AppResult<Insight<Vec<TermDrift>>> {
    let pages = page_texts(db, document_id)?;
    if pages.is_empty() {
        return Ok(Insight::NoText);
    }
    let index = build_term_index(&pages);
    let mut vocab: BTreeMap<String, WordStat> = BTreeMap::new();
    for (term, count) in &index.counts {
        if term.chars().count() < 3 {
            continue;
        }
        vocab.insert(
            term.clone(),
            WordStat {
                count: *count,
                pages: index.pages.get(term).cloned().unwrap_or_default(),
            },
        );
    }

    let mut value: Vec<TermDrift> = Vec::new();
    let mut seen: HashSet<(String, String)> = HashSet::new();
    for group in drift_groups(&vocab) {
        let mut forms = group;
        forms.sort();
        for i in 0..forms.len() {
            for j in (i + 1)..forms.len() {
                let first = &forms[i];
                let second = &forms[j];
                let first_count = vocab.get(first).map(|stat| stat.count).unwrap_or(0);
                let second_count = vocab.get(second).map(|stat| stat.count).unwrap_or(0);
                // A pair seen once in total is noise, not drift.
                if first_count + second_count < MIN_DRIFT_OCCURRENCES {
                    continue;
                }
                if !seen.insert((first.clone(), second.clone())) {
                    continue;
                }
                value.push(TermDrift {
                    first: first.clone(),
                    second: second.clone(),
                    first_pages: vocab
                        .get(first)
                        .map(|stat| stat.pages.clone())
                        .unwrap_or_default(),
                    second_pages: vocab
                        .get(second)
                        .map(|stat| stat.pages.clone())
                        .unwrap_or_default(),
                    first_count,
                    second_count,
                });
                if value.len() >= MAX_DRIFT_PAIRS {
                    return Ok(Insight::Analysed { value });
                }
            }
        }
    }
    Ok(Insight::Analysed { value })
}

/// Builds multiple-choice questions from the document's key terms.
///
/// The stem is a sentence with the answer blanked out; the distractors are
/// other key terms. **The answer is never one of its own distractors.**
pub fn quiz(
    db: &Database,
    document_id: &str,
    count: usize,
) -> AppResult<Insight<Vec<QuizQuestion>>> {
    let pages = page_texts(db, document_id)?;
    if pages.is_empty() {
        return Ok(Insight::NoText);
    }
    let index = build_term_index(&pages);
    let sentences = scored_sentences(&pages, &index);
    let pool = index.ranked_terms(QUIZ_TERM_POOL);
    if pool.len() < 2 {
        return Ok(Insight::Analysed { value: Vec::new() });
    }

    let mut value: Vec<QuizQuestion> = Vec::new();
    for term in &pool {
        if value.len() >= count {
            break;
        }
        let Some(sentence) = best_sentence_for(&sentences, term) else {
            continue;
        };
        let mut distractors: Vec<String> = Vec::new();
        for candidate in &pool {
            if candidate == term {
                continue;
            }
            if distractors.len() >= QUIZ_OPTION_COUNT - 1 {
                break;
            }
            distractors.push(candidate.clone());
        }
        if distractors.is_empty() {
            continue;
        }
        let mut options = vec![term.clone()];
        options.extend(distractors.iter().cloned());
        // A fixed order, so the same document always produces the same quiz —
        // and the answer is not always first.
        options.sort_by(|a, b| {
            a.to_lowercase()
                .cmp(&b.to_lowercase())
                .then_with(|| a.cmp(b))
        });
        value.push(QuizQuestion {
            stem: blank_term(&sentence.text, term),
            answer: term.clone(),
            distractors,
            options,
            page_number: sentence.page_number,
        });
    }
    Ok(Insight::Analysed { value })
}

// ── Small helpers ──────────────────────────────────────────────────────

/// Adds a tag, ignoring blanks and near-duplicates.
fn push_tag(tags: &mut Vec<String>, seen: &mut HashSet<String>, candidate: &str) {
    let trimmed = candidate.trim();
    if trimmed.is_empty() {
        return;
    }
    let key = trimmed.to_lowercase();
    if seen.insert(key) {
        tags.push(trimmed.to_string());
    }
}

/// Blanks every whole-word occurrence of `term` in a sentence.
fn blank_term(sentence: &str, term: &str) -> String {
    let pattern = Regex::new(&format!(r"(?i)\b{}\b", regex::escape(term)))
        .expect("an escaped term is a valid regular expression");
    pattern.replace_all(sentence, "____").to_string()
}

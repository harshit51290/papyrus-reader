//! Local document analysis — the questions a document's own text can answer,
//! with no language model anywhere (features 702, 706, 708, 709, 716, 717,
//! 718, 719).
//!
//! # The one idea
//!
//! Everything here is **extractive and deterministic**. The answers are made of
//! the document's own words, chosen by a rule that can be stated and checked:
//! the terms that keep appearing on the same pages, the sentences the author
//! marked as claims, the references the document cites, the boxes a research
//! paper is expected to have. A model can paraphrase; this cannot, and that is
//! the point — a reader can check every rule below against the page it names.
//!
//! # One text store, not two
//!
//! The page text comes from the FTS5 index that [`crate::services::search`]
//! maintains, read through [`insight::page_texts`] — the same reader the
//! insight service uses, so there is no second copy of a document's text
//! anywhere in this module. The term statistics come from
//! [`insight::build_term_index`], the same index the insight service builds,
//! so "a key term" means the same thing in both modules.
//!
//! **No table is added.** Every answer here is computed on demand from what
//! the index already holds, or from the document's own metadata row.
//!
//! # A number without its method is a claim the reader cannot check
//!
//! [`Sentiment`] carries [`SentimentMethod`] in the type, and the panel says
//! the score is a word list. A lexicon score is not "how the document feels";
//! it is how many words from a fixed list it uses. Putting the method in the
//! type means a caller cannot present the number without it.
//!
//! # The heuristic is the heuristic
//!
//! The claim markers, the reference patterns and the sentiment lexicon are all
//! written down here, once, and used everywhere. They are wrong often enough —
//! "may" is not always a hedge, and "the data" is not always evidence — but a
//! rule that changes between two runs of the same document is worse than a
//! rule that is simply crude, because two documents' answers would not be
//! comparable.
//!
//! # What is deliberately not here
//!
//! Tables and code blocks are **not** in this module. They need the positions
//! and the font names of the page's text runs, which live in the browser's
//! text layer and not in the index — see `src/lib/documentAnalysis.ts`. The
//! Rust core has the text; the browser has the geometry.

use std::collections::HashSet;
use std::sync::OnceLock;

use regex::Regex;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::insight::{self, Insight};

// ── Wire types ─────────────────────────────────────────────────────────

/// A term, and the terms it travels with.
///
/// The weight is a **co-occurrence weight**: how much the two terms' pages
/// overlap. It is not a semantic similarity — nothing here knows what a word
/// means — and the panel says so, because a reader who is told "related" and
/// shown a co-occurrence count deserves to know which it is.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RelatedConcept {
    /// The term, lower-cased.
    pub term: String,
    /// The terms it travels with, and the co-occurrence weight of each.
    ///
    /// The weight is the Jaccard index of the two terms' page sets: the pages
    /// they share, over the pages either of them appears on. It is between
    /// zero and one, and one means "the same pages".
    pub related: Vec<(String, f64)>,
    /// The pages the term shares with its closest partner.
    pub pages: Vec<i64>,
}

/// A collection the document could be filed under, and why.
///
/// The reason is the rule that fired, in words. A proposal the reader cannot
/// check is a proposal the reader has to take on trust.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CollectionSuggestion {
    /// The collection's name, as the library has it.
    pub name: String,
    /// The rule that produced this proposal.
    pub reason: String,
}

/// What a sentence was read as.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClaimKind {
    /// The sentence argues something.
    Claim,
    /// The sentence supports something.
    Evidence,
    /// The sentence qualifies something.
    Hedge,
}

/// A sentence, and the marker that decided what it was.
///
/// The marker travels with the sentence because a reader who disagrees can
/// then see the rule that disagreed with them — and argue with the rule rather
/// than with the panel.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Claim {
    /// 1-based page the sentence is on.
    pub page_number: i64,
    /// The sentence, verbatim from the document.
    pub text: String,
    /// The marker that decided it, lower-cased.
    pub marker: String,
    /// What the sentence was read as.
    pub kind: ClaimKind,
}

/// How a sentiment score was produced.
///
/// The method is in the type because a number without its method is a claim
/// the reader cannot check. A lexicon score is a word count, not a judgement
/// about the author.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SentimentMethod {
    /// A fixed English word list, counted.
    Lexicon,
}

/// How positive or negative a document reads, by a word list.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Sentiment {
    /// The balance of the two counts, between -1 and 1.
    ///
    /// Zero means the document used as many positive words as negative ones.
    /// Positive means more positive words. It says nothing about the author's
    /// opinion — only about the words they chose.
    pub score: f64,
    /// How many positive-lexicon words the document used.
    pub positive_hits: usize,
    /// How many negative-lexicon words the document used.
    pub negative_hits: usize,
    /// How the score was produced.
    pub method: SentimentMethod,
}

/// A term, and the pages it appears on.
///
/// An **index** rather than a ranking: the reader looks a word up, and the
/// index says where it is. That is why the entries are alphabetical.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct IndexEntry {
    /// The term, lower-cased.
    pub term: String,
    /// The pages the term appears on, ascending.
    pub pages: Vec<i64>,
    /// TF-IDF across the document's own pages. Higher is more characteristic.
    pub score: f64,
}

/// A reference the document cites, and where it was found.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Citation {
    /// A stable identifier for the entry — the first author's surname and the
    /// year, lower-cased (`smith2020`).
    pub key: String,
    /// The author names, as the reference gave them.
    pub authors: Vec<String>,
    /// The year, when the reference carries one.
    pub year: Option<i64>,
    /// The title, when the reference carries one.
    pub title: Option<String>,
    /// The text as it appeared.
    ///
    /// A parser that mangles a reference is worse than one that shows the
    /// original, so the original is always here.
    pub raw: String,
    /// 1-based page the reference was found on.
    pub page_number: i64,
}

/// The reference styles the citations can be written in.
///
/// A closed set: an unknown style is an error at the boundary rather than a
/// default, because the default would be the bug.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CitationStyle {
    /// BibTeX, ready to paste into a LaTeX bibliography.
    Bibtex,
    /// APA 7th edition.
    Apa,
    /// MLA 9th edition.
    Mla,
}

impl CitationStyle {
    /// Reads a style from its wire keyword.
    ///
    /// `None` for an unknown keyword rather than a default: a style the caller
    /// did not ask for is a bug at the boundary.
    pub fn from_keyword(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "bibtex" => Some(Self::Bibtex),
            "apa" => Some(Self::Apa),
            "mla" => Some(Self::Mla),
            _ => None,
        }
    }
}

/// One structural expectation about a research paper, and whether it is met.
///
/// A **checklist**, not a review: it says what the document has and has not
/// got, and never whether the work is good. "Weaknesses" would need a reader
/// with judgement; this has a rule.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PaperCheck {
    /// A stable identifier for the check.
    pub id: String,
    /// What the check is, in the reader's words.
    pub label: String,
    /// Whether the document meets it.
    pub present: bool,
    /// What was found, in words.
    pub detail: String,
}

// ── Constants ──────────────────────────────────────────────────────────

/// How many terms are considered for co-occurrence.
const RELATED_CANDIDATE_POOL: usize = 40;

/// How many partners one term is given.
const RELATED_PER_TERM: usize = 5;

/// The most references reported from one document.
const MAX_CITATIONS: usize = 200;

/// The most words a reference line may have.
///
/// A reference is a line; a paragraph of prose is not. Without this a
/// sentence that happens to mention a year would be read as a reference.
const MAX_REFERENCE_WORDS: usize = 30;

/// The fewest words a sentence may have and still be read as a claim.
const MIN_CLAIM_WORDS: usize = 3;

/// How many words back a negator reaches.
const NEGATION_WINDOW: usize = 3;

/// The most words a research paper is expected to have.
const PAPER_MIN_WORDS: usize = 1000;

/// The fewest numbered sections a research paper is expected to have.
const PAPER_MIN_SECTIONS: usize = 3;

/// Words that carry no topic in a title.
///
/// Short on purpose: a long list would throw away the word that names the
/// subject, and the subject is the whole point of a title.
const TITLE_STOPWORDS: &[&str] = &[
    "about", "after", "again", "against", "along", "among", "around", "because", "before", "being",
    "between", "both", "does", "doing", "down", "during", "each", "from", "further", "have",
    "having", "here", "into", "itself", "more", "most", "much", "must", "only", "other", "over",
    "same", "some", "such", "than", "that", "their", "them", "then", "there", "these", "they",
    "this", "those", "through", "under", "until", "very", "were", "what", "when", "where", "which",
    "while", "with", "within", "would", "your",
];

/// The markers that read a sentence as a claim.
///
/// Checked before the evidence markers and before the hedge markers, because
/// a sentence that argues is a sentence that argues, whatever else it says.
const CLAIM_MARKERS: &[&str] = &[
    "therefore",
    "thus",
    "hence",
    "consequently",
    "in conclusion",
    "to conclude",
    "we argue",
    "we show",
    "we demonstrate",
    "we find",
    "we prove",
    "we conclude",
    "this paper",
    "this study",
    "this article",
    "our results show",
];

/// The markers that read a sentence as evidence.
const EVIDENCE_MARKERS: &[&str] = &[
    "as shown in",
    "as demonstrated",
    "as reported",
    "as observed",
    "according to",
    "data show",
    "data shows",
    "the data",
    "results show",
    "results indicate",
    "studies show",
    "research shows",
    "evidence shows",
    "our data",
];

/// The markers that read a sentence as a hedge.
const HEDGE_MARKERS: &[&str] = &[
    "may",
    "might",
    "could",
    "possibly",
    "perhaps",
    "probably",
    "likely",
    "unlikely",
    "suggests",
    "appears to",
    "seems",
    "potentially",
    "arguably",
    "we believe",
    "it is possible",
];

/// The words that flip the polarity of the word after them.
const NEGATORS: &[&str] = &[
    "not", "no", "never", "none", "cannot", "can't", "without", "hardly", "rarely", "nor",
    "neither", "isn't", "wasn't", "aren't", "weren't", "don't", "doesn't", "didn't", "won't",
];

/// The positive half of the sentiment lexicon.
///
/// A short, ordinary English list. A long one would weight rare words more
/// heavily than common ones, which is not what a reader means by "positive".
const POSITIVE_WORDS: &[&str] = &[
    "able",
    "achieve",
    "advantage",
    "agree",
    "amazing",
    "approve",
    "benefit",
    "best",
    "better",
    "boost",
    "brave",
    "breakthrough",
    "capable",
    "certain",
    "clear",
    "comfortable",
    "confident",
    "consistent",
    "constructive",
    "correct",
    "creative",
    "delight",
    "dependable",
    "desirable",
    "effective",
    "efficient",
    "elegant",
    "encourage",
    "enhance",
    "enjoy",
    "excellent",
    "exciting",
    "fair",
    "fascinating",
    "feasible",
    "fine",
    "fortunate",
    "friendly",
    "good",
    "graceful",
    "happy",
    "healthy",
    "helpful",
    "honest",
    "hope",
    "improve",
    "innovative",
    "insight",
    "integrity",
    "intelligent",
    "interesting",
    "kind",
    "leading",
    "love",
    "meaningful",
    "nice",
    "novel",
    "optimal",
    "outstanding",
    "patient",
    "peaceful",
    "perfect",
    "pleasant",
    "pleased",
    "polished",
    "powerful",
    "practical",
    "precise",
    "pretty",
    "profitable",
    "progress",
    "promising",
    "proper",
    "quick",
    "reliable",
    "remarkable",
    "respect",
    "responsible",
    "robust",
    "safe",
    "satisfy",
    "secure",
    "sensible",
    "simple",
    "skilled",
    "smart",
    "smooth",
    "solid",
    "sound",
    "straightforward",
    "strong",
    "succeed",
    "success",
    "superb",
    "support",
    "surprising",
    "swift",
    "thorough",
    "tidy",
    "transparent",
    "trust",
    "useful",
    "valuable",
    "versatile",
    "viable",
    "well",
    "wise",
    "wonderful",
    "worthy",
];

/// The negative half of the sentiment lexicon.
const NEGATIVE_WORDS: &[&str] = &[
    "abnormal",
    "abrupt",
    "absurd",
    "accident",
    "adverse",
    "afraid",
    "aggressive",
    "alarm",
    "angry",
    "annoy",
    "anxious",
    "argue",
    "awful",
    "bad",
    "boring",
    "broken",
    "burden",
    "careless",
    "chaos",
    "clumsy",
    "collapse",
    "complain",
    "concern",
    "confus",
    "corrupt",
    "crash",
    "crazy",
    "critical",
    "cruel",
    "damage",
    "danger",
    "dead",
    "deadly",
    "deceive",
    "defeat",
    "defect",
    "delay",
    "deny",
    "difficult",
    "dirty",
    "disagree",
    "disappoint",
    "disaster",
    "dislike",
    "disorder",
    "distort",
    "doubt",
    "dull",
    "dying",
    "error",
    "fail",
    "failure",
    "fault",
    "fear",
    "flaw",
    "forbid",
    "fraud",
    "frustrate",
    "garbage",
    "harm",
    "hate",
    "hazard",
    "hurt",
    "illegal",
    "impossible",
    "inadequate",
    "incompetent",
    "inconsistent",
    "ineffective",
    "inferior",
    "insufficient",
    "invalid",
    "irrelevant",
    "lack",
    "lazy",
    "lose",
    "mess",
    "mistake",
    "negative",
    "nonsense",
    "obstacle",
    "obsolete",
    "pain",
    "poor",
    "problem",
    "prohibit",
    "refuse",
    "reject",
    "risk",
    "rude",
    "sad",
    "scare",
    "severe",
    "shame",
    "shock",
    "slow",
    "sorry",
    "stress",
    "stuck",
    "suffer",
    "suspicious",
    "terrible",
    "threat",
    "trouble",
    "ugly",
    "unable",
    "unacceptable",
    "uncertain",
    "unclear",
    "unfair",
    "unhappy",
    "unknown",
    "unpleasant",
    "unreliable",
    "unsafe",
    "unstable",
    "useless",
    "vague",
    "weak",
    "worry",
    "wrong",
];

// ── Word helpers ───────────────────────────────────────────────────────

/// The positive lexicon, as a set.
fn positive_words() -> &'static HashSet<&'static str> {
    static WORDS: OnceLock<HashSet<&'static str>> = OnceLock::new();
    WORDS.get_or_init(|| POSITIVE_WORDS.iter().copied().collect())
}

/// The negative lexicon, as a set.
fn negative_words() -> &'static HashSet<&'static str> {
    static WORDS: OnceLock<HashSet<&'static str>> = OnceLock::new();
    WORDS.get_or_init(|| NEGATIVE_WORDS.iter().copied().collect())
}

/// The negators, as a set.
fn negators() -> &'static HashSet<&'static str> {
    static WORDS: OnceLock<HashSet<&'static str>> = OnceLock::new();
    WORDS.get_or_init(|| NEGATORS.iter().copied().collect())
}

/// The title words that carry no topic.
fn title_stopwords() -> &'static HashSet<&'static str> {
    static WORDS: OnceLock<HashSet<&'static str>> = OnceLock::new();
    WORDS.get_or_init(|| TITLE_STOPWORDS.iter().copied().collect())
}

/// The lower-cased words of a text, in order.
///
/// Apostrophes stay inside words, so "isn't" is one word and can be a
/// negator. Everything else that is not a letter or a digit is a boundary.
fn words_of(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric() && c != '\'' && c != '\u{2019}')
        .map(|word| {
            word.trim_matches(|c: char| c == '\'' || c == '\u{2019}')
                .to_lowercase()
        })
        .filter(|word| !word.is_empty())
        .collect()
}

/// Whether a phrase appears in a text as whole words.
///
/// "may" must not match "maybe", and "as shown in" must not match "as shown
/// inside" — the markers are words, not substrings.
fn contains_phrase(haystack: &str, needle: &str) -> bool {
    let mut start = 0usize;
    while let Some(offset) = haystack[start..].find(needle) {
        let found = start + offset;
        let before = haystack[..found].chars().next_back();
        let after = haystack[found + needle.len()..].chars().next();
        // `is_none_or` is newer than this crate's MSRV, so the boundary is
        // spelled the long way.
        let bounded_before = !before.is_some_and(|c| c.is_alphanumeric());
        let bounded_after = !after.is_some_and(|c| c.is_alphanumeric());
        if bounded_before && bounded_after {
            return true;
        }
        start = found + 1;
        if start >= haystack.len() {
            break;
        }
    }
    false
}

/// The pattern for a reference year.
fn year_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"\b(1[89]\d\d|20\d\d)\b")
            .expect("the year pattern is a valid regular expression")
    })
}

/// The pattern for a parenthesised year.
fn parenthesised_year_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"\((1[89]\d\d|20\d\d)\)")
            .expect("the parenthesised year pattern is a valid regular expression")
    })
}

/// The pattern for a surname, a comma and an initial: `Smith, J.`
fn comma_initial_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r",\s*[A-Z]\.").expect("the comma-initial pattern is a valid regular expression")
    })
}

/// The pattern for an initial and a surname: `J. Smith`
fn initial_surname_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"(?:^|\s)[A-Z]\.\s+[A-Z][a-z]")
            .expect("the initial-surname pattern is a valid regular expression")
    })
}

/// The pattern for a numbered heading: `1.`, `2.1`, `3.1.4`
fn numbered_section_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"^\d{1,3}(?:\.\d{1,3}){0,3}\.?\s+\S")
            .expect("the numbered-section pattern is a valid regular expression")
    })
}

/// The pattern for a figure caption.
fn figure_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"(?i)^\s*fig(?:ure|\.)?\s*\d+")
            .expect("the figure pattern is a valid regular expression")
    })
}

/// The pattern for a table caption.
fn table_caption_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"(?i)^\s*table\s+\d+").expect("the table pattern is a valid regular expression")
    })
}

/// The pattern for a reference section heading.
fn references_heading_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"(?i)^\s*(references|bibliography|works cited|literature cited)\s*:?\s*$")
            .expect("the references-heading pattern is a valid regular expression")
    })
}

// ── The document's metadata ────────────────────────────────────────────

/// The document's title, author and tags, or `None` when the row is gone.
///
/// An orphaned index entry — a document deleted without re-indexing — must
/// not fail an analysis, so a missing row is `None` rather than an error.
fn document_facts(
    db: &Database,
    document_id: &str,
) -> AppResult<Option<(String, String, Vec<String>)>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let row = conn
        .query_row(
            "SELECT title, author FROM documents WHERE id = ?1",
            params![document_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()?;
    let Some((title, author)) = row else {
        return Ok(None);
    };
    let mut stmt = conn.prepare(
        "SELECT t.name
         FROM document_tags dt
         JOIN tags t ON t.id = dt.tag_id
         WHERE dt.document_id = ?1
         ORDER BY t.name ASC",
    )?;
    let tags = stmt
        .query_map(params![document_id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(Some((title, author, tags)))
}

/// One collection in the library.
struct CollectionRow {
    id: String,
    name: String,
    description: String,
}

/// The library's collections, and the ones this document is already in.
fn collections_for(
    db: &Database,
    document_id: &str,
) -> AppResult<(Vec<CollectionRow>, HashSet<String>)> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT id, name, description FROM collections ORDER BY sort_order ASC, name ASC",
    )?;
    let collections = stmt
        .query_map([], |row| {
            Ok(CollectionRow {
                id: row.get(0)?,
                name: row.get(1)?,
                description: row.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<CollectionRow>>>()?;
    let mut stmt =
        conn.prepare("SELECT collection_id FROM document_collections WHERE document_id = ?1")?;
    let present = stmt
        .query_map(params![document_id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<HashSet<String>>>()?;
    Ok((collections, present))
}

// ── Related concepts ───────────────────────────────────────────────────

/// The terms worth looking for co-occurrence in.
///
/// A term on a single page has no co-occurrence to speak of: there is
/// nothing to travel with it. The pool is the most characteristic terms of
/// the document, so a common word does not crowd out a technical one.
fn co_occurrence_candidates(index: &insight::TermIndex) -> Vec<String> {
    let mut candidates: Vec<(&String, &f64)> = index
        .scores
        .iter()
        .filter(|(term, _)| index.doc_freq.get(*term).copied().unwrap_or(0) >= 2)
        .collect();
    candidates.sort_by(|a, b| b.1.total_cmp(a.1).then_with(|| a.0.cmp(b.0)));
    candidates
        .into_iter()
        .take(RELATED_CANDIDATE_POOL)
        .map(|(term, _)| term.clone())
        .collect()
}

/// The terms that travel with `term`, and the pages they share.
///
/// The weight is the Jaccard index of the two page sets: the pages they
/// share over the pages either of them appears on.
fn partners_of(
    index: &insight::TermIndex,
    term: &str,
    candidates: &[String],
) -> Vec<(String, f64, Vec<i64>)> {
    let Some(term_pages) = index.pages.get(term) else {
        return Vec::new();
    };
    let term_set: HashSet<i32> = term_pages.iter().copied().collect();
    let mut partners: Vec<(String, f64, Vec<i64>)> = Vec::new();
    for other in candidates {
        if other == term {
            continue;
        }
        let Some(other_pages) = index.pages.get(other) else {
            continue;
        };
        let shared: Vec<i64> = other_pages
            .iter()
            .copied()
            .filter(|page| term_set.contains(page))
            .map(i64::from)
            .collect();
        if shared.is_empty() {
            continue;
        }
        let union = term_set.len() + other_pages.len() - shared.len();
        if union == 0 {
            continue;
        }
        let weight = shared.len() as f64 / union as f64;
        partners.push((other.clone(), weight, shared));
    }
    partners.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    partners
}

/// The terms that appear together in the document, and the pages they share.
///
/// A **co-occurrence** reading, not a semantic one: nothing here knows what a
/// word means, only which pages it is on. The panel says so, because "related
/// concepts" on its own would promise more than a word list can deliver.
pub fn related_concepts(
    db: &Database,
    document_id: &str,
    limit: usize,
) -> AppResult<Insight<Vec<RelatedConcept>>> {
    let pages = insight::page_texts(db, document_id)?;
    if pages.is_empty() {
        return Ok(Insight::NoText);
    }
    let index = insight::build_term_index(&pages);
    let candidates = co_occurrence_candidates(&index);

    let mut concepts: Vec<RelatedConcept> = Vec::new();
    for term in &candidates {
        let partners = partners_of(&index, term, &candidates);
        if partners.is_empty() {
            continue;
        }
        let related: Vec<(String, f64)> = partners
            .iter()
            .take(RELATED_PER_TERM)
            .map(|(other, weight, _)| (other.clone(), *weight))
            .collect();
        // The pages the term shares with its closest partner: the reader wants
        // to see where the two travel together.
        let shared_pages = partners[0].2.clone();
        concepts.push(RelatedConcept {
            term: term.clone(),
            related,
            pages: shared_pages,
        });
    }
    // Ranked by the closest partnership, then alphabetically, so the order
    // never depends on the hash map's iteration order.
    concepts.sort_by(|a, b| {
        let best = |concept: &RelatedConcept| concept.related.first().map(|p| p.1).unwrap_or(0.0);
        best(b)
            .total_cmp(&best(a))
            .then_with(|| a.term.cmp(&b.term))
    });
    concepts.truncate(limit);
    Ok(Insight::Analysed { value: concepts })
}

// ── Suggested collections ──────────────────────────────────────────────

/// The collections the document could be filed under, and the rule for each.
///
/// The rules are tried in a fixed order — author, then tag, then title, then
/// description — and the first one that fires gives the reason. One reason
/// per suggestion: the reader is being told *why*, and a list of four
/// reasons would be a list of four rules to disbelieve.
pub fn suggest_collections(
    db: &Database,
    document_id: &str,
) -> AppResult<Insight<Vec<CollectionSuggestion>>> {
    let Some((title, author, tags)) = document_facts(db, document_id)? else {
        return Ok(Insight::NoText);
    };
    let (collections, already_in) = collections_for(db, document_id)?;

    // The surname as the reader wrote it, and the same surname folded down
    // for matching: the reason quotes the name, and the match does not care.
    let author_surname_display = author
        .split_whitespace()
        .last()
        .unwrap_or_default()
        .trim_matches(|c: char| !c.is_alphanumeric())
        .to_string();
    let author_surname = author_surname_display.to_lowercase();
    let tag_words: Vec<String> = tags.iter().flat_map(|tag| words_of(tag)).collect();
    let title_words: Vec<String> = title
        .split_whitespace()
        .map(|word| {
            word.trim_matches(|c: char| !c.is_alphanumeric())
                .to_lowercase()
        })
        .filter(|word| {
            word.chars().count() >= 4
                && word.chars().any(char::is_alphabetic)
                && !title_stopwords().contains(word.as_str())
        })
        .collect();

    let mut value: Vec<CollectionSuggestion> = Vec::new();
    for collection in &collections {
        if already_in.contains(&collection.id) {
            continue;
        }
        let collection_words = words_of(&collection.name);
        let description_words = words_of(&collection.description);

        if !author_surname.is_empty()
            && author_surname.chars().count() >= 3
            && collection_words.contains(&author_surname)
        {
            value.push(CollectionSuggestion {
                name: collection.name.clone(),
                reason: format!(
                    "The author \"{author_surname_display}\" appears in the collection name."
                ),
            });
            continue;
        }
        if let Some(tag) = tag_words.iter().find(|tag| collection_words.contains(tag)) {
            value.push(CollectionSuggestion {
                name: collection.name.clone(),
                reason: format!("The document's tag \"{tag}\" appears in the collection name."),
            });
            continue;
        }
        if let Some(word) = title_words
            .iter()
            .find(|word| collection_words.contains(word))
        {
            value.push(CollectionSuggestion {
                name: collection.name.clone(),
                reason: format!("The title's word \"{word}\" appears in the collection name."),
            });
            continue;
        }
        if let Some(word) = tag_words
            .iter()
            .chain(title_words.iter())
            .find(|word| description_words.contains(word))
        {
            value.push(CollectionSuggestion {
                name: collection.name.clone(),
                reason: format!("\"{word}\" appears in the collection's description."),
            });
        }
    }
    Ok(Insight::Analysed { value })
}

// ── Sentiment ──────────────────────────────────────────────────────────

/// How positive or negative the document reads, by a word list.
///
/// A **word list**, and the panel says so. The score is the balance of the
/// two counts — how many positive-lexicon words against how many negative
/// ones — and it says nothing about the author's opinion.
pub fn sentiment(db: &Database, document_id: &str) -> AppResult<Insight<Sentiment>> {
    let pages = insight::page_texts(db, document_id)?;
    if pages.is_empty() {
        return Ok(Insight::NoText);
    }

    let mut positive_hits = 0usize;
    let mut negative_hits = 0usize;
    for page in &pages {
        let words = words_of(&page.text);
        for (index, word) in words.iter().enumerate() {
            let polarity = if positive_words().contains(word.as_str()) {
                1i32
            } else if negative_words().contains(word.as_str()) {
                -1i32
            } else {
                continue;
            };
            // A negator within the last few words flips the polarity:
            // "not good" is not a positive sentence, and counting it as one
            // is the single most common way a word list embarrasses itself.
            let negated = words[..index]
                .iter()
                .rev()
                .take(NEGATION_WINDOW)
                .any(|previous| negators().contains(previous.as_str()));
            let effective = if negated { -polarity } else { polarity };
            if effective > 0 {
                positive_hits += 1;
            } else {
                negative_hits += 1;
            }
        }
    }

    let total = positive_hits + negative_hits;
    let score = if total == 0 {
        0.0
    } else {
        (positive_hits as f64 - negative_hits as f64) / total as f64
    };
    Ok(Insight::Analysed {
        value: Sentiment {
            score,
            positive_hits,
            negative_hits,
            method: SentimentMethod::Lexicon,
        },
    })
}

// ── Claims ─────────────────────────────────────────────────────────────

/// The sentence's marker, and what it was read as.
///
/// The claim markers are checked first, then the evidence markers, then the
/// hedges. The order is the rule: a sentence that argues is a sentence that
/// argues, whatever else it says.
fn classify_sentence(sentence: &str) -> Option<(&'static str, ClaimKind)> {
    let lower = sentence.to_lowercase();
    for marker in CLAIM_MARKERS {
        if contains_phrase(&lower, marker) {
            return Some((marker, ClaimKind::Claim));
        }
    }
    for marker in EVIDENCE_MARKERS {
        if contains_phrase(&lower, marker) {
            return Some((marker, ClaimKind::Evidence));
        }
    }
    for marker in HEDGE_MARKERS {
        if contains_phrase(&lower, marker) {
            return Some((marker, ClaimKind::Hedge));
        }
    }
    None
}

/// The sentences that argue a point, support one, or qualify one.
///
/// Each one carries the marker that decided it, so a reader who disagrees can
/// see the rule that disagreed with them.
pub fn claims(db: &Database, document_id: &str) -> AppResult<Insight<Vec<Claim>>> {
    let pages = insight::page_texts(db, document_id)?;
    if pages.is_empty() {
        return Ok(Insight::NoText);
    }
    let mut value: Vec<Claim> = Vec::new();
    for page in &pages {
        for segment in crate::tts::segment::segment(&page.text) {
            if words_of(&segment.text).len() < MIN_CLAIM_WORDS {
                continue;
            }
            let Some((marker, kind)) = classify_sentence(&segment.text) else {
                continue;
            };
            value.push(Claim {
                page_number: i64::from(page.page_number),
                text: segment.text.clone(),
                marker: marker.to_string(),
                kind,
            });
        }
    }
    Ok(Insight::Analysed { value })
}

// ── The index ──────────────────────────────────────────────────────────

/// An index of the document's terms and the pages they are on.
///
/// The terms are those that appear on **two or more** pages: a word met once
/// is not an index entry, it is a word. The list is alphabetical, because an
/// index is looked up rather than read.
pub fn auto_index(
    db: &Database,
    document_id: &str,
    limit: usize,
) -> AppResult<Insight<Vec<IndexEntry>>> {
    let pages = insight::page_texts(db, document_id)?;
    if pages.is_empty() {
        return Ok(Insight::NoText);
    }
    let index = insight::build_term_index(&pages);
    let mut entries: Vec<IndexEntry> = index
        .pages
        .iter()
        .filter(|(term, _)| index.doc_freq.get(*term).copied().unwrap_or(0) >= 2)
        .map(|(term, term_pages)| IndexEntry {
            term: term.clone(),
            pages: term_pages.iter().map(|page| i64::from(*page)).collect(),
            score: index.scores.get(term).copied().unwrap_or(0.0),
        })
        .collect();
    entries.sort_by(|a, b| a.term.cmp(&b.term));
    entries.truncate(limit);
    Ok(Insight::Analysed { value: entries })
}

// ── Citations ──────────────────────────────────────────────────────────

/// The year a reference carries, if any.
fn find_year(text: &str) -> Option<i64> {
    year_pattern()
        .captures(text)
        .and_then(|caps| caps.get(1))
        .and_then(|found| parse_year(found.as_str()))
}

/// A year, if the text is one.
fn parse_year(text: &str) -> Option<i64> {
    let trimmed = text.trim();
    if trimmed.len() != 4 || !trimmed.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let year: i64 = trimmed.parse().ok()?;
    if (1900..=2099).contains(&year) {
        Some(year)
    } else {
        None
    }
}

/// Whether a fragment names an author.
///
/// A reference's author portion is not a sentence: it is a surname with an
/// initial, or "et al.". Anything else — "the results", "our study" — is
/// prose, and prose that mentions a year is not a reference.
fn names_an_author(chunk: &str) -> bool {
    if chunk.is_empty() {
        return false;
    }
    if chunk.to_lowercase().contains("et al.") {
        return true;
    }
    comma_initial_pattern().is_match(chunk) || initial_surname_pattern().is_match(chunk)
}

/// Whether a fragment is a bare initial: `J` or `J.`
fn is_initial(fragment: &str) -> bool {
    let trimmed = fragment.trim().trim_end_matches('.');
    trimmed.len() == 1 && trimmed.chars().all(|c| c.is_ascii_alphabetic())
}

/// The author names in a chunk.
///
/// The names keep the shape the reference gave them — "Smith, J." stays
/// "Smith, J." — because a name mangled into "Smith" and "J." is a name the
/// reader cannot use.
fn parse_authors(chunk: &str) -> Vec<String> {
    let normalised = chunk.replace('&', ",").replace(" and ", ", ");
    let mut out: Vec<String> = Vec::new();
    for part in normalised
        .split(',')
        .map(str::trim)
        .filter(|part| !part.is_empty())
    {
        if is_initial(part) {
            if let Some(last) = out.last_mut() {
                last.push_str(", ");
                last.push_str(part);
                continue;
            }
        }
        out.push(part.to_string());
    }
    out
}

/// Where a sentence ends: the first full stop followed by a space or by the
/// end of the text.
///
/// A full stop inside a word — `U.S.A`, `3.14` — is not a sentence end, so
/// the full stop has to be followed by a space to count.
fn sentence_end(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    for (index, byte) in bytes.iter().enumerate() {
        if *byte != b'.' {
            continue;
        }
        match bytes.get(index + 1) {
            None => return Some(index),
            Some(next) if next.is_ascii_whitespace() => return Some(index),
            Some(_) => {}
        }
    }
    None
}

/// The text up to the first sentence end — the period included — and the rest.
fn split_at_first_sentence_end(text: &str) -> (&str, &str) {
    match sentence_end(text) {
        Some(end) => (&text[..=end], &text[end + 1..]),
        None => (text, ""),
    }
}

/// The first sentence of a text, without its final full stop.
fn first_sentence(text: &str) -> Option<String> {
    let trimmed = text.trim().trim_start_matches(['.', ',', ':', ';']).trim();
    if trimmed.is_empty() {
        return None;
    }
    let end = sentence_end(trimmed).unwrap_or(trimmed.len());
    let cleaned = trimmed[..end].trim();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned.to_string())
    }
}

/// A leading `(2020)` and the punctuation after it, removed.
fn strip_leading_year(text: &str) -> &str {
    let trimmed = text.trim_start();
    if !trimmed.starts_with('(') {
        return text;
    }
    let Some(close) = trimmed.find(')') else {
        return text;
    };
    if parse_year(&trimmed[1..close]).is_none() {
        return text;
    }
    trimmed[close + 1..].trim_start_matches(['.', ',', ':', ';', ' ', '\t'])
}

/// The surname of an author name.
fn surname_of(author: &str) -> String {
    let head = match author.to_lowercase().find("et al.") {
        Some(end) => &author[..end],
        None => author,
    };
    let before_comma = head.split(',').next().unwrap_or(head);
    before_comma
        .split_whitespace()
        .last()
        .unwrap_or_default()
        .trim_matches(|c: char| !c.is_alphanumeric())
        .to_lowercase()
}

/// A stable key for a citation.
fn citation_key(authors: &[String], year: Option<i64>, number: Option<&str>) -> String {
    let surname = authors
        .first()
        .map(|author| surname_of(author))
        .unwrap_or_default();
    let stem = if surname.is_empty() {
        match number {
            Some(number) => format!("ref{number}"),
            None => "unknown".to_string(),
        }
    } else {
        surname
    };
    let year_text = match year {
        Some(year) => year.to_string(),
        None => "nodate".to_string(),
    };
    format!("{stem}{year_text}")
}

/// The reference in a numbered style: `[12] Smith, J. A title. Publisher, 2020.`
fn parse_numbered_reference(raw: &str, page_number: i64) -> Option<Citation> {
    let rest = raw.strip_prefix('[')?;
    let close = rest.find(']')?;
    let number = rest[..close].trim();
    if number.is_empty() || !number.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let body = strip_leading_year(rest[close + 1..].trim());
    if body.is_empty() {
        return None;
    }
    let (author_chunk, remainder) = split_at_first_sentence_end(body);
    let authors = parse_authors(author_chunk);
    // A numbered reference may still carry its year in brackets after the
    // authors: `[3] Doe, A. (2018). A title.` The year is not the title.
    let title = first_sentence(strip_leading_year(remainder));
    let year = find_year(raw);
    Some(Citation {
        key: citation_key(&authors, year, Some(number)),
        authors,
        year,
        title,
        raw: raw.to_string(),
        page_number,
    })
}

/// The reference in an author-year style: `Smith, J. (2020). A title.`
fn parse_author_year_reference(raw: &str, page_number: i64) -> Option<Citation> {
    let caps = parenthesised_year_pattern().captures(raw)?;
    let whole = caps.get(0)?;
    let year = caps.get(1).and_then(|found| parse_year(found.as_str()))?;
    let author_chunk = raw[..whole.start()].trim();
    if !names_an_author(author_chunk) {
        return None;
    }
    let authors = parse_authors(author_chunk);
    let title = first_sentence(&raw[whole.end()..]);
    Some(Citation {
        key: citation_key(&authors, Some(year), None),
        authors,
        year: Some(year),
        title,
        raw: raw.to_string(),
        page_number,
    })
}

/// The reference in a line, if the line is one.
fn parse_reference(raw: &str, page_number: i64) -> Option<Citation> {
    parse_numbered_reference(raw, page_number)
        .or_else(|| parse_author_year_reference(raw, page_number))
}

/// The references a document's pages carry.
///
/// A line is a reference when it carries a **citation marker** — a numbered
/// `[12]` at the start, or a year in parentheses — *and* its author portion
/// names an author. A paragraph that mentions 1999 is not a reference, and a
/// document with no markers at all yields no citations rather than a guess.
fn citations_from_pages(pages: &[insight::PageText]) -> Vec<Citation> {
    let mut out: Vec<Citation> = Vec::new();
    for page in pages {
        for line in page.text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if words_of(trimmed).len() > MAX_REFERENCE_WORDS {
                continue;
            }
            let Some(mut citation) = parse_reference(trimmed, i64::from(page.page_number)) else {
                continue;
            };
            // A key that has been used already gets a suffix, so the entries
            // can be cited by key without two of them colliding.
            let mut key = citation.key.clone();
            let mut suffix = 2usize;
            while out.iter().any(|existing| existing.key == key) {
                key = format!("{}-{}", citation.key, suffix);
                suffix += 1;
            }
            citation.key = key;
            out.push(citation);
            if out.len() >= MAX_CITATIONS {
                return out;
            }
        }
    }
    out
}

/// The references the document cites, parsed out of its text.
pub fn extract_citations(db: &Database, document_id: &str) -> AppResult<Insight<Vec<Citation>>> {
    let pages = insight::page_texts(db, document_id)?;
    if pages.is_empty() {
        return Ok(Insight::NoText);
    }
    Ok(Insight::Analysed {
        value: citations_from_pages(&pages),
    })
}

// ── Citation formats ───────────────────────────────────────────────────

/// A field with its control characters removed and its whitespace collapsed.
///
/// The fields come from a document, and a document can carry anything.
fn sanitise(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<&str>>()
        .join(" ")
}

/// A field safe to put inside a BibTeX entry.
fn sanitise_bibtex(text: &str) -> String {
    sanitise(text).replace('{', "\\{").replace('}', "\\}")
}

/// The authors, as BibTeX wants them: `Smith, J. and Doe, A.`
fn bibtex_authors(authors: &[String]) -> String {
    authors
        .iter()
        .map(|author| sanitise_bibtex(author))
        .collect::<Vec<String>>()
        .join(" and ")
}

/// The authors, as APA wants them: `Smith, J., & Doe, A.`
fn apa_authors(authors: &[String]) -> String {
    let names: Vec<String> = authors.iter().map(|author| sanitise(author)).collect();
    match names.len() {
        0 => String::new(),
        1 => names[0].clone(),
        2 => format!("{}, & {}", names[0], names[1]),
        _ => {
            let (last, rest) = names.split_last().expect("the length is at least one");
            format!("{}, & {}", rest.join(", "), last)
        }
    }
}

/// The authors, as MLA wants them: `Smith, J., and Doe, A.`
fn mla_authors(authors: &[String]) -> String {
    let names: Vec<String> = authors.iter().map(|author| sanitise(author)).collect();
    match names.len() {
        0 => String::new(),
        1 => names[0].clone(),
        2 => format!("{}, and {}", names[0], names[1]),
        _ => {
            let (last, rest) = names.split_last().expect("the length is at least one");
            format!("{}, and {}", rest.join(", "), last)
        }
    }
}

/// One citation, written in one style.
fn format_citation(citation: &Citation, style: CitationStyle) -> String {
    match style {
        CitationStyle::Bibtex => {
            let mut entry = format!("@article{{{},\n", sanitise(&citation.key));
            let authors = bibtex_authors(&citation.authors);
            if !authors.is_empty() {
                entry.push_str(&format!("  author = {{{authors}}},\n"));
            }
            if let Some(title) = citation.title.as_ref().map(|t| sanitise_bibtex(t)) {
                if !title.is_empty() {
                    entry.push_str(&format!("  title = {{{title}}},\n"));
                }
            }
            if let Some(year) = citation.year {
                entry.push_str(&format!("  year = {{{year}}},\n"));
            }
            entry.push('}');
            entry
        }
        CitationStyle::Apa => {
            let authors = apa_authors(&citation.authors);
            let year = match citation.year {
                Some(year) => year.to_string(),
                None => "n.d.".to_string(),
            };
            let title = citation
                .title
                .as_ref()
                .map(|title| sanitise(title))
                .filter(|title| !title.is_empty());
            let mut out = String::new();
            if !authors.is_empty() {
                out.push_str(&authors);
                // The author's name usually ends in a full stop already — "J."
                // — and a second one reads as a typo.
                if !authors.ends_with('.') {
                    out.push('.');
                }
                out.push(' ');
            }
            out.push_str(&format!("({year}). "));
            if let Some(title) = title {
                out.push_str(&title);
                if !title.ends_with('.') {
                    out.push('.');
                }
            }
            out.trim_end().to_string()
        }
        CitationStyle::Mla => {
            let authors = mla_authors(&citation.authors);
            let title = citation
                .title
                .as_ref()
                .map(|title| sanitise(title))
                .filter(|title| !title.is_empty());
            let mut out = String::new();
            if !authors.is_empty() {
                out.push_str(&authors);
                if !authors.ends_with('.') {
                    out.push('.');
                }
                out.push(' ');
            }
            if let Some(title) = title {
                out.push_str(&format!("\"{title}\" "));
            }
            if let Some(year) = citation.year {
                out.push_str(&format!("{year}."));
            }
            out.trim_end().to_string()
        }
    }
}

/// The citations, written in one style.
///
/// A pure function of its input: the same citations in the same style always
/// produce the same strings, whatever order they arrive in.
pub fn convert_citations(citations: &[Citation], style: CitationStyle) -> AppResult<Vec<String>> {
    Ok(citations
        .iter()
        .map(|citation| format_citation(citation, style))
        .collect())
}

// ── The paper checklist ────────────────────────────────────────────────

/// What a research paper is expected to have, and whether this one has it.
///
/// A **structural checklist**, not a review: it reports what is there, never
/// whether the work is good. "Weaknesses" would need a reader with judgement;
/// this has a rule.
pub fn paper_checklist(db: &Database, document_id: &str) -> AppResult<Insight<Vec<PaperCheck>>> {
    let pages = insight::page_texts(db, document_id)?;
    if pages.is_empty() {
        return Ok(Insight::NoText);
    }

    let mut abstract_page: Option<i64> = None;
    let mut sections = 0usize;
    let mut figures = 0usize;
    let mut tables = 0usize;
    let mut has_references_heading = false;
    let mut words = 0usize;

    for page in &pages {
        words += words_of(&page.text).len();
        for line in page.text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let lower = trimmed.to_lowercase();
            if abstract_page.is_none() && is_abstract_heading(&lower) {
                abstract_page = Some(i64::from(page.page_number));
            }
            if numbered_section_pattern().is_match(trimmed) {
                sections += 1;
            }
            if figure_pattern().is_match(trimmed) {
                figures += 1;
            }
            if table_caption_pattern().is_match(trimmed) {
                tables += 1;
            }
            if references_heading_pattern().is_match(trimmed) {
                has_references_heading = true;
            }
        }
    }

    let citations = citations_from_pages(&pages);
    let references = citations.len();
    let page_count = pages.len();

    let mut value: Vec<PaperCheck> = Vec::new();

    value.push(PaperCheck {
        id: "abstract".to_string(),
        label: "Abstract".to_string(),
        present: abstract_page.is_some(),
        detail: match abstract_page {
            Some(page) => format!("An abstract heading is on page {page}."),
            None => format!("No abstract heading was found in {page_count} pages."),
        },
    });

    value.push(PaperCheck {
        id: "sections".to_string(),
        label: format!("Sections (at least {PAPER_MIN_SECTIONS})"),
        present: sections >= PAPER_MIN_SECTIONS,
        detail: format!("{sections} numbered sections."),
    });

    value.push(PaperCheck {
        id: "figures".to_string(),
        label: "Figures (at least 1)".to_string(),
        present: figures >= 1,
        detail: format!("{figures} figure captions."),
    });

    value.push(PaperCheck {
        id: "tables".to_string(),
        label: "Tables (at least 1)".to_string(),
        present: tables >= 1,
        detail: format!("{tables} table captions."),
    });

    value.push(PaperCheck {
        id: "references".to_string(),
        label: "References (at least 1)".to_string(),
        present: references >= 1 || has_references_heading,
        detail: if references >= 1 {
            format!("{references} references were parsed from the text.")
        } else if has_references_heading {
            "A references heading was found, but no reference could be parsed from it.".to_string()
        } else {
            "No references section and no parsed reference were found.".to_string()
        },
    });

    value.push(PaperCheck {
        id: "word_count".to_string(),
        label: format!("Word count (at least {PAPER_MIN_WORDS})"),
        present: words >= PAPER_MIN_WORDS,
        detail: format!("{words} words."),
    });

    Ok(Insight::Analysed { value })
}

/// Whether a line is an abstract heading.
fn is_abstract_heading(lower: &str) -> bool {
    let Some(rest) = lower.strip_prefix("abstract") else {
        return false;
    };
    // "Abstract" on its own, or "Abstract —", but not "Abstractness" and not
    // a sentence that happens to begin with the word.
    rest.is_empty()
        || rest.starts_with(':')
        || rest.starts_with('.')
        || rest.starts_with('-')
        || rest.starts_with('\u{2014}')
}

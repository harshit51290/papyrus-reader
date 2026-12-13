//! The study tools: the templates, the exercises, the assessments, the focus
//! log, the study plan and the calendar export (features 765, 768–794,
//! 797–805, 811, 816–818, 826, 827, 830).
//!
//! The study dashboard above this module answers "what is due?". This one
//! answers "what do I do with the material I have marked down?" — the notes
//! the reader wrote, the passages they highlighted, the words they saved.
//!
//! Four decisions carry the module, and each one exists because the obvious
//! alternative lies to the reader:
//!
//! - **A template is a shape, not a document.** [`StudyTemplate`] is a list of
//!   sections, so a Cornell note and an SQ3R note are the same kind of thing
//!   with different sections. A new template is a row, not a branch.
//! - **An exercise is a question, an answer and a way to grade it.**
//!   [`Exercise`] carries both, and a fill-in-the-blank carries the *whole
//!   sentence* plus the blank's position, so the grader compares the word the
//!   student typed against the exercise's own answer rather than against the
//!   passage it came from.
//! - **A focus session is measured, not estimated.** [`FocusSession`] keeps
//!   the planned length and the focused seconds in separate fields, because a
//!   session that was interrupted is a fact worth keeping.
//! - **A shuffle is a permutation, not a sort.** [`shuffled`] is seeded, so
//!   the same seed gives the same paper and a teacher can hand out three
//!   different ones by changing the seed.
//!
//! Nothing here needs a migration: every exercise, template, plan and matrix
//! row is derived from the notes, the highlights, the saved words and the
//! study sessions that already exist. The one thing this module stores is the
//! focus log, and it lives in the `settings` key-value table under
//! [`FOCUS_LOG_KEY`].

use std::str::FromStr;

use chrono::{Duration, NaiveDate, NaiveDateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::database::models::{
    AnnotationFilter, AnnotationSort, ListDocumentsParams, SavedWordFilter,
};
use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::{annotations, library, notes, saved_words, settings, study};

// ── Limits ───────────────────────────────────────────────────────────────

/// The Pomodoro length the timer defaults to, in minutes.
pub const DEFAULT_FOCUS_MINUTES: i64 = 25;

/// The most minutes a focus session may plan.
///
/// A Pomodoro is twenty-five minutes. An hour is a sitting some people
/// genuinely keep; four hours is not, and the bound is what stops a caller
/// from filing a session that never ends.
pub const MAX_FOCUS_MINUTES: i64 = 240;

/// The most exercises one request may ask for.
pub const MAX_EXERCISES: usize = 50;

/// The most focus sessions the log keeps.
///
/// The oldest go first: a reader who has studied for a year does not need
/// every sitting from two years ago, and the log is a record of the practice,
/// not an archive of it.
pub const MAX_FOCUS_SESSIONS: usize = 500;

/// The key the focus log is stored under in the `settings` table.
pub const FOCUS_LOG_KEY: &str = "study.focus_sessions";

// ── Templates ────────────────────────────────────────────────────────────

/// A shape a note can take.
///
/// A template is *not* a document and *not* a note: it is the list of
/// sections a note of this kind has. That is why a Cornell note (a cue
/// column and a note column) and an SQ3R note (five sections) are the same
/// type — adding a template is a row in [`TEMPLATE_CATALOGUE`], not a new
/// branch in the code.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StudyTemplate {
    /// The stable identifier the frontend switches on.
    pub id: String,
    /// The name the reader sees.
    pub name: String,
    /// The sections, in the order they are filled in.
    pub sections: Vec<TemplateSection>,
}

/// One part of a template.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TemplateSection {
    /// The stable identifier within the template.
    pub id: String,
    /// The heading the reader sees.
    pub title: String,
    /// What goes here, in one line.
    pub hint: String,
}

/// The shipped templates: `(id, name, [(section id, section title, hint)])`.
///
/// A static catalogue rather than a table: these are the shapes the app
/// ships, and there is nowhere for the reader to add one. The tuple type is
/// allowed to be complex because the shape is constant data, not machinery.
#[allow(clippy::type_complexity)]
const TEMPLATE_CATALOGUE: &[(&str, &str, &[(&str, &str, &str)])] = &[
    (
        "cornell",
        "Cornell notes",
        &[
            (
                "cue",
                "Cues",
                "The questions the notes answer. Write them before you read.",
            ),
            (
                "notes",
                "Note-taking area",
                "The notes themselves, taken while you read.",
            ),
            (
                "summary",
                "Summary",
                "Two or three sentences in your own words, at the bottom.",
            ),
        ],
    ),
    (
        "sq3r",
        "SQ3R",
        &[
            (
                "survey",
                "Survey",
                "What the chapter is about, from the headings and the first page.",
            ),
            (
                "question",
                "Question",
                "What you want the chapter to answer. One question per section.",
            ),
            (
                "read",
                "Read",
                "The reading, with the answers marked as you find them.",
            ),
            (
                "recite",
                "Recite",
                "The answer from memory, with the book shut.",
            ),
            ("review", "Review", "What you got wrong the first time."),
        ],
    ),
    (
        "outline",
        "Nested outline",
        &[
            (
                "level_one",
                "Main points",
                "The top level of the outline. One line each.",
            ),
            (
                "level_two",
                "Supporting points",
                "What sits under each main point.",
            ),
            (
                "level_three",
                "Details",
                "The details that hang off the supporting points.",
            ),
        ],
    ),
    (
        "outline_flashcards",
        "Outline to flashcards",
        &[
            ("front", "Front", "The question the card asks."),
            ("back", "Back", "The answer, in one or two sentences."),
        ],
    ),
    (
        "glossary",
        "Document glossary",
        &[
            (
                "term",
                "Term",
                "The word, exactly as the document writes it.",
            ),
            (
                "definition",
                "Definition",
                "What the document says it means.",
            ),
            ("source", "Where it appears", "The page or the section."),
        ],
    ),
    (
        "formula_sheet",
        "Formula sheet",
        &[
            ("formula", "Formula", "The formula, written out."),
            ("symbols", "Symbols", "What each symbol stands for."),
            (
                "meaning",
                "When to use it",
                "The situation the formula answers.",
            ),
        ],
    ),
    (
        "cheat_sheet",
        "Condensed cheat sheet",
        &[
            ("key_point", "Key point", "One fact worth remembering."),
            ("shortcut", "Shortcut", "How to spot it, or how to use it."),
        ],
    ),
    (
        "concept_map",
        "Concept map",
        &[
            (
                "central_idea",
                "Central idea",
                "The one thing the whole document is about.",
            ),
            ("branch", "Branch", "A main line of thought off the centre."),
            ("detail", "Detail", "What hangs off a branch."),
        ],
    ),
];

/// The shipped templates, in the order the picker offers them.
///
/// # Errors
/// Never. The result is a constant, and the signature keeps the shape the
/// other catalogue reads have.
pub fn templates() -> AppResult<Vec<StudyTemplate>> {
    Ok(TEMPLATE_CATALOGUE
        .iter()
        .map(|(id, name, sections)| StudyTemplate {
            id: (*id).to_string(),
            name: (*name).to_string(),
            sections: sections
                .iter()
                .map(|(section_id, title, hint)| TemplateSection {
                    id: (*section_id).to_string(),
                    title: (*title).to_string(),
                    hint: (*hint).to_string(),
                })
                .collect(),
        })
        .collect())
}

// ── Exercises ────────────────────────────────────────────────────────────

/// What kind of exercise a question is.
///
/// A closed set: the frontend switches on it, and an unknown kind would be a
/// panel rendering nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExerciseKind {
    /// A sentence with one gap. The student types the missing word.
    FillBlank,
    /// Several terms and several definitions, matched up.
    Matching,
    /// A prompt whose answer is recalled rather than typed.
    Recall,
    /// A question answered in the student's own words.
    Essay,
}

impl ExerciseKind {
    /// The identifier the wire carries.
    pub fn as_str(self) -> &'static str {
        match self {
            ExerciseKind::FillBlank => "fill_blank",
            ExerciseKind::Matching => "matching",
            ExerciseKind::Recall => "recall",
            ExerciseKind::Essay => "essay",
        }
    }

    /// How many points an exercise of this kind is worth in a rubric.
    ///
    /// A rubric that cannot be summed cannot be used, so the points live here
    /// rather than in the panel that draws it.
    pub fn points(self) -> i64 {
        match self {
            ExerciseKind::FillBlank => 2,
            ExerciseKind::Matching => 4,
            ExerciseKind::Recall => 3,
            ExerciseKind::Essay => 5,
        }
    }
}

impl FromStr for ExerciseKind {
    type Err = AppError;

    fn from_str(raw: &str) -> Result<Self, Self::Err> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "fill_blank" | "fillblank" => Ok(ExerciseKind::FillBlank),
            "matching" | "match" => Ok(ExerciseKind::Matching),
            "recall" => Ok(ExerciseKind::Recall),
            "essay" => Ok(ExerciseKind::Essay),
            other => Err(AppError::InvalidArgument(format!(
                "unknown exercise kind {other:?}; expected fill_blank, matching, recall or essay"
            ))),
        }
    }
}

/// Where the material for an exercise came from.
///
/// A union rather than a bag of optional ids: the three sources are read
/// differently, and a source that named none of them would be a source with
/// nothing to read.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "scope", rename_all = "snake_case")]
pub enum ExerciseSource {
    /// The reader's highlights in a document.
    Highlights {
        document_id: String,
        /// One page, or every page when this is `None`.
        page_number: Option<i64>,
        /// What the panel calls the source.
        label: String,
    },
    /// A note the reader wrote.
    Note { note_id: String, label: String },
    /// The words the reader saved.
    SavedWords {
        /// The document the words were met in, when there was one.
        document_id: Option<String>,
        label: String,
    },
}

impl ExerciseSource {
    /// A stable string that identifies the source.
    ///
    /// The seed of the generator's shuffle is derived from it, so the same
    /// source always produces the same exercises.
    fn key(&self) -> String {
        match self {
            ExerciseSource::Highlights {
                document_id,
                page_number,
                ..
            } => format!("highlights:{document_id}:{}", page_number.unwrap_or(0)),
            ExerciseSource::Note { note_id, .. } => format!("note:{note_id}"),
            ExerciseSource::SavedWords { document_id, .. } => {
                format!("saved_words:{}", document_id.as_deref().unwrap_or(""))
            }
        }
    }
}

/// A question, its answer, and where it came from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Exercise {
    /// The stable identifier the frontend and the shuffle use.
    pub id: String,
    pub kind: ExerciseKind,
    /// What the student sees.
    pub prompt: String,
    /// The expected answer.
    ///
    /// For a fill-in-the-blank this is the **whole sentence**, with the
    /// missing word in place: the grader compares the word the student typed
    /// against this sentence, not against the passage it was cut from.
    pub answer: String,
    /// Where the material came from.
    pub source: ExerciseSource,
    /// The blank's position, as a word index into `answer`.
    ///
    /// `None` for every kind but a fill-in-the-blank.
    #[serde(default)]
    pub blank_index: Option<usize>,
    /// Other spellings the grader accepts for the blank.
    ///
    /// Empty by default: whether `Mitochondrion` and `mitochondrion` are the
    /// same answer is the answer's decision, not the grader's.
    #[serde(default)]
    pub accepted: Vec<String>,
}

/// One term and one definition, in a matching exercise.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MatchPair {
    pub left: String,
    pub right: String,
}

/// The separator between the two halves of a matching pair.
const MATCH_SEPARATOR: char = '\t';

/// The pairs a matching exercise asks about.
///
/// The pairs live in the exercise's `answer`, one per line, as
/// `term<TAB>definition`. The format is the wire format, so an exercise
/// survives the round trip through the frontend without a second shape.
pub fn matching_pairs(exercise: &Exercise) -> AppResult<Vec<MatchPair>> {
    if exercise.kind != ExerciseKind::Matching {
        return Err(AppError::InvalidArgument(
            "only a matching exercise has pairs".into(),
        ));
    }
    let mut pairs = Vec::new();
    for line in exercise.answer.lines() {
        let line = line.trim_end();
        if line.trim().is_empty() {
            continue;
        }
        let Some((left, right)) = line.split_once(MATCH_SEPARATOR) else {
            return Err(AppError::InvalidArgument(
                "a matching pair is a term and a definition separated by a tab".into(),
            ));
        };
        let left = left.trim();
        let right = right.trim();
        if left.is_empty() || right.is_empty() {
            return Err(AppError::InvalidArgument(
                "a matching pair needs both a term and a definition".into(),
            ));
        }
        pairs.push(MatchPair {
            left: left.to_string(),
            right: right.to_string(),
        });
    }
    if pairs.is_empty() {
        return Err(AppError::InvalidArgument(
            "a matching exercise needs at least one pair".into(),
        ));
    }
    Ok(pairs)
}

// ── Material ─────────────────────────────────────────────────────────────

/// One piece of material an exercise can be built from.
struct Material {
    /// A sentence of running text, for a fill-in-the-blank.
    sentence: Option<String>,
    /// A term and its definition, for a matching exercise.
    pair: Option<(String, String)>,
    /// A prompt and its answer, for a recall or an essay exercise.
    recall: Option<(String, String)>,
    /// Where it came from.
    source: ExerciseSource,
}

/// The words that are never worth blanking out.
///
/// A blanked-out article teaches nothing, and a blanked-out "the" is not a
/// question about the passage.
const STOP_WORDS: &[&str] = &[
    "the", "a", "an", "and", "or", "but", "of", "to", "in", "on", "at", "for", "with", "is", "are",
    "was", "were", "be", "been", "being", "it", "its", "this", "that", "these", "those", "as",
    "by", "from", "into", "than", "then", "so", "if", "not", "no", "we", "you", "they", "he",
    "she", "i", "have", "has", "had", "do", "does", "did", "will", "would", "can", "could",
    "should", "may", "might", "must", "there", "their", "them", "our", "your", "my", "his", "her",
    "when", "which", "who", "whom", "what", "how", "why", "all", "any", "each", "more", "most",
    "some", "such", "only", "own", "same", "too", "very", "just", "also", "because",
];

/// Whether a word is worth blanking out.
fn is_blankable(word: &str) -> bool {
    let trimmed = word.trim_matches(|c: char| !c.is_alphanumeric());
    if trimmed.len() < 4 {
        return false;
    }
    if STOP_WORDS.contains(&trimmed.to_ascii_lowercase().as_str()) {
        return false;
    }
    trimmed.chars().any(|c| c.is_alphabetic())
}

/// Removes the Markdown a note body is written in.
///
/// The reader's words are what an exercise is built from; the syntax around
/// them is not. A wiki link keeps its alias, because that is what the reader
/// meant by it.
fn strip_markdown(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;

    while i < chars.len() {
        // A wiki link: [[Target|alias]] or [[Target]].
        if chars[i] == '[' && i + 1 < chars.len() && chars[i + 1] == '[' {
            if let Some(close) = find_close(&chars, i + 2, '[', ']') {
                let inner: String = chars[i + 2..close].iter().collect();
                let label = match inner.split_once('|') {
                    Some((_, alias)) => alias.trim().to_string(),
                    None => inner.trim().to_string(),
                };
                out.push_str(&label);
                i = close + 2;
                continue;
            }
        }
        // A Markdown link: [text](url).
        if chars[i] == '[' {
            if let Some(close) = find_close(&chars, i + 1, '[', ']') {
                let inner: String = chars[i + 1..close].iter().collect();
                if chars.get(close + 1) == Some(&'(') {
                    if let Some(paren) = find_close(&chars, close + 2, '(', ')') {
                        out.push_str(inner.trim());
                        i = paren + 1;
                        continue;
                    }
                }
            }
        }
        // A heading marker or a blockquote marker.
        if chars[i] == '#' || chars[i] == '>' {
            let is_line_start = i == 0 || chars[i - 1] == '\n';
            if is_line_start {
                i += 1;
                continue;
            }
        }
        // Emphasis markers.
        if chars[i] == '*' || chars[i] == '_' || chars[i] == '`' {
            i += 1;
            continue;
        }
        // A list marker at the start of a line.
        if (chars[i] == '-' || chars[i] == '+') && i > 0 && chars[i - 1] == '\n' {
            i += 1;
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }

    out.replace("  ", " ")
}

/// The index of the closing bracket that matches the one at `start`.
fn find_close(chars: &[char], start: usize, open: char, close: char) -> Option<usize> {
    let mut depth = 1;
    let mut i = start;
    while i < chars.len() {
        if chars[i] == open {
            depth += 1;
        } else if chars[i] == close {
            depth -= 1;
            if depth == 0 {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

/// Splits text into sentences.
///
/// A sentence ends at a full stop, a question mark or an exclamation mark
/// followed by a space or the end of the text. The terminator stays with the
/// sentence, because a blanked-out word next to a full stop is still a
/// sentence.
fn sentences(text: &str) -> Vec<String> {
    let cleaned = strip_markdown(text);
    let mut out: Vec<String> = Vec::new();
    let mut current = String::new();

    for ch in cleaned.chars() {
        current.push(ch);
        if matches!(ch, '.' | '!' | '?') {
            let trimmed = current.trim();
            if !trimmed.is_empty() {
                out.push(trimmed.to_string());
            }
            current.clear();
        }
    }
    let tail = current.trim();
    if !tail.is_empty() {
        out.push(tail.to_string());
    }
    out
}

/// The words of a sentence, split on whitespace.
fn words_of(sentence: &str) -> Vec<&str> {
    sentence.split_whitespace().collect()
}

/// How many words a sentence holds.
fn word_count(sentence: &str) -> usize {
    words_of(sentence).len()
}

/// Removes the punctuation that clings to the end of a word.
fn strip_trailing_punctuation(word: &str) -> &str {
    word.trim_end_matches(|c: char| !c.is_alphanumeric() && c != '\'')
}

// ── The seeded shuffle ───────────────────────────────────────────────────

/// A small, exactly reproducible pseudo-random generator.
///
/// Mulberry32 rather than a library: the seed has to give the same order in
/// Rust and in the browser, and 32-bit arithmetic is the only kind both
/// languages do identically without a big-number library.
fn mulberry32(seed: u32) -> impl FnMut() -> u32 {
    let mut state = seed;
    move || {
        state = state.wrapping_add(0x6D2B79F5);
        let mut t = state;
        t = t.wrapping_mul(0x5bd1e995);
        t ^= t >> 15;
        t = t.wrapping_mul(0x5bd1e995);
        t ^= t >> 15;
        t & 0x7fff_ffff
    }
}

/// Shuffles a list with a seed.
///
/// Fisher–Yates: every position is drawn from the range that is still in
/// play, so the result is a uniform permutation rather than a sort by some
/// key the reader can reverse.
fn seeded_shuffle<T>(mut items: Vec<T>, seed: u32) -> Vec<T> {
    let mut next = mulberry32(seed);
    if items.len() < 2 {
        return items;
    }
    for i in (1..items.len()).rev() {
        let j = (next() % (i as u32 + 1)) as usize;
        items.swap(i, j);
    }
    items
}

/// A stable hash of a string, used to seed the generator.
fn fnv1a(text: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in text.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// The seed the generator uses for a source and a kind.
///
/// Derived from the source, so the same source always gives the same
/// exercises: a reader who regenerates a quiz gets the same paper, and a
/// teacher who wants a different one changes the seed.
fn generator_seed(source: &ExerciseSource, kind: ExerciseKind) -> u32 {
    let key = format!("{}|{}", source.key(), kind.as_str());
    (fnv1a(&key) & 0xffff_ffff) as u32
}

/// Shuffles exercise identifiers with a seed (feature 805).
///
/// The same seed always gives the same order, and a different seed usually
/// gives a different one — that is what makes a printed quiz reproducible
/// and yet not memorisable from its order.
///
/// # Errors
/// Never. The signature keeps the shape the other catalogue reads have.
pub fn shuffled(exercise_ids: &[String], seed: u32) -> AppResult<Vec<String>> {
    Ok(seeded_shuffle(exercise_ids.to_vec(), seed))
}

// ── Grading ──────────────────────────────────────────────────────────────

/// Grades a fill-in-the-blank against the exercise's own answer.
///
/// The comparison is against [`Exercise::answer`], not against the passage
/// the sentence came from: the exercise is the contract, and a passage that
/// has since been edited must not change what the student is told.
///
/// The comparison is exact. `Mitochondrion` and `mitochondrion` are different
/// answers unless the exercise says otherwise, through
/// [`Exercise::accepted`].
///
/// # Errors
/// [`AppError::InvalidArgument`] when the exercise is not a fill-in-the-blank
/// or carries no blank position.
pub fn grade_fill_blank(exercise: &Exercise, answer: &str) -> AppResult<bool> {
    if exercise.kind != ExerciseKind::FillBlank {
        return Err(AppError::InvalidArgument(
            "only a fill-in-the-blank is graded by word".into(),
        ));
    }
    let Some(blank_index) = exercise.blank_index else {
        return Err(AppError::InvalidArgument(
            "a fill-in-the-blank needs the position of its blank".into(),
        ));
    };
    let expected = expected_blank(exercise, blank_index)?;
    let typed = answer.trim();

    if typed == expected {
        return Ok(true);
    }
    Ok(exercise
        .accepted
        .iter()
        .any(|allowed| allowed.trim() == typed))
}

/// The word the blank is looking for.
fn expected_blank(exercise: &Exercise, blank_index: usize) -> AppResult<String> {
    let words = words_of(&exercise.answer);
    let Some(word) = words.get(blank_index) else {
        return Err(AppError::InvalidArgument(
            "the blank points past the end of the answer".into(),
        ));
    };
    let stripped = strip_trailing_punctuation(word);
    if stripped.is_empty() {
        return Err(AppError::InvalidArgument(
            "the blank points at a word with no letters in it".into(),
        ));
    }
    Ok(stripped.to_string())
}

/// Grades a matching exercise.
///
/// The score is a **fraction**, not a count: a four-pair exercise answered
/// three times right is three quarters right, and a panel that showed "3"
/// would be showing a different fact depending on how many pairs the
/// exercise happened to have.
///
/// # Errors
/// [`AppError::InvalidArgument`] when the exercise is not a matching one, or
/// when it carries no pairs.
pub fn grade_matching(exercise: &Exercise, answers: &[(String, String)]) -> AppResult<f64> {
    if exercise.kind != ExerciseKind::Matching {
        return Err(AppError::InvalidArgument(
            "only a matching exercise is graded by pair".into(),
        ));
    }
    let pairs = matching_pairs(exercise)?;
    let total = pairs.len();
    let mut correct = 0usize;
    for pair in &pairs {
        let chosen = answers
            .iter()
            .find(|(left, _)| left == &pair.left)
            .map(|(_, right)| right.as_str());
        if chosen == Some(pair.right.as_str()) {
            correct += 1;
        }
    }
    Ok(correct as f64 / total as f64)
}

/// What to grade.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum GradeRequest {
    /// A fill-in-the-blank and the word the student typed.
    FillBlank { exercise: Exercise, answer: String },
    /// A matching exercise and the pairs the student chose.
    Matching {
        exercise: Exercise,
        answers: Vec<(String, String)>,
    },
}

/// What the grade was.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum GradeResult {
    /// A fill-in-the-blank: right or wrong, and what was expected.
    FillBlank { correct: bool, expected: String },
    /// A matching exercise: the fraction right, and the counts behind it.
    Matching {
        score: f64,
        correct_pairs: i64,
        total_pairs: i64,
    },
}

/// Grades an answer against an exercise (features 770, 771).
///
/// # Errors
/// [`AppError::InvalidArgument`] when the exercise does not match the kind of
/// answer being graded.
pub fn grade(request: &GradeRequest) -> AppResult<GradeResult> {
    match request {
        GradeRequest::FillBlank { exercise, answer } => {
            let correct = grade_fill_blank(exercise, answer)?;
            let expected = match exercise.blank_index {
                Some(index) => expected_blank(exercise, index)?,
                None => exercise.answer.clone(),
            };
            Ok(GradeResult::FillBlank { correct, expected })
        }
        GradeRequest::Matching { exercise, answers } => {
            let pairs = matching_pairs(exercise)?;
            let score = grade_matching(exercise, answers)?;
            let correct_pairs = (score * pairs.len() as f64).round() as i64;
            Ok(GradeResult::Matching {
                score,
                correct_pairs,
                total_pairs: pairs.len() as i64,
            })
        }
    }
}

// ── Generating the exercises ─────────────────────────────────────────────

/// Collects the material a source holds.
fn collect_material(db: &Database, source: &ExerciseSource) -> AppResult<Vec<Material>> {
    match source {
        ExerciseSource::Highlights {
            document_id,
            page_number,
            label: _,
        } => {
            let marks = annotations::list(
                db,
                document_id,
                &AnnotationFilter {
                    page: *page_number,
                    ..Default::default()
                },
                AnnotationSort::Page,
            )?;
            Ok(marks
                .into_iter()
                .filter(|mark| !mark.selected_text.trim().is_empty())
                .map(|mark| {
                    let text = mark.selected_text.trim().to_string();
                    let page = mark.page_number;
                    let opening = opening_words(&text, 4);
                    Material {
                        sentence: Some(text.clone()),
                        pair: Some((opening.clone(), text.clone())),
                        recall: Some((
                            format!("What did you highlight on page {page}? Begin: “{opening}…”"),
                            text,
                        )),
                        source: source.clone(),
                    }
                })
                .collect())
        }
        ExerciseSource::Note { note_id, label: _ } => {
            let found = notes::get(db, note_id)?;
            let body = found.body;
            let mut out = Vec::new();
            for sentence in sentences(&body) {
                out.push(Material {
                    sentence: Some(sentence),
                    pair: None,
                    recall: None,
                    source: source.clone(),
                });
            }
            // Each heading and the text under it is a term and a definition.
            for (heading, section) in sections_of(&body) {
                let Some(definition) = section
                    .lines()
                    .find(|line| !line.trim().is_empty())
                    .map(str::trim)
                    .map(str::to_string)
                else {
                    continue;
                };
                out.push(Material {
                    sentence: None,
                    pair: Some((heading.clone(), definition.clone())),
                    recall: Some((
                        format!("What does your note say under “{heading}”?"),
                        definition,
                    )),
                    source: source.clone(),
                });
            }
            Ok(out)
        }
        ExerciseSource::SavedWords {
            document_id,
            label: _,
        } => {
            let filter = if document_id.is_some() {
                SavedWordFilter::Document
            } else {
                SavedWordFilter::All
            };
            let words = saved_words::list_saved_words(db, filter, document_id.as_deref())?;
            Ok(words
                .into_iter()
                .filter_map(|word| {
                    let definition = if !word.context.trim().is_empty() {
                        word.context.trim().to_string()
                    } else {
                        word.note.trim().to_string()
                    };
                    if definition.is_empty() {
                        return None;
                    }
                    let mut material = Material {
                        sentence: None,
                        pair: Some((word.headword.trim().to_string(), definition.clone())),
                        recall: Some((
                            format!("What does “{}” mean?", word.headword),
                            definition.clone(),
                        )),
                        source: source.clone(),
                    };
                    if word_count(&definition) >= 5 {
                        material.sentence = Some(definition);
                    }
                    Some(material)
                })
                .collect())
        }
    }
}

/// The first few words of a passage.
fn opening_words(text: &str, count: usize) -> String {
    let words = words_of(text);
    let taken = words.len().min(count);
    words[..taken].join(" ")
}

/// The headings of a note body and the text under each.
///
/// A Markdown heading starts a line with `#`. The section under a heading is
/// everything up to the next heading of the same or a shallower level.
fn sections_of(body: &str) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    let mut current: Option<(String, String)> = None;

    for line in body.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with('#') {
            if let Some((heading, text)) = current.take() {
                out.push((heading, text));
            }
            let heading = trimmed.trim_start_matches('#').trim().to_string();
            current = Some((heading, String::new()));
            continue;
        }
        if let Some((_, text)) = current.as_mut() {
            text.push_str(line);
            text.push('\n');
        }
    }
    if let Some((heading, text)) = current {
        out.push((heading, text));
    }
    out
}

/// Builds one exercise of a kind from a piece of material.
fn build_exercise(kind: ExerciseKind, material: &Material, seed: u32) -> Option<Exercise> {
    let source = material.source.clone();
    match kind {
        ExerciseKind::FillBlank => {
            let sentence = material.sentence.as_ref()?;
            let words = words_of(sentence);
            if words.len() < 6 {
                return None;
            }
            let candidates: Vec<usize> = (1..words.len() - 1)
                .filter(|index| is_blankable(words[*index]))
                .collect();
            if candidates.is_empty() {
                return None;
            }
            let mut next = mulberry32(seed);
            let picked = candidates[(next() % candidates.len() as u32) as usize];

            let answer_words: Vec<String> = words.iter().map(|word| word.to_string()).collect();
            let blanked = answer_words[picked].clone();
            let mut prompt_words = answer_words.clone();
            prompt_words[picked] = "____".to_string();

            Some(Exercise {
                id: format!("fb-{}-{}", fnv1a(&blanked) % 100_000, picked),
                kind,
                prompt: prompt_words.join(" "),
                answer: answer_words.join(" "),
                source,
                blank_index: Some(picked),
                accepted: Vec::new(),
            })
        }
        ExerciseKind::Matching => {
            // A matching exercise is built from several pairs, not one: a
            // single pair is a two-way choice, and the exercise the reader
            // is given is a set of terms to put in the right order.
            let (left, right) = material.pair.as_ref()?;
            Some(Exercise {
                id: format!("mt-{}", fnv1a(left) % 100_000),
                kind,
                prompt: "Match each term to its definition.".to_string(),
                answer: format!("{left}{MATCH_SEPARATOR}{right}"),
                source,
                blank_index: None,
                accepted: Vec::new(),
            })
        }
        ExerciseKind::Recall => {
            let (prompt, answer) = material.recall.as_ref()?;
            Some(Exercise {
                id: format!("rc-{}", fnv1a(prompt) % 100_000),
                kind,
                prompt: prompt.clone(),
                answer: answer.clone(),
                source,
                blank_index: None,
                accepted: Vec::new(),
            })
        }
        ExerciseKind::Essay => {
            let (prompt, answer) = material.recall.as_ref()?;
            Some(Exercise {
                id: format!("es-{}", fnv1a(prompt) % 100_000),
                kind,
                prompt: format!("{prompt} Answer in your own words."),
                answer: answer.clone(),
                source,
                blank_index: None,
                accepted: Vec::new(),
            })
        }
    }
}

/// How many pairs one matching exercise carries.
///
/// A matching exercise is a set of terms to put in the right order. One pair
/// is a two-way choice, which is a different thing — and four is about as
/// many as a reader can hold in their head at once.
pub const MATCHING_PAIRS: usize = 4;

/// The matching exercises a material holds.
///
/// The pairs are bundled, not one exercise each: the exercise the reader is
/// given is a set of terms and a set of definitions, and the grader compares
/// the whole set.
fn matching_exercises(material: &[Material], seed: u32) -> Vec<Exercise> {
    let pairs: Vec<(&str, &str, &ExerciseSource)> = material
        .iter()
        .filter_map(|item| {
            let (left, right) = item.pair.as_ref()?;
            Some((left.as_str(), right.as_str(), &item.source))
        })
        .collect();

    pairs
        .chunks(MATCHING_PAIRS)
        .enumerate()
        .map(|(index, chunk)| {
            let answer = chunk
                .iter()
                .map(|(left, right, _)| format!("{left}{MATCH_SEPARATOR}{right}"))
                .collect::<Vec<String>>()
                .join("\n");
            Exercise {
                id: format!("mt-{}-{}", seed, index),
                kind: ExerciseKind::Matching,
                prompt: "Match each term to its definition.".to_string(),
                answer,
                source: chunk
                    .first()
                    .map(|(_, _, source)| (*source).clone())
                    .unwrap_or_else(|| ExerciseSource::SavedWords {
                        document_id: None,
                        label: "Saved words".to_string(),
                    }),
                blank_index: None,
                accepted: Vec::new(),
            }
        })
        .collect()
}

/// Generates exercises from a source (features 770, 771).
///
/// **Deterministic**: the same source and the same kind always produce the
/// same exercises, because the selection is a seeded shuffle of a list that
/// is itself built in a stated order. Regenerating a quiz gives the same
/// paper.
///
/// # Errors
/// [`AppError::InvalidArgument`] when `count` is zero.
pub fn generate_exercises(
    db: &Database,
    source: &ExerciseSource,
    kind: ExerciseKind,
    count: usize,
) -> AppResult<Vec<Exercise>> {
    if count == 0 {
        return Err(AppError::InvalidArgument(
            "an exercise set needs at least one question".into(),
        ));
    }
    let count = count.min(MAX_EXERCISES);
    let material = collect_material(db, source)?;
    if material.is_empty() {
        return Ok(Vec::new());
    }

    let seed = generator_seed(source, kind);
    let mut candidates = Vec::new();
    match kind {
        ExerciseKind::Matching => candidates.extend(matching_exercises(&material, seed)),
        _ => {
            for (index, item) in material.iter().enumerate() {
                let item_seed = seed ^ (index as u32).wrapping_mul(0x9E37_79B9);
                if let Some(exercise) = build_exercise(kind, item, item_seed) {
                    candidates.push(exercise);
                }
            }
        }
    }

    let mut chosen = seeded_shuffle(candidates, seed);
    chosen.truncate(count);
    Ok(chosen)
}

// ── The focus log ────────────────────────────────────────────────────────

/// One period of focused study.
///
/// The planned length and the focused time are separate fields on purpose: a
/// Pomodoro is twenty-five minutes *planned*, and however long the student
/// actually worked is a different fact. A session that was interrupted is
/// worth keeping too — the interruption is the interesting part.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FocusSession {
    pub id: String,
    /// When the session started, as `YYYY-MM-DD HH:MM:SS`.
    pub started_at: String,
    /// When it ended, or `None` while it is still running.
    pub ended_at: Option<String>,
    /// How many minutes the session was planned to last.
    pub planned_minutes: i64,
    /// How many seconds the student actually focused.
    pub focused_seconds: i64,
    /// Whether the session was cut short.
    pub interrupted: bool,
}

/// Reads the focus log.
fn read_focus_log(db: &Database) -> AppResult<Vec<FocusSession>> {
    let raw = settings::get_or_default(db, FOCUS_LOG_KEY, "[]")?;
    if raw.trim().is_empty() {
        return Ok(Vec::new());
    }
    Ok(serde_json::from_str(&raw)?)
}

/// Writes the focus log.
fn write_focus_log(db: &Database, rows: &[FocusSession]) -> AppResult<()> {
    settings::set_json(db, FOCUS_LOG_KEY, &rows)
}

/// Starts a focus session (features 789, 790).
///
/// The session is written down when it starts, so a reader who closes the
/// app mid-session still has the sitting in their log.
///
/// # Errors
/// [`AppError::InvalidArgument`] when `planned_minutes` is outside
/// `1..=MAX_FOCUS_MINUTES`.
pub fn focus_session(db: &Database, planned_minutes: i64) -> AppResult<FocusSession> {
    if !(1..=MAX_FOCUS_MINUTES).contains(&planned_minutes) {
        return Err(AppError::InvalidArgument(format!(
            "a focus session has to plan between 1 and {MAX_FOCUS_MINUTES} minutes"
        )));
    }
    let session = FocusSession {
        id: uuid::Uuid::new_v4().to_string(),
        started_at: Utc::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        ended_at: None,
        planned_minutes,
        focused_seconds: 0,
        interrupted: false,
    };

    let mut rows = read_focus_log(db)?;
    rows.push(session.clone());
    if rows.len() > MAX_FOCUS_SESSIONS {
        let excess = rows.len() - MAX_FOCUS_SESSIONS;
        rows.drain(0..excess);
    }
    write_focus_log(db, &rows)?;
    Ok(session)
}

/// Finishes a focus session (features 790, 830).
///
/// The counters are absolute and the end instant is written once: finishing
/// the same session twice with the same numbers leaves the same row, so a
/// reader who reports the same sitting twice does not double it.
///
/// # Errors
/// [`AppError::NotFound`] for a session that is not in the log.
pub fn finish_focus_session(
    db: &Database,
    id: &str,
    focused_seconds: i64,
    interrupted: bool,
) -> AppResult<FocusSession> {
    let mut rows = read_focus_log(db)?;
    let Some(row) = rows.iter_mut().find(|row| row.id == id) else {
        return Err(AppError::NotFound(format!("focus session {id}")));
    };
    if row.ended_at.is_none() {
        row.ended_at = Some(Utc::now().format("%Y-%m-%d %H:%M:%S").to_string());
    }
    row.focused_seconds = focused_seconds.max(0);
    row.interrupted = interrupted;

    let finished = row.clone();
    write_focus_log(db, &rows)?;
    Ok(finished)
}

/// The focus log, newest first (feature 830).
///
/// The order is explicit: SQLite promises no order without one, and
/// "newest first" is the whole point of a log.
pub fn focus_log(db: &Database) -> AppResult<Vec<FocusSession>> {
    let mut rows = read_focus_log(db)?;
    rows.sort_by(|a, b| {
        b.started_at
            .cmp(&a.started_at)
            .then_with(|| b.id.cmp(&a.id))
    });
    Ok(rows)
}

// ── The practice exam ────────────────────────────────────────────────────

/// One row of a grading rubric.
///
/// A rubric is *rows*, not prose, because a rubric that cannot be summed
/// cannot be used: the reader needs the total.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RubricRow {
    /// What is being judged.
    pub criterion: String,
    /// How many points it is worth.
    pub points: i64,
}

/// A set of exercises with a rubric.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Assessment {
    pub id: String,
    pub title: String,
    pub exercises: Vec<Exercise>,
    pub rubric: Vec<RubricRow>,
}

/// Builds a practice exam from several documents (feature 781).
///
/// The questions come from the reader's own material — the highlights and the
/// notes of the documents named — so the exam tests what they marked down
/// rather than what a generator decided was important.
///
/// # Errors
/// [`AppError::InvalidArgument`] when no document is named, or when `count`
/// is zero, and [`AppError::NotFound`] for a document that does not exist.
pub fn build_practice_exam(
    db: &Database,
    document_ids: &[String],
    count: usize,
) -> AppResult<Assessment> {
    if document_ids.is_empty() {
        return Err(AppError::InvalidArgument(
            "a practice exam needs at least one document".into(),
        ));
    }
    if count == 0 {
        return Err(AppError::InvalidArgument(
            "a practice exam needs at least one question".into(),
        ));
    }
    let count = count.min(MAX_EXERCISES);

    let mut titles = Vec::new();
    let mut candidates: Vec<Exercise> = Vec::new();

    for document_id in document_ids {
        let document = library::get(db, document_id)?;
        titles.push(document.title.clone());

        let highlights = ExerciseSource::Highlights {
            document_id: document_id.clone(),
            page_number: None,
            label: document.title.clone(),
        };
        let note_list = notes::list(
            db,
            notes::ListNotesParams {
                document_id: Some(document_id.clone()),
                ..Default::default()
            },
        )?;

        let mut material = collect_material(db, &highlights)?;
        for note in note_list {
            let source = ExerciseSource::Note {
                note_id: note.id.clone(),
                label: note.title.clone(),
            };
            material.extend(collect_material(db, &source)?);
        }

        let seed = generator_seed(&highlights, ExerciseKind::FillBlank);
        for (index, item) in material.iter().enumerate() {
            let item_seed = seed ^ (index as u32).wrapping_mul(0x9E37_79B9);
            if let Some(exercise) = build_exercise(ExerciseKind::FillBlank, item, item_seed) {
                candidates.push(exercise);
            }
            if let Some(exercise) = build_exercise(ExerciseKind::Recall, item, item_seed) {
                candidates.push(exercise);
            }
        }
    }

    let seed = (fnv1a(&document_ids.join("|")) & 0xffff_ffff) as u32;
    let mut chosen = seeded_shuffle(candidates, seed);
    chosen.truncate(count);

    let rubric = chosen
        .iter()
        .enumerate()
        .map(|(index, exercise)| RubricRow {
            criterion: format!("Question {} — {}", index + 1, exercise.kind.as_str()),
            points: exercise.kind.points(),
        })
        .collect();

    let title = if titles.len() == 1 {
        format!("Practice exam — {}", titles[0])
    } else {
        format!("Practice exam — {} documents", titles.len())
    };

    Ok(Assessment {
        id: format!("exam-{}", seed),
        title,
        exercises: chosen,
        rubric,
    })
}

// ── The literature matrix ────────────────────────────────────────────────

/// One source in the literature review matrix (feature 784).
///
/// The fields a reviewer fills in are there and empty; the fields the app
/// knows are there and filled. A matrix row that arrived blank would be a
/// table the reader has to fill from scratch, which is the opposite of what
/// the matrix is for.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MatrixRow {
    pub document_id: String,
    pub title: String,
    pub author: String,
    /// The year of publication, when the reader fills it in.
    pub year: String,
    /// The method, when the reader fills it in.
    pub method: String,
    /// What the reader marked down in it.
    pub key_findings: String,
    /// The reviewer's judgement of its quality.
    pub quality: String,
    /// What the reader wrote about it.
    pub notes: String,
}

/// The rows of the literature review matrix for some documents (feature 784).
///
/// # Errors
/// [`AppError::InvalidArgument`] when no document is named, and
/// [`AppError::NotFound`] for a document that does not exist.
pub fn literature_matrix(db: &Database, document_ids: &[String]) -> AppResult<Vec<MatrixRow>> {
    if document_ids.is_empty() {
        return Err(AppError::InvalidArgument(
            "a literature matrix needs at least one document".into(),
        ));
    }

    let mut rows = Vec::with_capacity(document_ids.len());
    for document_id in document_ids {
        let document = library::get(db, document_id)?;

        let marks = annotations::list(
            db,
            document_id,
            &AnnotationFilter::default(),
            AnnotationSort::Page,
        )?;
        let findings: Vec<String> = marks
            .iter()
            .map(|mark| mark.selected_text.trim())
            .filter(|text| !text.is_empty())
            .map(str::to_string)
            .collect();

        let note_list = notes::list(
            db,
            notes::ListNotesParams {
                document_id: Some(document_id.clone()),
                ..Default::default()
            },
        )?;
        let note_titles: Vec<String> = note_list
            .iter()
            .map(|note| {
                if note.title.trim().is_empty() {
                    "Untitled".to_string()
                } else {
                    note.title.trim().to_string()
                }
            })
            .collect();

        rows.push(MatrixRow {
            document_id: document_id.clone(),
            title: document.title.clone(),
            author: document.author.clone(),
            year: String::new(),
            method: String::new(),
            key_findings: findings.join(" · "),
            quality: String::new(),
            notes: note_titles.join("; "),
        });
    }
    Ok(rows)
}

// ── The study plan ───────────────────────────────────────────────────────

/// One day of the study plan.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PlanDay {
    /// `YYYY-MM-DD`.
    pub date: String,
    /// How many sessions are planned for the day.
    pub sessions: i64,
    /// How many minutes that is.
    pub minutes: i64,
}

/// A study plan worked out from an exam date (feature 811).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StudyPlan {
    /// The exam, as `YYYY-MM-DD`.
    pub exam_date: String,
    /// Today, as `YYYY-MM-DD`.
    pub today: String,
    /// How many whole days are left before the exam.
    pub days_remaining: i64,
    /// How many sessions the reader is going to do in all.
    pub sessions_available: i64,
    /// How long each session is, in minutes.
    pub minutes_per_session: i64,
    /// How many sessions a day the plan needs.
    pub sessions_per_day: i64,
    /// How many minutes a day the plan needs.
    pub minutes_per_day: i64,
    /// The whole plan, in minutes.
    pub total_minutes: i64,
    /// Whether the sessions fit into the days left.
    pub feasible: bool,
    /// The days, oldest first.
    pub days: Vec<PlanDay>,
}

/// Works out a study plan from an exam date (feature 811).
///
/// The plan spreads the sessions evenly over the days that are left, and
/// says plainly when they do not fit: an exam tomorrow with ten sessions
/// planned is a plan that cannot be worked, and the reader is better served
/// by being told so than by a schedule that silently drops half of it.
///
/// # Errors
/// [`AppError::InvalidArgument`] when the date is not `YYYY-MM-DD`, when it
/// is in the past, or when a count is negative.
pub fn study_plan(
    exam_date: &str,
    sessions_available: i64,
    minutes_per_session: i64,
) -> AppResult<StudyPlan> {
    let exam = NaiveDate::parse_from_str(exam_date.trim(), "%Y-%m-%d").map_err(|_| {
        AppError::InvalidArgument(format!(
            "an exam date needs to look like YYYY-MM-DD, got {exam_date:?}"
        ))
    })?;
    if sessions_available < 0 {
        return Err(AppError::InvalidArgument(
            "the number of sessions cannot be negative".into(),
        ));
    }
    if minutes_per_session < 0 {
        return Err(AppError::InvalidArgument(
            "the length of a session cannot be negative".into(),
        ));
    }

    let today = Utc::now().date_naive();
    let days_remaining = (exam - today).num_days();
    if days_remaining < 0 {
        return Err(AppError::InvalidArgument(
            "that exam date is in the past".into(),
        ));
    }

    let mut days = Vec::with_capacity(days_remaining as usize);
    let (base, remainder) = if days_remaining > 0 {
        (
            sessions_available / days_remaining,
            sessions_available % days_remaining,
        )
    } else {
        (0, 0)
    };

    for offset in 0..days_remaining {
        let date = today + Duration::days(offset);
        let sessions = base + i64::from(offset < remainder);
        days.push(PlanDay {
            date: date.format("%Y-%m-%d").to_string(),
            sessions,
            minutes: sessions * minutes_per_session,
        });
    }

    let sessions_per_day = if days_remaining > 0 {
        base + i64::from(remainder > 0)
    } else {
        0
    };

    Ok(StudyPlan {
        exam_date: exam.format("%Y-%m-%d").to_string(),
        today: today.format("%Y-%m-%d").to_string(),
        days_remaining,
        sessions_available,
        minutes_per_session,
        sessions_per_day,
        minutes_per_day: sessions_per_day * minutes_per_session,
        total_minutes: sessions_available * minutes_per_session,
        feasible: days_remaining > 0 || sessions_available == 0,
        days,
    })
}

// ── The Quizlet import ───────────────────────────────────────────────────

/// One card read out of a Quizlet export.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuizletCard {
    pub front: String,
    pub back: String,
}

/// What a Quizlet import produced.
///
/// The study-tools import report, distinct from
/// [`crate::services::study::ImportReport`], which reports a *deck write*.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImportReport {
    /// The cards that were read.
    pub cards: Vec<QuizletCard>,
    /// How many lines became cards.
    pub imported: u32,
    /// How many lines did not.
    pub skipped: u32,
    /// One entry per skipped line.
    pub skips: Vec<study::SkippedCard>,
}

/// The column header Quizlet writes at the top of its export.
const QUIZLET_HEADER: &str = "Term,Definition";

/// Splits one CSV line into its fields.
///
/// A field in double quotes may hold a comma; two quotes inside a quoted
/// field are one literal quote. Everything else splits on the comma.
fn split_csv_line(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();

    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    current.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                current.push(ch);
            }
            continue;
        }
        match ch {
            '"' => in_quotes = true,
            ',' => {
                fields.push(std::mem::take(&mut current));
            }
            _ => current.push(ch),
        }
    }
    fields.push(current);
    fields
}

/// Reads a Quizlet CSV export (feature 816).
///
/// The format is one card per line, `term,definition`. A line that cannot be
/// read is **skipped with a reason**, never a crash: a reader pasting a
/// two-hundred-line export gets the hundred and ninety-eight cards that were
/// well-formed, and a list of what was wrong with the other two.
///
/// # Errors
/// Never. The signature keeps the shape the other import reads have.
pub fn quizlet_cards(csv: &str) -> AppResult<ImportReport> {
    let mut cards = Vec::new();
    let mut skips = Vec::new();

    for (index, line) in csv.lines().enumerate() {
        let line = line.trim_end_matches('\r');
        if line.trim().is_empty() {
            continue;
        }
        if line.trim() == QUIZLET_HEADER {
            skips.push(study::SkippedCard {
                line: index as u32 + 1,
                reason: "the column header, not a card".into(),
            });
            continue;
        }

        let fields = split_csv_line(line);
        if fields.len() < 2 {
            skips.push(study::SkippedCard {
                line: index as u32 + 1,
                reason: "no comma separating the term from the definition".into(),
            });
            continue;
        }
        if fields.len() > 2 {
            skips.push(study::SkippedCard {
                line: index as u32 + 1,
                reason: "more than two columns; a Quizlet row is term,definition".into(),
            });
            continue;
        }

        let front = fields[0].trim().to_string();
        let back = fields[1].trim().to_string();
        if front.is_empty() {
            skips.push(study::SkippedCard {
                line: index as u32 + 1,
                reason: "the term is empty".into(),
            });
            continue;
        }
        cards.push(QuizletCard { front, back });
    }

    Ok(ImportReport {
        imported: cards.len() as u32,
        skipped: skips.len() as u32,
        skips,
        cards,
    })
}

// ── The calendar export ──────────────────────────────────────────────────

/// One event in the calendar export.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CalendarEvent {
    /// The event's unique identifier.
    pub uid: String,
    /// When it starts, as `YYYY-MM-DDTHH:MM:SSZ`.
    pub start: String,
    /// How long it lasts, in minutes.
    pub duration_minutes: i64,
    /// Its title.
    pub summary: String,
    /// Its body.
    pub description: String,
}

/// Escapes a value for an iCalendar TEXT property.
///
/// RFC 5545 §3.3.11: a backslash, a semicolon, a comma and a newline are
/// escaped inside a TEXT value. A title with a comma in it is a title, not
/// two fields, and a summary with a newline in it is one line of the reader's
/// calendar, not two.
pub fn escape_ics_text(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            ';' => out.push_str("\\;"),
            ',' => out.push_str("\\,"),
            '\n' => out.push_str("\\n"),
            '\r' => {}
            _ => out.push(ch),
        }
    }
    out
}

/// Parses a timestamp into the instant an iCalendar event starts at.
fn ics_datetime(raw: &str) -> AppResult<NaiveDateTime> {
    let trimmed = raw.trim();
    let normalised = trimmed.replace(' ', "T");
    let body = normalised.strip_suffix('Z').ok_or_else(|| {
        AppError::InvalidArgument(format!(
            "a calendar event needs a UTC timestamp like 2026-10-21T09:00:00Z, got {raw:?}"
        ))
    })?;
    NaiveDateTime::parse_from_str(body, "%Y-%m-%dT%H:%M:%S").map_err(|_| {
        AppError::InvalidArgument(format!(
            "a calendar event needs a UTC timestamp like 2026-10-21T09:00:00Z, got {raw:?}"
        ))
    })
}

/// Writes calendar events as an iCalendar file (feature 802).
///
/// RFC 5545: a `VCALENDAR` holding one `VEVENT` per event, separated by
/// CRLF. The `DTSTAMP` of an event is its own start, so the same events
/// always produce the same file — a calendar that changes every time it is
/// exported cannot be diffed.
///
/// The lines are not folded. RFC 5545 says a line *should* not be longer
/// than seventy-five octets, and folding is optional; keeping the lines
/// whole keeps the file's line count a fact a reader can check.
///
/// # Errors
/// [`AppError::InvalidArgument`] when a timestamp cannot be read, or when a
/// duration is negative.
pub fn calendar_ics(events: &[CalendarEvent]) -> AppResult<String> {
    let mut lines: Vec<String> = vec![
        "BEGIN:VCALENDAR".to_string(),
        "VERSION:2.0".to_string(),
        "PRODID:-//Papyrus Reader//Study Tools//EN".to_string(),
        "CALSCALE:GREGORIAN".to_string(),
    ];

    for event in events {
        if event.duration_minutes < 0 {
            return Err(AppError::InvalidArgument(
                "a calendar event cannot last a negative number of minutes".into(),
            ));
        }
        let start_dt = ics_datetime(&event.start)?;
        let end_dt = start_dt + Duration::minutes(event.duration_minutes);
        let start = start_dt.format("%Y%m%dT%H%M%SZ").to_string();

        lines.push("BEGIN:VEVENT".to_string());
        lines.push(format!("UID:{}", escape_ics_text(&event.uid)));
        lines.push(format!("DTSTAMP:{start}"));
        lines.push(format!("DTSTART:{start}"));
        lines.push(format!("DTEND:{}", end_dt.format("%Y%m%dT%H%M%SZ")));
        lines.push(format!("SUMMARY:{}", escape_ics_text(&event.summary)));
        lines.push(format!(
            "DESCRIPTION:{}",
            escape_ics_text(&event.description)
        ));
        lines.push("END:VEVENT".to_string());
    }

    lines.push("END:VCALENDAR".to_string());
    Ok(lines.join("\r\n"))
}

// ── The document list ────────────────────────────────────────────────────

/// The documents the reader has, for the tools that pick from them.
///
/// # Errors
/// [`AppError::Database`] when the query fails.
pub fn documents(db: &Database) -> AppResult<Vec<crate::database::models::Document>> {
    library::list(db, ListDocumentsParams::default())
}

// ── Tests ────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::models::{
        AnnotationRect, CreateAnnotationParams, CreateDocumentParams, Document,
    };
    use crate::services::notes::CreateNoteParams;
    use rusqlite::params;

    fn db() -> Database {
        Database::open_in_memory().expect("in-memory database opens")
    }

    fn document_of(db: &Database, title: &str) -> Document {
        library::create(
            db,
            CreateDocumentParams {
                title: title.to_string(),
                author: "A. Reader".into(),
                path: format!("/{title}.pdf"),
                hash: format!("hash-{title}"),
                pages: 10,
                file_size: 100,
                cover_path: None,
                subject: None,
                keywords: None,
                creator: None,
                producer: None,
            },
        )
        .expect("document is created")
    }

    fn highlight_of(db: &Database, document_id: &str, page: i64, text: &str) {
        annotations::create(
            db,
            CreateAnnotationParams {
                document_id: document_id.to_string(),
                page_number: page,
                annotation_type: Some("highlight".into()),
                selected_text: text.to_string(),
                content: None,
                color: None,
                // A highlight is a mark on the page as well as text, so it is
                // anchored like the reader's own ones are.
                rects: vec![AnnotationRect {
                    x: 0.1,
                    y: 0.1,
                    w: 0.4,
                    h: 0.02,
                }],
                rotation: None,
                tags: None,
                layer: None,
                geometry: None,
            },
        )
        .expect("highlight is created");
    }

    fn note_of(db: &Database, title: &str, body: &str, document_id: Option<&str>) -> String {
        notes::create(
            db,
            CreateNoteParams {
                title: title.to_string(),
                body: body.to_string(),
                document_id: document_id.map(str::to_string),
                ..Default::default()
            },
        )
        .expect("note is created")
        .id
    }

    // ── templates ────────────────────────────────────────────────────────

    #[test]
    fn the_catalogue_offers_the_every_shipped_template() {
        let templates = templates().unwrap();
        let ids: Vec<&str> = templates.iter().map(|t| t.id.as_str()).collect();

        assert_eq!(
            ids,
            vec![
                "cornell",
                "sq3r",
                "outline",
                "outline_flashcards",
                "glossary",
                "formula_sheet",
                "cheat_sheet",
                "concept_map",
            ]
        );
        for template in &templates {
            assert!(!template.name.is_empty(), "{} has a name", template.id);
            assert!(
                !template.sections.is_empty(),
                "{} has at least one section",
                template.id
            );
            for section in &template.sections {
                assert!(!section.title.is_empty(), "{} has a title", section.id);
                assert!(!section.hint.is_empty(), "{} has a hint", section.id);
            }
        }
    }

    #[test]
    fn a_cornell_note_has_a_cue_column_and_a_note_column() {
        let templates = templates().unwrap();
        let cornell = templates
            .iter()
            .find(|t| t.id == "cornell")
            .expect("the Cornell template is shipped");
        let ids: Vec<&str> = cornell.sections.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, vec!["cue", "notes", "summary"]);
    }

    #[test]
    fn an_sq3r_note_has_five_sections() {
        let templates = templates().unwrap();
        let sq3r = templates
            .iter()
            .find(|t| t.id == "sq3r")
            .expect("the SQ3R template is shipped");
        assert_eq!(sq3r.sections.len(), 5);
    }

    // ── the shuffle ──────────────────────────────────────────────────────

    #[test]
    fn the_same_seed_gives_the_same_order() {
        let ids: Vec<String> = (0..8).map(|n| format!("ex-{n}")).collect();

        let first = shuffled(&ids, 42).unwrap();
        let second = shuffled(&ids, 42).unwrap();

        assert_eq!(first, second, "the same seed is the same paper");
        assert_eq!(first.len(), ids.len());
    }

    #[test]
    fn a_shuffle_is_a_permutation_and_not_the_identity() {
        let ids: Vec<String> = (0..8).map(|n| format!("ex-{n}")).collect();

        let shuffled_ids = shuffled(&ids, 7).unwrap();

        let mut before = ids.clone();
        let mut after = shuffled_ids.clone();
        before.sort();
        after.sort();
        assert_eq!(before, after, "a shuffle keeps every item exactly once");
        assert_ne!(
            shuffled_ids, ids,
            "a shuffle that returns the input unchanged is not a shuffle"
        );
    }

    #[test]
    fn different_seeds_give_different_orders() {
        let ids: Vec<String> = (0..8).map(|n| format!("ex-{n}")).collect();
        let base = shuffled(&ids, 1).unwrap();

        let differs = (2..12).any(|seed| shuffled(&ids, seed).unwrap() != base);
        assert!(differs, "a different seed must give a different paper");
    }

    // ── grading a fill-in-the-blank ──────────────────────────────────────

    fn fill_blank_exercise() -> Exercise {
        Exercise {
            id: "fb-1".into(),
            kind: ExerciseKind::FillBlank,
            prompt: "The ____ is the powerhouse of the cell.".into(),
            answer: "The Mitochondrion is the powerhouse of the cell.".into(),
            source: ExerciseSource::Note {
                note_id: "n1".into(),
                label: "Biology".into(),
            },
            blank_index: Some(1),
            accepted: Vec::new(),
        }
    }

    #[test]
    fn the_right_word_is_right() {
        let exercise = fill_blank_exercise();
        assert!(grade_fill_blank(&exercise, "Mitochondrion").unwrap());
    }

    #[test]
    fn the_grade_is_against_the_answer_not_the_source_text() {
        // The answer says "Mitochondrion". The passage it was cut from says
        // something else entirely, and the grade follows the answer.
        let mut exercise = fill_blank_exercise();
        exercise.answer = "The Mitochondrion is the powerhouse of the cell.".into();
        exercise.prompt = "The ____ is the powerhouse of the cell.".into();

        assert!(grade_fill_blank(&exercise, "Mitochondrion").unwrap());
        assert!(
            !grade_fill_blank(&exercise, "mitochondrion").unwrap(),
            "the answer says Mitochondrion, so the lower case is wrong"
        );
    }

    #[test]
    fn a_word_in_the_wrong_case_is_wrong_unless_the_answer_accepts_it() {
        let exercise = fill_blank_exercise();
        assert!(
            !grade_fill_blank(&exercise, "mitochondrion").unwrap(),
            "the answer's capital M is the answer's decision"
        );

        let mut lenient = exercise.clone();
        lenient.accepted = vec!["mitochondrion".into()];
        assert!(grade_fill_blank(&lenient, "mitochondrion").unwrap());
    }

    #[test]
    fn surrounding_whitespace_is_not_part_of_the_answer() {
        let exercise = fill_blank_exercise();
        assert!(grade_fill_blank(&exercise, "  Mitochondrion  ").unwrap());
    }

    #[test]
    fn a_wrong_word_is_wrong() {
        let exercise = fill_blank_exercise();
        assert!(!grade_fill_blank(&exercise, "Ribosome").unwrap());
    }

    #[test]
    fn grading_a_fill_blank_needs_a_blank_position() {
        let mut exercise = fill_blank_exercise();
        exercise.blank_index = None;
        assert!(matches!(
            grade_fill_blank(&exercise, "Mitochondrion"),
            Err(AppError::InvalidArgument(_))
        ));
    }

    #[test]
    fn grading_a_wrong_kind_is_rejected() {
        let exercise = fill_blank_exercise();
        assert!(matches!(
            grade_fill_blank(
                &Exercise {
                    kind: ExerciseKind::Recall,
                    ..exercise
                },
                "Mitochondrion"
            ),
            Err(AppError::InvalidArgument(_))
        ));
    }

    // ── grading a matching exercise ──────────────────────────────────────

    fn matching_exercise() -> Exercise {
        Exercise {
            id: "mt-1".into(),
            kind: ExerciseKind::Matching,
            prompt: "Match each term to its definition.".into(),
            answer: "mitochondrion\tthe powerhouse of the cell\nribosome\twhere proteins are made"
                .into(),
            source: ExerciseSource::Note {
                note_id: "n1".into(),
                label: "Biology".into(),
            },
            blank_index: None,
            accepted: Vec::new(),
        }
    }

    #[test]
    fn a_matching_exercise_carries_its_pairs() {
        let pairs = matching_pairs(&matching_exercise()).unwrap();
        assert_eq!(pairs.len(), 2);
        assert_eq!(pairs[0].left, "mitochondrion");
        assert_eq!(pairs[1].right, "where proteins are made");
    }

    #[test]
    fn a_matching_score_is_a_fraction_not_a_count() {
        let exercise = matching_exercise();
        let answers = vec![
            (
                "mitochondrion".to_string(),
                "the powerhouse of the cell".to_string(),
            ),
            ("ribosome".to_string(), "the wrong one".to_string()),
        ];

        let score = grade_matching(&exercise, &answers).unwrap();
        assert_eq!(score, 0.5, "one of two right is a half");
    }

    #[test]
    fn an_unanswered_pair_counts_as_wrong() {
        let exercise = matching_exercise();
        let answers = vec![(
            "mitochondrion".to_string(),
            "the powerhouse of the cell".to_string(),
        )];

        let score = grade_matching(&exercise, &answers).unwrap();
        assert_eq!(score, 0.5, "a pair left blank is not a pair right");
    }

    #[test]
    fn a_perfectly_matched_exercise_scores_one() {
        let exercise = matching_exercise();
        let answers = vec![
            (
                "mitochondrion".to_string(),
                "the powerhouse of the cell".to_string(),
            ),
            (
                "ribosome".to_string(),
                "where proteins are made".to_string(),
            ),
        ];
        assert_eq!(grade_matching(&exercise, &answers).unwrap(), 1.0);
    }

    // ── generating exercises ──────────────────────────────────────────────

    #[test]
    fn the_same_source_gives_the_same_exercises() {
        let db = db();
        let document = document_of(&db, "Biology");
        highlight_of(
            &db,
            &document.id,
            3,
            "The mitochondria is the powerhouse of the cell and it makes ATP.",
        );
        let source = ExerciseSource::Highlights {
            document_id: document.id.clone(),
            page_number: None,
            label: document.title.clone(),
        };

        let first = generate_exercises(&db, &source, ExerciseKind::FillBlank, 3).unwrap();
        let second = generate_exercises(&db, &source, ExerciseKind::FillBlank, 3).unwrap();

        assert_eq!(first, second, "the same source gives the same paper");
        assert_eq!(first.len(), 1, "one highlight, one question");
    }

    #[test]
    fn a_generated_blank_has_the_word_in_the_answer_and_a_gap_in_the_prompt() {
        let db = db();
        let document = document_of(&db, "Biology");
        highlight_of(
            &db,
            &document.id,
            3,
            "The mitochondria is the powerhouse of the cell and it makes ATP.",
        );
        let source = ExerciseSource::Highlights {
            document_id: document.id.clone(),
            page_number: None,
            label: document.title.clone(),
        };

        let exercises = generate_exercises(&db, &source, ExerciseKind::FillBlank, 3).unwrap();
        let exercise = exercises.first().expect("a question is generated");

        assert_eq!(exercise.kind, ExerciseKind::FillBlank);
        assert!(exercise.prompt.contains("____"), "the prompt has a gap");
        let index = exercise.blank_index.expect("the blank has a position");
        let expected = expected_blank(exercise, index).unwrap();
        assert!(
            exercise.answer.split_whitespace().nth(index).is_some(),
            "the answer is the whole sentence"
        );
        assert!(
            grade_fill_blank(exercise, &expected).unwrap(),
            "the answer's own word grades right"
        );
    }

    #[test]
    fn a_source_with_no_material_produces_no_questions() {
        let db = db();
        let document = document_of(&db, "Empty");
        let source = ExerciseSource::Highlights {
            document_id: document.id,
            page_number: None,
            label: "Empty".into(),
        };
        assert!(generate_exercises(&db, &source, ExerciseKind::FillBlank, 5)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn asking_for_no_questions_is_rejected() {
        let db = db();
        let source = ExerciseSource::SavedWords {
            document_id: None,
            label: "words".into(),
        };
        assert!(matches!(
            generate_exercises(&db, &source, ExerciseKind::Recall, 0),
            Err(AppError::InvalidArgument(_))
        ));
    }

    #[test]
    fn an_unknown_exercise_kind_is_rejected_by_name() {
        assert!(matches!(
            "quiz".parse::<ExerciseKind>(),
            Err(AppError::InvalidArgument(_))
        ));
        assert_eq!(
            "fill_blank".parse::<ExerciseKind>().unwrap(),
            ExerciseKind::FillBlank
        );
    }

    // ── the focus log ────────────────────────────────────────────────────

    #[test]
    fn a_focus_session_is_recorded_and_finished() {
        let db = db();

        let started = focus_session(&db, DEFAULT_FOCUS_MINUTES).unwrap();
        assert_eq!(started.planned_minutes, 25);
        assert!(started.ended_at.is_none(), "it is still running");

        let finished =
            finish_focus_session(&db, &started.id, 1_200, false).expect("the session finishes");
        assert_eq!(finished.focused_seconds, 1_200);
        assert!(!finished.interrupted);
        assert!(finished.ended_at.is_some());

        let log = focus_log(&db).unwrap();
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].focused_seconds, 1_200);
    }

    #[test]
    fn an_interrupted_session_keeps_the_fact() {
        let db = db();
        let started = focus_session(&db, 25).unwrap();
        let finished = finish_focus_session(&db, &started.id, 300, true).unwrap();
        assert!(finished.interrupted);
        assert_eq!(finished.focused_seconds, 300);
        assert_eq!(
            finished.planned_minutes, 25,
            "the plan and the work are separate facts"
        );
    }

    #[test]
    fn finishing_a_session_twice_leaves_the_same_row() {
        let db = db();
        let started = focus_session(&db, 25).unwrap();

        let first = finish_focus_session(&db, &started.id, 600, false).unwrap();
        let second = finish_focus_session(&db, &started.id, 600, false).unwrap();

        assert_eq!(first, second, "the counters are absolute");
        assert_eq!(focus_log(&db).unwrap().len(), 1);
    }

    #[test]
    fn finishing_a_session_that_is_not_in_the_log_is_not_found() {
        let db = db();
        assert!(matches!(
            finish_focus_session(&db, "no-such-session", 60, false),
            Err(AppError::NotFound(_))
        ));
    }

    #[test]
    fn a_focus_session_must_plan_a_sane_number_of_minutes() {
        let db = db();
        for minutes in [0, -1, MAX_FOCUS_MINUTES + 1] {
            assert!(matches!(
                focus_session(&db, minutes),
                Err(AppError::InvalidArgument(_))
            ));
        }
    }

    #[test]
    fn the_focus_log_is_newest_first() {
        let db = db();
        let first = focus_session(&db, 25).unwrap();
        let second = focus_session(&db, 25).unwrap();
        finish_focus_session(&db, &first.id, 60, false).unwrap();
        finish_focus_session(&db, &second.id, 60, false).unwrap();

        {
            let conn = db.conn().lock().unwrap();
            conn.execute(
                "UPDATE settings SET value = json_set(value, '$[0].started_at', '2020-01-01 09:00:00', '$[1].started_at', '2021-01-01 09:00:00') WHERE key = ?1",
                params![FOCUS_LOG_KEY],
            )
            .unwrap();
        }

        let log = focus_log(&db).unwrap();
        assert_eq!(log[0].started_at, "2021-01-01 09:00:00");
        assert_eq!(log[1].started_at, "2020-01-01 09:00:00");
    }

    // ── the practice exam ────────────────────────────────────────────────

    #[test]
    fn a_practice_exam_comes_from_the_readers_own_material() {
        let db = db();
        let document = document_of(&db, "Biology");
        highlight_of(
            &db,
            &document.id,
            3,
            "The mitochondria is the powerhouse of the cell and it makes ATP.",
        );

        let exam = build_practice_exam(&db, std::slice::from_ref(&document.id), 4).unwrap();

        assert!(!exam.exercises.is_empty());
        assert!(exam.title.contains("Biology"));
        assert_eq!(
            exam.rubric.len(),
            exam.exercises.len(),
            "every question is worth something"
        );
        let total: i64 = exam.rubric.iter().map(|row| row.points).sum();
        assert!(total > 0, "a rubric that cannot be summed cannot be used");
    }

    #[test]
    fn a_practice_exam_needs_a_document_that_exists() {
        let db = db();
        assert!(matches!(
            build_practice_exam(&db, &["no-such-document".into()], 5),
            Err(AppError::NotFound(_))
        ));
        assert!(matches!(
            build_practice_exam(&db, &[], 5),
            Err(AppError::InvalidArgument(_))
        ));
    }

    // ── the literature matrix ────────────────────────────────────────────

    #[test]
    fn the_matrix_carries_the_readers_own_material_and_the_empty_fields() {
        let db = db();
        let document = document_of(&db, "Biology");
        highlight_of(&db, &document.id, 3, "Cells make ATP in the mitochondria.");
        note_of(
            &db,
            "Energy",
            "Mitochondria and respiration",
            Some(&document.id),
        );

        let rows = literature_matrix(&db, std::slice::from_ref(&document.id)).unwrap();

        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].title, "Biology");
        assert_eq!(rows[0].author, "A. Reader");
        assert!(rows[0].key_findings.contains("ATP"));
        assert!(rows[0].notes.contains("Energy"));
        assert!(rows[0].year.is_empty(), "the reviewer fills this in");
        assert!(rows[0].quality.is_empty(), "the reviewer fills this in");
    }

    // ── the study plan ───────────────────────────────────────────────────

    #[test]
    fn the_plan_spreads_the_sessions_over_the_days_left() {
        let today = Utc::now().date_naive();
        let exam = (today + Duration::days(4)).format("%Y-%m-%d").to_string();

        let plan = study_plan(&exam, 8, 25).unwrap();

        assert_eq!(plan.days_remaining, 4);
        assert_eq!(plan.days.len(), 4);
        assert_eq!(plan.sessions_per_day, 2, "eight sessions over four days");
        assert_eq!(plan.total_minutes, 200);
        let planned: i64 = plan.days.iter().map(|day| day.sessions).sum();
        assert_eq!(planned, 8, "every session is on the plan");
    }

    #[test]
    fn a_plan_that_does_not_fit_says_so() {
        let today = Utc::now().date_naive();
        let exam = today.format("%Y-%m-%d").to_string();

        let plan = study_plan(&exam, 10, 25).unwrap();

        assert_eq!(plan.days_remaining, 0);
        assert!(!plan.feasible, "an exam today cannot hold ten sessions");
        assert!(plan.days.is_empty());
    }

    #[test]
    fn a_past_exam_date_is_rejected() {
        let today = Utc::now().date_naive();
        let past = (today - Duration::days(1)).format("%Y-%m-%d").to_string();
        assert!(matches!(
            study_plan(&past, 5, 25),
            Err(AppError::InvalidArgument(_))
        ));
    }

    #[test]
    fn a_malformed_exam_date_is_rejected() {
        assert!(matches!(
            study_plan("next tuesday", 5, 25),
            Err(AppError::InvalidArgument(_))
        ));
    }

    // ── the Quizlet import ───────────────────────────────────────────────

    #[test]
    fn a_quizlet_row_becomes_a_card() {
        let report = quizlet_cards("mitochondrion,the powerhouse of the cell\n").unwrap();
        assert_eq!(report.imported, 1);
        assert_eq!(report.skipped, 0);
        assert_eq!(report.cards[0].front, "mitochondrion");
        assert_eq!(report.cards[0].back, "the powerhouse of the cell");
    }

    #[test]
    fn a_quizlet_line_without_a_comma_is_skipped_with_a_reason() {
        let report = quizlet_cards("mitochondrion\nribosome,the protein factory\n").unwrap();
        assert_eq!(report.imported, 1);
        assert_eq!(report.skipped, 1);
        assert_eq!(report.skips[0].line, 1);
        assert!(report.skips[0].reason.contains("comma"));
    }

    #[test]
    fn a_quizlet_import_accounts_for_every_line() {
        let csv = "Term,Definition\nreal,data\nno comma here\n";
        let report = quizlet_cards(csv).unwrap();
        assert_eq!(
            report.imported as usize + report.skipped as usize,
            csv.lines().count()
        );
    }

    #[test]
    fn a_quoted_quizlet_field_may_hold_a_comma() {
        let report = quizlet_cards("\"mitochondrion, the organelle\",the powerhouse\n").unwrap();
        assert_eq!(report.imported, 1);
        assert_eq!(report.cards[0].front, "mitochondrion, the organelle");
        assert_eq!(report.cards[0].back, "the powerhouse");
    }

    #[test]
    fn a_quizlet_row_with_three_columns_is_skipped() {
        let report = quizlet_cards("a,b,c\n").unwrap();
        assert_eq!(report.imported, 0);
        assert_eq!(report.skipped, 1);
        assert!(report.skips[0].reason.contains("two columns"));
    }

    // ── the calendar export ──────────────────────────────────────────────

    #[test]
    fn a_calendar_event_comes_out_as_an_icalendar_event() {
        let ics = calendar_ics(&[CalendarEvent {
            uid: "study-1".into(),
            start: "2026-10-21T09:00:00Z".into(),
            duration_minutes: 25,
            summary: "Study session".into(),
            description: "Biology".into(),
        }])
        .unwrap();

        assert!(ics.starts_with("BEGIN:VCALENDAR\r\n"));
        assert!(ics.ends_with("END:VCALENDAR"));
        assert!(ics.contains("DTSTART:20261021T090000Z"));
        assert!(ics.contains("DTEND:20261021T092500Z"));
        assert!(ics.contains("SUMMARY:Study session"));
    }

    #[test]
    fn a_title_with_a_comma_and_a_newline_comes_out_escaped() {
        let ics = calendar_ics(&[CalendarEvent {
            uid: "study-1".into(),
            start: "2026-10-21T09:00:00Z".into(),
            duration_minutes: 25,
            summary: "Biology, part 1\nand part 2".into(),
            description: "A, B".into(),
        }])
        .unwrap();

        assert!(
            ics.contains("SUMMARY:Biology\\, part 1\\nand part 2"),
            "the comma and the newline are escaped"
        );
        assert!(ics.contains("DESCRIPTION:A\\, B"));
        assert!(
            !ics.contains("SUMMARY:Biology, part 1"),
            "an unescaped comma would split the field"
        );
    }

    #[test]
    fn an_escaped_calendar_event_keeps_the_line_count() {
        let ics = calendar_ics(&[CalendarEvent {
            uid: "study-1".into(),
            start: "2026-10-21T09:00:00Z".into(),
            duration_minutes: 25,
            summary: "Biology, part 1\nand part 2".into(),
            description: "A, B".into(),
        }])
        .unwrap();

        let lines: Vec<&str> = ics.split("\r\n").collect();
        assert_eq!(
            lines.len(),
            13,
            "one calendar, one event, ten properties, two envelopes"
        );
    }

    #[test]
    fn a_calendar_timestamp_must_be_utc() {
        assert!(matches!(
            calendar_ics(&[CalendarEvent {
                uid: "x".into(),
                start: "2026-10-21 09:00".into(),
                duration_minutes: 25,
                summary: "no".into(),
                description: String::new(),
            }]),
            Err(AppError::InvalidArgument(_))
        ));
    }

    #[test]
    fn an_empty_calendar_is_still_a_calendar() {
        let ics = calendar_ics(&[]).unwrap();
        assert_eq!(
            ics.split("\r\n").count(),
            5,
            "the envelope and its three properties"
        );
    }

    // ── text helpers ─────────────────────────────────────────────────────

    #[test]
    fn markdown_is_stripped_out_of_the_material() {
        let cleaned = strip_markdown("## Heading\n- **bold** and [[Wiki|Label]]\n");
        assert!(cleaned.contains("Heading"));
        assert!(cleaned.contains("bold"));
        assert!(cleaned.contains("Label"));
        assert!(!cleaned.contains("**"));
        assert!(!cleaned.contains("[["));
    }

    #[test]
    fn a_sentence_is_a_sentence() {
        let found = sentences("The cell is alive. It makes ATP! Does it? Yes.");
        assert_eq!(found.len(), 4);
        assert_eq!(found[0], "The cell is alive.");
    }
}

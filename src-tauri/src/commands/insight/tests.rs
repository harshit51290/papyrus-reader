//! Command-layer tests for the insight IPC surface.
//!
//! Every command is a two-line shell over a private function that takes
//! [`crate::database::Database`], so those inner functions are tested here
//! directly against an in-memory database — no Tauri runtime required.
//!
//! Expected values are derived from the requirement, never from a run of the
//! code under test. Where a number is the output of a formula (the
//! Flesch–Kincaid grade, the TF-IDF ordering) the formula is written out
//! here and the expected value computed from it by hand.

use super::*;
use crate::database::Database;
use crate::services::search;

// ── Fixtures ───────────────────────────────────────────────────────────

/// An in-memory database with a document whose pages hold `pages`.
fn db_with_pages(pages: &[&str]) -> (Database, String) {
    let db = Database::open_in_memory().expect("in-memory database opens");
    let id = "doc-1".to_string();
    let owned: Vec<(i64, String)> = pages
        .iter()
        .enumerate()
        .map(|(index, text)| ((index + 1) as i64, text.to_string()))
        .collect();
    search::index_document(&db, &id, &owned).expect("the document is indexed");
    (db, id)
}

/// The analysed value of an insight, or a panic when the document had no
/// indexed text.
fn analysed<T>(insight: Insight<T>) -> T {
    match insight {
        Insight::Analysed { value } => value,
        Insight::NoText => panic!("expected the document to have indexed text"),
    }
}

// ── The three required behaviours ──────────────────────────────────────

/// A paragraph the document repeats is reported on both pages.
#[test]
fn a_repeated_paragraph_is_reported_on_both_pages() {
    const REPEATED: &str =
        "The theory of relativity changed the way physicists think about space and time.";
    let (db, id) = db_with_pages(&[
        "Some other text on the first page of the document entirely.",
        REPEATED,
        "Yet another paragraph that appears only once in this document.",
        REPEATED,
    ]);

    let duplicates = analysed(insight_duplicate_paragraphs_inner(&db, &id).unwrap());

    assert_eq!(
        duplicates.len(),
        1,
        "the repeated paragraph should be reported once: {duplicates:?}"
    );
    assert_eq!(duplicates[0].first_page, 2, "first page of the pair");
    assert_eq!(
        duplicates[0].duplicate_page, 4,
        "page the paragraph repeats on"
    );
    assert!(
        duplicates[0].preview.contains("theory of relativity"),
        "the preview should show the repeated text: {:?}",
        duplicates[0].preview
    );
}

/// A summary reads in document order, not in score order.
#[test]
fn a_summary_is_in_document_order_not_score_order() {
    // "Entropy" appears four times on one page of five, so its TF-IDF is the
    // highest in the document (4 * ln 5) and the sentence carrying it is the
    // most representative one — and it is in the middle of the document.
    let (db, id) = db_with_pages(&[
        "Plain filler text about nothing in particular.",
        "Another plain line of ordinary filler words.",
        "Entropy entropy entropy entropy explains the arrow of time.",
        "A fourth page carrying yet more plain filler text.",
        "The fifth page ends the sample with plain words.",
    ]);

    let summary = analysed(insight_summarize_inner(&db, &id, "brief").expect("the summary runs"));

    assert_eq!(
        summary.len(),
        3,
        "a brief summary carries three lines: {summary:?}"
    );
    let pages: Vec<i32> = summary.iter().map(|line| line.page_number).collect();
    assert_eq!(
        pages,
        vec![2, 3, 4],
        "the summary lists the three best sentences in the order they appear"
    );
    assert!(
        summary[1].score > summary[0].score,
        "the best sentence is the one in the middle, so the list cannot be in \
         score order: {summary:?}"
    );
    assert!(
        summary.iter().any(|line| line.text.contains("Entropy")),
        "the most characteristic sentence must be in the summary"
    );
}

/// A quiz question never offers its own answer as a distractor.
#[test]
fn a_quiz_question_never_lists_its_own_answer_as_a_distractor() {
    let (db, id) = db_with_pages(&[
        "Entropy measures disorder in a closed thermodynamic system.",
        "Thermodynamics describes energy transformations between states.",
        "Quantum mechanics describes behaviour at very small scales.",
        "Relativity describes how space and time behave near light speed.",
    ]);

    let questions = analysed(insight_quiz_inner(&db, &id, Some(4)).expect("the quiz runs"));

    assert!(!questions.is_empty(), "the quiz should have questions");
    for question in &questions {
        assert!(
            !question.distractors.contains(&question.answer),
            "the answer must not be one of its own distractors: {question:?}"
        );
        assert!(
            question.options.contains(&question.answer),
            "the options must contain the answer: {question:?}"
        );
        assert_eq!(
            question.options.len(),
            question.distractors.len() + 1,
            "the options are the answer plus the distractors: {question:?}"
        );
        let stem_words: Vec<String> = question
            .stem
            .to_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .map(str::to_string)
            .collect();
        assert!(
            !stem_words.contains(&question.answer.to_lowercase()),
            "the stem must not give the answer away: {question:?}"
        );
    }
}

// ── Key terms ──────────────────────────────────────────────────────────

/// A word on every page is a property of the document, not a key term.
#[test]
fn a_word_on_every_page_is_not_a_key_term() {
    let (db, id) = db_with_pages(&[
        "Entropy describes disorder in a closed system.",
        "Entropy grows as the system approaches equilibrium.",
        "Entropy never decreases in a closed system.",
    ]);

    let terms = analysed(insight_key_terms_inner(&db, &id, Some(20)).unwrap());

    assert!(
        !terms.iter().any(|term| term.term == "entropy"),
        "a word on every page is on no page in particular: {terms:?}"
    );
    assert!(
        terms.iter().any(|term| term.term == "disorder"),
        "a word on one page of three is characteristic of it: {terms:?}"
    );
}

/// A key term carries the pages it appears on.
#[test]
fn a_key_term_carries_the_pages_it_appears_on() {
    let (db, id) = db_with_pages(&[
        "Entropy measures disorder in a closed system.",
        "Entropy grows as the system approaches equilibrium.",
        "A third page about photosynthesis and chlorophyll in plants.",
    ]);

    let terms = analysed(insight_key_terms_inner(&db, &id, Some(20)).unwrap());
    let entropy = terms
        .iter()
        .find(|term| term.term == "entropy")
        .expect("entropy appears on two of three pages");

    assert_eq!(entropy.pages, vec![1, 2]);
}

/// The limit is honoured exactly.
#[test]
fn the_key_term_limit_is_honoured_exactly() {
    let (db, id) = db_with_pages(&[
        "Entropy measures disorder in a closed thermodynamic system.",
        "Photosynthesis converts light into chemical energy in plants.",
        "Relativity describes how space and time behave near light speed.",
    ]);

    let three = analysed(insight_key_terms_inner(&db, &id, Some(3)).unwrap());
    assert_eq!(three.len(), 3, "the limit is honoured exactly");

    let one = analysed(insight_key_terms_inner(&db, &id, Some(1)).unwrap());
    assert_eq!(one.len(), 1);
}

// ── Reading level ──────────────────────────────────────────────────────

/// The reading level reports the counts it was computed from.
#[test]
fn the_reading_level_reports_the_counts_it_was_computed_from() {
    // "Cats are small. Dogs are large." is six words in two sentences, and
    // every one of those words is one syllable under the documented
    // heuristic (a word of fewer than four letters is one syllable; "large"
    // is five letters with two vowel groups and a silent trailing "e", so it
    // is one).
    let (db, id) = db_with_pages(&["Cats are small. Dogs are large."]);

    let level = analysed(insight_reading_level_inner(&db, &id).unwrap());

    assert_eq!(level.sentences, 2);
    assert_eq!(level.words, 6);
    assert_eq!(level.syllables, 6);
    let expected = 0.39 * (6.0 / 2.0) + 11.8 * (6.0 / 6.0) - 15.59;
    assert!(
        (level.grade - expected).abs() < 1e-9,
        "the grade must follow the Flesch-Kincaid formula: {} vs {expected}",
        level.grade
    );
}

/// Two documents measured the same way are comparable.
#[test]
fn the_reading_level_is_measured_the_same_way_every_time() {
    let (db, id) = db_with_pages(&["Cats are small. Dogs are large."]);

    let first = analysed(insight_reading_level_inner(&db, &id).unwrap());
    let second = analysed(insight_reading_level_inner(&db, &id).unwrap());

    assert_eq!(
        first, second,
        "the same document must measure the same twice"
    );
}

// ── Difficult words ────────────────────────────────────────────────────

/// A difficult word carries its page and a band.
#[test]
fn a_difficult_word_carries_its_page_and_a_band() {
    let (db, id) = db_with_pages(&[
        "The cat sat on the mat.",
        "Photosynthesis in chloroplasts converts light into chemical energy.",
        "A third page about thermodynamics and entropy and relativity.",
    ]);

    let words = analysed(insight_difficult_words_inner(&db, &id, Some(20)).unwrap());

    assert!(
        words.iter().any(|word| word.word == "photosynthesis"),
        "a long, many-syllable word is difficult: {words:?}"
    );
    assert!(
        !words.iter().any(|word| word.word == "cat"),
        "an ordinary short word is not difficult: {words:?}"
    );
    for word in &words {
        assert!(word.page_number >= 1, "every word has a page: {word:?}");
        assert!(word.syllables >= 1, "every word has syllables: {word:?}");
    }
}

// ── Chapters ───────────────────────────────────────────────────────────

/// A document whose text has no headings yields no proposals.
#[test]
fn a_document_with_no_headings_yields_no_chapter_proposals() {
    let (db, id) = db_with_pages(&[
        "This page is nothing but running text about one subject only.",
        "It continues in the same vein without any structure at all.",
    ]);

    let proposals = analysed(insight_auto_chapters_inner(&db, &id).unwrap());

    assert!(
        proposals.is_empty(),
        "a guess is worse than nothing: {proposals:?}"
    );
}

/// A numbered heading is proposed, with a confidence.
#[test]
fn a_numbered_heading_is_proposed_with_a_confidence() {
    let (db, id) = db_with_pages(&[
        "Chapter 3\nThe theory of relativity changed how physicists think about space and time.",
        "Ordinary body text that carries no heading at all on this page.",
    ]);

    let proposals = analysed(insight_auto_chapters_inner(&db, &id).unwrap());

    let chapter = proposals
        .iter()
        .find(|proposal| proposal.title == "Chapter 3")
        .expect("the numbered heading should be proposed");
    assert_eq!(chapter.page_number, 1);
    assert!(
        chapter.confidence > 0.0 && chapter.confidence <= 1.0,
        "a confidence between zero and one: {chapter:?}"
    );
}

/// A title-case line followed by prose is proposed at lower confidence.
#[test]
fn a_title_case_line_followed_by_prose_is_proposed() {
    let (db, id) = db_with_pages(&[
        "Introduction\nThe theory of relativity changed how physicists think about space and time.",
        "Ordinary body text that carries no heading at all on this page.",
    ]);

    let proposals = analysed(insight_auto_chapters_inner(&db, &id).unwrap());

    let introduction = proposals
        .iter()
        .find(|proposal| proposal.title == "Introduction")
        .expect("the title-case line should be proposed");
    assert_eq!(introduction.page_number, 1);
}

/// The same heading is proposed once, not once per page.
#[test]
fn a_running_header_is_proposed_once() {
    let (db, id) = db_with_pages(&[
        "Chapter 1\nThe theory of relativity changed how physicists think about space and time.",
        "Chapter 1\nA second chapter opens with the same running header text.",
        "Chapter 1\nA third chapter opens with the same running header text.",
    ]);

    let proposals = analysed(insight_auto_chapters_inner(&db, &id).unwrap());

    let repeated = proposals
        .iter()
        .filter(|proposal| proposal.title == "Chapter 1")
        .count();
    assert_eq!(
        repeated, 1,
        "a running header is one heading: {proposals:?}"
    );
}

// ── Page order ─────────────────────────────────────────────────────────

/// The pages are read in page order, whatever order they were indexed in.
///
/// An unordered read of the FTS5 table hands rows over in storage order,
/// which here would be 3, 1, 2 — and every consumer of this module assumes
/// document order.
#[test]
fn pages_are_read_in_page_order() {
    let db = Database::open_in_memory().expect("in-memory database opens");
    search::index_document(
        &db,
        "doc-1",
        &[
            (
                3,
                "Chapter Three\nThe third chapter of the sample document.".to_string(),
            ),
            (
                1,
                "Chapter One\nThe first chapter of the sample document.".to_string(),
            ),
            (
                2,
                "Chapter Two\nThe second chapter of the sample document.".to_string(),
            ),
        ],
    )
    .expect("the document is indexed");

    let proposals = analysed(insight_auto_chapters_inner(&db, "doc-1").unwrap());

    let pages: Vec<i32> = proposals
        .iter()
        .map(|proposal| proposal.page_number)
        .collect();
    assert_eq!(
        pages,
        vec![1, 2, 3],
        "the pages must come back in document order"
    );
}

// ── Glossary ───────────────────────────────────────────────────────────

/// A glossary entry pairs a term with a sentence that contains it.
#[test]
fn a_glossary_entry_pairs_a_term_with_a_sentence_that_contains_it() {
    let (db, id) = db_with_pages(&[
        "Entropy measures disorder in a closed thermodynamic system.",
        "Photosynthesis converts light into chemical energy within chloroplasts.",
        "Relativity describes how space and time behave near light speed.",
    ]);

    let glossary = analysed(insight_auto_glossary_inner(&db, &id, Some(10)).unwrap());

    assert!(!glossary.is_empty(), "the glossary should have entries");
    for entry in &glossary {
        assert!(
            entry
                .definition
                .to_lowercase()
                .contains(&entry.term.to_lowercase()),
            "the defining sentence must contain the term: {entry:?}"
        );
        assert!(entry.page_number >= 1, "every entry has a page: {entry:?}");
    }
}

// ── Highlights ─────────────────────────────────────────────────────────

/// The suggested highlights are ranked best first.
#[test]
fn suggested_highlights_are_ranked_best_first() {
    let (db, id) = db_with_pages(&[
        "Plain filler text about nothing in particular.",
        "Entropy entropy entropy entropy explains the arrow of time.",
        "Another plain line of ordinary filler words.",
    ]);

    let highlights = analysed(insight_suggest_highlights_inner(&db, &id, Some(10)).unwrap());

    assert!(!highlights.is_empty(), "there should be highlights");
    for pair in highlights.windows(2) {
        assert!(
            pair[0].score >= pair[1].score,
            "the highlights are ranked best first: {highlights:?}"
        );
    }
    assert_eq!(
        highlights[0].page_number, 2,
        "the most representative sentence leads"
    );
}

// ── Tags ───────────────────────────────────────────────────────────────

/// The suggested tags are small and deduplicated.
#[test]
fn suggested_tags_are_small_and_deduplicated() {
    let (db, id) = db_with_pages(&[
        "Entropy measures disorder in a closed thermodynamic system.",
        "Photosynthesis converts light into chemical energy within chloroplasts.",
        "Relativity describes how space and time behave near light speed.",
    ]);

    let tags = analysed(insight_suggest_tags_inner(&db, &id).unwrap());

    assert!(!tags.is_empty(), "there should be tags");
    assert!(
        tags.len() <= 8,
        "a document with thirty tags has none: {tags:?}"
    );
    let mut unique: Vec<String> = tags.iter().map(|tag| tag.to_lowercase()).collect();
    unique.sort();
    unique.dedup();
    assert_eq!(
        unique.len(),
        tags.len(),
        "the tags are deduplicated: {tags:?}"
    );
}

// ── Terminology drift ──────────────────────────────────────────────────

/// The same word written two ways is reported as drift.
#[test]
fn the_same_word_written_two_ways_is_reported_as_drift() {
    let (db, id) = db_with_pages(&[
        "The colour of the model was recorded by the team.",
        "The color of the models was recorded by the team.",
    ]);

    let drift = analysed(insight_terminology_drift_inner(&db, &id).unwrap());

    let spelling = drift
        .iter()
        .find(|pair| pair.first == "color" && pair.second == "colour")
        .expect("the British and American spellings should be reported");
    assert_eq!(spelling.first_count, 1);
    assert_eq!(spelling.second_count, 1);
    assert_eq!(spelling.first_pages, vec![2]);
    assert_eq!(spelling.second_pages, vec![1]);

    let plural = drift
        .iter()
        .find(|pair| pair.first == "model" && pair.second == "models")
        .expect("the plural pair should be reported");
    assert_eq!(plural.first_count, 1);
    assert_eq!(plural.second_count, 1);
}

/// A word that appears in one spelling only is not drift.
#[test]
fn a_word_written_one_way_is_not_drift() {
    let (db, id) = db_with_pages(&[
        "The colour of the model was recorded by the team.",
        "A second page that also mentions the colour of things.",
    ]);

    let drift = analysed(insight_terminology_drift_inner(&db, &id).unwrap());

    assert!(
        !drift
            .iter()
            .any(|pair| pair.second == "color" || pair.first == "color"),
        "a spelling the document never uses is not drift: {drift:?}"
    );
}

// ── The boundary ───────────────────────────────────────────────────────

/// An unknown summary length is rejected.
#[test]
fn an_unknown_summary_length_is_rejected() {
    let (db, id) = db_with_pages(&["A document with a single short sentence."]);

    let err = insight_summarize_inner(&db, &id, "enormous").unwrap_err();

    assert!(
        matches!(err, AppError::InvalidArgument(_)),
        "expected InvalidArgument, got {err:?}"
    );
}

/// An empty document id is rejected.
#[test]
fn an_empty_document_id_is_rejected() {
    let (db, _id) = db_with_pages(&["A document with a single short sentence."]);

    let err = insight_summarize_inner(&db, "  ", "brief").unwrap_err();

    assert!(
        matches!(err, AppError::InvalidArgument(_)),
        "expected InvalidArgument, got {err:?}"
    );
}

/// A limit below one is raised to one rather than obeyed.
#[test]
fn a_limit_below_one_is_raised_to_one() {
    let (db, id) = db_with_pages(&[
        "Entropy measures disorder in a closed thermodynamic system.",
        "Photosynthesis converts light into chemical energy within chloroplasts.",
    ]);

    let terms = analysed(insight_key_terms_inner(&db, &id, Some(0)).unwrap());

    assert_eq!(terms.len(), 1, "a limit of zero still returns one row");
}

// ── No text ────────────────────────────────────────────────────────────

/// A document that was never indexed has no text to analyse.
#[test]
fn a_document_that_was_never_indexed_has_no_text() {
    let db = Database::open_in_memory().expect("in-memory database opens");

    let summary = insight_summarize_inner(&db, "missing", "brief").unwrap();
    let terms = insight_key_terms_inner(&db, "missing", Some(5)).unwrap();
    let level = insight_reading_level_inner(&db, "missing").unwrap();

    assert_eq!(summary, Insight::NoText);
    assert_eq!(terms, Insight::NoText);
    assert_eq!(level, Insight::NoText);
}

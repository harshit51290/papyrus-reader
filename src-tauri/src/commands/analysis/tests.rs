//! Command-layer tests for the analysis IPC surface.
//!
//! Every command is a two-line shell over a private function that takes
//! [`crate::database::Database`], so those inner functions are tested here
//! directly against an in-memory database — no Tauri runtime required.
//!
//! Expected values are derived from the requirement, never from a run of the
//! code under test. Where a number is the output of a formula (the sentiment
//! balance, the co-occurrence weight) the formula is written out here and the
//! expected value computed from it by hand.

use super::*;
use crate::database::models::CreateDocumentParams;
use crate::database::Database;
use crate::services::library;
use crate::services::search;

// ── Fixtures ───────────────────────────────────────────────────────────

/// An in-memory database with a document whose pages hold `pages`.
///
/// The document row exists so the metadata-driven analyses have something to
/// read; the pages are written into the search index, which is where the
/// insight service reads a document's text from.
fn db_with_pages(pages: &[&str]) -> (Database, String) {
    let db = Database::open_in_memory().expect("in-memory database opens");
    let document = library::create(
        &db,
        CreateDocumentParams {
            title: "Entropy in Closed Systems".to_string(),
            author: "Ada Lovelace".to_string(),
            path: "/tmp/entropy.pdf".to_string(),
            hash: "hash-entropy".to_string(),
            pages: pages.len() as i64,
            file_size: 1024,
            cover_path: None,
            subject: None,
            keywords: None,
            creator: None,
            producer: None,
        },
    )
    .expect("the document row is created");
    let id = document.id;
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

// ── The required behaviour: no markers, no citations ───────────────────

/// A document whose text carries no citation markers yields no citations.
///
/// Not an error, and not a guess: a paragraph that happens to mention a year
/// is not a reference, and the panel must be able to say "none found"
/// rather than "no text".
#[test]
fn a_document_with_no_citation_markers_yields_no_citations() {
    let (db, id) = db_with_pages(&[
        "The theory of relativity changed the way physicists think about space and time.",
        "Entropy measures disorder, and it always increases in a closed system.",
        "Photosynthesis converts light into chemical energy within chloroplasts.",
    ]);

    let citations = analysed(analysis_extract_citations_inner(&db, &id).unwrap());

    assert!(
        citations.is_empty(),
        "a document with no citation markers has no citations: {citations:?}"
    );
}

/// A sentence that mentions a year is prose, not a reference.
#[test]
fn a_prose_sentence_that_mentions_a_year_is_not_a_citation() {
    let (db, id) = db_with_pages(&[
        "The results (1999) showed a clear improvement over the earlier trials.",
        "Many studies (1987) have repeated the measurement on other samples.",
    ]);

    let citations = analysed(analysis_extract_citations_inner(&db, &id).unwrap());

    assert!(
        citations.is_empty(),
        "prose that mentions a year is not a reference: {citations:?}"
    );
}

// ── Citations ──────────────────────────────────────────────────────────

/// An author-year reference is parsed into its parts.
#[test]
fn an_author_year_reference_is_parsed_into_its_parts() {
    let (db, id) = db_with_pages(&[
        "Some ordinary body text that introduces the work.",
        "Smith, J. (2020). The title of the paper. Journal of Things, 4(2), 1-20.",
    ]);

    let citations = analysed(analysis_extract_citations_inner(&db, &id).unwrap());

    assert_eq!(citations.len(), 1, "one reference: {citations:?}");
    let citation = &citations[0];
    assert_eq!(citation.authors, vec!["Smith, J.".to_string()]);
    assert_eq!(citation.year, Some(2020));
    assert_eq!(citation.title.as_deref(), Some("The title of the paper"));
    assert_eq!(citation.key, "smith2020");
    assert_eq!(citation.page_number, 2, "the page it was found on");
    assert!(
        citation.raw.starts_with("Smith, J. (2020)."),
        "the raw text is kept as it appeared: {:?}",
        citation.raw
    );
}

/// Two authors in one reference are two names, not four fragments.
#[test]
fn two_authors_in_one_reference_are_two_names() {
    let (db, id) = db_with_pages(&["Smith, J., & Doe, A. (2020). The title of the paper."]);

    let citations = analysed(analysis_extract_citations_inner(&db, &id).unwrap());

    assert_eq!(citations.len(), 1, "one reference: {citations:?}");
    assert_eq!(
        citations[0].authors,
        vec!["Smith, J.".to_string(), "Doe, A.".to_string()],
        "the initial stays attached to its surname"
    );
}

/// A reference in the numbered style is parsed, and keeps its number.
#[test]
fn a_numbered_reference_is_parsed() {
    let (db, id) = db_with_pages(&[
        "Ordinary body text on the first page of the document.",
        "[3] Doe, A. (2018). Another paper entirely. Publisher, 2018.",
    ]);

    let citations = analysed(analysis_extract_citations_inner(&db, &id).unwrap());

    assert_eq!(citations.len(), 1, "one reference: {citations:?}");
    let citation = &citations[0];
    assert_eq!(citation.authors, vec!["Doe, A.".to_string()]);
    assert_eq!(citation.year, Some(2018));
    assert_eq!(citation.title.as_deref(), Some("Another paper entirely"));
    assert_eq!(citation.key, "doe2018");
}

/// Two references with the same author and year get different keys.
#[test]
fn two_references_with_the_same_author_and_year_get_different_keys() {
    let (db, id) = db_with_pages(&[
        "Smith, J. (2020). The first paper. Publisher, 2020.",
        "Smith, J. (2020). The second paper. Publisher, 2020.",
    ]);

    let citations = analysed(analysis_extract_citations_inner(&db, &id).unwrap());

    assert_eq!(citations.len(), 2, "both references: {citations:?}");
    assert_ne!(
        citations[0].key, citations[1].key,
        "two entries cannot share a key: {citations:?}"
    );
}

/// A citation becomes BibTeX.
///
/// The fixture is the one the frontend's own test uses, so the two
/// implementations of the same format are pinned to the same strings.
#[test]
fn a_citation_becomes_bibtex() {
    let (db, id) = db_with_pages(&["Smith, J., & Doe, A. (2020). The title of the paper."]);

    let converted = analysis_convert_citations_inner(&db, &id, "bibtex").unwrap();

    assert_eq!(converted.len(), 1, "one entry: {converted:?}");
    assert_eq!(
        converted[0],
        "@article{smith2020,\n  author = {Smith, J. and Doe, A.},\n  title = {The title of the paper},\n  year = {2020},\n}",
        "the entry is a BibTeX article"
    );
}

/// A citation becomes APA.
#[test]
fn a_citation_becomes_apa() {
    let (db, id) = db_with_pages(&["Smith, J., & Doe, A. (2020). The title of the paper."]);

    let converted = analysis_convert_citations_inner(&db, &id, "apa").unwrap();

    assert_eq!(
        converted[0], "Smith, J., & Doe, A. (2020). The title of the paper.",
        "APA is authors, year, title"
    );
}

/// A citation becomes MLA.
#[test]
fn a_citation_becomes_mla() {
    let (db, id) = db_with_pages(&["Smith, J., & Doe, A. (2020). The title of the paper."]);

    let converted = analysis_convert_citations_inner(&db, &id, "mla").unwrap();

    assert_eq!(
        converted[0], "Smith, J., and Doe, A. \"The title of the paper\" 2020.",
        "MLA is authors, quoted title, year"
    );
}

/// An unknown style is refused rather than defaulted.
#[test]
fn an_unknown_citation_style_is_refused() {
    let (db, id) = db_with_pages(&["Smith, J. (2020). The title of the paper."]);

    let err = analysis_convert_citations_inner(&db, &id, "harvard").unwrap_err();

    assert!(
        matches!(err, AppError::InvalidArgument(_)),
        "expected InvalidArgument, got {err:?}"
    );
}

// ── Sentiment ──────────────────────────────────────────────────────────

/// The sentiment score is the balance of the two word counts.
#[test]
fn the_sentiment_score_is_the_balance_of_the_two_word_counts() {
    // "good" and "clear" are in the lexicon; nothing else in the sentence is.
    let (db, id) = db_with_pages(&["The good and clear method works well."]);

    let sentiment = analysed(analysis_sentiment_inner(&db, &id).unwrap());

    assert_eq!(
        sentiment.positive_hits, 3,
        "good, clear and well: {sentiment:?}"
    );
    assert_eq!(sentiment.negative_hits, 0);
    // (3 - 0) / (3 + 0)
    assert!((sentiment.score - 1.0).abs() < 1e-9);
    assert_eq!(sentiment.method, analysis::SentimentMethod::Lexicon);
}

/// A negated positive word counts against the document.
#[test]
fn a_negated_positive_word_counts_against_the_document() {
    let (db, id) = db_with_pages(&["The method is not good."]);

    let sentiment = analysed(analysis_sentiment_inner(&db, &id).unwrap());

    assert_eq!(
        sentiment.positive_hits, 0,
        "the good is negated: {sentiment:?}"
    );
    assert_eq!(sentiment.negative_hits, 1);
    assert!((sentiment.score + 1.0).abs() < 1e-9);
}

/// A document with no lexicon words has a score of zero, not an error.
#[test]
fn a_document_with_no_lexicon_words_scores_zero() {
    let (db, id) = db_with_pages(&["The cat sat on the mat."]);

    let sentiment = analysed(analysis_sentiment_inner(&db, &id).unwrap());

    assert_eq!(sentiment.positive_hits, 0);
    assert_eq!(sentiment.negative_hits, 0);
    assert_eq!(sentiment.score, 0.0);
}

// ── Claims ─────────────────────────────────────────────────────────────

/// A sentence that argues carries the marker that decided it.
#[test]
fn a_claim_carries_the_marker_that_decided_it() {
    let (db, id) = db_with_pages(&[
        "Entropy measures disorder in a closed thermodynamic system.",
        "Therefore the entropy of the system increases without any external input.",
    ]);

    let claims = analysed(analysis_claims_inner(&db, &id).unwrap());

    let claim = claims
        .iter()
        .find(|claim| claim.kind == analysis::ClaimKind::Claim)
        .expect("the sentence argues a point");
    assert_eq!(claim.marker, "therefore");
    assert!(
        claim.text.contains("Therefore the entropy"),
        "the sentence is kept verbatim: {:?}",
        claim.text
    );
    assert_eq!(claim.page_number, 2, "the page the sentence is on");
}

/// A qualified sentence is read as a hedge.
#[test]
fn a_qualified_sentence_is_read_as_a_hedge() {
    let (db, id) = db_with_pages(&["The entropy of the system might increase in this case."]);

    let claims = analysed(analysis_claims_inner(&db, &id).unwrap());

    let hedge = claims
        .iter()
        .find(|claim| claim.kind == analysis::ClaimKind::Hedge)
        .expect("the sentence qualifies a point");
    assert_eq!(hedge.marker, "might");
}

/// A sentence that supports a point is read as evidence.
#[test]
fn a_supporting_sentence_is_read_as_evidence() {
    let (db, id) = db_with_pages(&["As shown in Figure 3, the effect persists across trials."]);

    let claims = analysed(analysis_claims_inner(&db, &id).unwrap());

    let evidence = claims
        .iter()
        .find(|claim| claim.kind == analysis::ClaimKind::Evidence)
        .expect("the sentence supports a point");
    assert_eq!(evidence.marker, "as shown in");
}

/// A sentence with no marker is not a claim.
#[test]
fn a_sentence_with_no_marker_is_not_a_claim() {
    let (db, id) = db_with_pages(&["The cat sat on the mat beside the dog."]);

    let claims = analysed(analysis_claims_inner(&db, &id).unwrap());

    assert!(
        claims.is_empty(),
        "an unmarked sentence is not a claim: {claims:?}"
    );
}

// ── Related concepts ───────────────────────────────────────────────────

/// The terms that travel together carry the pages they share.
#[test]
fn related_concepts_carry_the_pages_the_terms_share() {
    // "entropy" and "system" are the only terms on more than one page, and
    // they are on the same two pages.
    let (db, id) = db_with_pages(&[
        "Entropy measures disorder in a closed thermodynamic system.",
        "Entropy grows as the system approaches equilibrium.",
        "Photosynthesis converts light into chemical energy within chloroplasts.",
    ]);

    let concepts = analysed(analysis_related_concepts_inner(&db, &id, Some(10)).unwrap());

    let entropy = concepts
        .iter()
        .find(|concept| concept.term == "entropy")
        .expect("entropy appears on two pages");
    assert_eq!(entropy.pages, vec![1, 2], "the pages they share");
    let partner = entropy
        .related
        .iter()
        .find(|(term, _)| term == "system")
        .expect("system travels with entropy");
    // Jaccard over the two page sets: 2 shared over 2 in the union.
    assert!(
        (partner.1 - 1.0).abs() < 1e-9,
        "the co-occurrence weight is the shared pages over the union: {}",
        partner.1
    );
}

/// The limit is honoured exactly.
#[test]
fn the_related_concept_limit_is_honoured_exactly() {
    let (db, id) = db_with_pages(&[
        "Entropy measures disorder in a closed thermodynamic system.",
        "Entropy grows as the system approaches equilibrium.",
        "Photosynthesis converts light into chemical energy within chloroplasts.",
    ]);

    let one = analysed(analysis_related_concepts_inner(&db, &id, Some(1)).unwrap());
    assert_eq!(one.len(), 1, "the limit is honoured exactly");
}

// ── The index ──────────────────────────────────────────────────────────

/// An index entry lists the pages its term appears on, and the list is
/// alphabetical.
#[test]
fn an_index_lists_the_terms_alphabetically_with_their_pages() {
    let (db, id) = db_with_pages(&[
        "Entropy measures disorder in a closed thermodynamic system.",
        "Entropy grows as the system approaches equilibrium.",
        "Photosynthesis converts light into chemical energy within chloroplasts.",
    ]);

    let index = analysed(analysis_auto_index_inner(&db, &id, Some(50)).unwrap());

    let terms: Vec<&str> = index.iter().map(|entry| entry.term.as_str()).collect();
    let mut sorted = terms.clone();
    sorted.sort_unstable();
    assert_eq!(
        terms, sorted,
        "an index is looked up, so it is alphabetical"
    );
    assert!(
        !terms.contains(&"photosynthesis"),
        "a word met on one page is not an index entry: {index:?}"
    );
    let entropy = index
        .iter()
        .find(|entry| entry.term == "entropy")
        .expect("entropy appears on two pages");
    assert_eq!(entropy.pages, vec![1, 2]);
}

// ── Suggested collections ──────────────────────────────────────────────

/// A suggested collection names the rule that produced it.
#[test]
fn a_suggested_collection_names_the_rule_that_produced_it() {
    let (db, id) = db_with_pages(&["A page of ordinary body text about the subject."]);
    let collection = library::create_collection(&db, "Lovelace Papers", None, None, None, None)
        .expect("the collection is created");

    let suggestions = analysed(analysis_suggest_collections_inner(&db, &id).unwrap());

    let suggestion = suggestions
        .iter()
        .find(|suggestion| suggestion.name == "Lovelace Papers")
        .expect("the author matches the collection name");
    assert!(
        suggestion.reason.contains("Lovelace"),
        "the reason names the rule that fired: {:?}",
        suggestion.reason
    );
    assert!(
        !suggestions
            .iter()
            .any(|suggestion| suggestion.name == collection.id),
        "a collection id is never offered as a name"
    );
}

/// A collection the document is already in is not suggested again.
#[test]
fn a_collection_the_document_is_already_in_is_not_suggested_again() {
    let (db, id) = db_with_pages(&["A page of ordinary body text about the subject."]);
    let collection = library::create_collection(&db, "Lovelace Papers", None, None, None, None)
        .expect("the collection is created");
    library::add_to_collection(&db, &id, &collection.id).expect("the document is filed");

    let suggestions = analysed(analysis_suggest_collections_inner(&db, &id).unwrap());

    assert!(
        !suggestions
            .iter()
            .any(|suggestion| suggestion.name == "Lovelace Papers"),
        "a collection the document is in needs no suggestion: {suggestions:?}"
    );
}

// ── The paper checklist ────────────────────────────────────────────────

/// The checklist reports what the document has and what it has not.
#[test]
fn the_paper_checklist_reports_what_is_there_and_what_is_not() {
    let (db, id) = db_with_pages(&[
        "Abstract\nThis paper describes a method for measuring entropy in closed systems.",
        "1. Introduction\n2. Method\n3. Results\nFigure 1: The apparatus.\nTable 1: The measurements.",
        "References\nSmith, J. (2020). The title of the paper. Publisher, 2020.",
    ]);

    let checks = analysed(analysis_paper_checklist_inner(&db, &id).unwrap());

    let check = |id: &str| {
        checks
            .iter()
            .find(|check| check.id == id)
            .unwrap_or_else(|| panic!("the {id} check is missing: {checks:?}"))
    };
    assert!(check("abstract").present, "the abstract is there");
    assert!(check("sections").present, "three numbered sections");
    assert!(check("figures").present, "a figure caption");
    assert!(check("tables").present, "a table caption");
    assert!(check("references").present, "a reference was parsed");
    assert!(
        !check("word_count").present,
        "the document is far too short to be a paper: {checks:?}"
    );
    for entry in &checks {
        assert!(
            !entry.detail.is_empty(),
            "every check says what it found: {entry:?}"
        );
    }
}

// ── The boundary ───────────────────────────────────────────────────────

/// An empty document id is rejected.
#[test]
fn an_empty_document_id_is_rejected() {
    let (db, _id) = db_with_pages(&["A document with a single short sentence."]);

    let err = analysis_sentiment_inner(&db, "  ").unwrap_err();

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
        "Entropy grows as the system approaches equilibrium.",
    ]);

    let index = analysed(analysis_auto_index_inner(&db, &id, Some(0)).unwrap());

    assert_eq!(index.len(), 1, "a limit of zero still returns one row");
}

// ── No text ────────────────────────────────────────────────────────────

/// A document that was never indexed has no text to analyse.
#[test]
fn a_document_that_was_never_indexed_has_no_text() {
    let db = Database::open_in_memory().expect("in-memory database opens");

    let sentiment = analysis_sentiment_inner(&db, "missing").unwrap();
    let claims = analysis_claims_inner(&db, "missing").unwrap();
    let citations = analysis_extract_citations_inner(&db, "missing").unwrap();
    let index = analysis_auto_index_inner(&db, "missing", Some(5)).unwrap();
    let checklist = analysis_paper_checklist_inner(&db, "missing").unwrap();

    assert_eq!(sentiment, Insight::NoText);
    assert_eq!(claims, Insight::NoText);
    assert_eq!(citations, Insight::NoText);
    assert_eq!(index, Insight::NoText);
    assert_eq!(checklist, Insight::NoText);
}

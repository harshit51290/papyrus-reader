//! Tests for the search command surface.
//!
//! These drive the private `*_inner` functions, which take plain arguments
//! and no Tauri runtime, so the whole command surface is exercised without a
//! window. Every fixture is written by hand into an in-memory database: there
//! is no filesystem and no network in this file.

use super::*;
use crate::database::models::{AnnotationRect, CreateAnnotationParams, CreateDocumentParams};
use crate::services::{annotations, library, saved_words, search};

/// A library holding two books, each with indexed text.
fn library_with_text() -> (Database, String, String) {
    let db = Database::open_in_memory().expect("an in-memory database");

    let dune = library::create(
        &db,
        CreateDocumentParams {
            title: "Dune".into(),
            author: "Frank Herbert".into(),
            path: "/dune.pdf".into(),
            hash: "hash-dune".into(),
            pages: 2,
            file_size: 100,
            cover_path: None,
            subject: None,
            keywords: None,
            creator: None,
            producer: None,
        },
    )
    .expect("the first document");
    let handbook = library::create(
        &db,
        CreateDocumentParams {
            title: "The Handbook".into(),
            author: "Someone Else".into(),
            path: "/handbook.pdf".into(),
            hash: "hash-handbook".into(),
            pages: 1,
            file_size: 100,
            cover_path: None,
            subject: None,
            keywords: None,
            creator: None,
            producer: None,
        },
    )
    .expect("the second document");

    search::index_document(
        &db,
        &dune.id,
        &[
            (1, "the spice must flow".to_string()),
            (2, "a cat on the desert planet".to_string()),
        ],
    )
    .expect("the first document is indexed");
    search::index_document(
        &db,
        &handbook.id,
        &[(1, "the cat sat on the mat".to_string())],
    )
    .expect("the second document is indexed");

    (db, dune.id, handbook.id)
}

// ── Running a search ──────────────────────────────────────────────────────

#[test]
fn a_search_in_a_document_finds_the_page_it_is_in() {
    let (db, dune, _) = library_with_text();

    let response = search_run_inner(
        &db,
        SearchScope::Document {
            document_id: dune.clone(),
        },
        SearchOptions::default(),
        "cat".into(),
    )
    .expect("the search runs");

    assert_eq!(response.total_documents, 1);
    assert_eq!(response.total_hits, 1, "one page of Dune mentions the cat");
    assert_eq!(response.groups[0].document_id, dune);
}

#[test]
fn a_search_on_one_page_ignores_the_others() {
    let (db, dune, _) = library_with_text();

    let response = search_run_inner(
        &db,
        SearchScope::Page {
            document_id: dune.clone(),
            page_number: 1,
        },
        SearchOptions::default(),
        "cat".into(),
    )
    .expect("the search runs");

    assert_eq!(
        response.total_hits, 0,
        "the cat is on the second page, so the first page has no match"
    );
}

#[test]
fn a_search_over_the_library_finds_every_document_that_mentions_the_term() {
    let (db, _, _) = library_with_text();

    let response = search_run_inner(
        &db,
        SearchScope::Library,
        SearchOptions::default(),
        "cat".into(),
    )
    .expect("the search runs");

    assert_eq!(response.total_documents, 2, "both books mention the cat");
}

#[test]
fn a_collection_scope_runs_inside_its_members() {
    let (db, dune, _) = library_with_text();
    let collection = library::create_collection(&db, "Dune shelf", None, None, None, None)
        .expect("the collection is created");
    library::add_to_collection(&db, &dune, &collection.id).expect("Dune joins the collection");

    let response = search_run_inner(
        &db,
        SearchScope::Collection {
            collection_id: collection.id.clone(),
        },
        SearchOptions::default(),
        "cat".into(),
    )
    .expect("the search runs");

    assert_eq!(
        response.total_documents, 1,
        "the cat appears in both books, and only the member answers (feature 599)"
    );
    assert_eq!(response.groups[0].document_id, dune);
}

#[test]
fn a_query_that_matches_nothing_is_an_empty_result_and_not_an_error() {
    let (db, dune, _) = library_with_text();

    let response = search_run_inner(
        &db,
        SearchScope::Document {
            document_id: dune.clone(),
        },
        SearchOptions::default(),
        "nothingmatchesthis".into(),
    )
    .expect("a search that finds nothing is still a search");

    assert_eq!(response.total_documents, 0);
    assert_eq!(response.total_hits, 0);
    assert!(response.groups.is_empty());
}

#[test]
fn an_empty_query_is_refused() {
    let (db, dune, _) = library_with_text();

    let err = search_run_inner(
        &db,
        SearchScope::Document {
            document_id: dune.clone(),
        },
        SearchOptions::default(),
        "   ".into(),
    )
    .expect_err("a blank query has nothing to search for");

    assert!(matches!(err, crate::errors::AppError::InvalidArgument(_)));
}

#[test]
fn a_boolean_query_narrows_the_result() {
    let (db, _, _) = library_with_text();

    let both = search_run_inner(
        &db,
        SearchScope::Library,
        SearchOptions::default(),
        "cat AND mat".into(),
    )
    .expect("the search runs");
    assert_eq!(
        both.total_documents, 1,
        "only the handbook has both words, and only Dune is excluded"
    );

    let either = search_run_inner(
        &db,
        SearchScope::Library,
        SearchOptions::default(),
        "cat OR spice".into(),
    )
    .expect("the search runs");
    assert_eq!(either.total_documents, 2, "both books match one of the two");
}

// ── The other scopes ──────────────────────────────────────────────────────

#[test]
fn the_annotations_scope_finds_a_note() {
    let (db, dune, _) = library_with_text();
    annotations::create(
        &db,
        CreateAnnotationParams {
            document_id: dune.clone(),
            page_number: 2,
            annotation_type: Some("highlight".into()),
            content: Some("a note about the cat".into()),
            color: None,
            selected_text: "a cat on the desert planet".into(),
            rects: vec![AnnotationRect {
                x: 0.1,
                y: 0.2,
                w: 0.3,
                h: 0.05,
            }],
            rotation: None,
            tags: None,
            ..Default::default()
        },
    )
    .expect("the annotation is created");

    let hits = search_annotations_inner(
        &db,
        "cat".into(),
        SearchOptions::default(),
        Some(dune.clone()),
    )
    .expect("the search runs");

    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].document_id, dune);
    assert_eq!(hits[0].page_number, 2);
    assert!(
        hits[0].record_id.is_some(),
        "the hit says which annotation matched"
    );
}

#[test]
fn the_annotations_scope_can_search_every_document() {
    let (db, dune, handbook) = library_with_text();
    for document in [&dune, &handbook] {
        annotations::create(
            &db,
            CreateAnnotationParams {
                document_id: document.clone(),
                page_number: 1,
                annotation_type: Some("highlight".into()),
                content: Some("shared annotation text".into()),
                color: None,
                selected_text: "shared annotation text".into(),
                rects: vec![AnnotationRect {
                    x: 0.1,
                    y: 0.2,
                    w: 0.3,
                    h: 0.05,
                }],
                rotation: None,
                tags: None,
                ..Default::default()
            },
        )
        .expect("the annotation is created");
    }

    let hits = search_annotations_inner(&db, "shared".into(), SearchOptions::default(), None)
        .expect("the search runs");

    assert_eq!(hits.len(), 2, "both annotations are found");
}

#[test]
fn the_dictionary_history_scope_finds_a_word_that_was_looked_up() {
    let db = Database::open_in_memory().expect("an in-memory database");
    saved_words::record_lookup(&db, "seperate", false).expect("the lookup is recorded");

    let hits = search_dictionary_history_inner(&db, "seperate".into(), SearchOptions::default())
        .expect("the search runs");

    assert_eq!(hits.len(), 1);
    assert!(
        hits[0].snippet.contains("seperate"),
        "the snippet carries the word that matched"
    );
    assert_eq!(hits[0].page_number, 0, "a looked-up word is not on a page");
}

#[test]
fn the_dictionary_history_scope_ignores_a_word_that_was_never_looked_up() {
    let db = Database::open_in_memory().expect("an in-memory database");
    saved_words::record_lookup(&db, "seperate", false).expect("the lookup is recorded");

    let hits = search_dictionary_history_inner(&db, "cat".into(), SearchOptions::default())
        .expect("the search runs");

    assert!(hits.is_empty());
}

// ── The index ─────────────────────────────────────────────────────────────

#[test]
fn the_index_status_counts_what_is_indexed_and_what_is_pending() {
    let (db, _, _) = library_with_text();

    let status = search_index_status_inner(&db).expect("the status is read");

    assert_eq!(status.documents_total, 2);
    assert_eq!(status.documents_indexed, 2);
    assert_eq!(status.pages_indexed, 3);
    assert_eq!(
        status.documents_pending, 0,
        "every document here has been indexed"
    );
}

#[test]
fn a_document_with_no_text_is_pending() {
    let (db, _, _) = library_with_text();
    library::create(
        &db,
        CreateDocumentParams {
            title: "Not Indexed".into(),
            author: "Nobody".into(),
            path: "/not-indexed.pdf".into(),
            hash: "hash-not-indexed".into(),
            pages: 1,
            file_size: 10,
            cover_path: None,
            subject: None,
            keywords: None,
            creator: None,
            producer: None,
        },
    )
    .expect("the document is created");

    let status = search_index_status_inner(&db).expect("the status is read");

    assert_eq!(status.documents_pending, 1);
}

#[test]
fn rebuilding_the_index_keeps_the_hits_and_records_when_it_happened() {
    let (db, dune, _) = library_with_text();

    let status = search_rebuild_index_inner(&db).expect("the index is rebuilt");

    assert_eq!(status.pages_indexed, 3, "the pages survive the rebuild");
    assert!(
        status.last_indexed_at.is_some(),
        "the rebuild says when it happened"
    );

    let hits = search_run_inner(
        &db,
        SearchScope::Document {
            document_id: dune.clone(),
        },
        SearchOptions::default(),
        "spice".into(),
    )
    .expect("the search runs");
    assert_eq!(
        hits.total_hits, 1,
        "the text is still searchable afterwards"
    );
}

#[test]
fn an_excluded_path_is_remembered_and_listed() {
    let db = Database::open_in_memory().expect("an in-memory database");

    search_exclude_path_inner(&db, "/private/notes".into()).expect("the path is excluded");
    search_exclude_path_inner(&db, "/private/notes".into()).expect("excluding twice is fine");

    let excluded = search_list_excluded_inner(&db).expect("the list is read");
    assert_eq!(excluded, vec!["/private/notes".to_string()]);
}

#[test]
fn a_blank_excluded_path_is_refused() {
    let db = Database::open_in_memory().expect("an in-memory database");

    let err =
        search_exclude_path_inner(&db, "   ".into()).expect_err("a blank path excludes nothing");
    assert!(matches!(err, crate::errors::AppError::InvalidArgument(_)));
}

// ── Repeated phrases, and documents that quote ────────────────────────────

#[test]
fn a_phrase_in_two_documents_is_reported_as_a_duplicate() {
    let (db, dune, handbook) = library_with_text();
    search::index_document(&db, &dune, &[(1, "the shared sentence".to_string())])
        .expect("the first document is indexed");
    search::index_document(&db, &handbook, &[(1, "the shared sentence".to_string())])
        .expect("the second document is indexed");

    let duplicates = search_duplicated_phrases_inner(&db, "shared sentence".into(), None)
        .expect("the search runs");

    assert_eq!(duplicates.len(), 2, "both documents hold the phrase");
    assert_eq!(duplicates[0].occurrences, 2);
    assert!(
        duplicates.iter().any(|d| d.document_id == dune)
            && duplicates.iter().any(|d| d.document_id == handbook),
        "both documents are named"
    );
}

#[test]
fn a_phrase_in_one_document_is_not_a_duplicate() {
    let (db, _, _) = library_with_text();

    let duplicates = search_duplicated_phrases_inner(&db, "desert planet".into(), None)
        .expect("the search runs");

    assert!(
        duplicates.is_empty(),
        "a phrase one document holds is not a duplicate"
    );
}

#[test]
fn a_document_that_names_another_one_is_a_cross_reference() {
    let (db, dune, handbook) = library_with_text();
    search::index_document(
        &db,
        &handbook,
        &[(1, "as Dune says, the spice must flow".to_string())],
    )
    .expect("the second document is indexed");

    let references = search_cross_references_inner(&db, dune.clone()).expect("the search runs");

    assert_eq!(references.len(), 1, "the handbook names Dune");
    assert_eq!(references[0].document_id, handbook);
    assert_eq!(references[0].page_number, 1);
}

// ── Exporting ─────────────────────────────────────────────────────────────

#[test]
fn the_csv_export_has_a_header_and_a_row_per_hit() {
    let (db, dune, _) = library_with_text();

    let csv = search_export_csv_inner(
        &db,
        SearchScope::Document {
            document_id: dune.clone(),
        },
        SearchOptions::default(),
        "cat".into(),
    )
    .expect("the export runs");

    let lines: Vec<&str> = csv.lines().collect();
    assert_eq!(lines[0], "document_id,title,author,page,field,rank,snippet");
    assert_eq!(lines.len(), 2, "one hit, one row");
    assert!(
        lines[1].contains("Dune") && lines[1].contains("2"),
        "the row names the document and the page: {}",
        lines[1]
    );
    assert!(
        !lines[1].contains("<mark>"),
        "the display markers do not belong in a CSV: {}",
        lines[1]
    );
}

#[test]
fn a_csv_field_with_a_comma_in_it_is_quoted() {
    let db = Database::open_in_memory().expect("an in-memory database");
    let document = library::create(
        &db,
        CreateDocumentParams {
            title: "Entropy, and the Arrow of Time".into(),
            author: "Someone".into(),
            path: "/entropy.pdf".into(),
            hash: "hash-entropy".into(),
            pages: 1,
            file_size: 10,
            cover_path: None,
            subject: None,
            keywords: None,
            creator: None,
            producer: None,
        },
    )
    .expect("the document is created");
    search::index_document(&db, &document.id, &[(1, "the arrow of time".to_string())])
        .expect("the document is indexed");

    let csv = search_export_csv_inner(
        &db,
        SearchScope::Document {
            document_id: document.id.clone(),
        },
        SearchOptions::default(),
        "arrow".into(),
    )
    .expect("the export runs");

    let row = csv.lines().nth(1).expect("a row of results");
    assert!(
        row.contains("\"Entropy, and the Arrow of Time\""),
        "a field with a comma is quoted: {row}"
    );
}

//! The command surface for the recently-opened list.
//!
//! These tests drive the private `*_inner` functions rather than the Tauri
//! commands, so they run without a Tauri runtime — the same reason the
//! commands are written as two-line shells over them.
//!
//! Every fixture is an in-memory database. Nothing is read from the
//! repository and nothing touches the filesystem: a test that needs a real file
//! is a test that can fail because the machine is busy.

use super::*;

use crate::services::recent::RECENT_LIMIT;

/// An in-memory database with the migrations applied.
fn database() -> Database {
    Database::open_in_memory().unwrap()
}

/// The paths in the list, in the order the list holds them.
fn paths(files: &[RecentFile]) -> Vec<&str> {
    files.iter().map(|file| file.path.as_str()).collect()
}

#[test]
fn an_empty_database_has_no_recent_files() {
    let db = database();

    let files = recent_list_inner(&db, None).unwrap();

    assert!(files.is_empty());
}

#[test]
fn a_listed_document_comes_back_with_its_path_and_title() {
    let db = database();

    recent_record_open_inner(&db, "/books/dune.pdf", "Dune").unwrap();

    let files = recent_list_inner(&db, None).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].path, "/books/dune.pdf");
    assert_eq!(files[0].title, "Dune");
}

#[test]
fn the_most_recently_opened_document_comes_first() {
    let db = database();

    recent_record_open_inner(&db, "/books/first.pdf", "First").unwrap();
    recent_record_open_inner(&db, "/books/second.pdf", "Second").unwrap();
    recent_record_open_inner(&db, "/books/third.pdf", "Third").unwrap();

    let files = recent_list_inner(&db, None).unwrap();

    assert_eq!(
        paths(&files),
        vec!["/books/third.pdf", "/books/second.pdf", "/books/first.pdf"]
    );
}

#[test]
fn re_opening_a_document_moves_it_to_the_top_instead_of_adding_a_second_row() {
    let db = database();

    recent_record_open_inner(&db, "/books/dune.pdf", "Dune").unwrap();
    recent_record_open_inner(&db, "/books/neuromancer.pdf", "Neuromancer").unwrap();

    // The reader goes back to the first book.
    recent_record_open_inner(&db, "/books/dune.pdf", "Dune").unwrap();

    let files = recent_list_inner(&db, None).unwrap();

    assert_eq!(
        paths(&files),
        vec!["/books/dune.pdf", "/books/neuromancer.pdf"],
        "re-opening must move the row, not duplicate it"
    );
    assert_eq!(
        files.len(),
        2,
        "the list holds one row per document, not one per open"
    );
}

#[test]
fn the_list_is_capped_however_many_documents_are_opened() {
    let db = database();

    for index in 0..100 {
        recent_record_open_inner(
            &db,
            &format!("/books/{index}.pdf"),
            &format!("Book {index}"),
        )
        .unwrap();
    }

    let files = recent_list_inner(&db, None).unwrap();

    assert_eq!(
        files.len(),
        RECENT_LIMIT,
        "a hundred opens must leave a bounded list"
    );
    assert_eq!(
        files[0].path, "/books/99.pdf",
        "the newest open survives the cap"
    );
    assert!(
        !files.iter().any(|file| file.path == "/books/0.pdf"),
        "the oldest open is the one that falls off"
    );
}

#[test]
fn a_limit_caps_the_list_without_changing_what_is_stored() {
    let db = database();

    for index in 0..5 {
        recent_record_open_inner(&db, &format!("/books/{index}.pdf"), "Book").unwrap();
    }

    let files = recent_list_inner(&db, Some(2)).unwrap();

    assert_eq!(files.len(), 2);
    assert_eq!(files[0].path, "/books/4.pdf");
    assert_eq!(
        recent_list_inner(&db, None).unwrap().len(),
        5,
        "asking for fewer rows must not throw the rest away"
    );
}

#[test]
fn a_limit_of_zero_returns_nothing() {
    let db = database();

    recent_record_open_inner(&db, "/books/dune.pdf", "Dune").unwrap();

    assert!(recent_list_inner(&db, Some(0)).unwrap().is_empty());
}

#[test]
fn a_document_with_no_title_falls_back_to_its_file_name() {
    let db = database();

    recent_record_open_inner(&db, "/books/dune.pdf", "   ").unwrap();

    let files = recent_list_inner(&db, None).unwrap();
    assert_eq!(
        files[0].title, "dune.pdf",
        "a row with no title is a row the reader cannot pick"
    );
}

#[test]
fn a_renamed_file_keeps_the_title_the_reader_saw() {
    let db = database();

    // The document was opened under its title, not under its file name.
    recent_record_open_inner(&db, "/books/dune.pdf", "Dune — Chapter 1").unwrap();

    let files = recent_list_inner(&db, None).unwrap();
    assert_eq!(files[0].title, "Dune — Chapter 1");
}

#[test]
fn clearing_the_list_empties_it() {
    let db = database();

    recent_record_open_inner(&db, "/books/dune.pdf", "Dune").unwrap();
    recent_clear_inner(&db).unwrap();

    assert!(recent_list_inner(&db, None).unwrap().is_empty());
}

#[test]
fn forgetting_a_document_removes_only_that_one() {
    let db = database();

    recent_record_open_inner(&db, "/books/dune.pdf", "Dune").unwrap();
    recent_record_open_inner(&db, "/books/neuromancer.pdf", "Neuromancer").unwrap();

    recent_forget_inner(&db, "/books/dune.pdf").unwrap();

    let files = recent_list_inner(&db, None).unwrap();
    assert_eq!(paths(&files), vec!["/books/neuromancer.pdf"]);
}

#[test]
fn forgetting_a_document_that_is_not_there_is_not_an_error() {
    let db = database();

    recent_record_open_inner(&db, "/books/dune.pdf", "Dune").unwrap();

    // The reader's intent is "it should not be there", and it is not there.
    recent_forget_inner(&db, "/books/never-opened.pdf").unwrap();

    assert_eq!(recent_list_inner(&db, None).unwrap().len(), 1);
}

#[test]
fn a_blank_path_is_refused() {
    let db = database();

    let err = recent_record_open_inner(&db, "   ", "Dune").unwrap_err();
    assert!(matches!(err, crate::errors::AppError::InvalidArgument(_)));

    let err = recent_forget_inner(&db, "").unwrap_err();
    assert!(matches!(err, crate::errors::AppError::InvalidArgument(_)));
}

#[test]
fn the_list_survives_a_blob_that_will_not_parse() {
    let db = database();

    // The value is written behind the service's back, the way a half-finished
    // upgrade or a hand-edited database would leave it.
    crate::services::settings::set(&db, crate::services::recent::RECENT_KEY, "{not json").unwrap();

    // A convenience list must not stop the app from starting.
    assert!(recent_list_inner(&db, None).unwrap().is_empty());

    // And the next open rewrites it.
    recent_record_open_inner(&db, "/books/dune.pdf", "Dune").unwrap();
    assert_eq!(recent_list_inner(&db, None).unwrap().len(), 1);
}

#[test]
fn the_list_is_stored_as_one_json_document() {
    let db = database();

    recent_record_open_inner(&db, "/books/dune.pdf", "Dune").unwrap();

    let raw = crate::services::settings::get(&db, crate::services::recent::RECENT_KEY)
        .unwrap()
        .expect("the list is stored under its own key");
    let parsed: serde_json::Value = serde_json::from_str(&raw.value).unwrap();

    assert!(parsed.is_array(), "the value is a list, not a bare object");
    assert_eq!(parsed[0]["path"], "/books/dune.pdf");
}

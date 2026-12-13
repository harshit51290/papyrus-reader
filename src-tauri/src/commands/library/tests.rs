//! The library commands, exercised without a Tauri runtime.
//!
//! Every test drives a private `*_inner` function over an in-memory database,
//! so both the command shells and the service rules they delegate to are
//! covered without a window and without a filesystem.
//!
//! The tests are written against behaviour a reader can observe: the rows that
//! exist afterwards, the values they hold, and the errors the reader is told
//! about. They never assert on which helper produced a result, so the
//! internals can move without the tests moving with them.

use std::collections::HashMap;

use rusqlite::params;

use super::*;
use crate::database::models::CreateDocumentParams;
use crate::errors::AppError;
use crate::services::library::test_database;

/// A document to import.
fn sample(path: &str) -> CreateDocumentParams {
    CreateDocumentParams {
        title: "Sample".into(),
        author: "Author".into(),
        path: path.into(),
        hash: format!("hash-{path}"),
        pages: 10,
        file_size: 1000,
        cover_path: None,
        subject: None,
        keywords: None,
        creator: None,
        producer: None,
    }
}

/// A document with a chosen content hash and title.
///
/// The hash is written directly because the metadata update path deliberately
/// does not expose it: the content hash is what the import decides, not
/// something a reader edits.
fn document_with_hash(
    db: &Database,
    path: &str,
    hash: &str,
    title: &str,
) -> crate::database::models::Document {
    let created = library::create(db, sample(path)).unwrap();
    {
        let conn = db.conn().lock().unwrap();
        conn.execute(
            "UPDATE documents SET hash = ?2, title = ?3 WHERE id = ?1",
            params![created.id, hash, title],
        )
        .unwrap();
    }
    library::get(db, &created.id).unwrap()
}

/// Sets a column on a document through the metadata path.
fn set_field(db: &Database, id: &str, key: &str, value: serde_json::Value) {
    let mut fields = HashMap::new();
    fields.insert(key.to_string(), value);
    library::update(db, id, fields).unwrap();
}

// ── The three behaviours the slice must have ─────────────────────────────

#[test]
fn a_collection_that_is_its_own_parent_is_refused_by_name() {
    let db = test_database().unwrap();
    {
        let conn = db.conn().lock().unwrap();
        // The row is inserted first and made its own parent afterwards, so the
        // foreign key is satisfied at every step: a cycle is a data error, not
        // something the schema would have let happen.
        conn.execute(
            "INSERT INTO collections (id, name) VALUES ('c1', 'Snake')",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE collections SET parent_id = 'c1' WHERE id = 'c1'",
            [],
        )
        .unwrap();
    }

    let err = library_list_collections_inner(&db).unwrap_err();
    let message = err.to_string();
    assert!(
        message.contains("Snake"),
        "the error must name the collection in the cycle, got: {message}"
    );
    assert!(
        matches!(err, AppError::InvalidArgument(_)),
        "a cycle is a data error, got {err:?}"
    );
}

#[test]
fn two_collections_that_are_each_others_parent_are_refused() {
    let db = test_database().unwrap();
    {
        let conn = db.conn().lock().unwrap();
        conn.execute(
            "INSERT INTO collections (id, name) VALUES ('c1', 'Loop A')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO collections (id, name) VALUES ('c2', 'Loop B')",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE collections SET parent_id = 'c2' WHERE id = 'c1'",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE collections SET parent_id = 'c1' WHERE id = 'c2'",
            [],
        )
        .unwrap();
    }

    let err = library_list_collections_inner(&db).unwrap_err();
    let message = err.to_string();
    assert!(
        message.contains("Loop A") || message.contains("Loop B"),
        "the error must name a collection in the cycle, got: {message}"
    );
}

#[test]
fn merging_two_duplicates_keeps_the_keepers_metadata_and_moves_the_losers_annotations() {
    let db = test_database().unwrap();
    let keeper = document_with_hash(&db, "/keeper.pdf", "same-hash", "Keeper");
    let loser = document_with_hash(&db, "/loser.pdf", "same-hash", "Loser");

    // The keeper's own metadata: a title and four stars.
    set_field(&db, &keeper.id, "rating", serde_json::json!(4));
    // The loser carries a highlight.
    {
        let conn = db.conn().lock().unwrap();
        conn.execute(
            "INSERT INTO annotations (id, document_id, page_number) VALUES ('a1', ?1, 7)",
            params![loser.id],
        )
        .unwrap();
    }

    library_merge_duplicates_inner(&db, &keeper.id, std::slice::from_ref(&loser.id)).unwrap();

    // The keeper keeps its metadata.
    let after = library::get(&db, &keeper.id).unwrap();
    assert_eq!(after.title, "Keeper");
    assert_eq!(after.rating, 4);

    // The loser is gone.
    assert!(
        library::get(&db, &loser.id).is_err(),
        "the merged-away document must not survive"
    );

    // The highlight moved to the keeper, and the page it was on.
    let (document_id, page): (String, i64) = {
        let conn = db.conn().lock().unwrap();
        conn.query_row(
            "SELECT document_id, page_number FROM annotations WHERE id = 'a1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap()
    };
    assert_eq!(
        document_id, keeper.id,
        "the highlight must move to the keeper"
    );
    assert_eq!(page, 7, "the highlight must keep its page");
}

#[test]
fn a_filter_that_matches_nothing_returns_an_empty_list() {
    let db = test_database().unwrap();
    library::create(&db, sample("/a.pdf")).unwrap();

    let found = library_list_filtered_inner(
        &db,
        &[LibraryFilter::Status("finished".into())],
        None,
        None,
        None,
    )
    .unwrap();

    assert!(
        found.is_empty(),
        "a filter that matches nothing is an empty list, not an error"
    );
}

// ── Collections ──────────────────────────────────────────────────────────

#[test]
fn a_collection_nests_under_its_parent_and_counts_what_is_inside_it() {
    let db = test_database().unwrap();
    let parent = library_create_collection_inner(&db, "Shelf", None, None, None, None).unwrap();
    let child =
        library_create_collection_inner(&db, "Sub-shelf", None, None, None, Some(&parent.id))
            .unwrap();
    let document = library::create(&db, sample("/a.pdf")).unwrap();
    library_add_to_collection_inner(&db, &document.id, &child.id).unwrap();

    let tree = library_list_collections_inner(&db).unwrap();
    assert_eq!(tree.len(), 1);
    assert_eq!(tree[0].collection.id, parent.id);
    assert_eq!(tree[0].children.len(), 1);
    assert_eq!(tree[0].children[0].collection.id, child.id);
    assert_eq!(
        tree[0].collection.document_count,
        Some(1),
        "the parent counts the documents inside its children"
    );
}

#[test]
fn deleting_a_collection_unfiles_its_documents_rather_than_destroying_them() {
    let db = test_database().unwrap();
    let collection = library_create_collection_inner(&db, "Shelf", None, None, None, None).unwrap();
    let document = library::create(&db, sample("/a.pdf")).unwrap();
    library_add_to_collection_inner(&db, &document.id, &collection.id).unwrap();

    library_delete_collection_inner(&db, &collection.id).unwrap();

    assert!(
        library::get(&db, &document.id).is_ok(),
        "the document must survive its collection"
    );
    let files: i64 = {
        let conn = db.conn().lock().unwrap();
        conn.query_row(
            "SELECT COUNT(*) FROM document_collections WHERE document_id = ?1",
            params![document.id],
            |row| row.get(0),
        )
        .unwrap()
    };
    assert_eq!(files, 0, "the document must not stay filed");
}

#[test]
fn a_colour_that_is_not_a_colour_is_refused() {
    let db = test_database().unwrap();
    let err =
        library_create_collection_inner(&db, "Shelf", None, Some("mauve"), None, None).unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));
}

// ── Tags ─────────────────────────────────────────────────────────────────

#[test]
fn setting_the_tags_on_a_document_replaces_the_set() {
    let db = test_database().unwrap();
    let document = library::create(&db, sample("/a.pdf")).unwrap();
    let first = library_create_tag_inner(&db, "exam", None).unwrap();
    let second = library_create_tag_inner(&db, "reference", None).unwrap();

    library_set_document_tags_inner(&db, &document.id, std::slice::from_ref(&first.id)).unwrap();
    library_set_document_tags_inner(&db, &document.id, std::slice::from_ref(&second.id)).unwrap();

    let tags = library_list_tags_inner(&db).unwrap();
    let first_count = tags
        .iter()
        .find(|tag| tag.id == first.id)
        .and_then(|tag| tag.document_count)
        .unwrap_or(0);
    assert_eq!(first_count, 0, "the replaced tag must not still be on it");
    let second_count = tags
        .iter()
        .find(|tag| tag.id == second.id)
        .and_then(|tag| tag.document_count)
        .unwrap_or(0);
    assert_eq!(second_count, 1);
}

#[test]
fn setting_the_tags_on_a_document_with_one_that_does_not_exist_changes_nothing() {
    let db = test_database().unwrap();
    let document = library::create(&db, sample("/a.pdf")).unwrap();
    let tag = library_create_tag_inner(&db, "exam", None).unwrap();
    library_set_document_tags_inner(&db, &document.id, std::slice::from_ref(&tag.id)).unwrap();

    let err =
        library_set_document_tags_inner(&db, &document.id, &["nope".to_string()]).unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)));

    let tags = library_list_tags_inner(&db).unwrap();
    let count = tags
        .iter()
        .find(|t| t.id == tag.id)
        .and_then(|t| t.document_count)
        .unwrap_or(0);
    assert_eq!(count, 1, "the set must not have been touched");
}

#[test]
fn deleting_a_tag_untags_the_documents_rather_than_destroying_them() {
    let db = test_database().unwrap();
    let document = library::create(&db, sample("/a.pdf")).unwrap();
    let tag = library_create_tag_inner(&db, "exam", None).unwrap();
    library_set_document_tags_inner(&db, &document.id, std::slice::from_ref(&tag.id)).unwrap();

    library_delete_tag_inner(&db, &tag.id).unwrap();

    assert!(library::get(&db, &document.id).is_ok());
    assert!(library_list_tags_inner(&db).unwrap().is_empty());
}

// ── A document's own flags ───────────────────────────────────────────────

#[test]
fn a_rating_outside_the_scale_is_refused() {
    let db = test_database().unwrap();
    let document = library::create(&db, sample("/a.pdf")).unwrap();

    let err = library_set_rating_inner(&db, &document.id, 6).unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));

    let err = library_set_rating_inner(&db, &document.id, -1).unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));
}

#[test]
fn a_rating_of_zero_means_unrated() {
    let db = test_database().unwrap();
    let document = library::create(&db, sample("/a.pdf")).unwrap();

    library_set_rating_inner(&db, &document.id, 4).unwrap();
    let item = library_set_rating_inner(&db, &document.id, 0).unwrap();
    assert_eq!(item.document.rating, 0);
}

#[test]
fn a_read_status_outside_the_closed_set_is_refused() {
    let db = test_database().unwrap();
    let document = library::create(&db, sample("/a.pdf")).unwrap();

    let err = library_set_read_status_inner(&db, &document.id, "skimmed").unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));
}

#[test]
fn a_pinned_document_comes_above_a_favourite_one() {
    let db = test_database().unwrap();
    let favourite = library::create(&db, sample("/favourite.pdf")).unwrap();
    let pinned = library::create(&db, sample("/pinned.pdf")).unwrap();
    let plain = library::create(&db, sample("/plain.pdf")).unwrap();

    library_set_favorite_inner(&db, &favourite.id, true).unwrap();
    library_pin_document_inner(&db, &pinned.id, true).unwrap();

    let items = library_list_filtered_inner(&db, &[], None, None, None).unwrap();
    let order: Vec<String> = items.iter().map(|item| item.document.id.clone()).collect();
    assert_eq!(order[0], pinned.id, "pinned comes first");
    assert_eq!(order[1], favourite.id, "favourites come next");
    assert_eq!(order[2], plain.id);
}

#[test]
fn a_hidden_document_leaves_the_library_but_can_be_brought_back() {
    let db = test_database().unwrap();
    let document = library::create(&db, sample("/a.pdf")).unwrap();

    library_hide_document_inner(&db, &document.id, true).unwrap();
    let visible = library_list_filtered_inner(&db, &[], None, None, None).unwrap();
    assert!(
        visible.is_empty(),
        "a hidden document is out of the library"
    );

    let hidden =
        library_list_filtered_inner(&db, &[LibraryFilter::Hidden], None, None, None).unwrap();
    assert_eq!(hidden.len(), 1, "but it is still there to be found");

    library_hide_document_inner(&db, &document.id, false).unwrap();
    let visible = library_list_filtered_inner(&db, &[], None, None, None).unwrap();
    assert_eq!(visible.len(), 1);
}

// ── The trash ────────────────────────────────────────────────────────────

#[test]
fn a_trashed_document_leaves_the_library_and_can_be_restored() {
    let db = test_database().unwrap();
    let document = library::create(&db, sample("/a.pdf")).unwrap();

    library_trash_document_inner(&db, &document.id).unwrap();

    let visible = library_list_filtered_inner(&db, &[], None, None, None).unwrap();
    assert!(
        visible.is_empty(),
        "a trashed document is out of the library"
    );
    let trash = library_list_trash_inner(&db).unwrap();
    assert_eq!(trash.len(), 1);

    library_restore_document_inner(&db, &document.id).unwrap();
    let visible = library_list_filtered_inner(&db, &[], None, None, None).unwrap();
    assert_eq!(visible.len(), 1, "restoring brings it back");
    assert!(library_list_trash_inner(&db).unwrap().is_empty());
}

#[test]
fn trashing_a_document_twice_keeps_the_first_timestamp() {
    let db = test_database().unwrap();
    let document = library::create(&db, sample("/a.pdf")).unwrap();

    let first = library_trash_document_inner(&db, &document.id).unwrap();
    let second = library_trash_document_inner(&db, &document.id).unwrap();
    assert_eq!(
        first.trashed_at, second.trashed_at,
        "trashing twice is trashing once"
    );
}

#[test]
fn purging_a_document_removes_the_row_and_its_text_from_the_search_index() {
    let db = test_database().unwrap();
    let document = library::create(&db, sample("/indexed.pdf")).unwrap();
    crate::services::search::index_document(
        &db,
        &document.id,
        &[(1, "thermodynamics of entropy".to_string())],
    )
    .unwrap();

    library_purge_document_inner(&db, &document.id).unwrap();

    assert!(library::get(&db, &document.id).is_err());
    assert_eq!(
        crate::services::search::indexed_page_count(&db, &document.id).unwrap(),
        0,
        "the text of a deleted book must not stay findable"
    );
}

// ── Duplicates ───────────────────────────────────────────────────────────

#[test]
fn only_a_pair_of_the_same_content_is_a_duplicate() {
    let db = test_database().unwrap();
    document_with_hash(&db, "/one.pdf", "hash-one", "One");
    document_with_hash(&db, "/two.pdf", "hash-one", "Two");
    document_with_hash(&db, "/three.pdf", "hash-two", "Three");

    let groups = library_find_duplicates_inner(&db).unwrap();
    assert_eq!(groups.len(), 1, "a document alone is not a duplicate");
    assert_eq!(groups[0].hash, "hash-one");
    assert_eq!(groups[0].documents.len(), 2);
}

#[test]
fn a_merge_that_names_a_document_that_does_not_exist_changes_nothing() {
    let db = test_database().unwrap();
    let keeper = document_with_hash(&db, "/keeper.pdf", "same-hash", "Keeper");
    let loser = document_with_hash(&db, "/loser.pdf", "same-hash", "Loser");
    {
        let conn = db.conn().lock().unwrap();
        conn.execute(
            "INSERT INTO annotations (id, document_id, page_number) VALUES ('a1', ?1, 3)",
            params![loser.id],
        )
        .unwrap();
    }

    let err = library_merge_duplicates_inner(&db, &keeper.id, &["nope".to_string()]).unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)));

    // Nothing moved and nothing was removed.
    let (document_id,): (String,) = {
        let conn = db.conn().lock().unwrap();
        conn.query_row(
            "SELECT document_id FROM annotations WHERE id = 'a1'",
            [],
            |row| Ok((row.get(0)?,)),
        )
        .unwrap()
    };
    assert_eq!(document_id, loser.id, "the highlight must not have moved");
    assert!(
        library::get(&db, &loser.id).is_ok(),
        "the document must not have been removed"
    );
}

#[test]
fn a_merge_cannot_remove_the_document_it_keeps() {
    let db = test_database().unwrap();
    let keeper = document_with_hash(&db, "/keeper.pdf", "same-hash", "Keeper");

    let err = library_merge_duplicates_inner(&db, &keeper.id, std::slice::from_ref(&keeper.id))
        .unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));
    assert!(library::get(&db, &keeper.id).is_ok());
}

// ── Missing files ────────────────────────────────────────────────────────

#[test]
fn a_document_whose_file_is_gone_is_reported() {
    let db = test_database().unwrap();
    let present = library::create(&db, sample("/present.pdf")).unwrap();
    let missing = library::create(&db, sample("/missing.pdf")).unwrap();

    let found = library::detect_missing_files_with(&db, |path| path == "/present.pdf").unwrap();

    assert_eq!(found.len(), 1);
    assert_eq!(found[0].id, missing.id);
    assert_eq!(found[0].path, "/missing.pdf");
    assert_ne!(found[0].id, present.id);
}

// ── The listing ──────────────────────────────────────────────────────────

#[test]
fn a_fuzzy_search_finds_a_half_remembered_title() {
    let db = test_database().unwrap();
    let dune = library::create(&db, sample("/dune.pdf")).unwrap();
    {
        let conn = db.conn().lock().unwrap();
        conn.execute(
            "UPDATE documents SET title = 'Dune Messiah' WHERE id = ?1",
            params![dune.id],
        )
        .unwrap();
    }
    library::create(&db, sample("/other.pdf")).unwrap();

    let found = library_list_filtered_inner(
        &db,
        &[LibraryFilter::Search("dun".into())],
        None,
        None,
        None,
    )
    .unwrap();

    assert_eq!(found.len(), 1, "a subsequence of the title must match");
    assert_eq!(found[0].document.id, dune.id);
}

#[test]
fn two_filters_combine_with_and() {
    let db = test_database().unwrap();
    let both = library::create(&db, sample("/both.pdf")).unwrap();
    library_set_read_status_inner(&db, &both.id, "unread").unwrap();
    let tag = library_create_tag_inner(&db, "exam", None).unwrap();
    library_set_document_tags_inner(&db, &both.id, std::slice::from_ref(&tag.id)).unwrap();

    let other = library::create(&db, sample("/other.pdf")).unwrap();
    library_set_read_status_inner(&db, &other.id, "finished").unwrap();
    library_set_document_tags_inner(&db, &other.id, std::slice::from_ref(&tag.id)).unwrap();

    let found = library_list_filtered_inner(
        &db,
        &[
            LibraryFilter::Status("unread".into()),
            LibraryFilter::Tag(tag.id.clone()),
        ],
        None,
        None,
        None,
    )
    .unwrap();

    assert_eq!(found.len(), 1);
    assert_eq!(found[0].document.id, both.id);
}

#[test]
fn a_filter_with_an_empty_value_is_refused_rather_than_ignored() {
    let db = test_database().unwrap();
    library::create(&db, sample("/a.pdf")).unwrap();

    let err = library_list_filtered_inner(
        &db,
        &[LibraryFilter::Status(String::new())],
        None,
        None,
        None,
    )
    .unwrap_err();
    assert!(
        matches!(err, AppError::InvalidArgument(_)),
        "an empty filter value is not a wildcard"
    );
}

#[test]
fn an_unknown_sort_field_is_refused() {
    let db = test_database().unwrap();
    let err =
        library_list_filtered_inner(&db, &[], Some("title; DROP TABLE documents"), None, None)
            .unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));
}

// ── Batch actions ────────────────────────────────────────────────────────

#[test]
fn a_batch_that_names_a_document_that_does_not_exist_applies_nothing() {
    let db = test_database().unwrap();
    let document = library::create(&db, sample("/a.pdf")).unwrap();

    let err = library_batch_tag_inner(&db, &[document.id.clone(), "nope".to_string()], "exam")
        .unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)));

    let tags = library_list_tags_inner(&db).unwrap();
    assert!(
        tags.is_empty(),
        "the tag must not have been created by a batch that failed"
    );
}

#[test]
fn a_batch_tags_every_document_it_names() {
    let db = test_database().unwrap();
    let first = library::create(&db, sample("/a.pdf")).unwrap();
    let second = library::create(&db, sample("/b.pdf")).unwrap();

    let count =
        library_batch_tag_inner(&db, &[first.id.clone(), second.id.clone()], "exam").unwrap();
    assert_eq!(count, 2);

    let tags = library_list_tags_inner(&db).unwrap();
    assert_eq!(tags.len(), 1);
    assert_eq!(tags[0].name, "exam");
    assert_eq!(tags[0].document_count, Some(2));
}

#[test]
fn a_batch_delete_moves_the_documents_to_the_trash_rather_than_destroying_them() {
    let db = test_database().unwrap();
    let document = library::create(&db, sample("/a.pdf")).unwrap();

    library_batch_delete_inner(&db, std::slice::from_ref(&document.id)).unwrap();

    assert!(library::get(&db, &document.id).is_ok());
    let trash = library_list_trash_inner(&db).unwrap();
    assert_eq!(trash.len(), 1);
}

#[test]
fn a_batch_move_leaves_the_collection_the_document_was_in() {
    let db = test_database().unwrap();
    let from = library_create_collection_inner(&db, "From", None, None, None, None).unwrap();
    let to = library_create_collection_inner(&db, "To", None, None, None, None).unwrap();
    let document = library::create(&db, sample("/a.pdf")).unwrap();
    library_add_to_collection_inner(&db, &document.id, &from.id).unwrap();

    library_batch_move_inner(&db, std::slice::from_ref(&document.id), &to.id).unwrap();

    let collections: Vec<String> = {
        let conn = db.conn().lock().unwrap();
        let mut stmt = conn
            .prepare("SELECT collection_id FROM document_collections WHERE document_id = ?1")
            .unwrap();
        let rows = stmt
            .query_map(params![document.id], |row| row.get::<_, String>(0))
            .unwrap();
        rows.map(|row| row.unwrap()).collect()
    };
    assert_eq!(collections, vec![to.id.to_string()]);
}

// ── The statistics ───────────────────────────────────────────────────────

#[test]
fn the_streak_is_the_days_the_reader_read_on() {
    let db = test_database().unwrap();
    let document = library::create(&db, sample("/a.pdf")).unwrap();
    {
        let conn = db.conn().lock().unwrap();
        conn.execute(
            "UPDATE documents SET last_read_at = '2026-01-01 09:00:00' WHERE id = ?1",
            params![document.id],
        )
        .unwrap();
    }

    let streak = library_reading_streak_inner(&db).unwrap();
    assert_eq!(streak.days, vec!["2026-01-01".to_string()]);
    assert_eq!(streak.current, 0, "a day that is not today is not a streak");
    assert_eq!(streak.longest, 1);
}

#[test]
fn the_statistics_leave_the_trash_out() {
    let db = test_database().unwrap();
    let kept = library::create(&db, sample("/kept.pdf")).unwrap();
    let trashed = library::create(&db, sample("/trashed.pdf")).unwrap();
    library_trash_document_inner(&db, &trashed.id).unwrap();

    let stats = library_extended_stats_inner(&db).unwrap();
    assert_eq!(stats.total_documents, 1);
    assert_eq!(stats.total_pages, kept.pages);
    assert_eq!(stats.documents_unread, 1);
}

#[test]
fn a_reading_goal_is_replaced_rather_than_accumulated() {
    let db = test_database().unwrap();

    library_set_reading_goal_inner(&db, 3, 20).unwrap();
    let goals = library_set_reading_goal_inner(&db, 5, 30).unwrap();
    assert_eq!(goals.daily_documents, 5);
    assert_eq!(goals.daily_minutes, 30);
}

#[test]
fn the_storage_usage_totals_the_bytes() {
    let db = test_database().unwrap();
    library::create(&db, sample("/a.pdf")).unwrap();
    let second = library::create(&db, sample("/b.pdf")).unwrap();
    {
        let conn = db.conn().lock().unwrap();
        conn.execute(
            "UPDATE documents SET file_size = 2500 WHERE id = ?1",
            params![second.id],
        )
        .unwrap();
    }

    let usage = library_storage_usage_inner(&db).unwrap();
    assert_eq!(usage.document_count, 2);
    assert_eq!(usage.total_bytes, 3500);
    assert_eq!(usage.documents[0].bytes, 2500, "the largest comes first");
}

// ── Grouping ─────────────────────────────────────────────────────────────

#[test]
fn a_series_is_inferred_from_the_volume_marker_in_the_title() {
    let db = test_database().unwrap();
    let first = library::create(&db, sample("/a.pdf")).unwrap();
    let second = library::create(&db, sample("/b.pdf")).unwrap();
    {
        let conn = db.conn().lock().unwrap();
        conn.execute(
            "UPDATE documents SET title = 'Dune, Book 1' WHERE id = ?1",
            params![first.id],
        )
        .unwrap();
        conn.execute(
            "UPDATE documents SET title = 'Dune, Book 2' WHERE id = ?1",
            params![second.id],
        )
        .unwrap();
    }

    let groups = library_group_by_series_inner(&db).unwrap();
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].series, "Dune");
    assert_eq!(groups[0].documents.len(), 2);
    assert_eq!(groups[0].documents[0].title, "Dune, Book 1");
}

#[test]
fn a_document_with_no_volume_marker_is_a_series_of_one() {
    let db = test_database().unwrap();
    library::create(&db, sample("/a.pdf")).unwrap();

    let groups = library_group_by_series_inner(&db).unwrap();
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].series, "Sample");
    assert_eq!(groups[0].documents.len(), 1);
}

#[test]
fn the_documents_are_grouped_by_author() {
    let db = test_database().unwrap();
    let mut first = sample("/a.pdf");
    first.author = "Frank Herbert".into();
    library::create(&db, first).unwrap();
    let mut second = sample("/b.pdf");
    second.author = "Frank Herbert".into();
    library::create(&db, second).unwrap();
    let mut third = sample("/c.pdf");
    third.author = "Ursula Le Guin".into();
    library::create(&db, third).unwrap();

    let groups = library_group_by_author_inner(&db).unwrap();
    assert_eq!(groups.len(), 2);
    assert_eq!(groups[0].author, "Frank Herbert");
    assert_eq!(groups[0].documents.len(), 2);
}

// ── The shelves ──────────────────────────────────────────────────────────

#[test]
fn the_continue_reading_shelf_holds_the_books_the_reader_is_part_way_through() {
    let db = test_database().unwrap();
    let started = library::create(&db, sample("/started.pdf")).unwrap();
    let untouched = library::create(&db, sample("/untouched.pdf")).unwrap();
    {
        let conn = db.conn().lock().unwrap();
        conn.execute(
            "UPDATE documents SET progress = 0.4, last_read_at = '2026-01-02 09:00:00' WHERE id = ?1",
            params![started.id],
        )
        .unwrap();
        conn.execute(
            "UPDATE documents SET progress = 0.0, last_read_at = NULL WHERE id = ?1",
            params![untouched.id],
        )
        .unwrap();
    }

    let shelf = library_continue_reading_inner(&db, Some(10)).unwrap();
    assert_eq!(shelf.len(), 1);
    assert_eq!(shelf[0].id, started.id);
}

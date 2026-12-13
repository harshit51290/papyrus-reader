//! Command-layer tests for the notes IPC surface.
//!
//! Every command is a two-line shell over a private function that takes
//! [`crate::database::Database`], so those inner functions are tested here
//! directly against an in-memory database — no Tauri runtime required.
//! Expected values are derived from the requirement, never from a run of the
//! code under test.

use super::*;
use crate::database::Database;
use crate::services::notes::{CreateNoteParams, LinkTarget, ListNotesParams, UpdateNoteParams};

fn new_db() -> Database {
    Database::open_in_memory().expect("in-memory database opens")
}

fn params(title: &str, body: &str) -> CreateNoteParams {
    CreateNoteParams {
        title: title.to_string(),
        body: body.to_string(),
        ..CreateNoteParams::default()
    }
}

fn saved(db: &Database, title: &str, body: &str) -> Note {
    notes_create_inner(db, params(title, body)).expect("note is created")
}

// ── create, read, update, delete ─────────────────────────────────────────

#[test]
fn notes_create_delegates_and_rejects_a_note_with_nothing_in_it() {
    let db = new_db();

    let note = notes_create_inner(&db, params("Elegant", "a graceful solution")).unwrap();
    assert_eq!(note.title, "Elegant");
    assert_eq!(note.body, "a graceful solution");
    assert!(!note.pinned);
    assert_eq!(note.document_id, None);

    let err = notes_create_inner(&db, params("  ", "  "))
        .unwrap_err()
        .to_string();
    assert!(
        err.starts_with("Invalid argument: "),
        "an empty note must be rejected, got: {err}"
    );
}

#[test]
fn notes_update_changes_the_note_and_returns_it_as_stored() {
    let db = new_db();
    let note = saved(&db, "Before", "old body");

    let updated = notes_update_inner(
        &db,
        &note.id,
        UpdateNoteParams {
            title: Some("After".into()),
            body: Some("new body".into()),
            pinned: Some(true),
            ..UpdateNoteParams::default()
        },
    )
    .unwrap();

    assert_eq!(updated.title, "After");
    assert_eq!(updated.body, "new body");
    assert!(updated.pinned);

    let read_back = notes_get_inner(&db, &note.id).unwrap();
    assert_eq!(read_back.title, "After");
    assert_eq!(read_back.body, "new body");
}

#[test]
fn a_missing_note_is_reported_as_not_found() {
    let db = new_db();

    let err = notes_get_inner(&db, "no-such-note")
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Not found: "));

    let err = notes_update_inner(
        &db,
        "no-such-note",
        UpdateNoteParams {
            title: Some("x".into()),
            ..UpdateNoteParams::default()
        },
    )
    .unwrap_err()
    .to_string();
    assert!(err.starts_with("Not found: "));

    let err = notes_delete_inner(&db, "no-such-note")
        .unwrap_err()
        .to_string();
    assert!(err.starts_with("Not found: "));
}

#[test]
fn notes_delete_removes_the_note() {
    let db = new_db();
    let note = saved(&db, "Doomed", "prose");

    notes_delete_inner(&db, &note.id).unwrap();

    assert!(notes_get_inner(&db, &note.id).is_err());
    assert!(notes_list_inner(&db, ListNotesParams::default())
        .unwrap()
        .is_empty());
}

// ── listing ──────────────────────────────────────────────────────────────

#[test]
fn notes_list_returns_the_notes_it_was_asked_for() {
    let db = new_db();
    saved(&db, "First", "prose");
    saved(&db, "Second", "prose");

    let all = notes_list_inner(&db, ListNotesParams::default()).unwrap();
    assert_eq!(all.len(), 2);

    let by_document = notes_list_inner(
        &db,
        ListNotesParams {
            document_id: Some("d1".into()),
            ..ListNotesParams::default()
        },
    )
    .unwrap();
    assert!(by_document.is_empty());
}

// ── links ────────────────────────────────────────────────────────────────

#[test]
fn backlinks_and_outgoing_links_agree_about_a_link() {
    let db = new_db();
    let target = saved(&db, "Target Note", "the thing they link to");
    let source = saved(&db, "Source", "See [[Target Note]].");

    let backlinks = notes_backlinks_inner(&db, &target.id).unwrap();
    assert_eq!(backlinks.len(), 1);
    assert_eq!(backlinks[0].source_id, source.id);
    assert_eq!(
        backlinks[0].target,
        LinkTarget::Note {
            id: target.id.clone()
        }
    );

    let outgoing = notes_outgoing_links_inner(&db, &source.id).unwrap();
    assert_eq!(outgoing.len(), 1);
    assert_eq!(
        outgoing[0].target,
        LinkTarget::Note {
            id: target.id.clone()
        }
    );
}

#[test]
fn an_unresolved_link_reports_the_title_it_points_at() {
    let db = new_db();
    let source = saved(&db, "Source", "See [[Not Written Yet]].");

    let outgoing = notes_outgoing_links_inner(&db, &source.id).unwrap();

    assert_eq!(outgoing.len(), 1);
    assert_eq!(
        outgoing[0].target,
        LinkTarget::Unresolved {
            title: "Not Written Yet".into()
        }
    );
}

#[test]
fn links_for_a_missing_note_are_reported_as_not_found() {
    let db = new_db();
    assert!(notes_backlinks_inner(&db, "no-such-note")
        .unwrap_err()
        .to_string()
        .starts_with("Not found: "));
    assert!(notes_outgoing_links_inner(&db, "no-such-note")
        .unwrap_err()
        .to_string()
        .starts_with("Not found: "));
}

// ── the graph ────────────────────────────────────────────────────────────

#[test]
fn notes_graph_returns_a_node_for_every_note() {
    let db = new_db();
    let target = saved(&db, "Target Note", "prose");
    let source = saved(&db, "Source", "See [[Target Note]].");

    let graph = notes_graph_inner(&db).unwrap();

    assert_eq!(graph.nodes.len(), 2);
    assert_eq!(graph.edges.len(), 1);
    assert_eq!(graph.edges[0].source_id, source.id);
    assert_eq!(
        graph.edges[0].target,
        LinkTarget::Note {
            id: target.id.clone()
        }
    );
}

// ── the daily note ───────────────────────────────────────────────────────

#[test]
fn notes_daily_is_stable_and_rejects_a_malformed_date() {
    let db = new_db();

    let first = notes_daily_inner(&db, "2026-01-01").unwrap();
    let second = notes_daily_inner(&db, "2026-01-01").unwrap();
    assert_eq!(first.id, second.id);
    assert_eq!(first.title, "2026-01-01");

    for bad in ["", "2026-1-1", "today", "2026-01-01 10:00"] {
        let err = notes_daily_inner(&db, bad).unwrap_err().to_string();
        assert!(
            err.starts_with("Invalid argument: "),
            "date {bad:?} must be rejected, got: {err}"
        );
    }
}

// ── templates ────────────────────────────────────────────────────────────

#[test]
fn notes_templates_lists_the_catalogue() {
    let templates = notes_templates_inner();

    let ids: Vec<&str> = templates.iter().map(|template| template.id).collect();
    assert_eq!(ids, vec!["meeting", "study", "summary", "daily"]);
}

// ── export ───────────────────────────────────────────────────────────────

#[test]
fn notes_export_rejects_every_unknown_format_by_name() {
    let db = new_db();
    for format in ["pdf", "PDF", "rtf", "", "markdown "] {
        let err = notes_export_inner(&db, &[], format)
            .unwrap_err()
            .to_string();
        assert!(
            err.starts_with("Invalid argument: "),
            "format {format:?} must be rejected, got: {err}"
        );
    }
}

#[test]
fn notes_export_writes_each_supported_format() {
    let db = new_db();
    let note = saved(&db, "First", "# Heading");

    let markdown = notes_export_inner(&db, std::slice::from_ref(&note.id), "markdown").unwrap();
    assert_eq!(markdown, "# First\n\n# Heading");

    let text = notes_export_inner(&db, std::slice::from_ref(&note.id), "text").unwrap();
    assert_eq!(text, "First\n\n# Heading");

    let html = notes_export_inner(&db, std::slice::from_ref(&note.id), "html").unwrap();
    assert!(html.contains("<h1>First</h1>"));
    assert!(html.contains("<h1>Heading</h1>"));
}

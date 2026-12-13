//! The organiser's tests.
//!
//! They run against an in-memory SQLite database and a temporary folder, and
//! they read the *behaviour* rather than the internals: what a rule proposes,
//! what a template renders, what a restore does when it was not confirmed.
//!
//! The three that must exist are here, in the shape the brief names them:
//! a rule that would move a document where it already is proposes nothing; a
//! template with a missing field renders an empty string where the field was;
//! and a restore that was not confirmed changes nothing and says so.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use super::*;
use crate::database::models::CreateDocumentParams;
use crate::database::Database;
use crate::services::library;
use crate::services::organise::{self, FilenameFields, ImportState, OrganiseRule, RuleMatch};

// â”€â”€ The fixtures â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/// A test database with the library's own schema in place.
fn test_database() -> Database {
    library::test_database().expect("an in-memory database")
}

/// A folder that removes itself when the test ends.
struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(name: &str) -> Self {
        let path =
            std::env::temp_dir().join(format!("papyrus-organise-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("a temporary directory");
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

/// Adds a document to the library.
fn add_document(db: &Database, title: &str, path: &str, hash: &str) -> String {
    library::create(
        db,
        CreateDocumentParams {
            title: title.into(),
            author: "Frank Herbert".into(),
            path: path.into(),
            hash: hash.into(),
            pages: 412,
            file_size: 1024,
            cover_path: None,
            subject: None,
            keywords: None,
            creator: None,
            producer: None,
        },
    )
    .expect("the document")
    .id
}

/// Adds a collection to the library.
fn add_collection(db: &Database, name: &str) -> String {
    library::create_collection(db, name, None, None, None, None)
        .expect("the collection")
        .id
}

/// A rule that files documents into a collection.
fn rule(id: &str, name_contains: &str, move_to: &str) -> OrganiseRule {
    OrganiseRule {
        id: id.into(),
        name: format!("{name_contains} to {move_to}"),
        rule_match: RuleMatch::NameContains(name_contains.into()),
        move_to: move_to.into(),
        enabled: true,
    }
}

/// Builds a minimal but structurally valid PDF with the given page count.
///
/// Written by hand rather than read from a fixture, so the suite keeps no
/// binary files on disk.
fn write_pdf(dir: &Path, name: &str, pages: usize, title: Option<&str>) -> PathBuf {
    let first_page_obj = 5;
    let last_page_obj = 5 + pages - 1;
    let info_num = 5 + pages;

    let kids: Vec<String> = (first_page_obj..=last_page_obj)
        .map(|n| format!("{n} 0 R"))
        .collect();

    let mut objects: Vec<String> = vec![
        format!(
            "<< /Type /Catalog /Pages 2 0 R{} >>",
            if title.is_some() {
                format!(" /Info {info_num} 0 R")
            } else {
                String::new()
            }
        ),
        format!(
            "<< /Type /Pages /Count {pages} /Kids [{}] >>",
            kids.join(" ")
        ),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
        "<< /Length 44 >>\nstream\nBT /F1 12 Tf 72 720 Td (Page) Tj ET\nendstream".to_string(),
    ];

    for _ in first_page_obj..=last_page_obj {
        objects.push(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] \
             /Resources << /Font << /F1 3 0 R >> >> /Contents 4 0 R >>"
                .to_string(),
        );
    }

    if let Some(t) = title {
        objects.push(format!("<< /Title ({t}) /Producer (papyrus-test) >>"));
    }

    let mut out = String::from("%PDF-1.7\n");
    out.push_str(
        &[0x25u8, 0xE2, 0xE3, 0xCF, 0xD3, 0x0A]
            .iter()
            .map(|b| *b as char)
            .collect::<String>(),
    );
    let mut offsets = Vec::with_capacity(objects.len());
    for (i, obj) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.push_str(&format!("{} 0 obj\n{obj}\nendobj\n", i + 1));
    }

    let startxref = out.len();
    out.push_str(&format!("xref\n0 {}\n", offsets.len() + 1));
    out.push_str("0000000000 65535 f \n");
    for pos in &offsets {
        out.push_str(&format!("{pos:010} 00000 n \n"));
    }
    out.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R{} >>\nstartxref\n{startxref}\n%%EOF\n",
        offsets.len() + 1,
        if title.is_some() {
            format!(" /Info {info_num} 0 R")
        } else {
            String::new()
        }
    ));

    let path = dir.join(name);
    std::fs::write(&path, out.as_bytes()).expect("the pdf file");
    path
}

// â”€â”€ The rules â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

#[test]
fn a_rule_that_would_move_a_document_where_it_already_is_proposes_nothing() {
    let db = test_database();
    let drafts = add_collection(&db, "Drafts");
    let document = add_document(&db, "Chapter one", "/books/chapter-one-draft.pdf", "h1");
    library::add_to_collection(&db, &document, &drafts).expect("filed");

    let effects = apply_rules_inner(&db, &[rule("r1", "draft", &drafts)]).expect("the proposals");

    assert!(
        effects.is_empty(),
        "a document that is already in the collection the rule names must not be proposed, got {effects:?}"
    );
}

#[test]
fn a_rule_that_would_move_a_document_elsewhere_proposes_exactly_one_effect() {
    let db = test_database();
    let drafts = add_collection(&db, "Drafts");
    let reading = add_collection(&db, "Reading");
    let document = add_document(&db, "Chapter one", "/books/chapter-one-draft.pdf", "h1");
    library::add_to_collection(&db, &document, &reading).expect("filed");

    let effects = apply_rules_inner(&db, &[rule("r1", "draft", &drafts)]).expect("the proposals");

    assert_eq!(effects.len(), 1, "exactly one proposal, got {effects:?}");
    assert_eq!(effects[0].document_id, document);
    assert_eq!(effects[0].to_collection, drafts);
    assert_eq!(effects[0].from_collection, Some(reading));
    assert_eq!(effects[0].rule_id, "r1");
}

#[test]
fn a_rule_that_matches_nothing_proposes_nothing() {
    let db = test_database();
    let drafts = add_collection(&db, "Drafts");
    add_document(&db, "Chapter one", "/books/chapter-one.pdf", "h1");

    let effects = apply_rules_inner(&db, &[rule("r1", "draft", &drafts)]).expect("the proposals");

    assert!(effects.is_empty(), "got {effects:?}");
}

#[test]
fn a_rule_that_points_at_a_collection_that_is_not_there_proposes_nothing() {
    let db = test_database();
    add_document(&db, "Chapter one", "/books/chapter-one-draft.pdf", "h1");

    let effects = apply_rules_inner(&db, &[rule("r1", "draft", "no-such-collection")])
        .expect("the proposals");

    assert!(effects.is_empty(), "got {effects:?}");
}

#[test]
fn a_rule_that_is_switched_off_proposes_nothing() {
    let db = test_database();
    let drafts = add_collection(&db, "Drafts");
    add_document(&db, "Chapter one", "/books/chapter-one-draft.pdf", "h1");

    let mut disabled = rule("r1", "draft", &drafts);
    disabled.enabled = false;

    let effects = apply_rules_inner(&db, &[disabled]).expect("the proposals");

    assert!(effects.is_empty(), "got {effects:?}");
}

#[test]
fn applying_the_proposals_moves_the_documents() {
    let db = test_database();
    let drafts = add_collection(&db, "Drafts");
    let reading = add_collection(&db, "Reading");
    let document = add_document(&db, "Chapter one", "/books/chapter-one-draft.pdf", "h1");
    library::add_to_collection(&db, &document, &reading).expect("filed");

    let effects = apply_rules_inner(&db, &[rule("r1", "draft", &drafts)]).expect("the proposals");
    let moved = apply_effects_inner(&db, &effects).expect("the move");

    assert_eq!(moved, 1, "one document moved");
    let collections = library::list_collections(&db).expect("the collections");
    let drafts_count = collections
        .iter()
        .find(|node| node.collection.id == drafts)
        .map(|node| node.collection.document_count)
        .unwrap_or(Some(0));
    assert_eq!(drafts_count, Some(1), "the document is filed in Drafts");
}

#[test]
fn applying_the_same_proposals_twice_moves_nothing_the_second_time() {
    let db = test_database();
    let drafts = add_collection(&db, "Drafts");
    add_document(&db, "Chapter one", "/books/chapter-one-draft.pdf", "h1");

    let effects = apply_rules_inner(&db, &[rule("r1", "draft", &drafts)]).expect("the proposals");
    assert_eq!(
        apply_effects_inner(&db, &effects).expect("the first move"),
        1
    );
    assert_eq!(
        apply_effects_inner(&db, &effects).expect("the second move"),
        0,
        "the same proposal must not move a document twice"
    );
}

#[test]
fn a_proposal_for_a_document_that_is_not_there_is_refused() {
    let db = test_database();
    let drafts = add_collection(&db, "Drafts");
    let effects = vec![organise::RuleEffect {
        document_id: "no-such-document".into(),
        from_collection: None,
        to_collection: drafts,
        rule_id: "r1".into(),
    }];

    let error = apply_effects_inner(&db, &effects).expect_err("the proposal is refused");

    assert!(
        matches!(error, AppError::NotFound(_)),
        "expected NotFound, got {error:?}"
    );
}

#[test]
fn the_rules_are_remembered_between_calls() {
    let db = test_database();
    let drafts = add_collection(&db, "Drafts");
    let stored = rule("r1", "draft", &drafts);

    set_rules_inner(&db, std::slice::from_ref(&stored)).expect("the rules are saved");

    let read_back = rules_inner(&db).expect("the rules are read");
    assert_eq!(read_back, vec![stored]);
}

// â”€â”€ The filename template â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

#[test]
fn a_template_with_a_missing_field_renders_an_empty_string_where_the_field_was() {
    let mut fields: FilenameFields = BTreeMap::new();
    fields.insert("title".to_string(), "Dune".to_string());

    let rendered = render_filename_inner("{author} - {title}", &fields).expect("the filename");

    assert_eq!(
        rendered, " - Dune",
        "the missing author must render as an empty string, not as the placeholder"
    );
    assert!(
        !rendered.contains('{') && !rendered.contains('}'),
        "the rendered name must not carry a placeholder, got {rendered:?}"
    );
}

#[test]
fn a_template_renders_every_field_it_is_given() {
    let mut fields: FilenameFields = BTreeMap::new();
    fields.insert("author".to_string(), "Frank Herbert".to_string());
    fields.insert("title".to_string(), "Dune".to_string());
    fields.insert("year".to_string(), "1965".to_string());

    let rendered =
        render_filename_inner("{author} - {title} ({year})", &fields).expect("the filename");

    assert_eq!(rendered, "Frank Herbert - Dune (1965)");
}

#[test]
fn a_template_with_no_pattern_is_refused() {
    let error =
        render_filename_inner("   ", &FilenameFields::new()).expect_err("the template is refused");
    assert!(
        matches!(error, AppError::InvalidArgument(_)),
        "got {error:?}"
    );
}

#[test]
fn an_unclosed_brace_is_text_and_not_a_placeholder() {
    let rendered = render_filename_inner("Dune {", &FilenameFields::new()).expect("the filename");
    assert_eq!(rendered, "Dune {");
}

#[test]
fn the_templates_are_remembered_between_calls() {
    let db = test_database();
    let template = organise::FilenameTemplate {
        id: "t1".into(),
        pattern: "{author} - {title}".into(),
    };

    set_templates_inner(&db, std::slice::from_ref(&template)).expect("the templates are saved");

    assert_eq!(
        templates_inner(&db).expect("the templates are read"),
        vec![template]
    );
}

// â”€â”€ The series â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

#[test]
fn the_books_of_a_series_come_back_in_reading_order() {
    let db = test_database();
    let three = add_document(&db, "Dune, Book 3", "/books/dune-3.pdf", "h3");
    let one = add_document(&db, "Dune, Book 1", "/books/dune-1.pdf", "h1");
    let two = add_document(&db, "Dune, Book 2", "/books/dune-2.pdf", "h2");

    let order = series_order_inner(&db, "Dune").expect("the order");

    let ids: Vec<&str> = order
        .iter()
        .map(|entry| entry.document_id.as_str())
        .collect();
    assert_eq!(ids, vec![one.as_str(), two.as_str(), three.as_str()]);
    assert_eq!(order[0].position, 1);
    assert_eq!(order[2].position, 3);
    assert_eq!(order[0].volume, Some("1".to_string()));
}

#[test]
fn a_series_with_one_book_is_a_series_of_one() {
    let db = test_database();
    add_document(&db, "Neuromancer", "/books/neuromancer.pdf", "h1");

    let order = series_order_inner(&db, "Neuromancer").expect("the order");

    assert_eq!(order.len(), 1);
    assert_eq!(order[0].position, 1);
}

#[test]
fn a_series_the_library_does_not_have_is_empty() {
    let db = test_database();
    add_document(&db, "Neuromancer", "/books/neuromancer.pdf", "h1");

    let order = series_order_inner(&db, "Foundation").expect("the order");

    assert!(order.is_empty(), "got {order:?}");
}

// â”€â”€ The cache â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

#[test]
fn the_cache_reports_what_it_holds_and_the_clear_gives_it_back() {
    let db = test_database();
    let dir = TempDir::new("cache");
    std::fs::create_dir_all(dir.path().join("cache")).expect("the cache folder");
    std::fs::write(dir.path().join("cache").join("page.png"), b"0123456789").expect("a file");

    let before = cache_status_inner(&db, dir.path()).expect("the cache status");
    assert_eq!(before.cache_bytes, 10, "the cache holds one ten-byte file");
    assert_eq!(before.cache_files, 1, "one file in the cache");

    let reclaimed = clear_cache_inner(&db, dir.path()).expect("the clear");

    assert_eq!(reclaimed, 10, "the clear reports the bytes it gave back");
    let after = cache_status_inner(&db, dir.path()).expect("the cache status");
    assert_eq!(after.cache_bytes, 0, "the cache is empty afterwards");
    assert_eq!(after.cache_files, 0);
}

// â”€â”€ The integrity check â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

#[test]
fn the_integrity_check_reports_a_sound_database_as_sound() {
    let db = test_database();
    add_document(&db, "Dune", "/books/dune.pdf", "h1");

    let report = integrity_check_inner(&db).expect("the report");

    assert!(report.ok, "a sound database is sound: {report:?}");
    assert!(report.problems.is_empty());
    assert!(report.foreign_key_problems.is_empty());
}

// â”€â”€ The export â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

#[test]
fn the_json_export_carries_the_documents_the_collections_and_the_tags() {
    let db = test_database();
    let collection = add_collection(&db, "Fiction");
    let document = add_document(&db, "Dune", "/books/dune.pdf", "h1");
    library::add_to_collection(&db, &document, &collection).expect("filed");
    library::create_tag(&db, "classics", None).expect("a tag");

    let json = export_database_inner(&db, "json").expect("the export");
    let parsed: serde_json::Value = serde_json::from_str(&json).expect("the export is JSON");

    assert_eq!(parsed["documents"].as_array().expect("documents").len(), 1);
    assert_eq!(
        parsed["collections"].as_array().expect("collections").len(),
        1
    );
    assert_eq!(parsed["tags"].as_array().expect("tags").len(), 1);
    assert_eq!(parsed["documents"][0]["title"], "Dune");
}

#[test]
fn the_csv_export_carries_every_table() {
    let db = test_database();
    let collection = add_collection(&db, "Fiction");
    let document = add_document(&db, "Dune, Messiah", "/books/dune-2.pdf", "h1");
    library::add_to_collection(&db, &document, &collection).expect("filed");
    library::create_tag(&db, "classics", None).expect("a tag");

    let csv = export_database_inner(&db, "csv").expect("the export");

    let header = csv.lines().next().expect("a header");
    assert_eq!(header, "table,id,key,value");
    assert!(
        csv.contains("documents,"),
        "the documents are in the export"
    );
    assert!(
        csv.contains("collections,"),
        "the collections are in the export"
    );
    assert!(csv.contains("tags,"), "the tags are in the export");
    assert!(csv.contains("Dune, Messiah"), "the title is in the export");
}

#[test]
fn an_export_format_that_is_not_one_of_the_two_is_refused() {
    let db = test_database();
    let error = export_database_inner(&db, "xml").expect_err("the format is refused");
    assert!(
        matches!(error, AppError::InvalidArgument(_)),
        "got {error:?}"
    );
}

// â”€â”€ The backup archive and the restore â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

#[test]
fn a_backup_archive_carries_the_library_in_one_file() {
    let db = test_database();
    let dir = TempDir::new("backup");
    add_document(&db, "Dune", "/books/dune.pdf", "h1");

    let output = dir.path().join("library.zip");
    let report = backup_archive_inner(
        &db,
        dir.path(),
        output.to_str().expect("a path"),
        &[dir.path().to_path_buf()],
    )
    .expect("the archive");

    assert!(output.is_file(), "the archive is a file on disk");
    assert_eq!(report.documents, 1, "the archive carries one document");
    assert!(report.bytes > 0, "the archive has bytes in it");
}

#[test]
fn a_restore_that_was_not_confirmed_changes_nothing_and_says_so() {
    let db = test_database();
    let dir = TempDir::new("restore-no");
    add_document(&db, "Dune", "/books/dune.pdf", "h1");

    let output = dir.path().join("library.zip");
    backup_archive_inner(
        &db,
        dir.path(),
        output.to_str().expect("a path"),
        &[dir.path().to_path_buf()],
    )
    .expect("the archive");

    // The library moves on after the archive was taken.
    add_document(&db, "Neuromancer", "/books/neuromancer.pdf", "h2");
    let before = library::list(&db, Default::default())
        .expect("the documents")
        .len();

    let report = restore_archive_inner(&db, &output, false, &[dir.path().to_path_buf()])
        .expect("the report");

    assert!(!report.applied, "the restore was not applied");
    assert!(
        report.reason.contains("not confirmed"),
        "the report says why, got {:?}",
        report.reason
    );
    let after = library::list(&db, Default::default())
        .expect("the documents")
        .len();
    assert_eq!(after, before, "the library is exactly as it was");
}

#[test]
fn a_restore_from_an_archive_puts_the_documents_back() {
    let db = test_database();
    let dir = TempDir::new("restore-yes");
    add_document(&db, "Dune", "/books/dune.pdf", "h1");
    let output = dir.path().join("library.zip");
    backup_archive_inner(
        &db,
        dir.path(),
        output.to_str().expect("a path"),
        &[dir.path().to_path_buf()],
    )
    .expect("the archive");

    // The library moves on after the archive was taken.
    add_document(&db, "Neuromancer", "/books/neuromancer.pdf", "h2");

    let report =
        restore_archive_inner(&db, &output, true, &[dir.path().to_path_buf()]).expect("the report");

    assert!(report.applied, "the restore was applied");
    assert_eq!(report.documents, 1, "the archive carried one document");
    let titles: Vec<String> = library::list(&db, Default::default())
        .expect("the documents")
        .into_iter()
        .map(|document| document.title)
        .collect();
    assert_eq!(
        titles,
        vec!["Dune".to_string()],
        "the library is the one the archive was taken from"
    );
}

#[test]
fn a_file_that_is_not_an_archive_is_refused_by_name() {
    let db = test_database();
    let dir = TempDir::new("not-an-archive");
    let path = dir.path().join("notes.txt");
    std::fs::write(&path, b"this is not a zip file at all").expect("the file");

    let error = restore_archive_inner(&db, &path, true, &[dir.path().to_path_buf()])
        .expect_err("the archive is refused");

    assert!(
        matches!(error, AppError::InvalidArgument(_)),
        "expected InvalidArgument, got {error:?}"
    );
}

// â”€â”€ The archives â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

#[test]
fn an_archive_is_browsed_without_being_expanded() {
    let db = test_database();
    let dir = TempDir::new("browse");
    add_document(&db, "Dune", "/books/dune.pdf", "h1");

    let output = dir.path().join("library.zip");
    backup_archive_inner(
        &db,
        dir.path(),
        output.to_str().expect("a path"),
        &[dir.path().to_path_buf()],
    )
    .expect("the archive");

    let entries = browse_archive_inner(&output, &[dir.path().to_path_buf()]).expect("the entries");

    let names: Vec<&str> = entries.iter().map(|entry| entry.name.as_str()).collect();
    assert!(names.contains(&"papyrus.db"), "got {names:?}");
    assert!(names.contains(&"manifest.json"), "got {names:?}");
    assert!(
        entries.iter().all(|entry| entry.size > 0),
        "every entry knows its size without being expanded"
    );
}

#[test]
fn an_archive_is_expanded_into_a_folder() {
    let db = test_database();
    let dir = TempDir::new("extract");
    add_document(&db, "Dune", "/books/dune.pdf", "h1");

    let output = dir.path().join("library.zip");
    backup_archive_inner(
        &db,
        dir.path(),
        output.to_str().expect("a path"),
        &[dir.path().to_path_buf()],
    )
    .expect("the archive");

    let target = dir.path().join("expanded");
    let written = extract_archive_inner(&output, &target, &[dir.path().to_path_buf()])
        .expect("the expansion");

    assert!(written >= 2, "the archive holds two files, wrote {written}");
    assert!(
        target.join("papyrus.db").is_file(),
        "the database was written"
    );
}

#[test]
fn an_archive_entry_that_would_escape_the_folder_is_refused_by_name() {
    let dir = TempDir::new("escape");
    // A hand-built archive whose entry name walks out of the target folder.
    let name = "../escaped.txt";
    let content = b"nope".to_vec();
    let archive = build_stored_zip(&[(name.to_string(), content)]);
    let path = dir.path().join("evil.zip");
    std::fs::write(&path, &archive).expect("the archive");

    let target = dir.path().join("expanded");
    let error = extract_archive_inner(&path, &target, &[dir.path().to_path_buf()])
        .expect_err("the entry is refused");

    let message = error.to_string();
    assert!(
        message.contains("escaped.txt"),
        "the error names the entry, got {message}"
    );
    assert!(
        !dir.path().join("escaped.txt").exists(),
        "nothing was written outside the folder"
    );
}

/// Builds a zip file with stored entries, for the tests that need one.
fn build_stored_zip(files: &[(String, Vec<u8>)]) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::new();
    let mut directory: Vec<u8> = Vec::new();
    let mut count = 0u16;

    for (name, content) in files {
        let offset = out.len() as u32;
        let crc = crc32_of(content);
        let name_bytes = name.as_bytes();

        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&(content.len() as u32).to_le_bytes());
        out.extend_from_slice(&(content.len() as u32).to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(content);

        directory.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        directory.extend_from_slice(&20u16.to_le_bytes());
        directory.extend_from_slice(&20u16.to_le_bytes());
        directory.extend_from_slice(&0u16.to_le_bytes());
        directory.extend_from_slice(&0u16.to_le_bytes());
        directory.extend_from_slice(&0u16.to_le_bytes());
        directory.extend_from_slice(&0u16.to_le_bytes());
        directory.extend_from_slice(&crc.to_le_bytes());
        directory.extend_from_slice(&(content.len() as u32).to_le_bytes());
        directory.extend_from_slice(&(content.len() as u32).to_le_bytes());
        directory.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        directory.extend_from_slice(&0u16.to_le_bytes());
        directory.extend_from_slice(&0u16.to_le_bytes());
        directory.extend_from_slice(&0u16.to_le_bytes());
        directory.extend_from_slice(&0u16.to_le_bytes());
        directory.extend_from_slice(&0u32.to_le_bytes());
        directory.extend_from_slice(&offset.to_le_bytes());
        directory.extend_from_slice(name_bytes);

        count += 1;
    }

    let directory_offset = out.len() as u32;
    let directory_size = directory.len() as u32;
    out.extend_from_slice(&directory);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&directory_size.to_le_bytes());
    out.extend_from_slice(&directory_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

/// The CRC-32 of a buffer.
fn crc32_of(data: &[u8]) -> u32 {
    let mut table = [0u32; 256];
    for (index, slot) in table.iter_mut().enumerate() {
        let mut value = index as u32;
        for _ in 0..8 {
            value = if value & 1 == 1 {
                0xEDB8_8320 ^ (value >> 1)
            } else {
                value >> 1
            };
        }
        *slot = value;
    }
    let mut crc = 0xFFFF_FFFFu32;
    for byte in data {
        crc = table[((crc ^ u32::from(*byte)) & 0xFF) as usize] ^ (crc >> 8);
    }
    crc ^ 0xFFFF_FFFF
}

// â”€â”€ The deflate decoder â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/// A bit writer, least-significant bit first.
#[derive(Default)]
struct BitWriter {
    out: Vec<u8>,
    buffer: u32,
    count: u32,
}

impl BitWriter {
    fn put_bits(&mut self, value: u32, count: u32) {
        for index in 0..count {
            self.buffer |= ((value >> index) & 1) << self.count;
            self.count += 1;
            if self.count == 8 {
                self.out.push(self.buffer as u8);
                self.buffer = 0;
                self.count = 0;
            }
        }
    }

    /// Writes a Huffman code, most-significant bit first.
    fn put_code(&mut self, code: u32, length: u32) {
        for index in (0..length).rev() {
            self.put_bits((code >> index) & 1, 1);
        }
    }

    fn finish(mut self) -> Vec<u8> {
        if self.count > 0 {
            self.out.push(self.buffer as u8);
        }
        self.out
    }
}

/// A deflate stream that uses the fixed Huffman table.
fn deflate_fixed(text: &[u8]) -> Vec<u8> {
    let mut writer = BitWriter::default();
    writer.put_bits(1, 1); // the last block
    writer.put_bits(1, 2); // fixed Huffman
    for byte in text {
        if *byte < 144 {
            writer.put_code(0x30 + u32::from(*byte), 8);
        } else {
            writer.put_code(0x190 + (u32::from(*byte) - 144), 9);
        }
    }
    writer.put_code(0, 7); // the end-of-block symbol
    writer.finish()
}

/// A deflate stream that stores its data.
fn deflate_stored(text: &[u8]) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::new();
    out.push(0x01); // the last block, stored
    out.extend_from_slice(&(text.len() as u16).to_le_bytes());
    out.extend_from_slice(&(!(text.len() as u16)).to_le_bytes());
    out.extend_from_slice(text);
    out
}

#[test]
fn a_fixed_huffman_stream_is_expanded_back_to_its_text() {
    let text = b"Papyrus Reader expands compressed archives. Hello, world!";
    let compressed = deflate_fixed(text);

    let expanded = inflate_for_test(&compressed, text.len()).expect("the expansion");

    assert_eq!(expanded, text.to_vec());
}

#[test]
fn a_stored_stream_is_expanded_back_to_its_text() {
    let text = b"stored blocks are deflate too";
    let compressed = deflate_stored(text);

    let expanded = inflate_for_test(&compressed, text.len()).expect("the expansion");

    assert_eq!(expanded, text.to_vec());
}

#[test]
fn a_stream_that_is_not_deflate_is_refused() {
    let error = inflate_for_test(&[0xFF, 0xFF, 0xFF], 3).expect_err("the stream is refused");
    assert!(
        matches!(error, AppError::InvalidArgument(_)),
        "got {error:?}"
    );
}

/// The service's inflate, reached from the test module.
fn inflate_for_test(data: &[u8], expected: usize) -> AppResult<Vec<u8>> {
    organise::inflate(data, expected)
}

// â”€â”€ The links and the notes â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

#[test]
fn two_documents_can_be_linked_as_related() {
    let db = test_database();
    let first = add_document(&db, "Dune", "/books/dune.pdf", "h1");
    let second = add_document(&db, "Dune, Messiah", "/books/dune-2.pdf", "h2");

    link_documents_inner(&db, &first, &second).expect("the link");

    assert_eq!(
        related_documents_inner(&db, &first).expect("the links"),
        vec![second.clone()],
        "the link is there"
    );
    assert_eq!(
        related_documents_inner(&db, &second).expect("the links"),
        vec![first.clone()],
        "the link works from either side"
    );
}

#[test]
fn linking_a_document_to_itself_is_refused() {
    let db = test_database();
    let document = add_document(&db, "Dune", "/books/dune.pdf", "h1");

    let error = link_documents_inner(&db, &document, &document).expect_err("the link is refused");

    assert!(
        matches!(error, AppError::InvalidArgument(_)),
        "got {error:?}"
    );
}

#[test]
fn a_document_note_is_written_and_read_back() {
    let db = test_database();
    let document = add_document(&db, "Dune", "/books/dune.pdf", "h1");

    let written = document_note_inner(&db, &document, Some("Starts with the spice."))
        .expect("the note is written");

    assert_eq!(written, "Starts with the spice.");
    assert_eq!(
        document_note_inner(&db, &document, None).expect("the note is read"),
        "Starts with the spice."
    );
}

#[test]
fn reading_a_note_does_not_change_it() {
    let db = test_database();
    let document = add_document(&db, "Dune", "/books/dune.pdf", "h1");
    document_note_inner(&db, &document, Some("A note.")).expect("the note is written");

    document_note_inner(&db, &document, None).expect("the note is read");

    assert_eq!(
        document_note_inner(&db, &document, None).expect("the note is read"),
        "A note.",
        "reading a note must not clear it"
    );
}

#[test]
fn an_empty_note_clears_the_note() {
    let db = test_database();
    let document = add_document(&db, "Dune", "/books/dune.pdf", "h1");
    document_note_inner(&db, &document, Some("A note.")).expect("the note is written");

    let cleared = document_note_inner(&db, &document, Some("  ")).expect("the note is cleared");

    assert_eq!(cleared, "", "the note is gone");
}

// â”€â”€ The checksum â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

#[test]
fn a_checksum_says_whether_the_library_already_holds_the_file() {
    let db = test_database();
    let dir = TempDir::new("checksum");
    let path = dir.path().join("dune.pdf");
    std::fs::write(&path, b"the bytes of a book").expect("the file");

    let unknown = checksum_inner(&db, &path, &[dir.path().to_path_buf()]).expect("the checksum");
    assert_eq!(
        unknown.sha256.len(),
        64,
        "a SHA-256 renders as 64 hex characters"
    );
    assert!(!unknown.known, "the library does not hold this file");
    assert_eq!(unknown.document_id, None);

    let document = add_document(&db, "Dune", "/books/dune.pdf", &unknown.sha256);
    let known = checksum_inner(&db, &path, &[dir.path().to_path_buf()]).expect("the checksum");
    assert!(known.known, "the library holds this file");
    assert_eq!(known.document_id, Some(document));
}

#[test]
fn a_checksum_of_a_file_that_is_not_there_is_not_found() {
    let db = test_database();
    let missing = TempDir::new("checksum-missing");
    let error = checksum_inner(
        &db,
        &missing.path().join("such.pdf"),
        &[missing.path().to_path_buf()],
    )
    .expect_err("the file");
    assert!(matches!(error, AppError::NotFound(_)), "got {error:?}");
}

// â”€â”€ The import queue â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

#[test]
fn a_queued_import_ends_in_the_library() {
    let db = test_database();
    let dir = TempDir::new("import");
    let path = write_pdf(dir.path(), "dune.pdf", 2, Some("Dune"));

    let job = enqueue_import_inner(&db, &path, &[dir.path().to_path_buf()]).expect("the job");
    assert_eq!(job.state, ImportState::Queued, "the job starts queued");
    assert!(job.bytes > 0, "the job knows how big the file is");

    let finished = import_progress_inner(&db, &job.id).expect("the progress");
    assert_eq!(finished.state, ImportState::Done, "the import finished");
    assert_eq!(
        library::list(&db, Default::default())
            .expect("the documents")
            .len(),
        1,
        "the document is in the library"
    );
}

#[test]
fn asking_for_the_progress_of_a_finished_import_does_not_import_it_twice() {
    let db = test_database();
    let dir = TempDir::new("import-twice");
    let path = write_pdf(dir.path(), "dune.pdf", 2, Some("Dune"));

    let job = enqueue_import_inner(&db, &path, &[dir.path().to_path_buf()]).expect("the job");
    import_progress_inner(&db, &job.id).expect("the first run");

    let again = import_progress_inner(&db, &job.id).expect("the second run");

    assert_eq!(again.state, ImportState::Done);
    assert_eq!(
        library::list(&db, Default::default())
            .expect("the documents")
            .len(),
        1,
        "the file was imported once"
    );
}

#[test]
fn a_file_that_is_already_at_a_known_path_is_a_conflict_and_names_the_file() {
    let db = test_database();
    let dir = TempDir::new("conflict");
    let path = write_pdf(dir.path(), "dune.pdf", 1, Some("One"));
    // The library already has a *different* file at that path.
    let occupant = add_document(
        &db,
        "Something else",
        path.to_str().expect("a path"),
        "other-hash",
    );

    let job = enqueue_import_inner(&db, &path, &[dir.path().to_path_buf()]).expect("the job");

    match job.state {
        ImportState::Conflict { existing_path } => {
            assert_eq!(
                existing_path,
                path.to_str().expect("a path"),
                "the conflict names the file that is already there"
            );
        }
        other => panic!("a file at a known path must be a conflict, got {other:?}"),
    }
    let _ = occupant;
}

#[test]
fn the_progress_of_a_job_that_is_not_there_is_not_found() {
    let db = test_database();
    let error = import_progress_inner(&db, "no-such-job").expect_err("the job");
    assert!(matches!(error, AppError::NotFound(_)), "got {error:?}");
}

// â”€â”€ The paths â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

#[test]
fn a_path_that_walks_out_of_its_folder_is_refused_by_name() {
    let roots = vec![PathBuf::from("/books")];
    let error = organise::ensure_in_allowed_roots(Path::new("/books/../etc/passwd"), &roots)
        .expect_err("the path is refused");
    assert!(
        error.to_string().contains(".."),
        "the error names the traversal, got {error}"
    );
}

#[test]
fn a_path_outside_the_folders_the_app_may_touch_is_refused_by_name() {
    let inside = std::env::temp_dir().join("papyrus-organise-allowed");
    let outside = std::env::temp_dir()
        .join("papyrus-organise-elsewhere")
        .join("private.txt");
    let roots = vec![inside];
    let error =
        organise::ensure_in_allowed_roots(&outside, &roots).expect_err("the path is refused");
    assert!(
        error.to_string().contains("private.txt"),
        "the error names the path, got {error}"
    );
}

#[test]
fn a_path_inside_a_folder_the_app_may_touch_is_accepted() {
    let base = std::env::temp_dir().join("papyrus-organise-allowed");
    let roots = vec![base.clone()];
    organise::ensure_in_allowed_roots(&base.join("dune.pdf"), &roots)
        .expect("the path is accepted");
}

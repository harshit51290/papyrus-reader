//! The command surface for document properties, permissions and links.
//!
//! These tests drive the private `*_inner` functions rather than the Tauri
//! commands, so they run without a Tauri runtime — the same reason the
//! commands are written as two-line shells over them.
//!
//! Every fixture is built here, with `lopdf`, and written to a temporary
//! directory. Nothing is read from the repository: a committed binary fixture
//! is a file nobody can review and everybody has to keep in sync.

use super::*;

use crate::database::models::CreateDocumentParams;
use crate::services::library;
use lopdf::dictionary;
use std::path::{Path, PathBuf};

/// Builds a one-page PDF with no annotations.
fn write_plain_pdf(dir: &Path, name: &str) -> PathBuf {
    let mut document = lopdf::Document::with_version("1.7");
    let pages_id = document.new_object_id();
    let page_id = document.add_object(dictionary! {
        "Type" => "Page",
        "Parent" => pages_id,
        "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
    });
    document.objects.insert(
        pages_id,
        lopdf::Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => vec![lopdf::Object::Reference(page_id)],
            "Count" => 1,
        }),
    );
    let catalog_id = document.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
    });
    document.trailer.set("Root", catalog_id);

    let path = dir.join(name);
    document.save(&path).unwrap();
    path
}

/// Builds a two-page PDF whose first page carries one link to the second page.
fn write_linked_pdf(dir: &Path, name: &str) -> PathBuf {
    let mut document = lopdf::Document::with_version("1.7");
    let pages_id = document.new_object_id();

    let mut page_ids = Vec::new();
    for _ in 0..2 {
        let page_id = document.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
        });
        page_ids.push(page_id);
    }

    let link_id = document.add_object(dictionary! {
        "Type" => "Annot",
        "Subtype" => "Link",
        "Rect" => vec![10.into(), 20.into(), 110.into(), 40.into()],
        "Dest" => vec![
            lopdf::Object::Reference(page_ids[1]),
            lopdf::Object::Name(b"XYZ".to_vec()),
            lopdf::Object::Null,
            700.into(),
            lopdf::Object::Null,
        ],
    });

    document.objects.insert(
        page_ids[0],
        lopdf::Object::Dictionary(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            "Annots" => vec![lopdf::Object::Reference(link_id)],
        }),
    );

    document.objects.insert(
        pages_id,
        lopdf::Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => page_ids.iter().map(|id| lopdf::Object::Reference(*id)).collect::<Vec<_>>(),
            "Count" => i64::try_from(page_ids.len()).unwrap(),
        }),
    );

    let catalog_id = document.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
    });
    document.trailer.set("Root", catalog_id);

    let path = dir.join(name);
    document.save(&path).unwrap();
    path
}

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("papyrus-commands-properties-{tag}"));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// An in-memory library with one document pointing at `path`.
fn library_with(db: &Database, path: &Path) -> String {
    library::create(
        db,
        CreateDocumentParams {
            title: "A Document".into(),
            author: String::new(),
            path: path.display().to_string(),
            hash: "hash-commands".into(),
            pages: 2,
            file_size: 0,
            cover_path: None,
            subject: None,
            keywords: None,
            creator: None,
            producer: None,
        },
    )
    .unwrap()
    .id
}

#[test]
fn a_javascript_uri_is_refused_at_the_command_boundary() {
    let err = document_check_external_uri_inner("javascript:alert(1)").unwrap_err();

    let message = err.to_string();
    assert!(
        message.contains("javascript"),
        "the error must name the scheme it refused: {message}"
    );
    assert!(matches!(err, crate::errors::AppError::InvalidArgument(_)));
}

#[test]
fn an_allowed_uri_passes_the_command_boundary() {
    assert!(document_check_external_uri_inner("https://example.com").is_ok());
}

#[test]
fn the_properties_of_an_unknown_document_are_an_error() {
    let db = Database::open_in_memory().unwrap();

    let err = document_properties_inner(&db, "no-such-document").unwrap_err();

    assert!(matches!(err, crate::errors::AppError::NotFound(_)));
}

#[test]
fn the_properties_are_read_from_the_file() {
    let dir = temp_dir("properties");
    let path = write_plain_pdf(&dir, "doc.pdf");
    let db = Database::open_in_memory().unwrap();
    let id = library_with(&db, &path);

    let properties = document_properties_inner(&db, &id).unwrap();

    assert_eq!(properties.version, "1.7");
    assert_eq!(properties.pages, 1);
    assert_eq!(
        properties.file_size,
        std::fs::metadata(&path).unwrap().len(),
        "the file size is the file's"
    );
    assert!(!properties.restricted);
}

#[test]
fn a_blank_title_is_refused_at_the_command_boundary() {
    let dir = temp_dir("blank-title");
    let path = write_plain_pdf(&dir, "doc.pdf");
    let db = Database::open_in_memory().unwrap();
    let id = library_with(&db, &path);

    let err = document_update_metadata_inner(
        &db,
        &id,
        &UpdateMetadataParams {
            title: Some("".into()),
            ..Default::default()
        },
    )
    .unwrap_err();

    assert!(matches!(err, crate::errors::AppError::InvalidArgument(_)));
}

#[test]
fn renaming_a_document_returns_the_renamed_row() {
    let dir = temp_dir("rename");
    let path = write_plain_pdf(&dir, "doc.pdf");
    let db = Database::open_in_memory().unwrap();
    let id = library_with(&db, &path);

    let updated = document_update_metadata_inner(
        &db,
        &id,
        &UpdateMetadataParams {
            title: Some("A Better Name".into()),
            author: Some("An Author".into()),
            ..Default::default()
        },
    )
    .unwrap();

    assert_eq!(updated.title, "A Better Name");
    assert_eq!(updated.author, "An Author");
}

#[test]
fn a_plain_file_reports_no_restrictions() {
    let dir = temp_dir("permissions");
    let path = write_plain_pdf(&dir, "doc.pdf");
    let db = Database::open_in_memory().unwrap();
    let id = library_with(&db, &path);

    let permissions = document_permissions_inner(&db, &id).unwrap();

    assert!(!permissions.encrypted);
    assert!(permissions.forbidden.is_empty());
}

#[test]
fn a_page_with_no_links_is_an_empty_list() {
    let dir = temp_dir("no-links");
    let path = write_plain_pdf(&dir, "doc.pdf");
    let db = Database::open_in_memory().unwrap();
    let id = library_with(&db, &path);

    let links = document_links_inner(&db, &id, 1).unwrap();

    assert!(links.is_empty());
}

#[test]
fn a_link_is_resolved_to_the_page_it_names() {
    let dir = temp_dir("resolve");
    let path = write_linked_pdf(&dir, "linked.pdf");
    let db = Database::open_in_memory().unwrap();
    let id = library_with(&db, &path);

    let links = document_links_inner(&db, &id, 1).unwrap();
    assert_eq!(links.len(), 1);

    let resolved = document_resolve_link_inner(&db, &id, 1, &links[0].id).unwrap();

    assert_eq!(resolved.page, 2);
    assert_eq!(resolved.y, Some(700.0));
}

#[test]
fn resolving_a_link_that_is_not_there_names_the_link() {
    let dir = temp_dir("missing-link");
    let path = write_linked_pdf(&dir, "linked.pdf");
    let db = Database::open_in_memory().unwrap();
    let id = library_with(&db, &path);

    let err = document_resolve_link_inner(&db, &id, 1, "42-0").unwrap_err();

    assert!(
        err.to_string().contains("42-0"),
        "the error must name the link: {err}"
    );
}

#[test]
fn a_page_that_does_not_exist_is_an_error() {
    let dir = temp_dir("no-page");
    let path = write_plain_pdf(&dir, "doc.pdf");
    let db = Database::open_in_memory().unwrap();
    let id = library_with(&db, &path);

    let err = document_links_inner(&db, &id, 99).unwrap_err();

    assert!(matches!(err, crate::errors::AppError::NotFound(_)));
}

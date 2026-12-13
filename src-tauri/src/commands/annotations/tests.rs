//! Tests for the annotation command surface (features 451–474, 477–479,
//! 488–494).
//!
//! Every command is a two-line shell over a private function that takes a
//! [`crate::database::Database`], so those inner functions are exercised here
//! directly — no Tauri runtime required.
//!
//! The fixtures are built here, with `lopdf`, rather than read from the
//! repository: a test that depends on a binary file is a test that breaks when
//! the file is regenerated, and a PDF that says what it is on the inside is
//! easier to reason about than one that has to be trusted.
//!
//! Expected values are derived from the requirement, never from a run of the
//! code under test.

use std::path::{Path, PathBuf};

use rusqlite::params;

use super::*;
use crate::database::models::{AnnotationRect, CreateAnnotationParams};
use crate::database::Database;
use crate::services::annotations;

// ── Fixtures ───────────────────────────────────────────────────────────

/// A directory of this test's own, emptied first.
fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("papyrus-annotations-{tag}"));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// Builds a PDF with one page per text, each page saying its own text.
fn make_document(page_texts: &[&str]) -> lopdf::Document {
    let mut doc = lopdf::Document::with_version("1.5");
    let pages_id = doc.new_object_id();

    let mut font = lopdf::Dictionary::new();
    font.set("Type", "Font");
    font.set("Subtype", "Type1");
    font.set("BaseFont", "Helvetica");
    let font_id = doc.add_object(font);

    let mut fonts = lopdf::Dictionary::new();
    fonts.set("F1", font_id);
    let mut resources = lopdf::Dictionary::new();
    resources.set("Font", fonts);
    let resources_id = doc.add_object(resources);

    let mut kids: Vec<lopdf::Object> = Vec::new();
    for text in page_texts {
        let content = format!("BT /F1 24 Tf 72 720 Td ({text}) Tj ET\n");
        let content_id = doc.add_object(lopdf::Stream::new(
            lopdf::Dictionary::new(),
            content.into_bytes(),
        ));

        let mut page = lopdf::Dictionary::new();
        page.set("Type", "Page");
        page.set("Parent", pages_id);
        page.set(
            "MediaBox",
            vec![
                lopdf::Object::Integer(0),
                lopdf::Object::Integer(0),
                lopdf::Object::Integer(595),
                lopdf::Object::Integer(842),
            ],
        );
        page.set("Resources", resources_id);
        page.set("Contents", content_id);
        let page_id = doc.add_object(page);
        kids.push(lopdf::Object::Reference(page_id));
    }

    let mut pages = lopdf::Dictionary::new();
    pages.set("Type", "Pages");
    pages.set("Kids", lopdf::Object::Array(kids));
    pages.set("Count", page_texts.len() as i64);
    doc.set_object(pages_id, pages);

    let mut catalog = lopdf::Dictionary::new();
    catalog.set("Type", "Catalog");
    catalog.set("Pages", pages_id);
    let catalog_id = doc.add_object(catalog);
    doc.trailer.set("Root", catalog_id);

    doc
}

/// Writes a PDF with one page per text.
fn write_pdf(dir: &Path, name: &str, page_texts: &[&str]) -> PathBuf {
    let mut doc = make_document(page_texts);
    let path = dir.join(name);
    doc.save(&path).unwrap();
    path
}

/// An in-memory database with two documents whose files really exist.
struct Fixture {
    db: Database,
    dir: PathBuf,
    document_id: String,
    other_document_id: String,
}

impl Fixture {
    fn new(tag: &str) -> Self {
        let db = Database::open_in_memory().unwrap();
        let dir = temp_dir(tag);
        let book = write_pdf(&dir, "book.pdf", &["page one", "page two"]);
        let other = write_pdf(&dir, "other.pdf", &["other page", "another page"]);

        {
            let conn = db.conn().lock().unwrap();
            for (id, title, path) in [
                ("doc", "Book", book.to_string_lossy().to_string()),
                ("other", "Other", other.to_string_lossy().to_string()),
            ] {
                conn.execute(
                    "INSERT INTO documents (id, title, path, hash) VALUES (?1, ?2, ?3, ?4)",
                    params![id, title, path, format!("hash-{id}")],
                )
                .unwrap();
            }
        }

        Self {
            db,
            dir,
            document_id: "doc".to_string(),
            other_document_id: "other".to_string(),
        }
    }

    fn rect(x: f64, y: f64, w: f64, h: f64) -> Vec<AnnotationRect> {
        vec![AnnotationRect { x, y, w, h }]
    }

    /// A mark of any type, with the default colour.
    fn mark(&self, page: i64, kind: &str, color: &str) -> Annotation {
        annotations::create(
            &self.db,
            CreateAnnotationParams {
                document_id: self.document_id.clone(),
                page_number: page,
                annotation_type: Some(kind.to_string()),
                color: Some(color.to_string()),
                selected_text: "a passage".to_string(),
                rects: Self::rect(0.1, 0.2, 0.3, 0.04),
                ..Default::default()
            },
        )
        .unwrap()
    }
}

fn all_annotations(db: &Database, document_id: &str) -> Vec<Annotation> {
    annotations::list(
        db,
        document_id,
        &AnnotationFilter::default(),
        AnnotationSort::Page,
    )
    .unwrap()
}

// ── Layers ─────────────────────────────────────────────────────────────

#[test]
fn setting_a_layer_files_the_mark_and_reads_it_back() {
    let f = Fixture::new("set-layer");
    let mark = f.mark(1, "highlight", "#facc15");

    annotation_set_layer_inner(&f.db, &mark.id, "Exam revision").unwrap();

    let stored = all_annotations(&f.db, &f.document_id);
    assert_eq!(stored[0].layer, "Exam revision");
}

#[test]
fn setting_the_layer_of_a_missing_mark_is_not_found() {
    let f = Fixture::new("set-layer-missing");

    let err = annotation_set_layer_inner(&f.db, "nope", "Exam").unwrap_err();
    assert!(matches!(err, crate::errors::AppError::NotFound(_)));
}

#[test]
fn the_layers_are_listed_with_their_counts() {
    let f = Fixture::new("layers");
    let first = f.mark(1, "highlight", "#facc15");
    f.mark(2, "highlight", "#facc15");
    let third = f.mark(3, "underline", "#facc15");

    annotation_set_layer_inner(&f.db, &first.id, "Exam").unwrap();
    annotation_set_layer_inner(&f.db, &third.id, "Exam").unwrap();

    let layers = annotation_layers_inner(&f.db, &f.document_id).unwrap();
    assert_eq!(
        layers.len(),
        2,
        "the default layer and the one that was named"
    );

    let exam = layers.iter().find(|l| l.name == "Exam").unwrap();
    assert_eq!(exam.count, 2);
    let default = layers.iter().find(|l| l.name.is_empty()).unwrap();
    assert_eq!(default.count, 1);
}

#[test]
fn listing_by_layer_returns_only_that_layer() {
    let f = Fixture::new("list-by-layer");
    let first = f.mark(1, "highlight", "#facc15");
    f.mark(2, "highlight", "#facc15");
    annotation_set_layer_inner(&f.db, &first.id, "Exam").unwrap();

    let exam = annotation_list_by_layer_inner(&f.db, &f.document_id, Some("Exam")).unwrap();
    assert_eq!(exam.len(), 1);
    assert_eq!(exam[0].id, first.id);

    let everything = annotation_list_by_layer_inner(&f.db, &f.document_id, None).unwrap();
    assert_eq!(everything.len(), 2, "no layer means every layer");
}

// ── Copying ────────────────────────────────────────────────────────────

#[test]
fn copying_to_another_page_keeps_the_geometry_and_makes_a_new_mark() {
    let f = Fixture::new("copy-page");
    let mark = f.mark(1, "highlight", "#facc15");

    let copy = annotation_copy_to_page_inner(&f.db, &mark.id, 2).unwrap();

    assert_eq!(copy.page_number, 2);
    assert_ne!(copy.id, mark.id, "the copy is a mark of its own");
    assert_eq!(
        copy.rects, mark.rects,
        "a fraction of the page is the same place"
    );
    assert_eq!(copy.color, mark.color);
}

#[test]
fn copying_to_another_document_files_the_mark_there() {
    let f = Fixture::new("copy-document");
    let mark = f.mark(1, "highlight", "#facc15");

    let copy = annotation_copy_to_document_inner(&f.db, &mark.id, &f.other_document_id).unwrap();

    assert_eq!(copy.document_id, f.other_document_id);
    assert_eq!(all_annotations(&f.db, &f.other_document_id).len(), 1);
    assert_eq!(
        all_annotations(&f.db, &f.document_id).len(),
        1,
        "the original stays"
    );
}

#[test]
fn copying_to_a_document_the_library_does_not_have_is_not_found() {
    let f = Fixture::new("copy-document-missing");
    let mark = f.mark(1, "highlight", "#facc15");

    let err = annotation_copy_to_document_inner(&f.db, &mark.id, "nowhere").unwrap_err();
    assert!(matches!(err, crate::errors::AppError::NotFound(_)));
}

// ── XFDF ───────────────────────────────────────────────────────────────

#[test]
fn an_xfdf_round_trip_preserves_the_page_the_colour_and_the_rectangle() {
    let f = Fixture::new("xfdf-round-trip");
    f.mark(2, "highlight", "#00ff00");

    let xfdf = annotation_export_xfdf_inner(&f.db, &f.document_id).unwrap();

    let report = annotation_import_xfdf_inner(&f.db, &f.other_document_id, &xfdf).unwrap();
    assert_eq!(report.imported, 1);

    let imported = all_annotations(&f.db, &f.other_document_id);
    assert_eq!(imported.len(), 1);
    assert_eq!(imported[0].page_number, 2, "the mark keeps its page");
    assert_eq!(imported[0].color, "#00ff00", "the mark keeps its colour");
    assert_eq!(imported[0].annotation_type, "highlight");

    // The rectangle went out as points and comes back as the fraction it was.
    let rect = imported[0].rects[0];
    assert!((rect.x - 0.1).abs() < 1e-3, "x came back as {}", rect.x);
    assert!((rect.y - 0.2).abs() < 1e-3, "y came back as {}", rect.y);
    assert!((rect.w - 0.3).abs() < 1e-3, "w came back as {}", rect.w);
    assert!((rect.h - 0.04).abs() < 1e-3, "h came back as {}", rect.h);
}

#[test]
fn an_xfdf_export_names_the_marks_page_in_adobe_s_own_numbering() {
    let f = Fixture::new("xfdf-pages");
    f.mark(1, "highlight", "#facc15");

    let xfdf = annotation_export_xfdf_inner(&f.db, &f.document_id).unwrap();

    // Adobe numbers pages from zero; the reader numbers them from one.
    assert!(xfdf.contains("page=\"0\""), "{xfdf}");
}

#[test]
fn an_xfdf_import_reports_what_it_could_not_read() {
    let f = Fixture::new("xfdf-skipped");
    let xfdf = "<xfdf><annotations>\
        <annotation page=\"0\" type=\"Highlight\" color=\"#facc15\" rect=\"10,10,20,20\"/>\
        <annotation page=\"0\" type=\"Sound\" color=\"#facc15\" rect=\"10,10,20,20\"/>\
        </annotations></xfdf>";

    let report = annotation_import_xfdf_inner(&f.db, &f.document_id, xfdf).unwrap();

    assert_eq!(report.imported, 1);
    assert_eq!(
        report.skipped.len(),
        1,
        "a sound annotation has no mark here"
    );
}

// ── The flattened copies ───────────────────────────────────────────────

#[test]
fn burning_in_draws_the_marks_into_the_copy() {
    let f = Fixture::new("burn-in");
    f.mark(1, "highlight", "#facc15");

    let output = f.dir.join("burned.pdf");
    let output_text = output.to_string_lossy().to_string();
    let report = annotation_burn_in_inner(&f.db, &f.document_id, &output_text).unwrap();
    assert_eq!(report.burned, 1);

    let burned = lopdf::Document::load(&output).unwrap();
    let page_id = burned.get_pages().into_values().next().unwrap();
    let burned_bytes = burned.get_page_content(page_id).unwrap();
    let content = String::from_utf8_lossy(&burned_bytes);

    assert!(
        content.contains(" re"),
        "the mark has to be drawn into the page: {content}"
    );

    // And the original is untouched: the marks live in the app, not the file.
    let original = lopdf::Document::load(f.dir.join("book.pdf")).unwrap();
    let original_page = original.get_pages().into_values().next().unwrap();
    let original_bytes = original.get_page_content(original_page).unwrap();
    let original_content = String::from_utf8_lossy(&original_bytes);
    assert!(!original_content.contains(" re"));
}

#[test]
fn a_picture_says_it_cannot_be_flattened_rather_than_drawing_an_empty_box() {
    let f = Fixture::new("burn-in-picture");
    annotations::create(
        &f.db,
        CreateAnnotationParams {
            document_id: f.document_id.clone(),
            page_number: 1,
            annotation_type: Some("signature".to_string()),
            selected_text: String::new(),
            rects: Fixture::rect(0.1, 0.2, 0.3, 0.04),
            geometry: Some(crate::database::models::AnnotationGeometry::Image {
                x: 0.1,
                y: 0.2,
                w: 0.3,
                h: 0.04,
                data: "AAAA".to_string(),
                mime: "image/png".to_string(),
            }),
            ..Default::default()
        },
    )
    .unwrap();

    let output = f.dir.join("burned-picture.pdf");
    let output_text = output.to_string_lossy().to_string();
    let report = annotation_burn_in_inner(&f.db, &f.document_id, &output_text).unwrap();

    assert_eq!(report.burned, 0);
    assert_eq!(report.skipped.len(), 1, "the report has to say so");
}

#[test]
fn a_clean_copy_is_the_document_without_any_marks() {
    let f = Fixture::new("clean");
    f.mark(1, "highlight", "#facc15");

    let output = f.dir.join("clean.pdf");
    let output_text = output.to_string_lossy().to_string();
    annotation_export_clean_inner(&f.db, &f.document_id, &output_text).unwrap();

    assert_eq!(
        std::fs::read(&output).unwrap(),
        std::fs::read(f.dir.join("book.pdf")).unwrap(),
        "the reader's marks live in the app, so a clean copy is the document itself"
    );
}

#[test]
fn an_output_that_is_not_a_pdf_is_refused() {
    let f = Fixture::new("clean-bad-output");
    f.mark(1, "highlight", "#facc15");

    let output = f.dir.join("clean.txt");
    let output_text = output.to_string_lossy().to_string();
    let err = annotation_export_clean_inner(&f.db, &f.document_id, &output_text).unwrap_err();
    assert!(matches!(err, crate::errors::AppError::InvalidArgument(_)));
}

// ── Saved signatures ───────────────────────────────────────────────────

#[test]
fn a_signature_is_saved_listed_and_deleted() {
    let f = Fixture::new("signatures");

    let saved = annotation_save_signature_inner(&f.db, "My signature", "aGVsbG8=").unwrap();
    assert_eq!(saved.name, "My signature");

    let listed = annotation_signatures_inner(&f.db).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, saved.id);

    annotation_delete_signature_inner(&f.db, &saved.id).unwrap();
    assert!(annotation_signatures_inner(&f.db).unwrap().is_empty());
}

#[test]
fn a_signature_that_is_not_base64_is_refused() {
    let f = Fixture::new("signatures-bad");

    let err = annotation_save_signature_inner(&f.db, "Broken", "not base64!").unwrap_err();
    assert!(matches!(err, crate::errors::AppError::InvalidArgument(_)));
}

#[test]
fn deleting_a_signature_that_is_not_there_is_not_found() {
    let f = Fixture::new("signatures-missing");

    let err = annotation_delete_signature_inner(&f.db, "nope").unwrap_err();
    assert!(matches!(err, crate::errors::AppError::NotFound(_)));
}

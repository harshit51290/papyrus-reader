//! Tests for the interoperability command surface (features 952, 954, 955,
//! 960, 961, 968, 974, 975).
//!
//! Every command is a two-line shell over a private function that takes a
//! [`crate::database::Database`], so those inner functions are exercised here
//! directly — no Tauri runtime required.
//!
//! The fixtures are built here rather than read from the repository: a test
//! that depends on a binary file is a test that breaks when the file is
//! regenerated. The PDFs this suite needs are *written* by the code under
//! test and read back, so what is asserted is the file the reader would
//! open.
//!
//! Expected values are derived from the requirement, never from a run of the
//! code under test.

use std::path::{Path, PathBuf};

use rusqlite::params;

use super::*;
use crate::database::models::CreateAnnotationParams;
use crate::database::Database;
use crate::services::interop::{self, ExportOptions, InteropFormat};

// ── Fixtures ───────────────────────────────────────────────────────────

/// A directory of this test's own, emptied first.
fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("papyrus-interop-{tag}"));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// An in-memory database.
fn db() -> Database {
    Database::open_in_memory().unwrap()
}

/// Registers a document in the library and returns its id.
///
/// The path is unique per document, because the schema holds it unique.
fn register_document(db: &Database, id: &str, title: &str, path: &Path) {
    db.conn()
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO documents (id, title, path, hash, pages) VALUES (?1, ?2, ?3, ?4, 12)",
            params![id, title, path.to_string_lossy(), format!("hash-{id}"),],
        )
        .unwrap();
}

/// A document with one highlight on page 3.
fn document_with_highlight(db: &Database, id: &str, title: &str, path: &Path) {
    register_document(db, id, title, path);
    crate::services::annotations::create(
        db,
        CreateAnnotationParams {
            document_id: id.into(),
            page_number: 3,
            annotation_type: Some("highlight".into()),
            content: Some("my note".into()),
            color: Some("#facc15".into()),
            selected_text: "the highlighted words".into(),
            rects: vec![crate::database::models::AnnotationRect {
                x: 0.1,
                y: 0.2,
                w: 0.3,
                h: 0.04,
            }],
            rotation: Some(0),
            tags: Some(vec!["exam".into()]),
            layer: None,
            geometry: None,
        },
    )
    .unwrap();
}

// ── The formats ────────────────────────────────────────────────────────

#[test]
fn only_the_seven_interop_formats_are_accepted() {
    assert_eq!(
        InteropFormat::parse("obsidian").unwrap(),
        InteropFormat::Obsidian
    );
    assert_eq!(InteropFormat::parse("enex").unwrap(), InteropFormat::Enex);
    assert_eq!(
        InteropFormat::parse("bibtex").unwrap(),
        InteropFormat::Bibtex
    );
    assert_eq!(
        InteropFormat::parse("annotations-sheet").unwrap(),
        InteropFormat::AnnotationsSheet
    );
    assert_eq!(
        InteropFormat::parse("text-to-pdf").unwrap(),
        InteropFormat::TextToPdf
    );
    assert_eq!(
        InteropFormat::parse("markdown-to-pdf").unwrap(),
        InteropFormat::MarkdownToPdf
    );
    assert_eq!(
        InteropFormat::parse("html-to-pdf").unwrap(),
        InteropFormat::HtmlToPdf
    );

    // The set is closed: a format that cannot be produced is not a member,
    // and a spelling that is merely plausible is not one either.
    for bad in ["Obsidian", "epub", "chm", "dJVU", "", "pdf", "obsidian2"] {
        assert!(
            matches!(InteropFormat::parse(bad), Err(AppError::InvalidArgument(_))),
            "{bad:?} must be refused"
        );
    }

    // The token is trimmed before it is read, the way every other closed set
    // in the app reads one.
    assert_eq!(
        InteropFormat::parse("  obsidian  ").unwrap(),
        InteropFormat::Obsidian
    );
}

#[test]
fn the_options_default_to_carrying_the_titles_and_the_tags() {
    let options = ExportOptions::default();
    assert!(options.include_titles, "the titles travel by default");
    assert!(options.include_tags, "the tags travel by default");
    assert_eq!(
        options.page_range, None,
        "every page is in scope by default"
    );
}

// ── Obsidian (feature 952) ─────────────────────────────────────────────

#[test]
fn a_document_title_that_is_a_path_becomes_a_name_inside_the_target_folder() {
    let dir = temp_dir("obsidian-escape");
    let db = db();
    let source = dir.join("book.pdf");
    std::fs::write(&source, b"%PDF-1.4").unwrap();
    document_with_highlight(&db, "doc", "../../etc/passwd", &source);

    let target = dir.join("vault");
    let report = export_obsidian_inner(
        &db,
        &["doc".to_string()],
        target.to_str().unwrap(),
        ExportOptions::default(),
    )
    .unwrap();

    assert_eq!(report.files.len(), 1, "one note per document");
    let written = &report.files[0];
    assert_eq!(
        written.parent(),
        Some(target.as_path()),
        "the note must land inside the folder it was aimed at"
    );
    let name = written
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    assert!(
        !name.contains('/') && !name.contains('\\') && !name.contains(".."),
        "the name must be a name, not a path, got {name:?}"
    );
    assert!(
        !target.join("..").join("etc").exists(),
        "nothing may be written outside the target folder"
    );
}

#[test]
fn an_obsidian_note_holds_the_marks_the_page_numbers_and_the_links() {
    let dir = temp_dir("obsidian-note");
    let db = db();
    let first = dir.join("first.pdf");
    let second = dir.join("second.pdf");
    std::fs::write(&first, b"%PDF-1.4").unwrap();
    std::fs::write(&second, b"%PDF-1.4").unwrap();
    document_with_highlight(&db, "one", "The First Book", &first);
    document_with_highlight(&db, "two", "The Second Book", &second);

    let target = dir.join("vault");
    export_obsidian_inner(
        &db,
        &["one".to_string(), "two".to_string()],
        target.to_str().unwrap(),
        ExportOptions::default(),
    )
    .unwrap();

    let note = std::fs::read_to_string(target.join("The First Book.md")).unwrap();

    // The mark is a bullet, and the page number is in its link.
    assert!(
        note.contains("- [[The First Book#page=3]]"),
        "the mark must be a bullet with the page in the link, got {note:?}"
    );
    assert!(
        note.contains("the highlighted words"),
        "the passage must travel with the mark, got {note:?}"
    );
    // The other document is linked to.
    assert!(
        note.contains("- [[The Second Book]]"),
        "the notes must link to each other, got {note:?}"
    );
    // The title travels.
    assert!(note.contains("# The First Book"), "got {note:?}");
}

#[test]
fn the_options_decide_whether_the_titles_and_the_tags_travel() {
    let dir = temp_dir("obsidian-options");
    let db = db();
    let source = dir.join("book.pdf");
    std::fs::write(&source, b"%PDF-1.4").unwrap();
    document_with_highlight(&db, "doc", "The Book", &source);

    let target = dir.join("vault");
    export_obsidian_inner(
        &db,
        &["doc".to_string()],
        target.to_str().unwrap(),
        ExportOptions {
            include_titles: false,
            include_tags: false,
            page_range: None,
        },
    )
    .unwrap();

    let note = std::fs::read_to_string(target.join("The Book.md")).unwrap();
    assert!(!note.contains("# The Book"), "the title must not travel");
    assert!(!note.contains("Tags:"), "the tags must not travel");
    assert!(
        note.contains("the highlighted words"),
        "the mark itself must still travel, got {note:?}"
    );
}

#[test]
fn a_page_range_narrows_the_marks_that_are_exported() {
    let dir = temp_dir("obsidian-range");
    let db = db();
    let source = dir.join("book.pdf");
    std::fs::write(&source, b"%PDF-1.4").unwrap();
    document_with_highlight(&db, "doc", "The Book", &source);

    let target = dir.join("vault");
    let report = export_obsidian_inner(
        &db,
        &["doc".to_string()],
        target.to_str().unwrap(),
        ExportOptions {
            include_titles: true,
            include_tags: true,
            page_range: Some(crate::services::export::PageRange::new(5, 9).unwrap()),
        },
    )
    .unwrap();

    assert_eq!(report.marks, 0, "the mark is on page 3, outside 5-9");
    let note = std::fs::read_to_string(target.join("The Book.md")).unwrap();
    assert!(!note.contains("the highlighted words"), "got {note:?}");
}

#[test]
fn exporting_the_same_documents_twice_writes_the_same_notes() {
    let dir = temp_dir("obsidian-idempotent");
    let db = db();
    let source = dir.join("book.pdf");
    std::fs::write(&source, b"%PDF-1.4").unwrap();
    document_with_highlight(&db, "doc", "The Book", &source);

    let target = dir.join("vault");
    export_obsidian_inner(
        &db,
        &["doc".to_string()],
        target.to_str().unwrap(),
        ExportOptions::default(),
    )
    .unwrap();
    let once = std::fs::read(target.join("The Book.md")).unwrap();
    export_obsidian_inner(
        &db,
        &["doc".to_string()],
        target.to_str().unwrap(),
        ExportOptions::default(),
    )
    .unwrap();
    let twice = std::fs::read(target.join("The Book.md")).unwrap();

    assert_eq!(once, twice, "exporting again must not change the note");
}

#[test]
fn exporting_a_document_that_is_not_in_the_library_is_refused() {
    let dir = temp_dir("obsidian-missing");
    let db = db();
    let target = dir.join("vault");
    let err = export_obsidian_inner(
        &db,
        &["no-such-document".to_string()],
        target.to_str().unwrap(),
        ExportOptions::default(),
    )
    .unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)));
    assert!(
        !target.exists(),
        "nothing may be written for a refused export"
    );
}

// ── Evernote (feature 954) ─────────────────────────────────────────────

#[test]
fn an_enex_file_holds_the_root_and_one_note_per_document() {
    let dir = temp_dir("enex-shape");
    let db = db();
    let source = dir.join("book.pdf");
    std::fs::write(&source, b"%PDF-1.4").unwrap();
    document_with_highlight(&db, "doc", "The Book", &source);

    let out = dir.join("notes.enex");
    let report = export_enex_inner(
        &db,
        &["doc".to_string()],
        out.to_str().unwrap(),
        ExportOptions::default(),
    )
    .unwrap();

    assert_eq!(report.files.len(), 1);
    assert_eq!(report.marks, 1, "the one mark travels");

    let enex = std::fs::read_to_string(&out).unwrap();
    assert!(enex.contains("<en-export"), "got {enex:?}");
    assert!(enex.contains("</en-export>"), "got {enex:?}");
    assert!(enex.contains("<note>"), "got {enex:?}");
    assert!(enex.contains("<title>The Book</title>"), "got {enex:?}");
    assert!(
        enex.contains("<en-note>"),
        "the marks live in ENML, got {enex:?}"
    );
    assert!(
        enex.contains("the highlighted words"),
        "the passage must travel, got {enex:?}"
    );
    assert!(
        enex.contains("Page 3"),
        "the page must travel, got {enex:?}"
    );
}

#[test]
fn an_enex_file_is_written_the_same_way_twice() {
    let dir = temp_dir("enex-idempotent");
    let db = db();
    let source = dir.join("book.pdf");
    std::fs::write(&source, b"%PDF-1.4").unwrap();
    document_with_highlight(&db, "doc", "The Book", &source);

    let out = dir.join("notes.enex");
    export_enex_inner(
        &db,
        &["doc".to_string()],
        out.to_str().unwrap(),
        ExportOptions::default(),
    )
    .unwrap();
    let once = std::fs::read(&out).unwrap();
    export_enex_inner(
        &db,
        &["doc".to_string()],
        out.to_str().unwrap(),
        ExportOptions::default(),
    )
    .unwrap();
    let twice = std::fs::read(&out).unwrap();

    assert_eq!(once, twice, "exporting again must not change the file");
}

#[test]
fn a_passage_with_markup_in_it_cannot_break_the_enex_file() {
    let dir = temp_dir("enex-markup");
    let db = db();
    let source = dir.join("book.pdf");
    std::fs::write(&source, b"%PDF-1.4").unwrap();
    register_document(&db, "doc", "The Book", &source);
    crate::services::annotations::create(
        &db,
        CreateAnnotationParams {
            document_id: "doc".into(),
            page_number: 1,
            annotation_type: Some("highlight".into()),
            content: Some("a < b & c > d".into()),
            color: Some("#4ade80".into()),
            selected_text: "tags <b>bold</b> & \"quotes\"".into(),
            rects: vec![crate::database::models::AnnotationRect {
                x: 0.1,
                y: 0.2,
                w: 0.3,
                h: 0.04,
            }],
            rotation: Some(0),
            tags: None,
            layer: None,
            geometry: None,
        },
    )
    .unwrap();

    let out = dir.join("notes.enex");
    export_enex_inner(
        &db,
        &["doc".to_string()],
        out.to_str().unwrap(),
        ExportOptions::default(),
    )
    .unwrap();

    let enex = std::fs::read_to_string(&out).unwrap();
    // The `<` and the `&` of the passage are escaped where they stand, and
    // the ENML they live in is inside a CDATA section.
    assert!(enex.contains("&lt;b&gt;bold&lt;/b&gt;"), "got {enex:?}");
    assert!(enex.contains("&amp;"), "got {enex:?}");
    assert!(enex.contains("<![CDATA["), "got {enex:?}");
}

// ── The annotations sheet (feature 955) ────────────────────────────────

#[test]
fn a_sheet_lists_the_marks_their_text_their_page_and_their_colour() {
    let dir = temp_dir("sheet-shape");
    let db = db();
    let source = dir.join("book.pdf");
    std::fs::write(&source, b"%PDF-1.4").unwrap();
    document_with_highlight(&db, "doc", "The Book", &source);

    let sheet = annotations_sheet_inner(&db, "doc").unwrap();

    assert!(sheet.contains("The Book"), "got {sheet:?}");
    assert!(sheet.contains("Page 3 [Yellow]"), "got {sheet:?}");
    assert!(sheet.contains("the highlighted words"), "got {sheet:?}");
    assert!(sheet.contains("Note: my note"), "got {sheet:?}");
    assert!(sheet.contains("Tags: exam"), "got {sheet:?}");
    assert!(sheet.contains("1 mark"), "got {sheet:?}");
}

#[test]
fn a_sheet_of_an_unknown_document_is_refused_rather_than_empty() {
    let db = db();
    let err = annotations_sheet_inner(&db, "no-such-document").unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)));
}

// ── Text into a PDF (features 960, 961) ────────────────────────────────

#[test]
fn a_text_longer_than_one_page_is_laid_out_on_more_than_one_page_in_order() {
    let lines: Vec<String> = (1..=200)
        .map(|number| format!("Line {number:03}"))
        .collect();
    let text = lines.join("\n");

    let pages = interop::layout_text(&text);
    assert!(
        pages.len() > 1,
        "two hundred lines cannot fit on one page, got {}",
        pages.len()
    );
    for page in &pages {
        assert!(
            page.lines.len() <= 46,
            "a page holds a bounded number of lines, got {}",
            page.lines.len()
        );
    }

    // The pages together hold the text, in order.
    let laid_out: Vec<&str> = pages
        .iter()
        .flat_map(|page| page.lines.iter().map(String::as_str))
        .collect();
    assert_eq!(
        laid_out,
        lines.iter().map(String::as_str).collect::<Vec<_>>()
    );
}

#[test]
fn a_text_written_as_a_pdf_can_be_read_back_in_order() {
    let dir = temp_dir("text-pdf");
    let lines: Vec<String> = (1..=120)
        .map(|number| format!("Line {number:03}"))
        .collect();
    let text = lines.join("\n");
    let out = dir.join("notes.pdf");

    let report = import_text_pdf_inner(&text, out.to_str().unwrap()).unwrap();
    assert!(report.pages > 1, "got {} pages", report.pages);
    assert_eq!(report.lines, 120, "every line is laid out");

    let document = lopdf::Document::load(&out).unwrap();
    assert_eq!(
        document.get_pages().len(),
        report.pages,
        "the PDF holds one page per laid-out page"
    );
    let pages: Vec<u32> = (1..=report.pages as u32).collect();
    let extracted = document.extract_text(&pages).unwrap();

    let mut at = 0usize;
    for line in &lines {
        let found = extracted[at..]
            .find(line.as_str())
            .unwrap_or_else(|| panic!("{line:?} must be in the PDF, got {extracted:?}"));
        at += found + line.len();
    }
}

#[test]
fn an_empty_text_is_refused_rather_than_written_as_a_blank_page() {
    let dir = temp_dir("text-empty");
    let out = dir.join("notes.pdf");
    let err = import_text_pdf_inner("   \n\n  ", out.to_str().unwrap()).unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));
    assert!(!out.exists(), "a refused import must not write a file");
}

#[test]
fn a_markdown_file_is_flattened_to_its_text() {
    let dir = temp_dir("markdown-pdf");
    let markdown = "# The Heading\n\nSome **bold** prose with a [link](https://example.invalid).\n\n- first item\n- second item\n";
    let out = dir.join("notes.pdf");

    let report = import_markdown_pdf_inner(markdown, out.to_str().unwrap()).unwrap();
    assert!(report.pages >= 1, "got {} pages", report.pages);
    assert!(
        !report.warnings.is_empty(),
        "the reader must be told the Markdown was flattened"
    );

    let document = lopdf::Document::load(&out).unwrap();
    let extracted = document.extract_text(&[1]).unwrap();
    assert!(extracted.contains("The Heading"), "got {extracted:?}");
    assert!(extracted.contains("bold"), "got {extracted:?}");
    assert!(extracted.contains("link"), "got {extracted:?}");
    assert!(extracted.contains("first item"), "got {extracted:?}");
    assert!(
        !extracted.contains("**"),
        "the markup is gone, got {extracted:?}"
    );
}

// ── BibTeX (feature 968) ───────────────────────────────────────────────

#[test]
fn a_bibtex_file_with_a_malformed_entry_keeps_the_good_ones_and_reports_the_bad_one() {
    let text = "\
@article{goodone,
  author = {Alice Example},
  title = {The First Paper},
  year = {2001}
}

@book{,
  title = {A reference with no key}
}

@book{goodtwo,
  author = {Bob Example},
  title = {The Second Book},
  year = {2002}
}
";

    let parsed = parse_bibtex_inner(text).unwrap();

    assert_eq!(
        parsed.entries.len(),
        2,
        "the two good entries must survive, got {:?}",
        parsed.entries
    );
    assert_eq!(parsed.entries[0].key, "goodone");
    assert_eq!(parsed.entries[0].entry_type, "article");
    assert_eq!(
        parsed.entries[0].fields.get("title").map(String::as_str),
        Some("The First Paper")
    );
    assert_eq!(parsed.entries[1].key, "goodtwo");
    assert_eq!(parsed.entries[1].entry_type, "book");

    assert_eq!(parsed.issues.len(), 1, "the bad entry is reported");
    let issue = &parsed.issues[0];
    assert!(
        issue.reason.contains("key"),
        "the reason must name the fault, got {:?}",
        issue.reason
    );
    assert!(issue.line > 0, "the issue must say where it was");
}

#[test]
fn a_field_without_a_value_is_reported_rather_than_swallowed() {
    let text = "\
@misc{broken,
  title
}
";
    let parsed = parse_bibtex_inner(text).unwrap();
    assert!(parsed.entries.is_empty(), "got {:?}", parsed.entries);
    assert_eq!(parsed.issues.len(), 1);
    assert!(
        parsed.issues[0].reason.contains("title"),
        "the reason must name the field, got {:?}",
        parsed.issues[0].reason
    );
}

#[test]
fn citations_are_written_in_a_form_every_bibliography_tool_reads() {
    let text = "\
@article{smith2020,
  author = {Alice Smith},
  title = {A Paper},
  year = {2020}
}
";
    let parsed = parse_bibtex_inner(text).unwrap();
    let written = write_bibtex_inner(&parsed.entries).unwrap();

    assert!(
        written.starts_with("@article{smith2020,"),
        "got {written:?}"
    );
    assert!(
        written.contains("author = {Alice Smith},"),
        "got {written:?}"
    );
    assert!(written.contains("title = {A Paper},"), "got {written:?}");
    assert!(written.contains("year = {2020},"), "got {written:?}");
    assert!(written.trim_end().ends_with('}'), "got {written:?}");

    // What was written can be read back.
    let again = parse_bibtex_inner(&written).unwrap();
    assert_eq!(again.entries, parsed.entries);
    assert!(again.issues.is_empty(), "got {:?}", again.issues);
}

#[test]
fn a_citation_key_that_bibtex_cannot_write_is_refused() {
    let entries = vec![interop::BibEntry {
        key: "bad, key".to_string(),
        entry_type: "book".to_string(),
        fields: Default::default(),
    }];
    let err = write_bibtex_inner(&entries).unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));
}

#[test]
fn a_citation_with_no_key_is_still_a_citation() {
    // A key with no field is still a reference the reader wrote down, so it
    // is read; a reference with *no key at all* is not one.
    let text = "@misc{lonely,\n}\n";
    let parsed = parse_bibtex_inner(text).unwrap();
    assert_eq!(parsed.entries.len(), 1, "got {:?}", parsed.entries);
    assert_eq!(parsed.entries[0].key, "lonely");
    assert!(parsed.entries[0].fields.is_empty());
}

// ── The command line (feature 974) ─────────────────────────────────────

#[test]
fn the_command_line_knows_four_verbs_and_refuses_the_rest() {
    assert_eq!(interop::CLI_VERBS.len(), 4);
    for verb in ["convert", "merge", "export", "import"] {
        assert!(interop::CLI_VERBS.contains(&verb), "{verb} must be a verb");
    }
    let err = interop::parse_cli(&["burn".to_string()]).unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));
}

#[test]
fn a_convert_command_names_the_file_to_read_and_the_file_to_write() {
    let command = interop::parse_cli(&[
        "convert".to_string(),
        "notes.md".to_string(),
        "--out".to_string(),
        "notes.pdf".to_string(),
    ])
    .unwrap();
    match command {
        interop::CliCommand::Convert { input, output } => {
            assert_eq!(input, PathBuf::from("notes.md"));
            assert_eq!(output, PathBuf::from("notes.pdf"));
        }
        other => panic!("expected a convert command, got {other:?}"),
    }
}

#[test]
fn a_merge_command_takes_several_files() {
    let command = interop::parse_cli(&[
        "merge".to_string(),
        "a.pdf".to_string(),
        "b.pdf".to_string(),
        "--out".to_string(),
        "book.pdf".to_string(),
    ])
    .unwrap();
    match command {
        interop::CliCommand::Merge { inputs, output } => {
            assert_eq!(inputs.len(), 2);
            assert_eq!(output, PathBuf::from("book.pdf"));
        }
        other => panic!("expected a merge command, got {other:?}"),
    }
}

#[test]
fn a_command_without_an_output_is_refused() {
    let err = interop::parse_cli(&["convert".to_string(), "notes.md".to_string()]).unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));
}

#[test]
fn an_unknown_option_is_refused_by_name() {
    let err = interop::parse_cli(&[
        "convert".to_string(),
        "notes.md".to_string(),
        "--wat".to_string(),
    ])
    .unwrap_err();
    match err {
        AppError::InvalidArgument(reason) => assert!(
            reason.contains("--wat"),
            "the reason must name the option, got {reason}"
        ),
        other => panic!("expected an invalid argument, got {other:?}"),
    }
}

#[test]
fn a_convert_command_turns_a_markdown_file_into_a_pdf() {
    let dir = temp_dir("cli-convert");
    let input = dir.join("notes.md");
    std::fs::write(&input, "# Notes\n\nSome prose for the page.\n").unwrap();
    let output = dir.join("notes.pdf");

    let outcome = convert_inner(interop::CliCommand::Convert {
        input,
        output: output.clone(),
    })
    .unwrap();

    assert_eq!(outcome.verb, "convert");
    assert!(output.exists(), "the PDF must be written");
    let document = lopdf::Document::load(&output).unwrap();
    assert_eq!(document.get_pages().len(), 1);
    let extracted = document.extract_text(&[1]).unwrap();
    assert!(extracted.contains("Some prose"), "got {extracted:?}");
}

#[test]
fn the_export_command_finds_a_document_by_its_title_and_writes_the_notes() {
    let dir = temp_dir("cli-export");
    let db = db();
    let source = dir.join("book.pdf");
    std::fs::write(&source, b"%PDF-1.4").unwrap();
    document_with_highlight(&db, "doc", "The Book", &source);
    let target = dir.join("vault");

    let (summary, details) = interop::export_documents(
        &db,
        &["The Book".to_string()],
        InteropFormat::Obsidian,
        &target,
    )
    .unwrap();

    assert!(summary.contains("1 Obsidian notes"), "got {summary:?}");
    assert!(
        target.join("The Book.md").exists(),
        "the note must be written into the folder"
    );
    assert!(
        details.iter().any(|detail| detail.contains("The Book.md")),
        "the details must name the file, got {details:?}"
    );
}

#[test]
fn the_export_command_writes_the_sheet_of_one_document() {
    let dir = temp_dir("cli-export-sheet");
    let db = db();
    let source = dir.join("book.pdf");
    std::fs::write(&source, b"%PDF-1.4").unwrap();
    document_with_highlight(&db, "doc", "The Book", &source);
    let out = dir.join("sheet.txt");

    interop::export_documents(
        &db,
        &["doc".to_string()],
        InteropFormat::AnnotationsSheet,
        &out,
    )
    .unwrap();

    let sheet = std::fs::read_to_string(&out).unwrap();
    assert!(sheet.contains("Page 3 [Yellow]"), "got {sheet:?}");
}

#[test]
fn the_export_command_refuses_a_document_it_cannot_find() {
    let dir = temp_dir("cli-export-missing");
    let db = db();
    let target = dir.join("vault");
    let err = interop::export_documents(
        &db,
        &["No Such Book".to_string()],
        InteropFormat::Obsidian,
        &target,
    )
    .unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)));
}

#[test]
fn the_export_command_refuses_a_format_it_cannot_write() {
    let dir = temp_dir("cli-export-format");
    let db = db();
    let source = dir.join("book.pdf");
    std::fs::write(&source, b"%PDF-1.4").unwrap();
    document_with_highlight(&db, "doc", "The Book", &source);
    let out = dir.join("notes.pdf");

    let err = interop::export_documents(&db, &["doc".to_string()], InteropFormat::TextToPdf, &out)
        .unwrap_err();
    match err {
        AppError::InvalidArgument(reason) => assert!(
            reason.contains("convert"),
            "the reason must point at the verb that does it, got {reason}"
        ),
        other => panic!("expected an invalid argument, got {other:?}"),
    }
}

// ── The plugin API (feature 975) ───────────────────────────────────────

#[test]
fn the_plugin_api_lists_the_commands_a_plugin_may_call() {
    let api = plugin_api_inner().unwrap();
    assert!(!api.version.is_empty());
    assert!(!api.commands.is_empty());

    let names: Vec<&str> = api
        .commands
        .iter()
        .map(|command| command.name.as_str())
        .collect();
    for expected in [
        "interop_export_obsidian",
        "interop_export_enex",
        "interop_annotations_sheet",
        "interop_import_text_pdf",
        "interop_import_markdown_pdf",
        "interop_parse_bibtex",
        "interop_write_bibtex",
        "interop_convert",
        "interop_plugin_api",
    ] {
        assert!(
            names.contains(&expected),
            "{expected} must be on the surface, got {names:?}"
        );
    }
    for command in &api.commands {
        assert!(
            !command.summary.is_empty(),
            "{} needs a summary",
            command.name
        );
        assert!(
            !command.returns.is_empty(),
            "{} needs a return",
            command.name
        );
    }
}

#[test]
fn the_plugin_api_carries_a_working_example() {
    let api = plugin_api_inner().unwrap();
    assert!(
        api.sample.code.contains("interop_annotations_sheet"),
        "the example must call a real command, got {:?}",
        api.sample.code
    );
    assert!(!api.sample.summary.is_empty());
}

// ── The boundary ───────────────────────────────────────────────────────

#[test]
fn a_path_that_would_escape_the_directory_it_was_meant_for_is_refused_by_name() {
    let err = require_output_path("/books/../../etc/passwd").unwrap_err();
    match err {
        AppError::InvalidArgument(reason) => assert!(
            reason.contains(".."),
            "the reason must name the traversal, got {reason}"
        ),
        other => panic!("expected an invalid argument, got {other:?}"),
    }
}

#[test]
fn a_relative_output_path_is_refused() {
    // A relative path would land wherever the process happens to be.
    let err = require_output_path("notes.pdf").unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));
}

#[test]
fn an_empty_output_path_is_refused() {
    assert!(require_output_path("   ").is_err());
    assert!(require_output_dir("").is_err());
}

#[test]
fn a_path_with_a_null_character_is_refused() {
    let err = require_output_path("/books/no\0tes.pdf").unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));
}

#[test]
fn a_title_becomes_a_name_and_never_a_path() {
    assert_eq!(interop::safe_file_name("../../etc/passwd"), "etc passwd");
    assert_eq!(interop::safe_file_name("Chapter 1"), "Chapter 1");
    assert_eq!(interop::safe_file_name("   "), "document");
    assert_eq!(interop::safe_file_name(""), "document");
    assert_eq!(interop::safe_file_name("CON"), "_CON");
    assert!(
        !interop::safe_file_name("../../etc/passwd").contains('/'),
        "a name is not a path"
    );
}

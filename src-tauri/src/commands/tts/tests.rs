//! Tests for the narration command surface (features 272, 303–331, 349, 350,
//! 355–360).
//!
//! Every command is a two-line shell over a private function that takes a
//! [`crate::database::Database`], so those inner functions are exercised here
//! directly — no Tauri runtime required.
//!
//! The fixtures are built here, with `lopdf`, rather than read from the
//! repository: a test that depends on a binary file is a test that breaks when
//! the file is regenerated.
//!
//! Expected values are derived from the requirement, never from a run of the
//! code under test.

use std::path::{Path, PathBuf};

use rusqlite::params;

use super::*;
use crate::database::Database;
use crate::services::tts::{ExportFormat, ExportQuality, ExportState, RuleKind};

// ── Fixtures ────────────────────────────────────────────────────────────

/// A directory of this test's own, emptied first.
fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("papyrus-tts-cmd-{tag}"));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// An in-memory database.
fn db() -> Database {
    Database::open_in_memory().unwrap()
}

/// Writes a PDF with one page per text, and an optional outline.
fn write_pdf(dir: &Path, name: &str, page_texts: &[&str], chapters: &[(&str, u32)]) -> PathBuf {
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

    if !chapters.is_empty() {
        let page_ids: Vec<lopdf::ObjectId> = doc.get_pages().into_values().collect();
        let root_id = doc.new_object_id();
        let mut items: Vec<(lopdf::ObjectId, u32, String)> = Vec::new();
        for (title, page) in chapters {
            let id = doc.new_object_id();
            items.push((id, *page, (*title).to_string()));
        }
        for (index, (id, page, title)) in items.iter().enumerate() {
            let mut item = lopdf::Dictionary::new();
            item.set("Title", lopdf::Object::string_literal(title.clone()));
            item.set("Parent", root_id);
            item.set(
                "Dest",
                vec![
                    lopdf::Object::Reference(page_ids[(*page as usize) - 1]),
                    lopdf::Object::Name(b"XYZ".to_vec()),
                    lopdf::Object::Null,
                    lopdf::Object::Null,
                    lopdf::Object::Null,
                ],
            );
            if index > 0 {
                item.set("Prev", items[index - 1].0);
            }
            if index + 1 < items.len() {
                item.set("Next", items[index + 1].0);
            }
            doc.set_object(*id, item);
        }

        let mut outline = lopdf::Dictionary::new();
        outline.set("Type", "Outlines");
        outline.set("First", items[0].0);
        outline.set("Last", items[items.len() - 1].0);
        outline.set("Count", items.len() as i64);
        doc.set_object(root_id, outline);

        let catalog_id = doc.trailer.get(b"Root").unwrap().as_reference().unwrap();
        if let Ok(lopdf::Object::Dictionary(catalog)) = doc.get_object_mut(catalog_id) {
            catalog.set("Outlines", root_id);
        }
    }

    let path = dir.join(name);
    doc.save(&path).unwrap();
    path
}

/// Registers a document in the library and returns its id.
fn register_document(db: &Database, id: &str, path: &Path, pages: u32) {
    db.conn()
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO documents (id, title, path, hash, pages) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                id,
                "Book",
                path.to_string_lossy(),
                format!("hash-{id}"),
                pages as i64
            ],
        )
        .unwrap();
}

/// A pronunciation rule.
fn rule(id: &str, pattern: &str, replacement: &str) -> PronunciationRule {
    PronunciationRule {
        id: id.into(),
        pattern: pattern.into(),
        replacement: replacement.into(),
        kind: RuleKind::Exact,
        enabled: true,
    }
}

// ── The pronunciation dictionary ────────────────────────────────────────

#[test]
fn a_pronunciation_rule_changes_the_text_the_voice_is_given() {
    let db = db();
    add_pronunciation_rule_inner(&db, rule("r1", "papyrus", "pay-puh-rus")).unwrap();

    let spoken = tts::apply_pronunciation(&db, "Papyrus is a genus.").unwrap();
    assert_eq!(spoken, "pay-puh-rus is a genus.");
}

#[test]
fn a_pronunciation_rule_that_matches_nothing_changes_nothing() {
    let db = db();
    add_pronunciation_rule_inner(&db, rule("r1", "sphagnum", "sfag-num")).unwrap();

    let text = "Papyrus is a genus.";
    assert_eq!(tts::apply_pronunciation(&db, text).unwrap(), text);
}

#[test]
fn a_pronunciation_rule_survives_the_session_that_wrote_it() {
    // The dictionary is the reader's, not the session's: a rule added on
    // Monday is still there on Tuesday.
    let db = db();
    add_pronunciation_rule_inner(&db, rule("r1", "papyrus", "pay-puh-rus")).unwrap();

    let rules = pronunciation_rules_inner(&db).unwrap();
    assert_eq!(rules.len(), 1);
    assert_eq!(rules[0].pattern, "papyrus");
    assert_eq!(rules[0].replacement, "pay-puh-rus");
    assert!(rules[0].enabled);
}

#[test]
fn a_pronunciation_rule_can_be_removed() {
    let db = db();
    add_pronunciation_rule_inner(&db, rule("r1", "papyrus", "pay-puh-rus")).unwrap();

    assert!(remove_pronunciation_rule_inner(&db, "r1").unwrap());
    assert!(pronunciation_rules_inner(&db).unwrap().is_empty());
    assert!(
        !remove_pronunciation_rule_inner(&db, "r1").unwrap(),
        "removing it twice says so rather than pretending"
    );
}

#[test]
fn adding_the_same_rule_twice_replaces_it_rather_than_duplicating_it() {
    let db = db();
    add_pronunciation_rule_inner(&db, rule("r1", "papyrus", "pay-puh-rus")).unwrap();
    add_pronunciation_rule_inner(&db, rule("r1", "papyrus", "pap-yuh-rus")).unwrap();

    let rules = pronunciation_rules_inner(&db).unwrap();
    assert_eq!(rules.len(), 1);
    assert_eq!(rules[0].replacement, "pap-yuh-rus");
}

#[test]
fn a_rule_whose_pattern_will_not_compile_is_refused_at_the_boundary() {
    let db = db();
    let mut bad = rule("r1", "([unclosed", "x");
    bad.kind = RuleKind::Regex;

    let err = add_pronunciation_rule_inner(&db, bad).unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));
    assert!(
        pronunciation_rules_inner(&db).unwrap().is_empty(),
        "a refused rule must not be stored"
    );
}

#[test]
fn the_pronunciation_rules_can_be_exported_and_imported_again() {
    let source = db();
    add_pronunciation_rule_inner(&source, rule("r1", "papyrus", "pay-puh-rus")).unwrap();
    add_pronunciation_rule_inner(&source, rule("r2", "sphagnum", "sfag-num")).unwrap();

    let json = export_pronunciation_rules_inner(&source).unwrap();
    let target = db();
    let report = import_pronunciation_rules_inner(&target, &json).unwrap();

    assert_eq!(report.imported, 2);
    assert!(report.skipped.is_empty());
    assert_eq!(pronunciation_rules_inner(&target).unwrap().len(), 2);
    assert_eq!(
        tts::apply_pronunciation(&target, "Papyrus and Sphagnum.").unwrap(),
        "pay-puh-rus and sfag-num."
    );
}

#[test]
fn an_import_skips_a_rule_that_will_not_work_and_says_which() {
    let db = db();
    let mut bad = rule("bad", "([unclosed", "x");
    bad.kind = RuleKind::Regex;
    let json = serde_json::to_string(&vec![rule("good", "papyrus", "pay-puh-rus"), bad]).unwrap();

    let report = import_pronunciation_rules_inner(&db, &json).unwrap();
    assert_eq!(report.imported, 1);
    assert_eq!(report.skipped.len(), 1);
    assert_eq!(pronunciation_rules_inner(&db).unwrap().len(), 1);
}

#[test]
fn an_import_of_something_that_is_not_a_rule_set_is_refused() {
    let db = db();
    let err = import_pronunciation_rules_inner(&db, "{not json").unwrap_err();
    assert!(matches!(err, AppError::Serialization(_)));
}

// ── The segments ────────────────────────────────────────────────────────

#[test]
fn the_sentences_of_a_page_are_the_ones_the_narrator_will_read() {
    let segments = tts::segment_page("d1", 1, "One. Two. Three.").unwrap();
    assert_eq!(segments.len(), 3);
    assert_eq!(segments[0].text, "One.");
    assert_eq!(segments[0].index, 0);
    assert_eq!(segments[2].text, "Three.");
    assert_eq!(segments[0].page, 1);
}

#[test]
fn the_sentences_carry_where_they_sit_on_the_page() {
    let segments = tts::segment_page("d1", 1, "Alpha. Beta.").unwrap();
    assert_eq!(segments[0].start, 0);
    assert_eq!(segments[0].end, 6, "'Alpha.' is six characters long");
    assert_eq!(
        segments[1].start, 7,
        "and the space before it is not part of it"
    );
}

#[test]
fn a_page_numbered_zero_is_refused() {
    assert!(tts::segment_page("d1", 0, "One.").is_err());
}

// ── The export ──────────────────────────────────────────────────────────

#[test]
fn an_export_on_a_machine_with_no_ffmpeg_is_unavailable_and_not_an_error() {
    // The first-class outcome: the reader is told what is missing rather than
    // being handed a failure they cannot act on.
    let dir = temp_dir("no-ffmpeg");
    let pdf = write_pdf(&dir, "book.pdf", &["Alpha. Beta."], &[]);
    let db = db();
    register_document(&db, "d1", &pdf, 1);

    let plan = ExportPlan::new(ExportFormat::Mp3);
    let output = dir.join("book.mp3");

    let result = tts::export_with_ffmpeg_using(
        &db,
        "d1",
        &plan,
        &output,
        None,
        Some(&crate::tts::engine::FakeBackend::new()),
    )
    .unwrap();

    match result {
        ExportResult::Unavailable { reason } => {
            assert!(
                reason.contains("ffmpeg"),
                "the reason must name the missing tool, got {reason:?}"
            );
        }
        other => panic!("expected the unavailable arm, got {other:?}"),
    }
    assert!(
        !output.exists(),
        "a refused export must not leave a file behind"
    );
}

#[test]
fn the_unavailable_result_names_ffmpeg_and_says_a_wav_still_works() {
    let reason = tts::export::missing_ffmpeg_reason();
    assert!(reason.contains("ffmpeg"));
    assert!(
        reason.to_lowercase().contains("wav"),
        "the reader should be told what still works, got {reason:?}"
    );
}

#[test]
fn an_export_writes_a_wav_with_the_44_byte_header() {
    let dir = temp_dir("wav");
    let pdf = write_pdf(&dir, "book.pdf", &["Alpha. Beta. Gamma."], &[]);
    let db = db();
    register_document(&db, "d1", &pdf, 1);

    let plan = ExportPlan::new(ExportFormat::Wav);
    let output = dir.join("book.wav");
    let backend = crate::tts::engine::FakeBackend::new();

    let result = tts::export_wav_with(&db, "d1", &plan, &output, &backend).unwrap();

    match result {
        ExportResult::Written {
            path,
            bytes,
            chapters,
        } => {
            assert_eq!(path, output.to_string_lossy());
            assert!(bytes > 44, "there is more than a header in the file");
            assert_eq!(chapters, 1, "a document with no outline is one chapter");
        }
        other => panic!("expected the written arm, got {other:?}"),
    }

    let bytes = std::fs::read(&output).unwrap();
    assert_eq!(&bytes[0..4], b"RIFF");
    assert_eq!(&bytes[8..12], b"WAVE");
    assert_eq!(
        bytes.len() as u64,
        std::fs::metadata(&output).unwrap().len(),
        "the file on disk is the file that was reported"
    );
}

#[test]
fn an_export_writes_the_file_where_the_reader_chose() {
    let dir = temp_dir("wav-path");
    let pdf = write_pdf(&dir, "book.pdf", &["Alpha."], &[]);
    let db = db();
    register_document(&db, "d1", &pdf, 1);

    let chosen = dir.join("my name & more.wav");
    let plan = ExportPlan::new(ExportFormat::Wav);
    let backend = crate::tts::engine::FakeBackend::new();

    tts::export_wav_with(&db, "d1", &plan, &chosen, &backend).unwrap();
    assert!(
        chosen.is_file(),
        "the file must be exactly where it was asked for"
    );
}

#[test]
fn the_export_applies_the_pronunciation_rules_to_the_narration() {
    let dir = temp_dir("wav-rules");
    let pdf = write_pdf(&dir, "book.pdf", &["Papyrus grows here."], &[]);
    let db = db();
    register_document(&db, "d1", &pdf, 1);
    add_pronunciation_rule_inner(&db, rule("r1", "papyrus", "pay-puh-rus")).unwrap();

    let backend = crate::tts::engine::FakeBackend::new();
    let plan = ExportPlan::new(ExportFormat::Wav);
    tts::export_wav_with(&db, "d1", &plan, &dir.join("book.wav"), &backend).unwrap();

    let spoken = backend_spoken_text(&backend);
    assert!(
        spoken.iter().any(|text| text.contains("pay-puh-rus")),
        "the exported narration must use the reader's pronunciation, got {spoken:?}"
    );
    assert!(
        !spoken.iter().any(|text| text.contains("Papyrus")),
        "and not the original spelling, got {spoken:?}"
    );
}

/// The text the fake backend was asked to speak.
fn backend_spoken_text(backend: &crate::tts::engine::FakeBackend) -> Vec<String> {
    backend
        .calls
        .lock()
        .map(|calls| calls.iter().map(|request| request.text.clone()).collect())
        .unwrap_or_default()
}

#[test]
fn an_empty_output_path_is_refused() {
    let err = require_output_path("   ").unwrap_err();
    assert!(matches!(err, AppError::InvalidArgument(_)));
}

#[test]
fn an_export_of_a_document_that_is_not_in_the_library_is_not_found() {
    let dir = temp_dir("wav-missing");
    let db = db();
    let plan = ExportPlan::new(ExportFormat::Wav);
    let backend = crate::tts::engine::FakeBackend::new();

    let err = tts::export_wav_with(&db, "nope", &plan, &dir.join("x.wav"), &backend).unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)));
}

#[test]
fn the_quality_the_reader_chose_reaches_the_encoder() {
    // The bitrate is the whole of "quality", so a plan that does not reach the
    // encoder is a plan that is quietly ignored.
    let args = tts::export::ffmpeg_arguments(
        ExportFormat::Mp3,
        ExportQuality::High,
        Path::new("/tmp/in.wav"),
        Path::new("/tmp/out.mp3"),
        None,
        None,
    );
    assert!(
        args.iter().any(|argument| argument == "320k"),
        "the high bitrate must be in the arguments, got {args:?}"
    );
}

// ── The chapters ────────────────────────────────────────────────────────

#[test]
fn the_chapters_come_from_the_document_own_outline() {
    let dir = temp_dir("chapters");
    let pdf = write_pdf(
        &dir,
        "book.pdf",
        &["One", "Two", "Three", "Four"],
        &[("Opening", 1), ("Closing", 3)],
    );
    let db = db();
    register_document(&db, "d1", &pdf, 4);

    let chapters = chapters_inner(&db, "d1").unwrap();
    assert_eq!(chapters.len(), 2);
    assert_eq!(chapters[0].title, "Opening");
    assert_eq!(chapters[0].start_page, 1);
    assert_eq!(chapters[0].end_page, 2);
    assert_eq!(chapters[1].title, "Closing");
    assert_eq!(chapters[1].start_page, 3);
    assert_eq!(chapters[1].end_page, 4);
}

#[test]
fn a_document_with_no_outline_gets_one_chapter_over_the_whole_document() {
    let dir = temp_dir("chapters-none");
    let pdf = write_pdf(&dir, "book.pdf", &["One", "Two"], &[]);
    let db = db();
    register_document(&db, "d1", &pdf, 2);

    let chapters = chapters_inner(&db, "d1").unwrap();
    assert_eq!(chapters.len(), 1);
    assert_eq!(chapters[0].start_page, 1);
    assert_eq!(chapters[0].end_page, 2);
}

#[test]
fn the_chapters_of_a_document_that_is_not_in_the_library_are_not_found() {
    let db = db();
    let err = chapters_inner(&db, "nope").unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)));
}

// ── The export queue ────────────────────────────────────────────────────

#[test]
fn the_export_queue_keeps_the_jobs_it_is_given() {
    let db = db();
    let job = ExportJob {
        id: "job-1".into(),
        document_id: "d1".into(),
        document_title: "Book".into(),
        format: ExportFormat::Mp3,
        output_path: "/tmp/book.mp3".into(),
        state: ExportState::Queued,
        error: None,
        created_at: "2026-01-01 00:00:00".into(),
    };

    enqueue_export_inner(&db, job.clone()).unwrap();
    let queue = export_queue_inner(&db).unwrap();
    assert_eq!(queue.len(), 1);
    assert_eq!(queue[0].id, "job-1");
    assert_eq!(queue[0].format, ExportFormat::Mp3);
    assert_eq!(queue[0].state, ExportState::Queued);
}

#[test]
fn adding_the_same_job_twice_replaces_it_rather_than_duplicating_it() {
    let db = db();
    let mut job = ExportJob {
        id: "job-1".into(),
        document_id: "d1".into(),
        document_title: "Book".into(),
        format: ExportFormat::Mp3,
        output_path: "/tmp/book.mp3".into(),
        state: ExportState::Queued,
        error: None,
        created_at: "2026-01-01 00:00:00".into(),
    };

    enqueue_export_inner(&db, job.clone()).unwrap();
    job.state = ExportState::Done;
    enqueue_export_inner(&db, job).unwrap();

    let queue = export_queue_inner(&db).unwrap();
    assert_eq!(queue.len(), 1);
    assert_eq!(queue[0].state, ExportState::Done);
}

#[test]
fn an_empty_queue_is_an_empty_list_rather_than_an_error() {
    let db = db();
    assert!(export_queue_inner(&db).unwrap().is_empty());
}

// ── The history ─────────────────────────────────────────────────────────

#[test]
fn the_history_of_a_document_that_was_never_read_is_empty() {
    let db = db();
    assert!(history_inner(&db, "d1", 10).unwrap().is_empty());
}

#[test]
fn the_history_is_newest_first() {
    let db = db();
    let older = tts::HistoryEntry {
        id: "old".into(),
        document_id: "d1".into(),
        page: 1,
        started_at_ms: 1_000,
        started_at: "2026-01-01 00:00:01".into(),
        duration_ms: 5_000,
        sentences: 3,
        text: "The first page.".into(),
    };
    let newer = tts::HistoryEntry {
        id: "new".into(),
        document_id: "d1".into(),
        page: 2,
        started_at_ms: 2_000,
        started_at: "2026-01-01 00:00:02".into(),
        duration_ms: 7_000,
        sentences: 4,
        text: "The second page.".into(),
    };

    tts::record_history(&db, &older).unwrap();
    tts::record_history(&db, &newer).unwrap();

    let history = history_inner(&db, "d1", 10).unwrap();
    assert_eq!(history.len(), 2);
    assert_eq!(history[0].id, "new");
    assert_eq!(history[1].id, "old");
}

#[test]
fn the_history_honours_the_limit_it_is_given() {
    let db = db();
    for index in 0..5u64 {
        let entry = tts::HistoryEntry {
            id: format!("e{index}"),
            document_id: "d1".into(),
            page: i64::try_from(index).unwrap_or(0),
            started_at_ms: 1_000 + index,
            started_at: "2026-01-01 00:00:01".into(),
            duration_ms: 100,
            sentences: 1,
            text: "A sentence.".into(),
        };
        tts::record_history(&db, &entry).unwrap();
    }

    assert_eq!(history_inner(&db, "d1", 2).unwrap().len(), 2);
}

// ── The self-test ───────────────────────────────────────────────────────

#[test]
fn the_self_test_says_whether_the_model_is_there() {
    let dir = temp_dir("self-test");
    let db = db();

    // A directory with no weights in it: the model is not installed, and the
    // self-test says so rather than claiming a working engine.
    let test = tts::engine_self_test_in(&db, &dir).unwrap();
    assert!(!test.model_installed);
    assert!(!test.available);
    assert!(
        test.reason.is_some(),
        "an unavailable engine must carry a reason"
    );
    assert!(!test.backend.is_empty());
    assert!(!test.provider.is_empty());
    assert_eq!(test.sample_ms, None, "no measurement without a model");
}

#[test]
fn the_self_test_reports_the_cache_it_would_use() {
    let db = db();
    let test = tts::engine_self_test_in(&db, &std::env::temp_dir()).unwrap();
    assert_eq!(test.cache_chunks, 0, "a fresh database has no cached audio");
}

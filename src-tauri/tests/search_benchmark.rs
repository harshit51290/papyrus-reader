//! Search performance benchmark (feature 600).
//!
//! Seeds a real on-disk database with 2400 synthetic documents of 8 indexed
//! pages each — the size of a working library — plus one collection of 120 of
//! them, then runs the three shapes of search the reader actually performs.
//! Each variant goes through the public entry point the UI uses, so the
//! measured path is the shipped one, including its caps and metadata pass:
//!
//! - a rare short term that only a few documents hold,
//! - a common term that matches every page,
//! - the same common term scoped to the collection.
//!
//! Timings are printed and quoted in handovers; they are not asserted against
//! a budget (machine-relative). The cheap assertions below only pin truth:
//! the rare term is found, the collection answers with a subset of the
//! library, and every collection hit belongs to a member.
//!
//! The test is `#[ignore]`-d so the normal `cargo test` stays hermetic and
//! fast. Run it with:
//!
//! ```text
//! cargo test --test search_benchmark -- --ignored --nocapture
//! ```

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Instant;

use papyrus_reader_lib::database::models::{CreateDocumentParams, SearchOptions, SearchScope};
use papyrus_reader_lib::database::Database;
use papyrus_reader_lib::services::{library, search};

const DOCUMENTS: usize = 2400;
const PAGES_PER_DOCUMENT: usize = 8;
const COLLECTION_MEMBERS: usize = 120;
const RARE_TERM: &str = "seismograph";
const COMMON_TERM: &str = "quantum";

/// A scratch directory that cleans up after itself: removed on drop, even if
/// the run panics partway through.
struct ScratchDir(PathBuf);

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A short page of synthetic prose. `quantum` appears on every page; the rare
/// term only where `has_rare_term` says so.
fn page_text(doc_index: usize, page: usize) -> String {
    let mut text = format!(
        "paper {doc_index} records the quantum lattice drift on page {page}. \
         The survey table lists every observation and the notes for this \
         chapter repeat the drift summary, so the indexed content is long \
         enough to be worth searching.",
    );
    if has_rare_term(doc_index) {
        text.push_str(&format!(
            " The {RARE_TERM} reading for page {page} was recorded in full."
        ));
    }
    text
}

/// One document in ~ four holds the rare term, so the library-wide search for
/// it has a few hits to rank rather than thousands to truncate.
fn has_rare_term(doc_index: usize) -> bool {
    doc_index % 600 == 17
}

fn seed(dir: &Path) -> (Database, HashSet<String>, HashSet<String>, String) {
    let db = Database::open(&dir.join("papyrus-bench.db")).expect("the benchmark database opens");
    let mut document_ids: HashSet<String> = HashSet::new();
    let mut member_ids: HashSet<String> = HashSet::new();
    let collection = library::create_collection(&db, "Bench collection", None, None, None, None)
        .expect("the benchmark collection is created");

    for index in 0..DOCUMENTS {
        let doc = library::create(
            &db,
            CreateDocumentParams {
                title: format!("Paper {index:04} on drifting lattices"),
                author: "An Author".into(),
                path: format!("/bench/paper-{index}.pdf"),
                hash: format!("hash-{index}"),
                pages: PAGES_PER_DOCUMENT as i64,
                file_size: 4096,
                cover_path: None,
                subject: None,
                keywords: None,
                creator: None,
                producer: None,
            },
        )
        .expect("the benchmark document is created");

        let pages: Vec<(i64, String)> = (1..=PAGES_PER_DOCUMENT)
            .map(|page| (page as i64, page_text(index, page)))
            .collect();
        search::index_document(&db, &doc.id, &pages).expect("the benchmark document is indexed");

        document_ids.insert(doc.id.clone());
        if index < COLLECTION_MEMBERS {
            library::add_to_collection(&db, &doc.id, &collection.id)
                .expect("the document joins the collection");
            member_ids.insert(doc.id);
        }
    }

    (db, document_ids, member_ids, collection.id)
}

fn ms(elapsed: std::time::Duration) -> f64 {
    elapsed.as_secs_f64() * 1000.0
}

#[test]
#[ignore = "feature 600: the search performance benchmark tool; run with -- --ignored --nocapture"]
fn search_benchmarks_report_their_timings() {
    let dir = ScratchDir(
        std::env::temp_dir().join(format!("papyrus-search-bench-{}", std::process::id())),
    );
    std::fs::create_dir_all(&dir.0).expect("the scratch directory exists");

    let started = Instant::now();
    let (db, _document_ids, member_ids, collection_id) = seed(&dir.0);
    let seed_ms = ms(started.elapsed());

    println!();
    println!("search performance benchmark (feature 600)");
    println!("  seeded documents     {DOCUMENTS}");
    println!("  pages per document   {PAGES_PER_DOCUMENT}");
    println!("  collection members   {COLLECTION_MEMBERS}");
    println!("  seeding took         {seed_ms:.0} ms");

    let library_scope = SearchScope::Library;

    // A whole-library search for a term only four documents hold. This is the
    // "where does this word appear at all" case: small result, full index
    // ranking.
    let started = Instant::now();
    let rare =
        search::search_with_options(&db, &library_scope, &SearchOptions::default(), RARE_TERM)
            .expect("the rare search runs");
    let rare_ms = ms(started.elapsed());
    println!(
        "  {RARE_TERM:>12} (library)     {:>9.2} ms — documents {} hits {} truncated {}",
        rare_ms, rare.total_documents, rare.total_hits, rare.truncated
    );

    // The worst case for the caps: a term on every page of every document.
    // The per-document cap and the overall cap must keep the response a fixed
    // size no matter how large the library grows.
    let started = Instant::now();
    let common =
        search::search_with_options(&db, &library_scope, &SearchOptions::default(), COMMON_TERM)
            .expect("the common search runs");
    let common_ms = ms(started.elapsed());
    println!(
        "  {COMMON_TERM:>12} (library)     {:>9.2} ms — documents {} hits {} truncated {}",
        common_ms, common.total_documents, common.total_hits, common.truncated
    );

    // The same common term, but the reach is one collection. The index is
    // still asked the MATCH it answers everywhere; the membership clause pays
    // for the collection by answering before non-member work happens.
    let collection_scope = SearchScope::Collection {
        collection_id: collection_id.clone(),
    };
    let started = Instant::now();
    let scoped = search::search_with_options(
        &db,
        &collection_scope,
        &SearchOptions::default(),
        COMMON_TERM,
    )
    .expect("the scoped search runs");
    let scoped_ms = ms(started.elapsed());
    println!(
        "  {COMMON_TERM:>12} (collection) {:>9.2} ms — documents {} hits {} truncated {}",
        scoped_ms, scoped.total_documents, scoped.total_hits, scoped.truncated
    );

    // ── the benchmark is still a test ────────────────────────────────────
    assert!(
        !rare.groups.is_empty(),
        "the rare term the seeder planted must be found"
    );
    assert!(
        common.total_documents > rare.total_documents,
        "a term on every page outnumbers a term in a handful of documents"
    );
    assert!(
        !scoped.groups.is_empty(),
        "the collection holds every planted term, so the scoped search answers"
    );
    for group in &scoped.groups {
        assert!(
            member_ids.contains(&group.document_id),
            "every collection answer belongs to a collection member (feature 599)"
        );
    }
}

//! Integration check: parse the outline of the generated demo PDF.
//!
//! The demo file is produced by `npm run demo-pdf`. If it is absent the test
//! is skipped rather than failing, so the suite stays hermetic on CI.
//!
//! Run: npm run demo-pdf && cargo test --test demo_outline -- --nocapture

use std::path::PathBuf;

fn demo_pdf() -> Option<PathBuf> {
    let path = std::env::var("TEMP")
        .ok()
        .map(|t| PathBuf::from(t).join("papyrus-demo.pdf"))?;
    path.exists().then_some(path)
}

#[test]
fn demo_outline_parses_in_document_order() {
    let Some(path) = demo_pdf() else {
        eprintln!("skipping: run `npm run demo-pdf` first");
        return;
    };

    let entries = papyrus_reader_lib::services::pdf::outline(&path).unwrap();

    let titles: Vec<&str> = entries.iter().map(|e| e.title.as_str()).collect();
    assert_eq!(
        titles,
        vec![
            "Front Matter",
            "Preface",
            "Introduction",
            "The Problem",
            "Prior Work",
            "Methods",
            "Data Collection",
            "Analysis",
            "Results",
            "Quantitative",
            "Qualitative",
            "Discussion",
            "Limitations",
            "Conclusion",
        ],
        "outline must come back in document order, not grouped by depth"
    );

    let levels: Vec<u32> = entries.iter().map(|e| e.level).collect();
    assert_eq!(levels, vec![0, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 0]);

    // Every entry must point at a real page.
    let info = papyrus_reader_lib::services::pdf::inspect(&path).unwrap();
    assert_eq!(info.page_count, 12);
    for e in &entries {
        assert!(
            e.page_number >= 1 && e.page_number <= info.page_count,
            "{} points at page {}, outside 1..={}",
            e.title,
            e.page_number,
            info.page_count
        );
    }
}

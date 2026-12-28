//! PDF export and interoperability (features 943, 944, 945, 947, 948, 949, 950, 963).
//!
//! Everything here is about getting a document *out* of the reader in the
//! shape the reader needs: merged with another document, split into its
//! chapters, reduced to a page range, flattened to text, opened up to show
//! which fonts it embeds and what it carries inside it, or handed over as a
//! list of highlights.
//!
//! Four rules shape the module:
//!
//! 1. **A page range is a type, not two numbers.** A range whose end is
//!    before its start is not an empty range; it is a mistake, and
//!    [`PageRange`] makes that mistake unrepresentable at every entry point.
//! 2. **A format is an enum, not a string.** [`AnnotationFormat`] and
//!    [`TextFormat`] have exactly the variants they are documented to have,
//!    and the boundary rejects anything else rather than guessing.
//! 3. **A plan is decided before anything is written.** Splitting a book
//!    computes the whole [`SplitPlan`] first, so a range that turns out to
//!    be impossible stops the split before the first file exists.
//! 4. **A write is atomic.** Every output goes to a temporary file that is
//!    renamed into place, so a crash mid-write leaves the previous file
//!    intact rather than a truncated PDF.
//!
//! Rendering is deliberately absent: rasterising a page needs a renderer this
//! repo does not have (PDF.js owns that in the webview), so
//! [`render_page_png`] says so rather than emitting a placeholder image.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

use crate::database::models::{Annotation, AnnotationFilter, AnnotationRect, AnnotationSort};
use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::{annotations, library, pdf};

// ── Page range ─────────────────────────────────────────────────────────

/// An inclusive, 1-based range of pages.
///
/// The pair is validated on the way in, because the two failure modes are
/// not the same mistake. A range that ends before it starts (`20-10`) is a
/// mistake the reader needs to hear about; a range that starts at page 0 is
/// a mistake the *caller* made, because pages are numbered from 1.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "RawPageRange")]
pub struct PageRange {
    /// The first page, 1-based and inclusive.
    pub first: u32,
    /// The last page, 1-based and inclusive.
    pub last: u32,
}

/// The wire shape of a page range, before it is checked.
#[derive(Deserialize)]
struct RawPageRange {
    first: u32,
    last: u32,
}

impl TryFrom<RawPageRange> for PageRange {
    type Error = AppError;

    fn try_from(raw: RawPageRange) -> Result<Self, Self::Error> {
        PageRange::new(raw.first, raw.last)
    }
}

impl PageRange {
    /// Builds a range, rejecting one that cannot exist.
    ///
    /// # Errors
    /// [`AppError::InvalidArgument`] when `first` is below 1 or `last` is
    /// before `first`.
    pub fn new(first: u32, last: u32) -> AppResult<Self> {
        if first == 0 {
            return Err(AppError::InvalidArgument(
                "pages are numbered from 1, so a range cannot start at page 0".into(),
            ));
        }
        if last < first {
            return Err(AppError::InvalidArgument(format!(
                "page range {first}-{last} ends before it starts"
            )));
        }
        Ok(PageRange { first, last })
    }

    /// Parses `"10-20"` into a range.
    ///
    /// # Errors
    /// [`AppError::InvalidArgument`] for anything that is not two page
    /// numbers joined by a single `-`, and for a range that could not exist.
    pub fn parse(text: &str) -> AppResult<Self> {
        let trimmed = text.trim();
        let Some((first_text, last_text)) = trimmed.split_once('-') else {
            return Err(AppError::InvalidArgument(format!(
                "page range {text:?} must be written as \"first-last\", for example \"10-20\""
            )));
        };
        if last_text.contains('-') {
            return Err(AppError::InvalidArgument(format!(
                "page range {text:?} must contain exactly one \"-\""
            )));
        }

        let first = parse_page_number(first_text, text)?;
        let last = parse_page_number(last_text, text)?;
        PageRange::new(first, last)
    }

    /// Re-checks a range that was built by hand.
    ///
    /// The fields are public so the frontend can read them, which means a
    /// range can also be written by hand. Every operation that consumes one
    /// calls this first, so a bad range cannot reach the file system.
    pub fn validate(self) -> AppResult<Self> {
        PageRange::new(self.first, self.last)
    }

    /// How many pages this range covers.
    pub fn count(self) -> u32 {
        self.last - self.first + 1
    }

    /// Whether a 1-based page number falls inside this range.
    pub fn contains(self, page: u32) -> bool {
        page >= self.first && page <= self.last
    }
}

/// Parses one half of a page range.
fn parse_page_number(text: &str, whole: &str) -> AppResult<u32> {
    text.trim().parse::<u32>().map_err(|_| {
        AppError::InvalidArgument(format!(
            "page range {whole:?} has a page number that is not a number"
        ))
    })
}

// ── Formats ────────────────────────────────────────────────────────────

/// The formats a document's annotations can be exported in.
///
/// A closed set on purpose. The export format reaches a file writer and a
/// file extension, so an unrecognised value is not a formatting nuisance: it
/// is a string that would have to be trusted.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum AnnotationFormat {
    /// Comma-separated values, one row per annotation.
    Csv,
    /// A JSON array of annotation objects.
    Json,
    /// Adobe's XML annotation format, which Acrobat and Reader open.
    Xfdf,
}

impl AnnotationFormat {
    /// The exact token this format is requested by.
    pub fn token(self) -> &'static str {
        match self {
            AnnotationFormat::Csv => "Csv",
            AnnotationFormat::Json => "Json",
            AnnotationFormat::Xfdf => "Xfdf",
        }
    }

    /// Parses the token this format is requested by.
    ///
    /// The match is exact. `"CSv"` is not a spelling of `"Csv"`: a parser
    /// that folded case would be a parser whose behaviour depends on the
    /// casing a caller happened to use, and the whole point of the enum is
    /// that the set of accepted values does not depend on the string.
    ///
    /// # Errors
    /// [`AppError::InvalidArgument`] for any other token.
    pub fn parse(text: &str) -> AppResult<Self> {
        // The wire form is lower case, matching every other closed set in the
        // app — `parse_sort_field` in `services::library` takes `"title"` and
        // `"file_size"`, not `"Title"`. One convention across the IPC boundary
        // is worth more than a spelling that reads like a Rust variant name.
        match text.trim() {
            "csv" => Ok(AnnotationFormat::Csv),
            "json" => Ok(AnnotationFormat::Json),
            "xfdf" => Ok(AnnotationFormat::Xfdf),
            other => Err(AppError::InvalidArgument(format!(
                "unknown annotation export format {other:?}; expected csv, json or xfdf"
            ))),
        }
    }
}

/// The shapes extracted text can be handed over in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum TextFormat {
    /// The text as it is, one block per page.
    Plain,
    /// The text with a heading per page, ready to read in a Markdown viewer.
    Markdown,
}

impl TextFormat {
    /// The exact token this format is requested by.
    pub fn token(self) -> &'static str {
        match self {
            TextFormat::Plain => "Plain",
            TextFormat::Markdown => "Markdown",
        }
    }

    /// Parses the token this format is requested by.
    ///
    /// # Errors
    /// [`AppError::InvalidArgument`] for any other token.
    pub fn parse(text: &str) -> AppResult<Self> {
        match text.trim() {
            "plain" => Ok(TextFormat::Plain),
            "markdown" => Ok(TextFormat::Markdown),
            other => Err(AppError::InvalidArgument(format!(
                "unknown text export format {other:?}; expected plain or markdown"
            ))),
        }
    }
}

// ── Inputs and outputs ─────────────────────────────────────────────────

/// One document to merge into the output.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MergeInput {
    /// Where the PDF is.
    pub path: PathBuf,
    /// The name this document goes by in the merged table of contents.
    pub title: String,
}

/// A font the document uses.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FontInfo {
    /// The font's base name, e.g. `Helvetica-Bold`.
    pub name: String,
    /// The font's subtype, e.g. `Type1`, `TrueType` or `Type0`.
    pub subtype: String,
    /// True when the font program is embedded in the file rather than
    /// expected to be installed on the reader's machine.
    pub embedded: bool,
    /// The size of the embedded font program in bytes, when there is one.
    pub size: Option<u64>,
}

/// A file carried inside a PDF.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EmbeddedFile {
    /// The name the document gives the file.
    pub name: String,
    /// How many bytes were written.
    pub size: u64,
    /// Where it was written.
    pub path: PathBuf,
}

/// How a PDF should be split.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SplitMode {
    /// One file per named page range.
    Ranges { parts: Vec<SplitPart> },
    /// One file per top-level bookmark.
    Bookmarks,
    /// One file per fixed-size block of pages.
    Size { max_pages: u32 },
}

/// One named part of a split.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SplitPart {
    /// The name of the part. It is turned into a file name, so it is
    /// sanitised rather than trusted.
    pub name: String,
    /// The page range, written as `first-last`.
    pub range: String,
}

/// The plan a split follows: a name and a page range per output file.
pub type SplitPlan = Vec<(String, PageRange)>;

// ── Merge ──────────────────────────────────────────────────────────────

/// Merges several PDFs into one document (feature 944).
///
/// The page trees are concatenated, so a document that inherits its
/// `/MediaBox` or `/Resources` from the tree root keeps doing so. Each input
/// also becomes an entry in the merged table of contents, which is what
/// makes the result a book rather than a pile.
///
/// # Errors
/// [`AppError::InvalidArgument`] when there is nothing to merge;
/// [`AppError::Pdf`] when an input cannot be read; [`AppError::Io`] when the
/// output cannot be written.
pub fn merge(_db: &Database, inputs: &[MergeInput], output: &Path) -> AppResult<usize> {
    if inputs.is_empty() {
        return Err(AppError::InvalidArgument(
            "merging needs at least one document".into(),
        ));
    }

    let mut merged = lopdf::Document::with_version("1.5");
    let mut next_id: u32 = 1;
    let mut kids: Vec<lopdf::Object> = Vec::new();
    let mut total_pages: u32 = 0;
    // (title, the page object the title points at) for the merged contents.
    let mut contents: Vec<(String, lopdf::ObjectId)> = Vec::new();

    for input in inputs {
        let mut source = load_document(&input.path)?;
        // Every source is renumbered into its own id space, so two documents
        // that happen to use the same object numbers do not collide.
        source.renumber_objects_with(next_id);
        next_id = source.max_id + 1;

        let catalog_id = source
            .trailer
            .get(b"Root")
            .ok()
            .and_then(|o| o.as_reference().ok())
            .ok_or_else(|| {
                AppError::Pdf(format!("{} has no document catalog", input.path.display()))
            })?;
        let info_id = source
            .trailer
            .get(b"Info")
            .ok()
            .and_then(|o| o.as_reference().ok());
        let tree_root = root_pages_id(&source)?;
        let page_ids: Vec<lopdf::ObjectId> = source.get_pages().into_values().collect();

        // The merged document has one catalog and one page tree of its own,
        // so the source's are left behind.
        for (id, object) in source.objects {
            if id == catalog_id || Some(id) == info_id {
                continue;
            }
            merged.objects.insert(id, object);
        }

        kids.push(lopdf::Object::Reference(tree_root));
        total_pages += page_ids.len() as u32;
        if let Some(first_page) = page_ids.first() {
            contents.push((input.title.clone(), *first_page));
        }
    }

    // The copied objects were numbered by hand, so the merged document's
    // highest object number has to be set explicitly. Without it the
    // cross-reference table stops short of the pages, and the result opens
    // as a document with no pages in it.
    merged.max_id = merged.max_id.max(next_id - 1);

    let mut pages = lopdf::Dictionary::new();
    pages.set("Type", "Pages");
    pages.set("Kids", lopdf::Object::Array(kids.clone()));
    pages.set("Count", total_pages as i64);
    let pages_id = merged.add_object(pages);

    // Each source's tree becomes a branch of the merged tree.
    for kid in &kids {
        if let lopdf::Object::Reference(id) = kid {
            if let Some(lopdf::Object::Dictionary(dict)) = merged.objects.get_mut(id) {
                dict.set("Parent", pages_id);
            }
        }
    }

    let mut catalog = lopdf::Dictionary::new();
    catalog.set("Type", "Catalog");
    catalog.set("Pages", pages_id);
    let catalog_id = merged.add_object(catalog);
    merged.trailer.set("Root", catalog_id);

    let mut info = lopdf::Dictionary::new();
    info.set("Producer", lopdf::Object::string_literal("Papyrus Reader"));
    let info_id = merged.add_object(info);
    merged.trailer.set("Info", info_id);

    // The table of contents is built last: the page ids it points at are
    // final by then.
    for (title, page) in &contents {
        merged.add_bookmark(
            lopdf::Bookmark::new(title.clone(), [0.0, 0.0, 0.0], 0, *page),
            None,
        );
    }
    if let Some(outlines_id) = merged.build_outline() {
        if let Ok(lopdf::Object::Dictionary(dict)) = merged.get_object_mut(catalog_id) {
            dict.set("Outlines", lopdf::Object::Reference(outlines_id));
            dict.set("PageMode", "UseOutlines");
        }
    }

    write_document(&mut merged, output)?;
    Ok(total_pages as usize)
}

// ── Split ──────────────────────────────────────────────────────────────

/// Splits a PDF into one file per named page range (feature 945).
///
/// The whole plan is checked against the document before the first file is
/// written, so a range that runs off the end of the book stops the split
/// rather than leaving half a split behind.
///
/// # Errors
/// [`AppError::InvalidArgument`] for an empty plan or a range the document
/// cannot satisfy; [`AppError::Pdf`] when the source cannot be read.
pub fn split_by_ranges(
    _db: &Database,
    source: &Path,
    ranges: &[(String, PageRange)],
    out_dir: &Path,
) -> AppResult<Vec<PathBuf>> {
    if ranges.is_empty() {
        return Err(AppError::InvalidArgument(
            "splitting needs at least one range".into(),
        ));
    }

    let document = load_document(source)?;
    let page_count = document.get_pages().len() as u32;

    // Validate every range before writing anything.
    let mut plan: SplitPlan = Vec::with_capacity(ranges.len());
    for (name, range) in ranges {
        let range = range.validate()?;
        if range.last > page_count {
            return Err(AppError::InvalidArgument(format!(
                "page range {}-{} runs past the end of {}: the document has {page_count} pages",
                range.first,
                range.last,
                source.display()
            )));
        }
        plan.push((name.clone(), range));
    }

    write_parts(source, &plan, out_dir)
}

/// Splits a PDF into one file per top-level bookmark (feature 945).
///
/// # Errors
/// [`AppError::Export`] when the document has no outline to split by — the
/// error says so, because the two alternatives (one giant file, or no files
/// at all) both look like a bug to the reader who asked for chapters.
pub fn split_by_bookmarks(
    _db: &Database,
    source: &Path,
    out_dir: &Path,
) -> AppResult<Vec<PathBuf>> {
    let entries = pdf::outline(source)?;
    if entries.is_empty() {
        return Err(AppError::Export(format!(
            "{} has no bookmarks to split by; it has no table of contents",
            source.display()
        )));
    }

    let document = load_document(source)?;
    let page_count = document.get_pages().len() as u32;

    // Chapters are the shallowest entries in the outline. A document whose
    // outline starts at level 1 still has chapters, they are just numbered
    // from one.
    let top_level = entries.iter().map(|e| e.level).min().unwrap_or(0);
    let starts: Vec<&pdf::OutlineEntry> = entries.iter().filter(|e| e.level == top_level).collect();

    let mut plan: SplitPlan = Vec::with_capacity(starts.len());
    for (index, entry) in starts.iter().enumerate() {
        let first = entry.page_number.max(1);
        let last = match starts.get(index + 1) {
            Some(next) => next.page_number.saturating_sub(1),
            None => page_count,
        };
        // Two chapters that start on the same page leave the first one with
        // no pages at all; there is no file to write for it.
        if last < first || first > page_count {
            continue;
        }
        plan.push((entry.title.clone(), PageRange::new(first, last)?));
    }

    if plan.is_empty() {
        return Err(AppError::Export(format!(
            "the bookmarks in {} do not point at any pages, so there is nothing to split",
            source.display()
        )));
    }

    write_parts(source, &plan, out_dir)
}

/// Splits a PDF into blocks of at most `max_pages` pages (feature 945).
///
/// # Errors
/// [`AppError::InvalidArgument`] when `max_pages` is zero.
pub fn split_by_size(
    _db: &Database,
    source: &Path,
    max_pages: u32,
    out_dir: &Path,
) -> AppResult<Vec<PathBuf>> {
    if max_pages == 0 {
        return Err(AppError::InvalidArgument(
            "a split block must hold at least one page".into(),
        ));
    }

    let document = load_document(source)?;
    let page_count = document.get_pages().len() as u32;

    let mut plan: SplitPlan = Vec::new();
    let mut first = 1u32;
    while first <= page_count {
        let last = (first + max_pages - 1).min(page_count);
        plan.push((
            format!("Pages {first}-{last}"),
            PageRange::new(first, last)?,
        ));
        first = last + 1;
    }

    if plan.is_empty() {
        return Err(AppError::Export(format!(
            "{} has no pages to split",
            source.display()
        )));
    }

    write_parts(source, &plan, out_dir)
}

/// Writes one file per entry in a split plan.
fn write_parts(source: &Path, plan: &SplitPlan, out_dir: &Path) -> AppResult<Vec<PathBuf>> {
    std::fs::create_dir_all(out_dir)?;

    let mut written = Vec::with_capacity(plan.len());
    for (index, (name, range)) in plan.iter().enumerate() {
        let file_name = format!("{:02} {}.pdf", index + 1, safe_file_stem(name));
        let path = out_dir.join(file_name);
        let mut document = load_document(source)?;
        let _pages = extract_pages_from(&mut document, *range, source)?;
        write_document(&mut document, &path)?;
        written.push(path);
    }
    Ok(written)
}

// ── Page extraction ────────────────────────────────────────────────────

/// Writes the pages in `range` to a new PDF (feature 943).
///
/// # Errors
/// [`AppError::InvalidArgument`] when the range runs past the end of the
/// document; [`AppError::Pdf`] when the source cannot be read.
pub fn extract_pages(
    _db: &Database,
    source: &Path,
    range: PageRange,
    output: &Path,
) -> AppResult<usize> {
    let range = range.validate()?;
    let mut document = load_document(source)?;
    let written = extract_pages_from(&mut document, range, source)?;
    write_document(&mut document, output)?;
    Ok(written)
}

/// Removes every page outside `range` from an open document.
///
/// The page tree is left alone otherwise: an intermediate tree node may
/// carry the `/MediaBox` or `/Resources` its pages inherit, and rebuilding
/// the tree would lose them.
fn extract_pages_from(
    document: &mut lopdf::Document,
    range: PageRange,
    source: &Path,
) -> AppResult<usize> {
    let page_ids: Vec<lopdf::ObjectId> = document.get_pages().into_values().collect();
    let page_count = page_ids.len() as u32;

    if range.last > page_count {
        return Err(AppError::InvalidArgument(format!(
            "page range {}-{} runs past the end of {}: the document has {page_count} pages",
            range.first,
            range.last,
            source.display()
        )));
    }

    let removed: Vec<u32> = (1..=page_count)
        .filter(|page| !range.contains(*page))
        .collect();
    document.delete_pages(&removed);

    // The outline belongs to the document that was there before; the pages
    // it points at are gone.
    if let Some(catalog_id) = document
        .trailer
        .get(b"Root")
        .ok()
        .and_then(|o| o.as_reference().ok())
    {
        if let Ok(lopdf::Object::Dictionary(dict)) = document.get_object_mut(catalog_id) {
            dict.remove(b"Outlines");
            dict.remove(b"PageMode");
        }
    }

    // Whatever the removed pages used is now unreachable.
    document.prune_objects();

    Ok(range.count() as usize)
}

// ── Text ───────────────────────────────────────────────────────────────

/// Extracts the document's text (feature 949).
///
/// # Errors
/// [`AppError::Pdf`] when the pages cannot be decoded;
/// [`AppError::Export`] when the document turns out to have no extractable
/// text at all — a scanned book, most often. Returning an empty string there
/// would look like a successful export of nothing.
pub fn extract_text(_db: &Database, source: &Path, format: TextFormat) -> AppResult<String> {
    let document = load_document(source)?;
    let pages: Vec<u32> = document.get_pages().keys().copied().collect();

    // Each page is read on its own, so the export can say which page failed
    // rather than reporting one opaque failure for the whole document.
    let mut blocks: Vec<String> = Vec::with_capacity(pages.len());
    for page in &pages {
        let text = document
            .extract_text(std::slice::from_ref(page))
            .map_err(|e| {
                AppError::Export(format!(
                    "the text of page {page} could not be read: {e}. The document may use an \
                     embedded font without a Unicode map, which this build cannot decode."
                ))
            })?;
        blocks.push(normalise_text(&text));
    }

    if blocks.iter().all(|block| block.trim().is_empty()) {
        return Err(AppError::Export(format!(
            "no text could be extracted from {}; its pages may be scanned images",
            source.display()
        )));
    }

    Ok(match format {
        TextFormat::Plain => {
            let mut out = String::new();
            for block in &blocks {
                if block.trim().is_empty() {
                    continue;
                }
                if !out.is_empty() {
                    out.push_str("\n\n");
                }
                out.push_str(block);
            }
            out
        }
        TextFormat::Markdown => {
            let mut out = String::from("# Extracted text\n\n");
            for (index, block) in blocks.iter().enumerate() {
                if block.trim().is_empty() {
                    continue;
                }
                out.push_str(&format!("## Page {}\n\n", index + 1));
                out.push_str(block);
                out.push_str("\n\n");
            }
            out
        }
    })
}

/// Tidies extracted text: no trailing spaces, no runs of blank lines.
fn normalise_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut blank_run = 0;
    for line in text.lines() {
        let trimmed = line.trim_end();
        if trimmed.is_empty() {
            blank_run += 1;
            if blank_run > 1 {
                continue;
            }
        } else {
            blank_run = 0;
        }
        out.push_str(trimmed);
        out.push('\n');
    }
    while out.ends_with('\n') {
        out.pop();
    }
    out
}

// ── Fonts ──────────────────────────────────────────────────────────────

/// Lists the fonts the document uses (feature 948).
///
/// # Errors
/// [`AppError::Pdf`] when the document cannot be read.
pub fn extract_fonts(_db: &Database, source: &Path) -> AppResult<Vec<FontInfo>> {
    let document = load_document(source)?;

    // Keyed by (name, subtype) so the same font used on forty pages is
    // listed once, and the order is the same on every run.
    let mut fonts: BTreeMap<(String, String), FontInfo> = BTreeMap::new();

    for page_id in document.get_pages().into_values() {
        let page_fonts = document.get_page_fonts(page_id).map_err(|e| {
            AppError::Pdf(format!(
                "the fonts of {} are unreadable: {e}",
                source.display()
            ))
        })?;
        for (_, font) in page_fonts {
            let name = font_name(font);
            let subtype = font_subtype(font);
            let (embedded, size) = font_program(&document, font);
            fonts
                .entry((name.clone(), subtype.clone()))
                .or_insert(FontInfo {
                    name,
                    subtype,
                    embedded,
                    size,
                });
        }
    }

    Ok(fonts.into_values().collect())
}

/// The `/BaseFont` name of a font dictionary.
fn font_name(font: &lopdf::Dictionary) -> String {
    font.get(b"BaseFont")
        .ok()
        .and_then(|o| {
            o.as_name_str()
                .ok()
                .map(str::to_string)
                .or_else(|| o.as_string().ok().map(|s| s.trim().to_string()))
        })
        .unwrap_or_else(|| "(unnamed)".to_string())
}

/// The `/Subtype` of a font dictionary.
fn font_subtype(font: &lopdf::Dictionary) -> String {
    font.get(b"Subtype")
        .ok()
        .and_then(|o| o.as_name_str().ok().map(str::to_string))
        .unwrap_or_else(|| "Unknown".to_string())
}

/// Whether the font carries its own program, and how big that program is.
fn font_program(document: &lopdf::Document, font: &lopdf::Dictionary) -> (bool, Option<u64>) {
    // A Type0 font keeps its descriptor on the descendant font.
    let descriptor = font
        .get(b"FontDescriptor")
        .ok()
        .and_then(|o| o.as_reference().ok())
        .and_then(|id| document.get_dictionary(id).ok())
        .or_else(|| {
            font.get(b"DescendantFonts")
                .ok()
                .and_then(|o| o.as_array().ok())
                .and_then(|fonts| fonts.first())
                .and_then(|f| f.as_reference().ok())
                .and_then(|id| document.get_dictionary(id).ok())
                .and_then(|d| d.get(b"FontDescriptor").ok())
                .and_then(|o| o.as_reference().ok())
                .and_then(|id| document.get_dictionary(id).ok())
        });

    let Some(descriptor) = descriptor else {
        return (false, None);
    };

    for key in [
        b"FontFile".as_slice(),
        b"FontFile2".as_slice(),
        b"FontFile3".as_slice(),
    ] {
        let program = descriptor
            .get(key)
            .ok()
            .and_then(|o| o.as_reference().ok())
            .and_then(|id| document.get_object(id).ok())
            .and_then(|o| o.as_stream().ok());
        if let Some(program) = program {
            return (true, Some(program.content.len() as u64));
        }
    }

    (false, None)
}

// ── Embedded files ─────────────────────────────────────────────────────

/// Writes the files carried inside the PDF (feature 949).
///
/// The names come out of an untrusted file, so every name is checked before
/// anything is written: a name containing a path separator or `..` is
/// refused rather than sanitised into something the reader did not ask for.
///
/// # Errors
/// [`AppError::Export`] when the document carries no embedded files, or
/// carries one with an unsafe name; [`AppError::Pdf`] when the document
/// cannot be read.
pub fn extract_embedded_files(
    _db: &Database,
    source: &Path,
    out_dir: &Path,
) -> AppResult<Vec<EmbeddedFile>> {
    let document = load_document(source)?;

    let specs = embedded_file_specs(&document)?;
    if specs.is_empty() {
        return Err(AppError::Export(format!(
            "{} carries no embedded files",
            source.display()
        )));
    }

    // The whole plan is checked first: a file with a hostile name stops the
    // extraction before the first safe file is written.
    let mut plan: Vec<(String, Vec<u8>)> = Vec::with_capacity(specs.len());
    for spec in &specs {
        let name = spec.name.clone();
        if !is_safe_embedded_name(&name) {
            return Err(AppError::Export(format!(
                "the embedded file {name:?} has a name that would escape the output \
                 directory, so it was not written"
            )));
        }
        plan.push((name, spec.content.clone()));
    }

    std::fs::create_dir_all(out_dir)?;

    let mut written = Vec::with_capacity(plan.len());
    for (name, content) in &plan {
        let path = out_dir.join(name);
        std::fs::write(&path, content)?;
        written.push(EmbeddedFile {
            name: name.clone(),
            size: content.len() as u64,
            path,
        });
    }
    Ok(written)
}

/// An embedded file, before it is written.
struct EmbeddedSpec {
    name: String,
    content: Vec<u8>,
}

/// Every embedded file in the document, in name-tree order.
fn embedded_file_specs(document: &lopdf::Document) -> AppResult<Vec<EmbeddedSpec>> {
    let Some(names_id) = document
        .catalog()
        .map_err(|e| AppError::Pdf(e.to_string()))?
        .get(b"Names")
        .ok()
        .and_then(|o| o.as_reference().ok())
    else {
        return Ok(Vec::new());
    };
    let Some(names) = document.get_dictionary(names_id).ok() else {
        return Ok(Vec::new());
    };
    let Some(embedded_id) = names
        .get(b"EmbeddedFiles")
        .ok()
        .and_then(|o| o.as_reference().ok())
    else {
        return Ok(Vec::new());
    };
    let Some(embedded) = document.get_dictionary(embedded_id).ok() else {
        return Ok(Vec::new());
    };

    let mut file_specs: Vec<lopdf::ObjectId> = Vec::new();
    collect_name_tree(document, embedded, &mut file_specs, 0);

    let mut specs = Vec::with_capacity(file_specs.len());
    for id in file_specs {
        let Some(spec) = document.get_dictionary(id).ok() else {
            continue;
        };
        let name = spec
            .get(b"UF")
            .ok()
            .and_then(|o| o.as_string().ok().map(|s| s.trim().to_string()))
            .or_else(|| {
                spec.get(b"F")
                    .ok()
                    .and_then(|o| o.as_string().ok().map(|s| s.trim().to_string()))
            })
            .unwrap_or_default();
        if name.is_empty() {
            continue;
        }
        let Some(content) = embedded_file_content(document, spec) else {
            continue;
        };
        specs.push(EmbeddedSpec { name, content });
    }
    Ok(specs)
}

/// Walks a PDF name tree, collecting the file specifications it holds.
fn collect_name_tree(
    document: &lopdf::Document,
    node: &lopdf::Dictionary,
    out: &mut Vec<lopdf::ObjectId>,
    depth: usize,
) {
    // A malformed file can nest a name tree arbitrarily deep.
    if depth > 16 {
        return;
    }
    if let Ok(entries) = node.get(b"Names").and_then(|o| o.as_array()) {
        // The array alternates key, value, key, value…
        for value in entries.iter().skip(1).step_by(2) {
            if let Ok(id) = value.as_reference() {
                out.push(id);
            }
        }
    }
    if let Ok(kids) = node.get(b"Kids").and_then(|o| o.as_array()) {
        for kid in kids {
            if let Ok(id) = kid.as_reference() {
                if let Ok(child) = document.get_dictionary(id) {
                    collect_name_tree(document, child, out, depth + 1);
                }
            }
        }
    }
}

/// The bytes of an embedded file, from its `/EF` dictionary.
fn embedded_file_content(document: &lopdf::Document, spec: &lopdf::Dictionary) -> Option<Vec<u8>> {
    let ef = spec.get(b"EF").ok().and_then(|o| o.as_reference().ok())?;
    let ef = document.get_dictionary(ef).ok()?;
    for key in [b"UF".as_slice(), b"F".as_slice()] {
        if let Some(stream) = ef
            .get(key)
            .ok()
            .and_then(|o| o.as_reference().ok())
            .and_then(|id| document.get_object(id).ok())
            .and_then(|o| o.as_stream().ok())
        {
            return Some(stream.content.clone());
        }
    }
    None
}

/// Whether an embedded file's name is safe to use as a file name.
///
/// A PDF is untrusted input and the name inside it is chosen by whoever
/// made the file. A name with a path separator in it would write outside
/// the output directory.
fn is_safe_embedded_name(name: &str) -> bool {
    let is_drive_prefixed =
        name.len() >= 2 && name.as_bytes()[0].is_ascii_alphabetic() && name.as_bytes()[1] == b':';
    !name.is_empty()
        && !is_drive_prefixed
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains(':')
        && !name.contains("..")
        && !name.contains('\0')
        && !name.chars().any(char::is_control)
        && name != "."
        && !Path::new(name).is_absolute()
}

// ── Annotation export ──────────────────────────────────────────────────

/// Exports a document's annotations (feature 950).
///
/// # Errors
/// [`AppError::NotFound`] when the document is not in the library;
/// [`AppError::Pdf`] when the document's page sizes cannot be read, which
/// XFDF needs and CSV and JSON do not.
pub fn export_annotations(
    db: &Database,
    document_id: &str,
    format: AnnotationFormat,
) -> AppResult<String> {
    // The document is looked up first, so an unknown id is refused rather
    // than answered with an empty table.
    let document = library::get(db, document_id)?;
    let annotations = annotations::list(
        db,
        document_id,
        &AnnotationFilter::default(),
        AnnotationSort::Page,
    )?;

    match format {
        AnnotationFormat::Csv => Ok(render_csv(&annotations)),
        AnnotationFormat::Json => render_json(&annotations),
        AnnotationFormat::Xfdf => {
            let sizes = page_sizes(&document.path)?;
            render_xfdf(&annotations, &sizes)
        }
    }
}

/// Writes a document's annotations to a file (feature 950).
///
/// # Errors
/// The same as [`export_annotations`], plus [`AppError::Io`] when the file
/// cannot be written.
pub fn export_annotations_file(
    db: &Database,
    document_id: &str,
    format: AnnotationFormat,
    output: &Path,
) -> AppResult<()> {
    let content = export_annotations(db, document_id, format)?;
    write_text(&content, output)
}

/// The size of each page, in PDF points, keyed by page number.
pub(crate) fn page_sizes(path: &str) -> AppResult<BTreeMap<u32, (f64, f64)>> {
    let info = pdf::inspect(Path::new(path)).map_err(|e| {
        AppError::Export(format!(
            "the page sizes of {path} could not be read, so the highlights cannot be placed: {e}"
        ))
    })?;

    let mut sizes = BTreeMap::new();
    for page in info.pages {
        sizes.insert(page.page_number, (page.width as f64, page.height as f64));
    }
    Ok(sizes)
}

/// The annotations as comma-separated values.
fn render_csv(annotations: &[Annotation]) -> String {
    let mut out = String::new();
    out.push_str("id,page,type,color,note,text,tags,rects,rotation\n");
    for annotation in annotations {
        let rects = annotation
            .rects
            .iter()
            .map(|r| format!("{},{},{},{}", r.x, r.y, r.w, r.h))
            .collect::<Vec<_>>()
            .join(";");
        let fields = [
            annotation.id.clone(),
            annotation.page_number.to_string(),
            annotation.annotation_type.clone(),
            annotation.color.clone(),
            annotation.content.clone(),
            annotation.selected_text.clone(),
            annotation.tags.join(";"),
            rects,
            annotation.rotation.to_string(),
        ];
        out.push_str(
            &fields
                .iter()
                .map(|f| csv_field(f))
                .collect::<Vec<_>>()
                .join(","),
        );
        out.push('\n');
    }
    out
}

/// Quotes a CSV field when it needs it.
fn csv_field(value: &str) -> String {
    let needs_quotes = value
        .chars()
        .any(|c| c == ',' || c == '"' || c == '\n' || c == '\r');
    if needs_quotes {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

/// The shape one annotation takes in the JSON export.
#[derive(Serialize)]
struct AnnotationJson {
    id: String,
    page: i64,
    #[serde(rename = "type")]
    kind: String,
    color: String,
    note: String,
    text: String,
    tags: Vec<String>,
    rects: Vec<AnnotationRect>,
    rotation: i64,
}

/// The annotations as a JSON array.
fn render_json(annotations: &[Annotation]) -> AppResult<String> {
    let rows: Vec<AnnotationJson> = annotations
        .iter()
        .map(|a| AnnotationJson {
            id: a.id.clone(),
            page: a.page_number,
            kind: a.annotation_type.clone(),
            color: a.color.clone(),
            note: a.content.clone(),
            text: a.selected_text.clone(),
            tags: a.tags.clone(),
            rects: a.rects.clone(),
            rotation: a.rotation,
        })
        .collect();
    serde_json::to_string_pretty(&rows).map_err(AppError::from)
}

/// The annotations as an XFDF file, which Acrobat and Reader open.
fn render_xfdf(annotations: &[Annotation], sizes: &BTreeMap<u32, (f64, f64)>) -> AppResult<String> {
    let mut out = String::new();
    out.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    out.push_str("<xfdf xmlns=\"http://ns.adobe.com/xfdf/\" xml:space=\"preserve\">\n");
    out.push_str("  <annotations>\n");

    for annotation in annotations {
        let page = annotation.page_number.max(0) as u32;
        let Some((width, height)) = sizes.get(&page) else {
            return Err(AppError::Export(format!(
                "the size of page {page} is unknown, so the highlights cannot be placed"
            )));
        };

        let rects = annotation
            .rects
            .iter()
            .map(|rect| {
                let (x1, y1, x2, y2) =
                    rect_to_user_space(rect, annotation.rotation, *width, *height);
                format!("{x1:.2},{y1:.2},{x2:.2},{y2:.2}")
            })
            .collect::<Vec<_>>()
            .join(";");

        out.push_str(&format!(
            "    <annotation page=\"{}\" type=\"{}\" color=\"{}\" rect=\"{}\" contents=\"{}\" note=\"{}\"/>\n",
            page,
            xml_attr(&xfdf_type(&annotation.annotation_type)),
            xml_attr(&annotation.color),
            xml_attr(&rects),
            xml_attr(&annotation.selected_text),
            xml_attr(&annotation.content),
        ));
    }

    out.push_str("  </annotations>\n");
    out.push_str("</xfdf>\n");
    Ok(out)
}

/// The XFDF subtype for one of the reader's annotation kinds.
pub(crate) fn xfdf_type(kind: &str) -> String {
    match kind {
        "highlight" => "Highlight".to_string(),
        "underline" => "Underline".to_string(),
        "strikeout" => "StrikeOut".to_string(),
        "squiggly" => "Squiggly".to_string(),
        "caret" => "Caret".to_string(),
        "ink" | "highlighter" => "Ink".to_string(),
        "rectangle" => "Square".to_string(),
        "ellipse" => "Circle".to_string(),
        "line" | "arrow" => "Line".to_string(),
        "text_box" | "datetime" => "FreeText".to_string(),
        "stamp" | "signature" => "Stamp".to_string(),
        "link" => "Link".to_string(),
        _ => "Text".to_string(),
    }
}

/// Escapes a string for use in an XML attribute.
fn xml_attr(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c if (c as u32) < 0x20 && c != '\t' && c != '\n' && c != '\r' => {
                out.push_str(&format!("&#{};", c as u32))
            }
            c => out.push(c),
        }
    }
    out
}

/// Converts a stored rectangle into the page's own PDF user space.
///
/// A stored rectangle is a fraction of the page box measured from the top,
/// in the frame the page was *displayed* in when the highlight was made.
/// XFDF wants points in the page's own space, whose origin is at the bottom
/// left, so the display rotation is undone first and the vertical axis is
/// flipped afterwards.
pub(crate) fn rect_to_user_space(
    rect: &AnnotationRect,
    captured_rotation: i64,
    width: f64,
    height: f64,
) -> (f64, f64, f64, f64) {
    let (x, y, w, h) = unrotate(rect, captured_rotation.rem_euclid(360) as u32);
    let x1 = x * width;
    let x2 = (x + w) * width;
    let y1 = height - (y + h) * height;
    let y2 = height - y * height;
    (x1, y1, x2, y2)
}

/// Undoes a clockwise rotation of the unit square.
///
/// This is the inverse of the renderer's `rotateQuads`: a quad captured in
/// a frame that was turned `n` degrees clockwise comes back by turning it
/// `360 - n` degrees.
fn unrotate(rect: &AnnotationRect, clockwise_degrees: u32) -> (f64, f64, f64, f64) {
    match clockwise_degrees % 360 {
        90 => (rect.y, 1.0 - rect.x - rect.w, rect.h, rect.w),
        180 => (1.0 - rect.x - rect.w, 1.0 - rect.y - rect.h, rect.w, rect.h),
        270 => (1.0 - rect.y - rect.h, rect.x, rect.h, rect.w),
        _ => (rect.x, rect.y, rect.w, rect.h),
    }
}

// ── Images to PDF ──────────────────────────────────────────────────────

/// Combines images into one PDF, one page per image (feature 963).
///
/// Each image becomes a page at its own size, one pixel to one point, so
/// nothing is resampled. JPEG and PNG are embedded as they are: a JPEG
/// becomes a `DCTDecode` image and a PNG becomes a `FlateDecode` image with
/// the PNG predictor, both of which a PDF reader understands without
/// re-encoding the picture.
///
/// # Errors
/// [`AppError::InvalidArgument`] when there are no images;
/// [`AppError::Export`] when an image is in a format this build cannot
/// embed, naming the format and the reason.
pub fn images_to_pdf(_db: &Database, images: &[PathBuf], output: &Path) -> AppResult<usize> {
    if images.is_empty() {
        return Err(AppError::InvalidArgument(
            "there are no images to turn into a PDF".into(),
        ));
    }

    let mut document = lopdf::Document::with_version("1.5");
    let pages_id = document.new_object_id();
    let mut kids: Vec<lopdf::Object> = Vec::new();

    for path in images {
        let bytes = std::fs::read(path).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                AppError::NotFound(path.display().to_string())
            } else {
                AppError::Io(e)
            }
        })?;

        let image = match ImagePayload::read(&bytes) {
            Ok(image) => image,
            Err(reason) => {
                return Err(AppError::Export(format!(
                    "{} could not be embedded: {reason}",
                    path.display()
                )))
            }
        };

        let (width, height) = (image.width as f64, image.height as f64);

        let mut xobject = lopdf::Dictionary::new();
        xobject.set("Type", "XObject");
        xobject.set("Subtype", "Image");
        xobject.set("Width", image.width as i64);
        xobject.set("Height", image.height as i64);
        xobject.set("ColorSpace", image.color_space());
        xobject.set("BitsPerComponent", 8);
        xobject.set("Filter", image.filter());
        if let Some(params) = image.decode_params() {
            xobject.set("DecodeParms", params);
        }
        // The picture is already compressed; compressing it again would
        // corrupt it.
        let stream = lopdf::Stream::new(xobject, image.content).with_compression(false);
        let image_id = document.add_object(stream);

        let mut resources = lopdf::Dictionary::new();
        let mut xobjects = lopdf::Dictionary::new();
        xobjects.set("Im0", image_id);
        resources.set("XObject", xobjects);

        let content = format!("q\n{width} 0 0 {height} 0 0 cm\n/Im0 Do\nQ\n");
        let content_id = document.add_object(lopdf::Stream::new(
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
                lopdf::Object::Integer(width.round() as i64),
                lopdf::Object::Integer(height.round() as i64),
            ],
        );
        page.set("Resources", resources);
        page.set("Contents", content_id);
        let page_id = document.add_object(page);

        kids.push(lopdf::Object::Reference(page_id));
    }

    let mut pages = lopdf::Dictionary::new();
    pages.set("Type", "Pages");
    pages.set("Kids", lopdf::Object::Array(kids));
    pages.set("Count", images.len() as i64);
    document
        .objects
        .insert(pages_id, lopdf::Object::Dictionary(pages));
    document.max_id = document.max_id.max(pages_id.0);

    let mut catalog = lopdf::Dictionary::new();
    catalog.set("Type", "Catalog");
    catalog.set("Pages", pages_id);
    let catalog_id = document.add_object(catalog);
    document.trailer.set("Root", catalog_id);

    write_document(&mut document, output)?;
    Ok(images.len())
}

/// An image that can be embedded in a PDF without re-encoding it.
struct ImagePayload {
    width: u32,
    height: u32,
    /// How many colour components the image has.
    components: u8,
    /// The filter the PDF reader should use.
    filter: &'static str,
    /// The bytes to embed.
    content: Vec<u8>,
    /// Extra parameters for the filter, when it needs them.
    decode_params: Option<lopdf::Dictionary>,
}

impl ImagePayload {
    /// Reads an image, or explains why it cannot be embedded.
    fn read(bytes: &[u8]) -> Result<ImagePayload, String> {
        if bytes.starts_with(&[0xFF, 0xD8]) {
            return ImagePayload::read_jpeg(bytes);
        }
        if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
            return ImagePayload::read_png(bytes);
        }
        Err("it is neither a JPEG nor a PNG".to_string())
    }

    /// Reads a JPEG's header: its size and how many components it has.
    fn read_jpeg(bytes: &[u8]) -> Result<ImagePayload, String> {
        let mut index = 2usize;
        while index + 3 < bytes.len() {
            if bytes[index] != 0xFF {
                index += 1;
                continue;
            }
            let marker = bytes[index + 1];
            index += 2;
            // Standalone markers carry no payload.
            if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
                continue;
            }
            if marker == 0xD9 {
                break;
            }
            if index + 1 >= bytes.len() {
                break;
            }
            let length = u16::from_be_bytes([bytes[index], bytes[index + 1]]) as usize;
            if length < 2 || index + length > bytes.len() {
                break;
            }
            let payload = &bytes[index + 2..index + length];

            match marker {
                // Start of frame: the picture's size and component count.
                0xC0 | 0xC1 => {
                    if payload.len() < 6 {
                        return Err("its JPEG frame header is truncated".to_string());
                    }
                    let height = u16::from_be_bytes([payload[1], payload[2]]) as u32;
                    let width = u16::from_be_bytes([payload[3], payload[4]]) as u32;
                    let components = payload[5];
                    if components != 1 && components != 3 {
                        return Err(format!(
                            "it is a {components}-component JPEG, and only greyscale and RGB \
                             JPEGs can be embedded"
                        ));
                    }
                    return Ok(ImagePayload {
                        width,
                        height,
                        components,
                        filter: "DCTDecode",
                        content: bytes.to_vec(),
                        decode_params: None,
                    });
                }
                // Progressive and arithmetic JPEGs are not DCTDecode images.
                0xC2 => {
                    return Err(
                        "it is a progressive JPEG, and PDF's DCTDecode filter only reads \
                         baseline ones"
                            .to_string(),
                    )
                }
                0xC9..=0xCB => {
                    return Err("it uses arithmetic coding, which PDF cannot read".to_string())
                }
                _ => {}
            }
            index += length;
        }
        Err("its JPEG header does not say how big the picture is".to_string())
    }

    /// Reads a PNG's header and its compressed picture data.
    fn read_png(bytes: &[u8]) -> Result<ImagePayload, String> {
        let mut index = 8usize;
        let mut width = 0u32;
        let mut height = 0u32;
        let mut bit_depth = 0u8;
        let mut color_type = 0u8;
        let mut interlace = 0u8;
        let mut data: Vec<u8> = Vec::new();

        while index + 8 <= bytes.len() {
            let length = u32::from_be_bytes([
                bytes[index],
                bytes[index + 1],
                bytes[index + 2],
                bytes[index + 3],
            ]) as usize;
            let kind = &bytes[index + 4..index + 8];
            let start = index + 8;
            if start + length + 4 > bytes.len() {
                break;
            }
            let chunk = &bytes[start..start + length];

            match kind {
                b"IHDR" => {
                    if chunk.len() < 13 {
                        return Err("its PNG header is truncated".to_string());
                    }
                    width = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
                    height = u32::from_be_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]);
                    bit_depth = chunk[8];
                    color_type = chunk[9];
                    interlace = chunk[12];
                }
                b"IDAT" => data.extend_from_slice(chunk),
                b"IEND" => break,
                _ => {}
            }
            index = start + length + 4;
        }

        if width == 0 || height == 0 {
            return Err("its PNG header does not say how big the picture is".to_string());
        }
        if bit_depth != 8 {
            return Err(format!(
                "it is a {bit_depth}-bit PNG, and only 8-bit pictures can be embedded"
            ));
        }
        if interlace != 0 {
            return Err("it is an interlaced PNG, which PDF cannot read".to_string());
        }
        let components = match color_type {
            0 => 1,
            2 => 3,
            4 => return Err("it has an alpha channel, which PDF cannot read".to_string()),
            3 => return Err("it uses a palette, which PDF cannot read".to_string()),
            6 => return Err("it has an alpha channel, which PDF cannot read".to_string()),
            other => return Err(format!("its PNG colour type {other} is not one PDF reads")),
        };
        if data.is_empty() {
            return Err("it carries no picture data".to_string());
        }

        // PDF's PNG predictor is the same filtering PNG uses, so the picture
        // data is embedded as it stands.
        let mut params = lopdf::Dictionary::new();
        params.set("Predictor", 15);
        params.set("Colors", components as i64);
        params.set("BitsPerComponent", 8);
        params.set("Columns", width as i64);

        Ok(ImagePayload {
            width,
            height,
            components,
            filter: "FlateDecode",
            content: data,
            decode_params: Some(params),
        })
    }

    /// The PDF colour space for this image.
    fn color_space(&self) -> &'static str {
        if self.components == 1 {
            "DeviceGray"
        } else {
            "DeviceRGB"
        }
    }

    /// The PDF filter for this image.
    fn filter(&self) -> &'static str {
        self.filter
    }

    /// The filter's parameters, when it needs them.
    fn decode_params(&self) -> Option<lopdf::Dictionary> {
        self.decode_params.clone()
    }
}

// ── Rasterising ────────────────────────────────────────────────────────

/// Rasterises a page of a PDF to a PNG image.
///
/// Not available in this build, and it says so rather than writing a
/// placeholder picture. Rasterising needs a renderer this repo does not
/// have: PDF.js owns rendering in the webview, and the Rust core has no
/// equivalent, so a PNG produced here would have to be a lie.
pub fn render_page_png(_source: &Path, _page: u32, _output: &Path) -> AppResult<()> {
    Err(AppError::Export(
        "rasterising a PDF page to PNG is not available in this build: the Rust core has no \
         PDF renderer, and the webview's PDF.js cannot be driven from the service layer"
            .to_string(),
    ))
}

// ── File helpers ───────────────────────────────────────────────────────

/// Opens a PDF, naming the file that could not be read.
fn load_document(path: &Path) -> AppResult<lopdf::Document> {
    lopdf::Document::load(path)
        .map_err(|e| AppError::Pdf(format!("could not open {}: {e}", path.display())))
}

/// The root of a document's page tree.
///
/// A document may nest its pages under intermediate tree nodes, and those
/// nodes carry the attributes the pages inherit. The root is the topmost
/// one, so that merging can hang the whole tree under a new parent without
/// losing anything the pages inherit.
fn root_pages_id(document: &lopdf::Document) -> AppResult<lopdf::ObjectId> {
    let catalog = document
        .catalog()
        .map_err(|e| AppError::Pdf(format!("the document catalog is unreadable: {e}")))?;
    let mut id = catalog
        .get(b"Pages")
        .map_err(|_| AppError::Pdf("the document catalog has no /Pages".to_string()))?
        .as_reference()
        .map_err(|_| AppError::Pdf("the document catalog has no /Pages reference".to_string()))?;

    for _ in 0..32 {
        let Ok(dict) = document.get_dictionary(id) else {
            break;
        };
        let Ok(parent) = dict.get(b"Parent").and_then(|o| o.as_reference()) else {
            break;
        };
        let is_tree = document
            .get_dictionary(parent)
            .map(|d| d.type_is(b"Pages"))
            .unwrap_or(false);
        if !is_tree {
            break;
        }
        id = parent;
    }
    Ok(id)
}

/// Writes a PDF through a temporary file, renamed into place.
///
/// The rename is the last step, so a crash part-way through leaves the
/// previous file at the output path rather than a truncated PDF. Writing
/// the same output twice produces the same file.
fn write_document(document: &mut lopdf::Document, output: &Path) -> AppResult<()> {
    let temp = temp_sibling(output);
    match document.save(&temp) {
        Ok(file) => drop(file),
        Err(e) => {
            let _ = std::fs::remove_file(&temp);
            return Err(AppError::Export(format!(
                "could not write {}: {e}",
                output.display()
            )));
        }
    }
    if let Err(e) = std::fs::rename(&temp, output) {
        let _ = std::fs::remove_file(&temp);
        return Err(AppError::Io(e));
    }
    Ok(())
}

/// Writes text to a file through a temporary file, renamed into place.
fn write_text(content: &str, output: &Path) -> AppResult<()> {
    let temp = temp_sibling(output);
    if let Err(e) = std::fs::write(&temp, content) {
        let _ = std::fs::remove_file(&temp);
        return Err(AppError::Io(e));
    }
    if let Err(e) = std::fs::rename(&temp, output) {
        let _ = std::fs::remove_file(&temp);
        return Err(AppError::Io(e));
    }
    Ok(())
}

/// A temporary file next to the output it will replace.
///
/// The name has to be unique so two exports writing side by side do not
/// fight over the same temporary file, and it has to be in the same
/// directory so the rename is a move rather than a copy.
fn temp_sibling(output: &Path) -> PathBuf {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let sequence = COUNTER.fetch_add(1, Ordering::Relaxed);
    let name = output
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "output".to_string());
    let parent = output
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    parent.join(format!(
        ".{name}.papyrus-tmp-{}-{sequence}",
        std::process::id()
    ))
}

/// Turns an arbitrary name into a file stem that is safe to write.
///
/// The name may come from a PDF's outline or from the caller, so it is
/// untrusted. Anything that is not a letter, a digit, a dash or an
/// underscore becomes a space, runs of them collapse, and the result is
/// trimmed to a length every filesystem accepts.
fn safe_file_stem(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    let mut pending_space = false;
    for ch in name.chars() {
        let mapped = match ch {
            'a'..='z' | 'A'..='Z' | '0'..='9' | '-' | '_' => Some(ch),
            ' ' | '\t' | '\u{a0}' => None,
            _ => None,
        };
        match mapped {
            Some(ch) => {
                if pending_space && !out.is_empty() {
                    out.push(' ');
                }
                pending_space = false;
                out.push(ch);
            }
            None => {
                if !out.is_empty() {
                    pending_space = true;
                }
            }
        }
    }

    let trimmed: String = out.chars().take(80).collect();
    let mut stem = trimmed.trim().to_string();
    if stem.is_empty() {
        return "part".to_string();
    }
    // Windows refuses to create a file called CON, PRN or NUL, whatever
    // the extension is.
    let reserved = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if reserved.iter().any(|r| r.eq_ignore_ascii_case(&stem)) {
        stem = format!("_{stem}");
    }
    stem
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_valid_range_is_parsed() {
        let range = PageRange::parse("10-20").unwrap();
        assert_eq!(range.first, 10);
        assert_eq!(range.last, 20);
        assert_eq!(range.count(), 11);
        assert!(range.contains(10));
        assert!(range.contains(20));
        assert!(!range.contains(21));
    }

    #[test]
    fn a_reversed_range_is_refused() {
        // "20-10" is a mistake, not an empty range.
        let err = PageRange::parse("20-10").unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn a_range_below_page_one_is_refused() {
        assert!(PageRange::parse("0-5").is_err());
    }

    #[test]
    fn a_range_without_a_separator_is_refused() {
        assert!(PageRange::parse("5").is_err());
    }

    #[test]
    fn a_range_without_a_first_page_is_refused() {
        assert!(PageRange::parse("-5").is_err());
    }

    #[test]
    fn a_range_of_letters_is_refused() {
        assert!(PageRange::parse("a-b").is_err());
    }

    #[test]
    fn a_range_with_two_separators_is_refused() {
        assert!(PageRange::parse("1-2-3").is_err());
    }

    #[test]
    fn a_hand_built_range_is_rechecked_before_use() {
        let broken = PageRange {
            first: 20,
            last: 10,
        };
        assert!(
            broken.validate().is_err(),
            "a range built by hand must still be checked"
        );
    }

    #[test]
    fn only_the_three_annotation_formats_are_accepted() {
        // The wire form is lower case, so the spellings the frontend sends
        // work and the ones that are merely plausible do not.
        assert_eq!(
            AnnotationFormat::parse("csv").unwrap(),
            AnnotationFormat::Csv
        );
        assert_eq!(
            AnnotationFormat::parse("json").unwrap(),
            AnnotationFormat::Json
        );
        assert_eq!(
            AnnotationFormat::parse("xfdf").unwrap(),
            AnnotationFormat::Xfdf
        );
        for bad in ["CSV", "Csv", "yaml", "", "x-fdf", "cs v"] {
            assert!(
                matches!(
                    AnnotationFormat::parse(bad),
                    Err(AppError::InvalidArgument(_))
                ),
                "{bad:?} must be refused"
            );
        }
    }

    #[test]
    fn only_the_two_text_formats_are_accepted() {
        assert_eq!(TextFormat::parse("plain").unwrap(), TextFormat::Plain);
        assert_eq!(TextFormat::parse("markdown").unwrap(), TextFormat::Markdown);
        for bad in ["Plain", "md", "txt", ""] {
            assert!(
                matches!(TextFormat::parse(bad), Err(AppError::InvalidArgument(_))),
                "{bad:?} must be refused"
            );
        }
    }

    #[test]
    fn a_file_name_cannot_escape_the_output_directory() {
        assert_eq!(safe_file_stem("../../etc/passwd"), "etc passwd");
        assert_eq!(safe_file_stem("Chapter 1"), "Chapter 1");
        assert_eq!(safe_file_stem("   "), "part");
        assert_eq!(safe_file_stem(""), "part");
        assert_eq!(safe_file_stem("CON"), "_CON");
    }

    #[test]
    fn an_embedded_file_name_is_refused_when_it_would_escape() {
        assert!(is_safe_embedded_name("notes.txt"));
        assert!(!is_safe_embedded_name("../notes.txt"));
        assert!(!is_safe_embedded_name("dir/notes.txt"));
        assert!(!is_safe_embedded_name("dir\\notes.txt"));
        assert!(!is_safe_embedded_name(".."));
        assert!(!is_safe_embedded_name(""));
    }

    #[test]
    fn a_rotation_is_undone_by_its_inverse() {
        let rect = AnnotationRect {
            x: 0.1,
            y: 0.2,
            w: 0.3,
            h: 0.05,
        };
        // Turning the page and then turning it back must land where it
        // started.
        let turned = rotate_quad(rect, 90);
        let back = unrotate(&turned, 90);
        assert!((back.0 - rect.x).abs() < 1e-9);
        assert!((back.1 - rect.y).abs() < 1e-9);
        assert!((back.2 - rect.w).abs() < 1e-9);
        assert!((back.3 - rect.h).abs() < 1e-9);
    }

    /// The renderer's rotation, copied so the inverse can be checked
    /// against it.
    fn rotate_quad(rect: AnnotationRect, degrees: u32) -> AnnotationRect {
        match degrees % 360 {
            90 => AnnotationRect {
                x: 1.0 - rect.y - rect.h,
                y: rect.x,
                w: rect.h,
                h: rect.w,
            },
            180 => AnnotationRect {
                x: 1.0 - rect.x - rect.w,
                y: 1.0 - rect.y - rect.h,
                w: rect.w,
                h: rect.h,
            },
            270 => AnnotationRect {
                x: rect.y,
                y: 1.0 - rect.x - rect.w,
                w: rect.h,
                h: rect.w,
            },
            _ => rect,
        }
    }
}

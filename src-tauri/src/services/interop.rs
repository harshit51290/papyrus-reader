//! Interoperability: the formats other tools read, and the headless command
//! line (features 952, 954, 955, 960, 961, 968, 974, 975).
//!
//! What a reader gets from this module:
//!
//! - **Obsidian** (952): a folder of Markdown notes, one per document, with
//!   `[[wikilinks]]` between them and the page number in every link.
//! - **Evernote** (954): an `.enex` file — Evernote's own XML — that Evernote
//!   and anything else that reads ENEX opens.
//! - **A sheet of marks** (955): the highlights on paper, without the pages.
//! - **Text into a PDF** (960, 961): a plain-text, Markdown or HTML file laid
//!   out on pages and written out as a PDF.
//! - **BibTeX** (968): the citations a document carries, in the format every
//!   bibliography tool reads.
//! - **A command line** (974): the same conversions, without a window.
//! - **A plugin API** (975): the surface a plugin may call, as data, so the
//!   documentation and the surface cannot drift apart.
//!
//! # The decisions that shape it
//!
//! 1. **A format is a closed set.** [`InteropFormat`] has exactly the seven
//!    members it is documented to have, and the boundary refuses anything
//!    else. A format that cannot be produced is not a member: "the converter
//!    is not installed" is a *result*, not a format.
//! 2. **A file name is derived, never trusted.** [`safe_file_name`] turns a
//!    document's title into a name. A title of `../../etc/passwd` becomes
//!    `etc passwd`, and the file lands inside the directory it was aimed at.
//! 3. **A conversion is a page plan, not a stream of bytes.** [`LaidOutPage`]
//!    holds the lines of one page; the text is laid out first and written
//!    second, so the line breaking is the part that can be tested.
//! 4. **A malformed entry is skipped with a reason, not a crash.** One bad
//!    BibTeX entry costs the reader that entry and nothing else.
//! 5. **The plugin API is data.** [`plugin_api`] returns the commands a
//!    plugin may call, so the documentation cannot describe a surface the
//!    code does not have.
//!
//! The XML and the Markdown are written by hand, the way
//! [`crate::services::export`] writes its XFDF: no XML crate and no Markdown
//! crate, because the shapes here are small and fixed.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

use crate::database::models::{Annotation, AnnotationFilter, AnnotationSort, ListDocumentsParams};
use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::export::{MergeInput, PageRange};
use crate::services::{annotations, export, library};

// ── The formats ────────────────────────────────────────────────────────

/// The formats a document can be handed over in.
///
/// A closed set, and a closed set on purpose. The format reaches a file
/// writer and a file extension, so an unrecognised value is not a formatting
/// nuisance: it is a string that would have to be trusted.
///
/// The wire form is the lower-case, hyphenated token — `obsidian`, `enex`,
/// `bibtex`, `annotations-sheet`, `text-to-pdf`, `markdown-to-pdf`,
/// `html-to-pdf` — matching every other closed set in the app.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum InteropFormat {
    /// A folder of Markdown notes with wikilinks between them.
    Obsidian,
    /// An Evernote `.enex` file.
    Enex,
    /// A BibTeX `.bib` file.
    Bibtex,
    /// A plain-text sheet of the document's marks.
    AnnotationsSheet,
    /// A plain-text file turned into a PDF.
    TextToPdf,
    /// A Markdown file turned into a PDF.
    MarkdownToPdf,
    /// An HTML file's text turned into a PDF.
    HtmlToPdf,
}

impl InteropFormat {
    /// The exact token this format is requested by.
    pub fn token(self) -> &'static str {
        match self {
            InteropFormat::Obsidian => "obsidian",
            InteropFormat::Enex => "enex",
            InteropFormat::Bibtex => "bibtex",
            InteropFormat::AnnotationsSheet => "annotations-sheet",
            InteropFormat::TextToPdf => "text-to-pdf",
            InteropFormat::MarkdownToPdf => "markdown-to-pdf",
            InteropFormat::HtmlToPdf => "html-to-pdf",
        }
    }

    /// Parses the token this format is requested by.
    ///
    /// The match is exact. `"Obsidian"` is not a spelling of `"obsidian"`:
    /// a parser that folded case would be a parser whose behaviour depends
    /// on the casing a caller happened to use, and the whole point of the enum
    /// is that the set of accepted values does not depend on the string.
    ///
    /// # Errors
    /// [`AppError::InvalidArgument`] for any other token.
    pub fn parse(text: &str) -> AppResult<Self> {
        match text.trim() {
            "obsidian" => Ok(InteropFormat::Obsidian),
            "enex" => Ok(InteropFormat::Enex),
            "bibtex" => Ok(InteropFormat::Bibtex),
            "annotations-sheet" => Ok(InteropFormat::AnnotationsSheet),
            "text-to-pdf" => Ok(InteropFormat::TextToPdf),
            "markdown-to-pdf" => Ok(InteropFormat::MarkdownToPdf),
            "html-to-pdf" => Ok(InteropFormat::HtmlToPdf),
            other => Err(AppError::InvalidArgument(format!(
                "unknown export format {other:?}; expected obsidian, enex, bibtex, \
                 annotations-sheet, text-to-pdf, markdown-to-pdf or html-to-pdf"
            ))),
        }
    }

    /// Whether this format exports a document's *marks* to a file.
    ///
    /// The three `*-to-pdf` formats do the opposite: they take a text file
    /// and make a PDF out of it, so there is no document to export.
    pub fn is_document_export(self) -> bool {
        matches!(
            self,
            InteropFormat::Obsidian
                | InteropFormat::Enex
                | InteropFormat::Bibtex
                | InteropFormat::AnnotationsSheet
        )
    }

    /// Whether this format writes a PDF.
    pub fn writes_pdf(self) -> bool {
        matches!(
            self,
            InteropFormat::TextToPdf | InteropFormat::MarkdownToPdf | InteropFormat::HtmlToPdf
        )
    }
}

// ── The plan ───────────────────────────────────────────────────────────

/// The options an export is made with.
///
/// The same three knobs for every format, so the reader learns them once:
/// whether the document's own title and metadata travel with the marks,
/// whether the marks' tags travel with them, and which pages are in scope.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    /// Whether the document's title, author and page count are written out.
    #[serde(default = "default_true")]
    pub include_titles: bool,
    /// Whether each mark's tags are written out.
    #[serde(default = "default_true")]
    pub include_tags: bool,
    /// The pages in scope. `None` is every page.
    #[serde(default)]
    pub page_range: Option<PageRange>,
}

/// The serde default for a flag that is on unless it is turned off.
fn default_true() -> bool {
    true
}

impl Default for ExportOptions {
    fn default() -> Self {
        ExportOptions {
            include_titles: true,
            include_tags: true,
            page_range: None,
        }
    }
}

/// A plan for an export: what format, where it goes, and with what options.
///
/// A plan rather than a file, because the reader sees the plan before
/// anything is written. The service turns the plan into a file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPlan {
    /// The format to write.
    pub format: InteropFormat,
    /// Where it goes: a folder for the Obsidian notes, a file for the rest.
    pub target: String,
    /// The options it is made with.
    #[serde(default)]
    pub options: ExportOptions,
}

/// One thing the export left out, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportIssue {
    /// What was left out.
    pub subject: String,
    /// Why it was left out.
    pub reason: String,
}

/// What an export did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportReport {
    /// The files that were written.
    pub files: Vec<PathBuf>,
    /// How many documents went into the export.
    pub documents: usize,
    /// How many marks went into the export.
    pub marks: usize,
    /// The things the export left out, each with the reason.
    pub skipped: Vec<ExportIssue>,
}

/// What an import did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    /// The file that was written.
    pub path: PathBuf,
    /// How many pages it has.
    pub pages: usize,
    /// How many lines of text were laid out on them.
    pub lines: usize,
    /// What the import could not carry over, in words the reader can read.
    pub warnings: Vec<String>,
}

// ── The Obsidian export (feature 952) ──────────────────────────────────

/// Writes a folder of Obsidian notes, one per document (feature 952).
///
/// Every note carries the document's marks as bullets with the page number in
/// the link, and a *Related* section linking to the other documents in the
/// same export. The file name is derived from the document's title, so a
/// document called `../../etc/passwd` is written as `etc passwd.md` inside
/// the folder it was aimed at.
///
/// # Errors
/// [`AppError::NotFound`] when a document is not in the library;
/// [`AppError::Io`] when the folder or a note cannot be written.
pub fn export_obsidian(
    db: &Database,
    document_ids: &[String],
    target_dir: &Path,
    options: ExportOptions,
) -> AppResult<ExportReport> {
    if document_ids.is_empty() {
        return Err(AppError::InvalidArgument(
            "there is no document to export".into(),
        ));
    }

    // Every document is read before the first note is written, so a document
    // that is not in the library stops the export rather than leaving half a
    // folder behind.
    let documents = read_documents(db, document_ids)?;
    std::fs::create_dir_all(target_dir)?;

    let mut files: Vec<PathBuf> = Vec::new();
    let mut taken: Vec<String> = Vec::new();
    let mut marks_total = 0usize;

    for document in &documents {
        let marks = marks_for(db, &document.id, options.page_range)?;
        marks_total += marks.len();

        let body = obsidian_note(document, &documents, &marks, options);
        let mut file_name = format!("{}.md", safe_file_name(&document.title));
        // Two documents can share a title. The second one gets a suffix
        // rather than overwriting the first.
        let mut attempt = 2;
        while taken.contains(&file_name) {
            file_name = format!("{}-{attempt}.md", safe_file_name(&document.title));
            attempt += 1;
        }
        taken.push(file_name.clone());

        let path = target_dir.join(&file_name);
        // The name is derived, so this cannot happen; the check is here
        // because "cannot happen" is not a property a reader can check.
        if !path.starts_with(target_dir) {
            return Err(AppError::InvalidArgument(format!(
                "the note name {file_name:?} would leave the folder it was meant for"
            )));
        }
        write_text_atomic(&body, &path)?;
        files.push(path);
    }

    Ok(ExportReport {
        files,
        documents: documents.len(),
        marks: marks_total,
        skipped: Vec::new(),
    })
}

/// Reads every document, refusing the export if one of them is missing.
fn read_documents(
    db: &Database,
    document_ids: &[String],
) -> AppResult<Vec<crate::database::models::Document>> {
    let mut documents = Vec::with_capacity(document_ids.len());
    for id in document_ids {
        documents.push(library::get(db, id)?);
    }
    Ok(documents)
}

/// The marks of a document, in page order, optionally narrowed to a range.
fn marks_for(
    db: &Database,
    document_id: &str,
    range: Option<PageRange>,
) -> AppResult<Vec<Annotation>> {
    let mut marks = annotations::list(
        db,
        document_id,
        &AnnotationFilter::default(),
        AnnotationSort::Page,
    )?;
    if let Some(range) = range {
        let range = range.validate()?;
        marks.retain(|mark| range.contains(mark.page_number.max(0) as u32));
    }
    Ok(marks)
}

/// The Markdown of one Obsidian note.
fn obsidian_note(
    document: &crate::database::models::Document,
    documents: &[crate::database::models::Document],
    marks: &[Annotation],
    options: ExportOptions,
) -> String {
    let mut out = String::new();

    if options.include_titles {
        out.push_str("---\n");
        out.push_str(&format!("title: {}\n", yaml_string(&document.title)));
        out.push_str(&format!("author: {}\n", yaml_string(&document.author)));
        out.push_str(&format!("source: {}\n", yaml_string(&document.path)));
        out.push_str("tags:\n  - pdf\n  - papyrus\n");
        out.push_str("---\n\n");
        out.push_str(&format!("# {}\n\n", document.title.trim()));
        if !document.author.trim().is_empty() {
            out.push_str(&format!("- **Author:** {}\n", document.author.trim()));
        }
        if document.pages > 0 {
            out.push_str(&format!("- **Pages:** {} pages\n", document.pages));
        }
        out.push('\n');
    }

    out.push_str("## Highlights\n\n");
    if marks.is_empty() {
        out.push_str("_No highlights yet._\n\n");
    }
    for mark in marks {
        let link = format!(
            "[[{}#page={}]]",
            wikilink_title(&document.title),
            mark.page_number
        );
        let passage = flatten(mark.selected_text.trim());
        if passage.is_empty() {
            out.push_str(&format!("- {link}\n"));
        } else {
            out.push_str(&format!("- {link} \"{}\"\n", passage.replace('"', "'")));
        }
        let note = flatten(mark.content.trim());
        if !note.is_empty() {
            out.push_str(&format!("  - Note: {}\n", note.replace('"', "'")));
        }
        if options.include_tags && !mark.tags.is_empty() {
            out.push_str(&format!("  - Tags: {}\n", mark.tags.join(", ")));
        }
    }

    let others: Vec<&crate::database::models::Document> = documents
        .iter()
        .filter(|other| other.id != document.id)
        .collect();
    if !others.is_empty() {
        out.push_str("\n## Related\n\n");
        for other in others {
            out.push_str(&format!("- [[{}]]\n", wikilink_title(&other.title)));
        }
    }

    out
}

/// A title as a YAML scalar.
fn yaml_string(value: &str) -> String {
    let escaped = value.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{escaped}\"")
}

/// A title as the target of a wikilink.
///
/// Obsidian reads `|`, `[` and `]` as its own syntax, so they are removed
/// rather than trusted to be harmless.
fn wikilink_title(title: &str) -> String {
    let cleaned: String = title
        .chars()
        .map(|ch| match ch {
            '|' | '[' | ']' => ' ',
            other => other,
        })
        .collect();
    let flattened = flatten(cleaned.trim());
    if flattened.is_empty() {
        "Untitled".to_string()
    } else {
        flattened
    }
}

/// A passage on one line, so it can sit inside a list item.
fn flatten(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

// ── The Evernote export (feature 954) ──────────────────────────────────

/// Writes an Evernote `.enex` file (feature 954).
///
/// The file is Evernote's own XML: an `en-export` root with one `note` per
/// document, and the marks inside it as ENML. The markup is written by hand
/// because the shape is small and fixed, exactly as `services::export` writes
/// its XFDF.
///
/// Every timestamp in the file is a fact about the document rather than a
/// clock of the exporter's own, so exporting the same documents twice
/// produces the same file.
///
/// # Errors
/// [`AppError::NotFound`] when a document is not in the library;
/// [`AppError::Io`] when the file cannot be written.
pub fn export_enex(
    db: &Database,
    document_ids: &[String],
    output: &Path,
    options: ExportOptions,
) -> AppResult<ExportReport> {
    if document_ids.is_empty() {
        return Err(AppError::InvalidArgument(
            "there is no document to export".into(),
        ));
    }
    let documents = read_documents(db, document_ids)?;

    let mut marks_total = 0usize;
    let mut body = String::new();
    for document in &documents {
        let marks = marks_for(db, &document.id, options.page_range)?;
        marks_total += marks.len();
        body.push_str(&enex_note(document, &marks, options));
    }

    let export_date = documents
        .iter()
        .map(|document| enex_timestamp(&document.updated_at))
        .max()
        .unwrap_or_else(|| "19700101T000000Z".to_string());

    let mut out = String::new();
    out.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    out.push_str(
        "<!DOCTYPE en-export SYSTEM \"http://xml.evernote.com/pub/evernote-export3.dtd\">\n",
    );
    out.push_str(&format!(
        "<en-export export-date=\"{export_date}\" application=\"Papyrus Reader\" version=\"{}\">\n",
        crate::services::system::version()
    ));
    out.push_str(&body);
    out.push_str("</en-export>\n");

    write_text_atomic(&out, output)?;
    Ok(ExportReport {
        files: vec![output.to_path_buf()],
        documents: documents.len(),
        marks: marks_total,
        skipped: Vec::new(),
    })
}

/// One `<note>` element of an ENEX file.
fn enex_note(
    document: &crate::database::models::Document,
    marks: &[Annotation],
    options: ExportOptions,
) -> String {
    let mut enml = String::new();
    enml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"no\"?>\n");
    enml.push_str("<!DOCTYPE en-note SYSTEM \"http://xml.evernote.com/pub/enml2.dtd\">\n");
    enml.push_str("<en-note>\n");
    for mark in marks {
        enml.push_str(&format!("<div><b>Page {}</b></div>\n", mark.page_number));
        let passage = flatten(mark.selected_text.trim());
        if !passage.is_empty() {
            // The colour travels with the text, so the highlight looks like
            // the highlight in the reader.
            enml.push_str(&format!(
                "<div><span style=\"background-color:{};\">{}</span></div>\n",
                xml_attr(&mark.color),
                xml_text(&passage)
            ));
        }
        let note = flatten(mark.content.trim());
        if !note.is_empty() {
            enml.push_str(&format!("<div>Note: {}</div>\n", xml_text(&note)));
        }
        if options.include_tags && !mark.tags.is_empty() {
            enml.push_str(&format!(
                "<div>Tags: {}</div>\n",
                xml_text(&mark.tags.join(", "))
            ));
        }
    }
    enml.push_str("</en-note>");

    let mut out = String::new();
    out.push_str("  <note>\n");
    out.push_str(&format!(
        "    <title>{}</title>\n",
        xml_text(&document.title)
    ));
    out.push_str(&format!("    <content>{}</content>\n", cdata(&enml)));
    out.push_str(&format!(
        "    <created>{}</created>\n",
        enex_timestamp(&document.created_at)
    ));
    out.push_str(&format!(
        "    <updated>{}</updated>\n",
        enex_timestamp(&document.updated_at)
    ));
    out.push_str("    <tag>pdf</tag>\n");
    out.push_str("    <tag>papyrus</tag>\n");
    out.push_str("    <note-attributes>\n");
    if !document.author.trim().is_empty() {
        out.push_str(&format!(
            "      <author>{}</author>\n",
            xml_text(document.author.trim())
        ));
    }
    out.push_str(&format!(
        "      <source-url>{}</source-url>\n",
        xml_text(&file_url(&document.path))
    ));
    out.push_str("    </note-attributes>\n");
    out.push_str("  </note>\n");
    out
}

/// A SQLite timestamp in the ENEX form: `YYYYMMDDTHHMMSSZ`.
///
/// A timestamp that cannot be read is reported as the epoch rather than as a
/// wrong date.
fn enex_timestamp(value: &str) -> String {
    let digits: String = value.chars().filter(char::is_ascii_digit).collect();
    if digits.len() >= 14 {
        format!("{}Z", &digits[..14])
    } else {
        "19700101T000000Z".to_string()
    }
}

/// A path as a `file://` URL.
fn file_url(path: &str) -> String {
    let slashed = path.replace('\\', "/");
    if slashed.starts_with('/') {
        format!("file://{slashed}")
    } else {
        format!("file:///{slashed}")
    }
}

/// Escapes text for an XML element.
fn xml_text(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            c if (c as u32) < 0x20 && c != '\t' && c != '\n' && c != '\r' => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

/// Escapes text for an XML attribute.
fn xml_attr(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c if (c as u32) < 0x20 && c != '\t' && c != '\n' && c != '\r' => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

/// Wraps text in a CDATA section, splitting it where `]]>` would end it.
fn cdata(text: &str) -> String {
    let mut out = String::from("<![CDATA[");
    let mut rest = text;
    while let Some(at) = rest.find("]]>") {
        out.push_str(&rest[..at]);
        out.push_str("]]]]><![CDATA[>");
        rest = &rest[at + 3..];
    }
    out.push_str(rest);
    out.push_str("]]>");
    out
}

// ── The annotations sheet (feature 955) ────────────────────────────────

/// The document's marks as a plain-text sheet (feature 955).
///
/// A sheet *without* the pages: the marks, the passage each one holds, the
/// page it is on and the colour it was made in. It is the highlight list a
/// reader wants on paper rather than in a viewer.
///
/// # Errors
/// [`AppError::NotFound`] when the document is not in the library.
pub fn annotations_sheet(db: &Database, document_id: &str) -> AppResult<String> {
    let document = library::get(db, document_id)?;
    let marks = annotations::list(
        db,
        document_id,
        &AnnotationFilter::default(),
        AnnotationSort::Page,
    )?;

    let mut out = String::new();
    let title = document.title.trim();
    out.push_str(if title.is_empty() { "Untitled" } else { title });
    out.push('\n');
    if !document.author.trim().is_empty() {
        out.push_str(&format!("Author: {}\n", document.author.trim()));
    }
    if document.pages > 0 {
        out.push_str(&format!("Pages: {} pages\n", document.pages));
    }
    out.push('\n');
    out.push_str(&format!(
        "{} {}\n\n",
        marks.len(),
        if marks.len() == 1 { "mark" } else { "marks" }
    ));

    for mark in &marks {
        out.push_str(&format!(
            "Page {} [{}]\n",
            mark.page_number,
            colour_name(&mark.color)
        ));
        let passage = mark.selected_text.trim();
        if !passage.is_empty() {
            for line in passage.lines() {
                out.push_str(&format!("  {}\n", line.trim_end()));
            }
        }
        let note = mark.content.trim();
        if !note.is_empty() {
            out.push_str(&format!("  Note: {}\n", flatten(note)));
        }
        if !mark.tags.is_empty() {
            out.push_str(&format!("  Tags: {}\n", mark.tags.join(", ")));
        }
        out.push('\n');
    }

    Ok(out)
}

/// The eight preset highlight colours, and their names.
///
/// Mirrors `HIGHLIGHT_COLORS` in `src/lib/annotations.ts`. The mirror is
/// deliberate: the same eight names appear in the reader's colour picker and
/// in the sheet this module writes, and a name that appeared in only one of
/// them would be a name the reader could not match up.
const HIGHLIGHT_COLOURS: &[(&str, &str)] = &[
    ("#facc15", "Yellow"),
    ("#4ade80", "Green"),
    ("#60a5fa", "Blue"),
    ("#c084fc", "Purple"),
    ("#f472b6", "Pink"),
    ("#fb923c", "Orange"),
    ("#2dd4bf", "Teal"),
    ("#f87171", "Red"),
];

/// The name of a colour, or the colour itself when it is not one of the
/// presets.
fn colour_name(value: &str) -> &str {
    let lower = value.trim().to_ascii_lowercase();
    for (hex, name) in HIGHLIGHT_COLOURS {
        if *hex == lower {
            return name;
        }
    }
    value
}

// ── Text into a PDF (features 960, 961) ────────────────────────────────

/// One page of laid-out text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaidOutPage {
    /// The lines on the page, in order.
    pub lines: Vec<String>,
}

/// The width of the paper, in points. A4.
const PAGE_WIDTH: i64 = 595;
/// The height of the paper, in points. A4.
const PAGE_HEIGHT: i64 = 842;
/// The margin on every side, in points. An inch.
const MARGIN: i64 = 72;
/// The size of the text, in points.
const FONT_SIZE: i64 = 11;
/// The distance between two lines of text, in points.
const LEADING: i64 = 15;
/// How many lines fit on a page.
const LINES_PER_PAGE: usize = 46;
/// How many characters fit on a line.
///
/// Helvetica's average lower-case advance is about half the point size, so
/// eighty characters of eleven-point text is about 440 points — inside the
/// 451 points the margins leave.
const CHARS_PER_LINE: usize = 80;

/// Lays text out into pages of lines.
///
/// The line breaking is the part that matters and the part that is tested: a
/// page holds a bounded number of lines, a long line is broken at a word
/// boundary, and the text comes out in the order it went in.
///
/// Blank lines are paragraph breaks, and a run of them collapses to one, the
/// way [`crate::services::export::extract_text`] tidies extracted text.
pub fn layout_text(text: &str) -> Vec<LaidOutPage> {
    let mut lines: Vec<String> = Vec::new();
    for raw in text.lines() {
        let line = raw.trim_end();
        if line.is_empty() {
            let previous_is_blank = match lines.last() {
                Some(previous) => previous.is_empty(),
                None => true,
            };
            if !previous_is_blank {
                lines.push(String::new());
            }
            continue;
        }
        wrap_line(line, CHARS_PER_LINE, &mut lines);
    }
    while lines.last().is_some_and(|line| line.is_empty()) {
        lines.pop();
    }

    lines
        .chunks(LINES_PER_PAGE)
        .map(|chunk| LaidOutPage {
            lines: chunk.to_vec(),
        })
        .collect()
}

/// Breaks one long line into pieces that fit the measure.
fn wrap_line(line: &str, measure: usize, out: &mut Vec<String>) {
    let mut rest = line;
    while rest.chars().count() > measure {
        let cut = rest
            .char_indices()
            .nth(measure)
            .map(|(index, _)| index)
            .unwrap_or(rest.len());
        // A word boundary if there is one inside the measure; otherwise the
        // line is broken where it stands, because a word longer than the
        // measure has to be broken somewhere.
        let head = &rest[..cut];
        match head.rfind(' ') {
            Some(space) if space > 0 => {
                out.push(head[..space].to_string());
                rest = &rest[space + 1..];
            }
            _ => {
                out.push(head.to_string());
                rest = &rest[cut..];
            }
        }
    }
    out.push(rest.to_string());
}

/// Writes a plain-text file as a PDF (feature 960).
///
/// # Errors
/// [`AppError::InvalidArgument`] when there is no text to put on a page;
/// [`AppError::Io`] when the file cannot be written.
pub fn import_text_as_pdf(text: &str, output: &Path) -> AppResult<ImportReport> {
    let pages = layout_text(text);
    if pages.is_empty() {
        return Err(AppError::InvalidArgument(
            "there is no text to put on a page".into(),
        ));
    }
    let lines: usize = pages.iter().map(|page| page.lines.len()).sum();
    write_pages_pdf(&pages, output)?;
    Ok(ImportReport {
        path: output.to_path_buf(),
        pages: pages.len(),
        lines,
        warnings: Vec::new(),
    })
}

/// Writes a Markdown file as a PDF (feature 961).
///
/// The Markdown is flattened to its text: the headings, the list items, the
/// quotes and the links all reach the page as the words they carry, because
/// the layout is a page of lines and not a page of styled runs.
///
/// # Errors
/// [`AppError::InvalidArgument`] when there is no text to put on a page;
/// [`AppError::Io`] when the file cannot be written.
pub fn import_markdown_as_pdf(markdown: &str, output: &Path) -> AppResult<ImportReport> {
    let text = markdown_to_text(markdown);
    let mut report = import_text_as_pdf(&text, output)?;
    report.warnings.push(
        "the Markdown was flattened to its text: headings, emphasis and links are not styled on the page"
            .to_string(),
    );
    Ok(report)
}

/// Writes the text of an HTML file as a PDF.
///
/// The markup is removed and the text that was inside it is laid out on the
/// pages. The stylesheet and the script are dropped whole, because neither
/// is text the reader wrote.
///
/// # Errors
/// [`AppError::InvalidArgument`] when there is no text to put on a page;
/// [`AppError::Io`] when the file cannot be written.
pub fn import_html_as_pdf(html: &str, output: &Path) -> AppResult<ImportReport> {
    let text = html_to_text(html);
    let mut report = import_text_as_pdf(&text, output)?;
    report.warnings.push(
        "the HTML was reduced to its text: the markup, the stylesheet and the pictures were not rendered"
            .to_string(),
    );
    Ok(report)
}

/// Flattens Markdown into the plain text a page can hold.
pub fn markdown_to_text(markdown: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut in_fence = false;

    for raw in markdown.lines() {
        let line = raw.trim_end();

        if line.trim_start().starts_with("```") || line.trim_start().starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            // The inside of a code fence is the reader's own text, kept as
            // it was written.
            out.push(line.to_string());
            continue;
        }

        let trimmed = line.trim();

        if trimmed.is_empty() {
            out.push(String::new());
            continue;
        }

        if is_horizontal_rule(trimmed) {
            out.push(String::new());
            continue;
        }

        if let Some(heading) = heading_text(trimmed) {
            out.push(heading);
            out.push(String::new());
            continue;
        }

        if let Some(quote) = trimmed.strip_prefix('>') {
            out.push(clean_inline(quote.trim_start()));
            continue;
        }

        if let Some(item) = list_item_text(trimmed) {
            out.push(format!("- {item}"));
            continue;
        }

        if trimmed.starts_with('|') && trimmed.ends_with('|') {
            out.push(table_row_text(trimmed));
            continue;
        }

        out.push(clean_inline(trimmed));
    }

    while out.last().is_some_and(|line| line.is_empty()) {
        out.pop();
    }
    out.join("\n")
}

/// Whether a line is a horizontal rule.
fn is_horizontal_rule(line: &str) -> bool {
    let compact: String = line.chars().filter(|ch| !ch.is_whitespace()).collect();
    compact.len() >= 3
        && (compact.chars().all(|ch| ch == '-')
            || compact.chars().all(|ch| ch == '*')
            || compact.chars().all(|ch| ch == '_'))
}

/// The text of a heading, if the line is one.
fn heading_text(line: &str) -> Option<String> {
    let hashes = line.chars().take_while(|ch| *ch == '#').count();
    if hashes == 0 || hashes > 6 {
        return None;
    }
    let rest = line[hashes..].trim();
    if rest.is_empty() {
        return None;
    }
    Some(clean_inline(rest))
}

/// The text of a list item, if the line is one.
fn list_item_text(line: &str) -> Option<String> {
    let rest = if let Some(rest) = line.strip_prefix("- ") {
        rest
    } else if let Some(rest) = line.strip_prefix("* ") {
        rest
    } else if let Some(rest) = line.strip_prefix("+ ") {
        rest
    } else {
        let digits = line.chars().take_while(char::is_ascii_digit).count();
        if digits == 0 {
            return None;
        }
        let after = &line[digits..];
        let rest = after.strip_prefix(". ")?;
        rest
    };
    Some(clean_inline(rest.trim()))
}

/// The text of a table row, if the line is one.
fn table_row_text(line: &str) -> String {
    let inner = line.trim_matches('|');
    inner
        .split('|')
        .map(|cell| clean_inline(cell.trim()))
        .collect::<Vec<_>>()
        .join(" | ")
}

/// Removes the inline markup from a line of Markdown.
fn clean_inline(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let bytes: Vec<char> = text.chars().collect();
    let mut index = 0usize;

    while index < bytes.len() {
        let ch = bytes[index];
        match ch {
            '!' if bytes.get(index + 1) == Some(&'[') => {
                // An image: its alt text is the text the reader wrote.
                let (label, next) = read_link(&bytes, index + 1);
                out.push_str(&label);
                index = next;
            }
            '[' if bytes.get(index + 1) == Some(&'[') => {
                // A wiki link: the target is the text.
                let (label, next) = read_wiki(&bytes, index);
                out.push_str(&label);
                index = next;
            }
            '[' => {
                let (label, next) = read_link(&bytes, index);
                out.push_str(&label);
                index = next;
            }
            '`' => {
                let (label, next) = read_delimited(&bytes, index, '`');
                out.push_str(&label);
                index = next;
            }
            '*' | '_' => {
                let marker = ch;
                let (label, next) = read_delimited(&bytes, index, marker);
                out.push_str(&label);
                index = next;
            }
            '~' => {
                let (label, next) = read_delimited(&bytes, index, '~');
                out.push_str(&label);
                index = next;
            }
            other => {
                out.push(other);
                index += 1;
            }
        }
    }
    out
}

/// Reads a `[label](target)` link, returning the label and the index after.
fn read_link(chars: &[char], start: usize) -> (String, usize) {
    let mut index = start + 1;
    let mut label = String::new();
    while index < chars.len() && chars[index] != ']' {
        label.push(chars[index]);
        index += 1;
    }
    if index >= chars.len() {
        // The link was never closed; the text is taken as it stands.
        return (label, index);
    }
    index += 1; // the closing bracket
    if chars.get(index) != Some(&'(') {
        return (label, index);
    }
    index += 1;
    while index < chars.len() && chars[index] != ')' {
        index += 1;
    }
    if index < chars.len() {
        index += 1; // the closing parenthesis
    }
    (label, index)
}

/// Reads a `[[target]]` wiki link.
fn read_wiki(chars: &[char], start: usize) -> (String, usize) {
    let mut index = start + 2;
    let mut label = String::new();
    while index < chars.len() && chars[index] != ']' {
        label.push(chars[index]);
        index += 1;
    }
    if index < chars.len() {
        index += 1;
    }
    if chars.get(index) == Some(&']') {
        index += 1;
    }
    (label, index)
}

/// Reads a `marker…marker` span, returning what is inside it.
fn read_delimited(chars: &[char], start: usize, marker: char) -> (String, usize) {
    let mut index = start + 1;
    let mut label = String::new();
    while index < chars.len() {
        if chars[index] == '\\' && index + 1 < chars.len() {
            label.push(chars[index + 1]);
            index += 2;
            continue;
        }
        if chars[index] == marker {
            index += 1;
            break;
        }
        label.push(chars[index]);
        index += 1;
    }
    (label, index)
}

/// Reduces HTML to the text a page can hold.
pub fn html_to_text(html: &str) -> String {
    let mut text = html.to_string();

    // The blocks that carry no text of their own.
    text = remove_block(&text, "script");
    text = remove_block(&text, "style");

    // A line break, a list item, a block's end and a heading's start.
    text = replace_all(&text, "<br\\s*/?>", "\n");
    text = replace_all(&text, "<li[^>]*>", "\n- ");
    text = replace_all(
        &text,
        "</(p|div|h[1-6]|tr|li|ul|ol|blockquote|section|article|pre|table|figcaption)>",
        "\n",
    );
    text = replace_all(&text, "<h[1-6][^>]*>", "\n");

    // Everything else that is a tag.
    text = replace_all(&text, "<[^>]*>", "");

    let text = decode_entities(&text);
    tidy_lines(&text)
}

/// Removes a block and everything inside it.
fn remove_block(text: &str, name: &str) -> String {
    let pattern = format!("(?is)<{name}[^>]*>.*?</{name}>");
    replace_all(text, &pattern, "")
}

/// Replaces every match of a pattern, case-insensitively.
fn replace_all(text: &str, pattern: &str, with: &str) -> String {
    match regex::Regex::new(&format!("(?i){pattern}")) {
        Ok(regex) => regex.replace_all(text, with).into_owned(),
        // A pattern that does not compile is a programming error, not a
        // reader's problem; the text is returned unchanged rather than lost.
        Err(_) => text.to_string(),
    }
}

/// Tidy the lines of a block of text.
fn tidy_lines(text: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    for line in text.replace("\r\n", "\n").split('\n') {
        let cleaned = line.split_whitespace().collect::<Vec<_>>().join(" ");
        lines.push(cleaned);
    }
    let mut out = lines.join("\n");
    while out.contains("\n\n\n") {
        out = out.replace("\n\n\n", "\n\n");
    }
    out.trim().to_string()
}

/// Decodes the XML entities a document may carry.
fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let Some(end) = rest.find(';') else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let entity = &rest[1..end];
        match decode_entity(entity) {
            Some(decoded) => {
                out.push_str(&decoded);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Decodes one entity.
fn decode_entity(entity: &str) -> Option<String> {
    match entity {
        "amp" => Some("&".to_string()),
        "lt" => Some("<".to_string()),
        "gt" => Some(">".to_string()),
        "quot" => Some("\"".to_string()),
        "apos" => Some("'".to_string()),
        "nbsp" => Some(" ".to_string()),
        "hellip" => Some("\u{2026}".to_string()),
        "mdash" => Some("\u{2014}".to_string()),
        "ndash" => Some("\u{2013}".to_string()),
        other => {
            let code = if let Some(hex) = other
                .strip_prefix("#x")
                .or_else(|| other.strip_prefix("#X"))
            {
                u32::from_str_radix(hex, 16).ok()?
            } else {
                let decimal = other.strip_prefix('#')?;
                decimal.parse::<u32>().ok()?
            };
            char::from_u32(code).map(|ch| ch.to_string())
        }
    }
}

/// Writes the laid-out pages out as a PDF.
fn write_pages_pdf(pages: &[LaidOutPage], output: &Path) -> AppResult<()> {
    let mut document = lopdf::Document::with_version("1.5");
    let pages_id = document.new_object_id();

    let mut font = lopdf::Dictionary::new();
    font.set("Type", "Font");
    font.set("Subtype", "Type1");
    font.set("BaseFont", "Helvetica");
    font.set("Encoding", "WinAnsiEncoding");
    let font_id = document.add_object(font);

    let mut fonts = lopdf::Dictionary::new();
    fonts.set("F1", font_id);
    let mut resources = lopdf::Dictionary::new();
    resources.set("Font", fonts);

    let mut kids: Vec<lopdf::Object> = Vec::new();
    for page in pages {
        let content_id = document.add_object(lopdf::Stream::new(
            lopdf::Dictionary::new(),
            page_content(&page.lines),
        ));

        let mut dict = lopdf::Dictionary::new();
        dict.set("Type", "Page");
        dict.set("Parent", pages_id);
        dict.set(
            "MediaBox",
            vec![
                lopdf::Object::Integer(0),
                lopdf::Object::Integer(0),
                lopdf::Object::Integer(PAGE_WIDTH),
                lopdf::Object::Integer(PAGE_HEIGHT),
            ],
        );
        dict.set("Resources", resources.clone());
        dict.set("Contents", content_id);
        let page_id = document.add_object(dict);
        kids.push(lopdf::Object::Reference(page_id));
    }

    let mut pages_dict = lopdf::Dictionary::new();
    pages_dict.set("Type", "Pages");
    pages_dict.set("Kids", lopdf::Object::Array(kids));
    pages_dict.set("Count", pages.len() as i64);
    document.set_object(pages_id, pages_dict);

    let mut catalog = lopdf::Dictionary::new();
    catalog.set("Type", "Catalog");
    catalog.set("Pages", pages_id);
    let catalog_id = document.add_object(catalog);
    document.trailer.set("Root", catalog_id);

    let mut info = lopdf::Dictionary::new();
    info.set("Producer", lopdf::Object::string_literal("Papyrus Reader"));
    let info_id = document.add_object(info);
    document.trailer.set("Info", info_id);

    write_pdf_atomic(&mut document, output)
}

/// The content stream of one page of text.
fn page_content(lines: &[String]) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::new();
    out.extend_from_slice(
        format!(
            "BT\n/F1 {FONT_SIZE} Tf\n{MARGIN} {} Td\n{LEADING} TL\n",
            PAGE_HEIGHT - MARGIN
        )
        .as_bytes(),
    );
    for (index, line) in lines.iter().enumerate() {
        if index > 0 {
            out.extend_from_slice(b"T*\n");
        }
        out.push(b'(');
        out.extend_from_slice(&pdf_literal(line));
        out.extend_from_slice(b") Tj\n");
    }
    out.extend_from_slice(b"ET\n");
    out
}

/// A line of text as the bytes of a PDF literal string.
fn pdf_literal(text: &str) -> Vec<u8> {
    let mut bytes: Vec<u8> = Vec::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '(' => bytes.extend_from_slice(b"\\("),
            ')' => bytes.extend_from_slice(b"\\)"),
            '\\' => bytes.extend_from_slice(b"\\\\"),
            c if (c as u32) < 0x20 => bytes.push(b' '),
            c if (c as u32) > 0xff => bytes.push(b'?'),
            c => bytes.push(c as u8),
        }
    }
    bytes
}

// ── BibTeX (feature 968) ───────────────────────────────────────────────

/// One citation: a key, a type, and the fields it carries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BibEntry {
    /// The citation key: the name this reference is called by.
    pub key: String,
    /// The entry type: `book`, `article`, `inproceedings`, and so on.
    pub entry_type: String,
    /// The fields, in the names BibTeX uses.
    ///
    /// A field the reference does not carry is *absent* rather than empty:
    /// an empty `year` and no `year` are different facts.
    pub fields: BTreeMap<String, String>,
}

/// One entry the parser could not read, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BibtexIssue {
    /// The line the entry started on, 1-based.
    pub line: usize,
    /// Why the entry was left out, in words the reader can read.
    pub reason: String,
}

/// The result of reading a BibTeX file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BibtexImport {
    /// The entries that were read.
    pub entries: Vec<BibEntry>,
    /// The entries that were skipped, each with the reason.
    pub issues: Vec<BibtexIssue>,
}

/// Reads the citations out of a BibTeX file (feature 968).
///
/// A malformed entry is **skipped with a reason**, not a crash: one bad
/// entry costs the reader that entry and nothing else.
///
/// # Errors
/// [`AppError::InvalidArgument`] never — a file that holds no citation at
/// all is an empty list, not an error. The error variant is kept so the
/// function composes with the rest of the service.
pub fn parse_bibtex(text: &str) -> AppResult<Vec<BibEntry>> {
    Ok(parse_bibtex_reporting(text)?.entries)
}

/// Reads the citations out of a BibTeX file, and reports what it could not
/// read.
pub fn parse_bibtex_reporting(text: &str) -> AppResult<BibtexImport> {
    let mut entries: Vec<BibEntry> = Vec::new();
    let mut issues: Vec<BibtexIssue> = Vec::new();
    let mut cursor = 0usize;

    while cursor < text.len() {
        let Some(at) = text[cursor..].find('@') else {
            break;
        };
        let start = cursor + at;

        let mut type_end = start + 1;
        while type_end < text.len() && text.as_bytes()[type_end].is_ascii_alphabetic() {
            type_end += 1;
        }
        if type_end == start + 1 {
            // An `@` that names no type is not an entry.
            cursor = start + 1;
            continue;
        }
        let entry_type = text[start + 1..type_end].to_ascii_lowercase();

        let mut open_at = type_end;
        while open_at < text.len() && text.as_bytes()[open_at].is_ascii_whitespace() {
            open_at += 1;
        }
        if open_at >= text.len() {
            break;
        }
        let (open, close) = match text.as_bytes()[open_at] {
            b'{' => (b'{', b'}'),
            b'(' => (b'(', b')'),
            _ => {
                cursor = open_at + 1;
                continue;
            }
        };

        let Some(end) = find_entry_end(text, open_at, open, close) else {
            issues.push(BibtexIssue {
                line: line_of(text, start),
                reason: "the entry was never closed".to_string(),
            });
            break;
        };
        let body = &text[open_at + 1..end];
        cursor = end + 1;

        // `@string`, `@preamble` and `@comment` are part of the file's
        // machinery rather than references in it.
        if matches!(entry_type.as_str(), "string" | "preamble" | "comment") {
            continue;
        }

        match parse_entry_body(body, &entry_type) {
            Ok(entry) => entries.push(entry),
            Err(reason) => issues.push(BibtexIssue {
                line: line_of(text, start),
                reason,
            }),
        }
    }

    Ok(BibtexImport { entries, issues })
}

/// Finds the end of an entry: the delimiter that closes the one that opened
/// it.
fn find_entry_end(text: &str, start: usize, open: u8, close: u8) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut depth = 0usize;
    let mut in_quotes = false;
    let mut escaped = false;

    for (index, byte) in bytes.iter().enumerate().skip(start) {
        let byte = *byte;
        if in_quotes {
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == b'"' {
                in_quotes = false;
            }
            continue;
        }
        // A quote only opens a quoted value when it stands directly inside
        // the entry; inside a braced value it is an ordinary character.
        if byte == b'"' && depth == 1 {
            in_quotes = true;
            continue;
        }
        if byte == open {
            depth += 1;
            continue;
        }
        if byte == close {
            if depth == 0 {
                return None;
            }
            depth -= 1;
            if depth == 0 {
                return Some(index);
            }
        }
    }
    None
}

/// Parses the body of an entry: its key and its fields.
fn parse_entry_body(body: &str, entry_type: &str) -> Result<BibEntry, String> {
    let parts = split_top_level(body, ',');
    let key = parts.first().map(|part| part.trim()).unwrap_or("");
    if key.is_empty() {
        return Err("the entry has no citation key".to_string());
    }
    if key
        .chars()
        .any(|ch| ch == '{' || ch == '}' || ch == ',' || ch.is_control())
    {
        return Err(format!(
            "the citation key {key:?} holds a character BibTeX cannot write"
        ));
    }

    let mut fields: BTreeMap<String, String> = BTreeMap::new();
    for part in &parts[1..] {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        let Some(separator) = part.find('=') else {
            return Err(format!("the field {part:?} has no value"));
        };
        let name = part[..separator].trim().to_ascii_lowercase();
        if name.is_empty() {
            return Err("a field has no name".to_string());
        }
        let value = parse_bib_value(part[separator + 1..].trim())?;
        fields.insert(name, value);
    }

    Ok(BibEntry {
        key: key.to_string(),
        entry_type: entry_type.to_string(),
        fields,
    })
}

/// Reads the value of a field.
fn parse_bib_value(text: &str) -> Result<String, String> {
    let pieces = split_top_level(text, '#');
    let mut out = String::new();
    for (index, piece) in pieces.iter().enumerate() {
        let piece = piece.trim();
        let value = if piece.starts_with('{') {
            if piece.len() < 2 || !piece.ends_with('}') {
                return Err("a field value is not closed".to_string());
            }
            piece[1..piece.len() - 1].trim().to_string()
        } else if piece.starts_with('"') {
            if piece.len() < 2 || !piece.ends_with('"') {
                return Err("a field value is not closed".to_string());
            }
            piece[1..piece.len() - 1]
                .replace("\\\"", "\"")
                .replace("\\\\", "\\")
        } else {
            piece.to_string()
        };
        if index > 0 {
            out.push(' ');
        }
        out.push_str(&value);
    }
    Ok(out)
}

/// Splits text at the separators that stand outside every bracket and quote.
fn split_top_level(text: &str, separator: char) -> Vec<&str> {
    let mut parts: Vec<&str> = Vec::new();
    let mut depth = 0i32;
    let mut in_quotes = false;
    let mut escaped = false;
    let mut start = 0usize;

    for (index, ch) in text.char_indices() {
        if in_quotes {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_quotes = false;
            }
            continue;
        }
        match ch {
            '"' if depth == 0 => in_quotes = true,
            '{' | '(' => depth += 1,
            '}' | ')' => depth = (depth - 1).max(0),
            other if other == separator && depth == 0 => {
                parts.push(&text[start..index]);
                start = index + other.len_utf8();
            }
            _ => {}
        }
    }
    parts.push(&text[start..]);
    parts
}

/// The line a position in the text stands on, 1-based.
fn line_of(text: &str, index: usize) -> usize {
    text[..index].matches('\n').count() + 1
}

/// Writes the citations out as a BibTeX file (feature 968).
///
/// The fields are written in name order, so the same citations always
/// produce the same file.
///
/// # Errors
/// [`AppError::InvalidArgument`] when a citation's key holds a character
/// BibTeX cannot write.
pub fn write_bibtex(entries: &[BibEntry]) -> AppResult<String> {
    let mut blocks: Vec<String> = Vec::with_capacity(entries.len());
    for entry in entries {
        let key = entry.key.trim();
        if key.is_empty() {
            return Err(AppError::InvalidArgument("a citation needs a key".into()));
        }
        if key
            .chars()
            .any(|ch| ch == '{' || ch == '}' || ch == ',' || ch.is_control())
        {
            return Err(AppError::InvalidArgument(format!(
                "the citation key {key:?} holds a character BibTeX cannot write"
            )));
        }
        let entry_type = entry.entry_type.trim();
        if entry_type.is_empty() {
            return Err(AppError::InvalidArgument(format!(
                "the citation {key:?} has no entry type"
            )));
        }

        let mut block = format!("@{entry_type}{{{key},");
        for (name, value) in &entry.fields {
            block.push_str(&format!("\n  {} = {{{}}},", name, escape_bib_value(value)));
        }
        block.push_str("\n}\n");
        blocks.push(block);
    }
    Ok(blocks.join("\n"))
}

/// Escapes the braces in a field value.
fn escape_bib_value(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '{' => out.push_str("\\{"),
            '}' => out.push_str("\\}"),
            other => out.push(other),
        }
    }
    out
}

/// The citation a document carries.
///
/// A document carries its own bibliographic record: its title, its author,
/// the year it was added and where it lives. There is no separate citation
/// table in the library — a citation the reader wrote down by hand is not
/// something the app can invent — so this is the one citation the app can
/// honestly derive.
pub fn document_bib_entry(document: &crate::database::models::Document) -> BibEntry {
    let mut fields: BTreeMap<String, String> = BTreeMap::new();
    fields.insert("title".to_string(), document.title.trim().to_string());
    if !document.author.trim().is_empty() {
        fields.insert("author".to_string(), document.author.trim().to_string());
    }
    if let Some(year) = year_of(&document.created_at) {
        fields.insert("year".to_string(), year);
    }
    if !document.keywords.trim().is_empty() {
        fields.insert("keywords".to_string(), document.keywords.trim().to_string());
    }
    fields.insert("note".to_string(), document.path.clone());

    BibEntry {
        key: bib_key(document),
        entry_type: "book".to_string(),
        fields,
    }
}

/// The year a SQLite timestamp falls in.
fn year_of(timestamp: &str) -> Option<String> {
    let digits: String = timestamp.chars().filter(char::is_ascii_digit).collect();
    if digits.len() >= 4 {
        Some(digits[..4].to_string())
    } else {
        None
    }
}

/// The citation key a document is filed under.
fn bib_key(document: &crate::database::models::Document) -> String {
    let surname = document
        .author
        .split_whitespace()
        .last()
        .map(|word| {
            word.chars()
                .filter(|ch| ch.is_ascii_alphanumeric())
                .collect::<String>()
        })
        .unwrap_or_default();
    let surname = if surname.is_empty() {
        document
            .id
            .chars()
            .filter(|ch| ch.is_ascii_alphanumeric())
            .collect::<String>()
    } else {
        surname
    };
    let year = year_of(&document.created_at).unwrap_or_else(|| "nd".to_string());
    let key = format!("{surname}{year}");
    if key.is_empty() {
        "reference".to_string()
    } else {
        key
    }
}

// ── The headless command line (feature 974) ────────────────────────────

/// The verbs the command line understands.
///
/// A closed set, for the same reason every other closed set in the app is
/// one: the verb decides which conversion runs and which arguments it
/// takes, so a verb the parser does not know is a mistake rather than
/// something to guess at.
pub const CLI_VERBS: &[&str] = &["convert", "merge", "export", "import"];

/// A command the command line was asked to run.
///
/// A plan, like every other thing this app does before it acts: the verb and
/// its arguments are decided first, and nothing is written until the plan is
/// whole.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CliCommand {
    /// Turn a text, Markdown or HTML file into a PDF.
    Convert {
        /// The file to read.
        input: PathBuf,
        /// The PDF to write.
        output: PathBuf,
    },
    /// Merge several PDFs into one.
    Merge {
        /// The PDFs to read, in order.
        inputs: Vec<PathBuf>,
        /// The PDF to write.
        output: PathBuf,
    },
    /// Export a library document's marks.
    Export {
        /// The documents to export, named by id, path or title.
        documents: Vec<String>,
        /// The format to write.
        format: InteropFormat,
        /// The folder or file to write.
        output: PathBuf,
    },
    /// Read a BibTeX file.
    Import {
        /// The file to read.
        input: PathBuf,
        /// The JSON to write. `None` writes to the standard output.
        output: Option<PathBuf>,
    },
}

/// What a command did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliOutcome {
    /// The verb that ran.
    pub verb: String,
    /// What was written.
    pub output: Option<PathBuf>,
    /// A line the reader can read.
    pub summary: String,
    /// The details, one per line.
    pub details: Vec<String>,
}

/// Whether the arguments name a headless verb.
///
/// The binary asks this before it builds a window: a conversion needs the
/// Rust core and nothing else.
pub fn is_headless_verb(args: &[String]) -> bool {
    args.first()
        .is_some_and(|verb| CLI_VERBS.contains(&verb.as_str()))
}

/// Runs a command line and reports what happened.
///
/// The exit code is the script's answer: `0` when the command worked and
/// `2` when it did not.
///
/// # Errors
/// Whatever the conversion itself reports.
pub fn run_headless(args: &[String]) -> i32 {
    match parse_cli(args).and_then(convert) {
        Ok(outcome) => {
            println!("{}", outcome.summary);
            for detail in &outcome.details {
                println!("  {detail}");
            }
            0
        }
        Err(error) => {
            eprintln!("{error}");
            2
        }
    }
}

/// Parses the arguments the command line was given.
///
/// # Errors
/// [`AppError::InvalidArgument`] for an unknown verb, an unknown option, a
/// missing argument or the wrong number of files for the verb.
pub fn parse_cli(args: &[String]) -> AppResult<CliCommand> {
    let Some(verb) = args.first() else {
        return Err(AppError::InvalidArgument(
            "a command is needed: convert, merge, export or import".into(),
        ));
    };
    if !CLI_VERBS.contains(&verb.as_str()) {
        return Err(AppError::InvalidArgument(format!(
            "unknown command {verb:?}; expected convert, merge, export or import"
        )));
    }

    let mut output: Option<String> = None;
    let mut format: Option<String> = None;
    let mut files: Vec<String> = Vec::new();

    let mut index = 1usize;
    while index < args.len() {
        match args[index].as_str() {
            "--out" | "-o" => {
                index += 1;
                let Some(value) = args.get(index) else {
                    return Err(AppError::InvalidArgument("--out needs a path".to_string()));
                };
                output = Some(value.clone());
            }
            "--format" | "-f" => {
                index += 1;
                let Some(value) = args.get(index) else {
                    return Err(AppError::InvalidArgument(
                        "--format needs a format".to_string(),
                    ));
                };
                format = Some(value.clone());
            }
            flag if flag.starts_with('-') && flag.len() > 1 => {
                return Err(AppError::InvalidArgument(format!("unknown option {flag}")));
            }
            other => files.push(other.to_string()),
        }
        index += 1;
    }

    match verb.as_str() {
        "convert" => {
            let input = one_file(&files, "convert")?;
            let output = require_out(output)?;
            Ok(CliCommand::Convert {
                input: PathBuf::from(input),
                output: PathBuf::from(output),
            })
        }
        "merge" => {
            if files.is_empty() {
                return Err(AppError::InvalidArgument(
                    "merging needs at least one document".into(),
                ));
            }
            let output = require_out(output)?;
            Ok(CliCommand::Merge {
                inputs: files.into_iter().map(PathBuf::from).collect(),
                output: PathBuf::from(output),
            })
        }
        "export" => {
            if files.is_empty() {
                return Err(AppError::InvalidArgument(
                    "exporting needs at least one document".into(),
                ));
            }
            let output = require_out(output)?;
            let format = match format {
                Some(text) => InteropFormat::parse(&text)?,
                None => InteropFormat::Obsidian,
            };
            Ok(CliCommand::Export {
                documents: files,
                format,
                output: PathBuf::from(output),
            })
        }
        "import" => {
            let input = one_file(&files, "import")?;
            Ok(CliCommand::Import {
                input: PathBuf::from(input),
                output: output.map(PathBuf::from),
            })
        }
        other => Err(AppError::InvalidArgument(format!(
            "unknown command {other:?}"
        ))),
    }
}

/// The one file a verb was given.
fn one_file(files: &[String], verb: &str) -> AppResult<String> {
    match files.len() {
        1 => Ok(files[0].clone()),
        0 => Err(AppError::InvalidArgument(format!(
            "{verb} needs a file to work on"
        ))),
        _ => Err(AppError::InvalidArgument(format!(
            "{verb} works on one file at a time, and {} were given",
            files.len()
        ))),
    }
}

/// The output path a verb was given.
fn require_out(output: Option<String>) -> AppResult<String> {
    output.ok_or_else(|| {
        AppError::InvalidArgument("--out is needed: it names the file to write".to_string())
    })
}

/// Runs a command (feature 974).
///
/// The headless conversions, reusing the services above: the same merge, the
/// same exports and the same text-to-PDF conversion the app does, without a
/// window.
///
/// # Errors
/// Whatever the conversion itself reports.
pub fn convert(command: CliCommand) -> AppResult<CliOutcome> {
    match command {
        CliCommand::Convert { input, output } => {
            let text = std::fs::read_to_string(&input).map_err(|error| {
                AppError::Io(std::io::Error::new(
                    error.kind(),
                    format!("{} could not be read: {error}", input.display()),
                ))
            })?;
            let report = match source_format(&input) {
                InteropFormat::MarkdownToPdf => import_markdown_as_pdf(&text, &output)?,
                InteropFormat::HtmlToPdf => import_html_as_pdf(&text, &output)?,
                InteropFormat::TextToPdf => import_text_as_pdf(&text, &output)?,
                other => {
                    return Err(AppError::InvalidArgument(format!(
                        "{} cannot be produced from a text file",
                        other.token()
                    )))
                }
            };
            Ok(CliOutcome {
                verb: "convert".to_string(),
                output: Some(report.path.clone()),
                summary: format!(
                    "Wrote {} — {} pages, {} lines of text.",
                    report.path.display(),
                    report.pages,
                    report.lines
                ),
                details: report.warnings,
            })
        }
        CliCommand::Merge { inputs, output } => {
            let db = open_library()?;
            let merge_inputs: Vec<MergeInput> = inputs
                .iter()
                .map(|path| MergeInput {
                    path: path.clone(),
                    title: file_stem(path),
                })
                .collect();
            let pages = export::merge(&db, &merge_inputs, &output)?;
            Ok(CliOutcome {
                verb: "merge".to_string(),
                output: Some(output),
                summary: format!("Wrote the merged document — {pages} pages."),
                details: Vec::new(),
            })
        }
        CliCommand::Export {
            documents,
            format,
            output,
        } => {
            let db = open_library()?;
            let (summary, details) = export_documents(&db, &documents, format, &output)?;

            Ok(CliOutcome {
                verb: "export".to_string(),
                // The target the reader named, not the first file written: for
                // the Obsidian notes that is the folder they chose.
                output: Some(output),
                summary,
                details,
            })
        }
        CliCommand::Import { input, output } => {
            let text = std::fs::read_to_string(&input).map_err(|error| {
                AppError::Io(std::io::Error::new(
                    error.kind(),
                    format!("{} could not be read: {error}", input.display()),
                ))
            })?;
            let parsed = parse_bibtex_reporting(&text)?;
            let mut details: Vec<String> = parsed
                .issues
                .iter()
                .map(|issue| format!("line {}: {}", issue.line, issue.reason))
                .collect();
            let json = serde_json::to_string_pretty(&parsed)?;

            match &output {
                Some(path) => {
                    write_text_atomic(&json, path)?;
                    Ok(CliOutcome {
                        verb: "import".to_string(),
                        output: Some(path.clone()),
                        summary: format!(
                            "Read {} citations; {} entries were skipped.",
                            parsed.entries.len(),
                            parsed.issues.len()
                        ),
                        details,
                    })
                }
                None => {
                    details.push(format!("{} citations", parsed.entries.len()));
                    Ok(CliOutcome {
                        verb: "import".to_string(),
                        output: None,
                        summary: json,
                        details,
                    })
                }
            }
        }
    }
}

/// Exports a library document's marks, given the library.
///
/// The body of the `export` command, separated from the process-level part so
/// it can be exercised against an in-memory library rather than the reader's
/// own.
///
/// # Errors
/// [`AppError::NotFound`] when a document is not in the library;
/// [`AppError::InvalidArgument`] when the format is one the `export` command
/// cannot write.
pub fn export_documents(
    db: &Database,
    documents: &[String],
    format: InteropFormat,
    output: &Path,
) -> AppResult<(String, Vec<String>)> {
    let mut ids: Vec<String> = Vec::with_capacity(documents.len());
    for document in documents {
        ids.push(find_document(db, document)?.id);
    }
    let options = ExportOptions::default();

    match format {
        InteropFormat::Obsidian => {
            let report = export_obsidian(db, &ids, output, options)?;
            let mut details = report
                .files
                .iter()
                .map(|path| path.display().to_string())
                .collect::<Vec<_>>();
            details.push(format!("{} marks", report.marks));
            Ok((
                format!("Wrote {} Obsidian notes.", report.files.len()),
                details,
            ))
        }
        InteropFormat::Enex => {
            let report = export_enex(db, &ids, output, options)?;
            Ok((
                format!("Wrote the Evernote file — {} marks.", report.marks),
                Vec::new(),
            ))
        }
        InteropFormat::Bibtex => {
            let mut entries = Vec::with_capacity(ids.len());
            for id in &ids {
                entries.push(document_bib_entry(&library::get(db, id)?));
            }
            let text = write_bibtex(&entries)?;
            write_text_atomic(&text, output)?;
            Ok((format!("Wrote {} citations.", entries.len()), Vec::new()))
        }
        InteropFormat::AnnotationsSheet => {
            let mut blocks: Vec<String> = Vec::with_capacity(ids.len());
            for id in &ids {
                blocks.push(annotations_sheet(db, id)?);
            }
            let text = blocks.join("\n");
            write_text_atomic(&text, output)?;
            Ok((
                format!("Wrote the sheet — {} marks.", ids.len()),
                Vec::new(),
            ))
        }
        other => Err(AppError::InvalidArgument(format!(
            "the export command cannot write {}: it turns a text file into a PDF, \
             and the convert command does that",
            other.token()
        ))),
    }
}

/// The kind of file a conversion is reading.
///
/// The format is the same vocabulary the rest of the module uses, so the
/// conversion the CLI runs and the format the reader sees are one word.
fn source_format(path: &Path) -> InteropFormat {
    let extension = path
        .extension()
        .map(|extension| extension.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    match extension.as_str() {
        "md" | "markdown" | "mdown" => InteropFormat::MarkdownToPdf,
        "html" | "htm" | "xhtml" => InteropFormat::HtmlToPdf,
        _ => InteropFormat::TextToPdf,
    }
}

/// The name of a file without its folder or its extension.
fn file_stem(path: &Path) -> String {
    path.file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_else(|| "document".to_string())
}

/// Opens the reader's library.
///
/// The command line is the process-level surface: running a command against
/// the library means opening the library. The *services* above take the
/// database as an argument, so they stay testable without a filesystem.
fn open_library() -> AppResult<Database> {
    let dir = crate::services::system::resolve_data_dir();
    std::fs::create_dir_all(&dir)?;
    Database::open(&dir.join(crate::services::system::DATABASE_FILE))
}

/// Finds a document by id, by path or by title.
fn find_document(db: &Database, needle: &str) -> AppResult<crate::database::models::Document> {
    if let Ok(document) = library::get(db, needle) {
        return Ok(document);
    }
    let all = library::list(db, ListDocumentsParams::default())?;
    let wanted = needle.trim().to_ascii_lowercase();

    for document in &all {
        if document.path.trim().to_ascii_lowercase() == wanted {
            return Ok(document.clone());
        }
    }
    for document in &all {
        if document.title.trim().to_ascii_lowercase() == wanted {
            return Ok(document.clone());
        }
    }
    Err(AppError::NotFound(format!("document {needle}")))
}

// ── The plugin API (feature 975) ───────────────────────────────────────

/// One argument of a plugin command.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginArgument {
    /// The argument's name, as the caller writes it.
    pub name: String,
    /// The kind of value it takes.
    pub kind: String,
    /// Whether the command runs without it.
    pub required: bool,
    /// What it means, in one line.
    pub summary: String,
}

/// One command a plugin may call.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginCommand {
    /// The command's name.
    pub name: String,
    /// What it does, in one line.
    pub summary: String,
    /// The arguments it takes.
    pub arguments: Vec<PluginArgument>,
    /// What it returns.
    pub returns: String,
}

/// A worked example: a plugin's first call.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginSample {
    /// What the example does.
    pub name: String,
    /// Why it is the example.
    pub summary: String,
    /// The code, ready to paste.
    pub code: String,
}

/// The surface a plugin may call (feature 975).
///
/// As data, on purpose: the documentation is this value, so a command that
/// exists but is not listed here cannot be documented, and a command that is
/// listed here cannot be missing from the code.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginApi {
    /// The version of the surface.
    pub version: String,
    /// The commands a plugin may call.
    pub commands: Vec<PluginCommand>,
    /// A worked example.
    pub sample: PluginSample,
}

/// The surface a plugin may call.
///
/// # Errors
/// Never — the surface is a value, and a value that cannot be built is a
/// programming error rather than something the reader can cause.
pub fn plugin_api() -> AppResult<PluginApi> {
    let document_ids = PluginArgument {
        name: "documentIds".to_string(),
        kind: "string[]".to_string(),
        required: true,
        summary: "The documents to export, by id.".to_string(),
    };
    let target = PluginArgument {
        name: "target".to_string(),
        kind: "string".to_string(),
        required: true,
        summary: "The folder or file to write.".to_string(),
    };
    let options = PluginArgument {
        name: "options".to_string(),
        kind: "ExportOptions".to_string(),
        required: false,
        summary: "Whether the titles and the tags travel with the marks.".to_string(),
    };
    let document_id = PluginArgument {
        name: "documentId".to_string(),
        kind: "string".to_string(),
        required: true,
        summary: "The document to work on.".to_string(),
    };
    let text = PluginArgument {
        name: "text".to_string(),
        kind: "string".to_string(),
        required: true,
        summary: "The text to lay out on the pages.".to_string(),
    };
    let output = PluginArgument {
        name: "output".to_string(),
        kind: "string".to_string(),
        required: true,
        summary: "The file to write.".to_string(),
    };
    let entries = PluginArgument {
        name: "entries".to_string(),
        kind: "BibEntry[]".to_string(),
        required: true,
        summary: "The citations to write.".to_string(),
    };
    let command = PluginArgument {
        name: "command".to_string(),
        kind: "CliCommand".to_string(),
        required: true,
        summary: "The conversion to run.".to_string(),
    };

    Ok(PluginApi {
        version: crate::services::system::version(),
        commands: vec![
            PluginCommand {
                name: "interop_export_obsidian".to_string(),
                summary: "Write a folder of Obsidian notes, one per document.".to_string(),
                arguments: vec![document_ids.clone(), target.clone(), options.clone()],
                returns: "ExportReport".to_string(),
            },
            PluginCommand {
                name: "interop_export_enex".to_string(),
                summary: "Write an Evernote `.enex` file of the documents' marks.".to_string(),
                arguments: vec![document_ids.clone(), target.clone(), options.clone()],
                returns: "ExportReport".to_string(),
            },
            PluginCommand {
                name: "interop_annotations_sheet".to_string(),
                summary: "The document's marks as a plain-text sheet.".to_string(),
                arguments: vec![document_id.clone()],
                returns: "string".to_string(),
            },
            PluginCommand {
                name: "interop_import_text_pdf".to_string(),
                summary: "Lay a plain-text file out on pages and write it as a PDF.".to_string(),
                arguments: vec![text.clone(), output.clone()],
                returns: "ImportReport".to_string(),
            },
            PluginCommand {
                name: "interop_import_markdown_pdf".to_string(),
                summary: "Lay a Markdown file out on pages and write it as a PDF.".to_string(),
                arguments: vec![text.clone(), output.clone()],
                returns: "ImportReport".to_string(),
            },
            PluginCommand {
                name: "interop_parse_bibtex".to_string(),
                summary: "Read the citations out of a BibTeX file.".to_string(),
                arguments: vec![PluginArgument {
                    name: "text".to_string(),
                    kind: "string".to_string(),
                    required: true,
                    summary: "The BibTeX file's text.".to_string(),
                }],
                returns: "BibtexImport".to_string(),
            },
            PluginCommand {
                name: "interop_write_bibtex".to_string(),
                summary: "Write the citations out as a BibTeX file.".to_string(),
                arguments: vec![entries],
                returns: "string".to_string(),
            },
            PluginCommand {
                name: "interop_convert".to_string(),
                summary: "Run a headless conversion.".to_string(),
                arguments: vec![command],
                returns: "CliOutcome".to_string(),
            },
            PluginCommand {
                name: "interop_plugin_api".to_string(),
                summary: "This surface.".to_string(),
                arguments: Vec::new(),
                returns: "PluginApi".to_string(),
            },
        ],
        sample: PluginSample {
            name: "A sheet of a document's highlights".to_string(),
            summary: "The first call most plugins want: the marks of one document, as text."
                .to_string(),
            code: [
                "import { invoke } from '@tauri-apps/api/core';",
                "",
                "const sheet = await invoke<string>('interop_annotations_sheet', {",
                "  documentId: 'the-document-id',",
                "});",
                "",
                "console.log(sheet);",
            ]
            .join("\n"),
        },
    })
}

// ── The file's own helpers ─────────────────────────────────────────────

/// Turns an arbitrary title into a file name that is safe to write.
///
/// The title may come from a document the reader imported, so it is
/// untrusted. Anything that is not a letter, a digit, a dash or an
/// underscore becomes a space, runs of them collapse, and the result is
/// trimmed to a length every filesystem accepts.
///
/// The rules are the ones `services::export` uses for a split part's name,
/// so a file this module writes and a file that module writes are named the
/// same way.
pub fn safe_file_name(title: &str) -> String {
    let mut out = String::with_capacity(title.len());
    let mut pending_space = false;
    for ch in title.chars() {
        let mapped = match ch {
            'a'..='z' | 'A'..='Z' | '0'..='9' | '-' | '_' => Some(ch),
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
    let mut name = trimmed.trim().to_string();
    if name.is_empty() {
        return "document".to_string();
    }
    // Windows refuses to create a file called CON, PRN or NUL, whatever the
    // extension is.
    const RESERVED: &[&str] = &[
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if RESERVED
        .iter()
        .any(|reserved| reserved.eq_ignore_ascii_case(&name))
    {
        name = format!("_{name}");
    }
    name
}

/// Writes text to a file through a temporary file, renamed into place.
///
/// The rename is the last step, so a crash part-way through leaves the
/// previous file at the output path rather than a half-written one.
fn write_text_atomic(content: &str, output: &Path) -> AppResult<()> {
    let temp = temp_sibling(output);
    if let Err(error) = std::fs::write(&temp, content) {
        let _ = std::fs::remove_file(&temp);
        return Err(AppError::Io(error));
    }
    if let Err(error) = std::fs::rename(&temp, output) {
        let _ = std::fs::remove_file(&temp);
        return Err(AppError::Io(error));
    }
    Ok(())
}

/// Writes a PDF through a temporary file, renamed into place.
fn write_pdf_atomic(document: &mut lopdf::Document, output: &Path) -> AppResult<()> {
    let temp = temp_sibling(output);
    match document.save(&temp) {
        Ok(file) => drop(file),
        Err(error) => {
            let _ = std::fs::remove_file(&temp);
            return Err(AppError::Export(format!(
                "could not write {}: {error}",
                output.display()
            )));
        }
    }
    if let Err(error) = std::fs::rename(&temp, output) {
        let _ = std::fs::remove_file(&temp);
        return Err(AppError::Io(error));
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
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "output".to_string());
    let parent = output
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    parent.join(format!(
        ".{name}.papyrus-tmp-{}-{sequence}",
        std::process::id()
    ))
}

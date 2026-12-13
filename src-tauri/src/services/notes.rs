//! The notes subsystem (features 518, 519, 520, 521, 522, 524, 525, 526, 529,
//! 530, 532).
//!
//! The list is spelled out rather than given as a range, because two features
//! inside that range are **not** here: 523 (a rich-text editor) and 531 (a
//! kanban board). A range would claim them, and a claim is a promise that
//! something works — see `scripts/plan-coverage.mjs`.
//!
//! A note is the reader's own half of the app: a thought captured about a
//! page, written in Markdown, linked to other notes with `[[Wiki Links]]`.
//! Four decisions carry the design.
//!
//! - **A note is a row, not a file.** One table, one row per note, so the
//!   notes list, the "notes for this document" list and the search index all
//!   read the same place. `document_id` is nullable and carries *no* foreign
//!   key: deleting a PDF must not delete the reader's notes about it, because
//!   the note is the durable thing and the PDF is the disposable one.
//! - **A wiki-link is a row, not a string.** `note_links` holds the links
//!   between notes, so "which notes link here" is an indexed lookup rather
//!   than a scan of every body for `[[`. The body keeps the literal `[[…]]`
//!   text because that is what the reader typed; the table is the *derived*
//!   index, rebuilt whenever the body changes.
//! - **A link target is a union, not a string.** A `[[Target]]` may point at a
//!   note that exists or at one the reader has not written yet. [`LinkTarget`]
//!   keeps the two apart, so "unresolved" is a fact the panel can show rather
//!   than an absence it has to infer.
//! - **A link points in a direction.** "What does this note link to" and
//!   "what links here" are different questions, so [`outgoing_links`] and
//!   [`backlinks`] are separate reads rather than one undirected adjacency.
//!
//! The body is stored verbatim. Everything else — the todos, the link index,
//! the word count — is derived from it, so there is exactly one copy of the
//! reader's words.

use std::collections::HashMap;
use std::sync::OnceLock;

use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::database::Database;
use crate::errors::{AppError, AppResult};

// ---------------------------------------------------------------------------
// The shapes
// ---------------------------------------------------------------------------

/// A note the reader wrote.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Note {
    pub id: String,
    pub title: String,
    /// The Markdown body, stored and returned verbatim.
    pub body: String,
    /// The document the note is filed against, if any.
    pub document_id: Option<String>,
    /// The page the note is filed against, if any.
    pub page_number: Option<i64>,
    /// The template the note started from, if any.
    pub template: String,
    pub pinned: bool,
    pub created_at: String,
    pub updated_at: String,
}

/// The arguments for creating a note.
///
/// Object-shaped rather than positional: this crosses the IPC boundary, and a
/// five-argument call whose last two are both strings is one wrong argument
/// away from filing a note against the wrong page.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CreateNoteParams {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub document_id: Option<String>,
    #[serde(default)]
    pub page_number: Option<i64>,
    #[serde(default)]
    pub template: String,
    #[serde(default)]
    pub pinned: bool,
}

/// The arguments for editing a note.
///
/// A field that is absent leaves that part of the note alone; a field that is
/// present carries the new value. The document and page a note is filed
/// against are *not* editable here: they are decided when the note is made,
/// from the page the reader was on.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct UpdateNoteParams {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub template: Option<String>,
    #[serde(default)]
    pub pinned: Option<bool>,
}

/// The filters the notes list understands.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ListNotesParams {
    /// Only notes filed against this document.
    #[serde(default)]
    pub document_id: Option<String>,
    /// Only pinned notes, or only unpinned ones when `false`.
    #[serde(default)]
    pub pinned: Option<bool>,
    /// Free text matched against the title and the body.
    #[serde(default)]
    pub query: Option<String>,
}

/// Where a wiki-link points.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LinkTarget {
    /// The title resolved to a note that exists.
    Note { id: String },
    /// The title does not resolve to any note yet.
    Unresolved { title: String },
}

/// One link between two notes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NoteLink {
    /// The note whose body holds the `[[…]]` text.
    pub source_id: String,
    /// The title of that note, so a backlink can be read without a second
    /// lookup.
    pub source_title: String,
    /// Where the link points.
    pub target: LinkTarget,
}

/// Every note and every link between them — the graph view's whole world.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NoteGraph {
    pub nodes: Vec<Note>,
    pub edges: Vec<NoteLink>,
}

/// A template a note can start from.
///
/// The fields are `&'static str` because the catalogue is static: these are
/// the shipped defaults, not rows the reader created, and there is nowhere for
/// them to be edited to. The command layer hands them over the IPC boundary by
/// value, so the frontend never sees a borrowed string.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct NoteTemplate {
    pub id: &'static str,
    pub label: &'static str,
    /// Appended to the note's title when the template starts it.
    pub title_suffix: &'static str,
    /// The body skeleton the note starts with.
    pub body: &'static str,
}

/// The template catalogue, in the order the panel offers them.
///
/// A static list rather than a table: a template is a shape the app ships, not
/// something the reader creates, and there is nothing for the reader to add it
/// to.
pub const TEMPLATES: &[NoteTemplate] = &[
    NoteTemplate {
        id: "meeting",
        label: "Meeting",
        title_suffix: " — Meeting",
        body: "## Attendees\n\n- \n\n## Agenda\n\n- \n\n## Notes\n\n",
    },
    NoteTemplate {
        id: "study",
        label: "Study",
        title_suffix: " — Study",
        body: "## Source\n\n\n## Key ideas\n\n- \n\n## Questions\n\n- \n",
    },
    NoteTemplate {
        id: "summary",
        label: "Summary",
        title_suffix: " — Summary",
        body: "## Summary\n\n\n## Takeaways\n\n- \n",
    },
    NoteTemplate {
        id: "daily",
        label: "Daily",
        title_suffix: "",
        body: "## Today\n\n- \n",
    },
];

/// Every note column, in [`Note`]'s field order — the read shape every
/// notes query shares.
const NOTE_COLUMNS: &str =
    "id, title, body, document_id, page_number, template, pinned, created_at, updated_at";

// ---------------------------------------------------------------------------
// Reading rows
// ---------------------------------------------------------------------------

fn map_note(row: &rusqlite::Row<'_>) -> rusqlite::Result<Note> {
    Ok(Note {
        id: row.get(0)?,
        title: row.get(1)?,
        body: row.get(2)?,
        document_id: row.get(3)?,
        page_number: row.get(4)?,
        template: row.get(5)?,
        pinned: row.get::<_, i64>(6)? != 0,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

fn lock(db: &Database) -> AppResult<std::sync::MutexGuard<'_, Connection>> {
    db.conn().lock().map_err(|e| AppError::Other(e.to_string()))
}

/// Reads one note by id.
fn read_note(conn: &Connection, id: &str) -> AppResult<Option<Note>> {
    Ok(conn
        .query_row(
            &format!("SELECT {NOTE_COLUMNS} FROM notes WHERE id = ?1"),
            params![id],
            map_note,
        )
        .optional()?)
}

/// Reads one note by id, or reports it missing.
fn require_note(conn: &Connection, id: &str) -> AppResult<Note> {
    read_note(conn, id)?.ok_or_else(|| AppError::NotFound(format!("note {id}")))
}

// ---------------------------------------------------------------------------
// The derived facts
// ---------------------------------------------------------------------------

/// The wiki-link pattern.
///
/// The inner text may not contain a bracket, so `[[a [b] c]]` is prose with
/// brackets in it rather than a link to a note called `a [b] c`.
fn wiki_link_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"\[\[([^\[\]]+)\]\]")
            .expect("the wiki-link pattern is a valid regular expression")
    })
}

/// The titles a body links to, in the order they appear and without repeats.
///
/// The mirror of `extractWikiLinks` in `src/lib/notes.ts`: the two must agree,
/// because this list is what the persisted index is built from and the
/// TypeScript one is what the panel shows.
fn wiki_link_titles(body: &str) -> Vec<String> {
    let mut titles: Vec<String> = Vec::new();
    for capture in wiki_link_pattern().captures_iter(body) {
        let inner = capture.get(1).map(|m| m.as_str()).unwrap_or_default();
        let target = match inner.find('|') {
            Some(pos) => inner[..pos].trim(),
            None => inner.trim(),
        };
        if target.is_empty() {
            continue;
        }
        if !titles.iter().any(|existing| existing == target) {
            titles.push(target.to_string());
        }
    }
    titles
}

/// The word pattern: letters and numbers, with *internal* hyphens and
/// apostrophes kept together.
///
/// The same definition of a word the frontend and the reading level use, so
/// the note word count and the reading-level word count cannot disagree.
fn word_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*")
            .expect("the word pattern is a valid regular expression")
    })
}

/// How many words a text holds.
pub fn count_words(text: &str) -> usize {
    word_pattern().find_iter(text).count()
}

// ---------------------------------------------------------------------------
// Markdown → HTML
// ---------------------------------------------------------------------------

/// Escapes the five characters that can change the meaning of HTML.
fn escape_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Only these schemes become a link.
///
/// A `javascript:` URL in a note body would run when the reader clicked the
/// export, so anything that is not plainly a web address, a mail address or a
/// path inside the app is rendered as the text it was.
fn safe_url(url: &str) -> Option<&str> {
    let trimmed = url.trim();
    let lowered = trimmed.to_ascii_lowercase();
    if lowered.starts_with("http://")
        || lowered.starts_with("https://")
        || lowered.starts_with("mailto:")
    {
        return Some(trimmed);
    }
    if trimmed.starts_with('#') || trimmed.starts_with('/') {
        return Some(trimmed);
    }
    None
}

/// The marker an already-rendered fragment is parked behind.
const PLACEHOLDER: char = '\u{1}';

/// The marker for one protected fragment.
fn placeholder(index: usize) -> String {
    format!("{PLACEHOLDER}{index}{PLACEHOLDER}")
}

/// Puts the protected fragments back where they were parked.
fn restore_placeholders(text: &str, protected: &[String]) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == PLACEHOLDER {
            let mut j = i + 1;
            let mut digits = String::new();
            while j < chars.len() && chars[j].is_ascii_digit() {
                digits.push(chars[j]);
                j += 1;
            }
            if !digits.is_empty() && j < chars.len() && chars[j] == PLACEHOLDER {
                if let Ok(index) = digits.parse::<usize>() {
                    if let Some(fragment) = protected.get(index) {
                        out.push_str(fragment);
                        i = j + 1;
                        continue;
                    }
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

/// The inline link pattern.
fn link_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"\[([^\]]+)\]\(([^)\s]+)\)").expect("the link pattern is a valid expression")
    })
}

/// The inline bold pattern.
fn bold_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"\*\*([^*]+)\*\*").expect("the bold pattern is a valid regular expression")
    })
}

/// The inline italic pattern.
///
/// Only `*` marks emphasis: `_` appears inside ordinary words too often
/// (`snake_case_name`) for it to be a safe emphasis marker.
fn italic_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"(^|[^*])\*([^*]+)\*").expect("the italic pattern is a valid expression")
    })
}

/// Renders the inline Markdown of one block of text.
///
/// Code spans and wiki links are lifted out first, so that a `*` inside
/// `` `code` `` is never mistaken for emphasis. Everything the reader typed is
/// escaped on the way through, so a note body cannot inject markup into the
/// export.
fn render_inline_html(text: &str) -> String {
    let mut protected: Vec<String> = Vec::new();
    let mut work = String::new();
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;

    while i < chars.len() {
        if chars[i] == '`' {
            if let Some(end) = (i + 1..chars.len()).find(|&k| chars[k] == '`') {
                let inner: String = chars[i + 1..end].iter().collect();
                protected.push(format!("<code>{}</code>", escape_html(&inner)));
                work.push_str(&placeholder(protected.len() - 1));
                i = end + 1;
                continue;
            }
        }
        if chars[i] == '[' && i + 1 < chars.len() && chars[i + 1] == '[' {
            if let Some(close) = find_bracket_close(&chars, i + 2) {
                let inner: String = chars[i + 2..close].iter().collect();
                if !inner.contains('[') && !inner.contains(']') {
                    let (target, alias) = split_alias(&inner);
                    if !target.is_empty() {
                        let label = if alias.is_empty() {
                            target.clone()
                        } else {
                            alias
                        };
                        protected.push(format!(
                            "<span class=\"note-wiki-link\" data-note-target=\"{}\">{}</span>",
                            escape_html(&target),
                            escape_html(&label)
                        ));
                        work.push_str(&placeholder(protected.len() - 1));
                        i = close + 2;
                        continue;
                    }
                }
            }
        }
        work.push(chars[i]);
        i += 1;
    }

    let escaped = escape_html(&work);
    let linked = link_pattern().replace_all(&escaped, |caps: &regex::Captures<'_>| {
        let label = caps.get(1).map(|m| m.as_str()).unwrap_or_default();
        let url = caps.get(2).map(|m| m.as_str()).unwrap_or_default();
        match safe_url(url) {
            Some(href) => format!("<a href=\"{href}\" rel=\"noreferrer noopener\">{label}</a>"),
            None => label.to_string(),
        }
    });
    let bolded = bold_pattern().replace_all(&linked, "<strong>$1</strong>");
    let italicised = italic_pattern().replace_all(&bolded, "$1<em>$2</em>");

    restore_placeholders(&italicised, &protected)
}

/// The offset of the next `]]` at or after `start`.
fn find_bracket_close(chars: &[char], start: usize) -> Option<usize> {
    let mut j = start;
    while j + 1 < chars.len() {
        if chars[j] == ']' && chars[j + 1] == ']' {
            return Some(j);
        }
        j += 1;
    }
    None
}

/// Splits a wiki-link's inner text into its target and its alias.
fn split_alias(inner: &str) -> (String, String) {
    match inner.find('|') {
        Some(pos) => (
            inner[..pos].trim().to_string(),
            inner[pos + 1..].trim().to_string(),
        ),
        None => (inner.trim().to_string(), String::new()),
    }
}

/// The level and text of a heading line, if it is one.
fn heading(line: &str) -> Option<(usize, &str)> {
    let hashes = line.chars().take_while(|c| *c == '#').count();
    if hashes == 0 || hashes > 6 {
        return None;
    }
    let rest = &line[hashes..];
    match rest.chars().next() {
        Some(c) if c.is_whitespace() => Some((hashes, rest.trim_start())),
        _ => None,
    }
}

/// Whether a line starts a bullet list item.
fn is_bullet_item(line: &str) -> bool {
    let mut chars = line.chars();
    match chars.next() {
        Some('-') | Some('*') | Some('+') => {}
        _ => return false,
    }
    matches!(chars.next(), Some(c) if c.is_whitespace())
}

/// The text of a bullet list item.
fn bullet_item_text(line: &str) -> &str {
    line[1..].trim_start()
}

/// Whether a line starts a numbered list item.
fn is_ordered_item(line: &str) -> bool {
    let digits = line.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits == 0 {
        return false;
    }
    let rest = &line[digits..];
    match rest.chars().next() {
        Some('.') => matches!(rest[1..].chars().next(), Some(c) if c.is_whitespace()),
        _ => false,
    }
}

/// The text of a numbered list item.
fn ordered_item_text(line: &str) -> &str {
    let digits = line.chars().take_while(|c| c.is_ascii_digit()).count();
    line[digits + 1..].trim_start()
}

/// Renders a Markdown body as HTML.
///
/// The subset the notes app supports: headings, bold, italic, inline code,
/// fenced code blocks, bullet and numbered lists, block quotes, links and wiki
/// links. A local mirror of the renderer in `src/lib/notes.ts` — the export
/// runs in the Rust core, where no JavaScript exists, and an export that
/// disagreed with the preview would be worse than no export.
fn markdown_to_html(body: &str) -> String {
    let lines: Vec<&str> = body.split('\n').collect();
    let mut out = String::new();
    let mut i = 0;

    while i < lines.len() {
        let line = lines[i].trim_end_matches('\r');
        if line.trim().is_empty() {
            i += 1;
            continue;
        }

        // A fenced code block: everything up to the closing fence is literal.
        if let Some(rest) = line.strip_prefix("```") {
            let language = rest.trim();
            let mut code: Vec<&str> = Vec::new();
            i += 1;
            while i < lines.len() {
                let inner = lines[i].trim_end_matches('\r');
                if inner.trim_start().starts_with("```") {
                    i += 1;
                    break;
                }
                code.push(inner);
                i += 1;
            }
            let class_attribute = if language.is_empty() {
                String::new()
            } else {
                format!(" class=\"language-{}\"", escape_html(language))
            };
            out.push_str(&format!(
                "<pre><code{class_attribute}>{}</code></pre>",
                escape_html(&code.join("\n"))
            ));
            continue;
        }

        if let Some((level, text)) = heading(line) {
            out.push_str(&format!(
                "<h{level}>{}</h{level}>",
                render_inline_html(text)
            ));
            i += 1;
            continue;
        }

        if line.trim_start().starts_with('>') {
            let mut quoted: Vec<String> = Vec::new();
            while i < lines.len() {
                let inner = lines[i].trim_end_matches('\r');
                let trimmed = inner.trim_start();
                if !trimmed.starts_with('>') {
                    break;
                }
                quoted.push(trimmed[1..].trim_start().to_string());
                i += 1;
            }
            out.push_str(&format!(
                "<blockquote>{}</blockquote>",
                render_inline_html(&quoted.join(" "))
            ));
            continue;
        }

        let ordered = is_ordered_item(line);
        if ordered || is_bullet_item(line) {
            let tag = if ordered { "ol" } else { "ul" };
            out.push_str(&format!("<{tag}>"));
            while i < lines.len() {
                let inner = lines[i].trim_end_matches('\r');
                if is_ordered_item(inner) != ordered {
                    break;
                }
                let text = if ordered {
                    ordered_item_text(inner)
                } else {
                    bullet_item_text(inner)
                };
                out.push_str(&format!("<li>{}</li>", render_inline_html(text)));
                i += 1;
            }
            out.push_str(&format!("</{tag}>"));
            continue;
        }

        // A paragraph: consecutive lines that are not a block of their own.
        let start = i;
        let mut paragraph: Vec<&str> = Vec::new();
        while i < lines.len() {
            let inner = lines[i].trim_end_matches('\r');
            if inner.trim().is_empty()
                || heading(inner).is_some()
                || inner.trim_start().starts_with("```")
                || inner.trim_start().starts_with('>')
                || is_ordered_item(inner)
                || is_bullet_item(inner)
            {
                break;
            }
            paragraph.push(inner);
            i += 1;
        }
        if i == start {
            i += 1;
        }
        if !paragraph.is_empty() {
            out.push_str(&format!(
                "<p>{}</p>",
                render_inline_html(&paragraph.join("\n"))
            ));
        }
    }

    out
}

// ---------------------------------------------------------------------------
// The service
// ---------------------------------------------------------------------------

/// Creates a note (feature 518).
///
/// A note needs a title or a body; one with neither is a draft the reader
/// never wrote, and storing it would fill the notes list with litter.
///
/// # Errors
/// [`AppError::InvalidArgument`] when the note has neither a title nor a body.
pub fn create(db: &Database, p: CreateNoteParams) -> AppResult<Note> {
    let title = p.title.trim().to_string();
    if title.is_empty() && p.body.trim().is_empty() {
        return Err(AppError::InvalidArgument(
            "a note needs a title or a body".into(),
        ));
    }
    let document_id = p
        .document_id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let page_number = p.page_number.filter(|number| *number > 0);
    let id = uuid::Uuid::new_v4().to_string();

    let conn = lock(db)?;
    conn.execute(
        "INSERT INTO notes (id, title, body, document_id, page_number, template, pinned) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            id,
            title,
            p.body,
            document_id,
            page_number,
            p.template,
            i64::from(p.pinned)
        ],
    )?;
    rebuild_links(&conn, &id, &p.body)?;
    require_note(&conn, &id)
}

/// Edits a note (features 518, 522).
///
/// The link index is derived, so it is rebuilt from the body on every write.
/// Rebuilding is idempotent, and doing it unconditionally means the index can
/// never drift away from the body it was derived from.
///
/// # Errors
/// [`AppError::NotFound`] for a note that does not exist, and
/// [`AppError::InvalidArgument`] when the edit would leave the note with
/// neither a title nor a body.
pub fn update(db: &Database, id: &str, p: UpdateNoteParams) -> AppResult<Note> {
    let conn = lock(db)?;
    let existing = require_note(&conn, id)?;

    let title = p.title.map(|value| value.trim().to_string());
    let title = title.unwrap_or(existing.title);
    let body = p.body.unwrap_or(existing.body);
    if title.is_empty() && body.trim().is_empty() {
        return Err(AppError::InvalidArgument(
            "a note needs a title or a body".into(),
        ));
    }
    let template = p.template.unwrap_or(existing.template);
    let pinned = p.pinned.unwrap_or(existing.pinned);

    conn.execute(
        "UPDATE notes SET title = ?2, body = ?3, template = ?4, pinned = ?5, \
         updated_at = datetime('now') WHERE id = ?1",
        params![id, title, body, template, i64::from(pinned)],
    )?;
    rebuild_links(&conn, id, &body)?;
    require_note(&conn, id)
}

/// Reads one note (feature 518).
///
/// # Errors
/// [`AppError::NotFound`] for a note that does not exist.
pub fn get(db: &Database, id: &str) -> AppResult<Note> {
    let conn = lock(db)?;
    require_note(&conn, id)
}

/// Deletes a note and the links that pointed out of it (feature 518).
///
/// The links *into* the note are not touched: they belong to the notes that
/// hold them, and a note that linked here still links here after the target
/// is gone. The reader's `[[Target]]` text is untouched for the same reason.
///
/// # Errors
/// [`AppError::NotFound`] for a note that does not exist.
pub fn delete(db: &Database, id: &str) -> AppResult<()> {
    let conn = lock(db)?;
    let changed = conn.execute("DELETE FROM notes WHERE id = ?1", params![id])?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("note {id}")));
    }
    // The foreign key cascades this, but the pragma is a connection setting
    // and a database opened without it would keep the rows.
    conn.execute("DELETE FROM note_links WHERE source_id = ?1", params![id])?;
    Ok(())
}

/// Lists the notes (features 518, 522).
///
/// Pinned notes lead, then the newest first. The tie-break is the row's
/// insertion order, so two notes written inside the same clock second still
/// come back in the order they were written rather than in an arbitrary one.
///
/// # Errors
/// [`AppError::Database`] when the query fails.
pub fn list(db: &Database, p: ListNotesParams) -> AppResult<Vec<Note>> {
    let conn = lock(db)?;

    let mut sql = format!("SELECT {NOTE_COLUMNS} FROM notes");
    let mut clauses: Vec<String> = Vec::new();
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    if let Some(document_id) = p.document_id.as_deref().filter(|id| !id.is_empty()) {
        clauses.push(format!("document_id = ?{}", args.len() + 1));
        args.push(Box::new(document_id.to_string()));
    }
    match p.pinned {
        Some(true) => clauses.push("pinned = 1".into()),
        Some(false) => clauses.push("pinned = 0".into()),
        None => {}
    }
    if let Some(query) = p.query.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
        let pattern = format!("%{}%", escape_like(query));
        clauses.push(format!(
            "(title LIKE ?{a} ESCAPE '\\' OR body LIKE ?{a} ESCAPE '\\')",
            a = args.len() + 1
        ));
        args.push(Box::new(pattern));
    }

    if !clauses.is_empty() {
        sql.push_str(" WHERE ");
        sql.push_str(&clauses.join(" AND "));
    }
    sql.push_str(" ORDER BY pinned DESC, updated_at DESC, rowid DESC");

    let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(refs.as_slice(), map_note)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Neutralises LIKE wildcards so a reader's search string is matched
/// literally instead of being interpreted as a pattern.
fn escape_like(input: &str) -> String {
    input
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

/// Rebuilds a note's outgoing links from its body.
///
/// The index is derived, so it is replaced wholesale rather than merged: a
/// link the reader deleted from the body must disappear from the index too.
fn rebuild_links(conn: &Connection, note_id: &str, body: &str) -> AppResult<()> {
    conn.execute(
        "DELETE FROM note_links WHERE source_id = ?1",
        params![note_id],
    )?;
    for target in wiki_link_titles(body) {
        conn.execute(
            "INSERT OR IGNORE INTO note_links (source_id, target_title) VALUES (?1, ?2)",
            params![note_id, target],
        )?;
    }
    Ok(())
}

/// Resolves a link target by title.
///
/// A title that names no note is *unresolved*, not missing: the reader wrote
/// a link to a note they have not written yet, and the panel shows that.
fn resolve_target(conn: &Connection, title: &str) -> AppResult<LinkTarget> {
    let found: Option<String> = conn
        .query_row(
            "SELECT id FROM notes WHERE title = ?1 ORDER BY rowid LIMIT 1",
            params![title],
            |row| row.get(0),
        )
        .optional()?;
    Ok(match found {
        Some(id) => LinkTarget::Note { id },
        None => LinkTarget::Unresolved {
            title: title.to_string(),
        },
    })
}

/// The notes whose bodies link to this note (feature 519).
///
/// # Errors
/// [`AppError::NotFound`] for a note that does not exist.
pub fn backlinks(db: &Database, note_id: &str) -> AppResult<Vec<NoteLink>> {
    let conn = lock(db)?;
    let note = require_note(&conn, note_id)?;

    let mut stmt = conn.prepare(
        "SELECT l.source_id, n.title FROM note_links l \
         JOIN notes n ON n.id = l.source_id \
         WHERE l.target_title = ?1 \
         ORDER BY n.updated_at DESC, n.rowid DESC",
    )?;
    let rows = stmt.query_map(params![note.title], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;

    let mut links = Vec::new();
    for row in rows {
        let (source_id, source_title) = row?;
        links.push(NoteLink {
            source_id,
            source_title,
            target: LinkTarget::Note {
                id: note.id.clone(),
            },
        });
    }
    Ok(links)
}

/// The notes this note links to (feature 519).
///
/// # Errors
/// [`AppError::NotFound`] for a note that does not exist.
pub fn outgoing_links(db: &Database, note_id: &str) -> AppResult<Vec<NoteLink>> {
    let conn = lock(db)?;
    let note = require_note(&conn, note_id)?;

    let mut stmt = conn.prepare(
        "SELECT target_title FROM note_links WHERE source_id = ?1 ORDER BY target_title ASC",
    )?;
    let rows = stmt.query_map(params![note.id], |row| row.get::<_, String>(0))?;

    let mut links = Vec::new();
    for row in rows {
        let title = row?;
        links.push(NoteLink {
            source_id: note.id.clone(),
            source_title: note.title.clone(),
            target: resolve_target(&conn, &title)?,
        });
    }
    Ok(links)
}

/// Every note and every link between them (feature 530).
///
/// # Errors
/// [`AppError::Database`] when the query fails.
pub fn graph(db: &Database) -> AppResult<NoteGraph> {
    let conn = lock(db)?;

    let mut stmt = conn.prepare(&format!(
        "SELECT {NOTE_COLUMNS} FROM notes ORDER BY pinned DESC, updated_at DESC, rowid DESC"
    ))?;
    let nodes = stmt
        .query_map([], map_note)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let titles: HashMap<String, String> = nodes
        .iter()
        .map(|node| (node.id.clone(), node.title.clone()))
        .collect();

    let mut stmt = conn.prepare(
        "SELECT source_id, target_title FROM note_links ORDER BY source_id ASC, target_title ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;

    let mut edges = Vec::new();
    for row in rows {
        let (source_id, target_title) = row?;
        let source_title = titles.get(&source_id).cloned().unwrap_or_default();
        edges.push(NoteLink {
            source_id,
            source_title,
            target: resolve_target(&conn, &target_title)?,
        });
    }

    Ok(NoteGraph { nodes, edges })
}

/// How many words a note's body holds (feature 525).
///
/// The body only: the title is a title, and a reader counting the words they
/// wrote is counting the prose.
///
/// # Errors
/// [`AppError::NotFound`] for a note that does not exist.
pub fn word_count(db: &Database, id: &str) -> AppResult<usize> {
    let conn = lock(db)?;
    let note = require_note(&conn, id)?;
    Ok(count_words(&note.body))
}

/// The note for a date, created the first time it is asked for (feature 521).
///
/// The same date always returns the same note, so the "daily note" is a place
/// the reader returns to rather than a way of making a new note every
/// morning.
///
/// # Errors
/// [`AppError::InvalidArgument`] when the date is not `YYYY-MM-DD`.
pub fn daily_note(db: &Database, date: &str) -> AppResult<Note> {
    let date = date.trim();
    if !is_iso_date(date) {
        return Err(AppError::InvalidArgument(format!(
            "a daily note needs a YYYY-MM-DD date, got {date:?}"
        )));
    }

    let conn = lock(db)?;
    let existing = conn
        .query_row(
            &format!(
                "SELECT {NOTE_COLUMNS} FROM notes \
                 WHERE title = ?1 AND template = 'daily' ORDER BY rowid LIMIT 1"
            ),
            params![date],
            map_note,
        )
        .optional()?;
    if let Some(note) = existing {
        return Ok(note);
    }

    let template = TEMPLATES
        .iter()
        .find(|template| template.id == "daily")
        .ok_or_else(|| AppError::Other("the daily template is missing".into()))?;
    let id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO notes (id, title, body, template) VALUES (?1, ?2, ?3, 'daily')",
        params![id, date, template.body],
    )?;
    rebuild_links(&conn, &id, template.body)?;
    require_note(&conn, &id)
}

/// Whether a string is a `YYYY-MM-DD` date.
fn is_iso_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes[..4].iter().all(u8::is_ascii_digit)
        && bytes[5..7].iter().all(u8::is_ascii_digit)
        && bytes[8..10].iter().all(u8::is_ascii_digit)
}

/// The notes an export covers, in the order the caller asked for.
///
/// A note that has been deleted between the list and the export is skipped
/// rather than fatal: an export of "everything I had" should not fail because
/// one note went away in the meantime.
fn notes_for_export(db: &Database, ids: &[String]) -> AppResult<Vec<Note>> {
    let conn = lock(db)?;
    let mut notes = Vec::new();
    for id in ids {
        if let Some(note) = read_note(&conn, id)? {
            notes.push(note);
        }
    }
    Ok(notes)
}

/// The heading an export gives a note without a title.
fn export_title(note: &Note) -> &str {
    if note.title.is_empty() {
        "Untitled"
    } else {
        note.title.as_str()
    }
}

/// Exports the notes as one Markdown document (feature 526).
///
/// Each note is a heading and its body verbatim, and the notes are separated
/// by a horizontal rule.
///
/// # Errors
/// [`AppError::Database`] when the query fails.
pub fn export_markdown(db: &Database, ids: &[String]) -> AppResult<String> {
    let notes = notes_for_export(db, ids)?;
    let blocks: Vec<String> = notes
        .iter()
        .map(|note| format!("# {}\n\n{}", export_title(note), note.body))
        .collect();
    Ok(blocks.join("\n\n---\n\n"))
}

/// Exports the notes as one plain-text document (feature 526).
///
/// # Errors
/// [`AppError::Database`] when the query fails.
pub fn export_text(db: &Database, ids: &[String]) -> AppResult<String> {
    let notes = notes_for_export(db, ids)?;
    let blocks: Vec<String> = notes
        .iter()
        .map(|note| format!("{}\n\n{}", export_title(note), note.body))
        .collect();
    Ok(blocks.join("\n\n---\n\n"))
}

/// Exports the notes as one HTML document (feature 526).
///
/// The body is rendered from Markdown, the same way the preview renders it.
///
/// # Errors
/// [`AppError::Database`] when the query fails.
pub fn export_html(db: &Database, ids: &[String]) -> AppResult<String> {
    let notes = notes_for_export(db, ids)?;
    let blocks: Vec<String> = notes
        .iter()
        .map(|note| {
            format!(
                "<section class=\"note\"><h1>{}</h1>{}</section>",
                escape_html(export_title(note)),
                markdown_to_html(&note.body)
            )
        })
        .collect();
    Ok(blocks.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── fixture ──────────────────────────────────────────────────────────

    fn db() -> Database {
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
        create(db, params(title, body)).expect("note is created")
    }

    /// Pins a note's `updated_at`, so the newest-first mandate is observable
    /// rather than resting on same-second ties.
    fn pin_updated(db: &Database, id: &str, updated_at: &str) {
        db.conn()
            .lock()
            .unwrap()
            .execute(
                "UPDATE notes SET updated_at = ?1 WHERE id = ?2",
                params![updated_at, id],
            )
            .expect("updated_at is pinned");
    }

    /// The titles a note links to, read back from the index.
    fn indexed_targets(db: &Database, id: &str) -> Vec<String> {
        let conn = db.conn().lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT target_title FROM note_links WHERE source_id = ?1 ORDER BY target_title",
            )
            .expect("statement prepares");
        let rows = stmt
            .query_map(params![id], |row| row.get::<_, String>(0))
            .expect("query runs");
        rows.map(|row| row.expect("row reads")).collect()
    }

    // ── creating ─────────────────────────────────────────────────────────

    #[test]
    fn a_note_round_trips_with_its_defaults() {
        let db = db();
        let note = saved(&db, "Elegant", "Some prose");

        assert_eq!(note.title, "Elegant");
        assert_eq!(note.body, "Some prose");
        assert_eq!(note.document_id, None);
        assert_eq!(note.page_number, None);
        assert_eq!(note.template, "");
        assert!(!note.pinned);
        assert!(!note.created_at.is_empty());
        assert!(!note.updated_at.is_empty());
    }

    #[test]
    fn a_note_needs_a_title_or_a_body() {
        let db = db();
        let err = create(&db, params("   ", "  ")).unwrap_err().to_string();
        assert!(err.starts_with("Invalid argument: "));

        // A body alone is a note.
        let body_only = create(&db, params("", "just prose")).expect("a body is enough");
        assert_eq!(body_only.title, "");
        assert_eq!(body_only.body, "just prose");
    }

    #[test]
    fn a_note_keeps_its_body_verbatim() {
        let db = db();
        let body = "# Heading\n\n- [ ] a task\n\nSome **bold** text with [[A Link]].";
        let note = saved(&db, "Verbatim", body);

        assert_eq!(note.body, body, "the body is stored exactly as typed");
    }

    #[test]
    fn a_note_is_filed_against_a_document_without_being_bound_to_it() {
        let db = db();
        let note = create(
            &db,
            CreateNoteParams {
                document_id: Some("no-such-document".into()),
                page_number: Some(12),
                ..params("Filed", "prose")
            },
        )
        .expect("a note can be filed against a document");

        assert_eq!(note.document_id.as_deref(), Some("no-such-document"));
        assert_eq!(note.page_number, Some(12));
    }

    // ── the link index ───────────────────────────────────────────────────

    #[test]
    fn links_are_indexed_from_the_body_and_the_body_keeps_its_text() {
        let db = db();
        let note = saved(&db, "Source", "See [[Other Note]] for more.");

        assert_eq!(indexed_targets(&db, &note.id), vec!["Other Note"]);
        assert!(
            note.body.contains("[[Other Note]]"),
            "the reader's literal text survives"
        );
    }

    #[test]
    fn a_link_with_an_alias_is_indexed_by_its_target() {
        let db = db();
        let note = saved(&db, "Source", "See [[Real Target|the alias]].");

        assert_eq!(indexed_targets(&db, &note.id), vec!["Real Target"]);
    }

    #[test]
    fn a_nested_bracket_is_not_a_link() {
        let db = db();
        let note = saved(&db, "Source", "See [[Outer [inner] title]] for more.");

        assert!(indexed_targets(&db, &note.id).is_empty());
    }

    #[test]
    fn changing_the_body_rebuilds_the_index() {
        let db = db();
        let note = saved(&db, "Source", "See [[First Note]].");
        assert_eq!(indexed_targets(&db, &note.id), vec!["First Note"]);

        update(
            &db,
            &note.id,
            UpdateNoteParams {
                body: Some("See [[Second Note]] instead.".into()),
                ..UpdateNoteParams::default()
            },
        )
        .expect("the edit succeeds");

        assert_eq!(
            indexed_targets(&db, &note.id),
            vec!["Second Note"],
            "the old link is gone and the new one is indexed"
        );
    }

    #[test]
    fn editing_only_the_title_leaves_the_index_alone() {
        let db = db();
        let note = saved(&db, "Source", "See [[First Note]].");

        update(
            &db,
            &note.id,
            UpdateNoteParams {
                title: Some("Renamed".into()),
                ..UpdateNoteParams::default()
            },
        )
        .expect("the edit succeeds");

        assert_eq!(indexed_targets(&db, &note.id), vec!["First Note"]);
    }

    // ── reading ──────────────────────────────────────────────────────────

    #[test]
    fn a_missing_note_is_reported_as_not_found() {
        let db = db();
        let err = get(&db, "no-such-note").unwrap_err().to_string();
        assert!(err.starts_with("Not found: "));
    }

    #[test]
    fn deleting_a_note_deletes_the_links_that_pointed_out_of_it() {
        let db = db();
        let source = saved(&db, "Source", "See [[Target Note]].");
        let target = saved(&db, "Target Note", "prose");

        delete(&db, &source.id).expect("the note is deleted");

        assert!(indexed_targets(&db, &source.id).is_empty());
        assert!(
            get(&db, &target.id).is_ok(),
            "the note that was linked *to* survives"
        );
    }

    #[test]
    fn deleting_a_missing_note_is_reported_as_not_found() {
        let db = db();
        let err = delete(&db, "no-such-note").unwrap_err().to_string();
        assert!(err.starts_with("Not found: "));
    }

    // ── the list ─────────────────────────────────────────────────────────

    #[test]
    fn the_list_is_pinned_first_then_the_newest() {
        let db = db();
        let older = saved(&db, "older", "prose");
        let newer = saved(&db, "newer", "prose");
        let pinned = saved(&db, "pinned", "prose");
        pin_updated(&db, &older.id, "2020-01-01 10:00:00");
        pin_updated(&db, &newer.id, "2021-01-01 10:00:00");
        pin_updated(&db, &pinned.id, "2019-01-01 10:00:00");
        update(
            &db,
            &pinned.id,
            UpdateNoteParams {
                pinned: Some(true),
                ..UpdateNoteParams::default()
            },
        )
        .expect("the pin is set");

        let titles: Vec<String> = list(&db, ListNotesParams::default())
            .unwrap()
            .into_iter()
            .map(|note| note.title)
            .collect();

        assert_eq!(
            titles,
            vec!["pinned", "newer", "older"],
            "pinned leads, then the newest first"
        );
    }

    #[test]
    fn the_list_filters_by_document_and_by_pin() {
        let db = db();
        let filed = create(
            &db,
            CreateNoteParams {
                document_id: Some("d1".into()),
                ..params("filed", "prose")
            },
        )
        .expect("the note is created");
        let loose = saved(&db, "loose", "prose");
        update(
            &db,
            &loose.id,
            UpdateNoteParams {
                pinned: Some(true),
                ..UpdateNoteParams::default()
            },
        )
        .expect("the pin is set");

        let titles = |params: ListNotesParams| -> Vec<String> {
            list(&db, params)
                .unwrap()
                .into_iter()
                .map(|note| note.title)
                .collect()
        };

        assert_eq!(
            titles(ListNotesParams {
                document_id: Some("d1".into()),
                ..ListNotesParams::default()
            }),
            vec!["filed"]
        );
        assert_eq!(
            titles(ListNotesParams {
                pinned: Some(true),
                ..ListNotesParams::default()
            }),
            vec!["loose"]
        );
        assert_eq!(
            titles(ListNotesParams {
                pinned: Some(false),
                ..ListNotesParams::default()
            }),
            vec!["filed"]
        );
        assert_eq!(filed.title, "filed");
    }

    #[test]
    fn the_list_searches_the_title_and_the_body() {
        let db = db();
        saved(&db, "Elegant", "a graceful solution");
        saved(&db, "Plain", "an elegant proof");

        let found = list(
            &db,
            ListNotesParams {
                query: Some("elegant".into()),
                ..ListNotesParams::default()
            },
        )
        .unwrap();
        let titles: Vec<String> = found.into_iter().map(|note| note.title).collect();

        assert_eq!(titles.len(), 2, "the title and the body are both searched");
    }

    #[test]
    fn a_search_wildcard_is_matched_literally() {
        let db = db();
        saved(&db, "Hundred", "100% done");
        saved(&db, "Other", "nothing like it");

        let found = list(
            &db,
            ListNotesParams {
                query: Some("100%".into()),
                ..ListNotesParams::default()
            },
        )
        .unwrap();
        let titles: Vec<String> = found.into_iter().map(|note| note.title).collect();

        assert_eq!(
            titles,
            vec!["Hundred"],
            "a percent sign is a character, not a wildcard"
        );
    }

    // ── links ────────────────────────────────────────────────────────────

    #[test]
    fn backlinks_are_the_notes_that_link_here() {
        let db = db();
        let target = saved(&db, "Target Note", "the thing they link to");
        let source = saved(&db, "Source", "See [[Target Note]].");

        let links = backlinks(&db, &target.id).unwrap();

        assert_eq!(links.len(), 1);
        assert_eq!(links[0].source_id, source.id);
        assert_eq!(links[0].source_title, "Source");
        assert_eq!(
            links[0].target,
            LinkTarget::Note {
                id: target.id.clone()
            }
        );
    }

    #[test]
    fn an_unresolved_link_is_still_a_link() {
        let db = db();
        let source = saved(&db, "Source", "See [[Not Written Yet]].");

        let links = outgoing_links(&db, &source.id).unwrap();

        assert_eq!(links.len(), 1);
        assert_eq!(
            links[0].target,
            LinkTarget::Unresolved {
                title: "Not Written Yet".into()
            }
        );
    }

    #[test]
    fn outgoing_links_resolve_to_the_note_with_that_title() {
        let db = db();
        let target = saved(&db, "Real Target", "prose");
        let source = saved(&db, "Source", "See [[Real Target]].");

        let links = outgoing_links(&db, &source.id).unwrap();

        assert_eq!(links.len(), 1);
        assert_eq!(
            links[0].target,
            LinkTarget::Note {
                id: target.id.clone()
            }
        );
    }

    #[test]
    fn links_for_a_missing_note_are_reported_as_not_found() {
        let db = db();
        assert!(backlinks(&db, "no-such-note")
            .unwrap_err()
            .to_string()
            .starts_with("Not found: "));
        assert!(outgoing_links(&db, "no-such-note")
            .unwrap_err()
            .to_string()
            .starts_with("Not found: "));
    }

    // ── the graph ────────────────────────────────────────────────────────

    #[test]
    fn the_graph_has_a_node_for_every_note_and_an_edge_for_every_link() {
        let db = db();
        let target = saved(&db, "Target Note", "prose");
        let source = saved(&db, "Source", "See [[Target Note]].");
        saved(&db, "Unrelated", "no links here");

        let graph = graph(&db).unwrap();

        assert_eq!(graph.nodes.len(), 3, "every note is a node");
        assert_eq!(graph.edges.len(), 1, "every link is an edge");
        assert_eq!(graph.edges[0].source_id, source.id);
        assert_eq!(
            graph.edges[0].target,
            LinkTarget::Note {
                id: target.id.clone()
            }
        );
    }

    // ── words ────────────────────────────────────────────────────────────

    #[test]
    fn the_word_count_counts_the_body() {
        let db = db();
        let note = saved(&db, "Counted", "one two three four");

        assert_eq!(word_count(&db, &note.id).unwrap(), 4);
    }

    #[test]
    fn the_word_count_does_not_count_emoji_and_does_count_accents() {
        let db = db();
        let note = saved(&db, "Counted", "hello 🎉 café");

        assert_eq!(word_count(&db, &note.id).unwrap(), 2);
    }

    // ── the daily note ───────────────────────────────────────────────────

    #[test]
    fn the_daily_note_is_the_same_note_twice() {
        let db = db();
        let first = daily_note(&db, "2026-01-01").expect("the daily note is created");
        let second = daily_note(&db, "2026-01-01").expect("the daily note is found");

        assert_eq!(first.id, second.id, "the same date is the same note");
        assert_eq!(first.title, "2026-01-01");
        assert_eq!(first.template, "daily");
        assert_eq!(
            list(&db, ListNotesParams::default()).unwrap().len(),
            1,
            "asking twice does not make a second note"
        );
    }

    #[test]
    fn a_daily_note_needs_a_real_date() {
        let db = db();
        for bad in ["", "2026-1-1", "yesterday", "2026-01-01 10:00"] {
            let err = daily_note(&db, bad).unwrap_err().to_string();
            assert!(
                err.starts_with("Invalid argument: "),
                "date {bad:?} must be rejected, got: {err}"
            );
        }
    }

    // ── templates ────────────────────────────────────────────────────────

    #[test]
    fn the_catalogue_offers_meeting_study_summary_and_daily() {
        let ids: Vec<&str> = TEMPLATES.iter().map(|template| template.id).collect();

        assert_eq!(ids, vec!["meeting", "study", "summary", "daily"]);
        for template in TEMPLATES {
            assert!(!template.label.is_empty(), "{} has a label", template.id);
            assert!(
                !template.body.is_empty(),
                "{} has a body skeleton",
                template.id
            );
        }
    }

    // ── export ───────────────────────────────────────────────────────────

    #[test]
    fn the_markdown_export_is_one_document_with_a_heading_per_note() {
        let db = db();
        let first = saved(&db, "First", "the first body");
        let second = saved(&db, "Second", "the second body");

        let markdown = export_markdown(&db, &[first.id.clone(), second.id.clone()]).unwrap();

        assert_eq!(
            markdown,
            "# First\n\nthe first body\n\n---\n\n# Second\n\nthe second body"
        );
    }

    #[test]
    fn the_text_export_keeps_the_body_verbatim() {
        let db = db();
        let note = saved(&db, "First", "the first body");

        let text = export_text(&db, std::slice::from_ref(&note.id)).unwrap();

        assert_eq!(text, "First\n\nthe first body");
    }

    #[test]
    fn the_html_export_renders_the_body_and_escapes_it() {
        let db = db();
        let note = saved(&db, "First", "# Heading\n\n<script>alert(1)</script>");

        let html = export_html(&db, std::slice::from_ref(&note.id)).unwrap();

        assert!(html.contains("<h1>Heading</h1>"));
        assert!(!html.contains("<script>"));
        assert!(html.contains("&lt;script&gt;"));
    }

    #[test]
    fn an_export_skips_a_note_that_is_gone() {
        let db = db();
        let note = saved(&db, "First", "the first body");

        let markdown = export_markdown(&db, &[note.id.clone(), "no-such-note".into()]).unwrap();

        assert_eq!(markdown, "# First\n\nthe first body");
    }
}

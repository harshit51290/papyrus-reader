//! The organiser — the rules, the templates, the archives and the tools that
//! keep the library tidy (features 210, 221, 222, 228, 229, 230, 231, 232, 235,
//! 236, 237, 238, 248, 249, 250).
//!
//! # What this module owns
//!
//! Everything a reader does to their library *as a collection of files* rather
//! than as a reading session: the rules that file books away, the filename
//! templates, the reading order of a series, the cache, the integrity check,
//! the export, the backup archive, the archives of PDFs, the links between
//! documents, the notes on a document, the checksums and the import queue.
//!
//! # The three rules that shape it
//!
//! 1. **A rule's effect is a proposal until it is applied.** [`apply_rules`]
//!    answers "what would happen"; [`apply_effects`] is a separate act. A rule
//!    that would move a document into the collection it is already in proposes
//!    *nothing*, so the proposal list is never a list of no-ops.
//! 2. **A template is a template, not a format string.** The placeholders are
//!    a closed set, and a field that is missing renders as an empty string
//!    rather than as the placeholder: a filename that says `{author}` is a bug
//!    the reader would have to notice.
//! 3. **A destructive action is checked before it acts.** [`restore_archive`]
//!    with `confirmed` false changes nothing and says so; the archive is
//!    integrity-checked before it is allowed to replace the live database.
//!
//! # Where the state lives
//!
//! No migration: the rules, the templates, the document notes, the document
//! links and the series orders are all derived data, and they live in the
//! `settings` table as JSON under the `organise.` prefix. The documents, the
//! collections and the tags come from the tables the library service owns, and
//! the cache comes from the cache directory and the `audio_chunks` table.
//!
//! # The zip container
//!
//! The archive format is written and read here, by hand. A zip file is a
//! documented container: a local header and its data per entry, a central
//! directory, and an end-of-central-directory record. Entries are *stored*
//! (method 0) when written, and both stored and deflated (method 8) entries
//! are read — the deflate decoder is [`inflate`], which implements RFC 1951.

use std::collections::{BTreeMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use rusqlite::backup::Backup as SqliteBackup;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::database::models::Document;
use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::{import, library, settings, system};

// ===========================================================================
// The data shapes
// ===========================================================================

/// The condition a rule matches on.
///
/// A union, not a string with a prefix. "The rule whose match is
/// `NameContains("draft")`" is a question with an answer; "the rule whose match
/// is the text `name:draft`" is a question about spelling.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
pub enum RuleMatch {
    /// The document's **file name** contains this text, case-insensitively.
    NameContains(String),
    /// The document's author is exactly this, case-insensitively.
    AuthorIs(String),
    /// The document carries a tag with this name, case-insensitively.
    HasTag(String),
    /// The document was added to the library before this year.
    YearBefore(i64),
    /// The document was added to the library after this year.
    YearAfter(i64),
    /// The document's rating is at least this many stars.
    RatingAtLeast(i64),
}

impl RuleMatch {
    /// The rule as the reader reads it.
    ///
    /// Derived rather than stored, so a rule cannot say one thing and mean
    /// another.
    pub fn describe(&self) -> String {
        match self {
            RuleMatch::NameContains(needle) => format!("the name contains {needle:?}"),
            RuleMatch::AuthorIs(author) => format!("the author is {author:?}"),
            RuleMatch::HasTag(tag) => format!("it is tagged {tag:?}"),
            RuleMatch::YearBefore(year) => format!("it was added before {year}"),
            RuleMatch::YearAfter(year) => format!("it was added after {year}"),
            RuleMatch::RatingAtLeast(stars) => format!("it is rated {stars} stars or more"),
        }
    }
}

/// A rule: a condition and a consequence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrganiseRule {
    /// The rule's own id, so a proposal can name the rule that made it.
    pub id: String,
    /// The name the reader gave the rule.
    pub name: String,
    /// The condition. Serialised as `match`, which is a Rust keyword.
    #[serde(rename = "match")]
    pub rule_match: RuleMatch,
    /// The collection the rule files matching documents into.
    ///
    /// A collection id or a collection name; a name that no collection
    /// answers to is a rule that matches nothing.
    pub move_to: String,
    /// Whether the rule is in force.
    pub enabled: bool,
}

/// What one rule would do to one document.
///
/// A *proposal*, not a change. The panel shows these before anything moves.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RuleEffect {
    /// The document that would move.
    pub document_id: String,
    /// The collection it is in now, when it is in exactly one.
    ///
    /// `None` when it is in none — and also when it is in several, because one
    /// id cannot name several collections.
    pub from_collection: Option<String>,
    /// The collection it would end up in.
    pub to_collection: String,
    /// The rule that proposed the move.
    pub rule_id: String,
}

/// A filename template: an id and a pattern.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FilenameTemplate {
    /// The template's own id.
    pub id: String,
    /// The pattern, with `{author}`-style placeholders.
    pub pattern: String,
}

/// The fields a template can fill in.
pub type FilenameFields = BTreeMap<String, String>;

/// One book in a series, and where it goes in the reading order.
///
/// The position is explicit, because "book two of a series" is not derivable
/// from a title reliably: `Dune: Messiah` and `Children of Dune` are books two
/// and three, and only one of them says so.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SeriesEntry {
    /// The document.
    pub document_id: String,
    /// Its place in the reading order, counting from 1.
    pub position: i64,
    /// The volume marker the title carried, when it carried one.
    pub volume: Option<String>,
}

/// A series and the books in it, in the order they should be read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Series {
    /// The series' name.
    pub name: String,
    /// Its books, in reading order.
    pub entries: Vec<SeriesEntry>,
}

/// The digest of a file, and what it matched.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChecksumResult {
    /// The SHA-256 of the file, in lowercase hex.
    pub sha256: String,
    /// Whether the library already holds a file with this digest.
    pub known: bool,
    /// The document that holds it, when it is known.
    pub document_id: Option<String>,
}

/// Where an import job has got to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ImportState {
    /// Waiting to be run.
    Queued,
    /// Being read from disk.
    Reading,
    /// Being written into the library.
    Importing,
    /// Finished.
    Done,
    /// It could not be imported, and this is why.
    Failed {
        /// The reason, in words the reader can be shown.
        reason: String,
    },
    /// A *different* file is already at this path.
    ///
    /// A conflict is a state, not a crash, and it names the file that is
    /// already there so the reader can decide what to do about it.
    Conflict {
        /// The path the library already has a file at.
        existing_path: String,
    },
}

/// One entry in the import queue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportJob {
    /// The job's own id.
    pub id: String,
    /// The file being imported.
    pub path: String,
    /// Where it has got to.
    pub state: ImportState,
    /// How big the file is, in bytes.
    pub bytes: u64,
}

/// One document, as the export carries it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DocumentRow {
    pub id: String,
    pub title: String,
    pub author: String,
    pub path: String,
    pub hash: String,
    pub pages: i64,
    pub file_size: i64,
    pub created_at: String,
    pub updated_at: String,
    pub last_read_at: Option<String>,
    pub progress: f64,
    pub current_page: i64,
    pub rating: i64,
    pub read_status: String,
    pub favorite: bool,
    pub subject: String,
    pub keywords: String,
}

/// One collection, as the export carries it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CollectionRow {
    pub id: String,
    pub name: String,
    pub description: String,
    pub color: String,
    pub icon: String,
    pub parent_id: Option<String>,
    pub sort_order: i64,
}

/// One tag, as the export carries it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagRow {
    pub id: String,
    pub name: String,
    pub color: String,
}

/// The library, in a shape the app can read back.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DatabaseExport {
    pub documents: Vec<DocumentRow>,
    pub collections: Vec<CollectionRow>,
    pub tags: Vec<TagRow>,
}

/// The formats a database export can be written in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    /// The whole export as one JSON document.
    Json,
    /// The whole export as comma-separated values.
    Csv,
}

impl ExportFormat {
    /// The exact token this format is requested by.
    pub fn token(self) -> &'static str {
        match self {
            ExportFormat::Json => "json",
            ExportFormat::Csv => "csv",
        }
    }

    /// Parses the token this format is requested by.
    ///
    /// # Errors
    /// [`AppError::InvalidArgument`] for any other token.
    pub fn parse(text: &str) -> AppResult<Self> {
        match text.trim() {
            "json" => Ok(ExportFormat::Json),
            "csv" => Ok(ExportFormat::Csv),
            other => Err(AppError::InvalidArgument(format!(
                "unknown export format {other:?}; expected json or csv"
            ))),
        }
    }
}

/// What the integrity check found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IntegrityReport {
    /// Whether the database is sound.
    pub ok: bool,
    /// What SQLite's own `integrity_check` said, one line per problem.
    pub problems: Vec<String>,
    /// What SQLite's own `foreign_key_check` said, one line per problem.
    pub foreign_key_problems: Vec<String>,
}

/// What the app is caching, and how much of it there is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CacheStatus {
    /// Bytes in the cache directory.
    pub cache_bytes: u64,
    /// How many files are in the cache directory.
    pub cache_files: u64,
    /// Bytes of cached narration audio, held in the database.
    pub audio_bytes: u64,
    /// How many cached narration chunks there are.
    pub audio_chunks: u64,
    /// Bytes the database occupies on disk, when it could be measured.
    pub database_bytes: Option<u64>,
    /// Bytes the search index occupies, when it could be measured.
    pub index_bytes: Option<u64>,
}

/// What a backup archive holds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackupReport {
    /// Where the archive was written.
    pub path: String,
    /// How big it is, in bytes.
    pub bytes: u64,
    /// How many documents it carries.
    pub documents: u64,
    /// When it was taken.
    pub created_at: String,
}

/// What a restore did, or did not do.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RestoreReport {
    /// Whether the database was replaced.
    pub applied: bool,
    /// How many documents the archive carried.
    pub documents: u64,
    /// Why it was not applied, when it was not.
    pub reason: String,
}

/// One file inside an archive.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArchiveEntry {
    /// The name inside the archive.
    pub name: String,
    /// How big the file is, in bytes, once expanded.
    pub size: u64,
    /// How many bytes it takes in the archive.
    pub compressed_size: u64,
    /// Whether the entry is a directory.
    pub is_directory: bool,
    /// How it is stored: 0 is stored, 8 is deflated.
    pub method: u16,
}

// ===========================================================================
// The settings-backed state
// ===========================================================================

/// Where the rules live in the settings table.
const RULES_KEY: &str = "organise.rules";
/// Where the filename templates live.
const TEMPLATES_KEY: &str = "organise.templates";
/// Where the document notes live.
const NOTES_KEY: &str = "organise.notes";
/// Where the document links live.
const LINKS_KEY: &str = "organise.links";
/// Where the series reading orders live.
const SERIES_KEY: &str = "organise.series";

/// Reads a JSON setting, treating an absent one as the default.
///
/// A missing key is normal on a fresh install, so it is the default rather
/// than an error. A *corrupt* value is an error: silently replacing it would
/// throw away the reader's rules.
fn read_json<T>(db: &Database, key: &str) -> AppResult<T>
where
    T: serde::de::DeserializeOwned + Default,
{
    let raw = settings::get(db, key)?.map(|s| s.value).unwrap_or_default();
    if raw.trim().is_empty() {
        return Ok(T::default());
    }
    Ok(serde_json::from_str(&raw)?)
}

/// Writes a JSON setting.
fn write_json<T: Serialize>(db: &Database, key: &str, value: &T) -> AppResult<()> {
    settings::set_json(db, key, value)
}

// ===========================================================================
// Path validation
// ===========================================================================

/// The directories a caller-supplied path may live in.
///
/// The app's own data directory, and the reader's home directory: the two
/// places a desktop app may write without being asked twice. A path outside
/// them is refused *by name*, because a path the reader did not name is a path
/// the app has no business touching.
pub fn allowed_roots(data_dir: &Path) -> Vec<PathBuf> {
    let mut roots = vec![data_dir.to_path_buf()];
    if let Some(home) = dirs::home_dir() {
        roots.push(home);
    }
    roots
}

/// Checks that a path is inside one of the directories the app may write to.
///
/// # Errors
/// [`AppError::InvalidArgument`] naming the path that was refused.
pub fn ensure_in_allowed_roots(path: &Path, roots: &[PathBuf]) -> AppResult<()> {
    let candidate = canonical_nearest(absolute_path(path)?);
    for root in roots {
        let root = canonical_nearest(absolute_path(root)?);
        if candidate.starts_with(&root) {
            return Ok(());
        }
    }
    Err(AppError::InvalidArgument(format!(
        "{} is not in a folder Papyrus may read or write",
        path.display()
    )))
}

/// Resolves symlinks for `path` if it exists, or for its nearest existing
/// ancestor so new-file targets cannot bypass root confinement through a symlink.
fn canonical_nearest(path: PathBuf) -> PathBuf {
    if let Ok(canon) = path.canonicalize() {
        return canon;
    }
    let mut missing: Vec<std::ffi::OsString> = Vec::new();
    let mut current = path.as_path();
    while !current.exists() {
        let Some(name) = current.file_name() else {
            return path;
        };
        missing.push(name.to_os_string());
        let Some(parent) = current.parent() else {
            return path;
        };
        current = parent;
    }
    let Ok(mut base) = current.canonicalize() else {
        return path;
    };
    for part in missing.into_iter().rev() {
        base.push(part);
    }
    base
}

fn is_drive_relative(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    bytes.len() >= 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && !matches!(bytes.get(2), Some(b'\\') | Some(b'/'))
}

/// A path with no `..`, backslashes, or drive-relative prefix, made absolute.
fn absolute_path(path: &Path) -> AppResult<PathBuf> {
    if path.as_os_str().is_empty() {
        return Err(AppError::InvalidArgument("the path is empty".into()));
    }
    let raw = path.to_string_lossy();
    if raw.contains('\0') {
        return Err(AppError::InvalidArgument(
            "the path contains a null byte".into(),
        ));
    }
    if raw.contains('\\') {
        return Err(AppError::InvalidArgument(format!(
            "the path {} contains a backslash, which is not allowed",
            path.display()
        )));
    }
    if is_drive_relative(&raw) {
        return Err(AppError::InvalidArgument(format!(
            "the path {} is drive-relative, which is not allowed",
            path.display()
        )));
    }
    if path
        .components()
        .any(|component| component == Component::ParentDir)
    {
        return Err(AppError::InvalidArgument(format!(
            "the path {} contains '..', which would leave the folder it was given",
            path.display()
        )));
    }
    if !path.is_absolute() {
        return Err(AppError::InvalidArgument(format!(
            "the path {} is not absolute",
            path.display()
        )));
    }
    Ok(path.to_path_buf())
}

/// A file that has to be there before it is read.
fn readable_file(path: &Path) -> AppResult<PathBuf> {
    let path = absolute_path(path)?;
    if !path.exists() {
        return Err(AppError::NotFound(path.display().to_string()));
    }
    if !path.is_file() {
        return Err(AppError::InvalidArgument(format!(
            "{} is not a file",
            path.display()
        )));
    }
    Ok(path)
}

/// A directory that may be written into.
fn writable_dir(path: &Path) -> AppResult<PathBuf> {
    let path = absolute_path(path)?;
    if path.exists() && !path.is_dir() {
        return Err(AppError::InvalidArgument(format!(
            "{} is not a folder",
            path.display()
        )));
    }
    Ok(path)
}

// ===========================================================================
// The rules
// ===========================================================================

/// The rules the reader has written.
pub fn rules(db: &Database) -> AppResult<Vec<OrganiseRule>> {
    read_json::<Vec<OrganiseRule>>(db, RULES_KEY)
}

/// Replaces the rules with these, and hands them back as they are now stored.
pub fn set_rules(db: &Database, new_rules: &[OrganiseRule]) -> AppResult<Vec<OrganiseRule>> {
    for rule in new_rules {
        if rule.id.trim().is_empty() {
            return Err(AppError::InvalidArgument("a rule needs an id".into()));
        }
        if rule.name.trim().is_empty() {
            return Err(AppError::InvalidArgument(
                "a rule needs a name the reader can recognise".into(),
            ));
        }
    }
    write_json(db, RULES_KEY, &new_rules)?;
    rules(db)
}

/// What the rules would do, if they were applied.
///
/// The proposals, and nothing else: this function does not move a single
/// document. A rule that would move a document into the collection it is
/// already in proposes **nothing**, so the list is never padded with no-ops.
pub fn apply_rules(db: &Database, rules: &[OrganiseRule]) -> AppResult<Vec<RuleEffect>> {
    let documents = live_documents(db)?;
    let mut effects: Vec<RuleEffect> = Vec::new();

    for rule in rules.iter().filter(|rule| rule.enabled) {
        let Some(target) = resolve_collection(db, &rule.move_to)? else {
            // A rule that points at a collection that is not there matches
            // nothing. It is not an error: the reader may have deleted the
            // collection and not yet fixed the rule.
            continue;
        };

        for document in &documents {
            if !matches_rule(db, rule, document)? {
                continue;
            }
            let current = collections_of(db, &document.id)?;
            if current.len() == 1 && current[0] == target {
                // Already filed exactly there: nothing to do.
                continue;
            }
            effects.push(RuleEffect {
                document_id: document.id.clone(),
                from_collection: if current.len() == 1 {
                    Some(current[0].clone())
                } else {
                    None
                },
                to_collection: target.clone(),
                rule_id: rule.id.clone(),
            });
        }
    }

    Ok(effects)
}

/// Applies the proposals, and reports how many documents actually moved.
///
/// Every effect is checked before the first one is applied, so a batch that
/// names a document or a collection that is not there changes nothing at all
/// rather than half-applying. A document named by two effects is moved once:
/// the first proposal wins, because moving it twice would put it in the last
/// collection rather than in the one the reader saw first.
pub fn apply_effects(db: &Database, effects: &[RuleEffect]) -> AppResult<usize> {
    for effect in effects {
        require_document(db, &effect.document_id)?;
        require_collection(db, &effect.to_collection)?;
    }

    let mut moved = 0usize;
    let mut handled: HashSet<&str> = HashSet::new();
    for effect in effects {
        if !handled.insert(effect.document_id.as_str()) {
            continue;
        }
        let current = collections_of(db, &effect.document_id)?;
        if current.len() == 1 && current[0] == effect.to_collection {
            continue;
        }
        library::move_to_collection(db, &effect.document_id, &effect.to_collection)?;
        moved += 1;
    }
    Ok(moved)
}

/// Whether a document answers to a rule's condition.
fn matches_rule(db: &Database, rule: &OrganiseRule, document: &Document) -> AppResult<bool> {
    Ok(match &rule.rule_match {
        RuleMatch::NameContains(needle) => {
            if needle.trim().is_empty() {
                return Ok(false);
            }
            let name = file_name_of(&document.path).to_lowercase();
            name.contains(&needle.trim().to_lowercase())
        }
        RuleMatch::AuthorIs(author) => {
            !author.trim().is_empty() && document.author.trim().eq_ignore_ascii_case(author.trim())
        }
        RuleMatch::HasTag(tag) => {
            if tag.trim().is_empty() {
                return Ok(false);
            }
            has_tag(db, &document.id, tag.trim())?
        }
        RuleMatch::YearBefore(year) => match year_of(&document.created_at) {
            Some(actual) => actual < *year,
            None => false,
        },
        RuleMatch::YearAfter(year) => match year_of(&document.created_at) {
            Some(actual) => actual > *year,
            None => false,
        },
        RuleMatch::RatingAtLeast(stars) => document.rating >= *stars,
    })
}

// ===========================================================================
// The filename template
// ===========================================================================

/// Renders a filename template.
///
/// A field that is missing renders as an **empty string**, not as the
/// placeholder: a file called `{author} - Dune` is a bug the reader has to
/// notice and fix, and a file called ` - Dune` is at least a filename.
pub fn render_filename(pattern: &str, fields: &FilenameFields) -> AppResult<String> {
    if pattern.trim().is_empty() {
        return Err(AppError::InvalidArgument(
            "a filename template needs a pattern".into(),
        ));
    }
    Ok(replace_placeholders(pattern, fields))
}

/// Replaces every `{name}` in the pattern with the field's value, or with
/// nothing when the field is not there.
fn replace_placeholders(pattern: &str, fields: &FilenameFields) -> String {
    let mut out = String::with_capacity(pattern.len());
    let mut rest = pattern;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let after = &rest[open + 1..];
        match after.find('}') {
            Some(close) => {
                let name = after[..close].trim();
                if let Some(value) = fields.get(name) {
                    out.push_str(value);
                }
                rest = &after[close + 1..];
            }
            None => {
                // An unclosed brace is text, not a placeholder.
                out.push('{');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// The filename templates the reader has written.
pub fn templates(db: &Database) -> AppResult<Vec<FilenameTemplate>> {
    read_json::<Vec<FilenameTemplate>>(db, TEMPLATES_KEY)
}

/// Replaces the templates with these, and hands them back as they are now
/// stored.
pub fn set_templates(
    db: &Database,
    new_templates: &[FilenameTemplate],
) -> AppResult<Vec<FilenameTemplate>> {
    for template in new_templates {
        if template.id.trim().is_empty() {
            return Err(AppError::InvalidArgument("a template needs an id".into()));
        }
        if template.pattern.trim().is_empty() {
            return Err(AppError::InvalidArgument(
                "a template needs a pattern to fill in".into(),
            ));
        }
    }
    write_json(db, TEMPLATES_KEY, &new_templates)?;
    templates(db)
}

// ===========================================================================
// The series reading order
// ===========================================================================

/// The books of a series, in the order they should be read.
///
/// The order is remembered: once it has been worked out, it is stored, so a
/// book whose title does not carry a volume marker still keeps its place. A
/// book that is added later joins the end, and a book that is removed leaves
/// no hole behind it.
pub fn series_order(db: &Database, series_name: &str) -> AppResult<Vec<SeriesEntry>> {
    let wanted = series_name.trim();
    if wanted.is_empty() {
        return Err(AppError::InvalidArgument(
            "a series needs a name to look up".into(),
        ));
    }

    let documents = live_documents(db)?;
    let members: Vec<&Document> = documents
        .iter()
        .filter(|document| {
            let parsed = library::split_series_title(&document.title);
            parsed.series.eq_ignore_ascii_case(wanted)
        })
        .collect();

    let canonical = members
        .first()
        .map(|document| library::split_series_title(&document.title).series)
        .unwrap_or_else(|| wanted.to_string());

    let mut stored: BTreeMap<String, Vec<SeriesEntry>> = read_json(db, SERIES_KEY)?;
    let remembered = stored.remove(&canonical).unwrap_or_default();

    // The books that are still there, in the order they were put in.
    let mut entries: Vec<SeriesEntry> = remembered
        .into_iter()
        .filter(|entry| {
            members
                .iter()
                .any(|document| document.id == entry.document_id)
        })
        .collect();
    entries.sort_by_key(|entry| entry.position);

    // The books that are not in the remembered order yet.
    let mut newcomers: Vec<&Document> = members
        .iter()
        .copied()
        .filter(|document| !entries.iter().any(|entry| entry.document_id == document.id))
        .collect();
    newcomers.sort_by(|left, right| {
        let left_volume = library::split_series_title(&left.title).volume;
        let right_volume = library::split_series_title(&right.title).volume;
        match (left_volume, right_volume) {
            (Some(l), Some(r)) => l.cmp(&r).then_with(|| left.title.cmp(&right.title)),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => left.title.cmp(&right.title),
        }
    });

    for document in newcomers {
        let volume = library::split_series_title(&document.title)
            .volume
            .map(|v| v.to_string());
        entries.push(SeriesEntry {
            document_id: document.id.clone(),
            position: 0,
            volume,
        });
    }

    // The positions are made contiguous, so the order never has a hole in it.
    for (index, entry) in entries.iter_mut().enumerate() {
        entry.position = index as i64 + 1;
    }

    if !entries.is_empty() {
        stored.insert(canonical, entries.clone());
        write_json(db, SERIES_KEY, &stored)?;
    }

    Ok(entries)
}

// ===========================================================================
// The cache
// ===========================================================================

/// What the app is caching.
pub fn cache_status(db: &Database, data_dir: &Path) -> AppResult<CacheStatus> {
    let (cache_bytes, cache_files) = directory_size(&data_dir.join("cache"));
    let (audio_bytes, audio_chunks) = audio_cache_size(db)?;
    let performance = system::performance_snapshot(db, data_dir)?;

    Ok(CacheStatus {
        cache_bytes,
        cache_files,
        audio_bytes,
        audio_chunks,
        database_bytes: performance.database_bytes,
        index_bytes: performance.index_bytes,
    })
}

/// Empties the cache, and reports how many bytes it gave back.
///
/// The bytes are *measured*, before and after, so the figure is the difference
/// between two facts rather than an estimate.
pub fn clear_cache(db: &Database, data_dir: &Path) -> AppResult<u64> {
    let before = cache_status(db, data_dir)?;
    {
        let conn = db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute("DELETE FROM audio_chunks", [])?;
    }
    let cache_dir = data_dir.join("cache");
    if cache_dir.is_dir() {
        std::fs::remove_dir_all(&cache_dir)?;
    }
    let after = cache_status(db, data_dir)?;
    Ok(before
        .cache_bytes
        .saturating_add(before.audio_bytes)
        .saturating_sub(after.cache_bytes)
        .saturating_sub(after.audio_bytes))
}

/// The bytes and the count of the cached narration audio.
fn audio_cache_size(db: &Database) -> AppResult<(u64, u64)> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let (bytes, count): (i64, i64) = conn.query_row(
        "SELECT COALESCE(SUM(byte_size), 0), COUNT(*) FROM audio_chunks",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    Ok((
        u64::try_from(bytes).unwrap_or(0),
        u64::try_from(count).unwrap_or(0),
    ))
}

/// The bytes in a folder and how many files are in it.
fn directory_size(dir: &Path) -> (u64, u64) {
    let mut bytes = 0u64;
    let mut files = 0u64;
    let Ok(entries) = std::fs::read_dir(dir) else {
        return (0, 0);
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let (inner_bytes, inner_files) = directory_size(&path);
            bytes += inner_bytes;
            files += inner_files;
        } else if let Ok(meta) = entry.metadata() {
            bytes += meta.len();
            files += 1;
        }
    }
    (bytes, files)
}

// ===========================================================================
// The integrity check
// ===========================================================================

/// Checks the database with SQLite's own checks.
///
/// The check is SQLite's, not this module's: `PRAGMA integrity_check` reads
/// every page and `PRAGMA foreign_key_check` walks every foreign key. The
/// report says what they found, in their words.
pub fn integrity_check(db: &Database) -> AppResult<IntegrityReport> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    let mut problems: Vec<String> = Vec::new();
    {
        let mut stmt = conn.prepare("PRAGMA integrity_check;")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        for row in rows {
            let verdict = row?;
            if !verdict.trim().eq_ignore_ascii_case("ok") {
                problems.push(verdict);
            }
        }
    }

    let mut foreign_key_problems: Vec<String> = Vec::new();
    {
        let mut stmt = conn.prepare("PRAGMA foreign_key_check;")?;
        let rows = stmt.query_map([], |row| {
            Ok(format!(
                "table {:?}, row {}, parent {:?}",
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, Option<String>>(2)?
            ))
        })?;
        for row in rows {
            foreign_key_problems.push(row?);
        }
    }

    Ok(IntegrityReport {
        ok: problems.is_empty() && foreign_key_problems.is_empty(),
        problems,
        foreign_key_problems,
    })
}

// ===========================================================================
// The export
// ===========================================================================

/// The library, as JSON or as CSV.
pub fn export_database(db: &Database, format: ExportFormat) -> AppResult<String> {
    let export = read_export(db)?;
    match format {
        ExportFormat::Json => Ok(serde_json::to_string_pretty(&export)?),
        ExportFormat::Csv => Ok(render_export_csv(&export)),
    }
}

/// The library, in the export's shape.
fn read_export(db: &Database) -> AppResult<DatabaseExport> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    let documents: Vec<DocumentRow>;
    {
        let mut stmt = conn.prepare(
            "SELECT id, title, author, path, hash, pages, file_size, created_at, updated_at,
                    last_read_at, progress, current_page, rating, read_status, favorite,
                    subject, keywords
             FROM documents ORDER BY title ASC, id ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(DocumentRow {
                id: row.get(0)?,
                title: row.get(1)?,
                author: row.get(2)?,
                path: row.get(3)?,
                hash: row.get(4)?,
                pages: row.get(5)?,
                file_size: row.get(6)?,
                created_at: row.get(7)?,
                updated_at: row.get(8)?,
                last_read_at: row.get(9)?,
                progress: row.get(10)?,
                current_page: row.get(11)?,
                rating: row.get(12)?,
                read_status: row.get(13)?,
                favorite: row.get::<_, i64>(14)? != 0,
                subject: row.get(15)?,
                keywords: row.get(16)?,
            })
        })?;
        documents = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    }

    let collections: Vec<CollectionRow>;
    {
        let mut stmt = conn.prepare(
            "SELECT id, name, description, color, icon, parent_id, sort_order
             FROM collections ORDER BY name ASC, id ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(CollectionRow {
                id: row.get(0)?,
                name: row.get(1)?,
                description: row.get(2)?,
                color: row.get(3)?,
                icon: row.get(4)?,
                parent_id: row.get(5)?,
                sort_order: row.get(6)?,
            })
        })?;
        collections = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    }

    let tags: Vec<TagRow>;
    {
        let mut stmt =
            conn.prepare("SELECT id, name, color FROM tags ORDER BY name ASC, id ASC")?;
        let rows = stmt.query_map([], |row| {
            Ok(TagRow {
                id: row.get(0)?,
                name: row.get(1)?,
                color: row.get(2)?,
            })
        })?;
        tags = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    }

    Ok(DatabaseExport {
        documents,
        collections,
        tags,
    })
}

/// The export as comma-separated values.
///
/// One tidy table: `table,id,key,value`. A spreadsheet opens it, and every
/// table in the export is in it — which a single table of documents would not
/// be, because the collections and the tags would be lost.
fn render_export_csv(export: &DatabaseExport) -> String {
    let mut out = String::from("table,id,key,value\n");
    for document in &export.documents {
        let fields: [(&str, String); 17] = [
            ("title", document.title.clone()),
            ("author", document.author.clone()),
            ("path", document.path.clone()),
            ("hash", document.hash.clone()),
            ("pages", document.pages.to_string()),
            ("file_size", document.file_size.to_string()),
            ("created_at", document.created_at.clone()),
            ("updated_at", document.updated_at.clone()),
            (
                "last_read_at",
                document.last_read_at.clone().unwrap_or_default(),
            ),
            ("progress", document.progress.to_string()),
            ("current_page", document.current_page.to_string()),
            ("rating", document.rating.to_string()),
            ("read_status", document.read_status.clone()),
            ("favorite", document.favorite.to_string()),
            ("subject", document.subject.clone()),
            ("keywords", document.keywords.clone()),
            ("pages", document.pages.to_string()),
        ];
        for (key, value) in fields {
            out.push_str(&format!(
                "documents,{},{},{}\n",
                csv_field(&document.id),
                csv_field(key),
                csv_field(&value)
            ));
        }
    }
    for collection in &export.collections {
        let fields: [(&str, String); 6] = [
            ("name", collection.name.clone()),
            ("description", collection.description.clone()),
            ("color", collection.color.clone()),
            ("icon", collection.icon.clone()),
            (
                "parent_id",
                collection.parent_id.clone().unwrap_or_default(),
            ),
            ("sort_order", collection.sort_order.to_string()),
        ];
        for (key, value) in fields {
            out.push_str(&format!(
                "collections,{},{},{}\n",
                csv_field(&collection.id),
                csv_field(key),
                csv_field(&value)
            ));
        }
    }
    for tag in &export.tags {
        let fields: [(&str, String); 2] =
            [("name", tag.name.clone()), ("color", tag.color.clone())];
        for (key, value) in fields {
            out.push_str(&format!(
                "tags,{},{},{}\n",
                csv_field(&tag.id),
                csv_field(key),
                csv_field(&value)
            ));
        }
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

// ===========================================================================
// The document links and notes
// ===========================================================================

/// Links two documents as related.
///
/// The link is symmetric: two books that go together are related whichever one
/// the reader starts from.
pub fn link_documents(db: &Database, a: &str, b: &str) -> AppResult<()> {
    if a.trim() == b.trim() {
        return Err(AppError::InvalidArgument(
            "a document cannot be related to itself".into(),
        ));
    }
    require_document(db, a)?;
    require_document(db, b)?;

    let mut links: BTreeMap<String, Vec<String>> = read_json(db, LINKS_KEY)?;
    for (from, to) in [(a, b), (b, a)] {
        let entry = links.entry(from.to_string()).or_default();
        if !entry.iter().any(|id| id == to) {
            entry.push(to.to_string());
        }
        entry.sort();
    }
    write_json(db, LINKS_KEY, &links)
}

/// The documents related to this one.
pub fn related_documents(db: &Database, document_id: &str) -> AppResult<Vec<String>> {
    let links: BTreeMap<String, Vec<String>> = read_json(db, LINKS_KEY)?;
    Ok(links.get(document_id).cloned().unwrap_or_default())
}

/// Reads or writes a document's own note.
///
/// With `None` the note is read and nothing is written. With a note the note
/// is stored — an empty note clears it — and the value now in force is
/// returned, so a caller never has to guess what the document says.
pub fn document_note(db: &Database, document_id: &str, note: Option<&str>) -> AppResult<String> {
    require_document(db, document_id)?;
    let mut notes: BTreeMap<String, String> = read_json(db, NOTES_KEY)?;

    if let Some(text) = note {
        if text.trim().is_empty() {
            notes.remove(document_id);
        } else {
            notes.insert(document_id.to_string(), text.to_string());
        }
        write_json(db, NOTES_KEY, &notes)?;
    }

    Ok(notes.get(document_id).cloned().unwrap_or_default())
}

// ===========================================================================
// The checksum
// ===========================================================================

/// The SHA-256 of a file, and whether the library already holds it.
pub fn checksum(db: &Database, path: &Path) -> AppResult<ChecksumResult> {
    let path = readable_file(path)?;
    let bytes = std::fs::read(&path)?;
    let sha256 = hex::encode(Sha256::digest(&bytes));

    let document_id: Option<String> = {
        let conn = db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        conn.query_row(
            "SELECT id FROM documents WHERE hash = ?1 ORDER BY created_at ASC, id ASC LIMIT 1",
            params![sha256],
            |row| row.get(0),
        )
        .optional()?
    };

    Ok(ChecksumResult {
        known: document_id.is_some(),
        document_id,
        sha256,
    })
}

// ===========================================================================
// The import queue
// ===========================================================================

/// The queue of import jobs.
///
/// In the process, because a job is a thing that is *happening*: it is
/// started, watched and finished while the app runs, and there is nothing to
/// remember across a restart.
static IMPORT_QUEUE: Mutex<Vec<ImportJob>> = Mutex::new(Vec::new());

/// Puts a file in the import queue.
///
/// The file is read and hashed straight away, because that is the only way to
/// know whether it is a file the library already holds — and a file the
/// library already holds, at a path a *different* file also occupies, is a
/// conflict rather than an import.
pub fn enqueue_import(db: &Database, path: &Path) -> AppResult<ImportJob> {
    let path = readable_file(path)?;
    let bytes = std::fs::metadata(&path)?.len();
    let sha256 = hex::encode(Sha256::digest(std::fs::read(&path)?));

    let same_bytes = document_with_hash(db, &sha256)?;
    let occupant = document_at_path(db, &path)?;

    let state = match occupant {
        Some(existing) if same_bytes.is_none() => ImportState::Conflict {
            existing_path: existing,
        },
        _ => ImportState::Queued,
    };

    let job = ImportJob {
        id: uuid::Uuid::new_v4().to_string(),
        path: path.display().to_string(),
        state,
        bytes,
    };

    let mut queue = IMPORT_QUEUE
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    queue.push(job.clone());
    Ok(job)
}

/// Runs a queued import as far as it will go, and reports where it got to.
///
/// Idempotent: a job that is already finished is handed back unchanged, so
/// asking twice does not import the file twice.
pub fn import_progress(db: &Database, id: &str) -> AppResult<ImportJob> {
    let mut queue = IMPORT_QUEUE
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let Some(job) = queue.iter_mut().find(|job| job.id == id) else {
        return Err(AppError::NotFound(format!("import job {id}")));
    };

    if !matches!(job.state, ImportState::Queued) {
        return Ok(job.clone());
    }

    let path = PathBuf::from(&job.path);
    job.state = ImportState::Importing;
    let state = match import::import_pdf(db, &path) {
        Ok(_) => ImportState::Done,
        Err(AppError::Duplicate(_)) => ImportState::Conflict {
            existing_path: document_at_path(db, &path)?.unwrap_or_else(|| job.path.clone()),
        },
        Err(error) => ImportState::Failed {
            reason: error.to_string(),
        },
    };
    job.state = state;
    Ok(job.clone())
}

/// The document that holds a given digest.
fn document_with_hash(db: &Database, hash: &str) -> AppResult<Option<String>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(conn
        .query_row(
            "SELECT id FROM documents WHERE hash = ?1 ORDER BY created_at ASC, id ASC LIMIT 1",
            params![hash],
            |row| row.get(0),
        )
        .optional()?)
}

/// The document the library holds at a given path.
fn document_at_path(db: &Database, path: &Path) -> AppResult<Option<String>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(conn
        .query_row(
            "SELECT path FROM documents WHERE path = ?1 LIMIT 1",
            params![path.display().to_string()],
            |row| row.get(0),
        )
        .optional()?)
}

// ===========================================================================
// The shared helpers
// ===========================================================================

/// The documents in the library, trash excluded.
fn live_documents(db: &Database) -> AppResult<Vec<Document>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT id, title, author, path, hash, pages, file_size, cover_path,
                created_at, updated_at, last_read_at, progress, current_page, rating,
                read_status, favorite, subject, keywords, creator, producer
         FROM documents
         WHERE trashed_at IS NULL
         ORDER BY title ASC, id ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(Document {
            id: row.get(0)?,
            title: row.get(1)?,
            author: row.get(2)?,
            path: row.get(3)?,
            hash: row.get(4)?,
            pages: row.get(5)?,
            file_size: row.get(6)?,
            cover_path: row.get(7)?,
            created_at: row.get(8)?,
            updated_at: row.get(9)?,
            last_read_at: row.get(10)?,
            progress: row.get(11)?,
            current_page: row.get(12)?,
            rating: row.get(13)?,
            read_status: row.get(14)?,
            favorite: row.get(15)?,
            subject: row.get(16)?,
            keywords: row.get(17)?,
            creator: row.get(18)?,
            producer: row.get(19)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// The collections a document is filed in, by id.
fn collections_of(db: &Database, document_id: &str) -> AppResult<Vec<String>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT collection_id FROM document_collections
         WHERE document_id = ?1 ORDER BY collection_id ASC",
    )?;
    let rows = stmt.query_map(params![document_id], |row| row.get::<_, String>(0))?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Whether a document carries a tag with this name.
fn has_tag(db: &Database, document_id: &str, tag: &str) -> AppResult<bool> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT 1 FROM document_tags dt
         JOIN tags t ON t.id = dt.tag_id
         WHERE dt.document_id = ?1 AND t.name = ?2 COLLATE NOCASE
         LIMIT 1",
    )?;
    Ok(stmt
        .query_row(params![document_id, tag], |row| row.get::<_, i64>(0))
        .optional()?
        .is_some())
}

/// Finds a collection by id, or by name.
fn resolve_collection(db: &Database, name_or_id: &str) -> AppResult<Option<String>> {
    let wanted = name_or_id.trim();
    if wanted.is_empty() {
        return Ok(None);
    }
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    let by_id: Option<String> = conn
        .query_row(
            "SELECT id FROM collections WHERE id = ?1",
            params![wanted],
            |row| row.get(0),
        )
        .optional()?;
    if by_id.is_some() {
        return Ok(by_id);
    }

    Ok(conn
        .query_row(
            "SELECT id FROM collections WHERE name = ?1 COLLATE NOCASE
             ORDER BY created_at ASC, id ASC LIMIT 1",
            params![wanted],
            |row| row.get(0),
        )
        .optional()?)
}

/// Checks that a document exists.
fn require_document(db: &Database, id: &str) -> AppResult<()> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM documents WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )?;
    if count == 0 {
        return Err(AppError::NotFound(format!("document {id}")));
    }
    Ok(())
}

/// Checks that a collection exists.
fn require_collection(db: &Database, id: &str) -> AppResult<()> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM collections WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )?;
    if count == 0 {
        return Err(AppError::NotFound(format!("collection {id}")));
    }
    Ok(())
}

/// The file name of a path, without its folder.
fn file_name_of(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string())
}

/// The year part of a `YYYY-MM-DD ...` timestamp.
fn year_of(timestamp: &str) -> Option<i64> {
    let head: String = timestamp.chars().take(4).collect();
    if head.len() < 4 || !head.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    head.parse::<i64>().ok()
}

// ===========================================================================
// The archive — a zip container, written and read by hand
// ===========================================================================

/// The name the database has inside a backup archive.
const ARCHIVE_DATABASE: &str = "papyrus.db";
/// The name the manifest has inside a backup archive.
const ARCHIVE_MANIFEST: &str = "manifest.json";

/// The files inside an archive, read from its central directory.
///
/// Nothing is expanded: the archive is *browsed*, not unpacked, so opening a
/// zip of two hundred books does not write two hundred files to the disk.
pub fn browse_archive(path: &Path) -> AppResult<Vec<ArchiveEntry>> {
    let path = readable_file(path)?;
    let bytes = std::fs::read(&path)?;
    let entries = read_central_directory(&bytes)?;
    Ok(entries
        .into_iter()
        .map(|entry| ArchiveEntry {
            name: entry.name,
            size: entry.size,
            compressed_size: entry.compressed_size,
            is_directory: entry.is_directory,
            method: entry.method,
        })
        .collect())
}

/// Removes a temporary scratch file automatically on drop.
struct TempFileGuard(PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Hard safety limits for untrusted ZIP archives.
const MAX_ZIP_ENTRIES: usize = 10_000;
const MAX_INFLATED_ENTRY_BYTES: usize = 256 * 1024 * 1024;
const MAX_ARCHIVE_TOTAL_BYTES: usize = 512 * 1024 * 1024;
const MAX_INITIAL_ALLOC_BYTES: usize = 4 * 1024 * 1024;

/// Expands an archive into a folder, and reports how many files it wrote.
pub fn extract_archive(path: &Path, target: &Path) -> AppResult<usize> {
    let path = readable_file(path)?;
    let target = writable_dir(target)?;
    std::fs::create_dir_all(&target)?;
    let canon_target = target.canonicalize()?;

    let bytes = std::fs::read(&path)?;
    let entries = read_central_directory(&bytes)?;

    let mut written = 0usize;
    let mut total_inflated = 0usize;
    for entry in entries {
        if entry.is_directory {
            continue;
        }
        let name = safe_entry_name(&entry.name)?;
        let destination = canon_target.join(&name);

        // Reject any pre-existing symlink at the destination or along its path
        // inside `canon_target`.
        let mut probe = canon_target.clone();
        for component in Path::new(&name).components() {
            probe.push(component);
            if let Ok(meta) = std::fs::symlink_metadata(&probe) {
                if meta.file_type().is_symlink() {
                    return Err(AppError::InvalidArgument(format!(
                        "the archive entry {:?} targets a symlink, so it was not written",
                        entry.name
                    )));
                }
            }
        }
        if !destination.starts_with(&canon_target) {
            return Err(AppError::InvalidArgument(format!(
                "the archive entry {} would be written outside the folder",
                entry.name
            )));
        }
        if let Some(parent) = destination.parent() {
            std::fs::create_dir_all(parent)?;
            let canon_parent = parent.canonicalize()?;
            if !canon_parent.starts_with(&canon_target) {
                return Err(AppError::InvalidArgument(format!(
                    "the archive entry {} resolves outside the extraction folder",
                    entry.name
                )));
            }
        }
        let content = read_entry(&bytes, &entry)?;
        total_inflated = total_inflated
            .checked_add(content.len())
            .filter(|&n| n <= MAX_ARCHIVE_TOTAL_BYTES)
            .ok_or_else(|| {
                AppError::InvalidArgument(
                    "the archive exceeds the maximum allowed extracted size".into(),
                )
            })?;
        std::fs::write(&destination, content)?;
        written += 1;
    }
    Ok(written)
}

/// A name inside an archive that is safe to write.
fn safe_entry_name(name: &str) -> AppResult<String> {
    if name.is_empty() {
        return Err(AppError::InvalidArgument(
            "an archive entry has no name".into(),
        ));
    }
    if name.contains('\0') {
        return Err(AppError::InvalidArgument(format!(
            "the archive entry {name:?} has a name that contains a null byte"
        )));
    }
    if name.contains('\\') || is_drive_relative(name) {
        return Err(AppError::InvalidArgument(format!(
            "the archive entry {name:?} contains disallowed path syntax, so it was not written"
        )));
    }
    let path = Path::new(name);
    if path.is_absolute() || name.starts_with('/') {
        return Err(AppError::InvalidArgument(format!(
            "the archive entry {name:?} has an absolute name, so it was not written"
        )));
    }
    if path
        .components()
        .any(|component| component == Component::ParentDir)
    {
        return Err(AppError::InvalidArgument(format!(
            "the archive entry {name:?} would escape the folder it was extracted into"
        )));
    }
    Ok(name.to_string())
}

/// Packs the library into one file.
pub fn backup_archive(db: &Database, data_dir: &Path, output: &Path) -> AppResult<BackupReport> {
    let output = absolute_path(output)?;
    if output.extension().and_then(|ext| ext.to_str()) != Some("zip") {
        return Err(AppError::InvalidArgument(format!(
            "a library archive is a .zip file; {} is not one",
            output.display()
        )));
    }
    if let Some(parent) = output.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let documents = live_documents(db)?.len() as u64;
    let created_at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);

    let scratch = data_dir.join(format!(".papyrus-archive-{}.db", uuid::Uuid::new_v4()));
    let _scratch_guard = TempFileGuard(scratch.clone());
    {
        let guard = db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        let mut destination = Connection::open(&scratch)?;
        let snapshot = SqliteBackup::new(&guard, &mut destination)?;
        snapshot.run_to_completion(256, Duration::from_millis(0), None)?;
    }

    let manifest = serde_json::json!({
        "app_version": system::version(),
        "schema_version": crate::database::migrations::CURRENT_VERSION,
        "created_at": created_at,
        "documents": documents,
    });

    let db_bytes = std::fs::read(&scratch)?;
    let mut files: Vec<(String, Vec<u8>)> = vec![
        (
            ARCHIVE_MANIFEST.to_string(),
            manifest.to_string().into_bytes(),
        ),
        (ARCHIVE_DATABASE.to_string(), db_bytes),
    ];
    files.sort_by(|left, right| left.0.cmp(&right.0));

    let archive = write_zip(&files)?;
    let partial = output.with_extension("zip.partial");
    let _partial_guard = TempFileGuard(partial.clone());
    std::fs::write(&partial, &archive)?;
    std::fs::rename(&partial, &output)?;

    Ok(BackupReport {
        path: output.display().to_string(),
        bytes: archive.len() as u64,
        documents,
        created_at,
    })
}

/// Puts a library back from an archive.
pub fn restore_archive(archive: &Path, db: &Database, confirmed: bool) -> AppResult<RestoreReport> {
    if !confirmed {
        return Ok(RestoreReport {
            applied: false,
            documents: 0,
            reason: "the restore was not confirmed, so nothing was changed".to_string(),
        });
    }

    let archive = readable_file(archive)?;
    let bytes = std::fs::read(&archive)?;
    let entries = read_central_directory(&bytes)?;

    let entry = entries
        .iter()
        .find(|entry| entry.name == ARCHIVE_DATABASE)
        .ok_or_else(|| {
            AppError::InvalidArgument(format!(
                "{} does not contain {ARCHIVE_DATABASE}, so it is not a Papyrus library archive",
                archive.display()
            ))
        })?;
    let content = read_entry(&bytes, entry)?;

    let scratch = std::env::temp_dir().join(format!("papyrus-restore-{}.db", uuid::Uuid::new_v4()));
    let _scratch_guard = TempFileGuard(scratch.clone());
    std::fs::write(&scratch, &content)?;
    let check = Connection::open(&scratch)?;
    let integrity: String = check.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
    if !integrity.eq_ignore_ascii_case("ok") {
        return Err(AppError::InvalidArgument(format!(
            "the archive's database fails its own integrity check ({integrity}), so it was not restored"
        )));
    }
    let schema_version: i64 = check.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    drop(check);

    let current = crate::database::migrations::CURRENT_VERSION;
    if schema_version != i64::from(current) {
        return Err(AppError::InvalidArgument(format!(
            "the archive carries schema {schema_version}; this version of Papyrus reads \
             schema {current}, so it was not restored"
        )));
    }

    let source = Connection::open(&scratch)?;
    let documents: i64 =
        source.query_row("SELECT COUNT(*) FROM documents", [], |row| row.get(0))?;
    {
        let mut guard = db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        let restore = SqliteBackup::new(&source, &mut guard)?;
        restore.run_to_completion(256, Duration::from_millis(0), None)?;
    }
    drop(source);

    Ok(RestoreReport {
        applied: true,
        documents: u64::try_from(documents).unwrap_or(0),
        reason: String::new(),
    })
}

// ===========================================================================
// The zip container
// ===========================================================================

/// One entry in the central directory.
struct CentralEntry {
    name: String,
    method: u16,
    crc32: u32,
    compressed_size: u64,
    size: u64,
    local_offset: u64,
    is_directory: bool,
}

/// The end-of-central-directory record's signature.
const EOCD_SIGNATURE: u32 = 0x0605_4b50;
/// The central-directory record's signature.
const CENTRAL_SIGNATURE: u32 = 0x0201_4b50;
/// The local file header's signature.
const LOCAL_SIGNATURE: u32 = 0x0403_4b50;

/// Reads the central directory of a zip file.
fn read_central_directory(bytes: &[u8]) -> AppResult<Vec<CentralEntry>> {
    if bytes.len() < 22 {
        return Err(AppError::InvalidArgument(
            "that file is too short to be a zip archive".into(),
        ));
    }

    let mut eocd = None;
    let start = bytes.len().saturating_sub(22 + 0xFFFF);
    let mut index = bytes.len() - 22;
    loop {
        if u32::from_le_bytes([
            bytes[index],
            bytes[index + 1],
            bytes[index + 2],
            bytes[index + 3],
        ]) == EOCD_SIGNATURE
        {
            eocd = Some(index);
            break;
        }
        if index == start {
            break;
        }
        index -= 1;
    }
    let Some(eocd) = eocd else {
        return Err(AppError::InvalidArgument(
            "that file is not a zip archive: it has no end-of-central-directory record".into(),
        ));
    };

    let count = u16::from_le_bytes([bytes[eocd + 10], bytes[eocd + 11]]) as usize;
    if count > MAX_ZIP_ENTRIES {
        return Err(AppError::InvalidArgument(format!(
            "the zip archive lists {count} entries, which exceeds the limit of {MAX_ZIP_ENTRIES}"
        )));
    }
    let directory_offset = u32::from_le_bytes([
        bytes[eocd + 16],
        bytes[eocd + 17],
        bytes[eocd + 18],
        bytes[eocd + 19],
    ]) as usize;

    let mut entries: Vec<CentralEntry> = Vec::with_capacity(count.min(256));
    let mut cursor = directory_offset;
    for _ in 0..count {
        let header_end = cursor.checked_add(46).ok_or_else(|| {
            AppError::InvalidArgument("the zip archive's central directory offset overflows".into())
        })?;
        if header_end > bytes.len() {
            return Err(AppError::InvalidArgument(
                "the zip archive's central directory is truncated".into(),
            ));
        }
        if u32::from_le_bytes([
            bytes[cursor],
            bytes[cursor + 1],
            bytes[cursor + 2],
            bytes[cursor + 3],
        ]) != CENTRAL_SIGNATURE
        {
            return Err(AppError::InvalidArgument(
                "the zip archive's central directory is damaged".into(),
            ));
        }
        let method = u16::from_le_bytes([bytes[cursor + 10], bytes[cursor + 11]]);
        let crc32 = u32::from_le_bytes([
            bytes[cursor + 16],
            bytes[cursor + 17],
            bytes[cursor + 18],
            bytes[cursor + 19],
        ]);
        let compressed_size = u32::from_le_bytes([
            bytes[cursor + 20],
            bytes[cursor + 21],
            bytes[cursor + 22],
            bytes[cursor + 23],
        ]) as u64;
        let size = u32::from_le_bytes([
            bytes[cursor + 24],
            bytes[cursor + 25],
            bytes[cursor + 26],
            bytes[cursor + 27],
        ]) as u64;
        let name_len = u16::from_le_bytes([bytes[cursor + 28], bytes[cursor + 29]]) as usize;
        let extra_len = u16::from_le_bytes([bytes[cursor + 30], bytes[cursor + 31]]) as usize;
        let comment_len = u16::from_le_bytes([bytes[cursor + 32], bytes[cursor + 33]]) as usize;
        let local_offset = u32::from_le_bytes([
            bytes[cursor + 42],
            bytes[cursor + 43],
            bytes[cursor + 44],
            bytes[cursor + 45],
        ]) as u64;
        let name_start = header_end;
        let name_end = name_start.checked_add(name_len).ok_or_else(|| {
            AppError::InvalidArgument("the zip archive's entry name length overflows".into())
        })?;
        if name_end > bytes.len() {
            return Err(AppError::InvalidArgument(
                "the zip archive's central directory is truncated".into(),
            ));
        }
        let name = String::from_utf8_lossy(&bytes[name_start..name_end]).into_owned();
        let is_directory = name.ends_with('/');
        entries.push(CentralEntry {
            name,
            method,
            crc32,
            compressed_size,
            size,
            local_offset,
            is_directory,
        });
        cursor = name_end
            .checked_add(extra_len)
            .and_then(|v| v.checked_add(comment_len))
            .ok_or_else(|| {
                AppError::InvalidArgument("the zip archive's central directory overflows".into())
            })?;
    }

    Ok(entries)
}

/// Reads one entry's content out of a zip file and verifies its CRC-32 checksum.
fn read_entry(bytes: &[u8], entry: &CentralEntry) -> AppResult<Vec<u8>> {
    let offset = usize::try_from(entry.local_offset)
        .map_err(|_| AppError::InvalidArgument("the zip archive entry offset overflows".into()))?;
    let header_end = offset.checked_add(30).ok_or_else(|| {
        AppError::InvalidArgument("the zip archive entry header overflows".into())
    })?;
    if header_end > bytes.len() {
        return Err(AppError::InvalidArgument(
            "the zip archive is truncated".into(),
        ));
    }
    if u32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ]) != LOCAL_SIGNATURE
    {
        return Err(AppError::InvalidArgument(
            "the zip archive's local header is damaged".into(),
        ));
    }
    let name_len = u16::from_le_bytes([bytes[offset + 26], bytes[offset + 27]]) as usize;
    let extra_len = u16::from_le_bytes([bytes[offset + 28], bytes[offset + 29]]) as usize;
    let data_start = header_end
        .checked_add(name_len)
        .and_then(|v| v.checked_add(extra_len))
        .ok_or_else(|| AppError::InvalidArgument("the zip archive data offset overflows".into()))?;
    let comp_len = usize::try_from(entry.compressed_size).map_err(|_| {
        AppError::InvalidArgument("the zip archive compressed size overflows".into())
    })?;
    let data_end = data_start
        .checked_add(comp_len)
        .ok_or_else(|| AppError::InvalidArgument("the zip archive data range overflows".into()))?;
    if data_end > bytes.len() {
        return Err(AppError::InvalidArgument(
            "the zip archive is truncated".into(),
        ));
    }
    let data = &bytes[data_start..data_end];

    let content = match entry.method {
        0 => {
            if data.len() > MAX_INFLATED_ENTRY_BYTES {
                return Err(AppError::InvalidArgument(format!(
                    "the archive entry {:?} exceeds the maximum allowed size",
                    entry.name
                )));
            }
            data.to_vec()
        }
        8 => {
            let expected = usize::try_from(entry.size)
                .ok()
                .filter(|&n| n <= MAX_INFLATED_ENTRY_BYTES)
                .ok_or_else(|| {
                    AppError::InvalidArgument(format!(
                        "the archive entry {:?} exceeds the maximum allowed size",
                        entry.name
                    ))
                })?;
            inflate(data, expected)?
        }
        other => {
            let msg = format!(
                "the archive entry {:?} is stored with method {other}, which this build cannot read",
                entry.name
            );
            return Err(AppError::InvalidArgument(msg));
        }
    };

    let actual_crc = crc32(&content);
    if actual_crc != entry.crc32 {
        return Err(AppError::InvalidArgument(format!(
            "the archive entry {:?} failed its CRC-32 checksum",
            entry.name
        )));
    }
    Ok(content)
}

/// Writes a zip file (stored entries), failing cleanly if sizes exceed ZIP32 bounds.
fn write_zip(files: &[(String, Vec<u8>)]) -> AppResult<Vec<u8>> {
    let mut out: Vec<u8> = Vec::new();
    let mut directory: Vec<u8> = Vec::new();
    let count = u16::try_from(files.len())
        .map_err(|_| AppError::InvalidArgument("too many files for a ZIP32 archive".into()))?;

    for (name, content) in files {
        let offset = u32::try_from(out.len()).map_err(|_| {
            AppError::InvalidArgument("the archive exceeds the 4 GiB ZIP32 limit".into())
        })?;
        let content_len = u32::try_from(content.len()).map_err(|_| {
            AppError::InvalidArgument(format!(
                "the archive entry {name:?} exceeds the 4 GiB ZIP32 limit"
            ))
        })?;
        let name_bytes = name.as_bytes();
        let name_len = u16::try_from(name_bytes.len()).map_err(|_| {
            AppError::InvalidArgument(format!("the archive entry name {name:?} is too long"))
        })?;
        let crc = crc32(content);

        out.extend_from_slice(&LOCAL_SIGNATURE.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes()); // version needed
        out.extend_from_slice(&0u16.to_le_bytes()); // flags
        out.extend_from_slice(&0u16.to_le_bytes()); // method: stored
        out.extend_from_slice(&0u16.to_le_bytes()); // time
        out.extend_from_slice(&0u16.to_le_bytes()); // date
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&content_len.to_le_bytes());
        out.extend_from_slice(&content_len.to_le_bytes());
        out.extend_from_slice(&name_len.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra length
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(content);

        directory.extend_from_slice(&CENTRAL_SIGNATURE.to_le_bytes());
        directory.extend_from_slice(&20u16.to_le_bytes()); // version made by
        directory.extend_from_slice(&20u16.to_le_bytes()); // version needed
        directory.extend_from_slice(&0u16.to_le_bytes()); // flags
        directory.extend_from_slice(&0u16.to_le_bytes()); // method: stored
        directory.extend_from_slice(&0u16.to_le_bytes()); // time
        directory.extend_from_slice(&0u16.to_le_bytes()); // date
        directory.extend_from_slice(&crc.to_le_bytes());
        directory.extend_from_slice(&content_len.to_le_bytes());
        directory.extend_from_slice(&content_len.to_le_bytes());
        directory.extend_from_slice(&name_len.to_le_bytes());
        directory.extend_from_slice(&0u16.to_le_bytes()); // extra length
        directory.extend_from_slice(&0u16.to_le_bytes()); // comment length
        directory.extend_from_slice(&0u16.to_le_bytes()); // disk number
        directory.extend_from_slice(&0u16.to_le_bytes()); // internal attributes
        directory.extend_from_slice(&0u32.to_le_bytes()); // external attributes
        directory.extend_from_slice(&offset.to_le_bytes());
        directory.extend_from_slice(name_bytes);
    }

    let directory_offset = u32::try_from(out.len()).map_err(|_| {
        AppError::InvalidArgument("the archive exceeds the 4 GiB ZIP32 limit".into())
    })?;
    let directory_size = u32::try_from(directory.len()).map_err(|_| {
        AppError::InvalidArgument("the archive central directory exceeds ZIP32 limits".into())
    })?;
    out.extend_from_slice(&directory);
    out.extend_from_slice(&EOCD_SIGNATURE.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // this disk
    out.extend_from_slice(&0u16.to_le_bytes()); // disk with the directory
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&directory_size.to_le_bytes());
    out.extend_from_slice(&directory_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // comment length
    Ok(out)
}

/// The CRC-32 of a buffer, as the zip format wants it.
fn crc32(data: &[u8]) -> u32 {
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

// ===========================================================================
// The deflate decoder (RFC 1951)
// ===========================================================================

/// A bit reader, least-significant bit first.
struct BitReader<'a> {
    data: &'a [u8],
    byte: usize,
    bit: u32,
}

impl<'a> BitReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        BitReader {
            data,
            byte: 0,
            bit: 0,
        }
    }

    /// Reads `count` bits, least-significant first.
    fn bits(&mut self, count: u32) -> AppResult<u32> {
        let mut value = 0u32;
        for index in 0..count {
            if self.byte >= self.data.len() {
                return Err(AppError::InvalidArgument(
                    "the compressed data ends in the middle of a code".into(),
                ));
            }
            let bit = (self.data[self.byte] >> self.bit) & 1;
            value |= u32::from(bit) << index;
            self.bit += 1;
            if self.bit == 8 {
                self.bit = 0;
                self.byte += 1;
            }
        }
        Ok(value)
    }

    /// Skips to the next byte boundary.
    fn align(&mut self) {
        if self.bit != 0 {
            self.bit = 0;
            self.byte += 1;
        }
    }

    /// Reads a whole stored block.
    fn stored(&mut self) -> AppResult<Vec<u8>> {
        self.align();
        if self
            .byte
            .checked_add(4)
            .map_or(true, |e| e > self.data.len())
        {
            return Err(AppError::InvalidArgument(
                "the compressed data ends in the middle of a block".into(),
            ));
        }
        let length = u16::from_le_bytes([self.data[self.byte], self.data[self.byte + 1]]) as usize;
        let complement =
            u16::from_le_bytes([self.data[self.byte + 2], self.data[self.byte + 3]]) as usize;
        if length != !complement & 0xFFFF {
            return Err(AppError::InvalidArgument(
                "the compressed data's stored block is damaged".into(),
            ));
        }
        self.byte += 4;
        let end = self.byte.checked_add(length).ok_or_else(|| {
            AppError::InvalidArgument("the compressed data block length overflows".into())
        })?;
        if end > self.data.len() {
            return Err(AppError::InvalidArgument(
                "the compressed data ends in the middle of a block".into(),
            ));
        }
        let block = self.data[self.byte..end].to_vec();
        self.byte = end;
        Ok(block)
    }
}

/// A canonical Huffman table, in the shape the reference decoder uses.
struct Huffman {
    /// How many codes there are of each length.
    counts: [u16; 16],
    /// The symbols, ordered by code.
    symbols: Vec<u16>,
}

impl Huffman {
    /// Builds a table from a list of code lengths.
    fn new(lengths: &[u8]) -> AppResult<Huffman> {
        let mut counts = [0u16; 16];
        for &length in lengths {
            if length as usize > 15 {
                return Err(AppError::InvalidArgument(
                    "the compressed data has a code that is too long".into(),
                ));
            }
            counts[length as usize] += 1;
        }
        counts[0] = 0;

        let mut offsets = [0u16; 16];
        for length in 1..15 {
            offsets[length + 1] = offsets[length] + counts[length];
        }

        let mut symbols = vec![0u16; lengths.len()];
        for (symbol, &length) in lengths.iter().enumerate() {
            if length != 0 {
                symbols[offsets[length as usize] as usize] = symbol as u16;
                offsets[length as usize] += 1;
            }
        }

        Ok(Huffman { counts, symbols })
    }

    /// Decodes one symbol.
    fn decode(&self, reader: &mut BitReader<'_>) -> AppResult<u16> {
        let mut code = 0i32;
        let mut first = 0i32;
        let mut index = 0i32;
        for length in 1..16 {
            code |= reader.bits(1)? as i32;
            let count = self.counts[length] as i32;
            if code - count < first {
                return Ok(self.symbols[(index + (code - first)) as usize]);
            }
            index += count;
            first += count;
            first <<= 1;
            code <<= 1;
        }
        Err(AppError::InvalidArgument(
            "the compressed data has a code that does not exist".into(),
        ))
    }
}

/// The fixed table: literals and lengths, then the distances.
fn fixed_tables() -> (Huffman, Huffman) {
    let mut lengths = [0u8; 288];
    for (symbol, slot) in lengths.iter_mut().enumerate() {
        *slot = match symbol {
            0..=143 => 8,
            144..=255 => 9,
            256..=279 => 7,
            _ => 8,
        };
    }
    let distances = [5u8; 30];
    (
        Huffman::new(&lengths).expect("the fixed table is well formed"),
        Huffman::new(&distances).expect("the fixed table is well formed"),
    )
}

/// The base lengths and extra bits of the length codes.
const LENGTH_BASE: [u16; 29] = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258,
];
const LENGTH_EXTRA: [u8; 29] = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DISTANCE_BASE: [u16; 30] = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
    2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DISTANCE_EXTRA: [u8; 30] = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13,
    13,
];

/// Expands a deflate stream with bounded initial allocation and output size.
pub fn inflate(data: &[u8], expected: usize) -> AppResult<Vec<u8>> {
    let mut reader = BitReader::new(data);
    let mut out: Vec<u8> = Vec::with_capacity(expected.min(MAX_INITIAL_ALLOC_BYTES));

    loop {
        let last = reader.bits(1)?;
        let kind = reader.bits(2)?;
        match kind {
            0 => {
                let block = reader.stored()?;
                if out
                    .len()
                    .checked_add(block.len())
                    .map_or(true, |n| n > MAX_INFLATED_ENTRY_BYTES)
                {
                    return Err(AppError::InvalidArgument(
                        "the compressed entry expands beyond the maximum allowed size".into(),
                    ));
                }
                out.extend_from_slice(&block);
            }
            1 => {
                let (literals, distances) = fixed_tables();
                inflate_block(&mut reader, &literals, &distances, &mut out)?;
            }
            2 => {
                let (literals, distances) = dynamic_tables(&mut reader)?;
                inflate_block(&mut reader, &literals, &distances, &mut out)?;
            }
            _ => {
                return Err(AppError::InvalidArgument(
                    "the compressed data has a block this build cannot read".into(),
                ))
            }
        }
        if last == 1 {
            break;
        }
    }

    Ok(out)
}

/// Reads the two tables of a dynamic Huffman block.
fn dynamic_tables(reader: &mut BitReader<'_>) -> AppResult<(Huffman, Huffman)> {
    const ORDER: [usize; 19] = [
        16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
    ];

    let literal_count = reader.bits(5)? as usize + 257;
    let distance_count = reader.bits(5)? as usize + 1;
    let code_count = reader.bits(4)? as usize + 4;
    if literal_count > 286 || distance_count > 30 {
        return Err(AppError::InvalidArgument(
            "the compressed data's tables are larger than the format allows".into(),
        ));
    }

    let mut code_lengths = [0u8; 19];
    for &position in ORDER.iter().take(code_count) {
        code_lengths[position] = reader.bits(3)? as u8;
    }
    let code_table = Huffman::new(&code_lengths)?;

    let mut lengths: Vec<u8> = Vec::with_capacity(literal_count + distance_count);
    while lengths.len() < literal_count + distance_count {
        let symbol = code_table.decode(reader)?;
        match symbol {
            0..=15 => lengths.push(symbol as u8),
            16 => {
                let Some(&last) = lengths.last() else {
                    return Err(AppError::InvalidArgument(
                        "the compressed data repeats a code length that is not there yet".into(),
                    ));
                };
                let repeat = 3 + reader.bits(2)? as usize;
                for _ in 0..repeat {
                    lengths.push(last);
                }
            }
            17 => {
                let repeat = 3 + reader.bits(3)? as usize;
                lengths.resize(lengths.len() + repeat, 0);
            }
            18 => {
                let repeat = 11 + reader.bits(7)? as usize;
                lengths.resize(lengths.len() + repeat, 0);
            }
            _ => {
                return Err(AppError::InvalidArgument(
                    "the compressed data has a code that does not exist".into(),
                ))
            }
        }
    }
    lengths.truncate(literal_count + distance_count);

    let literals = Huffman::new(&lengths[..literal_count])?;
    let distances = Huffman::new(&lengths[literal_count..])?;
    Ok((literals, distances))
}

/// Reads one Huffman-coded block.
fn inflate_block(
    reader: &mut BitReader<'_>,
    literals: &Huffman,
    distances: &Huffman,
    out: &mut Vec<u8>,
) -> AppResult<()> {
    loop {
        let symbol = literals.decode(reader)?;
        match symbol {
            0..=255 => {
                if out.len() >= MAX_INFLATED_ENTRY_BYTES {
                    return Err(AppError::InvalidArgument(
                        "the compressed entry expands beyond the maximum allowed size".into(),
                    ));
                }
                out.push(symbol as u8);
            }
            256 => return Ok(()),
            257..=285 => {
                let index = symbol as usize - 257;
                let length =
                    LENGTH_BASE[index] as usize + reader.bits(LENGTH_EXTRA[index] as u32)? as usize;
                if out
                    .len()
                    .checked_add(length)
                    .map_or(true, |n| n > MAX_INFLATED_ENTRY_BYTES)
                {
                    return Err(AppError::InvalidArgument(
                        "the compressed entry expands beyond the maximum allowed size".into(),
                    ));
                }
                let distance_symbol = distances.decode(reader)? as usize;
                if distance_symbol >= DISTANCE_BASE.len() {
                    return Err(AppError::InvalidArgument(
                        "the compressed data names a distance that does not exist".into(),
                    ));
                }
                let distance = DISTANCE_BASE[distance_symbol] as usize
                    + reader.bits(DISTANCE_EXTRA[distance_symbol] as u32)? as usize;
                if distance > out.len() {
                    return Err(AppError::InvalidArgument(
                        "the compressed data points back before the start of the output".into(),
                    ));
                }
                let start = out.len() - distance;
                for offset in 0..length {
                    let byte = out[start + offset];
                    out.push(byte);
                }
            }
            _ => {
                return Err(AppError::InvalidArgument(
                    "the compressed data has a code that does not exist".into(),
                ))
            }
        }
    }
}

// ===========================================================================
// Printing and sharing
// ===========================================================================

/// Prints a document with the system's own print handler.
pub fn print_document(db: &Database, document_id: &str) -> AppResult<()> {
    let document = library::get(db, document_id)?;
    let path = PathBuf::from(&document.path);
    if !path.is_file() {
        return Err(AppError::NotFound(document.path.clone()));
    }

    #[cfg(target_os = "windows")]
    {
        let status = std::process::Command::new("powershell")
            .env("PAPYRUS_PRINT_PATH", &document.path)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Start-Process -FilePath $env:PAPYRUS_PRINT_PATH -Verb Print",
            ])
            .status()?;
        if !status.success() {
            return Err(AppError::Other(
                "the system could not start the print handler".to_string(),
            ));
        }
    }

    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("lp")
            .arg("--")
            .arg(&document.path)
            .status()?;
        if !status.success() {
            return Err(AppError::Other(
                "the system could not print the file".to_string(),
            ));
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let status = std::process::Command::new("lpr")
            .arg("--")
            .arg(&document.path)
            .status()?;
        if !status.success() {
            return Err(AppError::Other(
                "the system could not print the file".to_string(),
            ));
        }
    }

    Ok(())
}

/// Hands a document to the system, so the reader can share it from there.
pub fn share_document(db: &Database, document_id: &str) -> AppResult<String> {
    let document = library::get(db, document_id)?;
    let path = PathBuf::from(&document.path);
    if !path.is_file() {
        return Err(AppError::NotFound(document.path.clone()));
    }
    let _ = open::that(&path);
    Ok(document.path)
}

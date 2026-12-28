//! The system and power-user surface (features 976-978, 991, 993, 1004-1011,
//! 1027, 1030).
//!
//! # What this module owns
//!
//! Everything that is about the *app* rather than about a *document*: the
//! command line, the `papyrus://` URI scheme, the settings file a reader can
//! export and import, the backup schedule, the app's own log, the performance
//! numbers, portable mode and the factory reset.
//!
//! # The three rules that shape it
//!
//! 1. **A URI arrives from a browser, which is the least trustworthy input the
//!    app has.** So the URI is *parsed into a value* and *validated* before
//!    anything is opened, and a URI that names a path outside the reader's own
//!    data or library is [`PapyrusUri::Unknown`] with a reason — never a path
//!    that gets followed. [`parse_papyrus_uri`] is the syntax and
//!    [`parse_papyrus_uri_within`] adds the containment check.
//!
//! 2. **The command line is a parsed value, not a string.**
//!    [`parse_command_line`] is a pure function over the arguments, so it can
//!    be tested without a process and without a filesystem. The process-level
//!    part is one call in `main.rs`.
//!
//! 3. **A destructive action is a preview first.** [`factory_reset_preview`]
//!    and [`factory_reset`] read the *same* list, so a reset cannot delete
//!    something the preview did not name. The settings import is a *diff* for
//!    the same reason: the reader sees what would change before it changes.
//!
//! # The data directory
//!
//! [`resolve_data_dir`] is the one place that answers "where does the app keep
//! its files". Portable mode wins over the platform location: when the
//! portable marker sits beside the executable, everything lives in that
//! folder. The platform location itself comes from
//! [`crate::services::model_store::data_dir`], so this module does not add a
//! fourth copy of that derivation.

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, SecondsFormat, TimeDelta, Utc};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::database::migrations::CURRENT_VERSION;
use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::settings;

/// The name of the database file inside the data directory.
///
/// Named here because the factory reset, the backup and the performance
/// report all need to agree on it, and `lib.rs` needs to open the same file.
pub const DATABASE_FILE: &str = "papyrus.db";

/// The file that marks the app as running from a folder it travels with.
pub const PORTABLE_MARKER: &str = "portable.papyrus";

/// The folder a portable installation keeps its configuration in.
pub const PORTABLE_DIR: &str = "papyrus-data";

/// How often the scheduler takes a backup, in days.
pub const BACKUP_INTERVAL_DAYS: i64 = 7;

/// How many backups are kept when the scheduler runs.
pub const BACKUP_KEEP: usize = 5;

/// The longest a setting key may be.
const MAX_SETTING_KEY_BYTES: usize = 128;

/// The longest a single setting value may be.
const MAX_SETTING_VALUE_BYTES: usize = 64 * 1024;

// ── The command line ─────────────────────────────────────────────────────

/// What the process was asked to do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    /// Open the document the command line names.
    Open,
    /// Print the usage and exit.
    Help,
    /// Print the version and exit.
    Version,
    /// The command line made no sense. The message says why.
    Error(String),
}

/// A parsed command line.
///
/// A value rather than a string: everything that reads the command line
/// switches on the action instead of matching text, so a new action cannot be
/// half-handled.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandLine {
    /// What to do.
    pub action: Action,
    /// The document to open, when the action is [`Action::Open`].
    pub path: Option<PathBuf>,
}

impl CommandLine {
    /// Whether the target is a URL rather than a file on this machine.
    ///
    /// A URL is a legal command-line target — the reader can be handed a
    /// link — but *fetching* it is a separate concern from parsing it, and the
    /// fetch is not part of this slice.
    pub fn target_is_url(&self) -> bool {
        self.path
            .as_ref()
            .is_some_and(|path| looks_like_url(&path.to_string_lossy()))
    }
}

/// Whether a command-line target names a URL rather than a path.
///
/// A scheme is one or more alphanumeric characters followed by `://`. A bare
/// `://` is not a scheme, and a Windows path (`C:\...`) has no scheme at all,
/// so neither is mistaken for a URL.
pub fn looks_like_url(target: &str) -> bool {
    match target.split_once("://") {
        Some((scheme, _)) => {
            !scheme.is_empty()
                && scheme
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '-' || c == '.')
        }
        None => false,
    }
}

/// Parses the arguments the reader typed.
///
/// The arguments are the ones *after* the program name — `main.rs` passes
/// `std::env::args().skip(1)` — so an empty slice means "no arguments".
///
/// - `--help` and `-h` print the usage.
/// - `--version` and `-V` print the version.
/// - A bare path opens that document.
/// - An unrecognised flag is an error that names the flag.
/// - Nothing at all prints the usage, because an app launched with no
///   arguments has nothing to open and the usage is the most useful thing it
///   can say.
pub fn parse_command_line(args: &[String]) -> CommandLine {
    let mut target: Option<PathBuf> = None;

    for arg in args {
        match arg.as_str() {
            "--help" | "-h" => {
                return CommandLine {
                    action: Action::Help,
                    path: None,
                }
            }
            "--version" | "-V" => {
                return CommandLine {
                    action: Action::Version,
                    path: None,
                }
            }
            // A lone "-" is a file named "-", not a flag.
            flag if flag.starts_with('-') && flag.len() > 1 => {
                return CommandLine {
                    action: Action::Error(format!("unknown option {flag}")),
                    path: None,
                }
            }
            other => {
                if target.is_some() {
                    return CommandLine {
                        action: Action::Error(
                            "only one document can be opened at a time".to_string(),
                        ),
                        path: None,
                    };
                }
                target = Some(PathBuf::from(other));
            }
        }
    }

    match target {
        Some(path) => CommandLine {
            action: Action::Open,
            path: Some(path),
        },
        None => CommandLine {
            action: Action::Help,
            path: None,
        },
    }
}

/// The usage text `--help` prints.
pub fn usage() -> String {
    [
        "Papyrus Reader — an offline PDF reader.",
        "",
        "Usage:",
        "  papyrus-reader [FILE]",
        "  papyrus-reader --help",
        "  papyrus-reader --version",
        "",
        "Arguments:",
        "  FILE          The PDF to open. A path on this machine, or an https:// URL.",
        "",
        "Options:",
        "  -h, --help    Print this message and exit.",
        "  -V, --version Print the version and exit.",
    ]
    .join("\n")
}

/// The version `--version` prints.
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// The document the command line asked for, waiting to be opened.
///
/// The command line is read before the Tauri app exists, and the frontend
/// asks for the document once it is running. A slot rather than a channel
/// because exactly one document can be pending and it is delivered once.
static PENDING_OPEN: Mutex<Option<PathBuf>> = Mutex::new(None);

/// Records the document the command line asked for.
///
/// Called from `main.rs` before the app starts.
pub fn remember_pending_open(path: Option<PathBuf>) {
    if let Ok(mut slot) = PENDING_OPEN.lock() {
        *slot = path;
    }
}

/// The document the command line asked for, and forgets it.
///
/// One-shot: a document is opened once, not every time the panel is opened.
pub fn take_pending_open() -> Option<PathBuf> {
    let mut slot = PENDING_OPEN.lock().ok()?;
    slot.take()
}

// ── The papyrus:// URI scheme ────────────────────────────────────────────

/// A parsed `papyrus://` link.
///
/// The union is the point: a link either names a document to open, or it is
/// unknown *with a reason*. There is no third shape where a link is half
/// understood, and no shape where an unvalidated path is available to open.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PapyrusUri {
    /// The link names a document.
    OpenDocument {
        /// The absolute path of the document.
        path: PathBuf,
    },
    /// The link does not name a document this app may open.
    Unknown {
        /// Why the link was refused, in words the reader can be shown.
        reason: String,
    },
}

/// Parses a `papyrus://` link.
///
/// Pure: no filesystem, no database. It answers "is this a link this app
/// understands, and what does it name?" — not "may this app open it?", which
/// needs the library and is [`parse_papyrus_uri_within`]'s job.
///
/// - `papyrus://open?file=<path>` names a document.
/// - Another scheme is unknown.
/// - Another action is unknown.
/// - A missing `file` is unknown.
/// - A `file` that is not absolute, or that contains `..`, is unknown.
pub fn parse_papyrus_uri(uri: &str) -> PapyrusUri {
    let parsed = match url::Url::parse(uri.trim()) {
        Ok(parsed) => parsed,
        Err(e) => {
            return PapyrusUri::Unknown {
                reason: format!("the link could not be read: {e}"),
            }
        }
    };

    if !parsed.scheme().eq_ignore_ascii_case("papyrus") {
        return PapyrusUri::Unknown {
            reason: format!("{:?} is not a papyrus:// link", parsed.scheme()),
        };
    }

    let action = parsed.host_str().unwrap_or_default();
    if action != "open" {
        return PapyrusUri::Unknown {
            reason: format!("{action:?} is not a papyrus:// action"),
        };
    }

    let mut file: Option<String> = None;
    for (key, value) in parsed.query_pairs() {
        if key == "file" {
            file = Some(value.into_owned());
            break;
        }
    }
    let Some(file) = file else {
        return PapyrusUri::Unknown {
            reason: "the link does not name a file".to_string(),
        };
    };

    let is_drive_relative = file.len() >= 2
        && file.as_bytes()[0].is_ascii_alphabetic()
        && file.as_bytes()[1] == b':'
        && !matches!(file.as_bytes().get(2), Some(b'\\') | Some(b'/'));
    if file.contains('\0') || file.contains('\\') || is_drive_relative {
        return PapyrusUri::Unknown {
            reason: format!("the link's path {file:?} contains disallowed path syntax"),
        };
    }

    let path = PathBuf::from(&file);
    if path.components().any(|c| c == Component::ParentDir) {
        return PapyrusUri::Unknown {
            reason: format!(
                "the link's path {file:?} contains '..', which would leave the library"
            ),
        };
    }
    if !path.is_absolute() {
        return PapyrusUri::Unknown {
            reason: format!("the link's file {file:?} is not an absolute path"),
        };
    }

    PapyrusUri::OpenDocument { path }
}

/// Parses a `papyrus://` link and refuses anything outside `allowed`.
///
/// `allowed` holds the folders and files a link may name: the app's own data
/// directory, and the documents already in the reader's library. Canonicalises
/// paths when they exist on disk so symlinks cannot escape allowed roots.
pub fn parse_papyrus_uri_within(uri: &str, allowed: &[PathBuf]) -> PapyrusUri {
    match parse_papyrus_uri(uri) {
        PapyrusUri::Unknown { reason } => PapyrusUri::Unknown { reason },
        PapyrusUri::OpenDocument { path } => {
            let candidate = canonical_or_self(&path);
            let inside = allowed.iter().any(|root| {
                let norm_root = canonical_or_self(root);
                candidate.starts_with(&norm_root)
            });
            if inside {
                PapyrusUri::OpenDocument { path: candidate }
            } else {
                PapyrusUri::Unknown {
                    reason: format!(
                        "{} is not in the reader's library, so the link was refused",
                        path.display()
                    ),
                }
            }
        }
    }
}

fn canonical_or_self(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

/// The paths a `papyrus://` link is allowed to name.
///
/// The data directory, plus every document the reader has imported. A link
/// that names a file the reader has never opened is refused, because opening
/// it would let a web page ask the app to read any file on the machine.
pub fn allowed_paths(db: &Database, data_dir: &Path) -> AppResult<Vec<PathBuf>> {
    let mut allowed = vec![data_dir.to_path_buf()];
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare("SELECT path FROM documents")?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
    for row in rows {
        allowed.push(PathBuf::from(row?));
    }
    Ok(allowed)
}

/// Parses a link and checks it against the reader's library.
pub fn resolve_papyrus_uri(db: &Database, data_dir: &Path, uri: &str) -> AppResult<PapyrusUri> {
    let allowed = allowed_paths(db, data_dir)?;
    Ok(parse_papyrus_uri_within(uri, &allowed))
}

// ── Where the app keeps its files ────────────────────────────────────────

/// The directory the app keeps its configuration in.
///
/// Portable mode wins: when the portable marker sits beside the executable,
/// everything lives in that folder and nowhere else.
pub fn resolve_data_dir() -> PathBuf {
    portable_config_dir().unwrap_or_else(standard_data_dir)
}

/// The platform's data directory, ignoring portable mode.
///
/// Delegates rather than re-deriving: three copies of this derivation already
/// exist and a fourth would be a fourth place to forget.
pub fn standard_data_dir() -> PathBuf {
    crate::services::model_store::platform_data_dir()
}

/// The folder the executable is in, when the platform can say.
pub fn executable_dir() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
}

/// The portable configuration folder, when the app is running as portable.
pub fn portable_config_dir() -> Option<PathBuf> {
    let dir = executable_dir()?;
    if dir.join(PORTABLE_MARKER).is_file() {
        Some(dir.join(PORTABLE_DIR))
    } else {
        None
    }
}

/// Whether the app is running from a folder it travels with, and where its
/// configuration lives.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PortableMode {
    /// Whether the configuration lives beside the executable.
    pub enabled: bool,
    /// Where the configuration lives right now.
    pub config_dir: String,
    /// Where it would live in portable mode, when the executable's folder is
    /// known.
    pub portable_dir: Option<String>,
}

/// Reports whether the app is portable.
pub fn portable_mode(data_dir: &Path) -> AppResult<PortableMode> {
    let portable = portable_config_dir();
    let enabled = portable.as_deref() == Some(data_dir);
    Ok(PortableMode {
        enabled,
        config_dir: data_dir.display().to_string(),
        portable_dir: portable.map(|dir| dir.display().to_string()),
    })
}

/// Turns portable mode on or off.
///
/// Turning it on writes the marker beside the executable and copies the
/// current library across, so the reader does not come back to an empty app.
/// Turning it off removes the marker; the portable folder is left alone,
/// because deleting a copy of someone's library to answer a switch is not
/// something a switch should do behind their back.
///
/// Either way the change takes effect on the next launch, because the
/// database is opened before the frontend exists.
pub fn set_portable_mode(data_dir: &Path, enabled: bool) -> AppResult<PortableMode> {
    let Some(exe) = executable_dir() else {
        return Err(AppError::Other(
            "the executable's folder could not be found, so portable mode cannot be set"
                .to_string(),
        ));
    };
    let marker = exe.join(PORTABLE_MARKER);

    if enabled {
        let target = exe.join(PORTABLE_DIR);
        std::fs::create_dir_all(&target)?;
        let source_db = data_dir.join(DATABASE_FILE);
        let target_db = target.join(DATABASE_FILE);
        if source_db.is_file() && !target_db.exists() {
            copy_database(&source_db, &target_db)?;
        }
        std::fs::write(&marker, b"Papyrus Reader portable configuration\n")?;
    } else {
        match std::fs::remove_file(&marker) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }

    portable_mode(data_dir)
}

/// Copies a database file, consistently.
///
/// Uses SQLite's own backup API rather than a byte copy: a byte copy of a
/// live database can miss the pages still sitting in the write-ahead log, and
/// the copy would open as a corrupt file.
fn copy_database(source: &Path, target: &Path) -> AppResult<()> {
    let src = Connection::open(source)?;
    let mut dst = Connection::open(target)?;
    let backup = rusqlite::backup::Backup::new(&src, &mut dst)?;
    backup.run_to_completion(256, Duration::from_millis(0), None)?;
    Ok(())
}

// ── Settings, exported and imported ──────────────────────────────────────

/// The file an export writes and an import reads.
///
/// Camel case because this is a *document* a reader may open in a text
/// editor, not an IPC payload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsFile {
    /// The version of the app that wrote the file.
    pub app_version: String,
    /// The database schema the settings were taken from.
    pub schema_version: i32,
    /// When the file was written.
    pub exported_at: String,
    /// The settings themselves.
    pub settings: BTreeMap<String, String>,
}

/// What an import would change.
///
/// A diff rather than a replacement, so the reader sees what would happen
/// before it happens. A silent overwrite of somebody's settings is the
/// failure this shape exists to prevent.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SettingsDiff {
    /// Keys the import would set to a different value.
    pub changed: Vec<String>,
    /// Keys the import would set to the value they already hold.
    pub unchanged: Vec<String>,
    /// Keys the import refused, each with the reason it was refused.
    pub rejected: Vec<(String, String)>,
}

/// The shape an imported file is read into.
///
/// The values stay [`serde_json::Value`] on the way in, because one malformed
/// value must not reject the whole file: it is refused on its own, with a
/// reason, and the rest of the file still applies.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IncomingSettingsFile {
    /// The database schema the file was written against.
    ///
    /// Optional: a file with no schema version is read as an older one, and
    /// the settings table is key and value, so an older file still applies.
    #[serde(default)]
    schema_version: Option<i32>,
    /// The settings themselves.
    settings: BTreeMap<String, serde_json::Value>,
}

/// Every stored setting, in key order.
///
/// Read with SQL rather than through [`crate::services::settings`] because
/// that module exposes one key at a time and this needs the whole table. The
/// *write* path still goes through `settings::set`, so there is exactly one
/// place in the app that writes a setting.
fn read_all_settings(db: &Database) -> AppResult<BTreeMap<String, String>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare("SELECT key, value FROM settings ORDER BY key")?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    let mut all = BTreeMap::new();
    for row in rows {
        let (key, value) = row?;
        all.insert(key, value);
    }
    Ok(all)
}

/// Every setting, as a JSON file the reader can keep.
pub fn export_settings(db: &Database) -> AppResult<String> {
    let file = SettingsFile {
        app_version: version(),
        schema_version: CURRENT_VERSION,
        exported_at: Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true),
        settings: read_all_settings(db)?,
    };
    Ok(serde_json::to_string_pretty(&file)?)
}

/// Turns one imported value into the text the settings table stores.
///
/// The reason a value is refused says what is wrong with it, because the
/// reader is the one who has to fix it.
fn validate_setting(key: &str, value: &serde_json::Value) -> Result<String, String> {
    if key.is_empty() {
        return Err("a setting key cannot be empty".to_string());
    }
    if key.len() > MAX_SETTING_KEY_BYTES {
        return Err(format!(
            "the key is longer than {MAX_SETTING_KEY_BYTES} bytes"
        ));
    }
    if key.chars().any(char::is_control) {
        return Err("a setting key cannot contain control characters".to_string());
    }

    let text = match value {
        serde_json::Value::String(text) => text.clone(),
        serde_json::Value::Number(number) => number.to_string(),
        serde_json::Value::Bool(flag) => flag.to_string(),
        serde_json::Value::Null => {
            return Err("a setting cannot be null".to_string());
        }
        serde_json::Value::Array(_) | serde_json::Value::Object(_) => {
            return Err("a setting must hold one value, not a list or an object".to_string());
        }
    };

    if text.len() > MAX_SETTING_VALUE_BYTES {
        return Err(format!(
            "the value is longer than {MAX_SETTING_VALUE_BYTES} bytes"
        ));
    }
    Ok(text)
}

/// Reads a settings file and works out what it would change.
///
/// With `apply` false nothing is written: the diff is the answer. With
/// `apply` true the changed settings are written and the rejected ones are
/// not, so one malformed value costs the reader that value and nothing else.
///
/// # Errors
/// [`AppError::InvalidArgument`] when the file is not a settings file at all,
/// or when it was written by a newer version of the app than this one.
pub fn import_settings(db: &Database, json: &str, apply: bool) -> AppResult<SettingsDiff> {
    let incoming: IncomingSettingsFile = serde_json::from_str(json).map_err(|e| {
        AppError::InvalidArgument(format!("that is not a Papyrus settings file: {e}"))
    })?;

    if let Some(schema) = incoming.schema_version {
        if schema > CURRENT_VERSION {
            return Err(AppError::InvalidArgument(format!(
                "the file was written by a newer Papyrus (settings schema {schema}); \
                 this build reads schema {CURRENT_VERSION}"
            )));
        }
    }

    let current = read_all_settings(db)?;
    let mut diff = SettingsDiff::default();

    for (key, value) in &incoming.settings {
        match validate_setting(key, value) {
            Err(reason) => diff.rejected.push((key.clone(), reason)),
            Ok(text) => match current.get(key) {
                Some(existing) if *existing == text => diff.unchanged.push(key.clone()),
                _ => {
                    diff.changed.push(key.clone());
                    if apply {
                        settings::set(db, key, &text)?;
                    }
                }
            },
        }
    }

    Ok(diff)
}

// ── The performance report ───────────────────────────────────────────────

/// What the app knows about its own size and speed.
///
/// Every number is optional and `None` means **not measured**. A heap size of
/// zero would be a claim the app is not making.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct PerformanceSnapshot {
    /// Bytes the process is using on the heap.
    pub heap_bytes: Option<u64>,
    /// Bytes the full-text search index occupies.
    pub index_bytes: Option<u64>,
    /// Bytes of cached narration audio.
    pub cache_bytes: Option<u64>,
    /// How long the last page render took, in milliseconds.
    pub last_render_ms: Option<f64>,
    /// Bytes the database and its write-ahead log occupy on disk.
    pub database_bytes: Option<u64>,
}

/// Measures the app.
///
/// The search index and the audio cache are measured from the database, where
/// they actually live; the database's own footprint is measured from the
/// filesystem. The heap is not measured, because this build has no portable
/// way to measure it, and a made-up number would be worse than none.
pub fn performance_snapshot(db: &Database, data_dir: &Path) -> AppResult<PerformanceSnapshot> {
    Ok(PerformanceSnapshot {
        heap_bytes: None,
        index_bytes: search_index_bytes(db)?,
        cache_bytes: audio_cache_bytes(db)?,
        last_render_ms: None,
        database_bytes: database_bytes(data_dir),
    })
}

/// The bytes the full-text search index occupies.
///
/// Measured with SQLite's `dbstat` virtual table, which reports the pages
/// each table owns. `dbstat` is a build option: when it is missing the size
/// is reported as *not measured* rather than as zero.
fn search_index_bytes(db: &Database) -> AppResult<Option<u64>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let sql = "SELECT COALESCE(SUM(pgsize), 0) FROM dbstat \
               WHERE name GLOB 'search_index*' OR name GLOB 'annotation_search*'";
    match conn.query_row(sql, [], |row| row.get::<_, i64>(0)) {
        Ok(bytes) => Ok(Some(u64::try_from(bytes).unwrap_or(0))),
        Err(_) => Ok(None),
    }
}

/// The bytes of cached narration audio.
fn audio_cache_bytes(db: &Database) -> AppResult<Option<u64>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let bytes: i64 = conn.query_row(
        "SELECT COALESCE(SUM(byte_size), 0) FROM audio_chunks",
        [],
        |row| row.get(0),
    )?;
    Ok(Some(u64::try_from(bytes).unwrap_or(0)))
}

/// The bytes the database and its write-ahead log occupy.
fn database_bytes(data_dir: &Path) -> Option<u64> {
    let main = data_dir.join(DATABASE_FILE);
    let mut total = std::fs::metadata(&main).ok()?.len();
    let wal = data_dir.join(format!("{DATABASE_FILE}-wal"));
    if let Ok(meta) = std::fs::metadata(&wal) {
        total += meta.len();
    }
    Some(total)
}

// ── The app's log ────────────────────────────────────────────────────────

/// How loud a log entry is.
///
/// Ordered by severity, so "at least this loud" is a comparison rather than
/// a set of cases.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LogLevel {
    /// Everything.
    Trace,
    /// Detail useful when hunting a bug.
    Debug,
    /// Ordinary progress.
    Info,
    /// Something odd but not broken.
    Warn,
    /// Something broke.
    Error,
}

impl LogLevel {
    /// Reads a level from text.
    pub fn parse(text: &str) -> Option<Self> {
        match text.trim().to_ascii_lowercase().as_str() {
            "trace" => Some(LogLevel::Trace),
            "debug" => Some(LogLevel::Debug),
            "info" => Some(LogLevel::Info),
            "warn" | "warning" => Some(LogLevel::Warn),
            "error" => Some(LogLevel::Error),
            _ => None,
        }
    }
}

/// The level as the words a reader would use.
///
/// A level that cannot be written into a message is a level every caller
/// has to convert by hand, and the conversions drift.
impl std::fmt::Display for LogLevel {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let text = match self {
            LogLevel::Trace => "trace",
            LogLevel::Debug => "debug",
            LogLevel::Info => "info",
            LogLevel::Warn => "warn",
            LogLevel::Error => "error",
        };
        f.write_str(text)
    }
}

/// One line of the app's log.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LogEntry {
    /// When it happened.
    pub timestamp: String,
    /// How loud it was.
    pub level: LogLevel,
    /// Which part of the app said it.
    pub target: String,
    /// What it said.
    pub message: String,
}

/// Where the app's log lives.
pub fn log_file_path(data_dir: &Path) -> PathBuf {
    data_dir.join("logs").join("papyrus.log")
}

/// Reads one line of the log.
///
/// The format is `timestamp|LEVEL|target|message`, written by
/// [`init_logging`]. A line that does not match is not an error: the log may
/// hold something else, and a reader looking at a log wants the entries, not
/// a complaint about a stray line.
pub fn parse_log_line(line: &str) -> Option<LogEntry> {
    let mut parts = line.splitn(4, '|');
    let timestamp = parts.next()?.trim().to_string();
    let level = LogLevel::parse(parts.next()?)?;
    let target = parts.next()?.trim().to_string();
    let message = parts.next()?.trim_end().to_string();
    if timestamp.is_empty() {
        return None;
    }
    Some(LogEntry {
        timestamp,
        level,
        target,
        message,
    })
}

/// The app's log, filtered by level.
///
/// `level` is a *floor*: `Some(Info)` keeps the info, warn and error entries.
/// A missing log file is an empty list, not an error — the reader has not hit
/// a problem, the app simply has nothing to show.
///
/// The entries come back oldest first and the newest `limit` are kept, so a
/// log viewer reads like a terminal.
/// Maximum size of `papyrus.log` before rotating to `papyrus.log.1`.
const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;
/// Maximum bytes read from the tail of `papyrus.log` per call.
const MAX_LOG_READ_BYTES: u64 = 1024 * 1024;

pub fn log_entries(
    data_dir: &Path,
    level: Option<LogLevel>,
    limit: usize,
) -> AppResult<Vec<LogEntry>> {
    use std::io::{Read, Seek, SeekFrom};

    let path = log_file_path(data_dir);
    let mut file = match std::fs::File::open(&path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
    };

    let file_len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let skip_first_partial = file_len > MAX_LOG_READ_BYTES;
    if skip_first_partial {
        let start = file_len - MAX_LOG_READ_BYTES;
        file.seek(SeekFrom::Start(start))?;
    }
    let mut buf = Vec::new();
    file.take(MAX_LOG_READ_BYTES).read_to_end(&mut buf)?;
    let text = String::from_utf8_lossy(&buf);

    let lines = text.lines();
    let mut entries: Vec<LogEntry> = if skip_first_partial {
        lines.skip(1).filter_map(parse_log_line).collect()
    } else {
        lines.filter_map(parse_log_line).collect()
    };
    if let Some(floor) = level {
        entries.retain(|entry| entry.level >= floor);
    }
    if entries.len() > limit {
        let excess = entries.len() - limit;
        entries.drain(..excess);
    }
    Ok(entries)
}

/// Writes the app's log to a file with size-capped rotation.
struct FileLogger {
    path: PathBuf,
    file: Mutex<(std::fs::File, u64)>,
}

impl FileLogger {
    fn rotated_path(path: &Path) -> PathBuf {
        let name = path
            .file_name()
            .map(|n| format!("{}.1", n.to_string_lossy()))
            .unwrap_or_else(|| "papyrus.log.1".to_string());
        path.with_file_name(name)
    }

    fn rotate_if_needed(&self, state: &mut (std::fs::File, u64), next_len: u64) {
        if state.1.saturating_add(next_len) <= MAX_LOG_BYTES {
            return;
        }
        let backup = Self::rotated_path(&self.path);
        let _ = std::fs::remove_file(&backup);
        let _ = std::fs::rename(&self.path, &backup);
        if let Ok(fresh) = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&self.path)
        {
            *state = (fresh, 0);
        }
    }
}

impl log::Log for FileLogger {
    fn enabled(&self, metadata: &log::Metadata<'_>) -> bool {
        metadata.level() <= log::Level::Info
    }

    fn log(&self, record: &log::Record<'_>) {
        if !self.enabled(record.metadata()) {
            return;
        }
        let line = format!(
            "{}|{}|{}|{}\n",
            Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
            record.level(),
            record.target(),
            record.args()
        );
        if let Ok(mut state) = self.file.lock() {
            self.rotate_if_needed(&mut state, line.len() as u64);
            use std::io::Write;
            if state.0.write_all(line.as_bytes()).is_ok() {
                state.1 = state.1.saturating_add(line.len() as u64);
            }
        }
    }

    fn flush(&self) {
        if let Ok(mut state) = self.file.lock() {
            use std::io::Write;
            let _ = state.0.flush();
        }
    }
}

/// Starts writing the app's log to `<data dir>/logs/papyrus.log`.
///
/// Returns whether it worked. A failure is not fatal: the app runs fine
/// without a log file, and the log viewer shows nothing.
pub fn init_logging(data_dir: &Path) -> bool {
    let path = log_file_path(data_dir);
    if let Some(parent) = path.parent() {
        if std::fs::create_dir_all(parent).is_err() {
            return false;
        }
    }
    let Ok(file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    else {
        return false;
    };
    let size = file.metadata().map(|m| m.len()).unwrap_or(0);
    let logger = FileLogger {
        path,
        file: Mutex::new((file, size)),
    };
    if log::set_boxed_logger(Box::new(logger)).is_err() {
        // Another logger is already installed. Not an error: the app is
        // running, and somebody else's logger is doing the writing.
        return false;
    }
    log::set_max_level(log::LevelFilter::Info);
    true
}

// ── The factory reset ────────────────────────────────────────────────────

/// What a factory reset would delete.
///
/// The preview and the reset read the same list, so a reset cannot delete
/// something the reader was not shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResetPreview {
    /// The library: documents, annotations, bookmarks, notes, study history.
    pub database: bool,
    /// The reader's stored preferences.
    pub settings: bool,
    /// Cached narration audio and rendered page images.
    pub cache: bool,
    /// The dated database backups.
    pub backups: bool,
}

impl ResetPreview {
    /// Whether anything would be deleted at all.
    pub fn is_empty(&self) -> bool {
        !self.database && !self.settings && !self.cache && !self.backups
    }
}

/// The folder cached files live in.
fn cache_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("cache")
}

/// Lists the tables a reset empties.
///
/// Every table the app owns except the two that are handled on their own —
/// `settings` and `audio_chunks` — and except the shadow tables SQLite
/// creates behind a virtual table, which cannot be written to directly.
fn deletable_tables(conn: &Connection) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
    })?;

    let mut tables: Vec<String> = Vec::new();
    let mut virtual_tables: Vec<String> = Vec::new();
    for row in rows {
        let (name, sql) = row?;
        if sql
            .as_deref()
            .is_some_and(|sql| sql.to_ascii_uppercase().contains("VIRTUAL TABLE"))
        {
            virtual_tables.push(name.clone());
        }
        tables.push(name);
    }
    drop(stmt);

    for virtual_table in &virtual_tables {
        for suffix in ["_data", "_idx", "_docsize", "_config", "_content"] {
            let shadow = format!("{virtual_table}{suffix}");
            tables.retain(|name| *name != shadow);
        }
    }
    tables.retain(|name| name != "settings" && name != "audio_chunks");
    tables.sort();
    Ok(tables)
}

/// Whether a table name may be interpolated into a statement.
///
/// The names come from SQLite's own catalogue, not from a caller, so this is
/// a belt-and-braces check: only a plain identifier can ever be interpolated.
fn is_safe_identifier(name: &str) -> bool {
    !name.is_empty()
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        && !name.starts_with(|c: char| c.is_ascii_digit())
}

/// Empties the library, leaving the settings and the audio cache alone.
fn clear_library(db: &Database) -> AppResult<()> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let tables = deletable_tables(&conn)?;
    conn.execute_batch("BEGIN IMMEDIATE; PRAGMA defer_foreign_keys = ON;")?;
    let outcome = (|| -> AppResult<()> {
        for table in tables {
            if !is_safe_identifier(&table) {
                return Err(AppError::Other(format!(
                    "the table name {table:?} is not a plain identifier"
                )));
            }
            conn.execute(&format!("DELETE FROM {table}"), [])?;
        }
        Ok(())
    })();
    match outcome {
        Ok(()) => {
            conn.execute_batch("COMMIT;")?;
            Ok(())
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(e)
        }
    }
}

/// Empties the settings table.
fn clear_settings(db: &Database) -> AppResult<()> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    conn.execute("DELETE FROM settings", [])?;
    Ok(())
}

/// Empties the audio cache and removes the on-disk cache folder.
fn clear_cache(db: &Database, data_dir: &Path) -> AppResult<()> {
    {
        let conn = db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute("DELETE FROM audio_chunks", [])?;
    }
    let dir = cache_dir(data_dir);
    if dir.is_dir() {
        std::fs::remove_dir_all(&dir)?;
    }
    Ok(())
}

/// Removes every dated backup.
fn remove_backups(data_dir: &Path) -> AppResult<()> {
    let dir = crate::services::backup::backups_dir(data_dir);
    if dir.is_dir() {
        std::fs::remove_dir_all(&dir)?;
    }
    Ok(())
}

/// What a factory reset would delete.
///
/// Every flag is *whether there is something to delete*, so the preview names
/// only what actually exists.
pub fn factory_reset_preview(db: &Database, data_dir: &Path) -> AppResult<ResetPreview> {
    let library = library_has_content(db)?;
    let settings_count: i64 = {
        let conn = db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        conn.query_row("SELECT COUNT(*) FROM settings", [], |row| row.get(0))?
    };
    let cache_bytes = audio_cache_bytes(db)?.unwrap_or(0);

    Ok(ResetPreview {
        database: library,
        settings: settings_count > 0,
        cache: cache_bytes > 0 || cache_dir(data_dir).is_dir(),
        backups: crate::services::backup::backups_dir(data_dir).is_dir(),
    })
}

/// Whether the library holds anything.
fn library_has_content(db: &Database) -> AppResult<bool> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let tables = deletable_tables(&conn)?;
    for table in tables {
        if !is_safe_identifier(&table) {
            continue;
        }
        let count: i64 = conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
            row.get(0)
        })?;
        if count > 0 {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Deletes everything the preview named.
///
/// The `confirmed` flag has to be true. When it is not, nothing is deleted —
/// not the database, not the settings, not the cache, not the backups — and
/// the call says so.
pub fn factory_reset(db: &Database, data_dir: &Path, confirmed: bool) -> AppResult<()> {
    if !confirmed {
        return Err(AppError::InvalidArgument(
            "the factory reset was not confirmed, so nothing was deleted".to_string(),
        ));
    }

    let preview = factory_reset_preview(db, data_dir)?;
    if preview.database {
        clear_library(db)?;
    }
    if preview.settings {
        clear_settings(db)?;
    }
    if preview.cache {
        clear_cache(db, data_dir)?;
    }
    if preview.backups {
        remove_backups(data_dir)?;
    }
    Ok(())
}

// ── The backup schedule ──────────────────────────────────────────────────

/// Whether a backup is due.
///
/// `newest` is when the last backup was taken. No backup at all means one is
/// due now. The rule is the whole of the schedule, and it is pure, so it can
/// be tested without waiting a week.
pub fn backup_is_due(newest: Option<DateTime<Utc>>, now: DateTime<Utc>) -> bool {
    match newest {
        None => true,
        Some(taken) => (now - taken).num_days() >= BACKUP_INTERVAL_DAYS,
    }
}

/// Starts the thread that takes the weekly backup.
///
/// The thread checks shortly after startup so a long-overdue backup does not
/// have to wait a full hour, then wakes once an hour, asks whether a backup is
/// due, and takes one when it is. It holds no lock while it sleeps, and it does
/// nothing at all when the newest backup is recent.
pub fn start_backup_scheduler(db: Database, data_dir: PathBuf, keep: usize) {
    std::thread::spawn(move || {
        let mut initial_wait = Duration::from_secs(30);
        loop {
            std::thread::sleep(initial_wait);
            initial_wait = Duration::from_secs(3600);
            let due = match crate::services::backup::list_backups(&data_dir) {
                Ok(backups) => backup_is_due(backups.first().map(|b| b.created_at), Utc::now()),
                Err(err) => {
                    log::warn!("backup scheduler failed to list backups: {err}");
                    false
                }
            };
            if due {
                if let Err(err) = crate::services::backup::backup(&db, &data_dir, keep) {
                    log::warn!("backup scheduler failed to create backup: {err}");
                }
            }
        }
    });
}

// ── The file's own helpers ───────────────────────────────────────────────

/// The stamp a backup file name carries: `YYYYMMDDTHHMMSSmmmZ`.
///
/// Millisecond precision because two backups taken in the same second must
/// not share a name: the second one would overwrite the first and the reader
/// would silently lose a backup.
pub fn backup_stamp(now: DateTime<Utc>) -> String {
    format!(
        "{}{:03}Z",
        now.format("%Y%m%dT%H%M%S"),
        now.timestamp_subsec_millis()
    )
}

/// Reads the stamp back out of a backup file name.
///
/// Parsed by slicing rather than by a format string, so the shape of a file
/// name is written down in one place and cannot drift from the parser.
pub fn parse_backup_stamp(name: &str) -> Option<DateTime<Utc>> {
    let rest = name.strip_prefix("papyrus-")?.strip_suffix(".db")?;
    if rest.len() != 19 {
        return None;
    }
    if rest.as_bytes()[8] != b'T' || rest.as_bytes()[18] != b'Z' {
        return None;
    }
    let date = NaiveDate::parse_from_str(&rest[0..8], "%Y%m%d").ok()?;
    let time = NaiveTime::parse_from_str(&rest[9..15], "%H%M%S").ok()?;
    let millis: u32 = rest[15..18].parse().ok()?;
    let naive = NaiveDateTime::new(date, time) + TimeDelta::milliseconds(i64::from(millis));
    Some(DateTime::from_naive_utc_and_offset(naive, Utc))
}

// ── The maintenance tool ──────────────────────────────────────────────────

/// What the maintenance tool did, and what it reclaimed.
///
/// Feature 1006. The numbers are *measured*, not estimated: the size before
/// and the size after are both read from the filesystem, so the reclaimed
/// figure is the difference between two facts.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct MaintenanceReport {
    /// Bytes the database and its write-ahead log occupied before.
    pub bytes_before: u64,
    /// Bytes they occupy after.
    pub bytes_after: u64,
    /// How long the whole run took, in milliseconds.
    pub elapsed_ms: u64,
    /// Whether the database's own optimiser ran.
    ///
    /// `VACUUM` always runs; `PRAGMA optimize` is advisory and SQLite may
    /// decline it, so the answer is whether it was *asked for* or whether it
    /// *ran*.
    pub optimizer_ran: bool,
    /// How many rows the integrity check examined.
    pub integrity_rows: u64,
}

impl MaintenanceReport {
    /// Bytes the run reclaimed.
    ///
    /// A negative number means the database grew, which is what a first
    /// `VACUUM` after a burst of deletes often does. It is reported as it
    /// happened rather than clamped to zero.
    pub fn reclaimed(&self) -> i64 {
        i64::try_from(self.bytes_before)
            .unwrap_or(i64::MAX)
            .saturating_sub(i64::try_from(self.bytes_after).unwrap_or(i64::MAX))
    }
}

/// Runs the database's own maintenance and reports what it reclaimed.
///
/// Feature 1006. Three things happen, in this order, because the order
/// matters: the write-ahead log is checkpointed so its pages land in the main
/// database, the optimiser is asked for its advice, and only then is the
/// database vacuumed — because a vacuum after a checkpoint reclaims the space
/// the checkpoint released.
///
/// The vacuum runs inside a transaction SQLite permits, and the whole thing is
/// timed so the report says how long the reader waited.
pub fn maintenance(db: &Database, data_dir: &Path) -> AppResult<MaintenanceReport> {
    let started = std::time::Instant::now();
    let bytes_before = database_bytes(data_dir).unwrap_or(0);

    let optimizer_ran = {
        let conn = db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        // The checkpoint folds the write-ahead log back into the database.
        // It fails when a reader holds a read transaction open, which is not
        // an error worth stopping a maintenance run for.
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        conn.execute_batch("PRAGMA optimize;")?;
        true
    };

    {
        let conn = db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute_batch("VACUUM;")?;
    }

    let bytes_after = database_bytes(data_dir).unwrap_or(bytes_before);
    let integrity_rows = integrity_check_rows(db)?;

    Ok(MaintenanceReport {
        bytes_before,
        bytes_after,
        elapsed_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        optimizer_ran,
        integrity_rows,
    })
}

/// How many rows the integrity check looked at.
///
/// SQLite's `PRAGMA integrity_check` returns one row per problem, and a
/// single row reading `ok` when the database is sound. The count is
/// therefore the number of rows that are *not* "ok", which is the number a
/// reader wants — a sound database reports zero, not one.
fn integrity_check_rows(db: &Database) -> AppResult<u64> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare("PRAGMA integrity_check;")?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
    let mut count = 0u64;
    for row in rows {
        let verdict = row?;
        if !verdict.trim().eq_ignore_ascii_case("ok") {
            count += 1;
        }
    }
    Ok(count)
}

// ── The crash report ──────────────────────────────────────────────────────

/// A crash report the reader can look at before deciding to send it.
///
/// Feature 1011. The app never sends anything by itself: this is a *preview*,
/// and the reader copies it, edits it, or deletes it. A crash reporter that
/// phones home without being asked is not a preview.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CrashReport {
    /// The app's version.
    pub app_version: String,
    /// The database schema the app was running against.
    pub schema_version: i32,
    /// The operating system, as the app sees it.
    pub platform: String,
    /// How the app was started.
    pub portable: bool,
    /// The recent log entries, newest last.
    pub log: Vec<LogEntry>,
    /// The performance numbers at the time of the report.
    pub performance: PerformanceSnapshot,
}

impl CrashReport {
    /// The report as the plain text a reader would paste into an email.
    ///
    /// Plain text because the reader edits it before it goes anywhere, and a
    /// report that cannot be edited cannot have a name and an address removed
    /// from it.
    pub fn to_text(&self) -> String {
        let mut out = String::new();
        out.push_str(&format!(
            "Papyrus Reader {} (schema {})\n",
            self.app_version, self.schema_version
        ));
        out.push_str(&format!("Platform: {}\n", self.platform));
        out.push_str(&format!("Portable mode: {}\n", self.portable));
        out.push_str("\nPerformance\n");
        out.push_str(&format!(
            "  Database: {} bytes\n",
            self.performance
                .database_bytes
                .map(|b| b.to_string())
                .unwrap_or_else(|| "not measured".to_string())
        ));
        out.push_str(&format!(
            "  Search index: {} bytes\n",
            self.performance
                .index_bytes
                .map(|b| b.to_string())
                .unwrap_or_else(|| "not measured".to_string())
        ));
        out.push_str(&format!(
            "  Audio cache: {} bytes\n",
            self.performance
                .cache_bytes
                .map(|b| b.to_string())
                .unwrap_or_else(|| "not measured".to_string())
        ));
        if !self.log.is_empty() {
            out.push_str("\nRecent log\n");
            for entry in &self.log {
                out.push_str(&format!(
                    "  {} [{}] {}: {}\n",
                    entry.timestamp, entry.level, entry.target, entry.message
                ));
            }
        }
        out
    }
}

/// Builds the crash report the reader is about to look at.
///
/// Feature 1011. The report is *assembled*, not *sent*: there is no network
/// call anywhere in this function, and the reader decides what leaves the
/// machine.
pub fn crash_report_preview(
    db: &Database,
    data_dir: &Path,
    log_lines: usize,
) -> AppResult<CrashReport> {
    let performance = performance_snapshot(db, data_dir)?;
    Ok(CrashReport {
        app_version: version(),
        schema_version: CURRENT_VERSION,
        platform: std::env::consts::OS.to_string(),
        portable: portable_mode(data_dir)
            .map(|mode| mode.enabled)
            .unwrap_or(false),
        log: log_entries(data_dir, Some(LogLevel::Warn), log_lines)?,
        performance,
    })
}

// ── The experiment opt-out ────────────────────────────────────────────────

/// The settings key the experiment opt-out is stored under.
const OPT_OUT_KEY: &str = "experiments.opt_out";

/// Whether the reader has opted out of the app's experiments.
///
/// Feature 1027. The default is `false` — the reader is *in* the experiments
/// until they say otherwise, because an opt-out that is on by default is not
/// an opt-out.
pub fn ab_test_opt_out(db: &Database) -> AppResult<bool> {
    let raw = settings::get_or_default(db, OPT_OUT_KEY, "false")?;
    Ok(raw.trim().eq_ignore_ascii_case("true"))
}

/// Sets the experiment opt-out and returns the value now in force.
///
/// Feature 1027. The returned value is the one that was actually stored, so a
/// caller never has to guess what the setting now says.
pub fn set_ab_test_opt_out(db: &Database, opted_out: bool) -> AppResult<bool> {
    settings::set(db, OPT_OUT_KEY, if opted_out { "true" } else { "false" })?;
    Ok(opted_out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    /// An absolute path, on every platform.
    fn absolute(name: &str) -> String {
        std::env::temp_dir().join(name).display().to_string()
    }

    // ── The command line ─────────────────────────────────────────────────

    #[test]
    fn no_arguments_prints_the_usage() {
        assert_eq!(parse_command_line(&[]).action, Action::Help);
    }

    #[test]
    fn help_and_version_are_asked_for_by_name() {
        for flag in ["--help", "-h"] {
            assert_eq!(
                parse_command_line(&args(&[flag])).action,
                Action::Help,
                "{flag} must print the usage"
            );
        }
        for flag in ["--version", "-V"] {
            assert_eq!(
                parse_command_line(&args(&[flag])).action,
                Action::Version,
                "{flag} must print the version"
            );
        }
    }

    #[test]
    fn a_bare_path_opens_that_document() {
        let cli = parse_command_line(&args(&["/books/a.pdf"]));
        assert_eq!(cli.action, Action::Open);
        assert_eq!(cli.path, Some(PathBuf::from("/books/a.pdf")));
    }

    #[test]
    fn an_unknown_flag_is_an_error_that_names_the_flag() {
        let cli = parse_command_line(&args(&["--wat"]));
        match cli.action {
            Action::Error(reason) => assert!(
                reason.contains("--wat"),
                "the error must name the flag, got {reason}"
            ),
            other => panic!("an unknown flag must be an error, got {other:?}"),
        }
    }

    #[test]
    fn two_documents_are_refused_rather_than_one_of_them_being_chosen() {
        let cli = parse_command_line(&args(&["/a.pdf", "/b.pdf"]));
        assert!(
            matches!(cli.action, Action::Error(_)),
            "got {:?}",
            cli.action
        );
    }

    #[test]
    fn a_url_is_a_target_the_reader_can_hand_the_app() {
        let cli = parse_command_line(&args(&["https://example.invalid/a.pdf"]));
        assert_eq!(cli.action, Action::Open);
        assert!(cli.target_is_url(), "an https target is a URL");
        assert!(
            !parse_command_line(&args(&["C:/books/a.pdf"])).target_is_url(),
            "a Windows path is not a URL"
        );
        assert!(!looks_like_url("://no-scheme"));
    }

    // ── The URI scheme ───────────────────────────────────────────────────

    #[test]
    fn a_link_that_names_an_absolute_file_is_understood() {
        let file = absolute("book.pdf");
        let uri = parse_papyrus_uri(&format!("papyrus://open?file={file}"));
        match uri {
            PapyrusUri::OpenDocument { path } => {
                assert_eq!(path, PathBuf::from(&file));
            }
            PapyrusUri::Unknown { reason } => panic!("the link must be read: {reason}"),
        }
    }

    #[test]
    fn a_link_that_tries_to_leave_the_library_is_refused_by_name() {
        let uri = parse_papyrus_uri("papyrus://open?file=../../etc/passwd");
        match uri {
            PapyrusUri::Unknown { reason } => assert!(
                reason.contains(".."),
                "the reason must name the traversal, got {reason}"
            ),
            other => panic!("the link must be refused, got {other:?}"),
        }
    }

    #[test]
    fn a_link_with_no_file_is_refused() {
        match parse_papyrus_uri("papyrus://open") {
            PapyrusUri::Unknown { reason } => {
                assert!(reason.contains("file"), "got {reason}");
            }
            other => panic!("the link must be refused, got {other:?}"),
        }
    }

    #[test]
    fn another_scheme_and_another_action_are_refused() {
        assert!(matches!(
            parse_papyrus_uri("https://example.invalid/a.pdf"),
            PapyrusUri::Unknown { .. }
        ));
        assert!(matches!(
            parse_papyrus_uri("papyrus://delete?file=/a.pdf"),
            PapyrusUri::Unknown { .. }
        ));
    }

    #[test]
    fn a_link_outside_the_allowed_paths_is_refused() {
        // Absolute paths, on every platform: the check under test is the
        // containment one, not the "is it absolute" one.
        let root = std::env::temp_dir().join("papyrus-library");
        let allowed = vec![root.clone()];

        let inside = root.join("a.pdf");
        let uri = format!("papyrus://open?file={}", inside.display());
        match parse_papyrus_uri_within(&uri, &allowed) {
            PapyrusUri::OpenDocument { .. } => {}
            PapyrusUri::Unknown { reason } => panic!("the link must be read: {reason}"),
        }

        let outside = std::env::temp_dir().join("papyrus-elsewhere").join("a.pdf");
        let uri = format!("papyrus://open?file={}", outside.display());
        match parse_papyrus_uri_within(&uri, &allowed) {
            PapyrusUri::Unknown { reason } => assert!(
                reason.contains("library"),
                "the reason must say the link was refused, got {reason}"
            ),
            other => panic!("the link must be refused, got {other:?}"),
        }
    }

    #[test]
    fn a_folder_whose_name_starts_the_same_way_is_not_inside_it() {
        let root = std::env::temp_dir().join("papyrus-library");
        let allowed = vec![root.clone()];
        let sibling = std::env::temp_dir()
            .join("papyrus-library-evil")
            .join("a.pdf");
        let uri = format!("papyrus://open?file={}", sibling.display());
        match parse_papyrus_uri_within(&uri, &allowed) {
            PapyrusUri::Unknown { .. } => {}
            other => panic!("the link must be refused, got {other:?}"),
        }
    }

    // ── The log ──────────────────────────────────────────────────────────

    #[test]
    fn a_log_line_is_read_into_its_parts() {
        let entry = parse_log_line("2026-10-21T06:00:00.000Z|INFO|papyrus_reader|started")
            .expect("the line is read");
        assert_eq!(entry.level, LogLevel::Info);
        assert_eq!(entry.target, "papyrus_reader");
        assert_eq!(entry.message, "started");
    }

    #[test]
    fn a_line_that_is_not_a_log_line_is_skipped_rather_than_failing() {
        assert!(parse_log_line("not a log line").is_none());
        assert!(parse_log_line("2026-10-21T06:00:00.000Z|SHOUT|papyrus_reader|x").is_none());
    }

    #[test]
    fn a_message_may_contain_the_separator() {
        let entry = parse_log_line("2026-10-21T06:00:00.000Z|ERROR|papyrus_reader|a|b|c")
            .expect("the line is read");
        assert_eq!(entry.message, "a|b|c");
    }

    #[test]
    fn the_levels_are_ordered_by_how_loud_they_are() {
        assert!(LogLevel::Error > LogLevel::Warn);
        assert!(LogLevel::Warn > LogLevel::Info);
        assert!(LogLevel::Info > LogLevel::Debug);
        assert!(LogLevel::Debug > LogLevel::Trace);
        assert_eq!(LogLevel::parse("WARNING"), Some(LogLevel::Warn));
        assert_eq!(LogLevel::parse("shout"), None);
    }

    // ── The backup schedule ──────────────────────────────────────────────

    #[test]
    fn a_backup_is_due_when_there_has_never_been_one() {
        assert!(backup_is_due(None, Utc::now()));
    }

    #[test]
    fn a_backup_is_not_due_the_day_after_the_last_one() {
        let taken = Utc::now() - TimeDelta::days(1);
        assert!(!backup_is_due(Some(taken), Utc::now()));
    }

    #[test]
    fn a_backup_is_due_a_week_after_the_last_one() {
        let taken = Utc::now() - TimeDelta::days(BACKUP_INTERVAL_DAYS);
        assert!(backup_is_due(Some(taken), Utc::now()));
    }

    // ── The settings file ────────────────────────────────────────────────

    #[test]
    fn a_setting_must_hold_one_value() {
        let one = serde_json::json!("paper");
        assert_eq!(validate_setting("theme", &one).unwrap(), "paper");
        let many = serde_json::json!({ "a": 1 });
        assert!(validate_setting("theme", &many).is_err());
        let none = serde_json::Value::Null;
        assert!(validate_setting("theme", &none).is_err());
        assert!(validate_setting("", &one).is_err());
    }

    #[test]
    fn a_settings_file_carries_the_app_version_and_the_schema_version() {
        let db = Database::open_in_memory().expect("an in-memory database");
        let exported = export_settings(&db).expect("the export");
        let parsed: SettingsFile = serde_json::from_str(&exported).expect("the file is read");
        assert_eq!(parsed.app_version, version());
        assert_eq!(parsed.schema_version, CURRENT_VERSION);
        assert!(parsed.exported_at.ends_with('Z'));
    }

    #[test]
    fn a_file_from_a_newer_schema_is_refused_outright() {
        let db = Database::open_in_memory().expect("an in-memory database");
        let json = format!(
            r#"{{"appVersion":"9.9.9","schemaVersion":{},"settings":{{}}}}"#,
            CURRENT_VERSION + 1
        );
        let error = import_settings(&db, &json, true).unwrap_err();
        assert!(error.to_string().contains("newer Papyrus"), "got {error}");
    }

    // ── The maintenance tool ─────────────────────────────────────────────

    #[test]
    fn a_maintenance_run_reports_a_sound_database() {
        let db = Database::open_in_memory().expect("an in-memory database");
        let dir = std::env::temp_dir().join(format!("papyrus-maint-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("a temporary directory");

        let report = maintenance(&db, &dir).expect("the maintenance run");
        assert_eq!(
            report.integrity_rows, 0,
            "a sound database reports no integrity problems"
        );
        assert!(
            report.optimizer_ran,
            "the optimiser was asked for its advice"
        );
        assert_eq!(
            report.reclaimed(),
            report.bytes_before as i64 - report.bytes_after as i64
        );
    }

    #[test]
    fn a_maintenance_run_leaves_the_settings_alone() {
        let db = Database::open_in_memory().expect("an in-memory database");
        let dir = std::env::temp_dir().join(format!("papyrus-maint-keep-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("a temporary directory");

        settings::set(&db, "theme", "paper").expect("a setting");
        maintenance(&db, &dir).expect("the maintenance run");

        assert_eq!(
            settings::get_or_default(&db, "theme", "").unwrap(),
            "paper",
            "vacuuming the database must not drop the reader's settings"
        );
    }

    // ── The crash report ─────────────────────────────────────────────────

    #[test]
    fn a_crash_report_names_the_app_and_the_schema_it_was_running() {
        let db = Database::open_in_memory().expect("an in-memory database");
        let dir = std::env::temp_dir().join(format!("papyrus-crash-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("a temporary directory");

        let report = crash_report_preview(&db, &dir, 20).expect("the report");
        assert_eq!(report.app_version, version());
        assert_eq!(report.schema_version, CURRENT_VERSION);

        let text = report.to_text();
        assert!(text.contains("Papyrus Reader"), "got {text}");
        assert!(
            text.contains(&format!("schema {CURRENT_VERSION}")),
            "got {text}"
        );
    }

    #[test]
    fn a_crash_report_carries_the_warnings_and_leaves_the_rest_out() {
        let db = Database::open_in_memory().expect("an in-memory database");
        let dir = std::env::temp_dir().join(format!("papyrus-crash-log-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("logs")).expect("a temporary directory");
        std::fs::write(
            dir.join("logs").join("papyrus.log"),
            "2026-01-01T00:00:00.000Z|INFO|app|started\n\
             2026-01-01T00:00:01.000Z|WARN|pdf|a page was odd\n\
             2026-01-01T00:00:02.000Z|ERROR|pdf|a page was very odd\n",
        )
        .expect("the log file");

        let report = crash_report_preview(&db, &dir, 20).expect("the report");
        assert_eq!(report.log.len(), 2, "the info entry is below the floor");
        assert!(report.log.iter().all(|e| e.level >= LogLevel::Warn));
    }

    // ── The experiment opt-out ───────────────────────────────────────────

    #[test]
    fn a_reader_is_in_the_experiments_until_they_opt_out() {
        let db = Database::open_in_memory().expect("an in-memory database");
        assert!(
            !ab_test_opt_out(&db).expect("the setting"),
            "the default is to be in the experiments"
        );
    }

    #[test]
    fn the_opt_out_round_trips_and_can_be_undone() {
        let db = Database::open_in_memory().expect("an in-memory database");
        assert!(set_ab_test_opt_out(&db, true).expect("the opt-out"));
        assert!(ab_test_opt_out(&db).expect("the setting"));
        assert!(!set_ab_test_opt_out(&db, false).expect("the undo"));
        assert!(!ab_test_opt_out(&db).expect("the setting"));
    }

    // ── The reset preview ────────────────────────────────────────────────

    #[test]
    fn a_preview_names_only_what_there_is_to_delete() {
        let db = Database::open_in_memory().expect("an in-memory database");
        let dir = std::env::temp_dir().join(format!("papyrus-preview-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("a temporary directory");

        let preview = factory_reset_preview(&db, &dir).expect("a preview");
        assert!(preview.is_empty(), "a fresh install has nothing to delete");

        settings::set(&db, "theme", "paper").expect("a setting");
        let preview = factory_reset_preview(&db, &dir).expect("a preview");
        assert!(preview.settings, "the preview must name the settings");
        assert!(!preview.database, "an empty library is not named");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_reset_that_was_not_confirmed_deletes_nothing() {
        let db = Database::open_in_memory().expect("an in-memory database");
        settings::set(&db, "theme", "paper").expect("a setting");
        let dir = std::env::temp_dir().join(format!("papyrus-reset-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("a temporary directory");

        let error = factory_reset(&db, &dir, false).expect_err("the reset refuses");
        assert!(error.to_string().contains("not confirmed"), "got {error}");
        assert_eq!(
            settings::get_or_default(&db, "theme", "").unwrap(),
            "paper",
            "the setting must still be there"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}

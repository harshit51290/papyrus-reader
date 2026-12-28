//! Getting the Kokoro voice pack onto the reader's disk (feature 266).
//!
//! [`crate::tts::model_store`] holds every decision — what to fetch, how to
//! prove it, what a resume means. This module is the half that needs the world:
//! the platform data directory, real files, real HTTPS, and the shapes the
//! settings screen renders.
//!
//! # Where things are installed, and why not the repo
//!
//! Into the **platform data directory**, under [`crate::tts::MODEL_SUBDIR`].
//! The recommended quantisation is 92 MB and the voice packs are 27 MB
//! together; neither belongs in a source tree, on any platform, ever. The
//! engine already looks there — `ensure_backend` hands it
//! `data_dir/voices/kokoro` for both the model and the voices — so this is the
//! only location that requires no change to a file this slice does not own.
//!
//! # The data directory is derived, never assumed
//!
//! [`data_dir`] goes through `dirs::data_dir()`, so it is
//! `%APPDATA%\com.papyrus.reader` on Windows,
//! `~/Library/Application Support/com.papyrus.reader` on macOS and
//! `~/.local/share/com.papyrus.reader` on Linux, and whatever the platform
//! offers on mobile. Nothing here hard-codes a separator or a root.
//!
//! # Duplication, stated rather than hidden
//!
//! `lib.rs::data_dir` and `services::tts::data_dir` already exist and both
//! derive this same path. This is the **third** copy, and it should not be.
//! [`lib.rs`](crate) and `services::tts` are fenced to the orchestrator, so the
//! lift cannot be made here; the exact change is in the report for this slice.
//! What *is* done here is the part that is mine: this copy is `pub`, so the
//! other two can be pointed at it with a one-line change each, and a test pins
//! the directory name so a rename cannot leave three different paths behind.
//!
//! # Mobile
//!
//! Android and iOS both allow the app's own data directory and both limit how
//! long a large file may sit there. Nothing here assumes a desktop path: the
//! destination is probed with a real write before a 92 MB download starts, and
//! an unusable destination is reported as a sentence naming the path rather
//! than as a raw `EACCES`. What cannot be done from here — asking the platform
//! to exempt the download from being swept — is an OS-level concern and is
//! called out in the report.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::errors::{AppError, AppResult};
use crate::tts::model_store::{
    self, ArtifactRef, Cancel, KokoroManifest, Source, SourceStream, Store,
};

// Re-exported so the command layer names one module for the whole feature, the
// way `commands::tts` names only `services::tts`.
pub use crate::tts::model_store::{InstallReport, Progress, RemoveReport, StorageUsage};

/// How long one HTTP exchange may take before it is abandoned.
///
/// Generous, because a 92 MB body arrives as one long read on some networks,
/// and bounded, because an unbounded read on a captive portal is a download
/// that never finishes and never fails. Cancellation is the other bound: the
/// reader can stop it at any chunk.
const HTTP_TIMEOUT: Duration = Duration::from_secs(120);

/// The directory name every copy of the data directory agrees on.
pub const DATA_DIR_NAME: &str = "com.papyrus.reader";

// ── The data directory ──────────────────────────────────────────────────

/// The data directory Tauri resolved for this app, when the shell has
/// provided one.
///
/// `dirs::data_dir()` has no answer on Android (there is no `$HOME` to
/// derive from), which used to leave a relative `./com.papyrus.reader`
/// path the sandbox cannot create — the database then failed to open and
/// the app aborted during setup. The shell seeds this from
/// `app.path().app_data_dir()` before anything opens a file; on desktop
/// that is the same directory `dirs` derives, so existing installs keep
/// their library exactly where it is.
static APP_DATA_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// Records the shell-resolved data directory. First call wins; later
/// calls are ignored so the location cannot move mid-run.
pub fn set_app_data_dir(path: PathBuf) {
    let _ = APP_DATA_DIR.set(path);
}

/// The platform's standard per-user data directory, ignoring portable mode.
///
/// Called by `services::system::standard_data_dir()` so portable mode
/// resolution never recurses.
pub fn platform_data_dir() -> PathBuf {
    if let Some(dir) = APP_DATA_DIR.get() {
        return dir.clone();
    }
    dirs::data_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(DATA_DIR_NAME)
}

/// The active application data directory (portable mode takes precedence).
pub fn data_dir() -> PathBuf {
    crate::services::system::resolve_data_dir()
}

/// Where the Kokoro voice pack lives.
pub fn pack_dir() -> PathBuf {
    data_dir().join(crate::tts::MODEL_SUBDIR)
}

/// Where the Paradee voice pack lives.
pub fn paradee_pack_dir() -> PathBuf {
    data_dir().join(crate::tts::engine::PARADEE_MODEL_SUBDIR)
}

/// Whether the Paradee model weights are present under `root`.
pub fn paradee_installed_in(root: &Path) -> bool {
    root.join(crate::tts::engine::PARADEE_MODEL_SUBDIR)
        .join(crate::tts::engine::PARADEE_MODEL_FILE)
        .is_file()
}

/// Whether the Kokoro model weights are present under `root`.
pub fn kokoro_installed_in(root: &Path) -> bool {
    root.join(crate::tts::MODEL_SUBDIR)
        .join(crate::tts::engine::KOKORO_MODEL_FILE)
        .is_file()
}

// ── Real files ──────────────────────────────────────────────────────────

/// A [`Store`] over the data directory.
///
/// Keys are `/`-separated and relative to the data directory, so
/// `voices/kokoro/af_heart.f32` is one key on every platform and the store does
/// no path arithmetic of its own beyond joining. A key that tries to leave the
/// data directory is refused rather than sanitised — every key this crate
/// builds comes from a validated manifest, so a traversal attempt means
/// something upstream is wrong and should be visible.
pub struct FsStore {
    root: PathBuf,
}

impl FsStore {
    /// A store rooted at the active data directory.
    pub fn new() -> Self {
        Self { root: data_dir() }
    }

    /// A store rooted somewhere else, for tests and diagnostics.
    pub fn rooted(root: PathBuf) -> Self {
        Self { root }
    }

    /// The real path a key names, or an error naming why it may not.
    fn path_of(&self, key: &str) -> AppResult<PathBuf> {
        if key.is_empty()
            || key.starts_with('/')
            || key.contains('\\')
            || key.split('/').any(|part| part.is_empty() || part == "..")
        {
            return Err(AppError::InvalidArgument(format!(
                "{key:?} is not a path inside the application data directory"
            )));
        }
        Ok(self.root.join(key))
    }

    /// Whether the Kokoro voice-pack directory can actually be written to.
    pub fn check_destination(&self) -> AppResult<()> {
        self.check_destination_for(crate::tts::MODEL_SUBDIR)
    }

    /// Whether `subdir` inside the data directory can be written to.
    pub fn check_destination_for(&self, subdir: &str) -> AppResult<()> {
        let dir = self.root.join(subdir);
        std::fs::create_dir_all(&dir).map_err(|e| unusable_destination(&dir, &e))?;
        let probe = dir.join(".papyrus-write-probe");
        std::fs::write(&probe, b"0").map_err(|e| unusable_destination(&dir, &e))?;
        std::fs::remove_file(&probe).map_err(|e| unusable_destination(&dir, &e))?;
        Ok(())
    }
}

impl Default for FsStore {
    fn default() -> Self {
        Self::new()
    }
}

/// Turns an IO failure at the destination into something a reader can act on.
///
/// Named rather than stringified because `Permission denied (os error 13)` on
/// an Android sandbox tells the reader nothing they can do about it, whereas
/// the path and the usual cause tell them where to look.
fn unusable_destination(dir: &Path, cause: &std::io::Error) -> AppError {
    AppError::Io(std::io::Error::new(
        cause.kind(),
        format!(
            "the voice pack cannot be written to {} ({cause}). On a phone this is usually \
             the system reclaiming app storage; free some space and try again.",
            dir.display()
        ),
    ))
}

impl Store for FsStore {
    fn ensure_dir(&self, key: &str) -> AppResult<()> {
        let path = self.path_of(key)?;
        let parent = path
            .parent()
            .ok_or_else(|| AppError::InvalidArgument(format!("{key:?} has no parent")))?;
        std::fs::create_dir_all(parent)?;
        Ok(())
    }

    fn len(&self, key: &str) -> AppResult<Option<u64>> {
        let path = self.path_of(key)?;
        match std::fs::metadata(&path) {
            Ok(meta) => Ok(Some(meta.len())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    fn open(&self, key: &str) -> AppResult<Option<Box<dyn Read + Send>>> {
        let path = self.path_of(key)?;
        match std::fs::File::open(&path) {
            Ok(file) => Ok(Some(Box::new(file))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    fn append(&self, key: &str, bytes: &[u8]) -> AppResult<()> {
        let path = self.path_of(key)?;
        self.ensure_dir(key)?;
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)?;
        std::io::Write::write_all(&mut file, bytes)?;
        Ok(())
    }

    fn replace(&self, from_key: &str, to_key: &str) -> AppResult<()> {
        let from = self.path_of(from_key)?;
        let to = self.path_of(to_key)?;
        self.ensure_dir(to_key)?;
        // `rename` is atomic within a filesystem on every platform this app
        // ships to, so the installed name goes from absent to whole. A copy
        // would leave the engine able to open half a model.
        match std::fs::rename(&from, &to) {
            Ok(()) => Ok(()),
            // Two different volumes, so a rename cannot span them: copy
            // instead, then remove the source file so temp partials do not linger.
            Err(e) if is_cross_device(&e) => match std::fs::copy(&from, &to) {
                Ok(_) => {
                    if let Err(rm_err) = std::fs::remove_file(&from) {
                        log::warn!(
                            "cross-device replace copied {} to {} but could not remove source: {rm_err}",
                            from.display(),
                            to.display()
                        );
                    }
                    Ok(())
                }
                Err(_) => Err(AppError::Io(e)),
            },
            Err(e) => Err(AppError::Io(e)),
        }
    }

    fn remove(&self, key: &str) -> AppResult<()> {
        let path = self.path_of(key)?;
        match std::fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }

    fn disk_bytes(&self) -> AppResult<u64> {
        let mut total = 0u64;
        for subdir in [
            crate::tts::MODEL_SUBDIR,
            crate::tts::engine::PARADEE_MODEL_SUBDIR,
        ] {
            let dir = self.root.join(subdir);
            if !dir.is_dir() {
                continue;
            }
            for entry in walkdir::WalkDir::new(&dir).into_iter().flatten() {
                if entry.file_type().is_file() {
                    total = total.saturating_add(entry.metadata().map(|m| m.len()).unwrap_or(0));
                }
            }
        }
        Ok(total)
    }
}

/// Whether a rename failed because it crossed a filesystem boundary.
fn is_cross_device(error: &std::io::Error) -> bool {
    matches!(
        error.kind(),
        std::io::ErrorKind::CrossesDevices | std::io::ErrorKind::InvalidInput
    )
}

// ── Real HTTPS ──────────────────────────────────────────────────────────

/// A [`Source`] that reads from the model repository over HTTPS.
pub struct HttpSource {
    agent: ureq::Agent,
}

impl HttpSource {
    pub fn new() -> Self {
        let config = ureq::Agent::config_builder()
            .timeout_global(Some(HTTP_TIMEOUT))
            // Status codes are inspected rather than thrown, because "the origin
            // answered 206 for a resume" and "the origin answered 416 because
            // it no longer has the file" are different outcomes and only one of
            // them is an error.
            .http_status_as_error(false)
            .build();
        Self {
            agent: config.new_agent(),
        }
    }
}

impl Default for HttpSource {
    fn default() -> Self {
        Self::new()
    }
}

/// The total size declared by a `Content-Range: bytes 0-99/1234` header.
///
/// `None` for a header that is not that shape. Parsed here rather than trusted
/// because the installer compares it against the manifest and a misread would
/// either discard a good resume or accept a short file.
pub fn content_range_total(header: &str) -> Option<u64> {
    let rest = header.trim().strip_prefix("bytes ")?;
    let total = rest.rsplit_once('/')?.1.trim();
    // `*` is the origin saying "I do not know how long this is".
    if total == "*" {
        return None;
    }
    total.parse().ok()
}

impl Source for HttpSource {
    fn open(&self, url: &str, offset: u64) -> AppResult<SourceStream> {
        let mut request = self.agent.get(url);
        if offset > 0 {
            request = request.header("Range", &format!("bytes={offset}-"));
        }
        let response = request
            .call()
            .map_err(|e| AppError::Tts(format!("could not reach the voice pack source: {e}")))?;

        let status = response.status().as_u16();
        let headers = response.headers().clone();

        let content_length = |name: &str| -> Option<u64> {
            headers
                .get(name)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.trim().parse().ok())
        };

        let total = match status {
            // A range answer: the total lives in Content-Range, not Content-Length.
            206 => headers
                .get("content-range")
                .and_then(|value| value.to_str().ok())
                .and_then(content_range_total)
                .unwrap_or(0),
            200 => content_length("content-length").unwrap_or(0),
            // The origin believes the file ends before the resume begins, so
            // what it has is not the file the manifest describes.
            416 => {
                return Err(AppError::Tts(format!(
                    "the voice pack source refused to resume at byte {offset}; \
                     the file there is shorter than the manifest says"
                )))
            }
            other => {
                return Err(AppError::Tts(format!(
                    "the voice pack source answered HTTP {other} for {url}"
                )))
            }
        };

        let body = response.into_body().into_reader();
        Ok(SourceStream {
            total,
            // Only a 206 says the body begins where we asked. A 200 means the
            // whole file is coming, and the installer has to discard whatever it
            // had rather than append a second copy.
            resumed: status == 206,
            body: Box::new(body),
        })
    }
}

// ── One download at a time ──────────────────────────────────────────────

/// The in-flight download, so "cancel" needs no handle from the frontend.
///
/// One at a time because they share one destination directory and one partial
/// name per artifact; two concurrent runs would append to each other.
pub struct Downloads {
    current: Mutex<Option<Cancel>>,
}

impl Downloads {
    fn new() -> Self {
        Self {
            current: Mutex::new(None),
        }
    }

    /// Claims the slot, or reports that a download is already running.
    fn begin(&self) -> AppResult<Cancel> {
        let mut guard = self
            .current
            .lock()
            .map_err(|_| AppError::Other("the download registry was left poisoned".to_string()))?;
        if guard.is_some() {
            return Err(AppError::Duplicate(
                "a voice pack download is already running".into(),
            ));
        }
        let cancel = Cancel::new();
        *guard = Some(cancel.clone());
        Ok(cancel)
    }

    /// Releases the slot, unless a later download already took it.
    fn finish(&self, mine: &Cancel) {
        if let Ok(mut guard) = self.current.lock() {
            if guard.as_ref().is_some_and(|c| c.is_same(mine)) {
                *guard = None;
            }
        }
    }

    /// Asks the running download to stop. `false` when nothing is running.
    fn cancel(&self) -> bool {
        match self.current.lock() {
            Ok(guard) => match guard.as_ref() {
                Some(cancel) => {
                    cancel.cancel();
                    true
                }
                None => false,
            },
            Err(_) => false,
        }
    }

    fn is_running(&self) -> bool {
        self.current.lock().map(|g| g.is_some()).unwrap_or(false)
    }
}

/// The process-wide registry.
///
/// Global for the same reason [`crate::tts::runtime`] is: a download is a
/// property of the machine, not of a window, and the cancel command arrives
/// from a different one.
pub fn downloads() -> &'static Downloads {
    static DOWNLOADS: std::sync::OnceLock<Downloads> = std::sync::OnceLock::new();
    DOWNLOADS.get_or_init(Downloads::new)
}

// ── What the settings screen renders ────────────────────────────────────

/// One quantisation, and whether it is the one on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VariantStatus {
    pub id: String,
    pub note: String,
    pub size: u64,
    pub sha256: String,
    pub recommended_for_cpu: bool,
    pub installed: bool,
}

/// One voice, and whether it is on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceStatus {
    pub id: String,
    pub name: String,
    pub region: String,
    pub gender: String,
    pub language: String,
    /// Upstream's annotation, quoted rather than interpreted.
    pub traits: Vec<String>,
    pub grade: Option<String>,
    pub target_quality: Option<String>,
    pub training_duration: Option<String>,
    /// Present only where upstream's training data carries its own credit.
    pub attribution: Option<String>,
    pub size: u64,
    pub sha256: String,
    pub is_default: bool,
    pub installed: bool,
}

/// Everything the settings screen needs, in one payload.
///
/// One command rather than four because the screen renders a single list, and a
/// roster assembled from four round trips can show a voice as installed
/// between the moment the model is fetched and the moment it is not.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceRoster {
    pub model: String,
    pub repo: String,
    pub revision: String,
    /// Apache-2.0 obliges this to travel with the work. It is a field, not a
    /// comment, so a UI that forgets it still has the string.
    pub licence: String,
    pub attribution: String,
    pub recommended_variant: String,
    pub install_dir: String,
    pub variants: Vec<VariantStatus>,
    pub voices: Vec<VoiceStatus>,
    pub storage: StorageUsage,
    pub downloading: bool,
}

// ── Use cases ───────────────────────────────────────────────────────────

/// Everything available, and everything present.
pub fn roster() -> AppResult<VoiceRoster> {
    let manifest = KokoroManifest::embedded();
    let store = FsStore::new();
    let installed_variant_id =
        model_store::installed_variant(manifest, &store)?.map(|v| v.id.clone());
    let installed_voices = model_store::installed_voices(manifest, &store)?;

    let variants = manifest
        .variants
        .iter()
        .map(|variant| VariantStatus {
            id: variant.id.clone(),
            note: variant.note.clone(),
            size: variant.size,
            sha256: variant.sha256.clone(),
            recommended_for_cpu: variant.recommended_for_cpu,
            installed: installed_variant_id.as_deref() == Some(variant.id.as_str()),
        })
        .collect();

    let voices = manifest
        .voices
        .iter()
        .map(|voice| VoiceStatus {
            id: voice.id.clone(),
            name: voice.name.clone(),
            region: voice.region.clone(),
            gender: voice.gender.clone(),
            language: voice.language.clone(),
            traits: voice.traits.clone(),
            grade: voice.grade.clone(),
            target_quality: voice.target_quality.clone(),
            training_duration: voice.training_duration.clone(),
            attribution: voice.attribution.clone(),
            size: voice.size,
            sha256: voice.sha256.clone(),
            is_default: voice.is_default,
            installed: installed_voices.iter().any(|id| id == &voice.id),
        })
        .collect();

    Ok(VoiceRoster {
        model: manifest.model.name.clone(),
        repo: manifest.model.repo.clone(),
        revision: manifest.model.revision.clone(),
        licence: manifest.model.license.clone(),
        attribution: manifest.model.attribution.clone(),
        recommended_variant: manifest
            .recommended_variant()
            .map(|v| v.id.clone())
            .unwrap_or_default(),
        install_dir: pack_dir().display().to_string(),
        variants,
        voices,
        storage: StorageUsage::measure(manifest, &store)?,
        downloading: downloads().is_running(),
    })
}

/// Installs one quantisation of the model, plus what it needs to be read.
///
/// An empty `variant_id` takes the manifest's recommendation for a CPU, which
/// is how the settings screen's primary button behaves.
pub fn install_variant<P>(variant_id: &str, on_progress: P) -> AppResult<InstallReport>
where
    P: Fn(Progress) + Send + Sync + 'static,
{
    let manifest = KokoroManifest::embedded();
    let variant = if variant_id.is_empty() {
        manifest
            .recommended_variant()
            .ok_or_else(|| AppError::NotFound("the manifest recommends no variant".into()))?
    } else {
        manifest
            .variants
            .iter()
            .find(|v| v.id == variant_id)
            .ok_or_else(|| AppError::NotFound(format!("model variant {variant_id}")))?
    };
    run(
        manifest,
        vec![ArtifactRef::Model {
            variant: variant.id.clone(),
        }],
        on_progress,
    )
}

/// Installs the named voice packs, and only those.
pub fn install_voices<P>(voice_ids: &[String], on_progress: P) -> AppResult<InstallReport>
where
    P: Fn(Progress) + Send + Sync + 'static,
{
    let manifest = KokoroManifest::embedded();
    let request: Vec<ArtifactRef> = voice_ids
        .iter()
        .map(|id| ArtifactRef::Voice { id: id.clone() })
        .collect();
    run(manifest, request, on_progress)
}

/// Removes the named voice packs, one at a time.
pub fn remove_voices(voice_ids: &[String]) -> AppResult<RemoveReport> {
    let manifest = KokoroManifest::embedded();
    model_store::remove_voices(manifest, &FsStore::new(), voice_ids)
}

/// Asks the running download to stop. `false` when nothing is running.
pub fn cancel_download() -> bool {
    downloads().cancel()
}

/// Bytes the voice pack is using right now.
pub fn storage() -> AppResult<StorageUsage> {
    StorageUsage::measure(KokoroManifest::embedded(), &FsStore::new())
}

/// Installs the Paradee 8M v1.2 int8 model and support files under
/// `<resolve_data_dir()>/voices/paradee/` with resumable Range downloads and
/// SHA-256 verification.
pub fn install_paradee<P>(on_progress: P) -> AppResult<InstallReport>
where
    P: Fn(Progress) + Send + Sync + 'static,
{
    let manifest = model_store::ParadeeManifest::embedded();
    let artifacts = manifest.resolve_default()?;
    let store = FsStore::new();
    store.check_destination_for(crate::tts::engine::PARADEE_MODEL_SUBDIR)?;

    let cancel = downloads().begin()?;
    let _slot_guard = DownloadSlotGuard {
        downloads: downloads(),
        cancel: &cancel,
    };
    model_store::Installer {
        manifest: KokoroManifest::embedded(),
        store: &store,
        source: &HttpSource::new(),
        on_progress: &on_progress,
        cancel: &cancel,
    }
    .install(&artifacts)
}

/// Releases the global download slot even if the installer panics.
struct DownloadSlotGuard<'a> {
    downloads: &'a Downloads,
    cancel: &'a Cancel,
}

impl Drop for DownloadSlotGuard<'_> {
    fn drop(&mut self) {
        self.downloads.finish(self.cancel);
    }
}

fn run<P>(
    manifest: &KokoroManifest,
    request: Vec<ArtifactRef>,
    on_progress: P,
) -> AppResult<InstallReport>
where
    P: Fn(Progress) + Send + Sync + 'static,
{
    let store = FsStore::new();
    // Asked before the transfer starts, not discovered at the end of it.
    store.check_destination()?;

    let artifacts = manifest.resolve(&request)?;
    let cancel = downloads().begin()?;
    let _slot_guard = DownloadSlotGuard {
        downloads: downloads(),
        cancel: &cancel,
    };
    model_store::Installer {
        manifest,
        store: &store,
        source: &HttpSource::new(),
        on_progress: &on_progress,
        cancel: &cancel,
    }
    .install(&artifacts)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_data_directory_is_the_one_the_rest_of_the_app_uses() {
        // The name is pinned because three copies of this function exist and a
        // rename in one of them would put the voice pack somewhere the engine
        // does not look.
        let dir = data_dir();
        assert_eq!(
            dir.file_name().and_then(|n| n.to_str()),
            Some(DATA_DIR_NAME),
            "got {}",
            dir.display()
        );
        if let Some(base) = dirs::data_dir() {
            assert_eq!(dir, base.join(DATA_DIR_NAME), "derived, not assumed");
        }
    }

    #[test]
    fn the_pack_installs_where_the_engine_looks() {
        assert!(
            pack_dir().ends_with(crate::tts::MODEL_SUBDIR),
            "NarrationRuntime::ensure_backend points the engine at {}",
            pack_dir().display()
        );
    }

    #[test]
    fn a_key_that_would_leave_the_data_directory_is_refused() {
        let store = FsStore::rooted(PathBuf::from("/data"));
        for bad in [
            "",
            "/etc/passwd",
            "../secrets",
            "voices/../../secrets",
            "voices//kokoro",
            "voices\\kokoro",
        ] {
            assert!(
                store.path_of(bad).is_err(),
                "{bad:?} must not resolve to a path"
            );
        }
        assert!(store.path_of("voices/kokoro/af_heart.f32").is_ok());
    }

    #[test]
    fn a_content_range_is_parsed_into_a_total_and_nothing_is_guessed() {
        assert_eq!(content_range_total("bytes 0-99/1234"), Some(1234));
        assert_eq!(content_range_total("bytes 100-199/1234"), Some(1234));
        assert_eq!(content_range_total("bytes 0-0/1"), Some(1));
        // "*" means the origin does not know, which is not the same as zero.
        assert_eq!(content_range_total("bytes 0-99/*"), None);
        assert_eq!(content_range_total("items 0-99/1234"), None);
        assert_eq!(content_range_total("bytes 0-99/not-a-number"), None);
        assert_eq!(content_range_total(""), None);
    }

    #[test]
    fn the_embedded_manifest_drives_the_roster_without_a_hard_coded_value() {
        let roster = roster().expect("a roster reads the embedded manifest");
        let manifest = KokoroManifest::embedded();
        assert_eq!(roster.voices.len(), manifest.voices.len());
        assert_eq!(roster.variants.len(), manifest.variants.len());
        assert_eq!(roster.licence, manifest.model.license);
        assert_eq!(roster.attribution, manifest.model.attribution);
        assert_eq!(
            roster.recommended_variant,
            manifest.recommended_variant().unwrap().id,
            "the recommendation is read from the manifest, never written here"
        );
        assert!(
            roster.voices.iter().any(|v| v.id == "af" && v.is_default),
            "the roster must offer the voice the manifest calls the default"
        );
        assert!(
            roster.variants.iter().filter(|v| v.installed).count() <= 1,
            "the engine opens one model name, so at most one quantisation can be installed"
        );
    }

    #[test]
    fn cancelling_when_nothing_is_running_says_so_rather_than_pretending() {
        assert!(
            !cancel_download(),
            "no download is running in a test process"
        );
    }

    #[test]
    fn only_one_download_may_hold_the_destination() {
        let registry = Downloads::new();
        let mine = registry.begin().expect("the first claim succeeds");
        assert!(registry.begin().is_err(), "a second must be refused");
        assert!(registry.is_running());

        assert!(registry.cancel());
        assert!(
            mine.is_cancelled(),
            "cancel reaches the handle the run holds"
        );

        registry.finish(&mine);
        assert!(!registry.is_running());
        assert!(registry.begin().is_ok(), "the slot is free again");
    }
}

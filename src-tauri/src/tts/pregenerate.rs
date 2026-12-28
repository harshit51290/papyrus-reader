//! Pre-generation: the whole book, synthesised ahead of time (features 282–285,
//! 346).
//!
//! # What a pre-generation *is*
//!
//! Not a job queue and not a progress bar over a download. It is the ordinary
//! narration path — the same segmentation, the same backend, the same cache —
//! run over every page of a document before the reader reaches it. The pages
//! that are already synthesised are **not** synthesised again: the cache is
//! consulted first, so a job that is stopped and started again costs only the
//! pages it had not reached.
//!
//! That is the whole reason a pre-generation is worth having. The alternative
//! — a reader pressing play on page 300 of a book and waiting three seconds
//! for the sentence to be made — is the thing this feature removes.
//!
//! # Only while the machine is charging
//!
//! A pre-generation is hours of CPU. Running it on a laptop that is at 12 %
//! battery is not a feature, it is a complaint. The job therefore asks a
//! [`PowerSource`] whether the machine is on mains power before each page, and
//! **pauses** rather than failing when the answer is no.
//!
//! The power state is read from the operating system, not guessed: the
//! Windows `GetSystemPowerStatus`, the Linux `power_supply` tree, and
//! `pmset` on macOS. A platform that reports nothing is treated as being on
//! mains power, and says so, because refusing to work on a platform that
//! cannot answer is its own kind of lie.
//!
//! # The job is a state machine
//!
//! [`PreGenState`] is a closed set: `Idle`, `Running`, `Paused`, `Done`,
//! `Cancelled`. A job that is paused because the battery is low and a job the
//! reader cancelled are different states, and the panel shows them differently.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};

use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::tts::cache::ChunkCache;
use crate::tts::engine::{ChunkKey, SynthesisBackend};
use crate::tts::model_store::Cancel;

// ── The state machine ───────────────────────────────────────────────────

/// Where a pre-generation job is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PreGenState {
    /// Nothing has been started.
    Idle,
    /// The job is synthesising.
    Running,
    /// The job stopped and can be resumed — because the machine is not on
    /// mains power, or because the reader paused it.
    Paused,
    /// Every page has been synthesised.
    Done,
    /// The reader stopped it, and it will not resume on its own.
    Cancelled,
}

/// One document's pre-generation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PreGeneration {
    /// The document being pre-generated.
    pub document_id: String,
    /// How many pages it has.
    pub pages_total: u64,
    /// How many of them are synthesised.
    pub pages_done: u64,
    /// Where the job is.
    pub state: PreGenState,
}

impl PreGeneration {
    /// A job that has not started.
    pub fn idle(document_id: &str) -> Self {
        Self {
            document_id: document_id.to_string(),
            pages_total: 0,
            pages_done: 0,
            state: PreGenState::Idle,
        }
    }

    /// How far the job is, from 0 to 1.
    ///
    /// A job with no pages is at 1 rather than at 0: there is nothing left to
    /// do, and a bar that never moves looks like a hang.
    pub fn fraction(&self) -> f64 {
        if self.pages_total == 0 {
            return 1.0;
        }
        (self.pages_done as f64 / self.pages_total as f64).clamp(0.0, 1.0)
    }
}

// ── The power ───────────────────────────────────────────────────────────

/// Whether the machine is running on mains power.
pub trait PowerSource: Send + Sync {
    /// Whether the machine is plugged in.
    fn charging(&self) -> bool;
    /// What this source knows, for the panel.
    fn description(&self) -> String;
}

/// A power source that always says yes.
///
/// For tests, and for the platforms this crate cannot read.
pub struct AlwaysCharging;

impl PowerSource for AlwaysCharging {
    fn charging(&self) -> bool {
        true
    }

    fn description(&self) -> String {
        "this machine is treated as being on mains power".into()
    }
}

/// The machine's real power state.
pub struct SystemPower;

impl PowerSource for SystemPower {
    fn charging(&self) -> bool {
        platform_power()
            .map(|(charging, _)| charging)
            .unwrap_or(true)
    }

    fn description(&self) -> String {
        match platform_power() {
            Some((charging, detail)) => {
                if charging {
                    format!("the machine is on mains power ({detail})")
                } else {
                    format!("the machine is on battery ({detail})")
                }
            }
            None => "this platform does not report its power state, so the job is treated as \
                    running on mains power"
                .into(),
        }
    }
}

/// The platform's own answer, and a word about it.
#[cfg(windows)]
fn platform_power() -> Option<(bool, String)> {
    use std::mem::MaybeUninit;

    #[repr(C)]
    struct SystemPowerStatus {
        ac_line_status: u8,
        battery_flag: u8,
        battery_life_percent: u8,
        reserved: u8,
        battery_life_time: u32,
        battery_full_life_time: u32,
    }

    extern "system" {
        fn GetSystemPowerStatus(status: *mut SystemPowerStatus) -> i32;
    }

    let mut status = MaybeUninit::<SystemPowerStatus>::uninit();
    // SAFETY: `GetSystemPowerStatus` writes exactly one `SystemPowerStatus`
    // into the pointer it is given, and the pointer points at a live,
    // correctly aligned, fully initialised-on-write value of that type.
    let ok = unsafe { GetSystemPowerStatus(status.as_mut_ptr()) };
    if ok == 0 {
        return None;
    }
    // SAFETY: the call above reported success, so the value is initialised.
    let status = unsafe { status.assume_init() };

    // ACLineStatus: 0 off line, 1 on line, 2 unknown.
    // BatteryFlag: 128 means "no battery", which is a desktop on mains power.
    let charging = status.ac_line_status == 1 || status.battery_flag & 128 != 0;
    Some((
        charging,
        format!(
            "AC line status {}, battery flag {}, battery {}%",
            status.ac_line_status, status.battery_flag, status.battery_life_percent
        ),
    ))
}

/// The platform's own answer, and a word about it.
#[cfg(target_os = "linux")]
fn platform_power() -> Option<(bool, String)> {
    let mut charging = false;
    let mut detail = Vec::new();
    let entries = std::fs::read_dir("/sys/class/power_supply").ok()?;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let status = entry.path().join("status");
        if let Ok(text) = std::fs::read_to_string(&status) {
            let text = text.trim().to_lowercase();
            if text == "charging" || text == "full" {
                charging = true;
            }
            detail.push(format!("{name}: {text}"));
        }
        let online = entry.path().join("online");
        if let Ok(text) = std::fs::read_to_string(&online) {
            if text.trim() == "1" {
                charging = true;
            }
        }
    }
    if detail.is_empty() {
        return None;
    }
    Some((charging, detail.join(", ")))
}

/// The platform's own answer, and a word about it.
#[cfg(target_os = "macos")]
fn platform_power() -> Option<(bool, String)> {
    let output = std::process::Command::new("pmset")
        .arg("-g")
        .arg("ps")
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout).to_string();
    let charging = text.contains("AC Power");
    let line = text
        .lines()
        .find(|line| line.contains("Power"))
        .unwrap_or("unknown")
        .trim()
        .to_string();
    Some((charging, line))
}

/// The platform's own answer, and a word about it.
#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn platform_power() -> Option<(bool, String)> {
    None
}

// ── The registry ────────────────────────────────────────────────────────

/// One running job.
struct Job {
    state: PreGenState,
    pages_total: u64,
    pages_done: u64,
    cancel: Cancel,
}

/// The jobs this process is running.
///
/// Process-wide for the same reason the narration runtime is: there is one
/// reader and one machine, and a second registry would be a second answer to
/// "how far along is the book".
#[derive(Default)]
pub struct PreGenerationRegistry {
    jobs: Mutex<HashMap<String, Job>>,
}

impl PreGenerationRegistry {
    /// A registry with nothing in it.
    pub fn new() -> Self {
        Self::default()
    }

    /// Starts a job for `document_id`, replacing any job already there.
    ///
    /// Replacing rather than refusing: a reader who presses start twice means
    /// "start again", and the second run finds the first one's pages in the
    /// cache and costs nothing for them.
    pub fn begin(&self, document_id: &str) -> Cancel {
        let cancel = Cancel::new();
        let mut guard = self.jobs.lock().unwrap_or_else(|e| e.into_inner());
        guard.insert(
            document_id.to_string(),
            Job {
                state: PreGenState::Running,
                pages_total: 0,
                pages_done: 0,
                cancel: cancel.clone(),
            },
        );
        cancel
    }

    /// Records where a job has got to.
    pub fn update(&self, document_id: &str, pages_total: u64, pages_done: u64, state: PreGenState) {
        let mut guard = self.jobs.lock().unwrap_or_else(|e| e.into_inner());
        let job = guard.entry(document_id.to_string()).or_insert_with(|| Job {
            state: PreGenState::Idle,
            pages_total: 0,
            pages_done: 0,
            cancel: Cancel::new(),
        });
        job.pages_total = pages_total;
        job.pages_done = pages_done;
        job.state = state;
    }

    /// Where a job has got to.
    pub fn progress(&self, document_id: &str) -> PreGeneration {
        let guard = self.jobs.lock().unwrap_or_else(|e| e.into_inner());
        match guard.get(document_id) {
            Some(job) => PreGeneration {
                document_id: document_id.to_string(),
                pages_total: job.pages_total,
                pages_done: job.pages_done,
                state: job.state,
            },
            None => PreGeneration::idle(document_id),
        }
    }

    /// Asks a job to stop. `false` when there was nothing to stop.
    pub fn cancel(&self, document_id: &str) -> bool {
        let guard = self.jobs.lock().unwrap_or_else(|e| e.into_inner());
        match guard.get(document_id) {
            Some(job) => {
                job.cancel.cancel();
                true
            }
            None => false,
        }
    }

    /// Whether a job is running.
    pub fn is_running(&self, document_id: &str) -> bool {
        let guard = self.jobs.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .get(document_id)
            .map(|job| job.state == PreGenState::Running)
            .unwrap_or(false)
    }
}

/// The process-wide registry.
pub fn registry() -> &'static PreGenerationRegistry {
    static REGISTRY: OnceLock<PreGenerationRegistry> = OnceLock::new();
    REGISTRY.get_or_init(PreGenerationRegistry::new)
}

// ── The job ─────────────────────────────────────────────────────────────

/// Synthesises one page into the cache, and reports how much it cost.
///
/// The cache is consulted first, so a page that is already there costs a
/// lookup and nothing else. The number returned is how many sentences were
/// *made* rather than found, which is the number a test can assert on.
pub fn pregenerate_page(
    db: &Database,
    document_id: &str,
    voice: &str,
    page: i64,
    text: &str,
    backend: &dyn SynthesisBackend,
) -> AppResult<usize> {
    let cache = ChunkCache::new(db);
    let mut made = 0usize;

    let engine_name = backend.info().backend;
    for utterance in crate::tts::segment::utterances_for_page(document_id, page, text) {
        let key = ChunkKey::for_synthesis(
            document_id,
            page,
            utterance.index,
            voice,
            &engine_name,
            crate::tts::playback::DEFAULT_STEP,
        );
        key.validated_voice()?;
        key.validated_engine()?;

        let spoken = utterance.text.clone();
        let cached = cache.get(&key, &spoken)?.is_some();
        cache.get_or_synthesise(&key, &spoken, || {
            backend.synthesize(&crate::tts::engine::SynthesisRequest {
                text: spoken.clone(),
                voice: voice.to_string(),
                speed: 1.0,
            })
        })?;
        if !cached {
            made += 1;
        }
    }

    Ok(made)
}

/// Synthesises a whole document, page by page.
///
/// The job stops at the end of a page when it is cancelled, or before a page
/// when the machine is not on mains power and the reader asked for that. Both
/// are resumable: the pages that were done are in the cache, and a resumed run
/// finds them there.
#[allow(clippy::too_many_arguments)] // every parameter is a distinct fact about the job
pub fn synthesise_document(
    db: &Database,
    document_id: &str,
    voice: &str,
    pages: &[String],
    backend: &dyn SynthesisBackend,
    power: &dyn PowerSource,
    charging_only: bool,
    cancel: &Cancel,
    on_progress: &dyn Fn(&PreGeneration),
) -> AppResult<PreGeneration> {
    let total = pages.len() as u64;
    let mut done = 0u64;

    for (index, text) in pages.iter().enumerate() {
        if cancel.is_cancelled() {
            let stopped = PreGeneration {
                document_id: document_id.to_string(),
                pages_total: total,
                pages_done: done,
                state: PreGenState::Cancelled,
            };
            on_progress(&stopped);
            return Ok(stopped);
        }

        if charging_only && !power.charging() {
            let paused = PreGeneration {
                document_id: document_id.to_string(),
                pages_total: total,
                pages_done: done,
                state: PreGenState::Paused,
            };
            on_progress(&paused);
            return Ok(paused);
        }

        let page = i64::try_from(index).unwrap_or(0) + 1;
        pregenerate_page(db, document_id, voice, page, text, backend)?;
        done += 1;

        let running = PreGeneration {
            document_id: document_id.to_string(),
            pages_total: total,
            pages_done: done,
            state: PreGenState::Running,
        };
        on_progress(&running);
    }

    Ok(PreGeneration {
        document_id: document_id.to_string(),
        pages_total: total,
        pages_done: done,
        state: PreGenState::Done,
    })
}

/// The pages of a document, read from the file on disk.
pub fn document_pages(path: &Path) -> AppResult<Vec<String>> {
    crate::tts::export::page_texts(path)
}

/// How many pages a document has, for the progress bar before the job runs.
pub fn page_count(path: &Path) -> AppResult<u64> {
    Ok(document_pages(path)?.len() as u64)
}

/// The reason a pre-generation could not start.
pub fn unavailable_reason() -> String {
    "the speech engine is not ready, so the book cannot be prepared ahead of time".into()
}

/// Refuses a document that is not in the library.
pub fn require_document(db: &Database, document_id: &str) -> AppResult<std::path::PathBuf> {
    super::document_path(db, document_id)
}

/// The document's path, or an error naming it.
pub fn missing_document(document_id: &str) -> AppError {
    AppError::NotFound(format!("document {document_id}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tts::engine::{AudioBuffer, FakeBackend};
    use std::sync::Arc;

    fn db_with_document() -> Database {
        let db = Database::open_in_memory().unwrap();
        {
            let conn = db.conn().lock().unwrap();
            conn.execute(
                "INSERT INTO documents (id, title, path, hash) VALUES ('d1', 'T', '/a.pdf', 'h')",
                [],
            )
            .unwrap();
        }
        db
    }

    fn pages(count: usize) -> Vec<String> {
        (0..count)
            .map(|i| format!("Sentence {i} of the page has some words in it."))
            .collect()
    }

    /// A backend that stops the job after a set number of calls.
    struct Cancelling {
        inner: FakeBackend,
        cancel: Cancel,
        after: usize,
    }

    impl SynthesisBackend for Cancelling {
        fn info(&self) -> crate::database::models::EngineInfo {
            self.inner.info()
        }

        fn synthesize(
            &self,
            request: &crate::tts::engine::SynthesisRequest,
        ) -> AppResult<AudioBuffer> {
            let audio = self.inner.synthesize(request)?;
            if self.inner.call_count() >= self.after {
                self.cancel.cancel();
            }
            Ok(audio)
        }
    }

    #[test]
    fn a_job_with_no_pages_is_at_the_end_rather_than_at_the_start() {
        let job = PreGeneration::idle("d1");
        assert_eq!(job.fraction(), 1.0);
    }

    #[test]
    fn a_job_reports_how_far_along_it_is() {
        let job = PreGeneration {
            document_id: "d1".into(),
            pages_total: 10,
            pages_done: 5,
            state: PreGenState::Running,
        };
        assert_eq!(job.fraction(), 0.5);
    }

    #[test]
    fn a_finished_job_synthesises_every_page() {
        let db = db_with_document();
        let backend = FakeBackend::new();

        let job = synthesise_document(
            &db,
            "d1",
            "af_heart",
            &pages(3),
            &backend,
            &AlwaysCharging,
            false,
            &Cancel::new(),
            &|_| {},
        )
        .unwrap();

        assert_eq!(job.state, PreGenState::Done);
        assert_eq!(job.pages_total, 3);
        assert_eq!(job.pages_done, 3);
        assert!(backend.call_count() > 0);
    }

    #[test]
    fn a_resumed_job_does_not_re_synthesise_the_pages_already_in_the_cache() {
        // The whole point of the feature: a job that is stopped and started
        // again costs only the pages it had not reached.
        let db = db_with_document();
        let backend = FakeBackend::new();
        let texts = pages(3);

        let first = synthesise_document(
            &db,
            "d1",
            "af_heart",
            &texts,
            &backend,
            &AlwaysCharging,
            false,
            &Cancel::new(),
            &|_| {},
        )
        .unwrap();
        assert_eq!(first.state, PreGenState::Done);
        let calls_after_first = backend.call_count();
        assert!(calls_after_first > 0, "the first run did the work");

        let second = synthesise_document(
            &db,
            "d1",
            "af_heart",
            &texts,
            &backend,
            &AlwaysCharging,
            false,
            &Cancel::new(),
            &|_| {},
        )
        .unwrap();

        assert_eq!(second.state, PreGenState::Done);
        assert_eq!(
            backend.call_count(),
            calls_after_first,
            "every page was already in the cache, so nothing was made again"
        );
    }

    #[test]
    fn a_cancelled_job_stops_and_a_resume_finishes_the_rest() {
        let db = db_with_document();
        let cancel = Cancel::new();
        let backend = Arc::new(Cancelling {
            inner: FakeBackend::new(),
            cancel: cancel.clone(),
            after: 2,
        });

        let stopped = synthesise_document(
            &db,
            "d1",
            "af_heart",
            &pages(4),
            backend.as_ref(),
            &AlwaysCharging,
            false,
            &cancel,
            &|_| {},
        )
        .unwrap();

        assert_eq!(stopped.state, PreGenState::Cancelled);
        assert!(stopped.pages_done < 4, "it did not finish the book");

        // The resume finds the finished pages in the cache and makes the rest.
        let calls_before = backend.inner.call_count();
        let resumed = synthesise_document(
            &db,
            "d1",
            "af_heart",
            &pages(4),
            backend.as_ref(),
            &AlwaysCharging,
            false,
            &Cancel::new(),
            &|_| {},
        )
        .unwrap();

        assert_eq!(resumed.state, PreGenState::Done);
        assert!(
            backend.inner.call_count() > calls_before,
            "the resume still had pages to make"
        );
    }

    #[test]
    fn a_job_pauses_when_the_machine_is_not_on_mains_power() {
        struct OnBattery;
        impl PowerSource for OnBattery {
            fn charging(&self) -> bool {
                false
            }
            fn description(&self) -> String {
                "the machine is on battery".into()
            }
        }

        let db = db_with_document();
        let backend = FakeBackend::new();

        let job = synthesise_document(
            &db,
            "d1",
            "af_heart",
            &pages(3),
            &backend,
            &OnBattery,
            true,
            &Cancel::new(),
            &|_| {},
        )
        .unwrap();

        assert_eq!(job.state, PreGenState::Paused);
        assert_eq!(job.pages_done, 0, "and it did no work at all");
        assert_eq!(backend.call_count(), 0);
    }

    #[test]
    fn a_job_on_battery_still_runs_when_the_reader_did_not_ask_for_charging_only() {
        struct OnBattery;
        impl PowerSource for OnBattery {
            fn charging(&self) -> bool {
                false
            }
            fn description(&self) -> String {
                "the machine is on battery".into()
            }
        }

        let db = db_with_document();
        let backend = FakeBackend::new();

        let job = synthesise_document(
            &db,
            "d1",
            "af_heart",
            &pages(2),
            &backend,
            &OnBattery,
            false,
            &Cancel::new(),
            &|_| {},
        )
        .unwrap();

        assert_eq!(job.state, PreGenState::Done);
    }

    #[test]
    fn the_registry_reports_a_job_that_has_not_started_as_idle() {
        let registry = PreGenerationRegistry::new();
        let progress = registry.progress("d1");
        assert_eq!(progress.state, PreGenState::Idle);
        assert_eq!(progress.pages_done, 0);
    }

    #[test]
    fn cancelling_a_job_that_is_not_running_says_so() {
        let registry = PreGenerationRegistry::new();
        assert!(!registry.cancel("d1"));
        registry.begin("d1");
        assert!(registry.cancel("d1"));
        assert!(registry.is_running("d1"), "until the job notices");
    }
}

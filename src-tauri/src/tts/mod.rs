//! Read-aloud: the document follows the voice (features 258, 259, 261, 262,
//! 277–280, 296, 300–302, 305, 347, 348).
//!
//! # The one idea
//!
//! Everything here hangs off a single mapping: **which characters of a page an
//! utterance covers**. A reader listening to a paper is reading with their ears
//! and following with their eyes, and the two only stay together if the sentence
//! being spoken and the sentence being highlighted are the same sentence. That
//! mapping is [`segment::CharSpan`], it is measured in UTF-16 code units because
//! that is what the browser's text layer indexes, and it is inverted by
//! [`segment::Utf16Table`] rather than re-derived. A highlight that lands one
//! word off is exactly as wrong as an annotation that lands on the wrong line,
//! and it looks exactly as convincing.
//!
//! The same discipline the annotation layer uses — *a mark is a fraction of the
//! page, never a pixel count* — holds here for a stronger reason: there is no
//! pixel anywhere in this module. There is nothing for a zoom, a resize, a
//! rotation or a reflow to invalidate.
//!
//! # The module map
//!
//! ```text
//! segment.rs    text → utterances, utterances → page offsets. Pure, no I/O.
//! engine.rs     the synthesis seam, and Kokoro 82M behind it. CPU by default.
//! phonemizer.rs text → Kokoro phoneme ids, via eSpeak NG. The G2P frontend.
//! cache.rs      on-disk chunk cache with a byte-capped LRU eviction policy.
//! queue.rs      the utterance window and the fixed-capacity ring buffer.
//! playback.rs   the audio device, and the speed arithmetic.
//! session.rs    the state machine over all of the above. No audio device.
//! voice.rs         pitch and volume, voice preview, A/B voice comparison.
//! playlist.rs      saved playlists of narrations.
//! export.rs        a narration → audio file on disk (WAV and chapters).
//! pregenerate.rs   synthesising pages ahead of reading them.
//! pronunciation.rs the rules that override how words are spoken.
//! ```
//!
//! The pure half — segmentation, the mapping, the fill plan, eviction policy,
//! speed — is exercised by `cargo test` against in-memory SQLite and a
//! deterministic fake synthesiser. The half that needs a sound card or the Kokoro
//! weights is wired and unexercised; see the report for the exact boundary.

pub mod cache;
pub mod engine;
pub mod export;
pub mod model_store;
pub mod phonemizer;
pub mod playback;
pub mod playlist;
pub mod pregenerate;
pub mod pronunciation;
pub mod queue;
pub mod segment;
pub mod session;
pub mod voice;

pub use cache::ChunkCache;
pub use engine::{
    AudioBuffer, ChunkKey, KokoroBackend, ParadeeBackend, Phonemizer, SynthesisBackend,
    SynthesisRequest,
};
pub use phonemizer::{EspeakPhonemizer, Vocabulary};
pub use playback::{clamp_speed, speed_from_step, speed_label, speed_steps, step_from_speed};
pub use queue::{Cursor, RingBuffer, SynthesizedChunk, UtteranceStream};
pub use session::NarrationSession;

// The span, the utterance and the word timing are data rather than logic, so
// they live with the other wire types in `database::models` and are re-exported
// here so callers of this module see one vocabulary.
pub use crate::database::models::{CharSpan, SpeechPrecision, Utterance, WordTiming};

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use rusqlite::{params, OptionalExtension};

use crate::database::models::EngineInfo;
use crate::database::Database;
use crate::errors::{AppError, AppResult};

/// Where the Kokoro weights are expected, relative to the data directory.
pub const MODEL_SUBDIR: &str = "voices/kokoro";

// ── Boundaries ────────────────────────────────────────────────────────

/// Rejects a document id that is not a plain identifier.
///
/// The id becomes part of a cache key and of a table's primary key, so an id
/// containing a separator could make two different utterances claim the same
/// cached audio — which would be one voice reading the wrong sentence. The
/// service layer delegates here, so there is one implementation of the rule.
pub(crate) fn validate_document_id(document_id: &str) -> AppResult<()> {
    if document_id.is_empty() || document_id.len() > 64 {
        return Err(AppError::InvalidArgument(
            "a document id is required".into(),
        ));
    }
    if !document_id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(AppError::InvalidArgument(format!(
            "document id {document_id:?} is not a plain identifier"
        )));
    }
    Ok(())
}

/// The path a document's file lives at.
///
/// Read from the library table rather than guessed: a document that has left
/// the library, or was never in it, cannot narrate and cannot pre-generate.
pub(crate) fn document_path(db: &Database, document_id: &str) -> AppResult<PathBuf> {
    validate_document_id(document_id)?;
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    conn.query_row(
        "SELECT path FROM documents WHERE id = ?1",
        params![document_id],
        |row| row.get::<_, String>(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("document {document_id}")))
    .map(PathBuf::from)
}

/// The live narration state for the whole application.
///
/// A process-wide singleton rather than a field on `AppState`, for two reasons.
/// First, an audio device and its playhead are genuinely single-instance: there
/// is one speaker and one reader, and two sessions would fight over it. Second,
/// `AppState` is owned by the orchestrator's integration pass; putting the
/// narration runtime behind a global here keeps the whole feature out of that
/// file except for the module declaration and the command registrations.
///
/// Nothing about the *logic* depends on this being global. Every decision lives
/// in [`NarrationSession`] and [`ChunkCache`], which take their dependencies as
/// arguments and are tested without it. This type is the handle, not the policy.
#[derive(Default)]
pub struct NarrationRuntime {
    session: Mutex<Option<NarrationSession>>,
    player: Mutex<Option<playback::Player>>,
    backend: Mutex<Option<Arc<dyn SynthesisBackend>>>,
    backend_error: Mutex<Option<String>>,
    /// When the chunk now at the front of the queue started sounding.
    ///
    /// The one genuinely time-dependent value in the feature. It lives here so
    /// [`NarrationSession`] stays a state machine a test can step one chunk at a
    /// time rather than something that reaches for the wall clock.
    started: Mutex<Option<std::time::Instant>>,
}

/// The process-wide runtime.
pub fn runtime() -> &'static NarrationRuntime {
    static RUNTIME: OnceLock<NarrationRuntime> = OnceLock::new();
    RUNTIME.get_or_init(NarrationRuntime::default)
}

impl NarrationRuntime {
    /// Runs `f` with the live session, if one is loaded.
    ///
    /// A closure rather than an exposed guard so no caller can hold the session
    /// lock across an `.await`: the commands are `async`, and a lock held across
    /// a suspension point is how a Tauri command deadlocks its own runtime.
    pub fn with_session<R>(&self, f: impl FnOnce(&mut NarrationSession) -> R) -> Option<R> {
        let mut guard = self.session.lock().ok()?;
        guard.as_mut().map(f)
    }

    /// Reads the loaded session without mutating it.
    pub fn with_status<R>(&self, f: impl FnOnce(&NarrationSession) -> R) -> Option<R> {
        let guard = self.session.lock().ok()?;
        guard.as_ref().map(f)
    }

    /// Starts the playhead clock.
    pub fn reset_clock(&self) {
        if let Ok(mut started) = self.started.lock() {
            *started = Some(std::time::Instant::now());
        }
    }

    /// Stops the playhead clock.
    pub fn stop_clock(&self) {
        if let Ok(mut started) = self.started.lock() {
            *started = None;
        }
    }

    /// How far into the current chunk the reader is, in source-time milliseconds.
    ///
    /// Scaled by the chosen speed: at 2.0× the same wall-clock second is two
    /// seconds into the sentence, and the highlight has to move at the rate the
    /// voice moves.
    pub fn elapsed_ms(&self, speed: f64) -> u64 {
        let Ok(guard) = self.started.lock() else {
            return 0;
        };
        let Some(started) = *guard else {
            return 0;
        };
        let wall = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        (wall as f64 * speed.max(0.0)) as u64
    }

    /// Installs the session for `document_id`.
    pub fn install(&self, session: NarrationSession) {
        if let Ok(mut guard) = self.session.lock() {
            *guard = Some(session);
        }
    }

    /// Forgets the current session, stopping playback.
    pub fn unload(&self) {
        if let Ok(mut guard) = self.session.lock() {
            *guard = None;
        }
        self.close_player();
    }

    /// The backend, if one could be loaded.
    pub fn backend(&self) -> Option<Arc<dyn SynthesisBackend>> {
        self.backend.lock().ok().and_then(|g| g.clone())
    }

    /// Loads the backend once, caching the failure reason for the dock.
    ///
    /// The failure is remembered rather than retried per utterance: loading
    /// involves opening a model file, and a reader who presses play on a machine
    /// with no voice pack installed should get one clear message, not one per
    /// sentence.
    pub fn ensure_backend(&self, data_dir: &Path) -> AppResult<Arc<dyn SynthesisBackend>> {
        if let Some(existing) = self.backend() {
            return Ok(existing);
        }
        // Paradee 8M v1.2 is tried first when installed: the same audio
        // geometry at 3.7% of the bytes, English only, four voices. Its
        // British phonemizers are built inside `ParadeeBackend::load` — an
        // `en-gb` eSpeak — because a `bf_*`/`bm_*` voice read by `en-us`
        // would be an American voice with British training data. Absence
        // falls through to Kokoro silently; a partial install surfaces its
        // own error instead of masquerading as a different engine.
        let paradee_dir = data_dir.join(engine::PARADEE_MODEL_SUBDIR);
        match ParadeeBackend::load(&paradee_dir) {
            Ok(backend) => {
                let info = backend.info();
                let arc: Arc<dyn SynthesisBackend> = Arc::new(backend);
                if let Ok(mut guard) = self.backend.lock() {
                    *guard = Some(arc.clone());
                }
                if !info.available {
                    if let Ok(mut guard) = self.backend_error.lock() {
                        *guard = info
                            .reason
                            .clone()
                            .or_else(|| Some("the speech engine is not ready".to_string()));
                    }
                }
                return Ok(arc);
            }
            Err(e) => {
                let message = e.to_string();
                // Missing weights is the honest "not installed" state: fall
                // through and let Kokoro decide what this machine can do. A
                // present-but-unreadable install is a different state, and a
                // reader who is told that reads nothing, not silence in a
                // voice they did not choose.
                if message.starts_with("Paradee model not found") {
                    log::info!("no Paradee pack installed: {message}");
                } else {
                    if let Ok(mut guard) = self.backend_error.lock() {
                        *guard = Some(message);
                    }
                    return Err(e);
                }
            }
        }

        let model_dir = data_dir.join(MODEL_SUBDIR);

        // The text frontend is optional at *load* time and required at
        // *synthesis* time, and the difference matters.
        //
        // Kokoro does not read text: it reads phoneme ids. A model with no
        // frontend produces a waveform shaped like speech and nothing like
        // words, so the frontend is not optional in any meaningful sense. But
        // eSpeak NG is a desktop dependency, and a machine without it should
        // still be able to load the model — so the dock can report what is
        // missing rather than reporting nothing at all.
        //
        // The specific reason is kept, because "eSpeak NG was not found, and
        // read-aloud needs eSpeak NG 1.50 or newer" sends the reader to a
        // different place than "no text frontend is installed".
        let (phonemizer, frontend_reason) = match EspeakPhonemizer::discover(&model_dir) {
            Ok(frontend) => (Some(Box::new(frontend) as Box<dyn Phonemizer>), None),
            Err(e) => (None, Some(e.to_string())),
        };

        match KokoroBackend::load(&model_dir, &model_dir, phonemizer) {
            Ok(backend) => {
                let info = backend.info();
                let arc: Arc<dyn SynthesisBackend> = Arc::new(backend);
                if let Ok(mut guard) = self.backend.lock() {
                    *guard = Some(arc.clone());
                }
                if !info.available {
                    // The frontend's own reason is more useful than the
                    // generic one the backend reports.
                    let reason = frontend_reason
                        .or_else(|| info.reason.clone())
                        .unwrap_or_else(|| "the speech engine is not ready".to_string());
                    if let Ok(mut guard) = self.backend_error.lock() {
                        *guard = Some(reason);
                    }
                }
                Ok(arc)
            }
            Err(e) => {
                if let Ok(mut reason) = self.backend_error.lock() {
                    *reason = Some(e.to_string());
                }
                Err(e)
            }
        }
    }

    /// Why the backend is unavailable, if it is.
    pub fn backend_error(&self) -> Option<String> {
        self.backend_error.lock().ok().and_then(|g| g.clone())
    }

    /// What the dock should show before anything is loaded.
    pub fn engine_info(&self) -> EngineInfo {
        if let Some(backend) = self.backend() {
            let mut info = backend.info();
            if !info.available {
                // A specific reason beats a generic one. The backend knows
                // *that* it has no text frontend; `ensure_backend` knows
                // *why*.
                if let Some(reason) = self.backend_error() {
                    info.reason = Some(reason);
                }
            }
            return info;
        }
        match self.backend_error() {
            Some(reason) => EngineInfo::unavailable("kokoro-82m", &reason),
            None => {
                EngineInfo::unavailable("kokoro-82m", "the speech engine has not been loaded yet")
            }
        }
    }

    /// The audio device, opening it on first use.
    pub fn ensure_player(&self) -> AppResult<()> {
        if self.player.lock().map(|g| g.is_some()).unwrap_or(false) {
            return Ok(());
        }
        let player = playback::Player::open()?;
        if let Ok(mut guard) = self.player.lock() {
            *guard = Some(player);
        }
        Ok(())
    }

    /// Runs `f` against the audio device, if one is open.
    pub fn with_player<R>(&self, f: impl FnOnce(&playback::Player) -> R) -> Option<R> {
        let guard = self.player.lock().ok()?;
        guard.as_ref().map(f)
    }

    /// Stops and forgets the audio device.
    pub fn close_player(&self) {
        if let Ok(mut guard) = self.player.lock() {
            if let Some(player) = guard.as_ref() {
                player.stop();
            }
            *guard = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_engine_that_has_not_been_loaded_says_so() {
        let runtime = NarrationRuntime::default();
        let info = runtime.engine_info();
        assert!(!info.available);
        assert!(
            info.reason.is_some(),
            "an unavailable engine must carry a reason; the dock shows it verbatim"
        );
    }

    #[test]
    fn the_reason_the_reader_sees_is_the_specific_one() {
        // The backend knows *that* it has no text frontend. `ensure_backend`
        // knows *why*, and the why is what sends the reader to the right fix.
        let runtime = NarrationRuntime::default();
        {
            let mut guard = runtime
                .backend_error
                .lock()
                .expect("the lock is not poisoned");
            *guard = Some(
                "eSpeak NG was not found, and read-aloud cannot turn text into phonemes without it."
                    .into(),
            );
        }

        let info = runtime.engine_info();
        assert!(!info.available);
        let reason = info.reason.expect("a reason is present");
        assert!(
            reason.contains("eSpeak NG"),
            "the specific reason must reach the reader: {reason}"
        );
    }
}

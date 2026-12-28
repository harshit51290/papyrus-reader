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
/// Tracks accumulated source-time milliseconds across rate changes and chunk
/// retirements without losing precision.
#[derive(Debug, Clone, Copy)]
struct PlayheadClock {
    last_tick: std::time::Instant,
    accumulated_ms: f64,
}

#[derive(Default)]
pub struct NarrationRuntime {
    session: Mutex<Option<NarrationSession>>,
    player: Mutex<Option<playback::Player>>,
    backend: Mutex<Option<Arc<dyn SynthesisBackend>>>,
    backend_error: Mutex<Option<String>>,
    last_backend_name: Mutex<Option<String>>,
    selected_voice: Mutex<Option<String>>,
    audio_device_available: Mutex<Option<bool>>,
    /// Tracks playback position inside the chunk currently at the front of the ring.
    clock: Mutex<Option<PlayheadClock>>,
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

    /// The currently selected narration voice (defaults to `af_heart`).
    pub fn selected_voice(&self) -> String {
        self.selected_voice
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .unwrap_or_else(|| ChunkKey::DEFAULT_VOICE.to_string())
    }

    /// Sets the selected narration voice.
    pub fn set_selected_voice(&self, voice: String) {
        if let Ok(mut guard) = self.selected_voice.lock() {
            *guard = Some(voice);
        }
    }

    /// Whether an audio output device is known to be available.
    ///
    /// Defaults to `true` before playback is first attempted so startup never
    /// touches the sound card.
    pub fn audio_device_available(&self) -> bool {
        self.audio_device_available
            .lock()
            .ok()
            .and_then(|g| *g)
            .unwrap_or(true)
    }

    /// Clears cached backend state and errors so the next call reloads from disk.
    pub fn reset_backend(&self) {
        if let Ok(mut guard) = self.backend.lock() {
            *guard = None;
        }
        if let Ok(mut guard) = self.backend_error.lock() {
            *guard = None;
        }
        if let Ok(mut guard) = self.last_backend_name.lock() {
            *guard = None;
        }
    }

    /// Starts the playhead clock at zero.
    pub fn reset_clock(&self) {
        self.reset_clock_at(0);
    }

    /// Starts the playhead clock from an existing offset in the current chunk.
    pub fn reset_clock_at(&self, elapsed_ms: u64) {
        if let Ok(mut clock) = self.clock.lock() {
            *clock = Some(PlayheadClock {
                last_tick: std::time::Instant::now(),
                accumulated_ms: elapsed_ms as f64,
            });
        }
    }

    /// Stops the playhead clock.
    pub fn stop_clock(&self) {
        if let Ok(mut clock) = self.clock.lock() {
            *clock = None;
        }
    }

    /// How far into the current chunk the reader is, in source-time milliseconds.
    ///
    /// Scaled by the effective playback rate (`speed / pitch_multiplier`).
    pub fn elapsed_ms(&self, rate: f64) -> u64 {
        let Ok(guard) = self.clock.lock() else {
            return 0;
        };
        let Some(clock) = *guard else {
            return 0;
        };
        let delta_ms = clock.last_tick.elapsed().as_secs_f64() * 1000.0 * rate.max(0.0);
        (clock.accumulated_ms + delta_ms).max(0.0) as u64
    }

    /// Advances the clock's accumulated baseline at `rate` and returns the
    /// total elapsed source milliseconds. Used before changing speed or pitch
    /// so the previous rate is preserved accurately.
    pub fn commit_clock(&self, rate: f64) -> u64 {
        let Ok(mut guard) = self.clock.lock() else {
            return 0;
        };
        let Some(clock) = guard.as_mut() else {
            return 0;
        };
        let now = std::time::Instant::now();
        let delta_ms = now.duration_since(clock.last_tick).as_secs_f64() * 1000.0 * rate.max(0.0);
        clock.accumulated_ms = (clock.accumulated_ms + delta_ms).max(0.0);
        clock.last_tick = now;
        clock.accumulated_ms as u64
    }

    /// Sets the clock offset inside the currently playing chunk after retiring
    /// completed chunks.
    pub fn set_clock_elapsed(&self, elapsed_ms: u64) {
        if let Ok(mut guard) = self.clock.lock() {
            if let Some(clock) = guard.as_mut() {
                clock.accumulated_ms = elapsed_ms as f64;
                clock.last_tick = std::time::Instant::now();
            }
        }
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

    /// The backend, if a usable one has been loaded.
    pub fn backend(&self) -> Option<Arc<dyn SynthesisBackend>> {
        self.backend.lock().ok().and_then(|g| g.clone())
    }

    /// Loads a usable backend (preferring Paradee 8M when installed, falling back
    /// to Kokoro 82M). Unusable backends are never cached, and subsequent calls
    /// retry after an error so installing weights or eSpeak NG takes effect
    /// without restarting the app.
    pub fn ensure_backend(&self, data_dir: &Path) -> AppResult<Arc<dyn SynthesisBackend>> {
        if let Some(existing) = self.backend() {
            return Ok(existing);
        }

        let mut paradee_error: Option<AppError> = None;
        let paradee_dir = data_dir.join(engine::PARADEE_MODEL_SUBDIR);
        match ParadeeBackend::load(&paradee_dir) {
            Ok(backend) => {
                let info = backend.info();
                if info.available {
                    let arc: Arc<dyn SynthesisBackend> = Arc::new(backend);
                    if let Ok(mut guard) = self.backend.lock() {
                        *guard = Some(arc.clone());
                    }
                    if let Ok(mut guard) = self.backend_error.lock() {
                        *guard = None;
                    }
                    if let Ok(mut guard) = self.last_backend_name.lock() {
                        *guard = Some(ChunkKey::PARADEE_ENGINE.to_string());
                    }
                    return Ok(arc);
                }
                let reason = info
                    .reason
                    .unwrap_or_else(|| "the Paradee speech engine is not ready".to_string());
                log::warn!("Paradee loaded but is unavailable: {reason}");
                paradee_error = Some(AppError::Tts(reason));
            }
            Err(e) => {
                let message = e.to_string();
                if message.starts_with("Paradee model not found") {
                    log::info!("no Paradee pack installed: {message}");
                } else {
                    log::warn!("Paradee failed to load, attempting Kokoro fallback: {message}");
                    paradee_error = Some(e);
                }
            }
        }

        let model_dir = data_dir.join(MODEL_SUBDIR);
        let (phonemizer, frontend_reason) = match EspeakPhonemizer::discover(&model_dir) {
            Ok(frontend) => (Some(Box::new(frontend) as Box<dyn Phonemizer>), None),
            Err(e) => (None, Some(e.to_string())),
        };

        match KokoroBackend::load(&model_dir, &model_dir, phonemizer) {
            Ok(backend) => {
                let info = backend.info();
                if info.available {
                    let arc: Arc<dyn SynthesisBackend> = Arc::new(backend);
                    if let Ok(mut guard) = self.backend.lock() {
                        *guard = Some(arc.clone());
                    }
                    if let Ok(mut guard) = self.backend_error.lock() {
                        *guard = None;
                    }
                    if let Ok(mut guard) = self.last_backend_name.lock() {
                        *guard = Some(ChunkKey::DEFAULT_ENGINE.to_string());
                    }
                    return Ok(arc);
                }
                let reason = frontend_reason
                    .or(info.reason)
                    .unwrap_or_else(|| "the Kokoro speech engine is not ready".to_string());
                if let Some(p_err) = paradee_error {
                    let msg = p_err.to_string();
                    self.record_backend_error(ChunkKey::PARADEE_ENGINE, &msg);
                    return Err(p_err);
                }
                self.record_backend_error(ChunkKey::DEFAULT_ENGINE, &reason);
                Err(AppError::Tts(reason))
            }
            Err(e) => {
                if let Some(p_err) = paradee_error {
                    let msg = p_err.to_string();
                    self.record_backend_error(ChunkKey::PARADEE_ENGINE, &msg);
                    return Err(p_err);
                }
                let msg = e.to_string();
                self.record_backend_error(ChunkKey::DEFAULT_ENGINE, &msg);
                Err(e)
            }
        }
    }

    fn record_backend_error(&self, backend_name: &str, message: &str) {
        if let Ok(mut name) = self.last_backend_name.lock() {
            *name = Some(backend_name.to_string());
        }
        if let Ok(mut reason) = self.backend_error.lock() {
            *reason = Some(message.to_string());
        }
    }

    /// Why the backend is unavailable, if it is.
    pub fn backend_error(&self) -> Option<String> {
        self.backend_error.lock().ok().and_then(|g| g.clone())
    }

    /// What the dock should show before or after the engine is loaded.
    pub fn engine_info(&self) -> EngineInfo {
        let selected_voice = self.selected_voice();
        let audio_ok = self.audio_device_available();
        if let Some(backend) = self.backend() {
            let mut info = backend.info();
            if self
                .selected_voice
                .lock()
                .ok()
                .and_then(|g| g.clone())
                .is_some()
            {
                info.voice = selected_voice;
            }
            info.audio_device_available = audio_ok;
            if !info.available {
                if let Some(reason) = self.backend_error() {
                    info.reason = Some(reason);
                }
            }
            return info;
        }
        let backend_name = self
            .last_backend_name
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .unwrap_or_else(|| {
                let paradee = crate::services::system::resolve_data_dir()
                    .join(engine::PARADEE_MODEL_SUBDIR)
                    .join(engine::PARADEE_MODEL_FILE);
                if paradee.is_file() {
                    ChunkKey::PARADEE_ENGINE.to_string()
                } else {
                    ChunkKey::DEFAULT_ENGINE.to_string()
                }
            });
        let mut info = match self.backend_error() {
            Some(reason) => EngineInfo::unavailable(&backend_name, &reason),
            None => {
                EngineInfo::unavailable(&backend_name, "the speech engine has not been loaded yet")
            }
        };
        info.voice = selected_voice;
        info.audio_device_available = audio_ok;
        info
    }

    /// The audio device, opening it on first use.
    pub fn ensure_player(&self) -> AppResult<()> {
        if self.player.lock().map(|g| g.is_some()).unwrap_or(false) {
            return Ok(());
        }
        match playback::Player::open() {
            Ok(player) => {
                if let Ok(mut ok) = self.audio_device_available.lock() {
                    *ok = Some(true);
                }
                if let Ok(mut guard) = self.player.lock() {
                    *guard = Some(player);
                }
                Ok(())
            }
            Err(e) => {
                if let Ok(mut ok) = self.audio_device_available.lock() {
                    *ok = Some(false);
                }
                Err(e)
            }
        }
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

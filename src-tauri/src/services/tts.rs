//! Read-aloud use cases (features 258, 259, 277–280, 296, 300–302, 305).
//!
//! The decisions live in [`crate::tts::NarrationSession`]; this module owns the
//! things a service owns — validating input at the IPC boundary, the audio
//! device's lifecycle, and turning a clock into a playhead.
//!
//! # Nothing here runs on the UI thread
//!
//! Every command in `commands::tts` is `async`, and Tauri runs async commands on
//! its async runtime rather than on the window thread. The bodies below are
//! deliberately a single synchronous block with no `.await` inside, so no lock
//! guard is ever held across a suspension point. Synthesising a sentence
//! therefore occupies one runtime worker for as long as it takes — never the
//! thread that is trying to paint a highlight.
//!
//! # Where the playhead comes from
//!
//! [`status`] compares how long the current chunk has been sounding against its
//! measured duration and retires it when it is done. The duration comes from the
//! synthesised audio, never from an estimate, so a long sentence and a short one
//! each move the cursor at the rate they are actually being read.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::database::models::{
    CharSpan, EngineInfo, NarrationCacheStats, NarrationPage, NarrationState, NarrationStatus,
};
use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::settings;
use crate::tts::cache::ChunkCache;
use crate::tts::engine::{AudioBuffer, ChunkKey, SynthesisBackend, SynthesisRequest};
use crate::tts::playback::step_from_speed;
use crate::tts::session::SeekOutcome;
use crate::tts::{NarrationRuntime, NarrationSession, SynthesizedChunk};

// ── The sibling modules ───────────────────────────────────────────────

// These live in `src-tauri/src/tts/` beside the narration runtime and are
// declared in `tts/mod.rs`. They are re-exported here because the commands
// surface and the tests reach them through `services::tts`.
pub use crate::tts::{export, playlist, pregenerate, pronunciation, voice};

pub use export::{
    ChapterMarker, ChapterRange, ExportFormat, ExportJob, ExportPlan, ExportQuality, ExportResult,
    ExportState,
};
pub use playlist::{Playlist, PlaylistEntry};
pub use pregenerate::{PreGenState, PreGeneration};
pub use pronunciation::{ImportReport, PronunciationRule, RuleKind};
pub use voice::{
    AbComparison, LanguageGuess, LanguageMethod, Normalisation, Pitch, VoiceChoice, VoiceInfo,
    VoicePreview, VoiceRun, Volume,
};

/// Longest page of text accepted in one call.
///
/// A page of a real paper is under 5,000 characters. This is not a limit on
/// pages; it is a limit on what a single IPC payload can cost, because the
/// frontend sends one string per page and an unbounded one would let a malformed
/// extraction allocate without limit.
pub const MAX_PAGE_CHARS: usize = 200_000;

/// How many pages one `supply_pages` call may carry.
pub const MAX_PAGES_PER_CALL: usize = 16;

// ── Validation ─────────────────────────────────────────────────────────

/// Rejects a document id that is not a plain identifier.
///
/// The id becomes part of a cache key, which is also the table's primary key. An
/// id containing a separator could make two different utterances claim the same
/// cached audio — which would be one voice reading the wrong sentence.
fn validate_document_id(document_id: &str) -> AppResult<()> {
    crate::tts::validate_document_id(document_id)
}

fn validate_page(page: i64) -> AppResult<()> {
    if page < 1 {
        return Err(AppError::InvalidArgument(format!(
            "page numbers are 1-based, got {page}"
        )));
    }
    Ok(())
}

fn validate_text(text: &str) -> AppResult<()> {
    let length = text.chars().count();
    if length > MAX_PAGE_CHARS {
        return Err(AppError::InvalidArgument(format!(
            "a page of {length} characters is beyond the {MAX_PAGE_CHARS} limit"
        )));
    }
    Ok(())
}

fn validate_pages(pages: &[NarrationPage]) -> AppResult<()> {
    if pages.is_empty() {
        return Err(AppError::InvalidArgument("no pages were supplied".into()));
    }
    if pages.len() > MAX_PAGES_PER_CALL {
        return Err(AppError::InvalidArgument(format!(
            "{} pages in one call is beyond the {MAX_PAGES_PER_CALL} limit",
            pages.len()
        )));
    }
    for page in pages {
        validate_page(page.page)?;
        validate_text(&page.text)?;
    }
    Ok(())
}

fn require_session(runtime: &NarrationRuntime, document_id: &str) -> AppResult<()> {
    let open = runtime
        .with_status(|session| session.document_id().to_string())
        .unwrap_or_default();
    if open != document_id {
        return Err(AppError::NotFound(format!(
            "no narration open for {document_id}"
        )));
    }
    Ok(())
}

/// Hands freshly synthesised chunks to the audio device.
///
/// The pitch and the volume are applied **here**, on the way to the speaker,
/// and not before the cache. The cache is keyed on the voice alone, so a
/// pitch baked into the cached audio would be served back for every pitch the
/// reader ever chose — and the voice would change under the pitch.
///
/// A no-op when no device is open, because the reader has not pressed play yet.
fn append_all(
    runtime: &NarrationRuntime,
    produced: &[SynthesizedChunk],
    shape: (Pitch, Volume),
) -> AppResult<()> {
    let Some(result) = runtime.with_player(|player| {
        for chunk in produced {
            let mut chunk = chunk.clone();
            chunk.audio = voice::shape(&chunk.audio, shape.0, shape.1);
            player.append(&chunk)?;
        }
        Ok::<(), AppError>(())
    }) else {
        return Ok(());
    };
    result
}

/// The settings key the narration pitch is stored under, in percent.
const PITCH_KEY: &str = "narration_pitch";

/// The settings key the narration volume is stored under, in percent.
const VOLUME_KEY: &str = "narration_volume";

/// The pitch and the volume the reader has chosen.
///
/// A setting that will not parse falls back to the neutral one rather than
/// failing the playback: the reader pressed play, and a corrupt preference
/// must not stop the book from being read.
fn voice_shape(db: &Database) -> (Pitch, Volume) {
    let pitch = settings::get_or_default(db, PITCH_KEY, "100")
        .ok()
        .and_then(|raw| raw.trim().parse::<i64>().ok())
        .and_then(|percent| Pitch::new(percent).ok())
        .unwrap_or_else(Pitch::neutral);
    let volume = settings::get_or_default(db, VOLUME_KEY, "100")
        .ok()
        .and_then(|raw| raw.trim().parse::<i64>().ok())
        .and_then(|percent| Volume::new(percent).ok())
        .unwrap_or_else(Volume::neutral);
    (pitch, volume)
}

/// Where the voice packs live, using the portable-aware resolver.
fn data_dir() -> PathBuf {
    crate::services::system::resolve_data_dir()
}

/// Settings key for the global selected narration voice.
const VOICE_KEY: &str = "narration.voice";
/// Settings key prefix for per-document narration voice overrides.
const VOICE_DOC_PREFIX: &str = "narration.voice.";

/// One selectable narration voice exposed to the UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceOption {
    pub id: String,
    pub name: String,
    pub accent: String,
    pub gender: String,
    pub description: String,
    pub engine: String,
    pub installed: bool,
}

/// Complete narration voice catalog and engine availability snapshot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceCatalog {
    pub active_engine: Option<String>,
    pub selected_voice: String,
    pub model_installed: bool,
    pub paradee_installed: bool,
    pub kokoro_installed: bool,
    pub espeak_available: bool,
    pub voices: Vec<VoiceOption>,
}

fn voice_doc_key(document_id: &str) -> String {
    format!("{VOICE_DOC_PREFIX}{document_id}")
}

/// Reads the persisted voice for `document_id`, falling back to the global
/// preference and then `af_heart`.
pub fn selected_voice(
    db: &Database,
    runtime: &NarrationRuntime,
    document_id: Option<&str>,
) -> String {
    if let Some(doc_id) = document_id.filter(|id| !id.trim().is_empty()) {
        if let Ok(Some(setting)) = settings::get(db, &voice_doc_key(doc_id)) {
            let trimmed = setting.value.trim();
            if ChunkKey::validate_voice_name(trimmed).is_ok() {
                return trimmed.to_string();
            }
        }
    }
    if let Ok(Some(setting)) = settings::get(db, VOICE_KEY) {
        let trimmed = setting.value.trim();
        if ChunkKey::validate_voice_name(trimmed).is_ok() {
            return trimmed.to_string();
        }
    }
    runtime.selected_voice()
}

/// Lists Paradee 8M v1.2 voices (always) plus any installed Kokoro voices.
pub fn list_voices(
    db: &Database,
    runtime: &NarrationRuntime,
    document_id: Option<&str>,
) -> AppResult<VoiceCatalog> {
    if let Some(doc_id) = document_id {
        validate_document_id(doc_id)?;
    }
    let root = data_dir();
    let paradee_installed = crate::services::model_store::paradee_installed_in(&root);
    let kokoro_installed = crate::services::model_store::kokoro_installed_in(&root);
    let espeak_available = crate::tts::phonemizer::discover_espeak().is_ok();
    let active_engine = runtime.backend().map(|b| b.info().backend).or_else(|| {
        if paradee_installed && espeak_available {
            Some(ChunkKey::PARADEE_ENGINE.to_string())
        } else if kokoro_installed && espeak_available {
            Some(ChunkKey::DEFAULT_ENGINE.to_string())
        } else {
            None
        }
    });

    let mut voices = Vec::new();
    let mut seen_ids = std::collections::HashSet::new();
    let paradee_manifest = crate::tts::model_store::ParadeeManifest::embedded();
    for entry in &paradee_manifest.voices {
        seen_ids.insert(entry.id.as_str());
        voices.push(VoiceOption {
            id: entry.id.clone(),
            name: entry.name.clone(),
            accent: entry.accent.clone(),
            gender: entry.gender.clone(),
            description: entry.description.clone(),
            engine: ChunkKey::PARADEE_ENGINE.to_string(),
            installed: paradee_installed,
        });
    }

    if kokoro_installed {
        let store = crate::services::model_store::FsStore::rooted(root.clone());
        let kokoro_manifest = crate::tts::model_store::KokoroManifest::embedded();
        if let Ok(installed_ids) =
            crate::tts::model_store::installed_voices(kokoro_manifest, &store)
        {
            for entry in &kokoro_manifest.voices {
                if !installed_ids.iter().any(|id| id == &entry.id) {
                    continue;
                }
                if seen_ids.contains(entry.id.as_str()) {
                    continue;
                }
                voices.push(VoiceOption {
                    id: entry.id.clone(),
                    name: entry.name.clone(),
                    accent: entry.lang_code.clone(),
                    gender: entry.gender.clone(),
                    description: format!("{} ({})", entry.language, entry.region),
                    engine: ChunkKey::DEFAULT_ENGINE.to_string(),
                    installed: true,
                });
            }
        }
    }

    let selected = selected_voice(db, runtime, document_id);
    Ok(VoiceCatalog {
        active_engine,
        selected_voice: selected,
        model_installed: paradee_installed || kokoro_installed,
        paradee_installed,
        kokoro_installed,
        espeak_available,
        voices,
    })
}

/// Validates and persists a narration voice globally or per document, updating
/// the active session and flushing queued audio if the voice changed.
pub fn set_voice(
    db: &Database,
    runtime: &NarrationRuntime,
    voice: &str,
    document_id: Option<&str>,
) -> AppResult<String> {
    let voice = ChunkKey::validate_voice_name(voice.trim())?;
    let in_paradee = crate::tts::model_store::ParadeeManifest::embedded()
        .voices
        .iter()
        .any(|v| v.id == voice);
    let in_kokoro = crate::tts::model_store::KokoroManifest::embedded()
        .voices
        .iter()
        .any(|v| v.id == voice);
    if !in_paradee && !in_kokoro {
        return Err(AppError::NotFound(format!(
            "voice {voice:?} is not a known Paradee or Kokoro voice"
        )));
    }
    if let Some(doc_id) = document_id {
        validate_document_id(doc_id)?;
        settings::set(db, &voice_doc_key(doc_id), voice)?;
    } else {
        settings::set(db, VOICE_KEY, voice)?;
    }
    runtime.set_selected_voice(voice.to_string());

    let mut should_restream = false;
    let matches_session = runtime
        .with_status(|s| document_id.map_or(true, |id| s.document_id() == id))
        .unwrap_or(false);
    if matches_session {
        runtime.with_session(|session| {
            if session.voice() != voice {
                session.set_voice(voice);
                should_restream = session.state() == NarrationState::Playing;
            }
        });
        if should_restream {
            restream(db, runtime)?;
        } else {
            let _ = runtime.with_player(|player| player.clear());
        }
    }
    Ok(voice.to_string())
}

/// Synthesizes and plays a single word (feature 387 fallback).
pub fn speak_word(
    db: &Database,
    runtime: &NarrationRuntime,
    word: &str,
    voice: Option<&str>,
) -> AppResult<bool> {
    let trimmed = word.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument(
            "a word to pronounce is required".into(),
        ));
    }
    if trimmed.chars().count() > 256 {
        return Err(AppError::InvalidArgument(
            "the word to pronounce is too long".into(),
        ));
    }
    let chosen_voice = match voice.map(str::trim).filter(|v| !v.is_empty()) {
        Some(v) => ChunkKey::validate_voice_name(v)?.to_string(),
        None => selected_voice(db, runtime, None),
    };
    let backend = runtime.ensure_backend(&data_dir())?;
    let spoken = apply_pronunciation(db, trimmed)?;
    if spoken.trim().is_empty() {
        return Err(AppError::Tts("the word produced no speakable text".into()));
    }
    let audio = backend.synthesize(&SynthesisRequest {
        text: spoken,
        voice: chosen_voice,
        speed: 1.0,
    })?;
    if audio.samples.is_empty() {
        return Ok(false);
    }
    runtime.ensure_player()?;
    let shaped = {
        let (pitch, volume) = voice_shape(db);
        voice::shape(&audio, pitch, volume)
    };
    runtime
        .with_player(|player| player.play_oneshot(&shaped))
        .ok_or_else(|| AppError::Tts("no audio output device is open".into()))??;
    Ok(true)
}

/// Synthesises queued utterances WITHOUT holding `runtime.session` across
/// cache reads or ONNX inference, so `pause`/`stop`/`status` remain responsive.
fn fill_unlocked(
    db: &Database,
    runtime: &NarrationRuntime,
    backend: &dyn SynthesisBackend,
) -> AppResult<Vec<SynthesizedChunk>> {
    let rules = pronunciation_rules(db)?;
    let engine_name = backend.info().backend;

    let Some((doc_id, generation, planned)) = runtime
        .with_session(|session| {
            session.set_pronunciation_rules(rules);
            let planned = session.plan_next_chunks(&engine_name)?;
            Ok::<_, AppError>((
                session.document_id().to_string(),
                session.generation(),
                planned,
            ))
        })
        .transpose()?
    else {
        return Err(AppError::Other("the narration session disappeared".into()));
    };

    if planned.is_empty() {
        return Ok(Vec::new());
    }

    let cache = ChunkCache::new(db);
    let mut synthesized = Vec::with_capacity(planned.len());
    for item in planned {
        let hit = cache.get(&item.key, &item.spoken)?;
        let (audio, from_cache) = match hit {
            Some(audio) => (audio, true),
            None => {
                let audio = backend.synthesize(&SynthesisRequest {
                    text: item.spoken.clone(),
                    voice: item.voice.clone(),
                    speed: 1.0,
                })?;
                cache.put(&item.key, &item.spoken, &audio)?;
                (audio, false)
            }
        };
        if audio.samples.is_empty() {
            continue;
        }
        synthesized.push(SynthesizedChunk::new(
            item.key,
            item.utterance,
            audio,
            from_cache,
        ));
    }

    let pushed = runtime.with_session(|session| {
        if session.document_id() != doc_id || session.generation() != generation {
            return Vec::new();
        }
        for chunk in &synthesized {
            session.push_chunk(chunk.clone());
        }
        synthesized
    });
    Ok(pushed.unwrap_or_default())
}

// ── Use cases ──────────────────────────────────────────────────────────

/// Loads a document for narration, positioned at `page` (feature 271: the
/// reader's current page).
///
/// Supplying text does **not** start playback. The reader presses play; a reader
/// who opens a paper should not be read to unbidden.
pub fn open(
    db: &Database,
    runtime: &NarrationRuntime,
    document_id: &str,
    page: i64,
    text: &str,
) -> AppResult<NarrationStatus> {
    validate_document_id(document_id)?;
    validate_page(page)?;
    validate_text(text)?;

    // One reader, one document: switching books stops the previous narration
    // rather than leaving a voice reading something that is no longer open.
    runtime.unload();

    let voice = selected_voice(db, runtime, Some(document_id));
    let mut info = engine_for(runtime);
    info.voice = voice.clone();
    let mut session = NarrationSession::new(document_id, info);
    session.set_voice(voice);
    session.set_pronunciation_rules(pronunciation_rules(db)?);
    session.supply(page, text);
    runtime.install(session);

    status(db, runtime, document_id)
}

/// Extends the page window (features 277, 300).
pub fn supply_pages(
    db: &Database,
    runtime: &NarrationRuntime,
    document_id: &str,
    pages: &[NarrationPage],
) -> AppResult<NarrationStatus> {
    validate_document_id(document_id)?;
    validate_pages(pages)?;
    require_session(runtime, document_id)?;

    runtime.with_session(|session| {
        for page in pages {
            session.supply(page.page, &page.text);
        }
    });

    status(db, runtime, document_id)
}

/// Starts or resumes playback (features 251, 253, 261, 262).
///
/// Loads the engine and opens the audio device on the way in. Both are slow and
/// both can fail, and doing them here rather than at startup means a machine with
/// no sound card and no voice pack still runs the app.
pub fn play(
    db: &Database,
    runtime: &NarrationRuntime,
    document_id: &str,
) -> AppResult<NarrationStatus> {
    validate_document_id(document_id)?;
    require_session(runtime, document_id)?;

    let backend = runtime.ensure_backend(&data_dir())?;
    runtime.ensure_player()?;

    let voice = selected_voice(db, runtime, Some(document_id));
    let mut info = engine_for(runtime);
    info.voice = voice.clone();
    runtime.with_session(|session| {
        session.set_engine(info);
        session.set_voice(voice);
    });

    let produced = fill_unlocked(db, runtime, backend.as_ref())?;

    let (primed, step, resume_elapsed) = runtime
        .with_session(|session| (session.primed(), session.speed_step(), session.elapsed_ms()))
        .unwrap_or((false, crate::tts::playback::DEFAULT_STEP, 0));
    if !primed {
        return Err(AppError::Tts(
            "there is nothing to read: no text has been supplied for this page yet".into(),
        ));
    }

    let _ = runtime.with_player(|player| player.set_step(step));
    append_all(runtime, &produced, voice_shape(db))?;
    runtime.with_session(|session| session.play());
    let _ = runtime.with_player(|player| player.play());
    runtime.reset_clock_at(resume_elapsed);

    status(db, runtime, document_id)
}

/// Suspends playback, keeping the queue so a resume is instant (features 252, 302).
pub fn pause(
    db: &Database,
    runtime: &NarrationRuntime,
    document_id: &str,
) -> AppResult<NarrationStatus> {
    validate_document_id(document_id)?;
    require_session(runtime, document_id)?;

    if let Some(speed) = runtime.with_status(|s| s.status().speed) {
        advance_if_finished(db, runtime, speed);
    }
    runtime.with_session(|session| session.pause());
    let _ = runtime.with_player(|player| player.pause());
    runtime.stop_clock();

    status(db, runtime, document_id)
}

/// Stops and discards everything queued (feature 254).
pub fn stop(
    db: &Database,
    runtime: &NarrationRuntime,
    document_id: &str,
) -> AppResult<NarrationStatus> {
    validate_document_id(document_id)?;
    require_session(runtime, document_id)?;

    runtime.with_session(|session| session.stop());
    let _ = runtime.with_player(|player| player.stop());
    runtime.stop_clock();

    // The stretch of reading ends here, so the history says how long it was
    // rather than how long it has been since.
    close_progress(db, document_id)?;

    status(db, runtime, document_id)
}

/// Sets the playback rate (features 261, 262).
pub fn set_speed(
    db: &Database,
    runtime: &NarrationRuntime,
    document_id: &str,
    speed: f64,
) -> AppResult<NarrationStatus> {
    validate_document_id(document_id)?;
    require_session(runtime, document_id)?;

    if let Some(prev) = runtime.with_status(|s| (s.state(), s.status().speed)) {
        if prev.0 == NarrationState::Playing {
            let pitch = voice_shape(db).0.multiplier().max(f64::EPSILON);
            runtime.commit_clock(prev.1 / pitch);
        }
    }

    let step = runtime
        .with_session(|session| session.set_speed_step(step_from_speed(speed)))
        .ok_or_else(|| AppError::NotFound(format!("no narration open for {document_id}")))?;

    let _ = runtime.with_player(|player| player.set_step(step));

    status(db, runtime, document_id)
}

/// Skips forward or backward by whole sentences (features 258, 259).
pub fn skip(
    db: &Database,
    runtime: &NarrationRuntime,
    document_id: &str,
    delta: i64,
) -> AppResult<NarrationStatus> {
    validate_document_id(document_id)?;
    require_session(runtime, document_id)?;

    let moved = runtime
        .with_session(|session| session.skip(delta))
        .ok_or_else(|| AppError::NotFound(format!("no narration open for {document_id}")))?;
    if !moved {
        // Refused rather than clamped: a half-skip leaves the highlight between
        // two sentences, covering nothing.
        return Err(AppError::InvalidArgument(format!(
            "cannot skip {delta} sentences from here"
        )));
    }

    restream(db, runtime)?;
    status(db, runtime, document_id)
}

/// Moves to a specific sentence — click-to-read, and the catch-up on resume (302).
pub fn seek(
    db: &Database,
    runtime: &NarrationRuntime,
    document_id: &str,
    page: i64,
    utterance_index: u32,
) -> AppResult<NarrationStatus> {
    validate_document_id(document_id)?;
    validate_page(page)?;
    require_session(runtime, document_id)?;

    let outcome = runtime
        .with_session(|session| session.seek((page, utterance_index)))
        .ok_or_else(|| AppError::NotFound(format!("no narration open for {document_id}")))?;
    match outcome {
        SeekOutcome::Moved => {}
        // "Not supplied" and "outside the range being read" are different
        // refusals (features 273–276), and each one has to say which it is.
        SeekOutcome::NotSupplied => {
            return Err(AppError::NotFound(format!(
                "sentence {utterance_index} of page {page} has not been supplied"
            )));
        }
        SeekOutcome::OutsideRange => {
            return Err(AppError::InvalidArgument(format!(
                "page {page} is outside the pages this narration is reading"
            )));
        }
    }

    restream(db, runtime)?;
    status(db, runtime, document_id)
}

/// Discards and re-queues audio after a skip, seek, or voice change.
fn restream(db: &Database, runtime: &NarrationRuntime) -> AppResult<()> {
    let _ = runtime.with_player(|player| player.clear());

    let Some(backend) = runtime.backend() else {
        runtime.reset_clock();
        return Ok(());
    };

    let produced = fill_unlocked(db, runtime, backend.as_ref())?;
    append_all(runtime, &produced, voice_shape(db))?;
    runtime.reset_clock();
    Ok(())
}

/// What the dock reads, and what scroll-following watches.
pub fn status(
    db: &Database,
    runtime: &NarrationRuntime,
    document_id: &str,
) -> AppResult<NarrationStatus> {
    validate_document_id(document_id)?;

    let Some(open) =
        runtime.with_status(|session| (session.document_id().to_string(), session.status()))
    else {
        return Ok(NarrationStatus::empty(engine_for(runtime)));
    };
    let (open_id, mut current) = open;
    if open_id != document_id {
        return Err(AppError::NotFound(format!(
            "no narration open for {document_id}"
        )));
    }

    if current.state == NarrationState::Playing {
        advance_if_finished(db, runtime, current.speed);
        if let Some(advanced) = runtime.with_status(|session| session.status()) {
            current = advanced;
        }
        top_up(db, runtime)?;
    }

    note_progress(db, document_id, &current)?;

    Ok(current)
}

/// Retires every chunk whose measured duration has passed, dividing playback
/// speed by `Pitch::multiplier()` so pitched resampling stays in sync with the
/// highlight.
fn advance_if_finished(db: &Database, runtime: &NarrationRuntime, speed: f64) {
    let pitch = voice_shape(db).0.multiplier().max(f64::EPSILON);
    let effective_rate = speed / pitch;
    let elapsed = runtime.commit_clock(effective_rate);
    let new_elapsed = runtime.with_session(|session| {
        session.advance_past(elapsed);
        session.elapsed_ms()
    });
    if let Some(offset) = new_elapsed {
        runtime.set_clock_elapsed(offset);
    }
}

/// Keeps the ring fed so the dock's buffered figure is a real measurement rather
/// than the last thing that happened to be true.
fn top_up(db: &Database, runtime: &NarrationRuntime) -> AppResult<()> {
    let Some(backend) = runtime.backend() else {
        return Ok(());
    };
    let produced = fill_unlocked(db, runtime, backend.as_ref())?;
    append_all(runtime, &produced, voice_shape(db))
}

/// Whether the page is following the voice (features 300, 301).
pub fn is_following(runtime: &NarrationRuntime) -> bool {
    runtime
        .with_session(|session| session.state().is_active())
        .unwrap_or(false)
}

/// What the dock shows when the engine is unavailable (features 347, 348).
pub fn engine_info(runtime: &NarrationRuntime) -> EngineInfo {
    engine_for(runtime)
}

/// Load the voice pack before reporting engine state to the dock.
pub fn ensure_engine(runtime: &NarrationRuntime) -> EngineInfo {
    if runtime.backend().is_none() && runtime.backend_error().is_none() {
        let _ = runtime.ensure_backend(&data_dir());
    }
    runtime.engine_info()
}

/// The on-disk cache's accounting (features 279, 280).
pub fn cache_stats(db: &Database) -> AppResult<NarrationCacheStats> {
    ChunkCache::new(db).stats()
}

/// Empties the cache (features 280, 281).
pub fn clear_cache(db: &Database) -> AppResult<usize> {
    ChunkCache::new(db).clear()
}

fn engine_for(runtime: &NarrationRuntime) -> EngineInfo {
    runtime.engine_info()
}

// ── Storage ────────────────────────────────────────────────────────────

/// Where the pronunciation rules live in the `settings` table.
const PRONUNCIATION_KEY: &str = "narration.pronunciation.rules";

/// Where the export queue lives.
const EXPORT_QUEUE_KEY: &str = "narration.export.queue";

/// The prefix of the per-document narration history keys.
const HISTORY_KEY_PREFIX: &str = "narration.history.";

/// How many history entries one document keeps.
const HISTORY_LIMIT: usize = 200;

/// How many jobs the export queue keeps.
const QUEUE_LIMIT: usize = 50;

/// Reads a JSON setting, treating an absent one as the default.
///
/// `settings::get_json` parses the literal `null` when the key is missing,
/// which is not a `Vec`; asking for an `Option` and unwrapping it is the
/// difference between "no rules yet" and a serialisation error on a fresh
/// install.
fn read_json<T: serde::de::DeserializeOwned + Default>(db: &Database, key: &str) -> AppResult<T> {
    let value: Option<T> = settings::get_json(db, key)?;
    Ok(value.unwrap_or_default())
}

// ── The pronunciation dictionary ───────────────────────────────────────

/// Every pronunciation rule the reader has written.
pub fn pronunciation_rules(db: &Database) -> AppResult<Vec<PronunciationRule>> {
    read_json(db, PRONUNCIATION_KEY)
}

/// Adds a rule, or replaces the one with the same id.
///
/// Replacing rather than appending is what makes adding a rule idempotent: the
/// reader presses "save" twice and the second press changes nothing.
pub fn add_pronunciation_rule(
    db: &Database,
    rule: PronunciationRule,
) -> AppResult<PronunciationRule> {
    rule.validate()?;
    let mut rules = pronunciation_rules(db)?;
    match rules.iter_mut().find(|existing| existing.id == rule.id) {
        Some(existing) => *existing = rule.clone(),
        None => rules.push(rule.clone()),
    }
    settings::set_json(db, PRONUNCIATION_KEY, &rules)?;
    Ok(rule)
}

/// Removes a rule, reporting whether there was one.
pub fn remove_pronunciation_rule(db: &Database, id: &str) -> AppResult<bool> {
    let mut rules = pronunciation_rules(db)?;
    let before = rules.len();
    rules.retain(|rule| rule.id != id);
    if rules.len() == before {
        return Ok(false);
    }
    settings::set_json(db, PRONUNCIATION_KEY, &rules)?;
    Ok(true)
}

/// The text the voice is given, after the reader's rules.
///
/// The rules are applied **before** the phonemizer, because the phonemizer
/// reads a word's spelling and has no idea that "Papyrus" is "PAY-puh-rus".
pub fn apply_pronunciation(db: &Database, text: &str) -> AppResult<String> {
    let rules = pronunciation_rules(db)?;
    pronunciation::apply_pronunciation(text, &rules)
}

/// The pronunciation rules as JSON, for the reader to keep a copy of.
pub fn export_narration_rules(db: &Database) -> AppResult<String> {
    let rules = pronunciation_rules(db)?;
    Ok(serde_json::to_string_pretty(&rules)?)
}

/// Reads a set of rules from JSON and adds them to the dictionary.
///
/// A rule that will not work is skipped and reported rather than refused: the
/// reader is importing a set they wrote somewhere else, and one bad pattern
/// must not cost them the other ninety-nine.
pub fn import_narration_rules(db: &Database, json: &str) -> AppResult<ImportReport> {
    let incoming: Vec<PronunciationRule> = serde_json::from_str(json)?;
    let mut rules = pronunciation_rules(db)?;
    let mut report = ImportReport {
        imported: 0,
        skipped: Vec::new(),
    };

    for rule in incoming {
        match rule.validate() {
            Ok(()) => {
                match rules.iter_mut().find(|existing| existing.id == rule.id) {
                    Some(existing) => *existing = rule,
                    None => rules.push(rule),
                }
                report.imported += 1;
            }
            Err(e) => report.skipped.push(e.to_string()),
        }
    }

    settings::set_json(db, PRONUNCIATION_KEY, &rules)?;
    Ok(report)
}

// ── The document on disk ───────────────────────────────────────────────

/// The document's path, title and page count.
fn document_row(db: &Database, document_id: &str) -> AppResult<(PathBuf, String, u32)> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let row: Option<(String, String, i64)> = conn
        .query_row(
            "SELECT path, title, pages FROM documents WHERE id = ?1",
            params![document_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    drop(conn);

    let Some((path, title, pages)) = row else {
        return Err(AppError::NotFound(format!("document {document_id}")));
    };
    Ok((
        PathBuf::from(path),
        title,
        u32::try_from(pages.max(0)).unwrap_or(0),
    ))
}

// ── Chapters ────────────────────────────────────────────────────────────

/// The document's chapters, taken from its own outline.
///
/// The outline is the source of the chapters: a document that says what its
/// chapters are is believed over anything this app could invent. A document
/// with no outline gets one range covering the whole book, so an M4B always
/// has a chapter rather than an empty table.
pub fn chapter_ranges(db: &Database, document_id: &str) -> AppResult<Vec<ChapterRange>> {
    validate_document_id(document_id)?;
    let (path, title, pages) = document_row(db, document_id)?;
    let entries = crate::services::pdf::outline(&path).unwrap_or_default();
    Ok(export::chapter_ranges_from_outline(&entries, pages, &title))
}

/// The chapters an export will use: the reader's own, or the document's.
fn resolve_chapters(
    db: &Database,
    document_id: &str,
    plan: &ExportPlan,
) -> AppResult<Vec<ChapterRange>> {
    if plan.chapters.is_empty() {
        chapter_ranges(db, document_id)
    } else {
        Ok(plan.chapters.clone())
    }
}

// ── The segments ────────────────────────────────────────────────────────

/// One sentence of a page, as the narrator reads it.
///
/// The segmenter is the backend's, and it is the **same** one that will do
/// the speaking. A second segmentation in the browser would disagree with it
/// about which sentence is number three, and the queue would show one
/// sentence while the voice read another.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NarrationSegment {
    /// The 1-based page the sentence is on.
    pub page: i64,
    /// The sentence's ordinal on that page.
    pub index: u32,
    /// The sentence as it will be spoken.
    pub text: String,
    /// Where the sentence starts on the page, in UTF-16 code units.
    pub start: u32,
    /// Where it ends.
    pub end: u32,
}

/// The sentences of a page, as the narrator will read them.
pub fn segment_page(document_id: &str, page: i64, text: &str) -> AppResult<Vec<NarrationSegment>> {
    validate_page(page)?;
    validate_text(text)?;
    Ok(
        crate::tts::segment::utterances_for_page(document_id, page, text)
            .into_iter()
            .map(|utterance| NarrationSegment {
                page: utterance.page,
                index: utterance.index,
                text: utterance.text,
                start: utterance.span.start,
                end: utterance.span.end,
            })
            .collect(),
    )
}

// ── The export ──────────────────────────────────────────────────────────

/// The narration of a whole document, and where its chapters fall in it.
struct Narration {
    audio: AudioBuffer,
    markers: Vec<ChapterMarker>,
}

/// Synthesises the document's narration, chapter by chapter.
///
/// The pronunciation rules are applied to every sentence before it reaches
/// the backend, so the exported audiobook says "PAY-puh-rus" exactly as the
/// live narration does.
fn narrate(
    db: &Database,
    document_id: &str,
    chapters: &[ChapterRange],
    backend: &dyn SynthesisBackend,
) -> AppResult<Narration> {
    let (path, _title, _pages) = document_row(db, document_id)?;
    let texts = export::page_texts(&path)?;
    let rules = pronunciation_rules(db)?;
    let voice = selected_voice(db, crate::tts::runtime(), Some(document_id));

    let mut samples: Vec<i16> = Vec::new();
    let mut sample_rate = ChunkKey::KOKORO_SAMPLE_RATE;
    let mut markers: Vec<ChapterMarker> = Vec::with_capacity(chapters.len());
    let mut elapsed_ms = 0u64;

    for chapter in chapters {
        let chapter_start = samples.len();
        for (index, text) in texts.iter().enumerate() {
            let page = i64::try_from(index).unwrap_or(0) + 1;
            if !chapter.contains(page) {
                continue;
            }
            for utterance in crate::tts::segment::utterances_for_page(document_id, page, text) {
                let spoken = pronunciation::apply_pronunciation(&utterance.text, &rules)?;
                if spoken.trim().is_empty() {
                    continue;
                }
                let audio = backend.synthesize(&SynthesisRequest {
                    text: spoken,
                    voice: voice.clone(),
                    speed: 1.0,
                })?;
                if audio.samples.is_empty() {
                    continue;
                }
                if samples.is_empty() {
                    sample_rate = audio.sample_rate;
                }
                samples.extend_from_slice(&audio.samples);
            }
        }

        let chapter_samples = samples.len() - chapter_start;
        let duration_ms = (chapter_samples as u64 * 1000) / u64::from(sample_rate.max(1));
        markers.push(ChapterMarker {
            title: chapter.title.clone(),
            start_ms: elapsed_ms,
            end_ms: elapsed_ms + duration_ms,
            start_page: chapter.start_page,
            end_page: chapter.end_page,
        });
        elapsed_ms += duration_ms;
    }

    Ok(Narration {
        audio: AudioBuffer::mono(sample_rate, samples)?,
        markers,
    })
}

/// The speech engine, or the reason there is not one.
fn load_backend() -> AppResult<Arc<dyn SynthesisBackend>> {
    crate::tts::runtime().ensure_backend(&data_dir())
}

/// Writes the narration as a WAV (feature 323).
///
/// A WAV needs no encoder, so this works on a machine with nothing installed
/// but the voice pack. The result is a union: a machine whose engine cannot
/// load gets the *unavailable* arm with the reason, not an error.
pub fn export_wav(
    db: &Database,
    document_id: &str,
    plan: &ExportPlan,
    output: &Path,
) -> AppResult<ExportResult> {
    validate_document_id(document_id)?;
    let backend = match load_backend() {
        Ok(backend) => backend,
        Err(e) => return Ok(ExportResult::unavailable(e.to_string())),
    };
    export_wav_with(db, document_id, plan, output, backend.as_ref())
}

/// Writes the narration as a WAV, with the engine given rather than found.
///
/// The engine is a parameter so the writer can be exercised against the
/// deterministic fake backend instead of the real weights.
pub fn export_wav_with(
    db: &Database,
    document_id: &str,
    plan: &ExportPlan,
    output: &Path,
    backend: &dyn SynthesisBackend,
) -> AppResult<ExportResult> {
    validate_document_id(document_id)?;
    let chapters = resolve_chapters(db, document_id, plan)?;
    let narration = narrate(db, document_id, &chapters, backend)?;
    let bytes = export::write_wav(output, &narration.audio)?;
    Ok(ExportResult::Written {
        path: output.to_string_lossy().into_owned(),
        bytes,
        chapters: narration.markers.len(),
    })
}

/// Writes the narration as an MP3 or an M4B (features 321, 322).
///
/// The encoder is looked for **first**, before anything is synthesised: a
/// machine with no `ffmpeg` should say so immediately rather than spend an
/// hour making audio it cannot compress.
pub fn export_with_ffmpeg(
    db: &Database,
    document_id: &str,
    plan: &ExportPlan,
    output: &Path,
) -> AppResult<ExportResult> {
    let found = export::find_ffmpeg();
    export_with_ffmpeg_using(db, document_id, plan, output, found.as_deref(), None)
}

/// Writes the narration through the encoder, with the encoder and the engine
/// given rather than found.
///
/// Both are parameters so that the "the encoder is not installed" branch — a
/// first-class outcome, not an error — can be exercised on a machine that
/// happens to have `ffmpeg` installed.
pub fn export_with_ffmpeg_using(
    db: &Database,
    document_id: &str,
    plan: &ExportPlan,
    output: &Path,
    ffmpeg: Option<&Path>,
    backend: Option<&dyn SynthesisBackend>,
) -> AppResult<ExportResult> {
    validate_document_id(document_id)?;

    let Some(ffmpeg) = ffmpeg else {
        return Ok(ExportResult::unavailable(export::missing_ffmpeg_reason()));
    };

    let owned: Option<Arc<dyn SynthesisBackend>> = match backend {
        Some(_) => None,
        None => Some(match load_backend() {
            Ok(backend) => backend,
            Err(e) => return Ok(ExportResult::unavailable(e.to_string())),
        }),
    };
    let backend: &dyn SynthesisBackend = match backend {
        Some(backend) => backend,
        None => owned.as_deref().expect("the backend was loaded above"),
    };

    let chapters = resolve_chapters(db, document_id, plan)?;
    let narration = narrate(db, document_id, &chapters, backend)?;

    let stem = output
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or("narration".to_string());

    // The intermediates live beside the output and are removed afterwards, so
    // a failed run leaves nothing behind and a crashed one leaves files whose
    // names say what they are.
    let wav_path = output.with_file_name(format!("{stem}.narration.wav"));
    let wav_bytes = export::write_wav(&wav_path, &narration.audio)?;

    let metadata_path = output.with_file_name(format!("{stem}.chapters.txt"));
    let metadata = if plan.format == ExportFormat::M4b {
        let table = export::export_chapter_markers(plan, &narration.markers)?;
        std::fs::write(&metadata_path, table)?;
        Some(metadata_path.clone())
    } else {
        None
    };

    let cover = plan
        .cover_path
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .filter(|path| path.is_file());

    // The encoder writes to a part file which is renamed into place, so a
    // failed export does not leave half a file where the reader expects a
    // whole one.
    let part_path = output.with_file_name(format!("{stem}.part.{}", plan.format.extension()));
    let arguments = export::ffmpeg_arguments(
        plan.format,
        plan.quality,
        &wav_path,
        &part_path,
        cover.as_deref(),
        metadata.as_deref(),
    );

    let outcome = export::run_ffmpeg(ffmpeg, &arguments);

    let _ = std::fs::remove_file(&wav_path);
    if let Some(metadata) = &metadata {
        let _ = std::fs::remove_file(metadata);
    }

    if let Err(e) = outcome {
        let _ = std::fs::remove_file(&part_path);
        return Err(e);
    }

    std::fs::rename(&part_path, output)?;
    let bytes = std::fs::metadata(output)
        .map(|meta| meta.len())
        .unwrap_or(wav_bytes);

    Ok(ExportResult::Written {
        path: output.to_string_lossy().into_owned(),
        bytes,
        chapters: narration.markers.len(),
    })
}

// ── The export queue ────────────────────────────────────────────────────

/// The jobs waiting to be exported.
pub fn export_queue(db: &Database) -> AppResult<Vec<ExportJob>> {
    read_json(db, EXPORT_QUEUE_KEY)
}

/// Adds a job to the queue, or replaces the one with the same id.
pub fn enqueue_export(db: &Database, job: ExportJob) -> AppResult<()> {
    let mut queue = export_queue(db)?;
    match queue.iter_mut().find(|existing| existing.id == job.id) {
        Some(existing) => *existing = job,
        None => queue.push(job),
    }
    while queue.len() > QUEUE_LIMIT {
        queue.remove(0);
    }
    settings::set_json(db, EXPORT_QUEUE_KEY, &queue)
}

// ── The narration history ───────────────────────────────────────────────

/// One stretch of reading: what was read, when, and for how long.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryEntry {
    /// Stable identifier.
    pub id: String,
    /// The document that was read.
    pub document_id: String,
    /// The page the reader was on.
    pub page: i64,
    /// When the stretch began, in epoch milliseconds.
    pub started_at_ms: u64,
    /// When the stretch began, written out for the reader.
    pub started_at: String,
    /// How long the reading took, in milliseconds.
    pub duration_ms: u64,
    /// How many sentences were read.
    pub sentences: u32,
    /// The last sentence read, so the reader can recognise it.
    pub text: String,
}

/// What the reader has heard since the page last changed.
#[derive(Debug, Clone)]
struct Recorder {
    document_id: String,
    page: i64,
    started_at_ms: u64,
    last_tick_ms: u64,
    duration_ms: u64,
    sentences: u32,
    text: String,
}

impl Recorder {
    fn new(document_id: &str, page: i64, now_ms: u64, text: String) -> Self {
        Self {
            document_id: document_id.to_string(),
            page,
            started_at_ms: now_ms,
            last_tick_ms: now_ms,
            duration_ms: 0,
            sentences: 0,
            text,
        }
    }

    fn into_entry(self) -> HistoryEntry {
        HistoryEntry {
            id: format!("{}:{}:{}", self.document_id, self.page, self.started_at_ms),
            document_id: self.document_id,
            page: self.page,
            started_at_ms: self.started_at_ms,
            started_at: format_timestamp(self.started_at_ms),
            duration_ms: self.duration_ms,
            sentences: self.sentences,
            text: self.text,
        }
    }
}

/// The recorders, one per document.
///
/// Process-wide for the same reason the narration runtime is: there is one
/// reader and one speaker, and a second history would be a second answer to
/// "what did I just listen to".
fn recorders() -> &'static Mutex<HashMap<String, Recorder>> {
    static RECORDER: OnceLock<Mutex<HashMap<String, Recorder>>> = OnceLock::new();
    RECORDER.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Milliseconds since the epoch.
fn now_ms() -> u64 {
    u64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0),
    )
    .unwrap_or(0)
}

/// Writes an epoch timestamp for the reader.
fn format_timestamp(millis: u64) -> String {
    let seconds = i64::try_from(millis).unwrap_or(i64::MAX);
    match chrono::DateTime::from_timestamp_millis(seconds) {
        Some(moment) => moment.format("%Y-%m-%d %H:%M:%S").to_string(),
        None => String::new(),
    }
}

/// Records what the reader has just heard.
///
/// The stretch ends when the page changes, because that is the boundary a
/// reader recognises: "I listened to page 12" is a thing they remember, and
/// "I listened for four seconds" is not.
fn note_progress(db: &Database, document_id: &str, status: &NarrationStatus) -> AppResult<()> {
    if status.page < 1 {
        return Ok(());
    }
    let now = now_ms();

    let closed = {
        let mut guard = recorders()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        let existing = guard.get(document_id).cloned();
        match existing {
            Some(recorder) if recorder.page == status.page => {
                let recorder = guard
                    .get_mut(document_id)
                    .expect("the recorder was just found");
                let delta = now.saturating_sub(recorder.last_tick_ms);
                if status.state == NarrationState::Playing {
                    recorder.duration_ms = recorder.duration_ms.saturating_add(delta);
                }
                recorder.last_tick_ms = now;
                if !status.text.is_empty() && status.text != recorder.text {
                    recorder.text = status.text.clone();
                    recorder.sentences = recorder.sentences.saturating_add(1);
                }
                None
            }
            other => {
                guard.remove(document_id);
                let recorder = Recorder::new(document_id, status.page, now, status.text.clone());
                guard.insert(document_id.to_string(), recorder);
                other.map(Recorder::into_entry)
            }
        }
    };
    if let Some(entry) = closed {
        record_history(db, &entry)?;
    }
    Ok(())
}

/// Closes the open stretch of reading for a document.
fn close_progress(db: &Database, document_id: &str) -> AppResult<()> {
    let closed = {
        let mut guard = recorders()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        guard.remove(document_id).map(Recorder::into_entry)
    };
    if let Some(entry) = closed {
        record_history(db, &entry)?;
    }
    Ok(())
}

/// Adds an entry to a document's history, newest first.
///
/// Public because the reading itself is a use case the caller may want to
/// record: a stretch of reading the reader ended themselves is still reading.
pub fn record_history(db: &Database, entry: &HistoryEntry) -> AppResult<()> {
    let key = history_key(&entry.document_id);
    let mut entries: Vec<HistoryEntry> = read_json(db, &key)?;
    entries.insert(0, entry.clone());
    entries.truncate(HISTORY_LIMIT);
    settings::set_json(db, &key, &entries)
}

/// The settings key a document's history lives under.
fn history_key(document_id: &str) -> String {
    format!("{HISTORY_KEY_PREFIX}{document_id}")
}

/// What the reader has listened to, newest first.
pub fn narration_history(
    db: &Database,
    document_id: &str,
    limit: usize,
) -> AppResult<Vec<HistoryEntry>> {
    validate_document_id(document_id)?;
    let mut entries: Vec<HistoryEntry> = read_json(db, &history_key(document_id))?;
    entries.truncate(limit);
    Ok(entries)
}

// ── The engine's self-test ──────────────────────────────────────────────

/// What the engine can do, and what it costs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SelfTest {
    /// Whether a sentence can be spoken at all.
    pub available: bool,
    /// The backend that would do it.
    pub backend: String,
    /// The provider doing the work, e.g. `cpu`.
    pub provider: String,
    /// Whether the speech model is installed.
    pub model_installed: bool,
    /// Whether the text frontend is installed.
    pub frontend_installed: bool,
    /// How long one short sentence took, in milliseconds.
    pub sample_ms: Option<u64>,
    /// Why the engine cannot speak, when it cannot.
    pub reason: Option<String>,
    /// How many sentences are already cached on disk.
    pub cache_chunks: u64,
}

/// Runs the engine's self-test (features 349, 350).
///
/// Four questions, and each of them is one the reader can act on: is the
/// model there, is the text frontend there, which provider is doing the work,
/// and what does one sentence cost. The cost is measured rather than guessed,
/// because "1.3× real time" and "seven seconds a sentence" are very different
/// answers to the same question.
pub fn engine_self_test(db: &Database) -> AppResult<SelfTest> {
    let model_dir = data_dir().join(crate::tts::MODEL_SUBDIR);
    let mut test = engine_self_test_in(db, &model_dir)?;
    if test.available {
        test.sample_ms = Some(measure_sentence_cost(db)?);
    }
    Ok(test)
}

/// The self-test without the measurement.
///
/// Recognises either Paradee 8M (`voices/paradee`) or Kokoro 82M (`voices/kokoro`).
pub fn engine_self_test_in(db: &Database, model_dir: &Path) -> AppResult<SelfTest> {
    let kokoro_path = model_dir.join(crate::tts::engine::KOKORO_MODEL_FILE);
    let kokoro_installed = kokoro_path.is_file();

    let direct_paradee = model_dir.join(crate::tts::engine::PARADEE_MODEL_FILE);
    let sibling_paradee = model_dir
        .parent()
        .map(|parent| {
            parent
                .join("paradee")
                .join(crate::tts::engine::PARADEE_MODEL_FILE)
        })
        .unwrap_or_default();
    let paradee_installed = direct_paradee.is_file() || sibling_paradee.is_file();
    let model_installed = paradee_installed || kokoro_installed;

    let frontend = crate::tts::phonemizer::discover_espeak();
    let frontend_installed = frontend.is_ok();

    let info = crate::tts::runtime().engine_info();
    let backend = if paradee_installed {
        ChunkKey::PARADEE_ENGINE.to_string()
    } else if kokoro_installed {
        ChunkKey::DEFAULT_ENGINE.to_string()
    } else {
        info.backend
    };

    let reason: Option<String> = match &frontend {
        Err(e) => Some(e.to_string()),
        Ok(_) if model_installed => None,
        Ok(_) => crate::tts::engine::missing_model_reason(&kokoro_path),
    };

    Ok(SelfTest {
        available: reason.is_none(),
        backend,
        provider: info.provider,
        model_installed,
        frontend_installed,
        sample_ms: None,
        reason,
        cache_chunks: ChunkCache::new(db).stats()?.chunks,
    })
}

/// How long one short sentence takes, in milliseconds.
fn measure_sentence_cost(db: &Database) -> AppResult<u64> {
    let backend = load_backend()?;
    let voice = selected_voice(db, crate::tts::runtime(), None);
    let started = std::time::Instant::now();
    let _ = backend.synthesize(&SynthesisRequest {
        text: "The quick brown fox jumps over the lazy dog.".to_string(),
        voice,
        speed: 1.0,
    })?;
    Ok(u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX))
}

// ── Reading a selection ─────────────────────────────────────────────────

/// Reads the reader's selection aloud (feature 272).
pub fn read_selection(
    db: &Database,
    runtime: &NarrationRuntime,
    document_id: &str,
    page: i64,
    text: &str,
) -> AppResult<NarrationStatus> {
    validate_document_id(document_id)?;
    validate_page(page)?;
    validate_text(text)?;
    if text.trim().is_empty() {
        return Err(AppError::InvalidArgument(
            "there is nothing selected to read".into(),
        ));
    }

    runtime.unload();
    let voice = selected_voice(db, runtime, Some(document_id));
    let mut info = engine_for(runtime);
    info.voice = voice.clone();
    let mut session = NarrationSession::new(document_id, info);
    session.set_voice(voice.clone());
    session.set_pronunciation_rules(pronunciation_rules(db)?);
    session.supply(page, text);
    runtime.install(session);

    let backend = runtime.ensure_backend(&data_dir())?;
    runtime.ensure_player()?;

    let mut updated_info = engine_for(runtime);
    updated_info.voice = voice;
    runtime.with_session(|session| session.set_engine(updated_info));

    let produced = fill_unlocked(db, runtime, backend.as_ref())?;
    if produced.is_empty() {
        return Err(AppError::Tts(
            "the selection produced no audio to read".into(),
        ));
    }

    let step = runtime
        .with_status(|session| session.speed_step())
        .unwrap_or(crate::tts::playback::DEFAULT_STEP);
    let _ = runtime.with_player(|player| player.set_step(step));
    append_all(runtime, &produced, voice_shape(db))?;
    runtime.with_session(|session| session.play());
    let _ = runtime.with_player(|player| player.play());
    runtime.reset_clock();

    let mut current = status(db, runtime, document_id)?;
    current.span = CharSpan::ZERO;
    Ok(current)
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── Validation ───────────────────────────────────────────────────────

    #[test]
    fn a_document_id_must_be_a_plain_identifier() {
        assert!(validate_document_id("d1").is_ok());
        assert!(validate_document_id("2f9c-4e1a-B").is_ok());
        // The id is part of the cache key, so a separator in it could make two
        // utterances claim the same cached audio.
        assert!(validate_document_id("").is_err());
        assert!(validate_document_id("a:b").is_err());
        assert!(validate_document_id("d/1").is_err());
        assert!(validate_document_id(&"x".repeat(65)).is_err());
    }

    #[test]
    fn page_numbers_are_one_based() {
        assert!(validate_page(1).is_ok());
        assert!(validate_page(400).is_ok());
        assert!(validate_page(0).is_err());
        assert!(validate_page(-1).is_err());
    }

    #[test]
    fn a_page_beyond_the_payload_limit_is_refused() {
        // Not a limit on pages; a limit on what one IPC call can cost.
        assert!(validate_text(&"a".repeat(MAX_PAGE_CHARS)).is_ok());
        assert!(validate_text(&"a".repeat(MAX_PAGE_CHARS + 1)).is_err());
    }

    #[test]
    fn a_supply_call_must_carry_a_bounded_number_of_pages() {
        assert!(validate_pages(&[]).is_err());

        let at_limit: Vec<NarrationPage> = (1..=MAX_PAGES_PER_CALL as i64)
            .map(|page| NarrationPage {
                page,
                text: "text.".into(),
            })
            .collect();
        assert!(validate_pages(&at_limit).is_ok());

        let over: Vec<NarrationPage> = (1..=MAX_PAGES_PER_CALL as i64 + 1)
            .map(|page| NarrationPage {
                page,
                text: "text.".into(),
            })
            .collect();
        assert!(validate_pages(&over).is_err());
    }

    #[test]
    fn a_supply_call_refuses_a_page_numbered_zero() {
        let pages = vec![NarrationPage {
            page: 0,
            text: "text.".into(),
        }];
        assert!(validate_pages(&pages).is_err());
    }

    // ── Status without a session ─────────────────────────────────────────

    #[test]
    fn the_status_of_a_closed_document_is_a_dock_with_nothing_in_it() {
        // The dock polls this constantly; it must render, not throw.
        let db = Database::open_in_memory().unwrap();
        let runtime = NarrationRuntime::default();
        let status = status(&db, &runtime, "d1").unwrap();

        assert_eq!(status.state, NarrationState::Idle);
        assert!(status.document_id.is_empty());
        assert_eq!(status.text, "");
    }

    #[test]
    fn an_unavailable_engine_reports_why_rather_than_only_that_it_is() {
        let runtime = NarrationRuntime::default();
        let info = engine_info(&runtime);
        assert!(
            info.backend == ChunkKey::DEFAULT_ENGINE || info.backend == ChunkKey::PARADEE_ENGINE,
            "unexpected backend: {}",
            info.backend
        );
        assert_eq!(info.provider, "cpu", "CPU is the default provider");
        assert!(!info.available);
        assert!(
            info.reason.is_some(),
            "a play button that produces nothing has to be able to say why"
        );
    }

    #[test]
    fn following_is_off_when_nothing_is_playing() {
        let runtime = NarrationRuntime::default();
        assert!(!is_following(&runtime));
    }

    #[test]
    fn a_document_with_no_narration_open_is_not_found_rather_than_empty() {
        // "Nothing is playing" and "you asked about a different book" are
        // different answers, and conflating them shows one book's sentence
        // highlighted in another.
        let db = Database::open_in_memory().unwrap();
        let runtime = NarrationRuntime::default();
        runtime.unload();

        let mut session = NarrationSession::new("d1", engine_for(&runtime));
        session.supply(1, "One. Two.");
        runtime.install(session);

        assert!(status(&db, &runtime, "d1").is_ok());
        let err = status(&db, &runtime, "d2").expect_err("d2 is not loaded");
        assert!(matches!(err, AppError::NotFound(_)));
    }

    #[test]
    fn the_playhead_clock_starts_stopped_and_reports_zero() {
        let runtime = NarrationRuntime::default();
        assert_eq!(runtime.elapsed_ms(1.0), 0);
        runtime.reset_clock();
        // Whatever the machine's timer resolution, a clock started just now is
        // inside the first millisecond or two.
        assert!(runtime.elapsed_ms(1.0) < 1_000);
        runtime.stop_clock();
        assert_eq!(runtime.elapsed_ms(1.0), 0);
    }

    #[test]
    fn a_stopped_clock_does_not_advance_the_highlight() {
        // Pausing has to freeze the playhead, or the highlight runs on while the
        // reader is not listening — and the reader's eyes get ahead of the voice.
        let db = Database::open_in_memory().unwrap();
        {
            let conn = db.conn().lock().unwrap();
            conn.execute(
                "INSERT INTO documents (id, title, path, hash) VALUES ('d1', 'T', '/a.pdf', 'h')",
                [],
            )
            .unwrap();
        }
        let cache = ChunkCache::new(&db);
        let runtime = NarrationRuntime::default();
        let mut session = NarrationSession::new("d1", engine_for(&runtime));
        session.supply(1, "One. Two. Three.");
        session
            .fill(&cache, &crate::tts::engine::FakeBackend::new())
            .unwrap();
        session.play();
        runtime.install(session);

        runtime.stop_clock();
        advance_if_finished(&db, &runtime, 1.0);

        assert_eq!(
            runtime.with_status(|s| s.cursor()).unwrap(),
            (1, 0),
            "a paused reader's highlight must not run on"
        );
        assert!(runtime.with_status(|s| s.primed()).unwrap());
    }
}

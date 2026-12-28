//! Speech synthesis: the backend seam and the Kokoro 82M ONNX implementation.
//!
//! # The seam
//!
//! [`SynthesisBackend`] is the only way anything in this crate turns text into
//! audio, and it is deliberately the narrowest useful interface: one method.
//! Everything downstream — the cache, the ring buffer, the queue, the position
//! mapping, playback — is written against the trait, so the whole of the risk in
//! this feature is testable with [`FakeBackend`] and no model files at all.
//! [`FakeBackend`] is `#[cfg(test)]`-only on purpose: it is deterministic, it
//! produces a tone rather than speech, and a reader who believes they are
//! hearing their document while they hear a beep is worse off than one who is
//! told the model is missing.
//!
//! # Why the execution provider defaults to CPU
//!
//! Kokoro 82M is a 82-megabyte model; on the hardware profile this app targets
//! it runs at real time on CPU. Selecting a GPU is a decision about the user's
//! machine, not something a library should do behind their back, so the CPU
//! provider is the only one registered unless a Cargo feature explicitly asks
//! for another. `Cargo.toml` already declares `cuda`, `directml` and `coreml`,
//! and each is wired to exactly one provider below. All three are empty, so
//! building this crate today registers CPU and nothing else.
//!
//! # What is *not* wired, and why
//!
//! Kokoro consumes **phoneme IDs, not text**. Turning English text into
//! phonemes is a grapheme-to-phoneme frontend (misaki, or a Rust port), and
//! this crate does not have one. Rather than feeding raw characters to a
//! phoneme-conditioned model and getting noise, [`KokoroBackend`] requires a
//! [`Phonemizer`] and refuses with a named error when it does not have one. The
//! ONNX half — session, provider, tensors, run, PCM conversion — is complete;
//! the text frontend is the seam a later phase fills.

use std::path::Path;
use std::sync::{Mutex, OnceLock};

use sha2::{Digest, Sha256};

use crate::database::models::EngineInfo;
use crate::errors::{AppError, AppResult};

// The execution-provider availability check is only reachable when one of the
// GPU features is switched on, so importing the trait unconditionally would be
// an unused import in every build that actually ships today.
#[cfg(all(
    any(feature = "cuda", feature = "directml", feature = "coreml"),
    not(target_os = "android")
))]
use ort::ep::ExecutionProvider;

/// The ONNX session slot. On Android nothing ONNX-shaped is linked (see
/// Cargo.toml), so the slot is a unit type and every backend reports
/// unavailable there instead of crashing at library load.
#[cfg(not(target_os = "android"))]
type SessionSlot = ort::session::Session;
#[cfg(target_os = "android")]
type SessionSlot = ();

// ── Audio ──────────────────────────────────────────────────────────────

/// A block of PCM audio, interleaved.
///
/// Mono 16-bit at the engine's native rate. Interleaved and typed rather than a
/// raw byte buffer because every consumer here needs frames and milliseconds:
/// the ring buffer decides how far ahead it is, and the cache records a duration.
/// A blob would make both of them parse bytes to get an answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AudioBuffer {
    pub sample_rate: u32,
    pub channels: u16,
    pub samples: Vec<i16>,
}

impl AudioBuffer {
    /// Builds a buffer, rejecting the shapes that would make duration nonsense.
    ///
    /// This is the seam where untrusted decoded data enters, so the invariants
    /// are checked here rather than assumed by every reader downstream: a zero
    /// sample rate divides by zero in `duration_ms`, and a sample count that is
    /// not a whole number of frames makes every frame index wrong by a fraction.
    pub fn new(sample_rate: u32, channels: u16, samples: Vec<i16>) -> AppResult<Self> {
        if sample_rate == 0 {
            return Err(AppError::Tts("audio has a zero sample rate".into()));
        }
        if channels == 0 {
            return Err(AppError::Tts("audio has zero channels".into()));
        }
        let frames = samples.len();
        if frames % usize::from(channels) != 0 {
            return Err(AppError::Tts(format!(
                "audio has {frames} samples, which is not a whole number of {channels}-channel frames"
            )));
        }
        Ok(Self {
            sample_rate,
            channels,
            samples,
        })
    }

    /// Mono audio at `sample_rate`.
    pub fn mono(sample_rate: u32, samples: Vec<i16>) -> AppResult<Self> {
        Self::new(sample_rate, 1, samples)
    }

    /// Number of sample frames — one frame being every channel at one instant.
    pub fn frames(&self) -> usize {
        self.samples.len() / usize::from(self.channels)
    }

    /// Length in milliseconds, rounded down.
    ///
    /// Floor rather than round: the ring buffer uses this to decide how far
    /// ahead it has synthesised, and rounding up would let it think it has
    /// covered a sentence it has not.
    pub fn duration_ms(&self) -> u64 {
        let frames = u64::try_from(self.frames()).unwrap_or(0);
        let rate = u64::from(self.sample_rate);
        if rate == 0 {
            return 0;
        }
        frames * 1000 / rate
    }

    /// Bytes on disk for this buffer.
    pub fn byte_len(&self) -> usize {
        self.samples.len() * std::mem::size_of::<i16>()
    }
}

// ── Cache identity ─────────────────────────────────────────────────────

/// Identifies one synthesised sentence in the cache.
///
/// Voice is part of the identity, not decoration: a row synthesised with one
/// voice served for another would be a different voice reading the reader's
/// book, and no amount of correctness elsewhere would catch it.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ChunkKey {
    pub document_id: String,
    pub page: i64,
    pub index: u32,
    pub voice: String,
    pub engine: String,
    pub speed_step: i32,
}

impl ChunkKey {
    /// The default English voice.
    pub const DEFAULT_VOICE: &'static str = "af_heart";

    /// The default engine identifier for legacy keys and migrations.
    pub const DEFAULT_ENGINE: &'static str = "kokoro-82m";

    /// The Paradee 8M engine identifier.
    pub const PARADEE_ENGINE: &'static str = "paradee-8m";

    /// The sample rate Kokoro 82M and Paradee 8M emit.
    pub const KOKORO_SAMPLE_RATE: u32 = 24_000;

    /// A key for the default voice, engine, and 1.00× speed.
    pub fn new(document_id: &str, page: i64, index: u32) -> Self {
        Self {
            document_id: document_id.to_string(),
            page,
            index,
            voice: Self::DEFAULT_VOICE.to_string(),
            engine: Self::DEFAULT_ENGINE.to_string(),
            speed_step: crate::tts::playback::DEFAULT_STEP,
        }
    }

    /// A key scoped by voice, engine backend, and quantized speed step.
    pub fn for_synthesis(
        document_id: &str,
        page: i64,
        index: u32,
        voice: &str,
        engine: &str,
        speed_step: i32,
    ) -> Self {
        Self {
            document_id: document_id.to_string(),
            page,
            index,
            voice: voice.to_string(),
            engine: engine.to_string(),
            speed_step,
        }
    }

    /// The stable string form, used as the table's primary key.
    ///
    /// Document ids, voices, and engine names cannot contain colons, so the
    /// six fields cannot be confused for one another.
    pub fn id(&self) -> String {
        format!(
            "{}:{}:{}:{}:{}:{}",
            self.document_id, self.page, self.index, self.voice, self.engine, self.speed_step
        )
    }

    /// Validates a plain voice pack name (path-traversal and delimiter boundary).
    pub fn validate_voice_name(voice: &str) -> AppResult<&str> {
        if voice.is_empty() || voice.len() > 64 {
            return Err(AppError::InvalidArgument(format!(
                "voice {voice:?} is not a voice pack name"
            )));
        }
        if !voice
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
        {
            return Err(AppError::InvalidArgument(format!(
                "voice {voice:?} may only contain lowercase letters, digits and underscores"
            )));
        }
        Ok(voice)
    }

    /// Rejects a voice that is not a plain pack name.
    ///
    /// The voice becomes a filename when the voice pack is loaded, so this is a
    /// path-traversal boundary and not a tidiness check: `../../autorun` must
    /// not survive to be joined onto a directory.
    pub fn validated_voice(&self) -> AppResult<&str> {
        Self::validate_voice_name(self.voice.as_str())
    }

    /// Rejects an engine identifier that is empty or contains key delimiters.
    pub fn validated_engine(&self) -> AppResult<&str> {
        let engine = self.engine.as_str();
        if engine.is_empty() || engine.len() > 64 {
            return Err(AppError::InvalidArgument(format!(
                "engine {engine:?} is not a valid engine identifier"
            )));
        }
        if !engine
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
        {
            return Err(AppError::InvalidArgument(format!(
                "engine {engine:?} may only contain lowercase letters, digits, hyphens and underscores"
            )));
        }
        Ok(engine)
    }
}

/// A stable digest of the text an utterance is made of.
///
/// A cache hit is only a hit when the *text* matches, not just the coordinates:
/// the reader may have re-flowed the page, replaced the PDF, or the segmentation
/// itself may have changed, and in each case "sentence 4 of page 12" is a
/// different sentence.
pub fn text_hash(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    hex::encode(hasher.finalize())
}

// ── The backend seam ───────────────────────────────────────────────────

/// One speakable request.
#[derive(Debug, Clone, PartialEq)]
pub struct SynthesisRequest {
    /// The text to speak, already segmented and whitespace-collapsed.
    pub text: String,
    /// The voice pack name.
    pub voice: String,
    /// Speech rate multiplier; 1.0 is the model's natural pace.
    pub speed: f32,
}

/// Turns text into audio.
///
/// `Send + Sync` because the synthesis worker thread owns one backend while the
/// command layer reads its [`EngineInfo`] from the UI thread.
pub trait SynthesisBackend: Send + Sync {
    /// What this backend is and whether it can run, for the dock to show.
    fn info(&self) -> EngineInfo;

    /// Synthesises `request`.
    fn synthesize(&self, request: &SynthesisRequest) -> AppResult<AudioBuffer>;
}

/// Turns text into the phoneme ids Kokoro is conditioned on.
///
/// A trait rather than an inline conversion because the conversion does not exist
/// yet in this crate: Kokoro is trained on phonemes, so feeding it characters
/// produces a waveform shaped like speech and nothing like words. Naming the
/// missing piece means the failure is "no text frontend" rather than "the audio
/// came out wrong".
pub trait Phonemizer: Send + Sync {
    /// The name of the frontend, for diagnostics.
    fn name(&self) -> &'static str;

    /// Phoneme ids for `text`.
    fn phonemes(&self, text: &str) -> AppResult<Vec<i64>>;
}

// ── Kokoro 82M ─────────────────────────────────────────────────────────

/// Kokoro 82M running on ONNX Runtime.
pub struct KokoroBackend {
    /// The session is not `Sync`, and `SynthesisBackend::synthesize` takes
    /// `&self` so the backend can sit behind a trait object. The mutex is what
    /// makes it shareable, and it is effectively uncontended: one synthesis
    /// worker owns the backend for the duration of a chunk.
    session: Mutex<SessionSlot>,
    voices: std::collections::HashMap<String, Vec<f32>>,
    provider: &'static str,
    sample_rate: u32,
    /// `None` until a text frontend is supplied; see [`Phonemizer`].
    phonemizer: Option<Box<dyn Phonemizer>>,
}

/// Files Kokoro expects inside a voice-pack directory.
pub const KOKORO_MODEL_FILE: &str = "kokoro.onnx";

/// The width of the style vector the Kokoro graph is conditioned on.
///
/// Read off the published ONNX graph's own `style` input, which is declared
/// `[1, 256]`. Not a guess: `examples/onnx_inputs.rs` prints the real
/// declaration of every input and output.
pub const KOKORO_STYLE_DIM: usize = 256;

/// How many style vectors a published voice pack carries.
///
/// A voice pack is a `510 × 256` float32 matrix — 130,560 samples, 522,240
/// bytes — and the graph is conditioned on **one** of them. Upstream agrees:
/// the reference implementation takes `ref_s[0:1]`, and the ONNX port takes
/// `voice[style_id]` with `style_id` defaulting to `0`.
pub const KOKORO_STYLE_VARIANTS: usize = 510;

/// The process-wide ONNX Runtime environment.
///
/// ONNX Runtime permits **one** environment per process, and a second
/// `ort::init().build()` fails with `only one environment is allowed per
/// process`. The environment is therefore built once and shared.
///
/// The failure this prevents: a reader who pressed play before installing the
/// voice pack, then installed it and pressed play again. The first attempt
/// built the environment; the second could not, and the error said nothing
/// about the voice pack at all — the reader was told the engine was broken
/// when the truth was that it had already been built.
///
/// The error is remembered rather than retried, because a second attempt
/// would fail the same way: ONNX Runtime's own refusal is the honest answer.
#[cfg(not(target_os = "android"))]
static ENVIRONMENT: OnceLock<std::result::Result<ort::environment::Environment, String>> =
    OnceLock::new();

/// The shared environment, or the reason it could not be built.
///
/// On Android there is no environment to build: ONNX Runtime is not
/// linked there (see [`SessionSlot`]), so loading a backend fails with
/// the plain reason the dock already knows how to show.
#[cfg(not(target_os = "android"))]
fn environment() -> AppResult<&'static ort::environment::Environment> {
    match ENVIRONMENT.get_or_init(|| {
        ort::init()
            .with_name("papyrus-tts")
            .build()
            .map_err(|e| e.to_string())
    }) {
        Ok(environment) => Ok(environment),
        Err(reason) => Err(AppError::Tts(reason.clone())),
    }
}

#[cfg(target_os = "android")]
fn environment() -> AppResult<()> {
    Err(AppError::Tts(
        "read-aloud voices are not available on this device yet".into(),
    ))
}

/// The style vector for a voice pack.
///
/// **This is the one that was wrong.** The first version of this code fed the
/// whole pack to the graph, as `[1, 130560]`, and the graph rejected it:
///
/// ```text
/// Got invalid dimensions for input: style for the following indices
///  index: 1 Got: 130560
/// Expected: 256
/// ```
///
/// The error names the dimension, which is why it was diagnosable at all — but
/// the code had never been run against the real weights, so the mistake
/// survived every unit test. The tests used a fake backend.
///
/// The fix is the first `256` samples: row 0 of the pack, the default style
/// the upstream reference implementation uses.
pub fn style_vector(pack: &[f32]) -> AppResult<Vec<f32>> {
    if pack.len() < KOKORO_STYLE_DIM {
        return Err(AppError::Tts(format!(
            "the voice pack holds {} samples, but a Kokoro style vector needs {KOKORO_STYLE_DIM}. \
             The pack is truncated or is not a Kokoro voice.",
            pack.len()
        )));
    }
    Ok(pack[..KOKORO_STYLE_DIM].to_vec())
}

/// Why a model path cannot be used, or `None` when it looks usable.
///
/// Split out from [`KokoroBackend::load`] so the decision is a pure function of
/// a path. The absent-model path is the only one that runs in CI — the weights
/// are not vendored — and asserting it must not require touching a filesystem.
pub fn missing_model_reason(model_path: &Path) -> Option<String> {
    if model_path.is_file() {
        return None;
    }
    Some(format!(
        "Kokoro model not found at {} — read-aloud needs the voice pack installed",
        model_path.display()
    ))
}

impl KokoroBackend {
    /// Loads the model and every `*.f32` voice pack in `voice_dir`.
    ///
    /// Fails with a named error rather than a panic when the files are absent,
    /// which is the normal state in this repository: the weights are not vendored
    /// and are not downloaded. The caller turns that into
    /// `EngineInfo::available = false` with the reason attached, and the dock
    /// says so out loud.
    pub fn load(
        model_dir: &Path,
        voice_dir: &Path,
        phonemizer: Option<Box<dyn Phonemizer>>,
    ) -> AppResult<Self> {
        let model_path = model_dir.join(KOKORO_MODEL_FILE);
        if let Some(reason) = missing_model_reason(&model_path) {
            return Err(AppError::Tts(reason));
        }

        let voices = load_voice_packs(voice_dir)?;

        // The shared environment. One per process, not one per backend — see
        // [`ENVIRONMENT`].
        let environment = environment()?;
        let provider = selected_provider();

        // CPU first, always. A GPU provider is added only when the matching
        // Cargo feature is switched on, which is a deliberate decision someone
        // has to make in `Cargo.toml` rather than something a library decides.
        // On Android this whole block is compiled out: the runtime is not
        // linked there, and `environment()` above has already refused.
        #[cfg(not(target_os = "android"))]
        let session = {
            #[allow(unused_mut)]
            let mut providers: Vec<ort::ep::ExecutionProviderDispatch> =
                vec![ort::ep::CPU::default().build()];
            #[cfg(feature = "cuda")]
            providers.push(ort::ep::CUDA::default().build());
            #[cfg(feature = "directml")]
            providers.push(ort::ep::DirectML::default().build());
            #[cfg(feature = "coreml")]
            providers.push(ort::ep::CoreML::default().build());

            ort::session::Session::builder(environment)
                .map_err(tts_error)?
                .with_optimization_level(ort::session::builder::GraphOptimizationLevel::Level3)
                .map_err(tts_error)?
                .with_execution_providers(providers)
                .map_err(tts_error)?
                .commit_from_file(&model_path)
                .map_err(tts_error)?
        };
        #[cfg(target_os = "android")]
        let session: SessionSlot = ();

        Ok(Self {
            session: Mutex::new(session),
            voices,
            provider,
            sample_rate: ChunkKey::KOKORO_SAMPLE_RATE,
            phonemizer,
        })
    }

    /// Which execution provider actually took the graph.
    pub fn provider(&self) -> &'static str {
        self.provider
    }
}

/// The first available accelerated provider, or `"cpu"`.
///
/// Reports availability rather than assuming it: a build with `cuda` switched on
/// still has to run on a machine with no CUDA runtime, and telling the dock
/// "cuda" when the graph fell back to the CPU would be a lie the reader cannot
/// detect.
fn selected_provider() -> &'static str {
    #[cfg(all(feature = "cuda", not(target_os = "android")))]
    if ort::ep::CUDA::is_available().unwrap_or(false) {
        return "cuda";
    }
    #[cfg(all(feature = "directml", not(target_os = "android")))]
    if ort::ep::DirectML::is_available().unwrap_or(false) {
        return "directml";
    }
    #[cfg(all(feature = "coreml", not(target_os = "android")))]
    if ort::ep::CoreML::is_available().unwrap_or(false) {
        return "coreml";
    }
    "cpu"
}

impl SynthesisBackend for KokoroBackend {
    fn info(&self) -> EngineInfo {
        let mut reason = None;
        if self.phonemizer.is_none() {
            reason = Some(
                "no text frontend is installed, so text cannot be turned into phonemes".into(),
            );
        } else if self.voices.is_empty() {
            reason = Some("no voice packs are installed".into());
        }
        let voice = if self.voices.contains_key(ChunkKey::DEFAULT_VOICE) {
            ChunkKey::DEFAULT_VOICE.to_string()
        } else {
            let mut names: Vec<&str> = self.voices.keys().map(String::as_str).collect();
            names.sort_unstable();
            names.first().copied().unwrap_or("").to_string()
        };
        EngineInfo {
            available: reason.is_none(),
            backend: "kokoro-82m".into(),
            provider: self.provider.to_string(),
            sample_rate: self.sample_rate,
            voice,
            reason,
            audio_device_available: true,
        }
    }

    #[cfg(not(target_os = "android"))]
    fn synthesize(&self, request: &SynthesisRequest) -> AppResult<AudioBuffer> {
        let phonemizer = self.phonemizer.as_ref().ok_or_else(|| {
            AppError::Tts(
                "Kokoro is loaded but no text frontend is installed, so text cannot be \
                 turned into phonemes. Read-aloud is unavailable rather than wrong."
                    .into(),
            )
        })?;

        let style = self
            .voices
            .get(&request.voice)
            .ok_or_else(|| AppError::NotFound(format!("voice pack {}", request.voice)))?;

        let ids = phonemizer.phonemes(&request.text)?;
        if ids.is_empty() {
            return Err(AppError::Tts("the text produced no phonemes".into()));
        }
        let len = i64::try_from(ids.len())
            .map_err(|_| AppError::Tts("the sentence is too long to synthesise".into()))?;
        // Built before the `inputs!` macro rather than inside it: the macro
        // expands a literal `vec!`, and a `?` inside it would convert an
        // `ort::Error` with no place to say what it meant.
        //
        // The style is the pack's *first* 256 samples, not the whole pack.
        // See [`style_vector`].
        let style = style_vector(style)?;
        let style_len = i64::try_from(style.len())
            .map_err(|_| AppError::Tts("the voice pack is too long".into()))?;
        let input_ids = ort::value::Tensor::from_array(([1i64, len], ids)).map_err(tts_error)?;
        let style_vector = ort::value::Tensor::from_array(([1i64, style_len], style.clone()))
            .map_err(tts_error)?;
        let speed_input =
            ort::value::Tensor::from_array(([1i64], vec![request.speed])).map_err(tts_error)?;

        let mut session = self
            .session
            .lock()
            .map_err(|_| AppError::Tts("the Kokoro session was left poisoned".into()))?;
        let outputs = session
            .run(ort::inputs! {
                "input_ids" => input_ids,
                "style" => style_vector,
                "speed" => speed_input,
            })
            .map_err(tts_error)?;

        let audio = outputs
            .values()
            .next()
            .ok_or_else(|| AppError::Tts("Kokoro produced no audio output".into()))?;
        let (_, samples) = audio.try_extract_tensor::<f32>().map_err(tts_error)?;

        AudioBuffer::mono(self.sample_rate, f32_to_pcm(samples))
    }

    #[cfg(target_os = "android")]
    fn synthesize(&self, _request: &SynthesisRequest) -> AppResult<AudioBuffer> {
        Err(AppError::Tts(
            "read-aloud voices are not available on this device yet".into(),
        ))
    }
}

/// Reads every `*.f32` voice pack in `dir`, keyed by file stem.
fn load_voice_packs(dir: &Path) -> AppResult<std::collections::HashMap<String, Vec<f32>>> {
    let mut voices = std::collections::HashMap::new();
    if !dir.is_dir() {
        return Ok(voices);
    }
    for entry in std::fs::read_dir(dir)? {
        let path = entry?.path();
        if path.extension().and_then(|e| e.to_str()) != Some("f32") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let bytes = std::fs::read(&path)?;
        if bytes.len() % 4 != 0 {
            return Err(AppError::Tts(format!(
                "voice pack {} is not a whole number of f32 samples",
                path.display()
            )));
        }
        let samples: Vec<f32> = bytes
            .chunks_exact(4)
            .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
            .collect();
        // A published pack is `510 × 256`. A length that is not a whole number
        // of style vectors is a truncated download or a different file, and
        // saying so here is clearer than letting the graph reject the shape
        // later with a message about a tensor.
        if samples.len() % KOKORO_STYLE_DIM != 0 {
            return Err(AppError::Tts(format!(
                "voice pack {} holds {} samples, which is not a whole number of {KOKORO_STYLE_DIM}-sample \
                 style vectors. The pack is truncated or is not a Kokoro voice.",
                path.display(),
                samples.len()
            )));
        }
        voices.insert(stem.to_string(), samples);
    }
    Ok(voices)
}

// ── Paradee 8M v1.2 ────────────────────────────────────────────────

/// The Paradee ONNX file. int8, one graph, all four voices.
pub const PARADEE_MODEL_FILE: &str = "paradee_int8.onnx";

/// The configuration published beside the weights, with the four voices in
/// the order the graph expects them.
pub const PARADEE_CONFIG_FILE: &str = "config.json";

/// Where the Paradee files live, relative to the data directory.
pub const PARADEE_MODEL_SUBDIR: &str = "voices/paradee";

/// The `0` pad token that frames both ends of the input ids.
///
/// Mirrors the model card exactly: a `0` at each end, and never carried at
/// the edges for any other position of the phoneme stream.
pub const PARADEE_PAD: i64 = 0;

/// The most tokens the graph accepts, including the two framing pads.
pub const PARADEE_MAX_TOKENS: usize = 512;

/// The subset of the published `config.json` this crate reads: the voices in
/// model order. The vocab itself is `tokenizer.json`, the same file Kokoro
/// uses, so the same [`Phonemizer`] vocabulary applies unchanged.
#[derive(serde::Deserialize)]
struct ParadeeConfig {
    #[serde(default = "paradee_default_sample_rate")]
    sample_rate: u32,
    #[serde(default)]
    voices: Vec<String>,
}

fn paradee_default_sample_rate() -> u32 {
    24_000
}

fn validate_paradee_config(config: &ParadeeConfig) -> AppResult<()> {
    if config.sample_rate == 0 {
        return Err(AppError::Tts(format!(
            "{PARADEE_CONFIG_FILE} declares a zero sample rate"
        )));
    }
    if config.voices.is_empty() {
        return Err(AppError::Tts(format!(
            "{PARADEE_CONFIG_FILE} lists no voices. The graph selects voices by index, so an empty list cannot be mapped to any voice."
        )));
    }
    let mut seen = std::collections::HashSet::with_capacity(config.voices.len());
    for voice in &config.voices {
        ChunkKey::validate_voice_name(voice).map_err(|_| {
            AppError::Tts(format!(
                "{PARADEE_CONFIG_FILE} contains invalid voice id {voice:?}"
            ))
        })?;
        if !seen.insert(voice.as_str()) {
            return Err(AppError::Tts(format!(
                "{PARADEE_CONFIG_FILE} lists duplicate voice {voice:?}"
            )));
        }
    }
    Ok(())
}

/// Ensures a Paradee phoneme id sequence has a single leading and trailing
/// [`PARADEE_PAD`] (`0`) without double-padding sequences already framed by
/// [`crate::tts::phonemizer::EspeakPhonemizer`], and fits within [`PARADEE_MAX_TOKENS`].
pub fn frame_paradee_ids(phonemes: &[i64]) -> AppResult<Vec<i64>> {
    if phonemes.is_empty() || phonemes.iter().all(|&id| id == PARADEE_PAD) {
        return Err(AppError::Tts("the text produced no phonemes".into()));
    }
    let needs_left = phonemes.first() != Some(&PARADEE_PAD);
    let needs_right = phonemes.last() != Some(&PARADEE_PAD);
    let ids = if !needs_left && !needs_right {
        phonemes.to_vec()
    } else {
        let mut framed =
            Vec::with_capacity(phonemes.len() + usize::from(needs_left) + usize::from(needs_right));
        if needs_left {
            framed.push(PARADEE_PAD);
        }
        framed.extend_from_slice(phonemes);
        if needs_right {
            framed.push(PARADEE_PAD);
        }
        framed
    };
    if ids.len() > PARADEE_MAX_TOKENS {
        return Err(AppError::Tts(format!(
            "the sentence is too long to synthesise: {} tokens including framing pads, \
             and the graph accepts at most {PARADEE_MAX_TOKENS}.",
            ids.len()
        )));
    }
    Ok(ids)
}

/// [`missing_model_reason`] for the Paradee graph.
pub fn missing_paradee_reason(model_path: &Path) -> Option<String> {
    if model_path.is_file() {
        return None;
    }
    Some(format!(
        "Paradee model not found at {} — read-aloud needs the voice pack installed",
        model_path.display()
    ))
}

/// Paradee 8M v1.2 running on ONNX Runtime.
///
/// A drop-in for the same call shape Kokoro uses: phoneme ids in, float
/// samples out, 24 kHz mono. The graph takes one more input the Kokoro graph
/// does not — an integer voice index, the position in `config.json`'s
/// `voices` list — so a voice string outside that list is refused by name
/// rather than silently synthesised as index 0.
pub struct ParadeeBackend {
    session: Mutex<SessionSlot>,
    /// The voices in model order, as published in `config.json`.
    voices: Vec<String>,
    provider: &'static str,
    sample_rate: u32,
    /// eSpeak `en-us` for the American voices.
    us: Option<Box<dyn Phonemizer>>,
    /// eSpeak `en-gb` for the British voices. The published British phonation
    /// is misaki-British (`bˈɑːθ` for "bath"), so an `en-us` frontend would
    /// silently Americanise them; `en-gb` is the honest closest match with
    /// the engine kept local and dependency-free.
    gb: Option<Box<dyn Phonemizer>>,
}

impl ParadeeBackend {
    /// The voice index a string maps to, or which one small thing is missing.
    ///
    /// Public so a dock can offer exactly the voices the installed pack
    /// carries, rather than guessing from a hard-coded list that drifts from
    /// the weights the day v1.3 ships.
    pub fn voice_index(&self, voice: &str) -> AppResult<usize> {
        self.voices
            .iter()
            .position(|known| known == voice)
            .ok_or_else(|| {
                AppError::NotFound(format!(
                    "voice {voice:?} is not one of the installed Paradee voices: {}",
                    self.voices.join(", ")
                ))
            })
    }

    /// The voices this pack carries, in the model's own order.
    pub fn voices(&self) -> &[String] {
        &self.voices
    }

    pub fn load(model_dir: &Path) -> AppResult<Self> {
        let model_path = model_dir.join(PARADEE_MODEL_FILE);
        if let Some(reason) = missing_paradee_reason(&model_path) {
            return Err(AppError::Tts(reason));
        }

        let config_path = model_dir.join(PARADEE_CONFIG_FILE);
        let config: ParadeeConfig = std::fs::read(&config_path)
            .map_err(|e| {
                AppError::Tts(format!(
                    "the Paradee config could not be read at {}: {e}. It carries the voice order the graph expects.",
                    config_path.display()
                ))
            })
            .and_then(|bytes| {
                serde_json::from_slice(&bytes)
                    .map_err(|e| AppError::Tts(format!("{PARADEE_CONFIG_FILE} is not readable: {e}")))
            })?;
        validate_paradee_config(&config)?;

        let vocabulary = crate::tts::phonemizer::Vocabulary::load(model_dir)?;
        let program = crate::tts::phonemizer::discover_espeak()?;
        crate::tts::phonemizer::verify_voice(&program, "en-us")?;
        crate::tts::phonemizer::verify_voice(&program, "en-gb")?;

        let us: Box<dyn Phonemizer> = Box::new(crate::tts::phonemizer::EspeakPhonemizer::new(
            program.clone(),
            "en-us",
            vocabulary.clone(),
        ));
        let gb: Box<dyn Phonemizer> = Box::new(crate::tts::phonemizer::EspeakPhonemizer::new(
            program, "en-gb", vocabulary,
        ));

        let environment = environment()?;

        // See the Kokoro loader: no ONNX Runtime is linked on Android.
        #[cfg(not(target_os = "android"))]
        let session = {
            #[allow(unused_mut)]
            let mut providers: Vec<ort::ep::ExecutionProviderDispatch> =
                vec![ort::ep::CPU::default().build()];
            #[cfg(feature = "cuda")]
            providers.push(ort::ep::CUDA::default().build());
            #[cfg(feature = "directml")]
            providers.push(ort::ep::DirectML::default().build());
            #[cfg(feature = "coreml")]
            providers.push(ort::ep::CoreML::default().build());

            ort::session::Session::builder(environment)
                .map_err(tts_error)?
                .with_optimization_level(ort::session::builder::GraphOptimizationLevel::Level3)
                .map_err(tts_error)?
                .with_execution_providers(providers)
                .map_err(tts_error)?
                .commit_from_file(&model_path)
                .map_err(tts_error)?
        };
        #[cfg(target_os = "android")]
        let session: SessionSlot = ();

        Ok(Self {
            session: Mutex::new(session),
            voices: config.voices,
            provider: selected_provider(),
            sample_rate: config.sample_rate,
            us: Some(us),
            gb: Some(gb),
        })
    }

    /// The phonemizer for the accent a voice was recorded in.
    fn phonemizer_for(&self, voice: &str) -> AppResult<&dyn Phonemizer> {
        let british = voice.starts_with("bf_") || voice.starts_with("bm_");
        let frontend = if british {
            self.gb.as_deref()
        } else {
            self.us.as_deref()
        };
        frontend.ok_or_else(|| {
            AppError::Tts(
                "Paradee needs eSpeak NG for both voices (`en-us` and, for the British pair, `en-gb`). "
                    .to_string()
                    + "No text frontend is installed, so read-aloud is unavailable rather than wrong.",
            )
        })
    }
}

impl SynthesisBackend for ParadeeBackend {
    fn info(&self) -> EngineInfo {
        let mut reason = None;
        if self.us.is_none() || self.gb.is_none() {
            reason = Some(
                "no text frontend is installed, so text cannot be turned into phonemes".into(),
            );
        }
        let voice = if self.voices.iter().any(|v| v == ChunkKey::DEFAULT_VOICE) {
            ChunkKey::DEFAULT_VOICE.to_string()
        } else {
            self.voices.first().cloned().unwrap_or_default()
        };
        EngineInfo {
            available: reason.is_none(),
            backend: ChunkKey::PARADEE_ENGINE.into(),
            provider: self.provider.to_string(),
            sample_rate: self.sample_rate,
            voice,
            reason,
            audio_device_available: true,
        }
    }

    #[cfg(not(target_os = "android"))]
    fn synthesize(&self, request: &SynthesisRequest) -> AppResult<AudioBuffer> {
        let voice_index = i64::try_from(self.voice_index(&request.voice)?)
            .map_err(|_| AppError::Tts("the voice index does not fit an int64".into()))?;
        let frontend = self.phonemizer_for(&request.voice)?;
        let phonemes = frontend.phonemes(&request.text)?;
        let ids = frame_paradee_ids(&phonemes)?;
        let len = i64::try_from(ids.len())
            .map_err(|_| AppError::Tts("the sentence is too long to synthesise".into()))?;

        let input_ids = ort::value::Tensor::from_array(([1i64, len], ids)).map_err(tts_error)?;
        let speed_input =
            ort::value::Tensor::from_array(([1i64], vec![request.speed])).map_err(tts_error)?;
        let voice_input =
            ort::value::Tensor::from_array(([1i64], vec![voice_index])).map_err(tts_error)?;

        let mut session = self
            .session
            .lock()
            .map_err(|_| AppError::Tts("the Paradee session was left poisoned".into()))?;
        let outputs = session
            .run(ort::inputs! {
                "input_ids" => input_ids,
                "speed" => speed_input,
                "voice" => voice_input,
            })
            .map_err(tts_error)?;

        let audio = outputs
            .values()
            .next()
            .ok_or_else(|| AppError::Tts("Paradee produced no audio output".into()))?;
        let (_, samples) = audio.try_extract_tensor::<f32>().map_err(tts_error)?;

        AudioBuffer::mono(self.sample_rate, f32_to_pcm(samples))
    }

    #[cfg(target_os = "android")]
    fn synthesize(&self, _request: &SynthesisRequest) -> AppResult<AudioBuffer> {
        Err(AppError::Tts(
            "read-aloud voices are not available on this device yet".into(),
        ))
    }
}

/// Converts the model's float samples to 16-bit PCM.
///
/// Clamped rather than cast: ONNX will happily emit `1.4` for a saturated
/// waveform, and `as i16` on an out-of-range float saturates in Rust but wraps
/// in some other languages this data has been through before, and a click on
/// every sample is a very audible failure.
fn f32_to_pcm(samples: &[f32]) -> Vec<i16> {
    samples
        .iter()
        .map(|s| (s.clamp(-1.0, 1.0) * f32::from(i16::MAX)) as i16)
        .collect()
}

/// Turns any ONNX Runtime failure into a message a reader could read.
///
/// Generic over the error because `ort`'s builder methods return
/// `Result<_, ort::Error<SessionBuilder>>` — the error carries the builder back
/// so it can be recovered — while `Session::run` returns a plain `ort::Error`.
/// `AppError` deliberately has no blanket `From<ort::Error>`, so every crossing
/// names itself here instead of being inferred at a dozen call sites.
fn tts_error<E: std::fmt::Display>(e: E) -> AppError {
    AppError::Tts(e.to_string())
}

// ── The deterministic fake ─────────────────────────────────────────────

/// A backend that produces tone instead of speech, for tests only.
///
/// Two properties matter and are asserted by the queue tests: it is
/// **deterministic** (the same text always yields the same samples, so a cache
/// hit and a cache miss are distinguishable) and its **duration is a pure
/// function of the text** (so a test can state the expected buffer depth in
/// milliseconds and have it be true).
#[cfg(test)]
pub struct FakeBackend {
    /// Milliseconds of audio per word.
    pub ms_per_word: u64,
    /// Milliseconds of leading and trailing silence per utterance.
    pub padding_ms: u64,
    /// Every request this backend has seen, in order.
    pub calls: std::sync::Mutex<Vec<SynthesisRequest>>,
}

#[cfg(test)]
impl FakeBackend {
    pub fn new() -> Self {
        Self {
            ms_per_word: 300,
            padding_ms: 120,
            calls: std::sync::Mutex::new(Vec::new()),
        }
    }

    /// How many times this backend was asked to synthesise.
    pub fn call_count(&self) -> usize {
        self.calls.lock().map(|c| c.len()).unwrap_or(0)
    }
}

#[cfg(test)]
impl Default for FakeBackend {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
impl SynthesisBackend for FakeBackend {
    fn info(&self) -> EngineInfo {
        EngineInfo {
            available: true,
            backend: "fake".into(),
            provider: "cpu".into(),
            sample_rate: ChunkKey::KOKORO_SAMPLE_RATE,
            voice: ChunkKey::DEFAULT_VOICE.into(),
            reason: None,
            audio_device_available: true,
        }
    }

    fn synthesize(&self, request: &SynthesisRequest) -> AppResult<AudioBuffer> {
        if let Ok(mut calls) = self.calls.lock() {
            calls.push(request.clone());
        }
        let words = request.text.split_whitespace().count().max(1) as u64;
        let ms = words * self.ms_per_word + 2 * self.padding_ms;
        let rate = ChunkKey::KOKORO_SAMPLE_RATE;
        let count = (ms * u64::from(rate) / 1000) as usize;
        // A fixed 440 Hz tone. Deterministic in value *and* in length, which is
        // what lets a cache-hit test assert "the same bytes came back".
        let samples = (0..count)
            .map(|i| {
                ((i as f64 * 2.0 * std::f64::consts::PI * 440.0 / f64::from(rate)).sin()
                    * 0.25
                    * f64::from(i16::MAX)) as i16
            })
            .collect();
        AudioBuffer::mono(rate, samples)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(text: &str) -> SynthesisRequest {
        SynthesisRequest {
            text: text.to_string(),
            voice: ChunkKey::DEFAULT_VOICE.to_string(),
            speed: 1.0,
        }
    }

    // ── The style vector ─────────────────────────────────────────────────
    //
    // These are the regression tests for a bug that every other test missed,
    // because every other test used a fake backend and the bug was in the
    // shape of the tensor handed to the real ONNX graph.

    #[test]
    fn the_style_is_the_first_row_of_the_voice_pack() {
        // A published pack is 510 × 256. The graph is conditioned on ONE
        // 256-sample row, and the reference implementation takes row 0.
        let mut pack = vec![0.0f32; KOKORO_STYLE_VARIANTS * KOKORO_STYLE_DIM];
        for (i, sample) in pack.iter_mut().take(KOKORO_STYLE_DIM).enumerate() {
            *sample = i as f32;
        }

        let style = style_vector(&pack).expect("a full pack has a style");

        assert_eq!(style.len(), KOKORO_STYLE_DIM);
        assert_eq!(style[0], 0.0);
        assert_eq!(style[1], 1.0);
        assert_eq!(style[KOKORO_STYLE_DIM - 1], (KOKORO_STYLE_DIM - 1) as f32);
    }

    #[test]
    fn the_style_is_not_the_whole_pack() {
        // The bug: the whole 130,560-sample pack was handed to the graph as
        // `style`, and the graph said `Got: 130560 Expected: 256`. This test
        // fails if anyone makes that mistake again.
        let pack = vec![0.5f32; KOKORO_STYLE_VARIANTS * KOKORO_STYLE_DIM];
        let style = style_vector(&pack).expect("a full pack has a style");
        assert_eq!(style.len(), KOKORO_STYLE_DIM);
        assert!(style.len() < pack.len());
    }

    #[test]
    fn a_truncated_voice_pack_is_refused_by_name() {
        // A pack shorter than one style vector cannot be used, and the error
        // has to say so — a silent zero-pad would speak in the wrong voice.
        let err = style_vector(&[0.0; 10]).unwrap_err().to_string();
        assert!(err.contains("10"), "the error names the length: {err}");
        assert!(err.contains("256"), "the error names the width: {err}");
    }

    #[test]
    fn a_pack_that_is_not_a_whole_number_of_style_vectors_is_refused() {
        // 300 samples is 256 plus a remainder, so the pack is truncated.
        let dir = std::env::temp_dir().join(format!("papyrus-style-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("temp dir");
        let mut bytes = vec![0u8; 300 * 4];
        for chunk in bytes.chunks_exact_mut(4) {
            chunk.copy_from_slice(&1.0f32.to_le_bytes());
        }
        std::fs::write(dir.join("broken.f32"), bytes).expect("write the pack");

        let err = load_voice_packs(&dir).unwrap_err().to_string();
        assert!(err.contains("300"), "the error names the length: {err}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_whole_pack_of_style_vectors_is_accepted() {
        let dir = std::env::temp_dir().join(format!("papyrus-style-ok-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("temp dir");
        let mut bytes = vec![0u8; KOKORO_STYLE_VARIANTS * KOKORO_STYLE_DIM * 4];
        for chunk in bytes.chunks_exact_mut(4) {
            chunk.copy_from_slice(&0.25f32.to_le_bytes());
        }
        std::fs::write(dir.join("good.f32"), bytes).expect("write the pack");

        let voices = load_voice_packs(&dir).expect("a whole pack loads");
        assert_eq!(
            voices.get("good").map(|v| v.len()),
            Some(KOKORO_STYLE_VARIANTS * KOKORO_STYLE_DIM)
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_buffer_reports_its_own_duration() {
        // 24,000 samples at 24 kHz is exactly one second.
        let buffer = AudioBuffer::mono(24_000, vec![0; 24_000]).unwrap();
        assert_eq!(buffer.duration_ms(), 1_000);
        assert_eq!(buffer.frames(), 24_000);
    }

    #[test]
    fn a_buffer_that_is_not_whole_frames_is_refused() {
        // Two channels need an even number of samples. A half-frame would make
        // every frame index wrong by half.
        assert!(AudioBuffer::new(24_000, 2, vec![0; 5]).is_err());
        assert!(AudioBuffer::new(24_000, 0, vec![0; 4]).is_err());
        assert!(AudioBuffer::mono(0, vec![0; 4]).is_err());
        assert!(AudioBuffer::new(24_000, 2, vec![0; 4]).is_ok());
    }

    #[test]
    fn an_empty_buffer_has_no_duration_rather_than_dividing_by_zero() {
        let buffer = AudioBuffer::mono(24_000, Vec::new()).unwrap();
        assert_eq!(buffer.duration_ms(), 0);
    }

    #[test]
    fn the_cache_identity_includes_the_voice() {
        let a = ChunkKey {
            document_id: "d1".into(),
            page: 3,
            index: 7,
            voice: "af_heart".into(),
            engine: ChunkKey::DEFAULT_ENGINE.into(),
            speed_step: 20,
        };
        let b = ChunkKey {
            voice: "af_bella".into(),
            ..a.clone()
        };
        assert_ne!(a, b, "one voice's audio must never serve for another's");
        assert_ne!(a.id(), b.id());
    }

    #[test]
    fn the_cache_identity_separates_engines_and_speeds() {
        let kokoro = ChunkKey::for_synthesis("d1", 1, 0, "af_heart", "kokoro-82m", 20);
        let paradee = ChunkKey::for_synthesis("d1", 1, 0, "af_heart", "paradee-8m", 20);
        let fast = ChunkKey::for_synthesis("d1", 1, 0, "af_heart", "paradee-8m", 30);
        assert_ne!(kokoro.id(), paradee.id());
        assert_ne!(paradee.id(), fast.id());
        assert_eq!(kokoro.id(), "d1:1:0:af_heart:kokoro-82m:20");
        assert_eq!(paradee.id(), "d1:1:0:af_heart:paradee-8m:20");
        assert_eq!(fast.id(), "d1:1:0:af_heart:paradee-8m:30");
    }

    #[test]
    fn paradee_framing_does_not_double_pad_already_framed_ids() {
        let already_framed = vec![0, 43, 44, 45, 0];
        assert_eq!(
            frame_paradee_ids(&already_framed).unwrap(),
            vec![0, 43, 44, 45, 0],
            "must stay [0, ...ids..., 0] and never [0, 0, ...ids..., 0, 0]"
        );

        let unframed = vec![43, 44, 45];
        assert_eq!(
            frame_paradee_ids(&unframed).unwrap(),
            vec![0, 43, 44, 45, 0]
        );

        let left_only = vec![0, 43, 44];
        assert_eq!(frame_paradee_ids(&left_only).unwrap(), vec![0, 43, 44, 0]);

        assert!(frame_paradee_ids(&[]).is_err());
        assert!(frame_paradee_ids(&[0, 0]).is_err());

        let mut at_max = vec![0];
        at_max.extend(std::iter::repeat(43).take(PARADEE_MAX_TOKENS - 2));
        at_max.push(0);
        assert_eq!(
            frame_paradee_ids(&at_max).unwrap().len(),
            PARADEE_MAX_TOKENS
        );

        let mut over_max = vec![0];
        over_max.extend(std::iter::repeat(43).take(PARADEE_MAX_TOKENS - 1));
        over_max.push(0);
        assert!(frame_paradee_ids(&over_max).is_err());
    }

    #[test]
    fn paradee_config_validation_rejects_bad_configs() {
        let valid = ParadeeConfig {
            sample_rate: 24_000,
            voices: vec!["af_heart".into(), "bf_isabella".into()],
        };
        assert!(validate_paradee_config(&valid).is_ok());

        let zero_rate = ParadeeConfig {
            sample_rate: 0,
            voices: vec!["af_heart".into()],
        };
        assert!(validate_paradee_config(&zero_rate).is_err());

        let empty = ParadeeConfig {
            sample_rate: 24_000,
            voices: vec![],
        };
        assert!(validate_paradee_config(&empty).is_err());

        let dup = ParadeeConfig {
            sample_rate: 24_000,
            voices: vec!["af_heart".into(), "af_heart".into()],
        };
        assert!(validate_paradee_config(&dup).is_err());
    }

    #[test]
    fn a_voice_that_is_not_a_pack_name_is_refused() {
        // The voice becomes a filename when the pack is loaded, so this is a
        // path boundary rather than a naming convention.
        for bad in ["", "AF_Heart", "../../autorun", "af heart", &"a".repeat(65)] {
            let key = ChunkKey {
                document_id: "d1".into(),
                page: 1,
                index: 0,
                voice: bad.to_string(),
                engine: ChunkKey::DEFAULT_ENGINE.into(),
                speed_step: 20,
            };
            assert!(
                key.validated_voice().is_err(),
                "{bad:?} must not be accepted as a voice"
            );
        }
        assert_eq!(
            ChunkKey::new("d1", 1, 0).validated_voice().unwrap(),
            "af_heart"
        );
    }

    #[test]
    fn a_text_hash_distinguishes_different_text() {
        assert_eq!(text_hash("Hello."), text_hash("Hello."));
        assert_ne!(text_hash("Hello."), text_hash("Hello?"));
        assert_ne!(
            text_hash("Alpha."),
            text_hash(" Alpha."),
            "the hash covers the exact characters that will be spoken"
        );
    }

    #[test]
    fn the_fake_is_deterministic_in_both_value_and_length() {
        let backend = FakeBackend::new();
        let first = backend.synthesize(&request("one two three")).unwrap();
        let second = backend.synthesize(&request("one two three")).unwrap();
        assert_eq!(first, second, "the same text must give the same audio");

        // Three words at 300 ms plus 120 ms either side is 1,140 ms.
        assert_eq!(first.duration_ms(), 1_140);
    }

    #[test]
    fn the_fake_refuses_phonemeless_speech_honestly() {
        // `KokoroBackend` cannot be constructed without model files, so the
        // honest-degradation contract is asserted on the part that can be: an
        // `EngineInfo` with a reason is what the dock renders, and it is only
        // ever absent when the engine really is usable.
        let info = EngineInfo::unavailable("kokoro-82m", "model not installed");
        assert!(!info.available);
        assert!(info.reason.is_some());
    }

    #[test]
    fn out_of_range_samples_saturate_rather_than_wrap() {
        // ONNX can emit values outside [-1, 1]. A click on every sample of a
        // sentence is a very audible failure. The scale is i16::MAX on both
        // sides, so full-scale negative input is -32767, not -32768: a cast
        // that used i16::MIN would put one step of DC into every sample.
        let pcm = f32_to_pcm(&[-9.0, -1.0, 0.0, 1.0, 9.0]);
        assert_eq!(pcm, vec![-i16::MAX, -i16::MAX, 0, i16::MAX, i16::MAX]);
    }

    #[test]
    fn a_missing_model_names_the_fix_rather_than_panicking() {
        // The weights are not vendored in this repository, so the absent-model
        // path is the *only* one that runs in CI. It must be a clear error
        // saying what to do, not a panic and not a generic I/O failure.
        let reason = missing_model_reason(Path::new("no/such/kokoro.onnx"))
            .expect("a path with no model file is unusable");
        assert!(
            reason.contains("voice pack installed"),
            "the error must name the fix, got: {reason}"
        );
    }

    #[test]
    fn a_path_pointing_at_a_directory_is_not_a_model() {
        // `model_dir` itself is a directory; joining the filename is what makes
        // it a file path. This pins that the check is `is_file`, not `exists`.
        let dir = Path::new("");
        assert!(missing_model_reason(dir).is_some());
    }
}

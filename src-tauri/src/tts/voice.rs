//! Voices: who is speaking, and how (features 263, 264, 265, 267, 268, 269,
//! 270, 351, 352).
//!
//! # The roster is the installed packs and nothing else
//!
//! [`roster`] takes the manifest and the list of packs that are on disk, and
//! returns only the intersection. A voice the reader has not installed is not
//! offered, is not previewable, and is refused **by name** when it is asked
//! for — because a picker that lists a voice which then fails at synthesis is
//! worse than a picker that never showed it.
//!
//! # Pitch and volume are properties of the request
//!
//! The synthesis seam ([`crate::tts::engine::SynthesisBackend`]) takes a text, a
//! voice and a speed. Everything else the reader chooses is applied here, to
//! the audio the backend produced, and it is applied **after** the cache:
//!
//! - a *gain* multiplies the samples and changes nothing else, so it cannot
//!   put the highlight out of step with the voice;
//! - a *pitch* is a resampling — the same words played at a different rate —
//!   which makes the audio longer or shorter, and the caller has to know that.
//!   [`Pitch::multiplier`] is the factor, and
//!   [`crate::services::tts`] divides the playhead's rate by it so the
//!   sentence being spoken and the sentence being lit stay the same sentence.
//!
//! # A quotation is detected by its quotes, and says so
//!
//! [`mix_quoted_voice`] splits a passage into runs and gives each run the
//! voice that should read it. The split is by quotation marks — `"…"`,
//! `“…”`, `«…»` — and nothing else. It is a *heuristic*, and the panel says
//! so rather than claiming the quotation was understood.
//!
//! # Loudness is measured, and the gain follows from it
//!
//! [`Normalisation`] is a union: a measurement with the gain derived from it,
//! or an honest "this document has not been measured". A document that was
//! never narrated has no loudness, and a gain of zero would be a claim that it
//! was measured and needed nothing.

use std::collections::HashMap;

use base64::Engine;
use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::settings;
use crate::tts::engine::{AudioBuffer, SynthesisBackend, SynthesisRequest};
use crate::tts::model_store::KokoroManifest;

// ── The roster ──────────────────────────────────────────────────────────

/// One installed voice.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceInfo {
    /// The pack name — the id the engine and the cache use.
    pub voice_id: String,
    /// The name a reader sees.
    pub name: String,
    /// The language it speaks, in words.
    pub language: String,
    /// Where it comes from.
    pub region: String,
    /// Upstream's own description.
    pub gender: String,
    /// How much disk the pack takes.
    pub size_bytes: u64,
}

/// The voices that are installed.
///
/// The manifest says what exists; the disk says what is here. Only the
/// intersection is a voice the reader can choose.
pub fn roster(manifest: &KokoroManifest, installed: &[String]) -> Vec<VoiceInfo> {
    manifest
        .voices
        .iter()
        .filter(|entry| installed.iter().any(|id| id == &entry.id))
        .map(|entry| VoiceInfo {
            voice_id: entry.id.clone(),
            name: entry.name.clone(),
            language: entry.language.clone(),
            region: entry.region.clone(),
            gender: entry.gender.clone(),
            size_bytes: entry.size,
        })
        .collect()
}

/// Every voice that is installed, in the manifest's own order.
pub fn voices() -> AppResult<Vec<VoiceInfo>> {
    let manifest = KokoroManifest::embedded();
    let store = crate::services::model_store::FsStore::new();
    let installed = crate::tts::model_store::installed_voices(manifest, &store)?;
    Ok(roster(manifest, &installed))
}

/// A voice the reader chose.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceChoice {
    /// The pack name.
    pub voice_id: String,
    /// The language it speaks.
    pub language: String,
}

impl VoiceChoice {
    /// A choice of voice.
    pub fn new(voice_id: impl Into<String>, language: impl Into<String>) -> Self {
        Self {
            voice_id: voice_id.into(),
            language: language.into(),
        }
    }
}

/// The voice the reader has chosen, if it is installed.
///
/// Refused **by name** when it is not: the reader asked for `af_bella` and
/// the answer names `af_bella`, so they know which one to install.
pub fn require_installed_voice(voice_id: &str) -> AppResult<VoiceChoice> {
    // The id becomes a file name, so the engine's own rule applies before
    // anything else looks at it.
    crate::tts::model_store::voice_pack_name(voice_id)?;

    let manifest = KokoroManifest::embedded();
    let Some(entry) = manifest.voices.iter().find(|v| v.id == voice_id) else {
        return Err(AppError::NotFound(format!("voice {voice_id}")));
    };

    let store = crate::services::model_store::FsStore::new();
    let installed = crate::tts::model_store::installed_voices(manifest, &store)?;
    if !installed.iter().any(|id| id == voice_id) {
        return Err(AppError::NotFound(format!(
            "voice {voice_id} is not installed"
        )));
    }

    Ok(VoiceChoice {
        voice_id: entry.id.clone(),
        language: entry.language.clone(),
    })
}

// ── Pitch ───────────────────────────────────────────────────────────────

/// The lowest pitch a reader may choose, in percent of the voice's own.
pub const PITCH_MIN_PERCENT: i64 = 50;

/// The highest pitch a reader may choose, in percent of the voice's own.
pub const PITCH_MAX_PERCENT: i64 = 200;

/// How high or low the voice is.
///
/// A percentage of the voice's own pitch: 100 % is the voice as it was
/// trained, 200 % is an octave above it and 50 % an octave below.
///
/// **Zero is not a pitch.** Zero percent would be silence, and silence is not
/// something a pitch control can ask for — the range says so, and the
/// constructor refuses it rather than accepting a value that would mute the
/// book.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pitch {
    pub percent: i64,
}

impl Pitch {
    /// A pitch, refused when it is outside the range.
    pub fn new(percent: i64) -> AppResult<Self> {
        if !(PITCH_MIN_PERCENT..=PITCH_MAX_PERCENT).contains(&percent) {
            return Err(AppError::InvalidArgument(format!(
                "a pitch of {percent}% is outside {PITCH_MIN_PERCENT}%–{PITCH_MAX_PERCENT}%. \
                 Zero is silence rather than a pitch."
            )));
        }
        Ok(Self { percent })
    }

    /// The pitch the reader chose, unchanged.
    pub fn neutral() -> Self {
        Self { percent: 100 }
    }

    /// The frequency multiplier this pitch means.
    ///
    /// One hundred percent is the voice's own pitch, and the scale is
    /// musical: doubling the percent doubles the frequency, so 200 % is an
    /// octave up and 50 % an octave down.
    pub fn multiplier(&self) -> f64 {
        self.percent as f64 / 100.0
    }
}

// ── Volume ──────────────────────────────────────────────────────────────

/// The quietest volume a reader may choose, in percent.
///
/// One percent rather than zero: zero is silence, and a volume control that
/// can silence the narration is a mute switch wearing the wrong name. The
/// mute the app does have is the transport's own stop.
pub const VOLUME_MIN_PERCENT: i64 = 1;

/// The loudest volume a reader may choose, in percent.
pub const VOLUME_MAX_PERCENT: i64 = 200;

/// How loud the narration is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Volume {
    pub percent: i64,
}

impl Volume {
    /// A volume, refused when it is outside the range.
    pub fn new(percent: i64) -> AppResult<Self> {
        if !(VOLUME_MIN_PERCENT..=VOLUME_MAX_PERCENT).contains(&percent) {
            return Err(AppError::InvalidArgument(format!(
                "a volume of {percent}% is outside {VOLUME_MIN_PERCENT}%–{VOLUME_MAX_PERCENT}%. \
                 Zero is silence rather than a volume."
            )));
        }
        Ok(Self { percent })
    }

    /// The volume the reader chose, unchanged.
    pub fn neutral() -> Self {
        Self { percent: 100 }
    }

    /// The linear gain this volume means.
    pub fn gain(&self) -> f64 {
        self.percent as f64 / 100.0
    }
}

// ── The request ─────────────────────────────────────────────────────────

/// One speakable request, with everything the reader chose.
///
/// The backend's own request carries a text, a voice and a speed. This one
/// carries those **and** the pitch and the volume, because those are the
/// reader's choices too and the backend is the wrong place to know about
/// them.
#[derive(Debug, Clone, PartialEq)]
pub struct VoiceRequest {
    /// The text to speak.
    pub text: String,
    /// The voice pack to speak it with.
    pub voice: String,
    /// The speaking rate.
    pub speed: f32,
    /// How high or low.
    pub pitch: Pitch,
    /// How loud.
    pub volume: Volume,
}

impl VoiceRequest {
    /// A request at the voice's own pitch and volume.
    pub fn new(text: impl Into<String>, voice: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            voice: voice.into(),
            speed: 1.0,
            pitch: Pitch::neutral(),
            volume: Volume::neutral(),
        }
    }
}

/// Speaks a request, applying the pitch and the volume to the audio.
pub fn speak(backend: &dyn SynthesisBackend, request: &VoiceRequest) -> AppResult<AudioBuffer> {
    let raw = backend.synthesize(&SynthesisRequest {
        text: request.text.clone(),
        voice: request.voice.clone(),
        speed: request.speed,
    })?;
    Ok(shape(&raw, request.pitch, request.volume))
}

/// Applies a pitch and a volume to synthesised audio.
///
/// The pitch is a resampling: the samples are interpolated onto a new grid, so
/// the same words come out shorter and lower or longer and higher. The volume
/// is a gain on top, applied last so it cannot change the timing.
pub fn shape(audio: &AudioBuffer, pitch: Pitch, volume: Volume) -> AudioBuffer {
    let pitched = resample(audio, pitch.multiplier());
    apply_gain(&pitched, volume.gain())
}

/// Scales every sample by `gain`, clipping rather than wrapping.
fn apply_gain(audio: &AudioBuffer, gain: f64) -> AudioBuffer {
    if (gain - 1.0).abs() < f64::EPSILON {
        return audio.clone();
    }
    let samples = audio
        .samples
        .iter()
        .map(|sample| {
            let scaled = f64::from(*sample) * gain;
            scaled.clamp(f64::from(i16::MIN), f64::from(i16::MAX)) as i16
        })
        .collect();
    AudioBuffer::new(audio.sample_rate, audio.channels, samples).unwrap_or_else(|_| audio.clone())
}

/// Resamples mono audio by `factor`, linearly interpolating between samples.
///
/// A factor above one makes the audio longer and higher; below one, shorter
/// and lower. Multichannel audio is left alone: the engine is mono, and a
/// half-correct stereo resample would be worse than none.
fn resample(audio: &AudioBuffer, factor: f64) -> AudioBuffer {
    if (factor - 1.0).abs() < f64::EPSILON || audio.channels != 1 {
        return audio.clone();
    }
    let frames = audio.frames();
    if frames == 0 {
        return audio.clone();
    }
    let out_frames = ((frames as f64) * factor).round().max(1.0) as usize;
    let mut samples = Vec::with_capacity(out_frames);
    for index in 0..out_frames {
        let source = index as f64 / factor;
        let low = source.floor().max(0.0) as usize;
        let high = (low + 1).min(frames - 1);
        let mix = source - low as f64;
        let a = f64::from(audio.samples.get(low).copied().unwrap_or(0));
        let b = f64::from(audio.samples.get(high).copied().unwrap_or(0));
        let value = a + (b - a) * mix;
        samples.push(
            value
                .round()
                .clamp(f64::from(i16::MIN), f64::from(i16::MAX)) as i16,
        );
    }
    AudioBuffer::new(audio.sample_rate, 1, samples).unwrap_or_else(|_| audio.clone())
}

// ── The language of a document ──────────────────────────────────────────

/// How a language was worked out.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LanguageMethod {
    /// The script the text is written in.
    Script,
    /// The function words the text uses.
    StopWords,
}

/// A language, and how it was decided.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LanguageGuess {
    /// The language tag, such as `fr`.
    pub language: String,
    /// Which method decided it.
    pub method: LanguageMethod,
    /// How sure the guess is, from 0 to 1.
    pub confidence: f64,
}

/// The function words each language leans on.
///
/// Deliberately short. A long list of rare words would make the detection
/// confident about *topics* rather than about *languages*, and a document
/// about law would then read as French because it said "arrêté" twice.
const STOP_WORDS: &[(&str, &[&str])] = &[
    (
        "en",
        &[
            "the", "and", "of", "to", "in", "is", "that", "it", "was", "for", "with", "as", "on",
            "at", "by", "from", "this", "are", "were", "has", "have",
        ],
    ),
    (
        "fr",
        &[
            "le", "la", "les", "des", "et", "est", "une", "que", "dans", "pour", "qui", "sur",
            "pas", "plus", "avec", "nous", "vous", "cette", "sont", "être",
        ],
    ),
    (
        "de",
        &[
            "der", "die", "das", "und", "ist", "nicht", "ein", "eine", "zu", "mit", "von", "sich",
            "auf", "dem", "den", "auch", "werden", "wird", "diese", "oder",
        ],
    ),
    (
        "es",
        &[
            "el", "la", "los", "las", "y", "es", "una", "que", "en", "por", "con", "para", "no",
            "se", "del", "como", "más", "pero", "sus", "este",
        ],
    ),
    (
        "it",
        &[
            "il", "lo", "la", "che", "di", "un", "una", "per", "non", "sono", "con", "del", "gli",
            "nel", "si", "come", "anche", "più", "questo", "della",
        ],
    ),
    (
        "pt",
        &[
            "os", "as", "que", "de", "uma", "para", "com", "não", "por", "dos", "das", "como",
            "mais", "ele", "ela", "seu", "sua", "isso", "entre", "quando",
        ],
    ),
    (
        "nl",
        &[
            "het", "een", "en", "van", "is", "dat", "niet", "op", "te", "met", "voor", "zijn",
            "aan", "ook", "maar", "worden", "deze", "door", "naar", "over",
        ],
    ),
];

/// The language of a passage, and how it was decided.
///
/// The script decides first — a page of kana is Japanese whatever its
/// function words happen to be. When the script is the Latin one, the words
/// decide, and a passage with no recognisable function words is **not**
/// guessed at: the answer is `None`, because a wrong voice is worse than no
/// answer.
pub fn detect_language(text: &str) -> Option<LanguageGuess> {
    if let Some((language, confidence)) = script_language(text) {
        return Some(LanguageGuess {
            language: language.to_string(),
            method: LanguageMethod::Script,
            confidence,
        });
    }
    stop_word_language(text)
}

/// The language of a passage by its script.
fn script_language(text: &str) -> Option<(&'static str, f64)> {
    let mut counts: HashMap<&'static str, usize> = HashMap::new();
    let mut letters = 0usize;
    for ch in text.chars() {
        if !ch.is_alphabetic() {
            continue;
        }
        letters += 1;
        let language = if ('\u{3040}'..='\u{30FF}').contains(&ch) {
            "ja"
        } else if ('\u{3400}'..='\u{4DBF}').contains(&ch)
            || ('\u{4E00}'..='\u{9FFF}').contains(&ch)
            || ('\u{F900}'..='\u{FAFF}').contains(&ch)
        {
            "zh"
        } else if ('\u{AC00}'..='\u{D7AF}').contains(&ch) {
            "ko"
        } else if ('\u{0600}'..='\u{06FF}').contains(&ch) {
            "ar"
        } else if ('\u{0590}'..='\u{05FF}').contains(&ch) {
            "he"
        } else if ('\u{0900}'..='\u{097F}').contains(&ch) {
            "hi"
        } else if ('\u{0400}'..='\u{04FF}').contains(&ch) {
            "ru"
        } else if ('\u{0370}'..='\u{03FF}').contains(&ch) {
            "el"
        } else {
            continue;
        };
        *counts.entry(language).or_insert(0) += 1;
    }
    if letters == 0 {
        return None;
    }
    let (language, count) = counts
        .into_iter()
        .max_by_key(|(language, count)| (*count, std::cmp::Reverse(*language)))?;
    Some((language, count as f64 / letters as f64))
}

/// The language of a passage by its function words.
fn stop_word_language(text: &str) -> Option<LanguageGuess> {
    let mut total = 0usize;
    let mut counts: HashMap<&'static str, usize> = HashMap::new();
    for word in text.split(|c: char| !c.is_alphabetic()) {
        if word.is_empty() {
            continue;
        }
        total += 1;
        let lowered = word.to_lowercase();
        for (language, words) in STOP_WORDS {
            if words.contains(&lowered.as_str()) {
                *counts.entry(language).or_insert(0) += 1;
                break;
            }
        }
    }
    if total == 0 {
        return None;
    }
    let (language, hits) = counts
        .into_iter()
        .max_by_key(|(language, hits)| (*hits, std::cmp::Reverse(*language)))?;
    Some(LanguageGuess {
        language: language.to_string(),
        method: LanguageMethod::StopWords,
        confidence: hits as f64 / total as f64,
    })
}

// ── Mixing a quotation into a different voice ───────────────────────────

/// One run of text, and the voice that reads it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceRun {
    /// The text of the run.
    pub text: String,
    /// The voice that reads it.
    pub voice_id: String,
}

/// The quotation marks the mixer recognises, as opening and closing pairs.
const QUOTE_PAIRS: [(char, char); 4] = [
    ('"', '"'),
    ('\u{201C}', '\u{201D}'),
    ('\u{00AB}', '\u{00BB}'),
    ('\u{201E}', '\u{201C}'),
];

/// Splits a passage into runs, and gives each run the voice that reads it.
///
/// A quotation is detected by its **quotes** and by nothing else: the text
/// between a pair of quotation marks is read by the quotation voice, and
/// everything else by the narrator. The quotation marks themselves are not
/// read aloud — a voice that says "quote" before every quoted line is
/// unbearable.
///
/// This is a heuristic and the panel says so. A passage that quotes a passage
/// is quoted twice over, and there is no way to tell that from the marks
/// alone.
pub fn mix_quoted_voice(text: &str, narrator: &str, quotation: &str) -> Vec<VoiceRun> {
    let mut runs: Vec<VoiceRun> = Vec::new();
    let mut rest = text;

    loop {
        let Some((at, open, close)) = earliest_quote(rest) else {
            push_run(&mut runs, rest, narrator);
            break;
        };

        push_run(&mut runs, &rest[..at], narrator);

        let after_open = &rest[at + open.len_utf8()..];
        let Some(close_at) = after_open.find(close) else {
            // An unclosed quotation mark is not a quotation. The rest of the
            // passage belongs to the narrator.
            push_run(&mut runs, &rest[at..], narrator);
            break;
        };

        let quoted = after_open[..close_at].trim();
        if !quoted.is_empty() {
            runs.push(VoiceRun {
                text: quoted.to_string(),
                voice_id: quotation.to_string(),
            });
        }
        rest = &after_open[close_at + close.len_utf8()..];
    }

    runs
}

/// Adds a run, unless it holds nothing.
fn push_run(runs: &mut Vec<VoiceRun>, text: &str, voice_id: &str) {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return;
    }
    runs.push(VoiceRun {
        text: trimmed.to_string(),
        voice_id: voice_id.to_string(),
    });
}

/// The earliest quotation mark in `text`, and the pair it opens.
fn earliest_quote(text: &str) -> Option<(usize, char, char)> {
    let mut best: Option<(usize, char, char)> = None;
    for (open, close) in QUOTE_PAIRS {
        if let Some(at) = text.find(open) {
            if best.map(|(best_at, _, _)| at < best_at).unwrap_or(true) {
                best = Some((at, open, close));
            }
        }
    }
    best
}

// ── Loudness ────────────────────────────────────────────────────────────

/// The loudness the app aims for, in LUFS.
///
/// Sixteen LUFS is where a spoken-word track is normally mastered, and it is
/// close enough to where a synthesised voice sits that the correction a
/// reader hears is a correction, not a lurch.
pub const TARGET_LUFS: f64 = -16.0;

/// The most a normalisation gain may correct, in either direction.
pub const MAX_GAIN_DB: f64 = 12.0;

/// What a loudness measurement produced.
///
/// A union rather than a pair of optional numbers: "measured at -18 LUFS and
/// needs 2 dB" and "never measured" are different facts, and an optional
/// field bag would let the second be spelled as the first with a zero in it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Normalisation {
    /// The document was measured.
    Measured {
        /// What it measured, in LUFS.
        measured_lufs: f64,
        /// The gain that brings it to the target, in decibels.
        gain_db: f64,
    },
    /// The document was not measured, and here is why.
    NotMeasured {
        /// The reason, in words the reader can act on.
        reason: String,
    },
}

impl Normalisation {
    /// The measurement, when there is one.
    pub fn measured_lufs(&self) -> Option<f64> {
        match self {
            Normalisation::Measured { measured_lufs, .. } => Some(*measured_lufs),
            Normalisation::NotMeasured { .. } => None,
        }
    }

    /// The gain, when there is one.
    pub fn gain_db(&self) -> Option<f64> {
        match self {
            Normalisation::Measured { gain_db, .. } => Some(*gain_db),
            Normalisation::NotMeasured { .. } => None,
        }
    }

    /// Whether the document was measured at all.
    pub fn is_measured(&self) -> bool {
        matches!(self, Normalisation::Measured { .. })
    }
}

/// The gain that brings `measured_lufs` to `target`, in decibels.
///
/// Bounded, because a gain of thirty decibels is not a correction — it is a
/// different recording, and the reader asked for the same voice to be louder.
pub fn gain_db_for(measured_lufs: f64, target: f64) -> f64 {
    (target - measured_lufs).clamp(-MAX_GAIN_DB, MAX_GAIN_DB)
}

/// The loudness of a block of samples, in LUFS.
///
/// The ITU-R BS.1770 gate without the K-weighting filter: 400 ms blocks at
/// 75 % overlap, an absolute gate at -70 LUFS, and a relative gate ten units
/// below the gated mean. Dropping the weighting shifts the answer by a decibel
/// or two depending on the programme, which is smaller than the difference
/// between two mastering targets — and the alternative is a filter this crate
/// would have to get exactly right, which is a place to be quietly wrong.
pub fn measure_lufs(samples: &[i16], sample_rate: u32) -> Option<f64> {
    if samples.is_empty() || sample_rate == 0 {
        return None;
    }

    let block = (sample_rate as usize * 400) / 1000;
    let step = (sample_rate as usize * 100) / 1000;
    if block == 0 {
        return None;
    }

    let mut blocks: Vec<f64> = Vec::new();
    let mut start = 0usize;
    while start + block <= samples.len() {
        blocks.push(mean_square(&samples[start..start + block]));
        start += step;
    }
    if blocks.is_empty() {
        // Shorter than one block: measure what there is rather than nothing.
        blocks.push(mean_square(samples));
    }

    let gated: Vec<f64> = blocks
        .iter()
        .copied()
        .filter(|value| *value > 0.0 && loudness_of(*value) > -70.0)
        .collect();
    if gated.is_empty() {
        return None;
    }

    let mean_loudness =
        gated.iter().map(|value| loudness_of(*value)).sum::<f64>() / gated.len() as f64;
    let threshold = mean_loudness - 10.0;
    let relative: Vec<f64> = gated
        .iter()
        .copied()
        .filter(|value| loudness_of(*value) > threshold)
        .collect();
    if relative.is_empty() {
        return None;
    }

    let mean = relative.iter().sum::<f64>() / relative.len() as f64;
    if mean <= 0.0 {
        return None;
    }
    Some(-0.691 + 10.0 * mean.log10())
}

/// The mean square of a block of samples, normalised to full scale.
fn mean_square(samples: &[i16]) -> f64 {
    if samples.is_empty() {
        return 0.0;
    }
    let full = f64::from(i16::MAX);
    samples
        .iter()
        .map(|sample| {
            let value = f64::from(*sample) / full;
            value * value
        })
        .sum::<f64>()
        / samples.len() as f64
}

/// The loudness a mean square corresponds to.
fn loudness_of(mean_square: f64) -> f64 {
    if mean_square <= 0.0 {
        return f64::NEG_INFINITY;
    }
    -0.691 + 10.0 * mean_square.log10()
}

/// The loudness of a document's cached audio, and the gain that follows.
///
/// A document that has never been narrated has no measurement, and says so.
pub fn normalise(db: &Database, document_id: &str) -> AppResult<Normalisation> {
    super::validate_document_id(document_id)?;

    let (rate, samples) = cached_audio(db, document_id)?;
    if samples.is_empty() {
        return Ok(Normalisation::NotMeasured {
            reason: "this document has not been narrated yet, so its loudness has not been \
                     measured"
                .into(),
        });
    }

    match measure_lufs(&samples, rate) {
        Some(measured_lufs) => Ok(Normalisation::Measured {
            measured_lufs,
            gain_db: gain_db_for(measured_lufs, TARGET_LUFS),
        }),
        None => Ok(Normalisation::NotMeasured {
            reason: "the cached audio for this document is silent, so there is no loudness to \
                     measure"
                .into(),
        }),
    }
}

/// The cached audio of a document, in order, with its sample rate.
fn cached_audio(db: &Database, document_id: &str) -> AppResult<(u32, Vec<i16>)> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    let rows: Vec<(i64, Vec<u8>)> = {
        let mut stmt = conn.prepare(
            "SELECT sample_rate, audio FROM audio_chunks WHERE document_id = ?1 \
             ORDER BY page_number, utterance_index",
        )?;
        let mapped = stmt.query_map(params![document_id], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, Vec<u8>>(1)?))
        })?;
        let mut collected = Vec::new();
        for row in mapped {
            collected.push(row?);
        }
        collected
    };
    drop(conn);

    let mut rate = 0u32;
    let mut samples: Vec<i16> = Vec::with_capacity(rows.len() * 512);
    for (row_rate, blob) in rows {
        if rate == 0 {
            rate = u32::try_from(row_rate.max(0)).unwrap_or(0);
        }
        for pair in blob.chunks_exact(2) {
            samples.push(i16::from_le_bytes([pair[0], pair[1]]));
        }
    }
    Ok((rate, samples))
}

// ── The per-document voice ──────────────────────────────────────────────

/// Where a document's own voice is written.
const DOCUMENT_VOICE_PREFIX: &str = "narration.voice.document.";

/// The settings key a document's voice lives under.
fn document_voice_key(document_id: &str) -> String {
    format!("{DOCUMENT_VOICE_PREFIX}{document_id}")
}

/// The voice a document is read in.
///
/// `None` when the reader has not chosen one for it, which is different from
/// "the default voice": the first means *not set*, and the second is a
/// choice.
pub fn document_voice(db: &Database, document_id: &str) -> AppResult<Option<String>> {
    super::validate_document_id(document_id)?;
    let stored = settings::get_or_default(db, &document_voice_key(document_id), "")?;
    Ok(if stored.is_empty() {
        None
    } else {
        Some(stored)
    })
}

/// The voice a document is read in, or the default.
pub fn document_voice_or_default(db: &Database, document_id: &str) -> AppResult<String> {
    Ok(document_voice(db, document_id)?
        .unwrap_or_else(|| crate::tts::engine::ChunkKey::DEFAULT_VOICE.to_string()))
}

/// Sets the voice a document is read in.
///
/// One document's voice is one key, so writing one document's voice cannot
/// disturb another's — the two settings have different keys and nothing here
/// writes more than one.
pub fn set_document_voice(db: &Database, document_id: &str, voice_id: &str) -> AppResult<()> {
    super::validate_document_id(document_id)?;
    let choice = require_installed_voice(voice_id)?;
    settings::set(db, &document_voice_key(document_id), &choice.voice_id)
}

// ── The preview and the comparison ──────────────────────────────────────

/// The sentence a preview speaks.
pub const PREVIEW_TEXT: &str = "The quick brown fox jumps over the lazy dog.";

/// A voice sample the reader can hear.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VoicePreview {
    /// The voice the sample is in.
    pub voice_id: String,
    /// Its name.
    pub name: String,
    /// Its language.
    pub language: String,
    /// The text that was spoken.
    pub text: String,
    /// How long the sample is, in milliseconds.
    pub duration_ms: u64,
    /// The sample, as a WAV file, base64-encoded.
    ///
    /// Base64 rather than a file path because a path would need the asset
    /// protocol switched on and scoped, and a preview is a small, deliberate
    /// thing the reader asked for once.
    pub wav_base64: String,
}

/// Speaks a short sample of a voice, so the reader can hear it.
pub fn preview_with(
    backend: &dyn SynthesisBackend,
    voice_id: &str,
    text: &str,
) -> AppResult<VoicePreview> {
    let manifest = KokoroManifest::embedded();
    let entry = manifest
        .voices
        .iter()
        .find(|voice| voice.id == voice_id)
        .ok_or_else(|| AppError::NotFound(format!("voice {voice_id}")))?;

    let audio = speak(
        backend,
        &VoiceRequest {
            text: text.to_string(),
            voice: voice_id.to_string(),
            speed: 1.0,
            pitch: Pitch::neutral(),
            volume: Volume::neutral(),
        },
    )?;

    Ok(VoicePreview {
        voice_id: entry.id.clone(),
        name: entry.name.clone(),
        language: entry.language.clone(),
        text: text.to_string(),
        duration_ms: audio.duration_ms(),
        wav_base64: base64::engine::general_purpose::STANDARD
            .encode(crate::tts::export::wav_bytes(&audio)),
    })
}

/// Two samples of the same text, side by side.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AbComparison {
    /// The text both samples speak.
    pub text: String,
    /// The first voice.
    pub voice_a: String,
    /// The second voice.
    pub voice_b: String,
    /// The first sample, as a WAV file, base64-encoded.
    pub sample_a_base64: String,
    /// The second sample, as a WAV file, base64-encoded.
    pub sample_b_base64: String,
    /// How long the first sample is, in milliseconds.
    pub duration_ms_a: u64,
    /// How long the second sample is, in milliseconds.
    pub duration_ms_b: u64,
}

/// Speaks the same text in two voices, so the reader can choose between them.
pub fn ab_compare_with(
    backend: &dyn SynthesisBackend,
    voice_a: &str,
    voice_b: &str,
    text: &str,
) -> AppResult<AbComparison> {
    for voice in [voice_a, voice_b] {
        crate::tts::model_store::voice_pack_name(voice)?;
    }

    let first = speak(backend, &VoiceRequest::new(text, voice_a))?;
    let second = speak(backend, &VoiceRequest::new(text, voice_b))?;

    Ok(AbComparison {
        text: text.to_string(),
        voice_a: voice_a.to_string(),
        voice_b: voice_b.to_string(),
        sample_a_base64: base64::engine::general_purpose::STANDARD
            .encode(crate::tts::export::wav_bytes(&first)),
        sample_b_base64: base64::engine::general_purpose::STANDARD
            .encode(crate::tts::export::wav_bytes(&second)),
        duration_ms_a: first.duration_ms(),
        duration_ms_b: second.duration_ms(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest_with(voices: &[(&str, &str)]) -> KokoroManifest {
        KokoroManifest {
            model: crate::tts::model_store::ModelCard {
                repo: "example/Kokoro".into(),
                revision: "main".into(),
                base: "https://example.invalid".into(),
                license: "Apache-2.0".into(),
                name: "Example Kokoro".into(),
                attribution: "someone/Example, Apache-2.0".into(),
            },
            support: vec![crate::tts::model_store::SupportFile {
                path: "config.json".into(),
                size: 4,
                sha256: "0".repeat(64),
            }],
            variants: vec![crate::tts::model_store::ModelVariant {
                id: "q8".into(),
                path: "onnx/model.onnx".into(),
                size: 4,
                sha256: "0".repeat(64),
                note: "the portable default".into(),
                recommended_for_cpu: true,
            }],
            voices: voices
                .iter()
                .enumerate()
                .map(
                    |(index, (id, language))| crate::tts::model_store::VoiceEntry {
                        id: (*id).into(),
                        name: (*id).into(),
                        region: "American".into(),
                        gender: "Female".into(),
                        lang_code: "a".into(),
                        path: format!("voices/{id}.bin"),
                        size: 1024,
                        sha256: "0".repeat(64),
                        language: (*language).into(),
                        traits: Vec::new(),
                        target_quality: None,
                        training_duration: None,
                        grade: None,
                        docs_sha_prefix: None,
                        attribution: None,
                        is_default: index == 0,
                    },
                )
                .collect(),
        }
    }

    // ── The roster ────────────────────────────────────────────────────────

    #[test]
    fn the_roster_lists_only_the_voices_that_are_installed() {
        let manifest = manifest_with(&[
            ("af_heart", "American English"),
            ("af_bella", "American English"),
        ]);
        let installed = vec!["af_bella".to_string()];

        let voices = roster(&manifest, &installed);

        assert_eq!(voices.len(), 1);
        assert_eq!(voices[0].voice_id, "af_bella");
        assert_eq!(voices[0].language, "American English");
        assert_eq!(voices[0].size_bytes, 1024, "and its size is reported");
    }

    #[test]
    fn a_voice_that_is_not_installed_is_not_offered() {
        let manifest = manifest_with(&[("af_heart", "American English")]);
        assert!(roster(&manifest, &[]).is_empty());
    }

    #[test]
    fn the_embedded_manifest_names_fifty_five_voices() {
        // The shipped manifest, not a fixture: the roster is only useful if it
        // is the manifest the engine will actually load.
        let manifest = KokoroManifest::embedded();
        assert_eq!(manifest.voices.len(), 55);
    }

    // ── Pitch and volume ─────────────────────────────────────────────────

    #[test]
    fn a_pitch_outside_the_range_is_refused_by_number() {
        let err = Pitch::new(49).unwrap_err().to_string();
        assert!(err.contains("49"), "the error names the value: {err}");
        assert!(err.contains("50"), "and the range: {err}");
        assert!(Pitch::new(50).is_ok());
        assert!(Pitch::new(200).is_ok());
        assert!(Pitch::new(201).is_err());
    }

    #[test]
    fn a_pitch_of_zero_is_silence_and_not_a_pitch() {
        // The range says so, and the constructor has to agree with it.
        let err = Pitch::new(0).unwrap_err().to_string();
        assert!(err.contains("silence"), "the error says why: {err}");
    }

    #[test]
    fn a_volume_of_zero_is_silence_and_not_a_volume() {
        let err = Volume::new(0).unwrap_err().to_string();
        assert!(err.contains("silence"), "the error says why: {err}");
        assert!(Volume::new(1).is_ok());
        assert!(Volume::new(200).is_ok());
        assert!(Volume::new(201).is_err());
        assert!(Volume::new(-1).is_err());
    }

    #[test]
    fn a_hundred_percent_pitch_and_volume_change_nothing() {
        assert!((Pitch::neutral().multiplier() - 1.0).abs() < 1e-12);
        assert!((Volume::neutral().gain() - 1.0).abs() < 1e-12);
    }

    #[test]
    fn a_higher_pitch_is_a_higher_frequency() {
        let twice = Pitch::new(200).unwrap().multiplier();
        let half = Pitch::new(50).unwrap().multiplier();
        assert!(
            (twice - 2.0).abs() < 1e-12,
            "200 % is an octave up: {twice}"
        );
        assert!((half - 0.5).abs() < 1e-12, "50 % is an octave down: {half}");
    }

    #[test]
    fn a_quieter_volume_scales_the_samples_down() {
        let audio = AudioBuffer::mono(24_000, vec![16_000; 480]).unwrap();
        let shaped = shape(&audio, Pitch::neutral(), Volume::new(50).unwrap());
        assert_eq!(shaped.samples[0], 8_000);
        assert_eq!(
            shaped.duration_ms(),
            audio.duration_ms(),
            "the timing does not move"
        );
    }

    #[test]
    fn a_higher_pitch_makes_the_audio_longer_and_keeps_the_words() {
        let audio = AudioBuffer::mono(24_000, vec![1_000; 24_000]).unwrap();
        let shaped = shape(&audio, Pitch::new(200).unwrap(), Volume::neutral());
        assert_eq!(shaped.duration_ms(), 2_000, "an octave up is twice as long");
        assert!(
            shaped.samples.iter().any(|s| *s > 0),
            "and it is not silence"
        );
    }

    // ── Language ──────────────────────────────────────────────────────────

    #[test]
    fn a_page_in_japanese_is_recognised_by_its_script() {
        let guess = detect_language("これは本です。読む。").expect("a script is a script");
        assert_eq!(guess.language, "ja");
        assert_eq!(guess.method, LanguageMethod::Script);
    }

    #[test]
    fn a_page_in_cyrillic_is_recognised_by_its_script() {
        let guess = detect_language("Это книга. Читать.").expect("a script is a script");
        assert_eq!(guess.language, "ru");
        assert_eq!(guess.method, LanguageMethod::Script);
    }

    #[test]
    fn a_french_page_is_recognised_by_its_words() {
        let guess = detect_language("Le livre est sur la table et les chats sont dans le jardin.")
            .expect("French has function words");
        assert_eq!(guess.language, "fr");
        assert_eq!(guess.method, LanguageMethod::StopWords);
    }

    #[test]
    fn a_page_with_no_function_words_is_not_guessed_at() {
        // A wrong voice is worse than no answer.
        assert!(detect_language("Xyzzy plugh frobnicate").is_none());
    }

    #[test]
    fn an_empty_page_has_no_language() {
        assert!(detect_language("").is_none());
        assert!(detect_language("12345 !!!").is_none());
    }

    // ── The quotation mixer ───────────────────────────────────────────────

    #[test]
    fn a_quotation_is_read_by_the_other_voice() {
        let runs = mix_quoted_voice("He said \"come in\" and waited.", "af_heart", "af_bella");

        assert_eq!(runs.len(), 3);
        assert_eq!(runs[0].voice_id, "af_heart");
        assert_eq!(runs[0].text, "He said");
        assert_eq!(runs[1].voice_id, "af_bella");
        assert_eq!(runs[1].text, "come in");
        assert_eq!(runs[2].voice_id, "af_heart");
        assert_eq!(runs[2].text, "and waited.");
    }

    #[test]
    fn the_quotation_marks_are_not_read_aloud() {
        let runs = mix_quoted_voice("\"Come in.\"", "af_heart", "af_bella");
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].text, "Come in.");
        assert!(!runs[0].text.contains('"'));
    }

    #[test]
    fn a_passage_with_no_quotation_is_all_one_voice() {
        let runs = mix_quoted_voice("Just narration.", "af_heart", "af_bella");
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].voice_id, "af_heart");
    }

    #[test]
    fn an_unclosed_quotation_is_not_a_quotation() {
        let runs = mix_quoted_voice("He said \"come in and waited.", "af_heart", "af_bella");
        assert!(runs.iter().all(|run| run.voice_id == "af_heart"));
    }

    #[test]
    fn guillemets_are_quotations_too() {
        let runs = mix_quoted_voice("«Viens» dit-il.", "af_heart", "af_bella");
        assert_eq!(runs.len(), 2);
        // The passages opens with the quotation, so the quotation is the
        // first run: there is no narrator text before it to keep.
        assert_eq!(runs[0].text, "Viens");
        assert_eq!(runs[0].voice_id, "af_bella");
        assert_eq!(runs[1].text, "dit-il.");
        assert_eq!(runs[1].voice_id, "af_heart");
    }

    // ── Loudness ──────────────────────────────────────────────────────────

    #[test]
    fn a_quiet_signal_measures_quiet() {
        // Half scale is -6 dBFS, and the loudness of a mono signal is that
        // plus the BS.1770 calibration.
        let samples = vec![i16::MAX / 2; 24_000];
        let measured = measure_lufs(&samples, 24_000).expect("a signal measures");
        assert!(
            (measured - (-6.71)).abs() < 0.2,
            "expected about -6.71 LUFS, got {measured}"
        );
    }

    #[test]
    fn silence_measures_to_nothing_rather_than_to_zero() {
        assert!(measure_lufs(&[0; 24_000], 24_000).is_none());
        assert!(measure_lufs(&[], 24_000).is_none());
    }

    #[test]
    fn the_gain_is_bounded() {
        assert_eq!(gain_db_for(-40.0, TARGET_LUFS), MAX_GAIN_DB);
        assert_eq!(gain_db_for(10.0, TARGET_LUFS), -MAX_GAIN_DB);
        assert_eq!(gain_db_for(-16.0, TARGET_LUFS), 0.0);
    }

    #[test]
    fn a_document_that_was_never_narrated_has_no_measurement() {
        let db = crate::database::Database::open_in_memory().unwrap();
        let report = normalise(&db, "d1").unwrap();
        assert!(!report.is_measured());
        assert!(report.gain_db().is_none());
        assert!(
            report.measured_lufs().is_none(),
            "and it does not claim a gain of zero"
        );
    }
}

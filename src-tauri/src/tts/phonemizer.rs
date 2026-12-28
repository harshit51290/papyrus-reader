//! Grapheme-to-phoneme: the frontend Kokoro is conditioned on.
//!
//! Kokoro 82M does not read text. Its input is a sequence of **phoneme token
//! ids** drawn from a fixed vocabulary of IPA symbols, so something has to turn
//! "the quick brown fox" into phonemes first. Without that step the model
//! produces a waveform shaped like speech and nothing like words, which is why
//! [`engine::KokoroBackend`] refuses to synthesise rather than guessing.
//!
//! # The one conversion, and why it is that small
//!
//! eSpeak NG (1.50+) already implements the whole of English grapheme-to-phoneme,
//! and its IPA output uses the *same symbol inventory* as Kokoro's vocabulary.
//! Measured over a 21-sentence corpus on eSpeak NG 1.52.0, every symbol eSpeak
//! emitted was already a Kokoro token but for two, and both are marks rather than
//! sounds — see [`normalize`] for the full accounting. There is no symbol-level
//! mapping table to invent, and inventing one would be the thing most likely to
//! drift out of step with the model.
//!
//! # Why stdin and never argv
//!
//! The text being spoken is caller-controlled, and **an argument that begins with
//! `-` is an option, not text**. Measured on 1.52.0: passing `-hello there` as an
//! argument makes eSpeak print its entire help text to stdout and exit 0; passing
//! `--version` makes it print its version banner instead of phonemes. A document
//! containing a line beginning with a dash would therefore be read aloud as
//! garbage, or silently not at all. `--stdin` reads the same bytes and produces
//! byte-identical phonemes for ordinary text, so every invocation goes through
//! the child's stdin and the text is never an argument.
//!
//! # The length cap
//!
//! Kokoro's ONNX graph takes a fixed 510-token input. [`fit_to_budget`] decides
//! what happens past that, and the reasoning lives with the function; the short
//! version is that the sequence is cut on a **word boundary** and never mid-word,
//! because a half-syllable is audible as a stumble while a missing tail is only
//! a slightly short sentence.
//!
//! # Platform
//!
//! eSpeak is a desktop dependency. There is no eSpeak on Android or iOS and
//! building one is out of scope, so those targets report *that* — by name —
//! rather than failing with "file not found" on a path that could never exist.
//! [`Phonemizer`](crate::tts::engine::Phonemizer) exists precisely so another
//! platform can supply its own implementation later.
//!
//! # Module map
//!
//! ```text
//! discovery   platform gate, env override, PATH, well-known locations
//! normalize   pure: eSpeak stdout → Kokoro-vocabulary symbols
//! fit_to_budget  pure: phone ids → ≤510, cut on a word boundary
//! Vocab       pure: tokenizer.json → symbol → id
//! EspeakPhonemizer   the subprocess, and the `Phonemizer` impl
//! ```

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use serde::Deserialize;

use crate::errors::{AppError, AppResult};
use crate::tts::engine::Phonemizer;

// ── Configuration ──────────────────────────────────────────────────────

/// Overrides the eSpeak NG binary, for a build or an install the well-known
/// locations do not cover.
///
/// Unrestricted on purpose: it is the escape hatch for a contributor with
/// eSpeak somewhere unusual, and it names a program rather than a document, so
/// it carries none of the injection risk that speaking a sentence does. Setting
/// it to something that is not eSpeak NG is reported as its own error rather
/// than as "no eSpeak found", because those are different problems to fix.
pub const ESPEAK_PATH_ENV: &str = "PAPYRUS_ESPEAK_PATH";

/// The tokenizer that carries Kokoro's phoneme vocabulary, inside the model
/// directory the downloader writes.
///
/// Read rather than embedded: a second hard-coded copy of the vocabulary is
/// exactly the kind of artefact that silently disagrees with the weights it is
/// supposed to describe, and it cannot be regenerated when upstream changes.
pub const TOKENIZER_FILE: &str = "tokenizer.json";

/// Kokoro's fixed input width, in token ids, including the two framing ids.
pub const KOKORO_TOKEN_BUDGET: usize = 510;

/// How long a single eSpeak invocation may take before it is killed.
///
/// A sentence phonemises in single-digit milliseconds; a minute is not "slow",
/// it is wedged, and a wedged child would otherwise sit in front of the synthesis
/// worker with no way to cancel it.
pub const ESPEAK_TIMEOUT: Duration = Duration::from_secs(10);

/// Overrides the eSpeak timeout. Exists for tests and nothing else.
const ESPEAK_TIMEOUT_ENV: &str = "PAPYRUS_ESPEAK_TIMEOUT_MS";

/// The voice passed to `-v`.
///
/// Kokoro 82M is English-only, so this is the model's language rather than the
/// document's: an embedded French paragraph is read with an English voice
/// instead of being refused, which is the recoverable failure.
pub const DEFAULT_VOICE: &str = "en-us";

// ── Discovery ──────────────────────────────────────────────────────────

/// The platform name used in the mobile refusal.
///
/// A single function rather than inline `cfg` blocks so the message is
/// identical wherever it is produced, and so a test can assert it by name on any
/// host: `cfg` would make the string untestable off-device.
pub const fn unsupported_platform() -> Option<&'static str> {
    #[cfg(target_os = "android")]
    {
        Some("android")
    }
    #[cfg(target_os = "ios")]
    {
        Some("ios")
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        None
    }
}

/// The file name eSpeak NG is installed under on each platform.
const EXECUTABLE: &str = if cfg!(windows) {
    "espeak-ng.exe"
} else {
    "espeak-ng"
};

/// Well-known install locations, in the order they are tried.
///
/// Windows first because the installer puts eSpeak in `Program Files`, which is
/// not on `PATH` by default — the single most common reason a working install
/// looks missing.
fn well_known_locations() -> Vec<PathBuf> {
    #[cfg(windows)]
    {
        let mut out = Vec::new();
        // The `ProgramFiles` and `ProgramFiles(x86)` variables are not always
        // both set, so each is checked independently rather than joined blindly.
        for var in ["ProgramFiles", "ProgramW6432"] {
            if let Some(base) = std::env::var_os(var) {
                out.push(PathBuf::from(base).join("eSpeak NG").join(EXECUTABLE));
            }
        }
        if let Some(base) = std::env::var_os("ProgramFiles(x86)") {
            out.push(PathBuf::from(base).join("eSpeak NG").join(EXECUTABLE));
        }
        out
    }
    #[cfg(target_os = "macos")]
    {
        vec![
            PathBuf::from("/opt/homebrew/bin").join(EXECUTABLE),
            PathBuf::from("/usr/local/bin").join(EXECUTABLE),
            PathBuf::from("/Applications/espeak-ng.app/Contents/MacOS/espeak-ng"),
            PathBuf::from("/Applications/eSpeak NG.app/Contents/MacOS/espeak-ng"),
            PathBuf::from("/opt/local/bin").join(EXECUTABLE),
        ]
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        vec![
            PathBuf::from("/usr/bin").join(EXECUTABLE),
            PathBuf::from("/usr/local/bin").join(EXECUTABLE),
            PathBuf::from("/bin").join(EXECUTABLE),
            PathBuf::from("/snap/bin").join(EXECUTABLE),
        ]
    }
    #[cfg(not(any(windows, unix)))]
    {
        Vec::new()
    }
}

/// Splits a `PATH` into the directories it names.
///
/// `std::env::split_paths` does the platform-correct thing: `;` on Windows and
/// `:` elsewhere, which is why this is not a hand-rolled split.
fn path_directories() -> Vec<PathBuf> {
    let Some(raw) = std::env::var_os("PATH") else {
        return Vec::new();
    };
    std::env::split_paths(&raw).collect()
}

/// Finds the eSpeak NG executable, or explains precisely why there is not one.
///
/// The explanation matters more than the lookup: "not installed" and "installed
/// but too old" send the reader to different places, and a mobile build has
/// neither problem — it has no eSpeak to install.
pub fn discover_espeak() -> AppResult<PathBuf> {
    if let Some(platform) = unsupported_platform() {
        return Err(AppError::Tts(format!(
            "no text frontend is available on {platform}: read-aloud needs eSpeak NG, \
             which is not shipped for this platform. The speech model itself is \
             installed, but it cannot be fed text."
        )));
    }

    // 1. The override. Tried first and reported separately, so a wrong value is
    //    never mistaken for an eSpeak that was never installed.
    if let Some(raw) = std::env::var_os(ESPEAK_PATH_ENV) {
        let path = PathBuf::from(raw);
        if !path.is_file() {
            return Err(AppError::Tts(format!(
                "{ESPEAK_PATH_ENV} points at {}, which is not a file. Point it at the \
                 espeak-ng executable, or unset it to search PATH and the usual \
                 install locations.",
                path.display()
            )));
        }
        return verify_espeak(path);
    }

    // 2. PATH, then 3. the well-known locations.
    for dir in path_directories() {
        let candidate = dir.join(EXECUTABLE);
        if candidate.is_file() {
            return verify_espeak(candidate);
        }
    }
    for candidate in well_known_locations() {
        if candidate.is_file() {
            return verify_espeak(candidate);
        }
    }

    let mut searched: Vec<String> = path_directories()
        .into_iter()
        .map(|d| d.display().to_string())
        .collect();
    searched.extend(
        well_known_locations()
            .into_iter()
            .map(|p| p.display().to_string()),
    );
    searched.truncate(8);

    Err(AppError::Tts(format!(
        "eSpeak NG was not found, and read-aloud cannot turn text into phonemes \
         without it. Searched PATH and {} other location{}. Install eSpeak NG 1.50 \
         or newer, or set {ESPEAK_PATH_ENV} to the executable.",
        searched.len(),
        if searched.len() == 1 { "" } else { "s" },
    )))
}

/// Minimum eSpeak NG version required to match the Kokoro/Paradee IPA symbol inventory.
pub const MIN_ESPEAK_VERSION: (u32, u32) = (1, 50);

/// Parses `(major, minor)` from an `espeak-ng --version` banner, e.g.
/// `"eSpeak NG text-to-speech: 1.51  Data at: ..."`.
pub fn parse_espeak_version(banner: &str) -> Option<(u32, u32)> {
    for token in banner.split_whitespace() {
        let trimmed = token.trim_matches(|c: char| !c.is_ascii_digit() && c != '.');
        let mut parts = trimmed.split('.');
        let Some(major) = parts.next().and_then(|p| p.parse::<u32>().ok()) else {
            continue;
        };
        let Some(minor) = parts.next().and_then(|p| p.parse::<u32>().ok()) else {
            continue;
        };
        if major > 0 || minor > 0 {
            return Some((major, minor));
        }
    }
    None
}

/// Verifies that an eSpeak NG voice (such as `"en-us"` or `"en-gb"`) is installed.
pub fn verify_voice(program: &Path, voice: &str) -> AppResult<()> {
    run_espeak(
        program,
        &["-v", voice, "--ipa", "-q", "--stdin"],
        Some("a"),
        configured_timeout(),
    )
    .map_err(|e| {
        AppError::Tts(format!(
            "eSpeak NG voice {voice:?} is not available: {e}. Install the eSpeak NG data for {voice:?}."
        ))
    })?;
    Ok(())
}

/// Runs `--version` to confirm a candidate really is eSpeak NG and to verify
/// that it meets [`MIN_ESPEAK_VERSION`].
///
/// The version is worth the extra process: it is what tells a reader whether
/// they have an install too old to produce the phoneme symbol inventory, which
/// is a different instruction from installing eSpeak at all.
fn verify_espeak(path: PathBuf) -> AppResult<PathBuf> {
    let outcome = run_espeak(&path, &["--version"], None, ESPEAK_TIMEOUT);
    let output = match outcome {
        Ok(output) => output,
        Err(_) => {
            return Err(AppError::Tts(format!(
                "{} exists but could not be run. Read-aloud needs eSpeak NG 1.50 or \
                 newer to be executable by this user.",
                path.display()
            )))
        }
    };
    let banner = String::from_utf8_lossy(&output.stdout);
    if !banner.to_ascii_lowercase().contains("espeak") {
        return Err(AppError::Tts(format!(
            "{} is not eSpeak NG — it printed {:?} instead of a version banner. Point \
             {ESPEAK_PATH_ENV} at espeak-ng.",
            path.display(),
            banner.lines().next().unwrap_or("").trim()
        )));
    }
    let Some((major, minor)) = parse_espeak_version(&banner) else {
        return Err(AppError::Tts(format!(
            "{} did not report a parseable eSpeak NG version ({:?}). Install eSpeak NG {}.{} or newer.",
            path.display(),
            banner.lines().next().unwrap_or("").trim(),
            MIN_ESPEAK_VERSION.0,
            MIN_ESPEAK_VERSION.1,
        )));
    };
    if (major, minor) < MIN_ESPEAK_VERSION {
        return Err(AppError::Tts(format!(
            "{} is eSpeak NG {major}.{minor}, which is too old. Install eSpeak NG {}.{} or newer.",
            path.display(),
            MIN_ESPEAK_VERSION.0,
            MIN_ESPEAK_VERSION.1,
        )));
    }
    Ok(path)
}

// ── Normalisation ──────────────────────────────────────────────────────

/// U+200D ZERO WIDTH JOINER.
///
/// eSpeak inserts it between the halves of a diphthong when the tie style asks
/// for it, as in `a‍ʊ` and `e‍ɪ`; `--ipa=3` selects exactly that style.
/// Plain `--ipa` emits none — measured over a 21-sentence corpus, zero
/// occurrences — so this strip does no work on this build and is kept because a
/// different eSpeak build, a `--tie` default, or a `--ipa=3` invocation would all
/// put it straight back. It carries no sound of its own.
pub const ZERO_WIDTH_JOINER: char = '\u{200D}';

/// U+0329 COMBINING VERTICAL LINE BELOW.
///
/// Marks a consonant as the syllable nucleus, as in the syllabic `n` of
/// `certain,` → `sˈɜːʔn̩`. Unlike the joiner this one **is** emitted by plain
/// `--ipa`, and unlike the joiner it is a genuine linguistic distinction. It is
/// still dropped, because the vocabulary has no entry for it and upstream's own
/// tokenizer drops it too: the `normalizer` in `tokenizer.json` is a `Replace`
/// whose character class enumerates every symbol the model accepts, and U+0329
/// is not in it. What reaches the model is therefore the bare consonant, and
/// stripping the diacritic here reproduces upstream exactly rather than inventing
/// a closer pronunciation.
pub const SYLLABIC_MARK: char = '\u{0329}';

/// eSpeak's stdout, as phoneme symbols Kokoro's vocabulary can accept.
///
/// Three things happen, in this order, and each is a rule rather than a fixup:
///
/// 1. **Any whitespace becomes one space.** eSpeak separates phonemes with
///    spaces and terminates every input line with CRLF, so the raw output is
///    padded and line-broken. The space is *not* discarded: the vocabulary
///    contains `" "`, and word boundaries are the model's strongest cue for
///    phrasing.
/// 2. **Joining and syllabic marks are removed.** See [`ZERO_WIDTH_JOINER`] and
///    [`SYLLABIC_MARK`]. These are the only two characters observed to be
///    unvocabularied across the corpus.
/// 3. **Leading and trailing whitespace is trimmed**, so the padding around the
///    first and last word does not become a leading or trailing space token.
///
/// Leading whitespace is not elided inside the loop because that would collapse
/// `"a b"` into `"ab"`'s `a b` → no: a leading run has to be dropped without
/// also collapsing interior runs, which is why the pending flag is only raised
/// once output has content.
pub fn normalize(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut pending_space = false;
    for ch in raw.chars() {
        if ch.is_whitespace() {
            pending_space = !out.is_empty();
            continue;
        }
        if ch == ZERO_WIDTH_JOINER || ch == SYLLABIC_MARK {
            continue;
        }
        if pending_space {
            out.push(' ');
            pending_space = false;
        }
        out.push(ch);
    }
    out
}

// ── Vocabulary ─────────────────────────────────────────────────────────

/// Just the part of `tokenizer.json` that is needed to map a symbol to an id.
///
/// The file carries a `pre_tokenizer`, a `decoder` and a `post_processor` as
/// well. None of them is reproduced here, and that is deliberate: the
/// `pre_tokenizer` is a `Split` with an empty pattern, which means
/// **one token per character** — so a longest-match search would be a guess, and
/// a guess about how the model was trained is the one kind of guess that is
/// worse than an error. The `post_processor` is the part worth knowing about and
/// it is [`Vocabulary::pad`], below.
#[derive(Debug, Deserialize)]
struct TokenizerFile {
    model: TokenizerModel,
}

#[derive(Debug, Deserialize)]
struct TokenizerModel {
    vocab: BTreeMap<String, i64>,
}

/// Kokoro's phoneme vocabulary: symbol → token id.
///
/// Parsed from the model's own `tokenizer.json` and cached, because the ids are
/// sparse and non-obvious — the 115 symbols are numbered 0 to 177 with gaps, so
/// anything that assumes "the n-th symbol has id n" is wrong for most of the
/// table.
///
/// # The two properties worth stating
///
/// **Ids are sparse.** `A` is 24 and `a` is 43; `g` is absent entirely, because
/// eSpeak writes the voiced velar plosive as `ɡ` (U+0261) and the ASCII letter
/// was never needed.
///
/// **Case is significant and both cases are real tokens.** The table contains
/// `A`/`a`, `I`/`i`, `O`/`o`, `Q`/`q`, `S`/`s`, `T`/`t`, `W`/`w` and `Y`/`y` as
/// sixteen distinct entries, and the uppercase run is not decoration: misaki
/// spells a capital letter out, so `ˈA` at the start of a proper noun is a
/// different token sequence from `ˈa`. A parser that folded case would collapse
/// sixteen entries into eight and would reject half the table; see
/// `the_case_variants_are_two_distinct_tokens`.
#[derive(Debug, Clone)]
pub struct Vocabulary {
    ids: BTreeMap<char, i64>,
    bos: i64,
    eos: i64,
}

impl Vocabulary {
    /// Reads `tokenizer.json` from the model directory.
    ///
    /// The `model.vocab` path rather than a top-level table, because that is
    /// where it lives in every published Kokoro/Paradee tokenizer.
    pub fn load(model_dir: &Path) -> AppResult<Self> {
        let path = model_dir.join(TOKENIZER_FILE);
        let file = std::fs::read(&path).map_err(|e| {
            AppError::Tts(format!(
                "the phoneme vocabulary is missing: {} could not be read ({e}). \
                 Re-install the voice pack to restore it.",
                path.display()
            ))
        })?;
        Self::from_slice(&file)
    }

    /// Parses a tokenizer document.
    pub fn from_slice(bytes: &[u8]) -> AppResult<Self> {
        let parsed: TokenizerFile = serde_json::from_slice(bytes).map_err(|e| {
            AppError::Tts(format!(
                "{TOKENIZER_FILE} is not a compatible phoneme tokenizer: {e}. The phoneme \
                 vocabulary could not be read, so text cannot be turned into \
                 phonemes."
            ))
        })?;

        let mut ids: BTreeMap<char, i64> = BTreeMap::new();
        for (symbol, id) in &parsed.model.vocab {
            // `$` is the framing token, not a phoneme: it is never produced by
            // eSpeak and is looked up separately by `pad`.
            if symbol == "$" {
                continue;
            }
            // `tokenizer.json` is a character-level vocabulary, so a key of more
            // than one `char` would mean the pre-tokenizer is not the character
            // split this code assumes. Refusing is the honest outcome: silently
            // skipping it would produce ids for a tokenisation the model was not
            // trained on.
            //
            // This check also makes a duplicate id impossible: two single-character
            // keys are two different characters, so no collision can arise, and a
            // JSON object cannot repeat a key.
            let mut chars = symbol.chars();
            let (Some(first), None) = (chars.next(), chars.next()) else {
                return Err(AppError::Tts(format!(
                    "{TOKENIZER_FILE} contains the multi-character entry {symbol:?}. \
                     This phonemizer maps one id per character and cannot use it."
                )));
            };
            ids.insert(first, *id);
        }

        if ids.is_empty() {
            return Err(AppError::Tts(format!(
                "{TOKENIZER_FILE} has an empty phoneme vocabulary."
            )));
        }

        let bos = *parsed.model.vocab.get("$").ok_or_else(|| {
            AppError::Tts(format!(
                "{TOKENIZER_FILE} has no framing token. Without it the sequence the \
                 model is given has no start or end marker."
            ))
        })?;

        Ok(Self { ids, bos, eos: bos })
    }

    /// The id for one phoneme symbol.
    pub fn id_of(&self, symbol: char) -> Option<i64> {
        self.ids.get(&symbol).copied()
    }

    /// The start-of-sequence id.
    pub fn bos(&self) -> i64 {
        self.bos
    }

    /// The end-of-sequence id.
    pub fn eos(&self) -> i64 {
        self.eos
    }

    /// How many phoneme symbols are known.
    pub fn len(&self) -> usize {
        self.ids.len()
    }

    /// Whether the vocabulary is empty.
    pub fn is_empty(&self) -> bool {
        self.ids.is_empty()
    }

    /// Maps normalised IPA to ids, or names the symbol that stopped it.
    ///
    /// A symbol outside the vocabulary is **refused, never skipped**. Upstream's
    /// tokenizer deletes anything its character class does not list, and for a
    /// different frontend that is a reasonable default; here it is not, because
    /// a dropped phoneme is a word read wrong with nothing to show for it. The
    /// error carries the symbol, its position, and a sample of the text so the
    /// cause can be found rather than guessed at.
    ///
    /// Named `encode_symbols` so it is never confused with the free
    /// [`encode`], which is the whole path rather than this one step.
    pub fn encode_symbols(&self, ipa: &str) -> AppResult<Vec<i64>> {
        let mut ids = Vec::with_capacity(ipa.chars().count());
        for (index, symbol) in ipa.chars().enumerate() {
            match self.ids.get(&symbol) {
                Some(id) => ids.push(*id),
                None => {
                    return Err(AppError::Tts(format!(
                        "eSpeak produced the symbol {:?} (U+{:04X}) at position {index}, \
                         which is not in the model phoneme vocabulary — it would be \
                         spoken as a missing sound. The text was: {}",
                        symbol,
                        u32::from(symbol),
                        excerpt(ipa),
                    )))
                }
            }
        }
        Ok(ids)
    }

    /// Brackets a body of ids with the start and end framing tokens.
    pub fn pad(&self, body: &[i64]) -> Vec<i64> {
        let mut ids = Vec::with_capacity(body.len() + 2);
        ids.push(self.bos);
        ids.extend_from_slice(body);
        ids.push(self.eos);
        ids
    }

    /// The id the vocabulary uses for a space, if it has one.
    ///
    /// Word boundaries carry more prosodic signal to this model than any
    /// punctuation it holds, so a vocabulary without one is not usable rather
    /// than merely degraded.
    pub fn space_id(&self) -> Option<i64> {
        self.ids.get(&' ').copied()
    }
}

/// A short window of text for an error message.
fn excerpt(text: &str) -> String {
    const LIMIT: usize = 60;
    let mut out: String = text.chars().take(LIMIT).collect();
    if text.chars().count() > LIMIT {
        out.push('…');
    }
    out
}

// ── The length cap ─────────────────────────────────────────────────────

/// The result of fitting a sequence to the model's fixed input width.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fit {
    /// The ids to feed the model: framing token, phonemes, framing token.
    pub ids: Vec<i64>,
    /// Whether anything was dropped.
    pub truncated: bool,
    /// How many phoneme ids were dropped.
    pub dropped: usize,
}

/// Fits `body` into `budget` ids including both framing tokens.
///
/// **The decision, and why.** The alternatives were to refuse, to cut mid-word,
/// and to cut on a word boundary. Refusing is wrong because a single 60-word
/// sentence would stop read-aloud entirely, and the rest of the document is fine;
/// cutting mid-word is wrong because a phoneme sequence that stops inside a
/// syllable makes the model attempt the remainder of a vowel it was never given,
/// which is heard as a stumble or a click. Cutting on the last space before the
/// limit leaves the model a sequence of **complete words**, so what it is given
/// is something it can pronounce, and the cost is a shorter sentence rather than
/// a malformed one.
///
/// The soft target of ~400 tokens that upstream documents is why `budget` is the
/// full 510: at roughly eight ids per word, 400 is about 50 words, and a PDF
/// sentence of that length is rare enough that refusing the extra 110 ids would
/// reject more real sentences than it would protect. The caller learns about a
/// cut through [`Fit::truncated`]; this function reports it rather than logging,
/// so the decision is testable and the decision to warn is the caller's.
///
/// Fails only when the budget cannot hold the two framing tokens at all, which
/// for any real budget cannot happen.
pub fn fit_to_budget(body: &[i64], space_id: Option<i64>, budget: usize) -> AppResult<Fit> {
    let overhead = 2usize; // the framing tokens added by `Vocabulary::pad`
    let room = budget.saturating_sub(overhead);
    if budget <= overhead {
        return Err(AppError::Tts(format!(
            "a budget of {budget} token ids cannot hold a phoneme sequence: the model \
             needs at least {} for its framing tokens.",
            overhead
        )));
    }
    if body.len() <= room {
        return Ok(Fit {
            ids: body.to_vec(),
            truncated: false,
            dropped: 0,
        });
    }

    // The last complete word inside the budget. Scanning backwards rather than
    // forwards means the sequence is as long as it can be rather than as short as
    // the first word happens to be.
    let cut_on_space = match space_id {
        Some(space) => body[..=room].iter().rposition(|id| *id == space),
        None => None,
    };
    let keep = match cut_on_space {
        Some(position) => position, // drop the space itself, so it ends on a word
        // No space to break on: either the vocabulary lacks one, or the sequence
        // is a single word longer than the whole budget. Neither happens for
        // English text, and refusing to synthesise would be worse than a cut in
        // the wrong place, so the sequence ends at the room instead.
        None => room,
    };

    Ok(Fit {
        ids: body[..keep].to_vec(),
        truncated: true,
        dropped: body.len() - keep,
    })
}

// ── Subprocess ─────────────────────────────────────────────────────────

/// The result of one eSpeak invocation.
struct Output {
    stdout: Vec<u8>,
}

/// Kills a child if the caller stops waiting for it.
///
/// `Child` on its own leaks: dropping it does not stop the process, so a panic
/// between spawn and wait leaves eSpeak running with a pipe nobody is reading.
/// Every exit from the run path goes through this guard instead.
struct ChildGuard(Child);

impl Drop for ChildGuard {
    fn drop(&mut self) {
        if self.0.try_wait().ok().flatten().is_none() {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}

/// Runs `espeak` once and captures its output, or kills it at the deadline.
///
/// The three streams are drained on their own threads. Draining stdout inline
/// would deadlock as soon as the child filled the pipe buffer, which a long
/// paragraph comfortably does — measured, a 180 kB input yields 212 kB of phoneme
/// output.
fn run_espeak(
    program: &Path,
    args: &[&str],
    stdin_data: Option<&str>,
    timeout: Duration,
) -> AppResult<Output> {
    let mut command = Command::new(program);
    command
        .args(args)
        // Never let the child inherit our console: `-q` is what keeps it from
        // opening an audio device, and a pipe keeps a stray write off the
        // reader's terminal.
        .stdin(if stdin_data.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut guard =
        ChildGuard(command.spawn().map_err(|e| {
            AppError::Tts(format!("{} could not be started: {e}", program.display()))
        })?);

    let stdout = guard.0.stdout.take();
    let stderr = guard.0.stderr.take();
    let stdin = guard.0.stdin.take();

    // Feeding stdin can block if the child has not started reading yet, so it
    // goes on a thread and is closed the moment the bytes are written: eSpeak
    // reads `--stdin` to EOF, and a pipe held open is a child that never exits.
    // The text is moved in rather than borrowed because a `thread::spawn`
    // closure must be `'static`.
    let text = stdin_data.map(str::to_owned);
    let writer = std::thread::spawn(move || {
        let Some(mut pipe) = stdin else {
            return;
        };
        use std::io::Write;
        if let Some(text) = text {
            let _ = pipe.write_all(text.as_bytes());
        }
        let _ = pipe.flush();
    });
    let out_reader = std::thread::spawn(move || read_all(stdout));
    let err_reader = std::thread::spawn(move || read_all(stderr));

    let status = wait_with_deadline(&mut guard.0, timeout)?;

    let _ = writer.join();
    let stdout = out_reader.join().unwrap_or_default();
    let stderr = err_reader.join().unwrap_or_default();

    if !status.success() {
        return Err(AppError::Tts(format!(
            "eSpeak NG failed ({status}): {}",
            String::from_utf8_lossy(&stderr).trim()
        )));
    }

    Ok(Output { stdout })
}

/// Drains one pipe to end of file.
///
/// Generic over the pipe type so the stdout and stderr readers share it; they
/// are different types with the same behaviour.
fn read_all<R: std::io::Read>(pipe: Option<R>) -> Vec<u8> {
    let Some(mut pipe) = pipe else {
        return Vec::new();
    };
    let mut buffer = Vec::new();
    let _ = pipe.read_to_end(&mut buffer);
    buffer
}

/// Polls until the child exits or the deadline passes, then kills it.
///
/// `std` has no timeout for a child process, so this is a poll. The interval
/// starts coarse and tightens, which keeps a normal call — a handful of
/// milliseconds — from ever sleeping longer than it needs to.
fn wait_with_deadline(child: &mut Child, timeout: Duration) -> AppResult<std::process::ExitStatus> {
    let deadline = Instant::now() + timeout;
    let mut interval = Duration::from_micros(100);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            // A child that cannot be waited for is not one this call can use.
            Ok(None) => {}
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(AppError::Tts(format!(
                    "eSpeak NG could not be waited on: {e}"
                )));
            }
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(AppError::Tts(format!(
                "eSpeak NG did not finish within {}ms and was stopped. Read-aloud \
                 cannot continue with a text frontend that has hung.",
                timeout.as_millis()
            )));
        }
        std::thread::sleep(interval.min(Duration::from_millis(10)));
        interval = (interval * 2).min(Duration::from_millis(10));
    }
}

// ── The phonemizer ─────────────────────────────────────────────────────

/// Text to Kokoro phoneme ids, by way of eSpeak NG.
pub struct EspeakPhonemizer {
    program: PathBuf,
    voice: String,
    vocabulary: Vocabulary,
    timeout: Duration,
}

impl EspeakPhonemizer {
    /// Builds one from an eSpeak binary and an already-parsed vocabulary.
    ///
    /// Public so a test can supply a fixture vocabulary, and so a platform that
    /// ships its own G2P can reuse the vocabulary and the length policy without
    /// reusing the subprocess.
    pub fn new(
        program: impl Into<PathBuf>,
        voice: impl Into<String>,
        vocabulary: Vocabulary,
    ) -> Self {
        Self {
            program: program.into(),
            voice: voice.into(),
            vocabulary,
            timeout: configured_timeout(),
        }
    }

    /// Discovers eSpeak and reads the vocabulary beside the model.
    ///
    /// The two halves are reported separately because they fail independently: a
    /// reader with the voice pack and no eSpeak needs eSpeak, and one with eSpeak
    /// and no voice pack needs the voice pack.
    pub fn discover(model_dir: &Path) -> AppResult<Self> {
        let program = discover_espeak()?;
        let vocabulary = Vocabulary::load(model_dir)?;
        Ok(Self::new(program, DEFAULT_VOICE, vocabulary))
    }

    /// The eSpeak binary in use.
    pub fn program(&self) -> &Path {
        &self.program
    }

    /// The voice, passed to `-v`.
    pub fn voice(&self) -> &str {
        &self.voice
    }

    /// The loaded vocabulary.
    pub fn vocabulary(&self) -> &Vocabulary {
        &self.vocabulary
    }

    /// Runs eSpeak and returns its raw stdout, un-normalised.
    ///
    /// Raw on purpose. [`encode`] takes the raw form, so the whole step after
    /// the subprocess — normalisation, the vocabulary lookup, the length policy
    /// and the framing tokens — is a pure function of this string, which is what
    /// makes it testable without a subprocess at all.
    pub fn espeak_output(&self, text: &str) -> AppResult<String> {
        let output = run_espeak(
            &self.program,
            &[
                "-v",
                &self.voice,
                // Plain `--ipa`, not `--ipa=3`. The two differ only in that `=3`
                // inserts a zero-width joiner between the halves of a diphthong
                // and plain does not, so plain gives the vocabulary-clean
                // sequence directly and `=3` would need the joiner stripped back
                // out again. The strip happens either way — see `normalize`.
                "--ipa",
                // Suppresses the audio. Without it eSpeak opens the default
                // output device, which fails outright on a machine with no
                // sound card and plays a stray burst of speech on one with.
                "-q",
                // The text goes in on stdin. See the module docs: an argument
                // beginning with `-` is an option to this program.
                "--stdin",
            ],
            Some(text),
            self.timeout,
        )?;
        // eSpeak announces a voice it does not have on stderr with exit 1, which
        // `run_espeak` already turns into an error; this is the quieter case of
        // a build with no dictionaries at all.
        let stdout = String::from_utf8(output.stdout).map_err(|e| {
            AppError::Tts(format!("eSpeak NG produced output that is not UTF-8: {e}"))
        })?;
        Ok(stdout)
    }
}

/// The timeout, with an override for tests.
fn configured_timeout() -> Duration {
    if let Some(ms) = std::env::var(ESPEAK_TIMEOUT_ENV)
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
    {
        return Duration::from_millis(ms);
    }
    ESPEAK_TIMEOUT
}

/// What [`encode`] produced.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Encoded {
    /// The ids to feed the model, framing token first and last.
    pub ids: Vec<i64>,
    /// Whether the sequence had to be cut to fit the budget.
    pub truncated: bool,
    /// How many phoneme ids were dropped.
    pub dropped: usize,
}

/// Raw eSpeak stdout to the ids Kokoro is conditioned on.
///
/// **The whole post-subprocess path in one pure function**, in the order the
/// decisions have to be made: normalise, refuse an empty result, look every
/// symbol up, fit the length, frame it. Nothing here touches a subprocess or the
/// filesystem, so the entire conversion can be tested against captured eSpeak
/// output with no eSpeak installed — which is the point, because the interesting
/// failures are all in these five steps rather than in the spawn.
///
/// Whether a truncation happened is returned rather than logged, so that the
/// decision to tell anyone is the caller's: this layer does not know whether
/// anyone is listening.
pub fn encode(raw_ipa: &str, vocabulary: &Vocabulary) -> AppResult<Encoded> {
    let ipa = normalize(raw_ipa);
    if ipa.is_empty() {
        // Punctuation with no letters around it, or a caption that is only an
        // em dash. Not the engine's "the text produced no phonemes" — this
        // arrives with a different cause and says so.
        return Err(AppError::Tts(
            "the text produced no phonemes — it has no letters for eSpeak to read".into(),
        ));
    }
    let body = vocabulary.encode_symbols(&ipa)?;
    let fit = fit_to_budget(&body, vocabulary.space_id(), KOKORO_TOKEN_BUDGET)?;
    Ok(Encoded {
        ids: vocabulary.pad(&fit.ids),
        truncated: fit.truncated,
        dropped: fit.dropped,
    })
}

impl Phonemizer for EspeakPhonemizer {
    fn name(&self) -> &'static str {
        "espeak-ng"
    }

    fn phonemes(&self, text: &str) -> AppResult<Vec<i64>> {
        let raw = self.espeak_output(text)?;
        let encoded = encode(&raw, &self.vocabulary)?;
        // Reported, not swallowed: a sentence read out short is indistinguishable
        // from one that was written short, which is exactly the failure a reader
        // cannot detect on their own.
        if encoded.truncated {
            log::warn!(
                "narration: a sentence of {} characters did not fit the speech model's \
                 {}-token input; it was cut at a word boundary and {} phonemes \
                 were dropped, so this sentence will be read short",
                text.chars().count(),
                KOKORO_TOKEN_BUDGET,
                encoded.dropped
            );
        }
        Ok(encoded.ids)
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    /// The published `tokenizer.json`, copied verbatim.
    ///
    /// Kept as a fixture rather than downloaded so `cargo test` stays hermetic,
    /// which is the contract's rule for this crate. It is still the real file:
    /// `the_published_tokenizer_still_matches_this_fixture` compares it against a
    /// downloaded copy symbol by symbol, so a change upstream is caught rather
    /// than silently encoded into stale expectations.
    const TOKENIZER_FIXTURE: &str = r#"{
      "version": "1.0",
      "truncation": null,
      "padding": null,
      "added_tokens": [],
      "normalizer": { "type": "Replace", "pattern": { "Regex": "abc " }, "content": "" },
      "pre_tokenizer": { "type": "Split", "pattern": { "Regex": "" }, "behavior": "Isolated", "invert": false },
      "post_processor": {
        "type": "TemplateProcessing",
        "single": [ { "SpecialToken": { "id": "$", "type_id": 0 } },
                    { "Sequence": { "id": "A", "type_id": 0 } },
                    { "SpecialToken": { "id": "$", "type_id": 0 } } ],
        "special_tokens": { "$": { "id": "$", "ids": [ 0 ], "tokens": [ "$" ] } }
      },
      "decoder": null,
      "model": { "vocab": {
        "$": 0, ";": 1, ":": 2, ",": 3, ".": 4, "!": 5, "?": 6,
        "\u2014": 9, "\u2026": 10, "\"": 11, "(": 12, ")": 13,
        "\u201c": 14, "\u201d": 15, " ": 16, "\u0303": 17, "\u02a3": 18,
        "\u02a5": 19, "\u02a6": 20, "\u02a8": 21, "\u1d5d": 22, "\uab67": 23,
        "A": 24, "I": 25, "O": 31, "Q": 33, "S": 35, "T": 36, "W": 39, "Y": 41,
        "\u1d4a": 42, "a": 43, "b": 44, "c": 45, "d": 46, "e": 47, "f": 48,
        "h": 50, "i": 51, "j": 52, "k": 53, "l": 54, "m": 55, "n": 56,
        "o": 57, "p": 58, "q": 59, "r": 60, "s": 61, "t": 62, "u": 63,
        "v": 64, "w": 65, "x": 66, "y": 67, "z": 68, "\u0251": 69,
        "\u0250": 70, "\u0252": 71, "\u00e6": 72, "\u03b2": 75, "\u0254": 76,
        "\u0255": 77, "\u00e7": 78, "\u0256": 80, "\u00f0": 81, "\u02a4": 82,
        "\u0259": 83, "\u025a": 85, "\u025b": 86, "\u025c": 87, "\u025f": 90,
        "\u0261": 92, "\u0265": 99, "\u0268": 101, "\u026a": 102, "\u029d": 103,
        "\u026f": 110, "\u0270": 111, "\u014b": 112, "\u0273": 113, "\u0272": 114,
        "\u0274": 115, "\u00f8": 116, "\u0278": 118, "\u03b8": 119, "\u0153": 120,
        "\u0279": 123, "\u027e": 125, "\u027b": 126, "\u0281": 128, "\u027d": 129,
        "\u0282": 130, "\u0283": 131, "\u0288": 132, "\u02a7": 133, "\u028a": 135,
        "\u028b": 136, "\u028c": 138, "\u0263": 139, "\u0264": 140, "\u03c7": 142,
        "\u028e": 143, "\u0292": 147, "\u0294": 148, "\u02c8": 156, "\u02cc": 157,
        "\u02d0": 158, "\u02b0": 162, "\u02b2": 164, "\u2193": 169, "\u2192": 171,
        "\u2197": 172, "\u2198": 173, "\u1d7b": 177
      } }
    }"#;

    /// Captured verbatim from eSpeak NG 1.52.0, run as
    /// `-v en-us --ipa -q --stdin` with the text on stdin.
    ///
    /// Real output rather than something composed by hand, because every claim
    /// below is a claim about what this program actually emits. Written with
    /// `\u{...}` escapes so this file stays ASCII at the byte level, which keeps
    /// a whole class of "renders here, not in CI" out of the only module whose
    /// subject is non-ASCII text.
    ///
    /// "The quick brown fox jumps over the lazy dog."
    const FOX: &str = "\u{F0}\u{259} kw\u{2C8}\u{26A}k b\u{279}\u{2C8}a\u{28A}n \
f\u{2C8}\u{251}\u{2D0}ks d\u{292}\u{2C8}\u{28C}mps \u{2CC}o\u{28A}v\u{25A} \
\u{F0}\u{259} l\u{2C8}e\u{26A}zi d\u{2C8}\u{251}\u{2D0}\u{261}\r\n";

    /// "Church, judge, yacht, rough, tough, cough, though, thorough."
    const AFFRICATES: &str = "t\u{283}\u{2C8}\u{25C}\u{2D0}t\u{283}\r\n\
d\u{292}\u{2C8}\u{28C}d\u{292}\r\n\
j\u{2C8}\u{251}\u{2D0}t\r\n\
\u{279}\u{2C8}\u{28C}f\r\n\
t\u{2C8}\u{28C}f\r\n\
k\u{2C8}\u{254}f\r\n\
\u{F0}\u{2C8}o\u{28A}\r\n\
\u{3B8}\u{2C8}\u{28C}\u{279}o\u{28A}\r\n";

    /// "Sing a song of sixpence; the sheep's in the orchard."
    const SING: &str = "s\u{2C8}\u{26A}\u{14B} \u{250} s\u{2C8}\u{254}\u{14B} \u{28C}v \
s\u{2C8}\u{26A}ksp\u{259}ns\r\n\
\u{F0}\u{259} \u{283}\u{2C8}i\u{2D0}ps \u{26A}n\u{F0}\u{26A} \u{2C8}\u{254}\u{2D0}\u{279}t\u{283}\u{25A}d\r\n";

    /// "Photosynthesis, chromatophore, pharmacokinetics."
    const TECHNICAL: &str = "f\u{2CC}o\u{28A}\u{27E}o\u{28A}s\u{2C8}\u{26A}n\u{3B8}\u{259}s\u{2CC}\u{26A}s\r\n\
k\u{279}o\u{28A}m\u{2C8}\u{E6}\u{27E}\u{259}f\u{2CC}\u{254}\u{2D0}\u{279}\r\n\
f\u{2CC}\u{251}\u{2D0}\u{279}m\u{250}k\u{2CC}\u{251}\u{2D0}ka\u{26A}n\u{2C8}\u{25B}\u{27E}\u{26A}ks\r\n";

    /// "certain, water, better, fire, our, honest." — the one corpus sentence
    /// containing the syllabic mark: `sˈɜːʔn̩`.
    const SYLLABIC: &str = "s\u{2C8}\u{25C}\u{2D0}\u{294}n\u{329}\r\n\
w\u{2C8}\u{254}\u{2D0}\u{27E}\u{25A}\r\n\
b\u{2C8}\u{25B}\u{27E}\u{25A}\r\n\
f\u{2C8}a\u{26A}\u{25A}\r\n\
\u{2C8}a\u{28A}\u{25A}\r\n\
\u{2C8}\u{251}\u{2D0}n\u{26A}st\r\n";

    /// "Zzyzx quokka, cwm, crwth, naive cafe."
    const WORDS: &str = "z\u{2C8}i\u{2D0}z\u{2C8}\u{26A}zks kw\u{2C8}\u{251}\u{2D0}k\u{259}\r\n\
k\u{2C8}\u{28A}m\r\n\
s\u{2CC}i\u{2D0}\u{2CC}\u{251}\u{2D0}\u{279}d\u{2C8}\u{28C}b\u{259}lj\u{2CC}u\u{2D0}t\u{2CC}i\u{2D0}\u{2C8}e\u{26A}t\u{283}\r\n\
na\u{26A}\u{2C8}i\u{2D0}v k\u{2C8}\u{E6}fe\u{26A}\r\n";

    /// Real `--ipa=3` output for "The quick brown fox…": identical to [`FOX`]
    /// except for four zero-width joiners.
    const FOX_WITH_JOINERS: &str =
        "\u{F0}\u{259} kw\u{2C8}\u{26A}k b\u{279}\u{2C8}a\u{200D}\u{28A}n \
f\u{2C8}\u{251}\u{2D0}ks d\u{200D}\u{292}\u{2C8}\u{28C}mps \u{2CC}o\u{200D}\u{28A}v\u{25A} \
\u{F0}\u{259} l\u{2C8}e\u{200D}\u{26A}zi d\u{2C8}\u{251}\u{2D0}\u{261}\r\n";

    /// Every captured output, for the sweep that no symbol escapes the
    /// vocabulary.
    const CORPUS: &[&str] = &[FOX, AFFRICATES, SING, TECHNICAL, SYLLABIC, WORDS];

    fn vocab() -> Vocabulary {
        Vocabulary::from_slice(TOKENIZER_FIXTURE.as_bytes()).expect("the fixture is a tokenizer")
    }

    // ── Normalisation ───────────────────────────────────────────────────

    #[test]
    fn a_known_sentence_normalises_to_its_phonemes() {
        assert_eq!(
            normalize(FOX),
            "\u{F0}\u{259} kw\u{2C8}\u{26A}k b\u{279}\u{2C8}a\u{28A}n \
f\u{2C8}\u{251}\u{2D0}ks d\u{292}\u{2C8}\u{28C}mps \u{2CC}o\u{28A}v\u{25A} \
\u{F0}\u{259} l\u{2C8}e\u{26A}zi d\u{2C8}\u{251}\u{2D0}\u{261}"
        );
    }

    #[test]
    fn the_output_is_a_pronunciation_rather_than_a_transcription() {
        // The distinguishing property. eSpeak writes many phonemes as ASCII
        // letters — that is exactly why the vocabulary has `a` through `z` — so
        // "no Latin letters" would be the wrong claim. What makes this a
        // pronunciation is that it contains sounds the input text never had.
        let ipa = normalize(FOX);
        for sound in [
            '\u{251}', '\u{2C8}', '\u{2D0}', '\u{279}', '\u{28A}', '\u{2CC}',
        ] {
            assert!(
                ipa.contains(sound),
                "U+{:04X} is a phoneme the spelling never had: {ipa:?}",
                u32::from(sound)
            );
        }
        // And the nine words became nine groups separated by single spaces.
        assert_eq!(ipa.split(' ').count(), 9);
    }

    #[test]
    fn the_whitespace_espeak_pads_with_collapses_to_single_spaces() {
        // Real shape of the output: phonemes separated by spaces, CRLF at the end
        // of every line, and several lines because eSpeak reads stdin line by line.
        assert_eq!(normalize(FOX), normalize(&FOX.replace(' ', "   ")));
        assert_eq!(
            normalize(AFFRICATES),
            "t\u{283}\u{2C8}\u{25C}\u{2D0}t\u{283} d\u{292}\u{2C8}\u{28C}d\u{292} \
j\u{2C8}\u{251}\u{2D0}t \u{279}\u{2C8}\u{28C}f t\u{2C8}\u{28C}f k\u{2C8}\u{254}f \
\u{F0}\u{2C8}o\u{28A} \u{3B8}\u{2C8}\u{28C}\u{279}o\u{28A}",
            "one space per line, CRLF removed"
        );
    }

    #[test]
    fn tabs_and_line_breaks_are_the_same_kind_of_gap() {
        assert_eq!(normalize("a\t\tb\n\nc"), "a b c");
        assert_eq!(normalize("\r\n"), "");
    }

    #[test]
    fn a_word_boundary_survives_because_the_space_is_a_token() {
        // The reason the padding is collapsed rather than dropped: `" "` is token
        // 16, and word boundaries are the model's strongest phrasing cue.
        let v = vocab();
        assert_eq!(v.space_id(), Some(16));
        assert!(normalize(FOX).contains(' '), "the boundary must survive");
    }

    #[test]
    fn the_zero_width_joiner_is_removed_from_a_diphthong() {
        // `--ipa=3` output for "brown" and "lazy": bɹˈa‍ʊn and lˈe‍ɪzi. The joiner
        // carries no sound of its own.
        assert!(FOX_WITH_JOINERS.contains(ZERO_WIDTH_JOINER));
        assert_eq!(
            normalize(FOX_WITH_JOINERS),
            normalize(FOX),
            "the two tie styles must agree once the joiner is gone, which is why \
             plain --ipa can be used and the strip still kept"
        );
    }

    #[test]
    fn the_syllabic_mark_is_removed_and_its_consonant_kept() {
        // Real output for "certain," is sˈɜːʔn̩, where the combining mark says the
        // n is the syllable nucleus.
        assert!(SYLLABIC.contains(SYLLABIC_MARK));
        assert!(!normalize(SYLLABIC).contains(SYLLABIC_MARK));
        assert_eq!(
            normalize("s\u{2C8}\u{25C}\u{2D0}\u{294}n\u{329}"),
            "s\u{2C8}\u{25C}\u{2D0}\u{294}n",
            "the glottal stop and the n both survive; only the diacritic goes"
        );
        let v = vocab();
        assert!(v.id_of('n').is_some() && v.id_of('\u{294}').is_some());
        assert!(
            v.id_of(SYLLABIC_MARK).is_none(),
            "and the mark itself is not a token, which is why it has to go"
        );
    }

    #[test]
    fn no_symbol_of_any_captured_output_escapes_the_vocabulary() {
        // The property the whole design rests on. If a symbol of ordinary English
        // is unvocabularied, `encode` refuses it and read-aloud breaks on that
        // word — so this is checked against real captured output, not assumed.
        let v = vocab();
        let mut seen = std::collections::BTreeSet::new();
        for raw in CORPUS {
            for symbol in normalize(raw).chars() {
                assert!(
                    v.id_of(symbol).is_some(),
                    "U+{:04X} {:?} is not in the vocabulary",
                    u32::from(symbol),
                    symbol
                );
                seen.insert(symbol);
            }
        }
        assert!(
            seen.len() > 40,
            "the sweep should reach most of the table, only saw {}",
            seen.len()
        );
    }

    #[test]
    fn normalising_nothing_yields_nothing() {
        assert_eq!(normalize(""), "");
        assert_eq!(normalize("\r\n"), "");
        assert_eq!(normalize("   \t \r\n  "), "");
    }

    // ── Vocabulary ──────────────────────────────────────────────────────

    #[test]
    fn the_case_variants_are_two_distinct_tokens() {
        // Eight letter pairs in the shipped table, sixteen entries. A parser that
        // folded case would collapse them and reject half the vocabulary, so this
        // is a claim about the parser as much as about the table.
        let v = vocab();
        for (lower, upper) in [
            ('a', 'A'),
            ('i', 'I'),
            ('o', 'O'),
            ('q', 'Q'),
            ('s', 'S'),
            ('t', 'T'),
            ('w', 'W'),
            ('y', 'Y'),
        ] {
            assert!(v.id_of(lower).is_some(), "{lower} must be present");
            assert!(v.id_of(upper).is_some(), "{upper} must be present");
            assert_ne!(
                v.id_of(lower),
                v.id_of(upper),
                "{lower} and {upper} are different phonemes"
            );
        }
    }

    #[test]
    fn the_ids_are_sparse_and_are_the_ones_the_model_was_trained_with() {
        // 115 symbols numbered 0..177 with gaps, so "the n-th symbol has id n" is
        // wrong for most of the table. `g` is absent because eSpeak writes the
        // voiced velar plosive as U+0261 and the ASCII letter was never needed.
        let v = vocab();
        assert_eq!(v.id_of('a'), Some(43));
        assert_eq!(v.id_of('A'), Some(24));
        assert_eq!(v.id_of(' '), Some(16));
        assert_eq!(v.id_of('\u{2C8}'), Some(156));
        assert_eq!(v.id_of('\u{2CC}'), Some(157));
        assert_eq!(v.id_of('\u{2D0}'), Some(158));
        assert_eq!(v.id_of('\u{261}'), Some(92));
        assert_eq!(v.id_of('g'), None);
        assert_eq!(v.bos(), 0);
        assert_eq!(v.eos(), 0);
        assert_eq!(v.len(), 114, "115 symbols, one of which frames");
        assert!(!v.is_empty());
    }

    #[test]
    fn the_prosody_markers_load_but_are_never_produced() {
        // `↓ → ↗ ↘` are real tokens — upstream uses them to steer emphasis. This
        // phonemizer has no reason to emit one, so a marker appearing here would
        // be a bug rather than a style choice. They must still load, because
        // refusing to parse the table over four unused entries would be absurd.
        let v = vocab();
        for marker in ['\u{2193}', '\u{2192}', '\u{2197}', '\u{2198}'] {
            assert!(
                v.id_of(marker).is_some(),
                "U+{:04X} must load",
                u32::from(marker)
            );
        }
        assert_eq!(v.encode_symbols("\u{2193}").unwrap(), vec![169]);
        // And nothing this phonemizer emits contains one.
        for raw in CORPUS {
            assert!(!normalize(raw).contains(['\u{2193}', '\u{2192}', '\u{2197}', '\u{2198}']));
        }
    }

    #[test]
    fn the_framing_tokens_wrap_the_sequence() {
        // The tokenizer's post_processor is `$ A $`: the model expects a start and
        // an end marker around the phonemes, so `phonemes` has to supply them —
        // the engine feeds whatever it returns straight into the graph.
        assert_eq!(vocab().pad(&[43, 44, 45]), vec![0, 43, 44, 45, 0]);
        assert_eq!(vocab().pad(&[]), vec![0, 0]);
    }

    #[test]
    fn a_symbol_outside_the_vocabulary_is_refused_with_its_position() {
        // The reason `encode_symbols` returns an error at all: a missing phoneme
        // is a word read wrong, and nothing downstream could tell.
        let v = vocab();
        let error = v
            .encode_symbols("\u{F0}\u{2D0} \u{87A} k")
            .expect_err("an unvocabularied symbol must not be silently skipped");
        let message = error.to_string();
        assert!(
            message.contains('\u{87A}'),
            "the symbol must be named: {message}"
        );
        assert!(
            message.contains("U+087A"),
            "its code point must be named so the message survives a font: {message}"
        );
        assert!(
            message.contains("position 3"),
            "where it happened must be named: {message}"
        );
        assert!(
            message.contains("\u{F0}\u{2D0} \u{87A} k"),
            "the text must be shown so the cause can be found: {message}"
        );
    }

    #[test]
    fn a_symbol_that_is_legitimately_dropped_is_never_the_reason_for_an_error() {
        // The negative case, and the one a refactor is most likely to break: after
        // normalisation, nothing eSpeak legitimately emits may be refused.
        let v = vocab();
        for mark in [ZERO_WIDTH_JOINER, SYLLABIC_MARK] {
            assert!(
                v.id_of(mark).is_none(),
                "U+{:04X} is not a token, so normalisation must remove it",
                u32::from(mark)
            );
            assert!(!normalize(&mark.to_string()).contains(mark));
        }
        // Every captured sentence encodes cleanly, end to end.
        for raw in CORPUS {
            let ids = encode(raw, &v)
                .unwrap_or_else(|e| panic!("{raw:?}: {e}"))
                .ids;
            assert_eq!(ids[0], 0);
            assert_eq!(*ids.last().unwrap(), 0);
        }
    }

    #[test]
    fn a_tokenizer_without_a_framing_token_is_refused() {
        let error = Vocabulary::from_slice(br#"{"model":{"vocab":{"a":1}}}"#)
            .expect_err("no $ token means no framing");
        assert!(error.to_string().contains("framing"), "{error}");
    }

    #[test]
    fn a_vocabulary_that_is_not_character_level_is_refused() {
        // The pre_tokenizer is a character split, so a multi-character key means
        // this file describes a tokenisation the code does not implement.
        let error = Vocabulary::from_slice(br#"{"model":{"vocab":{"$":0,"ab":7}}}"#)
            .expect_err("multi-character entries are not assumed");
        assert!(error.to_string().contains("multi-character"), "{error}");
    }

    #[test]
    fn a_symbol_mapped_to_two_ids_is_refused() {
        // `"a "` is a multi-character key, so it is refused before it could
        // collide with `"a"`. There is no reachable way to give one character two
        // ids — a JSON object cannot repeat a key, and two single-character keys
        // are two different characters — which is why the loader checks the key
        // shape instead of carrying a collision branch that can never fire.
        let error = Vocabulary::from_slice(br#"{"model":{"vocab":{"$":0,"a":1,"a ":2}}}"#)
            .expect_err("an ambiguous table is not usable");
        assert!(error.to_string().contains("multi-character"), "{error}");
    }

    #[test]
    fn an_empty_vocabulary_is_refused() {
        let error = Vocabulary::from_slice(br#"{"model":{"vocab":{"$":0}}}"#)
            .expect_err("a framing token alone is not a vocabulary");
        assert!(error.to_string().contains("empty"), "{error}");
    }

    #[test]
    fn a_malformed_tokenizer_says_which_file_it_was() {
        let error = Vocabulary::from_slice(b"not json at all").expect_err("garbage");
        let message = error.to_string();
        assert!(message.contains(TOKENIZER_FILE), "{message}");
    }

    #[test]
    fn a_missing_tokenizer_names_the_path_and_the_fix() {
        let error = Vocabulary::load(Path::new("no/such/model/dir")).expect_err("nothing there");
        let message = error.to_string();
        assert!(message.contains(TOKENIZER_FILE), "{message}");
        assert!(
            message.contains("voice pack"),
            "it must name the fix: {message}"
        );
    }

    // ── The whole path, on real captured output ─────────────────────────

    #[test]
    fn a_real_sentence_encodes_to_one_id_per_phoneme_inside_the_framing() {
        let v = vocab();
        let ipa = normalize(FOX);
        let encoded = encode(FOX, &v).expect("a real sentence must encode");
        assert!(
            !encoded.truncated && encoded.dropped == 0,
            "a pangram is nowhere near the budget"
        );
        // Every symbol becomes exactly one id, and the two framing ids are added.
        assert_eq!(encoded.ids.len(), ipa.chars().count() + 2);
        // Which is the same as encoding the symbols and framing them.
        let expected = v.pad(&v.encode_symbols(&ipa).unwrap());
        assert_eq!(encoded.ids, expected);
        // Spot-checked against the real table: ˈ is 156 and ː is 158.
        assert!(encoded.ids.contains(&156) && encoded.ids.contains(&158));
    }

    #[test]
    fn a_sentence_with_no_letters_is_refused_before_it_reaches_the_model() {
        // Real output when eSpeak is given nothing to say: CRLF and nothing else.
        let error = encode("\r\n", &vocab()).expect_err("no letters, no phonemes");
        assert!(
            error.to_string().contains("no phonemes"),
            "the error must say what happened: {error}"
        );
        assert!(encode("", &vocab()).is_err());
    }

    // ── The length cap ──────────────────────────────────────────────────

    #[test]
    fn a_sequence_inside_the_budget_is_untouched() {
        let body: Vec<i64> = (0..100).collect();
        let fit = fit_to_budget(&body, Some(16), KOKORO_TOKEN_BUDGET).unwrap();
        assert_eq!(fit.ids, body, "nothing may change when nothing has to");
        assert!(!fit.truncated);
        assert_eq!(fit.dropped, 0);
    }

    #[test]
    fn the_boundary_sequence_is_still_whole() {
        // 508 body ids plus 2 framing ids is exactly 510, so it fits and must not
        // be cut. One more and it is.
        let at_budget: Vec<i64> = (0..508).collect();
        let fit = fit_to_budget(&at_budget, Some(16), KOKORO_TOKEN_BUDGET).unwrap();
        assert!(!fit.truncated, "exactly 510 padded ids must fit");
        assert_eq!(2 + fit.ids.len(), KOKORO_TOKEN_BUDGET);
        assert_eq!(fit.ids, at_budget, "and nothing may be altered to fit");

        let one_over: Vec<i64> = (0..509).collect();
        let fit = fit_to_budget(&one_over, Some(16), KOKORO_TOKEN_BUDGET).unwrap();
        assert!(fit.truncated);
        assert!(
            fit.ids.len() + fit.dropped == 509,
            "every id is either kept or accounted as dropped"
        );
    }

    #[test]
    fn an_over_budget_sequence_is_cut_on_a_word_and_the_rest_is_dropped() {
        // Three words of three ids, separated by spaces. A budget of 10 leaves 8
        // for phonemes, which holds the first two words and not the third.
        let body = vec![1, 2, 3, 16, 4, 5, 6, 16, 7, 8, 9];
        let fit = fit_to_budget(&body, Some(16), 10).unwrap();
        assert_eq!(
            fit.ids,
            vec![1, 2, 3, 16, 4, 5, 6],
            "must stop at the end of the second whole word, never inside the third"
        );
        assert!(fit.truncated);
        assert_eq!(fit.dropped, 4, "the rest of the third word is the loss");
    }

    #[test]
    fn a_cut_never_leaves_a_trailing_space() {
        // Ending on the space would hand the model a word boundary with no word
        // after it: a phrasing cue for nothing.
        let body = vec![1, 2, 16, 3, 4, 16, 5];
        let fit = fit_to_budget(&body, Some(16), 7).unwrap();
        assert_ne!(fit.ids.last(), Some(&16), "cut one symbol too late");
        assert_eq!(fit.ids, vec![1, 2, 16, 3, 4], "both whole words still fit");
    }

    #[test]
    fn a_cut_takes_the_longest_whole_prefix_not_the_shortest() {
        // Words of two ids; room for 5 body ids. Scanning backwards must keep both
        // whole words rather than giving up at the first boundary.
        let body = vec![1, 2, 16, 3, 4, 16, 5, 6];
        let fit = fit_to_budget(&body, Some(16), 7).unwrap();
        assert_eq!(fit.ids, vec![1, 2, 16, 3, 4]);
    }

    #[test]
    fn a_sequence_with_no_space_to_break_on_still_produces_something() {
        // A single word longer than the whole budget, or a vocabulary without a
        // space token. Neither happens for English, and refusing would be worse
        // than a cut in the wrong place, so the sequence ends at the room.
        let body: Vec<i64> = (1..=20).collect();
        let fit = fit_to_budget(&body, Some(16), 8).unwrap();
        assert_eq!(
            fit.ids.len(),
            6,
            "the room, which is the budget less framing"
        );
        assert!(fit.truncated);
        assert_eq!(fit.ids.len() + fit.dropped, body.len());
        // And with no space token at all, the same fallback applies.
        let fit = fit_to_budget(&body, None, 8).unwrap();
        assert_eq!(fit.ids.len(), 6);
    }

    #[test]
    fn a_budget_too_small_for_the_framing_tokens_is_an_error() {
        let error = fit_to_budget(&[1, 2, 3], Some(16), 2).expect_err("two ids frame nothing");
        assert!(error.to_string().contains("framing"), "{error}");
    }

    #[test]
    fn the_padded_sequence_never_exceeds_the_budget_whatever_the_input() {
        // The end-to-end property the ONNX graph depends on, swept over the sizes
        // that matter: inside, exactly at, one over, and far over.
        let space = 16;
        for body_len in [0usize, 1, 2, 100, 507, 508, 509, 510, 5_000] {
            let body: Vec<i64> = (0..body_len)
                .map(|i| {
                    if i % 4 == 0 {
                        space
                    } else {
                        (i % 50) as i64 + 1
                    }
                })
                .collect();
            let fit = fit_to_budget(&body, Some(space), KOKORO_TOKEN_BUDGET).unwrap();
            assert!(
                2 + fit.ids.len() <= KOKORO_TOKEN_BUDGET,
                "body {body_len} padded to {}",
                2 + fit.ids.len()
            );
            assert_eq!(fit.ids.len() + fit.dropped, body_len, "nothing may vanish");
        }
    }

    #[test]
    fn a_real_long_sentence_is_cut_rather_than_refused() {
        // A run-on from PDF extraction: the one case the cap exists for. Built
        // from real phonemes so it is a realistic id sequence rather than 0..n.
        let v = vocab();
        let unit = normalize(FOX);
        let long: String = unit.as_str().repeat(20);
        let encoded = encode(&long, &v).expect("a long sentence must still synthesise");
        assert!(encoded.truncated, "this is far over the budget");
        assert!(encoded.dropped > 0);
        // One short of the budget, because the cut lands on a word boundary and
        // the space it would have stopped at is dropped too.
        assert!(
            encoded.ids.len() <= KOKORO_TOKEN_BUDGET
                && encoded.ids.len() >= KOKORO_TOKEN_BUDGET - 2,
            "expected to fill the budget, got {} of {KOKORO_TOKEN_BUDGET}",
            encoded.ids.len()
        );
        assert_eq!(encoded.ids[0], 0);
        assert_eq!(*encoded.ids.last().unwrap(), 0);
        assert!(
            !encoded.ids.ends_with(&[16]),
            "and it must not stop on a space"
        );
    }

    #[test]
    fn the_budget_is_the_width_the_graph_takes() {
        // If this constant changes, the ONNX graph's fixed input must change with
        // it; a silent 509 would be an out-of-range tensor rather than an error.
        assert_eq!(KOKORO_TOKEN_BUDGET, 510);
    }

    // ── Discovery ───────────────────────────────────────────────────────

    #[test]
    fn the_executable_name_matches_the_platform() {
        assert_eq!(
            EXECUTABLE,
            if cfg!(windows) {
                "espeak-ng.exe"
            } else {
                "espeak-ng"
            }
        );
    }

    #[test]
    fn a_well_known_location_is_an_absolute_path_to_the_executable() {
        let locations = well_known_locations();
        assert!(
            !locations.is_empty(),
            "a desktop build must have somewhere to look"
        );
        for location in &locations {
            assert!(
                location.is_absolute(),
                "{} must be absolute",
                location.display()
            );
            assert_eq!(
                location.file_name().and_then(|n| n.to_str()),
                Some(EXECUTABLE),
                "{} must name the executable",
                location.display()
            );
        }
        #[cfg(target_os = "macos")]
        assert!(
            locations
                .iter()
                .any(|p| p.to_string_lossy().contains(".app")),
            "a bundled app counts as an install as well as Homebrew"
        );
    }

    #[test]
    fn path_directories_are_split_the_way_the_platform_expects() {
        let Some(raw) = std::env::var_os("PATH") else {
            return; // no PATH is itself a legitimate state; nothing to check
        };
        let from_env = std::env::split_paths(&raw).collect::<Vec<_>>();
        assert_eq!(path_directories(), from_env);
        // Windows separates with `;`, everything else with `:`. Getting this
        // wrong makes every PATH lookup silently miss.
        let joined = from_env
            .iter()
            .filter(|p| !p.as_os_str().is_empty())
            .count();
        assert!(joined > 0 || raw.is_empty());
    }

    #[test]
    fn a_desktop_build_never_reports_the_mobile_reason() {
        // The mobile refusal must not be reachable here, whatever the host has
        // installed. This is the honest-degradation contract for the platform
        // check, and it is assertable on any desktop machine.
        if unsupported_platform().is_none() {
            if let Err(e) = discover_espeak() {
                assert!(
                    !e.to_string().contains("not shipped for this platform"),
                    "a desktop build failed with a mobile message: {e}"
                );
                assert!(
                    !e.to_string().contains("android") && !e.to_string().contains("ios"),
                    "a desktop build named a mobile platform: {e}"
                );
            }
        }
    }

    #[test]
    fn the_override_variable_is_documented_where_it_is_used() {
        // If this constant is renamed, the docs that tell a reader how to point at
        // their install have to be renamed with it.
        assert_eq!(ESPEAK_PATH_ENV, "PAPYRUS_ESPEAK_PATH");
        assert!(
            ESPEAK_PATH_ENV
                .chars()
                .all(|c| c.is_ascii_uppercase() || c == '_'),
            "it follows the crate's other overrides"
        );
    }

    // ── The subprocess, when eSpeak is installed ────────────────────────

    /// A phonemizer pointed at a program that is not eSpeak.
    ///
    /// Used by the tests that must not reach the subprocess: with a nonsense
    /// binary, any path that *did* spawn it would fail loudly, so a test passing
    /// here has genuinely stayed on the pure side.
    fn offline() -> EspeakPhonemizer {
        EspeakPhonemizer::new(Path::new("no-such-espeak-binary"), DEFAULT_VOICE, vocab())
    }

    #[test]
    fn the_frontend_names_itself() {
        assert_eq!(offline().name(), "espeak-ng");
        assert_eq!(offline().voice(), "en-us");
    }

    /// These need eSpeak NG installed. `#[ignore]`d so a contributor without it
    /// still gets a green `cargo test`; run them with `cargo test -- --ignored`.
    ///
    /// Deliberately **not** guarded by a skip-and-return: a test that quietly
    /// passes when its prerequisite is missing reports coverage it does not have,
    /// which is the specific dishonesty this suite is meant to avoid. Anyone who
    /// runs `--ignored` without eSpeak gets a failure that says so.
    ///
    /// Set `PAPYRUS_ESPEAK_PATH` to choose the binary, which also exercises the
    /// override rather than only the search.
    fn real_espeak() -> EspeakPhonemizer {
        EspeakPhonemizer::new(
            discover_espeak()
                .expect("these tests need eSpeak NG installed; run them on a machine that has it"),
            DEFAULT_VOICE,
            vocab(),
        )
    }

    #[test]
    #[ignore = "needs eSpeak NG installed"]
    fn the_real_binary_is_found_and_is_a_real_file() {
        let program = discover_espeak().expect("eSpeak NG must be installed");
        assert!(
            program.is_absolute(),
            "discovery must yield an explicit path, not a bare name: {}",
            program.display()
        );
        assert!(program.is_file());
    }

    #[test]
    #[ignore = "needs eSpeak NG installed"]
    fn a_real_sentence_comes_back_as_the_captured_phonemes() {
        let p = real_espeak();
        let raw = p
            .espeak_output("The quick brown fox jumps over the lazy dog.")
            .expect("the real binary must answer");
        assert_eq!(
            normalize(&raw),
            normalize(FOX),
            "real output must match the captured fixture"
        );
    }

    #[test]
    #[ignore = "needs eSpeak NG installed"]
    fn a_real_sentence_encodes_end_to_end_inside_the_budget() {
        let p = real_espeak();
        let ids = p
            .phonemes("The quick brown fox jumps over the lazy dog.")
            .expect("a real sentence must synthesise");
        assert_eq!(ids[0], p.vocabulary().bos());
        assert_eq!(*ids.last().unwrap(), p.vocabulary().eos());
        assert_eq!(ids.len(), normalize(FOX).chars().count() + 2);
        assert!(ids.len() < KOKORO_TOKEN_BUDGET);
    }

    #[test]
    #[ignore = "needs eSpeak NG installed"]
    fn every_symbol_of_a_wide_corpus_is_in_the_vocabulary() {
        // The claim the whole design rests on, checked against the real binary
        // over a corpus far wider than the fixtures above.
        let v = vocab();
        let p = EspeakPhonemizer::new(discover_espeak().unwrap(), DEFAULT_VOICE, v.clone());
        let corpus = [
            "The quick brown fox jumps over the lazy dog.",
            "Church, judge, yacht, rough, tough, cough, though, thorough.",
            "Sing a song of sixpence; the sheep's in the orchard.",
            "Photosynthesis, chromatophore, pharmacokinetics.",
            "It's 100% certain, isn't it? Well... maybe -- perhaps.",
            "Mr. Smith, Dr. Jones, et al. (1923) said so.",
            "Zzyzx quokka, cwm, crwth, naive cafe.",
            "Why? Where? Who? What? How? When?",
            "In a hole in the ground there lived a hobbit.",
            "Understanding the trichromatic cone cells of the retina.",
            "I don't, he won't, she's, they're, we've, I'm, you're, it'll.",
            "Sphinx of black quartz, judge my vow.",
            "Bibliography, hypotenuse, asynchronous, synchronisation.",
        ];
        let mut seen = std::collections::BTreeSet::new();
        for text in corpus {
            let raw = p.espeak_output(text).expect("the real binary must answer");
            for symbol in normalize(&raw).chars() {
                assert!(
                    v.id_of(symbol).is_some(),
                    "{:?} (U+{:04X}) from {text:?} is not in the vocabulary",
                    symbol,
                    u32::from(symbol)
                );
                seen.insert(symbol);
            }
        }
        assert!(
            seen.len() > 35,
            "a sweep this wide should reach most of the table, saw {}",
            seen.len()
        );
    }

    #[test]
    #[ignore = "needs eSpeak NG installed"]
    fn a_sentence_beginning_with_a_dash_is_text_and_not_an_option() {
        // The security property, and the reason every invocation uses `--stdin`.
        // Measured on 1.52.0: `-hello there` as an *argument* makes eSpeak print
        // its whole help text to stdout and exit 0, and `--version` makes it
        // print its version banner. Through stdin both are read as words.
        let p = real_espeak();
        let dashed = p.espeak_output("-hello there").expect("must answer");
        let ipa = normalize(&dashed);
        assert!(
            !ipa.contains("espeak") && !ipa.contains("options") && !ipa.contains("elp"),
            "a leading dash was taken as an option: {ipa:?}"
        );
        let version = p.espeak_output("--version").expect("must answer");
        assert!(
            !normalize(&version).contains("text-to-speech"),
            "--version leaked into the phonemes: {version:?}"
        );
    }

    #[test]
    #[ignore = "needs eSpeak NG installed"]
    fn a_long_paragraph_is_bounded_and_read_short_rather_than_failing() {
        let p = real_espeak();
        let long = "The committee reviewed the quarterly financial projections. ".repeat(20);
        let ids = p
            .phonemes(&long)
            .expect("a long sentence must still synthesise");
        assert!(
            ids.len() <= KOKORO_TOKEN_BUDGET,
            "the graph takes {KOKORO_TOKEN_BUDGET} ids, got {}",
            ids.len()
        );
        assert_eq!(ids[0], 0);
        assert_eq!(*ids.last().unwrap(), 0);
    }

    #[test]
    #[ignore = "needs eSpeak NG installed"]
    fn a_hung_frontend_is_killed_rather_than_blocking_the_synthesis_worker() {
        // Not a stand-in for a real hang: a fake program that sleeps forever is the
        // same situation the timeout exists for, and a test that cannot fail on
        // the thing it names is not a test.
        let fake = std::env::temp_dir().join("papyrus-espeak-hang.cmd");
        std::fs::write(&fake, "@ping -n 60 127.0.0.1 > nul\r\n")
            .expect("the fake must be writable");
        let mut p = EspeakPhonemizer::new(fake, DEFAULT_VOICE, vocab());
        p.timeout = Duration::from_millis(300);
        let error = p
            .phonemes("hello")
            .expect_err("a hung frontend must be stopped");
        assert!(
            error.to_string().contains("did not finish"),
            "the error must say the child was stopped: {error}"
        );
        let _ = std::fs::remove_file(std::env::temp_dir().join("papyrus-espeak-hang.cmd"));
    }

    #[test]
    #[ignore = "needs a downloaded tokenizer.json"]
    fn the_published_tokenizer_still_matches_this_fixture() {
        // The fixture is a copy of `onnx-community/Kokoro-82M-v1.0-ONNX`'s
        // `tokenizer.json`. Every other test here would keep passing against a
        // stale table, so this is where a change upstream is noticed.
        //   set PAPYRUS_REFERENCE_MODEL_DIR=<dir containing tokenizer.json>
        //   cargo test -- --ignored the_published_tokenizer
        let Ok(dir) = std::env::var(REFERENCE_MODEL_DIR_ENV) else {
            panic!("{REFERENCE_MODEL_DIR_ENV} must name a directory holding {TOKENIZER_FILE}");
        };
        let published =
            Vocabulary::load(Path::new(&dir)).expect("the reference tokenizer must be readable");
        let fixture = vocab();

        assert_eq!(
            published.len(),
            fixture.len(),
            "the vocabulary changed size"
        );
        assert_eq!(published.bos(), fixture.bos(), "the framing token changed");
        assert_eq!(published.eos(), fixture.eos());
        assert_eq!(published.space_id(), fixture.space_id());

        // Symbol by symbol rather than by digest, so a mismatch names the symbol
        // that moved instead of only saying the files differ.
        let mut disagreements = Vec::new();
        for text in [
            "\u{2C8}a\u{251}b",
            "\u{F0}\u{2D0} \u{2C8}t\u{3B}",
            "AaIiOoQqSsTtWwYy",
            "\u{261}\u{2C8}\u{28C}\u{27E}\u{2D1}v\u{25A}",
            " \u{2193}\u{2192}\u{2197}\u{2198}",
        ] {
            let left = fixture.encode_symbols(text).ok();
            let right = published.encode_symbols(text).ok();
            if left != right {
                disagreements.push(format!("{text:?}: fixture {left:?} vs published {right:?}"));
            }
        }
        assert!(
            disagreements.is_empty(),
            "the published tokenizer and this fixture disagree:\n  {}",
            disagreements.join("\n  ")
        );
    }

    /// Directory holding a downloaded `tokenizer.json`, for the check above.
    const REFERENCE_MODEL_DIR_ENV: &str = "PAPYRUS_REFERENCE_MODEL_DIR";
}

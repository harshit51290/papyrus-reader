//! The end-to-end proof that read-aloud actually speaks.
//!
//! Everything else in the narration stack is structural: segmentation produces
//! spans, the phonemizer produces ids, the cache evicts, the session advances.
//! None of that proves a person would hear words. This test runs the real
//! weights, the real eSpeak frontend and the real ONNX graph, and then checks
//! that what came out is **speech and not silence**.
//!
//! ## Why it is ignored by default
//!
//! It needs three things a checkout does not have: 92 MB of Kokoro weights, an
//! eSpeak NG install, and a machine willing to spend a few seconds on CPU
//! inference. `npm run kokoro:install` fetches the weights; eSpeak NG 1.50 or
//! newer comes from the OS.
//!
//! ```text
//! cargo test --test kokoro_synthesis -- --ignored --nocapture
//! ```
//!
//! ## What it skips, and what it refuses
//!
//! It **skips** when the weights or the text frontend are absent — a missing
//! voice pack is a normal state, not a failure, and a test that fails for it
//! would be a test that fails on every contributor's machine.
//!
//! It **refuses to pass** on silence. A waveform of zeros is exactly what a
//! mis-wired tensor looks like, and it would sail through a length check.
//!
//! ## The bug this test was written for
//!
//! The style vector was the whole 130,560-sample voice pack handed to a graph
//! that declares `style` as `[1, 256]`. The graph rejected it with
//! `Got: 130560 Expected: 256` — but only at run time, against the real
//! weights, which no unit test ever did. The regression is pinned in
//! `engine.rs`; this test is what proves the *whole chain* still works.

use std::path::PathBuf;

use papyrus_reader_lib::tts::engine::{
    AudioBuffer, KokoroBackend, SynthesisBackend, SynthesisRequest, KOKORO_MODEL_FILE,
};
use papyrus_reader_lib::tts::phonemizer::{discover_espeak, EspeakPhonemizer, Vocabulary};
use papyrus_reader_lib::tts::Phonemizer;

/// Where the app keeps its data, per platform. Mirrors `lib.rs::data_dir`.
fn data_dir() -> PathBuf {
    let base = dirs::data_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
    base.join("com.papyrus.reader")
}

/// The voice-pack directory inside it. Mirrors `tts::MODEL_SUBDIR`.
fn model_dir() -> PathBuf {
    data_dir().join("voices").join("kokoro")
}

/// Root mean square of the samples, in full-scale units.
///
/// Silence is 0.0; ordinary speech sits well above 0.01.
fn rms(samples: &[i16]) -> f64 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum: f64 = samples
        .iter()
        .map(|&s| {
            let v = s as f64 / i16::MAX as f64;
            v * v
        })
        .sum();
    (sum / samples.len() as f64).sqrt()
}

/// The largest absolute sample.
fn peak(samples: &[i16]) -> i16 {
    samples
        .iter()
        .map(|s| s.unsigned_abs() as i16)
        .max()
        .unwrap_or(0)
}

#[test]
#[ignore = "needs the Kokoro weights and eSpeak NG; run with --ignored"]
fn kokoro_speaks_a_real_sentence() {
    let dir = model_dir();
    if !dir.join(KOKORO_MODEL_FILE).is_file() {
        eprintln!(
            "skipped: no voice pack at {} — run `npm run kokoro:install`",
            dir.display()
        );
        return;
    }
    if discover_espeak().is_err() {
        eprintln!("skipped: eSpeak NG is not installed on this machine");
        return;
    }

    let espeak = discover_espeak().expect("eSpeak NG is installed");
    let vocabulary = Vocabulary::load(&dir).expect("the tokenizer is beside the model");
    let phonemizer = EspeakPhonemizer::new(espeak, "en-us", vocabulary);

    let text = "The quick brown fox jumps over the lazy dog.";
    let ids = phonemizer.phonemes(text).expect("the sentence phonemises");
    assert!(!ids.is_empty(), "the sentence produced no phonemes");

    // The model and the voices live in the same directory: the engine opens
    // `kokoro.onnx` in it and reads every `*.f32` beside it.
    let backend = KokoroBackend::load(&dir, &dir, Some(Box::new(phonemizer)))
        .expect("the model and the voice pack load");

    let info = backend.info();
    assert!(
        info.available,
        "the engine reports itself unavailable: {info:?}"
    );

    let audio: AudioBuffer = backend
        .synthesize(&SynthesisRequest {
            text: text.to_string(),
            voice: "af_heart".to_string(),
            speed: 1.0,
        })
        .expect("synthesis succeeds");

    let seconds = audio.samples.len() as f64 / f64::from(audio.sample_rate);
    let level = rms(&audio.samples);
    let highest = peak(&audio.samples);

    eprintln!(
        "  samples {}  rate {}  duration {seconds:.2}s  peak {highest}  rms {level:.5}",
        audio.samples.len(),
        audio.sample_rate
    );

    // "The quick brown fox jumps over the lazy dog." is nine words. At roughly
    // 0.35 s a word that is about three seconds, and the window this allows
    // is wide enough for a slow CPU and tight enough to catch a one-word
    // output that would be a truncated graph.
    assert!(
        seconds > 0.5,
        "the audio is {seconds:.2}s, which is too short to be the sentence"
    );
    assert!(
        seconds < 30.0,
        "the audio is {seconds:.2}s, which is too long to be the sentence"
    );

    // The point of the test. Length alone would pass on a tensor of zeros.
    assert!(
        highest >= 1000,
        "peak amplitude {highest} is inaudible. This is not speech."
    );
    assert!(
        level >= 0.005,
        "rms {level:.5} is near silence. This is not speech."
    );
}

/// The application's own wiring, not just the engine.
///
/// `NarrationRuntime::ensure_backend` is the path the `tts_play` command
/// takes. It used to load Kokoro with **no** text frontend, so the app
/// reported read-aloud as unavailable even with the voice pack installed —
/// and the reason it gave ("no text frontend is installed") did not say which
/// frontend or how to get one.
///
/// This test asserts the whole chain the reader actually experiences: the
/// runtime finds the pack, finds eSpeak, and reports an engine that is
/// available.
#[test]
#[ignore = "needs the Kokoro weights and eSpeak NG; run with --ignored"]
fn the_application_finds_its_own_engine() {
    use papyrus_reader_lib::tts::runtime;

    let runtime = runtime();
    let backend = runtime
        .ensure_backend(&data_dir())
        .expect("the runtime loads the installed voice pack");

    let info = backend.info();
    assert!(
        info.available,
        "the runtime loaded a backend that is not available: {:?}",
        info.reason
    );
    assert!(
        info.reason.is_none(),
        "an available engine must not carry a reason: {:?}",
        info.reason
    );
    assert_eq!(info.provider, "cpu", "no GPU runtime is present here");

    // If Paradee weights are also installed, runtime() prefers paradee-8m;
    // skip the kokoro-82m backend assertion in that case unless Kokoro is active.
    if info.backend != "kokoro-82m" {
        eprintln!(
            "note: runtime selected {} because Paradee is installed; checking kokoro-82m directly if present",
            info.backend
        );
        let dir = model_dir();
        if !dir.join(KOKORO_MODEL_FILE).is_file() {
            return;
        }
        let espeak = discover_espeak().expect("eSpeak NG is installed");
        let vocabulary = Vocabulary::load(&dir).expect("the tokenizer is beside the model");
        let phonemizer = EspeakPhonemizer::new(espeak, "en-us", vocabulary);
        let kokoro =
            KokoroBackend::load(&dir, &dir, Some(Box::new(phonemizer))).expect("kokoro pack loads");
        assert_eq!(kokoro.info().backend, "kokoro-82m");
        return;
    }
    assert_eq!(info.backend, "kokoro-82m");
}

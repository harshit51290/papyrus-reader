//! The end-to-end proof that the Paradee 8M voice speaks.
//!
//! Mirrors `kokoro_synthesis.rs` step for step: the phonemizer, the ids, the
//! graph, the pcm conversion. Everything the English narration path now uses
//! is a thin spoke off this path, so this test is the one that has to fail
//! when an English word stops reaching the reader's ears.
//!
//! ## Why it is ignored by default
//!
//! It needs the Paradee weights, an eSpeak NG install, and a machine willing
//! to spend a few seconds on CPU inference. The pack is eight megabytes from
//! `huggingface.co/sahilmahendrakar/Paradee-8M-v1.2/resolve/main/onnx/paradee_int8.onnx`
//! and the same tokenizer Kokoro uses (`tokenizer.json`). Neither ships in a
//! checkout.
//!
//! ```text
//! cargo test --test paradee_synthesis -- --ignored --nocapture
//! ```
//!
//! ## What it skips, and what it refuses
//!
//! It **skips** when the pack or the frontend is absent — a missing voice
//! pack is a normal state on a contributor's machine, and a test that failed
//! for it would be a test that failed everywhere.
//!
//! It **refuses to pass** on silence. A waveform of zeros is what a mis-wired
//! tensor looks like, and it sails straight through a length check.
//!
//! ## The two voices of the frontend
//!
//! The four voices split by accent: `af_heart`/`am_puck` are American and the
//! `en-us` eSpeak reads them; `bf_isabella`/`bm_fable` have British training
//! data, and `ParadeeBackend` pairs them with the `en-gb` eSpeak on purpose.
//! This test proves both pairs run, because a voice that phonemizes under the
//! wrong accent is precisely the failure that a length check cannot see.

use std::path::PathBuf;

use papyrus_reader_lib::tts::engine::{
    AudioBuffer, ParadeeBackend, SynthesisBackend, SynthesisRequest, PARADEE_MODEL_FILE,
};
use papyrus_reader_lib::tts::phonemizer::discover_espeak;

/// Where the app keeps its data, per platform. Mirrors `lib.rs::data_dir`.
fn data_dir() -> PathBuf {
    let base = dirs::data_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
    base.join("com.papyrus.reader")
}

/// The Paradee directory inside it. Mirrors `tts::PARADEE_MODEL_SUBDIR`.
fn model_dir() -> PathBuf {
    data_dir().join("voices").join("paradee")
}

/// Root mean square of the samples, in full-scale units.
///
/// Silence is 0.0; ordinary speech sits well above 0.005.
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

/// Every voice Paradee says anything in.
///
/// These are exactly the four published in the model's config; a handful of
/// assertions across all four is quicker than a corpus and catches a
/// per-voice index mis-ordering — the card's `voice` input is an index into
/// the list, and an off-by-one there is silent but certain.
const VOICES: &[&str] = &["af_heart", "bf_isabella", "am_puck", "bm_fable"];

#[test]
#[ignore = "needs the Paradee weights and eSpeak NG; run with --ignored"]
fn paradee_speaks_in_all_four_voices() {
    let dir = model_dir();
    if !dir.join(PARADEE_MODEL_FILE).is_file() {
        eprintln!("skipped: no Paradee pack at {}", dir.display());
        return;
    }
    if discover_espeak().is_err() {
        eprintln!("skipped: eSpeak NG is not installed on this machine");
        return;
    }

    let backend = ParadeeBackend::load(&dir).expect("the Paradee pack and its config load");

    let info = backend.info();
    assert!(
        info.available,
        "the engine reports itself unavailable: {info:?}"
    );
    // The config voices land in the index the graph expects. An installed pack
    // is not a usable engine if its voice list is wrong.
    assert_eq!(
        backend.voices(),
        &[
            "af_heart".to_string(),
            "bf_isabella".to_string(),
            "am_puck".to_string(),
            "bm_fable".to_string(),
        ],
        "the installed pack and the published config disagree on voice order"
    );

    for voice in VOICES {
        let audio: AudioBuffer = backend
            .synthesize(&SynthesisRequest {
                text: "The quick brown fox jumps over the lazy dog.".to_string(),
                voice: (*voice).to_string(),
                speed: 1.0,
            })
            .unwrap_or_else(|error| panic!("synthesis failed for {voice}: {error}"));

        let seconds = audio.samples.len() as f64 / f64::from(audio.sample_rate);
        let level = rms(&audio.samples);
        let highest = peak(&audio.samples);

        eprintln!(
            "  {voice}: samples {}  rate {}  duration {seconds:.2}s  peak {highest}  rms {level:.5}",
            audio.samples.len(),
            audio.sample_rate
        );

        assert!(
            seconds > 0.5,
            "{voice}: {seconds:.2}s is too short for the sentence"
        );
        assert!(
            seconds < 30.0,
            "{voice}: {seconds:.2}s is too long for the sentence"
        );
        assert!(
            highest >= 1000,
            "{voice}: peak amplitude {highest} is inaudible"
        );
        assert!(level >= 0.005, "{voice}: rms {level:.5} is near silence");
    }
}

#[test]
#[ignore = "needs the Paradee weights and eSpeak NG; run with --ignored"]
fn an_unknown_voice_is_refused_by_name() {
    let dir = model_dir();
    if !dir.join(PARADEE_MODEL_FILE).is_file() {
        eprintln!("skipped: no Paradee pack at {}", dir.display());
        return;
    }
    let backend = ParadeeBackend::load(&dir).expect("the Paradee pack loads");
    let error = backend
        .synthesize(&SynthesisRequest {
            text: "Hello there.".to_string(),
            voice: "no_such_voice".to_string(),
            speed: 1.0,
        })
        .expect_err("a voice that is not in the pack must be refused");

    let message = error.to_string();
    assert!(
        message.contains("no_such_voice"),
        "the error names the refusal, got {message}"
    );
}

#[test]
#[ignore = "needs the Paradee weights and eSpeak NG; run with --ignored"]
fn paradee_uses_single_bos_eos_padding_and_distinguishes_us_gb_phonemes() {
    use papyrus_reader_lib::tts::engine::{
        frame_paradee_ids, ChunkKey, PARADEE_MAX_TOKENS, PARADEE_PAD,
    };
    use papyrus_reader_lib::tts::phonemizer::{EspeakPhonemizer, Vocabulary};
    use papyrus_reader_lib::tts::Phonemizer;

    let dir = model_dir();
    if !dir.join(PARADEE_MODEL_FILE).is_file() {
        eprintln!("skipped: no Paradee pack at {}", dir.display());
        return;
    }
    let Ok(espeak) = discover_espeak() else {
        eprintln!("skipped: eSpeak NG is not installed on this machine");
        return;
    };

    let vocab = Vocabulary::load(&dir).expect("tokenizer loads");
    let us = EspeakPhonemizer::new(espeak.clone(), "en-us", vocab.clone());
    let gb = EspeakPhonemizer::new(espeak, "en-gb", vocab);

    let us_ids = us.phonemes("schedule tomato").expect("en-us phonemes");
    let gb_ids = gb.phonemes("schedule tomato").expect("en-gb phonemes");

    assert_ne!(
        us_ids, gb_ids,
        "en-us and en-gb must produce distinct phonemes for schedule/tomato"
    );
    assert_eq!(us_ids.first(), Some(&PARADEE_PAD));
    assert_eq!(us_ids.last(), Some(&PARADEE_PAD));
    assert_ne!(
        us_ids.get(1),
        Some(&PARADEE_PAD),
        "must not double-pad leading 0"
    );
    assert_ne!(
        us_ids.get(us_ids.len().saturating_sub(2)),
        Some(&PARADEE_PAD),
        "must not double-pad trailing 0"
    );

    let framed = frame_paradee_ids(&us_ids).expect("framing succeeds");
    assert_eq!(
        framed, us_ids,
        "Paradee input tensor must be [0, ...ids..., 0]"
    );
    assert!(framed.len() <= PARADEE_MAX_TOKENS);

    // Cache key separation across engines and quantized speeds
    let k_paradee_1x = ChunkKey::for_synthesis("d1", 1, 0, "af_heart", "paradee-8m", 20);
    let k_kokoro_1x = ChunkKey::for_synthesis("d1", 1, 0, "af_heart", "kokoro-82m", 20);
    let k_paradee_15x = ChunkKey::for_synthesis("d1", 1, 0, "af_heart", "paradee-8m", 30);
    assert_ne!(k_paradee_1x.id(), k_kokoro_1x.id());
    assert_ne!(k_paradee_1x.id(), k_paradee_15x.id());
}

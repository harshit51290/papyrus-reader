//! A throwaway end-to-end proof that Kokoro actually speaks.
//!
//! This exists because every other check in the narration stack is structural:
//! segmentation produces spans, the phonemizer produces ids, the cache evicts,
//! the session advances. None of that proves a human would hear words. This
//! downloads the real weights, runs the real eSpeak frontend, runs the real ONNX
//! graph, writes a WAV, and measures the result so "it produced audio" cannot be
//! confused with "it produced speech".
//!
//! Not a test. It needs a network, 92 MB of weights and a real ONNX session, so
//! it is a manual harness:
//!
//! ```text
//! cargo run --example kokoro_speak -- "The quick brown fox jumps over the lazy dog."
//! ```
//!
//! It refuses to report success unless the output is audibly non-silent: a
//! waveform of all zeros is what a mis-wired tensor looks like, and it would
//! otherwise pass a length check.

use std::fs;
use std::path::{Path, PathBuf};

use papyrus_reader_lib::tts::engine::{
    AudioBuffer, KokoroBackend, SynthesisBackend, SynthesisRequest, KOKORO_MODEL_FILE,
};
use papyrus_reader_lib::tts::phonemizer::{discover_espeak, EspeakPhonemizer, Vocabulary};
use papyrus_reader_lib::tts::Phonemizer;

const BASE: &str = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main";
/// The 8-bit quantisation: 92 MB, and the variant the manifest recommends for CPU.
const MODEL: &str = "onnx/model_quantized.onnx";
const VOICE: &str = "voices/af_heart.bin";
const SPEAKER: &str = "af_heart";
const TOKENIZER: &str = "tokenizer.json";

fn cache_dir() -> PathBuf {
    let dir = std::env::temp_dir().join("papyrus-kokoro-proof");
    fs::create_dir_all(&dir).expect("cache dir");
    dir
}

/// Downloads once, then reuses. `ureq` is already a dependency for the voice
/// manager, so this adds nothing.
fn fetch(relative: &str, into: &Path) {
    let target = into.join(relative.rsplit('/').next().unwrap());
    if target.exists() && fs::metadata(&target).map(|m| m.len() > 0).unwrap_or(false) {
        println!(
            "  cached  {}",
            target.file_name().unwrap().to_string_lossy()
        );
        return;
    }
    println!("  fetch   {}", relative);
    let body = ureq::get(&format!("{BASE}/{relative}"))
        .call()
        .unwrap_or_else(|e| panic!("GET {relative}: {e}"))
        .into_body();
    let mut reader = body.into_reader();
    let partial = target.with_extension("part");
    let mut file = fs::File::create(&partial).expect("partial file");
    std::io::copy(&mut reader, &mut file).expect("download body");
    drop(file);
    fs::rename(&partial, &target).expect("rename into place");
}

fn write_wav(path: &Path, audio: &AudioBuffer) {
    let samples = &audio.samples;
    let channels = audio.channels;
    let rate = audio.sample_rate;
    let bytes = (samples.len() * 2) as u32;
    let header = 44u32;

    let mut out = Vec::with_capacity((header + bytes) as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + bytes).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * channels as u32 * 2).to_le_bytes());
    out.extend_from_slice(&(channels * 2).to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&bytes.to_le_bytes());
    for s in samples {
        out.extend_from_slice(&s.to_le_bytes());
    }
    fs::write(path, out).expect("write wav");
}

/// Root mean square, in full-scale units. Silence is 0.0; ordinary speech sits
/// well above 0.01.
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

fn main() {
    let text = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "The quick brown fox jumps over the lazy dog.".to_string());

    let dir = cache_dir();
    println!("weights -> {}", dir.display());
    fs::create_dir_all(dir.join("voices")).expect("voice dir");

    fetch(MODEL, &dir);
    fetch(TOKENIZER, &dir);
    fetch(VOICE, &dir.join("voices"));

    // Upstream publishes voices as `.bin`; the loader reads `.f32`. The
    // installer performs that rename, and this harness downloads straight to
    // disk, so it has to do the same or the voice pack silently loads as an
    // empty map and synthesis reports it as missing.
    let voice_bin = dir.join("voices").join(format!("{SPEAKER}.bin"));
    let voice_f32 = dir.join("voices").join(format!("{SPEAKER}.f32"));
    if voice_bin.exists() && !voice_f32.exists() {
        fs::copy(&voice_bin, &voice_f32).expect("place the voice under the name the loader reads");
    }

    // The loader looks for one fixed filename, so the quantised download is
    // placed under that name rather than the repository's.
    let named = dir.join(KOKORO_MODEL_FILE);
    let downloaded = dir.join("model_quantized.onnx");
    if !named.exists() && downloaded.exists() {
        fs::copy(&downloaded, &named).expect("copy into the name the loader expects");
    }

    let espeak = discover_espeak().expect("eSpeak NG must be installed");
    println!("espeak   -> {}", espeak.display());

    let vocab = Vocabulary::load(&dir).expect("tokenizer must load");
    println!("vocab    -> {} tokens", vocab.len());

    let phonemizer = EspeakPhonemizer::new(espeak, "en-us", vocab);
    let ids = phonemizer.phonemes(&text).expect("phonemize");
    println!("phonemes -> {} ids for {text:?}", ids.len());

    println!("loading the ONNX session (CPU)...");
    let backend = KokoroBackend::load(&dir, &dir.join("voices"), Some(Box::new(phonemizer)))
        .expect("the model must load");

    let info = backend.info();
    println!(
        "engine   -> available={} provider={}",
        info.available, info.provider
    );

    println!("synthesising...");
    let started = std::time::Instant::now();
    let audio = backend
        .synthesize(&SynthesisRequest {
            text: text.clone(),
            voice: SPEAKER.to_string(),
            speed: 1.0,
        })
        .expect("synthesis must succeed");
    let elapsed = started.elapsed();

    let wav = dir.join("kokoro-proof.wav");
    write_wav(&wav, &audio);

    let seconds = audio.samples.len() as f64 / audio.sample_rate as f64 / audio.channels as f64;
    let level = rms(&audio.samples);
    let peak = audio
        .samples
        .iter()
        .map(|s| (*s as i32).abs())
        .max()
        .unwrap_or(0);

    println!();
    println!("  samples   {}", audio.samples.len());
    println!(
        "  rate      {} Hz, {} ch",
        audio.sample_rate, audio.channels
    );
    println!("  duration  {seconds:.2} s");
    println!("  peak      {peak}");
    println!("  rms       {level:.5}");
    let wall = elapsed.as_secs_f64();
    println!(
        "  took      {wall:.2} s (real time factor {:.2})",
        seconds / wall
    );
    println!("  wav       {}", wav.display());
    println!();

    // The point of the harness. Length alone would pass on a tensor of zeros.
    if peak < 1000 {
        eprintln!("FAIL: peak amplitude {peak} is inaudible. This is not speech.");
        std::process::exit(1);
    }
    if level < 0.005 {
        eprintln!("FAIL: rms {level:.5} is near silence. This is not speech.");
        std::process::exit(1);
    }
    println!("PASS: non-silent audio of plausible length. Listen to the wav.");
}

# Read-aloud: what is proven, and how to prove it again

Narration is the feature with the longest history of _looking_ finished and
_behaving_ wrongly. This file records what is actually verified on this
machine, the bug that was hiding behind it, and the commands that reproduce
the proof.

## The short version

**Read-aloud works.** The whole chain — eSpeak NG to phonemes, phoneme ids to
the Kokoro graph, the graph to PCM, the PCM to a WAV file — runs on the CPU of
an ordinary machine, and the output is speech.

It did not work until this was checked. The synthesis code had never been run
against the real weights, and it was wrong in the one place that only the real
weights could expose.

## The bug

Kokoro's ONNX graph declares three inputs:

| Input       | Shape      | Meaning                  |
| ----------- | ---------- | ------------------------ |
| `input_ids` | `[1, N]`   | the phoneme ids, framed  |
| `style`     | `[1, 256]` | the voice's style vector |
| `speed`     | `[1]`      | the rate multiplier      |

and one output, `waveform` of shape `[1, T]`.

A published voice pack is a **510 × 256** float32 matrix — 130,560 samples,
522,240 bytes. The code handed the whole pack to the graph as `style`:

```rust
let style_vector = ort::value::Tensor::from_array(([1i64, style_len], style.clone()))
```

and the graph said:

```text
Got invalid dimensions for input: style for the following indices
 index: 1 Got: 130560
Expected: 256
```

The fix is the pack's **first 256 samples** — row 0, the default style. The
reference implementation agrees: the PyTorch model takes `ref_s[0:1]`, and the
ONNX port takes `voice[style_id]` with `style_id` defaulting to `0`.

```rust
pub const KOKORO_STYLE_DIM: usize = 256;
pub const KOKORO_STYLE_VARIANTS: usize = 510;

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
```

**Why no unit test caught it.** Every test of the synthesis path used the
deterministic fake backend, which returns a 440 Hz tone. The bug was in the
_shape of the tensor handed to the real graph_, and the fake never looks at a
tensor. The regression is now pinned by four tests in `engine.rs` that assert
the style is the first row and **not** the whole pack.

## The proof

### 1. Install the voice pack

```bash
npm run kokoro:install
```

That downloads the 8-bit CPU quantisation (92 MB) and one voice, verifies
every byte against the SHA-256 digests in `src-tauri/assets/kokoro-manifest.json`,
and writes them where the engine looks:

```text
%APPDATA%\com.papyrus.reader\voices\kokoro\
  kokoro.onnx          the weights
  tokenizer.json        the phoneme vocabulary
  config.json
  tokenizer_config.json
  af_heart.f32          one voice, keyed by its stem
```

The script is resumable, and a file that fails its digest is deleted rather
than left where the next run would skip it.

### 2. Check the graph's real input names

```bash
cd src-tauri && cargo run --example onnx_inputs -- \
  "$APPDATA/com.papyrus.reader/voices/kokoro/kokoro.onnx"
```

This prints the model's actual declared inputs and outputs. The names above
come from it, not from documentation.

### 3. Synthesise a sentence and prove it is speech

```bash
cd src-tauri && cargo run --example kokoro_speak -- \
  "The quick brown fox jumps over the lazy dog."
```

On this machine, after the fix:

```text
espeak   -> C:\Program Files\eSpeak NG\espeak-ng.exe
vocab    -> 114 tokens
phonemes -> 54 ids for "The quick brown fox jumps over the lazy dog."
engine   -> available=true provider=cpu

  samples   63000
  rate      24000 Hz, 1 ch
  duration  2.62 s
  peak      23921
  rms       0.04613
  took      2.00 s (real time factor 1.31)
```

**1.31× real time on the CPU.** A 583-page book narrated at that rate is a
long evening, and the model is 82 million parameters.

### 4. Prove it is speech and not just noise

Length and amplitude are not enough: a mis-wired tensor, a constant tone and
white noise all pass "is it audible".

```bash
npm run speech:analyse -- "$TEMP/papyrus-kokoro-proof/kokoro-proof.wav"
```

```text
  duration    2.63 s
  rms         0.04613
  peak        0.7300

  envelope modulation
    7.14 Hz  (a plausible envelope rate)
    the syllable rate is probably about 3.57 Hz - the envelope is pulsing twice per syllable

  band energy
    0-300 Hz           0.1%
    300-3400 Hz      77.2%  ##############################################
    3400-8000 Hz     17.6%  ###########
    8000-12000 Hz     5.1%  ###

  pitch
    205.1 Hz  (confidence 0.97)
```

Each of those is a property of speech and not of the alternatives:

- **77% of the energy in 300–3400 Hz.** White noise is flat across the band; a
  tone is a spike in one band. Speech concentrates in the formant band and
  rolls off steeply above it, which is exactly what these numbers show.
- **Pitch of 205 Hz at 0.97 confidence.** `af_heart` is a female American
  English voice, and 205 Hz is a female fundamental. A tone has no varying
  pitch; noise has no pitch at all.
- **3.57 syllables a second.** Nine syllables in 2.63 seconds. The envelope's
  dominant peak is twice that, because a stressed syllable pulses twice.

## The standing test

`src-tauri/tests/kokoro_synthesis.rs` is the one-shot example turned into a
check. It is `#[ignore]`d because it needs the weights and eSpeak, and it
**skips** rather than fails when they are absent — a missing voice pack is a
normal state, not a defect. It **refuses to pass on silence**, which is the
failure the bug above would have produced had it been a few decibels quieter.

```bash
cd src-tauri && cargo test --test kokoro_synthesis -- --ignored --nocapture
```

## Paradee 8M v1.2 verification (28 December 2026)

Installed via `npm run paradee:install` (pinned to revision
`ed2934d4df8a4fd891e29584c5e1104649409765` of `sahilmahendrakar/Paradee-8M-v1.2`,
SHA-256 verified against `src-tauri/assets/paradee-manifest.json`):

- `config.json` (1,827 bytes)
- `tokenizer.json` (3,497 bytes)
- `paradee_int8.onnx` (8,462,119 bytes)

```bash
cargo test --manifest-path src-tauri/Cargo.toml --test paradee_synthesis -- --ignored --nocapture
```

Measured on Linux Ubuntu 24.04 with `espeak-ng 1.51` (`en-us` and `en-gb`, CPU only, 3/3 passed in 2.61 s):

| Voice         | Accent  | Samples | Rate     | Duration | Peak   | RMS     |
| ------------- | ------- | ------- | -------- | -------- | ------ | ------- |
| `af_heart`    | `en-us` | 87,600  | 24000 Hz | 3.65 s   | 15,259 | 0.05051 |
| `bf_isabella` | `en-gb` | 85,800  | 24000 Hz | 3.58 s   | 15,578 | 0.08168 |
| `am_puck`     | `en-us` | 91,800  | 24000 Hz | 3.83 s   | 23,923 | 0.08319 |
| `bm_fable`    | `en-gb` | 85,800  | 24000 Hz | 3.58 s   | 14,719 | 0.04283 |

Also verified by unit tests:
- Single BOS/EOS framing (`[0, ...ids..., 0]`, no double zero-padding).
- Distinct `en-us` vs `en-gb` phoneme streams.
- Unknown voice ids refused by name.
- Engine + speed scoped cache keys (`<doc>:<page>:<utt>:<voice>:<engine>:<speed_step>`).
- Unit-speed synthesis with `rodio` rate control and retired-chunk duration subtraction in `advance_past`.
- Live pronunciation rules applied in `NarrationSession::fill()`.

## What is still not proven

- **The GPU arms.** The `cuda`, `directml` and `coreml` Cargo features compile
  and are wired into the provider list, but no machine here has those
  runtimes. `selected_provider()` reports what actually took the graph rather
  than what was requested, so a fallback cannot be misreported.
- **The mobile platforms.** eSpeak NG is a desktop dependency. On Android and
  iOS the phonemizer reports _that_ by name rather than failing with "file not
  found" on a path that could never exist.
- **The audio device.** `rodio` opens the output device and the playback
  driver is wired, but a container with no sound card cannot prove playback.
  The synthesis, the caching, the queue and the sentence mapping are all
  proven; the speaker is not.
- **Kokoro 82M live run on this Linux VM.** Only Paradee 8M v1.2 weights were
  installed in this environment; `tests/kokoro_synthesis.rs` remains ignored
  unless Kokoro weights are installed with `npm run kokoro:install`.

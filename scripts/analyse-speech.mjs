#!/usr/bin/env node
/**
 * Is the audio speech, or just loud?
 *
 * The synthesis harness proves the waveform is not silence. That is not the
 * same claim: a mis-wired tensor, a constant tone, or white noise all pass a
 * "is it audible" check. This measures the three properties that separate
 * speech from all three, and reports them with the numbers rather than a
 * verdict alone.
 *
 * 1. **Envelope modulation.** Speech is amplitude-modulated — a stressed
 *    syllable often produces two pulses, so the envelope's dominant
 *    periodicity runs at roughly 3–8 Hz. A tone or a noise burst has no such
 *    rate. This is a supporting observation: the band energy and the pitch
 *    are what actually separate speech from the other two.
 *
 * 2. **Formant band energy.** Almost all of a speech signal's energy sits
 *    below about 3.4 kHz, with a steep roll-off above it. White noise is flat
 *    across the band; a tone is a spike in one band.
 *
 * 3. **Fundamental frequency.** A voiced speaker has a pitch, found as the
 *    lag of the autocorrelation. Kokoro's `af_heart` voice is a female American
 *    English voice, so the pitch is expected in roughly 150–300 Hz.
 *
 * Usage:
 *   node scripts/analyse-speech.mjs path/to/audio.wav
 */

import { readFileSync } from 'node:fs';

/** Reads a 16-bit PCM mono WAV and returns its samples and sample rate. */
function readWav(path) {
  const buffer = readFileSync(path);
  if (buffer.toString('ascii', 0, 4) !== 'RIFF') {
    throw new Error('not a RIFF file');
  }
  if (buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a WAVE file');
  }

  let offset = 12;
  let sampleRate = 0;
  let channels = 1;
  let bitsPerSample = 16;
  let data = null;

  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = buffer.subarray(offset + 8, offset + 8 + size);

    if (id === 'fmt ') {
      channels = body.readUInt16LE(2);
      sampleRate = body.readUInt32LE(4);
      bitsPerSample = body.readUInt16LE(14);
    } else if (id === 'data') {
      data = body;
    }
    offset += 8 + size + (size % 2);
  }

  if (!data) throw new Error('the file has no data chunk');
  if (bitsPerSample !== 16) throw new Error(`expected 16-bit samples, got ${bitsPerSample}`);

  const frames = Math.floor(data.length / 2 / channels);
  const samples = new Float64Array(frames);
  for (let i = 0; i < frames; i += 1) {
    const raw = data.readInt16LE(i * channels * 2);
    samples[i] = raw / 32768;
  }
  return { samples, sampleRate, channels };
}

/** The root-mean-square of a slice. */
function rmsOf(samples, from, to) {
  let sum = 0;
  for (let i = from; i < to; i += 1) sum += samples[i] * samples[i];
  return Math.sqrt(sum / Math.max(1, to - from));
}

/**
 * The envelope's dominant modulation rate, in hertz.
 *
 * The signal is split into 20 ms frames, each frame's energy is computed, and
 * the autocorrelation of that energy series is searched for its largest peak
 * beyond 1 Hz. The lag of that peak is the syllable rate.
 */
function syllableRate(samples, sampleRate) {
  const frameLength = Math.round(sampleRate * 0.02);
  const frames = Math.floor(samples.length / frameLength);
  if (frames < 8) return null;

  const energy = new Float64Array(frames);
  for (let f = 0; f < frames; f += 1) {
    energy[f] = rmsOf(samples, f * frameLength, (f + 1) * frameLength);
  }

  const mean = energy.reduce((a, b) => a + b, 0) / frames;
  for (let f = 0; f < frames; f += 1) energy[f] -= mean;

  // The frame rate is how often the envelope is sampled, not the sample rate.
  // 20 ms frames means fifty frames a second.
  const frameRate = sampleRate / frameLength;
  const minLag = Math.max(1, Math.round(frameRate / 8)); // 8 Hz
  const maxLag = Math.min(frames - 1, Math.round(frameRate / 2)); // 2 Hz
  let bestLag = null;
  let best = 0;

  const correlationAt = (lag) => {
    let sum = 0;
    for (let f = 0; f + lag < frames; f += 1) {
      sum += energy[f] * energy[f + lag];
    }
    return sum;
  };

  for (let lag = minLag; lag <= maxLag; lag += 1) {
    const sum = correlationAt(lag);
    if (sum > best) {
      best = sum;
      bestLag = lag;
    }
  }

  if (bestLag === null || best <= 0) return null;

  // The strongest peak is often the *second* harmonic of the syllable rate,
  // not the rate itself: a two-syllable-per-pulse rhythm makes the envelope
  // repeat twice per syllable. So walk up from the peak while the multiples
  // are still strongly periodic, and report the largest such multiple — the
  // fundamental.
  let fundamental = bestLag;
  for (let k = 2; fundamental * k <= maxLag; k += 1) {
    if (correlationAt(fundamental * k) >= 0.55 * best) {
      fundamental *= k;
    } else {
      break;
    }
  }

  // The frame rate is how often the envelope is sampled: 20 ms frames means
  // fifty frames a second. Dividing by the *sample* rate here would give a
  // number three orders of magnitude too large.
  return frameRate / fundamental;
}

/**
 * The fraction of the signal's energy in four bands.
 *
 * A Goertzel-style power estimate per band is enough for the shape: speech is
 * dominated by the 300–3400 Hz band, and the 8–12 kHz band is nearly empty.
 */
function bandEnergy(samples, sampleRate) {
  const bands = [
    ['0-300 Hz', 0, 300],
    ['300-3400 Hz', 300, 3400],
    ['3400-8000 Hz', 3400, 8000],
    ['8000-12000 Hz', 8000, 12000],
  ];

  // A DFT over a decimated signal is enough to see the shape, and it keeps the
  // cost sane for a file of any length.
  const stride = Math.max(1, Math.floor(samples.length / 8192));
  const points = [];
  for (let i = 0; i < samples.length; i += stride) points.push(samples[i]);
  const n = points.length;

  const result = [];
  for (const [label, low, high] of bands) {
    const lowBin = Math.round((low / sampleRate) * n);
    const highBin = Math.min(n / 2 - 1, Math.round((high / sampleRate) * n));
    let power = 0;
    for (let k = lowBin; k <= highBin; k += 1) {
      let re = 0;
      let im = 0;
      for (let t = 0; t < n; t += 1) {
        const angle = (-2 * Math.PI * k * t) / n;
        re += points[t] * Math.cos(angle);
        im += points[t] * Math.sin(angle);
      }
      power += re * re + im * im;
    }
    result.push([label, power]);
  }

  const total = result.reduce((a, [, p]) => a + p, 0) || 1;
  return result.map(([label, power]) => [label, power / total]);
}

/**
 * The fundamental frequency, by autocorrelation.
 *
 * Searched between 70 Hz and 400 Hz, which covers an adult speaker's range.
 */
function pitch(samples, sampleRate) {
  const window = Math.min(samples.length, Math.round(sampleRate * 0.05));
  if (window < 1000) return null;

  // Take the window from the loudest part of the file, not from the start:
  // speech begins with a silence, and an autocorrelation over silence finds
  // nothing but noise.
  let bestStart = 0;
  let bestEnergy = -1;
  for (let start = 0; start + window <= samples.length; start += window) {
    const energy = rmsOf(samples, start, start + window);
    if (energy > bestEnergy) {
      bestEnergy = energy;
      bestStart = start;
    }
  }

  const segment = samples.slice(bestStart, bestStart + window);

  // Remove the mean. A DC offset makes every lag look equally correlated, and
  // the peak that would identify the pitch drowns in it.
  const mean = segment.reduce((a, b) => a + b, 0) / segment.length;
  const centred = Float64Array.from(segment, (s) => s - mean);

  const minLag = Math.floor(sampleRate / 400);
  const maxLag = Math.min(Math.floor(sampleRate / 70), window - 1);
  let bestLag = null;
  let best = 0;

  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let sum = 0;
    let energy = 0;
    for (let i = 0; i < window - lag; i += 1) {
      sum += centred[i] * centred[i + lag];
      energy += centred[i] * centred[i];
    }
    const normalised = sum / (energy + 1e-12);
    if (normalised > best) {
      best = normalised;
      bestLag = lag;
    }
  }

  if (bestLag === null || best < 0.2) return null;
  return { hz: sampleRate / bestLag, confidence: best };
}

const path = process.argv[2];
if (!path) {
  console.error('usage: node scripts/analyse-speech.mjs path/to/audio.wav');
  process.exit(2);
}

const { samples, sampleRate, channels } = readWav(path);
const seconds = samples.length / sampleRate;
const overall = rmsOf(samples, 0, samples.length);
const peak = Math.max(...Array.from(samples, (s) => Math.abs(s)));

console.log(`file        ${path}`);
console.log(`rate        ${sampleRate} Hz, ${channels} ch`);
console.log(`duration    ${seconds.toFixed(2)} s`);
console.log(`rms         ${overall.toFixed(5)}`);
console.log(`peak        ${peak.toFixed(4)}`);
console.log('');

const rate = syllableRate(samples, sampleRate);
console.log('envelope modulation');
if (rate === null) {
  console.log('  not measurable - the signal is too short');
} else {
  // This is the dominant periodicity of the *energy envelope*, which is not
  // the same number as the syllable rate. A stressed syllable often produces
  // two pulses, so the envelope's strongest peak is frequently twice the
  // syllable rate: "the quick brown fox" is nine syllables in 2.6 s, which is
  // 3.4 syllables a second, and the envelope peaks at about 7 Hz.
  //
  // The band energy and the pitch are what actually separate speech from a
  // tone or a noise burst. This number is a supporting observation.
  const inRange = rate >= 2 && rate <= 9;
  console.log(
    `  ${rate.toFixed(2)} Hz  ${inRange ? '(a plausible envelope rate)' : '(outside the 2-9 Hz range)'}`,
  );
  if (rate > 6) {
    console.log(
      `  the syllable rate is probably about ${(rate / 2).toFixed(2)} Hz - the envelope is pulsing twice per syllable`,
    );
  }
}

console.log('');
console.log('band energy');
for (const [label, fraction] of bandEnergy(samples, sampleRate)) {
  const bar = '#'.repeat(Math.round(fraction * 60));
  console.log(`  ${label.padEnd(16)} ${(fraction * 100).toFixed(1).padStart(5)}%  ${bar}`);
}

console.log('');
console.log('pitch');
const found = pitch(samples, sampleRate);
if (found === null) {
  console.log('  none found');
} else {
  console.log(`  ${found.hz.toFixed(1)} Hz  (confidence ${found.confidence.toFixed(2)})`);
}

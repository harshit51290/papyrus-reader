#!/usr/bin/env node
/**
 * Install a Kokoro voice pack, for development and for a machine that has no
 * in-app downloader.
 *
 * The app has its own downloader (`src-tauri/src/tts/model_store.rs`). This
 * script exists because the downloader needs a running app, and a developer
 * verifying the synthesis path needs the weights on disk without one.
 *
 * ## The layout it writes
 *
 * The engine reads exactly one directory. `NarrationRuntime::ensure_backend`
 * passes the same path as both the model directory and the voice directory,
 * and `engine::KokoroBackend::load` opens `kokoro.onnx` inside it while
 * `load_voice_packs` reads every `*.f32` beside it. So the pack is flat:
 *
 * ```text
 * <data dir>/voices/kokoro/
 *   kokoro.onnx          the weights
 *   tokenizer.json        the phoneme vocabulary
 *   config.json
 *   tokenizer_config.json
 *   af_heart.f32          one voice, keyed by its stem
 * ```
 *
 * ## The rules it follows
 *
 * - **Every byte is verified.** The manifest carries a SHA-256 for every
 *   artifact, and a file that does not match is deleted rather than left where
 *   the next run would skip it. A corrupt model is a crash on the first
 *   sentence; a missing one is a clear message.
 * - **It is idempotent.** A file that is already present and already correct is
 *   left alone and the download is skipped.
 * - **It is resumable.** A partial file is kept between runs.
 *
 * Usage:
 *   node scripts/install-kokoro-pack.mjs                      # q8 model + af_heart
 *   node scripts/install-kokoro-pack.mjs --variant fp16       # a different quantisation
 *   node scripts/install-kokoro-pack.mjs --voices af_heart,bf_alice
 *   node scripts/install-kokoro-pack.mjs --dest D:\somewhere  # somewhere else
 */

import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat, readFile, open } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const MANIFEST_PATH = join(ROOT, 'src-tauri', 'assets', 'kokoro-manifest.json');

/** Where the app keeps its data, per platform. Mirrors `lib.rs::data_dir`. */
function defaultDataDir() {
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || process.env.USERPROFILE || process.cwd();
    return join(base, 'com.papyrus.reader');
  }
  if (process.platform === 'darwin') {
    const home = process.env.HOME || process.cwd();
    return join(home, 'Library', 'Application Support', 'com.papyrus.reader');
  }
  const base = process.env.XDG_DATA_HOME || join(process.env.HOME || process.cwd(), '.local', 'share');
  return join(base, 'com.papyrus.reader');
}

/** The engine's model directory, relative to the data directory. */
const MODEL_SUBDIR = 'voices/kokoro';

function parseArgs(argv) {
  const options = { variant: 'q8', voices: ['af_heart'], dest: defaultDataDir() };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--variant') options.variant = argv[++i];
    else if (arg === '--voices') options.voices = argv[++i].split(',').map((v) => v.trim());
    else if (arg === '--dest') options.dest = resolve(argv[++i]);
    else if (arg === '--help' || arg === '-h') options.help = true;
  }
  return options;
}

async function digestOf(path) {
  const hash = createHash('sha256');
  hash.update(await readFile(path));
  return hash.digest('hex');
}

/**
 * Downloads one artifact to `target`, verifying its digest.
 *
 * A partial file is written beside the target and renamed into place only
 * after the digest matches, so the target is never a half-downloaded file.
 *
 * **Resumable.** A partial file left by an interrupted run is continued with a
 * `Range` request rather than fetched again. The 92 MB model is the reason
 * this matters: a slow connection that drops at 80% should not cost 80%
 * again. If the origin ignores the range and sends the whole file, the
 * response status says so and the partial is discarded rather than appended
 * to, because appending would interleave two copies of it.
 */
async function download({ url, size, sha256 }, target) {
  const existing = await stat(target).catch(() => null);
  if (existing && existing.size === size) {
    const actual = await digestOf(target);
    if (actual === sha256) {
      console.log(`  ok       ${target} (already correct)`);
      return 'cached';
    }
    console.log(`  corrupt  ${target} — re-downloading`);
    await rm(target, { force: true });
  }

  const partial = `${target}.part`;
  let have = (await stat(partial).catch(() => null))?.size ?? 0;
  if (have > size) {
    // More bytes than the manifest promises can only be a partial of a
    // different artifact. Keeping it would corrupt the file silently.
    await rm(partial, { force: true });
    have = 0;
  }

  const headers = have > 0 ? { Range: `bytes=${have}-` } : {};
  const response = await fetch(url, { redirect: 'follow', headers });

  if (!response.ok || !response.body) {
    throw new Error(`GET ${url} -> ${response.status}`);
  }

  // 206 means the range was honoured. 200 means the origin sent the whole
  // file, so the partial is discarded rather than appended to.
  const resumed = response.status === 206;
  if (have > 0 && !resumed) {
    await rm(partial, { force: true });
    have = 0;
  }

  const hash = createHash('sha256');
  let received = have;

  if (have > 0) {
    // The digest covers bytes this call never saw, so the prefix is re-hashed
    // from what is on disk. Re-reading is cheaper than shipping a file whose
    // digest was only ever checked in halves.
    hash.update(await readFile(partial));
  }

  const out = createWriteStream(partial, { flags: have > 0 ? 'a' : 'w' });
  const body = Readable.fromWeb(response.body);
  body.on('data', (chunk) => {
    hash.update(chunk);
    received += chunk.length;
  });
  await pipeline(body, out);

  const actual = hash.digest('hex');
  if (received < size) {
    // Leave the partial: the next run resumes from it.
    throw new Error(`${target} is ${received} bytes, the manifest says ${size} (run again to resume)`);
  }
  if (received > size) {
    await rm(partial, { force: true });
    throw new Error(`${target} is ${received} bytes, expected ${size} (discarded)`);
  }
  if (actual !== sha256) {
    await rm(partial, { force: true });
    throw new Error(`${target} did not match its checksum (expected ${sha256}, got ${actual})`);
  }

  await rename(partial, target);
  console.log(`  fetched  ${target} (${size} bytes)`);
  return 'downloaded';
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(
      'Usage: node scripts/install-kokoro-pack.mjs [--variant q8|fp16|fp32|q8f16|q4f16] ' +
        '[--voices id,id] [--dest directory]',
    );
    return;
  }

  const manifest = JSON.parse(await readFile(MANIFEST_PATH, 'utf8'));
  const dir = join(options.dest, MODEL_SUBDIR);
  await mkdir(dir, { recursive: true });

  const variant = manifest.variants.find((v) => v.id === options.variant);
  if (!variant) {
    throw new Error(
      `unknown model variant ${options.variant}; expected one of ${manifest.variants
        .map((v) => v.id)
        .join(', ')}`,
    );
  }

  const base = manifest.model.base.replace(/\/+$/, '');
  const urlFor = (path) =>
    `${base}/${manifest.model.repo}/resolve/${manifest.model.revision}/${path}`;

  console.log(`${manifest.model.name} -> ${dir}`);

  // The support files first. They total under 4 KB, and the tokenizer is the
  // file the phonemizer cannot work without.
  for (const file of manifest.support) {
    await download(
      { url: urlFor(file.path), size: file.size, sha256: file.sha256 },
      join(dir, file.path),
    );
  }

  // The weights. Every variant installs to the same name, because the engine
  // only ever opens one.
  await download(
    { url: urlFor(variant.path), size: variant.size, sha256: variant.sha256 },
    join(dir, 'kokoro.onnx'),
  );

  // The voices. Upstream ships them as `voices/<id>.bin`; the engine reads
  // `<id>.f32` beside the model, keyed by the file stem. The bytes are the
  // same — a float32 array either way — so this is a rename.
  for (const id of options.voices) {
    const voice = manifest.voices.find((v) => v.id === id);
    if (!voice) {
      throw new Error(`unknown voice ${id}`);
    }
    await download(
      { url: urlFor(voice.path), size: voice.size, sha256: voice.sha256 },
      join(dir, `${id}.f32`),
    );
  }

  console.log('');
  console.log('Installed. The app will find the pack on next start.');
  console.log('  model   ', join(dir, 'kokoro.onnx'));
  console.log('  tokenizer', join(dir, 'tokenizer.json'));
  for (const id of options.voices) console.log('  voice   ', join(dir, `${id}.f32`));
  console.log('');
  console.log('Read-aloud also needs eSpeak NG for text -> phonemes.');
}

main().catch((error) => {
  console.error(`install failed: ${error.message}`);
  process.exitCode = 1;
});

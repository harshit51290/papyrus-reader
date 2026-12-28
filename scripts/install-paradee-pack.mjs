#!/usr/bin/env node
/**
 * Install the Paradee 8M v1.2 voice pack (all four voices in one 8.5 MB int8
 * ONNX graph: af_heart, am_puck, bf_isabella, bm_fable).
 *
 * Layout written:
 *   <data dir>/voices/paradee/
 *     paradee_int8.onnx
 *     config.json
 *     tokenizer.json
 *
 * Every artifact is pinned by revision and verified against SHA-256 in
 * `src-tauri/assets/paradee-manifest.json`. Downloads are idempotent and
 * resumable via HTTP Range requests.
 *
 * Usage:
 *   node scripts/install-paradee-pack.mjs
 *   node scripts/install-paradee-pack.mjs --dest /some/dir
 */

import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const MANIFEST_PATH = join(ROOT, 'src-tauri', 'assets', 'paradee-manifest.json');
const MODEL_SUBDIR = 'voices/paradee';

function defaultDataDir() {
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || process.env.USERPROFILE || process.cwd();
    return join(base, 'com.papyrus.reader');
  }
  if (process.platform === 'darwin') {
    const home = process.env.HOME || process.cwd();
    return join(home, 'Library', 'Application Support', 'com.papyrus.reader');
  }
  const base =
    process.env.XDG_DATA_HOME || join(process.env.HOME || process.cwd(), '.local', 'share');
  return join(base, 'com.papyrus.reader');
}

function parseArgs(argv) {
  const options = { dest: defaultDataDir(), help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dest') options.dest = resolve(argv[++i]);
    else if (arg === '--help' || arg === '-h') options.help = true;
  }
  return options;
}

async function digestOf(path) {
  const hash = createHash('sha256');
  hash.update(await readFile(path));
  return hash.digest('hex');
}

async function download({ url, size, sha256 }, target) {
  const existing = await stat(target).catch(() => null);
  if (existing && existing.size === size) {
    const actual = await digestOf(target);
    if (actual === sha256) {
      console.log(`  ok       ${target} (already verified)`);
      return 'cached';
    }
    console.log(`  corrupt  ${target} — re-downloading`);
    await rm(target, { force: true });
  }

  const partial = `${target}.part`;
  let have = (await stat(partial).catch(() => null))?.size ?? 0;
  if (have > size) {
    await rm(partial, { force: true });
    have = 0;
  }

  const headers = have > 0 ? { Range: `bytes=${have}-` } : {};
  const response = await fetch(url, { redirect: 'follow', headers });
  if (!response.ok || !response.body) {
    throw new Error(`GET ${url} -> ${response.status}`);
  }

  const resumed = response.status === 206;
  if (have > 0 && !resumed) {
    await rm(partial, { force: true });
    have = 0;
  }

  const hash = createHash('sha256');
  let received = have;
  if (have > 0) {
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
    throw new Error(`${target} is ${received} bytes, expected ${size} (run again to resume)`);
  }
  if (received > size) {
    await rm(partial, { force: true });
    throw new Error(`${target} is ${received} bytes, expected ${size} (discarded)`);
  }
  if (actual !== sha256) {
    await rm(partial, { force: true });
    throw new Error(`${target} failed SHA-256 verification (expected ${sha256}, got ${actual})`);
  }

  await rename(partial, target);
  console.log(`  fetched  ${target} (${size} bytes)`);
  return 'downloaded';
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log('Usage: node scripts/install-paradee-pack.mjs [--dest directory]');
    return;
  }

  const manifest = JSON.parse(await readFile(MANIFEST_PATH, 'utf8'));
  const dir = join(options.dest, MODEL_SUBDIR);
  await mkdir(dir, { recursive: true });

  const base = manifest.model.base.replace(/\/+$/, '');
  const urlFor = (p) => `${base}/${manifest.model.repo}/resolve/${manifest.model.revision}/${p}`;

  console.log(`${manifest.model.name} -> ${dir}`);
  for (const file of manifest.support) {
    await download(
      { url: urlFor(file.path), size: file.size, sha256: file.sha256 },
      join(dir, file.target),
    );
  }
  const variant = manifest.variants[0];
  await download(
    { url: urlFor(variant.path), size: variant.size, sha256: variant.sha256 },
    join(dir, variant.target),
  );

  console.log('');
  console.log('Installed Paradee 8M v1.2. Voices:');
  for (const v of manifest.voices) {
    console.log(`  ${v.id.padEnd(12)} ${v.name} (${v.accent})`);
  }
  console.log('');
  console.log('Read-aloud also requires espeak-ng with en-us and en-gb voices.');
}

main().catch((error) => {
  console.error(`paradee install failed: ${error.message}`);
  process.exitCode = 1;
});

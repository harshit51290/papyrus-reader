#!/usr/bin/env node
/**
 * Regenerate `src-tauri/assets/kokoro-manifest.json` from the model's own
 * published metadata.
 *
 * The voice roster comes from the model's VOICES.md (language, traits, quality
 * grade, training duration, attribution) and the byte sizes and SHA-256 digests
 * come from the HuggingFace API, which reports the real content hash of every
 * file. VOICES.md only publishes an 8-character prefix, which is far too short to
 * verify a download, so the full digest is taken from the API and the prefix is
 * kept alongside it so a mismatch is diagnosable.
 *
 * Why a script rather than a checked-in blob: 54 voices times five fields is the
 * kind of table that goes stale silently. This is rerunnable, so a new release or
 * a corrected quality grade is a one-command update.
 *
 * Usage: node scripts/make-kokoro-manifest.mjs
 */

import { createHash } from 'node:crypto';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const OUT = resolve(ROOT, 'src-tauri/assets/kokoro-manifest.json');
const VOICES_MD = resolve(ROOT, 'docs/model/KOKORO_VOICES.md');

const HF_REPO = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const VOICES_MD_URL = 'https://huggingface.co/hexgrad/Kokoro-82M/raw/main/VOICES.md';

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  return res.json();
}

async function getText(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  return res.text();
}

/** The three small config files are served inline, so the API has no LFS hash. */
async function inlineDigest(url) {
  const text = await getText(url);
  return {
    size: Buffer.byteLength(text, 'utf8'),
    sha256: createHash('sha256').update(text, 'utf8').digest('hex'),
  };
}

/**
 * Parse the VOICES.md tables.
 *
 * Rows are read by their header column names rather than by position, because
 * the upstream document does not keep the tables to one shape. American and
 * British English carry quality, duration and grade; Japanese and French append a
 * "CC BY" attribution column; Spanish and Brazilian Portuguese drop to just name,
 * traits and checksum. An earlier positional parse silently lost six voices when
 * those short tables appeared.
 */
function parseVoices(markdown) {
  const voices = [];
  let language = null;
  let columns = [];

  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^###\s+(.+?)\s*$/.exec(line);
    if (heading) {
      language = heading[1].trim();
      columns = [];
      continue;
    }
    if (!language || !line.startsWith('|')) continue;

    const cells = line
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length < 2) continue;

    // The `---` separator under a header.
    if (/^-+$/.test(cells[1] ?? '')) continue;

    // A header row names the columns that follow it.
    const first = cells[0].replace(/\*/g, '').trim();
    if (first === 'Name' && cells.length > 2) {
      columns = cells.map((c) => c.replace(/\*/g, '').trim());
      continue;
    }
    if (columns.length === 0) continue;

    const read = (name) => {
      const i = columns.indexOf(name);
      if (i < 0) return '';
      return (cells[i] ?? '').replace(/\*\*/g, '').trim();
    };

    const name = read('Name').replace(/\\_/g, '_').trim();
    if (!/^[a-z]{2}_[a-z]+$/.test(name)) continue;

    const traits = read('Traits')
      .split(/[,;]\s*/)
      .map((t) => t.trim())
      .filter(Boolean);

    voices.push({
      id: name,
      language,
      traits,
      target_quality: read('Target Quality') || null,
      training_duration: read('Training Duration').replace(/_/g, '') || null,
      grade: read('Overall Grade') || null,
      docs_sha_prefix: read('SHA256').replace(/`/g, '') || null,
      attribution: read('CC BY') || null,
    });
  }

  return voices;
}

/**
 * `af_heart` -> American Female "Heart".
 *
 * The prefix is an accent letter plus a gender letter, which is how upstream
 * names them. Deriving the label from it keeps the picker consistent without a
 * second hand-maintained table.
 */
const REGION = {
  a: 'American',
  b: 'British',
  j: 'Japanese',
  z: 'Mandarin',
  e: 'Spanish',
  f: 'French',
  h: 'Hindi',
  i: 'Italian',
  p: 'Brazilian Portuguese',
};

function describe(id) {
  const [prefix, word] = id.split('_');
  const gender = prefix[1] === 'f' ? 'Female' : 'Male';
  const region = REGION[prefix[0]] ?? prefix[0].toUpperCase();
  const title = word.charAt(0).toUpperCase() + word.slice(1);
  return { name: title, region, gender, lang_code: prefix };
}

const MODELS = [
  ['fp32', 'onnx/model.onnx', 'Highest quality. Largest download.'],
  ['fp16', 'onnx/model_fp16.onnx', 'Near-fp32 quality at half the size.'],
  ['q8', 'onnx/model_quantized.onnx', '8-bit. The portable default for CPU.'],
  [
    'q8f16',
    'onnx/model_q8f16.onnx',
    '8-bit with fp16 weights. Needs an execution provider with fp16 support.',
  ],
  ['q4f16', 'onnx/model_q4f16.onnx', '4-bit. Smallest good-quality option.'],
];

async function main() {
  const markdown = await readFile(VOICES_MD, 'utf8').catch(async () => {
    console.warn(`! ${VOICES_MD} missing, fetching`);
    const text = await getText(VOICES_MD_URL);
    await mkdir(dirname(VOICES_MD), { recursive: true });
    await writeFile(VOICES_MD, text, 'utf8');
    return text;
  });

  const parsed = parseVoices(markdown);
  if (parsed.length === 0) throw new Error('no voices parsed from VOICES.md');

  // The API lists one directory at a time; variants sit under `onnx/` and the
  // config files at the root.
  const rootTree = await getJson(`https://huggingface.co/api/models/${HF_REPO}/tree/main`);
  const onnxTree = await getJson(`https://huggingface.co/api/models/${HF_REPO}/tree/main/onnx`);
  const byPath = new Map(
    [...rootTree, ...onnxTree].filter((f) => f.type === 'file').map((f) => [f.path, f]),
  );

  const voiceTree = await getJson(`https://huggingface.co/api/models/${HF_REPO}/tree/main/voices`);
  const voiceFiles = new Map(
    voiceTree
      .filter((f) => f.type === 'file')
      .map((f) => [f.path.split('/').pop().replace('.bin', ''), f]),
  );

  const withDigest = (file, id) => {
    if (!file) throw new Error(`voice ${id} has no file in ${HF_REPO}`);
    if (!file.lfs?.oid) throw new Error(`voice ${id} has no sha256 in the API response`);
    return { ...describe(id), path: file.path, size: file.size, sha256: file.lfs.oid };
  };

  const voices = parsed.map((v) => ({
    id: v.id,
    ...withDigest(voiceFiles.get(v.id), v.id),
    language: v.language,
    traits: v.traits,
    target_quality: v.target_quality,
    training_duration: v.training_duration,
    grade: v.grade,
    docs_sha_prefix: v.docs_sha_prefix,
    attribution: v.attribution,
  }));

  // `af.bin` is the model's unnamed default voice. It ships in the repository
  // but appears in no VOICES.md table, so it is described here rather than
  // dropped, and flagged as the fallback rather than as a ranked choice.
  if (voiceFiles.has('af') && !voices.some((v) => v.id === 'af')) {
    voices.unshift({
      id: 'af',
      name: 'Default',
      region: 'American',
      gender: 'Female',
      lang_code: 'a',
      path: voiceFiles.get('af').path,
      size: voiceFiles.get('af').size,
      sha256: voiceFiles.get('af').lfs.oid,
      language: 'American English',
      traits: [],
      target_quality: null,
      training_duration: null,
      grade: null,
      docs_sha_prefix: null,
      attribution: null,
      is_default: true,
    });
  }

  const variants = MODELS.map(([id, path, note]) => {
    const file = byPath.get(path);
    if (!file) throw new Error(`missing model variant ${path}`);
    return {
      id,
      path,
      size: file.size,
      sha256: file.lfs.oid,
      note,
      recommended_for_cpu: id === 'q8',
    };
  });

  const support = [];
  for (const path of ['config.json', 'tokenizer.json', 'tokenizer_config.json']) {
    support.push({
      path,
      ...(await inlineDigest(`https://huggingface.co/${HF_REPO}/resolve/main/${path}`)),
    });
  }

  const manifest = {
    $comment: 'Generated by scripts/make-kokoro-manifest.mjs. Do not hand-edit; rerun the script.',
    model: {
      repo: HF_REPO,
      revision: 'main',
      base: 'https://huggingface.co',
      license: 'Apache-2.0',
      name: 'Kokoro-82M v1.0',
      attribution: 'hexgrad/Kokoro-82M, Apache-2.0',
    },
    support,
    variants,
    voices,
  };

  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  const spoken = voices.filter((v) => !v.is_default);
  const bytes = spoken.reduce((n, v) => n + v.size, 0);
  const languages = [...new Set(voices.map((v) => v.language))];
  const graded = spoken.filter((v) => v.grade).length;

  console.log(`wrote ${OUT}`);
  console.log(
    `  voices: ${voices.length} (${spoken.length} named, ${(bytes / 1024 / 1024).toFixed(1)} MiB)`,
  );
  console.log(`  languages: ${languages.length} (${languages.join(', ')})`);
  console.log(`  graded: ${graded}/${spoken.length}; ungraded are the short upstream tables`);
  console.log(
    `  variants: ${variants.length}, smallest ${(Math.min(...variants.map((v) => v.size)) / 1024 / 1024).toFixed(0)} MiB`,
  );
  console.log(`  cpu default: ${variants.find((v) => v.recommended_for_cpu).id}`);

  // Every published file should be represented, or the picker is quietly
  // missing voices a reader could otherwise have downloaded.
  const missing = [...voiceFiles.keys()].filter((id) => !voices.some((v) => v.id === id));
  if (missing.length > 0) throw new Error(`manifest is missing voices: ${missing.join(', ')}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

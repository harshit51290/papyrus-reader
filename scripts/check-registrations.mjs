#!/usr/bin/env node
/**
 * Check that every Tauri command is registered, no two share a name, every
 * frontend IPC call (`invoke`, `invoke<T>`, `call<T>`, `callOrFake`) targets a
 * registered command, and static IPC argument object keys match Rust's Tauri v2
 * camelCase parameter expectations.
 *
 * Exit code is zero only when all checks pass.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TAURI = join(ROOT, 'src-tauri', 'src');
const COMMANDS = join(TAURI, 'commands');
const LIB_RS = join(TAURI, 'lib.rs');
const CAPS_DIR = join(ROOT, 'src-tauri', 'capabilities');

function walkFiles(dir, predicate) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    const st = statSync(path);
    if (st.isDirectory()) out.push(...walkFiles(path, predicate));
    else if (predicate(entry, path)) out.push(path);
  }
  return out;
}

function moduleOf(path) {
  const rel = relative(COMMANDS, path);
  const parts = rel.split(sep);
  if (parts.length === 1 && parts[0] === 'mod.rs') return '';
  return parts[0].replace(/\.rs$/, '');
}

function registrationPath(module, name) {
  return module ? `commands::${module}::${name}` : `commands::${name}`;
}

function toCamelCase(snake) {
  return snake.replace(/_([a-z0-9])/g, (_, ch) => ch.toUpperCase());
}

function extractParams(signatureArgs, renameAllSnake) {
  const params = new Set();
  // Split top-level commas (ignore commas inside <...> generics)
  let depth = 0;
  let current = '';
  const parts = [];
  for (const ch of signatureArgs) {
    if (ch === '<' || ch === '(' || ch === '[') depth += 1;
    else if (ch === '>' || ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current);

  for (const part of parts) {
    const m = part.match(/^\s*(?:mut\s+)?([a-z_][a-z0-9_]*)\s*:\s*(.+)$/s);
    if (!m) continue;
    const [, paramName, paramType] = m;
    // Skip Tauri injected arguments
    if (/^(?:State|AppHandle|Window|WebviewWindow|Webview)\b/.test(paramType.trim())) continue;
    if (/^tauri::(?:State|AppHandle|Window|WebviewWindow|Webview)\b/.test(paramType.trim())) {
      continue;
    }
    params.add(renameAllSnake ? paramName : toCamelCase(paramName));
  }
  return params;
}

const libSource = readFileSync(LIB_RS, 'utf8');

// Extract all entries inside tauri::generate_handler![ ... ]
const handlerMatch = libSource.match(/generate_handler!\[([\s\S]*?)\]/);
const handlerBody = handlerMatch ? handlerMatch[1] : '';
const registered = new Set();
for (const m of handlerBody.matchAll(/\b((?:commands::)?[a-z_0-9]+(?:::[a-z_0-9]+)*)\s*,/g)) {
  registered.add(m[1]);
}

const declared = [];
const byName = new Map();
const commandParams = new Map();

function scanRustFile(path, inLib) {
  const source = readFileSync(path, 'utf8');
  const module = inLib ? '' : moduleOf(path);
  const pattern =
    /#\[tauri::command(?:\(([^)]*)\))?\]\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([a-z_0-9]+)\s*\(([\s\S]*?)\)\s*(?:->|\{)/g;
  for (const match of source.matchAll(pattern)) {
    const attrArgs = match[1] ?? '';
    const name = match[2];
    const sigArgs = match[3] ?? '';
    const where_ = relative(ROOT, path).split(sep).join('/');
    // Skip doc-test or comment examples inside errors.rs etc.
    const idx = match.index ?? 0;
    const lineStart = source.lastIndexOf('\n', idx) + 1;
    if (/^\s*\/\//.test(source.slice(lineStart, idx))) continue;

    const regPath = inLib ? name : registrationPath(module, name);
    declared.push({ module, name, where: where_, path: regPath });
    const owners = byName.get(name) ?? [];
    owners.push(`${inLib ? 'lib' : module || 'commands'} (${where_})`);
    byName.set(name, owners);

    const renameAllSnake = /rename_all\s*=\s*"snake_case"/.test(attrArgs);
    commandParams.set(name, extractParams(sigArgs, renameAllSnake));
  }
}

for (const path of walkFiles(COMMANDS, (e) => e.endsWith('.rs'))) {
  scanRustFile(path, false);
}
scanRustFile(LIB_RS, true);

const missing = declared.filter((cmd) => !registered.has(cmd.path));
const duplicated = [...byName.entries()].filter(([, owners]) => owners.length > 1);
const staleRegistered = [...registered].filter((reg) => !declared.some((d) => d.path === reg));

// Check frontend calls: invoke, invoke<T>, call, call<T>, callOrFake, callOrFake<T>
const invoked = new Map();
const argMismatches = [];

function extractObjectKeys(source, openBraceIdx) {
  // Verify balanced brace block and extract only top-level identifier keys
  let depth = 0;
  let i = openBraceIdx;
  let body = '';
  for (; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') {
      depth += 1;
      if (depth === 1) continue;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) break;
    }
    if (depth === 1) body += ch;
  }
  if (depth !== 0) return [];

  const keys = [];
  let innerDepth = 0;
  let segment = '';
  const segs = [];
  let inStr = null;
  for (let j = 0; j < body.length; j += 1) {
    const ch = body[j];
    const prev = j > 0 ? body[j - 1] : '';
    if (inStr) {
      if (ch === inStr && prev !== '\\') inStr = null;
      segment += ch;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inStr = ch;
      segment += ch;
      continue;
    }
    if (ch === '{' || ch === '[' || ch === '(') innerDepth += 1;
    else if (ch === '}' || ch === ']' || ch === ')') innerDepth = Math.max(0, innerDepth - 1);
    if (ch === ',' && innerDepth === 0) {
      segs.push(segment);
      segment = '';
    } else {
      segment += ch;
    }
  }
  if (segment.trim()) segs.push(segment);

  for (const seg of segs) {
    const trimmed = seg.trim();
    if (!trimmed || trimmed.startsWith('...')) continue;
    const km = trimmed.match(/^([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::|$)/);
    if (km) keys.push(km[1]);
  }
  return keys;
}

const frontendCallPattern = /\b(?:invoke|call|callOrFake)\s*(?:<[^>]*>)?\s*\(\s*['"`]([a-z_0-9]+)['"`]/g;
const tsFiles = walkFiles(join(ROOT, 'src'), (e) => /\.(ts|tsx)$/.test(e) && !/\.test\.(ts|tsx)$/.test(e));

for (const path of tsFiles) {
  const source = readFileSync(path, 'utf8');
  const rel = relative(ROOT, path).split(sep).join('/');
  for (const match of source.matchAll(frontendCallPattern)) {
    const name = match[1];
    // Ignore local non-IPC helper calls if any (callOrFake/call/invoke)
    if (!name.includes('_')) continue;
    const owners = invoked.get(name) ?? [];
    owners.push(rel);
    invoked.set(name, owners);

    // Inspect optional inline object literal arg right after command name
    const afterName = source.slice(match.index + match[0].length);
    const argStart = afterName.match(/^\s*,\s*(\{)/);
    if (argStart && commandParams.has(name)) {
      const braceIdx = match.index + match[0].length + argStart[0].length - 1;
      const passedKeys = extractObjectKeys(source, braceIdx);
      const expectedKeys = commandParams.get(name);
      for (const key of passedKeys) {
        if (!expectedKeys.has(key)) {
          const line = source.slice(0, match.index).split('\n').length;
          argMismatches.push({
            command: name,
            file: `${rel}:${line}`,
            key,
            expected: [...expectedKeys],
          });
        }
      }
    }
  }
}

const answered = new Set([...registered].map((entry) => entry.split('::').pop()));
const unanswered = [...invoked.entries()].filter(([name]) => !answered.has(name));

// Basic capabilities sanity check
const capFiles = walkFiles(CAPS_DIR, (e) => e.endsWith('.json'));
const capWarnings = [];
for (const file of capFiles) {
  const rel = relative(ROOT, file).split(sep).join('/');
  const cap = JSON.parse(readFileSync(file, 'utf8'));
  const perms = cap.permissions ?? [];
  for (const perm of perms) {
    if (typeof perm === 'object' && perm.identifier?.startsWith('fs:allow')) {
      for (const allow of perm.allow ?? []) {
        if (allow.path === '**') {
          capWarnings.push(`${rel}: ${perm.identifier} grants broad path "**"`);
        }
      }
    }
  }
}

let failed = false;

if (missing.length > 0) {
  failed = true;
  console.error(`\n${missing.length} command(s) declared but not registered in lib.rs:\n`);
  for (const command of missing) console.error(`  ${command.path}   (${command.where})`);
}

if (staleRegistered.length > 0) {
  failed = true;
  console.error(`\n${staleRegistered.length} registered handler(s) have no matching #[tauri::command]:\n`);
  for (const reg of staleRegistered) console.error(`  ${reg}`);
}

if (duplicated.length > 0) {
  failed = true;
  console.error(`\n${duplicated.length} command name(s) used more than once:\n`);
  for (const [name, owners] of duplicated) {
    console.error(`  ${name}`);
    for (const owner of owners) console.error(`      ${owner}`);
  }
}

if (unanswered.length > 0) {
  failed = true;
  console.error(`\n${unanswered.length} command(s) called by frontend are not registered:\n`);
  for (const [name, owners] of unanswered) {
    console.error(`  ${name}   (${owners.join(', ')})`);
  }
}

if (argMismatches.length > 0) {
  failed = true;
  console.error(`\n${argMismatches.length} IPC argument key mismatch(es) (Tauri v2 expects camelCase):\n`);
  for (const m of argMismatches) {
    console.error(`  ${m.file} -> ${m.command} passed "${m.key}" (expected: ${m.expected.join(', ') || 'none'})`);
  }
}

if (capWarnings.length > 0) {
  console.warn(`\nCapability notice(s):\n`);
  for (const w of capWarnings) console.warn(`  ${w}`);
}

if (failed) {
  process.exitCode = 1;
} else {
  console.log(
    `all ${declared.length} commands are registered (0 stale, 0 duplicate), ` +
      `every frontend IPC call is answered, and all static IPC argument keys match`,
  );
}

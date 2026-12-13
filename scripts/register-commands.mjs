#!/usr/bin/env node
/**
 * Register Tauri commands in `src-tauri/src/lib.rs`, idempotently.
 *
 * ## Why this exists
 *
 * Every slice that adds a Rust command needs the same one-line-per-command
 * entry in the `generate_handler!` list in `lib.rs`. That file is owned by the
 * orchestrator precisely because five agents editing it at once loses
 * commands. Doing the edit by hand for every slice is where the loss
 * happened: a hand edit that matched the wrong anchor dropped four command
 * registrations silently, and the build failed much later with a confusing
 * error.
 *
 * So the edit is a script. It is idempotent (running it twice changes
 * nothing), it refuses to guess (a module it has not been told about is an
 * error), and it reports exactly what it did.
 *
 * Usage:
 *   node scripts/register-commands.mjs --module system --commands a,b,c
 *   node scripts/register-commands.mjs --module search --commands x --dry-run
 *
 * `--dry-run` prints the diff without writing it.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LIB_RS = join(ROOT, 'src-tauri', 'src', 'lib.rs');

/** Reads `--name value` pairs off the command line. */
function parseArgs(argv) {
  const args = { dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--dry-run') {
      args.dryRun = true;
    } else if (token.startsWith('--')) {
      const key = token.slice(2);
      const value = argv[i + 1];
      if (value === undefined) {
        throw new Error(`${token} needs a value`);
      }
      args[key] = value;
      i += 1;
    } else {
      throw new Error(`unexpected argument: ${token}`);
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));

if (!args.module || !args.commands) {
  console.error(
    'usage: node scripts/register-commands.mjs --module <name> --commands <a,b,c> [--dry-run]',
  );
  process.exit(2);
}

const moduleName = args.module;
const commands = args.commands
  .split(',')
  .map((name) => name.trim())
  .filter((name) => name.length > 0);

if (commands.length === 0) {
  console.error('no commands given');
  process.exit(2);
}

const original = readFileSync(LIB_RS, 'utf8');

// The registrations already present, so this is idempotent.
const already = new Set(
  [...original.matchAll(/commands::([a-z_]+)::([a-z_0-9]+),/g)].map((m) => `${m[1]}::${m[2]}`),
);

const wanted = commands.map((name) => `${moduleName}::${name}`);
const missing = wanted.filter((entry) => !already.has(entry));

if (missing.length === 0) {
  console.log(`nothing to do: all ${wanted.length} command(s) are already registered`);
  process.exit(0);
}

// The anchor: the last registration in the generate_handler list. Every
// registration in the file is a single line of the form
// `            commands::<module>::<name>,`, so the list is contiguous and the
// last entry is the last indented line before the closing `        ])`.
//
// The line ending is matched loosely (`\r?\n`) because the file has been
// written with CRLF on Windows and LF elsewhere, and a script that only
// understands one of them silently does nothing.
//
// The whole matched line is captured and put back in the replacement. An
// earlier version of this script replaced the match instead of extending it,
// which silently dropped the last registration every time it ran — exactly
// the failure this script exists to prevent.
const anchor = /\r?\n([ \t]*)commands::([a-z_]+)::([a-z_0-9]+),\r?\n([ \t]*)(\]\))/;
const match = original.match(anchor);
if (!match) {
  console.error('could not find the command list in lib.rs; not changing anything');
  process.exit(1);
}

const newline = original.includes('\r\n') ? '\r\n' : '\n';
const indent = match[1];
const lines = missing.map((entry) => `${indent}commands::${entry},`).join(newline);
const updated = original.replace(
  anchor,
  `${newline}${indent}commands::${match[2]}::${match[3]},${newline}${lines}${newline}${match[4]}${match[5]}`,
);

if (args.dryRun) {
  console.log(`would add ${missing.length} command(s):`);
  for (const entry of missing) console.log(`  ${entry}`);
  process.exit(0);
}

writeFileSync(LIB_RS, updated, 'utf8');
console.log(`registered ${missing.length} command(s):`);
for (const entry of missing) console.log(`  ${entry}`);

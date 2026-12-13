#!/usr/bin/env node
/**
 * Check that every Tauri command is registered, and that no two share a name.
 *
 * ## Why this exists
 *
 * `src-tauri/src/lib.rs` holds one line per command in a single
 * `generate_handler!` list. That file is owned by the orchestrator, because
 * several agents adding to it at once loses lines. When a line goes missing
 * the build still succeeds — the command simply is not reachable — and the
 * failure surfaces much later as a frontend call that never returns.
 *
 * That happened: four registrations were dropped, and nothing said so until
 * the symptom was chased. It also happened again inside the script that was
 * written to prevent it, which is why this script exists.
 *
 * So this script closes the loop. It reads every `#[tauri::command]` in the
 * command modules and asserts that each one has a registration line, and it
 * asserts that no two commands anywhere in the crate share a name — because
 * Tauri puts the generated macro at the crate root, so two commands called
 * `search_annotations` in two different modules are a hard compile error that
 * names neither of them usefully.
 *
 * Exit code is zero only when both hold.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TAURI = join(ROOT, 'src-tauri', 'src');
const COMMANDS = join(TAURI, 'commands');
const LIB_RS = join(TAURI, 'lib.rs');

/** Every `.rs` file under a directory, recursively. */
function rustFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      out.push(...rustFiles(path));
    } else if (entry.endsWith('.rs')) {
      out.push(path);
    }
  }
  return out;
}

/** Every TypeScript file in the frontend, recursively. */
function frontendFiles() {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        walk(path);
      } else if (/\.(ts|tsx)$/.test(entry)) {
        out.push(path);
      }
    }
  };
  walk(join(ROOT, 'src'));
  return out;
}

/**
 * The command module a file belongs to.
 *
 * `commands/annotations.rs` is the module `annotations`;
 * `commands/library/tests.rs` is the module `library`; and `commands/mod.rs`
 * holds the commands that live directly in the `commands` module, so they
 * are registered as `commands::<name>`.
 */
function moduleOf(path) {
  const rel = relative(COMMANDS, path);
  const parts = rel.split(sep);
  if (parts.length === 1 && parts[0] === 'mod.rs') return '';
  return parts[0].replace(/\.rs$/, '');
}

/** The registration path a command is reached by. */
function registrationPath(module, name) {
  return module ? `commands::${module}::${name}` : `commands::${name}`;
}

const libSource = readFileSync(LIB_RS, 'utf8');

/** The registration paths the lib.rs actually has. */
const registered = new Set([
  ...[...libSource.matchAll(/commands::([a-z_]+)::([a-z_0-9]+),/g)].map(
    (m) => `commands::${m[1]}::${m[2]}`,
  ),
  ...[...libSource.matchAll(/^\s*commands::([a-z_0-9]+),$/gm)].map((m) => `commands::${m[1]}`),
]);

/** Every command in the crate, and where it is declared. */
const declared = [];
const byName = new Map();

for (const path of rustFiles(COMMANDS)) {
  const source = readFileSync(path, 'utf8');
  const module = moduleOf(path);
  const pattern = /#\[tauri::command\]\s*(?:#\[[^\]]*\]\s*)*pub\s+(?:async\s+)?fn\s+([a-z_0-9]+)/g;
  for (const match of source.matchAll(pattern)) {
    const name = match[1];
    const where_ = relative(ROOT, path).split(sep).join('/');
    declared.push({ module, name, where: where_, path: registrationPath(module, name) });
    const owners = byName.get(name) ?? [];
    owners.push(`${module || 'commands'} (${where_})`);
    byName.set(name, owners);
  }
}

const missing = declared.filter((command) => !registered.has(command.path));
const duplicated = [...byName.entries()].filter(([, owners]) => owners.length > 1);

// --- The other direction -------------------------------------------------
// The frontend invokes a command by its bare name, and a name the core does
// not answer is a call that never returns. This half of the check catches a
// rename on one side without the other: the Rust command was renamed to avoid
// a duplicate, and the TypeScript still called the old name.
const invoked = new Map();
for (const path of frontendFiles()) {
  const source = readFileSync(path, 'utf8');
  for (const match of source.matchAll(/\binvoke\(\s*['"`]([a-z_0-9]+)['"`]/g)) {
    const name = match[1];
    const owners = invoked.get(name) ?? [];
    owners.push(relative(ROOT, path).split(sep).join('/'));
    invoked.set(name, owners);
  }
}

const answered = new Set([...registered].map((entry) => entry.split('::').pop()));
const unanswered = [...invoked.entries()].filter(([name]) => !answered.has(name));

let failed = false;

if (missing.length > 0) {
  failed = true;
  console.error(`\n${missing.length} command(s) are declared but not registered in lib.rs:\n`);
  for (const command of missing) {
    console.error(`  ${command.path}   (${command.where})`);
  }
  console.error('\nAdd them with:');
  console.error('  node scripts/register-commands.mjs --module <module> --commands <a,b,c>\n');
}

if (duplicated.length > 0) {
  failed = true;
  console.error(`\n${duplicated.length} command name(s) are used more than once:\n`);
  for (const [name, owners] of duplicated) {
    console.error(`  ${name}`);
    for (const owner of owners) console.error(`      ${owner}`);
  }
  console.error(
    '\nTauri puts the generated macro at the crate root, so two commands with the same\n' +
      'name anywhere in the crate are a compile error. Rename one of them.\n',
  );
}

if (unanswered.length > 0) {
  failed = true;
  console.error(`\n${unanswered.length} command(s) the frontend calls are not registered:\n`);
  for (const [name, owners] of unanswered) {
    console.error(`  ${name}`);
    for (const owner of owners) console.error(`      ${owner}`);
  }
  console.error(
    '\nThe frontend invokes a command by its bare name. Either the command was\n' +
      'renamed on the Rust side, or it was never registered.\n',
  );
}

if (failed) {
  process.exitCode = 1;
} else {
  console.log(
    `all ${declared.length} commands are registered, no two share a name, and every ` +
      `command the frontend calls is answered`,
  );
}

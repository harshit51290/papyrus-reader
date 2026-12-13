#!/usr/bin/env node
/**
 * The verification ladder, in one command.
 *
 * The repo has four suites and a type checker, and the contract says to pick
 * the surface that matches the change. Running them one at a time is where a
 * step gets skipped, so this runs all of them and says which one failed.
 *
 * ```text
 * node scripts/verify.mjs              # everything
 * node scripts/verify.mjs --quick      # skip Playwright (it needs a browser)
 * node scripts/verify.mjs --rust       # only the Rust side
 * node scripts/verify.mjs --frontend   # only the frontend side
 * ```
 *
 * Exit code is zero only when every selected step passed.
 *
 * The steps, in the order they run, are the ones that fail fastest first: a
 * type error is cheaper to read than a test failure, and a lint error is
 * cheaper than both. The E2E suite runs last because it is the slowest and
 * the noisiest — four annotation geometry tests fail under heavy concurrent
 * CPU load and pass cleanly on a re-run, which the README documents.
 */

import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const TAURI = join(ROOT, 'src-tauri');

const args = process.argv.slice(2);
const quick = args.includes('--quick');
const onlyRust = args.includes('--rust');
const onlyFrontend = args.includes('--frontend');

/** Runs a command, inheriting stdio, and resolves to its exit code. */
function run(command, commandArgs, cwd) {
  return new Promise((resolvePromise) => {
    const child = spawn(command, commandArgs, {
      cwd,
      shell: process.platform === 'win32',
      stdio: 'inherit',
    });
    child.on('error', (error) => {
      console.error(`\n  could not start ${command}: ${error.message}`);
      resolvePromise(1);
    });
    child.on('close', (code) => resolvePromise(code ?? 1));
  });
}

const steps = [];

function step(name, command, commandArgs, cwd = ROOT) {
  if (onlyFrontend && cwd === TAURI) return;
  if (onlyRust && cwd !== TAURI) return;
  steps.push({ name, command, commandArgs, cwd });
}

// ── The frontend ────────────────────────────────────────────────────────
step('types', 'npx tsc --noEmit', []);
step('lint', 'npm run lint', []);
step('unit tests', 'npm test', []);
step('production build', 'npm run build', []);

// ── The wiring ──────────────────────────────────────────────────────────
// Every Tauri command has to be registered in lib.rs, and no two may share a
// name. A missing registration does not break the build — the command is
// simply unreachable — so nothing else in this ladder would catch it.
step('command registrations', 'node scripts/check-registrations.mjs', []);

// ── The Rust core ───────────────────────────────────────────────────────
step('rust tests', 'cargo test', [], TAURI);
step('rust clippy', 'cargo clippy --all-targets -- -D warnings', [], TAURI);
step('rust format', 'cargo fmt --check', [], TAURI);

// ── The browser ─────────────────────────────────────────────────────────
if (!quick) {
  step('end-to-end', 'npx playwright test', []);
}

// ── The ledger ──────────────────────────────────────────────────────────
step('plan coverage', 'node scripts/plan-coverage.mjs --json', []);

const results = [];
let failed = 0;

for (const [index, item] of steps.entries()) {
  const label = `${String(index + 1).padStart(2, ' ')}. ${item.name}`;
  console.log(`\n${'='.repeat(70)}\n${label}\n${'='.repeat(70)}`);

  const started = Date.now();
  const code = await run(item.command, item.commandArgs, item.cwd);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);

  results.push({ name: item.name, code, seconds });
  if (code !== 0) failed += 1;
  console.log(`\n   ${item.name}: ${code === 0 ? 'PASS' : 'FAIL'} (${seconds}s)`);
}

console.log(`\n${'='.repeat(70)}`);
console.log('Verification summary');
console.log('='.repeat(70));
for (const result of results) {
  console.log(
    `  ${result.code === 0 ? 'pass' : 'FAIL'}  ${result.name.padEnd(20)} ${result.seconds}s`,
  );
}
console.log('');

if (failed > 0) {
  console.log(`${failed} of ${results.length} steps failed.`);
  process.exitCode = 1;
} else {
  console.log(`All ${results.length} steps passed.`);
}

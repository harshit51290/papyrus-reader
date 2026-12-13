#!/usr/bin/env node
/**
 * Plan coverage — the answer to "is the blueprint done?", in one command.
 *
 * The blueprint in `Plan.md` enumerates roughly 1,030 numbered features. The
 * codebase claims a feature by writing its number into a source comment, in
 * the house style: `feature 451`, `Feature 305.`, `features 451-455`,
 * `features 258, 259, 261`, `features 508–517` (en dash).
 *
 * This script reads both sides and reports the difference. It is the lever the
 * plan needs: without it, "have we done the blueprint" is a question only
 * answered by reading every file, which is exactly the question that never
 * gets asked.
 *
 * It is a *claim* ledger, not a *truth* ledger. A marker says a developer said
 * "this file implements feature 451". It does not say the implementation
 * works. Verification is a separate matter and lives in the test suites.
 *
 * Usage:
 *   node scripts/plan-coverage.mjs            # markdown report to stdout
 *   node scripts/plan-coverage.mjs --json     # machine-readable
 *   node scripts/plan-coverage.mjs --unclaimed  # only the missing list
 */

import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** The blueprint, and the two source trees that claim against it. */
const PLAN_PATH = join(ROOT, 'Plan.md');
const SOURCE_ROOTS = [join(ROOT, 'src'), join(ROOT, 'src-tauri', 'src'), join(ROOT, 'e2e')];

/** Extensions worth reading. A `.rs` or `.ts` file holds the markers. */
const SCAN_EXTENSIONS = new Set(['.ts', '.tsx', '.rs']);

/** Directories that never hold a source claim. */
const SKIP_DIRECTORIES = new Set([
  'node_modules',
  'target',
  'dist',
  'playwright-report',
  'test-results',
]);

// ---------------------------------------------------------------------------
// The blueprint
// ---------------------------------------------------------------------------

/**
 * Reads `Plan.md` and returns the features it enumerates, in order.
 *
 * A feature is a line beginning with a number and a period, inside Part 4.
 * Part 4 is found by its heading so that the numbered lists elsewhere in the
 * document — the roadmap table, the hardware list — are not mistaken for
 * features.
 *
 * The module a feature belongs to comes from the `### X. Name (1–160)` headers
 * that precede it.
 */
function readPlan() {
  const text = readFileSync(PLAN_PATH, 'utf8');

  const start = text.indexOf('## PART 4');
  const end = text.indexOf('## PART 5');
  const body = text.slice(start === -1 ? 0 : start, end === -1 ? text.length : end);

  const features = [];
  const byNumber = new Map();
  let module = 'Unassigned';

  for (const line of body.split(/\r?\n/)) {
    // A module header: `### A. Core PDF Reading (1–160)`.
    const header = line.match(/^###\s+([A-Z])\.\s+(.*?)\s*\(([\d–—-]+)\)\s*$/);
    if (header) {
      module = `${header[1]}. ${header[2].trim()}`;
      continue;
    }

    // A feature: `451. Text highlighting (select + color)`.
    const entry = line.match(/^(\d+)\.\s+(.*\S)\s*$/);
    if (!entry) continue;

    const number = Number(entry[1]);
    const description = entry[2]
      // Plan.md carries a few editorial slips: `165→(skip)`, `601` repeated.
      .replace(/\s*→\s*\(skip\)\s*$/i, '')
      .trim();

    if (byNumber.has(number)) {
      // A duplicate number in the blueprint. Keep the first and record the
      // collision, rather than silently letting two features share a number.
      byNumber.get(number).duplicates.push({ number, description });
      continue;
    }

    const feature = { number, description, module, duplicates: [] };
    byNumber.set(number, feature);
    features.push(feature);
  }

  return features;
}

// ---------------------------------------------------------------------------
// The claims
// ---------------------------------------------------------------------------

/** Every file under a directory tree, with the extensions we care about. */
function listSourceFiles(directory) {
  const found = [];

  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return found;
  }

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRECTORIES.has(entry.name)) continue;
      found.push(...listSourceFiles(join(directory, entry.name)));
      continue;
    }
    if (!entry.isFile()) continue;
    const dot = entry.name.lastIndexOf('.');
    if (dot === -1) continue;
    if (!SCAN_EXTENSIONS.has(entry.name.slice(dot))) continue;
    found.push(join(directory, entry.name));
  }

  return found;
}

/**
 * The claim patterns.
 *
 * `feature 451`, `Feature 305.`, `features 451-455`, `features 258, 259`,
 * `features 508–517`. A range may use a hyphen, an en dash or an em dash,
 * because the source has used all three.
 *
 * A marker is only honoured when it is a *word* `feature` or `features`, so
 * the word "features" in prose about a product's features does not claim
 * anything.
 */
const CLAIM_PATTERN =
  /\bfeatures?\s+((?:\d+(?:\s*[-–—]\s*\d+)?)(?:\s*,\s*\d+(?:\s*[-–—]\s*\d+)?)*)/gi;

/** Expands `451-455` and `258, 259` into a list of numbers. */
function expandClaim(text) {
  const numbers = [];

  for (const part of text.split(',')) {
    const trimmed = part.trim();
    const range = trimmed.match(/^(\d+)\s*[-–—]\s*(\d+)$/);
    if (range) {
      const first = Number(range[1]);
      const last = Number(range[2]);
      // A reversed range is a typo, not a range. Take it as the two endpoints.
      if (last < first) {
        numbers.push(first, last);
        continue;
      }
      for (let n = first; n <= last; n += 1) numbers.push(n);
      continue;
    }
    if (/^\d+$/.test(trimmed)) numbers.push(Number(trimmed));
  }

  return numbers;
}

/** Reads every source file and collects which features are claimed, and where. */
function readClaims() {
  /** @type {Map<number, Array<{ file: string, line: number, text: string }>>} */
  const claims = new Map();

  for (const root of SOURCE_ROOTS) {
    for (const file of listSourceFiles(root)) {
      const contents = readFileSync(file, 'utf8');
      const lines = contents.split(/\r?\n/);

      // A marker can wrap. "features 667–671, 687–689, 691, 704–705, 707," on
      // one line and "715, 721, 723" on the next is one claim, not two — and a
      // scanner that only looked within a line would silently drop the second
      // half, under-reporting the very thing this script exists to measure.
      //
      // So the file is collapsed into one string with the line breaks turned
      // into spaces, and the offset of each line's start is kept so a match
      // can still be reported at the line it started on.
      //
      // A line's *leading* comment decoration is stripped as well. Without
      // that, a marker written as
      //
      //     //! ... (features 667–671, 687–689, 691, 704–705, 707,
      //     //! 715, 721, 723, 744, 749, 750).
      //
      // would stop at the `//!`, because `//!` is not whitespace and the
      // continuation rule only allows whitespace between the numbers. The
      // strip is limited to the *leading* decoration of a line, so a `//`
      // inside a string is left alone.
      const starts = [];
      let collapsed = '';
      for (const [index, line] of lines.entries()) {
        starts.push(collapsed.length);
        collapsed += line.replace(/^\s*(?:\/\/+!?|\/\*+|\*+\/?|\*+\/)\s?/, '') + ' ';
      }

      const lineOf = (offset) => {
        // The last start that is not past the offset.
        let line = 0;
        for (let i = 0; i < starts.length; i += 1) {
          if (starts[i] > offset) break;
          line = i;
        }
        return line + 1;
      };

      CLAIM_PATTERN.lastIndex = 0;

      let match;
      while ((match = CLAIM_PATTERN.exec(collapsed)) !== null) {
        for (const number of expandClaim(match[1])) {
          if (!claims.has(number)) claims.set(number, []);
          claims.get(number).push({
            file: relative(ROOT, file).split(sep).join('/'),
            line: lineOf(match.index),
            text: match[0].trim().slice(0, 160),
          });
        }
      }
    }
  }

  return claims;
}

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

function buildReport() {
  const features = readPlan();
  const claims = readClaims();

  const modules = new Map();
  for (const feature of features) {
    if (!modules.has(feature.module)) {
      modules.set(feature.module, { claimed: [], unclaimed: [], total: 0 });
    }
    const bucket = modules.get(feature.module);
    bucket.total += 1;
    if (claims.has(feature.number)) bucket.claimed.push(feature);
    else bucket.unclaimed.push(feature);
  }

  const claimedCount = features.filter((f) => claims.has(f.number)).length;
  const unclaimed = features.filter((f) => !claims.has(f.number));

  return { features, claims, modules, claimedCount, unclaimed };
}

function renderMarkdown(report) {
  const { features, claims, modules, claimedCount, unclaimed } = report;
  const percent = features.length === 0 ? 0 : (claimedCount / features.length) * 100;

  const lines = [];
  lines.push('# Plan coverage');
  lines.push('');
  lines.push(
    `**${claimedCount} of ${features.length}** blueprint features carry a source claim ` +
      `(${percent.toFixed(1)}%).`,
  );
  lines.push('');
  lines.push(
    'A claim is a feature number written into a source comment. It says a developer ' +
      'said this file implements that feature. It does not say the implementation ' +
      'works — the test suites answer that.',
  );
  lines.push('');
  lines.push('| Module | Claimed | Total | Unclaimed |');
  lines.push('| --- | ---: | ---: | ---: |');

  for (const [name, bucket] of modules) {
    lines.push(
      `| ${name} | ${bucket.claimed.length} | ${bucket.total} | ${bucket.unclaimed.length} |`,
    );
  }

  lines.push('');
  lines.push('## Unclaimed features');
  lines.push('');

  if (unclaimed.length === 0) {
    lines.push('None. Every feature in the blueprint carries a claim.');
  } else {
    for (const [name, bucket] of modules) {
      if (bucket.unclaimed.length === 0) continue;
      lines.push(`### ${name}`);
      lines.push('');
      for (const feature of bucket.unclaimed) {
        lines.push(`- ${feature.number}. ${feature.description}`);
      }
      lines.push('');
    }
  }

  lines.push('## Duplicate numbers in the blueprint');
  lines.push('');

  const duplicates = features.filter((f) => f.duplicates.length > 0);
  if (duplicates.length === 0) {
    lines.push('None.');
  } else {
    for (const feature of duplicates) {
      lines.push(
        `- ${feature.number} appears more than once in Plan.md. Kept: "${feature.description}". ` +
          `Also: ${feature.duplicates.map((d) => `"${d.description}"`).join(', ')}.`,
      );
    }
  }
  lines.push('');

  lines.push('## Claims by feature');
  lines.push('');
  lines.push('| Feature | Description | Claimed in |');
  lines.push('| ---: | --- | --- |');

  for (const feature of features) {
    const found = claims.get(feature.number) ?? [];
    const where =
      found.length === 0
        ? '—'
        : found
            .slice(0, 3)
            .map((c) => `\`${c.file}:${c.line}\``)
            .join(', ') + (found.length > 3 ? ` (+${found.length - 3})` : '');
    lines.push(`| ${feature.number} | ${feature.description} | ${where} |`);
  }
  lines.push('');

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
const report = buildReport();

if (args.includes('--json')) {
  process.stdout.write(
    JSON.stringify(
      {
        total: report.features.length,
        claimed: report.claimedCount,
        unclaimed: report.unclaimed.map((f) => ({
          number: f.number,
          description: f.description,
          module: f.module,
        })),
        claims: Object.fromEntries(
          [...report.claims.entries()].map(([number, found]) => [
            number,
            found.map((c) => `${c.file}:${c.line}`),
          ]),
        ),
      },
      null,
      2,
    ),
  );
  process.stdout.write('\n');
} else if (args.includes('--unclaimed')) {
  for (const feature of report.unclaimed) {
    process.stdout.write(`${feature.number}\t${feature.module}\t${feature.description}\n`);
  }
} else if (args.includes('--write')) {
  // The checked-in report is generated, never hand-edited: a hand-edited
  // coverage report drifts from the code and is worse than no report, because
  // it looks authoritative.
  const target = join(ROOT, 'docs', 'PLAN-COVERAGE.md');
  writeFileSync(target, renderMarkdown(report), 'utf8');
  process.stdout.write(`wrote ${target}\n`);
  process.stdout.write(
    `${report.claimedCount} of ${report.features.length} features carry a source claim.\n`,
  );
} else {
  process.stdout.write(renderMarkdown(report));
}

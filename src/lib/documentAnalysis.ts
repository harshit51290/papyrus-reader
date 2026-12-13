/**
 * Document analysis — the analyses that read a document's text, and the two
 * that read its geometry (features 702, 706, 708, 709, 711, 714, 716, 717,
 * 718, 719).
 *
 * ## Two halves, one file
 *
 * The **pure half** has no dependencies at all: the table detector, the code
 * detector, the CSV writer and the citation formatters are functions of their
 * arguments and nothing else. They are the half that can be tested without a
 * browser, a PDF or a Rust core.
 *
 * The **IPC half** is the typed wrappers over the `analysis_*` commands. It
 * lives here rather than in a file of its own because the slice owns this
 * file; if the orchestrator later wants a separate `src/lib/analysisApi.ts`,
 * the half below moves there unchanged and nothing else has to know.
 *
 * ## Why the tables and the code blocks are here and not in Rust
 *
 * A table is **columns that line up**, and a code block is **text set in a
 * monospaced face**. Both are properties of the *positioned* text runs — the
 * x and y of each run and the font it was set in — and the Rust core has
 * only the flat text of each page. The browser has the geometry, because
 * PDF.js hands it over with every text item, so the geometry is used where
 * the geometry is.
 *
 * ## The table detector does not look for tabs
 *
 * A document that happens to contain a pipe character in a code sample is
 * not a table, and a document that happens to use tabs for layout is not
 * either. A table is detected from **positions**: the runs of a page are
 * grouped into lines by their vertical position, and two lines are a row
 * apart when they share two or more horizontal bands.
 *
 * ## The code detector does not guess
 *
 * A run whose font name contains `Mono`, `Courier` or `Consolas` is code. A
 * document with no monospaced text has no code blocks, and the detector says
 * so rather than reading indentation and guessing.
 */

import { invoke } from '@tauri-apps/api/core';
import type { Insight } from '@/lib/insight';

// ── The shapes ─────────────────────────────────────────────────────────

/**
 * A cell of a table: the text, and where it sits on the page.
 *
 * The positions are kept because they are what makes the columns work — a
 * table without them is a list of rows of words, and the reader cannot see
 * why the words were put in rows.
 */
export interface TableCell {
  readonly text: string;
  /** Left edge, in PDF user units. */
  readonly x: number;
  /** Baseline, in PDF user units. */
  readonly y: number;
  /** Width, in PDF user units. */
  readonly width: number;
}

/** A table: rows of cells, on one page. */
export interface Table {
  /** 1-based page the table is on. */
  readonly page_number: number;
  readonly rows: readonly (readonly TableCell[])[];
}

/**
 * A run of monospaced text, and the functions it defines.
 *
 * The functions are found by their **shape** — `function name(`, `def name(`,
 * `fn name(`, `class Name`, `name = (…) =>`. This is a structural reading of
 * the code, not a prose explanation of it, and the panel says so.
 */
export interface CodeBlock {
  /** 1-based page the block is on. */
  readonly page_number: number;
  /** The block's text, one line per row. */
  readonly text: string;
  /** The block's lines. */
  readonly lines: readonly string[];
  /** The names of the functions the block defines, in the order they appear. */
  readonly functions: readonly string[];
}

/** A reference the document cites, and where it was found. */
export interface Citation {
  /** A stable identifier: the first author's surname and the year. */
  readonly key: string;
  /** The author names, as the reference gave them. */
  readonly authors: readonly string[];
  /** The year, when the reference carries one. */
  readonly year: number | null;
  /** The title, when the reference carries one. */
  readonly title: string | null;
  /** The text as it appeared. */
  readonly raw: string;
  /** 1-based page the reference was found on. */
  readonly page_number: number;
}

/** A term, and the terms it travels with. */
export interface RelatedConcept {
  readonly term: string;
  /** The partner terms and their co-occurrence weights. */
  readonly related: readonly (readonly [string, number])[];
  /** The pages the term shares with its closest partner. */
  readonly pages: readonly number[];
}

/** A collection the document could be filed under, and why. */
export interface CollectionSuggestion {
  readonly name: string;
  /** The rule that produced this proposal. */
  readonly reason: string;
}

/** What a sentence was read as. */
export type ClaimKind = 'claim' | 'evidence' | 'hedge';

/** A sentence, and the marker that decided what it was. */
export interface Claim {
  readonly page_number: number;
  readonly text: string;
  readonly marker: string;
  readonly kind: ClaimKind;
}

/** How a sentiment score was produced. */
export type SentimentMethod = 'lexicon';

/** How positive or negative a document reads, by a word list. */
export interface Sentiment {
  /** The balance of the two counts, between -1 and 1. */
  readonly score: number;
  readonly positive_hits: number;
  readonly negative_hits: number;
  readonly method: SentimentMethod;
}

/** A term, and the pages it appears on. */
export interface IndexEntry {
  readonly term: string;
  readonly pages: readonly number[];
  readonly score: number;
}

/** One structural expectation about a research paper, and whether it is met. */
export interface PaperCheck {
  readonly id: string;
  readonly label: string;
  readonly present: boolean;
  readonly detail: string;
}

// ── Pure: reading the positioned runs ─────────────────────────────────

/** A text run with a position and a font. */
interface PlacedRun {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  /** The font height in user units, which is the scale everything is judged against. */
  readonly height: number;
  readonly page: number;
  readonly fontName: string;
}

/** Whether a value is a plain object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A finite number, or null. */
function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * The positioned runs of a page's text items.
 *
 * An item without a usable position is dropped rather than guessed at: a
 * table built from runs at an unknown place is not a table, it is a list.
 */
function parseRuns(items: readonly unknown[]): PlacedRun[] {
  const runs: PlacedRun[] = [];
  for (const item of items) {
    if (!isRecord(item)) continue;
    const text = item.str;
    if (typeof text !== 'string' || text.trim() === '') continue;
    const transform = item.transform;
    if (!Array.isArray(transform) || transform.length < 6) continue;
    const numbers: number[] = [];
    for (let index = 0; index < 6; index += 1) {
      const value = finiteNumber(transform[index]);
      if (value === null) {
        numbers.length = 0;
        break;
      }
      numbers.push(value);
    }
    if (numbers.length !== 6) continue;
    const width = finiteNumber(item.width);
    const fontName = typeof item.fontName === 'string' ? item.fontName : '';
    const page = finiteNumber(item.pageNumber);
    runs.push({
      text,
      x: numbers[4],
      y: numbers[5],
      width: width === null ? 0 : Math.max(0, width),
      height: Math.hypot(numbers[2], numbers[3]),
      page: page === null ? 1 : Math.round(page),
      fontName,
    });
  }
  return runs;
}

/** One line of text: the runs that share a baseline. */
interface Line {
  readonly y: number;
  /** The tallest run on the line. */
  readonly height: number;
  readonly runs: readonly PlacedRun[];
}

/**
 * The runs of a page, grouped into lines by their vertical position.
 *
 * The lines come back top to bottom, because PDF user space has y growing
 * upwards and a reader reads downwards.
 */
function groupLines(runs: readonly PlacedRun[]): Line[] {
  const sorted = [...runs].sort((left, right) => right.y - left.y || left.x - right.x);
  const lines: Line[] = [];
  let current: { y: number; height: number; runs: PlacedRun[] } | null = null;
  for (const run of sorted) {
    if (current === null) {
      current = { y: run.y, height: run.height, runs: [run] };
      continue;
    }
    // Half a character height of drift is still the same line: a subscript
    // and its baseline do not share a y exactly.
    const tolerance = 0.5 * Math.max(current.height, run.height);
    if (Math.abs(run.y - current.y) <= tolerance) {
      current.runs.push(run);
      current.height = Math.max(current.height, run.height);
      continue;
    }
    lines.push({ y: current.y, height: current.height, runs: current.runs });
    current = { y: run.y, height: run.height, runs: [run] };
  }
  if (current !== null) {
    lines.push({ y: current.y, height: current.height, runs: current.runs });
  }
  return lines;
}

/** A horizontal span. */
interface Interval {
  readonly from: number;
  readonly to: number;
}

/**
 * The intervals, merged where they touch or nearly touch.
 *
 * `gap` is how far apart two spans have to be before they count as two
 * bands rather than one. It is what separates a column gap from a word
 * space.
 */
function mergeIntervals(intervals: readonly Interval[], gap: number): Interval[] {
  const sorted = [...intervals].sort((left, right) => left.from - right.from || left.to - right.to);
  const merged: Interval[] = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last !== undefined && interval.from <= last.to + gap) {
      merged[merged.length - 1] = { from: last.from, to: Math.max(last.to, interval.to) };
      continue;
    }
    merged.push(interval);
  }
  return merged;
}

/**
 * The horizontal bands two lines share.
 *
 * A band is a stretch of the page where both lines have text. Two prose
 * lines share one band — the whole of them — and two table rows share one
 * band per column.
 */
function sharedBands(left: Line, right: Line, gap: number): Interval[] {
  const overlaps: Interval[] = [];
  for (const a of left.runs) {
    for (const b of right.runs) {
      const from = Math.max(a.x, b.x);
      const to = Math.min(a.x + a.width, b.x + b.width);
      if (to > from) overlaps.push({ from, to });
    }
  }
  return mergeIntervals(overlaps, gap);
}

/**
 * The width of the gap that separates two columns, in user units.
 *
 * Half a character height: a word space is narrower than that, and a column
 * gap is wider. A table with columns closer together than this is read as
 * one column, which is the honest answer — the reader cannot see two
 * columns either.
 */
function columnGap(runs: readonly PlacedRun[]): number {
  const heights = runs
    .map((run) => run.height)
    .filter((height) => height > 0)
    .sort((a, b) => a - b);
  if (heights.length === 0) return 0;
  const middle = Math.floor(heights.length / 2);
  const median =
    heights.length % 2 === 1 ? heights[middle] : (heights[middle - 1] + heights[middle]) / 2;
  return 0.5 * median;
}

/** The cell a line contributes to a column. */
function cellFor(line: Line, band: Interval): TableCell {
  const inside = line.runs
    .filter((run) => run.x < band.to && run.x + run.width > band.from)
    .sort((left, right) => left.x - right.x);
  if (inside.length === 0) {
    return { text: '', x: band.from, y: line.y, width: Math.max(0, band.to - band.from) };
  }
  const left = Math.min(...inside.map((run) => run.x));
  const right = Math.max(...inside.map((run) => run.x + run.width));
  const text = inside
    .map((run) => run.text.trim())
    .filter((piece) => piece !== '')
    .join(' ');
  return { text, x: left, y: line.y, width: Math.max(0, right - left) };
}

/** The table a run of aligned lines makes, or null when it makes none. */
function buildTable(lines: readonly Line[], gap: number): Table | null {
  const shared: Interval[] = [];
  for (let index = 0; index + 1 < lines.length; index += 1) {
    shared.push(...sharedBands(lines[index], lines[index + 1], gap));
  }
  const bands = mergeIntervals(shared, gap);
  if (bands.length < 2) return null;

  // A run that falls outside every band — a caption in the margin, say —
  // gets a band of its own, so no text is quietly dropped from the table.
  const orphans: Interval[] = [];
  for (const line of lines) {
    for (const run of line.runs) {
      const covered = bands.some((band) => run.x < band.to && run.x + run.width > band.from);
      if (!covered) orphans.push({ from: run.x, to: run.x + run.width });
    }
  }
  const columns = mergeIntervals([...bands, ...orphans], gap);

  const first = lines[0].runs[0];
  const rows = lines.map((line) => columns.map((band) => cellFor(line, band)));
  return { page_number: first === undefined ? 1 : first.page, rows };
}

// ── Pure: the table detector ──────────────────────────────────────────

/**
 * The tables on a page, detected from the positions of its text runs.
 *
 * A table is a run of two or more consecutive lines where each line shares
 * at least two horizontal bands with the line below it. **A paragraph of
 * prose is not a table**: two prose lines share one band — the whole of
 * them — and one band is not two.
 *
 * The page number comes from the items themselves: an item may carry a
 * `pageNumber`, and items without one are attributed to page 1.
 */
export function detectTables(items: readonly unknown[]): Table[] {
  const runs = parseRuns(items);
  if (runs.length === 0) return [];
  const gap = columnGap(runs);
  const lines = groupLines(runs);
  const tables: Table[] = [];
  let index = 0;
  while (index + 1 < lines.length) {
    if (sharedBands(lines[index], lines[index + 1], gap).length < 2) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end + 1 < lines.length && sharedBands(lines[end], lines[end + 1], gap).length >= 2) {
      end += 1;
    }
    const table = buildTable(lines.slice(index, end + 1), gap);
    if (table !== null) tables.push(table);
    index = end + 1;
  }
  return tables;
}

// ── Pure: the code detector ───────────────────────────────────────────

/** The font names that mean the text is set in a fixed-pitch face. */
const MONOSPACE_FONTS: readonly string[] = ['mono', 'courier', 'consolas'];

/** The fewest runs a block needs before it is a block. */
const MIN_CODE_RUNS = 2;

/** The shapes a function definition takes. */
const FUNCTION_PATTERNS: readonly RegExp[] = [
  /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g,
  /\bdef\s+([A-Za-z_][\w]*)\s*\(/g,
  /\bfn\s+([A-Za-z_][\w]*)\s*\(/g,
  /\bfunc\s+([A-Za-z_][\w]*)\s*\(/g,
  /\bclass\s+([A-Za-z_][\w]*)/g,
  /(?:^|[=(,\s])([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g,
];

/** Whether a font name names a fixed-pitch face. */
function isMonospaced(fontName: string): boolean {
  const lower = fontName.toLowerCase();
  return MONOSPACE_FONTS.some((needle) => lower.includes(needle));
}

/** The functions a line of code defines. */
function functionsIn(line: string): string[] {
  const found: string[] = [];
  for (const pattern of FUNCTION_PATTERNS) {
    const scanner = new RegExp(pattern.source, pattern.flags);
    let match = scanner.exec(line);
    while (match !== null) {
      const name = match[1];
      if (name !== undefined && !found.includes(name)) found.push(name);
      match = scanner.exec(line);
    }
  }
  return found;
}

/** The block a run of monospaced runs makes. */
function buildCodeBlock(runs: readonly PlacedRun[]): CodeBlock {
  const lines = groupLines(runs).map((line) =>
    [...line.runs]
      .sort((left, right) => left.x - right.x)
      .map((run) => run.text.trim())
      .filter((piece) => piece !== '')
      .join(' '),
  );
  const functions: string[] = [];
  for (const line of lines) {
    for (const name of functionsIn(line)) {
      if (!functions.includes(name)) functions.push(name);
    }
  }
  const first = runs[0];
  return {
    page_number: first === undefined ? 1 : first.page,
    text: lines.join('\n'),
    lines,
    functions,
  };
}

/**
 * The monospaced blocks on a page, and the functions they define.
 *
 * The detector uses the **font**, and nothing else. A document with no
 * monospaced text has no code blocks, and the detector says so rather than
 * reading the indentation and guessing.
 *
 * The page number comes from the items themselves: an item may carry a
 * `pageNumber`, and items without one are attributed to page 1.
 */
export function detectCodeBlocks(items: readonly unknown[]): CodeBlock[] {
  const runs = parseRuns(items);
  const blocks: CodeBlock[] = [];
  let current: PlacedRun[] = [];
  const flush = (): void => {
    if (current.length >= MIN_CODE_RUNS) blocks.push(buildCodeBlock(current));
    current = [];
  };
  for (const run of runs) {
    if (isMonospaced(run.fontName)) {
      current.push(run);
      continue;
    }
    flush();
  }
  flush();
  return blocks;
}

// ── Pure: the CSV writer ──────────────────────────────────────────────

/**
 * One CSV cell, quoted when it has to be.
 *
 * A cell with a comma, a quote or a newline in it is wrapped in quotes and
 * its quotes are doubled, so it stays **one cell** — a spreadsheet reading
 * the file sees the newline inside the cell rather than a new row.
 */
function csvCell(cell: TableCell): string {
  const value = cell.text;
  if (!/[",\n\r]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

/**
 * A table as CSV.
 *
 * A **projection**, not the table: the positions are dropped, because a
 * spreadsheet has no use for the x of a cell, and the rows are written out
 * in the order they were found.
 */
export function toCsv(table: Table): string {
  return table.rows.map((row) => row.map(csvCell).join(',')).join('\n');
}

// ── Pure: the citation formats ────────────────────────────────────────

/** The text with its control characters removed and its whitespace collapsed. */
function sanitise(text: string): string {
  const cleaned = Array.from(text)
    .filter((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      const isControl = code < 0x20 || (code >= 0x7f && code <= 0x9f);
      return !isControl;
    })
    .join('');
  return cleaned
    .trim()
    .split(/\s+/)
    .filter((piece) => piece !== '')
    .join(' ');
}

/** The text safe to put inside a BibTeX entry. */
function sanitiseBibtex(text: string): string {
  return sanitise(text).replace(/\{/g, '\\{').replace(/\}/g, '\\}');
}

/** The authors, as APA writes them: `Smith, J., & Doe, A.` */
function apaAuthors(authors: readonly string[]): string {
  const names = authors.map(sanitise).filter((name) => name !== '');
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]}, & ${names[1]}`;
  const rest = names.slice(0, names.length - 1);
  const last = names[names.length - 1];
  return `${rest.join(', ')}, & ${last}`;
}

/** The authors, as MLA writes them: `Smith, J., and Doe, A.` */
function mlaAuthors(authors: readonly string[]): string {
  const names = authors.map(sanitise).filter((name) => name !== '');
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]}, and ${names[1]}`;
  const rest = names.slice(0, names.length - 1);
  const last = names[names.length - 1];
  return `${rest.join(', ')}, and ${last}`;
}

/** A citation as a BibTeX entry. */
export function toBibtex(citation: Citation): string {
  const lines: string[] = [`@article{${sanitise(citation.key)},`];
  const authors = citation.authors
    .map(sanitiseBibtex)
    .filter((author) => author !== '')
    .join(' and ');
  if (authors !== '') lines.push(`  author = {${authors}},`);
  const title = citation.title === null ? '' : sanitiseBibtex(citation.title);
  if (title !== '') lines.push(`  title = {${title}},`);
  if (citation.year !== null) lines.push(`  year = {${citation.year}},`);
  lines.push('}');
  return lines.join('\n');
}

/** A citation as an APA reference. */
export function toApa(citation: Citation): string {
  const authors = apaAuthors(citation.authors);
  const year = citation.year === null ? 'n.d.' : String(citation.year);
  let out = '';
  if (authors !== '') {
    out += authors;
    if (!authors.endsWith('.')) out += '.';
    out += ' ';
  }
  out += `(${year}). `;
  const title = citation.title === null ? '' : sanitise(citation.title);
  if (title !== '') {
    out += title;
    if (!title.endsWith('.')) out += '.';
  }
  return out.trimEnd();
}

/** A citation as an MLA reference. */
export function toMla(citation: Citation): string {
  const authors = mlaAuthors(citation.authors);
  let out = '';
  if (authors !== '') {
    out += authors;
    if (!authors.endsWith('.')) out += '.';
    out += ' ';
  }
  const title = citation.title === null ? '' : sanitise(citation.title);
  if (title !== '') out += `"${title}" `;
  if (citation.year !== null) out += `${citation.year}.`;
  return out.trimEnd();
}

// ── The IPC surface ───────────────────────────────────────────────────

/**
 * Whether the Tauri bridge is present.
 *
 * Duplicated from `insightApi.ts` on purpose: importing it back from there
 * would close an import cycle to save a two-line predicate. Both copies
 * carry this note; if one changes, change both.
 */
function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Runs `real` when the Rust core is present, `fallback` when it is not.
 *
 * The browser path resolves honestly: there is no Rust core behind
 * `npm run dev`, so there is no document text to analyse and every analysis
 * reports `no_text`. It does **not** invent a result.
 */
async function callOrFake<T>(real: () => Promise<unknown>, fallback: () => Promise<T>): Promise<T> {
  if (!isTauri()) return fallback();
  return (await real()) as T;
}

function fail(field: string, expected: string): never {
  throw new Error(`analysis: ${field} must be ${expected}`);
}

function str(value: unknown, field: string): string {
  if (typeof value !== 'string') fail(field, 'a string');
  return value;
}

function num(value: unknown, field: string): number {
  if (typeof value !== 'number' || Number.isNaN(value)) fail(field, 'a number');
  return value;
}

function bool(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') fail(field, 'a boolean');
  return value;
}

function arr(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) fail(field, 'an array');
  return value;
}

function numArr(value: unknown, field: string): number[] {
  return arr(value, field).map((item, index) => num(item, `${field}[${index}]`));
}

function strArr(value: unknown, field: string): string[] {
  return arr(value, field).map((item, index) => str(item, `${field}[${index}]`));
}

function optNum(value: unknown, field: string): number | null {
  if (value === null || value === undefined) return null;
  return num(value, field);
}

function optStr(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  return str(value, field);
}

function isClaimKind(value: unknown): value is ClaimKind {
  return value === 'claim' || value === 'evidence' || value === 'hedge';
}

function parseRelatedConcept(raw: unknown, field: string): RelatedConcept {
  if (!isRecord(raw)) fail(field, 'an object');
  const related = arr(raw.related, `${field}.related`).map((item, index) => {
    const pair = arr(item, `${field}.related[${index}]`);
    if (pair.length !== 2) fail(`${field}.related[${index}]`, 'a pair');
    const entry: readonly [string, number] = [
      str(pair[0], `${field}.related[${index}][0]`),
      num(pair[1], `${field}.related[${index}][1]`),
    ];
    return entry;
  });
  return {
    term: str(raw.term, `${field}.term`),
    related,
    pages: numArr(raw.pages, `${field}.pages`),
  };
}

function parseCollectionSuggestion(raw: unknown, field: string): CollectionSuggestion {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    name: str(raw.name, `${field}.name`),
    reason: str(raw.reason, `${field}.reason`),
  };
}

function parseClaim(raw: unknown, field: string): Claim {
  if (!isRecord(raw)) fail(field, 'an object');
  const kind = raw.kind;
  if (!isClaimKind(kind)) fail(`${field}.kind`, "'claim', 'evidence' or 'hedge'");
  return {
    page_number: num(raw.page_number, `${field}.page_number`),
    text: str(raw.text, `${field}.text`),
    marker: str(raw.marker, `${field}.marker`),
    kind,
  };
}

function parseSentiment(raw: unknown, field: string): Sentiment {
  if (!isRecord(raw)) fail(field, 'an object');
  const method = raw.method;
  if (method !== 'lexicon') fail(`${field}.method`, "'lexicon'");
  return {
    score: num(raw.score, `${field}.score`),
    positive_hits: num(raw.positive_hits, `${field}.positive_hits`),
    negative_hits: num(raw.negative_hits, `${field}.negative_hits`),
    method,
  };
}

function parseIndexEntry(raw: unknown, field: string): IndexEntry {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    term: str(raw.term, `${field}.term`),
    pages: numArr(raw.pages, `${field}.pages`),
    score: num(raw.score, `${field}.score`),
  };
}

function parseCitation(raw: unknown, field: string): Citation {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    key: str(raw.key, `${field}.key`),
    authors: strArr(raw.authors, `${field}.authors`),
    year: optNum(raw.year, `${field}.year`),
    title: optStr(raw.title, `${field}.title`),
    raw: str(raw.raw, `${field}.raw`),
    page_number: num(raw.page_number, `${field}.page_number`),
  };
}

function parsePaperCheck(raw: unknown, field: string): PaperCheck {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    id: str(raw.id, `${field}.id`),
    label: str(raw.label, `${field}.label`),
    present: bool(raw.present, `${field}.present`),
    detail: str(raw.detail, `${field}.detail`),
  };
}

/**
 * Parses one analysis result.
 *
 * The two arms are checked, not guessed: an unknown status is a malformed
 * payload, and defaulting it to `no_text` would quietly tell the reader the
 * document was never indexed when it very nearly was.
 */
function parseInsight<T>(
  raw: unknown,
  field: string,
  parseValue: (value: unknown) => T,
): Insight<T> {
  if (!isRecord(raw)) fail(field, 'an object');
  const status = str(raw.status, `${field}.status`);
  switch (status) {
    case 'analysed':
      return { status: 'analysed', value: parseValue(raw.value) };
    case 'no_text':
      return { status: 'no_text' };
    default:
      fail(`${field}.status`, "'analysed' or 'no_text'");
  }
}

/** The browser fallback for every analysis: no text, and no invented text. */
function noText<T>(): Promise<Insight<T>> {
  return Promise.resolve({ status: 'no_text' });
}

/** The terms that appear together in the document, and the pages they share. */
export async function analysisRelatedConcepts(params: {
  documentId: string;
  limit: number;
}): Promise<Insight<RelatedConcept[]>> {
  const raw = await callOrFake(
    () =>
      invoke('analysis_related_concepts', {
        document_id: params.documentId,
        limit: params.limit,
      }),
    () => noText<RelatedConcept[]>(),
  );
  return parseInsight(raw, 'relatedConcepts', (value) =>
    arr(value, 'relatedConcepts').map((item, index) =>
      parseRelatedConcept(item, `relatedConcepts[${index}]`),
    ),
  );
}

/** The collections the document could be filed under, and the rule for each. */
export async function analysisSuggestCollections(params: {
  documentId: string;
}): Promise<Insight<CollectionSuggestion[]>> {
  const raw = await callOrFake(
    () => invoke('analysis_suggest_collections', { document_id: params.documentId }),
    () => noText<CollectionSuggestion[]>(),
  );
  return parseInsight(raw, 'collections', (value) =>
    arr(value, 'collections').map((item, index) =>
      parseCollectionSuggestion(item, `collections[${index}]`),
    ),
  );
}

/** How positive or negative the document reads, by a word list. */
export async function analysisSentiment(params: {
  documentId: string;
}): Promise<Insight<Sentiment>> {
  const raw = await callOrFake(
    () => invoke('analysis_sentiment', { document_id: params.documentId }),
    () => noText<Sentiment>(),
  );
  return parseInsight(raw, 'sentiment', (value) => parseSentiment(value, 'sentiment'));
}

/** The sentences that argue a point, support one, or qualify one. */
export async function analysisClaims(params: { documentId: string }): Promise<Insight<Claim[]>> {
  const raw = await callOrFake(
    () => invoke('analysis_claims', { document_id: params.documentId }),
    () => noText<Claim[]>(),
  );
  return parseInsight(raw, 'claims', (value) =>
    arr(value, 'claims').map((item, index) => parseClaim(item, `claims[${index}]`)),
  );
}

/** An index of the document's terms and the pages they are on. */
export async function analysisAutoIndex(params: {
  documentId: string;
  limit: number;
}): Promise<Insight<IndexEntry[]>> {
  const raw = await callOrFake(
    () => invoke('analysis_auto_index', { document_id: params.documentId, limit: params.limit }),
    () => noText<IndexEntry[]>(),
  );
  return parseInsight(raw, 'index', (value) =>
    arr(value, 'index').map((item, index) => parseIndexEntry(item, `index[${index}]`)),
  );
}

/** The references the document cites, parsed out of its text. */
export async function analysisExtractCitations(params: {
  documentId: string;
}): Promise<Insight<Citation[]>> {
  const raw = await callOrFake(
    () => invoke('analysis_extract_citations', { document_id: params.documentId }),
    () => noText<Citation[]>(),
  );
  return parseInsight(raw, 'citations', (value) =>
    arr(value, 'citations').map((item, index) => parseCitation(item, `citations[${index}]`)),
  );
}

/** What a research paper is expected to have, and whether this one has it. */
export async function analysisPaperChecklist(params: {
  documentId: string;
}): Promise<Insight<PaperCheck[]>> {
  const raw = await callOrFake(
    () => invoke('analysis_paper_checklist', { document_id: params.documentId }),
    () => noText<PaperCheck[]>(),
  );
  return parseInsight(raw, 'paperChecklist', (value) =>
    arr(value, 'paperChecklist').map((item, index) =>
      parsePaperCheck(item, `paperChecklist[${index}]`),
    ),
  );
}

export type { Insight };

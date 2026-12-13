/**
 * The narration tools: what to read, how to pace it, and how to write it out
 * (features 303–331, 355–360).
 *
 * Pure domain logic. No React, no Tauri, no DOM — the components and the IPC
 * wrappers are built on these, and the tests drive them directly.
 *
 * ## The shapes, and why they are shaped this way
 *
 * - **A skip rule is a closed set.** "Skip the headers" is a specific thing,
 *   not a pattern, and a set of three names cannot grow a fourth by accident.
 *   A rule that matched a regex would be a different feature with different
 *   failure modes.
 * - **A pause is a number of milliseconds, and the number is decided by the
 *   punctuation.** Not a table of strings: the sentence says where it ends,
 *   and the pause follows from that.
 * - **An export is a plan.** The reader chooses a format, a quality, whether
 *   to keep the chapters, and where the file goes; the plan is complete before
 *   anything is written, so the panel can show what is going to happen.
 * - **A waveform is a shape, not a picture.** A series of levels in, a series
 *   of bars out, so the drawing is a rendering decision and the arithmetic is
 *   testable.
 *
 * ## The number expansion is a function, not a table
 *
 * There is no table of a thousand numbers. There is a function that turns 1234
 * into "one thousand two hundred and thirty-four", and the same function with
 * an ordinal suffix turns 3 into "third". The Rust core has the same function
 * — the two must agree, because the rules are applied on both sides of the
 * wire and a reader who sees one number in the panel and hears another in the
 * audio has found a bug.
 */

// ── Skip rules ──────────────────────────────────────────────────────────

/** What the reader has asked not to be read. */
export type SkipTarget = 'page_number' | 'running_header' | 'footnote';

/** One rule: a thing to leave out, and whether to leave it out. */
export interface SkipRule {
  readonly target: SkipTarget;
  readonly enabled: boolean;
}

/** The closed set of things that can be skipped. */
export const SKIP_TARGETS: readonly SkipTarget[] = ['page_number', 'running_header', 'footnote'];

/**
 * The rules as they start out.
 *
 * Page numbers and running headers are skipped because they are never part of
 * the argument, and hearing them once a page is the single most common
 * complaint about read-aloud. Footnotes are **not** skipped by default: a
 * reader who wants them skipped can say so, and a reader who wants them read
 * should not have to find a setting to stop them being read.
 */
export const DEFAULT_SKIP_RULES: readonly SkipRule[] = [
  { target: 'page_number', enabled: true },
  { target: 'running_header', enabled: true },
  { target: 'footnote', enabled: false },
];

/** The label each skip target gets. */
export function skipTargetLabel(target: SkipTarget): string {
  switch (target) {
    case 'page_number':
      return 'Page numbers';
    case 'running_header':
      return 'Running headers';
    case 'footnote':
      return 'Footnotes';
    default: {
      const _exhaustive: never = target;
      return _exhaustive;
    }
  }
}

/**
 * Whether a rule is on.
 *
 * A rule that is not in the list at all counts as off: a caller that has not
 * been given the reader's rules has not been given permission to skip
 * anything.
 */
export function isSkipRuleEnabled(rules: readonly SkipRule[], target: SkipTarget): boolean {
  return rules.some((rule) => rule.target === target && rule.enabled);
}

/**
 * The first line of a page's text, trimmed.
 *
 * The running header is the first thing on the page, so this is what a header
 * is compared against.
 */
export function firstLine(text: string): string {
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed !== '') return trimmed;
  }
  return '';
}

/**
 * The lines that appear at the top of more than one page.
 *
 * A running header is defined by repetition, not by looking like a header: the
 * same line at the top of several pages is a header whatever it says. A title
 * that appears once is not.
 */
export function repeatedHeaders(pages: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const page of pages) {
    const line = firstLine(page);
    if (line === '') continue;
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  const repeated: string[] = [];
  for (const [line, count] of counts) {
    if (count > 1) repeated.push(line);
  }
  return repeated;
}

/**
 * Whether a line is a page number.
 *
 * A bare number on its own line. The number of the page and nothing else —
 * a table row of numbers has other things on it, and a line that is only a
 * number inside a table is a coincidence this rule cannot see.
 */
export function isPageNumberLine(line: string): boolean {
  return /^\s*\d{1,4}\s*$/.test(line);
}

/**
 * Whether a line begins with a footnote marker.
 *
 * A number followed by a full stop or a bracket, or an asterisk. The marker
 * has to be followed by something: a line that is just "1." is more likely a
 * numbered heading than a footnote.
 */
export function isFootnoteLine(line: string): boolean {
  return /^\s*(?:\d{1,3}[.)]|\*)\s+\S/.test(line);
}

/** What the skip rules need to know about a page. */
export interface SkipOptions {
  /**
   * The lines that repeat at the top of the document's pages.
   *
   * From {@link repeatedHeaders}. A header can only be recognised as one by
   * being seen more than once, and a single page on its own cannot know that.
   */
  readonly headers?: readonly string[];
}

/**
 * The page's text with the skipped parts left out.
 *
 * The order matters. The running header is the *first* line of the page as it
 * was, so it is recognised before anything else is removed; the footnote
 * block is at the *foot*, so it is found by walking backwards from the end.
 */
export function applySkipRules(
  text: string,
  rules: readonly SkipRule[],
  options: SkipOptions = {},
): string {
  const lines = text.split('\n');
  const headers = options.headers ?? [];

  const removeHeaders = isSkipRuleEnabled(rules, 'running_header');
  const removeNumbers = isSkipRuleEnabled(rules, 'page_number');
  const removeFootnotes = isSkipRuleEnabled(rules, 'footnote');

  const header = firstLine(text);
  const headerIsRepeated = removeHeaders && header !== '' && headers.includes(header);

  // The footnote block: the run of marked lines at the foot of the page.
  let footnoteStart = lines.length;
  if (removeFootnotes) {
    let index = lines.length;
    while (index > 0) {
      const line = lines[index - 1].trim();
      if (line === '') {
        index -= 1;
        continue;
      }
      if (!isFootnoteLine(line)) break;
      index -= 1;
    }
    if (index < lines.length) footnoteStart = index;
  }

  const kept: string[] = [];
  lines.forEach((line, index) => {
    if (headerIsRepeated && index === 0) return;
    if (removeNumbers && isPageNumberLine(line)) return;
    if (index >= footnoteStart) return;
    kept.push(line);
  });
  return kept.join('\n');
}

// ── Pacing ──────────────────────────────────────────────────────────────

/** How long a pause lasts at each kind of punctuation, in milliseconds. */
export const PUNCTUATION_PAUSE_MS = {
  /** No pause: the sentence did not end at punctuation. */
  none: 0,
  /** A comma or a semicolon: a breath, not a full stop. */
  clause: 250,
  /** A full stop, a question mark or an exclamation mark. */
  sentence: 500,
} as const;

/** The gap between two paragraphs, in milliseconds. */
export const PARAGRAPH_GAP_MS = 900;

/** How the narrator is paced. */
export interface PacingSettings {
  /** Whether punctuation is paused at at all. */
  readonly pauseAtPunctuation: boolean;
  /** The gap between paragraphs, in milliseconds. */
  readonly paragraphGapMs: number;
  /** Whether a long sentence is split so the voice can breathe. */
  readonly splitLongSentences: boolean;
  /** The longest sentence read before it is split, in words. */
  readonly maxSentenceWords: number;
}

/** The pacing as it starts out. */
export const DEFAULT_PACING: PacingSettings = {
  pauseAtPunctuation: true,
  paragraphGapMs: PARAGRAPH_GAP_MS,
  splitLongSentences: true,
  maxSentenceWords: 28,
};

/**
 * How long the pause after this sentence is.
 *
 * Decided by the punctuation the sentence ends with, and by nothing else: a
 * sentence that ends in a comma gets a clause pause and one that ends in a
 * full stop gets a sentence pause. A sentence with no final punctuation gets
 * none.
 */
export function punctuationPauseMs(
  sentence: string,
  settings: PacingSettings = DEFAULT_PACING,
): number {
  if (!settings.pauseAtPunctuation) return 0;
  const trimmed = sentence.trim();
  if (trimmed === '') return 0;
  const last = trimmed.charAt(trimmed.length - 1);
  if (last === '.' || last === '!' || last === '?' || last === '…') {
    return PUNCTUATION_PAUSE_MS.sentence;
  }
  if (last === ',' || last === ';' || last === ':') {
    return PUNCTUATION_PAUSE_MS.clause;
  }
  return PUNCTUATION_PAUSE_MS.none;
}

/**
 * The gap between two paragraphs.
 *
 * Separate from the punctuation pause because the two are different facts: a
 * sentence may end with a full stop and still be in the middle of a paragraph,
 * and a paragraph break is worth more than a full stop whether or not the
 * paragraph's last sentence happened to end in one.
 */
export function paragraphGapMs(settings: PacingSettings = DEFAULT_PACING): number {
  return Math.max(0, settings.paragraphGapMs);
}

/** A clause mark a sentence can be broken after. */
const CLAUSE_MARK = /[;:,—–]$/;

/**
 * Splits a long sentence so the voice catches its breath.
 *
 * The break is made at a clause mark where one is available within the limit,
 * and at the word limit where one is not. The punctuation stays with the part
 * it ends, so "the first clause, and the second" does not become "the first
 * clause and, the second".
 *
 * A sentence that is already short enough is returned unchanged, as one part.
 */
export function splitLongSentence(sentence: string, maxWords: number): string[] {
  const trimmed = sentence.trim();
  if (trimmed === '') return [];

  const words = trimmed.split(/\s+/);
  if (maxWords <= 0 || words.length <= maxWords) return [trimmed];

  const parts: string[] = [];
  let start = 0;
  while (words.length - start > maxWords) {
    let end = start + maxWords;
    for (let candidate = end; candidate > start + 1; candidate -= 1) {
      if (CLAUSE_MARK.test(words[candidate - 1])) {
        end = candidate;
        break;
      }
    }
    parts.push(words.slice(start, end).join(' '));
    start = end;
  }
  parts.push(words.slice(start).join(' '));
  return parts.filter((part) => part !== '');
}

/**
 * The sentences of a page, split and paced.
 *
 * The text is split into sentences first, then any sentence that is too long
 * is broken. A page with no sentences in it yields none, rather than a
 * sentence made of the whole page.
 */
export function pacedSentences(text: string, settings: PacingSettings = DEFAULT_PACING): string[] {
  const sentences = splitSentences(text);
  if (!settings.splitLongSentences) return sentences;
  const parts: string[] = [];
  for (const sentence of sentences) {
    parts.push(...splitLongSentence(sentence, settings.maxSentenceWords));
  }
  return parts;
}

/**
 * Splits a page's text into sentences.
 *
 * A line break is **not** a boundary: PDF extraction wraps lines mid-sentence
 * on every paragraph, so treating a newline as punctuation would shred every
 * paragraph into fragments. Only a terminal mark ends a sentence.
 */
export function splitSentences(text: string): string[] {
  const source = text.replace(/\s+/g, ' ').trim();
  if (source === '') return [];

  const sentences: string[] = [];
  let start = 0;
  for (let index = 0; index < source.length; index += 1) {
    const ch = source.charAt(index);
    if (ch !== '.' && ch !== '!' && ch !== '?' && ch !== '…') continue;
    // Absorb a run of marks, so "Really?!" is one break.
    let end = index;
    while (end + 1 < source.length && '.!?"…'.includes(source.charAt(end + 1))) end += 1;
    // Absorb a closing quote or bracket.
    while (end + 1 < source.length && ')]}"\''.includes(source.charAt(end + 1))) end += 1;

    const candidate = source.slice(start, end + 1).trim();
    if (candidate !== '') sentences.push(candidate);
    start = end + 1;
    index = end;
  }
  const tail = source.slice(start).trim();
  if (tail !== '') sentences.push(tail);
  return sentences;
}

// ── Numbers ─────────────────────────────────────────────────────────────

/** The words for the digits, zero through nineteen. */
const ONES = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
] as const;

/** The words for the tens. */
const TENS = [
  '',
  '',
  'twenty',
  'thirty',
  'forty',
  'fifty',
  'sixty',
  'seventy',
  'eighty',
  'ninety',
] as const;

/** The names of the thousands, millions, billions and trillions. */
const SCALES = ['', 'thousand', 'million', 'billion', 'trillion'] as const;

/** The irregular ordinals below twenty. */
const ORDINAL_SMALL = [
  'zeroth',
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
  'eleventh',
  'twelfth',
  'thirteenth',
  'fourteenth',
  'fifteenth',
  'sixteenth',
  'seventeenth',
  'eighteenth',
  'nineteenth',
] as const;

/** The irregular ordinal tens. */
const ORDINAL_TENS = [
  '',
  '',
  'twentieth',
  'thirtieth',
  'fortieth',
  'fiftieth',
  'sixtieth',
  'seventieth',
  'eightieth',
  'ninetieth',
] as const;

/** The ordinal forms of the scale words. */
const ORDINAL_SCALES = ['', 'thousandth', 'millionth', 'billionth', 'trillionth'] as const;

/** The words for a number below one hundred. */
function underHundred(value: number): string {
  if (value < 20) return ONES[value];
  const tens = Math.floor(value / 10);
  const unit = value % 10;
  if (unit === 0) return TENS[tens];
  return `${TENS[tens]}-${ONES[unit]}`;
}

/** The words for a group of one to nine hundred and ninety-nine. */
function groupWords(group: number): string {
  const hundreds = Math.floor(group / 100);
  const rest = group % 100;
  if (hundreds === 0) return underHundred(rest);
  const head = `${ONES[hundreds]} hundred`;
  if (rest === 0) return head;
  return `${head} and ${underHundred(rest)}`;
}

/**
 * A number in words.
 *
 * 1234 becomes "one thousand two hundred and thirty-four"; 0 becomes "zero";
 * a negative number is prefixed with "minus". The "and" joins the hundreds to
 * the rest of their group and never joins two groups.
 */
export function expandNumber(value: number): string {
  if (!Number.isFinite(value)) return '';
  const rounded = Math.trunc(value);
  if (rounded === 0) return 'zero';

  const negative = rounded < 0;
  let magnitude = Math.abs(rounded);

  const groups: number[] = [];
  while (magnitude > 0) {
    groups.push(magnitude % 1000);
    magnitude = Math.floor(magnitude / 1000);
  }

  const parts: string[] = [];
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index];
    if (group === 0) continue;
    const name = groupWords(group);
    const scale = SCALES[index] ?? '';
    parts.push(scale === '' ? name : `${name} ${scale}`);
  }

  // The "and" before the last group when that group is under a hundred:
  // "one thousand and one", but "one thousand two hundred" — the hundreds
  // already carry their own "and".
  if (parts.length > 1 && groups[0] > 0 && groups[0] < 100) {
    parts[parts.length - 1] = `and ${parts[parts.length - 1]}`;
  }

  const joined = parts.join(' ');
  return negative ? `minus ${joined}` : joined;
}

/** The ordinal form of a single word, or of a hyphenated pair. */
function ordinaliseWord(word: string): string {
  const hyphenated = word.split('-');
  if (hyphenated.length > 1) {
    const last = hyphenated[hyphenated.length - 1];
    hyphenated[hyphenated.length - 1] = ordinaliseWord(last);
    return hyphenated.join('-');
  }
  const ones = ONES.indexOf(word as (typeof ONES)[number]);
  if (ones >= 0) return ORDINAL_SMALL[ones];
  const tens = TENS.indexOf(word as (typeof TENS)[number]);
  if (tens > 0) return ORDINAL_TENS[tens];
  const scales = SCALES.indexOf(word as (typeof SCALES)[number]);
  if (scales > 0) return ORDINAL_SCALES[scales];
  return word;
}

/**
 * A number in words, as an ordinal.
 *
 * 3 becomes "third", 21 becomes "twenty-first", 101 becomes "one hundred and
 * first", 1000 becomes "one thousandth".
 */
export function expandOrdinal(value: number): string {
  if (!Number.isFinite(value)) return '';
  const rounded = Math.trunc(value);
  if (rounded < 0) return `minus ${expandOrdinal(-rounded)}`;
  if (rounded < 20) return ORDINAL_SMALL[rounded];
  if (rounded < 100) {
    const tens = Math.floor(rounded / 10);
    const unit = rounded % 10;
    if (unit === 0) return ORDINAL_TENS[tens];
    return `${TENS[tens]}-${ORDINAL_SMALL[unit]}`;
  }

  const words = expandNumber(rounded).split(' ');
  words[words.length - 1] = ordinaliseWord(words[words.length - 1]);
  return words.join(' ');
}

/**
 * Expands the numerals in a text into words.
 *
 * "1,234" becomes "one thousand two hundred and thirty-four" and "3rd"
 * becomes "third". A decimal is read digit by digit after the point, which is
 * how people say them.
 */
export function expandNumbers(text: string): string {
  return text.replace(
    /\b(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(st|nd|rd|th)?\b/gi,
    (_match, raw: string, suffix: string | undefined) => {
      if (raw.includes(',')) {
        const digits = raw.replace(/,/g, '');
        const value = Number.parseInt(digits, 10);
        if (!Number.isFinite(value)) return raw;
        return suffix ? expandOrdinal(value) : expandNumber(value);
      }
      if (raw.includes('.')) {
        const [whole, fraction] = raw.split('.');
        const value = Number.parseInt(whole, 10);
        const head = Number.isFinite(value) ? expandNumber(value) : whole;
        const digits = fraction
          .split('')
          .map((digit) => ONES[Number.parseInt(digit, 10)] ?? digit)
          .join(' ');
        return `${head} point ${digits}`;
      }
      const value = Number.parseInt(raw, 10);
      if (!Number.isFinite(value)) return raw;
      return suffix ? expandOrdinal(value) : expandNumber(value);
    },
  );
}

// ── The export ──────────────────────────────────────────────────────────

/** The file formats the reader can export to. */
export type ExportFormat = 'wav' | 'mp3' | 'm4b';

/** How good the compressed file should be. */
export type ExportQuality = 'low' | 'standard' | 'high';

/** The formats, in the order the panel shows them. */
export const EXPORT_FORMATS: readonly ExportFormat[] = ['wav', 'mp3', 'm4b'];

/** The qualities, in the order the panel shows them. */
export const EXPORT_QUALITIES: readonly ExportQuality[] = ['low', 'standard', 'high'];

/** The label each format gets. */
export function exportFormatLabel(format: ExportFormat): string {
  switch (format) {
    case 'wav':
      return 'WAV — uncompressed';
    case 'mp3':
      return 'MP3 — compressed';
    case 'm4b':
      return 'M4B — audiobook with chapters';
    default: {
      const _exhaustive: never = format;
      return _exhaustive;
    }
  }
}

/** The label each quality gets, with the bitrate it means. */
export function exportQualityLabel(quality: ExportQuality): string {
  switch (quality) {
    case 'low':
      return 'Low — 96 kbps';
    case 'standard':
      return 'Standard — 192 kbps';
    case 'high':
      return 'High — 320 kbps';
    default: {
      const _exhaustive: never = quality;
      return _exhaustive;
    }
  }
}

/** The bitrate each quality means, in kilobits per second. */
export const EXPORT_QUALITY_BITRATES: Readonly<Record<ExportQuality, number>> = {
  low: 96,
  standard: 192,
  high: 320,
};

/** What the reader has chosen for an export. */
export interface ExportSettings {
  /** The file format. */
  readonly format: ExportFormat;
  /** The quality of the compressed file. */
  readonly quality: ExportQuality;
  /** Whether the chapter markers are kept. */
  readonly chapters: boolean;
  /** Whether the cover image is embedded. */
  readonly cover: boolean;
  /** Whether every open document is exported. */
  readonly batch: boolean;
}

/** The export settings as they start out. */
export const DEFAULT_EXPORT_SETTINGS: ExportSettings = {
  format: 'wav',
  quality: 'standard',
  chapters: true,
  cover: false,
  batch: false,
};

/**
 * The name of the exported file.
 *
 * The title is the reader's document title, which can hold anything at all, and
 * a file name cannot. The characters that are illegal in a file name are
 * replaced rather than removed, so "Notes: part 1" becomes "Notes- part 1"
 * rather than "Notes part 1" with a piece missing.
 */
export function exportFileName(title: string, format: ExportFormat): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  const stem = cleaned === '' ? 'narration' : cleaned;
  return `${stem}.${format}`;
}

/**
 * The bitrate of a quality, written with its unit.
 *
 * "192 kbps" — never "192", because a bare number on a panel is a number the
 * reader has to guess the unit of.
 */
export function bitrateLabel(quality: ExportQuality): string {
  return `${EXPORT_QUALITY_BITRATES[quality]} kbps`;
}

// ── The waveform ────────────────────────────────────────────────────────

/**
 * The level of each word of a sentence, from its length.
 *
 * A **word-length** profile, not a measured amplitude profile: the synthesiser
 * emits a waveform and not an alignment, and nothing offline measures where
 * inside a sentence a word falls. The profile therefore says how long each
 * word is, which is what the voice will roughly take to say it.
 */
export function wordLevels(text: string): number[] {
  const words = text
    .trim()
    .split(/\s+/)
    .filter((word) => word !== '');
  if (words.length === 0) return [];
  const longest = words.reduce((max, word) => Math.max(max, word.length), 1);
  return words.map((word) => word.length / longest);
}

/**
 * The bars of a waveform, from a series of levels.
 *
 * Each bar is the **peak** of the levels it covers, not their average: a
 * waveform that averaged the peaks away would show a flat line for a
 * sentence with one loud word in it, which is the opposite of what a waveform
 * is for.
 */
export function waveformBars(levels: readonly number[], buckets: number): number[] {
  if (buckets <= 0) return [];
  if (levels.length === 0) return new Array<number>(buckets).fill(0);

  const bars: number[] = [];
  for (let index = 0; index < buckets; index += 1) {
    const from = Math.floor((index * levels.length) / buckets);
    const to = Math.max(from + 1, Math.floor(((index + 1) * levels.length) / buckets));
    let peak = 0;
    for (let level = from; level < to && level < levels.length; level += 1) {
      peak = Math.max(peak, levels[level]);
    }
    bars.push(Math.min(1, Math.max(0, peak)));
  }
  return bars;
}

/**
 * Where a bar sits in the sentence, as a fraction from 0 to 1.
 *
 * The inverse of {@link waveformBars}: a click at a point on the waveform
 * becomes a position in the sentence.
 */
export function positionForBar(buckets: number, bar: number): number {
  if (buckets <= 0) return 0;
  const clamped = Math.min(buckets - 1, Math.max(0, bar));
  return (clamped + 0.5) / buckets;
}

// ── The speed ───────────────────────────────────────────────────────────

/** The slowest speed the narrator will read at. */
export const MIN_SPEED = 0.5;

/** The fastest speed the narrator will read at. */
export const MAX_SPEED = 3;

/**
 * The speed one step away from `speed`.
 *
 * The grid is the backend's: the speed is stored as a step out of twenty, so
 * 0.05 is exactly representable and two speeds are always comparable. A
 * slider that lands between two steps would be a speed the backend rounds
 * away, and the reader would see one number and hear another.
 */
export function neighbourSpeed(speed: number, direction: -1 | 1): number {
  const step = Math.round(speed * 20);
  const next = Math.min(60, Math.max(10, step + direction));
  return next / 20;
}

// ── The history ──────────────────────────────────────────────────────────

/** One stretch of reading. */
export interface HistoryRow {
  readonly id: string;
  readonly documentId: string;
  readonly page: number;
  readonly startedAtMs: number;
  readonly durationMs: number;
  readonly sentences: number;
  readonly text: string;
}

/** How long a duration lasts, written with its unit.
 *
 * "2 min 5 s" and "12 s", never "125" and never "2:05": the reader reads a
 * number without a unit as a count of something else.
 */
export function durationLabel(milliseconds: number): string {
  const safe = Math.max(0, Math.floor(milliseconds));
  if (safe < 1000) return `${safe} ms`;
  const seconds = Math.floor(safe / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} min ${seconds % 60} s`;
}

/**
 * How long ago something happened, written with its unit.
 */
export function relativeLabel(startedAtMs: number, now: number): string {
  const elapsed = Math.max(0, now - startedAtMs);
  if (elapsed < 60_000) return 'just now';
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

/**
 * The row the history list shows.
 *
 * Every number in it carries its unit: the page, the number of sentences and
 * the length of time.
 */
export function historyRowLabel(row: HistoryRow): string {
  const sentences = row.sentences === 1 ? '1 sentence' : `${row.sentences} sentences`;
  return `page ${row.page} · ${sentences} · ${durationLabel(row.durationMs)}`;
}

/**
 * The sentence a history row shows, shortened for a list.
 *
 * A history row is a line in a list, not a paragraph, and a row that wraps
 * over three lines pushes the next row off the panel.
 */
export function historyPreview(text: string, limit = 80): string {
  const trimmed = text.trim().replace(/\s+/g, ' ');
  if (trimmed.length <= limit) return trimmed;
  return `${trimmed.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

// ── The pronunciation dictionary ────────────────────────────────────────

/** The kinds of pronunciation rule. */
export type PronunciationRuleKind = 'exact' | 'regex' | 'number';

/** One pronunciation rule, as the backend holds it. */
export interface PronunciationRule {
  readonly id: string;
  readonly pattern: string;
  readonly replacement: string;
  readonly kind: PronunciationRuleKind;
  readonly enabled: boolean;
}

/** The kinds of rule, in the order the panel shows them. */
export const PRONUNCIATION_RULE_KINDS: readonly PronunciationRuleKind[] = [
  'exact',
  'regex',
  'number',
];

/** The label each kind gets. */
export function pronunciationRuleKindLabel(kind: PronunciationRuleKind): string {
  switch (kind) {
    case 'exact':
      return 'Word';
    case 'regex':
      return 'Pattern';
    case 'number':
      return 'Number';
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

/**
 * Reads an IPC payload as a pronunciation rule, or `null` if it is not one.
 *
 * `unknown` stops here. A rule whose kind is not one of the three would
 * otherwise reach the renderer as a string the switch does not know, and the
 * panel would draw a rule that does nothing.
 */
export function parsePronunciationRule(value: unknown): PronunciationRule | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;

  if (typeof raw.id !== 'string' || raw.id === '') return null;
  if (typeof raw.pattern !== 'string') return null;
  if (typeof raw.replacement !== 'string') return null;
  if (typeof raw.kind !== 'string') return null;
  if (!PRONUNCIATION_RULE_KINDS.includes(raw.kind as PronunciationRuleKind)) return null;
  if (typeof raw.enabled !== 'boolean') return null;

  return {
    id: raw.id,
    pattern: raw.pattern,
    replacement: raw.replacement,
    kind: raw.kind as PronunciationRuleKind,
    enabled: raw.enabled,
  };
}

/**
 * What a rule does, in one line.
 *
 * A rule that matches nothing is a no-op rather than an error, so the panel
 * says what the rule *is* rather than claiming it works.
 */
export function pronunciationRuleSummary(rule: PronunciationRule): string {
  if (rule.kind === 'number') return 'Numbers are read as words';
  if (rule.pattern === '') return 'Matches nothing yet';
  return `“${rule.pattern}” is read as “${rule.replacement}”`;
}

// ── The wire shapes ─────────────────────────────────────────────────────

/**
 * One sentence of a page, as the narrator reads it.
 *
 * The segments come from the **backend's** own segmentation rather than from
 * a second segmentation in the browser: the narrator and the panel have to
 * agree about which sentence is number three, or the queue shows one sentence
 * and the voice reads another.
 */
export interface NarrationSegment {
  /** The 1-based page the sentence is on. */
  readonly page: number;
  /** The sentence's ordinal on that page. */
  readonly index: number;
  /** The sentence as it will be spoken. */
  readonly text: string;
  /** Where the sentence starts on the page, in UTF-16 code units. */
  readonly start: number;
  /** Where it ends. */
  readonly end: number;
}

/** Reads an IPC payload as a {@link NarrationSegment}, or `null`. */
export function parseNarrationSegment(value: unknown): NarrationSegment | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.page !== 'number' || !Number.isFinite(raw.page)) return null;
  if (typeof raw.index !== 'number' || !Number.isFinite(raw.index)) return null;
  if (typeof raw.text !== 'string') return null;
  if (typeof raw.start !== 'number' || !Number.isFinite(raw.start)) return null;
  if (typeof raw.end !== 'number' || !Number.isFinite(raw.end)) return null;
  return {
    page: raw.page,
    index: raw.index,
    text: raw.text,
    start: raw.start,
    end: raw.end,
  };
}

/** What the engine can do, and what one sentence costs. */
export interface SelfTest {
  /** Whether a sentence can be spoken at all. */
  readonly available: boolean;
  /** The backend that would do it. */
  readonly backend: string;
  /** The provider doing the work. */
  readonly provider: string;
  /** Whether the speech model is installed. */
  readonly model_installed: boolean;
  /** Whether the text frontend is installed. */
  readonly frontend_installed: boolean;
  /** How long one short sentence took, in milliseconds. */
  readonly sample_ms: number | null;
  /** Why the engine cannot speak, when it cannot. */
  readonly reason: string | null;
  /** How many sentences are already cached on disk. */
  readonly cache_chunks: number;
}

/** Reads an IPC payload as a {@link SelfTest}, or `null`. */
export function parseSelfTest(value: unknown): SelfTest | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.available !== 'boolean') return null;
  if (typeof raw.backend !== 'string') return null;
  if (typeof raw.provider !== 'string') return null;
  if (typeof raw.model_installed !== 'boolean') return null;
  if (typeof raw.frontend_installed !== 'boolean') return null;
  if (raw.sample_ms !== null && typeof raw.sample_ms !== 'number') return null;
  if (raw.reason !== null && typeof raw.reason !== 'string') return null;
  if (typeof raw.cache_chunks !== 'number') return null;
  return {
    available: raw.available,
    backend: raw.backend,
    provider: raw.provider,
    model_installed: raw.model_installed,
    frontend_installed: raw.frontend_installed,
    sample_ms: raw.sample_ms,
    reason: raw.reason,
    cache_chunks: raw.cache_chunks,
  };
}

/** One chapter of a document: a range of pages. */
export interface ExportChapter {
  readonly title: string;
  readonly start_page: number;
  readonly end_page: number;
}

/** Reads an IPC payload as a list of chapters. */
export function parseExportChapters(value: unknown): ExportChapter[] {
  if (!Array.isArray(value)) return [];
  const chapters: ExportChapter[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const raw = entry as Record<string, unknown>;
    if (typeof raw.title !== 'string') continue;
    if (typeof raw.start_page !== 'number' || !Number.isFinite(raw.start_page)) continue;
    if (typeof raw.end_page !== 'number' || !Number.isFinite(raw.end_page)) continue;
    chapters.push({
      title: raw.title,
      start_page: raw.start_page,
      end_page: raw.end_page,
    });
  }
  return chapters;
}

/** How far an export has got. */
export type ExportJobState = 'queued' | 'running' | 'done' | 'failed';

/** One job in the export queue. */
export interface ExportJob {
  readonly id: string;
  readonly document_id: string;
  readonly document_title: string;
  readonly format: ExportFormat;
  readonly output_path: string;
  readonly state: ExportJobState;
  readonly error: string | null;
  readonly created_at: string;
}

/** Reads an IPC payload as a list of export jobs. */
export function parseExportJobs(value: unknown): ExportJob[] {
  if (!Array.isArray(value)) return [];
  const states: readonly ExportJobState[] = ['queued', 'running', 'done', 'failed'];
  const jobs: ExportJob[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const raw = entry as Record<string, unknown>;
    if (typeof raw.id !== 'string') continue;
    if (typeof raw.document_title !== 'string') continue;
    if (typeof raw.format !== 'string') continue;
    if (!EXPORT_FORMATS.includes(raw.format as ExportFormat)) continue;
    if (typeof raw.state !== 'string') continue;
    if (!states.includes(raw.state as ExportJobState)) continue;
    jobs.push({
      id: raw.id,
      document_id: typeof raw.document_id === 'string' ? raw.document_id : '',
      document_title: raw.document_title,
      format: raw.format as ExportFormat,
      output_path: typeof raw.output_path === 'string' ? raw.output_path : '',
      state: raw.state as ExportJobState,
      error: typeof raw.error === 'string' ? raw.error : null,
      created_at: typeof raw.created_at === 'string' ? raw.created_at : '',
    });
  }
  return jobs;
}

/** How an export ended. */
export type ExportOutcome =
  | {
      readonly kind: 'written';
      readonly path: string;
      readonly bytes: number;
      readonly chapters: number;
    }
  | { readonly kind: 'unavailable'; readonly reason: string };

/** Reads an IPC payload as an {@link ExportOutcome}. */
export function parseExportOutcome(value: unknown): ExportOutcome | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (raw.kind === 'written') {
    if (typeof raw.path !== 'string') return null;
    if (typeof raw.bytes !== 'number' || !Number.isFinite(raw.bytes)) return null;
    if (typeof raw.chapters !== 'number' || !Number.isFinite(raw.chapters)) return null;
    return { kind: 'written', path: raw.path, bytes: raw.bytes, chapters: raw.chapters };
  }
  if (raw.kind === 'unavailable') {
    if (typeof raw.reason !== 'string') return null;
    return { kind: 'unavailable', reason: raw.reason };
  }
  return null;
}

/** One stretch of reading, as the backend holds it. */
export interface NarrationHistoryEntry {
  readonly id: string;
  readonly document_id: string;
  readonly page: number;
  readonly started_at_ms: number;
  readonly started_at: string;
  readonly duration_ms: number;
  readonly sentences: number;
  readonly text: string;
}

/** Reads an IPC payload as a list of history entries. */
export function parseHistoryEntries(value: unknown): NarrationHistoryEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: NarrationHistoryEntry[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const raw = entry as Record<string, unknown>;
    if (typeof raw.id !== 'string') continue;
    if (typeof raw.document_id !== 'string') continue;
    if (typeof raw.page !== 'number' || !Number.isFinite(raw.page)) continue;
    if (typeof raw.started_at_ms !== 'number' || !Number.isFinite(raw.started_at_ms)) continue;
    if (typeof raw.started_at !== 'string') continue;
    if (typeof raw.duration_ms !== 'number' || !Number.isFinite(raw.duration_ms)) continue;
    if (typeof raw.sentences !== 'number' || !Number.isFinite(raw.sentences)) continue;
    if (typeof raw.text !== 'string') continue;
    entries.push({
      id: raw.id,
      document_id: raw.document_id,
      page: raw.page,
      started_at_ms: raw.started_at_ms,
      started_at: raw.started_at,
      duration_ms: raw.duration_ms,
      sentences: raw.sentences,
      text: raw.text,
    });
  }
  return entries;
}

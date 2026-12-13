/**
 * Reading-mode primitives: word counting, reading-time estimation, page
 * density, reading progress, paragraph segmentation and scroll targets
 * (features 132–137, 145–146).
 *
 * ## Feature numbers
 *
 * These follow `Plan.md`: **132** is the thin reading-progress bar, **133**
 * the estimated reading time, **134** the word count, **135** the character
 * count, **136** the page-by-page word density, **137** the reading-speed
 * calibration, **145** the typewriter auto-scroll and **146** the
 * paragraph-by-paragraph scroll. (A slice brief that numbers the progress bar
 * as 133 is off by one against `Plan.md`; the behaviour is the same either way.)
 *
 * ## Two numbers that look alike
 *
 * A word count and a reading speed are both plain `number`s, and they get
 * confused: `words / wpm` is minutes, `words * 60` is seconds, and a stray
 * `estimateReadingTime(250, 300)` compiles happily and reports "0 minutes"
 * because the arguments were swapped. So both are branded, and both brands
 * come from a *verifying* guard rather than an `as` cast — see
 * {@link isWordsPerMinute} and {@link isWordCount}.
 *
 * ## What a word is
 *
 * A run of letters and numbers, with internal hyphens and apostrophes kept
 * together, so "state-of-the-art" and "don't" are one word each while
 * "hello—world" is two. Emoji are not words. The tokenizer lives here rather
 * than in the bionic renderer because the word count, the page density and
 * the bionic renderer must all agree on what a word is: if they disagree, the
 * reading-time estimate and the words the reader is shown stop matching, and
 * the reader has no way to tell which one is lying.
 */

/**
 * A reading speed, in words per minute.
 *
 * Branded so it cannot be swapped with a word count, a duration in seconds or
 * a zoom level — all of which are also `number`s.
 */
export type WordsPerMinute = number & { readonly __brand: 'WordsPerMinute' };

/** A count of words. Branded so it cannot be swapped for a speed. */
export type WordCount = number & { readonly __brand: 'WordCount' };

/** A fraction of the way through something, in `[0, 1]`. */
export type ProgressFraction = number & { readonly __brand: 'ProgressFraction' };

/**
 * Slowest plausible reading speed, in words per minute.
 *
 * Below 60 a reader is not reading but flicking through, and an estimate
 * built on it would claim a short document takes hours.
 */
export const WPM_MIN = 60;

/**
 * Fastest plausible reading speed, in words per minute.
 *
 * Above 1200 the reader is scanning, not reading, and a per-minute estimate
 * built on it would claim a long book takes a couple of minutes.
 */
export const WPM_MAX = 1200;

/**
 * The speed used when a speed is missing or unusable.
 *
 * 250 wpm is a commonly cited average for silent reading of non-technical
 * prose. It is a *default*, not a measurement, which is why every estimate
 * that uses it carries the speed alongside it.
 */
const FALLBACK_WPM_VALUE = 250;

// ── Brands ──────────────────────────────────────────────────────────────

/**
 * Whether a value is a plausible reading speed.
 *
 * Verifies rather than asserts: a lying guard is worse than a cast, because
 * the bug then hides behind a name that says it is safe.
 */
export function isWordsPerMinute(value: unknown): value is WordsPerMinute {
  return (
    typeof value === 'number' && Number.isFinite(value) && value >= WPM_MIN && value <= WPM_MAX
  );
}

/** Whether a value is a plausible word count: a non-negative whole number. */
export function isWordCount(value: unknown): value is WordCount {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/**
 * Whether a value is a fraction in `[0, 1]`. */
export function isProgressFraction(value: unknown): value is ProgressFraction {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

/*
 * The brand is applied through a guard on an `unknown` rather than a cast,
 * and the `unknown` local is the important part: TypeScript can narrow
 * `unknown` to a guarded type, but it *cannot* narrow a plain `number` to an
 * intersection like `number & { __brand }`, because the intersection is a
 * subtype of `number` and the narrowing is dropped. Routing the value through
 * an `unknown` local is what makes the guard actually do its job.
 */

/** Brands a number as a reading speed, after checking it. */
function brandWpm(value: number): WordsPerMinute {
  const candidate: unknown = value;
  return isWordsPerMinute(candidate) ? candidate : brandWpm(FALLBACK_WPM_VALUE);
}

/** Brands a number as a word count, after checking it. */
function brandWordCount(value: number): WordCount {
  const candidate: unknown = value;
  return isWordCount(candidate) ? candidate : brandWordCount(0);
}

/** Brands a number as a progress fraction, after checking it. */
function brandProgress(value: number): ProgressFraction {
  const candidate: unknown = value;
  return isProgressFraction(candidate) ? candidate : brandProgress(0);
}

/**
 * The speed assumed when the reader has not calibrated one (feature 133).
 *
 * Every estimate that uses it carries the speed alongside it, so a reader
 * always sees "at 250 wpm" next to the minutes.
 */
export const DEFAULT_WPM: WordsPerMinute = brandWpm(FALLBACK_WPM_VALUE);

/**
 * Builds a {@link WordsPerMinute}, clamping to the plausible range.
 *
 * The clamp is deliberate: the brand promises a value in `[60, 1200]`, so the
 * range is enforced once here and every consumer can trust it. A non-finite
 * input falls back to the default rather than becoming `NaN` and poisoning
 * every downstream estimate.
 */
export function wordsPerMinute(value: number): WordsPerMinute {
  const rounded = Number.isFinite(value) ? Math.round(value) : FALLBACK_WPM_VALUE;
  return brandWpm(Math.min(WPM_MAX, Math.max(WPM_MIN, rounded)));
}

/** Builds a {@link WordCount}: a non-negative whole number, or zero. */
export function wordCount(value: number): WordCount {
  const truncated = Number.isFinite(value) ? Math.trunc(value) : 0;
  return brandWordCount(Math.max(0, truncated));
}

/** Builds a {@link ProgressFraction}, clamped to `[0, 1]`. */
export function progressFraction(value: number): ProgressFraction {
  const clamped = Number.isFinite(value) ? value : 0;
  return brandProgress(Math.min(1, Math.max(0, clamped)));
}

// ── Words ───────────────────────────────────────────────────────────────

/**
 * A word inside a text, with its position in the source.
 *
 * The offsets are UTF-16 code units, because that is what `String.prototype
 * .slice` and the DOM's `Range` both use.
 */
export interface WordRun {
  /** The word exactly as it appears in the source. */
  readonly text: string;
  /** Start offset in the source, inclusive. */
  readonly start: number;
  /** End offset in the source, exclusive. */
  readonly end: number;
}

/**
 * The word pattern: letters and numbers, with *internal* hyphens and
 * apostrophes.
 *
 * The joiners must be internal. A leading or trailing hyphen is punctuation,
 * so "-well-known" is the word "well-known" followed by a dash, and a lone
 * "-" is not a word at all.
 */
const WORD_PATTERN = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;

/**
 * The words in a text, in order, with their offsets.
 *
 * The single definition of "a word" in this slice. The word count, the page
 * density and the bionic renderer all go through it, so they cannot disagree.
 */
export function wordRuns(text: string): WordRun[] {
  const runs: WordRun[] = [];
  for (const match of text.matchAll(WORD_PATTERN)) {
    const index = match.index;
    if (index === undefined) continue;
    runs.push({ text: match[0], start: index, end: index + match[0].length });
  }
  return runs;
}

/**
 * Counts the words in a text (feature 134).
 *
 * Emoji are not words, so "hi 👋 there" is two words. A hyphenated word is
 * one ("state-of-the-art"), and an em-dash-separated pair is two, because an
 * em dash is punctuation with spaces around it.
 */
export function countWords(text: string): WordCount {
  return wordCount(wordRuns(text).length);
}

// ── Reading time ────────────────────────────────────────────────────────

/**
 * A reading-time estimate, together with the assumption it was made under
 * (feature 133).
 *
 * The speed travels with the number on purpose: "12 minutes" means nothing
 * without knowing whether it was measured at 150 wpm or 400, and a reader who
 * cannot see the assumption cannot tell whether the estimate is about their
 * reading or about an average stranger's.
 */
export interface ReadingEstimate {
  /** How many words the estimate is based on. */
  readonly words: WordCount;
  /** How long it takes, in minutes. */
  readonly minutes: number;
  /** The reading speed the estimate assumes. */
  readonly wpm: WordsPerMinute;
}

/**
 * Estimates how long a document takes to read (feature 133).
 *
 * `minutes = words / wpm`, with a floor of one minute for a non-empty
 * document: "0 minutes" for a document with words in it reads as a bug, and a
 * document that takes 0.4 minutes is a document that takes "a minute".
 *
 * A zero-word document estimates zero minutes, and that is not an error —
 * there is nothing to read, and a fabricated minute would be a lie.
 */
export function estimateReadingTime(words: WordCount, wpm: WordsPerMinute): ReadingEstimate {
  const minutes = words === 0 ? 0 : Math.max(1, words / wpm);
  return { words, minutes, wpm };
}

/**
 * The reading speed implied by a timed passage (feature 137).
 *
 * Returns `null` when there is no speed to report — no words, or no elapsed
 * time — because a fabricated speed is worse than none: the reader would
 * calibrate against a number that never came from their own reading.
 *
 * The result is clamped to `[60, 1200]` wpm. A passage timed at 5 seconds is
 * dominated by the reaction time of the person who started and stopped the
 * timer, and an unclamped 3000 wpm would then be presented as their reading
 * speed for the rest of the session.
 */
export function readingSpeedFromCalibration(opts: {
  words: WordCount;
  elapsedMs: number;
}): WordsPerMinute | null {
  if (opts.words === 0) return null;
  if (!Number.isFinite(opts.elapsedMs) || opts.elapsedMs <= 0) return null;

  const minutes = opts.elapsedMs / 60_000;
  const raw = opts.words / minutes;
  if (!Number.isFinite(raw) || raw <= 0) return null;

  return wordsPerMinute(raw);
}

// ── Page density ────────────────────────────────────────────────────────

/**
 * How much text a page carries (feature 136).
 *
 * A discriminated union, because "this page has no text" and "this page has
 * three words" are different facts and must not be collapsed into a zero
 * with a magic number attached: a scanned plate and a nearly-blank page both
 * read as zero words, but only one of them is a page the reader would expect
 * to be readable.
 */
export type PageDensity =
  | {
      readonly kind: 'empty';
      /** The page this describes. */
      readonly pageNumber: number;
    }
  | {
      readonly kind: 'text';
      /** The page this describes. */
      readonly pageNumber: number;
      /** How many words the page carries. */
      readonly words: WordCount;
      /** How long the page takes to read, in minutes. */
      readonly minutes: number;
    };

/**
 * Word density, page by page (feature 136).
 *
 * The per-page minutes are the raw `words / wpm`, without the one-minute
 * floor that {@link estimateReadingTime} applies. The floor is a statement
 * about a whole document ("this will take at least a minute"); applied to
 * every page it would make a twenty-page book report twenty minutes while
 * the document estimate reports two, and the two numbers would contradict
 * each other in the same panel.
 */
export function pageDensity(
  pages: readonly { pageNumber: number; text: string }[],
  wpm: WordsPerMinute = DEFAULT_WPM,
): PageDensity[] {
  return pages.map((page) => {
    const words = countWords(page.text);
    if (words === 0) return { kind: 'empty', pageNumber: page.pageNumber };
    return {
      kind: 'text',
      pageNumber: page.pageNumber,
      words,
      minutes: words / wpm,
    };
  });
}

// ── Reading progress ────────────────────────────────────────────────────

/**
 * How far through the document the reader is (feature 132).
 *
 * `currentPage` is 1-based, matching the reader store's `page`. A reader on
 * the last page of a ten-page book has finished it, so the fraction is
 * `currentPage / totalPages`: it reaches 1 at the end rather than stopping
 * one page short.
 *
 * A zero-page document is 0 rather than a division by zero, and a current
 * page beyond the end is clamped to 1 — the reader is not behind the
 * document, whatever the store says.
 */
export function readingProgress(currentPage: number, totalPages: number): ProgressFraction {
  if (!Number.isFinite(totalPages) || totalPages <= 0) return progressFraction(0);
  if (!Number.isFinite(currentPage)) return progressFraction(0);
  return progressFraction(currentPage / totalPages);
}

// ── Paragraphs ──────────────────────────────────────────────────────────

/**
 * A paragraph of text and where it sits in the source (feature 144).
 *
 * The character range is the point of the type. A focus-mode dim has to be
 * applied to a *range* of the source; re-finding the paragraph by matching
 * its text would fail the moment two paragraphs read the same, and matching
 * on a prefix would fail on a document that repeats itself.
 */
export interface Paragraph {
  /** The paragraph's position in the document, zero-based. */
  readonly index: number;
  /** The paragraph's text. */
  readonly text: string;
  /** Start offset in the source text, inclusive. */
  readonly start: number;
  /** End offset in the source text, exclusive. */
  readonly end: number;
}

/**
 * Splits text into paragraphs (features 144–146).
 *
 * Blank-line separated: a run of two or more newlines ends a paragraph, and a
 * single newline inside a paragraph is kept as a line break, because a
 * wrapped line is not a new paragraph.
 *
 * The range of a paragraph is exactly the text it carries — `text` is always
 * `source.slice(start, end)` — with surrounding whitespace excluded. That
 * invariant is what lets a focus-mode dim be applied to the range without
 * re-deriving anything.
 */
export function paragraphs(text: string): Paragraph[] {
  const result: Paragraph[] = [];
  const lines = text.split('\n');

  let offset = 0;
  let start = -1;
  let end = -1;

  const flush = (): void => {
    if (start < 0) return;
    // Trim trailing whitespace (including a `\r` from a CRLF source) off the
    // end of the paragraph, so the range covers the words and nothing else.
    let trimmed = end;
    while (trimmed > start && /\s/.test(text.charAt(trimmed - 1))) trimmed -= 1;
    result.push({ index: result.length, text: text.slice(start, trimmed), start, end: trimmed });
    start = -1;
    end = -1;
  };

  for (const line of lines) {
    const lineStart = offset;
    const lineEnd = offset + line.length;
    offset = lineEnd + 1;

    if (line.trim().length === 0) {
      flush();
      continue;
    }

    if (start < 0) {
      // Leading whitespace on the first line of the paragraph is not part of it.
      const trimmed = line.replace(/^\s+/, '');
      start = lineStart + (line.length - trimmed.length);
    }
    end = lineEnd;
  }

  flush();
  return result;
}

/**
 * A paragraph that has been measured against the rendered page (feature 145).
 *
 * Character offsets say *which* paragraph; only a pixel offset says *where*
 * it is. A scroll target in pixels cannot be computed from character
 * offsets, so the measured position is a separate field rather than a
 * coordinate smuggled into the character range.
 */
export interface MeasuredParagraph extends Paragraph {
  /** Top of the paragraph in scroll-content pixels. */
  readonly topPx: number;
}

/**
 * Where the typewriter mode parks the current paragraph (feature 145).
 *
 * The rule: the paragraph sits one third of the way down the viewport. The
 * reader's eyes therefore stay at a fixed height and the text scrolls up
 * under them, instead of the page jumping a screen at a time and the reader
 * losing their place on every advance.
 *
 * The result is a scroll offset, clamped at zero: a paragraph near the top of
 * the document cannot be scrolled any further up than the top of the content.
 */
export const TYPEWRITER_BAND = 1 / 3;

export function typewriterScrollTarget(
  paragraphIndex: number,
  paragraphs: readonly MeasuredParagraph[],
  viewportHeightPx: number,
): number {
  const paragraph = paragraphs[paragraphIndex];
  if (!paragraph) return 0;
  const band = Math.max(0, viewportHeightPx) * TYPEWRITER_BAND;
  return Math.max(0, paragraph.topPx - band);
}

/**
 * The paragraph after the current one (feature 146).
 *
 * `null` at the end of the document: there is no next paragraph to scroll
 * to, and returning the last index would scroll the reader to where they
 * already are while pretending to have advanced.
 */
export function nextParagraphTarget(
  paragraphIndex: number,
  paragraphs: readonly Paragraph[],
): number | null {
  const next = paragraphIndex + 1;
  if (!Number.isInteger(next)) return null;
  if (next < 0 || next >= paragraphs.length) return null;
  return next;
}

// ── Labels ──────────────────────────────────────────────────────────────

/** Groups a number's digits in threes, without depending on the locale. */
function groupDigits(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * A reading time as the reader sees it (feature 133).
 *
 * Deliberately locale-independent: `toLocaleString` would render "12,345" in
 * one locale and "12.345" in another, and the same build would then show two
 * different numbers to two readers.
 */
export function formatReadingTime(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '0 min';
  const rounded = Math.round(minutes);
  if (rounded < 60) return `${rounded} min`;
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** A word count as the reader sees it (feature 134). */
export function formatWordCount(count: WordCount): string {
  return `${groupDigits(count)} ${count === 1 ? 'word' : 'words'}`;
}

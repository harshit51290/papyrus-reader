/**
 * The reader's interaction tools: the sleep timer, print targets, zoom
 * percentages, page dimensions and file sizes.
 *
 * Pure domain logic. No React, no Tauri, no DOM — the components and the IPC
 * wrappers are built on these, and the tests drive them directly.
 *
 * Three shapes are worth naming, because the rest of the app would otherwise
 * re-invent them:
 *
 * - **A sleep timer is a deadline, not a counter.** The reader sets "15
 *   minutes" and the timer expires at a *time*. A countdown that ticks down
 *   and a deadline that arrives are the same fact, but the deadline survives a
 *   reload and a backgrounded window and a counter does not.
 * - **A print target is a closed set.** The whole document, the current page,
 *   or a range. A union, not a bag of optionals, so "print the current page
 *   but also a range" cannot be written.
 * - **A page range is a validated pair.** It is built by a parser that
 *   refuses a range whose end is before its start, and the brand on the type
 *   means an unvalidated range cannot be constructed at all.
 */

// ── Sleep timer ────────────────────────────────────────────────────────

/** The timed choices the reader is offered, in minutes. */
export const SLEEP_TIMER_MINUTES: readonly number[] = [5, 10, 15, 30, 45, 60];

/**
 * The duration that means "until the end of the chapter" rather than a number
 * of minutes.
 *
 * Named rather than written inline: the value is a real part of the domain —
 * the end of a chapter is not a number of minutes — and a bare `0` in the
 * middle of a function would be a sentinel nobody can find again.
 */
export const END_OF_CHAPTER_MINUTES = 0;

/** How long the fade-out runs for before the timer expires, in seconds. */
export const SLEEP_FADE_SECONDS = 20;

/** What the reader has chosen the sleep timer to do. */
export type SleepTimerChoice =
  { kind: 'off' } | { kind: 'minutes'; minutes: number } | { kind: 'chapter' };

/**
 * The instant the timer expires, in epoch milliseconds.
 *
 * A deadline rather than a countdown: it survives a reload and a
 * backgrounded window, and "how long is left" is derived from it rather than
 * stored.
 */
export function sleepTimerDeadline(now: number, minutes: number): number {
  return now + minutes * 60_000;
}

/**
 * How many seconds are left, never negative.
 *
 * Rounded up, so a timer with 400 ms left reads "1 s" rather than "0 s" —
 * rounding down would show the timer as finished a moment before it is.
 */
export function sleepTimerRemaining(deadline: number, now: number): number {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

/**
 * Whether the timer has expired.
 *
 * A `null` deadline never expires: the timer is off, and an off timer is not
 * a timer that expired a long time ago.
 */
export function sleepTimerExpired(deadline: number | null, now: number): boolean {
  return deadline !== null && now >= deadline;
}

/**
 * The label for a sleep duration.
 *
 * A duration of zero — or less — is the end-of-chapter choice, which is not
 * a number of minutes at all.
 */
export function sleepTimerLabel(minutes: number): string {
  return minutes > 0 ? `${minutes} minutes` : 'End of chapter';
}

/** The label for a whole choice, including "off". */
export function sleepTimerChoiceLabel(choice: SleepTimerChoice): string {
  switch (choice.kind) {
    case 'off':
      return 'Off';
    case 'minutes':
      return sleepTimerLabel(choice.minutes);
    case 'chapter':
      return sleepTimerLabel(END_OF_CHAPTER_MINUTES);
    default: {
      const _exhaustive: never = choice;
      return _exhaustive;
    }
  }
}

/**
 * The remaining time, written with its unit.
 *
 * Every number the reader sees carries the thing it measures: "4 min 12 s",
 * not "4:12" and not "252".
 */
export function sleepTimerRemainingLabel(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe < 60) return `${safe} s`;
  const minutes = Math.floor(safe / 60);
  return `${minutes} min ${safe % 60} s`;
}

/**
 * The output level the fade-out should be at: 1 is full, 0 is silent.
 *
 * The ramp starts `fadeSeconds` before the deadline and reaches silence at
 * it. The shape of the ramp is the whole of the fade, so it lives here where
 * it can be tested rather than inside a timer callback.
 */
export function sleepTimerFadeGain(params: {
  deadline: number;
  now: number;
  fadeSeconds?: number;
}): number {
  const fade = (params.fadeSeconds ?? SLEEP_FADE_SECONDS) * 1000;
  if (fade <= 0) return params.now >= params.deadline ? 0 : 1;
  const start = params.deadline - fade;
  if (params.now <= start) return 1;
  if (params.now >= params.deadline) return 0;
  return 1 - (params.now - start) / fade;
}

// ── Print ──────────────────────────────────────────────────────────────

/**
 * The brand that marks a page range as validated.
 *
 * A range whose end is before its start is a mistake, and a mistake needs an
 * error rather than a silent fix. The brand means the only way to get a
 * `PageRange` is through [`parsePageRange`], which refuses one.
 */
const PAGE_RANGE_BRAND: unique symbol = Symbol('papyrus.pageRange');

/**
 * A validated, inclusive range of pages.
 *
 * 1-based at both ends, matching every other page number in the app and the
 * PDF's own numbering. The rules are the ones the Rust core applies in
 * `services::export::PageRange`: a range that ends before it starts, a range
 * that starts at page 0, and anything that is not two page numbers joined by
 * a single hyphen are all refused.
 */
export interface PageRange {
  readonly first: number;
  readonly last: number;
  readonly [PAGE_RANGE_BRAND]: true;
}

/** Builds a validated range. Only the parser may call this. */
function makeRange(first: number, last: number): PageRange {
  const range: PageRange = { first, last, [PAGE_RANGE_BRAND]: true };
  return Object.freeze(range);
}

/** The outcome of parsing a page range the reader typed. */
export type ParsedRange = { ok: true; range: PageRange } | { ok: false; error: string };

/**
 * Parses `"10-20"` into a range.
 *
 * The rules mirror the Rust core's `PageRange::parse` exactly, because the
 * two sides of the IPC boundary must not disagree about what a range is: a
 * range the backend would refuse must not be offered to the reader here.
 */
export function parsePageRange(text: string): ParsedRange {
  const trimmed = text.trim();
  const parts = trimmed.split('-');
  if (parts.length !== 2) {
    return {
      ok: false,
      error: `page range ${JSON.stringify(text)} must be written as "first-last", for example "10-20"`,
    };
  }

  const firstText = parts[0].trim();
  const lastText = parts[1].trim();
  if (!/^\d+$/.test(firstText) || !/^\d+$/.test(lastText)) {
    return {
      ok: false,
      error: `page range ${JSON.stringify(text)} has a page number that is not a number`,
    };
  }

  const first = Number(firstText);
  const last = Number(lastText);
  if (first < 1) {
    return {
      ok: false,
      error: 'pages are numbered from 1, so a range cannot start at page 0',
    };
  }
  if (last < first) {
    return {
      ok: false,
      error: `page range ${first}-${last} ends before it starts`,
    };
  }

  return { ok: true, range: makeRange(first, last) };
}

/** What the reader asked to print. */
export type PrintTarget =
  { kind: 'all' } | { kind: 'current-page' } | { kind: 'range'; range: PageRange };

/**
 * The pages a print target covers, or `null` for the whole document.
 *
 * The range is clamped to the document: a reader who types `20-30` for a
 * twelve-page document gets the last page rather than an empty print. The
 * clamp is monotonic, so a range that was in order stays in order.
 */
export function printRangeFor(
  target: PrintTarget,
  currentPage: number,
  totalPages: number,
): PageRange | null {
  switch (target.kind) {
    case 'all':
      return null;
    case 'current-page': {
      const page = clampPage(currentPage, totalPages);
      return makeRange(page, page);
    }
    case 'range': {
      const first = clampPage(target.range.first, totalPages);
      const last = clampPage(target.range.last, totalPages);
      return makeRange(first, last);
    }
    default: {
      const _exhaustive: never = target;
      return _exhaustive;
    }
  }
}

/** A page number inside the document. */
function clampPage(page: number, totalPages: number): number {
  const max = Math.max(1, Math.floor(totalPages));
  if (!Number.isFinite(page)) return 1;
  return Math.min(max, Math.max(1, Math.floor(page)));
}

// ── Zoom ───────────────────────────────────────────────────────────────

/**
 * The smallest zoom the reader may type, as a percentage.
 *
 * Mirrors `ZOOM_MIN` in `store/reader.ts`. The value is repeated here rather
 * than imported because a store module creates a store when it is imported,
 * and a pure module should not drag that in; the test file pins the two
 * against each other so they cannot drift apart unnoticed.
 */
export const ZOOM_PERCENT_MIN = 25;

/**
 * The largest zoom the reader may type, as a percentage.
 *
 * Mirrors `ZOOM_MAX` in `store/reader.ts`.
 */
export const ZOOM_PERCENT_MAX = 400;

/**
 * Reads a zoom the reader typed.
 *
 * Accepts `"120"` and `"120%"`; refuses anything else, including a zoom
 * outside the reader's range. A zoom of 1000% is refused rather than clamped:
 * a clamp would silently show the reader something they did not ask for, and
 * a field that quietly changes what you type is worse than one that tells
 * you it will not.
 *
 * Returns the zoom as a fraction — the shape the reader's store holds and the
 * shape [`zoomStepLabel`] takes.
 */
export function parseZoomPercent(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;

  const digits = trimmed.endsWith('%') ? trimmed.slice(0, -1).trim() : trimmed;
  if (!/^\d+$/.test(digits)) return null;

  const percent = Number(digits);
  if (!Number.isFinite(percent)) return null;
  if (percent < ZOOM_PERCENT_MIN || percent > ZOOM_PERCENT_MAX) return null;

  return percent / 100;
}

/** The zoom, written the way the toolbar writes it: "125%". */
export function zoomStepLabel(zoom: number): string {
  if (!Number.isFinite(zoom)) return '—';
  return `${Math.round(zoom * 100)}%`;
}

// ── Page geometry and file size ────────────────────────────────────────

/** The standard page sizes a reader might recognise. */
const PAGE_SIZES: { name: string; width: number; height: number }[] = [
  { name: 'A3', width: 842, height: 1191 },
  { name: 'A4', width: 595, height: 842 },
  { name: 'A5', width: 420, height: 595 },
  { name: 'Letter', width: 612, height: 792 },
  { name: 'Legal', width: 612, height: 1008 },
  { name: 'Tabloid', width: 792, height: 1224 },
  { name: 'Executive', width: 522, height: 756 },
];

/** How far a page may be from a standard size and still be that size, in points. */
const PAGE_SIZE_TOLERANCE = 2;

/**
 * The page's size in points, naming the standard when it matches one.
 *
 * "595 × 842 pt (A4)". A size that matches nothing is still reported in
 * points: the number is the fact, and the standard name is a convenience.
 */
export function formatPageDimensions(points: { width: number; height: number }): string {
  if (!Number.isFinite(points.width) || !Number.isFinite(points.height)) return 'Unknown size';
  const width = Math.round(points.width);
  const height = Math.round(points.height);
  const size = `${width} × ${height} pt`;
  const standard = standardPageSize(width, height);
  return standard ? `${size} (${standard})` : size;
}

/** The standard a page size matches, in either orientation. */
function standardPageSize(width: number, height: number): string | null {
  for (const page of PAGE_SIZES) {
    const portrait =
      Math.abs(width - page.width) <= PAGE_SIZE_TOLERANCE &&
      Math.abs(height - page.height) <= PAGE_SIZE_TOLERANCE;
    if (portrait) return page.name;
    const landscape =
      Math.abs(width - page.height) <= PAGE_SIZE_TOLERANCE &&
      Math.abs(height - page.width) <= PAGE_SIZE_TOLERANCE;
    if (landscape) return `${page.name} landscape`;
  }
  return null;
}

/**
 * A file size, written the way a person writes one: "2.4 MB".
 *
 * Binary units, because that is what the reader's operating system shows in
 * its file manager, and a number that disagrees with the Finder is a number
 * the reader stops trusting.
 */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return 'Unknown size';
  if (bytes < 1024) return `${Math.round(bytes)} bytes`;

  const kilobytes = bytes / 1024;
  if (kilobytes < 1024) return `${kilobytes.toFixed(1)} KB`;

  const megabytes = kilobytes / 1024;
  if (megabytes < 1024) return `${megabytes.toFixed(1)} MB`;

  return `${(megabytes / 1024).toFixed(2)} GB`;
}

// ── Links ──────────────────────────────────────────────────────────────

/** What kind of link the reader is looking at. */
export type LinkKind = 'internal' | 'external' | 'none';

/** The label for a kind of link. */
export function linkKindLabel(kind: LinkKind): string {
  switch (kind) {
    case 'internal':
      return 'Goes to a page in this document';
    case 'external':
      return 'Opens a link outside the document';
    case 'none':
      return 'Has no destination';
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

// ── Fullscreen ─────────────────────────────────────────────────────────

/** The label for the fullscreen control, in the state it is in. */
export function fullscreenLabel(isFullscreen: boolean): string {
  return isFullscreen ? 'Leave fullscreen' : 'Enter fullscreen';
}

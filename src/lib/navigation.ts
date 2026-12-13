/**
 * The reader's navigation: the zoom, the fit to the text column, the page
 * scrubber, the location history, the URL hash, the table of contents, the
 * status bar, the search chips and the window's chrome.
 *
 * Pure domain logic. No React, no Tauri, no DOM — the components and the IPC
 * wrappers are built on these, and the tests drive them directly.
 *
 * Six shapes are worth naming, because the rest of the app would otherwise
 * re-invent them:
 *
 * - **A zoom is a number with a meaning, not a number.** The scale is the fact;
 *   the percentage the reader sees is derived from it. Two numbers for one
 *   thing is how they drift, and a zoom field that says "137" while the page is
 *   at 1.37 is a field that lies.
 * - **A fit mode is a closed set.** `FitMode` already exists in
 *   `lib/fitModes.ts` and this module *extends* it rather than restating it:
 *   `textColumn` is the one member the fit modes did not have, because it is
 *   the one that needs the text's own margins rather than the page's box.
 * - **A location is a page, and a history entry is a place the reader was.**
 *   The history is per document, and going "back" to a document the reader is
 *   not in is not back at all — it is a jump.
 * - **A status row is a label and a value with its unit.** The clock carries
 *   its timezone, the zoom carries its percent sign, the battery carries its
 *   percent. A number without a unit is a number the reader has to interpret.
 * - **The battery is optional, and its absence is information.** `null` means
 *   *the browser does not say*, not *empty*. A laptop with no battery
 *   reporting must not show "0%".
 * - **A window mode is a closed set.** Normal, compact and zen are three
 *   different things the window is doing, and they answer different questions
 *   about what is on screen.
 */

import type { OutlineEntry, SearchHit } from '@/lib/api';
import { FIT_ZOOM_MAX, FIT_ZOOM_MIN, type FitMode } from '@/lib/fitModes';
import { activeOutlineIndex } from '@/lib/outline';

/* --------------------------------------------------------------------------
  Zoom (features 12, 13, 14, 17, 19)
  -------------------------------------------------------------------------- */

/**
 * The smallest scale the reader may choose.
 *
 * The same bounds the reader's store holds: a zoom is a scale factor, and this
 * module and the store have to agree about what a legal one is.
 */
export const ZOOM_MIN = 0.25;

/** The largest scale the reader may choose. */
export const ZOOM_MAX = 4;

/** How far one press of the zoom buttons moves. */
export const ZOOM_STEP = 0.25;

/** How long the zoom animation runs for, in milliseconds. */
export const ZOOM_ANIMATION_MS = 160;

/**
 * Clamps a scale into the range the reader may choose.
 *
 * Clamped rather than rejected: a scale that arrives from a fit computation or
 * a persisted document is a number that is nearly always nearly right, and a
 * control that snaps back is a control that cannot be argued with. A scale
 * that is not a number at all becomes 1 — the page at its natural size, which
 * is the least false thing a scale can say.
 */
export function clampZoom(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, scale));
}

/**
 * The percentage the reader sees for a scale.
 *
 * Derived, never stored: the scale is the fact and the percentage is a way of
 * saying it. One number, one meaning.
 */
export function zoomPercent(scale: number): number {
  if (!Number.isFinite(scale)) return 100;
  return Math.round(scale * 100);
}

/** The zoom, written the way the toolbar writes it: "137%". */
export function zoomLabel(scale: number): string {
  return `${zoomPercent(scale)}%`;
}

/**
 * The two scales one press of the zoom buttons moves to.
 *
 * Additive, matching the reader's own buttons: a press of "zoom in" is
 * "25% bigger", not "11% bigger", and a reader who has learned one is not
 * learning the other.
 */
export function zoomSteps(current: number): { zoomIn: number; zoomOut: number } {
  const base = Number.isFinite(current) && current > 0 ? current : 1;
  return {
    zoomIn: clampZoom(base + ZOOM_STEP),
    zoomOut: clampZoom(base - ZOOM_STEP),
  };
}

/** How a change of zoom reaches the page. */
export interface ZoomStep {
  /** The scale the page is at once the step has been applied. */
  readonly scale: number;
  /** Whether the change is animated on the way there. */
  readonly animate: boolean;
  /** How long the animation runs for. Zero when it does not run. */
  readonly durationMs: number;
}

/**
 * How a change of zoom reaches the page (feature 19).
 *
 * **Reduced motion means the page is at the new scale immediately.** It is not
 * "arrives faster": a zoom is motion, and motion is exactly what the reader
 * asked not to see. So under reduced motion the step carries the target scale
 * and no animation at all.
 */
export function zoomStep(current: number, target: number, reducedMotion: boolean): ZoomStep {
  const scale = clampZoom(target);
  if (reducedMotion || !Number.isFinite(current) || current === scale) {
    return { scale, animate: false, durationMs: 0 };
  }
  return { scale, animate: true, durationMs: ZOOM_ANIMATION_MS };
}

/* --------------------------------------------------------------------------
  Fitting the text column (feature 17)
  -------------------------------------------------------------------------- */

/**
 * The fit mode that fits the *text* rather than the paper.
 *
 * A member of the existing `FitMode` set rather than a second set: the reader
 * chooses one fit at a time, and two unions that both answer "how is this
 * page scaled?" is two answers to one question.
 *
 * The canonical union gains this member in `lib/fitModes.ts`; the union here
 * is that member *added to* `FitMode`, so the two agree once the canonical
 * one has it and this module still compiles before then.
 */
export const FIT_TEXT_COLUMN = 'textColumn';

/** Every fit mode the reader may choose, including the text-column fit. */
export type ReaderFitMode = FitMode | typeof FIT_TEXT_COLUMN;

/** The horizontal band of a page the text occupies, in PDF units. */
export interface TextColumn {
  /** The left edge of the text, measured from the page's left edge. */
  readonly left: number;
  /** The right edge of the text. */
  readonly right: number;
}

/**
 * The scale at which one text column fills the space available (feature 17).
 *
 * Fit-width fits the *paper*, so a page with wide margins is mostly margin
 * and a two-column paper is unreadable: each column is half the width the
 * reader is looking at, and the text inside it is a quarter of it. Fitting the
 * text instead of the paper is the fix, and it needs the text's own margins.
 *
 * The bounds have to be inside the page for the answer to mean anything: a
 * column wider than the paper is a measurement that went wrong, and scaling to
 * it would produce a scale nothing else in the app agrees with.
 */
export function fitToTextColumn(
  pageWidth: number,
  textLeft: number,
  textRight: number,
  availableWidth: number,
): number {
  if (!(pageWidth > 0) || !(availableWidth > 0)) return 1;
  if (!(textRight > textLeft)) return 1;
  if (textLeft < 0 || textRight > pageWidth) return 1;

  const scale = availableWidth / (textRight - textLeft);
  // The fit range, not the interactive one: a fit is not a zoom the reader
  // picked, and clamping it to the interactive minimum makes "fit the column"
  // silently fail on the wide pages it exists for.
  return Math.min(FIT_ZOOM_MAX, Math.max(FIT_ZOOM_MIN, scale));
}

/**
 * One run of text on a page, in PDF units measured from the page's left edge.
 */
export interface TextRun {
  readonly left: number;
  readonly right: number;
  /** The top of the run, in PDF units from the page's top edge. */
  readonly top: number;
  /** The bottom of the run. */
  readonly bottom: number;
}

/**
 * How close two lines' left edges must be to belong to the same column.
 *
 * A fraction of the text's own width rather than a constant, so a page twice
 * the size of A4 is not held to a tolerance meant for A4.
 */
const COLUMN_TOLERANCE_RATIO = 0.02;

/**
 * The gap that separates two pieces of text on the same line, in PDF units.
 *
 * A word space is a few units and a column gutter is tens, so a gap wider
 * than this is a break between two blocks rather than a space between two
 * words. The floor matters: a narrow page's text is narrow too, and a gap
 * measured only as a fraction of it would swallow the spaces in the words.
 */
const SEGMENT_GAP_MIN = 8;

/** The same gap, as a fraction of the text's own width. */
const SEGMENT_GAP_RATIO = 0.03;

/** A column needs at least this many lines to be a column and not a stray. */
const MIN_COLUMN_LINES = 2;

/**
 * The band of the page the text occupies, narrowed to a single column.
 *
 * A page of a two-column paper has two blocks of text side by side, and
 * fitting the whole block is fitting the paper with extra steps. So the runs
 * are grouped into rows, the rows split at their gutters into the pieces of
 * text that belong together, and the pieces grouped into columns by the edge
 * they are flush to. The *narrowest* real column is the one returned — the
 * width the reader would want filled.
 *
 * A block that sits *inside* the body's own horizontal span is not a second
 * column: an indented quotation is inside the body, and a caption under a
 * figure is inside the body, and neither is a column. Only a block beside the
 * body counts as one.
 */
export function textColumnBounds(runs: readonly TextRun[]): TextColumn | null {
  const usable = runs.filter(
    (run) =>
      Number.isFinite(run.left) &&
      Number.isFinite(run.right) &&
      Number.isFinite(run.top) &&
      Number.isFinite(run.bottom) &&
      run.right > run.left,
  );
  if (usable.length === 0) return null;

  const minLeft = usable.reduce((min, run) => Math.min(min, run.left), usable[0].left);
  const maxRight = usable.reduce((max, run) => Math.max(max, run.right), usable[0].right);
  const gap = Math.max(SEGMENT_GAP_MIN, (maxRight - minLeft) * SEGMENT_GAP_RATIO);

  const segments = splitIntoSegments(groupIntoRows(usable), gap);
  if (segments.length === 0) return null;

  const columns = groupIntoColumns(segments)
    .filter((column) => column.lines >= MIN_COLUMN_LINES)
    .sort((a, b) => b.width - a.width);
  if (columns.length === 0) return null;

  const body = columns[0];
  const beside = columns.find((column) => column.left >= body.right || column.right <= body.left);

  if (!beside) {
    return { left: body.left, right: body.right };
  }

  // Two columns side by side: the reader wants one of them filling the width.
  const narrow = body.width <= beside.width ? body : beside;
  return { left: narrow.left, right: narrow.right };
}

/** A row of text: the runs that share a baseline. */
interface Row {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  /** The runs in the row, left to right. */
  readonly runs: readonly TextRun[];
}

/**
 * Groups runs into rows by their vertical overlap.
 *
 * Two runs are on the same row when they overlap vertically; two runs on
 * different rows do not. Sorting by the top edge first means a row's runs are
 * adjacent, so the grouping is one pass.
 */
function groupIntoRows(runs: readonly TextRun[]): Row[] {
  const sorted = [...runs].sort((a, b) => a.top - b.top || a.left - b.left);
  const rows: Row[] = [];

  for (const run of sorted) {
    const last = rows[rows.length - 1];
    if (last && run.top < last.bottom) {
      rows[rows.length - 1] = {
        left: Math.min(last.left, run.left),
        right: Math.max(last.right, run.right),
        top: Math.min(last.top, run.top),
        bottom: Math.max(last.bottom, run.bottom),
        runs: [...last.runs, run],
      };
    } else {
      rows.push({
        left: run.left,
        right: run.right,
        top: run.top,
        bottom: run.bottom,
        runs: [run],
      });
    }
  }

  return rows;
}

/** A piece of text that is not interrupted by a gap. */
interface Segment {
  left: number;
  right: number;
}

/**
 * Splits each row into the pieces of text that belong together.
 *
 * A row of a two-column page carries the text of *both* columns, and the gap
 * between them is the gutter. Splitting on gaps wider than a word space is
 * what tells the two columns apart.
 */
function splitIntoSegments(rows: readonly Row[], gap: number): Segment[] {
  const segments: Segment[] = [];

  for (const row of rows) {
    const sorted = [...row.runs].sort((a, b) => a.left - b.left);
    let current: Segment | null = null;

    for (const run of sorted) {
      if (current && run.left - current.right <= gap) {
        current.right = Math.max(current.right, run.right);
        continue;
      }
      if (current) segments.push(current);
      current = { left: run.left, right: run.right };
    }
    if (current) segments.push(current);
  }

  return segments;
}

/** A block of text: the segments that share a left edge. */
interface Column {
  readonly left: number;
  readonly right: number;
  readonly width: number;
  readonly lines: number;
}

/**
 * Groups segments into columns by their left edges.
 *
 * The left edge is the reliable one: a column of text is flush left, so every
 * line in it starts in the same place, while the right edge moves with the
 * length of the line.
 */
function groupIntoColumns(segments: readonly Segment[]): Column[] {
  const sorted = [...segments].sort((a, b) => a.left - b.left);
  const minLeft = sorted[0].left;
  const maxRight = sorted.reduce((max, segment) => Math.max(max, segment.right), sorted[0].right);
  const tolerance = Math.max(1, (maxRight - minLeft) * COLUMN_TOLERANCE_RATIO);

  const groups: { left: number; widths: number[] }[] = [];
  for (const segment of sorted) {
    const last = groups[groups.length - 1];
    if (last && segment.left <= last.left + tolerance) {
      last.widths.push(segment.right - segment.left);
    } else {
      groups.push({ left: segment.left, widths: [segment.right - segment.left] });
    }
  }

  return groups.map((group) => {
    // The *median* width rather than the widest: a title that spans both
    // columns sits in the left column's group and would otherwise make that
    // column look as wide as the whole page.
    const width = median(group.widths);
    return {
      left: group.left,
      right: group.left + width,
      width,
      lines: group.widths.length,
    };
  });
}

/** The middle of a list of numbers. */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

/* --------------------------------------------------------------------------
  The page scrubber (features 23, 24, 27)
  -------------------------------------------------------------------------- */

/**
 * The page a slider position stands for.
 *
 * The slider's value *is* a page, so this is a clamp rather than a
 * projection: a position outside the document is a page outside the document,
 * and the reader's store clamps it anyway.
 */
export function pageForSliderPosition(position: number, pageCount: number): number {
  const count = Math.max(1, Math.floor(pageCount) || 1);
  if (!Number.isFinite(position)) return 1;
  return Math.min(count, Math.max(1, Math.round(position)));
}

/**
 * The page a fraction of the track stands for.
 *
 * The thumb is a fraction of the way along, and the page it stands for is
 * spread evenly along the document — so the middle of the track is the middle
 * of the book, not page two of a hundred.
 */
export function pageForFraction(fraction: number, pageCount: number): number {
  const count = Math.max(1, Math.floor(pageCount) || 1);
  if (!Number.isFinite(fraction)) return 1;
  const clamped = Math.min(1, Math.max(0, fraction));
  return Math.min(count, Math.max(1, Math.round(clamped * (count - 1) + 1)));
}

/* --------------------------------------------------------------------------
  The location history (features 81, 82)
  -------------------------------------------------------------------------- */

/** A place the reader has been. */
export interface HistoryEntry {
  /** The document they were in. */
  readonly document_id: string;
  /** The page they were on, 1-based. */
  readonly page: number;
  /** When they were there, as an ISO-8601 instant. */
  readonly at: string;
}

/**
 * Where the reader has been, and where they are in that list.
 *
 * A stack *with a cursor* rather than a plain list: "back" and "forward" are
 * two directions through the same places, and a list alone can answer only one
 * of them.
 */
export interface LocationStack {
  /** The places, oldest first. */
  readonly entries: readonly HistoryEntry[];
  /** Where the reader is in `entries`. `-1` means "not in the stack yet". */
  readonly index: number;
}

/** How many places the history keeps. */
export const HISTORY_LIMIT = 50;

/** A history with nothing in it. */
export function emptyHistory(): LocationStack {
  return { entries: [], index: -1 };
}

/**
 * Rebuilds a stack from places the reader has already been.
 *
 * The stored history is a list, newest first, and a reader who opens a book
 * is at its newest place — so that is where the cursor starts.
 */
export function historyFromEntries(entries: readonly HistoryEntry[]): LocationStack {
  const ordered = [...entries].reverse();
  return { entries: ordered, index: ordered.length - 1 };
}

/**
 * Records a place the reader has been.
 *
 * Three rules, and each of them is a thing a browser gets right:
 *
 * 1. **Standing still is not a new place.** Re-recording the page the reader
 *    is on changes nothing.
 * 2. **A new place abandons the forward entries.** Going back and then
 *    jumping somewhere else means the place they had gone *to* is gone.
 * 3. **The history is per document.** A place in another book is not somewhere
 *    the reader can go "back" to from here, so it starts a history of its own.
 *
 * The cap drops the **oldest** entries: the recent past is the part anyone
 * looks at.
 */
export function pushLocation(
  stack: LocationStack,
  entry: HistoryEntry,
  cap: number = HISTORY_LIMIT,
): LocationStack {
  const limit = Math.max(1, Math.floor(cap));
  const current = stack.index >= 0 ? stack.entries[stack.index] : undefined;

  if (current && current.document_id === entry.document_id && current.page === entry.page) {
    return stack;
  }

  // Another document: the history is per document, so this is a new one.
  if (current && current.document_id !== entry.document_id) {
    return { entries: [entry], index: 0 };
  }

  const entries = [...stack.entries];
  if (stack.index >= 0 && stack.index < entries.length - 1) {
    entries.length = stack.index + 1;
  }

  entries.push(entry);
  while (entries.length > limit) {
    entries.shift();
  }

  return { entries, index: entries.length - 1 };
}

/** The result of moving through the history. */
export interface HistoryMove {
  /** The stack after the move. */
  readonly stack: LocationStack;
  /** The place the reader is now, or null when there was nowhere to go. */
  readonly entry: HistoryEntry | null;
}

/**
 * Goes back one place.
 *
 * The entries themselves are left alone: going back and then forward has to
 * return the reader to where they left, and a "back" that forgot the future
 * could not.
 */
export function goBack(stack: LocationStack): HistoryMove {
  if (stack.index <= 0) return { stack, entry: null };
  const index = stack.index - 1;
  const entry = stack.entries[index];
  if (!entry) return { stack, entry: null };
  return { stack: { entries: stack.entries, index }, entry };
}

/** Goes forward one place. */
export function goForward(stack: LocationStack): HistoryMove {
  if (stack.index < 0) return { stack, entry: null };
  const index = stack.index + 1;
  const entry = stack.entries[index];
  if (!entry) return { stack, entry: null };
  return { stack: { entries: stack.entries, index }, entry };
}

/** Whether there is somewhere to go back to. */
export function canGoBack(stack: LocationStack): boolean {
  return stack.index > 0;
}

/** Whether there is somewhere to go forward to. */
export function canGoForward(stack: LocationStack): boolean {
  return stack.index >= 0 && stack.index < stack.entries.length - 1;
}

/* --------------------------------------------------------------------------
  The URL hash (feature 28)
  -------------------------------------------------------------------------- */

/**
 * The page a `#page=…` hash names.
 *
 * The hash is read from the window's location, which is a different host in
 * the browser build and the desktop build; the parsing is the same either way.
 *
 * Only an exact, positive page number counts. A hash that names something
 * else is not a page, and guessing at it would open the book somewhere the
 * reader did not ask for.
 */
export function pageFromHash(hash: string): number | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (raw.length === 0) return null;

  for (const part of raw.split('&')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const key = part.slice(0, separator);
    if (key !== 'page') continue;

    const value = part.slice(separator + 1);
    if (!/^\d+$/.test(value)) return null;
    const page = Number(value);
    if (!Number.isFinite(page) || page < 1) return null;
    return page;
  }

  return null;
}

/* --------------------------------------------------------------------------
  The table of contents (features 86, 87)
  -------------------------------------------------------------------------- */

/**
 * The outline entry that governs a page (feature 87).
 *
 * The **last** entry at or before the page, in document order: on the page a
 * chapter and its first subsection share, the reader is in the subsection.
 */
export function currentTocEntry(
  entries: readonly OutlineEntry[],
  page: number,
): OutlineEntry | null {
  const index = activeOutlineIndex([...entries], page);
  if (index < 0) return null;
  return entries[index] ?? null;
}

/* --------------------------------------------------------------------------
  The status bar (features 150, 151, 152, 153)
  -------------------------------------------------------------------------- */

/**
 * The battery, or `null` when the browser does not say.
 *
 * `null` is *not* an empty battery. A desktop machine with no battery at all
 * reports nothing, and a bar that said "0%" there would be telling the reader
 * something untrue about their own hardware.
 */
export type BatteryState = { readonly level: number; readonly charging: boolean } | null;

/** One row of the status bar: a label and a value with its unit. */
export interface StatusRow {
  readonly label: string;
  readonly value: string;
}

/** Everything the status bar shows. */
export interface StatusBarState {
  /** The page on screen, 1-based. */
  readonly page: number;
  /** Pages in the document. */
  readonly pageCount: number;
  /** The scale in force. */
  readonly zoom: number;
  /** The moment the clock reads. */
  readonly now: Date;
  /** The battery, or null. */
  readonly battery: BatteryState;
  /** Whether the clock is shown (feature 152). */
  readonly showClock: boolean;
  /** Whether the battery is shown (feature 153). */
  readonly showBattery: boolean;
}

/** How the clock is written. */
export interface ClockOptions {
  /** The IANA zone to read the time in. The reader's own zone by default. */
  readonly timeZone?: string;
  /** The locale to write it in. The reader's own locale by default. */
  readonly locale?: string;
}

/**
 * The time, with its zone.
 *
 * The zone is part of the reading, not decoration: a reader whose clock says
 * 09:15 needs to know whether that is their morning or somebody else's, and a
 * time without a zone is an instant nobody can place.
 */
export function clockLabel(now: Date, options: ClockOptions = {}): string {
  const formatter = new Intl.DateTimeFormat(options.locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
  });
  return formatter.format(now);
}

/**
 * The battery, written with its unit — or `null` when the browser does not
 * say.
 */
export function batteryLabel(state: BatteryState): string | null {
  if (!state) return null;
  const level = Number.isFinite(state.level) ? Math.min(1, Math.max(0, state.level)) : 0;
  const percent = Math.round(level * 100);
  return state.charging ? `${percent}% charging` : `${percent}%`;
}

/**
 * The rows of the status bar, in the order they are shown.
 *
 * The page and the zoom are always there — they are what the bar is *for*.
 * The clock and the battery are toggles (features 152, 153), and a battery
 * the browser cannot report is not a row at all.
 */
export function statusRows(state: StatusBarState): StatusRow[] {
  const count = Math.max(1, Math.floor(state.pageCount) || 1);
  const page = Math.min(count, Math.max(1, Math.round(state.page)));

  const rows: StatusRow[] = [
    { label: 'Page', value: `${page} of ${count}` },
    { label: 'Zoom', value: zoomLabel(state.zoom) },
  ];

  if (state.showClock) {
    rows.push({ label: 'Time', value: clockLabel(state.now) });
  }

  const battery = state.showBattery ? batteryLabel(state.battery) : null;
  if (battery) {
    rows.push({ label: 'Battery', value: battery });
  }

  return rows;
}

/* --------------------------------------------------------------------------
  The window's chrome (features 157, 158)
  -------------------------------------------------------------------------- */

/**
 * What the window is doing.
 *
 * Three variants rather than two booleans: "compact" and "zen" are different
 * amounts of the same thing, and a pair of booleans would let the app be in a
 * state where the chrome is hidden *and* the page is squeezed.
 */
export type WindowChromeMode = 'normal' | 'compact' | 'zen';

/** Every chrome mode, in the order the reader meets them. */
export const WINDOW_CHROME_MODES: readonly WindowChromeMode[] = ['normal', 'compact', 'zen'];

/**
 * Whether the mode hides the toolbar.
 *
 * Zen hides everything but the page: a reader who wants the page and nothing
 * else should not have to dismiss the furniture one piece at a time. Compact
 * keeps the toolbar — it is the mode for a small window, not for none.
 */
export function chromeHidesToolbar(mode: WindowChromeMode): boolean {
  switch (mode) {
    case 'normal':
    case 'compact':
      return false;
    case 'zen':
      return true;
    default: {
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
}

/** Whether the mode hides the status bar. It is chrome too. */
export function chromeHidesStatusBar(mode: WindowChromeMode): boolean {
  return chromeHidesToolbar(mode);
}

/** The name of a chrome mode. */
export function chromeModeLabel(mode: WindowChromeMode): string {
  switch (mode) {
    case 'normal':
      return 'Normal';
    case 'compact':
      return 'Compact';
    case 'zen':
      return 'Zen';
    default: {
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
}

/* --------------------------------------------------------------------------
  The search hits (features 70, 71, 72, 78)
  -------------------------------------------------------------------------- */

/**
 * One search hit, with its place in the list.
 *
 * The chip row is the list of hits, each numbered, so the reader can see
 * "9 of 40" without counting the chips.
 */
export interface SearchChip {
  /** The hit's position in the list, 1-based. */
  readonly index: number;
  /** The page the hit is on. */
  readonly page: number;
  /** The hit itself. */
  readonly hit: SearchHit;
  /** Whether this is the hit the reader is on. */
  readonly active: boolean;
}

/**
 * The chips for a list of hits.
 *
 * `activeIndex` is the 0-based index of the hit the reader is on, or `-1` when
 * they are on none of them.
 */
export function searchChips(hits: readonly SearchHit[], activeIndex: number): SearchChip[] {
  return hits.map((hit, index) => ({
    index: index + 1,
    page: hit.page_number,
    hit,
    active: index === activeIndex,
  }));
}

/**
 * The next hit, wrapping round (feature 70).
 *
 * Wrapping: a reader who reaches the last match and presses "next" wants the
 * first one, and a search that stops at the end is a search they have to
 * start again.
 */
export function nextHitIndex(count: number, current: number): number {
  if (count <= 0) return -1;
  if (current < 0) return 0;
  return (current + 1) % count;
}

/** The previous hit, wrapping round (feature 71). */
export function previousHitIndex(count: number, current: number): number {
  if (count <= 0) return -1;
  if (current < 0) return 0;
  return (current - 1 + count) % count;
}

/**
 * The hits on one page.
 *
 * The set a page paints when every match is highlighted (feature 72).
 */
export function hitsOnPage(hits: readonly SearchHit[], page: number): SearchHit[] {
  return hits.filter((hit) => hit.page_number === page);
}

/* --------------------------------------------------------------------------
  Named destinations (feature 88)
  -------------------------------------------------------------------------- */

/** A named destination in a document, and the page it names. */
export interface NamedDestination {
  readonly name: string;
  /** The page, 1-based. */
  readonly page: number;
}

/**
 * The page a destination names.
 *
 * A PDF destination is an array whose first element is a reference to the
 * page; the rest is *where on the page* to look, which is a position and not a
 * page. So the page comes from resolving that reference, and the resolver is
 * injected because only PDF.js can turn a reference into an index.
 *
 * The destination itself is `unknown` until it has been checked: it arrives
 * over a boundary, and a malformed one must not take the reader to page one
 * by accident.
 */
export function destinationPage(
  destination: unknown,
  resolvePageIndex: (reference: unknown) => number | null,
): number | null {
  if (!Array.isArray(destination)) return null;
  const reference = destination[0];
  if (reference === undefined || reference === null) return null;

  const index = resolvePageIndex(reference);
  if (index === null || !Number.isFinite(index) || index < 0) return null;

  return index + 1;
}

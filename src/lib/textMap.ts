/**
 * Mapping a page's plain text onto the runs the reader actually sees
 * (features 144, 145, 146, 296, 297, 298).
 *
 * ## Why this module exists
 *
 * Everything the reader is told about "where am I" is a character range in the
 * page's plain text: the sentence being read aloud, the word inside it, the
 * paragraph the eye is parked on. None of those ranges is a position in the
 * DOM. The DOM layer renders one `<span>` per PDF.js text item, in order, and
 * the plain text is built from the same items — but with **spaces the DOM does
 * not have**.
 *
 * `textContentToPlainText` inserts a space between two runs when the
 * typesetting says a word space belongs there. The DOM has no such character:
 * the gap is empty paper. So a plain-text offset of 14 is not "the 14th
 * character of the DOM"; it is the 14th character of a string that contains
 * characters the page does not show.
 *
 * Feeding a plain-text offset to the DOM directly puts the highlight one word
 * early or late — which is exactly as wrong as an annotation landing on the
 * wrong line, and it looks exactly as convincing.
 *
 * ## The fix: build the map with the text
 *
 * The mapping is computed from the same pass that builds the text, so the two
 * cannot disagree. Each text item contributes a {@link RunRange} saying where
 * its own characters landed in the plain text. The item's index is the join
 * key: the DOM layer renders one span per item, in order, so the index is what
 * connects a character range to an element.
 *
 * ## The inserted space belongs to nobody
 *
 * The space the builder inserts between two runs is in **neither** run's
 * range. A run's range covers only the characters that came from that run's
 * own text. This is the whole reason the map is built here rather than
 * derived later: a space that belonged to a run would make the highlight one
 * character wide at every word boundary, which on a page of prose is a
 * highlight that is visibly in the wrong place.
 *
 * ## The offsets are UTF-16 code units
 *
 * Because the consumer is the browser's text layer, and `Range.setStart` and
 * `textContent` index UTF-16. A page with an emoji in it must not drift by one
 * per non-ASCII character — and it is the same unit the narration's
 * {@link CharSpan} uses, which is what lets the two be compared directly.
 */

import type { TextItemLike } from '@/lib/pdfText';
import type { CharSpan } from '@/lib/narration';
import { paragraphs as splitParagraphs, type Paragraph } from '@/lib/reading';

// ── The shapes ─────────────────────────────────────────────────────────

/**
 * Where one text item's own characters landed in the plain text.
 *
 * One entry per text item, in item order. The `itemIndex` is the join key:
 * the DOM layer renders one `<span>` per item, so the index says which span a
 * character range belongs to.
 */
export interface RunRange {
  /** Where this item's own text starts in the plain text. */
  readonly plainStart: number;
  /** How long the item's own text is, in UTF-16 code units. */
  readonly plainLength: number;
  /** The item's index in PDF.js's text-content list. */
  readonly itemIndex: number;
}

/**
 * A page's plain text and the map onto its runs.
 *
 * A union rather than a nullable, because "this page has no text layer" and
 * "this page has a text layer whose map is empty" are different facts: the
 * first is a scan and the second is a page whose every glyph is whitespace.
 * Collapsing them into `null` makes the second look like the first, and a
 * caller that meant "dim everything" would dim a scan instead of doing
 * nothing.
 */
export type TextMap =
  | { readonly kind: 'empty' }
  | { readonly kind: 'mapped'; readonly text: string; readonly runs: RunRange[] };

/**
 * One item of the text layer, and how much of it a mark covers.
 *
 * A sentence can start in the middle of a run and end in the middle of
 * another, so the answer to "what should be painted" is a *set of items* with
 * a partially-covered first and last — not a single range.
 */
export type MarkedItem =
  | { readonly kind: 'full'; readonly itemIndex: number }
  | {
      readonly kind: 'partial';
      readonly itemIndex: number;
      readonly fromChar: number;
      readonly toChar: number;
    };

/**
 * Where a paragraph starts and ends in the plain text.
 *
 * Derived from the paragraph type the reading modes already use, so there is
 * one definition of a paragraph in the app rather than two.
 */
export type ParagraphBoundary = Pick<Paragraph, 'start' | 'end'>;

// ── Building the map ───────────────────────────────────────────────────

/** The owner of a character that belongs to no text item. */
const NO_OWNER = -1;

/** A character of the raw text, and which text item it came from. */
interface RawChar {
  readonly ch: string;
  /** The item's index, or {@link NO_OWNER} for a separator. */
  readonly owner: number;
}

/**
 * Gap, as a fraction of font height, above which two runs count as separate
 * words.
 *
 * Mirrors `pdfText.ts`: kerning and letter-spacing produce gaps far below
 * this; a real word space is a sizeable fraction of an em. Chinese, Japanese
 * and Thai runs abut, and must not gain a space that was never typeset.
 */
const SPACE_GAP_RATIO = 0.2;

/** Baseline drift, in font heights, still counted as the same line. */
const SAME_LINE_RATIO = 0.5;

/** A run carrying usable position data, narrowed so the fields are non-optional. */
type PlacedItem = TextItemLike & { transform: number[]; width: number };

function hasGeometry(item: TextItemLike): item is PlacedItem {
  return (
    Array.isArray(item.transform) &&
    item.transform.length >= 6 &&
    item.transform.every((n) => Number.isFinite(n)) &&
    typeof item.width === 'number' &&
    Number.isFinite(item.width)
  );
}

/**
 * Whether a word space belongs between two adjacent runs.
 *
 * A copy of the rule in `pdfText.ts`, which keeps it private. The two copies
 * are pinned against each other by the agreement test in `textMap.test.ts`:
 * the plain text this module produces is compared, character for character,
 * with `textContentToPlainText`'s over a corpus of item shapes. If the two
 * rules ever drift, that test fails rather than the highlight quietly moving
 * a word.
 */
function needsSpaceBetween(prev: TextItemLike, next: TextItemLike): boolean {
  if (/\s$/.test(prev.str) || /^\s/.test(next.str)) return false;
  if (!hasGeometry(prev) || !hasGeometry(next)) return true;

  const fontHeight = Math.hypot(prev.transform[2], prev.transform[3]);
  if (fontHeight === 0) return true;

  const gap = next.transform[4] - (prev.transform[4] + prev.width);
  const baselineDrift = Math.abs(next.transform[5] - prev.transform[5]);
  if (baselineDrift > SAME_LINE_RATIO * fontHeight) {
    // A different line; `hasEOL` will record the break.
    return false;
  }

  return gap >= SPACE_GAP_RATIO * fontHeight;
}

/** Whether an item carries text at all. Items with no `str` mark structure. */
function isTextItem(item: unknown): item is TextItemLike {
  if (typeof item !== 'object' || item === null) return false;
  if (!('str' in item)) return false;
  return typeof item.str === 'string';
}

/** The whitespace set JavaScript's `\s` and `trim()` agree on. */
const WHITESPACE = /\s/;

function isWhitespace(ch: string): boolean {
  return WHITESPACE.test(ch);
}

/**
 * Joins PDF.js's text items into the raw text, remembering who owns each
 * character.
 *
 * The raw text is the same string `textContentToPlainText` builds before it
 * tidies it: item texts, a space where the typesetting wants one, and a
 * newline at the end of a line. The owner of a character is the item it came
 * from, or {@link NO_OWNER} for a separator the builder inserted — which is
 * how the inserted space ends up in nobody's range.
 *
 * Items are indexed by the items that carry text, in order. That is the same
 * order the DOM layer renders its spans in, so the index is the join key.
 */
function buildRaw(items: readonly unknown[]): RawChar[] {
  const out: RawChar[] = [];
  let prev: TextItemLike | null = null;
  let itemIndex = -1;

  for (const raw of items) {
    if (!isTextItem(raw)) continue;

    const { str } = raw;
    if (str.length > 0) {
      if (prev !== null && needsSpaceBetween(prev, raw)) {
        out.push({ ch: ' ', owner: NO_OWNER });
      }
      itemIndex += 1;
      // By code unit, not by code point: the offsets this module reports are
      // UTF-16, and an astral character is two of them.
      for (let i = 0; i < str.length; i += 1) {
        out.push({ ch: str[i], owner: itemIndex });
      }
      prev = raw;
    } else if (raw.hasEOL) {
      prev = null;
    }

    if (raw.hasEOL) {
      out.push({ ch: '\n', owner: NO_OWNER });
      prev = null;
    }
  }

  return out;
}

/**
 * Tidies the raw text, carrying the owners through.
 *
 * The rules are the ones `tidyWhitespace` applies, expressed as one pass:
 *
 * - a carriage return becomes a newline;
 * - a run of whitespace becomes a single space, or a single newline when the
 *   run contains one;
 * - a run at the very start or the very end of the text is dropped.
 *
 * The owner of a collapsed run is the owner of its first character, except
 * when the run contains a newline — then it is the owner of the first
 * newline. That distinction is what keeps a builder-inserted space out of
 * every run's range while still letting an item keep its own trailing space.
 */
function tidyWithOwners(raw: readonly RawChar[]): {
  text: string;
  owners: number[];
  dropped: Map<number, number>;
} {
  // Carriage returns first: `\r\n` and a lone `\r` both become `\n`.
  const normalised: RawChar[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i].ch === '\r') {
      normalised.push({ ch: '\n', owner: raw[i].owner });
      if (i + 1 < raw.length && raw[i + 1].ch === '\n') i += 1;
      continue;
    }
    normalised.push(raw[i]);
  }

  const chars: string[] = [];
  const owners: number[] = [];
  /**
   * Where an item's characters were dropped, for an item that left nothing
   * behind. An item of pure whitespace at the edge of the page tidies away
   * entirely, and its run still needs a position.
   */
  const dropped = new Map<number, number>();

  let i = 0;
  while (i < normalised.length) {
    if (!isWhitespace(normalised[i].ch)) {
      chars.push(normalised[i].ch);
      owners.push(normalised[i].owner);
      i += 1;
      continue;
    }

    // A run of whitespace.
    let end = i;
    let firstNewline = -1;
    while (end < normalised.length && isWhitespace(normalised[end].ch)) {
      if (normalised[end].ch === '\n' && firstNewline < 0) firstNewline = end;
      end += 1;
    }

    const leading = chars.length === 0;
    const trailing = end >= normalised.length;
    if (!leading && !trailing) {
      if (firstNewline >= 0) {
        chars.push('\n');
        owners.push(normalised[firstNewline].owner);
      } else {
        chars.push(' ');
        owners.push(normalised[i].owner);
      }
    } else {
      for (let j = i; j < end; j += 1) {
        const owner = normalised[j].owner;
        if (owner !== NO_OWNER && !dropped.has(owner)) dropped.set(owner, chars.length);
      }
    }
    i = end;
  }

  return { text: chars.join(''), owners, dropped };
}

/**
 * Builds a page's plain text and the map onto its runs.
 *
 * The plain text is character-for-character what `textContentToPlainText`
 * produces for the same items — pinned by the agreement test in
 * `textMap.test.ts` — and the run map is computed in the same pass, so the two
 * cannot drift apart.
 *
 * A page with no text (a scan) yields `{ kind: 'empty' }`.
 */
export function buildTextMap(items: readonly unknown[]): TextMap {
  const raw = buildRaw(items);
  const { text, owners, dropped } = tidyWithOwners(raw);
  if (text.length === 0) return { kind: 'empty' };

  // Each item's own characters are contiguous in the tidied text: the only
  // thing that can come between them is a collapsed whitespace run, and that
  // run takes an owner from the items on either side of it.
  const starts = new Map<number, number>();
  const ends = new Map<number, number>();
  for (let i = 0; i < owners.length; i += 1) {
    const owner = owners[i];
    if (owner === NO_OWNER) continue;
    if (!starts.has(owner)) starts.set(owner, i);
    ends.set(owner, i + 1);
  }

  // An item whose every character was tidied away — a run of nothing but
  // whitespace at the edge of the page — still occupies an index, because the
  // DOM layer rendered a span for it. It gets an empty range: nothing to
  // paint, but the indices after it stay aligned with the spans.
  const itemCount = countItems(raw);

  const runs: RunRange[] = [];
  for (let itemIndex = 0; itemIndex < itemCount; itemIndex += 1) {
    const start = starts.get(itemIndex);
    const end = ends.get(itemIndex);
    if (start === undefined || end === undefined) {
      runs.push({ plainStart: dropped.get(itemIndex) ?? 0, plainLength: 0, itemIndex });
      continue;
    }
    runs.push({ plainStart: start, plainLength: end - start, itemIndex });
  }

  return { kind: 'mapped', text, runs };
}

/** How many items carried text, which is how many spans the DOM layer made. */
function countItems(raw: readonly RawChar[]): number {
  let highest = -1;
  for (const char of raw) {
    if (char.owner > highest) highest = char.owner;
  }
  return highest + 1;
}

// ── Reading the map ────────────────────────────────────────────────────

/**
 * The items a character range covers.
 *
 * The first and last may be only partly covered, and the answer says so: a
 * sentence that starts in the middle of a run marks that run partially, from
 * the character the sentence starts at.
 *
 * A range that covers nothing — an empty span, or one that falls entirely in
 * the gaps between runs — yields no items rather than an error.
 */
export function itemsForSpan(map: TextMap, span: CharSpan): MarkedItem[] {
  if (map.kind !== 'mapped') return [];

  const start = Math.max(0, Math.min(span.start, map.text.length));
  const end = Math.max(start, Math.min(span.end, map.text.length));
  if (end <= start) return [];

  const marked: MarkedItem[] = [];
  for (const run of map.runs) {
    const runStart = run.plainStart;
    const runEnd = run.plainStart + run.plainLength;
    if (runLength(run) === 0) continue;
    if (runEnd <= start || runStart >= end) continue;

    const coveredFrom = Math.max(start, runStart);
    const coveredTo = Math.min(end, runEnd);
    if (coveredFrom === runStart && coveredTo === runEnd) {
      marked.push({ kind: 'full', itemIndex: run.itemIndex });
    } else {
      marked.push({
        kind: 'partial',
        itemIndex: run.itemIndex,
        fromChar: coveredFrom - runStart,
        toChar: coveredTo - runStart,
      });
    }
  }
  return marked;
}

/** A run's length, which is zero for an item whose text was tidied away. */
function runLength(run: RunRange): number {
  return run.plainLength;
}

/**
 * The character range an item occupies in the plain text.
 *
 * The inverse of {@link itemsForSpan}: the range of one item rather than the
 * items of one range. `null` for an item the map does not have.
 */
export function spanForItem(map: TextMap, itemIndex: number): CharSpan | null {
  if (map.kind !== 'mapped') return null;
  const run = map.runs.find((r) => r.itemIndex === itemIndex);
  if (!run) return null;
  return { start: run.plainStart, end: run.plainStart + run.plainLength };
}

/**
 * The plain-text offset where an item's own text begins.
 *
 * The space the builder inserted before the item is *not* included: it
 * belongs to neither run, so an item that was separated from the one before it
 * by a word space starts after that space.
 */
export function offsetOfItemStart(map: TextMap, itemIndex: number): number | null {
  if (map.kind !== 'mapped') return null;
  const run = map.runs.find((r) => r.itemIndex === itemIndex);
  return run ? run.plainStart : null;
}

/**
 * Where the paragraphs of this page are, in the plain text.
 *
 * A paragraph boundary is a blank line in the plain text, which is the same
 * definition the reading modes use (features 144–146) — so the focus dim, the
 * typewriter band and the paragraph scroll all agree about what a paragraph
 * is.
 *
 * Note what PDF text extraction does to blank lines: `tidyWhitespace` drops
 * them, so a page of prose usually carries one boundary rather than one per
 * paragraph. The boundaries are still the right answer for the text there is;
 * a caller that needs finer granularity drives the focus dim from the range it
 * actually has (a sentence's span, say) rather than from this list.
 */
export function paragraphsInMap(map: TextMap): ParagraphBoundary[] {
  if (map.kind !== 'mapped') return [];
  return splitParagraphs(map.text).map((paragraph) => ({
    start: paragraph.start,
    end: paragraph.end,
  }));
}

/**
 * Reconstructing readable plain text from PDF.js text items.
 *
 * A PDF stores positioned glyph runs, not words or lines. `getTextContent`
 * hands back a flat list of fragments, and the spaces between them are a
 * property of *layout*, not of the strings themselves: `"the"` and
 * `"quick"` may arrive as one run, as `"the "` and `"quick"`, or as two runs
 * with a gap that has to become a space. Getting this wrong is the single
 * biggest source of junk in a search index, so it lives in one tested place.
 *
 * Pure functions, no PDF.js import — they take the shape PDF.js actually
 * produces and can be tested with plain objects.
 */

/** The subset of a PDF.js text item this module cares about. */
export interface TextItemLike {
  str: string;
  hasEOL?: boolean;
  /** Items with `str === undefined` mark up structure, not text. */
  type?: string;
  /** PDF text-space matrix `[a, b, c, d, e, f]`; `e`/`f` place the run. */
  transform?: number[];
  /** Advance width in PDF user units. */
  width?: number;
}

function isTextItem(item: unknown): item is TextItemLike {
  return (
    typeof item === 'object' && item !== null && typeof (item as { str?: unknown }).str === 'string'
  );
}

/**
 * Gap, as a fraction of font height, above which two runs count as separate
 * words.
 *
 * Kerning and letter-spacing produce gaps far below this; a real word space is
 * a sizeable fraction of an em. Chinese, Japanese and Thai runs abut, and must
 * not gain a space that was never typeset.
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
 * Whitespace already present in the strings settles it outright. Failing that,
 * the geometry decides: two runs separated by a gap and sharing a baseline were
 * typeset as separate words; runs that abut were not. Without geometry (a
 * fragment list stripped of position data) it falls back to assuming a space,
 * which is the safe direction for Latin script.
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

/**
 * Collapses runs of spaces and blank lines while preserving paragraph breaks.
 *
 * `hasEOL` marks the end of a line, and consecutive `hasEOL`s (common in
 * justified or table-like content) must not turn into visible blank space —
 * three newlines collapse to one.
 */
export function tidyWhitespace(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/**
 * Joins PDF.js text items into readable text.
 *
 * A space is inserted between two fragments only when the typesetting says one
 * belongs there — see {@link needsSpaceBetween}. Both naive approaches are
 * wrong in ways that matter: joining with a literal `' '` turns `"the quick"`
 * into `"the  quick"` whenever the font already carried its trailing space, and
 * concatenating blindly glues separate words together *and* sprinkles spaces
 * through Chinese text. Wrecks phrase search either way.
 */
export function textContentToPlainText(items: readonly unknown[]): string {
  let out = '';
  let prev: TextItemLike | null = null;

  for (const raw of items) {
    if (!isTextItem(raw)) continue;

    const { str } = raw;
    if (str.length > 0) {
      if (prev !== null && needsSpaceBetween(prev, raw)) out += ' ';
      out += str;
      prev = raw;
    } else if (raw.hasEOL) {
      prev = null;
    }

    if (raw.hasEOL) {
      out += '\n';
      // The line break is itself the separator; the next run starts a new line.
      prev = null;
    }
  }

  return tidyWhitespace(out);
}

/** Words in a passage, whitespace-delimited. */
export function wordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed.length === 0 ? 0 : trimmed.split(/\s+/).length;
}

/**
 * Shortens text to at most `max` characters, marking the cut with an ellipsis.
 *
 * Never leaves a half word behind — "the quick brown fox…" rather than "the
 * quick brown fo…". That means the result is often shorter than the budget when
 * the next whole word would overshoot, which is the intended trade: a truncated
 * quote that reads as a typo is worse than one that is a little short.
 */
export function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (max <= 0) return '';
  if (flat.length <= max) return flat;

  // Reserve one character for the ellipsis.
  const cut = flat.slice(0, max - 1);

  // Only back off to a word boundary when the cut actually landed *inside* a
  // word. When the character dropped is whitespace or punctuation, the cut is
  // already clean and backing off further would throw away a whole word.
  const dropped = flat[cut.length] ?? '';
  const landsMidWord = cut.length > 0 && !/[\s.,;:!?'")\]}…-]/.test(dropped);

  if (landsMidWord) {
    const lastSpace = cut.lastIndexOf(' ');
    // No space at all in this stretch: a single long word, so cut it hard.
    if (lastSpace > 0) {
      const trimmedCut = cut.slice(0, lastSpace).replace(/[\s,;:.!?-]+$/, '');
      if (trimmedCut.length > 0) return `${trimmedCut}…`;
    }
    return `${cut.replace(/[\s,;:.!?-]+$/, '')}…`;
  }

  const trimmed = cut.replace(/[\s,;:.!?-]+$/, '');
  // A one-character budget has no room for content alongside the ellipsis.
  return trimmed.length > 0 ? `${trimmed}…` : '…';
}

/** How a selection should be attributed in a citation. */
export interface CitationSource {
  /** Document title; falls back to a neutral label when empty. */
  title: string;
  /** 1-based page number. */
  page: number;
}

/** `Title, p. 7` — the attribution half of a citation (feature 56). */
export function formatCitation({ title, page }: CitationSource): string {
  const name = title.trim() || 'Untitled document';
  const pageLabel = Number.isFinite(page) && page > 0 ? `p. ${Math.round(page)}` : '';
  return pageLabel ? `${name}, ${pageLabel}` : name;
}

/**
 * A quoted passage plus its attribution, ready to paste into notes or a chat.
 *
 * The quote is truncated by default: pasting a whole chapter with a citation
 * appended helps nobody.
 */
export function buildQuotedCitation(text: string, source: CitationSource, maxLength = 240): string {
  return `"${truncate(text, maxLength)}"\n— ${formatCitation(source)}`;
}

/**
 * The word a selection is really about, for dictionary lookup (feature 61).
 *
 * A double-click selects exactly one word; a dragged selection may be a phrase
 * or a sentence. Leading and trailing punctuation is stripped either way, so
 * looking up `"locus,"` finds *locus*.
 */
export function lookupTerm(text: string): string | null {
  const cleaned = text
    .trim()
    // Curly quotes and dashes are ordinary text to the user, not delimiters.
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    .replace(/\s+/g, ' ');

  return cleaned.length === 0 ? null : cleaned;
}

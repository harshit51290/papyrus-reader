/**
 * Feature 64. Column-aware text selection.
 *
 * A user drags across a two-column page and the browser happily selects from
 * the middle of the left column, across the gutter, and back up the right
 * column — reading order in the wrong order. This module detects where the
 * columns are, from the x-extents of laid-out glyphs or fragments, so the
 * selection logic can reason about which column a run belongs to.
 *
 * What this is: a pure, positional detector. It takes intervals (a fragment's
 * left edge and width, in any consistent unit — PDF user units, CSS pixels,
 * whatever the caller measured) and returns the column **bands**: intervals
 * merged across any gap narrower than `gutterPx`, split across wider ones.
 *
 * What this is not: it does not find sentences, does not hyphenate, does not
 * look at text content at all, and does not claim two bands are *semantically*
 * two columns — a three-column page and a centered narrow block both yield
 * three bands. The caller decides what to do with the bands (restrict,
 * snap, or annotate). Honest detection of a *gutter* cannot be had without a
 * gap threshold, so the threshold is a parameter with a documented default.
 *
 * The honest claim: bands are positional intervals separated by real gaps.
 * Everything else is the caller's judgement.
 */

/** A horizontal extent, in the caller's units. */
export interface ColumnItem {
  /** Left edge. */
  x: number;
  /** Width of the extent (negative widths are treated as zero). */
  width: number;
}

/** One contiguous column of laid-out content. */
export interface ColumnBand {
  /** Left edge of the column. */
  left: number;
  /** Right edge of the column. */
  right: number;
}

/** Default gutter threshold: gaps wider than this split columns (PDF user units). */
export const DEFAULT_COLUMN_GUTTER = 24;

/**
 * The column bands for a set of fragments.
 *
 * Algorithm: collect every `[x, x + width]` interval (dropping zero-width
 * fragments), sort by left edge, then merge — intervals separated by a gap
 * of at most `gutterPx` belong to the same column (word spaces and line
 * fragments inside a column are narrower than a gutter); a wider gap opens a
 * new band. Returns the merged bands, left to right.
 *
 * An empty input returns `[]`, not one degenerate band.
 */
export function detectColumnBands(
  items: readonly ColumnItem[],
  gutterPx: number = DEFAULT_COLUMN_GUTTER,
): ColumnBand[] {
  const gutter = Math.max(0, Number.isFinite(gutterPx) ? gutterPx : DEFAULT_COLUMN_GUTTER);

  const intervals: ColumnBand[] = [];
  for (const item of items) {
    if (!Number.isFinite(item.x) || !Number.isFinite(item.width)) continue;
    const width = Math.max(0, item.width);
    // A zero-width fragment is a point; a point cannot widen a column and is
    // skipped rather than opening a spurious band at its coordinate.
    if (width === 0) continue;
    intervals.push({ left: item.x, right: item.x + width });
  }
  if (intervals.length === 0) return [];

  intervals.sort((a, b) => a.left - b.left || a.right - b.right);

  const bands: ColumnBand[] = [];
  let current: ColumnBand = { ...intervals[0] };
  for (let i = 1; i < intervals.length; i += 1) {
    const next = intervals[i];
    if (next.left - current.right <= gutter) {
      // Same column: the gap is word-space sized, not gutter sized.
      current.right = Math.max(current.right, next.right);
    } else {
      bands.push(current);
      current = { ...next };
    }
  }
  bands.push(current);
  return bands;
}

/**
 * The index of the band a horizontal position falls inside, or -1.
 *
 * A position exactly on a band's right edge belongs to the band on its left
 * (edges are inclusive on the inside); a position in a gutter belongs to no
 * band, which is the honest answer for a gutter is outside every column.
 */
export function bandIndexAt(bands: readonly ColumnBand[], x: number): number {
  for (let i = 0; i < bands.length; i += 1) {
    if (x >= bands[i].left && x <= bands[i].right) return i;
  }
  return -1;
}

/** Whether two fragments can belong to the same column, given the bands. */
export function sameColumn(bands: readonly ColumnBand[], a: ColumnItem, b: ColumnItem): boolean {
  const bandA = bandIndexAt(bands, a.x);
  const bandB = bandIndexAt(bands, b.x);
  return bandA !== -1 && bandA === bandB;
}

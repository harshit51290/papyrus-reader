/**
 * Page layout maths for continuous scroll.
 *
 * Virtualising a PDF viewer means knowing every page's rendered height *before*
 * any page is rendered — that is what lets the scrollbar be truthful and lets
 * page 400 be reached without rendering pages 1–399. These are pure functions
 * so the arithmetic can be tested without a DOM or a PDF.
 *
 * All indices in this module are **0-based**; the UI converts to 1-based at the
 * boundary.
 */

/** Gap between pages, in CSS px. Matches the visual gutter. */
export const GAP_PX = 16;

/** Extra pages rendered beyond the viewport, to avoid blank frames on scroll. */
export const OVERSCAN_PAGES = 2;

export interface PageLayout {
  /** Rendered height of each page in CSS px. */
  heights: number[];
  /** Top offset of each page within the scroll content. */
  offsets: number[];
  /** Total scrollable content height. */
  totalHeight: number;
  /** Gap actually used, so callers can render matching margins. */
  gap: number;
}

/**
 * Turns a list of page heights into offsets and a total height.
 *
 * Heights are not clamped: a zero or negative height would make offsets
 * non-monotonic and break the binary search in {@link pageAtScrollTop}.
 */
export function computeLayout(heights: number[], gap: number = GAP_PX): PageLayout {
  const safeGap = Math.max(0, gap);
  const offsets: number[] = [];
  let cursor = 0;

  for (const h of heights) {
    offsets.push(cursor);
    cursor += Math.max(1, h) + safeGap;
  }

  // The trailing gap would otherwise add a scrollbar-sized blank strip.
  const totalHeight = heights.length === 0 ? 0 : cursor - safeGap;

  return { heights, offsets, totalHeight, gap: safeGap };
}

/**
 * Half-open range `[start, end)` of pages to render for a viewport.
 *
 * Always returns a non-empty range when the document has pages: an empty range
 * would render nothing, which is how viewers end up showing a blank pane.
 */
export function visibleRange(
  layout: PageLayout,
  scrollTop: number,
  viewportHeight: number,
  overscan: number = OVERSCAN_PAGES,
): { start: number; end: number } {
  const count = layout.heights.length;
  if (count === 0) return { start: 0, end: 0 };

  const pad = Math.max(0, overscan);
  const start = Math.max(0, pageAtScrollTop(layout, scrollTop) - pad);
  // +1 because the page the viewport bottom lands in must be included.
  const lastVisible = pageAtScrollTop(layout, scrollTop + Math.max(0, viewportHeight));
  const end = Math.min(count, lastVisible + 1 + pad);

  return { start, end: Math.max(start + 1, end) };
}

/**
 * Index of the page occupying `y` in scroll-content space.
 *
 * Returns the page the reader is actually looking at, which is not simply the
 * page whose *top* is above `y`: once a page's bottom edge has scrolled past,
 * the viewport is in the gap heading toward the next page, and the page counter
 * should already read that next page. So after the binary search finds the last
 * page starting at or above `y`, any page that has been scrolled fully past is
 * skipped forward.
 *
 * O(log n) plus a short forward walk, which keeps this cheap enough to run on
 * every scroll frame — it also drives the page counter and the TOC highlight.
 *
 * Clamps out-of-range coordinates to the first or last page.
 */
export function pageAtScrollTop(layout: PageLayout, y: number): number {
  const { offsets, heights } = layout;
  if (offsets.length === 0) return 0;
  if (y < 0) return 0;
  if (y >= layout.totalHeight) return heights.length - 1;

  // Last page whose offset is <= y.
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= y) lo = mid;
    else hi = mid - 1;
  }

  // Walk forward while the viewport is past this page's bottom edge. At most a
  // couple of steps in practice, since the gap is smaller than a page.
  while (lo < heights.length - 1 && y >= offsets[lo] + Math.max(1, heights[lo])) {
    lo++;
  }

  return lo;
}

/** Top offset of a page, for scrolling it into view. */
export function offsetForPage(layout: PageLayout, pageIndex: number): number {
  if (layout.offsets.length === 0) return 0;
  const clamped = Math.min(Math.max(0, pageIndex), layout.offsets.length - 1);
  return layout.offsets[clamped];
}

/** Total pages. */
export function pageCount(layout: PageLayout): number {
  return layout.heights.length;
}

/**
 * How far through the document a scroll position is, 0–1.
 *
 * Returns 0 for an empty document rather than dividing by zero.
 */
export function scrollProgress(
  layout: PageLayout,
  scrollTop: number,
  viewportHeight = 0,
): number {
  const max = Math.max(0, layout.totalHeight - Math.max(0, viewportHeight));
  if (max === 0) return layout.totalHeight > 0 ? 1 : 0;
  return Math.min(1, Math.max(0, scrollTop / max));
}

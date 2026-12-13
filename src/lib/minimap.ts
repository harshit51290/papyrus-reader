import { rotatedSize } from '@/lib/rotation';
import type { PageSize } from '@/lib/pageGeometry';

/**
 * Geometry for the scroll minimap (features 147–149).
 *
 * A minimap is a *map*, not a rendering: the whole document has to fit in the
 * rail at once, so every page's band is scaled down until the book is exactly as
 * tall as the rail. On a 583-page PDF that is about 1.2 CSS px per page, which
 * is the whole point — you are seeing the extent, not reading it.
 *
 * That is also why this does not reuse `pageAtScrollTop` from
 * {@link pageLayout}. That helper floors every page at 1px, because a page being
 * *rendered* below 1px would break its own binary search and disappear. A
 * minimap band has no such obligation: a document twice as long as the rail
 * really does need bands below one pixel, and forcing them to 1px would make the
 * map overflow its rail — reintroducing a scroller into the surface whose entire
 * job is to be the thing you do not scroll.
 *
 * Bands are laid out on a cumulative-pixel basis rather than as float fractions,
 * so the book always ends exactly at the bottom of the rail and no page drifts
 * by a rounding error from the one above it.
 */

/** Width of the rail, in CSS px. */
export const MINIMAP_WIDTH = 24;

/**
 * Width of the line marking where the reader is.
 *
 * Wider than the annotation and bookmark ticks on purpose: "you are here" has to
 * be findable at a glance among a book's worth of other marks, and on a
 * 583-page document that means a band at least four times taller than the page
 * it covers.
 */
export const MINIMAP_POSITION_BAND = 6;

/** Height of a tick for a bookmarked or highlighted page. */
export const MINIMAP_MARK_BAND = 2;

/** How far PageUp and PageDown move along the rail. */
export const MINIMAP_KEY_STEP = 10;

/** A map of the document onto a rail. */
export interface MinimapLayout {
  /** Pages in the document. */
  readonly pageCount: number;
  /** One band's height per page, in CSS px. Sums to `trackHeight`. */
  readonly heights: number[];
  /** Top of each page's band, in CSS px. */
  readonly offsets: number[];
  /** Height of the rail's track, in CSS px. */
  readonly trackHeight: number;
  /** Rail width, in CSS px. */
  readonly width: number;
}

/**
 * Maps a document onto a rail of the given size.
 *
 * Bands are proportional to each page's *rotated* height, so a landscape page
 * held among portrait ones really is a taller slice of the map and the reader
 * can see that a big fold-out sits there. The rotation is the reader's, folded
 * in the same way the reading surface folds it in, for the same reason.
 */
export function minimapLayout(
  sizes: PageSize[],
  box: { width: number; height: number; rotation?: number },
): MinimapLayout {
  const width = Math.max(0, box.width);
  const trackHeight = Math.max(0, box.height);
  const rotation = box.rotation ?? 0;

  const count = sizes.length;
  const offsets: number[] = [];
  const heights: number[] = [];

  if (count === 0 || trackHeight === 0) {
    return { pageCount: count, heights, offsets, trackHeight, width };
  }

  // A page with no height would be a zero-height band that no y can land in, so
  // it gets one PDF unit to itself. `measurePageSizes` already substitutes a real
  // page size for an unreadable one, so this only guards a caller passing raw.
  const units = sizes.map((size) => Math.max(1, rotatedSize(size, rotation).height));
  const total = units.reduce((sum, h) => sum + h, 0);

  let cursor = 0;
  let walked = 0;
  for (let i = 0; i < count; i++) {
    offsets.push(cursor);
    walked += units[i];
    // The last band ends exactly at the bottom of the rail rather than at the
    // bottom of the book, so the map and the rail share an edge.
    const next = i === count - 1 ? trackHeight : Math.round((walked / total) * trackHeight);
    heights.push(Math.max(0, next - cursor));
    cursor = next;
  }

  return { pageCount: count, heights, offsets, trackHeight, width };
}

/**
 * The page a y coordinate in the rail lands on, 1-based and clamped.
 *
 * Bands narrower than a pixel still get their own slot in the walk, so a
 * document twice as long as the rail resolves to a real page rather than to
 * whichever page happens to own the nearest whole pixel.
 */
export function pageAtMinimapY(layout: MinimapLayout, y: number): number {
  const count = layout.pageCount;
  if (count === 0) return 1;
  if (!Number.isFinite(y) || y <= 0) return 1;
  if (y >= layout.trackHeight) return count;

  // Last band whose top is at or above y.
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (layout.offsets[mid] <= y) lo = mid;
    else hi = mid - 1;
  }

  // Forward past any bands the rounding squeezed to nothing, so a y inside a
  // zero-height band resolves to the next page with somewhere to be.
  while (lo < count - 1 && layout.offsets[lo] + layout.heights[lo] <= y) lo++;

  return lo + 1;
}

/**
 * A band on the rail for one page, held inside the track.
 *
 * `minHeight` is what keeps a mark visible: a single page of a long document is
 * a fraction of a pixel tall, and a marker exactly as tall as the page it marks
 * is a marker nobody ever sees.
 */
export function minimapBand(
  layout: MinimapLayout,
  pageNumber: number,
  minHeight: number,
): { top: number; height: number } | null {
  if (layout.pageCount === 0 || !(layout.trackHeight > 0)) return null;
  const index = Math.round(pageNumber) - 1;
  if (index < 0 || index >= layout.pageCount) return null;

  const offset = layout.offsets[index];
  const share = layout.heights[index];
  // The rail is on screen a frame before it has been measured, so the bands do
  // not exist yet. Drawing from them would be arithmetic on `undefined`, and a
  // band at `NaN` is an invisible one that silently claims nothing.
  if (offset === undefined || share === undefined) return null;

  const height = Math.max(minHeight, share);
  // Flush with the top edge rather than pushed down, or page 1's marker would
  // sit below the start of the book.
  const top = Math.max(0, Math.min(offset, layout.trackHeight - height));

  return { top, height: Math.max(1, Math.min(height, layout.trackHeight)) };
}

/** The band marking the reader's current page (feature 147). */
export function positionBand(
  layout: MinimapLayout,
  pageNumber: number,
): { top: number; height: number } | null {
  return minimapBand(layout, pageNumber, MINIMAP_POSITION_BAND);
}

/** A tick for a page carrying bookmarks or highlights (feature 149). */
export function markBand(
  layout: MinimapLayout,
  pageNumber: number,
): { top: number; height: number } | null {
  return minimapBand(layout, pageNumber, MINIMAP_MARK_BAND);
}

/**
 * The marked pages of a document, from the two count maps the reader surface
 * already builds (feature 149).
 *
 * Counts rather than the marks themselves, for the reason given at
 * `ReaderSurface`: a rail asks "is this page marked" for pages it has not read,
 * and handing it the annotation list would make it walk a list that grows with
 * the document. Both outputs are ascending, so the component draws them in
 * document order without sorting at paint time.
 */
export function markedPages(
  bookmarks: Map<number, number> | undefined,
  annotations: Map<number, number> | undefined,
  pageCount: number,
): { bookmarks: number[]; highlights: number[] } {
  return {
    bookmarks: pagesWithMarks(bookmarks, pageCount),
    highlights: pagesWithMarks(annotations, pageCount),
  };
}

/** Ascending, in-range pages whose count is above zero. */
function pagesWithMarks(counts: Map<number, number> | undefined, pageCount: number): number[] {
  if (!counts || counts.size === 0) return [];
  const pages: number[] = [];
  for (const [page, count] of counts) {
    if (!Number.isInteger(page) || page < 1 || page > pageCount) continue;
    if (!(count > 0)) continue;
    pages.push(page);
  }
  return pages.sort((a, b) => a - b);
}

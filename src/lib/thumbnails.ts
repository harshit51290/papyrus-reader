import {
  computeLayout,
  offsetForPage,
  pageAtScrollTop,
  visibleRange,
  type PageLayout,
} from '@/lib/pageLayout';
import { scaleForWidth, type PageSize } from '@/lib/pageGeometry';
import { rotatedSize } from '@/lib/rotation';

/**
 * Layout maths for the thumbnail rail (features 25–26).
 *
 * Deliberately built on {@link computeLayout} rather than a second layout
 * engine: a thumbnail rail is the same problem as continuous scroll — a
 * heterogeneous list of heights inside a virtualised scroller — and two
 * implementations of "which items are visible" is how the two drift apart.
 *
 * All indices are 0-based; the UI converts to 1-based at the boundary.
 */

/** Default width of the thumbnail image itself, in CSS px. */
export const THUMBNAIL_WIDTH = 148;

/** Rail width implied by {@link THUMBNAIL_WIDTH}, plus its own chrome. */
export const THUMBNAIL_RAIL_WIDTH = 184;

/** Vertical gap between thumbnails. */
export const THUMBNAIL_GAP = 10;

/** Height reserved for the page-number label under each thumbnail. */
export const THUMBNAIL_LABEL_HEIGHT = 22;

/**
 * Height of the bookmark/annotation marker strip (feature 149).
 *
 * A real constant rather than a Tailwind class, because it has to be added into
 * the slot arithmetic: an absolutely-positioned marker row that is not reserved
 * in the layout height would overlap the label below it and push the next
 * thumbnail's offset out by however much it borrowed.
 */
export const THUMBNAIL_MARKER_HEIGHT = 12;

/** Extra thumbnails rendered above and below the viewport. */
export const THUMBNAIL_OVERSCAN = 3;

export const THUMBNAIL_RAIL_MIN = 96;
export const THUMBNAIL_RAIL_MAX = 320;

/**
 * Thumbnail heights for a document.
 *
 * Widths are uniform and heights follow each page's aspect ratio, so a document
 * mixing portrait and landscape lays out correctly instead of assuming every
 * page is the same shape.
 *
 * The aspect ratio is taken *after* rotation (features 20–22). A page turned a
 * quarter turn is as wide as it is tall, and sizing its thumbnail from the
 * unrotated shape would reserve the wrong slot and misalign every offset below
 * it.
 */
export function thumbnailHeights(
  sizes: PageSize[],
  targetWidth = THUMBNAIL_WIDTH,
  rotation: number = 0,
): number[] {
  return sizes.map((size) => {
    const box = rotatedSize(size, rotation);
    return Math.round(scaleForWidth(box, targetWidth) * box.height);
  });
}

/**
 * Total slot height per thumbnail: image, marker strip, and label.
 *
 * Both chrome rows are inside the slot rather than outside it so that the image,
 * its markers and its number always travel together when the rail scrolls.
 *
 * The marker strip is reserved whether or not the page has anything marked.
 * Making it conditional would be cheaper on a book with no bookmarks at all, but
 * it would mean the offsets depend on the *content* of the document, and a
 * reader who stars a page at the top of the rail would watch every thumbnail
 * below it jump by twelve pixels.
 */
export function thumbnailSlotHeight(imageHeight: number): number {
  return imageHeight + THUMBNAIL_MARKER_HEIGHT + THUMBNAIL_LABEL_HEIGHT;
}

/** A rail layout: thumbnail images, slots, and offsets. */
export interface ThumbnailLayout extends PageLayout {
  /** Rendered image height per page. */
  imageHeights: number[];
  /** Image plus label, per page. */
  slotHeights: number[];
}

/**
 * Turns page sizes into a rail layout.
 *
 * The gap is applied *between slots only*, which `computeLayout` already does —
 * it never adds a trailing gap — so the total height has no phantom strip at the
 * bottom.
 */
export function thumbnailLayout(
  sizes: PageSize[],
  targetWidth = THUMBNAIL_WIDTH,
  rotation: number = 0,
): ThumbnailLayout {
  const imageHeights = thumbnailHeights(sizes, targetWidth, rotation);
  const slotHeights = imageHeights.map(thumbnailSlotHeight);
  const base = computeLayout(slotHeights, THUMBNAIL_GAP);

  return { ...base, imageHeights, slotHeights };
}

/** Half-open range of thumbnails to render for a viewport. */
export function visibleThumbnails(
  layout: ThumbnailLayout,
  scrollTop: number,
  viewportHeight: number,
  overscan = THUMBNAIL_OVERSCAN,
): { start: number; end: number } {
  return visibleRange(layout, scrollTop, viewportHeight, overscan);
}

/** Top offset of a thumbnail, for scrolling it into view. */
export function offsetForThumbnail(layout: ThumbnailLayout, index: number): number {
  return offsetForPage(layout, index);
}

/** Index of the thumbnail nearest a scroll position. */
export function thumbnailAtScrollTop(layout: ThumbnailLayout, scrollTop: number): number {
  return pageAtScrollTop(layout, scrollTop);
}

/**
 * The scroll position that brings a thumbnail into view, or `null` when it is
 * already on screen.
 *
 * Returning `null` is the important half. A rail that centres the current page
 * unconditionally fights the reader on every scroll they make themselves.
 *
 * When the target *is* off screen this scrolls the minimum distance that clears
 * it, plus a margin of breathing room — centring instead would swing the rail
 * far past the page for no reason, and would try to scroll past the end of the
 * content at the last page.
 *
 * `margin` is clamped so a target taller than the rail still lands correctly.
 */
export function scrollTopToReveal(
  layout: ThumbnailLayout,
  index: number,
  scrollTop: number,
  viewportHeight: number,
  margin = THUMBNAIL_GAP * 2,
): number | null {
  if (layout.heights.length === 0) return null;

  const target = Math.min(Math.max(0, index), layout.heights.length - 1);
  const top = offsetForThumbnail(layout, target);
  const height = layout.heights[target];

  // Any overlap at all counts as visible. Stricter bounds make the first page
  // unreachable at the top of the rail, where there is nothing to scroll.
  const onScreen = top < scrollTop + viewportHeight && top + height > scrollTop;
  if (onScreen) return null;

  const maxScroll = Math.max(0, layout.totalHeight - viewportHeight);
  // Half the spare room at most: never demand more margin than the rail can give.
  const gap = Math.max(0, Math.min(margin, (viewportHeight - height) / 2));

  const next =
    top < scrollTop
      ? // Above the fold: bring its top into view with room above it.
        top - gap
      : // Below the fold: bring its bottom into view with room below it.
        top + height - viewportHeight + gap;

  return Math.min(maxScroll, Math.max(0, next));
}

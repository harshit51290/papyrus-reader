import { computeLayout, visibleRange, type PageLayout } from '@/lib/pageLayout';
import { rotatedSize } from '@/lib/rotation';
import type { PageSize } from '@/lib/pageGeometry';

/**
 * Geometry for the overview grid (feature 84).
 *
 * A grid of every page is the same virtualisation problem as the thumbnail rail
 * and continuous scroll — a long heterogeneous list inside a scroller — so this
 * is built on the shared engine in {@link pageLayout} rather than on a second
 * one. Only the *shape* is new: rows of equal height rather than a column of
 * varying height, which is what makes "which row is on screen" a division rather
 * than a search.
 *
 * Rows are uniform on purpose. A grid with ragged rows is harder to scan and
 * makes every row offset depend on the tallest page in the book; a reader
 * looking for a diagram wants to *see* the shape of the document, and rows of
 * one height are what give that.
 *
 * All indices are 0-based; the UI converts to 1-based page numbers at the
 * boundary, as everywhere else in this codebase.
 */

/** Width of one page tile, in CSS px. */
export const OVERVIEW_TILE_WIDTH = 132;

/**
 * How tall a cell is, as a multiple of its width.
 *
 * A4 is about 1.414, and 1.5 leaves a little slack so the common case does not
 * need scaling down. A page taller than this is fitted to the cell rather than
 * allowed to overflow into the row below — see {@link overviewScale}.
 */
export const OVERVIEW_TILE_ASPECT = 1.5;

/** Height reserved for the page-number label under each tile. */
export const OVERVIEW_LABEL_HEIGHT = 20;

/** Horizontal and vertical gutter between cells. */
export const OVERVIEW_GAP = 12;

/** Padding inside the scrolling area, so a tile is not flush to the window. */
export const OVERVIEW_PADDING = 16;

/** Extra rows mounted above and below the viewport. */
export const OVERVIEW_ROW_OVERSCAN = 1;

/** The greatest number of columns a grid is ever laid out in. */
export const OVERVIEW_MAX_COLUMNS = 12;

/** A grid layout: uniform rows of pages, plus everything needed to place one. */
export interface OverviewLayout extends PageLayout {
  /** Pages in the document. */
  readonly pageCount: number;
  /** Pages per row. */
  readonly columns: number;
  /** Rows needed to hold every page. */
  readonly rows: number;
  /** Rendered width of one page tile, in CSS px. */
  readonly tileWidth: number;
  /** Height of the tile area within a cell, in CSS px. */
  readonly tileHeight: number;
  /** Width of one row of tiles, gutters included, in CSS px. */
  readonly contentWidth: number;
}

/**
 * How many page tiles fit across `usableWidth`.
 *
 * Whole tiles only. A grid whose last column is 40px wide reads as a rendering
 * fault rather than as a grid, and there is no argument for a partial column.
 *
 * The gutter counts. `floor(width / tile)` is the obvious formula and it is
 * wrong: n tiles need n tiles *and* n-1 gutters, so a row sized by the tile
 * width alone overflows by almost a whole gutter's worth of pixels on every row
 * that is not an exact multiple. The panes this grid lives in are not exact
 * multiples of 132, so in practice that is every row, and the grid grows a
 * horizontal scrollbar it does not need.
 *
 * Capped so a very wide window does not produce a 40-tile row: past a dozen
 * across, nobody can hold the row in their head and every tile is too small to
 * recognise a page in.
 */
export function overviewColumns(
  usableWidth: number,
  tileWidth: number = OVERVIEW_TILE_WIDTH,
): number {
  if (!(usableWidth > 0) || !(tileWidth > 0)) return 1;
  // `n` tiles with `n - 1` gutters occupy `n * tile + (n - 1) * gap`, so solve
  // for n: `(usable + gap) / (tile + gap)`.
  const fit = Math.floor((usableWidth + OVERVIEW_GAP) / (tileWidth + OVERVIEW_GAP));
  return Math.min(OVERVIEW_MAX_COLUMNS, Math.max(1, fit));
}

/**
 * The tile width actually used.
 *
 * Narrower than the preferred width on a pane too small for one whole tile, so
 * a grid in a narrow window still shows a page rather than overflowing.
 */
export function overviewTileWidth(
  usableWidth: number,
  tileWidth: number = OVERVIEW_TILE_WIDTH,
): number {
  if (!(usableWidth > 0)) return tileWidth;
  return Math.min(tileWidth, usableWidth);
}

/**
 * Turns a document into a grid layout.
 *
 * `heights` carries one entry per *row* rather than per page, which is what
 * makes this a `PageLayout` directly: every virtualisation helper in
 * {@link pageLayout} then works on the grid without knowing it is not reading.
 */
export function overviewLayout(
  pageCount: number,
  usableWidth: number,
  tileWidth: number = OVERVIEW_TILE_WIDTH,
): OverviewLayout {
  const count = Math.max(0, Math.floor(pageCount));
  const width = overviewTileWidth(usableWidth, tileWidth);
  const columns = overviewColumns(usableWidth, tileWidth);
  const rows = count === 0 ? 0 : Math.ceil(count / columns);

  const tileHeight = Math.round(width * OVERVIEW_TILE_ASPECT);
  const rowHeight = tileHeight + OVERVIEW_LABEL_HEIGHT;
  const base = computeLayout(
    Array.from({ length: rows }, () => rowHeight),
    OVERVIEW_GAP,
  );

  return {
    ...base,
    pageCount: count,
    columns,
    rows,
    tileWidth: width,
    tileHeight,
    contentWidth: columns * width + Math.max(0, columns - 1) * OVERVIEW_GAP,
  };
}

/** Half-open range of rows `[start, end)` to mount for a viewport. */
export function visibleOverviewRows(
  layout: OverviewLayout,
  scrollTop: number,
  viewportHeight: number,
  overscan: number = OVERVIEW_ROW_OVERSCAN,
): { start: number; end: number } {
  return visibleRange(layout, scrollTop, viewportHeight, overscan);
}

/** The page a cell holds, or null when the cell is past the end of the book. */
export function overviewCellPage(
  layout: OverviewLayout,
  row: number,
  column: number,
): number | null {
  if (column < 0 || column >= layout.columns || row < 0 || row >= layout.rows) return null;
  const page = row * layout.columns + column + 1;
  return page <= layout.pageCount ? page : null;
}

/** Where a page sits in the grid, or null when it is not in the document. */
export function overviewCellForPage(
  layout: OverviewLayout,
  pageNumber: number,
): { row: number; column: number } | null {
  if (layout.pageCount === 0) return null;
  const index = Math.round(pageNumber) - 1;
  if (index < 0 || index >= layout.pageCount) return null;
  return { row: Math.floor(index / layout.columns), column: index % layout.columns };
}

/**
 * The scroll position that brings a row on screen, or `null` when it already is.
 *
 * The same contract as the thumbnail rail's reveal: return `null` when there is
 * nothing to do, so a caller that is *following* the reader is not fighting them
 * every time they move.
 *
 * Written out rather than imported from `@/lib/thumbnails` because that helper
 * takes the rail's own layout type. Hoisting it next to `pageAtScrollTop` is
 * worth doing, and is reported as an integration line rather than done here,
 * because `lib/thumbnails.ts` belongs to another slice.
 */
export function scrollTopToRevealRow(
  layout: OverviewLayout,
  row: number,
  scrollTop: number,
  viewportHeight: number,
  margin = OVERVIEW_GAP * 2,
): number | null {
  if (layout.rows === 0) return null;

  const target = Math.min(Math.max(0, row), layout.rows - 1);
  const top = layout.offsets[target];
  const height = layout.heights[target];

  // Any overlap counts as visible; stricter bounds make the first row
  // unreachable at the top of the grid, where there is nothing to scroll.
  if (top < scrollTop + viewportHeight && top + height > scrollTop) return null;

  const maxScroll = Math.max(0, layout.totalHeight - viewportHeight);
  const gap = Math.max(0, Math.min(margin, (viewportHeight - height) / 2));

  const next = top < scrollTop ? top - gap : top + height - viewportHeight + gap;

  return Math.min(maxScroll, Math.max(0, next));
}

/**
 * The scale that fits one page inside a tile.
 *
 * Both axes, not just the width. A grid cell is a fixed box, so a page whose
 * aspect ratio does not match it has to fit the *other* axis too — otherwise a
 * long scanned page paints straight through the row below it.
 *
 * The rotation is folded in first, so a page the reader has turned a quarter
 * turn is previewed turned and still fits.
 */
export function overviewScale(
  size: PageSize,
  rotation: number,
  box: { width: number; height: number },
): number {
  const rotated = rotatedSize(size, rotation);
  if (!(rotated.width > 0) || !(rotated.height > 0)) return 1;
  if (!(box.width > 0) || !(box.height > 0)) return 1;
  return Math.min(box.width / rotated.width, box.height / rotated.height);
}

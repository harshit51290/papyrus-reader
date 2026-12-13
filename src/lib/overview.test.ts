import { describe, expect, it } from 'vitest';
import {
  OVERVIEW_GAP,
  OVERVIEW_LABEL_HEIGHT,
  OVERVIEW_TILE_ASPECT,
  OVERVIEW_TILE_WIDTH,
  overviewCellForPage,
  overviewCellPage,
  overviewColumns,
  overviewLayout,
  overviewScale,
  overviewTileWidth,
  scrollTopToRevealRow,
  visibleOverviewRows,
} from '@/lib/overview';

/**
 * The overview grid's arithmetic (feature 84).
 *
 * Everything here is derived from the requirement — a grid of every page in a
 * scrollable box — rather than from a run of the code: the column count follows
 * from the pane width and the tile width, the row count from the page count and
 * the columns, and the offsets from a row height and a gutter. A test that read
 * its expectations back out of the implementation would pass no matter which of
 * those three things were wrong.
 *
 * What these *cannot* cover is whether the tiles land in the right places on
 * screen. jsdom has no layout, so the grid's real geometry — column count at a
 * given width, the scroll height of the whole book, where a tile's box is — is
 * pinned in `e2e/navigation.spec.ts` in real Chromium.
 */

/** One row's height, derived from the tile rather than restated. */
const ROW_HEIGHT = Math.round(OVERVIEW_TILE_WIDTH * OVERVIEW_TILE_ASPECT) + OVERVIEW_LABEL_HEIGHT;

describe('how many tiles fit', () => {
  it('lays out whole tiles only', () => {
    // Four tiles and three gutters need 4*132 + 3*12 = 564, so 600 holds four
    // and 563 does not. A fifth would need 720.
    expect(overviewColumns(600)).toBe(4);
    expect(overviewColumns(564)).toBe(4);
    expect(overviewColumns(563)).toBe(3);
  });

  it('counts the gutter, so a row never overflows its pane', () => {
    // The failure this guards is the obvious formula `floor(width / tile)`:
    // it answers four for a 528px pane, and a row of four tiles and three
    // gutters is 564px wide. Every row would overflow and the grid would grow a
    // horizontal scrollbar, on every pane that is not an exact multiple of 132.
    const width = 528;
    const columns = overviewColumns(width);

    const rowWidth = columns * OVERVIEW_TILE_WIDTH + Math.max(0, columns - 1) * OVERVIEW_GAP;

    expect(rowWidth).toBeLessThanOrEqual(width);
    // And it is as many as will actually fit, not one short of them.
    const oneMore = (columns + 1) * OVERVIEW_TILE_WIDTH + columns * OVERVIEW_GAP;
    expect(oneMore).toBeGreaterThan(width);
  });

  it('keeps one column when the pane cannot hold a tile', () => {
    expect(overviewColumns(50)).toBe(1);
    expect(overviewColumns(0)).toBe(1);
    expect(overviewColumns(-100)).toBe(1);
  });

  it('never lays out more than a readable number of columns', () => {
    // Past a dozen across, no tile is wide enough to recognise a page in and no
    // reader can hold the row in their head. Without the cap this is 28.
    expect(overviewColumns(4000)).toBe(12);
  });

  it('shrinks the tile rather than overflowing a narrow pane', () => {
    expect(overviewTileWidth(600)).toBe(OVERVIEW_TILE_WIDTH);
    expect(overviewTileWidth(90)).toBe(90);
    expect(overviewTileWidth(0)).toBe(OVERVIEW_TILE_WIDTH);
  });
});

describe('grid layout', () => {
  it('puts ten pages in three rows of four', () => {
    const layout = overviewLayout(10, 600);

    expect(layout.columns).toBe(4);
    expect(layout.rows).toBe(3);
    expect(layout.heights).toEqual([ROW_HEIGHT, ROW_HEIGHT, ROW_HEIGHT]);
  });

  it('stacks the rows with one gutter between them and none at the end', () => {
    const layout = overviewLayout(10, 600);

    expect(layout.offsets).toEqual([0, ROW_HEIGHT + OVERVIEW_GAP, (ROW_HEIGHT + OVERVIEW_GAP) * 2]);
    // Three rows and two gutters. A trailing gutter would add a scrollbar-sized
    // blank strip at the bottom of every grid.
    expect(layout.totalHeight).toBe(ROW_HEIGHT * 3 + OVERVIEW_GAP * 2);
  });

  it('reports a row wide enough to hold its tiles and gutters', () => {
    const layout = overviewLayout(10, 600);

    expect(layout.contentWidth).toBe(4 * OVERVIEW_TILE_WIDTH + 3 * OVERVIEW_GAP);
    // The row must fit the pane it was measured from, or the grid centres
    // itself off-screen.
    expect(layout.contentWidth).toBeLessThanOrEqual(600);
  });

  it('holds every page exactly once, in order, with no gaps', () => {
    // The structural claim the grid exists to make. A wrong column count or an
    // off-by-one in the page mapping shows up here and nowhere else.
    const layout = overviewLayout(37, 600);
    const seen: number[] = [];
    for (let row = 0; row < layout.rows; row++) {
      for (let column = 0; column < layout.columns; column++) {
        const page = overviewCellPage(layout, row, column);
        if (page !== null) seen.push(page);
      }
    }

    expect(seen).toEqual(Array.from({ length: 37 }, (_, i) => i + 1));
  });

  it('leaves the last row partly empty without padding it out', () => {
    // 37 pages over four columns is nine full rows and one more holding a single
    // page. The other three cells in that last row are not pages, and inventing
    // blank ones would make the grid claim there are forty pages.
    const sparse = overviewLayout(37, 600);

    expect(sparse.rows).toBe(10);
    expect(overviewCellPage(sparse, 9, 0)).toBe(37);
    expect(overviewCellPage(sparse, 9, 1)).toBeNull();
    expect(overviewCellPage(sparse, 9, 3)).toBeNull();

    // 10 pages over 4 columns is 3 rows with two spare cells, not a 4th row.
    const layout = overviewLayout(10, 600);
    expect(layout.rows).toBe(3);
    expect(overviewCellPage(layout, 2, 2)).toBeNull();
    expect(overviewCellPage(layout, 2, 1)).toBe(10);
  });

  it('maps a page back to the cell holding it', () => {
    const layout = overviewLayout(37, 600);

    for (const page of [1, 4, 5, 17, 36, 37]) {
      const cell = overviewCellForPage(layout, page)!;
      expect(cell).not.toBeNull();
      expect(overviewCellPage(layout, cell.row, cell.column)).toBe(page);
    }
  });

  it('refuses a page that is not in the document', () => {
    const layout = overviewLayout(10, 600);

    expect(overviewCellForPage(layout, 0)).toBeNull();
    expect(overviewCellForPage(layout, 11)).toBeNull();
    expect(overviewCellForPage(overviewLayout(0, 600), 1)).toBeNull();
  });

  it('lays out an empty document as nothing rather than one empty row', () => {
    const layout = overviewLayout(0, 600);

    expect(layout.rows).toBe(0);
    expect(layout.totalHeight).toBe(0);
  });
});

describe('which rows to mount', () => {
  it('mounts the rows a viewport actually needs', () => {
    // 583 pages at four across is 146 rows; the whole point is that a viewport
    // five rows tall does not mount 146.
    const layout = overviewLayout(583, 600);
    const range = visibleOverviewRows(layout, 0, ROW_HEIGHT * 3);

    expect(range.end - range.start).toBeLessThan(10);
    expect(range.start).toBe(0);
  });

  it('mounts something for a non-empty document, however small the viewport', () => {
    // An empty range renders a blank pane, which is how a viewer ends up showing
    // nothing at all.
    const layout = overviewLayout(583, 600);
    expect(visibleOverviewRows(layout, 0, 0).end).toBeGreaterThan(0);
    expect(visibleOverviewRows(layout, 5_000_000, 10).start).toBeLessThan(layout.rows);
  });

  it('follows the scroll position rather than always starting at the top', () => {
    const layout = overviewLayout(583, 600);
    const deep = visibleOverviewRows(layout, 60 * (ROW_HEIGHT + OVERVIEW_GAP), ROW_HEIGHT);

    expect(deep.start).toBeGreaterThan(40);
  });

  it('mounts a row past the end of the document', () => {
    const layout = overviewLayout(583, 600);
    const range = visibleOverviewRows(layout, layout.totalHeight + 10_000, ROW_HEIGHT);

    expect(range.end).toBe(layout.rows);
  });
});

describe('revealing a row', () => {
  it('does nothing when the row is already on screen', () => {
    // The null is the important half: a grid that scrolls unconditionally on
    // every render fights the reader every time they move.
    const layout = overviewLayout(10, 600);

    expect(scrollTopToRevealRow(layout, 1, 0, 600)).toBeNull();
  });

  it('scrolls the minimum distance to bring a row below the fold on screen', () => {
    const layout = overviewLayout(583, 600);
    const next = scrollTopToRevealRow(layout, 40, 0, ROW_HEIGHT)!;

    // It moved, and afterwards the row is fully between the top and bottom of
    // the viewport. Landing exactly on its top edge is the minimum-distance case
    // and is correct when the row is exactly as tall as the viewport.
    expect(next).toBeGreaterThan(0);
    expect(layout.offsets[40]).toBeGreaterThanOrEqual(next);
    expect(layout.offsets[40] + layout.heights[40]).toBeLessThanOrEqual(next + ROW_HEIGHT);
  });

  it('scrolls up for a row above the fold, and leaves room above it', () => {
    const layout = overviewLayout(583, 600);
    const target = layout.offsets[40];
    const next = scrollTopToRevealRow(layout, 40, layout.offsets[45], ROW_HEIGHT * 3)!;

    expect(next).toBeLessThanOrEqual(target);
    expect(next).toBeGreaterThanOrEqual(0);
  });

  it('reaches the first row without asking for negative scroll', () => {
    const layout = overviewLayout(583, 600);

    expect(scrollTopToRevealRow(layout, 0, layout.offsets[10], ROW_HEIGHT)).toBe(0);
  });

  it('never scrolls past the end of the content', () => {
    const layout = overviewLayout(583, 600);
    const last = layout.rows - 1;
    const next = scrollTopToRevealRow(layout, last, 0, ROW_HEIGHT)!;

    expect(next).toBeLessThanOrEqual(Math.max(0, layout.totalHeight - ROW_HEIGHT));
  });
});

describe('fitting a page into its cell', () => {
  const A4 = { width: 600, height: 800 };
  const box = {
    width: OVERVIEW_TILE_WIDTH,
    height: Math.round(OVERVIEW_TILE_WIDTH * OVERVIEW_TILE_ASPECT),
  };

  it('never paints outside the cell, on either axis', () => {
    // Width is the binding constraint for a portrait page at this aspect.
    const scale = overviewScale(A4, 0, box);

    expect(A4.width * scale).toBeLessThanOrEqual(box.width + 1e-9);
    expect(A4.height * scale).toBeLessThanOrEqual(box.height + 1e-9);
  });

  it('scales a page taller than the cell by its height instead', () => {
    // A long scanned fold-out. Fitting the width would paint it straight through
    // the row below.
    const tall = { width: 600, height: 2400 };
    const scale = overviewScale(tall, 0, box);

    expect(tall.height * scale).toBeCloseTo(box.height, 6);
    expect(tall.width * scale).toBeLessThan(box.width);
  });

  it('previews a turned page turned, and still inside the cell', () => {
    const scale = overviewScale(A4, 90, box);

    // A quarter turn makes the 600×800 page occupy an 800×600 box.
    expect(800 * scale).toBeLessThanOrEqual(box.width + 1e-9);
    expect(600 * scale).toBeLessThanOrEqual(box.height + 1e-9);
    expect(scale).toBeGreaterThan(0);
  });

  it('degrades rather than dividing by zero', () => {
    expect(overviewScale({ width: 0, height: 0 }, 0, box)).toBe(1);
    expect(overviewScale(A4, 0, { width: 0, height: 0 })).toBe(1);
  });
});

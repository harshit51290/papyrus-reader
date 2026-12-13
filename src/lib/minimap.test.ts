import { describe, expect, it } from 'vitest';
import {
  MINIMAP_MARK_BAND,
  MINIMAP_POSITION_BAND,
  markBand,
  markedPages,
  minimapBand,
  minimapLayout,
  pageAtMinimapY,
  positionBand,
} from '@/lib/minimap';
import type { PageSize } from '@/lib/pageGeometry';

/**
 * The minimap's arithmetic (features 147–149).
 *
 * Derived from what a map has to be: the whole book, end to end, with the
 * reader's place in it at the right proportional spot. A map that only shows the
 * current screen is just a scrollbar, and a map whose bands do not end at the
 * bottom of the rail lies about how much book is left.
 */

const A4: PageSize = { width: 600, height: 800 };
const pages = (n: number, size: PageSize = A4): PageSize[] => Array.from({ length: n }, () => size);

/** A rail 400px tall showing four equal pages: 100px each. */
function fourPages() {
  return minimapLayout(pages(4), { width: 24, height: 400, rotation: 0 });
}

describe('mapping a document onto a rail', () => {
  it('divides the rail between the pages and ends at the bottom of it', () => {
    const layout = fourPages();

    expect(layout.offsets).toEqual([0, 100, 200, 300]);
    expect(layout.heights).toEqual([100, 100, 100, 100]);
    expect(layout.trackHeight).toBe(400);
    expect(layout.heights.reduce((sum, h) => sum + h, 0)).toBe(layout.trackHeight);
  });

  it('gives a tall page more of the map than a short one', () => {
    // A fold-out among ordinary pages really is a bigger slice of the book.
    const layout = minimapLayout(
      [
        { width: 600, height: 800 },
        { width: 600, height: 400 },
        { width: 600, height: 400 },
      ],
      { width: 24, height: 400, rotation: 0 },
    );

    expect(layout.heights[0]).toBe(200);
    expect(layout.heights[1]).toBe(100);
    expect(layout.heights[2]).toBe(100);
  });

  it('turns the map with the reader, so it matches what they are looking at', () => {
    // Turned a quarter turn, the 600×800 page is 600 tall, not 800 — so it takes
    // less of a rail it shares with unturned pages.
    const turned = minimapLayout(
      [
        { width: 600, height: 800 },
        { width: 600, height: 800 },
      ],
      { width: 24, height: 400, rotation: 90 },
    );
    const upright = minimapLayout(pages(2), { width: 24, height: 400, rotation: 0 });

    // Equal pages either way, so the ratio is what carries the meaning: a mixed
    // document is the case that moves.
    expect(turned.heights).toEqual(upright.heights);

    const mixed = minimapLayout(
      [
        { width: 600, height: 800 },
        { width: 800, height: 600 },
      ],
      { width: 24, height: 400, rotation: 90 },
    );
    // Turned, the first page is 600 tall and the second 800, so the first now
    // takes the smaller share.
    expect(mixed.heights[0]).toBeLessThan(mixed.heights[1]);
  });

  it('still resolves a page in a document far longer than the rail', () => {
    // A book with more than two pages per pixel cannot address pages
    // individually — no map this small can — but the bands still have to sum to
    // the rail exactly and every click still has to land on a page.
    const layout = minimapLayout(pages(400), { width: 24, height: 100, rotation: 0 });

    expect(layout.heights.reduce((sum, h) => sum + h, 0)).toBe(100);
    for (let i = 1; i < layout.offsets.length; i++) {
      expect(layout.offsets[i]).toBeGreaterThanOrEqual(layout.offsets[i - 1]);
    }
    expect(layout.offsets[layout.pageCount - 1]).toBeLessThanOrEqual(layout.trackHeight);

    for (const y of [0, 25, 50, 74, 99, 100]) {
      const page = pageAtMinimapY(layout, y);
      expect(page).toBeGreaterThanOrEqual(1);
      expect(page).toBeLessThanOrEqual(400);
    }
    // The last page is reachable even where the rounding left it no band.
    expect(pageAtMinimapY(layout, 100)).toBe(400);
  });

  it('leaves the last page a band of its own at a density a reader can use', () => {
    // 583 pages in a 700px rail: about 1.2px each, which is the book this map
    // was built for.
    const layout = minimapLayout(pages(583), { width: 24, height: 700, rotation: 0 });

    expect(layout.heights[582]).toBeGreaterThan(0);
    expect(layout.offsets[582] + layout.heights[582]).toBe(700);
  });

  it('lays out nothing for an empty document or a collapsed rail', () => {
    expect(minimapLayout([], { width: 24, height: 400 }).pageCount).toBe(0);
    expect(minimapLayout(pages(3), { width: 24, height: 0 }).heights).toEqual([]);
  });
});

describe('clicking the rail', () => {
  it('resolves a y coordinate to the page under it', () => {
    const layout = fourPages();

    expect(pageAtMinimapY(layout, 0)).toBe(1);
    expect(pageAtMinimapY(layout, 99)).toBe(1);
    expect(pageAtMinimapY(layout, 150)).toBe(2);
    expect(pageAtMinimapY(layout, 350)).toBe(4);
  });

  it('clamps past either end rather than reporting a page that is not there', () => {
    const layout = fourPages();

    expect(pageAtMinimapY(layout, -40)).toBe(1);
    expect(pageAtMinimapY(layout, 10_000)).toBe(4);
    expect(pageAtMinimapY(layout, Number.NaN)).toBe(1);
  });

  it('answers with the first page before the book has been measured', () => {
    // The rail is on screen a frame before the geometry pass lands. Reporting
    // page 0 there would be a page the reader cannot turn to.
    expect(pageAtMinimapY(minimapLayout([], { width: 24, height: 400 }), 10)).toBe(1);
  });

  it('lands on a real page where the bands are thinner than a pixel', () => {
    // Six pages across five pixels: page 4's band rounds away to nothing, and a
    // y inside it must still resolve to a page rather than to page 4's neighbour
    // by accident or to nothing at all.
    const layout = minimapLayout(pages(6), { width: 24, height: 5, rotation: 0 });

    expect(layout.heights[3]).toBe(0);
    for (const y of [0, 1, 2, 3, 4]) {
      const page = pageAtMinimapY(layout, y);
      expect(page).toBeGreaterThanOrEqual(1);
      expect(page).toBeLessThanOrEqual(6);
    }
    // The zero-height band resolves past itself rather than swallowing the click.
    expect(pageAtMinimapY(layout, 3)).toBe(5);
  });

  it('round-trips: every page is reachable from its own band', () => {
    const layout = minimapLayout(
      [
        { width: 600, height: 800 },
        { width: 600, height: 300 },
        { width: 600, height: 900 },
      ],
      { width: 24, height: 200, rotation: 0 },
    );

    for (let page = 1; page <= layout.pageCount; page++) {
      const band = minimapBand(layout, page, 0);
      expect(band).not.toBeNull();
      // The middle of a page's own band has to come back as that page.
      expect(pageAtMinimapY(layout, band!.top + band!.height / 2)).toBe(page);
    }
  });
});

describe('the band marking where the reader is (feature 147)', () => {
  it('sits over the page they are on', () => {
    const layout = fourPages();
    const band = positionBand(layout, 3)!;

    expect(band.top).toBe(200);
    expect(band.height).toBe(100);
  });

  it('stays visible on a page narrower than the marker', () => {
    // 583 pages in a 700px rail is about 1.2px per page. A marker exactly as tall
    // as the page it marks is a marker nobody ever sees.
    const layout = minimapLayout(pages(583), { width: 24, height: 700, rotation: 0 });
    const band = positionBand(layout, 300)!;

    expect(band.height).toBeGreaterThanOrEqual(MINIMAP_POSITION_BAND);
    expect(band.top).toBeGreaterThanOrEqual(0);
    expect(band.top + band.height).toBeLessThanOrEqual(layout.trackHeight);
  });

  it('does not hang off either end of the rail', () => {
    const layout = fourPages();

    // Page 1 sits flush with the top, not pushed down by the marker's height.
    expect(positionBand(layout, 1)!.top).toBe(0);
    const last = positionBand(layout, 4)!;
    expect(last.top + last.height).toBeLessThanOrEqual(layout.trackHeight);
  });

  it('refuses a page that is not in the document', () => {
    const layout = fourPages();

    expect(positionBand(layout, 0)).toBeNull();
    expect(positionBand(layout, 5)).toBeNull();
  });

  it('draws nothing before the rail has been measured', () => {
    // The rail is on screen a frame before it knows its own height, so the bands
    // do not exist yet. Arithmetic on a missing offset yields `NaN`, and a band
    // at `NaN` is one that silently claims nothing while still being painted.
    const unmeasured = minimapLayout(pages(4), { width: 24, height: 0 });

    expect(positionBand(unmeasured, 3)).toBeNull();
    expect(markBand(unmeasured, 3)).toBeNull();
  });
});

describe('ticks for marked pages (feature 149)', () => {
  it('sits over the page it marks', () => {
    const layout = fourPages();

    expect(markBand(layout, 2)).toEqual({ top: 100, height: 100 });
  });

  it('is visible on a page thinner than a pixel', () => {
    const layout = minimapLayout(pages(583), { width: 24, height: 700, rotation: 0 });
    const band = markBand(layout, 300)!;

    expect(band.height).toBeGreaterThanOrEqual(MINIMAP_MARK_BAND);
    expect(band.height).toBeLessThan(positionBand(layout, 300)!.height);
  });
});

describe('which pages carry marks (feature 149)', () => {
  const counts = (entries: [number, number][]): Map<number, number> => new Map(entries);

  it('reports the marked pages in document order', () => {
    const marks = markedPages(
      counts([
        [7, 1],
        [2, 2],
      ]),
      counts([[5, 1]]),
      10,
    );

    expect(marks.bookmarks).toEqual([2, 7]);
    expect(marks.highlights).toEqual([5]);
  });

  it('takes counts, and ignores a page whose count is zero', () => {
    // A tombstoned annotation still has a row in the map; a zero count means the
    // page has nothing on it and must not draw a tick.
    const marks = markedPages(
      counts([
        [3, 0],
        [4, 1],
      ]),
      undefined,
      10,
    );

    expect(marks.bookmarks).toEqual([4]);
    expect(marks.highlights).toEqual([]);
  });

  it('drops a page outside the document', () => {
    // A stale row pointing past the end would draw a band off the rail.
    const marks = markedPages(
      counts([
        [1, 1],
        [0, 1],
        [-3, 1],
        [11, 1],
        [2.5, 1],
      ]),
      undefined,
      10,
    );

    expect(marks.bookmarks).toEqual([1]);
  });

  it('answers with nothing when there is nothing marked', () => {
    expect(markedPages(undefined, undefined, 10)).toEqual({ bookmarks: [], highlights: [] });
    expect(markedPages(new Map(), new Map(), 10)).toEqual({ bookmarks: [], highlights: [] });
  });
});

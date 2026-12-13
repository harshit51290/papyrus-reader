import { describe, expect, it } from 'vitest';
import type { SpreadOptions } from '@/lib/spread';
import {
  SPREAD_GUTTER_PX,
  spreadAnchor,
  spreadCount,
  spreadFor,
  spreadIndexOf,
  spreadPages,
  widestPage,
} from '@/lib/spread';

/** An ordinary left-to-right book of ten pages. */
const LTR: SpreadOptions = { totalPages: 10 };
/** The same book, read right-to-left. */
const RTL: SpreadOptions = { totalPages: 10, rtl: true };
/** A book whose first page is a wrap-around landscape cover. */
const COVER: SpreadOptions = { totalPages: 10, coverSpread: true };

describe('spreadFor — cover handling (feature 11)', () => {
  it('opens with the cover alone on the reading-start side', () => {
    // Left-to-right, a book opens on the right-hand page.
    expect(spreadFor(1, LTR)).toEqual({ left: null, right: 1 });
    // Right-to-left, on the left.
    expect(spreadFor(1, RTL)).toEqual({ left: 1, right: null });
  });

  it('still shows the cover when the document is one page long', () => {
    expect(spreadFor(1, { totalPages: 1 })).toEqual({ left: null, right: 1 });
    expect(spreadCount({ totalPages: 1 })).toBe(1);
  });

  it('pairs a wide cover with page 2 and resumes pairing at page 3', () => {
    expect(spreadFor(1, COVER)).toEqual({ left: 1, right: 2 });
    expect(spreadFor(2, COVER)).toEqual({ left: 1, right: 2 });
    // Pairing resumes at (3, 4) — the even page of each pair leads, as in LTR.
    expect(spreadFor(3, COVER)).toEqual({ left: 3, right: 4 });
    expect(spreadFor(4, COVER)).toEqual({ left: 3, right: 4 });
    expect(spreadFor(9, COVER)).toEqual({ left: 9, right: 10 });
    expect(spreadFor(10, COVER)).toEqual({ left: 9, right: 10 });
  });

  it('mirrors the cover spread for a right-to-left book', () => {
    const rtlCover = { ...COVER, rtl: true };
    expect(spreadFor(1, rtlCover)).toEqual({ left: 2, right: 1 });
    expect(spreadFor(3, rtlCover)).toEqual({ left: 4, right: 3 });
  });
});

describe('spreadFor — pairing', () => {
  it('pairs (2, 3), (4, 5), … after the cover', () => {
    expect(spreadFor(2, LTR)).toEqual({ left: 2, right: 3 });
    expect(spreadFor(3, LTR)).toEqual({ left: 2, right: 3 });
    expect(spreadFor(4, LTR)).toEqual({ left: 4, right: 5 });
    expect(spreadFor(5, LTR)).toEqual({ left: 4, right: 5 });
  });

  it('puts the earlier page on the left in left-to-right', () => {
    expect(spreadFor(3, LTR).left).toBe(2);
    expect(spreadFor(3, LTR).right).toBe(3);
  });

  it('puts the earlier page on the right in right-to-left', () => {
    // Feature 10: reading starts on the right, so page 2 leads.
    expect(spreadFor(2, RTL)).toEqual({ left: 3, right: 2 });
    expect(spreadFor(3, RTL)).toEqual({ left: 3, right: 2 });
  });

  it('agrees whichever page of a pair it is given', () => {
    // The classic off-by-one in spread viewers: asking with the page the reader
    // landed on must return the same spread, never a neighbouring one. Stated
    // over every page rather than a fixed range, because which pages are paired
    // depends on the cover convention.
    for (const opts of [LTR, RTL, COVER, { ...COVER, rtl: true }]) {
      for (let page = 1; page <= opts.totalPages; page++) {
        const pair = spreadFor(page, opts);
        for (const other of spreadPages(pair)) {
          expect(spreadFor(other, opts)).toEqual(pair);
        }
      }
    }
  });

  it('puts every page of the document on exactly one spread', () => {
    for (const opts of [LTR, RTL, COVER, { ...COVER, rtl: true }]) {
      // Collect the *distinct* spreads first: two pages of one spread resolve to
      // the same spread, so counting per page would double-book them.
      const spreads = new Map<string, number[]>();
      for (let page = 1; page <= opts.totalPages; page++) {
        const pair = spreadFor(page, opts);
        spreads.set(JSON.stringify(pair), spreadPages(pair));
      }

      const every = [...spreads.values()].flat();
      // No page on two different spreads…
      expect(new Set(every).size).toBe(every.length);
      // …and none missing.
      expect([...new Set(every)].sort((a, b) => a - b)).toEqual(
        Array.from({ length: opts.totalPages }, (_, i) => i + 1),
      );
    }
  });
});

describe('spreadFor — the last page', () => {
  it('leaves the far slot empty rather than repeating a page', () => {
    // Ten pages: (2,3) (4,5) (6,7) (8,9) then 10 alone. Page 10 is even, so in
    // a left-to-right book it is a verso — a left-hand page.
    expect(spreadFor(10, LTR)).toEqual({ left: 10, right: null });
  });

  it('mirrors the empty slot for a right-to-left book', () => {
    expect(spreadFor(10, RTL)).toEqual({ left: null, right: 10 });
  });

  it('puts even pages on the left in left-to-right, matching book convention', () => {
    // Verbatim from a printed book: odd = recto (right), even = verso (left).
    for (const page of [2, 4, 6, 8, 10]) {
      const pair = spreadFor(page, LTR);
      const isEmptySpread = pair.left === null;
      if (!isEmptySpread) expect(pair.left).toBe(page % 2 === 0 ? page : pair.left);
      // Simpler and stronger: the earlier page of a pair is always on the left.
      expect(spreadFor(page + 1, LTR)).toEqual(pair);
      expect(pair.left).toBeLessThan(pair.right ?? Infinity);
    }
  });

  it('never emits a page number past the end of the document', () => {
    for (const opts of [LTR, RTL, COVER]) {
      for (let page = 1; page <= 12; page++) {
        for (const p of spreadPages(spreadFor(page, opts))) {
          expect(p).toBeGreaterThanOrEqual(1);
          expect(p).toBeLessThanOrEqual(opts.totalPages);
        }
      }
    }
  });
});

describe('spreadFor — clamping', () => {
  it('clamps a page past the end to the last spread', () => {
    // Page-jump fields and TOC links routinely overshoot.
    expect(spreadFor(99, LTR)).toEqual(spreadFor(10, LTR));
    expect(spreadFor(0, LTR)).toEqual(spreadFor(1, LTR));
    expect(spreadFor(-3, LTR)).toEqual(spreadFor(1, LTR));
  });

  it('survives a non-numeric page instead of throwing', () => {
    expect(() => spreadFor(Number.NaN, LTR)).not.toThrow();
    expect(spreadFor(Number.NaN, LTR)).toEqual(spreadFor(1, LTR));
  });

  it('returns an empty spread for an empty document', () => {
    expect(spreadFor(1, { totalPages: 0 })).toEqual({ left: null, right: null });
    expect(spreadCount({ totalPages: 0 })).toBe(0);
    expect(spreadPages(spreadFor(1, { totalPages: 0 }))).toEqual([]);
  });
});

describe('spreadCount', () => {
  it('counts the cover plus two pages per spread', () => {
    // [1] [2,3] [4,5] [6,7] [8,9] [10]
    expect(spreadCount(LTR)).toBe(6);
    // [1,2] [3,4] [5,6] [7,8] [9,10]
    expect(spreadCount(COVER)).toBe(5);
  });

  it('is the same in both directions', () => {
    // Turning on RTL must not renumber anything, so the turn count is unchanged.
    expect(spreadCount(RTL)).toBe(spreadCount(LTR));
    expect(spreadCount({ ...COVER, rtl: true })).toBe(spreadCount(COVER));
  });

  it('handles a two-page book either way', () => {
    expect(spreadCount({ totalPages: 2 })).toBe(2);
    expect(spreadCount({ totalPages: 2, coverSpread: true })).toBe(1);
  });
});

describe('spreadIndexOf', () => {
  it('is zero for the opening spread and increments per turn', () => {
    expect(spreadIndexOf(1, LTR)).toBe(0);
    expect(spreadIndexOf(2, LTR)).toBe(1);
    expect(spreadIndexOf(4, LTR)).toBe(2);
    expect(spreadIndexOf(10, LTR)).toBe(5);
  });

  it('gives every page of a spread the same index', () => {
    // Stated over actual spreads rather than adjacent pages, because which pages
    // are paired depends on the cover convention.
    for (const opts of [LTR, RTL, COVER, { ...COVER, rtl: true }]) {
      const seen = new Set<number>();
      for (let page = 1; page <= opts.totalPages; page++) {
        const index = spreadIndexOf(page, opts);
        for (const p of spreadPages(spreadFor(page, opts))) seen.add(spreadIndexOf(p, opts));
        expect(index).toBe(spreadIndexOf(spreadPages(spreadFor(page, opts))[0], opts));
      }
      expect(seen.size).toBe(spreadCount(opts));
    }
  });

  it('does not depend on reading direction', () => {
    // Same physical book, mirrored: the turn you are on is the same turn.
    for (const page of [1, 2, 4, 6, 9]) {
      expect(spreadIndexOf(page, RTL)).toBe(spreadIndexOf(page, LTR));
    }
  });
});

describe('spreadAnchor', () => {
  it('lands on the reading-start page of the spread', () => {
    // The same physical page either way: mirroring a spread changes which slot
    // leads, never which page you land on.
    expect(spreadAnchor(spreadFor(2, LTR), false)).toBe(2);
    expect(spreadAnchor(spreadFor(2, RTL), true)).toBe(2);
  });

  it('picks the slot that leads the reading direction', () => {
    // LTR leads on the left; RTL leads on the right.
    expect(spreadAnchor({ left: 2, right: 3 }, false)).toBe(2);
    expect(spreadAnchor({ left: 2, right: 3 }, true)).toBe(3);
  });

  it('falls back to whichever slot is filled', () => {
    expect(spreadAnchor(spreadFor(1, LTR), false)).toBe(1);
    expect(spreadAnchor(spreadFor(1, RTL), true)).toBe(1);
    expect(spreadAnchor(spreadFor(10, LTR), false)).toBe(10);
  });

  it('is always a real page for a non-empty document', () => {
    for (const opts of [LTR, RTL, COVER]) {
      for (let page = 1; page <= opts.totalPages; page++) {
        const anchor = spreadAnchor(spreadFor(page, opts), opts.rtl);
        expect(anchor).toBeGreaterThanOrEqual(1);
        expect(anchor).toBeLessThanOrEqual(opts.totalPages);
      }
    }
  });
});

describe('spreadPages', () => {
  it('lists a full spread left to right', () => {
    expect(spreadPages({ left: 2, right: 3 })).toEqual([2, 3]);
  });

  it('drops the empty slot', () => {
    expect(spreadPages({ left: null, right: 1 })).toEqual([1]);
    expect(spreadPages({ left: 10, right: null })).toEqual([10]);
  });
});

describe('widestPage', () => {
  it('takes the maximum of each axis independently', () => {
    // A spread row is as big as its tallest page and as wide as its widest.
    expect(
      widestPage([
        { width: 600, height: 800 },
        { width: 800, height: 600 },
      ]),
    ).toEqual({
      width: 800,
      height: 800,
    });
  });

  it('does not let a tall narrow page inflate the width', () => {
    expect(
      widestPage([
        { width: 400, height: 1200 },
        { width: 700, height: 500 },
      ]),
    ).toEqual({
      width: 700,
      height: 1200,
    });
  });

  it('handles an empty document', () => {
    expect(widestPage([])).toEqual({ width: 0, height: 0 });
  });
});

describe('SPREAD_GUTTER_PX', () => {
  it('is a positive space for the two pages to breathe', () => {
    expect(SPREAD_GUTTER_PX).toBeGreaterThan(0);
  });
});

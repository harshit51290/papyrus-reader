import { describe, expect, it } from 'vitest';
import {
  computeLayout,
  GAP_PX,
  offsetForPage,
  pageAtScrollTop,
  pageCount,
  scrollProgress,
  visibleRange,
} from '@/lib/pageLayout';

const HEIGHTS = [100, 200, 300, 400, 500];
const layout = computeLayout(HEIGHTS);

describe('computeLayout', () => {
  it('stacks offsets with the gap between pages', () => {
    // Each offset is the sum of every preceding page plus its gap:
    //   0, 100+16=116, 116+200+16=332, 332+300+16=648, 648+400+16=1064
    expect(layout.offsets).toEqual([0, 116, 332, 648, 1064]);
  });

  it('excludes the trailing gap from the total', () => {
    // A trailing gap would add a blank scrollbar strip after the last page.
    const expected = HEIGHTS.reduce((a, b) => a + b, 0) + GAP_PX * (HEIGHTS.length - 1);
    expect(layout.totalHeight).toBe(expected);
  });

  it('handles an empty document', () => {
    const empty = computeLayout([]);
    expect(empty.offsets).toEqual([]);
    expect(empty.totalHeight).toBe(0);
    expect(pageCount(empty)).toBe(0);
  });

  it('handles a single page with no trailing gap', () => {
    const single = computeLayout([842]);
    expect(single.offsets).toEqual([0]);
    expect(single.totalHeight).toBe(842);
  });

  it('clamps a negative gap to zero', () => {
    expect(computeLayout([100, 100], -50).offsets).toEqual([0, 100]);
  });

  it('never produces a non-positive height', () => {
    // A zero-height page would make offsets non-monotonic and break the
    // binary search; the caller must still get a usable layout.
    const odd = computeLayout([0, 100]);
    expect(odd.offsets[0]).toBe(0);
    expect(odd.offsets[1]).toBeGreaterThan(odd.offsets[0]);
  });

  it('keeps offsets strictly increasing for degenerate heights', () => {
    // A zero height is clamped to 1px, so each page still consumes 1 + gap.
    const odd = computeLayout([0, 0, 0]);
    expect(odd.offsets).toEqual([0, 1 + GAP_PX, 2 * (1 + GAP_PX)]);
  });
});

describe('pageAtScrollTop', () => {
  it('returns the page covering a scroll position', () => {
    // Page spans: [0,100) [116,316) [332,632) [648,1048) [1064,1564)
    expect(pageAtScrollTop(layout, 0)).toBe(0);
    expect(pageAtScrollTop(layout, 50)).toBe(0);
    expect(pageAtScrollTop(layout, 150)).toBe(1);
    expect(pageAtScrollTop(layout, 310)).toBe(1); // still inside page 2
    expect(pageAtScrollTop(layout, 320)).toBe(2); // past page 2's bottom
    expect(pageAtScrollTop(layout, 1200)).toBe(4);
  });

  it('clamps above the document to the first page', () => {
    expect(pageAtScrollTop(layout, -100)).toBe(0);
  });

  it('clamps below the document to the last page', () => {
    expect(pageAtScrollTop(layout, 99_999)).toBe(HEIGHTS.length - 1);
  });

  it('returns 0 for an empty document', () => {
    expect(pageAtScrollTop(computeLayout([]), 500)).toBe(0);
  });

  it('agrees with a linear scan across every offset', () => {
    // Guards the binary search against an off-by-one. The reference model is a
    // naive scan; a y landing in the gap between two pages belongs to the page
    // *after* the gap, which is what a reader scrolling down should see.
    const reference = (y: number): number => {
      if (y < 0) return 0;
      if (y >= layout.totalHeight) return HEIGHTS.length - 1;
      for (let i = 0; i < HEIGHTS.length; i++) {
        const top = layout.offsets[i];
        if (y >= top && y < top + HEIGHTS[i]) return i;
      }
      // In a gap between pages: the page that starts below y owns it.
      // Guaranteed to exist, since y < totalHeight and the last offset is
      // below totalHeight.
      return layout.offsets.findIndex((top) => top > y);
    };

    for (let y = -10; y < layout.totalHeight + 20; y += 7) {
      expect(pageAtScrollTop(layout, y)).toBe(reference(y));
    }
  });

  it('attributes a gap to the page below it', () => {
    // y=110 is between page 1 (ends 100) and page 2 (starts 116).
    expect(pageAtScrollTop(layout, 110)).toBe(1);
  });
});

describe('visibleRange', () => {
  it('includes the page at the top and the page at the bottom', () => {
    const range = visibleRange(layout, 0, 200, 0);
    // Viewport 0–200 covers page 1 (0–100) and page 2 (116–316).
    expect(range.start).toBe(0);
    expect(range.end).toBe(2);
  });

  it('never returns an empty range', () => {
    // An empty range renders nothing, which shows as a blank pane.
    expect(visibleRange(layout, 5000, 100, 0).end).toBeGreaterThan(
      visibleRange(layout, 5000, 100, 0).start,
    );
    expect(visibleRange(computeLayout([]), 0, 500)).toEqual({ start: 0, end: 0 });
  });

  it('applies overscan outside the viewport', () => {
    const tight = visibleRange(layout, 0, 100, 0);
    const loose = visibleRange(layout, 0, 100, 2);
    expect(tight.start).toBe(0);
    expect(loose.end).toBeGreaterThan(tight.end);
  });

  it('clamps the end to the last page', () => {
    const range = visibleRange(layout, 0, 10_000, 5);
    expect(range.end).toBe(HEIGHTS.length);
  });

  it('renders only a few pages on a long document', () => {
    // 1000 pages: the point of virtualising is that page ~490 does not require
    // rendering the 489 before it.
    const long = computeLayout(Array.from({ length: 1000 }, () => 900));
    const range = visibleRange(long, 450_000, 800, 2);
    expect(range.start).toBeGreaterThan(400);
    expect(range.end - range.start).toBeLessThanOrEqual(8);
  });
});

describe('offsetForPage', () => {
  it('round-trips with pageAtScrollTop', () => {
    for (let i = 0; i < HEIGHTS.length; i++) {
      expect(pageAtScrollTop(layout, offsetForPage(layout, i))).toBe(i);
    }
  });

  it('clamps out-of-range indices', () => {
    expect(offsetForPage(layout, -5)).toBe(0);
    expect(offsetForPage(layout, 99)).toBe(offsetForPage(layout, HEIGHTS.length - 1));
  });

  it('returns 0 for an empty document', () => {
    expect(offsetForPage(computeLayout([]), 3)).toBe(0);
  });
});

describe('scrollProgress', () => {
  it('reports 0 at the top and 1 at the bottom', () => {
    expect(scrollProgress(layout, 0)).toBe(0);
    expect(scrollProgress(layout, layout.totalHeight)).toBe(1);
  });

  it('clamps out-of-range values', () => {
    expect(scrollProgress(layout, -50)).toBe(0);
    expect(scrollProgress(layout, 99_999)).toBe(1);
  });

  it('returns 0 rather than dividing by zero', () => {
    expect(scrollProgress(computeLayout([]), 10)).toBe(0);
  });
});

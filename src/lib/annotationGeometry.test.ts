import { describe, expect, it } from 'vitest';
import {
  QUAD_PADDING,
  isRenderableQuad,
  normalizeAngle,
  quadsForAngle,
  quadsFromRange,
  rotateQuads,
  topmost,
  type Quad,
} from '@/lib/annotationGeometry';

/**
 * Geometry for highlights. Pure arithmetic, so these tests are exact rather than
 * approximate — and they need to be, because the failure mode is silent: a mark
 * in the wrong place still looks like a mark.
 */

/** A client rect, without depending on jsdom implementing `DOMRect`. */
function rect(left: number, top: number, width: number, height: number) {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

/** A range stub exposing the client rects a browser would report. */
function rangeWith(...rects: ReturnType<typeof rect>[]): Range {
  return {
    getClientRects: () => rects as unknown as DOMRectList,
  } as unknown as Range;
}

/** A page box at the origin, `width` × `height`. */
const page = (width = 1000, height = 1400) => ({ left: 0, top: 0, width, height });

describe('normalizeAngle', () => {
  it('snaps to quarter turns', () => {
    expect(normalizeAngle(0)).toBe(0);
    expect(normalizeAngle(90)).toBe(90);
    expect(normalizeAngle(180)).toBe(180);
    expect(normalizeAngle(270)).toBe(270);
  });

  it('wraps past a full turn', () => {
    expect(normalizeAngle(360)).toBe(0);
    expect(normalizeAngle(450)).toBe(90);
  });

  it('wraps negative angles, which PDF.js rejects', () => {
    expect(normalizeAngle(-90)).toBe(270);
    expect(normalizeAngle(-180)).toBe(180);
    expect(normalizeAngle(-360)).toBe(0);
  });

  it('rounds to the nearest quarter turn rather than rejecting', () => {
    // PDF.js only ever produces quarter turns. Anything else here is arithmetic
    // drift, and rounding it is what keeps `rotateQuads` total.
    expect(normalizeAngle(89)).toBe(90);
    expect(normalizeAngle(1)).toBe(0);
    expect(normalizeAngle(44)).toBe(0);
    expect(normalizeAngle(46)).toBe(90);
  });
});

describe('isRenderableQuad', () => {
  it('accepts a normal quad', () => {
    expect(isRenderableQuad({ x: 0.1, y: 0.2, w: 0.3, h: 0.04 })).toBe(true);
  });

  it('rejects a collapsed quad', () => {
    expect(isRenderableQuad({ x: 0.1, y: 0.2, w: 0, h: 0.04 })).toBe(false);
    expect(isRenderableQuad({ x: 0.1, y: 0.2, w: 0.3, h: 0 })).toBe(false);
  });

  it('rejects a negative extent', () => {
    expect(isRenderableQuad({ x: 0.1, y: 0.2, w: -0.3, h: 0.04 })).toBe(false);
  });

  it('rejects NaN and Infinity', () => {
    expect(isRenderableQuad({ x: NaN, y: 0.2, w: 0.3, h: 0.04 })).toBe(false);
    expect(isRenderableQuad({ x: 0.1, y: 0.2, w: Infinity, h: 0.04 })).toBe(false);
    expect(isRenderableQuad({ x: 0.1, y: -Infinity, w: 0.3, h: 0.04 })).toBe(false);
  });
});

describe('quadsFromRange', () => {
  it('converts a client rect into a page fraction', () => {
    // 100px from the left of a 1000px page, 200px down a 1400px page.
    const quads = quadsFromRange(rangeWith(rect(100, 200, 300, 40)), page());
    expect(quads).toHaveLength(1);

    const q = quads![0];
    expect(q.x).toBeCloseTo(0.1 - QUAD_PADDING, 6);
    expect(q.y).toBeCloseTo(200 / 1400 - QUAD_PADDING, 6);
    expect(q.w).toBeCloseTo(0.3 + QUAD_PADDING * 2, 6);
    expect(q.h).toBeCloseTo(40 / 1400 + QUAD_PADDING * 2, 6);
  });

  it('accounts for where the page itself sits on screen', () => {
    // The page is scrolled up by 300px and sits 50px from the window's left.
    // A rect reported at viewport y=500 is at y=800 within the page.
    const quads = quadsFromRange(rangeWith(rect(150, 500, 200, 40)), {
      left: 50,
      top: -300,
      width: 1000,
      height: 1400,
    });

    expect(quads![0].y).toBeCloseTo(800 / 1400 - QUAD_PADDING, 6);
    expect(quads![0].x).toBeCloseTo(0.1 - QUAD_PADDING, 6);
  });

  it('produces one quad per line', () => {
    const quads = quadsFromRange(
      rangeWith(rect(100, 200, 400, 20), rect(100, 240, 380, 20), rect(100, 280, 200, 20)),
      page(),
    );
    expect(quads).toHaveLength(3);
    // Order preserved, so the marks read in the order they were traced.
    expect(quads![0].y).toBeLessThan(quads![1].y);
    expect(quads![1].y).toBeLessThan(quads![2].y);
  });

  it('skips zero-size rects rather than drawing specks', () => {
    // A collapsed caret or a zero-width joiner between two line boxes.
    const quads = quadsFromRange(
      rangeWith(rect(100, 200, 0, 20), rect(100, 200, 300, 20), rect(100, 240, 300, 0)),
      page(),
    );
    expect(quads).toHaveLength(1);
  });

  it('returns null when the selection has no rects', () => {
    expect(quadsFromRange(rangeWith(), page())).toBeNull();
  });

  it('returns null when the page box has no area', () => {
    // What a just-mounted page looks like. Storing a highlight against this
    // would put the mark in the corner.
    expect(quadsFromRange(rangeWith(rect(0, 0, 100, 20)), page(0, 0))).toBeNull();
    expect(quadsFromRange(rangeWith(rect(0, 0, 100, 20)), { ...page(), width: 0 })).toBeNull();
  });

  it('degrades when getClientRects is missing', () => {
    // jsdom and some stripped webview shells do not implement it. Throwing here
    // would take highlighting down entirely.
    const range = {} as Range;
    expect(quadsFromRange(range, page())).toBeNull();
  });

  it('clamps a quad that overhangs the right edge', () => {
    // Text can overhang the page box by a fraction with a wide glyph; the mark
    // must stay inside the page or it is drawn over the gutter.
    const quads = quadsFromRange(rangeWith(rect(950, 200, 200, 20)), page());
    expect(quads).toHaveLength(1);
    expect(quads![0].x + quads![0].w).toBeLessThanOrEqual(1);
  });

  it('ignores a rect that belongs to somewhere else entirely', () => {
    // A selection that spans a page boundary reports rects in both pages'
    // coordinate spaces. The far one would land the mark off the page.
    const quads = quadsFromRange(
      rangeWith(rect(100, 200, 300, 20), rect(2100, 200, 300, 20)),
      page(),
    );
    expect(quads).toHaveLength(1);
  });

  it('keeps a quad whose top-left is slightly negative', () => {
    // Ascenders can sit a hair above the page box; that mark is still correct.
    const quads = quadsFromRange(rangeWith(rect(100, -2, 300, 20)), page());
    expect(quads).toHaveLength(1);
    expect(quads![0].y).toBe(0);
  });

  it('rejects a rect that does not overlap the page at all', () => {
    // The second rect lies wholly to the left of the page. A drag that ran off
    // the start of a page reports the neighbouring page's rects exactly like
    // this, and a mark drawn from one would land off the page entirely.
    const quads = quadsFromRange(
      rangeWith(rect(100, 200, 300, 20), rect(-400, 200, 300, 20)),
      page(),
    );
    expect(quads).toHaveLength(1);
  });

  it('keeps a selection in the far right margin', () => {
    // The bug a bounds test would introduce: rejecting anything starting past
    // the middle of the page throws away exactly the short line a reader
    // highlights last, at the end of a paragraph.
    const quads = quadsFromRange(rangeWith(rect(950, 200, 40, 20)), page());
    expect(quads).toHaveLength(1);
    expect(quads![0].x).toBeCloseTo(0.95 - QUAD_PADDING, 6);
  });

  it('keeps a selection that only partly overhangs the left edge', () => {
    const quads = quadsFromRange(rangeWith(rect(-20, 200, 200, 20)), page());
    expect(quads).toHaveLength(1);
    expect(quads![0].x).toBe(0);
  });

  it('returns null when every rect is unusable', () => {
    // Wholly outside the page in both axes.
    expect(quadsFromRange(rangeWith(rect(5000, 5000, 100, 20)), page())).toBeNull();
  });
});

describe('rotateQuads', () => {
  const q = { x: 0.2, y: 0.3, w: 0.1, h: 0.05 };
  const EPS = 1e-9;

  it('leaves quads alone at zero degrees', () => {
    expect(rotateQuads([q], 0)).toEqual([q]);
  });

  it('turns a quarter turn clockwise', () => {
    const [r] = rotateQuads([q], 90);
    expect(r.x).toBeCloseTo(1 - q.y - q.h, 9);
    expect(r.y).toBeCloseTo(q.x, 9);
    // Axes swap, because a portrait page's box becomes a landscape one.
    expect(r.w).toBeCloseTo(q.h, 9);
    expect(r.h).toBeCloseTo(q.w, 9);
  });

  it('turns a half turn', () => {
    const [r] = rotateQuads([q], 180);
    expect(r.x).toBeCloseTo(1 - q.x - q.w, 9);
    expect(r.y).toBeCloseTo(1 - q.y - q.h, 9);
    expect(r.w).toBeCloseTo(q.w, 9);
    expect(r.h).toBeCloseTo(q.h, 9);
  });

  it('turns three quarter turns', () => {
    const [r] = rotateQuads([q], 270);
    expect(r.x).toBeCloseTo(q.y, 9);
    expect(r.y).toBeCloseTo(1 - q.x - q.w, 9);
    expect(r.w).toBeCloseTo(q.h, 9);
    expect(r.h).toBeCloseTo(q.w, 9);
  });

  it('accepts negative and over-full angles', () => {
    expect(rotateQuads([q], -90)).toEqual(rotateQuads([q], 270));
    expect(rotateQuads([q], 450)).toEqual(rotateQuads([q], 90));
  });

  it('returns quads that stay inside the page at every angle', () => {
    for (const angle of [0, 90, 180, 270]) {
      for (const r of rotateQuads([q], angle)) {
        expect(r.x).toBeGreaterThanOrEqual(-EPS);
        expect(r.y).toBeGreaterThanOrEqual(-EPS);
        expect(r.x + r.w).toBeLessThanOrEqual(1 + EPS);
        expect(r.y + r.h).toBeLessThanOrEqual(1 + EPS);
      }
    }
  });

  it('preserves area through a rotation', () => {
    for (const angle of [90, 180, 270]) {
      const [r] = rotateQuads([q], angle);
      expect(r.w * r.h).toBeCloseTo(q.w * q.h, 9);
    }
  });

  it('four quarter turns is the identity', () => {
    let current: Quad[] = [q];
    for (let i = 0; i < 4; i++) current = rotateQuads(current, 90);
    // Compared with a tolerance rather than `toEqual`: `1 - y - h` is not exactly
    // `y` in binary floating point, and four round trips accumulate about 1e-16
    // of drift. Half a texel of a page is not a visible offset, and a test that
    // demanded bit-equality would fail forever on arithmetic that is correct.
    expect(current[0].x).toBeCloseTo(q.x, 12);
    expect(current[0].y).toBeCloseTo(q.y, 12);
    expect(current[0].w).toBeCloseTo(q.w, 12);
    expect(current[0].h).toBeCloseTo(q.h, 12);
  });

  it('rotating clockwise then anticlockwise is the identity', () => {
    const there = rotateQuads([q], 90);
    const back = rotateQuads(there, 270);
    expect(back[0].x).toBeCloseTo(q.x, 9);
    expect(back[0].y).toBeCloseTo(q.y, 9);
    expect(back[0].w).toBeCloseTo(q.w, 9);
    expect(back[0].h).toBeCloseTo(q.h, 9);
  });

  it('moves a quad from the top-left to the top-right on a quarter turn', () => {
    // The property that matters: a mark captured in the reader's own upright
    // frame must land where the reader now sees it.
    const topLeft = { x: 0.1, y: 0.1, w: 0.1, h: 0.05 };
    const [r] = rotateQuads([topLeft], 90);
    // Was on the left, now near the top.
    expect(r.y).toBeLessThan(0.15);
    expect(r.x).toBeGreaterThan(0.8);
  });

  it('preserves a multi-line selection as one block through a half turn', () => {
    // Three stacked lines become three stacked lines, in reverse order.
    const lines = [q, { ...q, y: q.y + 0.05 }, { ...q, y: q.y + 0.1 }];
    const turned = rotateQuads(lines, 180);
    expect(turned).toHaveLength(3);
    expect(turned[0].y).toBeGreaterThan(turned[1].y);
    expect(turned[1].y).toBeGreaterThan(turned[2].y);
  });

  it('handles an empty list', () => {
    expect(rotateQuads([], 90)).toEqual([]);
  });
});

describe('quadsForAngle', () => {
  const q = { x: 0.2, y: 0.3, w: 0.1, h: 0.05 };

  it('is the identity when the page has not moved since capture', () => {
    expect(quadsForAngle([q], 90, 90)).toEqual([q]);
    expect(quadsForAngle([q], 0, 0)).toEqual([q]);
  });

  it('applies the difference, not the absolute angle', () => {
    // Captured while the page was at 90°, now held at 180°: a quarter turn.
    expect(quadsForAngle([q], 90, 180)).toEqual(rotateQuads([q], 90));
  });

  it('turns the other way when the page comes back', () => {
    expect(quadsForAngle([q], 180, 90)).toEqual(rotateQuads([q], 270));
  });

  it('handles a page that carries its own /Rotate', () => {
    // This is the case that silently breaks a naive implementation: the reader's
    // dial reads 0, but the page's MediaBox is sideways, so the total is 90.
    const total = normalizeAngle(90 + 0);
    expect(quadsForAngle([q], total, 90)).toEqual([q]);
    expect(quadsForAngle([q], total, 0)).toEqual(rotateQuads([q], 270));
  });

  it('survives a full round trip back to the original angle', () => {
    const there = quadsForAngle([q], 0, 270);
    const back = quadsForAngle(there, 270, 0);
    // Tolerance, for the floating-point reason spelled out in the identity test.
    expect(back[0].x).toBeCloseTo(q.x, 12);
    expect(back[0].y).toBeCloseTo(q.y, 12);
    expect(back[0].w).toBeCloseTo(q.w, 12);
    expect(back[0].h).toBeCloseTo(q.h, 12);
  });
});

describe('topmost', () => {
  it('finds the smallest y', () => {
    expect(
      topmost([
        { x: 0, y: 0.5, w: 1, h: 0.05 },
        { x: 0, y: 0.1, w: 1, h: 0.05 },
      ]),
    ).toBe(0.1);
  });

  it('returns zero for no quads rather than Infinity', () => {
    // Infinity would sort every empty annotation to the front of the page.
    expect(topmost([])).toBe(0);
  });
});

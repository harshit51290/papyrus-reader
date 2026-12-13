import { describe, expect, it } from 'vitest';
import type { PageSize } from '@/lib/pageGeometry';
import {
  ROTATION_STEPS,
  autoRotation,
  effectiveRotation,
  isLandscape,
  isQuarterTurn,
  normalizeRotation,
  rotateCcw,
  rotateCw,
  rotatedSize,
} from '@/lib/rotation';

const PORTRAIT: PageSize = { width: 600, height: 800 };
const LANDSCAPE: PageSize = { width: 800, height: 600 };
const SQUARE: PageSize = { width: 700, height: 700 };

describe('normalizeRotation', () => {
  it('passes through the four legal rotations', () => {
    for (const r of ROTATION_STEPS) expect(normalizeRotation(r)).toBe(r);
  });

  it('wraps a full turn back to zero', () => {
    expect(normalizeRotation(360)).toBe(0);
    expect(normalizeRotation(720)).toBe(0);
  });

  it('wraps negative angles into range', () => {
    // Without the modulo-first step this returns -90, and PDF.js throws.
    expect(normalizeRotation(-90)).toBe(270);
    expect(normalizeRotation(-360)).toBe(0);
  });

  it('rounds off-quarter angles rather than rejecting them', () => {
    // A stray 45 from a key-repeat should mean a quarter turn, not a blank pane.
    expect(normalizeRotation(45)).toBe(90);
    expect(normalizeRotation(44)).toBe(0);
    expect(normalizeRotation(100)).toBe(90);
  });

  it('falls back to upright for anything not a number', () => {
    expect(normalizeRotation(Number.NaN)).toBe(0);
    expect(normalizeRotation(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe('rotateCw / rotateCcw', () => {
  it('steps clockwise through all four rotations and wraps', () => {
    let r = 0;
    const seen: number[] = [];
    for (let i = 0; i < 5; i++) {
      seen.push(r);
      r = rotateCw(r);
    }
    expect(seen).toEqual([0, 90, 180, 270, 0]);
  });

  it('steps anticlockwise and wraps the other way', () => {
    expect(rotateCcw(0)).toBe(270);
    expect(rotateCcw(90)).toBe(0);
    expect(rotateCcw(270)).toBe(180);
  });

  it('is an exact inverse', () => {
    for (const r of ROTATION_STEPS) {
      expect(rotateCcw(rotateCw(r))).toBe(r);
      expect(rotateCw(rotateCcw(r))).toBe(r);
    }
  });

  it('needs four presses to get back to where it started', () => {
    let r = 0;
    for (let i = 0; i < 4; i++) r = rotateCw(r);
    expect(r).toBe(0);
  });
});

describe('isQuarterTurn', () => {
  it('is true only for the axis-swapping rotations', () => {
    expect(isQuarterTurn(90)).toBe(true);
    expect(isQuarterTurn(270)).toBe(true);
    expect(isQuarterTurn(0)).toBe(false);
    expect(isQuarterTurn(180)).toBe(false);
  });
});

describe('rotatedSize', () => {
  it('swaps the axes on a quarter turn', () => {
    expect(rotatedSize(PORTRAIT, 90)).toEqual({ width: 800, height: 600 });
    expect(rotatedSize(PORTRAIT, 270)).toEqual({ width: 800, height: 600 });
  });

  it('leaves the size alone on a half turn', () => {
    expect(rotatedSize(PORTRAIT, 0)).toEqual(PORTRAIT);
    expect(rotatedSize(PORTRAIT, 180)).toEqual(PORTRAIT);
  });

  it('does not mutate its input', () => {
    const size = { ...PORTRAIT };
    rotatedSize(size, 90);
    expect(size).toEqual(PORTRAIT);
  });

  it('agrees with two quarter turns', () => {
    expect(rotatedSize(rotatedSize(PORTRAIT, 90), 90)).toEqual(PORTRAIT);
  });
});

describe('isLandscape', () => {
  it('is true only when strictly wider than tall', () => {
    expect(isLandscape(LANDSCAPE)).toBe(true);
    expect(isLandscape(PORTRAIT)).toBe(false);
    // A square page is not landscape; auto-rotating it would be arbitrary.
    expect(isLandscape(SQUARE)).toBe(false);
  });
});

describe('autoRotation', () => {
  it('stands a landscape page upright', () => {
    expect(autoRotation(LANDSCAPE)).toBe(90);
  });

  it('leaves portrait and square pages alone', () => {
    expect(autoRotation(PORTRAIT)).toBe(0);
    expect(autoRotation(SQUARE)).toBe(0);
  });
});

describe('effectiveRotation', () => {
  it('ignores the page shape when auto-rotation is off', () => {
    expect(effectiveRotation(LANDSCAPE, 0, false)).toBe(0);
    expect(effectiveRotation(LANDSCAPE, 90, false)).toBe(90);
  });

  it('adds the auto angle to the reader’s own when it is on', () => {
    // Landscape page, reader asks for upright: one quarter turn.
    expect(effectiveRotation(LANDSCAPE, 0, true)).toBe(90);
    // Portrait page, reader asks for a quarter turn: unchanged.
    expect(effectiveRotation(PORTRAIT, 90, true)).toBe(90);
  });

  it('composes rather than overriding, and wraps', () => {
    expect(effectiveRotation(LANDSCAPE, 90, true)).toBe(180);
    expect(effectiveRotation(LANDSCAPE, 270, true)).toBe(0);
  });

  it('never rotates forever', () => {
    // The bug this design exists to prevent: "rotate if it looks landscape" as an
    // overlay means rotating once makes it landscape, so it rotates again.
    const size = LANDSCAPE;
    for (const user of ROTATION_STEPS) {
      const once = effectiveRotation(size, user, true);
      expect(ROTATION_STEPS).toContain(once);
      // Stable: recomputing from the same inputs never drifts.
      expect(effectiveRotation(size, user, true)).toBe(once);
    }
  });

  it('restores exactly the reader’s angle when auto-rotation is switched off', () => {
    for (const user of ROTATION_STEPS) {
      expect(effectiveRotation(LANDSCAPE, user, false)).toBe(user);
    }
  });
});

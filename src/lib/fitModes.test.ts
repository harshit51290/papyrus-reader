import { describe, expect, it } from 'vitest';
import type { PageSize } from '@/lib/pageGeometry';
import {
  FIT_ZOOM_MAX,
  FIT_ZOOM_MIN,
  fitModeLabel,
  zoomForFit,
  zoomForFitPage,
  zoomForFitWidth,
} from '@/lib/fitModes';

const PAGE: PageSize = { width: 600, height: 800 };

describe('zoomForFitWidth (feature 15)', () => {
  it('scales the page to the viewport width', () => {
    // 660 px of room for a 600-unit page: 1.1x.
    expect(zoomForFitWidth(PAGE, { width: 660, height: 800 })).toBeCloseTo(1.1, 6);
  });

  it('ignores height, so a short window still spans the width', () => {
    // Fit-width means the page crosses the window, whatever that costs
    // vertically. Fitting the height too would quietly become fit-page.
    expect(zoomForFitWidth(PAGE, { width: 660, height: 40 })).toBeCloseTo(1.1, 6);
  });

  it('splits the width between the two pages of a spread, minus the gutter', () => {
    const scale = zoomForFitWidth(PAGE, { width: 1244, height: 800 }, 24, 2);
    // 1244 - 24 gutter = 1220, shared by two 600-unit pages.
    expect(scale).toBeCloseTo(1220 / 1200, 6);
  });

  it('charges no gutter for a single page', () => {
    // The padding around the page already separates it from the window edge.
    expect(zoomForFitWidth(PAGE, { width: 600, height: 800 }, 24, 1)).toBeCloseTo(1, 6);
  });

  it('is a no-op at exactly the page’s natural width', () => {
    expect(zoomForFitWidth(PAGE, { width: 600, height: 400 })).toBeCloseTo(1, 6);
  });

  it('falls back to upright rather than dividing by zero', () => {
    expect(zoomForFitWidth(PAGE, { width: 0, height: 800 })).toBe(1);
    expect(zoomForFitWidth(PAGE, { width: -100, height: 800 })).toBe(1);
    // A zero-width page cannot be fitted against anything.
    expect(zoomForFitWidth({ width: 0, height: 800 }, { width: 600, height: 800 })).toBe(1);
  });

  it('clamps below the interactive minimum so a big page still fits a small window', () => {
    // 0.25 is the interactive floor; clamping there would mean "fit width" did
    // not fit, which is the one thing the reader asked for.
    expect(zoomForFitWidth(PAGE, { width: 10, height: 800 })).toBe(FIT_ZOOM_MIN);
  });

  it('clamps above the interactive maximum so fit fills a large monitor', () => {
    expect(zoomForFitWidth(PAGE, { width: 100_000, height: 800 })).toBe(FIT_ZOOM_MAX);
  });
});

describe('zoomForFitPage (feature 16)', () => {
  it('takes whichever axis runs out first', () => {
    // Twice as wide as it needs to be, exactly as tall as the window.
    expect(zoomForFitPage(PAGE, { width: 1200, height: 800 })).toBeCloseTo(1, 6);
    // Wide enough, but only half the height is available.
    expect(zoomForFitPage(PAGE, { width: 1200, height: 400 })).toBeCloseTo(0.5, 6);
  });

  it('compares height against the viewport once, not once per page', () => {
    // Two pages share a row, so doubling the available height would be wrong.
    expect(zoomForFitPage(PAGE, { width: 3000, height: 800 }, 24, 2)).toBeCloseTo(1, 6);
  });

  it('still divides the width between a spread’s two pages', () => {
    expect(zoomForFitPage(PAGE, { width: 1244, height: 1600 }, 24, 2)).toBeCloseTo(1220 / 1200, 6);
  });

  it('falls back to upright rather than dividing by zero', () => {
    expect(zoomForFitPage(PAGE, { width: 600, height: 0 })).toBe(1);
    expect(zoomForFitPage(PAGE, { width: 0, height: 800 })).toBe(1);
    expect(zoomForFitPage({ width: 600, height: 0 }, { width: 600, height: 800 })).toBe(1);
  });

  it('never exceeds fit-width for the same viewport', () => {
    const viewports = [
      { width: 400, height: 900 },
      { width: 1200, height: 500 },
      { width: 700, height: 700 },
    ];
    for (const v of viewports) {
      expect(zoomForFitPage(PAGE, v)).toBeLessThanOrEqual(zoomForFitWidth(PAGE, v) + 1e-9);
    }
  });

  it('is never larger than fit-width in a spread either', () => {
    const v = { width: 1300, height: 900 };
    expect(zoomForFitPage(PAGE, v, 24, 2)).toBeLessThanOrEqual(zoomForFitWidth(PAGE, v, 24, 2));
  });
});

describe('zoomForFit', () => {
  it('is null for manual zoom, so the caller keeps the reader’s own scale', () => {
    expect(zoomForFit('none', PAGE, { width: 800, height: 800 })).toBeNull();
  });

  it('dispatches to the two fit modes', () => {
    const v = { width: 1200, height: 400 };
    expect(zoomForFit('width', PAGE, v)).toBe(zoomForFitWidth(PAGE, v));
    expect(zoomForFit('page', PAGE, v)).toBe(zoomForFitPage(PAGE, v));
  });
});

describe('fitModeLabel', () => {
  it('names the mode so the toolbar is legible as text', () => {
    expect(fitModeLabel('width')).toBe('Fit width');
    expect(fitModeLabel('page')).toBe('Fit page');
    expect(fitModeLabel('none')).toBe('Custom');
  });
});

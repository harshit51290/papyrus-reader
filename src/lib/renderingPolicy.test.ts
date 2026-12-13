/**
 * Tests for rendering policy and search benchmarking (features 120, 122,
 * 123, 299 and 600).
 *
 * The lazy-window tests pin the off-by-one that shows up as a blank frame at
 * the top or bottom of a scroll, and the benchmark test checks that the
 * numbers come from work actually performed with the injected clock.
 */

import { describe, expect, it } from 'vitest';
import {
  benchmarkLabel,
  canvasLabel,
  effectiveCanvas,
  HIGHLIGHT_PRESETS,
  highlightLuminance,
  normaliseHighlightColor,
  qualityForBattery,
  RENDER_QUALITY,
  runSearchBenchmark,
  visiblePageWindow,
} from '@/lib/renderingPolicy';

describe('lazy page rendering (feature 120)', () => {
  const heights = [100, 100, 100, 100];

  it('mounts the visible pages plus one on each side', () => {
    expect(visiblePageWindow(110, 90, heights, 1)).toEqual({
      first: 1,
      last: 3,
      pages: [1, 2, 3],
    });
  });

  it('mounts all pages of a short document', () => {
    expect(visiblePageWindow(0, 1000, [100, 100]).pages).toEqual([1, 2]);
  });

  it('shows the final page past the end and none for an empty document', () => {
    expect(visiblePageWindow(1000, 100, heights, 0).pages).toEqual([4]);
    expect(visiblePageWindow(0, 100, []).pages).toEqual([]);
  });

  it('refuses a non-positive viewport', () => {
    expect(visiblePageWindow(0, 0, heights).pages).toEqual([]);
  });
});

describe('GPU canvas toggle (feature 122)', () => {
  it('honours the preference but never invents a GPU', () => {
    expect(effectiveCanvas('gpu', true)).toBe('gpu');
    expect(effectiveCanvas('gpu', false)).toBe('cpu');
    expect(effectiveCanvas('cpu', true)).toBe('cpu');
    expect(effectiveCanvas('auto', true)).toBe('gpu');
    expect(canvasLabel('cpu')).toContain('CPU');
  });
});

describe('battery-saver rendering (feature 123)', () => {
  it('saves below ten percent when unplugged', () => {
    expect(qualityForBattery(5, false)).toBe('saver');
    expect(qualityForBattery(5, true)).toBe('balanced');
    expect(qualityForBattery(15, false)).toBe('balanced');
    expect(qualityForBattery(80, false)).toBe('full');
  });

  it('reduces resolution and effects as quality drops', () => {
    expect(RENDER_QUALITY.saver.deviceScaleCap).toBeLessThan(RENDER_QUALITY.full.deviceScaleCap);
    expect(RENDER_QUALITY.saver.shadows).toBe(false);
    expect(RENDER_QUALITY.saver.animatedTransitions).toBe(false);
    expect(qualityForBattery(Number.NaN, false)).toBe('balanced');
  });
});

describe('highlight colour customization (feature 299)', () => {
  it('resolves a preset id, a preset hex or a custom hex', () => {
    expect(normaliseHighlightColor('amber')).toBe(HIGHLIGHT_PRESETS[0].hex);
    expect(normaliseHighlightColor('#ABCDEF')).toBe('#abcdef');
    expect(normaliseHighlightColor('not-a-colour')).toBeNull();
  });

  it('computes luminance for contrast decisions', () => {
    expect(highlightLuminance('#ffffff')).toBeCloseTo(1, 5);
    expect(highlightLuminance('#000000')).toBeCloseTo(0, 5);
    expect(highlightLuminance('red')).toBeNull();
  });
});

describe('search performance benchmark (feature 600)', () => {
  it('runs every query with the injected clock', () => {
    let now = 0;
    let calls = 0;
    const result = runSearchBenchmark(
      (query) => {
        calls += 1;
        now += 20;
        return query.length;
      },
      ['a', 'bb', 'ccc'],
      () => now,
    );
    expect(calls).toBe(3);
    expect(result.queryCount).toBe(3);
    expect(result.totalMs).toBe(60);
    expect(result.avgMs).toBe(20);
    expect(result.results).toEqual([1, 2, 3]);
  });

  it('has an honest empty state', () => {
    expect(
      runSearchBenchmark(
        () => 0,
        [],
        () => 5,
      ).avgMs,
    ).toBe(0);
    expect(
      benchmarkLabel(
        runSearchBenchmark(
          () => 0,
          ['x'],
          () => 5,
        ),
      ),
    ).toContain('1 queries');
  });
});

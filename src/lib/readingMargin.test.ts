import { describe, expect, it } from 'vitest';
import {
  clampCustomMarginPx,
  isReadingMargin,
  marginMetrics,
  DEFAULT_CUSTOM_MARGIN_PX,
  DEFAULT_READING_MARGIN,
  READING_MARGIN_MAX_CUSTOM,
  READING_MARGIN_MIN_CUSTOM,
} from '@/lib/readingMargin';

/**
 * Feature 36: the margin choice → pixel mapping, pinned.
 */

describe('marginMetrics (feature 36)', () => {
  it('narrow is tighter than the historical default', () => {
    expect(marginMetrics('narrow')).toEqual({ paddingPx: 8, gapPx: 8 });
  });

  it('medium matches the shipped page gap (16px)', () => {
    expect(marginMetrics('medium')).toEqual({ paddingPx: 16, gapPx: 16 });
  });

  it('wide is looser than medium on both axes', () => {
    const wide = marginMetrics('wide');
    const medium = marginMetrics('medium');
    expect(wide.paddingPx).toBeGreaterThan(medium.paddingPx);
    expect(wide.gapPx).toBeGreaterThan(medium.gapPx);
  });

  it('custom uses the custom pixel value for both padding and gap', () => {
    expect(marginMetrics('custom', 40)).toEqual({ paddingPx: 40, gapPx: 40 });
  });

  it('custom ignores the preset and clamps out-of-range input', () => {
    expect(marginMetrics('custom', -50)).toEqual({ paddingPx: 0, gapPx: 0 });
    expect(marginMetrics('custom', 9999)).toEqual({
      paddingPx: READING_MARGIN_MAX_CUSTOM,
      gapPx: READING_MARGIN_MAX_CUSTOM,
    });
  });

  it('presets ignore the custom value entirely', () => {
    expect(marginMetrics('medium', 900)).toEqual(marginMetrics('medium', -10));
    expect(marginMetrics('narrow', 900).paddingPx).toBe(8);
    expect(marginMetrics('wide', 900).paddingPx).toBe(32);
  });
});

describe('clampCustomMarginPx (feature 36)', () => {
  it('clamps into [0, 160] and rounds', () => {
    expect(clampCustomMarginPx(10.6)).toBe(11);
    expect(clampCustomMarginPx(-1)).toBe(0);
    expect(clampCustomMarginPx(161)).toBe(READING_MARGIN_MAX_CUSTOM);
    expect(clampCustomMarginPx(0)).toBe(READING_MARGIN_MIN_CUSTOM);
  });

  it('falls back to the default for non-numbers and NaN', () => {
    expect(clampCustomMarginPx(Number.NaN)).toBe(DEFAULT_CUSTOM_MARGIN_PX);
    expect(clampCustomMarginPx('wide' as unknown as number)).toBe(DEFAULT_CUSTOM_MARGIN_PX);
    expect(clampCustomMarginPx(undefined)).toBe(DEFAULT_CUSTOM_MARGIN_PX);
  });
});

describe('isReadingMargin (feature 36)', () => {
  it('accepts exactly the four choices', () => {
    for (const choice of ['narrow', 'medium', 'wide', 'custom']) {
      expect(isReadingMargin(choice)).toBe(true);
    }
    expect(isReadingMargin('cozy')).toBe(false);
    expect(isReadingMargin(3)).toBe(false);
    expect(isReadingMargin(null)).toBe(false);
  });

  it('the default is the medium preset', () => {
    expect(DEFAULT_READING_MARGIN).toBe('medium');
  });
});

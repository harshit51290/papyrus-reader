import { beforeEach, describe, expect, it } from 'vitest';
import { sanitizePersisted, useAppearance } from '@/store/appearance';
import { DEFAULT_READING_MARGIN } from '@/lib/readingMargin';

/**
 * Features 36-39: the margin/column slice of the appearance store — the
 * setters and the persisted-state sanitiser, pinned.
 */

beforeEach(() => {
  useAppearance.setState({
    readingMargin: 'medium',
    readingMarginCustomPx: 24,
    readingColumns: 'single',
  });
});

describe('reading margin (feature 36)', () => {
  it('setReadingMargin accepts the four choices', () => {
    for (const choice of ['narrow', 'medium', 'wide', 'custom'] as const) {
      useAppearance.getState().setReadingMargin(choice);
      expect(useAppearance.getState().readingMargin).toBe(choice);
    }
  });

  it('setReadingMargin rejects an unknown value back to the default', () => {
    useAppearance.getState().setReadingMargin('cozy' as never);
    expect(useAppearance.getState().readingMargin).toBe(DEFAULT_READING_MARGIN);
  });

  it('setReadingMarginCustom clamps into range', () => {
    useAppearance.getState().setReadingMarginCustom(-10);
    expect(useAppearance.getState().readingMarginCustomPx).toBe(0);
    useAppearance.getState().setReadingMarginCustom(9999);
    expect(useAppearance.getState().readingMarginCustomPx).toBe(160);
    useAppearance.getState().setReadingMarginCustom(40.4);
    expect(useAppearance.getState().readingMarginCustomPx).toBe(40);
  });
});

describe('reading columns (features 37-39)', () => {
  it('setReadingColumns accepts single and two', () => {
    useAppearance.getState().setReadingColumns('two');
    expect(useAppearance.getState().readingColumns).toBe('two');
    useAppearance.getState().setReadingColumns('single');
    expect(useAppearance.getState().readingColumns).toBe('single');
  });

  it('setReadingColumns refuses three (disabled by default)', () => {
    useAppearance.getState().setReadingColumns('three');
    expect(useAppearance.getState().readingColumns).toBe('single');
  });
});

describe('sanitizePersisted (features 36-39)', () => {
  it('passes through valid persisted values', () => {
    const parsed = sanitizePersisted({
      readingMargin: 'wide',
      readingMarginCustomPx: 55,
      readingColumns: 'two',
    });
    expect(parsed.readingMargin).toBe('wide');
    expect(parsed.readingMarginCustomPx).toBe(55);
    expect(parsed.readingColumns).toBe('two');
  });

  it('degrades an unknown margin to the default', () => {
    expect(sanitizePersisted({ readingMargin: 'cozy' }).readingMargin).toBe('medium');
    expect(sanitizePersisted({ readingMargin: 3 }).readingMargin).toBe('medium');
  });

  it('degrades a persisted three-column choice to the default (gate)', () => {
    expect(sanitizePersisted({ readingColumns: 'three' }).readingColumns).toBe('single');
  });

  it('degrades an unknown column mode to the default', () => {
    expect(sanitizePersisted({ readingColumns: 'quad' }).readingColumns).toBe('single');
  });

  it('clamps an out-of-range persisted custom margin', () => {
    expect(sanitizePersisted({ readingMarginCustomPx: 10000 }).readingMarginCustomPx).toBe(160);
    expect(sanitizePersisted({ readingMarginCustomPx: -5 }).readingMarginCustomPx).toBe(0);
    expect(sanitizePersisted({ readingMarginCustomPx: 'wide' }).readingMarginCustomPx).toBe(24);
  });
});

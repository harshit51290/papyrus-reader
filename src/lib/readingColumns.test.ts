import { describe, expect, it } from 'vitest';
import {
  columnCountFor,
  columnFlowStyle,
  gridTemplateColumnsFor,
  isColumnMode,
  isColumnModeEnabled,
  resolveColumnMode,
  DEFAULT_COLUMN_MODE,
} from '@/lib/readingColumns';

/**
 * Features 37-39: the column mode mapping and its enabled gate, pinned.
 */

describe('columnCountFor (features 37-39)', () => {
  it('maps single/two/three onto 1/2/3', () => {
    expect(columnCountFor('single')).toBe(1);
    expect(columnCountFor('two')).toBe(2);
    expect(columnCountFor('three')).toBe(3);
  });
});

describe('isColumnModeEnabled (feature 39)', () => {
  it('single and two are always enabled', () => {
    expect(isColumnModeEnabled('single')).toBe(true);
    expect(isColumnModeEnabled('two')).toBe(true);
  });

  it('three columns is disabled by default (needs reflow, feature 40)', () => {
    expect(isColumnModeEnabled('three')).toBe(false);
  });
});

describe('columnFlowStyle (features 37-38)', () => {
  it('single column has no gap to balance', () => {
    expect(columnFlowStyle('single')).toEqual({ columnCount: 1, columnGap: undefined });
  });

  it('two columns flow with a gap', () => {
    expect(columnFlowStyle('two')).toEqual({ columnCount: 2, columnGap: '2rem' });
  });

  it('three columns report their count for when the gate opens', () => {
    expect(columnFlowStyle('three').columnCount).toBe(3);
  });
});

describe('gridTemplateColumnsFor (features 37-39)', () => {
  it('emits one track per column', () => {
    expect(gridTemplateColumnsFor('single')).toBe('repeat(1, minmax(0, 1fr))');
    expect(gridTemplateColumnsFor('two')).toBe('repeat(2, minmax(0, 1fr))');
    expect(gridTemplateColumnsFor('three')).toBe('repeat(3, minmax(0, 1fr))');
  });
});

describe('resolveColumnMode (features 37-39)', () => {
  it('keeps enabled modes', () => {
    expect(resolveColumnMode('single')).toBe('single');
    expect(resolveColumnMode('two')).toBe('two');
  });

  it('three persisted or requested is refused back to the default', () => {
    expect(resolveColumnMode('three')).toBe(DEFAULT_COLUMN_MODE);
  });

  it('unknown values fall back to the default', () => {
    expect(resolveColumnMode('quad')).toBe(DEFAULT_COLUMN_MODE);
    expect(resolveColumnMode(42)).toBe(DEFAULT_COLUMN_MODE);
    expect(resolveColumnMode(undefined)).toBe(DEFAULT_COLUMN_MODE);
  });
});

describe('isColumnMode (features 37-39)', () => {
  it('accepts exactly the three choices', () => {
    expect(isColumnMode('single')).toBe(true);
    expect(isColumnMode('two')).toBe(true);
    expect(isColumnMode('three')).toBe(true);
    expect(isColumnMode('TWO')).toBe(false);
    expect(isColumnMode(null)).toBe(false);
  });
});

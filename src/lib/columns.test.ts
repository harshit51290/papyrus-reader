import { describe, expect, it } from 'vitest';
import { bandIndexAt, detectColumnBands, sameColumn, type ColumnItem } from '@/lib/columns';

/**
 * Feature 64: column detection from laid-out fragment extents, pinned.
 *
 * Items are written as `[x, width]` shorthand below for readability.
 */

const item = (x: number, width: number): ColumnItem => ({ x, width });

/** A realistic two-column newspaper body: ~90pt columns, ~20pt gutter. */
const TWO_COLUMN: ColumnItem[] = [
  item(50, 40), // left column, line 1, word 1
  item(95, 35),
  item(135, 30),
  item(310, 38), // right column, line 1, word 1
  item(355, 45),
  item(50, 55), // left column, line 2
  item(112, 40),
  item(310, 62), // right column, line 2
];

describe('detectColumnBands (feature 64)', () => {
  it('finds two bands in a two-column document', () => {
    expect(detectColumnBands(TWO_COLUMN, 24)).toEqual([
      { left: 50, right: 165 },
      { left: 310, right: 400 },
    ]);
  });

  it('finds one band for a single-column document', () => {
    expect(detectColumnBands([item(50, 60), item(115, 80), item(50, 200)], 24)).toEqual([
      { left: 50, right: 250 },
    ]);
  });

  it('finds three bands in a three-column document', () => {
    const three = [item(0, 50), item(150, 50), item(300, 50), item(0, 30), item(300, 60)];
    expect(detectColumnBands(three, 24)).toEqual([
      { left: 0, right: 50 },
      { left: 150, right: 200 },
      { left: 300, right: 360 },
    ]);
  });

  it('merges across word spaces but not across a wide gutter', () => {
    // gap of exactly the gutter threshold merges; one unit over splits.
    expect(detectColumnBands([item(0, 10), item(34, 10)], 24)).toEqual([{ left: 0, right: 44 }]);
    expect(detectColumnBands([item(0, 10), item(35, 10)], 24)).toEqual([
      { left: 0, right: 10 },
      { left: 35, right: 45 },
    ]);
  });

  it('does not care about input order', () => {
    const shuffled = [...TWO_COLUMN].reverse();
    expect(detectColumnBands(shuffled, 24)).toEqual(detectColumnBands(TWO_COLUMN, 24));
  });

  it('handles overlapping fragments by widening the band', () => {
    expect(detectColumnBands([item(0, 100), item(50, 100)], 24)).toEqual([{ left: 0, right: 150 }]);
  });

  it('returns no bands for empty or all-degenerate input', () => {
    expect(detectColumnBands([], 24)).toEqual([]);
    expect(detectColumnBands([item(5, 0), item(9, -10)], 24)).toEqual([]);
    expect(detectColumnBands([item(Number.NaN, 10)], 24)).toEqual([]);
  });

  it('clamps a negative width to zero rather than reversing the interval', () => {
    // Negative widths carry no extent; they are discarded, not mirrored.
    expect(detectColumnBands([item(100, -50), item(10, 20)], 24)).toEqual([
      { left: 10, right: 30 },
    ]);
  });

  it('a gap smaller than the threshold with a page-wide left column still merges', () => {
    // A page-wide rule line with content beneath it would merge everything;
    // the detector reports bands, not semantics.
    expect(detectColumnBands([item(0, 500)], 24)).toEqual([{ left: 0, right: 500 }]);
  });
});

describe('bandIndexAt (feature 64)', () => {
  const bands = detectColumnBands(TWO_COLUMN, 24);

  it('reports the band a position is inside', () => {
    expect(bandIndexAt(bands, 60)).toBe(0);
    expect(bandIndexAt(bands, 320)).toBe(1);
  });

  it('reports -1 for a position in the gutter', () => {
    expect(bandIndexAt(bands, 237)).toBe(-1);
  });

  it('reports -1 for positions outside all bands', () => {
    expect(bandIndexAt(bands, -10)).toBe(-1);
    expect(bandIndexAt(bands, 9999)).toBe(-1);
  });
});

describe('sameColumn (feature 64)', () => {
  const bands = detectColumnBands(TWO_COLUMN, 24);

  it('true for two fragments in one column, false across the gutter', () => {
    expect(sameColumn(bands, item(50, 10), item(120, 10))).toBe(true);
    expect(sameColumn(bands, item(50, 10), item(320, 10))).toBe(false);
  });

  it('a gutter fragment is in no column, so it is not in the same column as anything', () => {
    expect(sameColumn(bands, item(237, 1), item(50, 10))).toBe(false);
  });
});

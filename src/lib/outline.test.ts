import { describe, expect, it } from 'vitest';
import type { OutlineEntry } from '@/lib/api';
import {
  activeOutlineIndex,
  indentFor,
  MAX_INDENT_LEVEL,
  nextEntryIndex,
  outlineTrail,
  previousEntryIndex,
} from '@/lib/outline';

const e = (title: string, page: number, level: number): OutlineEntry => ({
  title,
  page_number: page,
  level,
});

// Mirrors the nested fixture built in the Rust test suite:
// Introduction(1) > Background(1), Scope(2); Methods(3) > Data(4),
// Analysis(5), Results(6); Conclusion(7); Appendix(8)
const nested: OutlineEntry[] = [
  e('Introduction', 1, 0),
  e('Background', 1, 1),
  e('Scope', 2, 1),
  e('Methods', 3, 0),
  e('Data', 4, 1),
  e('Analysis', 5, 1),
  e('Results', 6, 1),
  e('Conclusion', 7, 0),
  e('Appendix', 8, 0),
];

describe('activeOutlineIndex', () => {
  it('is -1 when the page precedes every entry', () => {
    const late = [e('Appendix', 50, 0)];
    expect(activeOutlineIndex(late, 1)).toBe(-1);
  });

  it('selects the last entry at or before the page', () => {
    expect(activeOutlineIndex(nested, 3)).toBe(3); // Methods
    expect(activeOutlineIndex(nested, 6)).toBe(6); // Results
    expect(activeOutlineIndex(nested, 7)).toBe(7); // Conclusion
  });

  it('holds the last entry once past the end', () => {
    expect(activeOutlineIndex(nested, 500)).toBe(nested.length - 1);
  });

  it('prefers the deepest entry when a chapter and subsection share a page', () => {
    // Page 1 has both Introduction (level 0) and Background (level 1).
    // The reader is in Background, not Introduction.
    expect(activeOutlineIndex(nested, 1)).toBe(1);
  });

  it('is -1 for an empty outline', () => {
    expect(activeOutlineIndex([], 5)).toBe(-1);
  });

  it('is -1 when every entry starts after the page', () => {
    const late = [e('Appendix', 50, 0)];
    expect(activeOutlineIndex(late, 1)).toBe(-1);
  });

  it('tolerates non-monotonic pages from a malformed PDF', () => {
    // A late heading pointing at an early page must not truncate the scan:
    // the answer is the *last* entry in document order at or before the page,
    // which here is "Three" (page 5), not the later "Two" (page 30).
    const scrambled = [e('One', 1, 0), e('Two', 30, 0), e('Three', 5, 0), e('Four', 40, 0)];
    expect(scrambled[activeOutlineIndex(scrambled, 10)].title).toBe('Three');
  });

  it('scans past a backwards jump rather than breaking early', () => {
    const scrambled = [e('One', 1, 0), e('Two', 30, 0), e('Three', 5, 0)];
    // Page 2: "Two" (30) is skipped over rather than ending the scan.
    expect(scrambled[activeOutlineIndex(scrambled, 2)].title).toBe('One');
  });
});

describe('outlineTrail', () => {
  it('returns the chain from outermost to innermost', () => {
    expect(outlineTrail(nested, 5).map((t) => t.title)).toEqual(['Methods', 'Analysis']);
  });

  it('stops at the top level', () => {
    expect(outlineTrail(nested, 7).map((t) => t.title)).toEqual(['Conclusion']);
  });

  it('includes an ancestor that shares the page', () => {
    // On page 1 both Introduction and Background start here.
    expect(outlineTrail(nested, 1).map((t) => t.title)).toEqual(['Introduction', 'Background']);
  });

  it('is empty when nothing has been reached', () => {
    expect(outlineTrail(nested, 1)).toHaveLength(2);
    const late = [e('Only', 10, 0)];
    expect(outlineTrail(late, 3)).toEqual([]);
  });

  it('is empty for an empty outline', () => {
    expect(outlineTrail([], 1)).toEqual([]);
  });

  it('handles three levels of nesting', () => {
    const deep = [e('A', 1, 0), e('B', 1, 1), e('C', 1, 2)];
    expect(outlineTrail(deep, 1).map((t) => t.title)).toEqual(['A', 'B', 'C']);
  });
});

describe('indentFor', () => {
  it('increases with level', () => {
    expect(indentFor(e('x', 1, 0))).toBe(0);
    expect(indentFor(e('x', 1, 1))).toBeGreaterThan(indentFor(e('x', 1, 0)));
  });

  it('caps deep nesting so text stays readable', () => {
    expect(indentFor(e('x', 1, 50))).toBe(indentFor(e('x', 1, MAX_INDENT_LEVEL)));
  });
});

describe('section stepping', () => {
  it('steps forward and back', () => {
    expect(nextEntryIndex(nested, 0)).toBe(1);
    expect(previousEntryIndex(nested, 3)).toBe(2);
  });

  it('stops at the boundaries', () => {
    expect(nextEntryIndex(nested, nested.length - 1)).toBe(-1);
    expect(previousEntryIndex(nested, 0)).toBe(-1);
  });

  it('steps past a subsection, not just to the next chapter', () => {
    // "next section" from Background (index 1) is Scope (index 2), not Methods.
    const current = activeOutlineIndex(nested, 1);
    expect(nested[nextEntryIndex(nested, current)].title).toBe('Scope');
  });

  it('handles an empty outline', () => {
    expect(nextEntryIndex([], 0)).toBe(-1);
    expect(previousEntryIndex([], 0)).toBe(-1);
  });
});

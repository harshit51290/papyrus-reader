/**
 * Frequency-list loader tests (feature 434, 436).
 *
 * The fixtures double as documentation for the two line shapes `parseFrequencyList`
 * accepts, and for the one it refuses - a mixed file never loads.
 */
import { describe, expect, it } from 'vitest';
import {
  bundledFrequencyTable,
  frequencyRank,
  frequencySubset,
  isRareWord,
  parseFrequencyList,
} from '@/lib/frequency';

describe('parseFrequencyList', () => {
  it('reads the bare-word format, rank by line number', () => {
    const table = parseFrequencyList('the\nof\nand\n');
    expect(table.get('the')).toBe(1);
    expect(table.get('of')).toBe(2);
    expect(table.get('and')).toBe(3);
  });

  it('skips comments and blank lines without consuming a rank', () => {
    const table = parseFrequencyList('# SUBTLEX-US, test fixture\n\nthe\n\n# another note\nof\n');
    expect(table.get('the')).toBe(1);
    expect(table.get('of')).toBe(2);
  });

  it('reads the explicit-rank format', () => {
    const table = parseFrequencyList('quiver\t1234\nserendipity 9876\n');
    expect(table.get('quiver')).toBe(1234);
    expect(table.get('serendipity')).toBe(9876);
  });

  it('refuses a mixed file rather than guess at ranks', () => {
    expect(() => parseFrequencyList('the\nof\nquiver\t12\n')).toThrow(/mixes/);
    expect(() => parseFrequencyList('quiver\t12\nthe\n')).toThrow(/mixes/);
  });

  it('keeps the first occurrence of a repeated word', () => {
    const table = parseFrequencyList('the\nof\nthe\n');
    expect(table.get('the')).toBe(1);
  });

  it('lowercases words', () => {
    const table = parseFrequencyList('The\nOF\n');
    expect(table.get('the')).toBe(1);
    expect(table.get('of')).toBe(2);
  });
});

describe('frequencySubset', () => {
  it('returns the top-N slice with ranks intact', () => {
    const table = parseFrequencyList('a\nb\nc\nd\ne\n');
    const top2 = frequencySubset(table, 2);
    expect([...top2.keys()]).toEqual(['a', 'b']);
    expect(top2.get('a')).toBe(1);
  });

  it('returns everything when the limit exceeds the table', () => {
    const table = parseFrequencyList('a\nb\n');
    expect(frequencySubset(table, 5000).size).toBe(2);
  });
});

describe('frequencyRank / isRareWord', () => {
  const table = parseFrequencyList('the\nof\nand\n');

  it('reports the rank of a known word', () => {
    expect(frequencyRank(table, 'of')).toBe(2);
    expect(frequencyRank(table, 'OF')).toBe(2);
  });

  it('reports null for a word the list does not carry', () => {
    expect(frequencyRank(table, 'xyzzy')).toBeNull();
  });

  it('reports null (not rare) when there is no table at all', () => {
    expect(frequencyRank(null, 'the')).toBeNull();
    expect(isRareWord(null, 'xyzzy', 10)).toBeNull();
  });

  it('null is not rare; beyond the threshold is', () => {
    expect(isRareWord(table, 'xyzzy', 2)).toBeNull();
    expect(isRareWord(table, 'the', 1)).toBe(false);
    expect(isRareWord(table, 'and', 2)).toBe(true);
  });
});

describe('bundledFrequencyTable', () => {
  it('honestly reports that no curated list is bundled', () => {
    expect(bundledFrequencyTable()).toBeNull();
  });
});

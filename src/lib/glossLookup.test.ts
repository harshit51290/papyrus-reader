/**
 * Click-to-define tokenization (feature 437).
 */
import { describe, expect, it } from 'vitest';
import { splitGlossTerms } from '@/lib/glossLookup';

describe('splitGlossTerms', () => {
  it('splits words from punctuation, keeping order', () => {
    expect(splitGlossTerms('a formal ceremony; an honour')).toEqual([
      { text: 'a', word: true },
      { text: ' ', word: false },
      { text: 'formal', word: true },
      { text: ' ', word: false },
      { text: 'ceremony', word: true },
      { text: '; ', word: false },
      { text: 'an', word: true },
      { text: ' ', word: false },
      { text: 'honour', word: true },
    ]);
  });

  it('keeps internal apostrophes and hyphens inside one word run', () => {
    expect(splitGlossTerms("one's self-confidence").map((t) => t.text)).toEqual([
      "one's",
      ' ',
      'self-confidence',
    ]);
  });

  it('treats numbers and symbols as inert text', () => {
    const tokens = splitGlossTerms('2 + 2 = 4 (roughly)');
    expect(tokens.filter((t) => t.word)).toEqual([{ text: 'roughly', word: true }]);
  });

  it('returns a single inert token for punctuation-only input', () => {
    expect(splitGlossTerms('-')).toEqual([{ text: '-', word: false }]);
    expect(splitGlossTerms('')).toEqual([]);
  });
});

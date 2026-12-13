/**
 * Known-words and rare-words segmentation (features 435, 436).
 */
import { describe, expect, it } from 'vitest';
import { knownWordSegments, rareWordSegments, splitSegments, matchKey } from '@/lib/knownWords';

describe('splitSegments', () => {
  it('splits words from punctuation and whitespace', () => {
    expect(splitSegments('the mitochondrion, it sings')).toEqual([
      { text: 'the', word: true },
      { text: ' ', word: false },
      { text: 'mitochondrion', word: true },
      { text: ', ', word: false },
      { text: 'it', word: true },
      { text: ' ', word: false },
      { text: 'sings', word: true },
    ]);
  });

  it('keeps internal apostrophes and hyphens in one word', () => {
    expect(splitSegments("don't over-fit").map((s) => s.text)).toEqual(["don't", ' ', 'over-fit']);
  });

  it('returns the whole string as one non-word when there are no words', () => {
    expect(splitSegments('... --- ...')).toEqual([{ text: '... --- ...', word: false }]);
  });
});

describe('matchKey', () => {
  it('lowercases and unwraps the trailing possessive', () => {
    expect(matchKey('Mitochondrion')).toBe('mitochondrion');
    expect(matchKey("dog's")).toBe('dog');
  });
});

describe('knownWordSegments', () => {
  it('dims only the words in my list, case-insensitively', () => {
    const segments = knownWordSegments('The Mitochondrion sings', new Set(['mitochondrion']));
    expect(segments.map((s) => [s.text, s.known])).toEqual([
      ['The', false],
      [' ', false],
      ['Mitochondrion', true],
      [' ', false],
      ['sings', false],
    ]);
  });

  it('matches a possessive against the marked base word', () => {
    const segments = knownWordSegments("a dog's life", new Set(['dog']));
    expect(segments.find((s) => s.text === "dog's")?.known).toBe(true);
  });

  it('dims nothing when the list is empty', () => {
    expect(knownWordSegments('nothing dimmed', new Set()).every((s) => !s.known)).toBe(true);
  });
});

describe('rareWordSegments', () => {
  it('marks only words at or beyond the threshold', () => {
    const ranks: Record<string, number> = { the: 1, serendipity: 12000, quiver: 30000 };
    const segments = rareWordSegments(
      'the serendipity of quiver',
      (word) => ranks[word.toLowerCase()] ?? null,
      10000,
    );
    expect(segments.find((s) => s.text === 'the')?.rare).toBe(false);
    expect(segments.find((s) => s.text === 'serendipity')?.rare).toBe(true);
    expect(segments.find((s) => s.text === 'quiver')?.rare).toBe(true);
  });

  it('never marks a word the table does not carry', () => {
    const segments = rareWordSegments('the xyzzy the', () => null, 10000);
    expect(segments.every((s) => !s.rare)).toBe(true);
  });

  it('leaves non-word segments unmarked', () => {
    const segments = rareWordSegments('quiver!', () => 99999, 10000);
    expect(segments.find((s) => s.text === '!')?.rare).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { expandToSentence, sentenceBoundaries } from '@/lib/sentence';

/**
 * Feature 63: selection expands to the enclosing sentence(s), pinned.
 *
 * Offsets in the expectations are UTF-16 offsets into the literal.
 */

const ONE = 'The cat sat. The dog ran.';
//                        ^'dog' starts at 14
const TWO = 'Alpha beta. Gamma delta. Epsilon zeta.';

describe('sentenceBoundaries', () => {
  it('marks the ends of punctuated sentences', () => {
    // "The cat sat." is 12 chars incl. the '.', so boundaries are 0, 12+1? —
    // pinning explicitly instead of deriving:
    expect(sentenceBoundaries('One two. Three four.')).toEqual([0, 8, 20]);
  });

  it('treats a newline as a hard boundary', () => {
    expect(sentenceBoundaries('one two\nthree four')).toEqual([0, 7, 18]);
  });

  it('a run of newlines yields empty spans between them', () => {
    expect(sentenceBoundaries('a\n\nb')).toEqual([0, 1, 2, 4]);
  });

  it('keeps closing quotes and brackets with their sentence', () => {
    expect(sentenceBoundaries('He said "hi." She left.')).toEqual([0, 13, 23]);
  });

  it('does not end a sentence at a digit-joined dot', () => {
    expect(sentenceBoundaries('pi is 3.14 approximatel. Two')).toEqual([0, 24, 28]);
  });

  it('always contains 0 and the text length', () => {
    const bounds = sentenceBoundaries('no terminator at all');
    expect(bounds[0]).toBe(0);
    expect(bounds[bounds.length - 1]).toBe('no terminator at all'.length);
  });

  it('handles empty input', () => {
    expect(sentenceBoundaries('')).toEqual([0]);
  });
});

describe('expandToSentence (feature 63)', () => {
  it('expands a single word to its whole sentence', () => {
    const start = ONE.indexOf('dog');
    expect(expandToSentence(ONE, start, start + 3)).toEqual({ start: 13, end: ONE.length });
  });

  it('returns a full-sentence selection unchanged', () => {
    const start = ONE.indexOf('The cat');
    expect(expandToSentence(ONE, start, start + 'The cat sat.'.length)).toEqual({
      start: 0,
      end: 12,
    });
  });

  it('grows across a boundary when the selection spans sentences', () => {
    const start = TWO.indexOf('beta');
    const end = TWO.indexOf('Gamma') + 'Gamma'.length;
    expect(expandToSentence(TWO, start, end)).toEqual({
      start: 0,
      end: TWO.indexOf(' Gamma') + 1 + 'Gamma delta.'.length,
    });
  });

  it('spans three sentences for a selection across two boundaries', () => {
    const start = TWO.indexOf('beta');
    const end = TWO.indexOf('Epsilon') + 3;
    expect(expandToSentence(TWO, start, end)).toEqual({ start: 0, end: TWO.length });
  });

  it('splits at newlines without punctuation', () => {
    const text = 'first line\nsecond line\nthird line';
    const start = text.indexOf('second');
    expect(expandToSentence(text, start, start + 'second'.length)).toEqual({
      start: 'first line\n'.length,
      end: 'first line\nsecond line'.length,
    });
  });

  it('a caret inside a sentence expands to that sentence', () => {
    const caret = ONE.indexOf('cat');
    expect(expandToSentence(ONE, caret, caret)).toEqual({ start: 0, end: 12 });
  });

  it('a caret exactly on a boundary selects the sentence that starts there', () => {
    expect(expandToSentence('One two. Three four.', 8, 8)).toEqual({
      start: 9,
      end: 20,
    });
  });

  it('trims the whitespace after a boundary from the range start', () => {
    const text = '  Leading spaces. Trailing. ';
    const start = text.indexOf('spaces');
    const range = expandToSentence(text, start, start + 6);
    expect(range.start).toBe(2);
  });

  it('clamps out-of-range arguments instead of throwing', () => {
    expect(expandToSentence(ONE, -50, 9999)).toEqual({ start: 0, end: ONE.length });
  });

  it('swaps an inverted range instead of rejecting it', () => {
    const start = ONE.indexOf('dog');
    const swap = expandToSentence(ONE, start + 3, start);
    expect(swap).toEqual(expandToSentence(ONE, start, start + 3));
  });

  it('handles non-finite arguments', () => {
    expect(expandToSentence(ONE, Number.NaN, Number.NaN)).toEqual({ start: 0, end: ONE.length });
  });

  it('handles a selection at the very end of the text', () => {
    const end = ONE.length;
    expect(expandToSentence(ONE, end - 4, end)).toEqual({ start: 13, end });
  });

  it('keeps the closing quote with its sentence', () => {
    const text = 'He said "hi." She left at noon.';
    const start = text.indexOf('hi');
    expect(expandToSentence(text, start, start + 2)).toEqual({ start: 0, end: 13 });
  });

  it('empty input yields an empty range', () => {
    expect(expandToSentence('', 0, 0)).toEqual({ start: 0, end: 0 });
    expect(expandToSentence('', 5, 9)).toEqual({ start: 0, end: 0 });
  });

  it('a selection touching only whitespace still returns its lines’ sentences', () => {
    const range = expandToSentence(ONE, 12, 14); // the space between sentences
    expect(range).toEqual({ start: 13, end: ONE.length });
  });
});

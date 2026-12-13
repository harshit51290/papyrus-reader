import { describe, expect, it } from 'vitest';
import { wordsPerMinute } from '@/lib/reading';
import {
  chunkWords,
  estimateRsvpDuration,
  optimalRecognitionPoint,
  rsvpProgress,
  rsvpTiming,
} from '@/lib/rsvp';

const WORDS = ['one', 'two', 'three', 'four', 'five'];

describe('chunkWords (feature 140)', () => {
  it('makes one chunk per word at chunk size one', () => {
    const chunks = chunkWords(WORDS, 1);
    expect(chunks).toHaveLength(5);
    expect(chunks[0].words).toEqual(['one']);
    expect(chunks[4].words).toEqual(['five']);
  });

  it('pairs the words at chunk size two', () => {
    const chunks = chunkWords(WORDS, 2);
    expect(chunks.map((chunk) => chunk.words)).toEqual([
      ['one', 'two'],
      ['three', 'four'],
      ['five'],
    ]);
  });

  it('groups three at chunk size three', () => {
    const chunks = chunkWords(WORDS, 3);
    expect(chunks.map((chunk) => chunk.words)).toEqual([
      ['one', 'two', 'three'],
      ['four', 'five'],
    ]);
  });

  it('keeps the trailing partial chunk rather than dropping it', () => {
    // The last two words of a document are still two words.
    const chunks = chunkWords(WORDS, 3);
    expect(chunks).toHaveLength(2);
    expect(chunks[1].words).toEqual(['four', 'five']);
  });

  it('marks the short trailing chunk as partial', () => {
    const chunks = chunkWords(WORDS, 3);
    expect(chunks[0].kind).toBe('full');
    expect(chunks[1].kind).toBe('partial');
  });

  it('joins the words of a chunk with a single space', () => {
    const chunks = chunkWords(WORDS, 2);
    expect(chunks[0].text).toBe('one two');
  });

  it('clamps a chunk size outside one to three', () => {
    // Zero would show nothing at all; four is not speed reading.
    expect(chunkWords(WORDS, 0)).toHaveLength(5);
    expect(chunkWords(WORDS, 0)[0].words).toHaveLength(1);
    expect(chunkWords(WORDS, 5)[0].words).toHaveLength(3);
  });

  it('gives no chunks for no words', () => {
    expect(chunkWords([], 3)).toHaveLength(0);
  });
});

describe('optimalRecognitionPoint (feature 141)', () => {
  it('lands about 35% into the word', () => {
    // A quarter of the way in for a four-letter word, a third for a longer one.
    expect(optimalRecognitionPoint('word').characterIndex).toBe(1);
    expect(optimalRecognitionPoint('reading').characterIndex).toBe(2);
    expect(optimalRecognitionPoint('extraordinary').characterIndex).toBe(4);
  });

  it('lands on the first letter of a one-character word', () => {
    expect(optimalRecognitionPoint('a').characterIndex).toBe(0);
    expect(optimalRecognitionPoint('w').characterIndex).toBe(0);
  });

  it('reports the focal character as a fraction of the word', () => {
    const orp = optimalRecognitionPoint('word');
    expect(orp.fraction).toBeCloseTo(0.25, 6);
  });

  it('never points past the end of the word', () => {
    for (const word of ['a', 'to', 'the', 'cat', 'reading', 'extraordinary']) {
      const orp = optimalRecognitionPoint(word);
      expect(orp.characterIndex).toBeGreaterThanOrEqual(0);
      expect(orp.characterIndex).toBeLessThan(word.length);
    }
  });

  it('has no focal point in an empty word', () => {
    expect(optimalRecognitionPoint('')).toEqual({ characterIndex: 0, fraction: 0 });
  });
});

describe('rsvpTiming (feature 139)', () => {
  it('shows a one-word chunk for 200 ms at 300 wpm', () => {
    const [chunk] = chunkWords(['one'], 1);
    expect(rsvpTiming(wordsPerMinute(300), chunk)).toBe(200);
  });

  it('gives a longer chunk proportionally longer', () => {
    const [pair] = chunkWords(['one', 'two'], 2);
    expect(rsvpTiming(wordsPerMinute(300), pair)).toBe(400);
  });

  it('halves the time when the speed doubles', () => {
    const [chunk] = chunkWords(['one'], 1);
    expect(rsvpTiming(wordsPerMinute(600), chunk)).toBe(100);
  });
});

describe('rsvpProgress', () => {
  it('reports how far through the deck the reader is', () => {
    const chunks = chunkWords(WORDS, 1);
    expect(rsvpProgress(chunks, 0)).toBeCloseTo(0.2, 6);
    expect(rsvpProgress(chunks, 2)).toBeCloseTo(0.6, 6);
  });

  it('reaches one on the last chunk', () => {
    const chunks = chunkWords(WORDS, 1);
    expect(rsvpProgress(chunks, 4)).toBe(1);
  });

  it('clamps an index outside the deck', () => {
    const chunks = chunkWords(WORDS, 1);
    expect(rsvpProgress(chunks, -1)).toBe(0);
    expect(rsvpProgress(chunks, 99)).toBe(1);
  });

  it('is zero for an empty deck', () => {
    expect(rsvpProgress([], 0)).toBe(0);
  });
});

describe('estimateRsvpDuration', () => {
  it('adds up the time of every chunk', () => {
    const chunks = chunkWords(WORDS, 1);
    // Five words at 300 wpm is five times 200 ms.
    expect(estimateRsvpDuration(wordsPerMinute(300), chunks)).toBe(1000);
  });

  it('is zero for an empty deck', () => {
    expect(estimateRsvpDuration(wordsPerMinute(300), [])).toBe(0);
  });
});

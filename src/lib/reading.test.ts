import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WPM,
  countWords,
  estimateReadingTime,
  formatReadingTime,
  formatWordCount,
  isProgressFraction,
  isWordCount,
  isWordsPerMinute,
  nextParagraphTarget,
  pageDensity,
  paragraphs,
  readingProgress,
  readingSpeedFromCalibration,
  typewriterScrollTarget,
  wordCount,
  wordsPerMinute,
  type MeasuredParagraph,
} from '@/lib/reading';

describe('countWords (feature 134)', () => {
  it('counts whitespace-separated words', () => {
    expect(countWords('the quick brown fox')).toBe(4);
  });

  it('counts an empty document as zero words', () => {
    expect(countWords('')).toBe(0);
    expect(countWords('   \n\t ')).toBe(0);
  });

  it('does not count emoji as words', () => {
    // An emoji is a symbol, not a letter or a number, so it is neither a
    // word nor part of one.
    expect(countWords('hello 👋 world')).toBe(2);
    expect(countWords('👋')).toBe(0);
  });

  it('counts accented characters as letters', () => {
    expect(countWords('café naïve résumé')).toBe(3);
    expect(countWords('Straße')).toBe(1);
  });

  it('counts a hyphenated word as one word', () => {
    expect(countWords('state-of-the-art')).toBe(1);
    expect(countWords('well-known')).toBe(1);
  });

  it('counts an em-dash-separated pair as two words', () => {
    // An em dash is punctuation, so the two sides of it are two words.
    expect(countWords('hello—world')).toBe(2);
  });

  it('keeps an apostrophe inside a word', () => {
    expect(countWords("don't")).toBe(1);
  });

  it('ignores punctuation around a word', () => {
    expect(countWords('Hello, world!')).toBe(2);
    expect(countWords('"quoted"')).toBe(1);
  });
});

describe('estimateReadingTime (feature 133)', () => {
  it('divides the words by the reading speed', () => {
    const estimate = estimateReadingTime(wordCount(500), wordsPerMinute(250));
    expect(estimate.minutes).toBe(2);
  });

  it('carries the speed it assumed, so the number is not free-floating', () => {
    const estimate = estimateReadingTime(wordCount(500), wordsPerMinute(300));
    expect(estimate.wpm).toBe(300);
    expect(estimate.words).toBe(500);
  });

  it('never reports less than a minute for a document with words in it', () => {
    // Ten words at 250 wpm is a quarter of a minute, which rounds to nothing.
    // "0 min" for a document that has words in it reads as a bug.
    const estimate = estimateReadingTime(wordCount(10), wordsPerMinute(250));
    expect(estimate.minutes).toBe(1);
  });

  it('estimates zero minutes for a document with no words, and that is not an error', () => {
    const estimate = estimateReadingTime(wordCount(0), wordsPerMinute(250));
    expect(estimate.minutes).toBe(0);
  });

  it('changes with the speed', () => {
    const fast = estimateReadingTime(wordCount(1000), wordsPerMinute(500));
    const slow = estimateReadingTime(wordCount(1000), wordsPerMinute(100));
    expect(fast.minutes).toBeLessThan(slow.minutes);
  });
});

describe('readingSpeedFromCalibration (feature 137)', () => {
  it('measures the speed from a timed passage', () => {
    // 250 words in exactly one minute is 250 wpm.
    expect(readingSpeedFromCalibration({ words: wordCount(250), elapsedMs: 60_000 })).toBe(250);
  });

  it('reports no speed when no time passed', () => {
    // There is no speed to report, and a fabricated one is worse than none.
    expect(readingSpeedFromCalibration({ words: wordCount(250), elapsedMs: 0 })).toBeNull();
  });

  it('reports no speed when no words were read', () => {
    expect(readingSpeedFromCalibration({ words: wordCount(0), elapsedMs: 60_000 })).toBeNull();
  });

  it('clamps an implausibly fast result', () => {
    // 3000 wpm means the timer was started late, not that the reader is fast.
    const speed = readingSpeedFromCalibration({ words: wordCount(3000), elapsedMs: 60_000 });
    expect(speed).toBe(1200);
  });

  it('clamps an implausibly slow result', () => {
    const speed = readingSpeedFromCalibration({ words: wordCount(10), elapsedMs: 60_000 });
    expect(speed).toBe(60);
  });
});

describe('pageDensity (feature 136)', () => {
  it('reports a page with no text as empty, without a magic zero', () => {
    const density = pageDensity([{ pageNumber: 4, text: '   ' }]);
    expect(density).toHaveLength(1);
    expect(density[0].kind).toBe('empty');
    expect(density[0].pageNumber).toBe(4);
  });

  it('reports the word count and the reading estimate for a page with text', () => {
    const density = pageDensity(
      [{ pageNumber: 1, text: 'one two three four' }],
      wordsPerMinute(300),
    );
    expect(density[0].kind).toBe('text');
    if (density[0].kind !== 'text') throw new Error('expected a page with text');
    expect(density[0].words).toBe(4);
    // Four words at 300 wpm is four fifths of a minute.
    expect(density[0].minutes).toBeCloseTo(4 / 300, 6);
  });

  it('keeps the page number with every page', () => {
    const density = pageDensity([
      { pageNumber: 1, text: 'a' },
      { pageNumber: 2, text: '' },
    ]);
    expect(density.map((entry) => entry.pageNumber)).toEqual([1, 2]);
  });
});

describe('readingProgress (feature 132)', () => {
  it('is the fraction of the document the reader has reached', () => {
    expect(readingProgress(1, 10)).toBeCloseTo(0.1, 6);
    expect(readingProgress(5, 10)).toBeCloseTo(0.5, 6);
  });

  it('reaches one on the last page', () => {
    expect(readingProgress(10, 10)).toBe(1);
  });

  it('is zero for a document with no pages', () => {
    expect(readingProgress(1, 0)).toBe(0);
  });

  it('clamps a page beyond the end to one', () => {
    // The reader is not behind the document, whatever the store says.
    expect(readingProgress(99, 10)).toBe(1);
  });

  it('never leaves the range', () => {
    expect(readingProgress(-5, 10)).toBe(0);
    expect(readingProgress(3, 10)).toBeGreaterThanOrEqual(0);
    expect(readingProgress(3, 10)).toBeLessThanOrEqual(1);
  });
});

describe('paragraphs (feature 144)', () => {
  it('splits on a blank line', () => {
    const found = paragraphs('First one.\n\nSecond one.');
    expect(found).toHaveLength(2);
    expect(found[0].text).toBe('First one.');
    expect(found[1].text).toBe('Second one.');
  });

  it('keeps a single newline inside a paragraph', () => {
    // A wrapped line is not a new paragraph.
    const found = paragraphs('One line\ncontinued here.');
    expect(found).toHaveLength(1);
    expect(found[0].text).toBe('One line\ncontinued here.');
  });

  it('treats a run of blank lines as one break', () => {
    const found = paragraphs('One.\n\n\n\nTwo.');
    expect(found).toHaveLength(2);
    expect(found[1].text).toBe('Two.');
  });

  it('treats a whitespace-only line as blank', () => {
    const found = paragraphs('One.\n   \nTwo.');
    expect(found).toHaveLength(2);
  });

  it('carries the character range of each paragraph', () => {
    const source = 'First one.\n\nSecond one.';
    const found = paragraphs(source);
    expect(found[0].start).toBe(0);
    expect(found[0].end).toBe(10);
    expect(found[1].start).toBe(12);
    expect(found[1].end).toBe(23);
  });

  it('has a range that reproduces the text exactly', () => {
    // The range is what a focus-mode dim is applied to, so it has to be
    // exactly the paragraph and nothing else.
    const source = '  Padded paragraph.  \n\n\tAnother one.\n';
    for (const paragraph of paragraphs(source)) {
      expect(source.slice(paragraph.start, paragraph.end)).toBe(paragraph.text);
    }
  });

  it('numbers the paragraphs from zero', () => {
    const found = paragraphs('One.\n\nTwo.\n\nThree.');
    expect(found.map((paragraph) => paragraph.index)).toEqual([0, 1, 2]);
  });

  it('finds nothing in an empty document', () => {
    expect(paragraphs('')).toHaveLength(0);
    expect(paragraphs('\n\n\n')).toHaveLength(0);
  });
});

describe('typewriterScrollTarget (feature 145)', () => {
  const measured: MeasuredParagraph[] = [
    { index: 0, text: 'One.', start: 0, end: 4, topPx: 1000 },
    { index: 1, text: 'Two.', start: 5, end: 9, topPx: 1400 },
  ];

  it('parks the paragraph one third of the way down the viewport', () => {
    // The band is a third of 600, so the paragraph's top lands at 200.
    expect(typewriterScrollTarget(0, measured, 600)).toBe(800);
  });

  it('moves further down the document for a later paragraph', () => {
    expect(typewriterScrollTarget(1, measured, 600)).toBe(1200);
  });

  it('never scrolls above the top of the content', () => {
    const nearTop: MeasuredParagraph[] = [{ index: 0, text: 'One.', start: 0, end: 4, topPx: 50 }];
    expect(typewriterScrollTarget(0, nearTop, 600)).toBe(0);
  });

  it('returns zero for a paragraph that does not exist', () => {
    expect(typewriterScrollTarget(9, measured, 600)).toBe(0);
  });
});

describe('nextParagraphTarget (feature 146)', () => {
  const found = paragraphs('One.\n\nTwo.\n\nThree.');

  it('gives the next paragraph', () => {
    expect(nextParagraphTarget(0, found)).toBe(1);
    expect(nextParagraphTarget(1, found)).toBe(2);
  });

  it('gives nothing at the end of the document', () => {
    // Returning the last index would scroll the reader to where they already
    // are while pretending to have advanced.
    expect(nextParagraphTarget(2, found)).toBeNull();
  });

  it('gives nothing when there are no paragraphs', () => {
    expect(nextParagraphTarget(0, [])).toBeNull();
  });
});

describe('the brands', () => {
  it('accepts a plausible reading speed and rejects the rest', () => {
    expect(isWordsPerMinute(250)).toBe(true);
    expect(isWordsPerMinute(10)).toBe(false);
    expect(isWordsPerMinute(5000)).toBe(false);
    expect(isWordsPerMinute('250')).toBe(false);
    expect(isWordsPerMinute(Number.NaN)).toBe(false);
  });

  it('accepts a plausible word count and rejects the rest', () => {
    expect(isWordCount(0)).toBe(true);
    expect(isWordCount(1234)).toBe(true);
    expect(isWordCount(-1)).toBe(false);
    expect(isWordCount(1.5)).toBe(false);
  });

  it('accepts a fraction in range and rejects the rest', () => {
    expect(isProgressFraction(0)).toBe(true);
    expect(isProgressFraction(0.5)).toBe(true);
    expect(isProgressFraction(1)).toBe(true);
    expect(isProgressFraction(1.5)).toBe(false);
    expect(isProgressFraction(-0.1)).toBe(false);
  });

  it('clamps a speed into the plausible range', () => {
    expect(wordsPerMinute(10)).toBe(60);
    expect(wordsPerMinute(5000)).toBe(1200);
    expect(wordsPerMinute(Number.NaN)).toBe(DEFAULT_WPM);
  });

  it('never builds a negative or fractional word count', () => {
    expect(wordCount(-4)).toBe(0);
    expect(wordCount(3.9)).toBe(3);
  });
});

describe('the labels', () => {
  it('states the reading time in minutes and hours', () => {
    expect(formatReadingTime(0)).toBe('0 min');
    expect(formatReadingTime(1)).toBe('1 min');
    expect(formatReadingTime(12.4)).toBe('12 min');
    expect(formatReadingTime(60)).toBe('1 h');
    expect(formatReadingTime(95)).toBe('1 h 35 min');
  });

  it('groups the word count in threes', () => {
    expect(formatWordCount(wordCount(1))).toBe('1 word');
    expect(formatWordCount(wordCount(1234))).toBe('1,234 words');
    expect(formatWordCount(wordCount(0))).toBe('0 words');
  });
});

import { describe, expect, it } from 'vitest';
import {
  applySkipRules,
  bitrateLabel,
  DEFAULT_PACING,
  DEFAULT_SKIP_RULES,
  durationLabel,
  EXPORT_FORMATS,
  EXPORT_QUALITIES,
  expandNumber,
  expandNumbers,
  expandOrdinal,
  exportFileName,
  exportFormatLabel,
  exportQualityLabel,
  firstLine,
  historyPreview,
  historyRowLabel,
  isFootnoteLine,
  isPageNumberLine,
  isSkipRuleEnabled,
  pacedSentences,
  parsePronunciationRule,
  paragraphGapMs,
  positionForBar,
  PRONUNCIATION_RULE_KINDS,
  pronunciationRuleKindLabel,
  pronunciationRuleSummary,
  punctuationPauseMs,
  relativeLabel,
  repeatedHeaders,
  skipTargetLabel,
  splitLongSentence,
  splitSentences,
  SKIP_TARGETS,
  waveformBars,
  wordLevels,
  type SkipRule,
} from '@/lib/narrationTools';

/**
 * The narration tools are pure, so they are driven directly.
 *
 * Expected values are derived from the requirement — "a page number is a line
 * that is only a number", "a pause at a full stop is longer than a pause at a
 * comma" — and never from a run of the code under test.
 */

describe('the skip rules', () => {
  const page = ['Chapter One', '', 'The first paragraph of the chapter.', '', '12'].join('\n');

  it('leaves the page alone when every rule is off', () => {
    const rules: SkipRule[] = [
      { target: 'page_number', enabled: false },
      { target: 'running_header', enabled: false },
      { target: 'footnote', enabled: false },
    ];
    expect(applySkipRules(page, rules)).toBe(page);
  });

  it('leaves the page alone when there are no rules at all', () => {
    expect(applySkipRules(page, [])).toBe(page);
  });

  it('skips a line that is only a page number', () => {
    const text = applySkipRules(page, [{ target: 'page_number', enabled: true }]);
    expect(text).not.toContain('\n12');
    expect(text).toContain('The first paragraph of the chapter.');
  });

  it('keeps a line that is a number with something else on it', () => {
    const text = applySkipRules('Item 12 is the one we want.\n12', [
      { target: 'page_number', enabled: true },
    ]);
    expect(text).toContain('Item 12 is the one we want.');
    expect(text.split('\n')).toHaveLength(1);
  });

  it('skips the running header only when it repeats on another page', () => {
    const headers = repeatedHeaders(['Chapter One\nbody', 'Chapter One\nbody']);
    const text = applySkipRules(page, DEFAULT_SKIP_RULES, { headers });
    expect(text.split('\n')[0]).not.toBe('Chapter One');
    expect(text).toContain('The first paragraph of the chapter.');
  });

  it('keeps a first line that appears on only one page', () => {
    const headers = repeatedHeaders(['Chapter One\nbody', 'Chapter Two\nbody']);
    const text = applySkipRules(page, DEFAULT_SKIP_RULES, { headers });
    expect(text.split('\n')[0]).toBe('Chapter One');
  });

  it('skips the footnote block at the foot of the page', () => {
    const withNotes = [
      'The body of the page.',
      '',
      '1. A note about the body.',
      '2. Another note.',
    ].join('\n');
    const text = applySkipRules(withNotes, [{ target: 'footnote', enabled: true }]);
    expect(text).toContain('The body of the page.');
    expect(text).not.toContain('A note about the body.');
    expect(text).not.toContain('Another note.');
  });

  it('keeps a numbered heading that is not at the foot of the page', () => {
    const text = applySkipRules('1. Introduction\nThe body of the page.', [
      { target: 'footnote', enabled: true },
    ]);
    expect(text).toContain('1. Introduction');
    expect(text).toContain('The body of the page.');
  });

  it('reports which rules are on', () => {
    expect(isSkipRuleEnabled(DEFAULT_SKIP_RULES, 'page_number')).toBe(true);
    expect(isSkipRuleEnabled(DEFAULT_SKIP_RULES, 'footnote')).toBe(false);
    expect(isSkipRuleEnabled([], 'page_number')).toBe(false);
  });

  it('labels every skip target', () => {
    expect(SKIP_TARGETS.map(skipTargetLabel).every((label) => label !== '')).toBe(true);
  });

  it('knows a page number from a footnote marker', () => {
    expect(isPageNumberLine('12')).toBe(true);
    expect(isPageNumberLine('  12 ')).toBe(true);
    expect(isPageNumberLine('12 items')).toBe(false);
    expect(isFootnoteLine('1. A note.')).toBe(true);
    expect(isFootnoteLine('2) A note.')).toBe(true);
    expect(isFootnoteLine('* A note.')).toBe(true);
    expect(isFootnoteLine('A note.')).toBe(false);
  });

  it('finds the headers that repeat', () => {
    const headers = repeatedHeaders(['Running head\nbody', 'Other\nbody', 'Running head\nbody']);
    expect(headers).toEqual(['Running head']);
  });

  it('finds the first line of a page', () => {
    expect(firstLine('\n\n  Chapter One  \nbody')).toBe('Chapter One');
    expect(firstLine('   ')).toBe('');
  });
});

describe('the pacing', () => {
  it('pauses longer at a full stop than at a comma', () => {
    const sentence = punctuationPauseMs('The cat sat.');
    const clause = punctuationPauseMs('The cat sat,');
    expect(sentence).toBeGreaterThan(clause);
    expect(clause).toBeGreaterThan(0);
  });

  it('does not pause at a sentence with no final punctuation', () => {
    expect(punctuationPauseMs('The cat sat')).toBe(0);
  });

  it('does not pause at all when the reader has turned punctuation off', () => {
    expect(
      punctuationPauseMs('The cat sat.', { ...DEFAULT_PACING, pauseAtPunctuation: false }),
    ).toBe(0);
  });

  it('leaves a longer gap between paragraphs than between sentences', () => {
    expect(paragraphGapMs()).toBeGreaterThan(punctuationPauseMs('The cat sat.'));
  });

  it('splits a long sentence at a clause mark', () => {
    const parts = splitLongSentence(
      'The first clause is here, and the second clause follows it, and then a third one.',
      8,
    );
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join(' ')).toContain('The first clause is here,');
    expect(parts[0].endsWith(',')).toBe(true);
  });

  it('splits a long sentence with no clause mark at the word limit', () => {
    const parts = splitLongSentence('one two three four five six seven eight nine ten', 4);
    expect(parts).toEqual(['one two three four', 'five six seven eight', 'nine ten']);
  });

  it('leaves a short sentence in one piece', () => {
    expect(splitLongSentence('One two three.', 8)).toEqual(['One two three.']);
  });

  it('splits a page into sentences without breaking at a line wrap', () => {
    const sentences = splitSentences(
      'The results of the experiment\nwere surprising.\nWe repeated it.',
    );
    expect(sentences).toHaveLength(2);
    expect(sentences[0]).toBe('The results of the experiment were surprising.');
  });

  it('splits and paces the sentences of a page', () => {
    const sentences = pacedSentences('One two three four five six. Seven eight nine.');
    expect(sentences).toHaveLength(2);
    expect(sentences[0]).toBe('One two three four five six.');
  });
});

describe('the number expansion', () => {
  it('turns a number into its words', () => {
    expect(expandNumber(1234)).toBe('one thousand two hundred and thirty-four');
  });

  it('is right for the small numbers', () => {
    expect(expandNumber(0)).toBe('zero');
    expect(expandNumber(7)).toBe('seven');
    expect(expandNumber(13)).toBe('thirteen');
    expect(expandNumber(19)).toBe('nineteen');
    expect(expandNumber(20)).toBe('twenty');
    expect(expandNumber(21)).toBe('twenty-one');
    expect(expandNumber(40)).toBe('forty');
    expect(expandNumber(99)).toBe('ninety-nine');
  });

  it('is right for the round numbers', () => {
    expect(expandNumber(100)).toBe('one hundred');
    expect(expandNumber(101)).toBe('one hundred and one');
    expect(expandNumber(1000)).toBe('one thousand');
    expect(expandNumber(1001)).toBe('one thousand and one');
    expect(expandNumber(1000000)).toBe('one million');
    expect(expandNumber(2500000)).toBe('two million five hundred thousand');
    expect(expandNumber(-42)).toBe('minus forty-two');
  });

  it('is right for the ordinals', () => {
    expect(expandOrdinal(1)).toBe('first');
    expect(expandOrdinal(2)).toBe('second');
    expect(expandOrdinal(3)).toBe('third');
    expect(expandOrdinal(4)).toBe('fourth');
    expect(expandOrdinal(11)).toBe('eleventh');
    expect(expandOrdinal(12)).toBe('twelfth');
    expect(expandOrdinal(20)).toBe('twentieth');
    expect(expandOrdinal(21)).toBe('twenty-first');
    expect(expandOrdinal(101)).toBe('one hundred and first');
    expect(expandOrdinal(1000)).toBe('one thousandth');
    expect(expandOrdinal(1234)).toBe('one thousand two hundred and thirty-fourth');
  });

  it('expands the numerals in a text', () => {
    expect(expandNumbers('It cost 1,234 dollars.')).toBe(
      'It cost one thousand two hundred and thirty-four dollars.',
    );
    expect(expandNumbers('The 3rd of May.')).toBe('The third of May.');
  });

  it('leaves a text with no numerals alone', () => {
    expect(expandNumbers('nothing here')).toBe('nothing here');
  });
});

describe('the export settings', () => {
  it('labels every format and every quality', () => {
    expect(EXPORT_FORMATS.map(exportFormatLabel).every((label) => label !== '')).toBe(true);
    expect(EXPORT_QUALITIES.map(exportQualityLabel).every((label) => label !== '')).toBe(true);
    expect(bitrateLabel('standard')).toBe('192 kbps');
  });

  it('names the file after the document', () => {
    expect(exportFileName('The Book', 'mp3')).toBe('The Book.mp3');
  });

  it('replaces the characters a file name cannot hold', () => {
    expect(exportFileName('Notes: part 1/2', 'wav')).toBe('Notes- part 1-2.wav');
  });

  it('falls back to a name when the title is empty', () => {
    expect(exportFileName('   ', 'm4b')).toBe('narration.m4b');
  });
});

describe('the waveform', () => {
  it('draws one bar per bucket', () => {
    expect(waveformBars([0.1, 0.2, 0.3, 0.4], 2)).toHaveLength(2);
  });

  it('draws nothing for no buckets', () => {
    expect(waveformBars([0.5], 0)).toEqual([]);
  });

  it('draws a flat line for no levels', () => {
    expect(waveformBars([], 3)).toEqual([0, 0, 0]);
  });

  it('keeps the peak of each bucket rather than its average', () => {
    const bars = waveformBars([1, 0, 0, 0], 2);
    expect(bars[0]).toBe(1);
    expect(bars[1]).toBe(0);
    // One bucket over four levels: the average would be 0.25 and the peak
    // is 0.5, and the peak is what a waveform is for.
    expect(waveformBars([0, 0.5, 0.5, 0], 1)).toEqual([0.5]);
  });

  it('gives a longer word a taller bar', () => {
    const levels = wordLevels('a extraordinarily');
    expect(levels[1]).toBeGreaterThan(levels[0]);
  });

  it('has no levels for a sentence with no words', () => {
    expect(wordLevels('   ')).toEqual([]);
  });

  it('turns a click into a position in the sentence', () => {
    expect(positionForBar(4, 0)).toBeCloseTo(0.125);
    expect(positionForBar(4, 3)).toBeCloseTo(0.875);
    expect(positionForBar(4, 99)).toBeCloseTo(0.875);
  });
});

describe('the history rows', () => {
  const row = {
    id: 'h1',
    documentId: 'd1',
    page: 12,
    startedAtMs: 1_700_000_000_000,
    durationMs: 125_000,
    sentences: 3,
    text: 'The cat sat on the mat.',
  };

  it('labels every number with its unit', () => {
    const label = historyRowLabel(row);
    expect(label).toContain('page 12');
    expect(label).toContain('3 sentences');
    expect(label).toContain('2 min 5 s');
  });

  it('says "1 sentence" rather than "1 sentences"', () => {
    expect(historyRowLabel({ ...row, sentences: 1 })).toContain('1 sentence');
  });

  it('writes a duration with its unit', () => {
    expect(durationLabel(500)).toBe('500 ms');
    expect(durationLabel(12_000)).toBe('12 s');
    expect(durationLabel(125_000)).toBe('2 min 5 s');
  });

  it('says how long ago something happened', () => {
    expect(relativeLabel(1_000, 1_000)).toBe('just now');
    expect(relativeLabel(0, 120_000)).toBe('2 min ago');
    expect(relativeLabel(0, 3 * 3_600_000)).toBe('3 h ago');
  });

  it('shortens a long sentence for a list row', () => {
    const long = 'word '.repeat(40);
    const preview = historyPreview(long);
    expect(preview.length).toBeLessThanOrEqual(80);
    expect(preview.endsWith('…')).toBe(true);
  });

  it('leaves a short sentence alone', () => {
    expect(historyPreview('A short one.')).toBe('A short one.');
  });
});

describe('the pronunciation rules', () => {
  it('reads a rule off the wire', () => {
    const rule = parsePronunciationRule({
      id: 'r1',
      pattern: 'papyrus',
      replacement: 'pay-puh-rus',
      kind: 'exact',
      enabled: true,
    });
    expect(rule?.pattern).toBe('papyrus');
  });

  it('refuses a payload that is not a rule', () => {
    expect(parsePronunciationRule(null)).toBeNull();
    expect(parsePronunciationRule({ id: 'r1' })).toBeNull();
    expect(
      parsePronunciationRule({
        id: 'r1',
        pattern: 'x',
        replacement: 'y',
        kind: 'glob',
        enabled: true,
      }),
    ).toBeNull();
  });

  it('says what a rule does', () => {
    expect(
      pronunciationRuleSummary({
        id: 'r1',
        pattern: 'papyrus',
        replacement: 'pay-puh-rus',
        kind: 'exact',
        enabled: true,
      }),
    ).toContain('pay-puh-rus');
    expect(
      pronunciationRuleSummary({
        id: 'r2',
        pattern: '',
        replacement: '',
        kind: 'number',
        enabled: true,
      }),
    ).toBe('Numbers are read as words');
  });

  it('labels every kind of rule', () => {
    expect(
      PRONUNCIATION_RULE_KINDS.map(pronunciationRuleKindLabel).every((label) => label !== ''),
    ).toBe(true);
  });
});

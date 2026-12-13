/**
 * Tests for the narration customization model (features 257, 260, 353, 354).
 *
 * Every assertion here is about arithmetic or selection, which is the whole
 * point of keeping this logic out of the components: a skip that lands one
 * second late, a chapter jump that returns the chapter you are already in,
 * and a British voice read with an American accent are all invisible in a
 * screenshot and certain in a test.
 */

import { describe, expect, it } from 'vitest';
import {
  annotationNarrationLabel,
  annotationUtterance,
  annotationsToUtterances,
  chapterAt,
  chapterSkipTarget,
  clampSkipSeconds,
  DEFAULT_SKIP_INTERVALS,
  isKnownVoice,
  MAX_SKIP_SECONDS,
  MIN_SKIP_SECONDS,
  normaliseSkipInterval,
  PARADEE_VOICES,
  parseChapterMarks,
  parseVoiceSections,
  skipTargetMs,
  voiceAccent,
  voiceForPage,
  type ChapterMark,
  type SpeakableAnnotation,
} from '@/lib/narrationCustomization';

const annotation = (page: number, text: string, author?: string): SpeakableAnnotation => ({
  page,
  text,
  ...(author === undefined ? {} : { author }),
});

describe('custom skip intervals (feature 257)', () => {
  it('ships the three ordinary jumps', () => {
    expect(DEFAULT_SKIP_INTERVALS.map((interval) => interval.seconds)).toEqual([10, 30, 60]);
    expect(
      DEFAULT_SKIP_INTERVALS.every((interval) => interval.id !== '' && interval.label !== ''),
    ).toBe(true);
  });

  it('accepts a well-formed custom interval', () => {
    expect(normaliseSkipInterval({ id: 'intro', label: 'Skip intro', seconds: 90 })).toEqual({
      id: 'intro',
      label: 'Skip intro',
      seconds: 90,
    });
  });

  it.each([
    ['no object', null],
    ['a blank id', { id: '  ', label: 'Jump', seconds: 10 }],
    ['a blank label', { id: 'jump', label: '', seconds: 10 }],
    ['a NaN length', { id: 'jump', label: 'Jump', seconds: Number.NaN }],
    ['a zero length', { id: 'jump', label: 'Jump', seconds: 0 }],
    ['a negative length', { id: 'jump', label: 'Jump', seconds: -5 }],
    ['an overlength jump', { id: 'jump', label: 'Jump', seconds: MAX_SKIP_SECONDS + 1 }],
  ])('refuses %s', (_name, value) => {
    expect(normaliseSkipInterval(value)).toBeNull();
  });

  it('clamps a requested jump into the supported range', () => {
    expect(clampSkipSeconds(30)).toBe(30);
    expect(clampSkipSeconds(MIN_SKIP_SECONDS - 50)).toBe(MIN_SKIP_SECONDS);
    expect(clampSkipSeconds(MAX_SKIP_SECONDS + 50)).toBe(MAX_SKIP_SECONDS);
    expect(clampSkipSeconds(Number.NaN)).toBe(30);
  });

  it('jumps forward by the requested number of seconds', () => {
    expect(skipTargetMs(10_000, 10, 1, 120_000)).toBe(20_000);
    expect(skipTargetMs(10_000, 30, -1, 120_000)).toBe(0);
  });

  it('never lands before the start or past the end', () => {
    expect(skipTargetMs(5_000, 30, -1, 120_000)).toBe(0);
    expect(skipTargetMs(115_000, 30, 1, 120_000)).toBe(120_000);
  });

  it('has no target when the document has no duration yet', () => {
    expect(skipTargetMs(1_000, 10, 1, 0)).toBe(0);
    expect(skipTargetMs(Number.NaN, 10, 1, 5_000)).toBe(0);
  });
});

describe('chapter-level skip (feature 260)', () => {
  const marks: ChapterMark[] = [
    { title: 'One', startMs: 0 },
    { title: 'Two', startMs: 60_000 },
    { title: 'Three', startMs: 180_000 },
  ];

  it('reads only well-formed chapter marks and sorts them', () => {
    expect(
      parseChapterMarks([
        { title: 'Late', startMs: 90 },
        { title: '', startMs: 10 },
        { title: 'Early', startMs: 5 },
        { title: 'Negative', startMs: -1 },
        'not a row',
      ]),
    ).toEqual([
      { title: 'Early', startMs: 5 },
      { title: 'Late', startMs: 90 },
    ]);
  });

  it('reports the chapter the playhead is inside', () => {
    expect(chapterAt(marks, 0)?.title).toBe('One');
    expect(chapterAt(marks, 59_999)?.title).toBe('One');
    expect(chapterAt(marks, 60_000)?.title).toBe('Two');
    expect(chapterAt(marks, 200_000)?.title).toBe('Three');
  });

  it('finds the next chapter strictly ahead', () => {
    expect(chapterSkipTarget(marks, 0, 1)?.title).toBe('Two');
    expect(chapterSkipTarget(marks, 60_000, 1)?.title).toBe('Three');
    expect(chapterSkipTarget(marks, 180_000, 1)).toBeNull();
  });

  it('finds the previous chapter strictly behind', () => {
    expect(chapterSkipTarget(marks, 180_000, -1)?.title).toBe('Two');
    expect(chapterSkipTarget(marks, 60_000, -1)?.title).toBe('One');
    expect(chapterSkipTarget(marks, 0, -1)).toBeNull();
  });

  it('has no target without marks or with an invalid playhead', () => {
    expect(chapterSkipTarget([], 10, 1)).toBeNull();
    expect(chapterSkipTarget(marks, Number.NaN, 1)).toBeNull();
  });
});

describe('per-section voice switching (feature 353)', () => {
  it('knows exactly the four voices the installed pack can say', () => {
    expect(PARADEE_VOICES).toEqual(['af_heart', 'bf_isabella', 'am_puck', 'bm_fable']);
    expect(PARADEE_VOICES.every(isKnownVoice)).toBe(true);
    expect(isKnownVoice('not_a_voice')).toBe(false);
  });

  it('pairs British voices with the British phonemizer', () => {
    expect(voiceAccent('bf_isabella')).toBe('en-gb');
    expect(voiceAccent('bm_fable')).toBe('en-gb');
    expect(voiceAccent('af_heart')).toBe('en-us');
    expect(voiceAccent('am_puck')).toBe('en-us');
  });

  it('drops unknown voices and invalid pages from a payload', () => {
    expect(
      parseVoiceSections([
        { fromPage: 1, voice: 'af_heart' },
        { fromPage: 2, voice: 'not_a_voice' },
        { fromPage: 0, voice: 'bm_fable' },
        { fromPage: 1.5, voice: 'am_puck' },
        'not a row',
      ]),
    ).toEqual([{ fromPage: 1, voice: 'af_heart' }]);
  });

  it('keeps the last voice declared for a page', () => {
    expect(
      parseVoiceSections([
        { fromPage: 5, voice: 'af_heart' },
        { fromPage: 5, voice: 'bm_fable' },
      ]),
    ).toEqual([{ fromPage: 5, voice: 'bm_fable' }]);
  });

  it('uses the last section at or before the page', () => {
    const sections = parseVoiceSections([
      { fromPage: 10, voice: 'bf_isabella' },
      { fromPage: 30, voice: 'am_puck' },
    ]);
    expect(voiceForPage(sections, 1)).toBe('af_heart');
    expect(voiceForPage(sections, 10)).toBe('bf_isabella');
    expect(voiceForPage(sections, 29)).toBe('bf_isabella');
    expect(voiceForPage(sections, 30)).toBe('am_puck');
    expect(voiceForPage(sections, 200)).toBe('am_puck');
  });

  it('falls back on an invalid page', () => {
    expect(voiceForPage([{ fromPage: 1, voice: 'bm_fable' }], 0)).toBe('af_heart');
    expect(voiceForPage([{ fromPage: 1, voice: 'bm_fable' }], 1.5, 'am_puck')).toBe('am_puck');
  });
});

describe('reading annotations aloud (feature 354)', () => {
  it('builds a page-prefixed utterance', () => {
    expect(annotationUtterance(annotation(7, '  A key point.  '))).toBe('Page 7: A key point.');
  });

  it('leaves the author out unless asked', () => {
    const note = annotation(2, 'Do this', 'Ada');
    expect(annotationUtterance(note)).toBe('Page 2: Do this');
    expect(annotationUtterance(note, true)).toBe('Page 2: Ada said: Do this');
  });

  it('refuses a note with no words', () => {
    expect(annotationUtterance(annotation(1, '   '))).toBeNull();
  });

  it('is completely silent when the toggle is off', () => {
    expect(annotationsToUtterances([annotation(1, 'A note')], false)).toEqual([]);
  });

  it('skips empty notes without dropping the rest', () => {
    expect(
      annotationsToUtterances(
        [annotation(1, ''), annotation(2, 'Second'), annotation(3, '  ')],
        true,
      ),
    ).toEqual(['Page 2: Second']);
  });

  it('labels the toggle by its current state', () => {
    expect(annotationNarrationLabel(true)).toContain('Read notes');
    expect(annotationNarrationLabel(false)).toContain('Skip notes');
  });
});

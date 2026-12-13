import { describe, expect, it } from 'vitest';
import {
  END_OF_CHAPTER_MINUTES,
  SLEEP_FADE_SECONDS,
  SLEEP_TIMER_MINUTES,
  ZOOM_PERCENT_MAX,
  ZOOM_PERCENT_MIN,
  formatFileSize,
  formatPageDimensions,
  fullscreenLabel,
  linkKindLabel,
  parsePageRange,
  parseZoomPercent,
  printRangeFor,
  sleepTimerChoiceLabel,
  sleepTimerDeadline,
  sleepTimerExpired,
  sleepTimerFadeGain,
  sleepTimerLabel,
  sleepTimerRemaining,
  sleepTimerRemainingLabel,
  zoomStepLabel,
  type PrintTarget,
} from '@/lib/readerTools';
import { ZOOM_MAX, ZOOM_MIN } from '@/store/reader';

/**
 * The reader's interaction tools.
 *
 * Every expectation here is derived from what the reader is promised, not
 * from a run of the code: a timer that expires at a deadline, a range that
 * cannot be built wrong, a zoom that is refused rather than quietly changed.
 */

describe('sleep timer', () => {
  it('expires at a deadline rather than counting down', () => {
    const now = 1_700_000_000_000;
    const deadline = sleepTimerDeadline(now, 15);

    expect(deadline).toBe(now + 15 * 60_000);
  });

  it('has not expired before its deadline', () => {
    const now = 1_000_000;
    const deadline = sleepTimerDeadline(now, 5);

    expect(sleepTimerExpired(deadline, now)).toBe(false);
    expect(sleepTimerExpired(deadline, deadline - 1)).toBe(false);
  });

  it('has expired at its deadline', () => {
    const deadline = 1_000_000;

    expect(sleepTimerExpired(deadline, deadline)).toBe(true);
    expect(sleepTimerExpired(deadline, deadline + 1)).toBe(true);
  });

  it('never expires when it is off', () => {
    // A null deadline is a timer that is not running, not a timer that
    // expired a long time ago.
    expect(sleepTimerExpired(null, 0)).toBe(false);
    expect(sleepTimerExpired(null, Number.MAX_SAFE_INTEGER)).toBe(false);
  });

  it('reports the seconds left, and never a negative number', () => {
    const deadline = 100_000;

    expect(sleepTimerRemaining(deadline, 0)).toBe(100);
    expect(sleepTimerRemaining(deadline, 40_000)).toBe(60);
    expect(sleepTimerRemaining(deadline, 100_000)).toBe(0);
    expect(sleepTimerRemaining(deadline, 500_000)).toBe(0);
  });

  it('rounds the remaining time up so it does not read as finished early', () => {
    // 400 ms left is still "1 second" on the clock, not "0 seconds".
    expect(sleepTimerRemaining(10_000, 9_600)).toBe(1);
  });

  it('labels the choices', () => {
    expect(sleepTimerLabel(15)).toBe('15 minutes');
    expect(sleepTimerLabel(5)).toBe('5 minutes');
    expect(sleepTimerLabel(60)).toBe('60 minutes');
    expect(sleepTimerLabel(END_OF_CHAPTER_MINUTES)).toBe('End of chapter');
  });

  it('labels a whole choice, including off', () => {
    expect(sleepTimerChoiceLabel({ kind: 'off' })).toBe('Off');
    expect(sleepTimerChoiceLabel({ kind: 'minutes', minutes: 30 })).toBe('30 minutes');
    expect(sleepTimerChoiceLabel({ kind: 'chapter' })).toBe('End of chapter');
  });

  it('offers the documented choices', () => {
    expect([...SLEEP_TIMER_MINUTES]).toEqual([5, 10, 15, 30, 45, 60]);
  });

  it('writes the remaining time with its unit', () => {
    expect(sleepTimerRemainingLabel(45)).toBe('45 s');
    expect(sleepTimerRemainingLabel(60)).toBe('1 min 0 s');
    expect(sleepTimerRemainingLabel(125)).toBe('2 min 5 s');
    expect(sleepTimerRemainingLabel(-5)).toBe('0 s');
  });

  it('fades from full to silent over the last seconds', () => {
    const deadline = 100_000;

    expect(sleepTimerFadeGain({ deadline, now: 0 })).toBe(1);
    expect(sleepTimerFadeGain({ deadline, now: deadline - SLEEP_FADE_SECONDS * 1000 })).toBe(1);
    expect(sleepTimerFadeGain({ deadline, now: deadline - SLEEP_FADE_SECONDS * 500 })).toBeCloseTo(
      0.5,
    );
    expect(sleepTimerFadeGain({ deadline, now: deadline })).toBe(0);
    expect(sleepTimerFadeGain({ deadline, now: deadline + 1000 })).toBe(0);
  });

  it('fades over the window it is given', () => {
    const deadline = 100_000;

    expect(sleepTimerFadeGain({ deadline, now: 90_000, fadeSeconds: 20 })).toBeCloseTo(0.5);
  });
});

describe('page ranges', () => {
  it('parses a range', () => {
    const parsed = parsePageRange('10-20');

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.range.first).toBe(10);
    expect(parsed.range.last).toBe(20);
  });

  it('refuses a range that ends before it starts', () => {
    const parsed = parsePageRange('20-10');

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error).toContain('ends before it starts');
  });

  it('refuses a range that starts at page zero', () => {
    const parsed = parsePageRange('0-5');

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error).toContain('numbered from 1');
  });

  it('refuses a lone page number', () => {
    expect(parsePageRange('5').ok).toBe(false);
  });

  it('refuses a range with two separators', () => {
    expect(parsePageRange('1-2-3').ok).toBe(false);
  });

  it('refuses a range whose pages are not numbers', () => {
    expect(parsePageRange('a-b').ok).toBe(false);
    expect(parsePageRange('-5').ok).toBe(false);
  });

  it('refuses an empty range', () => {
    expect(parsePageRange('').ok).toBe(false);
  });
});

describe('print targets', () => {
  it('means the whole document when the target is the document', () => {
    const target: PrintTarget = { kind: 'all' };

    expect(printRangeFor(target, 7, 12)).toBeNull();
  });

  it('means the current page when the target is the current page', () => {
    const target: PrintTarget = { kind: 'current-page' };

    const range = printRangeFor(target, 7, 12);

    expect(range).not.toBeNull();
    expect(range?.first).toBe(7);
    expect(range?.last).toBe(7);
  });

  it('means the range the reader typed', () => {
    const parsed = parsePageRange('3-9');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const range = printRangeFor({ kind: 'range', range: parsed.range }, 7, 12);

    expect(range?.first).toBe(3);
    expect(range?.last).toBe(9);
  });

  it('clamps a range to the document rather than printing nothing', () => {
    const parsed = parsePageRange('20-30');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const range = printRangeFor({ kind: 'range', range: parsed.range }, 7, 12);

    expect(range?.first).toBe(12);
    expect(range?.last).toBe(12);
  });

  it('clamps a current page outside the document', () => {
    const target: PrintTarget = { kind: 'current-page' };

    expect(printRangeFor(target, 99, 12)?.first).toBe(12);
    expect(printRangeFor(target, 0, 12)?.first).toBe(1);
  });
});

describe('zoom', () => {
  it('reads a percentage', () => {
    expect(parseZoomPercent('120')).toBeCloseTo(1.2);
    expect(parseZoomPercent('120%')).toBeCloseTo(1.2);
    expect(parseZoomPercent('  75  ')).toBeCloseTo(0.75);
  });

  it('refuses a zoom outside the reader’s range rather than clamping it', () => {
    // A clamp would show the reader something they did not ask for, and a
    // field that quietly changes what you type is worse than one that says
    // it will not.
    expect(parseZoomPercent('1000')).toBeNull();
    expect(parseZoomPercent('5')).toBeNull();
    expect(parseZoomPercent('-5')).toBeNull();
  });

  it('refuses text that is not a percentage', () => {
    expect(parseZoomPercent('abc')).toBeNull();
    expect(parseZoomPercent('')).toBeNull();
    expect(parseZoomPercent('12.5')).toBeNull();
  });

  it('accepts the ends of the reader’s range', () => {
    expect(parseZoomPercent(String(ZOOM_PERCENT_MIN))).not.toBeNull();
    expect(parseZoomPercent(String(ZOOM_PERCENT_MAX))).not.toBeNull();
  });

  it('agrees with the bounds the reader’s store uses', () => {
    // The bounds are written down twice — here and in the store — because a
    // pure module must not import a store. This test is what stops the two
    // copies from drifting apart.
    expect(ZOOM_PERCENT_MIN).toBe(ZOOM_MIN * 100);
    expect(ZOOM_PERCENT_MAX).toBe(ZOOM_MAX * 100);
  });

  it('writes the zoom the way the toolbar writes it', () => {
    expect(zoomStepLabel(1.25)).toBe('125%');
    expect(zoomStepLabel(1)).toBe('100%');
  });
});

describe('page geometry and file size', () => {
  it('names the standard a page size matches', () => {
    expect(formatPageDimensions({ width: 595, height: 842 })).toBe('595 × 842 pt (A4)');
    expect(formatPageDimensions({ width: 612, height: 792 })).toBe('612 × 792 pt (Letter)');
  });

  it('names a landscape page as landscape', () => {
    expect(formatPageDimensions({ width: 842, height: 595 })).toBe('842 × 595 pt (A4 landscape)');
  });

  it('still reports a size that matches no standard', () => {
    expect(formatPageDimensions({ width: 400, height: 500 })).toBe('400 × 500 pt');
  });

  it('writes a file size the way a person writes one', () => {
    expect(formatFileSize(0)).toBe('0 bytes');
    expect(formatFileSize(512)).toBe('512 bytes');
    expect(formatFileSize(1024)).toBe('1.0 KB');
    expect(formatFileSize(1024 * 1024 * 2.4)).toBe('2.4 MB');
    expect(formatFileSize(1024 * 1024 * 1024 * 1.5)).toBe('1.50 GB');
  });
});

describe('links and fullscreen', () => {
  it('says what each kind of link does', () => {
    expect(linkKindLabel('internal')).toContain('page in this document');
    expect(linkKindLabel('external')).toContain('outside the document');
    expect(linkKindLabel('none')).toContain('no destination');
  });

  it('labels the fullscreen control in the state it is in', () => {
    expect(fullscreenLabel(false)).toBe('Enter fullscreen');
    expect(fullscreenLabel(true)).toBe('Leave fullscreen');
  });
});

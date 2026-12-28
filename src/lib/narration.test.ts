import { describe, expect, it } from 'vitest';
import {
  MAX_SPEED_STEP,
  MIN_SPEED_STEP,
  SPEED_STEPS,
  SUPPLY_BATCH_PAGES,
  canResumeFollow,
  catchUpPlan,
  clampSpeed,
  engineAvailability,
  highlightScope,
  isEmptySpan,
  nextFollowMode,
  pagesToSupply,
  parseEngineInfo,
  parseNarrationStatus,
  sliceBySpan,
  spanLength,
  spansOverlap,
  speedByStep,
  speedLabel,
  transportControls,
  type EngineInfo,
  type FollowMode,
  type NarrationStatus,
} from '@/lib/narration';

/**
 * A status as the Rust `NarrationStatus` serialises it.
 *
 * Derived from the struct in `models.rs`, not from a run of the app, so a change
 * on either side of the wire shows up here rather than in production.
 */
const AVAILABLE_ENGINE: EngineInfo = {
  available: true,
  backend: 'kokoro-82m',
  provider: 'cpu',
  sample_rate: 24000,
  voice: 'af_heart',
  reason: null,
};

function status(overrides: Partial<NarrationStatus> = {}): NarrationStatus {
  return {
    document_id: 'd1',
    state: 'playing',
    speed: 1,
    page: 12,
    utterance_index: 3,
    text: 'The cat sat on the mat.',
    span: { start: 100, end: 124 },
    elapsed_ms: 400,
    buffered_ms: 28_000,
    queued: 9,
    window_pages: [12, 13, 14],
    word_precision: 'proportional',
    engine: AVAILABLE_ENGINE,
    ...overrides,
  };
}

describe('parseNarrationStatus', () => {
  it('accepts a payload the backend actually produces', () => {
    const parsed = parseNarrationStatus(status());
    expect(parsed?.state).toBe('playing');
    expect(parsed?.span).toEqual({ start: 100, end: 124 });
    expect(parsed?.engine.provider).toBe('cpu');
  });

  it('rejects a payload with no usable span', () => {
    // The dangerous case: a missing span reading as {start: 0, end: 0} looks
    // exactly like a working highlight on nothing.
    const withoutSpan: Record<string, unknown> = { ...status() };
    delete withoutSpan.span;
    expect(parseNarrationStatus(withoutSpan)).toBeNull();
    expect(parseNarrationStatus(status({ span: { start: 10, end: 4 } as never }))).toBeNull();
    expect(parseNarrationStatus(status({ span: { start: -1, end: 4 } as never }))).toBeNull();
  });

  it('rejects a state it does not know rather than guessing', () => {
    expect(parseNarrationStatus(status({ state: 'buffering' as never }))).toBeNull();
    expect(parseNarrationStatus(status({ word_precision: 'measured' as never }))).toBeNull();
  });

  it('rejects non-objects and nullish input without throwing', () => {
    expect(parseNarrationStatus(null)).toBeNull();
    expect(parseNarrationStatus(undefined)).toBeNull();
    expect(parseNarrationStatus('playing')).toBeNull();
    expect(parseNarrationStatus(42)).toBeNull();
  });

  it('rejects a payload whose engine is unusable as a shape', () => {
    expect(
      parseNarrationStatus(status({ engine: { ...AVAILABLE_ENGINE, available: 'yes' } as never })),
    ).toBeNull();
  });
});

describe('parseEngineInfo', () => {
  it('reads an unavailable engine with its reason', () => {
    const parsed = parseEngineInfo({
      available: false,
      backend: 'kokoro-82m',
      provider: 'cpu',
      sample_rate: 24000,
      voice: '',
      reason: 'the speech engine has not been loaded yet',
    });
    expect(parsed?.available).toBe(false);
    expect(parsed?.reason).toBe('the speech engine has not been loaded yet');
  });

  it('rejects a reason that is neither a string nor null', () => {
    expect(parseEngineInfo({ ...AVAILABLE_ENGINE, reason: 7 })).toBeNull();
  });
});

describe('sliceBySpan', () => {
  it('slices the characters the span names', () => {
    expect(sliceBySpan('The cat sat.', { start: 4, end: 7 })).toBe('cat');
  });

  it('agrees with the Rust segmenter on non-ASCII text', () => {
    // The whole reason the offset unit is UTF-16 and not bytes. "é" is two
    // bytes and one unit, the emoji is four bytes and two units; a byte-based
    // span would land here on the wrong characters entirely.
    const text = 'é. 😀!';
    expect(sliceBySpan(text, { start: 0, end: 2 })).toBe('é.');
    expect(sliceBySpan(text, { start: 3, end: 6 })).toBe('😀!');
  });

  it('clamps a span that runs past the end rather than blanking the page', () => {
    // A stale span from a re-flowed page should highlight the tail of the new
    // text; throwing would leave the reader with no highlight and no clue.
    expect(sliceBySpan('short', { start: 2, end: 99 })).toBe('ort');
  });

  it('returns an empty string for a span entirely past the end', () => {
    expect(sliceBySpan('short', { start: 50, end: 60 })).toBe('');
  });
});

describe('span arithmetic', () => {
  it('measures length and emptiness', () => {
    expect(spanLength({ start: 4, end: 9 })).toBe(5);
    expect(spanLength({ start: 4, end: 4 })).toBe(0);
    expect(isEmptySpan({ start: 4, end: 4 })).toBe(true);
  });

  it('treats abutting spans as not overlapping', () => {
    // Two highlights that merely touch must not both be lit, or the last word of
    // one sentence and the first of the next read as one phrase.
    expect(spansOverlap({ start: 0, end: 10 }, { start: 9, end: 20 })).toBe(true);
    expect(spansOverlap({ start: 0, end: 10 }, { start: 10, end: 20 })).toBe(false);
    expect(spansOverlap({ start: 0, end: 10 }, { start: 20, end: 30 })).toBe(false);
  });
});

describe('speed', () => {
  it('offers the full range in fiftieths', () => {
    expect(SPEED_STEPS).toHaveLength(51);
    expect(SPEED_STEPS[0]).toBe(0.5);
    expect(SPEED_STEPS[SPEED_STEPS.length - 1]).toBe(3);
  });

  it('lands exactly on 3.00 rather than near it', () => {
    // 0.05 is not representable in binary floating point. Accumulating it
    // fifty times does not reach 3.0; deriving from an index always does, which
    // is why both languages build the list this way.
    expect(SPEED_STEPS[SPEED_STEPS.length - 1]).toBe(3);
    expect(SPEED_STEPS).toContain(1.25);
  });

  it('snaps a request to the grid', () => {
    expect(clampSpeed(1.234)).toBeCloseTo(1.25, 10);
    expect(clampSpeed(0.52)).toBeCloseTo(0.5, 10);
    expect(clampSpeed(0.53)).toBeCloseTo(0.55, 10);
    expect(clampSpeed(2.5)).toBe(2.5);
  });

  it('clamps rather than rejects a speed dragged past its end', () => {
    expect(clampSpeed(0)).toBe(0.5);
    expect(clampSpeed(-4)).toBe(0.5);
    expect(clampSpeed(9)).toBe(3);
  });

  it('treats NaN as the natural pace', () => {
    expect(clampSpeed(Number.NaN)).toBe(1);
  });

  it('steps without running off either end', () => {
    expect(speedByStep(20, 1)).toBeCloseTo(1.05, 10);
    expect(speedByStep(20, -1)).toBeCloseTo(0.95, 10);
    expect(speedByStep(MAX_SPEED_STEP, 1)).toBeNull();
    expect(speedByStep(MIN_SPEED_STEP, -1)).toBeNull();
  });

  it('labels a speed with two decimals so the grid is visible', () => {
    expect(speedLabel(1)).toBe('1.00×');
    expect(speedLabel(1.25)).toBe('1.25×');
    expect(speedLabel(3)).toBe('3.00×');
  });
});

describe('pagesToSupply', () => {
  it('asks for the pages ahead of the reader', () => {
    expect(pagesToSupply({ windowPages: [12], currentPage: 12, pageCount: 400 })).toEqual([13, 14]);
  });

  it('asks for nothing when the window already reaches far enough', () => {
    // Called on every page turn, so the common case has to be free.
    expect(pagesToSupply({ windowPages: [12, 13, 14], currentPage: 12, pageCount: 400 })).toEqual(
      [],
    );
  });

  it('never asks for a page outside the document', () => {
    expect(pagesToSupply({ windowPages: [12], currentPage: 13, pageCount: 14 })).toEqual([14]);
    expect(pagesToSupply({ windowPages: [], currentPage: 1, pageCount: 0 })).toEqual([]);
  });

  it('caps one call so a long gap does not become one huge payload', () => {
    const asked = pagesToSupply({ windowPages: [], currentPage: 1, pageCount: 400 });
    expect(asked.length).toBeLessThanOrEqual(SUPPLY_BATCH_PAGES);
  });

  it('asks for nothing before a document is open', () => {
    expect(pagesToSupply({ windowPages: [], currentPage: 0, pageCount: 400 })).toEqual([]);
  });

  it('never asks for a page the window already holds', () => {
    // Called on every page turn and after every skip, so a re-ask is a wasted
    // round trip on every sentence.
    for (const currentPage of [1, 5, 12, 40]) {
      for (const windowPages of [[], [currentPage], [currentPage, currentPage + 1]]) {
        const asked = pagesToSupply({ windowPages, currentPage, pageCount: 400 });
        expect(asked.filter((page) => windowPages.includes(page))).toEqual([]);
        expect(asked.every((page) => page > currentPage)).toBe(true);
      }
    }
  });
});

describe('follow mode', () => {
  const following: FollowMode = { kind: 'following' };
  const byScroll: FollowMode = { kind: 'suspended', reason: 'manual-scroll' };
  const byScrub: FollowMode = { kind: 'suspended', reason: 'reader-scrub' };

  it('suspends on a manual scroll and resumes on request', () => {
    const suspended = nextFollowMode(following, 'manual-scroll');
    expect(suspended).toEqual(byScroll);
    expect(nextFollowMode(suspended, 'resume')).toEqual(following);
  });

  it('is not moved by the narration reaching a new page', () => {
    // The whole point of the mode: narration must not re-enable following after
    // the reader deliberately scrolled away, or the page yanks itself back on
    // the next sentence.
    expect(nextFollowMode(byScroll, 'narration-page')).toEqual(byScroll);
  });

  it('keeps a reader-chosen page even when follow is resumed', () => {
    expect(nextFollowMode(byScrub, 'resume')).toEqual(following);
    expect(nextFollowMode(following, 'reader-scrub')).toEqual(byScrub);
  });

  it('offers to pull back only after a scroll, not after a scrub', () => {
    expect(canResumeFollow(byScroll)).toBe(true);
    expect(canResumeFollow(byScrub)).toBe(false);
    expect(canResumeFollow(following)).toBe(false);
  });
});

describe('catchUpPlan', () => {
  it('does nothing when the reader is already on the right page', () => {
    expect(catchUpPlan(12, 12)).toEqual({ kind: 'none' });
  });

  it('animates a page or two so the eye can track it', () => {
    const one = catchUpPlan(12, 13);
    expect(one.kind).toBe('animate');
    expect(one).toMatchObject({ pages: 1 });

    const two = catchUpPlan(12, 14);
    expect(two.kind).toBe('animate');
    // Further is slower, but never by much: this is a page turn, not a journey.
    expect((two as { durationMs: number }).durationMs).toBeGreaterThan(
      (one as { durationMs: number }).durationMs,
    );
  });

  it('jumps rather than animating across a distance', () => {
    // Animating forty pages takes long enough that the reader watches the scroll
    // instead of the text, and lands them somewhere they did not choose.
    const far = catchUpPlan(12, 52);
    expect(far).toEqual({ kind: 'jump', pages: 40 });
  });

  it('treats backwards the same as forwards', () => {
    expect(catchUpPlan(14, 13)).toEqual(catchUpPlan(13, 14));
  });
});

describe('transport controls', () => {
  it('offers pause and not play while playing', () => {
    const controls = transportControls(status({ state: 'playing' }));
    expect(controls.pause).toBe(true);
    expect(controls.play).toBe(false);
    expect(controls.stop).toBe(true);
  });

  it('offers resume while paused, through the same play control', () => {
    const controls = transportControls(status({ state: 'paused' }));
    expect(controls.play).toBe(true);
    expect(controls.pause).toBe(false);
  });

  it('offers nothing to skip while idle', () => {
    const controls = transportControls(status({ state: 'idle' }));
    expect(controls.skipBack).toBe(false);
    expect(controls.skipForward).toBe(false);
    expect(controls.stop).toBe(false);
  });

  it('disables play when the engine cannot speak, and leaves the reason to the dock', () => {
    // A disabled control with no explanation is worse than none; the dock pairs
    // it with engineAvailability, which says why.
    const controls = transportControls(
      status({
        state: 'paused',
        engine: { ...AVAILABLE_ENGINE, available: false, reason: 'no voice packs' },
      }),
    );
    expect(controls.play).toBe(false);
    expect(controls.pause).toBe(false);
  });

  it('disables everything when nothing is loaded', () => {
    const controls = transportControls(status({ document_id: '' }));
    expect(controls.play).toBe(false);
    expect(controls.speed).toBe(false);
  });
});

describe('engineAvailability', () => {
  it('says nothing alarming when the engine works', () => {
    const shown = engineAvailability(AVAILABLE_ENGINE);
    expect(shown.usable).toBe(true);
    expect(shown.detail).toContain('press Play');
    expect(shown.detail).not.toContain('cpu');
  });

  it('never shows internal part names or file paths to the reader', () => {
    const shown = engineAvailability({
      ...AVAILABLE_ENGINE,
      available: false,
      reason: 'no text frontend is installed',
    });
    expect(shown.usable).toBe(false);
    expect(shown.headline).toMatch(/isn’t ready/i);
    expect(shown.detail).not.toContain('frontend');
    expect(shown.detail).toContain('eSpeak NG');
  });

  it('turns "not loaded yet" into an action the reader can take', () => {
    const shown = engineAvailability({
      ...AVAILABLE_ENGINE,
      available: false,
      reason: 'the speech engine has not been loaded yet',
    });
    expect(shown.detail).toContain('Press Play');
    expect(shown.detail).not.toContain('not been loaded');
  });

  it('still says something when the backend gave no reason at all', () => {
    const shown = engineAvailability({ ...AVAILABLE_ENGINE, available: false, reason: null });
    expect(shown.detail).toContain('Press Play');
  });

  it('hides model file paths behind a plain install message', () => {
    const shown = engineAvailability({
      ...AVAILABLE_ENGINE,
      available: false,
      reason: 'Paradee model not found at C:\\Users\\A3\\AppData\\Roaming\\voices\\kokoro.onnx',
    });
    expect(shown.detail).toContain('isn’t installed yet');
    expect(shown.detail).not.toContain('C:');
    expect(shown.detail).not.toContain('.onnx');
  });
});

describe('highlightScope', () => {
  it('defaults to the sentence, which is measured', () => {
    expect(highlightScope({ wordLevel: false, precision: 'proportional' })).toBe('sentence');
  });

  it('offers word positions only when the backend apportioned some', () => {
    expect(highlightScope({ wordLevel: true, precision: 'proportional' })).toBe('word');
    expect(highlightScope({ wordLevel: true, precision: 'unavailable' })).toBe('sentence');
  });
});

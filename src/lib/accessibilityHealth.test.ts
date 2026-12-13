/**
 * Tests for the accessibility and health logic (features 849, 851, 855, 866,
 * 874 and 877).
 *
 * Contrast is the one that is easy to get quietly wrong: a theme can look
 * fine to its author and still fail a reader with low vision, so the WCAG
 * arithmetic is pinned with known ratios rather than eyeballed.
 */

import { describe, expect, it } from 'vitest';
import {
  ACCESSIBILITY_SPEEDS,
  accessibilitySpeedLabel,
  ACCESSIBILITY_SPEED_VALUES,
  appendSessionEvent,
  AUDIO_CUES,
  audioCueFor,
  contrastRatio,
  enforceContrast,
  offlineFallback,
  parseHexColour,
  PLAIN_LANGUAGE_SWAPS,
  replaySession,
  SESSION_LOG_LIMIT,
  simplifyPhrase,
  simplificationCount,
  type NavAction,
  type OnlineFeature,
} from '@/lib/accessibilityHealth';

describe('audio navigation cues (feature 849)', () => {
  it('gives every navigation action a distinct tone', () => {
    const actions: NavAction[] = ['next_page', 'previous_page', 'bookmark', 'error', 'finish'];
    expect(Object.keys(AUDIO_CUES).sort()).toEqual([...actions].sort());
    expect(new Set(Object.values(AUDIO_CUES).map((cue) => cue.frequencyHz)).size).toBe(
      actions.length,
    );
  });

  it('is silent when cues are off', () => {
    expect(audioCueFor('next_page', false)).toBeNull();
    expect(audioCueFor('next_page', true)).toEqual(AUDIO_CUES.next_page);
  });
});

describe('accessibility speed presets (feature 851)', () => {
  it('offers three speeds inside the engine range', () => {
    expect(ACCESSIBILITY_SPEEDS).toEqual(['gentle', 'standard', 'brisk']);
    expect(
      Object.values(ACCESSIBILITY_SPEED_VALUES).every((speed) => speed >= 0.5 && speed <= 3),
    ).toBe(true);
  });

  it('labels each preset with its multiplier', () => {
    expect(accessibilitySpeedLabel('gentle')).toContain('0.75');
    expect(accessibilitySpeedLabel('brisk')).toContain('1.5');
  });
});

describe('plain-language mode (feature 855)', () => {
  it('replaces plain pairs without changing the rest', () => {
    expect(simplifyPhrase('Please utilize the additional information.')).toBe(
      'Please use the more information.',
    );
  });

  it('preserves capitalisation', () => {
    expect(simplifyPhrase('Commence now.')).toBe('Start now.');
    expect(simplifyPhrase('UTILIZE this.')).toBe('USE this.');
  });

  it('does not replace a word inside another word', () => {
    expect(simplifyPhrase('utilization is not utilize')).toBe('utilization is not use');
  });

  it('counts exactly the words it changed', () => {
    expect(simplificationCount('utilize and verify and utilize')).toBe(3);
    expect(Object.values(PLAIN_LANGUAGE_SWAPS).every((word) => word.length > 0)).toBe(true);
  });
});

describe('minimum contrast enforcement (feature 866)', () => {
  it('parses both hex forms and refuses malformed colours', () => {
    expect(parseHexColour('#fff')).toEqual([255, 255, 255]);
    expect(parseHexColour('1a2b3c')).toEqual([26, 43, 60]);
    expect(parseHexColour('#12')).toBeNull();
  });

  it('knows the extreme contrast ratios', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 1);
  });

  it('refuses colours it cannot read', () => {
    expect(contrastRatio('red', 'white')).toBeNull();
  });

  it('raises a pale foreground to meet the threshold', () => {
    const before = contrastRatio('#bbbbbb', '#ffffff') as number;
    const enforced = enforceContrast('#bbbbbb', '#ffffff', 4.5) as string;
    expect(before).toBeLessThan(4.5);
    expect(contrastRatio(enforced, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(enforced).not.toBe('#bbbbbb');
  });

  it('leaves an already-compliant pair unchanged', () => {
    expect(enforceContrast('#000000', '#ffffff', 4.5)).toBe('#000000');
    expect(enforceContrast('nope', '#ffffff')).toBeNull();
  });
});

describe('crash-recovery session log (feature 874)', () => {
  const at = 1_700_000_000_000;

  it('replays the last document and page', () => {
    const log = [
      { at, kind: 'open' as const, documentId: 'doc-1' },
      { at: at + 1, kind: 'page' as const, page: 7 },
      { at: at + 2, kind: 'open' as const, documentId: 'doc-2' },
      { at: at + 3, kind: 'page' as const, page: 3 },
    ];
    expect(replaySession(log)).toEqual({ documentId: 'doc-2', page: 3 });
  });

  it('has a safe empty state', () => {
    expect(replaySession([])).toEqual({ documentId: null, page: 1 });
  });

  it('keeps only the newest events', () => {
    let log: ReturnType<typeof appendSessionEvent> = [];
    for (let index = 0; index < SESSION_LOG_LIMIT + 10; index += 1) {
      log = appendSessionEvent(log, { at: index, kind: 'page', page: index + 1 });
    }
    expect(log).toHaveLength(SESSION_LOG_LIMIT);
    expect(log[0].at).toBe(10);
    expect(replaySession(log).page).toBe(SESSION_LOG_LIMIT + 10);
  });
});

describe('honest offline fallbacks (feature 877)', () => {
  it('keeps the offline dictionary and local AI usable', () => {
    expect(offlineFallback('dictionary', false)).toMatchObject({ available: true });
    expect(offlineFallback('ai', false)).toMatchObject({ available: true });
  });

  it('says plainly which features stop working', () => {
    const blocked: OnlineFeature[] = ['cover_fetch', 'sync', 'translation'];
    expect(blocked.every((feature) => offlineFallback(feature, false).available === false)).toBe(
      true,
    );
  });

  it('reports everything available when online', () => {
    const all: OnlineFeature[] = ['dictionary', 'translation', 'cover_fetch', 'ai', 'sync'];
    expect(all.every((feature) => offlineFallback(feature, true).available)).toBe(true);
  });
});

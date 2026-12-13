import { describe, expect, it } from 'vitest';
import {
  PAGE_TINT_LABELS,
  PAGE_TINTS,
  TINT_CLASS,
  isDarkTheme,
  normalizeTint,
  resolveTint,
} from '@/lib/pageTint';

describe('the tint vocabulary', () => {
  it('offers original, invert and sepia', () => {
    expect(PAGE_TINTS).toEqual(['none', 'invert', 'sepia']);
  });

  it('labels every tint, so the picker never shows a blank option', () => {
    for (const tint of PAGE_TINTS) {
      expect(PAGE_TINT_LABELS[tint]).toBeTruthy();
    }
  });

  it('maps every tint to a class name', () => {
    // `TINT_CLASS[tint]` is indexed directly from a persisted value; a missing
    // key would put the literal string "undefined" in a class attribute.
    for (const tint of PAGE_TINTS) {
      expect(typeof TINT_CLASS[tint]).toBe('string');
    }
    // 'none' must add nothing at all — an empty string, not a class name.
    expect(TINT_CLASS.none).toBe('');
  });
});

describe('isDarkTheme', () => {
  it('recognises the themes whose background is dark', () => {
    for (const theme of ['midnight', 'oled', 'contrast']) {
      expect(isDarkTheme(theme)).toBe(true);
    }
  });

  it('leaves the paper themes alone', () => {
    for (const theme of ['paper', 'sepia', 'solarized']) {
      expect(isDarkTheme(theme)).toBe(false);
    }
  });

  it('does not treat Forest or Ocean as dark just because of their names', () => {
    // Both ship as pale tinted paper. Judging by the name would invert a page
    // beside a theme that is itself light.
    expect(isDarkTheme('forest')).toBe(false);
    expect(isDarkTheme('ocean')).toBe(false);
  });

  it('treats an unknown theme as light rather than guessing', () => {
    // Failing toward "don't recolour" is the safe default: a document that
    // looks slightly wrong is better than one that looks inverted by surprise.
    expect(isDarkTheme('some-future-theme')).toBe(false);
  });
});

describe('resolveTint', () => {
  it('inverts on a dark theme', () => {
    expect(resolveTint('oled', 'auto')).toBe('invert');
    expect(resolveTint('midnight')).toBe('invert');
  });

  it('leaves a light theme untouched', () => {
    expect(resolveTint('paper', 'auto')).toBe('none');
    expect(resolveTint('sepia', 'auto')).toBe('none');
  });

  it('does not invert Solarized, which is already paper-coloured', () => {
    // Inverting the one theme designed to look like warm paper would invert the
    // thing it was designed to match.
    expect(resolveTint('solarized', 'auto')).toBe('none');
  });

  it('returns an explicit choice untouched, whatever the theme', () => {
    // This is what makes "always original" possible: a reader who wants the
    // true document must keep it after switching to a dark theme.
    expect(resolveTint('oled', 'none')).toBe('none');
    expect(resolveTint('paper', 'invert')).toBe('invert');
    expect(resolveTint('midnight', 'sepia')).toBe('sepia');
  });

  it('keeps an explicit choice stable across a theme change', () => {
    const chosen = 'none';
    const before = resolveTint('paper', chosen);
    const after = resolveTint('oled', chosen);
    expect(after).toBe(before);
  });

  it('follows the theme only while on auto', () => {
    expect(resolveTint('paper', 'auto')).toBe('none');
    expect(resolveTint('oled', 'auto')).toBe('invert');
  });
});

describe('normalizeTint', () => {
  it('passes through every legal value', () => {
    for (const tint of PAGE_TINTS) {
      expect(normalizeTint(tint)).toBe(tint);
    }
    expect(normalizeTint('auto')).toBe('auto');
  });

  it('falls back to auto for anything else', () => {
    // Persisted state is not type-checked, and an unknown value reaching
    // `TINT_CLASS[tint]` would render "undefined" as a class name.
    for (const junk of [null, undefined, 42, 'invert2', '', {}]) {
      expect(normalizeTint(junk)).toBe('auto');
    }
  });
});

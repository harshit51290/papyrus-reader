import { describe, expect, it } from 'vitest';
import {
  coverAspectRatio,
  coverRenderDpi,
  fontFaceFromFile,
  fontStack,
  FONT_STACKS,
  iconThemeClass,
  ICONS_THEMES,
  importedFontStack,
  isNightHour,
  isSupportedFontFile,
  nightModeFor,
  pageShadowClass,
  sanitizeFontFamilyName,
  SUNSET_SCHEDULE,
} from '@/lib/appearance';

describe('the font stacks', () => {
  it('offers a stack for every choice, and no choice twice', () => {
    expect(FONT_STACKS.length).toBeGreaterThanOrEqual(5);
    const ids = FONT_STACKS.map((font) => font.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives every stack a CSS font-family list', () => {
    for (const font of FONT_STACKS) {
      expect(font.stack.length).toBeGreaterThan(0);
      expect(font.stack).toContain(',');
      expect(font.stack).not.toContain('{');
      expect(font.stack).not.toContain('}');
    }
  });

  it('includes the reading, interface and accessibility faces', () => {
    const ids = FONT_STACKS.map((font) => font.id);
    expect(ids).toContain('system');
    expect(ids).toContain('serif');
    expect(ids).toContain('sans');
    expect(ids).toContain('dyslexic');
    expect(ids).toContain('mono');
  });

  it('finds a stack by its id', () => {
    expect(fontStack('serif')?.stack).toContain('serif');
    expect(fontStack('system')).not.toBeNull();
  });
});

describe('isSupportedFontFile', () => {
  it('accepts the two font formats the app can use', () => {
    expect(isSupportedFontFile('Reader.ttf')).toBe(true);
    expect(isSupportedFontFile('Reader.otf')).toBe(true);
    expect(isSupportedFontFile('READER.TTF')).toBe(true);
    expect(isSupportedFontFile('Reader.Otf')).toBe(true);
  });

  it('refuses anything else', () => {
    expect(isSupportedFontFile('Reader.woff')).toBe(false);
    expect(isSupportedFontFile('Reader.woff2')).toBe(false);
    expect(isSupportedFontFile('Reader.pdf')).toBe(false);
    expect(isSupportedFontFile('Reader')).toBe(false);
    expect(isSupportedFontFile('')).toBe(false);
  });

  it('looks at the extension, not at the name', () => {
    // A file called "Reader.ttf" is not a font file; the extension is all
    // the app can check without parsing the header.
    expect(isSupportedFontFile('ActuallyAnImage.ttf')).toBe(true);
    expect(isSupportedFontFile('ActuallyAFont.png')).toBe(false);
  });
});

describe('sanitizeFontFamilyName', () => {
  it('keeps letters, digits, spaces and hyphens', () => {
    expect(sanitizeFontFamilyName('Source Serif 4')).toBe('Source Serif 4');
    expect(sanitizeFontFamilyName('IBM-Plex')).toBe('IBM-Plex');
  });

  it('strips anything that could break out of the rule', () => {
    // A quote or a brace in a family name ends the `@font-face` rule early
    // and turns the rest of the name into CSS.
    expect(sanitizeFontFamilyName("Ev'il")).toBe('Evil');
    expect(sanitizeFontFamilyName('Ev}il{')).toBe('Evil');
    expect(sanitizeFontFamilyName('Ev"il')).toBe('Evil');
    expect(sanitizeFontFamilyName('Ev;il')).toBe('Evil');
  });

  it('never returns an empty name', () => {
    expect(sanitizeFontFamilyName('"""')).not.toBe('');
    expect(sanitizeFontFamilyName('   ')).not.toBe('');
  });
});

describe('fontFaceFromFile', () => {
  it('writes a rule the browser can parse', () => {
    const rule = fontFaceFromFile('Reader', 'blob:app/reader');

    expect(rule).toContain('@font-face');
    expect(rule).toContain("font-family: 'Reader';");
    expect(rule).toContain("src: url('blob:app/reader')");
    expect(rule.trimEnd().endsWith('}')).toBe(true);
  });

  it('cannot be broken out of by the family name', () => {
    const rule = fontFaceFromFile("Ev'il; } body { display: none", 'blob:app/reader');

    expect(rule).not.toContain("'Ev'il");
    expect(rule).toContain("font-family: 'Evil body display none';");
  });

  it('cannot be broken out of by the url', () => {
    const rule = fontFaceFromFile('Reader', "blob:app/reader'); } body { display: none");

    // The url is a quoted string, so the only thing that could end it early
    // is a quote of its own.
    const url = /src: url\('([^']*)'\)/.exec(rule)?.[1];
    expect(url).toBeDefined();
    expect(url).not.toContain("'");
  });

  it('names the imported font in a stack', () => {
    expect(importedFontStack('Reader')).toContain("'Reader'");
    expect(importedFontStack('Ev"il')).not.toContain('"');
  });
});

describe('the night-mode schedule', () => {
  it('runs from eight in the evening until seven in the morning', () => {
    expect(SUNSET_SCHEDULE.start).toBe(20);
    expect(SUNSET_SCHEDULE.end).toBe(7);
  });

  it('calls the small hours night', () => {
    expect(isNightHour(0)).toBe(true);
    expect(isNightHour(3)).toBe(true);
    expect(isNightHour(6)).toBe(true);
  });

  it('calls the evening night', () => {
    expect(isNightHour(20)).toBe(true);
    expect(isNightHour(23)).toBe(true);
  });

  it('calls the morning and the afternoon day', () => {
    expect(isNightHour(7)).toBe(false);
    expect(isNightHour(12)).toBe(false);
    expect(isNightHour(19)).toBe(false);
  });

  it('honours a window the reader chose', () => {
    expect(isNightHour(9, { start: 9, end: 17 })).toBe(true);
    expect(isNightHour(17, { start: 9, end: 17 })).toBe(false);
    expect(isNightHour(20, { start: 9, end: 17 })).toBe(false);
  });
});

describe('nightModeFor', () => {
  it('leaves a dark theme alone', () => {
    // The reader has already chosen dark; the schedule has nothing to say.
    expect(nightModeFor(12, true, true)).toBe(true);
    expect(nightModeFor(12, false, true)).toBe(true);
  });

  it('does nothing when the schedule is off', () => {
    expect(nightModeFor(22, false, false)).toBe(false);
  });

  it('follows the hour when the schedule is armed', () => {
    expect(nightModeFor(22, true, false)).toBe(true);
    expect(nightModeFor(12, true, false)).toBe(false);
  });
});

describe('the icon themes', () => {
  it('offers outline, filled and duotone', () => {
    expect(ICONS_THEMES.map((theme) => theme.id)).toEqual(['outline', 'filled', 'duotone']);
  });

  it('gives every theme its own class', () => {
    const classes = ICONS_THEMES.map((theme) => theme.className);
    expect(new Set(classes).size).toBe(classes.length);
    for (const theme of ICONS_THEMES) {
      expect(iconThemeClass(theme.id)).toBe(theme.className);
    }
  });
});

describe('the cover shapes', () => {
  it('gives each shape its aspect ratio', () => {
    expect(coverAspectRatio('book')).toBe('2 / 3');
    expect(coverAspectRatio('a4')).toBe('210 / 297');
    expect(coverAspectRatio('square')).toBe('1 / 1');
  });

  it('gives each quality a render resolution', () => {
    expect(coverRenderDpi('low')).toBeLessThan(coverRenderDpi('medium'));
    expect(coverRenderDpi('medium')).toBeLessThan(coverRenderDpi('high'));
  });
});

describe('the page shadow classes', () => {
  it('gives each strength its own class', () => {
    expect(pageShadowClass('none')).toBe('pdf-page-shadow-none');
    expect(pageShadowClass('soft')).toBe('pdf-page-shadow-soft');
    expect(pageShadowClass('medium')).toBe('pdf-page-shadow-medium');
    expect(pageShadowClass('strong')).toBe('pdf-page-shadow-strong');
  });
});

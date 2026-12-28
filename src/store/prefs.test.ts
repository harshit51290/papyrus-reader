import { describe, expect, it, beforeEach } from 'vitest';
import {
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  THEMES,
  THUMBNAIL_WIDTH_MAX,
  THUMBNAIL_WIDTH_MIN,
  applyThemeToDocument,
  usePrefs,
} from '@/store/prefs';

describe('prefs store', () => {
  beforeEach(() => {
    usePrefs.setState({
      density: 'comfortable',
      sidebarWidth: 280,
      contextPanelOpen: false,
      reducedMotion: false,
      readingFontSize: 18,
      thumbnailsOpen: true,
      thumbnailWidth: 184,
      pageTint: 'auto',
    });
  });

  it('exposes every theme from the design language', () => {
    // The theme list belongs to `@/lib/theme` now, because the reader can
    // build one and the ids are no longer a closed set of eight literals.
    // `prefs.ts` re-exports it so the callers that only need the list keep
    // working.
    expect(THEMES).toEqual([
      'paper',
      'sepia',
      'midnight',
      'oled',
      'forest',
      'ocean',
      'contrast',
      'solarized',
      'ember',
      'glacier',
      'lucide',
      'lucide-dark',
      'nord',
      'dracula',
      'catppuccin',
      'catppuccin-latte',
      'rose',
      'sage',
    ]);
  });

  it('clamps sidebar width to its bounds', () => {
    usePrefs.getState().setSidebarWidth(50);
    expect(usePrefs.getState().sidebarWidth).toBe(SIDEBAR_MIN);

    usePrefs.getState().setSidebarWidth(9999);
    expect(usePrefs.getState().sidebarWidth).toBe(SIDEBAR_MAX);
  });

  it('clamps reading font size to the 8–72pt range', () => {
    usePrefs.getState().setReadingFontSize(0);
    expect(usePrefs.getState().readingFontSize).toBe(FONT_SIZE_MIN);

    usePrefs.getState().setReadingFontSize(200);
    expect(usePrefs.getState().readingFontSize).toBe(FONT_SIZE_MAX);
  });

  it('accepts values inside the allowed range unchanged', () => {
    usePrefs.getState().setSidebarWidth(320);
    usePrefs.getState().setReadingFontSize(22);

    expect(usePrefs.getState().sidebarWidth).toBe(320);
    expect(usePrefs.getState().readingFontSize).toBe(22);
  });

  it('toggles the context panel', () => {
    usePrefs.getState().setContextPanelOpen(true);
    expect(usePrefs.getState().contextPanelOpen).toBe(true);
  });

  it('toggles the thumbnail rail (feature 25)', () => {
    usePrefs.getState().toggleThumbnails();
    expect(usePrefs.getState().thumbnailsOpen).toBe(false);

    usePrefs.getState().toggleThumbnails();
    expect(usePrefs.getState().thumbnailsOpen).toBe(true);
  });

  it('clamps thumbnail width so the rail cannot be collapsed to nothing', () => {
    usePrefs.getState().setThumbnailWidth(10);
    expect(usePrefs.getState().thumbnailWidth).toBe(THUMBNAIL_WIDTH_MIN);

    usePrefs.getState().setThumbnailWidth(9999);
    expect(usePrefs.getState().thumbnailWidth).toBe(THUMBNAIL_WIDTH_MAX);
  });

  it('defaults the page tint to auto', () => {
    expect(usePrefs.getState().pageTint).toBe('auto');
  });

  it('stores an explicit page tint', () => {
    usePrefs.getState().setPageTint('none');
    expect(usePrefs.getState().pageTint).toBe('none');

    usePrefs.getState().setPageTint('sepia');
    expect(usePrefs.getState().pageTint).toBe('sepia');
  });

  it('normalises an illegal page tint rather than storing it', () => {
    // Persisted state is not type-checked; an unknown value reaching
    // `TINT_CLASS[tint]` would put the string "undefined" in a class attribute.
    usePrefs.getState().setPageTint('chartreuse' as never);
    expect(usePrefs.getState().pageTint).toBe('auto');
  });

  it('keeps the thumbnail width independent of the library sidebar', () => {
    // They share a clamping idea but not a range: a 480px library sidebar is
    // fine, a 480px thumbnail rail is not.
    usePrefs.getState().setSidebarWidth(SIDEBAR_MAX);
    expect(usePrefs.getState().thumbnailWidth).toBe(184);
  });
});

describe('applyThemeToDocument', () => {
  it('mirrors the density onto the html element', () => {
    applyThemeToDocument('compact');

    expect(document.documentElement.dataset.density).toBe('compact');
  });

  it('leaves the theme to the store that owns it', () => {
    // `data-theme` is written by the appearance store and nowhere else. Two
    // writers of one attribute is how a theme ends up stuck on the last one
    // picked, so this function must not touch it.
    applyThemeToDocument('spacious');

    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(document.documentElement.dataset.density).toBe('spacious');
  });
});

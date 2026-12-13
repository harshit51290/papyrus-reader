/**
 * The reader's window and its words.
 *
 * Pure logic, driven directly: no DOM, no React, no IPC. Every expected value
 * here is derived from the requirement rather than from a run of the code.
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_READING_FONT,
  DEFAULT_TRANSITION_DURATION_MS,
  DIM_BACKGROUND_MAX,
  LINE_HEIGHT_MAX,
  RECENT_LIMIT,
  acceptDroppedFile,
  capRecents,
  clampTypography,
  clampTransitionDuration,
  defaultSearchOptions,
  defaultTransition,
  defaultTypography,
  describeRecency,
  edgeJumpPage,
  effectiveDevicePixelRatioCap,
  memoryModePageBudget,
  orderRecents,
  parseSearchScope,
  parseTransitionKind,
  pointerCursor,
  pointerToolHint,
  pointerToolLabel,
  qualityDevicePixelRatioCap,
  recentCommandId,
  recentFileLabel,
  searchOptionsPayload,
  searchScopeLabel,
  transitionDirectionLabel,
  transitionKindLabel,
  transitionStyle,
  typographyCustomProperties,
  typographyDataAttributes,
  windowModeForcesSinglePage,
  windowModeHidesChrome,
  windowModeLabel,
  windowModeLocksUi,
  type RecentFile,
} from '@/lib/readerWindow';

// ── Page transitions ────────────────────────────────────────────────────

describe('the page transition', () => {
  it('does not animate when the reader has chosen no transition', () => {
    const style = transitionStyle(defaultTransition(), false);

    expect(style.animated).toBe(false);
    expect(style.customProperties).toEqual({});
  });

  it('does not animate under reduced motion', () => {
    // Not "animates faster": a page turn is motion, and motion is the thing
    // the reader asked not to see.
    const style = transitionStyle({ kind: 'fade', durationMs: 400, direction: 'forward' }, true);

    expect(style.animated).toBe(false);
    expect(style.durationMs).toBe(0);
    expect(style.customProperties).toEqual({});
  });

  it('animates a fade and says how long it runs', () => {
    const style = transitionStyle({ kind: 'fade', durationMs: 400, direction: 'forward' }, false);

    expect(style.animated).toBe(true);
    expect(style.durationMs).toBe(400);
    expect(style.customProperties['--reader-transition-duration']).toBe('400ms');
  });

  it('runs the same animation in either direction', () => {
    const forward = transitionStyle(
      { kind: 'slide', durationMs: 200, direction: 'forward' },
      false,
    );
    const backward = transitionStyle(
      { kind: 'slide', durationMs: 200, direction: 'backward' },
      false,
    );

    expect(forward.customProperties['--reader-transition-direction']).toBe('1');
    expect(backward.customProperties['--reader-transition-direction']).toBe('-1');
  });

  it('clamps a duration into the range the reader may choose', () => {
    expect(clampTransitionDuration(-500)).toBe(0);
    expect(clampTransitionDuration(999_999)).toBe(2000);
    expect(clampTransitionDuration(Number.NaN)).toBe(DEFAULT_TRANSITION_DURATION_MS);
  });

  it('names every kind and direction', () => {
    expect(transitionKindLabel('none')).toBe('None');
    expect(transitionKindLabel('flip')).toBe('3D flip');
    expect(transitionDirectionLabel('backward')).toBe('Backwards');
  });

  it('reads a kind off a form control, and falls back for anything else', () => {
    expect(parseTransitionKind('slide')).toBe('slide');
    expect(parseTransitionKind('curtain')).toBe('none');
  });
});

// ── Typography ──────────────────────────────────────────────────────────

describe('the reading typography', () => {
  it('starts with the document unchanged', () => {
    const typography = defaultTypography();

    expect(typography.lineHeight).toBe(1);
    expect(typography.letterSpacing).toBe(0);
    expect(typography.wordSpacing).toBe(0);
    expect(typography.paragraphSpacing).toBe(0);
    expect(typography.dimBackground).toBe(0);
    expect(typography.fontFamily).toBe(DEFAULT_READING_FONT);
  });

  it('gives every field a value, so a missing setting is the default', () => {
    // The record has no optional fields: a slider reading `undefined` is a
    // slider reading NaN.
    const typography = defaultTypography();

    for (const value of Object.values(typography)) {
      expect(value).not.toBeUndefined();
      expect(value).not.toBeNull();
    }
  });

  it('clamps every number into the range the reader may choose', () => {
    const clamped = clampTypography({
      lineHeight: 99,
      letterSpacing: -5,
      wordSpacing: 99,
      paragraphSpacing: -1,
      fontFamily: DEFAULT_READING_FONT,
      dimBackground: 4,
    });

    expect(clamped.lineHeight).toBe(LINE_HEIGHT_MAX);
    expect(clamped.letterSpacing).toBe(-0.02);
    expect(clamped.wordSpacing).toBe(0.5);
    expect(clamped.paragraphSpacing).toBe(0);
    expect(clamped.dimBackground).toBe(DIM_BACKGROUND_MAX);
  });

  it('falls back to the default face for a font that is not one of ours', () => {
    const clamped = clampTypography({
      ...defaultTypography(),
      fontFamily: 'comic-sans',
    });

    expect(clamped.fontFamily).toBe(DEFAULT_READING_FONT);
  });

  it('publishes the numbers as custom properties, with their units', () => {
    const properties = typographyCustomProperties({
      lineHeight: 1.4,
      letterSpacing: 0.06,
      wordSpacing: 0.16,
      paragraphSpacing: 0.5,
      fontFamily: DEFAULT_READING_FONT,
      dimBackground: 0.4,
    });

    expect(properties['--reader-line-height']).toBe('1.4');
    expect(properties['--reader-letter-spacing']).toBe('0.06em');
    expect(properties['--reader-word-spacing']).toBe('0.16em');
    expect(properties['--reader-paragraph-spacing']).toBe('0.5em');
    expect(properties['--reader-dim']).toBe('0.4');
  });

  it('mixes the surface towards black in proportion to the dim', () => {
    const properties = typographyCustomProperties({
      ...defaultTypography(),
      dimBackground: 0.4,
    });

    // 40% black means 60% of the theme's own background.
    expect(properties['--reader-dim-bg']).toBe('60%');
  });

  it('leaves the document’s own fonts alone until the reader picks a face', () => {
    // PDF.js writes every run's font inline, so replacing it moves the
    // selection off the glyphs. That has to be the reader's choice.
    expect(typographyCustomProperties(defaultTypography())['--reader-font-family']).toBeUndefined();
    expect(typographyDataAttributes(defaultTypography())).toEqual({});

    const chosen = { ...defaultTypography(), fontFamily: 'mono' as const };
    expect(typographyCustomProperties(chosen)['--reader-font-family']).toBeTruthy();
    expect(typographyDataAttributes(chosen)).toEqual({ 'data-reader-font': 'mono' });
  });
});

// ── Pointer tools ───────────────────────────────────────────────────────

describe('the pointer tools', () => {
  it('shows a different cursor for each tool', () => {
    expect(pointerCursor('select')).toBe('text');
    expect(pointerCursor('pan')).toBe('grab');
    expect(pointerCursor('marquee')).toBe('zoom-in');
  });

  it('says that the marquee magnifies rather than zooming the document', () => {
    expect(pointerToolLabel('marquee')).toBe('Marquee zoom');
    expect(pointerToolHint('marquee')).toMatch(/does not zoom/i);
  });
});

// ── The window modes ────────────────────────────────────────────────────

describe('the window modes', () => {
  it('hides the chrome in every mode but the normal one', () => {
    expect(windowModeHidesChrome('normal')).toBe(false);
    expect(windowModeHidesChrome('fullscreen')).toBe(true);
    expect(windowModeHidesChrome('presentation')).toBe(true);
    expect(windowModeHidesChrome('kiosk')).toBe(true);
  });

  it('shows one page at a time when presenting or on a display', () => {
    expect(windowModeForcesSinglePage('normal')).toBe(false);
    expect(windowModeForcesSinglePage('fullscreen')).toBe(false);
    expect(windowModeForcesSinglePage('presentation')).toBe(true);
    expect(windowModeForcesSinglePage('kiosk')).toBe(true);
  });

  it('locks the interface only in kiosk mode', () => {
    expect(windowModeLocksUi('normal')).toBe(false);
    expect(windowModeLocksUi('fullscreen')).toBe(false);
    expect(windowModeLocksUi('presentation')).toBe(false);
    expect(windowModeLocksUi('kiosk')).toBe(true);
  });

  it('names every mode', () => {
    expect(windowModeLabel('kiosk')).toBe('Kiosk');
  });
});

// ── Quality and memory ──────────────────────────────────────────────────

describe('the render quality', () => {
  it('is a device-pixel-ratio cap, and the caps differ', () => {
    expect(qualityDevicePixelRatioCap('draft')).toBe(1);
    expect(qualityDevicePixelRatioCap('balanced')).toBe(1.5);
    expect(qualityDevicePixelRatioCap('high')).toBe(2);
  });

  it('lets the memory mode lower the cap but never raise it', () => {
    expect(effectiveDevicePixelRatioCap('high', 'reduced')).toBe(1);
    expect(effectiveDevicePixelRatioCap('draft', 'reduced')).toBe(1);
    expect(effectiveDevicePixelRatioCap('high', 'off')).toBe(2);
    expect(effectiveDevicePixelRatioCap('draft', 'off')).toBe(1);
  });

  it('keeps fewer pages rendered in the memory mode', () => {
    expect(memoryModePageBudget('reduced')).toBe(3);
    expect(Number.isFinite(memoryModePageBudget('off'))).toBe(false);
  });
});

// ── The recent list ─────────────────────────────────────────────────────

function recent(path: string, title: string, openedAt = '2026-01-01T00:00:00Z'): RecentFile {
  return { path, title, opened_at: openedAt };
}

describe('the recent list', () => {
  it('keeps one row per document, newest first', () => {
    const ordered = orderRecents([
      recent('/a.pdf', 'A'),
      recent('/b.pdf', 'B'),
      recent('/a.pdf', 'A again'),
    ]);

    expect(ordered.map((file) => file.path)).toEqual(['/a.pdf', '/b.pdf']);
  });

  it('caps the list', () => {
    const files = Array.from({ length: 50 }, (_, index) =>
      recent(`/book-${index}.pdf`, `Book ${index}`),
    );

    const capped = capRecents(files);

    expect(capped.length).toBe(RECENT_LIMIT);
    expect(capped[0].path).toBe('/book-0.pdf');
  });

  it('labels a file by its title, and by its name when it has none', () => {
    expect(recentFileLabel(recent('/books/dune.pdf', 'Dune'))).toBe('Dune');
    expect(recentFileLabel(recent('/books/dune.pdf', '   '))).toBe('dune.pdf');
  });

  it('gives every file a stable command id', () => {
    expect(recentCommandId(recent('/books/dune.pdf', 'Dune'))).toBe('recent:/books/dune.pdf');
  });

  it('says how long ago a document was opened', () => {
    const now = new Date('2026-01-01T12:00:00Z');

    expect(describeRecency('2026-01-01T11:59:30Z', now)).toBe('just now');
    expect(describeRecency('2026-01-01T11:55:00Z', now)).toBe('5 minutes ago');
    expect(describeRecency('2026-01-01T09:00:00Z', now)).toBe('3 hours ago');
    expect(describeRecency('2025-12-30T12:00:00Z', now)).toBe('2 days ago');
  });

  it('does not say "1 minutes" or "1 hours"', () => {
    const now = new Date('2026-01-01T12:00:00Z');

    expect(describeRecency('2026-01-01T11:59:00Z', now)).toBe('1 minute ago');
    expect(describeRecency('2026-01-01T11:00:00Z', now)).toBe('1 hour ago');
  });
});

// ── The drop target ─────────────────────────────────────────────────────

describe('the drop target', () => {
  it('accepts a PDF', () => {
    const outcome = acceptDroppedFile([{ name: 'Dune.pdf', type: 'application/pdf' }]);

    expect(outcome).toEqual({ kind: 'accepted', name: 'Dune.pdf' });
  });

  it('accepts a PDF whose name says so, whatever the browser reported', () => {
    const outcome = acceptDroppedFile([{ name: 'Dune.PDF', type: '' }]);

    expect(outcome.kind).toBe('accepted');
  });

  it('refuses anything that is not a PDF, and says what was wrong', () => {
    const outcome = acceptDroppedFile([{ name: 'notes.txt', type: 'text/plain' }]);

    expect(outcome.kind).toBe('refused');
    if (outcome.kind !== 'refused') throw new Error('unreachable');
    expect(outcome.reason).toContain('notes.txt');
    expect(outcome.reason).toContain('not a PDF');
  });

  it('refuses a drop of nothing at all', () => {
    const outcome = acceptDroppedFile([]);

    expect(outcome.kind).toBe('refused');
  });

  it('refuses more than one file', () => {
    const outcome = acceptDroppedFile([
      { name: 'one.pdf', type: 'application/pdf' },
      { name: 'two.pdf', type: 'application/pdf' },
    ]);

    expect(outcome.kind).toBe('refused');
  });
});

// ── The search options ──────────────────────────────────────────────────

describe('the search options', () => {
  it('starts off, searching the whole document', () => {
    const options = defaultSearchOptions();

    expect(options.caseSensitive).toBe(false);
    expect(options.wholeWord).toBe(false);
    expect(options.regex).toBe(false);
    expect(options.scope).toBe('document');
  });

  it('turns the page scope into the page the reader is on', () => {
    const payload = searchOptionsPayload({ ...defaultSearchOptions(), scope: 'page' }, 12);

    expect(payload.page).toBe(12);
  });

  it('searches the whole document when the scope is not the page', () => {
    const payload = searchOptionsPayload(defaultSearchOptions(), 12);

    expect(payload.page).toBeNull();
  });

  it('names every scope', () => {
    expect(searchScopeLabel('page')).toBe('This page');
    expect(searchScopeLabel('library')).toBe('The whole library');
  });

  it('reads a scope off a form control, and falls back for anything else', () => {
    expect(parseSearchScope('page')).toBe('page');
    expect(parseSearchScope('the-whole-library')).toBe('document');
  });
});

// ── The ends of the document ────────────────────────────────────────────

describe('jumping to the ends of the document', () => {
  it('goes to the first page and to the last page', () => {
    expect(edgeJumpPage('top', 412)).toBe(1);
    expect(edgeJumpPage('bottom', 412)).toBe(412);
  });

  it('lands on page one when the length is not known yet', () => {
    expect(edgeJumpPage('bottom', 0)).toBe(1);
  });
});

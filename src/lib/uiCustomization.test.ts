/**
 * Tests for the model-free UI customization helpers (features 888, 930, 931,
 * 938 and 940).
 *
 * The timer and the clamps are the ones that fail quietly: a countdown that
 * reads `-1:00`, a favorite shelf that silently keeps a duplicate, or an HUD
 * whose opacity is `NaN` are all easy to ship unnoticed.
 */

import { describe, expect, it } from 'vitest';
import {
  clampHud,
  CORNER_RADIUS_PX,
  CORNER_STYLES,
  cornerStyleLabel,
  DEFAULT_HUD,
  favoritesForDocument,
  hudStyle,
  MAX_FAVORITES,
  parseCornerStyle,
  parseFavorite,
  presentationTimer,
  timerLabel,
  upsertFavorite,
  breadcrumbLabel,
  breadcrumbTrail,
  type Favorite,
} from '@/lib/uiCustomization';

const favorite = (id: string, documentId: string, page: number): Favorite => ({
  id,
  documentId,
  title: `Page ${page}`,
  page,
});

describe('rounded corners (feature 888)', () => {
  it('offers three increasing radii', () => {
    expect(CORNER_STYLES).toEqual(['sharp', 'soft', 'round']);
    expect(CORNER_RADIUS_PX.sharp).toBe(0);
    expect(CORNER_RADIUS_PX.soft).toBeLessThan(CORNER_RADIUS_PX.round);
    expect(cornerStyleLabel('round')).toContain('Round');
  });

  it('falls back on corrupt persisted values', () => {
    expect(parseCornerStyle('round')).toBe('round');
    expect(parseCornerStyle('square')).toBe('soft');
    expect(parseCornerStyle(null)).toBe('soft');
  });
});

describe('favorites shelf (feature 930)', () => {
  it('validates a favorite and refuses broken ones', () => {
    expect(parseFavorite(favorite('f1', 'doc-1', 4))).toEqual(favorite('f1', 'doc-1', 4));
    expect(parseFavorite({ ...favorite('f1', 'doc-1', 4), page: 0 })).toBeNull();
    expect(parseFavorite({ id: '', documentId: 'doc', title: 'T', page: 1 })).toBeNull();
  });

  it('moves a favorite instead of duplicating a document', () => {
    const list = upsertFavorite(
      [favorite('a', 'doc-1', 2), favorite('b', 'doc-2', 3)],
      favorite('c', 'doc-1', 7),
    );
    expect(list).toHaveLength(2);
    expect(favoritesForDocument(list, 'doc-1')).toEqual([favorite('c', 'doc-1', 7)]);
  });

  it('keeps only the newest favorites', () => {
    let list: Favorite[] = [];
    for (let index = 0; index < MAX_FAVORITES + 5; index += 1) {
      list = upsertFavorite(list, favorite(`f${index}`, `doc-${index}`, 1));
    }
    expect(list).toHaveLength(MAX_FAVORITES);
    expect(list[0].id).toBe('f5');
  });
});

describe('breadcrumb navigation (feature 931)', () => {
  it('builds a trail from the path plus the current page', () => {
    const trail = breadcrumbTrail(['Part I', 'Chapter 2'], 'The sea', 14);
    expect(trail.map((crumb) => crumb.label)).toEqual(['Part I', 'Chapter 2', 'The sea']);
    expect(trail[0].page).toBe(1);
    expect(trail[2].page).toBe(14);
  });

  it('drops blank sections and renders one readable line', () => {
    const trail = breadcrumbTrail(['', '  ', 'Chapter'], 'Page', 1);
    expect(breadcrumbLabel(trail)).toBe('Chapter › Page');
  });

  it('still names the current page with no sections', () => {
    expect(breadcrumbLabel(breadcrumbTrail([], 'Untitled', 1))).toBe('Untitled');
  });
});

describe('presentation timer (feature 938)', () => {
  it('counts down and finishes exactly at zero', () => {
    expect(presentationTimer(1000, 5000, 3000)).toEqual({ remainingMs: 3000, finished: false });
    expect(presentationTimer(1000, 5000, 6000)).toEqual({ remainingMs: 0, finished: true });
    expect(presentationTimer(1000, 5000, 9000)).toEqual({ remainingMs: 0, finished: true });
  });

  it('is finished when the duration is invalid', () => {
    expect(presentationTimer(0, 0, 1).finished).toBe(true);
    expect(presentationTimer(Number.NaN, 1000, 1).finished).toBe(true);
  });

  it('formats minutes and padded seconds', () => {
    expect(timerLabel(0)).toBe('0:00');
    expect(timerLabel(65_000)).toBe('1:05');
    expect(timerLabel(600_000)).toBe('10:00');
    expect(timerLabel(-1)).toBe('0:00');
  });
});

describe('HUD customization (feature 940)', () => {
  it('starts from usable defaults', () => {
    expect(clampHud()).toEqual(DEFAULT_HUD);
    expect(hudStyle(DEFAULT_HUD)).toEqual({ opacity: 0.9, fontSize: '100%' });
  });

  it('clamps opacity and scale into a visible range', () => {
    expect(clampHud({ opacity: 5, scale: 0 })).toEqual({ opacity: 1, scale: 0.7 });
    expect(clampHud({ opacity: -1, scale: 9 })).toEqual({ opacity: 0.2, scale: 1.6 });
  });

  it('refuses non-finite values', () => {
    expect(clampHud({ opacity: Number.NaN, scale: Number.NaN })).toEqual(DEFAULT_HUD);
    expect(hudStyle({ opacity: 0.5, scale: 1.25 })).toEqual({ opacity: 0.5, fontSize: '125%' });
  });
});

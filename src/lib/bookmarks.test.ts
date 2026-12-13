import { describe, expect, it } from 'vitest';
import {
  BOOKMARK_KINDS,
  BOOKMARK_FOLDER_COLORS,
  DEFAULT_BOOKMARK_COLOR,
  displayTitle,
  folderColorName,
  isBookmarkColor,
  isBookmarkKind,
  isListed,
  LISTED_BOOKMARK_KINDS,
  matchesQuery,
  normalizeBookmarkColor,
  pageCountsToMap,
  quickBookmarkTitle,
} from '@/lib/bookmarks';

describe('bookmark kinds', () => {
  it('knows exactly the three kinds the backend stores', () => {
    expect([...BOOKMARK_KINDS]).toEqual(['named', 'quick', 'auto']);
  });

  it('recognises a real kind', () => {
    expect(isBookmarkKind('named')).toBe(true);
    expect(isBookmarkKind('quick')).toBe(true);
    expect(isBookmarkKind('auto')).toBe(true);
  });

  it('rejects a kind it does not know', () => {
    // An unknown kind must not pass as a default: the panel filters on it, and a
    // silent fall-through would show an `auto` row the reader never made.
    expect(isBookmarkKind('folder')).toBe(false);
    expect(isBookmarkKind('')).toBe(false);
    expect(isBookmarkKind(null)).toBe(false);
    expect(isBookmarkKind(7)).toBe(false);
  });

  it('hides the app bookmark from the listing', () => {
    // Feature 515: the position the app keeps is bookkeeping, not somewhere the
    // reader chose to keep something. Listing it would be a nameless row that
    // moves by itself.
    expect(LISTED_BOOKMARK_KINDS).not.toContain('auto');
    expect(isListed({ kind: 'auto' })).toBe(false);
    expect(isListed({ kind: 'named' })).toBe(true);
    expect(isListed({ kind: 'quick' })).toBe(true);
  });
});

describe('bookmark colours', () => {
  it('accepts the three hex lengths', () => {
    expect(isBookmarkColor('#fff')).toBe(true);
    expect(isBookmarkColor('#facc15')).toBe(true);
    expect(isBookmarkColor('#facc15aa')).toBe(true);
  });

  it('rejects anything that is not hex', () => {
    // The colour reaches the DOM as a CSS custom property, so this is a
    // correctness check rather than tidiness: without it, a stored
    // `#fff; background: url(...)` would be obeyed by the renderer.
    expect(isBookmarkColor('red')).toBe(false);
    expect(isBookmarkColor('rgb(1,2,3)')).toBe(false);
    expect(isBookmarkColor('#ff')).toBe(false);
    expect(isBookmarkColor('#gggggg')).toBe(false);
    expect(isBookmarkColor('facc15')).toBe(false);
  });

  it('falls back to the default rather than rejecting', () => {
    // A colour is never important enough to lose a bookmark over: the reader
    // keeps their note and gets the default.
    expect(normalizeBookmarkColor('#FACC15')).toBe('#facc15');
    expect(normalizeBookmarkColor('nonsense')).toBe(DEFAULT_BOOKMARK_COLOR);
    expect(normalizeBookmarkColor(undefined)).toBe(DEFAULT_BOOKMARK_COLOR);
  });

  it('names every folder colour it offers', () => {
    for (const preset of BOOKMARK_FOLDER_COLORS) {
      expect(folderColorName(preset.value)).toBe(preset.name);
    }
    expect(folderColorName('#123456')).toBe('#123456');
  });

  it('offers only legal colours', () => {
    for (const preset of BOOKMARK_FOLDER_COLORS) {
      expect(isBookmarkColor(preset.value)).toBe(true);
    }
  });
});

describe('quickBookmarkTitle', () => {
  it('names the page it was made on', () => {
    expect(quickBookmarkTitle(42)).toBe('Page 42');
  });
});

describe('displayTitle', () => {
  it('shows the reader’s title', () => {
    expect(displayTitle({ title: 'the good bit', page_number: 12 })).toBe('the good bit');
  });

  it('falls back to the page when the title is blank', () => {
    // A reader who cleared a title must not end up with a nameless row.
    expect(displayTitle({ title: '', page_number: 7 })).toBe('Page 7');
    expect(displayTitle({ title: '   ', page_number: 7 })).toBe('Page 7');
  });
});

describe('matchesQuery', () => {
  const bookmark = { title: 'Chapter three', note: 'the part about Smith', page_number: 42 };

  it('matches everything on an empty query', () => {
    expect(matchesQuery(bookmark, '')).toBe(true);
    expect(matchesQuery(bookmark, '   ')).toBe(true);
  });

  it('matches on the title', () => {
    expect(matchesQuery(bookmark, 'chapter')).toBe(true);
  });

  it('matches on the note', () => {
    expect(matchesQuery(bookmark, 'smith')).toBe(true);
  });

  it('matches a page number the reader typed', () => {
    // Offering this is not a special case — a reader typing "42" into a bookmark
    // search means page 42, and a text-only search would find nothing.
    expect(matchesQuery(bookmark, '42')).toBe(true);
  });

  it('does not match what is not there', () => {
    expect(matchesQuery(bookmark, 'zzz')).toBe(false);
  });

  it('is case-insensitive', () => {
    expect(matchesQuery(bookmark, 'CHAPTER')).toBe(true);
    expect(matchesQuery(bookmark, 'Smith')).toBe(true);
  });
});

describe('pageCountsToMap', () => {
  it('turns the sparse IPC record into a map', () => {
    // An absent page means zero, not "unknown" — the backend returns a record
    // keyed only by pages that have marks.
    const map = pageCountsToMap({ 3: 2, 7: 1 });
    expect(map.get(3)).toBe(2);
    expect(map.get(7)).toBe(1);
    expect(map.has(9)).toBe(false);
  });

  it('drops a zero count', () => {
    // A zero in the record would render a marker for a page with nothing on it.
    expect(pageCountsToMap({ 3: 0 }).has(3)).toBe(false);
  });

  it('coerces the string keys IPC delivers', () => {
    const map = pageCountsToMap({ '12': 4 });
    expect(map.get(12)).toBe(4);
  });

  it('survives a non-numeric key', () => {
    expect(pageCountsToMap({ oops: 1 }).size).toBe(0);
  });
});

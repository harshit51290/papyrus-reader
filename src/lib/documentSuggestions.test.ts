/**
 * Tests for deterministic document suggestions (features 695, 697, 722,
 * 745, 746, 747, 748 and 879).
 *
 * A suggestion that loses a heading or splits at the wrong page is worse than
 * no suggestion, so these tests pin the tree shape, the page bounds and the
 * refusals on bad input.
 */

import { describe, expect, it } from 'vitest';
import {
  directionForLocale,
  mindMapFromHeadings,
  mindMapToMarkmap,
  physicalSide,
  SIMPLIFICATION_LEVELS,
  simplificationLevel,
  smartCrop,
  splitSuggestions,
  structureCleanupSuggestions,
  suggestMergeOrder,
  type ChapterStart,
  type InkBox,
  type PageStats,
} from '@/lib/documentSuggestions';

describe('mind map from real headings (feature 695)', () => {
  it('nests children under their parent', () => {
    const map = mindMapFromHeadings([
      { level: 1, text: 'Part I' },
      { level: 2, text: 'Chapter 1' },
      { level: 3, text: 'Intro' },
      { level: 2, text: 'Chapter 2' },
      { level: 1, text: 'Part II' },
    ]);
    expect(map).toHaveLength(2);
    expect(map[0].label).toBe('Part I');
    expect(map[0].children.map((node) => node.label)).toEqual(['Chapter 1', 'Chapter 2']);
    expect(map[0].children[0].children[0].label).toBe('Intro');
    expect(map[1].children).toEqual([]);
  });

  it('drops blank headings and treats a skipped level as a child', () => {
    const map = mindMapFromHeadings([
      { level: 1, text: 'Root' },
      { level: 3, text: '  ' },
      { level: 3, text: 'Deep' },
    ]);
    expect(map[0].children.map((node) => node.label)).toEqual(['Deep']);
  });
});

describe('markmap export (feature 697)', () => {
  it('serializes the tree as nested headings', () => {
    const map = mindMapFromHeadings([
      { level: 1, text: 'Root' },
      { level: 2, text: 'Child' },
    ]);
    expect(mindMapToMarkmap(map)).toBe('# Root\n## Child');
  });

  it('exports nothing for no headings', () => {
    expect(mindMapToMarkmap([])).toBe('');
  });
});

describe('text simplification levels (feature 722)', () => {
  it('tightens limits as the band gets easier', () => {
    expect(simplificationLevel('a1').maxSentenceWords).toBeLessThan(
      simplificationLevel('c2').maxSentenceWords,
    );
    expect(Object.keys(SIMPLIFICATION_LEVELS)).toHaveLength(6);
    expect(simplificationLevel('b1').label).toContain('B1');
  });
});

describe('structure cleanup suggestions (feature 745)', () => {
  const page = (over: Partial<PageStats>): PageStats => ({
    page: 1,
    blank: false,
    duplicateOf: null,
    tinyTextRuns: 0,
    ...over,
  });

  it('names the blank page first and skips other checks on it', () => {
    expect(structureCleanupSuggestions([page({ page: 4, blank: true, tinyTextRuns: 2 })])).toEqual([
      { page: 4, kind: 'blank', detail: 'This page has no visible content.' },
    ]);
  });

  it('reports duplicates and tiny text with their page', () => {
    const suggestions = structureCleanupSuggestions([
      page({ page: 5, duplicateOf: 2, tinyTextRuns: 3 }),
    ]);
    expect(suggestions.map((item) => item.kind)).toEqual(['duplicate', 'tiny_text']);
    expect(suggestions[1].detail).toContain('3');
  });

  it('does not call a page a duplicate of itself', () => {
    expect(structureCleanupSuggestions([page({ duplicateOf: 1 })])).toEqual([]);
  });
});

describe('smart crop suggestions (feature 746)', () => {
  const ink: InkBox = { x: 20, y: 30, width: 100, height: 200 };

  it('adds padding while staying inside the page', () => {
    expect(smartCrop(300, 400, ink, 10)).toEqual({ x: 10, y: 20, width: 120, height: 220 });
    expect(smartCrop(100, 100, { x: 0, y: 0, width: 100, height: 100 }, 50)).toEqual({
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    });
  });

  it('refuses impossible geometry', () => {
    expect(smartCrop(0, 100, ink)).toBeNull();
    expect(smartCrop(100, 100, { ...ink, width: 0 })).toBeNull();
  });
});

describe('split suggestions by chapter (feature 747)', () => {
  const chapters: ChapterStart[] = [
    { title: 'Intro', page: 1 },
    { title: 'Body', page: 11 },
    { title: 'End', page: 21 },
  ];

  it('splits at chapter boundaries', () => {
    expect(splitSuggestions(chapters, 30, 10)).toEqual([
      { fromPage: 1, toPage: 10, title: 'Intro' },
      { fromPage: 11, toPage: 20, title: 'Body' },
      { fromPage: 21, toPage: 30, title: 'End' },
    ]);
  });

  it('further splits an overlong chapter and adds front matter', () => {
    expect(splitSuggestions([{ title: 'Body', page: 5 }], 12, 4)[0]).toEqual({
      fromPage: 1,
      toPage: 4,
      title: 'Front matter',
    });
    expect(splitSuggestions(chapters, 30, 4).length).toBeGreaterThan(3);
  });

  it('refuses an invalid page count or part size', () => {
    expect(splitSuggestions(chapters, 0, 10)).toEqual([]);
    expect(splitSuggestions(chapters, 30, 0)).toEqual([]);
  });
});

describe('merge order suggestions (feature 748)', () => {
  it('sorts numeric parts naturally', () => {
    const docs = [
      { id: 'c', title: 'Part 10', pageCount: 2 },
      { id: 'b', title: 'Part 2', pageCount: 3 },
      { id: 'a', title: 'Part 1', pageCount: 1 },
    ];
    expect(suggestMergeOrder(docs).map((doc) => doc.id)).toEqual(['a', 'b', 'c']);
    expect(docs[0].id).toBe('c'); // the input was not mutated
  });
});

describe('RTL UI layout (feature 879)', () => {
  it('recognises right-to-left locales', () => {
    expect(directionForLocale('ar-SA')).toBe('rtl');
    expect(directionForLocale('he')).toBe('rtl');
    expect(directionForLocale('en-US')).toBe('ltr');
    expect(directionForLocale('fr_FR')).toBe('ltr');
  });

  it('maps logical sides to physical sides', () => {
    expect(physicalSide('ltr', 'start')).toBe('left');
    expect(physicalSide('ltr', 'end')).toBe('right');
    expect(physicalSide('rtl', 'start')).toBe('right');
    expect(physicalSide('rtl', 'end')).toBe('left');
  });
});

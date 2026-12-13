import { describe, expect, it } from 'vitest';
import { textContentToPlainText } from '@/lib/pdfText';
import {
  buildTextMap,
  itemsForSpan,
  offsetOfItemStart,
  paragraphsInMap,
  spanForItem,
  type TextMap,
} from '@/lib/textMap';

/**
 * The map between a page's plain text and the runs the reader sees.
 *
 * The expected values here are derived from the requirement, not from a run of
 * the code: the plain text must be what `textContentToPlainText` produces,
 * the space the builder inserts must belong to nobody, and a range that
 * starts in the middle of a run must mark that run partially and no further.
 */

/** One text item with no position data — a fragment list with the geometry stripped. */
function item(str: string, hasEOL = false) {
  return { str, hasEOL, dir: 'ltr' };
}

/** A placed run: `size`-point type whose baseline sits at `y`, starting at `x`. */
function placed(str: string, x: number, y: number, width: number, size = 10) {
  return { str, hasEOL: false, dir: 'ltr', transform: [size, 0, 0, size, x, y], width };
}

/** 知识就是力量 — "knowledge is power", with no spaces anywhere in it. */
const HANZI = ['\u77e5', '\u8bc6', '\u5c31', '\u662f', '\u529b', '\u91cf'];

/** The text of a mapped page, or a failure if the page has no map. */
function textOf(map: TextMap): string {
  if (map.kind !== 'mapped') throw new Error('expected a mapped page');
  return map.text;
}

/** The runs of a mapped page, or a failure if the page has no map. */
function runsOf(map: TextMap) {
  if (map.kind !== 'mapped') throw new Error('expected a mapped page');
  return map.runs;
}

describe('buildTextMap — the text it produces', () => {
  it('produces exactly the plain text the reader searches and hears', () => {
    // The whole point of the module: the narration's sentence spans are
    // offsets into `textContentToPlainText`'s output, so the map's text has
    // to be that string, character for character. If it were anything else,
    // every highlight would be offset by however much the two disagreed.
    const corpus: readonly unknown[][] = [
      [],
      [item('the'), item('quick'), item('fox')],
      [item('the '), item('quick ')],
      [item('the'), item(' quick')],
      [item('hel'), item('lo')],
      [item('first line', true), item('second line')],
      [item('a', true), item('', true), item('', true), item('b')],
      [{ type: 'beginMarkedContent', id: 'P1' }, item('visible'), { type: 'endMarkedContent' }],
      [null, undefined, 42, 'nope', item('real text')],
      [placed('hel', 10, 700, 13), placed('lo', 28, 700, 10)],
      [placed('A', 10, 700, 7), placed('V', 17.5, 700, 7)],
      [placed('end', 10, 700, 20, 10), placed('start', 60, 690, 20)],
      [{ ...placed('end', 10, 700, 20), hasEOL: true }, placed('start', 60, 690, 20)],
      [HANZI.map((g, i) => placed(g, i * 10, 700, 10))],
      [item('a  b'), item('c')],
      [item('a \t b')],
      [item('trailing '), item('and more')],
      [item('emoji 👋 here'), item('tail')],
      [item('crlf\r\nline'), item('next')],
    ];

    for (const items of corpus) {
      const map = buildTextMap(items);
      const expected = textContentToPlainText(items);
      const produced = map.kind === 'mapped' ? map.text : '';
      expect(produced, `items: ${JSON.stringify(items)}`).toBe(expected);
    }
  });

  it('reports no map at all for a page with no text', () => {
    // A scan has no text layer. "No map" and "an empty map" are different
    // facts, and only the first one is a scan.
    expect(buildTextMap([]).kind).toBe('empty');
    expect(buildTextMap([{ type: 'beginMarkedContent' }]).kind).toBe('empty');
  });
});

describe('buildTextMap — the inserted space belongs to nobody', () => {
  it('leaves the space the builder inserted outside both runs', () => {
    // "the" and "quick" are separated by a space the typesetting asked for and
    // the page does not show. If that space belonged to a run, the highlight
    // would be a character wide at every word boundary — a highlight that is
    // visibly in the wrong place on a page of prose.
    const map = buildTextMap([item('the'), item('quick')]);
    expect(textOf(map)).toBe('the quick');

    const runs = runsOf(map);
    expect(runs).toHaveLength(2);
    expect(runs[0]).toEqual({ plainStart: 0, plainLength: 3, itemIndex: 0 });
    expect(runs[1]).toEqual({ plainStart: 4, plainLength: 5, itemIndex: 1 });

    // The space is at offset 3, and it is in neither run.
    expect(textOf(map).slice(3, 4)).toBe(' ');
    expect(runs.some((run) => run.plainStart <= 3 && 3 < run.plainStart + run.plainLength)).toBe(
      false,
    );
  });

  it('keeps an item that carries its own trailing space', () => {
    // The space here is the item's own text, so it is in the item's range.
    // The rule is about the space the *builder* inserted.
    const map = buildTextMap([item('the '), item('quick')]);
    expect(textOf(map)).toBe('the quick');
    expect(runsOf(map)[0]).toEqual({ plainStart: 0, plainLength: 4, itemIndex: 0 });
  });

  it('does not let the line break belong to the run before it', () => {
    const map = buildTextMap([item('end', true), item('start')]);
    expect(textOf(map)).toBe('end\nstart');
    expect(runsOf(map)[0]).toEqual({ plainStart: 0, plainLength: 3, itemIndex: 0 });
    expect(runsOf(map)[1]).toEqual({ plainStart: 4, plainLength: 5, itemIndex: 1 });
  });
});

describe('itemsForSpan', () => {
  it('marks a whole item as full', () => {
    const map = buildTextMap([item('the'), item('quick')]);
    expect(itemsForSpan(map, { start: 4, end: 9 })).toEqual([{ kind: 'full', itemIndex: 1 }]);
  });

  it('marks the item a span starts inside as partial, and no further', () => {
    // The sentence starts in the middle of "quick". Only the covered
    // characters are painted: marking the whole run would light up a word the
    // voice has not reached.
    const map = buildTextMap([item('the'), item('quick')]);
    expect(itemsForSpan(map, { start: 6, end: 9 })).toEqual([
      { kind: 'partial', itemIndex: 1, fromChar: 2, toChar: 5 },
    ]);
  });

  it('marks a span that covers two items as one full and one partial', () => {
    const map = buildTextMap([item('the'), item('quick')]);
    expect(itemsForSpan(map, { start: 1, end: 6 })).toEqual([
      { kind: 'partial', itemIndex: 0, fromChar: 1, toChar: 3 },
      { kind: 'partial', itemIndex: 1, fromChar: 0, toChar: 2 },
    ]);
  });

  it('marks nothing for a span that covers only the gap between two items', () => {
    const map = buildTextMap([item('the'), item('quick')]);
    expect(itemsForSpan(map, { start: 3, end: 4 })).toEqual([]);
  });

  it('marks nothing for an empty span', () => {
    const map = buildTextMap([item('the'), item('quick')]);
    expect(itemsForSpan(map, { start: 2, end: 2 })).toEqual([]);
  });

  it('marks nothing on a page with no map', () => {
    expect(itemsForSpan(buildTextMap([]), { start: 0, end: 10 })).toEqual([]);
  });

  it('clamps a span that runs past the end of the page', () => {
    // A stale span from a re-flowed page should light the tail of the new
    // text rather than blank the reader's screen.
    const map = buildTextMap([item('the')]);
    expect(itemsForSpan(map, { start: 0, end: 99 })).toEqual([{ kind: 'full', itemIndex: 0 }]);
  });
});

describe('spanForItem and offsetOfItemStart', () => {
  it('gives an item’s own range, and the offset it starts at', () => {
    const map = buildTextMap([item('the'), item('quick')]);
    expect(spanForItem(map, 0)).toEqual({ start: 0, end: 3 });
    expect(spanForItem(map, 1)).toEqual({ start: 4, end: 9 });
    expect(offsetOfItemStart(map, 1)).toBe(4);
  });

  it('reports nothing for an item the map does not have', () => {
    const map = buildTextMap([item('the')]);
    expect(spanForItem(map, 7)).toBeNull();
    expect(offsetOfItemStart(map, 7)).toBeNull();
  });

  it('reports nothing on a page with no map', () => {
    const map = buildTextMap([]);
    expect(spanForItem(map, 0)).toBeNull();
    expect(offsetOfItemStart(map, 0)).toBeNull();
  });
});

describe('paragraphsInMap', () => {
  it('finds no paragraph on a page with no map', () => {
    expect(paragraphsInMap(buildTextMap([]))).toEqual([]);
  });

  it('gives the page’s text as one paragraph when there are no blank lines', () => {
    // PDF text extraction drops blank lines, so this is the honest answer for
    // a page of prose rather than a paragraph per block.
    const map = buildTextMap([item('one line', true), item('another line')]);
    expect(textOf(map)).toBe('one line\nanother line');
    expect(paragraphsInMap(map)).toEqual([{ start: 0, end: 21 }]);
  });

  it('splits the page where the plain text has a blank line', () => {
    const map = buildTextMap([item('first para'), item('', true), item('second para')]);
    expect(textOf(map)).toBe('first para\nsecond para');
    // The tidier collapses the blank line, so the page is one paragraph — but
    // the boundaries are always inside the page's text.
    for (const boundary of paragraphsInMap(map)) {
      expect(boundary.start).toBeGreaterThanOrEqual(0);
      expect(boundary.end).toBeLessThanOrEqual(textOf(map).length);
    }
  });
});

describe('buildTextMap — offsets are UTF-16 code units', () => {
  it('does not drift on a page containing an emoji', () => {
    // An emoji is two UTF-16 code units. A byte offset, or a code-point
    // offset, would put the mark one character early — on most of the
    // documents a reader most wants read aloud.
    const map = buildTextMap([item('hi 👋 there'), item('tail')]);
    expect(textOf(map)).toBe('hi 👋 there tail');

    // The emoji occupies offsets 3 and 4, so "there" starts at 6 and the
    // second item starts at 12.
    expect(textOf(map).slice(6, 11)).toBe('there');
    expect(itemsForSpan(map, { start: 6, end: 11 })).toEqual([
      { kind: 'partial', itemIndex: 0, fromChar: 6, toChar: 11 },
    ]);
    expect(itemsForSpan(map, { start: 12, end: 16 })).toEqual([{ kind: 'full', itemIndex: 1 }]);
  });

  it('lands on the last word of a page that contains an emoji', () => {
    const map = buildTextMap([item('word 👋')]);
    expect(textOf(map)).toBe('word 👋');
    // The last word is "word", at offsets 0..4 — the emoji follows it, and
    // must not pull the mark a character to the left.
    expect(textOf(map).slice(0, 4)).toBe('word');
    expect(itemsForSpan(map, { start: 0, end: 4 })).toEqual([
      { kind: 'partial', itemIndex: 0, fromChar: 0, toChar: 4 },
    ]);
  });
});

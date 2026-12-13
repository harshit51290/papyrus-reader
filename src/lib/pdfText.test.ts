import { describe, expect, it } from 'vitest';
import {
  buildQuotedCitation,
  formatCitation,
  lookupTerm,
  textContentToPlainText,
  tidyWhitespace,
  truncate,
  wordCount,
} from '@/lib/pdfText';

/**
 * The interesting cases here are the ones a PDF actually produces: fragments
 * split mid-word, fragments that already carry their own trailing space, and
 * runs of `hasEOL` from justified text.
 *
 * Non-Latin text is written with `\u` escapes on purpose — these are the tests
 * most likely to be silently corrupted by an editor or a console codepage, and a
 * corrupted CJK fixture would fail in a way that looks like a product bug.
 */

/** 知识就是力量 — "knowledge is power", with no spaces anywhere in it. */
const HANZI = ['\u77e5', '\u8bc6', '\u5c31', '\u662f', '\u529b', '\u91cf'];

/**
 * One text item with **no position data**, which is what a fragment list looks
 * like when geometry has been stripped. The joiner must fall back to string
 * rules here rather than reading meaning into absent numbers.
 */
function item(str: string, hasEOL = false) {
  return { str, hasEOL, dir: 'ltr' };
}

/** A placed run: `size`-point type whose baseline sits at `y`, starting at `x`. */
function placed(str: string, x: number, y: number, width: number, size = 10) {
  return { str, hasEOL: false, dir: 'ltr', transform: [size, 0, 0, size, x, y], width };
}

describe('textContentToPlainText', () => {
  it('joins fragments that carry no spacing of their own', () => {
    expect(textContentToPlainText([item('the'), item('quick'), item('fox')])).toBe('the quick fox');
  });

  it('does not double the space when a fragment already ends in one', () => {
    // Joining with a literal ' ' — the obvious implementation — yields
    // "the  quick" here, which corrupts phrase search and inflates word counts.
    expect(textContentToPlainText([item('the '), item('quick ')])).toBe('the quick');
  });

  it('does not double the space when the next fragment starts with one', () => {
    expect(textContentToPlainText([item('the'), item(' quick')])).toBe('the quick');
  });

  it('keeps unplaced fragments that are genuinely separate words apart', () => {
    // No trailing space, no leading space, and no geometry to consult: these
    // must NOT be glued into "thequick".
    expect(textContentToPlainText([item('hel'), item('lo')])).toBe('hel lo');
  });

  it('turns hasEOL into a line break', () => {
    const text = textContentToPlainText([item('first line', true), item('second line')]);
    expect(text).toBe('first line\nsecond line');
  });

  it('collapses repeated line breaks so justified text is not full of gaps', () => {
    const text = textContentToPlainText([
      item('a', true),
      item('', true),
      item('', true),
      item('b'),
    ]);
    expect(text).toBe('a\nb');
  });

  it('ignores structural items that carry no string', () => {
    const items = [
      { type: 'beginMarkedContent', id: 'P1' },
      item('visible'),
      { type: 'endMarkedContent' },
    ];
    expect(textContentToPlainText(items)).toBe('visible');
  });

  it('tolerates junk in the item list', () => {
    const items = [null, undefined, 42, 'nope', item('real text')];
    expect(textContentToPlainText(items)).toBe('real text');
  });

  it('returns an empty string for a page with no text', () => {
    expect(textContentToPlainText([])).toBe('');
    expect(textContentToPlainText([{ type: 'beginMarkedContent' }])).toBe('');
  });
});

describe('textContentToPlainText — geometry decides the spacing', () => {
  it('adds a space between runs separated by a real gap', () => {
    // "hel" ends at x=23; "lo" starts at x=28. A 5pt gap at 10pt type is
    // unambiguously a word space.
    expect(textContentToPlainText([placed('hel', 10, 700, 13), placed('lo', 28, 700, 10)])).toBe(
      'hel lo',
    );
  });

  it('ignores kerning gaps too small to be a word space', () => {
    // 0.5pt of kerning at 10pt type must not become a space.
    expect(textContentToPlainText([placed('A', 10, 700, 7), placed('V', 17.5, 700, 7)])).toBe('AV');
  });

  it('does not invent spaces between Chinese runs that abut', () => {
    // Each run starts exactly where the last ended. The whitespace-only rule
    // would yield "知识 就是 力量", which is not how Chinese is written and
    // breaks dictionary lookup on every fragment.
    const items = HANZI.map((g, i) => placed(g, i * 10, 700, 10));
    expect(textContentToPlainText(items)).toBe(HANZI.join(''));
  });

  it('still separates Chinese runs that were typeset with a gap', () => {
    // Some generators do emit spaces in CJK; the gap says to trust them.
    const items = [
      placed(HANZI[0], 0, 700, 10),
      placed(HANZI[1], 30, 700, 10),
      placed(HANZI[2], 40, 700, 10),
    ];
    expect(textContentToPlainText(items)).toBe(`${HANZI[0]} ${HANZI[1]}${HANZI[2]}`);
  });

  it('does not space across a line break', () => {
    const items = [{ ...placed('end', 10, 700, 20), hasEOL: true }, placed('start', 60, 690, 20)];
    expect(textContentToPlainText(items)).toBe('end\nstart');
  });

  it('falls back to string rules when geometry is only half present', () => {
    // A `width` of undefined would poison the gap comparison with NaN and
    // silently answer "no space"; the presence check has to catch it first.
    const items = [{ str: 'a', hasEOL: false, transform: [10, 0, 0, 10, 0, 700] }, item('b')];
    expect(textContentToPlainText(items)).toBe('a b');
  });

  it('falls back to string rules when the transform holds NaN', () => {
    const items = [
      { str: 'a', hasEOL: false, transform: [NaN, 0, 0, 10, 0, 700], width: 12 },
      item('b'),
    ];
    expect(textContentToPlainText(items)).toBe('a b');
  });
});

describe('tidyWhitespace', () => {
  it('normalises line endings', () => {
    expect(tidyWhitespace('a\r\nb\rc')).toBe('a\nb\nc');
  });

  it('trims the edges', () => {
    expect(tidyWhitespace('  \n  padded  \n ')).toBe('padded');
  });

  it('keeps a single line break but never two', () => {
    expect(tidyWhitespace('a\n\n\n\nb')).toBe('a\nb');
  });
});

describe('wordCount', () => {
  it('counts whitespace-delimited words', () => {
    expect(wordCount('the quick brown fox')).toBe(4);
  });

  it('is zero for empty or whitespace-only text', () => {
    expect(wordCount('')).toBe(0);
    expect(wordCount('   \n  ')).toBe(0);
  });
});

describe('truncate', () => {
  it('leaves short text alone', () => {
    expect(truncate('short', 20)).toBe('short');
  });

  it('cuts on a word boundary when there is one to cut on', () => {
    // Cutting mid-word produces "the quick brown fox j…", which reads as a typo,
    // so the budget is spent down to the last whole word.
    expect(truncate('the quick brown fox jumps', 20)).toBe('the quick brown fox…');
  });

  it('never returns more than the budget, ellipsis included', () => {
    for (const max of [1, 2, 5, 12, 40, 240]) {
      expect(
        truncate('the quick brown fox jumps over the lazy dog', max).length,
      ).toBeLessThanOrEqual(max);
    }
  });

  it('falls back to a hard cut when there is no boundary to use', () => {
    expect(truncate('aaaaaaaaaaaaaaaaaaaa', 10)).toBe('aaaaaaaaa…');
  });

  it('flattens newlines so a citation is one tidy line', () => {
    expect(truncate('a\nb\nc', 40)).toBe('a b c');
  });

  it('keeps a trailing word when the cut lands on punctuation', () => {
    // The budget cuts just before the comma. That is a clean break — backing off
    // to "one two, three" would throw away a whole word for nothing.
    expect(truncate('one two, three four, five', 20)).toBe('one two, three four…');
  });

  it('backs off to the last whole word when the cut lands mid-word', () => {
    expect(truncate('alpha beta gamma delta', 14)).toBe('alpha beta…');
  });

  it('returns nothing for a zero budget', () => {
    expect(truncate('anything', 0)).toBe('');
  });
});

describe('formatCitation', () => {
  it('attributes a title and page', () => {
    expect(formatCitation({ title: 'The Dispossessed', page: 7 })).toBe('The Dispossessed, p. 7');
  });

  it('falls back to a neutral label for an untitled document', () => {
    expect(formatCitation({ title: '   ', page: 3 })).toBe('Untitled document, p. 3');
  });

  it('omits the page when the number is not usable', () => {
    expect(formatCitation({ title: 'Notes', page: 0 })).toBe('Notes');
    expect(formatCitation({ title: 'Notes', page: Number.NaN })).toBe('Notes');
  });

  it('rounds a fractional page', () => {
    expect(formatCitation({ title: 'Notes', page: 7.6 })).toBe('Notes, p. 8');
  });
});

describe('buildQuotedCitation', () => {
  it('quotes the passage and attributes it', () => {
    expect(buildQuotedCitation('the quiet hour', { title: 'Dune', page: 12 })).toBe(
      '"the quiet hour"\n— Dune, p. 12',
    );
  });

  it('truncates a long selection so the citation stays pasteable', () => {
    const long = 'word '.repeat(200).trim();
    const out = buildQuotedCitation(long, { title: 'Dune', page: 12 });
    expect(out.split('\n')[0].length).toBeLessThan(250);
    expect(out).toContain('…');
  });

  it('honours an explicit length', () => {
    // 16 characters of budget spent on whole words: "one two three" plus the
    // ellipsis. Shorter than the budget by design.
    expect(buildQuotedCitation('one two three four', { title: 'D', page: 1 }, 16)).toBe(
      '"one two three…"\n— D, p. 1',
    );
  });
});

describe('lookupTerm', () => {
  it('strips surrounding punctuation', () => {
    expect(lookupTerm('"locus",')).toBe('locus');
  });

  it('keeps an inner apostrophe, which is part of the word', () => {
    expect(lookupTerm("don't")).toBe("don't");
  });

  it('keeps a multi-word phrase intact', () => {
    expect(lookupTerm('  look   up  ')).toBe('look up');
  });

  it('keeps accented characters', () => {
    expect(lookupTerm('caf\u00e9,')).toBe('caf\u00e9');
  });

  it('keeps CJK characters inside quotation marks', () => {
    expect(lookupTerm('\u300c\u77e5\u8bc6\u300d')).toBe('\u77e5\u8bc6');
  });

  it('returns null when there is no word at all', () => {
    expect(lookupTerm('   ')).toBeNull();
    expect(lookupTerm('... !!!')).toBeNull();
  });
});

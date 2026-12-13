import { describe, expect, it } from 'vitest';
import {
  COMMAND_GROUP_LABELS,
  COMMAND_GROUPS,
  EXCERPT_LIMIT,
  RECENT_LIMIT,
  RECENCY_BONUS,
  RESULT_LIMIT,
  bookmarkTarget,
  buildCommands,
  commandHaystack,
  excerpt,
  fuzzyMatch,
  highlightTarget,
  labelIndices,
  pageQueryCommand,
  paletteCommands,
  rankCommands,
  resultCommands,
  toPageNumber,
  touchRecent,
  type Command,
  type PaletteContext,
} from '@/lib/palette';
import type { Annotation } from '@/lib/annotations';
import type { Bookmark } from '@/lib/bookmarks';

/**
 * The palette's scorer and ranking.
 *
 * Every expected value here is derived from what a reader typing at the palette
 * should see, not from a run of the scorer: the assertions are about order,
 * about which row exists, and about which letters were matched — the things a
 * reader can observe.
 */

/**
 * Page 1, built through the validating constructor like any other page number.
 *
 * Resolved once at module load rather than with an `as`, because a cast would
 * hide the one thing worth noticing: if the constructor ever rejects page 1,
 * every test in this file is wrong and should say so immediately.
 */
const FIRST_PAGE = (() => {
  const page = toPageNumber(1);
  if (page === null) throw new Error('page 1 must be a valid page number');
  return page;
})();

/** A command, with only the fields a test cares about spelled out. */
function cmd(partial: Pick<Command, 'id' | 'label'> & Partial<Command>): Command {
  // Narrowed rather than read as `action.page`: an action that carries no page
  // is a real variant now, and a helper that assumed otherwise would break every
  // time the union grows.
  const given = partial.action;
  const target = given !== undefined && 'page' in given ? given.page : FIRST_PAGE;
  return {
    group: 'navigation',
    keywords: [],
    ...partial,
    action: { kind: 'goto-page', page: target },
  };
}

const page = (value: number) => {
  const found = toPageNumber(value);
  if (!found) throw new Error(`${value} is not a page number`);
  return found;
};

const ctx = (over: Partial<PaletteContext> = {}): PaletteContext => ({
  documentId: 'doc-1',
  pageCount: 100,
  currentPage: 5,
  ...over,
});

const annotation = (over: Partial<Annotation> = {}): Annotation => ({
  id: 'a1',
  document_id: 'doc-1',
  page_number: 12,
  annotation_type: 'highlight',
  content: '',
  color: '#facc15',
  selected_text: 'the quiet hour',
  rects: [],
  tags: [],
  rotation: 0,
  created_at: '2026-01-01 00:00:00',
  updated_at: '2026-01-01 00:00:00',
  deleted_at: null,
  layer: '',
  geometry: { kind: 'none' },
  ...over,
});

const bookmark = (over: Partial<Bookmark> = {}): Bookmark => ({
  id: 'b1',
  document_id: 'doc-1',
  page_number: 30,
  title: 'Chapter three',
  note: '',
  color: '#6366f1',
  kind: 'named',
  folder_id: null,
  y_offset: 0,
  created_at: '2026-01-01 00:00:00',
  updated_at: '2026-01-01 00:00:00',
  ...over,
});

describe('page numbers', () => {
  it('accepts a page the reader could actually be on', () => {
    expect(toPageNumber(1)?.value).toBe(1);
    expect(toPageNumber(443)?.value).toBe(443);
  });

  it('rejects anything that is not a whole page number', () => {
    // Page 0 and a fraction are not places the reader can be taken to, and a
    // palette that offers them gives Enter nothing to do.
    expect(toPageNumber(0)).toBeNull();
    expect(toPageNumber(-3)).toBeNull();
    expect(toPageNumber(4.5)).toBeNull();
    expect(toPageNumber(Number.NaN)).toBeNull();
    expect(toPageNumber('12')).toBeNull();
    expect(toPageNumber(null)).toBeNull();
    expect(toPageNumber(undefined)).toBeNull();
  });
});

describe('the fuzzy scorer', () => {
  it('matches letters that are not adjacent, which is the whole point', () => {
    // `includes` would fail this: no contiguous run of "gth" exists in the
    // label. A reader typing three letters for a five-word command is the case
    // the palette exists for.
    const match = fuzzyMatch('gth', 'Go to highlights');
    expect(match).not.toBeNull();
    expect(match?.indices).toEqual([0, 3, 6]);
  });

  it('matches a letter from each word', () => {
    // g from "Go", f from "find", h from "here" — a reader typing three letters
    // for a three-word intention, which no contiguous search would find.
    const command = cmd({
      id: 'go-to-highlights',
      label: 'Go to highlights',
      keywords: ['find'],
    });
    expect(fuzzyMatch('gfind', commandHaystack(command))).not.toBeNull();
  });

  it('refuses a query whose letters are not there in order', () => {
    expect(fuzzyMatch('zzz', 'Go to highlights')).toBeNull();
    expect(fuzzyMatch('htg', 'Go to highlights')).toBeNull();
  });

  it('ignores case and surrounding space', () => {
    expect(fuzzyMatch('  HIGHLIGHTS ', 'go to highlights')?.indices).toEqual(
      fuzzyMatch('highlights', 'Go to highlights')?.indices,
    );
  });

  it('scores a run of adjacent letters above the same letters scattered', () => {
    const together = fuzzyMatch('high', 'highlights');
    const scattered = fuzzyMatch('high', 'h i g h marks');
    expect(together).not.toBeNull();
    expect(scattered).not.toBeNull();
    expect(together!.score).toBeGreaterThan(scattered!.score);
  });

  it('scores a match at a word start above the same match inside a word', () => {
    // One letter, two candidates, only the boundary differs — anything longer
    // would let the adjacency bonus answer the question instead of the
    // boundary one.
    const atWordStart = fuzzyMatch('b', 'a b');
    const midWord = fuzzyMatch('b', 'ab');
    expect(atWordStart).not.toBeNull();
    expect(midWord).not.toBeNull();
    expect(atWordStart!.score).toBeGreaterThan(midWord!.score);
  });

  it('gives the same answer every time it is asked', () => {
    const first = fuzzyMatch('gh', 'Go to highlights');
    const second = fuzzyMatch('gh', 'Go to highlights');
    expect(second).toEqual(first);
  });

  it('matches everything equally when nothing has been typed', () => {
    // A reader who opens the palette and pauses must not see one row jump
    // ahead of another for no reason.
    expect(fuzzyMatch('', 'anything at all')).toEqual({ score: 0, indices: [] });
    expect(fuzzyMatch('   ', 'anything at all')).toEqual({ score: 0, indices: [] });
  });

  it('reports only the matched letters that are in the label', () => {
    // `g` from the label's "Go" is inside it; `find` is past its end, and
    // emphasising a character the row does not show would be emphasising
    // nothing.
    const command = cmd({ id: 'c', label: 'Go to highlights', keywords: ['find'] });
    const match = fuzzyMatch('gfind', commandHaystack(command));
    expect(match).not.toBeNull();
    expect(labelIndices(match!.indices, command.label.length)).toEqual([0]);
  });
});

describe('ranking', () => {
  const commands = [
    cmd({ id: 'nav.next-page', label: 'Next page', keywords: ['forward'] }),
    cmd({ id: 'nav.first-page', label: 'First page', keywords: ['start'] }),
    cmd({ id: 'nav.last-page', label: 'Last page', keywords: ['end'] }),
  ];

  it('puts the commands a reader ran recently first, when they have not typed', () => {
    const ranked = rankCommands(commands, '', ['nav.last-page', 'nav.next-page']);
    expect(resultCommands(ranked).map((r) => r.command.id)).toEqual([
      'nav.last-page',
      'nav.next-page',
      'nav.first-page',
    ]);
  });

  it('keeps the rest of the list in the order it was built', () => {
    const ranked = rankCommands(commands, '', ['nav.next-page']);
    expect(resultCommands(ranked).map((r) => r.command.id)).toEqual([
      'nav.next-page',
      'nav.first-page',
      'nav.last-page',
    ]);
  });

  it('ranks what was typed above what was merely run before', () => {
    // A recent command is a nudge, not an override: someone who typed "last"
    // means page 500 even if they ran "next page" yesterday.
    const ranked = rankCommands(commands, 'first', ['nav.next-page']);
    expect(resultCommands(ranked)[0].command.id).toBe('nav.first-page');
  });

  it('still finds a command whose letters are all in its keywords', () => {
    const ranked = rankCommands(commands, 'forward', []);
    expect(resultCommands(ranked).map((r) => r.command.id)).toContain('nav.next-page');
  });

  it('says nothing matched rather than showing an empty list', () => {
    // `empty` is its own state: the reader has to be told the command they
    // asked for does not exist, which an empty array cannot say.
    const ranked = rankCommands(commands, 'zzz', []);
    expect(ranked.kind).toBe('empty');
    expect(resultCommands(ranked)).toHaveLength(0);
  });

  it('says loading rather than nothing matched while the document is being read', () => {
    const ranked = rankCommands(commands, 'zzz', [], { loading: true });
    expect(ranked.kind).toBe('loading');
  });

  it('still lists the commands it has while loading', () => {
    // The page commands do not come from the document read, so hiding them
    // behind a spinner would make the palette feel broken for a frame.
    const ranked = rankCommands(commands, '', [], { loading: true });
    expect(ranked.kind).toBe('loading');
    expect(resultCommands(ranked).length).toBe(commands.length);
  });

  it('caps how many rows it shows', () => {
    const many = Array.from({ length: RESULT_LIMIT + 20 }, (_, i) =>
      cmd({ id: `c${i}`, label: `Command ${i}` }),
    );
    expect(resultCommands(rankCommands(many, '', [])).length).toBe(RESULT_LIMIT);
  });
});

describe('recency', () => {
  it('moves a re-run command to the front instead of listing it twice', () => {
    const recents = touchRecent(['a', 'b', 'c'], 'c');
    expect(recents).toEqual(['c', 'a', 'b']);
    expect(recents.filter((r) => r === 'c')).toHaveLength(1);
  });

  it('caps the list, dropping the oldest', () => {
    const seeded = Array.from({ length: RECENT_LIMIT }, (_, i) => `c${i}`);
    const recents = touchRecent(seeded, 'new');
    expect(recents).toHaveLength(RECENT_LIMIT);
    expect(recents[0]).toBe('new');
    // The one that fell off the end is the one that was oldest.
    expect(recents).not.toContain(`c${RECENT_LIMIT - 1}`);
  });

  it('gives the newest command the biggest bonus', () => {
    // Derived from the exported bonus, not from a run of the ranker: if
    // RECENCY_BONUS ever changes, this test says so rather than freezing the
    // number.
    const ranked = rankCommands(
      [cmd({ id: 'a', label: 'same label' }), cmd({ id: 'b', label: 'same label' })],
      'same',
      ['b'],
    );
    const [first, second] = resultCommands(ranked);
    expect(first.command.id).toBe('b');
    expect(first.score - second.score).toBe(RECENCY_BONUS);
  });
});

describe('excerpts', () => {
  it('flattens a wrapped passage onto one line', () => {
    expect(excerpt('the quiet\n   hour\tbefore dawn')).toBe('the quiet hour before dawn');
  });

  it('cuts a long passage and says so', () => {
    const cut = excerpt('x'.repeat(EXCERPT_LIMIT + 40));
    expect(cut).toHaveLength(EXCERPT_LIMIT);
    expect(cut.endsWith('…')).toBe(true);
  });

  it('leaves a passage that already fits alone', () => {
    expect(excerpt('short')).toBe('short');
  });
});

describe('targets', () => {
  it('turns a highlight into a row labelled by its passage', () => {
    const target = highlightTarget(annotation({ selected_text: 'the quiet hour' }));
    expect(target).toEqual({ id: 'a1', page: { value: 12 }, label: 'the quiet hour' });
  });

  it('refuses a highlight on a page nobody can be on', () => {
    // Better no row than a row that jumps nowhere.
    expect(highlightTarget(annotation({ page_number: 0 }))).toBeNull();
  });

  it('falls back to the note when the passage is empty', () => {
    const target = highlightTarget(annotation({ selected_text: '', content: 'my own note' }));
    expect(target?.label).toBe('my own note');
  });

  it('names an untitled bookmark by its page', () => {
    expect(bookmarkTarget(bookmark({ title: '  ' }))?.label).toBe('Page 30');
  });
});

describe('building the command list', () => {
  it('offers a page turn only where there is a page to turn to', () => {
    const first = buildCommands({
      context: ctx({ currentPage: 1 }),
      highlights: [],
      bookmarks: [],
    });
    expect(first.map((c) => c.id)).not.toContain('nav.previous-page');
    expect(first.map((c) => c.id)).toContain('nav.next-page');

    const last = buildCommands({
      context: ctx({ currentPage: 100 }),
      highlights: [],
      bookmarks: [],
    });
    expect(last.map((c) => c.id)).toContain('nav.previous-page');
    expect(last.map((c) => c.id)).not.toContain('nav.next-page');
  });

  it('offers nothing at all with no document open', () => {
    // No document means no page 1, so a page command here would be a row that
    // does nothing.
    expect(buildCommands({ context: null, highlights: [], bookmarks: [] })).toEqual([]);
    expect(
      buildCommands({
        context: ctx({ documentId: null }),
        highlights: [],
        bookmarks: [],
      }),
    ).toEqual([]);
  });

  it('lists every highlight and bookmark in the document', () => {
    const commands = buildCommands({
      context: ctx(),
      highlights: [{ id: 'a1', page: page(12), label: 'a passage' }],
      bookmarks: [{ id: 'b1', page: page(30), label: 'Chapter three' }],
    });
    expect(commands.map((c) => c.id)).toContain('highlight:a1');
    expect(commands.map((c) => c.id)).toContain('bookmark:b1');
  });

  it('carries the target page on every row that jumps somewhere', () => {
    const commands = buildCommands({
      context: ctx(),
      highlights: [{ id: 'a1', page: page(12), label: 'a passage' }],
      bookmarks: [{ id: 'b1', page: page(30), label: 'Chapter three' }],
    });
    const highlight = commands.find((c) => c.id === 'highlight:a1');
    const mark = commands.find((c) => c.id === 'bookmark:b1');

    expect(highlight?.action).toEqual({
      kind: 'goto-highlight',
      annotationId: 'a1',
      page: { value: 12 },
    });
    expect(mark?.action).toEqual({ kind: 'goto-bookmark', bookmarkId: 'b1', page: { value: 30 } });
  });

  it('names every group it can render a heading for', () => {
    // A group with no label renders a blank heading, which reads as a bug in
    // the list rather than a missing string.
    expect(COMMAND_GROUPS).toEqual(['navigation', 'highlights', 'bookmarks']);
    for (const group of COMMAND_GROUPS) {
      expect(COMMAND_GROUP_LABELS[group]).toBeTruthy();
    }
  });
});

describe('go to page from the query', () => {
  it('offers the page a reader typed', () => {
    const command = pageQueryCommand('42', 100);
    expect(command?.label).toBe('Go to page 42');
    expect(command?.action).toEqual({ kind: 'goto-page', page: { value: 42 } });
  });

  it('puts the page first, so Enter runs it', () => {
    const commands = paletteCommands(
      buildCommands({ context: ctx(), highlights: [], bookmarks: [] }),
      '42',
      ctx(),
    );
    expect(commands[0].id).toBe('page:42');
  });

  it('refuses a page past the end of the book', () => {
    // A jump that lands nowhere looks exactly like a broken palette.
    expect(pageQueryCommand('443', 100)).toBeNull();
  });

  it('does not refuse any page before the page count is known', () => {
    // The count arrives from the PDF; rejecting page 1 while it is still 0 would
    // make the palette say "no match" on the reader's first keystroke.
    expect(pageQueryCommand('42', 0)?.action).toEqual({
      kind: 'goto-page',
      page: { value: 42 },
    });
  });

  it('offers nothing for a query that is not a number', () => {
    expect(pageQueryCommand('page', 100)).toBeNull();
    expect(pageQueryCommand('4a', 100)).toBeNull();
    expect(pageQueryCommand('', 100)).toBeNull();
  });

  it('offers no page command when nothing is open', () => {
    expect(paletteCommands([], '42', null).map((c) => c.id)).not.toContain('page:42');
  });
});

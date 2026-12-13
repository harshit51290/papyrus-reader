/**
 * The notes domain logic.
 *
 * Every expectation here is derived from the requirement, not from a run of the
 * code: the wiki-link rules, the todo grammar, the word-count rule and the
 * Markdown subset are all written out as literals so a change in behaviour
 * fails the test rather than quietly redefining it.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  countWords,
  extractTodos,
  extractWikiLinks,
  formatZettelId,
  isValidNote,
  noteTitleFromBody,
  renderMarkdown,
  toggleTodo,
} from '@/lib/notes';
import {
  notesCreate,
  notesDelete,
  notesGet,
  notesList,
  notesUpdate,
  parseLinkTarget,
  parseNote,
  resetBrowserPreview,
} from '@/lib/notesApi';

describe('extractWikiLinks', () => {
  it('finds a plain link and reports where it sits', () => {
    const body = 'See [[Other Note]] now';
    const links = extractWikiLinks(body);

    expect(links).toHaveLength(1);
    expect(links[0].target).toBe('Other Note');
    expect(links[0].alias).toBeNull();
    expect(body.slice(links[0].start, links[0].end)).toBe('[[Other Note]]');
  });

  it('reads the alias form and keeps the target separate', () => {
    const links = extractWikiLinks('[[Real Title|the alias]]');

    expect(links).toHaveLength(1);
    expect(links[0].target).toBe('Real Title');
    expect(links[0].alias).toBe('the alias');
  });

  it('does not treat a nested bracket as a link', () => {
    expect(extractWikiLinks('[[Outer [inner] title]]')).toHaveLength(0);
  });

  it('does not treat an empty target as a link', () => {
    expect(extractWikiLinks('[[]]')).toHaveLength(0);
    expect(extractWikiLinks('[[   ]]')).toHaveLength(0);
  });

  it('finds every link in a body', () => {
    const links = extractWikiLinks('[[One]] then [[Two]] then [[Three|three]]');

    expect(links.map((link) => link.target)).toEqual(['One', 'Two', 'Three']);
    expect(links.map((link) => link.alias)).toEqual([null, null, 'three']);
  });

  it('finds nothing in a body with no links', () => {
    expect(extractWikiLinks('plain prose, [a link](http://example.com), no wiki links')).toEqual(
      [],
    );
  });
});

describe('extractTodos', () => {
  it('reads an unticked and a ticked todo', () => {
    const todos = extractTodos('- [ ] read it\n- [x] read it twice');

    expect(todos).toHaveLength(2);
    expect(todos[0].done).toBe(false);
    expect(todos[0].text).toBe('read it');
    expect(todos[1].done).toBe(true);
    expect(todos[1].text).toBe('read it twice');
  });

  it('ignores a bullet that is not a todo', () => {
    expect(extractTodos('- just a bullet\n* another bullet')).toEqual([]);
  });

  it('records the offset of the character inside the brackets', () => {
    const body = '- [ ] write it down';
    const todos = extractTodos(body);

    expect(body[todos[0].checkboxOffset]).toBe(' ');
  });

  it('numbers the todos in the order they appear', () => {
    const todos = extractTodos('- [ ] one\n- [ ] two\n- [x] three');

    expect(todos.map((todo) => todo.index)).toEqual([0, 1, 2]);
  });
});

describe('toggleTodo', () => {
  it('ticks an unticked todo and changes nothing else', () => {
    const body = '- [ ] write it down\n- [ ] and again';

    expect(toggleTodo(body, 0)).toBe('- [x] write it down\n- [ ] and again');
  });

  it('unticks a ticked todo', () => {
    expect(toggleTodo('- [x] done', 0)).toBe('- [ ] done');
  });

  it('leaves the body alone for an index that names no todo', () => {
    const body = '- [ ] only one';

    expect(toggleTodo(body, 1)).toBe(body);
    expect(toggleTodo(body, -1)).toBe(body);
  });
});

describe('countWords', () => {
  it('counts runs of letters and digits', () => {
    expect(countWords('one two three')).toBe(3);
    expect(countWords('chapter 12')).toBe(2);
  });

  it('counts a string with emoji without counting the emoji', () => {
    expect(countWords('hello 🎉 world')).toBe(2);
  });

  it('counts accented characters as words', () => {
    expect(countWords('café naïve')).toBe(2);
    expect(countWords('日本語')).toBe(1);
  });

  it('counts nothing in an empty text', () => {
    expect(countWords('')).toBe(0);
    expect(countWords('   ')).toBe(0);
  });
});

describe('noteTitleFromBody', () => {
  it('takes the first heading', () => {
    expect(noteTitleFromBody('intro line\n\n# The Heading\n\nbody')).toBe('The Heading');
  });

  it('falls back to the first non-empty line', () => {
    expect(noteTitleFromBody('\n\n  a first thought\nsecond line')).toBe('a first thought');
  });

  it('has no title for an empty body', () => {
    expect(noteTitleFromBody('')).toBe('');
    expect(noteTitleFromBody('   \n\n')).toBe('');
  });
});

describe('isValidNote', () => {
  it('accepts a note with a title', () => {
    expect(isValidNote({ title: 'a title', body: '' })).toBe(true);
  });

  it('accepts a note with a body', () => {
    expect(isValidNote({ title: '', body: 'some prose' })).toBe(true);
  });

  it('rejects a note with neither', () => {
    expect(isValidNote({ title: '', body: '' })).toBe(false);
  });

  it('does not count whitespace as content', () => {
    expect(isValidNote({ title: '   ', body: '   ' })).toBe(false);
    expect(isValidNote({ title: '   ', body: 'prose' })).toBe(true);
  });
});

describe('formatZettelId', () => {
  it('derives fourteen digits from a timestamp without a timezone marker', () => {
    expect(formatZettelId('2026-01-01 14:30:00')).toBe('20260101143000');
  });

  it('derives fourteen digits from an ISO timestamp', () => {
    expect(formatZettelId('2026-01-01T14:30:00.000Z')).toBe('20260101143000');
  });

  it('has no id for a timestamp it cannot read', () => {
    expect(formatZettelId('not a timestamp')).toBe('');
  });
});

describe('renderMarkdown', () => {
  it('renders a heading', () => {
    expect(renderMarkdown('# Title')).toContain('<h1>Title</h1>');
    expect(renderMarkdown('### Smaller')).toContain('<h3>Smaller</h3>');
  });

  it('renders bold and italic', () => {
    expect(renderMarkdown('**strong**')).toContain('<strong>strong</strong>');
    expect(renderMarkdown('*soft*')).toContain('<em>soft</em>');
  });

  it('renders inline code without interpreting what is inside it', () => {
    const html = renderMarkdown('a `*not italic*` b');

    expect(html).toContain('<code>*not italic*</code>');
    expect(html).not.toContain('<em>');
  });

  it('renders a fenced code block literally', () => {
    const html = renderMarkdown('```js\nconst x = 1;\n```');

    expect(html).toContain('<pre><code class="language-js">const x = 1;</code></pre>');
  });

  it('renders bullet and numbered lists', () => {
    expect(renderMarkdown('- one\n- two')).toContain('<ul><li>one</li><li>two</li></ul>');
    expect(renderMarkdown('1. first\n2. second')).toContain(
      '<ol><li>first</li><li>second</li></ol>',
    );
  });

  it('renders a block quote', () => {
    expect(renderMarkdown('> quoted words')).toContain('<blockquote>quoted words</blockquote>');
  });

  it('renders a link with a safe scheme', () => {
    expect(renderMarkdown('[docs](https://example.com)')).toContain(
      '<a href="https://example.com" rel="noreferrer noopener">docs</a>',
    );
  });

  it('refuses to link a scheme that could run code', () => {
    const html = renderMarkdown('[click](javascript:alert(1))');

    expect(html).not.toContain('<a ');
    expect(html).toContain('click');
  });

  it('renders a wiki link as a span of its own', () => {
    const html = renderMarkdown('see [[Other Note]] here');

    expect(html).toContain('<span class="note-wiki-link" data-note-target="Other Note">');
    expect(html).toContain('</span>');
  });

  it('escapes markup the reader typed', () => {
    const html = renderMarkdown('<script>alert(1)</script>');

    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
});

// ---------------------------------------------------------------------------
// The boundary
// ---------------------------------------------------------------------------

/**
 * The IPC boundary is where a malformed payload would enter the app, so it is
 * tested here rather than left to the panel: these assertions are about what
 * the wrappers accept and what they refuse, not about how they are wired.
 */
describe('the notes boundary', () => {
  beforeEach(() => {
    resetBrowserPreview();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('rejects a note it cannot classify', () => {
    expect(() => parseNote({ id: 'n1', title: 42 })).toThrow(/notes: note.title must be a string/);
  });

  it('keeps an unfiled note unfiled', () => {
    const parsed = parseNote({
      id: 'n1',
      title: 'A title',
      body: 'A body',
      document_id: null,
      page_number: null,
      template: '',
      pinned: false,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    });

    expect(parsed.document_id).toBeNull();
    expect(parsed.page_number).toBeNull();
  });

  it('keeps the two kinds of link target apart', () => {
    expect(parseLinkTarget({ kind: 'note', id: 'n1' })).toEqual({ kind: 'note', id: 'n1' });
    expect(parseLinkTarget({ kind: 'unresolved', title: 'Missing' })).toEqual({
      kind: 'unresolved',
      title: 'Missing',
    });
    expect(() => parseLinkTarget({ kind: 'elsewhere' })).toThrow(/notes: linkTarget.kind/);
  });

  it('keeps the notes a reader wrote in the browser preview', async () => {
    const created = await notesCreate({ title: 'Alpha', body: 'prose' });
    expect(created.title).toBe('Alpha');

    const listed = await notesList({});
    expect(listed.map((note) => note.title)).toEqual(['Alpha']);

    const read = await notesGet({ id: created.id });
    expect(read.body).toBe('prose');

    const updated = await notesUpdate({ id: created.id, params: { title: 'Beta' } });
    expect(updated.title).toBe('Beta');

    await notesDelete({ id: created.id });
    expect(await notesList({})).toEqual([]);
  });

  it('puts the pinned notes first in the preview list', async () => {
    const first = await notesCreate({ title: 'First' });
    await notesCreate({ title: 'Second' });
    await notesUpdate({ id: first.id, params: { pinned: true } });

    const listed = await notesList({});
    expect(listed.map((note) => note.title)).toEqual(['First', 'Second']);
  });
});

/**
 * The notes domain: pure logic, no React and no Tauri.
 *
 * Features 518 (the notes app), 519 (links and backlinks), 524 (Markdown),
 * 525 (the word count) and 532 (the todos inside a note) live here.
 *
 * Everything here answers a question about the *text* of a note — what links it
 * contains, what todos it holds, what its title would be, what its preview
 * looks like — without touching a database, a store or a DOM. The Rust core
 * keeps the body verbatim and rebuilds the link index from it; this module
 * reads the same body and derives the same facts on the reader's side.
 *
 * Four shapes carry the design.
 *
 * - **A link target is a union, not a string.** `[[Some Note]]` may point at a
 *   note that exists or at one the reader has not written yet. Collapsing that
 *   into a title string makes "unresolved" indistinguishable from "resolved",
 *   and a reader who has just typed a link to a note they are about to write
 *   sees the same thing as one pointing at a note from last month.
 * - **A graph neighbourhood has two directions.** "What does this note link
 *   to" and "what links here" are different questions, so outgoing links and
 *   backlinks are separate lists rather than one undirected adjacency.
 * - **A todo is derived from the body, not stored beside it.** `- [ ]` and
 *   `- [x]` are Markdown the reader typed; a second table would be a second
 *   copy of a fact the body already holds. The parse keeps the offset of the
 *   character inside the brackets so a toggle rewrites exactly that character
 *   and nothing else.
 * - **A note id is branded.** A document id and a note id are both strings,
 *   and passing one where the other belongs is the kind of mistake the
 *   compiler can catch for free.
 */

/**
 * A note's identity.
 *
 * Branded rather than a bare `string`, because a document id and a note id are
 * both strings and get confused. The brand comes from {@link isNoteId}, never
 * from a cast: validate once at the boundary, trust it inside.
 */
export type NoteId = string & { readonly __brand: 'NoteId' };

/**
 * Whether a value is a note id.
 *
 * Verifies the claim the brand makes — a non-empty string — so the caller
 * receives a `NoteId` it can trust rather than a string it must keep checking.
 */
export function isNoteId(value: unknown): value is NoteId {
  return typeof value === 'string' && value.length > 0;
}

// ---------------------------------------------------------------------------
// The shapes
// ---------------------------------------------------------------------------

/** A note the reader wrote. */
export interface Note {
  id: NoteId;
  title: string;
  /** The Markdown body, stored and returned verbatim. */
  body: string;
  /** The document the note is filed against, if any. */
  document_id: string | null;
  /** The page the note is filed against, if any. */
  page_number: number | null;
  /** The template the note started from, if any. */
  template: string;
  pinned: boolean;
  created_at: string;
  updated_at: string;
}

/**
 * Where a wiki-link points.
 *
 * `note` means the title resolved to a note that exists; `unresolved` means it
 * did not, and carries the title so the reader can see what they pointed at.
 */
export type LinkTarget = { kind: 'note'; id: NoteId } | { kind: 'unresolved'; title: string };

/** One link between two notes. */
export interface NoteLink {
  /** The note whose body holds the `[[…]]` text. */
  source_id: NoteId;
  /** The title of that note, so a backlink can be read without a second lookup. */
  source_title: string;
  /** Where the link points. */
  target: LinkTarget;
}

/** Every note and every link between them — the graph view's whole world. */
export interface NoteGraph {
  nodes: Note[];
  edges: NoteLink[];
}

/** A template a note can start from. */
export interface NoteTemplate {
  id: string;
  label: string;
  /** Appended to the note's title when the template starts it. */
  title_suffix: string;
  /** The body skeleton the note starts with. */
  body: string;
}

/**
 * The arguments for creating a note.
 *
 * A note needs a title or a body, not both, so neither is required here. The
 * backend refuses a note that has neither — see {@link isValidNote}.
 */
export interface CreateNoteParams {
  title?: string;
  body?: string;
  document_id?: string | null;
  page_number?: number | null;
  template?: string;
  pinned?: boolean;
}

/**
 * The arguments for editing a note.
 *
 * Every field is optional and absent means "leave this alone". A field that is
 * present carries the new value, so an empty title really does clear the title
 * rather than being mistaken for "not mentioned".
 *
 * The document and page a note is filed against are *not* editable here: they
 * are set when the note is created, from the page the reader was on. Making
 * them editable would need a way to say "unfile this note" that survives the
 * trip over the IPC boundary, and a half-editable filing is worse than a
 * filing that is decided once.
 */
export interface UpdateNoteParams {
  title?: string;
  body?: string;
  template?: string;
  pinned?: boolean;
}

/** The filters the notes list understands. */
export interface ListNotesParams {
  /** Only notes filed against this document. */
  document_id?: string | null;
  /** Only pinned notes, or only unpinned ones when `false`. */
  pinned?: boolean;
  /** Free text matched against the title and the body. */
  query?: string;
}

/** The formats a note export can be written in. */
export type NoteExportFormat = 'markdown' | 'html' | 'text';

/** One `[[Wiki Link]]` found in a body. */
export interface WikiLink {
  /** The title the link points at, trimmed. */
  target: string;
  /** The alias after `|`, or null when the link carries none. */
  alias: string | null;
  /** Offset of the opening `[` of the `[[…]]` token. */
  start: number;
  /** Offset just past the closing `]]`. */
  end: number;
}

/** One `- [ ]` / `- [x]` item found in a body. */
export interface Todo {
  /** Position in the list {@link extractTodos} returned. */
  index: number;
  /** Whether the box is ticked. */
  done: boolean;
  /** The text after the checkbox, trimmed. */
  text: string;
  /** Offset of the character between the brackets — the one a toggle rewrites. */
  checkboxOffset: number;
}

// ---------------------------------------------------------------------------
// Wiki links
// ---------------------------------------------------------------------------

/**
 * Every `[[Wiki Link]]` in a body.
 *
 * The rules, in order of how often they matter:
 *
 * - `[[Target]]` and `[[Target|Alias]]` are both links; the alias is what the
 *   reader sees, the target is what the link points at.
 * - A link whose inner text contains a bracket is **not** a link. `[[a [b] c]]`
 *   is prose with brackets in it, not a link to a note called `a [b] c`.
 * - `[[]]` is not a link: an empty title points at nothing.
 *
 * The offsets cover the whole `[[…]]` token, so a caller can replace or
 * decorate the link without re-deriving where it starts.
 */
export function extractWikiLinks(body: string): WikiLink[] {
  const links: WikiLink[] = [];
  let i = 0;
  while (i + 1 < body.length) {
    if (body[i] !== '[' || body[i + 1] !== '[') {
      i += 1;
      continue;
    }
    const close = body.indexOf(']]', i + 2);
    if (close === -1) break;
    const inner = body.slice(i + 2, close);
    if (!inner.includes('[') && !inner.includes(']')) {
      const pipe = inner.indexOf('|');
      const target = (pipe === -1 ? inner : inner.slice(0, pipe)).trim();
      if (target !== '') {
        const alias = pipe === -1 ? '' : inner.slice(pipe + 1).trim();
        links.push({
          target,
          alias: alias === '' ? null : alias,
          start: i,
          end: close + 2,
        });
        i = close + 2;
        continue;
      }
    }
    // Not a link after all — a nested bracket, or an empty target. Carry on one
    // character later so a `[[` inside the rejected token still gets its turn.
    i += 1;
  }
  return links;
}

// ---------------------------------------------------------------------------
// Todos
// ---------------------------------------------------------------------------

/** A todo marker at the start of a line: `- [ ] ` or `- [x] `. */
const TODO_PATTERN = /^- \[([ xX])\](?: (.*))?$/;

/**
 * Every `- [ ]` / `- [x]` item in a body.
 *
 * A todo must start its line: an indented `- [ ]` is an indented bullet, not a
 * task the reader can tick, and treating it as one would put a checkbox in
 * the middle of a quotation.
 *
 * The checkbox offset is the character *between* the brackets, which is the one
 * character a toggle rewrites. Everything else about the line — its
 * indentation, its text, its position — stays exactly as it was typed.
 */
export function extractTodos(body: string): Todo[] {
  const todos: Todo[] = [];
  let lineStart = 0;
  for (const raw of body.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const match = TODO_PATTERN.exec(line);
    if (match !== null) {
      todos.push({
        index: todos.length,
        done: match[1] !== ' ',
        text: (match[2] ?? '').trim(),
        // The marker is the fourth character of the line: `-`, ` `, `[`, marker.
        checkboxOffset: lineStart + match.index + 3,
      });
    }
    lineStart += raw.length + 1;
  }
  return todos;
}

/**
 * Flips the checkbox of the todo at `index` and returns the new body.
 *
 * Only the character inside the brackets changes. An index that names no todo
 * leaves the body exactly as it was: a toggle aimed at a todo that has since
 * been deleted must not scribble on some other line.
 */
export function toggleTodo(body: string, index: number): string {
  const todo = extractTodos(body)[index];
  if (todo === undefined) return body;
  const replacement = todo.done ? ' ' : 'x';
  return body.slice(0, todo.checkboxOffset) + replacement + body.slice(todo.checkboxOffset + 1);
}

// ---------------------------------------------------------------------------
// Counting and titling
// ---------------------------------------------------------------------------

/**
 * How many words a text holds.
 *
 * Re-exported from `@/lib/reading`, which owns the app's single definition of
 * what a word is: a run of letters and numbers, with internal hyphens and
 * apostrophes kept together. A second tokenizer here would let the note word
 * count and the reading-level word count disagree, and the reader would have
 * no way to tell which of the two numbers was lying.
 */
export { countWords } from '@/lib/reading';

/**
 * The title a body implies.
 *
 * A `# Heading` anywhere in the body wins, because a heading is a deliberate
 * title. Failing that, the first non-empty line is the title — a note that
 * starts with a sentence is titled by that sentence. A body with nothing in it
 * has no title.
 */
export function noteTitleFromBody(body: string): string {
  const lines = body.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
  for (const line of lines) {
    const heading = /^#\s+(.*)$/.exec(line);
    if (heading !== null) return heading[1].trim();
  }
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed !== '') return trimmed;
  }
  return '';
}

/**
 * Whether a candidate note is worth saving.
 *
 * A note needs something in it: a title or a body. Whitespace is not content,
 * so a title of `"   "` counts for nothing — but a body beside it still does.
 */
export function isValidNote(candidate: { title: string; body: string }): boolean {
  return candidate.title.trim() !== '' || candidate.body.trim() !== '';
}

/**
 * The Zettelkasten-style id for a note, derived from when it was made.
 *
 * `20260101143000` — fourteen digits, sortable as text and as time. The digits
 * are read off the timestamp textually when it looks like `YYYY-MM-DD…`, so a
 * SQLite timestamp (no timezone marker) is not silently shifted into the
 * reader's local time; only an ISO timestamp with a marker is converted.
 *
 * A timestamp that cannot be read yields an empty string rather than a wrong
 * id: a wrong id is worse than no id.
 */
export function formatZettelId(createdAt: string): string {
  const stamp = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/.exec(createdAt);
  if (stamp !== null) {
    return `${stamp[1]}${stamp[2]}${stamp[3]}${stamp[4]}${stamp[5]}${stamp[6]}`;
  }
  const parsed = Date.parse(createdAt);
  if (Number.isNaN(parsed)) return '';
  const date = new Date(parsed);
  return [
    String(date.getUTCFullYear()).padStart(4, '0'),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0'),
    String(date.getUTCHours()).padStart(2, '0'),
    String(date.getUTCMinutes()).padStart(2, '0'),
    String(date.getUTCSeconds()).padStart(2, '0'),
  ].join('');
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/** Escapes the five characters that can change the meaning of HTML. */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Only these schemes become a link.
 *
 * A `javascript:` URL in a note body would run when the reader clicked the
 * preview, so anything that is not plainly a web address, a mail address or a
 * path inside the app is rendered as the text it was.
 */
function safeUrl(url: string): string | null {
  const trimmed = url.trim();
  if (/^(https?:\/\/|mailto:)/i.test(trimmed)) return trimmed;
  if (/^[#/]/.test(trimmed)) return trimmed;
  return null;
}

/** The marker an already-rendered fragment is parked behind. */
const PLACEHOLDER = '\u0000';

/**
 * Renders the inline Markdown of one line of text.
 *
 * Code spans are lifted out first so that a `*` inside `` `code` `` is never
 * mistaken for emphasis, and wiki links are lifted out for the same reason.
 * Everything that reaches the reader has been through {@link escapeHtml}, so a
 * note body cannot inject markup into the preview.
 */
function renderInline(text: string): string {
  const codes: string[] = [];
  let work = escapeHtml(text).replace(/`([^`]+)`/g, (_match, code: string) => {
    codes.push(code);
    return `${PLACEHOLDER}${codes.length - 1}${PLACEHOLDER}`;
  });

  work = work.replace(/\[\[([^[\]]+)\]\]/g, (_match, inner: string) => {
    const pipe = inner.indexOf('|');
    const target = (pipe === -1 ? inner : inner.slice(0, pipe)).trim();
    const alias = pipe === -1 ? '' : inner.slice(pipe + 1).trim();
    if (target === '') return inner;
    const label = alias === '' ? target : alias;
    return `<span class="note-wiki-link" data-note-target="${target}">${label}</span>`;
  });

  work = work.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_match, label: string, url: string) => {
    const href = safeUrl(url);
    if (href === null) return label;
    return `<a href="${href}" rel="noreferrer noopener">${label}</a>`;
  });

  work = work.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Only `*` marks emphasis: `_` appears inside ordinary words too often
  // (`snake_case_name`) for it to be a safe emphasis marker.
  work = work.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');

  return work.replace(
    new RegExp(`${PLACEHOLDER}(\\d+)${PLACEHOLDER}`, 'g'),
    (_match, index: string) => `<code>${codes[Number(index)]}</code>`,
  );
}

/** Strips a trailing carriage return from a line split on `\n`. */
function trimCarriageReturn(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

/**
 * Renders a Markdown body as HTML.
 *
 * The subset the notes app needs, and no more: headings, bold, italic, inline
 * code, fenced code blocks, bullet and numbered lists, block quotes, links and
 * wiki links. A wiki link becomes a span of its own rather than an anchor,
 * because the reader clicking it should follow a link *inside* their notes,
 * not leave for a web page.
 *
 * The output is a fragment, not a document, and it is safe to inject: every
 * piece of the reader's own text is escaped on the way in.
 */
export function renderMarkdown(body: string): string {
  const lines = body.split('\n');
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = trimCarriageReturn(lines[i]);

    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // A fenced code block: everything up to the closing fence is literal.
    const fence = /^```(.*)$/.exec(line);
    if (fence !== null) {
      const language = fence[1].trim();
      const code: string[] = [];
      i += 1;
      while (i < lines.length) {
        const inner = trimCarriageReturn(lines[i]);
        if (/^```\s*$/.test(inner)) {
          i += 1;
          break;
        }
        code.push(inner);
        i += 1;
      }
      const languageAttribute = language === '' ? '' : ` class="language-${escapeHtml(language)}"`;
      out.push(`<pre><code${languageAttribute}>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading !== null) {
      const level = heading[1].length;
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^>\s?/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length) {
        const inner = trimCarriageReturn(lines[i]);
        if (!/^>\s?/.test(inner)) break;
        quoted.push(inner.replace(/^>\s?/, ''));
        i += 1;
      }
      out.push(`<blockquote>${renderInline(quoted.join(' '))}</blockquote>`);
      continue;
    }

    const isBullet = /^[-*+]\s+/.test(line);
    const isOrdered = /^\d+\.\s+/.test(line);
    if (isBullet || isOrdered) {
      const tag = isOrdered ? 'ol' : 'ul';
      const items: string[] = [];
      while (i < lines.length) {
        const inner = trimCarriageReturn(lines[i]);
        const bullet = /^[-*+]\s+(.*)$/.exec(inner);
        const ordered = /^\d+\.\s+(.*)$/.exec(inner);
        if (isOrdered && ordered !== null) {
          items.push(ordered[1]);
          i += 1;
          continue;
        }
        if (!isOrdered && bullet !== null) {
          items.push(bullet[1]);
          i += 1;
          continue;
        }
        break;
      }
      const rendered = items.map((item) => `<li>${renderInline(item)}</li>`).join('');
      out.push(`<${tag}>${rendered}</${tag}>`);
      continue;
    }

    // A paragraph: consecutive lines that are not a block of their own.
    const start = i;
    const paragraph: string[] = [];
    while (i < lines.length) {
      const inner = trimCarriageReturn(lines[i]);
      if (inner.trim() === '') break;
      if (/^#{1,6}\s+/.test(inner)) break;
      if (/^```/.test(inner)) break;
      if (/^>\s?/.test(inner)) break;
      if (/^[-*+]\s+/.test(inner)) break;
      if (/^\d+\.\s+/.test(inner)) break;
      paragraph.push(inner);
      i += 1;
    }
    if (i === start) i += 1;
    if (paragraph.length > 0) {
      out.push(`<p>${renderInline(paragraph.join('\n'))}</p>`);
    }
  }

  return out.join('\n');
}

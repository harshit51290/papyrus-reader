/**
 * Typed wrappers over the notes command surface.
 *
 * Features 518 to 532, minus the two the subsystem does not have:
 * 523 (a rich-text editor) and 531 (a kanban board).
 *
 * Three rules hold across every function here, and each one exists because the
 * alternative produces a bug nobody can see:
 *
 * 1. **Object arguments only.** These cross the IPC boundary, where argument
 *    order is invisible. `{ id, params }` as two positionals is one reordering
 *    away from editing the wrong note.
 * 2. **Every response is `unknown` until parsed.** A field-by-field parser with
 *    a named error per field. A cast would move a malformed payload past the
 *    only place in the app that is still checking.
 * 3. **The browser path resolves honestly.** `npm run dev` runs with no Rust
 *    core behind it, and every notes command would reject. The reader's notes
 *    are content *they wrote*, so — the same rule the annotation and bookmark
 *    wrappers follow — they are kept for the session rather than leaving a
 *    dead button. Nothing is fabricated: the store starts empty and holds only
 *    what the reader typed in this session.
 */

import { invoke } from '@tauri-apps/api/core';
import type {
  CreateNoteParams,
  ListNotesParams,
  LinkTarget,
  Note,
  NoteExportFormat,
  NoteGraph,
  NoteId,
  NoteLink,
  NoteTemplate,
  UpdateNoteParams,
} from '@/lib/notes';
import { extractWikiLinks, isNoteId, renderMarkdown } from '@/lib/notes';

/**
 * Whether the Tauri bridge is present.
 *
 * Duplicated from `api.ts` on purpose. `api.ts` re-exports this module, so
 * importing `isTauri` back from it would close an import cycle to save a
 * two-line predicate. Both copies carry this note; if one changes, change both.
 */
function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Runs `real` when the Rust core is present, `fallback` when it is not.
 *
 * The result stays `unknown` on the way out: the caller parses it. A generic
 * helper that returned `T` would have to cast the unknown it was handed, and
 * that cast is exactly the hole the boundary parser exists to close.
 */
async function callOrFake(real: () => Promise<unknown>, fallback: () => unknown): Promise<unknown> {
  if (!isTauri()) return fallback();
  return real();
}

// ---------------------------------------------------------------------------
// Boundary parsing
// ---------------------------------------------------------------------------

function fail(field: string, expected: string): never {
  throw new Error(`notes: ${field} must be ${expected}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown, field: string): string {
  if (typeof value !== 'string') fail(field, 'a string');
  return value;
}

function optStr(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  return str(value, field);
}

function num(value: unknown, field: string): number {
  if (typeof value !== 'number' || Number.isNaN(value)) fail(field, 'a number');
  return value;
}

function optNum(value: unknown, field: string): number | null {
  if (value === null || value === undefined) return null;
  return num(value, field);
}

function bool(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') fail(field, 'a boolean');
  return value;
}

function arr(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) fail(field, 'an array');
  return value;
}

/**
 * Parses a note id.
 *
 * The brand is applied by the guard rather than by a cast, so a note id that
 * arrived empty is rejected instead of being carried through the app as a
 * valid identity.
 */
function noteId(value: unknown, field: string): NoteId {
  const raw = str(value, field);
  if (!isNoteId(raw)) fail(field, 'a non-empty string');
  return raw;
}

/** The two kinds a link target can have. */
type LinkTargetKind = 'note' | 'unresolved';

function isLinkTargetKind(value: string): value is LinkTargetKind {
  return value === 'note' || value === 'unresolved';
}

/**
 * Parses a note.
 *
 * Exported because the guard is worth testing directly: a payload the
 * renderer cannot classify is rejected rather than guessed at.
 */
export function parseNote(raw: unknown): Note {
  if (!isRecord(raw)) fail('note', 'an object');
  return {
    id: noteId(raw.id, 'note.id'),
    title: str(raw.title, 'note.title'),
    body: str(raw.body, 'note.body'),
    document_id: optStr(raw.document_id, 'note.document_id'),
    page_number: optNum(raw.page_number, 'note.page_number'),
    template: str(raw.template, 'note.template'),
    pinned: bool(raw.pinned, 'note.pinned'),
    created_at: str(raw.created_at, 'note.created_at'),
    updated_at: str(raw.updated_at, 'note.updated_at'),
  };
}

/**
 * Parses a link target.
 *
 * The union is kept: a link that resolves to a note and a link that resolves
 * to nothing are different facts, and collapsing them would hide the second
 * from the reader.
 */
export function parseLinkTarget(raw: unknown): LinkTarget {
  if (!isRecord(raw)) fail('link target', 'an object');
  const kind = str(raw.kind, 'linkTarget.kind');
  if (!isLinkTargetKind(kind)) fail('linkTarget.kind', 'note or unresolved');
  switch (kind) {
    case 'note':
      return { kind: 'note', id: noteId(raw.id, 'linkTarget.id') };
    case 'unresolved':
      return { kind: 'unresolved', title: str(raw.title, 'linkTarget.title') };
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

/** Parses one link between notes. */
export function parseNoteLink(raw: unknown): NoteLink {
  if (!isRecord(raw)) fail('note link', 'an object');
  return {
    source_id: noteId(raw.source_id, 'noteLink.source_id'),
    source_title: str(raw.source_title, 'noteLink.source_title'),
    target: parseLinkTarget(raw.target),
  };
}

/** Parses the whole graph: every note and every link between them. */
export function parseNoteGraph(raw: unknown): NoteGraph {
  if (!isRecord(raw)) fail('note graph', 'an object');
  return {
    nodes: arr(raw.nodes, 'graph.nodes').map(parseNote),
    edges: arr(raw.edges, 'graph.edges').map(parseNoteLink),
  };
}

/** Parses one template. */
export function parseNoteTemplate(raw: unknown): NoteTemplate {
  if (!isRecord(raw)) fail('note template', 'an object');
  return {
    id: str(raw.id, 'template.id'),
    label: str(raw.label, 'template.label'),
    title_suffix: str(raw.title_suffix, 'template.title_suffix'),
    body: str(raw.body, 'template.body'),
  };
}

/** The export formats the reader may ask for. */
function isExportFormat(value: string): value is NoteExportFormat {
  return value === 'markdown' || value === 'html' || value === 'text';
}

// ---------------------------------------------------------------------------
// Wire shapes
// ---------------------------------------------------------------------------

/** The create parameters in the shape the Rust command expects. */
function wireCreate(params: CreateNoteParams) {
  return {
    title: params.title ?? '',
    body: params.body ?? '',
    document_id: params.document_id ?? null,
    page_number: params.page_number ?? null,
    template: params.template ?? '',
    pinned: params.pinned ?? false,
  };
}

/**
 * The update parameters in the shape the Rust command expects.
 *
 * A field that was not mentioned is sent as `null`, which the Rust side reads
 * as "leave this alone". A field that *was* mentioned is sent as its value —
 * including an empty title, which really does clear the title.
 */
function wireUpdate(params: UpdateNoteParams) {
  return {
    title: params.title === undefined ? null : params.title,
    body: params.body === undefined ? null : params.body,
    template: params.template === undefined ? null : params.template,
    pinned: params.pinned === undefined ? null : params.pinned,
  };
}

/** The list filters in the shape the Rust command expects. */
function wireList(params: ListNotesParams) {
  return {
    document_id: params.document_id ?? null,
    pinned: params.pinned ?? null,
    query: params.query ?? '',
  };
}

// ---------------------------------------------------------------------------
// The browser preview
// ---------------------------------------------------------------------------

/**
 * The browser-preview notes.
 *
 * Session state, in the order the panel wants them: newest first. The Rust
 * core orders pinned notes first; the same rule is applied here so the panel
 * looks the same in the preview and in the app.
 */
let browserNotes: Note[] = [];
let browserSequence = 0;

/**
 * Empties the browser-preview store.
 *
 * Exported so a test can start from a known state, the way
 * `resetFakeDictionary` does for the dictionary.
 */
export function resetBrowserPreview(): void {
  browserNotes = [];
  browserSequence = 0;
}

/** A local note id. */
function localNoteId(sequence: number): NoteId {
  const id = `local-note-${sequence}`;
  if (!isNoteId(id)) throw new Error('notes: a local note id must be a non-empty string');
  return id;
}

/** The current time, in the shape the backend uses. */
function browserNow(): string {
  return new Date().toISOString();
}

function browserCreate(params: CreateNoteParams): Note {
  browserSequence += 1;
  const note: Note = {
    id: localNoteId(browserSequence),
    title: (params.title ?? '').trim(),
    body: params.body ?? '',
    document_id: params.document_id ?? null,
    page_number: params.page_number ?? null,
    template: params.template ?? '',
    pinned: params.pinned ?? false,
    created_at: browserNow(),
    updated_at: browserNow(),
  };
  browserNotes = [note, ...browserNotes];
  return note;
}

function browserGet(id: NoteId): Note {
  const note = browserNotes.find((candidate) => candidate.id === id);
  if (note === undefined) throw new Error(`Not found: note ${id}`);
  return note;
}

function browserUpdate(id: NoteId, params: UpdateNoteParams): Note {
  const note = browserGet(id);
  const updated: Note = {
    ...note,
    title: params.title === undefined ? note.title : params.title.trim(),
    body: params.body === undefined ? note.body : params.body,
    template: params.template === undefined ? note.template : params.template,
    pinned: params.pinned === undefined ? note.pinned : params.pinned,
    updated_at: browserNow(),
  };
  browserNotes = browserNotes.map((candidate) => (candidate.id === id ? updated : candidate));
  return updated;
}

function browserDelete(id: NoteId): void {
  browserGet(id);
  browserNotes = browserNotes.filter((candidate) => candidate.id !== id);
}

function browserList(params: ListNotesParams): Note[] {
  let notes = browserNotes;
  if (params.document_id !== undefined && params.document_id !== null) {
    notes = notes.filter((note) => note.document_id === params.document_id);
  }
  if (params.pinned !== undefined && params.pinned !== null) {
    notes = notes.filter((note) => note.pinned === params.pinned);
  }
  const query = (params.query ?? '').trim().toLowerCase();
  if (query !== '') {
    notes = notes.filter(
      (note) => note.title.toLowerCase().includes(query) || note.body.toLowerCase().includes(query),
    );
  }
  // Pinned first, newest first inside each group.
  return [...notes.filter((note) => note.pinned), ...notes.filter((note) => !note.pinned)];
}

/** The links that point at a note, by title. */
function browserBacklinks(id: NoteId): NoteLink[] {
  const note = browserGet(id);
  const links: NoteLink[] = [];
  for (const source of browserNotes) {
    for (const wiki of extractWikiLinks(source.body)) {
      if (wiki.target !== note.title) continue;
      links.push({
        source_id: source.id,
        source_title: source.title,
        target: { kind: 'note', id: note.id },
      });
    }
  }
  return links;
}

/** The links a note makes, resolved against the notes that exist. */
function browserOutgoing(id: NoteId): NoteLink[] {
  const note = browserGet(id);
  const links: NoteLink[] = [];
  for (const wiki of extractWikiLinks(note.body)) {
    const target = browserNotes.find((candidate) => candidate.title === wiki.target);
    links.push({
      source_id: note.id,
      source_title: note.title,
      target:
        target === undefined
          ? { kind: 'unresolved', title: wiki.target }
          : { kind: 'note', id: target.id },
    });
  }
  return links;
}

function browserGraph(): NoteGraph {
  const nodes = browserList({});
  const edges: NoteLink[] = [];
  for (const node of nodes) {
    edges.push(...browserOutgoing(node.id));
  }
  return { nodes, edges };
}

/**
 * The note for a date, created the first time it is asked for.
 *
 * The browser has no template catalogue — the Rust service owns that — so the
 * daily note starts with an empty body here and gains its skeleton in the app.
 */
function browserDaily(date: string): Note {
  const existing = browserNotes.find((note) => note.title === date && note.template === 'daily');
  if (existing !== undefined) return existing;
  return browserCreate({ title: date, body: '', template: 'daily' });
}

// ---------------------------------------------------------------------------
// The wrappers
// ---------------------------------------------------------------------------

/** Creates a note. */
export async function notesCreate(params: CreateNoteParams): Promise<Note> {
  const raw = await callOrFake(
    () => invoke('notes_create', { params: wireCreate(params) }),
    () => browserCreate(params),
  );
  return parseNote(raw);
}

/** Edits a note. */
export async function notesUpdate(params: { id: NoteId; params: UpdateNoteParams }): Promise<Note> {
  const raw = await callOrFake(
    () => invoke('notes_update', { id: params.id, params: wireUpdate(params.params) }),
    () => browserUpdate(params.id, params.params),
  );
  return parseNote(raw);
}

/** Reads one note. */
export async function notesGet(params: { id: NoteId }): Promise<Note> {
  const raw = await callOrFake(
    () => invoke('notes_get', { id: params.id }),
    () => browserGet(params.id),
  );
  return parseNote(raw);
}

/** Deletes a note and the links that pointed at it. */
export async function notesDelete(params: { id: NoteId }): Promise<void> {
  await callOrFake(
    () => invoke('notes_delete', { id: params.id }),
    () => browserDelete(params.id),
  );
}

/** Lists the notes, pinned first and newest first. */
export async function notesList(params: ListNotesParams = {}): Promise<Note[]> {
  const raw = await callOrFake(
    () => invoke('notes_list', { params: wireList(params) }),
    () => browserList(params),
  );
  return arr(raw, 'notes').map(parseNote);
}

/** The notes whose bodies link to this note. */
export async function notesBacklinks(params: { id: NoteId }): Promise<NoteLink[]> {
  const raw = await callOrFake(
    () => invoke('notes_backlinks', { id: params.id }),
    () => browserBacklinks(params.id),
  );
  return arr(raw, 'backlinks').map(parseNoteLink);
}

/** The notes this note links to. */
export async function notesOutgoingLinks(params: { id: NoteId }): Promise<NoteLink[]> {
  const raw = await callOrFake(
    () => invoke('notes_outgoing_links', { id: params.id }),
    () => browserOutgoing(params.id),
  );
  return arr(raw, 'outgoing links').map(parseNoteLink);
}

/** Every note and every link between them. */
export async function notesGraph(): Promise<NoteGraph> {
  const raw = await callOrFake(
    () => invoke('notes_graph', {}),
    () => browserGraph(),
  );
  return parseNoteGraph(raw);
}

/** The note for a date, created the first time it is asked for. */
export async function notesDaily(params: { date: string }): Promise<Note> {
  const raw = await callOrFake(
    () => invoke('notes_daily', { date: params.date }),
    () => browserDaily(params.date),
  );
  return parseNote(raw);
}

/** The templates a note can start from. */
export async function notesTemplates(): Promise<NoteTemplate[]> {
  const raw = await callOrFake(
    () => invoke('notes_templates', {}),
    () => [],
  );
  return arr(raw, 'templates').map(parseNoteTemplate);
}

/**
 * Exports notes as one document.
 *
 * The format is checked on the way *out* as well as in the Rust command: a
 * format the reader did not choose would silently write the wrong file, and
 * defaulting it to `markdown` is the quietest possible version of that bug.
 */
export async function notesExport(params: {
  ids: NoteId[];
  format: NoteExportFormat;
}): Promise<string> {
  if (!isExportFormat(params.format)) throw new Error('notes: unknown export format');
  const raw = await callOrFake(
    () => invoke('notes_export', { ids: params.ids, format: params.format }),
    () => browserExport(params.ids, params.format),
  );
  return str(raw, 'export');
}

/**
 * The browser's own export.
 *
 * The same three shapes the Rust service produces, so the preview and the app
 * write the same file. The HTML form renders the body with the same Markdown
 * renderer the preview uses.
 */
function browserExport(ids: NoteId[], format: NoteExportFormat): string {
  const notes = ids
    .map((id) => browserNotes.find((candidate) => candidate.id === id))
    .filter((note): note is Note => note !== undefined);
  const title = (note: Note) => (note.title === '' ? 'Untitled' : note.title);
  if (format === 'markdown') {
    return notes.map((note) => `# ${title(note)}\n\n${note.body}`).join('\n\n---\n\n');
  }
  if (format === 'text') {
    return notes.map((note) => `${title(note)}\n\n${note.body}`).join('\n\n---\n\n');
  }
  return notes
    .map(
      (note) =>
        `<section class="note"><h1>${escapeHtml(title(note))}</h1>${renderMarkdown(note.body)}</section>`,
    )
    .join('\n');
}

/** Escapes the characters that could change the meaning of an HTML export. */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

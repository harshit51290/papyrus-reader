/**
 * The notes panel.
 *
 * Features 518, 519, 520, 521, 522, 523, 524, 525, 526, 529, 530, 532 and 533.
 *
 * A reader's own half of the app: capture a thought about the page they are
 * on, write it in Markdown, link notes to each other with `[[Wiki Links]]`,
 * see which notes link *back* at the one they are reading, pin the important
 * ones, start a note from a template and export the lot.
 *
 * Four decisions carry the design.
 *
 * - **The body is Markdown and the preview is rendered from it.** The reader
 *   types what they mean; the panel shows what it will look like. The preview
 *   is rendered by `renderMarkdown`, which escapes everything the reader typed,
 *   so a note cannot inject markup into the panel.
 * - **A note is created when it is worth keeping, not when it is opened.** The
 *   "New note" button opens an unsaved draft; a note with neither a title nor
 *   a body is not a note, and writing one to the database would leave litter
 *   the reader has to delete.
 * - **Todos live in the body.** `- [ ]` and `- [x]` are Markdown the reader
 *   typed, so the checkboxes are derived from the body rather than kept in a
 *   list beside it ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â one source of truth, and a toggle rewrites exactly the
 *   character it should.
 * - **Backlinks and outgoing links are different questions.** "What links
 *   here" is a different list from "what does this link to", and the panel
 *   shows the first.
 */

import {
  Bell,
  BellOff,
  Bold,
  CalendarDays,
  Download,
  Italic,
  List,
  Network,
  Pin,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { save as saveFileDialog } from '@tauri-apps/plugin-dialog';
import { writeTextFile } from '@tauri-apps/plugin-fs';
import { isTauri } from '@/lib/api';
import {
  countWords,
  extractTodos,
  formatZettelId,
  isValidNote,
  renderMarkdown,
  toggleTodo,
  type Note,
  type NoteGraph,
  type NoteId,
  type NoteTemplate,
} from '@/lib/notes';
import { toggleBulletList, toggleInline, type TextEdit } from '@/lib/noteFormatting';
import {
  dueReminders,
  fromLocalInputValue,
  reminderFor,
  reminderLabel,
  toLocalInputValue,
} from '@/lib/noteReminders';
import { useNotes } from '@/store/notes';

export interface NotesPanelProps {
  /** The document the reader is looking at, for filing a note against a page. */
  documentId?: string;
  /** The page the reader is on, for filing a note against a page. */
  pageNumber?: number;
  onClose?: () => void;
}

/** What the editor is showing. */
type EditorMode = 'none' | 'new' | 'edit';

/**
 * Today's date, in the form a daily note is titled with.
 *
 * Local time, not UTC: the reader's "today" is the day they woke up on, and a
 * note titled with yesterday's date because the clock is past midnight UTC
 * would be a note nobody can find again.
 */
function todayIso(): string {
  const now = new Date();
  const year = String(now.getFullYear()).padStart(4, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * The title a template gives a note.
 *
 * The suffix is appended to whatever the reader has typed, so "Weekly sync"
 * plus the meeting template reads "Weekly sync ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â Meeting". Clicking the same
 * template twice does not append it twice, and an empty base falls back to the
 * template's own label rather than to a dangling separator.
 */
function templateTitle(template: NoteTemplate, base: string): string {
  const trimmed = base.trim();
  if (template.title_suffix === '') return trimmed;
  if (trimmed === '') return template.label;
  if (trimmed.endsWith(template.title_suffix)) return trimmed;
  return `${trimmed}${template.title_suffix}`;
}

/**
 * Writes the exported Markdown to a file.
 *
 * In the app this is the native save dialog and the file the reader names.
 * In the browser preview there is no filesystem to write to, so the file is
 * downloaded instead ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â the same bytes, a different mechanism.
 */
async function writeMarkdownFile(markdown: string, suggestedName: string): Promise<void> {
  if (isTauri()) {
    const path = await saveFileDialog({
      defaultPath: suggestedName,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (typeof path !== 'string') return;
    await writeTextFile(path, markdown);
    return;
  }
  if (typeof URL.createObjectURL !== 'function') {
    throw new Error('notes: this browser cannot write a file');
  }
  const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = suggestedName;
  anchor.click();
  URL.revokeObjectURL(url);
}

/**
 * The note graph, drawn on a circle.
 *
 * Nodes are the notes; edges are the links between them. A link that points
 * at a note which does not exist yet has no node to point at, so it is left
 * out ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â a graph that drew a line into nothing would be a picture of a
 * possibility rather than of the reader's notes.
 */
function GraphView({ graph }: { graph: NoteGraph }) {
  const size = 260;
  const centre = size / 2;
  const radius = 96;
  const positions = graph.nodes.map((node, index) => {
    const angle = (2 * Math.PI * index) / Math.max(1, graph.nodes.length) - Math.PI / 2;
    return {
      id: node.id,
      title: node.title,
      x: centre + radius * Math.cos(angle),
      y: centre + radius * Math.sin(angle),
    };
  });
  const byId = new Map(positions.map((position) => [position.id, position]));

  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label="Note graph"
      className="h-64 w-full text-muted-foreground"
    >
      {graph.edges.map((edge) => {
        if (edge.target.kind !== 'note') return null;
        const from = byId.get(edge.source_id);
        const to = byId.get(edge.target.id);
        if (from === undefined || to === undefined) return null;
        return (
          <line
            key={`${edge.source_id}-${edge.target.id}`}
            x1={from.x}
            y1={from.y}
            x2={to.x}
            y2={to.y}
            strokeWidth={1}
            className="stroke-border"
          />
        );
      })}
      {positions.map((position) => (
        <g key={position.id}>
          <circle cx={position.x} cy={position.y} r={5} className="fill-accent" />
          <text
            x={position.x}
            y={position.y + 18}
            textAnchor="middle"
            className="fill-current text-[9px]"
          >
            {position.title === '' ? 'Untitled' : position.title}
          </text>
        </g>
      ))}
    </svg>
  );
}

export function NotesPanel({ documentId, pageNumber, onClose }: NotesPanelProps) {
  const notes = useNotes((state) => state.notes);
  const backlinks = useNotes((state) => state.backlinks);
  const graph = useNotes((state) => state.graph);
  const templates = useNotes((state) => state.templates);
  const isLoading = useNotes((state) => state.isLoading);
  const error = useNotes((state) => state.error);
  const load = useNotes((state) => state.load);
  const create = useNotes((state) => state.create);
  const update = useNotes((state) => state.update);
  const remove = useNotes((state) => state.remove);
  const loadBacklinks = useNotes((state) => state.loadBacklinks);
  const loadGraph = useNotes((state) => state.loadGraph);
  const loadDaily = useNotes((state) => state.loadDaily);
  const exportMarkdown = useNotes((state) => state.exportMarkdown);
  const reminders = useNotes((state) => state.reminders);
  const setReminder = useNotes((state) => state.setReminder);
  const clearReminder = useNotes((state) => state.clearReminder);

  const [selectedId, setSelectedId] = useState<NoteId | null>(null);
  const [mode, setMode] = useState<EditorMode>('none');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [graphOpen, setGraphOpen] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  /** Where the caret should land after a formatting action replaces the body. */
  const pendingSelection = useRef<{ start: number; end: number } | null>(null);

  useEffect(() => {
    void load();
  }, [load]);

  const selected = useMemo(
    () => notes.find((note) => note.id === selectedId) ?? null,
    [notes, selectedId],
  );

  // The draft follows the note that is open. The draft is *not* reset on every
  // keystroke ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â only when the note under it changes.
  useEffect(() => {
    if (selected === null) return;
    setDraftTitle(selected.title);
    setDraftBody(selected.body);
  }, [selected]);

  const todos = useMemo(() => extractTodos(draftBody), [draftBody]);
  const wordCount = useMemo(() => countWords(draftBody), [draftBody]);

  const reminderRows = useMemo(
    () => dueReminders(reminders, notes, new Date()),
    [reminders, notes],
  );
  const selectedReminder = selectedId === null ? undefined : reminderFor(reminders, selectedId);

  // The caret is restored after a formatting action replaces the body; the
  // effect fires once per body change and consumes the pending position.
  useEffect(() => {
    const el = bodyRef.current;
    if (el === null || pendingSelection.current === null) return;
    el.selectionStart = pendingSelection.current.start;
    el.selectionEnd = pendingSelection.current.end;
    pendingSelection.current = null;
  }, [draftBody]);

  /** Applies a pure formatting action to the current selection. */
  function applyFormat(edit: (body: string, start: number, end: number) => TextEdit) {
    const el = bodyRef.current;
    const start = el?.selectionStart ?? draftBody.length;
    const end = el?.selectionEnd ?? draftBody.length;
    const result = edit(draftBody, start, end);
    pendingSelection.current = { start: result.selectionStart, end: result.selectionEnd };
    setDraftBody(result.body);
  }

  function selectNote(id: NoteId) {
    setSelectedId(id);
    setMode('edit');
    void loadBacklinks(id);
  }

  function handleNew() {
    setSelectedId(null);
    setMode('new');
    setDraftTitle('');
    setDraftBody('');
  }

  function handleTemplate(template: NoteTemplate) {
    setSelectedId(null);
    setMode('new');
    setDraftTitle(templateTitle(template, mode === 'new' ? draftTitle : ''));
    setDraftBody(template.body);
  }

  async function handleDaily() {
    const note = await loadDaily(todayIso());
    if (note === undefined) return;
    selectNote(note.id);
  }

  async function handleSave() {
    if (!isValidNote({ title: draftTitle, body: draftBody })) return;
    if (mode === 'new') {
      const note = await create({
        title: draftTitle,
        body: draftBody,
        document_id: documentId ?? null,
        page_number: pageNumber ?? null,
      });
      if (note === undefined) return;
      setSelectedId(note.id);
      setMode('edit');
      void loadBacklinks(note.id);
      return;
    }
    if (mode === 'edit' && selectedId !== null) {
      await update(selectedId, { title: draftTitle, body: draftBody });
    }
  }

  async function handleDelete() {
    if (selectedId === null) return;
    await remove(selectedId);
    setSelectedId(null);
    setMode('none');
    setDraftTitle('');
    setDraftBody('');
  }

  async function handleTogglePin(note: Note) {
    await update(note.id, { pinned: !note.pinned });
  }

  function handleToggleTodo(index: number) {
    setDraftBody(toggleTodo(draftBody, index));
  }

  async function handleGraph() {
    const next = !graphOpen;
    setGraphOpen(next);
    if (next) void loadGraph();
  }

  async function handleExport() {
    setExportError(null);
    try {
      const markdown = await exportMarkdown(notes.map((note) => note.id));
      await writeMarkdownFile(markdown, 'notes.md');
    } catch (e) {
      setExportError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <aside
      aria-label="Notes"
      className="flex h-full w-[32rem] shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-lg"
    >
      <div className="flex items-center justify-between border-b border-border px-4 py-2">
        <h2 className="text-sm font-medium text-foreground">Notes</h2>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void handleGraph()}
            aria-label="Show note graph"
            aria-pressed={graphOpen}
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Network className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => void handleExport()}
            aria-label="Export notes as Markdown"
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Download className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          </button>
          {onClose !== undefined && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close notes panel"
              className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-2">
        <button
          type="button"
          onClick={handleNew}
          aria-label="New note"
          className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-foreground hover:bg-muted"
        >
          <Plus className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          New
        </button>
        <button
          type="button"
          onClick={() => void handleDaily()}
          aria-label="Open today's note"
          className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-foreground hover:bg-muted"
        >
          <CalendarDays className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Daily
        </button>
        {templates.map((template) => (
          <button
            key={template.id}
            type="button"
            onClick={() => handleTemplate(template)}
            aria-label={`Start a ${template.label} note`}
            className="rounded-md border border-border px-2 py-1 text-xs text-foreground hover:bg-muted"
          >
            {template.label}
          </button>
        ))}
      </div>

      <div className="scrollbar-slim max-h-48 min-h-0 overflow-y-auto border-b border-border">
        {isLoading && <p className="px-3 py-2 text-xs text-muted-foreground">Loading...</p>}

        {error !== null && (
          <p role="alert" className="px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        )}

        {!isLoading && notes.length === 0 && (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            No notes yet. Write one with New note.
          </p>
        )}

        <ul>
          {notes.map((note) => (
            <li
              key={note.id}
              className="flex items-center gap-1 border-b border-border-subtle px-2 py-1 last:border-b-0"
            >
              <button
                type="button"
                onClick={() => selectNote(note.id)}
                aria-current={note.id === selectedId ? 'true' : undefined}
                className="min-w-0 flex-1 text-left"
              >
                <span className="block truncate text-xs text-foreground">
                  {note.title === '' ? 'Untitled' : note.title}
                </span>
                <span className="block text-[10px] text-muted-foreground">
                  {countWords(note.body)} words
                </span>
              </button>
              <button
                type="button"
                onClick={() => void handleTogglePin(note)}
                aria-label={note.pinned ? 'Unpin note' : 'Pin note'}
                aria-pressed={note.pinned}
                className="rounded p-1 text-muted-foreground hover:text-foreground"
              >
                <Pin
                  className="h-3.5 w-3.5"
                  strokeWidth={1.5}
                  aria-hidden
                  fill={note.pinned ? 'currentColor' : 'none'}
                />
              </button>
            </li>
          ))}
        </ul>
      </div>

      {graphOpen && (
        <section aria-label="Note graph" className="border-b border-border px-3 py-2">
          <GraphView graph={graph} />
        </section>
      )}

      {mode !== 'none' && (
        <div className="scrollbar-slim flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-2">
          {selected !== null && (
            <p className="text-[10px] text-muted-foreground">
              {formatZettelId(selected.created_at)}
            </p>
          )}

          <input
            type="text"
            value={draftTitle}
            onChange={(event) => setDraftTitle(event.target.value)}
            aria-label="Note title"
            placeholder="Title"
            className="w-full rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground"
          />

          {/* Feature 523: the formatting row. Markup toggles, never stacks. */}
          <div className="flex items-center gap-1" role="toolbar" aria-label="Formatting">
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() =>
                applyFormat((body, start, end) => toggleInline(body, start, end, '**'))
              }
              aria-label="Bold"
              title="Bold (wrap in **)"
              className="rounded-md border border-border p-1 text-foreground hover:bg-muted"
            >
              <Bold className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden />
            </button>
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => applyFormat((body, start, end) => toggleInline(body, start, end, '*'))}
              aria-label="Italic"
              title="Italic (wrap in *)"
              className="rounded-md border border-border p-1 text-foreground hover:bg-muted"
            >
              <Italic className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden />
            </button>
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => applyFormat(toggleBulletList)}
              aria-label="Bulleted list"
              title="Toggle a bulleted list on the selected lines"
              className="rounded-md border border-border p-1 text-foreground hover:bg-muted"
            >
              <List className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
            </button>
          </div>

          <textarea
            ref={bodyRef}
            value={draftBody}
            onChange={(event) => setDraftBody(event.target.value)}
            aria-label="Note body"
            rows={6}
            placeholder="Write in Markdown. Link notes with [[Wiki Links]]."
            className="w-full resize-y rounded-md border border-border bg-background px-2 py-1 font-mono text-xs text-foreground"
          />

          {todos.length > 0 && (
            <section aria-label="Todos">
              <h3 className="text-[10px] uppercase tracking-wide text-muted-foreground">Todos</h3>
              <ul>
                {todos.map((todo) => (
                  <li key={todo.index}>
                    <label className="flex items-center gap-2 text-xs text-foreground">
                      <input
                        type="checkbox"
                        checked={todo.done}
                        onChange={() => handleToggleTodo(todo.index)}
                        aria-label={`Todo: ${todo.text}`}
                      />
                      <span>{todo.text}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section>
            <h3 className="text-[10px] uppercase tracking-wide text-muted-foreground">Preview</h3>
            <div
              aria-label="Note preview"
              className="rounded-md border border-border bg-elevated px-2 py-1 text-xs text-foreground"
              dangerouslySetInnerHTML={{ __html: renderMarkdown(draftBody) }}
            />
          </section>

          <p className="text-[10px] text-muted-foreground">{wordCount} words</p>

          {backlinks.length > 0 && (
            <section aria-label="Backlinks">
              <h3 className="text-[10px] uppercase tracking-wide text-muted-foreground">
                Links here
              </h3>
              <ul>
                {backlinks.map((link) => (
                  <li key={link.source_id}>
                    <button
                      type="button"
                      onClick={() => selectNote(link.source_id)}
                      className="text-left text-xs text-accent hover:underline"
                    >
                      {link.source_title}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Feature 533: one reminder per note, device-local. */}
          <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
            <Bell className="h-3 w-3" aria-hidden />
            <label className="sr-only" htmlFor="note-reminder">
              Reminder for this note
            </label>
            <input
              id="note-reminder"
              type="datetime-local"
              aria-label="Reminder for this note"
              value={
                selected !== null && selectedReminder !== undefined
                  ? toLocalInputValue(selectedReminder.remindAt)
                  : ''
              }
              onChange={(event) => {
                if (selected === null) return;
                const iso = fromLocalInputValue(event.target.value);
                if (iso === null) clearReminder(selected.id);
                else setReminder(selected.id, iso);
              }}
              className="rounded-md border border-border bg-background px-1.5 py-0.5 text-[10px] text-foreground"
            />
            {selectedReminder !== undefined && (
              <button
                type="button"
                aria-label="Clear reminder for this note"
                onClick={() => selected !== null && clearReminder(selected.id)}
                className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <BellOff className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSave()}
              aria-label="Save note"
              className="rounded-md border border-border px-2 py-1 text-xs text-foreground hover:bg-muted"
            >
              Save
            </button>
            {selectedId !== null && (
              <button
                type="button"
                onClick={() => void handleDelete()}
                aria-label="Delete note"
                className="rounded-md border border-border px-2 py-1 text-xs text-destructive hover:bg-muted"
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Feature 533: the reminders, with an honest empty state. */}
      <section aria-label="Reminders" className="border-t border-border px-3 py-2">
        <h3 className="text-[10px] uppercase tracking-wide text-muted-foreground">Reminders</h3>
        {reminderRows.length === 0 ? (
          <p className="mt-1 text-[10px] text-muted-foreground">
            No reminders set - open a note and pick a date at the bottom of the editor.
          </p>
        ) : (
          <ul className="mt-1 space-y-1">
            {reminderRows.map((row) => (
              <li key={row.noteId} className="flex items-center gap-2 text-[11px]">
                <span className={row.due ? 'text-destructive' : 'text-foreground'}>
                  {row.title}
                </span>
                <span className="text-[10px] text-muted-foreground">
                  {reminderLabel(row.remindAt, new Date())}
                </span>
                <button
                  type="button"
                  aria-label={`Clear reminder for ${row.title}`}
                  onClick={() => clearReminder(row.noteId as NoteId)}
                  className="ml-auto rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <BellOff className="h-3 w-3" strokeWidth={1.5} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {exportError !== null && (
        <p role="alert" className="border-t border-border px-3 py-2 text-xs text-destructive">
          {exportError}
        </p>
      )}
    </aside>
  );
}

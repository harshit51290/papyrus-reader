/**
 * The notes Zustand store.
 *
 * Features 518, 519, 520, 521 and 522: the panel's state, the daily
 * note, the templates and the pinning.
 *
 * The shape follows `useDictionary`: a store holding loaded data,
 * `isLoading`, `error`, an `isBrowserOnly` flag, and explicit actions that
 * call the API layer. The API wrappers in `@/lib/notesApi` carry the boundary
 * validation; this store carries only session state and never touches
 * `invoke`.
 *
 * `isBrowserOnly` is initialised from `isTauri()` and never flips mid-session:
 * the Rust core either exists when the page loads or it does not, and a panel
 * that changes its mind about durability mid-read is worse than one that is
 * honest from the start.
 */

import { create } from 'zustand';
import {
  notesBacklinks,
  notesCreate,
  notesDaily,
  notesDelete,
  notesExport,
  notesGraph,
  notesList,
  notesTemplates,
  notesUpdate,
} from '@/lib/notesApi';
import { isTauri } from '@/lib/api';
import {
  loadReminders,
  removeReminder,
  saveReminders,
  upsertReminder,
  type NoteReminder,
} from '@/lib/noteReminders';
import type {
  CreateNoteParams,
  ListNotesParams,
  Note,
  NoteGraph,
  NoteId,
  NoteLink,
  NoteTemplate,
  UpdateNoteParams,
} from '@/lib/notes';

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** The empty graph, so the panel never has to check for one. */
const EMPTY_GRAPH: NoteGraph = { nodes: [], edges: [] };

export interface NotesState {
  /** Every note the reader has, pinned first and newest first. */
  notes: Note[];
  /** The notes whose bodies link to the note the reader is reading. */
  backlinks: NoteLink[];
  /** Every note and every link between them. */
  graph: NoteGraph;
  /** The templates a note can start from. */
  templates: NoteTemplate[];
  isLoading: boolean;
  error: string | null;
  isBrowserOnly: boolean;
  /**
   * Device-local reminders, one per note (feature 533).
   *
   * Stored in `localStorage`, not in the notes database — the backend knows
   * nothing about them, they are not synced, and clearing the app's data
   * clears them.
   */
  reminders: NoteReminder[];

  /**
   * Loads the notes and the templates.
   *
   * `params` narrows the list; the store does not know which document the
   * reader is looking at, so the caller says.
   */
  load: (params?: ListNotesParams) => Promise<void>;

  /**
   * Creates a note and adopts it into the list.
   *
   * Resolves to `undefined` on failure, with the reason in `error`. The return
   * is nullable because a note that failed to be created does not exist, and a
   * `Promise<Note>` would make the caller act on a note the backend never
   * made.
   */
  create: (params: CreateNoteParams) => Promise<Note | undefined>;

  /** Edits a note and puts the new version into the list. */
  update: (id: NoteId, params: UpdateNoteParams) => Promise<Note | undefined>;

  /** Deletes a note and drops it from the list. */
  remove: (id: NoteId) => Promise<void>;

  /**
   * Loads the notes that link to `id`.
   *
   * Guards against a stale response overwriting a newer one, the same way
   * `useDictionary.lookup` does. A reader typing in one note and then clicking
   * another fires two loads; whichever resolves last would win, and the
   * backlinks list would describe the note they left behind.
   */
  loadBacklinks: (id: NoteId) => Promise<void>;

  /** Loads the whole graph, for the graph view. */
  loadGraph: () => Promise<void>;

  /**
   * Opens the note for a date, creating it the first time it is asked for.
   *
   * The same date always returns the same note, so the "daily note" button is
   * a place the reader returns to rather than a way of making a new note every
   * morning.
   */
  loadDaily: (date: string) => Promise<Note | undefined>;

  /** Exports the given notes as one Markdown document. */
  exportMarkdown: (ids: NoteId[]) => Promise<string>;

  /**
   * Sets (or replaces) the reminder for one note (feature 533).
   *
   * Device-local; see `reminders`. The due time is an ISO instant.
   */
  setReminder: (noteId: NoteId, remindAt: string) => void;

  /** Clears the reminder for one note, if there is one (feature 533). */
  clearReminder: (noteId: NoteId) => void;
}

/**
 * The latest list request's token.
 *
 * Module-level rather than in the store: it guards against a race, not
 * against a re-render.
 */
let listToken = 0;

/** The latest backlinks request's token. Same reasoning as {@link listToken}. */
let backlinkToken = 0;

/** The place reminders persist, when there is one. */
function reminderStorage(): Storage | undefined {
  return typeof window !== 'undefined' && window.localStorage ? window.localStorage : undefined;
}

export const useNotes = create<NotesState>()((set, get) => ({
  notes: [],
  backlinks: [],
  graph: EMPTY_GRAPH,
  templates: [],
  isLoading: false,
  error: null,
  isBrowserOnly: !isTauri(),
  reminders: loadReminders(reminderStorage()),

  load: async (params = {}) => {
    const token = ++listToken;
    set({ isLoading: true, error: null });
    try {
      const [notes, templates] = await Promise.all([notesList(params), notesTemplates()]);
      // Only the newest load may write. A stale response is dropped, not
      // queued: the reader has already moved on.
      if (token !== listToken) return;
      set({ notes, templates, isLoading: false });
    } catch (e) {
      if (token !== listToken) return;
      set({ error: message(e), isLoading: false });
    }
  },

  create: async (params) => {
    try {
      const note = await notesCreate(params);
      set({ notes: [note, ...get().notes], error: null });
      return note;
    } catch (e) {
      set({ error: message(e) });
      return undefined;
    }
  },

  update: async (id, params) => {
    try {
      const note = await notesUpdate({ id, params });
      set({ notes: get().notes.map((candidate) => (candidate.id === id ? note : candidate)) });
      return note;
    } catch (e) {
      set({ error: message(e) });
      return undefined;
    }
  },

  remove: async (id) => {
    try {
      await notesDelete({ id });
      // A reminder for a note that no longer exists is a ghost alarm (feature 533).
      const remaining = removeReminder(get().reminders, id);
      saveReminders(reminderStorage(), remaining);
      const isLinked = (link: { source_id: string; target: { kind: string; id?: string } }) =>
        link.source_id === id || (link.target.kind === 'note' && link.target.id === id);
      set({
        notes: get().notes.filter((note) => note.id !== id),
        backlinks: get().backlinks.filter((link) => !isLinked(link)),
        graph: {
          nodes: get().graph.nodes.filter((note) => note.id !== id),
          edges: get().graph.edges.filter((edge) => !isLinked(edge)),
        },
        reminders: remaining,
      });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  loadBacklinks: async (id) => {
    const token = ++backlinkToken;
    try {
      const backlinks = await notesBacklinks({ id });
      if (token !== backlinkToken) return;
      set({ backlinks });
    } catch (e) {
      if (token !== backlinkToken) return;
      set({ error: message(e) });
    }
  },

  loadGraph: async () => {
    const token = ++backlinkToken;
    try {
      const graph = await notesGraph();
      if (token !== backlinkToken) return;
      set({ graph });
    } catch (e) {
      if (token !== backlinkToken) return;
      set({ error: message(e) });
    }
  },

  loadDaily: async (date) => {
    set({ isLoading: true, error: null });
    try {
      const note = await notesDaily({ date });
      const known = get().notes.some((candidate) => candidate.id === note.id);
      set({
        notes: known ? get().notes : [note, ...get().notes],
        isLoading: false,
      });
      return note;
    } catch (e) {
      set({ error: message(e), isLoading: false });
      return undefined;
    }
  },

  exportMarkdown: async (ids) => notesExport({ ids, format: 'markdown' }),

  setReminder: (noteId, remindAt) => {
    const reminders = upsertReminder(get().reminders, { noteId, remindAt });
    saveReminders(reminderStorage(), reminders);
    set({ reminders });
  },

  clearReminder: (noteId) => {
    const reminders = removeReminder(get().reminders, noteId);
    saveReminders(reminderStorage(), reminders);
    set({ reminders });
  },
}));

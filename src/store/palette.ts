/**
 * The command palette's store (features 577–581).
 *
 * Document-scoped, like the annotation and bookmark hooks, and for the same
 * reasons: the list belongs to one PDF, and a palette still offering the
 * previous document's highlights after the reader closed it is worse than an
 * empty one.
 *
 * It holds state, not behaviour: which commands exist, what the reader has
 * typed, and which commands they have run recently. Every decision about *what
 * to show* is a pure function in `@/lib/palette`, so it can be tested without a
 * DOM; this file is the place where "the reader opened it" turns into a fetch.
 *
 * `Ctrl+K` is handled here rather than in the component so that anything can
 * open the palette without the component being mounted and without a prop
 * threaded down from the orchestrator.
 */

import { create } from 'zustand';
import { useReader } from '@/store/reader';
import { listAnnotations, listBookmarks } from '@/lib/api';
import { isLive } from '@/lib/annotations';
import { isListed } from '@/lib/bookmarks';
import {
  bookmarkTarget,
  buildCommands,
  highlightTarget,
  paletteCommands,
  rankCommands,
  resultCommands,
  touchRecent,
  type BookmarkTarget,
  type Command,
  type CommandSources,
  type HighlightTarget,
  type PaletteContext,
  type PaletteResults,
} from '@/lib/palette';

/** The keyboard chord that opens the palette. */
export const PALETTE_SHORTCUT = 'k';

/** How the palette is told the chord was pressed. */
export interface PaletteShortcutEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

/**
 * Whether an event is the palette's chord.
 *
 * `Cmd` on macOS and `Ctrl` everywhere else, and never both required: the
 * WebKit build on macOS reports `ctrlKey` for Ctrl-click and `metaKey` for Cmd,
 * so requiring the platform's own modifier would break the other.
 *
 * Alt is rejected because Alt-K is an input-method and window-manager chord on
 * several desktops; taking it would leave the reader unable to type that
 * letter combination anywhere.
 */
export function isPaletteShortcut(event: PaletteShortcutEvent): boolean {
  if (event.altKey) return false;
  if (event.key.toLowerCase() !== PALETTE_SHORTCUT) return false;
  return event.ctrlKey || event.metaKey;
}

/** Which kind of row a palette entry is, for grouping and for the empty state. */
export interface PaletteState {
  /** Whether the palette is on screen. */
  open: boolean;
  /** What the reader has typed. */
  query: string;
  /** The document's standing command list, rebuilt when the document changes. */
  commands: readonly Command[];
  /** Which of them survive the query, in the order they are shown. */
  results: PaletteResults;
  /** The index of the highlighted row, clamped to the current results. */
  selected: number;
  /** Command ids, most recently run first. */
  recents: readonly string[];
  /** The open document, or null when the library is showing. */
  context: PaletteContext | null;
  /** Whether this document's highlights and bookmarks are still being fetched. */
  loading: boolean;

  /** Opens the palette, refreshing the document's targets first. */
  show: () => Promise<void>;
  /** Closes the palette and clears the query. */
  hide: () => void;
  /** Opens or closes, for the chord. */
  toggle: () => Promise<void>;
  setQuery: (query: string) => void;
  /** Moves the selection by `delta`, stopping at the ends. */
  moveSelection: (delta: number) => void;
  /** Selects a row by index, ignoring one that is not there. */
  select: (index: number) => void;
  /** Runs a command: navigates, records it as recent, and closes. */
  run: (command: Command) => void;
  /** Runs the highlighted row, if there is one. */
  runSelected: () => void;
  /** Forgets every recent command. */
  clearRecents: () => void;
  /** Re-reads the open document's highlights and bookmarks. */
  refresh: () => Promise<void>;
}

interface DocumentTargets {
  readonly highlights: readonly HighlightTarget[];
  readonly bookmarks: readonly BookmarkTarget[];
}

const NO_TARGETS: DocumentTargets = { highlights: [], bookmarks: [] };

/**
 * The reader facts the palette needs, read through one function.
 *
 * `setPage` is the only thing the palette does to the reader store. Reading the
 * page count and the document through `getState()` rather than through a
 * subscription is deliberate: the palette is a modal that opens on demand, so it
 * re-reads when it opens instead of holding a second copy of view state that
 * could go stale while it is closed.
 */
function readerContext(): PaletteContext {
  const reader = useReader.getState();
  return {
    documentId: reader.document?.id ?? null,
    pageCount: reader.pageCount,
    currentPage: reader.page,
  };
}

/**
 * Ranks the current command list against the current query.
 *
 * Every caller goes through here, so the selection clamp and the results can
 * never disagree: there is one place where "what is shown" is computed.
 */
function derive(state: PaletteState): Pick<PaletteState, 'results' | 'selected'> {
  const commands = paletteCommands(state.commands, state.query, state.context);
  const results = rankCommands(commands, state.query, state.recents, {
    loading: state.loading,
  });
  return { results, selected: clamp(state.selected, resultCommands(results).length) };
}

/**
 * Keeps the selection inside the list.
 *
 * Two rows vanish from under a held selection whenever the reader types, so a
 * selection of 7 against a now-2-row list would put Enter on nothing — and the
 * keyboard path has no mouse to fall back on.
 */
function clamp(index: number, length: number): number {
  if (length === 0) return 0;
  return Math.min(Math.max(index, 0), length - 1);
}

/** Reads the open document's highlights and bookmarks, dropping unusable rows. */
async function loadTargets(context: PaletteContext): Promise<DocumentTargets> {
  if (!context.documentId) return NO_TARGETS;

  const [annotations, bookmarks] = await Promise.all([
    listAnnotations(context.documentId),
    listBookmarks(context.documentId),
  ]);

  return {
    highlights: annotations
      .filter(isLive)
      .map(highlightTarget)
      .filter((target): target is HighlightTarget => target !== null),
    bookmarks: bookmarks
      .filter(isListed)
      .map(bookmarkTarget)
      .filter((target): target is BookmarkTarget => target !== null),
  };
}

export const usePalette = create<PaletteState>((set, get) => ({
  open: false,
  query: '',
  commands: [],
  results: { kind: 'empty', query: '' },
  selected: 0,
  recents: [],
  context: null,
  loading: false,

  refresh: async () => {
    const context = readerContext();
    set({ context, loading: true });

    let targets: DocumentTargets = NO_TARGETS;
    try {
      targets = await loadTargets(context);
    } catch {
      // A palette that cannot list the document's marks is still a working
      // palette for page navigation, so a failed read degrades to the page
      // commands rather than blocking the shortcut entirely.
      targets = NO_TARGETS;
    }

    // The reader may have closed or changed document while this was in flight.
    // Writing now would attach the previous book's highlights to the next one,
    // which is the exact failure the document-scoped design exists to prevent.
    const current = readerContext();
    if (current.documentId !== context.documentId) {
      // Drop the stale row rather than leaving `loading` true with nothing on
      // screen: a palette stuck on "Loading…" is worse than an empty one,
      // because it looks like the backend is slow rather than wrong.
      set({ context: current, commands: [], loading: false });
      set((state) => derive(state));
      return;
    }

    const sources: CommandSources = { context: current, ...targets };
    set({
      context: current,
      commands: buildCommands(sources),
      loading: false,
    });
    set((state) => derive(state));
  },

  show: async () => {
    set({ open: true, query: '', selected: 0 });
    await get().refresh();
  },

  hide: () => set({ open: false, query: '', selected: 0 }),

  toggle: async () => {
    if (get().open) get().hide();
    else await get().show();
  },

  setQuery: (query) => {
    set({ query });
    // Selection starts at the top on every keystroke: keeping index 7 while the
    // list re-ranks under the reader's fingers means Enter runs whatever landed
    // in position 7, not what was highlighted.
    set({ selected: 0 });
    set((state) => derive(state));
  },

  moveSelection: (delta) => {
    const length = resultCommands(get().results).length;
    if (length === 0) return;
    set({ selected: clamp(get().selected + delta, length) });
  },

  select: (index) => {
    const length = resultCommands(get().results).length;
    if (index < 0 || index >= length) return;
    set({ selected: index });
  },

  run: (command) => {
    switch (command.action.kind) {
      case 'goto-page':
      case 'goto-highlight':
      case 'goto-bookmark':
        useReader.getState().setPage(command.action.page.value);
        break;
      case 'toggle-overview':
        // Entering records the strategy the reader came from; leaving returns to
        // it, so the grid is never a trap and a spread survives the round-trip.
        useReader.getState().layout.kind === 'overview'
          ? useReader.getState().leaveOverview()
          : useReader.getState().setStrategy('overview');
        break;
      default: {
        const _exhaustive: never = command.action;
        return _exhaustive;
      }
    }

    set((state) => ({ recents: touchRecent(state.recents, command.id), open: false, query: '' }));
    set((state) => derive(state));
  },

  runSelected: () => {
    const state = get();
    const command = resultCommands(state.results)[state.selected];
    if (!command) return;
    get().run(command.command);
  },

  clearRecents: () => {
    set({ recents: [] });
    set((state) => derive(state));
  },
}));

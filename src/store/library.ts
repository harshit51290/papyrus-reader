/**
 * The library store: the documents, the collections, the tags, the filters and
 * the selection.
 *
 * One store for the whole library surface, because the parts are not
 * independent: a filter narrows the list, a selection is a set of ids *in*
 * that list, and a batch action acts on the selection. Three stores would mean
 * three copies of the "which request answered last" guard and three chances
 * for the selection to describe a list that is no longer on screen.
 *
 * The shape follows the rest of the app: loaded data, `isLoading`, `error`, an
 * `isBrowserOnly` flag, and explicit actions that call the API layer. The API
 * wrappers in `@/lib/libraryApi` carry the boundary validation; this store
 * carries only session state and never touches `invoke`.
 */

import { create } from 'zustand';
import { listDocuments, libraryStats, isTauri, type Document, type LibraryStats } from '@/lib/api';
import {
  libraryBatchDelete,
  libraryBatchMove,
  libraryBatchTag,
  libraryCreateCollection,
  libraryCreateTag,
  libraryDeleteCollection,
  libraryDeleteTag,
  libraryExportQueue,
  libraryExtendedStats,
  libraryFindDuplicates,
  libraryHideDocument,
  libraryListCollections,
  libraryListFiltered,
  libraryListTags,
  libraryListTrash,
  libraryMergeDuplicates,
  libraryPinDocument,
  libraryPurgeDocument,
  libraryReadingGoals,
  libraryReadingStreak,
  libraryRenameCollection,
  libraryRenameTag,
  libraryRestoreDocument,
  librarySetFavorite,
  librarySetReadStatus,
  librarySetReadingGoal,
  librarySetRating,
  libraryStorageUsage,
  libraryTrashDocument,
  type Collection,
  type CollectionNode,
  type DuplicateGroup,
  type ExportJob,
  type ExtendedLibraryStats,
  type Goals,
  type LibraryFilter,
  type LibraryItem,
  type StorageUsage,
  type Tag,
} from '@/lib/libraryApi';

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** How the library is laid out. */
export type LibraryView = 'grid' | 'list' | 'table';

export const LIBRARY_VIEWS: readonly LibraryView[] = ['grid', 'list', 'table'] as const;

/**
 * The columns the library can be ordered by.
 *
 * A closed set, and the same one the Rust side whitelists: the sort key
 * crosses the IPC boundary and names a SQL column there, so the two lists
 * have to be the same list.
 */
export const LIBRARY_SORT_FIELDS = [
  'title',
  'author',
  'created_at',
  'updated_at',
  'last_read_at',
  'progress',
  'rating',
  'file_size',
  'pages',
] as const;

/** A column the library can be ordered by. */
export type LibrarySortField = (typeof LIBRARY_SORT_FIELDS)[number];

/** Which way the order runs. */
export type LibrarySortDirection = 'asc' | 'desc';

/** A label for a sort column, for the reader. */
export const LIBRARY_SORT_LABELS: Record<LibrarySortField, string> = {
  title: 'Title',
  author: 'Author',
  created_at: 'Date added',
  updated_at: 'Date updated',
  last_read_at: 'Date read',
  progress: 'Progress',
  rating: 'Rating',
  file_size: 'Size',
  pages: 'Pages',
};

export interface LibraryState {
  /** Every document in the library, trash excluded. */
  documents: Document[];
  /** The base counters the older `library_stats` command reports. */
  stats: LibraryStats | null;
  isLoading: boolean;
  error: string | null;
  /** True when the app is running in a browser with no Rust core behind it. */
  isBrowserOnly: boolean;

  // ── The library surface ──────────────────────────────────────────────

  /** The documents the current filters and sort produce, with their flags. */
  items: LibraryItem[];
  /** The collections, as a forest. */
  collections: CollectionNode[];
  /** The tags, with their document counts. */
  tags: Tag[];
  /** The filters narrowing the list. A set, combined with AND. */
  filters: LibraryFilter[];
  /** The column the list is ordered by. */
  sortField: LibrarySortField;
  /** Which way the order runs. */
  sortDirection: LibrarySortDirection;
  /** How the list is laid out. */
  view: LibraryView;
  /** The ids the reader has selected. */
  selected: string[];
  /** The documents in the trash. */
  trash: LibraryItem[];
  /** The groups of documents that share a content hash. */
  duplicates: DuplicateGroup[];
  /**
   * The exports the TTS side recorded, as the audiobook shelf shows them.
   * Feature 332.
   */
  audiobooks: ExportJob[];
  /** The statistics panel's data. */
  extendedStats: ExtendedLibraryStats | null;
  /** The reader's reading goal, and today's progress towards it. */
  goals: Goals | null;
  /** The reading streak: the days, and the runs they make. */
  streak: ExtendedLibraryStats['streak'] | null;
  /** What the library is using on disk. */
  storage: StorageUsage | null;
  /** True while the panel's own list is loading. */
  isLoadingItems: boolean;
  /** True while the shelf's list is loading. */
  isLoadingAudiobooks: boolean;

  /** Reloads the documents and the base counters. */
  refresh: () => Promise<void>;
  /** Reloads the panel's list, under the current filters and sort. */
  loadItems: () => Promise<void>;
  /** Reloads the collections tree. */
  loadCollections: () => Promise<void>;
  /** Reloads the tags. */
  loadTags: () => Promise<void>;
  /** Reloads the trash. */
  loadTrash: () => Promise<void>;
  /** Reloads the duplicate groups. */
  loadDuplicates: () => Promise<void>;
  /** Reloads the audiobook shelf. */
  loadAudiobooks: () => Promise<void>;
  /** Reloads the statistics, the goal and the streak. */
  loadStats: () => Promise<void>;
  /** Reloads the storage accounting. */
  loadStorage: () => Promise<void>;

  /** Replaces the filters and reloads the list. */
  setFilters: (filters: LibraryFilter[]) => Promise<void>;
  /** Adds a filter, or removes it when it is already there. */
  toggleFilter: (filter: LibraryFilter) => Promise<void>;
  /** Removes every filter. */
  clearFilters: () => Promise<void>;
  /** Sets the order and reloads the list. */
  setSort: (field: LibrarySortField, direction: LibrarySortDirection) => Promise<void>;
  /** Sets how the list is laid out. */
  setView: (view: LibraryView) => void;

  /** Selects or deselects one document. */
  toggleSelected: (id: string) => void;
  /** Selects every document in the current list. */
  selectAll: () => void;
  /** Deselects everything. */
  clearSelection: () => void;

  /** Stars or unstars a document. */
  setFavorite: (id: string, favorite: boolean) => Promise<void>;
  /** Pins a document above the rest. */
  pin: (id: string, pinned: boolean) => Promise<void>;
  /** Hides a document from the library. */
  hide: (id: string, hidden: boolean) => Promise<void>;
  /** Sets a document's rating. */
  setRating: (id: string, rating: number) => Promise<void>;
  /** Sets a document's read status. */
  setReadStatus: (id: string, status: string) => Promise<void>;
  /** Moves a document to the trash. */
  trashDocument: (id: string) => Promise<void>;
  /** Takes a document out of the trash. */
  restoreDocument: (id: string) => Promise<void>;
  /** Deletes a document for good. */
  purgeDocument: (id: string) => Promise<void>;

  /** Creates a collection and reloads the tree. */
  createCollection: (name: string, parentId?: string | null) => Promise<void>;
  /** Renames a collection and reloads the tree. */
  renameCollection: (id: string, name: string) => Promise<void>;
  /** Deletes a collection, unfiling its documents. */
  deleteCollection: (id: string) => Promise<void>;
  /** Creates a tag and reloads the tags. */
  createTag: (name: string) => Promise<void>;
  /** Renames a tag and reloads the tags. */
  renameTag: (id: string, name: string) => Promise<void>;
  /** Deletes a tag, untagging its documents. */
  deleteTag: (id: string) => Promise<void>;

  /** Tags the selected documents. */
  batchTag: (tag: string) => Promise<void>;
  /** Moves the selected documents to the trash. */
  batchDelete: () => Promise<void>;
  /** Moves the selected documents into a collection. */
  batchMove: (collectionId: string) => Promise<void>;
  /** Merges duplicates into one document. */
  mergeDuplicates: (keepId: string, removeIds: string[]) => Promise<void>;
  /** Sets the daily reading goal. */
  setReadingGoal: (targetDocuments: number, targetMinutes: number) => Promise<void>;
}

/**
 * The latest listing request's token.
 *
 * Module-level rather than in the store: it guards against a race, it is not
 * state the UI renders, and keeping it out of the store avoids a re-render
 * per request.
 */
let itemsToken = 0;

export const useLibrary = create<LibraryState>()((set, get) => ({
  documents: [],
  stats: null,
  isLoading: false,
  error: null,
  isBrowserOnly: !isTauri(),

  items: [],
  collections: [],
  tags: [],
  filters: [],
  sortField: 'title',
  sortDirection: 'asc',
  view: 'grid',
  selected: [],
  trash: [],
  duplicates: [],
  audiobooks: [],
  extendedStats: null,
  goals: null,
  streak: null,
  storage: null,
  isLoadingItems: false,
  isLoadingAudiobooks: false,

  refresh: async () => {
    set({ isLoading: true, error: null });
    try {
      const [documents, stats] = await Promise.all([listDocuments(), libraryStats()]);
      // A document in the trash is not one the reader still has, so it does
      // not belong in the library list. The trash is a separate read: a
      // library that cannot list its trash is still a library, and a failure
      // there must not empty the shelf.
      let trash: LibraryItem[] = [];
      try {
        trash = await libraryListTrash();
      } catch {
        trash = [];
      }
      const trashedIds = new Set(trash.map((item) => item.document.id));
      set({
        documents: documents.filter((document) => !trashedIds.has(document.id)),
        trash,
        stats,
        isLoading: false,
      });
    } catch (e) {
      // Outside Tauri the commands cannot resolve. That is an expected state,
      // not an error worth surfacing to the user as a failure.
      if (isTauri()) {
        set({ error: message(e), isLoading: false });
      } else {
        set({ documents: [], stats: null, isLoading: false });
      }
    }
  },

  loadItems: async () => {
    // The token is bumped on every request, so a response that arrives after
    // a newer one is dropped rather than applied. A reader typing in the
    // search box fires a request per keystroke, and the answers can come back
    // in any order.
    const token = ++itemsToken;
    const { filters, sortField, sortDirection } = get();
    set({ isLoadingItems: true, error: null });
    try {
      const items = await libraryListFiltered({
        filters,
        sortField,
        sortDirection,
      });
      if (token !== itemsToken) return;
      set({ items, isLoadingItems: false });
    } catch (e) {
      if (token !== itemsToken) return;
      set({ error: message(e), isLoadingItems: false });
    }
  },

  loadCollections: async () => {
    try {
      set({ collections: await libraryListCollections() });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  loadTags: async () => {
    try {
      set({ tags: await libraryListTags() });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  loadTrash: async () => {
    try {
      const trash = await libraryListTrash();
      set({ trash });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  loadDuplicates: async () => {
    try {
      set({ duplicates: await libraryFindDuplicates() });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  loadAudiobooks: async () => {
    try {
      const audiobooks = await libraryExportQueue();
      set({ audiobooks, isLoadingAudiobooks: false });
    } catch (e) {
      set({ error: message(e), isLoadingAudiobooks: false });
    }
  },

  loadStats: async () => {
    try {
      const [extendedStats, goals, streak] = await Promise.all([
        libraryExtendedStats(),
        libraryReadingGoals(),
        libraryReadingStreak(),
      ]);
      set({ extendedStats, goals, streak });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  loadStorage: async () => {
    try {
      set({ storage: await libraryStorageUsage() });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  setFilters: async (filters) => {
    set({ filters });
    await get().loadItems();
  },

  toggleFilter: async (filter) => {
    const { filters } = get();
    const key = JSON.stringify(filter);
    const next = filters.some((existing) => JSON.stringify(existing) === key)
      ? filters.filter((existing) => JSON.stringify(existing) !== key)
      : [...filters, filter];
    await get().setFilters(next);
  },

  clearFilters: async () => {
    await get().setFilters([]);
  },

  setSort: async (sortField, sortDirection) => {
    set({ sortField, sortDirection });
    await get().loadItems();
  },

  setView: (view) => set({ view }),

  toggleSelected: (id) => {
    const { selected } = get();
    set({
      selected: selected.includes(id)
        ? selected.filter((chosen) => chosen !== id)
        : [...selected, id],
    });
  },

  selectAll: () => {
    set({ selected: get().items.map((item) => item.document.id) });
  },

  clearSelection: () => set({ selected: [] }),

  setFavorite: async (id, favorite) => {
    try {
      const updated = await librarySetFavorite({ id, favorite });
      set({ items: replaceItem(get().items, updated) });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  pin: async (id, pinned) => {
    try {
      const updated = await libraryPinDocument({ id, pinned });
      set({ items: replaceItem(get().items, updated) });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  hide: async (id, hidden) => {
    try {
      const updated = await libraryHideDocument({ id, hidden });
      set({ items: replaceItem(get().items, updated) });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  setRating: async (id, rating) => {
    try {
      const updated = await librarySetRating({ id, rating });
      set({ items: replaceItem(get().items, updated) });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  setReadStatus: async (id, status) => {
    try {
      const updated = await librarySetReadStatus({ id, status });
      set({ items: replaceItem(get().items, updated) });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  trashDocument: async (id) => {
    try {
      await libraryTrashDocument({ id });
      set({
        items: get().items.filter((item) => item.document.id !== id),
        documents: get().documents.filter((document) => document.id !== id),
        selected: get().selected.filter((chosen) => chosen !== id),
      });
      await get().loadTrash();
    } catch (e) {
      set({ error: message(e) });
    }
  },

  restoreDocument: async (id) => {
    try {
      await libraryRestoreDocument({ id });
      set({ trash: get().trash.filter((item) => item.document.id !== id) });
      await get().loadItems();
    } catch (e) {
      set({ error: message(e) });
    }
  },

  purgeDocument: async (id) => {
    try {
      await libraryPurgeDocument({ id });
      set({ trash: get().trash.filter((item) => item.document.id !== id) });
      await get().loadItems();
    } catch (e) {
      set({ error: message(e) });
    }
  },

  createCollection: async (name, parentId = null) => {
    try {
      await libraryCreateCollection({ name, parentId });
      await get().loadCollections();
    } catch (e) {
      set({ error: message(e) });
    }
  },

  renameCollection: async (id, name) => {
    try {
      await libraryRenameCollection({ id, name });
      await get().loadCollections();
    } catch (e) {
      set({ error: message(e) });
    }
  },

  deleteCollection: async (id) => {
    try {
      await libraryDeleteCollection({ id });
      await get().loadCollections();
      await get().loadItems();
    } catch (e) {
      set({ error: message(e) });
    }
  },

  createTag: async (name) => {
    try {
      await libraryCreateTag({ name });
      await get().loadTags();
    } catch (e) {
      set({ error: message(e) });
    }
  },

  renameTag: async (id, name) => {
    try {
      await libraryRenameTag({ id, name });
      await get().loadTags();
    } catch (e) {
      set({ error: message(e) });
    }
  },

  deleteTag: async (id) => {
    try {
      await libraryDeleteTag({ id });
      await get().loadTags();
      await get().loadItems();
    } catch (e) {
      set({ error: message(e) });
    }
  },

  batchTag: async (tag) => {
    const { selected } = get();
    if (selected.length === 0) return;
    try {
      await libraryBatchTag({ ids: selected, tag });
      await get().loadTags();
      await get().loadItems();
      set({ selected: [] });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  batchDelete: async () => {
    const { selected } = get();
    if (selected.length === 0) return;
    try {
      await libraryBatchDelete({ ids: selected });
      set({ selected: [] });
      await get().loadItems();
      await get().loadTrash();
    } catch (e) {
      set({ error: message(e) });
    }
  },

  batchMove: async (collectionId) => {
    const { selected } = get();
    if (selected.length === 0) return;
    try {
      await libraryBatchMove({ ids: selected, collectionId });
      set({ selected: [] });
      await get().loadItems();
    } catch (e) {
      set({ error: message(e) });
    }
  },

  mergeDuplicates: async (keepId, removeIds) => {
    try {
      await libraryMergeDuplicates({ keepId, removeIds });
      await get().loadDuplicates();
      await get().loadItems();
    } catch (e) {
      set({ error: message(e) });
    }
  },

  setReadingGoal: async (targetDocuments, targetMinutes) => {
    try {
      set({ goals: await librarySetReadingGoal({ targetDocuments, targetMinutes }) });
    } catch (e) {
      set({ error: message(e) });
    }
  },
}));

/** Replaces one item in a list, leaving the rest alone. */
function replaceItem(items: LibraryItem[], updated: LibraryItem): LibraryItem[] {
  return items.map((item) => (item.document.id === updated.document.id ? updated : item));
}

/** The collections and the tags, flattened for a picker. */
export function flattenCollections(nodes: CollectionNode[]): Collection[] {
  const flat: Collection[] = [];
  const walk = (list: CollectionNode[]) => {
    for (const node of list) {
      flat.push(node.collection);
      walk(node.children);
    }
  };
  walk(nodes);
  return flat;
}

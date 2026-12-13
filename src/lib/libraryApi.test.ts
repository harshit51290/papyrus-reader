/**
 * The library IPC wrappers.
 *
 * The wrappers are the seam between the UI and the Rust core, so the tests pin
 * three things: each command is called with the name and the argument shape
 * the Rust side pinned, every response is validated at the boundary rather
 * than cast, and the browser path resolves honestly instead of throwing.
 *
 * The IPC layer (`@tauri-apps/api/core`) is mocked; everything else — the
 * argument mapping, the fallbacks, the parsers — runs for real.
 */

import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  libraryAddToCollection,
  libraryBatchDelete,
  libraryBatchMove,
  libraryBatchTag,
  libraryContinueReading,
  libraryCreateCollection,
  libraryCreateTag,
  libraryDeleteCollection,
  libraryDeleteTag,
  libraryDetectMissingFiles,
  libraryExtendedStats,
  libraryFindDuplicates,
  libraryGroupByAuthor,
  libraryGroupBySeries,
  libraryHideDocument,
  libraryListCollections,
  libraryListFiltered,
  libraryListTags,
  libraryListTrash,
  libraryMergeDuplicates,
  libraryMoveToCollection,
  libraryPinDocument,
  libraryPurgeDocument,
  libraryReadingGoals,
  libraryReadingStreak,
  libraryRecentDocuments,
  libraryRemoveFromCollection,
  libraryRenameCollection,
  libraryRestoreDocument,
  librarySetCollectionColour,
  librarySetDocumentTags,
  librarySetFavorite,
  librarySetRating,
  librarySetReadStatus,
  librarySetReadingGoal,
  libraryStorageUsage,
  libraryTrashDocument,
} from '@/lib/libraryApi';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

/** Flips the Tauri bridge detection the way a real Tauri window would. */
function setTauri(value: boolean): void {
  const target = window as unknown as Record<string, unknown>;
  if (value) target.__TAURI_INTERNALS__ = {};
  else delete target.__TAURI_INTERNALS__;
}

/** A minimal legal document payload, so a test only states what it overrides. */
function validDocument(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'd1',
    title: 'Dune',
    author: 'Frank Herbert',
    path: '/dune.pdf',
    hash: 'h1',
    pages: 412,
    file_size: 2048,
    cover_path: null,
    created_at: '2026-01-01 00:00:00',
    updated_at: '2026-01-01 00:00:00',
    last_read_at: null,
    progress: 0.25,
    current_page: 100,
    rating: 4,
    read_status: 'reading',
    favorite: true,
    subject: '',
    keywords: '',
    creator: '',
    producer: '',
    ...overrides,
  };
}

/** A minimal legal collection payload. */
function validCollection(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'c1',
    name: 'Shelf',
    description: '',
    color: '#6366f1',
    icon: 'folder',
    parent_id: null,
    sort_order: 0,
    created_at: '2026-01-01 00:00:00',
    updated_at: '2026-01-01 00:00:00',
    document_count: 2,
    ...overrides,
  };
}

/** A minimal legal library item payload. */
function validItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    document: validDocument(),
    pinned: false,
    hidden: false,
    trashed_at: null,
    ...overrides,
  };
}

const invokeMock = vi.mocked(invoke);

/** Asserts one wrapper call reaches `invoke` with the pinned command and args. */
async function expectInvoke(
  call: () => Promise<unknown>,
  cmd: string,
  args: Record<string, unknown>,
  response: unknown,
): Promise<void> {
  invokeMock.mockResolvedValueOnce(response);
  await call();
  expect(invokeMock).toHaveBeenCalledWith(cmd, args);
}

beforeEach(() => {
  invokeMock.mockReset();
  // Default to the desktop path. `afterEach` clears the flag, so a test that
  // wants the browser has to say so with setTauri(false) — otherwise a wrapper
  // correctly refusing to reach for an absent bridge would be reported as
  // "invoke was never called".
  setTauri(true);
});

afterEach(() => {
  setTauri(false);
});

// ---------------------------------------------------------------------------
// Command shapes — the name and argument shape the Rust side pinned
// ---------------------------------------------------------------------------

describe('the collections', () => {
  it('calls library_list_collections with no arguments', async () => {
    await expectInvoke(() => libraryListCollections(), 'library_list_collections', {}, [
      { collection: validCollection(), children: [] },
    ]);
  });

  it('calls library_create_collection with the name and its place', async () => {
    await expectInvoke(
      () => libraryCreateCollection({ name: 'Shelf', parentId: 'c0' }),
      'library_create_collection',
      {
        name: 'Shelf',
        description: null,
        color: null,
        icon: null,
        parent_id: 'c0',
      },
      validCollection(),
    );
  });

  it('calls library_rename_collection with the id and the name', async () => {
    await expectInvoke(
      () => libraryRenameCollection({ id: 'c1', name: 'Renamed' }),
      'library_rename_collection',
      { id: 'c1', name: 'Renamed' },
      validCollection({ name: 'Renamed' }),
    );
  });

  it('calls library_set_collection_colour with the colour', async () => {
    await expectInvoke(
      () => librarySetCollectionColour({ id: 'c1', colour: '#ff0000' }),
      'library_set_collection_colour',
      { id: 'c1', colour: '#ff0000' },
      validCollection({ color: '#ff0000' }),
    );
  });

  it('calls library_delete_collection with the id', async () => {
    await expectInvoke(
      () => libraryDeleteCollection({ id: 'c1' }),
      'library_delete_collection',
      { id: 'c1' },
      null,
    );
  });
});

describe('the tags', () => {
  it('calls library_list_tags with no arguments', async () => {
    await expectInvoke(() => libraryListTags(), 'library_list_tags', {}, [
      { id: 't1', name: 'exam', color: '#6366f1', created_at: '', document_count: 3 },
    ]);
  });

  it('calls library_create_tag with the name', async () => {
    await expectInvoke(
      () => libraryCreateTag({ name: 'exam' }),
      'library_create_tag',
      { name: 'exam', color: null },
      { id: 't1', name: 'exam', color: '#6366f1', created_at: '', document_count: 0 },
    );
  });

  it('calls library_set_document_tags with the document and the whole set', async () => {
    await expectInvoke(
      () => librarySetDocumentTags({ documentId: 'd1', tagIds: ['t1', 't2'] }),
      'library_set_document_tags',
      { document_id: 'd1', tag_ids: ['t1', 't2'] },
      null,
    );
  });

  it('calls library_delete_tag with the id', async () => {
    await expectInvoke(
      () => libraryDeleteTag({ id: 't1' }),
      'library_delete_tag',
      { id: 't1' },
      null,
    );
  });
});

describe('a document’s own flags', () => {
  it('calls library_set_rating with the rating', async () => {
    await expectInvoke(
      () => librarySetRating({ id: 'd1', rating: 5 }),
      'library_set_rating',
      { id: 'd1', rating: 5 },
      validItem({ document: validDocument({ rating: 5 }) }),
    );
  });

  it('calls library_set_read_status with the status', async () => {
    await expectInvoke(
      () => librarySetReadStatus({ id: 'd1', status: 'finished' }),
      'library_set_read_status',
      { id: 'd1', status: 'finished' },
      validItem({ document: validDocument({ read_status: 'finished' }) }),
    );
  });

  it('calls library_set_favorite with the new state, not a toggle', async () => {
    await expectInvoke(
      () => librarySetFavorite({ id: 'd1', favorite: false }),
      'library_set_favorite',
      { id: 'd1', favorite: false },
      validItem({ document: validDocument({ favorite: false }) }),
    );
  });

  it('calls library_pin_document and library_hide_document with their own flags', async () => {
    await expectInvoke(
      () => libraryPinDocument({ id: 'd1', pinned: true }),
      'library_pin_document',
      { id: 'd1', pinned: true },
      validItem({ pinned: true }),
    );
    invokeMock.mockResolvedValueOnce(validItem({ hidden: true }));
    await libraryHideDocument({ id: 'd1', hidden: true });
    expect(invokeMock).toHaveBeenCalledWith('library_hide_document', {
      id: 'd1',
      hidden: true,
    });
  });
});

describe('the trash', () => {
  it('calls library_trash_document, library_restore_document and library_purge_document', async () => {
    await expectInvoke(
      () => libraryTrashDocument({ id: 'd1' }),
      'library_trash_document',
      { id: 'd1' },
      validItem({ trashed_at: '2026-01-02 00:00:00' }),
    );
    invokeMock.mockResolvedValueOnce(validItem());
    await libraryRestoreDocument({ id: 'd1' });
    expect(invokeMock).toHaveBeenCalledWith('library_restore_document', { id: 'd1' });
    invokeMock.mockResolvedValueOnce(null);
    await libraryPurgeDocument({ id: 'd1' });
    expect(invokeMock).toHaveBeenCalledWith('library_purge_document', { id: 'd1' });
  });

  it('calls library_list_trash with no arguments', async () => {
    await expectInvoke(() => libraryListTrash(), 'library_list_trash', {}, [
      validItem({ trashed_at: '2026-01-02 00:00:00' }),
    ]);
  });
});

describe('duplicates, missing files and the statistics', () => {
  it('calls library_find_duplicates with no arguments', async () => {
    await expectInvoke(() => libraryFindDuplicates(), 'library_find_duplicates', {}, [
      { hash: 'h1', documents: [validDocument(), validDocument({ id: 'd2' })] },
    ]);
  });

  it('calls library_merge_duplicates with the keeper and the losers', async () => {
    await expectInvoke(
      () => libraryMergeDuplicates({ keepId: 'd1', removeIds: ['d2'] }),
      'library_merge_duplicates',
      { keep_id: 'd1', remove_ids: ['d2'] },
      null,
    );
  });

  it('calls library_detect_missing_files with no arguments', async () => {
    await expectInvoke(() => libraryDetectMissingFiles(), 'library_detect_missing_files', {}, [
      { id: 'd1', title: 'Dune', path: '/gone.pdf' },
    ]);
  });

  it('calls library_extended_stats with no arguments', async () => {
    await expectInvoke(
      () => libraryExtendedStats(),
      'library_extended_stats',
      {},
      {
        total_documents: 2,
        total_pages: 800,
        total_annotations: 0,
        total_bookmarks: 0,
        total_collections: 1,
        total_tags: 1,
        documents_read: 1,
        documents_reading: 0,
        documents_unread: 1,
        pages_read: 412,
        minutes_listened: 90,
        streak: { current: 3, longest: 5, days: ['2026-01-01'] },
        goals: {
          daily_documents: 2,
          daily_minutes: 30,
          documents_read_today: 1,
          minutes_read_today: 10,
        },
        days: [{ date: '2026-01-01', documents_read: 1, minutes_listened: 10 }],
      },
    );
  });

  it('calls library_set_reading_goal with both targets', async () => {
    await expectInvoke(
      () => librarySetReadingGoal({ targetDocuments: 2, targetMinutes: 30 }),
      'library_set_reading_goal',
      { target_documents: 2, target_minutes: 30 },
      {
        daily_documents: 2,
        daily_minutes: 30,
        documents_read_today: 0,
        minutes_read_today: 0,
      },
    );
  });

  it('calls library_reading_streak, library_reading_goals and library_storage_usage', async () => {
    await expectInvoke(
      () => libraryReadingStreak(),
      'library_reading_streak',
      {},
      { current: 0, longest: 0, days: [] },
    );
    invokeMock.mockResolvedValueOnce({
      daily_documents: 0,
      daily_minutes: 0,
      documents_read_today: 0,
      minutes_read_today: 0,
    });
    await libraryReadingGoals();
    expect(invokeMock).toHaveBeenCalledWith('library_reading_goals', {});
    invokeMock.mockResolvedValueOnce({
      total_bytes: 100,
      document_count: 1,
      documents: [{ id: 'd1', title: 'Dune', bytes: 100 }],
    });
    await libraryStorageUsage();
    expect(invokeMock).toHaveBeenCalledWith('library_storage_usage', {});
  });
});

describe('filing and listing', () => {
  it('calls library_add_to_collection, library_remove_from_collection and library_move_to_collection', async () => {
    await expectInvoke(
      () => libraryAddToCollection({ documentId: 'd1', collectionId: 'c1' }),
      'library_add_to_collection',
      { document_id: 'd1', collection_id: 'c1' },
      null,
    );
    invokeMock.mockResolvedValueOnce(null);
    await libraryRemoveFromCollection({ documentId: 'd1', collectionId: 'c1' });
    expect(invokeMock).toHaveBeenCalledWith('library_remove_from_collection', {
      document_id: 'd1',
      collection_id: 'c1',
    });
    invokeMock.mockResolvedValueOnce(null);
    await libraryMoveToCollection({ documentId: 'd1', collectionId: 'c2' });
    expect(invokeMock).toHaveBeenCalledWith('library_move_to_collection', {
      document_id: 'd1',
      collection_id: 'c2',
    });
  });

  it('calls library_list_filtered with the filters, the sort and the limit', async () => {
    await expectInvoke(
      () =>
        libraryListFiltered({
          filters: [{ kind: 'status', value: 'unread' }],
          sortField: 'title',
          sortDirection: 'asc',
          limit: 50,
        }),
      'library_list_filtered',
      {
        filters: [{ kind: 'status', value: 'unread' }],
        sort_field: 'title',
        sort_direction: 'asc',
        limit: 50,
      },
      [validItem()],
    );
  });

  it('calls library_group_by_author, library_group_by_series and the shelves', async () => {
    await expectInvoke(() => libraryGroupByAuthor(), 'library_group_by_author', {}, [
      { author: 'Frank Herbert', documents: [validDocument()] },
    ]);
    invokeMock.mockResolvedValueOnce([{ series: 'Dune', documents: [validDocument()] }]);
    await libraryGroupBySeries();
    expect(invokeMock).toHaveBeenCalledWith('library_group_by_series', {});
    invokeMock.mockResolvedValueOnce([validDocument()]);
    await libraryRecentDocuments({ limit: 10 });
    expect(invokeMock).toHaveBeenCalledWith('library_recent_documents', { limit: 10 });
    invokeMock.mockResolvedValueOnce([validDocument()]);
    await libraryContinueReading({ limit: 10 });
    expect(invokeMock).toHaveBeenCalledWith('library_continue_reading', { limit: 10 });
  });
});

describe('the batch actions', () => {
  it('calls library_batch_tag with the ids and the tag', async () => {
    await expectInvoke(
      () => libraryBatchTag({ ids: ['d1', 'd2'], tag: 'exam' }),
      'library_batch_tag',
      { ids: ['d1', 'd2'], tag: 'exam' },
      2,
    );
  });

  it('calls library_batch_delete with the ids', async () => {
    await expectInvoke(
      () => libraryBatchDelete({ ids: ['d1'] }),
      'library_batch_delete',
      { ids: ['d1'] },
      1,
    );
  });

  it('calls library_batch_move with the ids and the collection', async () => {
    await expectInvoke(
      () => libraryBatchMove({ ids: ['d1'], collectionId: 'c1' }),
      'library_batch_move',
      { ids: ['d1'], collection_id: 'c1' },
      1,
    );
  });
});

// ---------------------------------------------------------------------------
// Boundary parsing
// ---------------------------------------------------------------------------

describe('the boundary', () => {
  it('rejects a document that is not an object', async () => {
    invokeMock.mockResolvedValueOnce(['not a document']);
    await expect(libraryListFiltered({ filters: [] })).rejects.toThrow(/library:/);
  });

  it('rejects a document whose title is not a string', async () => {
    invokeMock.mockResolvedValueOnce([validItem({ document: validDocument({ title: 42 }) })]);
    await expect(libraryListFiltered({ filters: [] })).rejects.toThrow(/title/);
  });

  it('rejects a pinned flag that is not a boolean', async () => {
    // `pinned: 1` is the shape a JSON encoder that has lost its types
    // produces, and it would otherwise read as a pinned document.
    invokeMock.mockResolvedValueOnce([validItem({ pinned: 1 })]);
    await expect(libraryListFiltered({ filters: [] })).rejects.toThrow(/pinned/);
  });

  it('rejects a collection tree whose child is not a node', async () => {
    invokeMock.mockResolvedValueOnce([{ collection: validCollection(), children: [42] }]);
    await expect(libraryListCollections()).rejects.toThrow(/library:/);
  });

  it('reads an unknown read status as unread rather than failing', async () => {
    // The column is free text, and a row written by hand can hold anything.
    // A book nobody has described is a book nobody has read.
    invokeMock.mockResolvedValueOnce([
      validItem({ document: validDocument({ read_status: 'skimmed' }) }),
    ]);
    const items = await libraryListFiltered({ filters: [] });
    expect(items[0].document.read_status).toBe('unread');
  });

  it('parses a nested collection tree', async () => {
    invokeMock.mockResolvedValueOnce([
      {
        collection: validCollection({ id: 'c1', name: 'Shelf', document_count: 3 }),
        children: [
          {
            collection: validCollection({ id: 'c2', name: 'Sub', document_count: 1 }),
            children: [],
          },
        ],
      },
    ]);
    const tree = await libraryListCollections();
    expect(tree[0].collection.name).toBe('Shelf');
    expect(tree[0].collection.document_count).toBe(3);
    expect(tree[0].children[0].collection.name).toBe('Sub');
  });
});

// ---------------------------------------------------------------------------
// The browser path
// ---------------------------------------------------------------------------

describe('without the desktop app', () => {
  it('answers a listing with an empty library rather than an invented one', async () => {
    setTauri(false);
    await expect(libraryListCollections()).resolves.toEqual([]);
    await expect(libraryListTags()).resolves.toEqual([]);
    await expect(libraryListTrash()).resolves.toEqual([]);
    await expect(libraryListFiltered({ filters: [] })).resolves.toEqual([]);
    await expect(libraryFindDuplicates()).resolves.toEqual([]);
    await expect(libraryDetectMissingFiles()).resolves.toEqual([]);
  });

  it('answers the statistics with zeroes rather than invented numbers', async () => {
    setTauri(false);
    const stats = await libraryExtendedStats();
    expect(stats.total_documents).toBe(0);
    expect(stats.streak.days).toEqual([]);
    expect(stats.days).toEqual([]);
  });

  it('refuses a write rather than pretending to have saved something', async () => {
    setTauri(false);
    await expect(librarySetRating({ id: 'd1', rating: 3 })).rejects.toThrow(
      /needs the desktop app/,
    );
    await expect(libraryTrashDocument({ id: 'd1' })).rejects.toThrow(/needs the desktop app/);
    await expect(libraryBatchTag({ ids: ['d1'], tag: 'exam' })).rejects.toThrow(
      /needs the desktop app/,
    );
    expect(invokeMock).not.toHaveBeenCalled();
  });
});

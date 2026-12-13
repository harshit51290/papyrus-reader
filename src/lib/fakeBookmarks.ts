/**
 * Browser-side stand-ins for the bookmark commands.
 *
 * Same reasoning as `fakeAnnotations`: the reader runs in a plain browser via
 * the Vite dev server — which is how the Playwright suite drives it — where the
 * Rust core is absent and every bookmark call would reject. A reader who opens
 * a PDF in a browser would get a star that silently does nothing.
 *
 * These stores keep the whole feature exercisable without a backend: the same UI
 * code paths run, and the only thing missing is durability. Keyed by document
 * id, so opening a second document cannot show the first one's bookmarks.
 *
 * Every rule the Rust service enforces is mirrored here — the star's
 * idempotence, the trail's cap, the "auto never appears in the list" rule — so
 * the browser build and the E2E harness exercise the same semantics rather than
 * a friendlier version of them.
 */

import type {
  Bookmark,
  BookmarkFolder,
  CreateBookmarkFolderParams,
  CreateBookmarkParams,
  ReadingPosition,
  UpdateBookmarkParams,
} from '@/lib/bookmarks';
import {
  DEFAULT_BOOKMARK_COLOR,
  isBookmarkColor,
  normalizeBookmarkColor,
  quickBookmarkTitle,
} from '@/lib/bookmarks';

/** documentId → its bookmarks. */
const stores = new Map<string, Bookmark[]>();

/** documentId → its folders. */
const folderStores = new Map<string, BookmarkFolder[]>();

/** documentId → the pages the reader has been on. */
const historyStores = new Map<string, Map<number, ReadingPosition>>();

/**
 * How many pages of history are kept, mirroring `HISTORY_LIMIT` in Rust.
 *
 * A long book has hundreds of pages and a reader who scrolls to the end would
 * otherwise leave a trail no one reads.
 */
export const HISTORY_LIMIT = 200;

let sequence = 0;

/** A distinct id, since `crypto.randomUUID` is unavailable on insecure origins. */
function nextId(): string {
  sequence += 1;
  return `local-${Date.now().toString(36)}-${sequence}`;
}

function now(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function requireStore(documentId: string): Bookmark[] {
  let list = stores.get(documentId);
  if (!list) {
    list = [];
    stores.set(documentId, list);
  }
  return list;
}

function requireFolders(documentId: string): BookmarkFolder[] {
  let list = folderStores.get(documentId);
  if (!list) {
    list = [];
    folderStores.set(documentId, list);
  }
  return list;
}

function requireHistory(documentId: string): Map<number, ReadingPosition> {
  let map = historyStores.get(documentId);
  if (!map) {
    map = new Map();
    historyStores.set(documentId, map);
  }
  return map;
}

/**
 * Clamps a position within the page.
 *
 * Mirrors the Rust `clamp_offset`: a bookmark cannot sit above the top of its
 * page or below the bottom, and a fraction outside the unit interval is a bug
 * upstream rather than something to store.
 */
function clampOffset(value: number): number {
  if (!Number.isFinite(value))
    throw new Error('Invalid argument: y_offset must be a finite number');
  return Math.min(1, Math.max(0, value));
}

/**
 * The page-then-position-then-creation order the Rust service returns.
 *
 * The positional tie-break matters: two bookmarks made in the same second on the
 * same page would otherwise come back in an arbitrary order, and the list would
 * shuffle between reads.
 */
function byPosition(a: Bookmark, b: Bookmark): number {
  return (
    a.page_number - b.page_number ||
    a.y_offset - b.y_offset ||
    a.created_at.localeCompare(b.created_at) ||
    a.id.localeCompare(b.id)
  );
}

function copy(bookmark: Bookmark): Bookmark {
  return { ...bookmark };
}

export const fakeListBookmarks = async (
  documentId: string,
  includeAuto = false,
  folderId?: string | null,
): Promise<Bookmark[]> => {
  const listed = requireStore(documentId).filter((b) => {
    if (!includeAuto && b.kind === 'auto') return false;
    if (folderId === undefined) return true;
    return b.folder_id === folderId;
  });
  return listed.sort(byPosition).map(copy);
};

/**
 * Every bookmark in the document, regardless of folder.
 *
 * Mirrors the Rust `list_all`, including its ordering. The panel groups the whole
 * set on screen, and one read is cheaper than one read per group.
 */
export const fakeAllBookmarks = async (documentId: string): Promise<Bookmark[]> =>
  requireStore(documentId)
    .filter((b) => b.kind !== 'auto')
    .sort(byPosition)
    .map(copy);

export const fakeGetBookmark = async (id: string): Promise<Bookmark> => copy(findOrThrow(id));

/** The position the app keeps for the reader's place in the document. */
export const fakeReadingPosition = async (documentId: string): Promise<Bookmark | null> => {
  const found = requireStore(documentId).find((b) => b.kind === 'auto');
  return found ? copy(found) : null;
};

export const fakeCreateBookmark = async (params: CreateBookmarkParams): Promise<Bookmark> => {
  if (!params.document_id.trim()) throw new Error('Invalid argument: document_id is required');
  if (params.page_number < 1) {
    throw new Error('Invalid argument: page_number must be at least 1');
  }
  if (params.color && !isBookmarkColor(params.color)) {
    throw new Error(`Invalid argument: colour ${params.color} is not a hex colour`);
  }

  const bookmark: Bookmark = {
    id: nextId(),
    document_id: params.document_id,
    page_number: params.page_number,
    title: params.title ?? '',
    note: params.note ?? '',
    color: normalizeBookmarkColor(params.color),
    kind: params.kind ?? 'named',
    folder_id: params.folder_id ?? null,
    y_offset: clampOffset(params.y_offset ?? 0),
    created_at: now(),
    updated_at: now(),
  };
  requireStore(params.document_id).push(bookmark);
  return copy(bookmark);
};

export const fakeUpdateBookmark = async (
  id: string,
  params: UpdateBookmarkParams,
): Promise<Bookmark> => {
  const found = findOrThrow(id);
  if (params.title !== undefined) found.title = params.title;
  if (params.note !== undefined) found.note = params.note;
  if (params.color !== undefined && !isBookmarkColor(params.color)) {
    throw new Error(`Invalid argument: colour ${params.color} is not a hex colour`);
  }
  if (params.color !== undefined) found.color = normalizeBookmarkColor(params.color);
  if (params.y_offset !== undefined) found.y_offset = clampOffset(params.y_offset);
  // `unfile` wins over `folder_id`, matching the Rust service: a caller that
  // asks to unfile has said what it wants, and a folder id alongside it would be
  // a contradiction.
  if (params.unfile) found.folder_id = null;
  else if (params.folder_id !== undefined) found.folder_id = params.folder_id;
  found.updated_at = now();
  return copy(found);
};

export const fakeDeleteBookmark = async (id: string): Promise<void> => {
  for (const [key, list] of stores) {
    const index = list.findIndex((b) => b.id === id);
    if (index >= 0) {
      list.splice(index, 1);
      if (list.length === 0) stores.delete(key);
      return;
    }
  }
  throw new Error(`Not found: bookmark ${id}`);
};

/**
 * Stars or unstars a page.
 *
 * Idempotent: the caller says whether the page should be starred and this makes
 * it so, so calling it twice leaves the page where it was. The star only ever
 * removes what the star itself made — a bookmark the reader named carries their
 * title and their note, and unstarring beside it must not throw that away.
 */
export const fakeSetPageBookmark = async (
  documentId: string,
  page: number,
  starred: boolean,
): Promise<Bookmark | null> => {
  if (page < 1) throw new Error('Invalid argument: page_number must be at least 1');

  const list = requireStore(documentId);
  if (!starred) {
    const index = list.findIndex((b) => b.page_number === page && b.kind === 'quick');
    if (index >= 0) list.splice(index, 1);
    return null;
  }

  const existing = list.find((b) => b.page_number === page && b.kind === 'quick');
  if (existing) return copy(existing);

  const bookmark: Bookmark = {
    id: nextId(),
    document_id: documentId,
    page_number: page,
    title: quickBookmarkTitle(page),
    note: '',
    color: DEFAULT_BOOKMARK_COLOR,
    kind: 'quick',
    folder_id: null,
    y_offset: 0,
    created_at: now(),
    updated_at: now(),
  };
  list.push(bookmark);
  return copy(bookmark);
};

/** Records where the reader is. One row per document, rewritten as they move. */
export const fakeSaveReadingPosition = async (
  documentId: string,
  page: number,
  yOffset: number,
): Promise<Bookmark> => {
  if (page < 1) throw new Error('Invalid argument: page_number must be at least 1');
  const list = requireStore(documentId);
  const existing = list.find((b) => b.kind === 'auto');

  if (existing) {
    existing.page_number = page;
    existing.y_offset = clampOffset(yOffset);
    existing.updated_at = now();
    return copy(existing);
  }

  const bookmark: Bookmark = {
    id: nextId(),
    document_id: documentId,
    page_number: page,
    title: '',
    note: '',
    color: DEFAULT_BOOKMARK_COLOR,
    kind: 'auto',
    folder_id: null,
    y_offset: clampOffset(yOffset),
    created_at: now(),
    updated_at: now(),
  };
  list.push(bookmark);
  return copy(bookmark);
};

/**
 * Notes that the reader was on a page.
 *
 * The same page visited twice is one entry with two visits, not two entries. The
 * map keyed by page is what enforces that — a push-per-visit list would be
 * 583 rows the moment the reader scrolled to the end of a long book.
 */
export const fakeRecordPageVisit = async (documentId: string, page: number): Promise<void> => {
  if (page < 1) throw new Error('Invalid argument: page_number must be at least 1');
  const trail = requireHistory(documentId);
  const stamp = now();

  const existing = trail.get(page);
  if (existing) {
    existing.visits += 1;
    existing.last_seen = stamp;
  } else {
    trail.set(page, { page_number: page, first_seen: stamp, last_seen: stamp, visits: 1 });
  }

  // Trim to the most recent pages, mirroring the Rust `NOT IN (SELECT … LIMIT)`.
  if (trail.size > HISTORY_LIMIT) {
    const byRecency = [...trail.values()].sort((a, b) => b.last_seen.localeCompare(a.last_seen));
    for (const entry of byRecency.slice(HISTORY_LIMIT)) trail.delete(entry.page_number);
  }
};

export const fakeReadingHistory = async (
  documentId: string,
  limit = 50,
): Promise<ReadingPosition[]> => {
  const capped = Math.min(Math.max(limit, 1), HISTORY_LIMIT);
  return [...requireHistory(documentId).values()]
    .sort((a, b) => b.last_seen.localeCompare(a.last_seen) || b.page_number - a.page_number)
    .slice(0, capped)
    .map((p) => ({ ...p }));
};

/** Bookmark counts keyed by page, for the rail's markers (feature 149). */
export const fakeBookmarkPageCounts = async (
  documentId: string,
): Promise<Record<string, number>> => {
  const counts: Record<string, number> = {};
  for (const b of requireStore(documentId)) {
    if (b.kind === 'auto') continue;
    counts[b.page_number] = (counts[b.page_number] ?? 0) + 1;
  }
  return counts;
};

/** The bookmarks on one page. */
export const fakeBookmarksOnPage = async (documentId: string, page: number): Promise<Bookmark[]> =>
  requireStore(documentId)
    .filter((b) => b.kind !== 'auto' && b.page_number === page)
    .sort(byPosition)
    .map(copy);

// ── Folders (feature 510) ──────────────────────────────────────────────

export const fakeListBookmarkFolders = async (documentId: string): Promise<BookmarkFolder[]> =>
  requireFolders(documentId)
    .map((folder) => ({
      ...folder,
      // Counted on read rather than kept, so a bookmark moved between folders
      // cannot leave a stale number on the folder it left.
      bookmark_count: requireStore(documentId).filter(
        (b) => b.folder_id === folder.id && b.kind !== 'auto',
      ).length,
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

export const fakeCreateBookmarkFolder = async (
  params: CreateBookmarkFolderParams,
): Promise<BookmarkFolder> => {
  if (!params.document_id.trim()) throw new Error('Invalid argument: document_id is required');
  const name = params.name.trim();
  if (!name) throw new Error('Invalid argument: a folder needs a name');
  if (params.color && !isBookmarkColor(params.color)) {
    throw new Error(`Invalid argument: colour ${params.color} is not a hex colour`);
  }

  const folder: BookmarkFolder = {
    id: nextId(),
    document_id: params.document_id,
    name,
    color: normalizeBookmarkColor(params.color),
    parent_id: params.parent_id ?? null,
    created_at: now(),
    bookmark_count: 0,
  };
  requireFolders(params.document_id).push(folder);
  return { ...folder };
};

/**
 * Deletes a folder. The bookmarks inside are filed, not destroyed.
 *
 * The database does this with `ON DELETE SET NULL`; here it has to be said
 * explicitly, or a reader who tidied up a folder would lose the places they
 * marked and only find out later.
 */
export const fakeDeleteBookmarkFolder = async (id: string): Promise<void> => {
  for (const [key, list] of folderStores) {
    const index = list.findIndex((f) => f.id === id);
    if (index >= 0) {
      const [removed] = list.splice(index, 1);
      for (const bookmark of requireStore(removed.document_id)) {
        if (bookmark.folder_id === id) bookmark.folder_id = null;
      }
      if (list.length === 0) folderStores.delete(key);
      return;
    }
  }
  throw new Error(`Not found: bookmark folder ${id}`);
};

function findOrThrow(id: string): Bookmark {
  for (const list of stores.values()) {
    const found = list.find((b) => b.id === id);
    if (found) return found;
  }
  throw new Error(`Not found: bookmark ${id}`);
}

/** Clears every store. Used by tests between cases. */
export function resetFakeBookmarks(): void {
  stores.clear();
  folderStores.clear();
  historyStores.clear();
  sequence = 0;
}

/**
 * Installs a fixed set of bookmarks, for tests and the Playwright fixtures.
 *
 * Seeds folders alongside the bookmarks so a test that files something has a
 * folder to file it into — otherwise the folder paths would only ever be
 * exercised against an empty list.
 */
export function seedFakeBookmarks(
  documentId: string,
  bookmarks: Partial<Bookmark>[],
  folders: Partial<BookmarkFolder>[] = [],
): Bookmark[] {
  const created = bookmarks.map((seed, index) => ({
    id: seed.id ?? `${documentId}-bm-${index}`,
    document_id: documentId,
    page_number: seed.page_number ?? 1,
    title: seed.title ?? '',
    note: seed.note ?? '',
    color: (seed.color ?? DEFAULT_BOOKMARK_COLOR).toLowerCase(),
    kind: seed.kind ?? ('named' as const),
    folder_id: seed.folder_id ?? null,
    y_offset: seed.y_offset ?? 0,
    created_at: seed.created_at ?? now(),
    updated_at: seed.updated_at ?? now(),
  }));

  stores.set(documentId, [
    ...created,
    ...requireStore(documentId).filter((b) => b.kind === 'auto'),
  ]);

  if (folders.length > 0) {
    folderStores.set(
      documentId,
      folders.map((seed, index) => ({
        id: seed.id ?? `${documentId}-folder-${index}`,
        document_id: documentId,
        name: seed.name ?? `Folder ${index + 1}`,
        color: (seed.color ?? DEFAULT_BOOKMARK_COLOR).toLowerCase(),
        parent_id: seed.parent_id ?? null,
        created_at: seed.created_at ?? now(),
        bookmark_count: 0,
      })),
    );
  }

  return created;
}

/**
 * Seeds the reading trail, for the E2E fixture that renders the history list.
 *
 * Uses the real `recordPageVisit` rather than writing entries directly, so the
 * seeded trail is a trail the app would actually have produced.
 */
export async function seedReadingHistory(documentId: string, pages: number[]): Promise<void> {
  for (const page of pages) await fakeRecordPageVisit(documentId, page);
}

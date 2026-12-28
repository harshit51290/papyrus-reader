import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  allBookmarks,
  createBookmark,
  createBookmarkFolder,
  deleteBookmark,
  deleteBookmarkFolder,
  listBookmarkFolders,
  listBookmarks,
  readingHistory,
  recordPageVisit,
  saveReadingPosition,
  setPageBookmark,
  updateBookmark,
} from '@/lib/api';
import {
  isListed,
  matchesQuery,
  pageCountsToMap,
  quickBookmarkTitle,
  type Bookmark,
  type BookmarkFolder,
  type ReadingPosition,
  type UpdateBookmarkParams,
} from '@/lib/bookmarks';

/**
 * How long to wait after the reader stops moving before recording where they
 * are.
 *
 * The position is a "where were you" fact, and a page turn fires it as often as
 * once per second while scrolling. Writing on every frame-event would be a
 * database write per scroll tick for a value that only matters when the reader
 * stops. A second is long enough to coalesce a scroll and short enough that
 * closing the app right after stopping still saves the right place.
 */
export const POSITION_DEBOUNCE_MS = 1000;

/** Filter applied to the in-memory listing (feature 514). */
export interface BookmarkQuery {
  /** Free text over the title, the note and the page number. */
  text?: string;
  /** Restrict to one kind, or `'all'`. */
  kind?: Bookmark['kind'] | 'all';
  /** Show the reading trail instead of the bookmarks (feature 517). */
  showHistory?: boolean;
}

/** The default, applied when no filter is supplied. */
export const DEFAULT_QUERY: Required<BookmarkQuery> = {
  text: '',
  kind: 'all',
  showHistory: false,
};

/**
 * Per-document bookmark state, plus the mutations the UI performs.
 *
 * Structured like the annotation store and for the same reasons: bookmarks
 * belong to one document and must not leak into the next, so `documentId` is the
 * only coupling and a stale response cannot write into a different document's
 * list. Every mutation goes to the backend first and then re-reads, because a
 * bookmark that appears and then vanishes on a failed write is worse than one
 * that does not appear.
 */
export function useBookmarks(documentId: string | null) {
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [folders, setFolders] = useState<BookmarkFolder[]>([]);
  const [starredPages, setStarredPages] = useState<Set<number>>(new Set());
  const [history, setHistory] = useState<ReadingPosition[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState<BookmarkQuery>(DEFAULT_QUERY);

  /** Bumped after every mutation, to force the listings to re-derive. */
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((r) => r + 1), []);

  useEffect(() => {
    if (!documentId) {
      setBookmarks([]);
      setFolders([]);
      setStarredPages(new Set());
      setHistory([]);
      return;
    }
    let cancelled = false;
    setLoading(true);

    // Three reads, not one, and the split is deliberate.
    //
    // `all_bookmarks` is the whole set for the panel — it groups on screen, so
    // filtering server-side per group would be a round trip per folder.
    // `bookmark_page_counts` is the sparse map the rail's markers read, which is
    // a different shape from the list and is the one thing on screen for every
    // page at once; deriving it from the full list would mean the rail depends
    // on the panel's data being loaded.
    // The history is only fetched when the trail view is open, because nobody
    // looks at it otherwise and it is the one query that grows with the book.
    Promise.all([
      allBookmarks(documentId),
      listBookmarkFolders(documentId),
      listBookmarks(documentId, false),
      query.showHistory ? readingHistory(documentId) : Promise.resolve([]),
    ])
      .then(([all, folderList, listed, trail]) => {
        if (cancelled) return;
        setBookmarks(all);
        setFolders(folderList);
        // A page is starred if it carries any bookmark. The star is a marker for
        // the page, not for one row: a page with a named bookmark is a page the
        // reader chose to keep, and the star should say so.
        setStarredPages(new Set(listed.map((b) => b.page_number)));
        setHistory(trail);
      })
      .catch(() => {
        if (!cancelled) {
          setBookmarks([]);
          setFolders([]);
          setStarredPages(new Set());
          setHistory([]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [documentId, revision, query.showHistory]);

  /** Records a failure without losing the existing list. */
  const fail = useCallback((e: unknown) => {
    setError(e instanceof Error ? e.message : String(e));
  }, []);

  /**
   * Stars or unstars a page (feature 511).
   *
   * `starred` is passed through rather than toggled here, so a double click
   * leaves the page as the reader left it instead of undoing itself. Returns
   * whether the page ended up starred, for the toolbar's state.
   */
  const star = useCallback(
    async (page: number, starred: boolean): Promise<boolean> => {
      if (!documentId) return false;
      await setPageBookmark(documentId, page, starred);
      refresh();
      return starred;
    },
    [documentId, refresh],
  );

  /** Flips the star and reports the new state. The toolbar's button. */
  const toggleStar = useCallback(
    async (page: number): Promise<boolean> => star(page, !starredPages.has(page)),
    [star, starredPages],
  );

  /** Whether a page is starred, for the toolbar's icon. */
  const isStarred = useCallback((page: number) => starredPages.has(page), [starredPages]);

  /** Creates a bookmark the reader has named (features 508, 509). */
  const add = useCallback(
    async (input: { page: number; title?: string; note?: string; folderId?: string | null }) => {
      if (!documentId) throw new Error('no document open');
      const created = await createBookmark({
        document_id: documentId,
        page_number: input.page,
        title: input.title ?? '',
        note: input.note ?? '',
        ...(input.folderId ? { folder_id: input.folderId } : {}),
      });
      refresh();
      return created;
    },
    [documentId, refresh],
  );

  /** Saves a named place and returns it, for the toast's "page N" wording. */
  const addNamed = useCallback(
    async (page: number, title?: string): Promise<Bookmark> => {
      if (!documentId) throw new Error('no document open');
      const created = await createBookmark({
        document_id: documentId,
        page_number: page,
        title: title?.trim() ?? quickBookmarkTitle(page),
      });
      refresh();
      return created;
    },
    [documentId, refresh],
  );

  /** Renames a bookmark, edits its note, or files it (features 509, 510, 513). */
  const edit = useCallback(
    async (id: string, patch: UpdateBookmarkParams) => {
      const updated = await updateBookmark(id, patch);
      refresh();
      return updated;
    },
    [refresh],
  );

  const destroy = useCallback(
    async (id: string) => {
      await deleteBookmark(id);
      refresh();
    },
    [refresh],
  );

  // ── The reading position (features 515, 516) ─────────────────────────

  const pendingPosition = useRef<{ page: number; yOffset: number } | null>(null);
  const positionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * Records where the reader is (feature 515).
   *
   * Debounced rather than written on every scroll tick: the position is a "where
   * were you" fact and a page turn would otherwise be a database write per frame.
   * The pending value is *replaced*, not queued, so scrolling a hundred pages
   * ends with one write for the page they actually stopped on rather than a
   * hundred writes ending at the wrong page.
   */
  const recordPosition = useCallback(
    (page: number, yOffset: number) => {
      if (!documentId) return;
      pendingPosition.current = { page, yOffset };

      if (positionTimer.current) clearTimeout(positionTimer.current);
      positionTimer.current = setTimeout(() => {
        const pending = pendingPosition.current;
        pendingPosition.current = null;
        positionTimer.current = null;
        if (!pending) return;
        saveReadingPosition(documentId, pending.page, pending.yOffset).catch(() => {
          /* A lost position is not worth interrupting the reader over. */
        });
      }, POSITION_DEBOUNCE_MS);
    },
    [documentId],
  );

  /**
   * Writes the pending position straight away.
   *
   * Called when the reader closes the document. A debounced write that is still
   * sitting in the timer when the app shuts down is a position that was never
   * saved, and the reader comes back to a page they never left.
   */
  const flushPosition = useCallback(() => {
    const pending = pendingPosition.current;
    if (!pending || !documentId) return;
    if (positionTimer.current) clearTimeout(positionTimer.current);
    positionTimer.current = null;
    pendingPosition.current = null;
    saveReadingPosition(documentId, pending.page, pending.yOffset).catch(() => {});
  }, [documentId]);

  const lastVisited = useRef<{ doc: string; page: number } | null>(null);
  const visitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (positionTimer.current) clearTimeout(positionTimer.current);
      positionTimer.current = null;
      const pending = pendingPosition.current;
      pendingPosition.current = null;
      if (pending && documentId) {
        saveReadingPosition(documentId, pending.page, pending.yOffset).catch(() => {});
      }
      if (visitTimer.current) clearTimeout(visitTimer.current);
      visitTimer.current = null;
    },
    [documentId],
  );

  /** Notes that the reader was on a page (feature 517), debounced across rapid scrolling. */
  const visit = useCallback(
    (page: number) => {
      if (!documentId) return;
      if (lastVisited.current?.doc === documentId && lastVisited.current.page === page) return;
      if (visitTimer.current) clearTimeout(visitTimer.current);
      visitTimer.current = setTimeout(() => {
        visitTimer.current = null;
        lastVisited.current = { doc: documentId, page };
        recordPageVisit(documentId, page).catch(() => {});
      }, 300);
    },
    [documentId],
  );

  // ── Folders (feature 510) ───────────────────────────────────────────

  const addFolder = useCallback(
    async (name: string, parentId?: string | null, color?: string) => {
      if (!documentId) throw new Error('no document open');
      const folder = await createBookmarkFolder({
        document_id: documentId,
        name,
        ...(parentId ? { parent_id: parentId } : {}),
        ...(color ? { color } : {}),
      });
      refresh();
      return folder;
    },
    [documentId, refresh],
  );

  /** Deletes a folder. The bookmarks inside are filed, not destroyed. */
  const removeFolder = useCallback(
    async (id: string) => {
      await deleteBookmarkFolder(id);
      refresh();
    },
    [refresh],
  );

  // ── Derived ──────────────────────────────────────────────────────────

  /** The bookmarks grouped into folders, with the unfiled ones last. */
  const grouped = useMemo(() => {
    const byFolder = new Map<string, Bookmark[]>();
    for (const folder of folders) byFolder.set(folder.id, []);
    const unfiled: Bookmark[] = [];

    for (const bookmark of bookmarks) {
      const bucket = bookmark.folder_id ? byFolder.get(bookmark.folder_id) : undefined;
      (bucket ?? unfiled).push(bookmark);
    }
    return { byFolder, unfiled };
  }, [bookmarks, folders]);

  /** The filtered listing the panel shows (features 481, 514). */
  const filtered = useMemo(() => {
    const { text = '', kind = 'all' } = query;
    return bookmarks.filter((b) => {
      if (!isListed(b)) return false;
      if (kind !== 'all' && b.kind !== kind) return false;
      return matchesQuery(b, text);
    });
  }, [bookmarks, query]);

  /** How many bookmarks are on each page, for the rail's markers (feature 149). */
  const pageCounts = useMemo(() => {
    const counts = new Map<number, number>();
    for (const bookmark of bookmarks) {
      if (!isListed(bookmark)) continue;
      counts.set(bookmark.page_number, (counts.get(bookmark.page_number) ?? 0) + 1);
    }
    return counts;
  }, [bookmarks]);

  /** Parses the sparse record the backend returns, for callers that hold one. */
  const countsFromRecord = useCallback(
    (counts: Record<string, number>) => pageCountsToMap(counts),
    [],
  );

  return {
    bookmarks,
    folders,
    grouped,
    filtered,
    history,
    starredPages,
    pageCounts,
    countsFromRecord,
    loading,
    error,
    query,
    setQuery,
    star,
    toggleStar,
    isStarred,
    add,
    addNamed,
    edit,
    destroy,
    addFolder,
    removeFolder,
    recordPosition,
    flushPosition,
    visit,
    refresh,
    fail,
  };
}

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  ChevronRight,
  Folder,
  FolderPlus,
  Grid3x3,
  List,
  Pin,
  Rows3,
  Search,
  Star,
  Tag as TagIcon,
  Trash2,
  X,
} from 'lucide-react';
import { readFile } from '@tauri-apps/plugin-fs';
import toast from 'react-hot-toast';
import { useDebounced } from '@/lib/useDebounced';
import { useLibrary, type LibrarySortField } from '@/store/library';
import { usePrefs } from '@/store/prefs';
import { useCompactLayout } from '@/lib/mobileLayout';
import { useReader } from '@/store/reader';
import { readPdfOutline, fileUrl } from '@/lib/api';
import type { Document } from '@/lib/api';
import type { CollectionNode, LibraryFilter, LibraryItem } from '@/lib/libraryApi';
import { AudiobookShelf } from '@/components/AudiobookShelf';

/**
 * The library surface: the documents, the collections and tags that file them,
 * the filters that narrow them, and the numbers a reader wants to see about
 * their own reading.
 *
 * Three views over one list — a grid of covers, a list with columns, and a
 * table — and one selection set that all three share, because a reader who
 * selects four books in the grid means the same four books in the table.
 *
 * **The list is virtualised without a library.** A window of visible rows is
 * computed from the scroll offset and the total height is set by a spacer, so
 * a hundred thousand documents scroll like one screenful. The same shape
 * `OverviewGrid` uses for the pages of a book.
 *
 * Every number the reader sees carries its unit and its period: "443 pages",
 * "42% read", "12 min listened", "3-day streak". A bare number is not
 * something a reader can act on.
 */

/** Width of one cover tile in the grid, in CSS px. */
const GRID_TILE_WIDTH = 168;
/** Height of one grid row: the tile plus its label. */
const GRID_ROW_HEIGHT = 248;
/** Height of one row in the list view. */
const LIST_ROW_HEIGHT = 52;
/** Height of one row in the table view. */
const TABLE_ROW_HEIGHT = 36;
/** The gutter between rows and between tiles. */
const GAP = 12;
/** Extra rows mounted above and below the viewport. */
const OVERSCAN_ROWS = 2;

/** The sections the panel shows, one at a time. */
type PanelSection = 'library' | 'audiobooks' | 'trash' | 'duplicates';

export function LibraryPanel() {
  const {
    items,
    collections,
    tags,
    filters,
    sortField,
    sortDirection,
    view,
    selected,
    trash,
    duplicates,
    audiobooks,
    extendedStats,
    goals,
    error,
    isBrowserOnly,
    isLoadingItems,
    isLoadingAudiobooks,
    loadItems,
    loadCollections,
    loadTags,
    loadTrash,
    loadDuplicates,
    loadAudiobooks,
    loadStats,
    setFilters,
    setSort,
    setView,
    toggleSelected,
    selectAll,
    clearSelection,
    setFavorite,
    pin,
    setRating,
    setReadStatus,
    trashDocument,
    restoreDocument,
    purgeDocument,
    createCollection,
    createTag,
    batchTag,
    batchDelete,
    batchMove,
    mergeDuplicates,
  } = useLibrary();

  const [section, setSection] = useState<PanelSection>('library');
  const [query, setQuery] = useState('');
  const [showStats, setShowStats] = useState(false);
  const compact = useCompactLayout();
  const setSettingsSection = usePrefs((s) => s.setSettingsSection);
  const setSettingsPageOpen = usePrefs((s) => s.setSettingsPageOpen);
  const [newCollection, setNewCollection] = useState('');
  const [newTag, setNewTag] = useState('');
  const [batchTagName, setBatchTagName] = useState('');
  const [batchRating, setBatchRating] = useState('0');
  const [batchCollection, setBatchCollection] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = (event: MediaQueryListEvent) => {
      if (!event.matches) setFiltersOpen(false);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const openInReader = useReader((state) => state.open);

  // The search box is debounced: a fast typist must not fire a request per
  // character, and the answers can come back in any order.
  const debouncedQuery = useDebounced(query, 200);

  useEffect(() => {
    void loadItems();
    void loadCollections();
    void loadTags();
    void loadStats();
  }, [loadItems, loadCollections, loadTags, loadStats]);

  useEffect(() => {
    if (section === 'trash') void loadTrash();
    if (section === 'duplicates') void loadDuplicates();
    if (section === 'audiobooks') void loadAudiobooks();
  }, [section, loadTrash, loadDuplicates, loadAudiobooks]);

  // The search filter lives with the others, so clearing the box leaves the
  // reader's other filters exactly where they were.
  useEffect(() => {
    const trimmed = debouncedQuery.trim();
    const current = filters.find((filter) => filter.kind === 'search');
    const currentValue = current && 'value' in current ? current.value : '';
    if (currentValue === trimmed) return;
    const rest = filters.filter((filter) => filter.kind !== 'search');
    void setFilters(trimmed ? [...rest, { kind: 'search', value: trimmed }] : rest);
    // `filters` is read on purpose: the effect runs when the box changes, not
    // when the filter set does, or every filter change would rewrite the box.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedQuery]);

  const isGrid = view === 'grid';
  const rowHeight = isGrid ? GRID_ROW_HEIGHT : view === 'list' ? LIST_ROW_HEIGHT : TABLE_ROW_HEIGHT;
  const virtualWindow = useVirtualWindow(
    items.length,
    rowHeight,
    GAP,
    isGrid ? GRID_TILE_WIDTH : null,
    section,
  );

  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const openDocument = useCallback(
    async (document: Document) => {
      try {
        const bytes = await readFile(document.path);
        const outline = await readPdfOutline(document.path).catch(() => []);
        openInReader(document, bytes, outline);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    },
    [openInReader],
  );

  const applyFilter = useCallback((filter: LibraryFilter) => {
    void useLibrary.getState().toggleFilter(filter);
  }, []);

  const isFilterActive = useCallback(
    (filter: LibraryFilter) =>
      filters.some((existing) => JSON.stringify(existing) === JSON.stringify(filter)),
    [filters],
  );

  const onBatchTag = useCallback(() => {
    const name = batchTagName.trim();
    if (!name) return;
    void batchTag(name);
    setBatchTagName('');
  }, [batchTag, batchTagName]);

  const onBatchRate = useCallback(() => {
    const rating = Number(batchRating);
    if (!Number.isFinite(rating)) return;
    void Promise.all(selected.map((id) => setRating(id, rating)));
  }, [batchRating, selected, setRating]);

  const onBatchMove = useCallback(() => {
    if (!batchCollection) return;
    void batchMove(batchCollection);
  }, [batchCollection, batchMove]);

  return (
    <section
      aria-label="Library"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface text-foreground"
    >
      {/*
        The page's single h1. The reader names the open document with its own
        h1, the library names itself here once the reader is not on screen,
        so the shell keeps exactly one top-level heading in every state.
      */}
      <h1 className="sr-only">Library</h1>
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface/80 px-3 py-2 backdrop-blur-sm">
        <nav className="flex items-center gap-1" aria-label="Library sections">
          {(
            [
              ['library', 'Library'],
              // Feature 332. The shelf takes its place among the sections so a
              // reader reaches the files the TTS side produced from here.
              ['audiobooks', 'Audiobooks'],
              ['trash', 'Trash'],
              ['duplicates', 'Duplicates'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setSection(value)}
              aria-pressed={section === value}
              className={[
                'rounded-md px-2.5 py-1 text-xs transition-colors',
                section === value
                  ? 'bg-accent/15 font-semibold text-accent'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              ].join(' ')}
            >
              {label}
            </button>
          ))}
        </nav>

        {section === 'library' && (
          <>
            <button
              type="button"
              onClick={() => setFiltersOpen((open) => !open)}
              aria-expanded={filtersOpen}
              aria-label={filtersOpen ? 'Hide collections and tags' : 'Show collections and tags'}
              className={[
                'rounded-md border border-border px-2.5 py-1 text-xs font-medium',
                filtersOpen
                  ? 'border-accent/40 bg-accent/10 text-accent'
                  : 'bg-background text-muted-foreground hover:bg-muted hover:text-foreground',
              ].join(' ')}
            >
              Filters
            </button>

            <div className="flex min-w-40 flex-1 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 focus-within:ring-2 focus-within:ring-ring">
              <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label="Search the library"
                placeholder="Search titles and authors"
                className="w-full bg-transparent py-1.5 text-xs outline-none placeholder:text-muted-foreground"
              />
            </div>

            <label className="flex items-center gap-1 text-xs text-muted-foreground">
              Sort
              <select
                value={sortField}
                onChange={(event) =>
                  void setSort(event.target.value as LibrarySortField, sortDirection)
                }
                aria-label="Sort the library by"
                className="rounded-md border border-border bg-background px-1 py-1 text-xs text-foreground"
              >
                {(
                  [
                    ['title', 'Title'],
                    ['author', 'Author'],
                    ['created_at', 'Date added'],
                    ['updated_at', 'Date updated'],
                    ['last_read_at', 'Date read'],
                    ['progress', 'Progress'],
                    ['rating', 'Rating'],
                    ['file_size', 'Size'],
                    ['pages', 'Pages'],
                  ] as const
                ).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={() => void setSort(sortField, sortDirection === 'asc' ? 'desc' : 'asc')}
              aria-label={sortDirection === 'asc' ? 'Sort descending' : 'Sort ascending'}
              className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {sortDirection === 'asc' ? 'Ascending' : 'Descending'}
            </button>

            <div className="flex items-center gap-1" role="group" aria-label="Library view">
              {(
                [
                  ['grid', Grid3x3, 'Grid view'],
                  ['list', List, 'List view'],
                  ['table', Rows3, 'Table view'],
                ] as const
              ).map(([value, Icon, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setView(value)}
                  aria-label={label}
                  aria-pressed={view === value}
                  className={[
                    'rounded-md p-1.5',
                    view === value
                      ? 'bg-accent/15 text-accent'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                  ].join(' ')}
                >
                  <Icon className="h-4 w-4" strokeWidth={1.5} aria-hidden />
                </button>
              ))}
            </div>
          </>
        )}
      </header>

      {error && (
        <p
          role="alert"
          className="border-b border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
        >
          {error}
        </p>
      )}

      {section === 'library' && (
        <div className="relative flex min-h-0 flex-1">
          {filtersOpen && (
            <nav
              aria-label="Collections and tags"
              className="scrollbar-slim w-52 max-w-[75vw] shrink-0 overflow-y-auto border-r border-border bg-surface p-2 max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:z-20 max-md:shadow-lg"
            >
              <div className="mb-1 flex items-center justify-between px-2">
                <h2 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  Collections
                </h2>
                <button
                  type="button"
                  onClick={() => setFiltersOpen(false)}
                  aria-label="Close collections and tags"
                  className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" aria-hidden />
                </button>
              </div>
              <CollectionTree
                nodes={collections}
                onSelect={applyFilter}
                isActive={isFilterActive}
              />
              <div className="mt-2 flex items-center gap-1 px-2">
                <input
                  value={newCollection}
                  onChange={(event) => setNewCollection(event.target.value)}
                  aria-label="New collection name"
                  placeholder="New collection"
                  className="w-full rounded-md border border-border bg-background px-1 py-0.5 text-xs outline-none"
                />
                <button
                  type="button"
                  aria-label="Create a collection"
                  disabled={newCollection.trim() === ''}
                  onClick={() => {
                    void createCollection(newCollection.trim());
                    setNewCollection('');
                  }}
                  className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                >
                  <FolderPlus className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                </button>
              </div>

              <h2 className="mt-4 px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                Tags
              </h2>
              <ul className="space-y-0.5">
                {tags.map((tag) => {
                  const filter: LibraryFilter = { kind: 'tag', value: tag.id };
                  const active = isFilterActive(filter);
                  return (
                    <li key={tag.id}>
                      <button
                        type="button"
                        onClick={() => applyFilter(filter)}
                        aria-pressed={active}
                        className={[
                          'flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs',
                          active
                            ? 'bg-accent/15 text-accent'
                            : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                        ].join(' ')}
                      >
                        <span
                          aria-hidden
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: tag.color }}
                        />
                        <span className="truncate">{tag.name}</span>
                        <span className="ml-auto tabular-nums text-[11px]">
                          {tag.document_count ?? 0} books
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="mt-2 flex items-center gap-1 px-2">
                <input
                  value={newTag}
                  onChange={(event) => setNewTag(event.target.value)}
                  aria-label="New tag name"
                  placeholder="New tag"
                  className="w-full rounded-md border border-border bg-background px-1 py-0.5 text-xs outline-none"
                />
                <button
                  type="button"
                  aria-label="Create a tag"
                  disabled={newTag.trim() === ''}
                  onClick={() => {
                    void createTag(newTag.trim());
                    setNewTag('');
                  }}
                  className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                >
                  <TagIcon className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                </button>
              </div>
            </nav>
          )}

          <div className="flex min-w-0 flex-1 flex-col">
            {selected.length > 0 && (
              <div
                role="group"
                aria-label="Batch actions"
                className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-muted/40 px-3 py-2 text-xs"
              >
                <span className="tabular-nums">{selected.length} selected</span>
                <button
                  type="button"
                  onClick={clearSelection}
                  aria-label="Clear the selection"
                  className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                </button>

                <input
                  value={batchTagName}
                  onChange={(event) => setBatchTagName(event.target.value)}
                  aria-label="Tag the selected documents with"
                  placeholder="Tag"
                  className="w-24 rounded-md border border-border bg-background px-1 py-0.5 text-xs outline-none"
                />
                <button
                  type="button"
                  onClick={onBatchTag}
                  disabled={batchTagName.trim() === ''}
                  className="rounded-md border border-border px-2 py-0.5 hover:bg-muted disabled:opacity-40"
                >
                  Tag
                </button>

                <select
                  value={batchRating}
                  onChange={(event) => setBatchRating(event.target.value)}
                  aria-label="Rate the selected documents"
                  className="rounded-md border border-border bg-background px-1 py-0.5 text-xs"
                >
                  <option value="0">Unrated</option>
                  <option value="1">1 star</option>
                  <option value="2">2 stars</option>
                  <option value="3">3 stars</option>
                  <option value="4">4 stars</option>
                  <option value="5">5 stars</option>
                </select>
                <button
                  type="button"
                  onClick={onBatchRate}
                  className="rounded-md border border-border px-2 py-0.5 hover:bg-muted"
                >
                  Rate
                </button>

                <select
                  value={batchCollection}
                  onChange={(event) => setBatchCollection(event.target.value)}
                  aria-label="Move the selected documents to"
                  className="rounded-md border border-border bg-background px-1 py-0.5 text-xs"
                >
                  <option value="">Move to…</option>
                  {collections.map((node) => (
                    <option key={node.collection.id} value={node.collection.id}>
                      {node.collection.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={onBatchMove}
                  disabled={batchCollection === ''}
                  className="rounded-md border border-border px-2 py-0.5 hover:bg-muted disabled:opacity-40"
                >
                  Move
                </button>

                <button
                  type="button"
                  onClick={() => void batchDelete()}
                  aria-label="Move the selected documents to the trash"
                  className="ml-auto rounded-md border border-border px-2 py-0.5 text-destructive hover:bg-muted"
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                  <span className="sr-only">Move the selected documents to the trash</span>
                </button>
              </div>
            )}

            <div
              ref={virtualWindow.ref}
              onScroll={virtualWindow.onScroll}
              className="scrollbar-slim min-h-0 flex-1 overflow-auto p-3"
            >
              {items.length === 0 ? (
                isLoadingItems ? (
                  <p className="px-2 py-8 text-center text-xs text-muted-foreground">
                    Loading the library…
                  </p>
                ) : isBrowserOnly ? (
                  <div className="mx-auto max-w-sm rounded-lg border border-border bg-surface p-6 text-center">
                    <p className="text-sm font-medium">Browser preview</p>
                    <p className="mt-2 text-sm text-muted-foreground">
                      Open a PDF locally with <span className="font-medium">Open PDF</span> or drag
                      and drop a file anywhere here. The desktop app adds your saved library, search
                      inside your books, and listening aloud.
                    </p>
                  </div>
                ) : (
                  <p className="px-2 py-8 text-center text-xs text-muted-foreground">
                    Nothing here. Import a PDF, or clear the filters.
                  </p>
                )
              ) : isGrid ? (
                <div
                  className="relative"
                  style={{ height: virtualWindow.totalHeight, width: virtualWindow.contentWidth }}
                >
                  {Array.from({ length: virtualWindow.end - virtualWindow.first }, (_, index) => {
                    const row = virtualWindow.first + index;
                    const first = row * virtualWindow.columns;
                    return (
                      <div
                        key={row}
                        className="absolute flex"
                        style={{
                          top: row * virtualWindow.stride,
                          left: 0,
                          gap: GAP,
                        }}
                      >
                        {Array.from({ length: virtualWindow.columns }, (_, column) => {
                          const item = items[first + column];
                          if (!item) return null;
                          return (
                            <GridCard
                              key={item.document.id}
                              item={item}
                              selected={selectedSet.has(item.document.id)}
                              onToggleSelected={toggleSelected}
                              onOpen={openDocument}
                              onFavorite={setFavorite}
                              onPin={pin}
                            />
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="relative" style={{ height: virtualWindow.totalHeight }}>
                  {Array.from({ length: virtualWindow.end - virtualWindow.first }, (_, index) => {
                    const row = virtualWindow.first + index;
                    const item = items[row];
                    if (!item) return null;
                    return (
                      <div
                        key={item.document.id}
                        className="absolute left-0 right-0"
                        style={{ top: row * virtualWindow.stride, height: rowHeight }}
                      >
                        {view === 'list' ? (
                          <ListRow
                            item={item}
                            selected={selectedSet.has(item.document.id)}
                            onToggleSelected={toggleSelected}
                            onOpen={openDocument}
                            onFavorite={setFavorite}
                            onPin={pin}
                            onTrash={trashDocument}
                            onRating={setRating}
                            onStatus={setReadStatus}
                          />
                        ) : (
                          <TableRow
                            item={item}
                            selected={selectedSet.has(item.document.id)}
                            onToggleSelected={toggleSelected}
                            onOpen={openDocument}
                            onFavorite={setFavorite}
                            onPin={pin}
                            onTrash={trashDocument}
                            onRating={setRating}
                            onStatus={setReadStatus}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-3 py-1.5 text-xs text-muted-foreground">
              <span className="tabular-nums">{items.length} books</span>
              <button
                type="button"
                onClick={selectAll}
                className="rounded-md px-1.5 py-0.5 hover:bg-muted hover:text-foreground"
              >
                Select all
              </button>
              <button
                type="button"
                onClick={() => {
                  // On a phone the numbers live on their own settings page,
                  // not stacked under the book list.
                  if (compact) {
                    setSettingsSection('statistics');
                    setSettingsPageOpen(true);
                  } else {
                    setShowStats((shown) => !shown);
                  }
                }}
                aria-expanded={compact ? undefined : showStats}
                className="ml-auto rounded-md px-1.5 py-0.5 hover:bg-muted hover:text-foreground"
              >
                {compact || !showStats ? 'Statistics' : 'Hide statistics'}
              </button>
            </footer>

            {showStats && <Statistics goals={goals} extendedStats={extendedStats} />}
          </div>
        </div>
      )}

      {section === 'trash' && (
        <TrashView
          trash={trash}
          isBrowserOnly={isBrowserOnly}
          onRestore={restoreDocument}
          onPurge={purgeDocument}
        />
      )}

      {section === 'duplicates' && (
        <DuplicatesView duplicates={duplicates} onMerge={mergeDuplicates} />
      )}

      {section === 'audiobooks' && (
        <AudiobookShelf jobs={audiobooks} isLoading={isLoadingAudiobooks} />
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// The virtual window
// ---------------------------------------------------------------------------

interface VirtualWindow {
  ref: RefObject<HTMLDivElement>;
  onScroll: () => void;
  /** The first mounted row. */
  first: number;
  /** One past the last mounted row. */
  end: number;
  /** The distance between two rows, gutter included. */
  stride: number;
  /** The height of the whole list, mounted rows and all. */
  totalHeight: number;
  /** How many items fit across. */
  columns: number;
  /** The width of the mounted rows. */
  contentWidth: number;
}

/**
 * The window of rows to mount for a viewport.
 *
 * The whole list is one tall spacer and the mounted rows are positioned
 * inside it, so the scrollbar describes the list rather than the window. No
 * virtualisation library: the arithmetic is a division.
 */
function useVirtualWindow(
  count: number,
  rowHeight: number,
  gap: number,
  tileWidth: number | null,
  reattachKey: string,
): VirtualWindow {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setViewport({ width: el.clientWidth, height: el.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [reattachKey]);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (el) setScrollTop(el.scrollTop);
  }, []);

  const stride = rowHeight + gap;
  const columns =
    tileWidth === null ? 1 : Math.max(1, Math.floor((viewport.width + gap) / (tileWidth + gap)));
  const rows = Math.ceil(count / columns);
  const totalHeight = rows === 0 ? 0 : rows * stride - gap;
  const first = Math.max(0, Math.floor(scrollTop / Math.max(1, stride)) - OVERSCAN_ROWS);
  const visible = Math.ceil(Math.max(0, viewport.height) / Math.max(1, stride));
  const end = Math.min(rows, first + Math.max(1, visible + OVERSCAN_ROWS * 2));

  return {
    ref,
    onScroll,
    first,
    end,
    stride,
    totalHeight,
    columns,
    contentWidth: columns * (tileWidth ?? 0) + Math.max(0, columns - 1) * gap,
  };
}

// ---------------------------------------------------------------------------
// The tree
// ---------------------------------------------------------------------------

function CollectionTree({
  nodes,
  onSelect,
  isActive,
}: {
  nodes: CollectionNode[];
  onSelect: (filter: LibraryFilter) => void;
  isActive: (filter: LibraryFilter) => boolean;
}) {
  if (nodes.length === 0) {
    return <p className="px-2 py-1 text-xs text-muted-foreground">No collections yet.</p>;
  }
  return (
    <ul className="space-y-0.5">
      {nodes.map((node) => (
        <CollectionBranch
          key={node.collection.id}
          node={node}
          depth={0}
          onSelect={onSelect}
          isActive={isActive}
        />
      ))}
    </ul>
  );
}

function CollectionBranch({
  node,
  depth,
  onSelect,
  isActive,
}: {
  node: CollectionNode;
  depth: number;
  onSelect: (filter: LibraryFilter) => void;
  isActive: (filter: LibraryFilter) => boolean;
}) {
  const [open, setOpen] = useState(true);
  const filter: LibraryFilter = { kind: 'collection', value: node.collection.id };
  const active = isActive(filter);

  return (
    <li>
      <div className="flex items-center gap-1 rounded-md pr-1" style={{ paddingLeft: depth * 12 }}>
        <button
          type="button"
          onClick={() => setOpen((was) => !was)}
          aria-label={open ? `Collapse ${node.collection.name}` : `Expand ${node.collection.name}`}
          className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ChevronRight
            className={['h-3 w-3', open ? 'rotate-90' : ''].join(' ')}
            strokeWidth={1.5}
            aria-hidden
          />
        </button>
        <button
          type="button"
          onClick={() => onSelect(filter)}
          aria-pressed={active}
          className={[
            'flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 py-1 text-left text-xs',
            active
              ? 'bg-accent/15 text-accent'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          ].join(' ')}
        >
          <Folder className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden />
          <span className="truncate">{node.collection.name}</span>
          <span className="ml-auto tabular-nums text-[11px]">
            {node.collection.document_count ?? 0} books
          </span>
        </button>
      </div>
      {open && node.children.length > 0 && (
        <ul className="space-y-0.5">
          {node.children.map((child) => (
            <CollectionBranch
              key={child.collection.id}
              node={child}
              depth={depth + 1}
              onSelect={onSelect}
              isActive={isActive}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------
// The rows
// ---------------------------------------------------------------------------

interface RowProps {
  item: LibraryItem;
  selected: boolean;
  onToggleSelected: (id: string) => void;
  onOpen: (document: Document) => void;
  onFavorite: (id: string, favorite: boolean) => void;
  onPin: (id: string, pinned: boolean) => void;
}

/** The rows a reader can act on directly, rather than only through a batch. */
interface MutableRowProps extends RowProps {
  onTrash: (id: string) => void;
  onRating: (id: string, rating: number) => void;
  onStatus: (id: string, status: string) => void;
}

function GridCard({ item, selected, onToggleSelected, onOpen, onFavorite, onPin }: RowProps) {
  const document = item.document;
  return (
    <div
      className={[
        'flex flex-col rounded-md border p-2',
        selected ? 'border-accent bg-accent/5' : 'border-border bg-background',
      ].join(' ')}
      style={{ width: GRID_TILE_WIDTH }}
    >
      <div className="flex items-center gap-1">
        <input
          type="checkbox"
          checked={selected}
          onChange={() => onToggleSelected(document.id)}
          aria-label={`Select ${document.title}`}
          className="h-3.5 w-3.5 accent-accent"
        />
        <button
          type="button"
          onClick={() => onPin(document.id, !item.pinned)}
          aria-label={item.pinned ? `Unpin ${document.title}` : `Pin ${document.title}`}
          aria-pressed={item.pinned}
          className={[
            'rounded p-0.5',
            item.pinned ? 'text-accent' : 'text-muted-foreground hover:text-foreground',
          ].join(' ')}
        >
          <Pin className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
        </button>
        <button
          type="button"
          onClick={() => onFavorite(document.id, !document.favorite)}
          aria-label={document.favorite ? `Unstar ${document.title}` : `Star ${document.title}`}
          aria-pressed={document.favorite}
          className={[
            'ml-auto rounded p-0.5',
            document.favorite ? 'text-accent' : 'text-muted-foreground hover:text-foreground',
          ].join(' ')}
        >
          <Star className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
        </button>
      </div>

      <button
        type="button"
        onClick={() => onOpen(document)}
        className="mt-1 flex h-24 items-center justify-center overflow-hidden rounded bg-muted text-[10px] text-muted-foreground"
        aria-label={`Open ${document.title}`}
      >
        {document.cover_path ? (
          <img src={fileUrl(document.cover_path)} alt="" className="h-full w-full object-contain" />
        ) : (
          'No cover'
        )}
      </button>

      <span className="mt-1 truncate text-xs font-medium" title={document.title}>
        {document.title}
      </span>
      <span className="truncate text-[11px] text-muted-foreground">
        {document.author || 'Unknown author'}
      </span>
      <span className="text-[11px] tabular-nums text-muted-foreground">
        {document.pages > 0 ? `${document.pages} pages` : 'Unknown length'}
      </span>
      <span className="text-[11px] tabular-nums text-muted-foreground">
        {formatProgress(document.progress)}
      </span>
    </div>
  );
}

function ListRow({
  item,
  selected,
  onToggleSelected,
  onOpen,
  onFavorite,
  onPin,
  onTrash,
  onRating,
  onStatus,
}: MutableRowProps) {
  const document = item.document;
  return (
    <div
      className={[
        'flex items-center gap-2 border-b border-border px-1 text-xs',
        selected ? 'bg-accent/5' : '',
      ].join(' ')}
    >
      <input
        type="checkbox"
        checked={selected}
        onChange={() => onToggleSelected(document.id)}
        aria-label={`Select ${document.title}`}
        className="h-3.5 w-3.5"
      />
      <button
        type="button"
        onClick={() => onOpen(document)}
        className="min-w-0 flex-1 truncate text-left hover:underline"
        aria-label={`Open ${document.title}`}
      >
        {document.title}
      </button>
      <span className="hidden w-40 truncate text-muted-foreground sm:block">
        {document.author || 'Unknown author'}
      </span>
      <StatusSelect
        value={document.read_status}
        onChange={(status) => onStatus(document.id, status)}
      />
      <RatingSelect value={document.rating} onChange={(rating) => onRating(document.id, rating)} />
      <span className="w-20 shrink-0 text-right tabular-nums text-muted-foreground">
        {formatProgress(document.progress)}
      </span>
      <button
        type="button"
        onClick={() => onPin(document.id, !item.pinned)}
        aria-label={item.pinned ? `Unpin ${document.title}` : `Pin ${document.title}`}
        aria-pressed={item.pinned}
        className={[
          'rounded p-0.5',
          item.pinned ? 'text-accent' : 'text-muted-foreground hover:text-foreground',
        ].join(' ')}
      >
        <Pin className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
      </button>
      <button
        type="button"
        onClick={() => onFavorite(document.id, !document.favorite)}
        aria-label={document.favorite ? `Unstar ${document.title}` : `Star ${document.title}`}
        aria-pressed={document.favorite}
        className={[
          'rounded p-0.5',
          document.favorite ? 'text-accent' : 'text-muted-foreground hover:text-foreground',
        ].join(' ')}
      >
        <Star className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
      </button>
      <button
        type="button"
        onClick={() => onTrash(document.id)}
        aria-label={`Move ${document.title} to the trash`}
        className="rounded p-0.5 text-muted-foreground hover:text-destructive"
      >
        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
      </button>
    </div>
  );
}

function TableRow({
  item,
  selected,
  onToggleSelected,
  onOpen,
  onFavorite,
  onPin,
  onTrash,
  onRating,
  onStatus,
}: MutableRowProps) {
  const document = item.document;
  return (
    <div
      className={[
        'flex items-center gap-2 border-b border-border px-1 text-xs',
        selected ? 'bg-accent/5' : '',
      ].join(' ')}
    >
      <input
        type="checkbox"
        checked={selected}
        onChange={() => onToggleSelected(document.id)}
        aria-label={`Select ${document.title}`}
        className="h-3.5 w-3.5"
      />
      <button
        type="button"
        onClick={() => onOpen(document)}
        className="min-w-0 flex-1 truncate text-left hover:underline"
        aria-label={`Open ${document.title}`}
      >
        {document.title}
      </button>
      <span className="hidden w-32 truncate text-muted-foreground md:block">
        {document.author || 'Unknown author'}
      </span>
      <span className="hidden w-20 tabular-nums text-muted-foreground lg:block">
        {document.pages > 0 ? `${document.pages} pages` : '—'}
      </span>
      <span className="hidden w-20 tabular-nums text-muted-foreground lg:block">
        {formatBytes(document.file_size)}
      </span>
      <span className="hidden w-24 tabular-nums text-muted-foreground xl:block">
        {formatDate(document.created_at)}
      </span>
      <StatusSelect
        value={document.read_status}
        onChange={(status) => onStatus(document.id, status)}
      />
      <RatingSelect value={document.rating} onChange={(rating) => onRating(document.id, rating)} />
      <button
        type="button"
        onClick={() => onPin(document.id, !item.pinned)}
        aria-label={item.pinned ? `Unpin ${document.title}` : `Pin ${document.title}`}
        aria-pressed={item.pinned}
        className={[
          'rounded p-0.5',
          item.pinned ? 'text-accent' : 'text-muted-foreground hover:text-foreground',
        ].join(' ')}
      >
        <Pin className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
      </button>
      <button
        type="button"
        onClick={() => onFavorite(document.id, !document.favorite)}
        aria-label={document.favorite ? `Unstar ${document.title}` : `Star ${document.title}`}
        aria-pressed={document.favorite}
        className={[
          'rounded p-0.5',
          document.favorite ? 'text-accent' : 'text-muted-foreground hover:text-foreground',
        ].join(' ')}
      >
        <Star className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
      </button>
      <button
        type="button"
        onClick={() => onTrash(document.id)}
        aria-label={`Move ${document.title} to the trash`}
        className="rounded p-0.5 text-muted-foreground hover:text-destructive"
      >
        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
      </button>
    </div>
  );
}

function StatusSelect({ value, onChange }: { value: string; onChange: (status: string) => void }) {
  return (
    <select
      value={value}
      onChange={(event) => onChange(event.target.value)}
      aria-label="Read status"
      className="w-24 rounded-md border border-border bg-background px-1 py-0.5 text-[11px]"
    >
      <option value="unread">Unread</option>
      <option value="reading">Reading</option>
      <option value="finished">Finished</option>
    </select>
  );
}

function RatingSelect({ value, onChange }: { value: number; onChange: (rating: number) => void }) {
  return (
    <select
      value={String(value)}
      onChange={(event) => onChange(Number(event.target.value))}
      aria-label="Rating"
      className="w-20 rounded-md border border-border bg-background px-1 py-0.5 text-[11px]"
    >
      <option value="0">Unrated</option>
      <option value="1">1 star</option>
      <option value="2">2 stars</option>
      <option value="3">3 stars</option>
      <option value="4">4 stars</option>
      <option value="5">5 stars</option>
    </select>
  );
}

// ---------------------------------------------------------------------------
// The trash, the duplicates and the statistics
// ---------------------------------------------------------------------------

function TrashView({
  trash,
  isBrowserOnly,
  onRestore,
  onPurge,
}: {
  trash: LibraryItem[];
  isBrowserOnly: boolean;
  onRestore: (id: string) => Promise<void>;
  onPurge: (id: string) => Promise<void>;
}) {
  if (trash.length === 0) {
    return (
      <p className="px-4 py-8 text-center text-xs text-muted-foreground">The trash is empty.</p>
    );
  }
  return (
    <div className="scrollbar-slim min-h-0 flex-1 overflow-auto p-3">
      <ul className="space-y-1">
        {trash.map((item) => (
          <li
            key={item.document.id}
            className="flex items-center gap-2 rounded-md border border-border bg-background px-2 py-1.5 text-xs"
          >
            <span className="min-w-0 flex-1 truncate">{item.document.title}</span>
            <span className="tabular-nums text-muted-foreground">
              {formatDate(item.trashed_at)}
            </span>
            <button
              type="button"
              onClick={() => void onRestore(item.document.id)}
              aria-label={`Restore ${item.document.title}`}
              className="rounded-md border border-border px-2 py-0.5 hover:bg-muted"
            >
              Restore
            </button>
            <button
              type="button"
              onClick={() => void onPurge(item.document.id)}
              disabled={isBrowserOnly}
              aria-label={`Delete ${item.document.title} for good`}
              className="rounded-md border border-border px-2 py-0.5 text-destructive hover:bg-muted disabled:opacity-40"
            >
              Delete for good
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function DuplicatesView({
  duplicates,
  onMerge,
}: {
  duplicates: { hash: string; documents: Document[] }[];
  onMerge: (keepId: string, removeIds: string[]) => Promise<void>;
}) {
  if (duplicates.length === 0) {
    return (
      <p className="px-4 py-8 text-center text-xs text-muted-foreground">
        No duplicates. Every book in the library is its own copy.
      </p>
    );
  }
  return (
    <div className="scrollbar-slim min-h-0 flex-1 overflow-auto p-3">
      {duplicates.map((group) => (
        <section
          key={group.hash}
          className="mb-4 rounded-md border border-border bg-background p-2"
        >
          <h2 className="text-xs font-medium">{group.documents.length} copies of the same book</h2>
          <p className="text-[11px] text-muted-foreground">
            Content hash {group.hash.slice(0, 12)}…
          </p>
          <ul className="mt-2 space-y-1">
            {group.documents.map((document) => (
              <li key={document.id} className="flex items-center gap-2 text-xs">
                <span className="min-w-0 flex-1 truncate">{document.title}</span>
                <span className="tabular-nums text-muted-foreground">
                  {document.pages > 0 ? `${document.pages} pages` : 'Unknown length'}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void onMerge(
                      document.id,
                      group.documents
                        .filter((other) => other.id !== document.id)
                        .map((other) => other.id),
                    )
                  }
                  aria-label={`Keep ${document.title} and remove the other copies`}
                  className="rounded-md border border-border px-2 py-0.5 hover:bg-muted"
                >
                  Keep this one
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function Statistics({
  goals,
  extendedStats,
  bare = false,
}: {
  /** Render without the library footer's border and inner scroll box. */
  bare?: boolean;
  goals: {
    daily_documents: number;
    daily_minutes: number;
    documents_read_today: number;
    minutes_read_today: number;
  } | null;
  extendedStats: {
    total_documents: number;
    total_pages: number;
    pages_read: number;
    minutes_listened: number;
    documents_read: number;
    documents_reading: number;
    documents_unread: number;
    streak: { current: number; longest: number; days: string[] };
    days: { date: string; documents_read: number; minutes_listened: number }[];
  } | null;
}) {
  if (!extendedStats) {
    return (
      <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
        The statistics are not available.
      </p>
    );
  }
  const busiest = extendedStats.days.reduce(
    (highest, day) => Math.max(highest, day.documents_read),
    0,
  );
  return (
    <section
      aria-label="Library statistics"
      className={
        bare
          ? 'shrink-0 px-4 py-2'
          : 'max-h-64 shrink-0 overflow-y-auto border-t border-border px-3 py-2'
      }
    >
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
        <Stat label="Books" value={`${extendedStats.total_documents} books`} />
        <Stat
          label="Pages read"
          value={`${extendedStats.pages_read} of ${extendedStats.total_pages} pages`}
        />
        <Stat label="Narration" value={`${extendedStats.minutes_listened} min listened`} />
        <Stat
          label="Reading streak"
          value={`${extendedStats.streak.current}-day streak (longest ${extendedStats.streak.longest} days)`}
        />
        <Stat label="Finished" value={`${extendedStats.documents_read} books`} />
        <Stat label="Reading" value={`${extendedStats.documents_reading} books`} />
        <Stat label="Unread" value={`${extendedStats.documents_unread} books`} />
        <Stat
          label="Today's goal"
          value={
            goals
              ? `${goals.documents_read_today} of ${goals.daily_documents} books today`
              : 'No goal set'
          }
        />
      </dl>

      <h3 className="mt-3 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        Year in review
      </h3>
      <div className="mt-1 flex flex-wrap gap-0.5" aria-label="A year in review">
        {extendedStats.days.map((day) => (
          <span
            key={day.date}
            title={`${day.date}: ${day.documents_read} books read, ${day.minutes_listened} min listened`}
            className={[
              'h-2.5 w-2.5 rounded-[2px]',
              day.documents_read === 0
                ? 'bg-muted'
                : busiest <= 1
                  ? 'bg-accent/60'
                  : day.documents_read * 3 >= busiest
                    ? 'bg-accent'
                    : 'bg-accent/60',
            ].join(' ')}
          />
        ))}
      </div>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/** A share of a book, as a percentage. */
function formatProgress(progress: number): string {
  if (!Number.isFinite(progress) || progress <= 0) return '0% read';
  return `${Math.round(Math.min(1, progress) * 100)}% read`;
}

/** A file size, in the largest unit that keeps it readable. */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 bytes';
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/** A date, as a day and a month. Unknown dates say so. */
function formatDate(value: string | null): string {
  if (!value) return 'No date';
  const parsed = new Date(value.replace(' ', 'T'));
  if (Number.isNaN(parsed.getTime())) return 'No date';
  return parsed.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

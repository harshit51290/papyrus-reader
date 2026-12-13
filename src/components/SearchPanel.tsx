/**
 * The search surface.
 *
 * One panel that holds the whole of it: the box, the options a reader can
 * see, the results with their snippets, the next and previous match, the
 * saved searches, the recent searches, and the state of the index.
 *
 * The panel owns the search *surface* and nothing else. Where a result leads
 * is somebody else's decision — the reader surface owns the page, so the
 * panel says "page 12" and calls `onNavigate`; it does not turn the page
 * itself.
 *
 * The IPC layer is the only thing mocked in the tests. Everything else — the
 * query builder, the ordering, the snippet splitting, the CSV — runs for
 * real.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bookmark,
  ChevronDown,
  ChevronUp,
  Download,
  History,
  RefreshCw,
  Search as SearchIcon,
  Trash2,
  X,
} from 'lucide-react';
import { save as saveFileDialog } from '@tauri-apps/plugin-dialog';
import { writeTextFile } from '@tauri-apps/plugin-fs';
import {
  buildQuery,
  formatSnippet,
  highlightTerms,
  isTextHit,
  resultOrder,
  SCOPE_LABELS,
  SEARCH_SCOPE_KINDS,
  SORT_LABELS,
  toCsv,
  DEFAULT_SEARCH_OPTIONS,
  type IndexStatus,
  type SavedSearch,
  type SearchHistoryEntry,
  type SearchOptions,
  type SearchResponse,
  type SearchResultHit,
  type SearchScope,
  type SearchScopeKind,
  type SearchSort,
} from '@/lib/search';
import {
  readerScope,
  searchClearHistory,
  searchDeleteSaved,
  searchIndexStatus,
  searchListHistory,
  searchListSaved,
  searchRebuildIndex,
  searchRecordHistory,
  searchRun,
  searchSave,
  wireScope,
} from '@/lib/searchApi';
import { libraryListCollections } from '@/lib/libraryApi';
import type { CollectionNode } from '@/lib/libraryApi';

/** What the panel tells the reader about a run. */
export interface SearchPanelProps {
  /** The document the reader is looking at, when one is open. */
  documentId?: string;
  /** The page the reader is on. */
  page?: number;
  /** Called when the reader picks a result to go to. */
  onNavigate?: (params: { documentId: string; page: number }) => void;
  /** Called with the words to highlight on the page. */
  onHighlightTerms?: (terms: readonly string[]) => void;
  /** Called when the reader asks for the current phrase across the library. */
  onSearchLibrary?: (phrase: string) => void;
  /** Called when the reader closes the panel. */
  onClose?: () => void;
}

/** The options a reader can see, as real controls. */
const OPTION_LABELS: { key: keyof SearchOptions; label: string; hint: string }[] = [
  {
    key: 'caseSensitive',
    label: 'Match case',
    hint: 'Match the case of the query exactly',
  },
  {
    key: 'wholeWord',
    label: 'Whole word',
    hint: 'Match whole words rather than prefixes',
  },
  {
    key: 'regex',
    label: 'Regular expression',
    hint: 'Read the query as a regular expression',
  },
];

/** The panel. */
export function SearchPanel({
  documentId,
  page,
  onNavigate,
  onHighlightTerms,
  onSearchLibrary,
  onClose,
}: SearchPanelProps) {
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState<SearchOptions>(DEFAULT_SEARCH_OPTIONS);
  const [scopeKind, setScopeKind] = useState<SearchScopeKind>('document');
  const [sort, setSort] = useState<SearchSort>('relevance');
  /** The shelf the collection scope narrows to (feature 599); '' is none. */
  const [collectionId, setCollectionId] = useState('');
  const [collections, setCollections] = useState<CollectionNode[]>([]);

  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const [saved, setSaved] = useState<SavedSearch[]>([]);
  const [history, setHistory] = useState<SearchHistoryEntry[]>([]);
  const [index, setIndex] = useState<IndexStatus | null>(null);
  const [saveName, setSaveName] = useState('');

  const hasDocument = typeof documentId === 'string' && documentId !== '';
  const currentPage = page ?? 1;

  // The scopes that mean something here. Without a document open, "this
  // page" and "this document" are not places a search can reach, so they are
  // not offered rather than offered and failing. The collection scope is
  // offered only when a shelf is chosen (feature 599).
  const availableScopes = useMemo(
    () =>
      SEARCH_SCOPE_KINDS.filter(
        (kind) =>
          hasDocument ||
          kind === 'library' ||
          kind === 'collection' ||
          kind === 'dictionary_history',
      ),
    [hasDocument],
  );

  const scope: SearchScope = useMemo(() => {
    switch (scopeKind) {
      case 'page':
        return { kind: 'page', documentId: documentId ?? '', pageNumber: currentPage };
      case 'document':
        return { kind: 'document', documentId: documentId ?? '' };
      case 'library':
        return { kind: 'library' };
      case 'collection':
        return { kind: 'collection', collectionId: collectionId };
      case 'annotations':
        return { kind: 'annotations', documentId: documentId ?? '' };
      case 'dictionary_history':
        return { kind: 'dictionary_history' };
      default: {
        const _exhaustive: never = scopeKind;
        return _exhaustive;
      }
    }
  }, [scopeKind, documentId, currentPage, collectionId]);

  // The shelf list for the collection scope (feature 599). A missing IPC
  // layer leaves the picker empty rather than crashing the panel.
  useEffect(() => {
    let cancelled = false;
    libraryListCollections()
      .then((nodes) => {
        if (!cancelled) setCollections(nodes);
      })
      .catch(() => {
        if (!cancelled) setCollections([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /** The hits the reader can step through, in the order they chose. */
  const hits: SearchResultHit[] = useMemo(() => {
    if (!response) return [];
    const all = response.groups.flatMap((group) => group.hits);
    return resultOrder(all, sort);
  }, [response, sort]);

  /** The hits that are on a page, which are the ones a reader steps through. */
  const pageHits = useMemo(() => hits.filter(isTextHit), [hits]);

  const run = useCallback(
    async (nextQuery: string, nextScope: SearchScope, nextOptions: SearchOptions) => {
      const text = buildQuery(nextQuery, nextOptions);
      if (text === '') {
        setResponse(null);
        setError(null);
        setElapsedMs(null);
        return;
      }
      setBusy(true);
      const started = performance.now();
      try {
        const result = await searchRun({ scope: nextScope, options: nextOptions, query: text });
        setResponse(result);
        setError(null);
        setActiveIndex(0);
        setElapsedMs(Math.max(0, Math.round(performance.now() - started)));
        onHighlightTerms?.(highlightTerms(nextQuery));

        // The history is a separate write on purpose: a search that silently
        // rewrote the history would fill it with queries the reader never
        // meant to keep.
        const stored = wireScope(nextScope);
        if (stored) {
          await searchRecordHistory({
            definition: { query: nextQuery, scope: stored, target: 'all', options: nextOptions },
          }).catch(() => undefined);
          setHistory(await searchListHistory({ limit: 20 }).catch(() => []));
        }
      } catch (cause) {
        setResponse(null);
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusy(false);
      }
    },
    [onHighlightTerms],
  );

  // The saved searches, the history and the index state are read once, when
  // the panel opens: they are the reader's own shelf, not the result of a
  // search.
  useEffect(() => {
    void searchListSaved()
      .then(setSaved)
      .catch(() => undefined);
    void searchListHistory({ limit: 20 })
      .then(setHistory)
      .catch(() => undefined);
    void searchIndexStatus()
      .then(setIndex)
      .catch(() => undefined);
  }, []);

  // The scope falls back to the library when there is no document to search.
  useEffect(() => {
    if (!availableScopes.includes(scopeKind)) {
      setScopeKind(availableScopes[0] ?? 'library');
    }
  }, [availableScopes, scopeKind]);

  /** Steps to the next or previous match, and says where it is. */
  const step = useCallback(
    (direction: 1 | -1) => {
      if (pageHits.length === 0) return;
      const next = (activeIndex + direction + pageHits.length) % pageHits.length;
      setActiveIndex(next);
      const hit = pageHits[next];
      onNavigate?.({ documentId: hit.document_id, page: hit.page_number });
    },
    [activeIndex, pageHits, onNavigate],
  );

  const saveCurrent = useCallback(async () => {
    const name = saveName.trim();
    const stored = wireScope(scope);
    if (name === '' || !stored) return;
    try {
      await searchSave({
        name,
        definition: { query, scope: stored, target: 'all', options },
      });
      setSaveName('');
      setSaved(await searchListSaved().catch(() => []));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [saveName, scope, query, options]);

  const recall = useCallback(
    (entry: { query: string; scope: SearchScope }) => {
      setQuery(entry.query);
      setScopeKind(entry.scope.kind);
      void run(entry.query, entry.scope, options);
    },
    [run, options],
  );

  const rebuild = useCallback(async () => {
    setBusy(true);
    try {
      setIndex(await searchRebuildIndex());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, []);

  const exportCsv = useCallback(async () => {
    const rows: string[][] = [
      ['document_id', 'title', 'author', 'page', 'field', 'rank', 'snippet'],
    ];
    for (const group of response?.groups ?? []) {
      for (const hit of group.hits) {
        if (isTextHit(hit)) {
          rows.push([
            hit.document_id,
            group.title,
            group.author,
            String(hit.page_number),
            '',
            hit.rank.toFixed(4),
            hit.snippet.replace(/<\/?mark>/g, ''),
          ]);
        } else {
          rows.push([
            hit.document_id,
            group.title,
            group.author,
            '',
            hit.field,
            hit.score.toFixed(4),
            hit.snippet.replace(/<\/?mark>/g, ''),
          ]);
        }
      }
    }
    const csv = toCsv(rows);
    try {
      const path = await saveFileDialog({
        defaultPath: 'search-results.csv',
        filters: [{ name: 'CSV', extensions: ['csv'] }],
      });
      if (!path) return;
      await writeTextFile(path, csv);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [response]);

  const totalHits = response?.total_hits ?? 0;
  const currentMatch = pageHits.length === 0 ? 0 : activeIndex + 1;

  return (
    <aside
      aria-label="Search"
      className="flex w-96 shrink-0 flex-col overflow-hidden border-l border-border bg-surface"
    >
      <div className="flex items-center justify-between border-b border-border px-4 py-2">
        <h2 className="text-sm font-medium text-foreground">Search</h2>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close the search panel"
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          </button>
        )}
      </div>

      <div className="scrollbar-slim flex-1 overflow-y-auto p-4">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void run(query, scope, options);
          }}
        >
          <label className="sr-only" htmlFor="search-panel-query">
            Search for
          </label>
          <div className="flex gap-2">
            <input
              id="search-panel-query"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search for…"
              className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground placeholder:text-muted-foreground"
            />
            <button
              type="submit"
              aria-label="Run the search"
              className="rounded-md border border-border px-2 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <SearchIcon className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            </button>
          </div>
        </form>

        <div className="mt-2 flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="search-panel-scope">
            Search scope
          </label>
          <select
            id="search-panel-scope"
            value={scopeKind}
            onChange={(event) => setScopeKind(event.target.value as SearchScopeKind)}
            className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
          >
            {availableScopes.map((kind) => (
              <option key={kind} value={kind}>
                {SCOPE_LABELS[kind]}
              </option>
            ))}
          </select>

          {scopeKind === 'collection' && (
            <>
              <label className="sr-only" htmlFor="search-panel-collection">
                Collection to search
              </label>
              <select
                id="search-panel-collection"
                value={collectionId}
                onChange={(event) => setCollectionId(event.target.value)}
                aria-label="Collection to search"
                className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
              >
                <option value="">Choose a collection…</option>
                {collections.map((node) => (
                  <option key={node.collection.id} value={node.collection.id}>
                    {node.collection.name}
                  </option>
                ))}
              </select>
            </>
          )}

          {OPTION_LABELS.map((option) => (
            <button
              key={option.key}
              type="button"
              aria-pressed={options[option.key] === true}
              aria-label={option.label}
              title={option.hint}
              onClick={() =>
                setOptions((current) => ({
                  ...current,
                  [option.key]: !current[option.key],
                }))
              }
              className={[
                'rounded-md border px-2 py-1 text-xs transition-colors',
                options[option.key] === true
                  ? 'border-accent bg-accent/10 text-accent'
                  : 'border-border text-muted-foreground hover:text-foreground',
              ].join(' ')}
            >
              {option.label}
            </button>
          ))}
        </div>

        {query.trim() !== '' && (
          <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
            <span role="status">
              {totalHits === 0
                ? 'No matches'
                : `${totalHits} ${totalHits === 1 ? 'match' : 'matches'}`}
              {pageHits.length > 0 ? ` · ${currentMatch} of ${pageHits.length} shown` : ''}
              {elapsedMs !== null ? ` · ${elapsedMs} ms` : ''}
            </span>
            <button
              type="button"
              onClick={() => step(-1)}
              disabled={pageHits.length === 0}
              aria-label="Previous match"
              className="rounded-md border border-border p-1 hover:bg-muted hover:text-foreground disabled:opacity-40"
            >
              <ChevronUp className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => step(1)}
              disabled={pageHits.length === 0}
              aria-label="Next match"
              className="rounded-md border border-border p-1 hover:bg-muted hover:text-foreground disabled:opacity-40"
            >
              <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => onSearchLibrary?.(query)}
              disabled={query.trim() === ''}
              aria-label="Search the whole library for this phrase"
              className="rounded-md border border-border px-2 py-1 hover:bg-muted hover:text-foreground disabled:opacity-40"
            >
              Whole library
            </button>
          </div>
        )}

        {error && (
          <p role="alert" className="mt-2 text-xs text-destructive">
            {error}
          </p>
        )}

        {/* ── The results ───────────────────────────────────────────── */}
        {response && response.groups.length > 0 && (
          <section className="mt-4" aria-label="Search results">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Results
              </h3>
              <button
                type="button"
                onClick={() => void exportCsv()}
                aria-label="Export the results as CSV"
                className="rounded-md border border-border p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Download className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
              </button>
            </div>

            <label className="sr-only" htmlFor="search-panel-sort">
              Order the results
            </label>
            <select
              id="search-panel-sort"
              value={sort}
              onChange={(event) => setSort(event.target.value as SearchSort)}
              className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
            >
              {(Object.keys(SORT_LABELS) as SearchSort[]).map((option) => (
                <option key={option} value={option}>
                  {SORT_LABELS[option]}
                </option>
              ))}
            </select>

            <ul className="mt-2 space-y-3">
              {response.groups.map((group) => (
                <li key={group.document_id}>
                  <p className="text-xs font-medium text-foreground">
                    {group.title || 'Untitled'}
                    {group.author ? ` · ${group.author}` : ''}
                  </p>
                  <ul className="mt-1 space-y-1">
                    {group.hits.map((hit) => {
                      const text = isTextHit(hit);
                      const flatIndex = hits.indexOf(hit);
                      const current = text && flatIndex === activeIndex;
                      return (
                        <li key={`${hit.kind}-${flatIndex}`}>
                          <button
                            type="button"
                            onClick={() => {
                              if (!text) return;
                              setActiveIndex(flatIndex);
                              onNavigate?.({
                                documentId: hit.document_id,
                                page: hit.page_number,
                              });
                            }}
                            className={[
                              'w-full rounded-md border px-2 py-1 text-left text-xs',
                              current
                                ? 'border-accent bg-accent/10 text-foreground'
                                : 'border-border text-muted-foreground hover:text-foreground',
                            ].join(' ')}
                          >
                            {text ? `Page ${hit.page_number} · ` : `${hit.field} · `}
                            {formatSnippet(hit.snippet, query).map((part, partIndex) =>
                              part.marked ? (
                                <mark
                                  key={`${partIndex}-${part.text}`}
                                  className="bg-accent/30 text-foreground"
                                >
                                  {part.text}
                                </mark>
                              ) : (
                                <span key={`${partIndex}-${part.text}`}>{part.text}</span>
                              ),
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* ── The saved searches ─────────────────────────────────────── */}
        <section className="mt-5" aria-label="Saved searches">
          <h3 className="flex items-center gap-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            <Bookmark className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            Saved searches
          </h3>
          <div className="mt-1 flex gap-2">
            <label className="sr-only" htmlFor="search-panel-save-name">
              Name for this search
            </label>
            <input
              id="search-panel-save-name"
              value={saveName}
              onChange={(event) => setSaveName(event.target.value)}
              placeholder="Name this search"
              disabled={!wireScope(scope)}
              className="w-full rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground placeholder:text-muted-foreground disabled:opacity-50"
            />
            <button
              type="button"
              onClick={() => void saveCurrent()}
              disabled={saveName.trim() === '' || !wireScope(scope)}
              aria-label="Save this search"
              className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
            >
              Save
            </button>
          </div>
          {saved.length === 0 ? (
            <p className="mt-1 text-xs text-muted-foreground">No saved searches yet.</p>
          ) : (
            <ul className="mt-2 space-y-1">
              {saved.map((entry) => (
                <li key={entry.id} className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      recall({
                        query: entry.definition.query,
                        scope: readerScope(entry.definition.scope),
                      })
                    }
                    className="flex-1 truncate rounded-md px-2 py-1 text-left text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    {entry.name}
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete the saved search “${entry.name}”`}
                    onClick={() => {
                      void searchDeleteSaved({ id: entry.id }).then(async () => {
                        setSaved(await searchListSaved().catch(() => []));
                      });
                    }}
                    className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* ── The recent searches ───────────────────────────────────── */}
        <section className="mt-5" aria-label="Recent searches">
          <h3 className="flex items-center gap-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            <History className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            Recent searches
          </h3>
          {history.length === 0 ? (
            <p className="mt-1 text-xs text-muted-foreground">Nothing searched yet.</p>
          ) : (
            <>
              <ul className="mt-2 space-y-1">
                {history.map((entry) => (
                  <li key={entry.id}>
                    <button
                      type="button"
                      onClick={() =>
                        recall({ query: entry.query, scope: readerScope(entry.scope) })
                      }
                      className="w-full truncate rounded-md px-2 py-1 text-left text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      {entry.query}
                      <span className="ml-1 text-[10px] text-muted-foreground">
                        {entry.run_count} {entry.run_count === 1 ? 'run' : 'runs'}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                onClick={() => {
                  void searchClearHistory().then(async () => {
                    setHistory(await searchListHistory({ limit: 20 }).catch(() => []));
                  });
                }}
                aria-label="Clear the recent searches"
                className="mt-1 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                Clear
              </button>
            </>
          )}
        </section>

        {/* ── The index ─────────────────────────────────────────────── */}
        <section className="mt-5" aria-label="Search index">
          <h3 className="flex items-center gap-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            Index
          </h3>
          {index && (
            <p className="mt-1 text-xs text-muted-foreground">
              {index.documents_indexed} documents indexed · {index.pages_indexed} pages
              {index.documents_pending > 0 ? ` · ${index.documents_pending} documents pending` : ''}
              {index.excluded_paths > 0 ? ` · ${index.excluded_paths} paths excluded` : ''}
            </p>
          )}
          <button
            type="button"
            onClick={() => void rebuild()}
            disabled={busy}
            aria-label="Rebuild the search index"
            className="mt-1 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
          >
            Rebuild index
          </button>
        </section>
      </div>
    </aside>
  );
}

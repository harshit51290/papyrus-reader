/**
 * Typed wrappers over the search command surface.
 *
 * Three rules hold across every function here, and each one exists because the
 * alternative produces a bug nobody can see:
 *
 * 1. **Object arguments only.** These cross the IPC boundary, where argument
 *    order is invisible. `{ scope, options, query }` as three positionals is
 *    one reordering away from searching the wrong place.
 * 2. **Every response is `unknown` until parsed.** A field-by-field parser
 *    with a named error per field. A cast would move a malformed payload
 *    past the only place in the app that is still checking.
 * 3. **The browser path resolves honestly.** `npm run dev` and the Playwright
 *    suite run with no Rust core behind them. A search there finds nothing,
 *    because a library that was never indexed has nothing to find — and a
 *    plausible-looking fake result is worse than an honest empty one, because
 *    the reader cannot tell them apart.
 */

import { invoke } from '@tauri-apps/api/core';
import type {
  CrossReference,
  DuplicatePhrase,
  IndexStatus,
  MetadataHit,
  SavedSearch,
  SearchDefinition,
  SearchGroup,
  SearchHit,
  SearchHistoryEntry,
  SearchOptions,
  SearchResponse,
  SearchResultHit,
  SearchScope,
  StoredScope,
} from '@/lib/search';
import { SEARCH_SCOPE_KINDS } from '@/lib/search';

/**
 * Whether the Tauri bridge is present.
 *
 * Duplicated from `api.ts` on purpose. `api.ts` re-exports this module, so
 * importing `isTauri` back from it would close an import cycle to save a
 * two-line predicate. Both copies carry this note; if one changes, change
 * both.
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
  throw new Error(`search: ${field} must be ${expected}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown, field: string): string {
  if (typeof value !== 'string') fail(field, 'a string');
  return value;
}

function num(value: unknown, field: string): number {
  if (typeof value !== 'number' || Number.isNaN(value)) fail(field, 'a number');
  return value;
}

function bool(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') fail(field, 'a boolean');
  return value;
}

function optStr(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  return str(value, field);
}

function arr(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) fail(field, 'an array');
  return value;
}

/** Parses the scope the backend stores. */
function parseStoredScope(raw: unknown, field: string): StoredScope {
  if (!isRecord(raw)) fail(field, 'an object');
  const kind = raw.kind;
  if (kind === 'page') {
    return {
      kind: 'page',
      document_id: str(raw.document_id, `${field}.document_id`),
      page_number: num(raw.page_number, `${field}.page_number`),
    };
  }
  if (kind === 'document') {
    return { kind: 'document', document_id: str(raw.document_id, `${field}.document_id`) };
  }
  if (kind === 'library') {
    return { kind: 'library' };
  }
  // (feature 599) A saved or remembered search may carry a collection scope
  // now that the backend stores one.
  if (kind === 'collection') {
    return { kind: 'collection', collection_id: str(raw.collection_id, `${field}.collection_id`) };
  }
  fail(`${field}.kind`, "'page', 'document', 'library' or 'collection'");
}

/** Parses the options the backend runs with. */
function parseOptions(raw: unknown, field: string): SearchOptions {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    caseSensitive: bool(raw.case_sensitive, `${field}.case_sensitive`),
    wholeWord: bool(raw.whole_word, `${field}.whole_word`),
    regex: bool(raw.regex, `${field}.regex`),
    limit: num(raw.limit, `${field}.limit`),
  };
}

/** Parses one hit in the page text. */
function parseHit(raw: unknown, field: string): SearchHit {
  if (!isRecord(raw)) fail(field, 'an object');
  const source = raw.source;
  if (source !== 'text' && source !== 'annotation' && source !== 'dictionary_history') {
    fail(`${field}.source`, "'text', 'annotation' or 'dictionary_history'");
  }
  return {
    document_id: str(raw.document_id, `${field}.document_id`),
    page_number: num(raw.page_number, `${field}.page_number`),
    snippet: str(raw.snippet, `${field}.snippet`),
    rank: num(raw.rank, `${field}.rank`),
    source,
    record_id: optStr(raw.record_id, `${field}.record_id`),
  };
}

/** Parses one hit in a document's metadata. */
function parseMetadataHit(raw: unknown, field: string): MetadataHit {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    document_id: str(raw.document_id, `${field}.document_id`),
    field: str(raw.field, `${field}.field`),
    snippet: str(raw.snippet, `${field}.snippet`),
    score: num(raw.score, `${field}.score`),
  };
}

/** Parses one hit in a search's results. */
function parseResultHit(raw: unknown, field: string): SearchResultHit {
  if (!isRecord(raw)) fail(field, 'an object');
  if (raw.kind === 'text') {
    return { kind: 'text', ...parseHit(raw, field) };
  }
  if (raw.kind === 'metadata') {
    return { kind: 'metadata', ...parseMetadataHit(raw, field) };
  }
  fail(`${field}.kind`, "'text' or 'metadata'");
}

/** Parses one document's hits. */
function parseGroup(raw: unknown, field: string): SearchGroup {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    document_id: str(raw.document_id, `${field}.document_id`),
    title: str(raw.title, `${field}.title`),
    author: str(raw.author, `${field}.author`),
    score: num(raw.score, `${field}.score`),
    hits: arr(raw.hits, `${field}.hits`).map((hit, index) =>
      parseResultHit(hit, `${field}.hits[${index}]`),
    ),
  };
}

/** Parses a whole search response. */
export function parseSearchResponse(raw: unknown): SearchResponse {
  if (!isRecord(raw)) fail('response', 'an object');
  return {
    groups: arr(raw.groups, 'groups').map((group, index) => parseGroup(group, `groups[${index}]`)),
    total_documents: num(raw.total_documents, 'total_documents'),
    total_hits: num(raw.total_hits, 'total_hits'),
    truncated: bool(raw.truncated, 'truncated'),
  };
}

/** Parses the index status. */
function parseIndexStatus(raw: unknown): IndexStatus {
  if (!isRecord(raw)) fail('index status', 'an object');
  return {
    documents_indexed: num(raw.documents_indexed, 'documents_indexed'),
    pages_indexed: num(raw.pages_indexed, 'pages_indexed'),
    documents_total: num(raw.documents_total, 'documents_total'),
    documents_pending: num(raw.documents_pending, 'documents_pending'),
    excluded_paths: num(raw.excluded_paths, 'excluded_paths'),
    last_indexed_at: optStr(raw.last_indexed_at, 'last_indexed_at'),
  };
}

/** Parses a saved search. */
function parseSavedSearch(raw: unknown, field: string): SavedSearch {
  if (!isRecord(raw)) fail(field, 'an object');
  if (!isRecord(raw.definition)) fail(`${field}.definition`, 'an object');
  return {
    id: str(raw.id, `${field}.id`),
    name: str(raw.name, `${field}.name`),
    definition: {
      query: str(raw.definition.query, `${field}.definition.query`),
      scope: parseStoredScope(raw.definition.scope, `${field}.definition.scope`),
      target: parseTarget(raw.definition.target, `${field}.definition.target`),
      options: parseOptions(raw.definition.options, `${field}.definition.options`),
    },
    created_at: str(raw.created_at, `${field}.created_at`),
    updated_at: str(raw.updated_at, `${field}.updated_at`),
  };
}

/** Parses the target of a search. */
function parseTarget(raw: unknown, field: string): 'text' | 'metadata' | 'all' {
  if (raw === 'text' || raw === 'metadata' || raw === 'all') return raw;
  fail(field, "'text', 'metadata' or 'all'");
}

/** Parses one row of the search history. */
function parseHistoryEntry(raw: unknown, field: string): SearchHistoryEntry {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    id: str(raw.id, `${field}.id`),
    query: str(raw.query, `${field}.query`),
    scope: parseStoredScope(raw.scope, `${field}.scope`),
    created_at: str(raw.created_at, `${field}.created_at`),
    last_run_at: str(raw.last_run_at, `${field}.last_run_at`),
    run_count: num(raw.run_count, `${field}.run_count`),
  };
}

// ---------------------------------------------------------------------------
// The wire shapes
// ---------------------------------------------------------------------------

/** The options as the backend names them. */
function wireOptions(options: SearchOptions): Record<string, unknown> {
  return {
    case_sensitive: options.caseSensitive,
    whole_word: options.wholeWord,
    regex: options.regex,
    limit: options.limit,
  };
}

/**
 * The scope as the backend names it.
 *
 * `null` when the scope is one the backend does not store — the annotations
 * and the dictionary history are searched by their own commands, and a saved
 * search cannot carry them.
 */
export function wireScope(scope: SearchScope): StoredScope | null {
  switch (scope.kind) {
    case 'page':
      return {
        kind: 'page',
        document_id: scope.documentId,
        page_number: scope.pageNumber,
      };
    case 'document':
      return { kind: 'document', document_id: scope.documentId };
    case 'library':
      return { kind: 'library' };
    // (feature 599) The collection scope rides the same `search_run` path,
    // renamed field by field like the rest.
    case 'collection':
      return { kind: 'collection', collection_id: scope.collectionId };
    case 'annotations':
    case 'dictionary_history':
      return null;
    default: {
      const _exhaustive: never = scope;
      return _exhaustive;
    }
  }
}

/** The reader-facing scope a stored one stands for. */
export function readerScope(scope: StoredScope): SearchScope {
  switch (scope.kind) {
    case 'page':
      return { kind: 'page', documentId: scope.document_id, pageNumber: scope.page_number };
    case 'document':
      return { kind: 'document', documentId: scope.document_id };
    case 'library':
      return { kind: 'library' };
    // (feature 599) The stored collection comes back as the reader-facing
    // collection scope, camelCased like the rest.
    case 'collection':
      return { kind: 'collection', collectionId: scope.collection_id };
    default: {
      const _exhaustive: never = scope;
      return _exhaustive;
    }
  }
}

// ---------------------------------------------------------------------------
// Searching
// ---------------------------------------------------------------------------

/**
 * Runs a search.
 *
 * The scope decides which command runs: the page text goes through
 * `search_run`, the annotations through `search_annotations`, and the
 * dictionary history through its own. One call, three commands, because the
 * reader asked one question.
 */
export async function searchRun(params: {
  scope: SearchScope;
  options: SearchOptions;
  query: string;
}): Promise<SearchResponse> {
  const { scope, options, query } = params;

  if (scope.kind === 'annotations') {
    const hits = await searchAnnotations({
      query,
      options,
      documentId: scope.documentId,
    });
    return {
      groups: hits.map((hit) => ({
        document_id: hit.document_id,
        title: hit.document_id,
        author: '',
        score: 0,
        hits: [{ kind: 'text' as const, ...hit }],
      })),
      total_documents: hits.length,
      total_hits: hits.length,
      truncated: false,
    };
  }

  if (scope.kind === 'dictionary_history') {
    const hits = await searchDictionaryHistory({ query, options });
    return {
      groups: hits.map((hit) => ({
        document_id: '',
        title: '',
        author: '',
        score: 0,
        hits: [{ kind: 'text' as const, ...hit }],
      })),
      total_documents: hits.length,
      total_hits: hits.length,
      truncated: false,
    };
  }

  const wire = wireScope(scope);
  if (!wire) fail('scope', 'a scope the backend understands');

  const raw = await callOrFake(
    () => invoke('search_run', { scope: wire, options: wireOptions(options), query }),
    () => ({
      groups: [],
      total_documents: 0,
      total_hits: 0,
      truncated: false,
    }),
  );
  return parseSearchResponse(raw);
}

/** Searches the reader's annotations (feature 549). */
export async function searchAnnotations(params: {
  query: string;
  options: SearchOptions;
  documentId?: string;
}): Promise<SearchHit[]> {
  const raw = await callOrFake(
    () =>
      invoke('search_annotations_scope', {
        query: params.query,
        options: wireOptions(params.options),
        document_id: params.documentId ?? null,
      }),
    () => [],
  );
  return (raw as unknown[]).map((hit, index) => parseHit(hit, `annotations[${index}]`));
}

/** Searches the words the reader has looked up (feature 550). */
export async function searchDictionaryHistory(params: {
  query: string;
  options: SearchOptions;
}): Promise<SearchHit[]> {
  const raw = await callOrFake(
    () =>
      invoke('search_dictionary_history', {
        query: params.query,
        options: wireOptions(params.options),
      }),
    () => [],
  );
  return (raw as unknown[]).map((hit, index) => parseHit(hit, `history[${index}]`));
}

// ---------------------------------------------------------------------------
// The index
// ---------------------------------------------------------------------------

/** What the search index holds (feature 565). */
export async function searchIndexStatus(): Promise<IndexStatus> {
  const raw = await callOrFake(
    () => invoke('search_index_status', {}),
    () => ({
      documents_indexed: 0,
      pages_indexed: 0,
      documents_total: 0,
      documents_pending: 0,
      excluded_paths: 0,
      last_indexed_at: null,
    }),
  );
  return parseIndexStatus(raw);
}

/** Rebuilds the search index (feature 568). */
export async function searchRebuildIndex(): Promise<IndexStatus> {
  const raw = await callOrFake(
    () => invoke('search_rebuild_index', {}),
    () => ({
      documents_indexed: 0,
      pages_indexed: 0,
      documents_total: 0,
      documents_pending: 0,
      excluded_paths: 0,
      last_indexed_at: null,
    }),
  );
  return parseIndexStatus(raw);
}

/** Excludes a path from indexing (feature 569). */
export async function searchExcludePath(params: { path: string }): Promise<void> {
  await callOrFake(
    () => invoke('search_exclude_path', { path: params.path }),
    () => undefined,
  );
}

/** The paths excluded from indexing (feature 569). */
export async function searchListExcluded(): Promise<string[]> {
  const raw = await callOrFake(
    () => invoke('search_list_excluded', {}),
    () => [],
  );
  return (raw as unknown[]).map((path, index) => str(path, `excluded[${index}]`));
}

// ---------------------------------------------------------------------------
// Phrases that repeat, and documents that quote
// ---------------------------------------------------------------------------

/** Finds the documents a phrase appears in more than once (feature 587). */
export async function searchDuplicatedPhrases(params: {
  phrase: string;
  limit?: number;
}): Promise<DuplicatePhrase[]> {
  const raw = await callOrFake(
    () =>
      invoke('search_duplicated_phrases', { phrase: params.phrase, limit: params.limit ?? null }),
    () => [],
  );
  return (raw as unknown[]).map((row, index) => {
    if (!isRecord(row)) fail(`duplicates[${index}]`, 'an object');
    return {
      phrase: str(row.phrase, `duplicates[${index}].phrase`),
      document_id: str(row.document_id, `duplicates[${index}].document_id`),
      title: str(row.title, `duplicates[${index}].title`),
      author: str(row.author, `duplicates[${index}].author`),
      pages: arr(row.pages, `duplicates[${index}].pages`).map((page, pageIndex) =>
        num(page, `duplicates[${index}].pages[${pageIndex}]`),
      ),
      occurrences: num(row.occurrences, `duplicates[${index}].occurrences`),
    };
  });
}

/** Finds the documents that quote this one (feature 588). */
export async function searchCrossReferences(params: {
  documentId: string;
}): Promise<CrossReference[]> {
  const raw = await callOrFake(
    () => invoke('search_cross_references', { document_id: params.documentId }),
    () => [],
  );
  return (raw as unknown[]).map((row, index) => {
    if (!isRecord(row)) fail(`references[${index}]`, 'an object');
    return {
      document_id: str(row.document_id, `references[${index}].document_id`),
      title: str(row.title, `references[${index}].title`),
      author: str(row.author, `references[${index}].author`),
      page_number: num(row.page_number, `references[${index}].page_number`),
      snippet: str(row.snippet, `references[${index}].snippet`),
    };
  });
}

// ---------------------------------------------------------------------------
// Exporting
// ---------------------------------------------------------------------------

/** Renders a search's results as CSV (feature 596). */
export async function searchExportCsv(params: {
  scope: SearchScope;
  options: SearchOptions;
  query: string;
}): Promise<string> {
  const wire = wireScope(params.scope);
  if (!wire) fail('scope', 'a scope the backend understands');
  const raw = await callOrFake(
    () =>
      invoke('search_export_csv', {
        scope: wire,
        options: wireOptions(params.options),
        query: params.query,
      }),
    () => 'document_id,title,author,page,field,rank,snippet\n',
  );
  return str(raw, 'csv');
}

// ---------------------------------------------------------------------------
// Saved searches and the history
// ---------------------------------------------------------------------------

/** Names a search so the reader can recall it (feature 555). */
export async function searchSave(params: {
  name: string;
  definition: SearchDefinition;
}): Promise<SavedSearch> {
  const raw = await callOrFake(
    () =>
      invoke('save_search', {
        name: params.name,
        definition: {
          query: params.definition.query,
          scope: params.definition.scope,
          target: params.definition.target,
          options: wireOptions(params.definition.options),
        },
      }),
    () => ({
      id: '',
      name: params.name,
      definition: params.definition,
      created_at: '',
      updated_at: '',
    }),
  );
  return parseSavedSearch(raw, 'saved search');
}

/** Every saved search, oldest first (feature 555). */
export async function searchListSaved(): Promise<SavedSearch[]> {
  const raw = await callOrFake(
    () => invoke('list_saved_searches', {}),
    () => [],
  );
  return (raw as unknown[]).map((saved, index) => parseSavedSearch(saved, `saved[${index}]`));
}

/** Deletes a saved search (feature 555). */
export async function searchDeleteSaved(params: { id: string }): Promise<boolean> {
  const raw = await callOrFake(
    () => invoke('delete_saved_search', { id: params.id }),
    () => false,
  );
  return bool(raw, 'deleted');
}

/** Records a query the reader just ran (feature 556). */
export async function searchRecordHistory(params: {
  definition: SearchDefinition;
}): Promise<SearchHistoryEntry> {
  const raw = await callOrFake(
    () =>
      invoke('record_search_history', {
        definition: {
          query: params.definition.query,
          scope: params.definition.scope,
          target: params.definition.target,
          options: wireOptions(params.definition.options),
        },
      }),
    () => ({
      id: '',
      query: params.definition.query,
      scope: params.definition.scope,
      created_at: '',
      last_run_at: '',
      run_count: 0,
    }),
  );
  return parseHistoryEntry(raw, 'history entry');
}

/** The recent queries, most recent first (feature 556). */
export async function searchListHistory(params: { limit?: number }): Promise<SearchHistoryEntry[]> {
  const raw = await callOrFake(
    () => invoke('list_search_history', { limit: params.limit ?? null }),
    () => [],
  );
  return (raw as unknown[]).map((entry, index) => parseHistoryEntry(entry, `history[${index}]`));
}

/** Empties the search history (feature 556). */
export async function searchClearHistory(): Promise<number> {
  const raw = await callOrFake(
    () => invoke('clear_search_history', {}),
    () => 0,
  );
  return num(raw, 'cleared');
}

/** The scope kinds, re-exported so the panel needs one import. */
export { SEARCH_SCOPE_KINDS };

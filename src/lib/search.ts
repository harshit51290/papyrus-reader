/**
 * The search surface's vocabulary: how far a search reaches, what options it
 * runs with, and the pure functions that turn a reader's query into a query
 * string, a result order, a snippet and a CSV.
 *
 * No React and no Tauri here, so every rule in this file can be tested
 * without a window. The rules that matter:
 *
 * 1. **A scope is a closed union.** `page`, `document`, `library`,
 *    `annotations` and `dictionary_history` are the five places a search can
 *    reach, and — with feature 599 — `collection` narrows the library to the
 *    documents of one shelf. A scope with no document in it is not a
 *    state the reader can ask for.
 * 2. **Options are a record of named booleans.** `caseSensitive`,
 *    `wholeWord` and `regex` read as words at the call site; a flags word
 *    cannot be set in the wrong order, and neither can this.
 * 3. **External data is `unknown` until parsed.** That parsing lives in
 *    `searchApi.ts`; this module holds the types it parses into.
 */

/** How far a search reaches (feature 546). */
export type SearchScope =
  | { kind: 'page'; documentId: string; pageNumber: number }
  | { kind: 'document'; documentId: string }
  | { kind: 'library' }
  // The documents of one collection, named by id (feature 599). It behaves
  // like `library` with a shelf drawn around it, not like another source.
  | { kind: 'collection'; collectionId: string }
  | { kind: 'annotations'; documentId: string }
  | { kind: 'dictionary_history' };

/** The kinds of scope, in the order the reader meets them. */
export const SEARCH_SCOPE_KINDS = [
  'page',
  'document',
  'library',
  'collection',
  'annotations',
  'dictionary_history',
] as const;

/** The kind of a scope. */
export type SearchScopeKind = (typeof SEARCH_SCOPE_KINDS)[number];

/** What each scope is called in the interface. */
export const SCOPE_LABELS: Record<SearchScopeKind, string> = {
  page: 'This page',
  document: 'This document',
  library: 'Whole library',
  collection: 'One collection',
  annotations: 'Annotations',
  dictionary_history: 'Dictionary history',
};

/**
 * The options a search runs with.
 *
 * A record of named booleans rather than a bitfield: the reader-facing
 * controls each name exactly one of them, and a flags word would let two
 * controls write the same bit.
 */
export interface SearchOptions {
  /** Match case exactly. */
  caseSensitive: boolean;
  /** Match whole words rather than prefixes. */
  wholeWord: boolean;
  /** Read the query as a regular expression. */
  regex: boolean;
  /** The most hits to return. */
  limit: number;
}

/** The options a search starts with. */
export const DEFAULT_SEARCH_OPTIONS: SearchOptions = {
  caseSensitive: false,
  wholeWord: false,
  regex: false,
  limit: 200,
};

/** Where a hit came from. */
export type SearchHitSource = 'text' | 'annotation' | 'dictionary_history';

/** A hit in the indexed text of a page. */
export interface SearchHit {
  document_id: string;
  /** 1-based page number. Zero when the hit is not on a page. */
  page_number: number;
  /** The matched text, with `<mark>` around every match. */
  snippet: string;
  /** The score. A lower rank is a better match. */
  rank: number;
  source: SearchHitSource;
  /** The id of the row that matched, when it is not a page. */
  record_id: string | null;
}

/** A hit in a document's library metadata (feature 548). */
export interface MetadataHit {
  document_id: string;
  /** Which field matched: `title`, `author`, `tag` and so on. */
  field: string;
  /** The field's value, with `<mark>` around every match. */
  snippet: string;
  /** The score. A higher score is a better match. */
  score: number;
}

/** One hit in a search's results. */
export type SearchResultHit = ({ kind: 'text' } & SearchHit) | ({ kind: 'metadata' } & MetadataHit);

/** One document's hits. */
export interface SearchGroup {
  document_id: string;
  title: string;
  author: string;
  score: number;
  hits: SearchResultHit[];
}

/** The result of a search. */
export interface SearchResponse {
  groups: SearchGroup[];
  /** How many documents matched. */
  total_documents: number;
  /** How many hits there are in total. */
  total_hits: number;
  /** True when a cap dropped hits the index holds. */
  truncated: boolean;
}

/** What the search index holds (feature 565). */
export interface IndexStatus {
  documents_indexed: number;
  pages_indexed: number;
  documents_total: number;
  documents_pending: number;
  excluded_paths: number;
  last_indexed_at: string | null;
}

/** A phrase that appears in more than one document (feature 587). */
export interface DuplicatePhrase {
  phrase: string;
  document_id: string;
  title: string;
  author: string;
  pages: number[];
  occurrences: number;
}

/** Another document that quotes this one (feature 588). */
export interface CrossReference {
  document_id: string;
  title: string;
  author: string;
  page_number: number;
  snippet: string;
}

/** A named search the reader can recall (feature 555). */
export interface SavedSearch {
  id: string;
  name: string;
  definition: SearchDefinition;
  created_at: string;
  updated_at: string;
}

/** One row of the reader's search history (feature 556). */
export interface SearchHistoryEntry {
  id: string;
  query: string;
  scope: StoredScope;
  created_at: string;
  last_run_at: string;
  run_count: number;
}

/**
 * The scope as the backend stores it.
 *
 * Four of the five scopes, because a saved search stores a scope the
 * backend can replay: a page, a document, the library, or — feature 599 —
 * the documents of one collection. The annotations and the dictionary
 * history are searched by their own commands and are not saved.
 */
export type StoredScope =
  | { kind: 'page'; document_id: string; page_number: number }
  | { kind: 'document'; document_id: string }
  | { kind: 'library' }
  // (feature 599) The backend's own spelling of the collection scope.
  | { kind: 'collection'; collection_id: string };

/** A complete, replayable search. */
export interface SearchDefinition {
  query: string;
  scope: StoredScope;
  target: 'text' | 'metadata' | 'all';
  options: SearchOptions;
}

// ---------------------------------------------------------------------------
// The query language
// ---------------------------------------------------------------------------

/** The operators the reader can type, in upper case. */
const OPERATORS = new Set(['AND', 'OR', 'NOT']);

/** Whether a token is a proximity marker, with or without a distance. */
const NEAR_PATTERN = /^NEAR(\/\d+)?$/;

/**
 * Splits a query into its tokens.
 *
 * Quoted runs stay together and keep their quote characters, so a quoted
 * `AND` is a word the reader wants to find rather than an operator, and the
 * parentheses are tokens of their own.
 */
export function tokenizeQuery(query: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quoted = false;
  let started = false;

  const flush = () => {
    if (started) {
      tokens.push(current);
      current = '';
      started = false;
    }
  };

  for (const character of query) {
    if (character === '"') {
      quoted = !quoted;
      current += character;
      started = true;
    } else if (!quoted && character === '(') {
      flush();
      tokens.push('(');
    } else if (!quoted && character === ')') {
      flush();
      tokens.push(')');
    } else if (!quoted && /\s/.test(character)) {
      flush();
    } else {
      current += character;
      started = true;
    }
  }
  flush();
  return tokens;
}

/**
 * The query string that goes over the wire.
 *
 * The reader's words, trimmed, with the option that changes the *text*
 * applied. A whole-word search quotes each word, so the search is for the
 * words themselves rather than for anything that starts with them; the
 * operators and the parentheses are left alone, because they are the reader's
 * structure and not words. A regular expression is passed through exactly as
 * typed: quoting a pattern would turn it into a search for the pattern.
 */
export function buildQuery(input: string, options: SearchOptions): string {
  const trimmed = input.trim();
  if (trimmed === '') return '';
  if (options.regex) return trimmed;
  if (!options.wholeWord) return trimmed;

  return tokenizeQuery(trimmed)
    .map((token) => {
      if (token === '(' || token === ')') return token;
      if (OPERATORS.has(token)) return token;
      if (NEAR_PATTERN.test(token)) return token;
      if (token.startsWith('"')) return token;
      return `"${token}"`;
    })
    .join(' ');
}

/**
 * The words a query looks for, for highlighting on the page.
 *
 * The operators, the parentheses and the `field:value` terms are not words on
 * the page, so they are not highlighted. A quoted run is one phrase and stays
 * one term.
 */
export function highlightTerms(query: string): string[] {
  const terms: string[] = [];
  for (const token of tokenizeQuery(query)) {
    if (token === '(' || token === ')') continue;
    if (OPERATORS.has(token)) continue;
    if (NEAR_PATTERN.test(token)) continue;
    if (token.includes(':')) continue;
    const term = token.replace(/^"|"$/g, '').trim();
    if (term !== '') terms.push(term);
  }
  return terms;
}

// ---------------------------------------------------------------------------
// The results
// ---------------------------------------------------------------------------

/** How the results are ordered (feature 571). */
export type SearchSort = 'relevance' | 'page' | 'document';

/** The sorts the reader can choose from. */
export const SEARCH_SORTS: SearchSort[] = ['relevance', 'page', 'document'];

/** What each sort is called in the interface. */
export const SORT_LABELS: Record<SearchSort, string> = {
  relevance: 'Best match',
  page: 'Page order',
  document: 'Document',
};

/** Whether a hit is one in the page text. */
export function isTextHit(hit: SearchResultHit): hit is { kind: 'text' } & SearchHit {
  return hit.kind === 'text';
}

/**
 * The hits in the order the reader asked for.
 *
 * Text hits and metadata hits are never compared with each other: a bm25
 * rank and a fuzzy score are not the same unit, so the text hits lead and
 * the metadata hits follow, whichever sort was chosen.
 */
export function resultOrder(hits: readonly SearchResultHit[], sort: SearchSort): SearchResultHit[] {
  const text = hits.filter(isTextHit);
  const metadata = hits.filter((hit) => !isTextHit(hit));

  const orderedText = [...text].sort((a, b) => {
    if (sort === 'page') {
      return a.page_number - b.page_number || a.rank - b.rank;
    }
    if (sort === 'document') {
      return a.document_id.localeCompare(b.document_id) || a.page_number - b.page_number;
    }
    // A lower rank is a better match: FTS5's bm25 scores are negative, and
    // the best match is the most negative one.
    return a.rank - b.rank || a.page_number - b.page_number;
  });

  const orderedMetadata = [...metadata].sort((a, b) => b.score - a.score);

  return [...orderedText, ...orderedMetadata];
}

/** One piece of a snippet: ordinary text, or a marked match. */
export interface SnippetPart {
  text: string;
  marked: boolean;
}

/**
 * Splits a snippet into its parts, so the reader can see which words matched.
 *
 * A snippet that arrives with `<mark>` markers is split on them. A snippet
 * that arrives without them — one the browser fallback produced, say — is
 * marked here instead, from the query's own words, so the reader is never
 * shown a result with nothing highlighted in it.
 */
export function formatSnippet(snippet: string, query: string): SnippetPart[] {
  const parts: SnippetPart[] = [];
  const pattern = /<mark>([\s\S]*?)<\/mark>/g;
  let cursor = 0;
  let found = false;

  for (const match of snippet.matchAll(pattern)) {
    found = true;
    const index = match.index ?? 0;
    if (index > cursor) {
      parts.push({ text: snippet.slice(cursor, index), marked: false });
    }
    parts.push({ text: match[1], marked: true });
    cursor = index + match[0].length;
  }

  if (found) {
    if (cursor < snippet.length) {
      parts.push({ text: snippet.slice(cursor), marked: false });
    }
    return parts;
  }

  return markTerms(snippet, highlightTerms(query));
}

/**
 * Splits text into its parts, marking the terms.
 *
 * The comparison folds case, because a reader who did not ask for a
 * case-sensitive search does not expect the highlight to vanish.
 */
function markTerms(text: string, terms: readonly string[]): SnippetPart[] {
  if (terms.length === 0) return [{ text, marked: false }];

  const escaped = terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts: SnippetPart[] = [];
  let cursor = 0;

  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) {
      parts.push({ text: text.slice(cursor, index), marked: false });
    }
    parts.push({ text: match[0], marked: true });
    cursor = index + match[0].length;
  }
  if (cursor < text.length) {
    parts.push({ text: text.slice(cursor), marked: false });
  }
  return parts;
}

// ---------------------------------------------------------------------------
// The export (feature 596)
// ---------------------------------------------------------------------------

/** One row of a CSV: its cells, in order. */
export type CsvRow = readonly string[];

/**
 * Renders rows as CSV.
 *
 * The quoting is RFC 4180's: a cell with a comma, a quote or a newline in it
 * is quoted, and a quote inside a quoted cell is doubled. A cell with none
 * of those is left alone, which is what makes the file readable.
 */
export function toCsv(rows: readonly CsvRow[]): string {
  return rows.map((row) => row.map(csvCell).join(',')).join('\n');
}

/** One CSV cell, quoted when it has to be. */
function csvCell(value: string): string {
  const needsQuotes = /[",\n\r]/.test(value);
  if (!needsQuotes) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

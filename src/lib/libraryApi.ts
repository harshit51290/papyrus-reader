/**
 * Typed wrappers over the library command surface.
 *
 * The same three rules hold here as in `dictionaryApi.ts` and `studyApi.ts`,
 * and each one exists because the alternative produces a bug nobody can see:
 *
 * 1. **Object arguments only.** These cross the IPC boundary, where argument
 *    order is invisible. `{ id, rating }` as two positionals is one
 *    reordering away from giving a book the wrong stars.
 * 2. **Every response is `unknown` until parsed.** A field-by-field parser
 *    with a named error per field. A cast would move a malformed payload past
 *    the only place in the app that is still checking.
 * 3. **The browser path resolves honestly.** `npm run dev` and the Playwright
 *    suite run with no Rust core behind them. The reads there answer with an
 *    empty library rather than an invented one, and the writes refuse rather
 *    than pretending to have saved something.
 *
 * The wire shapes cross the boundary in snake_case, so these types keep
 * snake_case field names rather than being renamed on arrival — a
 * half-renamed type is one refactor away from a panel that renders empty
 * strings everywhere.
 */

import { invoke } from '@tauri-apps/api/core';
import type { Document } from '@/lib/api';
import type { Streak } from '@/lib/study';

// ---------------------------------------------------------------------------
// Types — the wire contract, mirrored field for field
// ---------------------------------------------------------------------------

/** A collection, as the library surface sees it. */
export interface Collection {
  id: string;
  name: string;
  description: string;
  /** The reader's own colour, as `#rgb` or `#rrggbb`. */
  color: string;
  icon: string;
  parent_id: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
  /** Documents in this collection and in the collections inside it. */
  document_count: number | null;
}

/** A collection and the collections inside it. */
export interface CollectionNode {
  collection: Collection;
  children: CollectionNode[];
}

/** A tag, with the number of documents carrying it. */
export interface Tag {
  id: string;
  name: string;
  color: string;
  created_at: string;
  document_count: number | null;
}

/**
 * One predicate the library is narrowed by.
 *
 * A union, not a bag of optionals: "the status is unread" and "tagged `exam`"
 * are two different filters, and a *set* of them combines with AND. The
 * `hidden` and `all` variants carry no value, so "no narrowing" and "the
 * status is the empty string" cannot be confused.
 */
export type LibraryFilter =
  | { kind: 'status'; value: string }
  | { kind: 'collection'; value: string }
  | { kind: 'tag'; value: string }
  | { kind: 'author'; value: string }
  | { kind: 'search'; value: string }
  | { kind: 'hidden' }
  | { kind: 'all' };

/** The library's own view of a document: the row, plus the library's flags. */
export interface LibraryItem {
  document: Document;
  /** Pinned above every other document, favourites included. */
  pinned: boolean;
  /** Hidden from the library without being deleted. */
  hidden: boolean;
  /** When the document went to the trash, if it is there. */
  trashed_at: string | null;
}

/** Documents that share a content hash. */
export interface DuplicateGroup {
  hash: string;
  documents: Document[];
}

/**
 * How far an exported narration got.
 *
 * The Rust export queue serialises its own `ExportState` over the wire, so
 * this side carries the same four states the job records do. An unknown
 * state cannot be parsed into one of them, which is what the name says.
 */
export type ExportJobState = 'queued' | 'running' | 'done' | 'failed';

/**
 * One export the TTS side recorded.
 *
 * Feature 332. The audiobook shelf rows are these records. The row shows
 * what the record says and nothing else: a record has no file size, so the
 * shelf shows no size rather than one it invented, and the file stays a
 * listed path because no command in the app reveals a file in the file
 * manager yet.
 */
export interface ExportJob {
  id: string;
  /** The document the narration was exported for. */
  document_id: string;
  /** Its title, so the shelf reads without a lookup. */
  document_title: string;
  /** The writer's file format, `wav`, `mp3` or `m4b`. */
  format: 'wav' | 'mp3' | 'm4b';
  /** Where the file was written. */
  output_path: string;
  /** How far the export got. */
  state: ExportJobState;
  /** Why it failed, when it did. */
  error: string | null;
  /** When the export was queued. */
  created_at: string;
}

/** A document whose file is no longer where the library says it is. */
export interface MissingDocument {
  id: string;
  title: string;
  path: string;
}

/** One day of the year in review. */
export interface DayActivity {
  /** `YYYY-MM-DD`. */
  date: string;
  documents_read: number;
  minutes_listened: number;
}

/** The reader's reading goal, and today's progress towards it. */
export interface Goals {
  daily_documents: number;
  daily_minutes: number;
  documents_read_today: number;
  minutes_read_today: number;
}

/** The library statistics panel's data. */
export interface ExtendedLibraryStats {
  total_documents: number;
  total_pages: number;
  total_annotations: number;
  total_bookmarks: number;
  total_collections: number;
  total_tags: number;
  documents_read: number;
  documents_reading: number;
  documents_unread: number;
  pages_read: number;
  minutes_listened: number;
  streak: Streak;
  goals: Goals;
  days: DayActivity[];
}

/** One document's share of the disk. */
export interface DocumentStorage {
  id: string;
  title: string;
  bytes: number;
}

/** What the library is using. */
export interface StorageUsage {
  total_bytes: number;
  document_count: number;
  documents: DocumentStorage[];
}

/** The documents one author wrote. */
export interface AuthorGroup {
  author: string;
  documents: Document[];
}

/** The documents in one series. */
export interface SeriesGroup {
  series: string;
  documents: Document[];
}

// ---------------------------------------------------------------------------
// Boundary parsing
// ---------------------------------------------------------------------------

function fail(field: string, expected: string): never {
  throw new Error(`library: ${field} must be ${expected}`);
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

function optNum(value: unknown, field: string): number | null {
  if (value === null || value === undefined) return null;
  return num(value, field);
}

function arr(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) fail(field, 'an array');
  return value;
}

/** The read statuses the library knows, in the order a reader meets them. */
export const READ_STATUSES = ['unread', 'reading', 'finished'] as const;

/** A document's read status. */
export type ReadStatus = (typeof READ_STATUSES)[number];

/**
 * Reads a read status off the wire.
 *
 * The column is free text, and a row written by an older build — or by
 * hand — can hold anything. An unknown status reads as "unread", which is
 * what the Rust side does with the same value: a book nobody has described
 * is a book nobody has read.
 */
function readStatus(value: unknown, field: string): ReadStatus {
  const text = str(value, field);
  const found = READ_STATUSES.find((status) => status === text);
  if (found) return found;
  return 'unread';
}

function parseDocument(raw: unknown, field: string): Document {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    id: str(raw.id, `${field}.id`),
    title: str(raw.title, `${field}.title`),
    author: str(raw.author, `${field}.author`),
    path: str(raw.path, `${field}.path`),
    hash: str(raw.hash, `${field}.hash`),
    pages: num(raw.pages, `${field}.pages`),
    file_size: num(raw.file_size, `${field}.file_size`),
    cover_path: optStr(raw.cover_path, `${field}.cover_path`),
    created_at: str(raw.created_at, `${field}.created_at`),
    updated_at: str(raw.updated_at, `${field}.updated_at`),
    last_read_at: optStr(raw.last_read_at, `${field}.last_read_at`),
    progress: num(raw.progress, `${field}.progress`),
    current_page: num(raw.current_page, `${field}.current_page`),
    rating: num(raw.rating, `${field}.rating`),
    read_status: readStatus(raw.read_status, `${field}.read_status`),
    favorite: bool(raw.favorite, `${field}.favorite`),
    subject: str(raw.subject, `${field}.subject`),
    keywords: str(raw.keywords, `${field}.keywords`),
    creator: str(raw.creator, `${field}.creator`),
    producer: str(raw.producer, `${field}.producer`),
  };
}

function parseCollection(raw: unknown, field: string): Collection {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    id: str(raw.id, `${field}.id`),
    name: str(raw.name, `${field}.name`),
    description: str(raw.description, `${field}.description`),
    color: str(raw.color, `${field}.color`),
    icon: str(raw.icon, `${field}.icon`),
    parent_id: optStr(raw.parent_id, `${field}.parent_id`),
    sort_order: num(raw.sort_order, `${field}.sort_order`),
    created_at: str(raw.created_at, `${field}.created_at`),
    updated_at: str(raw.updated_at, `${field}.updated_at`),
    document_count: optNum(raw.document_count, `${field}.document_count`),
  };
}

function parseCollectionNode(raw: unknown, field: string): CollectionNode {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    collection: parseCollection(raw.collection, `${field}.collection`),
    children: arr(raw.children, `${field}.children`).map((child, index) =>
      parseCollectionNode(child, `${field}.children[${index}]`),
    ),
  };
}

function parseTag(raw: unknown, field: string): Tag {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    id: str(raw.id, `${field}.id`),
    name: str(raw.name, `${field}.name`),
    color: str(raw.color, `${field}.color`),
    created_at: str(raw.created_at, `${field}.created_at`),
    document_count: optNum(raw.document_count, `${field}.document_count`),
  };
}

function parseLibraryItem(raw: unknown, field: string): LibraryItem {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    document: parseDocument(raw.document, `${field}.document`),
    pinned: bool(raw.pinned, `${field}.pinned`),
    hidden: bool(raw.hidden, `${field}.hidden`),
    trashed_at: optStr(raw.trashed_at, `${field}.trashed_at`),
  };
}

function parseDuplicateGroup(raw: unknown, field: string): DuplicateGroup {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    hash: str(raw.hash, `${field}.hash`),
    documents: arr(raw.documents, `${field}.documents`).map((document, index) =>
      parseDocument(document, `${field}.documents[${index}]`),
    ),
  };
}

/** The writer's formats the shelf accepts, the same closed set the Rust side serialises. */
const EXPORT_FORMATS = ['wav', 'mp3', 'm4b'] as const;

/** The states the shelf accepts, the same closed set the Rust side serialises. */
const EXPORT_JOB_STATES = ['queued', 'running', 'done', 'failed'] as const;

function parseExportJob(raw: unknown, field: string): ExportJob {
  if (!isRecord(raw)) fail(field, 'an object');
  const formatText = str(raw.format, `${field}.format`);
  const format = EXPORT_FORMATS.find((entry) => entry === formatText);
  if (format === undefined) fail(`${field}.format`, 'one of wav, mp3 or m4b');
  const stateText = str(raw.state, `${field}.state`);
  const state = EXPORT_JOB_STATES.find((entry) => entry === stateText);
  if (state === undefined) fail(`${field}.state`, 'one of queued, running, done or failed');
  return {
    id: str(raw.id, `${field}.id`),
    document_id: str(raw.document_id, `${field}.document_id`),
    document_title: str(raw.document_title, `${field}.document_title`),
    format,
    output_path: str(raw.output_path, `${field}.output_path`),
    state,
    error: optStr(raw.error, `${field}.error`),
    created_at: str(raw.created_at, `${field}.created_at`),
  };
}

function parseMissingDocument(raw: unknown, field: string): MissingDocument {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    id: str(raw.id, `${field}.id`),
    title: str(raw.title, `${field}.title`),
    path: str(raw.path, `${field}.path`),
  };
}

function parseDayActivity(raw: unknown, field: string): DayActivity {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    date: str(raw.date, `${field}.date`),
    documents_read: num(raw.documents_read, `${field}.documents_read`),
    minutes_listened: num(raw.minutes_listened, `${field}.minutes_listened`),
  };
}

function parseGoals(raw: unknown, field: string): Goals {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    daily_documents: num(raw.daily_documents, `${field}.daily_documents`),
    daily_minutes: num(raw.daily_minutes, `${field}.daily_minutes`),
    documents_read_today: num(raw.documents_read_today, `${field}.documents_read_today`),
    minutes_read_today: num(raw.minutes_read_today, `${field}.minutes_read_today`),
  };
}

function parseStreak(raw: unknown, field: string): Streak {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    current: num(raw.current, `${field}.current`),
    longest: num(raw.longest, `${field}.longest`),
    days: arr(raw.days, `${field}.days`).map((day, index) => str(day, `${field}.days[${index}]`)),
  };
}

function parseExtendedLibraryStats(raw: unknown): ExtendedLibraryStats {
  if (!isRecord(raw)) fail('stats', 'an object');
  return {
    total_documents: num(raw.total_documents, 'stats.total_documents'),
    total_pages: num(raw.total_pages, 'stats.total_pages'),
    total_annotations: num(raw.total_annotations, 'stats.total_annotations'),
    total_bookmarks: num(raw.total_bookmarks, 'stats.total_bookmarks'),
    total_collections: num(raw.total_collections, 'stats.total_collections'),
    total_tags: num(raw.total_tags, 'stats.total_tags'),
    documents_read: num(raw.documents_read, 'stats.documents_read'),
    documents_reading: num(raw.documents_reading, 'stats.documents_reading'),
    documents_unread: num(raw.documents_unread, 'stats.documents_unread'),
    pages_read: num(raw.pages_read, 'stats.pages_read'),
    minutes_listened: num(raw.minutes_listened, 'stats.minutes_listened'),
    streak: parseStreak(raw.streak, 'stats.streak'),
    goals: parseGoals(raw.goals, 'stats.goals'),
    days: arr(raw.days, 'stats.days').map((day, index) =>
      parseDayActivity(day, `stats.days[${index}]`),
    ),
  };
}

function parseDocumentStorage(raw: unknown, field: string): DocumentStorage {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    id: str(raw.id, `${field}.id`),
    title: str(raw.title, `${field}.title`),
    bytes: num(raw.bytes, `${field}.bytes`),
  };
}

function parseStorageUsage(raw: unknown): StorageUsage {
  if (!isRecord(raw)) fail('storage', 'an object');
  return {
    total_bytes: num(raw.total_bytes, 'storage.total_bytes'),
    document_count: num(raw.document_count, 'storage.document_count'),
    documents: arr(raw.documents, 'storage.documents').map((entry, index) =>
      parseDocumentStorage(entry, `storage.documents[${index}]`),
    ),
  };
}

function parseAuthorGroup(raw: unknown, field: string): AuthorGroup {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    author: str(raw.author, `${field}.author`),
    documents: arr(raw.documents, `${field}.documents`).map((document, index) =>
      parseDocument(document, `${field}.documents[${index}]`),
    ),
  };
}

function parseSeriesGroup(raw: unknown, field: string): SeriesGroup {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    series: str(raw.series, `${field}.series`),
    documents: arr(raw.documents, `${field}.documents`).map((document, index) =>
      parseDocument(document, `${field}.documents[${index}]`),
    ),
  };
}

// ---------------------------------------------------------------------------
// The browser path
// ---------------------------------------------------------------------------

/**
 * Whether the Tauri bridge is present.
 *
 * Duplicated from `api.ts` on purpose. `api.ts` re-exports several wrapper
 * modules, so importing `isTauri` back from it would close an import cycle to
 * save a two-line predicate. Both copies carry this note; if one changes,
 * change both.
 */
function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Runs `real` when the Rust core is present, `fallback` when it is not.
 *
 * The result is `unknown` on purpose: the caller parses it. A generic that
 * returned `T` would need a cast to get there, and a cast is a runtime crash
 * waiting.
 */
async function callOrFake(real: () => Promise<unknown>, fallback: () => unknown): Promise<unknown> {
  if (!isTauri()) return fallback();
  return real();
}

/** The message the browser path gives for a write it cannot perform. */
function desktopOnly(action: string): Error {
  return new Error(`library: ${action} needs the desktop app`);
}

/**
 * The browser's answer to a statistics read.
 *
 * Zeroes and an empty year, not invented numbers: a browser build genuinely
 * has no library to report on, and a panel full of plausible figures is worse
 * than one that says nothing.
 */
function emptyStats(): ExtendedLibraryStats {
  return {
    total_documents: 0,
    total_pages: 0,
    total_annotations: 0,
    total_bookmarks: 0,
    total_collections: 0,
    total_tags: 0,
    documents_read: 0,
    documents_reading: 0,
    documents_unread: 0,
    pages_read: 0,
    minutes_listened: 0,
    streak: { current: 0, longest: 0, days: [] },
    goals: {
      daily_documents: 0,
      daily_minutes: 0,
      documents_read_today: 0,
      minutes_read_today: 0,
    },
    days: [],
  };
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

/** The collections, as a forest. */
export async function libraryListCollections(): Promise<CollectionNode[]> {
  const raw = await callOrFake(
    () => invoke('library_list_collections', {}),
    () => [],
  );
  return (raw as unknown[]).map((node, index) =>
    parseCollectionNode(node, `collections[${index}]`),
  );
}

/** Creates a collection. */
export async function libraryCreateCollection(params: {
  name: string;
  description?: string | null;
  color?: string | null;
  icon?: string | null;
  parentId?: string | null;
}): Promise<Collection> {
  const raw = await callOrFake(
    () =>
      invoke('library_create_collection', {
        name: params.name,
        description: params.description ?? null,
        color: params.color ?? null,
        icon: params.icon ?? null,
        parent_id: params.parentId ?? null,
      }),
    () => {
      throw desktopOnly('creating a collection');
    },
  );
  return parseCollection(raw, 'collection');
}

/** Renames a collection. */
export async function libraryRenameCollection(params: {
  id: string;
  name: string;
}): Promise<Collection> {
  const raw = await callOrFake(
    () => invoke('library_rename_collection', { id: params.id, name: params.name }),
    () => {
      throw desktopOnly('renaming a collection');
    },
  );
  return parseCollection(raw, 'collection');
}

/** Changes a collection's colour. */
export async function librarySetCollectionColour(params: {
  id: string;
  colour: string;
}): Promise<Collection> {
  const raw = await callOrFake(
    () => invoke('library_set_collection_colour', { id: params.id, colour: params.colour }),
    () => {
      throw desktopOnly('recolouring a collection');
    },
  );
  return parseCollection(raw, 'collection');
}

/** Changes a collection's icon. */
export async function librarySetCollectionIcon(params: {
  id: string;
  icon: string;
}): Promise<Collection> {
  const raw = await callOrFake(
    () => invoke('library_set_collection_icon', { id: params.id, icon: params.icon }),
    () => {
      throw desktopOnly('re-iconing a collection');
    },
  );
  return parseCollection(raw, 'collection');
}

/** Deletes a collection, unfiling the documents in it. */
export async function libraryDeleteCollection(params: { id: string }): Promise<void> {
  await callOrFake(
    () => invoke('library_delete_collection', { id: params.id }),
    () => {
      throw desktopOnly('deleting a collection');
    },
  );
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

/** The tags, with the number of documents carrying each. */
export async function libraryListTags(): Promise<Tag[]> {
  const raw = await callOrFake(
    () => invoke('library_list_tags', {}),
    () => [],
  );
  return (raw as unknown[]).map((tag, index) => parseTag(tag, `tags[${index}]`));
}

/** Creates a tag. */
export async function libraryCreateTag(params: {
  name: string;
  color?: string | null;
}): Promise<Tag> {
  const raw = await callOrFake(
    () => invoke('library_create_tag', { name: params.name, color: params.color ?? null }),
    () => {
      throw desktopOnly('creating a tag');
    },
  );
  return parseTag(raw, 'tag');
}

/** Renames a tag. */
export async function libraryRenameTag(params: { id: string; name: string }): Promise<Tag> {
  const raw = await callOrFake(
    () => invoke('library_rename_tag', { id: params.id, name: params.name }),
    () => {
      throw desktopOnly('renaming a tag');
    },
  );
  return parseTag(raw, 'tag');
}

/** Changes a tag's colour. */
export async function librarySetTagColour(params: { id: string; colour: string }): Promise<Tag> {
  const raw = await callOrFake(
    () => invoke('library_set_tag_colour', { id: params.id, colour: params.colour }),
    () => {
      throw desktopOnly('recolouring a tag');
    },
  );
  return parseTag(raw, 'tag');
}

/** Deletes a tag, untagging the documents that carried it. */
export async function libraryDeleteTag(params: { id: string }): Promise<void> {
  await callOrFake(
    () => invoke('library_delete_tag', { id: params.id }),
    () => {
      throw desktopOnly('deleting a tag');
    },
  );
}

/** Replaces the set of tags on a document. */
export async function librarySetDocumentTags(params: {
  documentId: string;
  tagIds: string[];
}): Promise<void> {
  await callOrFake(
    () =>
      invoke('library_set_document_tags', {
        document_id: params.documentId,
        tag_ids: params.tagIds,
      }),
    () => {
      throw desktopOnly('tagging a document');
    },
  );
}

// ---------------------------------------------------------------------------
// Filing documents
// ---------------------------------------------------------------------------

/** Files a document in a collection, leaving its other collections alone. */
export async function libraryAddToCollection(params: {
  documentId: string;
  collectionId: string;
}): Promise<void> {
  await callOrFake(
    () =>
      invoke('library_add_to_collection', {
        document_id: params.documentId,
        collection_id: params.collectionId,
      }),
    () => {
      throw desktopOnly('filing a document');
    },
  );
}

/** Takes a document out of one collection. */
export async function libraryRemoveFromCollection(params: {
  documentId: string;
  collectionId: string;
}): Promise<void> {
  await callOrFake(
    () =>
      invoke('library_remove_from_collection', {
        document_id: params.documentId,
        collection_id: params.collectionId,
      }),
    () => {
      throw desktopOnly('unfiling a document');
    },
  );
}

/** Moves a document into a collection, taking it out of the others. */
export async function libraryMoveToCollection(params: {
  documentId: string;
  collectionId: string;
}): Promise<void> {
  await callOrFake(
    () =>
      invoke('library_move_to_collection', {
        document_id: params.documentId,
        collection_id: params.collectionId,
      }),
    () => {
      throw desktopOnly('moving a document');
    },
  );
}

// ---------------------------------------------------------------------------
// A document's own flags
// ---------------------------------------------------------------------------

/** Sets a document's rating: 0 for unrated, 1 to 5 for the stars. */
export async function librarySetRating(params: {
  id: string;
  rating: number;
}): Promise<LibraryItem> {
  const raw = await callOrFake(
    () => invoke('library_set_rating', { id: params.id, rating: params.rating }),
    () => {
      throw desktopOnly('rating a document');
    },
  );
  return parseLibraryItem(raw, 'item');
}

/** Sets a document's read status. */
export async function librarySetReadStatus(params: {
  id: string;
  status: string;
}): Promise<LibraryItem> {
  const raw = await callOrFake(
    () => invoke('library_set_read_status', { id: params.id, status: params.status }),
    () => {
      throw desktopOnly('changing a read status');
    },
  );
  return parseLibraryItem(raw, 'item');
}

/** Stars or unstars a document. */
export async function librarySetFavorite(params: {
  id: string;
  favorite: boolean;
}): Promise<LibraryItem> {
  const raw = await callOrFake(
    () => invoke('library_set_favorite', { id: params.id, favorite: params.favorite }),
    () => {
      throw desktopOnly('starring a document');
    },
  );
  return parseLibraryItem(raw, 'item');
}

/** Pins a document above the rest of the library. */
export async function libraryPinDocument(params: {
  id: string;
  pinned: boolean;
}): Promise<LibraryItem> {
  const raw = await callOrFake(
    () => invoke('library_pin_document', { id: params.id, pinned: params.pinned }),
    () => {
      throw desktopOnly('pinning a document');
    },
  );
  return parseLibraryItem(raw, 'item');
}

/** Hides a document from the library without deleting it. */
export async function libraryHideDocument(params: {
  id: string;
  hidden: boolean;
}): Promise<LibraryItem> {
  const raw = await callOrFake(
    () => invoke('library_hide_document', { id: params.id, hidden: params.hidden }),
    () => {
      throw desktopOnly('hiding a document');
    },
  );
  return parseLibraryItem(raw, 'item');
}

// ---------------------------------------------------------------------------
// The trash
// ---------------------------------------------------------------------------

/** Moves a document to the trash. */
export async function libraryTrashDocument(params: { id: string }): Promise<LibraryItem> {
  const raw = await callOrFake(
    () => invoke('library_trash_document', { id: params.id }),
    () => {
      throw desktopOnly('trashing a document');
    },
  );
  return parseLibraryItem(raw, 'item');
}

/** Takes a document out of the trash. */
export async function libraryRestoreDocument(params: { id: string }): Promise<LibraryItem> {
  const raw = await callOrFake(
    () => invoke('library_restore_document', { id: params.id }),
    () => {
      throw desktopOnly('restoring a document');
    },
  );
  return parseLibraryItem(raw, 'item');
}

/** Deletes a document for good, index rows included. */
export async function libraryPurgeDocument(params: { id: string }): Promise<void> {
  await callOrFake(
    () => invoke('library_purge_document', { id: params.id }),
    () => {
      throw desktopOnly('purging a document');
    },
  );
}

/** The documents in the trash. */
export async function libraryListTrash(): Promise<LibraryItem[]> {
  const raw = await callOrFake(
    () => invoke('library_list_trash', {}),
    () => [],
  );
  return (raw as unknown[]).map((item, index) => parseLibraryItem(item, `trash[${index}]`));
}

/**
 * The exports the TTS side recorded, oldest first as the writer keeps them.
 *
 * Feature 332. The shelf is a read over the queue the export panel already
 * enqueues into, so an export a reader made shows up here without a second
 * record of it.
 */
export async function libraryExportQueue(): Promise<ExportJob[]> {
  const raw = await callOrFake(
    () => invoke('tts_export_queue', {}),
    () => [],
  );
  return (raw as unknown[]).map((job, index) => parseExportJob(job, `exports[${index}]`));
}

// ---------------------------------------------------------------------------
// Duplicates and missing files
// ---------------------------------------------------------------------------

/** The groups of documents that share a content hash. */
export async function libraryFindDuplicates(): Promise<DuplicateGroup[]> {
  const raw = await callOrFake(
    () => invoke('library_find_duplicates', {}),
    () => [],
  );
  return (raw as unknown[]).map((group, index) =>
    parseDuplicateGroup(group, `duplicates[${index}]`),
  );
}

/** Merges duplicates into one document, in one transaction. */
export async function libraryMergeDuplicates(params: {
  keepId: string;
  removeIds: string[];
}): Promise<void> {
  await callOrFake(
    () =>
      invoke('library_merge_duplicates', {
        keep_id: params.keepId,
        remove_ids: params.removeIds,
      }),
    () => {
      throw desktopOnly('merging duplicates');
    },
  );
}

/** The documents whose file is no longer where the library says it is. */
export async function libraryDetectMissingFiles(): Promise<MissingDocument[]> {
  const raw = await callOrFake(
    () => invoke('library_detect_missing_files', {}),
    () => [],
  );
  return (raw as unknown[]).map((entry, index) => parseMissingDocument(entry, `missing[${index}]`));
}

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

/** The library statistics panel's data. */
export async function libraryExtendedStats(): Promise<ExtendedLibraryStats> {
  const raw = await callOrFake(
    () => invoke('library_extended_stats', {}),
    () => emptyStats(),
  );
  return parseExtendedLibraryStats(raw);
}

/** The reader's reading streak: the days, and the runs they make. */
export async function libraryReadingStreak(): Promise<Streak> {
  const raw = await callOrFake(
    () => invoke('library_reading_streak', {}),
    () => ({ current: 0, longest: 0, days: [] }),
  );
  return parseStreak(raw, 'streak');
}

/** The reader's reading goal, and today's progress towards it. */
export async function libraryReadingGoals(): Promise<Goals> {
  const raw = await callOrFake(
    () => invoke('library_reading_goals', {}),
    () => ({
      daily_documents: 0,
      daily_minutes: 0,
      documents_read_today: 0,
      minutes_read_today: 0,
    }),
  );
  return parseGoals(raw, 'goals');
}

/** Sets the daily reading goal. */
export async function librarySetReadingGoal(params: {
  targetDocuments: number;
  targetMinutes: number;
}): Promise<Goals> {
  const raw = await callOrFake(
    () =>
      invoke('library_set_reading_goal', {
        target_documents: params.targetDocuments,
        target_minutes: params.targetMinutes,
      }),
    () => {
      throw desktopOnly('setting a reading goal');
    },
  );
  return parseGoals(raw, 'goals');
}

/** What the library is using on disk. */
export async function libraryStorageUsage(): Promise<StorageUsage> {
  const raw = await callOrFake(
    () => invoke('library_storage_usage', {}),
    () => ({ total_bytes: 0, document_count: 0, documents: [] }),
  );
  return parseStorageUsage(raw);
}

// ---------------------------------------------------------------------------
// Grouping and shelves
// ---------------------------------------------------------------------------

/** The documents, grouped by author. */
export async function libraryGroupByAuthor(): Promise<AuthorGroup[]> {
  const raw = await callOrFake(
    () => invoke('library_group_by_author', {}),
    () => [],
  );
  return (raw as unknown[]).map((group, index) => parseAuthorGroup(group, `authors[${index}]`));
}

/** The documents, grouped by series. */
export async function libraryGroupBySeries(): Promise<SeriesGroup[]> {
  const raw = await callOrFake(
    () => invoke('library_group_by_series', {}),
    () => [],
  );
  return (raw as unknown[]).map((group, index) => parseSeriesGroup(group, `series[${index}]`));
}

/** The most recently added documents. */
export async function libraryRecentDocuments(params: { limit?: number }): Promise<Document[]> {
  const raw = await callOrFake(
    () => invoke('library_recent_documents', { limit: params.limit ?? null }),
    () => [],
  );
  return (raw as unknown[]).map((document, index) => parseDocument(document, `recent[${index}]`));
}

/** The documents the reader was part-way through. */
export async function libraryContinueReading(params: { limit?: number }): Promise<Document[]> {
  const raw = await callOrFake(
    () => invoke('library_continue_reading', { limit: params.limit ?? null }),
    () => [],
  );
  return (raw as unknown[]).map((document, index) =>
    parseDocument(document, `continuing[${index}]`),
  );
}

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

/** The library, narrowed by a set of filters and ordered by a closed sort. */
export async function libraryListFiltered(params: {
  filters: LibraryFilter[];
  sortField?: string | null;
  sortDirection?: string | null;
  limit?: number | null;
}): Promise<LibraryItem[]> {
  const raw = await callOrFake(
    () =>
      invoke('library_list_filtered', {
        filters: params.filters,
        sort_field: params.sortField ?? null,
        sort_direction: params.sortDirection ?? null,
        limit: params.limit ?? null,
      }),
    () => [],
  );
  return (raw as unknown[]).map((item, index) => parseLibraryItem(item, `items[${index}]`));
}

// ---------------------------------------------------------------------------
// Batch actions
// ---------------------------------------------------------------------------

/** Tags several documents at once. */
export async function libraryBatchTag(params: { ids: string[]; tag: string }): Promise<number> {
  const raw = await callOrFake(
    () => invoke('library_batch_tag', { ids: params.ids, tag: params.tag }),
    () => {
      throw desktopOnly('tagging a batch');
    },
  );
  return num(raw, 'tagged');
}

/** Moves several documents to the trash at once. */
export async function libraryBatchDelete(params: { ids: string[] }): Promise<number> {
  const raw = await callOrFake(
    () => invoke('library_batch_delete', { ids: params.ids }),
    () => {
      throw desktopOnly('deleting a batch');
    },
  );
  return num(raw, 'deleted');
}

/** Moves several documents into one collection at once. */
export async function libraryBatchMove(params: {
  ids: string[];
  collectionId: string;
}): Promise<number> {
  const raw = await callOrFake(
    () => invoke('library_batch_move', { ids: params.ids, collection_id: params.collectionId }),
    () => {
      throw desktopOnly('moving a batch');
    },
  );
  return num(raw, 'moved');
}

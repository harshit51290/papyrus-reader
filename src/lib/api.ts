/**
 * Typed wrappers over the Tauri command surface.
 *
 * The UI never calls `invoke` directly — it goes through here so that argument
 * shapes stay in one place and so the app can be driven in a plain browser
 * (Vite dev server, Playwright) where Tauri is absent. Every command has a
 * browser-side fallback; without one, the call rejects rather than throwing an
 * unhandled `TypeError`.
 */

import { invoke } from '@tauri-apps/api/core';
import type {
  Annotation,
  AnnotationFilter,
  AnnotationSort,
  BurnReport,
  CreateAnnotationParams,
  ImportReport,
  Layer,
  Signature,
  UpdateAnnotationParams,
} from '@/lib/annotations';
import type {
  Bookmark,
  BookmarkFolder,
  CreateBookmarkFolderParams,
  CreateBookmarkParams,
  ReadingPosition,
  UpdateBookmarkParams,
} from '@/lib/bookmarks';

export interface Document {
  id: string;
  title: string;
  author: string;
  path: string;
  hash: string;
  pages: number;
  file_size: number;
  cover_path: string | null;
  created_at: string;
  updated_at: string;
  last_read_at: string | null;
  progress: number;
  current_page: number;
  rating: number;
  read_status: 'unread' | 'reading' | 'finished';
  favorite: boolean;
  subject: string;
  keywords: string;
  creator: string;
  producer: string;
}

export interface LibraryStats {
  total_documents: number;
  total_pages: number;
  total_annotations: number;
  total_bookmarks: number;
  total_collections: number;
  total_tags: number;
  documents_read: number;
  documents_reading: number;
  documents_unread: number;
}

export interface PdfMetadata {
  title: string | null;
  author: string | null;
  subject: string | null;
  keywords: string | null;
  creator: string | null;
  producer: string | null;
  creation_date: string | null;
  modification_date: string | null;
  page_count: number;
}

export interface TocEntry {
  title: string;
  page_number: number;
  level: number;
  children: TocEntry[];
}

export interface CreateDocumentParams {
  title: string;
  author: string;
  path: string;
  hash: string;
  pages: number;
  file_size: number;
  cover_path: string | null;
  subject?: string | null;
  keywords?: string | null;
  creator?: string | null;
  producer?: string | null;
}

/** True when running inside a Tauri window rather than a plain browser. */
export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) {
    return Promise.reject(new Error(`${cmd} requires the desktop app`));
  }
  return invoke<T>(cmd, args);
}

// ── Recently opened documents (features 2, 3) ────────────────────────────

/** One document the reader opened recently. */
export interface RecentFile {
  /** Where the bytes are. */
  path: string;
  /** The title the reader saw when they opened it. */
  title: string;
  /** When they opened it, in ISO-8601. */
  opened_at: string;
}

/** The recently-opened documents, newest first. */
export const listRecentFiles = (limit?: number): Promise<RecentFile[]> =>
  call<RecentFile[]>('recent_list', { limit: limit ?? null });

/** Records that a document was opened; re-opening moves it to the top. */
export const recordRecentOpen = (path: string, title: string): Promise<void> =>
  call<void>('recent_record_open', { path, title });

/** Empties the recent list. */
export const clearRecentFiles = (): Promise<void> => call<void>('recent_clear', {});

/**
 * Removes one entry: the file is gone, or the reader asked for it to be
 * forgotten.
 */
export const forgetRecentFile = (path: string): Promise<void> =>
  call<void>('recent_forget', { path });

// ── Session (features 18, 81, 82) ─────────────────────────────────────────

/** The fit modes the session remembers for a document. */
export type SessionFitMode = 'none' | 'width' | 'page' | 'textColumn';

/** What the reader chose for one document, and remembered for the next time. */
export interface DocumentPreferences {
  /** The scale the document was left at. */
  zoom: number;
  /** The fit the document was left in. */
  fit_mode: SessionFitMode;
}

/** A place the reader has been. */
export interface SessionHistoryEntry {
  /** The document they were in. */
  document_id: string;
  /** The page they were on. */
  page: number;
  /** When they were there, in ISO-8601. */
  at: string;
}

/** One document in the saved session. */
export interface SessionDocument {
  /** The document. */
  document_id: string;
  /** The page the reader was on. */
  page: number;
  /** The scale they had it at. */
  zoom: number;
  /** The fit they had it in. */
  fit_mode: SessionFitMode;
}

/** The open documents and where the reader was in each. */
export interface SessionState {
  documents: SessionDocument[];
}

/** The preferences the reader chose for a document (feature 18). */
export const sessionDocumentPreferences = (documentId: string): Promise<DocumentPreferences> =>
  call<DocumentPreferences>('session_document_preferences', { documentId });

/** Saves the preferences the reader chose for a document (feature 18). */
export const saveSessionDocumentPreferences = (
  documentId: string,
  zoom: number,
  fitMode: SessionFitMode,
): Promise<void> =>
  call<void>('session_save_document_preferences', { documentId, zoom, fitMode });

/** Records a place the reader has been (features 81, 82). */
export const pushSessionHistory = (
  documentId: string,
  page: number,
  at: string,
): Promise<void> => call<void>('session_push_history', { documentId, page, at });

/** A document's location history, newest first (features 81, 82). */
export const sessionHistory = (
  documentId: string,
  limit?: number,
): Promise<SessionHistoryEntry[]> =>
  call<SessionHistoryEntry[]>('session_history', { documentId, limit });

/** Empties a document's location history. */
export const clearSessionHistory = (documentId: string): Promise<void> =>
  call<void>('session_clear_history', { documentId });

/** Saves the session: the open documents and where the reader was in each. */
export const saveSession = (session: SessionState): Promise<void> =>
  call<void>('session_save', { session });

/** The session, or `null` when there is none. */
export const loadSession = (): Promise<SessionState | null> =>
  call<SessionState | null>('session_load');

// ── Annotations ────────────────────────────────────────────────────────

export type {
  Annotation,
  AnnotationFilter,
  AnnotationSort,
  AnnotationType,
  CreateAnnotationParams,
  UpdateAnnotationParams,
} from '@/lib/annotations';

/**
 * Lists a document's annotations (features 480–483).
 *
 * Trashed annotations are excluded unless `include_deleted` is set: a reader
 * opening their highlights means the live ones, and a hidden trash row would
 * quietly inflate the count.
 */
export const listAnnotations = (
  documentId: string,
  filter?: AnnotationFilter,
  sort?: AnnotationSort,
): Promise<Annotation[]> =>
  callOrFake('list_annotations', { documentId, filter, sort }, async () =>
    (await import('@/lib/fakeAnnotations')).fakeListAnnotations(documentId, filter, sort),
  );

/** Annotations on one page, in reading order (feature 484). */
export const annotationsOnPage = (documentId: string, page: number): Promise<Annotation[]> =>
  callOrFake('annotations_on_page', { documentId, page }, async () =>
    (await import('@/lib/fakeAnnotations')).fakeAnnotationsOnPage(documentId, page),
  );

/** Live annotation counts keyed by page, for the thumbnail rail (feature 149). */
export const annotationPageCounts = (documentId: string): Promise<Record<string, number>> =>
  callOrFake('annotation_page_counts', { documentId }, async () =>
    (await import('@/lib/fakeAnnotations')).fakeAnnotationPageCounts(documentId),
  );

/** Creates a highlight or mark (feature 451). */
export const createAnnotation = (params: CreateAnnotationParams): Promise<Annotation> =>
  callOrFake('create_annotation', { params }, async () =>
    (await import('@/lib/fakeAnnotations')).fakeCreateAnnotation(params),
  );

/** Applies a partial update — note text, colour, tags (features 485, 498, 499). */
export const updateAnnotation = (id: string, params: UpdateAnnotationParams): Promise<Annotation> =>
  callOrFake('update_annotation', { id, params }, async () =>
    (await import('@/lib/fakeAnnotations')).fakeUpdateAnnotation(id, params),
  );

/** Recolours several annotations at once (feature 487). */
export const setAnnotationColor = (ids: string[], color: string): Promise<number> =>
  callOrFake('set_annotation_color', { ids, color }, async () =>
    (await import('@/lib/fakeAnnotations')).fakeSetAnnotationColor(ids, color),
  );

/** Moves an annotation to the trash (feature 486). */
export const trashAnnotation = (id: string): Promise<Annotation> =>
  callOrFake('trash_annotation', { id }, async () =>
    (await import('@/lib/fakeAnnotations')).fakeTrashAnnotation(id),
  );

/** Restores a trashed annotation (feature 497). */
export const restoreAnnotation = (id: string): Promise<Annotation> =>
  callOrFake('restore_annotation', { id }, async () =>
    (await import('@/lib/fakeAnnotations')).fakeRestoreAnnotation(id),
  );

/** Deletes an annotation for good. */
export const deleteAnnotation = (id: string): Promise<void> =>
  callOrFake('delete_annotation', { id }, async () =>
    (await import('@/lib/fakeAnnotations')).fakeDeleteAnnotation(id),
  );

/** Full-text search over a document's annotations (feature 501). */
export const searchAnnotations = (
  documentId: string,
  query: string,
  limit?: number,
): Promise<Annotation[]> =>
  callOrFake('search_annotations', { documentId, query, limit }, async () =>
    (await import('@/lib/fakeAnnotations')).fakeSearchAnnotations(documentId, query, limit),
  );

/** Renders a document's annotations as Markdown (feature 502). */
export const exportAnnotationsMarkdown = (documentId: string, title: string): Promise<string> =>
  callOrFake('export_annotations_markdown', { documentId, title }, async () =>
    (await import('@/lib/fakeAnnotations')).fakeExportAnnotationsMarkdown(documentId, title),
  );

// ── Layers, ink and the file formats (features 477–494) ────────────────

export type { BurnReport, ImportReport, Layer, Signature, Stamp } from '@/lib/annotations';

/** The document's layers and how many marks each holds (feature 479). */
export const annotationLayers = (documentId: string): Promise<Layer[]> =>
  call('annotation_layers', { documentId });

/** The document's marks, optionally only those in one layer (feature 478). */
export const annotationListByLayer = (
  documentId: string,
  layer?: string | null,
): Promise<Annotation[]> => call('annotation_list_by_layer', { documentId, layer });

/** Files a mark in a layer (feature 478). */
export const annotationSetLayer = (annotationId: string, layer: string): Promise<void> =>
  call('annotation_set_layer', { annotationId, layer });

/** Copies a mark to another page of the same document (feature 488). */
export const annotationCopyToPage = (annotationId: string, page: number): Promise<Annotation> =>
  call('annotation_copy_to_page', { annotationId, page });

/** Copies a mark to another document (feature 489). */
export const annotationCopyToDocument = (
  annotationId: string,
  targetDocumentId: string,
): Promise<Annotation> => call('annotation_copy_to_document', { annotationId, targetDocumentId });

/** The document's marks as an XFDF file (feature 491). */
export const annotationExportXfdf = (documentId: string): Promise<string> =>
  call('annotation_export_xfdf', { documentId });

/** Reads an XFDF file into the document (feature 492). */
export const annotationImportXfdf = (documentId: string, xfdf: string): Promise<ImportReport> =>
  call('annotation_import_xfdf', { documentId, xfdf });

/** Flattens the marks into a copy of the document (feature 493). */
export const annotationBurnIn = (documentId: string, output: string): Promise<BurnReport> =>
  call('annotation_burn_in', { documentId, output });

/** Writes a copy of the document without the marks (feature 494). */
export const annotationExportClean = (documentId: string, output: string): Promise<void> =>
  call('annotation_export_clean', { documentId, output });

/** The reader's saved signatures (feature 473). */
export const annotationSignatures = (): Promise<Signature[]> => call('annotation_signatures', {});

/** Saves a signature the reader drew (feature 473). */
export const annotationSaveSignature = (name: string, pngBase64: string): Promise<Signature> =>
  call('annotation_save_signature', { name, pngBase64 });

/** Forgets a saved signature (feature 473). */
export const annotationDeleteSignature = (id: string): Promise<void> =>
  call('annotation_delete_signature', { id });

/**
 * Dispatches to the Rust command, or to the in-memory stand-in in a browser.
 *
 * Annotation calls route through here rather than `call()` directly. The other
 * library calls stay strict: a browser build genuinely cannot read the
 * library, and failing loudly is right. But annotations are *created by the
 * reader* in the page they are reading, and a silently dead highlight button is
 * a worse failure than a session-scoped highlight that vanishes on reload.
 */
function callOrFake<T>(cmd: string, args: Record<string, unknown>, fallback: () => Promise<T>) {
  if (!isTauri()) return fallback();
  return invoke<T>(cmd, args);
}

/** True when annotations live only in this browser session. */
export const annotationsAreEphemeral = (): boolean => !isTauri();

// ── Bookmarks ──────────────────────────────────────────────────────────

export type {
  Bookmark,
  BookmarkFolder,
  BookmarkKind,
  CreateBookmarkFolderParams,
  CreateBookmarkParams,
  ReadingPosition,
  UpdateBookmarkParams,
} from '@/lib/bookmarks';

/**
 * The bookmarks route through `callOrFake` for the same reason annotations do.
 *
 * The star in the toolbar is one click, and a star that does nothing in a
 * browser session is a worse failure than a bookmark that vanishes on reload.
 */
export const listBookmarks = (
  documentId: string,
  includeAuto = false,
  folderId?: string | null,
): Promise<Bookmark[]> =>
  callOrFake('list_bookmarks', { documentId, includeAuto, folderId }, async () =>
    (await import('@/lib/fakeBookmarks')).fakeListBookmarks(documentId, includeAuto, folderId),
  );

/** Every bookmark in the document, for the panel's grouped view (features 480, 510). */
export const allBookmarks = (documentId: string): Promise<Bookmark[]> =>
  callOrFake('all_bookmarks', { documentId }, async () =>
    (await import('@/lib/fakeBookmarks')).fakeAllBookmarks(documentId),
  );

export const getBookmark = (id: string): Promise<Bookmark> =>
  callOrFake('get_bookmark', { id }, async () =>
    (await import('@/lib/fakeBookmarks')).fakeGetBookmark(id),
  );

/** Where the app last left the reader (feature 515). */
export const readingPosition = (documentId: string): Promise<Bookmark | null> =>
  callOrFake('reading_position', { documentId }, async () =>
    (await import('@/lib/fakeBookmarks')).fakeReadingPosition(documentId),
  );

export const createBookmark = (params: CreateBookmarkParams): Promise<Bookmark> =>
  callOrFake('create_bookmark', { params }, async () =>
    (await import('@/lib/fakeBookmarks')).fakeCreateBookmark(params),
  );

/** Renames a bookmark, edits its note, or files it (features 509, 510, 513). */
export const updateBookmark = (id: string, params: UpdateBookmarkParams): Promise<Bookmark> =>
  callOrFake('update_bookmark', { id, params }, async () =>
    (await import('@/lib/fakeBookmarks')).fakeUpdateBookmark(id, params),
  );

export const deleteBookmark = (id: string): Promise<void> =>
  callOrFake('delete_bookmark', { id }, async () =>
    (await import('@/lib/fakeBookmarks')).fakeDeleteBookmark(id),
  );

/**
 * Stars or unstars a page (feature 511).
 *
 * `starred` is the state wanted, not a toggle, so a double click leaves the page
 * as the reader left it rather than undoing itself.
 */
export const setPageBookmark = (
  documentId: string,
  page: number,
  starred: boolean,
): Promise<Bookmark | null> =>
  callOrFake('set_page_bookmark', { documentId, page, starred }, async () =>
    (await import('@/lib/fakeBookmarks')).fakeSetPageBookmark(documentId, page, starred),
  );

/** Records the reader's place in the document (feature 515). */
export const saveReadingPosition = (
  documentId: string,
  page: number,
  yOffset: number,
): Promise<Bookmark> =>
  callOrFake('save_reading_position', { documentId, page, yOffset }, async () =>
    (await import('@/lib/fakeBookmarks')).fakeSaveReadingPosition(documentId, page, yOffset),
  );

/** Notes that the reader was on a page (feature 517). */
export const recordPageVisit = (documentId: string, page: number): Promise<void> =>
  callOrFake('record_page_visit', { documentId, page }, async () =>
    (await import('@/lib/fakeBookmarks')).fakeRecordPageVisit(documentId, page),
  );

/** The reader's reading trail, most recent first (feature 517). */
export const readingHistory = (documentId: string, limit?: number): Promise<ReadingPosition[]> =>
  callOrFake('reading_history', { documentId, limit }, async () =>
    (await import('@/lib/fakeBookmarks')).fakeReadingHistory(documentId, limit),
  );

/** Bookmark counts keyed by page, for the rail's markers (feature 149). */
export const bookmarkPageCounts = (documentId: string): Promise<Record<string, number>> =>
  callOrFake('bookmark_page_counts', { documentId }, async () =>
    (await import('@/lib/fakeBookmarks')).fakeBookmarkPageCounts(documentId),
  );

/** The bookmarks on one page (feature 484). */
export const bookmarksOnPage = (documentId: string, page: number): Promise<Bookmark[]> =>
  callOrFake('bookmarks_on_page', { documentId, page }, async () =>
    (await import('@/lib/fakeBookmarks')).fakeBookmarksOnPage(documentId, page),
  );

export const listBookmarkFolders = (documentId: string): Promise<BookmarkFolder[]> =>
  callOrFake('list_bookmark_folders', { documentId }, async () =>
    (await import('@/lib/fakeBookmarks')).fakeListBookmarkFolders(documentId),
  );

export const createBookmarkFolder = (params: CreateBookmarkFolderParams): Promise<BookmarkFolder> =>
  callOrFake('create_bookmark_folder', { params }, async () =>
    (await import('@/lib/fakeBookmarks')).fakeCreateBookmarkFolder(params),
  );

/** Deletes a folder. The bookmarks inside are filed, not destroyed. */
export const deleteBookmarkFolder = (id: string): Promise<void> =>
  callOrFake('delete_bookmark_folder', { id }, async () =>
    (await import('@/lib/fakeBookmarks')).fakeDeleteBookmarkFolder(id),
  );

// ── Diagnostics ────────────────────────────────────────────────────────

export const healthCheck = () => call<string>('health_check');

export const databasePath = () => call<string>('database_path');

// ── Library ────────────────────────────────────────────────────────────

export const listDocuments = () => call<Document[]>('list_documents');

export const getDocument = (id: string) => call<Document>('get_document', { id });

export const createDocument = (params: CreateDocumentParams) =>
  call<Document>('create_document', { params });

export const updateDocument = (id: string, params: Record<string, unknown>) =>
  call<Document>('update_document', { id, params });

export const deleteDocument = (id: string) => call<void>('delete_document', { id });

export const libraryStats = () => call<LibraryStats>('library_stats');

// ── PDF ────────────────────────────────────────────────────────────────

export interface PageGeometry {
  page_number: number;
  width: number;
  height: number;
  rotation: number;
}

export interface PdfInfo {
  page_count: number;
  title: string | null;
  author: string | null;
  subject: string | null;
  keywords: string | null;
  creator: string | null;
  producer: string | null;
  creation_date: string | null;
  modification_date: string | null;
  file_size: number;
  hash: string;
  version: string | null;
  encrypted: boolean;
  pages: PageGeometry[];
}

export interface OutlineEntry {
  title: string;
  page_number: number;
  level: number;
}

export interface ImportResult {
  id: string;
  title: string;
  pages: number;
  is_new: boolean;
}

export interface SearchHit {
  document_id: string;
  page_number: number;
  snippet: string;
  rank: number;
}

export interface SearchOptions {
  case_sensitive?: boolean;
  whole_word?: boolean;
  regex?: boolean;
  page?: number | null;
  limit?: number | null;
}

/** Reads metadata and geometry without adding the file to the library. */
export const inspectPdf = (path: string) => call<PdfInfo>('inspect_pdf', { path });

export const readPdfOutline = (path: string) => call<OutlineEntry[]>('read_pdf_outline', { path });

/** Adds a PDF to the library, or refreshes it if its contents are already known. */
export const importDocument = (path: string) => call<ImportResult>('import_document', { path });

/** Replaces a document's indexed page text. Blank pages are ignored. */
export const indexDocumentText = (documentId: string, pages: [number, string][]) =>
  call<number>('index_document_text', { documentId, pages });

export const indexedPageCount = (documentId: string) =>
  call<number>('indexed_page_count', { documentId });

export const searchDocument = (documentId: string, query: string, options?: SearchOptions) =>
  call<SearchHit[]>('search_document', { documentId, query, options });

/**
 * Builds a `file://` URL for a filesystem path.
 *
 * Windows paths need a slash before the drive letter to form a valid URL
 * (`file:///C:/…`), which this handles for both separator styles.
 */
export function fileUrl(path: string): string {
  const normalised = path.replace(/\\/g, '/');
  return normalised.startsWith('/') ? `file://${normalised}` : `file:///${normalised}`;
}

// ── Dictionary ──────────────────────────────────────────────────────────

export type {
  Card,
  CardKind,
  CardReview,
  CardWithHistory,
  CreateCardParams,
  Deck,
  DeckStats,
  Definition,
  DictionaryEntry,
  DictionaryHistoryEntry,
  DictionaryPack,
  DictionarySense,
  LookupResult,
  ReviewCardParams,
  SaveWordParams,
  SavedWord,
  SavedWordFilter,
} from '@/lib/dictionary';

// The dictionary commands live in their own module rather than bloating this
// one — twenty-four commands is a surface, not an appendix — and are re-exported
// here so callers keep importing from a single place, as they already do for the
// annotation and bookmark wrappers above.
export * from '@/lib/dictionaryApi';
export * from '@/lib/exportApi';
export * from '@/lib/notesApi';
export * from '@/lib/studyApi';
export * from '@/lib/insightApi';

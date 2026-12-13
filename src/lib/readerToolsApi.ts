/**
 * Typed wrappers over the reader-tools command surface: a document's
 * properties, its permissions, and its links.
 *
 * Three rules hold across every function here, and each one exists because the
 * alternative produces a bug nobody can see:
 *
 * 1. **Object arguments only.** These cross the IPC boundary, where argument
 *    order is invisible. `{ documentId, page }` as two positionals is one
 *    reordering away from reading the links on the wrong page.
 * 2. **Every response is `unknown` until parsed.** A field-by-field parser
 *    with a named error per field. A cast would move a malformed payload past
 *    the only place in the app that is still checking.
 * 3. **The browser path refuses, and says why.** `npm run dev` runs with no
 *    Rust core behind it, so there is no PDF file to read the properties from
 *    and no way to check a URI's scheme. A browser build that invented
 *    plausible properties would be indistinguishable from a real document.
 *
 * ## The external-link gate lives here, not in the caller
 *
 * [`openExternalLink`] asks the backend to check the URI *before* anything
 * opens it, and refuses to open anything the backend rejected. A caller that
 * remembered to call the check would be a caller that could forget to call
 * the check, and the thing it would forget is the one thing in this slice
 * that matters.
 */

import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open as openUrl } from '@tauri-apps/plugin-shell';
import type { Document } from '@/lib/api';
import { printRangeFor, type LinkKind, type PageRange, type PrintTarget } from '@/lib/readerTools';

/** The size of a page, in PDF points. */
export interface PageDimensions {
  width: number;
  height: number;
}

/** Everything the properties panel shows about a document. */
export interface DocumentProperties {
  title: string;
  author: string;
  subject: string;
  keywords: string;
  creator: string;
  producer: string;
  /** The PDF version the file declares, e.g. `"1.7"`. */
  version: string;
  /** The file's size, in bytes. */
  file_size: number;
  /** How many pages the document has. */
  pages: number;
  /** The first page's size, or null for a document with no pages. */
  page_dimensions: PageDimensions | null;
  /** Whether the file restricts what a reader may do with it. */
  restricted: boolean;
}

/** An operation the file forbids. */
export type ForbiddenOperation =
  | 'print'
  | 'modify'
  | 'copy'
  | 'annotate'
  | 'fill_forms'
  | 'extract_for_accessibility'
  | 'assemble'
  | 'print_high_resolution';

/** What the file's encryption dictionary says about it. */
export interface Permissions {
  encrypted: boolean;
  owner_password: boolean;
  /** The raw `/P` value, when the file declares one. */
  raw: number | null;
  forbidden: ForbiddenOperation[];
}

/** A partial edit over the metadata fields. */
export interface UpdateMetadataParams {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  creator?: string;
  producer?: string;
}

/** Where a link sits on the page, in PDF user space. */
export interface LinkRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where a link goes. */
export type LinkTarget =
  | { kind: 'internal'; page: number; y: number | null }
  | { kind: 'external'; uri: string }
  | { kind: 'none' };

/** One link annotation on a page. */
export interface PageLink {
  id: string;
  rect: LinkRect;
  kind: LinkKind;
  target: LinkTarget;
}

/** A destination inside the document, resolved. */
export interface ResolvedLink {
  page: number;
  y: number | null;
}

/**
 * Whether the Tauri bridge is present.
 *
 * Duplicated from `api.ts` on purpose. `api.ts` re-exports this module, so
 * importing `isTauri` back from it would close an import cycle to save a
 * two-line predicate. Both copies carry this note; if one changes, change both.
 */
function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Runs `real` when the Rust core is present, `fallback` when it is not.
 *
 * Split out so the browser decision is made in one place per wrapper rather
 * than re-derived a dozen times, where one copy drifting from another would
 * mean a command silently reaching for a bridge that is not there.
 */
async function callOrFake<T>(real: () => Promise<unknown>, fallback: () => Promise<T>): Promise<T> {
  if (!isTauri()) return fallback();
  return (await real()) as T;
}

/** The refusal a browser build gives, naming the command that was asked for. */
function browserRefusal(command: string): Promise<never> {
  return Promise.reject(
    new Error(`${command} needs the desktop app: it reads the PDF file itself`),
  );
}

// ---------------------------------------------------------------------------
// Boundary parsing
// ---------------------------------------------------------------------------

function fail(field: string, expected: string): never {
  throw new Error(`readerTools: ${field} must be ${expected}`);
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

function optNum(value: unknown, field: string): number | null {
  if (value === null || value === undefined) return null;
  return num(value, field);
}

function arr(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) fail(field, 'an array');
  return value;
}

/** The operations the backend may report as forbidden. */
const FORBIDDEN_OPERATIONS: readonly ForbiddenOperation[] = [
  'print',
  'modify',
  'copy',
  'annotate',
  'fill_forms',
  'extract_for_accessibility',
  'assemble',
  'print_high_resolution',
];

function isForbiddenOperation(value: string): value is ForbiddenOperation {
  return FORBIDDEN_OPERATIONS.includes(value as ForbiddenOperation);
}

function parsePageDimensions(raw: unknown): PageDimensions | null {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) fail('page_dimensions', 'an object or null');
  return {
    width: num(raw.width, 'page_dimensions.width'),
    height: num(raw.height, 'page_dimensions.height'),
  };
}

function parseProperties(raw: unknown): DocumentProperties {
  if (!isRecord(raw)) fail('properties', 'an object');
  return {
    title: str(raw.title, 'title'),
    author: str(raw.author, 'author'),
    subject: str(raw.subject, 'subject'),
    keywords: str(raw.keywords, 'keywords'),
    creator: str(raw.creator, 'creator'),
    producer: str(raw.producer, 'producer'),
    version: str(raw.version, 'version'),
    file_size: num(raw.file_size, 'file_size'),
    pages: num(raw.pages, 'pages'),
    page_dimensions: parsePageDimensions(raw.page_dimensions),
    restricted: bool(raw.restricted, 'restricted'),
  };
}

function parsePermissions(raw: unknown): Permissions {
  if (!isRecord(raw)) fail('permissions', 'an object');
  return {
    encrypted: bool(raw.encrypted, 'encrypted'),
    owner_password: bool(raw.owner_password, 'owner_password'),
    raw: optNum(raw.raw, 'raw'),
    forbidden: arr(raw.forbidden, 'forbidden').map((value, index) => {
      const operation = str(value, `forbidden[${index}]`);
      // An operation this build does not know about is refused rather than
      // passed through: a permission the panel cannot explain is a permission
      // the reader is being kept in the dark about.
      if (!isForbiddenOperation(operation)) {
        throw new Error(`readerTools: unknown forbidden operation "${operation}"`);
      }
      return operation;
    }),
  };
}

function parseLinkTarget(raw: unknown): LinkTarget {
  if (!isRecord(raw)) fail('link target', 'an object');
  switch (raw.kind) {
    case 'internal':
      return {
        kind: 'internal',
        page: num(raw.page, 'target.page'),
        y: optNum(raw.y, 'target.y'),
      };
    case 'external':
      return { kind: 'external', uri: str(raw.uri, 'target.uri') };
    case 'none':
      return { kind: 'none' };
    default:
      throw new Error(`readerTools: unknown link target "${String(raw.kind)}"`);
  }
}

function parsePageLink(raw: unknown): PageLink {
  if (!isRecord(raw)) fail('link', 'an object');
  if (!isRecord(raw.rect)) fail('link.rect', 'an object');
  const kind = str(raw.kind, 'link.kind');
  if (kind !== 'internal' && kind !== 'external' && kind !== 'none') {
    throw new Error(`readerTools: unknown link kind "${kind}"`);
  }
  return {
    id: str(raw.id, 'link.id'),
    kind,
    rect: {
      x: num(raw.rect.x, 'link.rect.x'),
      y: num(raw.rect.y, 'link.rect.y'),
      width: num(raw.rect.width, 'link.rect.width'),
      height: num(raw.rect.height, 'link.rect.height'),
    },
    target: parseLinkTarget(raw.target),
  };
}

function parseResolvedLink(raw: unknown): ResolvedLink {
  if (!isRecord(raw)) fail('resolved link', 'an object');
  return {
    page: num(raw.page, 'resolved.page'),
    y: optNum(raw.y, 'resolved.y'),
  };
}

/** The read statuses the library row can carry. */
const READ_STATUSES: readonly Document['read_status'][] = ['unread', 'reading', 'finished'];

/**
 * The library row the backend returns after a rename.
 *
 * Parsed rather than cast: the panel reads the title straight out of this to
 * show what the document is now called, and a payload that lost the title
 * would leave the panel showing the name the reader has just replaced.
 */
function parseDocument(raw: unknown): Document {
  if (!isRecord(raw)) fail('document', 'an object');
  const readStatus = str(raw.read_status, 'document.read_status');
  if (!READ_STATUSES.includes(readStatus as Document['read_status'])) {
    throw new Error(`readerTools: unknown read status "${readStatus}"`);
  }
  return {
    id: str(raw.id, 'document.id'),
    title: str(raw.title, 'document.title'),
    author: str(raw.author, 'document.author'),
    path: str(raw.path, 'document.path'),
    hash: str(raw.hash, 'document.hash'),
    pages: num(raw.pages, 'document.pages'),
    file_size: num(raw.file_size, 'document.file_size'),
    cover_path: raw.cover_path === null ? null : str(raw.cover_path, 'document.cover_path'),
    created_at: str(raw.created_at, 'document.created_at'),
    updated_at: str(raw.updated_at, 'document.updated_at'),
    last_read_at: raw.last_read_at === null ? null : str(raw.last_read_at, 'document.last_read_at'),
    progress: num(raw.progress, 'document.progress'),
    current_page: num(raw.current_page, 'document.current_page'),
    rating: num(raw.rating, 'document.rating'),
    read_status: readStatus as Document['read_status'],
    favorite: bool(raw.favorite, 'document.favorite'),
    subject: str(raw.subject, 'document.subject'),
    keywords: str(raw.keywords, 'document.keywords'),
    creator: str(raw.creator, 'document.creator'),
    producer: str(raw.producer, 'document.producer'),
  };
}

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

/**
 * Reads a document's properties (features 109–114).
 *
 * Refused in a browser build: the properties live in the PDF file, and there
 * is no file to read them from.
 */
export async function documentProperties(params: {
  documentId: string;
}): Promise<DocumentProperties> {
  const raw = await callOrFake(
    () => invoke('document_properties', { document_id: params.documentId }),
    () => browserRefusal('document_properties'),
  );
  return parseProperties(raw);
}

/**
 * Renames the document in the library (feature 110).
 *
 * The PDF on disk is not rewritten. The backend says so too, and the panel
 * repeats it.
 */
export async function documentUpdateMetadata(params: {
  documentId: string;
  metadata: UpdateMetadataParams;
}): Promise<Document> {
  const raw = await callOrFake(
    () =>
      invoke('document_update_metadata', {
        document_id: params.documentId,
        metadata: params.metadata,
      }),
    () => browserRefusal('document_update_metadata'),
  );
  return parseDocument(raw);
}

/**
 * Reads what the file says a reader may do with it (feature 114).
 */
export async function documentPermissions(params: { documentId: string }): Promise<Permissions> {
  const raw = await callOrFake(
    () => invoke('document_permissions', { document_id: params.documentId }),
    () => browserRefusal('document_permissions'),
  );
  return parsePermissions(raw);
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

/**
 * The link annotations on one page (feature 89).
 *
 * A page with no links is an empty list, not an error.
 */
export async function documentLinks(params: {
  documentId: string;
  page: number;
}): Promise<PageLink[]> {
  const raw = await callOrFake(
    () => invoke('document_links', { document_id: params.documentId, page: params.page }),
    () => browserRefusal('document_links'),
  );
  return arr(raw, 'links').map(parsePageLink);
}

/**
 * Resolves one internal link to the page it points at (feature 89).
 *
 * Rejects when the destination cannot be resolved, naming the link: a link
 * that silently does nothing is the failure a reader cannot detect.
 */
export async function documentResolveLink(params: {
  documentId: string;
  page: number;
  annotationId: string;
}): Promise<ResolvedLink> {
  const raw = await callOrFake(
    () =>
      invoke('document_resolve_link', {
        document_id: params.documentId,
        page: params.page,
        annotation_id: params.annotationId,
      }),
    () => browserRefusal('document_resolve_link'),
  );
  return parseResolvedLink(raw);
}

/**
 * Asks the backend whether a URI from a PDF may be opened (feature 90).
 *
 * The security gate. It refuses `javascript:`, `data:`, `file:`,
 * `vbscript:` and every other scheme that is not `http`, `https` or
 * `mailto`, and the rejection names the scheme so the reader can be told why
 * the link was not followed.
 */
export async function documentCheckExternalUri(params: { uri: string }): Promise<void> {
  await callOrFake(
    () => invoke('document_check_external_uri', { uri: params.uri }),
    () => browserRefusal('document_check_external_uri'),
  );
}

/**
 * Opens an external link, if the backend says it may be opened (feature 90).
 *
 * The check happens here rather than in the caller so that it cannot be
 * forgotten: the rejection is surfaced to the reader as the reason the link
 * was not followed.
 */
export async function openExternalLink(params: { uri: string }): Promise<void> {
  await documentCheckExternalUri({ uri: params.uri });
  if (isTauri()) {
    await openUrl(params.uri);
    return;
  }
  window.open(params.uri, '_blank', 'noopener,noreferrer');
}

// ---------------------------------------------------------------------------
// Fullscreen
// ---------------------------------------------------------------------------

/**
 * Enters or leaves fullscreen (feature 48).
 *
 * The desktop build asks the window; the browser build asks the document.
 * Both are the platform's own fullscreen, so the reader's own shortcuts keep
 * working.
 */
export async function setFullscreen(on: boolean): Promise<void> {
  if (isTauri()) {
    await getCurrentWindow().setFullscreen(on);
    return;
  }
  const root = document.documentElement;
  if (on) {
    if (typeof root.requestFullscreen === 'function') await root.requestFullscreen();
    return;
  }
  if (typeof document.exitFullscreen === 'function') await document.exitFullscreen();
}

// ---------------------------------------------------------------------------
// Printing
// ---------------------------------------------------------------------------

/** How the printed pages should be scaled. */
export type PrintFit = 'actual' | 'fit';

/** How the printed pages should be laid out on the sheet. */
export type PrintLayout = 'single' | 'booklet';

/** Everything the print menu decides. */
export interface PrintOptions {
  /** What the reader asked to print. */
  target: PrintTarget;
  /** The page on screen, for the current-page target. */
  currentPage: number;
  /** How many pages the document has. */
  totalPages: number;
  /** Whether the pages are scaled to the sheet or printed at their own size. */
  fit: PrintFit;
  /** Whether the pages are printed one per sheet or as a booklet. */
  layout: PrintLayout;
}

/** The attribute the print stylesheet keys off. */
const PRINT_ATTRIBUTE = 'data-print-include';

/** Marks the page elements the reader wants printed. */
function markPages(range: PageRange | null): void {
  const pages = document.querySelectorAll('[data-page-number]');
  pages.forEach((element) => {
    const number = Number(element.getAttribute('data-page-number'));
    const included =
      range !== null && Number.isFinite(number) && number >= range.first && number <= range.last;
    if (included) element.setAttribute(PRINT_ATTRIBUTE, 'true');
    else element.removeAttribute(PRINT_ATTRIBUTE);
  });
}

/** Removes everything the print pass added. */
function clearPrintMarks(): void {
  document.querySelectorAll(`[${PRINT_ATTRIBUTE}]`).forEach((element) => {
    element.removeAttribute(PRINT_ATTRIBUTE);
  });
  const root = document.documentElement;
  root.removeAttribute('data-print-fit');
  root.removeAttribute('data-print-layout');
  root.removeAttribute('data-printing');
}

/**
 * Prints the document, the current page, or a range (features 101–105).
 *
 * The browser owns printing: `window.print()` opens the platform's own print
 * dialog, and the stylesheet decides what lands on the sheet. This function
 * marks the pages that should be printed, hands the decision to the browser,
 * and takes the marks away again afterwards.
 */
export async function printDocument(options: PrintOptions): Promise<void> {
  const range = printRangeFor(options.target, options.currentPage, options.totalPages);

  markPages(range);
  const root = document.documentElement;
  root.setAttribute('data-printing', 'true');
  root.setAttribute('data-print-fit', options.fit);
  root.setAttribute('data-print-layout', options.layout);

  // The browser fires `afterprint` once the print preview is dismissed; the
  // marks must survive until then, or the printed sheet would carry every
  // page instead of the ones the reader chose.
  const cleanup = () => clearPrintMarks();
  window.addEventListener('afterprint', cleanup, { once: true });

  try {
    window.print();
  } catch (error) {
    clearPrintMarks();
    throw error;
  }
}

export type { LinkKind, PageRange, PrintTarget };

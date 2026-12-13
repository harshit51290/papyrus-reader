/**
 * Typed wrappers over the export command surface.
 *
 * Three rules hold across every function here, and each one exists because
 * the alternative produces a bug nobody can see:
 *
 * 1. **Object arguments only.** These cross the IPC boundary, where argument
 *    order is invisible. `{ source, range, output }` as three positionals is
 *    one reordering away from writing a file somewhere else.
 * 2. **Every response is `unknown` until parsed.** The Rust side sends a
 *    string for an error and a typed value for a success; a field-by-field
 *    parser with a named error per field keeps a malformed payload from
 *    reaching the reader as if it were real.
 * 3. **The browser path refuses, and says why.** `npm run dev` runs with no
 *    Rust core behind it, so there is nothing to merge, split or extract.
 *    A browser export that quietly produced an empty PDF, or an empty CSV,
 *    would look exactly like a successful export of a document with nothing
 *    in it — so the browser path refuses instead.
 *
 * The formats are closed sets on both sides of the boundary. The Rust core
 * accepts `csv`, `json` and `xfdf` exactly, so this module maps the
 * friendlier names a reader would pick onto those tokens rather than
 * forwarding a string the core would have to trust.
 */

import { invoke } from '@tauri-apps/api/core';

/** How a document's annotations can be exported. */
export type AnnotationExportFormat = 'csv' | 'json' | 'xfdf';

/** How a document's text can be exported. */
export type TextExportFormat = 'txt' | 'md';

/** How a PDF can be split into several documents. */
export type ExportSplitMode =
  | { kind: 'ranges'; parts: { name: string; range: string }[] }
  | { kind: 'bookmarks' }
  | { kind: 'size'; maxPages: number };

/** One document to merge into the output. */
export interface MergeInput {
  /** Where the PDF is. */
  path: string;
  /** The name it goes by in the merged table of contents. */
  title: string;
}

/** A font the document uses. */
export interface FontInfo {
  /** The font's base name, e.g. `Helvetica-Bold`. */
  name: string;
  /** The font's subtype, e.g. `Type1` or `TrueType`. */
  subtype: string;
  /** True when the font program is embedded in the file. */
  embedded: boolean;
  /** The size of the embedded font program in bytes, when there is one. */
  size: number | null;
}

/** A file carried inside a PDF. */
export interface EmbeddedFile {
  /** The name the document gives the file. */
  name: string;
  /** How many bytes were written. */
  size: number;
  /** Where it was written. */
  path: string;
}

/**
 * The token the Rust core asks for each annotation format.
 *
 * A mapping rather than a cast: the core accepts these three spellings and
 * nothing else, so the names a reader picks never reach the wire unchecked.
 *
 * The core's wire form is lower case — `csv`, `json`, `xfdf` — the same
 * convention every other closed set in the app uses. So the reader's name for
 * a format and the core's name for it are the same word, and the mapping
 * below is the *only* place the two vocabularies differ: `txt` and `md` are
 * the reader's names, `plain` and `markdown` are the core's.
 */
const ANNOTATION_FORMAT_TOKEN: Record<AnnotationExportFormat, 'csv' | 'json' | 'xfdf'> = {
  csv: 'csv',
  json: 'json',
  xfdf: 'xfdf',
};

/** The token the Rust core asks for each text format. */
const TEXT_FORMAT_TOKEN: Record<TextExportFormat, 'plain' | 'markdown'> = {
  txt: 'plain',
  md: 'markdown',
};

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
 * Split out so the browser decision is made in one place per wrapper rather
 * than re-derived nine times, where one copy drifting from another would
 * mean a command silently reaching for a bridge that is not there.
 */
async function callOrFake<T>(real: () => Promise<unknown>, fallback: () => Promise<T>): Promise<T> {
  if (!isTauri()) return fallback();
  return (await real()) as T;
}

/** The refusal a browser build gives, naming the command that was asked for. */
function browserRefusal(command: string): Promise<never> {
  return Promise.reject(
    new Error(`${command} needs the desktop app: exports run in the Rust core`),
  );
}

// ---------------------------------------------------------------------------
// Boundary parsing
// ---------------------------------------------------------------------------

function fail(field: string, expected: string): never {
  throw new Error(`export: ${field} must be ${expected}`);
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

function parseFontInfo(raw: unknown, field: string): FontInfo {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    name: str(raw.name, `${field}.name`),
    subtype: str(raw.subtype, `${field}.subtype`),
    embedded: bool(raw.embedded, `${field}.embedded`),
    size: optNum(raw.size, `${field}.size`),
  };
}

function parseEmbeddedFile(raw: unknown, field: string): EmbeddedFile {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    name: str(raw.name, `${field}.name`),
    size: num(raw.size, `${field}.size`),
    path: str(raw.path, `${field}.path`),
  };
}

/** Turns a split mode into the shape the Rust core reads. */
function splitModeToWire(mode: ExportSplitMode): Record<string, unknown> {
  switch (mode.kind) {
    case 'ranges':
      return {
        kind: 'ranges',
        parts: mode.parts.map((part) => ({ name: part.name, range: part.range })),
      };
    case 'bookmarks':
      return { kind: 'bookmarks' };
    case 'size':
      return { kind: 'size', max_pages: mode.maxPages };
    default: {
      const _exhaustive: never = mode;
      throw new Error(`export: unknown split mode ${String(_exhaustive)}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Merge and split
// ---------------------------------------------------------------------------

/**
 * Merges several PDFs into one document (feature 944).
 *
 * Returns the number of pages in the merged document.
 */
export async function mergePdfs(params: { inputs: MergeInput[]; output: string }): Promise<number> {
  const raw = await callOrFake(
    () => invoke('export_merge_pdfs', { inputs: params.inputs, output: params.output }),
    () => browserRefusal('export_merge_pdfs'),
  );
  return num(raw, 'merged pages');
}

/**
 * Splits a PDF into several documents (feature 945).
 *
 * Returns the path of every file written.
 */
export async function splitPdf(params: {
  source: string;
  mode: ExportSplitMode;
  outDir: string;
}): Promise<string[]> {
  const raw = await callOrFake(
    () =>
      invoke('export_split_pdf', {
        source: params.source,
        mode: splitModeToWire(params.mode),
        out_dir: params.outDir,
      }),
    () => browserRefusal('export_split_pdf'),
  );
  return arr(raw, 'split paths').map((p, i) => str(p, `split paths[${i}]`));
}

// ---------------------------------------------------------------------------
// Page and text extraction
// ---------------------------------------------------------------------------

/**
 * Writes a range of pages to a new PDF (feature 943).
 *
 * `range` is written as `first-last`, for example `10-20`.
 */
export async function extractPages(params: {
  source: string;
  range: string;
  output: string;
}): Promise<number> {
  const raw = await callOrFake(
    () =>
      invoke('export_extract_pages', {
        source: params.source,
        range: params.range,
        output: params.output,
      }),
    () => browserRefusal('export_extract_pages'),
  );
  return num(raw, 'extracted pages');
}

/**
 * Extracts the document's text (feature 949).
 */
export async function extractText(params: {
  source: string;
  format: TextExportFormat;
}): Promise<string> {
  const raw = await callOrFake(
    () =>
      invoke('export_extract_text', {
        source: params.source,
        format: TEXT_FORMAT_TOKEN[params.format],
      }),
    () => browserRefusal('export_extract_text'),
  );
  return str(raw, 'text');
}

// ---------------------------------------------------------------------------
// Fonts and embedded files
// ---------------------------------------------------------------------------

/** Lists the fonts the document uses (feature 948). */
export async function extractFonts(params: { source: string }): Promise<FontInfo[]> {
  const raw = await callOrFake(
    () => invoke('export_extract_fonts', { source: params.source }),
    () => browserRefusal('export_extract_fonts'),
  );
  return arr(raw, 'fonts').map((f, i) => parseFontInfo(f, `fonts[${i}]`));
}

/** Writes the files carried inside the PDF (feature 949). */
export async function extractEmbeddedFiles(params: {
  source: string;
  outDir: string;
}): Promise<EmbeddedFile[]> {
  const raw = await callOrFake(
    () =>
      invoke('export_extract_embedded_files', {
        source: params.source,
        out_dir: params.outDir,
      }),
    () => browserRefusal('export_extract_embedded_files'),
  );
  return arr(raw, 'embedded files').map((f, i) => parseEmbeddedFile(f, `embedded files[${i}]`));
}

// ---------------------------------------------------------------------------
// Annotation export
// ---------------------------------------------------------------------------

/** Exports a document's annotations as a string (feature 950). */
export async function exportAnnotationsAs(params: {
  documentId: string;
  format: AnnotationExportFormat;
}): Promise<string> {
  const raw = await callOrFake(
    () =>
      invoke('export_annotations_as', {
        document_id: params.documentId,
        format: ANNOTATION_FORMAT_TOKEN[params.format],
      }),
    () => browserRefusal('export_annotations_as'),
  );
  return str(raw, 'export');
}

/** Writes a document's annotations to a file (feature 950). */
export async function exportAnnotationsToFile(params: {
  documentId: string;
  format: AnnotationExportFormat;
  output: string;
}): Promise<void> {
  await callOrFake(
    () =>
      invoke('export_annotations_to_file', {
        document_id: params.documentId,
        format: ANNOTATION_FORMAT_TOKEN[params.format],
        output: params.output,
      }),
    () => browserRefusal('export_annotations_to_file'),
  );
}

// ---------------------------------------------------------------------------
// Images to PDF
// ---------------------------------------------------------------------------

/** Combines images into one PDF, one page per image (feature 963). */
export async function imagesToPdf(params: { images: string[]; output: string }): Promise<number> {
  const raw = await callOrFake(
    () => invoke('export_images_to_pdf', { images: params.images, output: params.output }),
    () => browserRefusal('export_images_to_pdf'),
  );
  return num(raw, 'pages');
}

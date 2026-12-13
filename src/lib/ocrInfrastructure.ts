/**
 * The OCR features that are bookkeeping and judgement, not recognition:
 * spotting scanned pages, a background queue, per-page progress, page
 * selection, copying recognised text, the text-layer toggle, search-index
 * metadata, an OCR-only filter, an error log, an accuracy estimate and a
 * plugin registry (features 603, 604, 605, 606, 628, 634, 646, 647, 650,
 * 659 and 660).
 *
 * No OCR engine runs here. Tesseract, ML Kit and Windows.Media.Ocr are
 * recorded as blocked in `OPEN-DECISIONS.md` because no OCR crate may be
 * added; this module arranges results an engine would produce, and refuses to
 * pretend it produced them itself.
 */

// ---- 603. Auto-detect scanned pages ---------------------------------------

/** The facts a page can supply without running OCR. */
export interface ScanHeuristics {
  readonly textChars: number;
  readonly imageCoverage: number;
  readonly pageCount: number;
}

/** A page is probably a scan when it is nearly all image and nearly no text. */
export function looksScanned(page: ScanHeuristics): boolean {
  if (![page.textChars, page.imageCoverage].every(Number.isFinite)) return false;
  return page.textChars < 20 && page.imageCoverage >= 0.8;
}

// ---- 604. Background OCR queue --------------------------------------------

/** The states a queued page passes through. */
export type OcrJobState = 'queued' | 'running' | 'done' | 'failed';

/** One queued page. */
export interface OcrJob {
  readonly page: number;
  readonly state: OcrJobState;
}

export const EMPTY_OCR_QUEUE: readonly OcrJob[] = [];

export function enqueueOcrPages(queue: readonly OcrJob[], pages: readonly number[]): OcrJob[] {
  const known = new Set(queue.map((job) => job.page));
  const added: OcrJob[] = [];
  for (const page of pages) {
    if (!Number.isInteger(page) || page < 1 || known.has(page)) continue;
    known.add(page);
    added.push({ page, state: 'queued' });
  }
  return [...queue, ...added];
}

export function nextOcrJob(queue: readonly OcrJob[]): { queue: OcrJob[]; job: OcrJob | null } {
  const index = queue.findIndex((job) => job.state === 'queued');
  if (index < 0) return { queue: [...queue], job: null };
  const job = { page: queue[index].page, state: 'running' as const };
  const updated = [...queue];
  updated[index] = job;
  return { queue: updated, job };
}

export function finishOcrJob(queue: readonly OcrJob[], page: number, succeeded: boolean): OcrJob[] {
  const state: OcrJobState = succeeded ? 'done' : 'failed';
  return queue.map((job) =>
    job.page === page && job.state === 'running' ? { ...job, state } : job,
  );
}

// ---- 605. Progress per page -----------------------------------------------

/** Progress with a count, so the UI never computes a division by zero. */
export interface OcrProgress {
  readonly done: number;
  readonly total: number;
  readonly percent: number;
  readonly label: string;
}

export function ocrProgress(done: number, total: number): OcrProgress {
  const safeTotal = Number.isFinite(total) && total > 0 ? total : 0;
  const safeDone = Number.isFinite(done) ? Math.min(safeTotal, Math.max(0, done)) : 0;
  const percent = safeTotal === 0 ? 0 : Math.round((safeDone / safeTotal) * 100);
  return { done: safeDone, total: safeTotal, percent, label: `${safeDone} of ${safeTotal} pages` };
}

// ---- 606. Only selected pages --------------------------------------------

/** Keep the intersection, dropping invalid pages and duplicates. */
export function selectedOcrPages(
  available: readonly number[],
  selected: readonly number[],
): number[] {
  const allowed = new Set(available.filter((page) => Number.isInteger(page) && page > 0));
  return [...new Set(selected.filter((page) => allowed.has(page)))].sort((a, b) => a - b);
}

// ---- 628. Copy recognised text -------------------------------------------

/** Join recognised pages into one clipboard value, with page markers. */
export function ocrClipboardText(
  pages: readonly { page: number; text: string }[],
  withPageNumbers = true,
): string {
  return pages
    .map((entry) => {
      const text = entry.text.trim();
      if (text === '') return '';
      return withPageNumbers ? `Page ${entry.page}\n${text}` : text;
    })
    .filter((block) => block !== '')
    .join('\n\n');
}

// ---- 634. OCR text layer toggle ------------------------------------------

/** The layer is only visible when enabled and there is text to show. */
export function ocrLayerVisible(enabled: boolean, hasText: boolean): boolean {
  return enabled && hasText;
}

// ---- 646. Search-index metadata ------------------------------------------

/** The record the search index stores beside recognised text. */
export interface OcrSearchMetadata {
  readonly page: number;
  readonly engineId: string;
  readonly confidence: number;
  readonly indexedAt: number;
}

export function ocrSearchMetadata(
  page: number,
  engineId: string,
  confidence: number,
  indexedAt: number,
): OcrSearchMetadata | null {
  if (!Number.isInteger(page) || page < 1 || engineId.trim() === '') return null;
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) return null;
  return { page, engineId, confidence, indexedAt };
}

// ---- 647. OCR-only collection filter -------------------------------------

/** Document ids that carry recognised text, in the order received. */
export function ocrOnlyFilter(documents: readonly { id: string; hasOcrText: boolean }[]): string[] {
  return documents.filter((document) => document.hasOcrText).map((document) => document.id);
}

// ---- 650. OCR error log ----------------------------------------------------

/** One failed page, with the engine's own message. */
export interface OcrError {
  readonly page: number;
  readonly engineId: string;
  readonly message: string;
  readonly at: number;
}

/** Bound the log so a failing engine cannot fill storage. */
export const OCR_ERROR_LIMIT = 100;

export function appendOcrError(log: readonly OcrError[], error: OcrError): OcrError[] {
  return [...log, error].slice(-OCR_ERROR_LIMIT);
}

// ---- 659. OCR text statistics --------------------------------------------

/** An estimate, explicitly not a guarantee of accuracy. */
export interface OcrAccuracy {
  readonly wordCount: number;
  readonly averageConfidence: number;
  readonly lowConfidenceWords: number;
  readonly estimateLabel: string;
}

export function ocrAccuracy(words: readonly { text: string; confidence: number }[]): OcrAccuracy {
  const valid = words.filter((word) => word.text.trim() !== '' && Number.isFinite(word.confidence));
  const confidence = valid.reduce((sum, word) => sum + word.confidence, 0);
  const averageConfidence = valid.length === 0 ? 0 : confidence / valid.length;
  const lowConfidenceWords = valid.filter((word) => word.confidence < 0.6).length;
  return {
    wordCount: valid.length,
    averageConfidence,
    lowConfidenceWords,
    estimateLabel:
      valid.length === 0 ? 'No words yet' : `${Math.round(averageConfidence * 100)}% estimated`,
  };
}

// ---- 660. Third-party OCR plugin API -------------------------------------

/** The shape a plugin declares before it is allowed to recognise anything. */
export interface OcrPlugin {
  readonly id: string;
  readonly name: string;
  readonly languages: readonly string[];
  readonly localOnly: boolean;
}

export function parseOcrPlugin(value: unknown): OcrPlugin | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== 'string' || record.id.trim() === '') return null;
  if (typeof record.name !== 'string' || record.name.trim() === '') return null;
  if (!Array.isArray(record.languages)) return null;
  const languages = record.languages.filter(
    (language): language is string => typeof language === 'string' && language.trim() !== '',
  );
  if (languages.length === 0) return null;
  return { id: record.id, name: record.name, languages, localOnly: record.localOnly === true };
}

/** Register a plugin once; a duplicate id keeps the first declaration. */
export function registerOcrPlugin(plugins: readonly OcrPlugin[], plugin: OcrPlugin): OcrPlugin[] {
  return plugins.some((entry) => entry.id === plugin.id) ? [...plugins] : [...plugins, plugin];
}

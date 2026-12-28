/**
 * PDF.js loader.
 *
 * The worker and the wasm binary are resolved lazily and cached. Importing
 * pdfjs-dist at module scope pulls in ~1MB of JS and the worker path, which the
 * browser-only preview does not need at all.
 *
 * Version note: pdfjs-dist v4 requires its worker to be an ES module, so the
 * worker is loaded via `?url` and pointed at with `GlobalWorkerOptions`.
 */

import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { TextContent } from 'pdfjs-dist/types/src/display/api';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { hasImageOperators, registerImageOperators } from '@/lib/pageImages';

let ready: Promise<typeof import('pdfjs-dist')> | null = null;

/** Loads PDF.js and configures its worker exactly once; retries after a failure. */
export async function getPdfJs(): Promise<typeof import('pdfjs-dist')> {
  if (!ready) {
    ready = (async () => {
      const pdfjs = await import('pdfjs-dist');
      pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;
      registerImageOperators(pdfjs.OPS as unknown as Record<string, number>);
      return pdfjs;
    })().catch((err) => {
      // Clear rejected promise so a transient failure does not poison the session.
      ready = null;
      throw err;
    });
  }
  return ready;
}

const imageCache = new WeakMap<PDFPageProxy, boolean>();
const textContentCache = new WeakMap<PDFPageProxy, Promise<TextContent>>();

let imageOverride: boolean | null = null;

export function setImageOverride(value: boolean | null): void {
  imageOverride = value;
}

/** Whether a page paints raster images (cached per page proxy). */
export async function pageHasImages(page: PDFPageProxy): Promise<boolean> {
  if (imageOverride !== null) return imageOverride;

  const cached = imageCache.get(page);
  if (cached !== undefined) return cached;

  let found = false;
  try {
    const list = await page.getOperatorList();
    found = hasImageOperators(list?.fnArray);
  } catch {
    // Assume images exist when operator list cannot be inspected so artwork is never inverted.
    found = true;
  }

  imageCache.set(page, found);
  return found;
}

/**
 * Fetches and caches a page's TextContent so text extraction and PdfTextLayer
 * do not trigger duplicate worker round-trips for the same page.
 */
export function getPageTextContent(page: PDFPageProxy): Promise<TextContent> {
  const existing = textContentCache.get(page);
  if (existing) return existing;
  const pending = page.getTextContent().catch((err) => {
    textContentCache.delete(page);
    throw err;
  });
  textContentCache.set(page, pending);
  return pending;
}

/** A file handed to PDF.js. */
export interface PdfSource {
  data: Uint8Array;
  url?: string;
  disableAutoFetch?: boolean;
}

export interface OpenDocumentHandle {
  promise: Promise<PDFDocumentProxy>;
  cancel: () => void;
}

/**
 * Opens a PDF from bytes with a cancellable loading task handle.
 * Hands PDF.js its own copy because `getDocument` transfers and detaches `data`.
 */
export function openDocumentTask(source: PdfSource): OpenDocumentHandle {
  let innerCancel: (() => void) | null = null;
  let cancelled = false;

  const promise = (async () => {
    const pdfjs = await getPdfJs();
    if (cancelled) {
      throw Object.assign(new Error('PDF loading cancelled'), { name: 'RenderingCancelledException' });
    }
    const data = source.data.slice();
    const task = pdfjs.getDocument({
      data,
      url: source.url,
      disableAutoFetch: source.disableAutoFetch ?? false,
      disableStream: !source.url,
      // Keep rendering robust offline when font/cmap assets are hosted beside the app if present.
      isEvalSupported: false,
    });
    innerCancel = () => {
      void task.destroy();
    };
    if (cancelled) {
      void task.destroy();
      throw Object.assign(new Error('PDF loading cancelled'), { name: 'RenderingCancelledException' });
    }
    return task.promise;
  })();

  return {
    promise,
    cancel: () => {
      cancelled = true;
      innerCancel?.();
    },
  };
}

/** Opens a PDF from bytes (convenience wrapper over {@link openDocumentTask}). */
export async function openDocument(source: PdfSource): Promise<PDFDocumentProxy> {
  return openDocumentTask(source).promise;
}

/** True when bytes look like a PDF, so we can reject a bad drag-and-drop early. */
export function looksLikePdf(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 1024);
  for (let i = 0; i + 4 <= limit; i++) {
    if (
      bytes[i] === 0x25 &&
      bytes[i + 1] === 0x50 &&
      bytes[i + 2] === 0x44 &&
      bytes[i + 3] === 0x46
    ) {
      return true;
    }
  }
  return false;
}

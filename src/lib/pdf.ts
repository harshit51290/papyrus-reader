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
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { hasImageOperators, registerImageOperators } from '@/lib/pageImages';

let ready: Promise<typeof import('pdfjs-dist')> | null = null;

/** Loads PDF.js and configures its worker exactly once. */
export async function getPdfJs(): Promise<typeof import('pdfjs-dist')> {
  if (!ready) {
    ready = (async () => {
      const pdfjs = await import('pdfjs-dist');
      pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;
      // Page tinting needs the image-painting operator ids (see `pageImages`).
      // Publishing them here keeps that module free of a static import, which
      // would defeat the lazy loading above.
      registerImageOperators(pdfjs.OPS as unknown as Record<string, number>);
      return pdfjs;
    })();
  }
  return ready;
}

/**
 * Whether a page paints raster images.
 *
 * Uses PDF.js's operator list, which is the only reliable signal: a page of
 * prose with a photograph on it has both, and only the operator list knows.
 *
 * Cached per page for the life of the document — the answer cannot change, and
 * `getOperatorList` is expensive enough on a long document to be worth keeping.
 */
const imageCache = new WeakMap<PDFPageProxy, boolean>();

/**
 * Test-only override for the image answer.
 *
 * The E2E fixtures are text-only, so without this the branch that *skips* the
 * tint could never run in a browser test — and a guard that is never exercised
   is decorative. Exported deliberately and obviously named so it cannot be
   mistaken for a feature.
 */
let imageOverride: boolean | null = null;

export function setImageOverride(value: boolean | null): void {
  imageOverride = value;
}

export async function pageHasImages(page: PDFPageProxy): Promise<boolean> {
  if (imageOverride !== null) return imageOverride;

  const cached = imageCache.get(page);
  if (cached !== undefined) return cached;

  let found = false;
  try {
    const list = await page.getOperatorList();
    found = hasImageOperators(list?.fnArray);
  } catch {
    // An operator list we cannot read means we cannot promise the artwork is
    // safe. Assuming "has images" keeps the page unfiltered, which is the
    // outcome a reader would rather see than a silently inverted illustration.
    found = true;
  }

  imageCache.set(page, found);
  return found;
}

/** A file handed to PDF.js. */
export interface PdfSource {
  /**
   * The file bytes. Treated as immutable and retained by the reader store: the
   * document may be opened more than once (React StrictMode re-runs effects in
   * development, and switching view mode remounts the viewer), so
   * `openDocument` copies before PDF.js detaches anything.
   */
  data: Uint8Array;
  /** Byte offset of `data` within the original file, for HTTP range loading. */
  url?: string;
  /**
   * Set when reading a file already resident in memory. PDF.js *transfers*
   * this buffer to its worker, which neuters the caller's copy — pass a copy
   * if you still need the bytes afterwards.
   */
  disableAutoFetch?: boolean;
}

/**
 * Opens a PDF from bytes.
 *
 * **Always hands PDF.js its own copy of the bytes.** `getDocument` *transfers*
 * the supplied ArrayBuffer to the worker, which detaches it — the caller's
 * `Uint8Array` is neutered the moment this returns. Copying is not optional
 * polish: React StrictMode runs effects twice in development, so the second run
 * would otherwise pass an already-detached buffer and fail with
 * "An ArrayBuffer is detached and could not be cloned". It also makes the
 * caller's `source` safe to reuse, which the reader store does.
 */
export async function openDocument(source: PdfSource): Promise<PDFDocumentProxy> {
  const pdfjs = await getPdfJs();

  // `.slice()` on a typed array produces a fresh ArrayBuffer, so the detached
  // copy PDF.js keeps is one it owns and the caller's bytes stay intact.
  const data = source.data.slice();

  const task = pdfjs.getDocument({
    data,
    url: source.url,
    disableAutoFetch: source.disableAutoFetch ?? false,
    // Keep the whole document in memory rather than streaming from disk;
    // the file was already read wholesale to hash it on import.
    disableStream: true,
  });

  return task.promise;
}

/** True when bytes look like a PDF, so we can reject a bad drag-and-drop early. */
export function looksLikePdf(bytes: Uint8Array): boolean {
  // The header may legally be preceded by junk; scan a short window.
  const limit = Math.min(bytes.length, 1024);
  for (let i = 0; i + 4 < limit; i++) {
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

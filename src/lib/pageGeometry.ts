import type { PDFDocumentProxy } from 'pdfjs-dist';

/**
 * Page geometry, measured once per document.
 *
 * A page's size in PDF units is fixed; only its *rendered* size changes with
 * zoom. `PageViewport` scales linearly, so one measurement at scale 1 serves
 * every zoom level and both the reader and the thumbnail rail. Measuring per
 * zoom — which is what an earlier version did — re-walked the whole document on
 * every zoom step, and a 583-page book is 583 `getPage` calls each time.
 *
 * `/Rotate` is already folded in by `getViewport`, so a landscape page reports
 * landscape here. No consumer should need to ask which way round it is.
 */

export interface PageSize {
  /** Width in PDF units at scale 1. */
  width: number;
  /** Height in PDF units at scale 1. */
  height: number;
}

/**
 * A4 portrait at 72 dpi, the size assumed for a page that will not parse.
 *
 * A guess, but an *honest* one: it is a real paper size rather than a magic
 * number, so an unreadable page leaves a plausible hole instead of shifting
 * every offset after it by an arbitrary amount.
 */
export const FALLBACK_PAGE_SIZE: PageSize = { width: 595, height: 842 };

/** Pages measured per chunk, yielding to the event loop between them. */
const MEASURE_BATCH = 20;

/**
 * Measures every page at scale 1, reporting progress as it goes.
 *
 * Chunked rather than `Promise.all` over all pages: a 500-page document would
 * otherwise issue 500 concurrent page loads. `onProgress` lets the caller paint a
 * partial layout instead of a blank pane while the tail is still measuring.
 *
 * `isCancelled` lets the caller bail out when the document is closed mid-pass;
 * every page still gets a slot, so offsets after a failure stay correct.
 */
export async function measurePageSizes(
  doc: PDFDocumentProxy,
  onProgress?: (sizes: PageSize[]) => void,
  isCancelled?: () => boolean,
): Promise<PageSize[]> {
  const sizes: PageSize[] = [];

  for (let start = 1; start <= doc.numPages; start += MEASURE_BATCH) {
    if (isCancelled?.()) return sizes;

    const end = Math.min(start + MEASURE_BATCH - 1, doc.numPages);
    for (let p = start; p <= end; p++) {
      sizes.push(await measureOne(doc, p));
    }

    if (isCancelled?.()) return sizes;
    onProgress?.(sizes.slice());
    // Yield so the partial layout paints instead of freezing the UI.
    await new Promise((r) => setTimeout(r, 0));
  }

  return sizes;
}

async function measureOne(doc: PDFDocumentProxy, pageNumber: number): Promise<PageSize> {
  try {
    const page = await doc.getPage(pageNumber);
    const { width, height } = page.getViewport({ scale: 1 });
    // A PDF can declare a zero-sized MediaBox; treat that as unreadable rather
    // than dividing by zero somewhere downstream.
    if (!(width > 0) || !(height > 0)) return FALLBACK_PAGE_SIZE;
    page.cleanup();
    return { width, height };
  } catch {
    return FALLBACK_PAGE_SIZE;
  }
}

/** Rendered size of a page at `scale`, in CSS px. */
export function scaledSize(size: PageSize, scale: number): PageSize {
  return { width: size.width * scale, height: size.height * scale };
}

/**
 * The uniform scale that fits a page into `targetWidth` px.
 *
 * Every thumbnail in a rail is the same width regardless of the page's aspect
 * ratio, which is what makes the rail readable — a landscape page becomes a
 * short wide strip, a portrait page a tall one, and both stay aligned to a
 * common left edge.
 */
export function scaleForWidth(size: PageSize, targetWidth: number): number {
  if (!(size.width > 0) || targetWidth <= 0) return 1;
  return targetWidth / size.width;
}

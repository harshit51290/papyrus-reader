import { useEffect, useMemo, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { getCurrentDocument } from '@/lib/pdfDocumentRegistry';
import { pageForFraction, pageForSliderPosition } from '@/lib/navigation';
import type { PageTint } from '@/lib/pageTint';
import { PageThumbnail } from '@/components/PageThumbnail';

/**
 * The page scrubber (features 23, 24, 27).
 *
 * A slider whose value *is* the page, so that dragging it moves through the
 * document and a reader who cannot see the page numbers can still find their
 * way. The preview on hover (feature 27) is the other half of that: the
 * reader sees the page under the pointer before they let go, rather than
 * discovering afterwards that they dragged to the wrong end of the book.
 */
export interface PageScrubberProps {
  /** The page on screen, 1-based. */
  page: number;
  /** Pages in the document. */
  pageCount: number;
  /** Called with the page to go to. */
  onNavigate: (page: number) => void;
  /**
   * The open document, for the preview.
   *
   * Optional: the published document is used when this is absent, so the
   * scrubber works wherever it is mounted without the document being threaded
   * through the reader surface for one thumbnail.
   */
  document?: PDFDocumentProxy | null;
  /** The reader's rotation, so the preview matches what they are looking at. */
  rotation?: number;
  /** The page tint, so the preview matches the reading surface. */
  tint?: PageTint;
  /** How wide the preview is, in CSS px. */
  previewWidth?: number;
}

/**
 * The slider, with the preview.
 */
export function PageScrubber({
  page,
  pageCount,
  onNavigate,
  document: openDocument,
  rotation = 0,
  tint = 'none',
  previewWidth = 132,
}: PageScrubberProps) {
  /** The page under the pointer, or null when the pointer is elsewhere. */
  const [hoverPage, setHoverPage] = useState<number | null>(null);

  const count = Math.max(1, pageCount);
  const current = pageForSliderPosition(page, count);

  /**
   * The page under the pointer.
   *
   * The pointer's position along the track is a fraction, and the fraction is
   * spread evenly over the document — so the middle of the track is the middle
   * of the book rather than page two of a hundred.
   */
  const onPointerMove = (event: React.PointerEvent<HTMLInputElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0) return;
    setHoverPage(pageForFraction((event.clientX - box.left) / box.width, count));
  };

  return (
    <div className="reader-scrubber relative flex items-center gap-2">
      <label className="sr-only" htmlFor="page-scrubber">
        Scrub through the document
      </label>
      <input
        id="page-scrubber"
        type="range"
        min={1}
        max={count}
        value={current}
        onChange={(event) => onNavigate(pageForSliderPosition(Number(event.target.value), count))}
        onPointerMove={onPointerMove}
        onPointerLeave={() => setHoverPage(null)}
        onBlur={() => setHoverPage(null)}
        aria-valuetext={`Page ${current} of ${count}`}
        className="reader-scrubber-range w-full"
      />

      {hoverPage !== null && (
        <div
          className="reader-scrubber-preview pointer-events-none absolute bottom-full left-1/2 z-20 mb-2 -translate-x-1/2 rounded-md border border-border bg-elevated p-1 shadow-lg"
          data-testid="scrubber-preview"
        >
          <PagePreview
            page={hoverPage}
            document={openDocument}
            rotation={rotation}
            tint={tint}
            width={previewWidth}
          />
        </div>
      )}
    </div>
  );
}

/**
 * The page under the pointer, rendered small.
 *
 * The page number is always shown, even when the page itself cannot be
 * rendered: a preview that says "page 240" is still a preview, and a reader
 * whose document has no thumbnail yet should not be left with nothing.
 *
 * Exported because the scroll view needs the same preview for the page
 * thumbnail on hover over the scrollbar (feature 154), and a preview that
 * exists twice is a preview that will disagree.
 */
export function PagePreview({
  page,
  document: openDocument,
  rotation,
  tint,
  width,
}: {
  page: number;
  document?: PDFDocumentProxy | null;
  rotation: number;
  tint: PageTint;
  width: number;
}) {
  const [proxy, setProxy] = useState<PDFPageProxy | null>(null);

  useEffect(() => {
    const doc = openDocument ?? getCurrentDocument();
    if (!doc) return;
    let cancelled = false;
    void doc
      .getPage(page)
      .then((found) => {
        if (!cancelled) setProxy(found);
      })
      .catch(() => {
        // A page that will not load is a page with no preview. The number is
        // still worth showing.
      });
    return () => {
      cancelled = true;
    };
  }, [page, openDocument]);

  /**
   * The scale that fits the page into the preview's width.
   *
   * Every thumbnail is the same width whatever the page's shape, so a
   * landscape page is a short wide strip and a portrait page a tall one.
   */
  const scale = useMemo(() => {
    if (!proxy) return 0;
    try {
      const viewport = proxy.getViewport({ scale: 1, rotation });
      return viewport.width > 0 ? width / viewport.width : 0;
    } catch {
      return 0;
    }
  }, [proxy, rotation, width]);

  return (
    <div>
      {proxy && scale > 0 ? (
        <PageThumbnail
          page={proxy}
          scale={scale}
          width={width}
          rotation={rotation}
          tint={tint}
          pageNumber={page}
        />
      ) : (
        <div
          className="flex items-center justify-center bg-muted text-xs text-muted-foreground"
          style={{ width, height: Math.round(width * 1.414) }}
        >
          Page {page}
        </div>
      )}
      <p className="mt-1 text-center text-[10px] tabular-nums text-muted-foreground">Page {page}</p>
    </div>
  );
}

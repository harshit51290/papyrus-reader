import { useEffect, useState } from 'react';
import type { PDFPageProxy } from 'pdfjs-dist';
import type { PageViewport } from 'pdfjs-dist/types/src/display/display_utils';
import { PdfPageCanvas } from '@/components/PdfPageCanvas';
import { TINT_CLASS, type PageTint } from '@/lib/pageTint';

export interface PageThumbnailProps {
  page: PDFPageProxy;
  /**
   * Render scale, from `scaleForWidth` against the document's measured size.
   *
   * Passed in rather than derived here so every thumbnail in the rail is
   * guaranteed to agree with the height the rail reserved for it.
   */
  scale: number;
  /** Rendered image width in CSS px. */
  width: number;
  /** Rotation folded into both the scale and the viewport (features 20–22). */
  rotation: number;
  /** Matches the reading surface (features 885, 160). */
  tint?: PageTint;
  pageNumber: number;
}

/**
 * One page rendered small, for the thumbnail rail.
 *
 * Canvas only — no text layer. At 148px wide the selectable text would be
 * invisible, would cost a `getTextContent` plus a layout pass per thumbnail, and
 * would be a liability rather than a feature. The rail is for navigating; the
 * reading surface is for reading.
 */
export function PageThumbnail({
  page,
  scale,
  width,
  rotation,
  tint = 'none',
  pageNumber,
}: PageThumbnailProps) {
  const [viewport, setViewport] = useState<PageViewport | null>(null);

  useEffect(() => {
    try {
      setViewport(page.getViewport({ scale, rotation }));
    } catch {
      setViewport(null);
    }
  }, [page, scale, rotation]);

  if (!viewport) {
    // Reserve something plausible so the rail does not reflow as thumbnails
    // arrive; the rail's own layout already reserves the exact slot.
    return <div className="w-full bg-white/60" style={{ height: Math.round(width * 1.414) }} />;
  }

  return (
    <div
      className={`overflow-hidden rounded-sm bg-white shadow-sm ring-1 ring-black/5 ${TINT_CLASS[tint]}`}
      style={{ width, height: viewport.height }}
    >
      <PdfPageCanvas page={page} viewport={viewport} rotation={rotation} pageNumber={pageNumber} />
    </div>
  );
}

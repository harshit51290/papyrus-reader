import { memo, useMemo } from 'react';
import type { PDFPageProxy } from 'pdfjs-dist';
import { PdfPageCanvas } from '@/components/PdfPageCanvas';
import { TINT_CLASS, type PageTint } from '@/lib/pageTint';

export interface PageThumbnailProps {
  page: PDFPageProxy;
  scale: number;
  width: number;
  rotation: number;
  tint?: PageTint;
  pageNumber: number;
}

/** Memoized thumbnail canvas with instant synchronous viewport computation. */
export const PageThumbnail = memo(function PageThumbnail({
  page,
  scale,
  width,
  rotation,
  tint = 'none',
  pageNumber,
}: PageThumbnailProps) {
  const viewport = useMemo(() => {
    try {
      const totalRotation = (((page.rotate || 0) + rotation) % 360 + 360) % 360;
      return page.getViewport({ scale, rotation: totalRotation });
    } catch {
      return null;
    }
  }, [page, scale, rotation]);

  if (!viewport) {
    return <div className="w-full bg-white/60" style={{ height: Math.round(width * 1.414) }} />;
  }

  return (
    <div
      className={`overflow-hidden rounded-sm bg-white shadow-sm ring-1 ring-black/5 ${TINT_CLASS[tint]}`}
      style={{ width, height: viewport.height }}
    >
      <PdfPageCanvas
        page={page}
        viewport={viewport}
        rotation={rotation}
        pageNumber={pageNumber}
        reportTiming={false}
      />
    </div>
  );
});

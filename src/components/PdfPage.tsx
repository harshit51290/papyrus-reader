import { memo, useEffect, useMemo, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { PageViewport } from 'pdfjs-dist/types/src/display/display_utils';
import { PdfPageCanvas } from '@/components/PdfPageCanvas';
import { PdfTextLayer } from '@/components/PdfTextLayer';
import { AnnotationLayer } from '@/components/AnnotationLayer';
import { pageHasImages } from '@/lib/pdf';
import { PAGE_ATTRIBUTE } from '@/lib/selection';
import type { CharSpan } from '@/lib/narration';
import type { MarkedItem, ParagraphBoundary, TextMap } from '@/lib/textMap';
import { normalizeRotation } from '@/lib/rotation';
import { TINT_CLASS, type PageTint } from '@/lib/pageTint';
import { pageShadowClass } from '@/lib/appearance';
import { useAppearance } from '@/store/appearance';
import type { Annotation } from '@/lib/annotations';

export type { PageTint };

export interface PdfPageProps {
  document: PDFDocumentProxy;
  pageNumber: number;
  zoom: number;
  tint?: PageTint;
  rotation?: number;
  annotations?: Annotation[];
  selectedAnnotationId?: string | null;
  highlight?: MarkedItem[];
  wordHighlight?: MarkedItem | null;
  focusParagraph?: CharSpan | null;
  onParagraphs?: (boundaries: ParagraphBoundary[]) => void;
  onTextMap?: (map: TextMap) => void;
  placeholderHeight?: number;
  className?: string;
}

const EMPTY_ANNOTATIONS: Annotation[] = [];
const EMPTY_HIGHLIGHTS: MarkedItem[] = [];

/**
 * Memoized single PDF page: canvas, annotation layer, and text layer sharing
 * one memoized `PageViewport`.
 *
 * Skips `getOperatorList()` completely when `tint === 'none'`.
 */
export const PdfPage = memo(function PdfPage({
  document: doc,
  pageNumber,
  zoom,
  tint = 'none',
  rotation = 0,
  annotations = EMPTY_ANNOTATIONS,
  selectedAnnotationId = null,
  highlight = EMPTY_HIGHLIGHTS,
  wordHighlight = null,
  focusParagraph = null,
  onParagraphs,
  onTextMap,
  placeholderHeight,
  className = '',
}: PdfPageProps) {
  const [page, setPage] = useState<PDFPageProxy | null>(null);
  const [hasImages, setHasImages] = useState<boolean | undefined>(undefined);
  const pageShadow = useAppearance((state) => state.pageShadow);

  useEffect(() => {
    let cancelled = false;
    setPage(null);

    void doc
      .getPage(pageNumber)
      .then((p) => {
        if (!cancelled) setPage(p);
      })
      .catch(() => {
        if (!cancelled) setPage(null);
      });

    return () => {
      cancelled = true;
    };
  }, [doc, pageNumber]);

  // Only inspect operator lists when a tint is actually enabled.
  useEffect(() => {
    if (!page || tint === 'none') {
      setHasImages(undefined);
      return;
    }
    let cancelled = false;
    void pageHasImages(page).then((found) => {
      if (!cancelled) setHasImages(found);
    });
    return () => {
      cancelled = true;
    };
  }, [page, tint]);

  const turn = normalizeRotation(rotation);
  const viewport: PageViewport | null = useMemo(() => {
    if (!page) return null;
    const totalRotation = normalizeRotation((page.rotate || 0) + turn);
    return page.getViewport({ scale: zoom, rotation: totalRotation });
  }, [page, zoom, turn]);

  const pageAttr = {
    [PAGE_ATTRIBUTE]: pageNumber,
    'data-page-rotation': turn,
  } as React.HTMLAttributes<HTMLDivElement>;

  const tintClass = tint !== 'none' && hasImages === false ? TINT_CLASS[tint] : '';
  const shadowClass = pageShadowClass(pageShadow);

  if (!page || !viewport) {
    return (
      <div
        className={`${className.replace(/\bbg-white\b/g, 'bg-surface')} ${tintClass} ${shadowClass}`}
        {...pageAttr}
        aria-hidden
        style={{ width: '100%', height: placeholderHeight ?? 900 }}
      />
    );
  }

  return (
    <div
      className={`${className} ${tintClass} ${shadowClass}`}
      {...pageAttr}
      role="group"
      aria-label={`Page ${pageNumber}`}
      style={{ width: viewport.width, height: viewport.height }}
    >
      <PdfPageCanvas page={page} viewport={viewport} rotation={turn} pageNumber={pageNumber} />
      <AnnotationLayer
        annotations={annotations}
        rotation={turn}
        selectedId={selectedAnnotationId}
      />
      <PdfTextLayer
        page={page}
        viewport={viewport}
        scaleFactor={viewport.scale}
        highlight={highlight}
        wordHighlight={wordHighlight}
        focusParagraph={focusParagraph}
        onParagraphs={onParagraphs}
        onTextMap={onTextMap}
      />
    </div>
  );
});

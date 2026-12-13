import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  computeLayout,
  offsetForPage,
  pageAtScrollTop,
  scrollProgress,
  visibleRange,
  GAP_PX,
  type PageLayout,
} from '@/lib/pageLayout';
import { scaledSize, type PageSize } from '@/lib/pageGeometry';
import { effectiveRotation, normalizeRotation, rotatedSize } from '@/lib/rotation';
import type { PageTint } from '@/lib/pageTint';
import type { Annotation } from '@/lib/annotations';
import type { CharSpan } from '@/lib/narration';
import type { MarkedItem, ParagraphBoundary, TextMap } from '@/lib/textMap';
import { PdfPage } from '@/components/PdfPage';

/**
 * Shared empty list, so a page with no annotations gets a stable prop value.
 *
 * A fresh `[]` per render would give every page a new reference each time, and
 * `PdfPage` is not memoised — this is not a correctness fix, just one fewer
 * allocation per page per scroll frame in a view that renders many pages.
 */
const EMPTY_ANNOTATIONS: Annotation[] = [];
const EMPTY_HIGHLIGHTS: MarkedItem[] = [];

export interface PdfScrollViewProps {
  document: PDFDocumentProxy;
  /**
   * Page sizes at scale 1, measured once by the viewer.
   *
   * Layout is then pure arithmetic — `height × zoom` — so a zoom change costs
   * no `getPage` calls at all. This view used to re-walk the whole document on
   * every zoom step.
   */
  sizes: PageSize[];
  zoom: number;
  /** Extra rotation on top of each page's own `/Rotate` (features 20–22). */
  rotation?: number;
  /** Stand landscape pages upright regardless of the reader's angle (22). */
  autoRotate?: boolean;
  /** Page recolouring (features 885, 160); applied to every page alike. */
  tint?: PageTint;
  /**
   * Annotations to paint, looked up by page (features 451–455).
   *
   * A lookup rather than a list of props so a page only ever receives the marks
   * that belong to it — and so continuous scroll, which virtualises, hands each
   * page its own without the caller rebuilding the tree to do it.
   */
  annotationsByPage?: Map<number, Annotation[]>;
  /**
   * The runs to paint as the sentence being read aloud, looked up by page
   * (feature 296).
   *
   * A lookup rather than a list of props, for the same reason the annotations
   * are: continuous scroll virtualises, so a page must receive only its own.
   */
  highlightsByPage?: Map<number, MarkedItem[]>;
  /** The word being spoken, looked up by page (features 297, 298). */
  wordHighlightsByPage?: Map<number, MarkedItem | null>;
  /** The paragraph to leave undimmed, looked up by page (feature 144). */
  focusParagraphByPage?: Map<number, CharSpan | null>;
  /** A page's paragraph boundaries, as they are measured (features 145, 146). */
  onParagraphs?: (page: number, boundaries: ParagraphBoundary[]) => void;
  /** A page's map, once its text layer has built it. */
  onTextMap?: (page: number, map: TextMap) => void;
  /** Id of the annotation the reader has targeted, drawn with an outline. */
  selectedAnnotationId?: string | null;
  /** Page to scroll into view when it changes (1-based). */
  page: number;
  /** Notified as the reader scrolls, with the page now in view (1-based). */
  onPageVisible?: (page: number) => void;
  /**
   * Feature 36: the gap between pages, in CSS px.
   *
   * Defaults to {@link GAP_PX}; the reader's margin choice flows in here.
   */
  pageGapPx?: number;
}

/**
 * Continuous vertical scroll over a whole document (feature 7).
 *
 * Pages are virtualised: only those near the viewport are rendered, positioned
 * absolutely inside a spacer of the full document height. That height is known
 * up front from each page's measured size, so the scrollbar is truthful and
 * page 400 is reachable without ever rendering pages 1–399.
 */
export function PdfScrollView({
  document: doc,
  sizes,
  zoom,
  rotation = 0,
  autoRotate = false,
  tint = 'none',
  annotationsByPage,
  selectedAnnotationId,
  highlightsByPage,
  wordHighlightsByPage,
  focusParagraphByPage,
  onParagraphs,
  onTextMap,
  page,
  onPageVisible,
  pageGapPx,
}: PdfScrollViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  /**
   * The scroller's own height. Held as state because the visible range depends
   * on it, and reading it straight off the DOM node would mean the range never
   * recomputed on a resize.
   */
  const [viewportHeight, setViewportHeight] = useState(0);
  /** 0–1 position in the document, driving the thin progress bar (132). */
  const [progress, setProgress] = useState(0);

  // `PageViewport` scales linearly, so the rendered height of a page measured at
  // scale 1 is simply that height times the zoom. Rotation then swaps the axes,
  // and with auto-rotate on it swaps them *per page* — a landscape page in a
  // portrait book occupies a different slot height from its neighbours.
  const turnFor = useCallback(
    (size: PageSize) => effectiveRotation(size, normalizeRotation(rotation), autoRotate),
    [rotation, autoRotate],
  );

  const layout: PageLayout = useMemo(
    // Feature 36: the reader's margin choice sets the page gap; absent, the
    // historical default applies.
    () =>
      computeLayout(
        sizes.map((s) => rotatedSize(scaledSize(s, zoom), turnFor(s)).height),
        pageGapPx ?? GAP_PX,
      ),
    [sizes, zoom, turnFor, pageGapPx],
  );

  const range = useMemo(
    () => visibleRange(layout, scrollTop, viewportHeight),
    [layout, scrollTop, viewportHeight],
  );

  // Track the container size: the viewport height decides the visible range.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const measure = () => setViewportHeight(el.clientHeight);
    measure();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Recompute on scroll, coalesced to one update per animation frame so a fast
  // trackpad flick does not queue a render per event.
  const frameRef = useRef<number | null>(null);
  const onScroll = useCallback(() => {
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      const el = containerRef.current;
      if (!el) return;

      setScrollTop(el.scrollTop);
      setProgress(scrollProgress(layout, el.scrollTop));
      if (onPageVisible) onPageVisible(pageAtScrollTop(layout, el.scrollTop) + 1);
    });
  }, [layout, onPageVisible]);

  useEffect(
    () => () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    },
    [],
  );

  // Scroll to the requested page when it changes from outside (TOC, page
  // field, search chip). Guarded so ordinary scrolling does not fight it.
  const lastScrolledTo = useRef(page);
  useEffect(() => {
    const el = containerRef.current;
    if (!el || layout.offsets.length === 0) return;
    if (lastScrolledTo.current === page) return;
    lastScrolledTo.current = page;

    el.scrollTo({ top: offsetForPage(layout, page - 1), behavior: 'auto' });
    setScrollTop(el.scrollTop);
  }, [page, layout]);

  // A zoom changes the layout, which changes *which page is under the viewport*
  // even though nothing scrolled. Without this the page counter keeps whatever
  // it read before the zoom: zoom in and the same pixel offset lands on an
  // earlier page, so the counter drifts from the page actually on screen — and
  // a citation drawn from the counter then names the wrong page.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || layout.offsets.length === 0) return;

    const visible = pageAtScrollTop(layout, el.scrollTop) + 1;
    // Claim the position before reporting it: the `page` effect above would
    // otherwise treat the incoming value as a navigation request and jump the
    // reader to this page's top, when they are already looking at it.
    lastScrolledTo.current = visible;
    onPageVisible?.(visible);
  }, [layout, onPageVisible]);

  const pages = useMemo(() => {
    const out: React.ReactElement[] = [];
    for (let i = range.start; i < range.end; i++) {
      const pageNumber = i + 1;
      out.push(
        <div
          key={pageNumber}
          className="absolute left-0 right-0 flex justify-center"
          style={{ top: layout.offsets[i], height: layout.heights[i] }}
        >
          <PdfPage
            document={doc}
            pageNumber={pageNumber}
            zoom={zoom}
            // Per page, so auto-rotation can stand a landscape page upright
            // without standing the whole document up.
            rotation={sizes[i] ? turnFor(sizes[i]) : rotation}
            tint={tint}
            annotations={annotationsByPage?.get(pageNumber) ?? EMPTY_ANNOTATIONS}
            selectedAnnotationId={selectedAnnotationId}
            highlight={highlightsByPage?.get(pageNumber) ?? EMPTY_HIGHLIGHTS}
            wordHighlight={wordHighlightsByPage?.get(pageNumber) ?? null}
            focusParagraph={focusParagraphByPage?.get(pageNumber) ?? null}
            onParagraphs={(boundaries) => onParagraphs?.(pageNumber, boundaries)}
            onTextMap={(map) => onTextMap?.(pageNumber, map)}
            placeholderHeight={layout.heights[i]}
            className="relative overflow-hidden rounded-sm bg-white shadow-lg"
          />
        </div>,
      );
    }
    return out;
  }, [
    doc,
    zoom,
    layout,
    range,
    rotation,
    turnFor,
    sizes,
    tint,
    annotationsByPage,
    selectedAnnotationId,
    highlightsByPage,
    wordHighlightsByPage,
    focusParagraphByPage,
    onParagraphs,
    onTextMap,
  ]);

  return (
    <div className="relative h-full">
      <div
        ref={containerRef}
        onScroll={onScroll}
        className="scrollbar-slim h-full overflow-y-auto overflow-x-hidden bg-muted/30"
      >
        {/* The spacer gives the scrollbar the full document height. */}
        <div className="relative w-full" style={{ height: layout.totalHeight }}>
          {pages}
        </div>
      </div>

      {/* Feature 132: thin reading-progress bar. */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-transparent"
        role="progressbar"
        aria-label="Reading progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(progress * 100)}
      >
        <div
          className="h-full bg-accent transition-[width] duration-150"
          style={{ width: `${progress * 100}%` }}
        />
      </div>
    </div>
  );
}

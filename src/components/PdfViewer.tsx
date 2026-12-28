import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  describePdfOpenError,
  getPageTextContent,
  isPlausiblePageCount,
  MAX_PLAUSIBLE_PAGE_COUNT,
  openDocument,
  openDocumentTask,
  PdfOpenError,
  type PdfSource,
} from '@/lib/pdf';
import { setCurrentDocument } from '@/lib/pdfDocumentRegistry';
import { PdfViewerLoadError, PdfViewerLoadingFallback } from './PdfViewerFallback';
import { textContentToPlainText } from '@/lib/pdfText';
import { measurePageSizes, type PageSize } from '@/lib/pageGeometry';
import { zoomForFit, type FitMode } from '@/lib/fitModes';
import { effectiveRotation, rotatedSize } from '@/lib/rotation';
import { SPREAD_GUTTER_PX } from '@/lib/spread';
import { isSpread, hasSideRails, type LayoutMode } from '@/store/reader';
import type { PageTint } from '@/lib/pageTint';
import type { Annotation } from '@/lib/annotations';
import type { CharSpan } from '@/lib/narration';
import type { MarkedItem, ParagraphBoundary, TextMap } from '@/lib/textMap';
import { PdfPage } from '@/components/PdfPage';
import { PdfScrollView } from '@/components/PdfScrollView';
import { SpreadSurface } from '@/components/SpreadSurface';

/** The empty mark list, so a page with no highlight is not given a new array. */
const EMPTY_HIGHLIGHTS: MarkedItem[] = [];
import { ThumbnailRail } from '@/components/ThumbnailRail';
import { OverviewGrid } from '@/components/OverviewGrid';
import { ScrollMinimap } from '@/components/ScrollMinimap';

export interface ViewerProps {
  source: PdfSource;
  /** Page to show, 1-based. */
  page: number;
  zoom: number;
  /**
   * Which strategy to render with, and its modifiers.
   *
   * One prop rather than a strategy plus a spread flag plus a direction flag:
   * the illegal combinations were only ever representable because those were
   * separate, and every consumer had to decide what to do with the rest.
   */
  layout?: LayoutMode;
  /** Extra rotation on top of each page's own `/Rotate` (features 20–22). */
  rotation?: number;
  /** Stand landscape pages upright whatever the reader's angle (22). */
  autoRotate?: boolean;
  /** Fit-width (15) or fit-page (16); `none` uses the reader's own scale. */
  fitMode?: FitMode;
  /** Whether the thumbnail rail is shown (features 25–26). */
  thumbnailsOpen?: boolean;
  minimapOpen?: boolean;
  thumbnailWidth?: number;
  /**
   * Page recolouring (features 885, 160). `auto` follows the theme; the rest
   * are explicit reader choices. The rail gets the same tint as the reading
   * surface, or a rotated page would be inverted in the rail and not on screen.
   */
  tint?: PageTint;
  /**
   * Annotations to paint, looked up by page (features 451–455).
   *
   * Held by the reader surface, not fetched here: the viewer owns the document,
   * and the surface owns what the reader has done to it. Passing the map down
   * means one fetch, one source of truth, and the same marks on the page and in
   * the spread without a second lookup path.
   */
  annotationsByPage?: Map<number, Annotation[]>;
  /**
   * Annotation counts keyed by page, for the rail's markers (feature 149).
   *
   * Separate from `annotationsByPage` because the rail needs a *count* for every
   * page in the book while `annotationsByPage` only holds the pages that have
   * marks. Handing the rail the full map would make it count a list that grows
   * with the document on every scroll of the rail.
   */
  annotationCountsByPage?: Map<number, number>;
  /** Bookmark counts keyed by page, for the same markers (features 149, 508). */
  bookmarkCountsByPage?: Map<number, number>;
  /** Id of the annotation the reader has targeted, drawn with an outline. */
  selectedAnnotationId?: string | null;
  /**
   * The runs to paint as the sentence being read aloud, looked up by page
   * (feature 296).
   *
   * A lookup rather than a list, for the same reason the annotations are: the
   * viewer renders three different surfaces — one page, a spread, and a
   * virtualised scroll — and a page must receive only its own marks.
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
  onToggleThumbnails?: () => void;
  onThumbnailResize?: (width: number) => void;
  /** Called once the document loads, with the real page count. */
  onLoaded?: (pageCount: number) => void;
  /**
   * The scale actually in force, which differs from `zoom` whenever a fit mode
   * is armed. Reported so the toolbar can show the real percentage instead of the
   * reader's now-meaningless manual value.
   */
  onZoomResolved?: (zoom: number) => void;
  /** Called with the text of each page, for search indexing. */
  onTextExtracted?: (pages: [number, string][]) => void;
  /** Called by continuous scroll as the reader moves through the document. */
  onPageVisible?: (page: number) => void;
  /**
   * Called when the reader *asks* to go somewhere — thumbnail click, page
   * field. Distinct from `onPageVisible`, which reports where scrolling
   * landed; wiring navigation to it would loop and would do nothing at all in
   * single-page mode.
   */
  onNavigatePage?: (page: number) => void;
  /**
   * Open a page *and* leave the overview (feature 84).
   *
   * Deliberately not `onNavigatePage`: the grid's promise is "take me there",
   * which means the page changes *and* the grid closes. Handing it the same
   * callback the thumbnail rail uses would leave the reader staring at the grid
   * wondering why nothing happened.
   */
  onOpenPageFromOverview?: (page: number) => void;
  /**
   * Leave the overview without moving (feature 84).
   *
   * What Escape and the grid's own close button use, so leaving it is never a
   * dead end: there is always a way out that returns to the reading strategy.
   */
  onLeaveOverview?: () => void;
  /**
   * Feature 36: the gap between pages in continuous scroll, in CSS px.
   *
   * Comes from the reader's margin choice via the surface; defaults to the
   * historical 16px when absent, so existing callers are unchanged.
   */
  pageGapPx?: number;
}

type Status = 'loading' | 'ready' | 'error';

/**
 * The loading and failure surfaces live in `PdfViewerFallback`, a module
 * with no heavy imports, so the parent can show them while this chunk —
 * or its load — is still in flight. Re-exported here for existing callers.
 */
export {
  PdfViewerLoadError,
  PdfViewerLoadingFallback,
  type PdfViewerLoadErrorProps,
} from './PdfViewerFallback';

/**
 * Loads a document and renders it, in single-page (6), continuous-scroll (7),
 * spread (9) or overview-grid (84) mode, optionally with a thumbnail rail and a
 * scroll minimap beside it (25, 147–149).
 *
 * All the strategies share {@link PdfPage}, so there is exactly one rendering
 * path and one place where cancellation is handled. The viewer also owns the
 * loaded document, which is why the rail lives here rather than in
 * `ReaderSurface`: that keeps one `getDocument` call and one `destroy`, instead
 * of two of each.
 */
export function PdfViewer({
  source,
  page,
  zoom,
  layout = { kind: 'page', spread: false, rtl: false },
  rotation = 0,
  autoRotate = false,
  fitMode = 'none',
  thumbnailsOpen = false,
  minimapOpen = true,
  thumbnailWidth = 184,
  tint = 'none',
  annotationsByPage,
  annotationCountsByPage,
  bookmarkCountsByPage,
  selectedAnnotationId,
  highlightsByPage,
  wordHighlightsByPage,
  focusParagraphByPage,
  onParagraphs,
  onTextMap,
  onToggleThumbnails,
  onThumbnailResize,
  onLoaded,
  onZoomResolved,
  onTextExtracted,
  onPageVisible,
  onNavigatePage,
  onOpenPageFromOverview,
  onLeaveOverview,
  pageGapPx,
}: ViewerProps) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);
  /** Bumped by "Try again" to reopen the same source after a failure. */
  const [loadAttempt, setLoadAttempt] = useState(0);
  const extractedFor = useRef<string | null>(null);
  /**
   * Page sizes at scale 1, measured once. Shared by the rail and the scroll view
   * so a 583-page book is walked exactly once, not once per consumer and not
   * once per zoom change.
   */
  const [sizes, setSizes] = useState<PageSize[]>([]);

  /**
   * The reading area's size, which is what fit modes are computed against.
   *
   * The *outer* container is the wrong thing to measure: the thumbnail rail takes
   * width out of it, so fitting to the outer box would overflow the moment the
   * rail appears. This ref sits on the element that actually holds the pages.
   */
  const areaRef = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;

    /**
     * The *content box*, not the border box.
     *
     * The surface pads itself so a page never touches the window edge, and that
     * padding is not available to the page. Measuring `clientWidth` would let
     * fit-width produce a page as wide as the container including its own
     * padding — overflowing by 48px, which is exactly the case fit-width exists
     * to prevent.
     */
    const measure = () => {
      const style = window.getComputedStyle(el);
      const px = (v: string) => Number.parseFloat(v) || 0;
      setArea({
        width: Math.max(0, el.clientWidth - px(style.paddingLeft) - px(style.paddingRight)),
        height: Math.max(0, el.clientHeight - px(style.paddingTop) - px(style.paddingBottom)),
      });
    };
    measure();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [status]);

  // Everything below is derived from state rather than from the loaded document,
  // so it is computed *before* the loading and error early-returns below: hooks
  // after a conditional return change hook order between renders.
  const effectivePageCount = Math.max(1, pageCount);

  // Clamp defensively: the page count is authoritative once the PDF is open.
  const safePage = Math.min(Math.max(1, page), effectivePageCount);
  /**
   * Which navigation surfaces sit beside the reading area.
   *
   * Not the overview: the grid *is* the navigation surface, and a thumbnail rail
   * and a minimap either side of a grid of every page is three answers to one
   * question. The reader's preference is not changed by that — they get their
   * rails back the moment they return to reading.
   */
  const showThumbs = thumbnailsOpen && sizes.length > 0 && hasSideRails(layout);
  // The two rails answer different questions, so they take different answers.
  // The minimap is the only thing that shows where you are in a 583-page book,
  // which is a reason to keep it even with the preview rail hidden.
  const showMinimap = minimapOpen && sizes.length > 0 && hasSideRails(layout);
  // A spread is two pages in one row. Continuous scroll already shows one page
  // per row and has no spread to hold, so the strategy answers this on its own.
  const paired = isSpread(layout);

  /**
   * What each strategy looks like around the pages, decided in one place.
   *
   * One switch rather than a padding ternary and a fit guard, with an
   * exhaustiveness arm. A fourth strategy then has to answer all three questions
   * here — is it padded, does a fit mode mean anything, does the reader's zoom
   * mean anything — rather than quietly inheriting whatever the last boolean
   * happened to do.
   */
  const chrome = ((): { padded: boolean; zoomApplies: boolean } => {
    switch (layout.kind) {
      case 'continuous':
        // Edge to edge, with the gap between pages doing the spacing.
        return { padded: false, zoomApplies: true };
      case 'page':
        return { padded: true, zoomApplies: true };
      case 'overview':
        // The grid pads itself and sizes its own tiles, so it takes neither the
        // surface padding nor a scale the toolbar could honestly report.
        return { padded: false, zoomApplies: false };
      default: {
        const _exhaustive: never = layout;
        return _exhaustive;
      }
    }
  })();

  /**
   * Padding belongs to the measured element, not to the surface.
   *
   * Fit is computed from this element's *content box*, and it has to be the same
   * box the pages are actually laid into — otherwise the page is sized as if the
   * padding were available and overflows by exactly that much.
   */
  const wrapClass = chrome.padded ? 'h-full p-6' : 'h-full';

  const turnFor = useCallback(
    (size: PageSize) => effectiveRotation(size, rotation, autoRotate),
    [rotation, autoRotate],
  );

  /**
   * Fit-width (15) and fit-page (16).
   *
   * Computed against the page's *rotated* box: fitting an unrotated page while
   * rendering it sideways produces a spread that overflows in one axis and
   * wastes the other. In a spread the available width is shared by two pages and
   * the gutter between them comes out of it first.
   */
  const fitZoom = useMemo(() => {
    if (!chrome.zoomApplies || fitMode === 'none' || area.width === 0 || area.height === 0) {
      return null;
    }
    const size = sizes[safePage - 1];
    if (!size) return null;

    const box = rotatedSize(size, turnFor(size));
    return zoomForFit(
      fitMode,
      box,
      { width: area.width, height: area.height },
      paired ? SPREAD_GUTTER_PX : 0,
      paired ? 2 : 1,
    );
  }, [chrome.zoomApplies, fitMode, area, sizes, safePage, turnFor, paired]);

  const effectiveZoom = fitZoom ?? zoom;

  /**
   * The scale the toolbar should report.
   *
   * `1` where no scale is in force, rather than the reader's now-meaningless
   * manual zoom: a page that is not on screen has no scale to report, and 100%
   * is the least false thing a percentage can say.
   */
  const reportedZoom = chrome.zoomApplies ? effectiveZoom : 1;

  // Report the scale in force so the toolbar shows the real percentage rather
  // than a manual value that no longer applies.
  useEffect(() => {
    onZoomResolved?.(reportedZoom);
  }, [reportedZoom, onZoomResolved]);

  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;
  const onTextExtractedRef = useRef(onTextExtracted);
  onTextExtractedRef.current = onTextExtracted;
  const activeDocRef = useRef<PDFDocumentProxy | null>(null);

  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    setError(null);
    setSizes([]);
    setDoc(null);
    setPageCount(0);

    const handle =
      typeof openDocumentTask === 'function'
        ? openDocumentTask(source)
        : { promise: openDocument(source), cancel: () => {} };
    handle.promise
      .then(async (d) => {
        if (cancelled) {
          await d.destroy();
          return;
        }
        if (!isPlausiblePageCount(d.numPages)) {
          // An absurd count means the walk below would run unbounded. Close
          // it and say so plainly instead of measuring and extracting forever.
          void d.destroy();
          setStatus('error');
          setError(
            describePdfOpenError(
              new PdfOpenError(
                typeof d.numPages === 'number' && d.numPages > MAX_PLAUSIBLE_PAGE_COUNT
                  ? 'too-large'
                  : 'damaged',
              ),
            ),
          );
          return;
        }
        activeDocRef.current = d;
        setDoc(d);
        setPageCount(d.numPages);
        setStatus('ready');
        onLoadedRef.current?.(d.numPages);
        setCurrentDocument(d);

        const key = `${d.fingerprints[0] ?? 'doc'}:${d.numPages}`;

        void measurePageSizes(
          d,
          (partial) => {
            if (!cancelled) setSizes(partial);
          },
          () => cancelled,
        )
          .then((full) => {
            if (!cancelled) setSizes(full);
          })
          .catch(() => {
            if (!cancelled) setSizes([]);
          });

        if (onTextExtractedRef.current && extractedFor.current !== key) {
          extractedFor.current = key;
          void extractAllText(d, () => cancelled)
            .then((pages) => {
              if (!cancelled) onTextExtractedRef.current?.(pages);
            })
            .catch(() => {
              if (!cancelled) extractedFor.current = null;
            });
        }
      })
      .catch((e: unknown) => {
        // Our own cancellation is handled by the cleanup above. Any other
        // failure — including a load cancelled underneath us — must land on
        // the error surface, never leave the reader on "Opening document…".
        if (cancelled) return;
        activeDocRef.current = null;
        extractedFor.current = null;
        setCurrentDocument(null);
        setDoc(null);
        setPageCount(0);
        setSizes([]);
        setStatus('error');
        setError(describePdfOpenError(e));
      });

    return () => {
      cancelled = true;
      handle.cancel();
      setCurrentDocument(null);
      const prev = activeDocRef.current;
      activeDocRef.current = null;
      setDoc(null);
      if (prev) void prev.destroy();
    };
  }, [source, loadAttempt]);

  if (status === 'loading') {
    return <PdfViewerLoadingFallback />;
  }

  if (status === 'error') {
    return (
      <PdfViewerLoadError
        message={error ?? undefined}
        onRetry={() => setLoadAttempt((attempt) => attempt + 1)}
      />
    );
  }

  if (!doc) return null;

  // One switch, and each arm has exactly one question to answer. A third strategy
  // would add an arm here and get a compile error at every other site that
  // switches on `kind`, instead of a silently wrong default.
  const surface = ((): React.ReactNode => {
    switch (layout.kind) {
      case 'continuous':
        return (
          <PdfScrollView
            document={doc}
            sizes={sizes}
            zoom={effectiveZoom}
            rotation={rotation}
            autoRotate={autoRotate}
            tint={tint}
            annotationsByPage={annotationsByPage}
            selectedAnnotationId={selectedAnnotationId}
            highlightsByPage={highlightsByPage}
            wordHighlightsByPage={wordHighlightsByPage}
            focusParagraphByPage={focusParagraphByPage}
            onParagraphs={onParagraphs}
            onTextMap={onTextMap}
            page={safePage}
            onPageVisible={onPageVisible}
            pageGapPx={pageGapPx}
          />
        );
      case 'page':
        return layout.spread ? (
          <SpreadSurface
            document={doc}
            sizes={sizes}
            page={safePage}
            pageCount={effectivePageCount}
            zoom={effectiveZoom}
            rotation={rotation}
            autoRotate={autoRotate}
            tint={tint}
            rtl={layout.rtl}
            annotationsByPage={annotationsByPage}
            selectedAnnotationId={selectedAnnotationId}
            highlightsByPage={highlightsByPage}
            wordHighlightsByPage={wordHighlightsByPage}
            focusParagraphByPage={focusParagraphByPage}
            onParagraphs={onParagraphs}
            onTextMap={onTextMap}
          />
        ) : (
          <div className="scrollbar-slim h-full overflow-auto bg-muted/30">
            <div className="flex justify-center">
              <PdfPage
                document={doc}
                pageNumber={safePage}
                zoom={effectiveZoom}
                rotation={sizes[safePage - 1] ? turnFor(sizes[safePage - 1]) : rotation}
                tint={tint}
                annotations={annotationsByPage?.get(safePage)}
                selectedAnnotationId={selectedAnnotationId}
                highlight={highlightsByPage?.get(safePage) ?? EMPTY_HIGHLIGHTS}
                wordHighlight={wordHighlightsByPage?.get(safePage) ?? null}
                focusParagraph={focusParagraphByPage?.get(safePage) ?? null}
                onParagraphs={(boundaries) => onParagraphs?.(safePage, boundaries)}
                onTextMap={(map) => onTextMap?.(safePage, map)}
                className="relative overflow-hidden rounded-sm bg-white shadow-lg"
              />
            </div>
          </div>
        );
      case 'overview':
        return (
          <OverviewGrid
            document={doc}
            sizes={sizes}
            page={safePage}
            pageCount={effectivePageCount}
            rotation={rotation}
            tint={tint}
            onOpenPage={(n) => onOpenPageFromOverview?.(n)}
            onClose={() => onLeaveOverview?.()}
          />
        );
      default: {
        const _exhaustive: never = layout;
        return _exhaustive;
      }
    }
  })();

  if (!showThumbs && !showMinimap)
    return (
      <div ref={areaRef} className={wrapClass}>
        {surface}
      </div>
    );

  return (
    // A real gap rather than only a 1px border. Two panes sharing a background
    // read as one, and the page looks like it is sitting *inside* the rail
    // instead of beside it.
    <div className="flex h-full gap-2">
      {/* The rail takes width out of the reading area, so fit must be computed
          against what is left — otherwise "fit width" overflows as soon as the
          rail is shown. */}
      <div ref={areaRef} className={`min-w-0 flex-1 ${wrapClass}`}>
        {surface}
      </div>

      {/* Features 147–149. Between the pages and the thumbnail rail, where it is
          closest to what it describes — and where a reader aiming at it is not
          reaching across the rail. */}
      {showMinimap && (
        <ScrollMinimap
          sizes={sizes}
          page={safePage}
          pageCount={effectivePageCount}
          rotation={rotation}
          bookmarkCounts={bookmarkCountsByPage}
          annotationCounts={annotationCountsByPage}
          onNavigate={(n) => onNavigatePage?.(n)}
        />
      )}

      {showThumbs && (
        <ThumbnailRail
          document={doc}
          sizes={sizes}
          page={safePage}
          width={thumbnailWidth}
          rotation={rotation}
          tint={tint}
          annotationCounts={annotationCountsByPage}
          bookmarkCounts={bookmarkCountsByPage}
          onNavigate={(n) => onNavigatePage?.(n)}
          onResize={onThumbnailResize ?? (() => {})}
          onClose={onToggleThumbnails ?? (() => {})}
        />
      )}
    </div>
  );
}

/**
 * Extracts text from every page.
 *
 * Batched rather than `Promise.all` over all pages: a 500-page document would
 * otherwise issue 500 concurrent getTextContent calls and exhaust memory.
 */
async function extractAllText(
  doc: PDFDocumentProxy,
  isCancelled: () => boolean,
): Promise<[number, string][]> {
  const out: [number, string][] = [];
  const BATCH = 4;

  for (let start = 1; start <= doc.numPages; start += BATCH) {
    if (isCancelled()) return out;
    const end = Math.min(start + BATCH - 1, doc.numPages);
    const promises: Promise<[number, string]>[] = [];
    for (let p = start; p <= end; p++) {
      promises.push(
        (async (): Promise<[number, string]> => {
          try {
            const page = await doc.getPage(p);
            const content = await getPageTextContent(page);
            return [p, textContentToPlainText(content.items)];
          } catch {
            return [p, ''];
          }
        })(),
      );
    }
    const batch = await Promise.all(promises);
    if (isCancelled()) return out;
    out.push(...batch);
  }
  return out;
}

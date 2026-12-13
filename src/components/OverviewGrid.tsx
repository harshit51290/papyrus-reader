import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { X } from 'lucide-react';
import type { PageSize } from '@/lib/pageGeometry';
import { rotatedSize } from '@/lib/rotation';
import type { PageTint } from '@/lib/pageTint';
import { pageHasImages } from '@/lib/pdf';
import {
  OVERVIEW_GAP,
  OVERVIEW_LABEL_HEIGHT,
  OVERVIEW_PADDING,
  OVERVIEW_TILE_WIDTH,
  overviewCellPage,
  overviewLayout,
  overviewScale,
  scrollTopToRevealRow,
  visibleOverviewRows,
} from '@/lib/overview';
import { PageThumbnail } from '@/components/PageThumbnail';

export interface OverviewGridProps {
  document: PDFDocumentProxy;
  /** Page sizes at scale 1, measured once by the viewer. */
  sizes: PageSize[];
  /** The reader's current page, 1-based. Marked, and where the grid opens. */
  page: number;
  /** Pages in the document. */
  pageCount: number;
  /** The reader's own rotation, so the grid previews what they are looking at. */
  rotation?: number;
  /** Matches the reading surface, or the grid would preview true colours. */
  tint?: PageTint;
  /** Jumps to a page *and* leaves the overview, in one step. */
  onOpenPage: (page: number) => void;
  /** Leaves without moving. The visible way out of a grid. */
  onClose: () => void;
}

/**
 * Every page in the document at once, click any of them to go there (feature 84).
 *
 * A navigation surface and nothing more. It has no text layer, no selection and
 * no zoom of its own — the reading surface does all of that, and a grid that
 * tried to read would be a second reader with half the tools. What it offers is
 * the one thing a reader cannot get any other way: the *shape* of the document,
 * where the diagrams are, and how far through it they are.
 *
 * Virtualised on the same engine as the thumbnail rail and continuous scroll,
 * so a 583-page book is a grid of a few dozen mounted tiles rather than 583
 * canvases. Page proxies are fetched only for the rows on screen, for the same
 * reason.
 *
 * Leaving is reversible rather than a trap: Enter or a click lands on the page
 * *and* returns to the strategy the reader came from, Escape leaves without
 * moving, and the header carries a button for the same thing. Every one of them
 * returns to the layout they were reading, because that is remembered on the way
 * in rather than guessed on the way out.
 */
export function OverviewGrid({
  document: doc,
  sizes,
  page,
  pageCount,
  rotation = 0,
  tint = 'none',
  onOpenPage,
  onClose,
}: OverviewGridProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [area, setArea] = useState({ width: 0, height: 0 });
  const [pages, setPages] = useState<Map<number, PDFPageProxy>>(new Map());
  /**
   * Which loaded pages paint images, keyed the same way.
   *
   * Same reason as the thumbnail rail: a thumbnail is an image-heavy thing to
   * look at, so inverting a cover plate in a 132px box is as wrong as doing it
   * full size.
   */
  const [imagePages, setImagePages] = useState<Set<number>>(new Set());

  /**
   * The page the keyboard cursor is on.
   *
   * Deliberately *not* the reader's current page: arrowing around the grid
   * should not move the document underneath it, or a reader checking whether
   * chapter nine is two rows down would find themselves on page nine. The
   * cursor is separate state and only becomes a real page jump on activation.
   */
  const [focusPage, setFocusPage] = useState(() => Math.max(1, page));

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    /**
     * The *content box*, not the border box — the grid pads itself so a tile is
     * never flush to the window edge, and that padding is not available to a
     * tile. Same subtraction the viewer makes for its own fit arithmetic.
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
  }, []);

  const count = Math.max(0, Math.floor(pageCount));
  const layout = useMemo(
    () => overviewLayout(count, area.width, OVERVIEW_TILE_WIDTH),
    [count, area.width],
  );
  const range = useMemo(
    () => visibleOverviewRows(layout, scrollTop, area.height),
    [layout, scrollTop, area.height],
  );

  /** Every page number the mounted rows hold, in document order. */
  const mountedPages = useMemo(() => {
    const wanted: number[] = [];
    for (let row = range.start; row < range.end; row++) {
      for (let column = 0; column < layout.columns; column++) {
        const p = overviewCellPage(layout, row, column);
        if (p !== null) wanted.push(p);
      }
    }
    return wanted;
  }, [layout, range.start, range.end]);

  // Fetch page proxies only for the tiles actually on screen. PDF.js caches
  // these, but issuing one `getPage` per page up front is exactly the cost this
  // surface exists to avoid.
  useEffect(() => {
    let cancelled = false;

    (async () => {
      const wanted = mountedPages.filter((n) => !pages.has(n));
      if (wanted.length === 0) return;

      const loaded = await Promise.all(
        wanted.map(async (n) => {
          try {
            return [n, await doc.getPage(n)] as const;
          } catch {
            return [n, null] as const;
          }
        }),
      );
      if (cancelled) return;

      setPages((current) => {
        const next = new Map(current);
        for (const [n, p] of loaded) if (p) next.set(n, p);
        return next.size === current.size ? current : next;
      });

      // Detected independently of loading: a page that fails to load is also a
      // page whose contents cannot be promised safe to tint.
      const flags = await Promise.all(
        loaded.map(async ([n, p]) => [n, p ? await pageHasImages(p) : true] as const),
      );
      if (cancelled) return;
      setImagePages((current) => {
        let changed = false;
        const next = new Set(current);
        for (const [n, has] of flags) {
          if (has && !next.has(n)) {
            next.add(n);
            changed = true;
          }
        }
        return changed ? next : current;
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [doc, mountedPages, pages]);

  /**
   * Move the keyboard cursor, scrolling the new row into view first.
   *
   * The scroll happens in the same turn as the focus change, so the row is
   * mounted by the time the effect below looks for it. Scrolling afterwards
   * would need a second frame and the focus would visibly jump.
   */
  const moveFocus = useCallback(
    (next: number) => {
      if (count === 0) return;
      const clamped = Math.min(Math.max(1, Math.round(next)), count);
      setFocusPage(clamped);

      const index = clamped - 1;
      const row = Math.floor(index / Math.max(1, layout.columns));
      const el = scrollRef.current;
      if (!el || layout.rows === 0) return;

      const top = scrollTopToRevealRow(layout, row, el.scrollTop, area.height);
      if (top !== null) {
        el.scrollTo({ top, behavior: 'auto' });
        setScrollTop(top);
      }
    },
    [count, layout, area.height],
  );

  // Roving focus: exactly one tile is tabbable, and it is the cursor. This also
  // puts focus in the grid on mount, which is what makes the arrows work straight
  // after the reader switches to it — a grid that needs a click before it will
  // respond is not keyboard-operable in any useful sense.
  useEffect(() => {
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-overview-page="${focusPage}"]`);
    el?.focus();
  }, [focusPage, mountedPages]);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      // A grid owns the arrow keys while it has focus. The reading surface binds
      // them globally, so without the stop one keypress would move the cursor
      // here *and* turn the page behind it.
      switch (event.key) {
        case 'ArrowRight':
          moveFocus(focusPage + 1);
          break;
        case 'ArrowLeft':
          moveFocus(focusPage - 1);
          break;
        case 'ArrowDown':
          moveFocus(focusPage + layout.columns);
          break;
        case 'ArrowUp':
          moveFocus(focusPage - layout.columns);
          break;
        case 'Home':
          moveFocus(1);
          break;
        case 'End':
          moveFocus(count);
          break;
        case 'PageDown':
          moveFocus(focusPage + layout.columns * OVERVIEW_ROW_JUMP);
          break;
        case 'PageUp':
          moveFocus(focusPage - layout.columns * OVERVIEW_ROW_JUMP);
          break;
        default:
          return;
      }
      event.preventDefault();
      event.stopPropagation();
    },
    [count, focusPage, layout.columns, moveFocus],
  );

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (el) setScrollTop(el.scrollTop);
  }, []);

  // Follow the reader when their page changes underneath the grid — the minimap
  // beside it, or a page jump from the toolbar. Only when the page is off
  // screen, so arrowing around never yanks the grid back.
  const lastFollowed = useRef(page);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || layout.rows === 0 || lastFollowed.current === page) return;
    lastFollowed.current = page;

    const row = Math.floor((Math.max(1, page) - 1) / Math.max(1, layout.columns));
    const top = scrollTopToRevealRow(layout, row, el.scrollTop, area.height);
    if (top !== null) {
      el.scrollTo({ top, behavior: 'auto' });
      setScrollTop(top);
    }
  }, [page, layout, area.height]);

  return (
    <div className="flex h-full flex-col bg-background">
      <header className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <h2 className="text-sm font-medium">All pages</h2>
        <span className="text-xs tabular-nums text-muted-foreground">
          {page} / {Math.max(1, count)}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Back to reading"
          className="ml-auto rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </header>

      <div
        ref={scrollRef}
        onScroll={onScroll}
        onKeyDown={onKeyDown}
        role="grid"
        aria-label="All pages"
        aria-rowcount={Math.max(1, layout.rows)}
        aria-colcount={layout.columns}
        style={{ padding: OVERVIEW_PADDING }}
        className="scrollbar-slim min-h-0 flex-1 overflow-auto"
      >
        {/*
          The whole book, as one tall spacer: the scrollbar has to describe the
          document rather than the mounted window, or the grid has no way to say
          how much of the book there is. Its width is fixed to the row so the
          grid centres itself instead of stretching a last column across the pane.
        */}
        <div
          role="rowgroup"
          className="relative"
          style={{
            height: layout.totalHeight,
            width: layout.contentWidth,
            marginLeft: 'auto',
            marginRight: 'auto',
          }}
        >
          {Array.from({ length: range.end - range.start }, (_, i) => {
            const row = range.start + i;
            return (
              <div
                key={row}
                role="row"
                className="absolute flex"
                style={{
                  top: layout.offsets[row],
                  left: 0,
                  width: layout.contentWidth,
                  height: layout.heights[row],
                  gap: OVERVIEW_GAP,
                }}
              >
                {Array.from({ length: layout.columns }, (_, column) => {
                  const pageNumber = overviewCellPage(layout, row, column);
                  if (pageNumber === null) return null;
                  return (
                    <Cell
                      key={pageNumber}
                      pageNumber={pageNumber}
                      isCurrent={pageNumber === page}
                      isFocused={pageNumber === focusPage}
                      tileWidth={layout.tileWidth}
                      tileHeight={layout.tileHeight}
                      proxy={pages.get(pageNumber) ?? null}
                      size={sizes[pageNumber - 1] ?? null}
                      rotation={rotation}
                      // Artwork is left in its own colours, matching the page.
                      tint={imagePages.has(pageNumber) ? 'none' : tint}
                      onOpen={onOpenPage}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Rows moved by PageUp and PageDown. */
const OVERVIEW_ROW_JUMP = 4;

/**
 * One page in the grid.
 *
 * The button is the focusable cell rather than the row, because the thing a
 * reader activates is a page: roving focus therefore lands on exactly one of
 * these and moves between them, and Tab skips the other four hundred.
 */
function Cell({
  pageNumber,
  isCurrent,
  isFocused,
  tileWidth,
  tileHeight,
  proxy,
  size,
  rotation,
  tint,
  onOpen,
}: {
  pageNumber: number;
  isCurrent: boolean;
  isFocused: boolean;
  tileWidth: number;
  tileHeight: number;
  proxy: PDFPageProxy | null;
  size: PageSize | null;
  rotation: number;
  tint: PageTint;
  onOpen: (page: number) => void;
}) {
  /**
   * Both axes, so a page whose aspect ratio does not match the cell is scaled to
   * fit rather than painting through the row below. The rotation is folded in
   * first, so a turned page is previewed turned and still fits.
   */
  const scale = size ? overviewScale(size, rotation, { width: tileWidth, height: tileHeight }) : 1;
  const renderedWidth = size ? Math.round(rotatedSize(size, rotation).width * scale) : tileWidth;

  return (
    <div role="gridcell" className="flex flex-col items-center" style={{ width: tileWidth }}>
      <button
        type="button"
        data-overview-page={pageNumber}
        tabIndex={isFocused ? 0 : -1}
        aria-current={isCurrent ? 'true' : undefined}
        aria-label={`Go to page ${pageNumber}`}
        onClick={() => onOpen(pageNumber)}
        className={[
          'flex items-center justify-center rounded-sm transition-shadow',
          isCurrent ? 'ring-2 ring-accent' : 'ring-1 ring-border hover:ring-muted-foreground',
        ].join(' ')}
        style={{ width: tileWidth, height: tileHeight }}
      >
        {proxy && size ? (
          <PageThumbnail
            page={proxy}
            pageNumber={pageNumber}
            scale={scale}
            width={renderedWidth}
            rotation={rotation}
            tint={tint}
          />
        ) : (
          <div
            className="w-full animate-pulse rounded-sm bg-muted"
            style={{ width: tileWidth, height: tileHeight }}
            aria-hidden
          />
        )}
      </button>

      {/*
        The label is outside the button so the accessible name stays "Go to page
        7" rather than "Go to page 7 7". The current page is called out here too,
        because a 132px tile is too small to carry a ring that reads at a glance.
      */}
      <span
        className={[
          'flex items-center justify-center text-xs tabular-nums',
          isCurrent ? 'font-medium text-accent' : 'text-muted-foreground',
        ].join(' ')}
        style={{ height: OVERVIEW_LABEL_HEIGHT }}
        aria-hidden
      >
        {pageNumber}
      </span>
    </div>
  );
}

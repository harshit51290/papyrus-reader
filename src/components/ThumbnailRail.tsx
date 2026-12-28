import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { X } from 'lucide-react';
import type { PageSize } from '@/lib/pageGeometry';
import { scaleForWidth } from '@/lib/pageGeometry';
import { rotatedSize } from '@/lib/rotation';
import { type PageTint } from '@/lib/pageTint';
import {
  offsetForThumbnail,
  scrollTopToReveal,
  thumbnailLayout,
  THUMBNAIL_LABEL_HEIGHT,
  THUMBNAIL_MARKER_HEIGHT,
  THUMBNAIL_RAIL_MAX,
  THUMBNAIL_RAIL_MIN,
  visibleThumbnails,
} from '@/lib/thumbnails';
import { PageThumbnail } from '@/components/PageThumbnail';
import { pageHasImages } from '@/lib/pdf';

export interface ThumbnailRailProps {
  document: PDFDocumentProxy;
  /** Page sizes at scale 1, measured once by the viewer. */
  sizes: PageSize[];
  /** Currently displayed page, 1-based. */
  page: number;
  /** Rail width in CSS px. */
  width: number;
  /** Matches the reading surface, so the rail previews what is on screen. */
  rotation?: number;
  /**
   * Same recolouring as the page, or the rail would show the true colours while
   * the reading surface shows inverted ones.
   */
  tint?: PageTint;
  /**
   * Annotation counts keyed by page, for a marker beside each thumbnail
   * (feature 149).
   *
   * A sparse map — an absent page means none, not "unknown". Passed in rather
   * than fetched here so the rail stays a pure view of what the viewer already
   * holds, and so the browser build and the desktop build mark the same pages.
   */
  annotationCounts?: Map<number, number>;
  /** Bookmark counts keyed by page, for the same markers (features 149, 508). */
  bookmarkCounts?: Map<number, number>;
  onNavigate: (page: number) => void;
  onResize: (width: number) => void;
  onClose: () => void;
}

/**
 * Vertical thumbnail rail beside the page (features 25, 26).
 *
 * Virtualised on the same layout engine as continuous scroll: only the
 * thumbnails near the viewport are mounted, so a 583-page book shows a
 * scrollable rail without rendering 583 canvases.
 *
 * Resizable (feature 25) by dragging the left edge. The handle is a real
 * `separator` with keyboard support — a resize you can only do by dragging is
 * not reachable by keyboard, and this is a primary navigation affordance.
 */
export function ThumbnailRail({
  document: doc,
  sizes,
  page,
  width,
  rotation = 0,
  tint = 'none',
  annotationCounts,
  bookmarkCounts,
  onNavigate,
  onResize,
  onClose,
}: ThumbnailRailProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [pages, setPages] = useState<Map<number, PDFPageProxy>>(new Map());
  /**
   * Which loaded pages paint images, keyed the same way.
   *
   * A thumbnail is an image-heavy thing to look at, so inverting a cover plate in
   * a 148px-wide box is exactly as wrong as doing it full size. Resolved per page
   * for the same reason the reading surface does it.
   */
  const [imagePages, setImagePages] = useState<Set<number>>(new Set());

  /** Image width inside the rail, which is narrower than the rail itself. */
  const imageWidth = Math.max(48, width - 24);
  const layout = useMemo(
    () => thumbnailLayout(sizes, imageWidth, rotation),
    [sizes, imageWidth, rotation],
  );
  const range = useMemo(
    () => visibleThumbnails(layout, scrollTop, viewportHeight),
    [layout, scrollTop, viewportHeight],
  );

  const pagesRef = useRef(pages);
  pagesRef.current = pages;

  // Clear stale page proxies & image flags when switching documents.
  useEffect(() => {
    setPages(new Map());
    setImagePages(new Set());
  }, [doc]);

  useEffect(() => {
    const el = scrollRef.current;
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

  useEffect(() => {
    let cancelled = false;

    (async () => {
      const wanted: number[] = [];
      for (let i = range.start; i < range.end; i++) {
        const n = i + 1;
        if (!pagesRef.current.has(n)) wanted.push(n);
      }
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

      if (tint === 'none') return;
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
  }, [doc, range.start, range.end, tint]);

  const lastFollowed = useRef(page);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || layout.heights.length === 0 || viewportHeight === 0) return;
    if (lastFollowed.current === page) return;
    lastFollowed.current = page;

    const next = scrollTopToReveal(layout, page - 1, el.scrollTop, viewportHeight);
    if (next !== null) {
      el.scrollTo({ top: next, behavior: 'auto' });
      setScrollTop(next);
    }
  }, [page, layout, viewportHeight]);

  const scrollFrame = useRef<number | null>(null);
  const onScroll = useCallback(() => {
    if (scrollFrame.current !== null) return;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = null;
      const el = scrollRef.current;
      if (el) setScrollTop(el.scrollTop);
    });
  }, []);

  useEffect(
    () => () => {
      if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
    },
    [],
  );

  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanupRef.current?.(), []);

  const startResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      dragCleanupRef.current?.();
      const startX = e.clientX;
      const startWidth = width;
      const move = (ev: PointerEvent) => {
        onResize(startWidth + (startX - ev.clientX));
      };
      const stop = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', stop);
        window.removeEventListener('pointercancel', stop);
        dragCleanupRef.current = null;
      };
      dragCleanupRef.current = stop;
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', stop);
      window.addEventListener('pointercancel', stop);
    },
    [width, onResize],
  );

  const onResizeKey = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const step = e.shiftKey ? 32 : 8;
      if (e.key === 'ArrowLeft') onResize(width + step);
      else if (e.key === 'ArrowRight') onResize(width - step);
      else return;
      e.preventDefault();
    },
    [width, onResize],
  );

  return (
    <nav
      aria-label="Page thumbnails"
      // Rounded and bordered rather than flush against the reading surface, so the
      // rail reads as its own panel instead of a continuation of the page area.
      className="relative flex shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-surface"
      style={{ width }}
    >
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <h2 className="text-sm font-medium">Pages</h2>
        <span className="ml-auto text-xs tabular-nums text-muted-foreground">
          {page} / {sizes.length}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Hide thumbnails"
          className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>

      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="scrollbar-slim flex-1 overflow-y-auto overflow-x-hidden py-3"
      >
        {/* The spacer gives the rail a truthful scrollbar for the whole book. */}
        <div className="relative" style={{ height: layout.totalHeight, width }}>
          {Array.from({ length: range.end - range.start }, (_, i) => {
            const index = range.start + i;
            const pageNumber = index + 1;
            const isCurrent = pageNumber === page;
            const thumb = pages.get(pageNumber);
            const size = sizes[index];

            return (
              <div
                key={pageNumber}
                className="absolute left-1/2 flex -translate-x-1/2 flex-col items-center"
                style={{ top: offsetForThumbnail(layout, index), width: imageWidth }}
              >
                <button
                  type="button"
                  onClick={() => onNavigate(pageNumber)}
                  aria-current={isCurrent ? 'true' : undefined}
                  aria-label={`Go to page ${pageNumber}`}
                  className={[
                    'rounded-sm transition-shadow',
                    isCurrent
                      ? 'ring-2 ring-accent ring-offset-2 ring-offset-surface'
                      : 'ring-1 ring-border hover:ring-muted-foreground',
                  ].join(' ')}
                >
                  {thumb && size ? (
                    <PageThumbnail
                      page={thumb}
                      pageNumber={pageNumber}
                      width={imageWidth}
                      // The scale is taken from the *rotated* box, so a rotated
                      // thumbnail really is `imageWidth` wide and the slot the
                      // rail reserved is the right size.
                      scale={scaleForWidth(rotatedSize(size, rotation), imageWidth)}
                      rotation={rotation}
                      // Artwork is left in its own colours, matching the page.
                      tint={imagePages.has(pageNumber) ? 'none' : tint}
                    />
                  ) : (
                    <div
                      className="w-full animate-pulse rounded-sm bg-muted"
                      style={{ height: layout.imageHeights[index] }}
                      aria-hidden
                    />
                  )}
                </button>

                {/*
                  Markers for what is on the page (feature 149).

                  Beside the page number rather than over the thumbnail: a mark
                  painted on the image would cover the very thing it is pointing
                  at, and a starred page is usually one the reader wants to look
                  *at*. Two separate marks rather than one merged glyph, because
                  "this page has three highlights" and "this page is bookmarked"
                  are different facts and a reader asking which is which should
                  not have to guess.
                */}
                <span
                  className="flex items-center justify-center gap-1"
                  style={{ height: THUMBNAIL_MARKER_HEIGHT }}
                  aria-hidden
                >
                  {(bookmarkCounts?.get(pageNumber) ?? 0) > 0 && (
                    <span
                      data-testid={`rail-bookmark-${pageNumber}`}
                      className="h-1.5 w-1.5 rounded-full bg-accent"
                      title="Bookmarked"
                    />
                  )}
                  {(annotationCounts?.get(pageNumber) ?? 0) > 0 && (
                    <span
                      data-testid={`rail-annotation-${pageNumber}`}
                      className="h-1.5 w-1.5 rounded-full bg-warning"
                      title="Annotated"
                    />
                  )}
                </span>

                <span
                  className={[
                    'flex items-center justify-center text-xs tabular-nums',
                    isCurrent ? 'font-medium text-accent' : 'text-muted-foreground',
                  ].join(' ')}
                  style={{ height: THUMBNAIL_LABEL_HEIGHT }}
                >
                  {pageNumber}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/*
        Resize handle (feature 25). A `separator` with arrow-key support, so the
        rail can be resized without a pointer.
      */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize thumbnails"
        aria-valuenow={width}
        aria-valuemin={THUMBNAIL_RAIL_MIN}
        aria-valuemax={THUMBNAIL_RAIL_MAX}
        tabIndex={0}
        onPointerDown={startResize}
        onKeyDown={onResizeKey}
        className="absolute inset-y-0 -left-1 w-2 cursor-col-resize hover:bg-accent/30"
        style={{ touchAction: 'none' }}
      />
    </nav>
  );
}

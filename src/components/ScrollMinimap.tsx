import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PageSize } from '@/lib/pageGeometry';
import {
  markBand,
  markedPages,
  minimapLayout,
  MINIMAP_KEY_STEP,
  MINIMAP_WIDTH,
  pageAtMinimapY,
  positionBand,
} from '@/lib/minimap';

export interface ScrollMinimapProps {
  /** Page sizes at scale 1, measured once by the viewer. */
  sizes: PageSize[];
  /** Currently displayed page, 1-based. */
  page: number;
  /** Pages in the document. */
  pageCount: number;
  /** The reader's own rotation, so the map matches what they are looking at. */
  rotation?: number;
  /** Bookmark counts keyed by page (features 149, 508). */
  bookmarkCounts?: Map<number, number>;
  /** Annotation counts keyed by page (feature 149). */
  annotationCounts?: Map<number, number>;
  onNavigate: (page: number) => void;
}

/**
 * A slim rail showing where the reader is in the document (features 147–149).
 *
 * Three facts, in one 24px column: the whole extent of the book, where they are
 * in it, and which pages carry bookmarks or highlights. Click or drag anywhere
 * on the rail to jump — and arrow keys, because a jump control that only answers
 * a pointer is not a jump control for a reader who never uses one.
 *
 * The rail is a `slider` rather than a pile of page links: its value *is* the
 * current page, so that is what it exposes, and the marks inside it are
 * decoration on top of a value rather than a list of things to tab through.
 * Those marks are hidden from assistive technology for the same reason
 * `ThumbnailRail` hides its: the rail is the keyboard-reachable route to the
 * same information, and a screen reader announcing three hundred ticks would
 * bury the one number that matters.
 *
 * Deliberately *not* virtualised the way the thumbnail rail is. It renders one
 * element per marked page, and a book with nothing marked in it renders none —
 * the extent is a single element and the position is a single element.
 */
export function ScrollMinimap({
  sizes,
  page,
  pageCount,
  rotation = 0,
  bookmarkCounts,
  annotationCounts,
  onNavigate,
}: ScrollMinimapProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [trackHeight, setTrackHeight] = useState(0);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const measure = () => setTrackHeight(el.clientHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const layout = useMemo(
    () => minimapLayout(sizes, { width: MINIMAP_WIDTH, height: trackHeight, rotation }),
    [sizes, trackHeight, rotation],
  );

  const marks = useMemo(
    () => markedPages(bookmarkCounts, annotationCounts, pageCount),
    [bookmarkCounts, annotationCounts, pageCount],
  );

  const position = positionBand(layout, page);

  /** The page a pointer at `clientY` is asking for. */
  const pageUnderPointer = useCallback(
    (clientY: number): number => {
      const el = trackRef.current;
      if (!el) return page;
      const box = el.getBoundingClientRect();
      return pageAtMinimapY(layout, clientY - box.top);
    },
    [layout, page],
  );

  const startDrag = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      onNavigate(pageUnderPointer(event.clientY));

      // Window-level listeners rather than `onPointerMove` on the rail: a drag
      // that leaves the rail has to keep working, or the pointer has to travel
      // 24px to the right and the reader loses the page they were aiming at.
      const move = (ev: PointerEvent) => onNavigate(pageUnderPointer(ev.clientY));
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    },
    [onNavigate, pageUnderPointer],
  );

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      // A jump control owns the arrow keys while it has focus. Without the
      // stop, the reading surface's own global shortcut would page the document
      // as well, and one keypress would move two pages.
      let target: number | null = null;
      switch (event.key) {
        case 'ArrowUp':
        case 'ArrowLeft':
          target = page - 1;
          break;
        case 'ArrowDown':
        case 'ArrowRight':
          target = page + 1;
          break;
        case 'PageUp':
          target = page - MINIMAP_KEY_STEP;
          break;
        case 'PageDown':
          target = page + MINIMAP_KEY_STEP;
          break;
        case 'Home':
          target = 1;
          break;
        case 'End':
          target = pageCount;
          break;
        default:
          return;
      }
      event.preventDefault();
      event.stopPropagation();
      // `setPage` clamps, so a jump past either end is a no-op rather than a
      // page zero or a page past the end of the book.
      onNavigate(target);
    },
    [onNavigate, page, pageCount],
  );

  const count = Math.max(1, pageCount);

  return (
    <nav
      aria-label="Scroll minimap"
      className="flex shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-surface"
      style={{ width: MINIMAP_WIDTH }}
    >
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label="Jump to page"
        aria-orientation="vertical"
        aria-valuemin={1}
        aria-valuemax={count}
        aria-valuenow={Math.min(Math.max(1, page), count)}
        aria-valuetext={`Page ${page} of ${count}`}
        onKeyDown={onKeyDown}
        onPointerDown={startDrag}
        // Stop the browser turning a drag on the rail into a text selection or a
        // scroll gesture, which on touch is the difference between a jump and a
        // swipe across the document.
        style={{ touchAction: 'none' }}
        className="scrollbar-slim relative flex-1 cursor-pointer overflow-hidden bg-muted/50 focus-visible:outline-none"
      >
        {/*
          The extent: one element, the whole book, end to end. Its height is the
          rail's, which is what makes the bands below proportional readings of
          where a page sits rather than free-floating decorations.
        */}
        <div className="absolute inset-0" aria-hidden />

        {/*
          Feature 149. Two columns rather than one merged glyph, for the reason
          the thumbnail rail uses: "this page has three highlights" and "this
          page is bookmarked" are different facts, and a reader asking which is
          which should not have to guess. 12px each, so the split is visible
          without a legend.
        */}
        <div className="absolute inset-0" aria-hidden>
          {marks.bookmarks.map((p) => {
            const band = markBand(layout, p);
            if (!band) return null;
            return (
              <div
                key={`bm-${p}`}
                data-testid={`minimap-bookmark-${p}`}
                className="absolute left-0 w-1/2 bg-accent"
                style={{ top: band.top, height: band.height }}
                title="Bookmarked"
              />
            );
          })}
          {marks.highlights.map((p) => {
            const band = markBand(layout, p);
            if (!band) return null;
            return (
              <div
                key={`ann-${p}`}
                data-testid={`minimap-annotation-${p}`}
                className="absolute right-0 w-1/2 bg-warning"
                style={{ top: band.top, height: band.height }}
                title="Highlighted"
              />
            );
          })}

          {position && (
            <div
              data-testid="minimap-position"
              className="absolute inset-x-0 rounded-sm border-y-2 border-accent bg-accent/30"
              style={{ top: position.top, height: position.height }}
            />
          )}
        </div>
      </div>
    </nav>
  );
}

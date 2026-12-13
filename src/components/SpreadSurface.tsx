import { Fragment, useCallback, useMemo } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { type PageSize } from '@/lib/pageGeometry';
import { effectiveRotation, rotatedSize } from '@/lib/rotation';
import { SPREAD_GUTTER_PX, spreadFor } from '@/lib/spread';
import type { PageTint } from '@/lib/pageTint';
import type { Annotation } from '@/lib/annotations';
import type { CharSpan } from '@/lib/narration';
import type { MarkedItem, ParagraphBoundary, TextMap } from '@/lib/textMap';
import { PdfPage } from '@/components/PdfPage';

/** Shared empty list, so a page with no annotations gets a stable prop value. */
const EMPTY_ANNOTATIONS: Annotation[] = [];
const EMPTY_HIGHLIGHTS: MarkedItem[] = [];

export interface SpreadSurfaceProps {
  document: PDFDocumentProxy;
  /** Page sizes at scale 1, measured once by the viewer. */
  sizes: PageSize[];
  /** Page the reader is on, 1-based. */
  page: number;
  /** Total pages, for clamping. */
  pageCount: number;
  zoom: number;
  rotation?: number;
  autoRotate?: boolean;
  /** Page recolouring (features 885, 160). */
  tint?: PageTint;
  /** Mirror the spread so page 1 opens on the left (feature 10). */
  rtl?: boolean;
  /**
   * Annotations to paint, looked up by page (features 451–455).
   *
   * A spread renders two pages that may each carry highlights, so this is a
   * lookup rather than a single annotation — the same shape the scroll view
   * uses, and the same reason: a page only ever sees the marks that are its own.
   */
  annotationsByPage?: Map<number, Annotation[]>;
  /**
   * The runs to paint as the sentence being read aloud, looked up by page
   * (feature 296).
   *
   * A spread renders two pages that may each carry a highlight, so this is a
   * lookup rather than a single list — the same shape the scroll view uses,
   * and the same reason: a page only ever sees the marks that are its own.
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
}

/**
 * Two pages side by side, laid out like a book (features 9, 10, 11).
 *
 * Split out of `PdfViewer` so the pairing, the cover convention and the RTL
 * mirroring can be exercised without the document loading and IPC plumbing the
 * viewer needs — and so the browser harness can drive it directly.
 *
 * The two pages are **flush at the top** of the row and aligned along their
 * outer edges, which is how a book sits. Centring them vertically would make
 * every spread look subtly different as pages differ in height, and pinning the
 * inner edges instead would shear the row.
 */
export function SpreadSurface({
  document: doc,
  sizes,
  page,
  pageCount,
  zoom,
  rotation = 0,
  autoRotate = false,
  tint = 'none',
  rtl = false,
  annotationsByPage,
  selectedAnnotationId,
  highlightsByPage,
  wordHighlightsByPage,
  focusParagraphByPage,
  onParagraphs,
  onTextMap,
}: SpreadSurfaceProps) {
  // Memoised so it can be a dependency of the layout memos below; a fresh
  // closure each render would invalidate them every time.
  const turnFor = useCallback(
    (size: PageSize) => effectiveRotation(size, rotation, autoRotate),
    [rotation, autoRotate],
  );

  const pair = useMemo(
    () =>
      spreadFor(page, {
        totalPages: pageCount,
        rtl,
        // A landscape first page is a wrap-around cover and shares its spread
        // with page 2. Only decidable once geometry exists.
        coverSpread: sizes[0] ? sizes[0].width > sizes[0].height : false,
      }),
    [page, pageCount, rtl, sizes],
  );

  /**
   * Width to reserve for an empty slot.
   *
   * The cover spread and the last page of an odd book leave a hole. Reserving
   * the *partner's own* rendered width is what keeps the slots aligned; leaving
   * the hole out entirely would slide the remaining page across the window on
   * every turn.
   */
  const emptySlotWidth = useMemo(() => {
    const partner = pair.left ?? pair.right;
    if (partner === null) return 0;
    const size = sizes[partner - 1];
    if (!size) return 0;
    return rotatedSize(size, turnFor(size)).width * zoom;
  }, [pair, sizes, turnFor, zoom]);

  /**
   * Feature 35: the book spine between the two pages.
   *
   * Sits exactly where the flex gap used to, so the geometry fit-width math
   * (which reserves `SPREAD_GUTTER_PX`) is unchanged — but it is now a visible
   * gutter with a gradient rather than empty space, which is what makes a
   * spread read as a *book* rather than as two pages floating near each
   * other. Only rendered when at least one slot is real: an entirely empty
   * spread has nothing to divide.
   */
  const showGutter = pair.left !== null || pair.right !== null;

  return (
    // No padding here: the host owns it. Fit-width computes its scale from the
    // host's content box, and padding applied both inside and outside would
    // over-allocate by the padding twice — producing a spread that overflows.
    <div className="scrollbar-slim h-full overflow-auto bg-muted/30">
      {/*
        Centring the *inner* row rather than the scroll container's children.

        `justify-center` on the scroller overflows in both directions and the
        left overflow is unreachable — page one becomes unscrollable. `margin:
        auto` on a `min-w-max` row centres only when the spread fits, and left
        overflows otherwise, so the reader always starts at the first page.

        `min-w-max` keeps pages at their true rendered size rather than letting
        flex shrink them; fit-width is what scales them down, deliberately.
      */}
      <div className="flex min-w-max items-start" style={{ margin: 'auto' }}>
        {[pair.left, pair.right].map((slot, i) => (
          <Fragment key={i}>
            {i === 1 && showGutter && (
              // Feature 35. The spine: darkest at the fold, fading to nothing at
              // both page edges. `alignSelf: stretch` makes it full height even
              // though the row aligns its items to the start.
              <div
                data-testid="spread-gutter"
                aria-hidden
                className="spread-gutter"
                style={{
                  width: SPREAD_GUTTER_PX,
                  alignSelf: 'stretch',
                  background:
                    'linear-gradient(to right, rgba(0, 0, 0, 0) 0%, rgba(0, 0, 0, 0.16) 38%, rgba(0, 0, 0, 0.32) 50%, rgba(0, 0, 0, 0.16) 62%, rgba(0, 0, 0, 0) 100%)',
                }}
              />
            )}
            {slot === null ? (
              <div style={{ width: emptySlotWidth }} aria-hidden />
            ) : (
              <PdfPage
                key={slot}
                document={doc}
                pageNumber={slot}
                zoom={zoom}
                // Per page, so auto-rotation can stand a landscape page upright
                // without standing the whole document up.
                rotation={sizes[slot - 1] ? turnFor(sizes[slot - 1]) : rotation}
                tint={tint}
                annotations={annotationsByPage?.get(slot) ?? EMPTY_ANNOTATIONS}
                selectedAnnotationId={selectedAnnotationId}
                highlight={highlightsByPage?.get(slot) ?? EMPTY_HIGHLIGHTS}
                wordHighlight={wordHighlightsByPage?.get(slot) ?? null}
                focusParagraph={focusParagraphByPage?.get(slot) ?? null}
                onParagraphs={(boundaries) => onParagraphs?.(slot, boundaries)}
                onTextMap={(map) => onTextMap?.(slot, map)}
                className="relative overflow-hidden rounded-sm bg-white shadow-lg"
              />
            )}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

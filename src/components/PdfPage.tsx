import { useEffect, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { PageViewport } from 'pdfjs-dist/types/src/display/display_utils';
import { PdfPageCanvas } from '@/components/PdfPageCanvas';
import { PdfTextLayer } from '@/components/PdfTextLayer';
import { AnnotationLayer } from '@/components/AnnotationLayer';
import { PAGE_ATTRIBUTE } from '@/lib/selection';
import type { CharSpan } from '@/lib/narration';
import type { MarkedItem, ParagraphBoundary, TextMap } from '@/lib/textMap';
import { normalizeRotation } from '@/lib/rotation';
import { pageHasImages } from '@/lib/pdf';
import { TINT_CLASS, type PageTint } from '@/lib/pageTint';
import { pageShadowClass } from '@/lib/appearance';
import { useAppearance } from '@/store/appearance';
import type { Annotation } from '@/lib/annotations';

export type { PageTint };

export interface PdfPageProps {
  document: PDFDocumentProxy;
  /** 1-based page number. */
  pageNumber: number;
  zoom: number;
  /**
   * Remap the page's colours so it sits in the surrounding theme.
   *
   * A PDF is authored for white paper: its glyphs are near-black on white, and
   * painting it verbatim into a dark theme is a sheet of white light in a dark
   * room — genuinely painful to read at night and enough to make OLED themes
   * useless. Inverting the luminance keeps the document's own contrast structure
   * while moving it onto the theme's background.
   *
   * Applied to the *page box*, not the canvas alone, so the text layer is
   * filtered identically and stays exactly where the glyphs are.
   */
  tint?: PageTint;
  /**
   * Extra rotation on top of the page's own `/Rotate` (features 20–22).
   *
   * Applied to the viewport, which is what makes the page box, the canvas and
   * the text layer agree. Rotation that only reached the canvas would leave the
   * text layer laid out against unrotated dimensions.
   */
  rotation?: number;
  /**
   * Annotations to paint on this page (features 451–455).
   *
   * Passed in rather than read from a store: the page then knows nothing about
   * annotations beyond the list it is handed, and a page rendered both in the
   * reading surface and in a thumbnail cannot show two different states.
   */
  annotations?: Annotation[];
  /** Id of the annotation the reader has targeted, drawn with an outline. */
  selectedAnnotationId?: string | null;
  /**
   * The runs to paint as the sentence being read aloud (feature 296).
   *
   * The items are the text layer's own runs, chosen by the page's map — see
   * `@/lib/textMap`. They are painted *on* the runs rather than on an overlay
   * above them, because the runs are already positioned exactly on the glyphs
   * and an overlay would drift at a rotation and at a substituted font.
   */
  highlight?: MarkedItem[];
  /** The run to paint in the karaoke colour: the word being spoken (297, 298). */
  wordHighlight?: MarkedItem | null;
  /**
   * The paragraph to leave undimmed; everything else is dimmed (feature 144).
   *
   * A character range in the page's plain text, not a paragraph index: the
   * range says which characters are being read, and the dim is applied to the
   * runs that fall outside it.
   */
  focusParagraph?: CharSpan | null;
  /** The paragraph boundaries of this page, for the typewriter and paragraph scrolls. */
  onParagraphs?: (boundaries: ParagraphBoundary[]) => void;
  /** The page's map, once the text layer has built it. */
  onTextMap?: (map: TextMap) => void;
  /**
   * Height to reserve before the page resolves.
   *
   * The scroll view has already measured every page, so passing it keeps the
   * placeholder exactly the right size and stops the document from jumping as
   * pages stream in.
   */
  placeholderHeight?: number;
  className?: string;
}

/**
 * One rendered page: a canvas, an annotation layer and a text layer on top.
 *
 * Every view (single page and continuous scroll, with or without a spread)
 * renders pages only through here. Two implementations of "a page" is how HiDPI
 * blur, a stale text layer and a mismatched selection box end up happening in one
 * mode and not the other.
 *
 * The box is sized from the same viewport object all three children receive, so
 * the transparent text sits on the painted glyphs exactly — a text layer that is
 * even a pixel off turns every copy and selection into a subtly wrong answer.
 *
 * Stack order, bottom to top: canvas, annotations, text. Annotations sit *under*
 * the text layer deliberately: above it they would tint the words themselves, and
 * a marked page would read as damaged rather than marked. Below it they tint the
 * paper the words are painted on, which is what highlighting actually is.
 */
export function PdfPage({
  document: doc,
  pageNumber,
  zoom,
  rotation = 0,
  tint = 'none',
  annotations = [],
  selectedAnnotationId = null,
  placeholderHeight,
  className = '',
  highlight = [],
  wordHighlight = null,
  focusParagraph = null,
  onParagraphs,
  onTextMap,
}: PdfPageProps) {
  const [page, setPage] = useState<PDFPageProxy | null>(null);

  /**
   * Whether this page paints images.
   *
   * The decision lives here rather than in the canvas because the tint is applied
   * to the *page box*: that is the element whose filter moves both the painted
   * canvas and the transparent text layer together. Deciding one level down would
   * leave the box filtering the artwork anyway — the filter is what damages it.
   *
   * `undefined` until resolved, and `undefined` means "leave it alone": a brief
   * untinted flash beats holding a blank page while the operator list is read.
   */
  const [hasImages, setHasImages] = useState<boolean | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    setPage(null);

    void doc
      .getPage(pageNumber)
      .then((p) => {
        if (!cancelled) setPage(p);
      })
      .catch(() => {
        // The scroll view already accounts for an unloadable page; there is
        // nothing useful to show for it here.
        if (!cancelled) setPage(null);
      });

    return () => {
      cancelled = true;
    };
  }, [doc, pageNumber]);

  useEffect(() => {
    if (!page) return;
    let cancelled = false;
    setHasImages(undefined);

    void pageHasImages(page).then((found) => {
      if (!cancelled) setHasImages(found);
    });

    return () => {
      cancelled = true;
    };
  }, [page]);

  // Normalised so a stray angle can never reach PDF.js, which throws on one it
  // cannot use.
  const turn = normalizeRotation(rotation);
  const viewport: PageViewport | null = page
    ? page.getViewport({ scale: zoom, rotation: turn })
    : null;

  // Spread rather than written as a literal: `selection.ts` looks this
  // attribute up with the same constant, and two spellings of it is exactly
  // how a text layer ends up unable to tell the reader which page they are on.
  const pageAttr = {
    [PAGE_ATTRIBUTE]: pageNumber,
    // The page's *total* rendered rotation, in degrees.
    //
    // Published by the page rather than read back from PDF.js's own
    // `data-main-rotation`, for two reasons: it is the angle the page is
    // actually drawn at (which is what a mark has to be stored against), and it
    // is available even before the text layer has finished rendering — reading
    // PDF.js's attribute would give 0 for a page whose layer has not arrived,
    // and a mark stored against 0 lands in the wrong place on a turned page.
    'data-page-rotation': turn,
  } as React.HTMLAttributes<HTMLDivElement>;

  /**
   * The tint actually applied.
   *
   * A page carrying images is left in the author's own colours. Recolouring is a
   * filter on finished pixels and cannot tell a photograph from a paragraph, so
   * an inverted illustration is damaged beyond any filter tuning — the pixels are
   * simply wrong by the time the filter sees them.
   */
  const tintClass = hasImages === false ? TINT_CLASS[tint] : '';

  // Feature 911: how hard the page casts a shadow.
  //
  // The shadow is on the page *box*, not on the canvas: the canvas is the
  // painted page and the text layer is a transparent overlay on the same box,
  // so a shadow on the box moves with the zoom and leaves the glyphs alone.
  const shadowClass = pageShadowClass(useAppearance((state) => state.pageShadow));

  if (!page || !viewport) {
    return (
      <div
        className={`${className} ${tintClass} ${shadowClass}`}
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

      {/*
        Features 451–455. Between the canvas (opaque, so nothing below it can be
        seen) and the text layer (must stay on top so selection still works over
        a highlight). Geometry is page fractions, so there is nothing to recompute
        when the reader zooms — and nothing here that could be drawn at the wrong
        scale.
      */}
      <AnnotationLayer
        annotations={annotations}
        rotation={turn}
        selectedId={selectedAnnotationId}
      />

      {/*
        The canvas is the picture and the text layer is the text. Hiding the
        canvas from assistive tech stops the two from being read as duplicates,
        and stops its "Page N" label from masking the actual words.
      */}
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
}

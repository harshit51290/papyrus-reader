import { useCallback, useEffect, useRef } from 'react';
import type { PDFPageProxy } from 'pdfjs-dist';
import type { PageViewport } from 'pdfjs-dist/types/src/display/display_utils';
import { getPdfJs } from '@/lib/pdf';
import { spansOverlap, type CharSpan } from '@/lib/narration';
import {
  buildTextMap,
  paragraphsInMap,
  type MarkedItem,
  type ParagraphBoundary,
  type TextMap,
} from '@/lib/textMap';

export interface PdfTextLayerProps {
  page: PDFPageProxy;
  /** Target viewport; the layer re-lays-out against it when it changes. */
  viewport: PageViewport;
  /**
   * CSS pixels per PDF user unit, used to size the layer box and every run.
   *
   * PDF.js writes `calc(var(--scale-factor) * Npx)` into the spans and the
   * container, so this one custom property *is* the geometry. Setting it to the
   * zoom rather than a derived ratio keeps the text on the canvas pixel for
   * pixel — which is the whole point: this layer is invisible until someone
   * drags a selection across it.
   */
  scaleFactor: number;
  /**
   * The runs to paint as the sentence being read aloud (feature 296).
   *
   * The items are the text layer's own runs, chosen by the page's map — see
   * `@/lib/textMap`. They are painted *on* the runs rather than on an overlay
   * above them, because the runs are already positioned exactly on the glyphs
   * and an overlay would drift at a rotation and at a substituted font.
   */
  highlight?: MarkedItem[];
  /**
   * The run to paint in the karaoke colour: the word being spoken (features
   * 297, 298). Null when the backend reported no word-level position.
   */
  wordHighlight?: MarkedItem | null;
  /**
   * The paragraph to leave undimmed; everything else on the page is dimmed
   * (feature 144).
   *
   * A character range in the page's plain text, not a paragraph index: the
   * range says which characters are being read, and the dim is applied to the
   * runs that fall outside it.
   */
  focusParagraph?: CharSpan | null;
  /**
   * The paragraph boundaries of this page, so a surface can dim a range and
   * scroll to a paragraph (features 145, 146).
   */
  onParagraphs?: (boundaries: ParagraphBoundary[]) => void;
  /**
   * The page's map, once it has been built.
   *
   * Reported because the map is the only thing that knows which text item a
   * character belongs to — and it is built here, from the same items the layer
   * renders, so it cannot disagree with the DOM. Whoever holds the narration
   * state turns a character range into the runs to paint with it.
   */
  onTextMap?: (map: TextMap) => void;
}

/**
 * The text layer's own view of PDF.js's layer.
 *
 * Typed structurally rather than as `TextLayer` so the pdfjs-dist import
 * stays dynamic — see `getPdfJs`.
 */
interface TextLayerLike {
  update: (p: { viewport: PageViewport }) => void;
  cancel: () => void;
  /**
   * One element per text item, in item order.
   *
   * The join key for the map: the map's runs are indexed by the same items,
   * in the same order, so run *n* is element *n*.
   */
  textDivs?: readonly HTMLElement[];
}

/** A run of the text layer, with the item it came from. */
interface RunElement {
  readonly element: HTMLElement;
  readonly itemIndex: number;
}

/** A character range inside one run. */
interface CharRange {
  readonly from: number;
  readonly to: number;
}

/** The marks to paint, as this component last saw them. */
interface Marks {
  readonly highlight: readonly MarkedItem[];
  readonly wordHighlight: MarkedItem | null;
  readonly focusParagraph: CharSpan | null;
}

/**
 * The character range a mark covers inside a run of the given length.
 *
 * `null` for a mark that covers nothing, which is the case for a range that
 * has been clamped away by a stale span.
 */
function markRange(mark: MarkedItem | undefined, length: number): CharRange | null {
  if (mark === undefined) return null;
  if (mark.kind === 'full') return { from: 0, to: length };
  const from = Math.max(0, Math.min(mark.fromChar, length));
  const to = Math.max(from, Math.min(mark.toChar, length));
  if (to <= from) return null;
  return { from, to };
}

/**
 * Paints the marks on one run, splitting it where a mark starts and ends.
 *
 * A sentence that begins in the middle of a run must light only the part it
 * covers, and the honest way to do that is to split the run's text: the
 * covered characters go into one element and the rest into another. The
 * split does not move anything — the outer element is the one PDF.js
 * positioned, and it is left exactly as it was — so the glyphs stay under the
 * words at every zoom level and every rotation.
 */
function paintRun(element: HTMLElement, sentence: CharRange | null, word: CharRange | null): void {
  const domText = element.textContent ?? '';
  const cuts = new Set<number>([0, domText.length]);
  if (sentence) {
    cuts.add(sentence.from);
    cuts.add(sentence.to);
  }
  if (word) {
    cuts.add(word.from);
    cuts.add(word.to);
  }

  const points = [...cuts].sort((a, b) => a - b);
  const nodes: Node[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const from = points[i];
    const to = points[i + 1];
    if (to <= from) continue;

    const inSentence = sentence !== null && from >= sentence.from && to <= sentence.to;
    const inWord = word !== null && from >= word.from && to <= word.to;
    const text = domText.slice(from, to);

    if (!inSentence && !inWord) {
      nodes.push(document.createTextNode(text));
      continue;
    }

    const mark = document.createElement('mark');
    mark.className = [inSentence ? 'narration-mark' : null, inWord ? 'narration-word' : null]
      .filter((name) => name !== null)
      .join(' ');
    /**
     * The text layer's text is transparent so the canvas glyphs show through.
     * A marked piece inherits that — unless the browser's own `mark` styling
     * says otherwise, which it does. Set here rather than left to the
     * stylesheet so a missing stylesheet cannot turn the page black-on-black.
     */
    mark.style.color = 'transparent';
    mark.textContent = text;
    nodes.push(mark);
  }

  element.textContent = '';
  for (const node of nodes) element.appendChild(node);
}

/**
 * Transparent, selectable text laid over a rendered page (features 51–53),
 * and the marks painted on it (features 144, 296–298).
 *
 * The canvas is a picture of the text; this is the text itself. Everything that
 * reads what the user selected — copy (55), define (60), read aloud (59),
 * highlights (451) — starts here, and none of it is possible without this layer.
 *
 * Delegating to PDF.js's own `TextLayer` rather than positioning spans by hand:
 * it already solves font substitution metrics, rotated runs, and the
 * `scaleX` correction that makes a substituted font's glyphs line up with the
 * glyphs painted on the canvas.
 *
 * ## The marks are painted on the runs, not above them
 *
 * The runs are already positioned exactly on the glyphs — the E2E suite proves
 * it at four rotations and two zoom levels — so a mark painted on a run lands
 * on the words. An absolutely-positioned overlay would have to re-derive that
 * geometry, and would be right at one zoom level and wrong at another.
 *
 * The dim is painted on the runs too, and it deliberately does **not** touch
 * the canvas: the canvas carries the painted glyphs, and dimming the page box
 * would dim the paragraph the reader is reading along with everything else.
 */
export function PdfTextLayer({
  page,
  viewport,
  scaleFactor,
  highlight = [],
  wordHighlight = null,
  focusParagraph = null,
  onParagraphs,
  onTextMap,
}: PdfTextLayerProps) {
  /**
   * The page's unrotated size in PDF units, which PDF.js types as a bare
   * `Object`. `index.css` needs it to build the rotation transforms, so it is
   * narrowed here rather than cast at the call site.
   */
  const rawDims = viewport.rawDims as { pageWidth?: number; pageHeight?: number } | undefined;
  const containerRef = useRef<HTMLDivElement>(null);
  /**
   * Kept across zoom changes so the text is extracted once, not re-read.
   * Typed structurally rather than as `TextLayer` so the pdfjs-dist import stays
   * dynamic — see `getPdfJs`.
   */
  const layerRef = useRef<TextLayerLike | null>(null);

  /** The page's plain text and the map onto its runs. */
  const mapRef = useRef<TextMap>({ kind: 'empty' });
  /** The runs PDF.js rendered, with the item each came from. */
  const runsRef = useRef<RunElement[]>([]);
  /** The runs this component has painted on, so the next paint can undo them. */
  const paintedRef = useRef<Set<HTMLElement>>(new Set());
  /** The marks as they were when the last paint ran. */
  const marksRef = useRef<Marks>({ highlight, wordHighlight, focusParagraph });
  /** The paragraph callback, so the page effect can call it without re-running. */
  const onParagraphsRef = useRef(onParagraphs);
  /** The map callback, so the page effect can call it without re-running. */
  const onTextMapRef = useRef(onTextMap);

  useEffect(() => {
    onParagraphsRef.current = onParagraphs;
  }, [onParagraphs]);

  useEffect(() => {
    onTextMapRef.current = onTextMap;
  }, [onTextMap]);

  /**
   * Paints the current marks onto the current runs.
   *
   * Deliberately not a React render: the marks change four times a second
   * while the voice is playing, and re-rendering the layer's DOM would fight
   * PDF.js for ownership of the runs it positioned.
   */
  const paint = useCallback(() => {
    const painted = paintedRef.current;

    // Undo the previous paint first, so a sentence that has been spoken does
    // not stay lit behind the one being spoken now. Replacing the children
    // with one text node undoes the split; the run's own text is unchanged by
    // it, so the text the layer holds is the text PDF.js laid out.
    for (const element of painted) {
      const own = element.textContent ?? '';
      element.textContent = own;
      element.classList.remove('narration-dimmed');
    }
    painted.clear();

    const map = mapRef.current;
    if (map.kind !== 'mapped') return;

    const marks = marksRef.current;
    const sentenceByItem = new Map<number, MarkedItem>();
    for (const mark of marks.highlight) sentenceByItem.set(mark.itemIndex, mark);

    const rangeByItem = new Map<number, CharSpan>();
    for (const run of map.runs) {
      rangeByItem.set(run.itemIndex, {
        start: run.plainStart,
        end: run.plainStart + run.plainLength,
      });
    }

    for (const run of runsRef.current) {
      const element = run.element;
      const length = (element.textContent ?? '').length;

      const sentence = markRange(sentenceByItem.get(run.itemIndex), length);
      const word =
        marks.wordHighlight && marks.wordHighlight.itemIndex === run.itemIndex
          ? markRange(marks.wordHighlight, length)
          : null;

      const range = rangeByItem.get(run.itemIndex);
      const dimmed =
        marks.focusParagraph !== null &&
        range !== undefined &&
        !spansOverlap(marks.focusParagraph, range);

      if (sentence || word) {
        paintRun(element, sentence, word);
        painted.add(element);
      }
      if (dimmed) {
        element.classList.add('narration-dimmed');
        painted.add(element);
      }
    }
  }, []);

  // Create the layer once per page. Text extraction is the expensive part; a
  // zoom change only needs re-layout, which the second effect does.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    /** The painted set, captured so the cleanup closes over this page's runs. */
    const painted = paintedRef.current;

    (async () => {
      try {
        const textContent = await page.getTextContent();
        if (cancelled || !containerRef.current) return;

        /**
         * The map is built from the same items the layer renders, so the
         * offsets it reports and the spans in the DOM cannot disagree.
         */
        const map = buildTextMap(textContent.items);
        mapRef.current = map;

        const { TextLayer } = await getPdfJs();
        if (cancelled) return;

        // A re-run under React StrictMode would otherwise stack a second copy of
        // every span on top of the first.
        container.textContent = '';
        const layer = new TextLayer({
          textContentSource: textContent,
          container,
          viewport,
        });
        layerRef.current = layer;
        await layer.render();
        if (cancelled) return;

        /**
         * The spans PDF.js rendered, in item order.
         *
         * `textDivs` carries one element per text item, including the ones
         * whose text is empty — and an empty run is never put in the document,
         * so the attached elements are exactly the items the map numbered.
         */
        const attached = (layer.textDivs ?? []).filter((element) => element.parentNode !== null);
        runsRef.current = attached.map((element, itemIndex) => ({ element, itemIndex }));

        onParagraphsRef.current?.(paragraphsInMap(map));
        onTextMapRef.current?.(map);
        paint();
      } catch (e) {
        // A page with no text layer (a scan) yields nothing and throws nothing;
        // a genuine failure must not take the canvas down with it.
        console.error('failed to build text layer', e);
      }
    })();

    return () => {
      cancelled = true;
      // Cancel rather than abandon: an in-flight render holds a stream reader.
      layerRef.current?.cancel();
      layerRef.current = null;
      runsRef.current = [];
      painted.clear();
    };
    // `viewport` is intentionally excluded: re-running this effect on zoom would
    // re-extract the page text on every zoom step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  // Zoom: PDF.js already knows how to re-measure and re-place the existing
  // runs, which is far cheaper than throwing them away and re-reading the page.
  useEffect(() => {
    layerRef.current?.update({ viewport });
  }, [viewport]);

  // The marks change while the voice is playing; repaint when they do.
  useEffect(() => {
    marksRef.current = { highlight, wordHighlight, focusParagraph };
    paint();
  }, [highlight, wordHighlight, focusParagraph, paint]);

  return (
    <div
      ref={containerRef}
      className="textLayer"
      // The layer is decoration *visually* but content *semantically*; hiding it
      // from assistive tech would leave the page unreadable, since the canvas is
      // aria-hidden and carries no text.
      aria-label={`Text of page ${page.pageNumber}`}
      style={
        {
          '--scale-factor': scaleFactor,
          // PDF.js sizes this box from the *unrotated* MediaBox and rotates it
          // only by stamping `data-main-rotation`, leaving the transform to us.
          // These are the two lengths `index.css` builds that transform from;
          // without them a turned page paints upright text over a sideways
          // canvas, and every selection reads the wrong words.
          '--page-width': rawDims?.pageWidth ?? 0,
          '--page-height': rawDims?.pageHeight ?? 0,
        } as React.CSSProperties
      }
    />
  );
}

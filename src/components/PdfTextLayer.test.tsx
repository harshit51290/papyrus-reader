import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import type { PDFPageProxy } from 'pdfjs-dist';
import type { PageViewport } from 'pdfjs-dist/types/src/display/display_utils';
import { buildTextMap, itemsForSpan, type MarkedItem } from '@/lib/textMap';

/**
 * The text layer, and the marks painted on it.
 *
 * PDF.js's own `TextLayer` is replaced by a stand-in that does the one thing
 * this component depends on: it renders one `<span>` per text item, in item
 * order, and exposes them as `textDivs`. jsdom has no font metrics and no
 * layout, so the real one cannot measure a glyph here — and the geometry
 * claim (the marks land on the painted words) is proved by the E2E suite in a
 * real browser, not by this file.
 *
 * What is proved here is the join: which run a character range covers, which
 * characters of it are marked, and that the layer's own text is left intact.
 */

/**
 * The stand-in for PDF.js's text layer.
 *
 * Hoisted so the module mock below can reach it: `vi.mock` factories run
 * before the module body.
 */
const { FakeTextLayer } = vi.hoisted(() => {
  class FakeTextLayer {
    /** The elements it rendered, in item order. */
    textDivs: HTMLElement[] = [];

    constructor(
      private readonly options: {
        textContentSource: { items: readonly unknown[] };
        container: HTMLElement;
      },
    ) {}

    async render(): Promise<void> {
      for (const item of this.options.textContentSource.items) {
        if (typeof item !== 'object' || item === null || !('str' in item)) continue;
        const str = item.str;
        if (typeof str !== 'string') continue;

        const element = document.createElement('span');
        element.textContent = str;
        this.textDivs.push(element);
        // An empty run is never put in the document — the same rule PDF.js
        // follows, and the reason the attached spans are exactly the items
        // the map numbered.
        if (str.length > 0) this.options.container.appendChild(element);
      }
    }

    update(): void {}

    cancel(): void {}
  }
  return { FakeTextLayer };
});

vi.mock('@/lib/pdf', () => ({
  getPdfJs: vi.fn(async () => ({ TextLayer: FakeTextLayer })),
  getPageTextContent: vi.fn((page: PDFPageProxy) => page.getTextContent()),
}));

// Imported after the mock so the component picks the stand-in up.
const { PdfTextLayer } = await import('@/components/PdfTextLayer');

afterEach(() => {
  document.body.innerHTML = '';
});

/** A page whose text layer carries the given items. */
function fakePage(items: readonly unknown[]): PDFPageProxy {
  return {
    pageNumber: 1,
    getTextContent: async () => ({ items }),
  } as unknown as PDFPageProxy;
}

const VIEWPORT = {
  scale: 1,
  rotation: 0,
  width: 600,
  height: 800,
  rawDims: { pageWidth: 600, pageHeight: 800 },
} as unknown as PageViewport;

/** The layer's container, once the spans are in it. */
async function layerOf(element: HTMLElement): Promise<HTMLElement> {
  await waitFor(() => expect(element.querySelectorAll('span').length).toBeGreaterThan(0));
  return element.querySelector('.textLayer') as HTMLElement;
}

/** The marks painted inside one run, as their text. */
function markedText(run: Element | null): string[] {
  if (!run) return [];
  return Array.from(run.querySelectorAll('mark')).map((mark) => mark.textContent ?? '');
}

/** The class names painted on one run. */
function classesOf(run: Element | null): string[] {
  if (!run) return [];
  return Array.from(run.querySelectorAll('mark')).map((mark) => mark.className);
}

describe('PdfTextLayer', () => {
  it('renders the page’s text as one span per text item', async () => {
    const { container } = render(
      <PdfTextLayer
        page={fakePage([{ str: 'the' }, { str: 'quick' }])}
        viewport={VIEWPORT}
        scaleFactor={1}
      />,
    );

    const layer = await layerOf(container);
    const spans = layer.querySelectorAll('span');
    expect(spans).toHaveLength(2);
    expect(spans[0].textContent).toBe('the');
    expect(spans[1].textContent).toBe('quick');
  });

  it('leaves the layer untouched when there is nothing to paint', async () => {
    // The geometry the E2E suite measures depends on this: a layer that
    // rewrote its own runs would move the words off the glyphs.
    const { container } = render(
      <PdfTextLayer
        page={fakePage([{ str: 'the' }, { str: 'quick' }])}
        viewport={VIEWPORT}
        scaleFactor={1}
      />,
    );

    const layer = await layerOf(container);
    expect(layer.querySelectorAll('mark')).toHaveLength(0);
    expect(layer.textContent).toBe('thequick');
  });

  it('paints the sentence on the run it covers', async () => {
    const map = buildTextMap([{ str: 'the' }, { str: 'quick' }]);
    const highlight = marksFor(map, { start: 4, end: 9 });

    const { container } = render(
      <PdfTextLayer
        page={fakePage([{ str: 'the' }, { str: 'quick' }])}
        viewport={VIEWPORT}
        scaleFactor={1}
        highlight={highlight}
      />,
    );

    const layer = await layerOf(container);
    await waitFor(() => expect(layer.querySelectorAll('mark')).toHaveLength(1));

    const spans = layer.querySelectorAll('span');
    expect(markedText(spans[0])).toEqual([]);
    expect(markedText(spans[1])).toEqual(['quick']);
    expect(classesOf(spans[1])).toEqual(['narration-mark']);
  });

  it('paints only the covered characters of a run the sentence starts inside', async () => {
    // "quick" starts at 4; a sentence from 6 covers "ick" and nothing else.
    // Painting the whole run would light up a word the voice has not reached.
    const map = buildTextMap([{ str: 'the' }, { str: 'quick' }]);
    const highlight = marksFor(map, { start: 6, end: 9 });

    const { container } = render(
      <PdfTextLayer
        page={fakePage([{ str: 'the' }, { str: 'quick' }])}
        viewport={VIEWPORT}
        scaleFactor={1}
        highlight={highlight}
      />,
    );

    const layer = await layerOf(container);
    await waitFor(() => expect(layer.querySelectorAll('mark')).toHaveLength(1));

    const spans = layer.querySelectorAll('span');
    expect(markedText(spans[1])).toEqual(['ick']);
    // The run's own text is unchanged: the split is a split, not an edit.
    expect(spans[1].textContent).toBe('quick');
  });

  it('paints the word in the karaoke colour', async () => {
    const map = buildTextMap([{ str: 'the' }, { str: 'quick' }]);
    const highlight = marksFor(map, { start: 0, end: 9 });
    const word = marksFor(map, { start: 4, end: 9 })[0] as MarkedItem;

    const { container } = render(
      <PdfTextLayer
        page={fakePage([{ str: 'the' }, { str: 'quick' }])}
        viewport={VIEWPORT}
        scaleFactor={1}
        highlight={highlight}
        wordHighlight={word}
      />,
    );

    const layer = await layerOf(container);
    await waitFor(() => expect(layer.querySelectorAll('mark')).toHaveLength(2));

    const spans = layer.querySelectorAll('span');
    expect(classesOf(spans[0])).toEqual(['narration-mark']);
    // The word is inside the sentence, so it carries both marks; the
    // stylesheet's word rule is the stronger of the two and wins.
    expect(classesOf(spans[1])).toEqual(['narration-mark narration-word']);
  });

  it('takes the old sentence down when a new one starts', async () => {
    const map = buildTextMap([{ str: 'the' }, { str: 'quick' }]);

    const { container, rerender } = render(
      <PdfTextLayer
        page={fakePage([{ str: 'the' }, { str: 'quick' }])}
        viewport={VIEWPORT}
        scaleFactor={1}
        highlight={marksFor(map, { start: 4, end: 9 })}
      />,
    );

    const layer = await layerOf(container);
    await waitFor(() => expect(layer.querySelectorAll('mark')).toHaveLength(1));

    rerender(
      <PdfTextLayer
        page={fakePage([{ str: 'the' }, { str: 'quick' }])}
        viewport={VIEWPORT}
        scaleFactor={1}
        highlight={marksFor(map, { start: 0, end: 3 })}
      />,
    );

    await waitFor(() => {
      const spans = layer.querySelectorAll('span');
      expect(markedText(spans[0])).toEqual(['the']);
      expect(markedText(spans[1])).toEqual([]);
    });
  });

  it('dims every run outside the paragraph being read', async () => {
    const { container } = render(
      <PdfTextLayer
        page={fakePage([{ str: 'the' }, { str: 'quick' }])}
        viewport={VIEWPORT}
        scaleFactor={1}
        focusParagraph={{ start: 4, end: 9 }}
      />,
    );

    const layer = await layerOf(container);
    await waitFor(() => expect(layer.querySelectorAll('.narration-dimmed')).toHaveLength(1));

    const spans = layer.querySelectorAll('span');
    expect(spans[0].classList.contains('narration-dimmed')).toBe(true);
    expect(spans[1].classList.contains('narration-dimmed')).toBe(false);
  });

  it('dims nothing when there is no paragraph being read', async () => {
    const { container } = render(
      <PdfTextLayer
        page={fakePage([{ str: 'the' }, { str: 'quick' }])}
        viewport={VIEWPORT}
        scaleFactor={1}
      />,
    );

    const layer = await layerOf(container);
    expect(layer.querySelectorAll('.narration-dimmed')).toHaveLength(0);
  });

  it('reports the page’s paragraph boundaries', async () => {
    const onParagraphs = vi.fn();
    const { container } = render(
      <PdfTextLayer
        page={fakePage([{ str: 'the' }, { str: 'quick' }])}
        viewport={VIEWPORT}
        scaleFactor={1}
        onParagraphs={onParagraphs}
      />,
    );

    await layerOf(container);
    await waitFor(() => expect(onParagraphs).toHaveBeenCalled());
    expect(onParagraphs).toHaveBeenCalledWith([{ start: 0, end: 9 }]);
  });

  it('reports no paragraphs for a page with no text', async () => {
    const onParagraphs = vi.fn();
    render(
      <PdfTextLayer
        page={fakePage([])}
        viewport={VIEWPORT}
        scaleFactor={1}
        onParagraphs={onParagraphs}
      />,
    );

    await waitFor(() => expect(onParagraphs).toHaveBeenCalled());
    expect(onParagraphs).toHaveBeenCalledWith([]);
  });

  it('reports the page’s map, so the marks can be computed from it', async () => {
    // The map is the only thing that knows which text item a character
    // belongs to, and it is built here from the same items the layer renders.
    const onTextMap = vi.fn();
    const { container } = render(
      <PdfTextLayer
        page={fakePage([{ str: 'the' }, { str: 'quick' }])}
        viewport={VIEWPORT}
        scaleFactor={1}
        onTextMap={onTextMap}
      />,
    );

    await layerOf(container);
    await waitFor(() => expect(onTextMap).toHaveBeenCalled());

    const map = onTextMap.mock.calls[0][0] as ReturnType<typeof buildTextMap>;
    expect(map.kind).toBe('mapped');
    if (map.kind !== 'mapped') throw new Error('expected a mapped page');
    expect(map.text).toBe('the quick');
    expect(map.runs).toHaveLength(2);
  });
});

/** The marks a character range covers on a page. */
function marksFor(
  map: ReturnType<typeof buildTextMap>,
  span: { start: number; end: number },
): MarkedItem[] {
  return itemsForSpan(map, span);
}

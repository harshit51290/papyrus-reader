import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { PdfScrollView } from '@/components/PdfScrollView';
import type { PageSize } from '@/lib/pageGeometry';

/**
 * Geometry arrives as a prop now, so these tests never touch the measurement
 * path — they test layout only, which is the whole job of this component.
 * `pageGeometry.test.ts` covers measuring.
 */

/** One PDF page: 600x800 units, so heights scale linearly with zoom. */
const A4: PageSize = { width: 600, height: 800 };

function makeSizes(count: number, size: PageSize = A4): PageSize[] {
  return Array.from({ length: count }, () => size);
}

/**
 * A document stub: enough for `PdfPage` to render, and countable.
 *
 * `getViewport` honours `scale` the way PDF.js does — height scales with zoom —
 * because a zoom test against a fixed-height stub proves nothing.
 */
function makeDoc(): PDFDocumentProxy {
  return {
    numPages: 1,
    fingerprints: ['test-fingerprint'],
    getPage: vi.fn(async (n: number) => ({
      pageNumber: n,
      getViewport: ({ scale = 1 }: { scale?: number } = {}) => ({
        scale,
        width: A4.width * scale,
        height: A4.height * scale,
      }),
      render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
      cleanup: () => {},
      getTextContent: async () => ({ items: [] }),
    })),
  } as unknown as PDFDocumentProxy;
}

/** The spacer whose height makes the scrollbar truthful. */
function spacer(container: HTMLElement): HTMLElement {
  return container.querySelector('.relative.w-full') as HTMLElement;
}

/** Call count on a stub's `getPage`. */
function getPageCalls(doc: PDFDocumentProxy): number {
  return (doc.getPage as unknown as { mock: { calls: unknown[][] } }).mock.calls.length;
}

beforeEach(() => {
  // jsdom reports zero for clientHeight, which would collapse the visible
  // range to a single page. 800 makes the geometry realistic.
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    value: 800,
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    writable: true,
    value: 0,
  });

  // The scroll handler coalesces work into requestAnimationFrame. Running it
  // synchronously keeps the tests deterministic instead of racing the timer.
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    cb(0);
    return 0;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
});

describe('PdfScrollView', () => {
  it('renders a spacer as tall as the whole document', () => {
    const { container } = render(
      <PdfScrollView document={makeDoc()} sizes={makeSizes(50)} zoom={1} page={1} />,
    );

    // 50 pages x (800 + 16 gap) minus the trailing gap.
    expect(spacer(container).style.height).toBe(`${50 * 816 - 16}px`);
  });

  it('renders only the pages near the viewport', async () => {
    const { container } = render(
      <PdfScrollView document={makeDoc()} sizes={makeSizes(200)} zoom={1} page={1} />,
    );

    await waitFor(() => {
      const canvases = container.querySelectorAll('canvas');
      expect(canvases.length).toBeGreaterThan(0);
      // 200 pages exist; only a handful should be mounted.
      expect(canvases.length).toBeLessThan(12);
    });
  });

  it('reports the page in view as the user scrolls', () => {
    const onPageVisible = vi.fn();
    const { container } = render(
      <PdfScrollView
        document={makeDoc()}
        sizes={makeSizes(20)}
        zoom={1}
        page={1}
        onPageVisible={onPageVisible}
      />,
    );

    // firstElementChild is the outer wrapper; the scroll container is nested
    // inside it, because the progress bar overlays the scroll area.
    const scroller = container.firstElementChild?.firstElementChild as HTMLElement;
    expect(scroller).toBeTruthy();
    // Each page is 800 + 16 gap = 816 tall. y=2000 lands on page 3 (0-based 2).
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 2000 });
    fireEvent.scroll(scroller);

    expect(onPageVisible).toHaveBeenCalledWith(3);
  });

  it('lays out mixed page shapes without losing the gap rhythm', () => {
    // A document that mixes portrait and landscape: the tallest page drives the
    // offsets of everything after it.
    const sizes: PageSize[] = [
      { width: 600, height: 800 },
      { width: 800, height: 600 },
      { width: 600, height: 800 },
    ];
    const { container } = render(
      <PdfScrollView document={makeDoc()} sizes={sizes} zoom={1} page={1} />,
    );

    // Three heights plus a gap between each adjacent pair — `computeLayout`
    // never adds a trailing gap, so there is no phantom strip at the bottom.
    expect(spacer(container).style.height).toBe(`${800 + 600 + 800 + 2 * 16}px`);
  });

  it('recomputes geometry when the zoom changes', () => {
    const doc = makeDoc();
    const sizes = makeSizes(4);
    const { container, rerender } = render(
      <PdfScrollView document={doc} sizes={sizes} zoom={1} page={1} />,
    );
    expect(spacer(container).style.height).toBe(`${4 * 816 - 16}px`);

    rerender(<PdfScrollView document={doc} sizes={sizes} zoom={2} page={1} />);

    // Pages are now 1600 tall: 4 x (1600 + 16) minus the trailing gap.
    expect(spacer(container).style.height).toBe(`${4 * 1616 - 16}px`);
  });

  it('costs no page lookups when the zoom changes', async () => {
    // The whole reason geometry is a prop: this used to re-walk every page.
    const doc = makeDoc();
    const sizes = makeSizes(120);
    const { rerender } = render(<PdfScrollView document={doc} sizes={sizes} zoom={1} page={1} />);

    await waitFor(() => expect(doc.getPage).toHaveBeenCalled());
    const before = getPageCalls(doc);

    rerender(<PdfScrollView document={doc} sizes={sizes} zoom={1.5} page={1} />);
    rerender(<PdfScrollView document={doc} sizes={sizes} zoom={2} page={1} />);

    expect(getPageCalls(doc)).toBe(before);
  });

  it('re-reports the visible page after a zoom change', () => {
    // Zooming keeps the scroll offset, so the page under the viewport changes
    // even though nothing scrolled. Caught in the real app on a 583-page book:
    // the counter kept saying 38 while the screen showed page 30, and a
    // citation taken from the counter named the wrong page.
    const onPageVisible = vi.fn();
    const doc = makeDoc();
    const sizes = makeSizes(200);

    const { container, rerender } = render(
      <PdfScrollView
        document={doc}
        sizes={sizes}
        zoom={1}
        page={1}
        onPageVisible={onPageVisible}
      />,
    );
    const scroller = container.firstElementChild?.firstElementChild as HTMLElement;

    // Park the reader on page 31: 30 pages above, 816 each.
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 30 * 816 });
    fireEvent.scroll(scroller);
    expect(onPageVisible).toHaveBeenLastCalledWith(31);
    onPageVisible.mockClear();

    // Zoom in. Every page doubles in height, so the same pixel offset now sits
    // much *earlier* in the book: page 16, not 31. This drift is invisible
    // until you cite the page you are looking at.
    rerender(
      <PdfScrollView
        document={doc}
        sizes={sizes}
        zoom={2}
        page={31}
        onPageVisible={onPageVisible}
      />,
    );

    // 24640 / 1616 = 15.2 pages down, so the 16th.
    expect(onPageVisible).toHaveBeenCalledWith(16);
  });

  it('does not jump the reader when a zoom re-reports the page', () => {
    // Reporting the page must not be mistaken for a request to scroll to it.
    const doc = makeDoc();
    const sizes = makeSizes(200);
    const scrollTo = vi.fn();

    const { container, rerender } = render(
      <PdfScrollView document={doc} sizes={sizes} zoom={1} page={1} />,
    );
    const scroller = container.firstElementChild?.firstElementChild as HTMLElement;
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 30 * 816 });
    Object.defineProperty(scroller, 'scrollTo', { configurable: true, value: scrollTo });

    rerender(<PdfScrollView document={doc} sizes={sizes} zoom={2} page={1} />);

    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('exposes reading progress to assistive technology', () => {
    render(<PdfScrollView document={makeDoc()} sizes={makeSizes(10)} zoom={1} page={1} />);

    const bar = screen.getByRole('progressbar', { name: 'Reading progress' });
    expect(bar).toHaveAttribute('aria-valuemin', '0');
    expect(bar).toHaveAttribute('aria-valuemax', '100');
    expect(Number(bar.getAttribute('aria-valuenow'))).toBeGreaterThanOrEqual(0);
  });

  it('renders nothing but a zero-height spacer for an unmeasured document', () => {
    // Between open and the first geometry batch, showing a blank pane is better
    // than showing pages at guessed offsets.
    const { container } = render(
      <PdfScrollView document={makeDoc()} sizes={[]} zoom={1} page={1} />,
    );

    expect(spacer(container).style.height).toBe('0px');
  });

  it('honours a partially measured document', () => {
    // The viewer reports sizes in chunks; a partial list must lay out correctly
    // rather than pretending the document has that many pages.
    const { container } = render(
      <PdfScrollView document={makeDoc()} sizes={makeSizes(20)} zoom={1} page={1} />,
    );

    expect(spacer(container).style.height).toBe(`${20 * 816 - 16}px`);
  });

  it('keeps the page geometry honest for an empty document', () => {
    const { container } = render(
      <PdfScrollView document={makeDoc()} sizes={[]} zoom={1} page={1} />,
    );

    expect(spacer(container).style.height).toBe('0px');
    expect(container.querySelectorAll('canvas').length).toBe(0);
  });

  it('scrolls to the requested page when it changes', () => {
    const doc = makeDoc();
    const scrollTo = vi.fn();
    const { container, rerender } = render(
      <PdfScrollView document={doc} sizes={makeSizes(30)} zoom={1} page={1} />,
    );

    const scroller = container.firstElementChild?.firstElementChild as HTMLElement;
    Object.defineProperty(scroller, 'scrollTo', { configurable: true, value: scrollTo });

    rerender(<PdfScrollView document={doc} sizes={makeSizes(30)} zoom={1} page={12} />);

    // Page 12 is 11 pages up, each 816 tall.
    expect(scrollTo).toHaveBeenCalledWith({ top: 11 * 816, behavior: 'auto' });
  });
});

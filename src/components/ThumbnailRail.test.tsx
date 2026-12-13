import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { ThumbnailRail } from '@/components/ThumbnailRail';
import type { PageSize } from '@/lib/pageGeometry';
import { THUMBNAIL_MARKER_HEIGHT } from '@/lib/thumbnails';

/**
 * The rail virtualises on the same layout engine as continuous scroll, and the
 * properties that matter are: it does not mount a canvas per page, it knows
 * which page the reader is on, and clicking navigates.
 */

const PORTRAIT: PageSize = { width: 600, height: 800 };

function sizes(count: number, size: PageSize = PORTRAIT): PageSize[] {
  return Array.from({ length: count }, () => size);
}

function makeDoc(pageCount: number): PDFDocumentProxy {
  return {
    numPages: pageCount,
    fingerprints: ['fp'],
    getPage: vi.fn(async (n: number) => ({
      pageNumber: n,
      getViewport: ({ scale = 1 }: { scale?: number } = {}) => ({
        scale,
        width: PORTRAIT.width * scale,
        height: PORTRAIT.height * scale,
      }),
      render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
      cleanup: () => {},
      getTextContent: async () => ({ items: [] }),
    })),
  } as unknown as PDFDocumentProxy;
}

function renderRail(props: Partial<React.ComponentProps<typeof ThumbnailRail>> = {}) {
  const onNavigate = vi.fn<(page: number) => void>();
  const onResize = vi.fn<(width: number) => void>();
  const onClose = vi.fn();

  const view = render(
    <ThumbnailRail
      document={makeDoc(200)}
      sizes={sizes(200)}
      page={1}
      width={184}
      onNavigate={onNavigate}
      onResize={onResize}
      onClose={onClose}
      {...props}
    />,
  );

  return { onNavigate, onResize, onClose, container: view.container, view };
}

beforeEach(() => {
  // jsdom reports zero for clientHeight, which would collapse the rail's
  // visible range to a single thumbnail.
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    value: 600,
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    writable: true,
    value: 0,
  });
});

describe('page markers (feature 149)', () => {
  it('marks a bookmarked page', () => {
    renderRail({ bookmarkCounts: new Map([[4, 1]]) });
    expect(screen.getByTestId('rail-bookmark-4')).toBeInTheDocument();
  });

  it('marks an annotated page', () => {
    renderRail({ annotationCounts: new Map([[4, 3]]) });
    expect(screen.getByTestId('rail-annotation-4')).toBeInTheDocument();
  });

  it('leaves an unmarked page alone', () => {
    renderRail({ bookmarkCounts: new Map([[4, 1]]), annotationCounts: new Map([[4, 1]]) });
    expect(screen.queryByTestId('rail-bookmark-5')).not.toBeInTheDocument();
    expect(screen.queryByTestId('rail-annotation-5')).not.toBeInTheDocument();
  });

  it('marks both kinds on a page that has each', () => {
    // "This page has three highlights" and "this page is bookmarked" are
    // different facts; a reader asking which is which should not have to guess
    // from one merged glyph.
    renderRail({ bookmarkCounts: new Map([[4, 1]]), annotationCounts: new Map([[4, 3]]) });
    expect(screen.getByTestId('rail-bookmark-4')).toBeInTheDocument();
    expect(screen.getByTestId('rail-annotation-4')).toBeInTheDocument();
  });

  it('ignores a page with a zero count', () => {
    // A zero in the map is not "unknown" — it is none, and a marker would claim
    // there is something there.
    renderRail({ bookmarkCounts: new Map([[4, 0]]) });
    expect(screen.queryByTestId('rail-bookmark-4')).not.toBeInTheDocument();
  });

  it('marks nothing when no counts are supplied', () => {
    // The rail is used without them in places; an absent map is empty, not an
    // error, and must not mark every page.
    renderRail();
    expect(screen.queryByTestId('rail-bookmark-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('rail-annotation-1')).not.toBeInTheDocument();
  });

  it('leaves the slot height the same whether a page is marked or not', () => {
    // Reserving the marker strip conditionally would make the rail's offsets
    // depend on the document's *contents*, so starring a page at the top would
    // shift every thumbnail below it.
    renderRail({ bookmarkCounts: new Map([[1, 1]]) });
    const marked = screen.getByTestId('rail-bookmark-1');
    expect(marked.parentElement).toHaveStyle({ height: `${THUMBNAIL_MARKER_HEIGHT}px` });
  });
});

describe('ThumbnailRail', () => {
  it('is labelled and reports the current position', () => {
    renderRail({ page: 7 });

    expect(screen.getByRole('navigation', { name: 'Page thumbnails' })).toBeInTheDocument();
    expect(screen.getByText('7 / 200')).toBeInTheDocument();
  });

  it('mounts only a window of thumbnails, not one per page', async () => {
    const doc = makeDoc(583);
    renderRail({ document: doc, sizes: sizes(583), page: 1 });

    await waitFor(() => {
      const thumbs = screen.getAllByRole('button', { name: /^Go to page \d+$/ });
      expect(thumbs.length).toBeGreaterThan(0);
      // 583 pages exist; a rail that rendered them all would be unusable.
      expect(thumbs.length).toBeLessThan(20);
    });
  });

  it('does not ask for pages outside the visible window', async () => {
    const doc = makeDoc(583);
    renderRail({ document: doc, sizes: sizes(583), page: 1 });

    await waitFor(() => expect(doc.getPage).toHaveBeenCalled());
    const requested = (doc.getPage as unknown as { mock: { calls: number[][] } }).mock.calls.map(
      ([n]) => n as number,
    );

    // The whole point of lazy loading: page 500 is never fetched to build the
    // top of the rail.
    expect(Math.max(...requested)).toBeLessThan(20);
  });

  it('navigates when a thumbnail is clicked', async () => {
    const { onNavigate } = renderRail({ page: 1 });

    await userEvent.click(screen.getByRole('button', { name: 'Go to page 3' }));

    expect(onNavigate).toHaveBeenCalledWith(3);
  });

  it('marks the current page for assistive technology', () => {
    renderRail({ page: 4 });

    const current = screen.getByRole('button', { name: 'Go to page 4' });
    expect(current).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('button', { name: 'Go to page 5' })).not.toHaveAttribute(
      'aria-current',
    );
  });

  it('renders a canvas for thumbnails it has loaded', async () => {
    const { container } = renderRail({ page: 1 });

    await waitFor(() => {
      expect(container.querySelectorAll('canvas').length).toBeGreaterThan(0);
    });
  });

  it('closes on request', async () => {
    const { onClose } = renderRail();

    await userEvent.click(screen.getByRole('button', { name: 'Hide thumbnails' }));

    expect(onClose).toHaveBeenCalled();
  });

  it('exposes a keyboard-operable resize handle (feature 25)', async () => {
    const { onResize } = renderRail({ width: 184 });
    const handle = screen.getByRole('separator', { name: 'Resize thumbnails' });

    expect(handle).toHaveAttribute('aria-valuenow', '184');
    expect(handle).toHaveAttribute('aria-valuemin');
    expect(handle).toHaveAttribute('aria-valuemax');

    handle.focus();
    // Dragging the left edge of a right-hand rail wider means moving left.
    await userEvent.keyboard('{ArrowLeft}');
    expect(onResize).toHaveBeenCalledWith(192);

    await userEvent.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(onResize).toHaveBeenLastCalledWith(184 + 32);
  });

  it('resizes by dragging the edge', () => {
    const { onResize } = renderRail({ width: 184 });

    const handle = screen.getByRole('separator', { name: 'Resize thumbnails' });
    handle.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, clientX: 400, clientY: 300 }),
    );
    // The rail grows as the pointer moves left.
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 340, clientY: 300 }));

    expect(onResize).toHaveBeenCalledWith(184 + 60);

    window.dispatchEvent(new PointerEvent('pointerup'));
    // Listeners are removed, so further movement does nothing.
    onResize.mockClear();
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 200, clientY: 300 }));
    expect(onResize).not.toHaveBeenCalled();
  });

  it('resizes when the rail is dragged wider, since it sits on the right', () => {
    const { onResize } = renderRail({ width: 100 });

    const handle = screen.getByRole('separator', { name: 'Resize thumbnails' });
    handle.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, clientX: 400, clientY: 300 }),
    );
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 380, clientY: 300 }));

    expect(onResize).toHaveBeenCalledWith(120);
  });

  it('handles a document with a single page', () => {
    renderRail({ sizes: sizes(1), page: 1 });

    expect(screen.getByRole('button', { name: 'Go to page 1' })).toBeInTheDocument();
    expect(screen.getByText('1 / 1')).toBeInTheDocument();
  });

  it('handles an unmeasured document without laying out a broken rail', () => {
    renderRail({ sizes: [] });

    expect(screen.getByRole('navigation', { name: 'Page thumbnails' })).toBeInTheDocument();
    expect(screen.getByText('1 / 0')).toBeInTheDocument();
  });

  it('follows the reader when they jump deep into the document', async () => {
    const doc = makeDoc(583);
    const scrollTo = vi.fn();

    const { container, rerender } = render(
      <ThumbnailRail
        document={doc}
        sizes={sizes(583)}
        page={1}
        width={184}
        onNavigate={vi.fn()}
        onResize={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const scroller = container.querySelector('.scrollbar-slim') as HTMLElement;
    Object.defineProperty(scroller, 'scrollTo', { configurable: true, value: scrollTo });

    rerender(
      <ThumbnailRail
        document={doc}
        sizes={sizes(583)}
        page={400}
        width={184}
        onNavigate={vi.fn()}
        onResize={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => expect(scrollTo).toHaveBeenCalled());
    const top = (scrollTo.mock.calls[0][0] as { top: number }).top;
    expect(top).toBeGreaterThan(0);
  });
});

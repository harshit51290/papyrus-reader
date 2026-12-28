import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { PdfViewer } from '@/components/PdfViewer';
import type { LayoutMode } from '@/store/reader';

/**
 * Which surface the reading surface mounts, per layout combination (6, 7, 9, 10).
 *
 * jsdom has no layout, so this cannot assert geometry — the real geometry of each
 * surface is pinned by `e2e/viewer.spec.ts` in Chromium. What it *can* pin, and
 * what is pinned nowhere else, is the decision itself: which component renders
 * for a given combination, and what the fit arithmetic is handed. That decision
 * is the thing layout mode exists to express, and it is currently scattered
 * across a `paired` boolean, a padding ternary and a three-way surface choice.
 */

const PORTRAIT = { width: 600, height: 800 };
const PAGE_COUNT = 10;

/** A legible jsdom stand-in for the measured reading area, in CSS px. */
const AREA_WIDTH = 1244;
const AREA_HEIGHT = 800;

/**
 * A document stub with enough shape for `PdfPage` to render.
 *
 * `getViewport` honours `scale` the way PDF.js does, because a fit assertion
 * against a fixed-size stub would prove nothing.
 */
function makeDoc(): PDFDocumentProxy {
  return {
    numPages: PAGE_COUNT,
    fingerprints: ['viewer-test'],
    destroy: vi.fn(async () => {}),
    getPage: vi.fn(async (n: number) => ({
      pageNumber: n,
      getViewport: ({ scale = 1, rotation = 0 }: { scale?: number; rotation?: number } = {}) => {
        const turned = rotation === 90 || rotation === 270;
        return {
          scale,
          rotation,
          width: (turned ? PORTRAIT.height : PORTRAIT.width) * scale,
          height: (turned ? PORTRAIT.width : PORTRAIT.height) * scale,
          // The text layer reads the *unrotated* box off `rawDims`; without it
          // PDF.js logs and bails on every page.
          rawDims: {
            pageWidth: PORTRAIT.width,
            pageHeight: PORTRAIT.height,
            viewWidth: PORTRAIT.width,
            viewHeight: PORTRAIT.height,
          },
          transform: [1, 0, 0, -1, 0, (turned ? PORTRAIT.width : PORTRAIT.height) * scale],
        };
      },
      render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
      cleanup: () => {},
      getTextContent: async () => ({ items: [] }),
      getOperatorList: async () => ({ fnArray: [] }),
    })),
  } as unknown as PDFDocumentProxy;
}

vi.mock('@/lib/pdf', async () => {
  const actual = await vi.importActual<typeof import('@/lib/pdf')>('@/lib/pdf');
  return {
    ...actual,
    // The one boundary a unit test cannot cross: PDF.js needs a real worker.
    // Everything downstream of the loaded proxy is the real code path.
    openDocument: vi.fn(async () => makeDoc()),
    openDocumentTask: vi.fn(() => ({ promise: Promise.resolve(makeDoc()), cancel: vi.fn() })),
    getPageTextContent: vi.fn((page: PDFPageProxy) => page.getTextContent()),
  };
});

/** Rendered page numbers, in DOM order. */
function renderedPages(): number[] {
  return screen
    .queryAllByRole('group')
    .map((el) => Number(el.getAttribute('aria-label')?.replace('Page ', '')))
    .filter((n) => Number.isFinite(n));
}

/** The scroll view's progress bar, which only continuous scroll mounts. */
function hasScrollView(container: HTMLElement): boolean {
  return container.querySelector('[aria-label="Reading progress"]') !== null;
}

/**
 * The reserved (aria-hidden) empty slots a spread leaves for the cover.
 *
 * Only `SpreadSurface` reserves one, so its presence is what tells a spread
 * apart from a lone page — the page count alone does not, because the scroll
 * view also renders several.
 *
 * The height test matters: `PdfPage` renders an `aria-hidden` placeholder with a
 * width *and* a height until the page resolves, and under load it is still there
 * when the assertion runs. A reserved slot is sized on width alone, so that is
 * what distinguishes the two.
 */
function emptySlots(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('div[aria-hidden="true"]')).filter(
    (el) =>
      el.children.length === 0 &&
      el.style.width !== '' &&
      el.style.height === '' &&
      // Feature 35. The spine between spread pages is also an aria-hidden,
      // fixed-width, childless div; it is not a reserved slot.
      el.getAttribute('data-testid') !== 'spread-gutter',
  );
}

/** Render and wait for the document to load and paint at least one page. */
async function renderViewer(props: Partial<React.ComponentProps<typeof PdfViewer>> = {}) {
  const onZoomResolved = vi.fn<(zoom: number) => void>();
  const result = render(
    <PdfViewer
      source={{ data: new Uint8Array([1, 2, 3]) }}
      page={2}
      zoom={1}
      onZoomResolved={onZoomResolved}
      {...props}
    />,
  );
  await waitFor(() => expect(screen.queryByText('Opening document…')).toBeNull());
  await waitFor(() => expect(renderedPages().length).toBeGreaterThan(0));
  return { ...result, onZoomResolved };
}

/** The measured reading area, in CSS px. */

/**
 * Render and wait for the document to load.
 *
 * Separate from {@link renderViewer} because that one waits for a *page* to
 * paint, and the overview never paints one: its tiles go through `PageThumbnail`,
 * which is canvas only. Waiting for a page there would time out on a surface
 * that is working exactly as intended.
 */
async function renderLoaded(props: Partial<React.ComponentProps<typeof PdfViewer>> = {}) {
  const onZoomResolved = vi.fn<(zoom: number) => void>();
  const result = render(
    <PdfViewer
      source={{ data: new Uint8Array([1, 2, 3]) }}
      page={2}
      zoom={1}
      onZoomResolved={onZoomResolved}
      {...props}
    />,
  );
  await waitFor(() => expect(screen.queryByText('Opening document…')).toBeNull());
  return { ...result, onZoomResolved };
}

/**
 * Named layouts, so each test says which strategy it is about.
 *
 * Under the old three-boolean API a test passed `viewMode` plus `spread` plus
 * `rtl` and the viewer quietly ignored whichever combination was illegal. Here
 * there is no such combination to spell, so a test cannot accidentally pin the
 * papering-over instead of the behaviour.
 */
const SINGLE: LayoutMode = { kind: 'page', spread: false, rtl: false };
const SPREAD: LayoutMode = { kind: 'page', spread: true, rtl: false };
const SPREAD_RTL: LayoutMode = { kind: 'page', spread: true, rtl: true };
const SCROLL: LayoutMode = { kind: 'continuous' };
const OVERVIEW: LayoutMode = { kind: 'overview' };

beforeEach(() => {
  // jsdom reports zero for both, which would collapse the measured area and
  // make every fit mode resolve to null. A4-ish numbers keep the arithmetic
  // legible: a page is 600 units wide, the area 1244 px.
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    value: AREA_WIDTH,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    value: AREA_HEIGHT,
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    writable: true,
    value: 0,
  });
});

describe('PdfViewer — surface selection', () => {
  it('mounts the scroll view for continuous scroll', async () => {
    const { container } = await renderViewer({ layout: SCROLL });

    // Several pages and a progress bar: the scroll view, not a lone page.
    expect(hasScrollView(container)).toBe(true);
    expect(renderedPages().length).toBeGreaterThan(1);
  });

  it('mounts exactly one page for single-page view', async () => {
    const { container } = await renderViewer({
      layout: { kind: 'page', spread: false, rtl: false },
    });

    expect(hasScrollView(container)).toBe(false);
    expect(renderedPages()).toEqual([2]);
  });

  it('mounts the pair for a spread', async () => {
    const { container } = await renderViewer({ layout: SPREAD });

    expect(hasScrollView(container)).toBe(false);
    expect(renderedPages()).toEqual([2, 3]);
  });

  it('reserves the empty slot a lone cover leaves', async () => {
    // Page 1 has no partner, so the spread keeps a slot open beside it. Without
    // that the cover slides across the window on every turn.
    const { container } = await renderViewer({ layout: SPREAD, page: 1 });

    expect(renderedPages()).toEqual([1]);
    expect(emptySlots(container)).toHaveLength(1);
  });

  it('mirrors the pair for a right-to-left spread', async () => {
    await renderViewer({ layout: SPREAD_RTL });

    expect(renderedPages()).toEqual([3, 2]);
  });

  it('renders one page per row, never a mirrored pair', async () => {
    // The claim the union now makes structurally rather than by convention:
    // continuous scroll has no spread, so nothing about the surface can pair.
    // Pages mount asynchronously, so settle before reading them.
    const { container } = await renderViewer({ layout: SCROLL });

    expect(hasScrollView(container)).toBe(true);
    expect(emptySlots(container)).toHaveLength(0);

    await waitFor(() => expect(renderedPages().length).toBeGreaterThan(1));
    const pages = renderedPages();

    // Consecutive and ascending - never a mirrored pair like [3, 2].
    expect(pages).toEqual([...pages].sort((a, b) => a - b));
    expect(new Set(pages).size).toBe(pages.length);
  });
});

describe('PdfViewer — the overview strategy (feature 84)', () => {
  it('mounts the grid, and no reading surface', async () => {
    const { container } = await renderLoaded({ layout: OVERVIEW });

    await waitFor(() =>
      expect(screen.getByRole('grid', { name: 'All pages' })).toBeInTheDocument(),
    );
    // The grid is a navigation surface. A reader left on screen underneath it
    // would be a second reader with half the tools.
    expect(hasScrollView(container)).toBe(false);
    expect(container.querySelector('.textLayer')).toBeNull();
  });

  it('withholds the side rails, which are three answers to one question', async () => {
    const { container } = await renderLoaded({ layout: OVERVIEW, thumbnailsOpen: true });

    await waitFor(() =>
      expect(screen.getByRole('grid', { name: 'All pages' })).toBeInTheDocument(),
    );
    // A thumbnail rail and a minimap either side of a grid of every page is the
    // reader asking "where am I" three times.
    expect(container.querySelector('[aria-label="Scroll minimap"]')).toBeNull();
  });

  it('reports no scale, because nothing on it is the reader’s zoom', async () => {
    const { onZoomResolved } = await renderLoaded({ layout: OVERVIEW, zoom: 2 });

    await waitFor(() =>
      expect(screen.getByRole('grid', { name: 'All pages' })).toBeInTheDocument(),
    );
    // The toolbar percentage has to be something. A grid sizes its own tiles, so
    // there is no scale to report and 100% is the least false thing it can say.
    await waitFor(() => expect(onZoomResolved).toHaveBeenLastCalledWith(1));
  });

  it('opens a page *and* leaves, through one callback', async () => {
    const onOpenPageFromOverview = vi.fn<(page: number) => void>();
    const onNavigatePage = vi.fn<(page: number) => void>();
    const onLeaveOverview = vi.fn();

    await renderLoaded({
      layout: OVERVIEW,
      onOpenPageFromOverview,
      onNavigatePage,
      onLeaveOverview,
    });
    await waitFor(() =>
      expect(screen.getByRole('grid', { name: 'All pages' })).toBeInTheDocument(),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Go to page 2' }));

    // Deliberately not `onNavigatePage`: the grid's promise is "take me there",
    // and wiring it to the plain navigate callback would leave the reader
    // staring at the grid wondering why nothing happened.
    expect(onOpenPageFromOverview).toHaveBeenCalledWith(2);
    expect(onNavigatePage).not.toHaveBeenCalled();
  });
});

describe('PdfViewer — padding belongs to the measured element', () => {
  it('pads a page view and leaves continuous scroll edge to edge', async () => {
    // Both rails off, so this measures the padding rather than the gap the rail
    // wrapper puts in. The minimap is on by default, and leaving it on would put
    // a flex row around the page and hide the very class under test.
    const paged = await renderViewer({ layout: SINGLE, minimapOpen: false, thumbnailsOpen: false });
    expect(paged.container.firstElementChild?.className).toContain('p-6');

    paged.unmount();

    const scrolled = await renderViewer({
      layout: SCROLL,
      minimapOpen: false,
      thumbnailsOpen: false,
    });
    expect(scrolled.container.firstElementChild?.className).not.toContain('p-6');
  });
});

describe('PdfViewer — fit arithmetic per layout (features 15, 16)', () => {
  // The exact measured width depends on the environment's font metrics, so the
  // decisions are asserted relative to each other. jsdom cannot prove geometry;
  // e2e/viewer.spec.ts pins the real numbers in Chromium.
  const lastZoom = async (props: Parameters<typeof renderViewer>[0]): Promise<number> => {
    const { onZoomResolved, unmount } = await renderViewer(props);
    // The zoom callback lands after the first paint. Wait for it instead of
    // reading an empty call list, and unmount so measurements from one layout
    // cannot leak into the next one on a slow runner.
    await waitFor(() => expect(onZoomResolved).toHaveBeenCalled());
    const calls = vi.mocked(onZoomResolved).mock.calls;
    const zoom = calls[calls.length - 1]?.[0] as number;
    unmount();
    return zoom;
  };

  const single = { kind: 'page' as const, spread: false, rtl: false };
  const spread = { kind: 'page' as const, spread: true, rtl: false };

  it('scales a single page to the available width', async () => {
    const zoom = await lastZoom({ layout: single, fitMode: 'width' });
    expect(Number.isFinite(zoom)).toBe(true);
    expect(zoom).toBeGreaterThan(0);
  });

  it('splits the width between two spread pages minus the gutter', async () => {
    const onePage = await lastZoom({ layout: single, fitMode: 'width' });
    const twoPages = await lastZoom({ layout: spread, fitMode: 'width' });
    expect(twoPages).toBeGreaterThan(0);
    expect(twoPages).toBeLessThan(onePage);
  });

  it('does not halve the width while scrolling continuously', async () => {
    const onePage = await lastZoom({ layout: single, fitMode: 'width' });
    const continuous = await lastZoom({ layout: { kind: 'continuous' }, fitMode: 'width' });
    expect(continuous).toBeCloseTo(onePage, 5);
  });

  it('fits the whole page against the shorter axis', async () => {
    const byWidth = await lastZoom({ layout: single, fitMode: 'width' });
    const byPage = await lastZoom({ layout: single, fitMode: 'page' });
    expect(byPage).toBeGreaterThan(0);
    expect(byPage).toBeLessThanOrEqual(byWidth);
  });

  it('compares height once, not once per page, in a spread', async () => {
    const onePage = await lastZoom({ layout: single, fitMode: 'page' });
    const twoPages = await lastZoom({ layout: spread, fitMode: 'page' });
    expect(twoPages).toBeCloseTo(onePage, 5);
  });
});

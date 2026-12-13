import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { OverviewGrid } from '@/components/OverviewGrid';
import type { PageSize } from '@/lib/pageGeometry';
import {
  OVERVIEW_GAP,
  OVERVIEW_TILE_ASPECT,
  OVERVIEW_TILE_WIDTH,
  overviewColumns,
} from '@/lib/overview';

/**
 * The overview grid (feature 84).
 *
 * Three things are pinned here, and all three are behavioural: that a grid of
 * every page mounts only a window of them (a 583-page book rendered in full
 * would be unusable), that clicking a page asks to go there, and that the whole
 * thing works from the keyboard with one visible focus position.
 *
 * jsdom has no layout, so the pane is given a size by stubbing `clientWidth` and
 * `clientHeight`. That is enough for the column count and the row arithmetic; it
 * is *not* enough to say whether the tiles land in the right places on screen,
 * which is pinned in `e2e/navigation.spec.ts` in real Chromium.
 */

const PORTRAIT: PageSize = { width: 600, height: 800 };
const PANE_WIDTH = 1000;
const PANE_HEIGHT = 700;

function sizes(count: number, size: PageSize = PORTRAIT): PageSize[] {
  return Array.from({ length: count }, () => size);
}

function makeDoc(pageCount: number): PDFDocumentProxy {
  return {
    numPages: pageCount,
    fingerprints: ['fp'],
    getPage: vi.fn(async (n: number) => ({
      pageNumber: n,
      getViewport: ({ scale = 1, rotation = 0 }: { scale?: number; rotation?: number } = {}) => {
        const turned = rotation === 90 || rotation === 270;
        return {
          scale,
          rotation,
          width: (turned ? PORTRAIT.height : PORTRAIT.width) * scale,
          height: (turned ? PORTRAIT.width : PORTRAIT.height) * scale,
        };
      },
      render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
      cleanup: () => {},
      getTextContent: async () => ({ items: [] }),
      getOperatorList: async () => ({ fnArray: [] }),
    })),
  } as unknown as PDFDocumentProxy;
}

async function renderGrid(props: Partial<React.ComponentProps<typeof OverviewGrid>> = {}) {
  const onOpenPage = vi.fn<(page: number) => void>();
  const onClose = vi.fn();
  const view = render(
    <OverviewGrid
      document={makeDoc(40)}
      sizes={sizes(40)}
      page={1}
      pageCount={40}
      onOpenPage={onOpenPage}
      onClose={onClose}
      {...props}
    />,
  );
  // Flush the grid's page fetches inside `act`. Left to escape the test they land
  // after cleanup and warn, and a wall of warnings buries the one that matters.
  await act(async () => {});
  return { onOpenPage, onClose, container: view.container, view };
}

const grid = () => screen.getByRole('grid', { name: 'All pages' });

/**
 * A queried element, narrowed by a check rather than a cast.
 *
 * A cast here would let the assertion below it silently run against `null` and
 * throw a message about `style` instead of saying which element went missing.
 */
function query(root: ParentNode, selector: string): HTMLElement {
  const el = root.querySelector(selector);
  if (!(el instanceof HTMLElement)) {
    throw new Error(`no element matched ${selector}`);
  }
  return el;
}
const cell = (page: number) => screen.getByRole('button', { name: `Go to page ${page}` });
const cells = () => screen.queryAllByRole('button', { name: /^Go to page \d+$/ });

/** Which page holds the grid's single tabbable cell. */
function tabbablePage(): number {
  return Number(
    cells()
      .find((el) => el.getAttribute('tabindex') === '0')
      ?.getAttribute('data-overview-page'),
  );
}

beforeEach(() => {
  // jsdom reports zero for both, which would collapse the grid to one cell and
  // make every virtualisation claim vacuous.
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    value: PANE_WIDTH,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    value: PANE_HEIGHT,
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    writable: true,
    value: 0,
  });
  // jsdom has no scrolling at all. Shimming `scrollTo` so it moves `scrollTop`
  // is what lets the grid's own "reveal the row you just moved to" arithmetic be
  // exercised: without it the component reads a rail that never left the top and
  // concludes every page is already on screen.
  Element.prototype.scrollTo = scrollToShim;
});

/**
 * The scrolling stand-in, named so a test can hold the same reference.
 *
 * `Element.prototype.scrollTo` is overloaded in the DOM lib and `.apply` picks
 * its last signature, so the shim cannot be reached through the prototype type.
 * A named function sidesteps that without a cast.
 */
function scrollToShim(this: Element, options?: ScrollToOptions | number): void {
  const top = typeof options === 'number' ? options : options?.top;
  if (typeof top === 'number') {
    Object.defineProperty(this, 'scrollTop', {
      configurable: true,
      writable: true,
      value: top,
    });
  }
}

afterEach(() => {
  // Put the shared jsdom shim from `setup.ts` back, so this file's scrolling
  // stand-in cannot leak into another suite.
  Object.defineProperty(Element.prototype, 'scrollTo', {
    writable: true,
    value: vi.fn(),
  });
});

describe('the grid itself', () => {
  it('is labelled, and says where the reader is', async () => {
    await renderGrid({ page: 7, pageCount: 412 });

    expect(grid()).toBeInTheDocument();
    expect(screen.getByText('7 / 412')).toBeInTheDocument();
  });

  it('has one row per run of pages, with the last one left short', async () => {
    await renderGrid({ pageCount: 40 });

    // The column count itself is pinned in `lib/overview`; what this asserts is
    // that the grid reports and lays out the number it decided on, rather than
    // restating the arithmetic a second time and agreeing with a typo.
    const columns = overviewColumns(PANE_WIDTH - 32);
    const rows = Math.ceil(40 / columns);

    expect(grid()).toHaveAttribute('aria-colcount', String(columns));
    expect(grid()).toHaveAttribute('aria-rowcount', String(rows));
    // Only the mounted window is in the DOM, so the count is what a reader would
    // see, not what the document holds.
    expect(screen.getAllByRole('row').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('row').length).toBeLessThan(rows);
  });

  it('describes the whole book, not the mounted window', async () => {
    // The scrollbar has to say how much book there is, or the grid cannot answer
    // "how much of this document have I not seen".
    const { container } = (await renderGrid({ pageCount: 40 })).view;
    const spacer = query(container, '[role="grid"] > div');

    const columns = overviewColumns(PANE_WIDTH - 32);
    const rowHeight = Math.round(OVERVIEW_TILE_WIDTH * OVERVIEW_TILE_ASPECT) + 20;
    const rows = Math.ceil(40 / columns);

    expect(Number.parseFloat(spacer.style.height)).toBe(
      rows * rowHeight + (rows - 1) * OVERVIEW_GAP,
    );
  });
});

describe('laziness', () => {
  it('mounts a window of a long book, not a tile per page', async () => {
    await renderGrid({ document: makeDoc(583), sizes: sizes(583), pageCount: 583 });

    await waitFor(() => expect(cells().length).toBeGreaterThan(0));
    // 583 pages exist. A grid that rendered them all would hold 583 canvases.
    expect(cells().length).toBeLessThan(60);
  });

  it('never asks PDF.js for a page it is not showing', async () => {
    // The whole point of lazy loading: page 500 is not fetched to build the top
    // of the grid.
    const doc = makeDoc(583);
    await renderGrid({ document: doc, sizes: sizes(583), pageCount: 583 });

    await waitFor(() => expect(doc.getPage).toHaveBeenCalled());
    const requested = (doc.getPage as unknown as { mock: { calls: number[][] } }).mock.calls.map(
      ([n]) => n as number,
    );

    expect(Math.max(...requested)).toBeLessThan(60);
  });

  it('renders a canvas for the tiles it has loaded', async () => {
    const { container } = await renderGrid();

    await waitFor(() => {
      expect(container.querySelectorAll('canvas').length).toBeGreaterThan(0);
    });
  });
});

describe('going somewhere', () => {
  it('opens the page that was clicked', async () => {
    const user = userEvent.setup();
    const { onOpenPage } = await renderGrid({ page: 1 });

    await user.click(cell(3));

    expect(onOpenPage).toHaveBeenCalledWith(3);
  });

  it('leaves without moving when the reader asks to go back', async () => {
    const user = userEvent.setup();
    const { onClose, onOpenPage } = await renderGrid();

    await user.click(screen.getByRole('button', { name: 'Back to reading' }));

    // The way out has to be a way out, not a jump to wherever the cursor was.
    expect(onClose).toHaveBeenCalled();
    expect(onOpenPage).not.toHaveBeenCalled();
  });
});

describe('keyboard operation', () => {
  it('puts focus on the current page, so the arrows work straight away', async () => {
    // A grid that needs a click before it responds is not keyboard-operable in
    // any useful sense: the reader has just switched to it deliberately.
    await renderGrid({ page: 5 });

    expect(cell(5)).toHaveFocus();
  });

  it('offers exactly one way into the grid', async () => {
    // Five hundred tab stops is not keyboard operation, it is a maze. One
    // tabbable cell, moved by the arrow keys.
    await renderGrid({ page: 5 });

    expect(tabbablePage()).toBe(5);
    expect(cells().filter((el) => el.getAttribute('tabindex') === '0')).toHaveLength(1);
  });

  it('moves the focus position by a page with left and right', async () => {
    const user = userEvent.setup();
    const { onOpenPage } = await renderGrid({ page: 5 });

    await user.keyboard('{ArrowRight}');
    expect(tabbablePage()).toBe(6);

    await user.keyboard('{ArrowLeft}');
    expect(tabbablePage()).toBe(5);

    // Moving the cursor is not moving the document. A reader checking whether
    // chapter nine is two rows down must not find themselves on page nine.
    expect(onOpenPage).not.toHaveBeenCalled();
  });

  it('moves a whole row at a time with up and down', async () => {
    const user = userEvent.setup();
    await renderGrid({ page: 5 });

    const columns = Number(grid().getAttribute('aria-colcount'));

    await user.keyboard('{ArrowDown}');
    expect(tabbablePage()).toBe(5 + columns);

    await user.keyboard('{ArrowUp}');
    expect(tabbablePage()).toBe(5);
  });

  it('reaches the two ends of the book with Home and End', async () => {
    const user = userEvent.setup();
    await renderGrid({ page: 5, pageCount: 40 });

    await user.keyboard('{End}');
    expect(tabbablePage()).toBe(40);

    await user.keyboard('{Home}');
    expect(tabbablePage()).toBe(1);
  });

  it('stops at the ends rather than wrapping or falling off', async () => {
    const user = userEvent.setup();
    await renderGrid({ page: 1, pageCount: 40 });

    await user.keyboard('{ArrowUp}{ArrowLeft}');
    expect(tabbablePage()).toBe(1);
    expect(cell(1)).toBeInTheDocument();
  });

  it('opens the page the cursor is on with Enter', async () => {
    const user = userEvent.setup();
    const { onOpenPage } = await renderGrid({ page: 5 });

    await user.keyboard('{ArrowRight}{ArrowRight}');
    await user.keyboard('{Enter}');

    expect(onOpenPage).toHaveBeenCalledWith(7);
  });

  it('does not also turn the page behind it', async () => {
    // The reading surface binds the arrow keys on `window`, so a grid that
    // handles them without stopping them would move the reader twice per press.
    const behind = vi.fn();
    window.addEventListener('keydown', behind);

    const user = userEvent.setup();
    await renderGrid({ page: 5 });
    cell(5).focus();

    await user.keyboard('{ArrowDown}');

    expect(tabbablePage()).toBeGreaterThan(5);
    expect(behind).not.toHaveBeenCalled();

    window.removeEventListener('keydown', behind);
  });

  it('scrolls the cursor into view, so it is never off screen', async () => {
    const user = userEvent.setup();
    const { container } = await renderGrid({ page: 1, pageCount: 40 });
    const scroller = query(container, '[role="grid"]');
    const scrolled = vi.fn();
    Object.defineProperty(scroller, 'scrollTo', {
      configurable: true,
      value: (options?: ScrollToOptions | number) => {
        scrolled(options);
        scrollToShim.call(scroller, options);
      },
    });

    await user.keyboard('{End}');

    // Focus moved to page 40, so the grid has to have gone there to mount it.
    expect(cell(40)).toBeInTheDocument();
    expect(scrolled).toHaveBeenCalled();
  });
});

describe('marking the place the reader is on', () => {
  it('marks the current page and no other', async () => {
    await renderGrid({ page: 4, pageCount: 40 });

    expect(cell(4)).toHaveAttribute('aria-current', 'true');
    expect(cell(5)).not.toHaveAttribute('aria-current');
  });

  it('does not confuse the reader position with the keyboard cursor', async () => {
    // The cursor and the reader's page are different facts. Collapsing them would
    // mean arrowing around the grid drags the reading position with it — the
    // reader checks whether chapter nine is two rows down and finds themselves
    // on page nine.
    const user = userEvent.setup();
    await renderGrid({ page: 4, pageCount: 40 });

    await user.keyboard('{ArrowRight}{ArrowRight}');

    expect(tabbablePage()).toBe(6);
    expect(cell(4)).toHaveAttribute('aria-current', 'true');
    expect(cell(6)).not.toHaveAttribute('aria-current');
  });
});

describe('degrading safely', () => {
  it('renders before the document has been measured', async () => {
    await renderGrid({ sizes: [], pageCount: 0, page: 1 });

    expect(grid()).toBeInTheDocument();
    expect(screen.getByText('1 / 1')).toBeInTheDocument();
  });
});

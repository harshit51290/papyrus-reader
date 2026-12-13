import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ScrollMinimap } from '@/components/ScrollMinimap';
import type { PageSize } from '@/lib/pageGeometry';

/**
 * The scroll minimap (features 147–149).
 *
 * jsdom has no layout, so the rail's *real* height is stubbed here to make the
 * band arithmetic meaningful, and its box is pinned to a known rectangle so a
 * pointer can be aimed at a y coordinate. What this file pins is the behaviour:
 * where the reader's place is marked, that a click or a drag lands on the page
 * under the pointer, that the keyboard reaches every part of it, and that a
 * keypress here does not *also* turn the page behind it.
 *
 * Whether the rail is the right width, sits beside the reading surface and lines
 * up with the pages is pinned in `e2e/navigation.spec.ts` in real Chromium.
 */

const PORTRAIT: PageSize = { width: 600, height: 800 };
const RAIL_HEIGHT = 400;

function sizes(count: number, size: PageSize = PORTRAIT): PageSize[] {
  return Array.from({ length: count }, () => size);
}

function renderMinimap(props: Partial<React.ComponentProps<typeof ScrollMinimap>> = {}) {
  const onNavigate = vi.fn<(page: number) => void>();
  const view = render(
    <ScrollMinimap sizes={sizes(4)} page={1} pageCount={4} onNavigate={onNavigate} {...props} />,
  );
  return { onNavigate, view };
}

const slider = () => screen.getByRole('slider', { name: 'Jump to page' });

/** The page a pointer at this y lands on, given a rail pinned to the origin. */
function pointerAt(y: number) {
  slider().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientY: y }));
}

/** The real `getBoundingClientRect`, so this file can put it back afterwards. */
const nativeGetBoundingClientRect = Element.prototype.getBoundingClientRect;

beforeEach(() => {
  // jsdom reports zero for clientHeight, which would collapse the whole book
  // into a single pixel and make every band the same.
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    value: RAIL_HEIGHT,
  });
  // jsdom has no layout at all, so getBoundingClientRect is all zeros. Without a
  // box, a pointer at y=300 would resolve against a rail whose top is also 0 and
  // whose bottom is 0, and every click would land on the last page.
  //
  // A real `DOMRect` rather than an object literal asserted into the type: the
  // component only reads four properties, and a hand-built object proves nothing
  // about the shape it is standing in for.
  Element.prototype.getBoundingClientRect = function boundingBox() {
    return new DOMRect(0, 0, 24, RAIL_HEIGHT);
  };
});

afterEach(() => {
  Element.prototype.getBoundingClientRect = nativeGetBoundingClientRect;
});

describe('where the reader is (feature 147)', () => {
  it('reports the current page as the rail’s value', () => {
    renderMinimap({ page: 3, pageCount: 412 });

    expect(slider()).toHaveAttribute('aria-valuenow', '3');
    expect(slider()).toHaveAttribute('aria-valuemin', '1');
    expect(slider()).toHaveAttribute('aria-valuemax', '412');
    // The number the reader cares about, in words a screen reader reads out.
    expect(slider()).toHaveAttribute('aria-valuetext', 'Page 3 of 412');
  });

  it('marks the band the current page occupies', () => {
    // Four equal pages over 400px: page 3 owns the third quarter. A marker that
    // sits anywhere else is telling the reader they are somewhere they are not.
    renderMinimap({ page: 3 });

    const marker = screen.getByTestId('minimap-position');
    expect(marker).toHaveStyle({ top: '200px', height: '100px' });
  });

  it('moves the marker when the reader moves', () => {
    const { view } = renderMinimap({ page: 1 });
    expect(screen.getByTestId('minimap-position')).toHaveStyle({ top: '0px' });

    view.rerender(<ScrollMinimap sizes={sizes(4)} page={4} pageCount={4} onNavigate={vi.fn()} />);

    expect(screen.getByTestId('minimap-position')).toHaveStyle({ top: '300px' });
  });

  it('keeps the marker inside the rail on the last page', () => {
    // The marker is taller than one page's share on a long book; clamped here it
    // must not hang off the bottom, and page one must not sit below the top.
    const { view } = renderMinimap({ sizes: sizes(583), page: 583, pageCount: 583 });

    const last = screen.getByTestId('minimap-position');
    const top = Number.parseFloat(last.style.top);
    const height = Number.parseFloat(last.style.height);
    expect(top + height).toBeLessThanOrEqual(RAIL_HEIGHT);

    view.rerender(
      <ScrollMinimap sizes={sizes(583)} page={1} pageCount={583} onNavigate={vi.fn()} />,
    );
    expect(screen.getByTestId('minimap-position')).toHaveStyle({ top: '0px' });
  });
});

describe('jumping by pointer (feature 148)', () => {
  it('goes to the page under the pointer', () => {
    const { onNavigate } = renderMinimap({ page: 1 });

    pointerAt(250);

    // 250 of 400 is inside the third of four pages.
    expect(onNavigate).toHaveBeenCalledWith(3);
  });

  it('goes to the first page when the pointer is above the rail', () => {
    const { onNavigate } = renderMinimap({ page: 4 });

    pointerAt(-30);
    expect(onNavigate).toHaveBeenCalledWith(1);
  });

  it('keeps following a drag that leaves the rail', () => {
    // Window-level listeners rather than onPointerMove on the rail: a drag that
    // ends the moment the pointer drifts 24px right is a drag that cannot cross
    // the rail, which is where the reader's hand already is.
    const { onNavigate } = renderMinimap({ page: 1 });
    pointerAt(10);
    onNavigate.mockClear();

    window.dispatchEvent(new PointerEvent('pointermove', { clientY: 390 }));
    expect(onNavigate).toHaveBeenLastCalledWith(4);

    window.dispatchEvent(new PointerEvent('pointerup', { clientY: 10 }));
    onNavigate.mockClear();
    window.dispatchEvent(new PointerEvent('pointermove', { clientY: 100 }));
    expect(onNavigate).not.toHaveBeenCalled();
  });
});

describe('jumping by keyboard (feature 148)', () => {
  it('steps a page at a time with the arrow keys', async () => {
    const user = userEvent.setup();
    const { onNavigate } = renderMinimap({ page: 2 });
    slider().focus();

    await user.keyboard('{ArrowDown}');
    expect(onNavigate).toHaveBeenLastCalledWith(3);

    await user.keyboard('{ArrowUp}');
    expect(onNavigate).toHaveBeenLastCalledWith(1);
  });

  it('jumps a run of pages with PageUp and PageDown', async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn<(page: number) => void>();
    const view = render(
      <ScrollMinimap sizes={sizes(412)} page={100} pageCount={412} onNavigate={onNavigate} />,
    );
    slider().focus();

    await user.keyboard('{PageDown}');
    expect(onNavigate).toHaveBeenLastCalledWith(110);

    // The step is relative to where the reader *is*, so the store's answer to
    // the first press is what the second press counts back from.
    view.rerender(
      <ScrollMinimap sizes={sizes(412)} page={110} pageCount={412} onNavigate={onNavigate} />,
    );
    await user.keyboard('{PageUp}');
    expect(onNavigate).toHaveBeenLastCalledWith(100);
  });

  it('reaches the two ends of the book with Home and End', async () => {
    const user = userEvent.setup();
    const { onNavigate } = renderMinimap({ page: 100, pageCount: 412 });
    slider().focus();

    await user.keyboard('{End}');
    expect(onNavigate).toHaveBeenLastCalledWith(412);

    await user.keyboard('{Home}');
    expect(onNavigate).toHaveBeenLastCalledWith(1);
  });

  it('does not also turn the page behind it', async () => {
    // The reading surface binds the arrow keys on `window`, so a rail that
    // handles them without stopping them would move the reader two pages per
    // keypress. The listener below stands in for that global handler.
    const behind = vi.fn();
    window.addEventListener('keydown', behind);

    const user = userEvent.setup();
    const { onNavigate } = renderMinimap({ page: 2 });
    slider().focus();

    await user.keyboard('{ArrowDown}');

    expect(onNavigate).toHaveBeenLastCalledWith(3);
    expect(behind).not.toHaveBeenCalled();

    window.removeEventListener('keydown', behind);
  });
});

describe('marked pages (feature 149)', () => {
  it('ticks a bookmarked page and a highlighted one separately', () => {
    renderMinimap({ bookmarkCounts: new Map([[2, 1]]), annotationCounts: new Map([[2, 3]]) });

    // Two columns, not one merged glyph: "this page has three highlights" and
    // "this page is bookmarked" are different facts and a reader asking which is
    // which should not have to guess.
    expect(screen.getByTestId('minimap-bookmark-2')).toHaveClass('left-0');
    expect(screen.getByTestId('minimap-annotation-2')).toHaveClass('right-0');
  });

  it('leaves an unmarked page alone', () => {
    renderMinimap({ bookmarkCounts: new Map([[2, 1]]), annotationCounts: new Map([[2, 1]]) });

    expect(screen.queryByTestId('minimap-bookmark-3')).toBeNull();
    expect(screen.queryByTestId('minimap-annotation-3')).toBeNull();
  });

  it('ignores a page with a zero count', () => {
    // A tombstoned annotation still has a row in the map; a zero count means the
    // page has nothing on it and a tick would claim otherwise.
    renderMinimap({ bookmarkCounts: new Map([[2, 0]]) });

    expect(screen.queryByTestId('minimap-bookmark-2')).toBeNull();
  });

  it('ticks nothing in a book with nothing marked', () => {
    // One element for the extent and one for the position. A tick per page would
    // be 583 elements to say "nothing".
    const { container } = renderMinimap({ sizes: sizes(583), pageCount: 583, page: 1 }).view;

    expect(container.querySelectorAll('[data-testid^="minimap-bookmark"]')).toHaveLength(0);
    expect(container.querySelectorAll('[data-testid^="minimap-annotation"]')).toHaveLength(0);
  });
});

describe('degrading safely', () => {
  it('renders before the document has been measured', () => {
    // The rail is on screen a frame before the geometry pass lands. Without a
    // document to describe it must still be there and still report a value.
    renderMinimap({ sizes: [], pageCount: 0, page: 1 });

    expect(screen.getByRole('navigation', { name: 'Scroll minimap' })).toBeInTheDocument();
    expect(slider()).toHaveAttribute('aria-valuenow', '1');
    expect(slider()).toHaveAttribute('aria-valuemax', '1');
  });
});

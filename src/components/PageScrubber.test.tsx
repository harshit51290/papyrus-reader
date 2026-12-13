import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { PageScrubber } from '@/components/PageScrubber';

/**
 * The page scrubber (features 24, 27).
 *
 * jsdom has no layout, so the track's box is pinned to a known rectangle here
 * — without one, a pointer at x=100 would resolve against a track whose left
 * edge is also 0 and whose width is also 0, and every hover would land on the
 * first page.
 *
 * What is pinned here is the behaviour: the slider's value is the page, a
 * drag lands on the page it names, and the preview shows the page under the
 * pointer rather than the page the reader is on.
 */

const TRACK_WIDTH = 200;

const nativeGetBoundingClientRect = Element.prototype.getBoundingClientRect;

beforeEach(() => {
  Element.prototype.getBoundingClientRect = function boundingBox() {
    return new DOMRect(0, 0, TRACK_WIDTH, 20);
  };
});

afterEach(() => {
  Element.prototype.getBoundingClientRect = nativeGetBoundingClientRect;
});

/** The slider. */
function slider() {
  return screen.getByRole('slider', { name: 'Scrub through the document' });
}

/** Moves the pointer to an x along the track. */
function hoverAt(x: number) {
  fireEvent.pointerMove(slider(), { clientX: x });
}

describe('the scrubber (feature 24)', () => {
  it('reports the current page as the slider’s value', () => {
    render(<PageScrubber page={12} pageCount={40} onNavigate={vi.fn()} />);

    expect(slider()).toHaveValue('12');
    expect(slider()).toHaveAttribute('aria-valuetext', 'Page 12 of 40');
  });

  it('goes to the page it is dragged to', () => {
    const onNavigate = vi.fn<(page: number) => void>();
    render(<PageScrubber page={1} pageCount={40} onNavigate={onNavigate} />);

    fireEvent.change(slider(), { target: { value: '27' } });

    expect(onNavigate).toHaveBeenCalledWith(27);
  });

  it('keeps a drag inside the document', () => {
    const onNavigate = vi.fn<(page: number) => void>();
    render(<PageScrubber page={1} pageCount={40} onNavigate={onNavigate} />);

    fireEvent.change(slider(), { target: { value: '999' } });

    expect(onNavigate).toHaveBeenCalledWith(40);
  });

  it('is usable before the document has been measured', () => {
    render(<PageScrubber page={1} pageCount={0} onNavigate={vi.fn()} />);

    expect(slider()).toHaveValue('1');
    expect(slider()).toHaveAttribute('max', '1');
  });
});

describe('the preview on hover (feature 27)', () => {
  it('shows nothing until the pointer is over the track', () => {
    render(<PageScrubber page={12} pageCount={41} onNavigate={vi.fn()} />);

    expect(screen.queryByTestId('scrubber-preview')).toBeNull();
  });

  it('shows the page under the pointer, not the page the reader is on', () => {
    render(<PageScrubber page={12} pageCount={41} onNavigate={vi.fn()} />);

    // The middle of a 41-page track is the middle of the book.
    hoverAt(TRACK_WIDTH / 2);

    const preview = screen.getByTestId('scrubber-preview');
    expect(preview).toHaveTextContent('Page 21');
    expect(preview).not.toHaveTextContent('Page 12');
  });

  it('shows the page at the end of the track', () => {
    render(<PageScrubber page={1} pageCount={41} onNavigate={vi.fn()} />);

    hoverAt(TRACK_WIDTH - 1);

    expect(screen.getByTestId('scrubber-preview')).toHaveTextContent('Page 41');
  });

  it('goes away when the pointer leaves the track', () => {
    render(<PageScrubber page={12} pageCount={41} onNavigate={vi.fn()} />);

    hoverAt(TRACK_WIDTH / 2);
    expect(screen.getByTestId('scrubber-preview')).toBeInTheDocument();

    fireEvent.pointerLeave(slider());
    expect(screen.queryByTestId('scrubber-preview')).toBeNull();
  });
});

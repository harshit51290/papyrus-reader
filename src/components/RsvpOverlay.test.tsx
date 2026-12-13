import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RsvpOverlay, type RsvpOverlayProps } from '@/components/RsvpOverlay';
import { wordsPerMinute } from '@/lib/reading';

/**
 * The speed reader is a transport: what matters is which chunk is on screen,
 * what the reader is told about it, and what the overlay reports upward.
 * These tests drive it the way a reader does — keys and clicks — and assert
 * on what is rendered.
 */

const WORDS = ['The', 'quick', 'brown', 'fox', 'jumps', 'over', 'the', 'lazy', 'dog'];

function renderOverlay(overrides: Partial<RsvpOverlayProps> = {}) {
  const props: RsvpOverlayProps = {
    words: WORDS,
    chunkSize: 1,
    wpm: wordsPerMinute(300),
    onWpmChange: vi.fn(),
    onChunkSizeChange: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  const view = render(<RsvpOverlay {...props} />);
  return { props, ...view };
}

/** The position indicator, as text. */
function position(): string {
  return screen.getByText(/^chunk \d+ of \d+$/).textContent ?? '';
}

/**
 * The text of the chunk on screen.
 *
 * Read from the chunk box rather than queried by text, because the focal
 * character is its own element: the word is split around it, and a
 * text-matching query for a word would miss a word that is on screen.
 */
function chunkText(container: HTMLElement): string {
  const chunk = container.querySelector('[data-rsvp-chunk]');
  return (chunk?.textContent ?? '').trim();
}

afterEach(() => {
  vi.useRealTimers();
});

describe('RsvpOverlay', () => {
  it('shows the first chunk', () => {
    const { container } = renderOverlay();
    expect(chunkText(container)).toBe('The');
  });

  it('marks the focal character of the chunk', () => {
    // "The" is three characters, so the focal point is the second one.
    const { container } = renderOverlay();
    const focal = container.querySelector('[data-rsvp-orp="true"]');
    expect(focal?.textContent).toBe('h');
  });

  it('shows which chunk the reader is on', () => {
    renderOverlay();
    expect(position()).toBe('chunk 1 of 9');
  });

  it('advances on the space bar', async () => {
    const { container } = renderOverlay();
    await userEvent.keyboard(' ');
    expect(position()).toBe('chunk 2 of 9');
    expect(chunkText(container)).toBe('quick');
  });

  it('advances on the right arrow', async () => {
    renderOverlay();
    await userEvent.keyboard('{ArrowRight}');
    expect(position()).toBe('chunk 2 of 9');
  });

  it('goes back on the left arrow', async () => {
    renderOverlay();
    await userEvent.keyboard('{ArrowRight}');
    await userEvent.keyboard('{ArrowLeft}');
    expect(position()).toBe('chunk 1 of 9');
  });

  it('closes on escape', async () => {
    const { props } = renderOverlay();
    await userEvent.keyboard('{Escape}');
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('does not advance past the end of the deck', async () => {
    renderOverlay({ words: ['one', 'two'] });
    await userEvent.keyboard('{ArrowRight}');
    await userEvent.keyboard('{ArrowRight}');
    await userEvent.keyboard('{ArrowRight}');
    expect(position()).toBe('chunk 2 of 2');
  });

  it('does not go back past the start of the deck', async () => {
    renderOverlay();
    await userEvent.keyboard('{ArrowLeft}');
    expect(position()).toBe('chunk 1 of 9');
  });

  it('does not steal the arrow keys from the speed control', async () => {
    // The speed slider uses Left and Right for its own value; a reader
    // adjusting the speed should not also be flipping through the document.
    renderOverlay();
    const slider = screen.getByRole('slider', { name: /reading speed/i });
    slider.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(position()).toBe('chunk 1 of 9');
  });

  it('reports a new reading speed upward', () => {
    const { props } = renderOverlay();
    const slider = screen.getByRole('slider', { name: /reading speed/i });
    fireEvent.change(slider, { target: { value: '500' } });
    expect(props.onWpmChange).toHaveBeenCalledWith(500);
  });

  it('reports a new chunk size upward', () => {
    const { props } = renderOverlay();
    fireEvent.click(screen.getByRole('radio', { name: '2' }));
    expect(props.onChunkSizeChange).toHaveBeenCalledWith(2);
  });

  it('marks the current chunk size as chosen', () => {
    renderOverlay({ chunkSize: 2 });
    expect(screen.getByRole('radio', { name: '2' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: '1' })).toHaveAttribute('aria-checked', 'false');
  });

  it('toggles between play and pause', async () => {
    renderOverlay();
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
  });

  it('advances by itself while playing', () => {
    vi.useFakeTimers();
    renderOverlay();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));

    // One word at 300 wpm is 200 ms on screen.
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(position()).toBe('chunk 2 of 9');
  });

  it('stays put while paused', () => {
    vi.useFakeTimers();
    renderOverlay();

    act(() => {
      vi.advanceTimersByTime(5000);
    });

    expect(position()).toBe('chunk 1 of 9');
  });

  it('reports the progress through the deck', async () => {
    renderOverlay();
    const bar = screen.getByRole('progressbar');
    expect(bar).toHaveAttribute('aria-valuenow', '11');

    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '22');
  });

  it('shows several words at once for a larger chunk size', () => {
    const { container } = renderOverlay({ chunkSize: 2 });
    expect(chunkText(container)).toBe('The quick');
    expect(position()).toBe('chunk 1 of 5');
  });

  it('says there is nothing to read when there are no words', () => {
    renderOverlay({ words: [] });
    expect(screen.getByText(/no text to read/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Play' })).toBeDisabled();
  });

  it('uses no raw colour values, so every theme still works', () => {
    // A raw hex breaks all eight themes at once and no test catches it.
    const { container } = renderOverlay();
    expect(container.innerHTML).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('gives every icon-only button an accessible name', () => {
    renderOverlay();
    for (const name of ['Close speed reader', 'Previous chunk', 'Next chunk', 'Play']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
  });

  it('is a labelled dialog', () => {
    renderOverlay();
    expect(screen.getByRole('dialog', { name: /speed reader/i })).toBeInTheDocument();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { PageTransition } from '@/components/PageTransition';

/**
 * The page transition.
 *
 * The behaviour that matters to a reader is: the page is on screen at once,
 * the transition is a visual over it, and under reduced motion there is no
 * transition at all.
 */

/** The wrapper, found by the attribute it writes for the stylesheet. */
function wrapperOf(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-reader-transition]');
}

function renderTransition(overrides: Partial<React.ComponentProps<typeof PageTransition>> = {}) {
  const props: React.ComponentProps<typeof PageTransition> = {
    kind: 'fade',
    durationMs: 200,
    direction: 'forward',
    reducedMotion: false,
    pageKey: 1,
    children: 'page one',
    ...overrides,
  };
  const view = render(<PageTransition {...props} />);
  return { props, wrapper: wrapperOf(view.container), ...view };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('PageTransition', () => {
  it('shows the page straight away', () => {
    renderTransition();

    expect(screen.getByText('page one')).toBeInTheDocument();
  });

  it('shows the next page the moment it arrives, without waiting for the animation', () => {
    const { props, rerender } = renderTransition();

    rerender(
      <PageTransition {...props} pageKey={2}>
        page two
      </PageTransition>,
    );

    // No timer has run, and the new page is already there.
    expect(screen.getByText('page two')).toBeInTheDocument();
    expect(screen.queryByText('page one')).not.toBeInTheDocument();
  });

  it('runs the transition when the page changes', () => {
    const { props, wrapper, rerender } = renderTransition();

    expect(wrapper?.getAttribute('data-reader-turning')).toBe('false');

    rerender(
      <PageTransition {...props} pageKey={2}>
        page two
      </PageTransition>,
    );

    expect(wrapper?.getAttribute('data-reader-turning')).toBe('true');
  });

  it('stops the transition when it has run for its length', () => {
    const { props, wrapper, rerender } = renderTransition();

    rerender(
      <PageTransition {...props} pageKey={2}>
        page two
      </PageTransition>,
    );
    expect(wrapper?.getAttribute('data-reader-turning')).toBe('true');

    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(wrapper?.getAttribute('data-reader-turning')).toBe('false');
  });

  it('does not run the transition when the reader has asked for reduced motion', () => {
    const { props, wrapper, rerender } = renderTransition({ reducedMotion: true });

    rerender(
      <PageTransition {...props} pageKey={2}>
        page two
      </PageTransition>,
    );

    expect(wrapper?.getAttribute('data-reader-turning')).toBe('false');
    expect(screen.getByText('page two')).toBeInTheDocument();
  });

  it('does not run the transition when the reader has chosen none', () => {
    const { props, wrapper, rerender } = renderTransition({ kind: 'none' });

    rerender(
      <PageTransition {...props} pageKey={2}>
        page two
      </PageTransition>,
    );

    expect(wrapper?.getAttribute('data-reader-turning')).toBe('false');
  });

  it('tells the stylesheet which transition and which way it runs', () => {
    const { wrapper } = renderTransition({ kind: 'flip', direction: 'backward' });

    expect(wrapper?.getAttribute('data-reader-transition')).toBe('flip');
    expect(wrapper?.getAttribute('data-reader-direction')).toBe('backward');
  });

  it('publishes the duration and the direction to the stylesheet', () => {
    const { wrapper } = renderTransition({ kind: 'slide', durationMs: 350, direction: 'backward' });

    expect(wrapper?.style.getPropertyValue('--reader-transition-duration')).toBe('350ms');
    expect(wrapper?.style.getPropertyValue('--reader-transition-direction')).toBe('-1');
  });

  it('takes the duration away when the transition is turned off', () => {
    const { props, wrapper, rerender } = renderTransition({ kind: 'slide' });

    rerender(
      <PageTransition {...props} kind="none" pageKey={2}>
        page two
      </PageTransition>,
    );

    expect(wrapper?.style.getPropertyValue('--reader-transition-duration')).toBe('');
  });
});

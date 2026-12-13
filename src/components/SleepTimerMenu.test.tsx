import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { SleepTimerMenu } from '@/components/SleepTimerMenu';

/**
 * The sleep timer menu.
 *
 * The clock is the interesting part, so the tests move it: a timer that
 * expires is a timer that expires at a deadline, and a deadline is a time.
 */

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  window.localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function renderMenu(props: Partial<React.ComponentProps<typeof SleepTimerMenu>> = {}) {
  return render(<SleepTimerMenu {...props} />);
}

/** Opens the menu. */
function openMenu() {
  fireEvent.click(screen.getByRole('button', { name: 'Sleep timer' }));
}

describe('SleepTimerMenu', () => {
  it('offers every choice', () => {
    renderMenu();
    openMenu();

    for (const label of [
      '5 minutes',
      '10 minutes',
      '15 minutes',
      '30 minutes',
      '45 minutes',
      '60 minutes',
      'End of chapter',
      'Off',
    ]) {
      expect(screen.getByRole('menuitemradio', { name: label })).toBeInTheDocument();
    }
  });

  it('starts a timer and shows how long is left', () => {
    renderMenu();
    openMenu();

    fireEvent.click(screen.getByRole('menuitemradio', { name: '15 minutes' }));

    expect(screen.getByRole('button', { name: 'Sleep timer' })).toHaveTextContent('15 min 0 s');
  });

  it('counts down as the clock moves', () => {
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByRole('menuitemradio', { name: '15 minutes' }));

    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    expect(screen.getByRole('button', { name: 'Sleep timer' })).toHaveTextContent('14 min 0 s');
  });

  it('expires once the deadline arrives', () => {
    const onExpire = vi.fn();
    renderMenu({ onExpire });
    openMenu();
    fireEvent.click(screen.getByRole('menuitemradio', { name: '15 minutes' }));

    act(() => {
      vi.advanceTimersByTime(15 * 60_000 + 1000);
    });

    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Sleep timer' })).toHaveTextContent('Sleep timer');
  });

  it('fades out over the last seconds', () => {
    const onFade = vi.fn();
    renderMenu({ onFade });
    openMenu();
    fireEvent.click(screen.getByRole('menuitemradio', { name: '15 minutes' }));

    act(() => {
      vi.advanceTimersByTime(15 * 60_000 - 10_000);
    });

    const gains = onFade.mock.calls.map((call) => call[0]);
    expect(gains.length).toBeGreaterThan(0);
    const last = gains[gains.length - 1];
    expect(last).toBeGreaterThanOrEqual(0);
    expect(last).toBeLessThan(1);
  });

  it('cancels a running timer', () => {
    const onExpire = vi.fn();
    renderMenu({ onExpire });
    openMenu();
    fireEvent.click(screen.getByRole('menuitemradio', { name: '15 minutes' }));

    openMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the sleep timer' }));

    expect(screen.getByRole('button', { name: 'Sleep timer' })).toHaveTextContent('Sleep timer');
    act(() => {
      vi.advanceTimersByTime(20 * 60_000);
    });
    expect(onExpire).not.toHaveBeenCalled();
  });

  it('expires at the end of the chapter', () => {
    const onExpire = vi.fn();
    const { rerender } = renderMenu({ onExpire, chapterEndPage: 12, currentPage: 4 });
    openMenu();
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'End of chapter' }));

    expect(onExpire).not.toHaveBeenCalled();

    rerender(<SleepTimerMenu onExpire={onExpire} chapterEndPage={12} currentPage={12} />);

    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it('keeps a running timer across a remount', () => {
    const { unmount } = renderMenu();
    openMenu();
    fireEvent.click(screen.getByRole('menuitemradio', { name: '30 minutes' }));
    unmount();

    renderMenu();

    expect(screen.getByRole('button', { name: 'Sleep timer' })).toHaveTextContent('30 min 0 s');
  });
});

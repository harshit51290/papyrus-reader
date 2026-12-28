/** Tests for the auto-hide scrollbar behaviour. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  installAutoHideScrollbars,
  markScrolling,
  SCROLLBAR_IDLE_MS,
} from '@/lib/scrollbarAutoHide';

describe('scrollbarAutoHide', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the thumb while scrolling and hides it after the idle pause', () => {
    const el = document.createElement('div');
    markScrolling(el);
    expect(el.classList.contains('scrollbar-scrolling')).toBe(true);
    vi.advanceTimersByTime(SCROLLBAR_IDLE_MS - 1);
    expect(el.classList.contains('scrollbar-scrolling')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(el.classList.contains('scrollbar-scrolling')).toBe(false);
  });

  it('restarts the idle timer on continued scrolling', () => {
    const el = document.createElement('div');
    markScrolling(el);
    vi.advanceTimersByTime(SCROLLBAR_IDLE_MS - 100);
    markScrolling(el);
    vi.advanceTimersByTime(SCROLLBAR_IDLE_MS - 100);
    expect(el.classList.contains('scrollbar-scrolling')).toBe(true);
    vi.advanceTimersByTime(100);
    expect(el.classList.contains('scrollbar-scrolling')).toBe(false);
  });

  it('marks the scrolled element from real scroll events, and uninstalls cleanly', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    const uninstall = installAutoHideScrollbars();
    el.dispatchEvent(new Event('scroll', { bubbles: true }));
    expect(el.classList.contains('scrollbar-scrolling')).toBe(true);
    vi.advanceTimersByTime(SCROLLBAR_IDLE_MS);
    uninstall();
    el.dispatchEvent(new Event('scroll', { bubbles: true }));
    expect(el.classList.contains('scrollbar-scrolling')).toBe(false);
    el.remove();
  });
});

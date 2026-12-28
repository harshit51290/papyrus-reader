/**
 * Mobile layout decisions (features in the app shell, not a new dependency).
 *
 * The breakpoint is a pure function so it can be tested; the hook only turns
 * the browser's viewport into that value. The stylesheet owns the actual
 * responsive rules, so the app still works when JavaScript has not measured
 * anything yet.
 */

import { useEffect, useState } from 'react';

/** Below this CSS width the reader treats the viewport as a phone. */
export const COMPACT_BREAKPOINT = 768;

/** Window-size classes used for adaptive desktop layout. */
export type LayoutMode = 'compact' | 'medium' | 'wide';

/** A small window gets one pane; a medium window gets a narrower side panel. */
export function layoutForWidth(width: number): LayoutMode {
  if (!Number.isFinite(width) || width <= 0) return 'compact';
  if (width < COMPACT_BREAKPOINT) return 'compact';
  if (width <= 1007) return 'medium';
  return 'wide';
}

/** True for a phone-sized width; rejects NaN and impossible values. */
export function isCompactWidth(width: number): boolean {
  return Number.isFinite(width) && width > 0 && width < COMPACT_BREAKPOINT;
}

/** A compact viewport needs a touch target of at least 44 CSS pixels. */
export const MIN_TOUCH_TARGET_PX = 44;

/** Clamp a tapped element's size into the accessible minimum. */
export function touchTargetSize(size: number): number {
  if (!Number.isFinite(size)) return MIN_TOUCH_TARGET_PX;
  return Math.max(MIN_TOUCH_TARGET_PX, Math.round(size));
}

/** Track the window size class, including narrow desktop windows. */
export function useLayoutMode(): LayoutMode {
  const [mode, setMode] = useState<LayoutMode>(() =>
    typeof window === 'undefined' ? 'wide' : layoutForWidth(window.innerWidth),
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const update = () => setMode(layoutForWidth(window.innerWidth));
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  return mode;
}

/** The phone-only boolean, kept for callers that only need compact or not. */
export function useCompactLayout(): boolean {
  return useLayoutMode() === 'compact';
}

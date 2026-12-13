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

/** Track the viewport with matchMedia, with a safe value before it exists. */
export function useCompactLayout(): boolean {
  const [compact, setCompact] = useState(() =>
    typeof window === 'undefined' ? false : isCompactWidth(window.innerWidth),
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(`(max-width: ${COMPACT_BREAKPOINT - 1}px)`);
    const update = () => setCompact(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);

  return compact;
}

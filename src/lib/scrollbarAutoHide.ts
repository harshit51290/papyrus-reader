/**
 * Scrollbars that appear while scrolling and fade away when idle,
 * the way real apps behave (macOS overlay scrollbars, VS Code, …).
 *
 * A capture-phase scroll listener sees every nested scroller; the
 * scrolled element gets `scrollbar-scrolling` (CSS shows its thumb)
 * and loses it after a short idle pause. The Thin scrollbar style
 * opts out in CSS — choosing it means "always show me a thin bar".
 */

/** How long a thumb stays visible after the last scroll movement. */
export const SCROLLBAR_IDLE_MS = 900;

const timers = new WeakMap<Element, ReturnType<typeof setTimeout>>();

/** Show `element`'s scrollbar now; hide it again after the idle pause. */
export function markScrolling(element: Element): void {
  element.classList.add('scrollbar-scrolling');
  const pending = timers.get(element);
  if (pending !== undefined) clearTimeout(pending);
  timers.set(
    element,
    setTimeout(() => {
      element.classList.remove('scrollbar-scrolling');
      timers.delete(element);
    }, SCROLLBAR_IDLE_MS),
  );
}

/** Listen for scrolls everywhere. Returns the uninstaller. */
export function installAutoHideScrollbars(): () => void {
  const onScroll = (event: Event) => {
    const target = event.target;
    if (target instanceof Element) markScrolling(target);
    else if (target === document)
      markScrolling(document.scrollingElement ?? document.documentElement);
  };
  document.addEventListener('scroll', onScroll, true);
  return () => document.removeEventListener('scroll', onScroll, true);
}

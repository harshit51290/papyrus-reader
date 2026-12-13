/**
 * A trailing-edge debounce with an explicit flush and cancel.
 *
 * Feature 495 (auto-save). The annotation store needs one because the note
 * under a highlight saves as the reader types, and a write per keystroke is a
 * database write per keystroke. The trailing edge is the contract: the value
 * that matters is the one the reader stopped on, not the ones they passed
 * through on the way.
 *
 * `flush()` exists because a debounced write that is still pending when the
 * document closes is a write that never happened; the blur path and the
 * document-close path both flush rather than drop. `cancel()` exists for the
 * abandoned edit (Escape), where the pending write must not land.
 *
 * Deliberately tiny and dependency-free. `useDebounced` is the React-shaped
 * flavour; this one is the timer-shaped flavour the store needs, where a
 * hook cannot hold a per-annotation timer map.
 */
export interface Debounced<A extends unknown[]> {
  (...args: A): void;
  /** Runs the pending call now, if there is one. */
  flush(): void;
  /** Drops the pending call, if there is one. */
  cancel(): void;
  /** Whether a call is waiting out its quiet period. */
  pending(): boolean;
}

export function debounce<A extends unknown[]>(
  fn: (...args: A) => void,
  waitMs: number,
): Debounced<A> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingArgs: A | null = null;

  const wrapped = ((...args: A) => {
    pendingArgs = args;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const argsToUse = pendingArgs;
      pendingArgs = null;
      if (argsToUse !== null) fn(...argsToUse);
    }, waitMs);
  }) as Debounced<A>;

  wrapped.flush = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const argsToUse = pendingArgs;
    pendingArgs = null;
    if (argsToUse !== null) fn(...argsToUse);
  };

  wrapped.cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    pendingArgs = null;
  };

  wrapped.pending = () => pendingArgs !== null;

  return wrapped;
}

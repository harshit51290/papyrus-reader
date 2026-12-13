import { useEffect, useMemo, useRef, useState } from 'react';
import { transitionStyle, type TransitionDirection, type TransitionKind } from '@/lib/readerWindow';

/**
 * The page transition (features 30–34).
 *
 * ## The page never waits for the animation
 *
 * The new page is rendered the moment it arrives; the transition is a visual
 * over it. There is no timer between "the reader turned the page" and "the
 * next page is on screen", and there is no state in which the reader is
 * looking at an empty pane because an animation has not finished. A reader
 * who turns thirty pages in a minute reads thirty pages in a minute.
 *
 * ## Reduced motion means no transition at all
 *
 * Not "a shorter one". A page turn is motion, and motion is the thing the
 * reader has asked not to see, so under reduced motion the wrapper carries no
 * animation and no duration.
 *
 * ## The custom properties are set imperatively
 *
 * CSS custom properties are not part of `React.CSSProperties`, and the honest
 * way to write one without a cast is `element.style.setProperty`. It also
 * gets the *removal* right: a property the reader has just turned off is
 * removed rather than left behind at its last value.
 */
export interface PageTransitionProps {
  /** How the page turns. */
  readonly kind: TransitionKind;
  /** How long the transition runs, in milliseconds. */
  readonly durationMs: number;
  /** Which way the reader is turning. */
  readonly direction: TransitionDirection;
  /** Whether the reader has asked for reduced motion. */
  readonly reducedMotion: boolean;
  /**
   * What identifies the page on screen.
   *
   * A change here is what runs the transition. It is a page number or any
   * other token that changes exactly when the page does.
   */
  readonly pageKey: string | number;
  readonly children: React.ReactNode;
  /** Extra classes for the wrapper. */
  readonly className?: string;
}

export function PageTransition({
  kind,
  durationMs,
  direction,
  reducedMotion,
  pageKey,
  children,
  className,
}: PageTransitionProps) {
  const style = useMemo(
    () => transitionStyle({ kind, durationMs, direction }, reducedMotion),
    [kind, durationMs, direction, reducedMotion],
  );

  const boxRef = useRef<HTMLDivElement>(null);
  /** The properties this render set, so the next one can remove what it drops. */
  const appliedRef = useRef<string[]>([]);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;

    for (const name of appliedRef.current) {
      if (!(name in style.customProperties)) box.style.removeProperty(name);
    }
    for (const [name, value] of Object.entries(style.customProperties)) {
      box.style.setProperty(name, value);
    }
    appliedRef.current = Object.keys(style.customProperties);
  }, [style]);

  const [turning, setTurning] = useState(false);
  /** The page the wrapper last saw, so a change can be recognised. */
  const lastKeyRef = useRef(pageKey);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const changed = lastKeyRef.current !== pageKey;
    lastKeyRef.current = pageKey;

    if (!style.animated) {
      // Reduced motion, or no transition: stop whatever was running.
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setTurning(false);
      return;
    }

    // The page did not change — the settings did. The animation that is
    // already running finishes on its own terms.
    if (!changed) return;

    setTurning(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setTurning(false);
    }, style.durationMs);
  }, [pageKey, style]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  return (
    <div
      ref={boxRef}
      className={[style.className, className].filter((name) => name !== undefined).join(' ')}
      data-reader-transition={kind}
      data-reader-direction={direction}
      data-reader-turning={turning ? 'true' : 'false'}
    >
      {children}
    </div>
  );
}

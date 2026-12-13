/**
 * Page rotation (features 20, 21, 22).
 *
 * PDF pages carry their own `/Rotate`, which `getViewport` already folds in, so
 * everything here is the *user's* extra rotation on top of that. Keeping the two
 * separate is what makes feature 22 (auto-rotate by page dimensions) coherent:
 * auto-rotation is a base angle derived from the page's shape, and the user's
 * rotation is applied on top. Overlay them instead — "rotate if it looks
 * landscape" — and rotating once flips the page to landscape, which then rotates
 * it again, forever.
 *
 * Angles are 0/90/180/270 only. Anything else is not a rotation PDF.js can
 * honour without re-laying out text at an angle nobody can read.
 */

import type { PageSize } from '@/lib/pageGeometry';

export type Rotation = 0 | 90 | 180 | 270;

/** Every valid rotation, in the order the toolbar cycles through them. */
export const ROTATION_STEPS: readonly Rotation[] = [0, 90, 180, 270] as const;

/**
 * Coerces any angle to a legal quarter turn.
 *
 * PDF.js throws on a rotation it cannot use, so every value entering this
 * module goes through here first. Negative angles, angles past a full turn, and
 * non-multiples of 90 are all rounded to the nearest quarter turn rather than
 * rejected — a stray 359 from a key-repeat should mean "no rotation", not a
 * blank pane.
 */
export function normalizeRotation(degrees: number): Rotation {
  if (!Number.isFinite(degrees)) return 0;
  // Modulo first so negatives land in range, then round to the nearest quarter.
  const quarter = Math.round(degrees / 90) * 90;
  const wrapped = ((quarter % 360) + 360) % 360;
  return wrapped as Rotation;
}

/** One step clockwise (feature 20). */
export function rotateCw(rotation: number): Rotation {
  return normalizeRotation(rotation + 90);
}

/** One step anticlockwise (feature 21). */
export function rotateCcw(rotation: number): Rotation {
  return normalizeRotation(rotation - 90);
}

/** True for 90 and 270 — the rotations that swap width and height. */
export function isQuarterTurn(rotation: number): boolean {
  const r = normalizeRotation(rotation);
  return r === 90 || r === 270;
}

/**
 * A page's size after rotation.
 *
 * A quarter turn swaps the axes, so the *rendered* box of a rotated page differs
 * from its measured size. Every layout that positions pages — continuous scroll,
 * the thumbnail rail, fit-width — must use this, or a rotated document lays out
 * against its unrotated dimensions and the scrollbar lies.
 *
 * Normalises its input, so callers can hand it a raw angle from a store or a prop
 * without pre-checking it.
 */
export function rotatedSize(size: PageSize, rotation: number): PageSize {
  return isQuarterTurn(rotation)
    ? { width: size.height, height: size.width }
    : { width: size.width, height: size.height };
}

/** True when the page is wider than it is tall. */
export function isLandscape(size: PageSize): boolean {
  return size.width > size.height;
}

/**
 * The rotation a page needs to stand upright (feature 22).
 *
 * A landscape page in a portrait document is nearly always a scanned or rotated
 * page that should read upright, so it gets 90° clockwise. A page that is already
 * portrait is left alone.
 *
 * Derived from the page's *measured* size, which already includes the PDF's own
 * `/Rotate`.
 */
export function autoRotation(size: PageSize): Rotation {
  return isLandscape(size) ? 90 : 0;
}

/**
 * The rotation a page should actually render at.
 *
 * With auto-rotation on, the shape-derived angle is a *base* and the reader's own
 * rotation composes with it — so turning auto-rotate off restores exactly the
 * angle the reader had chosen, with nothing left over from the heuristic.
 */
export function effectiveRotation(
  size: PageSize,
  userRotation: number,
  autoRotate: boolean,
): Rotation {
  return autoRotate
    ? normalizeRotation(autoRotation(size) + normalizeRotation(userRotation))
    : normalizeRotation(userRotation);
}

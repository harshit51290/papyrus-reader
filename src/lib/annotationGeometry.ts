/**
 * Annotation geometry (feature 451).
 *
 * The one hard problem in highlighting a PDF: a selection is a DOM range in
 * *screen* coordinates, but it has to be stored against the *page*. Those are
 * different frames, and conflating them is why most web PDF highlighters place
 * their marks correctly once and then lose them on the next zoom.
 *
 * So every rectangle is stored as a fraction of the page box. That is the only
 * frame that survives zoom, window resize, display-scale change and HiDPI — all
 * of which are pure multiplications of the same fraction.
 *
 * The rotation is the part that is easy to get wrong. A rectangle captured on a
 * page held at 90° lives in a frame whose axes are the page's, not the
 * viewport's; turn the page afterwards and those fractions now describe a
 * different place unless the angle is known. So the angle is stored *with* the
 * rectangle, and [`rotateQuads`] maps between frames.
 *
 * Everything here is pure arithmetic with no DOM dependency, which is what lets
 * it be tested exhaustively — and it should be, because the failure mode is
 * silent: a misplaced highlight still looks like a highlight.
 */

/** A rectangle as a fraction of the page box. All values are in `[0, 1]`. */
export interface Quad {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Extra padding around a captured rectangle, as a fraction of the page.
 *
 * A highlight flush with the glyphs reads as a smudge rather than a mark, and
 * the browser's client rects hug the text exactly. This is deliberately a
 * fraction rather than a pixel count so it scales with the page like everything
 * else — a fixed pixel inset would be invisible when zoomed out and swallow a
 * whole line when zoomed in.
 */
export const QUAD_PADDING = 0.002;

/** Normalises any angle to one of 0 / 90 / 180 / 270. */
export function normalizeAngle(degrees: number): 0 | 90 | 180 | 270 {
  const wrapped = (((Math.round(degrees / 90) * 90) % 360) + 360) % 360;
  return wrapped as 0 | 90 | 180 | 270;
}

/** Whether a quad is renderable: finite, non-empty, and inside the unit square. */
export function isRenderableQuad(quad: Quad): boolean {
  return (
    Number.isFinite(quad.x) &&
    Number.isFinite(quad.y) &&
    Number.isFinite(quad.w) &&
    Number.isFinite(quad.h) &&
    quad.w > 0 &&
    quad.h > 0
  );
}

/**
 * Turns a `Range`'s client rectangles into page-relative quads.
 *
 * `pageBox` is the `getBoundingClientRect()` of the page element the selection
 * started on, so every conversion is a subtraction in the same viewport
 * coordinate space the browser reported the rects in — no `getBoundingClientRect`
 * on the *viewport* needed, and no dependence on scroll position, because both
 * sides come from the same snapshot.
 *
 * The result is one quad per line box. That is deliberate: a single bounding box
 * around a paragraph highlights the gaps between lines too, and a highlight
 * that covers blank paper looks like a rendering bug.
 *
 * Returns null when the selection lies outside the page or is too small to be a
 * deliberate mark — a stray drag should not leave a speck behind.
 */
export function quadsFromRange(
  range: Range,
  pageBox: { left: number; top: number; width: number; height: number },
): Quad[] | null {
  if (pageBox.width <= 0 || pageBox.height <= 0) return null;
  if (typeof range.getClientRects !== 'function') return null;

  const raw = Array.from(range.getClientRects());
  if (raw.length === 0) return null;

  const quads: Quad[] = [];

  for (const rect of raw) {
    // A zero-height rect is a collapsed caret or a zero-width joiner between two
    // line boxes, not a selection of its own.
    if (rect.width <= 0 || rect.height <= 0) continue;

    const x = (rect.left - pageBox.left) / pageBox.width;
    const y = (rect.top - pageBox.top) / pageBox.height;
    const w = rect.width / pageBox.width;
    const h = rect.height / pageBox.height;

    // A rect is only ours if it actually overlaps the page box.
    //
    // This is the check that separates a real selection from one that ran off
    // the end of a page into the gutter — a drag across a page break reports
    // rects in *both* pages' coordinate spaces, and a mark drawn from the far
    // page's rect would land outside this page entirely.
    //
    // It has to be an overlap test rather than a bounds test. Text routinely sits
    // in the outer margins, so a rect starting at x = 0.95 is entirely normal;
    // rejecting on "starts past the middle" throws away real selections in the
    // right-hand margin, and rejecting on "starts past the right edge" rejects
    // the very text a reader highlights last.
    if (x >= 1 || y >= 1 || x + w <= 0 || y + h <= 0) continue;

    const quad: Quad = {
      x: clamp01(x),
      y: clamp01(y),
      w: Math.min(w, 1 - clamp01(x)),
      h: Math.min(h, 1 - clamp01(y)),
    };

    if (!isRenderableQuad(quad)) continue;

    // Grow by the padding, then clamp the *extent* so a quad at the right margin
    // stays visible instead of collapsing to nothing.
    quad.x = Math.max(0, quad.x - QUAD_PADDING);
    quad.y = Math.max(0, quad.y - QUAD_PADDING);
    quad.w = Math.min(quad.w + QUAD_PADDING * 2, 1 - quad.x);
    quad.h = Math.min(quad.h + QUAD_PADDING * 2, 1 - quad.y);

    if (isRenderableQuad(quad)) quads.push(quad);
  }

  return quads.length > 0 ? quads : null;
}

/**
 * Maps quads from the frame they were captured in to the frame on screen.
 *
 * Rotating the page by `delta` degrees clockwise turns the unit square, so a
 * quad maps to:
 *
 * -   0° → itself
 * -  90° → left edge `1 - y - h`, width `h`, height `w`
 * - 180° → the point reflection through the centre
 * - 270° → the remaining quarter turn
 *
 * Because the values are fractions of a unit square on both sides, no scaling
 * term is needed — that is the whole point of storing fractions. Rotating a
 * portrait page to landscape swaps the box's aspect ratio, and each quad's
 * width and height swap to match.
 *
 * `delta` is the *difference* between the captured angle and the current one,
 * not an absolute angle, so a page that was captured upright and is now held at
 * 90° maps with `delta = 90`.
 */
export function rotateQuads(quads: Quad[], delta: number): Quad[] {
  const turn = normalizeAngle(delta);
  if (turn === 0) return quads;

  return quads.map((q) => {
    switch (turn) {
      case 90:
        return { x: 1 - q.y - q.h, y: q.x, w: q.h, h: q.w };
      case 180:
        return { x: 1 - q.x - q.w, y: 1 - q.y - q.h, w: q.w, h: q.h };
      case 270:
        return { x: q.y, y: 1 - q.x - q.w, w: q.h, h: q.w };
    }
  });
}

/**
 * The quads to draw for one annotation on a page held at `currentAngle`.
 *
 * This is the single place the captured-frame bookkeeping happens; every caller
 * works in the frame the reader can see.
 */
export function quadsForAngle(quads: Quad[], capturedAngle: number, currentAngle: number): Quad[] {
  return rotateQuads(quads, rotationDelta(capturedAngle, currentAngle));
}

/**
 * How far the page has turned since a mark was captured.
 *
 * The *difference*, not an absolute angle: a mark captured upright and a page
 * now held at 90° map with a delta of 90, and a mark captured at 90° on a page
 * that is still at 90° maps with a delta of zero.
 */
export function rotationDelta(capturedAngle: number, currentAngle: number): number {
  return normalizeAngle(currentAngle) - normalizeAngle(capturedAngle);
}

/** The smallest `y` in a set of quads, for sorting by position on the page. */
export function topmost(quads: Quad[]): number {
  let best = Infinity;
  for (const q of quads) if (q.y < best) best = q.y;
  return Number.isFinite(best) ? best : 0;
}

/**
 * A point on the page, as a fraction of the page box.
 *
 * The same frame as [`Quad`]: a fraction of the page, measured from the top
 * left, in the frame the page was *displayed* in when the mark was made.
 *
 * A freehand stroke is a list of these and a shape is two of them, so the
 * point is the primitive every other piece of ink geometry is built from. It
 * is a fraction for the same reason a rectangle is: a point stored in pixels
 * is correct for exactly one moment of one zoom level.
 */
export interface PagePoint {
  x: number;
  y: number;
}

/**
 * Turns a point from the frame it was captured in into the frame on screen.
 *
 * The inverse of nothing in particular — it is the same quarter turn
 * [`rotateQuads`] applies to a rectangle, applied to a point. A point has no
 * width, so the mapping is simpler: 90° maps `(x, y)` to `(1 - y, x)`.
 *
 * The rotation is not decoration. A stroke drawn on a page held at 90° lives
 * in a frame whose axes are the page's, not the viewport's; turn the page
 * afterwards and those fractions now describe a different place unless the
 * angle is known — which is why the angle is stored with the mark.
 */
export function rotatePoint(point: PagePoint, delta: number): PagePoint {
  const turn = normalizeAngle(delta);
  switch (turn) {
    case 90:
      return { x: 1 - point.y, y: point.x };
    case 180:
      return { x: 1 - point.x, y: 1 - point.y };
    case 270:
      return { x: point.y, y: 1 - point.x };
    case 0:
      return { x: point.x, y: point.y };
    default: {
      const _exhaustive: never = turn;
      return _exhaustive;
    }
  }
}

/**
 * Turns a list of points from the frame they were captured in to the frame on
 * screen.
 *
 * The counterpart of [`quadsForAngle`] for ink: a stroke captured on a turned
 * page is drawn on the turned page, and one captured upright is drawn upright
 * whatever the reader does to the page afterwards.
 */
export function rotatePoints(points: PagePoint[], delta: number): PagePoint[] {
  if (normalizeAngle(delta) === 0) return points;
  return points.map((point) => rotatePoint(point, delta));
}

/**
 * The smallest distance from a point to any segment of a polyline.
 *
 * The eraser asks this question: "is the cursor near the ink?". A polyline
 * rather than a bounding box, because a bounding box would let the eraser
 * reach the empty space inside a wide loop.
 */
export function distanceToPolyline(points: PagePoint[], x: number, y: number): number {
  if (points.length === 0) return Infinity;
  if (points.length === 1) return Math.hypot(points[0].x - x, points[0].y - y);

  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    const d = distanceToSegment(points[i - 1], points[i], x, y);
    if (d < best) best = d;
  }
  return best;
}

/** The distance from a point to one line segment. */
export function distanceToSegment(a: PagePoint, b: PagePoint, x: number, y: number): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;

  // A zero-length segment is a point, not a line: the projection would divide
  // by zero, and the dot product of a pen that has not moved yet is exactly 0.
  if (lengthSquared === 0) return Math.hypot(a.x - x, a.y - y);

  let t = ((x - a.x) * dx + (y - a.y) * dy) / lengthSquared;
  t = Math.min(1, Math.max(0, t));
  return Math.hypot(a.x + t * dx - x, a.y + t * dy - y);
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * Ink, shapes and snapping (features 461–469, 475–476).
 *
 * Everything here is pure arithmetic over the page's own frame, and the frame
 * is the same one every other annotation uses: **a fraction of the page**.
 *
 * That rule is not a stylistic preference. Zoom, window size and display scale
 * are all multiplications of the same fraction, so a mark stored in pixels is
 * correct for exactly one moment of one zoom level — and a freehand stroke is
 * the mark most likely to be noticed when it is wrong, because a stroke that
 * drifts is a stroke that no longer looks like the handwriting.
 *
 * The geometry kinds are kept apart from the *mark* kinds on purpose. An ink
 * stroke is a list of points; a rectangle is a box; a line is two points; an
 * arrow is two points and a head. Modelling them as one "shape" with optional
 * fields is how a renderer ends up drawing a line with a rectangle's fill.
 */

import {
  distanceToPolyline,
  distanceToSegment,
  normalizeAngle,
  rotatePoint,
  rotatePoints,
  rotateQuads,
  type PagePoint,
  type Quad,
} from '@/lib/annotationGeometry';
import type { AnnotationType, MarkGeometry, ShapeKind, Signature, Stamp } from '@/lib/annotations';

/**
 * A box in screen pixels.
 *
 * The counterpart of the page's own frame: a rectangle the pointer happened to
 * be inside when the reader drew. It is only ever an input to a conversion —
 * nothing is stored in it.
 */
export interface PixelBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A point in screen pixels. Same deal as [`PixelBox`]: an input, never a store. */
export interface PixelPoint {
  x: number;
  y: number;
}

/**
 * The pen widths, as fractions of the page.
 *
 * A fraction rather than a pixel count, like everything else about a mark: the
 * ink is stored with the page, so it has to travel with the page. The
 * consequence is that the line thickens as the reader zooms in, which is not
 * how a physical pen behaves — but a pen width stored in pixels is right for
 * exactly one zoom level, and a stroke that changes weight as the reader
 * zooms is worse than one that scales.
 */
export const PEN_WIDTHS = [
  { name: 'Fine', value: 0.002 },
  { name: 'Medium', value: 0.004 },
  { name: 'Broad', value: 0.008 },
] as const;

/**
 * The highlighter's width, as a fraction of the page.
 *
 * Much broader than the pen's, because a highlighter lays down a band rather
 * than a line — and it is the one mark whose opacity matters, since the point
 * of a highlighter is that the words stay readable underneath it.
 */
export const HIGHLIGHTER_WIDTH = 0.014;

/** The opacity of the highlighter's ink, and of a highlight wash. */
export const HIGHLIGHTER_OPACITY = 0.35;

/** The arrow head's length, as a fraction of the page. */
export const ARROW_HEAD_FRACTION = 0.02;

/**
 * The tool the reader has chosen.
 *
 * A closed union, so the drawing surface has to handle every arm: there is no
 * "some other tool" that quietly does nothing.
 */
export type InkTool =
  | { kind: 'none' }
  | { kind: 'pen'; color: string; width: number }
  | { kind: 'highlighter'; color: string; width: number }
  | { kind: 'eraser'; width: number }
  | { kind: 'shape'; shape: ShapeKind; color: string; width: number }
  | { kind: 'text_box'; color: string }
  | { kind: 'stamp'; stamp: Stamp; color: string }
  | { kind: 'signature'; signature: Signature; color: string }
  | { kind: 'datetime'; color: string };

/** The tool that means "the reader is not drawing". */
export const NO_TOOL: InkTool = { kind: 'none' };

/**
 * A finished mark, ready to be stored.
 *
 * What the drawing surface hands back when the reader lifts the pen. It is
 * already in the page's frame and in the page's own units: fractions, and the
 * angle the page was held at while it was drawn.
 */
export interface InkDraft {
  annotation_type: AnnotationType;
  color: string;
  geometry: MarkGeometry;
  /** The boxes the mark occupies — its anchor on the page. */
  rects: Quad[];
  /** The page's total rotation when the mark was drawn. */
  rotation: number;
  /** The passage the mark is about, when it is about one. */
  selected_text: string;
  /** The mark's own text: a note, a caption, a timestamp, a URL. */
  content: string;
}

/** Whether a tool draws something, as opposed to passing pointers through. */
export function isDrawingTool(tool: InkTool): boolean {
  return tool.kind !== 'none';
}

/**
 * A mark in progress.
 *
 * Two kinds, because a freehand stroke and a dragged shape are the only two
 * ways the reader can make one: a run of points, or a drag from one corner to
 * another.
 */
export type LiveMark =
  { kind: 'points'; points: PagePoint[] } | { kind: 'drag'; from: PagePoint; to: PagePoint };

/** The default size of a placed stamp, as a fraction of the page. */
export const STAMP_SIZE = { w: 0.14, h: 0.055 } as const;

/** The default size of a placed signature, as a fraction of the page. */
export const SIGNATURE_SIZE = { w: 0.22, h: 0.09 } as const;

/**
 * The colour a mark is drawn with when the tool itself carries no colour.
 *
 * A stamp and a signature are a caption and a picture rather than strokes, so
 * they have no pen colour of their own. The default ink is the honest
 * fallback: it is a colour, and it is the one the reader's other marks use.
 */
export const DEFAULT_INK_COLOR = '#1f2937';

/**
 * Rotates a mark's geometry from the frame it was captured in to the frame on
 * screen.
 *
 * The counterpart of `quadsForAngle` for everything that is not a rectangle:
 * a stroke drawn on a turned page is drawn on the turned page, and a stamp
 * placed on an upright page stays where it was put when the reader turns the
 * page afterwards.
 */
export function rotateGeometry(geometry: MarkGeometry, delta: number): MarkGeometry {
  switch (geometry.kind) {
    case 'none':
      return geometry;
    case 'points':
      return { ...geometry, points: rotatePoints(geometry.points, delta) };
    case 'rect':
      return { ...geometry, ...boxFields(rotateQuads([geometry], delta)[0]) };
    case 'ellipse': {
      const centre = rotatePoint({ x: geometry.cx, y: geometry.cy }, delta);
      const turn = normalizeAngle(delta);
      // A quarter turn swaps the axes, so the radii swap with them.
      const swap = turn === 90 || turn === 270;
      return {
        kind: 'ellipse',
        cx: centre.x,
        cy: centre.y,
        rx: swap ? geometry.ry : geometry.rx,
        ry: swap ? geometry.rx : geometry.ry,
      };
    }
    case 'segment':
    case 'arrow':
      return {
        ...geometry,
        from: rotatePoint(geometry.from, delta),
        to: rotatePoint(geometry.to, delta),
      };
    case 'caret':
      return { ...geometry, ...caretFields(rotatePoint({ x: geometry.x, y: geometry.y }, delta)) };
    case 'image': {
      const box = rotateQuads(
        [{ x: geometry.x, y: geometry.y, w: geometry.w, h: geometry.h }],
        delta,
      )[0];
      return { ...geometry, ...boxFields(box) };
    }
    default: {
      const _exhaustive: never = geometry;
      return _exhaustive;
    }
  }
}

/** The rectangle fields of a quad, for spreading into a geometry variant. */
function boxFields(box: Quad): { x: number; y: number; w: number; h: number } {
  return { x: box.x, y: box.y, w: box.w, h: box.h };
}

/** The caret fields of a rotated point. */
function caretFields(point: PagePoint): { x: number; y: number } {
  return { x: point.x, y: point.y };
}

/**
 * Turns a mark in progress into a storable draft.
 *
 * Returns `null` when there is nothing to store: a click that did not move, a
 * stroke with a single point, or a tool that draws nothing. A mark with no
 * extent is not a mark, and storing one produces a rectangle the renderer
 * cannot draw.
 */
export function buildDraft(options: {
  live: LiveMark;
  tool: InkTool;
  rotation: number;
  /** The page's text lines, for snapping a shape to the text it surrounds. */
  lines?: Quad[];
}): InkDraft | null {
  const { live, tool, rotation } = options;
  const lines = options.lines ?? [];

  switch (tool.kind) {
    case 'none':
    case 'eraser':
      return null;

    case 'pen':
    case 'highlighter': {
      if (live.kind !== 'points' || live.points.length < 2) return null;
      // Thinned first, then smoothed: the opposite order would smooth the
      // mouse's staircase into a curve and then throw away the points that
      // curve was made of.
      const points = smoothStroke(simplifyStroke(live.points, 0.001));
      if (points.length < 2) return null;
      return {
        annotation_type: tool.kind === 'highlighter' ? 'highlighter' : 'ink',
        color: tool.color,
        geometry: { kind: 'points', points, width: tool.width },
        rects: strokeToRects(points),
        rotation,
        selected_text: '',
        content: '',
      };
    }

    case 'shape': {
      if (live.kind !== 'drag') return null;
      const box = rectForPoints([live.from, live.to]);
      if (box.w <= 0 && box.h <= 0) return null;

      if (tool.shape === 'line' || tool.shape === 'arrow') {
        return {
          annotation_type: tool.shape,
          color: tool.color,
          geometry:
            tool.shape === 'line'
              ? { kind: 'segment', from: live.from, to: live.to }
              : { kind: 'arrow', from: live.from, to: live.to },
          rects: [box],
          rotation,
          selected_text: '',
          content: '',
        };
      }

      // A shape drawn *around* something is pulled onto it (feature 468).
      const snapped = snapToText(box, lines);
      if (tool.shape === 'ellipse') {
        return {
          annotation_type: 'ellipse',
          color: tool.color,
          geometry: ellipseForPoints([
            { x: snapped.x, y: snapped.y },
            { x: snapped.x + snapped.w, y: snapped.y + snapped.h },
          ]),
          rects: [snapped],
          rotation,
          selected_text: '',
          content: '',
        };
      }
      return {
        annotation_type: 'rectangle',
        color: tool.color,
        geometry: { kind: 'rect', x: snapped.x, y: snapped.y, w: snapped.w, h: snapped.h },
        rects: [snapped],
        rotation,
        selected_text: '',
        content: '',
      };
    }

    case 'text_box': {
      if (live.kind !== 'drag') return null;
      const box = rectForPoints([live.from, live.to]);
      if (box.w <= 0 || box.h <= 0) return null;
      return {
        annotation_type: 'text_box',
        color: tool.color,
        geometry: { kind: 'rect', x: box.x, y: box.y, w: box.w, h: box.h },
        rects: [box],
        rotation,
        selected_text: '',
        content: '',
      };
    }

    case 'stamp': {
      const box = placedBox(live, STAMP_SIZE);
      if (tool.stamp.kind === 'image') {
        return {
          annotation_type: 'stamp',
          color: DEFAULT_INK_COLOR,
          geometry: {
            kind: 'image',
            x: box.x,
            y: box.y,
            w: box.w,
            h: box.h,
            data: tool.stamp.data,
            mime: tool.stamp.mime,
          },
          rects: [box],
          rotation,
          selected_text: '',
          content: '',
        };
      }
      return {
        annotation_type: 'stamp',
        color: DEFAULT_INK_COLOR,
        geometry: { kind: 'rect', x: box.x, y: box.y, w: box.w, h: box.h },
        rects: [box],
        rotation,
        selected_text: '',
        content: tool.stamp.text,
      };
    }

    case 'signature': {
      const box = placedBox(live, SIGNATURE_SIZE);
      return {
        annotation_type: 'signature',
        color: DEFAULT_INK_COLOR,
        geometry: {
          kind: 'image',
          x: box.x,
          y: box.y,
          w: box.w,
          h: box.h,
          data: tool.signature.data,
          mime: 'image/png',
        },
        rects: [box],
        rotation,
        selected_text: '',
        content: tool.signature.name,
      };
    }

    case 'datetime': {
      const box = placedBox(live, STAMP_SIZE);
      return {
        annotation_type: 'datetime',
        color: tool.color,
        geometry: { kind: 'rect', x: box.x, y: box.y, w: box.w, h: box.h },
        rects: [box],
        rotation,
        selected_text: '',
        // The instant is stamped, not recomputed on every read: a date and time
        // that changed when the page was reopened would be a lie.
        content: new Date().toISOString(),
      };
    }

    default: {
      const _exhaustive: never = tool;
      return _exhaustive;
    }
  }
}

/**
 * The box a placed object occupies.
 *
 * A click has no size, so a stamp or a signature takes its default size,
 * centred on the point the reader clicked.
 */
function placedBox(live: LiveMark, size: { w: number; h: number }): Quad {
  if (live.kind === 'points') {
    const point = live.points[0] ?? { x: 0, y: 0 };
    return { x: point.x - size.w / 2, y: point.y - size.h / 2, w: size.w, h: size.h };
  }
  const box = rectForPoints([live.from, live.to]);
  if (box.w > 0 || box.h > 0) return box;
  return { x: live.from.x - size.w / 2, y: live.from.y - size.h / 2, w: size.w, h: size.h };
}

/**
 * Converts screen points into page fractions.
 *
 * The only place a pixel count is allowed to exist, and it does not survive
 * the call: what comes out is a fraction of the page, which is the only frame
 * that survives a zoom.
 */
export function pointsToFractions(points: PixelPoint[], box: PixelBox): PagePoint[] {
  if (box.width <= 0 || box.height <= 0) {
    // A page with no size cannot have a fraction of it. Returning the origin
    // is honest; returning the pixel numbers would be a lie the caller would
    // store.
    return points.map(() => ({ x: 0, y: 0 }));
  }
  return points.map((point) => ({
    x: (point.x - box.left) / box.width,
    y: (point.y - box.top) / box.height,
  }));
}

/**
 * Converts page fractions back into screen points.
 *
 * The inverse of [`pointsToFractions`], and the reason the fraction is worth
 * keeping: a mark read back out of the database can be put on the screen
 * again at any zoom, because the only thing that changed is the box.
 */
export function fractionsToPoints(fractions: PagePoint[], box: PixelBox): PixelPoint[] {
  return fractions.map((fraction) => ({
    x: box.left + fraction.x * box.width,
    y: box.top + fraction.y * box.height,
  }));
}

/**
 * Drops the points that do not change the shape of a stroke.
 *
 * Ramer–Douglas–Peucker: a point is dropped when it is closer than
 * `tolerance` to the line between the points that bracket it. A mouse
 * produces a point every few pixels and almost all of them say nothing; a
 * tablet produces a smooth curve that does not need thinning at all.
 *
 * `tolerance` is a fraction of the page, like everything else here.
 */
export function simplifyStroke(points: PagePoint[], tolerance: number): PagePoint[] {
  if (points.length < 3) return [...points];

  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  // An explicit stack rather than recursion: a long stroke can be thousands of
  // points, and the recursion depth of the naive implementation is the number
  // of points that survive — which is exactly the case that would overflow.
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop() as [number, number];
    if (last <= first + 1) continue;

    let furthest = -1;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const distance = distanceToSegment(points[first], points[last], points[i].x, points[i].y);
      if (distance > furthest) {
        furthest = distance;
        index = i;
      }
    }

    if (furthest > tolerance && index > 0) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }

  return points.filter((_, index) => keep[index] === 1);
}

/**
 * Rounds off the corners of a stroke.
 *
 * Chaikin's corner cutting: each segment is replaced by two shorter segments
 * a quarter and three quarters of the way along it, and the result is a
 * curve that passes through the original points without the corners. The
 * first and last points are kept, so a stroke still starts and ends where the
 * reader put the pen.
 */
export function smoothStroke(points: PagePoint[], iterations = 2): PagePoint[] {
  if (points.length < 3) return [...points];

  let current = points;
  for (let pass = 0; pass < iterations; pass++) {
    const next: PagePoint[] = [current[0]];
    for (let i = 0; i < current.length - 1; i++) {
      const p = current[i];
      const q = current[i + 1];
      next.push({ x: p.x * 0.75 + q.x * 0.25, y: p.y * 0.75 + q.y * 0.25 });
      next.push({ x: p.x * 0.25 + q.x * 0.75, y: p.y * 0.25 + q.y * 0.75 });
    }
    next.push(current[current.length - 1]);
    current = next;
  }
  return current;
}

/**
 * The page-fraction boxes a stroke occupies.
 *
 * A stroke is stored as its points, but the *anchor* — the region of the page
 * the mark covers, which is what the annotation panel and the thumbnail rail
 * talk about — is a set of boxes.
 *
 * A stroke drawn in two disjoint runs (the pen lifted and put down again)
 * occupies two boxes, not one: a single bounding box around both would say
 * the mark covers the gap between them, and the eraser would then reach into
 * that gap.
 */
export function strokeToRects(points: PagePoint[], minGap = 0.01): Quad[] {
  if (points.length === 0) return [];

  // The pen's own sampling decides where a stroke was lifted: a gap far larger
  // than the rest of the stroke's steps is the pen leaving the paper, not a
  // slow drag. A fixed threshold would split a sparse stroke into a dozen
  // boxes, and the mark would say it covers pages it never touched.
  let spacing = Infinity;
  for (let i = 1; i < points.length; i++) {
    const gap = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    if (gap < spacing) spacing = gap;
  }
  const threshold = Math.max(minGap, spacing * 4);

  const runs: PagePoint[][] = [];
  let run: PagePoint[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const gap = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    if (gap > threshold) {
      runs.push(run);
      run = [points[i]];
    } else {
      run.push(points[i]);
    }
  }
  runs.push(run);

  return runs.map(rectForPoints);
}

/**
 * Whether a point is close enough to a stroke to erase it.
 *
 * The radius is a fraction of the page, so the eraser's reach grows with the
 * page exactly as the ink does. A reader erasing at 400% expects to be able
 * to hit a thin line, and one whose reach shrank with the zoom would be
 * unusable.
 */
export function hitTestStroke(points: PagePoint[], x: number, y: number, radius: number): boolean {
  return distanceToPolyline(points, x, y) <= radius;
}

/**
 * The bounding box of a set of points.
 *
 * A box with no width or height when there are no points: a mark with no
 * extent is not a mark, and pretending otherwise would store a rectangle the
 * renderer cannot draw.
 */
export function rectForPoints(points: PagePoint[]): Quad {
  if (points.length === 0) return { x: 0, y: 0, w: 0, h: 0 };

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    if (point.x < minX) minX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.x > maxX) maxX = point.x;
    if (point.y > maxY) maxY = point.y;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/**
 * The ellipse inscribed in a set of points.
 *
 * The reader drew *around* something, so the ellipse takes the bounding box
 * of what they drew and sits inside it — which is not the same shape as the
 * box, and is why the ellipse keeps its own centre and radii.
 */
export function ellipseForPoints(points: PagePoint[]): MarkGeometry & { kind: 'ellipse' } {
  const box = rectForPoints(points);
  return {
    kind: 'ellipse',
    cx: box.x + box.w / 2,
    cy: box.y + box.h / 2,
    rx: box.w / 2,
    ry: box.h / 2,
  };
}

/** An arrow: a shaft and the two barbs at its head. */
export interface Arrow {
  from: PagePoint;
  to: PagePoint;
  head: [PagePoint, PagePoint];
}

/**
 * An arrow between two points, with its head.
 *
 * The head is two barbs a quarter of the way back from the tip, splayed
 * symmetrically about the shaft. The barb length is a fraction of the page,
 * so the head grows with the page rather than with the arrow — a very short
 * arrow would otherwise end up with a head longer than its shaft.
 */
export function arrowForPoints(from: PagePoint, to: PagePoint): Arrow {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);

  if (length === 0) {
    return { from, to, head: [{ ...to }, { ...to }] };
  }

  const angle = Math.atan2(dy, dx);
  const spread = Math.PI / 8;
  const barb = ARROW_HEAD_FRACTION;

  return {
    from,
    to,
    head: [
      {
        x: to.x - barb * Math.cos(angle - spread),
        y: to.y - barb * Math.sin(angle - spread),
      },
      {
        x: to.x - barb * Math.cos(angle + spread),
        y: to.y - barb * Math.sin(angle + spread),
      },
    ],
  };
}

/**
 * Snaps a drawn shape to the text it surrounds (feature 468).
 *
 * A shape drawn by hand around a paragraph lands a few pixels off the
 * paragraph's edges. The text layer knows where the lines actually are, so
 * the shape is pulled onto them: the lines whose middle falls inside the drawn
 * box are collected, and the box becomes their bounds.
 *
 * A shape drawn around nothing — a diagram, a table, a piece of white space —
 * has no lines to snap to and is left exactly as it was drawn. Snapping it to
 * the nearest line would move a mark the reader placed on purpose.
 */
export function snapToText(box: Quad, lines: Quad[]): Quad {
  if (lines.length === 0) return box;

  const tolerance = 0.02;
  const caught: PagePoint[] = [];

  for (const line of lines) {
    const cx = line.x + line.w / 2;
    const cy = line.y + line.h / 2;
    const inside =
      cx >= box.x - tolerance &&
      cx <= box.x + box.w + tolerance &&
      cy >= box.y - tolerance &&
      cy <= box.y + box.h + tolerance;
    if (!inside) continue;
    caught.push({ x: line.x, y: line.y }, { x: line.x + line.w, y: line.y + line.h });
  }

  if (caught.length === 0) return box;
  return rectForPoints(caught);
}

/**
 * Whether a point is close enough to a mark to erase it.
 *
 * The eraser works on whatever it touches: a stroke, a shape's outline, a
 * closed shape's interior. A mark with no geometry — a plain highlight — is
 * never hit, because there is nothing on the page to hit.
 */
export function hitTestGeometry(
  geometry: MarkGeometry,
  x: number,
  y: number,
  radius: number,
): boolean {
  switch (geometry.kind) {
    case 'none':
      return false;
    case 'points':
      return hitTestStroke(geometry.points, x, y, radius);
    case 'segment':
    case 'arrow':
      return hitTestStroke([geometry.from, geometry.to], x, y, radius);
    case 'rect':
      return (
        x >= geometry.x - radius &&
        x <= geometry.x + geometry.w + radius &&
        y >= geometry.y - radius &&
        y <= geometry.y + geometry.h + radius
      );
    case 'ellipse': {
      if (geometry.rx <= 0 || geometry.ry <= 0) return false;
      // The ellipse is scaled to a unit circle, and the distance from the
      // scaled point to the circle's outline is scaled back by the *smaller*
      // radius — the worst case, so a hit is never claimed where there is
      // none.
      const sx = (x - geometry.cx) / geometry.rx;
      const sy = (y - geometry.cy) / geometry.ry;
      const r = Math.hypot(sx, sy);
      if (r <= 1) return true; // inside the shape
      return (r - 1) * Math.min(geometry.rx, geometry.ry) <= radius;
    }
    case 'caret':
      return (
        Math.abs(x - geometry.x) <= radius &&
        y >= geometry.y - radius &&
        y <= geometry.y + geometry.h + radius
      );
    case 'image': {
      // A picture is a box on the page, so the eraser reaches it the way it
      // reaches any other box.
      return (
        x >= geometry.x - radius &&
        x <= geometry.x + geometry.w + radius &&
        y >= geometry.y - radius &&
        y <= geometry.y + geometry.h + radius
      );
    }
    default: {
      const _exhaustive: never = geometry;
      return _exhaustive;
    }
  }
}

/**
 * The SVG path data for a polyline.
 *
 * The coordinates are fractions, and the surface they are drawn on has the
 * unit square as its view box, so the path scales with the page without a
 * single measurement being taken.
 */
export function pathForPoints(points: PagePoint[]): string {
  if (points.length === 0) return '';
  const [first, ...rest] = points;
  let d = `M ${first.x} ${first.y}`;
  for (const point of rest) d += ` L ${point.x} ${point.y}`;
  return d;
}

/** The SVG path data for an arrow: the shaft and its two barbs. */
export function arrowPath(arrow: Arrow): string {
  const shaft = pathForPoints([arrow.from, arrow.to]);
  const [left, right] = arrow.head;
  return `${shaft} L ${left.x} ${left.y} M ${arrow.to.x} ${arrow.to.y} L ${right.x} ${right.y}`;
}

/**
 * A squiggly underline's path, along the bottom edge of a text band.
 *
 * Adobe calls this a "squiggly" underline and it is the one text mark that is
 * a *drawing* rather than a rule: a wave drawn under the words, so that a
 * reader can see at a glance that something was marked without reading the
 * mark's type. The wave's period and depth are fractions of the page, so it
 * looks the same at every zoom.
 */
export function squigglyPath(quads: Quad[], amplitude = 0.004, period = 0.02): string {
  let d = '';
  for (const quad of quads) {
    const base = quad.y + quad.h;
    const waves = Math.max(1, Math.round(quad.w / period));
    const steps = waves * 8;
    for (let i = 0; i <= steps; i++) {
      const x = quad.x + (quad.w * i) / steps;
      const y = base + Math.sin((i / steps) * Math.PI * 2 * waves) * amplitude;
      d += `${i === 0 ? 'M' : ' L'} ${x} ${y}`;
    }
  }
  return d;
}

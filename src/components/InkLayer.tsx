import { useCallback, useRef, useState } from 'react';
import {
  rotatePoints,
  rotateQuads,
  rotationDelta,
  type PagePoint,
  type Quad,
} from '@/lib/annotationGeometry';
import {
  arrowForPoints,
  arrowPath,
  buildDraft,
  hitTestGeometry,
  isDrawingTool,
  pathForPoints,
  pointsToFractions,
  rotateGeometry,
  squigglyPath,
  type InkDraft,
  type InkTool,
  type LiveMark,
} from '@/lib/ink';
import type { Annotation, AnnotationType, MarkGeometry } from '@/lib/annotations';

/**
 * The colour a tool that has no colour of its own is drawn with.
 *
 * A stamp and a signature are pictures or captions rather than strokes, so
 * they carry no pen colour. The default ink is the honest fallback: it is the
 * colour the reader's other marks use, and it is a colour rather than a
 * transparent nothing.
 */
const DEFAULT_INK_COLOR = '#1f2937';

/**
 * The drawing surface (features 461–474).
 *
 * It sits **above** the text layer and does nothing at all until the reader
 * picks a tool: with no tool the surface is `pointer-events: none` and the
 * page behaves exactly as it did before, which is the whole point. A reader
 * who has not asked to draw must still be able to select the words they are
 * reading — a drawing surface that swallows pointers is a surface that breaks
 * reading.
 *
 * The marks it draws are **fractions of the page**, and the surface's own
 * coordinate system says so: the SVG's view box is the unit square, stretched
 * over the page box. So a stroke's path data is the same at every zoom, and
 * the rendered stroke is the same size as the page it is on. That is the rule
 * the rest of the annotation system obeys, and obeying it here is what stops
 * the ink from drifting away from the words when the reader zooms.
 *
 * The labels and the placed pictures are HTML rather than SVG, because the
 * surface is stretched non-uniformly and an SVG glyph would be stretched with
 * it — a date and time stamp that reads 40% taller than it is wide.
 */
export interface InkLayerProps {
  /** The page's marks. Only the ones the ink layer paints are drawn here. */
  annotations: Annotation[];
  /** The tool the reader has chosen. `none` leaves the page untouched. */
  tool: InkTool;
  /** The page's current total rotation, in degrees. */
  rotation: number;
  /**
   * The page's text lines, as page fractions.
   *
   * A shape drawn around a passage is pulled onto the lines it surrounds
   * (feature 468). Without them the shape stays exactly where it was drawn.
   */
  lines?: Quad[];
  /** Called with a finished mark. */
  onCreate?: (draft: InkDraft) => void;
  /** Called with the ids of the marks the eraser removed. */
  onErase?: (ids: string[]) => void;
}

export function InkLayer({
  annotations,
  tool,
  rotation,
  lines = [],
  onCreate,
  onErase,
}: InkLayerProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState<LiveMark | null>(null);

  /** The point under the pointer, as a fraction of the page. */
  const pointAt = useCallback((event: React.PointerEvent<HTMLDivElement>): PagePoint => {
    const box = surfaceRef.current?.getBoundingClientRect();
    if (!box || box.width <= 0 || box.height <= 0) return { x: 0, y: 0 };
    const [point] = pointsToFractions([{ x: event.clientX, y: event.clientY }], box);
    return point ?? { x: 0, y: 0 };
  }, []);

  /** The marks the eraser reaches at a point. */
  const eraseAt = useCallback(
    (point: PagePoint) => {
      if (tool.kind !== 'eraser') return;
      const hit = annotations
        .filter((annotation) =>
          hitTestGeometry(
            rotateGeometry(annotation.geometry, rotationDelta(annotation.rotation, rotation)),
            point.x,
            point.y,
            tool.width,
          ),
        )
        .map((annotation) => annotation.id);
      if (hit.length > 0) onErase?.(hit);
    },
    [annotations, onErase, rotation, tool],
  );

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!isDrawingTool(tool)) return;
      const point = pointAt(event);

      if (tool.kind === 'eraser') {
        eraseAt(point);
        return;
      }

      // A stamp, a signature or a date and time is *placed*, not drawn: one
      // click, at a default size, wherever the reader clicked.
      if (tool.kind === 'stamp' || tool.kind === 'signature' || tool.kind === 'datetime') {
        const draft = buildDraft({
          live: { kind: 'points', points: [point] },
          tool,
          rotation,
        });
        if (draft) onCreate?.(draft);
        return;
      }

      // Without this the browser starts a text selection under the pen, and
      // the reader ends up with a selection instead of a stroke.
      event.preventDefault();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // A browser that refuses the capture still delivers the events to the
        // element under the pointer, which is enough to draw.
      }

      setLive(
        tool.kind === 'shape' || tool.kind === 'text_box'
          ? { kind: 'drag', from: point, to: point }
          : { kind: 'points', points: [point] },
      );
    },
    [eraseAt, onCreate, pointAt, rotation, tool],
  );

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!live) return;
      const point = pointAt(event);
      setLive((current) => {
        if (!current) return current;
        if (current.kind === 'points') {
          return { kind: 'points', points: [...current.points, point] };
        }
        return { kind: 'drag', from: current.from, to: point };
      });
    },
    [live, pointAt],
  );

  const handlePointerUp = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!live) return;
      const draft = buildDraft({ live, tool, rotation, lines });
      setLive(null);
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      } catch {
        // See above: a refused capture is not a failure worth reporting.
      }
      if (draft) onCreate?.(draft);
    },
    [live, lines, onCreate, rotation, tool],
  );

  const active = isDrawingTool(tool);

  return (
    <div
      ref={surfaceRef}
      className={active ? 'ink-layer ink-layer--active' : 'ink-layer'}
      data-testid="ink-layer"
      data-tool={tool.kind}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <svg className="ink-surface" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden>
        {annotations.map((annotation) => (
          <MarkSvg
            key={annotation.id}
            type={annotation.annotation_type}
            color={annotation.color}
            geometry={annotation.geometry}
            rects={annotation.rects}
            delta={rotationDelta(annotation.rotation, rotation)}
          />
        ))}

        {live && <LiveSvg live={live} tool={tool} color={toolColor(tool)} />}
      </svg>

      <div className="ink-overlays">
        {annotations.map((annotation) => (
          <MarkOverlay
            key={annotation.id}
            type={annotation.annotation_type}
            color={annotation.color}
            geometry={annotation.geometry}
            rects={annotation.rects}
            content={annotation.content}
            delta={rotationDelta(annotation.rotation, rotation)}
          />
        ))}
      </div>
    </div>
  );
}

/** The colour a tool draws with. */
function toolColor(tool: InkTool): string {
  switch (tool.kind) {
    case 'pen':
    case 'highlighter':
    case 'shape':
    case 'text_box':
    case 'datetime':
      return tool.color;
    case 'stamp':
    case 'signature':
      // A stamp and a signature are pictures or captions, not strokes, so
      // they have no pen colour of their own. The colour they are drawn with
      // is the one they carry, and the default ink is the honest fallback.
      return DEFAULT_INK_COLOR;
    case 'eraser':
    case 'none':
      return DEFAULT_INK_COLOR;
    default: {
      const _exhaustive: never = tool;
      return _exhaustive;
    }
  }
}

interface ShapeProps {
  type: AnnotationType;
  color: string;
  geometry: MarkGeometry;
  rects: Quad[];
  content: string;
  /** How far the page has turned since the mark was captured. */
  delta: number;
}

/**
 * The SVG half of a mark.
 *
 * Everything that is a *shape* — a stroke, a box, a line, an arrow, a wave —
 * is drawn here, in page fractions. The unit-square view box means the path
 * data is the same at every zoom, so nothing has to be recomputed when the
 * reader zooms.
 */
function MarkSvg({ type, color, geometry, rects, delta }: Omit<ShapeProps, 'content'>) {
  switch (type) {
    case 'squiggly': {
      const quads = rotateQuads(rects, delta);
      if (quads.length === 0) return null;
      return (
        <path
          className="ink-squiggly"
          data-ink-type={type}
          d={squigglyPath(quads)}
          stroke={color}
          fill="none"
        />
      );
    }

    case 'caret': {
      if (geometry.kind !== 'caret') return null;
      const at = rotatePoints([{ x: geometry.x, y: geometry.y }], delta)[0];
      if (!at) return null;
      return (
        <line
          className="ink-caret"
          data-ink-type={type}
          x1={at.x}
          y1={at.y}
          x2={at.x}
          y2={at.y + geometry.h}
          stroke={color}
        />
      );
    }

    case 'ink':
    case 'highlighter': {
      if (geometry.kind !== 'points') return null;
      const points = rotatePoints(geometry.points, delta);
      if (points.length < 2) return null;
      return (
        <path
          className={type === 'highlighter' ? 'ink-highlighter' : 'ink-stroke'}
          data-ink-type={type}
          d={pathForPoints(points)}
          stroke={color}
          strokeWidth={geometry.width}
          fill="none"
        />
      );
    }

    case 'rectangle':
    case 'text_box':
    case 'sticky_note':
    case 'datetime':
    case 'stamp': {
      if (geometry.kind !== 'rect') return null;
      const box = rotateQuads(
        [{ x: geometry.x, y: geometry.y, w: geometry.w, h: geometry.h }],
        delta,
      )[0];
      return (
        <rect
          className={type === 'sticky_note' ? 'ink-sticky' : 'ink-shape'}
          data-ink-type={type}
          x={box.x}
          y={box.y}
          width={box.w}
          height={box.h}
          stroke={color}
          fill="none"
        />
      );
    }

    case 'ellipse': {
      if (geometry.kind !== 'ellipse') return null;
      const ellipse = rotateGeometry(geometry, delta);
      if (ellipse.kind !== 'ellipse') return null;
      return (
        <ellipse
          className="ink-shape"
          data-ink-type={type}
          cx={ellipse.cx}
          cy={ellipse.cy}
          rx={ellipse.rx}
          ry={ellipse.ry}
          stroke={color}
          fill="none"
        />
      );
    }

    case 'line': {
      if (geometry.kind !== 'segment') return null;
      const from = rotatePoints([geometry.from], delta)[0];
      const to = rotatePoints([geometry.to], delta)[0];
      if (!from || !to) return null;
      return (
        <line
          className="ink-shape"
          data-ink-type={type}
          x1={from.x}
          y1={from.y}
          x2={to.x}
          y2={to.y}
          stroke={color}
        />
      );
    }

    case 'arrow': {
      if (geometry.kind !== 'arrow') return null;
      const from = rotatePoints([geometry.from], delta)[0];
      const to = rotatePoints([geometry.to], delta)[0];
      if (!from || !to) return null;
      return (
        <path
          className="ink-shape"
          data-ink-type={type}
          d={arrowPath(arrowForPoints(from, to))}
          stroke={color}
          fill="none"
        />
      );
    }

    case 'margin_note': {
      if (geometry.kind !== 'rect') return null;
      const box = rotateQuads(
        [{ x: geometry.x, y: geometry.y, w: geometry.w, h: geometry.h }],
        delta,
      )[0];
      const first = rotateQuads(rects, delta)[0];
      return (
        <g className="ink-margin" data-ink-type={type}>
          {first && (
            <line
              x1={box.x}
              y1={box.y + box.h / 2}
              x2={first.x + first.w / 2}
              y2={first.y + first.h / 2}
              stroke={color}
            />
          )}
          <rect x={box.x} y={box.y} width={box.w} height={box.h} stroke={color} fill="none" />
        </g>
      );
    }

    case 'link': {
      const quads = rotateQuads(rects, delta);
      if (quads.length === 0) return null;
      return (
        <g className="ink-link" data-ink-type={type}>
          {quads.map((quad, index) => (
            <rect
              key={index}
              x={quad.x}
              y={quad.y}
              width={quad.w}
              height={quad.h}
              stroke={color}
              fill="none"
            />
          ))}
        </g>
      );
    }

    case 'signature': {
      // A signature is a picture, and a picture is an HTML overlay.
      return null;
    }

    case 'highlight':
    case 'underline':
    case 'strikeout': {
      // The band marks are painted by the annotation layer, which sits under
      // the text so the words stay legible through them.
      return null;
    }

    default: {
      const _exhaustive: never = type;
      return _exhaustive;
    }
  }
}

/**
 * The HTML half of a mark: its text, and any picture it carries.
 *
 * HTML rather than SVG because the surface is stretched non-uniformly to fill
 * the page, and an SVG glyph would be stretched with it.
 */
function MarkOverlay({ type, color, geometry, content, delta }: ShapeProps) {
  switch (type) {
    case 'text_box':
    case 'datetime':
    case 'margin_note':
    case 'sticky_note': {
      if (geometry.kind !== 'rect') return null;
      return (
        <div
          className="ink-label"
          data-ink-type={type}
          data-testid="ink-label"
          style={labelStyle(geometry, delta, color)}
        >
          {content}
        </div>
      );
    }

    case 'stamp': {
      // A text stamp is a box with a caption; an uploaded stamp is a picture.
      if (geometry.kind === 'rect') {
        return (
          <div
            className="ink-label ink-label--stamp"
            data-ink-type={type}
            data-testid="ink-label"
            style={labelStyle(geometry, delta, color)}
          >
            {content}
          </div>
        );
      }
      if (geometry.kind === 'image') {
        return (
          <img
            className="ink-picture"
            data-ink-type={type}
            data-testid="ink-picture"
            src={`data:${geometry.mime};base64,${geometry.data}`}
            alt="Stamp"
            style={pictureStyle(geometry, delta)}
          />
        );
      }
      return null;
    }

    case 'signature': {
      if (geometry.kind !== 'image') return null;
      return (
        <img
          className="ink-picture"
          data-ink-type={type}
          data-testid="ink-picture"
          src={`data:${geometry.mime};base64,${geometry.data}`}
          alt="Signature"
          style={pictureStyle(geometry, delta)}
        />
      );
    }

    case 'highlight':
    case 'underline':
    case 'strikeout':
    case 'squiggly':
    case 'caret':
    case 'ink':
    case 'highlighter':
    case 'rectangle':
    case 'ellipse':
    case 'line':
    case 'arrow':
    case 'link': {
      // Drawn in the SVG half: nothing here but shapes.
      return null;
    }

    default: {
      const _exhaustive: never = type;
      return _exhaustive;
    }
  }
}

/** The position of a label, as percentages of the page box. */
function labelStyle(
  geometry: MarkGeometry & { kind: 'rect' },
  delta: number,
  color: string,
): React.CSSProperties {
  const box = rotateQuads(
    [{ x: geometry.x, y: geometry.y, w: geometry.w, h: geometry.h }],
    delta,
  )[0];
  return {
    left: `${box.x * 100}%`,
    top: `${box.y * 100}%`,
    width: `${box.w * 100}%`,
    height: `${box.h * 100}%`,
    color,
  };
}

/** The position of a placed picture, as percentages of the page box. */
function pictureStyle(
  geometry: MarkGeometry & { kind: 'image' },
  delta: number,
): React.CSSProperties {
  const box = rotateQuads(
    [{ x: geometry.x, y: geometry.y, w: geometry.w, h: geometry.h }],
    delta,
  )[0];
  return {
    left: `${box.x * 100}%`,
    top: `${box.y * 100}%`,
    width: `${box.w * 100}%`,
    height: `${box.h * 100}%`,
  };
}

/** The mark being drawn right now, in the same shapes as a stored one. */
function LiveSvg({ live, tool, color }: { live: LiveMark; tool: InkTool; color: string }) {
  switch (tool.kind) {
    case 'pen':
    case 'highlighter': {
      const points = live.kind === 'points' ? live.points : [live.from, live.to];
      if (points.length < 2) return null;
      return (
        <path
          className={tool.kind === 'highlighter' ? 'ink-highlighter' : 'ink-stroke'}
          data-ink-live="true"
          d={pathForPoints(points)}
          stroke={color}
          strokeWidth={tool.width}
          fill="none"
        />
      );
    }

    case 'shape':
    case 'text_box': {
      if (live.kind !== 'drag') return null;
      const from = live.from;
      const to = live.to;
      const box = {
        x: Math.min(from.x, to.x),
        y: Math.min(from.y, to.y),
        w: Math.abs(to.x - from.x),
        h: Math.abs(to.y - from.y),
      };
      if (tool.kind === 'text_box' || tool.shape === 'rectangle') {
        return (
          <rect
            className="ink-shape"
            data-ink-live="true"
            x={box.x}
            y={box.y}
            width={box.w}
            height={box.h}
            stroke={color}
            fill="none"
          />
        );
      }
      if (tool.shape === 'ellipse') {
        return (
          <ellipse
            className="ink-shape"
            data-ink-live="true"
            cx={box.x + box.w / 2}
            cy={box.y + box.h / 2}
            rx={box.w / 2}
            ry={box.h / 2}
            stroke={color}
            fill="none"
          />
        );
      }
      const arrow = arrowForPoints(from, to);
      return (
        <path
          className="ink-shape"
          data-ink-live="true"
          d={tool.shape === 'arrow' ? arrowPath(arrow) : `M ${from.x} ${from.y} L ${to.x} ${to.y}`}
          stroke={color}
          fill="none"
        />
      );
    }

    case 'none':
    case 'eraser':
    case 'stamp':
    case 'signature':
    case 'datetime': {
      // None of these draws a preview: the first two draw nothing at all, and
      // the rest are placed rather than dragged.
      return null;
    }

    default: {
      const _exhaustive: never = tool;
      return _exhaustive;
    }
  }
}

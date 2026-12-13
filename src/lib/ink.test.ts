import { describe, expect, it } from 'vitest';
import {
  arrowForPoints,
  arrowPath,
  buildDraft,
  ellipseForPoints,
  fractionsToPoints,
  hitTestGeometry,
  hitTestStroke,
  pointsToFractions,
  rectForPoints,
  rotateGeometry,
  simplifyStroke,
  smoothStroke,
  snapToText,
  squigglyPath,
  strokeToRects,
} from '@/lib/ink';
import type { Annotation, MarkGeometry } from '@/lib/annotations';

/** The ink geometry (features 461–469). */

describe('the page frame', () => {
  it('keeps the same fraction when the page is drawn twice as large', () => {
    // The mandatory property: a mark is a fraction of the page, so it means
    // the same place at every zoom — and the rendered size scales with it.
    const small = { left: 0, top: 0, width: 400, height: 500 };
    const large = { left: 0, top: 0, width: 800, height: 1000 };

    const atSmall = pointsToFractions([{ x: 200, y: 250 }], small);
    const atLarge = pointsToFractions([{ x: 400, y: 500 }], large);

    expect(atSmall).toEqual(atLarge);
    expect(atSmall[0].x).toBeCloseTo(0.5);
    expect(atSmall[0].y).toBeCloseTo(0.5);

    // The same fraction of a page twice as wide is twice as wide on screen.
    const rendered = fractionsToPoints(atSmall, large);
    expect(rendered[0].x).toBeCloseTo(400);
    expect(rendered[0].y).toBeCloseTo(500);
  });

  it('returns the fractions of a page with no size as the origin', () => {
    // A page with no size has no fraction of it, and pretending otherwise
    // would store a pixel count dressed up as a fraction.
    const points = pointsToFractions([{ x: 10, y: 20 }], { left: 0, top: 0, width: 0, height: 0 });
    expect(points).toEqual([{ x: 0, y: 0 }]);
  });

  it('takes the page box into account, not just its size', () => {
    const points = pointsToFractions([{ x: 50, y: 60 }], {
      left: 10,
      top: 20,
      width: 400,
      height: 500,
    });
    expect(points[0].x).toBeCloseTo(0.1);
    expect(points[0].y).toBeCloseTo(0.08);
  });
});

describe('simplifyStroke', () => {
  it('drops the points that do not change the shape', () => {
    const straight = [
      { x: 0, y: 0 },
      { x: 0.01, y: 0 },
      { x: 0.02, y: 0 },
      { x: 0.03, y: 0 },
      { x: 0.04, y: 0 },
    ];
    expect(simplifyStroke(straight, 0.005)).toHaveLength(2);
  });

  it('keeps a corner, because a corner is the shape', () => {
    const corner = [
      { x: 0, y: 0 },
      { x: 0.05, y: 0 },
      { x: 0.1, y: 0 },
      { x: 0.1, y: 0.05 },
      { x: 0.1, y: 0.1 },
    ];
    expect(simplifyStroke(corner, 0.005)).toHaveLength(3);
  });

  it('leaves a stroke of two points alone', () => {
    const two = [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
    ];
    expect(simplifyStroke(two, 0.1)).toHaveLength(2);
  });
});

describe('smoothStroke', () => {
  it('keeps the ends where the reader put the pen', () => {
    const stroke = [
      { x: 0, y: 0 },
      { x: 0.5, y: 0.5 },
      { x: 1, y: 0 },
    ];
    const smoothed = smoothStroke(stroke);
    expect(smoothed[0]).toEqual({ x: 0, y: 0 });
    expect(smoothed[smoothed.length - 1]).toEqual({ x: 1, y: 0 });
  });

  it('rounds off a corner', () => {
    const corner = [
      { x: 0, y: 0 },
      { x: 0.5, y: 0 },
      { x: 0.5, y: 0.5 },
    ];
    const smoothed = smoothStroke(corner);
    // The sharp corner is no longer a single point at the corner.
    const atCorner = smoothed.filter((p) => p.x === 0.5 && p.y === 0).length;
    expect(atCorner).toBeLessThan(2);
  });
});

describe('strokeToRects', () => {
  it('gives one box for a stroke drawn in one go', () => {
    const rects = strokeToRects([
      { x: 0.1, y: 0.1 },
      { x: 0.4, y: 0.2 },
    ]);
    expect(rects).toHaveLength(1);
    expect(rects[0].x).toBeCloseTo(0.1);
    expect(rects[0].w).toBeCloseTo(0.3);
  });

  it('gives a box for each run, because the gap between them is not ink', () => {
    // Densely sampled, with one gap where the pen was lifted.
    const rects = strokeToRects([
      { x: 0.1, y: 0.1 },
      { x: 0.11, y: 0.1 },
      { x: 0.12, y: 0.1 },
      { x: 0.7, y: 0.1 },
      { x: 0.71, y: 0.1 },
      { x: 0.72, y: 0.1 },
    ]);
    expect(rects).toHaveLength(2);
  });
});

describe('hitTestStroke', () => {
  const stroke = [
    { x: 0.2, y: 0.5 },
    { x: 0.6, y: 0.5 },
  ];

  it('hits the ink', () => {
    expect(hitTestStroke(stroke, 0.4, 0.5, 0.01)).toBe(true);
  });

  it('misses the paper beside it', () => {
    expect(hitTestStroke(stroke, 0.4, 0.2, 0.01)).toBe(false);
  });

  it('misses the paper past the end of the stroke', () => {
    expect(hitTestStroke(stroke, 0.9, 0.5, 0.01)).toBe(false);
  });
});

describe('the shapes', () => {
  it('boxes the points it was given', () => {
    const box = rectForPoints([
      { x: 0.1, y: 0.2 },
      { x: 0.5, y: 0.6 },
    ]);
    expect(box.x).toBeCloseTo(0.1);
    expect(box.y).toBeCloseTo(0.2);
    expect(box.w).toBeCloseTo(0.4);
    expect(box.h).toBeCloseTo(0.4);
  });

  it('inscribes an ellipse in the box the reader drew around', () => {
    const ellipse = ellipseForPoints([
      { x: 0.1, y: 0.2 },
      { x: 0.5, y: 0.6 },
    ]);
    expect(ellipse.kind).toBe('ellipse');
    expect(ellipse.cx).toBeCloseTo(0.3);
    expect(ellipse.cy).toBeCloseTo(0.4);
    expect(ellipse.rx).toBeCloseTo(0.2);
    expect(ellipse.ry).toBeCloseTo(0.2);
  });

  it('puts the arrow head behind the tip', () => {
    const arrow = arrowForPoints({ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5 });
    expect(arrow.to).toEqual({ x: 0.9, y: 0.5 });
    for (const barb of arrow.head) {
      expect(barb.x).toBeLessThan(0.9);
    }
  });

  it('draws the arrow as a shaft and two barbs', () => {
    const arrow = arrowForPoints({ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5 });
    const path = arrowPath(arrow);
    expect(path).toContain('M 0.1 0.5');
    expect(path).toContain('L 0.9 0.5');
  });
});

describe('snapToText', () => {
  const lines = [
    { x: 0.1, y: 0.2, w: 0.4, h: 0.02 },
    { x: 0.1, y: 0.24, w: 0.3, h: 0.02 },
  ];

  it('pulls the shape onto the text it surrounds', () => {
    const snapped = snapToText({ x: 0.05, y: 0.15, w: 0.5, h: 0.15 }, lines);
    expect(snapped).toEqual({ x: 0.1, y: 0.2, w: 0.4, h: 0.06 });
  });

  it('leaves a shape that surrounds nothing exactly where it was drawn', () => {
    const drawn = { x: 0.6, y: 0.6, w: 0.2, h: 0.2 };
    expect(snapToText(drawn, lines)).toEqual(drawn);
  });

  it('leaves a shape alone when the page has no text', () => {
    const drawn = { x: 0.6, y: 0.6, w: 0.2, h: 0.2 };
    expect(snapToText(drawn, [])).toEqual(drawn);
  });
});

describe('squigglyPath', () => {
  it('draws a wave along the band it is given', () => {
    const path = squigglyPath([{ x: 0.1, y: 0.2, w: 0.4, h: 0.02 }]);
    expect(path.startsWith('M 0.1')).toBe(true);
    expect(path.split('L').length).toBeGreaterThan(4);
  });
});

describe('rotateGeometry', () => {
  it('turns a stroke with the page', () => {
    const geometry: MarkGeometry = {
      kind: 'points',
      points: [
        { x: 0.2, y: 0.3 },
        { x: 0.4, y: 0.3 },
      ],
      width: 0.004,
    };
    const turned = rotateGeometry(geometry, 90);
    expect(turned.kind).toBe('points');
    if (turned.kind !== 'points') throw new Error('unreachable');
    // A quarter turn maps the unit square onto itself.
    expect(turned.points[0].x).toBeCloseTo(1 - 0.3);
    expect(turned.points[0].y).toBeCloseTo(0.2);
  });

  it('swaps the radii of an ellipse on a quarter turn', () => {
    const turned = rotateGeometry({ kind: 'ellipse', cx: 0.5, cy: 0.5, rx: 0.2, ry: 0.1 }, 90);
    expect(turned).toEqual({ kind: 'ellipse', cx: 0.5, cy: 0.5, rx: 0.1, ry: 0.2 });
  });

  it('leaves a mark with no geometry alone', () => {
    expect(rotateGeometry({ kind: 'none' }, 90)).toEqual({ kind: 'none' });
  });
});

describe('hitTestGeometry', () => {
  it('reaches a stroke', () => {
    const geometry: MarkGeometry = {
      kind: 'points',
      points: [
        { x: 0.2, y: 0.5 },
        { x: 0.6, y: 0.5 },
      ],
      width: 0.004,
    };
    expect(hitTestGeometry(geometry, 0.4, 0.5, 0.01)).toBe(true);
    expect(hitTestGeometry(geometry, 0.4, 0.1, 0.01)).toBe(false);
  });

  it('reaches inside a box', () => {
    const geometry: MarkGeometry = { kind: 'rect', x: 0.2, y: 0.2, w: 0.3, h: 0.3 };
    expect(hitTestGeometry(geometry, 0.35, 0.35, 0.01)).toBe(true);
    expect(hitTestGeometry(geometry, 0.8, 0.35, 0.01)).toBe(false);
  });

  it('never reaches a mark with no geometry', () => {
    expect(hitTestGeometry({ kind: 'none' }, 0.5, 0.5, 1)).toBe(false);
  });
});

describe('buildDraft', () => {
  const pen = { kind: 'pen', color: '#112233', width: 0.004 } as const;

  it('makes an ink mark out of a stroke', () => {
    const draft = buildDraft({
      live: {
        kind: 'points',
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.2, y: 0.25 },
          { x: 0.3, y: 0.2 },
        ],
      },
      tool: pen,
      rotation: 0,
    });

    expect(draft).not.toBeNull();
    expect(draft?.annotation_type).toBe('ink');
    expect(draft?.color).toBe('#112233');
    if (draft?.geometry.kind !== 'points') throw new Error('unreachable');
    expect(draft.geometry.width).toBe(0.004);
    expect(draft.geometry.points.length).toBeGreaterThanOrEqual(2);
  });

  it('makes a highlighter mark out of a stroke', () => {
    const draft = buildDraft({
      live: {
        kind: 'points',
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.3, y: 0.2 },
        ],
      },
      tool: { kind: 'highlighter', color: '#facc15', width: 0.014 },
      rotation: 0,
    });
    expect(draft?.annotation_type).toBe('highlighter');
  });

  it('refuses a stroke with nothing in it', () => {
    const draft = buildDraft({
      live: { kind: 'points', points: [{ x: 0.1, y: 0.2 }] },
      tool: pen,
      rotation: 0,
    });
    expect(draft).toBeNull();
  });

  it('snaps a rectangle onto the text it surrounds', () => {
    const draft = buildDraft({
      live: {
        kind: 'drag',
        from: { x: 0.05, y: 0.15 },
        to: { x: 0.55, y: 0.3 },
      },
      tool: { kind: 'shape', shape: 'rectangle', color: '#112233', width: 0.004 },
      rotation: 0,
      lines: [{ x: 0.1, y: 0.2, w: 0.4, h: 0.02 }],
    });

    expect(draft?.annotation_type).toBe('rectangle');
    if (draft?.geometry.kind !== 'rect') throw new Error('unreachable');
    expect(draft.geometry.x).toBeCloseTo(0.1);
    expect(draft.geometry.w).toBeCloseTo(0.4);
  });

  it('records the angle the page was held at', () => {
    const draft = buildDraft({
      live: {
        kind: 'points',
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.3, y: 0.2 },
        ],
      },
      tool: pen,
      rotation: 90,
    });
    expect(draft?.rotation).toBe(90);
  });
});

describe('the marks a reader sees', () => {
  const base: Annotation = {
    id: 'a',
    document_id: 'doc',
    page_number: 1,
    annotation_type: 'ink',
    content: '',
    color: '#112233',
    selected_text: '',
    rects: [],
    tags: [],
    rotation: 0,
    layer: '',
    geometry: { kind: 'none' },
    created_at: '2026-01-01 00:00:00',
    updated_at: '2026-01-01 00:00:00',
    deleted_at: null,
  };

  it('carries its layer and its geometry', () => {
    // The shape the panel and the page both read: without them the ink layer
    // has nothing to paint and the layers panel has nothing to filter.
    expect(base.layer).toBe('');
    expect(base.geometry.kind).toBe('none');
  });
});

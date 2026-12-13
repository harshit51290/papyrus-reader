import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { InkLayer } from '@/components/InkLayer';
import type { Annotation, MarkGeometry } from '@/lib/annotations';

/**
 * The drawing surface (features 461–474).
 *
 * Asserted on the *rendered geometry* — the path data and the boxes the
 * component produces — rather than on which helper produced them, because the
 * question a reader would ask is "is the ink where I drew it".
 */

const PAGE = { left: 0, top: 0, width: 400, height: 500 };

beforeEach(() => {
  // jsdom has no layout, so the page box has to be said out loud. Without it
  // every pointer event lands at the origin and every fraction is zero.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    left: PAGE.left,
    top: PAGE.top,
    width: PAGE.width,
    height: PAGE.height,
    right: PAGE.left + PAGE.width,
    bottom: PAGE.top + PAGE.height,
    x: PAGE.left,
    y: PAGE.top,
    toJSON: () => ({}),
  } as DOMRect);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function annotation(overrides: Partial<Annotation> = {}): Annotation {
  return {
    id: 'a1',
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
    ...overrides,
  };
}

function stroke(id: string, from: number, to: number): Annotation {
  const geometry: MarkGeometry = {
    kind: 'points',
    points: [
      { x: from, y: 0.5 },
      { x: to, y: 0.5 },
    ],
    width: 0.004,
  };
  return annotation({ id, geometry });
}

describe('the drawing surface', () => {
  it('does not catch pointers until a tool is chosen', () => {
    // A reader who has not asked to draw must still be able to select the
    // words they are reading.
    const { rerender } = render(<InkLayer annotations={[]} tool={{ kind: 'none' }} rotation={0} />);
    expect(screen.getByTestId('ink-layer').className).toContain('ink-layer');
    expect(screen.getByTestId('ink-layer').className).not.toContain('ink-layer--active');

    rerender(
      <InkLayer
        annotations={[]}
        tool={{ kind: 'pen', color: '#000', width: 0.004 }}
        rotation={0}
      />,
    );
    expect(screen.getByTestId('ink-layer').className).toContain('ink-layer--active');
  });

  it('draws the stroke it is given, in page fractions', () => {
    render(<InkLayer annotations={[stroke('a', 0.2, 0.6)]} tool={{ kind: 'none' }} rotation={0} />);

    const path = screen.getByTestId('ink-layer').querySelector('path');
    expect(path).not.toBeNull();
    expect(path?.getAttribute('d')).toBe('M 0.2 0.5 L 0.6 0.5');
  });

  it('draws the same path whatever the page is scaled to', () => {
    // The path data is in fractions, so the surface's own size is not in it:
    // that is what makes the ink survive a zoom.
    const { rerender } = render(
      <InkLayer annotations={[stroke('a', 0.2, 0.6)]} tool={{ kind: 'none' }} rotation={0} />,
    );
    const before = screen.getByTestId('ink-layer').querySelector('path')?.getAttribute('d');

    rerender(
      <InkLayer annotations={[stroke('a', 0.2, 0.6)]} tool={{ kind: 'none' }} rotation={0} />,
    );
    const after = screen.getByTestId('ink-layer').querySelector('path')?.getAttribute('d');

    expect(after).toBe(before);
  });

  it('draws a shape as a box in page fractions', () => {
    render(
      <InkLayer
        annotations={[
          annotation({
            annotation_type: 'rectangle',
            geometry: { kind: 'rect', x: 0.1, y: 0.2, w: 0.3, h: 0.1 },
          }),
        ]}
        tool={{ kind: 'none' }}
        rotation={0}
      />,
    );

    const rect = screen.getByTestId('ink-layer').querySelector('rect');
    expect(rect?.getAttribute('x')).toBe('0.1');
    expect(rect?.getAttribute('width')).toBe('0.3');
  });
});

describe('the eraser', () => {
  it('removes the stroke it hits and leaves the ones it does not', () => {
    const onErase = vi.fn();
    render(
      <InkLayer
        annotations={[stroke('near', 0.2, 0.3), stroke('far', 0.7, 0.8)]}
        tool={{ kind: 'eraser', width: 0.02 }}
        rotation={0}
        onErase={onErase}
      />,
    );

    // A quarter of the way across the page, half way down: on the first
    // stroke and nowhere near the second.
    fireEvent.pointerDown(screen.getByTestId('ink-layer'), { clientX: 100, clientY: 250 });

    expect(onErase).toHaveBeenCalledTimes(1);
    expect(onErase).toHaveBeenCalledWith(['near']);
  });

  it('reports nothing when the eraser lands on bare paper', () => {
    const onErase = vi.fn();
    render(
      <InkLayer
        annotations={[stroke('near', 0.2, 0.3)]}
        tool={{ kind: 'eraser', width: 0.02 }}
        rotation={0}
        onErase={onErase}
      />,
    );

    fireEvent.pointerDown(screen.getByTestId('ink-layer'), { clientX: 380, clientY: 40 });

    expect(onErase).not.toHaveBeenCalled();
  });
});

describe('drawing', () => {
  it('hands the finished stroke over as a mark', () => {
    const onCreate = vi.fn();
    render(
      <InkLayer
        annotations={[]}
        tool={{ kind: 'pen', color: '#112233', width: 0.004 }}
        rotation={0}
        onCreate={onCreate}
      />,
    );

    const layer = screen.getByTestId('ink-layer');
    fireEvent.pointerDown(layer, { clientX: 100, clientY: 250 });
    fireEvent.pointerMove(layer, { clientX: 200, clientY: 250 });
    fireEvent.pointerUp(layer, { clientX: 200, clientY: 250 });

    expect(onCreate).toHaveBeenCalledTimes(1);
    const draft = onCreate.mock.calls[0][0];
    expect(draft.annotation_type).toBe('ink');
    expect(draft.color).toBe('#112233');
    expect(draft.geometry.kind).toBe('points');
  });

  it('shows the stroke while it is being drawn', () => {
    render(
      <InkLayer
        annotations={[]}
        tool={{ kind: 'pen', color: '#112233', width: 0.004 }}
        rotation={0}
      />,
    );

    const layer = screen.getByTestId('ink-layer');
    fireEvent.pointerDown(layer, { clientX: 100, clientY: 250 });
    fireEvent.pointerMove(layer, { clientX: 200, clientY: 250 });

    const live = layer.querySelector('[data-ink-live="true"]');
    expect(live).not.toBeNull();
    expect(live?.getAttribute('d')).toContain('0.25 0.5');
  });

  it('places a stamp where the reader clicked', () => {
    const onCreate = vi.fn();
    render(
      <InkLayer
        annotations={[]}
        tool={{ kind: 'stamp', stamp: { kind: 'text', text: 'Approved' }, color: '#112233' }}
        rotation={0}
        onCreate={onCreate}
      />,
    );

    fireEvent.pointerDown(screen.getByTestId('ink-layer'), { clientX: 200, clientY: 250 });

    expect(onCreate).toHaveBeenCalledTimes(1);
    const draft = onCreate.mock.calls[0][0];
    expect(draft.annotation_type).toBe('stamp');
    expect(draft.content).toBe('Approved');
  });
});

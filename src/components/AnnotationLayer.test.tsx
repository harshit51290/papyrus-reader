import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AnnotationLayer, HighlightPopover } from '@/components/AnnotationLayer';
import { HIGHLIGHT_COLORS, type Annotation } from '@/lib/annotations';

/**
 * The mark renderer and the picker.
 *
 * Asserted on the *custom properties* the component hands to CSS, not on
 * computed pixels: jsdom does not run the cascade, and the real question is
 * whether the geometry is expressed as page fractions that survive a zoom.
 */

afterEach(() => {
  document.body.innerHTML = '';
});

function annotation(overrides: Partial<Annotation> = {}): Annotation {
  return {
    id: 'a1',
    document_id: 'doc',
    page_number: 1,
    annotation_type: 'highlight',
    content: '',
    color: '#facc15',
    selected_text: 'a passage',
    rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.04 }],
    tags: [],
    rotation: 0,
    created_at: '2026-01-01 00:00:00',
    updated_at: '2026-01-01 00:00:00',
    deleted_at: null,
    // The default layer and no precise geometry: a plain highlight is filed
    // in the default layer and has no shape of its own.
    layer: '',
    geometry: { kind: 'none' },
    ...overrides,
  };
}

/** Reads one custom property off a rendered quad. */
function quadVar(element: HTMLElement, name: string): number {
  const value = element.style.getPropertyValue(name);
  expect(value, `${name} was not set`).not.toBe('');
  return Number(value);
}

describe('AnnotationLayer', () => {
  it('renders nothing for a page with no annotations', () => {
    render(<AnnotationLayer annotations={[]} rotation={0} />);
    expect(screen.queryAllByTestId('annotation-quad')).toHaveLength(0);
    // The layer itself is always present: `PdfPage` mounts it unconditionally so
    // a page does not change shape when a highlight arrives.
    expect(screen.getByTestId('annotation-layer')).toBeInTheDocument();
  });

  it('renders one quad per stored rectangle', () => {
    render(
      <AnnotationLayer
        annotations={[
          annotation({
            rects: [
              { x: 0.1, y: 0.1, w: 0.4, h: 0.02 },
              { x: 0.1, y: 0.15, w: 0.3, h: 0.02 },
              { x: 0.1, y: 0.2, w: 0.2, h: 0.02 },
            ],
          }),
        ]}
        rotation={0}
      />,
    );
    expect(screen.getAllByTestId('annotation-quad')).toHaveLength(3);
  });

  it('passes the geometry through as page fractions', () => {
    render(
      <AnnotationLayer
        annotations={[annotation({ rects: [{ x: 0.25, y: 0.5, w: 0.125, h: 0.03 }] })]}
        rotation={0}
      />,
    );

    const quad = screen.getByTestId('annotation-quad');
    expect(quadVar(quad, '--ann-x')).toBe(0.25);
    expect(quadVar(quad, '--ann-y')).toBe(0.5);
    expect(quadVar(quad, '--ann-w')).toBe(0.125);
    expect(quadVar(quad, '--ann-h')).toBe(0.03);
  });

  it('passes the chosen colour through', () => {
    render(<AnnotationLayer annotations={[annotation({ color: '#60a5fa' })]} rotation={0} />);
    expect(screen.getByTestId('annotation-quad').style.getPropertyValue('--ann-color')).toBe(
      '#60a5fa',
    );
  });

  it('maps geometry into the current rotation frame', () => {
    // Captured upright, page now at 90°: the mark's x becomes its y. Asserted
    // on the property rather than on rendered position, since jsdom does not lay
    // anything out — but the value is what the CSS consumes.
    render(
      <AnnotationLayer
        annotations={[annotation({ rects: [{ x: 0.2, y: 0.3, w: 0.1, h: 0.05 }] })]}
        rotation={90}
      />,
    );

    const quad = screen.getByTestId('annotation-quad');
    expect(quadVar(quad, '--ann-y')).toBeCloseTo(0.2, 9);
    expect(quadVar(quad, '--ann-x')).toBeCloseTo(1 - 0.3 - 0.05, 9);
    // Axes swap on a quarter turn.
    expect(quadVar(quad, '--ann-w')).toBeCloseTo(0.05, 9);
  });

  it('returns to the captured frame when the page comes back upright', () => {
    render(
      <AnnotationLayer
        annotations={[annotation({ rects: [{ x: 0.2, y: 0.3, w: 0.1, h: 0.05 }] })]}
        rotation={0}
      />,
    );

    const quad = screen.getByTestId('annotation-quad');
    expect(quadVar(quad, '--ann-x')).toBeCloseTo(0.2, 9);
    expect(quadVar(quad, '--ann-y')).toBeCloseTo(0.3, 9);
  });

  it('follows a page whose own /Rotate means the total is not zero', () => {
    // Captured on a page held at 90° because of its MediaBox, still at 90° now.
    render(
      <AnnotationLayer
        annotations={[annotation({ rotation: 90, rects: [{ x: 0.2, y: 0.3, w: 0.1, h: 0.05 }] })]}
        rotation={90}
      />,
    );
    expect(quadVar(screen.getByTestId('annotation-quad'), '--ann-x')).toBeCloseTo(0.2, 9);
  });

  it('labels every mark with its type and id, so the panel can target one', () => {
    render(
      <AnnotationLayer
        annotations={[
          annotation({ id: 'hl', annotation_type: 'highlight' }),
          annotation({ id: 'ul', annotation_type: 'underline' }),
          annotation({ id: 'st', annotation_type: 'strikeout' }),
        ]}
        rotation={0}
      />,
    );

    const quads = screen.getAllByTestId('annotation-quad');
    expect(quads.map((q) => q.getAttribute('data-annotation-id'))).toEqual(['hl', 'ul', 'st']);
    expect(quads.map((q) => q.getAttribute('data-annotation-type'))).toEqual([
      'highlight',
      'underline',
      'strikeout',
    ]);
  });

  it('applies the underline and strikethrough classes', () => {
    render(
      <AnnotationLayer
        annotations={[
          annotation({ id: 'ul', annotation_type: 'underline' }),
          annotation({ id: 'st', annotation_type: 'strikeout' }),
        ]}
        rotation={0}
      />,
    );

    const quads = screen.getAllByTestId('annotation-quad');
    expect(quads[0].className).toContain('ann-underline');
    expect(quads[1].className).toContain('ann-strikeout');
  });

  it('collapses the band for rules but not for a highlight', () => {
    // This is what stops an underline being drawn as a fat translucent box. The
    // class sets `--ann-band-height: 0`; the highlight must not.
    render(
      <AnnotationLayer
        annotations={[
          annotation({ id: 'hl', annotation_type: 'highlight' }),
          annotation({ id: 'ul', annotation_type: 'underline' }),
        ]}
        rotation={0}
      />,
    );

    const [hl, ul] = screen.getAllByTestId('annotation-quad');
    expect(quadVar(hl, '--ann-band-height')).toBe(1);
    expect(quadVar(hl, '--ann-band-offset')).toBe(0);
    expect(quadVar(ul, '--ann-band-height')).toBe(0);
    expect(quadVar(ul, '--ann-band-offset')).toBeGreaterThan(0.5);
  });

  it('uses a translucent weight for a highlight and an opaque one for a rule', () => {
    render(
      <AnnotationLayer
        annotations={[
          annotation({ id: 'hl', annotation_type: 'highlight' }),
          annotation({ id: 'ul', annotation_type: 'underline' }),
        ]}
        rotation={0}
      />,
    );

    const [hl, ul] = screen.getAllByTestId('annotation-quad');
    const hlOpacity = quadVar(hl, '--ann-opacity');
    expect(hlOpacity).toBeGreaterThan(0);
    expect(hlOpacity).toBeLessThan(1);
    expect(quadVar(ul, '--ann-opacity')).toBe(1);
  });

  it('outlines only the selected annotation', () => {
    render(
      <AnnotationLayer
        annotations={[annotation({ id: 'a' }), annotation({ id: 'b' })]}
        rotation={0}
        selectedId="b"
      />,
    );

    const [a, b] = screen.getAllByTestId('annotation-quad');
    expect(a.getAttribute('data-selected')).toBeNull();
    expect(b.getAttribute('data-selected')).toBe('true');
  });

  it('marks nothing as selected when nothing is', () => {
    render(<AnnotationLayer annotations={[annotation()]} rotation={0} />);
    expect(screen.getByTestId('annotation-quad').getAttribute('data-selected')).toBeNull();
  });

  it('is hidden from assistive technology', () => {
    // A document read aloud would otherwise announce a rectangle per line of
    // every highlight, before the words it is highlighting.
    render(<AnnotationLayer annotations={[annotation()]} rotation={0} />);
    expect(screen.getByTestId('annotation-layer')).toHaveAttribute('aria-hidden', 'true');
  });

  it('renders an annotation with no rectangles as nothing rather than crashing', () => {
    render(<AnnotationLayer annotations={[annotation({ rects: [] })]} rotation={0} />);
    expect(screen.queryAllByTestId('annotation-quad')).toHaveLength(0);
  });

  it('does not leave stale marks when the annotation list changes', () => {
    const { rerender } = render(
      <AnnotationLayer annotations={[annotation({ id: 'a' })]} rotation={0} />,
    );
    expect(screen.getAllByTestId('annotation-quad')).toHaveLength(1);

    rerender(<AnnotationLayer annotations={[annotation({ id: 'b' })]} rotation={0} />);
    const quads = screen.getAllByTestId('annotation-quad');
    expect(quads).toHaveLength(1);
    expect(quads[0].getAttribute('data-annotation-id')).toBe('b');
  });
});

describe('HighlightPopover', () => {
  const anchor = { top: 400, left: 200, width: 300, height: 18 };

  it('offers the three mark types as a radiogroup', () => {
    render(
      <HighlightPopover
        anchor={anchor}
        selectionToken="token"
        onPick={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(screen.getByRole('radiogroup', { name: 'Mark type' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Highlight/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Underline/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Strike through/ })).toBeInTheDocument();
  });

  it('offers all eight preset colours (feature 452)', () => {
    render(
      <HighlightPopover
        anchor={anchor}
        selectionToken="token"
        onPick={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    const group = screen.getByRole('radiogroup', { name: 'Highlight colour' });
    expect(group.querySelectorAll('button')).toHaveLength(8);
    for (const preset of HIGHLIGHT_COLORS) {
      expect(screen.getByRole('radio', { name: preset.name })).toBeInTheDocument();
    }
  });

  it('offers a custom colour picker (feature 453)', () => {
    render(
      <HighlightPopover
        anchor={anchor}
        selectionToken="token"
        onPick={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByLabelText('Custom highlight colour')).toHaveAttribute('type', 'color');
  });

  it('starts on a highlight in the default colour', () => {
    render(
      <HighlightPopover
        anchor={anchor}
        selectionToken="token"
        onPick={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(screen.getByRole('radio', { name: /Highlight/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByRole('radio', { name: 'Yellow' })).toHaveAttribute('aria-checked', 'true');
  });

  it('reports the chosen type and colour along with the token', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    const token = { id: 'anchor' };

    render(
      <HighlightPopover
        anchor={anchor}
        selectionToken={token}
        onPick={onPick}
        onDismiss={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('radio', { name: /Underline/ }));
    await user.click(screen.getByRole('radio', { name: 'Blue' }));
    await user.click(screen.getByRole('button', { name: 'Apply' }));

    expect(onPick).toHaveBeenCalledWith('underline', '#60a5fa', token);
  });

  it('carries the token through unchanged', () => {
    // Identity matters: `SelectionToolbar` compares it against the live anchor so
    // a stale picker cannot mark the wrong passage.
    const onPick = vi.fn();
    const token = { marker: true };
    render(
      <HighlightPopover
        anchor={anchor}
        selectionToken={token}
        onPick={onPick}
        onDismiss={vi.fn()}
      />,
    );
    screen.getByRole('button', { name: 'Apply' }).click();
    expect(onPick.mock.calls[0][2]).toBe(token);
  });

  it('closes on Escape', async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    render(
      <HighlightPopover
        anchor={anchor}
        selectionToken="t"
        onPick={vi.fn()}
        onDismiss={onDismiss}
      />,
    );

    await user.keyboard('{Escape}');
    expect(onDismiss).toHaveBeenCalled();
  });

  it('closes on a click outside it', async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    render(
      <HighlightPopover
        anchor={anchor}
        selectionToken="t"
        onPick={vi.fn()}
        onDismiss={onDismiss}
      />,
    );

    await user.click(document.body);
    expect(onDismiss).toHaveBeenCalled();
  });

  it('stays open for a click inside it', async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    render(
      <HighlightPopover
        anchor={anchor}
        selectionToken="t"
        onPick={vi.fn()}
        onDismiss={onDismiss}
      />,
    );

    await user.click(screen.getByRole('radio', { name: 'Green' }));
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('takes focus when it opens', () => {
    render(
      <HighlightPopover anchor={anchor} selectionToken="t" onPick={vi.fn()} onDismiss={vi.fn()} />,
    );
    // Keyboard access is the only way to reach this without a mouse.
    expect(document.activeElement).not.toBe(document.body);
  });

  it('centres on the selection', () => {
    render(
      <HighlightPopover anchor={anchor} selectionToken="t" onPick={vi.fn()} onDismiss={vi.fn()} />,
    );

    const style = screen.getByRole('dialog').style;
    expect(style.left).toBe('350px');
  });

  it('hangs above the selection when there is room', () => {
    // Positioned from its bottom edge, so its own height does not have to be
    // known in advance: the bottom edge sits clear of the toolbar.
    render(
      <HighlightPopover anchor={anchor} selectionToken="t" onPick={vi.fn()} onDismiss={vi.fn()} />,
    );

    const style = screen.getByRole('dialog').style;
    expect(style.bottom).toContain('400px');
    expect(style.top).toBe('');
  });

  it('drops below the selection when there is no room above', () => {
    // A selection at the very top of the window. Placing the popover above it
    // would push it off-screen, which is where the Apply button went.
    render(
      <HighlightPopover
        anchor={{ top: 2, left: 200, width: 300, height: 18 }}
        selectionToken="t"
        onPick={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    const style = screen.getByRole('dialog').style;
    expect(style.top).toBe('60px');
    expect(style.bottom).toBe('');
  });
});

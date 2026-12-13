import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  HIGHLIGHT_COLORS,
  TYPE_BAND,
  TYPE_OPACITY,
  colorName,
  isHighlightColor,
  normalizeHighlightColor,
  ANNOTATION_TYPES,
  ANNOTATION_TYPE_LABELS,
  type Annotation,
  type AnnotationType,
} from '@/lib/annotations';
import { quadsForAngle } from '@/lib/annotationGeometry';

export interface HighlightPopoverProps {
  /**
   * The selection's box, in viewport coordinates.
   *
   * The full rectangle, not just the top: the popover has to know whether there
   * is room *above* the selection for itself and for the toolbar, and it can
   * only answer that by measuring its own height against the space available.
   */
  anchor: { top: number; left: number; width: number; height: number };
  /** Opaque token proving which selection this picker is acting on. */
  selectionToken: unknown;
  onPick: (type: AnnotationType, color: string, token: unknown) => void;
  onDismiss: () => void;
}

/**
 * The vertical space the selection toolbar occupies, plus its gap.
 *
 * The popover stacks above the toolbar, so it has to clear this much before it
 * can be placed above the selection at all.
 */
const TOOLBAR_SPACE = 40;

/**
 * Colour and mark-type picker (features 452–455), shown above the selection
 * toolbar.
 *
 * Hand-rolled rather than `<details>` or the native popover API: it has to stay
 * open while the reader moves between the swatches and the type buttons, close on
 * Escape or an outside click, and keep focus inside. The native popover API is
 * not available in every webview this app ships to, and `<details>` cannot be
 * positioned against a moving anchor.
 *
 * Note `onMouseDown` is prevented on the root: clicking a swatch would
 * otherwise collapse the text selection this is acting on. The geometry is
 * captured up front and handed over as a token, so the picker never re-reads the
 * live selection — but losing it would still read as a glitch.
 */
export function HighlightPopover({
  anchor,
  selectionToken,
  onPick,
  onDismiss,
}: HighlightPopoverProps) {
  const [type, setType] = useState<AnnotationType>('highlight');
  const [color, setColor] = useState<string>(HIGHLIGHT_COLORS[0].value);
  const [custom, setCustom] = useState<string>('');
  const rootRef = useRef<HTMLDivElement>(null);
  const firstRef = useRef<HTMLButtonElement>(null);

  /**
   * Whether the popover sits above the selection.
   *
   * Measured rather than guessed: the popover's height depends on its content,
   * and a fixed threshold either leaves a gap or pushes it off the top of the
   * window. Above is preferred, because a picker under the selection covers the
   * words the reader is marking.
   */
  const [above, setAbove] = useState(true);

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const roomAbove = anchor.top - TOOLBAR_SPACE;
    setAbove(roomAbove > el.offsetHeight + 12);
  }, [anchor.top]);

  useEffect(() => {
    firstRef.current?.focus();

    function onKey(e: KeyboardEvent) {
      // Capture phase, and `stopPropagation`: the reader's own Escape handler
      // closes the whole document, and this picker must close first.
      if (e.key === 'Escape') {
        e.stopPropagation();
        onDismiss();
        return;
      }
      if (e.key !== 'Tab') return;

      // Keep focus inside. Without this, tabbing off the last swatch leaves the
      // popover open behind the caret, which is a state nothing can dismiss.
      const focusable = rootRef.current?.querySelectorAll<HTMLElement>('button, input');
      if (!focusable || focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      }
    }

    function onPointerDown(e: PointerEvent) {
      if (!rootRef.current?.contains(e.target as Node)) onDismiss();
    }

    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [onDismiss]);

  // Positioned from the *opposite* edge so the popover's own height does not
  // have to be known in advance. Above the selection it hangs from its bottom
  // edge; below it, it grows from its top edge.
  const style: React.CSSProperties = {
    left: `${anchor.left + anchor.width / 2}px`,
    transform: 'translateX(-50%)',
    top: above ? undefined : `${anchor.top + anchor.height + TOOLBAR_SPACE}px`,
    bottom: above ? `calc(100vh - ${anchor.top}px + ${TOOLBAR_SPACE}px)` : undefined,
  };

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label="Highlight options"
      style={style}
      onMouseDown={(e) => e.preventDefault()}
      className="fixed z-[60] w-64 rounded-lg border border-border bg-elevated p-3 shadow-xl"
    >
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">Highlight</span>
        <button
          type="button"
          onClick={() => onPick(type, color, selectionToken)}
          className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-accent-foreground hover:opacity-90"
        >
          Apply
        </button>
      </div>

      {/* Features 454–455. A radiogroup, not three buttons: exactly one type is
          in force for a new mark, and `aria-checked` is what is announced. */}
      <div role="radiogroup" aria-label="Mark type" className="mt-2 flex gap-1">
        {ANNOTATION_TYPES.map((candidate, i) => (
          <button
            key={candidate}
            ref={i === 0 ? firstRef : undefined}
            type="button"
            role="radio"
            aria-checked={type === candidate}
            onClick={() => setType(candidate)}
            className={[
              'flex-1 rounded-md border px-1 py-1.5 text-[11px] transition-colors',
              type === candidate
                ? 'border-accent bg-accent/10 text-accent'
                : 'border-border text-muted-foreground hover:text-foreground',
            ].join(' ')}
          >
            <span className="mb-0.5 block h-1 w-full" aria-hidden>
              {candidate === 'highlight' && (
                <span className="block h-full w-full rounded-full bg-current opacity-60" />
              )}
              {candidate === 'underline' && (
                <span className="block h-full w-full border-b-2 border-current" />
              )}
              {candidate === 'strikeout' && (
                <span className="block h-full w-full border-y-2 border-current" />
              )}
            </span>
            {ANNOTATION_TYPE_LABELS[candidate]}
          </button>
        ))}
      </div>

      {/* Feature 452: the eight presets. */}
      <div
        role="radiogroup"
        aria-label="Highlight colour"
        className="mt-2.5 grid grid-cols-8 gap-1"
      >
        {HIGHLIGHT_COLORS.map((preset) => {
          const active = color.toLowerCase() === preset.value;
          return (
            <button
              key={preset.value}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={preset.name}
              title={preset.name}
              onClick={() => setColor(preset.value)}
              style={{ backgroundColor: preset.value }}
              className={[
                'h-5 w-full rounded transition-transform hover:scale-110',
                active ? 'ring-2 ring-foreground ring-offset-1 ring-offset-elevated' : '',
              ].join(' ')}
            />
          );
        })}
      </div>

      {/* Feature 453: any colour the reader wants. */}
      <label className="mt-2.5 flex items-center gap-2 text-xs text-muted-foreground">
        <input
          type="color"
          aria-label="Custom highlight colour"
          value={isHighlightColor(custom) ? custom : color}
          onChange={(e) => {
            const next = normalizeHighlightColor(e.target.value);
            setCustom(next);
            setColor(next);
          }}
          className="h-6 w-10 cursor-pointer rounded border border-border bg-surface p-0.5"
        />
        <span>Custom</span>
        <code className="ml-auto rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase text-foreground">
          {colorName(color)}
        </code>
      </label>
    </div>
  );
}

export interface AnnotationLayerProps {
  annotations: Annotation[];
  /** The page's current total rotation, in degrees. */
  rotation: number;
  /** Id of the annotation the reader has selected, drawn with an outline. */
  selectedId?: string | null;
}

/**
 * Paints every annotation belonging to one page.
 *
 * Mounted inside the page box by `PdfPage`, between the canvas and the text
 * layer, so the marks rotate, scale and invert with the page instead of needing
 * to know about any of that.
 *
 * Only *fractions* are handed to CSS as custom properties — never pixels, and
 * never a viewport. That is what makes the marks correct at every zoom level and
 * on every display without a single measurement here, and it means there is no
 * code path in which a mark could be drawn against the wrong scale.
 */
export function AnnotationLayer({
  annotations,
  rotation,
  selectedId = null,
}: AnnotationLayerProps) {
  return (
    <div className="ann-layer" aria-hidden data-testid="annotation-layer">
      {annotations.map((annotation) => (
        <AnnotationMark
          key={annotation.id}
          annotation={annotation}
          rotation={rotation}
          selected={annotation.id === selectedId}
        />
      ))}
    </div>
  );
}

function AnnotationMark({
  annotation,
  rotation,
  selected,
}: {
  annotation: Annotation;
  rotation: number;
  selected: boolean;
}) {
  // Resolved from the captured frame into the frame on screen. Without the
  // stored angle, a page rotated *after* highlighting would put every mark on the
  // wrong line — and it would still look like a highlight.
  const quads = useMemo(
    () => quadsForAngle(annotation.rects, annotation.rotation, rotation),
    [annotation.rects, annotation.rotation, rotation],
  );

  const type = annotation.annotation_type;
  const band = TYPE_BAND[type] ?? TYPE_BAND.highlight;

  return (
    <>
      {quads.map((quad, index) => (
        <div
          key={`${annotation.id}-${index}`}
          className={[
            'ann-quad',
            type === 'underline' ? 'ann-underline' : '',
            type === 'strikeout' ? 'ann-strikeout' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          data-annotation-id={annotation.id}
          data-annotation-type={type}
          data-selected={selected ? 'true' : undefined}
          data-testid="annotation-quad"
          style={
            {
              '--ann-x': quad.x,
              '--ann-y': quad.y,
              '--ann-w': quad.w,
              '--ann-h': quad.h,
              '--ann-band-offset': band.offset,
              '--ann-band-height': band.height,
              '--ann-opacity': TYPE_OPACITY[type] ?? TYPE_OPACITY.highlight,
              // The chosen colour as a custom property (feature 453), so the
              // stylesheet can blend it without a generated class per colour.
              '--ann-color': annotation.color,
            } as React.CSSProperties
          }
        />
      ))}
    </>
  );
}

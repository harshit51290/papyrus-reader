import { useEffect, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import {
  zoomPercent,
  zoomStep,
  zoomSteps,
  ZOOM_MAX,
  ZOOM_MIN,
  type ReaderFitMode,
} from '@/lib/navigation';
import { parseZoomPercent } from '@/lib/readerTools';

/**
 * The zoom control (features 12, 13, 14, 19).
 *
 * Two buttons and a field. The field is the reason the control exists: a
 * reader who wants 137% has no way to get there by pressing a button, and
 * "zoom until it looks right" is not a number they can aim at.
 *
 * The percentage is *derived* from the scale, never stored beside it. Two
 * numbers for one thing is how they drift, and a field that says 137% over a
 * page at 1.2 is a field that lies.
 */
export interface ZoomControlProps {
  /** The reader's own scale. */
  zoom: number;
  /**
   * Whether the reader has asked for reduced motion (feature 19).
   *
   * Under reduced motion the page is at the new scale immediately: a zoom is
   * motion, and motion is exactly what the reader asked not to see.
   */
  reducedMotion?: boolean;
  /** Called with the new scale. */
  onZoomChange: (scale: number) => void;
  /** The fit mode in force, for the title. */
  fitMode?: ReaderFitMode;
}

/**
 * The zoom buttons and the percentage field.
 */
export function ZoomControl({
  zoom,
  reducedMotion = false,
  onZoomChange,
  fitMode,
}: ZoomControlProps) {
  /** What the reader is typing, or null when the field is showing the zoom. */
  const [draft, setDraft] = useState<string | null>(null);
  /** Whether the last thing typed could not be a zoom. */
  const [invalid, setInvalid] = useState(false);
  /** Whether the last change animated. */
  const [animate, setAnimate] = useState(false);
  /** How long the last animation ran for, in milliseconds. */
  const [durationMs, setDurationMs] = useState(0);

  // A zoom that changed underneath the reader — a fit mode, or the page field
  // — puts the field back to showing the truth.
  useEffect(() => {
    setDraft(null);
    setInvalid(false);
  }, [zoom]);

  const steps = zoomSteps(zoom);
  const shown = draft ?? String(zoomPercent(zoom));

  /**
   * Applies a new scale.
   *
   * The step decides *how* the page gets there: at once when the reader has
   * asked for reduced motion, and animated otherwise.
   */
  const apply = (target: number) => {
    const step = zoomStep(zoom, target, reducedMotion);
    setAnimate(step.animate);
    setDurationMs(step.durationMs);
    onZoomChange(step.scale);
  };

  /**
   * Reads the typed percentage.
   *
   * A percentage outside the reader's range is *refused*, not clamped: a
   * clamp would silently show the reader something they did not ask for, and a
   * field that quietly changes what you type is worse than one that tells you
   * it will not.
   */
  const commit = () => {
    if (draft === null) return;
    const parsed = parseZoomPercent(draft);
    if (parsed === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setDraft(null);
    apply(parsed);
  };

  return (
    <div
      className="reader-zoom flex items-center gap-1"
      data-zoom-animate={animate ? 'true' : 'false'}
      data-zoom-duration={durationMs}
    >
      <button
        type="button"
        onClick={() => apply(steps.zoomOut)}
        disabled={zoom <= ZOOM_MIN}
        aria-label="Zoom out"
        title="Zoom out"
        className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
      >
        <Minus className="h-4 w-4" strokeWidth={1.5} aria-hidden />
      </button>

      <label className="flex items-center gap-0.5 text-xs text-muted-foreground">
        <span className="sr-only">Zoom percentage</span>
        <input
          type="text"
          inputMode="numeric"
          value={shown}
          onChange={(event) => {
            setDraft(event.target.value);
            setInvalid(false);
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commit();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              setDraft(null);
              setInvalid(false);
            }
          }}
          aria-invalid={invalid}
          title={fitMode ? `Zoom — ${fitMode}` : 'Zoom'}
          className="reader-zoom-field w-12 rounded-md border border-border bg-surface px-1.5 py-0.5 text-center text-xs tabular-nums text-foreground"
        />
        <span aria-hidden="true">%</span>
      </label>

      <button
        type="button"
        onClick={() => apply(steps.zoomIn)}
        disabled={zoom >= ZOOM_MAX}
        aria-label="Zoom in"
        title="Zoom in"
        className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
      >
        <Plus className="h-4 w-4" strokeWidth={1.5} aria-hidden />
      </button>
    </div>
  );
}

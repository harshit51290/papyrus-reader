/**
 * Feature 36. Reading margins: narrow / medium / wide / custom.
 *
 * How much room the page sits in is a layout decision, so the mapping from a
 * choice to pixels lives here as pure functions rather than inside a component
 * where it cannot be tested. The appearance store owns the *choice*; this
 * module owns the arithmetic.
 *
 * One custom number drives both the horizontal padding around the reading
 * column and the gap between pages, because the reader thinks of "margin" as
 * one knob, not two. Presets:
 *
 *   narrow  — 8px padding,  8px gap
 *   medium  — 16px padding, 16px gap  (the historical default)
 *   wide    — 32px padding, 28px gap
 *
 * Custom is clamped to `[0, 160]` px. Out-of-range persisted values would
 * otherwise reach the stylesheet unchecked.
 */

export type ReadingMargin = 'narrow' | 'medium' | 'wide' | 'custom';

/** Every choice, in the order the UI lists them. */
export const READING_MARGIN_CHOICES: readonly ReadingMargin[] = [
  'narrow',
  'medium',
  'wide',
  'custom',
];

export const READING_MARGIN_MIN_CUSTOM = 0;
export const READING_MARGIN_MAX_CUSTOM = 160;

export interface MarginMetrics {
  /** Horizontal padding around the reading column, in CSS px. */
  paddingPx: number;
  /** Gap between pages (the visual gutter), in CSS px. */
  gapPx: number;
}

/** The historical default, matching `GAP_PX` in `@/lib/pageLayout`. */
export const DEFAULT_READING_MARGIN: ReadingMargin = 'medium';

/** Custom value used before the reader ever touches the slider. */
export const DEFAULT_CUSTOM_MARGIN_PX = 24;

/** Whether `value` is one of the four choices. */
export function isReadingMargin(value: unknown): value is ReadingMargin {
  return value === 'narrow' || value === 'medium' || value === 'wide' || value === 'custom';
}

/** The custom pixel value, clamped into the supported range. */
export function clampCustomMarginPx(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_CUSTOM_MARGIN_PX;
  return Math.min(
    READING_MARGIN_MAX_CUSTOM,
    Math.max(READING_MARGIN_MIN_CUSTOM, Math.round(value)),
  );
}

/**
 * The padding and gap for a margin choice.
 *
 * `customPx` is only consulted for the `'custom'` choice; presets ignore it.
 * An out-of-range `customPx` is clamped rather than rejected, because the
 * value comes from a persisted store and must not reach the DOM unchecked.
 */
export function marginMetrics(
  margin: ReadingMargin,
  customPx: number = DEFAULT_CUSTOM_MARGIN_PX,
): MarginMetrics {
  switch (margin) {
    case 'narrow':
      return { paddingPx: 8, gapPx: 8 };
    case 'medium':
      return { paddingPx: 16, gapPx: 16 };
    case 'wide':
      return { paddingPx: 32, gapPx: 28 };
    case 'custom': {
      const px = clampCustomMarginPx(customPx);
      return { paddingPx: px, gapPx: px };
    }
    default: {
      const _exhaustive: never = margin;
      return _exhaustive;
    }
  }
}

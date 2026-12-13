/**
 * Features 37-39. Column mode: single, two columns, three columns.
 *
 * The reading column can be set as a multi-column flow, the way a newspaper
 * article is. Fixed-layout PDF pages cannot reflow (that needs feature 40,
 * reflowable text), so the flow is wired onto the reading surface through a
 * `data-reading-columns` attribute and a stylesheet rule for `.reflow-text`
 * content — the surface the reflow renderer will use. The attribute is real
 * and present today; in-flow reflowed text is what makes it visible.
 *
 * Three columns ships **disabled by default**: three columns of prose is a
 * magazine-layout reading mode, and it is unusable until reflow exists, so the
 * control is rendered but disabled. `isColumnModeEnabled` is the single gate:
 * the store, the toolbar and any future caller all ask the same question.
 */

import type { CSSProperties } from 'react';

export type ColumnMode = 'single' | 'two' | 'three';

export const COLUMN_MODE_CHOICES: readonly ColumnMode[] = ['single', 'two', 'three'];

/** The shipped default. */
export const DEFAULT_COLUMN_MODE: ColumnMode = 'single';

/** Whether `value` is one of the three choices. */
export function isColumnMode(value: unknown): value is ColumnMode {
  return value === 'single' || value === 'two' || value === 'three';
}

/**
 * Whether a mode may be activated.
 *
 * Single and two columns are always available; three columns is disabled
 * until reflowable text (feature 40) lands. This is the only gate — the
 * toolbar renders the same answer the store enforces.
 */
export function isColumnModeEnabled(mode: ColumnMode): boolean {
  switch (mode) {
    case 'single':
    case 'two':
      return true;
    case 'three':
      // Feature 40 is not built: a three-column rule over nothing is worse
      // than a greyed-out button that says why.
      return false;
    default: {
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
}

/** The number of CSS columns a mode means. */
export function columnCountFor(mode: ColumnMode): 1 | 2 | 3 {
  switch (mode) {
    case 'single':
      return 1;
    case 'two':
      return 2;
    case 'three':
      return 3;
    default: {
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
}

/**
 * The multi-column flow for in-flow reflow text.
 *
 * Applied to a container whose children are in-flow prose. Column width is
 * left to the flow: the column count and the gap are the reader's choices.
 */
export function columnFlowStyle(mode: ColumnMode): CSSProperties {
  const count = columnCountFor(mode);
  return { columnCount: count, columnGap: count === 1 ? undefined : '2rem' };
}

/**
 * The same mode as a `grid-template-columns` value.
 *
 * Grid consumers (panels, checklists, overlays) ask for a track list rather
 * than a multicol flow; keeping both here means the grid path and the flow
 * path can never disagree about what "two columns" means.
 */
export function gridTemplateColumnsFor(mode: ColumnMode): string {
  switch (mode) {
    case 'single':
      return 'repeat(1, minmax(0, 1fr))';
    case 'two':
      return 'repeat(2, minmax(0, 1fr))';
    case 'three':
      return 'repeat(3, minmax(0, 1fr))';
    default: {
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
}

/**
 * The mode a request resolves to, honouring the enabled gate.
 *
 * The store calls this on the way in, so a persisted `'three'` read from an
 * older build — or a hand-edited localStorage — degrades to the default
 * rather than to an unavailable layout.
 */
export function resolveColumnMode(
  requested: unknown,
  fallback: ColumnMode = DEFAULT_COLUMN_MODE,
): ColumnMode {
  if (!isColumnMode(requested)) return fallback;
  return isColumnModeEnabled(requested) ? requested : fallback;
}

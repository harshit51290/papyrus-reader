/**
 * Fit-to-width and fit-to-page zoom (features 15, 16).
 *
 * These compute a scale from the page's size in PDF units and the space actually
 * available, so they are pure arithmetic over two measured numbers and belong in
 * a testable module rather than a resize handler.
 *
 * The one subtlety is the zoom range. Fit is not a zoom level the reader picked:
 * clamping it to the interactive minimum means "fit the page" silently fails to
 * fit the page on a large scan, which is exactly when someone reaches for it.
 * So fit has its own, wider range, and switching back to manual zoom returns the
 * reader to the ordinary bounds.
 */

import type { PageSize } from '@/lib/pageGeometry';

/** `'none'` is the manual/default mode; the two others are features 15 and 16. */
/**
 * 'none' is the manual/default mode; 'width' and 'page' are features 15 and
 * 16, and 'textColumn' is feature 17.
 *
 * A closed set: the reader chooses one fit at a time, and two unions that
 * both answer "how is this page scaled?" is two answers to one question.
 */
export type FitMode = 'none' | 'width' | 'page' | 'textColumn';

/** Space available to lay pages out in, in CSS px. */
export interface Viewport {
  width: number;
  height: number;
}

/**
 * Bounds for a computed fit scale.
 *
 * Below the interactive minimum (0.25) so a big page still fits a small window;
 * above the interactive maximum (4) so fit-width fills a large monitor instead
 * of stopping short.
 */
export const FIT_ZOOM_MIN = 0.05;
export const FIT_ZOOM_MAX = 8;

function clampFit(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(FIT_ZOOM_MAX, Math.max(FIT_ZOOM_MIN, scale));
}

/**
 * Horizontal room left for `pages` pages once the gutters between them are
 * taken out.
 *
 * With one page there is no gutter — the padding around the page already
 * separates it from the window edge.
 */
function availableWidth(viewport: Viewport, pages: number, gutter: number): number {
  return viewport.width - Math.max(0, gutter) * Math.max(0, pages - 1);
}

/**
 * Scale that fits the page's width across the viewport (feature 15).
 *
 * Height is ignored: fit-width means the page spans the window, whatever that
 * costs vertically, and the reader scrolls. Fitting the height too would turn
 * it into fit-page.
 */
export function zoomForFitWidth(page: PageSize, viewport: Viewport, gutter = 0, pages = 1): number {
  if (!(page.width > 0)) return 1;
  const avail = availableWidth(viewport, pages, gutter);
  if (!(avail > 0)) return 1;
  return clampFit(avail / (page.width * Math.max(1, pages)));
}

/**
 * Scale that fits the whole page on screen (feature 16).
 *
 * The smaller of the two fits wins: whichever axis runs out first is the one
 * that decides. In a two-page spread the page height is compared against the
 * viewport once, not doubled — the two pages share a row.
 */
export function zoomForFitPage(page: PageSize, viewport: Viewport, gutter = 0, pages = 1): number {
  if (!(page.width > 0) || !(page.height > 0)) return 1;
  const availW = availableWidth(viewport, pages, gutter);
  if (!(availW > 0) || !(viewport.height > 0)) return 1;

  const byWidth = availW / (page.width * Math.max(1, pages));
  const byHeight = viewport.height / page.height;
  return clampFit(Math.min(byWidth, byHeight));
}

/** The scale for a fit mode, or `null` for manual zoom. */
export function zoomForFit(
  mode: FitMode,
  page: PageSize,
  viewport: Viewport,
  gutter = 0,
  pages = 1,
): number | null {
  if (mode === 'width') return zoomForFitWidth(page, viewport, gutter, pages);
  if (mode === 'page') return zoomForFitPage(page, viewport, gutter, pages);
  // 'textColumn' is computed from the text's own margins rather than the
  // page's box, so the viewer resolves it; the fit modes here do not.
  return null;
}

/** Human label for the toolbar, so the active fit is legible as text. */
export function fitModeLabel(mode: FitMode): string {
  switch (mode) {
    case 'width':
      return 'Fit width';
    case 'page':
      return 'Fit page';
    case 'textColumn':
      return 'Fit column';
    default:
      return 'Custom';
  }
}

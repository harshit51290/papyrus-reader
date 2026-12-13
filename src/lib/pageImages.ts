/**
 * Detecting whether a page paints raster images (features 160, 885).
 *
 * The tint has to leave photographs alone — a reader looking at an illustrated
 * plate should see the artist's colours, not a negative. That cannot be decided
 * from the page's text content, because a page is usually *both*: a paragraph of
 * prose with a photo beside it.
 *
 * PDF.js exposes the answer directly. `getOperatorList()` returns the drawing
 * operations for the page, and an image is painted by exactly one family of
 * them. Checking that list tells us whether a filter would damage anything,
 * which is the question the tint actually needs answered.
 *
 * Kept separate from rendering so the decision is testable without a PDF.
 */

/**
 * Operator ids that paint an image.
 *
 * Taken from `OPS` at runtime rather than hard-coded, so a PDF.js upgrade that
 * renumbers them cannot silently turn every page into "no images" and start
 * inverting artwork again. The names are the stable part of the API.
 */
export const IMAGE_OPERATOR_NAMES = [
  'paintImageXObject',
  'paintInlineImageXObject',
  'paintImageXObjectRepeat',
  'paintImageMaskXObject',
  'paintImageMaskXObjectRepeat',
  'paintInlineImageXObjectGroup',
  'paintImageXObjectGroup',
  'paintImageMaskXObjectGroup',
  'beginImageData',
] as const;

/** The subset of `OPS` that paints an image, resolved once. */
let imageOpCache: Set<number> | null = null;

function imageOperatorIds(): Set<number> {
  if (imageOpCache) return imageOpCache;

  // Resolved lazily and defensively: `OPS` is a module-level export whose shape
  // is not in the type definitions, and a rename must degrade to "assume there
  // are images" rather than to "assume there are none".
  const OPS = (globalThis as { pdfjsOPS?: Record<string, number> }).pdfjsOPS;
  const ids = new Set<number>();
  if (OPS) {
    for (const name of IMAGE_OPERATOR_NAMES) {
      const value = OPS[name];
      if (typeof value === 'number') ids.add(value);
    }
  }
  imageOpCache = ids;
  return ids;
}

/** Lets the app inject `OPS` once at startup; see `registerImageOperators`. */
export function registerImageOperators(ops: Record<string, number> | undefined): void {
  if (!ops) return;
  imageOpCache = null;
  (globalThis as { pdfjsOPS?: Record<string, number> }).pdfjsOPS = ops;
  imageOperatorIds();
}

/**
 * Whether an operator list paints any image.
 *
 * `fnArray` is the parallel array of operator ids. An empty or absent list means
 * the page has not been analysed, which is treated as "no images" — the caller
 * only asks this for pages it is about to render anyway.
 */
export function hasImageOperators(fnArray: ArrayLike<number> | null | undefined): boolean {
  if (!fnArray || fnArray.length === 0) return false;
  const images = imageOperatorIds();

  // An unresolved `OPS` would make every id unknown and every page look
  // image-free, so fall back to the *name* heuristic in that case rather than
  // inverting artwork on a technicality.
  if (images.size === 0) return true;

  for (let i = 0; i < fnArray.length; i++) {
    if (images.has(fnArray[i])) return true;
  }
  return false;
}

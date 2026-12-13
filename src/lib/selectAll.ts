/**
 * Feature 54. Select all text on the current page.
 *
 * PDF pages each carry a transparent `.textLayer` (see `PdfTextLayer`). A
 * reader pressing Ctrl+A means "everything on this page", not "everything on
 * this screen, including the panels" — so this selects the text of the page
 * the reader is on, falling back to every text layer under the given root
 * (e.g. a spread renders two pages; selecting both is the honest whole-page
 * answer there).
 *
 * `selectAllTextOnPage` is DOM-only and defensive: an environment without
 * `getSelection` returns false rather than throwing. It never throws on a
 * detached root either.
 */

export const PAGE_ATTRIBUTE = 'data-page-number';
const TEXT_LAYER_SELECTOR = '.textLayer';

/**
 * Select every text run on `page` within `root`.
 *
 * Returns whether a selection was made. `page` is 1-based; pass 0 (or a page
 * number no page carries) to select across every text layer under the root.
 */
export function selectAllTextOnPage(root: ParentNode | null, page: number): boolean {
  if (typeof window === 'undefined' || !window.getSelection) return false;
  if (!root) return false;

  const selection = window.getSelection();
  if (!selection) return false;

  const scope: ParentNode =
    page >= 1
      ? ((root.querySelector?.(`[${PAGE_ATTRIBUTE}="${page}"]`) as Element | null) ?? root)
      : root;

  const layers =
    scope.nodeType === 1 && (scope as Element).classList?.contains('textLayer')
      ? [scope as Element]
      : Array.from(scope.querySelectorAll?.(TEXT_LAYER_SELECTOR) ?? []);

  // A page with no text layer (a scan) has nothing to select; say so rather
  // than clearing the reader's selection behind their back.
  const selectable = layers.filter((layer) => (layer.textContent ?? '').trim().length > 0);
  if (selectable.length === 0) return false;

  const range = document.createRange();
  // A spread's two layers are separate ranges' worth of content; the DOM
  // selection API supports exactly one range per programmatic selection, so
  // the range spans from the first layer's start to the last layer's end.
  range.setStartBefore(selectable[0]);
  range.setEndAfter(selectable[selectable.length - 1]);

  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

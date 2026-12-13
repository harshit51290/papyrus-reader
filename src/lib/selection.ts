import { lookupTerm } from '@/lib/pdfText';
import { quadsFromRange, type Quad } from '@/lib/annotationGeometry';

/**
 * Reading the reader's current text selection.
 *
 * The DOM is the only source of truth for "what did the user select": PDF.js
 * hands back positioned fragments, but the *browser* resolves a drag into a
 * range over those fragments, and only the browser knows the reading order the
 * user actually traced. So this module interrogates `window.getSelection()`
 * rather than reimplementing hit-testing.
 *
 * Everything here is DOM-only and side-effect free — the listening and the
 * rendering live in the component.
 */

/** Attribute marking the element that owns a given page. */
export const PAGE_ATTRIBUTE = 'data-page-number';

export interface SelectionRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface PageSelection {
  /** The selected text, whitespace-normalised. */
  text: string;
  /** 1-based page the selection *starts* on. */
  page: number;
  /** The word or phrase a dictionary lookup should target. */
  term: string;
  /** Where to anchor a floating toolbar, in viewport coordinates. */
  rect: SelectionRect;
}

function elementOf(node: Node | null): Element | null {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

/**
 * The page an event target belongs to, or null when it is not on a page.
 *
 * `closest` rather than an ancestor walk: pages are nested inside the scroll
 * spacer and the view-mode wrappers, and their depth is an implementation
 * detail that will change.
 */
export function pageOf(node: Node | null): number | null {
  const host = elementOf(node)?.closest(`[${PAGE_ATTRIBUTE}]`);
  if (!host) return null;
  const page = Number(host.getAttribute(PAGE_ATTRIBUTE));
  return Number.isFinite(page) && page >= 1 ? page : null;
}

/**
 * The current selection, if it is text inside a rendered page.
 *
 * Returns null for a collapsed caret, an empty selection, or a selection made
 * outside the page area (the toolbar itself, the search box, a note) — all of
 * which should leave no floating UI behind.
 *
 * A selection that runs across a page break is attributed to the page it
 * *starts* on, which is what a citation for that passage should say.
 */
export function readPageSelection(): PageSelection | null {
  if (typeof window === 'undefined' || !window.getSelection) return null;

  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;

  const text = selection.toString().replace(/\s+/g, ' ').trim();
  if (text.length === 0) return null;

  const range = selection.getRangeAt(0);
  const page = pageOf(range.startContainer);
  if (page === null) return null;

  const domRect = boundingRect(range);
  return {
    text,
    page,
    term: lookupTerm(text) ?? text,
    rect: {
      top: domRect.top,
      left: domRect.left,
      width: domRect.width,
      height: domRect.height,
    },
  };
}

/**
 * The range's box, degrading to zeroes rather than throwing.
 *
 * `Range.getBoundingClientRect` is missing in jsdom and in some stripped
 * webview shells. Throwing here would take selection down entirely, and a
 * toolbar anchored at the origin is a far better outcome than no toolbar.
 */
function boundingRect(range: Range): SelectionRect {
  if (typeof range.getBoundingClientRect !== 'function') {
    return { top: 0, left: 0, width: 0, height: 0 };
  }
  const rect = range.getBoundingClientRect();
  return {
    top: rect.top,
    left: rect.left,
    width: rect.width,
    height: rect.height,
  };
}

/**
 * Clears the selection, collapsing the caret.
 *
 * Called when the toolbar is dismissed: the highlight stays on screen
 * otherwise, which reads as a stuck state.
 */
export function clearPageSelection(): void {
  if (typeof window === 'undefined' || !window.getSelection) return;
  window.getSelection()?.removeAllRanges();
}

/**
 * The current selection plus the page-relative geometry a highlight needs.
 *
 * Read as one value rather than two, because they must be captured at the same
 * instant: the range is live, and the page's box can move between two reads if a
 * scroll happens in between. A rectangle measured after the fact is a rectangle
 * measured against a page that has already slid — and the resulting highlight
 * lands one line out, which looks exactly like a rendering bug.
 */
export interface SelectionAnchor extends PageSelection {
  /**
   * One rectangle per line of the selection, as fractions of the page box.
   *
   * Empty when the environment cannot measure a range — jsdom, or a stripped
   * webview without `getClientRects`. Copy, Define and Read-aloud still work
   * from `text`; only the highlight action needs these, and it disables itself.
   */
  quads: Quad[];
  /** The page element the selection is anchored to. */
  pageElement: Element;
  /**
   * The page's *total* rendered rotation, in degrees.
   *
   * This is the angle the page is actually drawn at — the reader's own rotation
   * composed with the page's `/Rotate` and with auto-rotation. It is the frame
   * the selection's rectangles were measured in, so it is the frame a mark has
   * to be stored against.
   *
   * Read from the page's own `data-page-rotation` attribute rather than from
   * PDF.js's `data-main-rotation`, for two reasons: the latter is only written
   * once the text layer has rendered, and it is easy to mistake for the page's
   * own `/Rotate` and then add the reader's angle to it a second time.
   */
  pageRotation: number;
}

/** Reads the page's rendered rotation, which the page publishes itself. */
function pageRotationOf(pageElement: Element): number {
  const published = pageElement.getAttribute('data-page-rotation');
  // `Number(null)` is 0, so the absent case has to be caught before the
  // conversion. Otherwise an unpublished attribute silently reads as "upright"
  // and the fallback below never runs.
  if (published !== null) {
    const value = Number(published);
    if (Number.isFinite(value)) return value;
  }

  // Fallback for a page rendered outside `PdfPage` — the E2E harness mounts
  // bare page elements. A mark stored against the wrong angle is worse than one
  // stored against none.
  const layer = pageElement.querySelector('[data-main-rotation]');
  const fallback = Number(layer?.getAttribute('data-main-rotation'));
  return Number.isFinite(fallback) ? fallback : 0;
}

/**
 * Reads the current selection and its geometry together, or null.
 *
 * Returns null only when there is no usable selection or it is not on a page.
 *
 * An anchor with **empty** `quads` is a valid result, and deliberately not a
 * null one: copy, Define and Read-aloud need only the text, and a reader in a
 * webview without `Range.getClientRects` must still get those. Returning null
 * there would take the whole toolbar away over a capability only highlighting
 * needs. The caller checks `quads.length` and disables just the highlight action,
 * which is the honest degradation — see `SelectionToolbar`.
 */
export function readSelectionAnchor(): SelectionAnchor | null {
  if (typeof window === 'undefined' || !window.getSelection) return null;

  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;

  const text = selection.toString().replace(/\s+/g, ' ').trim();
  if (text.length === 0) return null;

  const range = selection.getRangeAt(0);
  const page = pageOf(range.startContainer);
  if (page === null) return null;

  const pageElement = elementOf(range.startContainer)?.closest(`[${PAGE_ATTRIBUTE}]`);
  if (!pageElement) return null;

  // Geometry is best-effort and defaults to empty rather than throwing: see the
  // note on the return value above.
  const quads =
    typeof pageElement.getBoundingClientRect === 'function'
      ? (quadsFromRange(range, pageElement.getBoundingClientRect()) ?? [])
      : [];

  const domRect = boundingRect(range);
  return {
    text,
    page,
    term: lookupTerm(text) ?? text,
    quads,
    pageElement,
    pageRotation: pageRotationOf(pageElement),
    rect: {
      top: domRect.top,
      left: domRect.left,
      width: domRect.width,
      height: domRect.height,
    },
  };
}

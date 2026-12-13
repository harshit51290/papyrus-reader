/**
 * Two-page book spread (features 9, 10, 11).
 *
 * A spread is two page slots side by side. Which page lands in which slot is a
 * small amount of arithmetic with several conventions baked into it, so it lives
 * here as pure functions rather than inside a component where it cannot be
 * tested without a DOM.
 *
 * The conventions, stated once so the tests can assert them:
 *
 * - **Cover alone (feature 11).** Page 1 opens by itself, as it does in a book.
 *   Left-to-right it sits on the right; right-to-left, on the left.
 * - **Pairs run (2, 3), (4, 5), …** after that. Pairing is a property of the
 *   *sequence*, not of the direction, so turning on RTL never renumbers pages.
 * - **Direction flips placement, not order.** Reading runs left→right in LTR and
 *   right→left in RTL, so the earlier page of a pair is the "start" slot — left
 *   in LTR, right in RTL.
 * - **A wide cover pairs with page 2.** A landscape first page is a wrap-around
 *   cover, and shows page 1 and 2 together; pairing then resumes at page 3.
 *
 * A `null` side means the slot is empty — the cover spread, the final page of an
 * odd-length book, or an out-of-range request. Renderers must reserve the slot
 * rather than skip it, or the two pages of a spread stop lining up.
 */

/** Gutter between the two pages of a spread, in CSS px. */
export const SPREAD_GUTTER_PX = 24;

export interface SpreadOptions {
  /** Total pages in the document. */
  totalPages: number;
  /** Read right-to-left: page 1 on the left, earlier pages on the right. */
  rtl?: boolean;
  /** Page 1 is wide enough to share a spread with page 2. */
  coverSpread?: boolean;
}

/** A spread's two slots. 1-based; `null` is an empty slot that still takes space. */
export interface SpreadPair {
  left: number | null;
  right: number | null;
}

/** A spread that is entirely empty. */
const EMPTY: Readonly<SpreadPair> = { left: null, right: null };

/** Where the opening spread ends and regular pairing begins. */
function bodyStart(coverSpread: boolean): number {
  return coverSpread ? 3 : 2;
}

/**
 * The spread a page belongs to.
 *
 * Idempotent across a pair: `spreadFor(2)` and `spreadFor(3)` return the same
 * object, so calling it with whichever page the reader landed on always produces
 * a consistent layout rather than shifting by one.
 */
export function spreadFor(page: number, options: SpreadOptions): SpreadPair {
  const { totalPages, rtl = false, coverSpread = false } = options;
  if (totalPages <= 0) return { ...EMPTY };

  const start = bodyStart(coverSpread);
  // Clamped, not rejected: page-jump fields and TOC links routinely overshoot,
  // and a spread of the nearest real page beats an empty pane.
  const current = Math.min(Math.max(1, Math.round(page) || 1), totalPages);

  if (current < start) {
    // Opening spread. A lone cover sits on the reading-start side; a wrapped
    // cover occupies both, with page 1 outermost.
    const pair: SpreadPair = coverSpread ? { left: 1, right: 2 } : { left: null, right: 1 };
    return rtl ? { left: pair.right, right: pair.left } : pair;
  }

  // First page of the pair this page belongs to. Integer division is what keeps
  // `spreadFor(2)` and `spreadFor(3)` in agreement.
  const pairStart = start + 2 * Math.floor((current - start) / 2);
  const first = pairStart;
  const second = pairStart + 1;

  // The earlier page of the pair goes on the reading-start side — left for LTR,
  // right for RTL — and the later page on the far side.
  return rtl
    ? { left: second <= totalPages ? second : null, right: first }
    : { left: first, right: second <= totalPages ? second : null };
}

/** Pages in a spread, in left-to-right DOM order. */
export function spreadPages(pair: SpreadPair): number[] {
  return [pair.left, pair.right].filter((p): p is number => p !== null);
}

/** How many spreads the document has. */
export function spreadCount(options: SpreadOptions): number {
  if (options.totalPages <= 0) return 0;
  const body = Math.max(0, options.totalPages - bodyStart(options.coverSpread ?? false) + 1);
  // Opening spread, plus two pages per body spread.
  return 1 + Math.ceil(body / 2);
}

/**
 * The page a spread starts a *turn* on — the one the reader should land on when
 * navigating to that spread.
 *
 * In LTR that is the left-hand page; in RTL, the right-hand one. Returning the
 * other page instead would land the reader mid-spread and immediately bounce
 * them forward again.
 */
export function spreadAnchor(pair: SpreadPair, rtl = false): number {
  const primary = rtl ? pair.right : pair.left;
  return primary ?? pair.left ?? pair.right ?? 1;
}

/** Zero-based index of the spread a page belongs to. */
export function spreadIndexOf(page: number, options: SpreadOptions): number {
  const pair = spreadFor(page, options);
  return spreadsBefore(pair, options);
}

/** Number of spreads that come before `pair`, counting the opening one. */
function spreadsBefore(pair: SpreadPair, options: SpreadOptions): number {
  const pages = spreadPages(pair);
  if (pages.length === 0) return 0;
  return Math.floor((pages[0] - bodyStart(options.coverSpread ?? false)) / 2) + 1;
}

/**
 * The tallest page in a document, for sizing a spread.
 *
 * A spread's two slots share a row, so the row is as tall as its taller page.
 * Sizing both slots to the *first* page's height instead would clip or letterbox
 * any page with a different shape — which is most real books, since chapter
 * openers and landscape inserts are common.
 */
export function widestPage(sizes: { width: number; height: number }[]): {
  width: number;
  height: number;
} {
  let best = { width: 0, height: 0 };
  for (const s of sizes) {
    // Width governs horizontal fit; height governs vertical. Taking the max of
    // each independently rather than of area keeps a tall-narrow page from
    // forcing a wide-short one to overflow.
    best = { width: Math.max(best.width, s.width), height: Math.max(best.height, s.height) };
  }
  return best;
}

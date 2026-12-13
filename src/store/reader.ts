import { create } from 'zustand';
import type { Document, OutlineEntry, SearchHit } from '@/lib/api';
import type { FitMode } from '@/lib/fitModes';
import { rotateCcw, rotateCw, type Rotation } from '@/lib/rotation';

export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 4;
/** Fits the viewport width; the viewer computes the concrete scale. */
export const ZOOM_FIT_WIDTH = -1;

/**
 * How the reading surface arranges pages.
 *
 * The strategies are mutually exclusive, so they are variants rather than
 * independent booleans: `kind: 'continuous'` cannot carry a spread at all, and
 * a caller that reaches for one gets a type error rather than a combination the
 * renderer has to paper over.
 *
 * `spread` and `rtl` are *modifiers* on the page strategy, not strategies of
 * their own. That is the whole reason they live inside the page variant: a
 * spread is two pages side by side, which is a claim about one row of the
 * reading surface, and continuous scroll shows one page per row.
 *
 * The overview grid (feature 84) slots in here as a third member of the union,
 * not as another boolean. It carries no modifiers because it shows every page at
 * once and so has no row to spread or mirror. Every site that switches on `kind`
 * gets a compile error naming the places that must decide what it means —
 * which is precisely what the exhaustiveness arms are for.
 */
export type LayoutMode =
  { kind: 'page'; spread: boolean; rtl: boolean } | { kind: 'continuous' } | { kind: 'overview' };

/**
 * The strategies that actually *read* a document.
 *
 * The overview is not one: it is a map of the document rather than a way of
 * reading it, and a reader who came from continuous scroll should return to
 * continuous scroll. Naming the reading strategies separately is what lets the
 * store remember where to send them without holding a second `LayoutMode` that
 * could itself be an overview.
 */
export type ReadingStrategy = Exclude<LayoutMode['kind'], 'overview'>;

/**
 * Which strategy reads a document, or null when this layout is not one of them.
 *
 * The single place the overview is excluded, with an exhaustiveness arm, so
 * adding a fourth strategy is a compile error here rather than a silent `null`
 * somewhere downstream.
 */
export function readingStrategy(layout: LayoutMode): ReadingStrategy | null {
  switch (layout.kind) {
    case 'page':
    case 'continuous':
      return layout.kind;
    case 'overview':
      return null;
    default: {
      const _exhaustive: never = layout;
      return _exhaustive;
    }
  }
}

/**
 * The layout a reader starts in: continuous scroll.
 *
 * A function rather than a shared constant, so every reset gets its own object.
 * The layout is never mutated in place — `setStrategy` and the modifiers replace
 * it wholesale — but a shared reference handed out by a defaults factory is the
 * kind of thing that later becomes a bug in a different file.
 */
function defaultLayout(): LayoutMode {
  return { kind: 'continuous' };
}

/**
 * The page strategy, with its two modifiers spelled out.
 *
 * The only way to build a page layout, so every write goes through one shape.
 */
export function pageLayout(spread = false, rtl = false): LayoutMode {
  return { kind: 'page', spread, rtl };
}

/**
 * The overview grid layout (feature 84).
 *
 * A function for symmetry with {@link pageLayout}: a shared constant for a
 * layout is one place where two "equal" objects are not the same object, and
 * that distinction is exactly the kind of thing a later bug hides inside.
 */
export function overviewLayout(): LayoutMode {
  return { kind: 'overview' };
}

/**
 * Whether this layout puts two pages in one row.
 *
 * The single place the spread question is answered. Continuous scroll has no
 * spread to consult, so the answer is a structural fact about the variant
 * rather than a guard against an illegal pairing.
 */
export function isSpread(layout: LayoutMode): boolean {
  return layout.kind === 'page' && layout.spread;
}

/**
 * Whether this strategy has navigation rails beside the pages.
 *
 * A switch rather than `layout.kind !== 'overview'`. The comparison looks
 * equivalent and is not: a negative test gives a fourth strategy the answer by
 * default, so it would silently inherit "show the rails" from continuous scroll
 * and the `never` arms would stay quiet. Naming the strategy that opts out means
 * the next one added has to answer here, or the compiler says so.
 */
export function hasSideRails(layout: LayoutMode): boolean {
  switch (layout.kind) {
    case 'page':
    case 'continuous':
      return true;
    case 'overview':
      // The grid is itself the navigation surface. Rails either side of a grid
      // of every page is three answers to one question.
      return false;
    default: {
      const _exhaustive: never = layout;
      return _exhaustive;
    }
  }
}

/**
 * The page modifiers the reader last chose, independent of the active strategy.
 *
 * `LayoutMode` says what is on screen right now. This says what the reader wants
 * to find when they come back to pages. They are separate because they are
 * genuinely different facts: a spread is meaningless while scrolling, yet losing
 * it on the way back out would make two-page view feel like a setting that
 * resets itself. Keeping the preference here is what lets `setStrategy` restore
 * the reader's layout without putting `spread` back on the continuous variant,
 * which is the illegal pairing the union exists to forbid.
 */
export interface PagePrefs {
  readonly spread: boolean;
  readonly rtl: boolean;
}

/** A passage the reader sent to the context panel. */
export interface Selection {
  /** The word or phrase a dictionary lookup should target. */
  term: string;
  /** The full selected text, which may be a whole sentence. */
  text: string;
  /** 1-based page it came from. */
  page: number;
}

/**
 * State that belongs to one document and is cleared when another is opened.
 *
 * Deliberately does *not* include the reader's view preferences — zoom, layout,
 * rotation, spread. Those are choices about how they like to read, and a reader
 * who prefers a two-page spread does not want to re-pick it for every book.
 */
function documentDefaults() {
  return {
    page: 1,
    outline: [] as OutlineEntry[],
    hits: [] as SearchHit[],
    query: '',
    isIndexing: false,
    indexedPages: 0,
    selection: null as Selection | null,
    error: null as string | null,
    /**
     * The words the speed reader is showing, in order (features 138–141).
     *
     * Document-scoped, so it is cleared with the rest of `documentDefaults`:
     * a reader who closes a book must not find the next book's speed reader
     * deck still loaded.
     */
    rsvpWords: [] as string[],
    /** Whether the speed reader is open. */
    rsvpOpen: false,
  };
}

/** Every view preference, at its shipped default. */
function preferenceDefaults() {
  // Named rather than inline, because two of these defaults have to agree: the
  // layout a reader starts in, and the strategy the overview would send them
  // back to. Deriving one from the other means changing the starting layout
  // cannot leave a remembered strategy that names a different one.
  const layout = defaultLayout();

  return {
    zoom: 1,
    layout,
    pagePrefs: { spread: false, rtl: false },
    returnStrategy: readingStrategy(layout) ?? 'continuous',
    fitMode: 'none' as FitMode,
    rotation: 0 as Rotation,
    autoRotate: false,
  };
}

interface ReaderState extends ReturnType<typeof documentDefaults> {
  /** The open document, or null when the library is showing. */
  document: Document | null;
  /** Raw PDF bytes handed to PDF.js. */
  source: { data: Uint8Array } | null;
  pageCount: number;
  // View preferences — persist across documents by design.
  zoom: number;
  /**
   * The strategy the reading surface renders with, and its modifiers.
   *
   * One field, not three. A spread is a modifier on the page strategy, so it
   * cannot be set independently of it, and `continuous` has no modifiers at all.
   */
  layout: LayoutMode;
  /** The page modifiers restored when the reader returns from scrolling. */
  pagePrefs: PagePrefs;
  /**
   * The strategy the reader was reading with when they opened the overview
   * (feature 84).
   *
   * A separate fact from `pagePrefs` because it answers a different question.
   * `pagePrefs` says what a *page* layout should look like; this says which
   * strategy to go back to. Holding it here rather than as a second `LayoutMode`
   * is what makes "return to continuous scroll" sayable without the field
   * itself ever being able to hold an overview.
   */
  returnStrategy: ReadingStrategy;
  fitMode: FitMode;
  rotation: Rotation;
  autoRotate: boolean;

  open: (doc: Document, data: Uint8Array, outline: OutlineEntry[]) => void;
  close: () => void;
  setPage: (page: number) => void;
  nextPage: () => void;
  prevPage: () => void;
  setZoom: (zoom: number) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  /**
   * Choose the rendering strategy.
   *
   * Switching to the page strategy lands on the reader's remembered page
   * layout — the modifiers belong to that strategy, so they do not survive a
   * trip through continuous scroll or through the overview, but they are not
   * forgotten either.
   *
   * Entering the overview *records* where the reader came from, and that is the
   * one piece of bookkeeping this action does. Re-selecting the overview while
   * already in it is deliberately not an error and deliberately not a record:
   * a toolbar radio fires its toggle without checking, and overwriting the
   * remembered strategy with "overview" — which is not one — would lose the
   * reader's place for good.
   */
  setStrategy: (kind: LayoutMode['kind']) => void;
  /**
   * Leave the overview for the strategy the reader came from.
   *
   * Idempotent, and a no-op outside the overview, so a caller does not have to
   * check first. This is what makes the grid escapable: Escape, the toolbar
   * radio and the `\` shortcut all land here, and so does jumping to a page
   * from it.
   */
  leaveOverview: () => void;
  /**
   * Jump to a page and leave the overview.
   *
   * One action rather than "setPage, then leaveOverview", so no caller can move
   * the reader out of the grid and leave the page behind.
   */
  openPageFromOverview: (page: number) => void;
  /** Turn the two-page spread (9) on or off. Only the page strategy has one. */
  setSpread: (on: boolean) => void;
  /** Mirror the spread so page 1 opens on the left (10). */
  setRtl: (on: boolean) => void;
  /** Fit-width (15), fit-page (16), or back to the reader's own scale. */
  setFitMode: (mode: FitMode) => void;
  /** Rotate 90° clockwise (20). */
  rotateCw: () => void;
  /** Rotate 90° anticlockwise (21). */
  rotateCcw: () => void;
  /** Stand every page upright regardless of the reader's own angle. */
  setAutoRotate: (on: boolean) => void;
  setQuery: (query: string) => void;
  setHits: (hits: SearchHit[]) => void;
  setIndexing: (indexing: boolean, pages?: number) => void;
  goToHit: (hit: SearchHit) => void;
  /** Hand a selection to the context panel (feature 60). */
  define: (term: string, text: string, page: number) => void;
  clearSelection: () => void;
  clearError: () => void;

  /**
   * Open the speed reader over a document's words (features 138–141).
   */
  openRsvp: (words: string[]) => void;
  /**
   * Close the speed reader and drop its deck.
   */
  closeRsvp: () => void;
}

export const useReader = create<ReaderState>((set, get) => ({
  ...documentDefaults(),
  ...preferenceDefaults(),
  document: null,
  source: null,
  pageCount: 0,

  open: (doc, data, outline) =>
    set({
      document: doc,
      source: { data },
      // The PDF may report 0 or a stale count; the viewer corrects this via
      // its onLoaded callback, so seed from the library row meanwhile.
      pageCount: doc.pages,
      ...documentDefaults(),
      outline,
    }),

  close: () =>
    set({
      document: null,
      source: null,
      pageCount: 0,
      ...documentDefaults(),
    }),

  setPage: (page) => {
    const { pageCount } = get();
    // Clamp rather than reject: page-jump inputs and TOC links routinely
    // overshoot, and a no-op scroll is better than an out-of-range render.
    // `pageCount` comes from the PDF itself, so a 0 (not yet loaded) still
    // yields a valid page 1 rather than NaN.
    const max = Math.max(1, pageCount || 1);
    const target = Number.isFinite(page) ? Math.round(page) : 1;
    set({ page: Math.min(Math.max(1, target), max) });
  },

  nextPage: () => {
    const { page, pageCount, setPage } = get();
    if (page < pageCount) setPage(page + 1);
  },

  prevPage: () => {
    const { page, setPage } = get();
    if (page > 1) setPage(page - 1);
  },

  setZoom: (zoom) => set({ zoom: Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom)) }),

  zoomIn: () => {
    // Step by 25%, matching the toolbar buttons. Stepping also leaves any fit
    // mode: arming "fit width" and then pressing zoom would otherwise snap
    // straight back to the fit scale.
    const { zoom } = get();
    set({ fitMode: 'none' });
    get().setZoom(zoom < 0 ? 1 : zoom + 0.25);
  },

  zoomOut: () => {
    const { zoom } = get();
    set({ fitMode: 'none' });
    get().setZoom(zoom < 0 ? 1 : zoom - 0.25);
  },

  setStrategy: (kind) =>
    set((s) => {
      switch (kind) {
        case 'continuous':
          return { layout: { kind } };
        case 'overview': {
          const cameFrom = readingStrategy(s.layout);
          // Already in the overview: keep where the reader came from rather than
          // overwriting it with a strategy that does not exist.
          return cameFrom
            ? { layout: overviewLayout(), returnStrategy: cameFrom }
            : { layout: overviewLayout() };
        }
        case 'page':
          // Back to pages means back to the layout the reader chose, not to a
          // blank single page they never asked for.
          return { layout: pageLayout(s.pagePrefs.spread, s.pagePrefs.rtl) };
        default: {
          const _exhaustive: never = kind;
          return _exhaustive;
        }
      }
    }),

  leaveOverview: () => get().setStrategy(get().returnStrategy),

  openPageFromOverview: (page) => {
    get().setPage(page);
    get().leaveOverview();
  },

  setSpread: (spread) =>
    set((s) => {
      // A spread belongs to the page strategy. Asking for one while scrolling
      // means the reader wants to read pages again, so it moves them there
      // rather than dropping the request.
      const pagePrefs = { spread, rtl: s.pagePrefs.rtl };
      if (s.layout.kind !== 'page')
        return { pagePrefs, layout: pageLayout(spread, s.pagePrefs.rtl) };
      return { pagePrefs, layout: pageLayout(spread, s.layout.rtl) };
    }),

  setRtl: (rtl) =>
    set((s) => {
      const pagePrefs = { spread: s.pagePrefs.spread, rtl };
      // Nothing to mirror without a spread, so the direction brings one.
      return s.layout.kind === 'page'
        ? { pagePrefs, layout: pageLayout(s.layout.spread, rtl) }
        : { pagePrefs, layout: pageLayout(true, rtl) };
    }),

  // Any manual zoom returns to the reader's own scale: leaving "fit width"
  // armed while they press the zoom buttons would silently snap back.
  setFitMode: (fitMode) => set({ fitMode }),

  rotateCw: () => set({ rotation: rotateCw(get().rotation) }),

  rotateCcw: () => set({ rotation: rotateCcw(get().rotation) }),

  setAutoRotate: (autoRotate) => set({ autoRotate }),

  setQuery: (query) => set({ query }),
  setHits: (hits) => set({ hits }),

  setIndexing: (isIndexing, pages) =>
    set((state) => ({ isIndexing, indexedPages: pages ?? state.indexedPages })),

  goToHit: (hit) => get().setPage(hit.page_number),

  define: (term, text, page) => set({ selection: { term, text, page } }),

  clearSelection: () => set({ selection: null }),

  clearError: () => set({ error: null }),

  openRsvp: (rsvpWords) => set({ rsvpOpen: true, rsvpWords }),

  closeRsvp: () => set({ rsvpOpen: false, rsvpWords: [] }),
}));

import { describe, expect, it, beforeEach } from 'vitest';
import {
  useReader,
  hasSideRails,
  pageLayout,
  readingStrategy,
  ZOOM_MAX,
  ZOOM_MIN,
} from '@/store/reader';
import type { LayoutMode } from '@/store/reader';
import type { Document } from '@/lib/api';
import type { Rotation } from '@/lib/rotation';

const doc: Document = {
  id: 'd1',
  title: 'Dune',
  author: 'Frank Herbert',
  path: '/dune.pdf',
  hash: 'h',
  pages: 412,
  file_size: 1024,
  cover_path: null,
  created_at: '',
  updated_at: '',
  last_read_at: null,
  progress: 0,
  current_page: 1,
  rating: 0,
  read_status: 'unread',
  favorite: false,
  subject: '',
  keywords: '',
  creator: '',
  producer: '',
};

beforeEach(() => {
  useReader.setState({
    document: null,
    source: null,
    page: 1,
    pageCount: 0,
    zoom: 1,
    layout: { kind: 'continuous' },
    pagePrefs: { spread: false, rtl: false },
    returnStrategy: 'continuous',
    fitMode: 'none',
    rotation: 0,
    autoRotate: false,
    outline: [],
    hits: [],
    query: '',
    isIndexing: false,
    indexedPages: 0,
    selection: null,
    error: null,
  });
});

describe('layout strategy', () => {
  it('defaults to continuous scroll', () => {
    expect(useReader.getState().layout).toEqual({ kind: 'continuous' });
  });

  it('switches between the page strategy and continuous scroll', () => {
    useReader.getState().setStrategy('page');
    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: false, rtl: false });

    useReader.getState().setStrategy('continuous');
    expect(useReader.getState().layout).toEqual({ kind: 'continuous' });
  });

  it('persists across open and close, so it is not reset per file', () => {
    useReader.getState().setStrategy('page');

    useReader.getState().open(doc, new Uint8Array(), []);
    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: false, rtl: false });

    useReader.getState().close();
    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: false, rtl: false });
  });

  it('keeps the modifiers for when the reader comes back to pages', () => {
    // A spread is a claim about one row of the page surface, so continuous scroll
    // drops it. What it must not do is forget it: a reader who spreads the book
    // to scan for a citation and then scrolls back should find the spread they
    // left, not a blank single page. The modifiers live on `pagePrefs`, which is
    // why the strategy change cannot smuggle `spread` back onto `continuous`.
    useReader.getState().setSpread(true);
    useReader.getState().setRtl(true);
    useReader.getState().setStrategy('continuous');

    expect(useReader.getState().layout).toEqual({ kind: 'continuous' });
    expect(useReader.getState().pagePrefs).toEqual({ spread: true, rtl: true });

    useReader.getState().setStrategy('page');
    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: true, rtl: true });
  });

  it('lets a reader turn the spread off for good', () => {
    // Restoring the preference must not make it impossible to change. Turning it
    // off while on pages has to survive the next round-trip too, or the toggle
    // would be stuck on.
    useReader.getState().setSpread(true);
    useReader.getState().setStrategy('continuous');
    useReader.getState().setStrategy('page');
    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: true, rtl: false });

    useReader.getState().setSpread(false);
    useReader.getState().setStrategy('continuous');
    useReader.getState().setStrategy('page');
    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: false, rtl: false });
  });

  it('never holds a spread alongside continuous scroll', () => {
    // The invariant the old three-boolean shape could not state. Every write
    // goes through an action, so this holds whichever one is used.
    const writes = [
      () => useReader.getState().setSpread(true),
      () => useReader.getState().setRtl(true),
      () => useReader.getState().setStrategy('continuous'),
      () => useReader.getState().setStrategy('page'),
      () => useReader.getState().setStrategy('overview'),
    ];

    for (const write of writes) {
      write();
      const { layout } = useReader.getState();
      if (layout.kind === 'page') {
        // Readable as modifiers, because a page layout has fields for them.
        expect(typeof layout.spread).toBe('boolean');
        expect(typeof layout.rtl).toBe('boolean');
      } else {
        // Nothing to read them from: the spread is not latent state here.
        expect(Object.keys(layout)).toEqual(['kind']);
      }
    }
  });
});

/**
 * Feature 84. The overview is a member of the union, not a boolean beside it,
 * so these tests are about what the *variant* can and cannot carry and about
 * where the reader lands on the way back out.
 */
describe('the overview grid', () => {
  it('is a layout, reached the same way as any other strategy', () => {
    useReader.getState().setStrategy('overview');

    // No modifiers at all. The grid shows every page at once and so has no row
    // to spread or mirror — there is nowhere for those to live.
    expect(useReader.getState().layout).toEqual({ kind: 'overview' });
  });

  it('carries no page modifiers while it is on screen', () => {
    useReader.getState().setStrategy('overview');

    const layout = useReader.getState().layout;
    expect(Object.keys(layout)).toEqual(['kind']);
    expect('spread' in layout).toBe(false);
  });

  it('remembers where the reader was reading, so leaving is not a reset', () => {
    // A reader who scrolls to find a diagram and then opens the grid has to come
    // back to the scroll, not to a blank single page they never chose.
    useReader.getState().setStrategy('continuous');
    useReader.getState().setStrategy('overview');

    expect(useReader.getState().returnStrategy).toBe('continuous');

    useReader.getState().leaveOverview();
    expect(useReader.getState().layout).toEqual({ kind: 'continuous' });
  });

  it('returns to the page strategy with its modifiers intact', () => {
    // The round trip a spread-loving reader makes: spread, glance at the grid,
    // spread again.
    useReader.getState().setStrategy('page');
    useReader.getState().setSpread(true);
    useReader.getState().setRtl(true);

    useReader.getState().setStrategy('overview');
    expect(useReader.getState().layout).toEqual({ kind: 'overview' });

    useReader.getState().leaveOverview();
    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: true, rtl: true });
  });

  it('does not lose the reader’s place when the overview is re-selected', () => {
    // The toolbar radio fires its handler without checking first, so entering
    // the overview from inside it is reachable. It must not overwrite the
    // remembered strategy with "overview" — which is not a strategy at all.
    useReader.getState().setStrategy('continuous');
    useReader.getState().setStrategy('overview');
    useReader.getState().setStrategy('overview');
    useReader.getState().setStrategy('overview');

    expect(useReader.getState().returnStrategy).toBe('continuous');

    useReader.getState().leaveOverview();
    expect(useReader.getState().layout).toEqual({ kind: 'continuous' });
  });

  it('jumps to a page and leaves in one step', () => {
    useReader.getState().open(doc, new Uint8Array(), []);
    useReader.getState().setStrategy('overview');

    useReader.getState().openPageFromOverview(300);

    // Both halves, or not at all: a grid that moved the page but stayed open
    // would look like the click did nothing.
    expect(useReader.getState().page).toBe(300);
    expect(useReader.getState().layout).toEqual({ kind: 'continuous' });
  });

  it('clamps a page past the end of the document on the way out', () => {
    useReader.getState().open(doc, new Uint8Array(), []);
    useReader.getState().setStrategy('page');
    useReader.getState().setStrategy('overview');

    useReader.getState().openPageFromOverview(9999);

    expect(useReader.getState().page).toBe(412);
    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: false, rtl: false });
  });

  it('leaves the overview when asked for a spread', () => {
    // There is nothing to spread in a grid of every page, so asking for one
    // means the reader wants to read pages again. The request is answered by
    // moving them there, not by being dropped on the page surface unannounced.
    useReader.getState().setStrategy('overview');
    useReader.getState().setSpread(true);

    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: true, rtl: false });
  });

  it('leaving is safe from outside the overview', () => {
    // Escape and the toolbar both route through here without checking first, so
    // the action has to be a no-op rather than a crash or a surprise switch.
    useReader.getState().setStrategy('continuous');
    useReader.getState().leaveOverview();

    expect(useReader.getState().layout).toEqual({ kind: 'continuous' });
  });

  it('survives another document opening, like the other view preferences', () => {
    useReader.getState().setStrategy('page');
    useReader.getState().setStrategy('overview');

    useReader.getState().open(doc, new Uint8Array(), []);

    expect(useReader.getState().layout).toEqual({ kind: 'overview' });
    expect(useReader.getState().returnStrategy).toBe('page');
  });
});

describe('reading strategy', () => {
  it('names the strategies that read a document', () => {
    expect(readingStrategy({ kind: 'page', spread: false, rtl: false })).toBe('page');
    expect(readingStrategy({ kind: 'continuous' })).toBe('continuous');
  });

  it('answers null for the overview, which is a map rather than a way to read', () => {
    // This is what lets the store remember where to send the reader back to
    // without the remembered field itself ever being able to hold a grid.
    expect(readingStrategy({ kind: 'overview' })).toBeNull();
  });

  it('only ever names a strategy the store can switch back to', () => {
    // A remembered strategy is only useful if the store will honour it, so the
    // two have to be the same set. Asserted by actually switching, because
    // comparing two hand-written lists of strings would agree with a typo.
    for (const layout of [
      { kind: 'page', spread: true, rtl: false },
      { kind: 'continuous' },
      { kind: 'overview' },
    ] satisfies LayoutMode[]) {
      const strategy = readingStrategy(layout);
      if (strategy === null) continue;

      useReader.getState().setStrategy(strategy);

      expect(useReader.getState().layout.kind).toBe(strategy);
    }
  });
});

describe('page layout constructor', () => {
  it('spells out both modifiers rather than leaving one implied', () => {
    // The one way to build a page layout, so no write can skip a field.
    expect(pageLayout()).toEqual({ kind: 'page', spread: false, rtl: false });
    expect(pageLayout(true)).toEqual({ kind: 'page', spread: true, rtl: false });
    expect(pageLayout(true, true)).toEqual({ kind: 'page', spread: true, rtl: true });
  });

  it('hands out a fresh object rather than a shared constant', () => {
    expect(pageLayout()).not.toBe(pageLayout());
  });
});

describe('hasSideRails', () => {
  it('gives the overview no rails and leaves every reading strategy alone', () => {
    // The grid is its own navigation surface, so rails either side of it would be
    // three answers to one question. Both reading strategies keep both rails,
    // whichever page modifiers they happen to be carrying.
    expect(hasSideRails(pageLayout())).toBe(true);
    expect(hasSideRails(pageLayout(true, true))).toBe(true);
    expect(hasSideRails({ kind: 'continuous' })).toBe(true);
    expect(hasSideRails({ kind: 'overview' })).toBe(false);
  });
});

describe('rotation (features 20–22)', () => {
  it('starts upright', () => {
    expect(useReader.getState().rotation).toBe(0);
  });

  it('rotates a quarter turn each way and wraps', () => {
    useReader.getState().rotateCw();
    expect(useReader.getState().rotation).toBe(90);

    useReader.getState().rotateCw();
    useReader.getState().rotateCw();
    expect(useReader.getState().rotation).toBe(270);

    // A full turn comes back to where it started, not past it.
    useReader.getState().rotateCw();
    expect(useReader.getState().rotation).toBe(0);
  });

  it('rotates anticlockwise from upright', () => {
    useReader.getState().rotateCcw();
    expect(useReader.getState().rotation).toBe(270);
  });

  it('only ever holds a legal quarter turn', () => {
    for (let i = 0; i < 9; i++) {
      useReader.getState().rotateCw();
      expect([0, 90, 180, 270]).toContain(useReader.getState().rotation);
    }
  });

  it('defends against an illegal rotation that reached the store another way', () => {
    // The type forbids this, which is the point — but persisted state and future
    // call sites are not type-checked, and PDF.js throws on an angle it cannot
    // use. The rotation helpers normalise rather than trust.
    useReader.setState({ rotation: 47 as Rotation });
    useReader.getState().rotateCw();
    expect(useReader.getState().rotation).toBe(180); // 47 → 90, then +90
  });

  it('keeps auto-rotate as a separate switch from the reader’s angle', () => {
    useReader.getState().setAutoRotate(true);
    useReader.getState().rotateCw();
    // The store holds the reader's own angle only; the shape-derived base is
    // applied per page at render time. Folding it in here would make it
    // impossible to turn off without guessing what to subtract.
    expect(useReader.getState().rotation).toBe(90);
    expect(useReader.getState().autoRotate).toBe(true);
  });
});

describe('fit mode (features 15–16)', () => {
  it('starts on the reader’s own scale', () => {
    expect(useReader.getState().fitMode).toBe('none');
  });

  it('arms and disarms each fit mode', () => {
    useReader.getState().setFitMode('width');
    expect(useReader.getState().fitMode).toBe('width');

    useReader.getState().setFitMode('page');
    expect(useReader.getState().fitMode).toBe('page');

    useReader.getState().setFitMode('none');
    expect(useReader.getState().fitMode).toBe('none');
  });

  it('is dropped when the reader zooms manually', () => {
    // Leaving "fit width" armed while they press zoom would snap straight back
    // to the fit scale, with no way for them to escape it.
    useReader.getState().setFitMode('width');
    useReader.getState().zoomIn();
    expect(useReader.getState().fitMode).toBe('none');
  });

  it('is dropped by zooming out too', () => {
    useReader.getState().setFitMode('page');
    useReader.getState().zoomOut();
    expect(useReader.getState().fitMode).toBe('none');
  });

  it('leaves the manual zoom alone while armed', () => {
    useReader.getState().setZoom(2);
    useReader.getState().setFitMode('width');
    expect(useReader.getState().zoom).toBe(2);
  });
});

describe('spread (features 9, 10)', () => {
  it('starts as a single page, unmirrored', () => {
    expect(useReader.getState().layout).toEqual({ kind: 'continuous' });
  });

  it('turns the spread and the reading direction on and off independently', () => {
    useReader.getState().setStrategy('page');

    useReader.getState().setSpread(true);
    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: true, rtl: false });

    useReader.getState().setRtl(true);
    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: true, rtl: true });

    useReader.getState().setSpread(false);
    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: false, rtl: true });
    // The direction survives, so re-enabling the spread is unchanged.
  });

  it('brings a spread with it when asked for from continuous scroll', () => {
    // The reader cannot see a spread while scrolling, so asking for one means
    // they want to read pages again — rather than dropping the request.
    useReader.getState().setSpread(true);

    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: true, rtl: false });
  });

  it('brings a mirrored spread with it when a direction is asked for', () => {
    // There is nothing to mirror without a spread, so the direction takes one.
    useReader.getState().setRtl(true);

    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: true, rtl: true });
  });
});

describe('view preferences across documents', () => {
  it('keeps layout, rotation, spread and zoom when another document opens', () => {
    // These are choices about how the reader likes to read, not about this book.
    useReader.getState().setStrategy('page');
    useReader.getState().setFitMode('width');
    useReader.getState().setSpread(true);
    useReader.getState().setRtl(true);
    useReader.getState().rotateCw();
    useReader.getState().setAutoRotate(true);
    useReader.getState().setZoom(1.75);

    useReader.getState().open(doc, new Uint8Array(), []);

    const s = useReader.getState();
    expect(s.layout).toEqual({ kind: 'page', spread: true, rtl: true });
    expect(s.fitMode).toBe('width');
    expect(s.rotation).toBe(90);
    expect(s.autoRotate).toBe(true);
    expect(s.zoom).toBe(1.75);
  });

  it('still clears per-document state', () => {
    useReader.setState({
      page: 200,
      query: 'stale',
      hits: [{ document_id: 'old', page_number: 9, snippet: 'x', rank: -1 }],
      indexedPages: 50,
      selection: { term: 'stale', text: 'stale', page: 9 },
    });

    useReader.getState().open(doc, new Uint8Array(), []);

    const s = useReader.getState();
    expect(s.page).toBe(1);
    expect(s.query).toBe('');
    expect(s.hits).toEqual([]);
    expect(s.indexedPages).toBe(0);
    expect(s.selection).toBeNull();
  });

  it('survives closing the document too', () => {
    useReader.getState().rotateCcw(); // 270°
    useReader.getState().setSpread(true);

    useReader.getState().close();

    expect(useReader.getState().rotation).toBe(270);
    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: true, rtl: false });
  });
});

describe('opening a document', () => {
  it('resets to the first page and clears stale search state', () => {
    // Seed the state as though a different document were open.
    useReader.setState({
      document: doc,
      page: 200,
      query: 'stale query',
      hits: [{ document_id: 'old', page_number: 9, snippet: 'x', rank: -1 }],
      indexedPages: 50,
    });

    useReader.getState().open(doc, new Uint8Array([1, 2, 3]), []);

    const s = useReader.getState();
    expect(s.page).toBe(1);
    expect(s.pageCount).toBe(412);
    expect(s.query).toBe('');
    expect(s.hits).toEqual([]);
    expect(s.indexedPages).toBe(0);
  });

  it('close clears the open document', () => {
    useReader.getState().open(doc, new Uint8Array(), []);
    useReader.getState().close();

    const s = useReader.getState();
    expect(s.document).toBeNull();
    expect(s.source).toBeNull();
    expect(s.pageCount).toBe(0);
  });
});

describe('page navigation', () => {
  beforeEach(() => {
    useReader.getState().open(doc, new Uint8Array(), []);
  });

  it('advances and retreats', () => {
    useReader.getState().nextPage();
    expect(useReader.getState().page).toBe(2);

    useReader.getState().prevPage();
    expect(useReader.getState().page).toBe(1);
  });

  it('does not page past the ends', () => {
    useReader.getState().prevPage();
    expect(useReader.getState().page).toBe(1);

    useReader.setState({ page: 412 });
    useReader.getState().nextPage();
    expect(useReader.getState().page).toBe(412);
  });

  it('clamps an out-of-range jump instead of rejecting it', () => {
    // TOC links and typed page numbers routinely overshoot.
    useReader.getState().setPage(9999);
    expect(useReader.getState().page).toBe(412);

    useReader.getState().setPage(-5);
    expect(useReader.getState().page).toBe(1);
  });

  it('rounds a fractional jump', () => {
    useReader.getState().setPage(42.6);
    expect(useReader.getState().page).toBe(43);
  });
});

describe('zoom', () => {
  it('steps in and out by 25%', () => {
    useReader.getState().zoomIn();
    expect(useReader.getState().zoom).toBeCloseTo(1.25);

    useReader.getState().zoomOut();
    expect(useReader.getState().zoom).toBeCloseTo(1.0);
  });

  it('clamps to its bounds', () => {
    useReader.getState().setZoom(99);
    expect(useReader.getState().zoom).toBe(ZOOM_MAX);

    useReader.getState().setZoom(0.0001);
    expect(useReader.getState().zoom).toBe(ZOOM_MIN);
  });
});

describe('search', () => {
  it('stores hits and jumps to the page of the selected one', () => {
    // A document must be open: page jumps clamp to the page count.
    useReader.getState().open(doc, new Uint8Array(), []);

    const hit = { document_id: 'd1', page_number: 77, snippet: 'the spice', rank: -2 };
    useReader.getState().setHits([hit]);
    expect(useReader.getState().hits).toHaveLength(1);

    useReader.getState().goToHit(hit);
    expect(useReader.getState().page).toBe(77);
  });

  it('clamps a hit beyond the end of the document', () => {
    useReader.getState().open(doc, new Uint8Array(), []);

    // A stale index could point past the current page count.
    useReader.getState().goToHit({ document_id: 'd1', page_number: 5000, snippet: '', rank: -1 });
    expect(useReader.getState().page).toBe(412);
  });
});

describe('indexing state', () => {
  it('records the indexed page count', () => {
    useReader.getState().setIndexing(true);
    expect(useReader.getState().isIndexing).toBe(true);

    useReader.getState().setIndexing(false, 42);
    expect(useReader.getState().isIndexing).toBe(false);
    expect(useReader.getState().indexedPages).toBe(42);
  });

  it('keeps the previous count when none is supplied', () => {
    useReader.getState().setIndexing(false, 10);
    useReader.getState().setIndexing(true);
    expect(useReader.getState().indexedPages).toBe(10);
  });
});

describe('define (feature 60)', () => {
  it('records the term, the passage, and where it came from', () => {
    useReader.getState().define('locus', 'a term of art', 42);

    expect(useReader.getState().selection).toEqual({
      term: 'locus',
      text: 'a term of art',
      page: 42,
    });
  });

  it('replaces a previous lookup rather than stacking them', () => {
    useReader.getState().define('first', 'one', 1);
    useReader.getState().define('second', 'two', 2);

    expect(useReader.getState().selection?.term).toBe('second');
  });

  it('clears on request', () => {
    useReader.getState().define('locus', 'a term', 1);
    useReader.getState().clearSelection();

    expect(useReader.getState().selection).toBeNull();
  });

  it('drops a stale lookup when another document is opened', () => {
    useReader.getState().define('locus', 'a term', 1);

    // Otherwise the panel shows a word from the document just closed.
    useReader.getState().open(doc, new Uint8Array(), []);
    expect(useReader.getState().selection).toBeNull();
  });

  it('drops a stale lookup when the document is closed', () => {
    useReader.getState().open(doc, new Uint8Array(), []);
    useReader.getState().define('locus', 'a term', 1);

    useReader.getState().close();
    expect(useReader.getState().selection).toBeNull();
  });
});

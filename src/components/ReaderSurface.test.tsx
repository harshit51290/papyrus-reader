import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Toaster } from 'react-hot-toast';
import { ReaderSurface } from '@/components/ReaderSurface';
import { useReader } from '@/store/reader';
import { usePrefs } from '@/store/prefs';
import { useAppearance } from '@/store/appearance';
import { useSavedSelection } from '@/store/savedSelection';
import type { Document } from '@/lib/api';

/**
 * The reader toolbar's layout controls and their keyboard shortcut (6, 7, 9, 10, 84).
 *
 * Layout mode has three faces: the store's field, the toolbar that edits it, and
 * the `\` shortcut that cycles it. The store is pinned in `reader.test.ts` and
 * the rendered surfaces in `PdfViewer.test.tsx`; this file pins the middle —
 * what the toolbar *offers* in each state, because "the control is unavailable
 * here" is itself a behaviour a reader can see.
 *
 * `PdfViewer` is stubbed: it owns the document, and the layout decision it makes
 * from these same fields is pinned in its own file. What matters here is which
 * layout the toolbar hands down.
 */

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

/** What the stubbed viewer was last handed. */
let lastViewerProps: Record<string, unknown> = {};

vi.mock('@/components/PdfViewer', () => ({
  PdfViewer: (props: Record<string, unknown>) => {
    lastViewerProps = props;
    return (
      <div data-testid="pdf-viewer">
        {/* Feature 54/65. A page the tests can select from: the stubbed
            viewer hides the real one, so the fixture stands in. */}
        <div data-page-number="1">
          <div className="textLayer">
            <span>The saved passage lives here.</span>
          </div>
        </div>
      </div>
    );
  },
}));

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    isTauri: () => true,
    indexDocumentText: vi.fn(async () => 0),
    searchDocument: vi.fn(async () => []),
    listAnnotations: vi.fn(async () => []),
    allBookmarks: vi.fn(async () => []),
    listBookmarkFolders: vi.fn(async () => []),
    listBookmarks: vi.fn(async () => []),
    recordPageVisit: vi.fn(async () => {}),
    saveReadingPosition: vi.fn(async () => {}),
    setPageBookmark: vi.fn(async () => true),
  };
});

vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(async () => null) }));
vi.mock('@tauri-apps/plugin-fs', () => ({ readFile: vi.fn(async () => new Uint8Array()) }));

/**
 * Drive the store from a test.
 *
 * Wrapped in `act` because `ReaderSurface` subscribes to the whole store: a bare
 * `getState().setX()` outside it is a React state update with no render to flush,
 * and the resulting warning buries the ones that matter.
 */
function drive(fn: () => void): void {
  act(fn);
}

beforeEach(() => {
  lastViewerProps = {};
  usePrefs.setState({
    contextPanelOpen: false,
    annotationsOpen: false,
    bookmarksOpen: false,
    thumbnailsOpen: false,
    sidebarWidth: 280,
    // Feature 69. Ctrl+F flips this on; every test starts from off.
    searchPanelOpen: false,
  });
  // The theme is owned by the appearance store, so this is where a test says
  // which theme the reader is looking at.
  useAppearance.setState({
    theme: 'paper',
    // Features 36-39. Reset so tests do not leak margin/column state.
    readingMargin: 'medium',
    readingMarginCustomPx: 24,
    readingColumns: 'single',
  });
  useSavedSelection.getState().clearAll();
  useReader.setState({
    document: doc,
    source: { data: new Uint8Array([1, 2, 3]) },
    page: 1,
    pageCount: 412,
    zoom: 1,
    layout: { kind: 'page', spread: false, rtl: false },
    pagePrefs: { spread: false, rtl: false },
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

function renderToolbar() {
  return render(
    <>
      <Toaster />
      <ReaderSurface />
    </>,
  );
}

const spreadToggle = () => screen.getByRole('radio', { name: 'Two-page spread' });
const rtlToggle = () => screen.getByRole('radio', { name: 'Right-to-left spread' });
const singleRadio = () => screen.getByRole('radio', { name: 'Single page view' });
const scrollRadio = () => screen.getByRole('radio', { name: 'Continuous scroll view' });
const overviewRadio = () => screen.getByRole('radio', { name: 'Overview grid' });

/** The layout the viewer was handed on its last render. */
function handedDown() {
  return lastViewerProps.layout;
}

describe('ReaderSurface - layout toolbar', () => {
  it('marks the active strategy in the page-layout radio group', async () => {
    renderToolbar();

    expect(singleRadio()).toHaveAttribute('aria-checked', 'true');
    expect(scrollRadio()).toHaveAttribute('aria-checked', 'false');

    drive(() => useReader.getState().setStrategy('continuous'));

    await waitFor(() => {
      expect(scrollRadio()).toHaveAttribute('aria-checked', 'true');
      expect(singleRadio()).toHaveAttribute('aria-checked', 'false');
    });
  });

  it('offers the spread in single-page view and reflects it as active', async () => {
    const user = userEvent.setup();
    renderToolbar();

    expect(spreadToggle()).toHaveAttribute('aria-checked', 'false');
    await user.click(spreadToggle());

    expect(useReader.getState().layout).toEqual({
      kind: 'page',
      spread: true,
      rtl: false,
    });

    expect(spreadToggle()).toHaveAttribute('aria-checked', 'true');
  });

  it('offers the spread and the direction only on the page strategy', async () => {
    // Continuous scroll already shows one page per row, so there is no row to
    // put two pages in. The controls are withdrawn rather than rendered
    // disabled: there is no illegal combination left to explain.
    renderToolbar();
    expect(spreadToggle()).toBeInTheDocument();

    drive(() => useReader.getState().setStrategy('continuous'));

    await waitFor(() => {
      expect(screen.queryByRole('radio', { name: 'Two-page spread' })).toBeNull();
    });
    expect(screen.queryByRole('radio', { name: 'Right-to-left spread' })).toBeNull();
  });

  it('withholds the direction unless a spread is showing', async () => {
    renderToolbar();

    // Nothing to mirror without two pages side by side.
    expect(rtlToggle()).toBeDisabled();

    drive(() => useReader.getState().setSpread(true));

    await waitFor(() => expect(rtlToggle()).toBeEnabled());
  });

  it('passes the layout down to the viewer', async () => {
    renderToolbar();

    expect(handedDown()).toEqual({ kind: 'page', spread: false, rtl: false });

    drive(() => useReader.getState().setStrategy('continuous'));

    await waitFor(() => expect(handedDown()).toEqual({ kind: 'continuous' }));
  });
});

describe('ReaderSurface - entering and leaving the overview (feature 84)', () => {
  it('enters from the toolbar, and marks itself active', async () => {
    const user = userEvent.setup();
    renderToolbar();

    expect(overviewRadio()).toHaveAttribute('aria-checked', 'false');
    await user.click(overviewRadio());

    await waitFor(() => {
      expect(overviewRadio()).toHaveAttribute('aria-checked', 'true');
      expect(handedDown()).toEqual({ kind: 'overview' });
    });
  });

  it('leaves when the active radio is pressed again', async () => {
    // A toolbar radio that fires its toggle without checking would strand a
    // reader in the grid if pressing it did nothing at all.
    const user = userEvent.setup();
    renderToolbar();

    drive(() => useReader.getState().setStrategy('continuous'));
    await user.click(overviewRadio());
    expect(useReader.getState().layout).toEqual({ kind: 'overview' });

    await user.click(overviewRadio());

    await waitFor(() => {
      expect(useReader.getState().layout).toEqual({ kind: 'continuous' });
    });
  });

  it('returns to the strategy it came from, not to a default', async () => {
    // Leaving the grid must not discard how the reader was reading. Ask for a
    // spread, go to the grid, come back: the spread has to still be there.
    const user = userEvent.setup();
    renderToolbar();

    drive(() => useReader.getState().setStrategy('page'));
    drive(() => useReader.getState().setSpread(true));
    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: true, rtl: false });

    await user.click(overviewRadio());
    expect(useReader.getState().layout).toEqual({ kind: 'overview' });

    drive(() => useReader.getState().leaveOverview());

    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: true, rtl: false });
  });

  it('withdraws the spread controls while the grid is up', async () => {
    // A spread is a claim about one row of the reading surface. The grid has no
    // row to spread, so the control has nothing to act on.
    const user = userEvent.setup();
    renderToolbar();

    drive(() => useReader.getState().setStrategy('page'));
    expect(screen.queryByRole('radio', { name: 'Two-page spread' })).not.toBeNull();

    await user.click(overviewRadio());

    await waitFor(() => {
      expect(screen.queryByRole('radio', { name: 'Two-page spread' })).toBeNull();
      expect(screen.queryByRole('radio', { name: 'Right-to-left spread' })).toBeNull();
    });
  });

  it('Escape leaves the grid without closing the book', async () => {
    // The trap this exists to avoid: Escape backs out one level, and the top
    // level is still the document. Closing a 412-page book because the reader
    // wanted out of a grid is not a shortcut.
    const user = userEvent.setup();
    renderToolbar();

    drive(() => useReader.getState().setStrategy('overview'));

    await user.keyboard('{Escape}');

    await waitFor(() => {
      expect(useReader.getState().layout.kind).not.toBe('overview');
    });
    expect(useReader.getState().document).not.toBeNull();
    expect(lastViewerProps.source).toBeDefined();
  });

  it('backslash is a way out, never a way in', async () => {
    // A reader turning pages with one hand should not be teleported into a grid
    // by a stray backslash, so the chord leaves and never enters.
    const user = userEvent.setup();
    renderToolbar();

    drive(() => useReader.getState().setStrategy('overview'));
    await user.keyboard('\\');

    await waitFor(() => {
      expect(useReader.getState().layout.kind).not.toBe('overview');
    });

    drive(() => useReader.getState().setStrategy('continuous'));
    await user.keyboard('\\');

    expect(useReader.getState().layout.kind).not.toBe('overview');
  });
});

describe('ReaderSurface - backslash cycles the layout (features 6, 7, 9)', () => {
  it('turns a spread on from a single page, and off again', async () => {
    const user = userEvent.setup();
    renderToolbar();

    await user.keyboard('\\');
    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: true, rtl: false });

    await user.keyboard('\\');
    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: false, rtl: false });
  });

  it('keeps the direction while it toggles the spread', async () => {
    const user = userEvent.setup();
    renderToolbar();

    drive(() => useReader.getState().setSpread(true));
    drive(() => useReader.getState().setRtl(true));

    await user.keyboard('\\');

    // Turning the spread off is not a request to forget the reading direction.
    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: false, rtl: true });
  });

  it('leaves continuous scroll for a plain single page', async () => {
    const user = userEvent.setup();
    renderToolbar();

    drive(() => useReader.getState().setStrategy('continuous'));
    await user.keyboard('\\');

    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: false, rtl: false });
  });

  it('shows the spread it lands on', async () => {
    const user = userEvent.setup();
    renderToolbar();

    drive(() => useReader.getState().setSpread(true));
    await user.keyboard('\\');

    // The toolbar has to agree with the store on the same turn, or the reader
    // sees a spread they did not ask for.
    await waitFor(() => expect(spreadToggle()).toHaveAttribute('aria-checked', 'false'));
  });

  it('is ignored while the reader is typing in a field', async () => {
    const user = userEvent.setup();
    drive(() => usePrefs.setState({ searchPanelOpen: true }));
    renderToolbar();

    const search = screen.getByLabelText('Search this document');
    await user.click(search);
    await user.keyboard('\\');

    // A backslash is an ordinary character inside a search box.
    expect(useReader.getState().layout).toEqual({ kind: 'page', spread: false, rtl: false });
    expect((search as HTMLInputElement).value).toBe('\\');
  });
});

describe('ReaderSurface - margins (feature 36)', () => {
  const wideRadio = () => screen.getByRole('radio', { name: 'Margins: Wide' });
  const mediumRadio = () => screen.getByRole('radio', { name: 'Margins: Medium' });
  const customRadio = () => screen.getByRole('radio', { name: 'Margins: Custom' });

  it('defaults to the medium seam', () => {
    renderToolbar();
    expect(mediumRadio()).toHaveAttribute('aria-checked', 'true');
    expect(useAppearance.getState().readingMargin).toBe('medium');
  });

  it('clicking Wide switches the choice, the page gap, and the padding', async () => {
    const user = userEvent.setup();
    const { container } = renderToolbar();

    await user.click(wideRadio());

    expect(useAppearance.getState().readingMargin).toBe('wide');
    // The scroll view is told about the gap...
    expect(lastViewerProps.pageGapPx).toBe(28);
    // ...and the reading column gets its padding.
    const surface = container.querySelector('.reader-dim-surface') as HTMLElement;
    expect(surface.style.padding).toBe('32px');
  });

  it('custom margins drive the custom pixel field, clamped to range', async () => {
    const user = userEvent.setup();
    const { container } = renderToolbar();

    await user.click(customRadio());

    const field = screen.getByLabelText('Custom margin in pixels');
    fireEvent.change(field, { target: { value: '9999' } });

    expect(useAppearance.getState().readingMarginCustomPx).toBe(160);
    expect(lastViewerProps.pageGapPx).toBe(160);
    const surface = container.querySelector('.reader-dim-surface') as HTMLElement;
    expect(surface.style.padding).toBe('160px');
  });
});

describe('ReaderSurface - column mode (features 37, 38, 39)', () => {
  const singleRadio = () => screen.getByRole('radio', { name: 'Single column' });
  const twoRadio = () => screen.getByRole('radio', { name: 'Two columns' });
  const threeRadio = () => screen.getByRole('radio', { name: 'Three columns' });

  it('defaults to a single column', () => {
    renderToolbar();
    expect(singleRadio()).toHaveAttribute('aria-checked', 'true');
    expect(useAppearance.getState().readingColumns).toBe('single');
  });

  it('switches between single and two columns', async () => {
    const user = userEvent.setup();
    const { container } = renderToolbar();

    await user.click(twoRadio());
    expect(useAppearance.getState().readingColumns).toBe('two');
    expect(container.querySelector('.reader-dim-surface[data-reading-columns="two"]')).toBeTruthy();

    await user.click(singleRadio());
    expect(useAppearance.getState().readingColumns).toBe('single');
  });

  it('renders three columns disabled and inert (needs reflow, feature 40)', async () => {
    const user = userEvent.setup();
    renderToolbar();

    expect(threeRadio()).toBeDisabled();
    await user.click(threeRadio());
    expect(useAppearance.getState().readingColumns).toBe('single');
  });
});

describe('ReaderSurface - Ctrl+A selects the page (feature 54)', () => {
  it('selects the text on the current page', () => {
    renderToolbar();
    window.getSelection()?.removeAllRanges();

    fireEvent.keyDown(window, { key: 'a', ctrlKey: true });

    expect(window.getSelection()?.toString()).toContain('The saved passage lives here.');
  });

  it('is not stolen when the reader is typing in the search box', () => {
    drive(() => usePrefs.setState({ searchPanelOpen: true }));
    renderToolbar();
    window.getSelection()?.removeAllRanges();

    const search = screen.getByLabelText('Search this document');
    fireEvent.keyDown(search, { key: 'a', ctrlKey: true });

    expect(window.getSelection()?.toString() ?? '').not.toContain('The saved passage lives here.');
  });
});

describe('ReaderSurface - Ctrl+F opens the find panel (feature 69)', () => {
  it('opens the search panel and focuses the find field', async () => {
    renderToolbar();

    expect(usePrefs.getState().searchPanelOpen).toBe(false);

    fireEvent.keyDown(window, { key: 'f', ctrlKey: true });

    expect(usePrefs.getState().searchPanelOpen).toBe(true);
    await waitFor(() => expect(document.getElementById('reader-search')).toHaveFocus());
  });

  it('works with the platform modifier too', () => {
    renderToolbar();

    fireEvent.keyDown(window, { key: 'f', metaKey: true });

    expect(usePrefs.getState().searchPanelOpen).toBe(true);
  });
});

describe('ReaderSurface - calm chrome: search and interface on request', () => {
  it('keeps the search row hidden until the toggle opens it', () => {
    renderToolbar();
    expect(screen.queryByLabelText('Search this document')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Search in document' }));

    expect(usePrefs.getState().searchPanelOpen).toBe(true);
    expect(screen.getByLabelText('Search this document')).toBeTruthy();
  });

  it('hides the interface into zen chrome and brings it back', () => {
    drive(() => usePrefs.setState({ chromeMode: 'normal' }));
    renderToolbar();

    fireEvent.click(screen.getByRole('button', { name: 'Hide interface and focus on reading' }));
    expect(usePrefs.getState().chromeMode).toBe('zen');

    fireEvent.click(screen.getByRole('button', { name: 'Show interface' }));
    expect(usePrefs.getState().chromeMode).toBe('normal');
  });
});

describe('ReaderSurface - page count comes from the loaded document', () => {
  it('corrects the store when the viewer reports the real page count', () => {
    renderToolbar();
    expect(useReader.getState().pageCount).toBe(412);

    const onLoaded = lastViewerProps.onLoaded as (count: number) => void;
    expect(typeof onLoaded).toBe('function');
    act(() => onLoaded(208));

    expect(useReader.getState().pageCount).toBe(208);
  });
});

describe('ReaderSurface - one tool panel beside the page', () => {
  const outline = [
    { title: 'Chapter 1', page_number: 2, level: 0 },
    { title: 'Chapter 2', page_number: 9, level: 0 },
  ];

  it('shows the outline when no other tool panel is open', () => {
    drive(() => useReader.setState({ outline }));
    renderToolbar();

    expect(screen.getByLabelText('Table of contents')).toBeTruthy();
  });

  it('hides the outline while the search panel is open', () => {
    drive(() => useReader.setState({ outline }));
    drive(() => usePrefs.setState({ searchPanelOpen: true }));
    renderToolbar();

    // Two panels side by side squeezed the page into a narrow strip. The
    // outline gives way to whichever tool the reader opened.
    expect(screen.queryByLabelText('Table of contents')).toBeNull();
  });
});

describe('ReaderSurface - saved selection (feature 65)', () => {
  it('remembers the passage the reader selected, per document', async () => {
    renderToolbar();

    // Select the fixture passage inside the text layer.
    const span = document.querySelector('.textLayer span')!;
    const range = window.document.createRange();
    range.selectNodeContents(span);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    fireEvent(window.document, new Event('selectionchange'));

    await waitFor(() => {
      const saved = useSavedSelection.getState().byDocument['d1'];
      expect(saved?.text).toContain('The saved passage lives here.');
      expect(saved?.page).toBe(1);
    });
  });

  it('re-places a seeded saved selection once the page exists', async () => {
    useSavedSelection
      .getState()
      .save({ documentId: 'd1', page: 1, text: 'The saved passage' }, 1234);

    renderToolbar();

    await waitFor(() => {
      expect(window.getSelection()?.toString()).toBe('The saved passage');
    });
  });
});

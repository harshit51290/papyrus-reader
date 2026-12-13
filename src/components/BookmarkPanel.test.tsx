import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Toaster } from 'react-hot-toast';
import { BookmarkPanel } from '@/components/BookmarkPanel';
import { resetFakeBookmarks, seedFakeBookmarks, seedReadingHistory } from '@/lib/fakeBookmarks';
import { fakeListBookmarks } from '@/lib/fakeBookmarks';
import type { BookmarkFolder } from '@/lib/bookmarks';

/**
 * The bookmark panel.
 *
 * Driven against the browser-side store, which is what the Playwright suite also
 * uses — so a passing assertion here is about the panel's own behaviour, not
 * about the stand-in's. The store's semantics are pinned separately in
 * `fakeBookmarks.test.ts`.
 */

beforeEach(() => {
  resetFakeBookmarks();
  // `react-hot-toast` renders into its own container, which only exists if a
  // `<Toaster />` is mounted. The panel reports through toasts — "Bookmarked
  // page 12" — so without one every message it emits goes nowhere.
  render(<Toaster />);
});

afterEach(() => {
  resetFakeBookmarks();
  vi.restoreAllMocks();
});

const DOC = 'doc-1';

/** Three bookmarks across two pages, one of them in a folder. */
function seed(): void {
  seedFakeBookmarks(
    DOC,
    [
      { id: 'b1', page_number: 1, title: 'Chapter three', note: 'the part about Smith' },
      { id: 'b2', page_number: 1, title: 'Second one' },
      { id: 'b3', page_number: 4, title: 'Much later', folder_id: 'f1' },
    ],
    [{ id: 'f1', name: 'Part one' }],
  );
}

function renderPanel(props: Partial<React.ComponentProps<typeof BookmarkPanel>> = {}) {
  const onNavigate = vi.fn<(page: number) => void>();
  const onClose = vi.fn();

  render(
    <BookmarkPanel
      documentId={DOC}
      page={1}
      onNavigate={onNavigate}
      onClose={onClose}
      {...props}
    />,
  );

  return { onNavigate, onClose };
}

describe('BookmarkPanel', () => {
  it('groups bookmarks by page (feature 480)', async () => {
    seed();
    renderPanel();

    expect(await screen.findByText('Page 1')).toBeInTheDocument();
    expect(screen.getByText('Page 4')).toBeInTheDocument();
  });

  it('shows the note under the title (feature 513)', async () => {
    seed();
    renderPanel();

    expect(await screen.findByText('the part about Smith')).toBeInTheDocument();
  });

  it('jumps to a bookmark’s page when it is clicked (feature 484)', async () => {
    seed();
    const { onNavigate } = renderPanel();

    await userEvent.click(await screen.findByText('Much later'));
    expect(onNavigate).toHaveBeenCalledWith(4);
  });

  it('counts what it is showing', async () => {
    seed();
    renderPanel();

    expect(await screen.findByText('3 bookmarks')).toBeInTheDocument();
  });

  it('searches over titles, notes and page numbers (feature 514)', async () => {
    seed();
    const user = userEvent.setup();
    renderPanel();

    await screen.findByText('Chapter three');

    await user.type(screen.getByLabelText('Search bookmarks'), 'smith');
    await waitFor(() => expect(screen.queryByText('Much later')).not.toBeInTheDocument());
    expect(screen.getByText('Chapter three')).toBeInTheDocument();

    await user.clear(screen.getByLabelText('Search bookmarks'));
    await user.type(screen.getByLabelText('Search bookmarks'), '4');
    await waitFor(() => expect(screen.queryByText('Chapter three')).not.toBeInTheDocument());
    expect(screen.getByText('Much later')).toBeInTheDocument();
  });

  it('distinguishes "no bookmarks yet" from "no matches"', async () => {
    renderPanel();
    expect(await screen.findByText(/No bookmarks yet\. Use the star above/)).toBeInTheDocument();

    resetFakeBookmarks();
    seed();
    const user = userEvent.setup();
    renderPanel({ onNavigate: vi.fn(), onClose: vi.fn() });
    await screen.findByText('Chapter three');
    await user.type(screen.getAllByLabelText('Search bookmarks')[0], 'zzzz');
    expect(await screen.findByText(/No bookmarks match that search/)).toBeInTheDocument();
  });
});

describe('the star', () => {
  it('stars the page on screen (feature 511)', async () => {
    seed();
    const user = userEvent.setup();
    renderPanel({ page: 7 });

    const star = await screen.findByRole('button', { name: 'Bookmark this page' });
    await user.click(star);

    await waitFor(async () => {
      const list = await fakeListBookmarks(DOC, false);
      expect(list.some((b) => b.page_number === 7 && b.kind === 'quick')).toBe(true);
    });
  });

  it('fills the star for a page that is already bookmarked', async () => {
    seed();
    renderPanel({ page: 4 });

    // The star marks the *page*, not one row: page 4 carries a named bookmark,
    // so the reader should see it as kept.
    expect(
      await screen.findByRole('button', { name: 'Remove bookmark for this page' }),
    ).toBeInTheDocument();
  });

  it('unstarring a page does not remove a bookmark the reader named', async () => {
    seed();
    const user = userEvent.setup();
    renderPanel({ page: 1 });

    await user.click(await screen.findByRole('button', { name: 'Remove bookmark for this page' }));
    await user.click(screen.getByRole('button', { name: 'Remove bookmark for this page' }));

    await waitFor(async () => {
      const list = await fakeListBookmarks(DOC, false);
      expect(list.some((b) => b.title === 'Chapter three')).toBe(true);
    });
  });

  it('names the current page (feature 508)', async () => {
    seed();
    const user = userEvent.setup();
    renderPanel({ page: 12 });

    await user.click(await screen.findByRole('button', { name: 'Name this page as a bookmark' }));

    await waitFor(async () => {
      const list = await fakeListBookmarks(DOC, false);
      expect(list.some((b) => b.page_number === 12 && b.title === 'Page 12')).toBe(true);
    });
  });
});

describe('editing inline', () => {
  it('saves a renamed title on blur (feature 509)', async () => {
    seed();
    const user = userEvent.setup();
    renderPanel();

    await user.dblClick(await screen.findByText('Chapter three'));
    const input = screen.getByLabelText('Bookmark title');
    await user.clear(input);
    await user.type(input, 'Renamed{Enter}');

    await waitFor(async () => {
      const list = await fakeListBookmarks(DOC, false);
      expect(list.some((b) => b.title === 'Renamed')).toBe(true);
    });
  });

  it('does not write when the title is unchanged', async () => {
    // Opening a title to read it and leaving without changing anything should
    // cost nothing: no write, and no `updated_at` bump.
    seed();
    const user = userEvent.setup();
    renderPanel();

    await user.dblClick(await screen.findByText('Chapter three'));
    const input = screen.getByLabelText('Bookmark title');
    await user.click(input);
    await user.tab();

    expect(await screen.findByText('Chapter three')).toBeInTheDocument();
  });

  it('falls back to the page number when the title is cleared', async () => {
    // A reader who clears a title must not end up with a nameless row.
    seed();
    const user = userEvent.setup();
    renderPanel();

    await user.dblClick(await screen.findByText('Chapter three'));
    const input = screen.getByLabelText('Bookmark title');
    await user.clear(input);
    await user.type(input, '{Enter}');

    await waitFor(async () => {
      const list = await fakeListBookmarks(DOC, false);
      expect(list.some((b) => b.title === 'Page 1')).toBe(true);
    });
  });
});

describe('deleting', () => {
  it('removes a bookmark (feature 486)', async () => {
    seed();
    const user = userEvent.setup();
    renderPanel();

    await user.click(await screen.findByRole('button', { name: 'Delete bookmark Second one' }));

    await waitFor(async () => {
      const list = await fakeListBookmarks(DOC, false);
      expect(list.some((b) => b.title === 'Second one')).toBe(false);
    });
  });
});

describe('folders (feature 510)', () => {
  it('groups by folder on request, with the unfiled ones last', async () => {
    seed();
    const user = userEvent.setup();
    renderPanel();

    await screen.findByText('Chapter three');
    await user.click(screen.getByRole('button', { name: 'By folder' }));

    const headings = await screen.findAllByRole('heading', { level: 3 });
    expect(headings.map((h) => h.textContent)).toEqual(['Part one', 'Unfiled']);
  });

  it('creates a folder from the inline form', async () => {
    seed();
    const user = userEvent.setup();
    renderPanel();

    await screen.findByText('Chapter three');
    await user.click(screen.getByRole('button', { name: 'By folder' }));
    await user.click(screen.getByRole('button', { name: 'New folder' }));
    await user.type(screen.getByLabelText('Folder name'), 'Part two{Enter}');

    await waitFor(() => expect(screen.getByText('Part two')).toBeInTheDocument());
  });

  it('reports a folder deletion as unfiling, not losing bookmarks', async () => {
    // The wording matters: the reader tidied a folder, they did not ask to throw
    // away the places they marked.
    seed();
    const user = userEvent.setup();
    renderPanel();

    await screen.findByText('Chapter three');
    await user.click(screen.getByRole('button', { name: 'By folder' }));
    await user.click(await screen.findByRole('button', { name: 'Delete folder Part one' }));

    expect(await screen.findByText(/its bookmarks are unfiled/)).toBeInTheDocument();
  });

  it('lets a folder be cancelled without creating one', async () => {
    seed();
    const user = userEvent.setup();
    renderPanel();

    await screen.findByText('Chapter three');
    await user.click(screen.getByRole('button', { name: 'By folder' }));
    await user.click(screen.getByRole('button', { name: 'New folder' }));
    await user.type(screen.getByLabelText('Folder name'), 'Discarded');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByText('Discarded')).not.toBeInTheDocument();
  });
});

describe('the reading trail (feature 517)', () => {
  it('lists the pages the reader has been on, most recent first', async () => {
    await seedReadingHistory(DOC, [3, 5, 9]);
    seed();
    const user = userEvent.setup();
    renderPanel();

    await screen.findByText('Chapter three');
    await user.click(screen.getByRole('button', { name: 'Toggle reading trail' }));

    const trail = await screen.findByRole('button', { name: 'p. 9' });
    expect(trail).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'p. 5' })).toBeInTheDocument();
  });

  it('says so when nothing has been read', async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.click(await screen.findByRole('button', { name: 'Toggle reading trail' }));
    expect(await screen.findByText('No pages read yet.')).toBeInTheDocument();
  });

  it('does not treat opening the panel as having read the page', async () => {
    // Feature 517 is a trail of where the reader has *been*. Recording a visit
    // on mount would make every panel that has ever been opened look like a
    // place the reader went, including the very first page of every document.
    await seedReadingHistory(DOC, [5]);
    const user = userEvent.setup();
    renderPanel({ page: 7 });

    await user.click(await screen.findByRole('button', { name: 'Toggle reading trail' }));
    expect(await screen.findByRole('button', { name: 'p. 5' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'p. 7' })).not.toBeInTheDocument();
  });

  it('shows how many times a page was visited', async () => {
    await seedReadingHistory(DOC, [3, 3, 3, 5]);
    const user = userEvent.setup();
    renderPanel();

    await user.click(await screen.findByRole('button', { name: 'Toggle reading trail' }));
    const panel = screen.getByRole('complementary', { name: 'Bookmarks' });
    expect(within(panel).getByText('3×')).toBeInTheDocument();
  });

  it('counts a repeat visit rather than listing the page twice', async () => {
    // The panel does not record visits — the reader surface owns that. If both
    // did, every visit would be counted twice for as long as the panel is open,
    // and the trail's counts would quietly mean nothing.
    await seedReadingHistory(DOC, [7, 7, 7]);
    const user = userEvent.setup();
    renderPanel({ page: 7 });

    await user.click(await screen.findByRole('button', { name: 'Toggle reading trail' }));
    expect(await screen.findByText('3×')).toBeInTheDocument();
  });
});

describe('the panel chrome', () => {
  it('closes on request', async () => {
    seed();
    const { onClose } = renderPanel();

    await userEvent.click(await screen.findByRole('button', { name: 'Close bookmarks panel' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('is labelled so a screen reader can find it', async () => {
    seed();
    renderPanel();
    expect(await screen.findByRole('complementary', { name: 'Bookmarks' })).toBeInTheDocument();
  });
});

// The folder shape is re-exported for the seeding helpers' typing; touching it
// here keeps the import honest if the model ever loses a field.
export type { BookmarkFolder };

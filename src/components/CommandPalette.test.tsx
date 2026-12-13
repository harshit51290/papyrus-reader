import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CommandPalette } from '@/components/CommandPalette';
import { usePalette } from '@/store/palette';
import { useReader } from '@/store/reader';
import { resetFakeAnnotations, seedFakeAnnotations } from '@/lib/fakeAnnotations';
import { resetFakeBookmarks, seedFakeBookmarks } from '@/lib/fakeBookmarks';
import type { Document } from '@/lib/api';

/**
 * The palette panel.
 *
 * Driven against the real palette store, the real reader store and the real
 * browser-side command stand-ins. Only the IPC-shaped seams are stood in for:
 * `list_annotations` and `list_bookmarks` resolve through `@/lib/api`'s
 * browser fallbacks, seeded here exactly as `AnnotationPanel.test.tsx` seeds
 * them. Nothing is mocked that could be run, so a passing assertion is about
 * the palette's own behaviour — what it lists, which row is selected, and which
 * page the reader ends up on.
 *
 * What this cannot check: the overlay's position and size. jsdom has no layout
 * and no font metrics, so anything about where the dialog sits on screen has no
 * observable value here and belongs to the Playwright surface.
 */

const DOC = 'doc-1';

const readerDoc: Document = {
  id: DOC,
  title: 'Sapiens',
  author: 'Yuval Noah Harari',
  path: '/sapiens.pdf',
  hash: 'h1',
  pages: 100,
  file_size: 2048,
  cover_path: null,
  created_at: '',
  updated_at: '',
  last_read_at: null,
  progress: 0,
  current_page: 5,
  rating: 0,
  read_status: 'reading',
  favorite: false,
  subject: '',
  keywords: '',
  creator: '',
  producer: '',
};

/** Puts the reader on a known page in a known document. */
function openDocument(page: number, pageCount = 100): void {
  useReader.setState({ document: readerDoc, page, pageCount });
}

function seed(): void {
  seedFakeAnnotations(DOC, [
    { id: 'a1', page_number: 12, selected_text: 'the quiet hour before dawn' },
    { id: 'a2', page_number: 40, selected_text: 'a later passage entirely' },
  ]);
  seedFakeBookmarks(DOC, [
    { id: 'b1', page_number: 30, title: 'Chapter three' },
    { id: 'b2', page_number: 88, title: 'The appendix' },
  ]);
}

/** Opens the palette and lets the document's marks arrive. */
async function open(): Promise<void> {
  await act(async () => {
    await usePalette.getState().show();
  });
}

async function renderPalette(): Promise<void> {
  render(<CommandPalette />);
  await open();
}

/**
 * The rows currently listed, in order, as their labels.
 *
 * Read off the rendered list rather than off the store: the list is what the
 * reader sees, and a test that read the store would pass even if the panel
 * rendered nothing at all.
 */
function rowLabels(): string[] {
  return screen
    .queryAllByRole('option')
    .map((row) => row.textContent?.trim() ?? '')
    .filter((text) => text.length > 0);
}

/** The label of the row the palette says is selected. */
function selectedLabel(): string | undefined {
  return screen
    .queryAllByRole('option')
    .find((row) => row.getAttribute('aria-selected') === 'true')
    ?.textContent?.trim();
}

function field(): HTMLElement {
  return screen.getByRole('combobox', { name: 'Search commands' });
}

beforeEach(() => {
  usePalette.setState({
    open: false,
    query: '',
    commands: [],
    results: { kind: 'empty', query: '' },
    selected: 0,
    recents: [],
    context: null,
    loading: false,
  });
  openDocument(5);
  seed();
});

afterEach(() => {
  resetFakeAnnotations();
  resetFakeBookmarks();
});

describe('opening and closing', () => {
  it('shows nothing until the shortcut is pressed', () => {
    render(<CommandPalette />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens on Ctrl+K and closes on Escape', async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);

    await user.keyboard('{Control>}k{/Control}');
    expect(await screen.findByRole('dialog', { name: 'Command palette' })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('opens on Cmd+K as well, for macOS', async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);

    await user.keyboard('{Meta>}k{/Meta}');
    expect(await screen.findByRole('dialog', { name: 'Command palette' })).toBeInTheDocument();
  });

  it('ignores the letter K without a modifier', async () => {
    // Otherwise every K the reader types in a note field opens the palette.
    const user = userEvent.setup();
    render(<CommandPalette />);

    await user.keyboard('k');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes when the shortcut is pressed again', async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);

    await user.keyboard('{Control>}k{/Control}');
    await screen.findByRole('dialog', { name: 'Command palette' });

    await user.keyboard('{Control>}k{/Control}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('puts focus in the search field, and hands it back on close', async () => {
    // The keyboard path depends on both halves: without the first, typing goes
    // nowhere; without the second, the reader is left with focus on a body that
    // no longer has anything to show.
    const user = userEvent.setup();
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    render(<CommandPalette />);

    await user.keyboard('{Control>}k{/Control}');
    await screen.findByRole('dialog', { name: 'Command palette' });
    await waitFor(() => expect(field()).toHaveFocus());

    await user.keyboard('{Escape}');
    await waitFor(() => expect(opener).toHaveFocus());
    opener.remove();
  });

  it('keeps Tab inside the palette', async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);

    await user.keyboard('{Control>}k{/Control}');
    await screen.findByRole('dialog', { name: 'Command palette' });
    await waitFor(() => expect(field()).toHaveFocus());

    await user.tab();
    expect(screen.getByRole('button', { name: 'Close the command palette' })).toHaveFocus();

    // Past the last control the trap wraps rather than letting focus escape to
    // a reader they can no longer see the palette over.
    await user.tab();
    expect(field()).toHaveFocus();
  });
});

describe('what the palette lists (577)', () => {
  it('lists the document’s highlights and bookmarks alongside its page turns', async () => {
    await renderPalette();

    const labels = rowLabels();
    expect(labels).toContain('Previous page');
    expect(labels).toContain('Next page');
    expect(labels).toContain('the quiet hour before dawn');
    expect(labels).toContain('a later passage entirely');
    expect(labels).toContain('Chapter three');
    expect(labels).toContain('The appendix');
  });

  it('groups the rows so a long book is not one flat list', async () => {
    await renderPalette();

    const list = screen.getByRole('listbox', { name: 'Commands' });
    expect(within(list).getByText('Go to')).toBeInTheDocument();
    expect(within(list).getByText('Highlights')).toBeInTheDocument();
    expect(within(list).getByText('Bookmarks')).toBeInTheDocument();
  });

  it('filters as the reader types', async () => {
    const user = userEvent.setup();
    await renderPalette();

    await user.type(field(), 'quiet');

    await waitFor(() => expect(rowLabels()).toEqual(['the quiet hour before dawn']));
  });

  it('says nothing matched rather than showing a blank list', async () => {
    const user = userEvent.setup();
    await renderPalette();

    await user.type(field(), 'qqqq');

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('No command matches'));
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });

  it('leaves out the marks of a document that is not open', async () => {
    // The palette is document-scoped: a list still holding the last book's
    // highlights is worse than an empty one.
    useReader.setState({ document: null, page: 1, pageCount: 0 });
    await renderPalette();

    expect(rowLabels()).toHaveLength(0);
    expect(screen.getByRole('status')).toHaveTextContent('No commands yet');
  });
});

describe('go to page from the palette (579)', () => {
  it('offers the page the reader typed', async () => {
    const user = userEvent.setup();
    await renderPalette();

    await user.type(field(), '42');

    await waitFor(() => expect(rowLabels()).toEqual(['Go to page 42']));
  });

  it('jumps there on Enter', async () => {
    const user = userEvent.setup();
    await renderPalette();

    await user.type(field(), '42');
    await waitFor(() => expect(rowLabels()).toEqual(['Go to page 42']));

    await user.keyboard('{Enter}');
    await waitFor(() => expect(useReader.getState().page).toBe(42));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('refuses a page past the end of the book', async () => {
    const user = userEvent.setup();
    await renderPalette();

    await user.type(field(), '443');

    // A jump that lands nowhere looks exactly like a broken palette.
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('No command matches'));
  });
});

describe('go to a highlight (580) and a bookmark (581)', () => {
  it('jumps to the page carrying the chosen highlight', async () => {
    const user = userEvent.setup();
    await renderPalette();

    await user.type(field(), 'later passage');
    await waitFor(() => expect(rowLabels()).toEqual(['a later passage entirely']));

    await user.keyboard('{Enter}');
    await waitFor(() => expect(useReader.getState().page).toBe(40));
  });

  it('jumps to the page carrying the chosen bookmark', async () => {
    const user = userEvent.setup();
    await renderPalette();

    await user.type(field(), 'appendix');
    await waitFor(() => expect(rowLabels()).toEqual(['The appendix']));

    await user.keyboard('{Enter}');
    await waitFor(() => expect(useReader.getState().page).toBe(88));
  });

  it('jumps when a row is clicked', async () => {
    const user = userEvent.setup();
    await renderPalette();

    await user.click(screen.getByRole('option', { name: 'Chapter three' }));
    await waitFor(() => expect(useReader.getState().page).toBe(30));
  });
});

describe('keyboard operation', () => {
  it('starts on the first row and moves with the arrows', async () => {
    const user = userEvent.setup();
    await renderPalette();
    await waitFor(() => expect(field()).toHaveFocus());
    expect(selectedLabel()).toBe('Previous page');

    await user.keyboard('{ArrowDown}');
    expect(selectedLabel()).toBe('Next page');

    await user.keyboard('{ArrowUp}');
    expect(selectedLabel()).toBe('Previous page');
  });

  it('stops at the ends rather than wrapping', async () => {
    const user = userEvent.setup();
    await renderPalette();
    await waitFor(() => expect(field()).toHaveFocus());

    await user.keyboard('{ArrowUp}');
    expect(selectedLabel()).toBe('Previous page');

    for (let i = 0; i < 20; i += 1) await user.keyboard('{ArrowDown}');
    expect(selectedLabel()).toBe(rowLabels().at(-1));
  });

  it('runs the selected row on Enter, not the first one', async () => {
    // The whole value of the arrow keys is that Enter follows them; running the
    // top row regardless would make them decorative.
    const user = userEvent.setup();
    await renderPalette();
    await waitFor(() => expect(field()).toHaveFocus());

    await user.keyboard('{ArrowDown}');
    expect(selectedLabel()).toBe('Next page');
    await user.keyboard('{Enter}');

    // From page 5 of 100, "Next page" is page 6.
    await waitFor(() => expect(useReader.getState().page).toBe(6));
  });

  it('returns the selection to the top on every keystroke', async () => {
    const user = userEvent.setup();
    await renderPalette();
    await waitFor(() => expect(field()).toHaveFocus());

    await user.keyboard('{ArrowDown}{ArrowDown}');
    await user.type(field(), 'appendix');

    // Row 2 of the unfiltered list was "First page"; the reader has just typed
    // "appendix", and Enter must follow the letters rather than the position
    // they were in a moment ago.
    await waitFor(() => expect(selectedLabel()).toBe('The appendix'));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(useReader.getState().page).toBe(88));
  });

  it('does nothing on Enter when nothing is listed', async () => {
    const user = userEvent.setup();
    await renderPalette();

    await user.type(field(), 'qqqq');
    await waitFor(() => expect(screen.getByRole('status')).toBeInTheDocument());

    await user.keyboard('{Enter}');
    expect(useReader.getState().page).toBe(5);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('recent commands (578)', () => {
  it('puts a command the reader has just run at the top of the next palette', async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);
    await open();

    await user.type(field(), 'appendix');
    await waitFor(() => expect(rowLabels()).toEqual(['The appendix']));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await open();
    expect(rowLabels()[0]).toBe('The appendix');
  });

  it('does not list the same command twice after running it again', async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);
    await open();

    await user.type(field(), 'appendix');
    await waitFor(() => expect(rowLabels()).toEqual(['The appendix']));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await open();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await open();
    expect(rowLabels().filter((label) => label === 'The appendix')).toHaveLength(1);
  });
});

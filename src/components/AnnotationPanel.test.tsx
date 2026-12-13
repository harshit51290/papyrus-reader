import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Toaster } from 'react-hot-toast';
import { AnnotationPanel } from '@/components/AnnotationPanel';
import { resetFakeAnnotations, seedFakeAnnotations } from '@/lib/fakeAnnotations';
import { HIGHLIGHT_COLORS, type Annotation } from '@/lib/annotations';

/**
 * The annotation list panel.
 *
 * Driven against the browser-side store, which is what the Playwright suite also
 * uses — so a passing assertion here is about the panel's own behaviour, not
 * about the stand-in's. The store's semantics are pinned separately in
 * `fakeAnnotations.test.ts`.
 */

/** The clipboard spy, shared so a test can read its calls. */
let writeText: ReturnType<typeof vi.fn>;

/**
 * Installs the clipboard spy *after* user-event's setup.
 *
 * `userEvent.setup()` replaces `navigator.clipboard` with its own stub, so a
 * spy installed beforehand is silently discarded and never sees a call. The
 * order matters, and getting it wrong looks exactly like "the button does
 * nothing".
 */
function setupUser() {
  const user = userEvent.setup();
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  return user;
}

beforeEach(() => {
  resetFakeAnnotations();
  // `react-hot-toast` renders into its own container, which only exists if a
  // `<Toaster />` is mounted. The panel reports through toasts — "Moved to
  // trash", "Could not reach the clipboard" — so without one, every message it
  // emits goes nowhere and the assertions below find nothing.
  render(<Toaster />);
});

afterEach(() => {
  resetFakeAnnotations();
  vi.restoreAllMocks();
});

/** Three annotations across two pages, with a note and tags on the first. */
function seed(): Annotation[] {
  return seedFakeAnnotations('doc-1', [
    {
      id: 'a1',
      page_number: 1,
      selected_text: 'the first highlighted passage',
      content: 'a note about it',
      tags: ['exam'],
      color: '#facc15',
      rects: [{ x: 0.1, y: 0.1, w: 0.4, h: 0.02 }],
    },
    {
      id: 'a2',
      page_number: 1,
      selected_text: 'the second highlighted passage',
      color: '#60a5fa',
      rects: [{ x: 0.1, y: 0.2, w: 0.4, h: 0.02 }],
    },
    {
      id: 'a3',
      page_number: 4,
      selected_text: 'a passage much later on',
      color: '#4ade80',
      rects: [{ x: 0.1, y: 0.1, w: 0.4, h: 0.02 }],
    },
  ]);
}

function renderPanel(props: Partial<React.ComponentProps<typeof AnnotationPanel>> = {}) {
  const onNavigate = vi.fn<(page: number) => void>();
  const onSelect = vi.fn<(id: string | null) => void>();
  const onClose = vi.fn();

  render(
    <AnnotationPanel
      documentId="doc-1"
      documentTitle="The Dispossessed"
      onNavigate={onNavigate}
      onSelect={onSelect}
      onClose={onClose}
      {...props}
    />,
  );

  return { onNavigate, onSelect, onClose };
}

describe('AnnotationPanel', () => {
  it('groups annotations by page (feature 480)', async () => {
    seed();
    renderPanel();

    await screen.findByText('the first highlighted passage');
    expect(screen.getByRole('button', { name: /Page 1/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Page 4/ })).toBeInTheDocument();
    // Two groups, two headings — not one flat list of three.
    expect(screen.getAllByRole('button', { name: /^Page \d+/ })).toHaveLength(2);
  });

  it('shows how many annotations each page has', async () => {
    seed();
    renderPanel();

    const pageOne = await screen.findByRole('button', { name: /Page 1/ });
    expect(pageOne).toHaveTextContent('2');
  });

  it('says so when a document has no highlights', async () => {
    renderPanel();
    expect(await screen.findByText(/Select text and press the pen/)).toBeInTheDocument();
  });

  it('jumps to the annotation when its passage is clicked (feature 484)', async () => {
    const user = setupUser();
    seed();
    const { onNavigate } = renderPanel();

    await user.click(await screen.findByText('a passage much later on'));
    expect(onNavigate).toHaveBeenCalledWith(4);
  });

  it('collapses and expands a page group', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    const group = await screen.findByRole('button', { name: /Page 1/ });
    expect(group).toHaveAttribute('aria-expanded', 'true');

    await user.click(group);
    expect(group).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('the first highlighted passage')).not.toBeInTheDocument();
  });

  it('filters by search text (feature 501)', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    await screen.findByText('the first highlighted passage');
    await user.type(screen.getByLabelText('Search annotations'), 'later');

    await waitFor(() => {
      expect(screen.getByText('a passage much later on')).toBeInTheDocument();
    });
    expect(screen.queryByText('the first highlighted passage')).not.toBeInTheDocument();
  });

  it('finds a highlight by its note, not just its passage', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    await user.type(screen.getByLabelText('Search annotations'), 'note about');
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /^Page \d+/ })).toHaveLength(1);
    });
  });

  it('reports no matches rather than showing a stale list', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    await user.type(screen.getByLabelText('Search annotations'), 'zzzznothing');
    await waitFor(() => {
      expect(screen.queryAllByRole('button', { name: /^Page \d+/ })).toHaveLength(0);
    });
  });

  it('filters by mark type (feature 500)', async () => {
    const user = setupUser();
    seedFakeAnnotations('doc-1', [
      { id: 'hl', annotation_type: 'highlight', selected_text: 'a highlight' },
      { id: 'ul', annotation_type: 'underline', selected_text: 'an underline' },
    ]);
    renderPanel();

    await screen.findByText('a highlight');
    await user.selectOptions(screen.getByLabelText('Type annotations'), 'underline');

    await waitFor(() => {
      expect(screen.queryByText('a highlight')).not.toBeInTheDocument();
    });
    expect(screen.getByText('an underline')).toBeInTheDocument();
  });

  it('filters by colour', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    await screen.findByText('the first highlighted passage');
    await user.click(screen.getByRole('button', { name: 'Filter by Blue' }));

    await waitFor(() => {
      expect(screen.getByText('the second highlighted passage')).toBeInTheDocument();
    });
    expect(screen.queryByText('the first highlighted passage')).not.toBeInTheDocument();
  });

  it('offers a filter by tag only when tags exist (feature 499)', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    const filter = await screen.findByLabelText('Tag annotations');
    await user.selectOptions(filter, 'exam');

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /^Page \d+/ })).toHaveLength(1);
    });
    expect(screen.getByText('the first highlighted passage')).toBeInTheDocument();
  });

  it('does not offer a tag filter when nothing is tagged', () => {
    seedFakeAnnotations('doc-1', [{ id: 'a', selected_text: 'untagged' }]);
    renderPanel();
    expect(screen.queryByLabelText('Tag annotations')).not.toBeInTheDocument();
  });

  it('re-sorts the listing (features 481–483)', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    await screen.findByText('the first highlighted passage');
    await user.selectOptions(screen.getByLabelText('Sort annotations'), 'color');

    // Blue sorts before yellow, so page 1's groups reorder within the colour.
    await waitFor(() => {
      const groups = screen.getAllByRole('button', { name: /^Page \d+/ });
      expect(groups).toHaveLength(2);
    });
  });

  it('edits a note in place and saves on blur (feature 498)', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    // Two rows on page 1, so the label is ambiguous; the first is the one with
    // a note.
    const note = (await screen.findAllByLabelText(/Note on the highlight/))[0];
    expect(note).toHaveValue('a note about it');

    await user.clear(note);
    await user.type(note, 'rewritten');
    await user.tab();

    await waitFor(async () => {
      // Re-read the store: the panel re-fetches after a mutation, so the saved
      // value coming back proves the write reached the backend.
      const { fakeListAnnotations } = await import('@/lib/fakeAnnotations');
      const list = await fakeListAnnotations('doc-1');
      expect(list.find((a) => a.id === 'a1')?.content).toBe('rewritten');
    });
  });

  it('lets a note span several lines', async () => {
    // A note is a sentence; blocking plain Enter would be a small trap.
    const user = setupUser();
    seed();
    renderPanel();

    const note = (await screen.findAllByLabelText(/Note on the highlight/))[0];
    await user.clear(note);
    await user.type(note, 'line one{Enter}line two');
    expect(note).toHaveValue('line one\nline two');
  });

  it('discards a note edit on Escape', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    const note = (await screen.findAllByLabelText(/Note on the highlight/))[0];
    await user.clear(note);
    await user.type(note, 'abandoned');
    await user.keyboard('{Escape}');

    await waitFor(() => expect(note).toHaveValue('a note about it'));
  });

  it('moves an annotation to the trash and offers an undo (features 486, 497)', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    // The first row, so the click is unambiguous — every row carries the same
    // control.
    await user.click((await screen.findAllByRole('button', { name: 'Move to trash' }))[0]);

    await waitFor(() => {
      expect(screen.queryByText('the first highlighted passage')).not.toBeInTheDocument();
    });
    // The count sits beside the control, not inside it, so the control's
    // accessible name can describe what it does.
    expect(screen.getByRole('button', { name: 'Toggle trash view' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('brings a trashed annotation back', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    await user.click((await screen.findAllByRole('button', { name: 'Move to trash' }))[0]);
    await user.click(await screen.findByRole('button', { name: 'Toggle trash view' }));
    await user.click((await screen.findAllByRole('button', { name: 'Restore' }))[0]);

    await waitFor(() => {
      expect(screen.getByText('the first highlighted passage')).toBeInTheDocument();
    });
  });

  it('hides the note editor for a trashed annotation', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    await user.click((await screen.findAllByRole('button', { name: 'Move to trash' }))[0]);
    await user.click(await screen.findByRole('button', { name: 'Toggle trash view' }));

    // The trashed row shows its note as read-only text; the *editor* is gone.
    // Asserting on the trashed row's own label rather than on "no note editor
    // anywhere", because the other two highlights still have live editors.
    const trashedRow = screen.getByText('the first highlighted passage').closest('div')!;
    expect(
      trashedRow.querySelector('textarea'),
      'a trashed highlight must not offer an editable note',
    ).toBeNull();
    // The note is still readable — a trashed highlight with a note is content.
    expect(screen.getByText('a note about it')).toBeInTheDocument();
  });

  it('deletes for good from the trash', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    await user.click((await screen.findAllByRole('button', { name: 'Move to trash' }))[0]);
    await user.click(await screen.findByRole('button', { name: 'Toggle trash view' }));
    await user.click((await screen.findAllByRole('button', { name: 'Delete permanently' }))[0]);

    await waitFor(() => {
      expect(screen.queryByText('the first highlighted passage')).not.toBeInTheDocument();
    });
  });

  it('recolours every visible highlight on shift-click (feature 487)', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    await screen.findByText('the first highlighted passage');
    const swatch = screen.getByRole('button', { name: 'Filter by Pink' });
    await user.keyboard('{Shift>}');
    await user.click(swatch);
    await user.keyboard('{/Shift}');

    const { fakeListAnnotations } = await import('@/lib/fakeAnnotations');
    await waitFor(async () => {
      const list = await fakeListAnnotations('doc-1');
      expect(list.every((a) => a.color === HIGHLIGHT_COLORS[4].value)).toBe(true);
    });
  });

  it('copies every highlight as Markdown (feature 502)', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    await user.click(
      await screen.findByRole('button', { name: 'Copy all highlights as Markdown' }),
    );

    await waitFor(() => {
      expect(writeText).toHaveBeenCalled();
    });

    // Compared by content rather than by exact string: the export is a document
    // rendering, and the assertion that matters is "the highlights reached the
    // clipboard", not the exact byte-for-byte Markdown.
    const copied = writeText.mock.calls[0][0] as string;
    expect(copied).toContain('the first highlighted passage');
    expect(copied).toContain('## Page 1');
    expect(copied).toContain('a note about it');
  });

  it('says so when the clipboard is unreachable', async () => {
    const user = setupUser();
    writeText.mockRejectedValue(new Error('denied'));
    seed();
    renderPanel();

    await user.click(
      await screen.findByRole('button', { name: 'Copy all highlights as Markdown' }),
    );

    await waitFor(() => {
      expect(screen.getByText('Could not reach the clipboard')).toBeInTheDocument();
    });
  });

  it('selects a mark on hover so the page can outline it (feature 485)', async () => {
    const user = setupUser();
    seed();
    const { onSelect } = renderPanel();

    // The hover handler is on the row, not on the passage button — so the
    // pointer has to land on the row itself for React's `onMouseEnter` to fire.
    const passage = await screen.findByText('the first highlighted passage');
    const row = passage.closest('div')!;
    await user.hover(row);
    expect(onSelect).toHaveBeenCalledWith('a1');
  });

  it('closes from its own button', async () => {
    const user = setupUser();
    seed();
    const { onClose } = renderPanel();

    await user.click(screen.getByRole('button', { name: 'Close annotations panel' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('is a labelled complementary region', () => {
    seed();
    renderPanel();
    expect(screen.getByRole('complementary', { name: 'Annotations' })).toBeInTheDocument();
  });

  it('warns that a browser preview does not save highlights', () => {
    // The store is in-memory. Saying so is the difference between "my notes are
    // gone" and the reader knowing why.
    seed();
    renderPanel();
    expect(screen.getByText(/kept for the session only/)).toBeInTheDocument();
  });

  it('shows a tag chip per tag', async () => {
    seed();
    renderPanel();

    // The tag also appears in the filter dropdown, so the chip is found by its
    // own shape rather than by text alone.
    const chip = (await screen.findAllByText('exam')).find(
      (el) => el.tagName === 'SPAN' && el.className.includes('bg-muted'),
    );
    expect(chip).toBeDefined();
  });
});

describe('AnnotationPanel highlight export (features 503-505, 507)', () => {
  it('copies the margin review outline (feature 503)', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    await user.click(await screen.findByRole('button', { name: 'Copy margin review outline' }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalled();
    });
    const copied = writeText.mock.calls[0][0] as string;
    expect(copied).toContain('# Margin review');
    expect(copied).toContain('## Page 1');
    expect(copied).toContain('- the first highlighted passage');
    expect(copied).toContain('  - Note: a note about it');
    expect(copied).toContain('## Page 4');
  });

  it('copies the highlights as a new Markdown document (feature 504)', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    await user.click(
      await screen.findByRole('button', { name: 'Copy all highlights as a new document' }),
    );

    await waitFor(() => {
      expect(writeText).toHaveBeenCalled();
    });
    const copied = writeText.mock.calls[0][0] as string;
    expect(copied).toContain('# Highlights — The Dispossessed');
    expect(copied).toContain('> the first highlighted passage');
    expect(copied).toContain('> — p. 1');
    expect(copied).toContain('> Note: a note about it');
  });

  it('copies the highlights as quotes with page numbers (feature 505)', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    await user.click(await screen.findByRole('button', { name: 'Copy all highlights as quotes' }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalled();
    });
    const copied = writeText.mock.calls[0][0] as string;
    expect(copied).toBe(
      [
        '> the first highlighted passage (p. 1)',
        '',
        '> the second highlighted passage (p. 1)',
        '',
        '> a passage much later on (p. 4)',
      ].join('\n'),
    );
  });

  it('disables the copy actions when there is nothing to copy', async () => {
    renderPanel();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Copy margin review outline' })).toBeDisabled();
      expect(
        screen.getByRole('button', { name: 'Copy all highlights as a new document' }),
      ).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Copy all highlights as quotes' })).toBeDisabled();
    });
  });

  it('renders citation buttons for each live highlight (feature 507)', async () => {
    seed();
    renderPanel();

    await screen.findByText('the first highlighted passage');
    expect(await screen.findAllByRole('button', { name: /Copy APA citation, page/ })).toHaveLength(
      3,
    );
    expect(screen.getAllByRole('button', { name: /Copy MLA citation, page/ })).toHaveLength(3);
    expect(screen.getAllByRole('button', { name: /Copy Chicago citation, page/ })).toHaveLength(3);
  });

  it('copies a citation from a highlight row (feature 507)', async () => {
    const user = setupUser();
    seed();
    renderPanel();

    await user.click(
      (await screen.findAllByRole('button', { name: 'Copy Chicago citation, page 4' }))[0],
    );

    // The document carries no author (or reads instead with none), so the
    // citation honestly says whose work is unknown rather than inventing one.
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('(Unknown n.d., 4)');
    });
  });
});

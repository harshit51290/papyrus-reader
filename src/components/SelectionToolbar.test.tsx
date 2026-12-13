import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SelectionToolbar } from '@/components/SelectionToolbar';
import { PAGE_ATTRIBUTE } from '@/lib/selection';

/**
 * The toolbar only exists while something is selected, and what it does depends
 * on the browser's own selection — so every test drives a real DOM selection
 * and asserts on the observable result (clipboard contents, callbacks, DOM).
 */

const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
});

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = '';
});

/** Puts real text on a real page and selects all of it. */
function selectOnPage(pageNumber: number, text: string) {
  const host = document.createElement('div');
  host.setAttribute(PAGE_ATTRIBUTE, String(pageNumber));
  host.innerHTML = `<span>${text}</span>`;
  document.body.append(host);

  const range = document.createRange();
  range.selectNodeContents(host);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return host;
}

/** Renders and waits for the toolbar to appear. */
async function renderWithSelection(
  props: Partial<React.ComponentProps<typeof SelectionToolbar>> = {},
) {
  const onDefine = vi.fn<(term: string, text: string, page: number) => void>();
  const onNotify = vi.fn<(message: string) => void>();
  render(
    <SelectionToolbar
      documentTitle="The Dispossessed"
      onDefine={onDefine}
      onNotify={onNotify}
      {...props}
    />,
  );
  await screen.findByRole('toolbar', { name: 'Selection actions' });
  return { onDefine, onNotify };
}

describe('SelectionToolbar', () => {
  it('stays hidden until something is selected', () => {
    render(<SelectionToolbar documentTitle="T" onDefine={vi.fn()} />);
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument();
  });

  it('appears over a selection inside a page', async () => {
    selectOnPage(4, 'the quick brown fox');
    await renderWithSelection();

    expect(screen.getByRole('toolbar', { name: 'Selection actions' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy selection' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Define selected word' })).toBeInTheDocument();
  });

  it('ignores a selection made outside a page', async () => {
    // Render first so the listener is attached, then select elsewhere.
    const onDefine = vi.fn();
    render(<SelectionToolbar documentTitle="T" onDefine={onDefine} />);

    const loose = document.createElement('div');
    loose.textContent = 'not a page';
    document.body.append(loose);
    const range = document.createRange();
    range.selectNodeContents(loose);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument();
  });

  it('hides again when the selection is collapsed', async () => {
    selectOnPage(2, 'text');
    await renderWithSelection();
    expect(screen.getByRole('toolbar')).toBeInTheDocument();

    window.getSelection()?.removeAllRanges();
    document.dispatchEvent(new Event('selectionchange'));

    await waitFor(() => expect(screen.queryByRole('toolbar')).not.toBeInTheDocument());
  });

  it('copies the plain selection (55)', async () => {
    selectOnPage(6, 'the quiet hour');
    const { onNotify } = await renderWithSelection();

    await userEvent.click(screen.getByRole('button', { name: 'Copy selection' }));

    expect(writeText).toHaveBeenCalledWith('the quiet hour');
    expect(onNotify).toHaveBeenCalledWith('Selection copied');
  });

  it('copies a quoted passage with its citation (56)', async () => {
    selectOnPage(12, 'the quiet hour');
    await renderWithSelection();

    await userEvent.click(screen.getByRole('button', { name: 'Copy with citation' }));

    expect(writeText).toHaveBeenCalledWith('"the quiet hour"\n— The Dispossessed, p. 12');
  });

  it('reports a clipboard failure instead of failing silently', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    selectOnPage(6, 'text');
    const { onNotify } = await renderWithSelection();

    await userEvent.click(screen.getByRole('button', { name: 'Copy selection' }));

    await waitFor(() => {
      expect(onNotify).toHaveBeenCalledWith('Could not reach the clipboard');
    });
  });

  it('sends the word and its page to Define (60)', async () => {
    selectOnPage(9, 'locus');
    const { onDefine } = await renderWithSelection();

    await userEvent.click(screen.getByRole('button', { name: 'Define selected word' }));

    expect(onDefine).toHaveBeenCalledWith('locus', 'locus', 9);
  });

  it('dismisses after an action so the toolbar does not linger', async () => {
    selectOnPage(3, 'locus');
    const { onDefine } = await renderWithSelection();

    await userEvent.click(screen.getByRole('button', { name: 'Define selected word' }));

    expect(onDefine).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('toolbar')).not.toBeInTheDocument());
    // The highlight is cleared too, otherwise it reads as a stuck state.
    expect(window.getSelection()?.rangeCount).toBe(0);
  });

  it('omits Read aloud when no narrator is wired up', async () => {
    selectOnPage(1, 'text');
    await renderWithSelection();

    expect(screen.queryByRole('button', { name: 'Read selection aloud' })).not.toBeInTheDocument();
  });

  it('offers Read aloud with the whole passage when a narrator exists (59)', async () => {
    selectOnPage(8, 'a whole sentence here');
    const onListen = vi.fn();
    await renderWithSelection({ onListen });

    await userEvent.click(screen.getByRole('button', { name: 'Read selection aloud' }));

    expect(onListen).toHaveBeenCalledWith('a whole sentence here', 8);
  });

  it('anchors above the selection, and below when there is no room', async () => {
    selectOnPage(1, 'text');
    await renderWithSelection();

    const toolbar = screen.getByRole('toolbar');
    // The stubbed rect sits at top=100, so there is room above.
    expect(toolbar.style.transform).toContain('calc(-100% - 8px)');
    // Centred on the selection's midpoint.
    expect(toolbar.style.left).toBe('260px');
    expect(toolbar.style.top).toBe('100px');
  });

  it('flips below a selection at the very top of the viewport', async () => {
    const spy = vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 8,
      left: 10,
      width: 40,
      height: 12,
      right: 50,
      bottom: 20,
      x: 10,
      y: 8,
      toJSON: () => ({}),
    } as DOMRect);

    try {
      selectOnPage(1, 'text');
      await renderWithSelection();
      expect(screen.getByRole('toolbar').style.transform).toContain('8px');
    } finally {
      spy.mockRestore();
    }
  });

  it('closes on its own dismiss button', async () => {
    selectOnPage(1, 'text');
    await renderWithSelection();

    await userEvent.click(screen.getByRole('button', { name: 'Dismiss selection actions' }));

    await waitFor(() => expect(screen.queryByRole('toolbar')).not.toBeInTheDocument());
  });
});

describe('SelectionToolbar — feature 57 (copy with line breaks)', () => {
  it('copies the selection with newlines preserved', async () => {
    selectOnPage(7, 'alpha\nbeta');
    const { onNotify } = await renderWithSelection();

    await userEvent.click(screen.getByRole('button', { name: 'Copy as plain text' }));

    expect(writeText).toHaveBeenCalledWith('alpha\nbeta');
    expect(onNotify).toHaveBeenCalledWith('Plain text copied (line breaks kept)');
  });

  it('reports when the clipboard is out of reach instead of failing silently', async () => {
    writeText.mockRejectedValueOnce(new Error('denied'));
    selectOnPage(7, 'alpha\nbeta');
    const { onNotify } = await renderWithSelection();

    await userEvent.click(screen.getByRole('button', { name: 'Copy as plain text' }));

    expect(onNotify).toHaveBeenCalledWith('Could not reach the clipboard');
  });
});

describe('SelectionToolbar — feature 62 (search the web)', () => {
  it('opens a Google search for the selection in a new tab', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    try {
      selectOnPage(8, 'dark forest');
      await renderWithSelection();

      await userEvent.click(
        screen.getByRole('button', { name: 'Search the web for this selection' }),
      );

      expect(openSpy).toHaveBeenCalledWith(
        'https://www.google.com/search?q=dark%20forest',
        '_blank',
        'noopener,noreferrer',
      );
    } finally {
      openSpy.mockRestore();
    }
  });
});

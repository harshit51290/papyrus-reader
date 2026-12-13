import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RecentFiles } from '@/components/RecentFiles';
import type { RecentFile } from '@/lib/readerWindow';

/**
 * The recent list, and the drop target.
 *
 * The drop target is the part with a rule to keep: it takes a PDF and
 * refuses everything else, and when it refuses it says why.
 */

function recent(path: string, title: string, openedAt = '2026-01-01T00:00:00Z'): RecentFile {
  return { path, title, opened_at: openedAt };
}

function renderRecent(
  overrides: {
    files?: readonly RecentFile[];
    onFileDropped?: (file: File) => void;
  } = {},
) {
  const props = {
    files: overrides.files ?? [recent('/books/dune.pdf', 'Dune')],
    onOpen: vi.fn(),
    onForget: vi.fn(),
    onClear: vi.fn(),
    onFileDropped: overrides.onFileDropped ?? vi.fn(),
  };
  const view = render(<RecentFiles {...props} />);
  return { props, ...view };
}

describe('RecentFiles', () => {
  it('lists the documents the reader opened', () => {
    renderRecent({ files: [recent('/books/dune.pdf', 'Dune'), recent('/books/ubik.pdf', 'Ubik')] });

    expect(screen.getByText('Dune')).toBeInTheDocument();
    expect(screen.getByText('Ubik')).toBeInTheDocument();
  });

  it('opens a document when its row is chosen', async () => {
    const { props } = renderRecent();
    const dune = props.files[0];

    await userEvent.click(screen.getByText('Dune'));

    expect(props.onOpen).toHaveBeenCalledWith(dune);
  });

  it('forgets a document without opening it', async () => {
    const { props } = renderRecent();
    const dune = props.files[0];

    await userEvent.click(screen.getByRole('button', { name: 'Forget Dune' }));

    expect(props.onForget).toHaveBeenCalledWith(dune);
    expect(props.onOpen).not.toHaveBeenCalled();
  });

  it('says the list is empty when there is nothing in it', () => {
    renderRecent({ files: [] });

    expect(screen.getByText(/nothing yet/i)).toBeInTheDocument();
  });

  it('opens a PDF that was dropped on it', () => {
    const onFileDropped = vi.fn();
    renderRecent({ onFileDropped });

    const file = new File(['%PDF-1.7'], 'Dune.pdf', { type: 'application/pdf' });
    fireEvent.drop(screen.getByRole('region', { name: 'Recent files' }), {
      dataTransfer: { files: [file] },
    });

    expect(onFileDropped).toHaveBeenCalledWith(file);
  });

  it('refuses a file that is not a PDF, and says which file it refused', () => {
    const onFileDropped = vi.fn();
    renderRecent({ onFileDropped });

    const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    fireEvent.drop(screen.getByRole('region', { name: 'Recent files' }), {
      dataTransfer: { files: [file] },
    });

    expect(onFileDropped).not.toHaveBeenCalled();
    expect(screen.getByText(/notes\.txt/)).toBeInTheDocument();
    expect(screen.getByText(/not a PDF/)).toBeInTheDocument();
  });

  it('says so when it refuses, rather than ignoring the drop', () => {
    renderRecent();

    const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    fireEvent.drop(screen.getByRole('region', { name: 'Recent files' }), {
      dataTransfer: { files: [file] },
    });

    // The refusal is announced, not only drawn.
    const status = screen.getByRole('status');
    expect(status.textContent).toMatch(/not a PDF/);
  });

  it('accepts a PDF again after refusing something else', () => {
    const onFileDropped = vi.fn();
    renderRecent({ onFileDropped });
    const region = screen.getByRole('region', { name: 'Recent files' });

    fireEvent.drop(region, {
      dataTransfer: { files: [new File(['x'], 'notes.txt', { type: 'text/plain' })] },
    });
    expect(onFileDropped).not.toHaveBeenCalled();

    const pdf = new File(['%PDF-1.7'], 'Dune.pdf', { type: 'application/pdf' });
    fireEvent.drop(region, { dataTransfer: { files: [pdf] } });

    expect(onFileDropped).toHaveBeenCalledWith(pdf);
    expect(screen.queryByText(/not a PDF/)).not.toBeInTheDocument();
  });
});

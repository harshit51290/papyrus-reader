import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Sidebar } from '@/components/Sidebar';
import { useLibrary } from '@/store/library';
import { useReader } from '@/store/reader';
import { usePrefs } from '@/store/prefs';
import type { Document } from '@/lib/api';

const doc: Document = {
  id: 'd1',
  title: 'Dune',
  author: 'Frank Herbert',
  path: 'C:/books/dune.pdf',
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

const outline = [{ title: 'Book I', page_number: 1, level: 0 }];

const readFile = vi.fn(async () => new Uint8Array([1, 2, 3]));
const readPdfOutline = vi.fn(async () => outline);

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  readFile: (...args: unknown[]) => readFile(...(args as [])),
}));

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    isTauri: () => true,
    listDocuments: vi.fn(async () => []),
    libraryStats: vi.fn(async () => null),
    readPdfOutline: (...args: unknown[]) => readPdfOutline(...(args as [])),
  };
});

beforeEach(() => {
  readFile.mockClear();
  readPdfOutline.mockClear();
  usePrefs.setState({ sidebarWidth: 280 });
  useReader.setState({ document: null, source: null, page: 1, pageCount: 0, outline: [] });
  useLibrary.setState({
    documents: [doc],
    isLoading: false,
    isBrowserOnly: false,
    error: null,
    stats: null,
    refresh: vi.fn(async () => {}),
  });
});

describe('Sidebar document opening', () => {
  it('opens the document, its bytes, and its outline when a row is clicked', async () => {
    const user = userEvent.setup();
    render(<Sidebar />);

    await user.click(screen.getByText('Dune'));

    await waitFor(() => {
      expect(useReader.getState().document?.id).toBe('d1');
    });

    expect(readFile).toHaveBeenCalledWith('C:/books/dune.pdf');
    expect(readPdfOutline).toHaveBeenCalledWith('C:/books/dune.pdf');
    expect(useReader.getState().source?.data).toHaveLength(3);
    expect(useReader.getState().outline).toEqual(outline);
  });

  it('seeds the page count from the library row', async () => {
    const user = userEvent.setup();
    render(<Sidebar />);

    await user.click(screen.getByText('Dune'));

    await waitFor(() => expect(useReader.getState().pageCount).toBe(412));
  });

  it('surfaces a read failure instead of failing silently', async () => {
    readFile.mockRejectedValueOnce(new Error('EACCES: permission denied'));
    const user = userEvent.setup();
    render(<Sidebar />);

    await user.click(screen.getByText('Dune'));

    // A silent no-op here would leave the user clicking a dead row forever.
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/EACCES/));
    expect(useReader.getState().document).toBeNull();
  });

  it('still opens when the outline cannot be read', async () => {
    // A PDF with no outline is normal; it must not block opening.
    readPdfOutline.mockRejectedValueOnce(new Error('not a pdf'));
    const user = userEvent.setup();
    render(<Sidebar />);

    await user.click(screen.getByText('Dune'));

    await waitFor(() => expect(useReader.getState().document?.id).toBe('d1'));
    expect(useReader.getState().outline).toEqual([]);
  });
});

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import App from '@/App';
import { usePrefs } from '@/store/prefs';
import { useAppearance } from '@/store/appearance';
import { useLibrary } from '@/store/library';
import type { Document } from '@/lib/api';

// The store refreshes on mount, so the IPC layer must be mocked — otherwise the
// real (Tauri-less) commands reject and blank the list before we can assert.
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    isTauri: () => true,
    listDocuments: vi.fn(async () => mockDocuments),
    libraryStats: vi.fn(async () => mockStats),
  };
});

// The Sidebar imports the Tauri plugin bindings at module scope, so they must
// be stubbed even though no test exercises the import flow.
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  readFile: vi.fn(async () => new Uint8Array()),
}));

const mockStats = {
  total_documents: 1,
  total_pages: 443,
  total_annotations: 0,
  total_bookmarks: 0,
  total_collections: 0,
  total_tags: 0,
  documents_read: 0,
  documents_reading: 0,
  documents_unread: 1,
};

/** Mutable so a test can simulate an empty library. */
let mockDocuments: Document[] = [];

const sapiens: Document = {
  id: 'd1',
  title: 'Sapiens',
  author: 'Yuval Noah Harari',
  path: '/sapiens.pdf',
  hash: 'h1',
  pages: 443,
  file_size: 2048,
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
  mockDocuments = [sapiens];
  usePrefs.setState({ contextPanelOpen: false });
  useAppearance.setState({ theme: 'paper' });
  useLibrary.setState({ documents: [], stats: null, isLoading: false, error: null });
});

/**
 * Renders and lets the mount-time library refresh settle.
 *
 * `ReaderSurface` kicks off an async fetch in an effect, so any test that
 * asserts on library content has to await it — and wrap it in `act` so React
 * flushes the resulting state update instead of warning.
 */
async function renderApp() {
  let result: ReturnType<typeof render>;
  await act(async () => {
    result = render(<App />);
  });
  return result!;
}

describe('App shell', () => {
  it('renders the three-pane layout with the context panel closed', async () => {
    await renderApp();

    expect(screen.getByRole('complementary', { name: 'Library' })).toBeInTheDocument();
    // With no document open the main pane is the library itself, so the
    // reader is not on screen: the reader opens a book from here.
    expect(screen.getByRole('region', { name: 'Library' })).toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: 'Context panel' })).toBeNull();
  });

  it('shows the context panel when opened', async () => {
    usePrefs.setState({ contextPanelOpen: true });

    await renderApp();

    expect(screen.getByRole('complementary', { name: 'Context panel' })).toBeInTheDocument();
  });

  it('applies the active theme to the document element', async () => {
    useAppearance.setState({ theme: 'midnight' });

    await renderApp();

    expect(document.documentElement.dataset.theme).toBe('midnight');
  });

  it('loads library documents from the backend on mount', async () => {
    await renderApp();

    expect(screen.getByText('Sapiens')).toBeInTheDocument();
    expect(screen.getByText('443 pages · Yuval Noah Harari')).toBeInTheDocument();
  });

  it('renders every document in the library', async () => {
    mockDocuments = [sapiens, { ...sapiens, id: 'd2', title: 'Dune' }];

    await renderApp();

    expect(screen.getByText('Sapiens')).toBeInTheDocument();
    expect(screen.getByText('Dune')).toBeInTheDocument();
  });

  it('prompts to import when the library is empty', async () => {
    mockDocuments = [];

    await renderApp();

    expect(screen.getByText('No documents yet')).toBeInTheDocument();
    expect(screen.getByText('Import a PDF to get started.')).toBeInTheDocument();
  });

  it('supports local PDF import in the browser preview', async () => {
    useLibrary.setState({ isBrowserOnly: true });

    await renderApp();

    const button = screen.getByLabelText('Import a PDF');
    expect(button).not.toBeDisabled();
    expect(button).toHaveAttribute('title', 'Open a PDF from your device');
  });

  it('distinguishes an empty desktop library from the browser preview', async () => {
    mockDocuments = [];
    useLibrary.setState({ isBrowserOnly: false });

    const { unmount } = await renderApp();
    // An empty desktop library shows the library panel, and the browser
    // preview says so on the panel rather than in the reader's old empty
    // state.
    expect(screen.getByRole('region', { name: 'Library' })).toBeInTheDocument();
    unmount();

    useLibrary.setState({ isBrowserOnly: true });
    await renderApp();
    expect(screen.getByText('Browser preview')).toBeInTheDocument();
  });
});

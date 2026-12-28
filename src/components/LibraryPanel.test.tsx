import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LibraryPanel } from '@/components/LibraryPanel';
import { useLibrary } from '@/store/library';
import { useReader } from '@/store/reader';
import type { Document } from '@/lib/api';
import type { ExportJob, LibraryItem } from '@/lib/libraryApi';

/**
 * The library panel.
 *
 * What is pinned here is behaviour a reader can observe: the books are on
 * screen, the views show the same books, a selection produces the batch bar
 * and the batch bar acts on the selection, a filter narrows the list, and the
 * statistics, the trash and the duplicates each say what they are.
 *
 * The IPC layer is mocked — `@/lib/libraryApi` is that layer — and everything
 * else runs for real: the store, the component, the virtualisation, the
 * formatting.
 */

function document_(overrides: Partial<Document> = {}): Document {
  return {
    id: 'd1',
    title: 'Dune',
    author: 'Frank Herbert',
    path: '/dune.pdf',
    hash: 'h1',
    pages: 412,
    file_size: 2048,
    cover_path: null,
    created_at: '2026-01-01 00:00:00',
    updated_at: '2026-01-01 00:00:00',
    last_read_at: '2026-01-05 10:00:00',
    progress: 0.25,
    current_page: 100,
    rating: 4,
    read_status: 'reading',
    favorite: false,
    subject: '',
    keywords: '',
    creator: '',
    producer: '',
    ...overrides,
  };
}

function item(overrides: Partial<LibraryItem> = {}): LibraryItem {
  return {
    document: document_(),
    pinned: false,
    hidden: false,
    trashed_at: null,
    ...overrides,
  };
}

/** One export job as the mocked queue command answers with it. */
function audiobookJob(overrides: Partial<ExportJob> = {}): ExportJob {
  return {
    id: 'd1:wav',
    document_id: 'd1',
    document_title: 'Dune',
    format: 'wav',
    output_path: '/home/reader/Books/Dune.wav',
    state: 'done',
    error: null,
    created_at: '2026-02-03 14:05:00',
    ...overrides,
  };
}

/** The documents the mocked listing command answers with. */
let mockItems: LibraryItem[] = [];
/** The collections the mocked tree command answers with. */
let mockCollections: unknown[] = [];
/** The tags the mocked tag command answers with. */
let mockTags: unknown[] = [];
/** The trash the mocked trash command answers with. */
let mockTrash: LibraryItem[] = [];
/** The duplicate groups the mocked duplicate command answers with. */
let mockDuplicates: unknown[] = [];
/** The exports the mocked export-queue command answers with. */
let mockAudiobookJobs: ExportJob[] = [];

const mockStats = {
  total_documents: 2,
  total_pages: 824,
  total_annotations: 0,
  total_bookmarks: 0,
  total_collections: 1,
  total_tags: 1,
  documents_read: 0,
  documents_reading: 1,
  documents_unread: 1,
  pages_read: 412,
  minutes_listened: 90,
  streak: { current: 3, longest: 5, days: ['2026-01-01'] },
  goals: {
    daily_documents: 2,
    daily_minutes: 30,
    documents_read_today: 1,
    minutes_read_today: 10,
  },
  days: [{ date: '2026-01-01', documents_read: 1, minutes_listened: 10 }],
};

const libraryBatchDelete = vi.fn(async () => 1);
const libraryBatchTag = vi.fn(async () => 1);
const libraryBatchMove = vi.fn(async () => 1);
const libraryRestoreDocument = vi.fn(async () => item());
const libraryPurgeDocument = vi.fn(async () => undefined);
const libraryMergeDuplicates = vi.fn(async () => undefined);
const librarySetFavorite = vi.fn(async () => item());
const libraryListFiltered = vi.fn(async () => mockItems);
const libraryExportQueue_ = vi.fn(async () => mockAudiobookJobs);

vi.mock('@/lib/libraryApi', () => ({
  libraryListCollections: vi.fn(async () => mockCollections),
  libraryListTags: vi.fn(async () => mockTags),
  libraryListTrash: vi.fn(async () => mockTrash),
  libraryListFiltered: (...args: unknown[]) => libraryListFiltered(...(args as [])),
  libraryExportQueue: (...args: unknown[]) => libraryExportQueue_(...(args as [])),
  libraryExtendedStats: vi.fn(async () => mockStats),
  libraryReadingGoals: vi.fn(async () => mockStats.goals),
  libraryReadingStreak: vi.fn(async () => mockStats.streak),
  libraryStorageUsage: vi.fn(async () => ({
    total_bytes: 4096,
    document_count: 2,
    documents: [],
  })),
  libraryFindDuplicates: vi.fn(async () => mockDuplicates),
  librarySetFavorite: (...args: unknown[]) => librarySetFavorite(...(args as [])),
  libraryPinDocument: vi.fn(async () => item()),
  libraryHideDocument: vi.fn(async () => item()),
  librarySetRating: vi.fn(async () => item()),
  librarySetReadStatus: vi.fn(async () => item()),
  libraryTrashDocument: vi.fn(async () => item()),
  libraryRestoreDocument: (...args: unknown[]) => libraryRestoreDocument(...(args as [])),
  libraryPurgeDocument: (...args: unknown[]) => libraryPurgeDocument(...(args as [])),
  libraryCreateCollection: vi.fn(async () => ({})),
  libraryCreateTag: vi.fn(async () => ({})),
  libraryRenameCollection: vi.fn(async () => ({})),
  libraryRenameTag: vi.fn(async () => ({})),
  libraryDeleteCollection: vi.fn(async () => undefined),
  libraryDeleteTag: vi.fn(async () => undefined),
  libraryBatchTag: (...args: unknown[]) => libraryBatchTag(...(args as [])),
  libraryBatchDelete: (...args: unknown[]) => libraryBatchDelete(...(args as [])),
  libraryBatchMove: (...args: unknown[]) => libraryBatchMove(...(args as [])),
  libraryMergeDuplicates: (...args: unknown[]) => libraryMergeDuplicates(...(args as [])),
  librarySetReadingGoal: vi.fn(async () => mockStats.goals),
}));

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return { ...actual, readPdfOutline: vi.fn(async () => []) };
});

vi.mock('@tauri-apps/plugin-fs', () => ({
  readFile: vi.fn(async () => new Uint8Array([1, 2, 3])),
}));

beforeEach(() => {
  mockItems = [
    item(),
    item({
      document: document_({ id: 'd2', title: 'Neuromancer', author: 'William Gibson' }),
    }),
  ];
  mockCollections = [
    {
      collection: {
        id: 'c1',
        name: 'Shelf',
        description: '',
        color: '#6366f1',
        icon: 'folder',
        parent_id: null,
        sort_order: 0,
        created_at: '',
        updated_at: '',
        document_count: 2,
      },
      children: [],
    },
  ];
  mockTags = [{ id: 't1', name: 'exam', color: '#6366f1', created_at: '', document_count: 2 }];
  mockTrash = [];
  mockDuplicates = [];
  mockAudiobookJobs = [];
  libraryListFiltered.mockClear();
  libraryBatchDelete.mockClear();
  libraryBatchTag.mockClear();
  libraryBatchMove.mockClear();
  libraryRestoreDocument.mockClear();
  libraryPurgeDocument.mockClear();
  libraryMergeDuplicates.mockClear();
  libraryExportQueue_.mockClear();

  useLibrary.setState({
    documents: [],
    stats: null,
    isLoading: false,
    error: null,
    items: [],
    collections: [],
    tags: [],
    filters: [],
    sortField: 'title',
    sortDirection: 'asc',
    view: 'grid',
    selected: [],
    trash: [],
    duplicates: [],
    audiobooks: [],
    extendedStats: null,
    goals: null,
    streak: null,
    storage: null,
    isLoadingItems: false,
    isLoadingAudiobooks: false,
    // The mocked IPC layer simulates the desktop: without this flag the
    // empty state would answer with the browser preview copy instead.
    isBrowserOnly: false,
  });
  useReader.setState({ document: null, source: null, page: 1, pageCount: 0, outline: [] });

  // jsdom reports zero for both, which would collapse the virtualised list to
  // a single row and make every claim about it vacuous.
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    value: 1000,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    value: 700,
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('the library panel', () => {
  it('shows the books in the library', async () => {
    render(<LibraryPanel />);

    expect(await screen.findByText('Dune')).toBeInTheDocument();
    expect(screen.getByText('Neuromancer')).toBeInTheDocument();
  });

  it('shows the same books in the list and the table', async () => {
    const user = userEvent.setup();
    render(<LibraryPanel />);
    await screen.findByText('Dune');

    await user.click(screen.getByRole('button', { name: 'List view' }));
    expect(screen.getByText('Dune')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Table view' }));
    expect(screen.getByText('Dune')).toBeInTheDocument();
  });

  it('shows how far through each book the reader is', async () => {
    render(<LibraryPanel />);

    // One line per book, each with its own share of it.
    expect(await screen.findAllByText('25% read')).toHaveLength(2);
  });

  it('acts on the selection when a book is selected', async () => {
    const user = userEvent.setup();
    render(<LibraryPanel />);
    await screen.findByText('Dune');

    await user.click(screen.getByRole('checkbox', { name: 'Select Dune' }));

    // The batch bar only exists when something is selected, and it says how
    // much.
    expect(screen.getByRole('group', { name: 'Batch actions' })).toBeInTheDocument();
    expect(screen.getByText('1 selected')).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: 'Move the selected documents to the trash' }),
    );

    await waitFor(() => expect(libraryBatchDelete).toHaveBeenCalledWith({ ids: ['d1'] }));
  });

  it('narrows the list when a tag is clicked', async () => {
    const user = userEvent.setup();
    render(<LibraryPanel />);
    await screen.findByText('Dune');

    await user.click(screen.getByRole('button', { name: /exam/ }));

    await waitFor(() =>
      expect(libraryListFiltered).toHaveBeenCalledWith(
        expect.objectContaining({
          filters: [{ kind: 'tag', value: 't1' }],
        }),
      ),
    );
  });

  it('names the unit of every number it shows', async () => {
    const user = userEvent.setup();
    render(<LibraryPanel />);
    await screen.findByText('Dune');

    await user.click(screen.getByRole('button', { name: 'Statistics' }));

    const stats = screen.getByRole('region', { name: 'Library statistics' });
    expect(stats).toHaveTextContent('2 books');
    expect(stats).toHaveTextContent('412 of 824 pages');
    expect(stats).toHaveTextContent('90 min listened');
    expect(stats).toHaveTextContent('3-day streak');
    expect(stats).toHaveTextContent('1 of 2 books today');
  });

  it('lists the books in the trash and restores one', async () => {
    const user = userEvent.setup();
    mockTrash = [item({ document: document_({ id: 'd9', title: 'Old Book' }) })];
    render(<LibraryPanel />);
    await screen.findByText('Dune');

    await user.click(screen.getByRole('button', { name: 'Trash' }));

    expect(await screen.findByText('Old Book')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Restore Old Book' }));

    await waitFor(() => expect(libraryRestoreDocument).toHaveBeenCalledWith({ id: 'd9' }));
  });

  it('offers a merge for a group of duplicates', async () => {
    const user = userEvent.setup();
    mockDuplicates = [
      {
        hash: 'same-hash',
        documents: [
          document_({ id: 'd1', title: 'Dune' }),
          document_({ id: 'd2', title: 'Dune (copy)' }),
        ],
      },
    ];
    render(<LibraryPanel />);
    await screen.findByText('Dune');

    await user.click(screen.getByRole('button', { name: 'Duplicates' }));

    expect(await screen.findByText('2 copies of the same book')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Keep Dune and remove the other copies' }));

    await waitFor(() =>
      expect(libraryMergeDuplicates).toHaveBeenCalledWith({
        keepId: 'd1',
        removeIds: ['d2'],
      }),
    );
  });

  it('opens a book in the reader when its title is clicked', async () => {
    const user = userEvent.setup();
    render(<LibraryPanel />);
    await screen.findByText('Dune');

    await user.click(screen.getByRole('button', { name: 'Open Dune' }));

    await waitFor(() => expect(useReader.getState().document?.id).toBe('d1'));
  });

  it('says so when the library is empty', async () => {
    mockItems = [];
    render(<LibraryPanel />);

    expect(
      await screen.findByText('Nothing here. Import a PDF, or clear the filters.'),
    ).toBeInTheDocument();
  });

  it('says so when there is no Rust core to feed it, rather than promising a library', async () => {
    mockItems = [];
    useLibrary.setState({ isBrowserOnly: true });
    render(<LibraryPanel />);

    expect(await screen.findByText('Browser preview')).toBeInTheDocument();
    expect(
      screen.getByText(/The desktop app adds a persistent library, full-text search, and Paradee 8M v1\.2 narration\./),
    ).toBeInTheDocument();
    expect(screen.queryByText('Nothing here. Import a PDF, or clear the filters.')).toBeNull();
  });

  it('lists the exported audiobooks the queue reports', async () => {
    const user = userEvent.setup();
    mockAudiobookJobs = [
      audiobookJob(),
      audiobookJob({
        id: 'd2:mp3',
        document_id: 'd2',
        document_title: 'Neuromancer',
        format: 'mp3',
        output_path: '/home/reader/Books/Neuromancer.mp3',
        state: 'queued',
        created_at: '2026-02-04 09:00:00',
      }),
    ];
    render(<LibraryPanel />);
    await screen.findByText('Dune');

    await user.click(screen.getByRole('button', { name: 'Audiobooks' }));

    const shelf = await screen.findByRole('region', { name: 'Audiobooks' });
    expect(shelf).toHaveTextContent('Neuromancer');
    expect(shelf).toHaveTextContent('Neuromancer.mp3');
    expect(shelf).toHaveTextContent('MP3');
    expect(shelf).toHaveTextContent('Queued');
    expect(shelf).toHaveTextContent('Done');
    expect(shelf).toHaveTextContent('/home/reader/Books/Dune.wav');
    await waitFor(() => expect(libraryExportQueue_).toHaveBeenCalled());
  });

  it('says the audiobook shelf is empty rather than promising exports', async () => {
    const user = userEvent.setup();
    mockAudiobookJobs = [];
    render(<LibraryPanel />);
    await screen.findByText('Dune');

    await user.click(screen.getByRole('button', { name: 'Audiobooks' }));

    expect(await screen.findByText('No exported audiobooks yet.')).toBeInTheDocument();
    expect(screen.queryByText('Loading the audiobooks…')).toBeNull();
  });

  it('shows what a failed export carries with it', async () => {
    const user = userEvent.setup();
    mockAudiobookJobs = [
      audiobookJob({
        id: 'd1:mp3',
        format: 'mp3',
        output_path: '/home/reader/Books/Dune.mp3',
        state: 'failed',
        error: '/home/ffmpeg not found on this machine',
      }),
    ];
    render(<LibraryPanel />);
    await screen.findByText('Dune');

    await user.click(screen.getByRole('button', { name: 'Audiobooks' }));

    const shelf = await screen.findByRole('region', { name: 'Audiobooks' });
    expect(shelf).toHaveTextContent('Failed');
    expect(shelf).toHaveTextContent('/home/ffmpeg not found on this machine');
  });
});

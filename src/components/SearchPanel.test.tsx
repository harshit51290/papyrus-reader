/**
 * The search panel.
 *
 * The IPC layer is mocked and everything else runs for real: the query
 * builder, the ordering, the snippet splitting and the CSV. The assertions
 * are on what the reader sees — the words on screen, the number of matches,
 * the document that was navigated to — rather than on which helper produced
 * them.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import type { RenderResult } from '@testing-library/react';
import type { ComponentProps } from 'react';
import userEvent from '@testing-library/user-event';
import { SearchPanel } from '@/components/SearchPanel';
import {
  searchClearHistory,
  searchDeleteSaved,
  searchIndexStatus,
  searchListHistory,
  searchListSaved,
  searchRebuildIndex,
  searchRecordHistory,
  searchRun,
  searchSave,
} from '@/lib/searchApi';
import { save as saveFileDialog } from '@tauri-apps/plugin-dialog';
import { writeTextFile } from '@tauri-apps/plugin-fs';

vi.mock('@/lib/searchApi', async () => {
  const actual = await vi.importActual<typeof import('@/lib/searchApi')>('@/lib/searchApi');
  return {
    ...actual,
    searchRun: vi.fn(),
    searchAnnotations: vi.fn(),
    searchDictionaryHistory: vi.fn(),
    searchIndexStatus: vi.fn(),
    searchRebuildIndex: vi.fn(),
    searchExcludePath: vi.fn(),
    searchListExcluded: vi.fn(),
    searchDuplicatedPhrases: vi.fn(),
    searchCrossReferences: vi.fn(),
    searchExportCsv: vi.fn(),
    searchSave: vi.fn(),
    searchListSaved: vi.fn(),
    searchDeleteSaved: vi.fn(),
    searchRecordHistory: vi.fn(),
    searchListHistory: vi.fn(),
    searchClearHistory: vi.fn(),
  };
});

vi.mock('@tauri-apps/plugin-dialog', () => ({
  save: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  writeTextFile: vi.fn(),
}));

/** A search response with one document and the pages given. */
function response(overrides: { pages?: number[] } = {}) {
  const pages = overrides.pages ?? [3];
  return {
    groups: [
      {
        document_id: 'doc-1',
        title: 'A Brief History of Time',
        author: 'Stephen Hawking',
        score: 1,
        hits: pages.map((page) => ({
          kind: 'text' as const,
          document_id: 'doc-1',
          page_number: page,
          snippet: `the <mark>universe</mark> on page ${page}`,
          rank: -1,
          source: 'text' as const,
          record_id: null,
        })),
      },
    ],
    total_documents: 1,
    total_hits: pages.length,
    truncated: false,
  };
}

/** An empty search response. */
const emptyResponse = {
  groups: [],
  total_documents: 0,
  total_hits: 0,
  truncated: false,
};

/** A saved search, so a test only states the fields it cares about. */
function savedSearch(name = 'Cosmology') {
  return {
    id: 's1',
    name,
    definition: {
      query: 'universe',
      scope: { kind: 'library' as const },
      target: 'all' as const,
      options: {
        caseSensitive: false,
        wholeWord: false,
        regex: false,
        limit: 200,
      },
    },
    created_at: '',
    updated_at: '',
  };
}

/**
 * Renders the panel and lets its opening reads settle.
 *
 * The panel reads the reader's saved searches, their recent searches and the
 * state of the index when it opens. Those are promises, and a promise that
 * resolves after the test has ended is an update outside `act` — so the
 * render is wrapped and the reads are flushed with it.
 */
async function renderPanel(props: ComponentProps<typeof SearchPanel> = {}): Promise<RenderResult> {
  let view: RenderResult | undefined;
  await act(async () => {
    view = render(<SearchPanel {...props} />);
  });
  if (!view) throw new Error('the panel did not render');
  return view;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(searchRun).mockResolvedValue(response());
  vi.mocked(searchListSaved).mockResolvedValue([]);
  vi.mocked(searchListHistory).mockResolvedValue([]);
  vi.mocked(searchIndexStatus).mockResolvedValue({
    documents_indexed: 12,
    pages_indexed: 340,
    documents_total: 14,
    documents_pending: 2,
    excluded_paths: 0,
    last_indexed_at: '2026-01-01 09:00:00',
  });
  vi.mocked(searchRebuildIndex).mockResolvedValue({
    documents_indexed: 14,
    pages_indexed: 380,
    documents_total: 14,
    documents_pending: 0,
    excluded_paths: 0,
    last_indexed_at: '2026-01-02 09:00:00',
  });
  vi.mocked(searchRecordHistory).mockResolvedValue({
    id: 'h1',
    query: 'universe',
    scope: { kind: 'library' },
    created_at: '',
    last_run_at: '',
    run_count: 1,
  });
  vi.mocked(searchSave).mockResolvedValue(savedSearch());
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe('SearchPanel', () => {
  it('runs the search the reader typed', async () => {
    const user = userEvent.setup();
    await renderPanel({ documentId: 'doc-1', page: 1 });

    await user.type(screen.getByLabelText('Search for'), 'universe');
    await user.click(screen.getByLabelText('Run the search'));

    await waitFor(() => expect(searchRun).toHaveBeenCalled());
    expect(searchRun).toHaveBeenCalledWith(expect.objectContaining({ query: 'universe' }));
  });

  it('shows how many matches there are', async () => {
    vi.mocked(searchRun).mockResolvedValue(response({ pages: [3, 7] }));
    const user = userEvent.setup();
    await renderPanel({ documentId: 'doc-1', page: 1 });

    await user.type(screen.getByLabelText('Search for'), 'universe');
    await user.click(screen.getByLabelText('Run the search'));

    expect(await screen.findByText(/2 matches/)).toBeInTheDocument();
  });

  it('says when a search found nothing', async () => {
    vi.mocked(searchRun).mockResolvedValue(emptyResponse);
    const user = userEvent.setup();
    await renderPanel({ documentId: 'doc-1', page: 1 });

    await user.type(screen.getByLabelText('Search for'), 'nothing');
    await user.click(screen.getByLabelText('Run the search'));

    expect(await screen.findByText(/No matches/)).toBeInTheDocument();
  });

  it('shows the page each result is on', async () => {
    const user = userEvent.setup();
    await renderPanel({ documentId: 'doc-1', page: 1 });

    await user.type(screen.getByLabelText('Search for'), 'universe');
    await user.click(screen.getByLabelText('Run the search'));

    expect(await screen.findByText(/Page 3/)).toBeInTheDocument();
  });

  it('moves to the next match and says where it went', async () => {
    vi.mocked(searchRun).mockResolvedValue(response({ pages: [3, 7, 11] }));
    const onNavigate = vi.fn();
    const user = userEvent.setup();
    await renderPanel({ documentId: 'doc-1', page: 1, onNavigate });

    await user.type(screen.getByLabelText('Search for'), 'universe');
    await user.click(screen.getByLabelText('Run the search'));
    await screen.findByText(/Page 3/);

    await user.click(screen.getByLabelText('Next match'));

    expect(onNavigate).toHaveBeenCalledWith({ documentId: 'doc-1', page: 7 });
  });

  it('goes to the page of the result the reader picks', async () => {
    const onNavigate = vi.fn();
    const user = userEvent.setup();
    await renderPanel({ documentId: 'doc-1', page: 1, onNavigate });

    await user.type(screen.getByLabelText('Search for'), 'universe');
    await user.click(screen.getByLabelText('Run the search'));

    const result = await screen.findByText(/Page 3/);
    await user.click(result);

    expect(onNavigate).toHaveBeenCalledWith({ documentId: 'doc-1', page: 3 });
  });

  it('tells the reader which words to highlight', async () => {
    const onHighlightTerms = vi.fn();
    const user = userEvent.setup();
    await renderPanel({ documentId: 'doc-1', page: 1, onHighlightTerms });

    await user.type(screen.getByLabelText('Search for'), 'the universe');
    await user.click(screen.getByLabelText('Run the search'));

    await waitFor(() => expect(onHighlightTerms).toHaveBeenCalledWith(['the', 'universe']));
  });

  it('shows the options as controls the reader can turn on', async () => {
    const user = userEvent.setup();
    await renderPanel({ documentId: 'doc-1', page: 1 });

    const wholeWord = screen.getByLabelText('Whole word');
    expect(wholeWord).toHaveAttribute('aria-pressed', 'false');

    await user.click(wholeWord);
    expect(wholeWord).toHaveAttribute('aria-pressed', 'true');
  });

  it('sends the whole-word option with the search', async () => {
    const user = userEvent.setup();
    await renderPanel({ documentId: 'doc-1', page: 1 });

    await user.click(screen.getByLabelText('Whole word'));
    await user.type(screen.getByLabelText('Search for'), 'cat');
    await user.click(screen.getByLabelText('Run the search'));

    await waitFor(() => expect(searchRun).toHaveBeenCalled());
    expect(searchRun).toHaveBeenCalledWith(
      expect.objectContaining({
        query: '"cat"',
        options: expect.objectContaining({ wholeWord: true }),
      }),
    );
  });

  it('offers the scopes the reader can search', async () => {
    await renderPanel({ documentId: 'doc-1', page: 1 });

    expect(screen.getByLabelText('Search scope')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Whole library' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Annotations' })).toBeInTheDocument();
  });

  it('does not offer a page scope when no document is open', async () => {
    await renderPanel({ page: 1 });

    expect(screen.queryByRole('option', { name: 'This page' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Whole library' })).toBeInTheDocument();
  });

  it('lists the saved searches and recalls one', async () => {
    vi.mocked(searchListSaved).mockResolvedValue([savedSearch()]);
    const user = userEvent.setup();
    await renderPanel({ documentId: 'doc-1', page: 1 });

    await user.click(await screen.findByText('Cosmology'));

    await waitFor(() => expect(searchRun).toHaveBeenCalled());
    expect(searchRun).toHaveBeenCalledWith(expect.objectContaining({ query: 'universe' }));
  });

  it('deletes a saved search', async () => {
    vi.mocked(searchListSaved).mockResolvedValue([savedSearch()]);
    vi.mocked(searchDeleteSaved).mockResolvedValue(true);
    const user = userEvent.setup();
    await renderPanel({ documentId: 'doc-1', page: 1 });

    await user.click(await screen.findByLabelText('Delete the saved search “Cosmology”'));

    await waitFor(() => expect(searchDeleteSaved).toHaveBeenCalledWith({ id: 's1' }));
  });

  it('saves the search under a name the reader gives it', async () => {
    const user = userEvent.setup();
    await renderPanel({ documentId: 'doc-1', page: 1 });

    await user.type(screen.getByLabelText('Search for'), 'universe');
    await user.type(screen.getByLabelText('Name for this search'), 'Cosmology');
    await user.click(screen.getByLabelText('Save this search'));

    await waitFor(() => expect(searchSave).toHaveBeenCalled());
    expect(searchSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'Cosmology' }));
  });

  it('lists the recent searches', async () => {
    vi.mocked(searchListHistory).mockResolvedValue([
      {
        id: 'h1',
        query: 'black hole',
        scope: { kind: 'library' },
        created_at: '',
        last_run_at: '',
        run_count: 3,
      },
    ]);
    await renderPanel({ documentId: 'doc-1', page: 1 });

    expect(await screen.findByText('black hole')).toBeInTheDocument();
    expect(screen.getByText('3 runs')).toBeInTheDocument();
  });

  it('clears the recent searches', async () => {
    vi.mocked(searchListHistory).mockResolvedValue([
      {
        id: 'h1',
        query: 'black hole',
        scope: { kind: 'library' },
        created_at: '',
        last_run_at: '',
        run_count: 1,
      },
    ]);
    vi.mocked(searchClearHistory).mockResolvedValue(1);
    const user = userEvent.setup();
    await renderPanel({ documentId: 'doc-1', page: 1 });

    await user.click(await screen.findByLabelText('Clear the recent searches'));

    await waitFor(() => expect(searchClearHistory).toHaveBeenCalled());
  });

  it('shows what the index holds', async () => {
    await renderPanel({ documentId: 'doc-1', page: 1 });

    expect(await screen.findByText(/12 documents indexed/)).toBeInTheDocument();
    expect(screen.getByText(/2 documents pending/)).toBeInTheDocument();
  });

  it('rebuilds the index', async () => {
    const user = userEvent.setup();
    await renderPanel({ documentId: 'doc-1', page: 1 });

    await user.click(await screen.findByLabelText('Rebuild the search index'));

    await waitFor(() => expect(searchRebuildIndex).toHaveBeenCalled());
    expect(await screen.findByText(/14 documents indexed/)).toBeInTheDocument();
  });

  it('exports the results as a CSV file', async () => {
    vi.mocked(saveFileDialog).mockResolvedValue('/tmp/results.csv');
    vi.mocked(writeTextFile).mockResolvedValue(undefined);
    const user = userEvent.setup();
    await renderPanel({ documentId: 'doc-1', page: 1 });

    await user.type(screen.getByLabelText('Search for'), 'universe');
    await user.click(screen.getByLabelText('Run the search'));
    await screen.findByText(/Page 3/);

    await user.click(screen.getByLabelText('Export the results as CSV'));

    await waitFor(() => expect(writeTextFile).toHaveBeenCalled());
    const call = vi.mocked(writeTextFile).mock.calls[0];
    const contents = call[1];
    expect(contents).toContain('document_id,title,author,page,field,rank,snippet');
    expect(contents).toContain('A Brief History of Time');
    expect(contents).not.toContain('<mark>');
  });
});

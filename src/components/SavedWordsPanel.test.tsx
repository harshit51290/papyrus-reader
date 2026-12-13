import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SavedWordsPanel } from '@/components/SavedWordsPanel';
import { useSavedWords, useStudy } from '@/store/dictionary';
import * as dictionaryApi from '@/lib/dictionaryApi';
import type { SavedWord } from '@/lib/dictionary';

vi.mock('@/lib/dictionaryApi', () => ({
  dictionaryLookup: vi.fn(async () => ({})),
  dictionaryListPacks: vi.fn(async () => []),
  dictionaryListHistory: vi.fn(async () => []),
  dictionaryRecordLookup: vi.fn(async () => {}),
  dictionaryListDecks: vi.fn(async () => []),
  dictionaryDueCards: vi.fn(async () => []),
  dictionaryDeckStats: vi.fn(async () => null),
  dictionaryReviewCard: vi.fn(),
  dictionaryExportAnki: vi.fn(async () => ''),
  dictionaryImportAnki: vi.fn(async () => 0),
  dictionaryCreateDeck: vi.fn(),
  dictionaryDeleteDeck: vi.fn(async () => {}),
  dictionaryCreateCard: vi.fn(),
  dictionaryMakeCardFromWord: vi.fn(),
  dictionaryListSavedWords: vi.fn(async () => []),
  dictionarySaveWord: vi.fn(),
  dictionaryDeleteSavedWord: vi.fn(async () => {}),
  dictionarySetSavedWordStarred: vi.fn(),
  dictionarySetSavedWordNote: vi.fn(),
  dictionarySetCardSuspended: vi.fn(),
}));

function savedWord(overrides: Partial<SavedWord> = {}): SavedWord {
  return {
    id: 'w1',
    headword: 'present',
    lemma: 'present',
    language: 'en',
    context: '',
    document_id: 'doc-1',
    page_number: 1,
    note: '',
    starred: false,
    created_at: '2026-01-01T00:00:00Z',
    last_reviewed_at: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useSavedWords.setState({ words: [], filter: 'all', isLoading: false, error: null });
  useStudy.setState({ decks: [], activeDeckId: null, dueCards: [], stats: null, reviewSession: null, isLoading: false, error: null });
});

describe('SavedWordsPanel', () => {
  it('groups words with unfiled group last and labelled', async () => {
    const words = [
      savedWord({ id: 'a', document_id: 'doc-a', headword: 'alpha' }),
      savedWord({ id: 'b', document_id: '', headword: 'beta' }),
    ];
    // seed after load by mocking list
    vi.mocked(dictionaryApi.dictionaryListSavedWords).mockResolvedValue(words);
    render(<SavedWordsPanel documentId="doc-x" />);
    // wait for load
    await screen.findByText('alpha');
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(headings[headings.length - 1]).toBe('Outside any document');
    expect(screen.getByText('beta')).toBeInTheDocument();
  });

  it('filter control changes filter', async () => {
    vi.mocked(dictionaryApi.dictionaryListSavedWords).mockResolvedValue([]);
    render(<SavedWordsPanel documentId="doc-x" />);
    const select = screen.getByLabelText('Filter saved words');
    const user = userEvent.setup();
    await user.selectOptions(select, 'starred');
    expect(useSavedWords.getState().filter).toBe('starred');
  });

  it('star toggle calls through', async () => {
    const words = [savedWord({ id: 'w1', starred: false })];
    vi.mocked(dictionaryApi.dictionaryListSavedWords).mockResolvedValue(words);
    vi.mocked(dictionaryApi.dictionarySetSavedWordStarred).mockResolvedValue(savedWord({ id: 'w1', starred: true }));
    render(<SavedWordsPanel documentId="doc-x" />);
    await screen.findByText('present');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Star word' }));
    expect(dictionaryApi.dictionarySetSavedWordStarred).toHaveBeenCalled();
  });

  it('empty state explains how to save', async () => {
    vi.mocked(dictionaryApi.dictionaryListSavedWords).mockResolvedValue([]);
    render(<SavedWordsPanel documentId="doc-x" />);
    expect(await screen.findByText(/No saved words yet/)).toBeInTheDocument();
  });
});
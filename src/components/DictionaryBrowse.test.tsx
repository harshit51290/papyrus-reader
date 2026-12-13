/**
 * Dictionary browse mode (feature 441).
 *
 * The browser build carries no vocabulary index, so the component must say
 * exactly that instead of rendering an empty result list. The desktop path is
 * exercised by stubbing `isTauri` + `dictionaryMatch` and asserting the
 * query → pattern wiring and the click-to-lookup behaviour.
 *
 * The dictionaryApi mock lists every export the stores touch, for the same
 * reason DictionaryCard's does: the store module imports them at link time.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DictionaryBrowse } from '@/components/DictionaryBrowse';
import { useDictionary } from '@/store/dictionary';
import * as dictionaryApi from '@/lib/dictionaryApi';

vi.mock('@/lib/dictionaryApi', () => ({
  dictionaryLookup: vi.fn(async () => ({})),
  dictionaryListPacks: vi.fn(async () => []),
  dictionaryListHistory: vi.fn(async () => []),
  dictionaryRecordLookup: vi.fn(async () => {}),
  dictionaryMatch: vi.fn(async () => ['present', 'presence', 'presentable']),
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

const isTauriMock = vi.hoisted(() => vi.fn(() => true));
vi.mock('@/lib/api', () => ({
  isTauri: isTauriMock,
}));

beforeEach(() => {
  vi.clearAllMocks();
  isTauriMock.mockReturnValue(true);
  vi.mocked(dictionaryApi.dictionaryMatch).mockResolvedValue([
    'present',
    'presence',
    'presentable',
  ]);
  useDictionary.setState({
    result: null,
    packs: [],
    history: [],
    favorites: new Set(),
    isLoading: false,
    error: null,
  });
});

describe('DictionaryBrowse', () => {
  it('says the browser build has no index', () => {
    isTauriMock.mockReturnValue(false);
    render(<DictionaryBrowse />);
    expect(screen.getByText(/desktop core/i)).toBeInTheDocument();
    expect(dictionaryApi.dictionaryMatch).not.toHaveBeenCalled();
  });

  it('types a stem, queries with an implied wildcard and looks up on click', async () => {
    const user = userEvent.setup();
    render(<DictionaryBrowse />);
    await user.type(screen.getByLabelText(/browse the dictionary/i), 'pres');
    await waitFor(() => expect(dictionaryApi.dictionaryMatch).toHaveBeenCalled());
    expect(dictionaryApi.dictionaryMatch).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'wildcard', pattern: 'pres*' }),
    );
    const button = await screen.findByRole('button', { name: 'presence' });
    await user.click(button);
    expect(dictionaryApi.dictionaryLookup).toHaveBeenCalledWith(
      expect.objectContaining({ term: 'presence' }),
    );
  });

  it('keeps an explicit wildcard verbatim', async () => {
    const user = userEvent.setup();
    render(<DictionaryBrowse />);
    await user.type(screen.getByLabelText(/browse the dictionary/i), '*tion');
    await waitFor(() =>
      expect(dictionaryApi.dictionaryMatch).toHaveBeenCalledWith(
        expect.objectContaining({ pattern: '*tion' }),
      ),
    );
  });

  it('renders an honest empty state when nothing matches', async () => {
    vi.mocked(dictionaryApi.dictionaryMatch).mockResolvedValue([]);
    const user = userEvent.setup();
    render(<DictionaryBrowse />);
    await user.type(screen.getByLabelText(/browse the dictionary/i), 'zzz');
    expect(await screen.findByText(/No headwords match/)).toBeInTheDocument();
  });
});

/**
 * The dictionary stores.
 *
 * The API layer is mocked — the wrappers' command shapes and boundary validation
 * are pinned in `dictionaryApi.test.ts`. These tests are about the session state:
 * what a lookup leaves behind, how a stale response loses to a newer one, how a
 * review session advances, and how the saved list tracks its filter.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useDictionary, useStudy, useSavedWords } from '@/store/dictionary';
import {
  dictionaryLookup,
  dictionaryListPacks,
  dictionaryListHistory,
  dictionaryRecordLookup,
  dictionaryListDecks,
  dictionaryDueCards,
  dictionaryDeckStats,
  dictionaryReviewCard,
  dictionaryExportAnki,
  dictionaryImportAnki,
  dictionaryCreateDeck,
  dictionaryDeleteDeck,
  dictionaryCreateCard,
  dictionaryMakeCardFromWord,
  dictionaryListSavedWords,
  dictionarySaveWord,
  dictionaryDeleteSavedWord,
  dictionarySetSavedWordStarred,
  dictionarySetSavedWordNote,
  dictionarySetCardSuspended,
} from '@/lib/dictionaryApi';
import type { Card, LookupResult, SavedWord, SavedWordFilter } from '@/lib/dictionary';

vi.mock('@/lib/dictionaryApi', () => ({
  dictionaryLookup: vi.fn(),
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

const mock = vi.mocked;

/** A deferred promise, for tests that control when a lookup resolves. */
function defer<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function lookupResult(query: string, found: boolean): LookupResult {
  return { query, lemma: query.toLowerCase(), definitions: [], suggestions: [], found };
}

function card(id: string, overrides: Partial<Card> = {}): Card {
  return {
    id,
    deck_id: 'deck-1',
    saved_word_id: 'word-1',
    front: 'present',
    back: 'a gift',
    kind: 'basic',
    audio_key: '',
    image_ref: '',
    tags: '',
    ease: 2.5,
    interval_days: 0,
    repetitions: 0,
    lapses: 0,
    due_at: '2026-01-01T00:00:00Z',
    last_reviewed_at: null,
    suspended: false,
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function savedWord(id: string, overrides: Partial<SavedWord> = {}): SavedWord {
  return {
    id,
    headword: 'present',
    lemma: 'present',
    language: 'en',
    context: '',
    document_id: 'doc-1',
    page_number: 12,
    note: '',
    starred: false,
    created_at: '2026-01-01T00:00:00Z',
    last_reviewed_at: null,
    ...overrides,
  };
}

function stats(dueNow: number) {
  return {
    deck_id: 'deck-1',
    total: 2,
    due_now: dueNow,
    new_cards: 1,
    learning: 1,
    mature: 0,
    suspended: 0,
    seen: 1,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useDictionary.setState({
    result: null,
    packs: [],
    history: [],
    isLoading: false,
    error: null,
  });
  useStudy.setState({
    decks: [],
    activeDeckId: null,
    dueCards: [],
    stats: null,
    reviewSession: null,
    isLoading: false,
    error: null,
  });
  useSavedWords.setState({
    words: [],
    filter: 'all',
    isLoading: false,
    error: null,
  });
});

// ---------------------------------------------------------------------------
// useDictionary — the lookup surface
// ---------------------------------------------------------------------------

describe('useDictionary.lookup', () => {
  it('sets the result of a found lookup', async () => {
    mock(dictionaryLookup).mockResolvedValue(lookupResult('present', true));
    await useDictionary.getState().lookup('present');
    const state = useDictionary.getState();
    expect(state.result?.query).toBe('present');
    expect(state.result?.found).toBe(true);
    expect(state.isLoading).toBe(false);
  });

  it('a miss is a normal outcome and sets no error', async () => {
    mock(dictionaryLookup).mockResolvedValue(lookupResult('seperate', false));
    await useDictionary.getState().lookup('seperate');
    const state = useDictionary.getState();
    expect(state.result?.found).toBe(false);
    expect(state.error).toBeNull();
  });

  it('a failing lookup sets the error', async () => {
    mock(dictionaryLookup).mockRejectedValue(new Error('dictionary unavailable'));
    await useDictionary.getState().lookup('present');
    expect(useDictionary.getState().error).toBe('dictionary unavailable');
  });

  it('a newer lookup wins when the first resolves last', async () => {
    // A reader double-clicks two words quickly: two lookups are in flight, and
    // the slower first one must not overwrite the second's result when it lands.
    const first = defer<LookupResult>();
    const second = defer<LookupResult>();
    mock(dictionaryLookup).mockImplementation((args) =>
      args.term === 'first' ? first.promise : second.promise,
    );

    const pendingFirst = useDictionary.getState().lookup('first');
    const pendingSecond = useDictionary.getState().lookup('second');

    second.resolve(lookupResult('second', true));
    await pendingSecond;
    expect(useDictionary.getState().result?.query).toBe('second');

    // The stale first lookup resolves and must lose.
    first.resolve(lookupResult('first', true));
    await pendingFirst;
    expect(useDictionary.getState().result?.query).toBe('second');
  });

  it('a superseded lookup still loses when the newer one was a miss', async () => {
    const first = defer<LookupResult>();
    const second = defer<LookupResult>();
    mock(dictionaryLookup).mockImplementation((args) =>
      args.term === 'first' ? first.promise : second.promise,
    );

    const pendingFirst = useDictionary.getState().lookup('first');
    const pendingSecond = useDictionary.getState().lookup('second');

    // The reader has already moved to "second", so the first response is stale
    // the moment it arrives and must be DROPPED, not written. Asserting that it
    // lands here would pin last-response-wins, which is the race this token
    // exists to prevent.
    first.resolve(lookupResult('first', true));
    await pendingFirst;
    expect(useDictionary.getState().result ?? null).toBeNull();

    second.resolve(lookupResult('second', false));
    await pendingSecond;
    expect(useDictionary.getState().result?.query).toBe('second');
  });
});

describe('useDictionary listings', () => {
  it('loads the packs', async () => {
    mock(dictionaryListPacks).mockResolvedValue([
      {
        id: 'pack-1',
        language: 'en',
        name: 'WordNet',
        kind: 'wordnet',
        version: '3.1',
        entry_count: 117659,
        installed_at: '2026-01-01T00:00:00Z',
      },
    ]);
    await useDictionary.getState().loadPacks();
    expect(useDictionary.getState().packs).toHaveLength(1);
    expect(useDictionary.getState().isLoading).toBe(false);
  });

  it('loads the history', async () => {
    mock(dictionaryListHistory).mockResolvedValue([
      { id: 'h1', headword: 'present', found: true, looked_up_at: '2026-01-12T00:00:00Z' },
    ]);
    await useDictionary.getState().loadHistory();
    expect(useDictionary.getState().history[0].headword).toBe('present');
  });

  it('recordLookup prepends to the history without a round trip', async () => {
    mock(dictionaryRecordLookup).mockResolvedValue(undefined);
    useDictionary.getState().recordLookup('present', true);
    const history = useDictionary.getState().history;
    expect(history).toHaveLength(1);
    expect(history[0].headword).toBe('present');
    expect(history[0].found).toBe(true);
    // Still told the backend, fire-and-forget, so the desktop history is complete.
    expect(dictionaryRecordLookup).toHaveBeenCalledWith({ headword: 'present', found: true });
  });
});

// ---------------------------------------------------------------------------
// useStudy — the flashcard surface
// ---------------------------------------------------------------------------

describe('useStudy', () => {
  it('startSession loads the due cards and shows the first one', async () => {
    const due = [card('card-1'), card('card-2')];
    mock(dictionaryDueCards).mockResolvedValue(due);
    mock(dictionaryDeckStats).mockResolvedValue(stats(2));
    await useStudy.getState().startSession('deck-1');
    const state = useStudy.getState();
    expect(state.activeDeckId).toBe('deck-1');
    expect(state.dueCards.map((c) => c.id)).toEqual(['card-1', 'card-2']);
    expect(state.reviewSession?.id).toBe('card-1');
    expect(state.stats).toEqual(stats(2));
    expect(state.error).toBeNull();
  });

  it('startSession shows an empty session, not an error, when nothing is due', async () => {
    mock(dictionaryDueCards).mockResolvedValue([]);
    mock(dictionaryDeckStats).mockResolvedValue(stats(0));
    await useStudy.getState().startSession('deck-1');
    const state = useStudy.getState();
    expect(state.reviewSession).toBeNull();
    expect(state.error).toBeNull();
  });

  it('gradeCard advances the session and updates stats from the response', async () => {
    useStudy.setState({
      activeDeckId: 'deck-1',
      dueCards: [card('card-1'), card('card-2')],
      reviewSession: card('card-1'),
      stats: stats(2),
    });
    mock(dictionaryReviewCard).mockResolvedValue(card('card-1', { repetitions: 1 }));
    mock(dictionaryDeckStats).mockResolvedValue(stats(1));

    await useStudy.getState().gradeCard(4);

    const state = useStudy.getState();
    expect(dictionaryReviewCard).toHaveBeenCalledWith({ params: { card_id: 'card-1', grade: 4 } });
    expect(state.reviewSession?.id).toBe('card-2');
    expect(state.dueCards.map((c) => c.id)).toEqual(['card-2']);
    expect(state.stats).toEqual(stats(1));
  });

  it('refills the queue when it empties and shows an empty state when the deck is done', async () => {
    useStudy.setState({
      activeDeckId: 'deck-1',
      dueCards: [card('card-1')],
      reviewSession: card('card-1'),
      stats: stats(1),
    });
    mock(dictionaryReviewCard).mockResolvedValue(card('card-1', { repetitions: 1 }));
    // The refill finds nothing: the deck is genuinely done.
    mock(dictionaryDueCards).mockResolvedValue([]);
    mock(dictionaryDeckStats).mockResolvedValue(stats(0));

    await useStudy.getState().gradeCard(4);

    const state = useStudy.getState();
    expect(state.reviewSession).toBeNull();
    expect(state.dueCards).toEqual([]);
    expect(state.error).toBeNull();
  });

  it('loadDecks fills the deck list', async () => {
    mock(dictionaryListDecks).mockResolvedValue([
      { id: 'deck-1', name: 'Default', source: 'manual', created_at: '2026-01-01T00:00:00Z' },
    ]);
    await useStudy.getState().loadDecks();
    expect(useStudy.getState().decks.map((d) => d.id)).toEqual(['deck-1']);
  });

  it('a failing grade sets the error and keeps the session', async () => {
    useStudy.setState({
      activeDeckId: 'deck-1',
      dueCards: [card('card-1')],
      reviewSession: card('card-1'),
    });
    mock(dictionaryReviewCard).mockRejectedValue(new Error('review failed'));
    await useStudy.getState().gradeCard(4);
    const state = useStudy.getState();
    expect(state.error).toBe('review failed');
    expect(state.reviewSession?.id).toBe('card-1');
  });
});

// ---------------------------------------------------------------------------
// useSavedWords — the vocabulary list
// ---------------------------------------------------------------------------

describe('useSavedWords', () => {
  it('loads the saved list under the current filter', async () => {
    const words = [savedWord('word-1'), savedWord('word-2')];
    mock(dictionaryListSavedWords).mockResolvedValue(words);
    await useSavedWords.getState().load('doc-1');
    expect(dictionaryListSavedWords).toHaveBeenCalledWith({ filter: 'all', documentId: 'doc-1' });
    expect(useSavedWords.getState().words).toEqual(words);
    expect(useSavedWords.getState().error).toBeNull();
  });

  it('a load failure sets the error', async () => {
    mock(dictionaryListSavedWords).mockRejectedValue(new Error('read failed'));
    await useSavedWords.getState().load('doc-1');
    expect(useSavedWords.getState().error).toBe('read failed');
  });

  it('save appends the created word to the list', async () => {
    const created = savedWord('word-9', { headword: 'ephemeral' });
    mock(dictionarySaveWord).mockResolvedValue(created);
    const result = await useSavedWords
      .getState()
      .save({ headword: 'ephemeral', lemma: 'ephemeral' });
    expect(result.id).toBe('word-9');
    expect(useSavedWords.getState().words.map((w) => w.id)).toEqual(['word-9']);
  });

  it('remove deletes the word from the list', async () => {
    useSavedWords.setState({ words: [savedWord('word-1'), savedWord('word-2')] });
    mock(dictionaryDeleteSavedWord).mockResolvedValue(undefined);
    await useSavedWords.getState().remove('word-1');
    expect(dictionaryDeleteSavedWord).toHaveBeenCalledWith({ id: 'word-1' });
    expect(useSavedWords.getState().words.map((w) => w.id)).toEqual(['word-2']);
  });

  it('toggleStar flips the star and updates the list', async () => {
    useSavedWords.setState({ words: [savedWord('word-1', { starred: false })] });
    mock(dictionarySetSavedWordStarred).mockResolvedValue(savedWord('word-1', { starred: true }));
    const starred = await useSavedWords.getState().toggleStar('word-1');
    expect(starred).toBe(true);
    expect(useSavedWords.getState().words[0].starred).toBe(true);
  });

  it('toggleStar throws for an unknown word instead of guessing', async () => {
    useSavedWords.setState({ words: [] });
    await expect(useSavedWords.getState().toggleStar('nope')).rejects.toThrow(/Not found/);
    expect(dictionarySetSavedWordStarred).not.toHaveBeenCalled();
  });

  it('setNote edits the note in place', async () => {
    useSavedWords.setState({ words: [savedWord('word-1', { note: '' })] });
    mock(dictionarySetSavedWordNote).mockResolvedValue(savedWord('word-1', { note: 'revised' }));
    await useSavedWords.getState().setNote('word-1', 'revised');
    expect(useSavedWords.getState().words[0].note).toBe('revised');
  });

  it('setFilter changes the filter the next load applies', () => {
    useSavedWords.getState().setFilter('starred' as SavedWordFilter);
    expect(useSavedWords.getState().filter).toBe('starred');
  });
});

// ---------------------------------------------------------------------------
// Deck and card management on the study store
//
// These actions exist so a reader can build and maintain a deck without leaving
// the app. Each one is worth a test because each one crosses the IPC boundary
// and a wrong argument shape fails silently at the Rust side rather than loudly.
// ---------------------------------------------------------------------------

describe('useStudy deck management', () => {
  it('exportAnki returns the serialised deck and names the deck it asked for', async () => {
    mock(dictionaryExportAnki).mockResolvedValue('front\tback\ttags\npresent\ta gift\t');
    const tsv = await useStudy.getState().exportAnki('deck-1');
    expect(dictionaryExportAnki).toHaveBeenCalledWith({ deckId: 'deck-1' });
    expect(tsv).toContain('present');
  });

  it('importAnki reports how many cards were taken, not just that it ran', async () => {
    // The count is the whole point: a reader exporting two hundred cards needs to
    // learn that three did not make it.
    mock(dictionaryImportAnki).mockResolvedValue(197);
    const imported = await useStudy.getState().importAnki('deck-1', 'front\tback\ttags');
    expect(dictionaryImportAnki).toHaveBeenCalledWith({
      deckId: 'deck-1',
      tsv: 'front\tback\ttags',
    });
    expect(imported).toBe(197);
  });

  it('createDeck adopts the deck the backend made, including its generated id', async () => {
    mock(dictionaryCreateDeck).mockResolvedValue({
      id: 'deck-9',
      name: 'Biology',
      source: 'saved_words',
      created_at: '2026-01-01T00:00:00Z',
    });
    const deck = await useStudy.getState().createDeck('Biology', 'saved_words');
    expect(deck?.id).toBe('deck-9');
    expect(useStudy.getState().decks).toContainEqual(deck);
  });

  it('deleteDeck asks the backend to delete, not just to forget the deck', async () => {
    // Dropping the row locally without the delete would leave the deck and all
    // its cards on disk, invisible until the next launch restored the list.
    useStudy.setState({ decks: [], activeDeckId: null });
    await useStudy.getState().deleteDeck('deck-1');
    expect(dictionaryDeleteDeck).toHaveBeenCalledWith({ id: 'deck-1' });
  });

  it('deleteDeck drops the deck from the list rather than leaving a dead one', async () => {
    const decks = [
      { id: 'deck-1', name: 'One', source: 'manual', created_at: '2026-01-01T00:00:00Z' },
      { id: 'deck-2', name: 'Two', source: 'manual', created_at: '2026-01-01T00:00:00Z' },
    ];
    useStudy.setState({ decks, activeDeckId: null });
    await useStudy.getState().deleteDeck('deck-1');
    expect(useStudy.getState().decks.map((d) => d.id)).toEqual(['deck-2']);
  });

  it('deleteDeck also clears the active deck when it deleted the active one', async () => {
    const decks = [
      { id: 'deck-1', name: 'One', source: 'manual', created_at: '2026-01-01T00:00:00Z' },
    ];
    useStudy.setState({ decks, activeDeckId: 'deck-1' });
    await useStudy.getState().deleteDeck('deck-1');
    expect(useStudy.getState().activeDeckId).toBeNull();
  });

  it('createCard sends a front and a back, defaulting the back to empty', async () => {
    mock(dictionaryCreateCard).mockResolvedValue(card('card-5'));
    await useStudy.getState().createCard('deck-1', 'present');
    // `kind` is always sent, defaulting to basic, rather than left to the Rust
    // side: a card's kind decides how it renders, and an omitted field would
    // depend on the backend's own default rather than on a stated intent.
    expect(dictionaryCreateCard).toHaveBeenCalledWith({
      params: { deck_id: 'deck-1', front: 'present', back: '', kind: 'basic' },
    });
  });

  it('makeCardFromWord builds a card from a saved word in a chosen deck', async () => {
    mock(dictionaryMakeCardFromWord).mockResolvedValue(card('card-6'));
    await useStudy.getState().makeCardFromWord('word-1', 'deck-1');
    expect(dictionaryMakeCardFromWord).toHaveBeenCalledWith({
      savedWordId: 'word-1',
      deckId: 'deck-1',
    });
  });

  it('suspendCard stops a card being shown without deleting its scheduling state', async () => {
    mock(dictionarySetCardSuspended).mockResolvedValue(card('card-1', { suspended: true }));
    await useStudy.getState().suspendCard('card-1', true);
    expect(dictionarySetCardSuspended).toHaveBeenCalledWith({ id: 'card-1', suspended: true });
  });

  it('a createDeck failure surfaces in error rather than throwing at the caller', async () => {
    // The panel shows this inline. A rejected promise here would need a try/catch
    // in every handler, and the first one that forgot it would be an unhandled
    // rejection in the console instead of a message in front of the reader.
    mock(dictionaryCreateDeck).mockRejectedValue(new Error('Database is locked'));
    await expect(useStudy.getState().createDeck('Biology', 'manual')).resolves.toBeUndefined();
    expect(useStudy.getState().error).toMatch(/locked/);
  });
});

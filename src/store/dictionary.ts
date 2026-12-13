/**
 * The dictionary Zustand stores: lookup, study and saved words.
 *
 * Three stores in ONE file, not three. They share a file the way the three
 * panels share a screen: the lookup popover, the study screen and the saved
 * list are one feature with three surfaces, and three near-identical files
 * would mean three copies of the `isBrowserOnly` convention, the loading/error
 * shape and the action style to keep in sync. One file with three clearly
 * marked sections keeps the seams visible.
 *
 * The shape follows `useLibrary`: a store holding loaded data, `isLoading`,
 * `error`, an `isBrowserOnly` flag, and explicit actions that call the API
 * layer. The API wrappers in `@/lib/dictionaryApi` carry the boundary
 * validation; these stores carry only session state and never touch `invoke`.
 *
 * `isBrowserOnly` is initialised from `isTauri()` and never flips mid-session:
 * the Rust core either exists when the page loads or it does not, and a panel
 * that changes its mind about durability mid-read is worse than one that is
 * honest from the start.
 */

import { create } from 'zustand';
import {
  dictionaryCreateDeck,
  dictionaryCreateCard,
  dictionaryDeckStats,
  dictionaryDeleteDeck,
  dictionaryDeleteSavedWord,
  dictionaryDueCards,
  dictionaryExportAnki,
  dictionaryImportAnki,
  dictionaryListDecks,
  dictionaryListHistory,
  dictionaryListPacks,
  dictionaryListSavedWords,
  dictionaryLookup,
  dictionaryMakeCardFromWord,
  dictionaryRecordLookup,
  dictionaryReviewCard,
  dictionarySaveWord,
  dictionarySetCardSuspended,
  dictionarySetSavedWordNote,
  dictionarySetSavedWordStarred,
} from '@/lib/dictionaryApi';
import { isTauri } from '@/lib/api';
import type {
  Card,
  Deck,
  DeckStats,
  DictionaryHistoryEntry,
  DictionaryPack,
  LookupResult,
  SavedWord,
  SavedWordFilter,
} from '@/lib/dictionary';

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ---------------------------------------------------------------------------
// useDictionary — the lookup surface
// ---------------------------------------------------------------------------

export interface DictionaryState {
  /** The most recent lookup result, found or not. */
  result: LookupResult | null;
  /** The installed dictionary packs, for the picker. */
  packs: DictionaryPack[];
  /** The reader's lookup history, most recent first. */
  history: DictionaryHistoryEntry[];
  /**
   * The session's favorite words (feature 439), normalised lowercase.
   *
   * In-memory on purpose: durable favorites already exist as the starred
   * flag on saved words, and this set is the quick star for the current
   * session's lookups. It is keyed by the headword as the reader met it,
   * normalised so the same word starred from two lookups is one favorite.
   */
  favorites: ReadonlySet<string>;
  isLoading: boolean;
  error: string | null;
  isBrowserOnly: boolean;

  /**
   * Looks a term up. The result is set whether or not anything was found: a miss
   * is a normal outcome and must not set `error`.
   *
   * Guards against a stale response overwriting a newer one. A reader
   * double-clicking two words quickly fires two lookups; whichever request
   * resolved last would win without this, and the popover would show the first
   * word's definition under the second word's selection. A monotonically
   * increasing request token is bumped on every call, and only a response whose
   * token is still the latest is applied.
   */
  lookup: (term: string, language?: string) => Promise<void>;
  loadPacks: () => Promise<void>;
  loadHistory: () => Promise<void>;
  /**
   * Records a lookup in the history without a round trip.
   *
   * The backend is still told - fire-and-forget - so the desktop history is
   * complete, but the list the reader is looking at updates from this call
   * rather than waiting for a refresh.
   */
  recordLookup: (headword: string, found: boolean) => void;
  /** Stars or unstars a headword; returns the new state (feature 439). */
  toggleFavorite: (headword: string) => boolean;
  isFavorite: (headword: string) => boolean;
}

/**
 * The latest lookup's request token. Module-level rather than in the store: it
 * is a guard against races, not state the UI renders, and keeping it out of the
 * store avoids a re-render per lookup.
 */
let lookupToken = 0;

export const useDictionary = create<DictionaryState>()((set, get) => ({
  result: null,
  packs: [],
  history: [],
  favorites: new Set<string>(),
  isLoading: false,
  error: null,
  isBrowserOnly: !isTauri(),

  lookup: async (term, language = 'en') => {
    const token = ++lookupToken;
    set({ isLoading: true });
    try {
      const result = await dictionaryLookup({ term, language });
      // Only the newest lookup may write. A stale response is dropped, not
      // queued: the reader has already moved on to the next word.
      if (token === lookupToken) {
        set({ result, isLoading: false });
      }
    } catch (e) {
      if (token === lookupToken) {
        set({ error: message(e), isLoading: false });
      }
    }
  },

  loadPacks: async () => {
    set({ isLoading: true, error: null });
    try {
      const packs = await dictionaryListPacks();
      set({ packs, isLoading: false });
    } catch (e) {
      set({ error: message(e), isLoading: false });
    }
  },

  loadHistory: async () => {
    try {
      const history = await dictionaryListHistory({ limit: 50 });
      set({ history });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  recordLookup: (headword, found) => {
    const entry: DictionaryHistoryEntry = {
      id: `local-${Date.now().toString(36)}-${headword}`,
      headword,
      found,
      looked_up_at: new Date().toISOString(),
    };
    // Newest first, capped so a long session cannot grow the list without end.
    set({ history: [entry, ...get().history].slice(0, 200) });
    // Fire-and-forget: the desktop history is completed in the background, and
    // a lost record is not worth interrupting the reader over.
    void dictionaryRecordLookup({ headword, found }).catch(() => {});
  },

  toggleFavorite: (headword) => {
    const key = headword.trim().toLowerCase();
    if (key === '') return false;
    const next = new Set(get().favorites);
    if (next.has(key)) {
      next.delete(key);
      set({ favorites: next });
      return false;
    }
    next.add(key);
    set({ favorites: next });
    return true;
  },

  isFavorite: (headword) => get().favorites.has(headword.trim().toLowerCase()),
}));

// ---------------------------------------------------------------------------
// useStudy — the flashcard surface
// ---------------------------------------------------------------------------

export interface StudyState {
  decks: Deck[];
  /** The deck being studied, or null before a session starts. */
  activeDeckId: string | null;
  /** The queue of due cards for the active deck. */
  dueCards: Card[];
  stats: DeckStats | null;
  /** The card currently being shown, or null when the deck is done. */
  reviewSession: Card | null;
  isLoading: boolean;
  error: string | null;
  isBrowserOnly: boolean;

  loadDecks: () => Promise<void>;
  /**
   * Starts a study session: loads the deck's due cards and shows the first one.
   * An empty queue is an empty session, not an error — the deck is simply done.
   */
  startSession: (deckId: string, limit?: number) => Promise<void>;
  loadStats: (deckId: string) => Promise<void>;
  /**
   * Grades the current card, advances to the next due card and refreshes the
   * stats from the response.
   *
   * The graded card is dropped from the queue locally — its interval just
   * advanced, so it is no longer due — and when the queue empties the backend
   * is re-read for a refill. A refill that comes back empty means the deck is
   * genuinely done and `reviewSession` becomes null, which is the empty state.
   */
  gradeCard: (grade: number) => Promise<void>;
  exportAnki: (deckId: string) => Promise<string>;
  importAnki: (deckId: string, tsv: string) => Promise<number>;
  /**
   * Creates a deck and adopts it into the list.
   *
   * Resolves to `undefined` on failure, with the reason in `error`. The return
   * is nullable because a deck that failed to be created does not exist, and a
   * `Promise<Deck>` would make the caller act on a deck the backend never made.
   */
  createDeck: (name: string, source: string) => Promise<Deck | undefined>;
  deleteDeck: (deckId: string) => Promise<void>;
  createCard: (deckId: string, front: string, back?: string, kind?: Card['kind']) => Promise<Card>;
  makeCardFromWord: (savedWordId: string, deckId: string) => Promise<Card>;
  suspendCard: (cardId: string, suspended: boolean) => Promise<void>;
}

export const useStudy = create<StudyState>()((set, get) => ({
  decks: [],
  activeDeckId: null,
  dueCards: [],
  stats: null,
  reviewSession: null,
  isLoading: false,
  error: null,
  isBrowserOnly: !isTauri(),

  loadDecks: async () => {
    set({ isLoading: true, error: null });
    try {
      const decks = await dictionaryListDecks();
      set({ decks, isLoading: false });
    } catch (e) {
      set({ error: message(e), isLoading: false });
    }
  },

  startSession: async (deckId, limit = 50) => {
    set({ isLoading: true, error: null, activeDeckId: deckId });
    try {
      const dueCards = await dictionaryDueCards({ deckId, limit });
      const stats = await dictionaryDeckStats({ deckId });
      set({
        dueCards,
        stats,
        reviewSession: dueCards[0] ?? null,
        isLoading: false,
      });
    } catch (e) {
      set({ error: message(e), isLoading: false });
    }
  },

  loadStats: async (deckId) => {
    try {
      const stats = await dictionaryDeckStats({ deckId });
      set({ stats });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  gradeCard: async (grade) => {
    const { reviewSession, dueCards, activeDeckId } = get();
    if (!reviewSession || !activeDeckId) return;
    try {
      await dictionaryReviewCard({ params: { card_id: reviewSession.id, grade } });

      // The graded card's interval advanced; it leaves the queue. The next card
      // becomes the session.
      const remaining = dueCards.filter((card) => card.id !== reviewSession.id);
      let queue = remaining;
      let session = remaining[0] ?? null;

      if (remaining.length === 0) {
        // The queue emptied: refill from the backend. An empty refill is the
        // deck's genuine 'done' state, not a failure.
        const fresh = await dictionaryDueCards({ deckId: activeDeckId, limit: 50 });
        queue = fresh;
        session = fresh[0] ?? null;
      }

      const stats = await dictionaryDeckStats({ deckId: activeDeckId });
      set({ dueCards: queue, reviewSession: session, stats });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  exportAnki: async (deckId) => dictionaryExportAnki({ deckId }),

  importAnki: async (deckId, tsv) => {
    const count = await dictionaryImportAnki({ deckId, tsv });
    return count;
  },

  createDeck: async (name, source) => {
    // Errors land in state rather than rejecting, matching every other action
    // here. A rejection would need a try/catch in each of the three callers,
    // and the first one that forgot it shows the reader an unhandled rejection
    // in a console instead of a message.
    try {
      const deck = await dictionaryCreateDeck({ name, source });
      set({ decks: [...get().decks, deck], error: null });
      return deck;
    } catch (e) {
      set({ error: message(e) });
      return undefined;
    }
  },

  deleteDeck: async (deckId) => {
    await dictionaryDeleteDeck({ id: deckId });
    set({
      decks: get().decks.filter((deck) => deck.id !== deckId),
      // Deleting the deck a session is running must also end that session.
      // Leaving `activeDeckId` pointing at a deck that no longer exists is the
      // kind of state nothing can reach and nothing recovers from: the study
      // panel asks a backend for cards in a deck that was deleted, and every
      // subsequent call fails for a reason the reader cannot act on.
      activeDeckId: get().activeDeckId === deckId ? null : get().activeDeckId,
      dueCards: get().activeDeckId === deckId ? [] : get().dueCards,
      reviewSession: get().activeDeckId === deckId ? null : get().reviewSession,
    });
  },

  createCard: async (deckId, front, back = '', kind = 'basic') => {
    const card = await dictionaryCreateCard({ params: { deck_id: deckId, front, back, kind } });
    return card;
  },

  makeCardFromWord: async (savedWordId, deckId) => {
    const card = await dictionaryMakeCardFromWord({ savedWordId, deckId });
    return card;
  },

  suspendCard: async (cardId, suspended) => {
    await dictionarySetCardSuspended({ id: cardId, suspended });
  },
}));

// ---------------------------------------------------------------------------
// useSavedWords — the vocabulary list
// ---------------------------------------------------------------------------

export interface SavedWordsState {
  words: SavedWord[];
  filter: SavedWordFilter;
  isLoading: boolean;
  error: string | null;
  isBrowserOnly: boolean;

  /**
   * Loads the saved list under the current filter.
   *
   * `documentId` is passed straight through: the `'document'` filter is only
   * meaningful for the document the reader is looking at, and the store does
   * not know which one that is. An empty string selects the filed words.
   */
  load: (documentId?: string) => Promise<void>;
  setFilter: (filter: SavedWordFilter) => void;
  save: (params: Parameters<typeof dictionarySaveWord>[0]['params']) => Promise<SavedWord>;
  remove: (id: string) => Promise<void>;
  /** Flips the star and reports the new state. The star button's handler. */
  toggleStar: (id: string) => Promise<boolean>;
  setNote: (id: string, note: string) => Promise<void>;
}

export const useSavedWords = create<SavedWordsState>()((set, get) => ({
  words: [],
  filter: 'all',
  isLoading: false,
  error: null,
  isBrowserOnly: !isTauri(),

  load: async (documentId = '') => {
    const { filter } = get();
    set({ isLoading: true, error: null });
    try {
      const words = await dictionaryListSavedWords({ filter, documentId });
      set({ words, isLoading: false });
    } catch (e) {
      set({ error: message(e), isLoading: false });
    }
  },

  setFilter: (filter) => set({ filter }),

  save: async (params) => {
    const created = await dictionarySaveWord({ params });
    set({ words: [...get().words, created] });
    return created;
  },

  remove: async (id) => {
    await dictionaryDeleteSavedWord({ id });
    set({ words: get().words.filter((word) => word.id !== id) });
  },

  toggleStar: async (id) => {
    const word = get().words.find((w) => w.id === id);
    if (!word) throw new Error(`Not found: saved word ${id}`);
    const updated = await dictionarySetSavedWordStarred({ id, starred: !word.starred });
    set({ words: get().words.map((w) => (w.id === id ? updated : w)) });
    return updated.starred;
  },

  setNote: async (id, note) => {
    const updated = await dictionarySetSavedWordNote({ id, note });
    set({ words: get().words.map((w) => (w.id === id ? updated : w)) });
  },
}));

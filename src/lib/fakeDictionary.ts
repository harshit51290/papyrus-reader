/**
 * Browser-side stand-ins for the dictionary commands (features 361–382, 391–399, 401–412, 413–432, 442–445).
 *
 * Same reasoning as `fakeAnnotations` and `fakeBookmarks`: the reader runs in a
 * plain browser via the Vite dev server — which is how the Playwright suite drives
 * it — where the Rust core is absent and every dictionary call would reject. A
 * reader who opens a PDF in a browser would get a lookup that throws and a study
 * screen that stays empty.
 *
 * These stores keep the whole feature exercisable without a backend: the same UI
 * code paths run, the same filters and review flow work, and the only thing
 * missing is durability. `isBrowserOnly` marks the panel so nobody mistakes a
 * session's words and cards for saved ones.
 *
 * The one command that is deliberately an honest miss is the lookup itself. The
 * browser holds pack *metadata* but no entries — there is nothing to search — so
 * `fakeDictionaryLookup` returns `found: false` with empty definitions. A fake
 * definition that looks real is worse than an honest miss: the reader cannot tell
 * the difference, and a fabricated "definition" of a word they are reading is a
 * wrong answer dressed up as a right one.
 *
 * The module state is seeded from {@link fakeDictionaryState} at load, so the
 * browser immediately has real saved words and cards to show. Tests and fixtures
 * can `resetFakeDictionary` and `seedFakeDictionary` to take over.
 */

import type {
  Card,
  CardReview,
  CardWithHistory,
  CreateCardParams,
  Deck,
  DeckStats,
  DictionaryHistoryEntry,
  DictionaryPack,
  LookupResult,
  ReviewCardParams,
  SaveWordParams,
  SavedWord,
  SavedWordFilter,
} from '@/lib/dictionary';
import { fromAnkiTsv, isSavedWordFilter, normaliseHeadword, toAnkiTsv } from '@/lib/dictionary';

/** The live module state, seeded from {@link fakeDictionaryState} at load. */
let packs: DictionaryPack[] = [];
let savedWords: SavedWord[] = [];
let decks: Deck[] = [];
let cards: Card[] = [];
let reviews: CardReview[] = [];
let history: DictionaryHistoryEntry[] = [];

let sequence = 0;

/** A distinct id, since `crypto.randomUUID` is unavailable on insecure origins. */
function nextId(prefix: string): string {
  sequence += 1;
  return `local-${Date.now().toString(36)}-${prefix}-${sequence}`;
}

function now(): string {
  return new Date().toISOString();
}

function copy<T>(value: T): T {
  return structuredClone(value);
}

// ---------------------------------------------------------------------------
// The deterministic seed
// ---------------------------------------------------------------------------

/**
 * A fixed, self-contained dictionary state for the browser build.
 *
 * Deliberately deterministic — fixed ids, timestamps and values — so a test can
 * assert exactly what the browser path holds without mocking the clock. The live
 * module state is a deep copy of this, so mutating it never disturbs the seed.
 *
 * The data is shaped to exercise every filter and study path: a starred word, an
 * unreviewed word, a filed word, a deck with a mix of due and not-due cards, a
 * suspended card, and a history with both hits and misses.
 */
export function fakeDictionaryState(): {
  packs: DictionaryPack[];
  savedWords: SavedWord[];
  decks: Deck[];
  cards: Card[];
  reviews: CardReview[];
  history: DictionaryHistoryEntry[];
} {
  return copy({
    packs: [
      {
        id: 'pack-wordnet-en',
        language: 'en',
        name: 'WordNet 3.1 (English)',
        kind: 'wordnet',
        version: '3.1',
        entry_count: 117659,
        installed_at: '2026-01-01T00:00:00Z',
      },
      {
        id: 'pack-glossary-bio',
        language: 'en',
        name: 'Biology Glossary',
        kind: 'glossary',
        version: '1.0',
        entry_count: 1240,
        installed_at: '2026-01-02T00:00:00Z',
      },
    ],
    savedWords: [
      {
        id: 'word-1',
        headword: 'present',
        lemma: 'present',
        language: 'en',
        context: 'the present study examines…',
        document_id: 'doc-1',
        page_number: 12,
        note: 'common in academic text',
        starred: true,
        created_at: '2026-01-03T00:00:00Z',
        last_reviewed_at: '2026-01-10T00:00:00Z',
      },
      {
        id: 'word-2',
        headword: 'mitochondria',
        lemma: 'mitochondrion',
        language: 'en',
        context: 'the mitochondria is the powerhouse…',
        document_id: 'doc-1',
        page_number: 4,
        note: '',
        starred: false,
        created_at: '2026-01-04T00:00:00Z',
        last_reviewed_at: null,
      },
      {
        id: 'word-3',
        headword: 'serendipity',
        lemma: 'serendipity',
        language: 'en',
        context: '',
        document_id: '',
        page_number: 0,
        note: '',
        starred: false,
        created_at: '2026-01-05T00:00:00Z',
        last_reviewed_at: null,
      },
    ],
    decks: [
      { id: 'deck-1', name: 'Default', source: 'manual', created_at: '2026-01-03T00:00:00Z' },
      { id: 'deck-2', name: 'Biology', source: 'saved_words', created_at: '2026-01-04T00:00:00Z' },
    ],
    cards: [
      {
        id: 'card-1',
        deck_id: 'deck-1',
        saved_word_id: 'word-1',
        front: 'present',
        back: 'to give formally; a gift',
        kind: 'basic',
        audio_key: '',
        image_ref: '',
        tags: 'vocab',
        ease: 2.5,
        interval_days: 0,
        repetitions: 0,
        lapses: 0,
        due_at: '2026-01-01T00:00:00Z',
        last_reviewed_at: null,
        suspended: false,
        created_at: '2026-01-03T00:00:00Z',
      },
      {
        id: 'card-2',
        deck_id: 'deck-1',
        saved_word_id: 'word-2',
        front: 'mitochondria',
        back: 'the powerhouse of the cell',
        kind: 'basic',
        audio_key: '',
        image_ref: '',
        tags: 'biology',
        ease: 2.5,
        interval_days: 3,
        repetitions: 2,
        lapses: 0,
        due_at: '2026-01-01T00:00:00Z',
        last_reviewed_at: '2026-01-10T00:00:00Z',
        suspended: false,
        created_at: '2026-01-04T00:00:00Z',
      },
      {
        id: 'card-3',
        deck_id: 'deck-2',
        saved_word_id: 'word-1',
        front: 'the {{c1::present}} study',
        back: 'present',
        kind: 'cloze',
        audio_key: '',
        image_ref: '',
        tags: '',
        ease: 2.3,
        interval_days: 6,
        repetitions: 3,
        lapses: 1,
        due_at: '2026-01-01T00:00:00Z',
        last_reviewed_at: '2026-01-11T00:00:00Z',
        suspended: false,
        created_at: '2026-01-04T00:00:00Z',
      },
      {
        id: 'card-4',
        deck_id: 'deck-2',
        saved_word_id: 'word-3',
        front: 'serendipity',
        back: 'a fortunate accident',
        kind: 'basic',
        audio_key: '',
        image_ref: '',
        tags: '',
        ease: 2.5,
        interval_days: 10,
        repetitions: 4,
        lapses: 0,
        due_at: '2099-01-01T00:00:00Z',
        last_reviewed_at: '2026-01-12T00:00:00Z',
        suspended: true,
        created_at: '2026-01-05T00:00:00Z',
      },
    ],
    reviews: [
      {
        id: 'rev-1',
        card_id: 'card-2',
        grade: 4,
        reviewed_at: '2026-01-10T00:00:00Z',
        ease_after: 2.5,
        interval_after: 3,
      },
      {
        id: 'rev-2',
        card_id: 'card-3',
        grade: 3,
        reviewed_at: '2026-01-11T00:00:00Z',
        ease_after: 2.3,
        interval_after: 6,
      },
    ],
    history: [
      { id: 'hist-1', headword: 'present', found: true, looked_up_at: '2026-01-12T00:00:00Z' },
      { id: 'hist-2', headword: 'mitochondria', found: true, looked_up_at: '2026-01-11T00:00:00Z' },
      { id: 'hist-3', headword: 'seperate', found: false, looked_up_at: '2026-01-10T00:00:00Z' },
    ],
  });
}

/** Seeds the module state from a state object, replacing whatever was there. */
export function seedFakeDictionary(
  state: ReturnType<typeof fakeDictionaryState> = fakeDictionaryState(),
): void {
  packs = copy(state.packs);
  savedWords = copy(state.savedWords);
  decks = copy(state.decks);
  cards = copy(state.cards);
  reviews = copy(state.reviews);
  history = copy(state.history);
}

/** Clears every store. Used by tests between cases. */
export function resetFakeDictionary(): void {
  packs = [];
  savedWords = [];
  decks = [];
  cards = [];
  reviews = [];
  history = [];
  sequence = 0;
}

// Seed the browser session so the feature has real data from the first frame.
seedFakeDictionary();

// ---------------------------------------------------------------------------
// Lookup and packs (features 361, 362, 438, 442–444)
// ---------------------------------------------------------------------------

/**
 * The honest browser lookup: always a miss.
 *
 * The browser holds pack metadata but no entries, so there is nothing to search.
 * Returning `found: false` with empty definitions is the truth; a fabricated
 * definition would be a wrong answer the reader cannot detect.
 */
export const fakeDictionaryLookup = async (
  term: string,
  _language: string,
): Promise<LookupResult> => ({
  query: term,
  lemma: term.trim().toLowerCase(),
  definitions: [],
  suggestions: [],
  found: false,
});

export const fakeDictionaryListPacks = async (): Promise<DictionaryPack[]> => copy(packs);

/**
 * Records a lookup in the history, newest first.
 *
 * The browser path appends locally so the history list updates without a round
 * trip — the same rule the store's `recordLookup` follows.
 */
export const fakeDictionaryRecordLookup = async (
  headword: string,
  found: boolean,
): Promise<void> => {
  history.unshift({ id: nextId('hist'), headword, found, looked_up_at: now() });
  if (history.length > 200) history.length = 200;
};

export const fakeDictionaryListHistory = async (limit = 50): Promise<DictionaryHistoryEntry[]> => {
  const capped = Math.min(Math.max(limit, 1), 200);
  return copy(history.slice(0, capped));
};

/**
 * Pattern search over the dictionary.
 *
 * The browser holds no entries, so every kind returns an empty list — an honest
 * "nothing to search" rather than a guess.
 */
export const fakeDictionaryMatch = async (
  _kind: string,
  _pattern: string,
  _limit: number,
): Promise<string[]> => [];

// ---------------------------------------------------------------------------
// Saved words (features 399, 400, 401)
// ---------------------------------------------------------------------------

export const fakeDictionarySaveWord = async (params: SaveWordParams): Promise<SavedWord> => {
  const word: SavedWord = {
    id: nextId('word'),
    headword: normaliseHeadword(params.headword),
    lemma: params.lemma.trim().toLowerCase() || params.headword.trim().toLowerCase(),
    language: params.language ?? 'en',
    context: params.context ?? '',
    document_id: params.document_id ?? '',
    page_number: params.page_number ?? 0,
    note: params.note ?? '',
    starred: params.starred ?? false,
    created_at: now(),
    last_reviewed_at: null,
  };
  savedWords.push(word);
  return copy(word);
};

export const fakeDictionaryListSavedWords = async (
  filter: SavedWordFilter,
  documentId: string,
): Promise<SavedWord[]> => {
  if (!isSavedWordFilter(filter)) {
    throw new Error(
      `Invalid argument: filter ${JSON.stringify(filter)} is not a saved-word filter`,
    );
  }
  const matched = savedWords.filter((w) => {
    switch (filter) {
      case 'starred':
        return w.starred;
      case 'document':
        return w.document_id === documentId;
      case 'unreviewed':
        return w.last_reviewed_at === null;
      default:
        return true;
    }
  });
  return copy(matched);
};

export const fakeDictionaryDeleteSavedWord = async (id: string): Promise<void> => {
  const index = savedWords.findIndex((w) => w.id === id);
  if (index >= 0) savedWords.splice(index, 1);
  // Cards referencing the word are left alone: losing a word must not silently
  // delete the flashcards the reader built from it.
};

export const fakeDictionarySetSavedWordStarred = async (
  id: string,
  starred: boolean,
): Promise<SavedWord> => {
  const found = savedWords.find((w) => w.id === id);
  if (!found) throw new Error(`Not found: saved word ${id}`);
  found.starred = starred;
  return copy(found);
};

export const fakeDictionarySetSavedWordNote = async (
  id: string,
  note: string,
): Promise<SavedWord> => {
  const found = savedWords.find((w) => w.id === id);
  if (!found) throw new Error(`Not found: saved word ${id}`);
  found.note = note;
  return copy(found);
};

// ---------------------------------------------------------------------------
// Decks and cards (features 761, 762)
// ---------------------------------------------------------------------------

export const fakeDictionaryListDecks = async (): Promise<Deck[]> => copy(decks);

export const fakeDictionaryCreateDeck = async (name: string, source: string): Promise<Deck> => {
  const deck: Deck = { id: nextId('deck'), name, source, created_at: now() };
  decks.push(deck);
  return copy(deck);
};

export const fakeDictionaryDeleteDeck = async (id: string): Promise<void> => {
  const index = decks.findIndex((d) => d.id === id);
  if (index >= 0) decks.splice(index, 1);
  // The deck's cards go with it; saved words stay.
  cards = cards.filter((c) => c.deck_id !== id);
  reviews = reviews.filter((r) => cards.some((c) => c.id === r.card_id));
};

export const fakeDictionaryCreateCard = async (params: CreateCardParams): Promise<Card> => {
  const card: Card = {
    id: nextId('card'),
    deck_id: params.deck_id,
    saved_word_id: params.saved_word_id ?? '',
    front: params.front,
    back: params.back ?? '',
    kind: params.kind ?? 'basic',
    audio_key: params.audio_key ?? '',
    image_ref: params.image_ref ?? '',
    tags: params.tags ?? '',
    ease: 2.5,
    interval_days: 0,
    repetitions: 0,
    lapses: 0,
    due_at: now(),
    last_reviewed_at: null,
    suspended: false,
    created_at: now(),
  };
  cards.push(card);
  return copy(card);
};

export const fakeDictionaryListCards = async (deckId: string): Promise<Card[]> =>
  copy(cards.filter((c) => c.deck_id === deckId));

/** Cards due now or overdue, not suspended, soonest due first. */
export const fakeDictionaryDueCards = async (deckId: string, limit = 50): Promise<Card[]> => {
  const nowMs = Date.now();
  const due = cards
    .filter((c) => c.deck_id === deckId && !c.suspended && Date.parse(c.due_at) <= nowMs)
    .sort((a, b) => a.due_at.localeCompare(b.due_at) || a.id.localeCompare(b.id));
  return copy(due.slice(0, Math.max(limit, 1)));
};

/**
 * Applies a minimal SM-2-like schedule and records the review.
 *
 * Not the real scheduler — the Rust side owns that — but it has to move a card
 * out of the due queue when graded and back in when failed, or the browser
 * review flow cannot be exercised.
 */
export const fakeDictionaryReviewCard = async (params: ReviewCardParams): Promise<Card> => {
  const found = cards.find((c) => c.id === params.card_id);
  if (!found) throw new Error(`Not found: card ${params.card_id}`);

  const grade = params.grade;
  const ease =
    Math.round(Math.max(1.3, found.ease + (grade >= 4 ? 0.1 : grade <= 1 ? -0.2 : 0)) * 100) / 100;
  const interval_days =
    grade <= 1 ? 0 : Math.max(1, found.interval_days + (grade >= 4 ? 2 : grade === 3 ? 1 : 0));
  const lapses = found.lapses + (grade <= 1 && found.repetitions > 0 ? 1 : 0);
  const due_at =
    interval_days === 0 ? now() : new Date(Date.now() + interval_days * 86_400_000).toISOString();

  const updated: Card = {
    ...found,
    ease,
    interval_days,
    repetitions: found.repetitions + 1,
    lapses,
    due_at,
    last_reviewed_at: now(),
  };
  const index = cards.findIndex((c) => c.id === found.id);
  cards[index] = updated;

  reviews.push({
    id: nextId('rev'),
    card_id: found.id,
    grade,
    reviewed_at: now(),
    ease_after: ease,
    interval_after: interval_days,
  });

  return copy(updated);
};

export const fakeDictionaryCardWithHistory = async (id: string): Promise<CardWithHistory> => {
  const card = cards.find((c) => c.id === id);
  if (!card) throw new Error(`Not found: card ${id}`);
  const cardHistory = reviews
    .filter((r) => r.card_id === id)
    .sort((a, b) => b.reviewed_at.localeCompare(a.reviewed_at));
  return { card: copy(card), history: copy(cardHistory) };
};

export const fakeDictionarySetCardSuspended = async (
  id: string,
  suspended: boolean,
): Promise<Card> => {
  const found = cards.find((c) => c.id === id);
  if (!found) throw new Error(`Not found: card ${id}`);
  found.suspended = suspended;
  return copy(found);
};

export const fakeDictionaryDeckStats = async (deckId: string): Promise<DeckStats> => {
  const deckCards = cards.filter((c) => c.deck_id === deckId);
  const nowMs = Date.now();
  const due_now = deckCards.filter((c) => !c.suspended && Date.parse(c.due_at) <= nowMs).length;
  const suspended = deckCards.filter((c) => c.suspended).length;
  const seen = deckCards.filter((c) => c.last_reviewed_at !== null).length;
  return {
    deck_id: deckId,
    total: deckCards.length,
    due_now,
    new_cards: deckCards.length - seen,
    learning: seen,
    mature: 0,
    suspended,
    seen,
  };
};

export const fakeDictionaryExportAnki = async (deckId: string): Promise<string> =>
  toAnkiTsv(cards.filter((c) => c.deck_id === deckId)).tsv;

export const fakeDictionaryImportAnki = async (deckId: string, tsv: string): Promise<number> => {
  const imported = fromAnkiTsv(tsv).cards;
  for (const row of imported) {
    cards.push({
      id: nextId('card'),
      deck_id: deckId,
      saved_word_id: '',
      front: row.front,
      back: row.back,
      kind: 'basic',
      audio_key: '',
      image_ref: '',
      tags: row.tags,
      ease: 2.5,
      interval_days: 0,
      repetitions: 0,
      lapses: 0,
      due_at: now(),
      last_reviewed_at: null,
      suspended: false,
      created_at: now(),
    });
  }
  return imported.length;
};

export const fakeDictionaryMakeCardFromWord = async (
  savedWordId: string,
  deckId: string,
): Promise<Card> => {
  const word = savedWords.find((w) => w.id === savedWordId);
  if (!word) throw new Error(`Not found: saved word ${savedWordId}`);
  return fakeDictionaryCreateCard({
    deck_id: deckId,
    saved_word_id: savedWordId,
    front: word.headword,
    back: word.context,
    kind: 'basic',
  });
};

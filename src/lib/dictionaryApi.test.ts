/**
 * The dictionary IPC wrappers.
 *
 * The wrappers are the seam between the UI and the Rust core, so the tests pin
 * three things: each command is called with the name and argument shape the Rust
 * side pinned, every response is validated at the boundary rather than cast, and
 * the browser path resolves honestly instead of throwing.
 *
 * The IPC layer (`@tauri-apps/api/core`) is mocked; everything else — the
 * argument mapping, the fake fallbacks, the parsers — runs for real.
 */

import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  dictionaryLookup,
  dictionaryListPacks,
  dictionaryRecordLookup,
  dictionaryListHistory,
  dictionaryMatch,
  dictionarySaveWord,
  dictionaryListSavedWords,
  dictionaryDeleteSavedWord,
  dictionarySetSavedWordStarred,
  dictionarySetSavedWordNote,
  dictionaryListDecks,
  dictionaryCreateDeck,
  dictionaryDeleteDeck,
  dictionaryCreateCard,
  dictionaryListCards,
  dictionaryDueCards,
  dictionaryReviewCard,
  dictionaryCardWithHistory,
  dictionarySetCardSuspended,
  dictionaryDeckStats,
  dictionaryExportAnki,
  dictionaryImportAnki,
  dictionaryMakeCardFromWord,
  parseCard,
} from '@/lib/dictionaryApi';
import { resetFakeDictionary, seedFakeDictionary } from '@/lib/fakeDictionary';
import type { SavedWordFilter } from '@/lib/dictionary';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

/** Flips the Tauri bridge detection the way a real Tauri window would. */
function setTauri(value: boolean): void {
  const target = window as unknown as Record<string, unknown>;
  if (value) target.__TAURI_INTERNALS__ = {};
  else delete target.__TAURI_INTERNALS__;
}

/** A minimal legal card payload, so a test only states what it overrides. */
function validCard(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'card-1',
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

const invokeMock = vi.mocked(invoke);

/** Asserts one wrapper call reaches `invoke` with the pinned command and args. */
async function expectInvoke(
  call: () => Promise<unknown>,
  cmd: string,
  args: Record<string, unknown>,
  response: unknown,
): Promise<void> {
  invokeMock.mockResolvedValueOnce(response);
  await call();
  expect(invokeMock).toHaveBeenCalledWith(cmd, args);
}

beforeEach(() => {
  invokeMock.mockReset();
  // Default to the desktop path. `afterEach` clears the flag, so a test that
  // wants the browser has to say so with setTauri(false) — otherwise a wrapper
  // correctly refusing to reach for an absent bridge would be reported as
  // "invoke was never called".
  setTauri(true);
});

afterEach(() => {
  setTauri(false);
  resetFakeDictionary();
});

// ---------------------------------------------------------------------------
// Command shapes — the name and argument shape the Rust side pinned
// ---------------------------------------------------------------------------

describe('lookup and packs', () => {
  it('calls dictionary_lookup with a term and a language', async () => {
    await expectInvoke(
      () => dictionaryLookup({ term: 'present', language: 'en' }),
      'dictionary_lookup',
      { term: 'present', language: 'en' },
      { query: 'present', lemma: 'present', definitions: [], suggestions: [], found: false },
    );
  });

  it('calls dictionary_list_packs with no arguments', async () => {
    await expectInvoke(() => dictionaryListPacks(), 'dictionary_list_packs', {}, []);
  });

  it('calls dictionary_record_lookup with a headword and a found flag', async () => {
    await expectInvoke(
      () => dictionaryRecordLookup({ headword: 'present', found: true }),
      'dictionary_record_lookup',
      { headword: 'present', found: true },
      undefined,
    );
  });

  it('calls dictionary_list_history with a limit', async () => {
    await expectInvoke(
      () => dictionaryListHistory({ limit: 25 }),
      'dictionary_list_history',
      { limit: 25 },
      [],
    );
  });

  it('calls dictionary_match with a kind, a pattern and a limit', async () => {
    await expectInvoke(
      () => dictionaryMatch({ kind: 'wildcard', pattern: 'd?ck', limit: 10 }),
      'dictionary_match',
      { kind: 'wildcard', pattern: 'd?ck', limit: 10 },
      [],
    );
  });
});

describe('saved words', () => {
  it('calls dictionary_save_word with one params object', async () => {
    await expectInvoke(
      () => dictionarySaveWord({ params: { headword: 'present', lemma: 'present' } }),
      'dictionary_save_word',
      { params: { headword: 'present', lemma: 'present' } },
      validSavedWord(),
    );
  });

  it('calls dictionary_list_saved_words with a filter and a document id', async () => {
    await expectInvoke(
      () => dictionaryListSavedWords({ filter: 'starred', documentId: 'doc-1' }),
      'dictionary_list_saved_words',
      { filter: 'starred', document_id: 'doc-1' },
      [],
    );
  });

  it('calls dictionary_delete_saved_word with an id', async () => {
    await expectInvoke(
      () => dictionaryDeleteSavedWord({ id: 'word-1' }),
      'dictionary_delete_saved_word',
      { id: 'word-1' },
      undefined,
    );
  });

  it('calls dictionary_set_saved_word_starred with an id and a boolean', async () => {
    await expectInvoke(
      () => dictionarySetSavedWordStarred({ id: 'word-1', starred: true }),
      'dictionary_set_saved_word_starred',
      { id: 'word-1', starred: true },
      validSavedWord(),
    );
  });

  it('calls dictionary_set_saved_word_note with an id and a note', async () => {
    await expectInvoke(
      () => dictionarySetSavedWordNote({ id: 'word-1', note: 'revised' }),
      'dictionary_set_saved_word_note',
      { id: 'word-1', note: 'revised' },
      validSavedWord(),
    );
  });
});

describe('decks and cards', () => {
  it('calls dictionary_list_decks with no arguments', async () => {
    await expectInvoke(() => dictionaryListDecks(), 'dictionary_list_decks', {}, []);
  });

  it('calls dictionary_create_deck with a name and a source', async () => {
    await expectInvoke(
      () => dictionaryCreateDeck({ name: 'Biology', source: 'saved_words' }),
      'dictionary_create_deck',
      { name: 'Biology', source: 'saved_words' },
      { id: 'deck-9', name: 'Biology', source: 'saved_words', created_at: '2026-01-01T00:00:00Z' },
    );
  });

  it('calls dictionary_delete_deck with an id', async () => {
    await expectInvoke(
      () => dictionaryDeleteDeck({ id: 'deck-1' }),
      'dictionary_delete_deck',
      { id: 'deck-1' },
      undefined,
    );
  });

  it('calls dictionary_create_card with one params object', async () => {
    await expectInvoke(
      () =>
        dictionaryCreateCard({ params: { deck_id: 'deck-1', front: 'present', back: 'a gift' } }),
      'dictionary_create_card',
      { params: { deck_id: 'deck-1', front: 'present', back: 'a gift' } },
      validCard(),
    );
  });

  it('calls dictionary_list_cards with a deck id', async () => {
    await expectInvoke(
      () => dictionaryListCards({ deckId: 'deck-1' }),
      'dictionary_list_cards',
      { deck_id: 'deck-1' },
      [],
    );
  });

  it('calls dictionary_due_cards with a deck id and a limit', async () => {
    await expectInvoke(
      () => dictionaryDueCards({ deckId: 'deck-1', limit: 20 }),
      'dictionary_due_cards',
      { deck_id: 'deck-1', limit: 20 },
      [],
    );
  });

  it('calls dictionary_review_card with one params object', async () => {
    await expectInvoke(
      () => dictionaryReviewCard({ params: { card_id: 'card-1', grade: 4 } }),
      'dictionary_review_card',
      { params: { card_id: 'card-1', grade: 4 } },
      validCard({ repetitions: 1, last_reviewed_at: '2026-01-02T00:00:00Z' }),
    );
  });

  it('calls dictionary_card_with_history with an id', async () => {
    await expectInvoke(
      () => dictionaryCardWithHistory({ id: 'card-1' }),
      'dictionary_card_with_history',
      { id: 'card-1' },
      { card: validCard(), history: [] },
    );
  });

  it('calls dictionary_set_card_suspended with an id and a boolean', async () => {
    await expectInvoke(
      () => dictionarySetCardSuspended({ id: 'card-1', suspended: true }),
      'dictionary_set_card_suspended',
      { id: 'card-1', suspended: true },
      validCard({ suspended: true }),
    );
  });

  it('calls dictionary_deck_stats with a deck id', async () => {
    await expectInvoke(
      () => dictionaryDeckStats({ deckId: 'deck-1' }),
      'dictionary_deck_stats',
      { deck_id: 'deck-1' },
      validStats(),
    );
  });

  it('calls dictionary_export_anki with a deck id and gets a string back', async () => {
    await expectInvoke(
      () => dictionaryExportAnki({ deckId: 'deck-1' }),
      'dictionary_export_anki',
      { deck_id: 'deck-1' },
      'front\tback\ttags',
    );
  });

  it('calls dictionary_import_anki with a deck id and tsv, and gets a count', async () => {
    await expectInvoke(
      () => dictionaryImportAnki({ deckId: 'deck-1', tsv: 'front\tback\ttags\nword\tdef\t' }),
      'dictionary_import_anki',
      { deck_id: 'deck-1', tsv: 'front\tback\ttags\nword\tdef\t' },
      1,
    );
  });

  it('calls dictionary_make_card_from_word with a saved word id and a deck id', async () => {
    await expectInvoke(
      () => dictionaryMakeCardFromWord({ savedWordId: 'word-1', deckId: 'deck-1' }),
      'dictionary_make_card_from_word',
      { saved_word_id: 'word-1', deck_id: 'deck-1' },
      validCard(),
    );
  });
});

// ---------------------------------------------------------------------------
// Boundary validation — unknown in, typed out, or a plain Error
// ---------------------------------------------------------------------------

describe('boundary validation', () => {
  it('throws on a card with an unknown kind instead of defaulting to basic', async () => {
    // A cloze card drawn as a basic card shows the answer on the front; a card
    // the renderer cannot classify is rejected rather than guessed at.
    setTauri(true);
    invokeMock.mockResolvedValue([validCard({ kind: 'bogus' })]);
    await expect(dictionaryListCards({ deckId: 'deck-1' })).rejects.toThrow(/unknown card kind/);
  });

  it('throws on a saved word with the wrong field type', async () => {
    setTauri(true);
    invokeMock.mockResolvedValue([{ ...validSavedWord(), starred: 'yes' }]);
    await expect(dictionaryListSavedWords({ filter: 'all', documentId: 'doc-1' })).rejects.toThrow(
      /starred must be a boolean/,
    );
  });

  it('throws on a lookup whose found flag is not a boolean', async () => {
    setTauri(true);
    invokeMock.mockResolvedValue({
      query: 'x',
      lemma: 'x',
      definitions: [],
      suggestions: [],
      found: 1,
    });
    await expect(dictionaryLookup({ term: 'x', language: 'en' })).rejects.toThrow(
      /found must be a boolean/,
    );
  });

  it('rejects an unknown saved-word filter instead of defaulting to all', async () => {
    // The filter crosses the boundary, so the guard runs on the way out: a
    // filter the reader did not choose would silently show the wrong list.
    setTauri(true);
    await expect(
      dictionaryListSavedWords({ filter: 'bogus' as SavedWordFilter, documentId: 'doc-1' }),
    ).rejects.toThrow(/unknown saved-word filter/);
  });

  it('accepts every legal card kind', () => {
    expect(parseCard(validCard({ kind: 'basic' })).kind).toBe('basic');
    expect(parseCard(validCard({ kind: 'cloze' })).kind).toBe('cloze');
    expect(parseCard(validCard({ kind: 'image_occlusion' })).kind).toBe('image_occlusion');
  });

  it('runs the guard in the parser too, so a single card is checked', () => {
    // Built by merge rather than cast: the payload is untrusted data arriving
    // over IPC, so it must be constructed as unknown and narrowed by the guard
    // rather than dressed up as a CardKind.
    const hostile = { ...validCard(), kind: 'reverse' };
    expect(() => parseCard(hostile)).toThrow(/unknown card kind/);
  });
});

// ---------------------------------------------------------------------------
// The browser path — honest, not throwing
// ---------------------------------------------------------------------------

describe('browser-only mode', () => {
  it('a lookup reports found: false with no fabricated definition', async () => {
    setTauri(false);
    const result = await dictionaryLookup({ term: 'present', language: 'en' });
    expect(result.found).toBe(false);
    expect(result.definitions).toEqual([]);
    expect(result.query).toBe('present');
  });

  it('never calls invoke in the browser', async () => {
    setTauri(false);
    await dictionaryListPacks();
    await dictionaryListDecks();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('returns empty lists when nothing is seeded', async () => {
    setTauri(false);
    resetFakeDictionary();
    expect(await dictionaryListPacks()).toEqual([]);
    expect(await dictionaryListDecks()).toEqual([]);
    expect(await dictionaryListCards({ deckId: 'deck-1' })).toEqual([]);
    expect(await dictionaryDueCards({ deckId: 'deck-1', limit: 50 })).toEqual([]);
    expect(await dictionaryListSavedWords({ filter: 'all', documentId: 'doc-1' })).toEqual([]);
  });

  it('shows the seeded saved words and cards the browser session starts with', async () => {
    setTauri(false);
    resetFakeDictionary();
    seedFakeDictionary();
    const words = await dictionaryListSavedWords({ filter: 'all', documentId: 'doc-1' });
    expect(words.map((w) => w.id)).toEqual(['word-1', 'word-2', 'word-3']);
    expect(await dictionaryListDecks()).toHaveLength(2);
    expect(await dictionaryListCards({ deckId: 'deck-1' })).toHaveLength(2);
  });

  it('filters saved words the way the Rust service does', async () => {
    setTauri(false);
    seedFakeDictionary();
    const starred = await dictionaryListSavedWords({ filter: 'starred', documentId: 'doc-1' });
    expect(starred.map((w) => w.id)).toEqual(['word-1']);

    const unreviewed = await dictionaryListSavedWords({
      filter: 'unreviewed',
      documentId: 'doc-1',
    });
    expect(unreviewed.map((w) => w.id)).toEqual(['word-2', 'word-3']);

    const inDoc = await dictionaryListSavedWords({ filter: 'document', documentId: 'doc-1' });
    expect(inDoc.map((w) => w.id)).toEqual(['word-1', 'word-2']);
  });

  it('a saved word joins the list in the browser session', async () => {
    setTauri(false);
    resetFakeDictionary();
    seedFakeDictionary();
    await dictionarySaveWord({ params: { headword: 'ephemeral', lemma: 'ephemeral' } });
    const words = await dictionaryListSavedWords({ filter: 'all', documentId: '' });
    // On the lemma, not the id: the id is generated per session, so asserting
    // on it would pin the id scheme rather than the behaviour.
    expect(words.map((w) => w.lemma)).toContain('ephemeral');
  });

  it('match returns an empty list in the browser — there are no entries to search', async () => {
    setTauri(false);
    expect(await dictionaryMatch({ kind: 'wildcard', pattern: 'pres*', limit: 10 })).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function validSavedWord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'word-1',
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

function validStats(): Record<string, unknown> {
  return {
    deck_id: 'deck-1',
    total: 2,
    due_now: 2,
    new_cards: 1,
    learning: 1,
    mature: 0,
    suspended: 0,
    seen: 1,
  };
}

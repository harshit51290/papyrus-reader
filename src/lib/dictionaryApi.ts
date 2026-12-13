/**
 * Typed wrappers over the dictionary and flashcard command surface.
 *
 * Three rules hold across every function here, and each one exists because the
 * alternative produces a bug nobody can see:
 *
 * 1. **Object arguments only.** These cross the IPC boundary, where argument
 *    order is invisible. `{ filter, document_id }` as two positionals is one
 *    reordering away from showing the reader a list they did not ask for.
 * 2. **Every response is `unknown` until parsed.** A field-by-field parser with a
 *    named error per field. A cast would move a malformed payload past the only
 *    place in the app that is still checking.
 * 3. **The browser path resolves honestly.** `npm run dev` and the Playwright
 *    suite run with no Rust core behind them. A lookup there reports `found:
 *    false` rather than inventing a definition, because a plausible-looking fake
 *    definition is worse than an honest miss: the reader cannot tell them apart.
 */

import { invoke } from '@tauri-apps/api/core';
import type {
  Card,
  CardKind,
  CardReview,
  CardWithHistory,
  CreateCardParams,
  Deck,
  DeckStats,
  Definition,
  DictionaryEntry,
  DictionaryHistoryEntry,
  DictionaryPack,
  DictionarySense,
  LookupResult,
  ReviewCardParams,
  SavedWord,
  SaveWordParams,
  SavedWordFilter,
} from '@/lib/dictionary';
import { isCardKind, isSavedWordFilter } from '@/lib/dictionary';
import {
  fakeDictionaryCardWithHistory,
  fakeDictionaryCreateCard,
  fakeDictionaryCreateDeck,
  fakeDictionaryDeckStats,
  fakeDictionaryDeleteDeck,
  fakeDictionaryDeleteSavedWord,
  fakeDictionaryDueCards,
  fakeDictionaryExportAnki,
  fakeDictionaryImportAnki,
  fakeDictionaryListCards,
  fakeDictionaryListDecks,
  fakeDictionaryListHistory,
  fakeDictionaryListPacks,
  fakeDictionaryListSavedWords,
  fakeDictionaryLookup,
  fakeDictionaryMakeCardFromWord,
  fakeDictionaryMatch,
  fakeDictionaryRecordLookup,
  fakeDictionaryReviewCard,
  fakeDictionarySaveWord,
  fakeDictionarySetCardSuspended,
  fakeDictionarySetSavedWordNote,
  fakeDictionarySetSavedWordStarred,
} from '@/lib/fakeDictionary';

/**
 * Whether the Tauri bridge is present.
 *
 * Duplicated from `api.ts` on purpose. `api.ts` re-exports this module, so
 * importing `isTauri` back from it would close an import cycle to save a
 * two-line predicate. Both copies carry this note; if one changes, change both.
 */
function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Runs `real` when the Rust core is present, `fallback` when it is not.
 *
 * Split out so the browser decision is made in one place per wrapper rather than
 * re-derived twenty-three times, where one copy drifting from another would mean
 * a command silently reaching for a bridge that is not there.
 */
async function callOrFake<T>(real: () => Promise<unknown>, fallback: () => Promise<T>): Promise<T> {
  if (!isTauri()) return fallback();
  return (await real()) as T;
}

// ---------------------------------------------------------------------------
// Boundary parsing
// ---------------------------------------------------------------------------

function fail(field: string, expected: string): never {
  throw new Error(`dictionary: ${field} must be ${expected}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown, field: string): string {
  if (typeof value !== 'string') fail(field, 'a string');
  return value;
}

function bool(value: unknown, field: string): boolean {
  // `found: 1` is the shape a JSON encoder that has lost its types produces, and
  // it is exactly the payload that would otherwise read as a successful lookup.
  if (typeof value !== 'boolean') fail(field, 'a boolean');
  return value;
}

function num(value: unknown, field: string): number {
  if (typeof value !== 'number' || Number.isNaN(value)) fail(field, 'a number');
  return value;
}

function optStr(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  return str(value, field);
}

function arr(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) fail(field, 'an array');
  return value;
}

function parseSense(raw: unknown, field: string): DictionarySense {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    id: str(raw.id, `${field}.id`),
    entry_id: str(raw.entry_id, `${field}.entry_id`),
    sense_index: num(raw.sense_index, `${field}.sense_index`),
    pos: str(raw.pos, `${field}.pos`),
    gloss: str(raw.gloss, `${field}.gloss`),
    examples: str(raw.examples, `${field}.examples`),
    synonyms: str(raw.synonyms, `${field}.synonyms`),
    antonyms: str(raw.antonyms, `${field}.antonyms`),
    hypernyms: str(raw.hypernyms, `${field}.hypernyms`),
    hyponyms: str(raw.hyponyms, `${field}.hyponyms`),
    labels: str(raw.labels, `${field}.labels`),
    etymology: str(raw.etymology, `${field}.etymology`),
  };
}

function parseEntry(raw: unknown, field: string): DictionaryEntry {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    id: str(raw.id, `${field}.id`),
    pack_id: str(raw.pack_id, `${field}.pack_id`),
    headword: str(raw.headword, `${field}.headword`),
    lemma: str(raw.lemma, `${field}.lemma`),
    pos: str(raw.pos, `${field}.pos`),
    ipa: str(raw.ipa, `${field}.ipa`),
    phonetic: str(raw.phonetic, `${field}.phonetic`),
    audio_key: str(raw.audio_key, `${field}.audio_key`),
    syllables: num(raw.syllables, `${field}.syllables`),
    stress_index: num(raw.stress_index, `${field}.stress_index`),
    frequency_rank: num(raw.frequency_rank, `${field}.frequency_rank`),
    homograph: num(raw.homograph, `${field}.homograph`),
  };
}

function parseDefinition(raw: unknown, field: string): Definition {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    entry: parseEntry(raw.entry, `${field}.entry`),
    senses: arr(raw.senses, `${field}.senses`).map((s, i) =>
      parseSense(s, `${field}.senses[${i}]`),
    ),
  };
}

function parseLookupResult(raw: unknown): LookupResult {
  if (!isRecord(raw)) fail('lookup', 'an object');
  return {
    query: str(raw.query, 'query'),
    lemma: str(raw.lemma, 'lemma'),
    definitions: arr(raw.definitions, 'definitions').map((d, i) =>
      parseDefinition(d, `definitions[${i}]`),
    ),
    suggestions: arr(raw.suggestions, 'suggestions').map((s, i) => str(s, `suggestions[${i}]`)),
    found: bool(raw.found, 'found'),
  };
}

function parsePack(raw: unknown): DictionaryPack {
  if (!isRecord(raw)) fail('pack', 'an object');
  return {
    id: str(raw.id, 'pack.id'),
    language: str(raw.language, 'pack.language'),
    name: str(raw.name, 'pack.name'),
    kind: str(raw.kind, 'pack.kind'),
    version: str(raw.version, 'pack.version'),
    entry_count: num(raw.entry_count, 'pack.entry_count'),
    installed_at: str(raw.installed_at, 'pack.installed_at'),
  };
}

function parseHistoryEntry(raw: unknown): DictionaryHistoryEntry {
  if (!isRecord(raw)) fail('history entry', 'an object');
  return {
    id: str(raw.id, 'history.id'),
    headword: str(raw.headword, 'history.headword'),
    found: bool(raw.found, 'history.found'),
    looked_up_at: str(raw.looked_up_at, 'history.looked_up_at'),
  };
}

function parseSavedWord(raw: unknown): SavedWord {
  if (!isRecord(raw)) fail('saved word', 'an object');
  return {
    id: str(raw.id, 'savedWord.id'),
    headword: str(raw.headword, 'savedWord.headword'),
    lemma: str(raw.lemma, 'savedWord.lemma'),
    language: str(raw.language, 'savedWord.language'),
    context: str(raw.context, 'savedWord.context'),
    document_id: str(raw.document_id, 'savedWord.document_id'),
    page_number: num(raw.page_number, 'savedWord.page_number'),
    note: str(raw.note, 'savedWord.note'),
    starred: bool(raw.starred, 'savedWord.starred'),
    created_at: str(raw.created_at, 'savedWord.created_at'),
    last_reviewed_at: optStr(raw.last_reviewed_at, 'savedWord.last_reviewed_at'),
  };
}

/**
 * Validate one card, guard included.
 *
 * Exported because the guard is worth testing directly: a card the renderer
 * cannot classify is rejected rather than guessed at, and `kind: 'basic'` as a
 * silent default would draw a cloze card with its answer on the front.
 */
export function parseCard(raw: unknown): Card {
  if (!isRecord(raw)) fail('card', 'an object');
  if (!isCardKind(raw.kind)) throw new Error('dictionary: unknown card kind');
  return {
    id: str(raw.id, 'card.id'),
    deck_id: str(raw.deck_id, 'card.deck_id'),
    saved_word_id: str(raw.saved_word_id, 'card.saved_word_id'),
    front: str(raw.front, 'card.front'),
    back: str(raw.back, 'card.back'),
    kind: raw.kind,
    audio_key: str(raw.audio_key, 'card.audio_key'),
    image_ref: str(raw.image_ref, 'card.image_ref'),
    tags: str(raw.tags, 'card.tags'),
    ease: num(raw.ease, 'card.ease'),
    interval_days: num(raw.interval_days, 'card.interval_days'),
    repetitions: num(raw.repetitions, 'card.repetitions'),
    lapses: num(raw.lapses, 'card.lapses'),
    due_at: str(raw.due_at, 'card.due_at'),
    last_reviewed_at: optStr(raw.last_reviewed_at, 'card.last_reviewed_at'),
    suspended: bool(raw.suspended, 'card.suspended'),
    created_at: str(raw.created_at, 'card.created_at'),
  };
}

function parseReview(raw: unknown): CardReview {
  if (!isRecord(raw)) fail('review', 'an object');
  return {
    id: str(raw.id, 'review.id'),
    card_id: str(raw.card_id, 'review.card_id'),
    grade: num(raw.grade, 'review.grade'),
    reviewed_at: str(raw.reviewed_at, 'review.reviewed_at'),
    ease_after: num(raw.ease_after, 'review.ease_after'),
    interval_after: num(raw.interval_after, 'review.interval_after'),
  };
}

function parseCardWithHistory(raw: unknown): CardWithHistory {
  if (!isRecord(raw)) fail('card with history', 'an object');
  return {
    card: parseCard(raw.card),
    history: arr(raw.history, 'history').map(parseReview),
  };
}

function parseDeck(raw: unknown): Deck {
  if (!isRecord(raw)) fail('deck', 'an object');
  return {
    id: str(raw.id, 'deck.id'),
    name: str(raw.name, 'deck.name'),
    source: str(raw.source, 'deck.source'),
    created_at: str(raw.created_at, 'deck.created_at'),
  };
}

function parseDeckStats(raw: unknown): DeckStats {
  if (!isRecord(raw)) fail('deck stats', 'an object');
  return {
    deck_id: str(raw.deck_id, 'stats.deck_id'),
    total: num(raw.total, 'stats.total'),
    due_now: num(raw.due_now, 'stats.due_now'),
    new_cards: num(raw.new_cards, 'stats.new_cards'),
    learning: num(raw.learning, 'stats.learning'),
    mature: num(raw.mature, 'stats.mature'),
    suspended: num(raw.suspended, 'stats.suspended'),
    seen: num(raw.seen, 'stats.seen'),
  };
}

// ---------------------------------------------------------------------------
// Lookup, packs and history
// ---------------------------------------------------------------------------

export async function dictionaryLookup(params: {
  term: string;
  language: string;
}): Promise<LookupResult> {
  return callOrFake(
    () => invoke('dictionary_lookup', { term: params.term, language: params.language }),
    () => fakeDictionaryLookup(params.term, params.language),
  ).then(parseLookupResult);
}

export async function dictionaryListPacks(): Promise<DictionaryPack[]> {
  const raw = await callOrFake(
    () => invoke('dictionary_list_packs', {}),
    () => fakeDictionaryListPacks(),
  );
  return (raw as unknown[]).map(parsePack);
}

export async function dictionaryRecordLookup(params: {
  headword: string;
  found: boolean;
}): Promise<void> {
  await callOrFake(
    () => invoke('dictionary_record_lookup', { headword: params.headword, found: params.found }),
    () => fakeDictionaryRecordLookup(params.headword, params.found),
  );
}

export async function dictionaryListHistory(params: {
  limit: number;
}): Promise<DictionaryHistoryEntry[]> {
  const raw = await callOrFake(
    () => invoke('dictionary_list_history', { limit: params.limit }),
    () => fakeDictionaryListHistory(params.limit),
  );
  return (raw as unknown[]).map(parseHistoryEntry);
}

export async function dictionaryMatch(params: {
  kind: string;
  pattern: string;
  limit: number;
}): Promise<string[]> {
  const raw = await callOrFake(
    () =>
      invoke('dictionary_match', {
        kind: params.kind,
        pattern: params.pattern,
        limit: params.limit,
      }),
    () => fakeDictionaryMatch(params.kind, params.pattern, params.limit),
  );
  return (raw as unknown[]).map((s, i) => str(s, `match[${i}]`));
}

// ---------------------------------------------------------------------------
// Saved words
// ---------------------------------------------------------------------------

export async function dictionarySaveWord(params: { params: SaveWordParams }): Promise<SavedWord> {
  const raw = await callOrFake(
    () => invoke('dictionary_save_word', { params: params.params }),
    () => fakeDictionarySaveWord(params.params),
  );
  return parseSavedWord(raw);
}

export async function dictionaryListSavedWords(params: {
  filter: SavedWordFilter;
  documentId: string;
}): Promise<SavedWord[]> {
  // The filter crosses the boundary, so it is checked on the way OUT. A filter
  // the reader did not choose would silently show them the wrong list, and
  // defaulting it to `all` is the quietest possible version of that bug.
  if (!isSavedWordFilter(params.filter)) throw new Error('dictionary: unknown saved-word filter');
  const raw = await callOrFake(
    () =>
      invoke('dictionary_list_saved_words', {
        filter: params.filter,
        document_id: params.documentId,
      }),
    () => fakeDictionaryListSavedWords(params.filter, params.documentId),
  );
  return (raw as unknown[]).map(parseSavedWord);
}

export async function dictionaryDeleteSavedWord(params: { id: string }): Promise<void> {
  await callOrFake(
    () => invoke('dictionary_delete_saved_word', { id: params.id }),
    () => fakeDictionaryDeleteSavedWord(params.id),
  );
}

export async function dictionarySetSavedWordStarred(params: {
  id: string;
  starred: boolean;
}): Promise<SavedWord> {
  const raw = await callOrFake(
    () => invoke('dictionary_set_saved_word_starred', { id: params.id, starred: params.starred }),
    () => fakeDictionarySetSavedWordStarred(params.id, params.starred),
  );
  return parseSavedWord(raw);
}

export async function dictionarySetSavedWordNote(params: {
  id: string;
  note: string;
}): Promise<SavedWord> {
  const raw = await callOrFake(
    () => invoke('dictionary_set_saved_word_note', { id: params.id, note: params.note }),
    () => fakeDictionarySetSavedWordNote(params.id, params.note),
  );
  return parseSavedWord(raw);
}

// ---------------------------------------------------------------------------
// Decks and cards
// ---------------------------------------------------------------------------

export async function dictionaryListDecks(): Promise<Deck[]> {
  const raw = await callOrFake(
    () => invoke('dictionary_list_decks', {}),
    () => fakeDictionaryListDecks(),
  );
  return (raw as unknown[]).map(parseDeck);
}

export async function dictionaryCreateDeck(params: {
  name: string;
  source: string;
}): Promise<Deck> {
  const raw = await callOrFake(
    () => invoke('dictionary_create_deck', { name: params.name, source: params.source }),
    () => fakeDictionaryCreateDeck(params.name, params.source),
  );
  return parseDeck(raw);
}

export async function dictionaryDeleteDeck(params: { id: string }): Promise<void> {
  await callOrFake(
    () => invoke('dictionary_delete_deck', { id: params.id }),
    () => fakeDictionaryDeleteDeck(params.id),
  );
}

export async function dictionaryCreateCard(params: { params: CreateCardParams }): Promise<Card> {
  const raw = await callOrFake(
    () => invoke('dictionary_create_card', { params: params.params }),
    () => fakeDictionaryCreateCard(params.params),
  );
  return parseCard(raw);
}

export async function dictionaryListCards(params: { deckId: string }): Promise<Card[]> {
  const raw = await callOrFake(
    () => invoke('dictionary_list_cards', { deck_id: params.deckId }),
    () => fakeDictionaryListCards(params.deckId),
  );
  return (raw as unknown[]).map(parseCard);
}

export async function dictionaryDueCards(params: {
  deckId: string;
  limit: number;
}): Promise<Card[]> {
  const raw = await callOrFake(
    () => invoke('dictionary_due_cards', { deck_id: params.deckId, limit: params.limit }),
    () => fakeDictionaryDueCards(params.deckId, params.limit),
  );
  return (raw as unknown[]).map(parseCard);
}

export async function dictionaryReviewCard(params: { params: ReviewCardParams }): Promise<Card> {
  const raw = await callOrFake(
    () => invoke('dictionary_review_card', { params: params.params }),
    () => fakeDictionaryReviewCard(params.params),
  );
  return parseCard(raw);
}

export async function dictionaryCardWithHistory(params: { id: string }): Promise<CardWithHistory> {
  const raw = await callOrFake(
    () => invoke('dictionary_card_with_history', { id: params.id }),
    () => fakeDictionaryCardWithHistory(params.id),
  );
  return parseCardWithHistory(raw);
}

export async function dictionarySetCardSuspended(params: {
  id: string;
  suspended: boolean;
}): Promise<Card> {
  const raw = await callOrFake(
    () => invoke('dictionary_set_card_suspended', { id: params.id, suspended: params.suspended }),
    () => fakeDictionarySetCardSuspended(params.id, params.suspended),
  );
  return parseCard(raw);
}

export async function dictionaryDeckStats(params: { deckId: string }): Promise<DeckStats> {
  const raw = await callOrFake(
    () => invoke('dictionary_deck_stats', { deck_id: params.deckId }),
    () => fakeDictionaryDeckStats(params.deckId),
  );
  return parseDeckStats(raw);
}

export async function dictionaryExportAnki(params: { deckId: string }): Promise<string> {
  const raw = await callOrFake(
    () => invoke('dictionary_export_anki', { deck_id: params.deckId }),
    () => fakeDictionaryExportAnki(params.deckId),
  );
  return str(raw, 'tsv');
}

export async function dictionaryImportAnki(params: {
  deckId: string;
  tsv: string;
}): Promise<number> {
  const raw = await callOrFake(
    () => invoke('dictionary_import_anki', { deck_id: params.deckId, tsv: params.tsv }),
    () => fakeDictionaryImportAnki(params.deckId, params.tsv),
  );
  return num(raw, 'imported');
}

export async function dictionaryMakeCardFromWord(params: {
  savedWordId: string;
  deckId: string;
}): Promise<Card> {
  const raw = await callOrFake(
    () =>
      invoke('dictionary_make_card_from_word', {
        saved_word_id: params.savedWordId,
        deck_id: params.deckId,
      }),
    () => fakeDictionaryMakeCardFromWord(params.savedWordId, params.deckId),
  );
  return parseCard(raw);
}

/** Re-exported so consumers can narrow without a second import site. */
export type { CardKind, SavedWordFilter };

import { describe, expect, it } from 'vitest';
import type { EngineInfo, NarrationStatus } from '@/lib/narration';
import { buildTextMap } from '@/lib/textMap';
import {
  markedItemsForNarration,
  wordMarkForNarration,
  type NarrationWordStatus,
} from '@/lib/narrationHighlight';

/**
 * Turning the narration's status into the runs to paint.
 *
 * The behaviour under test is the join: a status carries a character range
 * into the page's plain text, and the answer is the set of text items that
 * range covers. The interesting cases are the ones that must yield *nothing*
 * — no status, an empty span, a sentence belonging to another page — because
 * a mark painted on the wrong page is worse than no mark at all.
 */

const ENGINE: EngineInfo = {
  available: true,
  backend: 'kokoro-82m',
  provider: 'cpu',
  sample_rate: 24000,
  voice: 'af_heart',
  reason: null,
};

function status(overrides: Partial<NarrationStatus> = {}): NarrationStatus {
  return {
    document_id: 'd1',
    state: 'playing',
    speed: 1,
    page: 1,
    utterance_index: 0,
    text: 'the quick brown fox',
    span: { start: 0, end: 3 },
    elapsed_ms: 400,
    buffered_ms: 28_000,
    queued: 9,
    window_pages: [1, 2],
    word_precision: 'proportional',
    engine: ENGINE,
    ...overrides,
  };
}

/** A page of two items: "the" and "quick", separated by an inserted space. */
const PAGE = buildTextMap([{ str: 'the' }, { str: 'quick' }]);

describe('markedItemsForNarration', () => {
  it('marks the items the sentence covers', () => {
    expect(markedItemsForNarration(PAGE, status({ span: { start: 4, end: 9 } }))).toEqual([
      { kind: 'full', itemIndex: 1 },
    ]);
  });

  it('marks a sentence that starts in the middle of a run as partial', () => {
    expect(markedItemsForNarration(PAGE, status({ span: { start: 6, end: 9 } }))).toEqual([
      { kind: 'partial', itemIndex: 1, fromChar: 2, toChar: 5 },
    ]);
  });

  it('marks nothing when there is no status', () => {
    expect(markedItemsForNarration(PAGE, null)).toEqual([]);
  });

  it('marks nothing when the status has an empty span', () => {
    // The idle status carries `{start: 0, end: 0}`, which is indistinguishable
    // from a highlight on nothing if it is not checked.
    expect(markedItemsForNarration(PAGE, status({ span: { start: 0, end: 0 } }))).toEqual([]);
  });

  it('marks nothing for a status on another page', () => {
    expect(markedItemsForNarration(PAGE, status({ page: 12 }), 1)).toEqual([]);
    expect(markedItemsForNarration(PAGE, status({ page: 1 }), 1)).toHaveLength(1);
  });

  it('marks nothing on a page with no text layer', () => {
    expect(markedItemsForNarration(buildTextMap([]), status())).toEqual([]);
  });
});

describe('wordMarkForNarration', () => {
  function wordStatus(overrides: Partial<NarrationWordStatus> = {}): NarrationWordStatus {
    return { ...status(), word_span: { start: 4, end: 9 }, ...overrides };
  }

  it('marks the word being spoken', () => {
    expect(wordMarkForNarration(PAGE, wordStatus())).toEqual({ kind: 'full', itemIndex: 1 });
  });

  it('marks only the part of a word that falls in the first item it touches', () => {
    expect(wordMarkForNarration(PAGE, wordStatus({ word_span: { start: 1, end: 6 } }))).toEqual(
      [{ kind: 'partial', itemIndex: 0, fromChar: 1, toChar: 3 }][0],
    );
  });

  it('marks nothing when the backend has no word position', () => {
    // The precision says the position was apportioned, not measured. A
    // backend that reports `unavailable` has nothing to point at.
    expect(wordMarkForNarration(PAGE, wordStatus({ word_precision: 'unavailable' }))).toBeNull();
  });

  it('marks nothing when the status carries no word position', () => {
    expect(wordMarkForNarration(PAGE, wordStatus({ word_span: null }))).toBeNull();
    expect(wordMarkForNarration(PAGE, status() as NarrationWordStatus)).toBeNull();
  });

  it('marks nothing when there is no status', () => {
    expect(wordMarkForNarration(PAGE, null)).toBeNull();
  });

  it('marks nothing for a status on another page', () => {
    expect(wordMarkForNarration(PAGE, wordStatus({ page: 12 }), 1)).toBeNull();
  });

  it('marks nothing when the word is an empty range', () => {
    expect(wordMarkForNarration(PAGE, wordStatus({ word_span: { start: 4, end: 4 } }))).toBeNull();
  });
});

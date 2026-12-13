/**
 * Turning the narration's status into the runs to paint (features 296, 297,
 * 298).
 *
 * The narration's status carries a character range into the page's plain
 * text: the sentence being spoken, and — when the backend apportioned word
 * timings — the word inside it. Neither is a position in the DOM. This module
 * is the join between the two: it asks the page's map which text items those
 * ranges cover, and hands back the items to paint.
 *
 * Pure, and deliberately dull. Every "there is nothing to paint" case
 * answers with nothing rather than with an error, because the status is
 * polled four times a second and most of those polls have nothing to say: no
 * document open, nothing playing, a sentence belonging to another page, a
 * word position the backend could not measure.
 */

import { highlightScope, type CharSpan, type NarrationStatus } from '@/lib/narration';
import { itemsForSpan, type MarkedItem, type TextMap } from '@/lib/textMap';

/**
 * A narration status that may also carry the word being spoken.
 *
 * The word's position is the backend's to report: Kokoro emits a waveform
 * and not an alignment, so the position is apportioned from the word's
 * length, and the status says so through its precision. The field is
 * optional here so a status without one is still a status — the sentence
 * highlight does not need it — and the intersection keeps compiling whether
 * or not the wire type has grown the field yet.
 */
export type NarrationWordStatus = NarrationStatus & { readonly word_span?: CharSpan | null };

/**
 * The items to paint for the sentence being read.
 *
 * `page` is the page this map belongs to. Pass it and a status for another
 * page yields nothing — which is the common case in continuous scroll, where
 * the voice is on page 12 and this is page 11. Leave it out and the caller
 * has already decided that the status belongs to this page.
 *
 * A null status, a status whose span covers nothing, and a status for
 * another page all yield no items rather than an error.
 */
export function markedItemsForNarration(
  map: TextMap,
  status: NarrationStatus | null,
  page?: number,
): MarkedItem[] {
  if (status === null) return [];
  if (page !== undefined && status.page !== page) return [];
  if (status.span.end <= status.span.start) return [];
  return itemsForSpan(map, status.span);
}

/**
 * The item to paint in the karaoke colour: the word being spoken.
 *
 * Only when the status carries a word position **and** the backend's
 * precision allows a word-level mark. The precision model is
 * {@link SpeechPrecision}'s, borrowed rather than reinvented: a backend that
 * reports `unavailable` has no word to point at, and a mark that pointed
 * somewhere invented would be worse than no mark.
 *
 * A word can straddle two text items — a PDF often splits one word across two
 * runs — and this returns the first of them. The mark therefore covers the
 * part of the word in that item, which is where the word starts.
 */
export function wordMarkForNarration(
  map: TextMap,
  status: NarrationWordStatus | null,
  page?: number,
): MarkedItem | null {
  if (status === null) return null;
  if (page !== undefined && status.page !== page) return null;

  if (highlightScope({ wordLevel: true, precision: status.word_precision }) !== 'word') return null;

  const span = status.word_span;
  if (span === null || span === undefined) return null;
  if (span.end <= span.start) return null;

  const marked = itemsForSpan(map, span);
  return marked.length === 0 ? null : marked[0];
}

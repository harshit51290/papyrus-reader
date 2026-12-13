/**
 * RSVP speed reading: chunking, the optimal recognition point, and timing
 * (features 138–141).
 *
 * ## The unit is a chunk, not a string
 *
 * A speed reader shows one to three words at a time and parks the reader's
 * eye on a focal character inside them. Both facts need structure: the
 * renderer has to know which word carries the focal point, and the timer has
 * to know how many words it is showing. A bare string carries neither, so a
 * chunk is a record with the words *and* the joined text, and the focal
 * point is a separate type with its own meaning.
 *
 * ## The focal point and the bolding stop are different things
 *
 * The **optimal recognition point** is the character the eye should land on:
 * about 35% into the word, which is where the reader's fixation naturally
 * falls. The **bolding stop** is where the bolded prefix ends. They are
 * different numbers about different axes — a character index within the word
 * versus a fraction of the word's length — so they get their own types rather
 * than sharing one loose number.
 */

import type { WordsPerMinute } from '@/lib/reading';

/**
 * A group of words shown at once.
 *
 * A discriminated union on `kind`, so a trailing partial chunk — the one
 * that carries fewer words than the reader asked for — is representable
 * rather than indistinguishable from a full one. Both variants carry `words`
 * and `text`, so a consumer that does not care about the distinction reads
 * either one the same way.
 */
export type RsvpChunk =
  | {
      readonly kind: 'full';
      /** The words in this chunk, in order. */
      readonly words: readonly string[];
      /** The words joined by a single space. */
      readonly text: string;
    }
  | {
      readonly kind: 'partial';
      /** The words in this chunk, in order. */
      readonly words: readonly string[];
      /** The words joined by a single space. */
      readonly text: string;
    };

/** Fewest words a chunk may hold. */
export const CHUNK_SIZE_MIN = 1;

/** Most words a chunk may hold. */
export const CHUNK_SIZE_MAX = 3;

/** Slowest speed the speed reader offers (feature 139). */
export const RSVP_WPM_MIN = 100;

/** Fastest speed the speed reader offers (feature 139). */
export const RSVP_WPM_MAX = 800;

/** Granularity of the speed control, in words per minute. */
export const RSVP_WPM_STEP = 25;

/**
 * Where the eye should land inside a word (feature 141).
 */
export interface OrpOffset {
  /**
   * Index of the focal character within the word, in code points.
   *
   * Code points rather than UTF-16 units so that an astral character counts
   * as one character, the way a reader would count it.
   */
  readonly characterIndex: number;
  /**
   * The focal character's offset from the start of the word, as a fraction of
   * the word's length.
   *
   * Both the index and the fraction are returned because a renderer may want
   * a fixed character position (a marked letter) or a proportional one (a
   * guide line at 35% of the word's width), and deriving one from the other
   * loses the precision of the original.
   */
  readonly fraction: number;
}

/**
 * The fraction of the way into a word that the eye should land.
 *
 * 35% is the classic red-pipe position: far enough in that the reader is not
 * reading the first letter as a separate event, early enough that the whole
 * word is still ahead of the fixation.
 */
export const ORP_FRACTION = 0.35;

/**
 * Clamps a chunk size into `[1, 3]`.
 *
 * A chunk size of zero would produce no chunks at all, and one of four would
 * show four words at once, which is not speed reading — it is scrolling with
 * extra steps.
 */
function clampChunkSize(chunkSize: number): number {
  if (!Number.isFinite(chunkSize)) return CHUNK_SIZE_MIN;
  return Math.min(CHUNK_SIZE_MAX, Math.max(CHUNK_SIZE_MIN, Math.round(chunkSize)));
}

/**
 * Groups words into the chunks the speed reader shows (feature 140).
 *
 * A trailing partial chunk is kept rather than dropped: the last two words
 * of a document are still two words, and discarding them would make the
 * reader finish a book without its ending.
 */
export function chunkWords(words: readonly string[], chunkSize: number): RsvpChunk[] {
  const size = clampChunkSize(chunkSize);
  const chunks: RsvpChunk[] = [];

  for (let i = 0; i < words.length; i += size) {
    const slice = words.slice(i, i + size);
    chunks.push({
      kind: slice.length < size ? 'partial' : 'full',
      words: [...slice],
      text: slice.join(' '),
    });
  }

  return chunks;
}

/**
 * The character the reader's eye should land on (feature 141).
 *
 * About 35% into the word, and the first letter of a one-character word.
 * An empty word has no focal character, so it reports the start of the word
 * rather than throwing.
 */
export function optimalRecognitionPoint(word: string): OrpOffset {
  const chars = Array.from(word);
  if (chars.length === 0) return { characterIndex: 0, fraction: 0 };

  const index = Math.min(chars.length - 1, Math.floor(chars.length * ORP_FRACTION));
  return { characterIndex: index, fraction: index / chars.length };
}

/**
 * How long a chunk stays on screen, in milliseconds.
 *
 * The time scales with the number of words in the chunk rather than being
 * constant per chunk: two words take twice as long to read as one, and a
 * reader who chose two-word chunks chose them *because* they want to read
 * more at a time, not because they want the same words flashed faster.
 *
 * A one-word chunk at 300 wpm is 200 ms.
 */
export function rsvpTiming(wpm: WordsPerMinute, chunk: RsvpChunk): number {
  return (60_000 / wpm) * chunk.words.length;
}

/**
 * How far through the deck the reader is, in `[0, 1]`.
 *
 * The chunk on screen counts as reached, so the last chunk reads as 1. An
 * index outside the deck is clamped rather than returning a fraction of
 * nothing.
 */
export function rsvpProgress(chunks: readonly RsvpChunk[], index: number): number {
  if (chunks.length === 0) return 0;
  if (!Number.isFinite(index) || index < 0) return 0;
  if (index >= chunks.length - 1) return 1;
  return (index + 1) / chunks.length;
}

/**
 * How long the whole deck takes at a given speed, in milliseconds.
 */
export function estimateRsvpDuration(wpm: WordsPerMinute, chunks: readonly RsvpChunk[]): number {
  return chunks.reduce((total, chunk) => total + rsvpTiming(wpm, chunk), 0);
}

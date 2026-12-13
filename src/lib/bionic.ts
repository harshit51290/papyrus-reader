/**
 * Bionic reading: bolding the leading part of every word so the eye can
 * anchor on word beginnings (features 142–143).
 *
 * ## A function of a word, not a transformation of a document
 *
 * The unit here is a *word*, and the result says whether that word is
 * emphasised. It is not a function that returns markup: a string of HTML is
 * a bug waiting to happen — it cannot be styled by a theme token, it cannot
 * be split by a screen reader into "bold" and "not bold", and it is an
 * injection site the moment a document contains an angle bracket.
 *
 * So this module produces data, and the renderer turns that data into
 * elements. {@link bionicTokens} does the same for a whole text, splitting
 * it into word runs and everything else while preserving the source exactly:
 * joining the tokens back together reproduces the input character for
 * character, which is what keeps a bionic page reading identically to a
 * plain one.
 *
 * ## What a bionic word is
 *
 * The classic rule: the first half of the word, rounded up, but never less
 * than one character. "word" becomes "wo" in bold, "words" becomes "wor",
 * and "a" is bold in its entirety — half of "a" is still "a".
 */

import { wordRuns } from '@/lib/reading';

/** Lowest bionic intensity: nothing is bolded. */
export const BIONIC_INTENSITY_MIN = 0;

/** Highest bionic intensity: the classic rule. */
export const BIONIC_INTENSITY_MAX = 1;

/**
 * A word and whether it carries bionic emphasis.
 */
export interface BionicWord {
  /** The word exactly as it was given. */
  readonly text: string;
  /** Whether the word's leading portion is bolded. */
  readonly strong: boolean;
}

/**
 * Where a word's bolding starts and stops.
 */
export interface BionicHighlight {
  /** The bolded leading portion. Empty when the word is not emphasised. */
  readonly prefix: string;
  /** The remainder of the word. */
  readonly suffix: string;
}

/**
 * Clamps an intensity into `[0, 1]`.
 *
 * The intensity is a *fraction of the classic rule*, so it cannot exceed 1:
 * the classic rule already bolds the first half of the word, and there is
 * nothing more of the word to bold beyond that. A slider that could push
 * past 1 would eventually bold the whole word, which is not bionic reading —
 * it is just bold reading, and it costs the eye the very anchor it is
 * supposed to give it.
 *
 * 0 bolds nothing. 1 is the classic rule. Anything in between bolds a
 * proportionally shorter prefix.
 */
function clampIntensity(intensity: number): number {
  if (!Number.isFinite(intensity)) return BIONIC_INTENSITY_MAX;
  return Math.min(BIONIC_INTENSITY_MAX, Math.max(BIONIC_INTENSITY_MIN, intensity));
}

/**
 * How many leading characters of a word are bolded.
 *
 * The count is in *code points*, not UTF-16 units, so an astral character
 * inside a word is one character and not two.
 *
 * The formula is the classic rule scaled by the intensity: the classic
 * strong portion is half the word rounded up, and the intensity scales that
 * half. A one-character word therefore falls out correctly — at any intensity
 * above zero the whole character is bold, because half of "a" rounded up is
 * "a".
 */
export function strongLength(word: string, intensity: number): number {
  const length = Array.from(word).length;
  if (length === 0) return 0;

  const scaled = clampIntensity(intensity);
  if (scaled <= 0) return 0;

  return Math.min(length, Math.ceil((length * scaled) / 2));
}

/**
 * Whether a word carries bionic emphasis.
 *
 * A token with no letters and no numbers — a stray dash, a pair of
 * parentheses, an emoji — is never strong. Bolding punctuation buys nothing
 * and costs the eye a target.
 */
export function bionicWeight(word: string, intensity: number): BionicWord {
  const hasCore = /[\p{L}\p{N}]/u.test(word);
  return { text: word, strong: hasCore && clampIntensity(intensity) > 0 };
}

/**
 * Where the bolding of a word starts and stops (feature 142).
 *
 * The prefix is the bolded leading portion and the suffix is the rest, so
 * `prefix + suffix` is always the word. The intensity defaults to the
 * classic rule.
 */
export function bionicHighlight(
  word: string,
  intensity: number = BIONIC_INTENSITY_MAX,
): BionicHighlight {
  const chars = Array.from(word);
  const length = strongLength(word, intensity);
  return {
    prefix: chars.slice(0, length).join(''),
    suffix: chars.slice(length).join(''),
  };
}

/**
 * One run of a text, either a word or everything else (features 142–143).
 *
 * A discriminated union, so a renderer cannot accidentally bold a run of
 * punctuation, and so the "is this a word?" question is answered once, here,
 * rather than guessed at by each consumer.
 */
export type BionicToken =
  | {
      readonly kind: 'word';
      /** The token exactly as it appears in the source. */
      readonly text: string;
      /** The bolded leading portion; empty when the word is not emphasised. */
      readonly prefix: string;
      /** The rest of the token. */
      readonly suffix: string;
    }
  | {
      readonly kind: 'text';
      /** The run exactly as it appears in the source. */
      readonly text: string;
    };

/**
 * Splits a text into bionic tokens.
 *
 * Word runs and non-word runs alternate, and the whitespace between them is
 * kept as its own run, so that concatenating every token's text reproduces
 * the input exactly. A bionic page therefore reads identically to a plain
 * one, with the same spacing and the same line breaks — only the weight of
 * the word beginnings changes.
 */
export function bionicTokens(text: string, intensity: number): BionicToken[] {
  const tokens: BionicToken[] = [];
  const runs = wordRuns(text);

  let cursor = 0;
  for (const run of runs) {
    if (run.start > cursor) {
      tokens.push({ kind: 'text', text: text.slice(cursor, run.start) });
    }

    const weight = bionicWeight(run.text, intensity);
    const highlight = bionicHighlight(run.text, intensity);
    tokens.push({
      kind: 'word',
      text: run.text,
      prefix: weight.strong ? highlight.prefix : '',
      suffix: weight.strong ? highlight.suffix : run.text,
    });

    cursor = run.end;
  }

  if (cursor < text.length) {
    tokens.push({ kind: 'text', text: text.slice(cursor) });
  }

  return tokens;
}

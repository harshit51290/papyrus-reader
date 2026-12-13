/**
 * "My words" known-word highlighting (feature 435) and rare-word
 * highlighting (feature 436).
 *
 * A learner's dictionary marker: words the reader marked as "I know this"
 * are dimmed in running text so the eye skips them. Both features share one
 * segmentation pass; they differ only in which words get marked and what the
 * mark looks like.
 *
 * Matching is case-insensitive and possessives are unwrapped with the same
 * rule the dictionary uses (`dog's` matches `dog`), so a reader who marked
 * "mitochondrion" sees the plural dimmed too.
 *
 * The frequency side needs a table this app does not bundle (see
 * `@/lib/frequency`), so the rare-word path accepts a table and answers
 * honestly when there is none: nothing is marked, and the control says why.
 *
 * Pure domain logic: no React and no Tauri imports.
 */

import { normaliseHeadword } from '@/lib/dictionary';

/** Words are runs of letters with internal apostrophes, hyphens and marks. */
const WORD_RE = /[\p{L}][\p{L}\p{M}'’-]*/gu;

export interface TextSegment {
  text: string;
  /** True for word runs, false for everything between them. */
  word: boolean;
}

/** Split running text into word and non-word segments, preserving order. */
export function splitSegments(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(WORD_RE)) {
    const start = match.index;
    if (start > last) segments.push({ text: text.slice(last, start), word: false });
    segments.push({ text: match[0], word: true });
    last = start + match[0].length;
  }
  if (last < text.length) segments.push({ text: text.slice(last), word: false });
  return segments;
}

/** The normal form used to match a word against a list (feature 435). */
export function matchKey(word: string): string {
  return normaliseHeadword(word).toLowerCase();
}

export interface KnownWordSegment extends TextSegment {
  /** True for a word the reader marked as known. Always false for non-words. */
  known: boolean;
}

/**
 * Tag every word segment that is in `myWords` (feature 435).
 *
 * A word matching with or without a trailing possessive is the same word:
 * `matchKey` unwraps it. An empty list dims nothing.
 */
export function knownWordSegments(text: string, myWords: ReadonlySet<string>): KnownWordSegment[] {
  const normalised = new Set<string>();
  for (const word of myWords) normalised.add(matchKey(word));
  return splitSegments(text).map((segment) => ({
    ...segment,
    known: segment.word && normalised.has(matchKey(segment.text)),
  }));
}

export interface RareWordSegment extends TextSegment {
  /**
   * True for a word at or beyond `threshold`. Unknown ranks (null) are NOT
   * marked: "no data" is not "rare".
   */
  rare: boolean;
}

/**
 * Tag every word segment whose rank is beyond `threshold` (feature 436).
 *
 * `rankOf` is injected rather than the table read here so the transform
 * stays honest about where data comes from and trivially testable; callers
 * pass a closure over whatever table the session installed, or a null-table
 * closure that answers null for everything.
 */
export function rareWordSegments(
  text: string,
  rankOf: (word: string) => number | null,
  threshold: number,
): RareWordSegment[] {
  return splitSegments(text).map((segment) => {
    if (!segment.word) return { ...segment, rare: false };
    const rank = rankOf(segment.text);
    return { ...segment, rare: rank !== null && rank > threshold };
  });
}

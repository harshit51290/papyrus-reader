/**
 * The kanban board for notes (feature 531).
 *
 * Notes carry no tag field — the body *is* the data, so a "tag" is a
 * hashtag the reader typed (`#exam`, `#paper-2`). Columns are those tags.
 *
 * Three decisions carry the design.
 *
 * - **{@link bucketBy} is generic.** It knows nothing about notes; it takes
 *   a list and a key function and returns columns in first-seen order. The
 *   note-specific part — which key a note lands under — is
 *   {@link kanbanColumnFor}, so the board can bucket notes differently
 *   (by pinned state, by document) without touching the grouping.
 * - **Tags are lower-cased and de-duplicated.** `#Exam` and `#exam` are the
 *   same column to a reader; two columns for one tag is a board that looks
 *   broken.
 * - **A note with no tag lands in the "Untagged" column**, not nowhere:
 *   a column exists for every key {@link kanbanColumnFor} can return, so no
 *   note disappears from the board because it was never tagged.
 */

import type { Note } from '@/lib/notes';

/** The column a note with no usable tag lands in. */
export const UNTAGGED = 'Untagged';

/**
 * Groups items into columns by `keyOf`.
 *
 * Columns appear in first-seen order (stable, no sort), and each column
 * keeps the input order of its members. An empty input yields an empty map.
 */
export function bucketBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const columns = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const column = columns.get(key);
    if (column) column.push(item);
    else columns.set(key, [item]);
  }
  return columns;
}

/** The hashtags a note carries, lower-cased and de-duplicated, in order. */
export function noteTags(note: Pick<Note, 'title' | 'body'>): string[] {
  const seen = new Set<string>();
  const pattern = /#([\p{L}\p{N}][\p{L}\p{N}_-]*)/gu;
  for (const source of [note.title, note.body]) {
    for (const match of source.matchAll(pattern)) {
      const tag = match[1].toLowerCase();
      if (!seen.has(tag)) seen.add(tag);
    }
  }
  return [...seen];
}

/** The column a note belongs to: its first tag, else "Untagged". */
export function kanbanColumnFor(note: Pick<Note, 'title' | 'body'>): string {
  return noteTags(note)[0] ?? UNTAGGED;
}

/** Buckets notes into kanban columns by their first tag. */
export function kanbanByTag<T extends Pick<Note, 'title' | 'body'>>(
  notes: readonly T[],
): Map<string, T[]> {
  return bucketBy(notes, kanbanColumnFor);
}

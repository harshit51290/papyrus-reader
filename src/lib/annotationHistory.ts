/**
 * Per-annotation version history: a ring buffer of past states (feature 496).
 *
 * The annotation store only ever holds the *current* row, so once an edit
 * lands, the previous text is gone unless someone kept it. This module is the
 * "keep it" — pure functions over a plain record, so the store can hold the
 * state and the tests can pin the semantics.
 *
 * Three decisions carry the design.
 *
 * - **Newest first, capped at {@link VERSION_RING_SIZE}.** A ring rather than
 *   an unbounded log: twenty edits back is as far as "undo the last few
 *   mistakes" goes, and a log of every keystroke-save would grow as long as
 *   the reading session. When the ring is full, the oldest version falls
 *   off, never the newest.
 * - **The snapshot is the whole annotation, not the patched fields.** A
 *   version that holds only what changed forces the reader to replay every
 *   intermediate state to see anything. Restoring a version is then one write
 *   of {@link AnnotationVersion.snapshot}'s mutable fields, not a replay.
 * - **Pure and immutable.** Every function returns a new record; nothing is
 *   mutated in place, so the store can diff by reference and the tests can
 *   compare snapshots without cloning ceremony.
 */

import type { Annotation } from '@/lib/annotations';

/** How many past versions one annotation keeps. */
export const VERSION_RING_SIZE = 20;

/** One past state of an annotation. */
export interface AnnotationVersion {
  /**
   * When the snapshot was taken, as the annotation's own `updated_at`.
   *
   * The snapshot *is* a past annotation row, so its updated_at is the honest
   * moment this version was current — not the wall clock of the edit that
   * displaced it.
   */
  readonly recordedAt: string;
  /** The annotation as it was before the edit landed. */
  readonly snapshot: Annotation;
}

/**
 * Versions per annotation id, newest first.
 *
 * A plain record rather than a Map so the whole structure survives the
 * store's `useState` equality checks and can be spread, logged and asserted
 * on without ceremony.
 */
export type AnnotationHistory = Readonly<Record<string, readonly AnnotationVersion[]>>;

/**
 * Records `prior` as the newest version of `id`.
 *
 * The list is truncated to {@link VERSION_RING_SIZE} — the oldest entries
 * fall off the end. An annotation with no history gains its first version;
 * an id not present yet is created.
 */
export function recordVersion(
  history: AnnotationHistory,
  id: string,
  prior: Annotation,
): AnnotationHistory {
  // The snapshot is a *copy*: the store mutates row objects in place in some
  // paths, and a version that aliases the live row is a version that changes
  // under the reader.
  const snapshot: Annotation = {
    ...prior,
    rects: prior.rects.map((rect) => ({ ...rect })),
    tags: [...prior.tags],
    geometry: { ...prior.geometry },
  };
  const version: AnnotationVersion = { recordedAt: prior.updated_at, snapshot };
  const existing = history[id] ?? [];
  return { ...history, [id]: [version, ...existing].slice(0, VERSION_RING_SIZE) };
}

/** The versions recorded for `id`, newest first. Empty when there is none. */
export function versionsOf(history: AnnotationHistory, id: string): readonly AnnotationVersion[] {
  return history[id] ?? [];
}

/** Drops the history of one annotation (e.g. when it is destroyed). */
export function clearVersions(history: AnnotationHistory, id: string): AnnotationHistory {
  if (!(id in history)) return history;
  const next = { ...history };
  delete next[id];
  return next;
}

/** Drops the whole history (e.g. when the document changes). */
export function clearAllVersions(): AnnotationHistory {
  return {};
}

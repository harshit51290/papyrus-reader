/**
 * Feature 65. A saved selection: the shape the reader keeps when the text
 * selection outlives the gesture.
 *
 * Copying and defining are one-shot; highlighting wanted a *stable* id so a
 * page re-render or a reload can find "the passage the reader selected". This
 * module owns that shape: one saved selection per document, identified by a
 * content hash, so saving the same passage twice yields the same id and
 * replacing a selection is a write rather than a list that grows.
 *
 * It does not own persistence to disk — the session store does that in memory,
 * and anything durable belongs to the Rust side. This module is the contract
 * both sides agree on.
 */

export interface SavedSelection {
  /** Stable id: `${documentId}:${page}:${fnv1a(text)}`. */
  readonly id: string;
  /** The document the selection belongs to. */
  readonly documentId: string;
  /** 1-based page the selection starts on. */
  readonly page: number;
  /** The selected text, whitespace-normalised the way the toolbar captures it. */
  readonly text: string;
  /** How many line rectangles the selection had when captured (0 when unmeasurable). */
  readonly quadCount: number;
  /** Epoch milliseconds the selection was captured at. */
  readonly savedAt: number;
}

/** FNV-1a, 32-bit. Small, fast, good enough for deduping passages. */
export function fnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    // 32-bit multiply without overflowing the double mantissa.
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** The id for a saved selection: document, page and passage. */
export function savedSelectionId(documentId: string, page: number, text: string): string {
  return `${documentId}:${page}:${fnv1a(text.trim())}`;
}

export interface CreateSavedSelectionInput {
  documentId: string;
  page: number;
  text: string;
  quadCount?: number;
}

/**
 * Build the saved-selection shape.
 *
 * `text` is trimmed before hashing so a trailing space does not mint a second
 * id for the same passage; the stored text keeps the caller's original.
 * `savedAt` defaults to now but is injectable for deterministic tests.
 */
export function createSavedSelection(
  input: CreateSavedSelectionInput,
  now: number = Date.now(),
): SavedSelection {
  const page = Math.max(1, Math.floor(input.page) || 1);
  return {
    id: savedSelectionId(input.documentId, page, input.text),
    documentId: input.documentId,
    page,
    text: input.text,
    quadCount: Math.max(0, Math.floor(input.quadCount ?? 0)),
    savedAt: now,
  };
}

export interface SelectionAnchorLike {
  readonly page: number;
  readonly text: string;
  readonly quads?: readonly unknown[];
}

/**
 * The saved-selection shape from a live selection anchor.
 *
 * Kept separate from `createSavedSelection` because the anchor is a bigger
 * object than the store should hold; only the three fields above cross over.
 */
export function savedSelectionFromAnchor(
  documentId: string,
  anchor: SelectionAnchorLike,
  now: number = Date.now(),
): SavedSelection {
  return createSavedSelection(
    {
      documentId,
      page: anchor.page,
      text: anchor.text,
      quadCount: anchor.quads?.length ?? 0,
    },
    now,
  );
}

/**
 * Find the saved selection for a document, if any. The map lookup is linear
 * in documents open this session, which is one.
 */
export function findSavedSelection(
  saved: Readonly<Record<string, SavedSelection>>,
  documentId: string,
): SavedSelection | null {
  return saved[documentId] ?? null;
}

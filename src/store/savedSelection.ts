/**
 * Feature 65. The session memory for selections.
 *
 * One selection per document, kept in memory for the lifetime of the app
 * session — a reload loses it, which is exactly what "persists in session"
 * means. Deliberately NOT persisted to localStorage: selections reference
 * rendered geometry, and a stale restored highlight on the next launch would
 * mark text the reader never selected in this session.
 *
 * A new store rather than a key in the reader store: the reader store is the
 * hot path for page turns and zoom, and this one changes once per gesture.
 */

import { create } from 'zustand';
import {
  createSavedSelection,
  type CreateSavedSelectionInput,
  type SavedSelection,
} from '@/lib/savedSelection';

export interface SavedSelectionState {
  /** The last selection per document, keyed by document id. */
  readonly byDocument: Readonly<Record<string, SavedSelection>>;
  /** Record (or replace) the selection for a document. */
  save: (input: CreateSavedSelectionInput, now?: number) => SavedSelection;
  /** Drop the saved selection for one document. */
  clear: (documentId: string) => void;
  /** Drop everything (used on full teardown and in tests). */
  clearAll: () => void;
}

export const useSavedSelection = create<SavedSelectionState>()((set) => ({
  byDocument: {},

  save: (input, now) => {
    const saved = createSavedSelection(input, now);
    set((state) => ({ byDocument: { ...state.byDocument, [saved.documentId]: saved } }));
    return saved;
  },

  clear: (documentId) =>
    set((state) => {
      if (!(documentId in state.byDocument)) return state;
      const next = { ...state.byDocument };
      delete next[documentId];
      return { byDocument: next };
    }),

  clearAll: () => set({ byDocument: {} }),
}));

/** The saved selection for a document, or null. */
export function savedSelectionFor(
  byDocument: Readonly<Record<string, SavedSelection>>,
  documentId: string | null | undefined,
): SavedSelection | null {
  if (!documentId) return null;
  return byDocument[documentId] ?? null;
}

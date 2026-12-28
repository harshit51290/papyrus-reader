/**
 * A `localStorage`-backed persist storage that never throws.
 *
 * Zustand's default JSON storage parses inside `getItem` and writes inside
 * `setItem` with no guard of its own: a truncated or hand-edited entry only
 * survives because the hydration chain catches the parse error, and a
 * `setItem` made by the default storage (quota full, storage blocked) throws
 * synchronously out of whatever `setState` triggered the write — a settings
 * click or a store subscription, neither of which is a render a boundary can
 * catch. Accessing `localStorage` itself can throw too, so the lookup is
 * guarded as well as the calls.
 *
 * The contract is the same one `@/lib/noteReminders` uses for its hand-rolled
 * storage: unreadable persisted state reads as "nothing stored", so the
 * store keeps its defaults; a failed write keeps the in-memory state and the
 * next launch simply starts from the last value that did save.
 */

import type { PersistStorage, StorageValue } from 'zustand/middleware';

/** The ambient `localStorage`, or `undefined` when there is none to be had. */
function localStorageOrUndefined(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** Persist storage over `localStorage` whose every method swallows failure. */
export function createSafePersistStorage<S>(): PersistStorage<S> {
  return {
    getItem: (name) => {
      try {
        const storage = localStorageOrUndefined();
        if (!storage) return null;
        const raw = storage.getItem(name);
        if (raw === null) return null;
        return JSON.parse(raw) as StorageValue<S>;
      } catch {
        return null;
      }
    },
    setItem: (name, value) => {
      try {
        localStorageOrUndefined()?.setItem(name, JSON.stringify(value));
      } catch {
        // Quota exceeded or storage denied: the state stays in memory and
        // the preference simply does not survive this session.
      }
    },
    removeItem: (name) => {
      try {
        localStorageOrUndefined()?.removeItem(name);
      } catch {
        // Nothing to clean up that a later write would not overwrite.
      }
    },
  };
}

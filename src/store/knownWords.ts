/**
 * "My words" - the in-memory known-word list (features 435, 436).
 *
 * The learner marks words they already know; running text dims them (or, when
 * rare-word highlighting is on, underlines the words they have never met).
 * In-memory by design and by honesty: this is a *session* preference, and
 * promising a learner's dictionary survives the process when nothing does
 * would be worse than saying so. Persisting to the preferences store is a
 * follow-up slice; this store is the vocabulary the highlighting reads.
 *
 * The rare-word toggle (feature 436) needs a frequency table, which this app
 * does not bundle (see `@/lib/frequency`). The table is therefore injectable
 * state: whatever a future installer drops in, the reading surface picks up
 * without a code change; with no table installed the toggle reports itself
 * as unavailable rather than pretending to rank anything.
 *
 * `myWords` is a `Set` in state; updates always install a new Set so
 * subscribers see a reference change.
 */
import { create } from 'zustand';
import { FREQUENCY_UNCOMMON_MAX_RANK } from '@/lib/dictionary';
import type { FrequencyTable } from '@/lib/frequency';
import { matchKey } from '@/lib/knownWords';

export interface KnownWordsState {
  /** Normalised (matchKey) words the reader knows. */
  myWords: ReadonlySet<string>;
  /** Whether known words are dimmed in the reading surface (feature 435). */
  knownEnabled: boolean;
  /** Whether rare words are marked (feature 436). */
  rareEnabled: boolean;
  /** The rank beyond which a word counts as rare. */
  rareThresholdRank: number;
  /** The installed frequency table, or null when none was dropped in. */
  rareTable: FrequencyTable | null;

  addMyWord: (word: string) => void;
  removeMyWord: (word: string) => void;
  /** Flips a word in the list; returns the new state (true = now known). */
  toggleMyWord: (word: string) => boolean;
  clearMyWords: () => void;
  setKnownEnabled: (enabled: boolean) => void;
  setRareEnabled: (enabled: boolean) => void;
  setRareThresholdRank: (rank: number) => void;
  /** Installs (or clears) the session's frequency table. */
  setRareTable: (table: FrequencyTable | null) => void;
}

export const useKnownWords = create<KnownWordsState>()((set, get) => ({
  myWords: new Set<string>(),
  knownEnabled: true,
  rareEnabled: false,
  rareThresholdRank: FREQUENCY_UNCOMMON_MAX_RANK,
  rareTable: null,

  addMyWord: (word) =>
    set((state) => {
      const next = new Set(state.myWords);
      next.add(matchKey(word));
      return { myWords: next };
    }),

  removeMyWord: (word) =>
    set((state) => {
      const next = new Set(state.myWords);
      next.delete(matchKey(word));
      return { myWords: next };
    }),

  toggleMyWord: (word) => {
    const key = matchKey(word);
    const next = new Set(get().myWords);
    if (next.has(key)) {
      next.delete(key);
      set({ myWords: next });
      return false;
    }
    next.add(key);
    set({ myWords: next });
    return true;
  },

  clearMyWords: () => set({ myWords: new Set() }),

  setKnownEnabled: (knownEnabled) => set({ knownEnabled }),
  setRareEnabled: (rareEnabled) => set({ rareEnabled }),
  setRareThresholdRank: (rareThresholdRank) => {
    if (!Number.isFinite(rareThresholdRank)) return;
    set({ rareThresholdRank: Math.max(1, Math.floor(rareThresholdRank)) });
  },
  setRareTable: (rareTable) => set({ rareTable }),
}));

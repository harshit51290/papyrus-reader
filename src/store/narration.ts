/**
 * The narration store (features 277, 300–302, 305).
 *
 * Document-scoped, like the palette and the annotation hook, and for the same
 * reason: narration belongs to one PDF, and a dock still reading a closed
 * document's sentence would put another book's words under the reader's eyes.
 *
 * It holds state, not rules. Every decision about *what to show* or *what the
 * page should do* is a pure function in `@/lib/narration`; this file is where
 * "the reader pressed play" turns into an IPC call and where the reader's page
 * is moved to follow the voice.
 *
 * ## The one thing this store does that the dock does not
 *
 * Scroll-following (300). It watches the narration's page and moves the reader
 * to it, but only while following is on, and a manual scroll turns following off
 * (301). Without that, the page would yank itself back on the very next sentence
 * after the reader scrolled away — the single most irritating thing a read-aloud
 * feature can do. The reader puts the page back with the follow control, and the
 * move is animated only when they are one or two pages away; further is a jump,
 * because animating across forty pages takes long enough that the reader watches
 * the scroll instead of the text.
 *
 * The reader store is read and written through its public API only; none of its
 * layout internals is touched here.
 */

import { create } from 'zustand';
import { useReader } from '@/store/reader';
import {
  catchUpPlan,
  clearNarrationCache,
  engineAvailability,
  narrationCacheStats,
  narrationEngineInfo,
  narrationStatus,
  nextFollowMode,
  openNarration,
  pagesToSupply,
  parseEngineInfo,
  parseNarrationStatus,
  pauseNarration,
  playNarration,
  seekNarration,
  setNarrationSpeed,
  skipNarration,
  stopNarration,
  supplyPages,
  transportControls,
  FOLLOWING,
  type CatchUpPlan,
  type EngineAvailability,
  type EngineInfo,
  type FollowMode,
  type NarrationCacheStats,
  type NarrationPage,
  type NarrationStatus,
  type TransportControls,
} from '@/lib/narration';

/** How often the dock's status is read while something is playing. */
export const POLL_INTERVAL_MS = 250;

/** The status shown before anything has been loaded. */
const IDLE_ENGINE: EngineInfo = {
  available: false,
  backend: 'kokoro-82m',
  provider: 'cpu',
  sample_rate: 24000,
  voice: '',
  reason: 'the speech engine has not been loaded yet',
};

const IDLE_STATUS: NarrationStatus = {
  document_id: '',
  state: 'idle',
  speed: 1,
  page: 0,
  utterance_index: 0,
  text: '',
  span: { start: 0, end: 0 },
  elapsed_ms: 0,
  buffered_ms: 0,
  queued: 0,
  window_pages: [],
  word_precision: 'unavailable',
  engine: IDLE_ENGINE,
};

/** Nothing to animate: the default until the narration has moved a page. */
const NO_CATCH_UP: CatchUpPlan = { kind: 'none' };

/** What the store holds, and what it can be asked to do. */
export interface NarrationStore {
  /** The last status read from the backend. */
  status: NarrationStatus;
  /** Whether the page follows the voice. */
  follow: FollowMode;
  /** How the reader's page should be brought to the narration (feature 302). */
  catchUp: CatchUpPlan;
  /** Whether a command is in flight. */
  busy: boolean;
  /** The last failure, shown once and then cleared by the next action. */
  error: string | null;
  /** On-disk cache accounting, when the reader has asked for it. */
  cache: NarrationCacheStats | null;

  /** Loads a document for narration from the page the reader is on (feature 271). */
  open: (documentId: string, text: string) => Promise<void>;
  /** Adds page text to the backend's window. */
  supply: (documentId: string, pages: NarrationPage[]) => Promise<void>;
  /** Which pages the backend still needs, for the caller to fetch. */
  wantedPages: () => number[];
  /** Reads the status, which is also what advances the playhead. */
  refresh: (documentId: string) => Promise<void>;
  /** Starts or resumes playback (features 251, 253). */
  play: (documentId: string) => Promise<void>;
  /** Pauses playback, keeping the queue (feature 252). */
  pause: (documentId: string) => Promise<void>;
  /** Stops the narration and discards everything queued (feature 254). */
  stop: (documentId: string) => Promise<void>;
  setSpeed: (documentId: string, speed: number) => Promise<void>;
  /** Skips `delta` sentences; negative goes back (features 258, 259). */
  skip: (documentId: string, delta: number) => Promise<void>;
  /** Moves to one sentence — click-to-read (feature 302). */
  seek: (documentId: string, page: number, utteranceIndex: number) => Promise<void>;
  /** Hands control back to the narration (feature 301). */
  resumeFollow: () => void;
  /** Records that the reader scrolled away themselves (feature 301). */
  suspendFollow: () => void;
  /** Reads the engine's state, which is what says why playback is unavailable. */
  loadEngineInfo: () => Promise<EngineInfo>;
  /** Reads the cache's accounting (features 279, 280). */
  loadCacheStats: () => Promise<void>;
  /** Empties the cache (features 280, 281). */
  clearCache: () => Promise<void>;
  /** The transport controls, derived rather than stored. */
  controls: () => TransportControls;
  /** The engine message, derived rather than stored. */
  availability: () => EngineAvailability;
  /** Whether the voice is currently on `page`. */
  isSpeakingOn: (page: number) => boolean;
  /** Clears the error, after the dock has shown it. */
  dismissError: () => void;
}

type Setter = (partial: Partial<NarrationStore>) => void;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Puts a status payload into the store, or reports that it was not one.
 *
 * Every backend response goes through here, and it goes through
 * {@link parseNarrationStatus} rather than a cast. A payload that lost its
 * `span` in transit would otherwise reach the renderer as `{start: 0, end: 0}` —
 * which is indistinguishable from a working highlight on nothing, and is
 * precisely the failure this whole slice exists to avoid. A payload that does
 * not parse is dropped, loudly, rather than painted.
 */
function applyStatus(set: Setter, raw: unknown): NarrationStatus | null {
  const parsed = parseNarrationStatus(raw);
  if (parsed === null) {
    set({ error: 'the read-aloud backend sent a response this app cannot read' });
    return null;
  }
  set({ status: parsed, error: null });
  return parsed;
}

/**
 * Runs one command and folds its status in.
 *
 * One place, because "call the backend, parse the answer, put it in the store"
 * is the whole of what most of these commands do, and five copies of it is five
 * places for one of them to forget the parse or the error branch.
 */
async function run(set: Setter, action: () => Promise<NarrationStatus>): Promise<void> {
  try {
    applyStatus(set, await action());
  } catch (error) {
    set({ error: message(error) });
  }
}

export const useNarration = create<NarrationStore>((set, get) => ({
  status: IDLE_STATUS,
  follow: FOLLOWING,
  catchUp: NO_CATCH_UP,
  busy: false,
  error: null,
  cache: null,

  open: async (documentId, text) => {
    const page = useReader.getState().page;
    set({ busy: true, error: null });
    try {
      // Following is reset rather than restored: a freshly opened document is a
      // fresh reading, and resuming a stale "suspended" would leave the page
      // behind the voice with no obvious way back.
      const parsed = applyStatus(set, await openNarration({ documentId, page, text }));
      if (parsed !== null) set({ follow: FOLLOWING, catchUp: NO_CATCH_UP });
    } catch (error) {
      set({ error: message(error) });
    } finally {
      set({ busy: false });
    }
  },

  supply: async (documentId, pages) => {
    if (pages.length === 0) return;
    try {
      applyStatus(set, await supplyPages({ documentId, pages }));
    } catch (error) {
      set({ error: message(error) });
    }
  },

  wantedPages: () => {
    const { page, pageCount } = useReader.getState();
    return pagesToSupply({
      windowPages: get().status.window_pages,
      currentPage: page,
      pageCount,
    });
  },

  refresh: async (documentId) => {
    try {
      const parsed = applyStatus(set, await narrationStatus(documentId));
      if (parsed !== null) applyFollow(set, get().follow, parsed);
    } catch (error) {
      set({ error: message(error) });
    }
  },

  play: async (documentId) => {
    await run(set, () => playNarration(documentId));
  },

  pause: async (documentId) => {
    await run(set, () => pauseNarration(documentId));
  },

  stop: async (documentId) => {
    await run(set, () => stopNarration(documentId));
    set({ catchUp: NO_CATCH_UP });
  },

  setSpeed: async (documentId, speed) => {
    await run(set, () => setNarrationSpeed({ documentId, speed }));
  },

  skip: async (documentId, delta) => {
    await run(set, () => skipNarration({ documentId, delta }));
  },

  seek: async (documentId, page, utteranceIndex) => {
    await run(set, () => seekNarration({ documentId, page, utteranceIndex }));
    // Seeking is a deliberate choice of where to read from, so the reader's page
    // goes there at once rather than waiting for the catch-up.
    useReader.getState().setPage(page);
  },

  resumeFollow: () => set({ follow: nextFollowMode(get().follow, 'resume') }),

  suspendFollow: () => set({ follow: nextFollowMode(get().follow, 'manual-scroll') }),

  loadEngineInfo: async () => {
    try {
      const engine = parseEngineInfo(await narrationEngineInfo());
      if (engine === null) {
        set({ error: 'the read-aloud backend sent an engine description this app cannot read' });
        return get().status.engine;
      }
      set({ status: { ...get().status, engine } });
      return engine;
    } catch (error) {
      set({ error: message(error) });
      return get().status.engine;
    }
  },

  loadCacheStats: async () => {
    try {
      set({ cache: await narrationCacheStats() });
    } catch (error) {
      set({ error: message(error) });
    }
  },

  clearCache: async () => {
    try {
      await clearNarrationCache();
      set({ cache: null });
    } catch (error) {
      set({ error: message(error) });
    }
  },

  controls: () => transportControls(get().status),

  availability: () => engineAvailability(get().status.engine),

  isSpeakingOn: (page) => get().status.page === page && get().status.state === 'playing',

  dismissError: () => set({ error: null }),
}));

/**
 * Moves the reader to the page being read, if following is on.
 *
 * A no-op while suspended, and a no-op when the narration has no page yet — the
 * dock polls this constantly, and an idle narration must never navigate.
 *
 * The plan is stored rather than applied, because *how* to move is the viewer's
 * business: it owns the scroll container and knows whether a page turn is a
 * cross-fade or a scroll. This store decides whether the move should happen at
 * all and how far it is; `catchUpPlan` decides whether that distance is worth
 * animating.
 */
function applyFollow(set: Setter, follow: FollowMode, status: NarrationStatus): void {
  if (follow.kind !== 'following') return;
  if (status.page < 1) return;

  const reader = useReader.getState();
  if (reader.page === status.page) return;

  const plan = catchUpPlan(reader.page, status.page);
  if (plan.kind === 'none') return;

  set({ catchUp: plan });
  reader.setPage(status.page);
}

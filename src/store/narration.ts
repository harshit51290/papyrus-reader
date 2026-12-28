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
  installParadeePack,
  listNarrationVoices,
  narrationCacheStats,
  narrationEngineInfo,
  narrationStatus,
  nextFollowMode,
  openNarration,
  pagesToSupply,
  parseEngineInfo,
  parseNarrationStatus,
  parseVoiceCatalog,
  pauseNarration,
  playNarration,
  seekNarration,
  setNarrationSpeed,
  setNarrationVoice,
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
  type VoiceOption,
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
  /** Selectable Paradee 8M v1.2 and installed Kokoro voices. */
  voices: readonly VoiceOption[];
  /** Currently persisted narration voice id. */
  selectedVoice: string;
  /** Whether Paradee 8M v1.2 weights are installed on disk. */
  paradeeInstalled: boolean;
  /** Whether Kokoro weights are installed on disk. */
  kokoroInstalled: boolean;
  /** Whether eSpeak NG is available for phonemization. */
  espeakAvailable: boolean;
  /** Whether Paradee 8M v1.2 is currently downloading and verifying. */
  installingParadee: boolean;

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
  /** Lists available Paradee & Kokoro voices and installation flags. */
  loadVoices: (documentId?: string) => Promise<void>;
  /** Persists a voice choice globally or for one document. */
  selectVoice: (voice: string, documentId?: string) => Promise<void>;
  /** Downloads and verifies Paradee 8M v1.2, then reloads engine and voices. */
  installParadee: (documentId?: string) => Promise<boolean>;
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

let narrationToken = 0;

export const useNarration = create<NarrationStore>((set, get) => ({
  status: IDLE_STATUS,
  follow: FOLLOWING,
  catchUp: NO_CATCH_UP,
  busy: false,
  error: null,
  cache: null,
  voices: [],
  selectedVoice: 'af_heart',
  paradeeInstalled: false,
  kokoroInstalled: false,
  espeakAvailable: false,
  installingParadee: false,

  open: async (documentId, text) => {
    const token = ++narrationToken;
    const page = useReader.getState().page;
    set({ busy: true, error: null });
    try {
      const raw = await openNarration({ documentId, page, text });
      if (token !== narrationToken) return;
      const parsed = applyStatus(set, raw);
      if (parsed !== null) set({ follow: FOLLOWING, catchUp: NO_CATCH_UP });
    } catch (error) {
      if (token !== narrationToken) return;
      set({ error: message(error) });
    } finally {
      if (token === narrationToken) set({ busy: false });
    }
  },

  supply: async (documentId, pages) => {
    if (pages.length === 0) return;
    const token = narrationToken;
    try {
      const raw = await supplyPages({ documentId, pages });
      if (token !== narrationToken) return;
      applyStatus(set, raw);
    } catch (error) {
      if (token !== narrationToken) return;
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
    const token = narrationToken;
    try {
      const raw = await narrationStatus(documentId);
      if (token !== narrationToken) return;
      const openDocId = useReader.getState().document?.id;
      if (openDocId && openDocId !== documentId) return;
      const parsed = applyStatus(set, raw);
      if (parsed !== null) applyFollow(set, get().follow, parsed);
    } catch (error) {
      if (token !== narrationToken) return;
      set({ error: message(error) });
    }
  },

  play: async (documentId) => {
    const token = ++narrationToken;
    try {
      const raw = await playNarration(documentId);
      if (token === narrationToken) applyStatus(set, raw);
    } catch (error) {
      if (token === narrationToken) set({ error: message(error) });
    }
  },

  pause: async (documentId) => {
    const token = ++narrationToken;
    try {
      const raw = await pauseNarration(documentId);
      if (token === narrationToken) applyStatus(set, raw);
    } catch (error) {
      if (token === narrationToken) set({ error: message(error) });
    }
  },

  stop: async (documentId) => {
    const token = ++narrationToken;
    try {
      const raw = await stopNarration(documentId);
      if (token === narrationToken) {
        applyStatus(set, raw);
        set({ catchUp: NO_CATCH_UP });
      }
    } catch (error) {
      if (token === narrationToken) set({ error: message(error) });
    }
  },

  setSpeed: async (documentId, speed) => {
    if (!Number.isFinite(speed)) return;
    await run(set, () => setNarrationSpeed({ documentId, speed }));
  },

  skip: async (documentId, delta) => {
    const token = ++narrationToken;
    try {
      const raw = await skipNarration({ documentId, delta });
      if (token === narrationToken) applyStatus(set, raw);
    } catch (error) {
      if (token === narrationToken) set({ error: message(error) });
    }
  },

  seek: async (documentId, page, utteranceIndex) => {
    const token = ++narrationToken;
    try {
      const raw = await seekNarration({ documentId, page, utteranceIndex });
      if (token !== narrationToken) return;
      const parsed = applyStatus(set, raw);
      if (parsed !== null) useReader.getState().setPage(page);
    } catch (error) {
      if (token === narrationToken) set({ error: message(error) });
    }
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
      set((state) => ({ status: { ...state.status, engine } }));
      return engine;
    } catch (error) {
      set({ error: message(error) });
      return get().status.engine;
    }
  },

  loadVoices: async (documentId) => {
    try {
      const parsed = parseVoiceCatalog(await listNarrationVoices(documentId));
      if (parsed === null) {
        set({ error: 'the read-aloud backend sent a voice catalog this app cannot read' });
        return;
      }
      set({
        voices: parsed.voices,
        selectedVoice: parsed.selectedVoice,
        paradeeInstalled: parsed.paradeeInstalled,
        kokoroInstalled: parsed.kokoroInstalled,
        espeakAvailable: parsed.espeakAvailable,
      });
    } catch (error) {
      set({ error: message(error) });
    }
  },

  selectVoice: async (voice, documentId) => {
    try {
      const saved = await setNarrationVoice(voice, documentId);
      set((state) => ({
        selectedVoice: saved,
        error: null,
        status: { ...state.status, engine: { ...state.status.engine, voice: saved } },
      }));
    } catch (error) {
      set({ error: message(error) });
    }
  },

  installParadee: async (documentId) => {
    set({ installingParadee: true, error: null });
    try {
      await installParadeePack();
      await get().loadEngineInfo();
      await get().loadVoices(documentId);
      return true;
    } catch (error) {
      set({ error: message(error) });
      return false;
    } finally {
      set({ installingParadee: false });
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

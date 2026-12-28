import { isTauri } from '@/lib/tauriEnv';
/**
 * Read-aloud vocabulary and pure logic (features 258, 259, 261, 262, 277–280,
 * 296, 300–302, 305).
 *
 * Split out from the API layer so the dock, the store and the tests all agree on
 * one set of names and one set of rules, and so every decision about *what to
 * show* can be tested without a DOM — jsdom has no layout and no font metrics,
 * and none of that matters here: this slice is entirely about offsets, ordering
 * and clocks.
 *
 * ## The offset unit is UTF-16, and the reason is on this side of the wire
 *
 * A {@link CharSpan} says which characters of a page's text a sentence covers,
 * and it arrives in UTF-16 code units. That is not an arbitrary choice made in
 * Rust: a JavaScript string *is* a UTF-16 sequence, so `String.prototype.slice`
 * and `Range.setStart` take these numbers directly. Storing UTF-8 byte offsets
 * would put every highlight one glyph off for every non-ASCII character — which
 * is to say, for most of the documents a reader most wants read aloud.
 *
 * {@link sliceBySpan} is the inverse of the Rust segmenter, and the round trip is
 * the property the tests pin.
 *
 * ## Two precisions, never one
 *
 * Sentence positions are exact. Word positions inside a sentence are apportioned
 * by length, because the synthesiser emits a waveform and not an alignment.
 * {@link SpeechPrecision} carries that across the boundary so a caller has to
 * decide what to do about it rather than inheriting a guess.
 */

import { invoke } from '@tauri-apps/api/core';

// ── Wire types ─────────────────────────────────────────────────────────

/** A half-open span of page text, in UTF-16 code units. `end` is exclusive. */
export interface CharSpan {
  readonly start: number;
  readonly end: number;
}

/** How far ahead of the reader's page to keep text supplied to the backend. */
export const SUPPLY_LOOKAHEAD_PAGES = 2;

/** Most pages one supply call may ask for, matching the backend's own limit. */
export const SUPPLY_BATCH_PAGES = 3;

/** Whether a word-level position is available, and how far to trust it. */
export type SpeechPrecision = 'unavailable' | 'proportional';

/** What the narration is doing. */
export type NarrationState = 'idle' | 'playing' | 'paused' | 'exhausted';

/** What the synthesis engine is, and whether it can run. */
export interface EngineInfo {
  readonly available: boolean;
  readonly backend: string;
  readonly provider: string;
  readonly sample_rate: number;
  readonly voice: string;
  readonly reason: string | null;
}

/** One page of extracted text on its way into the backend's window. */
export interface NarrationPage {
  readonly page: number;
  readonly text: string;
}

/** Everything the dock renders, in one read. */
export interface NarrationStatus {
  readonly document_id: string;
  readonly state: NarrationState;
  readonly speed: number;
  readonly page: number;
  readonly utterance_index: number;
  readonly text: string;
  readonly span: CharSpan;
  readonly elapsed_ms: number;
  readonly buffered_ms: number;
  readonly queued: number;
  readonly window_pages: readonly number[];
  readonly word_precision: SpeechPrecision;
  readonly engine: EngineInfo;
}

/** On-disk chunk cache accounting (features 279, 280). */
export interface NarrationCacheStats {
  readonly chunks: number;
  readonly bytes: number;
  readonly max_bytes: number;
  readonly oldest_used_at: string | null;
}

/** One selectable narration voice exposed by the backend. */
export interface VoiceOption {
  readonly id: string;
  readonly name: string;
  readonly accent: string;
  readonly gender: string;
  readonly description: string;
  readonly engine: string;
  readonly installed: boolean;
}

/** Voice catalog and installation state snapshot from `tts_list_voices`. */
export interface VoiceCatalog {
  readonly activeEngine: string | null;
  readonly selectedVoice: string;
  readonly modelInstalled: boolean;
  readonly paradeeInstalled: boolean;
  readonly kokoroInstalled: boolean;
  readonly espeakAvailable: boolean;
  readonly voices: readonly VoiceOption[];
}

// ── Parsing at the boundary ────────────────────────────────────────────

/** Narration states the backend may report. */
const NARRATION_STATES: readonly NarrationState[] = ['idle', 'playing', 'paused', 'exhausted'];

/** Word precisions the backend may report. */
const SPEECH_PRECISIONS: readonly SpeechPrecision[] = ['unavailable', 'proportional'];

/**
 * Reads an IPC payload as a {@link NarrationStatus}, or `null` if it is not one.
 *
 * `unknown` stops here. Every field is checked rather than cast, because this
 * payload drives which words get highlighted: a payload that is missing `span`
 * and reads as `{start: 0, end: 0}` looks exactly like a working highlight on
 * nothing.
 */
export function parseNarrationStatus(value: unknown): NarrationStatus | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;

  if (typeof raw.document_id !== 'string') return null;
  if (typeof raw.state !== 'string') return null;
  if (!NARRATION_STATES.includes(raw.state as NarrationState)) return null;
  if (typeof raw.speed !== 'number' || !Number.isFinite(raw.speed)) return null;
  if (typeof raw.page !== 'number' || !Number.isFinite(raw.page)) return null;
  if (typeof raw.utterance_index !== 'number') return null;
  if (typeof raw.text !== 'string') return null;
  if (!isCharSpan(raw.span)) return null;
  if (typeof raw.elapsed_ms !== 'number' || !Number.isFinite(raw.elapsed_ms)) return null;
  if (typeof raw.buffered_ms !== 'number' || !Number.isFinite(raw.buffered_ms)) return null;
  if (typeof raw.queued !== 'number') return null;
  if (!Array.isArray(raw.window_pages)) return null;
  if (typeof raw.word_precision !== 'string') return null;
  if (!SPEECH_PRECISIONS.includes(raw.word_precision as SpeechPrecision)) return null;

  const engine = parseEngineInfo(raw.engine);
  if (engine === null) return null;

  return {
    document_id: raw.document_id,
    state: raw.state as NarrationState,
    speed: raw.speed,
    page: raw.page,
    utterance_index: raw.utterance_index,
    text: raw.text,
    span: raw.span,
    elapsed_ms: raw.elapsed_ms,
    buffered_ms: raw.buffered_ms,
    queued: raw.queued,
    window_pages: raw.window_pages.filter((p): p is number => typeof p === 'number'),
    word_precision: raw.word_precision as SpeechPrecision,
    engine,
  };
}

/** Reads an IPC payload as an {@link EngineInfo}, or `null` if it is not one. */
export function parseEngineInfo(value: unknown): EngineInfo | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;

  if (typeof raw.available !== 'boolean') return null;
  if (typeof raw.backend !== 'string') return null;
  if (typeof raw.provider !== 'string') return null;
  if (typeof raw.sample_rate !== 'number') return null;
  if (typeof raw.voice !== 'string') return null;
  if (raw.reason !== null && typeof raw.reason !== 'string') return null;

  return {
    available: raw.available,
    backend: raw.backend,
    provider: raw.provider,
    sample_rate: raw.sample_rate,
    voice: raw.voice,
    reason: raw.reason,
  };
}

function isCharSpan(value: unknown): value is CharSpan {
  if (typeof value !== 'object' || value === null) return false;
  const raw = value as Record<string, unknown>;
  return (
    typeof raw.start === 'number' &&
    Number.isInteger(raw.start) &&
    raw.start >= 0 &&
    typeof raw.end === 'number' &&
    Number.isInteger(raw.end) &&
    raw.end >= raw.start
  );
}

// ── The mapping, on this side of the wire ──────────────────────────────

/**
 * The text a span covers.
 *
 * `String.prototype.slice` already indexes UTF-16 code units, so this is the
 * exact inverse of the Rust segmenter's {@link CharSpan} — no conversion table,
 * no byte arithmetic, and the two languages agree on every character including
 * astral ones.
 *
 * A span that runs past the end of the page is clamped rather than throwing: a
 * stale span from a re-flowed page should highlight the tail of the new text,
 * not blank the reader's screen.
 */
export function sliceBySpan(text: string, span: CharSpan): string {
  const start = Math.max(0, Math.min(span.start, text.length));
  const end = Math.max(start, Math.min(span.end, text.length));
  return text.slice(start, end);
}

/** Length of a span in UTF-16 code units. */
export function spanLength(span: CharSpan): number {
  return Math.max(0, span.end - span.start);
}

/** Whether a span covers nothing. */
export function isEmptySpan(span: CharSpan): boolean {
  return spanLength(span) === 0;
}

/**
 * Whether two spans share at least one character.
 *
 * The check for "is this the sentence being spoken?" before painting anything —
 * two highlights that merely touch must not both be lit.
 */
export function spansOverlap(a: CharSpan, b: CharSpan): boolean {
  return a.start < b.end && b.start < a.end;
}

// ── Speed (features 261, 262) ───────────────────────────────────────────

/** Step indices, mirroring the backend: 10 is 0.50, 60 is 3.00. */
export const MIN_SPEED_STEP = 10;
export const MAX_SPEED_STEP = 60;
export const DEFAULT_SPEED_STEP = 20;

/**
 * Every selectable speed, slowest first.
 *
 * Derived from an integer step rather than accumulated by adding `0.05`, because
 * 0.05 is not representable in binary floating point and fifty-one additions of
 * it do not land on 3. The backend makes the same choice for the same reason, and
 * the two lists have to be the same list.
 */
export const SPEED_STEPS: readonly number[] = Array.from(
  { length: MAX_SPEED_STEP - MIN_SPEED_STEP + 1 },
  (_unused, i) => (i + MIN_SPEED_STEP) / 20,
);

/** Snaps a requested speed to the selectable grid, clamping to its ends. */
export function clampSpeed(requested: number): number {
  if (Number.isNaN(requested)) return DEFAULT_SPEED_STEP / 20;
  const clamped = Math.min(MAX_SPEED_STEP, Math.max(MIN_SPEED_STEP, requested * 20));
  return Math.round(clamped) / 20;
}

/** The label the speed control shows: `1.25×`. */
export function speedLabel(speed: number): string {
  return `${clampSpeed(speed).toFixed(2)}×`;
}

/** The selectable speed `delta` steps away, or `null` at the end of the range. */
export function speedByStep(step: number, delta: number): number | null {
  const next = step + delta;
  if (next < MIN_SPEED_STEP || next > MAX_SPEED_STEP) return null;
  return next / 20;
}

// ── Supplying text (feature 277) ───────────────────────────────────────

/**
 * Which pages to fetch and hand to the backend next.
 *
 * The backend holds a small window of page text and forgets the rest, so the
 * window has to be pushed forward before the reader reaches its end. The target
 * is expressed as a *lookahead in pages*, not "the page being read", so a
 * synthesiser that falls behind by a sentence still has text to work with.
 *
 * Returns `[]` when the window already reaches far enough, which is the common
 * case and the reason this is cheap to call on every page turn.
 */
export function pagesToSupply({
  windowPages,
  currentPage,
  pageCount,
}: {
  windowPages: readonly number[];
  currentPage: number;
  pageCount: number;
}): number[] {
  if (pageCount <= 0 || currentPage < 1) return [];

  const target = Math.min(pageCount, currentPage + SUPPLY_LOOKAHEAD_PAGES);
  const highest = windowPages.reduce((max, page) => Math.max(max, page), 0);
  if (highest >= target) return [];

  const wanted: number[] = [];
  for (let page = Math.max(highest, currentPage) + 1; page <= target; page += 1) {
    wanted.push(page);
  }
  return wanted.slice(0, SUPPLY_BATCH_PAGES);
}

// ── Scroll-following (features 300, 301, 302) ──────────────────────────

/**
 * Whether the page is following the voice.
 *
 * A discriminated union rather than a boolean, because the two false states are
 * not the same thing: the reader scrolled away on purpose and can be pulled back,
 * or they moved the reader themselves and should be left alone. A boolean cannot
 * say which, and the resume button's label depends on it.
 */
export type FollowMode =
  | { readonly kind: 'following' }
  | { readonly kind: 'suspended'; readonly reason: 'manual-scroll' | 'reader-scrub' };

/** What can change the follow mode. */
export type FollowAction = 'narration-page' | 'manual-scroll' | 'reader-scrub' | 'resume';

export const FOLLOWING: FollowMode = { kind: 'following' };

/** Follow is off because the reader scrolled away, and can be resumed. */
export const SUSPENDED_BY_SCROLL: FollowMode = { kind: 'suspended', reason: 'manual-scroll' };

/** Follow is off because the reader moved the page themselves. */
export const SUSPENDED_BY_SCRUB: FollowMode = { kind: 'suspended', reason: 'reader-scrub' };

/**
 * The follow mode after an action.
 *
 * `manual-scroll` and `resume` are the pair the reader actually sees: scrolling
 * away stops the page chasing them, and pressing follow hands control back. A
 * `reader-scrub` is *not* undone by a resume, because the reader put the page
 * somewhere on purpose and a stray click should not drag them off it.
 */
export function nextFollowMode(current: FollowMode, action: FollowAction): FollowMode {
  switch (action) {
    case 'manual-scroll':
      return SUSPENDED_BY_SCROLL;
    case 'reader-scrub':
      return SUSPENDED_BY_SCRUB;
    case 'resume':
      return FOLLOWING;
    case 'narration-page':
      return current;
    default: {
      const _exhaustive: never = action;
      return _exhaustive;
    }
  }
}

/** Whether the dock should offer to pull the page back to the narration. */
export function canResumeFollow(mode: FollowMode): boolean {
  return mode.kind === 'suspended' && mode.reason === 'manual-scroll';
}

/**
 * How to move the reader from where they are to where the voice is.
 *
 * Three outcomes rather than two: a page the reader is already on needs nothing,
 * a page or two away is worth animating so the eye can track it, and anything
 * further is a jump. Animating across forty pages takes long enough that the
 * reader watches the scroll instead of the text, and lands them somewhere they
 * did not choose.
 */
export type CatchUpPlan =
  | { readonly kind: 'none' }
  | { readonly kind: 'animate'; readonly pages: number; readonly durationMs: number }
  | { readonly kind: 'jump'; readonly pages: number };

/** Furthest a catch-up will animate, in pages. */
export const MAX_ANIMATED_PAGES = 3;

/** Base duration of a catch-up animation, before the per-page term. */
const CATCH_UP_BASE_MS = 250;

/** Extra duration per page travelled. */
const CATCH_UP_PER_PAGE_MS = 150;

export function catchUpPlan(fromPage: number, toPage: number): CatchUpPlan {
  const pages = Math.abs(toPage - fromPage);
  if (pages === 0) return { kind: 'none' };
  if (pages > MAX_ANIMATED_PAGES) return { kind: 'jump', pages };
  return {
    kind: 'animate',
    pages,
    durationMs: CATCH_UP_BASE_MS + pages * CATCH_UP_PER_PAGE_MS,
  };
}

// ── The dock's decisions ───────────────────────────────────────────────

/** What the transport controls should look like right now. */
export interface TransportControls {
  readonly play: boolean;
  readonly pause: boolean;
  readonly stop: boolean;
  readonly skipBack: boolean;
  readonly skipForward: boolean;
  readonly speed: boolean;
}

/**
 * Which transport controls are live.
 *
 * Derived in one place so the dock cannot draw a play button that does nothing
 * and a pause button that is live while stopped.
 *
 * `play` doubles as resume — one control, as every media player has — so it is
 * live whenever there is something loaded to play *and* the engine can speak. It
 * is disabled rather than missing when the engine cannot, because a control that
 * vanishes gives the reader no reason; the dock pairs it with
 * {@link engineAvailability}.
 */
export function transportControls(status: NarrationStatus): TransportControls {
  const loaded = status.document_id !== '';
  const active = status.state === 'playing' || status.state === 'paused';
  const playable = loaded && status.engine.available;
  return {
    play: playable && status.state !== 'playing',
    pause: status.state === 'playing',
    stop: active,
    skipBack: active,
    skipForward: active,
    speed: loaded,
  };
}

/** What the dock says about the engine, in the reader's terms. */
export interface EngineAvailability {
  /** Whether to offer playback at all. */
  readonly usable: boolean;
  readonly headline: string;
  readonly detail: string;
}

/**
 * Turn a raw read-aloud failure into words a reader can act on.
 *
 * Backend messages name file paths, model files, and internal parts; nobody
 * reading a book wants any of that. The path is dropped entirely — what is
 * missing and what to tap next is all a reader needs.
 */
export function plainNarrationMessage(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes('espeak') || lower.includes('frontend')) {
    return 'Read-aloud needs a small free helper called eSpeak NG. Install it, then press Play again.';
  }
  if (lower.includes('not been loaded') || lower.includes('not loaded')) {
    return 'Press Play — the voice loads on its own.';
  }
  if (
    lower.includes('model not found') ||
    lower.includes('.onnx') ||
    lower.includes('not found at') ||
    /[a-z]:\\/.test(lower) ||
    lower.includes('no voice') ||
    lower.includes('voice pack')
  ) {
    return 'The voice isn’t installed yet. Tap “Add the voice” and it downloads once — after that, listening works offline.';
  }
  if (lower.includes('device') || lower.includes('no audio') || lower.includes('output')) {
    return 'No sound output was found. Connect speakers or headphones, then press Play again.';
  }
  if (lower.includes('could not be loaded')) {
    return 'Press Play — the voice loads on its own. If it still does not work, tap “Add the voice”.';
  }
  return 'Something went wrong while reading aloud. Please press Play again.';
}

/**
 * The message for an engine that cannot speak, in the reader's words:
 * what is missing, and the one tap that fixes it. No file names, no
 * internal part names — those tell a reader nothing they can act on.
 */
export function engineAvailability(engine: EngineInfo): EngineAvailability {
  if (engine.available) {
    return {
      usable: true,
      headline: 'Read aloud',
      detail: 'Voice ready — press Play to listen.',
    };
  }
  const reason = engine.reason ?? 'the speech engine could not be loaded';
  return {
    usable: false,
    headline: 'Read aloud isn’t ready',
    detail: plainNarrationMessage(reason),
  };
}

/** Which span a highlight should be drawn from. */
export type HighlightScope = 'sentence' | 'word';

/**
 * Which span to paint a highlight from.
 *
 * Sentence-level is the default and the honest one: `NarrationStatus.span` is
 * the segmenter's own span, measured, not derived. Word-level is opt-in, and it
 * is only offered when the backend has apportioned timings at all — a table with
 * no speakable words reports `unavailable` and there is nothing to point at.
 *
 * The fact that a word position is *proportional* rather than measured is not
 * hidden here: it is the caller's decision to take it, and {@link SpeechPrecision}
 * is the value they decide on.
 */
export function highlightScope({
  wordLevel,
  precision,
}: {
  wordLevel: boolean;
  precision: SpeechPrecision;
}): HighlightScope {
  if (!wordLevel) return 'sentence';
  return precision === 'proportional' ? 'word' : 'sentence';
}

// ── IPC ────────────────────────────────────────────────────────────────

/** True when running inside a Tauri window rather than a plain browser. */
export { isTauri };

/**
 * Calls a narration command.
 *
 * Mirrors the guard in `@/lib/api`, written out rather than imported because
 * `call` there is private and `api.ts` is a fenced file this slice does not own.
 * Rejecting rather than throwing is what lets the browser build — the one the
 * e2e suite drives — render the dock instead of crashing on it.
 */
function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) {
    return Promise.reject(new Error(`${command} requires the desktop app`));
  }
  return invoke<T>(command, args);
}

/** Loads a document for narration, positioned at `page` (feature 271). */
export function openNarration(args: { documentId: string; page: number; text: string }) {
  return call<NarrationStatus>('tts_open', {
    documentId: args.documentId,
    page: args.page,
    text: args.text,
  });
}

/** Extends the backend's window of page text. */
export function supplyPages(args: { documentId: string; pages: NarrationPage[] }) {
  return call<NarrationStatus>('tts_supply_pages', {
    documentId: args.documentId,
    pages: args.pages,
  });
}

/**
 * The sentences of one page, as the backend segments them.
 *
 * Feature 306. The full-screen narration view shows the sentence being read
 * and the queue of the ones after it, and the backend is what knows where a
 * sentence starts and ends. The offsets are UTF-16 code units, the same unit
 * the text layer indexes with, so the highlight lands on the glyphs.
 */
export function narrationSegments(args: {
  documentId: string;
  page: number;
  text: string;
}): Promise<unknown[]> {
  return call<unknown[]>('tts_segment', {
    documentId: args.documentId,
    page: args.page,
    text: args.text,
  });
}

/** Starts or resumes playback (features 251, 253). */
export function playNarration(documentId: string) {
  return call<NarrationStatus>('tts_play', { documentId });
}

/** Suspends playback, keeping the queue (feature 252). */
export function pauseNarration(documentId: string) {
  return call<NarrationStatus>('tts_pause', { documentId });
}

/** Stops and discards everything queued (feature 254). */
export function stopNarration(documentId: string) {
  return call<NarrationStatus>('tts_stop', { documentId });
}

/** Sets the playback rate; snapped and clamped by the backend. */
export function setNarrationSpeed(args: { documentId: string; speed: number }) {
  return call<NarrationStatus>('tts_set_speed', {
    documentId: args.documentId,
    speed: args.speed,
  });
}

/** Skips forward (positive) or backward (negative) by sentences. */
export function skipNarration(args: { documentId: string; delta: number }) {
  return call<NarrationStatus>('tts_skip', { documentId: args.documentId, delta: args.delta });
}

/** Moves to one sentence. */
export function seekNarration(args: { documentId: string; page: number; utteranceIndex: number }) {
  return call<NarrationStatus>('tts_seek_utterance', {
    documentId: args.documentId,
    page: args.page,
    utteranceIndex: args.utteranceIndex,
  });
}

/** Reads the status, which is also what advances the playhead. */
export function narrationStatus(documentId: string) {
  return call<NarrationStatus>('tts_status', { documentId });
}

/** Whether the page is following the voice. */
export function narrationIsFollowing() {
  return call<boolean>('tts_is_following');
}

/** What the engine is, and whether it can run. */
export function narrationEngineInfo() {
  return call<EngineInfo>('tts_engine_info');
}

/** The on-disk chunk cache's accounting. */
export function narrationCacheStats() {
  return call<NarrationCacheStats>('tts_cache_stats');
}

/** Empties the chunk cache (feature 281). */
export function clearNarrationCache() {
  return call<number>('tts_clear_cache');
}

/** Reads an IPC payload as a {@link VoiceCatalog}, or `null` if malformed. */
export function parseVoiceCatalog(value: unknown): VoiceCatalog | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (raw.activeEngine !== null && typeof raw.activeEngine !== 'string') return null;
  if (typeof raw.selectedVoice !== 'string') return null;
  if (typeof raw.modelInstalled !== 'boolean') return null;
  if (typeof raw.paradeeInstalled !== 'boolean') return null;
  if (typeof raw.kokoroInstalled !== 'boolean') return null;
  if (typeof raw.espeakAvailable !== 'boolean') return null;
  if (!Array.isArray(raw.voices)) return null;

  const voices: VoiceOption[] = [];
  for (const item of raw.voices) {
    if (typeof item !== 'object' || item === null) return null;
    const v = item as Record<string, unknown>;
    if (
      typeof v.id !== 'string' ||
      typeof v.name !== 'string' ||
      typeof v.accent !== 'string' ||
      typeof v.gender !== 'string' ||
      typeof v.description !== 'string' ||
      typeof v.engine !== 'string' ||
      typeof v.installed !== 'boolean'
    ) {
      return null;
    }
    voices.push({
      id: v.id,
      name: v.name,
      accent: v.accent,
      gender: v.gender,
      description: v.description,
      engine: v.engine,
      installed: v.installed,
    });
  }

  return {
    activeEngine: raw.activeEngine,
    selectedVoice: raw.selectedVoice,
    modelInstalled: raw.modelInstalled,
    paradeeInstalled: raw.paradeeInstalled,
    kokoroInstalled: raw.kokoroInstalled,
    espeakAvailable: raw.espeakAvailable,
    voices,
  };
}

/** Human-readable accent label for a voice option. */
export function voiceAccentLabel(accent: string): string {
  const lower = accent.toLowerCase();
  if (lower === 'en-us') return 'US';
  if (lower === 'en-gb') return 'UK';
  return accent.toUpperCase();
}

/** Human-readable engine label for badges. */
export function engineDisplayName(backend: string): string {
  if (backend === 'paradee-8m') return 'Paradee 1.2';
  if (backend === 'kokoro-82m') return 'Kokoro';
  return backend;
}

/** Lists Paradee 8M v1.2 and installed Kokoro voices with engine status. */
export function listNarrationVoices(documentId?: string) {
  return call<VoiceCatalog>('tts_list_voices', documentId ? { documentId } : undefined);
}

/** Persists the active narration voice globally or for one document. */
export function setNarrationVoice(voice: string, documentId?: string) {
  return call<string>('tts_set_voice', documentId ? { voice, documentId } : { voice });
}

/** Downloads and verifies Paradee 8M v1.2 (8.5 MB) and reloads the engine. */
export function installParadeePack() {
  return call<string>('tts_install_paradee');
}

/** Synthesizes and plays a single word using the active narration engine. */
export function speakNarrationWord(word: string, voice?: string) {
  return call<boolean>('tts_speak_word', voice ? { word, voice } : { word });
}

/**
 * Narration customization: the skip jump, chapter jumps, per-section voices
 * and reading annotations aloud (features 257, 260, 353 and 354).
 *
 * Pure domain logic, following the `narrationTools` seam: no React, no Tauri,
 * no DOM. The dock and the settings panels own the widgets; this module owns
 * the arithmetic, so the arithmetic can be pinned by a test instead of by a
 * reader's memory of where the audio landed.
 *
 * ## What each feature means here
 *
 * - **257.** A "skip interval" is how far a forward or back skip *jumps*, in
 *   seconds. It is not a range of text to omit — that is the skip-rule model
 *   in `narrationTools`, a different thing with different failure modes.
 * - **260.** A chapter jump lands on a chapter *boundary*, never "about a
 *   minute ahead". Boundaries come from the reader with a timestamp; this
 *   module only chooses among them.
 * - **353.** A section names a voice from the page it starts on. The four
 *   Paradee voices are the closed set because that is what the installed
 *   backend can actually say; an unknown name is refused rather than passed
 *   to the engine to fail there.
 * - **354.** Annotations become utterances only when the reader has turned
 *   that on. The toggle is part of the model so "off" is a first-class state
 *   and not an empty list someone might mistake for "no annotations".
 */

// ---- 257. Custom skip intervals -------------------------------------------

/** A named jump the reader can assign to the skip buttons. */
export interface SkipInterval {
  readonly id: string;
  readonly label: string;
  /** Positive seconds. Sub-second jumps are allowed for fine pacing. */
  readonly seconds: number;
}

/** The jumps offered before the reader changes anything. */
export const DEFAULT_SKIP_INTERVALS: readonly SkipInterval[] = [
  { id: 'short', label: '10 seconds', seconds: 10 },
  { id: 'medium', label: '30 seconds', seconds: 30 },
  { id: 'long', label: '60 seconds', seconds: 60 },
];

/** The shortest jump that is still worth a button press. */
export const MIN_SKIP_SECONDS = 1;

/** The longest jump that cannot land the reader past the end in one press. */
export const MAX_SKIP_SECONDS = 600;

/** Validate one custom interval, refusing NaN, negatives and empty ids. */
export function normaliseSkipInterval(value: unknown): SkipInterval | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== 'string' || record.id.trim() === '') return null;
  if (typeof record.label !== 'string' || record.label.trim() === '') return null;
  if (typeof record.seconds !== 'number' || !Number.isFinite(record.seconds)) return null;
  if (record.seconds < MIN_SKIP_SECONDS || record.seconds > MAX_SKIP_SECONDS) return null;
  return { id: record.id, label: record.label, seconds: record.seconds };
}

/** Clamp a requested jump into the supported range. */
export function clampSkipSeconds(seconds: number): number {
  if (!Number.isFinite(seconds)) return DEFAULT_SKIP_INTERVALS[1].seconds;
  return Math.min(MAX_SKIP_SECONDS, Math.max(MIN_SKIP_SECONDS, seconds));
}

/**
 * Feature 257: where a skip of `seconds` lands.
 *
 * Clamped into `[0, durationMs]` so a jump from near the end cannot push the
 * transport into a negative time or past the last utterance. A document with
 * no duration yet has no valid target, so it returns 0 rather than a NaN that
 * would poison the seek command.
 */
export function skipTargetMs(
  fromMs: number,
  seconds: number,
  direction: -1 | 1,
  durationMs: number,
): number {
  if (!Number.isFinite(fromMs) || !Number.isFinite(durationMs) || durationMs <= 0) return 0;
  const raw = fromMs + direction * clampSkipSeconds(seconds) * 1000;
  return Math.min(durationMs, Math.max(0, raw));
}

// ---- 260. Chapter-level skip ---------------------------------------------

/** A chapter boundary, in milliseconds from the start of the audiobook. */
export interface ChapterMark {
  readonly title: string;
  readonly startMs: number;
}

/** Read chapter marks from an untrusted payload, dropping malformed rows. */
export function parseChapterMarks(value: unknown): ChapterMark[] {
  if (!Array.isArray(value)) return [];
  const marks: ChapterMark[] = [];
  for (const row of value) {
    if (typeof row !== 'object' || row === null) continue;
    const record = row as Record<string, unknown>;
    if (typeof record.title !== 'string' || record.title.trim() === '') continue;
    if (typeof record.startMs !== 'number' || !Number.isFinite(record.startMs)) continue;
    if (record.startMs < 0) continue;
    marks.push({ title: record.title, startMs: record.startMs });
  }
  return marks.sort((a, b) => a.startMs - b.startMs);
}

/** The chapter the playhead is inside, or null before the first boundary. */
export function chapterAt(marks: readonly ChapterMark[], atMs: number): ChapterMark | null {
  let found: ChapterMark | null = null;
  for (const mark of marks) {
    if (mark.startMs > atMs) break;
    found = mark;
  }
  return found;
}

/**
 * Feature 260: where a chapter skip lands.
 *
 * Strictly past `fromMs` in the requested direction — a skip at a boundary
 * must never return the boundary it is already on, or the button would do
 * nothing twice in a row. Returns null when there is no such chapter, so the
 * caller can disable the control rather than jump to a made-up position.
 */
export function chapterSkipTarget(
  marks: readonly ChapterMark[],
  fromMs: number,
  direction: -1 | 1,
): ChapterMark | null {
  if (!Number.isFinite(fromMs) || marks.length === 0) return null;
  const ordered = [...marks].sort((a, b) => a.startMs - b.startMs);
  if (direction === 1) return ordered.find((mark) => mark.startMs > fromMs) ?? null;
  const before = ordered.filter((mark) => mark.startMs < fromMs);
  return before.length === 0 ? null : before[before.length - 1];
}

// ---- 353. Per-section voice switching ------------------------------------

/** The four voices the installed Paradee pack can actually say. */
export const PARADEE_VOICES: readonly string[] = ['af_heart', 'bf_isabella', 'am_puck', 'bm_fable'];

/** A voice choice that takes effect from a page onward. */
export interface VoiceSection {
  readonly fromPage: number;
  readonly voice: string;
}

/** The accent eSpeak must use for a voice, matching the Rust backend. */
export function voiceAccent(voice: string): 'en-gb' | 'en-us' {
  return voice.startsWith('bf_') || voice.startsWith('bm_') ? 'en-gb' : 'en-us';
}

/** Whether the backend can say this voice at all. */
export function isKnownVoice(voice: string): boolean {
  return PARADEE_VOICES.includes(voice);
}

/**
 * Read voice sections from an untrusted payload: drop unknown voices, invalid
 * pages and duplicate starts, keeping the last choice for a page.
 */
export function parseVoiceSections(value: unknown): VoiceSection[] {
  if (!Array.isArray(value)) return [];
  const byStart = new Map<number, string>();
  for (const row of value) {
    if (typeof row !== 'object' || row === null) continue;
    const record = row as Record<string, unknown>;
    if (typeof record.fromPage !== 'number' || !Number.isInteger(record.fromPage)) continue;
    if (record.fromPage < 1) continue;
    if (typeof record.voice !== 'string' || !isKnownVoice(record.voice)) continue;
    byStart.set(record.fromPage, record.voice);
  }
  return [...byStart.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([fromPage, voice]) => ({ fromPage, voice }));
}

/**
 * Feature 353: the voice that should read `page`.
 *
 * The last section at or before the page wins; pages before every section use
 * the fallback voice. An invalid page returns the fallback rather than a
 * voice chosen from a corrupt section list.
 */
export function voiceForPage(
  sections: readonly VoiceSection[],
  page: number,
  fallback = 'af_heart',
): string {
  if (!Number.isInteger(page) || page < 1) return fallback;
  let voice = fallback;
  for (const section of sections) {
    if (section.fromPage > page) break;
    voice = section.voice;
  }
  return voice;
}

// ---- 354. Reading annotations aloud ---------------------------------------

/** One annotation the reader might want the voice to speak. */
export interface SpeakableAnnotation {
  readonly page: number;
  readonly text: string;
  /** Optional author of a comment, kept out of the spoken words by default. */
  readonly author?: string;
}

/** The single utterance for one annotation, with or without its author. */
export function annotationUtterance(
  annotation: SpeakableAnnotation,
  includeAuthor = false,
): string | null {
  const text = annotation.text.trim();
  if (text === '') return null;
  const page = Number.isInteger(annotation.page) && annotation.page > 0 ? annotation.page : 0;
  const where = page > 0 ? `Page ${page}: ` : '';
  const author =
    includeAuthor && annotation.author && annotation.author.trim() !== ''
      ? `${annotation.author.trim()} said: `
      : '';
  return `${where}${author}${text}`;
}

/**
 * Feature 354: the utterances to append to the narration.
 *
 * Empty when the toggle is off, even if the document has annotations — that
 * is the point of a toggle. Empty text is dropped; the reader cannot hear a
 * note that has no words in it.
 */
export function annotationsToUtterances(
  annotations: readonly SpeakableAnnotation[],
  enabled: boolean,
  includeAuthor = false,
): string[] {
  if (!enabled) return [];
  return annotations
    .map((annotation) => annotationUtterance(annotation, includeAuthor))
    .filter((utterance): utterance is string => utterance !== null);
}

/** Label for the setting that turns feature 354 on and off. */
export function annotationNarrationLabel(enabled: boolean): string {
  return enabled ? 'Read notes and comments aloud' : 'Skip notes and comments';
}

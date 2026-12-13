/**
 * Accessibility and health features that are logic, not hardware or model
 * work: spoken navigation cues, voice-speed presets, a plain-language mode,
 * minimum contrast enforcement, a crash-recovery session log and honest
 * offline fallbacks (features 849, 851, 855, 866, 874 and 877).
 *
 * Haptic feedback, braille displays, one-handed mobile layouts, auto-
 * brightness and DAISY export need a device, an OS API or a conversion engine
 * this desktop build does not have; those are recorded as blocked in
 * `OPEN-DECISIONS.md`. Everything here runs and is tested on this machine.
 */

// ---- 849. Audio cues for navigation ---------------------------------------

/** A navigation moment that can be announced without looking at the screen. */
export type NavAction = 'next_page' | 'previous_page' | 'bookmark' | 'error' | 'finish';

/** A short tone: frequency, duration and the words the UI shows beside it. */
export interface AudioCue {
  readonly frequencyHz: number;
  readonly durationMs: number;
  readonly label: string;
}

/** Distinct tones, so a reader can tell a page turn from an error by ear. */
export const AUDIO_CUES: Readonly<Record<NavAction, AudioCue>> = {
  next_page: { frequencyHz: 660, durationMs: 70, label: 'Page forward' },
  previous_page: { frequencyHz: 520, durationMs: 70, label: 'Page back' },
  bookmark: { frequencyHz: 880, durationMs: 110, label: 'Bookmark' },
  error: { frequencyHz: 220, durationMs: 160, label: 'Something went wrong' },
  finish: { frequencyHz: 990, durationMs: 200, label: 'Finished' },
};

/** The cue to play, or null when the reader has turned cues off. */
export function audioCueFor(action: NavAction, enabled: boolean): AudioCue | null {
  return enabled ? AUDIO_CUES[action] : null;
}

// ---- 851. Voice speed presets for accessibility ---------------------------

/** The three speeds offered in the accessibility panel. */
export type AccessibilitySpeed = 'gentle' | 'standard' | 'brisk';

export const ACCESSIBILITY_SPEEDS: readonly AccessibilitySpeed[] = ['gentle', 'standard', 'brisk'];

/** Speeds stay inside the narration engine's supported 0.5x to 3x range. */
export const ACCESSIBILITY_SPEED_VALUES: Readonly<Record<AccessibilitySpeed, number>> = {
  gentle: 0.75,
  standard: 1,
  brisk: 1.5,
};

export function accessibilitySpeedLabel(preset: AccessibilitySpeed): string {
  switch (preset) {
    case 'gentle':
      return 'Gentle (0.75x)';
    case 'standard':
      return 'Standard (1x)';
    case 'brisk':
      return 'Brisk (1.5x)';
  }
}

// ---- 855. Plain-language mode ---------------------------------------------

/**
 * A small, curated substitution list — not a model.
 *
 * Only pairs that are genuinely plainer are included. A thesaurus would be
 * worse than useless here: replacing "additional" with "supplementary" would
 * make the text harder while claiming to simplify it.
 */
export const PLAIN_LANGUAGE_SWAPS: Readonly<Record<string, string>> = {
  additional: 'more',
  approximately: 'about',
  commence: 'start',
  demonstrate: 'show',
  derogatory: 'insulting',
  expedite: 'speed up',
  facilitate: 'help',
  fundamental: 'basic',
  initialize: 'start',
  subsequently: 'later',
  sufficient: 'enough',
  terminate: 'end',
  utilize: 'use',
  verify: 'check',
};

/** Rewrite a passage using whole-word, case-preserving substitutions. */
export function simplifyPhrase(text: string): string {
  return text.replace(/[A-Za-z]+/g, (word) => {
    const replacement = PLAIN_LANGUAGE_SWAPS[word.toLowerCase()];
    if (replacement === undefined) return word;
    if (word === word.toUpperCase()) return replacement.toUpperCase();
    if (word[0] === word[0].toUpperCase()) {
      return replacement[0].toUpperCase() + replacement.slice(1);
    }
    return replacement;
  });
}

/** How many words the simplifier actually changed. */
export function simplificationCount(text: string): number {
  const before = text.match(/[A-Za-z]+/g) ?? [];
  return before.filter((word) => word.toLowerCase() in PLAIN_LANGUAGE_SWAPS).length;
}

// ---- 866. Minimum contrast enforcement ------------------------------------

/** Parse `#rgb` or `#rrggbb` into channels, or null when it is not a hex colour. */
export function parseHexColour(value: string): [number, number, number] | null {
  const raw = value.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(raw)) {
    return [0, 1, 2].map((index) => parseInt(raw[index] + raw[index], 16)) as [
      number,
      number,
      number,
    ];
  }
  if (/^[0-9a-f]{6}$/i.test(raw)) {
    return [0, 2, 4].map((index) => parseInt(raw.slice(index, index + 2), 16)) as [
      number,
      number,
      number,
    ];
  }
  return null;
}

/** Relative luminance per WCAG 2.1. */
function luminance(rgb: readonly [number, number, number]): number {
  const channels = rgb.map((value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/** WCAG contrast ratio between two opaque colours, from 1 to 21. */
export function contrastRatio(foreground: string, background: string): number | null {
  const fg = parseHexColour(foreground);
  const bg = parseHexColour(background);
  if (fg === null || bg === null) return null;
  const light = Math.max(luminance(fg), luminance(bg));
  const dark = Math.min(luminance(fg), luminance(bg));
  return (light + 0.05) / (dark + 0.05);
}

function toHex(rgb: readonly [number, number, number]): string {
  return `#${rgb.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Feature 866: darken a light foreground, or lighten a dark one, until it
 * reaches the requested ratio against the background. Returns null if the
 * colours cannot be parsed. The stepwise mix keeps the reader's hue — a
 * theme is a design choice, and this changes only its lightness.
 */
export function enforceContrast(
  foreground: string,
  background: string,
  minimumRatio = 4.5,
): string | null {
  const fg = parseHexColour(foreground);
  const bg = parseHexColour(background);
  if (fg === null || bg === null) return null;
  const target = Math.max(1, Math.min(21, minimumRatio));
  const bgLuminance = luminance(bg);
  const towards = bgLuminance > 0.5 ? 0 : 255;
  let candidate: [number, number, number] = [...fg];
  for (let step = 0; step <= 100; step += 1) {
    const ratio =
      (Math.max(luminance(candidate), bgLuminance) + 0.05) /
      (Math.min(luminance(candidate), bgLuminance) + 0.05);
    if (ratio >= target) return toHex(candidate);
    candidate = candidate.map((value) => value + (towards - value) * 0.05) as [
      number,
      number,
      number,
    ];
  }
  return null;
}

// ---- 874. Crash-recovery session log --------------------------------------

/** One reversible thing the reader did, written while the app is alive. */
export interface SessionEvent {
  readonly at: number;
  readonly kind: 'open' | 'page' | 'bookmark' | 'note';
  readonly documentId?: string;
  readonly page?: number;
}

/** Keep the log bounded so a long session cannot fill the disk. */
export const SESSION_LOG_LIMIT = 200;

export function appendSessionEvent(
  log: readonly SessionEvent[],
  event: SessionEvent,
): SessionEvent[] {
  return [...log, event].slice(-SESSION_LOG_LIMIT);
}

/** The state a recovered session should restore from the tail of the log. */
export function replaySession(log: readonly SessionEvent[]): {
  documentId: string | null;
  page: number;
} {
  let documentId: string | null = null;
  let page = 1;
  for (const event of log) {
    if (event.documentId !== undefined) documentId = event.documentId;
    if (event.kind === 'page' && Number.isInteger(event.page) && (event.page ?? 0) > 0) {
      page = event.page as number;
    }
  }
  return { documentId, page };
}

// ---- 877. Honest offline fallbacks ----------------------------------------

/** A feature that was written as optionally online in the blueprint. */
export type OnlineFeature = 'dictionary' | 'translation' | 'cover_fetch' | 'ai' | 'sync';

/** What the reader can still do when the network is gone. */
export function offlineFallback(
  feature: OnlineFeature,
  online: boolean,
): { available: boolean; label: string } {
  if (online) return { available: true, label: 'Online' };
  switch (feature) {
    case 'dictionary':
      return { available: true, label: 'Offline dictionary' };
    case 'cover_fetch':
      return { available: false, label: 'Covers appear when online' };
    case 'ai':
      return { available: true, label: 'Local model only' };
    case 'sync':
      return { available: false, label: 'Sync paused until online' };
    case 'translation':
      return { available: false, label: 'Translation needs the local pack' };
  }
}

/**
 * The accessibility and health store (features 831-846, 857-864, 868-873).
 *
 * ## One owner for the document's attributes
 *
 * The settings that change how the document *looks* - dyslexia spacing, the
 * reading font, font scaling, the cursor, reduced motion, the focus ring -
 * are applied to `<html>` as `data-*` attributes, and the stylesheet in
 * `src/styles/accessibility.css` keys off them. The attributes live in
 * exactly one place: this store. A second writer would leave a stale
 * attribute behind - a `data-font-scale="1.2"` after the reader has turned
 * scaling off is a bug they cannot see, because the text still looks scaled.
 *
 * So there is exactly one writer: a subscription on the store itself. Every
 * change to the state writes the document, including the change that arrives
 * from storage when the app rehydrates and that no setter ever sees.
 *
 * ## A reminder is a schedule, and the state remembers when it last fired
 *
 * The store holds the schedule and the timestamp of the last firing; the
 * *time a reminder is due* is derived from those two, by `reminderDue` in
 * `@/lib/accessibility`. Nothing ticks, so nothing has to survive a reload,
 * a sleep or a crash.
 *
 * ## The one asynchronous thing, and its guard
 *
 * Reading the ambient light is genuinely asynchronous: the sensor delivers
 * its reading whenever it feels like it, so two reads can resolve in the
 * opposite order to the one they were made in. The store guards it with a
 * monotonically increasing token, exactly as `src/store/dictionary.ts` guards
 * `lookup`: a response whose token is no longer the newest is dropped rather
 * than queued.
 */

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  DEFAULT_SHORTCUTS,
  PLATFORM,
  REMINDER_DEFAULTS,
  REMINDER_KINDS,
  SHORTCUT_PROFILE_IDS,
  applyProfile,
  parseChord,
  pruneUsage,
  recordUsage,
  usageDate,
  type DailyUsage,
  type ReminderKind,
  type ReminderSchedule,
  type Shortcut,
  type ShortcutProfileId,
} from '@/lib/accessibility';

/** The font the text layer is set in. */
export type ReadingFont = 'default' | 'dyslexic';

/** How big the pointer is. */
export type CursorScale = 'default' | 'large' | 'xlarge';

/** The bounds of the font-scale multiplier. */
export const FONT_SCALE_MIN = 0.8;
export const FONT_SCALE_MAX = 2.5;

/** The bounds of the focus ruler's height, in pixels. */
export const FOCUS_RULER_MIN = 12;
export const FOCUS_RULER_MAX = 96;

/** The bounds of the session limit, in minutes. Zero means no limit. */
export const SESSION_LIMIT_MAX = 24 * 60;

/**
 * Reads the ambient light level.
 *
 * A function rather than a sensor object, so the race it can cause can be
 * tested without a sensor.
 */
export type AmbientLightReader = () => Promise<number | null>;

/**
 * The newest ambient-light request's token.
 *
 * Module-level, like the dictionary store's `lookupToken`: it guards against
 * a race, it is not state the UI renders, and keeping it out of the store
 * avoids a re-render per reading.
 */
let ambientToken = 0;

/**
 * When the app started.
 *
 * A session is the app's lifetime, not a stored fact, so it is deliberately
 * not persisted: a reload starts a new session, and a session limit that
 * survived a reload would not be a session limit.
 */
const sessionStartedAt = Date.now();

/**
 * How long the reader has had the app open, in minutes.
 */
export function minutesThisSession(now: Date = new Date()): number {
  return Math.max(0, (now.getTime() - sessionStartedAt) / 60_000);
}

/**
 * The part of the state that the document's attributes are written from.
 *
 * Narrow on purpose: the function that applies them should not be able to
 * reach the shortcuts or the usage rows, so it cannot accidentally depend
 * on them.
 */
export interface DocumentAccessibility {
  readonly focusRulerEnabled: boolean;
  readonly focusRulerHeight: number;
  readonly dyslexiaSpacing: boolean;
  readonly readingFont: ReadingFont;
  readonly fontScale: number;
  readonly cursorScale: CursorScale;
  readonly reducedMotion: boolean;
  readonly focusVisible: boolean;
  readonly animationSpeed: number;
  readonly stickyKeysFriendly: boolean;
  readonly simplifiedUi: boolean;
  readonly bigTouch: boolean;
  readonly safeMode: boolean;
}

/**
 * Writes an attribute, or removes it.
 *
 * Removal is the important half: a setting that is off has to leave no
 * trace, and the difference between "off" and "off but the attribute is
 * still there" is invisible to the reader and permanent in the DOM.
 */
function writeAttribute(root: HTMLElement, name: string, value: string | null): void {
  if (value === null) {
    if (root.hasAttribute(name)) root.removeAttribute(name);
    return;
  }
  if (root.getAttribute(name) !== value) root.setAttribute(name, value);
}

/**
 * Writes a custom property, or removes it.
 */
function writeProperty(root: HTMLElement, name: string, value: string | null): void {
  if (value === null) {
    if (root.style.getPropertyValue(name) !== '') root.style.removeProperty(name);
    return;
  }
  if (root.style.getPropertyValue(name) !== value) root.style.setProperty(name, value);
}

/**
 * Applies the accessibility settings to the document root.
 *
 * The stylesheet keys off these attributes, so this function *is* the
 * feature: a rule that never fires and a rule that fires with the wrong
 * value look exactly the same to a reader.
 */
export function applyAccessibilityToDocument(state: DocumentAccessibility): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;

  writeAttribute(root, 'data-dyslexia-spacing', state.dyslexiaSpacing ? 'true' : null);
  writeAttribute(root, 'data-reading-font', state.readingFont === 'dyslexic' ? 'dyslexic' : null);
  writeAttribute(root, 'data-font-scale', state.fontScale === 1 ? null : String(state.fontScale));
  writeAttribute(
    root,
    'data-cursor-scale',
    state.cursorScale === 'default' ? null : state.cursorScale,
  );
  writeAttribute(root, 'data-reduced-motion', state.reducedMotion ? 'true' : null);
  writeAttribute(root, 'data-focus-visible', state.focusVisible ? 'true' : null);
  writeAttribute(root, 'data-sticky-keys', state.stickyKeysFriendly ? 'true' : null);
  writeAttribute(root, 'data-simplified-ui', state.simplifiedUi ? 'true' : null);
  writeAttribute(root, 'data-big-touch', state.bigTouch ? 'true' : null);
  writeAttribute(root, 'data-safe-mode', state.safeMode ? 'true' : null);
  // `data-animation-speed` belongs to the appearance store, which owns the
  // app's animation speed. This store's speed is a different number - a
  // multiplier rather than a named pace - so it travels as a custom property
  // and leaves the attribute alone.

  // The font scale is a number, and a number cannot live in an attribute
  // that CSS can multiply. It travels as a custom property next to the
  // attribute that switches the rule on, and both are removed together.
  writeProperty(root, '--font-scale', state.fontScale === 1 ? null : String(state.fontScale));
  writeProperty(root, '--motion-speed', String(state.animationSpeed));
  writeProperty(root, '--focus-ruler-height', `${state.focusRulerHeight}px`);
}

/** The shape of the store. */
export interface AccessibilityState extends DocumentAccessibility {
  /** Whether the line focus ruler is drawn. */
  focusRulerEnabled: boolean;
  /** How tall the focus ruler is, in pixels. */
  focusRulerHeight: number;
  /** Whether the colourblind-safe highlight palette is offered. */
  colorblindSafePalette: boolean;
  /** The reader's own chord bindings, by command id. */
  shortcuts: Record<string, Shortcut>;
  /** Which profile the bindings came from. */
  activeProfile: ShortcutProfileId;
  /** The four health reminders, by kind. */
  reminders: Record<ReminderKind, ReminderSchedule>;
  /** When each reminder last fired. */
  reminderFiredAt: Record<ReminderKind, string | null>;
  /** The reader's reading, by day. */
  dailyUsage: Record<string, DailyUsage>;
  /** How long a session may run, in minutes. Zero means no limit. */
  sessionLimitMinutes: number;
  /** The last ambient light reading, in lux, when the platform has one. */
  ambientIlluminance: number | null;

  setFocusRulerEnabled: (enabled: boolean) => void;
  setFocusRulerHeight: (height: number) => void;
  setDyslexiaSpacing: (enabled: boolean) => void;
  setReadingFont: (font: ReadingFont) => void;
  setFontScale: (scale: number) => void;
  setCursorScale: (scale: CursorScale) => void;
  setReducedMotion: (reduced: boolean) => void;
  setFocusVisible: (visible: boolean) => void;
  setAnimationSpeed: (speed: number) => void;
  setStickyKeysFriendly: (friendly: boolean) => void;
  setColorblindSafePalette: (safe: boolean) => void;
  setSimplifiedUi: (simplified: boolean) => void;
  setBigTouch: (big: boolean) => void;
  setSafeMode: (safe: boolean) => void;

  /** Binds a command to a chord. The chord is canonicalised on the way in. */
  setShortcut: (commandId: string, chord: Shortcut) => void;
  /** Puts one command back to its shipped binding. */
  resetShortcut: (commandId: string) => void;
  /** Applies a profile's rebindings on top of the reader's own. */
  applyShortcutProfile: (profile: ShortcutProfileId) => void;
  /** Puts every command back to its shipped binding. */
  resetShortcuts: () => void;
  /** Puts every command back to the bindings its profile ships with. */
  resetToProfile: (profile: ShortcutProfileId) => void;

  setReminderEnabled: (kind: ReminderKind, enabled: boolean) => void;
  setReminderInterval: (kind: ReminderKind, minutes: number) => void;
  /** Records that a reminder has fired, so the next one is an interval away. */
  markReminderFired: (kind: ReminderKind, at: string) => void;

  /** Adds reading time and pages to a day. */
  recordReading: (minutes: number, pages: number) => void;
  setSessionLimitMinutes: (minutes: number) => void;

  /**
   * Reads the ambient light level.
   *
   * The reader is injected so the race can be tested without a sensor, and
   * so the store does not depend on a browser API that most browsers do not
   * have.
   */
  readAmbientLight: (read: AmbientLightReader) => Promise<void>;
}

/** The state the app starts with. */
const INITIAL_STATE = {
  focusRulerEnabled: false,
  focusRulerHeight: 28,
  dyslexiaSpacing: false,
  readingFont: 'default' as ReadingFont,
  fontScale: 1,
  cursorScale: 'default' as CursorScale,
  reducedMotion: false,
  focusVisible: false,
  animationSpeed: 1,
  stickyKeysFriendly: false,
  colorblindSafePalette: false,
  shortcuts: { ...DEFAULT_SHORTCUTS } as Record<string, Shortcut>,
  activeProfile: 'default' as ShortcutProfileId,
  reminders: { ...REMINDER_DEFAULTS } as Record<ReminderKind, ReminderSchedule>,
  reminderFiredAt: {
    eye: null,
    posture: null,
    water: null,
    blueLight: null,
  } as Record<ReminderKind, string | null>,
  dailyUsage: {} as Record<string, DailyUsage>,
  sessionLimitMinutes: 0,
  simplifiedUi: false,
  bigTouch: false,
  safeMode: false,
  ambientIlluminance: null as number | null,
};

// ── Reading persisted state ───────────────────────────────────────────────

/**
 * Reads an unknown value as a record, without a cast.
 *
 * Persisted state is not type-checked at runtime, so everything that comes
 * back out of storage is `unknown` until it has been looked at.
 */
function recordOf(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null) return null;
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    result[key] = Reflect.get(value, key);
  }
  return result;
}

/** A boolean, or the fallback. */
function booleanOf(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** A finite number, or the fallback. */
function numberOf(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Canonicalises the persisted chords.
 *
 * Persisted state is not type-checked at runtime, and a chord written by an
 * older build - or by a hand-edited localStorage - may not be a chord at
 * all. One that cannot be parsed is dropped rather than kept: a binding
 * that fires on nothing is a binding the reader cannot get rid of.
 */
function canonicalShortcuts(value: unknown): Record<string, Shortcut> {
  const record = recordOf(value);
  const result: Record<string, Shortcut> = { ...DEFAULT_SHORTCUTS };
  if (!record) return result;
  for (const [id, chord] of Object.entries(record)) {
    if (typeof chord !== 'string') continue;
    const canonical = parseChord(chord, PLATFORM);
    if (canonical !== null) result[id] = canonical;
  }
  return result;
}

/** The usage rows, each one checked. */
function usageOf(value: unknown): Record<string, DailyUsage> {
  const record = recordOf(value);
  const result: Record<string, DailyUsage> = {};
  if (!record) return result;
  for (const [date, row] of Object.entries(record)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const fields = recordOf(row);
    if (!fields) continue;
    const minutes = fields['minutesRead'];
    const pages = fields['pagesRead'];
    if (typeof minutes !== 'number' || typeof pages !== 'number') continue;
    result[date] = { date, minutesRead: minutes, pagesRead: pages };
  }
  return result;
}

/** The reminder schedules, each one checked. */
function remindersOf(
  value: unknown,
  fallback: Record<ReminderKind, ReminderSchedule>,
): Record<ReminderKind, ReminderSchedule> {
  const record = recordOf(value);
  const result: Record<ReminderKind, ReminderSchedule> = { ...fallback };
  if (!record) return result;
  for (const kind of REMINDER_KINDS) {
    const fields = recordOf(record[kind]);
    if (!fields) continue;
    const interval = fields['intervalMinutes'];
    result[kind] = {
      kind,
      intervalMinutes: numberOf(interval, fallback[kind].intervalMinutes),
      enabled: booleanOf(fields['enabled'], fallback[kind].enabled),
    };
  }
  return result;
}

/** When each reminder last fired. */
function firedAtOf(
  value: unknown,
  fallback: Record<ReminderKind, string | null>,
): Record<ReminderKind, string | null> {
  const record = recordOf(value);
  const result: Record<ReminderKind, string | null> = { ...fallback };
  if (!record) return result;
  for (const kind of REMINDER_KINDS) {
    const fired = record[kind];
    if (typeof fired === 'string' || fired === null) result[kind] = fired;
  }
  return result;
}

/**
 * Merges the persisted state over the defaults.
 *
 * Every field is checked, because nothing that comes out of localStorage is
 * trusted: a value that is not what it claims to be falls back to the
 * default rather than into the running app.
 */
function mergeAccessibility(persisted: unknown, current: AccessibilityState): AccessibilityState {
  const record = recordOf(persisted);
  if (!record) return current;

  const readingFont = record['readingFont'] === 'dyslexic' ? 'dyslexic' : current.readingFont;
  const cursorScale =
    record['cursorScale'] === 'large' || record['cursorScale'] === 'xlarge'
      ? record['cursorScale']
      : current.cursorScale;
  const activeProfile = SHORTCUT_PROFILE_IDS.find((id) => id === record['activeProfile']);

  return {
    ...current,
    focusRulerEnabled: booleanOf(record['focusRulerEnabled'], current.focusRulerEnabled),
    focusRulerHeight: numberOf(record['focusRulerHeight'], current.focusRulerHeight),
    dyslexiaSpacing: booleanOf(record['dyslexiaSpacing'], current.dyslexiaSpacing),
    readingFont,
    fontScale: numberOf(record['fontScale'], current.fontScale),
    cursorScale,
    reducedMotion: booleanOf(record['reducedMotion'], current.reducedMotion),
    focusVisible: booleanOf(record['focusVisible'], current.focusVisible),
    animationSpeed: numberOf(record['animationSpeed'], current.animationSpeed),
    stickyKeysFriendly: booleanOf(record['stickyKeysFriendly'], current.stickyKeysFriendly),
    colorblindSafePalette: booleanOf(
      record['colorblindSafePalette'],
      current.colorblindSafePalette,
    ),
    simplifiedUi: booleanOf(record['simplifiedUi'], current.simplifiedUi),
    bigTouch: booleanOf(record['bigTouch'], current.bigTouch),
    safeMode: booleanOf(record['safeMode'], current.safeMode),
    sessionLimitMinutes: numberOf(record['sessionLimitMinutes'], current.sessionLimitMinutes),
    activeProfile: activeProfile ?? current.activeProfile,
    shortcuts: canonicalShortcuts(record['shortcuts']),
    reminders: remindersOf(record['reminders'], current.reminders),
    reminderFiredAt: firedAtOf(record['reminderFiredAt'], current.reminderFiredAt),
    dailyUsage: pruneUsage(usageOf(record['dailyUsage']), usageDate(new Date())),
    // A reading is a moment, not a setting: it is never carried over.
    ambientIlluminance: null,
  };
}

/**
 * The shipped binding for a command, if there is one.
 *
 * A command id is a plain string at the boundary, so the lookup cannot be
 * typed as an index into the defaults; it is checked instead.
 */
function defaultShortcut(commandId: string): Shortcut | undefined {
  const record = recordOf(DEFAULT_SHORTCUTS);
  if (!record) return undefined;
  const chord = record[commandId];
  return typeof chord === 'string' ? chord : undefined;
}
export const useAccessibility = create<AccessibilityState>()(
  persist(
    (set, get) => ({
      ...INITIAL_STATE,

      setFocusRulerEnabled: (focusRulerEnabled) => set({ focusRulerEnabled }),
      setFocusRulerHeight: (focusRulerHeight) =>
        set({
          focusRulerHeight: Math.min(
            FOCUS_RULER_MAX,
            Math.max(FOCUS_RULER_MIN, Math.round(focusRulerHeight)),
          ),
        }),
      setDyslexiaSpacing: (dyslexiaSpacing) => set({ dyslexiaSpacing }),
      setReadingFont: (readingFont) => set({ readingFont }),
      setFontScale: (fontScale) =>
        set({
          fontScale: Math.min(
            FONT_SCALE_MAX,
            Math.max(FONT_SCALE_MIN, Math.round(fontScale * 100) / 100),
          ),
        }),
      setCursorScale: (cursorScale) => set({ cursorScale }),
      setReducedMotion: (reducedMotion) => set({ reducedMotion }),
      setFocusVisible: (focusVisible) => set({ focusVisible }),
      setAnimationSpeed: (animationSpeed) =>
        set({
          animationSpeed: Math.min(3, Math.max(0, Math.round(animationSpeed * 100) / 100)),
        }),
      setStickyKeysFriendly: (stickyKeysFriendly) => set({ stickyKeysFriendly }),
      setColorblindSafePalette: (colorblindSafePalette) => set({ colorblindSafePalette }),
      setSimplifiedUi: (simplifiedUi) => set({ simplifiedUi }),
      setBigTouch: (bigTouch) => set({ bigTouch }),
      setSafeMode: (safeMode) => set({ safeMode }),

      setShortcut: (commandId, chord) => {
        const canonical = parseChord(chord, PLATFORM);
        if (canonical === null) return;
        set({
          shortcuts: { ...get().shortcuts, [commandId]: canonical },
          // A hand-edited binding is no longer the profile's binding.
          activeProfile: 'default',
        });
      },

      resetShortcut: (commandId) => {
        const fallback = defaultShortcut(commandId);
        if (fallback === undefined) return;
        set({
          shortcuts: { ...get().shortcuts, [commandId]: fallback },
          activeProfile: 'default',
        });
      },

      applyShortcutProfile: (profile) => {
        const applied = applyProfile(profile, get().shortcuts);
        const canonical: Record<string, Shortcut> = {};
        for (const [id, chord] of Object.entries(applied)) {
          const parsed = parseChord(chord, PLATFORM);
          if (parsed !== null) canonical[id] = parsed;
        }
        set({ shortcuts: canonical, activeProfile: profile });
      },

      resetShortcuts: () => set({ shortcuts: { ...DEFAULT_SHORTCUTS }, activeProfile: 'default' }),

      resetToProfile: (profile) => {
        const fresh = applyProfile(profile, DEFAULT_SHORTCUTS);
        const canonical: Record<string, Shortcut> = {};
        for (const [id, chord] of Object.entries(fresh)) {
          const parsed = parseChord(chord, PLATFORM);
          if (parsed !== null) canonical[id] = parsed;
        }
        set({ shortcuts: canonical, activeProfile: profile });
      },

      setReminderEnabled: (kind, enabled) => {
        const reminders = { ...get().reminders, [kind]: { ...get().reminders[kind], enabled } };
        set({ reminders });
      },

      setReminderInterval: (kind, intervalMinutes) => {
        const reminders = {
          ...get().reminders,
          [kind]: {
            ...get().reminders[kind],
            intervalMinutes: Math.min(24 * 60, Math.max(1, Math.round(intervalMinutes))),
          },
        };
        set({ reminders });
      },

      markReminderFired: (kind, at) =>
        set({ reminderFiredAt: { ...get().reminderFiredAt, [kind]: at } }),

      recordReading: (minutes, pages) => {
        const today = usageDate(new Date());
        set({ dailyUsage: recordUsage(get().dailyUsage, today, minutes, pages, today) });
      },

      setSessionLimitMinutes: (sessionLimitMinutes) =>
        set({
          sessionLimitMinutes: Math.min(
            SESSION_LIMIT_MAX,
            Math.max(0, Math.round(sessionLimitMinutes)),
          ),
        }),

      readAmbientLight: async (read) => {
        const token = ++ambientToken;
        const illuminance = await read();
        // Only the newest reading may write. A stale response is dropped,
        // not queued: the reader has already moved on.
        if (token === ambientToken) {
          set({ ambientIlluminance: illuminance });
        }
      },
    }),
    {
      name: 'papyrus.accessibility',
      version: 1,
      merge: mergeAccessibility,
      // The ambient reading is a moment, not a setting.
      partialize: (state) => {
        const rest: Partial<AccessibilityState> = { ...state };
        delete rest.ambientIlluminance;
        return rest;
      },
    },
  ),
);

/**
 * Applies the document's attributes whenever the state changes.
 *
 * A subscription rather than a call in every setter: it also covers the
 * state that arrives from storage when the app rehydrates, which no setter
 * sees. And it applies the settings exactly once per change, rather than
 * once per setter that happens to touch a document-level field.
 */
if (typeof document !== 'undefined') {
  useAccessibility.subscribe((state) => applyAccessibilityToDocument(state));
}

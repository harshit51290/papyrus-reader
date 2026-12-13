/**
 * Accessibility and health: keyboard chords, shortcut profiles, reading
 * statistics, and the eye-strain rules.
 *
 * ## Why a chord is not a key event
 *
 * A shortcut that is stored as a key event is stored as a browser's opinion
 * about one press. `KeyboardEvent.key` is `" "` for the space bar on one
 * browser and `"Spacebar"` on another; it is `"ArrowUp"` on all of them and
 * `"Up"` on the one that shipped in 1998; `metaKey` means Command on a Mac
 * and the Windows key everywhere else. Two readers on two platforms would
 * end up with two different bindings for the same physical gesture, and
 * neither would know why theirs stopped working.
 *
 * So a shortcut is a **normalised chord**: a canonical string like
 * `Mod+Shift+F` or `ArrowUp`. The normalisation happens once, at the
 * boundary, and everything downstream - the editor, the conflict check, the
 * profile presets, the stored preference - deals in chords.
 *
 * ## Why a reminder is a schedule and not a timer
 *
 * A health break recurs. A timer counts down and has to be kept alive across
 * a reload, a sleep and a crash; a schedule is a *fact about the reader's
 * intent* - "an eye break every twenty minutes" - and the time it is due is
 * derived from the last time it fired. Nothing is ticking.
 *
 * ## Why a usage record is one row per day
 *
 * The reader wants to see how much they actually read. That question is
 * answered by days, not by sessions: "you read 40 minutes yesterday" is a
 * fact about yesterday. The store keeps a bounded window of days so a reader
 * who has used the app for two years does not carry two years of rows in
 * localStorage.
 *
 * ## Nothing here touches the DOM
 *
 * Every function is a function of its arguments, so a shortcut decision, a
 * reminder decision and a contrast decision can all be tested without a
 * browser.
 */

import { countWords } from '@/lib/reading';
import { SHIPPED_THEMES, assertReadable, contrastRatio } from '@/lib/theme';

// ── Platform ──────────────────────────────────────────────────────────────

/**
 * Which platform's primary modifier `Mod` stands for.
 *
 * `Mod` is Command on macOS and Control everywhere else. Storing the
 * *platform-relative* name rather than the physical key is what lets a
 * binding survive a change of platform: a reader who learns Ctrl+K on
 * Windows finds Cmd+K on a Mac, which is the same gesture to them.
 */
export type Platform = 'mac' | 'other';

/**
 * Whether a user-agent string describes an Apple platform.
 *
 * Pure, so it can be tested against a handful of strings instead of against
 * whatever machine the suite happens to run on.
 */
export function detectPlatform(userAgent: string | undefined): Platform {
  if (!userAgent) return 'other';
  return /Mac OS X|Macintosh|iPhone|iPad|iPod/i.test(userAgent) ? 'mac' : 'other';
}

/**
 * The platform this app is running on.
 *
 * Read once, at module load, because it cannot change while the app is
 * running and every chord function wants it. The functions that need it
 * also take it as an argument, so a test never has to agree with whatever
 * the machine it runs on looks like.
 */
export const PLATFORM: Platform = detectPlatform(
  typeof navigator === 'undefined' ? undefined : navigator.userAgent,
);

// ── Chords ────────────────────────────────────────────────────────────────

/**
 * A normalised keyboard chord.
 *
 * A canonical string: modifiers in a fixed order, then the key. The
 * modifier names are `Mod`, `Ctrl`, `Alt`, `Meta` and `Shift`; the key is a
 * single key name (`k`, `ArrowUp`, `Space`, `F5`) or a sequence of them
 * written without a separator (`gg`, the Vim chord for "first page").
 */
export type Shortcut = string;

/**
 * What a keyboard event carries, and nothing more.
 *
 * Deliberately not `KeyboardEvent`: the normalisation has to be testable
 * without a DOM, and a `KeyboardEvent` is a browser object with a hundred
 * fields this module does not care about.
 */
export interface ChordEvent {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

/**
 * The key names a browser may report for a key that has another name.
 *
 * The space bar is `" "` on every modern browser and `"Spacebar"` on the
 * ones that predate it; the arrows are `"ArrowUp"` on all of them and
 * `"Up"` on the one that shipped in 1998. A reader who presses the space
 * bar on an old browser must not end up with a different binding.
 */
const KEY_ALIASES: Record<string, string> = {
  ' ': 'Space',
  Spacebar: 'Space',
  Esc: 'Escape',
  Left: 'ArrowLeft',
  Right: 'ArrowRight',
  Up: 'ArrowUp',
  Down: 'ArrowDown',
  Del: 'Delete',
  Ins: 'Insert',
  Return: 'Enter',
};

/**
 * The keys that are modifiers.
 *
 * A chord made only of modifiers is not a shortcut - a reader who taps
 * Control on its own did not mean to rebind anything, and treating the tap
 * as a chord would make the editor record a binding for it.
 */
const MODIFIER_KEYS = new Set([
  'Control',
  'Shift',
  'Alt',
  'Meta',
  'AltGraph',
  'OS',
  'CapsLock',
  'Fn',
  'FnLock',
  'Hyper',
  'Super',
  'Symbol',
  'SymbolLock',
]);

/**
 * The key names that are a single key rather than a sequence of them.
 *
 * `gg` is two keys pressed in a row; `ArrowUp` is one key with a long name.
 * The distinction matters when a chord is displayed and when it is matched,
 * so the names are listed rather than guessed from the string's length.
 */
const NAMED_KEYS = new Set([
  'Space',
  'Escape',
  'Enter',
  'Tab',
  'Backspace',
  'Delete',
  'Insert',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
]);

/**
 * The modifier names a chord may use, in the order they are written.
 *
 * Fixed, because a chord is compared as a string: `Shift+Mod+K` and
 * `Mod+Shift+K` are the same gesture and must be the same string.
 */
const MODIFIER_ORDER = ['Mod', 'Ctrl', 'Alt', 'Meta', 'Shift'] as const;

/** The spellings a modifier may be written as. */
const MODIFIER_ALIASES: Record<string, string> = {
  mod: 'Mod',
  cmd: 'Mod',
  command: 'Mod',
  '\u2318': 'Mod',
  ctrl: 'Ctrl',
  control: 'Ctrl',
  '\u2303': 'Ctrl',
  alt: 'Alt',
  option: 'Alt',
  opt: 'Alt',
  '\u2325': 'Alt',
  meta: 'Meta',
  win: 'Meta',
  windows: 'Meta',
  super: 'Meta',
  shift: 'Shift',
  '\u21E7': 'Shift',
};

/**
 * Normalises a key name.
 *
 * Returns `null` for a key that cannot be part of a chord: a modifier on its
 * own, a dead key, or an unidentified one.
 */
export function normaliseKey(key: string): string | null {
  if (typeof key !== 'string' || key.length === 0) return null;
  if (MODIFIER_KEYS.has(key)) return null;
  if (key === 'Dead' || key === 'Unidentified') return null;
  return KEY_ALIASES[key] ?? key;
}

/** The modifiers and the key of a chord, before they are written out. */
interface ChordParts {
  readonly mod: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
  readonly shift: boolean;
  readonly key: string;
}

/**
 * Reads a key event into the parts of a chord.
 *
 * The platform decides which physical key is the *primary* modifier: Command
 * on a Mac, Control everywhere else. The other one keeps its own name, so a
 * Mac reader can still bind Control and a Windows reader can still bind the
 * Windows key.
 */
function eventParts(event: ChordEvent, platform: Platform): ChordParts | null {
  const key = normaliseKey(event.key);
  if (key === null) return null;

  const primary = platform === 'mac' ? event.metaKey : event.ctrlKey;
  const secondary = platform === 'mac' ? event.ctrlKey : event.metaKey;

  return {
    mod: primary,
    ctrl: platform === 'mac' && secondary,
    alt: event.altKey,
    meta: platform !== 'mac' && secondary,
    shift: event.shiftKey,
    key,
  };
}

/**
 * Whether a key name is a single letter.
 *
 * Letters are the only keys whose case changes, so they are the only ones
 * where the case has to be read as information rather than as decoration.
 */
function isSingleLetter(key: string): boolean {
  return key.length === 1 && /^[a-zA-Z]$/.test(key);
}

/**
 * Writes a chord out in its canonical form.
 *
 * Two rules, both about how a chord is *read* rather than about what it
 * does:
 *
 *   - A lone Shift on a single character is dropped, because the character
 *     already says it. `K` *is* Shift+k, and `Shift+K` says the same thing
 *     twice. A chord with any other modifier keeps its Shift, because
 *     `Ctrl+F` and `Ctrl+Shift+F` are different gestures.
 *   - A chord that carries a modifier uppercases its key, because that is
 *     how a shortcut is written everywhere else - "Ctrl+K", not "Ctrl+k" -
 *     and a binding that reads on screen the way it reads in storage is a
 *     binding the reader can check.
 *
 * A chord with no modifiers keeps the browser's own case, because there the
 * case *is* the information: `g` is the key, `G` is the shifted key.
 */
function canonicalChord(modifiers: readonly string[], key: string): string {
  const loneShift = modifiers.length === 1 && modifiers[0] === 'Shift' && key.length === 1;
  if (loneShift) {
    // The Shift token is gone, but the key still says it: a letter pressed
    // with Shift held is an upper-case letter.
    return isSingleLetter(key) ? key.toUpperCase() : key;
  }
  const finalKey = modifiers.length > 0 && isSingleLetter(key) ? key.toUpperCase() : key;
  return [...modifiers, finalKey].join('+');
}

/**
 * Writes the parts of a chord out as a canonical string.
 */
function chordFromParts(parts: ChordParts): string {
  const modifiers = MODIFIER_ORDER.filter((modifier) => {
    switch (modifier) {
      case 'Mod':
        return parts.mod;
      case 'Ctrl':
        return parts.ctrl;
      case 'Alt':
        return parts.alt;
      case 'Meta':
        return parts.meta;
      case 'Shift':
        return parts.shift;
      default: {
        const _exhaustive: never = modifier;
        return _exhaustive;
      }
    }
  });

  return canonicalChord(modifiers, parts.key);
}

/**
 * Normalises a key event into a chord.
 *
 * Returns `null` when the event is not a shortcut: a modifier pressed on its
 * own, a dead key, or an unidentified one. A reader who taps Control alone
 * did not mean to rebind anything, and recording it would leave them with a
 * binding that fires whenever they press Control for anything else.
 */
export function normaliseChord(event: ChordEvent, platform: Platform = PLATFORM): Shortcut | null {
  const parts = eventParts(event, platform);
  if (!parts) return null;
  return chordFromParts(parts);
}

/**
 * Splits a chord's text into its modifiers and its key.
 *
 * The plus sign is the awkward one: it is both the separator and a key the
 * reader can bind, and a canonical `Ctrl++` splits into three pieces. The
 * two-character tail is checked first so the key comes out as `+`.
 */
function splitChord(text: string): { modifiers: string[]; key: string } | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;

  let key: string;
  let head: string;

  if (trimmed === '+') {
    key = '+';
    head = '';
  } else if (trimmed.endsWith('++')) {
    key = '+';
    head = trimmed.slice(0, -2);
  } else if (trimmed.endsWith('+')) {
    key = '+';
    head = trimmed.slice(0, -1);
  } else {
    const raw = trimmed.split('+');
    key = raw.pop() ?? '';
    head = raw.join('+');
  }

  const modifiers = head === '' ? [] : head.split('+').map((part) => part.trim());
  if (modifiers.some((part) => part === '')) return null;

  return { modifiers, key };
}

/**
 * Rewrites the modifiers of a chord into their canonical names.
 *
 * Two equivalences, both about the platform rather than about the reader:
 * on Windows and Linux the Control key *is* the platform's primary
 * modifier, so `Ctrl+K` and `Mod+K` are one chord and must not be two
 * bindings; on macOS the Command key is the primary modifier and Control is
 * a key of its own.
 */
function canonicalModifiers(tokens: readonly string[], platform: Platform): string[] | null {
  const found = new Set<string>();

  for (const token of tokens) {
    const alias = MODIFIER_ALIASES[token.toLowerCase()];
    if (!alias) return null;
    found.add(alias);
  }

  if (platform === 'other' && found.has('Ctrl')) {
    found.delete('Ctrl');
    found.add('Mod');
  } else if (platform === 'mac' && found.has('Meta')) {
    found.delete('Meta');
    found.add('Mod');
  }

  return MODIFIER_ORDER.filter((modifier) => found.has(modifier));
}

/**
 * Parses a chord from text.
 *
 * The inverse of {@link formatChord}: it accepts what the formatter
 * produces, and returns the canonical form. Returns `null` for anything
 * that is not a chord - an empty string, a modifier on its own, a key the
 * browser never reports.
 */
export function parseChord(text: string, platform: Platform = PLATFORM): Shortcut | null {
  const split = splitChord(text);
  if (!split) return null;

  const modifiers = canonicalModifiers(split.modifiers, platform);
  if (!modifiers) return null;

  const keyPart = split.key.trim();
  if (keyPart === '') return null;

  // A sequence: "g g" is two keys pressed in a row. A sequence never carries
  // modifiers, because "Ctrl+g g" has no meaning anywhere.
  const tokens = keyPart.split(/\s+/).filter((token) => token !== '');
  if (tokens.length === 0) return null;
  if (tokens.length > 1 && modifiers.length > 0) return null;

  if (tokens.length === 1) {
    const key = normaliseKey(tokens[0]);
    if (key === null) return null;
    return canonicalChord(modifiers, key);
  }

  const keys: string[] = [];
  for (const token of tokens) {
    const key = normaliseKey(token);
    if (key === null) return null;
    keys.push(key);
  }
  return keys.join('');
}

/**
 * Whether a chord is a sequence of keys rather than one key.
 *
 * `gg` is two keys; `ArrowUp` is one key with a long name.
 */
export function isChordSequence(chord: Shortcut): boolean {
  if (chord.includes('+')) return false;
  if (chord.length <= 1) return false;
  return !NAMED_KEYS.has(chord);
}

/**
 * The individual keys of a chord sequence.
 *
 * `gg` is `['g', 'g']`; a single-key chord is `[chord]`.
 */
export function chordSequence(chord: Shortcut): string[] {
  return isChordSequence(chord) ? [...chord] : [chord];
}

/**
 * A human-readable label for a chord.
 *
 * `Mod+K` is the Command symbol on a Mac and "Ctrl+K" everywhere else,
 * because the label is what the reader will look for when they are trying
 * to remember which key they bound.
 */
export function formatChord(chord: Shortcut, platform: Platform = PLATFORM): string {
  const canonical = parseChord(chord, platform) ?? chord;
  const split = splitChord(canonical);
  if (!split) return canonical;

  const labels = split.modifiers.map((modifier) =>
    modifier === 'Mod' ? (platform === 'mac' ? '\u2318' : 'Ctrl') : modifier,
  );
  const key = isChordSequence(canonical) ? [...canonical].join(' ') : split.key.trim();

  return [...labels, key].join('+');
}

/**
 * Whether a key event matches a stored chord.
 *
 * The chord is canonicalised first, so a chord stored as `Ctrl+K` on
 * Windows matches the same press as a chord stored as `Mod+K`. A sequence
 * chord never matches here - it needs the keys pressed so far, which is
 * what {@link matchesChordSequence} is for.
 */
export function chordMatches(
  chord: Shortcut,
  event: ChordEvent,
  platform: Platform = PLATFORM,
): boolean {
  if (isChordSequence(chord)) return false;
  const normalised = normaliseChord(event, platform);
  if (normalised === null) return false;
  const canonical = parseChord(chord, platform);
  if (canonical === null) return false;
  return canonical === normalised;
}

/**
 * Whether the keys pressed so far complete a chord sequence.
 *
 * The Vim profile binds `gg` for "first page", which is two keys pressed in
 * a row. The reader's key handler keeps the last few keys and asks this
 * question; a single-key chord matches as soon as it is pressed.
 */
export function matchesChordSequence(chord: Shortcut, pressed: readonly string[]): boolean {
  if (!isChordSequence(chord)) {
    return pressed.length > 0 && pressed[pressed.length - 1] === chord;
  }
  const sequence = chordSequence(chord);
  if (pressed.length < sequence.length) return false;
  const tail = pressed.slice(pressed.length - sequence.length);
  return tail.every((key, index) => key === sequence[index]);
}

// ── Commands ──────────────────────────────────────────────────────────────

/** The group a shortcut command is listed under. */
export type ShortcutGroup = 'navigation' | 'view' | 'document';

/**
 * A command a shortcut can be bound to.
 *
 * The ids match the command palette's, so a binding and a palette row are
 * the same thing seen from two sides.
 */
export type ShortcutCommandId =
  | 'nav.next-page'
  | 'nav.previous-page'
  | 'nav.first-page'
  | 'nav.last-page'
  | 'nav.next-section'
  | 'nav.previous-section'
  | 'view.zoom-in'
  | 'view.zoom-out'
  | 'view.rotate-clockwise'
  | 'view.rotate-counter-clockwise'
  | 'view.overview'
  | 'view.command-palette'
  | 'view.find'
  | 'view.add-bookmark'
  | 'edit.undo'
  | 'edit.redo';

/** A command, as the editor lists it. */
export interface ShortcutCommand {
  readonly id: ShortcutCommandId;
  readonly label: string;
  readonly group: ShortcutGroup;
}

/** The heading each group is listed under. */
export const SHORTCUT_GROUP_LABELS: Record<ShortcutGroup, string> = {
  navigation: 'Navigation',
  view: 'View',
  document: 'Document',
};

/** Every command a shortcut can be bound to, in the order they are listed. */
export const SHORTCUT_COMMANDS: readonly ShortcutCommand[] = [
  { id: 'nav.next-page', label: 'Next page', group: 'navigation' },
  { id: 'nav.previous-page', label: 'Previous page', group: 'navigation' },
  { id: 'nav.first-page', label: 'First page', group: 'navigation' },
  { id: 'nav.last-page', label: 'Last page', group: 'navigation' },
  { id: 'nav.next-section', label: 'Next section', group: 'navigation' },
  { id: 'nav.previous-section', label: 'Previous section', group: 'navigation' },
  { id: 'view.zoom-in', label: 'Zoom in', group: 'view' },
  { id: 'view.zoom-out', label: 'Zoom out', group: 'view' },
  { id: 'view.rotate-clockwise', label: 'Rotate clockwise', group: 'view' },
  { id: 'view.rotate-counter-clockwise', label: 'Rotate anticlockwise', group: 'view' },
  { id: 'view.overview', label: 'Overview grid', group: 'view' },
  { id: 'view.command-palette', label: 'Command palette', group: 'view' },
  { id: 'view.find', label: 'Find in document', group: 'view' },
  { id: 'view.add-bookmark', label: 'Add bookmark', group: 'document' },
  { id: 'edit.undo', label: 'Undo', group: 'document' },
  { id: 'edit.redo', label: 'Redo', group: 'document' },
];

/**
 * The bindings the app ships with.
 *
 * Page turns are the arrow keys, because that is what every reader and
 * every other PDF viewer uses; the rest use the platform's primary
 * modifier, so they do not collide with the browser's own shortcuts.
 */
export const DEFAULT_SHORTCUTS: Record<ShortcutCommandId, Shortcut> = {
  'nav.next-page': 'ArrowRight',
  'nav.previous-page': 'ArrowLeft',
  'nav.first-page': 'Mod+Home',
  'nav.last-page': 'Mod+End',
  'nav.next-section': 'ArrowDown',
  'nav.previous-section': 'ArrowUp',
  'view.zoom-in': 'Mod+=',
  'view.zoom-out': 'Mod+-',
  'view.rotate-clockwise': 'Mod+Shift+ArrowRight',
  'view.rotate-counter-clockwise': 'Mod+Shift+ArrowLeft',
  'view.overview': 'Mod+\\',
  'view.command-palette': 'Mod+K',
  'view.find': 'Mod+F',
  'view.add-bookmark': 'Mod+D',
  'edit.undo': 'Mod+Z',
  'edit.redo': 'Mod+Shift+Z',
};

// ── Profiles ──────────────────────────────────────────────────────────────

/** A set of bindings that overrides the defaults for a handful of commands. */
export type ShortcutProfileId = 'default' | 'vim' | 'sublime' | 'acrobat';

/** Every profile the reader can choose. */
export const SHORTCUT_PROFILE_IDS: readonly ShortcutProfileId[] = [
  'default',
  'vim',
  'sublime',
  'acrobat',
];

/** What the picker calls each profile. */
export const SHORTCUT_PROFILE_LABELS: Record<ShortcutProfileId, string> = {
  default: 'Default',
  vim: 'Vim',
  sublime: 'Sublime',
  acrobat: 'Acrobat',
};

/**
 * What each profile rebinds (feature 834).
 *
 * The profiles exist because a reader's hands already know somewhere else. A
 * Vim reader wants `j` and `k`; a Sublime reader wants `Ctrl+G` to go
 * somewhere; an Acrobat reader wants `Ctrl+Right` for the next page, which
 * is what Acrobat has used for twenty years.
 *
 * The `default` profile is the full set of shipped bindings, so applying it
 * is how "reset everything" is spelled.
 *
 * The chords here are written the way a reader would say them out loud.
 * They are canonicalised when they are stored, so the Control key in
 * `Ctrl+ArrowRight` becomes the platform's own primary modifier on the way
 * in and reads back as "Ctrl+Right" on screen.
 */
export const PROFILE_SHORTCUTS: Record<
  ShortcutProfileId,
  Partial<Record<ShortcutCommandId, Shortcut>>
> = {
  default: DEFAULT_SHORTCUTS,
  vim: {
    'nav.next-page': 'j',
    'nav.previous-page': 'k',
    'nav.first-page': 'gg',
    'nav.last-page': 'G',
    'nav.next-section': 'Shift+F',
    'nav.previous-section': 'Shift+B',
  },
  sublime: {
    'view.find': 'Mod+F',
    'nav.first-page': 'Mod+G',
    'view.command-palette': 'Mod+Shift+P',
    'nav.next-page': 'Mod+Alt+ArrowDown',
    'nav.previous-page': 'Mod+Alt+ArrowUp',
  },
  acrobat: {
    'nav.next-page': 'Ctrl+ArrowRight',
    'nav.previous-page': 'Ctrl+ArrowLeft',
    'nav.first-page': 'Mod+Home',
    'nav.last-page': 'Mod+End',
    'view.zoom-in': 'Ctrl+=',
    'view.zoom-out': 'Ctrl+-',
  },
};

/**
 * Applies a profile's rebindings on top of a set of bindings.
 *
 * The base is the reader's own; the profile only rebinds the handful of
 * commands it names, so a reader who has set up everything else keeps it.
 */
export function applyProfile(
  profile: ShortcutProfileId,
  base: Record<string, Shortcut>,
): Record<string, Shortcut> {
  const overrides = PROFILE_SHORTCUTS[profile];
  return { ...base, ...overrides };
}

/**
 * The commands two bindings collide on.
 *
 * A reader who binds `Ctrl+K` to two commands has broken one of them, and
 * the editor has to say *which* one - a warning that only says "there is a
 * conflict" leaves the reader to guess.
 *
 * The groups are returned in a stable order so the warning does not move
 * around between renders.
 */
export function chordConflicts(chords: Record<string, Shortcut>): string[][] {
  const groups = new Map<string, string[]>();

  for (const [id, chord] of Object.entries(chords)) {
    if (!chord) continue;
    const existing = groups.get(chord);
    if (existing) existing.push(id);
    else groups.set(chord, [id]);
  }

  return [...groups.values()]
    .filter((ids) => ids.length > 1)
    .map((ids) => [...ids].sort())
    .sort((a, b) => a[0].localeCompare(b[0]));
}

/**
 * The command a new chord would collide with.
 *
 * `null` when the chord is free. Used by the editor to warn before the
 * binding is written.
 */
export function chordConflict(
  chords: Record<string, Shortcut>,
  commandId: string,
  chord: Shortcut,
): string | null {
  if (!chord) return null;
  for (const [id, existing] of Object.entries(chords)) {
    if (id === commandId) continue;
    if (existing === chord) return id;
  }
  return null;
}

// ── Reading ───────────────────────────────────────────────────────────────

/**
 * How much text there is to read, in the unit reading time is measured in.
 *
 * Words, counted with the same tokeniser the rest of the app uses - the
 * word count, the page density and the reading-time estimate must all agree
 * about what a word is, or the reader is shown two different numbers for
 * the same document.
 */
export function readableTextLength(text: string): number {
  return countWords(text);
}

/**
 * How long a passage takes to read, in minutes.
 *
 * `minutes = words / wpm`, with a floor of one minute for anything with
 * words in it: "0 minutes" for a passage that has words reads as a bug. A
 * speed that cannot be used yields no estimate at all, rather than a
 * fabricated one.
 */
export function readingMinutes(words: number, wpm: number): number {
  if (!Number.isFinite(words) || words <= 0) return 0;
  if (!Number.isFinite(wpm) || wpm <= 0) return 0;
  return Math.max(1, words / wpm);
}

/**
 * The line height a reader at a given speed needs.
 *
 * Slower reading needs more leading: the eye needs a longer run to find the
 * start of the next line. Faster reading needs less, and too much leading
 * on a fast reader's page is a line of text they never finish reading.
 *
 * The number is a multiplier for the document's own line height, so it works
 * whatever the PDF's typography happens to be.
 */
export function readingLineHeight(wpm: number): number {
  if (!Number.isFinite(wpm) || wpm <= 0) return 1.8;
  if (wpm <= 150) return 2.0;
  if (wpm <= 250) return 1.8;
  if (wpm <= 400) return 1.6;
  if (wpm <= 700) return 1.45;
  return 1.35;
}

// ── Reminders ─────────────────────────────────────────────────────────────

/** The kinds of health break the reader can be reminded of. */
export type ReminderKind = 'eye' | 'posture' | 'water' | 'blueLight';

/** Every reminder kind. */
export const REMINDER_KINDS: readonly ReminderKind[] = ['eye', 'posture', 'water', 'blueLight'];

/** What each reminder is called in the panel. */
export const REMINDER_LABELS: Record<ReminderKind, string> = {
  eye: '20-20-20 eye break',
  posture: 'Posture check',
  water: 'Water break',
  blueLight: 'Blue-light filter',
};

/** What each reminder is for, in one line. */
export const REMINDER_HINTS: Record<ReminderKind, string> = {
  eye: 'Every 20 minutes, look at something 20 feet away for 20 seconds.',
  posture: 'Every 45 minutes, sit up and let your shoulders drop.',
  water: 'Every hour, drink some water.',
  blueLight: 'Warm the screen in the evening.',
};

/**
 * A reminder's schedule.
 *
 * The interval and whether it is on. The time it is *due* is derived from
 * the last time it fired - see {@link reminderDue} - so nothing has to be
 * kept ticking across a reload.
 */
export interface ReminderSchedule {
  readonly kind: ReminderKind;
  readonly intervalMinutes: number;
  readonly enabled: boolean;
}

/** The schedules the app ships with: every kind off, at a sensible interval. */
export const REMINDER_DEFAULTS: Record<ReminderKind, ReminderSchedule> = {
  eye: { kind: 'eye', intervalMinutes: 20, enabled: false },
  posture: { kind: 'posture', intervalMinutes: 45, enabled: false },
  water: { kind: 'water', intervalMinutes: 60, enabled: false },
  blueLight: { kind: 'blueLight', intervalMinutes: 60, enabled: false },
};

/**
 * Whether a reminder is due.
 *
 * A reminder that has never fired is due immediately: the reader has just
 * turned it on, and making them wait out a whole interval before the first
 * break would look like the switch did nothing. A reminder that is off is
 * never due.
 */
export function reminderDue(
  schedule: ReminderSchedule,
  lastFiredAt: string | null,
  now: Date,
): boolean {
  if (!schedule.enabled) return false;
  if (lastFiredAt === null) return true;

  const last = new Date(lastFiredAt);
  if (Number.isNaN(last.getTime())) return true;

  const elapsed = now.getTime() - last.getTime();
  return elapsed >= schedule.intervalMinutes * 60_000;
}

/**
 * When a reminder is next due.
 *
 * `null` when the reminder is off. For a reminder that has never fired the
 * answer is *now*: it is due, and the caller fires it.
 */
export function nextReminderAt(
  schedule: ReminderSchedule,
  lastFiredAt: string | null,
  now: Date,
): string | null {
  if (!schedule.enabled) return null;
  if (lastFiredAt === null) return now.toISOString();

  const last = new Date(lastFiredAt);
  if (Number.isNaN(last.getTime())) return now.toISOString();

  return new Date(last.getTime() + schedule.intervalMinutes * 60_000).toISOString();
}

// ── Session limit, dark room, blue light ──────────────────────────────────

/**
 * Whether the reader has hit their session limit.
 *
 * A limit of zero (or less) means no limit: the reader has not set one.
 */
export function sessionLimitReached(limitMinutes: number, minutesThisSession: number): boolean {
  if (!Number.isFinite(limitMinutes) || limitMinutes <= 0) return false;
  if (!Number.isFinite(minutesThisSession) || minutesThisSession < 0) return false;
  return minutesThisSession >= limitMinutes;
}

/**
 * The warning to show a reader reading in the dark.
 *
 * `null` when there is nothing to say. The warning is only worth showing
 * when the theme is dark *and* the hour is one at which most people are not
 * reading under a lamp *and* the platform cannot tell us the room's light
 * level - if it can, the app knows better than a clock does.
 *
 * The hours are 22:00 to 06:00.
 */
export function darkRoomWarning(
  isDarkTheme: boolean,
  hour: number,
  isAmbientLightAvailable: boolean,
): string | null {
  if (!isDarkTheme) return null;
  if (isAmbientLightAvailable) return null;

  const h = normaliseHour(hour);
  if (h >= 22 || h < 6) {
    return 'You are reading in the dark. A lit screen in a dark room strains your eyes - turn on a light, or switch to a lighter theme.';
  }
  return null;
}

/**
 * How much warmth the blue-light filter applies, from 0 to 1.
 *
 * Full warmth overnight, half through the evening and the early morning,
 * and none during the day. The number is the reader's to see: a filter they
 * cannot see is a filter they cannot turn off when they need to.
 */
export function blueLightShift(hour: number, enabled: boolean): number {
  if (!enabled) return 0;
  const h = normaliseHour(hour);
  if (h >= 22 || h < 6) return 1;
  if (h >= 19 || h < 7) return 0.5;
  return 0;
}

/** Wraps an hour into `[0, 23]`, so a clock that rolled over cannot break it. */
function normaliseHour(hour: number): number {
  if (!Number.isFinite(hour)) return 0;
  return ((Math.floor(hour) % 24) + 24) % 24;
}

// ── Usage ─────────────────────────────────────────────────────────────────

/**
 * One day's reading.
 *
 * Keyed by the date, in `YYYY-MM-DD`, so the rows sort as strings and a day
 * is never counted twice.
 */
export interface DailyUsage {
  readonly date: string;
  readonly minutesRead: number;
  readonly pagesRead: number;
}

/** How many days of usage the app keeps. */
export const USAGE_WINDOW_DAYS = 90;

/**
 * The day a timestamp belongs to, in `YYYY-MM-DD`.
 *
 * Local time, because "yesterday" means the reader's yesterday, not UTC's.
 */
export function usageDate(at: Date): string {
  const year = at.getFullYear();
  const month = String(at.getMonth() + 1).padStart(2, '0');
  const day = String(at.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Adds a day's reading to a usage record and drops the days outside the
 * window.
 *
 * Idempotent in the way that matters: reading the same page twice adds two
 * pages, and two separate calls for the same day add up rather than
 * replacing each other.
 */
export function recordUsage(
  usage: Record<string, DailyUsage>,
  date: string,
  minutes: number,
  pages: number,
  today: string,
): Record<string, DailyUsage> {
  const existing = usage[date];
  const row: DailyUsage = {
    date,
    minutesRead: (existing?.minutesRead ?? 0) + Math.max(0, minutes),
    pagesRead: (existing?.pagesRead ?? 0) + Math.max(0, pages),
  };

  const next = { ...usage, [date]: row };
  return pruneUsage(next, today);
}

/**
 * Drops the rows outside the window.
 *
 * A reader who has used the app for two years should not be carrying two
 * years of rows in localStorage, and a chart of two years is not a chart.
 */
export function pruneUsage(
  usage: Record<string, DailyUsage>,
  today: string,
): Record<string, DailyUsage> {
  const cutoff = usageDate(
    new Date(new Date(`${today}T00:00:00`).getTime() - (USAGE_WINDOW_DAYS - 1) * 86_400_000),
  );
  const kept: Record<string, DailyUsage> = {};
  for (const [date, row] of Object.entries(usage)) {
    if (date >= cutoff) kept[date] = row;
  }
  return kept;
}

/**
 * The usage rows, oldest first, for the chart.
 */
export function usageRows(usage: Record<string, DailyUsage>): DailyUsage[] {
  return Object.values(usage).sort((a, b) => a.date.localeCompare(b.date));
}

// ── Theme contrast ────────────────────────────────────────────────────────

/**
 * What the contrast check found for a theme.
 *
 * The point of this report is that the app can *prove* a theme is readable
 * rather than assert it. A theme that fails is a fact the reader is told,
 * not a bug they discover at midnight.
 */
export interface ThemeContrastReport {
  readonly theme: string;
  /** The contrast of body text on the page. */
  readonly bodyRatio: number;
  /** The contrast of muted text on the page - the one that usually fails. */
  readonly mutedRatio: number;
  /** Whether every pair the theme's own check looks at passes AA. */
  readonly passes: boolean;
  /** The pairs that fail, described. */
  readonly failures: readonly string[];
}

/**
 * Checks a theme's contrast.
 *
 * `null` for a theme that does not exist. The shipped themes are all in
 * `@/lib/theme`, which parses them out of `src/index.css` - so this reports
 * the *real* tokens rather than a copy of them that could drift.
 */
export function themeContrast(themeName: string): ThemeContrastReport | null {
  const theme = SHIPPED_THEMES.find((candidate) => candidate.name === themeName);
  if (!theme) return null;

  const report = assertReadable(theme.tokens);
  return {
    theme: theme.name,
    bodyRatio: contrastRatio(theme.tokens.foreground, theme.tokens.background),
    mutedRatio: contrastRatio(theme.tokens.mutedForeground, theme.tokens.background),
    passes: report.ok,
    failures: report.failures,
  };
}

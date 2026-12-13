/**
 * The reader's window and its words.
 *
 * Pure domain logic: no React, no Tauri, no DOM. The components and the
 * stores are built on these, and the tests drive them directly.
 *
 * Six things live here, and each of them is a *closed set* rather than a bag
 * of booleans, because each one answers a question the reader asks with a
 * single choice:
 *
 * - **A page transition is a kind, not a flag.** `none`, `fade`, `slide` and
 *   `flip` are four ways of turning a page and they are mutually exclusive.
 *   The duration and the direction are *separate* values: a transition is
 *   "fade, 240 ms, forwards", and folding the duration into the kind would
 *   mean a "slow fade" is a different kind of fade.
 * - **Typography is a record of numbers.** Every field always has a value, so
 *   a missing setting is the default rather than `undefined` — and a slider
 *   reading `undefined` is a slider reading `NaN`.
 * - **A reading font is one of the stacks the app ships.** The font applies to
 *   the *text layer*, not to the painted page: PDF.js positions every run from
 *   the document's own font metrics, so changing the layer's family moves the
 *   selection boxes and not the glyphs. The panel has to say so, because a
 *   reader who changes the font and sees nothing has been told a lie.
 * - **A pointer tool is a closed set.** Select, pan and marquee; the marquee
 *   magnifies what the pointer is over rather than zooming the document.
 * - **A window mode is a variant.** Normal, fullscreen, presentation and
 *   kiosk are four different things the window is doing, and the questions
 *   they answer ("does the chrome show?", "is it one page at a time?") are
 *   different questions with different answers.
 * - **A render quality is a device-pixel-ratio cap.** The number is the
 *   setting: a quality that does not change a number is a label.
 */

import { FONT_STACKS, type FontId } from '@/lib/appearance';

/* --------------------------------------------------------------------------
  Page transitions (features 30–34)
  -------------------------------------------------------------------------- */

/**
 * How a page turns.
 *
 * `none` is a real member rather than an absence: "no transition" is a choice
 * the reader makes, and it is the one the app starts with.
 */
export type TransitionKind = 'none' | 'fade' | 'slide' | 'flip';

/** Every transition kind, in the order the panel offers them. */
export const TRANSITION_KINDS: readonly TransitionKind[] = ['none', 'fade', 'slide', 'flip'];

/**
 * Which way the reader is turning.
 *
 * Separate from the kind on purpose: a fade forwards and a fade backwards are
 * the same fade, and a slide needs to know which edge to come from.
 */
export type TransitionDirection = 'forward' | 'backward';

/** Every direction, in the order the panel offers them. */
export const TRANSITION_DIRECTIONS: readonly TransitionDirection[] = ['forward', 'backward'];

/** The shortest and longest a transition may run for, in milliseconds. */
export const TRANSITION_DURATION_MIN = 0;
export const TRANSITION_DURATION_MAX = 2000;

/** How long a transition runs when the reader has not said otherwise. */
export const DEFAULT_TRANSITION_DURATION_MS = 240;

/**
 * A transition, in full.
 *
 * Every field always has a value. A record with three optional fields is a
 * record whose meaning depends on which fields happen to be set, and that is
 * how a "no transition" ends up meaning "a transition of no duration".
 */
export interface TransitionSettings {
  readonly kind: TransitionKind;
  /** How long the transition runs, in milliseconds. */
  readonly durationMs: number;
  readonly direction: TransitionDirection;
}

/** The transition the app starts with: no animation, at a sensible duration. */
export function defaultTransition(): TransitionSettings {
  return {
    kind: 'none',
    durationMs: DEFAULT_TRANSITION_DURATION_MS,
    direction: 'forward',
  };
}

/** Clamps a duration into the range the reader may choose. */
export function clampTransitionDuration(durationMs: number): number {
  if (!Number.isFinite(durationMs)) return DEFAULT_TRANSITION_DURATION_MS;
  return Math.min(
    TRANSITION_DURATION_MAX,
    Math.max(TRANSITION_DURATION_MIN, Math.round(durationMs)),
  );
}

/**
 * What the wrapper needs in order to run a transition.
 *
 * The CSS itself lives in `src/styles/reader.css`; this is the *contract*
 * between the two — which attributes the wrapper writes and which custom
 * properties the stylesheet reads.
 */
export interface TransitionStyle {
  /** The class the wrapper puts on its box. */
  readonly className: string;
  /** The custom properties the wrapper sets inline. */
  readonly customProperties: Readonly<Record<string, string>>;
  /** How long the animation runs, in milliseconds. */
  readonly durationMs: number;
  /** Whether the transition animates at all. */
  readonly animated: boolean;
}

/**
 * The style for a transition.
 *
 * **Reduced motion means the transition does not run.** It is not "runs
 * faster": a page turn is motion, and motion is exactly what the reader asked
 * not to see. So under reduced motion the style carries no duration and no
 * animation at all, and the wrapper renders its children plainly.
 */
export function transitionStyle(
  settings: TransitionSettings,
  reducedMotion: boolean,
): TransitionStyle {
  const durationMs = clampTransitionDuration(settings.durationMs);

  if (settings.kind === 'none' || reducedMotion) {
    return {
      className: 'reader-page-transition',
      customProperties: {},
      durationMs: 0,
      animated: false,
    };
  }

  return {
    className: 'reader-page-transition',
    customProperties: {
      '--reader-transition-duration': `${durationMs}ms`,
      // The direction is a multiplier rather than a second set of keyframes:
      // one animation, two ways of running it.
      '--reader-transition-direction': settings.direction === 'backward' ? '-1' : '1',
    },
    durationMs,
    animated: true,
  };
}

/** The label for a transition kind. */
export function transitionKindLabel(kind: TransitionKind): string {
  switch (kind) {
    case 'none':
      return 'None';
    case 'fade':
      return 'Fade';
    case 'slide':
      return 'Slide';
    case 'flip':
      return '3D flip';
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

/** The label for a direction. */
export function transitionDirectionLabel(direction: TransitionDirection): string {
  switch (direction) {
    case 'forward':
      return 'Forwards';
    case 'backward':
      return 'Backwards';
    default: {
      const _exhaustive: never = direction;
      return _exhaustive;
    }
  }
}

/**
 * Reads a transition kind off a form control.
 *
 * A `<select>` hands back a string, and a string that is not one of the kinds
 * is not a transition: it falls back to the default rather than reaching the
 * stylesheet as an unknown name.
 */
export function parseTransitionKind(value: string): TransitionKind {
  return TRANSITION_KINDS.find((kind) => kind === value) ?? 'none';
}

/**
 * The window mode a `<select>` handed back.
 *
 * The same shape as {@link parseTransitionKind}: a string that is not one of
 * the modes is not a mode, and it falls back to the default rather than
 * reaching the stylesheet as an unknown name.
 */
export function parseWindowMode(value: string): ReaderWindowMode {
  return READER_WINDOW_MODES.find((mode) => mode === value) ?? 'normal';
}

/**
 * The render quality a `<select>` handed back.
 *
 * As with the window mode: a string that is not one of the qualities is not
 * a quality, and it falls back to the default.
 */
export function parseRenderQuality(value: string): RenderQuality {
  return RENDER_QUALITIES.find((quality) => quality === value) ?? 'balanced';
}

/* --------------------------------------------------------------------------
  Reading typography (features 41–46)
  -------------------------------------------------------------------------- */

/**
 * The reading fonts on offer.
 *
 * The same five stacks the interface offers, reused rather than restated: a
 * second list of font stacks is a second list that can drift out of step with
 * the first, and the reader would then be offered a face the app does not
 * ship.
 */
export type ReadingFont = FontId;

/** Every reading font, in the order the panel offers them. */
export const READING_FONTS: readonly ReadingFont[] = FONT_STACKS.map((font) => font.id);

/**
 * The font the app starts with.
 *
 * `'serif'` is the default and it means *the document's own face*: PDF.js
 * writes every run's font inline, so replacing it moves the selection off the
 * glyphs. That is a change the reader has to ask for, not one the app makes on
 * their behalf, so the default leaves the document's fonts alone.
 */
export const DEFAULT_READING_FONT: ReadingFont = 'serif';

/** The CSS `font-family` stack for a reading font. */
export function readingFontStack(font: ReadingFont): string {
  const found = FONT_STACKS.find((entry) => entry.id === font);
  return found ? found.stack : FONT_STACKS[0].stack;
}

/**
 * The label for a reading font.
 *
 * The default is labelled "As the document" rather than "Serif", because that
 * is what it does: it leaves the document's own fonts alone.
 */
export function readingFontLabel(font: ReadingFont): string {
  if (font === DEFAULT_READING_FONT) return 'As the document';
  const found = FONT_STACKS.find((entry) => entry.id === font);
  return found ? found.label : font;
}

/**
 * The reading typography, as a record of numbers.
 *
 * Every field always has a value: a missing setting is the default rather
 * than `undefined`, so a control reading the record never has to ask whether
 * the reader has chosen anything yet.
 */
export interface Typography {
  /** Line height, as a multiple of the font size. */
  readonly lineHeight: number;
  /** Extra space between letters, in em. */
  readonly letterSpacing: number;
  /** Extra space between words, in em. */
  readonly wordSpacing: number;
  /** Extra space between paragraphs, in em. */
  readonly paragraphSpacing: number;
  /** The reading face. */
  readonly fontFamily: ReadingFont;
  /** How much of the area *around* the page is darkened, from 0 to 1. */
  readonly dimBackground: number;
}

/** The bounds each typography control may take. */
export const LINE_HEIGHT_MIN = 1;
export const LINE_HEIGHT_MAX = 2.5;
export const LETTER_SPACING_MIN = -0.02;
export const LETTER_SPACING_MAX = 0.3;
export const WORD_SPACING_MIN = 0;
export const WORD_SPACING_MAX = 0.5;
export const PARAGRAPH_SPACING_MIN = 0;
export const PARAGRAPH_SPACING_MAX = 2;
export const DIM_BACKGROUND_MIN = 0;
export const DIM_BACKGROUND_MAX = 0.8;

/** The typography the app starts with: the document, unchanged. */
export function defaultTypography(): Typography {
  return {
    lineHeight: 1,
    letterSpacing: 0,
    wordSpacing: 0,
    paragraphSpacing: 0,
    fontFamily: DEFAULT_READING_FONT,
    dimBackground: 0,
  };
}

/**
 * Clamps a typography record into the range the reader may choose.
 *
 * Every field is clamped rather than rejected: a slider that snaps back to a
 * legal value is a slider that cannot be argued with, and the values arrive
 * from persisted state that nothing type-checks.
 *
 * The font arrives as a plain string on purpose. This is the function that
 * stands between persisted state and the reader's screen, and a font id that
 * is not one of ours has to be survivable here rather than a type error at
 * the point where it is read.
 */
export function clampTypography(typography: {
  readonly lineHeight: number;
  readonly letterSpacing: number;
  readonly wordSpacing: number;
  readonly paragraphSpacing: number;
  readonly fontFamily: string;
  readonly dimBackground: number;
}): Typography {
  return {
    lineHeight: clampNumber(typography.lineHeight, LINE_HEIGHT_MIN, LINE_HEIGHT_MAX, 1),
    letterSpacing: clampNumber(typography.letterSpacing, LETTER_SPACING_MIN, LETTER_SPACING_MAX, 0),
    wordSpacing: clampNumber(typography.wordSpacing, WORD_SPACING_MIN, WORD_SPACING_MAX, 0),
    paragraphSpacing: clampNumber(
      typography.paragraphSpacing,
      PARAGRAPH_SPACING_MIN,
      PARAGRAPH_SPACING_MAX,
      0,
    ),
    fontFamily: isReadingFont(typography.fontFamily) ? typography.fontFamily : DEFAULT_READING_FONT,
    dimBackground: clampNumber(typography.dimBackground, DIM_BACKGROUND_MIN, DIM_BACKGROUND_MAX, 0),
  };
}

/** Whether a string names one of the reading fonts. */
export function isReadingFont(value: string): value is ReadingFont {
  return READING_FONTS.some((font) => font === value);
}

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/**
 * The custom properties the typography needs.
 *
 * The values are CSS custom properties rather than classes because they are
 * only known at runtime: a reader's chosen line height is a number, and a
 * number cannot be a class name.
 *
 * The font is the exception — it is only emitted when the reader has chosen
 * something other than the default, because PDF.js writes each run's font
 * inline and replacing it moves the selection off the glyphs.
 */
export function typographyCustomProperties(typography: Typography): Record<string, string> {
  const properties: Record<string, string> = {
    '--reader-line-height': String(typography.lineHeight),
    '--reader-letter-spacing': `${typography.letterSpacing}em`,
    '--reader-word-spacing': `${typography.wordSpacing}em`,
    '--reader-paragraph-spacing': `${typography.paragraphSpacing}em`,
    '--reader-dim': String(typography.dimBackground),
    // The background's own share of the mix, so the stylesheet does not have
    // to do arithmetic in `calc()` inside `color-mix()`.
    '--reader-dim-bg': `${Math.round((1 - typography.dimBackground) * 100)}%`,
  };

  if (typography.fontFamily !== DEFAULT_READING_FONT) {
    properties['--reader-font-family'] = readingFontStack(typography.fontFamily);
  }

  return properties;
}

/**
 * The data attributes the typography needs.
 *
 * The font is an attribute rather than a custom property because the
 * stylesheet has to *not* declare a font at all when the reader has not
 * chosen one: an inline `font-family` on a run beats any author rule, so a
 * rule that always declares a font would replace the document's fonts even
 * when the reader asked for nothing.
 *
 * The type names the attribute rather than being an open map, so the value
 * can be spread straight onto an element.
 */
export interface ReaderTypographyAttributes {
  readonly 'data-reader-font'?: ReadingFont;
}

/** The data attributes the typography needs. */
export function typographyDataAttributes(typography: Typography): ReaderTypographyAttributes {
  if (typography.fontFamily === DEFAULT_READING_FONT) return {};
  return { 'data-reader-font': typography.fontFamily };
}

/* --------------------------------------------------------------------------
  Pointer tools (features 66–68)
  -------------------------------------------------------------------------- */

/**
 * What the pointer does over the page.
 *
 * `select` is the default because it is what a reader expects from a pointer
 * over text. `marquee` magnifies what the pointer is over; it does not zoom
 * the document, which is a different thing and has its own control.
 */
export type PointerTool = 'select' | 'pan' | 'marquee';

/** Every pointer tool, in the order the panel offers them. */
export const POINTER_TOOLS: readonly PointerTool[] = ['select', 'pan', 'marquee'];

/** The cursor each tool shows over the page. */
export type PointerCursor = 'text' | 'grab' | 'zoom-in';

/** The cursor for a pointer tool. */
export function pointerCursor(tool: PointerTool): PointerCursor {
  switch (tool) {
    case 'select':
      return 'text';
    case 'pan':
      return 'grab';
    case 'marquee':
      return 'zoom-in';
    default: {
      const _exhaustive: never = tool;
      return _exhaustive;
    }
  }
}

/** The name of a pointer tool. */
export function pointerToolLabel(tool: PointerTool): string {
  switch (tool) {
    case 'select':
      return 'Select';
    case 'pan':
      return 'Pan';
    case 'marquee':
      return 'Marquee zoom';
    default: {
      const _exhaustive: never = tool;
      return _exhaustive;
    }
  }
}

/** What a pointer tool does, in one sentence. */
export function pointerToolHint(tool: PointerTool): string {
  switch (tool) {
    case 'select':
      return 'Drag across the page to select text.';
    case 'pan':
      return 'Drag to move the page around.';
    case 'marquee':
      return 'Drag a box to magnify what it covers. The document does not zoom.';
    default: {
      const _exhaustive: never = tool;
      return _exhaustive;
    }
  }
}

/* --------------------------------------------------------------------------
  The window modes (features 48–50)
  -------------------------------------------------------------------------- */

/**
 * What the window is doing.
 *
 * Four variants rather than two booleans: "fullscreen" and "presentation"
 * are not independent, because a kiosk is a presentation on a screen nobody
 * is going to touch, and a set of booleans would let the app be in a state
 * where the chrome is hidden *and* the pages are still scrolling.
 */
export type ReaderWindowMode = 'normal' | 'fullscreen' | 'presentation' | 'kiosk';

/** Every window mode, in the order the toolbar offers them. */
export const READER_WINDOW_MODES: readonly ReaderWindowMode[] = [
  'normal',
  'fullscreen',
  'presentation',
  'kiosk',
];

/**
 * Whether the window's furniture is hidden.
 *
 * Fullscreen reading is the page and nothing else (feature 48); presentation
 * and kiosk hide it too, because a reader standing in front of a display is
 * not going to use a toolbar.
 */
export function windowModeHidesChrome(mode: ReaderWindowMode): boolean {
  switch (mode) {
    case 'normal':
      return false;
    case 'fullscreen':
    case 'presentation':
    case 'kiosk':
      return true;
    default: {
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
}

/**
 * Whether the window shows one page at a time.
 *
 * Presentation and kiosk read a book at a distance, one page per screen, and
 * a scroll bar in that situation is a scroll bar somebody will knock.
 */
export function windowModeForcesSinglePage(mode: ReaderWindowMode): boolean {
  switch (mode) {
    case 'normal':
    case 'fullscreen':
      return false;
    case 'presentation':
    case 'kiosk':
      return true;
    default: {
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
}

/**
 * Whether the window's controls are locked.
 *
 * Kiosk mode is for a shop display and a child: there is nothing to click,
 * so there is nothing to click *out* of either (features 50).
 */
export function windowModeLocksUi(mode: ReaderWindowMode): boolean {
  switch (mode) {
    case 'normal':
    case 'fullscreen':
    case 'presentation':
      return false;
    case 'kiosk':
      return true;
    default: {
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
}

/** The name of a window mode. */
export function windowModeLabel(mode: ReaderWindowMode): string {
  switch (mode) {
    case 'normal':
      return 'Windowed';
    case 'fullscreen':
      return 'Fullscreen';
    case 'presentation':
      return 'Presentation';
    case 'kiosk':
      return 'Kiosk';
    default: {
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
}

/* --------------------------------------------------------------------------
  Render quality and memory mode (features 119, 121)
  -------------------------------------------------------------------------- */

/**
 * How finely the page is rasterised.
 *
 * A closed set with a meaning: each kind is a cap on the device-pixel ratio,
 * which is the number that decides how many pixels a page is painted at. A
 * quality that does not change a number is a label.
 */
export type RenderQuality = 'draft' | 'balanced' | 'high';

/** Every render quality, in the order the panel offers them. */
export const RENDER_QUALITIES: readonly RenderQuality[] = ['draft', 'balanced', 'high'];

/**
 * The device-pixel-ratio cap for each quality.
 *
 * Draft paints at one device pixel per CSS pixel, which is what a machine
 * that is struggling can afford; high allows two, which is the point of a
 * high-DPI screen; balanced sits between them.
 */
export const RENDER_QUALITY_DPR_CAPS: Readonly<Record<RenderQuality, number>> = {
  draft: 1,
  balanced: 1.5,
  high: 2,
};

/** The device-pixel-ratio cap for a quality. */
export function qualityDevicePixelRatioCap(quality: RenderQuality): number {
  return RENDER_QUALITY_DPR_CAPS[quality];
}

/** The name of a render quality. */
export function qualityLabel(quality: RenderQuality): string {
  switch (quality) {
    case 'draft':
      return 'Draft';
    case 'balanced':
      return 'Balanced';
    case 'high':
      return 'High';
    default: {
      const _exhaustive: never = quality;
      return _exhaustive;
    }
  }
}

/** What a quality does, in one sentence. */
export function qualityHint(quality: RenderQuality): string {
  switch (quality) {
    case 'draft':
      return 'One pixel per CSS pixel. The least memory and the least sharp.';
    case 'balanced':
      return 'Up to one and a half pixels per CSS pixel.';
    case 'high':
      return 'Up to two pixels per CSS pixel. The sharpest, and the heaviest.';
    default: {
      const _exhaustive: never = quality;
      return _exhaustive;
    }
  }
}

/**
 * Whether the reader has asked for the memory-saving mode.
 *
 * A closed set rather than a boolean, because "off" and "reduced" are two
 * different amounts of the same thing and the mode is a *choice* with a
 * consequence, not a switch with a meaning attached afterwards.
 */
export type MemoryMode = 'off' | 'reduced';

/** Every memory mode, in the order the panel offers them. */
export const MEMORY_MODES: readonly MemoryMode[] = ['off', 'reduced'];

/**
 * How many pages are kept rendered at once.
 *
 * `off` keeps every page the layout needs, which is what the virtualiser
 * already does; `reduced` keeps three, which is what a machine that is
 * struggling can hold.
 */
export function memoryModePageBudget(mode: MemoryMode): number {
  switch (mode) {
    case 'off':
      return Number.POSITIVE_INFINITY;
    case 'reduced':
      return 3;
    default: {
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
}

/**
 * The device-pixel-ratio cap actually in force.
 *
 * The memory mode can lower the quality's cap but never raise it: a reader
 * who has asked the app to use less memory does not get *more* pixels because
 * they also picked "high".
 */
export function effectiveDevicePixelRatioCap(quality: RenderQuality, mode: MemoryMode): number {
  const cap = qualityDevicePixelRatioCap(quality);
  return mode === 'reduced' ? Math.min(cap, 1) : cap;
}

/* --------------------------------------------------------------------------
  The recently-opened list (features 2, 3, 578)
  -------------------------------------------------------------------------- */

/**
 * One document the reader opened recently.
 *
 * A record rather than a path, because the title is what the reader *saw*:
 * a file renamed on disk keeps the title it was opened under until it is
 * opened again.
 */
export interface RecentFile {
  readonly path: string;
  readonly title: string;
  /** When it was opened, as an ISO-8601 instant in UTC. */
  readonly opened_at: string;
}

/**
 * How many documents the list keeps.
 *
 * The same cap the Rust core enforces, restated because the two sides have to
 * agree: a list that the backend caps at twelve and the frontend shows at
 * twenty is a list whose twelfth entry is a lie.
 */
export const RECENT_LIMIT = 12;

/**
 * The list, newest first and without duplicates.
 *
 * Two documents with the same path are the same document, so the newer one
 * wins; the older row is dropped rather than kept, because a recents list
 * with the same book in it twice is a list of how many times someone opened
 * it rather than of what they opened.
 */
export function orderRecents(files: readonly RecentFile[]): RecentFile[] {
  const seen = new Set<string>();
  const ordered: RecentFile[] = [];

  for (const file of files) {
    if (seen.has(file.path)) continue;
    seen.add(file.path);
    ordered.push(file);
  }

  return ordered;
}

/** The list, newest first, capped. */
export function capRecents(
  files: readonly RecentFile[],
  limit: number = RECENT_LIMIT,
): RecentFile[] {
  const bounded = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : RECENT_LIMIT;
  return orderRecents(files).slice(0, bounded);
}

/** The label for a recent file: its title, or its name if it has none. */
export function recentFileLabel(file: RecentFile): string {
  const title = file.title.trim();
  if (title.length > 0) return title;
  const name = file.path.split(/[\\/]/).pop();
  return name && name.length > 0 ? name : file.path;
}

/** A stable id for a recent file, for the command palette's command list. */
export function recentCommandId(file: RecentFile): string {
  return `recent:${file.path}`;
}

/**
 * How long ago a document was opened, in words.
 *
 * "2 hours ago" rather than a timestamp: the question the reader is asking
 * is "is this the one I was reading a moment ago?", and an absolute time does
 * not answer it.
 */
export function describeRecency(openedAt: string, now: Date): string {
  const opened = new Date(openedAt);
  if (Number.isNaN(opened.getTime())) return 'at an unknown time';

  const seconds = Math.max(0, Math.floor((now.getTime() - opened.getTime()) / 1000));
  if (seconds < 60) return 'just now';

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;

  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} ${days === 1 ? 'day' : 'days'} ago`;

  return opened.toLocaleDateString();
}

/**
 * A file that was dropped on the window.
 *
 * Only the two facts the decision needs — the name and the type — so the
 * decision can be tested without a DOM.
 */
export interface DropCandidate {
  readonly name: string;
  readonly type: string;
}

/** What the drop target decided. */
export type DropOutcome =
  | { readonly kind: 'accepted'; readonly name: string }
  | { readonly kind: 'refused'; readonly reason: string };

/**
 * Whether a dropped file can be opened.
 *
 * A PDF and nothing else. The refusal says *what* was wrong, because "that
 * file could not be opened" tells the reader nothing about what to do next.
 */
export function acceptDroppedFile(candidates: readonly DropCandidate[]): DropOutcome {
  if (candidates.length === 0) {
    return { kind: 'refused', reason: 'Nothing was dropped.' };
  }

  if (candidates.length > 1) {
    return {
      kind: 'refused',
      reason: `Drop one PDF at a time — ${candidates.length} files were dropped.`,
    };
  }

  const file = candidates[0];
  const isPdf = file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf';

  if (!isPdf) {
    return {
      kind: 'refused',
      reason: `“${file.name}” is not a PDF. Drop a PDF to open it.`,
    };
  }

  return { kind: 'accepted', name: file.name };
}

/* --------------------------------------------------------------------------
  Search options (features 73–76)
  -------------------------------------------------------------------------- */

/**
 * How far a search reaches.
 *
 * A closed set, because "search this page" and "search the whole library" are
 * different questions and a scope that could be both would answer neither.
 */
export type SearchScope = 'page' | 'document' | 'library';

/** Every search scope, in the order the reader meets them. */
export const SEARCH_SCOPES: readonly SearchScope[] = ['page', 'document', 'library'];

/** The search options the reader can see and change. */
export interface ReaderSearchOptions {
  /** Match case exactly. */
  readonly caseSensitive: boolean;
  /** Only match whole words. */
  readonly wholeWord: boolean;
  /** Read the query as a regular expression. */
  readonly regex: boolean;
  /** How far the search reaches. */
  readonly scope: SearchScope;
}

/** The search options the app starts with. */
export function defaultSearchOptions(): ReaderSearchOptions {
  return { caseSensitive: false, wholeWord: false, regex: false, scope: 'document' };
}

/** The label for a search scope. */
export function searchScopeLabel(scope: SearchScope): string {
  switch (scope) {
    case 'page':
      return 'This page';
    case 'document':
      return 'This document';
    case 'library':
      return 'The whole library';
    default: {
      const _exhaustive: never = scope;
      return _exhaustive;
    }
  }
}

/**
 * Reads a search scope off a form control.
 *
 * A `<select>` hands back a string, and a string that is not one of the
 * scopes is not a scope: it falls back to the document rather than reaching
 * the search as an unknown name.
 */
export function parseSearchScope(value: string): SearchScope {
  return SEARCH_SCOPES.find((scope) => scope === value) ?? 'document';
}

/**
 * The wire shape `searchDocument` expects.
 *
 * The scope becomes a page number rather than a scope, because the Rust side
 * reads `options.page` and turns it into the scope it searches — one place
 * decides what a search reaches.
 */
export function searchOptionsPayload(
  options: ReaderSearchOptions,
  currentPage: number,
): {
  case_sensitive: boolean;
  whole_word: boolean;
  regex: boolean;
  page: number | null;
} {
  return {
    case_sensitive: options.caseSensitive,
    whole_word: options.wholeWord,
    regex: options.regex,
    page: options.scope === 'page' ? currentPage : null,
  };
}

/* --------------------------------------------------------------------------
  Jumping to the ends of the document (features 79, 80)
  -------------------------------------------------------------------------- */

/** Which end of the document the reader wants. */
export type EdgeJump = 'top' | 'bottom';

/**
 * The page an edge jump lands on.
 *
 * The top is page 1 and the bottom is the last page; a document whose length
 * is not known yet lands on page 1 rather than on page 0, which is not a page.
 */
export function edgeJumpPage(edge: EdgeJump, pageCount: number): number {
  switch (edge) {
    case 'top':
      return 1;
    case 'bottom':
      return Math.max(1, Math.floor(pageCount) || 1);
    default: {
      const _exhaustive: never = edge;
      return _exhaustive;
    }
  }
}

/**
 * The appearance store: everything the reader can change about how the app
 * looks and feels (features 882–884, 886, 889–900, 911–925, 932–933).
 *
 * Separate from `src/store/prefs.ts` because that file is the orchestrator's
 * and is being edited by other slices: two slices adding two persisted keys
 * to one store collide on the state interface and on the persist version.
 * This store has its own key, its own version and its own file.
 *
 * It owns the **theme name**, and it is the only thing that writes
 * `data-theme` onto `<html>`. The built-in themes live in `src/index.css` as
 * `[data-theme='…']` blocks; a custom theme has no block, so its tokens are
 * written as inline custom properties on the root and removed again when the
 * reader goes back to a built-in theme. Leaving them behind is the classic
 * way a theme picker ends up stuck on the last custom theme.
 *
 * Persisted state is not type-checked at runtime, so everything read back
 * from storage goes through the parsers in `@/lib/theme` and the validators
 * here before it is allowed near the DOM.
 */

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  coverAspectRatio,
  coverRenderDpi,
  fontFaceFromFile,
  importedFontStack,
  isSupportedFontFile,
  nightModeFor,
  sanitizeFontFamilyName,
  SUNSET_SCHEDULE,
  type AnimationSpeed,
  type CoverKind,
  type CoverQuality,
  type CursorStyle,
  type IconTheme,
  type PageShadow,
  type ProgressBarStyle,
  type ScrollbarStyle,
  type SidebarAutoCollapse,
  type SidebarPosition,
  type TabStyle,
  type TextureStyle,
  type ToolbarPosition,
} from '@/lib/appearance';
// Features 36-39. The margin and column choices live here, against the same
// key and version, because every other reading preference does.
import {
  clampCustomMarginPx,
  isReadingMargin,
  DEFAULT_CUSTOM_MARGIN_PX,
  DEFAULT_READING_MARGIN,
  type ReadingMargin,
} from '@/lib/readingMargin';
import { DEFAULT_COLUMN_MODE, resolveColumnMode, type ColumnMode } from '@/lib/readingColumns';
import {
  cssVariableName,
  isDarkTheme,
  isDarkTokens,
  parseCustomTheme,
  SHIPPED_THEMES,
  THEME_TOKEN_NAMES,
  type ThemeDefinition,
} from '@/lib/theme';

/** A font the reader imported from a file on disk (feature 892). */
export interface ImportedFont {
  /** A stable id, so the font can be removed again. */
  id: string;
  /** The sanitised family name. */
  family: string;
  /** The `font-family` list the app will use. */
  stack: string;
  /** Where the font file is. */
  url: string;
}

/** The theme the app switches to when the night-mode schedule fires. */
export const NIGHT_THEME = 'midnight';

/** The appearance slice's persisted state. */
export interface AppearanceState {
  /**
   * The theme in force: a shipped theme's id, or the name of a theme the
   * reader built.
   *
   * The name is the theme's identity, so it is one string rather than a
   * flag saying "custom" plus a second name.
   */
  theme: string;

  /** The themes the reader has built, most recently saved last. */
  customThemes: ThemeDefinition[];

  /** The reading font stack, or `null` for the theme's own reading font. */
  readingFontStack: string | null;
  /** The interface font stack, or `null` for the theme's own interface font. */
  uiFontStack: string | null;
  /** The fonts the reader imported from disk. */
  importedFonts: ImportedFont[];

  /** Which side the sidebar is on (feature 895). */
  sidebarPosition: SidebarPosition;
  /** When the sidebar collapses by itself (feature 896). */
  sidebarAutoCollapse: SidebarAutoCollapse;
  /** Where the toolbar sits (feature 897). */
  toolbarPosition: ToolbarPosition;
  /** How the scrollbar is drawn (feature 894). */
  scrollbarStyle: ScrollbarStyle;
  /** The pointer shape over the reading surface (feature 893). */
  cursorStyle: CursorStyle;
  /** Whether the app's corners are rounded (feature 889). */
  roundedCorners: boolean;

  /** How hard the page casts a shadow (feature 911). */
  pageShadow: PageShadow;
  /** The paper grain on the app background (feature 884). */
  texture: TextureStyle;
  /** Whether the app's surfaces are translucent and blurred (feature 914). */
  transparency: boolean;
  /** How the reading progress is drawn (feature 900). */
  progressBarStyle: ProgressBarStyle;
  /** Whether the page number is always on screen (feature 916). */
  alwaysShowPageNumbers: boolean;
  /** The shape of a cover in the library (feature 919). */
  coverKind: CoverKind;
  /** How finely a cover is rendered (feature 920). */
  coverQuality: CoverQuality;

  /** How fast the app's animations run (feature 912). */
  animationSpeed: AnimationSpeed;
  /** Whether the app animates at all (feature 913). */
  animationEnabled: boolean;

  /** How the app's icons are drawn (feature 921). */
  iconTheme: IconTheme;
  /** The shape of a tab (feature 932). */
  tabStyle: TabStyle;
  /** Whether tabs are coloured by their document (feature 933). */
  colorCodedTabs: boolean;

  /** Whether the night-mode schedule is armed (feature 886). */
  nightModeEnabled: boolean;
  /** The hour the night-mode window opens. */
  nightModeStart: number;
  /** The hour the night-mode window closes. */
  nightModeEnd: number;

  /** The theme to go back to when the night-mode window closes. */
  nightModeRestoreTheme: string | null;

  /** How much room the reading column sits in (feature 36). */
  readingMargin: ReadingMargin;
  /** Custom margin width in CSS px, used when `readingMargin` is `'custom'`. */
  readingMarginCustomPx: number;
  /** How the reflowable reading text is set (features 37-39). */
  readingColumns: ColumnMode;

  /** Applies a theme by name: a shipped id, or one of the reader's. */
  setTheme: (name: string) => void;
  /** Saves a theme, replacing any theme already called that. */
  saveCustomTheme: (theme: ThemeDefinition) => void;
  /** Removes one of the reader's themes. */
  deleteCustomTheme: (name: string) => void;

  setReadingFontStack: (stack: string | null) => void;
  setUiFontStack: (stack: string | null) => void;
  addImportedFont: (font: ImportedFont) => void;
  removeImportedFont: (id: string) => void;

  setSidebarPosition: (position: SidebarPosition) => void;
  setSidebarAutoCollapse: (collapse: SidebarAutoCollapse) => void;
  setToolbarPosition: (position: ToolbarPosition) => void;
  setScrollbarStyle: (style: ScrollbarStyle) => void;
  setCursorStyle: (style: CursorStyle) => void;
  setRoundedCorners: (rounded: boolean) => void;

  setPageShadow: (shadow: PageShadow) => void;
  setTexture: (texture: TextureStyle) => void;
  setTransparency: (transparency: boolean) => void;
  setProgressBarStyle: (style: ProgressBarStyle) => void;
  setAlwaysShowPageNumbers: (always: boolean) => void;
  setCoverKind: (kind: CoverKind) => void;
  setCoverQuality: (quality: CoverQuality) => void;

  setAnimationSpeed: (speed: AnimationSpeed) => void;
  setAnimationEnabled: (enabled: boolean) => void;

  setIconTheme: (theme: IconTheme) => void;
  setTabStyle: (style: TabStyle) => void;
  setColorCodedTabs: (coded: boolean) => void;

  setNightModeEnabled: (enabled: boolean) => void;
  setNightModeWindow: (window: { start: number; end: number }) => void;

  setReadingMargin: (margin: ReadingMargin) => void;
  setReadingMarginCustom: (px: number) => void;
  setReadingColumns: (columns: ColumnMode) => void;

  /** Re-applies everything to `<html>`. */
  apply: () => void;
}

/** The defaults, in one place, so a first run and a reset agree. */
const DEFAULTS = {
  theme: 'paper',
  customThemes: [] as ThemeDefinition[],
  readingFontStack: null as string | null,
  uiFontStack: null as string | null,
  importedFonts: [] as ImportedFont[],
  sidebarPosition: 'left' as SidebarPosition,
  sidebarAutoCollapse: 'never' as SidebarAutoCollapse,
  toolbarPosition: 'top' as ToolbarPosition,
  scrollbarStyle: 'default' as ScrollbarStyle,
  cursorStyle: 'default' as CursorStyle,
  roundedCorners: true,
  pageShadow: 'medium' as PageShadow,
  texture: 'none' as TextureStyle,
  transparency: false,
  progressBarStyle: 'bar' as ProgressBarStyle,
  alwaysShowPageNumbers: false,
  coverKind: 'book' as CoverKind,
  coverQuality: 'medium' as CoverQuality,
  animationSpeed: 'normal' as AnimationSpeed,
  animationEnabled: true,
  iconTheme: 'outline' as IconTheme,
  tabStyle: 'chrome' as TabStyle,
  colorCodedTabs: false,
  nightModeEnabled: false,
  nightModeStart: SUNSET_SCHEDULE.start,
  nightModeEnd: SUNSET_SCHEDULE.end,
  nightModeRestoreTheme: null as string | null,
  // Features 36-39.
  readingMargin: DEFAULT_READING_MARGIN,
  readingMarginCustomPx: DEFAULT_CUSTOM_MARGIN_PX,
  readingColumns: DEFAULT_COLUMN_MODE,
};

export const useAppearance = create<AppearanceState>()(
  persist(
    (set, get) => ({
      ...DEFAULTS,

      setTheme: (theme) => set({ theme }),

      saveCustomTheme: (theme) =>
        set((state) => {
          // Names are the identity, so a theme saved under a name that is
          // already taken replaces it rather than joining it.
          const others = state.customThemes.filter((candidate) => candidate.name !== theme.name);
          return { customThemes: [...others, theme] };
        }),

      deleteCustomTheme: (name) =>
        set((state) => ({
          customThemes: state.customThemes.filter((candidate) => candidate.name !== name),
          // A theme that is deleted cannot stay in force.
          theme: state.theme === name ? 'paper' : state.theme,
        })),

      setReadingFontStack: (readingFontStack) => set({ readingFontStack }),
      setUiFontStack: (uiFontStack) => set({ uiFontStack }),

      addImportedFont: (font) =>
        set((state) => ({
          importedFonts: [
            ...state.importedFonts.filter((candidate) => candidate.id !== font.id),
            font,
          ],
        })),

      removeImportedFont: (id) =>
        set((state) => ({
          importedFonts: state.importedFonts.filter((candidate) => candidate.id !== id),
        })),

      setSidebarPosition: (sidebarPosition) => set({ sidebarPosition }),
      setSidebarAutoCollapse: (sidebarAutoCollapse) => set({ sidebarAutoCollapse }),
      setToolbarPosition: (toolbarPosition) => set({ toolbarPosition }),
      setScrollbarStyle: (scrollbarStyle) => set({ scrollbarStyle }),
      setCursorStyle: (cursorStyle) => set({ cursorStyle }),
      setRoundedCorners: (roundedCorners) => set({ roundedCorners }),

      setPageShadow: (pageShadow) => set({ pageShadow }),
      setTexture: (texture) => set({ texture }),
      setTransparency: (transparency) => set({ transparency }),
      setProgressBarStyle: (progressBarStyle) => set({ progressBarStyle }),
      setAlwaysShowPageNumbers: (alwaysShowPageNumbers) => set({ alwaysShowPageNumbers }),
      setCoverKind: (coverKind) => set({ coverKind }),
      setCoverQuality: (coverQuality) => set({ coverQuality }),

      setAnimationSpeed: (animationSpeed) => set({ animationSpeed }),
      setAnimationEnabled: (animationEnabled) => set({ animationEnabled }),

      setIconTheme: (iconTheme) => set({ iconTheme }),
      setTabStyle: (tabStyle) => set({ tabStyle }),
      setColorCodedTabs: (colorCodedTabs) => set({ colorCodedTabs }),

      setNightModeEnabled: (nightModeEnabled) => {
        set({ nightModeEnabled });
        checkNightMode();
      },
      setNightModeWindow: (window) =>
        set({
          nightModeStart: clampHour(window.start),
          nightModeEnd: clampHour(window.end),
        }),

      // Features 36-39. Already-validated values; anything persisted is
      // re-sanitised in `sanitizePersisted` before it reaches these.
      setReadingMargin: (readingMargin) =>
        set({
          readingMargin: isReadingMargin(readingMargin) ? readingMargin : DEFAULT_READING_MARGIN,
        }),
      setReadingMarginCustom: (readingMarginCustomPx) =>
        set({ readingMarginCustomPx: clampCustomMarginPx(readingMarginCustomPx) }),
      setReadingColumns: (columns) => set({ readingColumns: resolveColumnMode(columns) }),

      apply: () => applyAppearanceToDocument(get()),
    }),
    {
      name: 'papyrus.appearance',
      version: 1,
      // Only the durable keys are written. The restore theme is transient: it
      // belongs to the session that is using it, not to the next launch.
      partialize: (state) => ({
        theme: state.theme,
        customThemes: state.customThemes,
        readingFontStack: state.readingFontStack,
        uiFontStack: state.uiFontStack,
        importedFonts: state.importedFonts,
        sidebarPosition: state.sidebarPosition,
        sidebarAutoCollapse: state.sidebarAutoCollapse,
        toolbarPosition: state.toolbarPosition,
        scrollbarStyle: state.scrollbarStyle,
        cursorStyle: state.cursorStyle,
        roundedCorners: state.roundedCorners,
        pageShadow: state.pageShadow,
        texture: state.texture,
        transparency: state.transparency,
        progressBarStyle: state.progressBarStyle,
        alwaysShowPageNumbers: state.alwaysShowPageNumbers,
        coverKind: state.coverKind,
        coverQuality: state.coverQuality,
        animationSpeed: state.animationSpeed,
        animationEnabled: state.animationEnabled,
        iconTheme: state.iconTheme,
        tabStyle: state.tabStyle,
        colorCodedTabs: state.colorCodedTabs,
        nightModeEnabled: state.nightModeEnabled,
        nightModeStart: state.nightModeStart,
        nightModeEnd: state.nightModeEnd,
        readingMargin: state.readingMargin,
        readingMarginCustomPx: state.readingMarginCustomPx,
        readingColumns: state.readingColumns,
      }),
      // Persisted state is untrusted: it is parsed here rather than trusted.
      merge: (persisted, current) => ({ ...current, ...sanitizePersisted(persisted) }),
    },
  ),
);

/* --------------------------------------------------------------------------
 * The document
 * -------------------------------------------------------------------------- */

/**
 * The theme in force.
 *
 * The name is the theme's identity, so this is one string: a shipped theme's
 * id, or the name of a theme the reader built.
 */
export function activeThemeName(state: AppearanceState = useAppearance.getState()): string {
  return state.theme;
}

/** Every theme the reader can pick: the shipped ones and their own. */
export function themeList(state: AppearanceState = useAppearance.getState()): ThemeDefinition[] {
  return [...SHIPPED_THEMES, ...state.customThemes];
}

/**
 * Writes the appearance onto `<html>`.
 *
 * The document is the only place a theme can take effect, so every setting
 * that changes the look of the app ends here: the theme's own custom
 * properties, the reader's font choices, and the `data-*` attributes the
 * stylesheet keys off.
 *
 * An attribute for a setting that is off is **removed**, not set to a
 * neutral value. A leftover `data-animation="off"` after the reader turns
 * animation back on is a bug they cannot see.
 */
export function applyAppearanceToDocument(state: AppearanceState): void {
  const root = document.documentElement;
  const name = activeThemeName(state);
  const custom = state.customThemes.find((theme) => theme.name === name) ?? null;

  root.dataset.theme = name;

  // The theme's tokens. A custom theme has no stylesheet block, so its
  // tokens live here; a built-in theme's tokens live in `index.css`, so the
  // inline properties are removed and the block takes over again. Leaving
  // them behind would shadow the built-in theme for good.
  for (const token of THEME_TOKEN_NAMES) {
    const variable = cssVariableName(token);
    if (custom) root.style.setProperty(variable, custom.tokens[token]);
    else root.style.removeProperty(variable);
  }
  if (custom) root.style.setProperty('color-scheme', isDarkTokens(custom.tokens) ? 'dark' : 'light');
  else root.style.removeProperty('color-scheme');

  // The reader's font choices win over the theme's fonts: a font is a more
  // specific statement of intent than a colour scheme.
  if (state.readingFontStack) root.style.setProperty('--font-serif', state.readingFontStack);
  else root.style.removeProperty('--font-serif');
  if (state.uiFontStack) root.style.setProperty('--font-sans', state.uiFontStack);
  else root.style.removeProperty('--font-sans');

  // Rounded corners off is a shape, not a colour, so it overrides whatever
  // radius the theme asked for.
  if (!state.roundedCorners) root.style.setProperty('--radius', '0px');
  else root.style.removeProperty('--radius');

  setAttribute(root, 'data-texture', state.texture === 'none' ? null : state.texture);
  setAttribute(root, 'data-transparency', state.transparency ? 'true' : null);
  setAttribute(
    root,
    'data-scrollbar',
    state.scrollbarStyle === 'default' ? null : state.scrollbarStyle,
  );
  setAttribute(
    root,
    'data-animation-speed',
    state.animationSpeed === 'normal' ? null : state.animationSpeed,
  );
  setAttribute(root, 'data-animation', state.animationEnabled ? null : 'off');

  setAttribute(root, 'data-sidebar-position', state.sidebarPosition);
  setAttribute(root, 'data-sidebar-collapse', state.sidebarAutoCollapse);
  setAttribute(root, 'data-toolbar-position', state.toolbarPosition);
  setAttribute(root, 'data-cursor', state.cursorStyle);
  setAttribute(root, 'data-page-shadow', state.pageShadow);
  setAttribute(root, 'data-icon-theme', state.iconTheme);
  setAttribute(root, 'data-cover-aspect', state.coverKind);
  setAttribute(root, 'data-cover-quality', state.coverQuality);
  setAttribute(root, 'data-cover-ratio', coverAspectRatio(state.coverKind));
  setAttribute(root, 'data-cover-dpi', String(coverRenderDpi(state.coverQuality)));
  setAttribute(root, 'data-tab-style', state.tabStyle);
  setAttribute(root, 'data-color-coded-tabs', state.colorCodedTabs ? 'true' : null);
  setAttribute(root, 'data-progress-style', state.progressBarStyle);
  setAttribute(root, 'data-page-numbers', state.alwaysShowPageNumbers ? 'always' : null);
  setAttribute(root, 'data-rounded', state.roundedCorners ? null : 'false');

  applyImportedFonts(state.importedFonts);
}

/** Sets an attribute, or removes it when there is nothing to say. */
function setAttribute(root: HTMLElement, name: string, value: string | null): void {
  if (value === null) root.removeAttribute(name);
  else root.setAttribute(name, value);
}

/** The element the imported fonts' `@font-face` rules live in. */
const FONT_STYLE_ID = 'papyrus-imported-fonts';

/**
 * Publishes the imported fonts as `@font-face` rules.
 *
 * A `<style>` element rather than a stylesheet file, because the font's URL
 * is a blob the reader's browser made and the rule has to be rebuilt whenever
 * the set of imported fonts changes.
 */
export function applyImportedFonts(fonts: readonly ImportedFont[]): void {
  const existing = document.getElementById(FONT_STYLE_ID);
  if (fonts.length === 0) {
    existing?.remove();
    return;
  }

  const style = existing ?? document.createElement('style');
  style.id = FONT_STYLE_ID;
  const css = fonts.map((font) => fontFaceFromFile(font.family, font.url)).join('\n');
  if (style.textContent !== css) style.textContent = css;
  if (!existing) document.head.append(style);
}

/**
 * Imports a font the reader picked off disk.
 *
 * Returns the font, or `null` when the file is not one the app can use. The
 * family name comes from the file's name, sanitised, because it goes
 * straight into a `@font-face` rule.
 */
export function importFontFile(fileName: string, url: string): ImportedFont | null {
  if (!isSupportedFontFile(fileName)) return null;

  const withoutExtension = fileName.replace(/\.[^.]+$/, '');
  const family = sanitizeFontFamilyName(withoutExtension);
  return {
    id: family.toLowerCase().replace(/\s+/g, '-'),
    family,
    stack: importedFontStack(family),
    url,
  };
}

/* --------------------------------------------------------------------------
 * Night mode
 * -------------------------------------------------------------------------- */

/**
 * Applies the night-mode schedule to the theme, if it is armed.
 *
 * The schedule moves the app between themes, and the theme it goes back to
 * is remembered for the session, so the reader returns to the page they were
 * reading in rather than to a default.
 *
 * A theme the reader built is left alone: it is their own work, and the
 * schedule has no business overwriting it.
 */
export function checkNightMode(): void {
  const state = useAppearance.getState();
  const current = state.theme;

  if (!state.nightModeEnabled) {
    restoreDayTheme(state);
    return;
  }

  if (isDarkTheme(current, state.customThemes)) return;
  if (state.customThemes.some((theme) => theme.name === current)) return;

  const hour = new Date().getHours();
  const night = nightModeFor(hour, true, false, {
    start: state.nightModeStart,
    end: state.nightModeEnd,
  });

  if (night) {
    useAppearance.setState({ nightModeRestoreTheme: current });
    useAppearance.getState().setTheme(NIGHT_THEME);
  } else {
    restoreDayTheme(state);
  }
}

/** Puts the reader's own theme back when the night window closes. */
function restoreDayTheme(state: AppearanceState): void {
  const restore = state.nightModeRestoreTheme;
  if (!restore) return;
  useAppearance.setState({ nightModeRestoreTheme: null });
  useAppearance.getState().setTheme(restore);
}

/** The interval that watches the clock for the night-mode window. */
let nightModeTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Starts watching the clock for the night-mode window.
 *
 * Called once, from the shell. The check is cheap and runs a few times a
 * minute, which is far more often than the window can actually change.
 */
export function startNightModeSchedule(): void {
  if (nightModeTimer !== null) return;
  checkNightMode();
  nightModeTimer = setInterval(() => checkNightMode(), 60_000);
}

/** Stops the clock. */
export function stopNightModeSchedule(): void {
  if (nightModeTimer === null) return;
  clearInterval(nightModeTimer);
  nightModeTimer = null;
}

/* --------------------------------------------------------------------------
 * Reading persisted state back
 * -------------------------------------------------------------------------- */

/**
 * Parses persisted state into the shape the store expects.
 *
 * Persisted state is not type-checked at runtime, and a value written by an
 * older build — or by a hand-edited `localStorage` — must not be able to put
 * an unknown value into the DOM. Anything that is not recognised falls back
 * to the default.
 */
export function sanitizePersisted(value: unknown): Partial<AppearanceState> {
  if (!isRecord(value)) return {};

  const customThemes: ThemeDefinition[] = [];
  const rawThemes = value['customThemes'];
  if (Array.isArray(rawThemes)) {
    for (const candidate of rawThemes) {
      const theme = parseCustomTheme(candidate);
      if (theme) customThemes.push(theme);
    }
  }

  const importedFonts: ImportedFont[] = [];
  const rawFonts = value['importedFonts'];
  if (Array.isArray(rawFonts)) {
    for (const candidate of rawFonts) {
      const font = parseImportedFont(candidate);
      if (font) importedFonts.push(font);
    }
  }

  const theme = value['theme'];
  const knownTheme =
    typeof theme === 'string' &&
    (SHIPPED_THEMES.some((candidate) => candidate.name === theme) ||
      customThemes.some((candidate) => candidate.name === theme))
      ? theme
      : DEFAULTS.theme;

  return {
    theme: knownTheme,
    customThemes,
    readingFontStack: parseStack(value['readingFontStack']),
    uiFontStack: parseStack(value['uiFontStack']),
    importedFonts,
    sidebarPosition: oneOf<SidebarPosition>(
      value['sidebarPosition'],
      ['left', 'right'],
      DEFAULTS.sidebarPosition,
    ),
    sidebarAutoCollapse: oneOf<SidebarAutoCollapse>(
      value['sidebarAutoCollapse'],
      ['never', 'narrow', 'always'],
      DEFAULTS.sidebarAutoCollapse,
    ),
    toolbarPosition: oneOf<ToolbarPosition>(
      value['toolbarPosition'],
      ['top', 'bottom'],
      DEFAULTS.toolbarPosition,
    ),
    scrollbarStyle: oneOf<ScrollbarStyle>(
      value['scrollbarStyle'],
      ['default', 'thin', 'hidden'],
      DEFAULTS.scrollbarStyle,
    ),
    cursorStyle: oneOf<CursorStyle>(
      value['cursorStyle'],
      ['default', 'pointer', 'crosshair', 'text', 'grab'],
      DEFAULTS.cursorStyle,
    ),
    roundedCorners: parseBoolean(value['roundedCorners'], DEFAULTS.roundedCorners),
    pageShadow: oneOf<PageShadow>(
      value['pageShadow'],
      ['none', 'soft', 'medium', 'strong'],
      DEFAULTS.pageShadow,
    ),
    texture: oneOf<TextureStyle>(value['texture'], ['none', 'paper', 'linen'], DEFAULTS.texture),
    transparency: parseBoolean(value['transparency'], DEFAULTS.transparency),
    progressBarStyle: oneOf<ProgressBarStyle>(
      value['progressBarStyle'],
      ['none', 'bar', 'label', 'percentage'],
      DEFAULTS.progressBarStyle,
    ),
    alwaysShowPageNumbers: parseBoolean(
      value['alwaysShowPageNumbers'],
      DEFAULTS.alwaysShowPageNumbers,
    ),
    coverKind: oneOf<CoverKind>(value['coverKind'], ['book', 'a4', 'square'], DEFAULTS.coverKind),
    coverQuality: oneOf<CoverQuality>(
      value['coverQuality'],
      ['low', 'medium', 'high'],
      DEFAULTS.coverQuality,
    ),
    animationSpeed: oneOf<AnimationSpeed>(
      value['animationSpeed'],
      ['fast', 'normal', 'slow'],
      DEFAULTS.animationSpeed,
    ),
    animationEnabled: parseBoolean(value['animationEnabled'], DEFAULTS.animationEnabled),
    iconTheme: oneOf<IconTheme>(
      value['iconTheme'],
      ['outline', 'filled', 'duotone'],
      DEFAULTS.iconTheme,
    ),
    tabStyle: oneOf<TabStyle>(value['tabStyle'], ['chrome', 'document'], DEFAULTS.tabStyle),
    colorCodedTabs: parseBoolean(value['colorCodedTabs'], DEFAULTS.colorCodedTabs),
    nightModeEnabled: parseBoolean(value['nightModeEnabled'], DEFAULTS.nightModeEnabled),
    nightModeStart: clampHour(numberOr(value['nightModeStart'], DEFAULTS.nightModeStart)),
    nightModeEnd: clampHour(numberOr(value['nightModeEnd'], DEFAULTS.nightModeEnd)),
    // Features 36-39. Persisted values are re-validated; a stored 'three'
    // (from a build with the gate open) degrades to the default rather than
    // an unavailable layout.
    readingMargin: isReadingMargin(value['readingMargin'])
      ? value['readingMargin']
      : DEFAULTS.readingMargin,
    readingMarginCustomPx: clampCustomMarginPx(value['readingMarginCustomPx']),
    readingColumns: resolveColumnMode(value['readingColumns'], DEFAULTS.readingColumns),
  };
}

/** Whether a persisted value is a plain object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** One of a fixed set of values, or the fallback. */
function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  for (const candidate of allowed) {
    if (typeof value === 'string' && value === candidate) return candidate;
  }
  return fallback;
}

/** A boolean, or the fallback. */
function parseBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** A finite number, or the fallback. */
function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A font stack, or `null` for the theme's own font. */
function parseStack(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

/** An imported font, if it is one. */
function parseImportedFont(value: unknown): ImportedFont | null {
  if (!isRecord(value)) return null;
  const id = value['id'];
  const family = value['family'];
  const stack = value['stack'];
  const url = value['url'];
  if (typeof id !== 'string' || id.length === 0) return null;
  if (typeof family !== 'string' || family.length === 0) return null;
  if (typeof stack !== 'string' || stack.length === 0) return null;
  if (typeof url !== 'string' || url.length === 0) return null;
  return { id, family, stack, url };
}

/** An hour of the day, wrapped into `[0, 23]`. */
export function clampHour(hour: number): number {
  if (!Number.isFinite(hour)) return 0;
  return ((Math.round(hour) % 24) + 24) % 24;
}

/* --------------------------------------------------------------------------
 * Keeping the document in step
 * -------------------------------------------------------------------------- */

/**
 * The appearance store is applied to the document whenever it changes.
 *
 * The subscription rather than an effect in a component, because the theme
 * has to be on screen whether or not the settings panel is open — a reader
 * who has never opened the panel still has a theme.
 */
useAppearance.subscribe((state) => {
  applyAppearanceToDocument(state);
});

/**
 * And once, at the start.
 *
 * The subscription only fires on a *change*, and the store's persisted state
 * is rehydrated **before** the subscription exists — `persist` with a
 * synchronous storage rehydrates during the store's own creation. So without
 * this the document would carry no theme at all until the reader changed
 * something, and a reader who has never opened the settings panel would see
 * an unstyled app.
 *
 * Applying it here is not a second writer: it is the same function, called
 * once with the state that is already there.
 */
applyAppearanceToDocument(useAppearance.getState());

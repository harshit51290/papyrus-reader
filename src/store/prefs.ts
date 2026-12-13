/**
 * Application-wide persisted UI preferences.
 *
 * Deliberately separate from Rust-side `settings`: these are pure view state
 * (theme, pane sizes, density) that must be available synchronously before the
 * first paint, so they live in localStorage rather than behind an async IPC
 * round-trip.
 */

import { create } from 'zustand';
import {
  clampTransitionDuration,
  clampTypography,
  defaultTransition,
  defaultTypography,
  type MemoryMode,
  type PointerTool,
  type ReaderWindowMode,
  type RenderQuality,
  type TransitionSettings,
  type Typography,
} from '@/lib/readerWindow';
import type { WindowChromeMode } from '@/lib/navigation';
import { persist } from 'zustand/middleware';
import { normalizeTint, type PageTint } from '@/lib/pageTint';
import { SHIPPED_THEME_IDS, THEME_LABELS } from '@/lib/theme';

/**
 * The ids of the themes that ship with the app.
 *
 * The themes themselves — their tokens, their labels, and the two the
 * appearance slice added — live in `@/lib/theme`. This is a re-export so the
 * callers that only need the list keep working.
 */
export const THEMES = SHIPPED_THEME_IDS;

/**
 * A theme id.
 *
 * The active theme is owned by the appearance store now that the reader can
 * build one, so it is no longer one of eight literals. The type stays here
 * because the page-tint picker and its tests use it.
 */
export type Theme = string;

/** The label of a shipped theme, by id. */
export { THEME_LABELS };

export type Density = 'compact' | 'comfortable' | 'spacious';

interface PrefsState {
  /**
   * The page transition the reader chose (features 30-34).
   *
   * A view preference, so it persists. The duration and the direction are
   * separate values rather than part of the kind: a slower fade is a
   * duration, not a fifth kind of transition.
   */
  transition: TransitionSettings;

  /**
   * The reading typography (features 41-46).
   *
   * A record of numbers, so every field always has a value and a missing
   * setting is the default rather than `undefined`.
   */
  typography: Typography;

  /** The pointer tool in force over the page (features 66-68). */
  pointerTool: PointerTool;

  /** How finely the page is rasterised (feature 121). */
  renderQuality: RenderQuality;

  /** Whether the memory-saving mode is on (feature 119). */
  memoryMode: MemoryMode;

  /**
   * Whether the reading-typography panel is open.
   *
   * A view preference like `annotationsOpen`, so it persists. No version
   * bump: an absent key falls back to the default.
   */
  typographyPanelOpen: boolean;

  /** Which way the window is behaving (features 48-50). */
  windowMode: ReaderWindowMode;

  setTransition: (transition: TransitionSettings) => void;
  setTypography: (typography: Typography) => void;
  setPointerTool: (tool: PointerTool) => void;
  setRenderQuality: (quality: RenderQuality) => void;
  setMemoryMode: (mode: MemoryMode) => void;
  setTypographyPanelOpen: (open: boolean) => void;
  setWindowMode: (mode: ReaderWindowMode) => void;
  density: Density;
  sidebarWidth: number;
  contextPanelOpen: boolean;
  reducedMotion: boolean;
  readingFontSize: number;
  /** Whether the thumbnail rail is shown (feature 25). */
  thumbnailsOpen: boolean;
  thumbnailWidth: number;
  /**
   * How pages are recoloured to match the theme (features 885, 160).
   *
   * `'auto'` follows the theme; the other values are the reader's explicit
   * choice and survive a theme change — "always original" has to stay
   * "always original" after they pick a dark theme.
   */
  pageTint: PageTint | 'auto';
  /**
   * Whether the annotation panel is open (feature 480).
   *
   * A view preference, so it persists — a reader who works from their highlights
   * should not re-open the panel for every document.
   */
  annotationsOpen: boolean;

  /**
   * Whether the bookmark panel is open (feature 508).
   *
   * A view preference like `annotationsOpen`, so it persists. No version bump:
   * an absent key falls back to the default in {@link documentDefaults}, which is
   * exactly the behaviour a new preference wants.
   */
  bookmarksOpen: boolean;

  /**
   * Whether the scroll minimap is shown (feature 147).
   *
   * Its own key rather than riding on `thumbnailsOpen`, because the two rails
   * answer different questions. Hiding a 583-page preview rail to get more room
   * should not also take away the only thing that shows where you are in the
   * book.
   */
  minimapOpen: boolean;

  /**
   * Whether the notes panel is open (feature 518).
   *
   * A view preference like `annotationsOpen`, so it persists: a reader who
   * writes notes while reading should not re-open the panel every session.
   */
  notesOpen: boolean;

  /**
   * Whether the study dashboard is showing (features 762, 766, 767, 808-810,
   * 812-815).
   *
   * A view preference, so it persists. No version bump: an absent key falls
   * back to the default, which is exactly what a new preference wants.
   */
  studyPanelOpen: boolean;

  /**
   * Whether the accessibility and health panel is open.
   *
   * A view preference like `annotationsOpen`, so it persists: a reader who
   * works with the focus ruler open should not have to re-open it for every
   * document. No version bump: an absent key falls back to the default.
   */
  accessibilityPanelOpen: boolean;

  /**
   * Whether the system and diagnostics panel is open.
   *
   * A view preference, so it persists: the reader who keeps the performance
   * numbers visible should not have to re-open them every session.
   */
  systemPanelOpen: boolean;

  /**
   * Whether the document-analysis panel is open.
   *
   * A view preference like nnotationsOpen, so it persists. No version
   * bump: an absent key falls back to the default, which is exactly what a
   * new preference wants.
   */
  analysisPanelOpen: boolean;

  /**
   * Whether the full-screen narration view is open.
   *
   * A view preference like the rest, so it persists. The view is a
   * shell-level overlay rather than a panel beside the reader: it is
   * for listening, not for reading.
   */
  narrationOverlayOpen: boolean;

  /**
   * Whether the export-formats panel is open.
   *
   * A view preference like the rest, so it persists. It is a panel of its
   * own because the formats it writes are files, and a reader wants to see
   * the document while they choose where it goes.
   */
  exportFormatsOpen: boolean;

  /**
   * Whether the reader has seen the welcome screen.
   *
   * The welcome appears once. It is not dismissed by a version bump, because a
   * reader who has read it once has read it; a screen that reappears on every
   * upgrade is a screen the reader learns to dismiss without reading.
   */
  hasSeenWelcome: boolean;

  /**
   * Whether the document properties panel is open.
   *
   * A view preference like `annotationsOpen`, so it persists. The panel is
   * about one document, so it sits beside the reading surface rather than in
   * the context panel.
   */
  propertiesOpen: boolean;

  /**
   * Whether the full search panel is open.
   *
   * The toolbar's search box finds text in this document. This is the panel
   * beside the reader with the options, the saved searches, the history and the
   * index status, so it is a separate switch rather than a mode of the same
   * control.
   */
  searchPanelOpen: boolean;

  /**
   * Whether the narration export panel is open.
   *
   * The panel is about the document's narration rather than the document
   * itself, so it is its own switch rather than a mode of the system panel.
   */
  exportPanelOpen: boolean;

  /**
   * Whether bionic reading is on (feature 142).
   *
   * A view preference, so it persists: a reader who reads bionically does not
   * want to turn it on for every book.
   */
  bionicReading: boolean;

  /**
   * How strongly word beginnings are bolded, in `[0, 1]` (feature 143).
   */
  bionicIntensity: number;

  /**
   * Whether focus mode is on (feature 144).
   */
  focusMode: boolean;

  /**
   * The speed the speed reader runs at (feature 139).
   *
   * A plain number rather than the branded `WordsPerMinute`: persisted state
   * is untyped at runtime, so it is normalised on the way in here and branded
   * on the way out with `wordsPerMinute(...)`.
   */
  rsvpWpm: number;

  /**
   * How many words the speed reader shows at once: 1, 2 or 3 (feature 140).
   */
  rsvpChunkSize: number;

  /**
   * The reader's own reading speed, from calibration (feature 137).
   *
   * The reading-time estimate is computed against this, so the estimate says
   * "at 312 wpm" rather than assuming an average stranger's 250.
   */
  readingSpeedWpm: number;

  /**
   * Whether the status bar is shown (feature 151).
   *
   * A view preference, so it persists: a reader who reads with the bar open
   * does not want to dismiss it for every book.
   */
  statusBarOpen: boolean;

  /**
   * Whether the clock is in the status bar (feature 152).
   *
   * Its own key rather than riding on `statusBarOpen`, because the two answer
   * different questions: the bar is the *where am I* readout and the clock is
   * one of the things it says.
   */
  clockInStatusBar: boolean;

  /**
   * Whether the battery is in the status bar (feature 153).
   *
   * Its own key for the same reason as the clock. A browser that cannot
   * report a battery shows no row either way; this says whether to ask.
   */
  batteryInStatusBar: boolean;

  /**
   * Whether the header stays put (feature 150).
   *
   * The reader's reading toolbar is outside the scroll area, so it does not
   * scroll away today; this is the reader's promise that it will not.
   */
  headerFrozen: boolean;

  /**
   * The window's chrome mode (features 157, 158).
   *
   * A closed set rather than two booleans: "compact" and "zen" are different
   * amounts of the same thing, and a pair of booleans would let the app be in
   * a state where the chrome is hidden *and* the page is squeezed.
   */
  chromeMode: WindowChromeMode;

  /**
   * Whether a pinch changes the zoom (feature 159).
   *
   * A reading preference: a reader whose book is at 130% does not want a
   * stray pinch to move it.
   */
  zoomLocked: boolean;
  setStatusBarOpen: (open: boolean) => void;
  setClockInStatusBar: (on: boolean) => void;
  setBatteryInStatusBar: (on: boolean) => void;
  setHeaderFrozen: (frozen: boolean) => void;
  setChromeMode: (mode: WindowChromeMode) => void;
  setZoomLocked: (locked: boolean) => void;
  setDensity: (density: Density) => void;
  setSidebarWidth: (width: number) => void;
  setContextPanelOpen: (open: boolean) => void;
  setReducedMotion: (reduced: boolean) => void;
  setReadingFontSize: (size: number) => void;
  setThumbnailsOpen: (open: boolean) => void;
  toggleThumbnails: () => void;
  setThumbnailWidth: (width: number) => void;
  setPageTint: (tint: PageTint | 'auto') => void;
  setAnnotationsOpen: (open: boolean) => void;
  setBookmarksOpen: (open: boolean) => void;
  setMinimapOpen: (open: boolean) => void;
  setNotesOpen: (open: boolean) => void;
  setStudyPanelOpen: (open: boolean) => void;
  setAccessibilityPanelOpen: (open: boolean) => void;
  setSystemPanelOpen: (open: boolean) => void;
  setAnalysisPanelOpen: (open: boolean) => void;
  setNarrationOverlayOpen: (open: boolean) => void;
  setExportFormatsOpen: (open: boolean) => void;
  setHasSeenWelcome: (seen: boolean) => void;
  setPropertiesOpen: (open: boolean) => void;
  setSearchPanelOpen: (open: boolean) => void;
  setExportPanelOpen: (open: boolean) => void;
  setBionicReading: (enabled: boolean) => void;
  setBionicIntensity: (intensity: number) => void;
  setFocusMode: (enabled: boolean) => void;
  setRsvpWpm: (wpm: number) => void;
  setRsvpChunkSize: (size: number) => void;
  setReadingSpeed: (wpm: number) => void;
}

export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 480;
export const FONT_SIZE_MIN = 8;
export const FONT_SIZE_MAX = 72;
/** Kept here rather than imported from lib/thumbnails so the store has no UI deps. */
export const THUMBNAIL_WIDTH_MIN = 96;
export const THUMBNAIL_WIDTH_MAX = 320;

export const usePrefs = create<PrefsState>()(
  persist(
    (set, get) => ({
      transition: defaultTransition(),
      typography: defaultTypography(),
      pointerTool: 'select',
      renderQuality: 'balanced',
      memoryMode: 'off',
      typographyPanelOpen: false,
      windowMode: 'normal',

      setTransition: (transition) =>
        set({
          transition: {
            ...transition,
            durationMs: clampTransitionDuration(transition.durationMs),
          },
        }),
      // Clamped on the way in: persisted state is not type-checked, and a
      // line height of 99 would otherwise reach the stylesheet.
      setTypography: (typography) => set({ typography: clampTypography(typography) }),
      setPointerTool: (pointerTool) => set({ pointerTool }),
      setRenderQuality: (renderQuality) => set({ renderQuality }),
      setMemoryMode: (memoryMode) => set({ memoryMode }),
      setTypographyPanelOpen: (typographyPanelOpen) => set({ typographyPanelOpen }),
      setWindowMode: (windowMode) => set({ windowMode }),
      density: 'comfortable',
      sidebarWidth: 280,
      contextPanelOpen: false,
      reducedMotion: false,
      readingFontSize: 18,
      thumbnailsOpen: true,
      thumbnailWidth: 184,
      pageTint: 'auto',
      annotationsOpen: false,
      bookmarksOpen: false,
      minimapOpen: true,
      notesOpen: false,
      studyPanelOpen: false,
      accessibilityPanelOpen: false,
      systemPanelOpen: false,
      analysisPanelOpen: false,
      narrationOverlayOpen: false,
      exportFormatsOpen: false,
      hasSeenWelcome: false,
      propertiesOpen: false,
      searchPanelOpen: false,
      exportPanelOpen: false,
      bionicReading: false,
      bionicIntensity: 1,
      focusMode: false,
      rsvpWpm: 300,
      rsvpChunkSize: 1,
      readingSpeedWpm: 250,
      statusBarOpen: true,
      clockInStatusBar: false,
      batteryInStatusBar: false,
      headerFrozen: true,
      chromeMode: 'normal',
      zoomLocked: false,

      setStatusBarOpen: (statusBarOpen) => set({ statusBarOpen }),
      setClockInStatusBar: (clockInStatusBar) => set({ clockInStatusBar }),
      setBatteryInStatusBar: (batteryInStatusBar) => set({ batteryInStatusBar }),
      setHeaderFrozen: (headerFrozen) => set({ headerFrozen }),
      setChromeMode: (chromeMode) => set({ chromeMode }),
      setZoomLocked: (zoomLocked) => set({ zoomLocked }),
      setDensity: (density) => set({ density }),
      setSidebarWidth: (width) =>
        set({ sidebarWidth: Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, width)) }),
      setContextPanelOpen: (contextPanelOpen) => set({ contextPanelOpen }),
      setReducedMotion: (reducedMotion) => set({ reducedMotion }),
      setReadingFontSize: (size) =>
        set({ readingFontSize: Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, size)) }),
      setThumbnailsOpen: (thumbnailsOpen) => set({ thumbnailsOpen }),
      toggleThumbnails: () => set({ thumbnailsOpen: !get().thumbnailsOpen }),
      setThumbnailWidth: (thumbnailWidth) =>
        set({
          thumbnailWidth: Math.min(
            THUMBNAIL_WIDTH_MAX,
            Math.max(THUMBNAIL_WIDTH_MIN, thumbnailWidth),
          ),
        }),

      // Normalised on the way in: persisted state is not type-checked, and an
      // unknown value must not reach `TINT_CLASS[tint]` and render undefined.
      setPageTint: (pageTint) => set({ pageTint: normalizeTint(pageTint) }),

      setAnnotationsOpen: (annotationsOpen) => set({ annotationsOpen }),
      setBookmarksOpen: (bookmarksOpen) => set({ bookmarksOpen }),
      setMinimapOpen: (minimapOpen) => set({ minimapOpen }),
      setNotesOpen: (notesOpen) => set({ notesOpen }),
      setStudyPanelOpen: (studyPanelOpen) => set({ studyPanelOpen }),
      setAccessibilityPanelOpen: (accessibilityPanelOpen) => set({ accessibilityPanelOpen }),
      setSystemPanelOpen: (systemPanelOpen) => set({ systemPanelOpen }),
      setAnalysisPanelOpen: (analysisPanelOpen) => set({ analysisPanelOpen }),
      setNarrationOverlayOpen: (narrationOverlayOpen) => set({ narrationOverlayOpen }),
      setExportFormatsOpen: (exportFormatsOpen) => set({ exportFormatsOpen }),
      setHasSeenWelcome: (hasSeenWelcome) => set({ hasSeenWelcome }),
      setPropertiesOpen: (propertiesOpen) => set({ propertiesOpen }),
      setSearchPanelOpen: (searchPanelOpen) => set({ searchPanelOpen }),
      setExportPanelOpen: (exportPanelOpen) => set({ exportPanelOpen }),

      setBionicReading: (bionicReading) => set({ bionicReading }),
      // Clamped on the way in, because persisted state is not type-checked and
      // an intensity of 4 would otherwise reach the renderer.
      setBionicIntensity: (bionicIntensity) =>
        set({ bionicIntensity: Math.min(1, Math.max(0, bionicIntensity)) }),
      setFocusMode: (focusMode) => set({ focusMode }),
      setRsvpWpm: (rsvpWpm) => set({ rsvpWpm: Math.min(1200, Math.max(60, Math.round(rsvpWpm))) }),
      setRsvpChunkSize: (rsvpChunkSize) =>
        set({ rsvpChunkSize: Math.min(3, Math.max(1, Math.round(rsvpChunkSize))) }),
      setReadingSpeed: (readingSpeedWpm) =>
        set({ readingSpeedWpm: Math.min(1200, Math.max(60, Math.round(readingSpeedWpm))) }),
    }),
    {
      name: 'papyrus.prefs',
      version: 1,
    },
  ),
);

/**
 * Mirrors the store onto `<html>` as `data-density` so the density-dependent
 * utilities resolve without prop drilling.
 *
 * `data-theme` is written by the appearance store, which owns the theme name:
 * the reader can build a theme now, so the theme is a string and there is
 * exactly one place that puts it on the document. Two writers of the same
 * attribute is how a theme ends up stuck on the last one picked.
 */
export function applyThemeToDocument(density: Density): void {
  const root = document.documentElement;
  root.dataset.density = density;
}

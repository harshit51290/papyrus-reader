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

/** The sub-pages of the settings page, one concern each. */
export type SettingsSection = 'home' | 'reading' | 'panels' | 'statistics' | 'system';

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
   * Whether the full-screen settings page is open.
   *
   * Transient, unlike the panel switches above: a page is a place the
   * reader visits, not a view they keep open, so reopening the app must
   * land back in the library, not inside settings.
   */
  settingsPageOpen: boolean;

  /** Which settings sub-page is showing. Transient, like its switch. */
  settingsSection: SettingsSection;

  /**
   * Whether the document-analysis panel is open.
   *
   * A view preference like annotationsOpen, so it persists. No version
   * bump: an absent key falls back to the default, which is exactly what a
   * new preference wants.
   */
  /** Whether the desktop library sidebar is expanded. */
  sidebarOpen: boolean;

  /** Whether the bottom audio narration dock is visible. */
  audioDockOpen: boolean;

  /** Whether the reading modes strip below the scrubber is visible. */
  readingModesOpen: boolean;

  /** Whether the document outline panel is open (when the document has an outline). */
  outlineOpen: boolean;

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
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  setAudioDockOpen: (open: boolean) => void;
  setReadingModesOpen: (open: boolean) => void;
  setOutlineOpen: (open: boolean) => void;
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
  setSettingsPageOpen: (open: boolean) => void;
  setSettingsSection: (section: SettingsSection) => void;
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

const clampNum = (value: number, min: number, max: number, fallback: number, round = false) => {
  if (!Number.isFinite(value)) return fallback;
  const v = round ? Math.round(value) : value;
  return Math.min(max, Math.max(min, v));
};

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
      setTypography: (typography) => set({ typography: clampTypography(typography) }),
      setPointerTool: (pointerTool) => set({ pointerTool }),
      setRenderQuality: (renderQuality) => set({ renderQuality }),
      setMemoryMode: (memoryMode) => set({ memoryMode }),
      setTypographyPanelOpen: (typographyPanelOpen) => set({ typographyPanelOpen }),
      setWindowMode: (windowMode) => set({ windowMode }),
      density: 'comfortable',
      sidebarWidth: 280,
      sidebarOpen: true,
      audioDockOpen: true,
      readingModesOpen: true,
      outlineOpen: true,
      contextPanelOpen: false,
      reducedMotion: false,
      readingFontSize: 18,
      thumbnailsOpen: false,
      thumbnailWidth: 164,
      pageTint: 'auto',
      annotationsOpen: false,
      bookmarksOpen: false,
      minimapOpen: true,
      notesOpen: false,
      studyPanelOpen: false,
      accessibilityPanelOpen: false,
      systemPanelOpen: false,
      settingsPageOpen: false,
      settingsSection: 'home',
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

      setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
      toggleSidebar: () => set({ sidebarOpen: !get().sidebarOpen }),
      setAudioDockOpen: (audioDockOpen) => set({ audioDockOpen }),
      setReadingModesOpen: (readingModesOpen) => set({ readingModesOpen }),
      setOutlineOpen: (outlineOpen) => set({ outlineOpen }),
      setStatusBarOpen: (statusBarOpen) => set({ statusBarOpen }),
      setClockInStatusBar: (clockInStatusBar) => set({ clockInStatusBar }),
      setBatteryInStatusBar: (batteryInStatusBar) => set({ batteryInStatusBar }),
      setHeaderFrozen: (headerFrozen) => set({ headerFrozen }),
      setChromeMode: (chromeMode) => set({ chromeMode }),
      setZoomLocked: (zoomLocked) => set({ zoomLocked }),
      setDensity: (density) => set({ density }),
      setSidebarWidth: (width) =>
        set({ sidebarWidth: clampNum(width, SIDEBAR_MIN, SIDEBAR_MAX, get().sidebarWidth) }),
      setContextPanelOpen: (contextPanelOpen) => set({ contextPanelOpen }),
      setReducedMotion: (reducedMotion) => set({ reducedMotion }),
      setReadingFontSize: (size) =>
        set({
          readingFontSize: clampNum(size, FONT_SIZE_MIN, FONT_SIZE_MAX, get().readingFontSize),
        }),
      setThumbnailsOpen: (thumbnailsOpen) => set({ thumbnailsOpen }),
      toggleThumbnails: () => set({ thumbnailsOpen: !get().thumbnailsOpen }),
      setThumbnailWidth: (thumbnailWidth) =>
        set({
          thumbnailWidth: clampNum(
            thumbnailWidth,
            THUMBNAIL_WIDTH_MIN,
            THUMBNAIL_WIDTH_MAX,
            get().thumbnailWidth,
          ),
        }),
      setPageTint: (pageTint) => set({ pageTint: normalizeTint(pageTint) }),
      setAnnotationsOpen: (annotationsOpen) => set({ annotationsOpen }),
      setBookmarksOpen: (bookmarksOpen) => set({ bookmarksOpen }),
      setMinimapOpen: (minimapOpen) => set({ minimapOpen }),
      setNotesOpen: (notesOpen) => set({ notesOpen }),
      setStudyPanelOpen: (studyPanelOpen) => set({ studyPanelOpen }),
      setAccessibilityPanelOpen: (accessibilityPanelOpen) => set({ accessibilityPanelOpen }),
      setSystemPanelOpen: (systemPanelOpen) => set({ systemPanelOpen }),
      setSettingsPageOpen: (settingsPageOpen) => set({ settingsPageOpen }),
      setSettingsSection: (settingsSection) => set({ settingsSection }),
      setAnalysisPanelOpen: (analysisPanelOpen) => set({ analysisPanelOpen }),
      setNarrationOverlayOpen: (narrationOverlayOpen) => set({ narrationOverlayOpen }),
      setExportFormatsOpen: (exportFormatsOpen) => set({ exportFormatsOpen }),
      setHasSeenWelcome: (hasSeenWelcome) => set({ hasSeenWelcome }),
      setPropertiesOpen: (propertiesOpen) => set({ propertiesOpen }),
      setSearchPanelOpen: (searchPanelOpen) => set({ searchPanelOpen }),
      setExportPanelOpen: (exportPanelOpen) => set({ exportPanelOpen }),
      setBionicReading: (bionicReading) => set({ bionicReading }),
      setBionicIntensity: (bionicIntensity) =>
        set({ bionicIntensity: clampNum(bionicIntensity, 0, 1, get().bionicIntensity) }),
      setFocusMode: (focusMode) => set({ focusMode }),
      setRsvpWpm: (rsvpWpm) => set({ rsvpWpm: clampNum(rsvpWpm, 60, 1200, get().rsvpWpm, true) }),
      setRsvpChunkSize: (rsvpChunkSize) =>
        set({ rsvpChunkSize: clampNum(rsvpChunkSize, 1, 3, get().rsvpChunkSize, true) }),
      setReadingSpeed: (readingSpeedWpm) =>
        set({ readingSpeedWpm: clampNum(readingSpeedWpm, 60, 1200, get().readingSpeedWpm, true) }),
    }),
    {
      name: 'papyrus.prefs',
      version: 1,
      partialize: (state) => {
        const rest: Partial<PrefsState> = { ...state };
        // Fullscreen narration overlay is transient; never reopen straight into it.
        delete rest.narrationOverlayOpen;
        // The settings page is transient for the same reason.
        delete rest.settingsPageOpen;
        delete rest.settingsSection;
        return rest;
      },
      merge: (persisted, current) => {
        if (!persisted || typeof persisted !== 'object') return current;
        const p = persisted as Partial<PrefsState>;
        return {
          ...current,
          ...p,
          narrationOverlayOpen: false,
          settingsPageOpen: false,
          settingsSection: 'home',
          sidebarWidth: clampNum(
            Number(p.sidebarWidth),
            SIDEBAR_MIN,
            SIDEBAR_MAX,
            current.sidebarWidth,
          ),
          thumbnailWidth: clampNum(
            Number(p.thumbnailWidth),
            THUMBNAIL_WIDTH_MIN,
            THUMBNAIL_WIDTH_MAX,
            current.thumbnailWidth,
          ),
          readingFontSize: clampNum(
            Number(p.readingFontSize),
            FONT_SIZE_MIN,
            FONT_SIZE_MAX,
            current.readingFontSize,
          ),
          bionicIntensity: clampNum(Number(p.bionicIntensity), 0, 1, current.bionicIntensity),
          rsvpWpm: clampNum(Number(p.rsvpWpm), 60, 1200, current.rsvpWpm, true),
          rsvpChunkSize: clampNum(Number(p.rsvpChunkSize), 1, 3, current.rsvpChunkSize, true),
          readingSpeedWpm: clampNum(
            Number(p.readingSpeedWpm),
            60,
            1200,
            current.readingSpeedWpm,
            true,
          ),
          pageTint: p.pageTint !== undefined ? normalizeTint(p.pageTint) : current.pageTint,
          typography: p.typography ? clampTypography(p.typography) : current.typography,
          transition: p.transition
            ? {
                ...current.transition,
                ...p.transition,
                durationMs: clampTransitionDuration(p.transition.durationMs),
              }
            : current.transition,
        };
      },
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

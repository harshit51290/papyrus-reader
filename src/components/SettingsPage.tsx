import { useEffect, type ReactNode } from 'react';
import {
  ArrowLeft,
  BarChart3,
  BookOpen,
  ChevronRight,
  Minus,
  PanelBottom,
  PanelLeft,
  Plus,
  Settings2,
  X,
} from 'lucide-react';
import { usePrefs, FONT_SIZE_MAX, FONT_SIZE_MIN, type SettingsSection } from '@/store/prefs';
import { useLibrary } from '@/store/library';
import { PAGE_TINT_LABELS, type PageTint } from '@/lib/pageTint';
import { Statistics } from '@/components/LibraryPanel';
import { SystemPanel } from '@/components/SystemPanel';

/**
 * The settings page: one list of places, each place one concern.
 *
 * On a phone everything used to live on the library page itself — the
 * reading numbers, the panel switches and the diagnostics all stacked into
 * a single scroll. This page splits that pile up the way a phone settings
 * screen does. The home list names the places; each place holds only its
 * own switches or numbers; the back arrow always returns one step.
 *
 * Every switch here writes the same preference the toolbar control writes.
 * There is no second setting to keep in step: turn thumbnails off here and
 * the rail closes, exactly as the toolbar button would close it.
 */

/** The title each sub-page carries in the header bar. */
const SECTION_TITLES: Record<SettingsSection, string> = {
  home: 'Settings',
  reading: 'Reading',
  panels: 'Panels and bars',
  statistics: 'Statistics',
  system: 'System and diagnostics',
};

/** One switch row: a plain-words label, a short say-what-it-does line, a switch. */
function ToggleRow({
  title,
  description,
  checked,
  disabled = false,
  onChange,
}: {
  title: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div
      className={[
        'flex min-h-11 items-center justify-between gap-3 px-4 py-2.5',
        disabled ? 'opacity-45' : '',
      ].join(' ')}
    >
      <div className="min-w-0">
        <p className="text-sm text-foreground">{title}</p>
        {description && <p className="text-xs text-muted-foreground">{description}</p>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={title}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={[
          'relative h-6 w-11 shrink-0 rounded-full transition-colors',
          checked ? 'bg-accent' : 'bg-muted',
          disabled ? 'cursor-not-allowed' : 'cursor-pointer',
        ].join(' ')}
      >
        <span
          aria-hidden
          className={[
            'absolute top-0.5 h-5 w-5 rounded-full bg-surface shadow-sm transition-transform',
            checked ? 'translate-x-[22px]' : 'translate-x-0.5',
          ].join(' ')}
        />
      </button>
    </div>
  );
}

/** A divided group of rows under a small heading. */
function Group({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <section className="mt-5 first:mt-0">
      <h3 className="px-4 pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {heading}
      </h3>
      <div className="divide-y divide-border/60 border-y border-border bg-surface/60">
        {children}
      </div>
    </section>
  );
}

/** One row on the home list: icon, name, one plain line about what is inside. */
function SectionRow({
  icon,
  title,
  subtitle,
  onOpen,
}: {
  icon: ReactNode;
  title: string;
  subtitle: string;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-h-11 w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-muted/60"
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-accent/15 text-accent">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm text-foreground">{title}</span>
        <span className="block text-xs text-muted-foreground">{subtitle}</span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
    </button>
  );
}

/** Reading comfort: how words are shown and how the page is coloured. */
function ReadingSettings() {
  const bionicReading = usePrefs((s) => s.bionicReading);
  const setBionicReading = usePrefs((s) => s.setBionicReading);
  const focusMode = usePrefs((s) => s.focusMode);
  const setFocusMode = usePrefs((s) => s.setFocusMode);
  const zoomLocked = usePrefs((s) => s.zoomLocked);
  const setZoomLocked = usePrefs((s) => s.setZoomLocked);
  const headerFrozen = usePrefs((s) => s.headerFrozen);
  const setHeaderFrozen = usePrefs((s) => s.setHeaderFrozen);
  const reducedMotion = usePrefs((s) => s.reducedMotion);
  const setReducedMotion = usePrefs((s) => s.setReducedMotion);
  const pageTint = usePrefs((s) => s.pageTint);
  const setPageTint = usePrefs((s) => s.setPageTint);
  const readingFontSize = usePrefs((s) => s.readingFontSize);
  const setReadingFontSize = usePrefs((s) => s.setReadingFontSize);

  return (
    <>
      <Group heading="Comfort">
        <ToggleRow
          title="Bold word beginnings"
          description="Makes the start of every word stand out while you read."
          checked={bionicReading}
          onChange={setBionicReading}
        />
        <ToggleRow
          title="Focus mode"
          description="Keeps only the words near where you are reading in view."
          checked={focusMode}
          onChange={setFocusMode}
        />
        <ToggleRow
          title="Reduce movement"
          description="Pages change without sliding or fading."
          checked={reducedMotion}
          onChange={setReducedMotion}
        />
      </Group>

      <Group heading="Page colour">
        <div className="flex min-h-11 items-center justify-between gap-3 px-4 py-2.5">
          <div className="min-w-0">
            <p className="text-sm text-foreground">Page colour</p>
            <p className="text-xs text-muted-foreground">
              How white pages sit inside the theme you picked.
            </p>
          </div>
          <label className="sr-only" htmlFor="settings-page-tint">
            Page colour
          </label>
          <select
            id="settings-page-tint"
            value={pageTint}
            onChange={(e) => setPageTint(e.target.value as PageTint | 'auto')}
            className="min-h-11 shrink-0 rounded-md border border-border bg-background px-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          >
            <option value="auto">Same as theme</option>
            <option value="none">{PAGE_TINT_LABELS.none}</option>
            <option value="invert">{PAGE_TINT_LABELS.invert}</option>
            <option value="sepia">{PAGE_TINT_LABELS.sepia}</option>
          </select>
        </div>
      </Group>

      <Group heading="Text">
        <div className="flex min-h-11 items-center justify-between gap-3 px-4 py-2.5">
          <div className="min-w-0">
            <p className="text-sm text-foreground">Reading text size</p>
            <p className="text-xs text-muted-foreground">For text taken from the page itself.</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              aria-label="Smaller text"
              disabled={readingFontSize <= FONT_SIZE_MIN}
              onClick={() => setReadingFontSize(readingFontSize - 1)}
              className="flex h-11 w-11 items-center justify-center rounded-md border border-border text-foreground disabled:opacity-40"
            >
              <Minus className="h-4 w-4" aria-hidden />
            </button>
            <span className="w-8 text-center text-sm tabular-nums text-foreground">
              {readingFontSize}
            </span>
            <button
              type="button"
              aria-label="Larger text"
              disabled={readingFontSize >= FONT_SIZE_MAX}
              onClick={() => setReadingFontSize(readingFontSize + 1)}
              className="flex h-11 w-11 items-center justify-center rounded-md border border-border text-foreground disabled:opacity-40"
            >
              <Plus className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </div>
      </Group>

      <Group heading="While reading">
        <ToggleRow
          title="Keep the header in place"
          description="The reading bar stays on screen while pages scroll."
          checked={headerFrozen}
          onChange={setHeaderFrozen}
        />
        <ToggleRow
          title="Lock the zoom"
          description="A stray pinch will not change how big the page is."
          checked={zoomLocked}
          onChange={setZoomLocked}
        />
      </Group>
    </>
  );
}

/** Which rails, bars and panels the reader keeps around the page. */
function PanelSettings() {
  const thumbnailsOpen = usePrefs((s) => s.thumbnailsOpen);
  const setThumbnailsOpen = usePrefs((s) => s.setThumbnailsOpen);
  const minimapOpen = usePrefs((s) => s.minimapOpen);
  const setMinimapOpen = usePrefs((s) => s.setMinimapOpen);
  const statusBarOpen = usePrefs((s) => s.statusBarOpen);
  const setStatusBarOpen = usePrefs((s) => s.setStatusBarOpen);
  const clockInStatusBar = usePrefs((s) => s.clockInStatusBar);
  const setClockInStatusBar = usePrefs((s) => s.setClockInStatusBar);
  const batteryInStatusBar = usePrefs((s) => s.batteryInStatusBar);
  const setBatteryInStatusBar = usePrefs((s) => s.setBatteryInStatusBar);
  const audioDockOpen = usePrefs((s) => s.audioDockOpen);
  const setAudioDockOpen = usePrefs((s) => s.setAudioDockOpen);
  const readingModesOpen = usePrefs((s) => s.readingModesOpen);
  const setReadingModesOpen = usePrefs((s) => s.setReadingModesOpen);
  const outlineOpen = usePrefs((s) => s.outlineOpen);
  const setOutlineOpen = usePrefs((s) => s.setOutlineOpen);
  const studyPanelOpen = usePrefs((s) => s.studyPanelOpen);
  const setStudyPanelOpen = usePrefs((s) => s.setStudyPanelOpen);
  const accessibilityPanelOpen = usePrefs((s) => s.accessibilityPanelOpen);
  const setAccessibilityPanelOpen = usePrefs((s) => s.setAccessibilityPanelOpen);

  return (
    <>
      <Group heading="Around the page">
        <ToggleRow
          title="Page thumbnails"
          description="A strip of small page pictures down the side."
          checked={thumbnailsOpen}
          onChange={setThumbnailsOpen}
        />
        <ToggleRow
          title="Minimap"
          description="A small strip that shows where you are in the book."
          checked={minimapOpen}
          onChange={setMinimapOpen}
        />
        <ToggleRow
          title="Contents list"
          description="The book's own chapter list, when it has one."
          checked={outlineOpen}
          onChange={setOutlineOpen}
        />
      </Group>

      <Group heading="Status bar">
        <ToggleRow
          title="Status bar"
          description="The thin bar that says where you are in the book."
          checked={statusBarOpen}
          onChange={setStatusBarOpen}
        />
        <ToggleRow
          title="Clock in the status bar"
          checked={clockInStatusBar}
          disabled={!statusBarOpen}
          onChange={setClockInStatusBar}
        />
        <ToggleRow
          title="Battery in the status bar"
          checked={batteryInStatusBar}
          disabled={!statusBarOpen}
          onChange={setBatteryInStatusBar}
        />
      </Group>

      <Group heading="Listening and modes">
        <ToggleRow
          title="Listening controls"
          description="The play bar that stays at the bottom of the screen."
          checked={audioDockOpen}
          onChange={setAudioDockOpen}
        />
        <ToggleRow
          title="Reading mode buttons"
          description="The row of speed-reading and listening choices."
          checked={readingModesOpen}
          onChange={setReadingModesOpen}
        />
      </Group>

      <Group heading="Panels">
        <ToggleRow
          title="Study dashboard"
          description="Goals, streaks and what you read today."
          checked={studyPanelOpen}
          onChange={setStudyPanelOpen}
        />
        <ToggleRow
          title="Accessibility panel"
          description="Focus ruler, health checks and reading aids."
          checked={accessibilityPanelOpen}
          onChange={setAccessibilityPanelOpen}
        />
      </Group>
    </>
  );
}

/** The reader's own numbers, on a page of their own. */
function StatisticsSettings() {
  const extendedStats = useLibrary((s) => s.extendedStats);
  const goals = useLibrary((s) => s.goals);
  const loadStats = useLibrary((s) => s.loadStats);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  return <Statistics goals={goals} extendedStats={extendedStats} bare />;
}

export function SettingsPage() {
  const section = usePrefs((s) => s.settingsSection);
  const setSection = usePrefs((s) => s.setSettingsSection);
  const setPageOpen = usePrefs((s) => s.setSettingsPageOpen);

  const close = () => {
    setSection('home');
    setPageOpen(false);
  };
  const back = () => {
    if (section === 'home') {
      close();
    } else {
      setSection('home');
    }
  };

  return (
    <div className="flex h-full flex-col bg-background" aria-label="Settings">
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-border px-2">
        {section === 'home' ? (
          <span className="w-11 shrink-0" aria-hidden />
        ) : (
          <button
            type="button"
            onClick={back}
            aria-label="Back to settings"
            className="flex h-11 w-11 items-center justify-center rounded-md text-foreground hover:bg-muted"
          >
            <ArrowLeft className="h-5 w-5" aria-hidden />
          </button>
        )}
        <h2 className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight text-foreground">
          {SECTION_TITLES[section]}
        </h2>
        <button
          type="button"
          onClick={close}
          aria-label="Close settings"
          className="flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-5 w-5" aria-hidden />
        </button>
      </header>

      <div className="scrollbar-slim min-h-0 flex-1 overflow-y-auto">
        {section === 'home' && (
          <nav aria-label="Settings places" className="divide-y divide-border/60">
            <SectionRow
              icon={<BookOpen className="h-5 w-5" aria-hidden />}
              title="Reading"
              subtitle="Word beginnings, page colour and text size"
              onOpen={() => setSection('reading')}
            />
            <SectionRow
              icon={<PanelLeft className="h-5 w-5" aria-hidden />}
              title="Panels and bars"
              subtitle="Thumbnails, minimap, status bar and panels"
              onOpen={() => setSection('panels')}
            />
            <SectionRow
              icon={<BarChart3 className="h-5 w-5" aria-hidden />}
              title="Statistics"
              subtitle="Books, pages, minutes and your streak"
              onOpen={() => setSection('statistics')}
            />
            <SectionRow
              icon={<Settings2 className="h-5 w-5" aria-hidden />}
              title="System and diagnostics"
              subtitle="Storage, backups, updates and reports"
              onOpen={() => setSection('system')}
            />
          </nav>
        )}

        {section === 'reading' && (
          <div className="pb-6">
            <ReadingSettings />
          </div>
        )}
        {section === 'panels' && (
          <div className="pb-6">
            <PanelSettings />
          </div>
        )}
        {section === 'statistics' && <StatisticsSettings />}
        {section === 'system' && (
          <div className="p-4">
            <SystemPanel />
          </div>
        )}

        {section === 'home' && (
          <p className="flex items-center gap-2 px-4 py-4 text-xs text-muted-foreground">
            <PanelBottom className="h-4 w-4 shrink-0" aria-hidden />
            Changes apply straight away and are remembered on every book.
          </p>
        )}
      </div>
    </div>
  );
}

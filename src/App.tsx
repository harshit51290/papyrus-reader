import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Toaster, toast } from 'react-hot-toast';
import { readFile } from '@tauri-apps/plugin-fs';
import { Menu, PanelLeftOpen, X } from 'lucide-react';
import { Sidebar } from '@/components/Sidebar';
import { LibraryPanel } from '@/components/LibraryPanel';
import { ReaderSurface } from '@/components/ReaderSurface';
import { ContextPanel } from '@/components/ContextPanel';
import { CommandPalette } from '@/components/CommandPalette';
import { AudioDock } from '@/components/AudioDock';
import { RsvpOverlay } from '@/components/RsvpOverlay';
import { WelcomeScreen } from '@/components/WelcomeScreen';
import { ChromeReveal } from '@/components/StatusBar';
import { RecentFiles } from '@/components/RecentFiles';
import { UpdateDialog } from '@/components/UpdateDialog';

// Heavy panels load on first open, not at startup: the shell and the
// reader stay lean, and a panel's code costs nothing until asked for.
const NotesPanel = lazy(() =>
  import('@/components/NotesPanel').then((m) => ({ default: m.NotesPanel })),
);
const AccessibilityPanel = lazy(() =>
  import('@/components/AccessibilityPanel').then((m) => ({ default: m.AccessibilityPanel })),
);
const SystemPanel = lazy(() =>
  import('@/components/SystemPanel').then((m) => ({ default: m.SystemPanel })),
);
const SettingsPage = lazy(() =>
  import('@/components/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);
const ExportPanel = lazy(() =>
  import('@/components/ExportPanel').then((m) => ({ default: m.ExportPanel })),
);
const AnalysisPanel = lazy(() =>
  import('@/components/AnalysisPanel').then((m) => ({ default: m.AnalysisPanel })),
);
const ExportFormatsPanel = lazy(() =>
  import('@/components/ExportFormatsPanel').then((m) => ({ default: m.ExportFormatsPanel })),
);
import { useLayoutMode } from '@/lib/mobileLayout';
import { useAutoUpdate } from '@/lib/autoUpdate';
import { looksLikePdf } from '@/lib/pdf';
import { makeBrowserDocument } from '@/lib/browserDoc';
import { usePrefs, applyThemeToDocument } from '@/store/prefs';
import { useReader } from '@/store/reader';
import { usePalette } from '@/store/palette';
import { startNightModeSchedule, stopNightModeSchedule } from '@/store/appearance';
import { wordsPerMinute } from '@/lib/reading';
import {
  clearRecentFiles,
  forgetRecentFile,
  getDocument,
  importDocument,
  listRecentFiles,
  readPdfOutline,
  recordRecentOpen,
  type RecentFile,
} from '@/lib/api';
import { RECENT_LIMIT } from '@/lib/readerWindow';
import { pendingOpen } from '@/lib/systemApi';

export default function App() {
  const density = usePrefs((s) => s.density);
  const sidebarOpen = usePrefs((s) => s.sidebarOpen);
  const setSidebarOpen = usePrefs((s) => s.setSidebarOpen);
  const contextPanelOpen = usePrefs((s) => s.contextPanelOpen);
  const setContextPanelOpen = usePrefs((s) => s.setContextPanelOpen);
  const notesOpen = usePrefs((s) => s.notesOpen);
  const setNotesOpen = usePrefs((s) => s.setNotesOpen);
  const accessibilityPanelOpen = usePrefs((s) => s.accessibilityPanelOpen);
  const setAccessibilityPanelOpen = usePrefs((s) => s.setAccessibilityPanelOpen);
  const systemPanelOpen = usePrefs((s) => s.systemPanelOpen);
  const setSystemPanelOpen = usePrefs((s) => s.setSystemPanelOpen);
  const settingsPageOpen = usePrefs((s) => s.settingsPageOpen);
  const setSettingsPageOpen = usePrefs((s) => s.setSettingsPageOpen);
  const setSettingsSection = usePrefs((s) => s.setSettingsSection);
  const hasSeenWelcome = usePrefs((s) => s.hasSeenWelcome);
  const setHasSeenWelcome = usePrefs((s) => s.setHasSeenWelcome);
  const exportPanelOpen = usePrefs((s) => s.exportPanelOpen);
  const setExportPanelOpen = usePrefs((s) => s.setExportPanelOpen);
  const chromeMode = usePrefs((s) => s.chromeMode);
  const analysisPanelOpen = usePrefs((s) => s.analysisPanelOpen);
  const setAnalysisPanelOpen = usePrefs((s) => s.setAnalysisPanelOpen);
  const exportFormatsOpen = usePrefs((s) => s.exportFormatsOpen);
  const setExportFormatsOpen = usePrefs((s) => s.setExportFormatsOpen);
  const rsvpWpm = usePrefs((s) => s.rsvpWpm);
  const rsvpChunkSize = usePrefs((s) => s.rsvpChunkSize);
  const setRsvpWpm = usePrefs((s) => s.setRsvpWpm);
  const setRsvpChunkSize = usePrefs((s) => s.setRsvpChunkSize);

  const rsvpOpen = useReader((s) => s.rsvpOpen);
  const rsvpWords = useReader((s) => s.rsvpWords);
  const openDocument = useReader((s) => s.document);
  const page = useReader((s) => s.page);

  const layout = useLayoutMode();
  const compact = layout === 'compact';
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [recentFiles, setRecentFiles] = useState<RecentFile[]>([]);
  const [recentDismissed, setRecentDismissed] = useState(false);
  const [windowDragging, setWindowDragging] = useState(false);

  const updateCheck = useAutoUpdate();

  useEffect(() => {
    applyThemeToDocument(density);
  }, [density]);

  useEffect(() => {
    startNightModeSchedule();
    return stopNightModeSchedule;
  }, []);

  const refreshRecent = useCallback(async () => {
    try {
      setRecentFiles(await listRecentFiles(RECENT_LIMIT));
    } catch {
      setRecentFiles([]);
    }
  }, []);

  useEffect(() => {
    if (openDocument) return;
    void refreshRecent();
  }, [openDocument, refreshRecent]);

  const openDroppedFile = useCallback(async (file: File) => {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!looksLikePdf(bytes)) {
        toast.error('That file does not appear to be a valid PDF.');
        return;
      }
      useReader.getState().open(makeBrowserDocument(file, 'dropped'), bytes, []);
      setMobileSidebarOpen(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const handleOpenRecent = useCallback(
    async (file: RecentFile) => {
      try {
        const result = await importDocument(file.path);
        const doc = await getDocument(result.id);
        const bytes = await readFile(doc.path);
        const outline = await readPdfOutline(doc.path).catch(() => []);
        useReader.getState().open(doc, bytes, outline);
        await recordRecentOpen(doc.path, doc.title);
        await refreshRecent();
      } catch (e) {
        toast.error(e instanceof Error ? e.message : String(e));
      }
    },
    [refreshRecent],
  );

  // Command-line PDF launch (feature 976).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const path = await pendingOpen().catch(() => null);
      if (!path || cancelled) return;
      try {
        const result = await importDocument(path);
        const doc = await getDocument(result.id);
        const bytes = await readFile(doc.path);
        const outline = await readPdfOutline(doc.path).catch(() => []);
        if (cancelled) return;
        useReader.getState().open(doc, bytes, outline);
      } catch (e) {
        if (!cancelled) toast.error(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Unified Escape layer for shell-level drawers/panels so bare Escape closes
  // the topmost panel instead of unexpectedly closing the open PDF.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (
        usePalette.getState().open ||
        useReader.getState().rsvpOpen ||
        !hasSeenWelcome ||
        document.querySelector('[aria-modal="true"]') !== null
      ) {
        return;
      }
      if (settingsPageOpen) {
        event.preventDefault();
        event.stopPropagation();
        setSettingsSection('home');
        setSettingsPageOpen(false);
        return;
      }
      if (compact && mobileSidebarOpen) {
        event.preventDefault();
        event.stopPropagation();
        setMobileSidebarOpen(false);
        return;
      }
      if (notesOpen) {
        event.preventDefault();
        event.stopPropagation();
        setNotesOpen(false);
      } else if (analysisPanelOpen) {
        event.preventDefault();
        event.stopPropagation();
        setAnalysisPanelOpen(false);
      } else if (exportFormatsOpen) {
        event.preventDefault();
        event.stopPropagation();
        setExportFormatsOpen(false);
      } else if (exportPanelOpen) {
        event.preventDefault();
        event.stopPropagation();
        setExportPanelOpen(false);
      } else if (contextPanelOpen) {
        event.preventDefault();
        event.stopPropagation();
        setContextPanelOpen(false);
      } else if (accessibilityPanelOpen) {
        event.preventDefault();
        event.stopPropagation();
        setAccessibilityPanelOpen(false);
      } else if (systemPanelOpen) {
        event.preventDefault();
        event.stopPropagation();
        setSystemPanelOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    compact,
    mobileSidebarOpen,
    settingsPageOpen,
    setSettingsPageOpen,
    setSettingsSection,
    hasSeenWelcome,
    notesOpen,
    analysisPanelOpen,
    exportFormatsOpen,
    exportPanelOpen,
    contextPanelOpen,
    accessibilityPanelOpen,
    systemPanelOpen,
    setNotesOpen,
    setAnalysisPanelOpen,
    setExportFormatsOpen,
    setExportPanelOpen,
    setContextPanelOpen,
    setAccessibilityPanelOpen,
    setSystemPanelOpen,
  ]);

  const showDesktopSidebar = !compact && sidebarOpen;

  return (
    <div
      className={`app-shell layout-${layout} relative flex h-screen flex-col overflow-hidden bg-background text-foreground${
        compact ? ' app-compact' : ''
      }${!compact && !sidebarOpen ? ' desktop-sidebar-collapsed' : ''}${
        compact && mobileSidebarOpen ? ' sidebar-open' : ''
      }`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setWindowDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setWindowDragging(false);
      }}
      onDrop={(e) => {
        const file = e.dataTransfer.files?.[0];
        if (!file) return;
        e.preventDefault();
        setWindowDragging(false);
        void openDroppedFile(file);
      }}
    >
      <ChromeReveal mode={chromeMode} />

      {windowDragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-background/70 backdrop-blur-sm">
          <div className="rounded-xl border-2 border-dashed border-accent bg-surface px-8 py-6 text-center shadow-xl">
            <p className="text-base font-medium text-foreground">Drop a PDF to open it</p>
          </div>
        </div>
      )}

      {compact && (
        <>
          <button
            type="button"
            className="mobile-library-toggle fixed left-2 top-2 z-50 rounded-md border border-border bg-surface/95 shadow-sm"
            aria-label={mobileSidebarOpen ? 'Close library' : 'Open library'}
            aria-expanded={mobileSidebarOpen}
            onClick={() => setMobileSidebarOpen((open) => !open)}
          >
            {mobileSidebarOpen ? (
              <X className="h-5 w-5" aria-hidden />
            ) : (
              <Menu className="h-5 w-5" aria-hidden />
            )}
          </button>
          {mobileSidebarOpen && (
            <button
              type="button"
              aria-label="Close library backdrop"
              className="mobile-sidebar-backdrop"
              onClick={() => setMobileSidebarOpen(false)}
            />
          )}
        </>
      )}

      {/* Horizontal panes row: Left Sidebar + Main Workspace + Docked Right Panels */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {(compact || showDesktopSidebar) && (
          <Sidebar onRequestClose={compact ? () => setMobileSidebarOpen(false) : undefined} />
        )}

        {!compact && !sidebarOpen && (
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            aria-label="Open library sidebar"
            title="Show library sidebar"
            className="absolute left-2 top-2 z-30 rounded-md border border-border bg-surface/95 p-1.5 text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground"
          >
            <PanelLeftOpen className="h-4 w-4" aria-hidden />
          </button>
        )}

        <main className="app-main relative flex min-h-0 min-w-0 flex-1 flex-col">
          {openDocument ? <ReaderSurface /> : <LibraryPanel />}

          {!openDocument && !recentDismissed && recentFiles.length > 0 && (
            <div className="absolute bottom-4 left-4 z-20 w-80 max-w-[calc(100%-2rem)]">
              <RecentFiles
                files={recentFiles}
                onOpen={(file) => void handleOpenRecent(file)}
                onFileDropped={(file) => void openDroppedFile(file)}
                onForget={(file) => {
                  void forgetRecentFile(file.path);
                  void refreshRecent();
                }}
                onClear={() => {
                  void clearRecentFiles();
                  void refreshRecent();
                }}
                onDismiss={() => setRecentDismissed(true)}
              />
            </div>
          )}
        </main>

        {/* All shell-level side panels sit cleanly inside the horizontal workspace row */}
        {contextPanelOpen && <ContextPanel />}

        {notesOpen && (
          <Suspense fallback={null}>
            <NotesPanel
              documentId={openDocument?.id ?? ''}
              pageNumber={page}
              onClose={() => setNotesOpen(false)}
            />
          </Suspense>
        )}

        {analysisPanelOpen && openDocument && (
          <Suspense fallback={null}>
            <AnalysisPanel
              documentId={openDocument.id}
              onNavigate={(target) => useReader.getState().setPage(target)}
              onClose={() => setAnalysisPanelOpen(false)}
            />
          </Suspense>
        )}

        {exportFormatsOpen && openDocument && (
          <Suspense fallback={null}>
            <ExportFormatsPanel
              open
              documentId={openDocument.id}
              documentTitle={openDocument.title}
              onClose={() => setExportFormatsOpen(false)}
            />
          </Suspense>
        )}

        {exportPanelOpen && openDocument && (
          <Suspense fallback={null}>
            <ExportPanel
              open
              documentId={openDocument.id}
              documentTitle={openDocument.title}
              onClose={() => setExportPanelOpen(false)}
            />
          </Suspense>
        )}

        {accessibilityPanelOpen && (
          <aside
            aria-label="Accessibility and health"
            className="panel-surface flex w-96 shrink-0 flex-col overflow-hidden border-l border-border bg-surface"
          >
            <div className="flex h-11 shrink-0 items-center justify-between border-b border-border bg-surface px-4">
              <h2 className="text-sm font-semibold tracking-tight">Accessibility</h2>
              <button
                type="button"
                onClick={() => setAccessibilityPanelOpen(false)}
                aria-label="Close the accessibility panel"
                className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>
            <div className="scrollbar-slim flex-1 overflow-y-auto p-4">
              <Suspense fallback={null}>
                <AccessibilityPanel />
              </Suspense>
            </div>
          </aside>
        )}

        {systemPanelOpen && (
          <aside
            aria-label="System and diagnostics"
            className="panel-surface flex w-96 shrink-0 flex-col overflow-hidden border-l border-border bg-surface"
          >
            <div className="flex h-11 shrink-0 items-center justify-between border-b border-border bg-surface px-4">
              <h2 className="text-sm font-semibold tracking-tight">System</h2>
              <button
                type="button"
                onClick={() => setSystemPanelOpen(false)}
                aria-label="Close the system panel"
                className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>
            <div className="scrollbar-slim flex-1 overflow-y-auto p-4">
              <Suspense fallback={null}>
                <SystemPanel />
              </Suspense>
            </div>
          </aside>
        )}
      </div>

      {/* Closeable bottom audio dock */}
      <AudioDock />

      {settingsPageOpen && (
        <div className="absolute inset-0 z-[60] bg-background" role="dialog" aria-label="Settings">
          <Suspense fallback={null}>
            <SettingsPage />
          </Suspense>
        </div>
      )}

      {!hasSeenWelcome && (
        <div className="absolute inset-0 z-50 bg-background">
          <WelcomeScreen onFinish={() => setHasSeenWelcome(true)} />
        </div>
      )}

      {rsvpOpen && (
        <RsvpOverlay
          words={rsvpWords}
          chunkSize={rsvpChunkSize}
          wpm={wordsPerMinute(rsvpWpm)}
          onWpmChange={setRsvpWpm}
          onChunkSizeChange={setRsvpChunkSize}
          onClose={() => useReader.getState().closeRsvp()}
        />
      )}

      <CommandPalette />

      {updateCheck.pending !== null && (
        <UpdateDialog
          manifest={updateCheck.pending}
          currentVersion={updateCheck.currentVersion}
          platform={updateCheck.platform}
          busy={updateCheck.busy}
          error={updateCheck.error}
          onUpdate={updateCheck.updateNow}
          onLater={updateCheck.dismiss}
        />
      )}

      <Toaster
        position="bottom-center"
        toastOptions={{
          className:
            'rounded-md border border-border bg-elevated px-3 py-2 text-sm text-foreground shadow-lg',
        }}
      />
    </div>
  );
}

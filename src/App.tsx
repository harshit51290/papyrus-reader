import { useCallback, useEffect, useState } from 'react';
import { Toaster, toast } from 'react-hot-toast';
import { readFile } from '@tauri-apps/plugin-fs';
import { Sidebar } from '@/components/Sidebar';
import { LibraryPanel } from '@/components/LibraryPanel';
import { ReaderSurface } from '@/components/ReaderSurface';
import { ContextPanel } from '@/components/ContextPanel';
import { CommandPalette } from '@/components/CommandPalette';
import { AudioDock } from '@/components/AudioDock';
import { RsvpOverlay } from '@/components/RsvpOverlay';
import { NotesPanel } from '@/components/NotesPanel';
import { AccessibilityPanel } from '@/components/AccessibilityPanel';
import { SystemPanel } from '@/components/SystemPanel';
import { WelcomeScreen } from '@/components/WelcomeScreen';
import { ExportPanel } from '@/components/ExportPanel';
import { ChromeReveal } from '@/components/StatusBar';
import { RecentFiles } from '@/components/RecentFiles';
import { AnalysisPanel } from '@/components/AnalysisPanel';
import { ExportFormatsPanel } from '@/components/ExportFormatsPanel';
import { Menu, X } from 'lucide-react';
import { useLayoutMode } from '@/lib/mobileLayout';
import { useAutoUpdate } from '@/lib/autoUpdate';
import { usePrefs, applyThemeToDocument } from '@/store/prefs';
import { useReader } from '@/store/reader';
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
  const { density, contextPanelOpen, notesOpen, setNotesOpen } = usePrefs();
  const { accessibilityPanelOpen, setAccessibilityPanelOpen } = usePrefs();
  const { systemPanelOpen, setSystemPanelOpen } = usePrefs();
  const { hasSeenWelcome, setHasSeenWelcome } = usePrefs();
  const { exportPanelOpen, setExportPanelOpen } = usePrefs();
  const { chromeMode } = usePrefs();
  const { analysisPanelOpen, setAnalysisPanelOpen } = usePrefs();
  const { exportFormatsOpen, setExportFormatsOpen } = usePrefs();
  const { rsvpWpm, rsvpChunkSize, setRsvpWpm, setRsvpChunkSize } = usePrefs();

  // The speed reader is a shell-level modal, like the command palette: it
  // covers the reader *and* the sidebar, because a reader who opens it wants
  // the document and nothing else.
  const rsvpOpen = useReader((state) => state.rsvpOpen);
  const rsvpWords = useReader((state) => state.rsvpWords);
  const openDocument = useReader((state) => state.document);
  const page = useReader((state) => state.page);

  useEffect(() => {
    applyThemeToDocument(density);
  }, [density]);

  // The night-mode schedule watches the clock, so the app can go dark at
  // sunset without the reader touching anything.
  useEffect(() => {
    startNightModeSchedule();
    return stopNightModeSchedule;
  }, []);

  /**
   * The recently-opened documents (features 2, 3).
   *
   * Fetched when the library view is showing, because the list is how a
   * reader gets back to the book they were reading.
   */
  const [recentFiles, setRecentFiles] = useState<RecentFile[]>([]);
  const layout = useLayoutMode();
  const compact = layout === 'compact';
  useAutoUpdate();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const refreshRecent = useCallback(async () => {
    try {
      setRecentFiles(await listRecentFiles(RECENT_LIMIT));
    } catch {
      // A recents list is a convenience. A backend that cannot answer must
      // not stop the reader opening a document.
      setRecentFiles([]);
    }
  }, []);

  useEffect(() => {
    if (openDocument) return;
    void refreshRecent();
  }, [openDocument, refreshRecent]);

  /**
   * Opens a document from the recent list.
   *
   * The import is run first so a file that has been moved or deleted is
   * refused with a message rather than opening an empty pane, and a file
   * that is gone is forgotten rather than offered again.
   */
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
        await forgetRecentFile(file.path);
        await refreshRecent();
      }
    },
    [refreshRecent],
  );

  /*
    Feature 976. The command line names a document before the window exists,
    so the path has to wait somewhere and the app picks it up here, once.

    The wait is one-shot on purpose: the Rust core forgets the path when it
    hands it over, so a second call would not return it again. And the path is
    imported rather than opened, so the document joins the reader's library
    the same way one opened from the sidebar does.
  */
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
        if (!cancelled) {
          toast.error(e instanceof Error ? e.message : String(e));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div
      className={`app-shell layout-${layout} relative flex flex-col h-screen overflow-hidden bg-background text-foreground${
        compact ? ' app-compact' : ''
      }${sidebarOpen ? ' sidebar-open' : ''}`}
    >
      {/*
        Features 157, 158. The window's chrome mode, written onto <html> so
        the stylesheet can take the chrome away in zen mode. Mounted at the
        shell rather than inside the reader, because the chrome is a
        property of the window and not of a document.
      */}
      <ChromeReveal mode={chromeMode} />

      {compact && (
        <button
          type="button"
          className="mobile-library-toggle absolute left-2 top-2 z-50"
          aria-label={sidebarOpen ? 'Close library' : 'Open library'}
          aria-expanded={sidebarOpen}
          onClick={() => setSidebarOpen((open) => !open)}
        >
          {sidebarOpen ? (
            <X className="h-5 w-5" aria-hidden />
          ) : (
            <Menu className="h-5 w-5" aria-hidden />
          )}
        </button>
      )}

      {/* The panes share one row; the audio dock below them is a full-width
          bar. Before this wrapper the dock was a row sibling of the reader and
          took a full-height column on the right, squeezing the page. */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar />

        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/*
            The library is the app's home: the reader opens a book from it, so
            it takes the main pane when no book is open. The reader's own empty
            state lives inside the panel.
          */}
          {openDocument ? <ReaderSurface /> : <LibraryPanel />}
        </main>
      </div>

      {/*
        Features 2, 3: the recent list. Shown when no document is open,
        because that is the library view: the place a reader goes to pick the
        book they were reading.
      */}
      {!openDocument && recentFiles.length > 0 && (
        <div className="absolute bottom-4 left-4 z-30 w-80">
          <RecentFiles
            files={recentFiles}
            onOpen={(file) => void handleOpenRecent(file)}
            onForget={(file) => {
              void forgetRecentFile(file.path);
              void refreshRecent();
            }}
            onClear={() => {
              void clearRecentFiles();
              void refreshRecent();
            }}
          />
        </div>
      )}

      {/* Feature 305. Sits under the panes rather than inside the reader, because
          narration follows a document rather than a page. */}
      <AudioDock />

      {/*
        Features 702, 706, 708, 709, 711, 714, 716-719. The document-analysis
        surface: what the document's own text and geometry can answer, with no
        model and no download.
      */}
      {analysisPanelOpen && openDocument && (
        <div className="absolute inset-y-0 right-0 z-30 flex">
          <AnalysisPanel
            documentId={openDocument.id}
            onNavigate={(target) => useReader.getState().setPage(target)}
            onClose={() => setAnalysisPanelOpen(false)}
          />
        </div>
      )}

      {/*
        Features 952, 954, 955, 960, 961, 968. The other export formats: the
        Obsidian folder, the Evernote file, the annotations-only sheet, the
        plain-text to PDF conversion and the bibliography.
      */}
      {exportFormatsOpen && openDocument && (
        <div className="absolute inset-y-0 right-0 z-30 flex">
          <ExportFormatsPanel
            open
            documentId={openDocument.id}
            documentTitle={openDocument.title}
            onClose={() => setExportFormatsOpen(false)}
          />
        </div>
      )}

      {/*
        Features 321-331. The narration export: WAV, MP3 or M4B, the chapter
        markers, the cover, the quality, the queue and the history. It is a
        panel of its own because it is about the document's *audio*, which is a
        different thing from the document.
      */}
      {exportPanelOpen && openDocument && (
        <div className="absolute inset-y-0 right-0 z-30 flex">
          <ExportPanel
            open
            documentId={openDocument.id}
            documentTitle={openDocument.title}
            onClose={() => setExportPanelOpen(false)}
          />
        </div>
      )}

      {contextPanelOpen && <ContextPanel />}

      {/*
        Feature 518. Mounted at the shell rather than inside the reader: the
        notes are global, so they are there with or without a document open.
        Floated over the page rather than beside it — a document split to make
        room for the notes is feature 528, a different thing.
      */}
      {notesOpen && (
        <div className="absolute inset-y-0 right-0 z-30 flex">
          <NotesPanel
            documentId={openDocument?.id ?? ''}
            pageNumber={page}
            onClose={() => setNotesOpen(false)}
          />
        </div>
      )}

      {/*
        Features 831–846, 857–864, 868–873. Its own panel rather than a
        section of the context panel: the settings here change the document
        the reader is reading, and the reader wants to see the document while
        they change them.
      */}
      {accessibilityPanelOpen && (
        <aside
          aria-label="Accessibility and health"
          className="flex w-96 shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-surface"
        >
          <div className="flex items-center justify-between border-b border-border px-4 py-2">
            <h2 className="text-sm font-medium">Accessibility</h2>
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
            <AccessibilityPanel />
          </div>
        </aside>
      )}

      {/*
        Features 991, 993, 1004–1011, 1027, 1030. The system and diagnostics
        surface: the settings export and import, the backups, the log, the
        performance numbers, and the factory reset.
      */}
      {systemPanelOpen && (
        <aside
          aria-label="System and diagnostics"
          className="flex w-96 shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-surface"
        >
          <div className="flex items-center justify-between border-b border-border px-4 py-2">
            <h2 className="text-sm font-medium">System</h2>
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
            <SystemPanel />
          </div>
        </aside>
      )}

      {/*
        Features 1015, 1018, 1019. The first-run welcome: what the app does
        offline, what the voice pack is, and what the machine can run. It
        appears once and the reader dismisses it for good.
      */}
      {!hasSeenWelcome && (
        <div className="absolute inset-0 z-50 bg-background">
          <WelcomeScreen onFinish={() => setHasSeenWelcome(true)} />
        </div>
      )}

      {/*
        Features 138–141. The speed reader is a shell-level modal, like the
        command palette: it covers the reader *and* the sidebar, because a
        reader who opens it wants the document and nothing else.
      */}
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

      {/* Feature 577. Mounted at the shell rather than inside the reader, so the
          shortcut reaches the library view as well as an open document. */}
      <CommandPalette />

      {/* Transient confirmations: clipboard writes, import failures. */}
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

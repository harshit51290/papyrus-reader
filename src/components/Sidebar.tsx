import { useEffect, useRef, useState } from 'react';
import {
  Accessibility,
  FileAudio,
  FileUp,
  FolderPlus,
  Library,
  Loader2,
  PanelLeftClose,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
import { readFile } from '@tauri-apps/plugin-fs';
import { useLibrary } from '@/store/library';
import { useReader } from '@/store/reader';
import { useAppearance } from '@/store/appearance';
import {
  getDocument,
  importDocument,
  readPdfOutline,
  type Document as PdfDocument,
} from '@/lib/api';
import { looksLikePdf } from '@/lib/pdf';
import { makeBrowserDocument } from '@/lib/browserDoc';
import { SIDEBAR_MAX, SIDEBAR_MIN, usePrefs } from '@/store/prefs';
import { useCompactLayout } from '@/lib/mobileLayout';

export interface SidebarProps {
  /** Called on compact/mobile layouts when the reader picks a document or taps close. */
  onRequestClose?: () => void;
}

export function Sidebar({ onRequestClose }: SidebarProps) {
  const sidebarWidth = usePrefs((s) => s.sidebarWidth);
  const setSidebarWidth = usePrefs((s) => s.setSidebarWidth);
  const setSidebarOpen = usePrefs((s) => s.setSidebarOpen);
  const contextPanelOpen = usePrefs((s) => s.contextPanelOpen);
  const setContextPanelOpen = usePrefs((s) => s.setContextPanelOpen);
  const analysisPanelOpen = usePrefs((s) => s.analysisPanelOpen);
  const setAnalysisPanelOpen = usePrefs((s) => s.setAnalysisPanelOpen);
  const exportPanelOpen = usePrefs((s) => s.exportPanelOpen);
  const setExportPanelOpen = usePrefs((s) => s.setExportPanelOpen);
  const accessibilityPanelOpen = usePrefs((s) => s.accessibilityPanelOpen);
  const setAccessibilityPanelOpen = usePrefs((s) => s.setAccessibilityPanelOpen);
  const systemPanelOpen = usePrefs((s) => s.systemPanelOpen);
  const setSystemPanelOpen = usePrefs((s) => s.setSystemPanelOpen);
  const settingsPageOpen = usePrefs((s) => s.settingsPageOpen);
  const setSettingsPageOpen = usePrefs((s) => s.setSettingsPageOpen);
  const setSettingsSection = usePrefs((s) => s.setSettingsSection);
  const compact = useCompactLayout();
  const sidebarPosition = useAppearance((s) => s.sidebarPosition);

  const documents = useLibrary((s) => s.documents);
  const collections = useLibrary((s) => s.collections);
  const isLoading = useLibrary((s) => s.isLoading);
  const isBrowserOnly = useLibrary((s) => s.isBrowserOnly);
  const error = useLibrary((s) => s.error);
  const refresh = useLibrary((s) => s.refresh);
  const createCollection = useLibrary((s) => s.createCollection);

  const openDocument = useReader((s) => s.document);
  const openInReader = useReader((s) => s.open);

  const [busy, setBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [newCollectionOpen, setNewCollectionOpen] = useState(false);
  const [collectionDraft, setCollectionDraft] = useState('');
  const [filterText, setFilterText] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  // On phones the library is a drawer over the page: opening a panel
  // from it must close the drawer, or the panel opens underneath it.
  const togglePanel = (open: boolean, setOpen: (value: boolean) => void) => {
    setOpen(!open);
    if (!open) onRequestClose?.();
  };

  // On a phone the gear opens the settings page (one place per concern);
  // on desktop it still toggles the system side panel.
  const openSettings = () => {
    setSettingsSection('home');
    setSettingsPageOpen(true);
    onRequestClose?.();
  };

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => () => dragCleanupRef.current?.(), []);

  function closeSidebar() {
    setSidebarOpen(false);
    onRequestClose?.();
  }

  function onResizeStart(e: React.PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    dragCleanupRef.current?.();
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    const sign = sidebarPosition === 'right' ? -1 : 1;

    const onMove = (ev: PointerEvent) => {
      setSidebarWidth(startWidth + sign * (ev.clientX - startX));
    };
    const onStop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onStop);
      window.removeEventListener('pointercancel', onStop);
      dragCleanupRef.current = null;
    };
    dragCleanupRef.current = onStop;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onStop);
    window.addEventListener('pointercancel', onStop);
  }

  function onResizeKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const step = e.shiftKey ? 32 : 12;
    const sign = sidebarPosition === 'right' ? -1 : 1;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      setSidebarWidth(sidebarWidth + sign * step);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setSidebarWidth(sidebarWidth - sign * step);
    }
  }

  /** Opens a local browser File directly into the viewer when running outside Tauri. */
  async function openBrowserFile(file: File) {
    setImportError(null);
    setBusy(true);
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      if (!looksLikePdf(bytes)) {
        setImportError('That file does not appear to be a valid PDF.');
        return;
      }
      openInReader(makeBrowserDocument(file, 'browser'), bytes, []);
      onRequestClose?.();
    } catch (e) {
      setImportError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function openPath(doc: PdfDocument) {
    setImportError(null);
    try {
      const bytes = await readFile(doc.path);
      const outline = await readPdfOutline(doc.path).catch(() => []);
      openInReader(doc, bytes, outline);
      onRequestClose?.();
    } catch (e) {
      setImportError(e instanceof Error ? e.message : String(e));
    }
  }

  async function importViaDialog() {
    setImportError(null);
    if (isBrowserOnly) {
      fileInputRef.current?.click();
      return;
    }
    try {
      const selected = await openFileDialog({
        multiple: false,
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (typeof selected !== 'string') return;

      setBusy(true);
      const result = await importDocument(selected);
      const doc = await getDocument(result.id);
      await refresh();

      const bytes = await readFile(doc.path);
      const outline = await readPdfOutline(doc.path).catch(() => []);
      openInReader(doc, bytes, outline);
      onRequestClose?.();
    } catch (e) {
      setImportError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function submitNewCollection(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = collectionDraft.trim();
    if (!trimmed) return;
    setCollectionDraft('');
    setNewCollectionOpen(false);
    await createCollection(trimmed);
  }

  const normalizedFilter = filterText.trim().toLowerCase();
  const visibleDocs = normalizedFilter
    ? documents.filter(
        (d) =>
          d.title.toLowerCase().includes(normalizedFilter) ||
          (d.author?.toLowerCase().includes(normalizedFilter) ?? false),
      )
    : documents;

  return (
    <aside
      className="app-sidebar relative flex h-full shrink-0 flex-col border-r border-border bg-surface"
      style={{ width: sidebarWidth }}
      aria-label="Library"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void openBrowserFile(file);
        }}
      />

      <nav className="flex h-11 shrink-0 items-center gap-1 border-b border-border bg-surface px-2.5">
        <span className="flex min-w-0 flex-1 items-center gap-2 px-1 text-sm font-semibold tracking-tight">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent/10 text-accent">
            <Library className="h-3.5 w-3.5" aria-hidden />
          </span>
          <span className="truncate">Library</span>
        </span>

        <button
          type="button"
          onClick={() => void importViaDialog()}
          disabled={busy}
          aria-label="Import a PDF"
          title={isBrowserOnly ? 'Open a PDF from your device' : 'Import a PDF'}
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
        >
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          ) : (
            <FileUp className="h-4 w-4" aria-hidden />
          )}
        </button>

        <button
          type="button"
          aria-label="New collection"
          title="New collection"
          disabled={isBrowserOnly}
          onClick={() => setNewCollectionOpen((open) => !open)}
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
        >
          <FolderPlus className="h-4 w-4" aria-hidden />
        </button>

        <button
          type="button"
          onClick={closeSidebar}
          aria-label="Close sidebar"
          title="Collapse library sidebar"
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <PanelLeftClose className="h-4 w-4" aria-hidden />
        </button>
      </nav>

      {/* Quick tool strip — gives direct access to Context/Appearance, Analysis, Export, Accessibility, System */}
      <div className="flex items-center justify-between gap-1 border-b border-border px-2 py-1">
        <button
          type="button"
          onClick={() => togglePanel(contextPanelOpen, setContextPanelOpen)}
          aria-pressed={contextPanelOpen}
          aria-label="Toggle tools and appearance panel"
          title="Tools, dictionary, study & appearance"
          className={[
            'flex-1 rounded-md p-1.5 flex justify-center transition-colors',
            contextPanelOpen
              ? 'bg-accent/15 text-accent'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          ].join(' ')}
        >
          <SlidersHorizontal className="h-5 w-5" aria-hidden />
        </button>
        <button
          type="button"
          onClick={() => togglePanel(analysisPanelOpen, setAnalysisPanelOpen)}
          disabled={!openDocument}
          aria-pressed={analysisPanelOpen}
          aria-label="Toggle document analysis panel"
          title="Document analysis"
          className={[
            'flex-1 rounded-md p-1.5 flex justify-center transition-colors disabled:opacity-35',
            analysisPanelOpen
              ? 'bg-accent/15 text-accent'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          ].join(' ')}
        >
          <Sparkles className="h-5 w-5" aria-hidden />
        </button>
        <button
          type="button"
          onClick={() => togglePanel(exportPanelOpen, setExportPanelOpen)}
          disabled={!openDocument}
          aria-pressed={exportPanelOpen}
          aria-label="Toggle audio export panel"
          title="Export audio"
          className={[
            'flex-1 rounded-md p-1.5 flex justify-center transition-colors disabled:opacity-35',
            exportPanelOpen
              ? 'bg-accent/15 text-accent'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          ].join(' ')}
        >
          <FileAudio className="h-5 w-5" aria-hidden />
        </button>
        <button
          type="button"
          onClick={() => togglePanel(accessibilityPanelOpen, setAccessibilityPanelOpen)}
          aria-pressed={accessibilityPanelOpen}
          aria-label="Toggle accessibility and health panel"
          title="Accessibility"
          className={[
            'flex-1 rounded-md p-1.5 flex justify-center transition-colors',
            accessibilityPanelOpen
              ? 'bg-accent/15 text-accent'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          ].join(' ')}
        >
          <Accessibility className="h-5 w-5" aria-hidden />
        </button>
        <button
          type="button"
          onClick={() =>
            compact ? openSettings() : togglePanel(systemPanelOpen, setSystemPanelOpen)
          }
          aria-pressed={compact ? settingsPageOpen : systemPanelOpen}
          aria-label={compact ? 'Open settings' : 'Toggle system and diagnostics panel'}
          title={compact ? 'Settings' : 'Settings & diagnostics'}
          className={[
            'flex-1 rounded-md p-1.5 flex justify-center transition-colors',
            (compact ? settingsPageOpen : systemPanelOpen)
              ? 'bg-accent/15 text-accent'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          ].join(' ')}
        >
          <Settings2 className="h-5 w-5" aria-hidden />
        </button>
      </div>

      {newCollectionOpen && (
        <form
          onSubmit={(e) => void submitNewCollection(e)}
          className="flex gap-1 border-b border-border p-2"
        >
          <input
            type="text"
            autoFocus
            value={collectionDraft}
            onChange={(e) => setCollectionDraft(e.target.value)}
            placeholder="Collection name…"
            className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
          />
          <button
            type="submit"
            disabled={!collectionDraft.trim()}
            className="rounded-md bg-accent px-2 py-1 text-xs font-medium text-accent-foreground disabled:opacity-40"
          >
            Add
          </button>
          <button
            type="button"
            onClick={() => {
              setNewCollectionOpen(false);
              setCollectionDraft('');
            }}
            aria-label="Cancel new collection"
            className="rounded-md p-1 text-muted-foreground hover:bg-muted"
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        </form>
      )}

      {documents.length > 0 && (
        <div className="border-b border-border px-2 py-1.5">
          <input
            type="search"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter library…"
            aria-label="Filter library"
            className="w-full rounded-md border border-border bg-background px-2 py-1 text-xs placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          />
        </div>
      )}

      {importError && (
        <p
          role="alert"
          className="border-b border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
        >
          {importError}
        </p>
      )}
      {error && !importError && (
        <p
          role="alert"
          className="border-b border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
        >
          {error}
        </p>
      )}

      <div className="scrollbar-slim flex-1 overflow-y-auto p-2">
        {collections.length > 0 && (
          <div className="mb-3">
            <h3 className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Collections
            </h3>
            <ul className="space-y-0.5">
              {collections.map((c) => (
                <li
                  key={c.collection.id}
                  className="truncate rounded-md px-2 py-1 text-xs text-muted-foreground"
                >
                  {c.collection.name}
                </li>
              ))}
            </ul>
          </div>
        )}

        {isLoading ? (
          <p className="px-2 py-4 text-xs text-muted-foreground">Loading library…</p>
        ) : visibleDocs.length === 0 ? (
          <div className="px-2 py-8 text-center">
            <p className="text-sm font-medium">
              {documents.length === 0 ? 'No documents yet' : 'No matching documents'}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {documents.length === 0
                ? 'Import a PDF to get started.'
                : 'Try a different filter term.'}
            </p>
            {documents.length === 0 && (
              <button
                type="button"
                onClick={() => void importViaDialog()}
                className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-accent-foreground hover:opacity-90"
              >
                <FileUp className="h-3.5 w-3.5" aria-hidden />
                Open PDF
              </button>
            )}
          </div>
        ) : (
          <ul className="space-y-0.5">
            {visibleDocs.map((doc) => {
              const isCurrent = openDocument?.id === doc.id;
              return (
                <li key={doc.id}>
                  <button
                    type="button"
                    onClick={() => void openPath(doc)}
                    aria-current={isCurrent ? 'page' : undefined}
                    className={[
                      'flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left text-sm transition-colors',
                      isCurrent ? 'bg-accent/10 text-accent' : 'hover:bg-muted',
                    ].join(' ')}
                  >
                    <span className="truncate font-medium">{doc.title}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {doc.pages > 0 ? `${doc.pages} pages` : 'Unknown length'}
                      {doc.author ? ` · ${doc.author}` : ''}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        aria-valuenow={sidebarWidth}
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        onPointerDown={onResizeStart}
        onKeyDown={onResizeKeyDown}
        className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize hover:bg-accent/40 focus-visible:bg-accent/60"
      />
    </aside>
  );
}

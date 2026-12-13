import { useEffect, useState } from 'react';
import { Library, Settings2, FolderPlus, FileUp, Loader2, Accessibility } from 'lucide-react';
import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
import { readFile } from '@tauri-apps/plugin-fs';
import { useLibrary } from '@/store/library';
import { useReader } from '@/store/reader';
import {
  getDocument,
  importDocument,
  readPdfOutline,
  type Document as PdfDocument,
} from '@/lib/api';
import { SIDEBAR_MIN, SIDEBAR_MAX, usePrefs } from '@/store/prefs';

export function Sidebar() {
  const { sidebarWidth, setSidebarWidth } = usePrefs();
  const { accessibilityPanelOpen, setAccessibilityPanelOpen } = usePrefs();
  const { systemPanelOpen, setSystemPanelOpen } = usePrefs();
  const { documents, isLoading, isBrowserOnly, error, refresh } = useLibrary();
  const { open: openInReader } = useReader();
  const [busy, setBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  // The library is loaded by the sidebar, which owns the import action — the
  // reader surface only concerns itself with the open document.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  function onResizeStart(e: React.PointerEvent) {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sidebarWidth;

    function onMove(ev: PointerEvent) {
      setSidebarWidth(startWidth + (ev.clientX - startX));
    }
    function onUp() {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  /** Reads a document's bytes and hands them to the viewer. */
  async function openPath(doc: PdfDocument) {
    setImportError(null);
    try {
      const bytes = await readFile(doc.path);
      const outline = await readPdfOutline(doc.path).catch(() => []);
      openInReader(doc, bytes, outline);
    } catch (e) {
      setImportError(e instanceof Error ? e.message : String(e));
    }
  }

  /** Feature 1: open via the native file dialog. */
  async function importViaDialog() {
    setImportError(null);
    try {
      const selected = await openFileDialog({
        multiple: false,
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (typeof selected !== 'string') return;

      setBusy(true);
      const result = await importDocument(selected);

      // Import returns only the row's identity; re-read the full document so the
      // sidebar and reader show it with every field populated.
      const doc = await getDocument(result.id);
      await refresh();

      const bytes = await readFile(doc.path);
      const outline = await readPdfOutline(doc.path).catch(() => []);
      openInReader(doc, bytes, outline);
    } catch (e) {
      setImportError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside
      className="relative flex shrink-0 flex-col border-r border-border bg-surface"
      style={{ width: sidebarWidth }}
      aria-label="Library"
    >
      <nav className="flex items-center gap-1 border-b border-border px-2 py-2">
        <span className="flex flex-1 items-center gap-2 px-2 text-sm font-medium">
          <Library className="h-4 w-4" aria-hidden />
          Library
        </span>
        <button
          type="button"
          onClick={() => void importViaDialog()}
          disabled={busy || isBrowserOnly}
          aria-label="Import a PDF"
          title={isBrowserOnly ? 'Importing requires the desktop app' : 'Import a PDF'}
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
          onClick={() => {
            const name = window.prompt('Name the new collection');
            if (name && name.trim()) void useLibrary.getState().createCollection(name.trim());
          }}
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <FolderPlus className="h-4 w-4" aria-hidden />
        </button>
        <button
          type="button"
          onClick={() => setAccessibilityPanelOpen(!accessibilityPanelOpen)}
          aria-pressed={accessibilityPanelOpen}
          aria-label="Toggle accessibility and health panel"
          title="Accessibility"
          className={[
            'rounded-md p-1.5 transition-colors',
            accessibilityPanelOpen
              ? 'bg-accent/10 text-accent'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          ].join(' ')}
        >
          <Accessibility className="h-4 w-4" aria-hidden />
        </button>
        <button
          type="button"
          onClick={() => setSystemPanelOpen(!systemPanelOpen)}
          aria-pressed={systemPanelOpen}
          aria-label="Toggle system and diagnostics panel"
          title="Settings and diagnostics"
          className={[
            'rounded-md p-1.5 transition-colors',
            systemPanelOpen
              ? 'bg-accent/10 text-accent'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          ].join(' ')}
        >
          <Settings2 className="h-4 w-4" aria-hidden />
        </button>
      </nav>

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
        {isLoading ? (
          <p className="px-2 py-4 text-xs text-muted-foreground">Loading library…</p>
        ) : documents.length === 0 ? (
          <div className="px-2 py-8 text-center">
            <p className="text-sm font-medium">No documents yet</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {isBrowserOnly ? 'Importing needs the desktop app.' : 'Import a PDF to get started.'}
            </p>
          </div>
        ) : (
          <ul className="space-y-0.5">
            {documents.map((doc) => (
              <li key={doc.id}>
                <button
                  type="button"
                  onClick={() => void openPath(doc)}
                  className="flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted"
                >
                  <span className="truncate">{doc.title}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {doc.pages > 0 ? `${doc.pages} pages` : 'Unknown length'}
                    {doc.author ? ` · ${doc.author}` : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Drag handle. Keyboard resizing lives in settings, where it can use real
          inputs instead of pointer capture. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        aria-valuenow={sidebarWidth}
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        onPointerDown={onResizeStart}
        className="absolute right-0 top-0 h-full w-1 cursor-col-resize hover:bg-accent/40"
      />
    </aside>
  );
}

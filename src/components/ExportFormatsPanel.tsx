import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import { BookOpen, Download, FileText, Folder, NotebookPen, Printer, X } from 'lucide-react';
import {
  DEFAULT_EXPORT_OPTIONS,
  exportOptionsToWire,
  parseExportReport,
  parseImportReport,
  parseInteropPageRange,
  parsePluginApi,
  safeFileName,
  type ExportOptions,
  type ExportReport,
  type ImportReport,
  type PluginApi,
} from '@/lib/interop';
import '@/styles/interop.css';

/**
 * The export formats panel (features 952, 954, 955, 960, 961, 975).
 *
 * Four things a reader can do with the document they are reading:
 *
 * - **Take the highlights to Obsidian** (952): a folder of Markdown notes,
 *   one per document, with `[[wikilinks]]` between them and the page number
 *   in every link.
 * - **Take the highlights to Evernote** (954): an `.enex` file, which is
 *   Evernote's own XML.
 * - **Print the highlights without the pages** (955): a sheet listing every
 *   mark, the passage it holds and the page it is on.
 * - **Turn a text file into a PDF** (960, 961): the text is laid out on pages
 *   and written out as a PDF.
 *
 * And the **plugin API** (975): the commands a plugin may call, listed where
 * a plugin author can read them.
 *
 * ## A path comes from the reader's own dialog
 *
 * The path is chosen with the platform's save dialog rather than typed into
 * a field: a path typed by hand is a path with a typo in it, and a file
 * written to the wrong place is a file the reader cannot find.
 *
 * ## The numbers are labelled
 *
 * Every count the reader sees carries its unit — "12 marks", "3 pages" — so
 * a bare number is never left to be interpreted.
 */

export interface ExportFormatsPanelProps {
  /** Whether the panel is on screen. */
  readonly open: boolean;
  /** The document being exported. */
  readonly documentId: string;
  /** Its title, used to name the files. */
  readonly documentTitle: string;
  /** Closes the panel. */
  readonly onClose: () => void;
}

export function ExportFormatsPanel({
  open,
  documentId,
  documentTitle,
  onClose,
}: ExportFormatsPanelProps) {
  const [includeTitles, setIncludeTitles] = useState(DEFAULT_EXPORT_OPTIONS.includeTitles);
  const [includeTags, setIncludeTags] = useState(DEFAULT_EXPORT_OPTIONS.includeTags);
  const [pageRangeText, setPageRangeText] = useState('');

  const [vaultPath, setVaultPath] = useState('');
  const [enexPath, setEnexPath] = useState('');
  const [pdfPath, setPdfPath] = useState('');
  const [plainText, setPlainText] = useState('');
  const [textIsMarkdown, setTextIsMarkdown] = useState(false);

  const [report, setReport] = useState<ExportReport | null>(null);
  const [importReport, setImportReport] = useState<ImportReport | null>(null);
  const [sheet, setSheet] = useState<string | null>(null);
  const [api, setApi] = useState<PluginApi | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** The options the exports are made with. */
  const options = useMemo<ExportOptions>(
    () => ({
      includeTitles,
      includeTags,
      pageRange: parseInteropPageRange(pageRangeText),
    }),
    [includeTitles, includeTags, pageRangeText],
  );

  /** The plugin surface, read once when the panel opens. */
  const loadApi = useCallback(async () => {
    try {
      const raw = await invoke<unknown>('interop_plugin_api');
      setApi(parsePluginApi(raw));
    } catch (failure) {
      setError(message(failure));
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadApi();
  }, [open, loadApi]);

  /** Runs an export and shows what it wrote. */
  const runExport = useCallback(async (command: string, payload: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    setReport(null);
    try {
      const raw = await invoke<unknown>(command, payload);
      setReport(parseExportReport(raw));
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }, []);

  /** Writes the Obsidian notes into the chosen vault. */
  const exportObsidian = useCallback(async () => {
    if (vaultPath.trim() === '') {
      setError('Choose the folder the notes go into first.');
      return;
    }
    await runExport('interop_export_obsidian', {
      documentIds: [documentId],
      targetDir: vaultPath.trim(),
      options: exportOptionsToWire(options),
    });
  }, [documentId, options, runExport, vaultPath]);

  /** Writes the Evernote file. */
  const exportEnex = useCallback(async () => {
    if (enexPath.trim() === '') {
      setError('Choose the file the Evernote notes go into first.');
      return;
    }
    await runExport('interop_export_enex', {
      documentIds: [documentId],
      output: enexPath.trim(),
      options: exportOptionsToWire(options),
    });
  }, [documentId, enexPath, options, runExport]);

  /** Reads the sheet of the document's marks. */
  const showSheet = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const raw = await invoke<unknown>('interop_annotations_sheet', { documentId });
      setSheet(typeof raw === 'string' ? raw : '');
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }, [documentId]);

  /** Lays the plain text out on pages and writes it as a PDF. */
  const writePdf = useCallback(async () => {
    if (plainText.trim() === '') {
      setError('There is no text to put on a page.');
      return;
    }
    if (pdfPath.trim() === '') {
      setError('Choose the file the PDF goes into first.');
      return;
    }
    setBusy(true);
    setError(null);
    setImportReport(null);
    try {
      const raw = await invoke<unknown>(
        textIsMarkdown ? 'interop_import_markdown_pdf' : 'interop_import_text_pdf',
        {
          [textIsMarkdown ? 'markdown' : 'text']: plainText,
          output: pdfPath.trim(),
        },
      );
      setImportReport(parseImportReport(raw));
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }, [pdfPath, plainText, textIsMarkdown]);

  /** Prints the sheet on its own. */
  const printSheet = useCallback(() => {
    if (sheet === null) return;
    const root = document.documentElement;
    root.setAttribute('data-interop-printing', 'true');
    const cleanup = () => root.removeAttribute('data-interop-printing');
    window.addEventListener('afterprint', cleanup, { once: true });
    try {
      window.print();
    } catch {
      cleanup();
    }
  }, [sheet]);

  /** Asks the reader for the vault the notes go into. */
  const chooseVault = useCallback(async () => {
    try {
      const chosen = await openDialog({
        directory: true,
        multiple: false,
        title: 'Choose the Obsidian vault',
        defaultPath: safeFileName(documentTitle),
      });
      if (typeof chosen === 'string') setVaultPath(chosen);
    } catch (failure) {
      setError(message(failure));
    }
  }, [documentTitle]);

  /** Asks the reader where the Evernote file goes. */
  const chooseEnex = useCallback(async () => {
    try {
      const chosen = await saveDialog({
        title: 'Save the Evernote notes',
        defaultPath: `${safeFileName(documentTitle)}.enex`,
        filters: [{ name: 'Evernote export', extensions: ['enex'] }],
      });
      if (typeof chosen === 'string') setEnexPath(chosen);
    } catch (failure) {
      setError(message(failure));
    }
  }, [documentTitle]);

  /** Asks the reader where the PDF goes. */
  const choosePdf = useCallback(async () => {
    try {
      const chosen = await saveDialog({
        title: 'Save the PDF',
        defaultPath: 'notes.pdf',
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (typeof chosen === 'string') setPdfPath(chosen);
    } catch (failure) {
      setError(message(failure));
    }
  }, []);

  if (!open) return null;

  return (
    <aside
      aria-label="Export formats"
      className="flex h-full w-96 shrink-0 flex-col overflow-hidden border-l border-border bg-surface"
    >
      <header className="flex items-center gap-2 border-b border-border px-4 py-3">
        <h2 className="text-sm font-medium">Export formats</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close the export formats panel"
          className="ml-auto rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" strokeWidth={1.5} aria-hidden />
        </button>
      </header>

      <div className="scrollbar-slim flex-1 space-y-6 overflow-y-auto p-4">
        {/* The options every export shares. */}
        <section aria-label="Export options" className="space-y-2">
          <h3 className="text-xs font-medium text-muted-foreground">Options</h3>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={includeTitles}
              onChange={(event) => setIncludeTitles(event.target.checked)}
            />
            <span>Include the title and the metadata</span>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={includeTags}
              onChange={(event) => setIncludeTags(event.target.checked)}
            />
            <span>Include the tags</span>
          </label>
          <label className="block text-xs text-muted-foreground" htmlFor="interop-pages">
            Pages (optional)
          </label>
          <input
            id="interop-pages"
            type="text"
            value={pageRangeText}
            onChange={(event) => setPageRangeText(event.target.value)}
            placeholder="10-20"
            className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm"
          />
          {pageRangeText.trim() !== '' && parseInteropPageRange(pageRangeText) === null && (
            <p className="text-xs text-destructive">
              A page range is written as two page numbers joined by a hyphen, such as 10-20.
            </p>
          )}
        </section>

        {/* Obsidian (952). */}
        <section aria-label="Obsidian" className="space-y-2">
          <h3 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <BookOpen className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            Obsidian
          </h3>
          <p className="text-xs text-muted-foreground">
            A Markdown note per document, with wikilinks between the notes and the page number in
            every link.
          </p>
          <div className="flex gap-2">
            <input
              type="text"
              value={vaultPath}
              onChange={(event) => setVaultPath(event.target.value)}
              placeholder="The vault folder"
              aria-label="The vault the notes go into"
              className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1.5 text-sm"
            />
            <button
              type="button"
              onClick={() => void chooseVault()}
              aria-label="Choose the vault folder"
              title="Choose the vault folder"
              className="rounded-md border border-border px-2 py-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Folder className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            </button>
          </div>
          <button
            type="button"
            onClick={() => void exportObsidian()}
            disabled={busy || (pageRangeText.trim() !== '' && options.pageRange === null)}
            className="flex w-full items-center justify-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-sm text-accent-foreground transition-opacity disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            Write the notes
          </button>
        </section>

        {/* Evernote (954). */}
        <section aria-label="Evernote" className="space-y-2">
          <h3 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <NotebookPen className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            Evernote
          </h3>
          <p className="text-xs text-muted-foreground">
            An .enex file — Evernote&apos;s own XML — that Evernote and anything else that reads
            ENEX opens.
          </p>
          <div className="flex gap-2">
            <input
              type="text"
              value={enexPath}
              onChange={(event) => setEnexPath(event.target.value)}
              placeholder="The .enex file"
              aria-label="The file the Evernote notes go into"
              className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1.5 text-sm"
            />
            <button
              type="button"
              onClick={() => void chooseEnex()}
              aria-label="Choose the Evernote file"
              title="Choose the Evernote file"
              className="rounded-md border border-border px-2 py-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <FileText className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            </button>
          </div>
          <button
            type="button"
            onClick={() => void exportEnex()}
            disabled={busy || (pageRangeText.trim() !== '' && options.pageRange === null)}
            className="flex w-full items-center justify-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-sm text-accent-foreground transition-opacity disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            Write the Evernote file
          </button>
        </section>

        {/* The sheet (955). */}
        <section aria-label="Annotations only" className="space-y-2">
          <h3 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <Printer className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            Annotations only
          </h3>
          <p className="text-xs text-muted-foreground">
            A sheet of the marks without the pages: what each one says and where it is.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void showSheet()}
              disabled={busy}
              className="flex-1 rounded-md border border-border px-3 py-1.5 text-sm transition-colors hover:bg-muted disabled:opacity-40"
            >
              Show the sheet
            </button>
            <button
              type="button"
              onClick={printSheet}
              disabled={sheet === null}
              aria-label="Print the sheet"
              title="Print the sheet"
              className="rounded-md border border-border px-2 py-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
            >
              <Printer className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            </button>
          </div>
          {sheet !== null && (
            <pre className="interop-sheet" aria-label="The sheet of marks">
              {sheet}
            </pre>
          )}
        </section>

        {/* Text into a PDF (960, 961). */}
        <section aria-label="Plain text to PDF" className="space-y-2">
          <h3 className="text-xs font-medium text-muted-foreground">Plain text to PDF</h3>
          <label className="block text-xs text-muted-foreground" htmlFor="interop-text-kind">
            The text is
          </label>
          <select
            id="interop-text-kind"
            value={textIsMarkdown ? 'markdown' : 'plain'}
            onChange={(event) => setTextIsMarkdown(event.target.value === 'markdown')}
            className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm"
          >
            <option value="plain">Plain text</option>
            <option value="markdown">Markdown</option>
          </select>
          <label className="block text-xs text-muted-foreground" htmlFor="interop-text">
            The text
          </label>
          <textarea
            id="interop-text"
            value={plainText}
            onChange={(event) => setPlainText(event.target.value)}
            rows={5}
            className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm"
          />
          <div className="flex gap-2">
            <input
              type="text"
              value={pdfPath}
              onChange={(event) => setPdfPath(event.target.value)}
              placeholder="The PDF file"
              aria-label="The file the PDF goes into"
              className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1.5 text-sm"
            />
            <button
              type="button"
              onClick={() => void choosePdf()}
              aria-label="Choose the PDF file"
              title="Choose the PDF file"
              className="rounded-md border border-border px-2 py-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <FileText className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            </button>
          </div>
          <button
            type="button"
            onClick={() => void writePdf()}
            disabled={busy}
            className="flex w-full items-center justify-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-sm text-accent-foreground transition-opacity disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            Write the PDF
          </button>
          {importReport !== null && (
            <p className="text-xs text-muted-foreground">
              {importReport.pages} pages · {importReport.lines} lines of text
            </p>
          )}
        </section>

        {/* The plugin API (975). */}
        <section aria-label="Plugin API" className="space-y-2">
          <h3 className="text-xs font-medium text-muted-foreground">Plugin API</h3>
          {api === null ? (
            <p className="text-sm text-muted-foreground">The surface is not available.</p>
          ) : (
            <>
              <p className="text-xs text-muted-foreground">
                {api.commands.length} commands a plugin may call · version {api.version}
              </p>
              <ul className="space-y-1">
                {api.commands.map((command) => (
                  <li key={command.name} className="rounded-md border border-border p-2 text-sm">
                    <p className="font-mono text-xs">{command.name}</p>
                    <p className="text-xs text-muted-foreground">{command.summary}</p>
                  </li>
                ))}
              </ul>
              <p className="text-xs font-medium text-muted-foreground">{api.sample.name}</p>
              <p className="text-xs text-muted-foreground">{api.sample.summary}</p>
              <pre className="interop-code" aria-label="The worked example">
                {api.sample.code}
              </pre>
            </>
          )}
        </section>

        {/* What came of it. */}
        {report !== null && (
          <section aria-label="The result" role="status" className="interop-print-hide">
            <div className="rounded-md border border-border bg-elevated p-3 text-sm">
              <p className="font-medium">
                {report.files.length} {report.files.length === 1 ? 'file' : 'files'} written ·{' '}
                {report.marks} {report.marks === 1 ? 'mark' : 'marks'}
              </p>
              <ul className="mt-1 space-y-0.5">
                {report.files.map((file) => (
                  <li key={file} className="break-all text-xs text-muted-foreground">
                    {file}
                  </li>
                ))}
              </ul>
              {report.skipped.map((issue) => (
                <p key={issue.subject} className="interop-issue mt-1 text-xs text-muted-foreground">
                  {issue.subject}: {issue.reason}
                </p>
              ))}
            </div>
          </section>
        )}

        {error !== null && (
          <p role="alert" className="interop-print-hide text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    </aside>
  );
}

/** The message of a failure. */
function message(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

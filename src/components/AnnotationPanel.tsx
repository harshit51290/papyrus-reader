import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import {
  ChevronDown,
  ChevronRight,
  Download,
  Eraser,
  FileText,
  Highlighter,
  List,
  Minus,
  PenLine,
  Pencil,
  Plus,
  Quote,
  RotateCcw,
  Search,
  Square,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAnnotations, DEFAULT_QUERY, type AnnotationQuery } from '@/store/annotations';
import {
  ANNOTATION_SORT_LABELS,
  ANNOTATION_TYPE_LABELS,
  MARK_TYPES,
  BUILT_IN_STAMPS,
  DEFAULT_HIGHLIGHT_COLOR,
  isLive,
  type Annotation,
  type AnnotationSort,
  type AnnotationType,
  type Layer,
  type Signature,
  type Stamp,
} from '@/lib/annotations';
import { HIGHLIGHTER_WIDTH, NO_TOOL, PEN_WIDTHS, type InkTool } from '@/lib/ink';
import {
  annotationsAreEphemeral,
  annotationBurnIn,
  annotationDeleteSignature,
  annotationExportClean,
  annotationExportXfdf,
  annotationImportXfdf,
  annotationLayers,
  annotationSaveSignature,
  annotationSignatures,
  exportAnnotationsMarkdown,
} from '@/lib/api';
import { paletteFor } from '@/lib/colorblind';
import { useAccessibility } from '@/store/accessibility';
import { documentProperties } from '@/lib/readerToolsApi';
import {
  extractMarginReview,
  highlightsDocument,
  liveHighlights,
  quotesFromHighlights,
} from '@/lib/highlightExport';
import { CitationButtons } from '@/components/CitationButtons';

/**
 * Copy the Markdown failed: a toast that says *why* beats a button that
 * silently did nothing. Reached on an insecure origin or with no clipboard
 * permission, which is a real configuration, not an edge case.
 */
async function copyOrComplain(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${label} copied`);
  } catch {
    toast.error('Could not reach the clipboard');
  }
}

export interface AnnotationPanelProps {
  /** The open document, or null when the library is showing. */
  documentId: string | null;
  /** Title of the open document, for the export heading (502). */
  documentTitle: string;
  /** Called with a page to jump to (feature 484). */
  onNavigate: (page: number) => void;
  /**
   * Called when a panel row is hovered or opened, so the page can outline its
   * mark (feature 485). Pass null on blur.
   */
  onSelect: (id: string | null) => void;
  onClose: () => void;
  /**
   * The drawing tool the reader has chosen (features 461–474).
   *
   * The tool lives with the page rather than in the panel, because it is the
   * page that has to behave differently while it is in force: with a pen
   * chosen, the page stops passing pointers to the text layer.
   */
  tool?: InkTool;
  /** Called with the tool the reader picked. */
  onToolChange?: (tool: InkTool) => void;
  /** The layers the reader has hidden (feature 479). */
  hiddenLayers?: string[];
  /** Called when a layer is shown or hidden. */
  onToggleLayer?: (layer: string) => void;
}

/**
 * The annotation list (features 480-486, 497-507).
 *
 * Grouped by page rather than a flat list. A reader's relationship to their
 * highlights is "page 40 has three of them", and a flat list sorted by date
 * scatters that. It also makes the grouping the sort key for free: choosing a
 * different sort changes the order of the *groups*.
 *
 * Editing a note is inline and saves as the reader types (debounced), and on blur rather than on a Save button: a
 * note is a sentence, and a Save button turns a sentence into a form.
 */
export function AnnotationPanel({
  documentId,
  documentTitle,
  onNavigate,
  onSelect,
  onClose,
  tool = NO_TOOL,
  onToolChange,
  hiddenLayers = [],
  onToggleLayer,
}: AnnotationPanelProps) {
  /**
   * The eight highlight colours, from the palette the reader chose.
   *
   * Feature 842: the colourblind-safe palette is a second set of eight, chosen
   * so every pair stays distinguishable after being simulated for
   * deuteranopia, protanopia and tritanopia. The two sets carry the same eight
   * names in the same order, so an existing annotation can be remapped by
   * position rather than by name.
   */
  const colorblindSafe = useAccessibility((state) => state.colorblindSafePalette);
  const palette = useMemo(() => paletteFor(colorblindSafe), [colorblindSafe]);
  const {
    annotations,
    filtered,
    tags,
    trashedCount,
    loading,
    query,
    setQuery,
    scheduleContentSave,
    flushContentSave,
    cancelContentSave,
    recolor,
    trash,
    restore,
    destroy,
  } = useAnnotations(documentId);

  /**
   * The document's author, for the per-row citation buttons (feature 507).
   *
   * `null` until the properties land; the empty string when they could not be
   * read or the file carries none — the citation then says whose work it is
   * honestly ("Unknown") instead of inventing one. The year is always null:
   * PDF metadata carries no publication year.
   */
  const [citationAuthor, setCitationAuthor] = useState('');
  useEffect(() => {
    if (!documentId) {
      setCitationAuthor('');
      return;
    }
    let cancelled = false;
    documentProperties({ documentId })
      .then((properties) => {
        if (!cancelled) setCitationAuthor(properties.author.trim());
      })
      .catch(() => {
        if (!cancelled) setCitationAuthor('');
      });
    return () => {
      cancelled = true;
    };
  }, [documentId]);

  /** How many live highlights a copy action would include. */
  const highlightCount = useMemo(() => liveHighlights(annotations).length, [annotations]);

  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());

  // ── The drawing tools (features 461–474) ─────────────────────────────

  /** The pen's colour, shared by every tool that draws in a colour. */
  const [inkColor, setInkColor] = useState<string>(DEFAULT_HIGHLIGHT_COLOR);
  /** The pen's width, as a fraction of the page. */
  const [inkWidth, setInkWidth] = useState<number>(PEN_WIDTHS[1].value);

  /**
   * The layers the document has, and how many marks each holds.
   *
   * Loaded rather than derived from the listing: the panel's listing is
   * filtered, so a layer whose marks are all filtered out would disappear
   * from a derived list — and a layer the reader cannot see is a layer they
   * cannot switch back on.
   */
  const [layers, setLayers] = useState<Layer[]>([]);
  /** The layer the listing is filtered to, or null for all of them. */
  const [layerFilter, setLayerFilter] = useState<string | null>(null);
  /** The reader's saved signatures. */
  const [signatures, setSignatures] = useState<Signature[]>([]);

  /**
   * Whether the panel is still on screen.
   *
   * A lookup that answers after the reader has closed the panel must not write
   * to a component that is no longer there — and in a test it must not write
   * outside the test's own act(), which is what a late answer amounts to.
   */
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refreshLayers = useCallback(() => {
    if (!documentId) {
      setLayers([]);
      return;
    }
    void annotationLayers(documentId)
      .then((found) => {
        if (mounted.current) setLayers(found);
      })
      .catch(() => {
        // A browser preview has no backend to ask, and the list is already
        // empty. Writing to it again would be a change of nothing.
      });
  }, [documentId]);

  const refreshSignatures = useCallback(() => {
    void annotationSignatures()
      .then((found) => {
        if (mounted.current) setSignatures(found);
      })
      .catch(() => {
        // As above: there are no signatures to report, and the list is empty.
      });
  }, []);

  useEffect(() => {
    refreshLayers();
  }, [refreshLayers]);

  useEffect(() => {
    refreshSignatures();
  }, [refreshSignatures]);

  const chooseTool = (next: InkTool) => onToolChange?.(next);

  /**
   * Feature 492: reads an XFDF file the reader picked.
   *
   * The file is read as text in the browser rather than handed to the backend
   * as a path: the backend has no idea where the reader's files are, and
   * sending a path over IPC would be sending the reader's filesystem layout
   * to the backend for no reason.
   */
  const importXfdf = async (file: File) => {
    if (!documentId) return;
    try {
      const xfdf = await file.text();
      const report = await annotationImportXfdf(documentId, xfdf);
      toast.success(
        `Imported ${report.imported} ${report.imported === 1 ? 'mark' : 'marks'}` +
          (report.skipped.length > 0 ? `, skipped ${report.skipped.length}` : ''),
      );
      refreshLayers();
    } catch (e) {
      toast.error(message(e));
    }
  };

  /** Feature 491: the document's marks as an XFDF file. */
  const exportXfdf = async () => {
    if (!documentId) return;
    try {
      const xfdf = await annotationExportXfdf(documentId);
      await copyOrComplain(xfdf, 'XFDF');
    } catch (e) {
      toast.error(message(e));
    }
  };

  /** Feature 493: the marks flattened into a copy of the document. */
  const burnIn = async () => {
    if (!documentId) return;
    try {
      const output = await askForPdfPath('Marked copy');
      if (!output) return;
      const report = await annotationBurnIn(documentId, output);
      toast.success(
        `Flattened ${report.burned} ${report.burned === 1 ? 'mark' : 'marks'}` +
          (report.skipped.length > 0 ? `, ${report.skipped.length} could not be` : ''),
      );
    } catch (e) {
      toast.error(message(e));
    }
  };

  /** Feature 494: a copy of the document without the marks. */
  const exportClean = async () => {
    if (!documentId) return;
    try {
      const output = await askForPdfPath('Clean copy');
      if (!output) return;
      await annotationExportClean(documentId, output);
      toast.success('Exported a clean copy');
    } catch (e) {
      toast.error(message(e));
    }
  };

  /** Feature 473: keeps a signature the reader drew, to stamp again. */
  const saveSignature = async (name: string, pngBase64: string) => {
    try {
      await annotationSaveSignature(name, pngBase64);
      refreshSignatures();
      toast.success('Signature saved');
    } catch (e) {
      toast.error(message(e));
    }
  };

  /** Feature 473: forgets a signature. */
  const deleteSignature = async (id: string) => {
    try {
      await annotationDeleteSignature(id);
      refreshSignatures();
    } catch (e) {
      toast.error(message(e));
    }
  };

  /**
   * The listing as page groups.
   *
   * `filtered` arrives already ordered, so a plain adjacent-diff groups it in the
   * sort order the reader chose without this needing to know the rules. The
   * layer filter is applied here rather than in the store: a layer is a view
   * over the listing, and the store's own query is about types, colours and
   * text.
   */
  const groups = useMemo(() => {
    const listed =
      layerFilter === null ? filtered : filtered.filter((a) => a.layer === layerFilter);
    const out: { page: number; items: Annotation[] }[] = [];
    for (const annotation of listed) {
      const last = out[out.length - 1];
      if (last && last.page === annotation.page_number) last.items.push(annotation);
      else out.push({ page: annotation.page_number, items: [annotation] });
    }
    return out;
  }, [filtered, layerFilter]);

  const showingTrash = query.includeDeleted === true;

  const toggleGroup = (page: number) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(page)) next.delete(page);
      else next.add(page);
      return next;
    });

  const set = <K extends keyof AnnotationQuery>(key: K, value: AnnotationQuery[K]) =>
    setQuery({ ...query, [key]: value });

  /** Feature 487: recolour every highlight in the listing at once. */
  const recolorAll = async (color: string) => {
    const ids = filtered.map((a) => a.id);
    if (ids.length === 0) return;
    try {
      const changed = await recolor(ids, color);
      toast.success(`${changed} ${changed === 1 ? 'annotation' : 'annotations'} recoloured`);
    } catch (e) {
      toast.error(message(e));
    }
  };

  /** Feature 502: the whole document's highlights as Markdown. */
  const exportMarkdown = async () => {
    if (!documentId) return;
    try {
      const markdown = await exportAnnotationsMarkdown(documentId, documentTitle);
      await copyOrComplain(markdown, 'Highlights');
    } catch (e) {
      toast.error(message(e));
    }
  };

  /** Feature 503: the highlights as a page-by-page review outline. */
  const copyMarginReview = async () => {
    await copyOrComplain(extractMarginReview(annotations), 'Margin review outline');
  };

  /** Feature 504: the highlights as a standalone Markdown document. */
  const copyNewDocument = async () => {
    await copyOrComplain(highlightsDocument(annotations, { title: documentTitle }), 'Highlights');
  };

  /** Feature 505: every highlight as a blockquote, with page numbers. */
  const copyQuotes = async () => {
    await copyOrComplain(quotesFromHighlights(annotations, { withPageNumbers: true }), 'Quotes');
  };

  const removeOne = async (id: string) => {
    try {
      await trash(id);
      onSelect?.(null);
      toast('Moved to trash', {
        // Feature 497, one click away.
        icon: (
          <button
            type="button"
            onClick={() => void restore(id)}
            className="ml-2 inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-xs hover:bg-muted"
          >
            <RotateCcw className="h-3 w-3" aria-hidden />
            Undo
          </button>
        ),
      });
    } catch (e) {
      toast.error(message(e));
    }
  };

  return (
    <aside
      aria-label="Annotations"
      className="panel-surface flex w-80 shrink-0 flex-col overflow-hidden border-l border-border bg-surface"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
        <h2 className="text-sm font-medium">Annotations</h2>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={exportMarkdown}
            aria-label="Copy all highlights as Markdown"
            title="Copy all highlights as Markdown"
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Download className="h-4 w-4" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => void copyMarginReview()}
            disabled={highlightCount === 0}
            aria-label="Copy margin review outline"
            title="Copy margin review outline"
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          >
            <List className="h-4 w-4" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => void copyNewDocument()}
            disabled={highlightCount === 0}
            aria-label="Copy all highlights as a new document"
            title="Copy highlights as a new Markdown document"
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          >
            <FileText className="h-4 w-4" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => void copyQuotes()}
            disabled={highlightCount === 0}
            aria-label="Copy all highlights as quotes"
            title="Copy highlights as quotes with page numbers"
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Quote className="h-4 w-4" aria-hidden />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close annotations panel"
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </div>

      {/* Feature 501. */}
      <div className="border-b border-border px-3 py-2">
        <label className="relative block">
          <span className="sr-only">Search annotations</span>
          <Search
            className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <input
            type="search"
            value={query.text ?? ''}
            onChange={(e) => set('text', e.target.value)}
            placeholder="Search highlights…"
            className="w-full rounded-md border border-border bg-background py-1 pl-7 pr-2 text-xs text-foreground placeholder:text-muted-foreground"
          />
        </label>
      </div>

      {/* Features 481–483, 500. */}
      <div className="flex items-center gap-1.5 border-b border-border px-3 py-1.5">
        <FilterSelect
          label="Sort"
          value={query.sort ?? DEFAULT_QUERY.sort}
          onChange={(v) => set('sort', v as AnnotationSort)}
          options={(Object.keys(ANNOTATION_SORT_LABELS) as AnnotationSort[]).map((k) => [
            k,
            ANNOTATION_SORT_LABELS[k],
          ])}
        />
        <FilterSelect
          label="Type"
          value={query.type ?? 'all'}
          onChange={(v) => set('type', v as AnnotationType | 'all')}
          options={[
            ['all', 'All types'],
            ...MARK_TYPES.map((t) => [t, ANNOTATION_TYPE_LABELS[t]] as [string, string]),
          ]}
        />
        {tags.length > 0 && (
          <FilterSelect
            label="Tag"
            value={query.tag ?? 'all'}
            onChange={(v) => set('tag', v)}
            options={[['all', 'All tags'], ...tags.map((t) => [t, t] as [string, string])]}
          />
        )}
      </div>

      {/* Feature 452: colour as a filter *and* as a batch recolour target. */}
      <div className="flex items-center gap-1 border-b border-border px-3 py-1.5">
        <span className="text-[10px] uppercase tracking-wide text-muted-foreground">Colour</span>
        <button
          type="button"
          onClick={() => set('color', 'all')}
          aria-pressed={query.color === 'all'}
          className={[
            'rounded px-1.5 py-0.5 text-[10px]',
            query.color === 'all'
              ? 'bg-accent/15 text-accent'
              : 'text-muted-foreground hover:text-foreground',
          ].join(' ')}
        >
          All
        </button>
        {palette.map((preset) => (
          <button
            key={preset.value}
            type="button"
            title={`${preset.name} — click to filter, shift-click to recolour all`}
            aria-label={`Filter by ${preset.name}`}
            aria-pressed={query.color === preset.value}
            onClick={(e) => {
              // Shift-click as the batch action rather than a second control:
              // recolouring everything in view is rare and destructive enough to
              // warrant being deliberate, but it does not warrant its own button.
              if (e.shiftKey) void recolorAll(preset.value);
              else set('color', query.color === preset.value ? 'all' : preset.value);
            }}
            style={{ backgroundColor: preset.value }}
            className={[
              'h-3.5 w-3.5 rounded transition-transform hover:scale-125',
              query.color === preset.value ? 'ring-2 ring-foreground ring-offset-1' : '',
            ].join(' ')}
          />
        ))}
      </div>

      {/* Features 461–474: the drawing tools. */}
      <div className="border-b border-border px-3 py-2">
        <div className="mb-1 flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-wide text-muted-foreground">Tools</span>
          {tool.kind !== 'none' && (
            <button
              type="button"
              onClick={() => chooseTool(NO_TOOL)}
              className="rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
            >
              Stop drawing
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <ToolButton
            label="Pen"
            active={tool.kind === 'pen'}
            onClick={() => chooseTool({ kind: 'pen', color: inkColor, width: inkWidth })}
          >
            <PenLine className="h-3.5 w-3.5" aria-hidden />
          </ToolButton>
          <ToolButton
            label="Highlighter"
            active={tool.kind === 'highlighter'}
            onClick={() =>
              chooseTool({ kind: 'highlighter', color: inkColor, width: HIGHLIGHTER_WIDTH })
            }
          >
            <Highlighter className="h-3.5 w-3.5" aria-hidden />
          </ToolButton>
          <ToolButton
            label="Eraser"
            active={tool.kind === 'eraser'}
            onClick={() => chooseTool({ kind: 'eraser', width: 0.01 })}
          >
            <Eraser className="h-3.5 w-3.5" aria-hidden />
          </ToolButton>
          <ToolButton
            label="Rectangle"
            active={tool.kind === 'shape' && tool.shape === 'rectangle'}
            onClick={() =>
              chooseTool({ kind: 'shape', shape: 'rectangle', color: inkColor, width: inkWidth })
            }
          >
            <Square className="h-3.5 w-3.5" aria-hidden />
          </ToolButton>
          <ToolButton
            label="Ellipse"
            active={tool.kind === 'shape' && tool.shape === 'ellipse'}
            onClick={() =>
              chooseTool({ kind: 'shape', shape: 'ellipse', color: inkColor, width: inkWidth })
            }
          >
            <div className="h-3 w-3.5 rounded-full border border-current" aria-hidden />
          </ToolButton>
          <ToolButton
            label="Line"
            active={tool.kind === 'shape' && tool.shape === 'line'}
            onClick={() =>
              chooseTool({ kind: 'shape', shape: 'line', color: inkColor, width: inkWidth })
            }
          >
            <Minus className="h-3.5 w-3.5" aria-hidden />
          </ToolButton>
          <ToolButton
            label="Arrow"
            active={tool.kind === 'shape' && tool.shape === 'arrow'}
            onClick={() =>
              chooseTool({ kind: 'shape', shape: 'arrow', color: inkColor, width: inkWidth })
            }
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
          </ToolButton>
          <ToolButton
            label="Text box"
            active={tool.kind === 'text_box'}
            onClick={() => chooseTool({ kind: 'text_box', color: inkColor })}
          >
            <Type className="h-3.5 w-3.5" aria-hidden />
          </ToolButton>
          <ToolButton
            label="Date and time"
            active={tool.kind === 'datetime'}
            onClick={() => chooseTool({ kind: 'datetime', color: inkColor })}
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden />
          </ToolButton>
        </div>

        {/* The pen's colour and width, shared by the tools that draw in one. */}
        <div className="mt-1.5 flex items-center gap-1">
          {palette.map((preset) => (
            <button
              key={preset.value}
              type="button"
              aria-label={`Draw in ${preset.name}`}
              title={preset.name}
              aria-pressed={inkColor === preset.value}
              onClick={() => setInkColor(preset.value)}
              style={{ backgroundColor: preset.value }}
              className={[
                'h-3.5 w-3.5 rounded transition-transform hover:scale-125',
                inkColor === preset.value ? 'ring-2 ring-foreground ring-offset-1' : '',
              ].join(' ')}
            />
          ))}
          <select
            value={inkWidth}
            onChange={(e) => setInkWidth(Number(e.target.value))}
            aria-label="Pen width"
            className="ml-auto rounded border border-border bg-background px-1 py-0.5 text-[11px] text-foreground"
          >
            {PEN_WIDTHS.map((width) => (
              <option key={width.name} value={width.value}>
                {width.name}
              </option>
            ))}
          </select>
        </div>

        {/* Features 470–472: the stamps. */}
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          {BUILT_IN_STAMPS.map((stamp) => (
            <StampButton
              key={stamp.kind === 'text' ? stamp.text : 'image'}
              stamp={stamp}
              active={tool.kind === 'stamp' && sameStamp(tool.stamp, stamp)}
              onClick={() => chooseTool({ kind: 'stamp', stamp, color: inkColor })}
            />
          ))}
          {signatures.map((signature) => (
            <button
              key={signature.id}
              type="button"
              aria-label={`Sign with “${signature.name}”`}
              title={signature.name}
              aria-pressed={tool.kind === 'signature' && tool.signature.id === signature.id}
              onClick={() => chooseTool({ kind: 'signature', signature, color: inkColor })}
              className={[
                'rounded border px-1.5 py-0.5 text-[10px]',
                tool.kind === 'signature' && tool.signature.id === signature.id
                  ? 'border-accent bg-accent/10 text-accent'
                  : 'border-border text-muted-foreground hover:text-foreground',
              ].join(' ')}
            >
              {signature.name}
            </button>
          ))}
        </div>
      </div>

      {/* Features 477–479: the layers. */}
      {layers.length > 0 && (
        <div className="border-b border-border px-3 py-2">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
              Layers
            </span>
            {layerFilter !== null && (
              <button
                type="button"
                onClick={() => setLayerFilter(null)}
                className="rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
              >
                Show all
              </button>
            )}
          </div>
          <ul>
            {layers.map((layer) => {
              const hidden = hiddenLayers.includes(layer.name);
              return (
                <li key={layer.name} className="flex items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setLayerFilter(layerFilter === layer.name ? null : layer.name)}
                    aria-pressed={layerFilter === layer.name}
                    className={[
                      'flex-1 truncate rounded px-1.5 py-0.5 text-left',
                      layerFilter === layer.name
                        ? 'bg-accent/15 text-accent'
                        : 'text-foreground hover:bg-muted',
                    ].join(' ')}
                  >
                    {layer.name || 'Default'}
                  </button>
                  <span className="tabular-nums text-muted-foreground">{layer.count}</span>
                  <button
                    type="button"
                    aria-label={
                      hidden
                        ? `Show the ${layer.name || 'default'} layer`
                        : `Hide the ${layer.name || 'default'} layer`
                    }
                    title={hidden ? 'Show' : 'Hide'}
                    onClick={() => onToggleLayer?.(layer.name)}
                    className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    {hidden ? (
                      <ChevronRight className="h-3 w-3" aria-hidden />
                    ) : (
                      <ChevronDown className="h-3 w-3" aria-hidden />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Features 491–494: the file formats. */}
      <div className="flex items-center gap-1 border-b border-border px-3 py-1.5">
        <span className="text-[10px] uppercase tracking-wide text-muted-foreground">File</span>
        <button
          type="button"
          onClick={exportXfdf}
          className="rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
        >
          Export XFDF
        </button>
        <label className="cursor-pointer rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground">
          Import XFDF
          <input
            type="file"
            accept=".xfdf,application/vnd.adobe.xfdf,text/xml"
            aria-label="Import XFDF annotations"
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void importXfdf(file);
              e.target.value = '';
            }}
          />
        </label>
        <button
          type="button"
          onClick={burnIn}
          className="rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
        >
          Flatten
        </button>
        <button
          type="button"
          onClick={exportClean}
          className="rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
        >
          Clean copy
        </button>
      </div>

      {/* Feature 473: the signature pad, and the signatures already saved. */}
      {signatures.length > 0 && (
        <div className="border-b border-border px-3 py-1.5">
          <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
            Saved signatures
          </span>
          <ul className="mt-1">
            {signatures.map((signature) => (
              <li key={signature.id} className="flex items-center gap-1.5 text-[11px]">
                <span className="min-w-0 flex-1 truncate text-foreground">{signature.name}</span>
                <button
                  type="button"
                  aria-label={`Delete the signature “${signature.name}”`}
                  title="Delete"
                  onClick={() => void deleteSignature(signature.id)}
                  className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-destructive"
                >
                  <Trash2 className="h-3 w-3" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <SignaturePad onSave={(name, data) => void saveSignature(name, data)} />

      {/* Feature 497: the trash is a view, not a separate place. */}
      <div className="flex items-center gap-2 border-b border-border px-3 py-1.5 text-xs">
        <button
          type="button"
          onClick={() => set('includeDeleted', !showingTrash)}
          aria-pressed={showingTrash}
          // The count lives outside the button's own text, so the accessible
          // name can say what the control *does* while the visible label stays
          // the word "Trash" — which is what the label-in-name rule requires.
          aria-label="Toggle trash view"
          className={[
            'flex items-center gap-1 rounded px-1.5 py-0.5',
            showingTrash
              ? 'bg-accent/15 text-accent'
              : 'text-muted-foreground hover:text-foreground',
          ].join(' ')}
        >
          <Trash2 className="h-3 w-3" aria-hidden />
          Trash
        </button>
        {trashedCount > 0 && (
          <span className="tabular-nums text-muted-foreground">{trashedCount}</span>
        )}
      </div>

      <div className="scrollbar-slim min-h-0 flex-1 overflow-y-auto">
        {annotationsAreEphemeral() && (
          <p className="border-b border-border px-3 py-1.5 text-[11px] text-muted-foreground">
            Highlights in this preview are kept for the session only — they are saved in the desktop
            app.
          </p>
        )}

        {loading && <p className="px-3 py-3 text-xs text-muted-foreground">Loading…</p>}

        {!loading && filtered.length === 0 && (
          <p className="px-3 py-3 text-xs text-muted-foreground">
            {showingTrash
              ? 'The trash is empty.'
              : 'No highlights yet. Select text and press the pen.'}
          </p>
        )}

        {groups.map((group) => {
          const isCollapsed = collapsed.has(group.page);
          return (
            <section key={group.page}>
              <h3>
                <button
                  type="button"
                  onClick={() => toggleGroup(group.page)}
                  aria-expanded={!isCollapsed}
                  className="flex w-full items-center gap-1.5 border-b border-border bg-muted/40 px-3 py-1 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
                >
                  {isCollapsed ? (
                    <ChevronRight className="h-3 w-3" aria-hidden />
                  ) : (
                    <ChevronDown className="h-3 w-3" aria-hidden />
                  )}
                  Page {group.page}
                  <span className="ml-auto tabular-nums">{group.items.length}</span>
                </button>
              </h3>

              {!isCollapsed && (
                <ul>
                  {group.items.map((annotation) => (
                    <li key={annotation.id} className="border-b border-border-subtle">
                      <AnnotationRow
                        annotation={annotation}
                        onNavigate={onNavigate}
                        onSelect={onSelect}
                        onTrash={removeOne}
                        onRestore={restore}
                        onDestroy={destroy}
                        citationAuthor={citationAuthor}
                        onAutoSave={scheduleContentSave}
                        onFlushAutoSave={flushContentSave}
                        onCancelAutoSave={cancelContentSave}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </aside>
  );
}

/**
 * One annotation: its passage, its note, and the controls to change either.
 *
 * The note is a textarea with debounced auto-save (feature 495) that also saves on blur. `onKeyDown` stops Enter from
 * inserting a newline only when the reader holds a modifier — a note can be more
 * than one line, and blocking plain Enter would be a small trap.
 */
function AnnotationRow({
  annotation,
  onNavigate,
  onSelect,
  onTrash,
  onRestore,
  onDestroy,
  citationAuthor,
  onAutoSave,
  onFlushAutoSave,
  onCancelAutoSave,
}: {
  annotation: Annotation;
  onNavigate: (page: number) => void;
  onSelect: (id: string | null) => void;
  onTrash: (id: string) => Promise<void>;
  onRestore: (id: string) => Promise<unknown>;
  onDestroy: (id: string) => Promise<void>;
  /** The document's author, for the citation buttons (feature 507). */
  citationAuthor: string;
  /** Debounced auto-save for the note body (feature 495). */
  onAutoSave: (id: string, content: string) => void;
  /** Flushes a pending auto-save (blur, document close). */
  onFlushAutoSave: (id: string) => void;
  /** Drops a pending auto-save (Escape abandoned the edit). */
  onCancelAutoSave: (id: string) => void;
}) {
  const [note, setNote] = useState(annotation.content);
  const trashed = !isLive(annotation);

  /**
   * Set when the reader abandons an edit with Escape.
   *
   * Escape reverts the *text* and then blurs the field — and the blur is what
   * commits it. Without this flag the commit runs against the value the field
   * held a moment ago and saves the very text the reader just discarded.
   *
   * A ref rather than state: it has to be readable inside the blur handler in
   * the same tick, before any re-render.
   */
  const discarding = useRef(false);

  // Re-sync when the annotation content changes externally while not editing.
  useEffect(() => {
    if (document.activeElement?.tagName !== 'TEXTAREA') {
      setNote(annotation.content);
    }
  }, [annotation.id, annotation.content]);

  const commitNote = () => {
    if (discarding.current) {
      discarding.current = false;
      // Escape abandoned the sentence: the pending auto-save must not land.
      onCancelAutoSave(annotation.id);
      return;
    }
    if (note === annotation.content) {
      // Nothing to save; drop any stale pending auto-save from an earlier burst.
      onCancelAutoSave(annotation.id);
      return;
    }
    // The blur path saves now instead of waiting out the debounce.
    onFlushAutoSave(annotation.id);
  };

  return (
    <div
      className={['px-3 py-2', trashed ? 'opacity-60' : ''].join(' ')}
      onMouseEnter={() => !trashed && onSelect?.(annotation.id)}
      onMouseLeave={() => onSelect?.(null)}
    >
      <button
        type="button"
        onClick={() => {
          onNavigate(annotation.page_number);
          onSelect?.(annotation.id);
        }}
        className="line-clamp-3 w-full text-left text-xs text-foreground hover:underline"
      >
        <span
          aria-hidden
          className="mr-1.5 inline-block h-2.5 w-1 rounded-sm align-middle"
          style={{ backgroundColor: annotation.color }}
        />
        {annotation.selected_text || 'Highlight'}
      </button>

      {annotation.tags.length > 0 && (
        <p className="mt-1 flex flex-wrap gap-1">
          {annotation.tags.map((tag) => (
            <span
              key={tag}
              className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
            >
              {tag}
            </span>
          ))}
        </p>
      )}

      {!trashed && (
        <textarea
          value={note}
          // The passage, not just the page: a page often carries several
          // highlights, and three fields all labelled "Note on page 12" tell the
          // reader nothing about which is which.
          aria-label={`Note on the highlight “${excerpt(annotation.selected_text)}” on page ${annotation.page_number}`}
          placeholder="Add a note…"
          rows={2}
          onChange={(e) => {
            setNote(e.target.value);
            // Feature 495: typing auto-saves once the reader pauses.
            onAutoSave(annotation.id, e.target.value);
          }}
          onBlur={commitNote}
          onKeyDown={(e) => {
            // Escape reverts rather than saving: a reader who changed their mind
            // mid-sentence should not have to remember what they typed.
            if (e.key === 'Escape') {
              e.stopPropagation();
              discarding.current = true;
              // Feature 495: drop the pending auto-save — it holds what Escape discards.
              onCancelAutoSave(annotation.id);
              setNote(annotation.content);
              (e.target as HTMLTextAreaElement).blur();
            }
          }}
          className="mt-1.5 w-full resize-y rounded-md border border-border bg-background px-2 py-1 text-[11px] text-foreground placeholder:text-muted-foreground"
        />
      )}

      {trashed && annotation.content.length > 0 && (
        <p className="mt-1 text-[11px] italic text-muted-foreground">{annotation.content}</p>
      )}

      {!trashed &&
        (annotation.annotation_type === 'highlight' ||
          annotation.annotation_type === 'highlighter') && (
          <div className="mt-1.5 flex items-center gap-1">
            <span className="text-[10px] text-muted-foreground">Cite:</span>
            <CitationButtons author={citationAuthor} year={null} page={annotation.page_number} />
          </div>
        )}

      <div className="mt-1.5 flex items-center gap-1">
        {trashed ? (
          <>
            <RowButton onClick={() => void onRestore(annotation.id)} label="Restore">
              <RotateCcw className="h-3 w-3" aria-hidden />
            </RowButton>
            <RowButton
              onClick={() => void onDestroy(annotation.id)}
              label="Delete permanently"
              destructive
            >
              <Trash2 className="h-3 w-3" aria-hidden />
            </RowButton>
          </>
        ) : (
          <RowButton onClick={() => void onTrash(annotation.id)} label="Move to trash" destructive>
            <Trash2 className="h-3 w-3" aria-hidden />
          </RowButton>
        )}
      </div>
    </div>
  );
}

/**
 * Asks the reader where to write a PDF.
 *
 * The path comes from the reader's own save dialog rather than from a text
 * field: a path typed by hand is a path with a typo in it, and a file written
 * to the wrong place is a file the reader cannot find.
 */
async function askForPdfPath(defaultName: string): Promise<string | null> {
  const chosen = await save({
    defaultPath: `${defaultName}.pdf`,
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  return typeof chosen === 'string' ? chosen : null;
}

/** Whether two stamps are the same stamp. */
function sameStamp(a: Stamp, b: Stamp): boolean {
  if (a.kind === 'text' && b.kind === 'text') return a.text === b.text;
  if (a.kind === 'image' && b.kind === 'image') return a.data === b.data;
  return false;
}

/** A tool button: an icon, a name for the reader, and a pressed state. */
function ToolButton({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      onClick={onClick}
      className={[
        'rounded-md border p-1 transition-colors',
        active
          ? 'border-accent bg-accent/10 text-accent'
          : 'border-border text-muted-foreground hover:bg-muted hover:text-foreground',
      ].join(' ')}
    >
      {children}
    </button>
  );
}

/** A stamp in the palette. */
function StampButton({
  stamp,
  active,
  onClick,
}: {
  stamp: Stamp;
  active: boolean;
  onClick: () => void;
}) {
  const label = stamp.kind === 'text' ? stamp.text : 'Uploaded stamp';
  return (
    <button
      type="button"
      aria-label={`Place the ${label} stamp`}
      title={label}
      aria-pressed={active}
      onClick={onClick}
      className={[
        'rounded border px-1.5 py-0.5 text-[10px] uppercase tracking-wide',
        active
          ? 'border-accent bg-accent/10 text-accent'
          : 'border-border text-muted-foreground hover:text-foreground',
      ].join(' ')}
    >
      {label}
    </button>
  );
}

/**
 * The signature pad (feature 473).
 *
 * A canvas the reader draws on with a mouse, a finger or a stylus. The ink is
 * captured as a PNG and stored as a *signature* — a tool, not an annotation —
 * so it can be stamped again on every page that needs it.
 */
function SignaturePad({ onSave }: { onSave: (name: string, pngBase64: string) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const hasInk = useRef(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const context = () => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    return canvas.getContext('2d');
  };

  const point = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: event.nativeEvent.offsetX, y: event.nativeEvent.offsetY };
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
    const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
    return {
      x: (event.clientX - rect.left) * scaleX,
      y: (event.clientY - rect.top) * scaleY,
    };
  };

  const start = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const ctx = context();
    if (!ctx) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const { x, y } = point(event);
    drawing.current = true;
    ctx.beginPath();
    ctx.moveTo(x, y);
  };

  const move = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const ctx = context();
    if (!ctx || !drawing.current) return;
    const { x, y } = point(event);
    ctx.lineTo(x, y);
    ctx.stroke();
    hasInk.current = true;
  };

  const stop = () => {
    drawing.current = false;
  };

  const clear = () => {
    const canvas = canvasRef.current;
    const ctx = context();
    if (canvas && ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    hasInk.current = false;
  };

  const save = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!hasInk.current) {
      toast.error('Draw a signature before saving');
      return;
    }
    let dataUrl = '';
    try {
      dataUrl = typeof canvas.toDataURL === 'function' ? canvas.toDataURL('image/png') : '';
    } catch {
      dataUrl = '';
    }
    const base64 = dataUrl.split(',')[1] ?? '';
    if (!base64) {
      toast.error('The signature could not be captured');
      return;
    }
    setBusy(true);
    onSave(name.trim() || 'Signature', base64);
    setName('');
    clear();
    setBusy(false);
  };

  return (
    <div className="border-b border-border px-3 py-2">
      <span className="text-[10px] uppercase tracking-wide text-muted-foreground">Signature</span>
      <canvas
        ref={canvasRef}
        width={240}
        height={72}
        aria-label="Draw your signature"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={stop}
        onPointerCancel={stop}
        onPointerLeave={stop}
        className="mt-1 w-full cursor-crosshair touch-none rounded border border-border bg-background"
      />
      <div className="mt-1 flex items-center gap-1">
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name"
          aria-label="Name for the signature"
          className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 py-0.5 text-[11px] text-foreground"
        />
        <button
          type="button"
          onClick={clear}
          className="rounded border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          Clear
        </button>
        <button
          type="button"
          onClick={save}
          disabled={busy}
          className="rounded bg-accent px-2 py-0.5 text-[11px] font-medium text-accent-foreground"
        >
          Save
        </button>
      </div>
    </div>
  );
}

function RowButton({
  children,
  onClick,
  label,
  destructive = false,
}: {
  children: React.ReactNode;
  onClick: () => void;
  label: string;
  destructive?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={[
        'rounded p-1 transition-colors hover:bg-muted',
        destructive
          ? 'text-muted-foreground hover:text-destructive'
          : 'text-muted-foreground hover:text-foreground',
      ].join(' ')}
    >
      {children}
    </button>
  );
}

/** A labelled native `<select>`; compact enough for a 320px panel. */
function FilterSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: [string, string][];
}) {
  return (
    <label className="flex min-w-0 items-center gap-1 text-[10px] text-muted-foreground">
      <span className="shrink-0 uppercase tracking-wide">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={`${label} annotations`}
        className="min-w-0 rounded border border-border bg-background px-1 py-0.5 text-[11px] text-foreground"
      >
        {options.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * A short, quotable excerpt of a passage, for the note field's label.
 *
 * Truncated so the label stays readable, and with the quote marks removed —
 * they are added by the template, and a passage that already contains them
 * would produce a confusing double set.
 */
function excerpt(text: string, limit = 40): string {
  const clean = text.replace(/[“”"]/g, '').replace(/\s+/g, ' ').trim();
  if (clean.length === 0) return 'this highlight';
  return clean.length <= limit ? clean : `${clean.slice(0, limit - 1)}…`;
}

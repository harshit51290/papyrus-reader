import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  Copy,
  FileText,
  Highlighter,
  Quote,
  Search,
  StickyNote,
  Volume2,
  X,
} from 'lucide-react';
import { clearPageSelection, readSelectionAnchor, type SelectionAnchor } from '@/lib/selection';
import { HighlightPopover } from '@/components/AnnotationLayer';
import { buildQuotedCitation } from '@/lib/pdfText';
import { selectionToPlainText } from '@/lib/plainText';
import { openWebSearch } from '@/lib/searchProvider';
import { type AnnotationType } from '@/lib/annotations';
import { paletteFor } from '@/lib/colorblind';
import { useAccessibility } from '@/store/accessibility';

export interface SelectionToolbarProps {
  /** Title of the open document, for the citation line (56). */
  documentTitle: string;
  /** Called with the term, the full passage, and its page, for Define (60). */
  onDefine: (term: string, text: string, page: number) => void;
  /** Called to hand the selection to the narrator (59). */
  onListen?: (text: string, page: number) => void;
  /**
   * Called with the captured selection when the reader asks to mark it (451).
   *
   * Receives the whole anchor rather than its parts so the caller cannot pair a
   * passage with geometry read at a different moment.
   */
  onHighlight?: (anchor: SelectionAnchor, type: AnnotationType, color: string) => void;
  /** Shown briefly after an action, to confirm what happened. */
  onNotify?: (message: string) => void;
}

/**
 * Floating toolbar over a text selection (features 55, 56, 59, 60, 451).
 *
 * Mounted once over the whole reading surface rather than per page: the browser
 * fires `selectionchange` on the document, a drag can start on one page and end
 * on another, and a toolbar bound to a single page would flicker off the moment
 * it did.
 *
 * The selection is read *with its geometry* rather than as text alone, and only
 * when it changes. Reading the geometry later — when the picker is clicked — is
 * the natural-looking mistake and it is wrong twice over: the range is live, so
 * the browser may resolve it differently by then, and the page box has been
 * measured against a page that has since scrolled. The captured anchor is passed
 * to the picker as an opaque token and compared on the way back, so a stale
 * picker cannot mark the wrong passage.
 *
 * Copy failures are handled rather than ignored — `navigator.clipboard` is
 * unavailable on insecure origins and in some webview configurations, and a
 * button that silently does nothing is worse than one that says why.
 */
export function SelectionToolbar({
  documentTitle,
  onDefine,
  onListen,
  onHighlight,
  onNotify,
}: SelectionToolbarProps) {
  const [anchor, setAnchor] = useState<SelectionAnchor | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  /**
   * The eight highlight colours, from the palette the reader chose.
   *
   * Feature 842: the colourblind-safe palette is a second set of eight, chosen
   * so every pair stays distinguishable after being simulated for
   * deuteranopia, protanopia and tritanopia.
   */
  const colorblindSafe = useAccessibility((state) => state.colorblindSafePalette);
  const palette = paletteFor(colorblindSafe);

  useEffect(() => {
    function onSelectionChange() {
      setPickerOpen(false);
      setAnchor(readSelectionAnchor());
    }
    document.addEventListener('selectionchange', onSelectionChange);
    return () => document.removeEventListener('selectionchange', onSelectionChange);
  }, []);

  const dismiss = useCallback(() => {
    clearPageSelection();
    setPickerOpen(false);
    setAnchor(null);
  }, []);

  const copy = useCallback(
    async (build: (sel: SelectionAnchor) => string, label: string) => {
      if (!anchor) return;
      try {
        await navigator.clipboard.writeText(build(anchor));
        onNotify?.(`${label} copied`);
      } catch {
        onNotify?.('Could not reach the clipboard');
      }
      dismiss();
    },
    [anchor, onNotify, dismiss],
  );

  const applyMark = useCallback(
    (type: AnnotationType, color: string, token: unknown) => {
      // Identity check, not a truthiness check: the picker is a separate
      // component and may still be on screen from a selection that has since
      // been replaced.
      if (!anchor || token !== anchor || !onHighlight) return;
      onHighlight(anchor, type, color);
      setPickerOpen(false);
      dismiss();
    },
    [anchor, onHighlight, dismiss],
  );

  /**
   * Feature 57. Copy with the line structure the browser reported.
   *
   * The plain `copy` path collapses all whitespace to one space — fine for a
   * dictionary lookup, destructive for prose. This reads the *live* selection
   * (un-normalised) and normalises it through `toPlainText`, which keeps
   * single newlines and collapses blank-line walls.
   */
  const copyPlain = useCallback(async () => {
    if (!anchor) return;
    const raw =
      typeof window !== 'undefined'
        ? (window.getSelection?.()?.toString() ?? anchor.text)
        : anchor.text;
    const text = selectionToPlainText(raw);
    if (!text) {
      onNotify?.('Nothing to copy');
      dismiss();
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      onNotify?.('Plain text copied (line breaks kept)');
    } catch {
      onNotify?.('Could not reach the clipboard');
    }
    dismiss();
  }, [anchor, onNotify, dismiss]);

  /**
   * Feature 62. Hand the passage to a web search in a fresh tab.
   *
   * `openWebSearch` owns the provider and the failure mode; the toolbar does
   * not care which search engine the reader's default is.
   */
  const searchWeb = useCallback(() => {
    if (!anchor) return;
    openWebSearch(anchor.text);
    dismiss();
  }, [anchor, dismiss]);

  if (!anchor) return null;

  /**
   * Whether this selection can become a highlight.
   *
   * Geometry comes from `Range.getClientRects`, which jsdom and some stripped
   * webview shells do not implement. Without it there is nowhere to put the
   * mark, so the highlight actions disable with an explanation instead of
   * failing on click — and copy, Define and Read-aloud keep working, since
   * those need only the text.
   *
   * Below the early return so the narrowing is not re-established twice.
   */
  const canHighlight = Boolean(onHighlight) && anchor.quads.length > 0;

  const { rect } = anchor;

  // Centre the toolbar on the selection, just above it. The clamp keeps it on
  // screen for a selection at the very top of the viewport, where
  // `translateY(-100%)` would put it off-screen.
  const above = rect.top > 48;
  const style: React.CSSProperties = {
    left: `${rect.left + rect.width / 2}px`,
    top: `${rect.top}px`,
    transform: `translate(-50%, ${above ? 'calc(-100% - 8px)' : '8px'})`,
  };

  return (
    <>
      {/* Feature 451. Above the toolbar, so eight swatches and a type row are not
          crammed into a 40px strip; the toolbar stays the anchor. */}
      {pickerOpen && (
        <HighlightPopover
          anchor={rect}
          selectionToken={anchor}
          onPick={applyMark}
          onDismiss={() => setPickerOpen(false)}
        />
      )}

      <div
        role="toolbar"
        aria-label="Selection actions"
        // `preventDefault` on mousedown: clicking a button otherwise collapses the
        // selection first, and every handler below would have nothing to act on.
        onMouseDown={(e) => e.preventDefault()}
        style={style}
        className="fixed z-50 flex -translate-x-1/2 items-center gap-0.5 rounded-lg border border-border bg-elevated p-0.5 shadow-lg"
      >
        {onHighlight && (
          <Action
            onClick={() => setPickerOpen((open) => !open)}
            label="Highlight selection"
            title={
              canHighlight
                ? 'Highlight, underline or strike through this selection'
                : 'Highlighting needs a measurable text layer, which this viewer could not read'
            }
            active={pickerOpen}
            disabled={!canHighlight}
          >
            <Highlighter className="h-4 w-4" aria-hidden />
          </Action>
        )}

        <Action onClick={() => copy((s) => s.text, 'Selection')} label="Copy selection">
          <Copy className="h-4 w-4" aria-hidden />
        </Action>

        {/* Feature 57. For passages where the line structure is the point. */}
        <Action
          onClick={() => void copyPlain()}
          label="Copy as plain text"
          title="Copy with line breaks preserved"
        >
          <FileText className="h-4 w-4" aria-hidden />
        </Action>

        <Action
          onClick={() =>
            copy(
              (s) => buildQuotedCitation(s.text, { title: documentTitle, page: s.page }),
              'Quote',
            )
          }
          label="Copy with citation"
          title={`Copy as a quote, attributed to ${documentTitle || 'this document'}`}
        >
          <Quote className="h-4 w-4" aria-hidden />
        </Action>

        {/* Feature 62. The passage, in the reader's web search engine. */}
        <Action
          onClick={searchWeb}
          label="Search the web for this selection"
          title="Search Google for this passage"
        >
          <Search className="h-4 w-4" aria-hidden />
        </Action>

        <Action
          onClick={() => {
            onDefine(anchor.term, anchor.text, anchor.page);
            dismiss();
          }}
          label="Define selected word"
          title="Look up the selection in the dictionary"
        >
          <BookOpen className="h-4 w-4" aria-hidden />
        </Action>

        {onListen && (
          <Action
            onClick={() => {
              onListen(anchor.text, anchor.page);
              dismiss();
            }}
            label="Read selection aloud"
            title="Read the selection aloud"
          >
            <Volume2 className="h-4 w-4" aria-hidden />
          </Action>
        )}

        <span className="mx-1 h-4 w-px bg-border" aria-hidden />

        {onHighlight && (
          <Action
            onClick={() => applyMark('highlight', palette[0].value, anchor)}
            label="Highlight selection in yellow"
            title="Quick highlight — use the pen button for more colours"
            disabled={!canHighlight}
          >
            <StickyNote className="h-4 w-4" aria-hidden />
          </Action>
        )}

        <Action onClick={dismiss} label="Dismiss selection actions" title="Close">
          <X className="h-4 w-4" aria-hidden />
        </Action>
      </div>
    </>
  );
}

function Action({
  children,
  onClick,
  label,
  title,
  active = false,
  disabled = false,
}: {
  children: React.ReactNode;
  onClick: () => void;
  label: string;
  title?: string;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={active || undefined}
      title={title}
      disabled={disabled}
      className={[
        'rounded-md p-1.5 transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent',
        active ? 'bg-accent/15 text-accent' : 'text-muted-foreground',
      ].join(' ')}
    >
      {children}
    </button>
  );
}

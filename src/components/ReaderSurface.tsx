import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import toast from 'react-hot-toast';
import {
  AlignJustify,
  ArrowLeftRight,
  BookOpen,
  Bookmark,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Columns3,
  Expand,
  Eye,
  EyeOff,
  FileText,
  Grid3x3,
  Headphones,
  Highlighter,
  LayoutGrid,
  ListTree,
  Maximize2,
  Shrink,
  Star,
  MoveHorizontal,
  NotebookPen,
  Printer,
  Redo2,
  RotateCcw,
  RotateCw,
  ScanSearch,
  Sparkles,
  Square,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import { useReader } from '@/store/reader';
import { useLibrary } from '@/store/library';
import { useNarration } from '@/store/narration';
import type { NarrationPage } from '@/lib/narration';
import { usePrefs } from '@/store/prefs';
import { useAppearance } from '@/store/appearance';
import { useAccessibility } from '@/store/accessibility';
import { useAnnotations } from '@/store/annotations';
import { useBookmarks } from '@/store/bookmarks';
// The PDF engine is the heaviest chunk in the app; it loads when a
// document opens, not when the library does.
const PdfViewer = lazy(() =>
  import('@/components/PdfViewer').then((m) => ({ default: m.PdfViewer })),
);
import { PdfViewerLoadError, PdfViewerLoadingFallback } from '@/components/PdfViewerFallback';

/**
 * The viewer's own boundary: if the lazy chunk fails to load, the reader
 * shows a calm retry surface here instead of taking the whole app down.
 * Opening another document (a new `resetKey`) clears the failure.
 */
class PdfViewerBoundary extends Component<
  { resetKey: unknown; children: ReactNode },
  { failed: boolean; resetKey: unknown }
> {
  state = { failed: false, resetKey: this.props.resetKey };

  static getDerivedStateFromProps(
    props: { resetKey: unknown },
    state: { failed: boolean; resetKey: unknown },
  ) {
    if (state.failed && props.resetKey !== state.resetKey) {
      return { failed: false, resetKey: props.resetKey };
    }
    return null;
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    // The fallback surface carries the plain-words explanation and retry.
  }

  render(): ReactNode {
    if (this.state.failed) {
      return (
        <PdfViewerLoadError
          title="The reader could not be loaded"
          message="Part of the reader could not be loaded. Please try again in a moment."
        />
      );
    }
    return this.props.children;
  }
}
import { OutlinePanel } from '@/components/OutlinePanel';
import { SelectionToolbar } from '@/components/SelectionToolbar';
import { AnnotationPanel } from '@/components/AnnotationPanel';
import { BookmarkPanel } from '@/components/BookmarkPanel';
import { PropertiesPanel } from '@/components/PropertiesPanel';
import { SearchPanel } from '@/components/SearchPanel';
import { ReadingModesBar } from '@/components/ReadingModesBar';
import { indexDocumentText, searchDocument, type SearchHit } from '@/lib/api';
import { resolveTint } from '@/lib/pageTint';
import { useLayoutMode } from '@/lib/mobileLayout';
// Features 36-39, 54, 62, 65. The margin/column choices, the page-wide
// selection, and the session memory for selections.
import { marginMetrics } from '@/lib/readingMargin';
import { columnCountFor, isColumnModeEnabled, type ColumnMode } from '@/lib/readingColumns';
import { selectAllTextOnPage } from '@/lib/selectAll';
import { savedSelectionFromAnchor } from '@/lib/savedSelection';
import { restoreTextSelection } from '@/lib/restoreSelection';
import { useSavedSelection } from '@/store/savedSelection';
import { isLive, type Annotation, type AnnotationType } from '@/lib/annotations';
import { normalizeAngle } from '@/lib/annotationGeometry';
import { readSelectionAnchor, PAGE_ATTRIBUTE, type SelectionAnchor } from '@/lib/selection';
import { useDebounced } from '@/lib/useDebounced';
import {
  activeOutlineIndex,
  nextEntryIndex,
  outlineTrail,
  previousEntryIndex,
} from '@/lib/outline';
import {
  countWords,
  estimateReadingTime,
  readingProgress,
  wordRuns,
  wordsPerMinute,
} from '@/lib/reading';
import { markedItemsForNarration, wordMarkForNarration } from '@/lib/narrationHighlight';
import type { MarkedItem, TextMap } from '@/lib/textMap';
import { fullscreenLabel, parsePageRange, type PrintTarget } from '@/lib/readerTools';
import {
  printDocument,
  setFullscreen,
  type PrintFit,
  type PrintLayout,
} from '@/lib/readerToolsApi';
import { StatusBar } from '@/components/StatusBar';
import { PageScrubber } from '@/components/PageScrubber';
import { ZoomControl } from '@/components/ZoomControl';
import { NarrationOverlay } from '@/components/NarrationOverlay';
import { PageTransition } from '@/components/PageTransition';
import { TypographyPanel } from '@/components/TypographyPanel';
import {
  RENDER_QUALITIES,
  TRANSITION_KINDS,
  defaultSearchOptions,
  edgeJumpPage,
  parseRenderQuality,
  parseSearchScope,
  parseTransitionKind,
  parseWindowMode,
  qualityLabel,
  searchOptionsPayload,
  transitionKindLabel,
  typographyCustomProperties,
  typographyDataAttributes,
  windowModeLabel,
  type ReaderSearchOptions,
} from '@/lib/readerWindow';
import {
  canGoBack,
  canGoForward,
  emptyHistory,
  goBack,
  goForward,
  historyFromEntries,
  nextHitIndex,
  pageFromHash,
  previousHitIndex,
  pushLocation,
  searchChips,
  type LocationStack,
} from '@/lib/navigation';
import {
  pushSessionHistory,
  saveSessionDocumentPreferences,
  sessionDocumentPreferences,
  sessionHistory,
} from '@/lib/api';
import type { CharSpan } from '@/lib/narration';
import { isTauri } from '@/lib/tauriEnv';

/** Toolbar over the rendered page: search, page navigation, zoom. */
export function ReaderSurface() {
  const {
    document,
    source,
    page,
    pageCount,
    zoom,
    outline,
    query,
    hits,
    isIndexing,
    indexedPages,
    layout,
    setStrategy,
    leaveOverview,
    openPageFromOverview,
    rotation,
    autoRotate,
    fitMode,
    nextPage,
    prevPage,
    setPage,
    zoomIn,
    zoomOut,
    setZoom,
    rotateCw,
    rotateCcw,
    setAutoRotate,
    setFitMode,
    setSpread,
    setRtl,
    setQuery,
    setHits,
    setIndexing,
    define,
    close,
  } = useReader();

  const {
    sidebarWidth,
    thumbnailsOpen,
    thumbnailWidth,
    minimapOpen,
    setMinimapOpen,
    outlineOpen,
    setOutlineOpen,
    readingModesOpen,
    setReadingModesOpen,
    toggleThumbnails,
    setThumbnailWidth,
    pageTint,
    annotationsOpen,
    setAnnotationsOpen,
    bookmarksOpen,
    setBookmarksOpen,
    notesOpen,
    setNotesOpen,
    propertiesOpen,
    setPropertiesOpen,
    searchPanelOpen,
    setSearchPanelOpen,
    bionicReading,
    bionicIntensity,
    focusMode,
    readingSpeedWpm,
    setBionicReading,
    setBionicIntensity,
    setFocusMode,
    transition,
    setTransition,
    typography,
    setTypography,
    pointerTool,
    setPointerTool,
    renderQuality,
    setRenderQuality,
    memoryMode,
    setMemoryMode,
    typographyPanelOpen,
    setTypographyPanelOpen,
    windowMode,
    setWindowMode,
    chromeMode,
    setChromeMode,
    statusBarOpen,
    setStatusBarOpen,
    clockInStatusBar,
    batteryInStatusBar,
    analysisPanelOpen,
    setAnalysisPanelOpen,
    narrationOverlayOpen,
    setNarrationOverlayOpen,
  } = usePrefs();
  const debouncedQuery = useDebounced(query, 250);

  /**
   * The search options the reader can see (features 73-76).
   *
   * Not persisted: they belong to the query in front of the reader, not to
   * the document.
   */
  const [searchOptions, setSearchOptions] = useState<ReaderSearchOptions>(defaultSearchOptions);

  /**
   * The reading surface, so the typography's custom properties can be
   * written onto it.
   *
   * Set imperatively rather than through the `style` prop: a CSS custom
   * property is not part of `React.CSSProperties`, and the honest way to
   * write one without a cast is `element.style.setProperty`.
   */
  const surfaceRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    for (const [name, value] of Object.entries(typographyCustomProperties(typography))) {
      surface.style.setProperty(name, value);
    }
  }, [typography]);

  /**
   * Annotations for this document (features 451—502).
   *
   * The hook owns the lifecycle, including clearing itself when `document`
   * becomes null — a highlight list belonging to a document the reader has
   * closed is worse than an empty panel.
   */
  const annotationState = useAnnotations(document?.id ?? null);

  /**
   * Bookmarks for this document (features 508—517).
   *
   * The hook owns the lifecycle for the same reason the annotation hook does: a
   * bookmark list belonging to a document the reader has closed is worse than
   * an empty panel.
   */
  const bookmarkState = useBookmarks(document?.id ?? null);

  const { pageCounts: bookmarksByPage, recordPosition, visit, flushPosition } = bookmarkState;

  /**
   * How many live annotations sit on each page, for the rail's markers
   * (feature 149).
   *
   * A count rather than the annotations themselves: the rail asks "is this page
   * marked" for every page in the book, and handing it a list would make it
   * walk a list that grows with the document.
   */
  const annotationsByPageMap = useMemo(() => {
    const map = new Map<number, Annotation[]>();
    for (const a of annotationState.annotations) {
      if (!isLive(a)) continue;
      const existing = map.get(a.page_number);
      if (existing) existing.push(a);
      else map.set(a.page_number, [a]);
    }
    return map;
  }, [annotationState.annotations]);

  const annotationsByPage = useMemo(() => {
    const map = new Map<number, number>();
    for (const a of annotationState.annotations) {
      if (!isLive(a)) continue;
      map.set(a.page_number, (map.get(a.page_number) ?? 0) + 1);
    }
    return map;
  }, [annotationState.annotations]);

  /**
   * Where the reader is, recorded as they move (features 515, 517).
   *
   * Both writes are debounced or fire-and-forget inside the store, so calling
   * them on every page turn costs an assignment rather than a query. The flush
   * on the way out is what makes the position survive the reader closing the
   * document.
   */
  useEffect(() => {
    if (page >= 1) recordPosition(page, 0);
  }, [page, recordPosition]);

  useEffect(() => {
    if (page >= 1) visit(page);
  }, [page, visit]);

  // Flush on unmount: a debounced write still sitting in the timer when the
  // reader closes the document is a position that was never saved.
  useEffect(() => flushPosition, [flushPosition]);

  // Resolved here rather than in the viewer so the page, the thumbnails and the
  // picker all read one value — a rail showing true colours beside an inverted
  // page would be a bug, not a feature.
  //
  // The theme is owned by the appearance store, and the reader's own themes
  // are in there too: a theme they built can be dark, and a white page
  // glaring in a dark room is the problem the tint exists to prevent.
  const theme = useAppearance((state) => state.theme);
  const customThemes = useAppearance((state) => state.customThemes);
  const toolbarPosition = useAppearance((state) => state.toolbarPosition);
  const progressBarStyle = useAppearance((state) => state.progressBarStyle);
  const alwaysShowPageNumbers = useAppearance((state) => state.alwaysShowPageNumbers);
  // Features 36-39: the margin choice and the column mode, applied around the
  // reading column below.
  const readingMargin = useAppearance((state) => state.readingMargin);
  const readingMarginCustomPx = useAppearance((state) => state.readingMarginCustomPx);
  const readingColumns = useAppearance((state) => state.readingColumns);
  const setReadingMargin = useAppearance((state) => state.setReadingMargin);
  const setReadingMarginCustom = useAppearance((state) => state.setReadingMarginCustom);
  const setReadingColumns = useAppearance((state) => state.setReadingColumns);
  const margin = marginMetrics(readingMargin, readingMarginCustomPx);
  // Features 19, 29. A zoom and a scroll are motion, and the reader may have
  // asked for none of it.
  const reducedMotion = useAccessibility((state) => state.reducedMotion);
  const tint = resolveTint(theme, pageTint, customThemes);

  /**
   * The scale actually in force, reported by the viewer.
   *
   * With a fit mode armed the reader's `zoom` is not what is on screen — the
   * viewer derives a scale from the window instead. Showing the manual value
   * would read "100%" over a page filling the width.
   */
  const [shownZoom, setShownZoom] = useState<number | null>(null);
  const handleZoomResolved = useCallback((z: number) => setShownZoom(z), []);
  const visibleZoom = shownZoom ?? zoom;

  // Continuous scroll reports the page now in view. Writing it straight into
  // the store is what keeps the page counter, breadcrumb, and TOC highlight
  // in sync while scrolling.
  const handlePageVisible = useCallback((visible: number) => {
    // Ignore the echo: the scroll view also *reacts* to `page`, and letting
    // the two drive each other can loop.
    if (useReader.getState().page === visible) return;
    useReader.setState({ page: visible });
  }, []);

  // Feature 85: the panel only appears once the reader pane is wide enough to
  // sit beside it without squeezing the page.
  // Only one tool panel beside the page at a time. Two of them used to sit
  // side by side and squeeze the PDF into a narrow strip, which is worse than
  // either panel on its own.
  const anotherToolPanelOpen =
    annotationsOpen ||
    bookmarksOpen ||
    notesOpen ||
    propertiesOpen ||
    searchPanelOpen ||
    typographyPanelOpen ||
    analysisPanelOpen;
  // A medium or compact window cannot fit the outline beside the page and the
  // search box without turning the PDF into a strip, so the outline waits for
  // a wide window.
  const layoutMode = useLayoutMode();
  const showOutline =
    outlineOpen &&
    outline.length > 0 &&
    sidebarWidth < 420 &&
    layoutMode === 'wide' &&
    !anotherToolPanelOpen;

  // PDF.js hands back the text of every page it rendered; push it straight to
  // the Rust index so search works without a second parse in Rust.
  //
  // The same extraction is the narration's page text, so it is kept here rather
  // than fetched a second time. Parsing a 583-page book twice to feed two
  // features would be the reader waiting for nothing.
  /**
   * The text `PdfViewer` extracted, keyed by page.
   *
   * In state rather than a ref, and the reason is the statistics. The word
   * count and the reading-time estimate are derived from the *whole*
   * document, so something has to re-render when the extraction lands. A ref
   * cannot do that — the surface would show a word count of zero until the
   * reader happened to change something else. A counter alongside a ref works
   * but is a second source of truth about when the data changed, and a memo
   * that depends on a counter it does not read is a dependency the linter is
   * right to doubt.
   *
   * The map is replaced rather than mutated, so the identity change *is* the
   * signal. It changes once per document, so the surface re-renders once per
   * document.
   */
  const [pageText, setPageText] = useState<Map<number, string>>(() => new Map());

  const handleText = useCallback(
    (pages: [number, string][]) => {
      if (!document) return;
      setPageText(new Map(pages));
      setIndexing(true);
      void indexDocumentText(document.id, pages)
        .then((count) => setIndexing(false, count))
        .catch(() => setIndexing(false));
    },
    [document, setIndexing],
  );

  /**
   * The document's word count and reading-time estimate (features 133—136).
   *
   * `pageText` holds *every* page, because `PdfViewer` extracts the whole
   * document once for the search index rather than only the pages it has
   * rendered. So this is the whole document, not the part on screen.
   */
  const stats = useMemo(() => {
    const pages = [...pageText.entries()]
      .sort(([a], [b]) => a - b)
      .map(([pageNumber, text]) => ({ pageNumber, text }));
    const words = countWords(pages.map((page) => page.text).join('\n\n'));
    return {
      pages,
      words,
      estimate: estimateReadingTime(words, wordsPerMinute(readingSpeedWpm)),
    };
  }, [pageText, readingSpeedWpm]);

  /**
   * Where the reader is in the document (feature 132).
   */
  const progress = readingProgress(page, pageCount);

  const rsvpOpen = useReader((s) => s.rsvpOpen);
  const rsvpWords = useMemo(() => {
    if (!rsvpOpen) return [];
    return wordRuns(stats.pages.map((p) => p.text).join('\n\n')).map((run) => run.text);
  }, [rsvpOpen, stats]);

  const openedFor = useRef<string | null>(null);
  const narrationStatus = useNarration((state) => state.status);
  const openNarration = useNarration((state) => state.open);
  const playNarration = useNarration((state) => state.play);
  const supplyNarration = useNarration((state) => state.supply);
  const wantedNarrationPages = useNarration((state) => state.wantedPages);

  const [pageMaps, setPageMaps] = useState<Map<number, TextMap>>(() => new Map());
  useEffect(() => {
    setPageMaps(new Map());
  }, [document?.id]);

  const handleTextMap = useCallback((p: number, map: TextMap) => {
    setPageMaps((current) => {
      if (current.get(p) === map) return current;
      const next = new Map(current);
      next.set(p, map);
      return next;
    });
  }, []);

  const handleLoaded = useCallback((count: number) => {
    useReader.setState({ pageCount: count });
  }, []);

  const pageMap: TextMap = useMemo(() => pageMaps.get(page) ?? { kind: 'empty' }, [pageMaps, page]);

  /**
   * The sentence being read, as the runs to paint (feature 296).
   *
   * The status names the page it is on, so a status for another page yields
   * nothing — which is the common case in continuous scroll, where the voice
   * is on page 12 and this is page 11.
   */
  const highlight = useMemo(
    () => markedItemsForNarration(pageMap, narrationStatus, page),
    [pageMap, narrationStatus, page],
  );

  /**
   * The word being spoken, in the karaoke colour (features 297, 298).
   *
   * Null until the backend reports a word-level position, which is the honest
   * answer: the sentence is known, the word inside it is not.
   */
  const wordHighlight = useMemo(
    () => wordMarkForNarration(pageMap, narrationStatus, page),
    [pageMap, narrationStatus, page],
  );

  /**
   * The paragraph being read, which focus mode leaves undimmed (feature 144).
   *
   * A character range in the page's plain text, not a paragraph index: the
   * dim is applied to the runs that fall outside the range.
   */
  const focusParagraph = useMemo(() => {
    if (!focusMode) return null;
    const span = narrationStatus?.span;
    if (!span || span.end <= span.start) return null;
    return span;
  }, [focusMode, narrationStatus]);

  /**
   * The marks, keyed by page, for the viewer.
   *
   * A lookup rather than a list, because the viewer renders three surfaces —
   * one page, a spread, and a virtualised scroll — and a page must receive
   * only its own marks.
   */
  const marksByPage = useMemo(() => {
    const map = new Map<number, MarkedItem[]>();
    if (highlight.length > 0) map.set(page, highlight);
    return map;
  }, [highlight, page]);

  const wordMarksByPage = useMemo(() => {
    const map = new Map<number, MarkedItem | null>();
    if (wordHighlight) map.set(page, wordHighlight);
    return map;
  }, [wordHighlight, page]);

  const focusParagraphsByPage = useMemo(() => {
    const map = new Map<number, CharSpan | null>();
    if (focusParagraph) map.set(page, focusParagraph);
    return map;
  }, [focusParagraph, page]);

  // Feature 271: the narration opens on the page the reader is on, so pressing
  // play reads the page in front of them. Skipped outside Tauri where no Rust
  // TTS backend is available.
  useEffect(() => {
    if (!document) {
      openedFor.current = null;
      return;
    }
    if (!isTauri() || openedFor.current === document.id) return;
    const text = pageText.get(page);
    // Nothing to read yet — the extraction has not landed, or the reader is on
    // a page with no text layer. The next page turn will try again.
    if (text === undefined) return;
    openedFor.current = document.id;
    void openNarration(document.id, text);
  }, [document, page, pageText, openNarration]);

  /**
   * Hands the backend the pages it says it is short of (feature 278).
   *
   * Driven by the window the backend reports rather than by a timer here: it
   * already knows how far ahead it wants to synthesise, and asking it would only
   * duplicate that decision. The status updates as the playhead advances, which
   * is what re-runs this.
   */
  const windowPages = useNarration((state) => state.status.window_pages);

  useEffect(() => {
    if (!isTauri() || !document || openedFor.current !== document.id) return;
    const wanted = wantedNarrationPages()
      .map((n) => ({ page: n, text: pageText.get(n) }))
      .filter((entry): entry is NarrationPage => entry.text !== undefined);
    if (wanted.length > 0) void supplyNarration(document.id, wanted);
  }, [document, windowPages, pageText, wantedNarrationPages, supplyNarration]);

  // Query the Rust index. Debounced so each keystroke does not hit SQLite.
  useEffect(() => {
    if (!document || debouncedQuery.trim().length === 0) {
      setHits([]);
      return;
    }
    let cancelled = false;
    void searchDocument(document.id, debouncedQuery, searchOptionsPayload(searchOptions, page))
      .then((h) => {
        if (!cancelled) setHits(h);
      })
      .catch(() => {
        if (!cancelled) setHits([]);
      });
    return () => {
      cancelled = true;
    };
  }, [document, debouncedQuery, page, searchOptions, setHits]);

  /** Moves to the next (+1) or previous (-1) outline section. */
  const jumpSection = useCallback(
    (direction: 1 | -1) => {
      if (outline.length === 0) return;
      const current = activeOutlineIndex(outline, page);
      const next =
        direction === 1 ? nextEntryIndex(outline, current) : previousEntryIndex(outline, current);
      if (next >= 0) setPage(outline[next].page_number);
    },
    [outline, page, setPage],
  );

  // PageUp/PageDown move by page; Shift adds jumps to the next/previous
  // *section*, which is what Shift+PageUp/Down is expected to mean in a reader.
  useEffect(() => {
    if (!document) return;

    function onKey(e: KeyboardEvent) {
      // Feature 69: Ctrl/Cmd+F opens the find panel. Handled before the
      // input-field bail-out, because the gesture must work from anywhere —
      // the same chord every reader and browser uses for "find in this
      // document".
      if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault();
        setSearchPanelOpen(true);
        window.setTimeout(() => window.document.getElementById('reader-search')?.focus(), 0);
        return;
      }

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)
      ) {
        return;
      }

      const shift = e.shiftKey;

      if (e.key === 'ArrowRight' || (!shift && e.key === 'PageDown')) {
        e.preventDefault();
        nextPage();
      } else if (e.key === 'ArrowLeft' || (!shift && e.key === 'PageUp')) {
        e.preventDefault();
        prevPage();
      } else if (shift && e.key === 'PageDown') {
        e.preventDefault();
        jumpSection(1);
      } else if (shift && e.key === 'PageUp') {
        e.preventDefault();
        jumpSection(-1);
      } else if (e.key === '+' || e.key === '=') {
        if (!e.ctrlKey && !e.metaKey) e.preventDefault();
        zoomIn();
      } else if (e.key === '-') {
        if (!e.ctrlKey && !e.metaKey) e.preventDefault();
        zoomOut();
      } else if (e.key === '[') {
        rotateCcw();
      } else if (e.key === ']') {
        rotateCw();
      } else if (e.key === '\\') {
        switch (layout.kind) {
          case 'continuous':
            setStrategy('page');
            break;
          case 'page':
            setSpread(!layout.spread);
            break;
          case 'overview':
            leaveOverview();
            break;
          default: {
            const _exhaustive: never = layout;
            return _exhaustive;
          }
        }
      } else if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) {
        e.preventDefault();
        selectAllTextOnPage(surfaceRef.current, page);
      } else if (e.key === 'Escape') {
        if (searchPanelOpen) setSearchPanelOpen(false);
        else if (typographyPanelOpen) setTypographyPanelOpen(false);
        else if (annotationsOpen) setAnnotationsOpen(false);
        else if (bookmarksOpen) setBookmarksOpen(false);
        else if (propertiesOpen) setPropertiesOpen(false);
        else if (layout.kind === 'overview') leaveOverview();
        else close();
      } else if (e.key === 'Home') {
        // Feature 79: jump to the top of the document.
        e.preventDefault();
        setPage(edgeJumpPage('top', pageCount));
      } else if (e.key === 'End') {
        // Feature 80: jump to the bottom of the document.
        e.preventDefault();
        setPage(edgeJumpPage('bottom', pageCount));
      }
    }

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    document,
    jumpSection,
    nextPage,
    prevPage,
    zoomIn,
    zoomOut,
    rotateCw,
    rotateCcw,
    layout,
    setStrategy,
    setSpread,
    leaveOverview,
    close,
    pageCount,
    setPage,
    page,
    searchPanelOpen,
    typographyPanelOpen,
    annotationsOpen,
    bookmarksOpen,
    propertiesOpen,
    setSearchPanelOpen,
    setTypographyPanelOpen,
    setAnnotationsOpen,
    setBookmarksOpen,
    setPropertiesOpen,
  ]);

  const trail = outlineTrail(outline, page);

  /**
   * The open document's id.
   *
   * The session effects below are about *which* document the reader is in,
   * not about the document object, so they read the id and depend on it.
   */
  const documentId = document?.id ?? null;

  // Feature 36: the gap the continuous-scroll view is actually told about.
  const marginGapPx = margin.gapPx;
  // Feature 38: fed onto the surface as `--reader-columns` / the
  // `data-reading-columns` attribute for the reflow path.
  const readingColumnCount = columnCountFor(readingColumns);

  // Feature 65: remember the last selection per document for the session.
  // In-memory only — a reload starts clean, which is what "persists in
  // session" means.
  const savedSelection = useSavedSelection((state) =>
    documentId ? state.byDocument[documentId] : undefined,
  );
  const restoredSelectionFor = useRef<string | null>(null);

  useEffect(() => {
    if (!documentId) return undefined;
    const id = documentId;

    function onSelectionChange() {
      const anchor = readSelectionAnchor();
      if (!anchor) return;
      useSavedSelection.getState().save(savedSelectionFromAnchor(id, anchor));
    }

    // `document` here is the PDF document prop; the DOM one is
    // `window.document` — spell it out so the two never get confused.
    window.document.addEventListener('selectionchange', onSelectionChange);
    return () => window.document.removeEventListener('selectionchange', onSelectionChange);
  }, [documentId]);

  // Feature 65, the other half: when the reader comes back to the page the
  // selection was made on, put the passage back once its text layer exists.
  // A live selection the reader made themselves is never overwritten.
  useEffect(() => {
    if (!documentId || !savedSelection) return;
    if (savedSelection.page !== page) return;
    if (restoredSelectionFor.current === savedSelection.id) return;
    const live = window.getSelection?.();
    if (live && !live.isCollapsed && live.rangeCount > 0) return;
    const layer = surfaceRef.current?.querySelector(`[${PAGE_ATTRIBUTE}="${page}"] .textLayer`);
    if (restoreTextSelection(layer ?? null, savedSelection.text)) {
      restoredSelectionFor.current = savedSelection.id;
    }
    // pageMap is the signal that this page's text layer has been built and
    // its runs are in the DOM — the restore is impossible before that.
  }, [documentId, page, savedSelection, pageMap]);

  /**
   * The places the reader has been in this document (features 81, 82).
   *
   * A stack with a cursor, so "back" and "forward" are two directions
   * through the same places rather than two lists that can disagree.
   */
  const [history, setHistory] = useState<LocationStack>(() => emptyHistory());

  /**
   * Which search hit the reader is on (features 70, 71, 78).
   */
  const [activeHit, setActiveHit] = useState(-1);

  /**
   * A link that names a page (feature 28).
   *
   * The browser build and the desktop build are different hosts, so the hash
   * is read from the window's own location and applied to the reader.
   */
  useEffect(() => {
    if (documentId === null) return;
    const target = pageFromHash(window.location.hash);
    if (target !== null) setPage(target);
  }, [documentId, setPage]);

  /**
   * The zoom is remembered per document (feature 18).
   */
  useEffect(() => {
    if (documentId === null) return;
    let cancelled = false;
    void sessionDocumentPreferences(documentId)
      .then((preferences) => {
        if (cancelled) return;
        setZoom(preferences.zoom);
        setFitMode(preferences.fit_mode);
      })
      .catch(() => {
        // A document with no remembered preferences opens at its natural size,
        // which is what the store already holds.
      });
    return () => {
      cancelled = true;
    };
  }, [documentId, setZoom, setFitMode]);

  /**
   * The history is remembered per document too.
   */
  useEffect(() => {
    if (documentId === null) return;
    let cancelled = false;
    void sessionHistory(documentId, 50)
      .then((entries) => {
        if (!cancelled) setHistory(historyFromEntries(entries));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [documentId]);

  /**
   * Every page the reader lands on is a place they have been.
   */
  useEffect(() => {
    if (documentId === null || page < 1) return;
    const at = new Date().toISOString();
    setHistory((stack) => pushLocation(stack, { document_id: documentId, page, at }));
    void pushSessionHistory(documentId, page, at).catch(() => {});
  }, [documentId, page]);

  /**
   * The zoom is written back when the reader changes it.
   *
   * Debounced, so a run of zoom presses is one write.
   */
  useEffect(() => {
    if (documentId === null) return;
    const timer = window.setTimeout(() => {
      void saveSessionDocumentPreferences(documentId, zoom, fitMode).catch(() => {});
    }, 400);
    return () => window.clearTimeout(timer);
  }, [documentId, zoom, fitMode]);

  /**
   * Back and forward (features 81, 82).
   */
  const handleBack = useCallback(() => {
    const move = goBack(history);
    if (!move.entry) return;
    setHistory(move.stack);
    setPage(move.entry.page);
  }, [history, setPage]);

  const handleForward = useCallback(() => {
    const move = goForward(history);
    if (!move.entry) return;
    setHistory(move.stack);
    setPage(move.entry.page);
  }, [history, setPage]);

  /**
   * The next and the previous match (features 70, 71).
   */
  const handleNextHit = useCallback(() => {
    const index = nextHitIndex(hits.length, activeHit);
    if (index < 0) return;
    setActiveHit(index);
    setPage(hits[index].page_number);
  }, [hits, activeHit, setPage]);

  const handlePreviousHit = useCallback(() => {
    const index = previousHitIndex(hits.length, activeHit);
    if (index < 0) return;
    setActiveHit(index);
    setPage(hits[index].page_number);
  }, [hits, activeHit, setPage]);

  /**
   * Define (feature 60): hand the selection to the context panel, opening it if
   * it is closed. The panel is only mounted when open, so it has to be opened
   * in the same turn or the store update lands on nothing.
   */
  const handleDefine = useCallback(
    (term: string, text: string, page_: number) => {
      define(term, text, page_);
      if (!usePrefs.getState().contextPanelOpen) usePrefs.getState().setContextPanelOpen(true);
    },
    [define],
  );

  // Copy (55) reports back: a silent toolbar button is indistinguishable from a
  // broken one, and the clipboard is genuinely unavailable in some webviews.
  const notify = useCallback((message: string) => toast(message), []);

  /**
   * Feature 48: fullscreen reading.
   *
   * The window's own fullscreen rather than the browser's: in the desktop
   * app the window is the thing that goes fullscreen, and the browser's
   * Fullscreen API only covers the webview inside it.
   */
  const [isFullscreen, setIsFullscreen] = useState(false);

  const toggleFullscreen = useCallback(async () => {
    const next = !isFullscreen;
    try {
      await setFullscreen(next);
      setIsFullscreen(next);
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : String(failure));
    }
  }, [isFullscreen]);

  /**
   * Features 101–105: printing.
   *
   * The browser owns printing: `window.print()` opens the platform's own
   * print dialog, and the stylesheet decides what lands on the sheet. The
   * reader chooses what to print, how it is scaled and how it is laid out.
   */
  const [printOpen, setPrintOpen] = useState(false);
  const [printChoice, setPrintChoice] = useState<'all' | 'current-page' | 'range'>('all');
  const [printRangeText, setPrintRangeText] = useState('');
  const [printFit, setPrintFit] = useState<PrintFit>('fit');
  const [printLayout, setPrintLayout] = useState<PrintLayout>('single');
  const [printError, setPrintError] = useState<string | null>(null);

  const runPrint = useCallback(async () => {
    let target: PrintTarget = { kind: 'all' };
    if (printChoice === 'current-page') {
      target = { kind: 'current-page' };
    } else if (printChoice === 'range') {
      const parsed = parsePageRange(printRangeText);
      if (!parsed.ok) {
        // A range that ends before it starts is a mistake, and a mistake
        // needs an error rather than a silent fix.
        setPrintError(parsed.error);
        return;
      }
      target = { kind: 'range', range: parsed.range };
    }
    setPrintError(null);
    setPrintOpen(false);
    try {
      await printDocument({
        target,
        currentPage: page,
        totalPages: pageCount,
        fit: printFit,
        layout: printLayout,
      });
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : String(failure));
    }
  }, [printChoice, printRangeText, printFit, printLayout, page, pageCount]);

  /**
   * Feature 272: read the selection aloud.
   *
   * The selection is what the reader asked to hear, so the narration is given
   * the selection and not the page.
   */
  const handleListen = useCallback(
    (text: string) => {
      if (!document) return;
      void openNarration(document.id, text).then(() => playNarration(document.id));
    },
    [document, openNarration, playNarration],
  );

  /**
   * Feature 451: turn a captured selection into an annotation.
   *
   * The angle stored with the mark is the page's *total* rendered rotation, and
   * the anchor already carries it: `data-page-rotation` is the angle the page
   * is actually drawn at, with the reader's rotation, the page's own `/Rotate`
   * and auto-rotation all composed in.
   *
   * The temptation is to add the reader's own rotation to it here. That is
   * wrong, and wrong invisibly: the page's published angle *already includes*
   * the reader's rotation, so adding it again stores 180° for a page held at
   * 90°, and every mark lands a quarter turn out — still looking exactly like a
   * highlight, just on the wrong words.
   */
  const handleHighlight = useCallback(
    (anchor: SelectionAnchor, type: AnnotationType, color: string) => {
      void annotationState
        .create(
          {
            page: anchor.page,
            text: anchor.text,
            rects: anchor.quads,
            rotation: normalizeAngle(anchor.pageRotation),
          },
          type,
          color,
        )
        .then(() => {
          notify(type === 'highlight' ? 'Highlighted' : `Marked as ${type}`);
          // Open the panel so the mark is immediately editable and the reader
          // can see it landed — otherwise the only feedback is a toast over a
          // page they are trying to read.
          if (!usePrefs.getState().annotationsOpen) usePrefs.getState().setAnnotationsOpen(true);
        })
        .catch((e: unknown) => {
          toast.error(e instanceof Error ? e.message : String(e));
        });
    },
    [annotationState, notify],
  );

  // Feature 484: jumping to an annotation from the panel. Held here rather than
  // in `prefs` because it is transient — it describes what the panel has targeted
  // right now, and persisting it would outline a mark from a document the reader
  // closed days ago.
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<string | null>(null);

  if (!document || !source) {
    return <EmptyState />;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header
        className={[
          // The toolbar has more controls than a narrow window can show.
          // Wrap onto a second row instead of clipping or sideways
          // scrolling: every button stays on screen at any width.
          'toolbar-scroll reader-chrome flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-surface/90 px-3 py-1 backdrop-blur-sm',
          // Feature 897: the toolbar at the bottom rather than the top. The
          // border moves with it, or a line is drawn above a toolbar that is
          // now at the bottom of the window.
          toolbarPosition === 'bottom' ? 'toolbar-position-bottom border-b-0 border-t' : '',
        ].join(' ')}
      >
        <h1 className="min-w-0 truncate text-sm font-medium">{document.title}</h1>

        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {/* Progressive disclosure: search and the interface itself stay out
              of the way until asked. Ctrl+F does the same as the search
              toggle; the hide-interface toggle is the zen chrome mode, which
              reveals on mouse move (ChromeReveal). */}
          <IconButton
            onClick={() => {
              const next = !searchPanelOpen;
              setSearchPanelOpen(next);
              if (next) {
                window.setTimeout(
                  () => window.document.getElementById('reader-search')?.focus(),
                  0,
                );
              }
            }}
            pressed={searchPanelOpen}
            label="Search in document"
            title="Search in document (Ctrl+F)"
          >
            <ScanSearch className="h-4 w-4" aria-hidden />
          </IconButton>
          <span className="mx-1 h-4 w-px bg-border" aria-hidden />

          <IconButton onClick={prevPage} disabled={page <= 1} label="Previous page">
            <ChevronLeft className="h-4 w-4" aria-hidden />
          </IconButton>

          <label className="flex items-center gap-1 text-xs text-muted-foreground">
            <span className="sr-only">Page number</span>
            <input
              type="number"
              min={1}
              max={Math.max(1, pageCount)}
              value={page}
              onChange={(e) => setPage(Number(e.target.value))}
              className="w-14 rounded-md border border-border bg-surface px-1.5 py-1 text-center text-xs tabular-nums text-foreground"
            />
            <span aria-hidden className="shrink-0 whitespace-nowrap">
              / {pageCount}
            </span>
          </label>

          <IconButton onClick={nextPage} disabled={page >= pageCount} label="Next page">
            <ChevronRight className="h-4 w-4" aria-hidden />
          </IconButton>

          {/* Feature 306: listening is a primary action, so it stays
              visible beside the page controls at every width. */}
          <button
            type="button"
            onClick={() => setNarrationOverlayOpen(!narrationOverlayOpen)}
            aria-pressed={narrationOverlayOpen}
            aria-label="Toggle the full-screen narration view"
            title="Listen to this page"
            className={[
              'ml-1 rounded p-1 transition-colors',
              narrationOverlayOpen
                ? 'bg-accent/10 text-accent'
                : 'text-muted-foreground hover:text-foreground',
            ].join(' ')}
          >
            <Headphones className="h-4 w-4" aria-hidden />
          </button>

          {outline.length > 0 && (
            <IconButton
              onClick={() => setOutlineOpen(!outlineOpen)}
              pressed={showOutline}
              label="Toggle table of contents"
              title="Contents"
            >
              <span className="flex items-center gap-1 text-xs">
                <ListTree className="h-3.5 w-3.5" aria-hidden />
                {outline.length}
              </span>
            </IconButton>
          )}

          <span className="mx-1 h-4 w-px bg-border" aria-hidden />

          <ToolbarGroup label="View">
            {/*
              Features 12, 13, 14, 19. The zoom buttons and the percentage
              field. A reader who wants 137% has no way to get there by
              pressing a button, so the field is the reason it exists.
            */}
            <ZoomControl
              zoom={visibleZoom}
              reducedMotion={reducedMotion}
              fitMode={fitMode}
              onZoomChange={(scale) => {
                // A manual zoom leaves the fit modes, exactly as the buttons do.
                setFitMode('none');
                setZoom(scale);
              }}
            />
            {/* Features 15-16: fit-width and fit-page, as a radio group because
              exactly one is in force and the percentage reflects it. */}
            <div
              role="radiogroup"
              aria-label="Fit mode"
              className="ml-1 inline-flex rounded-md border border-border p-0.5"
            >
              <IconToggle
                active={fitMode === 'width'}
                onClick={() => setFitMode(fitMode === 'width' ? 'none' : 'width')}
                label="Fit width"
              >
                <MoveHorizontal className="h-3.5 w-3.5" aria-hidden />
              </IconToggle>
              <IconToggle
                active={fitMode === 'page'}
                onClick={() => setFitMode(fitMode === 'page' ? 'none' : 'page')}
                label="Fit page"
              >
                <Maximize2 className="h-3.5 w-3.5" aria-hidden />
              </IconToggle>
              {/*
              Feature 17. The text fills the width, not the paper: a page of a
              two-column paper is unreadable at fit-width, because each column
              is half the width the reader is looking at and the text inside it
              is a quarter of it.
            */}
              <IconToggle
                active={fitMode === 'textColumn'}
                onClick={() => setFitMode(fitMode === 'textColumn' ? 'none' : 'textColumn')}
                label="Fit text column"
                title="Fit the text column"
              >
                <Columns3 className="h-3.5 w-3.5" aria-hidden />
              </IconToggle>
            </div>

            <span className="mx-1 h-4 w-px bg-border" aria-hidden />

            {/* Features 20-22: rotation. */}
            <IconButton onClick={rotateCcw} label="Rotate anticlockwise" title="Rotate left ([)">
              <RotateCcw className="h-4 w-4" aria-hidden />
            </IconButton>
            <IconButton onClick={rotateCw} label="Rotate clockwise" title="Rotate right (])">
              <RotateCw className="h-4 w-4" aria-hidden />
            </IconButton>
            <IconToggle
              active={autoRotate}
              onClick={() => setAutoRotate(!autoRotate)}
              label="Auto-rotate landscape pages"
            >
              <span className="text-[10px] font-semibold">A</span>
            </IconToggle>
            {rotation !== 0 && (
              <span className="w-7 text-center text-xs tabular-nums text-muted-foreground">
                {rotation}°
              </span>
            )}

            <span className="mx-1 h-4 w-px bg-border" aria-hidden />

            {/*
            Features 9—11: the two-page spread, mirrored for RTL.

            Both controls only exist on the page strategy, so they are rendered
            only there. Under the old three-boolean shape they were rendered in
            every mode and disabled when the combination was illegal; now there is
            no illegal combination, so there is nothing to disable and nothing to
            explain. Asking for a spread from continuous scroll is answered in
            the store, which moves the reader to pages. */}
            {layout.kind === 'page' && (
              <>
                <IconToggle
                  active={layout.spread}
                  onClick={() => setSpread(!layout.spread)}
                  label="Two-page spread"
                  title="Two-page spread (\\)"
                >
                  <BookOpen className="h-3.5 w-3.5" aria-hidden />
                </IconToggle>
                <IconToggle
                  active={layout.rtl}
                  onClick={() => setRtl(!layout.rtl)}
                  label="Right-to-left spread"
                  disabled={!layout.spread}
                  title="Right-to-left spread"
                >
                  <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden />
                </IconToggle>
              </>
            )}
          </ToolbarGroup>

          <span className="mx-1 h-4 w-px bg-border" aria-hidden />

          <ToolbarGroup label="Text">
            {/*
            Features 36-39: the margin choice and the column mode.

            Margins are one of narrow/medium/wide/custom — a radiogroup, with
            a pixel field that only exists for the custom choice. Columns are
            single by default; three is rendered but disabled, because a
            three-column rule over fixed-layout pages is not readable and
            reflowable text (feature 40) is what unlocks it.
          */}
            <div
              role="radiogroup"
              aria-label="Reading margins"
              className="inline-flex items-center gap-0.5 rounded-md border border-border p-0.5"
            >
              {(
                [
                  { value: 'narrow', label: 'Narrow', short: 'N' },
                  { value: 'medium', label: 'Medium', short: 'M' },
                  { value: 'wide', label: 'Wide', short: 'W' },
                  { value: 'custom', label: 'Custom', short: 'px' },
                ] as const
              ).map(({ value, label, short }) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={readingMargin === value}
                  aria-label={`Margins: ${label}`}
                  title={`Margins: ${label}`}
                  onClick={() => setReadingMargin(value)}
                  className={[
                    'rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none transition-colors',
                    readingMargin === value
                      ? 'bg-accent/15 text-accent'
                      : 'text-muted-foreground hover:text-foreground',
                  ].join(' ')}
                >
                  {short}
                </button>
              ))}
              {readingMargin === 'custom' && (
                <input
                  type="number"
                  min={0}
                  max={160}
                  step={4}
                  aria-label="Exact margin width"
                  title="Exact margin width"
                  value={readingMarginCustomPx}
                  onChange={(event) => setReadingMarginCustom(Number(event.target.value))}
                  className="w-11 rounded border border-border bg-surface px-1 py-0.5 text-center text-[10px] tabular-nums text-foreground"
                />
              )}
            </div>
            <div
              role="radiogroup"
              aria-label="Column layout"
              className="inline-flex items-center gap-0.5 rounded-md border border-border p-0.5"
            >
              {(['single', 'two', 'three'] as readonly ColumnMode[]).map((mode) => {
                const enabled = isColumnModeEnabled(mode);
                const active = readingColumns === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={
                      mode === 'single'
                        ? 'Single column'
                        : mode === 'two'
                          ? 'Two columns'
                          : 'Three columns'
                    }
                    title={
                      enabled
                        ? mode === 'single'
                          ? 'Single column'
                          : 'Two columns'
                        : 'Three columns is coming soon'
                    }
                    disabled={!enabled}
                    onClick={() => setReadingColumns(mode)}
                    className={[
                      'rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none transition-colors disabled:cursor-not-allowed disabled:opacity-40',
                      active
                        ? 'bg-accent/15 text-accent'
                        : 'text-muted-foreground hover:text-foreground',
                    ].join(' ')}
                  >
                    {mode === 'single' ? '1' : mode === 'two' ? '2' : '3'}
                  </button>
                );
              })}
            </div>
          </ToolbarGroup>

          {/* Feature 25–26: thumbnail rail toggle. */}
          <IconButton
            onClick={toggleThumbnails}
            label="Toggle page thumbnails"
            title={thumbnailsOpen ? 'Hide thumbnails' : 'Show thumbnails'}
            className={thumbnailsOpen ? 'bg-accent/10 text-accent' : ''}
          >
            <LayoutGrid className="h-4 w-4" aria-hidden />
          </IconButton>

          {/* Feature 480: the annotation list. Counted so the reader can see at a
              glance whether the document has any marks in it at all.

              `aria-pressed`, not `role="radio"` as the neighbouring toggles use:
              those are mutually exclusive radios inside a radiogroup, and this one
              stands alone. A lone radio announces as "1 of 1", which tells the
              reader nothing. */}
          <ToolbarGroup label="Panels">
            <button
              type="button"
              onClick={() => setAnnotationsOpen(!annotationsOpen)}
              aria-pressed={annotationsOpen}
              aria-label="Toggle annotations panel"
              title="Highlights and notes"
              className={[
                'ml-1 rounded p-1 transition-colors',
                annotationsOpen
                  ? 'bg-accent/10 text-accent'
                  : 'text-muted-foreground hover:text-foreground',
              ].join(' ')}
            >
              <Highlighter className="h-4 w-4" aria-hidden />
            </button>
            {annotationState.annotations.length > 0 && (
              <span className="text-[10px] tabular-nums text-muted-foreground" aria-hidden>
                {annotationState.annotations.filter(isLive).length}
              </span>
            )}

            {/* Feature 511: the one-click star for the page on screen. The reader's most
              frequent bookmark gesture, so it sits in the toolbar rather than
              only inside the panel — a panel you have to open to star a page
              makes the star a two-step action, which is the same as not having
              it. */}
            {/*
            Feature 518. The notes panel is global rather than document-scoped,
            but the toolbar is where the reader looks for "show me my notes".
          */}
            {/*
            Features 702, 706, 708, 709, 711, 714, 716-719. The document's
            own analysis: its concepts, its claims, its tables, its citations.
          */}
            <button
              type="button"
              onClick={() => setAnalysisPanelOpen(!analysisPanelOpen)}
              aria-pressed={analysisPanelOpen}
              aria-label="Toggle the document analysis panel"
              title="About this book"
              className={[
                'ml-1 rounded p-1 transition-colors',
                analysisPanelOpen
                  ? 'bg-accent/10 text-accent'
                  : 'text-muted-foreground hover:text-foreground',
              ].join(' ')}
            >
              <Sparkles className="h-4 w-4" aria-hidden />
            </button>

            {/*
            Features 109-114. The document's properties: its metadata, the PDF
            version, the file size, the page dimensions, and what the file
            permits.
          */}
            <button
              type="button"
              onClick={() => setPropertiesOpen(!propertiesOpen)}
              aria-pressed={propertiesOpen}
              aria-label="Toggle document properties"
              title="Document properties"
              className={[
                'ml-1 rounded p-1 transition-colors',
                propertiesOpen
                  ? 'bg-accent/10 text-accent'
                  : 'text-muted-foreground hover:text-foreground',
              ].join(' ')}
            >
              <FileText className="h-4 w-4" aria-hidden />
            </button>

            <button
              type="button"
              onClick={() => setNotesOpen(!notesOpen)}
              aria-pressed={notesOpen}
              aria-label="Toggle notes panel"
              title="Notes"
              className={[
                'ml-1 rounded p-1 transition-colors',
                notesOpen
                  ? 'bg-accent/10 text-accent'
                  : 'text-muted-foreground hover:text-foreground',
              ].join(' ')}
            >
              <NotebookPen className="h-4 w-4" aria-hidden />
            </button>

            <button
              type="button"
              onClick={async () => {
                try {
                  const starred = await bookmarkState.toggleStar(page);
                  toast(starred ? `Bookmarked page ${page}` : `Removed page ${page}`);
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : String(e));
                }
              }}
              aria-pressed={bookmarkState.isStarred(page)}
              aria-label={
                bookmarkState.isStarred(page)
                  ? 'Remove bookmark for this page'
                  : 'Bookmark this page'
              }
              title="Bookmark this page"
              className={[
                'ml-1 rounded p-1 transition-colors',
                bookmarkState.isStarred(page)
                  ? 'bg-accent/10 text-accent'
                  : 'text-muted-foreground hover:text-foreground',
              ].join(' ')}
            >
              <Star
                className="h-4 w-4"
                aria-hidden
                fill={bookmarkState.isStarred(page) ? 'currentColor' : 'none'}
              />
            </button>

            <button
              type="button"
              onClick={() => setBookmarksOpen(!bookmarksOpen)}
              aria-pressed={bookmarksOpen}
              aria-label="Toggle bookmarks panel"
              title="Bookmarks"
              className={[
                'rounded p-1 transition-colors',
                bookmarksOpen
                  ? 'bg-accent/10 text-accent'
                  : 'text-muted-foreground hover:text-foreground',
              ].join(' ')}
            >
              <Bookmark className="h-4 w-4" aria-hidden />
            </button>
            {bookmarkState.bookmarks.length > 0 && (
              <span className="text-[10px] tabular-nums text-muted-foreground" aria-hidden>
                {bookmarkState.bookmarks.length}
              </span>
            )}

            <IconButton
              onClick={() => setMinimapOpen(!minimapOpen)}
              pressed={minimapOpen}
              label="Toggle page map"
              title={minimapOpen ? 'Hide page map' : 'Show page map'}
            >
              <span className="text-[10px] font-medium">Map</span>
            </IconButton>
            <IconButton
              onClick={() => setReadingModesOpen(!readingModesOpen)}
              pressed={readingModesOpen}
              label="Toggle reading shortcuts"
              title={readingModesOpen ? 'Hide reading shortcuts' : 'Show reading shortcuts'}
            >
              <span className="text-[10px] font-medium">Modes</span>
            </IconButton>
            <IconButton
              onClick={() => setStatusBarOpen(!statusBarOpen)}
              pressed={statusBarOpen}
              label="Toggle status bar"
              title={statusBarOpen ? 'Hide status bar' : 'Show status bar'}
            >
              <span className="text-[10px] font-medium">Bar</span>
            </IconButton>
          </ToolbarGroup>

          {/* Feature 6 / 7 / 84: the rendering strategy. */}
          <div
            role="radiogroup"
            aria-label="Page layout"
            className="ml-1 inline-flex rounded-md border border-border p-0.5"
          >
            <IconToggle
              active={layout.kind === 'page'}
              onClick={() => setStrategy('page')}
              label="Single page view"
            >
              <Square className="h-3.5 w-3.5" aria-hidden />
            </IconToggle>
            <IconToggle
              active={layout.kind === 'continuous'}
              onClick={() => setStrategy('continuous')}
              label="Continuous scroll view"
            >
              <AlignJustify className="h-3.5 w-3.5" aria-hidden />
            </IconToggle>
            {/*
              Feature 84. A third radio rather than a fourth toggle hidden
              behind the thumbnails button: it is a rendering strategy, it sits
              beside the other two, and the whole reason it is a union member is
              that it has to be *chosen*, not merely switched on somewhere else.
            */}
            <IconToggle
              active={layout.kind === 'overview'}
              onClick={() =>
                layout.kind === 'overview' ? leaveOverview() : setStrategy('overview')
              }
              label="Overview grid"
              title="Every page at once"
            >
              <Grid3x3 className="h-3.5 w-3.5" aria-hidden />
            </IconToggle>
          </div>

          <span className="mx-1 h-4 w-px bg-border" aria-hidden />

          {/* Feature 48: fullscreen reading, with everything else hidden. */}
          <IconButton
            onClick={() => void toggleFullscreen()}
            label={fullscreenLabel(isFullscreen)}
            title={fullscreenLabel(isFullscreen)}
          >
            {isFullscreen ? (
              <Shrink className="h-4 w-4" aria-hidden />
            ) : (
              <Expand className="h-4 w-4" aria-hidden />
            )}
          </IconButton>

          {/* Features 101-105: the document, this page, or a range. */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setPrintOpen((open) => !open)}
              aria-expanded={printOpen}
              aria-haspopup="menu"
              aria-label="Print"
              title="Print"
              className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Printer className="h-4 w-4" aria-hidden />
            </button>

            {printOpen && (
              <div
                role="menu"
                aria-label="Print options"
                className="absolute right-0 z-50 mt-1 w-56 rounded-lg border border-border bg-elevated p-2 shadow-lg"
              >
                <fieldset>
                  <legend className="text-xs text-muted-foreground">Pages</legend>
                  {(
                    [
                      ['all', 'The whole document'],
                      ['current-page', 'This page'],
                      ['range', 'A page range'],
                    ] as const
                  ).map(([value, label]) => (
                    <label
                      key={value}
                      className="flex items-center gap-2 py-0.5 text-sm text-foreground"
                    >
                      <input
                        type="radio"
                        name="print-pages"
                        value={value}
                        checked={printChoice === value}
                        onChange={() => setPrintChoice(value)}
                      />
                      {label}
                    </label>
                  ))}
                </fieldset>

                {printChoice === 'range' && (
                  <label className="mt-1 block">
                    <span className="text-xs text-muted-foreground">First and last page</span>
                    <input
                      type="text"
                      value={printRangeText}
                      placeholder="10-20"
                      onChange={(event) => {
                        setPrintRangeText(event.target.value);
                        setPrintError(null);
                      }}
                      className="w-full rounded-md border border-border bg-surface px-2 py-1 text-sm text-foreground"
                    />
                  </label>
                )}

                <label className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                  <span>Fit</span>
                  <select
                    value={printFit}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (value === 'fit' || value === 'actual') setPrintFit(value);
                    }}
                    className="rounded-md border border-border bg-surface px-1.5 py-1 text-foreground"
                  >
                    <option value="fit">Fit to the page</option>
                    <option value="actual">Actual size</option>
                  </select>
                </label>

                <label className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                  <span>Layout</span>
                  <select
                    value={printLayout}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (value === 'single' || value === 'booklet') setPrintLayout(value);
                    }}
                    className="rounded-md border border-border bg-surface px-1.5 py-1 text-foreground"
                  >
                    <option value="single">One page per sheet</option>
                    <option value="booklet">Two pages per sheet</option>
                  </select>
                </label>

                {printError && (
                  <p role="alert" className="mt-1 text-xs text-destructive">
                    {printError}
                  </p>
                )}

                <button
                  type="button"
                  onClick={() => void runPrint()}
                  className="mt-2 w-full rounded-md bg-accent px-3 py-1 text-sm text-accent-foreground"
                >
                  Print
                </button>
              </div>
            )}
          </div>

          {/*
            Features 30-34: the page transition. A select rather than four
            buttons, because the four kinds are alternatives and the reader
            picks exactly one.
          */}
          <ToolbarGroup label="More">
            <IconButton
              onClick={() => setChromeMode(chromeMode === 'zen' ? 'normal' : 'zen')}
              pressed={chromeMode === 'zen'}
              label={
                chromeMode === 'zen' ? 'Show interface' : 'Hide interface and focus on reading'
              }
              title={
                chromeMode === 'zen' ? 'Show interface' : 'Hide interface and focus on reading'
              }
            >
              {chromeMode === 'zen' ? (
                <Eye className="h-4 w-4" aria-hidden />
              ) : (
                <EyeOff className="h-4 w-4" aria-hidden />
              )}
            </IconButton>
            <IconButton
              onClick={() => jumpSection(-1)}
              disabled={
                outline.length === 0 ||
                previousEntryIndex(outline, activeOutlineIndex(outline, page)) === -1
              }
              label="Previous section"
              title="Previous section (Shift+PageUp)"
            >
              <ChevronFirst className="h-4 w-4" aria-hidden />
            </IconButton>
            <IconButton
              onClick={() => jumpSection(1)}
              disabled={
                outline.length === 0 ||
                nextEntryIndex(outline, activeOutlineIndex(outline, page)) === -1
              }
              label="Next section"
              title="Next section (Shift+PageDown)"
            >
              <ChevronLast className="h-4 w-4" aria-hidden />
            </IconButton>
            {/* Features 81, 82: per-document history. */}
            <IconButton
              onClick={handleBack}
              disabled={!canGoBack(history)}
              label="Go back"
              title="Go back"
            >
              <Undo2 className="h-4 w-4" aria-hidden />
            </IconButton>
            <IconButton
              onClick={handleForward}
              disabled={!canGoForward(history)}
              label="Go forward"
              title="Go forward"
            >
              <Redo2 className="h-4 w-4" aria-hidden />
            </IconButton>
            <label className="ml-1 flex items-center gap-1 text-xs text-muted-foreground">
              <span className="sr-only">Page transition</span>
              <select
                value={transition.kind}
                onChange={(e) =>
                  setTransition({ ...transition, kind: parseTransitionKind(e.target.value) })
                }
                className="rounded-md border border-border bg-surface px-1.5 py-1 text-xs text-foreground"
              >
                {TRANSITION_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {transitionKindLabel(kind)}
                  </option>
                ))}
              </select>
            </label>

            {/* Features 48-50: the window mode. */}
            <label className="ml-1 flex items-center gap-1 text-xs text-muted-foreground">
              <span className="sr-only">Window mode</span>
              <select
                value={windowMode}
                onChange={(e) => setWindowMode(parseWindowMode(e.target.value))}
                className="rounded-md border border-border bg-surface px-1.5 py-1 text-xs text-foreground"
              >
                {(['normal', 'fullscreen', 'presentation', 'kiosk'] as const).map((mode) => (
                  <option key={mode} value={mode}>
                    {windowModeLabel(mode)}
                  </option>
                ))}
              </select>
            </label>

            {/* Features 119, 121: the render quality and the memory mode. */}
            <label className="ml-1 flex items-center gap-1 text-xs text-muted-foreground">
              <span className="sr-only">Render quality</span>
              <select
                value={renderQuality}
                onChange={(e) => setRenderQuality(parseRenderQuality(e.target.value))}
                className="rounded-md border border-border bg-surface px-1.5 py-1 text-xs text-foreground"
              >
                {RENDER_QUALITIES.map((quality) => (
                  <option key={quality} value={quality}>
                    {qualityLabel(quality)}
                  </option>
                ))}
              </select>
            </label>
            <IconToggle
              active={memoryMode === 'reduced'}
              onClick={() => setMemoryMode(memoryMode === 'reduced' ? 'off' : 'reduced')}
              label="Memory-saving mode"
              title="Use less memory on a large document"
            >
              <span className="text-[10px] font-semibold">M</span>
            </IconToggle>

            {/* The typography and the pointer tools (features 41-46, 66-68). */}
            <button
              type="button"
              onClick={() => setTypographyPanelOpen(!typographyPanelOpen)}
              aria-pressed={typographyPanelOpen}
              aria-label="Toggle text size and look panel"
              title="Text size & look"
              className={[
                'ml-1 rounded p-1 transition-colors',
                typographyPanelOpen
                  ? 'bg-accent/10 text-accent'
                  : 'text-muted-foreground hover:text-foreground',
              ].join(' ')}
            >
              <Type className="h-4 w-4" aria-hidden />
            </button>
          </ToolbarGroup>

          <IconButton onClick={close} label="Close document" className="ml-1">
            <X className="h-4 w-4" aria-hidden />
          </IconButton>
        </div>
      </header>

      {/*
        Features 24, 27. The slider's value is the page, and the preview shows
        the page under the pointer before the reader lets go.
      */}
      <div className="reader-chrome border-b border-border px-3 py-1.5">
        <PageScrubber
          page={page}
          pageCount={pageCount}
          rotation={rotation}
          tint={tint}
          onNavigate={setPage}
        />
      </div>

      {/* Feature 83: where you are in the document. */}
      {trail.length > 0 && layoutMode === 'wide' && (
        <nav aria-label="Current section" className="border-b border-border px-3 py-1.5">
          <ol className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            {trail.map((entry, i) => (
              <li key={`${entry.title}-${i}`} className="flex items-center gap-1">
                {i > 0 && <ChevronRight className="h-3 w-3 shrink-0 opacity-50" aria-hidden />}
                <button
                  type="button"
                  onClick={() => setPage(entry.page_number)}
                  className="max-w-[22ch] truncate hover:text-foreground hover:underline"
                >
                  {entry.title}
                </button>
              </li>
            ))}
          </ol>
        </nav>
      )}

      {/*
        Features 133—137, 142—144: the reading-modes strip.

        Stateless with respect to persistence — it takes props and calls back,
        so the persisted state stays owned by `prefs`.
      */}
      {readingModesOpen && (
        <ReadingModesBar
          bionic={bionicReading}
          onBionicChange={setBionicReading}
          bionicIntensity={bionicIntensity}
          onBionicIntensityChange={setBionicIntensity}
          focusMode={focusMode}
          onFocusModeChange={setFocusMode}
          estimate={stats.estimate}
          onStartRsvp={() => useReader.getState().openRsvp(rsvpWords)}
        />
      )}

      {/*
        Feature 132: the thin reading-progress bar.

        `PdfScrollView` already draws one from the *scroll* position, which is
        finer-grained but only exists in continuous scroll. This one is the
        page fraction, so single page and spread have one too — hence the
        guard, or there would be two bars in continuous scroll.
      */}
      {layout.kind !== 'continuous' && (
        <div
          className="reading-progress h-0.5 w-full bg-muted"
          role="progressbar"
          aria-label="Reading progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
        >
          <div
            className="reading-progress-bar h-full bg-accent"
            style={{ width: `${progress * 100}%` }}
          />
          {(progressBarStyle === 'label' || progressBarStyle === 'percentage') && (
            <span className="reading-progress-label text-[10px] tabular-nums text-muted-foreground">
              {Math.round(progress * 100)}%
            </span>
          )}
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <div className="relative flex min-w-0 flex-1 flex-col">
          {searchPanelOpen && (
            <div className="border-b border-border px-3 py-2">
              <label className="sr-only" htmlFor="reader-search">
                Search this document
              </label>
              <input
                id="reader-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search this document"
                className="w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm text-foreground placeholder:text-muted-foreground"
              />
              {/*
              Features 73-76: the options the reader can see. The scope is a
              select because it is one of three, not a pair of toggles.
            */}
              <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={searchOptions.caseSensitive}
                    onChange={(e) =>
                      setSearchOptions({ ...searchOptions, caseSensitive: e.target.checked })
                    }
                  />
                  Match case
                </label>
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={searchOptions.wholeWord}
                    onChange={(e) =>
                      setSearchOptions({ ...searchOptions, wholeWord: e.target.checked })
                    }
                  />
                  Whole word
                </label>
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={searchOptions.regex}
                    onChange={(e) =>
                      setSearchOptions({ ...searchOptions, regex: e.target.checked })
                    }
                  />
                  Regular expression
                </label>
                <label className="flex items-center gap-1">
                  <span className="sr-only">Search scope</span>
                  <select
                    value={searchOptions.scope}
                    onChange={(e) =>
                      setSearchOptions({
                        ...searchOptions,
                        scope: parseSearchScope(e.target.value),
                      })
                    }
                    className="rounded-md border border-border bg-surface px-1.5 py-0.5 text-xs text-foreground"
                  >
                    <option value="page">This page</option>
                    <option value="document">This document</option>
                    <option value="library">The whole library</option>
                  </select>
                </label>
              </div>
              {query.trim().length > 0 && (
                <>
                  <SearchStatus
                    hits={hits}
                    isIndexing={isIndexing}
                    indexedPages={indexedPages}
                    onGoToPage={setPage}
                    activePage={page}
                  />

                  {/*
                  Features 70, 71, 78. A row of numbered chips: the reader can
                  see "9 of 40" without counting.
                */}
                  <div className="mt-1 flex items-center gap-1">
                    <button
                      type="button"
                      onClick={handlePreviousHit}
                      disabled={hits.length === 0}
                      aria-label="Previous match"
                      className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                    >
                      <ChevronUp className="h-3.5 w-3.5" aria-hidden />
                    </button>
                    <button
                      type="button"
                      onClick={handleNextHit}
                      disabled={hits.length === 0}
                      aria-label="Next match"
                      className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                    >
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden />
                    </button>
                    <span className="text-[10px] tabular-nums text-muted-foreground">
                      {hits.length === 0 ? '0 of 0' : `${activeHit + 1} of ${hits.length}`}
                    </span>
                    <ul className="ml-1 flex flex-wrap gap-1">
                      {searchChips(hits, activeHit).map((chip) => (
                        <li key={`${chip.page}-${chip.index}`}>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveHit(chip.index - 1);
                              setPage(chip.page);
                            }}
                            aria-current={chip.active ? 'true' : undefined}
                            className={[
                              'rounded border px-1.5 py-0.5 text-[10px] tabular-nums transition-colors',
                              chip.active
                                ? 'border-accent bg-accent/10 text-accent'
                                : 'border-border hover:border-muted-foreground/50 hover:text-foreground',
                            ].join(' ')}
                          >
                            {chip.index}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                </>
              )}
            </div>
          )}

          <div
            ref={surfaceRef}
            className="reader-dim-surface min-h-0 flex-1"
            data-reader-pointer={pointerTool}
            data-reading-columns={readingColumns}
            style={
              {
                // Feature 36: padding around the reading column; the page
                // gap travels to the scroll view as `pageGapPx`.
                padding: `${margin.paddingPx}px`,
                // Feature 38: available to the reflow stylesheet
                // (`.reflow-text`) once reflowable text exists.
                '--reader-columns': String(readingColumnCount),
              } as React.CSSProperties
            }
            {...typographyDataAttributes(typography)}
          >
            {/*
              Feature 916: the page number, when the reader asks for it.
              The stylesheet hides it otherwise, so it costs nothing when it
              is off.
            */}
            {alwaysShowPageNumbers && (
              <div className="page-number-overlay pointer-events-none absolute bottom-3 right-3 rounded bg-surface px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground">
                {page} / {pageCount}
              </div>
            )}
            {/*
              Features 30-34: the page turn. The wrapper is a visual over the
              page, never a delay in front of it.
            */}
            <PageTransition
              kind={transition.kind}
              durationMs={transition.durationMs}
              direction={transition.direction}
              reducedMotion={reducedMotion}
              pageKey={page}
            >
              <PdfViewerBoundary resetKey={source}>
                <Suspense fallback={<PdfViewerLoadingFallback />}>
                  <PdfViewer
                    source={source}
                    page={page}
                    zoom={zoom}
                    layout={layout}
                    rotation={rotation}
                    autoRotate={autoRotate}
                    fitMode={fitMode}
                    thumbnailsOpen={thumbnailsOpen}
                    minimapOpen={minimapOpen}
                    thumbnailWidth={thumbnailWidth}
                    tint={tint}
                    annotationsByPage={annotationsByPageMap}
                    annotationCountsByPage={annotationsByPage}
                    bookmarkCountsByPage={bookmarksByPage}
                    highlightsByPage={marksByPage}
                    wordHighlightsByPage={wordMarksByPage}
                    focusParagraphByPage={focusParagraphsByPage}
                    onTextMap={handleTextMap}
                    selectedAnnotationId={selectedAnnotationId}
                    onToggleThumbnails={toggleThumbnails}
                    onThumbnailResize={setThumbnailWidth}
                    onZoomResolved={handleZoomResolved}
                    onLoaded={handleLoaded}
                    pageGapPx={marginGapPx}
                    onTextExtracted={handleText}
                    onPageVisible={handlePageVisible}
                    onNavigatePage={setPage}
                    onOpenPageFromOverview={openPageFromOverview}
                    onLeaveOverview={leaveOverview}
                  />
                </Suspense>
              </PdfViewerBoundary>
            </PageTransition>
          </div>
        </div>

        {/* Features 41-46, 66-68: the typography and the pointer tools. */}
        {typographyPanelOpen && (
          <aside
            aria-label="Reading typography"
            className="w-80 shrink-0 overflow-y-auto border-l border-border bg-surface p-3"
          >
            <TypographyPanel
              typography={typography}
              onTypographyChange={setTypography}
              pointerTool={pointerTool}
              onPointerToolChange={setPointerTool}
              onClose={() => setTypographyPanelOpen(false)}
            />
          </aside>
        )}
        {showOutline && (
          <OutlinePanel
            entries={outline}
            page={page}
            onNavigate={setPage}
            onClose={() => setOutlineOpen(false)}
          />
        )}

        {/* Features 480—502. Beside the reading surface, not inside it: the panel
            is about the whole document while the surface is about this page, and
            a panel that opened over the page would cover the marks it lists. */}
        {annotationsOpen && (
          <AnnotationPanel
            documentId={document.id}
            documentTitle={document.title}
            onNavigate={setPage}
            onSelect={setSelectedAnnotationId}
            onClose={() => setAnnotationsOpen(false)}
          />
        )}

        {/* Features 508—517. Beside the surface for the same reason the
            annotation panel is: it is about the whole document, and a panel
            opened over the page would cover the marks it lists. */}
        {bookmarksOpen && (
          <BookmarkPanel
            documentId={document.id}
            page={page}
            onNavigate={setPage}
            onClose={() => setBookmarksOpen(false)}
          />
        )}

        {/*
          Features 109–114. The document's properties: its title, author, the
          PDF version, the file size, the page dimensions, and what the file
          permits. It is about one document, so it sits beside the reading
          surface rather than in the context panel.
        */}
        {propertiesOpen && (
          <PropertiesPanel documentId={document.id} onClose={() => setPropertiesOpen(false)} />
        )}

        {/*
          Features 541-598. The full search surface: the options the reader
          can see, the results with their snippets, the saved searches, the
          history and the index status. It sits beside the reader rather than
          in the context panel because it is a reading tool, not a document
          annotation.
        */}
        {searchPanelOpen && (
          <SearchPanel
            documentId={document.id}
            page={page}
            onNavigate={({ documentId: target, page: targetPage }) => {
              if (target === document.id) setPage(targetPage);
            }}
            onClose={() => setSearchPanelOpen(false)}
          />
        )}
      </div>

      {/* Features 55, 56, 59, 60, 451 — anchored to whatever the reader
          selected. Mounted above the panels so its fixed positioning is relative
          to the window, not to any pane it happens to overlap. */}
      <SelectionToolbar
        documentTitle={document.title}
        onDefine={handleDefine}
        onListen={handleListen}
        onNotify={notify}
        onHighlight={handleHighlight}
      />

      {/*
        Features 306, 307. The full-screen narration view: the sentence being
        read, the queue of the ones after it, and the waveform.
      */}
      <NarrationOverlay
        open={narrationOverlayOpen}
        documentId={document.id}
        pageText={pageText.get(page) ?? ''}
        onClose={() => setNarrationOverlayOpen(false)}
      />

      {/*
        Features 150, 151, 152, 153. The readout: where the reader is, how
        big the page is, the time and the battery.
      */}
      {statusBarOpen && (
        <StatusBar
          page={page}
          pageCount={pageCount}
          zoom={visibleZoom}
          showClock={clockInStatusBar}
          showBattery={batteryInStatusBar}
        />
      )}
    </div>
  );
}

/**
 * Match count plus the pages that matched (feature 77), so a hit deep in a
 * long document is reachable without scrolling the result list.
 */
function SearchStatus({
  hits,
  isIndexing,
  indexedPages,
  onGoToPage,
  activePage,
}: {
  hits: SearchHit[];
  isIndexing: boolean;
  indexedPages: number;
  onGoToPage: (page: number) => void;
  activePage: number;
}) {
  // One chip per page, not per hit: a page with twelve matches should not
  // occupy twelve chips.
  const pages = [...new Set(hits.map((h) => h.page_number))].sort((a, b) => a - b);
  const visible = pages.slice(0, 24);

  return (
    <div className="mt-1 text-xs text-muted-foreground">
      <p role="status">
        {hits.length === 0
          ? 'No matches'
          : `${hits.length} ${hits.length === 1 ? 'match' : 'matches'}`}
        {isIndexing ? ' · indexing…' : ''}
        {indexedPages > 0 ? ` · ${indexedPages} pages indexed` : ''}
      </p>
      {visible.length > 0 && (
        <ul className="mt-1 flex flex-wrap gap-1">
          {visible.map((p) => (
            <li key={p}>
              <button
                type="button"
                onClick={() => onGoToPage(p)}
                aria-current={p === activePage ? 'true' : undefined}
                className={[
                  'rounded border px-1.5 py-0.5 tabular-nums transition-colors',
                  p === activePage
                    ? 'border-accent bg-accent/10 text-accent'
                    : 'border-border hover:border-muted-foreground/50 hover:text-foreground',
                ].join(' ')}
              >
                {p}
              </button>
            </li>
          ))}
          {pages.length > visible.length && (
            <li className="px-1.5 py-0.5">+{pages.length - visible.length} more</li>
          )}
        </ul>
      )}
    </div>
  );
}

/**
 * A labelled cluster of related tools, collapsed to its label so the
 * toolbar fits the window. Hovering the label, tapping it, or tabbing
 * into the cluster opens it (CSS in index.css); the tools stay mounted,
 * so keyboard and screen-reader users reach them exactly as before.
 */
function ToolbarGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div
      className="toolbar-group"
      role="group"
      aria-label={label}
      title={`More ${label.toLowerCase()} tools — hover, tap, or tab here`}
    >
      <span className="toolbar-group-label" aria-hidden>
        {label}
        <ChevronDown className="h-3 w-3" aria-hidden />
      </span>
      <div className="toolbar-group-items">{children}</div>
    </div>
  );
}

function IconButton({
  children,
  onClick,
  label,
  title,
  disabled,
  pressed,
  className = '',
}: {
  children: React.ReactNode;
  onClick: () => void;
  label: string;
  /** Extra hover text; the accessible name is `label`. */
  title?: string;
  disabled?: boolean;
  /** When set, the button is a toggle and announces its pressed state. */
  pressed?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={pressed}
      title={title}
      className={`rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 ${className}`}
    >
      {children}
    </button>
  );
}

/** A radio in a radiogroup: active state plus an accessible checked role. */
function IconToggle({
  children,
  onClick,
  label,
  title,
  active,
  disabled,
}: {
  children: React.ReactNode;
  onClick: () => void;
  label: string;
  /** Extra hover text; the accessible name is `label`. */
  title?: string;
  active: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      aria-label={label}
      title={title ?? label}
      onClick={onClick}
      disabled={disabled}
      className={[
        'rounded p-1 transition-colors disabled:opacity-40',
        active ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:text-foreground',
      ].join(' ')}
    >
      {children}
    </button>
  );
}

function EmptyState() {
  const { isBrowserOnly } = useLibrary();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="border-b border-border px-4 py-2">
        <h1 className="text-sm font-medium">Reading</h1>
      </header>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
        <div className="max-w-md rounded-lg border border-border bg-surface p-6 text-center">
          {isBrowserOnly ? (
            <>
              <p className="text-sm font-medium">Browser preview</p>
              <p className="mt-2 text-sm text-muted-foreground">
                The Rust core is unavailable in the browser build, so library data is empty. Run the
                desktop app to import documents.
              </p>
            </>
          ) : (
            <>
              <p className="text-sm font-medium">No document open</p>
              <p className="mt-2 text-sm text-muted-foreground">
                Choose a PDF from the library, or drag one onto this window.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

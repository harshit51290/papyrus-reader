import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@/index.css';
import { PdfPage } from '@/components/PdfPage';
import { SelectionToolbar } from '@/components/SelectionToolbar';
import { SpreadSurface } from '@/components/SpreadSurface';
import { ThumbnailRail } from '@/components/ThumbnailRail';
import { ScrollMinimap } from '@/components/ScrollMinimap';
import { OverviewGrid } from '@/components/OverviewGrid';
import { BookmarkPanel } from '@/components/BookmarkPanel';
import { seedFakeBookmarks, seedReadingHistory } from '@/lib/fakeBookmarks';
import { getPdfJs, openDocument, setImageOverride } from '@/lib/pdf';
import { registerImageOperators } from '@/lib/pageImages';
import { measurePageSizes } from '@/lib/pageGeometry';
import { zoomForFit, type FitMode } from '@/lib/fitModes';
import { rotatedSize } from '@/lib/rotation';
import { SPREAD_GUTTER_PX } from '@/lib/spread';
import { resolveTint, type PageTint } from '@/lib/pageTint';
import { seedFakeAnnotations, fakeCreateAnnotation } from '@/lib/fakeAnnotations';
import { itemsForSpan, type TextMap } from '@/lib/textMap';
import type { Annotation } from '@/lib/annotations';
import type { PDFDocumentProxy } from 'pdfjs-dist';

/* eslint-disable react-refresh/only-export-components -- a test fixture, not a module boundary. */

/**
 * Test harness for the page renderer (features 51–53), the thumbnail rail
 * (25–26), the spread / rotation / fit surface (9–11, 15–16, 20–22), and
 * annotations (451–455).
 *
 * Renders real pages from a real PDF in a real browser so the text layer can be
 * measured against the canvas, and a DOM selection can be read back as text.
 * Not part of the app: Vite serves it, Playwright drives it, nothing links it.
 *
 * Query parameters
 *   ?zoom=        render scale
 *   ?page=        starting page, 1-based
 *   ?mode=        `single` (default) or `continuous`
 *   ?toolbar=1    mount the selection toolbar
 *   ?rail=1       mount the thumbnail rail
 *   ?spread=1     show two pages side by side
 *   ?rtl=1        mirror the spread
 *   ?rotation=    0 | 90 | 180 | 270
 *   ?autoRotate=1 stand landscape pages upright
 *   ?fit=         `width` or `page`
 *   ?annots=1     mount seeded annotations on the page
 *   ?annotsRot=   the rotation the seeded annotations were captured at
 *   ?annotsType=  `highlight` | `underline` | `strikeout`
 *   ?annotsColor= the seeded annotation's colour
 *   ?annotsAt=    `top` | `mid` | `low` — where on the page the mark sits
 *   ?annotate=1   wire the toolbar to create real annotations from a selection
 *   ?bookmarks=   `1` to mark bookmarked pages in the rail, `3,7` to mark
 *                 specific pages (feature 149)
 *   ?bmPanel=1    mount the bookmark panel (features 508–517)
 *   ?minimap=1    mount the scroll minimap (features 147–149)
 *   ?overview=1   mount the overview grid (feature 84)
 *   ?marks=       pages carrying highlights, `3,7` (feature 149)
 *   ?pages=       reported page count, to virtualise a document longer than the
 *                 fixture PDF (feature 84)
 *   ?highlight=   a character range to light, `12-30` — the sentence being
 *                 read aloud (feature 296)
 */

const params = new URLSearchParams(window.location.search);
const zoom = Number(params.get('zoom') ?? '1');
const mode = params.get('mode') ?? 'single';
const startPage = Number(params.get('page') ?? '1');
const withToolbar = params.get('toolbar') === '1';
const withRail = params.get('rail') === '1';
const withSpread = params.get('spread') === '1';
const rtl = params.get('rtl') === '1';
const rotation = Number(params.get('rotation') ?? '0');
const autoRotate = params.get('autoRotate') === '1';
const fit = (params.get('fit') ?? 'none') as FitMode;
// Features 885, 160. Passed through the real resolver rather than hard-coded, so
// the harness exercises the same decision the app makes.
const tint = resolveTint(
  params.get('theme') ?? 'paper',
  (params.get('tint') ?? 'auto') as PageTint | 'auto',
);
/**
 * Forces the "this page paints images" answer.
 *
 * The demo fixture is text-only, so without this the image branch of the tint
 * could never be exercised — and a test that never runs the branch it guards is
 * decorative. `pageHasImages` is wrapped rather than faked, so the real decision
 * code is still what executes.
 */
const forceImages = params.get('image');

/**
 * Annotation seeding (features 451–455).
 *
 * The marks are placed by *fraction of the page box*, which is how the app
 * stores them, so the harness exercises the real rendering path rather than a
 * special case. The seed's position is a query parameter so a test can put a
 * mark at a known place and assert on where it actually lands.
 */
const withAnnotations = params.get('annots') === '1';
const withAnnotate = params.get('annotate') === '1';
const annotationRotation = Number(params.get('annotsRot') ?? '0');
const annotationType = (params.get('annotsType') ?? 'highlight') as Annotation['annotation_type'];
const annotationColor = params.get('annotsColor') ?? '#facc15';
const annotationAt = params.get('annotsAt') ?? 'mid';

/**
 * Bookmark seeding for the rail's markers (feature 149).
 *
 * A comma-separated page list rather than a count, so a test can assert that a
 * *specific* page is marked and that its neighbours are not. `1` is shorthand
 * for page 1, which is the common case.
 */
const bookmarkMarkPages: number[] = parsePageList(params.get('bookmarks'));

/** Mount the bookmark panel, so its DOM can be driven (features 508–517). */
const withBookmarkPanel = params.get('bmPanel') === '1';

/** Mount the overview grid (feature 84). */
const withOverview = params.get('overview') === '1';

/** Mount the scroll minimap (features 147–149). */
const withMinimap = params.get('minimap') === '1';

/** Pages carrying highlights, for the minimap's markers (feature 149). */
const highlightMarkSpec = params.get('marks');
const highlightMarkPages: number[] = parsePageList(highlightMarkSpec);

/**
 * A page list from a query parameter, or `[]`.
 *
 * Shared by the bookmark and highlight specs so `1` means page 1 in both, and a
 * typo cannot make one surface mark a different set of pages than the other.
 */
function parsePageList(spec: string | null): number[] {
  if (spec === null) return [];
  return (spec === '1' ? '1' : spec)
    .split(',')
    .map((n) => Number(n.trim()))
    .filter((n) => Number.isFinite(n) && n >= 1);
}

/**
 * The page count the surfaces are told to believe (features 84, 147–149).
 *
 * The fixture PDF has twelve pages, which is not enough to tell a virtualised
 * grid from an eager one — at that size both mount everything. Reporting a
 * larger count over the same real pages makes the laziness claim testable: a
 * grid that mounted a tile per page would paint twelve hundred canvases, and
 * would ask PDF.js for pages that do not exist.
 */
const reportedPageCountParam = Number(params.get('pages') ?? '0') || 0;

/** Where on the page the seeded mark sits. */
const ANNOTATION_Y: Record<string, number> = { top: 0.12, mid: 0.45, low: 0.78 };

/**
 * The character range to light, for the narration highlight (feature 296).
 *
 * `from-to` in the page's own plain text. The range is a character range and
 * not a word range because that is what the narration reports: the sentence
 * being spoken, anchored on the page.
 */
const highlightSpec = params.get('highlight');
const highlightRange = (() => {
  if (!highlightSpec) return null;
  const match = highlightSpec.match(/^(\d+)-(\d+)$/);
  if (!match) return null;
  const from = Number(match[1]);
  const to = Number(match[2]);
  return to > from ? { start: from, end: to } : null;
})();

async function main() {
  const root = createRoot(document.getElementById('root')!);

  const response = await fetch('./papyrus-demo.pdf');
  if (!response.ok) throw new Error(`fixture missing: ${response.status}`);
  const doc: PDFDocumentProxy = await openDocument({
    data: new Uint8Array(await response.arrayBuffer()),
  });
  const sizes = await measurePageSizes(doc);
  const reportedPageCount = reportedPageCountParam || doc.numPages;

  /**
   * The seeded annotations, placed once.
   *
   * Built outside the component so the reference is stable across renders — a
   * fresh array each render would remount every mark and lose the test's
   * ability to compare positions between two renders.
   */
  const annotations: Annotation[] = withAnnotations
    ? seedFakeAnnotations('harness', [
        {
          id: 'harness-1',
          page_number: 1,
          annotation_type: annotationType,
          color: annotationColor,
          rotation: annotationRotation,
          selected_text: 'seeded passage',
          rects: [
            {
              x: 0.1,
              y: ANNOTATION_Y[annotationAt] ?? ANNOTATION_Y.mid,
              w: 0.4,
              h: 0.02,
            },
          ],
        },
      ])
    : [];

  /**
   * Seeded bookmarks for the panel's own views (features 510, 517).
   *
   * Only when the panel is mounted: seeding the store for the rail's markers
   * would be pointless, since the rail's markers are passed in directly and are
   * deliberately not read from the store.
   */
  if (withBookmarkPanel) {
    seedFakeBookmarks(
      'harness',
      [
        { id: 'bm-1', page_number: 1, title: 'Chapter three', note: 'the part about Smith' },
        { id: 'bm-2', page_number: 1, title: 'Second one' },
        { id: 'bm-3', page_number: 4, title: 'Much later', folder_id: 'bm-f1' },
      ],
      [{ id: 'bm-f1', name: 'Part one' }],
    );
    // Through the real `recordPageVisit`, so the seeded trail is one the app
    // could actually have produced rather than rows written behind its back.
    await seedReadingHistory('harness', [1, 4, 7, 7]);
  }

  // `openDocument` publishes the real operator table; re-publish it after the
  // override so `pageHasImages` still resolves ids through the real path.
  if (forceImages !== null) {
    const { OPS } = await getPdfJs();
    registerImageOperators(OPS as unknown as Record<string, number>);
    setImageOverride(forceImages === '1');
  }

  const Harness = () => {
    const [page, setPage] = useState(startPage);
    /**
     * Annotations created from a real selection.
     *
     * Held in state so a mark the reader makes is painted immediately, exactly
     * as the app paints it. The created row is also published on `document.title`
     * so a test can read back the angle it was stored against.
     */
    const [created, setCreated] = useState<Annotation[]>([]);
    // Rail width is owned by the parent in the real app (the prefs store), so
    // the harness has to own it too — otherwise resizing does nothing.
    const [railWidth, setRailWidth] = useState(184);
    /**
     * The page's text map, and the runs the highlight covers.
     *
     * The map is built by the text layer itself, from the same items the layer
     * renders, so the character range the narration reports and the runs on the
     * page cannot disagree. The harness then turns the range into the runs to
     * paint, exactly as the reader surface does.
     */
    const [textMap, setTextMap] = useState<TextMap>({ kind: 'empty' });
    // Measured the same way the viewer measures it, so fit is computed against
    // the space the pages actually occupy — not the window.
    const areaRef = useRef<HTMLDivElement>(null);
    const [area, setArea] = useState({ width: 0, height: 0 });

    useEffect(() => {
      const el = areaRef.current;
      if (!el) return;
      // Content box, not border box: the surface's own padding is not available
      // to the page. This mirrors what `PdfViewer` does.
      const measure = () => {
        const style = window.getComputedStyle(el);
        const px = (v: string) => Number.parseFloat(v) || 0;
        setArea({
          width: Math.max(0, el.clientWidth - px(style.paddingLeft) - px(style.paddingRight)),
          height: Math.max(0, el.clientHeight - px(style.paddingTop) - px(style.paddingBottom)),
        });
      };
      measure();
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }, []);

    const size = sizes[page - 1] ?? { width: 600, height: 800 };
    const box = rotatedSize(size, rotation);
    const fitZoom =
      fit === 'none' || area.width === 0
        ? null
        : zoomForFit(fit, box, area, withSpread ? SPREAD_GUTTER_PX : 0, withSpread ? 2 : 1);
    const effectiveZoom = fitZoom ?? zoom;

    /**
     * Every mark the page should paint: the seeded ones plus any the reader
     * has just made.
     *
     * Merged here so the page receives one list, exactly as the app's reader
     * surface does.
     */
    const painted = [...annotations, ...created];

    /**
     * The runs the narration highlight covers.
     *
     * Recomputed from the map whenever either changes, so the mark and the map
     * are never out of step — the same discipline the reader surface keeps.
     */
    const highlight = useMemo(() => {
      if (!highlightRange) return [];
      if (textMap.kind !== 'mapped') return [];
      return itemsForSpan(textMap, highlightRange);
    }, [textMap]);

    /** The map arrives from the text layer; the runs follow from it. */
    const handleTextMap = useCallback((map: TextMap) => {
      setTextMap(map);
    }, []);

    return (
      <div style={{ display: 'flex', height: '100vh', background: 'hsl(40 30% 97%)' }}>
        <div
          ref={areaRef}
          className={`min-w-0 flex-1 overflow-auto ${
            mode === 'continuous' || withOverview ? '' : 'p-6'
          }`}
          // Published so tests can assert the *inputs* to the fit arithmetic as
          // well as its output, rather than reverse-engineering them from pixels.
          data-area-width={Math.round(area.width)}
          data-area-height={Math.round(area.height)}
          data-effective-zoom={effectiveZoom}
        >
          {withOverview ? (
            /*
              Feature 84. The grid replaces the reading surface rather than
              sitting beside it — in the app the two are exclusive strategies,
              and a harness that showed both would be testing a layout that
              cannot exist.

              Both outcomes are published on `document.title`, the same channel
              the toolbar hooks use, so a test can read back *which* way out was
              taken and not merely that the grid went away.
            */
            <OverviewGrid
              document={doc}
              sizes={sizes}
              page={page}
              pageCount={reportedPageCount}
              rotation={rotation}
              tint={tint}
              onOpenPage={(n) => {
                setPage(n);
                document.title = `open:${n}`;
              }}
              onClose={() => {
                document.title = 'closed';
              }}
            />
          ) : mode === 'continuous' ? (
            <StackedPages
              doc={doc}
              zoom={effectiveZoom}
              rotation={rotation}
              tint={tint}
              annotations={painted}
            />
          ) : withSpread ? (
            <SpreadSurface
              document={doc}
              sizes={sizes}
              page={page}
              pageCount={sizes.length}
              zoom={effectiveZoom}
              rotation={rotation}
              autoRotate={autoRotate}
              tint={tint}
              rtl={rtl}
              annotationsByPage={new Map([[1, painted]])}
            />
          ) : (
            <PdfPage
              document={doc}
              pageNumber={page}
              zoom={effectiveZoom}
              rotation={rotation}
              tint={tint}
              annotations={painted}
              highlight={highlight}
              onTextMap={handleTextMap}
              className="relative overflow-hidden rounded-sm bg-white shadow-lg"
            />
          )}
        </div>
        {withRail && (
          <ThumbnailRail
            document={doc}
            sizes={sizes}
            page={page}
            width={railWidth}
            rotation={rotation}
            tint={tint}
            // Feature 149. Passed as sparse maps, which is the shape the backend
            // hands over: only pages that have something on them appear.
            bookmarkCounts={
              bookmarkMarkPages.length > 0
                ? new Map(bookmarkMarkPages.map((n) => [n, 1]))
                : undefined
            }
            onNavigate={setPage}
            onResize={setRailWidth}
            onClose={() => {}}
          />
        )}
        {/*
          Features 147–149. Between the pages and the thumbnail rail, in the same
          order `PdfViewer` puts them, so a test drives the rail where the app
          shows it.

          The marker maps are sparse, exactly as the backend hands them over: only
          pages that have something on them appear. `markedPages` is what turns
          them into the marked set, and it is the same call the app makes.
        */}
        {withMinimap && (
          <ScrollMinimap
            sizes={sizes}
            page={page}
            pageCount={reportedPageCount}
            rotation={rotation}
            bookmarkCounts={
              bookmarkMarkPages.length > 0
                ? new Map(bookmarkMarkPages.map((n) => [n, 1]))
                : undefined
            }
            annotationCounts={
              highlightMarkPages.length > 0
                ? new Map(highlightMarkPages.map((n) => [n, 1]))
                : undefined
            }
            onNavigate={setPage}
          />
        )}
        {withBookmarkPanel && (
          <BookmarkPanel documentId="harness" page={page} onNavigate={setPage} onClose={() => {}} />
        )}
        {(withToolbar || withAnnotate) && (
          <SelectionToolbar
            documentTitle="Papyrus Demo"
            onDefine={(term) => {
              document.title = `defined:${term}`;
            }}
            onNotify={(message) => {
              document.title = `notify:${message}`;
            }}
            onHighlight={
              withAnnotate
                ? (anchor, type, color) => {
                    void fakeCreateAnnotation({
                      document_id: 'harness',
                      page_number: anchor.page,
                      annotation_type: type,
                      selected_text: anchor.text,
                      color: color || '#facc15',
                      rects: anchor.quads,
                      // The angle the page is *drawn* at, taken from the page
                      // itself. The app's reader surface does the same, and the
                      // point of the test is that the two agree.
                      rotation: Number(anchor.pageRotation),
                    }).then((created_) => {
                      setCreated((current) => [...current, created_]);
                      // Published so a test can read back what was stored.
                      document.title = `annotation:${created_.rotation}:${created_.rects.length}`;
                    });
                  }
                : undefined
            }
          />
        )}
      </div>
    );
  };

  root.render(
    <StrictMode>
      <Harness />
    </StrictMode>,
  );
}

/** Continuous mode, without the IPC that `PdfViewer` needs. */
function StackedPages({
  doc,
  zoom,
  rotation,
  tint,
  annotations,
}: {
  doc: PDFDocumentProxy;
  zoom: number;
  rotation: number;
  tint: PageTint;
  annotations: Annotation[];
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {[1, 2, 3].map((n) => (
        <PdfPage
          key={n}
          document={doc}
          pageNumber={n}
          zoom={zoom}
          rotation={rotation}
          tint={tint}
          annotations={n === 1 ? annotations : []}
          className="relative overflow-hidden rounded-sm bg-white shadow-lg"
        />
      ))}
    </div>
  );
}

// Surface a failure as page text: a silently blank fixture is very hard to tell
// apart from a broken renderer.
void main().catch((e: unknown) => {
  document.body.textContent = `fixture failed: ${String(e)}`;
});

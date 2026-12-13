import { useEffect, useRef } from 'react';
import type { PDFPageProxy } from 'pdfjs-dist';
import type { PageViewport } from 'pdfjs-dist/types/src/display/display_utils';
import { useSystem } from '@/store/system';
import { usePrefs } from '@/store/prefs';
import { effectiveDevicePixelRatioCap } from '@/lib/readerWindow';

export interface PdfPageCanvasProps {
  page: PDFPageProxy;
  /** Viewport at the CSS scale, already resolved by {@link PdfPage}. */
  viewport: PageViewport;
  /**
   * The rotation already folded into `viewport` (features 20–22).
   *
   * Needed because the HiDPI raster is a *fresh* viewport built at a higher
   * scale, and `getViewport` would otherwise rebuild it unrotated — a rotated
   * page would paint sideways inside a landscape box.
   */
  rotation: number;
  /** Page number, for the accessible name. */
  pageNumber: number;
}

/**
 * Renders one PDF page to a canvas at a device-pixel-correct scale.
 *
 * Split out from the viewer so the single-page and continuous-scroll views
 * share exactly one rendering path — two implementations of this is how HiDPI
 * blur and render leaks creep in.
 *
 * Takes an already-resolved page and viewport rather than a document and a page
 * number, so the canvas and the text layer are guaranteed to be laid out
 * against the *same* geometry object.
 *
 * **Pages carrying images are never tinted.** Recolouring is a filter on
 * finished pixels, so it cannot tell a photograph from a paragraph — an
 * illustrated plate comes out as a negative, and no filter tuning fixes that,
 * because the damage is already baked in. PDF.js's public render API offers no
 * way to paint the image and vector passes separately, so the honest behaviour
 * is to leave such a page exactly as the author drew it and tint only the pages
 * that are genuinely text. See `pageImages.ts`.
 */
export function PdfPageCanvas({ page, viewport, rotation, pageNumber }: PdfPageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    (async () => {
      try {
        // CSS pixels → device pixels. Without this the canvas is blurry on any
        // HiDPI display, which is most laptops.
        // Feature 121: the render quality is a device-pixel-ratio cap, and
        // the memory mode can lower that cap further. A quality that does
        // not change a number is a label.
        const { renderQuality, memoryMode } = usePrefs.getState();
        const dpr = Math.min(
          window.devicePixelRatio || 1,
          effectiveDevicePixelRatioCap(renderQuality, memoryMode),
        );
        const raster = page.getViewport({ scale: viewport.scale * dpr, rotation });

        canvas.width = Math.floor(raster.width);
        canvas.height = Math.floor(raster.height);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        // PDF.js needs an explicit identity transform or the viewport is
        // applied twice on re-render.
        ctx.setTransform(1, 0, 0, 1, 0, 0);

        const task = page.render({
          canvasContext: ctx,
          viewport: raster,
          // Paint an opaque sheet. Without it, transparent PNG regions show the
          // dark app background through the page.
          background: 'rgb(255, 255, 255)',
        });
        renderTaskRef.current = task;
        const started = performance.now();
        await task.promise;

        // Feature 1008. The render time is measured here, because this is the
        // only place that knows it: the canvas knows when its own draw
        // finished. The number goes to the diagnostics panel, where a figure
        // that was not measured is left out rather than shown as zero.
        useSystem.getState().reportRender(performance.now() - started);
      } catch (e) {
        // Cancellation is the normal path when a page scrolls out of range or
        // the zoom changes mid-render; only genuine failures are worth logging.
        if ((e as { name?: string })?.name !== 'RenderingCancelledException') {
          console.error(`failed to render page ${pageNumber}`, e);
        }
      }
    })();

    return () => {
      // Cancel rather than abandon: an in-flight render holds a worker slot.
      renderTaskRef.current?.cancel();
      renderTaskRef.current = null;
    };
  }, [page, viewport, rotation, pageNumber]);

  return (
    <canvas
      ref={canvasRef}
      // The text layer stacked on top carries the readable content; exposing
      // the canvas as an image as well would announce every page twice.
      //
      // No tint class here on purpose: the filter belongs on the page box in
      // `PdfPage`, which is what keeps the canvas and the text layer moving
      // together — and it is where the image check is made.
      aria-hidden
      className="block"
    />
  );
}

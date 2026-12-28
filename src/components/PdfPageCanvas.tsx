import { useEffect, useRef, useState } from 'react';
import type { PDFPageProxy } from 'pdfjs-dist';
import type { PageViewport } from 'pdfjs-dist/types/src/display/display_utils';
import { useSystem } from '@/store/system';
import { usePrefs } from '@/store/prefs';
import { effectiveDevicePixelRatioCap } from '@/lib/readerWindow';

const MAX_CANVAS_DIM = 4096;
const MAX_CANVAS_PIXELS = 16_777_216;

export interface PdfPageCanvasProps {
  page: PDFPageProxy;
  viewport: PageViewport;
  /** Extra rotation in degrees (already folded into `viewport`). */
  rotation: number;
  pageNumber: number;
  /** False for thumbnails so tiny previews do not overwrite reader render timings. */
  reportTiming?: boolean;
}

/** Renders one PDF page to a canvas at a capped, HiDPI-correct scale. */
export function PdfPageCanvas({
  page,
  viewport,
  rotation,
  pageNumber,
  reportTiming = true,
}: PdfPageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);

  const renderQuality = usePrefs((s) => s.renderQuality);
  const memoryMode = usePrefs((s) => s.memoryMode);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    setRenderError(null);

    (async () => {
      try {
        const baseDpr = Math.min(
          window.devicePixelRatio || 1,
          effectiveDevicePixelRatioCap(renderQuality, memoryMode),
        );
        const totalRotation = (((page.rotate || 0) + rotation) % 360 + 360) % 360;
        let rasterScale = viewport.scale * baseDpr;
        let raster = page.getViewport({ scale: rasterScale, rotation: totalRotation });

        // Clamp backing-store dimensions so huge PDFs at 400% zoom never exceed browser limits.
        const dimRatio = Math.min(
          1,
          MAX_CANVAS_DIM / Math.max(1, raster.width),
          MAX_CANVAS_DIM / Math.max(1, raster.height),
        );
        const area = raster.width * raster.height;
        const areaRatio = area > MAX_CANVAS_PIXELS ? Math.sqrt(MAX_CANVAS_PIXELS / area) : 1;
        const clampRatio = Math.min(dimRatio, areaRatio);
        if (clampRatio < 1) {
          rasterScale *= clampRatio;
          raster = page.getViewport({ scale: rasterScale, rotation: totalRotation });
        }

        if (cancelled) return;
        canvas.width = Math.max(1, Math.floor(raster.width));
        canvas.height = Math.max(1, Math.floor(raster.height));
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(1, 0, 0, 1, 0, 0);

        const task = page.render({
          canvasContext: ctx,
          viewport: raster,
          background: 'rgb(255, 255, 255)',
        });
        renderTaskRef.current = task;
        const started = performance.now();
        await task.promise;

        if (!cancelled && reportTiming) {
          useSystem.getState().reportRender(performance.now() - started);
        }
      } catch (e) {
        if (cancelled) return;
        if ((e as { name?: string })?.name !== 'RenderingCancelledException') {
          console.error(`failed to render page ${pageNumber}`, e);
          setRenderError(e instanceof Error ? e.message : 'Render failed');
        }
      }
    })();

    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel();
      renderTaskRef.current = null;
    };
  }, [page, viewport, rotation, pageNumber, renderQuality, memoryMode, reportTiming]);

  // Release canvas GPU/WebKit backing store on unmount.
  useEffect(
    () => () => {
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    },
    [],
  );

  return (
    <div className="relative" style={{ width: viewport.width, height: viewport.height }}>
      <canvas ref={canvasRef} aria-hidden className="block" />
      {renderError && (
        <div
          role="alert"
          className="absolute inset-0 flex items-center justify-center bg-surface/90 p-4 text-center text-xs text-destructive"
        >
          Could not render page {pageNumber}: {renderError}
        </div>
      )}
    </div>
  );
}

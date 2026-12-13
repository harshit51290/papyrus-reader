import { useCallback, useRef, useState } from 'react';
import { Activity, Loader2 } from 'lucide-react';
import { getCurrentDocument } from '@/lib/pdfDocumentRegistry';
import {
  benchmarkPageCount,
  benchmarkScale,
  summariseTimings,
  type RenderBenchmark,
} from '@/lib/renderBenchmark';

/**
 * The render benchmark (feature 1010).
 *
 * ## What it measures, and what it does not
 *
 * It measures **PDF.js rendering a page to a canvas** — the work the reader
 * waits for while turning a page. It does not measure the Rust core, the
 * search index or the text extraction: those have their own numbers in the
 * performance section above.
 *
 * ## Why the pages are rendered off-screen
 *
 * A benchmark that rendered into the visible canvas would change the thing it
 * measures — the page would appear, the scroll position would move, and the
 * reader's own reading would be interrupted by a diagnostics tool. So the
 * benchmark renders into a canvas that is never added to the document: it is
 * detached, it is not in the layout, and the reader sees a progress line and
 * a table of numbers instead.
 *
 * ## Why the first page is measured too
 *
 * The first page of a document is the slowest one — the fonts are loaded, the
 * caches are cold — and it is the page the reader actually waits for when they
 * open the file. Dropping it would make the benchmark report the speed of a
 * *warm* document, which is the number nobody is waiting for. So every page is
 * measured and the summary names which statistic it is showing.
 */
export interface RenderBenchmarkProps {
  /** How many pages to render. Clamped to the benchmark's own range. */
  pages?: number;
}

export function RenderBenchmark({ pages = 8 }: RenderBenchmarkProps) {
  const [result, setResult] = useState<RenderBenchmark | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const run = useCallback(async () => {
    const pdf = getCurrentDocument();
    if (!pdf) {
      setError('Open a document first: there is nothing to render.');
      setResult(null);
      return;
    }

    setRunning(true);
    setError(null);
    setResult(null);

    try {
      const count = benchmarkPageCount(pdf.numPages, pages);
      const timings: number[] = [];

      for (let number = 1; number <= count; number += 1) {
        const page = await pdf.getPage(number);
        const viewport = page.getViewport({
          scale: benchmarkScale(page.getViewport({ scale: 1 }).width),
        });
        const canvas = canvasRef.current ?? window.document.createElement('canvas');
        canvasRef.current = canvas;
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext('2d');
        if (!context) throw new Error('This browser gave the benchmark no 2D canvas.');

        const started = performance.now();
        const task = page.render({
          canvasContext: context,
          viewport,
          background: 'rgb(255, 255, 255)',
        });
        await task.promise;
        timings.push(performance.now() - started);
      }

      setResult(summariseTimings(timings));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }, [pages]);

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void run()}
          disabled={running}
          aria-label="Run the render benchmark"
          className="inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
        >
          {running ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          ) : (
            <Activity className="h-3.5 w-3.5" aria-hidden />
          )}
          {running ? 'Rendering…' : 'Run benchmark'}
        </button>
        <span className="text-xs text-muted-foreground">
          {running ? 'Rendering pages off-screen' : 'Renders pages off-screen'}
        </span>
      </div>

      {error !== null && (
        <p role="status" className="text-xs text-destructive">
          {error}
        </p>
      )}

      {result !== null && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
          <Row label="Pages rendered" value={`${result.pages} pages`} />
          <Row label="Median page" value={`${result.median_ms.toFixed(1)} ms`} />
          <Row label="Slowest page" value={`${result.slowest_ms.toFixed(1)} ms`} />
          <Row label="Fastest page" value={`${result.fastest_ms.toFixed(1)} ms`} />
          <Row label="95th percentile" value={`${result.p95_ms.toFixed(1)} ms`} />
          <Row label="Throughput" value={`${result.pages_per_second.toFixed(1)} pages/second`} />
        </dl>
      )}
    </div>
  );
}

/** A label and a value, in the diagnostics panel's own shape. */
function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  );
}

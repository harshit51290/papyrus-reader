/**
 * Rendering decisions that are policy and arithmetic, not canvas code: which
 * pages a lazy viewer must render, whether to ask for a GPU canvas, what
 * battery saver changes, how a reader's highlight colour is validated, and a
 * runnable search benchmark (features 120, 122, 123, 299 and 600).
 *
 * The canvas itself stays in `PdfPageCanvas.tsx`; these values are what it
 * reads. Nothing here claims a frame rate — the benchmark measures whatever
 * search function the caller supplies and reports only what it observed.
 */

// ---- 120. Lazy page rendering ----------------------------------------------

/** The contiguous pages the viewer must keep mounted. */
export interface PageWindow {
  readonly first: number;
  readonly last: number;
  readonly pages: readonly number[];
}

/**
 * Which pages to render for a viewport, plus a buffer on each side.
 *
 * Pages are 1-based; indices are 0-based. A shorter-than-viewport document
 * renders all of its pages, and an empty document renders none. Without the
 * buffer, scrolling would show a blank frame for one paint on every page.
 */
export function visiblePageWindow(
  scrollTop: number,
  viewportHeight: number,
  pageHeights: readonly number[],
  bufferPages = 1,
): PageWindow {
  if (pageHeights.length === 0 || viewportHeight <= 0) {
    return { first: 1, last: 0, pages: [] };
  }
  let offset = 0;
  let firstIndex = pageHeights.length - 1;
  let lastIndex = 0;
  for (let index = 0; index < pageHeights.length; index += 1) {
    const height = Math.max(1, pageHeights[index]);
    const top = offset;
    const bottom = offset + height;
    if (bottom > scrollTop && top < scrollTop + viewportHeight) {
      firstIndex = Math.min(firstIndex, index);
      lastIndex = Math.max(lastIndex, index);
    }
    offset = bottom;
  }
  // A scroll position past the last page still shows the final page.
  lastIndex = Math.max(lastIndex, Math.min(firstIndex, pageHeights.length - 1));
  const start = Math.max(0, firstIndex - Math.max(0, bufferPages));
  const end = Math.min(pageHeights.length - 1, lastIndex + Math.max(0, bufferPages));
  const pages: number[] = [];
  for (let index = start; index <= end; index += 1) pages.push(index + 1);
  return { first: start + 1, last: end + 1, pages };
}

// ---- 122. GPU-accelerated canvas toggle -----------------------------------

/** The reader's preference, distinct from what the machine can do. */
export type CanvasPreference = 'auto' | 'gpu' | 'cpu';

export function effectiveCanvas(
  preference: CanvasPreference,
  gpuAvailable: boolean,
): 'gpu' | 'cpu' {
  if (preference === 'cpu' || !gpuAvailable) return 'cpu';
  if (preference === 'gpu') return 'gpu';
  return gpuAvailable ? 'gpu' : 'cpu';
}

export function canvasLabel(backend: 'gpu' | 'cpu'): string {
  return backend === 'gpu' ? 'GPU canvas' : 'CPU canvas';
}

// ---- 123. Battery-saver rendering -----------------------------------------

/** What each quality level changes, as plain values the viewer can apply. */
export interface RenderQuality {
  readonly deviceScaleCap: number;
  readonly shadows: boolean;
  readonly animatedTransitions: boolean;
  readonly bufferPages: number;
}

export type QualityMode = 'full' | 'balanced' | 'saver';

export const RENDER_QUALITY: Readonly<Record<QualityMode, RenderQuality>> = {
  full: { deviceScaleCap: 2, shadows: true, animatedTransitions: true, bufferPages: 2 },
  balanced: { deviceScaleCap: 1.5, shadows: true, animatedTransitions: false, bufferPages: 1 },
  saver: { deviceScaleCap: 1, shadows: false, animatedTransitions: false, bufferPages: 1 },
};

/** Saver kicks in below 20%, or at 10% while unplugged. */
export function qualityForBattery(percent: number, charging: boolean): QualityMode {
  if (!Number.isFinite(percent)) return 'balanced';
  if (percent <= 10 && !charging) return 'saver';
  if (percent <= 20) return 'balanced';
  return 'full';
}

// ---- 299. Highlight colour customization ----------------------------------

/** A preset the reader can pick without touching a colour wheel. */
export interface HighlightPreset {
  readonly id: string;
  readonly label: string;
  readonly hex: string;
}

export const HIGHLIGHT_PRESETS: readonly HighlightPreset[] = [
  { id: 'amber', label: 'Amber', hex: '#f5c451' },
  { id: 'mint', label: 'Mint', hex: '#8fd9b6' },
  { id: 'sky', label: 'Sky', hex: '#9cc9f5' },
  { id: 'rose', label: 'Rose', hex: '#f2a7b8' },
];

/** A preset id, or a well-formed custom `#rrggbb` value. */
export function normaliseHighlightColor(value: string): string | null {
  const trimmed = value.trim();
  const preset = HIGHLIGHT_PRESETS.find((entry) => entry.id === trimmed || entry.hex === trimmed);
  if (preset !== undefined) return preset.hex;
  return /^#[0-9a-f]{6}$/i.test(trimmed) ? trimmed.toLowerCase() : null;
}

/** Luminance of a hex colour, used to keep light marks off light pages. */
export function highlightLuminance(hex: string): number | null {
  const safe = normaliseHighlightColor(hex);
  if (safe === null) return null;
  const channels = [1, 3, 5].map((index) => parseInt(safe.slice(index, index + 2), 16) / 255);
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

// ---- 600. Search performance benchmark ------------------------------------

/** What a benchmark run over a set of queries observed. */
export interface SearchBenchmark {
  readonly queryCount: number;
  readonly totalMs: number;
  readonly avgMs: number;
  readonly results: readonly number[];
}

/**
 * Run a search function over every query with an injected clock.
 *
 * The benchmark reports what it measured: it never guesses a score, and an
 * empty query list produces a zero result rather than a division by NaN.
 */
export function runSearchBenchmark(
  search: (query: string) => number,
  queries: readonly string[],
  now: () => number,
): SearchBenchmark {
  const started = now();
  const results = queries.map((query) => Math.max(0, search(query)));
  const totalMs = Math.max(0, now() - started);
  return {
    queryCount: queries.length,
    totalMs,
    avgMs: queries.length === 0 ? 0 : totalMs / queries.length,
    results,
  };
}

export function benchmarkLabel(benchmark: SearchBenchmark): string {
  return `${benchmark.queryCount} queries, ${benchmark.avgMs.toFixed(1)} ms each`;
}

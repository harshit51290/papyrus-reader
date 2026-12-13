/**
 * The render benchmark: what the reader learns from it.
 *
 * ## Why a benchmark and not a stopwatch
 *
 * A single page render is one sample of a process that draws differently on
 * the first page (the fonts are loaded, the caches are cold) and on the
 * hundredth (everything is warm). A number taken from either tells the reader
 * about the first read or about a warm cache, and neither is the number they
 * will see while reading. So the benchmark takes *several* samples and reports
 * the distribution, and the summary names which statistic it is showing.
 *
 * ## Why the statistics are here and not in the component
 *
 * The arithmetic is the part that can be wrong in a way nobody sees: a
 * percentile computed over a sorted copy, an average over an empty list, a
 * "pages per second" derived from a zero elapsed time. Each of those is a
 * number on a diagnostics screen, and a wrong number there is worse than no
 * number. So the arithmetic lives in a pure module with tests, and the
 * component only renders.
 */

/** The most pages one benchmark run will render. */
export const MAX_BENCHMARK_PAGES = 20;

/** The fewest pages a benchmark will render. Below this, the numbers are noise. */
export const MIN_BENCHMARK_PAGES = 3;

/**
 * What one benchmark run measured.
 *
 * Every duration is in milliseconds, because a benchmark of a page render that
 * reports seconds would show "0.1" for every page and tell the reader
 * nothing.
 */
export interface RenderBenchmark {
  /** How many pages were rendered. */
  pages: number;
  /** The fastest page, in milliseconds. */
  fastest_ms: number;
  /** The slowest page, in milliseconds. */
  slowest_ms: number;
  /** The mean page, in milliseconds. */
  mean_ms: number;
  /** The median page, in milliseconds — the page a reader actually meets. */
  median_ms: number;
  /** The ninety-fifth percentile, in milliseconds — the page a reader waits for. */
  p95_ms: number;
  /** The whole run, in milliseconds. */
  total_ms: number;
  /** How many pages the machine rendered per second. */
  pages_per_second: number;
}

/**
 * The statistics of a set of render times.
 *
 * An empty set has no statistics, so the result is `null` rather than a row of
 * zeroes: "no pages were rendered" and "every page took 0 ms" are different
 * facts, and a diagnostics panel that cannot tell them apart is lying.
 *
 * The p95 is the nearest-rank percentile: the value at position
 * `ceil(0.95 * n) - 1` of the sorted samples. Nearest-rank is used rather
 * than an interpolating estimate because every reported figure is then a
 * number the machine actually produced.
 */
export function summariseTimings(timings: number[]): RenderBenchmark | null {
  const samples = timings.filter((ms) => Number.isFinite(ms) && ms >= 0);
  if (samples.length === 0) return null;

  const sorted = [...samples].sort((a, b) => a - b);
  const total = samples.reduce((sum, ms) => sum + ms, 0);
  const pages = samples.length;

  const at = (index: number): number => sorted[Math.min(index, pages - 1)];
  const rank = (fraction: number): number => Math.min(pages - 1, Math.ceil(fraction * pages) - 1);

  return {
    pages,
    fastest_ms: at(0),
    slowest_ms: at(pages - 1),
    mean_ms: total / pages,
    median_ms: at(rank(0.5)),
    p95_ms: at(rank(0.95)),
    total_ms: total,
    pages_per_second: total > 0 ? (pages * 1000) / total : 0,
  };
}

/**
 * How many pages a benchmark should render.
 *
 * The request is clamped to a range: fewer than three pages is noise, and
 * more than twenty is a long enough wait that a reader closes the panel. The
 * document's own length caps it further, because a three-page document has
 * three pages to measure.
 */
export function benchmarkPageCount(documentPages: number, requested: number): number {
  const capped = Math.min(
    Math.max(Math.trunc(requested), MIN_BENCHMARK_PAGES),
    MAX_BENCHMARK_PAGES,
  );
  return Math.max(1, Math.min(capped, Math.max(1, Math.trunc(documentPages))));
}

/**
 * The scale the benchmark renders at.
 *
 * One, because the benchmark measures the *rendering* and not the *resolution*:
 * a benchmark at a device-pixel ratio would measure the reader's display, not
 * the machine's speed, and the same machine would score differently on two
 * laptops. The page's own width at scale one is what is used, so the number
 * is a property of the document and the machine rather than of the screen.
 */
export function benchmarkScale(pageWidthPoints: number): number {
  if (!Number.isFinite(pageWidthPoints) || pageWidthPoints <= 0) return 1;
  return 1;
}

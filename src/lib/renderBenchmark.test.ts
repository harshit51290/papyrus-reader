import { describe, expect, it } from 'vitest';
import {
  benchmarkPageCount,
  benchmarkScale,
  summariseTimings,
  MAX_BENCHMARK_PAGES,
  MIN_BENCHMARK_PAGES,
} from '@/lib/renderBenchmark';

describe('summariseTimings', () => {
  it('reports nothing for an empty set rather than a row of zeroes', () => {
    expect(summariseTimings([])).toBeNull();
  });

  it('reports the median, not the mean, as the page a reader meets', () => {
    // One slow page and four fast ones. The mean is pulled up by the outlier;
    // the median is not.
    const summary = summariseTimings([10, 10, 10, 10, 100]);

    expect(summary).not.toBeNull();
    expect(summary?.median_ms).toBe(10);
    expect(summary?.mean_ms).toBeCloseTo(28, 5);
    expect(summary?.slowest_ms).toBe(100);
    expect(summary?.fastest_ms).toBe(10);
  });

  it('reports a page rate that agrees with the total time', () => {
    const summary = summariseTimings([100, 100, 100, 100]);

    expect(summary?.total_ms).toBe(400);
    expect(summary?.pages_per_second).toBeCloseTo(10, 5);
  });

  it('reports the slowest page as the ninety-fifth percentile when there is one', () => {
    const summary = summariseTimings([5, 5, 5, 5, 5, 5, 5, 5, 5, 500]);

    expect(summary?.p95_ms).toBe(500);
  });

  it('ignores a timing that is not a number', () => {
    const summary = summariseTimings([10, Number.NaN, 20, -5]);

    expect(summary?.pages).toBe(2);
    expect(summary?.fastest_ms).toBe(10);
    expect(summary?.slowest_ms).toBe(20);
  });

  it('reports no pages per second when nothing took any time', () => {
    const summary = summariseTimings([0, 0]);

    expect(summary?.pages_per_second).toBe(0);
    expect(summary?.total_ms).toBe(0);
  });
});

describe('benchmarkPageCount', () => {
  it('never asks for fewer pages than the benchmark needs', () => {
    expect(benchmarkPageCount(100, 1)).toBe(MIN_BENCHMARK_PAGES);
  });

  it('never asks for more pages than the benchmark will run', () => {
    expect(benchmarkPageCount(1000, 500)).toBe(MAX_BENCHMARK_PAGES);
  });

  it('never asks for more pages than the document has', () => {
    expect(benchmarkPageCount(4, 20)).toBe(4);
  });

  it('asks for a short document rather than nothing', () => {
    expect(benchmarkPageCount(1, 8)).toBe(1);
  });
});

describe('benchmarkScale', () => {
  it('renders at scale one whatever the page is', () => {
    expect(benchmarkScale(595)).toBe(1);
    expect(benchmarkScale(1)).toBe(1);
  });

  it('falls back to scale one for a page with no width', () => {
    expect(benchmarkScale(0)).toBe(1);
    expect(benchmarkScale(Number.NaN)).toBe(1);
  });
});

import { describe, expect, it, vi } from 'vitest';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  FALLBACK_PAGE_SIZE,
  measurePageSizes,
  scaleForWidth,
  scaledSize,
  type PageSize,
} from '@/lib/pageGeometry';

/** A document whose pages report a given size; `fail` pages throw instead. */
function makeDoc(
  sizes: Array<{ width: number; height: number } | 'fail'>,
  onGetPage?: (n: number) => void,
): PDFDocumentProxy {
  return {
    numPages: sizes.length,
    fingerprints: ['fp'],
    getPage: vi.fn(async (n: number) => {
      onGetPage?.(n);
      const size = sizes[n - 1];
      if (size === 'fail') throw new Error('corrupt page');
      return {
        pageNumber: n,
        getViewport: ({ scale = 1 }: { scale?: number } = {}) => ({
          scale,
          width: size.width * scale,
          height: size.height * scale,
        }),
        cleanup: vi.fn(),
      };
    }),
  } as unknown as PDFDocumentProxy;
}

const PORTRAIT = { width: 600, height: 800 };
const LANDSCAPE = { width: 800, height: 600 };

describe('scaledSize', () => {
  it('multiplies both dimensions by the scale', () => {
    expect(scaledSize(PORTRAIT, 2)).toEqual({ width: 1200, height: 1600 });
    expect(scaledSize(PORTRAIT, 0.5)).toEqual({ width: 300, height: 400 });
  });

  it('is the identity at scale 1', () => {
    expect(scaledSize(PORTRAIT, 1)).toEqual(PORTRAIT);
  });
});

describe('scaleForWidth', () => {
  it('gives every page the same rendered width', () => {
    // The point of the rail: a landscape page and a portrait page both come out
    // the same width, and differ only in height.
    const portrait = scaleForWidth(PORTRAIT, 148);
    const landscape = scaleForWidth(LANDSCAPE, 148);

    expect(scaledSize(PORTRAIT, portrait).width).toBeCloseTo(148, 6);
    expect(scaledSize(LANDSCAPE, landscape).width).toBeCloseTo(148, 6);
    // And the portrait one comes out taller.
    expect(scaledSize(PORTRAIT, portrait).height).toBeGreaterThan(
      scaledSize(LANDSCAPE, landscape).height,
    );
  });

  it('falls back to 1 for a degenerate page or a non-positive width', () => {
    expect(scaleForWidth({ width: 0, height: 100 }, 148)).toBe(1);
    expect(scaleForWidth(PORTRAIT, 0)).toBe(1);
    expect(scaleForWidth(PORTRAIT, -10)).toBe(1);
  });
});

describe('measurePageSizes', () => {
  it('measures every page at scale 1', async () => {
    const doc = makeDoc([PORTRAIT, LANDSCAPE, PORTRAIT]);
    expect(await measurePageSizes(doc)).toEqual([PORTRAIT, LANDSCAPE, PORTRAIT]);
  });

  it('measures at scale 1, not at the current zoom', async () => {
    // If this measured at the render scale the sizes would be zoom-dependent,
    // and the shared cache would have to be invalidated on every zoom step.
    const doc = makeDoc([PORTRAIT]);
    const [size] = await measurePageSizes(doc);

    expect(size).toEqual(PORTRAIT);
    expect(size.height).toBe(800);
  });

  it('substitutes a real paper size for a page that will not parse', async () => {
    const doc = makeDoc([PORTRAIT, 'fail', PORTRAIT]);
    const sizes = await measurePageSizes(doc);

    expect(sizes[1]).toEqual(FALLBACK_PAGE_SIZE);
    // The pages around it are unaffected, so their offsets stay right.
    expect(sizes[0]).toEqual(PORTRAIT);
    expect(sizes[2]).toEqual(PORTRAIT);
    expect(sizes).toHaveLength(3);
  });

  it('substitutes for a zero-sized MediaBox rather than emitting zero', async () => {
    // A zero height would make offsets non-monotonic and break the search in
    // `pageAtScrollTop`.
    const doc = makeDoc([{ width: 0, height: 0 }]);
    expect(await measurePageSizes(doc)).toEqual([FALLBACK_PAGE_SIZE]);
  });

  it('always returns a slot per page, so nothing shifts', async () => {
    const doc = makeDoc(['fail', 'fail', 'fail']);
    expect(await measurePageSizes(doc)).toHaveLength(3);
  });

  it('reports progress as it goes so a partial layout can paint', async () => {
    const doc = makeDoc(Array.from({ length: 45 }, () => PORTRAIT));
    const batches: number[] = [];

    await measurePageSizes(doc, (sizes) => batches.push(sizes.length));

    // Chunked at 20, so a long document arrives incrementally rather than all
    // at once after a long blank pause.
    expect(batches.length).toBeGreaterThan(1);
    expect(batches).toEqual([20, 40, 45]);
  });

  it('reports a snapshot, not the live array', async () => {
    const doc = makeDoc(Array.from({ length: 45 }, () => PORTRAIT));
    const batches: PageSize[][] = [];

    await measurePageSizes(doc, (sizes) => batches.push(sizes));

    // Three batches. If the caller kept a reference to the live array, every
    // entry here would show the final length of 45.
    expect(batches.map((b) => b.length)).toEqual([20, 40, 45]);
  });

  it('closes each page after measuring it', async () => {
    // A page proxy holds a worker slot; 583 un-closed pages is a real leak.
    const cleaned: number[] = [];
    const doc = {
      numPages: 3,
      fingerprints: ['fp'],
      getPage: async (n: number) => ({
        pageNumber: n,
        getViewport: () => ({ scale: 1, width: 600, height: 800 }),
        cleanup: () => cleaned.push(n),
      }),
    } as unknown as PDFDocumentProxy;

    await measurePageSizes(doc);
    expect(cleaned).toEqual([1, 2, 3]);
  });

  it('bails out of a long pass once cancelled', async () => {
    // Cancellation is how closing a document mid-measurement stops a 583-page
    // walk that nobody is waiting for any more.
    const doc = makeDoc(Array.from({ length: 45 }, () => PORTRAIT));
    let cancelled = false;

    const sizes = await measurePageSizes(
      doc,
      () => {
        cancelled = true;
      },
      () => cancelled,
    );

    // The first chunk completed, then the next iteration saw the flag.
    expect(sizes).toHaveLength(20);
  });

  it('returns nothing for a document with no pages', async () => {
    expect(await measurePageSizes(makeDoc([]))).toEqual([]);
  });
});

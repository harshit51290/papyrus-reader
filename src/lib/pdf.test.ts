import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  describePdfOpenError,
  isPlausiblePageCount,
  MAX_PLAUSIBLE_PAGE_COUNT,
  openDocument,
  PdfOpenError,
  pdfOpenErrorKind,
} from '@/lib/pdf';

/**
 * Regression tests for the PDF.js buffer-transfer contract.
 *
 * `getDocument` transfers the supplied ArrayBuffer to its worker, detaching
 * it. That is invisible in a single open, and only surfaces as a hard failure
 * on the *second* open — which is exactly what React StrictMode does in
 * development.
 */

const getDocumentMock = vi.fn();

vi.mock('pdfjs-dist', () => ({
  getDocument: (...args: unknown[]) => getDocumentMock(...args),
  GlobalWorkerOptions: { workerSrc: '' },
  // `getPdfJs` publishes these on load so page tinting can tell artwork from
  // text. The values match PDF.js's, and `pageImages.test.ts` pins the
  // behaviour they drive.
  OPS: {
    paintImageXObject: 85,
    paintInlineImageXObject: 86,
    paintImageXObjectRepeat: 88,
    paintImageMaskXObject: 83,
    paintImageMaskXObjectRepeat: 89,
    paintInlineImageXObjectGroup: 87,
    paintImageXObjectGroup: 88,
    paintImageMaskXObjectGroup: 84,
    beginImageData: 64,
  },
}));

/**
 * PDF.js returns a loading *task* whose `.promise` settles on the document —
 * mirroring that shape is what makes the mock faithful.
 */
function task(doc: unknown = { numPages: 1 }) {
  return { promise: Promise.resolve(doc), destroy: vi.fn(), onProgress: null };
}

beforeEach(() => {
  getDocumentMock.mockReset();
  getDocumentMock.mockImplementation(() => task());
});

describe('openDocument', () => {
  it("leaves the caller's bytes intact", async () => {
    // Stand in for PDF.js's transfer: the real one neuters the buffer.
    getDocumentMock.mockImplementation((opts: { data: Uint8Array }) => {
      opts.data = new Uint8Array(new ArrayBuffer(0)); // detached
      return task();
    });

    const source = { data: new Uint8Array([1, 2, 3, 4]) };
    await openDocument(source);

    // The store keeps `source.data` and reopens from it; a detached buffer here
    // is what produces "An ArrayBuffer is detached and could not be cloned".
    expect(source.data).toHaveLength(4);
    expect([...source.data]).toEqual([1, 2, 3, 4]);
  });

  it('can be called twice with the same source', async () => {
    const source = { data: new Uint8Array([9, 8, 7]) };
    await openDocument(source);
    await expect(openDocument(source)).resolves.toBeTruthy();
    expect([...source.data]).toEqual([9, 8, 7]);
  });

  it('copies even when the view is already tight', async () => {
    const source = { data: new Uint8Array([1, 2]) };
    await openDocument(source);

    const passed = getDocumentMock.mock.calls[0][0] as { data: Uint8Array };
    expect(passed.data).not.toBe(source.data);
    expect([...passed.data]).toEqual([1, 2]);
  });

  it('copies a view into a larger buffer', async () => {
    // A sub-view is what previously slipped through the offset check.
    const backing = new Uint8Array([0, 0, 5, 6, 0]);
    const view = backing.subarray(2, 4);
    const source = { data: view };

    await openDocument(source);

    const passed = getDocumentMock.mock.calls[0][0] as { data: Uint8Array };
    expect([...passed.data]).toEqual([5, 6]);
    // A tight copy: offset 0, length equal to the buffer length.
    expect(passed.data.byteOffset).toBe(0);
    expect(passed.data.byteLength).toBe(passed.data.buffer.byteLength);
  });

  it('keeps the document in memory rather than streaming', async () => {
    await openDocument({ data: new Uint8Array([1]) });
    const opts = getDocumentMock.mock.calls[0][0] as { disableStream: boolean };
    expect(opts.disableStream).toBe(true);
  });
});

describe('open-failure classification', () => {
  it('accepts plausible page counts and refuses absurd ones', () => {
    expect(isPlausiblePageCount(1)).toBe(true);
    expect(isPlausiblePageCount(500)).toBe(true);
    expect(isPlausiblePageCount(MAX_PLAUSIBLE_PAGE_COUNT)).toBe(true);
    expect(isPlausiblePageCount(MAX_PLAUSIBLE_PAGE_COUNT + 1)).toBe(false);
    expect(isPlausiblePageCount(0)).toBe(false);
    expect(isPlausiblePageCount(-3)).toBe(false);
    expect(isPlausiblePageCount(2.5)).toBe(false);
    expect(isPlausiblePageCount(Number.NaN)).toBe(false);
    expect(isPlausiblePageCount('12')).toBe(false);
    expect(isPlausiblePageCount(null)).toBe(false);
    expect(isPlausiblePageCount(undefined)).toBe(false);
  });

  it('carries its kind and a plain message on PdfOpenError', () => {
    const err = new PdfOpenError('empty');
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('PdfOpenError');
    expect(err.kind).toBe('empty');
    expect(err.message.toLowerCase()).toContain('empty');
    expect(pdfOpenErrorKind(err)).toBe('empty');
  });

  it('recognizes a password-protected document', () => {
    expect(pdfOpenErrorKind(new Error('Password required to open the document'))).toBe('encrypted');
    expect(describePdfOpenError(new Error('password-protected'))).toContain('password');
  });

  it('treats load and cancellation failures as reader-unavailable, not damage', () => {
    const cancelled = Object.assign(new Error('Rendering cancelled'), {
      name: 'RenderingCancelledException',
    });
    expect(pdfOpenErrorKind(cancelled)).toBe('unavailable');
    expect(pdfOpenErrorKind(new Error('Failed to fetch dynamically imported module'))).toBe(
      'unavailable',
    );
  });

  it('falls back to damaged for anything unrecognized, in plain words', () => {
    expect(pdfOpenErrorKind(new Error('Invalid PDF header at /secret/path/file.pdf'))).toBe(
      'damaged',
    );
    expect(pdfOpenErrorKind(null)).toBe('damaged');
    expect(pdfOpenErrorKind('boom')).toBe('damaged');
    const plain = describePdfOpenError(new Error('Invalid PDF header at /secret/path/file.pdf'));
    expect(plain).not.toContain('/secret/path');
    expect(plain).not.toContain('Invalid PDF header');
    expect(plain.toLowerCase()).toContain('could not be opened');
  });

  it('refuses an empty source before touching the worker', async () => {
    const callsBefore = getDocumentMock.mock.calls.length;
    await expect(openDocument({ data: new Uint8Array(0) })).rejects.toMatchObject({
      kind: 'empty',
    });
    expect(getDocumentMock.mock.calls.length).toBe(callsBefore);
  });
});

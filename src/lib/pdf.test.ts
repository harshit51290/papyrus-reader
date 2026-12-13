import { describe, expect, it, vi, beforeEach } from 'vitest';
import { openDocument } from '@/lib/pdf';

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

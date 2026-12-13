/**
 * The export IPC wrappers.
 *
 * The wrappers are the seam between the UI and the Rust core, so the tests
 * pin three things: each command is called with the name and argument shape
 * the Rust side pinned, the closed format sets are mapped rather than
 * forwarded, and the browser path refuses honestly instead of pretending to
 * export something.
 *
 * The IPC layer (`@tauri-apps/api/core`) is mocked; everything else — the
 * argument mapping, the parsers, the refusals — runs for real.
 */

import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  exportAnnotationsAs,
  exportAnnotationsToFile,
  extractEmbeddedFiles,
  extractFonts,
  extractPages,
  extractText,
  imagesToPdf,
  mergePdfs,
  splitPdf,
} from '@/lib/exportApi';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

/** Flips the Tauri bridge detection the way a real Tauri window would. */
function setTauri(value: boolean): void {
  const target = window as unknown as Record<string, unknown>;
  if (value) target.__TAURI_INTERNALS__ = {};
  else delete target.__TAURI_INTERNALS__;
}

const invokeMock = vi.mocked(invoke);

/** Asserts one wrapper call reaches `invoke` with the pinned command and args. */
async function expectInvoke(
  call: () => Promise<unknown>,
  cmd: string,
  args: Record<string, unknown>,
  response: unknown,
): Promise<void> {
  invokeMock.mockResolvedValueOnce(response);
  await call();
  expect(invokeMock).toHaveBeenCalledWith(cmd, args);
}

beforeEach(() => {
  invokeMock.mockReset();
  setTauri(true);
});

afterEach(() => {
  setTauri(false);
});

describe('merge and split', () => {
  it('merges through the pinned command', async () => {
    await expectInvoke(
      () => mergePdfs({ inputs: [{ path: 'a.pdf', title: 'A' }], output: 'out.pdf' }),
      'export_merge_pdfs',
      { inputs: [{ path: 'a.pdf', title: 'A' }], output: 'out.pdf' },
      3,
    );
  });

  it('reports the merged page count', async () => {
    invokeMock.mockResolvedValueOnce(7);
    const pages = await mergePdfs({ inputs: [], output: 'out.pdf' });
    expect(pages).toBe(7);
  });

  it('splits by named ranges', async () => {
    await expectInvoke(
      () =>
        splitPdf({
          source: 'book.pdf',
          mode: { kind: 'ranges', parts: [{ name: 'One', range: '1-2' }] },
          outDir: 'parts',
        }),
      'export_split_pdf',
      {
        source: 'book.pdf',
        mode: { kind: 'ranges', parts: [{ name: 'One', range: '1-2' }] },
        out_dir: 'parts',
      },
      ['parts/01 One.pdf'],
    );
  });

  it('splits by bookmarks', async () => {
    await expectInvoke(
      () => splitPdf({ source: 'book.pdf', mode: { kind: 'bookmarks' }, outDir: 'parts' }),
      'export_split_pdf',
      { source: 'book.pdf', mode: { kind: 'bookmarks' }, out_dir: 'parts' },
      [],
    );
  });

  it('splits by size, sending the page count under its own name', async () => {
    await expectInvoke(
      () => splitPdf({ source: 'book.pdf', mode: { kind: 'size', maxPages: 50 }, outDir: 'parts' }),
      'export_split_pdf',
      { source: 'book.pdf', mode: { kind: 'size', max_pages: 50 }, out_dir: 'parts' },
      [],
    );
  });

  it('returns the paths that were written', async () => {
    invokeMock.mockResolvedValueOnce(['parts/a.pdf', 'parts/b.pdf']);
    const paths = await splitPdf({
      source: 'book.pdf',
      mode: { kind: 'bookmarks' },
      outDir: 'parts',
    });
    expect(paths).toEqual(['parts/a.pdf', 'parts/b.pdf']);
  });
});

describe('page and text extraction', () => {
  it('extracts a page range', async () => {
    await expectInvoke(
      () => extractPages({ source: 'book.pdf', range: '10-20', output: 'out.pdf' }),
      'export_extract_pages',
      { source: 'book.pdf', range: '10-20', output: 'out.pdf' },
      11,
    );
  });

  it('extracts plain text', async () => {
    await expectInvoke(
      () => extractText({ source: 'book.pdf', format: 'txt' }),
      'export_extract_text',
      { source: 'book.pdf', format: 'plain' },
      'the text',
    );
  });

  it('extracts markdown', async () => {
    await expectInvoke(
      () => extractText({ source: 'book.pdf', format: 'md' }),
      'export_extract_text',
      { source: 'book.pdf', format: 'markdown' },
      '# the text',
    );
  });

  it('returns the text', async () => {
    invokeMock.mockResolvedValueOnce('hello');
    const text = await extractText({ source: 'book.pdf', format: 'txt' });
    expect(text).toBe('hello');
  });
});

describe('fonts and embedded files', () => {
  it('lists the fonts', async () => {
    await expectInvoke(
      () => extractFonts({ source: 'book.pdf' }),
      'export_extract_fonts',
      { source: 'book.pdf' },
      [],
    );
  });

  it('reads a font that is embedded and one that is not', async () => {
    invokeMock.mockResolvedValueOnce([
      { name: 'Helvetica', subtype: 'Type1', embedded: false, size: null },
      { name: 'EmbeddedSans', subtype: 'TrueType', embedded: true, size: 128 },
    ]);
    const fonts = await extractFonts({ source: 'book.pdf' });
    expect(fonts).toEqual([
      { name: 'Helvetica', subtype: 'Type1', embedded: false, size: null },
      { name: 'EmbeddedSans', subtype: 'TrueType', embedded: true, size: 128 },
    ]);
  });

  it('refuses a font payload that is not shaped like one', async () => {
    invokeMock.mockResolvedValueOnce([{ name: 'Helvetica', subtype: 'Type1', embedded: 'no' }]);
    await expect(extractFonts({ source: 'book.pdf' })).rejects.toThrow(
      /export: fonts\[0\]\.embedded must be a boolean/,
    );
  });

  it('writes out the embedded files', async () => {
    await expectInvoke(
      () => extractEmbeddedFiles({ source: 'book.pdf', outDir: 'files' }),
      'export_extract_embedded_files',
      { source: 'book.pdf', out_dir: 'files' },
      [],
    );
  });

  it('reads the embedded files that were written', async () => {
    invokeMock.mockResolvedValueOnce([{ name: 'notes.txt', size: 18, path: 'files/notes.txt' }]);
    const files = await extractEmbeddedFiles({ source: 'book.pdf', outDir: 'files' });
    expect(files).toEqual([{ name: 'notes.txt', size: 18, path: 'files/notes.txt' }]);
  });
});

describe('annotation export', () => {
  it('exports each format through its own token', async () => {
    await expectInvoke(
      () => exportAnnotationsAs({ documentId: 'doc-1', format: 'csv' }),
      'export_annotations_as',
      { document_id: 'doc-1', format: 'csv' },
      'id,page\n',
    );
    await expectInvoke(
      () => exportAnnotationsAs({ documentId: 'doc-1', format: 'json' }),
      'export_annotations_as',
      { document_id: 'doc-1', format: 'json' },
      '[]',
    );
    await expectInvoke(
      () => exportAnnotationsAs({ documentId: 'doc-1', format: 'xfdf' }),
      'export_annotations_as',
      { document_id: 'doc-1', format: 'xfdf' },
      '<xfdf/>',
    );
  });

  it('writes the annotations to a file', async () => {
    await expectInvoke(
      () =>
        exportAnnotationsToFile({
          documentId: 'doc-1',
          format: 'xfdf',
          output: 'highlights.xfdf',
        }),
      'export_annotations_to_file',
      { document_id: 'doc-1', format: 'xfdf', output: 'highlights.xfdf' },
      undefined,
    );
  });
});

describe('images to PDF', () => {
  it('combines images through the pinned command', async () => {
    await expectInvoke(
      () => imagesToPdf({ images: ['a.png', 'b.jpg'], output: 'out.pdf' }),
      'export_images_to_pdf',
      { images: ['a.png', 'b.jpg'], output: 'out.pdf' },
      2,
    );
  });
});

describe('the browser path', () => {
  it('refuses every export, and names the command that was asked for', async () => {
    setTauri(false);
    await expect(mergePdfs({ inputs: [], output: 'out.pdf' })).rejects.toThrow(
      /export_merge_pdfs needs the desktop app/,
    );
    await expect(
      splitPdf({ source: 'book.pdf', mode: { kind: 'bookmarks' }, outDir: 'parts' }),
    ).rejects.toThrow(/export_split_pdf needs the desktop app/);
    await expect(
      extractPages({ source: 'book.pdf', range: '1-2', output: 'out.pdf' }),
    ).rejects.toThrow(/export_extract_pages needs the desktop app/);
    await expect(extractText({ source: 'book.pdf', format: 'txt' })).rejects.toThrow(
      /export_extract_text needs the desktop app/,
    );
    await expect(extractFonts({ source: 'book.pdf' })).rejects.toThrow(
      /export_extract_fonts needs the desktop app/,
    );
    await expect(extractEmbeddedFiles({ source: 'book.pdf', outDir: 'files' })).rejects.toThrow(
      /export_extract_embedded_files needs the desktop app/,
    );
    await expect(exportAnnotationsAs({ documentId: 'doc-1', format: 'csv' })).rejects.toThrow(
      /export_annotations_as needs the desktop app/,
    );
    await expect(
      exportAnnotationsToFile({ documentId: 'doc-1', format: 'csv', output: 'h.csv' }),
    ).rejects.toThrow(/export_annotations_to_file needs the desktop app/);
    await expect(imagesToPdf({ images: ['a.png'], output: 'out.pdf' })).rejects.toThrow(
      /export_images_to_pdf needs the desktop app/,
    );
    expect(invokeMock).not.toHaveBeenCalled();
  });
});

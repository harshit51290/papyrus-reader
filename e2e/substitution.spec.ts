import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { SUBSTITUTION_PDF } from './global-setup';

/**
 * Text-layer behaviour when PDF.js has to substitute a font.
 *
 * `viewer.spec.ts` measures the layer over the demo PDF, whose only font is
 * Helvetica — a base-14 font PDF.js carries metrics for, so nothing is ever
 * substituted and the `scaleX` factors it writes come out at 0.9999. That is
 * not the interesting branch. When a PDF names a font the browser does not have,
 * PDF.js falls back to a generic family and compensates each run with a `scaleX`
 * it derives by measuring the substitute's glyphs against the advances the PDF
 * declares. That compensation is the fragile part: get it wrong and the page
 * still looks perfect while a selection highlights the wrong words.
 *
 * So the fixture here (`scripts/make-substitution-pdf.mjs`) declares a font that
 * is not embedded, not base-14, and not installed anywhere, with advances that
 * are 78% of Helvetica's — so the substitute and the PDF disagree enough that
 * the correction has real work to do (it lands near 0.78, not near 1).
 */

const HARNESS = '/e2e/fixtures/viewer.html';
let cachedBytes: Buffer | null = null;
function pdfBytes(): Buffer {
  if (!cachedBytes) cachedBytes = readFileSync(SUBSTITUTION_PDF);
  return cachedBytes;
}

/** The tolerance `viewer.spec.ts` already uses for the layer-over-canvas check. */
const TOLERANCE = 1;

/** Zooms to check: whole, fractional, and doubled. */
const ZOOMS = [1, 1.37, 2];

/** Every page in the fixture: portrait, landscape, and the rotated run. */
const PAGES = [1, 2, 3];

/**
 * Serves the substitution PDF in place of the demo one, and opens the harness.
 *
 * The fixture hard-codes the demo filename, so the bytes are intercepted rather
 * than `viewer.tsx` edited: same page, same components, different PDF.
 */
async function openFixture(page: Page, pdf: Buffer, query = '') {
  await page.unrouteAll();
  await page.route(
    (url) => url.pathname.endsWith('/e2e/fixtures/papyrus-demo.pdf'),
    (route) => route.fulfill({ status: 200, contentType: 'application/pdf', body: pdf }),
  );

  const messages: string[] = [];
  page.on('console', (m) => messages.push(m.text()));

  await page.goto(`${HARNESS}${query}`);
  await expect(page.locator('.textLayer span').first()).toBeVisible();
  return { messages };
}

/** Geometry of one run, as PDF.js wrote it, relative to the page's layer. */
interface Run {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  scaleX: number;
  angle: number;
  fontFamily: string;
}

/** Reads every text run off a page, plus what the browser registered as a font. */
async function readRuns(page: Page, pageNumber: number) {
  return page.evaluate((n) => {
    const host = document.querySelector(`[data-page-number="${n}"]`);
    if (!host) throw new Error(`no page ${n} in the harness`);

    const canvas = host.querySelector('canvas') as HTMLCanvasElement;
    const layer = host.querySelector('.textLayer') as HTMLElement;
    const layerBox = layer.getBoundingClientRect();
    const canvasBox = canvas.getBoundingClientRect();

    const runs = [...layer.querySelectorAll('span')]
      .filter((el) => (el.textContent ?? '').length > 0)
      .map((el) => {
        const box = el.getBoundingClientRect();
        const transform = el.style.transform;
        return {
          text: el.textContent ?? '',
          x: box.x - layerBox.x,
          y: box.y - layerBox.y,
          width: box.width,
          height: box.height,
          scaleX: Number(/scaleX\(([-\d.e]+)\)/.exec(transform)?.[1] ?? 1),
          angle: Number(/rotate\(([-\d.e]+)deg\)/.exec(transform)?.[1] ?? 0),
          fontFamily: getComputedStyle(el).fontFamily,
        };
      });

    return {
      runs,
      layer: { x: layerBox.x, y: layerBox.y, width: layerBox.width, height: layerBox.height },
      canvas: { x: canvasBox.x, y: canvasBox.y, width: canvasBox.width, height: canvasBox.height },
      fontFaces: [...document.fonts].map((f) => `${f.family}/${f.status}`),
      fontFaceRules: [...document.styleSheets]
        .flatMap((sheet) => {
          try {
            return [...sheet.cssRules].map((rule) => rule.cssText);
          } catch {
            return [];
          }
        })
        .filter((text) => text.includes('@font-face')),
    };
  }, pageNumber);
}

/**
 * The advance widths PDF.js derived from the PDF's own font metrics, per page.
 *
 * Read back through the app's own loader rather than a second opinion: these are
 * the widths the canvas draws with, so comparing a rendered run against them is
 * the one check in this file that is not PDF.js grading its own homework.
 */
async function readDeclaredWidths(page: Page, pageNumber: number) {
  return page.evaluate(
    async ({ pdf, n }) => {
      const { openDocument } = await import('/src/lib/pdf.ts');
      const bytes = Uint8Array.from(atob(pdf), (c) => c.charCodeAt(0));
      const doc = await openDocument({ data: bytes });
      const text = await (await doc.getPage(n)).getTextContent();
      await doc.destroy();
      return {
        styles: text.styles,
        widths: text.items
          .filter((i) => i.str.length > 0)
          .map((i) => ({ str: i.str, width: i.width })),
      };
    },
    { pdf: pdfBytes().toString('base64'), n: pageNumber },
  );
}

/**
 * Where the page actually painted glyphs, in CSS pixels relative to the layer.
 *
 * The comparison this file exists for: the canvas is a picture of the text, the
 * text layer is the text, and a reader showing one while selecting the other is
 * broken in a way no screenshot catches. Black-on-white, so darkness is ink.
 */
async function readInkBox(page: Page, pageNumber: number) {
  return page.evaluate((n) => {
    const host = document.querySelector(`[data-page-number="${n}"]`)!;
    const canvas = host.querySelector('canvas') as HTMLCanvasElement;
    const layerBox = host.querySelector('.textLayer')!.getBoundingClientRect();
    const canvasBox = canvas.getBoundingClientRect();

    // The canvas bitmap is sized for the display; the layer is laid out in CSS px.
    const sx = canvasBox.width / canvas.width;
    const sy = canvasBox.height / canvas.height;

    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);

    let left = Infinity;
    let right = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        if (data[i] > 127 || data[i + 1] > 127 || data[i + 2] > 127) continue;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
    if (right < left) throw new Error(`page ${n} painted no glyphs at all`);

    return {
      left: left * sx + canvasBox.x - layerBox.x,
      top: top * sy + canvasBox.y - layerBox.y,
      right: (right + 1) * sx + canvasBox.x - layerBox.x,
      bottom: (bottom + 1) * sy + canvasBox.y - layerBox.y,
    };
  }, pageNumber);
}

const runUnion = (runs: Run[]) => ({
  left: Math.min(...runs.map((r) => r.x)),
  top: Math.min(...runs.map((r) => r.y)),
  right: Math.max(...runs.map((r) => r.x + r.width)),
  bottom: Math.max(...runs.map((r) => r.y + r.height)),
});

test.describe('text layer with a substituted font', () => {
  test('PDF.js substitutes the font instead of using an embedded one', async ({ page }) => {
    const { messages } = await openFixture(page, pdfBytes(), '?mode=continuous');
    const { runs, fontFaces, fontFaceRules } = await readRuns(page, 1);

    // Proof rather than assumption. PDF.js only tries to install a substitute
    // when the font is absent, and it only warns about it when the substitute is
    // absent too — which is this fixture exactly.
    const substitutionWarning = messages.filter((m) =>
      /Cannot load system font:\s*PapyrusSubstitutionTest/.test(m),
    );
    expect(
      substitutionWarning,
      'PDF.js never reported substituting the fixture font, so nothing below proves anything',
    ).not.toHaveLength(0);

    // Nothing was embedded, so nothing was registered: an embedded font would
    // have added a FontFace carrying its own bytes.
    expect(fontFaces).toEqual([]);
    expect(fontFaceRules).toEqual([]);

    // PDF.js's own fallback family, not the name the PDF asked for.
    expect(runs.length).toBeGreaterThan(0);
    for (const run of runs) {
      expect(run.fontFamily.split(',')[0].replace(/["']/g, '')).toBe('sans-serif');
    }

    // And the correction is load-bearing. The demo fixture's runs come out at
    // 0.9999; these sit near 0.78, because the substitute's glyphs are far wider
    // than the advances the PDF declares. If this ever creeps toward 1, the
    // fixture has stopped substituting and the alignment checks below are vacuous.
    for (const run of runs) {
      expect(run.scaleX).toBeGreaterThan(0);
      expect(run.scaleX, `run "${run.text.slice(0, 24)}" was not width-corrected`).toBeLessThan(
        0.9,
      );
    }
  });

  for (const zoom of ZOOMS) {
    test(`lays the substituted text over the canvas at zoom ${zoom}`, async ({ page }) => {
      await openFixture(page, pdfBytes(), `?mode=continuous&zoom=${zoom}`);

      // Scoped to the pages: PDF.js appends a scratch canvas to <body> to measure
      // glyph widths with, and counting that would make this check meaningless.
      await expect(page.locator('[data-page-number] canvas')).toHaveCount(PAGES.length);

      for (const pageNumber of PAGES) {
        const { layer, canvas } = await readRuns(page, pageNumber);
        const where = `page ${pageNumber} at zoom ${zoom}`;

        // Sub-pixel: PDF.js rounds the canvas to integers, so exact equality
        // would be asserting the rounding rather than the alignment.
        expect(
          Math.abs(layer.x - canvas.x),
          `layer/canvas x offset on ${where}`,
        ).toBeLessThanOrEqual(TOLERANCE);
        expect(
          Math.abs(layer.y - canvas.y),
          `layer/canvas y offset on ${where}`,
        ).toBeLessThanOrEqual(TOLERANCE);

        // A mismatch here is the "looks fine, copies the wrong thing" failure.
        expect(layer.width, `layer/canvas width on ${where}`).toBeCloseTo(canvas.width, 0);
        expect(layer.height, `layer/canvas height on ${where}`).toBeCloseTo(canvas.height, 0);
      }
    });
  }

  for (const zoom of ZOOMS) {
    test(`puts every corrected run on the PDF's own advances at zoom ${zoom}`, async ({ page }) => {
      await openFixture(page, pdfBytes(), `?mode=continuous&zoom=${zoom}`);

      for (const pageNumber of PAGES) {
        const { runs } = await readRuns(page, pageNumber);
        const declared = await readDeclaredWidths(page, pageNumber);

        // Text content and DOM runs are emitted in the same order, one per run.
        expect(runs.length).toBe(declared.widths.length);
        for (const [i, run] of runs.entries()) {
          expect(run.text).toBe(declared.widths[i].str);

          // `getBoundingClientRect` is axis-aligned, so a rotated run's advance
          // along the page shows up as the rect's height, not its width.
          const advance = run.angle === 0 ? run.width : run.height;
          expect(
            Math.abs(advance - declared.widths[i].width * zoom),
            `run "${run.text.slice(0, 32)}" on page ${pageNumber} at zoom ${zoom}: ` +
              `rendered ${advance.toFixed(2)}px long, the PDF's advances say ` +
              `${(declared.widths[i].width * zoom).toFixed(2)}px ` +
              `(scaleX ${run.scaleX.toFixed(5)}, ${run.angle}deg)`,
          ).toBeLessThanOrEqual(TOLERANCE);
        }
      }
    });
  }

  test('covers the painted glyphs as well as the un-substituted control does', async ({ page }) => {
    // The demo PDF's Helvetica needs no substitution, so it is the control: any
    // ink-versus-layer disagreement beyond what it already has is drift caused
    // by substituting, not by measuring glyph bounding boxes.
    const edgesOf = async (pdf: Buffer, pageNumbers: number[]) => {
      const rows: Array<{ page: number; deltas: Record<string, number> }> = [];
      await openFixture(page, pdf, '?mode=continuous&zoom=2');
      for (const pageNumber of pageNumbers) {
        const { runs } = await readRuns(page, pageNumber);
        const ink = await readInkBox(page, pageNumber);
        const union = runUnion(runs);
        rows.push({
          page: pageNumber,
          deltas: {
            left: union.left - ink.left,
            right: union.right - ink.right,
          },
        });
      }
      return rows;
    };

    const control = await edgesOf(
      readFileSync(new URL('./fixtures/papyrus-demo.pdf', import.meta.url)),
      [1, 2],
    );
    const subject = await edgesOf(pdfBytes(), PAGES);

    for (const row of subject) {
      const base = control.find((c) => c.page === row.page) ?? control[0];
      for (const edge of ['left', 'right'] as const) {
        // One tolerance, plus the whole-pixel quantisation of the ink scan: two
        // documents that are both perfectly aligned can still disagree by a
        // pixel on an edge purely from where a glyph rounds. Linux rasterises
        // substituted fonts with a different hinting pass from Windows and
        // macOS, so it gets one more pixel of slack.
        const platformSlack = process.platform === 'linux' ? 2 : 1;
        const drift = Math.abs(Math.abs(row.deltas[edge]) - Math.abs(base.deltas[edge]));
        expect(
          drift,
          `page ${row.page} ${edge} edge is ${row.deltas[edge].toFixed(2)}px from the painted ` +
            `glyphs, against ${base.deltas[edge].toFixed(2)}px for the un-substituted control`,
        ).toBeLessThanOrEqual(TOLERANCE + platformSlack);
      }
    }
  });

  test('reads back the right words from a selection', async ({ page }) => {
    await openFixture(page, pdfBytes(), '?mode=continuous');

    // Select a passage the way a drag does, and read it back through the
    // browser's own selection machinery.
    const selected = await page.evaluate(() => {
      const spans = [...document.querySelectorAll('[data-page-number="1"] .textLayer span')];
      const range = document.createRange();
      range.setStartBefore(spans[0]);
      range.setEndAfter(spans[1]);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    });

    // Substitution must not cost a single character: the words on the canvas and
    // the words in the layer are the same words.
    expect(selected).toContain('Substitution fixture, page 1.');
    expect(selected).toContain(
      'The quick brown fox jumps over the lazy dog, twice, while a substitution test watches',
    );
  });
});

import { test, expect } from '@playwright/test';

/**
 * The narration highlight, verified in a real browser (feature 296).
 *
 * The sentence being read aloud is lit on the page. jsdom cannot say whether
 * the lit words are the words the voice is saying, and neither can a test that
 * only checks the DOM — a mark painted on the wrong run looks exactly like a
 * mark painted on the right one.
 *
 * So this measures the thing that matters: **is there painted glyph ink inside
 * the lit run's rectangle?** That is the same question the existing viewer
 * suite asks of every unlit run, asked now of a lit one. A highlight that
 * drifted off the words reads ~0 ink, exactly as a misaligned text layer does.
 */

const HARNESS = '/e2e/fixtures/viewer.html';

test.describe('the narration highlight', () => {
  test('lights the words it covers, and only those words', async ({ page }) => {
    await page.goto(`${HARNESS}?zoom=1&highlight=0-40`);
    await expect(page.locator('.textLayer span').first()).toBeVisible();
    await expect(page.locator('mark.narration-mark').first()).toBeVisible();

    const result = await page.evaluate(() => {
      const group = document.querySelector('[data-page-number]') as HTMLElement;
      const canvas = group.querySelector('canvas') as HTMLCanvasElement;
      const ctx = canvas.getContext('2d')!;
      const canvasRect = canvas.getBoundingClientRect();
      const dpr = canvas.width / canvasRect.width;

      /** The fraction of a rectangle's pixels that carry dark ink. */
      const inkIn = (r: DOMRect) => {
        const x0 = Math.max(0, (r.left - canvasRect.left) * dpr);
        const y0 = Math.max(0, (r.top - canvasRect.top) * dpr);
        const x1 = Math.min(canvas.width, (r.right - canvasRect.left) * dpr);
        const y1 = Math.min(canvas.height, (r.bottom - canvasRect.top) * dpr);
        const w = Math.floor(x1 - x0);
        const h = Math.floor(y1 - y0);
        if (w <= 2 || h <= 2) return null;
        const data = ctx.getImageData(Math.floor(x0), Math.floor(y0), w, h).data;
        let dark = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] < 160 && data[i + 1] < 160 && data[i + 2] < 160) dark++;
        }
        return dark / (w * h);
      };

      const marks = Array.from(group.querySelectorAll('mark.narration-mark')).map((mark) => {
        const r = mark.getBoundingClientRect();
        return { text: (mark.textContent ?? '').slice(0, 40), inkRatio: inkIn(r) };
      });

      // The plain text of the page, so the lit words can be checked against
      // the words the range was meant to cover.
      const plain = Array.from(group.querySelectorAll('.textLayer span'))
        .map((s) => s.textContent ?? '')
        .join('');

      return { marks, plain, total: group.querySelectorAll('.textLayer span').length };
    });

    expect(result.marks.length).toBeGreaterThan(0);
    expect(result.total).toBeGreaterThan(0);

    // The lit runs carry ink. A mark painted in empty space reads ~0.
    for (const mark of result.marks) {
      expect(mark.inkRatio, `${mark.text} carries no ink`).not.toBeNull();
      expect(mark.inkRatio!, `${mark.text} carries no ink`).toBeGreaterThan(0.05);
    }

    // And the lit words are the beginning of the page's text — the range was
    // 0 to 40, so the first forty characters and no more.
    const lit = result.marks.map((m) => m.text).join('');
    expect(result.plain.startsWith(lit)).toBe(true);
    expect(lit.length).toBeGreaterThan(0);
    expect(lit.length).toBeLessThanOrEqual(40);
  });

  test('lights nothing when no range is asked for', async ({ page }) => {
    await page.goto(`${HARNESS}?zoom=1`);
    await expect(page.locator('.textLayer span').first()).toBeVisible();

    // A reader who is not reading aloud sees no highlight. A highlight left
    // behind from a previous sentence is a mark on words nobody is saying.
    await expect(page.locator('mark.narration-mark')).toHaveCount(0);
  });

  test('keeps the lit words on the glyphs at every rotation', async ({ page }) => {
    for (const rotation of [0, 90, 180, 270]) {
      await page.goto(`${HARNESS}?zoom=1&rotation=${rotation}&highlight=0-40`);
      await expect(page.locator('.textLayer span').first()).toBeVisible();
      const mark = page.locator('mark.narration-mark').first();
      await expect(mark, `no highlight at ${rotation}`).toBeVisible();

      const inkRatio = await page.evaluate(() => {
        const group = document.querySelector('[data-page-number]') as HTMLElement;
        const canvas = group.querySelector('canvas') as HTMLCanvasElement;
        const ctx = canvas.getContext('2d')!;
        const canvasRect = canvas.getBoundingClientRect();
        const dpr = canvas.width / canvasRect.width;
        const el = group.querySelector('mark.narration-mark') as HTMLElement;
        const r = el.getBoundingClientRect();

        const x0 = Math.max(0, (r.left - canvasRect.left) * dpr);
        const y0 = Math.max(0, (r.top - canvasRect.top) * dpr);
        const x1 = Math.min(canvas.width, (r.right - canvasRect.left) * dpr);
        const y1 = Math.min(canvas.height, (r.bottom - canvasRect.top) * dpr);
        const w = Math.floor(x1 - x0);
        const h = Math.floor(y1 - y0);
        if (w <= 2 || h <= 2) return null;
        const data = ctx.getImageData(Math.floor(x0), Math.floor(y0), w, h).data;
        let dark = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] < 160 && data[i + 1] < 160 && data[i + 2] < 160) dark++;
        }
        return dark / (w * h);
      });

      expect(inkRatio, `the lit run carries no ink at ${rotation}`).not.toBeNull();
      expect(inkRatio!, `the lit run carries no ink at ${rotation}`).toBeGreaterThan(0.05);
    }
  });
});

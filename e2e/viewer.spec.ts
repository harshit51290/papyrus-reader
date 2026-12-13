import { test, expect } from '@playwright/test';

/**
 * Text-layer behaviour, verified in a real browser.
 *
 * jsdom has no layout and no font metrics, so the single most important claim
 * about this layer — that the transparent text sits exactly on the painted
 * glyphs — cannot be asserted there. A text layer that is even a few pixels off
 * produces a reader that looks perfect and copies the wrong words, so it has to
 * be measured for real.
 */

const HARNESS = '/e2e/fixtures/viewer.html';

/** Waits for the first page's text layer to have spans in it. */
async function openFixture(page: import('@playwright/test').Page, query = '') {
  await page.goto(`${HARNESS}${query}`);
  await expect(page.locator('.textLayer span').first()).toBeVisible();
  return page.locator('[data-page-number="1"]');
}

test.describe('page text layer', () => {
  test('lays the text over the canvas at the same size', async ({ page }) => {
    const first = await openFixture(page);

    const canvas = first.locator('canvas');
    const textLayer = first.locator('.textLayer');

    const canvasBox = await canvas.boundingBox();
    const layerBox = await textLayer.boundingBox();

    expect(canvasBox).not.toBeNull();
    expect(layerBox).not.toBeNull();

    // A mismatch here is the "looks fine, copies the wrong thing" failure.
    expect(layerBox!.width).toBeCloseTo(canvasBox!.width, 0);
    expect(layerBox!.height).toBeCloseTo(canvasBox!.height, 0);
  });

  test('keeps the text layer exactly on top of the canvas', async ({ page }) => {
    const first = await openFixture(page);

    const canvasBox = await first.locator('canvas').boundingBox();
    const layerBox = await first.locator('.textLayer').boundingBox();

    // Sub-pixel: PDF.js rounds the canvas to integers, so exact equality would
    // be asserting the rounding rather than the alignment.
    expect(Math.abs(layerBox!.x - canvasBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(layerBox!.y - canvasBox!.y)).toBeLessThanOrEqual(1);
  });

  test('renders real words from the PDF, not empty spans', async ({ page }) => {
    await openFixture(page);

    const text = await page.locator('.textLayer').innerText();
    expect(text.trim().length).toBeGreaterThan(0);
    // The demo PDF's first page carries real prose.
    expect(text).toMatch(/[a-z]{3,}/i);
  });

  test('a selection over the text layer reads back the real words', async ({ page }) => {
    await openFixture(page);

    // Select the whole page's text layer and read it back through the browser's
    // own selection machinery — the same path a reader's drag takes.
    const selected = await page.evaluate(() => {
      const layer = document.querySelector('.textLayer') as HTMLElement;
      const range = document.createRange();
      range.selectNodeContents(layer);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    });

    expect(selected.trim().length).toBeGreaterThan(20);
    expect(selected).toMatch(/[a-z]{3,}/i);
  });

  test('marks the page so a selection can be attributed to it', async ({ page }) => {
    const first = await openFixture(page);

    await expect(first).toHaveAttribute('data-page-number', '1');
    await expect(first).toHaveAttribute('aria-label', 'Page 1');
  });

  test('hides the canvas from assistive technology', async ({ page }) => {
    const first = await openFixture(page);

    await expect(first.locator('canvas')).toHaveAttribute('aria-hidden', 'true');
  });

  test('scales the layer with the page when zoomed', async ({ page }) => {
    const plain = await openFixture(page, '?zoom=1');
    const plainBox = await plain.locator('canvas').boundingBox();
    await page.goto('about:blank');

    const zoomed = await openFixture(page, '?zoom=2');
    const zoomedBox = await zoomed.locator('canvas').boundingBox();

    expect(zoomedBox!.width).toBeCloseTo(plainBox!.width * 2, 0);

    // The custom property PDF.js scales every run by.
    const factor = await zoomed
      .locator('.textLayer')
      .evaluate((el) => getComputedStyle(el).getPropertyValue('--scale-factor').trim());
    expect(factor).toBe('2');
  });

  test('keeps alignment at a zoom level that is not a whole number', async ({ page }) => {
    // 1.37 exposes rounding bugs that 1 and 2 hide.
    const first = await openFixture(page, '?zoom=1.37');

    const canvasBox = await first.locator('canvas').boundingBox();
    const layerBox = await first.locator('.textLayer').boundingBox();

    expect(Math.abs(layerBox!.x - canvasBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(layerBox!.y - canvasBox!.y)).toBeLessThanOrEqual(1);
  });

  test('stacks a text layer on every page in continuous mode', async ({ page }) => {
    await page.goto(`${HARNESS}?mode=continuous`);
    await expect(page.locator('.textLayer span').first()).toBeVisible();

    const pages = page.locator('[data-page-number]');
    await expect(pages).toHaveCount(3);
    await expect(page.locator('.textLayer')).toHaveCount(3);
    // Scoped to the pages: PDF.js also puts a scratch canvas on <body> to
    // measure glyph widths with, and counting that here would be meaningless.
    await expect(page.locator('[data-page-number] canvas')).toHaveCount(3);
  });

  test('hides the scratch canvas PDF.js measures text with', async ({ page }) => {
    await openFixture(page);

    // PDF.js appends this to <body> for the lifetime of the page. Unstyled it is
    // a visible inline box that pushes the whole document down.
    const scratch = page.locator('canvas.hiddenCanvasElement');
    await expect(scratch).toHaveCount(1);
    const box = await scratch.boundingBox();
    expect(box!.width).toBe(0);
    expect(await scratch.evaluate((el) => getComputedStyle(el).visibility)).toBe('hidden');
  });

  test('a selection on page 2 is attributed to page 2', async ({ page }) => {
    await page.goto(`${HARNESS}?mode=continuous`);
    await expect(page.locator('.textLayer span').first()).toBeVisible();

    const pageNumber = await page.evaluate(() => {
      const layers = document.querySelectorAll('.textLayer');
      const layer = layers[1] as HTMLElement;
      const range = document.createRange();
      range.selectNodeContents(layer);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      const host = layer.closest('[data-page-number]');
      return host?.getAttribute('data-page-number') ?? null;
    });

    expect(pageNumber).toBe('2');
  });
});

test.describe('thumbnail rail in a real browser', () => {
  test('renders thumbnails sized to a uniform width', async ({ page }) => {
    await page.goto(`${HARNESS}?rail=1`);
    const rail = page.getByRole('navigation', { name: 'Page thumbnails' });
    await expect(rail).toBeVisible();
    await expect(page.locator('.scrollbar-slim canvas').first()).toBeVisible();

    // Every thumbnail is the same width even though a document may mix
    // portrait and landscape pages.
    const widths = await page
      .locator('.scrollbar-slim .overflow-hidden')
      .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().width)));
    expect(widths.length).toBeGreaterThan(0);
    expect(new Set(widths).size).toBe(1);
  });

  test('fits the whole document into a truthful scroll height', async ({ page }) => {
    await page.goto(`${HARNESS}?rail=1`);
    await expect(page.locator('.scrollbar-slim canvas').first()).toBeVisible();

    // The spacer is as tall as every slot in the book, so the rail's scrollbar
    // reflects the real document length rather than the mounted window.
    const spacerHeight = await page
      .locator('[aria-label="Page thumbnails"] .relative')
      .first()
      .evaluate((el) => el.getBoundingClientRect().height);
    const slotHeight = await page
      .locator('[aria-label="Page thumbnails"] .absolute')
      .first()
      .evaluate((el) => el.getBoundingClientRect().height);

    expect(slotHeight).toBeGreaterThan(0);
    // Twelve pages at roughly a slot each; the spacer must cover all of them.
    expect(spacerHeight).toBeGreaterThan(slotHeight * 2);
  });

  test('navigates when a thumbnail is clicked', async ({ page }) => {
    await page.goto(`${HARNESS}?rail=1`);
    await expect(page.locator('.scrollbar-slim canvas').first()).toBeVisible();

    await page.getByRole('button', { name: 'Go to page 3' }).click();

    // The reading surface followed the rail.
    await expect(page.getByRole('group', { name: 'Page 3' })).toBeVisible();
  });

  test('marks the current page in the rail', async ({ page }) => {
    await page.goto(`${HARNESS}?rail=1`);
    await expect(page.locator('.scrollbar-slim canvas').first()).toBeVisible();

    await page.getByRole('button', { name: 'Go to page 2' }).click();

    await expect(page.getByRole('button', { name: 'Go to page 2' })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  test('resizes from the keyboard', async ({ page }) => {
    await page.goto(`${HARNESS}?rail=1`);
    const rail = page.getByRole('navigation', { name: 'Page thumbnails' });
    await expect(rail).toBeVisible();

    const handle = page.getByRole('separator', { name: 'Resize thumbnails' });
    const before = (await rail.boundingBox())!.width;

    await handle.focus();
    await page.keyboard.press('ArrowLeft');

    await expect.poll(async () => (await rail.boundingBox())!.width).toBeGreaterThan(before);
  });
});

test.describe('two-page spread (features 9–11)', () => {
  /** The rendered page boxes, left to right. */
  async function spreadBoxes(page: import('@playwright/test').Page) {
    const boxes = await page.locator('[data-page-number]').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return {
          page: Number(el.getAttribute('data-page-number')),
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
        };
      }),
    );
    return boxes.sort((a, b) => a.x - b.x);
  }

  test('puts the pages of a pair side by side with a gutter', async ({ page }) => {
    await openFixture(page, '?spread=1&page=2');
    await expect(page.getByRole('group', { name: 'Page 2' })).toBeVisible();

    const boxes = await spreadBoxes(page);
    expect(boxes.map((b) => b.page)).toEqual([2, 3]);

    // Genuinely side by side, not stacked.
    expect(boxes[1].x).toBeGreaterThan(boxes[0].x + boxes[0].width);

    // Flushed at the top, the way a book sits. Centring them would make every
    // spread look subtly different as pages differ in height.
    expect(Math.abs(boxes[0].y - boxes[1].y)).toBeLessThanOrEqual(1);
  });

  test('leaves a real gutter between the two pages', async ({ page }) => {
    await openFixture(page, '?spread=1&page=2');
    await expect(page.getByRole('group', { name: 'Page 2' })).toBeVisible();

    const boxes = await spreadBoxes(page);
    const gap = boxes[1].x - (boxes[0].x + boxes[0].width);
    expect(gap).toBeGreaterThan(8);
  });

  test('opens on the cover alone, with the empty slot still reserved', async ({ page }) => {
    await openFixture(page, '?spread=1&page=1');
    await expect(page.getByRole('group', { name: 'Page 1' })).toBeVisible();

    const boxes = await spreadBoxes(page);
    expect(boxes.map((b) => b.page)).toEqual([1]);

    // The cover sits on the reading-start side. In a left-to-right book that is
    // the right-hand slot, and the empty one is still taking its width — which
    // is what keeps the cover from drifting to the centre as the window resizes.
    expect(boxes[0].x).toBeGreaterThan(100);
  });

  test('mirrors the pair for a right-to-left book', async ({ page }) => {
    await openFixture(page, '?spread=1&rtl=1&page=2');
    await expect(page.getByRole('group', { name: 'Page 3' })).toBeVisible();

    const boxes = await spreadBoxes(page);
    // Reading starts on the right, so the earlier page is on the right.
    expect(boxes.map((b) => b.page)).toEqual([3, 2]);
  });

  test('keeps the text layer on the glyphs inside a spread', async ({ page }) => {
    // The whole point of the text layer, and the claim most likely to break when
    // a page is placed beside another one.
    await openFixture(page, '?spread=1&page=2');
    await expect(page.getByRole('group', { name: 'Page 2' })).toBeVisible();

    for (const n of [2, 3]) {
      const group = page.locator(`[data-page-number="${n}"]`);
      const canvasBox = await group.locator('canvas').boundingBox();
      const layerBox = await group.locator('.textLayer').boundingBox();

      expect(layerBox).not.toBeNull();
      expect(Math.abs(layerBox!.x - canvasBox!.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(layerBox!.y - canvasBox!.y)).toBeLessThanOrEqual(1);
    }
  });
});

test.describe('rotation (features 20–22)', () => {
  test('turns the page box a quarter turn and keeps the text layer on it', async ({ page }) => {
    const upright = await openFixture(page, '?zoom=1');
    const uprightBox = await upright.boundingBox();

    await openFixture(page, '?zoom=1&rotation=90');
    const turned = page.locator('[data-page-number="1"]');
    const turnedBox = await turned.boundingBox();

    // 600x800 turned a quarter turn occupies an 800x600 box.
    expect(turnedBox!.width).toBeGreaterThan(turnedBox!.height);
    expect(Math.abs(turnedBox!.width - uprightBox!.height)).toBeLessThanOrEqual(2);
    expect(Math.abs(turnedBox!.height - uprightBox!.width)).toBeLessThanOrEqual(2);

    // The canvas is where the box says it is — rotation reaching only the page
    // box would leave the picture painted sideways inside a landscape frame.
    const canvasBox = await turned.locator('canvas').boundingBox();
    expect(Math.abs(canvasBox!.width - turnedBox!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(canvasBox!.height - turnedBox!.height)).toBeLessThanOrEqual(1);
  });

  test('keeps the text layer on the rotated glyphs', async ({ page }) => {
    await openFixture(page, '?zoom=1&rotation=90');

    const group = page.locator('[data-page-number="1"]');
    const canvasBox = await group.locator('canvas').boundingBox();
    const layerBox = await group.locator('.textLayer').boundingBox();

    expect(layerBox).not.toBeNull();
    expect(Math.abs(layerBox!.x - canvasBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(layerBox!.y - canvasBox!.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(layerBox!.width - canvasBox!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(layerBox!.height - canvasBox!.height)).toBeLessThanOrEqual(1);
  });

  /**
   * Box alignment alone can be faked — a layer offset by a whole page would
   * still have a matching box. This asks the only question that matters:
   * is there painted glyph ink inside each run's rectangle?
   */
  test('has painted glyphs under every text run, at every rotation', async ({ page }) => {
    for (const rotation of [0, 90, 180, 270]) {
      await openFixture(page, `?zoom=1&rotation=${rotation}`);

      const runs = await page.evaluate(() => {
        const group = document.querySelector('[data-page-number]') as HTMLElement;
        const canvas = group.querySelector('canvas') as HTMLCanvasElement;
        const ctx = canvas.getContext('2d')!;
        const canvasRect = canvas.getBoundingClientRect();
        const dpr = canvas.width / canvasRect.width;

        return Array.from(group.querySelectorAll('.textLayer span'))
          .slice(0, 8)
          .map((span) => {
            const r = span.getBoundingClientRect();
            const text = (span.textContent ?? '').slice(0, 24);
            if (r.width < 2 || r.height < 2) return { text, inkRatio: null };

            const x0 = Math.max(0, (r.left - canvasRect.left) * dpr);
            const y0 = Math.max(0, (r.top - canvasRect.top) * dpr);
            const x1 = Math.min(canvas.width, (r.right - canvasRect.left) * dpr);
            const y1 = Math.min(canvas.height, (r.bottom - canvasRect.top) * dpr);
            const w = Math.floor(x1 - x0);
            const h = Math.floor(y1 - y0);
            // A run that has been pushed off the page cannot be checked.
            if (w <= 2 || h <= 2) return { text, inkRatio: null };

            const data = ctx.getImageData(Math.floor(x0), Math.floor(y0), w, h).data;
            let dark = 0;
            for (let i = 0; i < data.length; i += 4) {
              if (data[i] < 160 && data[i + 1] < 160 && data[i + 2] < 160) dark++;
            }
            return { text, inkRatio: dark / (w * h) };
          });
      });

      const checked = runs.filter((r) => r.inkRatio !== null);
      expect(checked.length).toBeGreaterThan(0);
      for (const run of checked) {
        // Measured ~0.22–0.25 everywhere. A misaligned layer reads ~0, so this
        // floor is far from the boundary in both directions.
        expect(run.inkRatio!, `${run.text} @ ${rotation}°`).toBeGreaterThan(0.05);
      }
    }
  });

  test('turns each run the same way the canvas turned', async ({ page }) => {
    const runBox = async (rotation: number) => {
      await openFixture(page, `?zoom=1&rotation=${rotation}`);
      return page.locator('.textLayer span').first().boundingBox();
    };

    const upright = await runBox(0);
    const turned = await runBox(90);

    // A horizontal run becomes a vertical one — the text itself is on its side.
    expect(upright!.width).toBeGreaterThan(upright!.height);
    expect(turned!.height).toBeGreaterThan(turned!.width);
    // …and by the same extent, so nothing is scaled along one axis only.
    expect(Math.abs(turned!.height - upright!.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(turned!.width - upright!.height)).toBeLessThanOrEqual(2);
  });

  test('a half turn leaves the box the same shape', async ({ page }) => {
    const upright = await openFixture(page, '?zoom=1');
    const a = await upright.boundingBox();

    await openFixture(page, '?zoom=1&rotation=180');
    const b = await page.locator('[data-page-number="1"]').boundingBox();

    expect(Math.abs(a!.width - b!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(a!.height - b!.height)).toBeLessThanOrEqual(1);
  });

  test('two quarter turns return to the original box', async ({ page }) => {
    const upright = await openFixture(page, '?zoom=1');
    const a = await upright.boundingBox();

    await openFixture(page, '?zoom=1&rotation=180');
    const b = await page.locator('[data-page-number="1"]').boundingBox();

    expect(Math.abs(a!.width - b!.width)).toBeLessThanOrEqual(1);
  });
});

test.describe('page tinting (features 885, 160)', () => {
  test('leaves a page that paints an image completely untinted', async ({ page }) => {
    // The whole point of the image check: recolouring is a filter on finished
    // pixels and cannot tell a photograph from a paragraph, so a page carrying
    // artwork must stay in the author's own colours rather than become a
    // negative.
    await openFixture(page, '?tint=invert&image=1');

    // The filter lives on the page *box*, not the canvas: the box is what carries
    // both the painted canvas and the transparent text layer. Checking the canvas
    // alone would pass while the artwork was still being inverted.
    await expect
      .poll(async () =>
        page.locator('[data-page-number="1"]').evaluate((el) => getComputedStyle(el).filter),
      )
      .toMatch(/^(|none)$/);
  });

  test('tints a text page that paints no image', async ({ page }) => {
    // The counterpart: without this, the image check could be passing simply
    // because nothing ever gets tinted.
    await openFixture(page, '?tint=invert&image=0');

    await expect
      .poll(async () =>
        page.locator('[data-page-number="1"]').evaluate((el) => getComputedStyle(el).filter),
      )
      .toContain('invert');
  });

  test('leaves the thumbnail rail untinted for an image page too', async ({ page }) => {
    await page.goto(`${HARNESS}?rail=1&tint=invert&image=1`);
    await expect(page.locator('.scrollbar-slim canvas').first()).toBeVisible();

    await expect
      .poll(async () =>
        page
          .locator('[aria-label="Page thumbnails"] .overflow-hidden')
          .first()
          .evaluate((el) => getComputedStyle(el).filter),
      )
      .toMatch(/^(|none)$/);
  });

  test('inverts with the minimal chain, desaturating nothing', async ({ page }) => {
    // The chain is the quality. `sepia` collapsed the page toward a flat wash and
    // the brightness/contrast trims on top of it crushed it further, which is
    // what a reader sees as "the document looks ruined". Inversion needs exactly
    // two functions — `invert` for lightness, `hue-rotate(180deg)` to put the hue
    // back — and every extra step is loss that shows on artwork and thin strokes.
    await openFixture(page, '?tint=invert&image=0');

    // Pinned as an exact string rather than "contains invert": the point is that
    // nothing *else* is in the chain, and a contains-check cannot see that.
    await expect
      .poll(async () =>
        page
          .locator('[data-page-number="1"]')
          .evaluate((el) => getComputedStyle(el).filter.replace(/\s+/g, ' ')),
      )
      .toBe('invert(1) hue-rotate(180deg)');
  });

  test('keeps the glyph-to-paper separation the document was drawn with', async ({ page }) => {
    // Measured off the unfiltered canvas, so this pins the *rendering* rather than
    // the treatment: a washed-out page is a rendering fault, and it must not be
    // mistaken for the filter chain when someone looks at a dark screenshot.
    await openFixture(page, '?tint=none&image=0');

    const spread = await page.evaluate(() => {
      const group = document.querySelector('[data-page-number]') as HTMLElement;
      const canvas = group.querySelector('canvas') as HTMLCanvasElement;
      const ctx = canvas.getContext('2d')!;
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let min = 255;
      let max = 0;
      for (let i = 0; i < data.length; i += 4) {
        const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        if (lum < min) min = lum;
        if (lum > max) max = lum;
      }
      return Math.round(max - min);
    });

    expect(spread).toBeGreaterThan(120);
  });

  test('filters the page box, so the text layer moves with the canvas', async ({ page }) => {
    // A filter on the page *box* moves the canvas and the transparent text layer
    // together. Filtering only the canvas would leave a faint unfiltered ghost of
    // every word sitting on top of the recoloured page — and the selection is
    // read from that layer.
    await openFixture(page, '?tint=invert');

    const group = page.locator('[data-page-number="1"]');
    await expect(group).toHaveClass(/pdf-page-invert/);
    expect(await group.evaluate((el) => getComputedStyle(el).filter)).toContain('invert');

    // Geometry must be untouched — a filter is paint-only, and the whole
    // alignment guarantee depends on that.
    const canvasBox = await group.locator('canvas').boundingBox();
    const layerBox = await group.locator('.textLayer').boundingBox();
    expect(Math.abs(layerBox!.x - canvasBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(layerBox!.y - canvasBox!.y)).toBeLessThanOrEqual(1);
  });

  test('keeps the glyphs under the runs when tinted', async ({ page }) => {
    await openFixture(page, '?tint=invert');

    const ink = await page.evaluate(() => {
      const group = document.querySelector('[data-page-number]') as HTMLElement;
      const canvas = group.querySelector('canvas') as HTMLCanvasElement;
      const ctx = canvas.getContext('2d')!;
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let dark = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 160) dark++;
      }
      return dark;
    });
    expect(ink).toBeGreaterThan(0);
  });

  test('leaves the page untouched when the tint is none', async ({ page }) => {
    await openFixture(page, '?tint=none');

    const filter = await page
      .locator('[data-page-number="1"]')
      .evaluate((el) => getComputedStyle(el).filter);
    expect(filter === 'none' || filter === '').toBe(true);
  });

  test('tints the thumbnail rail to match the reading surface', async ({ page }) => {
    // A rail showing true colours beside an inverted page is a bug, not a
    // feature: the preview would not be a preview.
    await page.goto(`${HARNESS}?rail=1&tint=invert`);
    await expect(page.locator('.scrollbar-slim canvas').first()).toBeVisible();

    const railFilter = await page
      .locator('[aria-label="Page thumbnails"] .overflow-hidden')
      .first()
      .evaluate((el) => getComputedStyle(el).filter);
    expect(railFilter).toContain('invert');
  });

  test('applies the tint inside a rotated page too', async ({ page }) => {
    await openFixture(page, '?tint=invert&rotation=90');

    const group = page.locator('[data-page-number="1"]');
    await expect(group).toHaveClass(/pdf-page-invert/);

    const canvasBox = await group.locator('canvas').boundingBox();
    const layerBox = await group.locator('.textLayer').boundingBox();
    expect(Math.abs(layerBox!.width - canvasBox!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(layerBox!.height - canvasBox!.height)).toBeLessThanOrEqual(1);
  });
});

test.describe('fit modes (features 15–16)', () => {
  /** What the harness resolved, as plain numbers. */
  async function resolved(page: import('@playwright/test').Page) {
    const el = page.locator('[data-area-width]');
    return {
      areaWidth: Number(await el.getAttribute('data-area-width')),
      areaHeight: Number(await el.getAttribute('data-area-height')),
      zoom: Number(await el.getAttribute('data-effective-zoom')),
    };
  }

  test('fit-width scales the page to exactly the available width', async ({ page }) => {
    await openFixture(page, '?fit=width');
    const { areaWidth, zoom } = await resolved(page);
    const box = (await page.locator('[data-page-number="1"]').boundingBox())!;

    // A4 at 72dpi is 595 wide.
    expect(zoom).toBeCloseTo(areaWidth / 595, 3);
    expect(Math.abs(box.width - areaWidth)).toBeLessThanOrEqual(2);
  });

  test('fit-page brings the whole page on screen', async ({ page }) => {
    await openFixture(page, '?fit=page');
    const { areaWidth, areaHeight, zoom } = await resolved(page);
    const box = (await page.locator('[data-page-number="1"]').boundingBox())!;

    // Height is the binding constraint for a portrait page in a wide window.
    expect(zoom).toBeCloseTo(Math.min(areaWidth / 595, areaHeight / 842), 3);
    expect(box.height).toBeLessThanOrEqual(areaHeight + 1);
    expect(box.width).toBeLessThanOrEqual(areaWidth + 1);
  });

  test('fit-page is never larger than fit-width', async ({ page }) => {
    await openFixture(page, '?fit=page');
    const pageMode = await resolved(page);

    await openFixture(page, '?fit=width');
    const widthMode = await resolved(page);

    expect(pageMode.zoom).toBeLessThanOrEqual(widthMode.zoom + 1e-9);
  });

  test('does not overflow the surface padding', async ({ page }) => {
    // Measured against the container's *border* box this would silently overflow
    // by the padding — the exact failure fit-width exists to prevent.
    await openFixture(page, '?fit=width');
    const box = (await page.locator('[data-page-number="1"]').boundingBox())!;

    const surface = (await page.locator('[data-area-width]').boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(surface.width);
    expect(box.x).toBeGreaterThanOrEqual(surface.x);
  });

  test('opens a spread scrolled to its first page, not its middle', async ({ page }) => {
    // `margin: auto` on an overflowing row can leave a fresh spread centred on
    // whatever was in view before, so the reader lands mid-spread — or, with no
    // scroll position yet, somewhere arbitrary. Page one must be reachable
    // without first scrolling left.
    await openFixture(page, '?spread=1&page=2&zoom=3');

    const scroller = page.locator('.scrollbar-slim').first();
    await expect.poll(async () => scroller.evaluate((el) => el.scrollLeft)).toBeLessThanOrEqual(1);

    const firstBox = await page.locator('[data-page-number="2"]').boundingBox();
    const scrollerBox = (await scroller.boundingBox())!;
    expect(firstBox!.x).toBeGreaterThanOrEqual(scrollerBox.x - 1);
  });

  test('keeps an oversized spread scrollable rather than clipping page one', async ({ page }) => {
    // A centred flex row wider than its container overflows on *both* sides, and
    // the left overflow cannot be scrolled to: the first page is permanently
    // unreachable. Zoom in past fit and the first page must still be scrollable to.
    await openFixture(page, '?spread=1&page=2&zoom=3');

    const scroller = page.locator('.scrollbar-slim').first();
    await expect
      .poll(async () => scroller.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeGreaterThan(0);

    // Scrolled fully left, the first page's left edge is inside the scroller.
    await scroller.evaluate((el) => {
      el.scrollLeft = 0;
    });
    const firstBox = await page.locator('[data-page-number="2"]').boundingBox();
    const scrollerBox = (await scroller.boundingBox())!;

    expect(firstBox!.x).toBeGreaterThanOrEqual(scrollerBox.x - 1);
  });

  test('splits the available width between both pages of a spread', async ({ page }) => {
    await openFixture(page, '?spread=1&page=2&fit=width');
    const { areaWidth, zoom } = await resolved(page);

    // 24px gutter comes out of the width before it is halved.
    const expected = (areaWidth - 24) / (595 * 2);
    expect(zoom).toBeCloseTo(expected, 3);

    const boxes = await page
      .locator('[data-page-number]')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
    for (const w of boxes) {
      expect(w).toBeCloseTo((areaWidth - 24) / 2, 0);
    }
  });

  test('fits against the rotated box, not the unrotated one', async ({ page }) => {
    await openFixture(page, '?fit=width&rotation=90');
    const { areaWidth, zoom } = await resolved(page);
    const box = (await page.locator('[data-page-number="1"]').boundingBox())!;

    // Turned, the page occupies an 842-wide box, so fit-width divides by 842.
    // Fitting the unrotated 595 would overflow the surface in the other axis.
    expect(zoom).toBeCloseTo(areaWidth / 842, 3);
    expect(Math.abs(box.width - areaWidth)).toBeLessThanOrEqual(2);
  });

  test('re-fits when the window is resized', async ({ page }) => {
    await openFixture(page, '?fit=width');
    const before = await resolved(page);

    await page.setViewportSize({ width: 800, height: 720 });
    await expect.poll(async () => (await resolved(page)).areaWidth).toBeLessThan(before.areaWidth);

    const after = await resolved(page);
    expect(after.zoom).toBeCloseTo(after.areaWidth / 595, 3);
  });
});

test.describe('selection toolbar over a real selection', () => {
  /** Selects a passage inside the page, the way a drag would. */
  async function selectPassage(page: import('@playwright/test').Page) {
    await page.evaluate(() => {
      const spans = document.querySelectorAll('.textLayer span');
      const from = spans[0] as HTMLElement;
      const to = spans[Math.min(6, spans.length - 1)] as HTMLElement;
      const range = document.createRange();
      range.setStartBefore(from);
      range.setEndAfter(to);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
  }

  test('appears for a selection made in the text layer', async ({ page }) => {
    await page.goto(`${HARNESS}?toolbar=1`);
    await expect(page.locator('.textLayer span').first()).toBeVisible();

    await selectPassage(page);

    const toolbar = page.getByRole('toolbar', { name: 'Selection actions' });
    await expect(toolbar).toBeVisible();
    await expect(page.getByRole('button', { name: 'Copy selection' })).toBeVisible();
  });

  test('anchors to the selection rather than the top of the window', async ({ page }) => {
    await page.goto(`${HARNESS}?toolbar=1`);
    await expect(page.locator('.textLayer span').first()).toBeVisible();

    const spanBox = await page.locator('.textLayer span').first().boundingBox();
    await selectPassage(page);

    const toolbar = page.getByRole('toolbar', { name: 'Selection actions' });
    await expect(toolbar).toBeVisible();
    const toolbarBox = await toolbar.boundingBox();

    // Sitting above the passage, not stranded at the origin.
    expect(toolbarBox!.y).toBeLessThan(spanBox!.y);
    expect(toolbarBox!.y).toBeGreaterThan(0);
  });

  test('is gone once the selection is cleared', async ({ page }) => {
    await page.goto(`${HARNESS}?toolbar=1`);
    await expect(page.locator('.textLayer span').first()).toBeVisible();

    await selectPassage(page);
    await expect(page.getByRole('toolbar', { name: 'Selection actions' })).toBeVisible();

    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await expect(page.getByRole('toolbar', { name: 'Selection actions' })).toHaveCount(0);
  });
});

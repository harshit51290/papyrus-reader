import { test, expect } from '@playwright/test';

/**
 * Annotation rendering, verified in a real browser.
 *
 * jsdom has no layout, so it cannot say where a mark actually lands. And
 * "where a mark lands" is the whole claim: a highlight that is one line out
 * still looks exactly like a highlight, and the reader finds out only when they
 * look for the sentence they marked.
 *
 * The properties pinned here are the ones that break silently:
 *
 *  - the mark is a fraction of the page, so it holds at every zoom;
 *  - it sits where the reader put it, not somewhere plausible;
 *  - turning the page moves the mark *with* the text, not with the page.
 */

const HARNESS = '/e2e/fixtures/viewer.html';

/** Waits for the first page's text layer, then returns the page element. */
async function openFixture(page: import('@playwright/test').Page, query = '') {
  await page.goto(`${HARNESS}${query}`);
  await expect(page.locator('.textLayer span').first()).toBeVisible();
  return page.locator('[data-page-number="1"]');
}

test.describe('annotations', () => {
  test('paints a mark on the page', async ({ page }) => {
    await openFixture(page, '?annots=1');

    const quad = page.locator('[data-testid="annotation-quad"]');
    await expect(quad).toHaveCount(1);

    // The mark must actually be somewhere on screen and actually have size. A
    // quad with zero size is invisible, and a quad off the page is clipped.
    const box = await quad.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(10);
    expect(box!.height).toBeGreaterThan(1);
  });

  test('places the mark where it was stored', async ({ page }) => {
    await openFixture(page, '?annots=1&annotsAt=top');

    const pageBox = await page.locator('[data-page-number="1"]').boundingBox();
    const quadBox = await page.locator('[data-testid="annotation-quad"]').boundingBox();

    // The seed puts the mark at 10% from the left and 12% from the top of the
    // page box. A mark that lands anywhere else is landing somewhere the
    // reader did not put it.
    const relativeLeft = (quadBox!.x - pageBox!.x) / pageBox!.width;
    const relativeTop = (quadBox!.y - pageBox!.y) / pageBox!.height;

    expect(relativeLeft).toBeGreaterThan(0.05);
    expect(relativeLeft).toBeLessThan(0.2);
    expect(relativeTop).toBeGreaterThan(0.05);
    expect(relativeTop).toBeLessThan(0.2);
  });

  test('keeps the mark on the same words at every zoom', async ({ page }) => {
    await openFixture(page, '?annots=1&annotsAt=top&zoom=1');

    const measure = async () => {
      const pageBox = await page.locator('[data-page-number="1"]').boundingBox();
      const quadBox = await page.locator('[data-testid="annotation-quad"]').boundingBox();
      return {
        left: (quadBox!.x - pageBox!.x) / pageBox!.width,
        top: (quadBox!.y - pageBox!.y) / pageBox!.height,
        width: quadBox!.width / pageBox!.width,
      };
    };

    const atOne = await measure();

    await openFixture(page, '?annots=1&annotsAt=top&zoom=2');
    const atTwo = await measure();

    // The *relative* position must be identical. The absolute position grows
    // with the page, and that is the point: a mark stored in pixels would
    // double in size and drift off its line at the second zoom level.
    expect(atTwo.left).toBeCloseTo(atOne.left, 2);
    expect(atTwo.top).toBeCloseTo(atOne.top, 2);
    expect(atTwo.width).toBeCloseTo(atOne.width, 2);
  });

  test('scales the mark with the page', async ({ page }) => {
    await openFixture(page, '?annots=1&zoom=1');
    const small = await page.locator('[data-testid="annotation-quad"]').boundingBox();

    await openFixture(page, '?annots=1&zoom=2');
    const large = await page.locator('[data-testid="annotation-quad"]').boundingBox();

    // Twice the zoom, twice the mark. This is the difference between a
    // fraction of the page and a fixed pixel size.
    expect(large!.width).toBeCloseTo(small!.width * 2, 0);
  });

  test('turns the mark with the page, keeping it on the same words', async ({ page }) => {
    await openFixture(page, '?annots=1&annotsAt=top&rotation=0');
    const upright = await page.locator('[data-testid="annotation-quad"]').boundingBox();

    // Captured at 0°, now shown at 90°.
    await openFixture(page, '?annots=1&annotsAt=top&annotsRot=0&rotation=90');
    const turned = await page.locator('[data-testid="annotation-quad"]').boundingBox();
    const turnedPage = await page.locator('[data-page-number="1"]').boundingBox();

    // The seed's rectangle is x ∈ [0.1, 0.5], y ∈ [0.12, 0.14] of the upright
    // page. A clockwise quarter turn maps (x, y) to (1 − y, x), so the centre
    // (0.3, 0.13) becomes (0.87, 0.3).
    //
    // Asserted on the *centre* rather than on a corner: a corner alone can
    // satisfy several wrong mappings, and the claim being tested is "the mark is
    // still on the same words", which is a statement about its middle.
    const centreX = (turned!.x + turned!.width / 2 - turnedPage!.x) / turnedPage!.width;
    const centreY = (turned!.y + turned!.height / 2 - turnedPage!.y) / turnedPage!.height;

    expect(centreX).toBeCloseTo(0.87, 2);
    expect(centreY).toBeCloseTo(0.3, 2);

    // The mark's *pixel* extent is preserved and merely transposed: a
    // horizontal band of text becomes a vertical one.
    expect(turned!.width).toBeCloseTo(upright!.height, 0);
    expect(turned!.height).toBeCloseTo(upright!.width, 0);
  });

  test('leaves a mark alone when the page is turned back to its capture angle', async ({
    page,
  }) => {
    // Captured at 90°, shown at 90°: the mark must be where it was put.
    await openFixture(page, '?annots=1&annotsAt=top&annotsRot=90&rotation=90');
    const pageBox = await page.locator('[data-page-number="1"]').boundingBox();
    const quadBox = await page.locator('[data-testid="annotation-quad"]').boundingBox();

    const relativeLeft = (quadBox!.x - pageBox!.x) / pageBox!.width;
    expect(relativeLeft).toBeGreaterThan(0.05);
    expect(relativeLeft).toBeLessThan(0.2);
  });

  test('paints the chosen colour', async ({ page }) => {
    await openFixture(page, '?annots=1&annotsColor=%2334d399');

    const colour = await page
      .locator('[data-testid="annotation-quad"]')
      .evaluate((el) => getComputedStyle(el).getPropertyValue('--ann-color').trim());

    expect(colour).toBe('#34d399');
  });

  test('blends a highlight with multiply so the ink shows through', async ({ page }) => {
    await openFixture(page, '?annots=1');

    const blend = await page
      .locator('[data-testid="annotation-quad"]')
      .evaluate((el) => getComputedStyle(el).mixBlendMode);

    // `multiply` is what makes a highlight look like ink on paper rather than a
    // rectangle laid over the text.
    expect(blend).toBe('multiply');
  });

  test('pre-inverts highlights on an inverted page so the true hue stays visible', async ({
    page,
  }) => {
    // `.pdf-page-invert` applies `filter: invert(1) hue-rotate(180deg)` to the
    // page box, so pre-inverting `.ann-quad` with `multiply` keeps the chosen
    // ink hue intact instead of shifting it under the parent filter.
    await openFixture(page, '?annots=1&theme=oled');

    const style = await page.locator('[data-testid="annotation-quad"]').evaluate((el) => {
      const computed = getComputedStyle(el);
      return {
        mixBlendMode: computed.mixBlendMode,
        filter: computed.filter,
      };
    });

    expect(style.mixBlendMode).toBe('multiply');
    expect(style.filter).toContain('invert(1)');
  });

  test('draws an underline as a rule, not a filled box', async ({ page }) => {
    await openFixture(page, '?annots=1&annotsType=underline');

    const quad = page.locator('[data-testid="annotation-quad"]');
    const style = await quad.evaluate((el) => {
      const computed = getComputedStyle(el);
      return {
        background: computed.backgroundColor,
        borderBottom: computed.borderBottomWidth,
        height: el.getBoundingClientRect().height,
      };
    });

    // A filled box would be a highlight in the wrong colour.
    expect(style.background).toBe('rgba(0, 0, 0, 0)');
    expect(parseFloat(style.borderBottom)).toBeGreaterThan(0);
    // The band collapses, so what is left is the rule itself.
    expect(style.height).toBeLessThan(6);
  });

  test('draws a strikethrough as a single centered rule', async ({ page }) => {
    await openFixture(page, '?annots=1&annotsType=strikeout');

    const style = await page.locator('[data-testid="annotation-quad"]').evaluate((el) => {
      const computed = getComputedStyle(el);
      return {
        background: computed.backgroundColor,
        borderTop: parseFloat(computed.borderTopWidth),
        borderBottom: parseFloat(computed.borderBottomWidth),
      };
    });

    expect(style.background).toBe('rgba(0, 0, 0, 0)');
    expect(style.borderTop).toBeGreaterThan(0);
    expect(style.borderBottom).toBe(0);
  });

  test('labels the mark with its type so the panel can find it', async ({ page }) => {
    await openFixture(page, '?annots=1&annotsType=underline');

    await expect(page.locator('[data-testid="annotation-quad"]')).toHaveAttribute(
      'data-annotation-type',
      'underline',
    );
  });

  test('does not catch pointer events, so a selection still works over a mark', async ({
    page,
  }) => {
    await openFixture(page, '?annots=1');

    // A layer that swallowed pointers would stop the reader selecting from a
    // highlighted passage — the exact text they want to extend the mark over.
    const layer = page.locator('[data-testid="annotation-layer"]');
    await expect(layer).toHaveCSS('pointer-events', 'none');
  });

  test('leaves the text layer selectable over a mark', async ({ page }) => {
    await openFixture(page, '?annots=1');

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
  });

  test('paints a mark on a spread page', async ({ page }) => {
    await openFixture(page, '?annots=1&spread=1');

    await expect(page.locator('[data-testid="annotation-quad"]')).toHaveCount(1);
  });

  test('paints a mark on a page in continuous scroll', async ({ page }) => {
    await openFixture(page, '?annots=1&mode=continuous');

    // Only the first page carries the seed.
    await expect(page.locator('[data-testid="annotation-quad"]')).toHaveCount(1);
  });

  test('paints nothing when no annotation was seeded', async ({ page }) => {
    await openFixture(page);
    await expect(page.locator('[data-testid="annotation-quad"]')).toHaveCount(0);
  });
});

/**
 * The whole loop, from a real drag to a painted mark.
 *
 * The seeded tests above bypass the part that actually breaks: they place a
 * rectangle by hand. These drive the browser's own selection over the real text
 * layer, take the geometry the app takes, and check the mark that comes out the
 * other end.
 */
test.describe('highlighting a real selection', () => {
  /** Selects the first run of the text layer, as a drag would. */
  async function selectFirstLine(page: import('@playwright/test').Page) {
    await page.evaluate(() => {
      const span = document.querySelector('.textLayer span') as HTMLElement;
      const range = document.createRange();
      range.selectNodeContents(span);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      // The toolbar listens for `selectionchange`, which the browser fires on its
      // own; a manual dispatch makes the timing deterministic.
      document.dispatchEvent(new Event('selectionchange'));
    });
  }

  /** Clicks the pen, then the yellow swatch, then Apply. */
  async function applyHighlight(page: import('@playwright/test').Page) {
    // `exact: true` because the toolbar carries a second button whose name
    // starts with the same words — the quick-highlight shortcut.
    await page.getByRole('button', { name: 'Highlight selection', exact: true }).click();
    await page.getByRole('radio', { name: 'Yellow' }).click();
    await page.getByRole('button', { name: 'Apply' }).click();
  }

  test('paints a mark on the selected text', async ({ page }) => {
    await openFixture(page, '?annotate=1');
    await selectFirstLine(page);

    // The toolbar appears, which means the app read the selection.
    await expect(page.getByRole('toolbar', { name: 'Selection actions' })).toBeVisible();

    await applyHighlight(page);

    const quad = page.locator('[data-testid="annotation-quad"]');
    await expect(quad).toHaveCount(1);

    const box = await quad.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(5);
    expect(box!.height).toBeGreaterThan(1);
  });

  test('puts the mark on the words that were selected', async ({ page }) => {
    await openFixture(page, '?annotate=1');
    await selectFirstLine(page);
    await applyHighlight(page);

    // The mark must overlap the selected run, not merely be somewhere on the
    // page. This is the check that catches a mark that is the right size and in
    // the right column but on the wrong line.
    const overlap = await page.evaluate(() => {
      const span = document.querySelector('.textLayer span') as HTMLElement;
      const quad = document.querySelector('[data-testid="annotation-quad"]') as HTMLElement;
      const a = span.getBoundingClientRect();
      const b = quad.getBoundingClientRect();
      const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      return { x, y, quadWidth: b.width };
    });

    expect(overlap.x).toBeGreaterThan(0);
    expect(overlap.y).toBeGreaterThan(0);
    // The mark should cover a real share of the run's width, not a sliver.
    expect(overlap.x).toBeGreaterThan(overlap.quadWidth * 0.3);
  });

  test('stores the angle the page is drawn at, not the reader rotation twice', async ({ page }) => {
    // The page is held at 90°. The stored angle must be 90, not 180.
    //
    // The failure this pins is invisible: a mark stored against 180° is painted
    // a quarter turn out, which still looks like a highlight. It happened
    // because the page's published angle already includes the reader's rotation
    // and it was added a second time.
    await openFixture(page, '?annotate=1&rotation=90');
    await selectFirstLine(page);
    await applyHighlight(page);

    await expect(page.locator('[data-testid="annotation-quad"]')).toHaveCount(1);
    await expect(page).toHaveTitle(/^annotation:90:/);
  });

  test('stores zero for an upright page', async ({ page }) => {
    await openFixture(page, '?annotate=1&rotation=0');
    await selectFirstLine(page);
    await applyHighlight(page);

    await expect(page).toHaveTitle(/^annotation:0:/);
  });

  test('stores a quarter turn for a page held at a quarter turn', async ({ page }) => {
    // The reader turns a page that was not itself rotated. The stored angle is
    // still the total, because that is the frame the selection was measured in.
    await openFixture(page, '?annotate=1&rotation=270');
    await selectFirstLine(page);
    await applyHighlight(page);

    await expect(page).toHaveTitle(/^annotation:270:/);
  });

  test('records one rectangle per line of the selection', async ({ page }) => {
    await openFixture(page, '?annotate=1');

    // Select the whole text layer, so the selection spans many lines.
    await page.evaluate(() => {
      const layer = document.querySelector('.textLayer') as HTMLElement;
      const range = document.createRange();
      range.selectNodeContents(layer);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await applyHighlight(page);

    // The title carries the rectangle count, so the geometry the app took is
    // readable without reaching into its internals.
    await expect(page).toHaveTitle(/^annotation:0:[1-9]\d*$/);
    // And the page paints one quad per rectangle.
    const quads = page.locator('[data-testid="annotation-quad"]');
    const count = Number((await page.title()).split(':')[2]);
    await expect(quads).toHaveCount(count);
  });

  test('paints nothing for a selection outside the page', async ({ page }) => {
    await openFixture(page, '?annotate=1');

    // The toolbar never opens, so there is nothing to highlight.
    await page.evaluate(() => {
      const outside = document.createElement('input');
      document.body.append(outside);
      const range = document.createRange();
      range.selectNodeContents(outside);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });

    await expect(page.getByRole('toolbar', { name: 'Selection actions' })).toHaveCount(0);
  });
});

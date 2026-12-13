import { test, expect, type Page } from '@playwright/test';

/**
 * Navigation surfaces (feature 84, features 147–149), verified in a real browser.
 *
 * These are the claims a unit test cannot make at all. jsdom has no layout and no
 * font metrics, so "the tiles sit side by side in one row", "a tick is where its
 * page actually is in the book" and "clicking 60% down the rail lands on 60% of
 * the way through" are all unassertable there — every one of them is a question
 * about where a box ended up, which is exactly what the browser is for.
 *
 * The unit suites pin the arithmetic in `lib/overview` and `lib/minimap`; this
 * file pins that the arithmetic lands where the components were told to put it.
 */

const HARNESS = '/e2e/fixtures/viewer.html';

/** The fixture PDF's real page count. */
const PAGES = 12;

/** Gutter between grid cells, matching `OVERVIEW_GAP`. */
const GAP = 12;

async function openGrid(page: Page, query = '') {
  await page.goto(`${HARNESS}?overview=1${query}`);
  await expect(page.getByRole('grid', { name: 'All pages' })).toBeVisible();
  // A tile with a painted page in it, so the assertions are about a rendered
  // surface rather than a skeleton that happens to be laid out.
  await expect(page.locator('[data-overview-page] canvas').first()).toBeVisible();
}

async function openMinimap(page: Page, query = '') {
  await page.goto(`${HARNESS}?minimap=1${query}`);
  await expect(page.getByRole('slider', { name: 'Jump to page' })).toBeVisible();
}

test.describe('overview grid', () => {
  test('lays a row of pages side by side, with a gutter between them', async ({ page }) => {
    await openGrid(page);

    const firstRow = page.locator('[role="row"]').first();
    const tiles = firstRow.locator('[data-overview-page]');
    const columns = Number(
      await page.getByRole('grid', { name: 'All pages' }).getAttribute('aria-colcount'),
    );

    const boxes = await tiles.evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      }),
    );

    // The announced column count is the number of tiles actually laid out. If
    // these disagreed, the grid would claim a shape it does not have.
    expect(boxes.length).toBe(columns);

    // One row means one top edge: a real grid, not a stack of pages.
    for (const box of boxes) expect(box.y).toBeCloseTo(boxes[0].y, 0);

    // Reading order is left to right, and each tile starts exactly one gutter
    // after the last one ended — so no two pages overlap and none are skipped.
    for (let i = 1; i < boxes.length; i++) {
      expect(boxes[i].x).toBeGreaterThan(boxes[i - 1].x);
      expect(boxes[i].x - (boxes[i - 1].x + boxes[i - 1].width)).toBeCloseTo(GAP, 0);
    }
  });

  test('fits each page inside its tile rather than letting it overflow', async ({ page }) => {
    await openGrid(page);

    const overshoot = await page.locator('[data-overview-page]').evaluateAll((els) =>
      els.map((el) => {
        const tile = el.getBoundingClientRect();
        const canvas = el.querySelector('canvas');
        if (!canvas) return null;
        const ink = canvas.getBoundingClientRect();
        return {
          dw: ink.width - tile.width,
          dh: ink.height - tile.height,
          inked: ink.width * ink.height,
        };
      }),
    );

    for (const row of overshoot) {
      if (!row) continue;
      // The page is a fraction of its cell on both axes. A page taller than the
      // cell is the failure that matters: it paints straight through the row
      // below and reads as a rendering fault.
      expect(row.dw).toBeLessThanOrEqual(1);
      expect(row.dh).toBeLessThanOrEqual(1);
      // And it is a real rendering, not an empty box that trivially fits.
      expect(row.inked).toBeGreaterThan(1000);
    }
  });

  test('centres the grid rather than stretching the last column', async ({ page }) => {
    await openGrid(page);

    const gridBox = await page.getByRole('grid', { name: 'All pages' }).boundingBox();
    const firstRowBox = await page.locator('[role="row"]').first().boundingBox();

    expect(gridBox).not.toBeNull();
    expect(firstRowBox).not.toBeNull();

    // The row of tiles is narrower than the pane, and centred in it. A row
    // stretched to fill the pane would put a hundred pixels of gap after the
    // last page.
    expect(firstRowBox!.width).toBeLessThan(gridBox!.width);
    expect(gridBox!.x + gridBox!.width / 2).toBeCloseTo(
      firstRowBox!.x + firstRowBox!.width / 2,
      -1,
    );
  });

  test('marks the page the reader is on', async ({ page }) => {
    await openGrid(page, '&page=3');

    await expect(page.locator('[data-overview-page="3"]')).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('[data-overview-page="4"]')).not.toHaveAttribute('aria-current');
  });

  test('opens the page that was clicked, and says which one', async ({ page }) => {
    await openGrid(page);

    await page.getByRole('button', { name: 'Go to page 5' }).click();

    // `onOpenPage` is what the app wires to "go there *and* leave the grid", so
    // the harness publishing it is the whole contract.
    await expect.poll(() => page.title()).toBe('open:5');
  });

  test('leaves without moving when the reader backs out', async ({ page }) => {
    await openGrid(page);

    await page.getByRole('button', { name: 'Back to reading' }).click();

    // The way out has to be a way out: not a jump to wherever the cursor was.
    await expect.poll(() => page.title()).toBe('closed');
  });

  test.describe('a long document', () => {
    // The fixture PDF has twelve pages. Told to believe it has 583, the grid
    // lays out the whole book over the same real pages, which is what makes
    // laziness observable: a grid that mounted a tile per page would hold 583
    // of them and would ask PDF.js for pages that do not exist.
    test.beforeEach(async ({ page }) => {
      await openGrid(page, '&pages=583');
    });

    test('mounts a window of the book, not a tile per page', async ({ page }) => {
      const mounted = await page.locator('[data-overview-page]').count();

      expect(mounted).toBeGreaterThan(0);
      // Twelve columns and a 700px pane is a few rows; the overscan adds one
      // either side. Sixty is a generous ceiling that still cannot be 583.
      expect(mounted).toBeLessThan(60);
    });

    test('never walks past the top of the book to build the top of the grid', async ({ page }) => {
      // The laziness claim, stated about pages rather than elements: building
      // the first screen must not require page 583 of a document to have been
      // fetched. A grid that pre-fetched every page would mount all 583 and ask
      // for all of them; this one has touched only the opening few.
      const requested = await page.evaluate(() => {
        const numbers = [...document.querySelectorAll('[data-overview-page]')].map((el) =>
          Number(el.getAttribute('data-overview-page')),
        );
        return { max: Math.max(...numbers), count: numbers.length };
      });

      expect(requested.count).toBeGreaterThan(0);
      // The fixture PDF has twelve real pages, so anything the grid mounted past
      // the twelfth is a tile the harness asked for by claiming 583. That is
      // the harness being artificial, not the grid being wrong — what matters is
      // that it stayed inside the window it was asked to draw.
      expect(requested.max).toBeLessThan(60);
    });

    test('describes the whole book in the scrollbar', async ({ page }) => {
      const grid = page.getByRole('grid', { name: 'All pages' });
      const scrollable = await grid.evaluate((el) => el.scrollHeight);

      // Twelve pages fit on a screen. Five hundred and eighty-three do not, and
      // the scroll extent is what says so.
      expect(scrollable).toBeGreaterThan(await grid.evaluate((el) => el.clientHeight));
    });

    test('reveals a distant page when the keyboard cursor goes there', async ({ page }) => {
      await page.locator('[data-overview-page="1"]').focus();
      await page.keyboard.press('End');

      // The last page has to be mounted for focus to land on it, and mounted
      // means the grid scrolled there first.
      await expect(page.locator('[data-overview-page="583"]')).toBeFocused();
    });
  });

  test.describe('keyboard', () => {
    test('focus starts on the page the reader is on', async ({ page }) => {
      await openGrid(page, '&page=5');

      // A grid that needs a click before it responds is not keyboard-operable
      // in any useful sense: the reader chose to come here.
      await expect(page.locator('[data-overview-page="5"]')).toBeFocused();
    });

    test('offers exactly one way in, and moves that one', async ({ page }) => {
      await openGrid(page, '&page=5');

      const tabbable = page.locator('[data-overview-page][tabindex="0"]');
      await expect(tabbable).toHaveCount(1);
      await expect(tabbable).toHaveAttribute('data-overview-page', '5');
    });

    test('arrows move the cursor without moving the document', async ({ page }) => {
      await openGrid(page, '&page=5');

      await page.keyboard.press('ArrowRight');
      await expect(page.locator('[data-overview-page="6"]')).toBeFocused();
      await page.keyboard.press('ArrowDown');
      // One row down is however many columns are laid out, so the next row's
      // first-relative position rather than a hard-coded guess.
      const columns = Number(
        await page.getByRole('grid', { name: 'All pages' }).getAttribute('aria-colcount'),
      );
      // One row down is however many columns are laid out — clamped at the last
      // page, because the fixture PDF has twelve and five plus eight is past it.
      const below = Math.min(5 + columns, PAGES);
      await expect(page.locator(`[data-overview-page="${below}"]`)).toBeFocused();

      // Moving the cursor is not moving the document. A reader checking whether
      // chapter nine is two rows down must not end up on page nine.
      await expect(page.locator('[data-overview-page="5"]')).toHaveAttribute(
        'aria-current',
        'true',
      );
    });

    test('Enter opens the page the cursor is on', async ({ page }) => {
      await openGrid(page, '&page=5');

      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');

      await expect.poll(() => page.title()).toBe('open:7');
    });

    test('stops at the first page rather than wrapping', async ({ page }) => {
      await openGrid(page, '&page=1');

      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowLeft');

      await expect(page.locator('[data-overview-page="1"]')).toBeFocused();
    });
  });
});

test.describe('scroll minimap', () => {
  test('the whole document fits the rail, with the last page at the bottom', async ({ page }) => {
    await openMinimap(page);

    const track = page.getByRole('slider', { name: 'Jump to page' });
    const trackBox = await track.boundingBox();
    expect(trackBox).not.toBeNull();

    // Page 12 is the bottom of the book, so "you are here" there has to be the
    // bottom of the rail. A map that overflowed its rail would reintroduce the
    // scroller the rail exists to replace.
    const band = await page.getByTestId('minimap-position').boundingBox();
    await page.locator('[role="slider"]').press('End');
    const atEnd = await page.getByTestId('minimap-position').boundingBox();

    expect(atEnd).not.toBeNull();
    expect(atEnd!.y + atEnd!.height).toBeCloseTo(trackBox!.y + trackBox!.height, -1);
    expect(band).not.toBeNull();
  });

  test('the position band moves down the rail as the reader advances', async ({ page }) => {
    await openMinimap(page, '&page=1');

    const atStart = (await page.getByTestId('minimap-position').boundingBox())!;
    await page.locator('[role="slider"]').press('End');
    const atEnd = (await page.getByTestId('minimap-position').boundingBox())!;

    expect(atEnd.y).toBeGreaterThan(atStart.y);
  });

  test('clicking the rail jumps to the page owning that slice of it', async ({ page }) => {
    await openMinimap(page, '&page=1');

    const box = (await page.getByRole('slider', { name: 'Jump to page' }).boundingBox())!;
    const slider = page.getByRole('slider', { name: 'Jump to page' });

    // The rail is divided into one slice per page, in order, so a click a
    // fraction `f` down lands on page `f * pages + 1`. The fractions avoid the
    // slice boundaries, where the answer is whichever side of the line the
    // rounding put the click on.
    for (const [fraction, expected] of [
      [0.1, 2],
      [0.3, 4],
      [0.5, 7],
      [0.92, 12],
    ] as const) {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height * fraction);
      await expect(slider).toHaveAttribute('aria-valuenow', String(expected));
    }
  });

  test('dragging past the rail keeps working', async ({ page }) => {
    await openMinimap(page, '&page=1');

    const box = (await page.getByRole('slider', { name: 'Jump to page' }).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.2);
    await page.mouse.down();
    // Off the rail entirely, to the left. A drag that only listened on the rail
    // would drop here and leave the reader where they started.
    await page.mouse.move(box.x - 200, box.y + box.height * 0.8, { steps: 8 });
    await page.mouse.up();

    await expect(page.getByRole('slider', { name: 'Jump to page' })).toHaveAttribute(
      'aria-valuenow',
      '10',
    );
  });

  test('arrow keys move the reader a page at a time', async ({ page }) => {
    await openMinimap(page, '&page=4');
    const slider = page.getByRole('slider', { name: 'Jump to page' });

    await slider.focus();
    await page.keyboard.press('ArrowDown');
    await expect(slider).toHaveAttribute('aria-valuenow', '5');
    await page.keyboard.press('ArrowUp');
    await expect(slider).toHaveAttribute('aria-valuenow', '4');
  });

  test('marks the pages that carry bookmarks and highlights', async ({ page }) => {
    // Bookmarked pages 3 and 9, highlighted page 6, out of twelve.
    await openMinimap(page, '&bookmarks=3,9&marks=6');

    for (const p of [3, 9]) {
      await expect(page.getByTestId(`minimap-bookmark-${p}`)).toBeVisible();
    }
    await expect(page.getByTestId('minimap-annotation-6')).toBeVisible();

    // A page with nothing on it has no tick. The rail is showing where the
    // marks are, and a tick on every page would show nothing at all.
    await expect(page.getByTestId('minimap-bookmark-4')).toHaveCount(0);
    await expect(page.getByTestId('minimap-annotation-5')).toHaveCount(0);
  });

  test('puts each tick where its page sits in the book', async ({ page }) => {
    await openMinimap(page, '&bookmarks=1,6,12');

    const slider = page.getByRole('slider', { name: 'Jump to page' });
    const box = (await slider.boundingBox())!;

    // A page owns the slice of the rail between the pages before it and the
    // pages after it, so page 6 of 12 starts where five pages of the book end.
    // Asserting the tick's own geometry rather than a store value, because
    // where the tick *is* is what the reader sees.
    const first = (await page.getByTestId('minimap-bookmark-1').boundingBox())!;
    const sixth = (await page.getByTestId('minimap-bookmark-6').boundingBox())!;
    const last = (await page.getByTestId('minimap-bookmark-12').boundingBox())!;

    // Page 1 starts the book, so its tick starts the rail.
    expect(first.y).toBeCloseTo(box.y, 0);
    // Page 12 ends it, so its tick ends the rail: the whole document fits.
    expect(last.y + last.height).toBeCloseTo(box.y + box.height, -1);

    // Five pages of twelve of the way down. Within a pixel, because the bands
    // are laid out on cumulative pixels and each one is rounded.
    expect(sixth.y).toBeCloseTo(box.y + box.height * (5 / 12), 0);
  });

  // A page thinner than a pixel — the case where a tick exactly as tall as the
  // page it marks would be a tick nobody ever sees — is pinned in `lib/minimap`
  // rather than here. The fixture PDF has twelve real pages, so a browser can
  // only ever draw twelve tall bands; claiming to check the sub-pixel case
  // would assert nothing.

  test('separates bookmarks from highlights', async ({ page }) => {
    await openMinimap(page, '&bookmarks=3&marks=3');

    const bookmark = (await page.getByTestId('minimap-bookmark-3').boundingBox())!;
    const highlight = (await page.getByTestId('minimap-annotation-3').boundingBox())!;

    // Same page, same row of the rail, two different facts — a reader asking
    // which is which should not have to guess.
    expect(bookmark.y).toBeCloseTo(highlight.y, 0);
    expect(bookmark.x + bookmark.width).toBeLessThanOrEqual(highlight.x + 1);
  });

  test('tells assistive technology the page it is on, and nothing else', async ({ page }) => {
    await openMinimap(page, '&page=7&bookmarks=3&marks=6');

    const slider = page.getByRole('slider', { name: 'Jump to page' });
    await expect(slider).toHaveAttribute('aria-valuemin', '1');
    await expect(slider).toHaveAttribute('aria-valuemax', String(PAGES));
    await expect(slider).toHaveAttribute('aria-valuenow', '7');
    await expect(slider).toHaveAttribute('aria-valuetext', `Page 7 of ${PAGES}`);

    // The ticks are decoration on a value, not a list to announce. Three
    // hundred bookmark ticks would bury the one number that matters.
    await expect(page.locator('[role="slider"] [aria-label]')).toHaveCount(0);
  });
});

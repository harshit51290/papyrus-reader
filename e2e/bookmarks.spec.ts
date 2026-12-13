import { test, expect } from '@playwright/test';

/**
 * Bookmark panel and rail markers, verified in a real browser (features 508–517).
 *
 * jsdom can assert what the panel computed, which it does elsewhere. What it
 * cannot do is prove a marker is actually visible inside a scrolling rail, or
 * that a click on a bookmark row reaches the page. Those need layout, so they
 * live here.
 *
 * The properties pinned:
 *
 *  - a marked page shows a marker and its neighbours do not;
 *  - a marker has real size, since a zero-size dot is invisible;
 *  - the panel's rows are reachable and clicking one navigates;
 *  - the star reflects the page, not one row.
 */

const HARNESS = '/e2e/fixtures/viewer.html';

/** Waits for the first page's text layer, so the fixture has really rendered. */
async function openFixture(page: import('@playwright/test').Page, query = '') {
  await page.goto(`${HARNESS}${query}`);
  await expect(page.locator('.textLayer span').first()).toBeVisible();
}

test.describe('rail markers (feature 149)', () => {
  test('marks a bookmarked page and leaves its neighbours alone', async ({ page }) => {
    await openFixture(page, '?rail=1&bookmarks=3');

    await expect(page.getByTestId('rail-bookmark-3')).toBeVisible();
    await expect(page.getByTestId('rail-bookmark-2')).toHaveCount(0);
    await expect(page.getByTestId('rail-bookmark-4')).toHaveCount(0);
  });

  test('marks several pages at once', async ({ page }) => {
    await openFixture(page, '?rail=1&bookmarks=2,5');

    await expect(page.getByTestId('rail-bookmark-2')).toBeVisible();
    await expect(page.getByTestId('rail-bookmark-5')).toBeVisible();
  });

  test('marks nothing when nothing is bookmarked', async ({ page }) => {
    await openFixture(page, '?rail=1');

    // The rail is rendered with no counts at all in plenty of places; an absent
    // map is empty, not an error, and must not mark every page.
    await expect(page.locator('[data-testid^="rail-bookmark-"]')).toHaveCount(0);
  });

  test('the marker has real size', async ({ page }) => {
    await openFixture(page, '?rail=1&bookmarks=3');

    const box = await page.getByTestId('rail-bookmark-3').boundingBox();
    expect(box).not.toBeNull();
    // A zero-size dot is present in the DOM and invisible on screen, which is
    // the failure mode a DOM assertion alone would call a pass.
    expect(box!.width).toBeGreaterThan(2);
    expect(box!.height).toBeGreaterThan(2);
  });

  test('the marker sits inside the page number label, not over the thumbnail', async ({ page }) => {
    await openFixture(page, '?rail=1&bookmarks=3');

    const marker = await page.getByTestId('rail-bookmark-3').boundingBox();
    const thumb = await page
      .locator('[data-testid="rail-bookmark-3"]')
      .evaluate((el) => el.closest('div')?.previousElementSibling?.getBoundingClientRect());

    // A marker painted on the thumbnail would cover the very thing it points at,
    // and a starred page is usually one the reader wants to look *at*.
    expect(thumb).not.toBeNull();
    expect(marker!.y).toBeGreaterThan(thumb!.bottom - 1);
  });
});

test.describe('the bookmark panel', () => {
  test('lists bookmarks grouped by page (feature 480)', async ({ page }) => {
    await openFixture(page, '?bmPanel=1');

    await expect(page.getByRole('heading', { name: 'Page 1' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Page 4' })).toBeVisible();
    await expect(page.getByText('Chapter three')).toBeVisible();
  });

  test('shows the note under the title (feature 513)', async ({ page }) => {
    await openFixture(page, '?bmPanel=1');
    await expect(page.getByText('the part about Smith')).toBeVisible();
  });

  test('clicking a bookmark jumps to its page (feature 484)', async ({ page }) => {
    await openFixture(page, '?bmPanel=1&page=1');
    await expect(page.locator('[data-page-number="1"]')).toBeVisible();

    await page.getByText('Much later').click();

    // The fixture's `onNavigate` sets the page the page element publishes. If the
    // click had not reached the row, the surface would still be showing page 1.
    await expect(page.locator('[data-page-number="4"]')).toBeVisible();
    await expect(page.locator('[data-page-number="1"]')).toHaveCount(0);
  });

  test('the star reflects the page on screen (feature 511)', async ({ page }) => {
    await openFixture(page, '?bmPanel=1&page=1');

    // Page 1 carries two bookmarks, so the star reads as already set.
    await expect(page.getByRole('button', { name: 'Remove bookmark for this page' })).toBeVisible();
  });

  test('search narrows the listing (feature 514)', async ({ page }) => {
    await openFixture(page, '?bmPanel=1');

    await page.getByLabel('Search bookmarks').fill('smith');
    await expect(page.getByText('Chapter three')).toBeVisible();
    await expect(page.getByText('Much later')).toHaveCount(0);

    // A bare page number is what a reader means when they type one.
    await page.getByLabel('Search bookmarks').fill('4');
    await expect(page.getByText('Much later')).toBeVisible();
    await expect(page.getByText('Chapter three')).toHaveCount(0);
  });

  test('groups by folder on request (feature 510)', async ({ page }) => {
    await openFixture(page, '?bmPanel=1');

    await page.getByRole('button', { name: 'By folder' }).click();

    await expect(page.getByRole('heading', { name: 'Part one' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Unfiled' })).toBeVisible();
  });

  test('stars a page that is not already bookmarked', async ({ page }) => {
    await openFixture(page, '?bmPanel=1&page=2');

    const star = page.getByRole('button', { name: 'Bookmark this page' });
    await expect(star).toBeVisible();

    await star.click();

    // The store rewrites through the real service, so the panel re-reads and the
    // star fills. This is the whole round trip, not the optimistic version.
    await expect(page.getByRole('button', { name: 'Remove bookmark for this page' })).toBeVisible();
  });

  test('shows the reading trail (feature 517)', async ({ page }) => {
    await openFixture(page, '?bmPanel=1');

    await page.getByRole('button', { name: 'Toggle reading trail' }).click();

    await expect(page.getByRole('button', { name: 'p. 7' })).toBeVisible();
    await expect(page.getByText('2×')).toBeVisible();
  });
});

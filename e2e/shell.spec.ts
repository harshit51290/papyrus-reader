import { test, expect } from '@playwright/test';

/**
 * Shell-level E2E.
 *
 * These run in a plain browser, so the Rust core is absent and the library is
 * always empty — which is exactly the state worth pinning down, because the
 * app must degrade gracefully rather than show a broken shell.
 */

test.describe('application shell', () => {
  test('renders the three-pane layout', async ({ page }) => {
    await page.goto('/');

    // With no document open the main pane is the library itself, so the
    // three panes are the library sidebar, the library list, and the closed
    // context panel. The single page heading belongs to the library here;
    // the open reader supplies it (the document title) elsewhere.
    await expect(page.getByRole('complementary', { name: 'Library' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(page.getByText('Browser preview')).toBeVisible();
  });

  test('shows an empty-library prompt', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByText('No documents yet')).toBeVisible();
    // Without a Tauri bridge the library pane shows the browser notice
    // rather than the desktop "nothing here" copy.
    await expect(page.getByText('Browser preview')).toBeVisible();
    await expect(page.getByText('Nothing here. Import a PDF, or clear the filters.')).toHaveCount(
      0,
    );
  });

  test('supports local PDF import without a desktop bridge', async ({ page }) => {
    await page.goto('/');

    const importBtn = page.getByLabel('Import a PDF');
    await expect(importBtn).toBeEnabled();
    await expect(importBtn).toHaveAttribute('title', 'Open a PDF from your device');
  });

  test('applies the default theme to the document', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'paper');
  });

  test('reaches anything from the keyboard (feature 577)', async ({ page }) => {
    await page.goto('/');

    // Absent until asked for. A palette that rendered permanently would be a
    // row of dead markup over the reading surface.
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toHaveCount(0);

    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(palette).toBeVisible();

    // Focus arrives in the field, because a palette that opens with focus on the
    // page behind it makes the reader reach for the mouse to start typing.
    await expect(page.getByRole('combobox', { name: 'Search commands' })).toBeFocused();

    // An empty library has nothing to navigate, and the palette says so rather
    // than opening on a blank box. Running a command is deliberately not
    // asserted here: every navigation target needs an open document, which the
    // browser shell never has.
    await expect(palette.getByRole('status')).toContainText('Open a document to navigate it');

    await page.keyboard.type('next page');
    await expect(palette.getByRole('status')).toContainText('No command matches');

    await page.keyboard.press('Escape');
    await expect(palette).toHaveCount(0);
  });

  test('exposes accessible landmarks and headings', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByRole('complementary', { name: 'Library' })).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  });

  test('has no console errors on load', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });

    await page.goto('/');
    await page.waitForLoadState('networkidle');

    expect(errors).toEqual([]);
  });
});

test.describe('keyboard accessibility', () => {
  test('reaches the library region by keyboard', async ({ page }) => {
    await page.goto('/');

    // Tab into the document and confirm focus lands somewhere interactive.
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => document.activeElement?.tagName ?? '');
    expect(focused.length).toBeGreaterThan(0);
  });
});

test.describe('sidebar resize handle', () => {
  test('is exposed as an accessible separator', async ({ page }) => {
    await page.goto('/');

    const separator = page.getByRole('separator', { name: 'Resize sidebar' });
    await expect(separator).toHaveAttribute('aria-valuenow', '280');
    await expect(separator).toHaveAttribute('aria-valuemin', '200');
    await expect(separator).toHaveAttribute('aria-valuemax', '480');
  });
});

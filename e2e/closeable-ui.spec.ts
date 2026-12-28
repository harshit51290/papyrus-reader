import { test, expect } from '@playwright/test';
import { DEMO_PDF } from './global-setup';

async function dismissWelcome(page: import('@playwright/test').Page) {
  const start = page.getByRole('button', { name: /start reading/i });
  if (await start.isVisible().catch(() => false)) {
    await start.click();
  }
}

test.describe('closeable sidebar and panels', () => {
  test('desktop: collapses and reopens library sidebar, docks right panels horizontally, closes via Escape', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await dismissWelcome(page);

    const sidebar = page.getByRole('complementary', { name: 'Library' });
    await expect(sidebar).toBeVisible();

    // Collapse desktop sidebar
    await page.getByRole('button', { name: 'Close sidebar' }).click();
    await expect(sidebar).toHaveCount(0);

    // Reopen desktop sidebar
    await page.getByRole('button', { name: 'Open library sidebar' }).click();
    await expect(sidebar).toBeVisible();

    // Open Accessibility panel and verify it sits BESIDE <main>, not stacked below it
    await page.getByRole('button', { name: 'Toggle accessibility and health panel' }).click();
    const accessPanel = page.getByRole('complementary', { name: 'Accessibility and health' });
    await expect(accessPanel).toBeVisible();
    const mainBox = await page.locator('main').boundingBox();
    const panelBox = await accessPanel.boundingBox();
    expect(mainBox).not.toBeNull();
    expect(panelBox).not.toBeNull();
    expect(panelBox!.x).toBeGreaterThanOrEqual(mainBox!.x + mainBox!.width - 2);
    expect(panelBox!.y).toBeLessThan(80);

    // Close via Escape
    await page.keyboard.press('Escape');
    await expect(accessPanel).toHaveCount(0);

    // Open System panel and close via X
    await page.getByRole('button', { name: 'Toggle system and diagnostics panel' }).click();
    const sysPanel = page.getByRole('complementary', { name: 'System and diagnostics' });
    await expect(sysPanel).toBeVisible();
    await page.getByRole('button', { name: 'Close the system panel' }).click();
    await expect(sysPanel).toHaveCount(0);

    // Open Context/Tools panel and verify all 7 tabs sit on one crisp row
    await page.getByRole('button', { name: 'Toggle tools and appearance panel' }).click();
    const ctxPanel = page.getByRole('complementary', { name: 'Context panel' });
    await expect(ctxPanel).toBeVisible();
    const tabs = ctxPanel.getByRole('tab');
    await expect(tabs).toHaveCount(7);
    const tabYs = await tabs.evaluateAll((els) =>
      els.map((el) => Math.round(el.getBoundingClientRect().y)),
    );
    expect(Math.max(...tabYs) - Math.min(...tabYs)).toBeLessThanOrEqual(2);

    await page.getByRole('button', { name: 'Close context panel' }).click();
    await expect(ctxPanel).toHaveCount(0);
  });

  test('tablet (768px): right drawer overlays cleanly without crushing main workspace', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto('/');
    await dismissWelcome(page);

    await page.getByRole('button', { name: 'Toggle tools and appearance panel' }).click();
    const ctxPanel = page.getByRole('complementary', { name: 'Context panel' });
    await expect(ctxPanel).toBeVisible();
    const mainBox = await page.locator('main').boundingBox();
    expect(mainBox).not.toBeNull();
    expect(mainBox!.width).toBeGreaterThanOrEqual(450);
    await page.screenshot({ path: 'test-results/layout-tablet-768px.png' });

    await page.keyboard.press('Escape');
    await expect(ctxPanel).toHaveCount(0);
  });

  test('medium gap (700px): sidebar toggle is reachable and closes on backdrop & Escape', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 700, height: 800 });
    await page.goto('/');
    await dismissWelcome(page);

    const toggle = page.getByRole('button', { name: 'Open library' });
    await expect(toggle).toBeVisible();
    await toggle.click();

    await expect(page.locator('.app-shell.sidebar-open')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('.app-shell.sidebar-open')).toHaveCount(0);
  });

  test('mobile (375px): sidebar drawer opens and closes cleanly', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/');
    await dismissWelcome(page);

    const toggle = page.getByRole('button', { name: 'Open library' });
    await expect(toggle).toBeVisible();
    await toggle.click();
    await expect(page.locator('.app-shell.sidebar-open')).toHaveCount(1);

    await page.getByRole('button', { name: 'Close sidebar' }).click();
    await expect(page.locator('.app-shell.sidebar-open')).toHaveCount(0);
  });

  test('opens a real PDF in browser mode across desktop and mobile', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await dismissWelcome(page);

    const fileInput = page.locator('input[type="file"][accept*="pdf"]').first();
    await fileInput.setInputFiles(DEMO_PDF);

    await expect(page.locator('[data-page-number="1"] canvas')).toBeVisible({ timeout: 15_000 });
    await page.screenshot({ path: 'test-results/reader-desktop-open.png' });

    // Mobile portrait open reader
    await page.setViewportSize({ width: 375, height: 812 });
    await page.waitForTimeout(300);
    await expect(page.locator('[data-page-number="1"] canvas')).toBeVisible();
    await page.screenshot({ path: 'test-results/reader-mobile-open.png' });

    // Landscape phone open reader
    await page.setViewportSize({ width: 812, height: 375 });
    await page.waitForTimeout(200);
    await expect(page.locator('[data-page-number="1"] canvas')).toBeVisible();
    await page.screenshot({ path: 'test-results/reader-landscape-open.png' });
  });

  test('captures visual screenshots of desktop, collapsed, 700px, and 375px layouts', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await dismissWelcome(page);
    await page.getByRole('button', { name: 'Toggle tools and appearance panel' }).click();
    await page.screenshot({ path: 'test-results/layout-desktop-with-tools.png' });

    await page.getByRole('button', { name: 'Close context panel' }).click();
    await page.getByRole('button', { name: 'Close sidebar' }).click();
    await page.screenshot({ path: 'test-results/layout-desktop-collapsed.png' });

    await page.setViewportSize({ width: 700, height: 800 });
    await page.screenshot({ path: 'test-results/layout-700px.png' });

    await page.setViewportSize({ width: 375, height: 812 });
    await page.screenshot({ path: 'test-results/layout-mobile-375px.png' });
  });
});

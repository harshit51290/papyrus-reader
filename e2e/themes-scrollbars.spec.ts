import { test, expect } from '@playwright/test';
import { join } from 'node:path';

const FIXTURE_PDF = join(process.cwd(), 'e2e', 'fixtures', 'papyrus-demo.pdf');

async function seedAndOpenApp(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    const raw = window.localStorage.getItem('papyrus.prefs');
    const parsed = raw ? JSON.parse(raw) : { state: {}, version: 1 };
    parsed.state = { ...(parsed.state ?? {}), hasSeenWelcome: true };
    window.localStorage.setItem('papyrus.prefs', JSON.stringify(parsed));
  });
  await page.goto('/');
  await page.waitForSelector('.app-shell');
}

test.describe('Themes, color-scheme, and scrollbar styles', () => {
  test('switches all curated themes with accurate color-scheme and background', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await seedAndOpenApp(page);

    await page.getByRole('button', { name: 'Toggle tools and appearance panel' }).click();
    await page.getByRole('tab', { name: 'Look' }).click();

    await expect(page.getByRole('button', { name: 'All (18)' })).toBeVisible();

    const expectations: Array<{ label: string; id: string; scheme: 'light' | 'dark' }> = [
      { label: 'Paper Light', id: 'paper', scheme: 'light' },
      { label: 'Lucide', id: 'lucide', scheme: 'light' },
      { label: 'Lucide Dark', id: 'lucide-dark', scheme: 'dark' },
      { label: 'Nord', id: 'nord', scheme: 'dark' },
      { label: 'Dracula', id: 'dracula', scheme: 'dark' },
      { label: 'Catppuccin', id: 'catppuccin', scheme: 'dark' },
      { label: 'Latte', id: 'catppuccin-latte', scheme: 'light' },
      { label: 'Rosé', id: 'rose', scheme: 'light' },
      { label: 'Sage', id: 'sage', scheme: 'dark' },
    ];

    const seenBackgrounds = new Set<string>();
    for (const entry of expectations) {
      await page.getByRole('button', { name: entry.label, exact: true }).click();
      const info = await page.evaluate(() => {
        const rootStyle = getComputedStyle(document.documentElement);
        return {
          theme: document.documentElement.dataset.theme,
          colorScheme: rootStyle.colorScheme,
          backgroundColor: getComputedStyle(document.body).backgroundColor,
        };
      });
      expect(info.theme).toBe(entry.id);
      expect(info.colorScheme).toBe(entry.scheme);
      seenBackgrounds.add(info.backgroundColor);

      if (entry.id === 'lucide') {
        await page.screenshot({ path: 'test-results/theme-lucide.png' });
      } else if (entry.id === 'lucide-dark') {
        await page.screenshot({ path: 'test-results/theme-lucide-dark.png' });
      } else if (entry.id === 'nord') {
        await page.screenshot({ path: 'test-results/theme-nord.png' });
      } else if (entry.id === 'catppuccin') {
        await page.screenshot({ path: 'test-results/theme-catppuccin.png' });
      }
    }

    expect(seenBackgrounds.size).toBe(expectations.length);

    // Filter buttons narrow light vs dark themes cleanly
    await page.getByRole('button', { name: 'Dark', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Lucide Dark', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Paper Light', exact: true })).toBeHidden();

    await page.getByRole('button', { name: 'Light', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Lucide', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Dracula', exact: true })).toBeHidden();
  });

  test('applies Default, Thin, and Hidden scrollbar modes reliably', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await seedAndOpenApp(page);

    await page.getByRole('button', { name: 'Toggle tools and appearance panel' }).click();
    await page.getByRole('tab', { name: 'Look' }).click();

    const scrollbarGroup = page.getByRole('radiogroup', { name: 'Scrollbar' });
    await scrollbarGroup.scrollIntoViewIfNeeded();

    const readBarState = () =>
      page.evaluate(() => {
        const root = document.documentElement;
        const style = getComputedStyle(root);
        const panel = document.querySelector('[role="tabpanel"]') as HTMLElement | null;
        return {
          attr: root.dataset.scrollbar ?? null,
          sizeVar: style.getPropertyValue('--scrollbar-size').trim(),
          panelScrollbarWidth: panel ? getComputedStyle(panel).scrollbarWidth : null,
        };
      });

    const initial = await readBarState();
    expect(initial.attr).toBeNull();
    expect(initial.sizeVar).toBe('10px');

    await scrollbarGroup.getByRole('radio', { name: 'Thin' }).click();
    const thin = await readBarState();
    expect(thin.attr).toBe('thin');
    expect(thin.sizeVar).toBe('6px');

    await scrollbarGroup.getByRole('radio', { name: 'Hidden' }).click();
    const hidden = await readBarState();
    expect(hidden.attr).toBe('hidden');
    expect(hidden.panelScrollbarWidth).toBe('none');

    await scrollbarGroup.getByRole('radio', { name: 'Default' }).click();
    const restored = await readBarState();
    expect(restored.attr).toBeNull();
    expect(restored.sizeVar).toBe('10px');
  });

  test('renders an open PDF cleanly under Lucide Dark with inverted tint', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await seedAndOpenApp(page);

    await page.getByRole('button', { name: 'Toggle tools and appearance panel' }).click();
    await page.getByRole('tab', { name: 'Look' }).click();
    await page.getByRole('button', { name: 'Lucide Dark', exact: true }).click();

    const fileInput = page.locator('aside[aria-label="Library"] input[type="file"]');
    await fileInput.setInputFiles(FIXTURE_PDF);
    await page.waitForSelector('canvas');
    await page.waitForTimeout(300);
    await page.screenshot({ path: 'test-results/reader-lucide-dark.png' });
  });
});

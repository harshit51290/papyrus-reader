import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests.
 *
 * These run against the Vite dev server, not the Tauri shell, so the IPC-backed
 * commands are unavailable. Anything that needs the Rust core belongs in the
 * Rust test suite instead; keep these focused on layout, navigation, and
 * accessibility of the UI itself.
 */
export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'html',
  /**
   * How long an assertion waits before it is a failure.
   *
   * The default is five seconds, and five seconds is not enough when the
   * machine is busy: PDF.js has to fetch the PDF, parse it, and lay the page
   * out, and a saturated CPU stretches that well past the default. The failure
   * it produces looks exactly like a real regression — "the text layer never
   * rendered" — when nothing is wrong with the code at all.
   *
   * The suite has always been documented as load-sensitive for the same
   * reason. A longer wait costs nothing when the machine is idle and turns a
   * false alarm into a real signal. It is set here rather than at each call
   * site so there is one number to reason about.
   */
  expect: {
    timeout: 30_000,
  },
  use: {
    baseURL: 'http://localhost:1420',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:1420',
    reuseExistingServer: !process.env.CI,
  },
});

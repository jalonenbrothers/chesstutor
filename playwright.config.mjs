import { defineConfig, devices } from '@playwright/test';

// The PHP app must be running for E2E tests. By default the webServer below
// starts the built-in server in development mode (no OpenRouter key needed).
// Override with E2E_BASE_URL to point at an existing deployment.
const PORT = process.env.E2E_PORT ?? 8081;
const baseURL = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'line' : 'list',
  use: { baseURL },
  expect: { timeout: 7000 },
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        // OPENROUTER_DISABLED=1 keeps the suite offline and deterministic
        // even on a dev machine whose config files carry a real OpenRouter
        // key: no test run may spend money on the billable endpoint. (Empty
        // key env vars would not work: docker-style empty defaults must keep
        // falling through to the config files.)
        command: `OPENROUTER_DISABLED=1 APP_ENV=development php -S 127.0.0.1:${PORT} -t public`,
        url: `http://127.0.0.1:${PORT}`,
        reuseExistingServer: true,
        timeout: 15000
      },
  projects: [
    { name: 'desktop-chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] } }
  ]
});

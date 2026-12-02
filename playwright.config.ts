import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests drive two real Chromium instances: one as the monitor, one
 * as the camera with a fake capture device that plays an image of the
 * monitor's own QR code. Run `npm run build` first; the tests serve dist/.
 */
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 180_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: { trace: 'off', video: 'off', screenshot: 'off' },
});

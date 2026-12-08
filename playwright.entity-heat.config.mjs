import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'entity-heat-keyboard.pw.mjs',
  workers: 1,
  timeout: 10_000,
  use: {
    actionTimeout: 3_000,
    reducedMotion: 'reduce',
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
});

import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'related-rails.pw.mjs',
  workers: 1,
  timeout: 12_000,
  use: {
    actionTimeout: 4_000,
    reducedMotion: 'reduce',
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
});

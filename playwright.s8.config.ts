// playwright.s8.config.ts
//
// SF-S8-E2E-ACCEPTANCE-001 — minimal S8 browser acceptance config.
// Reuses the GH-1241 pattern exactly: drives the already-running local stack
// (Vite :5173 -> API :3000 -> local synchroflow_s1_dev); starts no web server.
// No new dependencies and no generalized automation infrastructure.
//
//   set -a; . ~/.config/lasyncro/gh1241-local-e2e.env; . ./.env; set +a
//   npx --no-install playwright test --config=playwright.s8.config.ts

import { defineConfig, devices } from '@playwright/test';
import path from 'path';

if (!process.env.S8_RUN_ID) process.env.S8_RUN_ID = 'SF-S8-E2E-ACCEPTANCE-001';
const RUN_ID = process.env.S8_RUN_ID;

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: 's8-acceptance.browser.spec.ts',
  outputDir: path.join('test-results', 's8', RUN_ID, 'playwright'),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://localhost:5173',
    viewport: { width: 1440, height: 900 },
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
});

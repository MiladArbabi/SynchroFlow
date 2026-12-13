// playwright.s84.config.ts
//
// SF-S8.4 — layout acceptance. Same pattern as playwright.s8.config.ts: drives the already-running local stack
// (Vite :5173 -> API :3000 -> isolated synchroflow_s8_qa); starts no web server, adds no dependency.
//
//   set -a; . ~/.config/lasyncro/gh1241-local-e2e.env; . ./.env; PGDATABASE=synchroflow_s8_qa; set +a
//   npx --no-install playwright test --config=playwright.s84.config.ts

import { defineConfig, devices } from '@playwright/test';
import path from 'path';

if (!process.env.S8_RUN_ID) process.env.S8_RUN_ID = 'SF-S8.4-LAYOUT-ACCEPTANCE';

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: 's84-layout.browser.spec.ts',
  outputDir: path.join('test-results', 's84', process.env.S8_RUN_ID, 'playwright'),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 600_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: { ...devices['Desktop Chrome'], baseURL: 'http://localhost:5173', trace: 'off', screenshot: 'off' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});

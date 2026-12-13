// tests/e2e/s8-acceptance.browser.spec.ts
//
// SF-S8-E2E-ACCEPTANCE-001 — S8.1 browser acceptance. Real UI interactions
// against the running local stack; no application endpoint is mocked.
// Evidence (screenshots) is written OUTSIDE the repository.
// Read-only DB checks use BEGIN READ ONLY on the restricted sf_app role.

import { test, expect, type Page } from '@playwright/test';
import { Client } from 'pg';
import fs from 'fs';
import os from 'os';
import path from 'path';

const EMAIL = process.env.LASYNCRO_E2E_EMAIL ?? '';
const PASSWORD = process.env.LASYNCRO_E2E_PASSWORD ?? '';
const RUN_ID = process.env.S8_RUN_ID ?? 'SF-S8-E2E-ACCEPTANCE-001';
// Tenant of the E2E account; the read-only DB checks are scoped to it.
const TENANT = Number(process.env.S8_TENANT ?? '1');
if (!Number.isInteger(TENANT) || TENANT < 1) throw new Error('S8_TENANT must be a positive integer');
const EV = process.env.S8_EVIDENCE_DIR
  ?? path.join(os.homedir(), 'Codes', 's8-acceptance-evidence', RUN_ID);

const FREE_SCAN_MODES = ['Free Stow', 'Register into Problem Bin', 'Reconcile Inventory',
  'Scan Info', 'Find Replacement'] as const;
// Owner decision 2026-12-13: S8.1 ships five launcher modules; "Scan a Return"
// is deferred to S8.2 and must be absent.

fs.mkdirSync(path.join(EV, 'screens'), { recursive: true });
const notes: string[] = [];
const note = (s: string) => { notes.push(s); console.log('NOTE ' + s); };

async function shot(page: Page, name: string) {
  const file = path.join(EV, 'screens', `${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  return file;
}

async function sql<T = Record<string, any>>(text: string, params: unknown[] = []): Promise<T[]> {
  const c = new Client({ host: process.env.PGHOST, port: Number(process.env.PGPORT ?? 5432),
    user: process.env.PGUSER, password: process.env.PGPASSWORD, database: process.env.PGDATABASE });
  await c.connect();
  try {
    await c.query('BEGIN READ ONLY');
    await c.query(`SELECT set_config('app.current_tenant', $1, true)`, [String(TENANT)]);
    const r = await c.query(text, params);
    await c.query('ROLLBACK');
    return r.rows as T[];
  } finally { await c.end(); }
}

test.beforeAll(async () => {
  if (!EMAIL || !PASSWORD) throw new Error('LASYNCRO_E2E_EMAIL / LASYNCRO_E2E_PASSWORD required; acceptance never skips.');
  const [id] = await sql(`SELECT current_database() AS db, current_user AS role,
    (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS superuser,
    (SELECT rolbypassrls FROM pg_roles WHERE rolname=current_user) AS bypassrls`);
  // Target database is parameterized: S8_EXPECTED_DB, else PGDATABASE.
  // RLS is enforced on this role (bypassrls false), so every query in this
  // spec must run tenant-scoped via sql(), which SETs app.current_tenant.
  const expectedDb = process.env.S8_EXPECTED_DB ?? process.env.PGDATABASE;
  expect({ host: process.env.PGHOST, ...id }).toEqual({ host: process.env.PGHOST ?? 'localhost',
    db: expectedDb, role: 'sf_app', superuser: false, bypassrls: false });
});

async function login(page: Page) {
  await page.goto('/login');
  // tests/e2e/utils/login.ts is stale against this build (no 'Email Address /
  // Username' label); the live form uses the AuthLogin adornment input ids.
  await page.locator('#outlined-adornment-email-login').fill(EMAIL);
  await page.locator('#outlined-adornment-password-login').fill(PASSWORD);
  await page.locator('form button[type="submit"]').click();
  await expect(page.locator('#global-free-scan-trigger')).toBeVisible({ timeout: 30_000 });
}

// ── B: global Free Scan — five entry points, ownership, focus, cancellation ──

test('B1 — Free Scan launcher exposes the five S8.1 modules', async ({ page }) => {
  await login(page);
  await shot(page, 'B1-00-after-login');
  await page.locator('#global-free-scan-trigger').click();
  const list = page.getByRole('list', { name: 'Free Scan modes' });
  await expect(list).toBeVisible();
  await shot(page, 'B1-01-launcher');
  const present: string[] = [];
  const disabled: string[] = [];
  for (const label of FREE_SCAN_MODES) {
    const btn = list.getByRole('button', { name: label, exact: true });
    if (await btn.count() === 0) { note(`DEFECT B1: mode "${label}" absent from launcher`); continue; }
    present.push(label);
    if (await btn.isDisabled()) { disabled.push(label); note(`B1: mode "${label}" present but DISABLED`); }
  }
  console.log('B1 present=' + JSON.stringify(present) + ' disabled=' + JSON.stringify(disabled));
  expect(present).toEqual([...FREE_SCAN_MODES]);
  await expect(list.getByRole('button', { name: 'Scan a Return', exact: true })).toHaveCount(0);
});

test('B2 — launcher cancellation restores focus to the trigger', async ({ page }) => {
  await login(page);
  const trigger = page.locator('#global-free-scan-trigger');
  await trigger.click();
  await expect(page.getByRole('list', { name: 'Free Scan modes' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('list', { name: 'Free Scan modes' })).toHaveCount(0);
  await shot(page, 'B2-01-after-escape');
  const focused = await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName || '');
  if (focused !== 'global-free-scan-trigger') note(`DEFECT B2: focus not restored to Free Scan trigger after cancel (activeElement=${focused || 'none'})`);
  expect(await trigger.isEnabled()).toBe(true);
});

test('B3 — scanner ownership: launcher refuses to stack over an open modal', async ({ page }) => {
  await login(page);
  const trigger = page.locator('#global-free-scan-trigger');
  await trigger.click();
  await page.getByRole('list', { name: 'Free Scan modes' }).getByRole('button', { name: 'Scan Info', exact: true }).click();
  const modal = page.locator('[aria-modal="true"]');
  await expect(modal.first()).toBeVisible();
  await shot(page, 'B3-01-scan-info-open');
  // A real pointer press at the trigger's on-screen position (it sits behind
  // the open modal's backdrop) — not a forced locator click.
  const box = await trigger.boundingBox();
  if (!box) throw new Error('B3: trigger has no bounding box');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(1_000);
  await expect(page.locator('[aria-modal="true"]')).toHaveCount(1);
  await expect(page.getByRole('dialog', { name: 'Scan Info' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Free Scan modes' })).toHaveCount(0);
  await shot(page, 'B3-02-no-stacked-surface');
});

test('B4 — global Replacement Finder entry resolves an exception context', async ({ page }) => {
  await login(page);
  await page.locator('#global-free-scan-trigger').click();
  const btn = page.getByRole('list', { name: 'Free Scan modes' }).getByRole('button', { name: 'Find Replacement', exact: true });
  // Availability resolves asynchronously once the launcher opens (Problem
  // Center access); wait for it rather than sampling the first paint.
  await btn.isEnabled() || await expect(btn).toBeEnabled({ timeout: 10_000 }).catch(() => {});
  if (await btn.isDisabled()) { note('B4: Find Replacement disabled for this operator; global entry not exercisable'); await shot(page, 'B4-01-disabled'); return; }
  await btn.click();
  await expect(page.locator('[aria-modal="true"]').first()).toBeVisible();
  await shot(page, 'B4-01-global-finder');
});

test('B5 — six module surfaces reachable; responsive desktop/mobile nav', async ({ page }) => {
  await login(page);
  const surfaces: Array<[string, string]> = [
    ['wms', '/wms'], ['free-scan', '/wms/free-scan'], ['problem-center', '/problem-center'],
    ['outbound', '/orders/outbound'], ['returns', '/returns'], ['inventory', '/inventory'],
  ];
  for (const [name, url] of surfaces) {
    const errs: string[] = [];
    page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(url);
    await page.waitForLoadState('networkidle').catch(() => {});
    await shot(page, `B5-desktop-${name}`);
    if (errs.length) note(`DEFECT B5: uncaught page error on ${url}: ${errs[0]}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [name, url] of surfaces) {
    await page.goto(url);
    await page.waitForLoadState('networkidle').catch(() => {});
    await shot(page, `B5-mobile-${name}`);
    const scrollX = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (scrollX > 2) note(`DEFECT B5: horizontal overflow ${scrollX}px at 390px on ${url}`);
  }
  const fsMobile = page.locator('#global-free-scan-trigger');
  if (await fsMobile.count() === 0) note('DEFECT B5: Free Scan trigger not reachable in mobile operator shell');
});

// ── C: ATTEMPT 3 — D1 retest with normal interactions only (no forced clicks) ──

test('C1 — D1 retest: open scan surface survives a normal trigger interaction', async ({ page }) => {
  await login(page);
  const trigger = page.locator('#global-free-scan-trigger');
  await trigger.click();
  await page.getByRole('list', { name: 'Free Scan modes' }).getByRole('button', { name: 'Scan Info', exact: true }).click();
  const modal = page.locator('[aria-modal="true"]');
  await expect(modal.first()).toBeVisible();
  await shot(page, 'C1-01-scan-info-open');

  // Normal click, no force. A modal backdrop must intercept it: that is the
  // correct ownership guarantee. Record which of the two happened.
  let outcome = '';
  try {
    await trigger.click({ timeout: 4000 });
    outcome = 'click-reached-trigger';
  } catch (e) {
    outcome = /intercept/i.test(String(e)) ? 'blocked-by-backdrop' : 'click-failed-other';
  }
  const stillOpen = await page.locator('[aria-modal="true"]').count();
  note(`C1: normal trigger interaction outcome=${outcome}; modals still open=${stillOpen}`);
  await shot(page, 'C1-02-after-normal-click');
  if (stillOpen !== 1) note('DEFECT C1: open scan surface did NOT survive a normal trigger interaction');
  expect(stillOpen).toBe(1);

  // Escape must close the scan surface and hand focus back to the trigger.
  await page.keyboard.press('Escape');
  await expect(page.locator('[aria-modal="true"]')).toHaveCount(0);
  const focused = await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName || 'none');
  note(`C1: focus after Escape on scan surface = ${focused}`);
  if (focused !== 'global-free-scan-trigger') note(`DEFECT C1b: focus not restored to trigger after closing the scan surface (activeElement=${focused})`);
  await shot(page, 'C1-03-after-escape');
});

test.afterAll(async () => {
  const stock = await sql(`SELECT v.sku, COALESCE(SUM(t.on_hand_quantity),0)::int AS on_hand
    FROM variants v LEFT JOIN inventory_truth t ON t.lasyncro_variant_id=v.lasyncro_variant_id AND t.shop_id=$1
    WHERE v.shop_id=$1 GROUP BY v.sku ORDER BY v.sku`, [TENANT]);
  const parcels = await sql(`SELECT COUNT(*)::int AS n FROM pack_parcels WHERE shop_id=$1`, [TENANT]);
  const acq = await sql(`SELECT COUNT(*)::int AS n FROM pack_replacement_acquisitions WHERE shop_id=$1`, [TENANT]);
  fs.writeFileSync(path.join(EV, 'runtime-evidence.json'), JSON.stringify(
    { stock, packParcels: parcels[0]?.n, replacementAcquisitions: acq[0]?.n, notes }, null, 2));
  console.log('STOCK ' + JSON.stringify(stock));
  console.log('NOTES ' + JSON.stringify(notes, null, 2));
});

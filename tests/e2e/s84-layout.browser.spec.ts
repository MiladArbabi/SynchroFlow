/**
 * SF-S8.4 — layout acceptance (D01–D03, G7–G8 measurement).
 *
 * Real Vite build, real CSS, real auth against the isolated local synchroflow_s8_qa stack. The QA database holds
 * no pick batches, so Pack is driven by contract-shaped fixtures for the Pack endpoints only (page.route). Every
 * other request is real and read-only. No Pack write reaches the server: every Pack POST is intercepted and
 * recorded. DB access is a READ ONLY transaction (identity + guard), as in s8-acceptance.
 *
 * Output: screenshots + measurements.json under S8_EVIDENCE_DIR. Assertions are the binding requirements
 * (no horizontal overflow, scanner + essential controls visible, stationary workspace); every number is recorded.
 */
import { test, expect, type Page } from '@playwright/test';
import { Client } from 'pg';
import fs from 'fs';
import os from 'os';
import path from 'path';

const EMAIL = process.env.LASYNCRO_E2E_EMAIL ?? '';
const PASSWORD = process.env.LASYNCRO_E2E_PASSWORD ?? '';
const RUN_ID = process.env.S8_RUN_ID ?? 'SF-S8.4-LAYOUT-ACCEPTANCE';
const EV = process.env.S8_EVIDENCE_DIR ?? path.join(os.homedir(), 'Codes', 's8-acceptance-evidence', RUN_ID);
fs.mkdirSync(path.join(EV, 'screens'), { recursive: true });

const ALL_VIEWPORTS: Array<[string, number, number]> = [
  ['1920x1080', 1920, 1080], ['1440x900', 1440, 900], ['1280x720', 1280, 720], ['768x1024', 768, 1024],
  ['1024x768', 1024, 768], ['390x844', 390, 844], ['844x390', 844, 390], ['360x640', 360, 640],
];
// S84_VIEWPORTS narrows a recheck (e.g. "360x640,844x390,1440x900"); default is the full set.
const VIEWPORTS = process.env.S84_VIEWPORTS
  ? ALL_VIEWPORTS.filter(([n]) => process.env.S84_VIEWPORTS!.split(',').includes(n)) : ALL_VIEWPORTS;
const results: Record<string, unknown> = {};
const record = (key: string, value: unknown) => { results[key] = value; };
test.afterAll(() => fs.writeFileSync(path.join(EV, 'measurements.json'), JSON.stringify(results, null, 2)));

async function sql<T = Record<string, any>>(text: string, params: unknown[] = []): Promise<T[]> {
  const c = new Client({ host: process.env.PGHOST, port: Number(process.env.PGPORT ?? 5432),
    user: process.env.PGUSER, password: process.env.PGPASSWORD, database: process.env.PGDATABASE });
  await c.connect();
  try {
    await c.query('BEGIN READ ONLY');
    await c.query(`SELECT set_config('app.current_tenant', $1, true)`, [process.env.S8_TENANT ?? '1']);
    const r = await c.query(text, params);
    await c.query('ROLLBACK');
    return r.rows as T[];
  } finally { await c.end(); }
}

let ME = { userId: 0, shopId: 0 };
test.beforeAll(async () => {
  if (!EMAIL || !PASSWORD) throw new Error('LASYNCRO_E2E_EMAIL / LASYNCRO_E2E_PASSWORD required; acceptance never skips.');
  const [db] = await sql(`SELECT current_database() AS db`);
  expect(db.db).toBe(process.env.S8_EXPECTED_DB ?? 'synchroflow_s8_qa');
});

async function login(page: Page) {
  await page.goto('/login');
  await page.locator('#outlined-adornment-email-login').fill(EMAIL);
  await page.locator('#outlined-adornment-password-login').fill(PASSWORD);
  await page.locator('form button[type="submit"]').click();
  await expect(page.locator('#global-free-scan-trigger')).toBeVisible({ timeout: 30_000 });
  // Identity of the authenticated operator, as the app itself holds it (fixtures echo it like the server would).
  const u = await page.evaluate(() => JSON.parse(localStorage.getItem('user') ?? 'null'));
  if (!u?.id || !u?.shop_id) throw new Error('No authenticated user identity in the app session.');
  ME = { userId: Number(u.id), shopId: Number(u.shop_id) };
}
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(EV, 'screens', `${name}.png`), fullPage: false });

// ── Pack fixtures (PackFreeScanResult / PackOrder / PackQueueOrder contract shapes) ──────────────────────────────
const svg = (hex: string) => `data:image/svg+xml;utf8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="${hex}"/><circle cx="300" cy="200" r="120" fill="#fff8"/></svg>`)}`;
type L = { id: string; title: string; variant: string | null; sku: string | null; qty: number; packed: number; img: string | null };
const line = (o: string) => (l: L) => ({
  lasyncro_line_item_id: l.id, lasyncro_order_id: o, lasyncro_variant_id: `v-${l.id}`, product_title: l.title,
  variant_title: l.variant, quantity: l.qty, packed_quantity: l.packed, packable_quantity: l.qty,
  pack_scanned: l.packed >= l.qty, has_tracked_unit: false, image_url: l.img, sku: l.sku, barcode: l.sku ? `40${l.id.slice(-10)}` : null,
  lsu_required_quantity: 0, lsu_outstanding_quantity: 0, generic_remaining_quantity: l.qty - l.packed,
});
const uuid = (n: number, p = 'a') => `${p.repeat(8)}-0000-4000-8000-${String(n).padStart(12, '0')}`;

type Scenario = { name: string; batch: string; orders: Array<{ id: string; ref: string; lines: L[] }>; parcels?: unknown };
const SCENARIOS: Scenario[] = [
  { name: 'single-product', batch: uuid(1, 'b'), orders: [{ id: uuid(11), ref: '84001', lines: [
    { id: uuid(101, 'c'), title: 'Merino Crew Sweater', variant: 'Large / Navy', sku: 'MCS-L-NV', qty: 3, packed: 1, img: svg('#3b5b8c') }] }] },
  { name: 'multi-product', batch: uuid(2, 'b'), orders: [{ id: uuid(12), ref: '84002', lines: [
    { id: uuid(201, 'c'), title: 'Wool Beanie', variant: 'Charcoal', sku: 'WBE-CH', qty: 2, packed: 2, img: svg('#555') },
    { id: uuid(202, 'c'), title: 'Linen Scarf', variant: null, sku: 'LSC-002', qty: 2, packed: 1, img: svg('#c9a96e') },
    { id: uuid(203, 'c'), title: 'Leather Gloves', variant: 'M', sku: 'LGL-M', qty: 1, packed: 0, img: null },
    { id: uuid(204, 'c'), title: 'Cashmere Socks', variant: 'Ivory', sku: 'CSO-IV', qty: 4, packed: 0, img: svg('#eee6d8') }] }] },
  { name: 'multi-parcel-resumed', batch: uuid(3, 'b'), orders: [{ id: uuid(13), ref: '84003', lines: [
    { id: uuid(301, 'c'), title: 'Wool Beanie', variant: 'Charcoal', sku: 'WBE-CH', qty: 2, packed: 2, img: svg('#555') },
    { id: uuid(302, 'c'), title: 'Linen Scarf', variant: null, sku: 'LSC-002', qty: 2, packed: 1, img: svg('#c9a96e') },
    { id: uuid(303, 'c'), title: 'Leather Gloves', variant: 'M', sku: 'LGL-M', qty: 1, packed: 0, img: null }] }],
    parcels: { mode: 'parcel', multi_parcel_enabled: true, active_parcel: { id: uuid(32, 'd'), sequence: 2 }, parcels: [
      { id: uuid(31, 'd'), sequence: 1, status: 'closed', closure_basis: 'next_parcel', packaging_profile_id: null,
        lines: [{ lasyncro_line_item_id: uuid(301, 'c'), quantity: 2, exact_units: [] }] },
      { id: uuid(32, 'd'), sequence: 2, status: 'open', closure_basis: null, packaging_profile_id: null,
        lines: [{ lasyncro_line_item_id: uuid(302, 'c'), quantity: 1, exact_units: [] }] }] } },
  { name: 'large-order', batch: uuid(4, 'b'), orders: [{ id: uuid(14), ref: '84004', lines: Array.from({ length: 14 }, (_, i) => (
    { id: uuid(400 + i, 'c'), title: `Catalogue item ${i + 1}`, variant: i % 2 ? 'Blue' : null, sku: `CAT-${i + 1}`, qty: 1 + (i % 3),
      packed: i < 4 ? 1 + (i % 3) : 0, img: i % 4 === 3 ? null : svg(['#7a4', '#47a', '#a47'][i % 3]) })) }] },
];
const multiOrder: Scenario = { name: 'multi-order-entry', batch: uuid(5, 'b'), orders: [
  { id: uuid(15), ref: '84005', lines: [{ id: uuid(501, 'c'), title: 'Wool Beanie', variant: null, sku: 'WBE', qty: 1, packed: 0, img: null }] },
  { id: uuid(16), ref: '84006', lines: [{ id: uuid(601, 'c'), title: 'Linen Scarf', variant: null, sku: 'LSC', qty: 1, packed: 0, img: null }] }] };

async function routePack(page: Page, s: Scenario) {
  const writes: string[] = [];
  const session = (orderId: string) => ({ id: uuid(9, 'e'), generation: 1, operator_id: ME.userId, custody_ack_required: false,
    pick_batch_id: s.batch, lasyncro_order_id: orderId, status: 'active' });
  const opened = (o: Scenario['orders'][number]) => ({
    type: 'order_opened', pick_batch_id: s.batch, lasyncro_order_id: o.id, lasyncro_unit_id: null, order_complete: false,
    order_packed: false, auto_claimed: false, has_carrier_label: false, invoice_printed: true, variant: null,
    order: { lasyncro_order_id: o.id, external_order_id: o.ref, wms_barcode: `LSO-${o.ref}`, total_price: 10, currency: 'EUR',
      shipping_name: null, shipping_address1: null, shipping_city: null, shipping_zip: null, shipping_country_code: null },
    line_items: o.lines.map(line(o.id)), parcels: s.parcels ?? null, pack_session: session(o.id),
  });
  await page.route('**/api/v1/wms/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    if (req.method() !== 'GET') {
      const m = p.match(/\/batch\/([^/]+)\/pack\/orders\/([^/]+)\/open$/);
      if (m && m[1] === s.batch) {
        writes.push(`open:${m[2]}`);
        const o = s.orders.find((x) => x.id === m[2])!;
        return route.fulfill({ json: opened(o) });
      }
      if (/\/pack\/|\/batch\/[^/]+\/pack/.test(p)) { writes.push(`refused:${req.method()} ${p}`); return route.fulfill({ status: 409, json: { error: 'S84_FIXTURE_NO_WRITES' } }); }
      return route.continue();
    }
    if (p.endsWith(`/batch/${s.batch}/orders`)) return route.fulfill({ json: { orders: s.orders.map((o) => ({
      lasyncro_order_id: o.id, external_order_id: o.ref, wms_barcode: `LSO-${o.ref}`, total_price: 10, currency: 'EUR',
      warehouse_status: 'picked', packable: true, line_items: o.lines.map(line(o.id)) })) } });
    if (p.endsWith('/pack/queue')) return route.fulfill({ json: { orders: s.orders.map((o) => ({ pick_batch_id: s.batch,
      lasyncro_order_id: o.id, external_order_id: o.ref, warehouse_status: 'picked', pack_state: 'ready', packable: true,
      session_state: 'available', session: null })) } });
    if (p.endsWith('/registration-recovery')) {
      const m = p.match(/\/pack\/orders\/([^/]+)\/registration-recovery$/)!;
      return route.fulfill({ json: { shop_id: ME.shopId, operator_id: ME.userId, pick_batch_id: s.batch, lasyncro_order_id: m[1],
        pack_session_id: uuid(9, 'e'), session_generation: 1, pack_verification_epoch: null, cycle_state: 'none',
        exception_cycle_id: null, pack_gate: 'fresh_verification_allowed', reports: [] } });
    }
    if (p.endsWith('/packaging-profiles')) return route.fulfill({ json: { profiles: [] } });
    return route.continue();
  });
  return writes;
}

/** Everything the binding requirements need, measured in the live DOM. */
async function measurePack(page: Page) {
  return page.evaluate(() => {
    const vis = (el: Element | null) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right),
        w: Math.round(r.width), h: Math.round(r.height),
        inViewport: r.width > 0 && r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight + 0.5 && r.right <= innerWidth + 0.5 };
    };
    const de = document.documentElement;
    const shell = document.querySelector('[data-testid="pack-session-shell"]')!;
    const main = shell.querySelector('main')!;
    const ledger = document.querySelector('[data-testid="pack-workspace-ledger"]');
    const input = document.querySelector('input[aria-label="Item barcode"]');
    const heroImg = document.querySelector('[data-testid="pack-unit-hero"] img');
    const buttons = Array.from(shell.querySelectorAll('button')).filter((b) => (b as HTMLElement).offsetParent !== null)
      .map((b) => ({ label: (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 40), h: Math.round(b.getBoundingClientRect().height) }));
    const texts = Array.from(shell.querySelectorAll('p, span, h1, h2, label'))
      .filter((e) => (e as HTMLElement).offsetParent !== null && (e.textContent ?? '').trim())
      .map((e) => parseFloat(getComputedStyle(e).fontSize));
    return {
      viewport: { w: innerWidth, h: innerHeight },
      documentOverflow: { x: de.scrollWidth - de.clientWidth, y: de.scrollHeight - de.clientHeight },
      workspaceOverflow: { x: main.scrollWidth - main.clientWidth, y: main.scrollHeight - main.clientHeight },
      twoPanel: !!ledger,
      ledgerPanel: ledger ? { ...vis(ledger), internalScroll: ledger.scrollHeight - ledger.clientHeight } : null,
      scanner: vis(input), scannerFocused: document.activeElement === input,
      hero: vis(document.querySelector('[data-testid="pack-unit-hero"]')),
      heroImg: heroImg ? { ...vis(heroImg), natural: `${(heroImg as HTMLImageElement).naturalWidth}x${(heroImg as HTMLImageElement).naturalHeight}`,
        objectFit: getComputedStyle(heroImg).objectFit } : null,
      heroQty: document.querySelector('[data-testid="pack-unit-hero-qty"]')?.textContent ?? null,
      heroLine: document.querySelector('[data-testid="pack-unit-hero"]')?.getAttribute('data-line-id') ?? null,
      thumbs: document.querySelectorAll('[data-testid="pack-unit-thumb"]').length,
      reportProblem: vis(document.querySelector('[data-testid="pack-report-problem"]')),
      contentsButton: vis(document.querySelector('button[aria-label="Order contents"]')),
      exit: vis(shell.querySelector('header button')),
      activePackage: document.querySelector('[data-testid="pack-active-package"]')?.textContent ?? null,
      smallTargets: buttons.filter((b) => b.h < 40),
      minFontPx: texts.length ? Math.min(...texts) : null,
    };
  });
}

test('D01/D02 — Pack workspace across viewports and scenarios', async ({ page }) => {
  await login(page);
  const failures: string[] = [];
  for (const s of SCENARIOS) {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    const writes = await routePack(page, s);
    // Proportional matrix: the representative multi-product order on every viewport; other scenarios on the
    // standard desktop, compact desktop and mobile boundaries.
    const vps = s.name === 'multi-product' || process.env.S84_VIEWPORTS ? VIEWPORTS
      : VIEWPORTS.filter(([n]) => ['1440x900', '1280x720', '390x844'].includes(n));
    for (const [vp, w, h] of vps) {
      await page.setViewportSize({ width: w, height: h });
      // Resume (packOrderId in the URL) for every scenario: the persisted order reopens through the guarded open().
      await page.goto(`/wms?packBatchId=${s.batch}&packOrderId=${s.orders[0].id}`);
      await expect(page.getByTestId('pack-session-shell')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('pack-unit-hero')).toBeVisible();
      await page.waitForTimeout(400); // settle images / transitions before measuring
      const m = await measurePack(page);
      record(`pack/${s.name}/${vp}`, m);
      await shot(page, `pack-${s.name}-${vp}`);
      const tag = `${s.name}@${vp}`;
      if (m.documentOverflow.x > 1 || m.workspaceOverflow.x > 1) failures.push(`${tag}: horizontal overflow ${JSON.stringify([m.documentOverflow.x, m.workspaceOverflow.x])}`);
      if (!m.scanner?.inViewport) failures.push(`${tag}: scanner not fully visible ${JSON.stringify(m.scanner)}`);
      if (!m.reportProblem?.inViewport) failures.push(`${tag}: Report a problem not visible`);
      if (m.workspaceOverflow.y > 1) failures.push(`${tag}: workspace scrolls vertically by ${m.workspaceOverflow.y}px`);
      if (!m.hero?.inViewport || !m.heroQty) failures.push(`${tag}: product identity / quantity progress not fully visible`);
    }
    record(`pack/${s.name}/writes`, writes);
    expect(writes.filter((x) => !x.startsWith('open:')), `${s.name}: no Pack write besides the intercepted open`).toEqual([]);
  }
  record('pack/failures', failures);
  expect(failures).toEqual([]);
});

test('D03 — single-order batch opens directly; multi-order batch is scan-ready', async ({ page }) => {
  await login(page);
  for (const [vp, w, h] of [ALL_VIEWPORTS[1], ALL_VIEWPORTS[5]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    const single = SCENARIOS[1];
    const writes = await routePack(page, single);
    await page.goto(`/wms?packBatchId=${single.batch}`);
    await expect(page.getByTestId('pack-session-shell')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('textbox', { name: 'Item barcode' })).toBeVisible();
    await shot(page, `entry-single-order-${vp}`);
    record(`entry/single/${vp}`, writes.slice());
    expect(writes).toEqual([`open:${single.orders[0].id}`]);

    await page.unrouteAll({ behavior: 'ignoreErrors' });
    const multiWrites = await routePack(page, multiOrder);
    await page.goto(`/wms?packBatchId=${multiOrder.batch}`);
    await expect(page.getByRole('button', { name: 'Pack order 84005' })).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    const entry = await page.evaluate(() => {
      const input = Array.from(document.querySelectorAll('input')).find((i) => /begin packing/i.test(i.placeholder));
      const r = input?.getBoundingClientRect();
      return { scannerVisible: !!r && r.width > 0 && r.top >= 0 && r.bottom <= innerHeight, scannerFocused: document.activeElement === input,
        overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    });
    await shot(page, `entry-multi-order-${vp}`);
    record(`entry/multi/${vp}`, { writes: multiWrites.slice(), ...entry });
    expect(multiWrites).toEqual([]);
    expect(entry.scannerVisible).toBe(true);
    expect(entry.overflowX).toBeLessThanOrEqual(1);
  }
});

test('G8 — Outbound, Problem Center and Ops Console measured (real QA data, read-only)', async ({ page }) => {
  await login(page);
  for (const [vp, w, h] of VIEWPORTS) {
    await page.setViewportSize({ width: w, height: h });
    for (const [name, url] of [['outbound', '/orders/outbound'], ['problem-center', '/problem-center']] as const) {
      await page.goto(url);
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(500);
      const m = await page.evaluate(() => {
        const de = document.documentElement;
        const scrollers = Array.from(document.querySelectorAll('body *')).filter((e) => {
          const cs = getComputedStyle(e);
          return /(auto|scroll)/.test(cs.overflowY) && e.scrollHeight - e.clientHeight > 1 && e.clientHeight > 80;
        }).map((e) => ({ testid: e.getAttribute('data-testid'), tag: e.tagName, h: e.clientHeight, overflow: e.scrollHeight - e.clientHeight }));
        const rows = document.querySelectorAll('[role="row"], li, tr').length;
        return { documentOverflow: { x: de.scrollWidth - de.clientWidth, y: de.scrollHeight - de.clientHeight }, scrollers, rows };
      });
      record(`g8/${name}/${vp}`, m);
      await shot(page, `g8-${name}-${vp}`);
    }
    await page.goto('/wms');
    await page.waitForLoadState('networkidle').catch(() => {});
    const trigger = page.getByRole('button', { name: /^Ops Console/ });
    if (await trigger.count()) {
      await trigger.first().click();
      await expect(page.getByTestId('ops-console')).toBeVisible();
      await page.waitForTimeout(500);
      const m = await page.evaluate(() => {
        const de = document.documentElement;
        const panel = document.querySelector('[data-testid="ops-console"]')!;
        const body = document.querySelector('[data-testid="ops-console-body"]')!;
        const r = panel.getBoundingClientRect();
        return { documentOverflow: { x: de.scrollWidth - de.clientWidth, y: de.scrollHeight - de.clientHeight },
          panel: { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), w: Math.round(r.width) },
          panelOverflowX: panel.scrollWidth - panel.clientWidth, bodyInternalScroll: body.scrollHeight - body.clientHeight };
      });
      record(`g8/ops-console/${vp}`, m);
      await shot(page, `g8-ops-console-${vp}`);
      await page.keyboard.press('Escape');
    } else {
      record(`g8/ops-console/${vp}`, { trigger: 'not present at this viewport' });
    }
  }
});

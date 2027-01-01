// tests/integration/shopify/revenue-consistency-p6b-c3.test.ts
//
// MAP-05 P6-B C3: revenue is right at once after any change of timezone, and the Shop Clock alone says which day a sale is on.
// Real callback, real database; only the Shopify network boundary, Redis and the queue are stood in for.
jest.mock('axios', () => {
  const post = jest.fn();
  const get = jest.fn();
  const inst: Record<string, unknown> = {
    post, get, request: jest.fn(),
    interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } },
    defaults: { headers: { common: {} } },
  };
  const callable = jest.fn();
  Object.assign(callable, inst, {
    create: jest.fn(() => inst),
    isAxiosError: (p: unknown) =>
      !!(p && typeof p === 'object' && (p as { isAxiosError?: unknown }).isAxiosError === true),
  });
  return { __esModule: true, default: callable };
});

jest.mock('@lasyncro/backend-core/services/redis.client.js', () => ({
  getRedisClient: () => ({ get: async () => null, set: async () => 'OK', del: async () => 1 }),
}));

const mockChannel = { consume: jest.fn(async () => ({ consumerTag: 'f1' })), ack: jest.fn(),
  nack: jest.fn(), cancel: jest.fn(async () => undefined), sendToQueue: jest.fn(async () => true) };
jest.mock('api-src/queue', () => ({
  ...jest.requireActual('api-src/queue'), getQueueChannel: () => mockChannel }));
jest.mock('api-src/services/shopify-sync-orchestrator.service', () => ({
  performSmartSync: jest.fn(async () => undefined) }));

import crypto from 'crypto';
import request from 'supertest';
import { withTenant } from '@lasyncro/backend-core/db.js';
import { getOverviewPulse } from 'api-src/services/overview-ft2/overviewPulse.resolver';
import { projectRevenueDaily } from 'api-src/projections/orderRevenueDailyProjection';
import { readShopDate, readShopDay } from 'api-src/services/shop/shopClock.service';
import { admin, app, erase, fencedUninstall, installedWorkspace, journey, provided, useShopifyHarness, type Workspace } from './reinstall-harness';

jest.setTimeout(120_000);
useShopifyHarness();
afterEach(() => { provided.ianaTimezone = 'UTC'; });

async function sale(shopId: number, at: Date | string, amount: string, payment_state = 'paid'): Promise<void> {
  const orderId = crypto.randomUUID(), product = crypto.randomUUID(), variant = crypto.randomUUID(), sku = `r-${product}`;
  const when = new Date(at);
  await withTenant(shopId, async (trx) => {
    await trx('products').insert({ lasyncro_product_id: product, shop_id: shopId, sku, title: 'P', status: 'active', product_type: 'physical' });
    await trx('variants').insert({ lasyncro_variant_id: variant, lasyncro_product_id: product, shop_id: shopId, sku, title: 'V', unit_cost: '1.00', status: 'active' });
    await trx('orders').insert({ lasyncro_order_id: orderId, shop_id: shopId, payment_state, currency: 'USD', total_price: amount, subtotal_price: amount, total_tax: '0.00', order_created_at: when, order_updated_at: when, created_at: when, updated_at: when });
    await trx('order_revenue_units').insert({ lasyncro_revenue_unit_id: crypto.randomUUID(), lasyncro_order_id: orderId, lasyncro_product_id: product, lasyncro_variant_id: variant, sku, title: 'U', quantity: 1, unit_price: amount, line_total: amount, estimated_unit_cost: '1.00', created_at: when, updated_at: when });
  });
}
const project = (shopId: number) => withTenant(shopId, (trx) => projectRevenueDaily(trx, String(shopId), 1, new Date()));
const days = async (shopId: number): Promise<Record<string, number>> => Object.fromEntries((await withTenant(shopId, (trx) => trx('revenue_projection_daily').where({ shop_id: shopId })
  .where('gross_revenue', '>', 0).select(trx.raw('revenue_date::text AS day'), 'gross_revenue'))).map((r: { day: string; gross_revenue: string }) => [r.day, Number(r.gross_revenue)]));
const store = (shopId: number, timezone: string | null, timezone_source = 'shopify') => withTenant(shopId, (trx) => trx('shops').where({ id: shopId }).update({ timezone, timezone_source }));
const pulse = async (shopId: number, now: Date) => { const p = await getOverviewPulse(shopId, now); return [p.revenueToday, p.revenueDeltaVsYesterday]; };
const back = async (w: Workspace, timezone: unknown) => { provided.ianaTimezone = timezone; const { session } = await journey(w.domain, w.who); expect(session).not.toBeNull(); return session!; };

// 23:30 on 1 July in UTC is already 2 July in Tokyo.
const NOW = new Date('2026-07-02T12:00:00Z');
const IN_UTC = [7, -33], IN_TOKYO = [47, 47];
async function midnight(shopId: number) {
  await sale(shopId, '2026-07-01T23:30:00Z', '40.00');
  await sale(shopId, '2026-07-02T10:00:00Z', '7.00');
  await sale(shopId, '2026-07-02T10:00:00Z', '500.00', 'unpaid');
  await project(shopId);
}

describe('C3-1: revenue follows the timezone at once', () => {
  it('reconnect with another timezone from Shopify', async () => {
    const w = await installedWorkspace();
    await midnight(w.shopId);
    expect(await pulse(w.shopId, NOW)).toEqual(IN_UTC);
    await fencedUninstall(w);
    await back(w, 'Asia/Tokyo');
    expect(await pulse(w.shopId, NOW)).toEqual(IN_TOKYO);
  });
  it('reconnect that gives the first timezone: unknown before, right after', async () => {
    provided.ianaTimezone = null;
    const w = await installedWorkspace();
    await midnight(w.shopId);
    expect(await pulse(w.shopId, NOW)).toEqual([null, null]);
    await fencedUninstall(w);
    await back(w, 'Asia/Tokyo');
    expect(await pulse(w.shopId, NOW)).toEqual(IN_TOKYO);
  });
  it('reconnect keeps what the merchant chose, and its revenue', async () => {
    const w = await installedWorkspace();
    await store(w.shopId, 'UTC', 'manual');
    await midnight(w.shopId);
    await fencedUninstall(w);
    await back(w, 'Asia/Tokyo');
    expect(await pulse(w.shopId, NOW)).toEqual(IN_UTC);
  });
  it('reinstall after an erasure: only new sales, on the new clock', async () => {
    const w = await installedWorkspace();
    await midnight(w.shopId);
    await erase(w);
    await back(w, 'Asia/Tokyo');
    expect(await pulse(w.shopId, NOW)).toEqual([0, 0]);
    await sale(w.shopId, '2026-07-01T23:30:00Z', '40.00');
    expect(await pulse(w.shopId, NOW)).toEqual([40, 40]);
  });
  it('the setting: Overview and the stored days change together', async () => {
    const w = await installedWorkspace();
    await midnight(w.shopId);
    await fencedUninstall(w);
    const { token } = await back(w, 'UTC');
    const res = await request(app).patch('/api/v1/settings/shop/timezone').set('Authorization', `Bearer ${token}`).send({ timezone: 'Asia/Tokyo' });
    expect(res.status).toBe(200);
    expect(await pulse(w.shopId, NOW)).toEqual(IN_TOKYO);
    expect(await days(w.shopId)).toEqual({ '2026-07-02': 47 });
  });
  it('reads that overlap a change show one timezone or the other, never a mix', async () => {
    const w = await installedWorkspace();
    await midnight(w.shopId);
    // Held open: a reader still sees the old timezone, with its own revenue.
    const change = await admin.transaction();
    await change('shops').where({ id: w.shopId }).update({ timezone: 'Asia/Tokyo' });
    expect(await pulse(w.shopId, NOW)).toEqual(IN_UTC);
    await change.commit();
    expect(await pulse(w.shopId, NOW)).toEqual(IN_TOKYO);

    const seen: unknown[] = [];
    let changing = true;
    const readers = [0, 1, 2].map(async () => { while (changing) seen.push(await pulse(w.shopId, NOW)); });
    for (let i = 0; i < 30; i += 1) await admin('shops').where({ id: w.shopId }).update({ timezone: i % 2 ? 'Asia/Tokyo' : 'UTC' });
    changing = false;
    await Promise.all(readers);
    const answers = new Set(seen.map((s) => JSON.stringify(s)));
    expect([...answers].filter((a) => a !== JSON.stringify(IN_UTC) && a !== JSON.stringify(IN_TOKYO))).toEqual([]);
    expect(answers.size).toBe(2);
  });
  it('without a readable timezone: unknown, never zero; back again: right at once', async () => {
    const w = await installedWorkspace();
    await midnight(w.shopId);
    for (const zone of [null, 'Mars/Base', 'CET']) {
      await store(w.shopId, zone);
      expect(await pulse(w.shopId, NOW)).toEqual([null, null]);
    }
    await store(w.shopId, 'Asia/Tokyo');
    expect(await pulse(w.shopId, NOW)).toEqual(IN_TOKYO);
  });
  it('another shop\'s sales and timezone never count', async () => {
    const a = await installedWorkspace(), b = await installedWorkspace();
    await midnight(a.shopId);
    await sale(b.shopId, '2026-07-02T10:00:00Z', '900.00');
    await store(b.shopId, 'Asia/Tokyo');
    expect(await pulse(a.shopId, NOW)).toEqual(IN_UTC);
    expect(await pulse(b.shopId, NOW)).toEqual([900, 900]);
  });
});

describe('C3-2: the Shop Clock says which day a sale is on', () => {
  it.each([
    ['Europe/Stockholm', '2026-10-25T12:00:00Z', 25],
    ['Europe/Stockholm', '2026-03-29T12:00:00Z', 23],
    ['America/New_York', '2026-11-01T12:00:00Z', 25],
    ['Asia/Calcutta', '2026-07-01T12:00:00Z', 24],
    ['US/Eastern', '2026-03-08T12:00:00Z', 23],
    ['Pacific/Kiritimati', '2026-07-01T12:00:00Z', 24],
    // At 00:01 the clocks went back to 23:01: Postgres puts the repeated hour on the day before.
    ['America/St_Johns', '2006-10-29T12:00:00Z', 25],
  ])('%s on %s: Overview and the stored days have the same edges', async (zone, noon, hours) => {
    const w = await installedWorkspace();
    await store(w.shopId, zone);
    const now = new Date(noon), day = readShopDay(zone, now)!;
    expect((day.end.getTime() - day.start.getTime()) / 3_600_000).toBeCloseTo(hours, 5);
    await sale(w.shopId, new Date(day.start.getTime() - 1000), '1.00');
    await sale(w.shopId, day.start, '10.00');
    // Inside the hour that the clocks may repeat after midnight.
    await sale(w.shopId, new Date(day.start.getTime() + 30 * 60_000), '100.00');
    await sale(w.shopId, new Date(day.end.getTime() - 1000), '1000.00');
    await sale(w.shopId, day.end, '10000.00');
    await project(w.shopId);
    const date = readShopDate(zone, now)!;
    const on = (offset: number) => new Date(Date.parse(`${date}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
    expect(await days(w.shopId)).toEqual({ [on(-1)]: 1, [date]: 1110, [on(1)]: 10000 });
    expect(await pulse(w.shopId, now)).toEqual([1110, 1109]);
  });
});

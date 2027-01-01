// tests/integration/settings/shop-timezone-p6b-c2.test.ts
//
// MAP-05 P6-B C2: one authority for the shop's timezone (T1 to T7 of the audit). Real app, real middleware, disposable Postgres.
import crypto from 'crypto';
import type { Knex } from 'knex';
import knexFactory from 'knex';
import request from 'supertest';

import { createApp } from 'api-src/bootstrap/express';
import db, { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { transitionShopSubscription } from 'api-src/services/billing/subscriptionTransition.service';
import { generateDisplayToken } from 'api-src/services/wms/wmsAnalytics.service';
import { getOverviewPulse } from 'api-src/services/overview-ft2/overviewPulse.resolver';
import { projectRevenueDaily } from 'api-src/projections/orderRevenueDailyProjection';
import { readShopDay, readShopPeriod, shopTimezoneNames } from 'api-src/services/shop/shopClock.service';
import { issueTestToken } from '../../unit/helpers/auth';

jest.setTimeout(60000);
const app = createApp();
type Tier = 'starter' | 'core' | 'growth' | 'scale';
type Role = 'owner' | 'admin' | 'operator';
interface Shop { shopId: number; userId: number }

const migrator = knexFactory({ client: 'pg', pool: { min: 0, max: 1 }, connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD } });
afterAll(async () => { await migrator.destroy(); await db.destroy(); });

async function createShop(): Promise<Shop> {
  const unique = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `zone-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });
  const userId = await withTenant(shopId, async (trx) => {
    const [row] = await trx('users').insert({ shop_id: shopId, email: `zone-${unique}@test.example`, password_hash: 'not-a-real-hash', first_name: 'Owner', role: 'owner' }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: row.id, role: 'owner' });
    await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: row.id, phase: 'FT2', since: new Date(), last_event_id: crypto.randomUUID() });
    return row.id as number;
  });
  return { shopId, userId };
}
async function as({ shopId, userId }: Shop, tier: Tier, role: Role = 'owner'): Promise<string> {
  await withTenant(shopId, async (trx) => {
    await transitionShopSubscription({ shopId, to: { tier, status: 'active', billingProvider: 'shopify' }, source: 'shop_timezone_test', reason: 'test_tier_fixture', actorType: 'shopify', actingProvider: 'shopify' }, trx);
    await trx('shop_memberships').where({ shop_id: shopId, user_id: userId }).update({ role });
  });
  return issueTestToken({ userId, shopId, tier, roles: [role] });
}
const URL = '/api/v1/settings/shop/timezone';
const get = (token: string, url: string) => request(app).get(url).set('Authorization', `Bearer ${token}`);
const save = (token: string, timezone: unknown) => request(app).patch(URL).set('Authorization', `Bearer ${token}`).send({ timezone });
const store = (shopId: number, timezone: string | null, timezone_source = 'shopify') => withTenant(shopId, (trx) => trx('shops').where({ id: shopId }).update({ timezone, timezone_source }));
const stored = (shopId: number) => withTenant(shopId, (trx) => trx('shops').where({ id: shopId }).first('timezone', 'timezone_source'));
const exportCsv = (token: string, path: string, filters: object = {}) => request(app).post(`/api/v1/exports/${path}`).set('Authorization', `Bearer ${token}`).send({ format: 'csv', filters });

async function shipped(shopId: number, shipped_at: Date): Promise<string> {
  const id = crypto.randomUUID();
  await withTenant(shopId, async (trx) => {
    await trx('orders').insert({ lasyncro_order_id: id, shop_id: shopId, currency: 'USD', total_price: '10.00', subtotal_price: '10.00', total_tax: '0.00', order_created_at: shipped_at, order_updated_at: shipped_at, created_at: shipped_at, updated_at: shipped_at });
    await trx('order_warehouse_status').insert({ lasyncro_order_id: id, status: 'shipped', status_updated_at: new Date(), packed_at: shipped_at, shipped_at });
  });
  return id;
}
async function sale(shopId: number, at: Date, amount: string): Promise<void> {
  const orderId = crypto.randomUUID(), product = crypto.randomUUID(), variant = crypto.randomUUID(), sku = `z-${product}`;
  await withTenant(shopId, async (trx) => {
    await trx('products').insert({ lasyncro_product_id: product, shop_id: shopId, sku, title: 'P', status: 'active', product_type: 'physical' });
    await trx('variants').insert({ lasyncro_variant_id: variant, lasyncro_product_id: product, shop_id: shopId, sku, title: 'V', unit_cost: '1.00', status: 'active' });
    await trx('orders').insert({ lasyncro_order_id: orderId, shop_id: shopId, payment_state: 'paid', currency: 'USD', total_price: amount, subtotal_price: amount, total_tax: '0.00', order_created_at: at, order_updated_at: at, created_at: at, updated_at: at });
    await trx('order_revenue_units').insert({ lasyncro_revenue_unit_id: crypto.randomUUID(), lasyncro_order_id: orderId, lasyncro_product_id: product, lasyncro_variant_id: variant, sku, title: 'U', quantity: 1, unit_price: amount, line_total: amount, estimated_unit_cost: '1.00', created_at: at, updated_at: at });
  });
}
const project = (shopId: number) => withTenant(shopId, (trx) => projectRevenueDaily(trx, String(shopId), 1, new Date()));
const revenue = async (shopId: number): Promise<Record<string, string>> => Object.fromEntries((await withTenant(shopId, (trx) => trx('revenue_projection_daily').where({ shop_id: shopId })
  .where('gross_revenue', '>', 0).select(trx.raw('revenue_date::text AS day'), 'gross_revenue'))).map((r: { day: string; gross_revenue: string }) => [r.day, r.gross_revenue]));

describe('T3: Postgres reads every name as the server does', () => {
  it('accepts each offered name, with the same wall time in January and July', async () => {
    const wrong: string[] = [];
    await systemTransaction(async (trx) => {
      for (const at of ['2026-01-15T12:00:00Z', '2026-07-15T12:00:00Z']) {
        const { rows } = await trx.raw(`SELECT n, to_char(?::timestamptz AT TIME ZONE n, 'YYYY-MM-DD HH24:MI:SS') AS t FROM unnest(?::text[]) n`, [at, shopTimezoneNames()]);
        for (const { n, t } of rows) if (new Intl.DateTimeFormat('sv-SE', { timeZone: n, dateStyle: 'short', timeStyle: 'medium' }).format(new Date(at)) !== t) wrong.push(n);
      }
    });
    expect(wrong).toEqual([]);
  });
});

describe('T2 and T6: the setting', () => {
  let shop: Shop;
  beforeAll(async () => { shop = await createShop(); });
  it('a new shop has no timezone, and says so', async () => {
    expect(await stored(shop.shopId)).toEqual({ timezone: null, timezone_source: 'shopify' });
    const res = await get(await as(shop, 'starter'), URL);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ timezone: null, timezone_source: 'shopify', timezone_status: 'missing' });
  });
  it.each(['+02:00', 'CET', 'EST', 'GMT+2', 'Mars/Base', '', null])('refuses %p and changes nothing', async (name) => {
    expect((await save(await as(shop, 'starter'), name)).status).toBe(400);
    expect(await stored(shop.shopId)).toEqual({ timezone: null, timezone_source: 'shopify' });
  });
  it.each(['starter', 'core', 'growth', 'scale'] as const)('%s: owner and admin read and set it, an operator does neither', async (tier) => {
    for (const role of ['owner', 'admin'] as const) {
      await store(shop.shopId, null);
      const token = await as(shop, tier, role);
      expect((await get(token, URL)).body.timezone_status).toBe('missing');
      const res = await save(token, 'Asia/Calcutta');
      expect([res.status, res.body]).toEqual([200, { timezone: 'Asia/Kolkata', timezone_source: 'manual', timezone_status: 'configured' }]);
      expect((await get(token, URL)).body.timezone_status).toBe('configured');
    }
    const operator = await as(shop, tier, 'operator');
    expect([(await get(operator, URL)).status, (await save(operator, 'UTC')).status]).toEqual([403, 403]);
  });
  it('names a stored value that cannot be read, and accepts real UTC', async () => {
    const token = await as(shop, 'core');
    await store(shop.shopId, 'CET', 'manual');
    expect((await get(token, URL)).body).toMatchObject({ timezone: null, timezone_status: 'invalid' });
    expect((await save(token, 'UTC')).body).toMatchObject({ timezone: 'UTC', timezone_status: 'configured' });
    expect((await get(token, URL)).body).toMatchObject({ timezone: 'UTC', timezone_status: 'configured' });
  });
  it('offers the names, and the device\'s own by its current name; never the server\'s', async () => {
    const body = (await get(await as(shop, 'core'), `${URL}?options=1&device=Asia/Calcutta`)).body;
    expect(body.options).toEqual(shopTimezoneNames());
    expect(body.device_timezone).toBe('Asia/Kolkata');
    expect(body).not.toHaveProperty('detected_default');
    expect((await get(await as(shop, 'core'), `${URL}?options=1&device=CET`)).body.device_timezone).toBeNull();
  });
});

describe('T4: the same departures on every surface', () => {
  it.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Europe/Stockholm'])('%s: just either side of midnight, Monday and the first of the month', async (zone) => {
    const shop = await createShop();
    await store(shop.shopId, zone, 'manual');
    const token = await as(shop, 'growth');
    const edges = (['today', 'week', 'month'] as const).map((period) => readShopPeriod(zone, period)!.start.getTime());
    const times = [...new Set(edges)].flatMap((edge) => [edge, edge - 1000]);
    const orders: { id: string; at: number }[] = [];
    for (const at of times) orders.push({ id: await shipped(shop.shopId, new Date(at)), at });
    for (const [i, period] of (['today', 'week', 'month'] as const).entries()) {
      const expected = orders.filter((o) => o.at >= edges[i]).map((o) => o.id).sort();
      const res = await get(token, `/api/v1/orders/outbound?period=${period}&limit=100`);
      expect(res.body.orders.map((o: { lasyncro_order_id: string }) => o.lasyncro_order_id).sort()).toEqual(expected);
      expect(res.body.total).toBe(expected.length);
      const file = await exportCsv(token, 'orders/outbound', { period });
      expect(file.text.trim().split('\n').length - 1).toBe(expected.length);
    }
    const today = orders.filter((o) => o.at >= edges[0]).length;
    expect((await get(token, '/api/v1/wms/live-activity')).body.shippedToday).toBe(today);
    expect((await get(token, '/api/v1/wms/analytics/live')).body.shipped_via_wms).toBe(today);
    const { raw, hash } = generateDisplayToken(shop.shopId);
    await withTenant(shop.shopId, (trx) => trx('shop_display_tokens').insert({ shop_id: shop.shopId, token_hash: hash, label: 'TV' }));
    expect((await request(app).get('/api/v1/wms/analytics/display').query({ token: raw })).body.live.shipped_via_wms).toBe(today);
  });
});

describe('T5: work goes on without a timezone', () => {
  it.each([['missing', null], ['refused by Postgres', 'Mars/Base'], ['ambiguous', 'CET']])('%s: no failure, no figure of another day', async (_name, zone) => {
    const shop = await createShop();
    await store(shop.shopId, zone, zone ? 'manual' : 'shopify');
    const token = await as(shop, 'growth');
    const at = new Date('2026-07-01T10:20:30Z');
    await shipped(shop.shopId, at);
    await sale(shop.shopId, new Date(), '40.00');
    await project(shop.shopId);
    for (const period of ['today', 'week', 'month']) {
      const res = await get(token, `/api/v1/orders/outbound?period=${period}`);
      expect([res.status, res.body]).toEqual([200, expect.objectContaining({ orders: [], total: null, summary: null, period_unavailable: 'shop_timezone' })]);
      expect((await exportCsv(token, 'orders/outbound', { period })).body).toMatchObject({ error: 'SHOP_TIMEZONE_REQUIRED' });
    }
    const all = await get(token, '/api/v1/orders/outbound?period=all');
    expect([all.status, all.body.total, all.body.summary.shipped_count]).toEqual([200, 1, 1]);
    const file = await exportCsv(token, 'orders/outbound');
    expect([file.status, file.text]).toEqual([200, expect.stringContaining('shipped_at_utc')]);
    expect(file.text).toContain('2026-07-01 10:20:30');
    expect((await exportCsv(token, 'orders')).text).toContain('created_at_utc');
    expect((await exportCsv(token, 'returns')).text).toContain('created_at_utc');
    expect((await exportCsv(token, 'orders', { columns: ['order_id', 'created_at'] })).text.split('\n')[0]).toBe('order_id,created_at_utc');
    expect(await getOverviewPulse(shop.shopId)).toMatchObject({ revenueToday: null, revenueDeltaVsYesterday: null });
    expect((await get(token, '/api/v1/wms/live-activity')).body.shippedToday).toBeNull();
  });
  it('a stored older name works everywhere', async () => {
    const shop = await createShop();
    await store(shop.shopId, 'Asia/Calcutta', 'manual');
    const token = await as(shop, 'growth');
    await shipped(shop.shopId, new Date());
    await sale(shop.shopId, new Date('2026-07-01T20:00:00Z'), '40.00');
    await project(shop.shopId);
    expect(await revenue(shop.shopId)).toEqual({ '2026-07-02': '40.00' });
    expect((await get(token, '/api/v1/orders/outbound?period=today')).body.total).toBe(1);
    expect((await get(token, '/api/v1/wms/live-activity')).body.shippedToday).toBe(1);
    const file = await exportCsv(token, 'orders');
    expect(file.text.split('\n')[0]).toMatch(/(^|,)created_at(,|$)/);
    expect(file.text).toContain('2026-07-02 01:30:00');
  });
});

describe('revenue days after a change of timezone', () => {
  it('moves each sale to its new day at once, and counts none twice', async () => {
    const shop = await createShop();
    await store(shop.shopId, 'UTC', 'manual');
    const token = await as(shop, 'growth');
    await sale(shop.shopId, new Date('2026-07-01T23:30:00Z'), '40.00');
    await sale(shop.shopId, new Date('2026-07-05T12:00:00Z'), '7.00');
    // A day from before the orders that are kept: no order explains it, so it is left alone.
    await withTenant(shop.shopId, (trx) => trx('revenue_projection_daily').insert({ shop_id: shop.shopId, revenue_date: '2026-01-10', gross_revenue: '99.00', order_count: 1, at_risk_revenue: 0, evaluated_at: new Date() }));
    await project(shop.shopId);
    expect(await revenue(shop.shopId)).toEqual({ '2026-01-10': '99.00', '2026-07-01': '40.00', '2026-07-05': '7.00' });
    expect((await save(token, 'Asia/Tokyo')).status).toBe(200);
    expect(await revenue(shop.shopId)).toEqual({ '2026-01-10': '99.00', '2026-07-02': '40.00', '2026-07-05': '7.00' });
    await store(shop.shopId, 'America/Los_Angeles', 'manual'); // a change that is not made on the settings page
    await project(shop.shopId);
    expect(await revenue(shop.shopId)).toEqual({ '2026-01-10': '99.00', '2026-07-01': '40.00', '2026-07-05': '7.00' });
  });
  it('today\'s revenue is of the shop\'s day', async () => {
    const shop = await createShop();
    await store(shop.shopId, 'Pacific/Kiritimati', 'manual');
    const day = readShopDay('Pacific/Kiritimati')!;
    await sale(shop.shopId, new Date(day.start), '40.00');
    await sale(shop.shopId, new Date(day.start.getTime() - 1000), '10.00');
    await project(shop.shopId);
    expect(await getOverviewPulse(shop.shopId)).toMatchObject({ revenueToday: 40, revenueDeltaVsYesterday: 30 });
  });
});

describe('T7: migration 0301', () => {
  const load = () => require('../../../apps/backend/migrations/20270125120000_0301_shop_timezone_authority') as { up(k: Knex): Promise<void>; down(k: Knex): Promise<void> };
  /** Everything here is undone: the schema of the shared test database stays as it is. */
  async function inside(work: (trx: Knex.Transaction) => Promise<void>) {
    const undo = new Error('undo');
    await migrator.transaction(async (trx) => { await work(trx); throw undo; }).catch((error) => { if (error !== undo) throw error; });
  }
  const column = async (trx: Knex.Transaction) => (await trx.raw(`SELECT is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'shops' AND column_name = 'timezone'`)).rows[0];
  const force = async (trx: Knex.Transaction) => (await trx.raw(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.shops'::regclass`)).rows[0];
  const noneMissing = (trx: Knex.Transaction) => trx('shops').whereNull('timezone').update({ timezone: 'Europe/Oslo' });

  it('down, seeded rows, and up again', async () => {
    const ids: number[] = [];
    for (let i = 0; i < 6; i += 1) ids.push((await createShop()).shopId);
    await inside(async (trx) => {
      await noneMissing(trx);
      await load().down(trx);
      expect(await column(trx)).toEqual({ is_nullable: 'NO', column_default: expect.stringContaining('UTC') });
      const rows: [string, string][] = [['UTC', 'shopify'], ['UTC', 'manual'], ['Asia/Calcutta', 'shopify'], ['Europe/Kiev', 'manual'], ['Europe/Stockholm', 'shopify'], ['CET', 'manual']];
      for (const [i, [timezone, timezone_source]] of rows.entries()) await trx('shops').where({ id: ids[i] }).update({ timezone, timezone_source });
      await load().up(trx);
      expect(await column(trx)).toEqual({ is_nullable: 'YES', column_default: null });
      expect(await force(trx)).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
      const after = await trx('shops').whereIn('id', ids).orderBy('id').select('timezone', 'timezone_source');
      expect(after.map((r) => [r.timezone, r.timezone_source])).toEqual([
        [null, 'shopify'], ['UTC', 'manual'], ['Asia/Kolkata', 'shopify'], ['Europe/Kyiv', 'manual'], ['Europe/Stockholm', 'shopify'], ['CET', 'manual']]);
    });
  });
  it('down refuses while a shop has no timezone, and changes nothing', async () => {
    const { shopId } = await createShop();
    await inside(async (trx) => { await expect(load().down(trx)).rejects.toThrow('0301 down refused'); });
    expect(await stored(shopId)).toMatchObject({ timezone: null });
  });
  it('normalizes the same names as the server', async () => {
    const { LEGACY_ZONE_NAMES } = require('../../../apps/backend/migrations/20270125120000_0301_shop_timezone_authority');
    const { resolveShopTimezone } = require('api-src/services/shop/shopClock.service');
    for (const [older, current] of Object.entries(LEGACY_ZONE_NAMES)) expect([older, resolveShopTimezone(older)]).toEqual([older, current]);
  });
});

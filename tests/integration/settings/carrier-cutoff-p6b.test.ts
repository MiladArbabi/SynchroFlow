// tests/integration/settings/carrier-cutoff-p6b.test.ts
//
// MAP-05 P6-B — the one daily carrier cutoff.
// Configuration: GET/PATCH /api/v1/settings/shop/carrier-cutoff, owner/admin (wms:settings:write) from Core.
// Intelligence:  the countdown in GET /api/v1/wms/live-activity, from Growth.
// Real app, real middleware, disposable Postgres. The plan is the authoritative subscription row, never the token.

import crypto from 'crypto';
import request from 'supertest';

import { createApp } from 'api-src/bootstrap/express';
import { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { transitionShopSubscription } from 'api-src/services/billing/subscriptionTransition.service';
import { getLiveCapacity } from 'api-src/services/wms/wmsAnalytics.service';
import { issueTestToken } from '../../unit/helpers/auth';

jest.setTimeout(60000);
const app = createApp();
type Tier = 'starter' | 'core' | 'growth';
type Role = 'owner' | 'admin' | 'operator';
interface Shop { shopId: number; userId: number }

async function createShop(): Promise<Shop> {
  const unique = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `cutoff-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });
  const userId = await withTenant(shopId, async (trx) => {
    const [row] = await trx('users').insert({ shop_id: shopId, email: `cutoff-${unique}@test.example`, password_hash: 'not-a-real-hash', first_name: 'Owner', role: 'owner' }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: row.id, role: 'owner' });
    await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: row.id, phase: 'FT2', since: new Date(), last_event_id: crypto.randomUUID() });
    return row.id as number;
  });
  return { shopId, userId };
}

async function as({ shopId, userId }: Shop, tier: Tier, role: Role = 'owner'): Promise<string> {
  await withTenant(shopId, async (trx) => {
    await transitionShopSubscription({ shopId, to: { tier, status: 'active', billingProvider: 'shopify' }, source: 'carrier_cutoff_test', reason: 'test_tier_fixture', actorType: 'shopify', actingProvider: 'shopify' }, trx);
    await trx('shop_memberships').where({ shop_id: shopId, user_id: userId }).update({ role });
  });
  return issueTestToken({ userId, shopId, tier, roles: [role] });
}
const URL = '/api/v1/settings/shop/carrier-cutoff';
const read = (token: string) => request(app).get(URL).set('Authorization', `Bearer ${token}`);
const save = (token: string, body: object) => request(app).patch(URL).set('Authorization', `Bearer ${token}`).send(body);
const live = (token: string) => request(app).get('/api/v1/wms/live-activity').set('Authorization', `Bearer ${token}`);
const stored = (shopId: number) => withTenant(shopId, (trx) => trx('shop_operational_settings').where({ shop_id: shopId }).first());
const setZone = (shopId: number, timezone: string) => withTenant(shopId, (trx) => trx('shops').where({ id: shopId }).update({ timezone, timezone_source: 'manual' }));

let shop: Shop;
beforeAll(async () => { shop = await createShop(); await setZone(shop.shopId, 'Europe/Stockholm'); });

describe('configuration', () => {
  it.each(['owner', 'admin'] as const)('Core %s reads, saves and clears the cutoff in the one existing column', async (role) => {
    const token = await as(shop, 'core', role);
    const saved = await save(token, { daily_cpt_local: '16:30' });
    expect(saved.status).toBe(200);
    expect((await read(token)).body).toEqual({ daily_cpt_local: '16:30', timezone: 'Europe/Stockholm' });
    expect(String((await stored(shop.shopId)).daily_cpt_local)).toMatch(/^16:30/);
    expect((await save(token, { daily_cpt_local: null })).status).toBe(200);
    expect((await read(token)).body.daily_cpt_local).toBeNull();
  });
  it('leaves the other operational settings alone', async () => {
    const token = await as(shop, 'core');
    await withTenant(shop.shopId, (trx) => trx('shop_operational_settings').where({ shop_id: shop.shopId }).update({ fulfillment_sla_hours: 36 }));
    expect((await save(token, { daily_cpt_local: '15:00', fulfillment_sla_hours: 1 })).status).toBe(200);
    expect(Number((await stored(shop.shopId)).fulfillment_sla_hours)).toBe(36);
  });
  it('Basic is refused by the plan, for reading and saving', async () => {
    const token = await as(shop, 'starter');
    for (const res of [await read(token), await save(token, { daily_cpt_local: '10:00' })]) {
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ error: 'COMMERCIAL_ACCESS_DENIED', requiredTier: 'core' });
    }
    expect(String((await stored(shop.shopId)).daily_cpt_local)).toMatch(/^15:00/);
  });
  it('an operator is refused by the role on a plan that includes it', async () => {
    const token = await as(shop, 'growth', 'operator');
    for (const res of [await read(token), await save(token, { daily_cpt_local: '10:00' })]) {
      expect(res.status).toBe(403);
      expect(res.body.error).not.toBe('COMMERCIAL_ACCESS_DENIED');
    }
  });
  it('without a sign-in nothing is answered', async () => {
    expect((await request(app).get(URL)).status).toBe(401);
  });
  it.each(['24:00', '99:99', '16:60', '9:00', '16:00:00', '', 1600, undefined])('refuses %p', async (value) => {
    const token = await as(shop, 'core');
    expect((await save(token, { daily_cpt_local: value })).status).toBe(400);
    expect(String((await stored(shop.shopId)).daily_cpt_local)).toMatch(/^15:00/);
  });
  it('stays inside the shop', async () => {
    const other = await createShop();
    expect((await read(await as(other, 'core'))).body.daily_cpt_local).toBeNull();
  });
});

describe('the countdown on Overview', () => {
  it('is refused below Growth', async () => {
    const res = await live(await as(shop, 'core'));
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: 'COMMERCIAL_ACCESS_DENIED', requiredTier: 'growth' });
  });
  it('says upcoming with the minutes left, passed, unset and unknown apart', async () => {
    const token = await as(shop, 'growth');
    const state = async () => (await live(token)).body.carrierCutoff;
    // A zone where the clock is far from both ends of the day, so that an hour either way stays on the same day.
    const hourUtc = new Date().getUTCHours();
    // Places without a clock change, from 11 hours behind UTC to 12 ahead: a fixed offset is not a shop timezone (TZ-2).
    const places = ['Pacific/Pago_Pago', 'Pacific/Honolulu', 'Pacific/Gambier', 'Pacific/Pitcairn', 'America/Phoenix', 'America/Costa_Rica', 'America/Bogota',
      'America/Puerto_Rico', 'America/Argentina/Buenos_Aires', 'America/Noronha', 'Atlantic/Cape_Verde', 'UTC', 'Africa/Lagos', 'Africa/Johannesburg',
      'Africa/Nairobi', 'Asia/Dubai', 'Asia/Karachi', 'Asia/Dhaka', 'Asia/Bangkok', 'Asia/Singapore', 'Asia/Tokyo', 'Australia/Brisbane', 'Pacific/Guadalcanal', 'Pacific/Tarawa'];
    await setZone(shop.shopId, places[23 - hourUtc]);
    await save(token, { daily_cpt_local: '15:30' });
    const upcoming = await state();
    expect(upcoming).toMatchObject({ state: 'upcoming', local_time: '15:30' });
    expect(upcoming.minutes_left).toBeGreaterThan(140);
    expect(upcoming.minutes_left).toBeLessThanOrEqual(210);
    await save(token, { daily_cpt_local: '10:00' });
    expect(await state()).toEqual({ state: 'passed', local_time: '10:00', minutes_left: null });
    await setZone(shop.shopId, 'Mars/Olympus');
    expect(await state()).toEqual({ state: 'unknown', local_time: '10:00', minutes_left: null });
    await save(token, { daily_cpt_local: null });
    expect(await state()).toEqual({ state: 'unset', local_time: null, minutes_left: null });
  });
});

describe('required UPH', () => {
  it('gives no required rate and no on-track judgement, and no cutoff it cannot place in time', async () => {
    const token = await as(shop, 'growth');
    await setZone(shop.shopId, 'Mars/Olympus');
    await save(token, { daily_cpt_local: '23:59' });
    const capacity = await withTenant(shop.shopId, (trx) => getLiveCapacity(shop.shopId, trx as never));
    expect(capacity).toMatchObject({ required_uph: null, on_track: null, cpt_local: null, hours_to_cpt: null });
  });
  it('also with open orders, somebody on shift and a cutoff ahead', async () => {
    const busy = await createShop();
    await setZone(busy.shopId, 'UTC');
    const token = await as(busy, 'growth');
    await save(token, { daily_cpt_local: '23:59' });
    const at = new Date();
    await withTenant(busy.shopId, async (trx) => {
      await trx('operator_schedules').insert([0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ shop_id: busy.shopId, user_id: busy.userId, weekday, start_time: '00:00', end_time: '23:59', effective_from: '2026-01-01' })));
      const id = crypto.randomUUID();
      await trx('orders').insert({ lasyncro_order_id: id, shop_id: busy.shopId, currency: 'USD', total_price: '0.00', subtotal_price: '0.00', total_tax: '0.00', order_created_at: at, order_updated_at: at, created_at: at, updated_at: at });
      await trx('order_warehouse_status').insert({ lasyncro_order_id: id, status: 'packed', status_updated_at: at, packed_at: at });
    });
    const capacity = await withTenant(busy.shopId, (trx) => getLiveCapacity(busy.shopId, trx as never));
    expect(capacity.operators_on_shift).toBe(1);
    expect(capacity.unfulfilled_orders).toBe(1);
    expect(capacity.hours_to_cpt).toBeGreaterThan(0);
    // The only open order is packed: nobody has to pick anything for it.
    expect(capacity).toMatchObject({ required_uph: null, on_track: null });
  });
});

describe('one population on every surface', () => {
  it('Warehouse Analytics, the floor display and Overview agree on what left today, what waits for the carrier and the cutoff', async () => {
    const fresh = await createShop();
    await setZone(fresh.shopId, 'Europe/Stockholm');
    const token = await as(fresh, 'growth');
    await save(token, { daily_cpt_local: '23:59' });
    const now = new Date(), lastMonth = new Date(now.getTime() - 30 * 86_400_000);
    const order = (status: string, packed_at: Date | null, shipped_at: Date | null) => withTenant(fresh.shopId, async (trx) => {
      const id = crypto.randomUUID();
      await trx('orders').insert({ lasyncro_order_id: id, shop_id: fresh.shopId, currency: 'USD', total_price: '0.00', subtotal_price: '0.00', total_tax: '0.00',
        order_created_at: lastMonth, order_updated_at: lastMonth, created_at: lastMonth, updated_at: lastMonth });
      await trx('order_warehouse_status').insert({ lasyncro_order_id: id, status, status_updated_at: now, packed_at, shipped_at });
    });
    await order('packed', now, null);
    await order('packed', now, null);
    await order('shipped', now, now);
    // Left last month; its row changed today. It did not leave today.
    await order('shipped', lastMonth, lastMonth);
    // Two order lines, twenty units, four of them picked: progress is in units.
    await withTenant(fresh.shopId, (trx) => trx('pick_batches').insert({ pick_batch_id: crypto.randomUUID(), shop_id: fresh.shopId, status: 'picking', release_trigger: 'manual', max_line_items: 10, total_line_items: 2, total_units: 20, units_picked: 4, released_at: now, picked_by: fresh.userId, pick_last_activity_at: now }));
    const overview = (await live(token)).body;
    expect(overview.activeBatches).toHaveLength(1);
    expect(overview.activeBatches[0]).toMatchObject({ status: 'picking', units_picked: 4, total_units: 20 });
    const analytics = (await request(app).get('/api/v1/wms/analytics/live').set('Authorization', `Bearer ${token}`)).body;
    expect(overview).toMatchObject({ packedNotShipped: 2, shippedToday: 1 });
    expect(analytics.pipeline.ship_ready).toBe(overview.packedNotShipped);
    expect(analytics.shipped_via_wms).toBe(overview.shippedToday);
    expect(analytics.cpt_local.slice(0, 5)).toBe(overview.carrierCutoff.local_time);
    expect(Math.abs(Math.round(analytics.hours_to_cpt * 60) - overview.carrierCutoff.minutes_left)).toBeLessThanOrEqual(1);
  });
});

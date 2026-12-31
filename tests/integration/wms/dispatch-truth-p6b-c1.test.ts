// tests/integration/wms/dispatch-truth-p6b-c1.test.ts
//
// MAP-05 P6-B C1 (PB-2, PB-7): what left today, what waits for the carrier and the shop day, on Overview, Warehouse Analytics,
// the Floor Display and Order Detail. Real app, real middleware, disposable Postgres.

import crypto from 'crypto';
import request from 'supertest';

import { createApp } from 'api-src/bootstrap/express';
import { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { transitionShopSubscription } from 'api-src/services/billing/subscriptionTransition.service';
import { generateDisplayToken } from 'api-src/services/wms/wmsAnalytics.service';
import { issueTestToken } from '../../unit/helpers/auth';

jest.setTimeout(60000);
const app = createApp();
type Tier = 'starter' | 'core' | 'growth' | 'scale';
type Role = 'owner' | 'admin' | 'operator';
interface Shop { shopId: number; userId: number }

async function createShop(): Promise<Shop> {
  const unique = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `dispatch-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });
  const userId = await withTenant(shopId, async (trx) => {
    const [row] = await trx('users').insert({ shop_id: shopId, email: `dispatch-${unique}@test.example`, password_hash: 'not-a-real-hash', first_name: 'Owner', role: 'owner' }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: row.id, role: 'owner' });
    await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: row.id, phase: 'FT2', since: new Date(), last_event_id: crypto.randomUUID() });
    return row.id as number;
  });
  return { shopId, userId };
}

async function as({ shopId, userId }: Shop, tier: Tier, role: Role = 'owner'): Promise<string> {
  await withTenant(shopId, async (trx) => {
    await transitionShopSubscription({ shopId, to: { tier, status: 'active', billingProvider: 'shopify' }, source: 'dispatch_truth_test', reason: 'test_tier_fixture', actorType: 'shopify', actingProvider: 'shopify' }, trx);
    await trx('shop_memberships').where({ shop_id: shopId, user_id: userId }).update({ role });
  });
  return issueTestToken({ userId, shopId, tier, roles: [role] });
}
const URL = '/api/v1/settings/shop/carrier-cutoff';
const save = (token: string, body: object) => request(app).patch(URL).set('Authorization', `Bearer ${token}`).send(body);
const live = (token: string) => request(app).get('/api/v1/wms/live-activity').set('Authorization', `Bearer ${token}`);
const setZone = (shopId: number, timezone: string) => withTenant(shopId, (trx) => trx('shops').where({ id: shopId }).update({ timezone, timezone_source: 'manual' }));

const analytics = (token: string) => request(app).get('/api/v1/wms/analytics/live').set('Authorization', `Bearer ${token}`);
async function display(shopId: number) {
  const { raw, hash } = generateDisplayToken(shopId);
  await withTenant(shopId, (trx) => trx('shop_display_tokens').insert({ shop_id: shopId, token_hash: hash, label: 'TV' }));
  return request(app).get('/api/v1/wms/analytics/display').query({ token: raw });
}
const now = new Date(), lastMonth = new Date(now.getTime() - 30 * 86_400_000);
async function order(shopId: number, floor: null | { status: string; packed_at?: Date; shipped_at?: Date }, fulfilled_at?: Date): Promise<string> {
  const id = crypto.randomUUID();
  await withTenant(shopId, async (trx) => {
    await trx('orders').insert({ lasyncro_order_id: id, shop_id: shopId, currency: 'USD', total_price: '0.00', subtotal_price: '0.00', total_tax: '0.00', order_created_at: lastMonth, order_updated_at: lastMonth, created_at: lastMonth, updated_at: lastMonth });
    if (floor) await trx('order_warehouse_status').insert({ lasyncro_order_id: id, status_updated_at: now, ...floor });
    if (fulfilled_at) await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    if (fulfilled_at) await trx('order_fulfillment_status').insert({ lasyncro_fulfillment_id: crypto.randomUUID(), lasyncro_order_id: id, status: 'fulfilled', fulfilled_at, updated_at: now });
  });
  return id;
}
/** Two channels: LaSyncro floor and orders fulfilled elsewhere. */
async function busyShop(): Promise<Shop & { orderId: string }> {
  const shop = await createShop();
  await setZone(shop.shopId, 'Europe/Stockholm');
  const orderId = await order(shop.shopId, { status: 'packed', packed_at: now });
  await order(shop.shopId, { status: 'packed', packed_at: now });
  await order(shop.shopId, { status: 'shipped', packed_at: now, shipped_at: now }, now);
  await order(shop.shopId, { status: 'partially_shipped', packed_at: now, shipped_at: now }); // partly left: once, as departed
  await order(shop.shopId, { status: 'shipped', packed_at: lastMonth, shipped_at: lastMonth }, lastMonth);
  await order(shop.shopId, { status: 'awaiting_pick' });
  await order(shop.shopId, { status: 'picking' });
  await order(shop.shopId, { status: 'packing' });
  for (let i = 0; i < 3; i += 1) await order(shop.shopId, null, now); // fulfilled elsewhere
  return { ...shop, orderId };
}

describe('mixed channels and a partly dispatched order', () => {
  let shop: Shop;
  beforeAll(async () => { shop = await busyShop(); });
  it('counts all channels and LaSyncro departures apart, and packed orders only as waiting', async () => {
    const body = (await analytics(await as(shop, 'growth'))).body;
    expect(body).toMatchObject({ shipped_today: 4, shipped_via_wms: 2, awaiting_handover: 2, unfulfilled_orders: 5 });
  });
  it.each(['core', 'growth', 'scale'] as const)('%s reads the same figures in Warehouse Analytics', async (tier) => {
    const res = await analytics(await as(shop, tier));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ shipped_today: 4, shipped_via_wms: 2, awaiting_handover: 2 });
  });
  it('Basic is refused both; Core is refused the live map', async () => {
    const basic = await as(shop, 'starter');
    expect([(await analytics(basic)).status, (await live(basic)).status]).toEqual([403, 403]);
    expect((await live(await as(shop, 'core'))).status).toBe(403);
  });
  it.each(['growth', 'scale'] as const)('%s: Overview has the same departures and the same orders waiting', async (tier) => {
    expect((await live(await as(shop, tier))).body).toMatchObject({ shippedToday: 2, packedNotShipped: 2 });
  });
  it('the display gets the same answer', async () => {
    await as(shop, 'growth');
    const res = await display(shop.shopId);
    expect(res.status).toBe(200);
    expect(res.body.live).toMatchObject({ shipped_via_wms: 2, awaiting_handover: 2, carrier_cutoff: { state: 'unset' } });
  });
});

describe('a timezone that cannot be read, with orders in the shop', () => {
  it('answers on every surface, and says unknown in place of a figure of another day', async () => {
    const shop = await busyShop();
    const token = await as(shop, 'growth');
    expect((await save(token, { daily_cpt_local: '16:00' })).status).toBe(200);
    await setZone(shop.shopId, 'Mars/Base');
    const [map, wms, detail] = [await live(token), await analytics(token), await request(app).get(`/api/v1/orders/${shop.orderId}`).set('Authorization', `Bearer ${token}`)];
    expect([map.status, wms.status, detail.status]).toEqual([200, 200, 200]);
    const unknown = { state: 'unknown', local_time: '16:00', minutes_left: null };
    expect(map.body).toMatchObject({ shippedToday: null, packedNotShipped: 2, carrierCutoff: unknown });
    expect(wms.body).toMatchObject({ shipped_today: null, shipped_via_wms: null, shipped_via_legacy: null, awaiting_handover: 2, operators_on_shift: null, carrier_cutoff: unknown, cpt_local: null, hours_to_cpt: null });
    expect(JSON.stringify(detail.body)).toContain('"cpt":{"state":"unknown"');
    const tv = await display(shop.shopId);
    expect(tv.status).toBe(200);
    expect(tv.body.live).toMatchObject({ shipped_via_wms: null, awaiting_handover: 2, carrier_cutoff: unknown });
  });
  it('one cutoff on every surface when the zone is known', async () => {
    const shop = await busyShop();
    const token = await as(shop, 'growth');
    await save(token, { daily_cpt_local: '00:00' });
    const passed = { state: 'passed', local_time: '00:00', minutes_left: null };
    expect((await live(token)).body.carrierCutoff).toEqual(passed);
    expect((await analytics(token)).body.carrier_cutoff).toEqual(passed);
    expect((await display(shop.shopId)).body.live.carrier_cutoff).toEqual(passed);
    expect(JSON.stringify((await request(app).get(`/api/v1/orders/${shop.orderId}`).set('Authorization', `Bearer ${token}`)).body)).toContain('"cpt":{"state":"cutoff_reached"');
  });
});

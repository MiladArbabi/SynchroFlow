// PLAN-ACCESS-01 Packages A and A2 — Floor Planning per plan, on the real routes, middleware and database.
// The plan is the authoritative subscription row; each request carries a token with a stale
// Growth claim, so nothing here can pass because the token says so.
import crypto from 'crypto';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import db, { withTenant, systemTransaction, setTenantContext } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { transitionShopSubscription } from 'api-src/services/billing/subscriptionTransition.service';
import { issueTestToken } from '../../unit/helpers/auth';

const app = createApp();
type Tier = 'starter' | 'core' | 'growth' | 'scale';
const FP = '/api/v1/floor-planning';

async function shop() {
  const unique = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `plan-access-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });
  const root = `WH-${shopId}-ROOT`, variant = crypto.randomUUID(), product = crypto.randomUUID();
  const users = await withTenant(shopId, async (trx) => {
    const ids: Record<string, number> = {};
    for (const role of ['owner', 'operator']) {
      const [row] = await trx('users').insert({ shop_id: shopId, email: `${role}+${unique}@test.example`, password_hash: 'not_a_real_hash', first_name: role, role }).returning('id');
      ids[role] = row.id;
      await trx('shop_memberships').insert({ shop_id: shopId, user_id: row.id, role });
      if (role === 'owner') await trx('user_lifecycle_snapshot').insert({ shop_id: shopId, user_id: row.id, phase: 'FT2', since: new Date(), last_event_id: crypto.randomUUID() });
    }
    const warehouse_id = crypto.randomUUID();
    await trx('shop_wms_settings').insert({ shop_id: shopId, bootstrap_model: 'legacy_opening_balance_v1' });
    await trx('warehouses').insert({ warehouse_id, shop_id: shopId, name: 'Main', root_location_code: root, is_default: true, active: true });
    await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id, location_code: root, type: 'warehouse', parent_location_code: null, active: true, zone_type: null, position_x: 0, position_y: 0, width: 20, depth: 20 });
    await trx('products').insert({ lasyncro_product_id: product, shop_id: shopId, title: 'Mug', status: 'active', product_type: 'physical' });
    await trx('variants').insert({ lasyncro_variant_id: variant, lasyncro_product_id: product, shop_id: shopId, sku: `MUG-${unique}`, title: 'Blue', unit_cost: '1.00', status: 'active' });
    return ids;
  });
  const setTier = (tier: Tier) => withTenant(shopId, (trx) => transitionShopSubscription({
    shopId, to: { tier, status: 'active', billingProvider: 'shopify' }, source: 'plan_access_test', reason: 'test_tier_fixture', actorType: 'shopify', actingProvider: 'shopify',
  }, trx));
  const call = (method: 'get' | 'post' | 'patch' | 'delete', url: string, body?: object, role = 'owner') => {
    const req = request(app)[method](url).set('Authorization', `Bearer ${issueTestToken({ userId: users[role], shopId, tier: 'growth', roles: [role] })}`);
    return body ? req.send(body) : req;
  };
  const locations = () => withTenant(shopId, (trx) => trx('warehouse_locations').where({ shop_id: shopId }).orderBy('location_code').select());
  return { shopId, root, variant, setTier, call, locations };
}
type Shop = Awaited<ReturnType<typeof shop>>;

const bin = (s: Shop, code: string, x: number) => ({ location_code: code, type: 'bin', parent_location_code: s.root, zone_type: 'pick', position_x: x, position_y: 2, width: 1, depth: 1, orientation: 90, rack_levels: 3 });
const denied = (res: request.Response, capabilityId: string, currentTier: Tier, requiredTier: Tier) => {
  expect({ status: res.status, body: res.body }).toMatchObject({ status: 403, body: { error: 'COMMERCIAL_ACCESS_DENIED', reason: 'TIER_TOO_LOW', capabilityId, currentTier, requiredTier } });
};

afterAll(async () => { await db.destroy(); });

it('Core draws, saves, multiplies and moves; a reload returns exactly that floor', async () => {
  const s = await shop();
  await s.setTier('core');
  expect((await s.call('post', `${FP}/zones`, bin(s, 'A-1', 2))).status).toBeLessThan(300);
  expect((await s.call('patch', `${FP}/zones/A-1`, { width: 2 })).status).toBe(200);
  const copies = await s.call('post', `${FP}/zones/duplicate`, { location_codes: ['A-1'], offsets: [{ x: 3, y: 0 }, { x: 6, y: 0 }] });
  expect({ status: copies.status < 300, body: copies.body }).toMatchObject({ status: true });
  expect((await s.call('patch', `${FP}/zones/positions`, { positions: [{ location_code: 'A-1', position_x: 2, position_y: 6 }] })).status).toBe(200);

  const reload = await s.call('get', `${FP}/layout`);
  expect(reload.status).toBe(200);
  const drawn = reload.body.zones.filter((z: any) => z.type === 'bin');
  expect(drawn).toHaveLength(3);
  const first = drawn.find((z: any) => z.location_code === 'A-1');
  expect([first.position_x, first.position_y, first.width, first.orientation, first.rack_levels].map(Number)).toEqual([2, 6, 2, 90, 3]);
});

it('Core reads bin stock and creates a New count for that bin, with no Growth capability', async () => {
  const s = await shop();
  await s.setTier('core');
  await s.call('post', `${FP}/zones`, bin(s, 'A-1', 2));
  await withTenant(s.shopId, async (trx) => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('inventory_truth').insert({ shop_id: s.shopId, lasyncro_variant_id: s.variant, location_code: 'A-1', on_hand_quantity: 4, reserved_quantity: 0, committed_quantity: 0, available_quantity: 4, last_evaluated_at: new Date() });
  });
  const stock = await s.call('get', `${FP}/grid/occupancy`);
  expect(stock.status).toBe(200);
  expect(stock.body.inventoryInspection['A-1'].on_hand_quantity).toBe(4);

  const count = await s.call('post', '/api/v1/wms/recount-tasks', { scope: 'location', location_code: 'A-1' });
  expect({ status: count.status, body: count.body }).toMatchObject({ status: 201 });
  const lines = await withTenant(s.shopId, (trx) => trx('inventory_recount_lines').where({ shop_id: s.shopId, recount_task_id: count.body.task.recount_task_id }).select('location_code', 'expected_quantity'));
  expect(lines).toEqual([{ location_code: 'A-1', expected_quantity: 4 }]);

  denied(await s.call('get', `${FP}/bin/A-1/stats`), 'warehouse.live_map', 'core', 'growth');
  denied(await s.call('get', '/api/v1/wms/live-activity'), 'overview.live_map', 'core', 'growth');
});

it('Basic sets up and changes its own floor one location at a time', async () => {
  const s = await shop(), other = await shop();
  await other.setTier('core');
  await other.call('post', `${FP}/zones`, bin(other, 'OTHER-1', 2));
  await s.setTier('starter');

  expect((await s.call('post', `${FP}/zones`, bin(s, 'A-1', 2))).status).toBeLessThan(300);
  expect((await s.call('post', `${FP}/zones`, bin(s, 'A-2', 5))).status).toBeLessThan(300);
  expect((await s.call('patch', `${FP}/zones/A-1`, { width: 2, position_x: 2, position_y: 6 })).status).toBe(200);
  const label = await s.call('post', `${FP}/zones/print-batch`, { locationCodes: ['A-1'] });
  expect({ status: label.status, type: label.headers['content-type'] }).toMatchObject({ status: 200, type: expect.stringContaining('pdf') });
  expect((await s.call('delete', `${FP}/zones/A-2`)).status).toBeLessThan(300);

  const layout = await s.call('get', `${FP}/layout`);
  const drawn = layout.body.zones.filter((z: any) => z.type === 'bin');
  expect(drawn.map((z: any) => [z.location_code, Number(z.width), Number(z.position_x), Number(z.position_y)])).toEqual([['A-1', 2, 2, 6]]);
  for (const url of ['/grid', '/grid/occupancy', `/variant/${s.variant}/bins`]) {
    expect({ url, status: (await s.call('get', `${FP}${url}`)).status }).toEqual({ url, status: 200 });
  }
  expect((await other.locations()).map((l: any) => l.location_code).sort()).toEqual(['OTHER-1', other.root].sort());
});

it('Basic is refused Multiply, group edits, bin history and live indicators, and nothing changes', async () => {
  const s = await shop();
  await s.setTier('starter');
  for (const [code, x] of [['A-1', 2], ['A-2', 5]] as const) await s.call('post', `${FP}/zones`, bin(s, code, x));
  const before = await s.locations();
  expect(before).toHaveLength(3);

  const refused: [Parameters<Shop['call']>[0], string, object?][] = [
    ['post', '/zones/duplicate', { location_codes: ['A-1'], offset: { x: 0, y: 5 } }],
    ['patch', '/zones/positions', { positions: [{ location_code: 'A-1', position_x: 2, position_y: 9 }, { location_code: 'A-2', position_x: 5, position_y: 9 }] }],
    ['delete', '/zones', { location_codes: ['A-1', 'A-2'] }],
    ['get', '/bin/A-1/log'],
  ];
  for (const [method, url, body] of refused) denied(await s.call(method, `${FP}${url}`, body), 'warehouse.floor_advanced', 'starter', 'core');
  denied(await s.call('get', `${FP}/bin/A-1/stats`), 'warehouse.live_map', 'starter', 'growth');
  expect(await s.locations()).toEqual(before);

  await s.setTier('core');
  for (const [method, url, body] of refused.filter(([method]) => method !== 'delete')) {
    expect({ url, ok: (await s.call(method, `${FP}${url}`, body)).status < 300 }).toEqual({ url, ok: true });
  }
});

it('Basic editing keeps the floor and stock safeguards', async () => {
  const s = await shop();
  await s.setTier('starter');
  await s.call('post', `${FP}/zones`, bin(s, 'A-1', 2));
  await withTenant(s.shopId, async (trx) => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('inventory_truth').insert({ shop_id: s.shopId, lasyncro_variant_id: s.variant, location_code: 'A-1', on_hand_quantity: 4, reserved_quantity: 0, committed_quantity: 0, available_quantity: 4, last_evaluated_at: new Date() });
  });
  const before = await s.locations();
  const outside = await s.call('patch', `${FP}/zones/A-1`, { position_x: 500 });
  const stocked = await s.call('delete', `${FP}/zones/A-1`);
  for (const res of [outside, stocked]) {
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(res.body.error).not.toBe('COMMERCIAL_ACCESS_DENIED');
  }
  expect(await s.locations()).toEqual(before);
});

it.each<Tier>(['growth', 'scale'])('%s keeps editing, bin stock and the premium indicators', async (tier) => {
  const s = await shop();
  await s.setTier(tier);
  expect((await s.call('post', `${FP}/zones`, bin(s, 'A-1', 2))).status).toBeLessThan(300);
  for (const url of [`${FP}/layout`, `${FP}/grid`, `${FP}/grid/occupancy`, `${FP}/bin/A-1/stats`, '/api/v1/wms/live-activity']) {
    expect({ url, status: (await s.call('get', url)).status }).toEqual({ url, status: 200 });
  }
});

it.each<Tier>(['starter', 'core'])('a plan never widens a role: an operator on %s reads the map and cannot manage it', async (tier) => {
  const s = await shop();
  await s.setTier(tier);
  expect((await s.call('get', `${FP}/grid`, undefined, 'operator')).status).toBe(200);
  for (const res of [await s.call('post', `${FP}/zones`, bin(s, 'B-1', 5), 'operator'), await s.call('get', `${FP}/grid/occupancy`, undefined, 'operator')]) {
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('ACTION_FORBIDDEN');
  }
});

// MAP-05 P4 — what the shared Overview map asks the server for, on every plan and through every plan change.
it('one floor through Growth, Basic, Core and Scale: map and stock on every plan, live work from Growth only', async () => {
  const s = await shop();
  await s.setTier('growth');
  for (const [code, x] of [['A-1', 2], ['A-2', 5]] as const) expect((await s.call('post', `${FP}/zones`, bin(s, code, x))).status).toBeLessThan(300);
  const floor = await s.locations();

  for (const tier of ['growth', 'starter', 'core', 'scale'] as const) {
    await s.setTier(tier);
    const layout = await s.call('get', `${FP}/layout`);
    expect({ tier, status: layout.status, placed: layout.body.zones?.filter((z: any) => z.type === 'bin' && z.position_x != null).map((z: any) => z.location_code).sort() })
      .toEqual({ tier, status: 200, placed: ['A-1', 'A-2'] });
    expect({ tier, status: (await s.call('get', `${FP}/grid/occupancy`)).status }).toEqual({ tier, status: 200 });

    const live = await s.call('get', '/api/v1/wms/live-activity'), stats = await s.call('get', `${FP}/bin/A-1/stats`);
    if (tier === 'growth' || tier === 'scale') expect({ tier, live: live.status, stats: stats.status }).toEqual({ tier, live: 200, stats: 200 });
    else {
      denied(live, 'overview.live_map', tier, 'growth');
      denied(stats, 'warehouse.live_map', tier, 'growth');
    }
    // The plan opens the map; the role still decides who manages it.
    expect({ tier, operator: (await s.call('get', `${FP}/layout`, undefined, 'operator')).status }).toEqual({ tier, operator: 403 });
    expect(await s.locations()).toEqual(floor);
  }
});

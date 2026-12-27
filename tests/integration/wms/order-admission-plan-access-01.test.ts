/**
 * PLAN-ACCESS-01 B2 — order admission, the 50 Basic orders and usage attribution.
 * Real routes, services and disposable PostgreSQL. No provider call.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { systemQuery, withTenant } from '@lasyncro/backend-core/db.js';
import { releaseBatch } from 'api-src/services/wms/pickBatch.service';
import { cancelUnclaimedBatch } from 'api-src/services/wms/batchCancellation.service';
import { releaseUnpickedAmendedOrder, unwindCancelledOrder } from 'api-src/services/wms/cancellationUnwind.service';
import { meterPackedOrder } from 'api-src/services/billing/packOrderMetering.service';
import { getOrRotateOpenUsagePeriod } from 'api-src/api/billing/usagePeriod.service';
import { processNextProjectionEventOnce } from 'api-src/workers/projection.db.worker';
import { processShop } from 'api-src/workers/wms.batch.auto-release.worker';
import { executeCustomerRedaction, executeShopRedaction } from 'api-src/api/shopify/shopifyPrivacy.service';
import { handleAppUninstalled } from 'api-src/api/shopify/handlers/handleAppUninstalled';
import { app, fixture, seedOrder, type Fx } from './pick-assign-sf-01.fixture';

jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: jest.fn().mockResolvedValue(undefined),
}));
jest.setTimeout(240_000);
afterAll(async () => { await db.destroy(); });

const LIMIT = 50;
const PAST = () => new Date(Date.now() - 1_000);
const FUTURE = () => new Date(Date.now() + 3_600_000);
const lastMonth = () => { const n = new Date(); return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), 1) - 1); };

type Sub = { tier: string; status?: string; trial_ends_at?: Date | null; current_period_start?: Date | null; current_period_end?: Date | null };
async function plan(shopId: number, sub: Sub) {
  await withTenant(shopId, async (trx) => {
    // A paid plan has a confirmed cycle; Basic and a trial have none.
    const paid = sub.tier !== 'starter' && sub.status !== 'trialing';
    const row = { status: 'active', trial_ends_at: null, current_period_start: paid ? PAST() : null, current_period_end: paid ? FUTURE() : null, billing_provider: 'stripe', stripe_customer_id: 'cus_b2', allow_overage: true, ...sub };
    if (await trx('shop_subscriptions').where({ shop_id: shopId }).first('id')) await trx('shop_subscriptions').where({ shop_id: shopId }).update(row);
    else await trx('shop_subscriptions').insert({ shop_id: shopId, ...row });
  });
}

/** One shop on Basic with plenty of stock for one variant. */
async function basicShop(): Promise<Fx> {
  const fx = await fixture();
  await plan(fx.shop.shopId, { tier: 'starter' });
  await stock(fx, 500);
  await withTenant(fx.shop.shopId, (trx) => trx('shop_wms_settings').where({ shop_id: fx.shop.shopId }).update({ max_batch_line_items: 100 }));
  return fx;
}
const stock = (fx: Fx, units: number) => withTenant(fx.shop.shopId, async (trx) => {
  const row = await trx('inventory_truth').where({ shop_id: fx.shop.shopId, lasyncro_variant_id: fx.variants[0].lasyncro_variant_id })
    .orderBy('available_quantity', 'desc').first('location_code', 'reserved_quantity');
  await trx('inventory_truth').where({ shop_id: fx.shop.shopId, lasyncro_variant_id: fx.variants[0].lasyncro_variant_id }).whereNot({ location_code: row.location_code })
    .update({ available_quantity: 0, on_hand_quantity: trx.raw('reserved_quantity') });
  await trx('inventory_truth').where({ shop_id: fx.shop.shopId, lasyncro_variant_id: fx.variants[0].lasyncro_variant_id, location_code: row.location_code })
    .update({ on_hand_quantity: units + Number(row.reserved_quantity), available_quantity: units });
});
const reserved = async (fx: Fx) => Number((await withTenant(fx.shop.shopId, (trx) => trx('inventory_truth')
  .where({ shop_id: fx.shop.shopId, lasyncro_variant_id: fx.variants[0].lasyncro_variant_id }).sum({ q: 'reserved_quantity' }).first()))?.q ?? 0);

async function orders(fx: Fx, n: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i += 1) ids.push(await seedOrder(fx.shop.shopId, fx.variants[0], 1));
  return ids;
}
/** Places already used this month (or at another time), without running that many releases. */
async function usePlaces(fx: Fx, n: number, at = new Date(), admittedPlan = 'starter') {
  await withTenant(fx.shop.shopId, (trx) => trx('orders').insert(Array.from({ length: n }, () => ({
    lasyncro_order_id: crypto.randomUUID(), shop_id: fx.shop.shopId, payment_state: 'paid', currency: 'USD',
    total_price: '1.00', subtotal_price: '1.00', total_tax: '0.00', order_created_at: at, order_updated_at: at, created_at: at, updated_at: at,
    admitted_plan: admittedPlan, admitted_at: at,
  }))));
}
const release = (fx: Fx, ids?: string[]) => request(app).post('/api/v1/wms/batch/release').set('Authorization', `Bearer ${fx.shop.ownerToken}`)
  .send(ids ? { priority_order_ids: ids, exclusive: true } : {});
const admission = async (fx: Fx, id: string) => withTenant(fx.shop.shopId, (trx) => trx('orders').where({ shop_id: fx.shop.shopId, lasyncro_order_id: id }).first('admitted_plan', 'admitted_at'));
const placesUsed = async (fx: Fx) => Number((await withTenant(fx.shop.shopId, (trx) => trx('orders').where({ shop_id: fx.shop.shopId, admitted_plan: 'starter' }).count('* as n').first()))?.n);
const members = async (fx: Fx) => withTenant(fx.shop.shopId, (trx) => trx('pick_batch_orders').where({ shop_id: fx.shop.shopId }).pluck('lasyncro_order_id'));
const cancelBatch = (fx: Fx, batchId: string) => withTenant(fx.shop.shopId, (trx) => cancelUnclaimedBatch(trx as any, fx.shop.shopId, batchId));
const cancelOrder = (fx: Fx, id: string) => withTenant(fx.shop.shopId, async (trx) => {
  await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
  await trx('order_fulfillment_status').where({ lasyncro_order_id: id }).update({ status: 'cancelled', status_updated_at: new Date() });
  await unwindCancelledOrder(trx as any, fx.shop.shopId, id);
});
/** The commercial step of Pack closure, on the packed state that closure writes. */
const pack = (fx: Fx, id: string, batchId: string) => withTenant(fx.shop.shopId, async (trx) => {
  const now = new Date();
  await trx('order_warehouse_status').where({ lasyncro_order_id: id }).update({ status: 'packed', packed_at: now });
  return meterPackedOrder(trx as any, { shopId: fx.shop.shopId, pickBatchId: batchId, lasyncroOrderId: id, occurredAt: now });
});
const usage = async (fx: Fx) => Number((await withTenant(fx.shop.shopId, (trx) => trx('shop_usage_metrics').where({ shop_id: fx.shop.shopId }).whereNull('period_ends_at').first('shipped_orders')))?.shipped_orders ?? 0);
const setUsage = (fx: Fx, n: number) => withTenant(fx.shop.shopId, async (trx) => {
  const period = await getOrRotateOpenUsagePeriod(trx, fx.shop.shopId);
  await trx('shop_usage_metrics').where({ id: period.id, shop_id: fx.shop.shopId }).update({ shipped_orders: n });
});
const charges = async (fx: Fx) => withTenant(fx.shop.shopId, (trx) => trx('domain_events').where({ shop_id: fx.shop.shopId, event_type: 'billing/overage' }).select('event_payload'));

describe('the 50 places', () => {
  it('49, 50, 51: the 50th order starts; the 51st does not, and leaves no trace', async () => {
    const fx = await basicShop();
    await usePlaces(fx, 49);
    const [a, b] = await orders(fx, 2);
    const first = await release(fx, [a]);
    expect({ status: first.status, count: first.body.order_count }).toEqual({ status: 201, count: 1 });
    expect(await admission(fx, a)).toMatchObject({ admitted_plan: 'starter', admitted_at: expect.any(Date) });
    expect(await placesUsed(fx)).toBe(LIMIT);

    const held = await reserved(fx), batches = await withTenant(fx.shop.shopId, (trx) => trx('pick_batches').where({ shop_id: fx.shop.shopId }).pluck('pick_batch_id'));
    const second = await release(fx, [b]);
    expect(second.body).toMatchObject({ pick_batch_id: null, order_count: 0, newly_blocked_orders: [],
      skipped_orders: [{ order_id: b, reason: 'order_limit', label: 'Not started. No free orders left this month.' }],
      order_limit: { limit: LIMIT, remaining: 0, not_started_count: 1 } });
    expect(await reserved(fx)).toBe(held);
    expect(await withTenant(fx.shop.shopId, (trx) => trx('pick_batches').where({ shop_id: fx.shop.shopId }).pluck('pick_batch_id'))).toEqual(batches);
    expect(await admission(fx, b)).toEqual({ admitted_plan: null, admitted_at: null });
    expect(await members(fx)).toEqual([a]);
    expect(await withTenant(fx.shop.shopId, (trx) => trx('order_constraints').where({ lasyncro_order_id: b, is_active: true }))).toEqual([]);
  });

  it('partial batch: 5 places for 8 orders starts the first 5 in the existing ranking', async () => {
    const fx = await basicShop();
    await usePlaces(fx, 45);
    const ids = await orders(fx, 8);
    const before = await reserved(fx);
    const res = await release(fx, [...ids].reverse());
    expect(res.body).toMatchObject({ order_count: 5, total_units: 5, total_line_items: 5, order_limit: { limit: LIMIT, remaining: 0, not_started_count: 3 } });
    expect((await members(fx)).sort()).toEqual(ids.slice(0, 5).sort());
    expect(res.body.skipped_orders.map((o: any) => o.order_id).sort()).toEqual(ids.slice(5).sort());
    expect(await reserved(fx)).toBe(before + 5);
  });

  it('an order without stock takes no place; the next order gets it', async () => {
    const fx = await basicShop();
    await usePlaces(fx, 49);
    const big = await seedOrder(fx.shop.shopId, fx.variants[0], 5_000);
    const [small] = await orders(fx, 1);
    const res = await release(fx, [big, small]);
    expect(res.body).toMatchObject({ order_count: 1, newly_blocked_orders: [{ order_id: big }] });
    expect(await members(fx)).toEqual([small]);
    expect(await admission(fx, big)).toEqual({ admitted_plan: null, admitted_at: null });
  });

  it('two simultaneous releases with one place left start one order', async () => {
    const fx = await basicShop();
    await usePlaces(fx, 49);
    const [a, b] = await orders(fx, 2);
    const results = await Promise.all([release(fx, [a]), release(fx, [b])]);
    expect(results.map((r) => r.body.order_count).sort()).toEqual([0, 1]);
    expect(await placesUsed(fx)).toBe(LIMIT);
    expect(await members(fx)).toHaveLength(1);
  });

  it('a new UTC month gives 50 again, and an order stays with the month it started', async () => {
    const fx = await basicShop();
    await usePlaces(fx, 50, lastMonth());
    const [a] = await orders(fx, 1);
    expect((await release(fx, [a])).body.order_count).toBe(1);
  });

  it('one shop never uses another shop\'s places', async () => {
    const full = await basicShop(), other = await basicShop();
    await usePlaces(full, 50);
    const [a] = await orders(other, 1);
    expect((await release(other, [a])).body.order_count).toBe(1);
  });

  it('Core has no admission limit', async () => {
    const fx = await basicShop();
    await usePlaces(fx, 60);
    await plan(fx.shop.shopId, { tier: 'core' });
    const [a] = await orders(fx, 1);
    const res = await release(fx, [a]);
    expect(res.body.order_count).toBe(1);
    expect(res.body.order_limit).toBeNull();
    expect((await admission(fx, a)).admitted_plan).toBe('core');
  });
});

describe('what happens to a place', () => {
  it('a cancelled, unstarted batch returns its places; releasing again takes one new place', async () => {
    const fx = await basicShop();
    await usePlaces(fx, 49);
    const [a] = await orders(fx, 1);
    const { pick_batch_id } = (await release(fx, [a])).body;
    await cancelBatch(fx, pick_batch_id);
    expect(await admission(fx, a)).toEqual({ admitted_plan: null, admitted_at: null });
    expect((await release(fx, [a])).body.order_count).toBe(1);
    expect(await placesUsed(fx)).toBe(LIMIT);
  });

  it('a Shopify edit returns the order to the queue with its place, so it can restart at the limit', async () => {
    const fx = await basicShop();
    await usePlaces(fx, 49);
    const [a, b] = await orders(fx, 2);
    await release(fx, [a]);
    const before = await admission(fx, a);
    expect(await withTenant(fx.shop.shopId, (trx) => releaseUnpickedAmendedOrder(trx as any, fx.shop.shopId, a))).toBe(true);
    expect(await admission(fx, a)).toEqual(before);
    const res = await release(fx); // Release all: the started order goes ahead, the new one cannot.
    expect(res.body).toMatchObject({ order_count: 1, order_limit: { remaining: 0 } });
    expect(await members(fx)).toEqual([a]);
    expect(await admission(fx, a)).toEqual(before);
    expect(await admission(fx, b)).toEqual({ admitted_plan: null, admitted_at: null });
  });

  it('an order cancelled before packing returns its place once; after the first pack scan it stays used', async () => {
    const fx = await basicShop();
    const [a, b] = await orders(fx, 2);
    const { pick_batch_id } = (await release(fx, [a, b])).body;
    await cancelOrder(fx, a);
    await cancelOrder(fx, a); // replayed webhook
    expect(await admission(fx, a)).toEqual({ admitted_plan: null, admitted_at: null });

    await withTenant(fx.shop.shopId, async (trx) => {
      const line = await trx('order_line_items').where({ lasyncro_order_id: b }).first();
      await trx('pack_scan_log').insert({ scan_id: crypto.randomUUID(), shop_id: fx.shop.shopId, pick_batch_id, lasyncro_order_id: b,
        lasyncro_line_item_id: line.lasyncro_line_item_id, lasyncro_variant_id: line.lasyncro_variant_id, quantity_confirmed: 1,
        status: 'confirmed', scanned_by: fx.A.userId, scanned_at: new Date() });
    });
    await cancelOrder(fx, b);
    expect((await admission(fx, b)).admitted_plan).toBe('starter');
    expect(await placesUsed(fx)).toBe(1);
  });

  it('fulfilling the order directly in Shopify does not return its place by itself', async () => {
    const fx = await basicShop();
    const [a] = await orders(fx, 1);
    await release(fx, [a]);
    await withTenant(fx.shop.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_fulfillment_status').where({ lasyncro_order_id: a }).update({ status: 'fulfilled', status_updated_at: new Date() });
    });
    expect((await admission(fx, a)).admitted_plan).toBe('starter');
  });

  it('a failed release keeps no place', async () => {
    const fx = await basicShop();
    const [a] = await orders(fx, 1);
    await expect(withTenant(fx.shop.shopId, async (trx) => {
      await releaseBatch(trx as any, fx.shop.shopId, 'manual', null, null, null, [a], true);
      throw new Error('after release');
    })).rejects.toThrow('after release');
    expect(await admission(fx, a)).toEqual({ admitted_plan: null, admitted_at: null });
  });
});

describe('plan changes', () => {
  it('trial orders use no free place, and Basic starts with 50 at the exact end of the trial', async () => {
    const fx = await basicShop();
    const [a, b] = await orders(fx, 2);
    await plan(fx.shop.shopId, { tier: 'growth', status: 'trialing', trial_ends_at: FUTURE() });
    await release(fx, [a]);
    expect((await admission(fx, a)).admitted_plan).toBe('growth');
    await usePlaces(fx, 60, new Date(), 'growth');
    await plan(fx.shop.shopId, { tier: 'growth', status: 'trialing', trial_ends_at: PAST() }); // no worker has run
    const res = await release(fx, [b]);
    expect(res.body).toMatchObject({ order_count: 1, order_limit: { limit: LIMIT, remaining: 49, not_started_count: 0 } });
    expect((await admission(fx, b)).admitted_plan).toBe('starter');
  });

  it('Basic, paid, Basic in one month gives no second 50', async () => {
    const fx = await basicShop();
    await usePlaces(fx, 50);
    await plan(fx.shop.shopId, { tier: 'core' });
    const [a, b] = await orders(fx, 2);
    expect((await release(fx, [a])).body.order_count).toBe(1);
    await plan(fx.shop.shopId, { tier: 'starter' });
    expect((await release(fx, [b])).body).toMatchObject({ order_count: 0, order_limit: { remaining: 0 } });
  });
});

describe('usage: recorded once, charged only to the plan that started the order', () => {
  it('packing never refuses a started Basic order, even with 50 processed', async () => {
    const fx = await basicShop();
    const [a] = await orders(fx, 1);
    const { pick_batch_id } = (await release(fx, [a])).body;
    await setUsage(fx, 50);
    expect(await pack(fx, a, pick_batch_id)).toMatchObject({ metered: true, overageUnits: 0 });
    expect(await usage(fx)).toBe(51);
    expect(await charges(fx)).toEqual([]);
  });

  it('a Basic order packed after an upgrade is recorded once, is not charged and uses no paid allowance', async () => {
    const fx = await basicShop();
    const [basic, p1, p2] = await orders(fx, 3);
    const first = (await release(fx, [basic])).body.pick_batch_id;
    await plan(fx.shop.shopId, { tier: 'core' });
    const second = (await release(fx, [p1, p2])).body.pick_batch_id;
    await setUsage(fx, 1_999);
    expect(await pack(fx, basic, first)).toMatchObject({ metered: true, overageUnits: 0 });
    expect(await usage(fx)).toBe(2_000);
    expect(await pack(fx, p1, second)).toMatchObject({ overageUnits: 0 }); // the 2,000th paid order
    expect(await charges(fx)).toEqual([]);
    expect(await pack(fx, p2, second)).toMatchObject({ overageUnits: 1 });
    expect(await usage(fx)).toBe(2_002);
    expect((await charges(fx)).map((e: any) => e.event_payload)).toMatchObject([{ tier: 'core', current_before: 2_000, projected_after: 2_001, lasyncro_order_id: p2 }]);
  });

  it('a trial order packed after the trial ended is recorded, not refused and not charged', async () => {
    const fx = await basicShop();
    const [a] = await orders(fx, 1);
    await plan(fx.shop.shopId, { tier: 'growth', status: 'trialing', trial_ends_at: FUTURE() });
    const { pick_batch_id } = (await release(fx, [a])).body;
    await setUsage(fx, 7_500);
    await plan(fx.shop.shopId, { tier: 'growth', status: 'trialing', trial_ends_at: PAST() });
    expect(await pack(fx, a, pick_batch_id)).toMatchObject({ metered: true, overageUnits: 0 });
    expect(await charges(fx)).toEqual([]);
    expect(await placesUsed(fx)).toBe(0);
  });

  it('an order started before this change finishes normally and uses no place', async () => {
    const fx = await basicShop();
    const [a] = await orders(fx, 1);
    const { pick_batch_id } = (await release(fx, [a])).body;
    await withTenant(fx.shop.shopId, (trx) => trx('orders').where({ lasyncro_order_id: a }).update({ admitted_plan: null, admitted_at: null }));
    expect(await pack(fx, a, pick_batch_id)).toMatchObject({ metered: true, overageUnits: 0 });
    expect(await placesUsed(fx)).toBe(0);
  });
});

describe('automatic release', () => {
  const connect = (fx: Fx, connected: boolean) => withTenant(fx.shop.shopId, (trx) => trx('shopify_app_installations')
    .where({ shop_id: fx.shop.shopId }).update({ uninstalled_at: connected ? null : new Date() }));
  const auto = (fx: Fx, state: string) => processShop(fx.shop.shopId, 0, async () => state as any);

  it('follows the same limit as manual release', async () => {
    const fx = await basicShop();
    await usePlaces(fx, 48);
    await orders(fx, 4);
    // The fixture shop has older orders of its own: expect the first two of the merchant's pool.
    const pool = await request(app).get('/api/v1/wms/order-pool').set('Authorization', `Bearer ${fx.shop.ownerToken}`);
    const ranked = pool.body.orders.map((o: any) => o.lasyncro_order_id);
    expect(ranked.length).toBeGreaterThan(2);
    await auto(fx, 'CONNECTED');
    expect((await members(fx)).sort()).toEqual(ranked.slice(0, 2).sort());
    await auto(fx, 'CONNECTED');
    expect(await members(fx)).toHaveLength(2);
    expect(await placesUsed(fx)).toBe(LIMIT);
  });

  it.each(['UNINSTALLED', 'NOT_INSTALLED', 'REAUTH_REQUIRED', 'UNINSTALL_VERIFICATION_UNRESOLVED', 'RECONNECT_IN_PROGRESS', 'CONNECTION_UNCONFIRMED'])(
    'starts nothing while Shopify is %s', async (state) => {
      const fx = await basicShop();
      await orders(fx, 1);
      await auto(fx, state);
      expect(await members(fx)).toEqual([]);
      expect(await placesUsed(fx)).toBe(0);
    });

  it('reads the real connection: an uninstalled shop starts nothing', async () => {
    const fx = await basicShop();
    await orders(fx, 1);
    await connect(fx, false);
    await processShop(fx.shop.shopId, 0);
    expect(await members(fx)).toEqual([]);
  });
});

describe('personal data erasure and admission at the same time', () => {
  const shopOf = (fx: Fx) => fx.shop.shopId;
  const digest = (fx: Fx, customer: number) => crypto.createHash('sha256').update(`${shopOf(fx)}:${customer}`).digest('hex');
  async function installation(fx: Fx): Promise<{ id: number; shop_domain: string }> {
    return withTenant(shopOf(fx), async (trx) => (await trx('shopify_app_installations').where({ shop_id: shopOf(fx) }).first('id', 'shop_domain'))
      ?? (await trx('shopify_app_installations').insert({ shop_id: shopOf(fx), shop_domain: `b2-${crypto.randomUUID()}.myshopify.com`, scopes: 'read_customers', uninstalled_at: null }).returning(['id', 'shop_domain']))[0]);
  }
  /** One releasable order of one customer. */
  async function customerOrder(fx: Fx, customer: number) {
    const [id] = await orders(fx, 1);
    await withTenant(shopOf(fx), async (trx) => {
      await trx('customers').insert({ shop_id: shopOf(fx), external_customer_id: digest(fx, customer), email: 'target@test.example', first_name: 'Target' });
      await trx('orders').where({ lasyncro_order_id: id }).update({ customer_hashed_id: digest(fx, customer), shipping_name: 'Target Recipient' });
    });
    return id;
  }
  async function erasureRequest(fx: Fx, topic: 'customers/redact' | 'shop/redact', customer?: number): Promise<string> {
    const i = await installation(fx);
    const [row] = await withTenant(shopOf(fx), (trx) => trx('shopify_privacy_requests').insert({
      shop_id: shopOf(fx), shop_domain: i.shop_domain, event_id: crypto.randomUUID(), topic, installation_id: i.id,
      ...(customer ? { customer_numeric_id: String(customer) } : {}),
      installation_epoch: trx.raw('public.privacy_installation_epoch(?, ?)', [shopOf(fx), i.id]),
      shopify_triggered_at: new Date(), payload_sha256: crypto.randomBytes(32).toString('hex'), status: 'PENDING',
    }).returning('id'));
    return String(row.id);
  }
  const requestRow = (fx: Fx, id: string) => withTenant(shopOf(fx), (trx) => trx('shopify_privacy_requests').where({ id }).first('status', 'error_code', 'db_redacted_at'));
  const personal = (fx: Fx, id: string) => withTenant(shopOf(fx), (trx) => trx('orders').where({ lasyncro_order_id: id }).first('customer_hashed_id', 'shipping_name'));
  const startIn = (trx: any, fx: Fx, id: string) => releaseBatch(trx, shopOf(fx), 'manual', null, null, null, [id], true);
  const ERASED = { customer_hashed_id: null, shipping_name: null };
  async function open(fx: Fx) {
    const trx = await db.transaction();
    await trx.raw("SELECT set_config('app.current_tenant', ?, true)", [String(shopOf(fx))]);
    return { trx, pid: Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid) };
  }
  /** Proves real overlap: another session is waiting for this one. */
  async function waitUntilBlockedBy({ trx, pid }: { trx: any; pid: number }) {
    for (let i = 0; i < 200; i += 1) {
      const { rows } = await systemQuery(db.raw('SELECT count(*)::int AS n FROM pg_stat_activity WHERE ? = ANY(pg_blocking_pids(pid))', [pid]));
      if (rows[0].n > 0) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    await trx.rollback();
    throw new Error('no session waited: the two operations did not overlap');
  }

  it('customer erasure waits for a release in progress; the place stays and the personal data goes', async () => {
    const fx = await basicShop();
    const id = await customerOrder(fx, 501);
    const req = await erasureRequest(fx, 'customers/redact', 501);
    const { trx, pid } = await open(fx);
    await startIn(trx, fx, id);
    const erasing = executeCustomerRedaction(shopOf(fx), req);
    await waitUntilBlockedBy({ trx, pid });
    await trx.commit();
    await erasing;
    expect(await personal(fx, id)).toEqual(ERASED);
    expect((await requestRow(fx, req)).db_redacted_at).not.toBeNull();
    expect(await admission(fx, id)).toMatchObject({ admitted_plan: 'starter' });
    expect({ used: await placesUsed(fx), members: await members(fx) }).toEqual({ used: 1, members: [id] });
  });

  it('a release waits for a customer erasure in progress, then starts the order without personal data', async () => {
    const fx = await basicShop();
    const id = await customerOrder(fx, 502);
    const req = await erasureRequest(fx, 'customers/redact', 502);
    const { trx, pid } = await open(fx);
    await trx.raw('SELECT public.execute_shopify_customer_redaction(?::uuid)', [req]);
    const releasing = release(fx, [id]).then((r) => r);
    await waitUntilBlockedBy({ trx, pid });
    await trx.commit();
    expect((await releasing).body).toMatchObject({ order_count: 1 });
    expect(await personal(fx, id)).toEqual(ERASED);
    expect({ used: await placesUsed(fx), members: await members(fx) }).toEqual({ used: 1, members: [id] });
  });

  // Erasure locks the customer, then the orders; every write to an order does the reverse.
  it.each(['release', 'batch cancellation', 'order cancellation'])(
    'opposite lock order with %s: one side is rolled back whole, and its retry completes both', async (kind) => {
      const fx = await basicShop();
      const id = await customerOrder(fx, 503);
      const req = await erasureRequest(fx, 'customers/redact', 503);
      const batch = kind === 'release' ? null : (await release(fx, [id])).body.pick_batch_id as string;
      const operate = async () => {
        if (kind === 'batch cancellation') return void await cancelBatch(fx, batch!);
        if (kind === 'order cancellation') return void await cancelOrder(fx, id);
        await withTenant(shopOf(fx), (t) => startIn(t, fx, id));
      };
      const started = kind === 'release' ? 0 : 1, finished = kind === 'release' ? 1 : 0;
      const { trx, pid } = await open(fx);
      await trx.raw("SELECT pg_advisory_xact_lock(hashtextextended(? || ':' || ?, 1076))", [String(shopOf(fx)), digest(fx, 503)]);
      const operation = operate().then(() => null, (e) => e);
      await waitUntilBlockedBy({ trx, pid });
      const erasure = await trx.raw('SELECT public.execute_shopify_customer_redaction(?::uuid)', [req]).then(() => trx.commit()).then(() => null, async (e) => { await trx.rollback().catch(() => undefined); return e; });
      const failed = await operation;
      expect([failed, erasure].filter(Boolean).map((e: any) => e.code)).toEqual(['40P01']);
      expect(await placesUsed(fx)).toBe(failed ? started : finished);
      expect((await requestRow(fx, req)).db_redacted_at === null).toBe(Boolean(erasure));
      if (failed) await operate(); else await executeCustomerRedaction(shopOf(fx), req);
      expect(await personal(fx, id)).toEqual(ERASED);
      expect(await placesUsed(fx)).toBe(finished);
      expect((await requestRow(fx, req)).db_redacted_at).not.toBeNull();
    });

  it('a Shopify cancellation stopped by the lock conflict stays next in line, and the worker applies it once on its next attempt', async () => {
    const fx = await basicShop();
    const id = await customerOrder(fx, 504);
    const free = await reserved(fx);
    expect((await release(fx, [id])).status).toBe(201);
    const req = await erasureRequest(fx, 'customers/redact', 504);
    const external = await withTenant(shopOf(fx), (trx) => trx('external_order_identity_map').where({ lasyncro_order_id: id }).first('external_order_id'));
    const now = new Date();
    const notice = async () => Number((await withTenant(shopOf(fx), (trx) => trx('domain_events').insert({ shop_id: shopOf(fx), event_type: 'orders/cancelled',
      event_payload: { id: external.external_order_id, cancelled_at: now.toISOString() }, event_time: now, event_version: 1, external_event_id: `b2-cancel-${crypto.randomUUID()}` }).returning('id')))[0].id);
    const eventId = await notice();
    const setCursor = (to: number) => withTenant(shopOf(fx), (trx) => trx('projection_cursors').insert({ projection_name: 'orders_projection', last_processed_event_id: to, updated_at: new Date() })
      .onConflict('projection_name').merge());
    const state = async () => ({
      cursor: Number((await systemQuery(db.raw('SELECT * FROM public.get_projection_worker_state()'))).rows[0].last_processed_event_id) - eventId,
      ...(await withTenant(shopOf(fx), async (trx) => ({
        status: (await trx('order_fulfillment_status').where({ lasyncro_order_id: id }).first('status')).status,
        releases: Number((await trx('inventory_movements').where({ shop_id: shopOf(fx), movement_type: 'reservation_release' }).count('* as n').first())!.n),
        failures: (await trx('domain_event_projection_failures').where({ domain_event_id: eventId })).length }))),
      held: await reserved(fx) - free, members: await members(fx), places: await placesUsed(fx),
    });
    await setCursor(eventId - 1);
    const before = await state();
    expect(before).toEqual({ cursor: -1, status: 'pending', releases: 0, failures: 0, held: 1, members: [id], places: 1 });

    const { trx, pid } = await open(fx);
    await trx.raw("SELECT pg_advisory_xact_lock(hashtextextended(? || ':' || ?, 1076))", [String(shopOf(fx)), digest(fx, 504)]);
    const step = processNextProjectionEventOnce().then(() => null, (e) => e);
    await waitUntilBlockedBy({ trx, pid });
    await trx.raw('SELECT public.execute_shopify_customer_redaction(?::uuid)', [req]);
    await trx.commit();
    expect((await step)?.code).toBe('40P01');
    expect(await state()).toEqual(before);

    expect(await processNextProjectionEventOnce()).toEqual({ status: 'projected', domainEventId: eventId });
    const applied = { cursor: 0, status: 'cancelled', releases: 1, failures: 0, held: 0, members: [], places: 0 };
    expect(await state()).toEqual(applied);
    expect(await personal(fx, id)).toEqual(ERASED);
    // The database refuses to go back to a processed event, and a second notice of the same cancellation changes nothing.
    await expect(setCursor(eventId - 1)).rejects.toThrow('monotonicity violation');
    const again = await notice();
    expect(await processNextProjectionEventOnce()).toEqual({ status: 'projected', domainEventId: again });
    expect(await state()).toEqual({ ...applied, cursor: again - eventId });
  });

  it('shop erasure waits for a release in progress, removes it with the shop, and nothing starts afterwards', async () => {
    const fx = await basicShop();
    const [a, b] = await orders(fx, 2);
    await installation(fx);
    await withTenant(shopOf(fx), (trx) => handleAppUninstalled(shopOf(fx), trx as any));
    const req = await erasureRequest(fx, 'shop/redact');
    const { trx, pid } = await open(fx);
    await startIn(trx, fx, a);
    const erasing = executeShopRedaction(shopOf(fx), req);
    await waitUntilBlockedBy({ trx, pid });
    await trx.commit();
    await erasing;
    expect(await requestRow(fx, req)).toMatchObject({ error_code: 'EXTERNAL_ERASURE_OUTSTANDING', db_redacted_at: expect.any(Date) });
    expect({ used: await placesUsed(fx), members: await members(fx) }).toEqual({ used: 0, members: [] });
    await withTenant(shopOf(fx), (t) => startIn(t, fx, b)).catch(() => undefined);
    expect({ used: await placesUsed(fx), members: await members(fx) }).toEqual({ used: 0, members: [] });
  });
});

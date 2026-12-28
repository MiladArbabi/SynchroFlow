/**
 * PLAN-ACCESS-01: blocked-order recovery contract (owner, 2026-12-27).
 *
 * When stock returns, blocked orders are checked together, in Order Pool priority,
 * against the stock that orders already in the pool do not need. Orders that fit
 * return to the pool by themselves. Recovery changes blocks only: it reserves
 * nothing, moves nothing and releases no batch. Other blocking reasons stay.
 *
 * [RED] cases failed before the implementation; [GUARD] cases already passed.
 * Real routes, the real dispatcher, disposable database only.
 */
import { spawn } from 'child_process';
import crypto from 'crypto';
import knexFactory from 'knex';
import request from 'supertest';
import db, { runWithTenantContext, setTenantContext, systemQuery, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { resolveOperationalBlockHandler } from 'api-src/execution/handlers/resolve_operational_block.handler';
import * as constraintProjection from 'api-src/projections/orderConstraintProjection';
import { handleOrdersCancelled } from 'api-src/projection/handlers/orders.cancelled';
import { createUndeliveredReturnJob, setOwnerDecision } from 'api-src/services/returns/returnJobs.service';
import { enqueueShopSnapshotJob } from 'api-src/services/shop-snapshot/enqueueShopSnapshotJob';
import { recoverBlockedOrders } from 'api-src/services/wms/blockedOrderRecovery.service';
import { releaseReviewedStock } from 'api-src/services/wms/fulfillmentStockEvidence.service';
import { revalidateOrdersForReceivedVariants } from 'api-src/services/wms/receiveJob.service';
import * as shopifyConnection from 'api-src/services/shopify/shopifyConnectionState.service';
import { startWmsBatchAutoReleaseWorker, stopWmsBatchAutoReleaseWorker } from 'api-src/workers/wms.batch.auto-release.worker';
import * as snapshotWorker from 'api-src/workers/projections/shopOperationalSnapshot.worker';
import {
  startShopSnapshotJobDispatcher, stopShopSnapshotJobDispatcher,
} from 'api-src/workers/projections/shopSnapshotJob.dispatcher';
import { releaseBatch as releaseBatchInside } from 'api-src/services/wms/pickBatch.service';
import { app, provisionFt2Shop, pumpEvents } from './pick-assign-sf-01.fixture';

jest.setTimeout(60_000);

type Variant = { lasyncro_variant_id: string; lasyncro_product_id: string };
type Shop = { shopId: number; userId: number; token: string; variant: Variant; stock: number; second: Variant; secondStock: number };
const HOUR = 3_600_000;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(async () => {
  await stopShopSnapshotJobDispatcher();
  jest.restoreAllMocks();
});

async function shopWithStock(): Promise<Shop> {
  expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
  const { shopId, ownerToken } = await provisionFt2Shop(crypto.randomBytes(4).toString('hex'));
  // The install's own demo orders would compete for the same stock.
  await withTenant(shopId, async (trx) => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').whereIn('lasyncro_order_id', trx('orders').where({ shop_id: shopId }).select('lasyncro_order_id'))
      .update({ status: 'fulfilled' });
  });
  const [variant, second] = await withTenant(shopId, (trx) => trx('variants').where({ shop_id: shopId })
    .orderBy('sku').limit(2).select('lasyncro_variant_id', 'lasyncro_product_id'));
  const userId = await withTenant(shopId, async (trx) =>
    (await trx('shop_memberships').where({ shop_id: shopId, role: 'owner' }).first('user_id')).user_id);
  const stockOf = async (v: Variant) => Number((await withTenant(shopId, (trx) => trx('inventory_truth')
    .where({ shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id }).sum({ n: 'available_quantity' }).first()))?.n ?? 0);
  const [stock, secondStock] = [await stockOf(variant), await stockOf(second)];
  expect(stock).toBeGreaterThanOrEqual(4);
  expect(secondStock).toBeGreaterThanOrEqual(1);
  return { shopId, userId, token: ownerToken, variant, stock, second, secondStock };
}

async function order(shop: Shop, quantity: number, o: { ageHours: number; blocked?: boolean; address?: boolean; second?: number }) {
  const orderId = crypto.randomUUID();
  const at = new Date(Date.now() - o.ageHours * HOUR);
  const line = (variant: Variant, units: number) => ({
    lasyncro_order_id: orderId, lasyncro_variant_id: variant.lasyncro_variant_id, lasyncro_product_id: variant.lasyncro_product_id,
    sku: null, title: 'Recovery line', quantity: units, unit_price: '10.00', line_total: (10 * units).toFixed(2),
  });
  const lines = [line(shop.variant, quantity), ...(o.second ? [line(shop.second, o.second)] : [])];
  await withTenant(shop.shopId, async (trx) => {
    await trx('orders').insert({
      lasyncro_order_id: orderId, shop_id: shop.shopId, payment_state: 'paid', currency: 'USD',
      total_price: '100.00', subtotal_price: '100.00', total_tax: '0.00',
      ...(o.address === false ? {} : {
        shipping_address1: '1 Test Street', shipping_city: 'Testville', shipping_zip: '10001', shipping_country_code: 'US',
      }),
      order_created_at: at, order_updated_at: at, created_at: at, updated_at: at,
    });
    await trx('external_order_identity_map').insert({
      lasyncro_order_id: orderId, shop_id: shop.shopId, platform: 'shopify',
      external_order_id: `${Date.now()}${crypto.randomInt(100_000, 999_999)}`,
    });
    for (const each of lines) {
      await trx('order_line_items').insert({ lasyncro_line_item_id: crypto.randomUUID(), ...each, created_at: at, updated_at: at });
      await trx('order_revenue_units').insert({
        lasyncro_revenue_unit_id: crypto.randomUUID(), ...each, fulfilled_quantity: 0, estimated_unit_cost: '1.00',
      });
    }
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').insert({
      lasyncro_fulfillment_id: crypto.randomUUID(), lasyncro_order_id: orderId, status: 'pending', status_updated_at: at,
    });
  });
  if (o.blocked) await block(shop, orderId, 'inventory', 'oversell', shop.variant.lasyncro_variant_id);
  if (o.blocked && o.second) await block(shop, orderId, 'inventory', 'oversell', shop.second.lasyncro_variant_id);
  return orderId;
}

const block = (shop: Shop, orderId: string, type: string, blockType: string, targetId: string | null) =>
  withTenant(shop.shopId, async (trx) => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_constraints').insert({
      constraint_id: crypto.randomUUID(), lasyncro_order_id: orderId, constraint_type: type, block_type: blockType,
      target_id: targetId, is_active: true, started_at: new Date(), created_at: new Date(), write_source: 'recovery_fixture',
    });
  });

const activeBlocks = async (shop: Shop, orderId: string): Promise<string[]> =>
  (await withTenant(shop.shopId, (trx) => trx('order_constraints')
    .where({ lasyncro_order_id: orderId, is_active: true }).select('constraint_type', 'block_type')))
    .map((row: any) => `${row.constraint_type}:${row.block_type}`).sort();

async function pool(shop: Shop): Promise<string[]> {
  const res = await request(app).get('/api/v1/wms/order-pool').set('Authorization', `Bearer ${shop.token}`);
  expect(res.status).toBe(200);
  return res.body.orders.map((row: any) => row.lasyncro_order_id);
}

/** Everything recovery must leave alone. */
const physical = (shop: Shop) => withTenant(shop.shopId, async (trx) => ({
  truth: await trx('inventory_truth').where({ shop_id: shop.shopId }).orderBy(['lasyncro_variant_id', 'location_code'])
    .select('lasyncro_variant_id', 'location_code', 'on_hand_quantity', 'reserved_quantity', 'available_quantity'),
  movements: await trx('inventory_movements').where({ shop_id: shop.shopId }).orderBy('lasyncro_inventory_movement_id')
    .pluck('lasyncro_inventory_movement_id'),
  allocations: await trx('pick_reservation_allocations').where({ shop_id: shop.shopId }).orderBy('allocation_id').pluck('allocation_id'),
  batches: await trx('pick_batches').where({ shop_id: shop.shopId }).orderBy('pick_batch_id').select('pick_batch_id', 'status'),
}));

/** The re-check that receiving and stowing already run. */
const stockArrived = (shop: Shop) => withTenant(shop.shopId, (trx) =>
  revalidateOrdersForReceivedVariants(trx, shop.shopId, [shop.variant.lasyncro_variant_id]));

const jobExists = async (shop: Shop) => !!(await withTenant(shop.shopId, (trx) =>
  trx('shop_snapshot_jobs').where({ shop_id: shop.shopId }).first('shop_id')));

/** Runs the real dispatcher until this shop's job is finished. */
async function runShopJob(shop: Shop) {
  expect(await jobExists(shop)).toBe(true);
  await startShopSnapshotJobDispatcher();
  for (let i = 0; i < 100 && await jobExists(shop); i++) await pause(150);
  await stopShopSnapshotJobDispatcher();
  expect(await jobExists(shop)).toBe(false);
}

/** A transaction the test holds open. */
const open = async (shop: Shop) => {
  const trx = await db.transaction();
  await setTenantContext(trx, shop.shopId);
  await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
  const pid = Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
  return { trx, pid };
};
const isWaiting = async (pid: number) => {
  for (let i = 0; i < 100; i++) {
    const { rows } = await systemQuery(db.raw('SELECT cardinality(pg_blocking_pids(?)) AS n', [pid]));
    if (Number(rows[0].n) > 0) return true;
    await pause(50);
  }
  return false;
};

const isBlocking = async (pid: number) => {
  for (let i = 0; i < 100; i++) {
    const { rows } = await systemQuery(db.raw('SELECT count(*) AS n FROM pg_stat_activity WHERE ? = ANY(pg_blocking_pids(pid))', [pid]));
    if (Number(rows[0].n) > 0) return true;
    await pause(50);
  }
  return false;
};

describe('stock comes back', () => {
  const releaseBatch = async (shop: Shop, orderId: string) => {
    const res = await request(app).post('/api/v1/wms/batch/release').set('Authorization', `Bearer ${shop.token}`)
      .send({ priority_order_ids: [orderId], exclusive: true });
    expect({ status: res.status, body: res.body }).toMatchObject({ status: 201, body: { order_count: 1 } });
    return res.body.pick_batch_id as string;
  };

  it('[RED] when an order is cancelled before picking, the waiting order returns to the Order Pool and nothing is released or reserved', async () => {
    const shop = await shopWithStock();
    const cancelled = await order(shop, shop.stock - 1, { ageHours: 1 });
    await releaseBatch(shop, cancelled);
    const waiting = await order(shop, shop.stock - 1, { ageHours: 3, blocked: true });
    const last = await withTenant(shop.shopId, async (trx) => {
      const identity = await trx('external_order_identity_map').where({ lasyncro_order_id: cancelled }).first('external_order_id');
      const newest = await trx('domain_events').where({ shop_id: shop.shopId }).max({ id: 'id' }).first();
      await trx('domain_events').insert({
        shop_id: shop.shopId, event_type: 'orders/cancelled', event_payload: { id: identity.external_order_id },
        event_time: new Date(), event_version: 1, external_event_id: `${identity.external_order_id}:cancelled:${Date.now()}`,
      });
      return Number(newest?.id ?? 0);
    });
    await pumpEvents(shop.shopId, last);
    const before = await physical(shop);
    const free = before.truth.filter((row: any) => row.lasyncro_variant_id === shop.variant.lasyncro_variant_id)
      .reduce((sum: number, row: any) => sum + Number(row.available_quantity), 0);
    expect(free).toBe(shop.stock); // fixture proof: the cancelled order's units really came back

    await runShopJob(shop);

    expect(await activeBlocks(shop, waiting)).toEqual([]);
    expect(await pool(shop)).toEqual([waiting]);
    expect(await physical(shop)).toEqual(before);
  });

  it('[GUARD] when a batch is cancelled its order returns to the pool and keeps its stock; the waiting order stays blocked', async () => {
    const shop = await shopWithStock();
    const released = await order(shop, shop.stock - 1, { ageHours: 1 });
    const batchId = await releaseBatch(shop, released);
    const waiting = await order(shop, shop.stock - 1, { ageHours: 3, blocked: true });
    const res = await request(app).post(`/api/v1/wms/batch/${batchId}/cancel`).set('Authorization', `Bearer ${shop.token}`).send({});
    expect(res.status).toBe(200);
    await runShopJob(shop);
    expect(await pool(shop)).toEqual([released]);
    expect(await activeBlocks(shop, waiting)).toEqual(['inventory:oversell']);
  });

  it('[RED] closing a stock review schedules the shop job that recovery runs in', async () => {
    const shop = await shopWithStock();
    const conflictId = crypto.randomUUID();
    await withTenant(shop.shopId, async (trx) => {
      const bin = await trx('inventory_truth').where({ shop_id: shop.shopId, lasyncro_variant_id: shop.variant.lasyncro_variant_id })
        .where('available_quantity', '>', 0).first('location_code');
      await trx('inventory_movements').insert({
        lasyncro_inventory_movement_id: crypto.randomUUID(), shop_id: shop.shopId,
        lasyncro_variant_id: shop.variant.lasyncro_variant_id, location_code: bin.location_code,
        movement_type: 'reservation_hold', quantity_delta: 1, reference_type: 'inventory_reconciliation_conflict',
        reference_id: conflictId, platform: 'wms', occurred_at: new Date(), triggered_by: 'fulfillment_review',
      });
      await trx('inventory_truth').where({ shop_id: shop.shopId, lasyncro_variant_id: shop.variant.lasyncro_variant_id, location_code: bin.location_code })
        .update({ reserved_quantity: trx.raw('reserved_quantity + 1'), available_quantity: trx.raw('available_quantity - 1') });
      await trx('shop_snapshot_jobs').where({ shop_id: shop.shopId }).delete();
    });
    await withTenant(shop.shopId, (trx) => releaseReviewedStock(trx, shop.shopId, conflictId));
    const back = await withTenant(shop.shopId, (trx) => trx('inventory_truth')
      .where({ shop_id: shop.shopId, lasyncro_variant_id: shop.variant.lasyncro_variant_id }).sum({ n: 'available_quantity' }).first());
    expect(Number(back?.n)).toBe(shop.stock); // fixture proof: the units really came back
    expect(await jobExists(shop)).toBe(true);
  });
});

describe('who gets the stock', () => {
  it('[RED] two blocked orders cannot both return on stock for one; the older one does', async () => {
    const shop = await shopWithStock();
    const newer = await order(shop, shop.stock - 1, { ageHours: 1, blocked: true });
    const older = await order(shop, shop.stock - 1, { ageHours: 3, blocked: true });
    await stockArrived(shop);
    expect(await pool(shop)).toEqual([older]);
    expect(await activeBlocks(shop, newer)).toEqual(['inventory:oversell']);
  });

  it('[RED] a flagged order comes first, and a smaller order may use what is left', async () => {
    const shop = await shopWithStock();
    const older = await order(shop, shop.stock - 1, { ageHours: 5, blocked: true });
    const flagged = await order(shop, shop.stock - 1, { ageHours: 1, blocked: true });
    const small = await order(shop, 1, { ageHours: 2, blocked: true });
    await withTenant(shop.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_fulfillment_status').where({ lasyncro_order_id: flagged }).update({ is_priority_flagged: true });
    });
    await stockArrived(shop);
    expect((await pool(shop)).sort()).toEqual([flagged, small].sort());
    expect(await activeBlocks(shop, older)).toEqual(['inventory:oversell']);
  });

  it('[RED] an order already in the pool keeps its place ahead of an older blocked order', async () => {
    const shop = await shopWithStock();
    const ready = await order(shop, shop.stock - 1, { ageHours: 1 });
    const older = await order(shop, shop.stock - 1, { ageHours: 5, blocked: true });
    await stockArrived(shop);
    expect(await pool(shop)).toEqual([ready]);
    expect(await activeBlocks(shop, older)).toEqual(['inventory:oversell']);
  });

  it('[RED] a later change to a waiting order does not let it skip the queue', async () => {
    const shop = await shopWithStock();
    const ready = await order(shop, shop.stock - 1, { ageHours: 1 });
    const waiting = await order(shop, shop.stock - 1, { ageHours: 5, blocked: true });
    const last = await withTenant(shop.shopId, (trx) => trx('domain_events').where({ shop_id: shop.shopId }).max({ id: 'id' }).first());
    const res = await request(app).patch(`/api/v1/orders/${waiting}/shipping-address`).set('Authorization', `Bearer ${shop.token}`)
      .send({ address1: '2 New Street', city: 'Testville', zip: '10002', countryCode: 'US' });
    expect({ status: res.status, body: res.body }).toMatchObject({ status: 200 });
    expect(await pumpEvents(shop.shopId, Number(last?.id ?? 0))).toBeGreaterThan(Number(last?.id ?? 0));
    expect(await activeBlocks(shop, waiting)).toEqual(['inventory:oversell']);
    expect(await pool(shop)).toEqual([ready]);
  });
});

describe('other blocking reasons', () => {
  it('[GUARD] an address problem stays and keeps the order out of the pool', async () => {
    const shop = await shopWithStock();
    const noAddress = await order(shop, 1, { ageHours: 5, blocked: true, address: false });
    const healthy = await order(shop, 1, { ageHours: 1, blocked: true });
    await stockArrived(shop);
    expect(await activeBlocks(shop, noAddress)).toEqual(expect.arrayContaining([expect.stringMatching(/^customer:/)]));
    expect(await pool(shop)).toEqual([healthy]);
  });

  it('[CONTRACT] an order held for its address loses its stock block only when stock is left after the waiting orders', async () => {
    const shop = await shopWithStock();
    const held = await order(shop, 2, { ageHours: 5, blocked: true, address: false });
    const waiting = await order(shop, shop.stock - 1, { ageHours: 1, blocked: true });
    await stockArrived(shop);
    expect(await pool(shop)).toEqual([waiting]);
    expect(await activeBlocks(shop, held)).toEqual(expect.arrayContaining(['inventory:oversell', 'customer:incomplete_address']));
    await withTenant(shop.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_fulfillment_status').where({ lasyncro_order_id: waiting }).update({ status: 'cancelled' });
    });
    await stockArrived(shop);
    expect(await activeBlocks(shop, held)).toEqual(['customer:incomplete_address']);
    expect(await pool(shop)).toEqual([]);
  });

  it('[GUARD] an undelivered return stays', async () => {
    const shop = await shopWithStock();
    const returned = await order(shop, 1, { ageHours: 5, blocked: true });
    await block(shop, returned, 'operational', 'returned_undelivered', crypto.randomUUID());
    await stockArrived(shop);
    expect(await activeBlocks(shop, returned)).toContain('operational:returned_undelivered');
    expect(await pool(shop)).toEqual([]);
  });

  it('[RED] an operational hold without a target stays', async () => {
    const shop = await shopWithStock();
    const held = await order(shop, 1, { ageHours: 5, blocked: true });
    await block(shop, held, 'operational', 'manual_hold', null);
    await stockArrived(shop);
    expect(await activeBlocks(shop, held)).toContain('operational:manual_hold');
    expect(await pool(shop)).toEqual([]);
  });
});

describe('the shop job cannot be lost or postponed forever', () => {
  it('[RED] a change made while the job runs gets its own run', async () => {
    const shop = await shopWithStock();
    let runs = 0;
    jest.spyOn(snapshotWorker, 'computeShopOperationalSnapshot').mockImplementation(async (id: string) => {
      if (Number(id) === shop.shopId && ++runs === 1) {
        await withTenant(shop.shopId, (trx) => enqueueShopSnapshotJob(trx, shop.shopId));
      }
      return undefined as any;
    });
    await withTenant(shop.shopId, (trx) => enqueueShopSnapshotJob(trx, shop.shopId));
    await startShopSnapshotJobDispatcher();
    for (let i = 0; i < 80 && runs < 2; i++) await pause(150);
    expect(runs).toBe(2);
  });

  it('[RED] constant activity cannot hold the job back', async () => {
    const shop = await shopWithStock();
    let runs = 0;
    jest.spyOn(snapshotWorker, 'computeShopOperationalSnapshot').mockImplementation(async (id: string) => {
      if (Number(id) === shop.shopId) runs += 1;
      return undefined as any;
    });
    await withTenant(shop.shopId, (trx) => trx('shop_snapshot_jobs').where({ shop_id: shop.shopId }).delete());
    await startShopSnapshotJobDispatcher();
    const end = Date.now() + 9_000; // more than four times the 2 s wait
    while (Date.now() < end && runs === 0) {
      await withTenant(shop.shopId, (trx) => enqueueShopSnapshotJob(trx, shop.shopId));
      await pause(400);
    }
    expect(runs).toBeGreaterThan(0);
  });
});

const allBlocks = (shop: Shop) => withTenant(shop.shopId, (trx) => trx('order_constraints as oc')
  .join('orders as o', 'o.lasyncro_order_id', 'oc.lasyncro_order_id').where('o.shop_id', shop.shopId)
  .orderBy('oc.constraint_id').select('oc.*'));

describe('orders with several products', () => {
  it('[GUARD] an order returns only when all of it fits, and otherwise uses no stock', async () => {
    const shop = await shopWithStock();
    const incomplete = await order(shop, shop.stock - 1, { ageHours: 5, blocked: true, second: shop.secondStock + 1 });
    const simple = await order(shop, shop.stock - 1, { ageHours: 1, blocked: true });
    await stockArrived(shop);
    expect(await pool(shop)).toEqual([simple]);
    expect(await activeBlocks(shop, incomplete)).not.toEqual([]);
  });

  it('[GUARD] both products are checked, whichever one arrived', async () => {
    const shop = await shopWithStock();
    const both = await order(shop, 1, { ageHours: 5, blocked: true, second: shop.secondStock });
    await stockArrived(shop); // reports only the first product
    expect(await activeBlocks(shop, both)).toEqual([]);
    expect(await pool(shop)).toEqual([both]);
  });
});

describe('recovery is repeatable and stays inside one shop', () => {
  it('[RED] a second run writes nothing, and automatic release stays a separate step', async () => {
    const shop = await shopWithStock();
    await withTenant(shop.shopId, (trx) => trx('shop_wms_settings').where({ shop_id: shop.shopId }).update({ auto_release_enabled: true }));
    const older = await order(shop, shop.stock - 1, { ageHours: 5, blocked: true });
    await order(shop, shop.stock - 1, { ageHours: 1, blocked: true });
    const before = await physical(shop);
    await stockArrived(shop);
    const first = await allBlocks(shop);
    await stockArrived(shop);
    await withTenant(shop.shopId, (trx) => enqueueShopSnapshotJob(trx, shop.shopId));
    await runShopJob(shop);
    expect(await allBlocks(shop)).toEqual(first);
    expect(await pool(shop)).toEqual([older]);
    expect(await physical(shop)).toEqual(before); // no batch, although automatic release is on
  });

  it('[GUARD] another shop is not touched, and cannot be reached from this one', async () => {
    const [mine, other] = [await shopWithStock(), await shopWithStock()];
    const own = await order(mine, 1, { ageHours: 1, blocked: true });
    await order(other, 1, { ageHours: 1, blocked: true });
    const before = { blocks: await allBlocks(other), physical: await physical(other) };
    await stockArrived(mine);
    expect(await pool(mine)).toEqual([own]);
    expect({ blocks: await allBlocks(other), physical: await physical(other) }).toEqual(before);
    await expect(withTenant(mine.shopId, (trx) => recoverBlockedOrders(trx, other.shopId))).rejects.toThrow('LOCATION_TENANT_CONTEXT_INVALID');
  });
});

describe('real overlap', () => {
  const cancelInside = async (shop: Shop, trx: any, orderId: string) => {
    const identity = await trx('external_order_identity_map').where({ lasyncro_order_id: orderId }).first('external_order_id');
    await handleOrdersCancelled({
      domainEvent: { shop_id: shop.shopId, event_type: 'orders/cancelled', event_payload: { id: identity.external_order_id } },
      domain_event_id: 0, canonicalEventTime: new Date(), trx,
    });
  };

  it('[CONTRACT] recovery waits for a running release and then sees its reservation', async () => {
    const shop = await shopWithStock();
    const ready = await order(shop, shop.stock - 1, { ageHours: 1 });
    const waiting = await order(shop, shop.stock - 1, { ageHours: 5, blocked: true });
    const [release, recovery] = [await open(shop), await open(shop)];
    try {
      const batch = await runWithTenantContext(shop.shopId, () =>
        releaseBatchInside(release.trx, shop.shopId, 'manual', shop.userId, null, null, [ready], true));
      expect(batch).toMatchObject({ order_count: 1 });
      const running = recoverBlockedOrders(recovery.trx, shop.shopId);
      expect(await isWaiting(recovery.pid)).toBe(true);
      await release.trx.commit();
      await running;
      await recovery.trx.commit();
    } finally {
      for (const { trx } of [release, recovery]) if (!trx.isCompleted()) await trx.rollback();
    }
    expect(await activeBlocks(shop, waiting)).toEqual(['inventory:oversell']);
    expect(await pool(shop)).toEqual([]);
  });

  it('[CONTRACT] recovery waits for a change to a waiting order, then gives its turn to the next one', async () => {
    const shop = await shopWithStock();
    const leaving = await order(shop, shop.stock - 1, { ageHours: 5, blocked: true });
    const next = await order(shop, shop.stock - 1, { ageHours: 1, blocked: true });
    const [change, recovery] = [await open(shop), await open(shop)];
    try {
      await cancelInside(shop, change.trx, leaving);
      const running = recoverBlockedOrders(recovery.trx, shop.shopId);
      expect(await isWaiting(recovery.pid)).toBe(true);
      await change.trx.commit();
      await running;
      await recovery.trx.commit();
    } finally {
      for (const { trx } of [change, recovery]) if (!trx.isCompleted()) await trx.rollback();
    }
    expect(await pool(shop)).toEqual([next]);
  });

  it('[CONTRACT] a receipt never waits for a cancellation that needs its stock; the shop job finishes the work', async () => {
    const shop = await shopWithStock();
    const leaving = await order(shop, shop.stock - 1, { ageHours: 5, blocked: true });
    const next = await order(shop, shop.stock - 1, { ageHours: 1, blocked: true });
    const [change, receipt] = [await open(shop), await open(shop)];
    const stockRows = (trx: any) => trx('inventory_truth')
      .where({ shop_id: shop.shopId, lasyncro_variant_id: shop.variant.lasyncro_variant_id });
    try {
      await cancelInside(shop, change.trx, leaving);
      await stockRows(receipt.trx).forUpdate().select('location_code'); // as a stow does
      const wantsStock = stockRows(change.trx).forUpdate().select('location_code').then((rows: unknown) => rows);
      expect(await isWaiting(change.pid)).toBe(true);
      await revalidateOrdersForReceivedVariants(receipt.trx, shop.shopId, [shop.variant.lasyncro_variant_id]);
      await enqueueShopSnapshotJob(receipt.trx, shop.shopId); // the receipt's transaction still works
      await receipt.trx.commit();
      await wantsStock;
      await change.trx.commit();
    } finally {
      for (const { trx } of [change, receipt]) if (!trx.isCompleted()) await trx.rollback();
    }
    expect(await activeBlocks(shop, next)).toEqual(['inventory:oversell']);
    await runShopJob(shop);
    expect(await pool(shop)).toEqual([next]);
  });
});

describe('other events that let an order return', () => {
  it('[RED] sending an undelivered return again also rechecks its stock', async () => {
    const shop = await shopWithStock();
    const returned = await order(shop, 1, { ageHours: 5, blocked: true });
    const returnJobId = await createUndeliveredReturnJob({
      shopId: shop.shopId, lasyncroOrderId: returned, undeliveredReason: 'not_claimed', operatorId: shop.userId,
    });
    await withTenant(shop.shopId, (trx) => trx('shop_snapshot_jobs').where({ shop_id: shop.shopId }).delete());
    await setOwnerDecision({ shopId: shop.shopId, returnJobId, decision: 'reship', decidedBy: shop.userId } as any);
    await runShopJob(shop);
    expect(await pool(shop)).toEqual([returned]);
  });

  it('[GUARD] a fixed address returns the order when its stock is there too', async () => {
    const shop = await shopWithStock();
    const waiting = await order(shop, 1, { ageHours: 5, blocked: true, address: false });
    const last = await withTenant(shop.shopId, (trx) => trx('domain_events').where({ shop_id: shop.shopId }).max({ id: 'id' }).first());
    await stockArrived(shop);
    expect(await pool(shop)).toEqual([]);
    const res = await request(app).patch(`/api/v1/orders/${waiting}/shipping-address`).set('Authorization', `Bearer ${shop.token}`)
      .send({ address1: '2 New Street', city: 'Testville', zip: '10002', countryCode: 'US' });
    expect(res.status).toBe(200);
    await pumpEvents(shop.shopId, Number(last?.id ?? 0));
    await runShopJob(shop);
    expect(await pool(shop)).toEqual([waiting]);
  });
});

// ── Independent review, 2026-12-27 ───────────────────────────────────────────

const lastEventId = async (shop: Shop) => Number((await withTenant(shop.shopId, (trx) =>
  trx('domain_events').where({ shop_id: shop.shopId }).max({ id: 'id' }).first()))?.id ?? 0);

/** A new Shopify order, through the real order event. */
async function newOrder(shop: Shop, quantity: number): Promise<string> {
  const externalId = `${Date.now()}${crypto.randomInt(100, 999)}`;
  const last = await lastEventId(shop);
  await withTenant(shop.shopId, async (trx) => {
    const product = await trx('external_product_identity_map')
      .where({ shop_id: shop.shopId, platform: 'shopify', lasyncro_variant_id: shop.variant.lasyncro_variant_id }).first('external_variant_id');
    await trx('domain_events').insert({
      shop_id: shop.shopId, event_type: 'orders/create', event_time: new Date(), event_version: 1, external_event_id: `recovery:${externalId}`,
      event_payload: {
        id: externalId, currency: 'USD', total_price: 10 * quantity, subtotal_price: 10 * quantity, total_tax: 0,
        displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED',
        shipping_address: { address1: '1 Test St', city: 'Testville', zip: '10001', country_code: 'US' },
        line_items: [{ id: `${externalId}1`, variant_id: product.external_variant_id, quantity, price: '10.00' }],
      },
    });
  });
  await pumpEvents(shop.shopId, last);
  return withTenant(shop.shopId, async (trx) => {
    const identity = await trx('external_order_identity_map').where({ shop_id: shop.shopId, external_order_id: externalId }).first('lasyncro_order_id');
    const demand = await trx('order_revenue_units').where({ lasyncro_order_id: identity.lasyncro_order_id }).sum({ n: 'quantity' }).first();
    expect(Number(demand?.n)).toBe(quantity); // fixture proof
    return identity.lasyncro_order_id;
  });
}

const releaseAll = (shop: Shop) => request(app).post('/api/v1/wms/batch/release')
  .set('Authorization', `Bearer ${shop.token}`).send({});

describe('orders that enter the pool compete for stock too', () => {
  it('[RED] a new order cannot use units a pool order needs; release then finds no shortage', async () => {
    const shop = await shopWithStock();
    const ready = await order(shop, shop.stock - 1, { ageHours: 1 });
    const older = await order(shop, 2, { ageHours: 5, blocked: true });
    const tooMuch = await newOrder(shop, 2);
    const fits = await newOrder(shop, 1);
    expect(await activeBlocks(shop, tooMuch)).toEqual(['inventory:oversell']);
    expect((await pool(shop)).sort()).toEqual([ready, fits].sort());
    await runShopJob(shop);
    expect((await pool(shop)).sort()).toEqual([ready, fits].sort());
    expect(await activeBlocks(shop, older)).toEqual(['inventory:oversell']);

    const onHand = (await physical(shop)).truth.map((row: any) => Number(row.on_hand_quantity));
    const res = await releaseAll(shop);
    expect({ status: res.status, body: res.body }).toMatchObject({ status: 201, body: { order_count: 2, newly_blocked_orders: [] } });
    const after = await physical(shop);
    expect(after.truth.map((row: any) => Number(row.on_hand_quantity))).toEqual(onHand);
    expect(after.truth.every((row: any) => Number(row.available_quantity) >= 0)).toBe(true);
  });

  it('[RED] a new order cannot pass an older one while returned stock is not yet handed out', async () => {
    const shop = await shopWithStock();
    const older = await order(shop, shop.stock - 1, { ageHours: 5, blocked: true });
    const newer = await newOrder(shop, shop.stock - 1);
    expect(await pool(shop)).toEqual([]);
    await runShopJob(shop);
    expect(await pool(shop)).toEqual([older]);
    expect(await activeBlocks(shop, newer)).toEqual(['inventory:oversell']);
  });

  it('[GUARD] another event on a pool order does not cost it its place', async () => {
    const shop = await shopWithStock();
    await order(shop, shop.stock - 1, { ageHours: 5, blocked: true });
    const ready = await order(shop, shop.stock - 1, { ageHours: 1 });
    const last = await lastEventId(shop);
    await withTenant(shop.shopId, async (trx) => {
      const identity = await trx('external_order_identity_map').where({ lasyncro_order_id: ready }).first('external_order_id');
      await trx('domain_events').insert({
        shop_id: shop.shopId, event_type: 'orders/constraints_reevaluated', event_payload: { id: identity.external_order_id },
        event_time: new Date(), event_version: 1, external_event_id: `recovery:reevaluate:${ready}`,
      });
    });
    await pumpEvents(shop.shopId, last);
    expect(await pool(shop)).toEqual([ready]);
  });

  it('[RED] a fixed address does not let an order take units a pool order needs', async () => {
    const shop = await shopWithStock();
    const ready = await order(shop, shop.stock - 1, { ageHours: 1 });
    const held = await order(shop, 2, { ageHours: 5, address: false });
    await block(shop, held, 'customer', 'incomplete_address', null);
    const last = await lastEventId(shop);
    const res = await request(app).patch(`/api/v1/orders/${held}/shipping-address`).set('Authorization', `Bearer ${shop.token}`)
      .send({ address1: '2 New Street', city: 'Testville', zip: '10002', countryCode: 'US' });
    expect(res.status).toBe(200);
    await pumpEvents(shop.shopId, last);
    expect(await activeBlocks(shop, held)).toEqual(['inventory:oversell']);
    expect(await pool(shop)).toEqual([ready]);
  });

  it('[RED] nor does sending an undelivered return again', async () => {
    const shop = await shopWithStock();
    const ready = await order(shop, shop.stock - 1, { ageHours: 1 });
    const returned = await order(shop, 2, { ageHours: 5 });
    const returnJobId = await createUndeliveredReturnJob({
      shopId: shop.shopId, lasyncroOrderId: returned, undeliveredReason: 'not_claimed', operatorId: shop.userId,
    });
    await setOwnerDecision({ shopId: shop.shopId, returnJobId, decision: 'reship', decidedBy: shop.userId } as any);
    expect(await activeBlocks(shop, returned)).toEqual(['inventory:oversell']);
    expect(await pool(shop)).toEqual([ready]);
  });

  it('[RED] two orders entering at the same moment cannot both take the last units', async () => {
    const shop = await shopWithStock();
    const [first, second] = [await order(shop, shop.stock - 1, { ageHours: 2 }), await order(shop, shop.stock - 1, { ageHours: 5 })];
    for (const id of [first, second]) await block(shop, id, 'operational', 'manual_hold', null);
    const lift = (trx: any, id: string) => runWithTenantContext(shop.shopId, () =>
      resolveOperationalBlockHandler({ decision_id: 'recovery', entity_id: id, shop_id: shop.shopId } as any, trx) as Promise<any>);
    const [a, b] = [await open(shop), await open(shop)];
    try {
      await lift(a.trx, first);
      const other = lift(b.trx, second);
      expect(await isWaiting(b.pid)).toBe(true);
      await a.trx.commit();
      await other;
      await b.trx.commit();
    } finally {
      for (const { trx } of [a, b]) if (!trx.isCompleted()) await trx.rollback();
    }
    expect(await pool(shop)).toEqual([first]);
    expect(await activeBlocks(shop, second)).toEqual(['inventory:oversell']);
  });
});

const jobRow = (shopId: number) => withTenant(shopId, (trx) => trx('shop_snapshot_jobs').where({ shop_id: shopId })
  .first(trx.raw('scheduled_at::text AS due'), trx.raw('extract(epoch FROM now() - scheduled_at) AS age'), trx.raw('xmin::text AS version')));
const makeDue = (shopId: number, ago = '1 minute') => withTenant(shopId, (trx) => trx('shop_snapshot_jobs')
  .insert({ shop_id: shopId, scheduled_at: trx.raw(`now() - interval '${ago}'`) }).onConflict('shop_id').merge());
const emptyShop = () => systemTransaction((trx) => createTenantShop(trx, `recovery-${crypto.randomUUID()}`));
const until = async (done: () => Promise<boolean> | boolean, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end;) { if (await done()) return true; await pause(100); }
  return false;
};
type Begin = (trx: any) => Promise<void>;
const snapshots = (work: (shopId: number, begin: Begin) => Promise<void>) => jest.spyOn(snapshotWorker, 'computeShopOperationalSnapshot')
  .mockImplementation((async (id: string, _date: unknown, options?: { onTransaction?: Begin }) => {
    await work(Number(id), options?.onTransaction ?? (async () => {}));
  }) as any);
const running = async (sql: string, bindings: any[]) => Number((await systemQuery(db.raw(sql, bindings))).rows[0].n);

describe('the shop job makes progress for every shop', () => {
  it('[RED] however many requests arrive, the due time stays and each one is still noticed', async () => {
    const shopId = await emptyShop();
    await withTenant(shopId, (trx) => enqueueShopSnapshotJob(trx, shopId));
    const before = await jobRow(shopId);
    await withTenant(shopId, async (trx) => { for (let i = 0; i < 1_000; i++) await enqueueShopSnapshotJob(trx, shopId); });
    const after = await jobRow(shopId);
    expect(after.due).toBe(before.due);
    expect(after.version).not.toBe(before.version);
  });

  it('[RED] twenty failing shops do not keep the next one waiting', async () => {
    const failing: number[] = [];
    for (let i = 0; i < 20; i++) failing.push(await emptyShop());
    const healthy = await emptyShop();
    snapshots(async (id) => { if (failing.includes(id)) throw new Error('test failure'); });
    for (const id of failing) await makeDue(id, '2 days');
    await makeDue(healthy, '1 day');
    await startShopSnapshotJobDispatcher();
    expect(await until(async () => !(await jobRow(healthy)), 12_000)).toBe(true);
    await stopShopSnapshotJobDispatcher();
    for (const id of failing) expect(await jobRow(id)).toBeDefined(); // kept for a retry
    for (const id of failing) await withTenant(id, (trx) => trx('shop_snapshot_jobs').where({ shop_id: id }).delete());
  });

  it('[RED] a shop that is locked or stuck does not stop the others, and gets its turn later', async () => {
    const [locked, stuck, healthy] = [await shopWithStock(), await emptyShop(), await emptyShop()];
    const waiting = await order(locked, 1, { ageHours: 1, blocked: true });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    snapshots(async (id) => { if (id === stuck) await gate; });
    await makeDue(locked.shopId, '3 days'); await makeDue(stuck, '2 days'); await makeDue(healthy, '1 day');
    const holder = await open(locked);
    try {
      await holder.trx.raw('SELECT pg_advisory_xact_lock(1305, ?)', [locked.shopId]);
      await startShopSnapshotJobDispatcher({ shopTimeLimitMs: 3_000 });
      expect(await until(async () => !(await jobRow(healthy)), 20_000)).toBe(true);
      expect(await jobRow(locked.shopId)).toBeDefined();
      expect(await activeBlocks(locked, waiting)).toEqual(['inventory:oversell']);
    } finally {
      release();
      await holder.trx.rollback();
      await stopShopSnapshotJobDispatcher();
    }
    await makeDue(locked.shopId);
    await runShopJob(locked);
    expect(await pool(locked)).toEqual([waiting]);
  });

  it('[RED] when the dispatcher leaves a stuck shop, that shop\'s work has ended', async () => {
    const [stuck, healthy] = [await shopWithStock(), await emptyShop()];
    await makeDue(stuck.shopId);
    await runShopJob(stuck); // writes today's brief
    await makeDue(stuck.shopId, '2 days'); await makeDue(healthy, '1 day');
    const holder = await open(stuck);
    try {
      const brief = await holder.trx('daily_operational_brief_snapshot').where({ shop_id: stuck.shopId }).forUpdate();
      expect(brief.length).toBeGreaterThan(0); // fixture proof: the last step must wait for this
      await startShopSnapshotJobDispatcher({ shopTimeLimitMs: 2_000 });
      expect(await isBlocking(holder.pid)).toBe(true);
      expect(await until(async () => !(await jobRow(healthy)), 15_000)).toBe(true);
      expect(await running('SELECT count(*) AS n FROM pg_stat_activity WHERE ? = ANY(pg_blocking_pids(pid))', [holder.pid])).toBe(0);
      expect(await jobRow(stuck.shopId)).toBeDefined(); // kept for a retry
    } finally {
      await stopShopSnapshotJobDispatcher();
      await holder.trx.rollback();
    }
    await makeDue(stuck.shopId);
    await runShopJob(stuck);
  });

  it('[RED] slow shops are ended one by one and never pile up', async () => {
    const slow: number[] = [];
    for (let i = 0; i < 6; i++) slow.push(await emptyShop());
    const healthy = await emptyShop();
    snapshots(async (id, begin) => {
      if (slow.includes(id)) await withTenant(id, async (trx) => { await begin(trx); await trx.raw('SELECT pg_sleep(20)'); });
    });
    for (const id of slow) await makeDue(id, '2 days');
    await makeDue(healthy, '1 day');
    let most = 0;
    await startShopSnapshotJobDispatcher({ shopTimeLimitMs: 500 });
    const done = await until(async () => {
      most = Math.max(most, await running(`SELECT count(*) AS n FROM pg_stat_activity
        WHERE state = 'active' AND query = 'SELECT pg_sleep(20)' AND datname = current_database()`, []));
      return !(await jobRow(healthy));
    }, 15_000);
    await stopShopSnapshotJobDispatcher();
    expect({ done, most }).toEqual({ done: true, most: 1 });
    for (const id of slow) expect(Number((await jobRow(id)).age)).toBeLessThan(0); // retried later, behind the others
    for (const id of slow) await withTenant(id, (trx) => trx('shop_snapshot_jobs').where({ shop_id: id }).delete());
  });

  it('[CONTRACT] a write that fails halfway changes nothing, and the retry finishes', async () => {
    const shop = await shopWithStock();
    const orders = [await order(shop, 1, { ageHours: 5, blocked: true }), await order(shop, 1, { ageHours: 1, blocked: true })];
    const before = await allBlocks(shop);
    const real = constraintProjection.projectOrderConstraints;
    let writes = 0;
    const spy = jest.spyOn(constraintProjection, 'projectOrderConstraints').mockImplementation(async (...args) => {
      if (++writes === 2) throw new Error('test write failure');
      return real(...args);
    });
    await makeDue(shop.shopId);
    await startShopSnapshotJobDispatcher();
    expect(await until(() => writes >= 2, 10_000)).toBe(true);
    await stopShopSnapshotJobDispatcher();
    expect(await allBlocks(shop)).toEqual(before);
    expect(await jobExists(shop)).toBe(true);
    spy.mockRestore();
    await makeDue(shop.shopId);
    await runShopJob(shop);
    expect((await pool(shop)).sort()).toEqual([...orders].sort());
  });

  it('[RED] a long queue is handled in turns, in the same order and with the same totals', async () => {
    const shop = await shopWithStock();
    const newest = await order(shop, 1, { ageHours: 1, blocked: true });
    const oldest = await order(shop, 1, { ageHours: 9, blocked: true });
    const middle = await order(shop, shop.stock - 1, { ageHours: 5, blocked: true });
    const turn = () => withTenant(shop.shopId, (trx) => recoverBlockedOrders(trx, shop.shopId, { maxChangedOrders: 1 }));
    expect(await turn()).toBe(false);
    expect(await pool(shop)).toEqual([oldest]);
    await turn();
    expect((await pool(shop)).sort()).toEqual([oldest, middle].sort());
    expect(await turn()).toBe(true);
    expect(await activeBlocks(shop, newest)).toEqual(['inventory:oversell']);
  });
});

describe('two workers', () => {
  /** A real second worker: the built dispatcher in its own process. */
  const children: Array<ReturnType<typeof spawn>> = [];
  const worker = async (options = {}) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      import { pathToFileURL } from 'node:url';
      import { createInterface } from 'node:readline';
      const jobs = await import(pathToFileURL('apps/backend/dist/workers/projections/shopSnapshotJob.dispatcher.js').href);
      createInterface({ input: process.stdin }).on('line', () => jobs.startShopSnapshotJobDispatcher(${JSON.stringify(options)}));
      console.log('WORKER_READY');`], { cwd: process.cwd(), env: process.env });
    children.push(child);
    let output = '';
    child.stdout!.on('data', (data) => { output += data; });
    child.stderr!.on('data', (data) => { output += data; });
    if (!await until(() => output.includes('WORKER_READY'), 20_000)) throw new Error(`worker did not start: ${output.slice(-2_000)}`);
    return { start: () => child.stdin!.write('start\n'), freeze: () => child.kill('SIGSTOP'), thaw: () => child.kill('SIGCONT'), output: () => output };
  };
  afterEach(() => { for (const child of children.splice(0)) child.kill('SIGKILL'); });

  const waiters = (n: number) => until(async () => await running(
    `SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`, []) >= n, 6_000);
  /** Makes a shop's run wait at its last step. */
  const holdBrief = async (shop: Shop) => {
    await makeDue(shop.shopId);
    await runShopJob(shop); // writes today's brief
    const holder = await open(shop);
    expect((await holder.trx('daily_operational_brief_snapshot').where({ shop_id: shop.shopId }).forUpdate()).length).toBeGreaterThan(0);
    return holder;
  };

  it('[RED] a worker that fails to take a job does not shorten the lease of the worker that has it', async () => {
    const shopId = await emptyShop();
    const [first, second] = [await worker(), await worker()];
    await makeDue(shopId);
    const holder = await db.transaction();
    const later = await db.transaction();
    try {
      for (const trx of [holder, later]) await setTenantContext(trx, shopId);
      await holder('shop_snapshot_jobs').where({ shop_id: shopId }).forUpdate();
      first.start();
      expect(await waiters(1)).toBe(true);
      const enqueue = enqueueShopSnapshotJob(later, shopId); // next in line after the first worker
      expect(await waiters(2)).toBe(true);
      second.start();
      expect(await waiters(3)).toBe(true);
      await holder.rollback();
      await enqueue;
      first.freeze();
      const lease = await jobRow(shopId);
      expect(Number(lease.age)).toBeLessThan(-60); // fixture proof: the first worker has it
      await pause(6_000); // the second worker's wait for the row times out
      await later.commit();
      await pause(3_000);
      expect((await jobRow(shopId)).due).toBe(lease.due);
      first.thaw();
      expect(await until(async () => !(await jobRow(shopId)), 15_000)).toBe(true);
    } finally {
      await holder.rollback(); await later.rollback();
    }
  });

  it('[RED] while an expired run still has work in the database, no other worker starts the shop', async () => {
    const shop = await shopWithStock();
    const holder = await holdBrief(shop);
    const [first, second] = [await worker({ shopTimeLimitMs: 4_000 }), await worker()];
    const waiting = await order(shop, 1, { ageHours: 1, blocked: true });
    await makeDue(shop.shopId);
    const runs = async () => (await systemQuery(db.raw(
      `SELECT DISTINCT application_name AS name FROM pg_stat_activity WHERE application_name LIKE ?`, [`shop-job-${shop.shopId}-%`])))
      .rows.map((row: any) => row.name);
    try {
      first.start();
      expect(await isBlocking(holder.pid)).toBe(true);
      first.freeze(); // it can neither finish nor cancel
      const mine = await runs();
      expect(mine).toHaveLength(1);
      await holder.trx.rollback();
      await makeDue(shop.shopId); // its lease has run out
      second.start();
      const seen = new Set<string>(mine);
      let finished = false;
      for (const end = Date.now() + 5_000; Date.now() < end; await pause(20)) {
        for (const name of await runs()) seen.add(name);
        finished ||= !(await jobRow(shop.shopId));
      }
      expect({ runs: [...seen], finished }).toEqual({ runs: mine, finished: false });
      first.thaw(); // now it notices that its time is over
      expect(await until(async () => (await runs()).length === 0, 8_000)).toBe(true);
      await makeDue(shop.shopId);
      expect(await until(async () => !(await jobRow(shop.shopId)), 12_000)).toBe(true);
      expect(await pool(shop)).toEqual([waiting]);
    } finally {
      await holder.trx.rollback();
    }
  });

  it.each(['completes', 'fails'])('[RED] a run that %s after another worker took over leaves that worker\'s job alone', async (end) => {
    const shop = await shopWithStock();
    const holder = await holdBrief(shop);
    const second = await worker();
    let resume: () => void = () => {};
    const gate = new Promise<void>((resolve) => { resume = resolve; });
    let reached = false;
    const spy = snapshots(async () => { reached = true; await gate; if (end === 'fails') throw new Error('test failure'); });
    await makeDue(shop.shopId);
    try {
      await startShopSnapshotJobDispatcher();
      expect(await until(() => reached, 8_000)).toBe(true);
      await makeDue(shop.shopId); // the lease ran out between two steps
      second.start();
      expect(await isBlocking(holder.pid)).toBe(true); // the second worker is at its last step
      second.freeze();
      await withTenant(shop.shopId, (trx) => enqueueShopSnapshotJob(trx, shop.shopId));
      const lease = await jobRow(shop.shopId);
      expect(Number(lease.age)).toBeLessThan(-60);
      await holder.trx.rollback();
      resume();
      await stopShopSnapshotJobDispatcher(); // waits for the first run to end
      expect((await jobRow(shop.shopId))?.due).toBe(lease.due);
      second.thaw();
      expect(await until(async () => !(await jobRow(shop.shopId)), 15_000)).toBe(true);
    } finally {
      resume();
      spy.mockRestore();
      await holder.trx.rollback();
    }
  });
});

describe('a very long queue', () => {
  const BLOCKED = 66_000; // more than one statement can take as parameters (65,535)

  /** What autovacuum does in a real database. Needs the table owner. */
  const updateStatistics = async () => {
    const owner = knexFactory({ client: 'pg', pool: { min: 0, max: 1 }, connection: {
      host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
      user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD,
    } });
    try {
      await owner.raw('ANALYZE orders, order_line_items, order_revenue_units, order_fulfillment_status, order_constraints');
    } finally {
      await owner.destroy();
    }
  };
  /** `count` orders for one unit each, the first one the oldest. IDs are hashes, so ID order is not priority. */
  const manyOrders = async (shop: Shop, count: number) => {
    const many = `(SELECT md5('${shop.shopId}-' || n)::uuid AS id, now() - interval '300 days' + n * interval '1 minute' AS at
      FROM generate_series(1, ${count}) n) many`;
    const { lasyncro_variant_id: variant, lasyncro_product_id: product } = shop.variant;
    await withTenant(shop.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx.raw(`INSERT INTO orders (lasyncro_order_id, shop_id, aggregate_version, payment_state, currency, total_price, subtotal_price, total_tax,
          shipping_address1, shipping_city, shipping_zip, shipping_country_code, order_created_at, order_updated_at, created_at, updated_at)
        SELECT id, ?, 1, 'paid', 'USD', 10, 10, 0, '1 Test Street', 'Testville', '10001', 'US', at, at, at, at FROM ${many}`, [shop.shopId]);
      await trx.raw(`INSERT INTO order_line_items (lasyncro_line_item_id, lasyncro_order_id, lasyncro_variant_id, lasyncro_product_id, title, quantity, unit_price, line_total, created_at, updated_at)
        SELECT gen_random_uuid(), id, ?::uuid, ?::uuid, 'Long queue', 1, 10, 10, at, at FROM ${many}`, [variant, product]);
      await trx.raw(`INSERT INTO order_revenue_units (lasyncro_revenue_unit_id, lasyncro_order_id, lasyncro_variant_id, lasyncro_product_id, title, quantity, unit_price, line_total, fulfilled_quantity, estimated_unit_cost)
        SELECT gen_random_uuid(), id, ?::uuid, ?::uuid, 'Long queue', 1, 10, 10, 0, 1 FROM ${many}`, [variant, product]);
      await trx.raw(`INSERT INTO order_fulfillment_status (lasyncro_fulfillment_id, lasyncro_order_id, status, status_updated_at)
        SELECT gen_random_uuid(), id, 'pending', at FROM ${many}`);
    });
    await updateStatistics(); // each block is checked against its order
    const oldest = await withTenant(shop.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx.raw(`INSERT INTO order_constraints (constraint_id, lasyncro_order_id, constraint_type, block_type, target_id, is_active, started_at, created_at, write_source)
        SELECT gen_random_uuid(), id, 'inventory', 'oversell', ?::uuid, true, at, at, 'recovery_fixture' FROM ${many}`, [variant]);
      return (await trx('orders').where({ shop_id: shop.shopId }).whereRaw(`order_created_at < now() - interval '100 days'`)
        .whereRaw(`order_created_at > now() - interval '301 days'`).orderBy('order_created_at').limit(400).pluck('lasyncro_order_id')) as string[];
    });
    await updateStatistics();
    return oldest;
  };
  const returned = (shop: Shop, ids: string[]) => withTenant(shop.shopId, async (trx) => {
    const blocked = new Set(await trx('order_constraints').whereIn('lasyncro_order_id', ids).where({ is_active: true }).pluck('lasyncro_order_id'));
    const total = await trx('order_constraints as oc').join('orders as o', 'o.lasyncro_order_id', 'oc.lasyncro_order_id')
      .where({ 'o.shop_id': shop.shopId, 'oc.is_active': true }).countDistinct({ n: 'oc.lasyncro_order_id' }).first();
    return { ids: ids.filter((id) => !blocked.has(id)), blocked: Number(total!.n) };
  });

  it('[RED] a queue longer than one statement can name recovers in turns, by priority, while other shops go on', async () => {
    const shop = await shopWithStock();
    const healthy = await emptyShop();
    await withTenant(shop.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      const row = await trx('inventory_truth').where({ shop_id: shop.shopId, lasyncro_variant_id: shop.variant.lasyncro_variant_id })
        .where('available_quantity', '>', 0).first();
      const more = 260 - shop.stock;
      await trx('inventory_truth').where({ shop_id: shop.shopId, lasyncro_variant_id: shop.variant.lasyncro_variant_id, location_code: row.location_code })
        .update({ on_hand_quantity: Number(row.on_hand_quantity) + more, available_quantity: Number(row.available_quantity) + more });
    });
    const ready = await order(shop, 10, { ageHours: 1 });
    const tooLarge = await order(shop, 251, { ageHours: 24 * 400, blocked: true }); // the first in line, and never fits
    const oldest = await manyOrders(shop, BLOCKED);
    snapshots(async () => {});
    await makeDue(shop.shopId, '2 days'); await makeDue(healthy, '1 day');

    await startShopSnapshotJobDispatcher();
    expect(await until(async () => !(await jobRow(healthy)), 45_000)).toBe(true);
    const turn = await returned(shop, oldest);
    expect(turn).toEqual({ ids: oldest.slice(0, 200), blocked: BLOCKED + 1 - 200 });
    expect(await until(async () => (await returned(shop, oldest)).ids.length >= 250, 60_000)).toBe(true);
    await stopShopSnapshotJobDispatcher();
    expect(await returned(shop, oldest)).toEqual({ ids: oldest.slice(0, 250), blocked: BLOCKED + 1 - 250 });
    expect(await activeBlocks(shop, ready)).toEqual([]);
    expect(await activeBlocks(shop, tooLarge)).toEqual(['inventory:oversell']);

    // An order entering a pool this long is checked against all of it too.
    const entering = await order(shop, 1, { ageHours: 0 });
    await block(shop, entering, 'operational', 'manual_hold', null);
    await withTenant(shop.shopId, (trx) => resolveOperationalBlockHandler(
      { decision_id: 'long-queue', entity_id: entering, shop_id: shop.shopId } as any, trx));
    expect(await activeBlocks(shop, entering)).toEqual(['inventory:oversell']);
  }, 240_000);

  it('[RED] a queue too slow for one run still advances: each turn keeps what it finished', async () => {
    const shop = await shopWithStock();
    await withTenant(shop.shopId, (trx) => trx('shop_snapshot_jobs').where({ shop_id: shop.shopId }).delete());
    const orders = [];
    for (let i = 0; i < 4; i++) orders.push(await order(shop, 1, { ageHours: 9 - i, blocked: true }));
    snapshots(async () => {});
    const real = constraintProjection.projectOrderConstraints;
    jest.spyOn(constraintProjection, 'projectOrderConstraints').mockImplementation(async (...args) => {
      await args[0].raw('SELECT pg_sleep(1)');
      return real(...args);
    });
    await makeDue(shop.shopId);
    await startShopSnapshotJobDispatcher({ shopTimeLimitMs: 3_000 }); // all four need more than that
    expect(await until(async () => (await pool(shop)).length > 0, 12_000)).toBe(true);
    const first = await pool(shop);
    expect(first).toEqual(orders.slice(0, first.length));
    expect(first.length).toBeLessThan(4);
    expect(await until(async () => !(await jobRow(shop.shopId)), 30_000)).toBe(true);
    await stopShopSnapshotJobDispatcher();
    expect(await pool(shop)).toEqual(orders);
  });
});

describe('automatic release', () => {
  it('[CONTRACT] the real worker leaves a shop alone while it is off, and releases a returned order once it is on', async () => {
    const shop = await shopWithStock();
    const returned = await order(shop, 1, { ageHours: 5, blocked: true });
    const set = (on: boolean) => withTenant(shop.shopId, (trx) => trx('shop_wms_settings').where({ shop_id: shop.shopId })
      .update({ auto_release_enabled: on, auto_release_interval_minutes: 1 }));
    await set(false);
    await stockArrived(shop);
    expect(await pool(shop)).toEqual([returned]);

    jest.spyOn(shopifyConnection, 'readShopifyConnection').mockResolvedValue({ state: 'CONNECTED' } as any); // provider boundary
    const realTimeout = global.setTimeout;
    let polls = 0;
    jest.spyOn(global, 'setTimeout').mockImplementation(((run: any, ms?: number, ...rest: any[]) => {
      if (ms === 60_000) polls += 1; // the worker's poll interval
      return realTimeout(run, ms === 60_000 ? 50 : ms, ...rest);
    }) as any);
    const batches = async () => (await physical(shop)).batches.length;
    const worker = startWmsBatchAutoReleaseWorker();
    try {
      while (polls < 4) await pause(50); // three full rounds
      expect(await batches()).toBe(0);
      expect(await pool(shop)).toEqual([returned]);
      await set(true);
      for (let i = 0; i < 100 && await batches() === 0; i++) await pause(50);
    } finally {
      stopWmsBatchAutoReleaseWorker();
      await worker;
    }
    expect(await batches()).toBe(1);
    expect(await pool(shop)).toEqual([]);
  });
});

/**
 * SF-PACK-COMMERCIAL-B1 — per-ORDER commercial metering at server-confirmed
 * Pack closure. RED contract only (SF-PACK-COMMERCIAL-B1-RED-001).
 *
 * Owner-ratified policy:
 * - Meter exactly once per successfully packed ORDER, atomically with the
 *   server-confirmed order Pack closure (packing|picked → packed).
 * - Starter restriction and paid-tier overage are enforced at that closure;
 *   a refusal rolls back the entire final scan (D3).
 * - Durable billing/overage domain_event + outbox, in the same transaction.
 * - Held orders never block metering of other packed orders.
 * - Cancellation before the first committed Pack scan blocks physical work;
 *   after that scan, established Pack requirements continue to closure and
 *   meter once. Already-metered orders are not automatically reversed.
 * - Batch pack_complete is a separate lifecycle transition; the legacy
 *   pack-complete endpoint is idempotent and never meters (D1).
 * - Ship performs no metering; no historical backfill.
 *
 * Real FT2 install, release, product-only Pick at the warehouse root,
 * generic Pack (UQ-07) through the real routes. Only the owner notification
 * dispatcher is mocked (never a provider call). Case D calls the
 * transaction-bound Pack service directly: Starter is refused at the route
 * capability gate, so the in-service defensive cap is unreachable over HTTP.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { getOrRotateOpenUsagePeriod } from 'api-src/api/billing/usagePeriod.service';
import { unwindCancelledOrder } from 'api-src/services/wms/cancellationUnwind.service';
import * as wmsAlerts from 'api-src/services/wms/wmsAlerts.service';
import {
  app, claim, complete, createMember, fixture, seedOrder, shortPick, type Fx, type Member,
} from './pick-assign-sf-01.fixture';

const mockDispatchNotification = jest.fn().mockResolvedValue(undefined);
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: (...args: unknown[]) => mockDispatchNotification(...args),
}));

jest.setTimeout(240_000);
afterAll(async () => { await db.destroy(); });
beforeEach(() => mockDispatchNotification.mockClear());

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const CORE_ALLOWANCE = 2000; // @lasyncro/commercial-policy limits.ts (core)

// ── commercial fixture ──────────────────────────────────────────────────────

/** Pin tier/provider and the OPEN usage period's counter; returns the period id. */
async function setCommercial(shopId: number, input: { tier: 'starter' | 'core'; used: number }): Promise<number> {
  return withTenant(shopId, async (trx) => {
    const sub = {
      // A paid fixture needs explicit standing. The installation starts on a trial.
      tier: input.tier, status: 'active', trial_ends_at: null,
      // A paid plan has a confirmed cycle, and only that can carry a charge; Basic has none.
      current_period_start: input.tier === 'starter' ? null : new Date(Date.now() - 86_400_000),
      current_period_end: input.tier === 'starter' ? null : new Date(Date.now() + 86_400_000),
      allow_overage: true, billing_provider: 'stripe', stripe_customer_id: 'cus_b1_fixture',
    };
    const existing = await trx('shop_subscriptions').where({ shop_id: shopId }).first('id');
    if (existing) await trx('shop_subscriptions').where({ shop_id: shopId }).update(sub);
    else await trx('shop_subscriptions').insert({ shop_id: shopId, ...sub });
    const period = await getOrRotateOpenUsagePeriod(trx, shopId);
    await trx('shop_usage_metrics').where({ id: period.id, shop_id: shopId }).update({ shipped_orders: input.used });
    return Number(period.id);
  });
}

const readUsage = async (shopId: number, periodId: number): Promise<number> => Number((await withTenant(shopId, (trx) =>
  trx('shop_usage_metrics').where({ id: periodId, shop_id: shopId }).first('shipped_orders')))?.shipped_orders);

const usageRows = (shopId: number) => withTenant(shopId, (trx) =>
  trx('shop_usage_metrics').where({ shop_id: shopId }).orderBy('id').select('id', 'shipped_orders', 'period_ends_at'));

const overageEvents = (shopId: number) => withTenant(shopId, (trx) =>
  trx('domain_events').where({ shop_id: shopId, event_type: 'billing/overage' }).orderBy('id').select('id', 'event_payload'));

const overageOutboxCount = async (shopId: number): Promise<number> => Number((await withTenant(shopId, (trx) =>
  trx('domain_event_outbox as o').join('domain_events as e', 'e.id', 'o.domain_event_id')
    .where({ 'e.shop_id': shopId, 'e.event_type': 'billing/overage' }).count<{ count: string }[]>('* as count')))[0].count);

const thresholdAlerts = (shopId: number) => withTenant(shopId, (trx) =>
  trx('alerts').where({ shop_id: shopId, alert_type: 'billing_usage_threshold' }).select('alert_key'));

/** Every billing domain event of the shop (any billing/* type, incl. a hypothetical reversal). */
const billingEventCount = async (shopId: number): Promise<number> => Number((await withTenant(shopId, (trx) =>
  trx('domain_events').where({ shop_id: shopId }).where('event_type', 'like', 'billing/%')
    .count<{ count: string }[]>('* as count')))[0].count);

/**
 * Canonical cancellation, as orders.cancelled.ts applies it: commercial status
 * and the physical unwind in one transaction (same pattern as genericBatch).
 */
async function cancelCanonically(shopId: number, orderId: string): Promise<void> {
  // Unwinding a picked/packed order routes retained stock to the Problem Center,
  // which requires a configured problem bin (fixture precedent: gh1238).
  await withTenant(shopId, async (trx) => {
    const settings = await trx('shop_wms_settings').where({ shop_id: shopId }).first('problem_bin_location');
    if (settings?.problem_bin_location) return;
    const warehouse = await trx('warehouses').where({ shop_id: shopId, is_default: true })
      .first('warehouse_id', 'root_location_code');
    expect(warehouse?.warehouse_id).toBeTruthy();
    const prob = `B1-PROB-${shopId}`;
    await trx('warehouse_locations').insert({
      shop_id: shopId, warehouse_id: warehouse.warehouse_id, location_code: prob, type: 'bin',
      parent_location_code: warehouse.root_location_code, active: true, zone_type: 'problem',
    });
    const updated = await trx('shop_wms_settings').where({ shop_id: shopId })
      .update({ problem_bin_location: prob, updated_at: trx.fn.now() });
    expect(updated).toBe(1);
  });
  await withTenant(shopId, async (trx) => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').where({ lasyncro_order_id: orderId })
      .update({ status: 'cancelled', status_updated_at: new Date() });
    await unwindCancelledOrder(trx, shopId, orderId);
  });
}

// ── Pick → Pack fixture (product-only Pick at the root, generic Pack) ───────

interface Batch {
  fx: Fx; shopId: number; packer: Member; batchId: string; variantId: string;
  orders: { orderId: string; lineItemId: string; quantity: number }[];
  cancelledOrderId: string | null;
}

/**
 * One batch of product-only orders of one variant, Picked and Pick-completed.
 * `short` short-picks that order (1 found, no decision → held).
 * `cancelBeforePick` cancels that order through the canonical unwind before Pick.
 */
async function genericBatch(
  quantities: number[],
  opts: { fx?: Fx; picker?: Member; short?: number; cancelBeforePick?: number; used?: number } = {},
): Promise<Batch & { usagePeriodId: number }> {
  const fx = opts.fx ?? await fixture();
  const picker = opts.picker ?? fx.A;
  const usagePeriodId = await setCommercial(fx.shop.shopId, { tier: 'core', used: opts.used ?? 10 });
  const v = fx.variants[0];
  const orderIds: string[] = [];
  for (const q of quantities) orderIds.push(await seedOrder(fx.shop.shopId, v, q));
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: orderIds, exclusive: true });
  expect({ status: rel.status, body: rel.body }).toMatchObject({ status: 201 });
  const batchId = rel.body.pick_batch_id as string;

  let cancelledOrderId: string | null = null;
  if (opts.cancelBeforePick !== undefined) {
    cancelledOrderId = orderIds[opts.cancelBeforePick];
    await withTenant(fx.shop.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_fulfillment_status').where({ lasyncro_order_id: cancelledOrderId })
        .update({ status: 'cancelled', status_updated_at: new Date() });
      await unwindCancelledOrder(trx, fx.shop.shopId, cancelledOrderId!);
    });
  }

  const allocs = await withTenant(fx.shop.shopId, (trx) => trx('pick_reservation_allocations as pra')
    .join('order_line_items as oli', 'oli.lasyncro_line_item_id', 'pra.lasyncro_line_item_id')
    .where({ 'pra.shop_id': fx.shop.shopId, 'pra.pick_batch_id': batchId })
    .select('pra.*', 'oli.lasyncro_order_id'));
  const gen = (await claim(picker.token, batchId)).body.pick_claim_generation;
  const barcode = await withTenant(fx.shop.shopId, (trx) => trx('variants')
    .where({ shop_id: fx.shop.shopId, lasyncro_variant_id: v.lasyncro_variant_id }).first('barcode'));
  expect(barcode?.barcode).toBeTruthy();
  const orders: Batch['orders'] = [];
  for (const [i, orderId] of orderIds.entries()) {
    if (orderId === cancelledOrderId) continue;
    const a = allocs.find((x: any) => x.lasyncro_order_id === orderId);
    expect(a).toBeTruthy();
    if (opts.short === i) {
      const ex = await shortPick(picker.token, batchId, a, gen, barcode.barcode);
      expect({ status: ex.status, body: ex.body }).toMatchObject({ status: 201 });
    } else {
      const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(picker.token)).send({
        pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
        reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: Number(a.quantity),
        pick_claim_generation: gen,
      });
      expect({ status: pick.status, body: pick.body }).toMatchObject({ status: 201 });
    }
    orders.push({ orderId, lineItemId: a.lasyncro_line_item_id, quantity: quantities[i] });
  }
  expect((await complete(picker.token, batchId, gen)).status).toBe(200);
  return {
    fx, shopId: fx.shop.shopId, packer: picker, batchId, variantId: v.lasyncro_variant_id, orders,
    cancelledOrderId, usagePeriodId,
  };
}

async function barcodeOf(b: Batch): Promise<string> {
  const row = await withTenant(b.shopId, (trx) =>
    trx('variants').where({ shop_id: b.shopId, lasyncro_variant_id: b.variantId }).first('barcode'));
  expect(row?.barcode).toBeTruthy();
  return row.barcode as string;
}

/**
 * SF-PACK-B2-1-ORDER-SESSION IMPL-D — setup only. Pack ownership is per order
 * (contract r6 §L2.11): opening an order returns its session, and every
 * consequential Pack write presents that session (B2-S11, OD-6). The session id
 * captured at open is replayed unchanged on later writes, so a write after
 * closure presents the (now closed) token exactly as a real client would.
 */
const packSessions = new Map<string, string>();
const sessionKey = (b: Batch, orderId: string) => `${b.batchId}:${orderId}`;

const openOrder = async (b: Batch, orderId: string) => {
  const res = await request(app).post(`/api/v1/wms/batch/${b.batchId}/pack/orders/${orderId}/open`)
    .set(bearer(b.packer.token)).send({});
  if (res.status === 200 && typeof res.body?.pack_session?.id === 'string') {
    packSessions.set(sessionKey(b, orderId), res.body.pack_session.id);
  }
  return res;
};

const productScan = (b: Batch, orderId: string, barcode: string, quantity = 1) =>
  request(app).post('/api/v1/wms/pack/scan').set(bearer(b.packer.token)).send({
    pick_batch_id: b.batchId, lasyncro_order_id: orderId, quantity_confirmed: quantity, scanned_value: barcode,
    client_event_id: crypto.randomUUID(), pack_session_id: packSessions.get(sessionKey(b, orderId)),
  });

const legacyComplete = (b: Batch) =>
  request(app).post(`/api/v1/wms/batch/${b.batchId}/pack-complete`).set(bearer(b.packer.token)).send({});

/** Open and fully verify one order; returns the final scan response. */
async function packOrder(b: Batch, orderId: string, quantity: number) {
  expect((await openOrder(b, orderId)).status).toBe(200);
  return productScan(b, orderId, await barcodeOf(b), quantity);
}

/** Every persisted effect a refused final scan must leave untouched. */
async function writes(b: Batch) {
  const orderIds = b.orders.map((o) => o.orderId);
  return withTenant(b.shopId, async (trx) => ({
    batch: await trx('pick_batches').where({ shop_id: b.shopId, pick_batch_id: b.batchId })
      .first('status', 'units_packed', 'pack_completed_at'),
    ows: await trx('order_warehouse_status').whereIn('lasyncro_order_id', orderIds)
      .orderBy('lasyncro_order_id').select('lasyncro_order_id', 'status', 'packed_at'),
    packScans: await trx('pack_scan_log').where({ shop_id: b.shopId, pick_batch_id: b.batchId }).select('scan_id'),
    audit: await trx('operator_audit_log').where({ shop_id: b.shopId, action_type: 'pack_scan', entity_id: b.batchId })
      .select('id'),
    units: await trx('inventory_units').where({ shop_id: b.shopId, lasyncro_variant_id: b.variantId })
      .orderBy('lasyncro_unit_id').select('lasyncro_unit_id', 'status'),
    usage: await trx('shop_usage_metrics').where({ shop_id: b.shopId }).orderBy('id').select('id', 'shipped_orders'),
    overage: await trx('domain_events').where({ shop_id: b.shopId, event_type: 'billing/overage' }).select('id'),
    alerts: await trx('alerts').where({ shop_id: b.shopId }).whereIn('alert_type', ['billing_usage_threshold'])
      .select('alert_key'),
  }));
}

describe('SF-PACK-COMMERCIAL-B1 — per-order metering at Pack closure', () => {
  it('A — single order: exactly one usage increment at server-confirmed Pack closure', async () => {
    const b = await genericBatch([1]);
    const [o] = b.orders;
    const res = await packOrder(b, o.orderId, 1);
    expect({ status: res.status, packed: res.body.order_packed }).toEqual({ status: 201, packed: true });
    expect({ usage: await readUsage(b.shopId, b.usagePeriodId), overage: (await overageEvents(b.shopId)).length })
      .toEqual({ usage: 11, overage: 0 });
  });

  it('B — multiple orders: each order meters independently at its own closure', async () => {
    const b = await genericBatch([1, 2, 1]);
    const seen: number[] = [];
    for (const o of b.orders) {
      const res = await packOrder(b, o.orderId, o.quantity);
      expect(res.body.order_packed).toBe(true);
      seen.push(await readUsage(b.shopId, b.usagePeriodId));
    }
    expect(seen).toEqual([11, 12, 13]);
  });

  it('C — a held order never blocks metering of other packed orders; legacy completion meters nothing more', async () => {
    const b = await genericBatch([1, 1, 2], { short: 2 });
    const [o1, o2] = b.orders;
    expect((await packOrder(b, o1.orderId, 1)).body.order_packed).toBe(true);
    const afterFirst = await readUsage(b.shopId, b.usagePeriodId);
    expect((await packOrder(b, o2.orderId, 1)).body.order_packed).toBe(true);
    const afterSecond = await readUsage(b.shopId, b.usagePeriodId);
    const legacy = await legacyComplete(b);
    const after = await writes(b);
    expect({
      afterFirst, afterSecond,
      legacy: { status: legacy.status, error: legacy.body?.error },
      usage: await readUsage(b.shopId, b.usagePeriodId),
      batch: after.batch.status,
    }).toEqual({
      afterFirst: 11, afterSecond: 12,
      legacy: { status: 409, error: 'BATCH_HAS_UNAUTHORIZED_ORDERS' },
      usage: 12,
      batch: 'packing',
    });
  });

  it('D — PLAN-ACCESS-01 B2: an order started on Core and packed on Basic is recorded once, never refused or charged', async () => {
    const b = await genericBatch([1], { used: CORE_ALLOWANCE });
    const [o] = b.orders;
    await withTenant(b.shopId, (trx) => trx('shop_subscriptions').where({ shop_id: b.shopId }).update({ tier: 'starter' }));
    const packed = await packOrder(b, o.orderId, 1);
    expect({ status: packed.status, packed: packed.body.order_packed }).toEqual({ status: 201, packed: true });
    expect((await usageRows(b.shopId)).reduce((sum, row) => sum + Number(row.shipped_orders), 0)).toBe(CORE_ALLOWANCE + 1);
    expect(await overageEvents(b.shopId)).toEqual([]);
  });

  it('B5: trial packing records usage above the paid allowance without creating a charge', async () => {
    const b = await genericBatch([1], { used: CORE_ALLOWANCE });
    await withTenant(b.shopId, trx => trx('shop_subscriptions').where({ shop_id: b.shopId })
      .update({ status: 'trialing', trial_ends_at: new Date(Date.now() + 86400000) }));
    expect((await packOrder(b, b.orders[0].orderId, 1)).body.order_packed).toBe(true);
    expect(await readUsage(b.shopId, b.usagePeriodId)).toBe(CORE_ALLOWANCE + 1);
    expect(await overageEvents(b.shopId)).toEqual([]);
    expect(await overageOutboxCount(b.shopId)).toBe(0);
  });

  it('B5: an unconfirmed renewal keeps completion rights and records the pack in the next period without charging', async () => {
    const b = await genericBatch([1], { used: CORE_ALLOWANCE });
    const end = new Date(Date.now() - 60000);
    const start = new Date(end.getTime() - 2592000000);
    await withTenant(b.shopId, async trx => {
      await trx('shop_subscriptions').where({ shop_id: b.shopId })
        .update({ status: 'active', current_period_start: start, current_period_end: end });
      await trx('shop_usage_metrics').where({ id: b.usagePeriodId }).update({ period_starts_at: start });
    });
    expect((await packOrder(b, b.orders[0].orderId, 1)).body.order_packed).toBe(true);
    expect(await usageRows(b.shopId)).toMatchObject([
      { shipped_orders: CORE_ALLOWANCE, period_ends_at: end },
      { shipped_orders: 1, period_ends_at: null },
    ]);
    expect(await overageEvents(b.shopId)).toEqual([]);
  });

  it('E — paid-tier allowance crossing: accurate overage, one durable event and outbox row per over-allowance order', async () => {
    const b = await genericBatch([1, 1, 1], { used: CORE_ALLOWANCE - 1 });
    const [o1, o2, o3] = b.orders;
    await packOrder(b, o1.orderId, 1);
    const atAllowance = { usage: await readUsage(b.shopId, b.usagePeriodId), events: (await overageEvents(b.shopId)).length };
    await packOrder(b, o2.orderId, 1);
    await packOrder(b, o3.orderId, 1);
    const events = await overageEvents(b.shopId);
    expect({
      atAllowance,
      usage: await readUsage(b.shopId, b.usagePeriodId),
      outbox: await overageOutboxCount(b.shopId),
      payloads: events.map((e: any) => ({
        units: e.event_payload.overage_units,
        order: e.event_payload.lasyncro_order_id,
        period: e.event_payload.usage_period_id,
        keyShape: /^ov_\d+_[0-9a-f]{32}$/.test(String(e.event_payload.idempotency_key)),
      })),
      distinctKeys: new Set(events.map((e: any) => e.event_payload.idempotency_key)).size,
    }).toEqual({
      atAllowance: { usage: CORE_ALLOWANCE, events: 0 },
      usage: CORE_ALLOWANCE + 2,
      outbox: 2,
      payloads: [
        { units: 1, order: o2.orderId, period: b.usagePeriodId, keyShape: true },
        { units: 1, order: o3.orderId, period: b.usagePeriodId, keyShape: true },
      ],
      distinctKeys: 2,
    });
  });

  it('D4 R2: a Shopify order above the allowance records the exact plan, cycle and shop it may be charged to', async () => {
    const b = await genericBatch([1, 1], { used: CORE_ALLOWANCE - 1 });
    const [atLimit, above] = b.orders;
    const cycle = await withTenant(b.shopId, async (trx) => {
      await trx('shop_subscriptions').where({ shop_id: b.shopId }).update({ billing_provider: 'shopify' });
      return trx('shop_subscriptions').where({ shop_id: b.shopId }).first('current_period_start', 'current_period_end');
    });
    const installation = await withTenant(b.shopId, (trx) => trx('shopify_app_installations')
      .where({ shop_id: b.shopId }).whereNull('uninstalled_at').first('shop_gid'));
    expect((await packOrder(b, atLimit.orderId, 1)).body.order_packed).toBe(true);
    expect(await overageEvents(b.shopId)).toEqual([]);
    expect((await packOrder(b, above.orderId, 1)).body.order_packed).toBe(true);
    const events = await overageEvents(b.shopId);
    expect(events).toHaveLength(1);
    expect(events[0].event_payload).toMatchObject({
      billing_provider: 'shopify', overage_units: 1, tier: 'core', included_allowance: CORE_ALLOWANCE,
      lasyncro_order_id: above.orderId, ...(installation?.shop_gid ? { shop_gid: installation.shop_gid } : {}),
      cycle_ends_at: new Date(cycle.current_period_end).toISOString(),
    });
    // Needed to compare the charge with Shopify's cycle at delivery (R7).
    expect(events[0].event_payload.cycle_starts_at).toBe(new Date(cycle.current_period_start).toISOString());
  });

  it('F — a repeated final scan after closure is refused and never meters again', async () => {
    const b = await genericBatch([1, 1]);
    const [o1] = b.orders;
    const barcode = await barcodeOf(b);
    expect((await packOrder(b, o1.orderId, 1)).body.order_packed).toBe(true);
    const metered = await readUsage(b.shopId, b.usagePeriodId);
    const again = await productScan(b, o1.orderId, barcode, 1);
    expect({ metered, againRefused: again.status >= 400 && again.status < 500, usage: await readUsage(b.shopId, b.usagePeriodId) })
      .toEqual({ metered: 11, againRefused: true, usage: 11 });
  });

  it('G1 — concurrent final scans of one order meter exactly once', async () => {
    const b = await genericBatch([1]);
    const [o] = b.orders;
    const barcode = await barcodeOf(b);
    expect((await openOrder(b, o.orderId)).status).toBe(200);
    const [r1, r2] = await Promise.all([productScan(b, o.orderId, barcode), productScan(b, o.orderId, barcode)]);
    expect({
      statuses: [r1.status, r2.status].sort(),
      usage: await readUsage(b.shopId, b.usagePeriodId),
    }).toEqual({ statuses: [201, 409], usage: 11 });
  });

  it('G2 — concurrent final scans in two batches of one shop each meter exactly once', async () => {
    const fx = await fixture();
    const b1 = await genericBatch([1], { fx, picker: fx.A });
    const b2 = await genericBatch([1], { fx, picker: fx.B, used: 10 });
    expect((await openOrder(b1, b1.orders[0].orderId)).status).toBe(200);
    expect((await openOrder(b2, b2.orders[0].orderId)).status).toBe(200);
    const barcode = await barcodeOf(b1);
    const [r1, r2] = await Promise.all([
      productScan(b1, b1.orders[0].orderId, barcode), productScan(b2, b2.orders[0].orderId, barcode),
    ]);
    expect({ statuses: [r1.status, r2.status], usage: await readUsage(fx.shop.shopId, b2.usagePeriodId) })
      .toEqual({ statuses: [201, 201], usage: 12 });
  });

  it('H — an authorized partial Pack counts the order exactly once', async () => {
    const b = await genericBatch([1, 2], { short: 1 });
    const [healthy, partial] = b.orders;
    expect((await openOrder(b, healthy.orderId)).status).toBe(200); // claims Pack for the batch
    // Setup (DECISION-ACCESS-CORRECTION-001): the deficit order is opened as a
    // decision-only session and the decision request presents that session (B2-S11).
    await openOrder(b, partial.orderId);
    const raised = await request(app).post('/api/v1/wms/pack/decision-request').set(bearer(b.packer.token)).send({
      pick_batch_id: b.batchId, lasyncro_order_id: partial.orderId,
      lasyncro_line_item_id: partial.lineItemId, exception_type: 'item_missing', question: 'ship_partial',
      pack_session_id: packSessions.get(sessionKey(b, partial.orderId)),
    });
    expect({ status: raised.status, body: raised.body }).toMatchObject({ status: 201 });
    const resolved = await request(app).post(`/api/v1/wms/pack/decision-request/${raised.body.request.id}/resolve`)
      .set(bearer(b.fx.shop.ownerToken)).send({ status: 'approved', partial_shipment: true, note: 'B1 RED partial' });
    expect({ status: resolved.status, body: resolved.body })
      .toMatchObject({ status: 200, body: { request: { status: 'approved', partial_shipment: true } } });
    const before = await readUsage(b.shopId, b.usagePeriodId);
    const res = await packOrder(b, partial.orderId, 1); // only the 1 physically picked unit
    expect({ packed: res.body.order_packed, delta: (await readUsage(b.shopId, b.usagePeriodId)) - before })
      .toEqual({ packed: true, delta: 1 });
  });

  it('I — an order cancelled before Pack is nonbillable; its packed sibling meters once', async () => {
    const b = await genericBatch([1, 1], { cancelBeforePick: 1 });
    expect(b.orders).toHaveLength(1);
    const res = await packOrder(b, b.orders[0].orderId, 1);
    const cancelledOws = await withTenant(b.shopId, (trx) =>
      trx('order_warehouse_status').where({ lasyncro_order_id: b.cancelledOrderId }).first('status'));
    expect({
      packed: res.body.order_packed,
      usage: await readUsage(b.shopId, b.usagePeriodId),
      cancelledPacked: cancelledOws?.status === 'packed',
    }).toEqual({ packed: true, usage: 11, cancelledPacked: false });
  });

  it('J — legacy pack-complete after auto-completion is idempotent and never charges again', async () => {
    const b = await genericBatch([1]);
    expect((await packOrder(b, b.orders[0].orderId, 1)).body.batch_complete).toBe(true);
    const metered = await readUsage(b.shopId, b.usagePeriodId);
    const eventsBefore = (await overageEvents(b.shopId)).length;
    const r1 = await legacyComplete(b);
    const r2 = await legacyComplete(b);
    expect({
      metered,
      legacy: [r1, r2].map((r) => ({ status: r.status, state: r.body?.status, already: r.body?.already_completed })),
      usage: await readUsage(b.shopId, b.usagePeriodId),
      events: (await overageEvents(b.shopId)).length - eventsBefore,
    }).toEqual({
      metered: 11,
      legacy: [
        { status: 200, state: 'pack_complete', already: true },
        { status: 200, state: 'pack_complete', already: true },
      ],
      usage: 11,
      events: 0,
    });
  });

  it('K — usage-period rollover: an order is billed once, in the period of its closure', async () => {
    const b = await genericBatch([1, 1]);
    const [o1, o2] = b.orders;
    const barcode = await barcodeOf(b);
    expect((await packOrder(b, o1.orderId, 1)).body.order_packed).toBe(true);
    const p1 = b.usagePeriodId;
    const p2 = await withTenant(b.shopId, async (trx) => {
      await trx('shop_usage_metrics').where({ id: p1, shop_id: b.shopId }).update({ period_ends_at: new Date() });
      const [row] = await trx('shop_usage_metrics').insert({
        shop_id: b.shopId, period_starts_at: new Date(), period_ends_at: null, tier_at_period_start: 'core', shipped_orders: 0,
      }).returning('id');
      return Number(row.id);
    });
    expect((await packOrder(b, o2.orderId, 1)).body.order_packed).toBe(true);
    const replay = await productScan(b, o1.orderId, barcode, 1);
    await legacyComplete(b);
    expect({
      replayRefused: replay.status >= 400 && replay.status < 500,
      p1: await readUsage(b.shopId, p1),
      p2: await readUsage(b.shopId, p2),
      periods: (await usageRows(b.shopId)).length,
    }).toEqual({ replayRefused: true, p1: 11, p2: 1, periods: 2 });
  });

  it('L — a failure after the metering write rolls back the whole final scan and sends no notification', async () => {
    // 1499 → 1500 crosses the 75% owner threshold, so a successful closure
    // would persist a threshold alert and dispatch one post-commit notification.
    const b = await genericBatch([1], { used: 1499 });
    const [o] = b.orders;
    expect((await openOrder(b, o.orderId)).status).toBe(200);
    const barcode = await barcodeOf(b);
    const before = await writes(b);
    const notificationsBefore = mockDispatchNotification.mock.calls.length; // Pick fixture may notify
    // Real in-transaction step after the metering write: the batch-completion
    // ready-to-ship alert row persisted by the closing transaction. The fault
    // first reads the usage counter THROUGH that transaction, proving the
    // metering write already happened when the failure occurs.
    let usageSeenInsideTransaction: number | null = null;
    const fault = jest.spyOn(wmsAlerts, 'persistBatchReadyToShipAlert')
      .mockImplementation(async (trx: any) => {
        const row = await trx('shop_usage_metrics').where({ id: b.usagePeriodId, shop_id: b.shopId })
          .first('shipped_orders');
        usageSeenInsideTransaction = Number(row?.shipped_orders);
        throw new Error('B1_FAULT_AFTER_METERING');
      });
    try {
      const res = await productScan(b, o.orderId, barcode, 1);
      expect({
        status: res.status,
        faultReached: fault.mock.calls.length,
        usageSeenInsideTransaction,
        state: await writes(b),
        thresholdAlerts: (await thresholdAlerts(b.shopId)).length,
        notifications: mockDispatchNotification.mock.calls.length - notificationsBefore,
      }).toEqual({
        status: 500, faultReached: 1, usageSeenInsideTransaction: 1500, state: before, thresholdAlerts: 0,
        notifications: 0,
      });
    } finally {
      fault.mockRestore();
    }
  });

  // ── Owner-ratified cancellation rule (ATTEMPT 2) ──────────────────────────
  // Cancellation before the first committed Pack scan blocks packing.
  // After that scan, the parcel completes and meters once.

  it('M1 — cancelled after Pick, before Pack open: open and final scan are refused with no effect', async () => {
    const b = await genericBatch([1, 1]);
    const [target, sibling] = b.orders;
    const barcode = await barcodeOf(b);
    await cancelCanonically(b.shopId, target.orderId);
    // The sibling keeps the batch alive and claims Pack, so the refusal is order-level.
    expect((await openOrder(b, sibling.orderId)).status).toBe(200);
    const before = await writes(b);
    const open = await openOrder(b, target.orderId);
    const scan = await productScan(b, target.orderId, barcode, 1);
    const refused = (s: number) => s >= 400 && s < 500;
    expect({
      openRefused: refused(open.status), scanRefused: refused(scan.status),
      packed: scan.body?.order_packed ?? false, state: await writes(b),
    }).toEqual({ openRefused: true, scanRefused: true, packed: false, state: before });
  });

  it('M2 — cancellation after the first committed Pack scan preserves the parcel and meters once', async () => {
    const b = await genericBatch([2, 1]);
    const [target] = b.orders;
    const barcode = await barcodeOf(b);
    expect((await openOrder(b, target.orderId)).status).toBe(200);
    const first = await productScan(b, target.orderId, barcode, 1);
    expect({ status: first.status, packed: first.body.order_packed }).toEqual({ status: 201, packed: false });
    const before = await writes(b);
    const usageBefore = await readUsage(b.shopId, b.usagePeriodId);
    await cancelCanonically(b.shopId, target.orderId);
    expect(await writes(b)).toEqual(before);
    const final = await productScan(b, target.orderId, barcode, 1);
    expect({ status: final.status, packed: final.body?.order_packed,
      usageDelta: (await readUsage(b.shopId, b.usagePeriodId)) - usageBefore,
    }).toEqual({ status: 201, packed: true, usageDelta: 1 });
    expect((await withTenant(b.shopId, trx => trx('order_fulfillment_status')
      .where({ lasyncro_order_id: target.orderId }).first('status')))?.status).toBe('cancelled');
  });

  it('Amended order: first Pack scan refuses cancelled items without physical or billing effects', async () => {
    const b = await genericBatch([2, 1]);
    const [target, sibling] = b.orders;

    expect((await openOrder(b, target.orderId)).status).toBe(200);

    await withTenant(b.shopId, async trx => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('orders')
        .where({ shop_id: b.shopId, lasyncro_order_id: target.orderId })
        .update({
          shopify_amendment_pending: JSON.stringify({
            kind: 'cancelled_items',
          }),
        });
    });

    const before = await writes(b);
    const scan = await productScan(b, target.orderId, await barcodeOf(b));

    expect(scan.status).toBe(409);
    expect(scan.body.message).toBe(
      'This order has a cancellation. Please register it in the Problem Bin.'
    );
    expect(await writes(b)).toEqual(before);

    expect((await packOrder(b, sibling.orderId, 1)).body.order_packed).toBe(true);
  });

  it('N — cancelling an already-packed, already-metered order does not reverse its metering', async () => {
    const b = await genericBatch([1, 1], { used: CORE_ALLOWANCE });
    const [o1] = b.orders;
    expect((await packOrder(b, o1.orderId, 1)).body.order_packed).toBe(true);
    const metered = {
      usage: await readUsage(b.shopId, b.usagePeriodId),
      overage: (await overageEvents(b.shopId)).length,
      billingEvents: await billingEventCount(b.shopId),
      periods: (await usageRows(b.shopId)).length,
    };
    const physicalBefore = await writes(b);

    await cancelCanonically(b.shopId, o1.orderId);

    expect(await writes(b)).toEqual(physicalBefore);
    const afterCancel = {
      usage: await readUsage(b.shopId, b.usagePeriodId),
      overage: (await overageEvents(b.shopId)).length,
      billingEvents: await billingEventCount(b.shopId),
      periods: (await usageRows(b.shopId)).length,
    };
    expect({ metered: { usage: metered.usage, overage: metered.overage }, afterCancel })
      .toEqual({
        metered: { usage: CORE_ALLOWANCE + 1, overage: 1 },
        afterCancel: { ...metered, usage: CORE_ALLOWANCE + 1, overage: 1 },
      });
  });
});

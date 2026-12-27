/**
 * SF-PACK-COMMERCIAL-B1-CORRECTION-001 — Pack claim races and the missing
 * fulfillment-status row (independent review P1-1 / P2-1).
 *
 * Concurrency cases preserve REAL overlap without sleeps: a test transaction
 * holds a row lock that the first request needs AFTER it has taken the batch
 * row lock, so the second request demonstrably starts while the first is
 * still uncommitted. The test waits (bounded) until Postgres reports both
 * backends waiting on locks, then releases the holder. No retries, no
 * serialization of the requests themselves.
 *
 * Real FT2 install, release, Pick (exact LSU lineage or product-only at the
 * root) and Pack routes. Only the owner notification dispatcher is mocked.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { getOrRotateOpenUsagePeriod } from 'api-src/api/billing/usagePeriod.service';
import { unwindCancelledOrder } from 'api-src/services/wms/cancellationUnwind.service';
import { meterPackedOrder } from 'api-src/services/billing/packOrderMetering.service';
import { app, claim, complete, fixture, seedOrder, type Fx, type Member } from './pick-assign-sf-01.fixture';

const mockDispatchNotification = jest.fn().mockResolvedValue(undefined);
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: (...args: unknown[]) => mockDispatchNotification(...args),
}));

jest.setTimeout(240_000);
afterAll(async () => { await db.destroy(); });

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const rootOf = (fx: Fx) => `WH-${fx.shop.shopId}-ROOT`;

// ── commercial + state helpers ──────────────────────────────────────────────

async function setCommercial(shopId: number, used: number): Promise<number> {
  return withTenant(shopId, async (trx) => {
    const sub = { tier: 'core', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: 'cus_b1c_fixture' };
    const existing = await trx('shop_subscriptions').where({ shop_id: shopId }).first('id');
    if (existing) await trx('shop_subscriptions').where({ shop_id: shopId }).update(sub);
    else await trx('shop_subscriptions').insert({ shop_id: shopId, ...sub });
    const period = await getOrRotateOpenUsagePeriod(trx, shopId);
    await trx('shop_usage_metrics').where({ id: period.id, shop_id: shopId }).update({ shipped_orders: used });
    return Number(period.id);
  });
}

const readUsage = async (shopId: number, periodId: number): Promise<number> => Number((await withTenant(shopId, (trx) =>
  trx('shop_usage_metrics').where({ id: periodId, shop_id: shopId }).first('shipped_orders')))?.shipped_orders);

const owsOf = async (shopId: number, orderId: string): Promise<string | undefined> => (await withTenant(shopId, (trx) =>
  trx('order_warehouse_status').where({ lasyncro_order_id: orderId }).first('status')))?.status;

const batchOf = (shopId: number, batchId: string) => withTenant(shopId, (trx) =>
  trx('pick_batches').where({ shop_id: shopId, pick_batch_id: batchId }).first('status', 'packed_by'));

const billingEventCount = async (shopId: number): Promise<number> => Number((await withTenant(shopId, (trx) =>
  trx('domain_events').where({ shop_id: shopId }).where('event_type', 'like', 'billing/%')
    .count<{ count: string }[]>('* as count')))[0].count);

const billingOutboxCount = async (shopId: number): Promise<number> => Number((await withTenant(shopId, (trx) =>
  trx('domain_event_outbox as o').join('domain_events as e', 'e.id', 'o.domain_event_id')
    .where({ 'e.shop_id': shopId }).where('e.event_type', 'like', 'billing/%')
    .count<{ count: string }[]>('* as count')))[0].count);

// ── real-overlap orchestration ──────────────────────────────────────────────

/** Backends of this database currently waiting on a heavyweight lock. */
async function lockWaiters(shopId: number): Promise<number> {
  const r = await withTenant(shopId, (trx) => trx.raw(`SELECT count(*)::int AS n FROM pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock'`));
  return Number(r.rows[0].n);
}

async function untilLockWaiters(shopId: number, n: number): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (await lockWaiters(shopId) >= n) return;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error(`OVERLAP_NOT_ESTABLISHED: expected ${n} lock waiter(s), saw ${await lockWaiters(shopId)}`);
}

/** Holds a FOR UPDATE row lock on one order's warehouse status until released. */
async function holdOwsLock(shopId: number, orderId: string) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => { locked = r; });
  const done = withTenant(shopId, async (trx) => {
    await trx('order_warehouse_status').where({ lasyncro_order_id: orderId }).forUpdate().first('status');
    locked();
    await gate;
  });
  await isLocked;
  return { release: async () => { release(); await done; } };
}

const send = (req: request.Test) => new Promise<request.Response>((resolve, reject) =>
  req.end((err, res) => (err && !res ? reject(err) : resolve(res))));

// ── fixtures ────────────────────────────────────────────────────────────────

async function stockBin(fx: Fx, variantId: string, qty: number) {
  const shopId = fx.shop.shopId;
  const bin = `B1C-${crypto.randomBytes(3).toString('hex')}`;
  await withTenant(shopId, async (trx) => {
    const rootRow = await trx('warehouse_locations').where({ shop_id: shopId, location_code: rootOf(fx) }).first('warehouse_id');
    await trx('warehouse_locations').insert({
      shop_id: shopId, warehouse_id: rootRow.warehouse_id, location_code: bin,
      type: 'bin', zone_type: 'pick', active: true, parent_location_code: rootOf(fx),
    });
    expect(await trx('inventory_truth')
      .where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: rootOf(fx) })
      .where('available_quantity', '>=', qty)
      .update({
        on_hand_quantity: trx.raw('on_hand_quantity - ?', [qty]),
        available_quantity: trx.raw('available_quantity - ?', [qty]),
      })).toBe(1);
    await trx('inventory_truth').insert({
      shop_id: shopId, lasyncro_variant_id: variantId, location_code: bin, on_hand_quantity: qty,
      reserved_quantity: 0, committed_quantity: 0, available_quantity: qty, last_evaluated_at: new Date(),
    });
  });
  return bin;
}

async function labelledUnits(fx: Fx, variantId: string, bin: string, count: number): Promise<string[]> {
  const shopId = fx.shop.shopId;
  return withTenant(shopId, async (trx) => {
    const [supplier] = await trx('suppliers').insert({ shop_id: shopId, name: `B1C ${crypto.randomUUID()}` }).returning('id');
    const [po] = await trx('purchase_orders').insert({ shop_id: shopId, supplier_id: supplier.id }).returning('id');
    const [job] = await trx('receive_jobs').insert({ shop_id: shopId, po_id: po.id }).returning('receive_job_id');
    const [line] = await trx('receive_job_lines')
      .insert({ shop_id: shopId, receive_job_id: job.receive_job_id, lasyncro_variant_id: variantId, quantity_expected: count })
      .returning('receive_job_line_id');
    for (let i = 1; i <= count; i++) {
      await trx('inventory_units').insert({
        shop_id: shopId, lasyncro_unit_id: `LSU-${crypto.randomBytes(4).toString('hex')}`, lasyncro_variant_id: variantId,
        receive_job_line_id: line.receive_job_line_id, receive_sequence: i, status: 'stowed', current_location_code: bin,
        label_printed_at: new Date(),
      });
    }
    return (await trx('inventory_units').where({ shop_id: shopId, receive_job_line_id: line.receive_job_line_id })
      .orderBy('id').pluck('lasyncro_unit_id')) as string[];
  });
}

interface TwoOrders {
  fx: Fx; shopId: number; batchId: string; periodId: number;
  orders: [string, string]; units: [string, string];
}

/**
 * One batch of two single-unit orders of one labelled variant, each Picked by
 * its exact LSU (verified lineage), Pick-completed, NOT yet claimed for Pack.
 * A single exact LSU scan therefore completes and closes its order.
 */
async function twoLabelledOrders(): Promise<TwoOrders> {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  const periodId = await setCommercial(shopId, 10);
  const v = fx.variants[0];
  const bin = await stockBin(fx, v.lasyncro_variant_id, 2);
  const shelf = await labelledUnits(fx, v.lasyncro_variant_id, bin, 2);
  const o1 = await seedOrder(shopId, v, 1);
  const o2 = await seedOrder(shopId, v, 1);
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: [o1, o2], exclusive: true });
  expect({ status: rel.status, body: rel.body }).toMatchObject({ status: 201 });
  const batchId = rel.body.pick_batch_id as string;
  const allocs = await withTenant(shopId, (trx) => trx('pick_reservation_allocations as pra')
    .join('order_line_items as oli', 'oli.lasyncro_line_item_id', 'pra.lasyncro_line_item_id')
    .where({ 'pra.shop_id': shopId, 'pra.pick_batch_id': batchId }).select('pra.*', 'oli.lasyncro_order_id'));
  expect(allocs.map((a: any) => ({ location: a.location_code, quantity: Number(a.quantity) })))
    .toEqual([{ location: bin, quantity: 1 }, { location: bin, quantity: 1 }]);
  const gen = (await claim(fx.A.token, batchId)).body.pick_claim_generation;
  for (const [i, orderId] of [o1, o2].entries()) {
    const a = allocs.find((x: any) => x.lasyncro_order_id === orderId);
    const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(fx.A.token)).send({
      pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
      reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: 1,
      lasyncro_unit_ids: [shelf[i]], pick_claim_generation: gen,
    });
    expect({ status: pick.status, body: pick.body }).toMatchObject({ status: 201 });
  }
  expect((await complete(fx.A.token, batchId, gen)).status).toBe(200);
  expect(await batchOf(shopId, batchId)).toEqual({ status: 'pick_complete', packed_by: null });
  return { fx, shopId, batchId, periodId, orders: [o1, o2], units: [shelf[0], shelf[1]] };
}

/** Product-only orders Picked at the root and Pick-completed, NOT claimed. */
async function productOnlyBatch(quantities: number[]) {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  const periodId = await setCommercial(shopId, 10);
  const v = fx.variants[0];
  const orderIds: string[] = [];
  for (const q of quantities) orderIds.push(await seedOrder(shopId, v, q));
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: orderIds, exclusive: true });
  expect({ status: rel.status, body: rel.body }).toMatchObject({ status: 201 });
  const batchId = rel.body.pick_batch_id as string;
  const allocs = await withTenant(shopId, (trx) => trx('pick_reservation_allocations as pra')
    .join('order_line_items as oli', 'oli.lasyncro_line_item_id', 'pra.lasyncro_line_item_id')
    .where({ 'pra.shop_id': shopId, 'pra.pick_batch_id': batchId }).select('pra.*', 'oli.lasyncro_order_id'));
  const gen = (await claim(fx.A.token, batchId)).body.pick_claim_generation;
  for (const orderId of orderIds) {
    const a = allocs.find((x: any) => x.lasyncro_order_id === orderId);
    const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(fx.A.token)).send({
      pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
      reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: Number(a.quantity),
      pick_claim_generation: gen,
    });
    expect({ status: pick.status, body: pick.body }).toMatchObject({ status: 201 });
  }
  expect((await complete(fx.A.token, batchId, gen)).status).toBe(200);
  const barcode = (await withTenant(shopId, (trx) =>
    trx('variants').where({ shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id }).first('barcode'))).barcode as string;
  return { fx, shopId, batchId, periodId, orderIds, barcode, variantId: v.lasyncro_variant_id as string };
}

const freeScan = (token: string, value: string, sessionId?: string) =>
  request(app).post('/api/v1/wms/pack/free-scan').set(bearer(token)).send({ scanned_value: value, pack_session_id: sessionId });
const openOrder = (token: string, batchId: string, orderId: string) =>
  request(app).post(`/api/v1/wms/batch/${batchId}/pack/orders/${orderId}/open`).set(bearer(token)).send({});
const productScan = (token: string, batchId: string, orderId: string, barcode: string, quantity = 1, sessionId?: string) =>
  request(app).post('/api/v1/wms/pack/scan').set(bearer(token)).send({
    pick_batch_id: batchId, lasyncro_order_id: orderId, quantity_confirmed: quantity, scanned_value: barcode,
    client_event_id: crypto.randomUUID(), pack_session_id: sessionId,
  });

async function cancelCanonically(shopId: number, orderId: string): Promise<void> {
  await withTenant(shopId, async (trx) => {
    const settings = await trx('shop_wms_settings').where({ shop_id: shopId }).first('problem_bin_location');
    if (settings?.problem_bin_location) return;
    const warehouse = await trx('warehouses').where({ shop_id: shopId, is_default: true })
      .first('warehouse_id', 'root_location_code');
    const prob = `B1C-PROB-${shopId}`;
    await trx('warehouse_locations').insert({
      shop_id: shopId, warehouse_id: warehouse.warehouse_id, location_code: prob, type: 'bin',
      parent_location_code: warehouse.root_location_code, active: true, zone_type: 'problem',
    });
    expect(await trx('shop_wms_settings').where({ shop_id: shopId })
      .update({ problem_bin_location: prob, updated_at: trx.fn.now() })).toBe(1);
  });
  await withTenant(shopId, async (trx) => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').where({ lasyncro_order_id: orderId })
      .update({ status: 'cancelled', status_updated_at: new Date() });
    await unwindCancelledOrder(trx, shopId, orderId);
  });
}

// ── tests ───────────────────────────────────────────────────────────────────

describe('SF-PACK-COMMERCIAL-B1-CORRECTION-001 — Pack claim races (P1-1)', () => {
  it('A — same operator, concurrent first-label scans: no packed-order reset, each order charged once; B — a later invoice scan never charges again', async () => {
    const t = await twoLabelledOrders();
    const [o1, o2] = t.orders;
    const holder = await holdOwsLock(t.shopId, o1); // T1 stalls activating its own order, holding the batch row
    const p1 = send(freeScan(t.fx.A.token, t.units[0]));
    await untilLockWaiters(t.shopId, 1);
    const p2 = send(freeScan(t.fx.A.token, t.units[1]));
    await untilLockWaiters(t.shopId, 2);
    await holder.release();
    const [r1, r2] = await Promise.all([p1, p2]);
    const afterRace = {
      statuses: [r1.status, r2.status], o1: await owsOf(t.shopId, o1), o2: await owsOf(t.shopId, o2),
      usage: await readUsage(t.shopId, t.periodId),
    };
    const invoice = (await withTenant(t.shopId, (trx) =>
      trx('orders').where({ shop_id: t.shopId, lasyncro_order_id: o1 }).first('wms_barcode'))).wms_barcode as string;
    const lso = await send(freeScan(t.fx.A.token, invoice));
    expect({
      afterRace,
      invoiceRefusedOrNoop: lso.status === 409 || (lso.status === 200 && lso.body.type === 'packed'),
      usageAfterInvoice: await readUsage(t.shopId, t.periodId),
      billingEvents: await billingEventCount(t.shopId),
    }).toEqual({
      afterRace: { statuses: [200, 200], o1: 'packed', o2: 'packed', usage: 12 },
      invoiceRefusedOrNoop: true,
      usageAfterInvoice: 12,
      billingEvents: 0,
    });
  });

  it('A2 — two operators, concurrent first-label scans on different orders: both own only their order and each meters once', async () => {
    const t = await twoLabelledOrders();
    const [o1, o2] = t.orders;
    const holder = await holdOwsLock(t.shopId, o1);
    const p1 = send(freeScan(t.fx.A.token, t.units[0]));
    await untilLockWaiters(t.shopId, 1);
    const p2 = send(freeScan(t.fx.B.token, t.units[1]));
    await untilLockWaiters(t.shopId, 2);
    await holder.release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect({
      first: r1.status,
      second: r2.status,
      batch: await batchOf(t.shopId, t.batchId),
      o1: await owsOf(t.shopId, o1),
      o2: await owsOf(t.shopId, o2),
      usage: await readUsage(t.shopId, t.periodId),
    }).toEqual({
      first: 200,
      second: 200,
      batch: { status: 'pack_complete', packed_by: t.fx.A.userId },
      o1: 'packed',
      o2: 'packed',
      usage: 12,
    });
  });

  it('C — explicit same-order session start race: exactly one holder, the other operator is refused', async () => {
    const t = await productOnlyBatch([1, 1]);
    const holder = await holdOwsLock(t.shopId, t.orderIds[0]); // T1 stalls after its batch update
    const p1 = send(openOrder(t.fx.A.token, t.batchId, t.orderIds[0]));
    await untilLockWaiters(t.shopId, 1);
    const p2 = send(openOrder(t.fx.B.token, t.batchId, t.orderIds[0]));
    await untilLockWaiters(t.shopId, 2);
    await holder.release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect({ statuses: [r1.status, r2.status], batch: await batchOf(t.shopId, t.batchId) })
      .toEqual({ statuses: [200, 409], batch: { status: 'packing', packed_by: t.fx.A.userId } });
  });

  it.each(['packed', 'shipped', 'cancelled'])(
    'D — opening a healthy order never regresses a sibling already %s',
    async (terminal) => {
      const t = await productOnlyBatch([1, 1]);
      const [healthy, settled] = t.orderIds;
      await withTenant(t.shopId, (trx) => trx('order_warehouse_status').where({ lasyncro_order_id: settled })
        .update({ status: terminal, status_updated_at: new Date() }));
      const res = await send(openOrder(t.fx.A.token, t.batchId, healthy));
      expect({
        status: res.status, healthy: await owsOf(t.shopId, healthy), settled: await owsOf(t.shopId, settled),
      }).toEqual({ status: 200, healthy: 'packing', settled: terminal });
    },
  );

  it('E — same-operator session resume preserves generation and exact LSU closure meters once', async () => {
    const t = await twoLabelledOrders();
    const [o1] = t.orders;
    const started = await send(openOrder(t.fx.A.token, t.batchId, o1));
    expect(started.status).toBe(200);
    const resume = await send(openOrder(t.fx.A.token, t.batchId, o1));
    expect(resume.body.pack_session.id).toBe(started.body.pack_session.id);
    expect(resume.body.pack_session.generation).toBe(started.body.pack_session.generation);
    const scan = await send(freeScan(t.fx.A.token, t.units[0], resume.body.pack_session.id));
    expect({
      resume: { status: resume.status, autoClaimed: resume.body.auto_claimed },
      scan: { status: scan.status, packed: scan.body.order_packed },
      usage: await readUsage(t.shopId, t.periodId),
    }).toEqual({ resume: { status: 200, autoClaimed: false }, scan: { status: 200, packed: true }, usage: 11 });
  });
});

describe('SF-PACK-COMMERCIAL-B1-CORRECTION-001 — missing fulfillment-status row (P2-1)', () => {
  /**
   * CROSS_BOUNDARY_GAP: a released/packed order without its order_fulfillment_status
   * row is unreachable through any application or role path (release inner-joins
   * the row; the 0076 projection guard's BEFORE DELETE returns NEW = NULL, which
   * suppresses every DELETE). The decisive proof is therefore at the single
   * commercial authority every Pack closure calls, using a real tenant order
   * that genuinely has no fulfillment row. Usage sits exactly at the Core
   * allowance, so an unguarded metering call would also write an overage event,
   * its outbox row and a threshold alert. Closure atomicity around a throwing
   * authority is proven by SF-PACK-COMMERCIAL-B1 D and L.
   */
  it('F — the metering authority fails closed for an order without its fulfillment-status row, with zero writes', async () => {
    const fx = await fixture();
    const shopId = fx.shop.shopId;
    const periodId = await setCommercial(shopId, 2000);
    const orderId = crypto.randomUUID();
    await withTenant(shopId, (trx) => trx('orders').insert({
      lasyncro_order_id: orderId, shop_id: shopId, currency: 'USD', total_price: '0.00', subtotal_price: '0.00',
      total_tax: '0.00', order_created_at: new Date(), order_updated_at: new Date(), created_at: new Date(), updated_at: new Date(),
    }));
    expect(await withTenant(shopId, (trx) => trx('order_fulfillment_status').where({ lasyncro_order_id: orderId }).first('status')))
      .toBeUndefined();
    const snapshot = async () => ({
      usage: await readUsage(shopId, periodId),
      events: await billingEventCount(shopId),
      outbox: await billingOutboxCount(shopId),
      alerts: (await withTenant(shopId, (trx) => trx('alerts')
        .where({ shop_id: shopId, alert_type: 'billing_usage_threshold' }).select('alert_key'))).length,
    });
    const before = await snapshot();
    const outcome = await withTenant(shopId, (trx) => meterPackedOrder(trx, {
      shopId, pickBatchId: crypto.randomUUID(), lasyncroOrderId: orderId, occurredAt: new Date(),
    })).then((r) => ({ resolved: r.metered }), (e: Error) => ({ rejected: e.message.split(':')[0] }));
    expect({ outcome, after: await snapshot() })
      .toEqual({ outcome: { rejected: 'PACK_ORDER_FULFILLMENT_STATUS_MISSING' }, after: before });
  });
});

describe('SF-PACK-COMMERCIAL-B1-CORRECTION-001 — cancellation / Pack interleavings (G)', () => {
  it('G1 — cancelling a sibling while a final scan holds the batch: no deadlock, the packed order is charged once', async () => {
    const t = await productOnlyBatch([1, 1]);
    const [packedOrder, cancelled] = t.orderIds;
    const opened = await send(openOrder(t.fx.A.token, t.batchId, packedOrder));
    expect(opened.status).toBe(200);
    const holder = await holdOwsLock(t.shopId, packedOrder); // the scan stalls at its closure, holding the batch
    const scan = send(productScan(t.fx.A.token, t.batchId, packedOrder, t.barcode, 1, opened.body.pack_session.id));
    await untilLockWaiters(t.shopId, 1);
    const cancel = cancelCanonically(t.shopId, cancelled).then(() => 'ok', (e: Error) => e.message);
    await untilLockWaiters(t.shopId, 2);
    await holder.release();
    const [s, c] = await Promise.all([scan, cancel]);
    expect({
      scan: { status: s.status, packed: s.body.order_packed }, cancel: c,
      packed: await owsOf(t.shopId, packedOrder), cancelledStatus: await owsOf(t.shopId, cancelled),
      usage: await readUsage(t.shopId, t.periodId),
    }).toEqual({
      scan: { status: 201, packed: true }, cancel: 'ok', packed: 'packed', cancelledStatus: 'cancelled', usage: 11,
    });
  });

  it('G2 — cancelling the same order while its final scan holds the batch: no deadlock; the finished parcel stays packed, charged once', async () => {
    const t = await productOnlyBatch([1, 1]);
    const [o] = t.orderIds;
    const opened = await send(openOrder(t.fx.A.token, t.batchId, o));
    expect(opened.status).toBe(200);
    const holder = await holdOwsLock(t.shopId, o);
    const scan = send(productScan(t.fx.A.token, t.batchId, o, t.barcode, 1, opened.body.pack_session.id));
    await untilLockWaiters(t.shopId, 1);
    const cancel = cancelCanonically(t.shopId, o).then(() => 'ok', (e: Error) => e.message);
    await untilLockWaiters(t.shopId, 2);
    await holder.release();
    const [s, c] = await Promise.all([scan, cancel]);
    const commercial = await withTenant(t.shopId, (trx) => trx('order_fulfillment_status').where({ lasyncro_order_id: o }).first('status'));
    // Owner-ratified 2026-12-07: a completed parcel is never reopened; the cancellation is recorded separately.
    expect({
      scan: { status: s.status, packed: s.body.order_packed }, cancel: c, commercial: commercial?.status,
      final: await owsOf(t.shopId, o), usage: await readUsage(t.shopId, t.periodId),
    }).toEqual({ scan: { status: 201, packed: true }, cancel: 'ok', commercial: 'cancelled', final: 'packed', usage: 11 });
  });
});

// Type-only reference so the fixture's Member type stays in sync with fx.A/fx.B.
export type _Member = Member;

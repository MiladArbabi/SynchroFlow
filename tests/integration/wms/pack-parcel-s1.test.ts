/**
 * SF-SHIP-OPERATIONS-S1-001 — Parcel infrastructure (ratified S1, rulings F1–F4).
 *
 * Contract under test (docs/blueprints/ship_operations_decision_contract.md, §S1):
 *   - Durable parcel identity per (shop, order, batch), independent of the Pack session generation.
 *   - Package 1 opens implicitly on the first committed Pack scan; exactly one open parcel at any time.
 *   - Every committed scan is allocated to exactly one parcel in the SAME transaction (rollback together).
 *   - Exact LSU and generic quantity stay distinct (a count never becomes a fictitious unit).
 *   - The final verified scan finalizes parcel contents (F1) without changing Pack completion or metering;
 *     physical sealing / dispatch readiness are never inferred from contents verification.
 *   - Orders already in Pack before S1 finish under the legacy contract with no parcel history (F2).
 *   - Packaging profiles: schema + authorized API only (F3). No arbitrary parcel-count limit (F4).
 *   - Multi-parcel operation stays disabled unless the deployment switch is on, because label and dispatch
 *     are still order-level (criterion 13).
 *
 * Fixtures reuse the certified PACK-LOCK-ORDER-1 shapes (pack-lock-order-p1-dl.test.ts).
 * Mocked (fail-closed only): notification dispatch, Shopify writeback, carrier label purchase.
 * Disposable DB only.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { systemQuery, withTenant } from '@lasyncro/backend-core/db.js';
import { getOrRotateOpenUsagePeriod } from 'api-src/api/billing/usagePeriod.service';
import { resolvePickRecoveryThresholdMinutes } from 'api-src/services/wms/pickAssignment.service';
import { allocateScanToParcel, readOrderParcels } from 'api-src/services/wms/packParcel.service';
import { app, claim, complete, createMember, fixture, seedOrder, type Fx, type Member } from './pick-assign-sf-01.fixture';

const mockDispatchNotification = jest.fn().mockResolvedValue(undefined);
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: (...args: unknown[]) => mockDispatchNotification(...args),
}));
const mockShopifyWriteback = jest.fn().mockResolvedValue(undefined);
jest.mock('api-src/services/wms/shopifyFulfillmentWriteback.service', () => ({
  ...jest.requireActual('api-src/services/wms/shopifyFulfillmentWriteback.service'),
  writeShopifyFulfillment: (...args: unknown[]) => mockShopifyWriteback(...args),
}));
const mockLabelPurchase = jest.fn(async () => { throw new Error('PROVIDER_CALL_FORBIDDEN_IN_TEST'); });
jest.mock('api-src/services/wms/carrierLabel.service', () => ({
  ...jest.requireActual('api-src/services/wms/carrierLabel.service'),
  generateAndPersistLabel: (...args: unknown[]) => (mockLabelPurchase as any)(...args),
}));
// Criterion 1: a refusal after the scan (here: metering) must roll back the parcel allocation with it.
let mockMeterFailure = false;
jest.mock('api-src/services/billing/packOrderMetering.service', () => {
  const actual = jest.requireActual('api-src/services/billing/packOrderMetering.service');
  return {
    ...actual,
    meterPackedOrder: async (...args: unknown[]) => {
      if (mockMeterFailure) throw new Error('S1_INJECTED_METER_REFUSAL');
      return actual.meterPackedOrder(...args);
    },
  };
});

jest.setTimeout(300_000);
const MULTI = 'PACK_MULTI_PARCEL_ENABLED';
const previousMulti = process.env[MULTI];
afterEach(() => {
  mockMeterFailure = false;
  if (previousMulti === undefined) delete process.env[MULTI]; else process.env[MULTI] = previousMulti;
});
afterAll(async () => { await db.destroy(); });

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const rootOf = (fx: Fx) => `WH-${fx.shop.shopId}-ROOT`;
const USED = 10;
const send = (req: request.Test) => new Promise<request.Response>((resolve, reject) =>
  req.end((err, res) => (err && !res ? reject(err) : resolve(res))));
const enableMulti = () => { process.env[MULTI] = 'true'; };

// ── fixtures (certified P1-DL shapes) ────────────────────────────────────────

async function setCommercial(shopId: number): Promise<number> {
  return withTenant(shopId, async (trx) => {
    const sub = { tier: 'core', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: 'cus_s1_fixture',
      extra_seats: 10 }; // B4: Core includes three; these shops have more people working.
    const existing = await trx('shop_subscriptions').where({ shop_id: shopId }).first('id');
    if (existing) await trx('shop_subscriptions').where({ shop_id: shopId }).update(sub);
    else await trx('shop_subscriptions').insert({ shop_id: shopId, ...sub });
    const period = await getOrRotateOpenUsagePeriod(trx, shopId);
    await trx('shop_usage_metrics').where({ id: period.id, shop_id: shopId }).update({ shipped_orders: USED });
    return Number(period.id);
  });
}

interface G {
  fx: Fx; shopId: number; batchId: string; orders: string[]; lines: string[]; periodId: number; threshold: number;
  barcode: string; A: Member; B: Member;
}

/** Generic (unlabelled) orders of the given quantities, released, Picked and Pick-completed. */
async function genericBatch(quantities: number[]): Promise<G> {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  const periodId = await setCommercial(shopId);
  const v = fx.variants[0];
  const orders: string[] = [];
  for (const q of quantities) orders.push(await seedOrder(shopId, v, q));
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: orders, exclusive: true });
  expect({ status: rel.status, body: rel.body }).toMatchObject({ status: 201 });
  const batchId = rel.body.pick_batch_id as string;
  const picker = await createMember(shopId, 's1-picker');
  const allocs = await withTenant(shopId, (trx) => trx('pick_reservation_allocations').where({ shop_id: shopId, pick_batch_id: batchId }).select('*'));
  const pickGen = (await claim(picker.token, batchId)).body.pick_claim_generation;
  for (const a of allocs) {
    const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(picker.token)).send({
      pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
      reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: Number(a.quantity),
      pick_claim_generation: pickGen,
    });
    expect({ status: pick.status, body: pick.body }).toMatchObject({ status: 201 });
  }
  expect((await complete(picker.token, batchId, pickGen)).status).toBe(200);
  const threshold = await withTenant(shopId, (trx) => resolvePickRecoveryThresholdMinutes(trx, shopId, batchId));
  const row = await withTenant(shopId, (trx) => trx('variants').where({ shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id }).first('barcode'));
  expect(row?.barcode).toBeTruthy();
  const lines = await withTenant(shopId, async (trx) => {
    const out: string[] = [];
    for (const o of orders) out.push((await trx('order_line_items').where({ lasyncro_order_id: o }).first('lasyncro_line_item_id')).lasyncro_line_item_id);
    return out;
  });
  return { fx, shopId, batchId, orders, lines, periodId, threshold, barcode: row.barcode, A: fx.A, B: fx.B };
}

interface L { fx: Fx; shopId: number; batchId: string; periodId: number; A: Member; orderId: string; lineId: string; units: string[] }

/** One order of two labelled (LSU-required) units, Picked by exact LSU and Pick-completed. */
async function labelledOrder(): Promise<L> {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  const periodId = await setCommercial(shopId);
  const picker = await createMember(shopId, 's1-lsu-picker');
  const v = fx.variants[0];
  const bin = `S1-${crypto.randomBytes(3).toString('hex')}`;
  const shelf = await withTenant(shopId, async (trx) => {
    const rootRow = await trx('warehouse_locations').where({ shop_id: shopId, location_code: rootOf(fx) }).first('warehouse_id');
    await trx('warehouse_locations').insert({
      shop_id: shopId, warehouse_id: rootRow.warehouse_id, location_code: bin, type: 'bin', zone_type: 'pick', active: true, parent_location_code: rootOf(fx),
    });
    expect(await trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id, location_code: rootOf(fx) })
      .where('available_quantity', '>=', 2)
      .update({ on_hand_quantity: trx.raw('on_hand_quantity - 2'), available_quantity: trx.raw('available_quantity - 2') })).toBe(1);
    await trx('inventory_truth').insert({
      shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id, location_code: bin, on_hand_quantity: 2,
      reserved_quantity: 0, committed_quantity: 0, available_quantity: 2, last_evaluated_at: new Date(),
    });
    const [supplier] = await trx('suppliers').insert({ shop_id: shopId, name: `S1 ${crypto.randomUUID()}` }).returning('id');
    const [po] = await trx('purchase_orders').insert({ shop_id: shopId, supplier_id: supplier.id }).returning('id');
    const [job] = await trx('receive_jobs').insert({ shop_id: shopId, po_id: po.id }).returning('receive_job_id');
    const [line] = await trx('receive_job_lines')
      .insert({ shop_id: shopId, receive_job_id: job.receive_job_id, lasyncro_variant_id: v.lasyncro_variant_id, quantity_expected: 2 })
      .returning('receive_job_line_id');
    for (let i = 1; i <= 2; i++) {
      await trx('inventory_units').insert({
        shop_id: shopId, lasyncro_unit_id: `LSU-${crypto.randomBytes(4).toString('hex')}`, lasyncro_variant_id: v.lasyncro_variant_id,
        receive_job_line_id: line.receive_job_line_id, receive_sequence: i, status: 'stowed', current_location_code: bin, label_printed_at: new Date(),
      });
    }
    return (await trx('inventory_units').where({ shop_id: shopId, receive_job_line_id: line.receive_job_line_id }).orderBy('id').pluck('lasyncro_unit_id')) as string[];
  });
  const orderId = await seedOrder(shopId, v, 2);
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: [orderId], exclusive: true });
  expect({ status: rel.status, body: rel.body }).toMatchObject({ status: 201 });
  const batchId = rel.body.pick_batch_id as string;
  const [a] = await withTenant(shopId, (trx) => trx('pick_reservation_allocations').where({ shop_id: shopId, pick_batch_id: batchId }).select('*'));
  const gen = (await claim(picker.token, batchId)).body.pick_claim_generation;
  const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(picker.token)).send({
    pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
    reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: 2, lasyncro_unit_ids: shelf, pick_claim_generation: gen,
  });
  expect({ status: pick.status, body: pick.body }).toMatchObject({ status: 201 });
  expect((await complete(picker.token, batchId, gen)).status).toBe(200);
  return { fx, shopId, batchId, periodId, A: fx.A, orderId, lineId: a.lasyncro_line_item_id, units: shelf };
}

// ── routes (real controller) ────────────────────────────────────────────────

const orderPath = (batchId: string, orderId: string) => `/api/v1/wms/batch/${batchId}/pack/orders/${orderId}`;
const open = (token: string, batchId: string, orderId: string) =>
  send(request(app).post(`${orderPath(batchId, orderId)}/open`).set(bearer(token)).send({}));
const takeover = (token: string, batchId: string, orderId: string, expected: unknown) =>
  send(request(app).post(`${orderPath(batchId, orderId)}/takeover`).set(bearer(token)).send({ expected_session_id: expected, reason: 'S1 idle takeover' }));
const custodyAck = (token: string, batchId: string, orderId: string, sessionId: unknown) =>
  send(request(app).post(`${orderPath(batchId, orderId)}/custody-ack`).set(bearer(token)).send({ pack_session_id: sessionId }));
const nextParcel = (token: string, batchId: string, orderId: string, sessionId: unknown, eventId: string = crypto.randomUUID()) =>
  send(request(app).post(`${orderPath(batchId, orderId)}/parcels/next`).set(bearer(token)).send({ pack_session_id: sessionId, client_event_id: eventId }));
const productScan = (token: string, batchId: string, orderId: string, barcode: string, quantity: number, sessionId: unknown) =>
  send(request(app).post('/api/v1/wms/pack/scan').set(bearer(token)).send({
    pick_batch_id: batchId, lasyncro_order_id: orderId, quantity_confirmed: quantity, scanned_value: barcode,
    client_event_id: crypto.randomUUID(), pack_session_id: sessionId,
  }));
const lsu = (token: string, unit: string, orderId: string, sessionId?: string) =>
  send(request(app).post('/api/v1/wms/pack/free-scan').set(bearer(token)).send({
    scanned_value: unit, expected_lasyncro_order_id: orderId, ...(sessionId !== undefined ? { pack_session_id: sessionId } : {}),
  }));

const r = (res: request.Response | string) => (typeof res === 'string' ? res : { status: res.status, error: res.body?.error });
const sid = (res: request.Response): string | undefined => res.body?.pack_session?.id;

// ── state ───────────────────────────────────────────────────────────────────

async function parcels(shopId: number, orderId: string) {
  return withTenant(shopId, async (trx) => {
    const rows = await trx('pack_parcels').where({ shop_id: shopId, lasyncro_order_id: orderId }).orderBy('sequence')
      .select('id', 'sequence', 'status', 'closure_basis');
    const contents = await trx('pack_parcel_contents as c').join('pack_parcels as p', 'p.id', 'c.parcel_id')
      .where({ 'c.shop_id': shopId, 'c.lasyncro_order_id': orderId })
      .orderBy([{ column: 'p.sequence' }, { column: 'c.allocated_at' }])
      .select('p.sequence', 'c.quantity', 'c.lasyncro_unit_id', 'c.verification_epoch');
    return {
      parcels: rows.map((p: any) => `P${p.sequence}:${p.status}${p.closure_basis ? `:${p.closure_basis}` : ''}`),
      ids: rows.map((p: any) => p.id as string),
      contents: contents.map((c: any) => `P${c.sequence}:${c.lasyncro_unit_id ?? 'generic'}x${c.quantity}`),
    };
  });
}

async function commercial(shopId: number, periodId: number, orderId: string) {
  return withTenant(shopId, async (trx) => ({
    ows: (await trx('order_warehouse_status').where({ lasyncro_order_id: orderId }).first('status'))?.status,
    usage: Number((await trx('shop_usage_metrics').where({ id: periodId, shop_id: shopId }).first('shipped_orders'))?.shipped_orders),
    packScans: Number((await trx('pack_scan_log').where({ shop_id: shopId, lasyncro_order_id: orderId, status: 'confirmed' }).count('* as c'))[0].c),
    movements: Number((await trx('inventory_movements').where({ shop_id: shopId }).count('* as c'))[0].c),
  }));
}

// ─────────────────────────────────────────────────────────────────────────────

describe('S1 — single-parcel compatibility (criteria 1, 3, 10)', () => {
  it('S1-01 — the first scan opens P1 implicitly; the final scan finalizes contents; completion and one meter unchanged', async () => {
    const g = await genericBatch([2]);
    const o = g.orders[0];
    const a = await open(g.A.token, g.batchId, o);
    expect(a.status).toBe(200);
    expect(a.body.parcels).toMatchObject({ mode: 'parcel', active_parcel: null, parcels: [] });
    const before = await commercial(g.shopId, g.periodId, o);

    const first = await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    expect({ status: first.status, parcel: first.body.parcel?.sequence }).toEqual({ status: 201, parcel: 1 });
    expect(await parcels(g.shopId, o)).toMatchObject({ parcels: ['P1:open'], contents: ['P1:genericx1'] });

    const last = await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    expect({ status: last.status, packed: last.body.order_packed, parcel: last.body.parcel?.sequence }).toEqual({ status: 201, packed: true, parcel: 1 });
    const after = await commercial(g.shopId, g.periodId, o);
    expect(await parcels(g.shopId, o)).toMatchObject({
      parcels: ['P1:closed:contents_verified'], contents: ['P1:genericx1', 'P1:genericx1'],
    });
    // One meter, no extra inventory movement from parcel allocation.
    expect({ ows: after.ows, usage: after.usage, packScans: after.packScans, movements: after.movements - before.movements })
      .toEqual({ ows: 'packed', usage: USED + 1, packScans: 2, movements: 0 });
  });

  it('S1-02 — a refusal after the final scan rolls back scan, allocation and contents finalization together', async () => {
    const g = await genericBatch([1]);
    const o = g.orders[0];
    const a = await open(g.A.token, g.batchId, o);
    mockMeterFailure = true;
    const res = await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await parcels(g.shopId, o)).toEqual({ parcels: [], ids: [], contents: [] });
    expect(await commercial(g.shopId, g.periodId, o)).toMatchObject({ packScans: 0, usage: USED });
    mockMeterFailure = false;
    const retry = await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    expect({ status: retry.status, packed: retry.body.order_packed }).toEqual({ status: 201, packed: true });
    expect(await parcels(g.shopId, o)).toMatchObject({ parcels: ['P1:closed:contents_verified'], contents: ['P1:genericx1'] });
  });

  it('S1-03 — readiness stays separate: verified contents never imply physical closure or dispatch readiness (F1)', async () => {
    const g = await genericBatch([1]);
    const o = g.orders[0];
    const a = await open(g.A.token, g.batchId, o);
    const res = await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    expect(res.body.order_packed).toBe(true);
    expect(res.body.parcel_readiness).toEqual({
      contents_final: true, physical_closure_confirmed: false, dispatch_ready: false,
      blockers: ['physical_closure_unconfirmed'],
    });
  });
});

describe('S1 — multiple parcels (criteria 4, 5, 13)', () => {
  it('S1-04 — multi-parcel stays disabled without the deployment switch: refused, no parcel change', async () => {
    const g = await genericBatch([2]);
    const o = g.orders[0];
    const a = await open(g.A.token, g.batchId, o);
    await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    const res = await nextParcel(g.A.token, g.batchId, o, sid(a));
    expect(r(res)).toEqual({ status: 409, error: 'PACK_MULTI_PARCEL_UNAVAILABLE' });
    expect((await parcels(g.shopId, o)).parcels).toEqual(['P1:open']);
    for (const value of ['TRUE', '1', 'yes', '']) {
      process.env[MULTI] = value;
      expect(r(await nextParcel(g.A.token, g.batchId, o, sid(a)))).toEqual({ status: 409, error: 'PACK_MULTI_PARCEL_UNAVAILABLE' });
    }
    expect((await parcels(g.shopId, o)).parcels).toEqual(['P1:open']);
  });

  it('S1-05 — same SKU across P1/P2; empty-parcel refusal; idempotent replay; contents never double-allocated', async () => {
    enableMulti();
    const g = await genericBatch([3]);
    const o = g.orders[0];
    const a = await open(g.A.token, g.batchId, o);
    // Nothing scanned yet: P1 is implicit and empty, so "next" is refused.
    expect(r(await nextParcel(g.A.token, g.batchId, o, sid(a)))).toEqual({ status: 409, error: 'PACK_PARCEL_EMPTY' });
    expect((await parcels(g.shopId, o)).parcels).toEqual([]);

    await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    const eventId = crypto.randomUUID();
    const next = await nextParcel(g.A.token, g.batchId, o, sid(a), eventId);
    expect({ status: next.status, active: next.body.active_parcel?.sequence, idempotent: next.body.idempotent })
      .toEqual({ status: 200, active: 2, idempotent: false });
    const replay = await nextParcel(g.A.token, g.batchId, o, sid(a), eventId);
    expect({ status: replay.status, active: replay.body.active_parcel?.id, idempotent: replay.body.idempotent })
      .toEqual({ status: 200, active: next.body.active_parcel.id, idempotent: true });
    // P2 is open and empty: a fresh "next" is refused.
    expect(r(await nextParcel(g.A.token, g.batchId, o, sid(a)))).toEqual({ status: 409, error: 'PACK_PARCEL_EMPTY' });
    expect((await parcels(g.shopId, o)).parcels).toEqual(['P1:closed:next_parcel', 'P2:open']);

    const second = await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    expect(second.body.parcel?.sequence).toBe(2);
    const last = await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    expect({ packed: last.body.order_packed, parcel: last.body.parcel?.sequence }).toEqual({ packed: true, parcel: 2 });
    expect(await parcels(g.shopId, o)).toMatchObject({
      parcels: ['P1:closed:next_parcel', 'P2:closed:contents_verified'],
      contents: ['P1:genericx1', 'P2:genericx1', 'P2:genericx1'],
    });
    // Every confirmed scan is allocated exactly once.
    const unallocated = await withTenant(g.shopId, (trx) => trx('pack_scan_log as s')
      .leftJoin('pack_parcel_contents as c', 'c.scan_id', 's.scan_id')
      .where({ 's.shop_id': g.shopId, 's.lasyncro_order_id': o }).whereNull('c.scan_id').count('* as c'));
    expect(Number(unallocated[0].c)).toBe(0);
    expect((await commercial(g.shopId, g.periodId, o)).usage).toBe(USED + 1);
    // After completion no further parcel may be opened.
    expect((await nextParcel(g.A.token, g.batchId, o, sid(a))).status).toBe(409);
  });

  it('S1-06 — per-line allocation per parcel is reported, not a single line-level tag', async () => {
    enableMulti();
    const g = await genericBatch([3]);
    const o = g.orders[0];
    const a = await open(g.A.token, g.batchId, o);
    await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    await nextParcel(g.A.token, g.batchId, o, sid(a));
    await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    const view = (await open(g.A.token, g.batchId, o)).body.parcels;
    expect(view.parcels.map((p: any) => ({ seq: p.sequence, status: p.status, lines: p.lines }))).toEqual([
      { seq: 1, status: 'closed', lines: [{ lasyncro_line_item_id: g.lines[0], quantity: 1, exact_units: [] }] },
      { seq: 2, status: 'open', lines: [{ lasyncro_line_item_id: g.lines[0], quantity: 1, exact_units: [] }] },
    ]);
    expect(view.active_parcel.sequence).toBe(2);
  });
});

describe('S1 — durable identity across resume and takeover (criterion 6)', () => {
  it('S1-07 — resume and takeover restore the exact active parcel; new scans continue into it', async () => {
    enableMulti();
    const g = await genericBatch([3]);
    const o = g.orders[0];
    const a = await open(g.A.token, g.batchId, o);
    await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    const next = await nextParcel(g.A.token, g.batchId, o, sid(a));
    const p2 = next.body.active_parcel.id;

    const resumed = await open(g.A.token, g.batchId, o);
    expect({ resumed: resumed.body.resumed, active: resumed.body.parcels.active_parcel?.id }).toEqual({ resumed: true, active: p2 });

    await withTenant(g.shopId, (trx) => trx('pack_order_sessions').where({ shop_id: g.shopId, lasyncro_order_id: o, status: 'active' })
      .update({ last_activity_at: trx.raw(`now() - (? * interval '1 minute')`, [g.threshold + 1]) }));
    const tk = await takeover(g.B.token, g.batchId, o, sid(a));
    expect(tk.status).toBe(200);
    expect((await custodyAck(g.B.token, g.batchId, o, tk.body.pack_session.id)).status).toBe(200);
    const b = await open(g.B.token, g.batchId, o);
    expect(b.body.parcels.active_parcel?.id).toBe(p2);
    // The superseded session cannot write into the parcel.
    expect((await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a))).status).toBeGreaterThanOrEqual(400);
    expect((await nextParcel(g.A.token, g.batchId, o, sid(a))).status).toBeGreaterThanOrEqual(400);
    const scanB = await productScan(g.B.token, g.batchId, o, g.barcode, 1, sid(b));
    expect(scanB.body.parcel?.id).toBe(p2);
    expect((await parcels(g.shopId, o)).parcels).toEqual(['P1:closed:next_parcel', 'P2:open']);
  });
});

describe('S1 — exact LSU and verification epochs (criteria 2, 4, 7)', () => {
  it('S1-08 — exact units carry identity; a unit re-verified under a new epoch stays in its original parcel, counted once', async () => {
    enableMulti();
    const l = await labelledOrder();
    const [u0, u1] = l.units;
    const first = await lsu(l.A.token, u0, l.orderId);
    expect({ status: first.status, parcel: first.body.parcel?.sequence }).toEqual({ status: 200, parcel: 1 });
    const s = sid(first)!;
    const next = await nextParcel(l.A.token, l.batchId, l.orderId, s);
    expect(next.status).toBe(200);

    // A resolved exception cycle rotates the order's verification epoch (0244 foundation) and the packed
    // unit is re-verified by confirmPackScan (reverifiedPackedUnit). A real resolved cycle needs the
    // certification overlay (pack-recovery-certification.test.ts), so this exercises the exact allocation
    // call confirmPackScan makes for that path, on its exact evidence row shape, inside one transaction.
    const reverify = (epoch: string, reverifiedUnit: boolean) => withTenant(l.shopId, async (trx) => {
      await trx('order_warehouse_status').where({ lasyncro_order_id: l.orderId }).update({ pack_verification_epoch: epoch });
      const v = await trx('order_line_items').where({ lasyncro_line_item_id: l.lineId }).first('lasyncro_variant_id');
      const scanId = crypto.randomUUID();
      await trx('pack_scan_log').insert({
        scan_id: scanId, verification_epoch: epoch, shop_id: l.shopId, pick_batch_id: l.batchId, lasyncro_order_id: l.orderId,
        lasyncro_line_item_id: l.lineId, lasyncro_variant_id: v.lasyncro_variant_id, lasyncro_unit_id: u0,
        quantity_confirmed: 1, status: 'confirmed', scanned_by: l.A.userId, scanned_at: new Date(),
      });
      const parcel = await allocateScanToParcel(trx, {
        shopId: l.shopId, batchId: l.batchId, orderId: l.orderId, sessionId: s, userId: l.A.userId, scanId,
        lineItemId: l.lineId, unitId: u0, quantity: 1, verificationEpoch: epoch, reverifiedUnit,
      });
      return { parcel: parcel?.sequence, view: await readOrderParcels(trx, { shopId: l.shopId, batchId: l.batchId, orderId: l.orderId }) };
    }).then((x) => x, (e: any) => `${e?.code}:${String(e?.message ?? '').split(' - ').pop()}`);

    const epoch = crypto.randomUUID();
    // A caller that does not flag re-verification still cannot relocate u0 into the open P2 (DB guard);
    // the whole transaction (epoch rotation, evidence, allocation) rolls back.
    expect(await reverify(epoch, false)).toMatch(/^23514:PACK_PARCEL_UNIT_RELOCATION/);
    const kept = await reverify(epoch, true) as any;
    expect(kept.parcel).toBe(1);
    // Current-epoch view: u0 once, in P1 (closed); P2 stays the active, still-empty parcel.
    expect(kept.view.parcels.map((p: any) => ({ seq: p.sequence, status: p.status, units: p.lines.flatMap((x: any) => x.exact_units) })))
      .toEqual([{ seq: 1, status: 'closed', units: [u0] }, { seq: 2, status: 'open', units: [] }]);
    expect(kept.view.active_parcel.sequence).toBe(2);

    // The second unit goes to the active parcel; history keeps both P1 rows for u0; no second custody transition.
    const state = await parcels(l.shopId, l.orderId);
    expect(state).toMatchObject({
      parcels: ['P1:closed:next_parcel', 'P2:open'],
      contents: [`P1:${u0}x1`, `P1:${u0}x1`],
    });
    expect(u1).toBeTruthy();
    const packed = await withTenant(l.shopId, (trx) => trx('inventory_units').where({ shop_id: l.shopId, status: 'packed' }).count('* as c'));
    expect(Number(packed[0].c)).toBe(1);
  });

  // ATTEMPT 3 — generic counts have no unit identity: preserve the parcel only when provable, else fail closed.
  const genericReverify = (g: G, o: string, sessionId: string, epoch: string) => withTenant(g.shopId, async (trx) => {
    await trx('order_warehouse_status').where({ lasyncro_order_id: o }).update({ pack_verification_epoch: epoch });
    const v = await trx('order_line_items').where({ lasyncro_line_item_id: g.lines[0] }).first('lasyncro_variant_id');
    const scanId = crypto.randomUUID();
    await trx('pack_scan_log').insert({
      scan_id: scanId, verification_epoch: epoch, shop_id: g.shopId, pick_batch_id: g.batchId, lasyncro_order_id: o,
      lasyncro_line_item_id: g.lines[0], lasyncro_variant_id: v.lasyncro_variant_id, quantity_confirmed: 1,
      status: 'confirmed', scanned_by: g.A.userId, scanned_at: new Date(),
    });
    const parcel = await allocateScanToParcel(trx, {
      shopId: g.shopId, batchId: g.batchId, orderId: o, sessionId, userId: g.A.userId, scanId,
      lineItemId: g.lines[0], unitId: null, quantity: 1, verificationEpoch: epoch, reverifiedUnit: false,
    });
    return parcel?.sequence;
  }).then((x) => x, (e: any) => e?.code ?? e?.message);

  it('S1-08b — a generic count re-verified under a new epoch stays in the one parcel that provably holds the line', async () => {
    enableMulti();
    const g = await genericBatch([2]);
    const o = g.orders[0];
    const a = await open(g.A.token, g.batchId, o);
    await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    expect((await nextParcel(g.A.token, g.batchId, o, sid(a))).status).toBe(200); // P1 closed, P2 open and empty
    expect(await genericReverify(g, o, sid(a)!, crypto.randomUUID())).toBe(1);
    expect((await parcels(g.shopId, o)).contents).toEqual(['P1:genericx1', 'P1:genericx1']);
  });

  it('S1-08c — a generic count whose line spans several parcels fails closed; scan, epoch and allocation roll back', async () => {
    enableMulti();
    const g = await genericBatch([3]);
    const o = g.orders[0];
    const a = await open(g.A.token, g.batchId, o);
    await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    expect((await nextParcel(g.A.token, g.batchId, o, sid(a))).status).toBe(200);
    await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    const before = await parcels(g.shopId, o);
    expect(await genericReverify(g, o, sid(a)!, crypto.randomUUID())).toBe('PACK_PARCEL_REVERIFICATION_AMBIGUOUS');
    expect(await parcels(g.shopId, o)).toEqual(before);
    expect((await commercial(g.shopId, g.periodId, o)).packScans).toBe(2);
  });

  it('S1-09 — the database refuses inconsistent, relocated, rewritten or deleted parcel evidence', async () => {
    enableMulti();
    const l = await labelledOrder();
    const first = await lsu(l.A.token, l.units[0], l.orderId);
    const s = sid(first)!;
    const { ids } = await parcels(l.shopId, l.orderId);
    const p1 = ids[0];
    const scan = await withTenant(l.shopId, (trx) => trx('pack_scan_log').where({ shop_id: l.shopId, lasyncro_order_id: l.orderId }).first('*'));
    const code = (p: Promise<unknown>) => p.then(() => 'OK', (e: any) => e?.code ?? e?.message);

    // A scan is allocated at most once.
    expect(await code(withTenant(l.shopId, (trx) => trx('pack_parcel_contents').insert({
      scan_id: scan.scan_id, shop_id: l.shopId, parcel_id: p1, pick_batch_id: l.batchId, lasyncro_order_id: l.orderId,
      lasyncro_line_item_id: l.lineId, lasyncro_unit_id: l.units[0], quantity: 1, allocated_by: l.A.userId,
    })))).toBe('23505');
    // Contents are append-only; parcels keep their identity and are never deleted.
    expect(await code(withTenant(l.shopId, (trx) => trx('pack_parcel_contents').where({ scan_id: scan.scan_id }).update({ quantity: 2 })))).toBe('42501');
    expect(await code(withTenant(l.shopId, (trx) => trx('pack_parcel_contents').where({ scan_id: scan.scan_id }).del()))).toBe('42501');
    expect(await code(withTenant(l.shopId, (trx) => trx('pack_parcels').where({ id: p1 }).update({ sequence: 7 })))).toBe('42501');
    expect(await code(withTenant(l.shopId, (trx) => trx('pack_parcels').where({ id: p1 }).del()))).toBe('42501');
    // A second open parcel for the same order/batch is impossible.
    expect(await code(withTenant(l.shopId, (trx) => trx('pack_parcels').insert({
      shop_id: l.shopId, pick_batch_id: l.batchId, lasyncro_order_id: l.orderId, sequence: 2, opened_session_id: s, opened_by: l.A.userId,
    })))).toMatch(/23505|PACK_PARCEL/);

    // Close P1 via the real command, then try to relocate the second unit's future scan into closed P1 directly.
    expect((await nextParcel(l.A.token, l.batchId, l.orderId, s)).status).toBe(200);
    const second = await lsu(l.A.token, l.units[1], l.orderId, s);
    expect(second.body.parcel?.sequence).toBe(2);
    const p2 = (await parcels(l.shopId, l.orderId)).ids[1];
    // An unallocated confirmed evidence row (written directly) can only be allocated with its exact identity,
    // and never into a closed parcel.
    const loose = await withTenant(l.shopId, async (trx) => {
      const v = await trx('order_line_items').where({ lasyncro_line_item_id: l.lineId }).first('lasyncro_variant_id');
      const [row] = await trx('pack_scan_log').insert({
        shop_id: l.shopId, pick_batch_id: l.batchId, lasyncro_order_id: l.orderId, lasyncro_line_item_id: l.lineId,
        lasyncro_variant_id: v.lasyncro_variant_id, quantity_confirmed: 1, status: 'confirmed', scanned_by: l.A.userId, scanned_at: new Date(),
      }).returning('scan_id');
      return row.scan_id as string;
    });
    const allocate = (over: Record<string, unknown>) => code(withTenant(l.shopId, (trx) => trx('pack_parcel_contents').insert({
      scan_id: loose, shop_id: l.shopId, parcel_id: p2, pick_batch_id: l.batchId, lasyncro_order_id: l.orderId,
      lasyncro_line_item_id: l.lineId, lasyncro_unit_id: null, quantity: 1, allocated_by: l.A.userId, ...over,
    })));
    expect(await allocate({ quantity: 2 })).toBe('23514');
    expect(await allocate({ lasyncro_unit_id: l.units[0] })).toBe('23514');
    expect(await allocate({ lasyncro_line_item_id: crypto.randomUUID() })).toBe('23514');
    expect(await allocate({ parcel_id: p1 })).toBe('23514');
    expect(await allocate({ pick_batch_id: crypto.randomUUID() })).toBe('23514');
    const catalog = await systemQuery(db.raw(`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
        has_table_privilege('sf_app', c.oid, 'DELETE') AS can_delete,
        has_table_privilege('sf_app', c.oid, 'TRUNCATE') AS can_truncate,
        has_column_privilege('sf_app', c.oid, 'shop_id', 'UPDATE') AS can_retenant
      FROM pg_class c WHERE c.relname IN ('pack_parcels','pack_parcel_contents','packaging_profiles') ORDER BY c.relname`));
    expect(catalog.rows).toEqual([
      { relname: 'pack_parcel_contents', relrowsecurity: true, relforcerowsecurity: true, can_delete: false, can_truncate: false, can_retenant: false },
      { relname: 'pack_parcels', relrowsecurity: true, relforcerowsecurity: true, can_delete: false, can_truncate: false, can_retenant: false },
      { relname: 'packaging_profiles', relrowsecurity: true, relforcerowsecurity: true, can_delete: false, can_truncate: false, can_retenant: false },
    ]);
  });

  it('S1-10 — tenant isolation: another tenant neither sees nor writes this tenant\'s parcels', async () => {
    const g = await genericBatch([1]);
    const other = await fixture();
    const a = await open(g.A.token, g.batchId, g.orders[0]);
    await productScan(g.A.token, g.batchId, g.orders[0], g.barcode, 1, sid(a));
    const foreign = await withTenant(other.shop.shopId, async (trx) => ({
      parcels: Number((await trx('pack_parcels').count('* as c'))[0].c),
      contents: Number((await trx('pack_parcel_contents').count('* as c'))[0].c),
    }));
    expect(foreign).toEqual({ parcels: 0, contents: 0 });
    const forged = await withTenant(other.shop.shopId, (trx) => trx('pack_parcels').insert({
      shop_id: g.shopId, pick_batch_id: g.batchId, lasyncro_order_id: g.orders[0], sequence: 9,
      opened_session_id: sid(a), opened_by: g.A.userId,
    })).then(() => 'OK', (e: any) => e?.code);
    expect(forged).not.toBe('OK');
    const res = await nextParcel(other.A.token, g.batchId, g.orders[0], sid(a));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });
});

describe('S1 — legacy in-progress orders (criterion 9, F2)', () => {
  it('S1-11 — an order with Pack evidence but no parcel finishes under the legacy contract, with no fabricated parcel history', async () => {
    enableMulti();
    const g = await genericBatch([2]);
    const o = g.orders[0];
    const a = await open(g.A.token, g.batchId, o);
    // Pre-S1 shape: one committed generic scan written before parcels existed (exact 0086 row shape).
    await withTenant(g.shopId, async (trx) => {
      const now = new Date();
      await trx('pick_batches').where({ shop_id: g.shopId, pick_batch_id: g.batchId }).update({ status: 'packing', updated_at: now });
      await trx('order_warehouse_status').where({ lasyncro_order_id: o }).update({ status: 'packing', status_updated_at: now, updated_at: now });
      const v = await trx('order_line_items').where({ lasyncro_line_item_id: g.lines[0] }).first('lasyncro_variant_id');
      await trx('pack_scan_log').insert({
        shop_id: g.shopId, pick_batch_id: g.batchId, lasyncro_order_id: o, lasyncro_line_item_id: g.lines[0],
        lasyncro_variant_id: v.lasyncro_variant_id, quantity_confirmed: 1, status: 'confirmed', scanned_by: g.A.userId, scanned_at: now,
      });
    });
    const resumed = await open(g.A.token, g.batchId, o);
    expect(resumed.body.parcels).toMatchObject({ mode: 'legacy', active_parcel: null, parcels: [] });
    expect(r(await nextParcel(g.A.token, g.batchId, o, sid(a)))).toEqual({ status: 409, error: 'PACK_PARCEL_LEGACY_ORDER' });
    const last = await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    expect({ status: last.status, packed: last.body.order_packed, parcel: last.body.parcel ?? null }).toEqual({ status: 201, packed: true, parcel: null });
    expect(await parcels(g.shopId, o)).toEqual({ parcels: [], ids: [], contents: [] });
    expect((await commercial(g.shopId, g.periodId, o)).usage).toBe(USED + 1);
  });
});

describe('S1 — packaging profiles (F3)', () => {
  it('S1-12 — owner/admin create and update profiles; operators read only; validation fails closed; tenant scoped', async () => {
    const fx = await fixture();
    const other = await fixture();
    const base = '/api/v1/wms/packaging-profiles';
    const create = (token: string, body: unknown) => send(request(app).post(base).set(bearer(token)).send(body));
    const ok = await create(fx.shop.ownerToken, {
      name: 'Small box', packaging_type: 'box', length_mm: 300, width_mm: 200, height_mm: 100, tare_weight_g: 150, max_load_g: 5000,
    });
    expect({ status: ok.status, name: ok.body.profile?.name, active: ok.body.profile?.active }).toEqual({ status: 201, name: 'Small box', active: true });
    expect((await create(fx.A.token, { name: 'Op box', packaging_type: 'box' })).status).toBe(403);
    expect((await create(fx.shop.ownerToken, { name: 'Bad', packaging_type: 'box', length_mm: -1, width_mm: 1, height_mm: 1 })).status).toBe(400);
    expect((await create(fx.shop.ownerToken, { name: 'Partial', packaging_type: 'box', length_mm: 10 })).status).toBe(400);
    expect((await create(fx.shop.ownerToken, { name: 'Weird', packaging_type: 'crate' })).status).toBe(400);
    expect((await create(fx.shop.ownerToken, { name: 'small BOX', packaging_type: 'mailer' })).status).toBe(409);
    const custom = await create(fx.shop.ownerToken, { name: 'Custom wrap', packaging_type: 'custom' });
    expect(custom.status).toBe(201);

    const list = await send(request(app).get(base).set(bearer(fx.A.token)));
    expect({ status: list.status, names: list.body.profiles.map((p: any) => p.name).sort() }).toEqual({ status: 200, names: ['Custom wrap', 'Small box'] });
    const foreign = await send(request(app).get(base).set(bearer(other.shop.ownerToken)));
    expect(foreign.body.profiles).toEqual([]);
    const foreignPatch = await send(request(app).patch(`${base}/${ok.body.profile.id}`).set(bearer(other.shop.ownerToken)).send({ active: false }));
    expect(foreignPatch.status).toBe(404);
    const deactivate = await send(request(app).patch(`${base}/${ok.body.profile.id}`).set(bearer(fx.shop.ownerToken)).send({ active: false }));
    expect({ status: deactivate.status, active: deactivate.body.profile?.active }).toEqual({ status: 200, active: false });
    expect((await send(request(app).patch(`${base}/${ok.body.profile.id}`).set(bearer(fx.A.token)).send({ active: true }))).status).toBe(403);
  });
});

describe('S1 — lock order (criterion 12)', () => {
  const lockBatchSql = 'SELECT status FROM pick_batches WHERE shop_id = ? AND pick_batch_id = ? FOR UPDATE';
  it('S1-13 — next-parcel waits on the order anchor before the batch; a canonical O → B holder never deadlocks', async () => {
    enableMulti();
    const g = await genericBatch([2]);
    const o = g.orders[0];
    const a = await open(g.A.token, g.batchId, o);
    await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));

    let release!: () => void;
    const gate = new Promise<void>((res) => { release = res; });
    let locked!: (pid: number) => void;
    const isLocked = new Promise<number>((res) => { locked = res; });
    const holder = withTenant(g.shopId, async (trx: any) => {
      const pid = Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      await trx('orders').where({ shop_id: g.shopId, lasyncro_order_id: o }).forUpdate().select('lasyncro_order_id');
      locked(pid);
      await gate;
      await trx.raw(lockBatchSql, [g.shopId, g.batchId]);
    }).then(() => 'OK', (e: any) => `ERR:${e?.code ?? e?.message}`);
    const holderPid = await isLocked;
    let settled = false;
    const nextP = nextParcel(g.A.token, g.batchId, o, sid(a)).finally(() => { settled = true; });
    let waited = false;
    let batchLockable = 'NOT_PROBED';
    try {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline && !settled) {
        const res = await systemQuery(db.raw(`SELECT a.pid FROM pg_stat_activity a
          WHERE a.datname = current_database() AND a.wait_event_type = 'Lock' AND ? = ANY(pg_blocking_pids(a.pid))`, [holderPid]));
        if (res.rows.length > 0) { waited = true; break; }
        await new Promise((res) => setImmediate(res));
      }
      if (waited) {
        batchLockable = await withTenant(g.shopId, (trx: any) => trx.raw(`${lockBatchSql} NOWAIT`, [g.shopId, g.batchId]))
          .then(() => 'ACQUIRED', (e: any) => `ERR:${e?.code}`);
      }
    } finally {
      release();
    }
    const [holderOutcome, res] = await Promise.all([holder, nextP]);
    expect({ waited, batchLockable, holder: holderOutcome, next: r(res) })
      .toEqual({ waited: true, batchLockable: 'ACQUIRED', holder: 'OK', next: { status: 200, error: undefined } });
    expect((await parcels(g.shopId, o)).parcels).toEqual(['P1:closed:next_parcel', 'P2:open']);
  });
});

// ── SF-SHIP-S2-DYNAMIC-PACK-UX-001 — additive server integration for the Dynamic Pack UX (D03A) ───────────
const setPackaging = (token: string, batchId: string, orderId: string, parcelId: unknown, sessionId: unknown, profileId: unknown) =>
  send(request(app).patch(`${orderPath(batchId, orderId)}/parcels/${parcelId}/packaging`).set(bearer(token))
    .send({ pack_session_id: sessionId, packaging_profile_id: profileId }));

describe('S2 — Dynamic Pack server integration', () => {
  it('S2-01 — every committed scan returns the full parcel view (same as resume); the switch state is reported', async () => {
    const g = await genericBatch([2]);
    const o = g.orders[0];
    const a = await open(g.A.token, g.batchId, o);
    expect(a.body.parcels).toMatchObject({ mode: 'parcel', parcels: [], active_parcel: null, multi_parcel_enabled: false });
    const first = await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    expect(first.status).toBe(201);
    const resumed = (await open(g.A.token, g.batchId, o)).body.parcels;
    expect(first.body.parcels).toEqual(resumed);
    expect(first.body.parcels.parcels.map((p: any) => [p.sequence, p.status, p.packaging_profile_id, p.lines[0].quantity]))
      .toEqual([[1, 'open', null, 1]]);
    enableMulti();
    expect((await open(g.A.token, g.batchId, o)).body.parcels.multi_parcel_enabled).toBe(true);
  });

  it('S2-02 — exact-LSU free-scan also returns the parcel view with the unit identity', async () => {
    const l = await labelledOrder();
    const a = await open(l.A.token, l.batchId, l.orderId);
    const res = await lsu(l.A.token, l.units[0], l.orderId, sid(a));
    expect(res.status).toBe(200);
    expect(res.body.parcels.parcels.map((p: any) => [p.sequence, p.status, p.lines[0].exact_units]))
      .toEqual([[1, 'open', [l.units[0]]]]);
  });

  it('S2-03 — packaging: optional, only on the open parcel, only active same-tenant profiles; never alters contents or completion', async () => {
    enableMulti();
    const g = await genericBatch([2]);
    const other = await fixture();
    const o = g.orders[0];
    const profileOf = async (token: string, name: string) =>
      (await send(request(app).post('/api/v1/wms/packaging-profiles').set(bearer(token)).send({ name, packaging_type: 'box' }))).body.profile.id as string;
    const box = await profileOf(g.fx.shop.ownerToken, `S2 box ${crypto.randomUUID()}`);
    const retired = await profileOf(g.fx.shop.ownerToken, `S2 retired ${crypto.randomUUID()}`);
    await send(request(app).patch(`/api/v1/wms/packaging-profiles/${retired}`).set(bearer(g.fx.shop.ownerToken)).send({ active: false }));
    const foreign = await profileOf(other.shop.ownerToken, `S2 foreign ${crypto.randomUUID()}`);

    const a = await open(g.A.token, g.batchId, o);
    await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    const [p1] = (await parcels(g.shopId, o)).ids;
    const before = (await parcels(g.shopId, o)).contents;

    const set = await setPackaging(g.A.token, g.batchId, o, p1, sid(a), box);
    expect({ status: set.status, profile: set.body.parcels?.parcels[0]?.packaging_profile_id }).toEqual({ status: 200, profile: box });
    expect(r(await setPackaging(g.A.token, g.batchId, o, p1, sid(a), retired))).toEqual({ status: 409, error: 'PACKAGING_PROFILE_UNAVAILABLE' });
    expect(r(await setPackaging(g.A.token, g.batchId, o, p1, sid(a), foreign))).toEqual({ status: 409, error: 'PACKAGING_PROFILE_UNAVAILABLE' });
    expect(r(await setPackaging(g.A.token, g.batchId, o, p1, sid(a), 'not-a-uuid'))).toEqual({ status: 400, error: 'PACK_PARCEL_EVENT_INVALID' });
    expect((await setPackaging(g.A.token, g.batchId, o, p1, crypto.randomUUID(), null)).status).not.toBe(200); // session fence
    const cleared = await setPackaging(g.A.token, g.batchId, o, p1, sid(a), null);
    expect({ status: cleared.status, profile: cleared.body.parcels.parcels[0].packaging_profile_id }).toEqual({ status: 200, profile: null });
    await setPackaging(g.A.token, g.batchId, o, p1, sid(a), box);

    // Closing P1 keeps its packaging; it can no longer change. P2 carries none unless chosen.
    expect((await nextParcel(g.A.token, g.batchId, o, sid(a))).status).toBe(200);
    expect(r(await setPackaging(g.A.token, g.batchId, o, p1, sid(a), null))).toEqual({ status: 409, error: 'PACK_PARCEL_NOT_OPEN' });
    const last = await productScan(g.A.token, g.batchId, o, g.barcode, 1, sid(a));
    expect(last.body.order_packed).toBe(true); // completion never waits for packaging
    const final = await withTenant(g.shopId, (trx) => trx('pack_parcels').where({ shop_id: g.shopId, lasyncro_order_id: o })
      .orderBy('sequence').select('sequence', 'status', 'packaging_profile_id'));
    expect(final.map((p: any) => [p.sequence, p.status, p.packaging_profile_id])).toEqual([[1, 'closed', box], [2, 'closed', null]]);
    expect((await parcels(g.shopId, o)).contents).toEqual([...before, 'P2:genericx1']);
    expect((await commercial(g.shopId, g.periodId, o)).usage).toBe(USED + 1);
  });
});

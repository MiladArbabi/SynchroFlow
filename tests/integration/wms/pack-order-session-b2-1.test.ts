/**
 * SF-PACK-B2-1-ORDER-SESSION — order-scoped Pack sessions. RED contract only
 * (SF-PACK-B2-1-ORDER-SESSION-RED-001). Supersedes the batch-assignment RED
 * contract pack-operational-b2-1.test.ts (decision contract r5, §L2.10).
 *
 * Owner-ratified (decision contract r5, §L2.11): B2-S1..S13 and OD-1..OD-6.
 * - Pack ownership is per ORDER; different orders of one batch may be packed
 *   by different operators at the same time. No manual batch claim.
 * - One active session per order; every start/takeover is a new generation and
 *   consequential writes must present the current session id (pack_session_id).
 * - Expiry (warehouse pick_recovery_threshold_minutes, server activity) makes
 *   takeover eligible; it never transfers ownership by itself.
 * - Owner/admin (wms:pack:assign) may authorize a NAMED operator to take over
 *   early (OD-2); that operator initiates the takeover. r6 OD-4: authorize →
 *   takeover only; no direct supervisor takeover before expiry (an owner/admin
 *   authorizes themselves first).
 * - After any operator change the new operator confirms physical custody (OD-5).
 * - Labels stay in Pack after closure with their own authorization (OD-1).
 * - An LSU scan without a session starts one only for a FREE order (OD-3).
 * - No tokenless legacy mutation bypass (OD-6). No offline mutation queue.
 * - UX: a closed order is "Order already packed."; an order held by someone
 *   else is "Another operator is currently packing this order." (plus a
 *   takeover offer when eligible). In-progress work is never shown as packed.
 *
 * AGENT-PROPOSED WIRE SHAPE (workshop §I; for the lead to confirm before GREEN):
 *   POST  /batch/:b/pack/orders/:o/open                   start | resume → { pack_session: { id, generation, operator_id, custody_ack_required } , ... }
 *   POST  /batch/:b/pack/orders/:o/takeover               { expected_session_id, reason? }
 *   POST  /batch/:b/pack/orders/:o/custody-ack            { pack_session_id }
 *   POST  /batch/:b/pack/orders/:o/release                { pack_session_id }
 *   PATCH /batch/:b/pack/orders/:o/takeover-authorization { authorized_operator_id, expected_session_id, reason }
 *   GET   /pack/queue                                     { orders: [{ lasyncro_order_id, pick_batch_id, session_state }] }
 *   pack_session_id on /pack/scan, /pack/free-scan, /batch/:b/exception (stage=pack), /pack/decision-request
 *   Table pack_order_sessions (migration 0235): one row per generation.
 *   Audit action types carry metadata.lasyncro_order_id.
 *
 * Fixture: real FT2 install, release, exact-LSU Pick (verified lineage),
 * Pick completion by a separate picker, real Pack routes, disposable DB only.
 * o1 has 2 LSUs, o2 has 1 LSU. Mocked: the owner notification dispatcher, the
 * Shopify fulfillment writer (Ship) and the carrier label purchase — the last
 * two fail closed so no provider can ever be called.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { getOrRotateOpenUsagePeriod } from 'api-src/api/billing/usagePeriod.service';
import { unwindCancelledOrder } from 'api-src/services/wms/cancellationUnwind.service';
import { resolvePickRecoveryThresholdMinutes } from 'api-src/services/wms/pickAssignment.service';
import { ACTION_ROLE_MAP } from 'api-src/services/permissions/permissionPolicy';
import {
  app, batchRow, claim, complete, createMember, fixture, seedOrder, type Fx, type Member,
} from './pick-assign-sf-01.fixture';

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

jest.setTimeout(240_000);
afterAll(async () => { await db.destroy(); });

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const rootOf = (fx: Fx) => `WH-${fx.shop.shopId}-ROOT`;
const HELD_MESSAGE = 'Another operator is currently packing this order.';
const PACKED_MESSAGE = 'Order already packed.';
const TABLE_ABSENT = 'PACK_ORDER_SESSIONS_TABLE_ABSENT';

// ── commercial ──────────────────────────────────────────────────────────────

async function setCommercial(shopId: number, used: number): Promise<number> {
  return withTenant(shopId, async (trx) => {
    const sub = { tier: 'core', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: 'cus_b2s_fixture',
      extra_seats: 10 }; // B4: Core includes three; these shops have more people working.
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

// ── real-overlap orchestration (SF-PACK-COMMERCIAL-B1-CORRECTION-001 pattern) ─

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

/** Holds a FOR UPDATE row lock on one row until released. */
async function holdRowLock(shopId: number, table: string, where: Record<string, unknown>) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => { locked = r; });
  const done = withTenant(shopId, async (trx) => {
    await trx(table).where(where).forUpdate().first();
    locked();
    await gate;
  });
  await isLocked;
  return { release: async () => { release(); await done; } };
}

/** Runs `fire` while `table` row is locked; proves `waiters` real lock waiters before releasing. */
async function overlapped<T>(shopId: number, table: string, where: Record<string, unknown>, waiters: number,
  fire: () => Promise<T>[]): Promise<{ overlap: string; results: (T | string)[] }> {
  const holder = await holdRowLock(shopId, table, where);
  const pending = fire();
  let overlap = 'established';
  try {
    await untilLockWaiters(shopId, waiters);
  } catch (e) {
    overlap = (e as Error).message;
  } finally {
    await holder.release();
  }
  const bounded = <X>(x: Promise<X>) => Promise.race([
    x, new Promise<string>((res) => setTimeout(() => res('TIMEOUT_60S'), 60_000)),
  ]);
  return { overlap, results: await Promise.all(pending.map(bounded)) };
}

const send = (req: request.Test) => new Promise<request.Response>((resolve, reject) =>
  req.end((err, res) => (err && !res ? reject(err) : resolve(res))));

// ── LSU fixture ─────────────────────────────────────────────────────────────

async function stockBin(fx: Fx, variantId: string, qty: number) {
  const shopId = fx.shop.shopId;
  const bin = `B2S-${crypto.randomBytes(3).toString('hex')}`;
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
    const [supplier] = await trx('suppliers').insert({ shop_id: shopId, name: `B2S ${crypto.randomUUID()}` }).returning('id');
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

interface PackOrder { orderId: string; units: string[]; lso: string; lineItemId: string; variantId: string }
interface PackFx {
  fx: Fx; shopId: number; batchId: string; periodId: number; threshold: number;
  A: Member; B: Member; C: Member; picker: Member; pickGeneration: string;
  o1: PackOrder; o2: PackOrder;
}

/**
 * One batch: o1 (2 labelled units) and o2 (1 labelled unit), each Picked by
 * exact LSU by a separate picker. Pick-completed unless `pickComplete: false`.
 * No Pack activity of any kind.
 */
async function labelledBatch(opts: { pickComplete?: boolean } = {}): Promise<PackFx> {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  const periodId = await setCommercial(shopId, 10);
  const picker = await createMember(shopId, 'picker');
  const v = fx.variants[0];
  const bin = await stockBin(fx, v.lasyncro_variant_id, 3);
  const shelf = await labelledUnits(fx, v.lasyncro_variant_id, bin, 3);
  const o1 = await seedOrder(shopId, v, 2);
  const o2 = await seedOrder(shopId, v, 1);
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: [o1, o2], exclusive: true });
  expect({ status: rel.status, body: rel.body }).toMatchObject({ status: 201 });
  const batchId = rel.body.pick_batch_id as string;
  const allocs = await withTenant(shopId, (trx) => trx('pick_reservation_allocations as pra')
    .join('order_line_items as oli', 'oli.lasyncro_line_item_id', 'pra.lasyncro_line_item_id')
    .where({ 'pra.shop_id': shopId, 'pra.pick_batch_id': batchId })
    .orderBy('pra.allocation_id').select('pra.*', 'oli.lasyncro_order_id'));
  const gen = (await claim(picker.token, batchId)).body.pick_claim_generation;
  const byOrder = new Map<string, string[]>([[o1, []], [o2, []]]);
  const lineOf = new Map<string, string>();
  let next = 0;
  for (const orderId of [o1, o2]) {
    for (const a of allocs.filter((x: any) => x.lasyncro_order_id === orderId)) {
      const qty = Number(a.quantity);
      const ids = shelf.slice(next, next + qty);
      next += qty;
      const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(picker.token)).send({
        pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
        reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: qty,
        lasyncro_unit_ids: ids, pick_claim_generation: gen,
      });
      expect({ status: pick.status, body: pick.body }).toMatchObject({ status: 201 });
      byOrder.get(orderId)!.push(...ids);
      lineOf.set(orderId, a.lasyncro_line_item_id);
    }
  }
  expect(next).toBe(3);
  if (opts.pickComplete !== false) expect((await complete(picker.token, batchId, gen)).status).toBe(200);
  const lso = await withTenant(shopId, (trx) => trx('orders').where({ shop_id: shopId })
    .whereIn('lasyncro_order_id', [o1, o2]).select('lasyncro_order_id', 'wms_barcode'));
  const lsoOf = (id: string) => lso.find((r: any) => r.lasyncro_order_id === id)?.wms_barcode as string;
  const threshold = await withTenant(shopId, (trx) => resolvePickRecoveryThresholdMinutes(trx, shopId, batchId));
  const b = await batchRow(shopId, batchId);
  expect({ status: b.status, packed_by: b.packed_by })
    .toEqual({ status: opts.pickComplete === false ? 'picking' : 'pick_complete', packed_by: null });
  const order = (id: string): PackOrder => ({
    orderId: id, units: byOrder.get(id)!, lso: lsoOf(id), lineItemId: lineOf.get(id)!, variantId: v.lasyncro_variant_id,
  });
  return {
    fx, shopId, batchId, periodId, threshold, A: fx.A, B: fx.B, C: fx.C, picker, pickGeneration: gen,
    o1: order(o1), o2: order(o2),
  };
}

/** One batch of one product-only (generic) order, Picked at the root and Pick-completed. */
async function genericBatch() {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  const periodId = await setCommercial(shopId, 10);
  const v = fx.variants[0];
  const orderId = await seedOrder(shopId, v, 2);
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: [orderId], exclusive: true });
  expect({ status: rel.status, body: rel.body }).toMatchObject({ status: 201 });
  const batchId = rel.body.pick_batch_id as string;
  const [a] = await withTenant(shopId, (trx) => trx('pick_reservation_allocations')
    .where({ shop_id: shopId, pick_batch_id: batchId }).select('*'));
  expect(a.location_code).toBe(rootOf(fx));
  const gen = (await claim(fx.C.token, batchId)).body.pick_claim_generation;
  const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(fx.C.token)).send({
    pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
    reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: Number(a.quantity),
    pick_claim_generation: gen,
  });
  expect({ status: pick.status, body: pick.body }).toMatchObject({ status: 201 });
  expect((await complete(fx.C.token, batchId, gen)).status).toBe(200);
  const row = await withTenant(shopId, (trx) =>
    trx('variants').where({ shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id }).first('barcode'));
  expect(row?.barcode).toBeTruthy();
  return { fx, shopId, periodId, batchId, orderId, lineItemId: a.lasyncro_line_item_id as string, barcode: row.barcode as string };
}

// ── routes ──────────────────────────────────────────────────────────────────

const orderPath = (batchId: string, orderId: string) => `/api/v1/wms/batch/${batchId}/pack/orders/${orderId}`;
const open = (token: string, batchId: string, orderId: string) =>
  request(app).post(`${orderPath(batchId, orderId)}/open`).set(bearer(token)).send({});
const takeover = (token: string, batchId: string, orderId: string, expectedSessionId: string | undefined, reason?: string) =>
  request(app).post(`${orderPath(batchId, orderId)}/takeover`).set(bearer(token))
    .send({ expected_session_id: expectedSessionId, ...(reason !== undefined ? { reason } : {}) });
const custodyAck = (token: string, batchId: string, orderId: string, sessionId: string | undefined) =>
  request(app).post(`${orderPath(batchId, orderId)}/custody-ack`).set(bearer(token)).send({ pack_session_id: sessionId });
const releaseSession = (token: string, batchId: string, orderId: string, sessionId: string | undefined) =>
  request(app).post(`${orderPath(batchId, orderId)}/release`).set(bearer(token)).send({ pack_session_id: sessionId });
const authorize = (token: string, batchId: string, orderId: string, operatorId: number | null,
  expectedSessionId: string | undefined, reason = 'Packer moved to receiving') =>
  request(app).patch(`${orderPath(batchId, orderId)}/takeover-authorization`).set(bearer(token))
    .send({ authorized_operator_id: operatorId, expected_session_id: expectedSessionId, reason });
const queue = (token: string) => request(app).get('/api/v1/wms/pack/queue').set(bearer(token));

const lsu = (token: string, unit: string, orderId: string, sessionId?: string) =>
  request(app).post('/api/v1/wms/pack/free-scan').set(bearer(token)).send({
    scanned_value: unit, expected_lasyncro_order_id: orderId,
    ...(sessionId !== undefined ? { pack_session_id: sessionId } : {}),
  });
const lso = (token: string, value: string, sessionId?: string) =>
  request(app).post('/api/v1/wms/pack/free-scan').set(bearer(token)).send({
    scanned_value: value, ...(sessionId !== undefined ? { pack_session_id: sessionId } : {}),
  });
const productScan = (token: string, batchId: string, orderId: string, barcode: string, quantity: number,
  sessionId?: string, clientEventId: string = crypto.randomUUID()) =>
  request(app).post('/api/v1/wms/pack/scan').set(bearer(token)).send({
    pick_batch_id: batchId, lasyncro_order_id: orderId, quantity_confirmed: quantity, scanned_value: barcode,
    client_event_id: clientEventId, ...(sessionId !== undefined ? { pack_session_id: sessionId } : {}),
  });
const packException = (token: string, p: PackFx, o: PackOrder, sessionId?: string) =>
  request(app).post(`/api/v1/wms/batch/${p.batchId}/exception`).set(bearer(token)).send({
    lasyncro_line_item_id: o.lineItemId, lasyncro_variant_id: o.variantId, exception_type: 'product_defect',
    stage: 'pack', quantity_required: 1, quantity_found: 0, device_event_id: crypto.randomUUID(),
    ...(sessionId !== undefined ? { pack_session_id: sessionId } : {}),
  });
const decisionRequest = (token: string, p: PackFx, o: PackOrder, sessionId?: string) =>
  request(app).post('/api/v1/wms/pack/decision-request').set(bearer(token)).send({
    pick_batch_id: p.batchId, lasyncro_order_id: o.orderId, lasyncro_line_item_id: o.lineItemId,
    exception_type: 'item_missing', question: 'ship_partial',
    ...(sessionId !== undefined ? { pack_session_id: sessionId } : {}),
  });

const r = (res: request.Response | string) =>
  typeof res === 'string' ? res : { status: res.status, error: res.body?.error };
const sid = (res: request.Response): string | undefined => res.body?.pack_session?.id;
const sess = (res: request.Response) => {
  const s = res.body?.pack_session;
  return s ? { generation: s.generation, operator_id: s.operator_id, custody_ack_required: s.custody_ack_required } : null;
};
/** The owner-ratified "held by another operator" answer (B2-S2 + UX distinction). */
const held = (res: request.Response) => ({
  status: res.status, error: res.body?.error, message: res.body?.message,
  takeover_eligible: res.body?.takeover_eligible,
});

// ── state helpers ───────────────────────────────────────────────────────────

const isAbsent = (e: any) => e?.code === '42P01';

/** All session generations of an order (or every order), oldest first; TABLE_ABSENT before migration 0235. */
async function sessions(p: { shopId: number }, orderId?: string) {
  try {
    return await withTenant(p.shopId, (trx) => trx('pack_order_sessions').where({ shop_id: p.shopId })
      .modify((q) => { if (orderId) q.where({ lasyncro_order_id: orderId }); })
      .orderBy([{ column: 'lasyncro_order_id' }, { column: 'generation' }])
      .select('lasyncro_order_id', 'generation', 'operator_id', 'status', 'origin', 'custody_ack_required', 'end_reason'));
  } catch (e) {
    if (isAbsent(e)) return TABLE_ABSENT;
    throw e;
  }
}
const sessionView = async (p: { shopId: number }, orderId: string) => {
  const rows = await sessions(p, orderId);
  return typeof rows === 'string' ? rows : rows.map((s: any) => ({
    generation: s.generation, operator_id: s.operator_id, status: s.status, origin: s.origin,
  }));
};

/**
 * Moves the ACTIVE session's server-recorded activity into the past. Returns rows updated.
 * C2 (SF-PACK-B2-1-ORDER-SESSION-IMPL-B-CORRECTION-001): last_activity_at only. started_at is
 * immutable session identity under migration 0235 (no sf_app UPDATE grant, guard trigger);
 * recent activity is proven through a real accepted session operation instead (S08).
 */
async function ageSession(p: { shopId: number }, orderId: string, cols: { activityMinutes: number }) {
  try {
    return await withTenant(p.shopId, (trx) => trx('pack_order_sessions')
      .where({ shop_id: p.shopId, lasyncro_order_id: orderId, status: 'active' })
      .update({
        last_activity_at: trx.raw(`now() - (? * interval '1 minute')`, [cols.activityMinutes]),
      }));
  } catch (e) {
    if (isAbsent(e)) return TABLE_ABSENT;
    throw e;
  }
}

/** Session audit rows for one order, by action type (operator ids, oldest first). */
const auditOps = async (p: { shopId: number }, actionType: string, orderId: string) =>
  (await withTenant(p.shopId, (trx) => trx('operator_audit_log')
    .where({ shop_id: p.shopId, action_type: actionType })
    .whereRaw(`metadata->>'lasyncro_order_id' = ?`, [orderId])
    .orderBy('id').select('operator_id'))).map((row: any) => row.operator_id);

const owsOf = async (p: { shopId: number }, orderId: string) => (await withTenant(p.shopId, (trx) =>
  trx('order_warehouse_status').where({ lasyncro_order_id: orderId }).first('status')))?.status;

/** Every Pack, order, custody, inventory, exception and commercial effect a session action must never touch. */
async function packEvidence(p: PackFx) {
  const orderIds = [p.o1.orderId, p.o2.orderId];
  return withTenant(p.shopId, async (trx) => ({
    packScans: await trx('pack_scan_log').where({ shop_id: p.shopId, pick_batch_id: p.batchId })
      .orderBy('scan_id').select('*'),
    packScanAudit: await trx('operator_audit_log')
      .where({ shop_id: p.shopId, entity_id: p.batchId, action_type: 'pack_scan' }).orderBy('id').select('id'),
    ows: await trx('order_warehouse_status').whereIn('lasyncro_order_id', orderIds).orderBy('lasyncro_order_id')
      .select('lasyncro_order_id', 'status', 'packed_at', 'shipped_at'),
    lineStatus: await trx('order_line_item_warehouse_status').whereIn('lasyncro_order_id', orderIds)
      .orderBy('lasyncro_line_item_id').select('lasyncro_line_item_id', 'status'),
    fulfillment: await trx('order_fulfillment_status').whereIn('lasyncro_order_id', orderIds)
      .orderBy('lasyncro_order_id').select('lasyncro_order_id', 'status'),
    units: await trx('inventory_units').where({ shop_id: p.shopId }).orderBy('id')
      .select('lasyncro_unit_id', 'status', 'current_location_code'),
    movements: await trx('inventory_movements').where({ shop_id: p.shopId })
      .orderBy('lasyncro_inventory_movement_id').select('lasyncro_inventory_movement_id'),
    lineage: await trx('pick_scan_unit_lineage').where({ shop_id: p.shopId }).count<{ count: string }[]>('* as count'),
    settlement: await trx('pick_scan_unit_settlement').where({ shop_id: p.shopId }).count<{ count: string }[]>('* as count'),
    exceptions: await trx('pick_exceptions').where({ shop_id: p.shopId, pick_batch_id: p.batchId })
      .orderBy('pick_exception_id').select('pick_exception_id'),
    decisions: await trx('pack_decision_requests').where({ shop_id: p.shopId }).orderBy('created_at').select('*'),
    batch: await trx('pick_batches').where({ shop_id: p.shopId, pick_batch_id: p.batchId })
      .first('status', 'units_packed', 'pack_completed_at'),
    usage: await trx('shop_usage_metrics').where({ shop_id: p.shopId }).orderBy('id').select('id', 'shipped_orders'),
    billingEvents: await trx('domain_events').where({ shop_id: p.shopId }).where('event_type', 'like', 'billing/%')
      .orderBy('id').select('id'),
  }));
}

async function ensureProblemBin(shopId: number) {
  await withTenant(shopId, async (trx) => {
    const settings = await trx('shop_wms_settings').where({ shop_id: shopId }).first('problem_bin_location');
    if (settings?.problem_bin_location) return;
    const warehouse = await trx('warehouses').where({ shop_id: shopId, is_default: true })
      .first('warehouse_id', 'root_location_code');
    const prob = `B2S-PROB-${shopId}`;
    await trx('warehouse_locations').insert({
      shop_id: shopId, warehouse_id: warehouse.warehouse_id, location_code: prob, type: 'bin',
      parent_location_code: warehouse.root_location_code, active: true, zone_type: 'problem',
    });
    expect(await trx('shop_wms_settings').where({ shop_id: shopId })
      .update({ problem_bin_location: prob, updated_at: trx.fn.now() })).toBe(1);
  });
}

/** Canonical cancellation (orders.cancelled.ts): commercial status + physical unwind, one transaction. */
const cancelCanonically = (shopId: number, orderId: string) => withTenant(shopId, async (trx) => {
  await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
  await trx('order_fulfillment_status').where({ lasyncro_order_id: orderId })
    .update({ status: 'cancelled', status_updated_at: new Date() });
  await unwindCancelledOrder(trx, shopId, orderId);
});

/** A starts o1 and verifies its first LSU (partial evidence). Returns A's session id. */
async function aStartsO1(p: PackFx) {
  const started = await open(p.A.token, p.batchId, p.o1.orderId);
  const token = sid(started);
  const first = await lsu(p.A.token, p.o1.units[0], p.o1.orderId, token);
  return {
    token,
    observed: {
      start: { status: started.status, session: sess(started) },
      firstScan: { status: first.status, type: first.body?.type, complete: first.body?.order_complete },
    },
  };
}
const A_STARTED_O1 = {
  start: { status: 200, session: { generation: 1, operator_id: expect.any(Number), custody_ack_required: false } },
  firstScan: { status: 200, type: 'unit_resolved', complete: false },
};

// ── contract ────────────────────────────────────────────────────────────────

describe('SF-PACK-B2-1-ORDER-SESSION — order-scoped Pack sessions (r5)', () => {
  it('S01 — starting an order opens an exclusive session for THAT order only; nothing else moves', async () => {
    const p = await labelledBatch();
    const before = await packEvidence(p);
    const res = await open(p.A.token, p.batchId, p.o1.orderId);
    const after = await packEvidence(p);
    expect({
      res: { status: res.status, session: sess(res) },
      o1: await owsOf(p, p.o1.orderId), o2: await owsOf(p, p.o2.orderId),
      batchStatus: after.batch.status,
      sessions: await sessionView(p, p.o1.orderId), o2Sessions: await sessionView(p, p.o2.orderId),
      evidenceUnchanged: { scans: after.packScans, units: after.units, usage: after.usage, movements: after.movements },
      audit: await auditOps(p, 'pack_session_start', p.o1.orderId),
    }).toEqual({
      res: { status: 200, session: { generation: 1, operator_id: p.A.userId, custody_ack_required: false } },
      o1: 'packing', o2: 'picked',
      batchStatus: 'packing',
      sessions: [{ generation: 1, operator_id: p.A.userId, status: 'active', origin: 'start' }], o2Sessions: [],
      evidenceUnchanged: { scans: before.packScans, units: before.units, usage: before.usage, movements: before.movements },
      audit: [p.A.userId],
    });
  });

  it('S01b (OD-3) — an LSU scan without a session starts one only for a FREE order; never on a held order', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p);
    const before = await packEvidence(p);
    const onHeld = await lsu(p.C.token, p.o1.units[1], p.o1.orderId); // no session, o1 held by A
    const afterHeld = await packEvidence(p);
    const onFree = await lsu(p.C.token, p.o2.units[0], p.o2.orderId); // no session, o2 free
    expect({
      a: a.observed, onHeld: held(onHeld), heldWroteNothing: afterHeld,
      onFree: { status: onFree.status, type: onFree.body?.type, session: sess(onFree), packed: onFree.body?.order_packed },
      o1Sessions: await sessionView(p, p.o1.orderId), o2Sessions: await sessionView(p, p.o2.orderId),
    }).toEqual({
      a: A_STARTED_O1,
      onHeld: { status: 409, error: 'PACK_SESSION_HELD_BY_OTHER', message: HELD_MESSAGE, takeover_eligible: false },
      heldWroteNothing: before,
      onFree: { status: 200, type: 'unit_resolved', session: { generation: 1, operator_id: p.C.userId, custody_ack_required: false }, packed: true },
      o1Sessions: [{ generation: 1, operator_id: p.A.userId, status: 'active', origin: 'start' }],
      o2Sessions: [{ generation: 1, operator_id: p.C.userId, status: 'closed', origin: 'start' }],
    });
  });

  it('S02 — two operators pack two orders of ONE batch concurrently; each closes and meters exactly once', async () => {
    const p = await labelledBatch();
    const usageBefore = await readUsage(p.shopId, p.periodId);
    const a = await open(p.A.token, p.batchId, p.o1.orderId);
    const b = await open(p.B.token, p.batchId, p.o2.orderId);
    const { overlap, results } = await overlapped(p.shopId, 'pick_batches', { shop_id: p.shopId, pick_batch_id: p.batchId }, 2,
      () => [send(lsu(p.A.token, p.o1.units[0], p.o1.orderId, sid(a))), send(lsu(p.B.token, p.o2.units[0], p.o2.orderId, sid(b)))]);
    const finish = await lsu(p.A.token, p.o1.units[1], p.o1.orderId, sid(a));
    expect({
      starts: [a.status, b.status], overlap, scans: results.map(r),
      finish: { status: finish.status, packed: finish.body?.order_packed, batchComplete: finish.body?.batch_complete },
      o1: await owsOf(p, p.o1.orderId), o2: await owsOf(p, p.o2.orderId),
      batch: (await batchRow(p.shopId, p.batchId)).status,
      usageDelta: (await readUsage(p.shopId, p.periodId)) - usageBefore,
      sessions: [await sessionView(p, p.o1.orderId), await sessionView(p, p.o2.orderId)],
    }).toEqual({
      starts: [200, 200], overlap: 'established', scans: [{ status: 200, error: undefined }, { status: 200, error: undefined }],
      finish: { status: 200, packed: true, batchComplete: true },
      o1: 'packed', o2: 'packed', batch: 'pack_complete', usageDelta: 2,
      sessions: [
        [{ generation: 1, operator_id: p.A.userId, status: 'closed', origin: 'start' }],
        [{ generation: 1, operator_id: p.B.userId, status: 'closed', origin: 'start' }],
      ],
    });
  });

  it('S03 — another operator starting a held order is told it is being packed (never "already packed"); zero writes', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p);
    const before = await packEvidence(p);
    const res = await open(p.B.token, p.batchId, p.o1.orderId);
    expect({ a: a.observed, res: held(res), evidence: await packEvidence(p), sessions: await sessionView(p, p.o1.orderId) })
      .toEqual({
        a: A_STARTED_O1,
        res: { status: 409, error: 'PACK_SESSION_HELD_BY_OTHER', message: HELD_MESSAGE, takeover_eligible: false },
        evidence: before,
        sessions: [{ generation: 1, operator_id: p.A.userId, status: 'active', origin: 'start' }],
      });
  });

  it('S04 — the holder resumes (refresh / second tab) the SAME session with saved progress; no rotation, no write', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p);
    const before = await packEvidence(p);
    const resume = await open(p.A.token, p.batchId, p.o1.orderId);
    const line = (resume.body?.line_items ?? []).find((l: any) => l.lasyncro_line_item_id === p.o1.lineItemId);
    expect({
      a: a.observed, sameSession: sid(resume) !== undefined && sid(resume) === a.token,
      resume: { status: resume.status, session: sess(resume), packed: line?.packed_quantity, outstanding: line?.lsu_outstanding_quantity },
      evidence: await packEvidence(p), sessions: await sessionView(p, p.o1.orderId),
      startAudits: await auditOps(p, 'pack_session_start', p.o1.orderId),
    }).toEqual({
      a: A_STARTED_O1, sameSession: true,
      resume: { status: 200, session: { generation: 1, operator_id: p.A.userId, custody_ack_required: false }, packed: 1, outstanding: 1 },
      evidence: before,
      sessions: [{ generation: 1, operator_id: p.A.userId, status: 'active', origin: 'start' }],
      startAudits: [p.A.userId],
    });
  });

  it('S05 — two operators racing to start one order produce exactly one active session (real overlap)', async () => {
    const p = await labelledBatch();
    const { overlap, results } = await overlapped(p.shopId, 'pick_batches', { shop_id: p.shopId, pick_batch_id: p.batchId }, 2,
      () => [send(open(p.A.token, p.batchId, p.o1.orderId)), send(open(p.B.token, p.batchId, p.o1.orderId))]);
    const [ra, rb] = results as request.Response[];
    const winner = ra?.status === 200 ? p.A.userId : rb?.status === 200 ? p.B.userId : null;
    const loser = ra?.status === 200 ? rb : ra;
    expect({
      overlap, statuses: [ra?.status, rb?.status].sort(), loser: loser && typeof loser !== 'string' ? held(loser) : loser,
      sessions: await sessionView(p, p.o1.orderId),
    }).toEqual({
      overlap: 'established', statuses: [200, 409],
      loser: { status: 409, error: 'PACK_SESSION_HELD_BY_OTHER', message: HELD_MESSAGE, takeover_eligible: false },
      sessions: [{ generation: 1, operator_id: winner, status: 'active', origin: 'start' }],
    });
  });

  it('S06 — the session fence: tokenless, forged, foreign-operator and cross-order writes are refused with zero writes', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p);
    const forged = crypto.randomUUID();
    const before = await packEvidence(p);
    const attempts = {
      lsu: {
        tokenless: r(await lsu(p.A.token, p.o1.units[1], p.o1.orderId)),
        forged: r(await lsu(p.A.token, p.o1.units[1], p.o1.orderId, forged)),
        foreignOperator: r(await lsu(p.C.token, p.o1.units[1], p.o1.orderId, a.token)),
        crossOrder: r(await lsu(p.A.token, p.o2.units[0], p.o2.orderId, a.token)),
      },
      lso: {
        tokenless: r(await lso(p.A.token, p.o1.lso)),
        forged: r(await lso(p.A.token, p.o1.lso, forged)),
        foreignOperator: r(await lso(p.C.token, p.o1.lso, a.token)),
      },
      generic: {
        tokenless: r(await productScan(p.A.token, p.batchId, p.o1.orderId, 'ANY-PRODUCT', 1)),
        forged: r(await productScan(p.A.token, p.batchId, p.o1.orderId, 'ANY-PRODUCT', 1, forged)),
        foreignOperator: r(await productScan(p.C.token, p.batchId, p.o1.orderId, 'ANY-PRODUCT', 1, a.token)),
      },
      packException: {
        tokenless: r(await packException(p.A.token, p, p.o1)),
        forged: r(await packException(p.A.token, p, p.o1, forged)),
        foreignOperator: r(await packException(p.C.token, p, p.o1, a.token)),
      },
      decisionRequest: {
        tokenless: r(await decisionRequest(p.A.token, p, p.o1)),
        forged: r(await decisionRequest(p.A.token, p, p.o1, forged)),
        foreignOperator: r(await decisionRequest(p.C.token, p, p.o1, a.token)),
      },
    };
    const REQ = { status: 409, error: 'PACK_SESSION_REQUIRED' };
    const SUP = { status: 409, error: 'PACK_SESSION_SUPERSEDED' };
    expect({ a: a.observed, attempts, evidence: await packEvidence(p), sessions: await sessionView(p, p.o1.orderId) }).toEqual({
      a: A_STARTED_O1,
      attempts: {
        lsu: { tokenless: REQ, forged: SUP, foreignOperator: SUP, crossOrder: { status: 409, error: 'pack_context_mismatch' } },
        lso: { tokenless: REQ, forged: SUP, foreignOperator: SUP },
        generic: { tokenless: REQ, forged: SUP, foreignOperator: SUP },
        packException: { tokenless: REQ, forged: SUP, foreignOperator: SUP },
        decisionRequest: { tokenless: REQ, forged: SUP, foreignOperator: SUP },
      },
      evidence: before,
      sessions: [{ generation: 1, operator_id: p.A.userId, status: 'active', origin: 'start' }],
    });
  });

  it('S06g — generic channel: the holder\'s product scan with the session verifies and closes once; stale/tokenless refused', async () => {
    const g = await genericBatch();
    const usageBefore = await readUsage(g.shopId, g.periodId);
    const started = await open(g.fx.A.token, g.batchId, g.orderId);
    const token = sid(started);
    const tokenless = r(await productScan(g.fx.A.token, g.batchId, g.orderId, g.barcode, 1));
    const peer = r(await productScan(g.fx.B.token, g.batchId, g.orderId, g.barcode, 1, token));
    const scansAfterRefusals = await withTenant(g.shopId, (trx) =>
      trx('pack_scan_log').where({ shop_id: g.shopId, pick_batch_id: g.batchId }).count<{ count: string }[]>('* as count'));
    const event = crypto.randomUUID();
    const first = await productScan(g.fx.A.token, g.batchId, g.orderId, g.barcode, 1, token, event);
    const replay = r(await productScan(g.fx.A.token, g.batchId, g.orderId, g.barcode, 1, token, event));
    const last = await productScan(g.fx.A.token, g.batchId, g.orderId, g.barcode, 1, token);
    expect({
      start: { status: started.status, session: sess(started) }, tokenless, peer,
      scansAfterRefusals: Number(scansAfterRefusals[0].count),
      first: first.status, replay, last: { status: last.status, packed: last.body?.order_packed },
      ows: await owsOf(g, g.orderId), usageDelta: (await readUsage(g.shopId, g.periodId)) - usageBefore,
      sessions: await sessionView(g, g.orderId),
    }).toEqual({
      start: { status: 200, session: { generation: 1, operator_id: g.fx.A.userId, custody_ack_required: false } },
      tokenless: { status: 409, error: 'PACK_SESSION_REQUIRED' },
      peer: { status: 409, error: 'PACK_SESSION_SUPERSEDED' },
      scansAfterRefusals: 0,
      first: 201, replay: { status: 409, error: 'PACK_SCAN_ALREADY_RECORDED' },
      last: { status: 201, packed: true },
      ows: 'packed', usageDelta: 1,
      sessions: [{ generation: 1, operator_id: g.fx.A.userId, status: 'closed', origin: 'start' }],
    });
  });

  it('S07 — expiry permits takeover but transfers nothing: the holder may continue and an accepted write refreshes activity', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p);
    const aged = await ageSession(p, p.o1.orderId, { activityMinutes: p.threshold + 5 });
    const peer = await open(p.B.token, p.batchId, p.o1.orderId);
    const peerBody = { ...held(peer), idle_ok: (peer.body?.idle_minutes ?? -1) >= p.threshold, threshold: peer.body?.threshold_minutes };
    const sessionsAfterPeer = await sessionView(p, p.o1.orderId);
    const holderContinues = await lsu(p.A.token, p.o1.units[1], p.o1.orderId, a.token);
    expect({
      a: a.observed, aged, peer: peerBody, sessionsAfterPeer,
      holderContinues: { status: holderContinues.status, packed: holderContinues.body?.order_packed },
      sessions: await sessionView(p, p.o1.orderId),
    }).toEqual({
      a: A_STARTED_O1, aged: 1,
      peer: { status: 409, error: 'PACK_SESSION_HELD_BY_OTHER', message: HELD_MESSAGE, takeover_eligible: true, idle_ok: true, threshold: p.threshold },
      sessionsAfterPeer: [{ generation: 1, operator_id: p.A.userId, status: 'active', origin: 'start' }],
      holderContinues: { status: 200, packed: true },
      sessions: [{ generation: 1, operator_id: p.A.userId, status: 'closed', origin: 'start' }],
    });
  });

  it('S08 — takeover before the threshold is refused; idle is measured from server-recorded session activity', async () => {
    const p = await labelledBatch();
    // C2: A starts o1 but does not scan yet, so the first LSU scan can serve as the real
    // accepted session operation that refreshes server-recorded activity.
    const started = await open(p.A.token, p.batchId, p.o1.orderId);
    const token = sid(started);
    const before = await packEvidence(p);
    const agedEarly = await ageSession(p, p.o1.orderId, { activityMinutes: p.threshold - 1 });
    const early = r(await takeover(p.B.token, p.batchId, p.o1.orderId, token));
    const earlyWroteNothing = await packEvidence(p);
    // Idle far beyond the threshold, then the holder's accepted LSU scan refreshes activity.
    const agedRecent = await ageSession(p, p.o1.orderId, { activityMinutes: p.threshold + 60 });
    const first = await lsu(p.A.token, p.o1.units[0], p.o1.orderId, token);
    const beforeRecent = await packEvidence(p);
    const recentActivity = r(await takeover(p.B.token, p.batchId, p.o1.orderId, token));
    const afterRefusals = { evidence: await packEvidence(p), sessions: await sessionView(p, p.o1.orderId) };
    const agedLimit = await ageSession(p, p.o1.orderId, { activityMinutes: p.threshold });
    const atLimit = r(await takeover(p.B.token, p.batchId, p.o1.orderId, token));
    const observed = {
      start: { status: started.status, session: sess(started) },
      firstScan: { status: first.status, type: first.body?.type, complete: first.body?.order_complete },
    };
    expect({ a: observed, aged: [agedEarly, agedRecent, agedLimit], early, earlyWroteNothing, recentActivity, afterRefusals, atLimit }).toEqual({
      a: A_STARTED_O1, aged: [1, 1, 1],
      early: { status: 409, error: 'PACK_SESSION_NOT_IDLE' },
      earlyWroteNothing: before,
      recentActivity: { status: 409, error: 'PACK_SESSION_NOT_IDLE' },
      afterRefusals: { evidence: beforeRecent, sessions: [{ generation: 1, operator_id: p.A.userId, status: 'active', origin: 'start' }] },
      atLimit: { status: 200, error: undefined },
    });
  });

  it('S09 — takeover after idle: new generation, old fenced, custody confirmed before writes; nothing is reset', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p);
    const aged = await ageSession(p, p.o1.orderId, { activityMinutes: p.threshold + 1 });
    const before = await packEvidence(p);
    const t = await takeover(p.B.token, p.batchId, p.o1.orderId, a.token);
    const atTakeover = { evidence: await packEvidence(p), sessions: await sessionView(p, p.o1.orderId) };
    const oldHolder = r(await lsu(p.A.token, p.o1.units[1], p.o1.orderId, a.token));
    const beforeAck = r(await lsu(p.B.token, p.o1.units[1], p.o1.orderId, sid(t)));
    const afterBlocked = await packEvidence(p);
    const ack = r(await custodyAck(p.B.token, p.batchId, p.o1.orderId, sid(t)));
    expect({
      a: a.observed, aged, takeover: { status: t.status, session: sess(t), fresh: sid(t) !== undefined && sid(t) !== a.token },
      atTakeover, oldHolder, beforeAck, blockedWroteNothing: afterBlocked, ack,
      audits: {
        takeover: await auditOps(p, 'pack_session_takeover', p.o1.orderId),
        ack: await auditOps(p, 'pack_custody_ack', p.o1.orderId),
      },
    }).toEqual({
      a: A_STARTED_O1, aged: 1,
      takeover: { status: 200, session: { generation: 2, operator_id: p.B.userId, custody_ack_required: true }, fresh: true },
      atTakeover: {
        evidence: before,
        sessions: [
          { generation: 1, operator_id: p.A.userId, status: 'superseded', origin: 'start' },
          { generation: 2, operator_id: p.B.userId, status: 'active', origin: 'takeover' },
        ],
      },
      oldHolder: { status: 409, error: 'PACK_SESSION_SUPERSEDED' },
      beforeAck: { status: 409, error: 'PACK_CUSTODY_ACK_REQUIRED' },
      blockedWroteNothing: before,
      ack: { status: 200, error: undefined },
      audits: { takeover: [p.B.userId], ack: [p.B.userId] },
    });
  });

  it('S10 — A → B → A: every earlier generation stays fenced, including the original holder\'s first tab', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p);
    await ageSession(p, p.o1.orderId, { activityMinutes: p.threshold + 1 });
    const tb = await takeover(p.B.token, p.batchId, p.o1.orderId, a.token);
    await custodyAck(p.B.token, p.batchId, p.o1.orderId, sid(tb));
    await ageSession(p, p.o1.orderId, { activityMinutes: p.threshold + 1 });
    const ta = await takeover(p.A.token, p.batchId, p.o1.orderId, sid(tb));
    await custodyAck(p.A.token, p.batchId, p.o1.orderId, sid(ta));
    const before = await packEvidence(p);
    const gen1Tab = r(await lsu(p.A.token, p.o1.units[1], p.o1.orderId, a.token));
    const gen2Tab = r(await lsu(p.B.token, p.o1.units[1], p.o1.orderId, sid(tb)));
    const blocked = await packEvidence(p);
    const gen3 = await lsu(p.A.token, p.o1.units[1], p.o1.orderId, sid(ta));
    expect({
      a: a.observed, generations: [sess(tb)?.generation, sess(ta)?.generation], gen1Tab, gen2Tab, blockedWroteNothing: blocked,
      gen3: { status: gen3.status, packed: gen3.body?.order_packed }, sessions: await sessionView(p, p.o1.orderId),
    }).toEqual({
      a: A_STARTED_O1, generations: [2, 3],
      gen1Tab: { status: 409, error: 'PACK_SESSION_SUPERSEDED' },
      gen2Tab: { status: 409, error: 'PACK_SESSION_SUPERSEDED' },
      blockedWroteNothing: before,
      gen3: { status: 200, packed: true },
      sessions: [
        { generation: 1, operator_id: p.A.userId, status: 'superseded', origin: 'start' },
        { generation: 2, operator_id: p.B.userId, status: 'superseded', origin: 'takeover' },
        { generation: 3, operator_id: p.A.userId, status: 'closed', origin: 'takeover' },
      ],
    });
  });

  it('S11 — the holder\'s final scan racing a takeover has exactly one outcome; metering happens at most once (real overlap)', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p);
    const aged = await ageSession(p, p.o1.orderId, { activityMinutes: p.threshold + 1 });
    const usageBefore = await readUsage(p.shopId, p.periodId);
    const { overlap, results } = await overlapped(p.shopId, 'pick_batches', { shop_id: p.shopId, pick_batch_id: p.batchId }, 2,
      () => [send(lsu(p.A.token, p.o1.units[1], p.o1.orderId, a.token)), send(takeover(p.B.token, p.batchId, p.o1.orderId, a.token))]);
    const [scanRes, takeoverRes] = results.map(r);
    const o1 = await owsOf(p, p.o1.orderId);
    const usageDelta = (await readUsage(p.shopId, p.periodId)) - usageBefore;
    const scanWon = { scan: { status: 200, error: undefined }, takeover: { status: 409, error: 'PACK_ORDER_ALREADY_PACKED' }, o1: 'packed', usageDelta: 1 };
    const takeoverWon = { scan: { status: 409, error: 'PACK_SESSION_SUPERSEDED' }, takeover: { status: 200, error: undefined }, o1: 'packing', usageDelta: 0 };
    const outcome = { scan: scanRes, takeover: takeoverRes, o1, usageDelta };
    expect({ a: a.observed, aged, overlap, exactlyOneOutcome: [scanWon, takeoverWon].some((w) => JSON.stringify(w) === JSON.stringify(outcome)), outcome })
      .toEqual({ a: A_STARTED_O1, aged: 1, overlap: 'established', exactlyOneOutcome: true, outcome: expect.anything() });
  });

  it('S12 (OD-2) — owner authorizes a NAMED operator to take over early; others stay refused; custody still required', async () => {
    const p = await labelledBatch();
    const D = await createMember(p.shopId, 'op-d');
    const a = await aStartsO1(p); // fresh: not idle
    const before = await packEvidence(p);
    const auth = r(await authorize(p.fx.shop.ownerToken, p.batchId, p.o1.orderId, p.C.userId, a.token));
    const other = r(await takeover(D.token, p.batchId, p.o1.orderId, a.token));
    const named = await takeover(p.C.token, p.batchId, p.o1.orderId, a.token);
    expect({
      a: a.observed, auth, other, named: { status: named.status, session: sess(named) },
      evidence: await packEvidence(p), sessions: await sessionView(p, p.o1.orderId),
      audit: await auditOps(p, 'pack_takeover_authorized', p.o1.orderId),
    }).toEqual({
      a: A_STARTED_O1, auth: { status: 200, error: undefined },
      other: { status: 409, error: 'PACK_SESSION_NOT_IDLE' },
      named: { status: 200, session: { generation: 2, operator_id: p.C.userId, custody_ack_required: true } },
      evidence: before,
      sessions: [
        { generation: 1, operator_id: p.A.userId, status: 'superseded', origin: 'start' },
        { generation: 2, operator_id: p.C.userId, status: 'active', origin: 'takeover' },
      ],
      audit: [p.fx.shop.ownerId],
    });
  });

  it('S12b (OD-4 r6) — authorize → takeover only: a direct early admin takeover is refused; self-authorization then takeover succeeds; stale refused; custody required', async () => {
    const p = await labelledBatch();
    const admin = await createMember(p.shopId, 'admin', 'admin');
    const a = await aStartsO1(p); // fresh: not idle
    const before = await packEvidence(p);
    // No direct supervisor takeover before expiry, with or without a reason.
    const directNoReason = r(await takeover(admin.token, p.batchId, p.o1.orderId, a.token));
    const directWithReason = r(await takeover(admin.token, p.batchId, p.o1.orderId, a.token, 'Packer left the station'));
    const afterDirect = { evidence: await packEvidence(p), sessions: await sessionView(p, p.o1.orderId) };
    // The separate authorization operation, naming the admin themselves; it transfers nothing.
    const selfAuth = r(await authorize(admin.token, p.batchId, p.o1.orderId, admin.userId, a.token));
    const afterAuth = { sessions: await sessionView(p, p.o1.orderId), takeoverAudit: await auditOps(p, 'pack_session_takeover', p.o1.orderId) };
    // The authorized admin then initiates the takeover.
    const t = await takeover(admin.token, p.batchId, p.o1.orderId, a.token);
    const atTakeover = { evidence: await packEvidence(p), sessions: await sessionView(p, p.o1.orderId) };
    // Stale generation: the previous holder's token and a re-authorization against it are refused.
    const staleHolder = r(await lsu(p.A.token, p.o1.units[1], p.o1.orderId, a.token));
    const staleAuthorize = r(await authorize(p.fx.shop.ownerToken, p.batchId, p.o1.orderId, p.C.userId, a.token));
    // Custody acknowledgement remains mandatory before any write by the new holder.
    const beforeAck = r(await lsu(admin.token, p.o1.units[1], p.o1.orderId, sid(t)));
    const blockedWroteNothing = await packEvidence(p);
    const ack = r(await custodyAck(admin.token, p.batchId, p.o1.orderId, sid(t)));
    expect({
      a: a.observed, directNoReason, directWithReason, afterDirect, selfAuth, afterAuth,
      takeover: { status: t.status, session: sess(t), fresh: sid(t) !== undefined && sid(t) !== a.token },
      atTakeover, staleHolder, staleAuthorize, beforeAck, blockedWroteNothing, ack,
      audits: {
        authorized: await auditOps(p, 'pack_takeover_authorized', p.o1.orderId),
        takeover: await auditOps(p, 'pack_session_takeover', p.o1.orderId),
        ack: await auditOps(p, 'pack_custody_ack', p.o1.orderId),
      },
    }).toEqual({
      a: A_STARTED_O1,
      directNoReason: { status: 409, error: 'PACK_SESSION_NOT_IDLE' },
      directWithReason: { status: 409, error: 'PACK_SESSION_NOT_IDLE' },
      afterDirect: { evidence: before, sessions: [{ generation: 1, operator_id: p.A.userId, status: 'active', origin: 'start' }] },
      selfAuth: { status: 200, error: undefined },
      afterAuth: { sessions: [{ generation: 1, operator_id: p.A.userId, status: 'active', origin: 'start' }], takeoverAudit: [] },
      takeover: { status: 200, session: { generation: 2, operator_id: admin.userId, custody_ack_required: true }, fresh: true },
      atTakeover: {
        evidence: before,
        sessions: [
          { generation: 1, operator_id: p.A.userId, status: 'superseded', origin: 'start' },
          { generation: 2, operator_id: admin.userId, status: 'active', origin: 'takeover' },
        ],
      },
      staleHolder: { status: 409, error: 'PACK_SESSION_SUPERSEDED' },
      staleAuthorize: { status: 409, error: 'PACK_SESSION_SUPERSEDED' },
      beforeAck: { status: 409, error: 'PACK_CUSTODY_ACK_REQUIRED' },
      blockedWroteNothing: before,
      ack: { status: 200, error: undefined },
      audits: { authorized: [admin.userId], takeover: [admin.userId], ack: [admin.userId] },
    });
  });

  it('S13 — ineligible, revoked, unknown or cross-tenant operators are refused for authorization and takeover; no change', async () => {
    const p = await labelledBatch();
    const revoked = await createMember(p.shopId, 'revoked');
    await withTenant(p.shopId, (trx) => trx('shop_memberships')
      .where({ shop_id: p.shopId, user_id: revoked.userId }).update({ revoked_at: new Date() }));
    const other = await fixture();
    const a = await aStartsO1(p);
    await ageSession(p, p.o1.orderId, { activityMinutes: p.threshold + 1 });
    const before = await packEvidence(p);
    const attempts = {
      authorizeRevoked: r(await authorize(p.fx.shop.ownerToken, p.batchId, p.o1.orderId, revoked.userId, a.token)),
      authorizeOtherTenant: r(await authorize(p.fx.shop.ownerToken, p.batchId, p.o1.orderId, other.A.userId, a.token)),
      authorizeUnknown: r(await authorize(p.fx.shop.ownerToken, p.batchId, p.o1.orderId, 2_000_000_000, a.token)),
      takeoverByRevoked: (await takeover(revoked.token, p.batchId, p.o1.orderId, a.token)).status,
    };
    expect({ a: a.observed, attempts, evidence: await packEvidence(p), sessions: await sessionView(p, p.o1.orderId) }).toEqual({
      a: A_STARTED_O1,
      attempts: {
        authorizeRevoked: { status: 400, error: 'INVALID_PACK_ASSIGNEE' },
        authorizeOtherTenant: { status: 400, error: 'INVALID_PACK_ASSIGNEE' },
        authorizeUnknown: { status: 400, error: 'INVALID_PACK_ASSIGNEE' },
        takeoverByRevoked: expect.any(Number),
      },
      evidence: before,
      sessions: [{ generation: 1, operator_id: p.A.userId, status: 'active', origin: 'start' }],
    });
    expect([401, 403]).toContain(attempts.takeoverByRevoked);
  });

  it('S14 — self-release keeps the order packing and its evidence; a different operator restarts with custody confirmation', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p);
    const before = await packEvidence(p);
    const rel = r(await releaseSession(p.A.token, p.batchId, p.o1.orderId, a.token));
    const relRetry = await releaseSession(p.A.token, p.batchId, p.o1.orderId, a.token);
    const afterRelease = { evidence: await packEvidence(p), o1: await owsOf(p, p.o1.orderId) };
    const restart = await open(p.B.token, p.batchId, p.o1.orderId);
    const oldToken = r(await lsu(p.A.token, p.o1.units[1], p.o1.orderId, a.token));
    const beforeAck = r(await lsu(p.B.token, p.o1.units[1], p.o1.orderId, sid(restart)));
    await custodyAck(p.B.token, p.batchId, p.o1.orderId, sid(restart));
    const finish = await lsu(p.B.token, p.o1.units[1], p.o1.orderId, sid(restart));
    expect({
      a: a.observed, rel, relRetry: { status: relRetry.status, already: relRetry.body?.already_released }, afterRelease,
      restart: { status: restart.status, session: sess(restart) }, oldToken, beforeAck,
      finish: { status: finish.status, packed: finish.body?.order_packed },
      sessions: await sessionView(p, p.o1.orderId), releaseAudit: await auditOps(p, 'pack_session_release', p.o1.orderId),
    }).toEqual({
      a: A_STARTED_O1, rel: { status: 200, error: undefined }, relRetry: { status: 200, already: true },
      afterRelease: { evidence: before, o1: 'packing' },
      restart: { status: 200, session: { generation: 2, operator_id: p.B.userId, custody_ack_required: true } },
      oldToken: { status: 409, error: 'PACK_SESSION_SUPERSEDED' },
      beforeAck: { status: 409, error: 'PACK_CUSTODY_ACK_REQUIRED' },
      finish: { status: 200, packed: true },
      sessions: [
        { generation: 1, operator_id: p.A.userId, status: 'released', origin: 'start' },
        { generation: 2, operator_id: p.B.userId, status: 'closed', origin: 'start' },
      ],
      releaseAudit: [p.A.userId],
    });
  });

  it('S15 — recovery preserves custody and evidence: saved verification resumes, no re-scan, one closure, one meter', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p);
    await ageSession(p, p.o1.orderId, { activityMinutes: p.threshold + 1 });
    const usageBefore = await readUsage(p.shopId, p.periodId);
    const t = await takeover(p.B.token, p.batchId, p.o1.orderId, a.token);
    await custodyAck(p.B.token, p.batchId, p.o1.orderId, sid(t));
    const resume = await open(p.B.token, p.batchId, p.o1.orderId);
    const line = (resume.body?.line_items ?? []).find((l: any) => l.lasyncro_line_item_id === p.o1.lineItemId);
    const beforeRescan = await packEvidence(p);
    const rescan = r(await lsu(p.B.token, p.o1.units[0], p.o1.orderId, sid(t)));
    const afterRescan = await packEvidence(p);
    const finish = await lsu(p.B.token, p.o1.units[1], p.o1.orderId, sid(t));
    const o1Scans = await withTenant(p.shopId, (trx) => trx('pack_scan_log')
      .where({ shop_id: p.shopId, pick_batch_id: p.batchId, lasyncro_order_id: p.o1.orderId })
      .orderBy('scanned_at').select('lasyncro_unit_id', 'scanned_by'));
    expect({
      a: a.observed, sameSession: sid(resume) === sid(t) && sid(t) !== undefined,
      resume: { status: resume.status, packed: line?.packed_quantity, outstanding: line?.lsu_outstanding_quantity },
      rescan, rescanWroteNothing: afterRescan, finish: { status: finish.status, packed: finish.body?.order_packed },
      o1Scans, lineageSettlementUnchanged: { lineage: afterRescan.lineage, settlement: afterRescan.settlement },
      usageDelta: (await readUsage(p.shopId, p.periodId)) - usageBefore,
    }).toEqual({
      a: A_STARTED_O1, sameSession: true,
      resume: { status: 200, packed: 1, outstanding: 1 },
      rescan: { status: 409, error: 'already_packed' }, rescanWroteNothing: beforeRescan,
      finish: { status: 200, packed: true },
      o1Scans: [
        { lasyncro_unit_id: p.o1.units[0], scanned_by: p.A.userId },
        { lasyncro_unit_id: p.o1.units[1], scanned_by: p.B.userId },
      ],
      lineageSettlementUnchanged: { lineage: beforeRescan.lineage, settlement: beforeRescan.settlement },
      usageDelta: 1,
    });
  });

  // Ported from pack-operational-b2-1 R9 (SF-PACK-B2-1-LEGACY-TEST-CONTRACT-CLOSURE-001): no other session test has an
  // already-packed sibling present while a different order of the same batch is recovered.
  it('S15b (R9) — recovering one order never reopens, rescans or re-meters an already-packed sibling; the batch then closes', async () => {
    const p = await labelledBatch();
    const usageBefore = await readUsage(p.shopId, p.periodId);
    const a = await aStartsO1(p);
    const aO2 = await open(p.A.token, p.batchId, p.o2.orderId);
    const closeO2 = await lsu(p.A.token, p.o2.units[0], p.o2.orderId, sid(aO2)); // o2 closes, metered once
    const usageAfterO2 = await readUsage(p.shopId, p.periodId);
    const o2Snapshot = () => withTenant(p.shopId, async (trx) => ({
      ows: await trx('order_warehouse_status').where({ lasyncro_order_id: p.o2.orderId }).first('status', 'packed_at', 'shipped_at'),
      scans: await trx('pack_scan_log').where({ shop_id: p.shopId, lasyncro_order_id: p.o2.orderId }).orderBy('scan_id').select('*'),
      sessions: await sessionView(p, p.o2.orderId),
    }));
    const o2Before = await o2Snapshot();
    await ageSession(p, p.o1.orderId, { activityMinutes: p.threshold + 1 });
    const t = await takeover(p.B.token, p.batchId, p.o1.orderId, a.token);
    const ack = await custodyAck(p.B.token, p.batchId, p.o1.orderId, sid(t));
    const reopen = await open(p.B.token, p.batchId, p.o2.orderId);
    const rescanTokenless = r(await lsu(p.B.token, p.o2.units[0], p.o2.orderId));
    const finish = await lsu(p.B.token, p.o1.units[1], p.o1.orderId, sid(t));
    const usageAfter = await readUsage(p.shopId, p.periodId);
    console.info('[S15b]', JSON.stringify({ reopen: { status: reopen.status, body: reopen.body }, rescanTokenless }));
    expect({
      a: a.observed, closeO2: { status: closeO2.status, packed: closeO2.body?.order_packed },
      recovery: { takeover: t.status, ack: ack.status },
      reopen: { status: reopen.status, error: reopen.body?.error },
      rescanTokenless,
      finish: { status: finish.status, packed: finish.body?.order_packed, batchComplete: finish.body?.batch_complete },
      o2: await o2Snapshot(),
      meterO2: usageAfterO2 - usageBefore, meterAfterRecovery: usageAfter - usageAfterO2,
      batch: (await batchRow(p.shopId, p.batchId)).status,
    }).toEqual({
      a: A_STARTED_O1, closeO2: { status: 200, packed: true },
      recovery: { takeover: 200, ack: 200 },
      reopen: { status: 409, error: 'PACK_ORDER_ALREADY_PACKED' },
      rescanTokenless: { status: 409, error: 'already_packed' }, // R9's original unit-level code
      finish: { status: 200, packed: true, batchComplete: true },
      o2: o2Before,
      meterO2: 1, meterAfterRecovery: 1,
      batch: 'pack_complete',
    });
  });

  it('S16 — LSO closure needs the current session; a packed order answers "Order already packed." with zero writes', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p);
    const b = await open(p.B.token, p.batchId, p.o2.orderId);
    const closeO2 = await lsu(p.B.token, p.o2.units[0], p.o2.orderId, sid(b)); // o2 closes, metered once
    const before = await packEvidence(p);
    const attempts = {
      peerNoToken: r(await lso(p.C.token, p.o1.lso)),
      peerWithHolderToken: r(await lso(p.C.token, p.o1.lso, a.token)),
      holderIncomplete: r(await lso(p.A.token, p.o1.lso, a.token)),
    };
    const packed = await lso(p.C.token, p.o2.lso);
    expect({
      a: a.observed, closeO2: { status: closeO2.status, packed: closeO2.body?.order_packed }, attempts,
      packed: { status: packed.status, error: packed.body?.error, message: packed.body?.message },
      evidence: await packEvidence(p),
    }).toEqual({
      a: A_STARTED_O1, closeO2: { status: 200, packed: true },
      attempts: {
        peerNoToken: { status: 409, error: 'PACK_SESSION_REQUIRED' },
        peerWithHolderToken: { status: 409, error: 'PACK_SESSION_SUPERSEDED' },
        holderIncomplete: { status: 409, error: 'siblings_incomplete' },
      },
      packed: { status: 409, error: 'PACK_ORDER_ALREADY_PACKED', message: PACKED_MESSAGE },
      evidence: before,
    });
  });

  it('S17 — cancellation overlapping a takeover on the same order neither deadlocks nor loses either effect', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p);
    await ageSession(p, p.o1.orderId, { activityMinutes: p.threshold + 1 });
    await ensureProblemBin(p.shopId);
    const scansBefore = (await packEvidence(p)).packScans;
    const { overlap, results } = await overlapped<string | request.Response>(p.shopId, 'pick_batches', { shop_id: p.shopId, pick_batch_id: p.batchId }, 2,
      () => [
        cancelCanonically(p.shopId, p.o1.orderId).then(() => 'ok', (e: any) => `ERR:${e?.code ?? ''}:${e?.message}`),
        send(takeover(p.B.token, p.batchId, p.o1.orderId, a.token)),
      ]);
    const [cancelResult, takeoverRes] = results as [string, request.Response | string];
    const fulfillment = await withTenant(p.shopId, (trx) =>
      trx('order_fulfillment_status').where({ lasyncro_order_id: p.o1.orderId }).first('status'));
    const after = await packEvidence(p);
    const t = r(takeoverRes);
    expect({
      a: a.observed, overlap, cancel: cancelResult, o1Fulfillment: fulfillment?.status, o1: await owsOf(p, p.o1.orderId),
      takeover: t,
      takeoverWroteNoEvidence: after.packScans,
    }).toEqual({
      a: A_STARTED_O1, overlap: 'established', cancel: 'ok', o1Fulfillment: 'cancelled', o1: 'packing',
      // Owner-ratified 2026-12-07: after the first Pack scan packing continues; the cancellation is recorded separately.
      takeover: { status: 200, error: undefined }, takeoverWroteNoEvidence: scansBefore,
    });
  });

  // Ported from pack-operational-b2-1 R11 (SF-PACK-B2-1-LEGACY-TEST-CONTRACT-CLOSURE-001): S17 forces the overlap on the
  // batch row; R11 forced it on the ORDER row, the first lock both paths take (orders → pick_batches). Kept as its own case.
  /**
   * S17b (R11), strengthened (independent-review M6): instead of accepting either takeover outcome, the lock winner is
   * FORCED and each winner's contract is asserted. Both operations are queued, one after the other, behind a held
   * FOR UPDATE on the ORDER anchor (the first lock both paths take); PostgreSQL grants the row lock to the first
   * queued waiter. R11's guarantees are kept in both cases: real overlap, no deadlock (bounded), cancellation always
   * persists, and neither effect is lost. The outcome depends on the first committed Pack scan (S17b-1 after, S17b-3 before).
   */
  async function queuedOnOrderAnchor<A, B>(shopId: number, orderId: string, first: () => Promise<A>, second: () => Promise<B>) {
    const holder = await holdRowLock(shopId, 'orders', { shop_id: shopId, lasyncro_order_id: orderId });
    const base = await lockWaiters(shopId);
    let overlap = 'established';
    let p1!: Promise<A>; let p2!: Promise<B>;
    try {
      p1 = first();
      await untilLockWaiters(shopId, base + 1); // the first operation is queued on the anchor before the second starts
      p2 = second();
      await untilLockWaiters(shopId, base + 2);
    } catch (e) {
      overlap = (e as Error).message;
    } finally {
      await holder.release();
    }
    const bounded = <X>(x: Promise<X>) => Promise.race([
      x, new Promise<string>((res) => setTimeout(() => res('TIMEOUT_60S'), 60_000)),
    ]);
    const [a, b] = await Promise.all([bounded(p1), bounded(p2)]);
    return { overlap, first: a, second: b };
  }
  /** Pack evidence only (scans + scan audit). Order/line/warehouse statuses legitimately change on cancellation. */
  const packOnly = (e: any) => ({ packScans: e.packScans, packScanAudit: e.packScanAudit });
  const cancelOutcome = (p: PackFx) => () =>
    cancelCanonically(p.shopId, p.o1.orderId).then(() => 'ok', (e: any) => `ERR:${e?.code ?? ''}:${e?.message}`);

  it('S17b-1 (R11, cancellation wins the ORDER anchor) — after the first Pack scan both persist: packing continues and the cancellation is recorded separately', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p);
    await ageSession(p, p.o1.orderId, { activityMinutes: p.threshold + 1 });
    await ensureProblemBin(p.shopId);
    const before = { evidence: await packEvidence(p) };
    const run = await queuedOnOrderAnchor(p.shopId, p.o1.orderId,
      cancelOutcome(p),
      () => send(takeover(p.B.token, p.batchId, p.o1.orderId, a.token)));
    const fulfillment = await withTenant(p.shopId, (trx) =>
      trx('order_fulfillment_status').where({ lasyncro_order_id: p.o1.orderId }).first('status'));
    console.info('[S17b-1]', JSON.stringify({ overlap: run.overlap, cancel: run.first, takeover: r(run.second as any) }));
    expect({
      a: a.observed, overlap: run.overlap, cancel: run.first, takeover: r(run.second as any),
      o1Fulfillment: fulfillment?.status, o1: await owsOf(p, p.o1.orderId),
      sessions: await sessionView(p, p.o1.orderId), evidence: packOnly(await packEvidence(p)),
      audits: { takeover: await auditOps(p, 'pack_session_takeover', p.o1.orderId) },
    }).toEqual({
      a: A_STARTED_O1, overlap: 'established', cancel: 'ok',
      // Owner-ratified 2026-12-07: the first committed scan is the cutoff.
      takeover: { status: 200, error: undefined },
      o1Fulfillment: 'cancelled', o1: 'packing',
      sessions: [
        { generation: 1, operator_id: p.A.userId, status: 'superseded', origin: 'start' },
        { generation: 2, operator_id: p.B.userId, status: 'active', origin: 'takeover' },
      ],
      evidence: packOnly(before.evidence),
      audits: { takeover: [p.B.userId] },
    });
  });

  it('S17b-3 (R11, cancellation wins before the first Pack scan) — takeover is refused, cancellation persists, A\'s session is untouched', async () => {
    const p = await labelledBatch();
    const a = sid(await open(p.A.token, p.batchId, p.o1.orderId)); // an open session is not the cutoff; the first scan is
    expect(a).toBeDefined();
    await ageSession(p, p.o1.orderId, { activityMinutes: p.threshold + 1 });
    await ensureProblemBin(p.shopId);
    const before = { evidence: await packEvidence(p), sessions: await sessionView(p, p.o1.orderId) };
    const run = await queuedOnOrderAnchor(p.shopId, p.o1.orderId,
      cancelOutcome(p),
      () => send(takeover(p.B.token, p.batchId, p.o1.orderId, a)));
    const fulfillment = await withTenant(p.shopId, (trx) =>
      trx('order_fulfillment_status').where({ lasyncro_order_id: p.o1.orderId }).first('status'));
    console.info('[S17b-3]', JSON.stringify({ overlap: run.overlap, cancel: run.first, takeover: r(run.second as any) }));
    expect({
      overlap: run.overlap, cancel: run.first, takeover: r(run.second as any),
      o1Fulfillment: fulfillment?.status, o1: await owsOf(p, p.o1.orderId),
      sessions: await sessionView(p, p.o1.orderId), evidence: packOnly(await packEvidence(p)),
      audits: { takeover: await auditOps(p, 'pack_session_takeover', p.o1.orderId) },
    }).toEqual({
      overlap: 'established', cancel: 'ok',
      takeover: { status: 409, error: 'PACK_ORDER_NOT_STARTABLE' },
      o1Fulfillment: 'cancelled', o1: 'cancelled',
      sessions: before.sessions, // no new generation, A's session not superseded
      evidence: packOnly(before.evidence),
      audits: { takeover: [] },
    });
  });

  it('S17b-2 (R11, takeover wins the ORDER anchor) — the authorized takeover persists, then cancellation is recorded and only the new holder can finish packing', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p);
    await ageSession(p, p.o1.orderId, { activityMinutes: p.threshold + 1 });
    await ensureProblemBin(p.shopId);
    const before = { evidence: await packEvidence(p) };
    const run = await queuedOnOrderAnchor(p.shopId, p.o1.orderId,
      () => send(takeover(p.B.token, p.batchId, p.o1.orderId, a.token)),
      cancelOutcome(p));
    const t = run.first as request.Response;
    const fulfillment = await withTenant(p.shopId, (trx) =>
      trx('order_fulfillment_status').where({ lasyncro_order_id: p.o1.orderId }).first('status'));
    const sessionsAfterCancel = await sessionView(p, p.o1.orderId);
    const o1AfterCancel = await owsOf(p, p.o1.orderId);
    // Owner-ratified 2026-12-07: after the first Pack scan packing continues, still fenced to the current holder.
    const ack = r(await custodyAck(p.B.token, p.batchId, p.o1.orderId, sid(t)));
    const aScan = r(await lsu(p.A.token, p.o1.units[1], p.o1.orderId, a.token)); // first, so only the fence can refuse it
    const bScan = r(await lsu(p.B.token, p.o1.units[1], p.o1.orderId, sid(t)));
    const evidence = await packEvidence(p);
    const added = evidence.packScans.filter((x: any) => !before.evidence.packScans.some((y: any) => y.scan_id === x.scan_id));
    console.info('[S17b-2]', JSON.stringify({ overlap: run.overlap, takeover: r(t), cancel: run.second, ack, bScan, aScan }));
    expect({
      a: a.observed, overlap: run.overlap,
      takeover: { status: t.status, session: sess(t), fresh: sid(t) !== undefined && sid(t) !== a.token },
      cancel: run.second, o1Fulfillment: fulfillment?.status, o1: o1AfterCancel,
      sessions: sessionsAfterCancel,
      audits: { takeover: await auditOps(p, 'pack_session_takeover', p.o1.orderId) },
      writesAfterCancel: { ack: ack.status, aScan, bScan: bScan.status },
      kept: evidence.packScans.filter((x: any) => !added.includes(x)),
      added: added.map((x: any) => ({ by: x.scanned_by, order: x.lasyncro_order_id })),
    }).toEqual({
      a: A_STARTED_O1, overlap: 'established',
      takeover: { status: 200, session: { generation: 2, operator_id: p.B.userId, custody_ack_required: true }, fresh: true },
      cancel: 'ok', o1Fulfillment: 'cancelled', o1: 'packing',
      // The takeover's authorized effect is not lost by the later cancellation.
      sessions: [
        { generation: 1, operator_id: p.A.userId, status: 'superseded', origin: 'start' },
        { generation: 2, operator_id: p.B.userId, status: 'active', origin: 'takeover' },
      ],
      audits: { takeover: [p.B.userId] },
      writesAfterCancel: { ack: 200, aScan: { status: 409, error: 'PACK_SESSION_SUPERSEDED' }, bScan: 200 },
      kept: before.evidence.packScans, // neither operation changed earlier Pack evidence
      added: [{ by: p.B.userId, order: p.o1.orderId }],
    });
  });

  it('S18 — Pick completion overlapping an order start neither deadlocks nor opens Pack before Pick is complete', async () => {
    const p = await labelledBatch({ pickComplete: false });
    const { overlap, results } = await overlapped(p.shopId, 'pick_batches', { shop_id: p.shopId, pick_batch_id: p.batchId }, 2,
      () => [send(complete(p.picker.token, p.batchId, p.pickGeneration)), send(open(p.A.token, p.batchId, p.o1.orderId))]);
    const [pickRes, startRes] = results.map(r);
    const startAgain = await open(p.A.token, p.batchId, p.o1.orderId);
    expect({
      overlap, pick: pickRes,
      startDuringPick: [JSON.stringify({ status: 200, error: undefined }), JSON.stringify({ status: 409, error: 'PACK_ORDER_NOT_STARTABLE' })]
        .includes(JSON.stringify(startRes)),
      startAgain: { status: startAgain.status, session: sess(startAgain) },
      o1: await owsOf(p, p.o1.orderId), o2: await owsOf(p, p.o2.orderId),
      sessions: await sessionView(p, p.o1.orderId),
    }).toEqual({
      overlap: 'established', pick: { status: 200, error: undefined }, startDuringPick: true,
      startAgain: { status: 200, session: { generation: 1, operator_id: p.A.userId, custody_ack_required: false } },
      o1: 'packing', o2: 'picked',
      sessions: [{ generation: 1, operator_id: p.A.userId, status: 'active', origin: 'start' }],
    });
  });

  it('S19 — a legacy packed_by batch converts lazily to sessions for the existing packer without changing evidence', async () => {
    const p = await labelledBatch();
    // The exact state the pre-r5 batch claim + one LSU Pack scan wrote (claimPackBatchInTrx / confirmPackScan).
    await withTenant(p.shopId, async (trx) => {
      const now = new Date();
      await trx('pick_batches').where({ shop_id: p.shopId, pick_batch_id: p.batchId }).update({
        status: 'packing', packed_by: p.A.userId, pack_claimed_at: now, pack_last_activity_at: now,
        units_packed: 1, updated_at: now,
      });
      await trx('order_warehouse_status').whereIn('lasyncro_order_id', [p.o1.orderId, p.o2.orderId])
        .update({ status: 'packing', status_updated_at: now, updated_at: now });
      await trx('pack_scan_log').insert({
        scan_id: crypto.randomUUID(), shop_id: p.shopId, pick_batch_id: p.batchId, lasyncro_order_id: p.o1.orderId,
        lasyncro_line_item_id: p.o1.lineItemId, lasyncro_variant_id: p.o1.variantId, lasyncro_unit_id: p.o1.units[0],
        quantity_confirmed: 1, status: 'confirmed', scanned_by: p.A.userId, scanned_at: now,
      });
      expect(await trx('inventory_units').where({ shop_id: p.shopId, lasyncro_unit_id: p.o1.units[0], status: 'picked' })
        .update({ status: 'packed', updated_at: now })).toBe(1);
    });
    const usageBefore = await readUsage(p.shopId, p.periodId);
    const before = await packEvidence(p);
    const peer = await open(p.B.token, p.batchId, p.o1.orderId);
    const atConversion = { evidence: await packEvidence(p), sessions: await sessions(p) };
    const legacyOwner = await open(p.A.token, p.batchId, p.o1.orderId);
    const finish = await lsu(p.A.token, p.o1.units[1], p.o1.orderId, sid(legacyOwner));
    const pick = (rows: any) => (typeof rows === 'string' ? rows : rows.map((s: any) => ({
      order: s.lasyncro_order_id, operator_id: s.operator_id, status: s.status, origin: s.origin, custody: s.custody_ack_required,
    })));
    expect({
      peer: held(peer), atConversion: { evidence: atConversion.evidence, sessions: pick(atConversion.sessions) },
      legacyOwner: { status: legacyOwner.status, session: sess(legacyOwner) },
      finish: { status: finish.status, packed: finish.body?.order_packed },
      usageDelta: (await readUsage(p.shopId, p.periodId)) - usageBefore,
      conversionAudit: (await auditOps(p, 'pack_session_legacy_conversion', p.o1.orderId)).length,
    }).toEqual({
      peer: { status: 409, error: 'PACK_SESSION_HELD_BY_OTHER', message: HELD_MESSAGE, takeover_eligible: false },
      atConversion: {
        evidence: before,
        sessions: [p.o1.orderId, p.o2.orderId].sort().map((order) => ({
          order, operator_id: p.A.userId, status: 'active', origin: 'legacy_conversion', custody: false,
        })),
      },
      legacyOwner: { status: 200, session: { generation: 1, operator_id: p.A.userId, custody_ack_required: false } },
      finish: { status: 200, packed: true },
      usageDelta: 1,
      conversionAudit: 1,
    });
  });

  it('S20 — network retries are idempotent: replayed takeover and start return the current session; no extra generation', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p);
    await ageSession(p, p.o1.orderId, { activityMinutes: p.threshold + 1 });
    const t1 = await takeover(p.B.token, p.batchId, p.o1.orderId, a.token);
    const t2 = await takeover(p.B.token, p.batchId, p.o1.orderId, a.token); // retry of the same request
    const s2 = await open(p.B.token, p.batchId, p.o1.orderId);
    expect({
      a: a.observed, t1: { status: t1.status, session: sess(t1) },
      retry: { status: t2.status, same: sid(t2) === sid(t1) && sid(t1) !== undefined },
      resume: { status: s2.status, same: sid(s2) === sid(t1) && sid(t1) !== undefined },
      sessions: await sessionView(p, p.o1.orderId),
      takeoverAudits: await auditOps(p, 'pack_session_takeover', p.o1.orderId),
    }).toEqual({
      a: A_STARTED_O1, t1: { status: 200, session: { generation: 2, operator_id: p.B.userId, custody_ack_required: true } },
      retry: { status: 200, same: true }, resume: { status: 200, same: true },
      sessions: [
        { generation: 1, operator_id: p.A.userId, status: 'superseded', origin: 'start' },
        { generation: 2, operator_id: p.B.userId, status: 'active', origin: 'takeover' },
      ],
      takeoverAudits: [p.B.userId],
    });
  });

  it('S21 — Ship confirmation stays separate: it needs no session and never touches sessions', async () => {
    const p = await labelledBatch();
    const b = await open(p.B.token, p.batchId, p.o2.orderId);
    const close = await lsu(p.B.token, p.o2.units[0], p.o2.orderId, sid(b));
    const before = await sessions(p);
    const ship = await request(app).post(`/api/v1/wms/batch/${p.batchId}/ship`).set(bearer(p.fx.shop.ownerToken))
      .send({ lasyncro_order_id: p.o2.orderId });
    expect({
      close: { status: close.status, packed: close.body?.order_packed }, ship: r(ship), o2: await owsOf(p, p.o2.orderId),
      sessionsUnchanged: await sessions(p), sessionsShape: typeof before === 'string' ? before : 'table_present',
    }).toEqual({
      close: { status: 200, packed: true }, ship: { status: 200, error: undefined }, o2: 'shipped',
      sessionsUnchanged: before, sessionsShape: 'table_present',
    });
  });

  it('S22 — cross-tenant session routes are refused with 404 and change nothing', async () => {
    const p = await labelledBatch();
    const other = await fixture();
    const a = await aStartsO1(p);
    await ageSession(p, p.o1.orderId, { activityMinutes: p.threshold + 1 });
    const before = await packEvidence(p);
    const attempts = {
      start: r(await open(other.A.token, p.batchId, p.o2.orderId)),
      takeover: r(await takeover(other.A.token, p.batchId, p.o1.orderId, a.token)),
      custodyAck: r(await custodyAck(other.A.token, p.batchId, p.o1.orderId, a.token)),
      release: r(await releaseSession(other.A.token, p.batchId, p.o1.orderId, a.token)),
      authorize: r(await authorize(other.shop.ownerToken, p.batchId, p.o1.orderId, other.A.userId, a.token)),
    };
    const NF = { status: 404, error: 'PACK_ORDER_NOT_IN_BATCH' };
    expect({ a: a.observed, attempts, evidence: await packEvidence(p), sessions: await sessionView(p, p.o1.orderId) }).toEqual({
      a: A_STARTED_O1,
      attempts: { start: { status: 404, error: 'PACK_BATCH_NOT_FOUND' }, takeover: NF, custodyAck: NF, release: NF, authorize: NF },
      evidence: before,
      sessions: [{ generation: 1, operator_id: p.A.userId, status: 'active', origin: 'start' }],
    });
  });

  it('S23 — wms:pack:assign is owner/admin only and independent of wms:pick:assign; operators cannot authorize', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p);
    const operatorAuthorize = r(await authorize(p.B.token, p.batchId, p.o1.orderId, p.B.userId, a.token));
    expect({
      pack: ACTION_ROLE_MAP['wms:pack:assign'], pick: ACTION_ROLE_MAP['wms:pick:assign'],
      operatorAuthorize, sessions: await sessionView(p, p.o1.orderId),
    }).toEqual({
      pack: ['owner', 'admin'], pick: ['owner', 'admin'],
      operatorAuthorize: { status: 403, error: 'ACTION_FORBIDDEN' },
      sessions: [{ generation: 1, operator_id: p.A.userId, status: 'active', origin: 'start' }],
    });
  });

  // ── S24 (OD-1 labels, invoice action) — corrected by SF-PACK-B2-1-ORDER-SESSION-RED-CORRECTION-001 ──

  /** A pre-existing purchased label (tracking row), exactly as generateAndPersistLabel persists one. */
  const seedTracking = (p: PackFx, orderId: string, tracking: string) => withTenant(p.shopId, (trx) =>
    trx('order_shipment_tracking').insert({
      shop_id: p.shopId, lasyncro_order_id: orderId, pick_batch_id: p.batchId, carrier_code: 'test_carrier',
      tracking_number: tracking, tracking_url: `https://tracking.invalid/${tracking}`, label_url: `https://labels.invalid/${tracking}.pdf`,
    }));
  const trackingRows = (p: PackFx, orderId: string) => withTenant(p.shopId, (trx) =>
    trx('order_shipment_tracking').where({ shop_id: p.shopId, lasyncro_order_id: orderId }).orderBy('created_at')
      .select('tracking_number', 'label_url'));
  const generateLabel = (token: string, p: PackFx, orderId: string) =>
    request(app).post(`/api/v1/wms/orders/${orderId}/generate-label`).set(bearer(token)).send({ pick_batch_id: p.batchId });
  const bulkLabel = (token: string, orderIds: string[]) =>
    request(app).post('/api/v1/wms/orders/bulk-generate-label').set(bearer(token)).send({ order_ids: orderIds });
  /** Printable label data in a label response, single or bulk shape. */
  const printable = (body: any) => ({
    labelUrl: body?.labelUrl ?? body?.label_url, trackingNumber: body?.trackingNumber ?? body?.tracking_number,
  });

  it('S24a (OD-1, D-1) — an UNPACKED order with an existing tracking row yields no printable label and no purchase', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p); // o1 in progress (packing), one LSU verified
    await seedTracking(p, p.o1.orderId, 'TRK-B2S-UNPACKED');
    const callsBefore = mockLabelPurchase.mock.calls.length;
    const trackingBefore = await trackingRows(p, p.o1.orderId);
    const sessionsBefore = await sessions(p);
    const byHolder = await generateLabel(p.A.token, p, p.o1.orderId);
    const byOther = await generateLabel(p.C.token, p, p.o1.orderId);
    const bulk = await bulkLabel(p.C.token, [p.o1.orderId]);
    const bulkRow = (bulk.body?.results ?? [])[0];
    expect({
      a: a.observed, o1: await owsOf(p, p.o1.orderId),
      byHolder: { status: byHolder.status, error: byHolder.body?.error, ...printable(byHolder.body) },
      byOther: { status: byOther.status, error: byOther.body?.error, ...printable(byOther.body) },
      bulk: { status: bulk.status, success: bulkRow?.success, trackingNumber: bulkRow?.trackingNumber, error: bulkRow?.error },
      providerCalls: mockLabelPurchase.mock.calls.length - callsBefore,
      trackingUnchanged: await trackingRows(p, p.o1.orderId),
      sessionsUnchanged: await sessions(p),
    }).toEqual({
      a: A_STARTED_O1, o1: 'packing',
      byHolder: { status: 409, error: 'LABEL_ORDER_NOT_PACKED', labelUrl: undefined, trackingNumber: undefined },
      byOther: { status: 409, error: 'LABEL_ORDER_NOT_PACKED', labelUrl: undefined, trackingNumber: undefined },
      bulk: { status: 200, success: false, trackingNumber: undefined, error: expect.stringContaining('LABEL_ORDER_NOT_PACKED') },
      providerCalls: 0,
      trackingUnchanged: trackingBefore,
      sessionsUnchanged: sessionsBefore,
    });
  });

  it('S24b (OD-1) — after server-confirmed closure any authorized operator reuses the label idempotently; no purchase', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p); // o1 stays in progress
    const startO2 = await open(p.A.token, p.batchId, p.o2.orderId);
    const closeO2 = await lsu(p.A.token, p.o2.units[0], p.o2.orderId, sid(startO2));
    const confirmedPacked = { status: closeO2.status, packed: closeO2.body?.order_packed, ows: await owsOf(p, p.o2.orderId) };
    await seedTracking(p, p.o2.orderId, 'TRK-B2S-PACKED');
    const callsBefore = mockLabelPurchase.mock.calls.length;
    const sessionsBefore = await sessions(p);
    const first = await generateLabel(p.C.token, p, p.o2.orderId); // not the closing operator
    const again = await generateLabel(p.C.token, p, p.o2.orderId);
    const byCloser = await generateLabel(p.A.token, p, p.o2.orderId);
    const view = (res: request.Response) => ({ status: res.status, reused: res.body?.alreadyExists, ...printable(res.body) });
    const REUSED = { status: 200, reused: true, labelUrl: 'https://labels.invalid/TRK-B2S-PACKED.pdf', trackingNumber: 'TRK-B2S-PACKED' };
    expect({
      a: a.observed, confirmedPacked, first: view(first), again: view(again), byCloser: view(byCloser),
      providerCalls: mockLabelPurchase.mock.calls.length - callsBefore,
      trackingRows: (await trackingRows(p, p.o2.orderId)).length,
      o1StillInProgress: await owsOf(p, p.o1.orderId),
      sessionsUnchanged: await sessions(p),
    }).toEqual({
      a: A_STARTED_O1, confirmedPacked: { status: 200, packed: true, ows: 'packed' },
      first: REUSED, again: REUSED, byCloser: REUSED,
      providerCalls: 0, trackingRows: 1, o1StillInProgress: 'packing',
      sessionsUnchanged: sessionsBefore,
    });
  });

  /**
   * D-2 fixture precondition (RED-CORRECTION-001): every installed shop has a
   * shopify_app_installations row, written by the OAuth callback
   * (integration.controller.ts upsert) or seed_first_entry. The shared FT2
   * fixture stops at the install redirect, so it is added here with the same
   * minimal columns as seed_first_entry (no credential, no network).
   */
  const ensureShopifyInstallation = (shopId: number) => withTenant(shopId, async (trx) => {
    if (await trx('shopify_app_installations').where({ shop_id: shopId }).first('id')) return;
    const integration = await trx('integrations').where({ shop_id: shopId, platform: 'shopify' }).first('platform_shop_name');
    expect(integration?.platform_shop_name).toMatch(/\.myshopify\.com$/);
    await trx('shopify_app_installations').insert({
      shop_id: shopId, shop_domain: integration.platform_shop_name, scopes: 'read_orders',
    });
  });

  it('S24c — the first valid Pack scan is followed by the holder\'s invoice action: PDF served, one job set to printing, resume knows', async () => {
    const p = await labelledBatch();
    await ensureShopifyInstallation(p.shopId);
    const a = await aStartsO1(p); // first valid Pack scan of o1
    const invoice = await request(app).get(`/api/v1/wms/orders/${p.o1.orderId}/invoice`).set(bearer(p.A.token))
      .buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
    const body = invoice.body as Buffer;
    const resume = await open(p.A.token, p.batchId, p.o1.orderId);
    const jobs = await withTenant(p.shopId, (trx) => trx('barcode_print_jobs')
      .where({ shop_id: p.shopId, lasyncro_order_id: p.o1.orderId, label_type: 'invoice' }).select('status'));
    expect({
      a: a.observed,
      invoice: {
        status: invoice.status, contentType: invoice.headers['content-type'],
        isPdf: Buffer.isBuffer(body) && body.subarray(0, 5).toString() === '%PDF-',
        failure: invoice.status === 200 ? null : (() => { try { return JSON.parse(body.toString()).error; } catch { return body?.toString?.(); } })(),
      },
      printJobs: jobs.map((j: any) => j.status),
      resume: { status: resume.status, invoicePrinted: resume.body?.invoice_printed, sameSession: sid(resume) === a.token && a.token !== undefined },
    }).toEqual({
      a: A_STARTED_O1,
      invoice: { status: 200, contentType: expect.stringContaining('application/pdf'), isPdf: true, failure: null },
      printJobs: ['printing'], // F-03B: a generated PDF does not prove a print
      resume: { status: 200, invoicePrinted: true, sameSession: true },
    });
  });

  it('UX — completed, locked and takeover-eligible states are distinct in start answers and the Pack queue', async () => {
    const p = await labelledBatch();
    const a = await aStartsO1(p);
    const b = await open(p.B.token, p.batchId, p.o2.orderId);
    await lsu(p.B.token, p.o2.units[0], p.o2.orderId, sid(b)); // o2 packed
    const completed = await open(p.C.token, p.batchId, p.o2.orderId);
    const locked = await open(p.C.token, p.batchId, p.o1.orderId);
    const lockedQueue = await queue(p.C.token);
    await ageSession(p, p.o1.orderId, { activityMinutes: p.threshold + 1 });
    const eligible = await open(p.C.token, p.batchId, p.o1.orderId);
    const eligibleQueue = await queue(p.C.token);
    const holderQueue = await queue(p.A.token);
    const stateOf = (res: request.Response, orderId: string) =>
      res.status !== 200 ? `HTTP_${res.status}` :
        ((res.body?.orders ?? []).find((o: any) => o.lasyncro_order_id === orderId)?.session_state ?? 'ABSENT');
    expect({
      a: a.observed,
      completed: { status: completed.status, error: completed.body?.error, message: completed.body?.message },
      locked: held(locked), eligible: held(eligible),
      queue: {
        lockedForC: stateOf(lockedQueue, p.o1.orderId), eligibleForC: stateOf(eligibleQueue, p.o1.orderId),
        forHolder: stateOf(holderQueue, p.o1.orderId), packedOrderListed: stateOf(eligibleQueue, p.o2.orderId),
      },
    }).toEqual({
      a: A_STARTED_O1,
      completed: { status: 409, error: 'PACK_ORDER_ALREADY_PACKED', message: PACKED_MESSAGE },
      locked: { status: 409, error: 'PACK_SESSION_HELD_BY_OTHER', message: HELD_MESSAGE, takeover_eligible: false },
      eligible: { status: 409, error: 'PACK_SESSION_HELD_BY_OTHER', message: HELD_MESSAGE, takeover_eligible: true },
      queue: { lockedForC: 'held_by_other', eligibleForC: 'takeover_eligible', forHolder: 'mine', packedOrderListed: 'ABSENT' },
    });
  });
});

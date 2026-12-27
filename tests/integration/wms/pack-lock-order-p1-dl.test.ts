/**
 * SF-PACK-B2-1-P1-DL-CONTRACT-RED-001 — PACK-LOCK-ORDER-1 (decision contract r8 §L2.11), targeted RED.
 *
 * P1-DL: Pick, cancellation and release take `orders (sorted) FOR UPDATE → pick_batches FOR UPDATE`.
 * Pack takes `pick_batches FOR UPDATE` first and then, while still holding the batch, inserts rows
 * whose foreign keys reference `orders` (pack_order_sessions, pack_scan_log, barcode_print_jobs).
 * Each such INSERT takes FOR KEY SHARE on the order row and waits behind any `orders FOR UPDATE`
 * holder. When that holder then asks for the batch (as cancellation does), the cycle is a deadlock
 * (independent review oracle V14P: takeover 40P01).
 *
 * PACK-LOCK-ORDER-1 oracle (V14P-derived), proved with real PostgreSQL row locks, no sleeps:
 *   1. a holder transaction locks the order anchor(s) O FOR UPDATE and parks;
 *   2. the real Pack route is fired and observed as a lock waiter blocked by that holder
 *      (pg_blocking_pids), i.e. Pack waits on O;
 *   3. while Pack waits, a third transaction acquires the batch B FOR UPDATE NOWAIT — so Pack
 *      does not own B yet ("waits on O BEFORE obtaining B");
 *   4. the holder continues in the canonical order (O → B; for L4/L10 the real cancellation),
 *      commits, and the Pack outcome and side effects are asserted: no 40P01 anywhere.
 *
 * Every scenario logs one `[P1DL_OBSERVED]` line so actual RED can be separated from the
 * protective (outcome) assertions that already hold.
 *
 * L14 uses a real deadlock (session-row cycle, independent of the Pack lock order) and two real
 * PostgreSQL errors raised inside the route's own transaction (40001 via RAISE, 55P03 via a real
 * NOWAIT conflict). The pass-through wrappers below change nothing unless a test arms them.
 *
 * Mocked (fail-closed only): notification dispatch, Shopify fulfillment write-back, carrier label purchase.
 * Disposable DB only.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { systemQuery, withTenant } from '@lasyncro/backend-core/db.js';
import { getOrRotateOpenUsagePeriod } from 'api-src/api/billing/usagePeriod.service';
import { unwindCancelledOrder } from 'api-src/services/wms/cancellationUnwind.service';
import { resolvePickRecoveryThresholdMinutes } from 'api-src/services/wms/pickAssignment.service';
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

// L14 only: run real SQL inside the route's own transaction, then continue unchanged.
let mockInjectStart: null | ((trx: any) => Promise<void>) = null;
let mockInjectScan: null | ((trx: any) => Promise<void>) = null;
jest.mock('api-src/services/wms/packOrderSession.service', () => {
  const actual = jest.requireActual('api-src/services/wms/packOrderSession.service');
  return {
    ...actual,
    startPackOrderSession: async (trx: any, input: any) => {
      if (mockInjectStart) await mockInjectStart(trx);
      return actual.startPackOrderSession(trx, input);
    },
  };
});
jest.mock('api-src/services/wms/packScan.service', () => {
  const actual = jest.requireActual('api-src/services/wms/packScan.service');
  return {
    ...actual,
    confirmPackScan: async (trx: any, ...rest: any[]) => {
      if (mockInjectScan) await mockInjectScan(trx);
      return actual.confirmPackScan(trx, ...rest);
    },
  };
});

jest.setTimeout(300_000);
afterAll(async () => { await db.destroy(); });
afterEach(() => { mockInjectStart = null; mockInjectScan = null; });

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const rootOf = (fx: Fx) => `WH-${fx.shop.shopId}-ROOT`;
const USED = 10;
const send = (req: request.Test) => new Promise<request.Response>((resolve, reject) =>
  req.end((err, res) => (err && !res ? reject(err) : resolve(res))));

// ── fixtures ────────────────────────────────────────────────────────────────

async function setCommercial(shopId: number): Promise<number> {
  return withTenant(shopId, async (trx) => {
    const sub = { tier: 'core', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: 'cus_p1dl_fixture',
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
  fx: Fx; shopId: number; batchId: string; orders: string[]; periodId: number; threshold: number; barcode: string;
  A: Member; B: Member; picker: Member; pickGen: string;
}

/** `count` generic single-unit orders, released, Picked at the root; Pick-completed unless told otherwise. */
async function genericBatch(count: number, opts: { pickComplete?: boolean; fx?: Fx } = {}): Promise<G> {
  const fx = opts.fx ?? await fixture();
  const shopId = fx.shop.shopId;
  const periodId = await setCommercial(shopId);
  const v = fx.variants[0];
  const orders: string[] = [];
  for (let i = 0; i < count; i++) orders.push(await seedOrder(shopId, v, 1));
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: orders, exclusive: true });
  expect({ status: rel.status, body: rel.body }).toMatchObject({ status: 201 });
  const batchId = rel.body.pick_batch_id as string;
  const picker = await createMember(shopId, 'p1dl-picker');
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
  if (opts.pickComplete !== false) expect((await complete(picker.token, batchId, pickGen)).status).toBe(200);
  const threshold = await withTenant(shopId, (trx) => resolvePickRecoveryThresholdMinutes(trx, shopId, batchId));
  const row = await withTenant(shopId, (trx) => trx('variants').where({ shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id }).first('barcode'));
  expect(row?.barcode).toBeTruthy();
  return { fx, shopId, batchId, orders, periodId, threshold, barcode: row.barcode, A: fx.A, B: fx.B, picker, pickGen };
}

/** The exact pre-r5 legacy shape (SF-PACK-B2-1 V11): batch claimed by A, members packing, no session rows. */
async function makeLegacy(g: G) {
  await withTenant(g.shopId, async (trx) => {
    const now = new Date();
    await trx('pick_batches').where({ shop_id: g.shopId, pick_batch_id: g.batchId })
      .update({ status: 'packing', packed_by: g.A.userId, pack_claimed_at: now, pack_last_activity_at: now, updated_at: now });
    await trx('order_warehouse_status').whereIn('lasyncro_order_id', g.orders).update({ status: 'packing', status_updated_at: now, updated_at: now });
  });
}

interface LOrder { orderId: string; units: string[] }
interface L { fx: Fx; shopId: number; batchId: string; periodId: number; A: Member; o1: LOrder; o2: LOrder }

/** o1 (2 labelled units) and o2 (1 labelled unit), Picked by exact LSU and Pick-completed (B2-1 fixture shape). */
async function labelledBatch(): Promise<L> {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  const periodId = await setCommercial(shopId);
  const picker = await createMember(shopId, 'p1dl-lsu-picker');
  const v = fx.variants[0];
  const bin = `P1DL-${crypto.randomBytes(3).toString('hex')}`;
  const shelf = await withTenant(shopId, async (trx) => {
    const rootRow = await trx('warehouse_locations').where({ shop_id: shopId, location_code: rootOf(fx) }).first('warehouse_id');
    await trx('warehouse_locations').insert({
      shop_id: shopId, warehouse_id: rootRow.warehouse_id, location_code: bin, type: 'bin', zone_type: 'pick', active: true, parent_location_code: rootOf(fx),
    });
    expect(await trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id, location_code: rootOf(fx) })
      .where('available_quantity', '>=', 3)
      .update({ on_hand_quantity: trx.raw('on_hand_quantity - 3'), available_quantity: trx.raw('available_quantity - 3') })).toBe(1);
    await trx('inventory_truth').insert({
      shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id, location_code: bin, on_hand_quantity: 3,
      reserved_quantity: 0, committed_quantity: 0, available_quantity: 3, last_evaluated_at: new Date(),
    });
    const [supplier] = await trx('suppliers').insert({ shop_id: shopId, name: `P1DL ${crypto.randomUUID()}` }).returning('id');
    const [po] = await trx('purchase_orders').insert({ shop_id: shopId, supplier_id: supplier.id }).returning('id');
    const [job] = await trx('receive_jobs').insert({ shop_id: shopId, po_id: po.id }).returning('receive_job_id');
    const [line] = await trx('receive_job_lines')
      .insert({ shop_id: shopId, receive_job_id: job.receive_job_id, lasyncro_variant_id: v.lasyncro_variant_id, quantity_expected: 3 })
      .returning('receive_job_line_id');
    for (let i = 1; i <= 3; i++) {
      await trx('inventory_units').insert({
        shop_id: shopId, lasyncro_unit_id: `LSU-${crypto.randomBytes(4).toString('hex')}`, lasyncro_variant_id: v.lasyncro_variant_id,
        receive_job_line_id: line.receive_job_line_id, receive_sequence: i, status: 'stowed', current_location_code: bin, label_printed_at: new Date(),
      });
    }
    return (await trx('inventory_units').where({ shop_id: shopId, receive_job_line_id: line.receive_job_line_id }).orderBy('id').pluck('lasyncro_unit_id')) as string[];
  });
  const o1 = await seedOrder(shopId, v, 2);
  const o2 = await seedOrder(shopId, v, 1);
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: [o1, o2], exclusive: true });
  expect({ status: rel.status, body: rel.body }).toMatchObject({ status: 201 });
  const batchId = rel.body.pick_batch_id as string;
  const allocs = await withTenant(shopId, (trx) => trx('pick_reservation_allocations as pra')
    .join('order_line_items as oli', 'oli.lasyncro_line_item_id', 'pra.lasyncro_line_item_id')
    .where({ 'pra.shop_id': shopId, 'pra.pick_batch_id': batchId }).orderBy('pra.allocation_id').select('pra.*', 'oli.lasyncro_order_id'));
  const gen = (await claim(picker.token, batchId)).body.pick_claim_generation;
  const byOrder = new Map<string, string[]>([[o1, []], [o2, []]]);
  let next = 0;
  for (const orderId of [o1, o2]) {
    for (const a of allocs.filter((x: any) => x.lasyncro_order_id === orderId)) {
      const qty = Number(a.quantity);
      const ids = shelf.slice(next, next + qty);
      next += qty;
      const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(picker.token)).send({
        pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
        reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: qty, lasyncro_unit_ids: ids, pick_claim_generation: gen,
      });
      expect({ status: pick.status, body: pick.body }).toMatchObject({ status: 201 });
      byOrder.get(orderId)!.push(...ids);
    }
  }
  expect(next).toBe(3);
  expect((await complete(picker.token, batchId, gen)).status).toBe(200);
  return { fx, shopId, batchId, periodId, A: fx.A, o1: { orderId: o1, units: byOrder.get(o1)! }, o2: { orderId: o2, units: byOrder.get(o2)! } };
}

interface D { fx: Fx; shopId: number; batchId: string; periodId: number; barcode: string; healthy: string; short: string; shortLine: string }

/** r7 shape: a healthy 1-unit order and a 3-unit order short-picked at 2 (authorization_required). */
async function deficitBatch(): Promise<D> {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  const periodId = await setCommercial(shopId);
  const v = fx.variants[0];
  const healthy = await seedOrder(shopId, v, 1);
  const short = await seedOrder(shopId, v, 3);
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: [healthy, short], exclusive: true });
  expect({ status: rel.status, body: rel.body }).toMatchObject({ status: 201 });
  const batchId = rel.body.pick_batch_id as string;
  const allocs = await withTenant(shopId, (trx) => trx('pick_reservation_allocations as pra')
    .join('order_line_items as oli', 'oli.lasyncro_line_item_id', 'pra.lasyncro_line_item_id')
    .where({ 'pra.shop_id': shopId, 'pra.pick_batch_id': batchId }).select('pra.*', 'oli.lasyncro_order_id'));
  const gen = (await claim(fx.A.token, batchId)).body.pick_claim_generation;
  const ah = allocs.find((x: any) => x.lasyncro_order_id === healthy);
  const as = allocs.find((x: any) => x.lasyncro_order_id === short);
  const row = await withTenant(shopId, (trx) => trx('variants').where({ shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id }).first('barcode'));
  expect(row?.barcode).toBeTruthy();
  const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(fx.A.token)).send({
    pick_batch_id: batchId, lasyncro_line_item_id: ah.lasyncro_line_item_id, lasyncro_variant_id: ah.lasyncro_variant_id,
    reservation_allocation_id: ah.allocation_id, location_code: ah.location_code, quantity_confirmed: Number(ah.quantity), pick_claim_generation: gen,
  });
  expect({ status: pick.status, body: pick.body }).toMatchObject({ status: 201 });
  const ex = await request(app).post(`/api/v1/wms/batch/${batchId}/exception`).set(bearer(fx.A.token)).send({
    lasyncro_line_item_id: as.lasyncro_line_item_id, lasyncro_variant_id: as.lasyncro_variant_id, reservation_allocation_id: as.allocation_id,
    location_code: as.location_code, exception_type: 'short_pick', stage: 'pick', quantity_required: Number(as.quantity), quantity_found: 2,
    device_event_id: crypto.randomUUID(), pick_claim_generation: gen, scanned_product_value: row.barcode,
  });
  expect({ status: ex.status, body: ex.body }).toMatchObject({ status: 201 });
  expect((await complete(fx.A.token, batchId, gen)).status).toBe(200);
  return { fx, shopId, batchId, periodId, barcode: row.barcode, healthy, short, shortLine: as.lasyncro_line_item_id };
}

async function ensureProblemBin(shopId: number) {
  await withTenant(shopId, async (trx) => {
    const s = await trx('shop_wms_settings').where({ shop_id: shopId }).first('problem_bin_location');
    if (s?.problem_bin_location) return;
    const w = await trx('warehouses').where({ shop_id: shopId, is_default: true }).first('warehouse_id', 'root_location_code');
    const prob = `P1DL-PROB-${shopId}`;
    await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: w.warehouse_id, location_code: prob, type: 'bin', parent_location_code: w.root_location_code, active: true, zone_type: 'problem' });
    await trx('shop_wms_settings').where({ shop_id: shopId }).update({ problem_bin_location: prob, updated_at: trx.fn.now() });
  });
}

// ── routes (real controller) ────────────────────────────────────────────────

const orderPath = (batchId: string, orderId: string) => `/api/v1/wms/batch/${batchId}/pack/orders/${orderId}`;
const open = (token: string, batchId: string, orderId: string) =>
  send(request(app).post(`${orderPath(batchId, orderId)}/open`).set(bearer(token)).send({}));
const takeover = (token: string, batchId: string, orderId: string, expected: unknown) =>
  send(request(app).post(`${orderPath(batchId, orderId)}/takeover`).set(bearer(token)).send({ expected_session_id: expected, reason: 'P1-DL idle takeover' }));
const custodyAck = (token: string, batchId: string, orderId: string, sessionId: unknown) =>
  send(request(app).post(`${orderPath(batchId, orderId)}/custody-ack`).set(bearer(token)).send({ pack_session_id: sessionId }));
const productScan = (token: string, batchId: string, orderId: string, barcode: string, quantity: number, sessionId: unknown) =>
  send(request(app).post('/api/v1/wms/pack/scan').set(bearer(token)).send({
    pick_batch_id: batchId, lasyncro_order_id: orderId, quantity_confirmed: quantity, scanned_value: barcode,
    client_event_id: crypto.randomUUID(), pack_session_id: sessionId,
  }));
const lsu = (token: string, unit: string, orderId: string, sessionId?: string) =>
  send(request(app).post('/api/v1/wms/pack/free-scan').set(bearer(token)).send({
    scanned_value: unit, expected_lasyncro_order_id: orderId, ...(sessionId !== undefined ? { pack_session_id: sessionId } : {}),
  }));
const packComplete = (token: string, batchId: string) =>
  send(request(app).post(`/api/v1/wms/batch/${batchId}/pack-complete`).set(bearer(token)).send({}));
const raise = (token: string, d: D, sessionId: unknown) =>
  send(request(app).post('/api/v1/wms/pack/decision-request').set(bearer(token)).send({
    pick_batch_id: d.batchId, lasyncro_order_id: d.short, lasyncro_line_item_id: d.shortLine,
    exception_type: 'short_pick', question: 'ship_partial', pack_session_id: sessionId,
  }));
const resolveDecision = (d: D, requestId: string) =>
  send(request(app).post(`/api/v1/wms/pack/decision-request/${requestId}/resolve`).set(bearer(d.fx.shop.ownerToken))
    .send({ status: 'approved', partial_shipment: true, note: 'P1-DL ship picked' }));

const r = (res: request.Response | string) => (typeof res === 'string' ? res : { status: res.status, error: res.body?.error });
const sid = (res: request.Response): string | undefined => res.body?.pack_session?.id;

// ── state ───────────────────────────────────────────────────────────────────

async function sessionRows(shopId: number, who: Record<number, string>, orderId?: string) {
  const rows = await withTenant(shopId, (trx) => trx('pack_order_sessions').where({ shop_id: shopId })
    .modify((q) => { if (orderId) q.where({ lasyncro_order_id: orderId }); })
    .orderBy([{ column: 'lasyncro_order_id' }, { column: 'generation' }])
    .select('lasyncro_order_id', 'generation', 'operator_id', 'status', 'origin', 'custody_ack_required'));
  return rows.map((s: any) => `${s.generation}:${who[s.operator_id] ?? s.operator_id}:${s.status}:${s.origin}${s.custody_ack_required ? ':custody' : ''}`);
}

async function state(shopId: number, batchId: string, periodId: number, orders: string[]) {
  return withTenant(shopId, async (trx) => {
    const ows = await trx('order_warehouse_status').whereIn('lasyncro_order_id', orders).select('lasyncro_order_id', 'status');
    const count = async (table: string, where: Record<string, unknown>) => Number((await trx(table).where(where).count('* as c'))[0].c);
    return {
      batch: (await trx('pick_batches').where({ shop_id: shopId, pick_batch_id: batchId }).first('status'))?.status,
      ows: orders.map((o) => ows.find((x: any) => x.lasyncro_order_id === o)?.status ?? null),
      packScans: await Promise.all(orders.map((o) => count('pack_scan_log', { shop_id: shopId, lasyncro_order_id: o }))),
      invoiceJobs: await Promise.all(orders.map((o) => count('barcode_print_jobs', { shop_id: shopId, lasyncro_order_id: o, label_type: 'invoice' }))),
      sessions: await count('pack_order_sessions', { shop_id: shopId }),
      usage: Number((await trx('shop_usage_metrics').where({ id: periodId, shop_id: shopId }).first('shipped_orders'))?.shipped_orders),
      billingEvents: Number((await trx('domain_events').where({ shop_id: shopId }).where('event_type', 'like', 'billing/%').count('* as c'))[0].c),
      packedUnits: await count('inventory_units', { shop_id: shopId, status: 'packed' }),
    };
  });
}

// ── PACK-LOCK-ORDER-1 oracle (V14P-derived real overlap) ─────────────────────

const lockBatchSql = 'SELECT status FROM pick_batches WHERE shop_id = ? AND pick_batch_id = ? FOR UPDATE';

/** Lock waiters whose blockers are only the holder (or waiters already queued behind it on the same anchors). */
async function waitersBehind(holderPid: number, queued: Set<number>) {
  // Catalog read only: explicit tenant-guard bypass (pg_stat_activity / pg_locks are not tenant rows).
  const res = await systemQuery(db.raw(`SELECT a.pid, pg_blocking_pids(a.pid) AS blockers,
      left(regexp_replace(a.query, '\\s+', ' ', 'g'), 90) AS q,
      (SELECT string_agg(DISTINCT l.locktype || COALESCE(':' || l.relation::regclass::text, ''), ',')
         FROM pg_locks l WHERE l.pid = a.pid AND NOT l.granted) AS waiting_on
    FROM pg_stat_activity a
    WHERE a.datname = current_database() AND a.wait_event_type = 'Lock'`));
  return (res.rows as any[]).filter((w) => !queued.has(w.pid) && w.blockers.length > 0
    && w.blockers.every((b: number) => b === holderPid || queued.has(b)));
}

async function untilWaiter(holderPid: number, queued: Set<number>, settled: () => boolean) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const found = await waitersBehind(holderPid, queued);
    if (found.length > 0) return found[0];
    if (settled()) return null;
    await new Promise((res) => setImmediate(res));
  }
  return null;
}

const bounded = <X>(x: Promise<X>) => Promise.race([x, new Promise<string>((res) => setTimeout(() => res('TIMEOUT_60S'), 60_000))]);
const pgCode = (e: any) => `ERR:${e?.code ?? e?.message}`;

interface Probe<T> {
  shopId: number; batchId: string; anchors: string[];
  /** Fired before Pack and observed queued behind the holder first (L11: real Pick completion). */
  prior?: () => Promise<unknown>;
  fire: () => Promise<T>;
  /** Holder continuation after release, still in its transaction. Default: the canonical O → B step. */
  then?: (trx: any) => Promise<void>;
  projection?: boolean;
}

async function anchorProbe<T>(p: Probe<T>) {
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  let locked!: (pid: number) => void;
  const isLocked = new Promise<number>((res) => { locked = res; });
  const holder = withTenant(p.shopId, async (trx: any) => {
    if (p.projection) await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    const pid = Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    await trx('orders').where({ shop_id: p.shopId }).whereIn('lasyncro_order_id', p.anchors)
      .orderBy('lasyncro_order_id', 'asc').forUpdate().select('lasyncro_order_id');
    locked(pid);
    await gate;
    if (p.then) await p.then(trx);
    else await trx.raw(lockBatchSql, [p.shopId, p.batchId]);
  }).then(() => 'OK', pgCode);
  const holderPid = await isLocked;

  const queued = new Set<number>();
  let priorP: Promise<unknown> | null = null;
  let priorQueued = false;
  let packP: Promise<T> = Promise.resolve(undefined as unknown as T);
  let waiter: any = null;
  let batchLockableWhilePackWaits = 'NOT_PROBED_PACK_DID_NOT_WAIT';
  try {
    if (p.prior) {
      let priorDone = false;
      priorP = p.prior().finally(() => { priorDone = true; });
      const w = await untilWaiter(holderPid, queued, () => priorDone);
      if (w) { queued.add(w.pid); priorQueued = true; }
    }
    let settled = false;
    packP = p.fire().finally(() => { settled = true; });
    waiter = await untilWaiter(holderPid, queued, () => settled);
    if (waiter) {
      batchLockableWhilePackWaits = await withTenant(p.shopId, (trx: any) =>
        trx.raw(`${lockBatchSql} NOWAIT`, [p.shopId, p.batchId])).then(() => 'ACQUIRED', pgCode);
    }
  } finally {
    release(); // never leave the anchor holder parked, even if the probe itself fails
  }
  const [holderOutcome, pack, prior] = await Promise.all([
    bounded(holder), bounded(packP.catch((e: any) => pgCode(e))), priorP ? bounded(priorP) : Promise.resolve(null),
  ]);
  const packText = typeof pack === 'string' ? pack : JSON.stringify((pack as any)?.body ?? pack);
  const deadlock = holderOutcome === 'ERR:40P01' || /40P01|deadlock/i.test(packText);
  return {
    oracle: { packWaitsOnOrderAnchor: !!waiter, batchLockableWhilePackWaits, deadlock, holder: holderOutcome },
    detail: { waiterQuery: waiter?.q ?? null, waitingOn: waiter?.waiting_on ?? null, priorQueued, packSettledWithoutWaiting: !waiter },
    pack: pack as T | string, prior,
  };
}

const CONTRACT_ORACLE = { packWaitsOnOrderAnchor: true, batchLockableWhilePackWaits: 'ACQUIRED', deadlock: false, holder: 'OK' };

function observe(id: string, value: unknown) {
  console.info('[P1DL_OBSERVED]', id, JSON.stringify(value));
}

/** Real canonical cancellation inside the holder transaction (order anchor already held). */
const cancelInHolder = (shopId: number, orderId: string) => async (trx: any) => {
  await trx('order_fulfillment_status').where({ lasyncro_order_id: orderId }).update({ status: 'cancelled', status_updated_at: new Date() });
  await unwindCancelledOrder(trx, shopId, orderId);
};

// ─────────────────────────────────────────────────────────────────────────────

describe('PACK-LOCK-ORDER-1 — Pack acquires order anchors before the batch lock (P1-DL)', () => {
  it('E0 — premise: Pack-written tables whose foreign keys take FOR KEY SHARE on orders (catalog evidence)', async () => {
    const res = await systemQuery(db.raw(`SELECT DISTINCT c.conrelid::regclass::text AS tbl
      FROM pg_constraint c WHERE c.contype = 'f' AND c.confrelid = 'orders'::regclass
        AND c.conrelid::regclass::text IN ('pack_order_sessions','pack_scan_log','barcode_print_jobs','order_warehouse_status',
          'order_line_item_warehouse_status','pack_decision_requests','operator_audit_log','alerts','domain_events','pick_exceptions')
      ORDER BY 1`));
    const edges = res.rows.map((x: any) => x.tbl);
    observe('E0', { fkEdgesIntoOrders: edges });
    expect(edges).toEqual(expect.arrayContaining(['barcode_print_jobs', 'pack_order_sessions', 'pack_scan_log']));
  });

  it('L1 — takeover waits on the order anchor before the batch; no deadlock with a canonical O → B holder', async () => {
    const g = await genericBatch(2);
    const a = await open(g.A.token, g.batchId, g.orders[0]);
    expect(a.status).toBe(200);
    await withTenant(g.shopId, (trx) => trx('pack_order_sessions').where({ shop_id: g.shopId, lasyncro_order_id: g.orders[0], status: 'active' })
      .update({ last_activity_at: trx.raw(`now() - (? * interval '1 minute')`, [g.threshold + 1]) }));
    const probe = await anchorProbe({ shopId: g.shopId, batchId: g.batchId, anchors: [g.orders[0]], fire: () => takeover(g.B.token, g.batchId, g.orders[0], sid(a)) });
    const who = { [g.A.userId]: 'A', [g.B.userId]: 'B' };
    const observed = { ...probe.oracle, takeover: r(probe.pack as any), sessions: await sessionRows(g.shopId, who, g.orders[0]) };
    observe('L1', { ...observed, ...probe.detail });
    expect(observed).toEqual({
      ...CONTRACT_ORACLE, takeover: { status: 200, error: undefined },
      sessions: ['1:A:superseded:start', '2:B:active:takeover:custody'],
    });
  });

  it('L2 — new session start waits on the order anchor before the batch; activation commits exactly once', async () => {
    const g = await genericBatch(2);
    const probe = await anchorProbe({ shopId: g.shopId, batchId: g.batchId, anchors: [g.orders[0]], fire: () => open(g.A.token, g.batchId, g.orders[0]) });
    const s = await state(g.shopId, g.batchId, g.periodId, g.orders);
    const opened = probe.pack as any;
    const observed = { ...probe.oracle, open: r(opened), generation: opened?.body?.pack_session?.generation, batch: s.batch, ows: s.ows, invoiceJobs: s.invoiceJobs, sessions: s.sessions };
    observe('L2', { ...observed, ...probe.detail });
    expect(observed).toEqual({
      ...CONTRACT_ORACLE, open: { status: 200, error: undefined }, generation: 1,
      batch: 'packing', ows: ['packing', 'picked'], invoiceJobs: [1, 0], sessions: 1,
    });
  });

  it('L3 — approval resume activates the order and its invoice job only after the order anchor, before the batch', async () => {
    const d = await deficitBatch();
    const opened = await open(d.fx.A.token, d.batchId, d.short);
    expect({ status: opened.status, decisionOnly: opened.body?.decision_only }).toEqual({ status: 200, decisionOnly: true });
    const raised = await raise(d.fx.A.token, d, sid(opened));
    expect(raised.status).toBe(201);
    expect((await resolveDecision(d, raised.body.request.id)).status).toBe(200);
    const before = await state(d.shopId, d.batchId, d.periodId, [d.healthy, d.short]);
    const probe = await anchorProbe({ shopId: d.shopId, batchId: d.batchId, anchors: [d.short], fire: () => open(d.fx.A.token, d.batchId, d.short) });
    const s = await state(d.shopId, d.batchId, d.periodId, [d.healthy, d.short]);
    const res = probe.pack as any;
    const observed = {
      ...probe.oracle, resume: r(res), resumed: res?.body?.resumed, decisionOnly: res?.body?.decision_only,
      before: { batch: before.batch, ows: before.ows, invoiceJobs: before.invoiceJobs },
      after: { batch: s.batch, ows: s.ows, invoiceJobs: s.invoiceJobs, usage: s.usage },
    };
    observe('L3', { ...observed, ...probe.detail });
    expect(observed).toEqual({
      ...CONTRACT_ORACLE, resume: { status: 200, error: undefined }, resumed: true, decisionOnly: false,
      before: { batch: 'pick_complete', ows: ['picked', 'picked'], invoiceJobs: [0, 0] },
      after: { batch: 'packing', ows: ['picked', 'packing'], invoiceJobs: [0, 1], usage: USED },
    });
  });

  it('L4 — multi-order legacy conversion anchors every member (sorted) before the batch; a member cancelled while Pack waits is revalidated out', async () => {
    const g = await genericBatch(3);
    await makeLegacy(g);
    await ensureProblemBin(g.shopId);
    const sorted = [...g.orders].sort();
    const [requested, cancelled, third] = sorted;
    const probe = await anchorProbe({
      shopId: g.shopId, batchId: g.batchId, anchors: [cancelled], projection: true,
      fire: () => open(g.A.token, g.batchId, requested),
      then: cancelInHolder(g.shopId, cancelled),
    });
    const res = probe.pack as any;
    const who = { [g.A.userId]: 'A' };
    const observed = {
      ...probe.oracle, open: r(res), resumed: res?.body?.resumed,
      sessions: { requested: await sessionRows(g.shopId, who, requested), cancelled: await sessionRows(g.shopId, who, cancelled), third: await sessionRows(g.shopId, who, third) },
      cancelledOws: (await state(g.shopId, g.batchId, g.periodId, [cancelled])).ows[0],
    };
    observe('L4', { ...observed, ...probe.detail });
    expect(observed).toEqual({
      ...CONTRACT_ORACLE, open: { status: 200, error: undefined }, resumed: true,
      sessions: { requested: ['1:A:active:legacy_conversion'], cancelled: [], third: ['1:A:active:legacy_conversion'] },
      cancelledOws: 'cancelled',
    });
  });

  it('L5 — generic Pack scan waits on the order anchor before the batch; the final scan closes and meters exactly once', async () => {
    const g = await genericBatch(2);
    const a = await open(g.A.token, g.batchId, g.orders[0]);
    expect(a.status).toBe(200);
    const probe = await anchorProbe({ shopId: g.shopId, batchId: g.batchId, anchors: [g.orders[0]], fire: () => productScan(g.A.token, g.batchId, g.orders[0], g.barcode, 1, sid(a)) });
    const s = await state(g.shopId, g.batchId, g.periodId, g.orders);
    const res = probe.pack as any;
    const observed = { ...probe.oracle, scan: r(res), packed: res?.body?.order_packed, ows: s.ows, packScans: s.packScans, usage: s.usage, batch: s.batch };
    observe('L5', { ...observed, ...probe.detail });
    expect(observed).toEqual({
      ...CONTRACT_ORACLE, scan: { status: 201, error: undefined }, packed: true,
      ows: ['packed', 'picked'], packScans: [1, 0], usage: USED + 1, batch: 'packing',
    });
  });

  it('L6 — first scan on a pick_complete batch activates order and batch only after the order anchor, before the batch', async () => {
    const d = await deficitBatch();
    const opened = await open(d.fx.A.token, d.batchId, d.short);
    const raised = await raise(d.fx.A.token, d, sid(opened));
    expect(raised.status).toBe(201);
    expect((await resolveDecision(d, raised.body.request.id)).status).toBe(200);
    const probe = await anchorProbe({ shopId: d.shopId, batchId: d.batchId, anchors: [d.short], fire: () => productScan(d.fx.A.token, d.batchId, d.short, d.barcode, 1, sid(opened)) });
    const s = await state(d.shopId, d.batchId, d.periodId, [d.healthy, d.short]);
    const res = probe.pack as any;
    const observed = { ...probe.oracle, scan: r(res), packed: res?.body?.order_packed, batch: s.batch, ows: s.ows, invoiceJobs: s.invoiceJobs, packScans: s.packScans, usage: s.usage };
    observe('L6', { ...observed, ...probe.detail });
    expect(observed).toEqual({
      ...CONTRACT_ORACLE, scan: { status: 201, error: undefined }, packed: false,
      batch: 'packing', ows: ['picked', 'packing'], invoiceJobs: [0, 1], packScans: [0, 1], usage: USED,
    });
  });

  it('L7 — LSU scan with an existing session resolves the order, waits on its anchor before the batch, and records exactly one unit', async () => {
    const l = await labelledBatch();
    const a = await open(l.A.token, l.batchId, l.o1.orderId);
    expect(a.status).toBe(200);
    const probe = await anchorProbe({ shopId: l.shopId, batchId: l.batchId, anchors: [l.o1.orderId], fire: () => lsu(l.A.token, l.o1.units[0], l.o1.orderId, sid(a)) });
    const s = await state(l.shopId, l.batchId, l.periodId, [l.o1.orderId, l.o2.orderId]);
    const res = probe.pack as any;
    const observed = { ...probe.oracle, scan: r(res), packed: res?.body?.order_packed, packScans: s.packScans, packedUnits: s.packedUnits, ows: s.ows, usage: s.usage };
    observe('L7', { ...observed, ...probe.detail });
    expect(observed).toEqual({
      ...CONTRACT_ORACLE, scan: { status: 200, error: undefined }, packed: false,
      packScans: [1, 0], packedUnits: 1, ows: ['packing', 'picked'], usage: USED,
    });
  });

  it('L8 — LSU atomic start-by-scan (no session) resolves the order before the batch lock; start, scan, closure and B1 meter commit once', async () => {
    const l = await labelledBatch();
    const probe = await anchorProbe({ shopId: l.shopId, batchId: l.batchId, anchors: [l.o2.orderId], fire: () => lsu(l.A.token, l.o2.units[0], l.o2.orderId) });
    const s = await state(l.shopId, l.batchId, l.periodId, [l.o1.orderId, l.o2.orderId]);
    const res = probe.pack as any;
    const who = { [l.A.userId]: 'A' };
    const observed = {
      ...probe.oracle, scan: r(res), packed: res?.body?.order_packed,
      sessions: await sessionRows(l.shopId, who, l.o2.orderId), ows: s.ows, packScans: s.packScans, usage: s.usage, batch: s.batch,
    };
    observe('L8', { ...observed, ...probe.detail });
    expect(observed).toEqual({
      ...CONTRACT_ORACLE, scan: { status: 200, error: undefined }, packed: true,
      sessions: ['1:A:closed:start'], ows: ['picked', 'packed'], packScans: [0, 1], usage: USED + 1, batch: 'packing',
    });
  });

  it('L9 — pack-complete on a legacy batch: its conversion anchors all members before the batch; existing refusal unchanged, never meters', async () => {
    const g = await genericBatch(2);
    await makeLegacy(g);
    const sorted = [...g.orders].sort();
    const probe = await anchorProbe({ shopId: g.shopId, batchId: g.batchId, anchors: [sorted[1]], fire: () => packComplete(g.A.token, g.batchId) });
    const s = await state(g.shopId, g.batchId, g.periodId, g.orders);
    const who = { [g.A.userId]: 'A' };
    const observed = { ...probe.oracle, complete: r(probe.pack as any), sessions: await sessionRows(g.shopId, who), batch: s.batch, usage: s.usage, billingEvents: s.billingEvents };
    observe('L9', { ...observed, ...probe.detail });
    expect(observed).toEqual({
      ...CONTRACT_ORACLE, complete: { status: 409, error: 'BATCH_PACKING_INCOMPLETE' },
      sessions: ['1:A:active:legacy_conversion', '1:A:active:legacy_conversion'], batch: 'packing', usage: USED, billingEvents: 0,
    });
  });

  it('L10 — cancellation committing while the final scan waits: no deadlock; the scan is refused with no evidence, closure or meter', async () => {
    const g = await genericBatch(2);
    const a = await open(g.A.token, g.batchId, g.orders[0]);
    expect(a.status).toBe(200);
    await ensureProblemBin(g.shopId);
    const before = await state(g.shopId, g.batchId, g.periodId, g.orders);
    const probe = await anchorProbe({
      shopId: g.shopId, batchId: g.batchId, anchors: [g.orders[0]], projection: true,
      fire: () => productScan(g.A.token, g.batchId, g.orders[0], g.barcode, 1, sid(a)),
      then: cancelInHolder(g.shopId, g.orders[0]),
    });
    const s = await state(g.shopId, g.batchId, g.periodId, g.orders);
    const res = probe.pack as any;
    const observed = {
      ...probe.oracle, scanRefused: typeof res !== 'string' && res.status >= 400 && res.status < 500,
      ows: s.ows, packScans: s.packScans, usage: s.usage, billingEvents: s.billingEvents,
    };
    observe('L10', { ...observed, scan: r(res), ...probe.detail });
    expect(observed).toEqual({
      ...CONTRACT_ORACLE, scanRefused: true,
      ows: ['cancelled', 'picked'], packScans: before.packScans, usage: USED, billingEvents: before.billingEvents,
    });
  });

  it('L11 — Pack start while Pick completion holds the member anchors: Pack queues on the anchor, never ahead of Pick on the batch', async () => {
    const g = await genericBatch(2, { pickComplete: false });
    const probe = await anchorProbe({
      shopId: g.shopId, batchId: g.batchId, anchors: g.orders,
      prior: () => send(request(app).post(`/api/v1/wms/batch/${g.batchId}/pick-complete`).set(bearer(g.picker.token)).send({ pick_claim_generation: g.pickGen })),
      fire: () => open(g.A.token, g.batchId, g.orders[0]),
      then: async () => { /* Pick completion takes the batch itself once the anchors are free */ },
    });
    const res = probe.pack as any;
    const pick = probe.prior as any;
    const s = await state(g.shopId, g.batchId, g.periodId, g.orders);
    const startOk = res?.status === 200;
    const observed = {
      ...probe.oracle, priorQueued: probe.detail.priorQueued, pick: r(pick),
      packOutcomeConsistent: startOk
        ? s.batch === 'packing' && s.ows[0] === 'packing' && s.sessions === 1
        : res?.status === 409 && ['PACK_ORDER_NOT_STARTABLE', 'PACK_RETRYABLE_CONFLICT'].includes(res?.body?.error) && s.sessions === 0 && s.batch === 'pick_complete',
    };
    observe('L11', { ...observed, open: r(res), state: s, ...probe.detail });
    expect(observed).toEqual({ ...CONTRACT_ORACLE, priorQueued: true, pick: { status: 200, error: undefined }, packOutcomeConsistent: true });
  });

  it('L12a — tenant isolation: another tenant never waits on, locks, or learns about a foreign order anchor (protective)', async () => {
    const y = await genericBatch(2);
    const ya = await open(y.A.token, y.batchId, y.orders[0]);
    expect(ya.status).toBe(200);
    const x = await genericBatch(1);
    const yBefore = await state(y.shopId, y.batchId, y.periodId, y.orders);
    const probe = await anchorProbe({
      shopId: y.shopId, batchId: y.batchId, anchors: [y.orders[0]],
      fire: async () => [
        await open(x.A.token, y.batchId, y.orders[0]),
        await productScan(x.A.token, y.batchId, y.orders[0], y.barcode, 1, sid(ya)),
        await takeover(x.A.token, y.batchId, y.orders[0], sid(ya)),
      ],
    });
    const xs = probe.pack as request.Response[];
    const observed = {
      foreignWaited: probe.oracle.packWaitsOnOrderAnchor, deadlock: probe.oracle.deadlock, holder: probe.oracle.holder,
      foreign: Array.isArray(xs) ? xs.map((z) => z.status) : xs,
      yState: await state(y.shopId, y.batchId, y.periodId, y.orders),
      xSessions: (await state(x.shopId, x.batchId, x.periodId, x.orders)).sessions,
    };
    observe('L12a', { ...observed, ...probe.detail });
    expect(observed).toEqual({ foreignWaited: false, deadlock: false, holder: 'OK', foreign: [404, 404, 404], yState: yBefore, xSessions: 0 });
  });

  it('L12b — a stale-generation scan waits on the order anchor before the batch and is still fenced with no side effect', async () => {
    const g = await genericBatch(2);
    const a = await open(g.A.token, g.batchId, g.orders[0]);
    await withTenant(g.shopId, (trx) => trx('pack_order_sessions').where({ shop_id: g.shopId, lasyncro_order_id: g.orders[0], status: 'active' })
      .update({ last_activity_at: trx.raw(`now() - (? * interval '1 minute')`, [g.threshold + 1]) }));
    const b = await takeover(g.B.token, g.batchId, g.orders[0], sid(a));
    expect(b.status).toBe(200);
    expect((await custodyAck(g.B.token, g.batchId, g.orders[0], sid(b))).status).toBe(200);
    const before = await state(g.shopId, g.batchId, g.periodId, g.orders);
    const probe = await anchorProbe({ shopId: g.shopId, batchId: g.batchId, anchors: [g.orders[0]], fire: () => productScan(g.A.token, g.batchId, g.orders[0], g.barcode, 1, sid(a)) });
    const observed = { ...probe.oracle, scan: r(probe.pack as any), state: await state(g.shopId, g.batchId, g.periodId, g.orders) };
    observe('L12b', { ...observed, ...probe.detail });
    expect(observed).toEqual({ ...CONTRACT_ORACLE, scan: { status: 409, error: 'PACK_SESSION_SUPERSEDED' }, state: before });
  });

  it('L13 — a refused Pack write rolls back and releases both the order anchor and the batch, with no side effect', async () => {
    const g = await genericBatch(2);
    const a = await open(g.A.token, g.batchId, g.orders[0]);
    expect(a.status).toBe(200);
    const before = await state(g.shopId, g.batchId, g.periodId, g.orders);
    const probe = await anchorProbe({ shopId: g.shopId, batchId: g.batchId, anchors: [g.orders[0]], fire: () => productScan(g.A.token, g.batchId, g.orders[0], g.barcode, 5, sid(a)) });
    const released = await withTenant(g.shopId, async (trx: any) => {
      await trx.raw('SELECT 1 FROM orders WHERE shop_id = ? AND lasyncro_order_id = ? FOR UPDATE NOWAIT', [g.shopId, g.orders[0]]);
      await trx.raw(`${lockBatchSql} NOWAIT`, [g.shopId, g.batchId]);
    }).then(() => 'BOTH_FREE', pgCode);
    const observed = { ...probe.oracle, scan: r(probe.pack as any), released, state: await state(g.shopId, g.batchId, g.periodId, g.orders) };
    observe('L13', { ...observed, ...probe.detail });
    expect(observed).toEqual({
      ...CONTRACT_ORACLE, scan: { status: 409, error: 'PACK_QUANTITY_EXCEEDS_PICK_EVIDENCE' }, released: 'BOTH_FREE', state: before,
    });
  });

  // ── L14: PostgreSQL lock errors are sanitized and retryable (agent-proposed wire shape, r8 PLO-9) ──

  const LEAK = /deadlock|40P01|40001|55P03|serializ|could not|lock_not_available|nowait|for update|relation|process \d+|transaction \d+|pick_batches|pack_order_sessions|shop_wms_settings/i;
  const sanitized = (res: request.Response) => ({
    status: res.status, error: res.body?.error, retryable: res.body?.retryable, leaks: LEAK.test(JSON.stringify(res.body ?? {})),
  });
  const RETRYABLE = { status: 409, error: 'PACK_RETRYABLE_CONFLICT', retryable: true, leaks: false };

  it('L14a — a real 40P01 in the open/resume route answers a sanitized retryable conflict with no side effect', async () => {
    const g = await genericBatch(2);
    const a = await open(g.A.token, g.batchId, g.orders[0]);
    expect(a.status).toBe(200);
    const before = await state(g.shopId, g.batchId, g.periodId, g.orders);
    // Cycle independent of the Pack lock order: holder owns the session row, Pack (holding its locks) waits on it,
    // then the holder asks for the batch. Pack waited first, so its deadlock check fires first (Pack is the victim).
    let release!: () => void;
    const gate = new Promise<void>((res) => { release = res; });
    let locked!: (pid: number) => void;
    const isLocked = new Promise<number>((res) => { locked = res; });
    const holder = withTenant(g.shopId, async (trx: any) => {
      const pid = Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      await trx('pack_order_sessions').where({ shop_id: g.shopId, id: sid(a) }).forUpdate().first('id');
      locked(pid);
      await gate;
      await trx.raw(lockBatchSql, [g.shopId, g.batchId]);
    }).then(() => 'OK', pgCode);
    const holderPid = await isLocked;
    let settled = false;
    const resumeP = open(g.A.token, g.batchId, g.orders[0]).finally(() => { settled = true; });
    const waiter = await untilWaiter(holderPid, new Set(), () => settled);
    // PostgreSQL aborts the backend that detects a hard cycle. Starting the
    // holder's wait immediately after observing Pack leaves both default 1s
    // detector timers nearly simultaneous: either backend may be scheduled
    // first. Establish a measured head start for Pack's detector, without a
    // sleep or a replay. A missed timing window FAILS; it never counts as proof.
    let detectorHeadStart = false;
    try {
      if (waiter) {
        const deadline = Date.now() + 700;
        while (Date.now() < deadline && !settled) {
          const rows = await systemQuery(db.raw(`SELECT EXTRACT(EPOCH FROM (clock_timestamp() - query_start)) * 1000 AS age_ms
            FROM pg_stat_activity WHERE pid = ? AND wait_event_type = 'Lock'
            AND ? = ANY(pg_blocking_pids(pid))`, [waiter.pid, holderPid]));
          const age = Number(rows.rows[0]?.age_ms);
          if (age >= 300) { detectorHeadStart = age < 700; break; }
          await new Promise((resolve) => setImmediate(resolve));
        }
      }
    } finally { release(); }
    const [holderOutcome, res] = await Promise.all([bounded(holder), bounded(resumeP)]);
    expect(detectorHeadStart).toBe(true);
    const observed = {
      waited: !!waiter, holder: holderOutcome, response: typeof res === 'string' ? res : sanitized(res),
      state: await state(g.shopId, g.batchId, g.periodId, g.orders),
    };
    observe('L14a', { ...observed, raw: typeof res === 'string' ? res : res.body, waiterQuery: waiter?.q });
    expect(observed).toEqual({ waited: true, holder: 'OK', response: RETRYABLE, state: before });
  });

  it('L14b — a real 40001 raised inside the Pack scan transaction answers a sanitized retryable conflict and rolls back', async () => {
    const g = await genericBatch(2);
    const a = await open(g.A.token, g.batchId, g.orders[0]);
    expect(a.status).toBe(200);
    const before = await state(g.shopId, g.batchId, g.periodId, g.orders);
    mockInjectScan = (trx: any) => trx.raw(`DO $$ BEGIN RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'could not serialize access due to concurrent update'; END $$`);
    const res = await productScan(g.A.token, g.batchId, g.orders[0], g.barcode, 1, sid(a));
    mockInjectScan = null;
    const observed = { response: sanitized(res), state: await state(g.shopId, g.batchId, g.periodId, g.orders) };
    observe('L14b', { ...observed, raw: res.body });
    expect(observed).toEqual({ response: RETRYABLE, state: before });
  });

  it('L14c — a real 55P03 (NOWAIT lock conflict) inside the open route answers a sanitized retryable conflict and rolls back', async () => {
    const g = await genericBatch(2);
    const before = await state(g.shopId, g.batchId, g.periodId, g.orders);
    let release!: () => void;
    const gate = new Promise<void>((res) => { release = res; });
    let locked!: () => void;
    const isLocked = new Promise<void>((res) => { locked = res; });
    const holder = withTenant(g.shopId, async (trx: any) => {
      await trx('shop_wms_settings').where({ shop_id: g.shopId }).forUpdate().first('shop_id');
      locked();
      await gate;
    });
    await isLocked;
    mockInjectStart = (trx: any) => trx.raw('SELECT shop_id FROM shop_wms_settings WHERE shop_id = ? FOR UPDATE NOWAIT', [g.shopId]);
    const res = await open(g.A.token, g.batchId, g.orders[0]);
    mockInjectStart = null;
    release();
    await holder;
    const observed = { response: sanitized(res), state: await state(g.shopId, g.batchId, g.periodId, g.orders) };
    observe('L14c', { ...observed, raw: res.body });
    expect(observed).toEqual({ response: RETRYABLE, state: before });
  });

  it('L14d — an unrelated real PostgreSQL error remains a sanitized 500, never a retryable conflict; no state commits', async () => {
    const g = await genericBatch(2);
    const a = await open(g.A.token, g.batchId, g.orders[0]);
    expect(a.status).toBe(200);
    const before = await state(g.shopId, g.batchId, g.periodId, g.orders);
    mockInjectScan = (trx: any) => trx.raw('SELECT * FROM p1dl_intentionally_absent_relation');
    const res = await productScan(g.A.token, g.batchId, g.orders[0], g.barcode, 1, sid(a));
    mockInjectScan = null;
    const observed = { status: res.status, body: res.body, state: await state(g.shopId, g.batchId, g.periodId, g.orders) };
    observe('L14d', observed);
    expect(observed).toEqual({ status: 500,
      body: { error: 'PACK_SCAN_FAILED', message: 'The Pack scan could not be recorded.' }, state: before });
  });

});

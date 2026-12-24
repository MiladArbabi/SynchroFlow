/**
 * SF-PACK-B2-1-DECISION-ACCESS-INTEGRATION-001 — contract r7 §L2.11 DO-5 to DO-9, RED.
 *
 * Matrix:
 *   Q1–Q5  Pack queue: decision states are discoverable, never packable; retrieval is read-only (DO-7, DO-8)
 *   A1–A7  Pack-work activation on the first accepted write; refusals leave nothing (DO-5, DO-6, DO-3, DO-4)
 *   D1–D3  decision requests reference a legitimate line of the fenced order (DO-9)
 *
 * Real FT2 install, release, product-only Pick with one short-picked order,
 * real routes, real PostgreSQL row locks for the overlap cases. Only the
 * notification dispatcher is mocked (never a provider call).
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { getOrRotateOpenUsagePeriod } from 'api-src/api/billing/usagePeriod.service';
import { unwindCancelledOrder } from 'api-src/services/wms/cancellationUnwind.service';
import { app, claim, complete, fixture, seedOrder, type Fx } from './pick-assign-sf-01.fixture';

const mockDispatchNotification = jest.fn().mockResolvedValue(undefined);
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: (...args: unknown[]) => mockDispatchNotification(...args),
}));

jest.setTimeout(240_000);
afterAll(async () => { await db.destroy(); });
beforeEach(() => mockDispatchNotification.mockClear());

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const USED = 10;
const IDLE = 31; // > default pick_recovery_threshold_minutes (30)

// ── fixture ─────────────────────────────────────────────────────────────────

interface Order { orderId: string; lineItemId: string }
interface G {
  fx: Fx; shopId: number; batchId: string; barcode: string; otherBarcode: string; usagePeriodId: number;
  healthy: Order; short: Order;
}

/**
 * One batch: a healthy 1-unit order, and a `shortQty`-unit order of which only
 * `shortFound` units were picked (Pick short_pick, no decision → authorization_required).
 */
async function deficitBatch(opts: { shortQty?: number; shortFound?: number; fx?: Fx } = {}): Promise<G> {
  const shortQty = opts.shortQty ?? 3;
  const shortFound = opts.shortFound ?? 2;
  const fx = opts.fx ?? await fixture();
  const shopId = fx.shop.shopId;
  const usagePeriodId = await withTenant(shopId, async (trx) => {
    const sub = { tier: 'core', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: 'cus_r7_fixture' };
    const existing = await trx('shop_subscriptions').where({ shop_id: shopId }).first('id');
    if (existing) await trx('shop_subscriptions').where({ shop_id: shopId }).update(sub);
    else await trx('shop_subscriptions').insert({ shop_id: shopId, ...sub });
    const period = await getOrRotateOpenUsagePeriod(trx, shopId);
    await trx('shop_usage_metrics').where({ id: period.id, shop_id: shopId }).update({ shipped_orders: USED });
    return Number(period.id);
  });
  const [v, v2] = fx.variants;
  const healthyId = await seedOrder(shopId, v, 1);
  const shortId = await seedOrder(shopId, v, shortQty);
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: [healthyId, shortId], exclusive: true });
  expect({ status: rel.status, body: rel.body }).toMatchObject({ status: 201 });
  const batchId = rel.body.pick_batch_id as string;
  const allocs = await withTenant(shopId, (trx) => trx('pick_reservation_allocations as pra')
    .join('order_line_items as oli', 'oli.lasyncro_line_item_id', 'pra.lasyncro_line_item_id')
    .where({ 'pra.shop_id': shopId, 'pra.pick_batch_id': batchId })
    .select('pra.*', 'oli.lasyncro_order_id'));
  const gen = (await claim(fx.A.token, batchId)).body.pick_claim_generation;
  const ah = allocs.find((x: any) => x.lasyncro_order_id === healthyId);
  const as = allocs.find((x: any) => x.lasyncro_order_id === shortId);
  const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(fx.A.token)).send({
    pick_batch_id: batchId, lasyncro_line_item_id: ah.lasyncro_line_item_id, lasyncro_variant_id: ah.lasyncro_variant_id,
    reservation_allocation_id: ah.allocation_id, location_code: ah.location_code, quantity_confirmed: Number(ah.quantity),
    pick_claim_generation: gen,
  });
  expect({ status: pick.status, body: pick.body }).toMatchObject({ status: 201 });
  const barcodeOf = async (variantId: string) => (await withTenant(shopId, (trx) =>
    trx('variants').where({ shop_id: shopId, lasyncro_variant_id: variantId }).first('barcode')))?.barcode as string;
  const barcode = await barcodeOf(v.lasyncro_variant_id);
  const otherBarcode = await barcodeOf(v2.lasyncro_variant_id);
  expect(barcode && otherBarcode).toBeTruthy();
  const ex = await request(app).post(`/api/v1/wms/batch/${batchId}/exception`).set(bearer(fx.A.token)).send({
    lasyncro_line_item_id: as.lasyncro_line_item_id, lasyncro_variant_id: as.lasyncro_variant_id,
    reservation_allocation_id: as.allocation_id, location_code: as.location_code, exception_type: 'short_pick',
    stage: 'pick', quantity_required: Number(as.quantity), quantity_found: shortFound,
    device_event_id: crypto.randomUUID(), pick_claim_generation: gen,
    scanned_product_value: barcode, // found units need a real product scan
  });
  expect({ status: ex.status, body: ex.body }).toMatchObject({ status: 201 });
  expect((await complete(fx.A.token, batchId, gen)).status).toBe(200);
  return {
    fx, shopId, batchId, barcode, otherBarcode, usagePeriodId,
    healthy: { orderId: healthyId, lineItemId: ah.lasyncro_line_item_id },
    short: { orderId: shortId, lineItemId: as.lasyncro_line_item_id },
  };
}

async function cancelCanonically(shopId: number, orderId: string): Promise<void> {
  await withTenant(shopId, async (trx) => {
    const settings = await trx('shop_wms_settings').where({ shop_id: shopId }).first('problem_bin_location');
    if (settings?.problem_bin_location) return;
    const warehouse = await trx('warehouses').where({ shop_id: shopId, is_default: true })
      .first('warehouse_id', 'root_location_code');
    const prob = `R7-PROB-${shopId}`;
    await trx('warehouse_locations').insert({
      shop_id: shopId, warehouse_id: warehouse.warehouse_id, location_code: prob, type: 'bin',
      parent_location_code: warehouse.root_location_code, active: true, zone_type: 'problem',
    });
    await trx('shop_wms_settings').where({ shop_id: shopId }).update({ problem_bin_location: prob, updated_at: trx.fn.now() });
  });
  await withTenant(shopId, async (trx) => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').where({ lasyncro_order_id: orderId })
      .update({ status: 'cancelled', status_updated_at: new Date() });
    await unwindCancelledOrder(trx, shopId, orderId);
  });
}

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

async function holdBatchLock(g: G) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => { locked = r; });
  const done = withTenant(g.shopId, async (trx) => {
    await trx('pick_batches').where({ shop_id: g.shopId, pick_batch_id: g.batchId }).forUpdate().first();
    locked();
    await gate;
  });
  await isLocked;
  return { release: async () => { release(); await done; } };
}

const send = (req: request.Test) => new Promise<request.Response>((resolve, reject) =>
  req.end((err, res) => (err && !res ? reject(err) : resolve(res))));

// ── routes ──────────────────────────────────────────────────────────────────

const open = (token: string, g: G, o: Order) =>
  request(app).post(`/api/v1/wms/batch/${g.batchId}/pack/orders/${o.orderId}/open`).set(bearer(token)).send({});
const takeover = (token: string, g: G, o: Order, expectedSessionId: unknown) =>
  request(app).post(`/api/v1/wms/batch/${g.batchId}/pack/orders/${o.orderId}/takeover`).set(bearer(token))
    .send({ expected_session_id: expectedSessionId, reason: 'r7 idle takeover' });
const custodyAck = (token: string, g: G, o: Order, sessionId: unknown) =>
  request(app).post(`/api/v1/wms/batch/${g.batchId}/pack/orders/${o.orderId}/custody-ack`).set(bearer(token))
    .send({ pack_session_id: sessionId });
const raise = (token: string, g: G, o: Order, question: 'ship_partial' | 'hold_and_requeue', sessionId: unknown, lineItemId: unknown = o.lineItemId) =>
  request(app).post('/api/v1/wms/pack/decision-request').set(bearer(token)).send({
    pick_batch_id: g.batchId, lasyncro_order_id: o.orderId, lasyncro_line_item_id: lineItemId,
    exception_type: 'short_pick', question, pack_session_id: sessionId,
  });
const resolve = (g: G, requestId: string, body: Record<string, unknown>) =>
  request(app).post(`/api/v1/wms/pack/decision-request/${requestId}/resolve`).set(bearer(g.fx.shop.ownerToken)).send(body);
const productScan = (token: string, g: G, o: Order, quantity: number, sessionId: unknown, barcode = g.barcode) =>
  request(app).post('/api/v1/wms/pack/scan').set(bearer(token)).send({
    pick_batch_id: g.batchId, lasyncro_order_id: o.orderId, quantity_confirmed: quantity, scanned_value: barcode,
    client_event_id: crypto.randomUUID(), pack_session_id: sessionId,
  });
const queue = (token: string) => request(app).get('/api/v1/wms/pack/queue').set(bearer(token));

const r = (res: request.Response | string) => (typeof res === 'string' ? res : { status: res.status, error: res.body?.error });
const sid = (res: request.Response) => res.body?.pack_session?.id as string | undefined;
const rowOf = (res: request.Response, o: Order) =>
  (res.body?.orders ?? []).find((x: any) => x.lasyncro_order_id === o.orderId);

async function ageSession(g: G, o: Order, minutes: number) {
  await withTenant(g.shopId, (trx) => trx('pack_order_sessions')
    .where({ shop_id: g.shopId, lasyncro_order_id: o.orderId, status: 'active' })
    .update({ last_activity_at: trx.raw(`now() - (? * interval '1 minute')`, [minutes]) }));
}

/** Open the short order decision-only (by `token`), raise ship_partial bound to it, and approve it. */
async function approvedPartial(g: G, token: string) {
  const opened = await open(token, g, g.short);
  expect({ status: opened.status, decision_only: opened.body?.decision_only }).toEqual({ status: 200, decision_only: true });
  const raised = await raise(token, g, g.short, 'ship_partial', sid(opened));
  expect(raised.status).toBe(201);
  const resolved = await resolve(g, raised.body.request.id, { status: 'approved', partial_shipment: true, note: 'r7 ship picked' });
  expect(resolved.status).toBe(200);
  return { opened, requestId: raised.body.request.id as string };
}

async function snapshot(g: G) {
  return withTenant(g.shopId, async (trx) => ({
    shortOws: (await trx('order_warehouse_status').where({ lasyncro_order_id: g.short.orderId }).first('status'))?.status,
    batch: (await trx('pick_batches').where({ shop_id: g.shopId, pick_batch_id: g.batchId }).first('status'))?.status,
    shortPackScans: (await trx('pack_scan_log').where({ shop_id: g.shopId, lasyncro_order_id: g.short.orderId })
      .orderBy('scanned_at').select('quantity_confirmed', 'scanned_by')).map((s: any) => ({ qty: Number(s.quantity_confirmed), by: Number(s.scanned_by) })),
    shortInvoiceJobs: Number((await trx('barcode_print_jobs')
      .where({ shop_id: g.shopId, lasyncro_order_id: g.short.orderId, label_type: 'invoice' }).count('* as c'))[0].c),
    usage: Number((await trx('shop_usage_metrics').where({ id: g.usagePeriodId, shop_id: g.shopId }).first('shipped_orders'))?.shipped_orders),
    decisions: Number((await trx('pack_decision_requests').where({ shop_id: g.shopId }).count('* as c'))[0].c),
    alerts: Number((await trx('alerts').where({ shop_id: g.shopId }).count('* as c'))[0].c),
    sessions: Number((await trx('pack_order_sessions').where({ shop_id: g.shopId }).count('* as c'))[0].c),
    conversionAudits: Number((await trx('operator_audit_log')
      .where({ shop_id: g.shopId, action_type: 'pack_session_legacy_conversion' }).count('* as c'))[0].c),
    shortSessions: (await trx('pack_order_sessions').where({ shop_id: g.shopId, lasyncro_order_id: g.short.orderId })
      .orderBy('generation').select('generation', 'operator_id', 'status'))
      .map((s: any) => ({ generation: Number(s.generation), operator_id: Number(s.operator_id), status: s.status })),
  }));
}

// ─────────────────────────────────────────────────────────────────────────────
// Q — Pack queue (DO-7, DO-8)
// ─────────────────────────────────────────────────────────────────────────────

describe('r7 Q — Pack queue: decision states, projection, read-only retrieval', () => {
  it('Q1 — an authorization_required order is listed as decision_required, never packable; authorized work stays ready', async () => {
    const g = await deficitBatch();
    expect((await open(g.fx.A.token, g, g.short)).status).toBe(200);
    const q = await queue(g.fx.B.token);
    const short = rowOf(q, g.short);
    const healthy = rowOf(q, g.healthy);
    expect({
      status: q.status,
      short: short && { pack_state: short.pack_state, packable: short.packable, session_state: short.session_state },
      healthy: healthy && { pack_state: healthy.pack_state, packable: healthy.packable, session_state: healthy.session_state },
    }).toEqual({
      status: 200,
      short: { pack_state: 'decision_required', packable: false, session_state: 'held_by_other' },
      healthy: { pack_state: 'ready', packable: true, session_state: 'available' },
    });
  });

  it('Q2 — a held order is listed as held, never packable, and cannot scan', async () => {
    const g = await deficitBatch();
    expect((await open(g.fx.B.token, g, g.healthy)).status).toBe(200); // batch in packing: the refusal below is eligibility
    const opened = await open(g.fx.A.token, g, g.short);
    const raised = await raise(g.fx.A.token, g, g.short, 'hold_and_requeue', sid(opened));
    expect(raised.status).toBe(201);
    expect((await resolve(g, raised.body.request.id, { status: 'rejected', note: 'r7 hold' })).status).toBe(200);
    const before = await snapshot(g);
    const scan = await productScan(g.fx.A.token, g, g.short, 1, sid(opened));
    const short = rowOf(await queue(g.fx.A.token), g.short);
    expect({
      row: short && { pack_state: short.pack_state, packable: short.packable, session_state: short.session_state },
      scan: r(scan), state: await snapshot(g),
    }).toEqual({
      row: { pack_state: 'held', packable: false, session_state: 'mine' },
      scan: { status: 409, error: 'PACK_ORDER_NOT_AUTHORIZED' }, state: before,
    });
  });

  it('Q3 — own and peer session information is projected safely, with a takeover offer only when eligible', async () => {
    const g = await deficitBatch();
    const opened = await open(g.fx.A.token, g, g.short);
    const own = rowOf(await queue(g.fx.A.token), g.short);
    const peer = rowOf(await queue(g.fx.B.token), g.short);
    await ageSession(g, g.short, IDLE);
    const peerIdle = rowOf(await queue(g.fx.B.token), g.short);
    expect({
      own: own && { state: own.session_state, id: own.session?.id, operator: own.session?.operator_id, custody: own.session?.custody_ack_required },
      peer: peer && { state: peer.session_state, operator: peer.session?.operator_id, hasCustodyField: 'custody_ack_required' in (peer.session ?? {}) },
      peerIdle: peerIdle && { state: peerIdle.session_state, pack_state: peerIdle.pack_state, packable: peerIdle.packable },
    }).toEqual({
      own: { state: 'mine', id: sid(opened), operator: g.fx.A.userId, custody: false },
      peer: { state: 'held_by_other', operator: g.fx.A.userId, hasCustodyField: false },
      peerIdle: { state: 'takeover_eligible', pack_state: 'decision_required', packable: false },
    });
  });

  it('Q4 — a cancelled (detached) order is absent even with an orphaned active session', async () => {
    const g = await deficitBatch();
    expect((await open(g.fx.A.token, g, g.short)).status).toBe(200);
    await cancelCanonically(g.shopId, g.short.orderId);
    const orphan = (await snapshot(g)).shortSessions;
    const qa = await queue(g.fx.A.token);
    const qb = await queue(g.fx.B.token);
    expect({
      orphan, a: !!rowOf(qa, g.short), b: !!rowOf(qb, g.short), healthyListed: !!rowOf(qb, g.healthy),
    }).toEqual({
      orphan: [{ generation: 1, operator_id: g.fx.A.userId, status: 'active' }], a: false, b: false, healthyListed: true,
    });
  });

  it('Q5 — repeated GET /pack/queue writes nothing: no conversion, sessions, audit rows or ownership transfer', async () => {
    const g = await deficitBatch();
    // The exact state the pre-r5 batch claim wrote: batch packing under A, executable order packing.
    await withTenant(g.shopId, async (trx) => {
      const now = new Date();
      await trx('pick_batches').where({ shop_id: g.shopId, pick_batch_id: g.batchId }).update({
        status: 'packing', packed_by: g.fx.A.userId, pack_claimed_at: now, pack_last_activity_at: now, updated_at: now,
      });
      await trx('order_warehouse_status').where({ lasyncro_order_id: g.healthy.orderId })
        .update({ status: 'packing', status_updated_at: now, updated_at: now });
    });
    const before = await snapshot(g);
    const q1 = await queue(g.fx.B.token);
    const q2 = await queue(g.fx.B.token);
    const after = await snapshot(g);
    const healthy = rowOf(q2, g.healthy);
    expect({
      statuses: [q1.status, q2.status],
      writes: { sessions: after.sessions, conversionAudits: after.conversionAudits, batch: after.batch },
      legacyProjection: healthy && { state: healthy.session_state, operator: healthy.session?.operator_id },
    }).toEqual({
      statuses: [200, 200],
      writes: { sessions: before.sessions, conversionAudits: before.conversionAudits, batch: before.batch },
      legacyProjection: { state: 'held_by_other', operator: g.fx.A.userId },
    });
    expect(before).toMatchObject({ sessions: 0, conversionAudits: 0 });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// A — Pack-work activation (DO-5, DO-6, DO-3, DO-4)
// ─────────────────────────────────────────────────────────────────────────────

describe('r7 A — activation on the first accepted Pack write', () => {
  it('A1/A2 (batch packing) — after approval, a scan without reopen activates the order and creates one invoice job', async () => {
    const g = await deficitBatch(); // short: 3 ordered, 2 picked → approved partial packs 2
    expect((await open(g.fx.B.token, g, g.healthy)).status).toBe(200); // batch → packing via a sibling
    const { opened } = await approvedPartial(g, g.fx.A.token);
    const first = await productScan(g.fx.A.token, g, g.short, 1, sid(opened)); // no reopen
    const afterFirst = await snapshot(g);
    const second = await productScan(g.fx.A.token, g, g.short, 1, sid(opened));
    const afterSecond = await snapshot(g);
    expect({
      first: { status: first.status, packed: first.body?.order_packed },
      afterFirst: { shortOws: afterFirst.shortOws, batch: afterFirst.batch, invoice: afterFirst.shortInvoiceJobs, scans: afterFirst.shortPackScans.length },
      second: { status: second.status, packed: second.body?.order_packed },
      afterSecond: { shortOws: afterSecond.shortOws, invoice: afterSecond.shortInvoiceJobs, usage: afterSecond.usage },
    }).toEqual({
      first: { status: 201, packed: false },
      afterFirst: { shortOws: 'packing', batch: 'packing', invoice: 1, scans: 1 },
      second: { status: 201, packed: true },
      afterSecond: { shortOws: 'packed', invoice: 1, usage: USED + 1 },
    });
  });

  it('A6 (batch pick_complete) — the first accepted scan activates both the order and the batch', async () => {
    const g = await deficitBatch();
    const { opened } = await approvedPartial(g, g.fx.A.token);
    const before = await snapshot(g);
    const first = await productScan(g.fx.A.token, g, g.short, 1, sid(opened)); // no reopen, no sibling
    const after = await snapshot(g);
    expect({
      before: { shortOws: before.shortOws, batch: before.batch, invoice: before.shortInvoiceJobs },
      first: { status: first.status, error: first.body?.error, packed: first.body?.order_packed },
      after: { shortOws: after.shortOws, batch: after.batch, invoice: after.shortInvoiceJobs, scans: after.shortPackScans.length, usage: after.usage },
    }).toEqual({
      before: { shortOws: 'picked', batch: 'pick_complete', invoice: 0 },
      first: { status: 201, error: undefined, packed: false },
      after: { shortOws: 'packing', batch: 'packing', invoice: 1, scans: 1, usage: USED },
    });
  });

  it('A3 — a refused scan after approval leaves no activation, invoice job or evidence (both batch states)', async () => {
    const pc = await deficitBatch();
    const { opened: o1 } = await approvedPartial(pc, pc.fx.A.token);
    const pcBefore = await snapshot(pc);
    const pcOver = await productScan(pc.fx.A.token, pc, pc.short, 3, sid(o1)); // above the packable ceiling (2)
    const pcWrong = await productScan(pc.fx.A.token, pc, pc.short, 1, sid(o1), pc.otherBarcode); // wrong product

    const pk = await deficitBatch();
    expect((await open(pk.fx.B.token, pk, pk.healthy)).status).toBe(200);
    const { opened: o2 } = await approvedPartial(pk, pk.fx.A.token);
    const pkBefore = await snapshot(pk);
    const pkOver = await productScan(pk.fx.A.token, pk, pk.short, 3, sid(o2));
    const pkWrong = await productScan(pk.fx.A.token, pk, pk.short, 1, sid(o2), pk.otherBarcode);
    const refused = (res: request.Response) => res.status >= 400 && res.status < 500;
    expect({
      pickComplete: { refused: [refused(pcOver), refused(pcWrong)], state: await snapshot(pc) },
      packing: { refused: [refused(pkOver), refused(pkWrong)], state: await snapshot(pk) },
    }).toEqual({
      pickComplete: { refused: [true, true], state: pcBefore },
      packing: { refused: [true, true], state: pkBefore },
    });
    expect(pcBefore).toMatchObject({ shortOws: 'picked', batch: 'pick_complete', shortInvoiceJobs: 0 });
    expect(pkBefore).toMatchObject({ shortOws: 'picked', batch: 'packing', shortInvoiceJobs: 0 });
  });

  it('A4 — decision-only takeover + custody ack + approval: the new holder\'s first scan activates; lineage is correct', async () => {
    const g = await deficitBatch();
    const opened = await open(g.fx.A.token, g, g.short);
    const raised = await raise(g.fx.A.token, g, g.short, 'ship_partial', sid(opened));
    expect(raised.status).toBe(201);
    await ageSession(g, g.short, IDLE);
    const t = await takeover(g.fx.B.token, g, g.short, sid(opened));
    const preAck = await productScan(g.fx.B.token, g, g.short, 1, sid(t));
    const ack = await custodyAck(g.fx.B.token, g, g.short, sid(t));
    expect((await resolve(g, raised.body.request.id, { status: 'approved', partial_shipment: true })).status).toBe(200);
    const staleA = await productScan(g.fx.A.token, g, g.short, 1, sid(opened));
    const first = await productScan(g.fx.B.token, g, g.short, 1, sid(t)); // no reopen
    const after = await snapshot(g);
    expect({
      takeover: { status: t.status, generation: t.body?.pack_session?.generation, custody: t.body?.pack_session?.custody_ack_required },
      preAck: r(preAck), ack: ack.status, staleA: r(staleA),
      first: { status: first.status, packed: first.body?.order_packed },
      after: { shortOws: after.shortOws, batch: after.batch, invoice: after.shortInvoiceJobs, scans: after.shortPackScans, sessions: after.shortSessions },
    }).toEqual({
      takeover: { status: 200, generation: 2, custody: true },
      preAck: { status: 409, error: 'PACK_CUSTODY_ACK_REQUIRED' }, ack: 200, staleA: { status: 409, error: 'PACK_SESSION_SUPERSEDED' },
      first: { status: 201, packed: false },
      after: {
        shortOws: 'packing', batch: 'packing', invoice: 1, scans: [{ qty: 1, by: g.fx.B.userId }],
        sessions: [
          { generation: 1, operator_id: g.fx.A.userId, status: 'superseded' },
          { generation: 2, operator_id: g.fx.B.userId, status: 'active' },
        ],
      },
    });
  });

  it('A5a — two overlapping first scans after approval activate once: one invoice job, one closure, one meter (real overlap)', async () => {
    const g = await deficitBatch();
    const { opened } = await approvedPartial(g, g.fx.A.token);
    const holder = await holdBatchLock(g);
    const p1 = send(productScan(g.fx.A.token, g, g.short, 1, sid(opened)));
    const p2 = send(productScan(g.fx.A.token, g, g.short, 1, sid(opened)));
    let overlap = 'established';
    try { await untilLockWaiters(g.shopId, 2); } catch (e) { overlap = (e as Error).message; } finally { await holder.release(); }
    const [s1, s2] = await Promise.all([p1, p2]);
    const after = await snapshot(g);
    expect({
      overlap, statuses: [s1.status, s2.status].sort(),
      packedOnce: [s1.body?.order_packed, s2.body?.order_packed].filter(Boolean).length,
      after: { shortOws: after.shortOws, batch: after.batch, invoice: after.shortInvoiceJobs, scans: after.shortPackScans.length, usage: after.usage },
    }).toEqual({
      overlap: 'established', statuses: [201, 201], packedOnce: 1,
      after: { shortOws: 'packed', batch: 'packing', invoice: 1, scans: 2, usage: USED + 1 },
    });
  });

  it('A5b — approval committing while a scan and a takeover wait on the batch: one outcome, no duplicate activation or billing (real overlap)', async () => {
    const g = await deficitBatch();
    const opened = await open(g.fx.A.token, g, g.short);
    const raised = await raise(g.fx.A.token, g, g.short, 'ship_partial', sid(opened));
    expect(raised.status).toBe(201);
    await ageSession(g, g.short, IDLE);
    const holder = await holdBatchLock(g);
    const pScan = send(productScan(g.fx.A.token, g, g.short, 1, sid(opened)));
    const pTake = send(takeover(g.fx.B.token, g, g.short, sid(opened)));
    let overlap = 'established';
    try {
      await untilLockWaiters(g.shopId, 2);
      // The decision commits while both writes wait (resolve takes no batch lock).
      expect((await resolve(g, raised.body.request.id, { status: 'approved', partial_shipment: true })).status).toBe(200);
    } catch (e) { overlap = (e as Error).message; } finally { await holder.release(); }
    const [scan, take] = await Promise.all([pScan, pTake]);
    const after = await snapshot(g);
    const outcome = JSON.stringify({ scan: r(scan), take: r(take) });
    const scanWon = JSON.stringify({ scan: { status: 201 }, take: { status: 409, error: 'PACK_SESSION_NOT_IDLE' } });
    const takeWon = JSON.stringify({ scan: { status: 409, error: 'PACK_SESSION_SUPERSEDED' }, take: { status: 200 } });
    const activation = { shortOws: after.shortOws, invoice: after.shortInvoiceJobs, scans: after.shortPackScans.length, usage: after.usage };
    expect({
      overlap,
      allowedOutcome: [scanWon, takeWon].includes(outcome),
      activationMatchesOutcome: outcome === scanWon
        ? JSON.stringify(activation) === JSON.stringify({ shortOws: 'packing', invoice: 1, scans: 1, usage: USED })
        : JSON.stringify(activation) === JSON.stringify({ shortOws: 'picked', invoice: 0, scans: 0, usage: USED }),
      activeSessions: after.shortSessions.filter((s) => s.status === 'active').length,
    }).toEqual({ overlap: 'established', allowedOutcome: true, activationMatchesOutcome: true, activeSessions: 1 });
  });

  it('A7 — the same session survives approval; stale, forged and tokenless writes stay refused', async () => {
    const g = await deficitBatch();
    expect((await open(g.fx.B.token, g, g.healthy)).status).toBe(200); // batch in packing: refusals below are the fence
    const { opened } = await approvedPartial(g, g.fx.A.token);
    const resumed = await open(g.fx.A.token, g, g.short);
    const forged = await productScan(g.fx.A.token, g, g.short, 1, crypto.randomUUID());
    const tokenless = await productScan(g.fx.A.token, g, g.short, 1, undefined);
    const peer = await productScan(g.fx.B.token, g, g.short, 1, sid(opened));
    expect({
      resumed: { status: resumed.status, same: sid(resumed) === sid(opened), generation: resumed.body?.pack_session?.generation, decision_only: resumed.body?.decision_only },
      forged: r(forged), tokenless: r(tokenless), peer: r(peer),
    }).toEqual({
      resumed: { status: 200, same: true, generation: 1, decision_only: false },
      forged: { status: 409, error: 'PACK_SESSION_SUPERSEDED' },
      tokenless: { status: 409, error: 'PACK_SESSION_REQUIRED' },
      peer: { status: 409, error: 'PACK_SESSION_SUPERSEDED' },
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// D — decision line integrity (DO-9)
// ─────────────────────────────────────────────────────────────────────────────

describe('r7 D — decision requests reference a legitimate line of the fenced order', () => {
  it('D1 — another order\'s line is refused with no decision, alert or notification', async () => {
    const g = await deficitBatch();
    const opened = await open(g.fx.A.token, g, g.short);
    const before = await snapshot(g);
    const calls = mockDispatchNotification.mock.calls.length;
    const res = await raise(g.fx.A.token, g, g.short, 'ship_partial', sid(opened), g.healthy.lineItemId);
    const after = await snapshot(g);
    expect({ res: r(res), decisions: after.decisions, alerts: after.alerts, notifications: mockDispatchNotification.mock.calls.length - calls })
      .toEqual({ res: { status: 409, error: 'PACK_DECISION_LINE_NOT_IN_ORDER' }, decisions: before.decisions, alerts: before.alerts, notifications: 0 });
  });

  it('D2 — unknown, malformed and cross-tenant line ids are refused with no writes', async () => {
    const g = await deficitBatch();
    const other = await deficitBatch(); // a second tenant
    const opened = await open(g.fx.A.token, g, g.short);
    const before = await snapshot(g);
    const unknown = await raise(g.fx.A.token, g, g.short, 'ship_partial', sid(opened), crypto.randomUUID());
    const malformed = await raise(g.fx.A.token, g, g.short, 'ship_partial', sid(opened), 'not-a-line-id');
    const foreign = await raise(g.fx.A.token, g, g.short, 'ship_partial', sid(opened), other.short.lineItemId);
    const after = await snapshot(g);
    const refusal = { status: 409, error: 'PACK_DECISION_LINE_NOT_IN_ORDER' };
    expect({ unknown: r(unknown), malformed: r(malformed), foreign: r(foreign), decisions: after.decisions, alerts: after.alerts })
      .toEqual({ unknown: refusal, malformed: refusal, foreign: refusal, decisions: before.decisions, alerts: before.alerts });
  });

  it('D3 — a valid same-order request keeps deduplication, the partial ceiling and held semantics', async () => {
    const g = await deficitBatch();
    expect((await open(g.fx.B.token, g, g.healthy)).status).toBe(200); // batch in packing: refusals below are eligibility
    const opened = await open(g.fx.A.token, g, g.short);
    const first = await raise(g.fx.A.token, g, g.short, 'ship_partial', sid(opened));
    const dup = await raise(g.fx.A.token, g, g.short, 'ship_partial', sid(opened));
    expect((await resolve(g, first.body.request.id, { status: 'approved', partial_shipment: true })).status).toBe(200);
    const reResolve = await resolve(g, first.body.request.id, { status: 'rejected' });
    const before = await snapshot(g);
    const over = await productScan(g.fx.A.token, g, g.short, 3, sid(opened));
    const afterOver = await snapshot(g);
    expect({
      first: first.status, dupSame: dup.status === 201 && dup.body?.request?.id === first.body?.request?.id,
      reResolveRefused: reResolve.status >= 400 && reResolve.status < 500,
      overRefused: over.status === 409, overWroteNothing: JSON.stringify(afterOver) === JSON.stringify(before),
      decisions: before.decisions,
    }).toEqual({ first: 201, dupSame: true, reResolveRefused: true, overRefused: true, overWroteNothing: true, decisions: 1 });
  });
});

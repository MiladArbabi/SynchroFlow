/**
 * SF-PACK-B2-1-DECISION-ACCESS-CORRECTION-001 — focused RED → GREEN.
 *
 * Root cause (IMPL-D-001 HOLD): the ONLY writer of pack_decision_requests is
 * POST /pack/decision-request, which is session-fenced (contract r6 B2-S11),
 * while startPackOrderSession refused every non-packable order. An order whose
 * Pick was short (eligibility `authorization_required`) could therefore never
 * obtain a session, never raise ship_partial / hold, and never be decided.
 *
 * Engineering decision (Option b, narrow): an `authorization_required` or
 * `held` order may open/resume an exclusive DECISION-ONLY session. Opening is
 * not Pack authorization: every Pack write keeps its eligibility gate, the
 * decision request stays bound to the current session (no tokenless bypass),
 * and a decision-only open moves no status and creates no invoice job.
 *
 * Real FT2 install, release, product-only Pick (one order short-picked), real
 * routes. Only the notification dispatcher is mocked.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { getOrRotateOpenUsagePeriod } from 'api-src/api/billing/usagePeriod.service';
import { getOrderPackEligibility } from 'api-src/services/wms/packEligibility.service';
import { unwindCancelledOrder } from 'api-src/services/wms/cancellationUnwind.service';
import { app, claim, complete, fixture, seedOrder, shortPick, type Fx } from './pick-assign-sf-01.fixture';

const mockDispatchNotification = jest.fn().mockResolvedValue(undefined);
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: (...args: unknown[]) => mockDispatchNotification(...args),
}));

jest.setTimeout(240_000);
afterAll(async () => { await db.destroy(); });

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const USED = 10;

// ── fixture ─────────────────────────────────────────────────────────────────

interface Order { orderId: string; lineItemId: string }
interface G {
  fx: Fx; shopId: number; batchId: string; variantId: string; barcode: string; usagePeriodId: number;
  healthy: Order; short: Order;
}

/** One batch: a healthy 1-unit order and a 2-unit order short-picked to 1 (no decision → authorization_required). */
async function deficitBatch(): Promise<G> {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  const usagePeriodId = await withTenant(shopId, async (trx) => {
    const sub = { tier: 'core', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: 'cus_dac_fixture' };
    const existing = await trx('shop_subscriptions').where({ shop_id: shopId }).first('id');
    if (existing) await trx('shop_subscriptions').where({ shop_id: shopId }).update(sub);
    else await trx('shop_subscriptions').insert({ shop_id: shopId, ...sub });
    const period = await getOrRotateOpenUsagePeriod(trx, shopId);
    await trx('shop_usage_metrics').where({ id: period.id, shop_id: shopId }).update({ shipped_orders: USED });
    return Number(period.id);
  });
  const v = fx.variants[0];
  const healthyId = await seedOrder(shopId, v, 1);
  const shortId = await seedOrder(shopId, v, 2);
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
  const barcode = (await withTenant(shopId, (trx) =>
    trx('variants').where({ shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id }).first('barcode')))?.barcode;
  expect(barcode).toBeTruthy();
  const ex = await shortPick(fx.A.token, batchId, as, gen, barcode); // found units need a real product scan
  expect({ status: ex.status, body: ex.body }).toMatchObject({ status: 201 });
  expect((await complete(fx.A.token, batchId, gen)).status).toBe(200);
  return {
    fx, shopId, batchId, variantId: v.lasyncro_variant_id, barcode, usagePeriodId,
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
    const prob = `DAC-PROB-${shopId}`;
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

// ── routes ──────────────────────────────────────────────────────────────────

const open = (token: string, batchId: string, orderId: string) =>
  request(app).post(`/api/v1/wms/batch/${batchId}/pack/orders/${orderId}/open`).set(bearer(token)).send({});

const raise = (token: string, g: G, o: Order, question: 'ship_partial' | 'hold_and_requeue', sessionId?: unknown) =>
  request(app).post('/api/v1/wms/pack/decision-request').set(bearer(token)).send({
    pick_batch_id: g.batchId, lasyncro_order_id: o.orderId, lasyncro_line_item_id: o.lineItemId,
    exception_type: 'short_pick', question, ...(sessionId !== undefined ? { pack_session_id: sessionId } : {}),
  });

const resolve = (token: string, requestId: string, body: Record<string, unknown>) =>
  request(app).post(`/api/v1/wms/pack/decision-request/${requestId}/resolve`).set(bearer(token)).send(body);

const productScan = (token: string, g: G, o: Order, quantity: number, sessionId?: unknown) =>
  request(app).post('/api/v1/wms/pack/scan').set(bearer(token)).send({
    pick_batch_id: g.batchId, lasyncro_order_id: o.orderId, quantity_confirmed: quantity, scanned_value: g.barcode,
    client_event_id: crypto.randomUUID(), ...(sessionId !== undefined ? { pack_session_id: sessionId } : {}),
  });

async function lso(token: string, g: G, o: Order, sessionId?: unknown) {
  const row = await withTenant(g.shopId, (trx) =>
    trx('orders').where({ shop_id: g.shopId, lasyncro_order_id: o.orderId }).first('wms_barcode'));
  return request(app).post('/api/v1/wms/pack/free-scan').set(bearer(token)).send({
    scanned_value: row.wms_barcode, ...(sessionId !== undefined ? { pack_session_id: sessionId } : {}),
  });
}

const label = (token: string, g: G, o: Order) =>
  request(app).post(`/api/v1/wms/orders/${o.orderId}/generate-label`).set(bearer(token)).send({ pick_batch_id: g.batchId });

const r = (res: request.Response) => ({ status: res.status, error: res.body?.error });
const sid = (res: request.Response) => res.body?.pack_session?.id as string | undefined;

async function eligibilityStatus(g: G, o: Order) {
  return withTenant(g.shopId, async (trx) =>
    (await getOrderPackEligibility(trx, { shopId: g.shopId, pickBatchId: g.batchId, lasyncroOrderId: o.orderId }))?.status ?? null);
}

/** Everything a decision-only session must never change, plus the decision trail. */
async function snapshot(g: G) {
  return withTenant(g.shopId, async (trx) => ({
    shortOws: (await trx('order_warehouse_status').where({ lasyncro_order_id: g.short.orderId }).first('status'))?.status,
    batch: (await trx('pick_batches').where({ shop_id: g.shopId, pick_batch_id: g.batchId }).first('status'))?.status,
    shortPackScans: await trx('pack_scan_log').where({ shop_id: g.shopId, lasyncro_order_id: g.short.orderId })
      .orderBy('scanned_at').select('quantity_confirmed', 'status'),
    pickScans: await trx('pick_scan_log').where({ shop_id: g.shopId, pick_batch_id: g.batchId })
      .orderBy('scan_id').select('scan_id', 'lasyncro_line_item_id', 'quantity_confirmed', 'status'),
    shortInvoiceJobs: Number((await trx('barcode_print_jobs')
      .where({ shop_id: g.shopId, lasyncro_order_id: g.short.orderId, label_type: 'invoice' }).count('* as c'))[0].c),
    shortLabels: Number((await trx('order_shipment_tracking')
      .where({ shop_id: g.shopId, lasyncro_order_id: g.short.orderId }).count('* as c'))[0].c),
    usage: Number((await trx('shop_usage_metrics').where({ id: g.usagePeriodId, shop_id: g.shopId }).first('shipped_orders'))
      ?.shipped_orders),
    decisions: await trx('pack_decision_requests').where({ shop_id: g.shopId, lasyncro_order_id: g.short.orderId })
      .orderBy('id').select('id', 'question', 'status', 'partial_shipment'),
    shortSessions: (await trx('pack_order_sessions').where({ shop_id: g.shopId, lasyncro_order_id: g.short.orderId })
      .orderBy('generation').select('generation', 'operator_id', 'status')).map((s: any) => ({ ...s, generation: Number(s.generation) })),
  }));
}

beforeEach(() => mockDispatchNotification.mockClear());

describe('SF-PACK-B2-1-DECISION-ACCESS-CORRECTION-001', () => {
  it('DA1 — a Pick-deficit order can open a decision-only session and raise ship_partial bound to it (deadlock reproduction)', async () => {
    const g = await deficitBatch();
    const before = await snapshot(g);
    const eligibility = await eligibilityStatus(g, g.short);
    const opened = await open(g.fx.A.token, g.batchId, g.short.orderId);
    const afterOpen = await snapshot(g);
    const raised = await raise(g.fx.A.token, g, g.short, 'ship_partial', sid(opened));
    const after = await snapshot(g);
    expect({
      eligibility,
      open: { ...r(opened), decision_only: opened.body?.decision_only, generation: opened.body?.pack_session?.generation },
      // Opening is not Pack work: no status move, no invoice job, no Pack evidence.
      openSideEffects: {
        shortOws: afterOpen.shortOws, batch: afterOpen.batch, invoice: afterOpen.shortInvoiceJobs,
        packScans: afterOpen.shortPackScans.length, usage: afterOpen.usage,
      },
      raise: r(raised),
      decisions: after.decisions.map((d: any) => ({ question: d.question, status: d.status })),
      sessions: after.shortSessions,
    }).toEqual({
      eligibility: 'authorization_required',
      open: { status: 200, error: undefined, decision_only: true, generation: 1 },
      openSideEffects: { shortOws: before.shortOws, batch: before.batch, invoice: 0, packScans: 0, usage: USED },
      raise: { status: 201, error: undefined },
      decisions: [{ question: 'ship_partial', status: 'pending' }],
      sessions: [{ generation: 1, operator_id: g.fx.A.userId, status: 'active' }],
    });
  });

  it('DA2 — a decision-only session cannot confirm, close, bill or label; nothing changes', async () => {
    const g = await deficitBatch();
    // The healthy order opens normally, so the batch is in packing and every
    // refusal below is the eligibility gate, not the batch lifecycle.
    expect((await open(g.fx.B.token, g.batchId, g.healthy.orderId)).status).toBe(200);
    const opened = await open(g.fx.A.token, g.batchId, g.short.orderId);
    expect({ status: opened.status, decision_only: opened.body?.decision_only }).toEqual({ status: 200, decision_only: true });
    const before = await snapshot(g);
    const scan1 = await productScan(g.fx.A.token, g, g.short, 1, sid(opened));
    const scan2 = await productScan(g.fx.A.token, g, g.short, 2, sid(opened));
    const close = await lso(g.fx.A.token, g, g.short, sid(opened));
    const lbl = await label(g.fx.shop.ownerToken, g, g.short);
    expect({
      scan1: r(scan1), scan2: r(scan2), close: r(close), label: r(lbl),
      state: await snapshot(g),
    }).toEqual({
      scan1: { status: 409, error: 'PACK_ORDER_NOT_AUTHORIZED' },
      scan2: { status: 409, error: 'PACK_ORDER_NOT_AUTHORIZED' },
      close: { status: 409, error: 'order_not_pack_authorized' },
      label: { status: 409, error: 'LABEL_ORDER_NOT_PACKED' },
      state: before,
    });
    expect(before).toMatchObject({ shortOws: 'picked', batch: 'packing', shortPackScans: [], shortInvoiceJobs: 0, usage: USED });
  });

  it('DA3 — after an approved partial decision the same session resumes, packs exactly the picked quantity and meters once', async () => {
    const g = await deficitBatch();
    const opened = await open(g.fx.A.token, g.batchId, g.short.orderId);
    const raised = await raise(g.fx.A.token, g, g.short, 'ship_partial', sid(opened));
    expect(raised.status).toBe(201);
    const resolved = await resolve(g.fx.shop.ownerToken, raised.body.request.id, {
      status: 'approved', partial_shipment: true, note: 'DAC ship what was picked',
    });
    expect(resolved.status).toBe(200);
    const pickBefore = (await snapshot(g)).pickScans;
    const resumed = await open(g.fx.A.token, g.batchId, g.short.orderId);
    const afterResume = await snapshot(g);
    const over = await productScan(g.fx.A.token, g, g.short, 2, sid(resumed));
    const afterOver = await snapshot(g);
    const final = await productScan(g.fx.A.token, g, g.short, 1, sid(resumed));
    const replay = await productScan(g.fx.A.token, g, g.short, 1, sid(resumed));
    const after = await snapshot(g);
    expect({
      resumed: {
        status: resumed.status, resumed: resumed.body?.resumed, decision_only: resumed.body?.decision_only,
        sameSession: sid(resumed) === sid(opened), generation: resumed.body?.pack_session?.generation,
      },
      afterResume: { shortOws: afterResume.shortOws, batch: afterResume.batch, invoice: afterResume.shortInvoiceJobs },
      over: { refused: over.status === 409, wroteNothing: afterOver.shortPackScans.length === 0 && afterOver.usage === USED },
      final: { status: final.status, packed: final.body?.order_packed },
      replayRefused: replay.status >= 400 && replay.status < 500,
      shortOws: after.shortOws,
      packScans: after.shortPackScans,
      pickEvidencePreserved: JSON.stringify(after.pickScans) === JSON.stringify(pickBefore),
      usage: after.usage,
      sessions: after.shortSessions,
    }).toEqual({
      resumed: { status: 200, resumed: true, decision_only: false, sameSession: true, generation: 1 },
      afterResume: { shortOws: 'packing', batch: 'packing', invoice: 1 },
      over: { refused: true, wroteNothing: true },
      final: { status: 201, packed: true },
      replayRefused: true,
      shortOws: 'packed',
      packScans: [{ quantity_confirmed: 1, status: 'confirmed' }],
      pickEvidencePreserved: true,
      usage: USED + 1,
      sessions: [{ generation: 1, operator_id: g.fx.A.userId, status: 'closed' }],
    });
  });

  it('DA4 — a held order resumes decision-only: no duplicate decision, no continuation, no status reset', async () => {
    const g = await deficitBatch();
    // The healthy order opens normally, so the batch is in packing and the
    // scan refusal below is the eligibility gate, not the batch lifecycle.
    expect((await open(g.fx.B.token, g.batchId, g.healthy.orderId)).status).toBe(200);
    const opened = await open(g.fx.A.token, g.batchId, g.short.orderId);
    const raised = await raise(g.fx.A.token, g, g.short, 'hold_and_requeue', sid(opened));
    expect(raised.status).toBe(201);
    expect((await resolve(g.fx.shop.ownerToken, raised.body.request.id, { status: 'rejected', note: 'DAC hold' })).status).toBe(200);
    const before = await snapshot(g);
    const resumed = await open(g.fx.A.token, g.batchId, g.short.orderId);
    const again = await raise(g.fx.A.token, g, g.short, 'ship_partial', sid(resumed));
    const reResolve = await resolve(g.fx.shop.ownerToken, raised.body.request.id, { status: 'approved', partial_shipment: true });
    const scan = await productScan(g.fx.A.token, g, g.short, 1, sid(resumed));
    const after = await snapshot(g);
    expect({
      eligibility: await eligibilityStatus(g, g.short),
      resumed: { status: resumed.status, decision_only: resumed.body?.decision_only, sameSession: sid(resumed) === sid(opened) },
      again: { status: again.status, sameRequest: again.body?.request?.id === raised.body.request.id, requestStatus: again.body?.request?.status },
      reResolveRefused: reResolve.status >= 400 && reResolve.status < 500,
      scan: r(scan),
      state: { ...after, shortSessions: undefined },
    }).toEqual({
      eligibility: 'held',
      resumed: { status: 200, decision_only: true, sameSession: true },
      again: { status: 201, sameRequest: true, requestStatus: 'rejected' },
      reResolveRefused: true,
      scan: { status: 409, error: 'PACK_ORDER_NOT_AUTHORIZED' },
      state: { ...before, shortSessions: undefined },
    });
    expect(before).toMatchObject({ shortOws: 'picked', shortPackScans: [], shortInvoiceJobs: 0, usage: USED });
  });

  it('DA5 — same-order exclusion, generation fencing, tenant isolation and resolver authority fail closed', async () => {
    const g = await deficitBatch();
    const other = await fixture(); // a second tenant
    const opened = await open(g.fx.A.token, g.batchId, g.short.orderId);
    const peerOpen = await open(g.fx.B.token, g.batchId, g.short.orderId);
    const peerWithHoldersToken = await raise(g.fx.B.token, g, g.short, 'ship_partial', sid(opened));
    const peerTokenless = await raise(g.fx.B.token, g, g.short, 'ship_partial');
    const forged = await raise(g.fx.A.token, g, g.short, 'ship_partial', crypto.randomUUID());
    const foreignOpen = await open(other.shop.ownerToken, g.batchId, g.short.orderId);
    const foreignRaise = await raise(other.shop.ownerToken, g, g.short, 'ship_partial', sid(opened));
    const before = await snapshot(g);
    const raised = await raise(g.fx.A.token, g, g.short, 'ship_partial', sid(opened));
    const operatorResolve = await resolve(g.fx.B.token, raised.body?.request?.id, { status: 'approved', partial_shipment: true });
    const after = await snapshot(g);
    expect({
      opened: { status: opened.status, decision_only: opened.body?.decision_only },
      peerOpen: r(peerOpen),
      peerWithHoldersToken: r(peerWithHoldersToken),
      peerTokenless: r(peerTokenless),
      forged: r(forged),
      foreignOpen: foreignOpen.status,
      foreignRaise: foreignRaise.status,
      refusalsWroteNothing: before.decisions.length,
      raised: raised.status,
      operatorResolve: operatorResolve.status,
      decisions: after.decisions.map((d: any) => d.status),
      sessions: after.shortSessions,
    }).toEqual({
      opened: { status: 200, decision_only: true },
      peerOpen: { status: 409, error: 'PACK_SESSION_HELD_BY_OTHER' },
      peerWithHoldersToken: { status: 409, error: 'PACK_SESSION_SUPERSEDED' },
      peerTokenless: { status: 409, error: 'PACK_SESSION_REQUIRED' },
      forged: { status: 409, error: 'PACK_SESSION_SUPERSEDED' },
      foreignOpen: 404,
      foreignRaise: 404,
      refusalsWroteNothing: 0,
      raised: 201,
      operatorResolve: 403,
      decisions: ['pending'],
      sessions: [{ generation: 1, operator_id: g.fx.A.userId, status: 'active' }],
    });
  });

  it('DA6 — a cancelled deficit order stays inaccessible: no session, no decision', async () => {
    const g = await deficitBatch();
    await cancelCanonically(g.shopId, g.short.orderId);
    const opened = await open(g.fx.A.token, g.batchId, g.short.orderId);
    const raised = await raise(g.fx.A.token, g, g.short, 'ship_partial');
    const after = await snapshot(g);
    expect({ open: r(opened), raiseRefused: raised.status >= 400 && raised.status < 500, decisions: after.decisions, sessions: after.shortSessions })
      .toEqual({ open: { status: 409, error: 'PACK_ORDER_NOT_STARTABLE' }, raiseRefused: true, decisions: [], sessions: [] });
  });
});

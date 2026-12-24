/**
 * GH-1234 — partial-shipment approval is scoped to the order line it names.
 *
 * Root cause: pack_decision_requests stores the approved line, but Pack
 * eligibility dropped it and accepted ANY approved partial decision as approval
 * of the whole order. An order with two short lines could therefore be packed
 * and closed after the owner had approved only one of them.
 *
 * Contract: every short line needs its own approved partial decision; approval
 * of any other line authorizes nothing; a hold on any line holds the order.
 * Picked-quantity ceilings and already-packed orders are unchanged.
 *
 * Real FT2 install, release, product-only Pick and real routes on a disposable
 * database. Only the notification dispatcher is mocked.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import {
  getBatchPackEligibility, isHeldForFulfillmentDeficit,
} from 'api-src/services/wms/packEligibility.service';
import { app, claim, complete, fixture, seedOrder, type Fx } from './pick-assign-sf-01.fixture';

jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: jest.fn().mockResolvedValue(undefined),
}));

jest.setTimeout(240_000);
afterAll(async () => { await db.destroy(); });

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

// ── fixture ─────────────────────────────────────────────────────────────────

/** `found` < `ordered` is reported by Pick as short_pick; equal is a normal full pick. */
interface LineSpec { ordered: number; found: number }
interface Line { lineItemId: string; barcode: string; found: number }
interface G {
  fx: Fx; shopId: number; batchId: string;
  healthy: { orderId: string; barcode: string };
  target: { orderId: string; A: Line; B: Line };
}

/** One batch: a healthy 1-unit order and a two-product order whose lines follow the given Pick outcomes. */
async function batchWith(a: LineSpec, b: LineSpec): Promise<G> {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  const [v1, v2] = fx.variants;
  const healthyId = await seedOrder(shopId, v1, 1);
  const targetId = await seedOrder(shopId, v1, a.ordered);
  const now = new Date();
  await withTenant(shopId, (trx) => trx('order_line_items').insert({
    lasyncro_line_item_id: crypto.randomUUID(), lasyncro_order_id: targetId,
    lasyncro_product_id: v2.lasyncro_product_id, lasyncro_variant_id: v2.lasyncro_variant_id,
    sku: null, title: 'GH-1234 second line', quantity: b.ordered, unit_price: '10.00',
    line_total: (10 * b.ordered).toFixed(2), created_at: now, updated_at: now,
  }));

  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: [healthyId, targetId], exclusive: true });
  expect({ status: rel.status, body: rel.body }).toMatchObject({ status: 201, body: { order_count: 2 } });
  const batchId = rel.body.pick_batch_id as string;
  const allocs: any[] = await withTenant(shopId, (trx) => trx('pick_reservation_allocations as pra')
    .join('order_line_items as oli', 'oli.lasyncro_line_item_id', 'pra.lasyncro_line_item_id')
    .where({ 'pra.shop_id': shopId, 'pra.pick_batch_id': batchId })
    .select('pra.*', 'oli.lasyncro_order_id'));
  expect(allocs).toHaveLength(3); // one allocation per line
  const gen = (await claim(fx.A.token, batchId)).body.pick_claim_generation;

  const barcodeOf = async (variantId: string) => {
    const row = await withTenant(shopId, (trx) =>
      trx('variants').where({ shop_id: shopId, lasyncro_variant_id: variantId }).first('barcode'));
    expect(row?.barcode).toBeTruthy();
    return row.barcode as string;
  };
  const [bc1, bc2] = [await barcodeOf(v1.lasyncro_variant_id), await barcodeOf(v2.lasyncro_variant_id)];

  const pickLine = async (alloc: any, found: number) => {
    const ordered = Number(alloc.quantity);
    const common = {
      lasyncro_line_item_id: alloc.lasyncro_line_item_id, lasyncro_variant_id: alloc.lasyncro_variant_id,
      reservation_allocation_id: alloc.allocation_id, location_code: alloc.location_code, pick_claim_generation: gen,
    };
    const res = found === ordered
      ? await request(app).post('/api/v1/wms/pick/scan').set(bearer(fx.A.token))
        .send({ ...common, pick_batch_id: batchId, quantity_confirmed: ordered })
      : await request(app).post(`/api/v1/wms/batch/${batchId}/exception`).set(bearer(fx.A.token)).send({
        ...common, exception_type: 'short_pick', stage: 'pick', quantity_required: ordered,
        quantity_found: found, device_event_id: crypto.randomUUID(),
        // Found units need a real product scan (PICK_PRODUCT_VERIFICATION_REQUIRED).
        scanned_product_value: alloc.lasyncro_variant_id === v1.lasyncro_variant_id ? bc1 : bc2,
      });
    expect({ status: res.status, body: res.body }).toMatchObject({ status: 201 });
  };
  const allocOf = (orderId: string, variantId: string) => {
    const row = allocs.find((x) => x.lasyncro_order_id === orderId && x.lasyncro_variant_id === variantId);
    expect(row).toBeTruthy();
    return row;
  };
  const ah = allocOf(healthyId, v1.lasyncro_variant_id);
  const aa = allocOf(targetId, v1.lasyncro_variant_id);
  const ab = allocOf(targetId, v2.lasyncro_variant_id);
  await pickLine(ah, 1);
  await pickLine(aa, a.found);
  await pickLine(ab, b.found);
  expect((await complete(fx.A.token, batchId, gen)).status).toBe(200);

  return {
    fx, shopId, batchId,
    healthy: { orderId: healthyId, barcode: bc1 },
    target: {
      orderId: targetId,
      A: { lineItemId: aa.lasyncro_line_item_id, barcode: bc1, found: a.found },
      B: { lineItemId: ab.lasyncro_line_item_id, barcode: bc2, found: b.found },
    },
  };
}

const twoShortLines = () => batchWith({ ordered: 3, found: 2 }, { ordered: 2, found: 1 });

// ── routes ──────────────────────────────────────────────────────────────────

const open = async (token: string, g: G, orderId: string) => {
  const res = await request(app).post(`/api/v1/wms/batch/${g.batchId}/pack/orders/${orderId}/open`).set(bearer(token)).send({});
  return { status: res.status, decisionOnly: res.body?.decision_only, session: res.body?.pack_session?.id as string };
};
const raise = (g: G, line: Line, session: string, question: 'ship_partial' | 'hold_and_requeue' = 'ship_partial') =>
  request(app).post('/api/v1/wms/pack/decision-request').set(bearer(g.fx.A.token)).send({
    pick_batch_id: g.batchId, lasyncro_order_id: g.target.orderId, lasyncro_line_item_id: line.lineItemId,
    exception_type: 'short_pick', question, pack_session_id: session,
  });
const resolve = (g: G, requestId: string, body: Record<string, unknown>) =>
  request(app).post(`/api/v1/wms/pack/decision-request/${requestId}/resolve`).set(bearer(g.fx.shop.ownerToken)).send(body);
const scan = async (token: string, g: G, orderId: string, barcode: string, quantity: number, session: string) => {
  const res = await request(app).post('/api/v1/wms/pack/scan').set(bearer(token)).send({
    pick_batch_id: g.batchId, lasyncro_order_id: orderId, quantity_confirmed: quantity, scanned_value: barcode,
    client_event_id: crypto.randomUUID(), pack_session_id: session,
  });
  return { status: res.status, error: res.body?.error, packed: res.body?.order_packed };
};
/** Legacy closure path: scanning the order's own barcode. */
const closeByOrderScan = async (g: G, session: string) => {
  const row = await withTenant(g.shopId, (trx) =>
    trx('orders').where({ shop_id: g.shopId, lasyncro_order_id: g.target.orderId }).first('wms_barcode'));
  const res = await request(app).post('/api/v1/wms/pack/free-scan').set(bearer(g.fx.A.token))
    .send({ scanned_value: row.wms_barcode, pack_session_id: session });
  return { status: res.status, error: res.body?.error };
};

async function approve(g: G, line: Line, session: string) {
  const raised = await raise(g, line, session);
  expect(raised.status).toBe(201);
  expect(raised.body.request.status).toBe('pending');
  expect((await resolve(g, raised.body.request.id, { status: 'approved', partial_shipment: true })).status).toBe(200);
}

const eligibility = (g: G) => withTenant(g.shopId, async (trx) => {
  const e = (await getBatchPackEligibility(trx, { shopId: g.shopId, pickBatchId: g.batchId })).get(g.target.orderId)!;
  const packable = (l: Line) => e.lines.find((x) => x.lasyncroLineItemId === l.lineItemId)!.packableQuantity;
  return {
    status: e.status, packable: e.packable, blocksBatch: isHeldForFulfillmentDeficit(e),
    A: packable(g.target.A), B: packable(g.target.B),
  };
});

/** Everything a refused Pack attempt on the target order must leave untouched. */
const packState = (g: G) => withTenant(g.shopId, async (trx) => ({
  order: (await trx('order_warehouse_status').where({ lasyncro_order_id: g.target.orderId }).first('status')).status,
  lines: await trx('order_line_item_warehouse_status').where({ shop_id: g.shopId })
    .whereIn('lasyncro_line_item_id', [g.target.A.lineItemId, g.target.B.lineItemId])
    .orderBy('lasyncro_line_item_id').select('lasyncro_line_item_id', 'status'),
  packScans: Number((await trx('pack_scan_log')
    .where({ shop_id: g.shopId, lasyncro_order_id: g.target.orderId }).count('* as c'))[0].c),
  parcels: Number((await trx('pack_parcels')
    .where({ shop_id: g.shopId, lasyncro_order_id: g.target.orderId }).count('* as c'))[0].c),
  invoiceJobs: Number((await trx('barcode_print_jobs')
    .where({ shop_id: g.shopId, lasyncro_order_id: g.target.orderId, label_type: 'invoice' }).count('* as c'))[0].c),
}));
const batchStatus = (g: G) => withTenant(g.shopId, async (trx) =>
  (await trx('pick_batches').where({ shop_id: g.shopId, pick_batch_id: g.batchId }).first('status')).status as string);

const BLOCKED = { packable: false, blocksBatch: true, A: 0, B: 0 };

/** Every Pack entry point refuses the target order, and nothing is written. */
async function expectPackRefused(g: G, session: string) {
  const before = await packState(g);
  const reopened = await open(g.fx.A.token, g, g.target.orderId);
  const scans = [];
  for (const line of [g.target.A, g.target.B]) {
    scans.push(await scan(g.fx.A.token, g, g.target.orderId, line.barcode, 1, session));
  }
  const close = await closeByOrderScan(g, session);
  expect({
    reopened: { status: reopened.status, decisionOnly: reopened.decisionOnly }, scans, close, state: await packState(g),
  }).toEqual({
    reopened: { status: 200, decisionOnly: true },
    scans: [
      { status: 409, error: 'PACK_ORDER_NOT_AUTHORIZED', packed: undefined },
      { status: 409, error: 'PACK_ORDER_NOT_AUTHORIZED', packed: undefined },
    ],
    close: { status: 409, error: 'order_not_pack_authorized' },
    state: before,
  });
}

/** Opens the healthy order (batch → packing, so refusals are never the batch lifecycle) and the target. */
async function openBoth(g: G) {
  const healthy = await open(g.fx.B.token, g, g.healthy.orderId);
  expect({ status: healthy.status, decisionOnly: healthy.decisionOnly }).toEqual({ status: 200, decisionOnly: false });
  const target = await open(g.fx.A.token, g, g.target.orderId);
  expect({ status: target.status, decisionOnly: target.decisionOnly }).toEqual({ status: 200, decisionOnly: true });
  return { healthy: healthy.session, target: target.session };
}

describe('GH-1234 — each short line needs its own partial-shipment approval', () => {
  it('a/e/f — A approved leaves B unauthorized (missing, then pending); a sibling order still packs; approving B resumes Pack', async () => {
    const g = await twoShortLines();
    const s = await openBoth(g);
    await approve(g, g.target.A, s.target);

    expect(await eligibility(g)).toEqual({ status: 'authorization_required', ...BLOCKED });
    await expectPackRefused(g, s.target);

    // f — the healthy order of the same batch is unaffected.
    expect(await scan(g.fx.B.token, g, g.healthy.orderId, g.healthy.barcode, 1, s.healthy))
      .toEqual({ status: 201, error: undefined, packed: true });
    expect(await batchStatus(g)).toBe('packing');

    const pendingB = await raise(g, g.target.B, s.target);
    expect(pendingB.status).toBe(201);
    expect(await eligibility(g)).toEqual({ status: 'authorization_required', ...BLOCKED });
    await expectPackRefused(g, s.target);

    // e — the missing decision was requestable from the blocked state; approving it resumes Pack.
    expect((await resolve(g, pendingB.body.request.id, { status: 'approved', partial_shipment: true })).status).toBe(200);
    const resumed = await open(g.fx.A.token, g, g.target.orderId);
    expect({ ...resumed }).toEqual({ status: 200, decisionOnly: false, session: s.target });
    expect(await scan(g.fx.A.token, g, g.target.orderId, g.target.A.barcode, 2, s.target))
      .toEqual({ status: 201, error: undefined, packed: false });
    expect(await scan(g.fx.A.token, g, g.target.orderId, g.target.B.barcode, 1, s.target))
      .toEqual({ status: 201, error: undefined, packed: true });
    expect(await batchStatus(g)).toBe('pack_complete');
  });

  it('b — a rejected or not-partial decision on B holds the whole order although A is approved', async () => {
    for (const decision of [{ status: 'rejected' }, { status: 'approved', partial_shipment: false }]) {
      const g = await twoShortLines();
      const s = await openBoth(g);
      await approve(g, g.target.A, s.target);
      const onB = await raise(g, g.target.B, s.target, 'hold_and_requeue');
      expect((await resolve(g, onB.body.request.id, decision)).status).toBe(200);
      expect(await eligibility(g)).toEqual({ status: 'held', ...BLOCKED });
      await expectPackRefused(g, s.target);
    }
  });

  it('c — both lines approved: packable up to each line\'s own picked quantity, never beyond', async () => {
    const g = await twoShortLines();
    const s = await openBoth(g);
    await approve(g, g.target.A, s.target);
    await approve(g, g.target.B, s.target);
    expect(await eligibility(g)).toEqual({ status: 'approved_partial', packable: true, blocksBatch: false, A: 2, B: 1 });
    await open(g.fx.A.token, g, g.target.orderId);
    const before = await packState(g);
    const overA = await scan(g.fx.A.token, g, g.target.orderId, g.target.A.barcode, 3, s.target);
    const overB = await scan(g.fx.A.token, g, g.target.orderId, g.target.B.barcode, 2, s.target);
    expect([overA.status, overB.status]).toEqual([409, 409]);
    expect(await packState(g)).toEqual(before);
  });

  it('d — approving a healthy line never authorizes the short line; approving the short line itself does', async () => {
    const g = await batchWith({ ordered: 1, found: 1 }, { ordered: 2, found: 1 });
    const s = await openBoth(g);
    await approve(g, g.target.A, s.target); // A was picked in full
    expect(await eligibility(g)).toEqual({ status: 'authorization_required', ...BLOCKED });
    await expectPackRefused(g, s.target);
    await approve(g, g.target.B, s.target);
    expect(await eligibility(g)).toEqual({ status: 'approved_partial', packable: true, blocksBatch: false, A: 1, B: 1 });
  });

  it('g — an order packed under the former order-level approval is not re-judged and does not block its batch', async () => {
    const g = await twoShortLines();
    const s = await openBoth(g);
    await approve(g, g.target.A, s.target);
    await approve(g, g.target.B, s.target);
    await open(g.fx.A.token, g, g.target.orderId);
    await scan(g.fx.A.token, g, g.target.orderId, g.target.A.barcode, 2, s.target);
    expect((await scan(g.fx.A.token, g, g.target.orderId, g.target.B.barcode, 1, s.target)).packed).toBe(true);
    // Reproduce the pre-GH-1234 record: packed while B's decision was still pending.
    await withTenant(g.shopId, (trx) => trx('pack_decision_requests')
      .where({ shop_id: g.shopId, lasyncro_line_item_id: g.target.B.lineItemId })
      .update({ status: 'pending', partial_shipment: null, resolved_by: null, resolved_at: null }));

    expect(await eligibility(g)).toMatchObject({ status: 'approved_partial', packable: true, blocksBatch: false });
    // The explicit completion command is not refused for this order (the healthy order is still open).
    const early = await request(app).post(`/api/v1/wms/batch/${g.batchId}/pack-complete`).set(bearer(g.fx.shop.ownerToken)).send({});
    expect({ status: early.status, error: early.body?.error }).toEqual({ status: 409, error: 'BATCH_PACKING_INCOMPLETE' });
    expect((await scan(g.fx.B.token, g, g.healthy.orderId, g.healthy.barcode, 1, s.healthy)).packed).toBe(true);
    expect(await batchStatus(g)).toBe('pack_complete');
  });

  it('h — the shortage an approval covers cannot change afterwards: Pick is closed and a Pack report creates no shortage', async () => {
    const g = await batchWith({ ordered: 3, found: 2 }, { ordered: 2, found: 2 });
    const s = await openBoth(g);
    await approve(g, g.target.A, s.target);
    const approved = { status: 'approved_partial', packable: true, blocksBatch: false, A: 2, B: 2 };
    expect(await eligibility(g)).toEqual(approved);
    const lineOf = async (l: Line) => withTenant(g.shopId, (trx) =>
      trx('pick_reservation_allocations').where({ shop_id: g.shopId, lasyncro_line_item_id: l.lineItemId }).first());
    const b = await lineOf(g.target.B);
    const report = (stage: 'pick' | 'pack') => request(app).post(`/api/v1/wms/batch/${g.batchId}/exception`)
      .set(bearer(g.fx.A.token)).send({
        lasyncro_line_item_id: b.lasyncro_line_item_id, lasyncro_variant_id: b.lasyncro_variant_id,
        reservation_allocation_id: b.allocation_id, location_code: b.location_code, exception_type: 'item_missing',
        stage, quantity_required: 2, quantity_found: 0, device_event_id: crypto.randomUUID(),
        ...(stage === 'pack' ? { pack_session_id: s.target } : { pick_claim_generation: '1' }),
      });
    const latePick = await report('pick');
    expect({ status: latePick.status, code: latePick.body?.code }).toEqual({ status: 409, code: 'PICK_BATCH_NOT_PICKING' });
    expect((await report('pack')).status).toBe(201);
    // B still owes its two picked units; nothing may ship short of them under A's approval.
    expect(await eligibility(g)).toEqual(approved);
  });
});

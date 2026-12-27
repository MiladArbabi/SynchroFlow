/**
 * SF-PACK-GENERIC-ENTRY-01 — generic-only Pack entry by assigned order.
 *
 * Owner-ratified: a Pack job containing only generic products must be
 * accessible without an LSU barcode. The operator SELECTS an eligible Pack
 * order in the batch; the server establishes and verifies batch/order context
 * (POST /batch/:batchId/pack/orders/:orderId/open), then the operator scans the
 * product barcode (UQ-07, server-resolved) and Pack completes automatically.
 * A product barcode alone never selects an order.
 *
 * Real FT2 install, release, product-only Pick at the warehouse root, real
 * routes. No mocks, no carrier, no Shopify fulfillment.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { app, claim, complete, createMember, fixture, seedOrder, shortPick, type Fx } from './pick-assign-sf-01.fixture';

jest.setTimeout(180_000);
afterAll(async () => { await db.destroy(); });

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const rootOf = (fx: Fx) => `WH-${fx.shop.shopId}-ROOT`;

interface Batch {
  fx: Fx; shopId: number; token: string; batchId: string; variantId: string;
  orders: { orderId: string; lineItemId: string; quantity: number }[];
}

/**
 * One batch of product-only orders of the SAME variant, Picked at the root and
 * Pick-completed. `short` marks an order whose line is short-picked (1 found)
 * with no owner decision — i.e. held / not Pack-authorized.
 */
async function genericBatch(quantities: number[], opts: { short?: number } = {}): Promise<Batch> {
  const fx = await fixture();
  const v = fx.variants[0];
  const orderIds: string[] = [];
  for (const q of quantities) orderIds.push(await seedOrder(fx.shop.shopId, v, q));
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: orderIds, exclusive: true });
  expect({ status: rel.status, body: rel.body }).toMatchObject({ status: 201 });
  const batchId = rel.body.pick_batch_id as string;
  const allocs = await withTenant(fx.shop.shopId, (trx) => trx('pick_reservation_allocations as pra')
    .join('order_line_items as oli', 'oli.lasyncro_line_item_id', 'pra.lasyncro_line_item_id')
    .where({ 'pra.shop_id': fx.shop.shopId, 'pra.pick_batch_id': batchId })
    .select('pra.*', 'oli.lasyncro_order_id'));
  expect(allocs.map((a: any) => a.location_code)).toEqual(allocs.map(() => rootOf(fx)));
  const gen = (await claim(fx.A.token, batchId)).body.pick_claim_generation;
  const orders: Batch['orders'] = [];
  for (const [i, orderId] of orderIds.entries()) {
    const a = allocs.find((x: any) => x.lasyncro_order_id === orderId);
    if (opts.short === i) {
      // #1359: units found on a short pick need a real product scan.
      const { barcode } = await withTenant(fx.shop.shopId, (trx) => trx('variants')
        .where({ shop_id: fx.shop.shopId, lasyncro_variant_id: v.lasyncro_variant_id }).first('barcode'));
      expect(barcode).toBeTruthy();
      const ex = await shortPick(fx.A.token, batchId, a, gen, barcode);
      expect({ status: ex.status, body: ex.body }).toMatchObject({ status: 201 });
    } else {
      const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(fx.A.token)).send({
        pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
        reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: Number(a.quantity),
        pick_claim_generation: gen,
      });
      expect({ status: pick.status, body: pick.body }).toMatchObject({ status: 201 });
    }
    orders.push({ orderId, lineItemId: a.lasyncro_line_item_id, quantity: quantities[i] });
  }
  expect((await complete(fx.A.token, batchId, gen)).status).toBe(200);
  return { fx, shopId: fx.shop.shopId, token: fx.A.token, batchId, variantId: v.lasyncro_variant_id, orders };
}

async function productBarcode(b: Batch): Promise<string> {
  const row = await withTenant(b.shopId, (trx) =>
    trx('variants').where({ shop_id: b.shopId, lasyncro_variant_id: b.variantId }).first('barcode'));
  expect(row?.barcode).toBeTruthy();
  return row.barcode as string;
}

const packSessions = new Map<string, string>();
const sessionKey = (batchId: string, orderId: string, token: string) => `${batchId}:${orderId}:${token}`;
const openOrder = async (b: Batch, orderId: string, token: string = b.token, batchId: string = b.batchId) => {
  const res = await request(app).post(`/api/v1/wms/batch/${batchId}/pack/orders/${orderId}/open`).set(bearer(token)).send({});
  if (res.status === 200 && res.body.pack_session?.id) packSessions.set(sessionKey(batchId, orderId, token), res.body.pack_session.id);
  return res;
};

const productScan = (b: Batch, orderId: string, barcode: string, quantity = 1, token: string = b.token) =>
  request(app).post('/api/v1/wms/pack/scan').set(bearer(token)).send({
    pick_batch_id: b.batchId, lasyncro_order_id: orderId, quantity_confirmed: quantity, scanned_value: barcode,
    client_event_id: crypto.randomUUID(), pack_session_id: packSessions.get(sessionKey(b.batchId, orderId, token)),
  });

/** Full persisted Pack + inventory state of the batch (every order in it). */
async function state(b: Batch) {
  const orderIds = b.orders.map((o) => o.orderId);
  return withTenant(b.shopId, async (trx) => ({
    batch: await trx('pick_batches').where({ shop_id: b.shopId, pick_batch_id: b.batchId })
      .first('status', 'packed_by', 'units_packed', 'pack_claimed_at', 'pack_completed_at'),
    ows: await trx('order_warehouse_status').whereIn('lasyncro_order_id', orderIds)
      .orderBy('lasyncro_order_id').select('lasyncro_order_id', 'status', 'packed_at'),
    packScans: await trx('pack_scan_log').where({ shop_id: b.shopId, pick_batch_id: b.batchId })
      .orderBy('scanned_at').select('lasyncro_order_id', 'lasyncro_unit_id', 'quantity_confirmed', 'status'),
    truth: await trx('inventory_truth').where({ shop_id: b.shopId, lasyncro_variant_id: b.variantId })
      .orderBy('location_code').select('*'),
    movements: await trx('inventory_movements').where({ shop_id: b.shopId, lasyncro_variant_id: b.variantId })
      .orderBy('lasyncro_inventory_movement_id').select('lasyncro_inventory_movement_id'),
    fulfillment: await trx('order_fulfillment_status').whereIn('lasyncro_order_id', orderIds)
      .orderBy('lasyncro_order_id').select('lasyncro_order_id', 'status'),
    shipments: await trx('order_shipment_tracking').where({ shop_id: b.shopId }).whereIn('lasyncro_order_id', orderIds)
      .select('id'),
  }));
}

const lineOf = (res: request.Response, lineItemId: string) =>
  (res.body.line_items ?? []).find((l: any) => l.lasyncro_line_item_id === lineItemId);

describe('SF-PACK-GENERIC-ENTRY-01', () => {
  it('1 — a generic-only single-unit order opens by selection (no LSU), then one product scan packs it automatically', async () => {
    const b = await genericBatch([1]);
    const [o] = b.orders;
    const before = await state(b);

    const opened = await openOrder(b, o.orderId);
    const afterOpen = await state(b);
    expect({
      status: opened.status, type: opened.body.type, order: opened.body.lasyncro_order_id, batch: opened.body.pick_batch_id,
      unit: opened.body.lasyncro_unit_id, packed: opened.body.order_packed,
      line: lineOf(opened, o.lineItemId) && {
        lsu: lineOf(opened, o.lineItemId).lsu_outstanding_quantity,
        generic: lineOf(opened, o.lineItemId).generic_remaining_quantity,
      },
    }).toEqual({
      status: 200, type: 'order_opened', order: o.orderId, batch: b.batchId,
      unit: null, packed: false, line: { lsu: 0, generic: 1 },
    });
    // Opening establishes context (batch claimed by this packer) and records no Pack evidence or stock change.
    expect({
      batch: { status: afterOpen.batch.status, packed_by: afterOpen.batch.packed_by, units_packed: afterOpen.batch.units_packed },
      orderStatus: afterOpen.ows[0].status, packScans: afterOpen.packScans,
      truth: afterOpen.truth, movements: afterOpen.movements,
    }).toEqual({
      batch: { status: 'packing', packed_by: b.fx.A.userId, units_packed: 0 },
      orderStatus: 'packing', packScans: [], truth: before.truth, movements: before.movements,
    });

    const scanned = await productScan(b, o.orderId, await productBarcode(b));
    const after = await state(b);
    expect({
      status: scanned.status, packed: scanned.body.order_packed,
      orderStatus: after.ows[0].status, fulfillment: after.fulfillment[0].status, shipments: after.shipments,
      truth: after.truth, movements: after.movements,
    }).toEqual({
      status: 201, packed: true, orderStatus: 'packed', fulfillment: 'pending', shipments: [],
      truth: before.truth, movements: before.movements,
    });
  });

  it('2 — a generic-only multi-unit order supports quantity confirmation up to its eligible quantity', async () => {
    const b = await genericBatch([3]);
    const [o] = b.orders;
    const barcode = await productBarcode(b);
    expect((await openOrder(b, o.orderId)).status).toBe(200);
    const two = await productScan(b, o.orderId, barcode, 2);
    expect({ status: two.status, complete: two.body.order_complete, packed: two.body.order_packed })
      .toEqual({ status: 201, complete: false, packed: false });
    const mid = await state(b);
    const excess = await productScan(b, o.orderId, barcode, 2);
    expect({ status: excess.status, state: await state(b) }).toEqual({ status: 409, state: mid });
    const last = await productScan(b, o.orderId, barcode, 1);
    expect({ status: last.status, packed: last.body.order_packed }).toEqual({ status: 201, packed: true });
  });

  it('3 — two orders sharing a variant: the product scan verifies only the selected order', async () => {
    const b = await genericBatch([1, 1]);
    const [o1, o2] = b.orders;
    const barcode = await productBarcode(b);
    expect((await openOrder(b, o1.orderId)).status).toBe(200);
    const s1 = await productScan(b, o1.orderId, barcode);
    expect({ status: s1.status, packed: s1.body.order_packed }).toEqual({ status: 201, packed: true });
    const after1 = await state(b);
    const o2Status = after1.ows.find((r: any) => r.lasyncro_order_id === o2.orderId);
    expect({
      o2: o2Status.status, o2Scans: after1.packScans.filter((r: any) => r.lasyncro_order_id === o2.orderId),
      batch: after1.batch.status,
    }).toEqual({ o2: 'picked', o2Scans: [], batch: 'packing' });

    // The same barcode against the completed order never spills into the sibling.
    const again = await productScan(b, o1.orderId, barcode);
    expect({ status: again.status, state: await state(b) }).toEqual({ status: 409, state: after1 });

    expect((await openOrder(b, o2.orderId)).status).toBe(200);
    const s2 = await productScan(b, o2.orderId, barcode);
    const after2 = await state(b);
    expect({ status: s2.status, packed: s2.body.order_packed, batchComplete: s2.body.batch_complete, batch: after2.batch.status })
      .toEqual({ status: 201, packed: true, batchComplete: true, batch: 'pack_complete' });
  });

  it('4 — held orders open decision-only; foreign-batch, other-packer, foreign-tenant and completed orders remain refused', async () => {
    const b = await genericBatch([1, 2], { short: 1 });
    const [healthy, held] = b.orders;
    const before = await state(b);

    const heldOpen = await openOrder(b, held.orderId);
    expect({ status: heldOpen.status, error: heldOpen.body?.error, state: await state(b) })
      .toEqual({ status: 200, error: undefined, state: before });
    expect(heldOpen.body.decision_only).toBe(true);

    const other = await genericBatch([1]);
    const notInBatch = await openOrder(b, other.orders[0].orderId);
    expect({ status: notInBatch.status, error: notInBatch.body?.error, state: await state(b) })
      .toEqual({ status: 404, error: 'PACK_ORDER_NOT_IN_BATCH', state: before });

    const foreign = await fixture();
    const foreignOpen = await openOrder(b, healthy.orderId, foreign.A.token);
    expect({ status: foreignOpen.status, state: await state(b) }).toEqual({ status: 404, state: before });

    // Healthy order opens and claims the batch for A; another packer cannot open it.
    expect((await openOrder(b, healthy.orderId)).status).toBe(200);
    const claimed = await state(b);
    const otherPacker = await createMember(b.shopId, 'packer-b');
    const stolen = await openOrder(b, healthy.orderId, otherPacker.token);
    expect({ status: stolen.status, error: stolen.body?.error, state: await state(b) })
      .toEqual({ status: 409, error: 'PACK_SESSION_HELD_BY_OTHER', state: claimed });

    // The held order resumes decision-only, never authorizing contents or moving stock.
    const heldAgain = await openOrder(b, held.orderId);
    expect({ status: heldAgain.status, error: heldAgain.body?.error, state: await state(b) })
      .toEqual({ status: 200, error: undefined, state: claimed });
    expect(heldAgain.body.decision_only).toBe(true);

    // Completed: once packed, the order cannot be reopened.
    expect((await productScan(b, healthy.orderId, await productBarcode(b))).body.order_packed).toBe(true);
    const done = await state(b);
    const reopen = await openOrder(b, healthy.orderId);
    expect({ status: reopen.status, error: reopen.body?.error, state: await state(b) })
      .toEqual({ status: 409, error: 'PACK_ORDER_ALREADY_PACKED', state: done });
  });

  it('5/6 — reopening (refresh) resumes the persisted session without re-claiming, duplicating evidence or moving stock', async () => {
    const b = await genericBatch([2]);
    const [o] = b.orders;
    const barcode = await productBarcode(b);
    const before = await state(b);
    expect((await openOrder(b, o.orderId)).status).toBe(200);
    expect((await productScan(b, o.orderId, barcode, 1)).status).toBe(201);
    const mid = await state(b);

    const resumed = await openOrder(b, o.orderId);
    const afterResume = await state(b);
    expect({
      status: resumed.status, type: resumed.body.type,
      line: { packed: lineOf(resumed, o.lineItemId).packed_quantity, generic: lineOf(resumed, o.lineItemId).generic_remaining_quantity },
      state: afterResume,
    }).toEqual({
      status: 200, type: 'order_opened', line: { packed: 1, generic: 1 }, state: mid,
    });

    const last = await productScan(b, o.orderId, barcode, 1);
    const final = await state(b);
    expect({
      packed: last.body.order_packed, scans: final.packScans.length, unitsPacked: final.batch.units_packed,
      orderStatus: final.ows[0].status, truth: final.truth, movements: final.movements,
      fulfillment: final.fulfillment[0].status, shipments: final.shipments,
    }).toEqual({
      packed: true, scans: 2, unitsPacked: 2, orderStatus: 'packed', truth: before.truth, movements: before.movements,
      fulfillment: 'pending', shipments: [],
    });
    // No second completion: a further scan is refused and nothing changes.
    const extra = await productScan(b, o.orderId, barcode, 1);
    expect({ status: extra.status, state: await state(b) }).toEqual({ status: 409, state: final });
  });
});

/**
 * SF-PACK-POSTGRESQL-CERTIFICATION-001 — Pack exception recovery on real
 * PostgreSQL (disposable synchroflow_test_* only).
 *
 * Real FT2 install, allocation-backed release, real short pick through HTTP,
 * real Pack session. Recovery runs through the shipped HTTP routes and the
 * shipped services; nothing is mocked.
 *
 * Two modes, selected by the certification runner:
 *  - default (candidate migrations as shipped): both temporary commit refusals
 *    must fire and leave no trace (Stage 2 refusal proof);
 *  - CERT_OVERLAY=1 (disposable-only overlay migration present): the functional
 *    stages run end to end with every other invariant still enforced.
 */
import crypto from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { app, claim, complete, createMember, fixture, seedOrder, shortPick, type Fx } from './pick-assign-sf-01.fixture';
import { appendPackExceptionSource } from 'api-src/services/wms/packExceptionCycle.service';
import { changeProblemCenterAccess } from 'api-src/services/permissions/problemCenterAccess.service';
import { unwindCancelledOrder, raiseProblemTask } from 'api-src/services/wms/cancellationUnwind.service';
import { confirmStow } from 'api-src/services/wms/stow.service';
import { getOrderPackEligibility } from 'api-src/services/wms/packEligibility.service';
import { executePackReplacementAcquisition } from 'api-src/services/wms/packOrderResolutionCommand.service';

jest.setTimeout(240_000);
// The overlay exists only in the disposable certification workspace, never in the candidate.
const OVERLAY = existsSync(join(__dirname, '../../../apps/backend/migrations/20261206140000_9999_disposable_certification_overlay.ts'));
// Certification history: REFUSALS = candidate still carries the temporary commit
// refusals; FUNCTIONAL = the recovery stages can commit (overlay, or final source).
const REFUSALS = readFileSync(join(__dirname, '../../../apps/backend/migrations/20261205130000_0246_pack_atomic_resolution.ts'), 'utf8')
  .includes('PACK_ATOMIC_RESOLUTION_TERMINAL_INTEGRATION_REQUIRED');
const FUNCTIONAL = OVERLAY || !REFUSALS;
const saved = { cycles: process.env.PACK_EXCEPTION_CYCLES_ENABLED };
beforeAll(() => { process.env.PACK_EXCEPTION_CYCLES_ENABLED = 'true'; });
afterAll(async () => {
  if (saved.cycles === undefined) delete process.env.PACK_EXCEPTION_CYCLES_ENABLED;
  else process.env.PACK_EXCEPTION_CYCLES_ENABLED = saved.cycles;
  await db.destroy();
});

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const rootOf = (fx: Fx) => `WH-${fx.shop.shopId}-ROOT`;
const uuid = () => crypto.randomUUID();

async function stockBin(fx: Fx, variantId: string, qty: number) {
  const shopId = fx.shop.shopId;
  const bin = `CERT-${crypto.randomBytes(3).toString('hex')}`;
  await withTenant(shopId, async (trx) => {
    const root = await trx('warehouse_locations').where({ shop_id: shopId, location_code: rootOf(fx) }).first('warehouse_id');
    await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: root.warehouse_id, location_code: bin,
      type: 'bin', zone_type: 'pick', active: true, parent_location_code: rootOf(fx) });
    expect(await trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: rootOf(fx) })
      .where('available_quantity', '>=', qty)
      .update({ on_hand_quantity: trx.raw('on_hand_quantity - ?', [qty]), available_quantity: trx.raw('available_quantity - ?', [qty]) })).toBe(1);
    await trx('inventory_truth').insert({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: bin, on_hand_quantity: qty,
      reserved_quantity: 0, committed_quantity: 0, available_quantity: qty, last_evaluated_at: new Date() });
  });
  return bin;
}

const truthAt = (shopId: number, variantId: string, bin: string) => withTenant(shopId, (trx) =>
  trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: bin })
    .first('on_hand_quantity', 'reserved_quantity', 'available_quantity'))
  .then((r: any) => ({ onHand: Number(r.on_hand_quantity), reserved: Number(r.reserved_quantity), available: Number(r.available_quantity) }));

async function evidence(shopId: number, orderId: string) {
  return withTenant(shopId, async (trx) => ({
    movements: await trx('inventory_movements').where({ shop_id: shopId }).orderBy('lasyncro_inventory_movement_id')
      .select('movement_type', 'quantity_delta', 'location_code', 'reference_type', 'reference_id'),
    truth: await trx('inventory_truth').where({ shop_id: shopId }).orderBy(['lasyncro_variant_id', 'location_code'])
      .select('location_code', 'on_hand_quantity', 'reserved_quantity', 'available_quantity'),
    acquisitions: await trx('pack_replacement_acquisitions').where({ shop_id: shopId }).select('operation_id', 'kind', 'quantity'),
    resolutions: await trx('pack_order_resolution_events').where({ shop_id: shopId }).select('operation_id'),
    decisions: await trx('pack_decision_requests').where({ shop_id: shopId, lasyncro_order_id: orderId }).select('status', 'exception_cycle_id'),
    exceptions: await trx('pick_exceptions').where({ shop_id: shopId }).orderBy('pick_exception_id').select('resolved'),
    tasks: await trx('problem_center_tasks').where({ shop_id: shopId }).orderBy('problem_task_id').select('status', 'exception_type', 'quantity'),
    ows: await trx('order_warehouse_status').where({ lasyncro_order_id: orderId }).first('status', 'pack_verification_epoch'),
  }));
}

/**
 * One order line of 3 picked from a product-only pick bin holding exactly 3;
 * Pick found 1 (real short pick → pick exception + Problem Center task);
 * Pick complete; Pack session open; Pack exception cycle raised by `reporter`.
 */
async function shortPickedCycle(reporter: 'A' | 'B' = 'A') {
  const fx = await fixture();
  const v = fx.variants[0];
  const shopId = fx.shop.shopId;
  const bin = await stockBin(fx, v.lasyncro_variant_id, 3);
  // Canonical cancellation recovery requires a configured Problem Bin (as in the existing cancellation suites).
  await withTenant(shopId, (trx) => trx('shop_wms_settings').where({ shop_id: shopId })
    .update({ problem_bin_location: `WH-${shopId}-PROBLEM` }));
  const orderId = await seedOrder(shopId, v, 3);
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: [orderId], exclusive: true });
  expect({ status: rel.status, body: rel.body }).toMatchObject({ status: 201 });
  const batchId = rel.body.pick_batch_id as string;
  const [alloc] = await withTenant(shopId, (trx) => trx('pick_reservation_allocations')
    .where({ shop_id: shopId, pick_batch_id: batchId }).select('*'));
  expect({ location: alloc.location_code, quantity: Number(alloc.quantity) }).toEqual({ location: bin, quantity: 3 });
  const gen = (await claim(fx.A.token, batchId)).body.pick_claim_generation;
  const barcode = (await withTenant(shopId, (trx) => trx('variants').where({ shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id })
    .first('barcode'))).barcode as string;
  expect(barcode).toBeTruthy();
  const sp = await shortPick(fx.A.token, batchId, alloc, gen, barcode);
  expect({ status: sp.status, body: sp.body }).toMatchObject({ status: 201 });
  expect((await complete(fx.A.token, batchId, gen)).status).toBe(200);
  const lineId = alloc.lasyncro_line_item_id as string;
  const source = await withTenant(shopId, (trx) => trx('pick_exceptions')
    .where({ shop_id: shopId, pick_batch_id: batchId, lasyncro_line_item_id: lineId }).first('pick_exception_id'));
  const actor = fx[reporter];
  const open = await request(app).post(`/api/v1/wms/batch/${batchId}/pack/orders/${orderId}/open`).set(bearer(actor.token)).send({});
  expect({ status: open.status, body: open.body }).toMatchObject({ status: 200 });
  const packSessionId = open.body.pack_session.id;
  const raised: any = await withTenant(shopId, (trx) => appendPackExceptionSource(trx, {
    shopId, actorId: actor.userId, batchId, orderId, lineId, sourceExceptionId: source.pick_exception_id,
    deviceEventId: uuid(), packSessionId,
  }));
  return { fx, shopId, v, bin, orderId, batchId, lineId, sourceId: source.pick_exception_id as string,
    cycleId: raised.exception_cycle_id as string, packSessionId, barcode, actor };
}
type C = Awaited<ReturnType<typeof shortPickedCycle>>;

const grantPc = (c: C, userId: number) => withTenant(c.shopId, (trx) =>
  changeProblemCenterAccess(trx, c.shopId, c.fx.shop.ownerId, userId, true));

async function acquire(c: C, token: string, body: Record<string, unknown>) {
  const payload = { batch_id: c.batchId, cycle_id: c.cycleId, source_exception_id: c.sourceId, kind: 'located_original',
    location_code: c.bin, quantity: 2, product_barcode: c.barcode, ...body };
  const res = await request(app).post(`/api/v1/wms/problem-center/pack-orders/${c.orderId}/lines/${c.lineId}/replacement`)
    .set(bearer(token)).send(payload);
  if (res.status === 500) {
    // Diagnostic only: surface the underlying database error the HTTP layer masks.
    const actor = [c.fx.A, c.fx.B, c.fx.C].find((m) => m.token === token) ?? { userId: c.fx.shop.ownerId };
    const err: any = await executePackReplacementAcquisition(db, {
      shopId: c.shopId, actorId: actor.userId, batchId: c.batchId, orderId: c.orderId, lineId: c.lineId,
      cycleId: c.cycleId, sourceExceptionId: c.sourceId, operationId: String(payload.operation_id),
      kind: payload.kind as any, locationCode: c.bin, quantity: Number(payload.quantity), productBarcode: c.barcode,
    }, Boolean(payload.confirm)).then(() => null, (e: any) => e);
    throw new Error(`ACQUISITION_500 code=${err?.code} message=${err?.message} detail=${err?.detail ?? ''} where=${err?.where ?? ''}`);
  }
  return res;
}

const resolve = (c: C, token: string, body: Record<string, unknown>) =>
  request(app).post(`/api/v1/wms/problem-center/pack-orders/${c.orderId}/resolve`).set(bearer(token))
    .send({ batch_id: c.batchId, cycle_id: c.cycleId, ...body });

describe('Stage 1/2 — cycle foundation and fail-closed commit refusals', () => {
  it('a real short pick raises a Pack exception cycle bound to the order epoch', async () => {
    const c = await shortPickedCycle();
    const e = await evidence(c.shopId, c.orderId);
    expect(e.ows).toMatchObject({ status: 'picked', pack_verification_epoch: c.cycleId });
    expect(e.decisions).toEqual([{ status: 'pending', exception_cycle_id: c.cycleId }]);
    expect(e.tasks).toEqual([expect.objectContaining({ status: 'open', exception_type: 'short_pick', quantity: 2 })]);
    expect(await truthAt(c.shopId, c.v.lasyncro_variant_id, c.bin)).toEqual({ onHand: 2, reserved: 2, available: 0 });
  });

  (REFUSALS && !OVERLAY ? it : it.skip)('without the overlay: acquisition and resolution refuse at commit and leave no trace', async () => {
    const c = await shortPickedCycle();
    await grantPc(c, c.actor.userId);
    const before = await evidence(c.shopId, c.orderId);
    const a = await acquire(c, c.actor.token, { operation_id: uuid(), confirm: true });
    expect([a.status, a.body.error]).toEqual([409, 'PACK_REPLACEMENT_CERTIFICATION_REQUIRED']);
    expect(await evidence(c.shopId, c.orderId)).toEqual(before);
    // Resolution refusal: the deployed commit guard ends with the unconditional
    // refusal, reached only after every replacement invariant has passed.
    const def = await withTenant(c.shopId, (trx) => trx.raw(
      "SELECT pg_get_functiondef('public.require_pack_atomic_resolution_commit()'::regprocedure) AS f"));
    const body = def.rows[0].f as string;
    expect(body).toMatch(/PACK_RESOLUTION_RESUMPTION_INVALID[\s\S]*RAISE EXCEPTION\s+'PACK_ATOMIC_RESOLUTION_TERMINAL_INTEGRATION_REQUIRED';\s*END;\s*\$function\$/);
    expect(body.match(/PACK_ATOMIC_RESOLUTION_TERMINAL_INTEGRATION_REQUIRED/g)).toHaveLength(1);
  });

  (!REFUSALS && !OVERLAY ? it : it.skip)('final source: no refusal is deployed; every commit invariant remains', async () => {
    const shopId = (await fixture()).shop.shopId;
    const defs = await withTenant(shopId, (trx) => trx.raw(`SELECT
      pg_get_functiondef('public.require_pack_atomic_resolution_commit()'::regprocedure) AS commit_guard,
      to_regprocedure('public.require_pack_replacement_certification()') AS acq_guard`));
    const { commit_guard, acq_guard } = defs.rows[0];
    expect(acq_guard).toBeNull();
    expect(commit_guard).not.toContain('PACK_ATOMIC_RESOLUTION_TERMINAL_INTEGRATION_REQUIRED');
    for (const code of ['PACK_RESOLUTION_DECISIONS_INCOMPLETE', 'PACK_RESOLUTION_CLEARANCE_INCOMPLETE',
      'PACK_RESOLUTION_RESIDUAL_INCOMPLETE', 'PACK_RESOLUTION_CUSTODY_INCOMPLETE', 'PACK_RESOLUTION_TARGETS_INVALID',
      'PACK_RESOLUTION_ACQUISITIONS_INVALID', 'PACK_RESOLUTION_LOSS_FLAG_INVALID', 'PACK_RESOLUTION_RESUMPTION_INVALID']) {
      expect(commit_guard).toContain(code);
    }
  });

  (OVERLAY ? it : it.skip)('with the overlay: exactly the two refusal statements are gone; every invariant remains', async () => {
    const shopId = (await fixture()).shop.shopId;
    const defs = await withTenant(shopId, (trx) => trx.raw(`SELECT
      pg_get_functiondef('public.require_pack_atomic_resolution_commit()'::regprocedure) AS commit_guard,
      pg_get_functiondef('public.require_pack_replacement_certification()'::regprocedure) AS acq_guard`));
    const { commit_guard, acq_guard } = defs.rows[0];
    expect(commit_guard).not.toContain('PACK_ATOMIC_RESOLUTION_TERMINAL_INTEGRATION_REQUIRED');
    for (const code of ['PACK_RESOLUTION_DECISIONS_INCOMPLETE', 'PACK_RESOLUTION_CLEARANCE_INCOMPLETE',
      'PACK_RESOLUTION_RESIDUAL_INCOMPLETE', 'PACK_RESOLUTION_CUSTODY_INCOMPLETE', 'PACK_RESOLUTION_TARGETS_INVALID',
      'PACK_RESOLUTION_ACQUISITIONS_INVALID', 'PACK_RESOLUTION_LOSS_FLAG_INVALID', 'PACK_RESOLUTION_RESUMPTION_INVALID']) {
      expect(commit_guard).toContain(code);
    }
    expect(acq_guard).not.toContain('PACK_REPLACEMENT_CERTIFICATION_REQUIRED');
  });
});

(FUNCTIONAL ? describe : describe.skip)('Stages 3–7 — recovery on real PostgreSQL', () => {
  it('Stage 3/4/5: located original → read-only previews → self-resolution (full) → fresh-epoch Pack completes', async () => {
    const c = await shortPickedCycle('A');
    await grantPc(c, c.actor.userId);
    const op = uuid();
    // D4-B: a manual report of the same exception adds no second task for Pack closure to trip on.
    const linked = await request(app).post('/api/v1/wms/problem-center').set(bearer(c.fx.shop.ownerToken)).send({
      source: 'pick', source_exception_id: c.sourceId, lasyncro_variant_id: c.v.lasyncro_variant_id,
      quantity: 2, exception_type: 'short_pick',
    });
    expect(linked.status).toBe(200);

    // Read-only preview: nothing written.
    const before = await evidence(c.shopId, c.orderId);
    const preview = await acquire(c, c.actor.token, { operation_id: op, confirm: false });
    expect({ status: preview.status, body: preview.body }).toMatchObject({ status: 200, body: { preview: true, kind: 'located_original', quantity: 2 } });
    expect(await evidence(c.shopId, c.orderId)).toEqual(before);

    // Exactly-once acquisition: pick_removal + the allocation's single release.
    const a = await acquire(c, c.actor.token, { operation_id: op, confirm: true });
    expect({ status: a.status, body: a.body }).toMatchObject({ status: 200, body: { replayed: false, kind: 'located_original' } });
    expect(await truthAt(c.shopId, c.v.lasyncro_variant_id, c.bin)).toEqual({ onHand: 0, reserved: 0, available: 0 });
    const mid = await evidence(c.shopId, c.orderId);
    const again = await acquire(c, c.actor.token, { operation_id: op, confirm: true });
    expect(again.body.replayed).toBe(true);
    expect(await evidence(c.shopId, c.orderId)).toEqual(mid);
    // The located residual cannot be acquired twice under another identity.
    const dup = await acquire(c, c.actor.token, { operation_id: uuid(), confirm: true });
    expect(dup.status).toBe(409);
    expect(await evidence(c.shopId, c.orderId)).toEqual(mid);

    // Resolve preview (read-only), then self-resolution by the reporting operator.
    const rop = uuid();
    const rp = await resolve(c, c.actor.token, { operation_id: rop, confirm: false });
    expect({ status: rp.status, body: rp.body }).toMatchObject({ status: 200, body: { preview: true, outcome: 'full', inventoryLoss: false, managementRequired: false } });
    expect(await evidence(c.shopId, c.orderId)).toEqual(mid);
    const r = await resolve(c, c.actor.token, { operation_id: rop, confirm: true });
    expect({ status: r.status, body: r.body }).toMatchObject({ status: 200, body: { replayed: false, outcome: 'full', inventoryLoss: false } });
    const after = await evidence(c.shopId, c.orderId);
    expect(after.decisions).toEqual([{ status: 'approved', exception_cycle_id: c.cycleId }]);
    expect(after.exceptions).toEqual([{ resolved: true }]);
    expect(after.tasks).toEqual([expect.objectContaining({ status: 'resolved' })]);
    expect(after.ows.pack_verification_epoch).not.toBe(c.cycleId);
    expect(after.ows.status).toBe('picked'); // resolution never completes Pack
    // No inventory effect from resolution itself.
    expect(after.movements).toEqual(mid.movements);
    // Replay of the committed resolution.
    const rr = await resolve(c, c.actor.token, { operation_id: rop, confirm: true });
    expect(rr.body.replayed).toBe(true);

    // Stage 5: fresh-epoch Pack of all 3 units, completing the order.
    const elig = await withTenant(c.shopId, (trx) => getOrderPackEligibility(trx, { shopId: c.shopId, pickBatchId: c.batchId, lasyncroOrderId: c.orderId }));
    expect(elig).toMatchObject({ status: 'full_pack', packable: true });
    const pack = await request(app).post('/api/v1/wms/pack/scan').set(bearer(c.actor.token)).send({
      pick_batch_id: c.batchId, lasyncro_order_id: c.orderId, lasyncro_line_item_id: c.lineId,
      lasyncro_variant_id: c.v.lasyncro_variant_id, quantity_confirmed: 3, pack_session_id: c.packSessionId, scanned_value: c.barcode,
    });
    expect({ status: pack.status, body: pack.body }).toMatchObject({ status: 201 });
    const scans = await withTenant(c.shopId, (trx) => trx('pack_scan_log').where({ shop_id: c.shopId, lasyncro_order_id: c.orderId })
      .select('verification_epoch', 'quantity_confirmed'));
    expect(scans).toEqual([{ verification_epoch: after.ows.pack_verification_epoch, quantity_confirmed: 3 }]);
  });

  it('Stage 4: a reduced shipment requires management; the operator is refused and nothing is written', async () => {
    const c = await shortPickedCycle('A');
    await grantPc(c, c.actor.userId);
    const before = await evidence(c.shopId, c.orderId);
    const r = await resolve(c, c.actor.token, { operation_id: uuid(), confirm: true });
    expect(r.status).toBe(403);
    expect(await evidence(c.shopId, c.orderId)).toEqual(before);
  });

  it('Stage 7: no grant → 403; another tenant → refused; nothing written', async () => {
    const c = await shortPickedCycle('A');
    const before = await evidence(c.shopId, c.orderId);
    const plain = await acquire(c, c.fx.B.token, { operation_id: uuid(), confirm: true });
    expect(plain.status).toBe(403);
    const other = await fixture();
    const foreign = await acquire(c, other.shop.ownerToken, { operation_id: uuid(), confirm: true });
    expect([403, 404, 409]).toContain(foreign.status);
    const foreignResolve = await resolve(c, other.shop.ownerToken, { operation_id: uuid(), confirm: true });
    expect([403, 404, 409]).toContain(foreignResolve.status);
    expect(await evidence(c.shopId, c.orderId)).toEqual(before);
  });

  it('Stage 6: cancellation after a located acquisition credits physical custody exactly once', async () => {
    const c = await shortPickedCycle('A');
    await grantPc(c, c.actor.userId);
    expect((await acquire(c, c.actor.token, { operation_id: uuid(), confirm: true })).status).toBe(200);
    await withTenant(c.shopId, (trx) => unwindCancelledOrder(trx, c.shopId, c.orderId));
    const e = await evidence(c.shopId, c.orderId);
    const cancelTasks = e.tasks.filter((t: any) => t.exception_type === 'order_cancelled');
    expect(cancelTasks).toEqual([expect.objectContaining({ quantity: 3 })]); // picked 1 + located 2
    // Located consumed the residual: nothing left to release.
    expect(await truthAt(c.shopId, c.v.lasyncro_variant_id, c.bin)).toEqual({ onHand: 0, reserved: 0, available: 0 });
    await withTenant(c.shopId, (trx) => unwindCancelledOrder(trx, c.shopId, c.orderId));
    expect((await evidence(c.shopId, c.orderId)).tasks).toEqual(e.tasks);
    // An acquisition after cancellation is refused.
    const late = await acquire(c, c.actor.token, { operation_id: uuid(), confirm: true, kind: 'replacement_missing' });
    expect(late.status).toBe(409);
  });
});

describe('Stage 6 — short-pick cancellation accounting and recount handoff (no overlay required)', () => {
  it('credits only units found, releases the unpicked residual, keeps the discrepancy for recount', async () => {
    const c = await shortPickedCycle('A');
    await withTenant(c.shopId, (trx) => unwindCancelledOrder(trx, c.shopId, c.orderId));
    const e = await evidence(c.shopId, c.orderId);
    expect(e.tasks.filter((t: any) => t.exception_type === 'order_cancelled')).toEqual([expect.objectContaining({ quantity: 1 })]);
    // Residual reservation released (reservation only); on-hand untouched, nothing written off.
    expect(await truthAt(c.shopId, c.v.lasyncro_variant_id, c.bin)).toEqual({ onHand: 2, reserved: 0, available: 2 });
    expect(e.movements.filter((m: any) => ['shrinkage', 'damage'].includes(m.movement_type))).toEqual([]);
    // Replay is a no-op.
    await withTenant(c.shopId, (trx) => unwindCancelledOrder(trx, c.shopId, c.orderId));
    const replay = await evidence(c.shopId, c.orderId);
    expect(replay.movements).toEqual(e.movements);
    expect(replay.tasks).toEqual(e.tasks);

    // Recount handoff requires authoritative cancellation (fulfillment status too).
    const shortTask = await withTenant(c.shopId, (trx) => trx('problem_center_tasks')
      .where({ shop_id: c.shopId, source_pick_exception_id: c.sourceId }).first('problem_task_id'));
    const early = await request(app).post(`/api/v1/wms/problem-center/${shortTask.problem_task_id}/resolve`)
      .set(bearer(c.fx.shop.ownerToken)).send({ resolution_action: 'transfer_to_recount' });
    expect(early.status).toBe(409);
    await withTenant(c.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_fulfillment_status').where({ lasyncro_order_id: c.orderId }).update({ status: 'cancelled' });
    });
    const ok = await request(app).post(`/api/v1/wms/problem-center/${shortTask.problem_task_id}/resolve`)
      .set(bearer(c.fx.shop.ownerToken)).send({ resolution_action: 'transfer_to_recount' });
    if (ok.status !== 200) throw new Error(`RECOUNT_HANDOFF ${ok.status} ${JSON.stringify(ok.body)}`);
    const final = await withTenant(c.shopId, async (trx) => ({
      task: await trx('problem_center_tasks').where({ shop_id: c.shopId, problem_task_id: shortTask.problem_task_id })
        .first('status', 'resolution_action', 'resolution_notes'),
      recounts: await trx('inventory_recount_tasks').where({ shop_id: c.shopId }).select('recount_task_id'),
      source: await trx('pick_exceptions').where({ shop_id: c.shopId, pick_exception_id: c.sourceId }).first('resolved'),
    }));
    expect(final.task).toMatchObject({ status: 'resolved', resolution_action: 'transfer_to_recount' });
    expect(final.recounts).toHaveLength(1);
    expect(final.task.resolution_notes).toContain(final.recounts[0].recount_task_id);
    expect(final.source.resolved).toBe(false); // discrepancy not declared found or lost
  });
});

// ── Labelled-LSU recovery (defects, outbound custody, re-verification) ─────────

import { inspectRegistration, registerExactUnit } from 'api-src/services/inventory/problemBinRegistration.service';

async function problemBin(shopId: number) {
  return withTenant(shopId, async (trx) => {
    const w = await trx('warehouses').where({ shop_id: shopId, is_default: true }).first('warehouse_id', 'root_location_code');
    const code = `CERT-PB-${crypto.randomBytes(3).toString('hex')}`;
    await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: w.warehouse_id, location_code: code, type: 'bin',
      parent_location_code: w.root_location_code, active: true, zone_type: 'problem' });
    await trx('shop_wms_settings').where({ shop_id: shopId }).update({ problem_bin_location: code, updated_at: trx.fn.now() });
    return code;
  });
}

async function labelledUnits(fx: Fx, variantId: string, bin: string, count: number) {
  const shopId = fx.shop.shopId;
  return withTenant(shopId, async (trx) => {
    const [supplier] = await trx('suppliers').insert({ shop_id: shopId, name: `CERT ${uuid()}` }).returning('id');
    const [po] = await trx('purchase_orders').insert({ shop_id: shopId, supplier_id: supplier.id }).returning('id');
    const [job] = await trx('receive_jobs').insert({ shop_id: shopId, po_id: po.id }).returning('receive_job_id');
    const [line] = await trx('receive_job_lines').insert({ shop_id: shopId, receive_job_id: job.receive_job_id,
      lasyncro_variant_id: variantId, quantity_expected: count }).returning('receive_job_line_id');
    for (let i = 1; i <= count; i++) {
      await trx('inventory_units').insert({ shop_id: shopId, lasyncro_unit_id: `LSU-${crypto.randomBytes(4).toString('hex')}`,
        lasyncro_variant_id: variantId, receive_job_line_id: line.receive_job_line_id, receive_sequence: i, status: 'stowed',
        current_location_code: bin, label_printed_at: new Date() });
    }
    return (await trx('inventory_units').where({ shop_id: shopId, receive_job_line_id: line.receive_job_line_id })
      .orderBy('id').pluck('lasyncro_unit_id')) as string[];
  });
}

/** Order of `qty` labelled units picked exactly (or short with `found` LSUs); Pack session open by A. */
async function labelledOrder(qty: number, found = qty, reuseFx?: Fx, picker: 'A' | 'B' = 'A') {
  const fx = reuseFx ?? await fixture();
  const shopId = fx.shop.shopId;
  const v = fx.variants[0];
  const bin = await stockBin(fx, v.lasyncro_variant_id, qty);
  const lsus = await labelledUnits(fx, v.lasyncro_variant_id, bin, qty);
  const pb = await problemBin(shopId);
  const orderId = await seedOrder(shopId, v, qty);
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: [orderId], exclusive: true });
  expect(rel.status).toBe(201);
  const batchId = rel.body.pick_batch_id as string;
  const [alloc] = await withTenant(shopId, (trx) => trx('pick_reservation_allocations').where({ shop_id: shopId, pick_batch_id: batchId }).select('*'));
  const gen = (await claim(fx[picker].token, batchId)).body.pick_claim_generation;
  const picked = lsus.slice(0, found);
  const pick = found === qty
    ? await request(app).post('/api/v1/wms/pick/scan').set(bearer(fx[picker].token)).send({
        pick_batch_id: batchId, lasyncro_line_item_id: alloc.lasyncro_line_item_id, lasyncro_variant_id: alloc.lasyncro_variant_id,
        reservation_allocation_id: alloc.allocation_id, location_code: alloc.location_code, quantity_confirmed: qty,
        lasyncro_unit_ids: picked, pick_claim_generation: gen })
    : await request(app).post(`/api/v1/wms/batch/${batchId}/exception`).set(bearer(fx[picker].token)).send({
        lasyncro_line_item_id: alloc.lasyncro_line_item_id, lasyncro_variant_id: alloc.lasyncro_variant_id,
        reservation_allocation_id: alloc.allocation_id, location_code: alloc.location_code, exception_type: 'short_pick',
        stage: 'pick', quantity_required: qty, quantity_found: found, lasyncro_unit_ids: picked,
        device_event_id: uuid(), pick_claim_generation: gen });
  expect({ status: pick.status, body: pick.body }).toMatchObject({ status: 201 });
  expect((await complete(fx[picker].token, batchId, gen)).status).toBe(200);
  const lineId = alloc.lasyncro_line_item_id as string;
  const open = await request(app).post(`/api/v1/wms/batch/${batchId}/pack/orders/${orderId}/open`).set(bearer(fx[picker].token)).send({});
  expect(open.status).toBe(200);
  const barcode = (await withTenant(shopId, (trx) => trx('variants').where({ shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id })
    .first('barcode'))).barcode as string;
  return { fx, shopId, v, bin, pb, lsus, picked, orderId, batchId, lineId, sessionId: open.body.pack_session.id as string, barcode };
}
type L = Awaited<ReturnType<typeof labelledOrder>>;

const reportDefect = (l: L, lsu: string, eventId = uuid()) =>
  request(app).post(`/api/v1/wms/batch/${l.batchId}/exception`).set(bearer(l.fx.A.token)).send({
    lasyncro_line_item_id: l.lineId, lasyncro_variant_id: l.v.lasyncro_variant_id, exception_type: 'product_defect',
    stage: 'pack', quantity_required: 1, quantity_found: 0, lasyncro_unit_id: lsu, device_event_id: eventId,
    pack_session_id: l.sessionId });

async function registerOutbound(l: L, lsu: string) {
  const operationId = uuid();
  return withTenant(l.shopId, async (trx) => {
    const proof: any = await inspectRegistration(trx, l.shopId, lsu, l.pb);
    await registerExactUnit(trx, l.shopId, l.fx.A.userId, { operation_id: operationId, mode: 'exact', lasyncro_unit_id: lsu,
      problem_bin_location: l.pb, custody_version: proof.custody_version });
    return operationId;
  });
}

const resolveL = (l: L, token: string, cycleId: string, body: Record<string, unknown>) =>
  request(app).post(`/api/v1/wms/problem-center/pack-orders/${l.orderId}/resolve`).set(bearer(token))
    .send({ batch_id: l.batchId, cycle_id: cycleId, ...body });

async function exactScan(l: L, lsu: string) {
  const res = await request(app).post('/api/v1/wms/pack/free-scan').set(bearer(l.fx.A.token))
    .send({ scanned_value: lsu, expected_lasyncro_order_id: l.orderId, pack_session_id: l.sessionId });
  if (res.status !== 200) throw new Error(`EXACT_SCAN ${res.status} ${JSON.stringify(res.body)}`);
  return res;
}

const unitStatus = (l: L, lsu: string) => withTenant(l.shopId, (trx) => trx('inventory_units')
  .where({ shop_id: l.shopId, lasyncro_unit_id: lsu }).first('status')).then((u: any) => u.status as string);

async function recoveryEvidence(l: L) {
  return withTenant(l.shopId, async (trx) => ({
    movements: await trx('inventory_movements').where({ shop_id: l.shopId }).orderBy('lasyncro_inventory_movement_id')
      .select('movement_type', 'quantity_delta', 'location_code', 'reference_id'),
    truth: await trx('inventory_truth').where({ shop_id: l.shopId }).orderBy(['lasyncro_variant_id', 'location_code'])
      .select('location_code', 'on_hand_quantity', 'reserved_quantity', 'available_quantity'),
    units: await trx('inventory_units').where({ shop_id: l.shopId }).orderBy('lasyncro_unit_id').select('lasyncro_unit_id', 'status', 'current_location_code'),
    decisions: await trx('pack_decision_requests').where({ shop_id: l.shopId }).orderBy('id').select('status', 'exception_cycle_id'),
    exceptions: await trx('pick_exceptions').where({ shop_id: l.shopId }).orderBy('pick_exception_id').select('resolved'),
    tasks: await trx('problem_center_tasks').where({ shop_id: l.shopId }).orderBy('problem_task_id').select('status', 'exception_type', 'quantity'),
    resolutions: await trx('pack_order_resolution_events').where({ shop_id: l.shopId }).select('operation_id'),
    dispositions: await trx('problem_bin_registration_resolutions').where({ shop_id: l.shopId }).select('operation_id'),
    acquisitions: await trx('pack_replacement_acquisitions').where({ shop_id: l.shopId }).select('operation_id'),
    ows: await trx('order_warehouse_status').where({ lasyncro_order_id: l.orderId }).first('status', 'pack_verification_epoch'),
  }));
}

const withRegistration = async <T>(fn: () => Promise<T>) => {
  const saved = process.env.PROBLEM_BIN_REGISTRATION_ENABLED;
  process.env.PROBLEM_BIN_REGISTRATION_ENABLED = 'true';
  try { return await fn(); } finally {
    if (saved === undefined) delete process.env.PROBLEM_BIN_REGISTRATION_ENABLED; else process.env.PROBLEM_BIN_REGISTRATION_ENABLED = saved;
  }
};

describe('Pack defect initiation (existing exception endpoint)', () => {
  it('opens a recovery cycle atomically with exact LSU evidence; idempotent; no inventory effect', () => withRegistration(async () => {
    const l = await labelledOrder(2);
    const before = await recoveryEvidence(l);
    const eventId = uuid();
    const first = await reportDefect(l, l.picked[1], eventId);
    expect({ status: first.status, body: first.body }).toMatchObject({ status: 201, body: { exception_cycle_id: expect.any(String) } });
    const after = await recoveryEvidence(l);
    expect(after.movements).toEqual(before.movements);
    expect(after.truth).toEqual(before.truth);
    expect(after.units).toEqual(before.units);
    expect(after.decisions).toEqual([{ status: 'pending', exception_cycle_id: first.body.exception_cycle_id }]);
    expect(after.ows.pack_verification_epoch).toBe(first.body.exception_cycle_id);
    expect(after.tasks).toEqual([expect.objectContaining({ status: 'open', exception_type: 'product_defect', quantity: 1 })]);
    const evidenceRow = await withTenant(l.shopId, (trx) => trx('pack_defect_unit_evidence').where({ shop_id: l.shopId }).select('lasyncro_unit_id'));
    expect(evidenceRow).toEqual([{ lasyncro_unit_id: l.picked[1] }]);
    const replay = await reportDefect(l, l.picked[1], eventId);
    expect(replay.status).toBe(201);
    expect(await recoveryEvidence(l)).toEqual(after);
    // A unit not picked for this order cannot be named as the defect.
    const foreign = await reportDefect(l, 'LSU-notthisunit');
    expect(foreign.status).toBe(409);
    expect(await recoveryEvidence(l)).toEqual(after);
  }));
});

(REFUSALS && !OVERLAY ? it : it.skip)('Stage 2/4 rollback: a usable-defect resolution performs every write then refuses at commit; nothing persists', () => withRegistration(async () => {
  const l = await labelledOrder(2);
  const d = await reportDefect(l, l.picked[1]);
  expect(d.status).toBe(201);
  const reg = await registerOutbound(l, l.picked[1]);
  await withTenant(l.shopId, (trx) => changeProblemCenterAccess(trx, l.shopId, l.fx.shop.ownerId, l.fx.B.userId, true));
  const before = await recoveryEvidence(l);
  const r = await resolveL(l, l.fx.B.token, d.body.exception_cycle_id, { operation_id: uuid(), confirm: true,
    disposition_overrides: [{ registration_id: reg, disposition: 'usable' }] });
  expect([r.status, r.body.error]).toEqual([409, 'PACK_ATOMIC_RESOLUTION_TERMINAL_INTEGRATION_REQUIRED']);
  expect(await recoveryEvidence(l)).toEqual(before);
}));

(FUNCTIONAL ? describe : describe.skip)('Remaining mandatory recovery cases', () => {
  it('previously packed LSU re-verification and a subsequent exception cycle; Pack completes', () => withRegistration(async () => {
    const l = await labelledOrder(2);
    expect((await exactScan(l, l.picked[0])).status).toBe(200);
    expect(await unitStatus(l, l.picked[0])).toBe('packed');
    const op = await withTenant(l.shopId, (trx) => changeProblemCenterAccess(trx, l.shopId, l.fx.shop.ownerId, l.fx.A.userId, true));
    expect(op).toBeTruthy();
    // Cycle 1: defect on the second unit; usable on inspection (self-resolution, no loss).
    const d1 = await reportDefect(l, l.picked[1]);
    const r1 = await registerOutbound(l, l.picked[1]);
    const res1 = await resolveL(l, l.fx.A.token, d1.body.exception_cycle_id, { operation_id: uuid(), confirm: true,
      disposition_overrides: [{ registration_id: r1, disposition: 'usable' }] });
    expect({ status: res1.status, body: res1.body }).toMatchObject({ status: 200, body: { outcome: 'full', inventoryLoss: false } });
    const e1 = await recoveryEvidence(l);
    // Fresh epoch: the previously packed unit is re-verified without a second custody transition.
    expect((await exactScan(l, l.picked[0])).status).toBe(200);
    expect(await unitStatus(l, l.picked[0])).toBe('packed');
    // Cycle 2 on the re-verified unit, under the resumption epoch.
    const d2 = await reportDefect(l, l.picked[0]);
    expect(d2.status).toBe(201);
    expect(d2.body.exception_cycle_id).toBe(e1.ows.pack_verification_epoch);
    const r2 = await registerOutbound(l, l.picked[0]);
    const res2 = await resolveL(l, l.fx.A.token, d2.body.exception_cycle_id, { operation_id: uuid(), confirm: true,
      disposition_overrides: [{ registration_id: r2, disposition: 'usable' }] });
    expect({ status: res2.status, body: res2.body }).toMatchObject({ status: 200, body: { outcome: 'full' } });
    expect((await exactScan(l, l.picked[0])).status).toBe(200);
    expect((await exactScan(l, l.picked[1])).status).toBe(200);
    const elig = await withTenant(l.shopId, (trx) => getOrderPackEligibility(trx, { shopId: l.shopId, pickBatchId: l.batchId, lasyncroOrderId: l.orderId }));
    expect(elig).toMatchObject({ status: 'full_pack', packEvidenceComplete: true });
    const final = await recoveryEvidence(l);
    expect(final.resolutions).toHaveLength(2);
    expect(final.units.filter((u: any) => l.picked.includes(u.lasyncro_unit_id)).map((u: any) => u.status)).toEqual(['packed', 'packed']);
  }));

  // SF-SHIP-OPERATIONS-S1-001 (criterion 7): parcel identity across a REAL resolved exception cycle.
  it('S1: a unit re-verified under the resumption epoch stays in its original parcel; contents counted once', () => withRegistration(async () => {
    const savedMulti = process.env.PACK_MULTI_PARCEL_ENABLED;
    process.env.PACK_MULTI_PARCEL_ENABLED = 'true';
    try {
      const l = await labelledOrder(2);
      const [u0, u1] = l.picked;
      expect((await exactScan(l, u0)).body.parcel?.sequence).toBe(1);
      const next = await request(app).post(`/api/v1/wms/batch/${l.batchId}/pack/orders/${l.orderId}/parcels/next`)
        .set(bearer(l.fx.A.token)).send({ pack_session_id: l.sessionId, client_event_id: uuid() });
      expect({ status: next.status, active: next.body.active_parcel?.sequence }).toEqual({ status: 200, active: 2 });
      await withTenant(l.shopId, (trx) => changeProblemCenterAccess(trx, l.shopId, l.fx.shop.ownerId, l.fx.A.userId, true));
      const d1 = await reportDefect(l, u1);
      const r1 = await registerOutbound(l, u1);
      const res1 = await resolveL(l, l.fx.A.token, d1.body.exception_cycle_id, { operation_id: uuid(), confirm: true,
        disposition_overrides: [{ registration_id: r1, disposition: 'usable' }] });
      expect({ status: res1.status, body: res1.body }).toMatchObject({ status: 200, body: { outcome: 'full' } });
      const epoch = (await recoveryEvidence(l)).ows.pack_verification_epoch;
      // Re-verified under the resumption epoch while P2 is the active parcel: stays in P1.
      const again = await exactScan(l, u0);
      expect({ parcel: again.body.parcel?.sequence, unit: await unitStatus(l, u0) }).toEqual({ parcel: 1, unit: 'packed' });
      const last = await exactScan(l, u1);
      expect({ parcel: last.body.parcel?.sequence, packed: last.body.order_packed }).toEqual({ parcel: 2, packed: true });
      const rows = await withTenant(l.shopId, async (trx) => ({
        parcels: (await trx('pack_parcels').where({ shop_id: l.shopId, lasyncro_order_id: l.orderId }).orderBy('sequence')
          .select('sequence', 'status', 'closure_basis')).map((p: any) => `P${p.sequence}:${p.status}:${p.closure_basis}`),
        current: (await trx('pack_parcel_contents as c').join('pack_parcels as p', 'p.id', 'c.parcel_id')
          .where({ 'c.shop_id': l.shopId, 'c.lasyncro_order_id': l.orderId, 'c.verification_epoch': epoch })
          .orderBy('p.sequence').select('p.sequence', 'c.lasyncro_unit_id')).map((c: any) => `P${c.sequence}:${c.lasyncro_unit_id}`),
        unallocated: Number((await trx('pack_scan_log as s').leftJoin('pack_parcel_contents as c', 'c.scan_id', 's.scan_id')
          .where({ 's.shop_id': l.shopId, 's.lasyncro_order_id': l.orderId, 's.status': 'confirmed' }).whereNull('c.scan_id')
          .count('* as n'))[0].n),
        ows: (await trx('order_warehouse_status').where({ lasyncro_order_id: l.orderId }).first('status')).status,
      }));
      expect(rows).toEqual({
        parcels: ['P1:closed:next_parcel', 'P2:closed:contents_verified'],
        current: [`P1:${u0}`, `P2:${u1}`],
        unallocated: 0,
        ows: 'packed',
      });
    } finally {
      if (savedMulti === undefined) delete process.env.PACK_MULTI_PARCEL_ENABLED; else process.env.PACK_MULTI_PARCEL_ENABLED = savedMulti;
    }
  }));

  it('damaged item: management partial (write-off) and, separately, damaged replaced from another location (full)', () => withRegistration(async () => {
    // Partial: write-off by management (reporter ≠ resolver), no replacement.
    const p = await labelledOrder(2);
    const dp = await reportDefect(p, p.picked[1]);
    const rp = await registerOutbound(p, p.picked[1]);
    const opBefore = await recoveryEvidence(p);
    const refused = await resolveL(p, p.fx.A.token, dp.body.exception_cycle_id, { operation_id: uuid(), confirm: true });
    expect(refused.status).toBe(403); // reduced shipment / loss needs management
    expect(await recoveryEvidence(p)).toEqual(opBefore);
    const part = await resolveL(p, p.fx.shop.ownerToken, dp.body.exception_cycle_id, { operation_id: uuid(), confirm: true });
    expect({ status: part.status, body: part.body }).toMatchObject({ status: 200, body: { outcome: 'partial', inventoryLoss: true } });
    expect(await unitStatus(p, p.picked[1])).toBe('written_off');
    const pe = await recoveryEvidence(p);
    expect(pe.movements).toEqual(opBefore.movements); // write-off of picked stock: no second deduction
    expect(rp).toBeTruthy();

    // Full: damaged unit replaced from another pickable bin (free stock), then written off by management.
    const f = await labelledOrder(2);
    const bin2 = await stockBin(f.fx, f.v.lasyncro_variant_id, 1);
    const df = await reportDefect(f, f.picked[1]);
    await registerOutbound(f, f.picked[1]);
    const source = await withTenant(f.shopId, (trx) => trx('pick_exceptions')
      .where({ shop_id: f.shopId, stage: 'pack' }).first('pick_exception_id'));
    const truthBefore = await truthAt(f.shopId, f.v.lasyncro_variant_id, bin2);
    const acq = await request(app).post(`/api/v1/wms/problem-center/pack-orders/${f.orderId}/lines/${f.lineId}/replacement`)
      .set(bearer(f.fx.shop.ownerToken)).send({ batch_id: f.batchId, cycle_id: df.body.exception_cycle_id,
        source_exception_id: source.pick_exception_id, operation_id: uuid(), kind: 'replacement_damaged',
        location_code: bin2, quantity: 1, product_barcode: f.barcode, confirm: true });
    expect({ status: acq.status, body: acq.body }).toMatchObject({ status: 200, body: { kind: 'replacement_damaged' } });
    // Free stock only: on-hand and available −1, reservations untouched.
    expect(await truthAt(f.shopId, f.v.lasyncro_variant_id, bin2))
      .toEqual({ onHand: truthBefore.onHand - 1, reserved: truthBefore.reserved, available: truthBefore.available - 1 });
    const full = await resolveL(f, f.fx.shop.ownerToken, df.body.exception_cycle_id, { operation_id: uuid(), confirm: true });
    expect({ status: full.status, body: full.body }).toMatchObject({ status: 200, body: { outcome: 'full', inventoryLoss: true } });
    expect(await unitStatus(f, f.picked[1])).toBe('written_off');
  }));

  it('mixed: located missing + damaged replaced in one management resolution (full)', () => withRegistration(async () => {
    const m = await labelledOrder(3, 2); // unit 3 left at the bin (missing at Pick)
    const shortSource = await withTenant(m.shopId, (trx) => trx('pick_exceptions')
      .where({ shop_id: m.shopId, stage: 'pick' }).first('pick_exception_id'));
    const dm = await reportDefect(m, m.picked[1]);
    const cycleId = dm.body.exception_cycle_id as string;
    const link = await request(app).post(`/api/v1/wms/batch/${m.batchId}/exception`).set(bearer(m.fx.A.token)).send({
      lasyncro_line_item_id: m.lineId, lasyncro_variant_id: m.v.lasyncro_variant_id, exception_type: 'short_pick', stage: 'pack',
      quantity_required: 3, quantity_found: 2, source_exception_id: shortSource.pick_exception_id, device_event_id: uuid(),
      pack_session_id: m.sessionId });
    expect({ status: link.status, body: link.body }).toMatchObject({ status: 201, body: { exception_cycle_id: cycleId } });
    await registerOutbound(m, m.picked[1]);
    const located = await request(app).post(`/api/v1/wms/problem-center/pack-orders/${m.orderId}/lines/${m.lineId}/replacement`)
      .set(bearer(m.fx.shop.ownerToken)).send({ batch_id: m.batchId, cycle_id: cycleId, source_exception_id: shortSource.pick_exception_id,
        operation_id: uuid(), kind: 'located_original', location_code: m.bin, quantity: 1, lsus: [m.lsus[2]], confirm: true });
    expect({ status: located.status, body: located.body }).toMatchObject({ status: 200, body: { kind: 'located_original', exact_identity: true } });
    const bin2 = await stockBin(m.fx, m.v.lasyncro_variant_id, 1);
    const defectSource = await withTenant(m.shopId, (trx) => trx('pick_exceptions').where({ shop_id: m.shopId, stage: 'pack' }).first('pick_exception_id'));
    const rep = await request(app).post(`/api/v1/wms/problem-center/pack-orders/${m.orderId}/lines/${m.lineId}/replacement`)
      .set(bearer(m.fx.shop.ownerToken)).send({ batch_id: m.batchId, cycle_id: cycleId, source_exception_id: defectSource.pick_exception_id,
        operation_id: uuid(), kind: 'replacement_damaged', location_code: bin2, quantity: 1, product_barcode: m.barcode, confirm: true });
    expect(rep.status).toBe(200);
    const res = await resolveL(m, m.fx.shop.ownerToken, cycleId, { operation_id: uuid(), confirm: true });
    expect({ status: res.status, body: res.body }).toMatchObject({ status: 200, body: { outcome: 'full', inventoryLoss: true } });
    const e = await recoveryEvidence(m);
    expect(e.exceptions.every((x: any) => x.resolved)).toBe(true);
    expect(e.tasks.every((t: any) => t.status === 'resolved')).toBe(true);
    // Located original consumed the residual reservation at its bin exactly once.
    expect(await truthAt(m.shopId, m.v.lasyncro_variant_id, m.bin)).toEqual({ onHand: 0, reserved: 0, available: 0 });
    // Fresh-epoch exact verification of the located LSU (acquisition custody) and the surviving picked LSU.
    await exactScan(m, m.lsus[2]);
    await exactScan(m, m.picked[0]);
    expect(await unitStatus(m, m.lsus[2])).toBe('packed');
    // The written-off unit can never satisfy Pack.
    await expect(exactScan(m, m.picked[1])).rejects.toThrow(/EXACT_SCAN 409/);
  }));

  it('replacement acquisition from another location for missing stock (free stock, reservations untouched)', async () => {
    const c = await shortPickedCycle('A');
    await grantPc(c, c.actor.userId);
    const bin2 = await stockBin(c.fx, c.v.lasyncro_variant_id, 2);
    const before = { origin: await truthAt(c.shopId, c.v.lasyncro_variant_id, c.bin), other: await truthAt(c.shopId, c.v.lasyncro_variant_id, bin2) };
    const a = await acquire(c, c.actor.token, { operation_id: uuid(), confirm: true, kind: 'replacement_missing', location_code: bin2 });
    expect({ status: a.status, body: a.body }).toMatchObject({ status: 200, body: { kind: 'replacement_missing', quantity: 2 } });
    expect(await truthAt(c.shopId, c.v.lasyncro_variant_id, bin2)).toEqual({ onHand: 0, reserved: 0, available: 0 });
    // The original missing residual is NOT declared lost by a replacement.
    expect(await truthAt(c.shopId, c.v.lasyncro_variant_id, c.bin)).toEqual(before.origin);
    // Over-acquisition beyond the source deficit is refused.
    const over = await acquire(c, c.actor.token, { operation_id: uuid(), confirm: true, kind: 'replacement_missing', location_code: bin2, quantity: 1 });
    expect(over.status).toBe(409);
  });

  it('concurrent acquisition and cancellation serialize to one consistent outcome', async () => {
    const c = await shortPickedCycle('A');
    await grantPc(c, c.actor.userId);
    const [acq] = await Promise.all([
      acquire(c, c.actor.token, { operation_id: uuid(), confirm: true }),
      withTenant(c.shopId, (trx) => unwindCancelledOrder(trx, c.shopId, c.orderId)),
    ]);
    const e = await evidence(c.shopId, c.orderId);
    const credited = e.tasks.filter((t: any) => t.exception_type === 'order_cancelled').reduce((n: number, t: any) => n + Number(t.quantity), 0);
    if (acq.status === 200) {
      expect(e.acquisitions).toHaveLength(1);
      expect(credited).toBe(3); // picked 1 + located 2
      expect(await truthAt(c.shopId, c.v.lasyncro_variant_id, c.bin)).toEqual({ onHand: 0, reserved: 0, available: 0 });
    } else {
      expect(acq.status).toBe(409);
      expect(e.acquisitions).toHaveLength(0);
      expect(credited).toBe(1); // only the unit found
      expect(await truthAt(c.shopId, c.v.lasyncro_variant_id, c.bin)).toEqual({ onHand: 2, reserved: 0, available: 2 });
    }
    expect(e.ows.status).toBe('cancelled');
  });

  it('cancelled outbound Problem Bin recovery: usable returns to order custody once; damaged written off by management', () => withRegistration(async () => {
    const l = await labelledOrder(2);
    await reportDefect(l, l.picked[0]);
    const usableReg = await registerOutbound(l, l.picked[0]);
    await withTenant(l.shopId, (trx) => unwindCancelledOrder(trx, l.shopId, l.orderId));
    // The quarantined unit is excluded from the unwind credit (2 picked − 1 in Problem Bin custody).
    const unwound = await recoveryEvidence(l);
    expect(unwound.tasks.filter((t: any) => t.exception_type === 'order_cancelled').map((t: any) => t.quantity)).toEqual([1]);
    const early = await request(app).post(`/api/v1/wms/problem-center/pack-outbound/${usableReg}/recover-cancelled`)
      .set(bearer(l.fx.shop.ownerToken)).send({ operation_id: uuid(), disposition: 'usable' });
    expect([early.status, early.body.error]).toEqual([409, 'PACK_OUTBOUND_ORDER_NOT_CANCELLED']);
    await withTenant(l.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_fulfillment_status').where({ lasyncro_order_id: l.orderId }).update({ status: 'cancelled' });
    });
    const movementsBefore = (await recoveryEvidence(l)).movements;
    const op = uuid();
    const ok = await request(app).post(`/api/v1/wms/problem-center/pack-outbound/${usableReg}/recover-cancelled`)
      .set(bearer(l.fx.shop.ownerToken)).send({ operation_id: op, disposition: 'usable' });
    expect({ status: ok.status, body: ok.body }).toMatchObject({ status: 200, body: { outcome: 'returned_to_order_custody', replayed: false } });
    const again = await request(app).post(`/api/v1/wms/problem-center/pack-outbound/${usableReg}/recover-cancelled`)
      .set(bearer(l.fx.shop.ownerToken)).send({ operation_id: op, disposition: 'usable' });
    expect(again.body.replayed).toBe(true);
    const after = await recoveryEvidence(l);
    expect(after.tasks.filter((t: any) => t.exception_type === 'order_cancelled').map((t: any) => t.quantity).sort()).toEqual([1, 1]);
    expect(after.movements).toEqual(movementsBefore); // no movement; re_stow is the single credit
    expect(await unitStatus(l, l.picked[0])).toBe('picked');

    // Damaged branch on a second order: management, reporter ≠ resolver, no movement.
    const k = await labelledOrder(2);
    await reportDefect(k, k.picked[1]);
    const damagedReg = await registerOutbound(k, k.picked[1]);
    await withTenant(k.shopId, (trx) => unwindCancelledOrder(trx, k.shopId, k.orderId));
    await withTenant(k.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_fulfillment_status').where({ lasyncro_order_id: k.orderId }).update({ status: 'cancelled' });
    });
    const kMoves = (await recoveryEvidence(k)).movements;
    const operatorTry = await request(app).post(`/api/v1/wms/problem-center/pack-outbound/${damagedReg}/recover-cancelled`)
      .set(bearer(k.fx.A.token)).send({ operation_id: uuid(), disposition: 'damaged' });
    expect(operatorTry.status).toBe(403);
    const dmg = await request(app).post(`/api/v1/wms/problem-center/pack-outbound/${damagedReg}/recover-cancelled`)
      .set(bearer(k.fx.shop.ownerToken)).send({ operation_id: uuid(), disposition: 'damaged' });
    expect({ status: dmg.status, body: dmg.body }).toMatchObject({ status: 200, body: { outcome: 'written_off' } });
    expect((await recoveryEvidence(k)).movements).toEqual(kMoves);
    expect(await unitStatus(k, k.picked[1])).toBe('written_off');
  }));
});


describe('Partial cancellation before first Pack scan', () => {
  it('recovers only the affected line and packs the remaining units', async () => {
    const l = await labelledOrder(3);
    const sibling = await labelledOrder(1, 1, l.fx, 'B');

    // Seed the applied amendment boundary; exercise actual recovery services.
    const taskId = await withTenant(l.shopId, async trx => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);

      const id = await raiseProblemTask(trx, {
        shopId: l.shopId,
        lasyncroOrderId: l.orderId,
        lasyncroLineItemId: l.lineId,
        lasyncroVariantId: l.v.lasyncro_variant_id,
        quantity: 1,
      });

      await trx('order_line_items')
        .where({ lasyncro_line_item_id: l.lineId })
        .update({ quantity: 2, line_total: '20.00' });

      await trx('orders')
        .where({ shop_id: l.shopId, lasyncro_order_id: l.orderId })
        .update({
          shopify_amendment_pending: JSON.stringify({
            kind: 'cancelled_items',
            revision: new Date().toISOString(),
            task_ids: [id],
          }),
        });

      return id;
    });

    const eligibility = () => withTenant(l.shopId, trx =>
      getOrderPackEligibility(trx, {
        shopId: l.shopId,
        pickBatchId: l.batchId,
        lasyncroOrderId: l.orderId,
      })
    );

    expect(await eligibility()).toMatchObject({
      packable: false,
      amendmentHold: 'cancelled_items',
    });

    const resolved = await request(app)
      .post(`/api/v1/wms/problem-center/${taskId}/resolve`)
      .set(bearer(l.fx.shop.ownerToken))
      .send({ resolution_action: 're_stow' });

    expect({ status: resolved.status, body: resolved.body })
      .toMatchObject({ status: 200 });

    const stowTask = await withTenant(l.shopId, async trx => {
      const row = await trx('stow_tasks')
        .where({ shop_id: l.shopId, source_task_id: taskId })
        .first();

      expect(row.trigger).toBe('order_cancelled_mid_pick');

      await trx('stow_tasks')
        .where({ shop_id: l.shopId, stow_task_id: row.stow_task_id })
        .update({
          location_code: l.bin,
          status: 'in_progress',
          claimed_by: l.fx.shop.ownerId,
          claimed_at: new Date(),
        });

      return row;
    });

    const place = (unitId: string) => withTenant(l.shopId, async trx => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      return confirmStow(trx, {
        shopId: l.shopId,
        stowTaskId: stowTask.stow_task_id,
        claimedBy: l.fx.shop.ownerId,
        quantityPlaced: 1,
        lasyncroUnitId: unitId,
      });
    });

    const before = await recoveryEvidence(l);

    await expect(place(sibling.picked[0]))
      .rejects.toThrow('AMENDMENT_RECOVERY_WRONG_ORDER_LINE');

    expect(await recoveryEvidence(l)).toEqual(before);

    const stockBefore = await truthAt(l.shopId, l.v.lasyncro_variant_id, l.bin);
    expect(await place(l.picked[0])).toMatchObject({ isFullyPlaced: true });

    const stockAfter = await truthAt(l.shopId, l.v.lasyncro_variant_id, l.bin);
    expect(stockAfter.onHand - stockBefore.onHand).toBe(1);

    await expect(place(l.picked[0])).rejects.toThrow();

    expect(await eligibility()).toMatchObject({
      packable: true,
      lines: [expect.objectContaining({
        packableQuantity: 2,
        lsuRequiredQuantity: 2,
      })],
    });

    await exactScan(l, l.picked[1]);
    await exactScan(l, l.picked[2]);

    expect(await unitStatus(l, l.picked[0])).toBe('stowed');
    expect(await unitStatus(l, l.picked[1])).toBe('packed');
    expect(await unitStatus(l, l.picked[2])).toBe('packed');
    expect(await unitStatus(sibling, sibling.picked[0])).toBe('picked');

    const state = await recoveryEvidence(l);
    expect(state.ows.status).toBe('packed');
  });
});

describe('Order amendment receipt safety', () => {
  it('holds before first Pack scan, retries safely, and preserves started Pack', async () => {
    const l = await labelledOrder(2);

    const { WebhookRouter } = await import('api-src/api/webhooks/webhookRouter');
    const { prepareOrderUpdate } = await import(
      'api-src/api/shopify/handlers/handleOrderUpdated'
    );

    const identity = await withTenant(l.shopId, trx =>
      trx('external_order_identity_map')
        .where({
          shop_id: l.shopId,
          lasyncro_order_id: l.orderId,
          platform: 'shopify',
        })
        .first('external_order_id')
    );

    const eligibility = () => withTenant(l.shopId, trx =>
      getOrderPackEligibility(trx, {
        shopId: l.shopId,
        pickBatchId: l.batchId,
        lasyncroOrderId: l.orderId,
      })
    );

    let unavailable = true;
    let applied = 0;

    WebhookRouter.register({
      integration: 'shopify',
      eventType: 'orders/updated',
      prepare: prepareOrderUpdate,
      attribute: async () => {
        if (unavailable) throw new Error('PROVIDER_UNAVAILABLE');
        return { available: true };
      },
      handle: async (_envelope, _trx, source) => {
        if (!source) throw new Error('SOURCE_UNAVAILABLE');
        applied++;
      },
    });

    const deliver = (eventId: string) => WebhookRouter.dispatch({
      integration: 'shopify',
      eventType: 'orders/updated',
      eventId,
      shopId: l.shopId,
      verified: true,
      receivedAt: new Date(),
      rawPayload: {
        admin_graphql_api_id:
          `gid://shopify/Order/${identity.external_order_id}`,
        updated_at: new Date().toISOString(),
      },
    });

    const eventId = uuid();

    await expect(deliver(eventId))
      .rejects.toThrow('SOURCE_UNAVAILABLE');

    expect(await eligibility()).toMatchObject({
      packable: false,
      amendmentHold: 'changed_items',
    });

    unavailable = false;
    await deliver(eventId);
    await deliver(eventId);

    expect(applied).toBe(1);
    expect(await eligibility()).toMatchObject({ packable: true });

    await exactScan(l, l.picked[0]);

    unavailable = true;
    await expect(deliver(uuid()))
      .rejects.toThrow('SOURCE_UNAVAILABLE');

    expect(await eligibility()).toMatchObject({ packable: true });

    await exactScan(l, l.picked[1]);
    expect((await recoveryEvidence(l)).ows.status).toBe('packed');
  });
});

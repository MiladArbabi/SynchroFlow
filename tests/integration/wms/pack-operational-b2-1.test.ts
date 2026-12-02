/**
 * RETIRED CASES (SF-PACK-B2-1-LEGACY-TEST-CONTRACT-CLOSURE-001, 2026-11-27): R1..R12 are it.skip with a
 * per-case one-to-one mapping to passing session tests; R9 and R11 were ported (S15b, S17b). They stay
 * visible as 'skipped' in every run. D8 remains live.
 *
 * ⚠ SUPERSEDED (decision contract r5, 2026-11-23, SF-PACK-B2-1-ORDER-SESSION-RED-001).
 * Pack ownership is ORDER-scoped (§L2.11 B2-S1..S13). This batch-assignment
 * RED contract (R1..R12, D8; 16/16 RED in SF-PACK-OPERATIONAL-B2-1-RED-001)
 * is retained as evidence only and is NOT a gate. Its retained intents are
 * re-targeted in tests/integration/wms/pack-order-session-b2-1.test.ts.
 *
 * SF-PACK-OPERATIONAL-B2-1 — Pack assignment recovery, ownership enforcement
 * and safe resumption. RED contract only (SF-PACK-OPERATIONAL-B2-1-RED-001).
 *
 * Owner-ratified (decision contract r4, §L2.10):
 * - B2-D1 Owner/admin may release/reassign an IDLE Pack batch; the current
 *   packer may self-release at any time; no unauthorized peer takeover.
 * - B2-D2 Idle = existing warehouse pick_recovery_threshold_minutes (default
 *   30), measured from server-recorded Pack activity.
 * - B2-D3 packed_by + conditional transactional locks + audit. No generation
 *   or custody migration in B2-1.
 * - B2-D8 Dedicated wms:pack:assign permission, independent of Pick.
 * - Invariants WMS-E2E-PAK-30..36: release/reassignment never resets Pack
 *   evidence, order status, unit custody or commercial accounting; an unowned
 *   batch stays `packing`; eligible operators reclaim it by explicit claim,
 *   open-order or first LSU scan; resume uses persisted evidence;
 *   consequential writes need current ownership; completed orders are never
 *   reopened or metered again; recovery actions are audited.
 *
 * AGENT-PROPOSED API SURFACE (not ratified; mirrors SF-PICK-ASSIGN-01, for
 * the lead to confirm before GREEN):
 *   PATCH /api/v1/wms/batch/:batchId/pack/assignment  { assigned_operator_id: number | null }
 *         requireAction('wms:pack:assign'); null = release, id = reassign
 *         (custody moves to the assignee immediately: packed_by only, D3).
 *   POST  /api/v1/wms/batch/:batchId/pack/release     current packer self-release.
 *   Codes: 409 PACK_NOT_IDLE, 400 INVALID_PACK_ASSIGNEE, 404 PACK_BATCH_NOT_FOUND
 *          (new); 409 BATCH_NOT_OWNED_BY_PACKER, 403 ACTION_FORBIDDEN (existing).
 *   Audit action_type: pack_release, pack_reassign, pack_reclaim.
 *
 * Fixture: real FT2 install, release, exact-LSU Pick (verified lineage) and
 * real Pack routes. Order o1 has 2 LSUs (u0, u1), order o2 has 1 LSU (u2).
 * Only the owner notification dispatcher is mocked (never a provider call).
 * The "unowned packing batch" state (R6, R7) is reached by clearing
 * packed_by inside the fixture: it is exactly the state WMS-E2E-PAK-31 says a
 * release produces, built directly so the reclaim paths are tested
 * independently of the release route.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { getOrRotateOpenUsagePeriod } from 'api-src/api/billing/usagePeriod.service';
import { unwindCancelledOrder } from 'api-src/services/wms/cancellationUnwind.service';
import { resolvePickRecoveryThresholdMinutes } from 'api-src/services/wms/pickAssignment.service';
import { ACTION_ROLE_MAP } from 'api-src/services/permissions/permissionPolicy';
import {
  app, auditRows, batchRow, claim, complete, createMember, fixture, seedOrder, type Fx, type Member,
} from './pick-assign-sf-01.fixture';

const mockDispatchNotification = jest.fn().mockResolvedValue(undefined);
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: (...args: unknown[]) => mockDispatchNotification(...args),
}));

jest.setTimeout(240_000);
afterAll(async () => { await db.destroy(); });

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const rootOf = (fx: Fx) => `WH-${fx.shop.shopId}-ROOT`;

// ── commercial ──────────────────────────────────────────────────────────────

async function setCommercial(shopId: number, used: number): Promise<number> {
  return withTenant(shopId, async (trx) => {
    const sub = { tier: 'core', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: 'cus_b2_fixture' };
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

const send = (req: request.Test) => new Promise<request.Response>((resolve, reject) =>
  req.end((err, res) => (err && !res ? reject(err) : resolve(res))));

// ── LSU fixture ─────────────────────────────────────────────────────────────

async function stockBin(fx: Fx, variantId: string, qty: number) {
  const shopId = fx.shop.shopId;
  const bin = `B2-${crypto.randomBytes(3).toString('hex')}`;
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
    const [supplier] = await trx('suppliers').insert({ shop_id: shopId, name: `B2 ${crypto.randomUUID()}` }).returning('id');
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

interface PackOrder { orderId: string; units: string[]; lso: string }
interface PackFx {
  fx: Fx; shopId: number; batchId: string; periodId: number; threshold: number;
  packer: Member; replacement: Member; unrelated: Member;
  o1: PackOrder; o2: PackOrder;
}

/**
 * One batch: o1 (2 labelled units) and o2 (1 labelled unit), each Picked by
 * exact LSU, Pick-completed by a separate picker, NOT yet claimed for Pack.
 */
async function labelledBatch(): Promise<PackFx> {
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
    }
  }
  expect(next).toBe(3);
  expect((await complete(picker.token, batchId, gen)).status).toBe(200);
  const lso = await withTenant(shopId, (trx) => trx('orders').where({ shop_id: shopId })
    .whereIn('lasyncro_order_id', [o1, o2]).select('lasyncro_order_id', 'wms_barcode'));
  const lsoOf = (id: string) => lso.find((r: any) => r.lasyncro_order_id === id)?.wms_barcode as string;
  expect([lsoOf(o1), lsoOf(o2)]).toEqual([expect.stringMatching(/^LSO-/), expect.stringMatching(/^LSO-/)]);
  const threshold = await withTenant(shopId, (trx) => resolvePickRecoveryThresholdMinutes(trx, shopId, batchId));
  const b = await batchRow(shopId, batchId);
  expect({ status: b.status, packed_by: b.packed_by }).toEqual({ status: 'pick_complete', packed_by: null });
  return {
    fx, shopId, batchId, periodId, threshold, packer: fx.A, replacement: fx.B, unrelated: fx.C,
    o1: { orderId: o1, units: byOrder.get(o1)!, lso: lsoOf(o1) },
    o2: { orderId: o2, units: byOrder.get(o2)!, lso: lsoOf(o2) },
  };
}

// ── routes ──────────────────────────────────────────────────────────────────

const freeScan = (token: string, value: string, expectedOrderId?: string) =>
  request(app).post('/api/v1/wms/pack/free-scan').set(bearer(token))
    .send({ scanned_value: value, ...(expectedOrderId ? { expected_lasyncro_order_id: expectedOrderId } : {}) });
const openOrder = (token: string, batchId: string, orderId: string) =>
  request(app).post(`/api/v1/wms/batch/${batchId}/pack/orders/${orderId}/open`).set(bearer(token)).send({});
const packClaim = (token: string, batchId: string) =>
  request(app).post(`/api/v1/wms/batch/${batchId}/pack/claim`).set(bearer(token)).send({});
const packAssign = (token: string, batchId: string, assignee: number | null) =>
  request(app).patch(`/api/v1/wms/batch/${batchId}/pack/assignment`).set(bearer(token))
    .send({ assigned_operator_id: assignee });
const packRelease = (token: string, batchId: string) =>
  request(app).post(`/api/v1/wms/batch/${batchId}/pack/release`).set(bearer(token)).send({});

const r = (res: request.Response) => ({ status: res.status, error: res.body?.error });

// ── state helpers ───────────────────────────────────────────────────────────

/** A packer opens o1 (claims Pack) and verifies one of its two LSUs: partial evidence. */
async function startPack(p: PackFx) {
  expect(r(await openOrder(p.packer.token, p.batchId, p.o1.orderId))).toEqual({ status: 200, error: undefined });
  const s = await freeScan(p.packer.token, p.o1.units[0], p.o1.orderId);
  expect({ status: s.status, type: s.body.type, complete: s.body.order_complete })
    .toEqual({ status: 200, type: 'unit_resolved', complete: false });
}

/** Pack o2 to closure (one LSU) by the current packer. */
async function packO2(p: PackFx) {
  const s = await freeScan(p.packer.token, p.o2.units[0], p.o2.orderId);
  expect({ status: s.status, type: s.body.type }).toEqual({ status: 200, type: 'unit_resolved' });
}

/** Moves server-recorded Pack timestamps into the past. */
async function agePack(p: PackFx, cols: { claimedMinutes?: number; activityMinutes?: number }) {
  await withTenant(p.shopId, async (trx) => {
    const patch: Record<string, unknown> = {};
    if (cols.claimedMinutes !== undefined) {
      patch.pack_claimed_at = trx.raw(`now() - (? * interval '1 minute')`, [cols.claimedMinutes]);
    }
    if (cols.activityMinutes !== undefined) {
      patch.pack_last_activity_at = trx.raw(`now() - (? * interval '1 minute')`, [cols.activityMinutes]);
    }
    expect(await trx('pick_batches').where({ shop_id: p.shopId, pick_batch_id: p.batchId }).update(patch)).toBe(1);
  });
}
const ageIdle = (p: PackFx, minutes: number) => agePack(p, { claimedMinutes: minutes, activityMinutes: minutes });

/** WMS-E2E-PAK-31 state: packing batch with no owner (what a release produces). */
async function makeUnowned(p: PackFx) {
  await withTenant(p.shopId, async (trx) => {
    expect(await trx('pick_batches')
      .where({ shop_id: p.shopId, pick_batch_id: p.batchId, status: 'packing', packed_by: p.packer.userId })
      .update({ packed_by: null })).toBe(1);
  });
  expect(await owner(p)).toEqual({ status: 'packing', packed_by: null });
}

const owner = async (p: PackFx) => {
  const b = await batchRow(p.shopId, p.batchId);
  return { status: b.status, packed_by: b.packed_by };
};

/** Every Pack, order, custody, inventory and commercial effect a recovery action must never touch. */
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
    unitsPacked: Number((await trx('pick_batches').where({ shop_id: p.shopId, pick_batch_id: p.batchId })
      .first('units_packed')).units_packed),
    usage: await trx('shop_usage_metrics').where({ shop_id: p.shopId }).orderBy('id').select('id', 'shipped_orders'),
    billingEvents: await trx('domain_events').where({ shop_id: p.shopId }).where('event_type', 'like', 'billing/%')
      .orderBy('id').select('id'),
  }));
}

const auditOps = async (p: PackFx, actionType: string) =>
  (await auditRows(p.shopId, p.batchId, actionType)).map((row: any) => row.operator_id);

async function ensureProblemBin(shopId: number) {
  await withTenant(shopId, async (trx) => {
    const settings = await trx('shop_wms_settings').where({ shop_id: shopId }).first('problem_bin_location');
    if (settings?.problem_bin_location) return;
    const warehouse = await trx('warehouses').where({ shop_id: shopId, is_default: true })
      .first('warehouse_id', 'root_location_code');
    const prob = `B2-PROB-${shopId}`;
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

// ── contract ────────────────────────────────────────────────────────────────

describe('SF-PACK-OPERATIONAL-B2-1 — Pack assignment recovery and ownership', () => {
  // RETIRED (SF-PACK-B2-1-LEGACY-TEST-CONTRACT-CLOSURE-001) — covered by S09 (takeover after idle: nothing reset, audited) + S12/S12b (owner/admin recovery = authorised named takeover, audited). Batch-level release to 'unowned' does not exist under B2-S1.
  it.skip('R1 — owner releases an idle batch; Pack evidence, inventory, order and commercial state are unchanged', async () => {
    const p = await labelledBatch();
    await startPack(p);
    await ageIdle(p, p.threshold + 1);
    const before = await packEvidence(p);
    const res = await packAssign(p.fx.shop.ownerToken, p.batchId, null);
    expect({
      res: r(res), batch: await owner(p), evidence: await packEvidence(p), audit: await auditOps(p, 'pack_release'),
    }).toEqual({
      res: { status: 200, error: undefined }, batch: { status: 'packing', packed_by: null }, evidence: before,
      audit: [p.fx.shop.ownerId],
    });
  });

  // RETIRED (SF-PACK-B2-1-LEGACY-TEST-CONTRACT-CLOSURE-001) — covered by S08 (early, recent-activity-after-long-idle, and exactly-at-limit edges; idle from server session activity).
  it.skip('R2 — supervisor release before the idle threshold is refused; idle is measured from server Pack activity', async () => {
    const p = await labelledBatch();
    await startPack(p);
    const before = await packEvidence(p);

    await ageIdle(p, p.threshold - 1); // limit - 1
    const early = await packAssign(p.fx.shop.ownerToken, p.batchId, null);

    // Claimed long ago, but the last server-recorded Pack activity (a real scan) is recent.
    await agePack(p, { claimedMinutes: p.threshold + 60, activityMinutes: 1 });
    const recentActivity = await packAssign(p.fx.shop.ownerToken, p.batchId, null);
    const afterRefusals = { batch: await owner(p), evidence: await packEvidence(p), audit: await auditOps(p, 'pack_release') };

    await ageIdle(p, p.threshold); // limit
    const atLimit = await packAssign(p.fx.shop.ownerToken, p.batchId, null);

    expect({ early: r(early), recentActivity: r(recentActivity), afterRefusals, atLimit: r(atLimit), final: await owner(p) })
      .toEqual({
        early: { status: 409, error: 'PACK_NOT_IDLE' },
        recentActivity: { status: 409, error: 'PACK_NOT_IDLE' },
        afterRefusals: { batch: { status: 'packing', packed_by: p.packer.userId }, evidence: before, audit: [] },
        atLimit: { status: 200, error: undefined },
        final: { status: 'packing', packed_by: null },
      });
  });

  // RETIRED (SF-PACK-B2-1-LEGACY-TEST-CONTRACT-CLOSURE-001) — covered by S14 (self-release keeps the order packing and its evidence; pack_session_release audited).
  it.skip('R3a — the current packer may self-release at any time; evidence is unchanged and audited', async () => {
    const p = await labelledBatch();
    await startPack(p); // fresh activity: not idle
    const before = await packEvidence(p);
    const res = await packRelease(p.packer.token, p.batchId);
    expect({ res: r(res), batch: await owner(p), evidence: await packEvidence(p), audit: await auditOps(p, 'pack_release') })
      .toEqual({
        res: { status: 200, error: undefined }, batch: { status: 'packing', packed_by: null }, evidence: before,
        audit: [p.packer.userId],
      });
  });

  // RETIRED (SF-PACK-B2-1-LEGACY-TEST-CONTRACT-CLOSURE-001) — covered by S03 (peer start of a held order refused, zero writes) + S06 (foreign-operator/tokenless/forged writes refused) + S12b/S23 (operators cannot authorise) + S13.
  it.skip('R3b — an unrelated operator cannot release, reassign, claim, open or scan another packer\'s batch (even idle)', async () => {
    const p = await labelledBatch();
    await startPack(p);
    await ageIdle(p, p.threshold + 1);
    const before = await packEvidence(p);
    const c = p.unrelated;
    const attempts = {
      selfReleaseOfOther: r(await packRelease(c.token, p.batchId)),
      supervisorRelease: r(await packAssign(c.token, p.batchId, null)),
      supervisorReassignToSelf: r(await packAssign(c.token, p.batchId, c.userId)),
      peerClaim: (await packClaim(c.token, p.batchId)).status,
      peerOpen: r(await openOrder(c.token, p.batchId, p.o1.orderId)),
      peerLsuScan: r(await freeScan(c.token, p.o1.units[1], p.o1.orderId)),
    };
    expect({ attempts, batch: await owner(p), evidence: await packEvidence(p) }).toEqual({
      attempts: {
        selfReleaseOfOther: { status: 409, error: 'BATCH_NOT_OWNED_BY_PACKER' },
        supervisorRelease: { status: 403, error: 'ACTION_FORBIDDEN' },
        supervisorReassignToSelf: { status: 403, error: 'ACTION_FORBIDDEN' },
        peerClaim: 409,
        peerOpen: { status: 409, error: 'BATCH_ALREADY_CLAIMED' },
        peerLsuScan: { status: 409, error: 'BATCH_NOT_OWNED_BY_PACKER' },
      },
      batch: { status: 'packing', packed_by: p.packer.userId },
      evidence: before,
    });
  });

  // RETIRED (SF-PACK-B2-1-LEGACY-TEST-CONTRACT-CLOSURE-001) — covered by S09 + S10 (new generation gains access after custody ack; every earlier generation fenced) + S12.
  it.skip('R4 — admin reassignment to an eligible operator grants the new packer access and revokes the old', async () => {
    const p = await labelledBatch();
    const admin = await createMember(p.shopId, 'admin', 'admin');
    await startPack(p);
    await ageIdle(p, p.threshold + 1);
    const before = await packEvidence(p);
    const res = await packAssign(admin.token, p.batchId, p.replacement.userId);
    const atReassign = { batch: await owner(p), evidence: await packEvidence(p), audit: await auditOps(p, 'pack_reassign') };
    const oldPacker = r(await freeScan(p.packer.token, p.o1.units[1], p.o1.orderId));
    const newPacker = await freeScan(p.replacement.token, p.o1.units[1], p.o1.orderId);
    expect({
      res: r(res), atReassign, oldPacker,
      newPacker: { status: newPacker.status, type: newPacker.body.type, complete: newPacker.body.order_complete },
    }).toEqual({
      res: { status: 200, error: undefined },
      atReassign: { batch: { status: 'packing', packed_by: p.replacement.userId }, evidence: before, audit: [admin.userId] },
      oldPacker: { status: 409, error: 'BATCH_NOT_OWNED_BY_PACKER' },
      newPacker: { status: 200, type: 'unit_resolved', complete: true },
    });
  });

  // RETIRED (SF-PACK-B2-1-LEGACY-TEST-CONTRACT-CLOSURE-001) — covered by S13 (ineligible, revoked, unknown, cross-tenant operators refused; no change).
  it.skip('R5 — an ineligible or cross-tenant assignee is refused with no change', async () => {
    const p = await labelledBatch();
    const revoked = await createMember(p.shopId, 'revoked');
    await withTenant(p.shopId, (trx) => trx('shop_memberships')
      .where({ shop_id: p.shopId, user_id: revoked.userId }).update({ revoked_at: new Date() }));
    const other = await fixture();
    await startPack(p);
    await ageIdle(p, p.threshold + 1);
    const before = await packEvidence(p);
    const attempts = {
      revokedMember: r(await packAssign(p.fx.shop.ownerToken, p.batchId, revoked.userId)),
      otherTenantUser: r(await packAssign(p.fx.shop.ownerToken, p.batchId, other.A.userId)),
      unknownUser: r(await packAssign(p.fx.shop.ownerToken, p.batchId, 2_000_000_000)),
    };
    expect({ attempts, batch: await owner(p), evidence: await packEvidence(p), audit: await auditOps(p, 'pack_reassign') })
      .toEqual({
        attempts: {
          revokedMember: { status: 400, error: 'INVALID_PACK_ASSIGNEE' },
          otherTenantUser: { status: 400, error: 'INVALID_PACK_ASSIGNEE' },
          unknownUser: { status: 400, error: 'INVALID_PACK_ASSIGNEE' },
        },
        batch: { status: 'packing', packed_by: p.packer.userId },
        evidence: before,
        audit: [],
      });
  });

  // RETIRED (SF-PACK-B2-1-LEGACY-TEST-CONTRACT-CLOSURE-001) — covered by Explicit batch claim is retired (410 PACK_BATCH_CLAIM_RETIRED asserted in pack-order-session-c1-gates). Reclaim intent: S14 (restart with custody confirmation) + S19 (legacy packed_by batch converts without changing evidence).
  it.skip('R6a — an unowned packing batch is reclaimed by explicit claim; evidence and order states are preserved', async () => {
    const p = await labelledBatch();
    await startPack(p);
    await makeUnowned(p);
    const before = await packEvidence(p);
    const res = await packClaim(p.replacement.token, p.batchId);
    expect({ res: r(res), batch: await owner(p), evidence: await packEvidence(p), audit: await auditOps(p, 'pack_reclaim') })
      .toEqual({
        res: { status: 200, error: undefined }, batch: { status: 'packing', packed_by: p.replacement.userId },
        evidence: before, audit: [p.replacement.userId],
      });
  });

  // RETIRED (SF-PACK-B2-1-LEGACY-TEST-CONTRACT-CLOSURE-001) — covered by S14 + S15 (resume shows saved verification: packed 1 / outstanding 1).
  it.skip('R6b — an unowned packing batch is reclaimed by opening an order; saved verification is shown', async () => {
    const p = await labelledBatch();
    await startPack(p);
    await makeUnowned(p);
    const before = await packEvidence(p);
    const res = await openOrder(p.replacement.token, p.batchId, p.o1.orderId);
    const line = res.body?.line_items?.[0];
    expect({
      res: r(res), progress: line && { packed: line.packed_quantity, outstanding: line.lsu_outstanding_quantity },
      batch: await owner(p), evidence: await packEvidence(p), audit: await auditOps(p, 'pack_reclaim'),
    }).toEqual({
      res: { status: 200, error: undefined }, progress: { packed: 1, outstanding: 1 },
      batch: { status: 'packing', packed_by: p.replacement.userId }, evidence: before, audit: [p.replacement.userId],
    });
  });

  // RETIRED (SF-PACK-B2-1-LEGACY-TEST-CONTRACT-CLOSURE-001) — covered by S01b (LSU scan starts a session only for a free order) + pack-lock-order-p1-dl L8 (start, scan, closure and meter commit once).
  it.skip('R6c — an unowned packing batch is reclaimed by a first LSU scan, which then counts as verification', async () => {
    const p = await labelledBatch();
    await startPack(p);
    await makeUnowned(p);
    const usageBefore = await readUsage(p.shopId, p.periodId);
    const res = await freeScan(p.replacement.token, p.o1.units[1], p.o1.orderId);
    const ows = await withTenant(p.shopId, (trx) =>
      trx('order_warehouse_status').where({ lasyncro_order_id: p.o1.orderId }).first('status'));
    expect({
      res: { status: res.status, type: res.body.type, error: res.body.error }, batch: await owner(p),
      o1: ows?.status, usageDelta: (await readUsage(p.shopId, p.periodId)) - usageBefore,
      audit: await auditOps(p, 'pack_reclaim'),
    }).toEqual({
      res: { status: 200, type: 'unit_resolved', error: undefined },
      batch: { status: 'packing', packed_by: p.replacement.userId },
      o1: 'packed', usageDelta: 1, audit: [p.replacement.userId],
    });
  });

  // RETIRED (SF-PACK-B2-1-LEGACY-TEST-CONTRACT-CLOSURE-001) — covered by S05 (two operators racing to start one order: exactly one active session, real overlap).
  it.skip('R7 — two operators racing to claim an unowned batch produce exactly one owner (real overlap)', async () => {
    const p = await labelledBatch();
    await startPack(p);
    await makeUnowned(p);
    const before = await packEvidence(p);
    const holder = await holdRowLock(p.shopId, 'pick_batches', { shop_id: p.shopId, pick_batch_id: p.batchId });
    const pB = send(packClaim(p.replacement.token, p.batchId));
    const pC = send(packClaim(p.unrelated.token, p.batchId));
    try {
      await untilLockWaiters(p.shopId, 2);
    } finally {
      await holder.release();
    }
    const [resB, resC] = await Promise.all([pB, pC]);
    const winners = [[resB, p.replacement.userId], [resC, p.unrelated.userId]]
      .filter(([res]) => (res as request.Response).status === 200).map(([, id]) => id);
    expect({
      statuses: [resB.status, resC.status].sort(), winners: winners.length,
      batch: await owner(p), evidence: await packEvidence(p), audit: (await auditOps(p, 'pack_reclaim')).length,
    }).toEqual({
      statuses: [200, 409], winners: 1,
      batch: { status: 'packing', packed_by: winners[0] }, evidence: before, audit: 1,
    });
  });

  // RETIRED (SF-PACK-B2-1-LEGACY-TEST-CONTRACT-CLOSURE-001) — covered by S15 (saved verification resumes; no re-scan; one closure; one meter).
  it.skip('R8 — mid-order recovery resumes saved verification; no re-scan, no reset, one closure', async () => {
    const p = await labelledBatch();
    await startPack(p);
    await ageIdle(p, p.threshold + 1);
    const usageBefore = await readUsage(p.shopId, p.periodId);
    expect(r(await packAssign(p.fx.shop.ownerToken, p.batchId, p.replacement.userId))).toEqual({ status: 200, error: undefined });
    const resume = await openOrder(p.replacement.token, p.batchId, p.o1.orderId);
    const line = resume.body?.line_items?.[0];
    const beforeRescan = await packEvidence(p);
    const rescan = r(await freeScan(p.replacement.token, p.o1.units[0], p.o1.orderId));
    const afterRescan = await packEvidence(p);
    const finish = await freeScan(p.replacement.token, p.o1.units[1], p.o1.orderId);
    const o1Scans = await withTenant(p.shopId, (trx) => trx('pack_scan_log')
      .where({ shop_id: p.shopId, pick_batch_id: p.batchId, lasyncro_order_id: p.o1.orderId })
      .pluck('lasyncro_unit_id'));
    expect({
      resume: { status: resume.status, packed: line?.packed_quantity, outstanding: line?.lsu_outstanding_quantity },
      rescan, rescanWroteNothing: afterRescan, finish: { status: finish.status, complete: finish.body.order_complete },
      o1Scans: [...o1Scans].sort(), usageDelta: (await readUsage(p.shopId, p.periodId)) - usageBefore,
    }).toEqual({
      resume: { status: 200, packed: 1, outstanding: 1 },
      rescan: { status: 409, error: 'already_packed' }, rescanWroteNothing: beforeRescan,
      finish: { status: 200, complete: true },
      o1Scans: [p.o1.units[0], p.o1.units[1]].sort(), usageDelta: 1,
    });
  });

  // RETIRED (SF-PACK-B2-1-LEGACY-TEST-CONTRACT-CLOSURE-001) — covered by PORTED as pack-order-session-b2-1 S15b (R9) — same assertions in session terms (reopen refused, tokenless rescan 'already_packed', sibling rows byte-identical, meter +1/+1, batch pack_complete).
  it.skip('R9 — orders already packed before recovery stay unchanged and are never metered again', async () => {
    const p = await labelledBatch();
    await startPack(p);
    await packO2(p); // o2 closes and meters (usage 11)
    const usageAfterO2 = await readUsage(p.shopId, p.periodId);
    const o2Before = await withTenant(p.shopId, async (trx) => ({
      ows: await trx('order_warehouse_status').where({ lasyncro_order_id: p.o2.orderId })
        .first('status', 'packed_at', 'shipped_at'),
      scans: await trx('pack_scan_log').where({ shop_id: p.shopId, lasyncro_order_id: p.o2.orderId })
        .orderBy('scan_id').select('*'),
    }));
    await ageIdle(p, p.threshold + 1);
    expect(r(await packAssign(p.fx.shop.ownerToken, p.batchId, p.replacement.userId))).toEqual({ status: 200, error: undefined });
    const reopen = r(await openOrder(p.replacement.token, p.batchId, p.o2.orderId));
    const rescan = r(await freeScan(p.replacement.token, p.o2.units[0], p.o2.orderId));
    const finish = await freeScan(p.replacement.token, p.o1.units[1], p.o1.orderId);
    const o2After = await withTenant(p.shopId, async (trx) => ({
      ows: await trx('order_warehouse_status').where({ lasyncro_order_id: p.o2.orderId })
        .first('status', 'packed_at', 'shipped_at'),
      scans: await trx('pack_scan_log').where({ shop_id: p.shopId, lasyncro_order_id: p.o2.orderId })
        .orderBy('scan_id').select('*'),
    }));
    expect({
      usageAfterO2, reopen, rescan, finish: finish.status, o2: o2After,
      usage: await readUsage(p.shopId, p.periodId), batch: (await owner(p)).status,
    }).toEqual({
      usageAfterO2: 11, reopen: { status: 409, error: 'PACK_ORDER_ALREADY_PACKED' },
      rescan: { status: 409, error: 'already_packed' }, finish: 200, o2: o2Before,
      usage: 12, batch: 'pack_complete',
    });
  });

  // RETIRED (SF-PACK-B2-1-LEGACY-TEST-CONTRACT-CLOSURE-001) — covered by S16 (non-holder LSO on in-progress and packed orders refused; zero writes).
  it.skip('R10 — an LSO invoice scan by a non-owner is refused with zero writes', async () => {
    const p = await labelledBatch();
    await startPack(p); // o1 partially verified by A
    await packO2(p); // o2 closed by A; batch still packing (o1 open)
    const before = await packEvidence(p);
    const inProgress = r(await freeScan(p.unrelated.token, p.o1.lso));
    const closed = r(await freeScan(p.unrelated.token, p.o2.lso));
    expect({ inProgress, closed, batch: await owner(p), evidence: await packEvidence(p) }).toEqual({
      inProgress: { status: 409, error: 'BATCH_NOT_OWNED_BY_PACKER' },
      closed: { status: 409, error: 'BATCH_NOT_OWNED_BY_PACKER' },
      batch: { status: 'packing', packed_by: p.packer.userId },
      evidence: before,
    });
  });

  // RETIRED (SF-PACK-B2-1-LEGACY-TEST-CONTRACT-CLOSURE-001) — covered by PORTED as pack-order-session-b2-1 S17b-1 + S17b-2 (R11) — overlap forced on the ORDER row as in R11, with the lock winner forced and asserted both ways; S17 covers the batch-row variant.
  it.skip('R11 — cancellation and reassignment overlapping on the same order neither deadlock nor lose either effect', async () => {
    const p = await labelledBatch();
    await startPack(p);
    await ageIdle(p, p.threshold + 1);
    await ensureProblemBin(p.shopId);
    const holder = await holdRowLock(p.shopId, 'orders', { shop_id: p.shopId, lasyncro_order_id: p.o1.orderId });
    const cancel = cancelCanonically(p.shopId, p.o1.orderId).then(() => 'ok', (e: any) => `ERR:${e?.code ?? ''}:${e?.message}`);
    const reassign = send(packAssign(p.fx.shop.ownerToken, p.batchId, p.replacement.userId));
    let overlap = 'established';
    try {
      await untilLockWaiters(p.shopId, 2);
    } catch (e) {
      overlap = (e as Error).message;
    } finally {
      await holder.release();
    }
    const bounded = <T>(x: Promise<T>) => Promise.race([
      x, new Promise<string>((res) => setTimeout(() => res('TIMEOUT_60S'), 60_000)),
    ]);
    const [cancelResult, reassignRes] = await Promise.all([bounded(cancel), bounded(reassign)]);
    const fulfillment = await withTenant(p.shopId, (trx) =>
      trx('order_fulfillment_status').where({ lasyncro_order_id: p.o1.orderId }).first('status'));
    expect({
      overlap, cancel: cancelResult,
      reassign: typeof reassignRes === 'string' ? reassignRes : r(reassignRes as request.Response),
      o1Fulfillment: fulfillment?.status, batch: await owner(p),
    }).toEqual({
      overlap: 'established', cancel: 'ok', reassign: { status: 200, error: undefined },
      o1Fulfillment: 'cancelled', batch: { status: 'packing', packed_by: p.replacement.userId },
    });
  });

  // RETIRED (SF-PACK-B2-1-LEGACY-TEST-CONTRACT-CLOSURE-001) — covered by S22 (cross-tenant session routes 404, no change) + S13 (cross-tenant assignee refused).
  it.skip('R12 — cross-tenant release, reassignment and self-release are refused with no change', async () => {
    const p = await labelledBatch();
    const other = await fixture();
    await startPack(p);
    await ageIdle(p, p.threshold + 1);
    const before = await packEvidence(p);
    const attempts = {
      release: r(await packAssign(other.shop.ownerToken, p.batchId, null)),
      reassign: r(await packAssign(other.shop.ownerToken, p.batchId, other.A.userId)),
      selfRelease: r(await packRelease(other.A.token, p.batchId)),
    };
    expect({ attempts, batch: await owner(p), evidence: await packEvidence(p) }).toEqual({
      attempts: {
        release: { status: 404, error: 'PACK_BATCH_NOT_FOUND' },
        reassign: { status: 404, error: 'PACK_BATCH_NOT_FOUND' },
        selfRelease: { status: 404, error: 'PACK_BATCH_NOT_FOUND' },
      },
      batch: { status: 'packing', packed_by: p.packer.userId },
      evidence: before,
    });
  });

  it('D8 — wms:pack:assign is a dedicated owner/admin permission, independent of wms:pick:assign', () => {
    expect({
      pack: ACTION_ROLE_MAP['wms:pack:assign'],
      pick: ACTION_ROLE_MAP['wms:pick:assign'],
    }).toEqual({ pack: ['owner', 'admin'], pick: ['owner', 'admin'] });
  });
});

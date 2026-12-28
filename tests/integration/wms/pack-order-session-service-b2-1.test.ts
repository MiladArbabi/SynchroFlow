/**
 * SF-PACK-B2-1-ORDER-SESSION-IMPL-B — service-level contract of packOrderSession.service
 * (decision contract r5 §L2.11, migration 0235). Routes and scan fences are IMPL-C;
 * this suite calls the service directly inside real tenant transactions (sf_app, RLS)
 * on a disposable DB. Batches are built through the real release / Pick routes.
 *
 * Concurrency cases prove REAL overlap: the batch row is held by a separate
 * transaction until both contenders are observed as lock waiters.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { systemQuery, withTenant } from '@lasyncro/backend-core/db.js';
import { getOrRotateOpenUsagePeriod } from 'api-src/api/billing/usagePeriod.service';
import { anchorPackOrders } from 'api-src/services/wms/packOrderAnchor.service';
import { confirmPackScan } from 'api-src/services/wms/packScan.service';
import { unwindCancelledOrder } from 'api-src/services/wms/cancellationUnwind.service';
import { resolvePickRecoveryThresholdMinutes } from 'api-src/services/wms/pickAssignment.service';
import { ACTION_ROLE_MAP, LOCKED_ACTIONS } from 'api-src/services/permissions/permissionPolicy';
import {
  acknowledgePackOrderCustody, assertPackSessionWrite, authorizePackOrderTakeover, closePackOrderSession,
  convertLegacyPackBatch, recordPackSessionActivity, releasePackOrderSession, startPackOrderSession,
  takeOverPackOrderSession, PACK_ORDER_ALREADY_PACKED_MESSAGE, PACK_SESSION_HELD_MESSAGE,
} from 'api-src/services/wms/packOrderSession.service';
import { app, claim, complete, createMember, fixture, seedOrder, type Fx, type Member } from './pick-assign-sf-01.fixture';

const mockDispatchNotification = jest.fn().mockResolvedValue(undefined);
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: (...args: unknown[]) => mockDispatchNotification(...args),
}));
jest.setTimeout(240_000);
afterAll(async () => { await db.destroy(); });

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

// ── fixture ─────────────────────────────────────────────────────────────────

interface B {
  fx: Fx; shopId: number; batchId: string; orders: string[]; periodId: number; threshold: number;
  A: Member; B: Member; C: Member; D: Member; admin: Member; picker: Member; pickGen: string;
}

/** One batch of `count` generic single-unit orders, Picked; Pick-completed unless told otherwise. */
async function batch(count = 3, opts: { pickComplete?: boolean } = {}): Promise<B> {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  const periodId = await withTenant(shopId, async (trx) => {
    const sub = { tier: 'core', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: 'cus_b2s_svc',
      extra_seats: 10 }; // B4: Core includes three; these shops have more people working.
    const existing = await trx('shop_subscriptions').where({ shop_id: shopId }).first('id');
    if (existing) await trx('shop_subscriptions').where({ shop_id: shopId }).update(sub);
    else await trx('shop_subscriptions').insert({ shop_id: shopId, ...sub });
    const period = await getOrRotateOpenUsagePeriod(trx, shopId);
    await trx('shop_usage_metrics').where({ id: period.id, shop_id: shopId }).update({ shipped_orders: 10 });
    return Number(period.id);
  });
  const orders: string[] = [];
  for (let i = 0; i < count; i++) orders.push(await seedOrder(shopId, fx.variants[0], 1));
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: orders, exclusive: true });
  expect(rel.status).toBe(201);
  const batchId = rel.body.pick_batch_id as string;
  const picker = await createMember(shopId, 'picker');
  const allocs = await withTenant(shopId, (trx) => trx('pick_reservation_allocations').where({ shop_id: shopId, pick_batch_id: batchId }).select('*'));
  const pickGen = (await claim(picker.token, batchId)).body.pick_claim_generation;
  for (const a of allocs) {
    const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(picker.token)).send({
      pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
      reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: Number(a.quantity),
      pick_claim_generation: pickGen,
    });
    expect(pick.status).toBe(201);
  }
  if (opts.pickComplete !== false) expect((await complete(picker.token, batchId, pickGen)).status).toBe(200);
  const threshold = await withTenant(shopId, (trx) => resolvePickRecoveryThresholdMinutes(trx, shopId, batchId));
  return {
    fx, shopId, batchId, orders, periodId, threshold, A: fx.A, B: fx.B, C: fx.C,
    D: await createMember(shopId, 'op-d'), admin: await createMember(shopId, 'admin', 'admin'), picker, pickGen,
  };
}

// ── harness ─────────────────────────────────────────────────────────────────

type Outcome<T> = { ok: true; value: T; code?: undefined; details?: undefined } | { ok: false; value?: undefined; code: string; details?: any };
async function run<T>(shopId: number, fn: (trx: any) => Promise<T>): Promise<Outcome<T>> {
  try { return { ok: true, value: await withTenant(shopId, fn) }; }
  catch (e: any) { return { ok: false, code: e?.code ?? e?.message, details: e?.details }; }
}
const code = (o: Outcome<unknown>) => (o.ok ? 'OK' : o.code);
const lockBatch = (trx: any, p: B) => trx('pick_batches').where({ shop_id: p.shopId, pick_batch_id: p.batchId }).forUpdate().first('status');

const start = (p: B, userId: number, orderId = p.orders[0]) =>
  run(p.shopId, (trx) => startPackOrderSession(trx, { shopId: p.shopId, batchId: p.batchId, orderId, userId }));
const takeover = (p: B, userId: number, expected: unknown, orderId = p.orders[0], reason?: string) =>
  run(p.shopId, (trx) => takeOverPackOrderSession(trx, { shopId: p.shopId, batchId: p.batchId, orderId, userId, expectedSessionId: expected, reason }));
const authorize = (p: B, actingUserId: number, operatorId: number | null, expected: unknown, orderId = p.orders[0], reason = 'Packer moved to receiving') =>
  run(p.shopId, (trx) => authorizePackOrderTakeover(trx, {
    shopId: p.shopId, batchId: p.batchId, orderId, actingUserId, authorizedOperatorId: operatorId, expectedSessionId: expected, reason,
  }));
const ack = (p: B, userId: number, sessionId: unknown, orderId = p.orders[0]) =>
  run(p.shopId, (trx) => acknowledgePackOrderCustody(trx, { shopId: p.shopId, batchId: p.batchId, orderId, userId, sessionId }));
const release = (p: B, userId: number, sessionId: unknown, orderId = p.orders[0]) =>
  run(p.shopId, (trx) => releasePackOrderSession(trx, { shopId: p.shopId, batchId: p.batchId, orderId, userId, sessionId }));
/** The write fence exactly as a Pack write would call it: batch lock first. */
const fence = (p: B, userId: number, sessionId: unknown, orderId = p.orders[0]) =>
  run(p.shopId, async (trx) => { await lockBatch(trx, p); return assertPackSessionWrite(trx, { shopId: p.shopId, batchId: p.batchId, orderId, userId, sessionId }); });
const touch = (p: B, sessionId: string) =>
  run(p.shopId, async (trx) => { await lockBatch(trx, p); await recordPackSessionActivity(trx, { shopId: p.shopId, sessionId }); });
const sid = (o: Outcome<any>): string | undefined => (o.ok ? o.value.session?.id : undefined);

const sessions = (p: { shopId: number }, orderId?: string) => withTenant(p.shopId, (trx) => trx('pack_order_sessions')
  .where({ shop_id: p.shopId }).modify((q) => { if (orderId) q.where({ lasyncro_order_id: orderId }); })
  .orderBy([{ column: 'lasyncro_order_id' }, { column: 'generation' }])
  .select('lasyncro_order_id', 'generation', 'operator_id', 'status', 'origin', 'custody_ack_required', 'end_reason'));
const view = async (p: B, orderId = p.orders[0]) => (await sessions(p, orderId))
  .map((s: any) => `${s.generation}:${s.operator_id}:${s.status}:${s.origin}${s.custody_ack_required ? ':custody' : ''}`);
const ageSession = (p: B, minutes: number, orderId = p.orders[0]) => withTenant(p.shopId, (trx) => trx('pack_order_sessions')
  .where({ shop_id: p.shopId, lasyncro_order_id: orderId, status: 'active' })
  .update({ last_activity_at: trx.raw(`now() - (? * interval '1 minute')`, [minutes]) }));
const audits = async (p: { shopId: number }, actionType: string, orderId: string) => (await withTenant(p.shopId, (trx) =>
  trx('operator_audit_log').where({ shop_id: p.shopId, action_type: actionType })
    .whereRaw(`metadata->>'lasyncro_order_id' = ?`, [orderId]).orderBy('occurred_at').select('operator_id', 'entity_type')))
  .map((r: any) => `${r.operator_id}:${r.entity_type}`);
const ows = async (p: B) => Object.fromEntries((await withTenant(p.shopId, (trx) =>
  trx('order_warehouse_status').whereIn('lasyncro_order_id', p.orders).select('lasyncro_order_id', 'status')))
  .map((r: any) => [p.orders.indexOf(r.lasyncro_order_id), r.status]));

/** Pack evidence, inventory, custody lineage and B1 commercial state — never touched by ownership operations. */
const evidence = (p: B) => withTenant(p.shopId, async (trx) => ({
  packScans: await trx('pack_scan_log').where({ shop_id: p.shopId }).orderBy('scan_id').select('*'),
  pickScans: await trx('pick_scan_log').where({ shop_id: p.shopId }).orderBy('scan_id').select('scan_id', 'status', 'quantity_confirmed'),
  units: await trx('inventory_units').where({ shop_id: p.shopId }).orderBy('id').select('lasyncro_unit_id', 'status', 'current_location_code'),
  movements: await trx('inventory_movements').where({ shop_id: p.shopId }).orderBy('lasyncro_inventory_movement_id').select('lasyncro_inventory_movement_id'),
  truth: await trx('inventory_truth').where({ shop_id: p.shopId }).orderBy(['lasyncro_variant_id', 'location_code']).select('*'),
  allocations: await trx('pick_reservation_allocations').where({ shop_id: p.shopId }).orderBy('allocation_id').select('allocation_id', 'quantity'),
  lineage: (await trx('pick_scan_unit_lineage').where({ shop_id: p.shopId }).count<{ count: string }[]>('* as count'))[0].count,
  settlement: (await trx('pick_scan_unit_settlement').where({ shop_id: p.shopId }).count<{ count: string }[]>('* as count'))[0].count,
  fulfillment: await trx('order_fulfillment_status').whereIn('lasyncro_order_id', p.orders).orderBy('lasyncro_order_id').select('lasyncro_order_id', 'status'),
  usage: await trx('shop_usage_metrics').where({ shop_id: p.shopId }).orderBy('id').select('id', 'shipped_orders'),
  billingEvents: await trx('domain_events').where({ shop_id: p.shopId }).where('event_type', 'like', 'billing/%').orderBy('id').select('id'),
  unitsPacked: (await trx('pick_batches').where({ shop_id: p.shopId, pick_batch_id: p.batchId }).first('units_packed')).units_packed,
}));

// ── real overlap (SF-PACK-COMMERCIAL-B1-CORRECTION-001 pattern) ─────────────

async function lockWaiters(shopId: number): Promise<number> {
  const r = await withTenant(shopId, (trx) => trx.raw(`SELECT count(*)::int AS n FROM pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock'`));
  return Number(r.rows[0].n);
}
async function overlapped<T>(p: B, waiters: number, fire: () => Promise<T>[]): Promise<{ overlap: string; results: (T | string)[] }> {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => { locked = r; });
  const holder = withTenant(p.shopId, async (trx) => { await lockBatch(trx, p); locked(); await gate; });
  await isLocked;
  const pending = fire();
  let overlap = 'established';
  try {
    let ok = false;
    for (let i = 0; i < 400 && !ok; i++) { ok = (await lockWaiters(p.shopId)) >= waiters; if (!ok) await new Promise((r) => setImmediate(r)); }
    if (!ok) overlap = `OVERLAP_NOT_ESTABLISHED saw=${await lockWaiters(p.shopId)}`;
  } finally { release(); await holder; }
  const bounded = <X>(x: Promise<X>) => Promise.race([x, new Promise<string>((res) => setTimeout(() => res('TIMEOUT_60S'), 60_000))]);
  return { overlap, results: await Promise.all(pending.map(bounded)) };
}

const cancelCanonically = (shopId: number, orderId: string) => withTenant(shopId, async (trx) => {
  await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
  await trx('order_fulfillment_status').where({ lasyncro_order_id: orderId }).update({ status: 'cancelled', status_updated_at: new Date() });
  await unwindCancelledOrder(trx, shopId, orderId);
});
async function ensureProblemBin(shopId: number) {
  await withTenant(shopId, async (trx) => {
    const s = await trx('shop_wms_settings').where({ shop_id: shopId }).first('problem_bin_location');
    if (s?.problem_bin_location) return;
    const w = await trx('warehouses').where({ shop_id: shopId, is_default: true }).first('warehouse_id', 'root_location_code');
    const prob = `B2SVC-PROB-${shopId}`;
    await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: w.warehouse_id, location_code: prob, type: 'bin', parent_location_code: w.root_location_code, active: true, zone_type: 'problem' });
    await trx('shop_wms_settings').where({ shop_id: shopId }).update({ problem_bin_location: prob, updated_at: trx.fn.now() });
  });
}

// ── contract ────────────────────────────────────────────────────────────────

describe('packOrderSession.service — order-scoped Pack sessions (r5, IMPL-B)', () => {
  it('V01 — two operators racing for the same order: exactly one active session, the other HELD_BY_OTHER (real overlap)', async () => {
    const p = await batch(2);
    const { overlap, results } = await overlapped(p, 2, () => [start(p, p.A.userId), start(p, p.B.userId)]);
    const outcomes = (results as Outcome<any>[]).map(code).sort();
    const loser = (results as Outcome<any>[]).find((o) => !o.ok) as any;
    const rows = await sessions(p, p.orders[0]);
    expect({
      overlap, outcomes, loser: loser && { code: loser.code, takeover_eligible: loser.details?.takeover_eligible },
      rows: rows.map((s: any) => `${s.generation}:${s.status}:${s.origin}`),
      startAudits: (await audits(p, 'pack_session_start', p.orders[0])).length,
    }).toEqual({
      overlap: 'established', outcomes: ['OK', 'PACK_SESSION_HELD_BY_OTHER'],
      loser: { code: 'PACK_SESSION_HELD_BY_OTHER', takeover_eligible: false },
      rows: ['1:active:start'], startAudits: 1,
    });
  });

  it('V02 — different operators start different orders of one batch; siblings are never claimed', async () => {
    const p = await batch(3);
    const before = await evidence(p);
    const a = await start(p, p.A.userId, p.orders[0]);
    const afterA = await ows(p);
    const b = await start(p, p.B.userId, p.orders[1]);
    const batchRow = await withTenant(p.shopId, (trx) => trx('pick_batches').where({ pick_batch_id: p.batchId }).first('status', 'packed_by'));
    expect({
      a: code(a), b: code(b), afterA, final: await ows(p), batch: batchRow,
      o0: await view(p, p.orders[0]), o1: await view(p, p.orders[1]), o2: await view(p, p.orders[2]),
      evidenceUnchanged: await evidence(p),
    }).toEqual({
      a: 'OK', b: 'OK', afterA: { 0: 'packing', 1: 'picked', 2: 'picked' }, final: { 0: 'packing', 1: 'packing', 2: 'picked' },
      batch: { status: 'packing', packed_by: p.A.userId },
      o0: [`1:${p.A.userId}:active:start`], o1: [`1:${p.B.userId}:active:start`], o2: [],
      evidenceUnchanged: before,
    });
  });

  it('V03 — same-operator multi-tab resume returns the same generation with no write', async () => {
    const p = await batch(1);
    const first = await start(p, p.A.userId);
    const auditsBefore = await audits(p, 'pack_session_start', p.orders[0]);
    const second = await start(p, p.A.userId);
    const third = await start(p, p.A.userId);
    expect({
      first: code(first), resumed: [second.ok && second.value.resumed, third.ok && third.value.resumed],
      same: sid(first) !== undefined && sid(second) === sid(first) && sid(third) === sid(first),
      rows: await view(p), startAudits: (await audits(p, 'pack_session_start', p.orders[0])).length, auditsBefore: auditsBefore.length,
    }).toEqual({ first: 'OK', resumed: [true, true], same: true, rows: [`1:${p.A.userId}:active:start`], startAudits: 1, auditsBefore: 1 });
  });

  it('V04 — idle threshold from server activity: expiry transfers nothing; an accepted write refreshes activity', async () => {
    const p = await batch(1);
    const a = await start(p, p.A.userId);
    await ageSession(p, p.threshold - 1);
    const early = await takeover(p, p.B.userId, sid(a));
    await ageSession(p, p.threshold + 5);
    const heldAnswer = await start(p, p.B.userId);
    const holderStillWrites = await fence(p, p.A.userId, sid(a));
    const rowsWhileIdle = await view(p);
    await touch(p, sid(a)!); // the holder's accepted write
    const afterRefresh = await takeover(p, p.B.userId, sid(a));
    await ageSession(p, p.threshold); // exactly at the limit
    const atLimit = await takeover(p, p.B.userId, sid(a));
    expect({
      early: code(early), earlyDetails: !early.ok && { idle: early.details.idle_minutes, threshold: early.details.threshold_minutes },
      held: !heldAnswer.ok && { code: heldAnswer.code, eligible: heldAnswer.details.takeover_eligible },
      holderStillWrites: code(holderStillWrites), rowsWhileIdle,
      afterRefresh: code(afterRefresh), atLimit: atLimit.ok && atLimit.value.basis, final: await view(p),
    }).toEqual({
      early: 'PACK_SESSION_NOT_IDLE', earlyDetails: { idle: p.threshold - 1, threshold: p.threshold },
      held: { code: 'PACK_SESSION_HELD_BY_OTHER', eligible: true },
      holderStillWrites: 'OK', rowsWhileIdle: [`1:${p.A.userId}:active:start`],
      afterRefresh: 'PACK_SESSION_NOT_IDLE', atLimit: 'idle',
      final: [`1:${p.A.userId}:superseded:start`, `2:${p.B.userId}:active:takeover:custody`],
    });
    expect(p.threshold).toBe(30);
  });

  it('V05 (OD-2/OD-4, C3) — authorize → takeover only: authorization transfers nothing; the named operator takes over; no supervisor bypass', async () => {
    const takeoverAudit = async (q: B) => (await withTenant(q.shopId, (trx) => trx('operator_audit_log')
      .where({ shop_id: q.shopId, action_type: 'pack_session_takeover' }).whereRaw(`metadata->>'lasyncro_order_id' = ?`, [q.orders[0]])
      .select('operator_id', trx.raw(`metadata->>'basis' AS basis`), trx.raw(`(metadata->>'authorized_by')::int AS authorized_by`))))
      .map((r: any) => `${r.operator_id}:${r.basis}:${r.authorized_by}`);
    const p = await batch(1);
    const a = await start(p, p.A.userId); // fresh: not idle
    const byOperator = await authorize(p, p.B.userId, p.C.userId, sid(a));
    const noReason = await authorize(p, p.admin.userId, p.C.userId, sid(a), p.orders[0], ' ');
    const auth = await authorize(p, p.admin.userId, p.C.userId, sid(a));
    // Authorization alone never transfers custody: the holder keeps writing, nothing rotates.
    const afterAuthorization = { rows: await view(p), holderWrite: code(await fence(p, p.A.userId, sid(a))), takeoverAudit: await takeoverAudit(p) };
    const other = await takeover(p, p.D.userId, sid(a));
    const adminBypassWithReason = await takeover(p, p.admin.userId, sid(a), p.orders[0], 'Packer left the station');
    const named = await takeover(p, p.C.userId, sid(a));
    const namedBeforeAck = await fence(p, p.C.userId, sid(named));
    const staleReauthorize = await authorize(p, p.admin.userId, p.D.userId, sid(a));
    await ack(p, p.C.userId, sid(named));
    // Owner/admin who wants to pack follows the same path: authorize themselves, then take over.
    const p2 = await batch(1);
    const a2 = await start(p2, p2.A.userId);
    const supNoReason = await takeover(p2, p2.admin.userId, sid(a2));
    const supWithReason = await takeover(p2, p2.admin.userId, sid(a2), p2.orders[0], 'Packer left the station');
    const rowsAfterBypassAttempts = await view(p2);
    const selfAuth = await authorize(p2, p2.admin.userId, p2.admin.userId, sid(a2));
    const adminViaPath = await takeover(p2, p2.admin.userId, sid(a2));
    expect({
      byOperator: code(byOperator), noReason: code(noReason), auth: code(auth), afterAuthorization, other: code(other),
      adminBypassWithReason: code(adminBypassWithReason),
      named: named.ok && { basis: named.value.basis, gen: named.value.session.generation, custody: named.value.session.custody_ack_required },
      namedBeforeAck: code(namedBeforeAck), staleReauthorize: code(staleReauthorize), namedAfterAck: code(await fence(p, p.C.userId, sid(named))),
      rows: await view(p), authAudit: await audits(p, 'pack_takeover_authorized', p.orders[0]), takeoverAudit: await takeoverAudit(p),
      supNoReason: code(supNoReason), supWithReason: code(supWithReason), rowsAfterBypassAttempts,
      selfAuth: code(selfAuth), adminViaPath: adminViaPath.ok && { basis: adminViaPath.value.basis, custody: adminViaPath.value.session.custody_ack_required },
      p2TakeoverAudit: await takeoverAudit(p2),
      permission: { pack: ACTION_ROLE_MAP['wms:pack:assign'], locked: LOCKED_ACTIONS.has('wms:pack:assign'), pick: ACTION_ROLE_MAP['wms:pick:assign'] },
    }).toEqual({
      byOperator: 'PACK_ACTION_FORBIDDEN', noReason: 'PACK_TAKEOVER_REASON_REQUIRED', auth: 'OK',
      afterAuthorization: { rows: [`1:${p.A.userId}:active:start`], holderWrite: 'OK', takeoverAudit: [] },
      other: 'PACK_SESSION_NOT_IDLE', adminBypassWithReason: 'PACK_SESSION_NOT_IDLE',
      named: { basis: 'authorization', gen: 2, custody: true },
      namedBeforeAck: 'PACK_CUSTODY_ACK_REQUIRED', staleReauthorize: 'PACK_SESSION_SUPERSEDED', namedAfterAck: 'OK',
      rows: [`1:${p.A.userId}:superseded:start`, `2:${p.C.userId}:active:takeover`],
      authAudit: [`${p.admin.userId}:pack_order_session`],
      takeoverAudit: [`${p.C.userId}:authorization:${p.admin.userId}`],
      supNoReason: 'PACK_SESSION_NOT_IDLE', supWithReason: 'PACK_SESSION_NOT_IDLE',
      rowsAfterBypassAttempts: [`1:${p2.A.userId}:active:start`],
      selfAuth: 'OK', adminViaPath: { basis: 'authorization', custody: true },
      p2TakeoverAudit: [`${p2.admin.userId}:authorization:${p2.admin.userId}`],
      permission: { pack: ['owner', 'admin'], locked: true, pick: ['owner', 'admin'] },
    });
  });

  it('V06 — stale generations never regain write authority, including A → B → A', async () => {
    const p = await batch(1);
    const g1 = await start(p, p.A.userId);
    await ageSession(p, p.threshold + 1);
    const g2 = await takeover(p, p.B.userId, sid(g1));
    await ack(p, p.B.userId, sid(g2));
    await ageSession(p, p.threshold + 1);
    const g3 = await takeover(p, p.A.userId, sid(g2));
    const beforeAck = await fence(p, p.A.userId, sid(g3));
    await ack(p, p.A.userId, sid(g3));
    expect({
      gens: [g1, g2, g3].map((o) => (o.ok ? o.value.session.generation : code(o))),
      fences: {
        gen1ByA: code(await fence(p, p.A.userId, sid(g1))),
        gen2ByB: code(await fence(p, p.B.userId, sid(g2))),
        gen3ByB: code(await fence(p, p.B.userId, sid(g3))),
        forged: code(await fence(p, p.A.userId, crypto.randomUUID())),
        tokenless: code(await fence(p, p.A.userId, undefined)),
        gen3BeforeAck: code(beforeAck),
        gen3: code(await fence(p, p.A.userId, sid(g3))),
      },
      staleTakeover: code(await takeover(p, p.C.userId, sid(g1))),
      rows: await view(p),
    }).toEqual({
      gens: [1, 2, 3],
      fences: {
        gen1ByA: 'PACK_SESSION_SUPERSEDED', gen2ByB: 'PACK_SESSION_SUPERSEDED', gen3ByB: 'PACK_SESSION_SUPERSEDED',
        forged: 'PACK_SESSION_SUPERSEDED', tokenless: 'PACK_SESSION_REQUIRED', gen3BeforeAck: 'PACK_CUSTODY_ACK_REQUIRED', gen3: 'OK',
      },
      staleTakeover: 'PACK_SESSION_SUPERSEDED',
      rows: [`1:${p.A.userId}:superseded:start`, `2:${p.B.userId}:superseded:takeover`, `3:${p.A.userId}:active:takeover`],
    });
  });

  it('V07 — custody: no write before acknowledgement; only the holder of the current generation may acknowledge; audited once', async () => {
    const p = await batch(1);
    const a = await start(p, p.A.userId);
    const notRequired = await ack(p, p.A.userId, sid(a));
    await ageSession(p, p.threshold + 1);
    const t = await takeover(p, p.B.userId, sid(a));
    const writeBefore = await fence(p, p.B.userId, sid(t));
    const byOldHolder = await ack(p, p.A.userId, sid(a));
    const byOtherWithToken = await ack(p, p.C.userId, sid(t));
    const tokenless = await ack(p, p.B.userId, undefined);
    const ok = await ack(p, p.B.userId, sid(t));
    const again = await ack(p, p.B.userId, sid(t));
    expect({
      notRequired: code(notRequired), writeBefore: code(writeBefore), byOldHolder: code(byOldHolder),
      byOtherWithToken: code(byOtherWithToken), tokenless: code(tokenless), ok: code(ok), again: code(again),
      writeAfter: code(await fence(p, p.B.userId, sid(t))),
      ackAudit: await audits(p, 'pack_custody_ack', p.orders[0]),
    }).toEqual({
      notRequired: 'PACK_CUSTODY_ACK_NOT_REQUIRED', writeBefore: 'PACK_CUSTODY_ACK_REQUIRED', byOldHolder: 'PACK_SESSION_SUPERSEDED',
      byOtherWithToken: 'PACK_SESSION_SUPERSEDED', tokenless: 'PACK_SESSION_REQUIRED', ok: 'OK', again: 'PACK_CUSTODY_ACK_NOT_REQUIRED',
      writeAfter: 'OK', ackAudit: [`${p.B.userId}:pack_order_session`],
    });
  });

  it('V08 — self-release keeps the order packing; a different operator restarts with custody; the old token never revives', async () => {
    const p = await batch(1);
    const a = await start(p, p.A.userId);
    const peerRelease = await release(p, p.B.userId, sid(a));
    const rel = await release(p, p.A.userId, sid(a));
    const retry = await release(p, p.A.userId, sid(a));
    const orderAfterRelease = (await ows(p))[0];
    const b = await start(p, p.B.userId);
    const aRetryAfterRestart = await release(p, p.A.userId, sid(a));
    const aOldTokenWrite = await fence(p, p.A.userId, sid(a));
    const p2 = await batch(1);
    const a2 = await start(p2, p2.A.userId);
    await release(p2, p2.A.userId, sid(a2));
    const sameOperatorRestart = await start(p2, p2.A.userId);
    expect({
      peerRelease: code(peerRelease), rel: rel.ok && rel.value, retry: retry.ok && retry.value, orderAfterRelease,
      b: b.ok && { gen: b.value.session.generation, custody: b.value.session.custody_ack_required },
      aRetryAfterRestart: aRetryAfterRestart.ok && aRetryAfterRestart.value, aOldTokenWrite: code(aOldTokenWrite),
      rows: await view(p), releaseAudit: (await audits(p, 'pack_session_release', p.orders[0])).length,
      sameOperatorRestart: sameOperatorRestart.ok && { gen: sameOperatorRestart.value.session.generation, custody: sameOperatorRestart.value.session.custody_ack_required },
    }).toEqual({
      peerRelease: 'PACK_SESSION_SUPERSEDED', rel: { released: true, already_released: false }, retry: { released: false, already_released: true },
      orderAfterRelease: 'packing', b: { gen: 2, custody: true },
      aRetryAfterRestart: { released: false, already_released: true }, aOldTokenWrite: 'PACK_SESSION_SUPERSEDED',
      rows: [`1:${p.A.userId}:released:start`, `2:${p.B.userId}:active:start:custody`], releaseAudit: 1,
      sameOperatorRestart: { gen: 2, custody: false },
    });
  });

  it('V09 — idempotent retries: a replayed takeover returns the same generation; a resume after takeover returns it too', async () => {
    const p = await batch(1);
    const a = await start(p, p.A.userId);
    await ageSession(p, p.threshold + 1);
    const t1 = await takeover(p, p.B.userId, sid(a));
    const t2 = await takeover(p, p.B.userId, sid(a));
    const resume = await start(p, p.B.userId);
    const lateRival = await takeover(p, p.C.userId, sid(a));
    expect({
      t1: t1.ok && t1.value.idempotent, t2: t2.ok && { idempotent: t2.value.idempotent, same: t2.value.session.id === sid(t1) },
      resume: resume.ok && { resumed: resume.value.resumed, same: resume.value.session.id === sid(t1) },
      lateRival: code(lateRival), rows: await view(p), takeoverAudits: (await audits(p, 'pack_session_takeover', p.orders[0])).length,
    }).toEqual({
      t1: false, t2: { idempotent: true, same: true }, resume: { resumed: true, same: true }, lateRival: 'PACK_SESSION_SUPERSEDED',
      rows: [`1:${p.A.userId}:superseded:start`, `2:${p.B.userId}:active:takeover:custody`], takeoverAudits: 1,
    });
  });

  it('V10 — tenant isolation and ineligible operators fail closed with no change', async () => {
    const p = await batch(2);
    const other = await batch(1);
    const revoked = await createMember(p.shopId, 'revoked');
    await withTenant(p.shopId, (trx) => trx('shop_memberships').where({ shop_id: p.shopId, user_id: revoked.userId }).update({ revoked_at: new Date() }));
    const a = await start(p, p.A.userId);
    await ageSession(p, p.threshold + 1);
    const rowsBefore = await view(p);
    const asOther = <T>(fn: (trx: any) => Promise<T>) => run(other.shopId, fn);
    const cross = {
      start: code(await asOther((trx) => startPackOrderSession(trx, { shopId: other.shopId, batchId: p.batchId, orderId: p.orders[1], userId: other.A.userId }))),
      takeover: code(await asOther((trx) => takeOverPackOrderSession(trx, { shopId: other.shopId, batchId: p.batchId, orderId: p.orders[0], userId: other.A.userId, expectedSessionId: sid(a) }))),
      release: code(await asOther((trx) => releasePackOrderSession(trx, { shopId: other.shopId, batchId: p.batchId, orderId: p.orders[0], userId: other.A.userId, sessionId: sid(a) }))),
      ack: code(await asOther((trx) => acknowledgePackOrderCustody(trx, { shopId: other.shopId, batchId: p.batchId, orderId: p.orders[0], userId: other.A.userId, sessionId: sid(a) }))),
      authorize: code(await asOther((trx) => authorizePackOrderTakeover(trx, { shopId: other.shopId, batchId: p.batchId, orderId: p.orders[0], actingUserId: other.admin.userId, authorizedOperatorId: other.A.userId, expectedSessionId: sid(a), reason: 'cross tenant' }))),
      orderOfOtherBatch: code(await start(p, p.A.userId, other.orders[0])),
    };
    const ineligible = {
      revokedStart: code(await start(p, revoked.userId, p.orders[1])),
      revokedTakeover: code(await takeover(p, revoked.userId, sid(a))),
      authorizeRevoked: code(await authorize(p, p.admin.userId, revoked.userId, sid(a))),
      authorizeOtherTenantUser: code(await authorize(p, p.admin.userId, other.A.userId, sid(a))),
      authorizeUnknown: code(await authorize(p, p.admin.userId, 2_000_000_000, sid(a))),
      authorizeHolder: code(await authorize(p, p.admin.userId, p.A.userId, sid(a))),
    };
    expect({ cross, ineligible, rows: await view(p), otherRows: await sessions(other) }).toEqual({
      cross: {
        start: 'PACK_BATCH_NOT_FOUND', takeover: 'PACK_ORDER_NOT_IN_BATCH', release: 'PACK_ORDER_NOT_IN_BATCH',
        ack: 'PACK_ORDER_NOT_IN_BATCH', authorize: 'PACK_ORDER_NOT_IN_BATCH', orderOfOtherBatch: 'PACK_ORDER_NOT_IN_BATCH',
      },
      ineligible: {
        revokedStart: 'PACK_ACTION_FORBIDDEN', revokedTakeover: 'PACK_ACTION_FORBIDDEN', authorizeRevoked: 'INVALID_PACK_ASSIGNEE',
        authorizeOtherTenantUser: 'INVALID_PACK_ASSIGNEE', authorizeUnknown: 'INVALID_PACK_ASSIGNEE', authorizeHolder: 'INVALID_PACK_ASSIGNEE',
      },
      rows: rowsBefore, otherRows: [],
    });
  });

  it('V11 — a legacy packed_by batch converts lazily to sessions for the existing packer without evidence loss', async () => {
    const p = await batch(3);
    // The exact state the pre-r5 batch claim + one generic Pack scan wrote: whole batch claimed by A,
    // eligible orders packing, one verified scan on order 0. No session rows exist.
    await withTenant(p.shopId, async (trx) => {
      const now = new Date();
      await trx('pick_batches').where({ shop_id: p.shopId, pick_batch_id: p.batchId })
        .update({ status: 'packing', packed_by: p.A.userId, pack_claimed_at: now, pack_last_activity_at: now, units_packed: 1, updated_at: now });
      await trx('order_warehouse_status').whereIn('lasyncro_order_id', p.orders).update({ status: 'packing', status_updated_at: now, updated_at: now });
      const line = await trx('order_line_items').where({ lasyncro_order_id: p.orders[0] }).first('lasyncro_line_item_id', 'lasyncro_variant_id');
      await trx('pack_scan_log').insert({
        scan_id: crypto.randomUUID(), shop_id: p.shopId, pick_batch_id: p.batchId, lasyncro_order_id: p.orders[0],
        lasyncro_line_item_id: line.lasyncro_line_item_id, lasyncro_variant_id: line.lasyncro_variant_id, lasyncro_unit_id: null,
        quantity_confirmed: 1, status: 'confirmed', scanned_by: p.A.userId, scanned_at: now,
      });
    });
    const before = await evidence(p);
    const peer = await start(p, p.B.userId, p.orders[0]); // refused, rolls back its own transaction
    const afterRefusal = await sessions(p);
    const committed = await run(p.shopId, (trx) => convertLegacyPackBatch(trx, { shopId: p.shopId, batchId: p.batchId }));
    const converted = await sessions(p);
    const again = await run(p.shopId, (trx) => convertLegacyPackBatch(trx, { shopId: p.shopId, batchId: p.batchId }));
    const peerAfter = await start(p, p.B.userId, p.orders[1]);
    const owner = await start(p, p.A.userId, p.orders[0]);
    expect({
      peer: !peer.ok && { code: peer.code, eligible: peer.details?.takeover_eligible }, afterRefusal,
      committed: code(committed), again: code(again),
      converted: converted.map((s: any) => `${p.orders.indexOf(s.lasyncro_order_id)}:${s.generation}:${s.operator_id}:${s.status}:${s.origin}`),
      peerAfter: code(peerAfter), owner: owner.ok && { resumed: owner.value.resumed, origin: owner.value.session.origin },
      conversionAudits: await Promise.all(p.orders.map(async (o) => (await audits(p, 'pack_session_legacy_conversion', o)).length)),
      evidence: await evidence(p), ows: await ows(p),
    }).toEqual({
      peer: { code: 'PACK_SESSION_HELD_BY_OTHER', eligible: false }, afterRefusal: [],
      committed: 'OK', again: 'OK',
      converted: p.orders.map((_, i) => i).sort((x, y) => (p.orders[x] < p.orders[y] ? -1 : 1))
        .map((i) => `${i}:1:${p.A.userId}:active:legacy_conversion`),
      peerAfter: 'PACK_SESSION_HELD_BY_OTHER', owner: { resumed: true, origin: 'legacy_conversion' },
      conversionAudits: [1, 1, 1], evidence: before, ows: { 0: 'packing', 1: 'packing', 2: 'packing' },
    });
  });

  it('V12 — ownership-only operations never write Pack evidence, inventory, lineage or B1 usage; terminal orders never start', async () => {
    const p = await batch(3);
    const before = await evidence(p);
    const a = await start(p, p.A.userId);
    await authorize(p, p.admin.userId, p.C.userId, sid(a));
    await ageSession(p, p.threshold + 1);
    const t = await takeover(p, p.B.userId, sid(a));
    await ack(p, p.B.userId, sid(t));
    await release(p, p.B.userId, sid(t));
    await start(p, p.C.userId);
    const afterOwnership = await evidence(p);
    // Closure in the caller's transaction, exactly as closeOrderPackIfComplete will use it (IMPL-C).
    const p2 = await batch(2);
    const s2 = await start(p2, p2.A.userId);
    const rolledBack = await run(p2.shopId, async (trx) => {
      await lockBatch(trx, p2);
      await assertPackSessionWrite(trx, { shopId: p2.shopId, batchId: p2.batchId, orderId: p2.orders[0], userId: p2.A.userId, sessionId: sid(s2) });
      await trx('order_warehouse_status').where({ lasyncro_order_id: p2.orders[0], status: 'packing' }).update({ status: 'packed', packed_at: new Date() });
      await closePackOrderSession(trx, { shopId: p2.shopId, batchId: p2.batchId, orderId: p2.orders[0] });
      throw Object.assign(new Error('SIMULATED_METERING_REFUSAL'), { code: 'SIMULATED_METERING_REFUSAL' });
    });
    const afterRollback = { rows: await view(p2), ows: (await ows(p2))[0] };
    const committed = await run(p2.shopId, async (trx) => {
      await lockBatch(trx, p2);
      await trx('order_warehouse_status').where({ lasyncro_order_id: p2.orders[0], status: 'packing' }).update({ status: 'packed', packed_at: new Date() });
      return closePackOrderSession(trx, { shopId: p2.shopId, batchId: p2.batchId, orderId: p2.orders[0] });
    });
    const noActive = await run(p2.shopId, (trx) => closePackOrderSession(trx, { shopId: p2.shopId, batchId: p2.batchId, orderId: p2.orders[1] }));
    const packedStart = await start(p2, p2.B.userId, p2.orders[0]);
    await ensureProblemBin(p2.shopId);
    await cancelCanonically(p2.shopId, p2.orders[1]);
    const cancelledStart = await start(p2, p2.B.userId, p2.orders[1]);
    expect({
      afterOwnership, rolledBack: code(rolledBack), afterRollback,
      committed: committed.ok && typeof committed.value, noActive: noActive.ok && noActive.value,
      p2rows: await view(p2), closeAudit: (await audits(p2, 'pack_session_close', p2.orders[0])).length,
      packedStart: !packedStart.ok && { code: packedStart.code, message: PACK_ORDER_ALREADY_PACKED_MESSAGE },
      cancelledStart: code(cancelledStart), heldMessage: PACK_SESSION_HELD_MESSAGE,
    }).toEqual({
      afterOwnership: before, rolledBack: 'SIMULATED_METERING_REFUSAL',
      afterRollback: { rows: [`1:${p2.A.userId}:active:start`], ows: 'packing' },
      committed: 'string', noActive: null,
      p2rows: [`1:${p2.A.userId}:closed:start`], closeAudit: 1,
      packedStart: { code: 'PACK_ORDER_ALREADY_PACKED', message: 'Order already packed.' },
      cancelledStart: 'PACK_ORDER_NOT_IN_BATCH', heldMessage: 'Another operator is currently packing this order.',
    });
  });

  it('V13 — parent deletion under 0235 (FK CASCADE + DELETE guard): membership detach is allowed; deleting an order or batch with sessions is refused', async () => {
    const p = await batch(2);
    const a = await start(p, p.A.userId, p.orders[0]);
    const sessionCount = async () => (await sessions(p)).length;
    // Classifies the refusal from the FULL database message (knex prefixes the SQL; the cause follows " - ").
    const raw: Record<string, string> = {};
    const attempt = async (label: string, projection: boolean, fn: (trx: any) => Promise<unknown>) => {
      try {
        await withTenant(p.shopId, async (trx) => { if (projection) await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`); await fn(trx); });
        return 'DELETED';
      } catch (e: any) {
        const cause = String(e.message).split(' - ').slice(1).join(' - ') || String(e.message);
        raw[label] = `${e.code}: ${cause}`;
        if (cause.includes('pack_order_sessions rows cannot be deleted')) return `${e.code}:session_guard`;
        if (cause.startsWith('[PROJECTION')) return `${e.code}:projection_writer_guard`;
        if (cause.startsWith('permission denied')) return `${e.code}:permission_denied`;
        return `${e.code}:other`;
      }
    };
    const orderDeleteAsApp = await attempt('orderDeleteAsApp', false, (trx) => trx('orders').where({ shop_id: p.shopId, lasyncro_order_id: p.orders[0] }).delete());
    const orderDeleteAsProjection = await attempt('orderDeleteAsProjection', true, (trx) => trx('orders').where({ shop_id: p.shopId, lasyncro_order_id: p.orders[0] }).delete());
    const batchDeleteAsProjection = await attempt('batchDeleteAsProjection', true, (trx) => trx('pick_batches').where({ shop_id: p.shopId, pick_batch_id: p.batchId }).delete());
    const sessionDelete = await attempt('sessionDelete', true, (trx) => trx('pack_order_sessions').where({ shop_id: p.shopId }).delete());
    const membershipDetach = await attempt('membershipDetach', false, (trx) => trx('pick_batch_orders').where({ shop_id: p.shopId, lasyncro_order_id: p.orders[0] }).delete());
    const fenceAfterDetach = await fence(p, p.A.userId, sid(a));
    console.log('V13_RAW_REFUSALS', JSON.stringify(raw));
    expect({
      orderDeleteAsApp, orderDeleteAsProjection, batchDeleteRefused: batchDeleteAsProjection !== 'DELETED', sessionDelete,
      membershipDetach, fenceAfterDetach: code(fenceAfterDetach), sessions: await sessionCount(),
    }).toEqual({
      orderDeleteAsApp: 'P0001:projection_writer_guard', orderDeleteAsProjection: 'P0001:session_guard', batchDeleteRefused: true,
      sessionDelete: '42501:permission_denied', membershipDetach: 'DELETED', fenceAfterDetach: 'PACK_ORDER_NOT_IN_BATCH', sessions: 1,
    });
  });

  it('V14 — cancellation overlapping a takeover on the same order: no deadlock, both effects consistent (real overlap)', async () => {
    const p = await batch(2);
    const a = await start(p, p.A.userId);
    await ageSession(p, p.threshold + 1);
    await ensureProblemBin(p.shopId);
    const before = await evidence(p);
    const { overlap, results } = await overlapped<any>(p, 2, () => [
      cancelCanonically(p.shopId, p.orders[0]).then(() => 'CANCELLED', (e: any) => `ERR:${e?.code}:${e?.message}`),
      takeover(p, p.B.userId, sid(a)),
    ]);
    const [cancel, t] = results as [string, Outcome<any>];
    expect({
      overlap, cancel, takeover: ['OK', 'PACK_ORDER_NOT_IN_BATCH', 'PACK_ORDER_NOT_STARTABLE'].includes(code(t)),
      packScans: (await evidence(p)).packScans, order: (await ows(p))[0],
    }).toEqual({ overlap: 'established', cancel: 'CANCELLED', takeover: true, packScans: before.packScans, order: 'cancelled' });
  });

  it('V15 — Pick completion overlapping an order start: no deadlock and Pack never opens before Pick completes (real overlap)', async () => {
    const p = await batch(2, { pickComplete: false });
    const { overlap, results } = await overlapped<any>(p, 2, () => [
      request(app).post(`/api/v1/wms/batch/${p.batchId}/pick-complete`).set(bearer(p.picker.token)).send({ pick_claim_generation: p.pickGen })
        .then((r) => `HTTP_${r.status}`),
      start(p, p.A.userId),
    ]);
    const [pick, s] = results as [string, Outcome<any>];
    const again = await start(p, p.A.userId);
    expect({
      overlap, pick, startDuringPick: ['OK', 'PACK_ORDER_NOT_STARTABLE'].includes(code(s)),
      again: again.ok && again.value.session.generation, rows: await view(p), ows: await ows(p),
    }).toEqual({
      overlap: 'established', pick: 'HTTP_200', startDuringPick: true, again: 1,
      rows: [`1:${p.A.userId}:active:start`], ows: { 0: 'packing', 1: 'picked' },
    });
  });

  it('V16 — closure racing a takeover has exactly one outcome (real overlap)', async () => {
    const p = await batch(1);
    const a = await start(p, p.A.userId);
    await ageSession(p, p.threshold + 1);
    const closure = () => run(p.shopId, async (trx) => {
      await lockBatch(trx, p);
      await assertPackSessionWrite(trx, { shopId: p.shopId, batchId: p.batchId, orderId: p.orders[0], userId: p.A.userId, sessionId: sid(a) });
      await trx('order_warehouse_status').where({ lasyncro_order_id: p.orders[0], status: 'packing' }).update({ status: 'packed', packed_at: new Date() });
      return closePackOrderSession(trx, { shopId: p.shopId, batchId: p.batchId, orderId: p.orders[0] });
    });
    const { overlap, results } = await overlapped<any>(p, 2, () => [closure(), takeover(p, p.B.userId, sid(a))]);
    const [c, t] = (results as Outcome<any>[]).map(code);
    const outcome = { closure: c, takeover: t, order: (await ows(p))[0], rows: await view(p) };
    const closureWon = { closure: 'OK', takeover: 'PACK_ORDER_ALREADY_PACKED', order: 'packed', rows: [`1:${p.A.userId}:closed:start`] };
    const takeoverWon = {
      closure: 'PACK_SESSION_SUPERSEDED', takeover: 'OK', order: 'packing',
      rows: [`1:${p.A.userId}:superseded:start`, `2:${p.B.userId}:active:takeover:custody`],
    };
    expect({ overlap, exactlyOne: [closureWon, takeoverWon].some((w) => JSON.stringify(w) === JSON.stringify(outcome)), outcome })
      .toEqual({ overlap: 'established', exactlyOne: true, outcome: expect.anything() });
  });

  it('V17 (C4) — session operations never print, mark printed, dispatch or duplicate the invoice; the explicit invoice action records printing, never proof of a print', async () => {
    const p = await batch(2);
    const jobs = async (orderId: string) => (await withTenant(p.shopId, (trx) => trx('barcode_print_jobs')
      .where({ shop_id: p.shopId, lasyncro_order_id: orderId, label_type: 'invoice' }).select('status', 'printed_at')))
      .map((j: any) => `${j.status}:${j.printed_at === null ? 'not_printed' : 'printed_at'}`);
    mockDispatchNotification.mockClear();
    const a = await start(p, p.A.userId);
    const afterStart = { order0: await jobs(p.orders[0]), sibling: await jobs(p.orders[1]) };
    await start(p, p.A.userId); // multi-tab resume
    await release(p, p.A.userId, sid(a));
    const b = await start(p, p.B.userId); // restart by another operator
    await ack(p, p.B.userId, sid(b));
    await ageSession(p, p.threshold + 1);
    const c = await takeover(p, p.C.userId, sid(b)); // returns a notification INTENT only
    await ack(p, p.C.userId, sid(c));
    const afterOwnershipChanges = { order0: await jobs(p.orders[0]), sibling: await jobs(p.orders[1]), dispatches: mockDispatchNotification.mock.calls.length };
    // The explicit invoice action (the UI calls it after the first valid scan) moves the job to `printing`.
    // F-03B: a generated PDF does not prove that a printer delivered it.
    await withTenant(p.shopId, async (trx) => {
      if (await trx('shopify_app_installations').where({ shop_id: p.shopId }).first('id')) return;
      const integration = await trx('integrations').where({ shop_id: p.shopId, platform: 'shopify' }).first('platform_shop_name');
      await trx('shopify_app_installations').insert({ shop_id: p.shopId, shop_domain: integration.platform_shop_name, scopes: 'read_orders' });
    });
    const invoice = await request(app).get(`/api/v1/wms/orders/${p.orders[0]}/invoice`).set(bearer(p.C.token));
    expect({
      afterStart, afterOwnershipChanges, intents: c.ok && c.value.notifications.length,
      invoiceStatus: invoice.status, afterInvoice: await jobs(p.orders[0]),
    }).toEqual({
      afterStart: { order0: ['pending:not_printed'], sibling: [] },
      afterOwnershipChanges: { order0: ['pending:not_printed'], sibling: [], dispatches: 0 },
      intents: 1, invoiceStatus: 200, afterInvoice: ['printing:not_printed'],
    });
  });
});


// Permanent version of the original inverted V14P oracle (original RED fragment
// preserved in SF-PACK-B2-1-P1-DL-CONTRACT-RED-001/attempt-01).
// The interleaving stays order-holder → takeover waiter → holder requests batch;
// r8 changes the expected wait from an implicit FK insert to the explicit anchor.
describe('PACK-LOCK-ORDER-1 V14P', () => {
  it('V14P — takeover waits on orders before batch; the inverted holder can continue without a cycle', async () => {
    const p = await batch(2);
    const a = await start(p, p.A.userId);
    await ageSession(p, p.threshold + 1);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let locked!: (pid: number) => void;
    const isLocked = new Promise<number>((resolve) => { locked = resolve; });
    const holder = withTenant(p.shopId, async (trx: any) => {
      const pid = Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      await trx('orders').where({ shop_id: p.shopId, lasyncro_order_id: p.orders[0] })
        .forUpdate().first('lasyncro_order_id');
      locked(pid);
      await gate;
      await lockBatch(trx, p);
    }).then(() => 'OK', (e: any) => `ERR:${e?.code}`);
    const holderPid = await isLocked;
    let settled = false;
    const pending = takeover(p, p.B.userId, sid(a)).finally(() => { settled = true; });
    let waiter: any = null;
    let batchWhileWaiting = 'OVERLAP_NOT_ESTABLISHED';
    try {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline && !settled && !waiter) {
        const rows = await systemQuery(db.raw(`SELECT pid, query FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
          AND ? = ANY(pg_blocking_pids(pid))`, [holderPid]));
        waiter = rows.rows[0];
        if (!waiter) await new Promise((resolve) => setImmediate(resolve));
      }
      if (waiter) batchWhileWaiting = await withTenant(p.shopId, (trx: any) => trx.raw(
        'SELECT 1 FROM pick_batches WHERE shop_id = ? AND pick_batch_id = ? FOR UPDATE NOWAIT',
        [p.shopId, p.batchId])).then(() => 'ACQUIRED', (e: any) => `ERR:${e?.code}`);
    } finally { release(); }
    const [holderOutcome, t] = await Promise.all([holder, pending]);
    const observed = { orderWait: !!waiter && /from "orders".*for update/i.test(waiter.query),
      batchWhileWaiting, holder: holderOutcome, takeover: code(t), rows: await view(p) };
    console.info('[V14P_OBSERVED]', JSON.stringify(observed));
    expect(observed).toEqual({ orderWait: true, batchWhileWaiting: 'ACQUIRED', holder: 'OK', takeover: 'OK',
      rows: [`1:${p.A.userId}:superseded:start`, `2:${p.B.userId}:active:takeover:custody`] });
  });
});


it('PLO5 — a member added while conversion waits has no anchor: refuse and roll back without a late order lock', async () => {
  const p = await batch(2);
  const added = await seedOrder(p.shopId, p.fx.variants[0], 1);
  await withTenant(p.shopId, (trx) => trx('pick_batches')
    .where({ shop_id: p.shopId, pick_batch_id: p.batchId }).update({ status: 'packing', packed_by: p.A.userId }));
  const before = await evidence(p);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let locked!: (pid: number) => void;
  const isLocked = new Promise<number>((resolve) => { locked = resolve; });
  const holder = withTenant(p.shopId, async (trx: any) => {
    const pid = Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    await trx('orders').where({ shop_id: p.shopId, lasyncro_order_id: [...p.orders].sort()[0] })
      .forUpdate().first('lasyncro_order_id');
    locked(pid);
    await gate;
  });
  const pid = await isLocked;
  let settled = false;
  const pending = run(p.shopId, (trx) => convertLegacyPackBatch(trx, { shopId: p.shopId, batchId: p.batchId }))
    .finally(() => { settled = true; });
  let waited = false;
  try {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !settled && !waited) {
      const rows = await systemQuery(db.raw(`SELECT pid FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND ? = ANY(pg_blocking_pids(pid))`, [pid]));
      waited = rows.rows.length > 0;
      if (!waited) await new Promise((resolve) => setImmediate(resolve));
    }
    // Unsupported membership change is synthetic input; the lock waiting and
    // real conversion/rollback under test remain actual PostgreSQL transactions.
    await withTenant(p.shopId, async (trx: any) => {
      await lockBatch(trx, p);
      await trx('pick_batch_orders').insert({ shop_id: p.shopId, pick_batch_id: p.batchId, lasyncro_order_id: added });
    });
  } finally { release(); await holder; }
  const result = await pending;
  const observed = { waited, result: code(result), sessions: await sessions(p), evidence: await evidence(p) };
  console.info('[PLO5_OBSERVED]', JSON.stringify(observed));
  expect(observed).toEqual({ waited: true, result: 'PACK_RETRYABLE_CONFLICT', sessions: [], evidence: before });
});


it('PLO10P — final Pack scan wins while real cancellation waits: evidence and meter commit once, then cancellation preserves them', async () => {
  const p = await batch(2);
  const a = await start(p, p.A.userId);
  await ensureProblemBin(p.shopId);
  const barcode = await withTenant(p.shopId, (trx) => trx('variants')
    .where({ shop_id: p.shopId, lasyncro_variant_id: p.fx.variants[0].lasyncro_variant_id }).first('barcode'));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let locked!: (pid: number) => void;
  const isLocked = new Promise<number>((resolve) => { locked = resolve; });
  const scan = withTenant(p.shopId, async (trx: any) => {
    const pid = Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    if (!(await anchorPackOrders(trx, p.shopId, [p.orders[0]]))) throw new Error('ANCHOR_MISSING');
    locked(pid);
    await gate;
    return confirmPackScan(trx, { shopId: p.shopId, pickBatchId: p.batchId, lasyncroOrderId: p.orders[0],
      scannedBy: p.A.userId, quantityConfirmed: 1, packSessionId: sid(a),
      generic: { method: 'product_barcode', scannedValue: barcode.barcode, actorRoles: ['staff'] } });
  });
  const pid = await isLocked;
  let settled = false;
  const cancel = cancelCanonically(p.shopId, p.orders[0]).then(() => 'CANCELLED', (e: any) => `ERR:${e?.code}`)
    .finally(() => { settled = true; });
  let waited = false;
  try {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !settled && !waited) {
      const rows = await systemQuery(db.raw(`SELECT pid FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND ? = ANY(pg_blocking_pids(pid))`, [pid]));
      waited = rows.rows.length > 0;
      if (!waited) await new Promise((resolve) => setImmediate(resolve));
    }
  } finally { release(); }
  const [packed, cancelled] = await Promise.all([scan, cancel]);
  const after = await evidence(p);
  const observed = { waited, cancelled, packed: packed.order_packed, scans: after.packScans.length,
    usage: Number(after.usage.find((row: any) => Number(row.id) === p.periodId)?.shipped_orders),
    session: await view(p), fulfillment: after.fulfillment.find((row: any) => row.lasyncro_order_id === p.orders[0])?.status };
  console.info('[PLO10P_OBSERVED]', JSON.stringify(observed));
  expect(observed).toEqual({ waited: true, cancelled: 'CANCELLED', packed: true, scans: 1, usage: 11,
    session: [`1:${p.A.userId}:closed:start`], fulfillment: 'cancelled' });
});


it('PLO10S — new session start waits before batch while real cancellation wins; no session, invoice, Pack evidence or meter', async () => {
  const p = await batch(2);
  await ensureProblemBin(p.shopId);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let locked!: (pid: number) => void;
  const isLocked = new Promise<number>((resolve) => { locked = resolve; });
  const holder = withTenant(p.shopId, async (trx: any) => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    const pid = Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    await trx('orders').where({ shop_id: p.shopId, lasyncro_order_id: p.orders[0] }).forUpdate().first('lasyncro_order_id');
    locked(pid);
    await gate;
    await trx('order_fulfillment_status').where({ lasyncro_order_id: p.orders[0] })
      .update({ status: 'cancelled', status_updated_at: new Date() });
    await unwindCancelledOrder(trx, p.shopId, p.orders[0]);
  }).then(() => 'CANCELLED', (e: any) => `ERR:${e?.code}`);
  const pid = await isLocked;
  let settled = false;
  const pending = start(p, p.A.userId).finally(() => { settled = true; });
  let waiter: any = null;
  let batchWhileWaiting = 'OVERLAP_NOT_ESTABLISHED';
  try {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !settled && !waiter) {
      const rows = await systemQuery(db.raw(`SELECT query FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND ? = ANY(pg_blocking_pids(pid))`, [pid]));
      waiter = rows.rows[0];
      if (!waiter) await new Promise((resolve) => setImmediate(resolve));
    }
    if (waiter) batchWhileWaiting = await withTenant(p.shopId, (trx: any) => trx.raw(
      'SELECT 1 FROM pick_batches WHERE shop_id = ? AND pick_batch_id = ? FOR UPDATE NOWAIT',
      [p.shopId, p.batchId])).then(() => 'ACQUIRED', (e: any) => `ERR:${e?.code}`);
  } finally { release(); }
  const [cancelled, started] = await Promise.all([holder, pending]);
  const after = await evidence(p);
  const invoiceJobs = await withTenant(p.shopId, (trx) => trx('barcode_print_jobs')
    .where({ shop_id: p.shopId, lasyncro_order_id: p.orders[0], label_type: 'invoice' }).select('print_job_id'));
  const observed = { orderWait: !!waiter && /from "orders".*for update/i.test(waiter.query), batchWhileWaiting,
    cancelled, start: code(started), sessions: await sessions(p), invoiceJobs: invoiceJobs.length,
    scans: after.packScans.length, usage: Number(after.usage.find((row: any) => Number(row.id) === p.periodId)?.shipped_orders),
    order: (await ows(p))[0] };
  console.info('[PLO10S_OBSERVED]', JSON.stringify(observed));
  expect(observed).toEqual({ orderWait: true, batchWhileWaiting: 'ACQUIRED', cancelled: 'CANCELLED',
    start: 'PACK_ORDER_NOT_IN_BATCH', sessions: [], invoiceJobs: 0, scans: 0, usage: 10, order: 'cancelled' });
});

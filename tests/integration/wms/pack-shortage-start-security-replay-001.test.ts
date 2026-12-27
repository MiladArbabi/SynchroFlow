/**
 * SF-PACK-S4-SECURITY-REPLAY-001 — the Problem Center shortage-recovery entry point
 * POST /api/v1/wms/problem-center/:taskId/start-shortage-recovery
 * (httpStartPackShortageRecovery → startPackShortageRecovery) under real PostgreSQL
 * (disposable synchroflow_test_* only). Verification only: no production code changes.
 *
 * Concurrency ordering is established by lock observation (pg_blocking_pids), never sleeps.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant, systemQuery } from '@lasyncro/backend-core/db.js';
import { app, claim, complete, fixture, seedOrder, shortPick, createMember, type Fx } from './pick-assign-sf-01.fixture';
import { appendPackExceptionSource, startPackShortageRecovery } from 'api-src/services/wms/packExceptionCycle.service';
import { changeProblemCenterAccess } from 'api-src/services/permissions/problemCenterAccess.service';

jest.setTimeout(300_000);
const saved = process.env.PACK_EXCEPTION_CYCLES_ENABLED;
beforeAll(() => { process.env.PACK_EXCEPTION_CYCLES_ENABLED = 'true'; });
afterAll(async () => {
  if (saved === undefined) delete process.env.PACK_EXCEPTION_CYCLES_ENABLED;
  else process.env.PACK_EXCEPTION_CYCLES_ENABLED = saved;
  // eslint-disable-next-line no-console
  console.log(`SHORTAGE_START_EVIDENCE ${JSON.stringify(evidence)}`);
  await db.destroy();
});

const evidence: Record<string, unknown> = {};
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const uuid = () => crypto.randomUUID();
const BOUND_MS = 8_000;

// ── deterministic synchronization (pattern of pack-cycle-authority-guard.concurrency) ──
type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
const deferred = <T = void>(): Deferred<T> => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
function controlled<T>(shopId: number, body: (trx: any, pid: number, step: (k: string) => Promise<void>) => Promise<T>) {
  const reached = new Map<string, Deferred<unknown>>(); const release = new Map<string, Deferred<void>>();
  const r = (k: string) => reached.get(k) ?? (reached.set(k, deferred<unknown>()), reached.get(k)!);
  const g = (k: string) => release.get(k) ?? (release.set(k, deferred()), release.get(k)!);
  let pidV = 0;
  const done = db.transaction(async (trx: any) => {
    await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
    await trx.raw(`SET LOCAL lock_timeout = '10s'`);
    await trx.raw(`SET LOCAL statement_timeout = '20s'`);
    pidV = Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    return body(trx, pidV, async (k) => { r(k).resolve(undefined); await g(k).promise; });
  }).then((v: T) => ({ ok: true as const, v }), (e: any) => ({ ok: false as const, e }));
  return { at: (k: string) => r(k).promise, go: (k: string) => g(k).resolve(), done, pid: () => pidV };
}
async function blockedBy(blocker: number, pattern: RegExp) {
  const deadline = Date.now() + BOUND_MS;
  for (;;) {
    const res: any = await systemQuery(db.raw(`SELECT pid, query FROM pg_stat_activity WHERE ? = ANY(pg_blocking_pids(pid))`, [blocker]));
    const hit = res.rows.find((x: any) => pattern.test(x.query));
    if (hit) return hit;
    if (Date.now() > deadline) throw new Error(`NOT_BLOCKED_BY_${blocker}: ${JSON.stringify(res.rows)}`);
    await new Promise((s) => setImmediate(s));
  }
}
async function bounded<T>(p: Promise<T>, label: string): Promise<{ value: T; ms: number }> {
  const t0 = Date.now(); let timer: NodeJS.Timeout | undefined;
  const value = await Promise.race([p, new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`UNBOUNDED_${label}`)), BOUND_MS); })])
    .finally(() => clearTimeout(timer));
  return { value, ms: Date.now() - t0 };
}
const TASK_FOR_UPDATE = /from "problem_center_tasks".*for update/is;

// ── fixture: a real short pick (task + exception), Pack session held by operator A ──
async function stockBin(fx: Fx, variantId: string, qty: number) {
  const shopId = fx.shop.shopId; const root = `WH-${shopId}-ROOT`; const bin = `CERT-${crypto.randomBytes(3).toString('hex')}`;
  await withTenant(shopId, async (trx) => {
    const r = await trx('warehouse_locations').where({ shop_id: shopId, location_code: root }).first('warehouse_id');
    await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: r.warehouse_id, location_code: bin, type: 'bin', zone_type: 'pick', active: true, parent_location_code: root });
    expect(await trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: root }).where('available_quantity', '>=', qty)
      .update({ on_hand_quantity: trx.raw('on_hand_quantity - ?', [qty]), available_quantity: trx.raw('available_quantity - ?', [qty]) })).toBe(1);
    await trx('inventory_truth').insert({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: bin, on_hand_quantity: qty,
      reserved_quantity: 0, committed_quantity: 0, available_quantity: qty, last_evaluated_at: new Date() });
  });
  return bin;
}
async function shortPickedOrder(existing?: Fx, openSession = true) {
  const fx = existing ?? await fixture();
  const v = fx.variants[0]; const shopId = fx.shop.shopId;
  const bin = await stockBin(fx, v.lasyncro_variant_id, 3);
  await withTenant(shopId, (trx) => trx('shop_wms_settings').where({ shop_id: shopId }).update({ problem_bin_location: `WH-${shopId}-PROBLEM` }));
  const orderId = await seedOrder(shopId, v, 3);
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken)).send({ priority_order_ids: [orderId], exclusive: true });
  expect(rel.status).toBe(201);
  const batchId = rel.body.pick_batch_id as string;
  const [alloc] = await withTenant(shopId, (trx) => trx('pick_reservation_allocations').where({ shop_id: shopId, pick_batch_id: batchId }).select('*'));
  const gen = (await claim(fx.A.token, batchId)).body.pick_claim_generation;
  // #1359: units found on a short pick need a real product scan.
  const { barcode } = await withTenant(shopId, (trx) => trx('variants')
    .where({ shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id }).first('barcode'));
  expect(barcode).toBeTruthy();
  expect((await shortPick(fx.A.token, batchId, alloc, gen, barcode)).status).toBe(201);
  expect((await complete(fx.A.token, batchId, gen)).status).toBe(200);
  const lineId = alloc.lasyncro_line_item_id as string;
  const source = await withTenant(shopId, (trx) => trx('pick_exceptions').where({ shop_id: shopId, pick_batch_id: batchId, lasyncro_line_item_id: lineId }).first('pick_exception_id'));
  const task = await withTenant(shopId, (trx) => trx('problem_center_tasks').where({ shop_id: shopId, source_pick_exception_id: source.pick_exception_id }).first('problem_task_id', 'source', 'exception_type', 'status'));
  expect(task).toMatchObject({ source: 'pick', exception_type: 'short_pick' });
  let packSessionId: string | null = null;
  if (openSession) {
    const open = await request(app).post(`/api/v1/wms/batch/${batchId}/pack/orders/${orderId}/open`).set(bearer(fx.A.token)).send({});
    expect(open.status).toBe(200);
    packSessionId = open.body.pack_session.id as string;
  }
  return { fx, shopId, v, bin, orderId, batchId, lineId, sourceId: source.pick_exception_id as string, taskId: task.problem_task_id as string, packSessionId };
}
type O = Awaited<ReturnType<typeof shortPickedOrder>>;

const start = (token: string, taskId: string, deviceEventId: unknown = uuid()) =>
  request(app).post(`/api/v1/wms/problem-center/${taskId}/start-shortage-recovery`).set(bearer(token)).send({ device_event_id: deviceEventId });
const genericHttp = (o: O, action = 'find_replacement') =>
  request(app).post(`/api/v1/wms/problem-center/${o.taskId}/resolve`).set(bearer(o.fx.shop.ownerToken)).send({ resolution_action: action });
const grant = (o: O, userId: number) => withTenant(o.shopId, (trx) => changeProblemCenterAccess(trx, o.shopId, o.fx.shop.ownerId, userId, true));

/** Everything initiation could touch: decisions, epoch, task, audit, inventory, reservations, custody, sessions. */
async function snapshot(o: O) {
  return withTenant(o.shopId, async (trx) => ({
    decisions: await trx('pack_decision_requests').where({ shop_id: o.shopId }).orderBy('id')
      .select('id', 'status', 'exception_cycle_id', 'source_exception_ids', 'request_event_id', 'lasyncro_order_id', 'raised_by'),
    ows: await trx('order_warehouse_status').where({ lasyncro_order_id: o.orderId }).first('status', 'pack_verification_epoch'),
    tasks: await trx('problem_center_tasks').where({ shop_id: o.shopId }).orderBy('problem_task_id')
      .select('problem_task_id', 'status', 'resolution_action', 'resolved_at', 'assigned_operator_id', 'claimed_by'),
    exceptions: await trx('pick_exceptions').where({ shop_id: o.shopId }).orderBy('pick_exception_id').select('pick_exception_id', 'resolved'),
    audit: await trx('operator_audit_log').where({ shop_id: o.shopId, action_type: 'pack_exception_creation' }).count({ n: '*' }).first(),
    truth: await trx('inventory_truth').where({ shop_id: o.shopId }).orderBy(['lasyncro_variant_id', 'location_code'])
      .select('lasyncro_variant_id', 'location_code', 'on_hand_quantity', 'reserved_quantity', 'available_quantity', 'committed_quantity'),
    movements: await trx('inventory_movements').where({ shop_id: o.shopId }).count({ n: '*' }).first(),
    allocations: await trx('pick_reservation_allocations').where({ shop_id: o.shopId }).orderBy('allocation_id').select('allocation_id', 'quantity', 'location_code'),
    units: await trx('inventory_units').where({ shop_id: o.shopId }).orderBy('lasyncro_unit_id').select('lasyncro_unit_id', 'status', 'current_location_code'),
    custody: await trx('problem_bin_custody_events').where({ shop_id: o.shopId }).count({ n: '*' }).first(),
    registrations: await trx('problem_bin_registration_members').where({ shop_id: o.shopId }).count({ n: '*' }).first(),
    regOps: await trx('problem_bin_registration_operations').where({ shop_id: o.shopId }).count({ n: '*' }).first(),
    sessions: await trx('pack_order_sessions').where({ shop_id: o.shopId }).orderBy('id').select('id', 'operator_id', 'status', 'generation', 'ended_at'),
    acquisitions: await trx('pack_replacement_acquisitions').where({ shop_id: o.shopId }).count({ n: '*' }).first(),
    resolutions: await trx('pack_order_resolution_events').where({ shop_id: o.shopId }).count({ n: '*' }).first(),
    fulfillmentWrites: await trx('shopify_fulfillment_writebacks').where({ shop_id: o.shopId }).count({ n: '*' }).first(),
  }));
}
/** Initiation may only add the pending decision, set the epoch and write its audit event. */
function expectOnlyCycleWrites(before: any, after: any) {
  for (const k of ['tasks', 'exceptions', 'truth', 'movements', 'allocations', 'units', 'custody', 'registrations', 'regOps',
    'sessions', 'acquisitions', 'resolutions', 'fulfillmentWrites'] as const) expect({ [k]: after[k] }).toEqual({ [k]: before[k] });
}
const cycleDecisions = (s: any, o: O) => s.decisions.filter((d: any) => d.lasyncro_order_id === o.orderId && d.exception_cycle_id);

// ── 1 + 8: authorized initiation; no inventory / reservation / custody effects ──
describe('1/8 — authorized initiation writes only the cycle', () => {
  it('management (owner) starts recovery: one pending cycle claiming the source; nothing else changes', async () => {
    const o = await shortPickedOrder();
    const before = await snapshot(o);
    const r = await start(o.fx.shop.ownerToken, o.taskId);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ replayed: false, order_id: o.orderId, batch_id: o.batchId, line_id: o.lineId, source_exception_ids: [o.sourceId] });
    const after = await snapshot(o);
    expectOnlyCycleWrites(before, after);
    const cyc = cycleDecisions(after, o);
    expect(cyc).toHaveLength(1);
    expect(cyc[0]).toMatchObject({ status: 'pending', exception_cycle_id: r.body.exception_cycle_id, source_exception_ids: [o.sourceId] });
    expect(after.ows.pack_verification_epoch).toBe(r.body.exception_cycle_id);
    expect(Number(after.audit.n) - Number(before.audit.n)).toBe(1);
    evidence.case1_owner = { status: r.status, decisions: cyc.length, movementsDelta: Number(after.movements.n) - Number(before.movements.n) };
  });

  it('operator WITH a Problem Center grant starts recovery', async () => {
    const o = await shortPickedOrder();
    await grant(o, o.fx.B.userId);
    const r = await start(o.fx.B.token, o.taskId);
    expect(r.status).toBe(200);
    expect(cycleDecisions(await snapshot(o), o)).toHaveLength(1);
    evidence.case1_granted_operator = r.status;
  });
});

// ── 2: unauthorized / cross-tenant ────────────────────────────────────────────
describe('2 — unauthorized and cross-tenant requests are refused, nothing written', () => {
  it('no token → 401; operator without grant → 403; revoked membership → refused; other tenant → refused', async () => {
    const o = await shortPickedOrder();
    const before = await snapshot(o);
    const noAuth = await request(app).post(`/api/v1/wms/problem-center/${o.taskId}/start-shortage-recovery`).send({ device_event_id: uuid() });
    expect(noAuth.status).toBe(401);
    const noGrant = await start(o.fx.B.token, o.taskId);
    // D01: authorization refusal is classified as 403 (was 500 PACK_SHORTAGE_RECOVERY_FAILED).
    expect({ s: noGrant.status, c: noGrant.body.code }).toEqual({ s: 403, c: 'PROBLEM_CENTER_ACCESS_FORBIDDEN' });
    expect(await snapshot(o)).toEqual(before); // zero mutations from the refused request
    evidence.case2_noGrant_actual = [noGrant.status, noGrant.body.code];
    // grant then revoke membership (C)
    await grant(o, o.fx.C.userId);
    await withTenant(o.shopId, (trx) => trx('shop_memberships').where({ shop_id: o.shopId, user_id: o.fx.C.userId }).update({ revoked_at: new Date() }));
    const revoked = await start(o.fx.C.token, o.taskId);
    expect(revoked.status).not.toBe(200);
    evidence.case2_revoked_actual = [revoked.status, revoked.body.code];
    // a different tenant's owner, and a different tenant's granted operator, against this task
    const other = await fixture();
    const crossOwner = await start(other.shop.ownerToken, o.taskId);
    expect(crossOwner.status).toBe(409);
    expect(crossOwner.body.code).toBe('PACK_SHORTAGE_SCOPE_INVALID');
    const after = await snapshot(o);
    expect(after).toEqual(before);
    // and the other tenant gained nothing either
    const otherDecisions = await withTenant(other.shop.shopId, (trx) => trx('pack_decision_requests').where({ shop_id: other.shop.shopId }).count({ n: '*' }).first());
    expect(Number(otherDecisions!.n)).toBe(0);
    evidence.case2 = { noAuth: noAuth.status, noGrant: noGrant.status, revoked: revoked.status, crossTenant: [crossOwner.status, crossOwner.body.code], nothingWritten: true };
  });
});

// ── 3: invalid scope / states ─────────────────────────────────────────────────
describe('3 — resolved tasks, invalid identities, cancelled orders and ineligible batches are refused', () => {
  it('malformed identities are rejected before any read', async () => {
    const o = await shortPickedOrder();
    const before = await snapshot(o);
    const results = {
      missingEvent: await request(app).post(`/api/v1/wms/problem-center/${o.taskId}/start-shortage-recovery`).set(bearer(o.fx.shop.ownerToken)).send({}),
      badEvent: await start(o.fx.shop.ownerToken, o.taskId, 'not-a-uuid'),
      badTask: await start(o.fx.shop.ownerToken, 'not-a-uuid'),
      unknownTask: await start(o.fx.shop.ownerToken, uuid()),
    };
    const summary = Object.fromEntries(Object.entries(results).map(([k, r]) => [k, [r.status, r.body.code]]));
    expect(summary).toEqual({
      missingEvent: [400, 'PACK_EXCEPTION_EVENT_REQUIRED'],
      badEvent: [400, 'PACK_EXCEPTION_EVENT_INVALID'],
      badTask: [400, 'PACK_EXCEPTION_EVENT_INVALID'],
      unknownTask: [409, 'PACK_SHORTAGE_SCOPE_INVALID'],
    });
    expect(await snapshot(o)).toEqual(before);
    evidence.case3_identities = summary;
  });

  it('a task whose source is not a Pick shortage (mismatched source identity) is refused', async () => {
    const o = await shortPickedOrder();
    // The schema already forbids a second task per Pick exception (problem_center_tasks_pick_exception_unique).
    // Instead, break the task ↔ source identity: the task now claims a different exception type / variant.
    const dup = await withTenant(o.shopId, async (trx) => {
      const t = await trx('problem_center_tasks').where({ shop_id: o.shopId, problem_task_id: o.taskId }).first('*');
      return trx('problem_center_tasks').insert({ ...t, problem_task_id: uuid() }).then(() => 'INSERTED', (e: any) => e.constraint);
    });
    expect(dup).toBe('problem_center_tasks_pick_exception_unique');
    await withTenant(o.shopId, (trx) => trx('problem_center_tasks').where({ shop_id: o.shopId, problem_task_id: o.taskId })
      .update({ exception_type: 'item_missing' }));
    const before = await snapshot(o);
    const r = await start(o.fx.shop.ownerToken, o.taskId);
    expect({ s: r.status, c: r.body.code }).toEqual({ s: 409, c: 'PACK_SHORTAGE_SCOPE_INVALID' });
    expect(await snapshot(o)).toEqual(before);
    const v2 = o.fx.variants[1].lasyncro_variant_id;
    await withTenant(o.shopId, (trx) => trx('problem_center_tasks').where({ shop_id: o.shopId, problem_task_id: o.taskId })
      .update({ exception_type: 'short_pick', lasyncro_variant_id: v2 }));
    const before2 = await snapshot(o);
    const r2 = await start(o.fx.shop.ownerToken, o.taskId);
    expect({ s: r2.status, c: r2.body.code }).toEqual({ s: 409, c: 'PACK_SHORTAGE_SCOPE_INVALID' });
    expect(await snapshot(o)).toEqual(before2);
    evidence.case3_mismatched_source = { type: [r.status, r.body.code], variant: [r2.status, r2.body.code], duplicateTaskInsert: dup };
  });

  it('resolved task is refused', async () => {
    const o = await shortPickedOrder();
    await withTenant(o.shopId, (trx) => trx('problem_center_tasks').where({ shop_id: o.shopId, problem_task_id: o.taskId })
      .update({ status: 'resolved', resolved_at: new Date(), resolution_action: 'write_off', resolved_by: o.fx.shop.ownerId }));
    const before = await snapshot(o);
    const r = await start(o.fx.shop.ownerToken, o.taskId);
    expect({ s: r.status, c: r.body.code }).toEqual({ s: 409, c: 'PACK_SHORTAGE_SCOPE_INVALID' });
    expect(await snapshot(o)).toEqual(before);
    evidence.case3_resolved = [r.status, r.body.code];
  });

  it('already-resolved source pick exception is refused', async () => {
    const o = await shortPickedOrder();
    await withTenant(o.shopId, (trx) => trx('pick_exceptions').where({ shop_id: o.shopId, pick_exception_id: o.sourceId }).update({ resolved: true, resolved_at: new Date() }));
    const before = await snapshot(o);
    const r = await start(o.fx.shop.ownerToken, o.taskId);
    expect(r.status).toBe(409);
    expect(['PACK_EXCEPTION_SOURCE_SCOPE_INVALID', 'PACK_SHORTAGE_SCOPE_INVALID']).toContain(r.body.code);
    expect(await snapshot(o)).toEqual(before);
    evidence.case3_source_resolved = [r.status, r.body.code];
  });

  it('cancelled order (fulfillment) is refused', async () => {
    const o = await shortPickedOrder();
    await withTenant(o.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_fulfillment_status').where({ lasyncro_order_id: o.orderId }).update({ status: 'cancelled', status_updated_at: new Date() });
    });
    const before = await snapshot(o);
    const r = await start(o.fx.shop.ownerToken, o.taskId);
    expect({ s: r.status, c: r.body.code }).toEqual({ s: 409, c: 'PACK_EXCEPTION_ORDER_NOT_ACTIVE' });
    expect(await snapshot(o)).toEqual(before);
    evidence.case3_cancelled = [r.status, r.body.code];
  });

  it('ineligible batch state is refused', async () => {
    const o = await shortPickedOrder(undefined, false);
    const status = await withTenant(o.shopId, async (trx) => {
      await trx('pick_batches').where({ shop_id: o.shopId, pick_batch_id: o.batchId }).update({ status: 'pack_complete' });
      return (await trx('pick_batches').where({ shop_id: o.shopId, pick_batch_id: o.batchId }).first('status')).status;
    });
    expect(status).toBe('pack_complete');
    const before = await snapshot(o);
    const r = await start(o.fx.shop.ownerToken, o.taskId);
    expect({ s: r.status, c: r.body.code }).toEqual({ s: 409, c: 'PACK_EXCEPTION_BATCH_NOT_ACTIVE' });
    expect(await snapshot(o)).toEqual(before);
    evidence.case3_batch = [r.status, r.body.code];
  });
});

// ── 4: Pack session ownership unchanged ───────────────────────────────────────
describe('4 — existing Pack session ownership enforcement is unchanged', () => {
  it('initiation leaves A\'s session intact; the legacy Pack report still requires the session owner', async () => {
    const o = await shortPickedOrder();
    const before = await snapshot(o);
    const r = await start(o.fx.shop.ownerToken, o.taskId);
    expect(r.status).toBe(200);
    expect((await snapshot(o)).sessions).toEqual(before.sessions); // same id, operator, generation, still active
    expect(before.sessions.some((s: any) => s.operator_id === o.fx.A.userId && s.status === 'active')).toBe(true);
    // Legacy Pack-side link (appendPackExceptionSource) by B without/with a foreign session: refused.
    const noSession = await withTenant(o.shopId, (trx) => appendPackExceptionSource(trx, { shopId: o.shopId, actorId: o.fx.B.userId,
      batchId: o.batchId, orderId: o.orderId, lineId: o.lineId, sourceExceptionId: o.sourceId, deviceEventId: uuid(), packSessionId: undefined }))
      .then(() => 'ACCEPTED', (e: any) => e.code);
    const foreign = await withTenant(o.shopId, (trx) => appendPackExceptionSource(trx, { shopId: o.shopId, actorId: o.fx.B.userId,
      batchId: o.batchId, orderId: o.orderId, lineId: o.lineId, sourceExceptionId: o.sourceId, deviceEventId: uuid(), packSessionId: o.packSessionId }))
      .then(() => 'ACCEPTED', (e: any) => e.code);
    expect(noSession).toBe('PACK_SESSION_REQUIRED');
    expect(foreign).not.toBe('ACCEPTED');
    evidence.case4 = { start: r.status, legacyNoSession: noSession, legacyForeignSession: foreign };
  });
});

// ── 5 + 6: replay, concurrency, conflicting identity ──────────────────────────
describe('5/6 — replay and concurrent initiation are exactly-once; conflicting event reuse is refused', () => {
  it('exact replay returns the frozen result; a new event on the same task replays the existing cycle', async () => {
    const o = await shortPickedOrder();
    const ev = uuid();
    const a = await start(o.fx.shop.ownerToken, o.taskId, ev);
    const b = await start(o.fx.shop.ownerToken, o.taskId, ev);
    const c = await start(o.fx.shop.ownerToken, o.taskId, uuid());
    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    expect(a.body.replayed).toBe(false);
    expect(b.body).toMatchObject({ replayed: true, request_id: a.body.request_id, exception_cycle_id: a.body.exception_cycle_id });
    expect(c.body).toMatchObject({ replayed: true, request_id: a.body.request_id, exception_cycle_id: a.body.exception_cycle_id });
    const s = await snapshot(o);
    expect(cycleDecisions(s, o)).toHaveLength(1);
    expect(Number(s.audit.n)).toBe(1);
    evidence.case5_sequential = { replayB: b.body.replayed, replayC: c.body.replayed, decisions: 1, audit: Number(s.audit.n) };
  });

  it('concurrent initiation (same event ×3, distinct events ×3) creates exactly one cycle, decision and audit event', async () => {
    const o = await shortPickedOrder();
    await grant(o, o.fx.B.userId);
    const before = await snapshot(o);
    const ev = uuid();
    const rs = await Promise.all([
      start(o.fx.shop.ownerToken, o.taskId, ev), start(o.fx.shop.ownerToken, o.taskId, ev), start(o.fx.shop.ownerToken, o.taskId, ev),
      start(o.fx.shop.ownerToken, o.taskId), start(o.fx.B.token, o.taskId), start(o.fx.B.token, o.taskId),
    ]);
    const outcomes = rs.map((r) => [r.status, r.body.code ?? (r.body.replayed ? 'replayed' : 'created')]);
    for (const r of rs) expect([200, 409]).toContain(r.status);
    for (const r of rs.filter((x) => x.status === 409)) expect(r.body.code).toBe('PACK_RETRYABLE_CONFLICT');
    expect(rs.filter((r) => r.status === 200 && r.body.replayed === false)).toHaveLength(1);
    const after = await snapshot(o);
    expectOnlyCycleWrites(before, after);
    expect(cycleDecisions(after, o)).toHaveLength(1);
    expect(Number(after.audit.n) - Number(before.audit.n)).toBe(1);
    expect(after.tasks).toEqual(before.tasks); // no extra incidents
    evidence.case5_concurrent = outcomes;
  });

  it('conflicting reuse of an event id (other actor / other task) is refused and writes nothing', async () => {
    const o = await shortPickedOrder();
    await grant(o, o.fx.B.userId);
    const o2 = await shortPickedOrder(o.fx);
    const ev = uuid();
    expect((await start(o.fx.shop.ownerToken, o.taskId, ev)).status).toBe(200);
    const before = await snapshot(o2);
    const otherActor = await start(o.fx.B.token, o.taskId, ev);
    const otherTask = await start(o.fx.shop.ownerToken, o2.taskId, ev);
    expect({ s: otherActor.status, c: otherActor.body.code }).toEqual({ s: 409, c: 'PACK_EXCEPTION_REPLAY_CONFLICT' });
    expect({ s: otherTask.status, c: otherTask.body.code }).toEqual({ s: 409, c: 'PACK_EXCEPTION_REPLAY_CONFLICT' });
    expect(await snapshot(o2)).toEqual(before);
    evidence.case6 = { otherActor: [otherActor.status, otherActor.body.code], otherTask: [otherTask.status, otherTask.body.code] };
  });
});

// ── 7: legacy commercial decision not overwritten ─────────────────────────────
describe('7 — an existing legacy commercial decision is never overwritten', () => {
  it('legacy (cycle-less) decision for the order → refused; the legacy row is unchanged', async () => {
    const o = await shortPickedOrder();
    const raised = await request(app).post('/api/v1/wms/pack/decision-request').set(bearer(o.fx.A.token)).send({
      pick_batch_id: o.batchId, lasyncro_order_id: o.orderId, lasyncro_line_item_id: o.lineId, exception_type: 'short_pick', question: 'ship_partial',
    });
    let legacyId: string;
    if ([200, 201].includes(raised.status)) legacyId = (raised.body.id ?? raised.body.request?.id ?? raised.body.request_id) as string;
    else {
      // Route refused in this state: seed the legacy row exactly as the legacy writer shapes it.
      const [row] = await withTenant(o.shopId, (trx) => trx('pack_decision_requests').insert({ shop_id: o.shopId, pick_batch_id: o.batchId,
        lasyncro_order_id: o.orderId, lasyncro_line_item_id: o.lineId, exception_type: 'short_pick', question: 'ship_partial',
        status: 'pending', raised_by: o.fx.A.userId }).returning('*'));
      legacyId = row.id;
    }
    evidence.case7_legacy_raise = raised.status;
    const legacyBefore = await withTenant(o.shopId, (trx) => trx('pack_decision_requests').where({ shop_id: o.shopId }).whereNull('exception_cycle_id').select('*'));
    expect(legacyBefore.length).toBeGreaterThanOrEqual(1);
    const before = await snapshot(o);
    const r = await start(o.fx.shop.ownerToken, o.taskId);
    expect({ s: r.status, c: r.body.code }).toEqual({ s: 409, c: 'PACK_SHORTAGE_LEGACY_DECISION_EXISTS' });
    const legacyAfter = await withTenant(o.shopId, (trx) => trx('pack_decision_requests').where({ shop_id: o.shopId }).whereNull('exception_cycle_id').select('*'));
    expect(legacyAfter).toEqual(legacyBefore);
    expect(await snapshot(o)).toEqual(before);
    evidence.case7 = { legacyId, start: [r.status, r.body.code] };
  });
});

// ── 9: concurrent generic Problem Center resolution ───────────────────────────
describe('9 — concurrent generic resolution cannot bypass cycle ownership', () => {
  /** Generic handler prefix: task FOR UPDATE (as httpResolveProblemTask). */
  const lockTask = (trx: any, o: O) => trx('problem_center_tasks').where({ problem_task_id: o.taskId, shop_id: o.shopId }).forUpdate().first('status');

  it('9a: generic holds the task → initiation fails fast (NOWAIT, retryable), writes nothing; retry succeeds after', async () => {
    const o = await shortPickedOrder();
    const before = await snapshot(o);
    const g = controlled(o.shopId, async (trx, _pid, step) => { await lockTask(trx, o); await step('held'); });
    await g.at('held');
    const { value: r, ms } = await bounded(start(o.fx.shop.ownerToken, o.taskId), 'start-vs-held-task');
    expect({ s: r.status, c: r.body.code }).toEqual({ s: 409, c: 'PACK_RETRYABLE_CONFLICT' });
    g.go('held'); expect((await g.done).ok).toBe(true);
    expect(await snapshot(o)).toEqual(before);
    const retry = await start(o.fx.shop.ownerToken, o.taskId);
    expect(retry.status).toBe(200);
    evidence.case9a = { first: [r.status, r.body.code], ms, retry: retry.status };
  });

  it('9b: initiation in flight → generic HTTP resolve waits, then sees the committed cycle and is refused (pack_cycle_owned)', async () => {
    const o = await shortPickedOrder();
    const s = controlled(o.shopId, async (trx, _pid, step) => {
      const res = await startPackShortageRecovery(trx, { shopId: o.shopId, actorId: o.fx.shop.ownerId, taskId: o.taskId, deviceEventId: uuid() });
      await step('started'); return res;
    });
    await s.at('started');
    const pending = genericHttp(o);
    const waiting = pending.then((x) => x); // start the request
    await blockedBy(s.pid(), TASK_FOR_UPDATE);
    s.go('started'); const committed = await s.done; expect(committed.ok).toBe(true);
    const { value: r } = await bounded(waiting, 'generic-after-start');
    expect({ s: r.status, reason: r.body.reason }).toEqual({ s: 409, reason: 'pack_cycle_owned' });
    const after = await snapshot(o);
    expect(after.tasks.find((t: any) => t.problem_task_id === o.taskId)).toMatchObject({ status: 'open', resolution_action: null });
    expect(cycleDecisions(after, o)).toHaveLength(1);
    evidence.case9b = { generic: [r.status, r.body.reason] };
  });

  it('9c: initiation in flight then rolled back → generic proceeds against a cycle-free task', async () => {
    const o = await shortPickedOrder();
    const s = controlled(o.shopId, async (trx, _pid, step) => {
      await startPackShortageRecovery(trx, { shopId: o.shopId, actorId: o.fx.shop.ownerId, taskId: o.taskId, deviceEventId: uuid() });
      await step('started'); throw new Error('ROLLBACK');
    });
    await s.at('started');
    const waiting = genericHttp(o).then((x) => x);
    await blockedBy(s.pid(), TASK_FOR_UPDATE);
    s.go('started'); expect((await s.done).ok).toBe(false);
    const { value: r } = await bounded(waiting, 'generic-after-rollback');
    expect(r.body.reason).not.toBe('pack_cycle_owned');
    expect(cycleDecisions(await snapshot(o), o)).toHaveLength(0);
    evidence.case9c = { generic: [r.status, r.body.code ?? null, r.body.reason ?? null] };
  });
});

// keep createMember import used for type completeness
void createMember;

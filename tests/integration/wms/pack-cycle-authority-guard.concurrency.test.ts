/**
 * SF-PACK-CYCLE-AUTHORITY-GUARD-001 — the generic Problem Center ownership guard
 * under real concurrent PostgreSQL transactions (disposable synchroflow_test_* only).
 *
 * Every race uses independent pool connections. Ordering is established by
 * lock observation (pg_blocking_pids), never by sleeps: a side is released only
 * after the other is PROVEN to be waiting on the expected statement. Controlled
 * transactions run with bounded lock_timeout / statement_timeout.
 *
 * Real code on every contended path: HTTP generic resolve
 * (httpResolveProblemTask), HTTP Pack resolve, appendPackExceptionSource,
 * derivePackResolutionInput / lockPackOrderResolutionScope /
 * stagePackAtomicResolutionReceipt. The only emulated sequence is the
 * generic handler's task FOR UPDATE → policy steps in cases 1, 3a and 3b, so a
 * second connection can be held mid-transaction.
 *
 * Lock order: HTTP generic resolve and atomic Pack resolution both take the
 * shop-wide location lock (#1305) before any row lock, so against each other they
 * run one at a time (3c, 4a, 4b). Cycle linking does not take it. The emulated
 * steps leave it out on purpose: they prove that the row locks alone still
 * protect a cycle (1, 3a, 3b).
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant, systemQuery } from '@lasyncro/backend-core/db.js';
import { app, claim, complete, fixture, seedOrder, shortPick, type Fx } from './pick-assign-sf-01.fixture';
import { appendPackExceptionSource } from 'api-src/services/wms/packExceptionCycle.service';
import { changeProblemCenterAccess } from 'api-src/services/permissions/problemCenterAccess.service';
import { derivePackResolutionInput } from 'api-src/services/wms/packOrderResolutionCommand.service';
import { lockPackOrderResolutionScope } from 'api-src/services/wms/packOrderResolution.service';
import { stagePackAtomicResolutionReceipt } from 'api-src/services/wms/packAtomicResolution.service';
import {
  evaluateProblemResolutionEligibility,
  findActivePackCycleOwner,
} from 'api-src/services/wms/problemCenterResolutionPolicy';

jest.setTimeout(30_000);
const saved = process.env.PACK_EXCEPTION_CYCLES_ENABLED;
beforeAll(() => { process.env.PACK_EXCEPTION_CYCLES_ENABLED = 'true'; });
afterAll(async () => {
  if (saved === undefined) delete process.env.PACK_EXCEPTION_CYCLES_ENABLED;
  else process.env.PACK_EXCEPTION_CYCLES_ENABLED = saved;
  await db.destroy();
});

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const uuid = () => crypto.randomUUID();
const LOCK_TIMEOUT = '10s';
const STATEMENT_TIMEOUT = '20s';
const BOUND_MS = 8_000;

// ── deterministic synchronization ────────────────────────────────────────────
type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
const deferred = <T = void>(): Deferred<T> => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
};

/**
 * A transaction held open at named steps. `at(k)` resolves when the body
 * reaches step k (with its info); `go(k)` lets it continue. Commit on return,
 * rollback on throw. Bounded by lock_timeout / statement_timeout.
 */
const ABORTED = 'ABORTED_BY_TEST_CLEANUP';
const cleanups: Array<() => Promise<unknown>> = [];
/** Work running beside a held transaction: settled before the next case starts. */
function track<T>(p: Promise<T>): Promise<T> {
  cleanups.push(() => p.catch(() => undefined));
  return p;
}
// A failed case never leaves a transaction open: held ones roll back first, then
// whatever they blocked settles.
afterEach(async () => {
  const pending = cleanups.splice(0).map((settle) => settle());
  await bounded(Promise.all(pending), 'cleanup');
});

function controlled<T>(shopId: number, body: (trx: any, pid: number, step: (k: string, info?: unknown) => Promise<void>) => Promise<T>) {
  const reached = new Map<string, Deferred<unknown>>();
  const release = new Map<string, Deferred<void>>();
  const r = (k: string) => reached.get(k) ?? (reached.set(k, deferred<unknown>()), reached.get(k)!);
  const g = (k: string) => release.get(k) ?? (release.set(k, deferred()), release.get(k)!);
  let abort!: () => void;
  const aborted = new Promise<never>((_, rej) => { abort = () => rej(new Error(ABORTED)); });
  aborted.catch(() => undefined);
  const done = db.transaction(async (trx: any) => {
    await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
    await trx.raw(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
    await trx.raw(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`);
    const pid = Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    return body(trx, pid, async (k, info) => { r(k).resolve(info); await Promise.race([g(k).promise, aborted]); });
  }).then((v: T) => ({ ok: true as const, v }), (e: any) => ({ ok: false as const, e }));
  cleanups.push(() => { abort(); return done; });
  // A transaction that ends before the step fails the case at once, not by timeout.
  const ended = (k: string) => done.then((x) => {
    throw new Error(`ENDED_BEFORE_${k}: ${x.ok ? 'committed' : x.e?.message}`);
  });
  return { at: (k: string) => Promise.race([r(k).promise, ended(k)]), go: (k: string) => g(k).resolve(), done };
}

/** Wait (bounded) until some backend is blocked by `blocker` on a statement matching `pattern`. */
async function blockedBy(blocker: number, pattern: RegExp) {
  const deadline = Date.now() + BOUND_MS;
  for (;;) {
    const res: any = await systemQuery(db.raw(
      `SELECT pid, wait_event_type, wait_event, query FROM pg_stat_activity
        WHERE ? = ANY(pg_blocking_pids(pid))`, [blocker]));
    const hit = res.rows.find((x: any) => pattern.test(x.query));
    if (hit) return hit as { pid: number; wait_event_type: string; wait_event: string; query: string };
    if (Date.now() > deadline) throw new Error(`NOT_BLOCKED_BY_${blocker}: ${JSON.stringify(res.rows)}`);
    await new Promise((s) => setImmediate(s));
  }
}

/** Settles within the bound, or fails the test (no unbounded wait / deadlock). */
async function bounded<T>(p: Promise<T>, label: string): Promise<{ value: T; ms: number }> {
  const t0 = Date.now();
  let timer: NodeJS.Timeout | undefined;
  const value = await Promise.race([p, new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error(`UNBOUNDED_${label}`)), BOUND_MS);
  })]).finally(() => clearTimeout(timer));
  return { value, ms: Date.now() - t0 };
}

const ORDER_FOR_SHARE = /from "order_warehouse_status".*for share/is;
const ORDER_FOR_UPDATE = /from "order_warehouse_status".*for update/is;
const SHOP_LOCATION_LOCK = /pg_advisory_xact_lock\(1305/i;

// ── fixture: one real short pick (task + pick exception), Pack session open ────
async function stockBin(fx: Fx, variantId: string, qty: number) {
  const shopId = fx.shop.shopId;
  const root = `WH-${shopId}-ROOT`;
  const bin = `CERT-${crypto.randomBytes(3).toString('hex')}`;
  await withTenant(shopId, async (trx) => {
    const r = await trx('warehouse_locations').where({ shop_id: shopId, location_code: root }).first('warehouse_id');
    await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: r.warehouse_id, location_code: bin,
      type: 'bin', zone_type: 'pick', active: true, parent_location_code: root });
    expect(await trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: root })
      .where('available_quantity', '>=', qty)
      .update({ on_hand_quantity: trx.raw('on_hand_quantity - ?', [qty]), available_quantity: trx.raw('available_quantity - ?', [qty]) })).toBe(1);
    await trx('inventory_truth').insert({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: bin, on_hand_quantity: qty,
      reserved_quantity: 0, committed_quantity: 0, available_quantity: qty, last_evaluated_at: new Date() });
  });
  return bin;
}

async function shortPickedOrder() {
  const fx = await fixture();
  const v = fx.variants[0];
  const shopId = fx.shop.shopId;
  const bin = await stockBin(fx, v.lasyncro_variant_id, 3);
  await withTenant(shopId, (trx) => trx('shop_wms_settings').where({ shop_id: shopId })
    .update({ problem_bin_location: `WH-${shopId}-PROBLEM` }));
  const orderId = await seedOrder(shopId, v, 3);
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: [orderId], exclusive: true });
  expect(rel.status).toBe(201);
  const batchId = rel.body.pick_batch_id as string;
  const [alloc] = await withTenant(shopId, (trx) => trx('pick_reservation_allocations')
    .where({ shop_id: shopId, pick_batch_id: batchId }).select('*'));
  const gen = (await claim(fx.A.token, batchId)).body.pick_claim_generation;
  // #1359: units found on a short pick need a real product scan.
  const barcode = (await withTenant(shopId, (trx) => trx('variants')
    .where({ shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id }).first('barcode'))).barcode as string;
  expect(barcode).toBeTruthy();
  expect((await shortPick(fx.A.token, batchId, alloc, gen, barcode)).status).toBe(201);
  expect((await complete(fx.A.token, batchId, gen)).status).toBe(200);
  const lineId = alloc.lasyncro_line_item_id as string;
  const source = await withTenant(shopId, (trx) => trx('pick_exceptions')
    .where({ shop_id: shopId, pick_batch_id: batchId, lasyncro_line_item_id: lineId }).first('pick_exception_id'));
  const task = await withTenant(shopId, (trx) => trx('problem_center_tasks')
    .where({ shop_id: shopId, source_pick_exception_id: source.pick_exception_id }).first('problem_task_id', 'source', 'exception_type'));
  expect(task).toMatchObject({ source: 'pick', exception_type: 'short_pick' });
  const open = await request(app).post(`/api/v1/wms/batch/${batchId}/pack/orders/${orderId}/open`).set(bearer(fx.A.token)).send({});
  expect(open.status).toBe(200);
  return { fx, shopId, v, bin, orderId, batchId, lineId, sourceId: source.pick_exception_id as string,
    taskId: task.problem_task_id as string, packSessionId: open.body.pack_session.id as string, barcode };
}
type O = Awaited<ReturnType<typeof shortPickedOrder>>;

const link = (o: O, trx: any) => appendPackExceptionSource(trx, {
  shopId: o.shopId, actorId: o.fx.A.userId, batchId: o.batchId, orderId: o.orderId, lineId: o.lineId,
  sourceExceptionId: o.sourceId, deviceEventId: uuid(), packSessionId: o.packSessionId,
});

/** Cycle + exactly-once located-original acquisition, so atomic resolution can commit (full). */
async function resolvableCycle() {
  const o = await shortPickedOrder();
  const raised: any = await withTenant(o.shopId, (trx) => link(o, trx));
  await withTenant(o.shopId, (trx) => changeProblemCenterAccess(trx, o.shopId, o.fx.shop.ownerId, o.fx.A.userId, true));
  const a = await request(app).post(`/api/v1/wms/problem-center/pack-orders/${o.orderId}/lines/${o.lineId}/replacement`)
    .set(bearer(o.fx.A.token)).send({ batch_id: o.batchId, cycle_id: raised.exception_cycle_id, source_exception_id: o.sourceId,
      kind: 'located_original', location_code: o.bin, quantity: 2, product_barcode: o.barcode, operation_id: uuid(), confirm: true });
  expect({ status: a.status, body: a.body }).toMatchObject({ status: 200, body: { replayed: false } });
  return { ...o, cycleId: raised.exception_cycle_id as string };
}

const genericHttp = (o: O, action = 'find_replacement') =>
  request(app).post(`/api/v1/wms/problem-center/${o.taskId}/resolve`).set(bearer(o.fx.shop.ownerToken))
    .send({ resolution_action: action });
const packResolveHttp = (o: O & { cycleId: string }, operationId: string) =>
  request(app).post(`/api/v1/wms/problem-center/pack-orders/${o.orderId}/resolve`).set(bearer(o.fx.A.token))
    .send({ batch_id: o.batchId, cycle_id: o.cycleId, operation_id: operationId, confirm: true });

/** The generic handler's task lock (wms.controller.ts httpResolveProblemTask), without its earlier #1305 lock. */
const TASK_COLS = ['status', 'lasyncro_variant_id', 'quantity', 'source_exception_id', 'source', 'exception_type',
  'problem_bin_location', 'source_pick_exception_id'];
const lockTask = (trx: any, o: O) => trx('problem_center_tasks')
  .where({ problem_task_id: o.taskId, shop_id: o.shopId }).select(...TASK_COLS).forUpdate().first();

async function snapshot(o: O) {
  return withTenant(o.shopId, async (trx) => ({
    task: await trx('problem_center_tasks').where({ shop_id: o.shopId, problem_task_id: o.taskId }).first('*'),
    decisions: await trx('pack_decision_requests').where({ shop_id: o.shopId, lasyncro_order_id: o.orderId })
      .orderBy('id').select('id', 'status', 'exception_cycle_id', 'source_exception_ids'),
    ows: await trx('order_warehouse_status').where({ lasyncro_order_id: o.orderId }).first('status', 'pack_verification_epoch'),
    exception: await trx('pick_exceptions').where({ shop_id: o.shopId, pick_exception_id: o.sourceId }).first('resolved'),
    truth: await trx('inventory_truth').where({ shop_id: o.shopId }).orderBy(['lasyncro_variant_id', 'location_code'])
      .select('lasyncro_variant_id', 'location_code', 'on_hand_quantity', 'reserved_quantity', 'available_quantity', 'committed_quantity'),
    movements: await trx('inventory_movements').where({ shop_id: o.shopId }).orderBy('lasyncro_inventory_movement_id')
      .select('lasyncro_inventory_movement_id', 'movement_type', 'quantity_delta', 'location_code'),
    acquisitions: await trx('pack_replacement_acquisitions').where({ shop_id: o.shopId }).select('operation_id'),
    resolutions: await trx('pack_order_resolution_events').where({ shop_id: o.shopId }).select('operation_id', 'cycle_id'),
  }));
}

const OWNED = { status: 409, body: { code: 'RESOLUTION_NOT_ELIGIBLE', reason: 'pack_cycle_owned' } };
const evidence: Record<string, unknown> = {};
afterAll(() => {
  // Machine-readable per-case evidence for the certification record.
  // eslint-disable-next-line no-console
  console.log(`GUARD_CONCURRENCY_EVIDENCE ${JSON.stringify(evidence)}`);
});

// ── 1. Generic resolution first ─────────────────────────────────────────────
describe('case 1 — generic resolution first: cycle creation/linking waits', () => {
  it('link blocks on the guard FOR SHARE, then commits after the generic write; final ownership is the cycle', async () => {
    const o = await shortPickedOrder();
    const before = await snapshot(o);
    expect(before.decisions).toEqual([]);
    expect(before.task.status).toBe('open');

    const generic = controlled(o.shopId, async (trx, pid, step) => {
      const task = await lockTask(trx, o);
      const elig = await evaluateProblemResolutionEligibility(trx, o.shopId, task, 'find_replacement');
      await step('evaluated', { pid, elig });
      await trx('problem_center_tasks').where({ problem_task_id: o.taskId }).update({
        status: 'investigating', resolution_action: 'find_replacement', resolution_notes: null,
        resolved_by: o.fx.shop.ownerId, resolved_at: null, updated_at: new Date(),
      });
      return elig;
    });
    const { pid, elig } = await generic.at('evaluated') as any;
    expect(elig).toEqual({ eligible: true, basis: 'no_stock_effect' });

    const linking = track(withTenant(o.shopId, (trx) => link(o, trx)).then((v: any) => ({ ok: true, v }), (e: any) => ({ ok: false, e })));
    const waiter = await blockedBy(pid, ORDER_FOR_UPDATE);
    expect(waiter.wait_event_type).toBe('Lock');
    expect((await snapshot(o)).decisions).toEqual([]); // link has not committed

    generic.go('evaluated');
    const g = await bounded(generic.done, 'generic');
    expect(g.value.ok).toBe(true);
    const l = await bounded(linking, 'link');
    expect(l.value.ok).toBe(true);
    const cycleId = (l.value as any).v.exception_cycle_id as string;

    const after = await snapshot(o);
    expect(after.task).toMatchObject({ status: 'investigating', resolution_action: 'find_replacement' });
    expect(after.decisions).toEqual([{ id: expect.any(String), status: 'pending', exception_cycle_id: cycleId, source_exception_ids: [o.sourceId] }]);
    expect(after.ows.pack_verification_epoch).toBe(cycleId);
    expect(after.truth).toEqual(before.truth);
    expect(after.movements).toEqual(before.movements);

    // Final ownership: the next generic resolution is refused without mutation.
    const refused = await genericHttp(o);
    expect({ status: refused.status, body: refused.body }).toMatchObject(OWNED);
    expect(await snapshot(o)).toEqual(after);
    evidence.case1 = { waiter: { wait_event_type: waiter.wait_event_type, wait_event: waiter.wait_event }, genericMs: g.ms, linkMs: l.ms,
      final: { task: after.task.status, cycle: cycleId, followUp: refused.body.reason } };
  });
});

// ── 2. Pack cycle creation first ─────────────────────────────────────────────
describe('case 2 — Pack cycle linking first: generic waits and is refused', () => {
  it('HTTP generic resolve blocks on FOR SHARE, observes the committed cycle, returns pack_cycle_owned, writes nothing', async () => {
    const o = await shortPickedOrder();
    const before = await snapshot(o);

    const pack = controlled(o.shopId, async (trx, pid, step) => {
      const raised: any = await link(o, trx);
      await step('linked', { pid, cycleId: raised.exception_cycle_id });
      return raised;
    });
    const { pid, cycleId } = await pack.at('linked') as any;

    const http = track(genericHttp(o).then((r) => r));
    const waiter = await blockedBy(pid, ORDER_FOR_SHARE);
    expect(waiter.wait_event_type).toBe('Lock');

    pack.go('linked');
    expect((await bounded(pack.done, 'pack')).value.ok).toBe(true);
    const res = await bounded(http, 'generic');
    expect({ status: res.value.status, body: res.value.body }).toMatchObject(OWNED);

    const after = await snapshot(o);
    expect(after.task).toEqual(before.task); // no mutation at all
    expect(after.decisions).toEqual([{ id: expect.any(String), status: 'pending', exception_cycle_id: cycleId, source_exception_ids: [o.sourceId] }]);
    expect(after.truth).toEqual(before.truth);
    expect(after.movements).toEqual(before.movements);
    evidence.case2 = { waiter: { wait_event_type: waiter.wait_event_type, wait_event: waiter.wait_event }, genericMs: res.ms,
      response: res.value.body };
  });
});

// ── 3. Atomic resolution vs generic resolution (opposing lock order) ─────────
describe('case 3 — atomic (order → task NOWAIT) vs generic (task → order SHARE)', () => {
  it('3a: generic holds the task; real HTTP atomic resolution fails fast via NOWAIT with no partial settlement', async () => {
    const o = await resolvableCycle();
    const generic = controlled(o.shopId, async (trx, pid, step) => {
      const task = await lockTask(trx, o);
      await step('taskLocked', { pid });
      const elig = await evaluateProblemResolutionEligibility(trx, o.shopId, task, 'find_replacement');
      await step('evaluated', elig);
      if (elig.eligible) throw new Error('UNEXPECTED_ELIGIBLE');
      throw Object.assign(new Error('RESOLUTION_NOT_ELIGIBLE'), { reason: (elig as any).reason }); // handler rolls back
    });
    await generic.at('taskLocked');
    const before = await snapshot(o);

    const atomic = await bounded(packResolveHttp(o, uuid()), 'atomic');
    expect(atomic.value.status).not.toBe(200);
    expect(await snapshot(o)).toEqual(before); // nothing settled, nothing rotated

    generic.go('taskLocked');
    const elig = await bounded(generic.at('evaluated'), 'generic-eval');
    expect(elig.value).toEqual({ eligible: false, reason: 'pack_cycle_owned' });
    generic.go('evaluated');
    const g = await bounded(generic.done, 'generic');
    expect(g.value.ok).toBe(false);
    expect((g.value as any).e.reason).toBe('pack_cycle_owned');
    expect(await snapshot(o)).toEqual(before);

    // Once the generic transaction ends, the certified atomic path succeeds.
    const retry = await packResolveHttp(o, uuid());
    expect({ status: retry.status, body: retry.body }).toMatchObject({ status: 200, body: { outcome: 'full', replayed: false } });
    const done = await snapshot(o);
    expect(done.task.status).toBe('resolved');
    expect(done.decisions[0].status).toBe('approved');
    expect(done.ows.pack_verification_epoch).not.toBe(o.cycleId);
    expect(done.movements).toEqual(before.movements); // resolution itself moves no stock
    evidence.case3a = { atomicFailFast: { status: atomic.value.status, body: atomic.value.body, ms: atomic.ms },
      genericReason: (elig.value as any).reason, retry: retry.status };
  });

  it('3b: real atomic scope lock first; a generic task holder then waits; atomic NOWAIT aborts; generic refused; no deadlock', async () => {
    const o = await resolvableCycle();
    const before = await snapshot(o);
    const atomic = controlled(o.shopId, async (trx, pid, step) => {
      const input = await derivePackResolutionInput(trx, { shopId: o.shopId, actorId: o.fx.A.userId, batchId: o.batchId,
        orderId: o.orderId, cycleId: o.cycleId, operationId: uuid() });
      await lockPackOrderResolutionScope(trx, input as any); // batch → order FOR UPDATE → requests
      await step('scopeLocked', { pid });
      return stagePackAtomicResolutionReceipt(trx, input); // → tasks FOR UPDATE NOWAIT
    });
    const { pid } = await atomic.at('scopeLocked') as any;

    const generic = controlled(o.shopId, async (trx) => {
      const task = await lockTask(trx, o);
      return evaluateProblemResolutionEligibility(trx, o.shopId, task, 'find_replacement');
    });
    const waiter = await blockedBy(pid, ORDER_FOR_SHARE); // generic already holds the task row
    expect(waiter.wait_event_type).toBe('Lock');

    atomic.go('scopeLocked');
    const a = await bounded(atomic.done, 'atomic');
    expect(a.value.ok).toBe(false);
    const err = (a.value as any).e;
    expect(err.code).toBe('55P03'); // lock_not_available (NOWAIT), not 40P01 deadlock
    const res = await bounded(generic.done, 'generic');
    expect(res.value).toEqual({ ok: true, v: { eligible: false, reason: 'pack_cycle_owned' } });
    expect(await snapshot(o)).toEqual(before); // neither side settled anything
    evidence.case3b = { waiter: { wait_event_type: waiter.wait_event_type, wait_event: waiter.wait_event },
      atomicError: err.code, atomicMs: a.ms, generic: (res.value as any).v.reason, genericMs: res.ms };
  });

  it('3c: real atomic scope lock first; real HTTP generic waits on the #1305 lock; atomic commits; generic changes nothing', async () => {
    const o = await resolvableCycle();
    const before = await snapshot(o);
    const atomic = controlled(o.shopId, async (trx, pid, step) => {
      const input = await derivePackResolutionInput(trx, { shopId: o.shopId, actorId: o.fx.A.userId, batchId: o.batchId,
        orderId: o.orderId, cycleId: o.cycleId, operationId: uuid() });
      await lockPackOrderResolutionScope(trx, input as any);
      await step('scopeLocked', { pid });
      return stagePackAtomicResolutionReceipt(trx, input);
    });
    const { pid } = await atomic.at('scopeLocked') as any;

    const http = track(genericHttp(o).then((r) => r));
    const waiter = await blockedBy(pid, SHOP_LOCATION_LOCK);
    expect(waiter.wait_event_type).toBe('Lock');
    expect(await snapshot(o)).toEqual(before); // neither side has settled anything yet

    atomic.go('scopeLocked');
    const a = await bounded(atomic.done, 'atomic');
    expect(a.value.ok).toBe(true);
    const res = await bounded(http, 'generic');
    expect({ status: res.value.status, body: res.value.body }).toEqual({ status: 409, body: { error: 'Task already resolved' } });

    const after = await snapshot(o);
    expect(after.task).toMatchObject({ status: 'resolved', resolution_action: 'pack_atomic_resolution' });
    expect(after.resolutions).toHaveLength(1); // settled exactly once
    expect(after.movements).toEqual(before.movements);
    evidence.case3c = { waiter: waiter.wait_event, atomicMs: a.ms, generic: res.value.body, genericMs: res.ms };
  });
});

// ── 4. Cycle resolution and epoch rotation ─────────────────────────────────
describe('case 4 — eligibility follows the committed epoch after synchronization', () => {
  it('4a: real atomic resolution in flight (uncommitted rotation); waiters see only the committed outcome', async () => {
    const o = await resolvableCycle();
    const atomic = controlled(o.shopId, async (trx, pid, step) => {
      const input = await derivePackResolutionInput(trx, { shopId: o.shopId, actorId: o.fx.A.userId, batchId: o.batchId,
        orderId: o.orderId, cycleId: o.cycleId, operationId: uuid() });
      const receipt = await stagePackAtomicResolutionReceipt(trx, input);
      await step('resolved', { pid });
      return receipt;
    });
    const { pid } = await atomic.at('resolved') as any;

    // Probe 1: the guard itself, on its own connection, waits on the order lock.
    const probe = track(withTenant(o.shopId, (trx) => findActivePackCycleOwner(trx, o.shopId,
      { source: 'pick', exception_type: 'short_pick', source_exception_id: o.sourceId, source_pick_exception_id: o.sourceId, lasyncro_variant_id: o.v.lasyncro_variant_id })));
    const pWait = await blockedBy(pid, ORDER_FOR_SHARE);
    // Probe 2: HTTP generic resolve waits on the #1305 lock the atomic resolution holds.
    const http = track(genericHttp(o).then((r) => r));
    const hWait = await blockedBy(pid, SHOP_LOCATION_LOCK);

    atomic.go('resolved');
    expect((await bounded(atomic.done, 'atomic')).value.ok).toBe(true);
    const owner = await bounded(probe, 'probe');
    expect(owner.value).toBeNull(); // the pre-wait (pending, old-epoch) ownership was NOT used
    const res = await bounded(http, 'generic');
    expect({ status: res.value.status, body: res.value.body }).toEqual({ status: 409, body: { error: 'Task already resolved' } });

    const after = await snapshot(o);
    expect(after.task).toMatchObject({ status: 'resolved', resolution_action: 'pack_atomic_resolution' });
    expect(after.ows.pack_verification_epoch).not.toBe(o.cycleId);
    expect(after.decisions).toEqual([expect.objectContaining({ status: 'approved', exception_cycle_id: o.cycleId })]);
    evidence.case4a = { probeWait: pWait.wait_event_type, httpWait: hWait.wait_event_type, probeOwner: owner.value,
      generic: res.value.body, rotatedEpoch: after.ows.pack_verification_epoch !== o.cycleId };
  });

  it('4b: the same in-flight resolution rolled back; waiters see the still-active cycle and refuse', async () => {
    const o = await resolvableCycle();
    const before = await snapshot(o);
    const atomic = controlled(o.shopId, async (trx, pid, step) => {
      const input = await derivePackResolutionInput(trx, { shopId: o.shopId, actorId: o.fx.A.userId, batchId: o.batchId,
        orderId: o.orderId, cycleId: o.cycleId, operationId: uuid() });
      await stagePackAtomicResolutionReceipt(trx, input);
      await step('resolved', { pid });
      throw new Error('ROLLBACK_BY_TEST');
    });
    const { pid } = await atomic.at('resolved') as any;
    const probe = track(withTenant(o.shopId, (trx) => findActivePackCycleOwner(trx, o.shopId,
      { source: 'pick', exception_type: 'short_pick', source_exception_id: o.sourceId, source_pick_exception_id: o.sourceId, lasyncro_variant_id: o.v.lasyncro_variant_id })));
    await blockedBy(pid, ORDER_FOR_SHARE);
    const http = track(genericHttp(o).then((r) => r));
    await blockedBy(pid, SHOP_LOCATION_LOCK);

    atomic.go('resolved');
    const a = await bounded(atomic.done, 'atomic');
    expect((a.value as any).e.message).toBe('ROLLBACK_BY_TEST');
    expect((await bounded(probe, 'probe')).value).toEqual({ orderId: o.orderId, cycleId: o.cycleId });
    const res = await bounded(http, 'generic');
    expect({ status: res.value.status, body: res.value.body }).toMatchObject(OWNED);
    expect(await snapshot(o)).toEqual(before);
    evidence.case4b = { probeOwner: o.cycleId, generic: res.value.body };
  });
});

// ── cycle writers: lock contract observed on the real database ────────────────
describe('lock contract — every ownership change conflicts with the guard FOR SHARE', () => {
  it.each([
    ['FOR NO KEY UPDATE (the lock every plain UPDATE of status/epoch takes)', /for no key update/i, (q: any) => q.forNoKeyUpdate()],
    ['FOR UPDATE (explicit cycle writers: link, atomic scope)', /for update/i, (q: any) => q.forUpdate()],
  ])('%s waits for a held guard FOR SHARE', async (_n, pattern, mode) => {
    const o = await shortPickedOrder();
    const guard = controlled(o.shopId, async (trx, pid, step) => {
      await trx('order_warehouse_status').where({ lasyncro_order_id: o.orderId }).forShare().select('lasyncro_order_id');
      await step('shared', { pid });
      return true;
    });
    const { pid } = await guard.at('shared') as any;
    const writer = track(withTenant(o.shopId, (trx) =>
      mode(trx('order_warehouse_status').where({ lasyncro_order_id: o.orderId })).select('lasyncro_order_id')));
    const w = await blockedBy(pid, pattern);
    expect(w.wait_event_type).toBe('Lock');
    guard.go('shared');
    await bounded(guard.done, 'guard');
    expect((await bounded(writer, 'writer')).value).toHaveLength(1);
  });
});

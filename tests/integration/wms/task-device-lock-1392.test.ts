/**
 * GH-1392 S2.2 — exclusive device authority for Pick and Count. Run through scripts/ci/local-integration.sh.
 * Covers ratified cases R12–R15 and R17, the S2.2 part of R11, and amended R20 (computer stays in charge until explicit
 * activation), at the real createApp() boundary with forced RLS. R18 is the unchanged Pick and Count suites.
 * Races queue the requests on a row lock in a known order and prove the overlap before release; no sleeps as proof.
 */
import crypto from 'crypto';
import request from 'supertest';
import knexFactory from 'knex';
import db, { runWithTenantContext, withTenant } from '@lasyncro/backend-core/db.js';
import { issueAuthTokens } from 'api-src/api/auth/token.service';
import { handleOrdersCancelled } from 'api-src/projection/handlers/orders.cancelled';
import { releaseUnpickedAmendedOrder } from 'api-src/services/wms/cancellationUnwind.service';
import {
  ack, ageBatch, app, assign, auditRows, batchRow, claim, complete, createMember, evidence, fixture, release, scan, shortPick,
  type Fx, type Member,
} from './pick-assign-sf-01.fixture';

jest.setTimeout(180_000);
const admin = knexFactory({ client: 'pg', pool: { min: 0, max: 4 }, connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD } });
let fx: Fx;
/** Each group gets its own shop: one shop's seeded stock covers only so many batches. */
const ownShop = () => beforeAll(async () => { fx = await fixture(); });
afterAll(async () => { await admin.destroy(); await db.destroy(); });

type Kind = 'pick' | 'count';
type Phone = { id: string; access: string; refresh: string };
type Res = request.Response;
const PHONE = '/api/v1/phone';
const WMS = '/api/v1/wms';
const newKey = () => crypto.randomBytes(32).toString('base64url');
let ip = 0;
const send = (method: 'get' | 'post', path: string, token?: string) => {
  ip += 1;
  const req = request(app)[method](path).set('X-Forwarded-For', `10.140.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
};
const codeOf = (res: Res) => res.body.code ?? res.body.error;
const answer = (res: Res) => [res.status, codeOf(res)];

// ── Phones ──────────────────────────────────────────────────────────────────
async function phoneFor(userId: number, scope: object = { type: 'all' }, role = 'operator', shopId = fx.shop.shopId): Promise<Phone> {
  const { accessToken } = await issueAuthTokens({ userId, shopId, actorType: 'shop_user', authProvider: 'password',
    shopRoles: [role], scopes: [], tokenVersion: 1 });
  const issued = await send('post', `${PHONE}/codes`, accessToken).send({ scope });
  expect(issued.status).toBe(201);
  const started = await send('post', `${PHONE}/sessions/start`).send({ code: issued.body.code, requestKey: newKey() });
  expect(started.status).toBe(201);
  const cookie = ([] as string[]).concat(started.headers['set-cookie'] as unknown as string[]).find(c => c.startsWith('phoneRefreshToken='))!;
  return { id: issued.body.id, access: started.body.accessToken, refresh: cookie.split(';')[0].split('=')[1] };
}
const activate = (token: string, taskType: string, taskId: string) =>
  send('post', `${PHONE}/tasks/activate`, token).send({ taskType, taskId });
const takeBack = (token: string, taskType: string, taskId: string) =>
  send('post', `${PHONE}/tasks/take-back`, token).send({ taskType, taskId });
const onPhone = (token: string, taskType: string, taskId: string) => send('get', `${PHONE}/tasks/${taskType}/${taskId}`, token);
const refresh = (phone: Phone) => send('post', `${PHONE}/sessions/refresh`).send({ requestKey: newKey() })
  .set('Cookie', `phoneRefreshToken=${phone.refresh}`);
const session = (id: string) => admin('phone_sessions').where({ id }).first();
const idleFor = (id: string, seconds: number) => admin('phone_sessions').where({ id })
  .update({ last_activity_at: admin.raw('now() - make_interval(secs => ?)', [seconds]) });
const holds = (taskId: string) => admin('task_device_locks').where({ task_id: taskId }).orderBy('activated_at');
async function active(phone: Phone, kind: Kind, taskId: string) {
  const res = await activate(phone.access, kind, taskId);
  expect([res.status, res.body]).toMatchObject([200, { taskType: kind, taskId }]);
  return res;
}

// ── Pick and Count work ─────────────────────────────────────────────────────
async function pick(worker: Member = fx.A) {
  const { batchId, allocations } = await release(fx);
  const claimed = await claim(worker.token, batchId);
  expect(claimed.status).toBe(200);
  return { batchId, allocations, generation: claimed.body.pick_claim_generation as string };
}
type PickWork = Awaited<ReturnType<typeof pick>>;
const scanAs = (token: string, w: PickWork, n = 0, batchId = w.batchId) => scan(token, batchId, w.allocations[n], w.generation);
const scans = (w: PickWork) => admin('pick_scan_log').where({ pick_batch_id: w.batchId });

async function count(worker: Member = fx.A, over: object = {}, lines = 2) {
  const shop_id = fx.shop.shopId;
  return withTenant(shop_id, async trx => {
    const warehouse = await trx('warehouses').where({ shop_id }).first('warehouse_id', 'root_location_code');
    const generation = crypto.randomUUID();
    const [task] = await trx('inventory_recount_tasks').insert({ shop_id, warehouse_id: warehouse.warehouse_id,
      label: `CNT-1392-${crypto.randomBytes(4).toString('hex')}`, scope: 'location', status: 'claimed', blind: true,
      created_by: fx.shop.ownerId, claimed_by: worker.userId, claimed_at: new Date(), claim_generation: generation, ...over,
    }).returning('recount_task_id');
    const rows = await trx('inventory_recount_lines').insert(fx.variants.slice(0, lines).map((v: any) => ({ shop_id,
      recount_task_id: task.recount_task_id, lasyncro_variant_id: v.lasyncro_variant_id,
      location_code: warehouse.root_location_code, expected_quantity: 5 }))).returning(['recount_line_id', 'lasyncro_variant_id', 'location_code']);
    return { taskId: task.recount_task_id as string, lines: rows, generation };
  });
}
type CountWork = Awaited<ReturnType<typeof count>>;
type Action = 'count' | 'skip' | 'finding' | 'finish';
function operation(w: CountWork, action: Action = 'count', n = 0) {
  const line = w.lines[n];
  const payload: Record<string, unknown> = action === 'count' ? { counted_quantity: 5, count_method: 'bin_quantity', scan_count: null }
    : action === 'skip' ? { skip_reason: 'bin_inaccessible', notes: null }
      : action === 'finding' ? { client_event_id: crypto.randomUUID(), lasyncro_variant_id: line.lasyncro_variant_id,
        location_code: line.location_code, finding_type: 'product_defect', quantity: 1, notes: null } : {};
  return { action, line: action === 'finish' ? null : line.recount_line_id as string, payload,
    operation_id: crypto.randomUUID(), claim_generation: w.generation };
}
type Operation = ReturnType<typeof operation>;
const countAs = (token: string, w: CountWork, op: Operation) => {
  const suffix = op.action === 'finish' ? 'close' : op.action === 'finding' ? 'findings' : `lines/${op.line}/${op.action}`;
  return send('post', `${WMS}/recount-tasks/${w.taskId}/${suffix}`, token).send({ ...op.payload,
    ...(op.action === 'finding' ? { recount_line_id: op.line } : {}), operation_id: op.operation_id, claim_generation: op.claim_generation });
};
const outcome = (token: string, w: CountWork, op: Operation) =>
  send('get', `${WMS}/recount-tasks/${w.taskId}/operations/${op.operation_id}`, token);
const countState = async (w: CountWork) => ({
  task: await admin('inventory_recount_tasks').where({ recount_task_id: w.taskId }).first(),
  lines: await admin('inventory_recount_lines').where({ recount_task_id: w.taskId }).orderBy('recount_line_id'),
  findings: await admin('inventory_recount_findings').where({ recount_task_id: w.taskId }),
  receipts: await admin('recount_operation_receipts').where({ recount_task_id: w.taskId }),
});

/** Queues the requests, in order, on one locked row; runs `during` while they wait; then lets them go. */
async function queued(table: string, key: string, id: string | number, fire: Array<() => PromiseLike<Res>>, during?: () => Promise<unknown>) {
  const trx = await admin.transaction();
  const pending: Promise<Res>[] = [];
  try {
    await trx.raw('SELECT 1 FROM ?? WHERE ?? = ? FOR UPDATE', [table, key, id]);
    const pid = Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    for (const f of fire) {
      pending.push(Promise.resolve(f()));
      let waiting = 0;
      for (let i = 0; i < 400 && waiting < pending.length; i++) {
        const { rows } = await admin.raw(`WITH RECURSIVE chain(pid) AS (
            SELECT a.pid FROM pg_stat_activity a WHERE ? = ANY(pg_blocking_pids(a.pid))
            UNION SELECT a.pid FROM pg_stat_activity a JOIN chain c ON c.pid = ANY(pg_blocking_pids(a.pid)))
          SELECT count(DISTINCT pid)::int AS n FROM chain`, [pid]);
        waiting = rows[0].n;
        if (waiting < pending.length) await new Promise(r => setTimeout(r, 25));
      }
      expect(waiting).toBe(pending.length);
    }
    if (during) await during();
  } finally { await trx.commit(); }
  return Promise.all(pending);
}
const onBatch = (w: PickWork, fire: Array<() => PromiseLike<Res>>, during?: () => Promise<unknown>) =>
  queued('pick_batches', 'pick_batch_id', w.batchId, fire, during);

describe('R20 the computer stays in charge until the phone explicitly activates the task', () => {
  ownShop();
  it('Pick: Start, reads and refused writes give a phone nothing; activation moves every write', async () => {
    const w = await pick();
    const phone = await phoneFor(fx.A.userId, { type: 'task', taskType: 'pick', taskId: w.batchId });
    const writes = [(t: string) => scanAs(t, w, 1), (t: string) => shortPick(t, w.batchId, w.allocations[1], w.generation),
      (t: string) => ack(t, w.batchId, w.generation), (t: string) => complete(t, w.batchId, w.generation)];
    expect((await send('get', `${WMS}/batch/${w.batchId}/pick-session`, phone.access)
      .set('X-Pick-Claim-Generation', w.generation)).status).toBe(200);
    expect((await send('get', `${WMS}/batch/${w.batchId}/line-items`, phone.access)).status).toBe(200);
    let before = await evidence(fx.shop.shopId, w.batchId);
    for (const write of writes) expect(answer(await write(phone.access))).toEqual([409, 'PHONE_TASK_NOT_ACTIVE']);
    expect(await evidence(fx.shop.shopId, w.batchId)).toEqual(before);
    expect(await holds(w.batchId)).toEqual([]);
    expect((await scanAs(fx.A.token, w)).status).toBe(201);

    const res = await active(phone, 'pick', w.batchId);
    expect(res.body.claimGeneration).toBe(w.generation);
    before = await evidence(fx.shop.shopId, w.batchId);
    for (const write of writes) expect(answer(await write(fx.A.token))).toEqual([409, 'TASK_ON_PHONE']);
    expect(await evidence(fx.shop.shopId, w.batchId)).toEqual(before);
    expect((await batchRow(fx.shop.shopId, w.batchId)).status).toBe('picking');
    expect((await scanAs(phone.access, w, 1)).status).toBe(201);
  });

  it('Count: the same for count, skip, finding and finish', async () => {
    const w = await count();
    const phone = await phoneFor(fx.A.userId, { type: 'task', taskType: 'count', taskId: w.taskId });
    const actions: Action[] = ['count', 'skip', 'finding', 'finish'];
    expect((await send('get', `${WMS}/recount-tasks/${w.taskId}/lines`, phone.access)).status).toBe(200);
    let before = await countState(w);
    for (const a of actions) expect(answer(await countAs(phone.access, w, operation(w, a, 1)))).toEqual([409, 'PHONE_TASK_NOT_ACTIVE']);
    expect(await countState(w)).toEqual(before);
    expect((await countAs(fx.A.token, w, operation(w))).status).toBe(200);

    expect((await active(phone, 'count', w.taskId)).body.claimGeneration).toBe(w.generation);
    before = await countState(w);
    for (const a of actions) expect(answer(await countAs(fx.A.token, w, operation(w, a, 1)))).toEqual([409, 'TASK_ON_PHONE']);
    expect(await countState(w)).toEqual(before);
    expect((await countAs(phone.access, w, operation(w, 'count', 1))).status).toBe(200);
  });

  it('another spelling of the same task ID does not get a computer past the phone', async () => {
    const w = await pick();
    await active(await phoneFor(fx.A.userId), 'pick', w.batchId);
    for (const id of [w.batchId.toUpperCase(), w.batchId.replace(/-/g, ''), `{${w.batchId}}`]) {
      expect(answer(await scanAs(fx.A.token, w, 0, id))).toEqual([409, 'TASK_ON_PHONE']);
    }
    expect(await scans(w)).toHaveLength(0);
  });
});

describe('activation checks worker, shop, ownership and scope', () => {
  ownShop();
  it('refuses tasks the worker does not hold, cannot do now, or that are in another shop, and records nothing', async () => {
    const phone = await phoneFor(fx.A.userId);
    const [others, open, done] = [await pick(fx.B), await release(fx), await count(fx.A, { status: 'manual_review' })];
    const unclaimed = await count(fx.A, { status: 'dispatched', claimed_by: null, claim_generation: null });
    const elsewhere = await fixture();
    const theirs = await release(elsewhere);
    expect((await claim(elsewhere.A.token, theirs.batchId)).status).toBe(200);
    for (const [kind, id, expected] of [
      ['pick', others.batchId, [409, 'PHONE_TASK_NOT_YOURS']], ['pick', open.batchId, [409, 'PHONE_TASK_NOT_YOURS']],
      ['count', done.taskId, [409, 'PHONE_TASK_NOT_YOURS']], ['count', unclaimed.taskId, [409, 'PHONE_TASK_NOT_YOURS']],
      ['pick', theirs.batchId, [404, 'PHONE_TASK_NOT_FOUND']], ['pick', crypto.randomUUID(), [404, 'PHONE_TASK_NOT_FOUND']],
      ['pick', 'not-a-task', [404, 'PHONE_TASK_NOT_FOUND']], ['stow', others.batchId, [409, 'PHONE_TASK_UNSUPPORTED']],
      ['receive', others.batchId, [409, 'PHONE_TASK_UNSUPPORTED']],
    ] as const) expect([kind, id, answer(await activate(phone.access, kind, id))]).toEqual([kind, id, expected]);
    expect(await admin('task_device_locks').where({ phone_session_id: phone.id })).toEqual([]);
  });

  it('R11 a session for one task is refused every other task: activation, claim, reads and writes', async () => {
    const [mine, other, counting] = [await pick(), await pick(), await count()];
    const phone = await phoneFor(fx.A.userId, { type: 'task', taskType: 'pick', taskId: mine.batchId });
    await active(phone, 'pick', mine.batchId);
    const op = operation(counting);
    const attempts = [activate(phone.access, 'pick', other.batchId), activate(phone.access, 'count', counting.taskId),
      claim(phone.access, other.batchId), send('get', `${WMS}/batch/${other.batchId}/line-items`, phone.access),
      send('get', `${WMS}/batch/${other.batchId}/pick-session`, phone.access).set('X-Pick-Claim-Generation', other.generation),
      send('post', `${WMS}/pick/location/verify`, phone.access).send({ pick_batch_id: other.batchId,
        lasyncro_line_item_id: other.allocations[0].lasyncro_line_item_id, scanned_value: 'x' }),
      send('get', `${WMS}/recount-tasks/${counting.taskId}/lines`, phone.access), outcome(phone.access, counting, op),
      send('post', `${WMS}/recount-tasks/${counting.taskId}/claim`, phone.access).send({}),
      send('post', `${WMS}/recount-tasks/${counting.taskId}/operations/${op.operation_id}/resolve`, phone.access).send({})];
    for (const attempt of attempts) expect((await attempt).status).toBe(403);
    expect(answer(await scanAs(phone.access, other))).toEqual([409, 'PHONE_TASK_NOT_ACTIVE']);
    expect(answer(await countAs(phone.access, counting, op))).toEqual([409, 'PHONE_TASK_NOT_ACTIVE']);
    expect([await scans(other), (await countState(counting)).receipts]).toEqual([[], []]);
  });

  it('opening inventory cannot run on a phone', async () => {
    const root = (await admin('warehouses').where({ shop_id: fx.shop.shopId }).first('root_location_code')).root_location_code;
    const w = await count(fx.A, { purpose: 'opening_inventory', scope_location_code: root }, 1);
    const phone = await phoneFor(fx.A.userId);
    expect(answer(await activate(phone.access, 'count', w.taskId))).toEqual([409, 'PHONE_TASK_UNSUPPORTED']);
    const before = await countState(w);
    for (const a of ['count', 'skip', 'finding', 'finish'] as const) expect((await countAs(phone.access, w, operation(w, a))).status).toBe(409);
    expect((await send('post', `${WMS}/recount-tasks/${w.taskId}/claim`, phone.access).send({})).status).toBe(409);
    expect(await countState(w)).toEqual(before);
  });

  it('an all-work phone claims, activates and works a task; other phone surfaces stay closed', async () => {
    const { batchId, allocations } = await release(fx);
    const phone = await phoneFor(fx.A.userId);
    const claimed = await claim(phone.access, batchId);
    expect(claimed.status).toBe(200);
    const w = { batchId, allocations, generation: claimed.body.pick_claim_generation };
    expect(answer(await scanAs(phone.access, w))).toEqual([409, 'PHONE_TASK_NOT_ACTIVE']);
    await active(phone, 'pick', batchId);
    expect((await scanAs(phone.access, w)).status).toBe(201);
    expect(answer(await assign(phone.access, batchId, null))).toEqual([403, 'PHONE_ROUTE_FORBIDDEN']);
    for (const path of [`batch/${batchId}/cancel`, `batch/${batchId}/pack/claim`, `recount-tasks/${batchId}/reassign`,
      `recount-tasks/${batchId}/commit`, `stow-tasks/${batchId}/claim`, `stow-tasks/${batchId}/confirm`, 'batch/release'])
      expect(answer(await send('post', `${WMS}/${path}`, phone.access).send({}))).toEqual([403, 'PHONE_ROUTE_FORBIDDEN']);
    expect(answer(await takeBack(phone.access, 'pick', batchId))).toEqual([403, 'PHONE_ROUTE_FORBIDDEN']);
    expect(answer(await send('post', `${WMS}/batch/${batchId}/exception`, phone.access).send({ lasyncro_line_item_id: allocations[1].lasyncro_line_item_id,
      lasyncro_variant_id: allocations[1].lasyncro_variant_id, exception_type: 'item_missing', stage: 'pack', quantity_required: 1, quantity_found: 0 })))
      .toEqual([403, 'PHONE_ROUTE_FORBIDDEN']);
    expect(answer(await activate(fx.A.token, 'pick', batchId))).toEqual([403, 'PHONE_SESSION_REQUIRED']);
  });
});

describe('R12 and R13 one holder, one order', () => {
  ownShop();
  it('two phones of one worker: exactly one activates, and only it can write', async () => {
    const w = await pick();
    const phones = [await phoneFor(fx.A.userId), await phoneFor(fx.A.userId)];
    const results = await onBatch(w, phones.map(p => () => activate(p.access, 'pick', w.batchId)));
    expect(results.map(answer)).toEqual([[200, undefined], [409, 'PHONE_TASK_ON_OTHER_PHONE']]);
    expect(answer(await scanAs(phones[1].access, w))).toEqual([409, 'PHONE_TASK_NOT_ACTIVE']);
    expect((await scanAs(phones[0].access, w)).status).toBe(201);
    expect(await scans(w)).toHaveLength(1);
  });

  it('repeating an activation whose answer was lost changes nothing', async () => {
    const w = await pick();
    const phone = await phoneFor(fx.A.userId);
    const results = await onBatch(w, [() => activate(phone.access, 'pick', w.batchId), () => activate(phone.access, 'pick', w.batchId)]);
    expect(results.map(r => r.status)).toEqual([200, 200]);
    expect(results[1].body).toEqual(results[0].body);
    expect(await holds(w.batchId)).toHaveLength(1);
    expect(await auditRows(fx.shop.shopId, w.batchId, 'phone_task_activated')).toHaveLength(1);
  });

  it('Pick: activation racing the same computer scan applies it once in either order', async () => {
    for (const computerFirst of [true, false]) {
      const w = await pick();
      const phone = await phoneFor(fx.A.userId);
      const [a, c] = [() => activate(phone.access, 'pick', w.batchId), () => scanAs(fx.A.token, w)];
      const results = await onBatch(w, computerFirst ? [c, a] : [a, c]);
      const [handoff, computer] = computerFirst ? [results[1], results[0]] : results;
      expect(handoff.status).toBe(200);
      if (computerFirst) expect(computer.status).toBe(201);
      else expect(answer(computer)).toEqual([409, 'TASK_ON_PHONE']);
      expect(answer(await scanAs(phone.access, w))).toEqual(computerFirst ? [409, 'PICK_SCAN_ALREADY_RECORDED'] : [201, undefined]);
      expect(await scans(w)).toHaveLength(1);
    }
  });

  it('Count: activation racing a computer count applies it once in either order', async () => {
    for (const computerFirst of [true, false]) {
      const w = await count();
      const phone = await phoneFor(fx.A.userId);
      const [a, c] = [() => activate(phone.access, 'count', w.taskId), () => countAs(fx.A.token, w, operation(w))];
      const results = await queued('inventory_recount_tasks', 'recount_task_id', w.taskId, computerFirst ? [c, a] : [a, c]);
      const [handoff, computer] = computerFirst ? [results[1], results[0]] : results;
      expect(handoff.status).toBe(200);
      if (computerFirst) expect(computer.status).toBe(200);
      else expect(answer(computer)).toEqual([409, 'TASK_ON_PHONE']);
      expect((await countState(w)).receipts).toHaveLength(computerFirst ? 1 : 0);
    }
  });
});

describe('R14 and R15 taking a task back', () => {
  ownShop();
  it('Pick: keeps committed progress, fences the phone at once, and a late write has no effect', async () => {
    const w = await pick();
    const phone = await phoneFor(fx.A.userId);
    await active(phone, 'pick', w.batchId);
    // The phone's scan is already in line: it commits, then the computer takes over.
    const [kept, taken, late] = await onBatch(w, [() => scanAs(phone.access, w), () => takeBack(fx.A.token, 'pick', w.batchId),
      () => shortPick(phone.access, w.batchId, w.allocations[1], w.generation)]);
    expect([kept.status, taken.status, taken.body]).toEqual([201, 200, { taken: true }]);
    expect(answer(late)).toEqual([409, 'PHONE_TASK_NOT_ACTIVE']);
    const state = await evidence(fx.shop.shopId, w.batchId);
    expect([state.scans.length, state.exceptions.length]).toEqual([1, 0]);

    // R15: the phone repeats a scan it never got an answer for. It is not applied twice, and both can see it was recorded.
    expect(answer(await scanAs(phone.access, w))).toEqual([409, 'PHONE_TASK_NOT_ACTIVE']);
    const a = w.allocations[0];
    for (const token of [phone.access, fx.A.token]) {
      const read = await send('get', `${WMS}/batch/${w.batchId}/pick-session`, token).set('X-Pick-Claim-Generation', w.generation)
        .query({ operation_type: 'pick', reservation_allocation_id: a.allocation_id, lasyncro_line_item_id: a.lasyncro_line_item_id });
      expect(read.body.outcome).toMatchObject({ status: 'recorded', scan_id: kept.body.scan_id });
    }
    expect(answer(await scanAs(fx.A.token, w))).toEqual([409, 'PICK_SCAN_ALREADY_RECORDED']);
    expect(await evidence(fx.shop.shopId, w.batchId)).toEqual(state);
    expect(await batchRow(fx.shop.shopId, w.batchId)).toMatchObject({ status: 'picking', picked_by: fx.A.userId, pick_claim_generation: w.generation });

    expect((await scanAs(fx.A.token, w, 1)).status).toBe(201);
    expect((await takeBack(fx.A.token, 'pick', w.batchId)).body).toEqual({ taken: false });
    expect(await auditRows(fx.shop.shopId, w.batchId, 'phone_task_taken_back')).toHaveLength(1);
  });

  it('Count: a retried committed count returns its one result; an unsaved one is refused and can be closed', async () => {
    const w = await count();
    const phone = await phoneFor(fx.A.userId, { type: 'task', taskType: 'count', taskId: w.taskId });
    await active(phone, 'count', w.taskId);
    const [saved, unsaved] = [operation(w), operation(w, 'count', 1)];
    expect((await countAs(phone.access, w, saved)).status).toBe(200);
    expect((await takeBack(fx.A.token, 'count', w.taskId)).body).toEqual({ taken: true });
    const before = await countState(w);
    expect((await countAs(phone.access, w, saved)).status).toBe(200);
    expect((await outcome(phone.access, w, saved)).body.status).toBe('recorded');
    expect(answer(await countAs(phone.access, w, unsaved))).toEqual([409, 'PHONE_TASK_NOT_ACTIVE']);
    expect((await outcome(phone.access, w, unsaved)).body.status).toBe('unresolved');
    expect(await countState(w)).toEqual(before);
    const { line, ...rest } = unsaved;
    const closed = await send('post', `${WMS}/recount-tasks/${w.taskId}/operations/${unsaved.operation_id}/resolve`, phone.access)
      .send({ ...rest, task_id: w.taskId, payload: { line_id: line, ...rest.payload } });
    expect([closed.status, closed.body.status]).toEqual([200, 'not_committed']);
    expect((await countAs(fx.A.token, w, operation(w, 'count', 1))).status).toBe(200);
  });

  it('a late activation from the same phone cannot undo a take back; a newly started phone can continue', async () => {
    const w = await pick();
    const phone = await phoneFor(fx.A.userId);
    await active(phone, 'pick', w.batchId);
    expect((await takeBack(fx.A.token, 'pick', w.batchId)).status).toBe(200);
    expect(answer(await activate(phone.access, 'pick', w.batchId))).toEqual([409, 'PHONE_TASK_MOVED']);
    expect((await scanAs(fx.A.token, w)).status).toBe(201);
    const next = await phoneFor(fx.A.userId);
    await active(next, 'pick', w.batchId);
    expect((await scanAs(next.access, w, 1)).status).toBe(201);
    expect(answer(await scanAs(phone.access, w, 1))).toEqual([409, 'PHONE_TASK_NOT_ACTIVE']);
  });

  it('only the worker or someone who may reassign the task can take it back or see where it is', async () => {
    const [w, c] = [await pick(), await count()];
    const phone = await phoneFor(fx.A.userId);
    await active(phone, 'pick', w.batchId); await active(phone, 'count', c.taskId);
    const elsewhere = await createMemberElsewhere();
    for (const [kind, id] of [['pick', w.batchId], ['count', c.taskId]] as const) {
      expect(answer(await takeBack(fx.B.token, kind, id))).toEqual([403, 'ACTION_FORBIDDEN']);
      expect(answer(await onPhone(fx.B.token, kind, id))).toEqual([403, 'ACTION_FORBIDDEN']);
      expect(answer(await takeBack(elsewhere, kind, id))).toEqual([404, 'PHONE_TASK_NOT_FOUND']);
      const shown = await onPhone(fx.A.token, kind, id);
      expect(shown.body).toMatchObject({ onPhone: true, signedIn: true });
      expect(new Date(shown.body.lastActiveAt).getTime()).toBe((await session(phone.id)).last_activity_at.getTime());
      expect((await takeBack(fx.shop.ownerToken, kind, id)).body).toEqual({ taken: true });
      expect((await onPhone(fx.A.token, kind, id)).body).toEqual({ onPhone: false });
    }
  });
});
const createMemberElsewhere = async () => (await fixture()).shop.ownerToken;

describe('R17 finishing', () => {
  ownShop();
  it('Pick: ends a one-task session, whose lost answer still says the task was completed', async () => {
    const w = await pick();
    const phone = await phoneFor(fx.A.userId, { type: 'task', taskType: 'pick', taskId: w.batchId });
    await active(phone, 'pick', w.batchId);
    for (const n of w.allocations.keys()) expect((await scanAs(phone.access, w, n)).status).toBe(201);
    expect((await complete(phone.access, w.batchId, w.generation)).status).toBe(200);
    expect((await batchRow(fx.shop.shopId, w.batchId)).status).toBe('pick_complete');
    expect(await holds(w.batchId)).toMatchObject([{ release_reason: 'completed' }]);
    expect(answer(await complete(phone.access, w.batchId, w.generation))).toEqual([401, 'PHONE_SESSION_ENDED']);
    const ended = await refresh(phone);
    expect([ended.status, ended.body]).toEqual([401, { error: 'PHONE_SESSION_ENDED', reason: 'task_completed' }]);
    expect(await admin('refresh_tokens').where({ session_id: phone.id, revoked_at: null })).toEqual([]);
  });

  it('Count: ends a one-task session; an all-work session goes on to the next task', async () => {
    const single = await count(fx.A, {}, 1);
    const one = await phoneFor(fx.A.userId, { type: 'task', taskType: 'count', taskId: single.taskId });
    const all = await phoneFor(fx.A.userId);
    const [first, second] = [await count(fx.A, {}, 1), await pick()];
    for (const [phone, w] of [[one, single], [all, first]] as const) {
      await active(phone, 'count', w.taskId);
      expect((await countAs(phone.access, w, operation(w))).status).toBe(200);
      const finish = operation(w, 'finish');
      expect((await countAs(phone.access, w, finish)).body).toEqual({ finished: true });
      expect((await countAs(phone.access, w, finish)).status).toBe(phone === one ? 401 : 200);
      expect(await holds(w.taskId)).toMatchObject([{ release_reason: 'completed' }]);
    }
    expect([(await session(one.id)).end_reason, (await session(all.id)).ended_at]).toEqual(['task_completed', null]);
    await active(all, 'pick', second.batchId);
    expect((await scanAs(all.access, second)).status).toBe(201);
  });

  it('a finish that is refused ends nothing', async () => {
    const w = await count();
    const phone = await phoneFor(fx.A.userId, { type: 'task', taskType: 'count', taskId: w.taskId });
    await active(phone, 'count', w.taskId);
    expect((await countAs(phone.access, w, operation(w, 'finish'))).status).toBe(409);
    expect((await countAs(phone.access, w, operation(w))).status).toBe(200);
  });
});

describe('time limits, revocation and ownership changes', () => {
  ownShop();
  it('only saved work extends the idle limit', async () => {
    const [w, c] = [await pick(), await count()];
    const phone = await phoneFor(fx.A.userId);
    await active(phone, 'pick', w.batchId); await active(phone, 'count', c.taskId);
    const idle = async () => Number((await admin('phone_sessions').where({ id: phone.id })
      .first(admin.raw('EXTRACT(EPOCH FROM now() - last_activity_at) AS s'))).s);
    const saved = operation(c);
    for (const [work, status, extends_] of [
      [() => scanAs(phone.access, w), 201, true], [() => scanAs(phone.access, w), 409, false],
      [() => countAs(phone.access, c, saved), 200, true], [() => countAs(phone.access, c, saved), 200, false],
      [() => send('get', `${WMS}/batch/${w.batchId}/line-items`, phone.access), 200, false],
      [() => send('get', `${WMS}/recount-tasks/${c.taskId}/lines`, phone.access), 200, false],
    ] as Array<[() => PromiseLike<Res>, number, boolean]>) {
      await idleFor(phone.id, 1700);
      expect((await work()).status).toBe(status);
      if (extends_) expect(await idle()).toBeLessThan(60); else expect(await idle()).toBeGreaterThan(1600);
    }
  });

  it('an idle phone can write nothing, and the task stays put until someone takes it back', async () => {
    const w = await pick();
    const phone = await phoneFor(fx.A.userId);
    await active(phone, 'pick', w.batchId);
    await idleFor(phone.id, 1800);
    expect(answer(await scanAs(phone.access, w))).toEqual([401, 'PHONE_SESSION_ENDED']);
    expect(answer(await scanAs(fx.A.token, w))).toEqual([409, 'TASK_ON_PHONE']);
    expect((await onPhone(fx.A.token, 'pick', w.batchId)).body).toMatchObject({ onPhone: true, signedIn: false });
    expect((await takeBack(fx.A.token, 'pick', w.batchId)).body).toEqual({ taken: true });
    expect((await scanAs(fx.A.token, w)).status).toBe(201);
  });

  it('a write already in line is refused when the phone is stopped or the worker is removed first', async () => {
    for (const stop of ['ended', 'removed']) {
      const worker = await createMember(fx.shop.shopId, `s22-${stop}`);
      const w = await pick(worker);
      const phone = await phoneFor(worker.userId);
      await active(phone, 'pick', w.batchId);
      const [late] = await onBatch(w, [() => scanAs(phone.access, w)], async () => {
        if (stop === 'ended') expect((await send('post', `${PHONE}/sessions/${phone.id}/end`, fx.shop.ownerToken)).status).toBe(200);
        else await withTenant(fx.shop.shopId, trx => trx('shop_memberships').where({ user_id: worker.userId }).update({ revoked_at: new Date() }));
      });
      expect(answer(late)).toEqual([401, 'PHONE_SESSION_ENDED']);
      expect(await scans(w)).toHaveLength(0);
    }
  });

  it('a refresh meeting a phone write on the worker does not deadlock, whichever comes first', async () => {
    for (const refreshFirst of [true, false]) {
      const w = await count();
      const phone = await phoneFor(fx.A.userId);
      await active(phone, 'count', w.taskId);
      const [write, renew] = [() => countAs(phone.access, w, operation(w)), () => refresh(phone)];
      const results = await queued('users', 'id', fx.A.userId, refreshFirst ? [renew, write] : [write, renew]);
      expect(results.map(r => r.status)).toEqual([200, 200]);
      expect((await countState(w)).receipts).toHaveLength(1);
    }
  });

  it('reassigning a Count or taking over an idle Pick ends the phone\'s hold; the new owner works on a computer', async () => {
    const [w, c] = [await pick(), await count()];
    const phone = await phoneFor(fx.A.userId);
    await active(phone, 'pick', w.batchId); await active(phone, 'count', c.taskId);
    const moved = await send('post', `${WMS}/recount-tasks/${c.taskId.replace(/-/g, '')}/reassign`, fx.shop.ownerToken).send({ target_user_id: fx.B.userId });
    expect(moved.status).toBe(200);
    await ageBatch(fx.shop.shopId, w.batchId, { idleMinutes: 45 });
    expect((await assign(fx.shop.ownerToken, w.batchId, fx.B.userId)).status).toBe(200);
    expect(answer(await scanAs(fx.A.token, w))).toEqual([409, 'TASK_ON_PHONE']);
    const taken = await claim(fx.B.token, w.batchId);
    expect(taken.status).toBe(200);
    for (const id of [w.batchId, c.taskId]) expect(await holds(id)).toMatchObject([{ release_reason: 'owner_changed' }]);
    expect((await scanAs(phone.access, w)).status).toBe(409);
    expect((await countAs(phone.access, c, operation(c))).status).toBe(409);
    expect((await scanAs(fx.B.token, { ...w, generation: taken.body.pick_claim_generation })).status).toBe(201);
    expect((await countAs(fx.B.token, { ...c, generation: moved.body.task.new_claim_generation }, operation({ ...c, generation: moved.body.task.new_claim_generation }))).status).toBe(200);
  });
});

describe('orders leaving a Pick that is on a phone', () => {
  ownShop();
  beforeAll(() => withTenant(fx.shop.shopId, trx => trx('shop_wms_settings').where({ shop_id: fx.shop.shopId })
    .update({ problem_bin_location: `WH-${fx.shop.shopId}-PROBLEM` })));

  const orderIds = (w: PickWork) => [...new Set<string>(w.allocations.map((a: any) => a.lasyncro_order_id))];
  const lineOf = (w: PickWork, orderId: string) => w.allocations.findIndex((a: any) => a.lasyncro_order_id === orderId);
  /** The real orders/cancelled handler, in the transaction the projection engine gives it. */
  const inProjection = <T>(work: (trx: any) => Promise<T>) => runWithTenantContext(fx.shop.shopId, () => db.transaction(async trx => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx.raw(`SET LOCAL "app.current_tenant" = '${Number(fx.shop.shopId)}'`);
    return work(trx);
  }));
  async function cancelOrder(orderId: string) {
    const { external_order_id: id } = await admin('external_order_identity_map').where({ lasyncro_order_id: orderId }).first();
    const at = new Date();
    await inProjection(trx => handleOrdersCancelled({ domainEvent: { shop_id: fx.shop.shopId, event_type: 'orders/cancelled',
      event_payload: { id, cancelled_at: at.toISOString() } }, domain_event_id: 0, canonicalEventTime: at, trx }));
  }
  /** What cancelling did to stock and Problem Center, without the IDs and times that differ between batches. */
  async function effects(w: PickWork) {
    const ids = w.allocations.map((a: any) => a.allocation_id);
    const rows = await Promise.all([
      admin('inventory_movements').where({ shop_id: fx.shop.shopId }).whereIn('reference_id', ids).select('movement_type', 'quantity_delta'),
      admin('problem_center_tasks').where({ shop_id: fx.shop.shopId }).whereIn('source_exception_id', orderIds(w)).select('exception_type', 'quantity', 'status'),
      admin('order_line_item_warehouse_status').whereIn('lasyncro_order_id', orderIds(w)).select('status'),
      admin('pick_reservation_allocations').where({ pick_batch_id: w.batchId }).select('quantity'),
    ]);
    return rows.map(group => group.map((r: any) => JSON.stringify(r)).sort());
  }
  const reserved = async () => (await admin('inventory_truth').where({ shop_id: fx.shop.shopId })
    .orderBy(['lasyncro_variant_id', 'location_code'])).map((r: any) => [Number(r.reserved_quantity), Number(r.available_quantity) + Number(r.reserved_quantity)]);

  it('one-task session: a partial cancellation keeps the phone working; the last one ends the hold and the session', async () => {
    const before = await reserved();
    const w = await pick();
    const [first, last] = orderIds(w);
    const phone = await phoneFor(fx.A.userId, { type: 'task', taskType: 'pick', taskId: w.batchId });
    await active(phone, 'pick', w.batchId);

    await cancelOrder(first);
    expect((await batchRow(fx.shop.shopId, w.batchId)).status).toBe('picking');
    expect(await holds(w.batchId)).toMatchObject([{ phone_session_id: phone.id, released_at: null }]);
    expect(answer(await scanAs(fx.A.token, w, lineOf(w, last)))).toEqual([409, 'TASK_ON_PHONE']);
    expect((await scanAs(phone.access, w, lineOf(w, last))).status).toBe(201);
    expect((await session(phone.id)).ended_at).toBeNull();

    await cancelOrder(last);
    expect((await batchRow(fx.shop.shopId, w.batchId)).status).toBe('cancelled');
    expect(await holds(w.batchId)).toMatchObject([{ phone_session_id: phone.id, release_reason: 'task_cancelled' }]);
    expect((await session(phone.id)).end_reason).toBe('task_cancelled');
    expect(await admin('refresh_tokens').where({ session_id: phone.id, revoked_at: null })).toEqual([]);
    expect(answer(await scanAs(phone.access, w))).toEqual([401, 'PHONE_SESSION_ENDED']);
    const ended = await refresh(phone);
    expect([ended.status, ended.body]).toEqual([401, { error: 'PHONE_SESSION_ENDED', reason: 'task_cancelled' }]);

    // The same steps on a computer: the phone changed nothing about stock, and a replay changes nothing at all.
    const twin = await pick();
    const [twinFirst, twinLast] = orderIds(twin).sort((a, b) =>
      Number(twin.allocations[lineOf(twin, b)].lasyncro_variant_id === w.allocations[lineOf(w, first)].lasyncro_variant_id)
      - Number(twin.allocations[lineOf(twin, a)].lasyncro_variant_id === w.allocations[lineOf(w, first)].lasyncro_variant_id));
    await cancelOrder(twinFirst);
    expect((await scanAs(fx.A.token, twin, lineOf(twin, twinLast))).status).toBe(201);
    await cancelOrder(twinLast);
    const result = await effects(w);
    expect(result[1]).toHaveLength(1);
    expect(result).toEqual(await effects(twin));
    const settled = [await holds(w.batchId), await session(phone.id), await reserved()];
    await cancelOrder(last);
    expect([await holds(w.batchId), await session(phone.id), await reserved()]).toEqual(settled);
    expect(await effects(w)).toEqual(result);
    expect((await reserved()).map(r => r[0])).toEqual(before.map(r => r[0]));
  });

  it('all-work session: stays signed in, learns the task was cancelled, and keeps its other work', async () => {
    const [w, other] = [await pick(), await count()];
    const phone = await phoneFor(fx.A.userId);
    await active(phone, 'pick', w.batchId);
    await active(phone, 'count', other.taskId);
    for (const id of orderIds(w)) await cancelOrder(id);
    expect(await holds(w.batchId)).toMatchObject([{ release_reason: 'task_cancelled' }]);
    expect(await holds(other.taskId)).toMatchObject([{ released_at: null }]);
    expect((await session(phone.id)).ended_at).toBeNull();

    const read = await send('get', `${WMS}/batch/${w.batchId}/pick-session`, phone.access).set('X-Pick-Claim-Generation', w.generation);
    expect([read.status, read.body]).toMatchObject([409, { code: 'PICK_BATCH_NOT_PICKING', status: 'cancelled' }]);
    expect((await scanAs(phone.access, w)).status).toBe(409);
    expect(answer(await activate(phone.access, 'pick', w.batchId))).toEqual([409, 'PHONE_TASK_NOT_YOURS']);
    expect((await onPhone(fx.A.token, 'pick', w.batchId)).body).toEqual({ onPhone: false });
    expect(await scans(w)).toHaveLength(0);

    expect((await send('get', `${PHONE}/session`, phone.access)).status).toBe(200);
    expect((await countAs(phone.access, other, operation(other))).status).toBe(200);
    const next = await pick();
    await active(phone, 'pick', next.batchId);
    expect((await scanAs(phone.access, next)).status).toBe(201);
  });

  it('the last order leaving through an amendment ends the hold too', async () => {
    const w = await pick();
    const phone = await phoneFor(fx.A.userId, { type: 'task', taskType: 'pick', taskId: w.batchId });
    await active(phone, 'pick', w.batchId);
    for (const id of orderIds(w)) expect(await inProjection(trx => releaseUnpickedAmendedOrder(trx, fx.shop.shopId, id))).toBe(true);
    expect((await batchRow(fx.shop.shopId, w.batchId)).status).toBe('cancelled');
    expect(await holds(w.batchId)).toMatchObject([{ release_reason: 'task_cancelled' }]);
    expect((await session(phone.id)).end_reason).toBe('task_cancelled');
  });

  it('the last cancellation racing a phone scan or refresh has one outcome in either order', async () => {
    const lastOrderLeft = async () => {
      const w = await pick();
      const [first, last] = orderIds(w);
      await cancelOrder(first);
      const phone = await phoneFor(fx.A.userId, { type: 'task', taskType: 'pick', taskId: w.batchId });
      await active(phone, 'pick', w.batchId);
      const cancel = () => cancelOrder(last).then(() => ({ status: 0, body: {} }) as Res);
      return { w, phone, cancel, scanLast: () => scanAs(phone.access, w, lineOf(w, last)) };
    };
    for (const phoneFirst of [true, false]) {
      const { w, cancel, scanLast } = await lastOrderLeft();
      const results = await onBatch(w, phoneFirst ? [scanLast, cancel] : [cancel, scanLast]);
      expect(results[phoneFirst ? 0 : 1].status).toBe(phoneFirst ? 201 : 409);
      expect(await scans(w)).toHaveLength(phoneFirst ? 1 : 0);
      expect((await effects(w))[1]).toHaveLength(phoneFirst ? 1 : 0);
      expect(await holds(w.batchId)).toMatchObject([{ release_reason: 'task_cancelled' }]);
    }
    for (const refreshFirst of [true, false]) {
      const { phone, cancel } = await lastOrderLeft();
      const results = await queued('users', 'id', fx.A.userId, refreshFirst ? [() => refresh(phone), cancel] : [cancel, () => refresh(phone)]);
      expect(results[refreshFirst ? 0 : 1].status).toBe(refreshFirst ? 200 : 401);
      expect((await session(phone.id)).end_reason).toBe('task_cancelled');
      expect(await admin('refresh_tokens').where({ session_id: phone.id, revoked_at: null })).toEqual([]);
    }
  });
});

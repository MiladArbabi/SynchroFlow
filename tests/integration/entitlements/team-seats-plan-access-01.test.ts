/**
 * PLAN-ACCESS-01 B4 — work seats after a plan change (N2). A member above the seat allowance keeps membership and
 * role, finishes work they had started and its next steps, and starts nothing new. Real routes, services, forced RLS
 * and disposable PostgreSQL. Races queue on a real row lock and prove the overlap; no sleeps as proof.
 */
import crypto from 'crypto';
import request from 'supertest';
import knexFactory from 'knex';
import db, { setTenantContext, withTenant } from '@lasyncro/backend-core/db.js';
import { issueAuthTokens } from 'api-src/api/auth/token.service';
import {
  app, assign, batchRow, claim, complete, createMember, evidence, fixture, release, scan, seedOrder, type Fx, type Member,
} from '../wms/pick-assign-sf-01.fixture';

jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('api-src/services/shopify/shopifyClient.service', () => ({
  createShopifyGraphQLClient: () => ({ request: jest.fn().mockRejectedValue(new Error('no provider call in this suite')) }),
}));
jest.setTimeout(240_000);
const admin = knexFactory({ client: 'pg', pool: { min: 0, max: 4 }, connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD } });
afterAll(async () => { await admin.destroy(); await db.destroy(); });

type Tier = 'starter' | 'core' | 'growth' | 'scale';
type Res = request.Response;
const call = (token: string, method: 'get' | 'post' | 'patch' | 'put', path: string, body?: object) => {
  const req = request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${token}`);
  return body ? req.send(body) : req;
};
const ok = (res: Res) => {
  if (res.status >= 300) throw new Error(`${res.request.method} ${res.request.url}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
const NO_SEAT = [403, 'WORK_SEAT_REQUIRED'];
const NO_SEAT_ASSIGNEE = [409, 'ASSIGNEE_SEAT_REQUIRED'];
const answer = (res: Res) => [res.status, res.body.code ?? res.body.error];

async function plan(fx: Fx, tier: Tier, over: object = {}) {
  await withTenant(fx.shop.shopId, async (trx) => {
    const row = { tier, status: 'active', trial_ends_at: null, current_period_end: null, extra_seats: 0,
      billing_provider: 'stripe', stripe_customer_id: 'cus_b4', ...over };
    if (await trx('shop_subscriptions').where({ shop_id: fx.shop.shopId }).first('id')) await trx('shop_subscriptions').where({ shop_id: fx.shop.shopId }).update(row);
    else await trx('shop_subscriptions').insert({ shop_id: fx.shop.shopId, ...row });
  });
}
const memberships = (fx: Fx) => admin('shop_memberships').where({ shop_id: fx.shop.shopId }).orderBy('id')
  .select('id', 'user_id', 'role', 'revoked_at', 'created_at');
const choose = (fx: Fx, ids: unknown, token = fx.shop.ownerToken) => call(token, 'put', '/members/seats', { user_ids: ids });
async function seated(fx: Fx): Promise<number[]> {
  const { members } = ok(await call(fx.shop.ownerToken, 'get', '/members'));
  return members.filter((m: any) => m.role !== 'owner' && m.has_seat).map((m: any) => m.user_id).sort((a: number, b: number) => a - b);
}
const ids = (...members: Member[]) => members.map((m) => m.userId).sort((a, b) => a - b);

async function pickOf(fx: Fx, worker: Member) {
  const { batchId, allocations } = await release(fx);
  const generation = ok(await claim(worker.token, batchId)).pick_claim_generation as string;
  return { batchId, allocations, generation };
}
async function finishPick(worker: Member, w: Awaited<ReturnType<typeof pickOf>>) {
  for (const a of w.allocations) ok(await scan(worker.token, w.batchId, a, w.generation));
  ok(await complete(worker.token, w.batchId, w.generation));
}
const ordersOf = async (batchId: string): Promise<string[]> =>
  (await admin('pick_batch_orders').where({ pick_batch_id: batchId }).orderBy('lasyncro_order_id').pluck('lasyncro_order_id'));
const openPack = (token: string, batchId: string, orderId: string) => call(token, 'post', `/wms/batch/${batchId}/pack/orders/${orderId}/open`, {});

async function countTask(fx: Fx, over: object = {}) {
  const shop_id = fx.shop.shopId;
  return withTenant(shop_id, async (trx) => {
    const warehouse = await trx('warehouses').where({ shop_id }).first('warehouse_id', 'root_location_code');
    const [task] = await trx('inventory_recount_tasks').insert({ shop_id, warehouse_id: warehouse.warehouse_id,
      label: `CNT-B4-${crypto.randomBytes(4).toString('hex')}`, scope: 'location', status: 'dispatched', blind: true,
      created_by: fx.shop.ownerId, ...over }).returning('recount_task_id');
    const [line] = await trx('inventory_recount_lines').insert({ shop_id, recount_task_id: task.recount_task_id,
      lasyncro_variant_id: fx.variants[0].lasyncro_variant_id, location_code: warehouse.root_location_code, expected_quantity: 5 }).returning('recount_line_id');
    return { taskId: task.recount_task_id as string, lineId: line.recount_line_id as string };
  });
}
const claimCount = (token: string, taskId: string) =>
  call(token, 'post', `/wms/recount-tasks/${taskId}/claim`, { operation_id: crypto.randomUUID(), claim_generation: null });
const countRow = (taskId: string) => admin('inventory_recount_tasks').where({ recount_task_id: taskId }).first();

async function stowTask(fx: Fx, over: object = {}) {
  const { root_location_code } = await admin('warehouses').where({ shop_id: fx.shop.shopId }).first('root_location_code');
  const id = crypto.randomUUID();
  await withTenant(fx.shop.shopId, (trx) => trx('stow_tasks').insert({ stow_task_id: id, shop_id: fx.shop.shopId,
    lasyncro_variant_id: fx.variants[0].lasyncro_variant_id, quantity: 1, status: 'pending', trigger: 'return_restock', location_code: root_location_code, ...over }));
  return id;
}
const claimStow = (token: string, id: string) => call(token, 'post', `/wms/stow-tasks/${id}/claim`, {});
const stowRow = (id: string) => admin('stow_tasks').where({ stow_task_id: id }).first();

async function returnJob(fx: Fx, worker: Member | null) {
  const order = await seedOrder(fx.shop.shopId, fx.variants[0], 1), barcode = `LSO-${crypto.randomBytes(6).toString('hex')}`;
  const code = `B4${crypto.randomBytes(5).toString('hex')}`;
  await withTenant(fx.shop.shopId, async (trx) => {
    const v = fx.variants[0], now = new Date();
    await trx('orders').where({ lasyncro_order_id: order }).update({ wms_barcode: barcode });
    await trx('variants').where({ shop_id: fx.shop.shopId, lasyncro_variant_id: v.lasyncro_variant_id }).update({ barcode: code });
    await trx('order_revenue_units').insert({ lasyncro_revenue_unit_id: crypto.randomUUID(), lasyncro_order_id: order,
      lasyncro_product_id: v.lasyncro_product_id, lasyncro_variant_id: v.lasyncro_variant_id, title: 'B4 sale', quantity: 1,
      fulfilled_quantity: 1, unit_price: '10.00', line_total: '10.00', estimated_unit_cost: '4.00' });
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_warehouse_status').insert({ lasyncro_order_id: order, status: 'shipped', packed_at: now, shipped_at: now }).onConflict('lasyncro_order_id').merge();
  });
  const scanIt = (token: string) => call(token, 'post', '/modules/returns/scan', { scanned_value: barcode });
  const jobId = worker ? ok(await scanIt(worker.token)).returnJobId as string : null;
  return { order, code, scanIt, jobId };
}

let ip = 0;
async function phoneFor(fx: Fx, worker: Member): Promise<string> {
  const { accessToken } = await issueAuthTokens({ userId: worker.userId, shopId: fx.shop.shopId, actorType: 'shop_user', authProvider: 'password',
    shopRoles: ['operator'], scopes: [], tokenVersion: 1 });
  const post = (path: string) => { ip += 1; return request(app).post(`/api/v1/phone${path}`).set('X-Forwarded-For', `10.144.0.${ip}`); };
  const issued = await post('/codes').set('Authorization', `Bearer ${accessToken}`).send({ scope: { type: 'all' } });
  expect(issued.status).toBe(201);
  const started = await post('/sessions/start').send({ code: issued.body.code, requestKey: crypto.randomBytes(32).toString('base64url') });
  expect(started.status).toBe(201);
  return started.body.accessToken;
}

/** Hold the change open until PostgreSQL confirms the competing request is blocked. */
async function duringChange(change: (trx: import('knex').Knex.Transaction) => Promise<unknown>, fire: () => PromiseLike<Res>): Promise<Res> {
  const trx = await admin.transaction();
  let pending: Promise<Res>;
  try {
    await change(trx);
    const { rows: [{ pid }] } = await trx.raw('SELECT pg_backend_pid() AS pid');
    pending = Promise.resolve(fire());
    let waiting = 0;
    for (let i = 0; i < 400 && waiting < 1; i++) {
      waiting = (await admin.raw('SELECT count(*)::int AS n FROM pg_stat_activity WHERE ? = ANY(pg_blocking_pids(pid))', [pid])).rows[0].n;
      if (waiting < 1) await new Promise((r) => setTimeout(r, 25));
    }
    expect(waiting).toBe(1);
  } finally { await trx.commit(); }
  return pending;
}

const duringPlanChange = (fx: Fx, change: object, fire: () => PromiseLike<Res>) =>
  duringChange(async (trx) => trx('shop_subscriptions').where({ shop_id: fx.shop.shopId }).update(change), fire);

describe('downgrade to Basic with work open', () => {
  let fx: Fx, own: Awaited<ReturnType<typeof pickOf>>, before: unknown;
  beforeAll(async () => {
    fx = await fixture();
    await plan(fx, 'growth');
    own = await pickOf(fx, fx.A);
    ok(await scan(fx.A.token, own.batchId, own.allocations[0], own.generation));
    before = await memberships(fx);
    await plan(fx, 'starter');
  });

  it('keeps every membership and role, and shows who has a work seat', async () => {
    expect(await memberships(fx)).toEqual(before);
    const body = ok(await call(fx.shop.ownerToken, 'get', '/members'));
    expect(body.members).toHaveLength(4);
    expect(body.members.find((m: any) => m.role === 'owner')).toMatchObject({ has_seat: true });
    expect(await seated(fx)).toEqual([]);
    expect(body.seat_capacity).toMatchObject({ tier: 'starter', current: 3, limit: 0 });
  });

  it('refuses new picks to members without a seat, also when assigned earlier, and changes nothing', async () => {
    const { batchId } = await release(fx);
    await withTenant(fx.shop.shopId, (trx) => trx('pick_batches').where({ pick_batch_id: batchId })
      .update({ assigned_operator_id: fx.B.userId, pick_assigned_at: new Date() }));
    const row = await batchRow(fx.shop.shopId, batchId), was = await evidence(fx.shop.shopId, batchId);
    for (const m of [fx.A, fx.B, fx.C]) {
      const res = await claim(m.token, batchId);
      expect(res.status).toBeGreaterThanOrEqual(400);
      if (m === fx.B) {
        expect(answer(res)).toEqual(NO_SEAT);
        // Screens show `error` as it is: it must be the sentence, never the code.
        expect(res.body.error).toBe('You need a work seat to start new work. You can finish work already started.');
      }
    }
    expect(await batchRow(fx.shop.shopId, batchId)).toEqual(row);
    expect(await evidence(fx.shop.shopId, batchId)).toEqual(was);
    const refused = await assign(fx.shop.ownerToken, batchId, fx.C.userId);
    expect(answer(refused)).toEqual(NO_SEAT_ASSIGNEE);
    expect(refused.body.error).toBe('This person has no seat on the current plan, so they cannot be given new work.');
    // The owner always works.
    ok(await assign(fx.shop.ownerToken, batchId, null));
    expect((await claim(fx.shop.ownerToken, batchId)).status).toBe(200);
  });

  it('lets the picker resume, finish the pick and pack exactly those orders', async () => {
    expect(ok(await claim(fx.A.token, own.batchId)).pick_claim_generation).toBe(own.generation);
    ok(await scan(fx.A.token, own.batchId, own.allocations[1], own.generation));
    for (const a of own.allocations.slice(2)) ok(await scan(fx.A.token, own.batchId, a, own.generation));
    ok(await complete(fx.A.token, own.batchId, own.generation));
    const [first, second] = await ordersOf(own.batchId);
    // Another member without a seat did not start this work.
    expect(answer(await openPack(fx.B.token, own.batchId, first))).toEqual(NO_SEAT);
    expect(await admin('pack_order_sessions').where({ lasyncro_order_id: first })).toEqual([]);
    for (const order of [first, second]) ok(await openPack(fx.A.token, own.batchId, order));
    expect(await admin('pack_order_sessions').where({ pick_batch_id: own.batchId, status: 'active' }).pluck('operator_id')).toEqual([fx.A.userId, fx.A.userId]);
  });

  it('does not extend to orders someone else picked, nor to taking over another packer', async () => {
    const owner = { userId: fx.shop.ownerId, token: fx.shop.ownerToken };
    const w = await pickOf(fx, owner);
    await finishPick(owner, w);
    const [order] = await ordersOf(w.batchId);
    expect(answer(await openPack(fx.A.token, w.batchId, order))).toEqual(NO_SEAT);
    const session = ok(await openPack(owner.token, w.batchId, order)).pack_session;
    await admin('pack_order_sessions').where({ id: session.id }).update({ last_activity_at: admin.raw(`now() - interval '1 day'`) });
    expect(answer(await call(fx.C.token, 'post', `/wms/batch/${w.batchId}/pack/orders/${order}/takeover`, { expected_session_id: session.id }))).toEqual(NO_SEAT);
    expect(await admin('pack_order_sessions').where({ lasyncro_order_id: order })).toHaveLength(1);
  });

  it('an administrator without a seat cannot start work for the shop; the role is unchanged', async () => {
    const boss = await createMember(fx.shop.shopId, 'boss', 'admin');
    const root = (await admin('warehouses').where({ shop_id: fx.shop.shopId }).first('root_location_code')).root_location_code;
    const batches = await admin('pick_batches').where({ shop_id: fx.shop.shopId }).count('* as n');
    expect(answer(await call(boss.token, 'post', '/wms/batch/release', {}))).toEqual(NO_SEAT);
    expect(answer(await call(boss.token, 'post', '/wms/recount-tasks', { scope: 'location', location_code: root }))).toEqual(NO_SEAT);
    expect(await admin('pick_batches').where({ shop_id: fx.shop.shopId }).count('* as n')).toEqual(batches);
    expect((await call(boss.token, 'get', '/members')).status).toBe(200);
  });
});

describe('counts, stowing and returns', () => {
  let fx: Fx;
  beforeAll(async () => { fx = await fixture(); await plan(fx, 'growth'); });

  it('finishes a started count and starts no other', async () => {
    await plan(fx, 'growth');
    const mine = await countTask(fx), other = await countTask(fx, { assigned_to: fx.A.userId });
    const generation = ok(await claimCount(fx.A.token, mine.taskId)).claim_generation;
    await plan(fx, 'starter');
    ok(await call(fx.A.token, 'post', `/wms/recount-tasks/${mine.taskId}/lines/${mine.lineId}/count`,
      { counted_quantity: 5, count_method: 'bin_quantity', scan_count: null, operation_id: crypto.randomUUID(), claim_generation: generation }));
    const row = await countRow(other.taskId);
    expect(answer(await claimCount(fx.A.token, other.taskId))).toEqual(NO_SEAT);
    expect(await countRow(other.taskId)).toEqual(row);
    const held = await countRow(mine.taskId);
    expect(answer(await call(fx.shop.ownerToken, 'post', `/wms/recount-tasks/${mine.taskId}/reassign`, { target_user_id: fx.B.userId }))).toEqual(NO_SEAT_ASSIGNEE);
    expect(await countRow(mine.taskId)).toEqual(held);
  });

  it('stows what the member received or returned, nothing else', async () => {
    await plan(fx, 'growth');
    const started = await stowTask(fx);
    ok(await claimStow(fx.A.token, started));
    const mine = await returnJob(fx, fx.A), theirs = await returnJob(fx, fx.B);
    await plan(fx, 'starter');

    ok(await claimStow(fx.A.token, started)); // resume
    const pool = await stowTask(fx, { assigned_operator_id: fx.A.userId });
    expect(answer(await claimStow(fx.A.token, pool))).toEqual(NO_SEAT);
    expect(await stowRow(pool)).toMatchObject({ status: 'pending', claimed_by: null });
    expect(answer(await call(fx.shop.ownerToken, 'patch', `/wms/stow-tasks/${pool}/assignment`, { assigned_operator_id: fx.B.userId }))).toEqual(NO_SEAT_ASSIGNEE);

    // The return in hand is inspected, and the restock it creates is stowed.
    const add = (token: string, job: typeof mine) => call(token, 'post', `/modules/returns/jobs/${job.jobId}/lines`,
      { scanned_value: job.code, quantity_received: 1, item_condition: 'resellable' });
    expect(answer(await add(fx.A.token, theirs))).toEqual(NO_SEAT);
    await admin('variants').where({ lasyncro_variant_id: fx.variants[0].lasyncro_variant_id }).update({ barcode: mine.code });
    ok(await add(fx.A.token, mine));
    const restock = await admin('stow_tasks').where({ shop_id: fx.shop.shopId, return_job_id: mine.jobId }).first();
    // A different return on the same order gives no right to this restock.
    await admin('return_jobs').where({ shop_id: fx.shop.shopId, return_job_id: theirs.jobId })
      .update({ lasyncro_order_id: mine.order });
    const { root_location_code } = await admin('warehouses').where({ shop_id: fx.shop.shopId }).first('root_location_code');
    await admin('stow_tasks').where({ stow_task_id: restock.stow_task_id }).update({ location_code: root_location_code });
    expect(answer(await claimStow(fx.B.token, restock.stow_task_id))).toEqual(NO_SEAT);
    expect(await stowRow(restock.stow_task_id)).toMatchObject({ status: 'pending', claimed_by: null });
    ok(await claimStow(fx.A.token, restock.stow_task_id));
    ok(await call(fx.A.token, 'post', `/modules/returns/jobs/${mine.jobId}/complete`, { return_reason: 'changed_mind' }));
  });

  it('refuses dispatch to an unseated member and direct creation of a return', async () => {
    await plan(fx, 'starter');
    const { shopId, ownerToken } = fx.shop;
    const { root_location_code } = await admin('warehouses').where({ shop_id: shopId }).first('root_location_code');
    const count = await call(ownerToken, 'post', '/wms/recount-tasks', {
      scope: 'location', location_code: root_location_code, assigned_to: fx.A.userId,
    });
    expect(answer(count)).toEqual(NO_SEAT_ASSIGNEE);
    const opening = await call(ownerToken, 'post', '/wms/opening-inventory/start', { assigned_to: fx.A.userId });
    expect(answer(opening)).toEqual(NO_SEAT_ASSIGNEE);
    const order = await seedOrder(shopId, fx.variants[0], 1);
    const job = await call(fx.A.token, 'post', '/modules/returns/jobs', {
      origin: 'undelivered_return', lasyncro_order_id: order, undelivered_reason: 'carrier_error',
    });
    expect(answer(job)).toEqual(NO_SEAT);
    expect(await admin('return_jobs').where({ shop_id: shopId, lasyncro_order_id: order })).toEqual([]);
  });

  it('starts no new return and resumes its own', async () => {
    await plan(fx, 'growth');
    const mine = await returnJob(fx, fx.A), fresh = await returnJob(fx, null);
    await plan(fx, 'starter');
    expect(answer(await fresh.scanIt(fx.A.token))).toEqual(NO_SEAT);
    expect(await admin('return_jobs').where({ lasyncro_order_id: fresh.order })).toEqual([]);
    expect(ok(await mine.scanIt(fx.A.token)).returnJobId).toBe(mine.jobId);
    ok(await fresh.scanIt(fx.shop.ownerToken));
  });
});

describe('a phone follows the same rule', () => {
  it('continues the pick in hand and starts nothing new', async () => {
    const fx = await fixture();
    await plan(fx, 'growth');
    const own = await pickOf(fx, fx.A);
    await plan(fx, 'starter');
    const phone = await phoneFor(fx, fx.A);
    ok(await request(app).post('/api/v1/phone/tasks/activate').set('Authorization', `Bearer ${phone}`).send({ taskType: 'pick', taskId: own.batchId }));
    // The device lock still decides which device works.
    expect(answer(await scan(fx.A.token, own.batchId, own.allocations[0], own.generation))).toEqual([409, 'TASK_ON_PHONE']);
    ok(await scan(phone, own.batchId, own.allocations[0], own.generation));
    const { batchId } = await release(fx);
    expect(answer(await claim(phone, batchId))).toEqual(NO_SEAT);
    expect(await batchRow(fx.shop.shopId, batchId)).toMatchObject({ status: 'pending', picked_by: null });
  });
});

describe('choosing who has a seat', () => {
  let fx: Fx, D: Member;
  beforeAll(async () => { fx = await fixture(); D = await createMember(fx.shop.shopId, 'op-d'); await plan(fx, 'core'); });

  it('longest-standing members hold the seats until the owner chooses', async () => {
    expect(await seated(fx)).toEqual(ids(fx.A, fx.B, fx.C));
    const { batchId } = await release(fx);
    expect(answer(await claim(D.token, batchId))).toEqual(NO_SEAT);
  });

  it('the owner moves a seat; work in hand stays with its worker and memberships stay', async () => {
    const own = await pickOf(fx, fx.A), before = await memberships(fx);
    ok(await choose(fx, ids(fx.B, fx.C, D)));
    expect(await seated(fx)).toEqual(ids(fx.B, fx.C, D));
    expect(await memberships(fx)).toEqual(before);
    await finishPick(fx.A, own);
    const { batchId } = await release(fx);
    expect(answer(await claim(fx.A.token, batchId))).toEqual(NO_SEAT);
    ok(await claim(D.token, batchId));
  });

  it('refuses a wrong choice whole', async () => {
    const other = await fixture();
    const was = await seated(fx);
    const cases: Array<[unknown, number, string]> = [
      [ids(fx.A, fx.B, fx.C, D), 409, 'SEAT_LIMIT_REACHED'], [[fx.A.userId, fx.shop.ownerId], 400, 'INVALID_SEAT_MEMBER'],
      [[other.A.userId], 400, 'INVALID_SEAT_MEMBER'], [[fx.A.userId, fx.A.userId], 400, 'INVALID_SEAT_SELECTION'],
      ['all', 400, 'INVALID_SEAT_SELECTION'], [['1; DROP'], 400, 'INVALID_SEAT_SELECTION'],
    ];
    for (const [value, status, code] of cases) expect(answer(await choose(fx, value))).toEqual([status, code]);
    const boss = await createMember(fx.shop.shopId, 'boss', 'admin');
    for (const token of [boss.token, D.token]) expect((await choose(fx, [fx.A.userId], token)).status).toBe(403);
    expect(await seated(fx)).toEqual(was);
    expect(await seated(other)).toEqual(expect.arrayContaining([]));
  });

  it('a claim waits for the owner moving the last seat and uses the committed choice', async () => {
    const { chooseWorkSeats } = await import('api-src/services/billing/workSeat.service');
    const { shopId } = fx.shop;
    ok(await choose(fx, ids(fx.A, fx.B, fx.C)));
    const { batchId } = await release(fx);
    const result = await duringChange(async (trx) => {
      await setTenantContext(trx, shopId);
      await chooseWorkSeats(trx, shopId, ids(fx.B, fx.C, D));
    }, () => claim(fx.A.token, batchId));
    expect(answer(result)).toEqual(NO_SEAT);
    expect(await batchRow(shopId, batchId)).toMatchObject({ status: 'pending', picked_by: null });
    ok(await claim(D.token, batchId));
  });

  it('two choices at once never seat more than the plan allows', async () => {
    const results = await Promise.all([choose(fx, ids(fx.A, fx.B, fx.C)), choose(fx, ids(fx.B, fx.C, D))]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect([ids(fx.A, fx.B, fx.C), ids(fx.B, fx.C, D)]).toContainEqual(await seated(fx));
  });

  it('a revoked member frees the seat; paid extra seats count; an upgrade seats everyone', async () => {
    ok(await choose(fx, ids(fx.A, fx.B, fx.C)));
    await plan(fx, 'core', { extra_seats: 2 });
    expect(await seated(fx)).toEqual(expect.arrayContaining([D.userId]));
    await plan(fx, 'core');
    expect(await seated(fx)).not.toContain(D.userId);
    await plan(fx, 'growth');
    expect(await seated(fx)).toHaveLength(5);
    const { batchId } = await release(fx);
    ok(await claim(D.token, batchId));
    await plan(fx, 'core');
    expect(await seated(fx)).toEqual(ids(fx.A, fx.B, fx.C)); // the earlier choice still stands
    expect((await request(app).delete(`/api/v1/members/${fx.A.userId}`).set('Authorization', `Bearer ${fx.shop.ownerToken}`)).status).toBeLessThan(300);
    expect(await seated(fx)).toEqual(ids(fx.B, fx.C, D));
  });
});

describe('plan changes at the same moment', () => {
  let fx: Fx;
  beforeAll(async () => { fx = await fixture(); });

  it('a trial ends at its exact time, without a worker', async () => {
    await plan(fx, 'growth', { status: 'trialing', trial_ends_at: new Date(Date.now() + 3_600_000) });
    expect(await seated(fx)).toHaveLength(3);
    const { batchId } = await release(fx);
    await plan(fx, 'growth', { status: 'trialing', trial_ends_at: new Date(Date.now() - 1) });
    expect(answer(await claim(fx.A.token, batchId))).toEqual(NO_SEAT);
  });

  it('a claim that meets a downgrade waits for it and is refused; an upgrade lets it through', async () => {
    await plan(fx, 'growth');
    const { batchId } = await release(fx);
    expect(answer(await duringPlanChange(fx, { tier: 'starter' }, () => claim(fx.A.token, batchId)))).toEqual(NO_SEAT);
    expect(await batchRow(fx.shop.shopId, batchId)).toMatchObject({ status: 'pending', picked_by: null });
    expect((await duringPlanChange(fx, { tier: 'growth' }, () => claim(fx.A.token, batchId))).status).toBe(200);
  });

  it('opening a pack during a downgrade is decided by the new plan', async () => {
    await plan(fx, 'growth');
    const w = await pickOf(fx, fx.A);
    await finishPick(fx.A, w);
    const [order] = await ordersOf(w.batchId);
    expect(answer(await duringPlanChange(fx, { tier: 'starter' }, () => openPack(fx.B.token, w.batchId, order)))).toEqual(NO_SEAT);
    ok(await openPack(fx.A.token, w.batchId, order));
  });

  it('a claim that came first is kept, and the downgrade waits for it', async () => {
    await plan(fx, 'growth');
    const { batchId } = await release(fx);
    const { claimPickBatch } = await import('api-src/services/wms/pickAssignment.service');
    let downgrade: Promise<unknown> | undefined;
    await withTenant(fx.shop.shopId, async (trx) => {
      await claimPickBatch(trx, { shopId: fx.shop.shopId, batchId, userId: fx.A.userId });
      const { rows: [{ pid }] } = await trx.raw('SELECT pg_backend_pid() AS pid');
      downgrade = admin('shop_subscriptions').where({ shop_id: fx.shop.shopId }).update({ tier: 'starter' }).then((n) => n);
      let waiting = 0;
      for (let i = 0; i < 400 && waiting < 1; i++) {
        waiting = (await admin.raw('SELECT count(*)::int AS n FROM pg_stat_activity WHERE ? = ANY(pg_blocking_pids(pid))', [pid])).rows[0].n;
        if (waiting < 1) await new Promise((r) => setTimeout(r, 25));
      }
      expect(waiting).toBe(1);
    });
    await downgrade;
    expect(await seated(fx)).toEqual([]);
    expect(await batchRow(fx.shop.shopId, batchId)).toMatchObject({ status: 'picking', picked_by: fx.A.userId });
    expect((await claim(fx.A.token, batchId)).status).toBe(200);
  });
});

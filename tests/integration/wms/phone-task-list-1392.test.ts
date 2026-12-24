/**
 * GH-1392 S2.3 — which tasks a phone can find. Run through scripts/ci/local-integration.sh.
 * The phone uses the existing Pick and Count lists (R11): a one-task session sees only its task, and an all-work session
 * sees only what its worker may do. Real createApp() boundary, forced RLS.
 */
import crypto from 'crypto';
import request from 'supertest';
import knexFactory from 'knex';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { issueAuthTokens } from 'api-src/api/auth/token.service';
import { app, claim, createMember, fixture, release, type Fx } from './pick-assign-sf-01.fixture';

jest.setTimeout(180_000);
const admin = knexFactory({ client: 'pg', pool: { min: 0, max: 2 }, connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD } });
const PHONE = '/api/v1/phone';
const WMS = '/api/v1/wms';
let fx: Fx;
let ip = 0;
const send = (method: 'get' | 'post', path: string, token?: string) => {
  ip += 1;
  const req = request(app)[method](path).set('X-Forwarded-For', `10.141.0.${ip}`);
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
};

const computer = async (userId: number, role: string) => (await issueAuthTokens({ userId, shopId: fx.shop.shopId,
  actorType: 'shop_user', authProvider: 'password', shopRoles: [role], scopes: [], tokenVersion: 1 })).accessToken;
async function phoneFor(userId: number, scope: object = { type: 'all' }, role = 'operator'): Promise<string> {
  const issued = await send('post', `${PHONE}/codes`, await computer(userId, role)).send({ scope });
  expect(issued.status).toBe(201);
  const started = await send('post', `${PHONE}/sessions/start`)
    .send({ code: issued.body.code, requestKey: crypto.randomBytes(32).toString('base64url') });
  expect(started.status).toBe(201);
  return started.body.accessToken;
}
async function count(over: object): Promise<string> {
  const shop_id = fx.shop.shopId;
  return withTenant(shop_id, async trx => {
    const warehouse = await trx('warehouses').where({ shop_id }).first('warehouse_id');
    const [task] = await trx('inventory_recount_tasks').insert({ shop_id, warehouse_id: warehouse.warehouse_id,
      label: `CNT-1392-${crypto.randomBytes(4).toString('hex')}`, scope: 'location', status: 'dispatched', blind: true,
      created_by: fx.shop.ownerId, ...over }).returning('recount_task_id');
    return task.recount_task_id as string;
  });
}
const claimedBy = (userId: number) => ({ status: 'claimed', claimed_by: userId, claimed_at: new Date(), claim_generation: crypto.randomUUID() });
const picks = async (token: string) => {
  const res = await send('get', `${WMS}/batches`, token);
  expect(res.status).toBe(200);
  return res.body.batches as Array<Record<string, any>>;
};
const counts = async (token: string, query = '') => {
  const res = await send('get', `${WMS}/recount-tasks${query}`, token);
  expect(res.status).toBe(200);
  return res.body.tasks as Array<Record<string, any>>;
};
const ids = (rows: Array<Record<string, any>>, key: string) => rows.map(row => row[key]).sort();

let work: { minePick: string; freePick: string; otherPick: string; givenAway: string;
  mineCount: string; freeCount: string; otherCount: string; opening: string };
beforeAll(async () => {
  fx = await fixture();
  const other = await createMember(fx.shop.shopId, 'phone-list-other');
  const [minePick, freePick, otherPick, givenAway] = [(await release(fx)).batchId, (await release(fx)).batchId,
    (await release(fx)).batchId, (await release(fx, other.userId)).batchId];
  expect((await claim(fx.A.token, minePick)).status).toBe(200);
  expect((await claim(other.token, otherPick)).status).toBe(200);
  const root = (await admin('warehouses').where({ shop_id: fx.shop.shopId }).first('root_location_code')).root_location_code;
  work = { minePick, freePick, otherPick, givenAway, mineCount: await count(claimedBy(fx.A.userId)), freeCount: await count({}),
    otherCount: await count(claimedBy(other.userId)),
    opening: await count({ ...claimedBy(fx.A.userId), purpose: 'opening_inventory', scope_location_code: root }) };
});
afterAll(async () => { await admin.destroy(); await db.destroy(); });

it('an all-work phone finds its worker\'s own and claimable work, never someone else\'s or opening inventory', async () => {
  const phone = await phoneFor(fx.A.userId);
  expect(ids(await picks(phone), 'pick_batch_id')).toEqual([work.minePick, work.freePick].sort());
  expect(ids(await counts(phone), 'recount_task_id')).toEqual([work.mineCount, work.freeCount].sort());
});

it('R11 a one-task phone finds only its task', async () => {
  const pick = await phoneFor(fx.A.userId, { type: 'task', taskType: 'pick', taskId: work.minePick });
  expect([ids(await picks(pick), 'pick_batch_id'), await counts(pick)]).toEqual([[work.minePick], []]);
  const counting = await phoneFor(fx.A.userId, { type: 'task', taskType: 'count', taskId: work.mineCount });
  expect([await picks(counting), ids(await counts(counting), 'recount_task_id')]).toEqual([[], [work.mineCount]]);
});

it('an owner\'s phone gets the worker view: no one else\'s tasks and no variance', async () => {
  const phone = await phoneFor(fx.shop.ownerId, { type: 'all' }, 'owner');
  expect(ids(await picks(phone), 'pick_batch_id')).toEqual([work.freePick]);
  const tasks = await counts(phone, '?status=dispatched,claimed,counting,manual_review,committed');
  expect(ids(tasks, 'recount_task_id')).toEqual([work.freeCount]);
  expect(tasks[0]).not.toHaveProperty('variance_count');
});

it('looking at the lists moves nothing, and computers still see the whole board', async () => {
  const phone = await phoneFor(fx.A.userId);
  await picks(phone); await counts(phone);
  expect(await admin('task_device_locks').where({ shop_id: fx.shop.shopId })).toEqual([]);
  const owner = await computer(fx.shop.ownerId, 'owner');
  expect(ids(await picks(owner), 'pick_batch_id')).toEqual([work.minePick, work.freePick, work.otherPick, work.givenAway].sort());
  expect(ids(await counts(owner), 'recount_task_id')).toEqual([work.mineCount, work.freeCount, work.otherCount, work.opening].sort());
  expect((await counts(owner))[0]).toHaveProperty('variance_count');
});

it('a phone reads each product\'s name as product_title, the field its Pick page shows', async () => {
  const res = await send('get', `${WMS}/batch/${work.minePick}/line-items`, await phoneFor(fx.A.userId));
  expect(res.status).toBe(200);
  const titles = (await admin('pick_reservation_allocations as a')
    .join('order_line_items as l', 'l.lasyncro_line_item_id', 'a.lasyncro_line_item_id')
    .join('products as p', 'p.lasyncro_product_id', 'l.lasyncro_product_id')
    .where({ 'a.shop_id': fx.shop.shopId, 'a.pick_batch_id': work.minePick }).select('p.title')).map(row => row.title);
  expect(titles.length).toBeGreaterThan(0);
  const lines = res.body.line_items as Array<Record<string, unknown>>;
  expect(lines.map(line => line.product_title).sort()).toEqual(titles.sort());
  for (const line of lines) expect(line).not.toHaveProperty('title');
});

it('other lists and previews stay closed to phones', async () => {
  const phone = await phoneFor(fx.A.userId);
  for (const path of ['recount-tasks/preview', 'stow-tasks', `batch/${work.freePick}/orders`, 'order-pool', 'batches/']) {
    const res = await send('get', `${WMS}/${path}`, phone);
    expect([path, res.status, res.body.error]).toEqual([path, 403, 'PHONE_ROUTE_FORBIDDEN']);
  }
});

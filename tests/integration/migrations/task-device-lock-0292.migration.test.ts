/** GH-1392 S2.2 — 0292 up/down and the narrow lock writes it gives the runtime role, enforced by the database itself. */
import crypto from 'crypto';
import knexFactory from 'knex';
import type { Knex } from 'knex';
import db, { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';

jest.setTimeout(120_000);
const admin = knexFactory({ client: 'pg', pool: { min: 0, max: 3 }, connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD } });
afterAll(async () => { await admin.destroy(); await db.destroy(); });
const migration = () => jest.requireActual('../../../apps/backend/migrations/20270116120000_0292_task_device_lock_writes');
const hash = () => crypto.randomBytes(32).toString('hex');

async function shop() {
  const shopId = await systemTransaction(async trx => {
    const id = await createTenantShop(trx, `lock-0292-${crypto.randomUUID()}`);
    await setTenantContext(trx, id);
    return id;
  });
  const [worker, other] = await withTenant(shopId, async trx => {
    const users = await trx('users').insert([1, 2].map(() => ({ shop_id: shopId, role: 'operator',
      email: `${crypto.randomUUID()}@test.invalid`, password_hash: 'synthetic-test-only' }))).returning('id');
    await trx('shop_memberships').insert(users.map(u => ({ shop_id: shopId, user_id: u.id, role: 'operator' })));
    return users.map(u => Number(u.id));
  });
  const warehouse_id = crypto.randomUUID();
  await withTenant(shopId, trx => trx('warehouses').insert({ warehouse_id, shop_id: shopId, name: 'W', root_location_code: `R-${shopId}`, is_default: true, active: true }));
  const task = (over: object = {}) => withTenant(shopId, async trx => {
    const [row] = await trx('inventory_recount_tasks').insert({ shop_id: shopId, warehouse_id, label: `CNT-${crypto.randomUUID()}`, scope: 'full',
      status: 'claimed', blind: true, created_by: worker, claimed_by: worker, claim_generation: crypto.randomUUID(), ...over }).returning('recount_task_id');
    return row.recount_task_id as string;
  });
  const session = async (over: object = {}) => {
    const now = new Date();
    const [row] = await admin('phone_sessions').insert({ shop_id: shopId, user_id: worker, issued_by: worker, scope: 'all', code_hash: hash(),
      started_at: now, last_activity_at: now, rotated_at: now, ends_at: new Date(now.getTime() + 3600_000), auth_provider: 'password',
      token_generation: 1, current_token_hash: hash(), ...over }).returning('id');
    return row.id as string;
  };
  return { shopId, worker, other, task, session };
}
type Shop = Awaited<ReturnType<typeof shop>>;
const lock = (s: Shop, task_id: string, phone_session_id: string, over: object = {}) => withTenant(s.shopId, trx =>
  trx('task_device_locks').insert({ shop_id: s.shopId, task_type: 'count', task_id, phone_session_id, ...over }).returning('id'));
const DENIED = { code: '42501' };

it('lets the runtime role record a hold only for a live session, its worker\'s own open task and its scope', async () => {
  const [s, b] = [await shop(), await shop()];
  const [mine, live] = [await s.task(), await s.session()];
  const refused: Array<[string, () => Promise<unknown>]> = [
    ['another worker\'s task', async () => lock(s, await s.task({ claimed_by: s.other }), live)],
    ['a finished task', async () => lock(s, await s.task({ status: 'committed' }), live)],
    ['opening inventory', async () => lock(s, await s.task({ purpose: 'opening_inventory', scope: 'location', scope_location_code: 'X' }), live)],
    ['a missing task', async () => lock(s, crypto.randomUUID(), live)],
    ['a task type phones do not run', async () => lock(s, mine, live, { task_type: 'stow' })],
    ['a session for another task', async () => lock(s, mine, await s.session({ scope: 'task', task_type: 'count', task_id: crypto.randomUUID() }))],
    ['a session that never started', async () => lock(s, mine, await s.session({ started_at: null }))],
    ['an ended session', async () => lock(s, mine, await s.session({ ended_at: new Date() }))],
    ['a session past its limit', async () => lock(s, mine, await s.session({ started_at: new Date(Date.now() - 7200_000), ends_at: new Date(Date.now() - 1000) }))],
    ['another shop\'s session', async () => lock(s, mine, await b.session())],
    ['another shop', async () => lock(s, mine, live, { shop_id: b.shopId })],
    ['a chosen activation time', async () => lock(s, mine, live, { activated_at: new Date(0) })],
  ];
  for (const [label, attempt] of refused) {
    const error = await attempt().then(() => null, e => e);
    expect([label, error?.code]).toEqual([label, DENIED.code]);
  }
  expect(await admin('task_device_locks').whereIn('shop_id', [s.shopId, b.shopId])).toEqual([]);
  expect(await lock(s, mine, live)).toHaveLength(1);
});

it('lets the runtime role release a hold once, and nothing else', async () => {
  const [s, b] = [await shop(), await shop()];
  const [{ id }] = await lock(s, await s.task(), await s.session());
  const as = (shopId: number, run: (trx: Knex.Transaction) => Promise<unknown>) => withTenant(shopId, run);
  const own = (trx: Knex.Transaction) => trx('task_device_locks').where({ id });
  const done = { released_at: new Date(), release_reason: 'taken_back' };
  expect(await as(b.shopId, trx => own(trx).update(done))).toBe(0);
  for (const change of [{ task_id: crypto.randomUUID() }, { phone_session_id: await s.session() }, { shop_id: b.shopId }, { activated_at: new Date() },
    { released_at: new Date() }, { release_reason: 'x' }]) await expect(as(s.shopId, trx => own(trx).update(change))).rejects.toMatchObject(DENIED);
  await expect(as(s.shopId, trx => own(trx).del())).rejects.toMatchObject(DENIED);
  expect(await as(s.shopId, trx => own(trx).update(done))).toBe(1);
  expect(await as(s.shopId, trx => own(trx).update({ released_at: null, release_reason: null }))).toBe(0);
  expect(await admin('task_device_locks').where({ id }).first()).toMatchObject({ release_reason: 'taken_back' });
});

it('DOWN returns the table to read only and UP restores it', async () => {
  const undo = new Error('rollback-0292');
  const writes = async (trx: Knex.Transaction) => (await trx.raw(`SELECT p.privilege_type || ' ' || p.column_name AS v
    FROM information_schema.column_privileges p WHERE p.table_name = 'task_device_locks' AND p.grantee = 'sf_app' AND p.privilege_type <> 'SELECT'
    UNION ALL SELECT 'policy ' || policyname FROM pg_policies WHERE tablename = 'task_device_locks' AND permissive = 'RESTRICTIVE'`))
    .rows.map((r: { v: string }) => r.v).sort();
  await admin.transaction(async trx => {
    const granted = await writes(trx);
    expect(granted).toEqual(['INSERT phone_session_id', 'INSERT shop_id', 'INSERT task_id', 'INSERT task_type',
      'UPDATE release_reason', 'UPDATE released_at', 'policy task_device_locks_activation', 'policy task_device_locks_release']);
    await migration().down(trx);
    expect(await writes(trx)).toEqual([]);
    await migration().up(trx);
    expect(await writes(trx)).toEqual(granted);
    throw undo;
  }).catch(e => { if (e !== undo) throw e; });
});

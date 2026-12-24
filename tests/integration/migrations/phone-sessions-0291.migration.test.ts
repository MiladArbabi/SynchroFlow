/** GH-1392 S2.1, R21 — 0291 up/down, tenant isolation, narrow grants, shop erasure and personal erasure. */
import crypto from 'crypto';
import request from 'supertest';
import knexFactory from 'knex';
import type { Knex } from 'knex';
import db, { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { createApp } from 'api-src/bootstrap/express';
import { handleAppUninstalled } from 'api-src/api/shopify/handlers/handleAppUninstalled';

jest.setTimeout(120_000);
const app = createApp();
const secret = 'phone-0291-test-secret';
beforeAll(() => { process.env.SHOPIFY_WEBHOOK_SECRET = secret; });
const admin = knexFactory({ client: 'pg', pool: { min: 0, max: 3 }, connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD } });
afterAll(async () => { await admin.destroy(); await db.destroy(); });

const TABLES = ['phone_sessions', 'task_device_locks'];
const migration = () => jest.requireActual('../../../apps/backend/migrations/20270115120000_0291_phone_sessions');
const hash = () => crypto.randomBytes(32).toString('hex');

async function shopWithTwo() {
  const shopId = await systemTransaction(async trx => {
    const id = await createTenantShop(trx, `phone-0291-${crypto.randomUUID()}`);
    await setTenantContext(trx, id);
    return id;
  });
  const [owner, worker] = await withTenant(shopId, async trx => {
    const users = await trx('users').insert(['owner', 'operator'].map(role => ({ shop_id: shopId, role,
      email: `${crypto.randomUUID()}@test.invalid`, password_hash: 'synthetic-test-only' }))).returning(['id', 'role']);
    await trx('shop_memberships').insert(users.map(u => ({ shop_id: shopId, user_id: u.id, role: u.role })));
    return users.map(u => Number(u.id));
  });
  return { shopId, owner, worker };
}
const newCode = (shopId: number, userId: number, issuedBy: number) => ({ shop_id: shopId, user_id: userId, issued_by: issuedBy,
  scope: 'all', code_hash: hash(), code_expires_at: new Date(Date.now() + 60_000) });
/** A code as the runtime role writes it, plus a lock only the migration role can write in S2.1. */
async function seed(s: { shopId: number }, userId: number, issuedBy: number) {
  const [session] = await withTenant(s.shopId, trx => trx('phone_sessions').insert(newCode(s.shopId, userId, issuedBy)).returning('id'));
  await admin('task_device_locks').insert({ shop_id: s.shopId, task_type: 'pick', task_id: crypto.randomUUID(), phone_session_id: session.id });
  return session.id as string;
}
const counts = async (shopId: number, on: Knex = admin) => Object.fromEntries(await Promise.all(TABLES.map(async t =>
  [t, Number((await on(t).where({ shop_id: shopId }).count('* as c').first())!.c)])));

it('holds only the narrow privileges each role needs', async () => {
  const { rows } = await admin.raw(`SELECT t, r, array(SELECT p FROM unnest(ARRAY['DELETE','INSERT','SELECT','TRUNCATE','UPDATE']) p
    WHERE has_table_privilege(r, t, p)) AS held FROM unnest(?::text[]) t, unnest(ARRAY['sf_app','sf_privacy_executor']) r ORDER BY t, r`, [TABLES]);
  expect(rows.map((r: { t: string; r: string; held: string[] }) => `${r.t} ${r.r} ${r.held.join()}`)).toEqual([
    'phone_sessions sf_app INSERT,SELECT', 'phone_sessions sf_privacy_executor DELETE',
    'task_device_locks sf_app SELECT', 'task_device_locks sf_privacy_executor DELETE']);
  const { rows: fixed } = await admin.raw(`SELECT c FROM unnest(ARRAY['id','shop_id','user_id','issued_by','scope','task_type','task_id',
    'code_hash','code_expires_at','created_at']) c WHERE has_column_privilege('sf_app', 'phone_sessions', c, 'UPDATE')`);
  expect(fixed).toEqual([]);
  const { rows: [fn] } = await admin.raw(`SELECT p.prosecdef, p.proconfig,
      has_function_privilege('sf_app', p.oid, 'EXECUTE') AS app, has_function_privilege('sf_privacy_executor', p.oid, 'EXECUTE') AS other
    FROM pg_proc p WHERE p.oid = 'public.resolve_phone_code(text)'::regprocedure`);
  expect(fn).toMatchObject({ prosecdef: true, app: true, other: false });
  expect(fn.proconfig).toContain('search_path=pg_catalog, public');
});

it('isolates tenants for reads and writes', async () => {
  const [a, b] = [await shopWithTwo(), await shopWithTwo()];
  const id = await seed(b, b.worker, b.owner);
  await withTenant(a.shopId, async trx => {
    for (const t of TABLES) expect(await trx(t).where({ shop_id: b.shopId })).toEqual([]);
    expect(await trx('phone_sessions').where({ id }).update({ ended_at: new Date() })).toBe(0);
  });
  await expect(withTenant(a.shopId, trx => trx('phone_sessions').insert(newCode(b.shopId, b.worker, b.owner))))
    .rejects.toMatchObject({ code: '42501' });
  await expect(withTenant(a.shopId, trx => trx('phone_sessions').insert(newCode(a.shopId, b.worker, a.owner))))
    .rejects.toMatchObject({ code: '23503' });
  await expect(systemTransaction(trx => trx('phone_sessions').where({ id }))).resolves.toEqual([]);
});

it('enforces the two-minute code, twelve-hour session, five-attempt and one-lock-per-task limits in the database', async () => {
  const s = await shopWithTwo();
  const created_at = new Date();
  const at = (ms: number) => new Date(created_at.getTime() + ms);
  const insert = (over: object) => admin('phone_sessions').insert({ ...newCode(s.shopId, s.worker, s.owner), created_at, ...over }).returning('*');
  const [ok] = await insert({ code_expires_at: at(120_000) });
  await expect(insert({ code_expires_at: at(120_001) })).rejects.toMatchObject({ code: '23514' });
  await expect(insert({ failed_attempts: 6 })).rejects.toMatchObject({ code: '23514' });
  await expect(insert({ scope: 'task' })).rejects.toMatchObject({ code: '23514' });
  await expect(insert({ code_hash: ok.code_hash })).rejects.toMatchObject({ code: '23505' });
  const live = (ms: number, over = {}) => admin('phone_sessions').where({ id: ok.id }).update({ started_at: created_at, last_activity_at: created_at,
    ends_at: at(ms), auth_provider: 'password', token_generation: 1, current_token_hash: hash(), rotated_at: created_at, ...over });
  await expect(live(12 * 3600_000 + 1)).rejects.toMatchObject({ code: '23514' });
  await expect(live(1000, { auth_provider: 'shopify' })).rejects.toMatchObject({ code: '23514' });
  expect(await live(12 * 3600_000)).toBe(1);
  const lock = { shop_id: s.shopId, task_type: 'pick', task_id: 'task-1', phone_session_id: ok.id };
  await admin('task_device_locks').insert(lock);
  await expect(admin('task_device_locks').insert(lock)).rejects.toMatchObject({ code: '23505' });
  await admin('task_device_locks').where({ phone_session_id: ok.id }).update({ released_at: new Date() });
  await admin('task_device_locks').insert(lock);
});

it('shop erasure removes both tables for that shop only and then refuses new rows', async () => {
  const [a, b] = [await shopWithTwo(), await shopWithTwo()];
  await seed(a, a.worker, a.owner);
  await seed(b, b.worker, b.owner);
  const domain = `phone-0291-${crypto.randomBytes(6).toString('hex')}.myshopify.com`;
  const [installation] = await withTenant(a.shopId, trx => trx('shopify_app_installations')
    .insert({ shop_id: a.shopId, shop_domain: domain, scopes: 'read_customers', uninstalled_at: null }).returning('id'));
  await admin.raw(`INSERT INTO shopify_admin_credentials (shop_id, installation_id, credential_state, credential_generation)
    VALUES (?, ?, 'ACTIVE', 1)`, [a.shopId, installation.id]);
  await withTenant(a.shopId, trx => handleAppUninstalled(a.shopId, trx));
  const payload = JSON.stringify({ shop_id: a.shopId, shop_domain: domain });
  const res = await request(app).post('/api/v1/shopify/webhooks').set({ 'Content-Type': 'application/json', 'X-Shopify-Topic': 'shop/redact',
    'X-Shopify-Shop-Domain': domain, 'X-Shopify-Webhook-Id': crypto.randomUUID(), 'X-Shopify-Triggered-At': new Date().toISOString(),
    'X-Shopify-Hmac-Sha256': crypto.createHmac('sha256', secret).update(payload).digest('base64') }).send(payload);
  expect(res.status).toBe(200);
  const receipt = await admin('shopify_privacy_requests').where({ shop_id: a.shopId, topic: 'shop/redact' }).first();
  expect(receipt.db_redacted_at).not.toBeNull();
  expect(await counts(a.shopId)).toEqual({ phone_sessions: 0, task_device_locks: 0 });
  expect(await counts(b.shopId)).toEqual({ phone_sessions: 1, task_device_locks: 1 });
  for (const t of TABLES) {
    const { rows } = await admin.raw(`SELECT 1 FROM pg_trigger WHERE tgrelid = ?::regclass AND tgname = 'privacy_erased_shop_write_fence' AND tgenabled <> 'D'`, [t]);
    expect(rows).toHaveLength(1);
  }
});

it('personal erasure removes the person\'s sessions and codes, keeps others, and refuses new ones', async () => {
  const s = await shopWithTwo();
  await seed(s, s.worker, s.worker);
  const kept = await seed(s, s.owner, s.owner);
  const ref = crypto.randomUUID();
  await admin.raw('SELECT public.erase_personal_account(?, ?::uuid, ?, ?::jsonb)', [s.worker, ref, 'synthetic-operator',
    JSON.stringify({ identity_verification: crypto.randomUUID(), deletion_confirmation: crypto.randomUUID(), subject_user_id: s.worker, case_id: ref })]);
  expect((await admin('phone_sessions').where({ shop_id: s.shopId })).map(r => r.id)).toEqual([kept]);
  expect(await counts(s.shopId)).toEqual({ phone_sessions: 1, task_device_locks: 1 });
  await expect(withTenant(s.shopId, trx => trx('phone_sessions').insert(newCode(s.shopId, s.worker, s.owner))))
    .rejects.toThrow('PERSONAL_ERASURE_ACTOR_INACTIVE');
});

it('DOWN removes everything it added and revokes phone sign-ins; UP restores it', async () => {
  const s = await shopWithTwo();
  const undo = new Error('rollback-0291');
  await admin.transaction(async trx => {
    const [session] = await trx('phone_sessions').insert(newCode(s.shopId, s.worker, s.owner)).returning('id');
    const token = { shop_id: s.shopId, user_id: s.worker, auth_provider: 'password', expires_at: new Date(Date.now() + 60_000) };
    const computer = crypto.randomUUID();
    await trx('refresh_tokens').insert([{ ...token, session_id: session.id, token_hash: hash() }, { ...token, session_id: computer, token_hash: hash() }]);
    const present = async () => (await trx.raw(`SELECT to_regclass('phone_sessions') AS s, to_regclass('task_device_locks') AS l,
      to_regprocedure('public.resolve_phone_code(text)') AS f,
      (SELECT tgname FROM pg_trigger WHERE tgrelid = 'shop_memberships'::regclass AND tgname = 'end_phone_sessions_on_membership_removal') AS t,
      to_regprocedure('public.end_phone_sessions_on_membership_removal()') AS r`)).rows[0];
    await migration().down(trx);
    expect(await present()).toEqual({ s: null, l: null, f: null, t: null, r: null });
    expect((await trx('refresh_tokens').where({ user_id: s.worker, revoked_at: null })).map(r => r.session_id)).toEqual([computer]);
    await migration().up(trx);
    expect(Object.values(await present())).not.toContain(null);
    throw undo;
  }).catch(e => { if (e !== undo) throw e; });
});

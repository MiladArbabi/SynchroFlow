/** GH-979 individual erasure. Run through scripts/ci/local-integration.sh. */
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import bcrypt from 'bcrypt';
import knex from 'knex';
import request from 'supertest';
import db, { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { createApp } from 'api-src/bootstrap/express';

jest.mock('@lasyncro/backend-core/services/redis.client.js', () => ({
  getRedisClient: () => ({ get: async () => null, set: async () => 'OK' }),
}));

const admin = knex({ client: 'pg', pool: { min: 0, max: 4 }, connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD,
} });
const app = createApp();
const password = 'Synthetic-F6-password-2026!';
const sql = 'SELECT public.erase_personal_account(?, ?::uuid, ?, ?::jsonb) AS outcome';
const proof = { identity_verification: randomUUID(), deletion_confirmation: randomUUID() };
const execute = (id: number, ref: string, evidence = proof) =>
  admin.raw(sql, [id, ref, 'synthetic-operator', JSON.stringify({ ...evidence, subject_user_id: id, case_id: ref })])
    .then(({ rows }) => rows[0].outcome);

async function fixture(role: 'owner' | 'operator') {
  const email = `erasure-${randomUUID()}@test.invalid`;
  return systemTransaction(async trx => {
    const shop = await createTenantShop(trx, `Synthetic workspace ${randomUUID()}`);
    await setTenantContext(trx, shop);
    const [user] = await trx('users').insert({ shop_id: shop, role, email,
      password_hash: await bcrypt.hash(password, 4), first_name: 'Synthetic', last_name: 'Subject',
      email_verification_token: randomUUID(), password_reset_token: randomUUID(),
    }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shop, user_id: user.id, role });
    return { shop, user: Number(user.id), email };
  });
}
afterAll(async () => { await admin.destroy(); await db.destroy(); });

it('restricts authority and requires verified identity and explicit confirmation references', async () => {
  const { rows: [acl] } = await admin.raw(`SELECT
    has_function_privilege('sf_privacy_executor', 'public.erase_personal_account(integer,uuid,text,jsonb)', 'EXECUTE') AS shop_executor,
    has_table_privilege('sf_app', 'public.personal_account_erasure_audit', 'SELECT') AS runtime_receipt`);
  expect(acl).toEqual({ shop_executor: false, runtime_receipt: false });
  const account = await fixture('operator');
  const ref = randomUUID();
  await expect(withTenant(account.shop, trx => trx.raw(sql,
    [account.user, ref, 'synthetic-operator', JSON.stringify(proof)]))).rejects.toMatchObject({ code: '42501' });
  await expect(execute(account.user, ref, { ...proof, deletion_confirmation: '' }))
    .rejects.toThrow('PERSONAL_ERASURE_EVIDENCE_REQUIRED');
  expect(await admin('users').where({ id: account.user }).first('email')).toEqual({ email: account.email });
});

it('blocks erasure atomically when the subject is sole owner in a second workspace', async () => {
  const account = await fixture('operator');
  const other = await fixture('operator');
  await withTenant(other.shop, trx => trx('shop_memberships').insert({
    shop_id: other.shop, user_id: account.user, role: 'owner',
  }));
  await expect(execute(account.user, randomUUID())).rejects.toThrow('PERSONAL_ERASURE_SOLE_OWNER');
  expect(await admin('shop_memberships').where({ user_id: account.user })).toHaveLength(2);
  expect(await admin('users').where({ id: account.user }).first('email')).toEqual({ email: account.email });
});

it('de-identifies a shared account once, preserves restrictive history and clears sessions in both workspaces', async () => {
  const account = await fixture('operator');
  const other = await fixture('owner');
  const ref = randomUUID();
  await withTenant(other.shop, trx => trx('shop_memberships').insert({
    shop_id: other.shop, user_id: account.user, role: 'operator',
  }));
  const [history] = await admin('carrier_label_purchase_attempts').insert({
    shop_id: other.shop, lasyncro_order_id: (await admin('orders').insert({
      shop_id: other.shop, lasyncro_order_id: randomUUID(), currency: 'USD', total_price: '1.00',
      subtotal_price: '1.00', total_tax: '0.00', payment_state: 'paid',
      order_created_at: new Date(), order_updated_at: new Date(), created_at: new Date(), updated_at: new Date(),
    }).returning('lasyncro_order_id'))[0].lasyncro_order_id,
    carrier_code: 'postnord', provider_api: 'shippo', state: 'intent', created_by: account.user,
  }).returning('*');
  for (const shop of [account.shop, other.shop]) {
    await admin('refresh_tokens').insert({ shop_id: shop, user_id: account.user, session_id: randomUUID(),
      token_hash: randomUUID(), auth_provider: 'password', expires_at: new Date(Date.now() + 60000) });
  }
  await admin('user_sessions').insert({ sid: randomUUID(), user_id: account.user,
    sess: { email: account.email }, expire: new Date(Date.now() + 60000) });
  const unrelated = await admin('users').where({ id: other.user }).first();
  const outcomes = await Promise.all([execute(account.user, ref), execute(account.user, ref)]);
  expect(outcomes.sort()).toEqual(['ALREADY_ERASED', 'DATABASE_ERASED']);
  await expect(execute(other.user, ref)).rejects.toThrow('PERSONAL_ERASURE_CASE_MISMATCH');
  const erased = await admin('users').where({ id: account.user }).first();
  expect(erased).toMatchObject({ first_name: null, last_name: null, shop_id: null,
    password_reset_token: null, email_verification_token: null });
  expect(erased.email).not.toContain(account.email);
  expect(String(erased.password_hash)).not.toMatch(/^\$2/);
  for (const table of ['shop_memberships', 'refresh_tokens', 'user_sessions']) {
    expect(await admin(table).where({ user_id: account.user })).toEqual([]);
  }
  expect(await admin('carrier_label_purchase_attempts').where({ id: history.id }).first()).toEqual(history);
  expect(await admin('users').where({ id: other.user }).first()).toEqual(unrelated);
  expect(await admin('personal_account_erasure_audit').where({ case_id: ref })).toHaveLength(1);
  await expect(admin('personal_account_erasure_audit').where({ case_id: ref }).delete())
    .rejects.toThrow('PRIVACY_COMPLETION_AUDIT_IMMUTABLE');
  await expect(withTenant(other.shop, trx => trx('shop_memberships').insert({
    shop_id: other.shop, user_id: account.user, role: 'operator',
  }))).rejects.toThrow('PERSONAL_ERASURE_ACTOR_INACTIVE');
});

it('requires a separate decision for an existing Shopify founder binding after ownership is shared', async () => {
  const subject = await fixture('owner');
  const [backup] = await admin('users').insert({ shop_id: subject.shop, role: 'owner',
    email: `replacement-${randomUUID()}@test.invalid`, password_hash: 'synthetic-only',
  }).returning('id');
  await admin('shop_memberships').insert({ shop_id: subject.shop, user_id: backup.id, role: 'owner' });
  await admin('shop_founder_identity').insert({ shop_id: subject.shop, founder_user_id: subject.user,
    shopify_user_id: 979, claim_source: 'legacy_claim', display_email: subject.email });
  await expect(execute(subject.user, randomUUID())).rejects.toThrow('PERSONAL_ERASURE_FOUNDER_DISPOSITION_REQUIRED');
  expect(await admin('users').where({ id: subject.user }).first('email')).toEqual({ email: subject.email });
  expect(await admin('shop_memberships').where({ shop_id: subject.shop })).toHaveLength(2);
});

it('leaves outstanding pick work untouched until it is handed off', async () => {
  const account = await fixture('operator');
  const [batch] = await admin('pick_batches').insert({ shop_id: account.shop,
    released_at: new Date(), release_trigger: 'manual', max_line_items: 8, total_line_items: 0, total_units: 0,
    assigned_operator_id: account.user,
  }).returning('*');
  const ref = randomUUID();
  await expect(execute(account.user, ref)).rejects.toThrow('PERSONAL_ERASURE_ACTIVE_ASSIGNMENT');
  expect(await admin('pick_batches').where({ pick_batch_id: batch.pick_batch_id }).first()).toEqual(batch);
  await admin('pick_batches').where({ pick_batch_id: batch.pick_batch_id }).update({ assigned_operator_id: null });
  await expect(execute(account.user, ref)).resolves.toBe('DATABASE_ERASED');
  await expect(admin('pick_batches').where({ pick_batch_id: batch.pick_batch_id })
    .update({ assigned_operator_id: account.user })).rejects.toThrow('PERSONAL_ERASURE_ACTOR_INACTIVE');
});

it('immediately denies an existing access token and subsequent password login', async () => {
  const account = await fixture('operator');
  const login = () => request(app).post('/api/v1/auth/login').send({ email: account.email, password });
  const session = await login();
  expect(session.status).toBe(200);
  const { accessToken, refreshToken } = session.body;
  const access = () => request(app).get('/api/v1/user-state/state').set('Authorization', `Bearer ${accessToken}`);
  expect((await access()).status).toBe(200);
  await expect(execute(account.user, randomUUID())).resolves.toBe('DATABASE_ERASED');
  expect([401, 403]).toContain((await access()).status);
  expect((await request(app).post('/api/v1/auth/refresh_token')
    .set('Cookie', `refreshToken=${refreshToken}`)).status).toBe(401);
  expect((await login()).status).toBe(401);
});

it('binds the command to the verified subject and emits only a case outcome', async () => {
  const account = await fixture('operator');
  const unrelated = await fixture('operator');
  const ref = randomUUID();
  const directory = mkdtempSync(join(tmpdir(), 'personal-erasure-test-'));
  const file = join(directory, 'evidence.json');
  try {
    writeFileSync(file, JSON.stringify({ ...proof, subject_user_id: account.user, case_id: ref }), { mode: 0o600 });
    const run = (user: number) => spawnSync(process.execPath, [
      'scripts/privacy/erase-personal-account.cjs', '--user-id', String(user),
      '--case-id', ref, '--confirm-case-id', ref, '--operator', 'synthetic-operator', '--evidence-file', file,
    ], { env: { ...process.env, PERSONAL_ERASURE_OPERATORS: 'synthetic-operator' }, encoding: 'utf8' });
    const mismatch = run(unrelated.user);
    expect(mismatch.status).toBe(1);
    expect(mismatch.stderr.trim()).toBe('PERSONAL_ERASURE_EVIDENCE_REQUIRED');
    expect(await admin('users').where({ id: unrelated.user }).first('email')).toEqual({ email: unrelated.email });
    const applied = run(account.user);
    expect(applied.stderr).toBe('');
    expect(applied.status).toBe(0);
    expect(applied.stdout.trim()).toBe(`PERSONAL_ERASURE=DATABASE_ERASED case=${ref}`);
  } finally { rmSync(directory, { recursive: true }); }
});

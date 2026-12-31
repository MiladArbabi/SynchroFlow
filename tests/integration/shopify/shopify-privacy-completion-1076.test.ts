/** Restricted M4 completion, disposable PostgreSQL only. */
import crypto from 'crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import knexFactory, { type Knex } from 'knex';
import db, { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { down as rollbackCompletionMigration } from '../../../apps/backend/migrations/20261223120000_0267_shopify_privacy_completion';

const admin = knexFactory({ client: 'pg', pool: { min: 0, max: 2 }, connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD,
} });
afterAll(async () => { await admin.destroy(); await db.destroy(); });

it('keeps migration 0267 completion and carrier exception founder-restricted', async () => {
  const { rows: [authority] } = await admin.raw(`SELECT
    pg_get_userbyid(p.proowner) AS owner,
    p.prosecdef AS security_definer,
    has_function_privilege('sf_app', p.oid, 'EXECUTE') AS app_can_execute,
    has_function_privilege('sf_privacy_executor', p.oid, 'EXECUTE') AS executor_can_execute,
    EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
      WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE') AS public_can_execute
    FROM pg_proc p WHERE p.oid =
      'public.complete_shopify_privacy_request(integer,uuid,text,jsonb)'::regprocedure`);
  expect(authority).toMatchObject({ owner: process.env.PGMIGRATION_USER,
    security_definer: true, app_can_execute: false, executor_can_execute: false,
    public_can_execute: false });
  const { rows: [guard] } = await admin.raw(`SELECT pg_get_functiondef(
    'public.guard_carrier_label_purchase_attempts()'::regprocedure) AS source`);
  expect(guard.source).toContain('PRIVACY_COMPLETION_01_BEGIN');
  expect(guard.source).toContain('PRIVACY_COMPLETION_01_END');
});

const proof = {
  historical_application_logs: { result: 'verified_absent', evidence_ref: 'case-logs-1', verified_at: '2026-12-13T00:00:00Z' },
  external_label_files: { result: 'fulfilled', evidence_ref: 'case-carrier-1', verified_at: '2026-12-13T00:00:00Z' },
  backups: { result: 'expired', evidence_ref: 'case-backup-1', verified_at: '2026-12-13T00:00:00Z' },
  retained_identifiers: { result: 'fulfilled', evidence_ref: 'case-retained-1', verified_at: '2026-12-13T00:00:00Z' },
};

it('requires separate database review evidence before completing a customer export', async () => {
  const shopId = await systemTransaction(async trx => {
    const id = await createTenantShop(trx, `privacy-export-${crypto.randomBytes(5).toString('hex')}`);
    await setTenantContext(trx, id);
    return id;
  });
  const [request] = await withTenant(shopId, trx => trx('shopify_privacy_requests').insert({
    shop_id: shopId, shop_domain: 'review.test.invalid', event_id: crypto.randomUUID(),
    topic: 'customers/data_request', status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING',
    review_downloaded_at: new Date(), installation_id: 1, installation_epoch: 0,
  }).returning('id'));
  const id = String(request.id);
  const externalProof = {
    historical_application_logs: proof.historical_application_logs,
    external_label_files: proof.external_label_files,
    full_data_export: { result: 'fulfilled', evidence_ref: 'case-delivery-1', verified_at: '2026-12-13T00:00:00Z' },
  };
  const complete = (tenant: number, evidence: object) => admin.raw(
    'SELECT public.complete_shopify_privacy_request(?, ?::uuid, ?, ?::jsonb) AS outcome',
    [tenant, id, 'founder-milad', JSON.stringify(evidence)]);
  await expect(complete(shopId, externalProof)).rejects.toThrow(/PRIVACY_COMPLETION_EVIDENCE/);
  const reviewed = { ...externalProof,
    database_review: { result: 'fulfilled', evidence_ref: 'case-db-review-1', verified_at: '2026-12-13T00:00:00Z' },
  };
  await expect(complete(shopId, { ...reviewed, database_review: { ...reviewed.database_review,
    result: 'verified_absent' } })).rejects.toThrow(/PRIVACY_COMPLETION_EVIDENCE/);
  await expect(complete(shopId, { ...reviewed, full_data_export: { ...reviewed.full_data_export,
    result: 'expired' } })).rejects.toThrow(/PRIVACY_COMPLETION_EVIDENCE/);
  await expect(complete(shopId + 1, reviewed)).rejects.toThrow(/PRIVACY_COMPLETION_SCOPE/);
  expect((await complete(shopId, reviewed)).rows[0].outcome).toBe('COMPLETED');
  expect((await complete(shopId, reviewed)).rows[0].outcome).toBe('ALREADY_COMPLETED');
  expect((await admin('shopify_privacy_completion_audit').where({ request_id: id }).first())!.evidence)
    .toMatchObject({ database_review: reviewed.database_review });
});

it('retains carrier references until evidenced customer completion, then clears only linked old-installation rows', async () => {
  const makeShop = () => systemTransaction(async trx => {
    const shopId = await createTenantShop(trx, `privacy-carrier-${crypto.randomBytes(5).toString('hex')}`);
    await setTenantContext(trx, shopId);
    const [user] = await trx('users').insert({ shop_id: shopId, role: 'owner',
      email: `owner-${crypto.randomBytes(5).toString('hex')}@test.invalid`, password_hash: 'test-only' }).returning('id');
    return { shopId, ownerId: Number(user.id) };
  });
  const shop = await makeShop();
  const other = await makeShop();
  const customerHash = crypto.createHash('sha256').update(`${shop.shopId}:4545`).digest('hex');
  const createAttempt = async (tenant: number, ownerId: number, objectId: string) => {
    const orderId = crypto.randomUUID();
    const now = new Date();
    await admin('orders').insert({ lasyncro_order_id: orderId, shop_id: tenant, currency: 'USD',
      total_price: '1.00', subtotal_price: '1.00', total_tax: '0.00', payment_state: 'paid',
      order_created_at: now, order_updated_at: now, created_at: now, updated_at: now });
    const [attempt] = await admin('carrier_label_purchase_attempts').insert({ shop_id: tenant,
      lasyncro_order_id: orderId, carrier_code: 'postnord', provider_api: 'shippo',
      state: 'intent', created_by: ownerId }).returning('id');
    await admin('carrier_label_purchase_attempts').where({ id: attempt.id })
      .update({ state: 'calling', calling_started_at: now });
    await admin('carrier_label_purchase_attempts').where({ id: attempt.id })
      .update({ state: 'uncertain', provider_object_id: objectId });
    return { orderId, attemptId: String(attempt.id) };
  };
  const target = await createAttempt(shop.shopId, shop.ownerId, 'target-carrier-ref');
  const sameShopOther = await createAttempt(shop.shopId, shop.ownerId, 'other-customer-ref');
  const newer = await createAttempt(shop.shopId, shop.ownerId, 'newer-install-ref');
  const otherShop = await createAttempt(other.shopId, other.ownerId, 'other-shop-ref');
  const [request] = await withTenant(shop.shopId, trx => trx('shopify_privacy_requests').insert({
    shop_id: shop.shopId, shop_domain: 'carrier.test.invalid', event_id: crypto.randomUUID(),
    topic: 'customers/redact', status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING',
    db_redacted_at: new Date(), installation_id: 1, installation_epoch: 0,
  }).returning('id'));
  const id = String(request.id);
  await admin('shopify_redacted_customers').insert({ shop_id: shop.shopId, customer_hash: customerHash,
    installation_id: 1, installation_epoch: 0, request_id: id });
  await admin('shopify_redacted_order_links').insert([
    { shop_id: shop.shopId, lasyncro_order_id: target.orderId, customer_hash: customerHash, installation_id: 1 },
    { shop_id: shop.shopId, lasyncro_order_id: newer.orderId, customer_hash: customerHash, installation_id: 2 },
  ]);
  const complete = (evidence: object, tenant = shop.shopId) => admin.raw(
    'SELECT public.complete_shopify_privacy_request(?, ?::uuid, ?, ?::jsonb) AS outcome',
    [tenant, id, 'founder-milad', JSON.stringify(evidence)]);
  const redactionProof = { historical_application_logs: proof.historical_application_logs,
    external_label_files: proof.external_label_files, backups: proof.backups };
  await expect(complete({ ...redactionProof, external_label_files: undefined }))
    .rejects.toThrow(/PRIVACY_COMPLETION_EVIDENCE/);
  expect((await admin('carrier_label_purchase_attempts').where({ id: target.attemptId }).first())!.provider_object_id)
    .toBe('target-carrier-ref');
  await expect(admin('carrier_label_purchase_attempts').where({ id: target.attemptId })
    .update({ provider_object_id: null })).rejects.toThrow(/recorded provider reference is immutable/);
  await expect(withTenant(shop.shopId, trx => trx('carrier_label_purchase_attempts')
    .where({ id: target.attemptId }).update({ provider_object_id: null }))).rejects.toThrow();
  await expect(complete(redactionProof, other.shopId)).rejects.toThrow(/PRIVACY_COMPLETION_SCOPE/);
  expect((await complete(redactionProof)).rows[0].outcome).toBe('COMPLETED');
  expect((await complete(redactionProof)).rows[0].outcome).toBe('ALREADY_COMPLETED');
  expect((await admin('carrier_label_purchase_attempts').where({ id: target.attemptId }).first())!.provider_object_id)
    .toBeNull();
  for (const [attemptId, expected] of [[sameShopOther.attemptId, 'other-customer-ref'],
    [newer.attemptId, 'newer-install-ref'], [otherShop.attemptId, 'other-shop-ref']]) {
    expect((await admin('carrier_label_purchase_attempts').where({ id: attemptId }).first())!.provider_object_id)
      .toBe(expected);
  }
  expect(JSON.stringify(await admin('shopify_privacy_completion_audit').where({ request_id: id }).first()))
    .not.toMatch(/target-carrier-ref/);
});

it('rejects runtime and cross-tenant completion; requires evidence; audits once and removes carrier references', async () => {
  const shop = async () => systemTransaction(async trx => {
    const id = await createTenantShop(trx, `privacy-complete-${crypto.randomBytes(5).toString('hex')}`);
    await setTenantContext(trx, id);
    return id;
  });
  const shopId = await shop();
  const other = await shop();
  const [request] = await withTenant(shopId, trx => trx('shopify_privacy_requests').insert({
    shop_id: shopId, shop_domain: 'erased.test.invalid', event_id: crypto.randomUUID(),
    topic: 'shop/redact', status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING',
    // Backup evidence must postdate the erasure (A.1 R11), so the erasure precedes the proof.
    db_redacted_at: new Date('2026-12-12T00:00:00Z'), installation_id: 1, installation_epoch: 0,
  }).returning('id'));
  const id = String(request.id);
  await admin('shopify_privacy_shop_erasures').insert({ shop_id: shopId, installation_id: 1,
    installation_epoch: 0, request_id: id,
    evidence: { credentials_fenced: true,
      external_label_references: [{ provider: 'shippo', object_id: 'opaque-reference' }],
      outstanding: ['historical_application_logs', 'external_label_files', 'backups'] },
  });
  const complete = (tenant: number, evidence: object) => admin.raw(
    'SELECT public.complete_shopify_privacy_request(?, ?::uuid, ?, ?::jsonb) AS outcome',
    [tenant, id, 'founder-milad', JSON.stringify(evidence)]);
  await expect(withTenant(shopId, trx => trx.raw(
    'SELECT public.complete_shopify_privacy_request(?, ?::uuid, ?, ?::jsonb)',
    [shopId, id, 'founder-milad', JSON.stringify(proof)]))).rejects.toThrow();
  await expect(complete(other, proof)).rejects.toThrow(/PRIVACY_COMPLETION_SCOPE/);
  await expect(complete(shopId, { ...proof, backups: undefined })).rejects.toThrow(/PRIVACY_COMPLETION_EVIDENCE/);
  await expect(complete(shopId, { ...proof, backups: { ...proof.backups, evidence_ref: '' } }))
    .rejects.toThrow(/PRIVACY_COMPLETION_EVIDENCE/);
  await expect(complete(shopId, { ...proof, backups: { ...proof.backups, evidence_ref: 'person@example.com' } }))
    .rejects.toThrow(/PRIVACY_COMPLETION_EVIDENCE/);
  await expect(complete(shopId, { ...proof, backups: { ...proof.backups, verified_at: '2999-01-01T00:00:00Z' } }))
    .rejects.toThrow(/PRIVACY_COMPLETION_EVIDENCE/);
  await admin('shopify_privacy_shop_erasures').where({ request_id: id }).update({ installation_epoch: 1 });
  await expect(complete(shopId, proof)).rejects.toThrow(/PRIVACY_COMPLETION_POSTSTATE/);
  await admin('shopify_privacy_shop_erasures').where({ request_id: id }).update({ installation_epoch: 0 });
  expect((await admin('shopify_privacy_requests').where({ id }).first())!.status).toBe('ESCALATED');
  expect((await complete(shopId, proof)).rows[0].outcome).toBe('COMPLETED');
  expect((await complete(shopId, proof)).rows[0].outcome).toBe('ALREADY_COMPLETED');
  expect((await admin('shopify_privacy_completion_audit').where({ request_id: id }).count('* as n').first())!.n).toBe('1');
  await expect(admin('shopify_privacy_completion_audit').where({ request_id: id })
    .update({ operator_identity: 'forged-operator' })).rejects.toThrow(/PRIVACY_COMPLETION_AUDIT_IMMUTABLE/);
  const row = await admin('shopify_privacy_requests').where({ id }).first();
  expect(row).toMatchObject({ status: 'COMPLETED', error_code: null });
  const erasure = await admin('shopify_privacy_shop_erasures').where({ request_id: id }).first();
  expect(erasure.evidence.external_label_references).toBeUndefined();
  expect(JSON.stringify(erasure.evidence)).not.toContain('opaque-reference');
  expect(JSON.stringify(await admin('shopify_privacy_completion_audit').where({ request_id: id }).first()))
    .not.toMatch(/opaque-reference|erased\.test\.invalid/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-completion-'));
  try {
    const file = path.join(dir, 'evidence.json');
    fs.writeFileSync(file, JSON.stringify(proof), { mode: 0o600 });
    const command = spawnSync(process.execPath, ['scripts/privacy/complete-shopify-privacy.cjs',
      '--shop-id', String(shopId), '--request-id', id, '--confirm-request-id', id,
      '--operator', 'founder-milad', '--evidence-file', file], {
      cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, PRIVACY_COMPLETION_FOUNDERS: 'founder-milad' },
    });
    expect(command.status).toBe(0);
    expect(command.stdout).toContain('PRIVACY_COMPLETION=ALREADY_COMPLETED');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  await expect(rollbackCompletionMigration(admin)).rejects.toThrow(/PRIVACY_COMPLETION_AUDIT_IRREVERSIBLE/);
});

it('0296 rolls back and forward without touching existing requests, and refuses to drop confirmation evidence', async () => {
  const migration = await import('../../../apps/backend/migrations/20270120120000_0296_privacy_receipt_confirmation');
  const shopId = await systemTransaction(async trx => {
    const id = await createTenantShop(trx, `privacy-0296-${crypto.randomBytes(5).toString('hex')}`);
    await setTenantContext(trx, id);
    return id;
  });
  const [{ id }] = await withTenant(shopId, trx => trx('shopify_privacy_requests').insert({ shop_id: shopId,
    shop_domain: 'updown.test.invalid', event_id: crypto.randomUUID(), topic: 'customers/data_request',
    status: 'REVIEW_REQUIRED', customer_numeric_id: '42' }).returning('id'));
  const read = () => withTenant(shopId, trx => trx('shopify_privacy_requests').where({ id }).first());
  const before = await read();
  // Other suites share this database, so their evidence is set aside inside a transaction that is always rolled back.
  await expect(admin.transaction(async trx => {
    await trx('shopify_privacy_standing_coverage').del();
    await trx('shopify_privacy_requests').whereNotNull('receipt_confirmed_at').update({ receipt_confirmed_at: null, receipt_confirmed_by: null });
    await migration.down(trx);
    expect(await trx.schema.hasColumn('shopify_privacy_requests', 'export_sha256')).toBe(false);
    expect(await trx.schema.hasTable('shopify_privacy_standing_coverage')).toBe(false);
    await migration.up(trx);
    expect(await trx('shopify_privacy_requests').where({ id }).first()).toEqual(before);
    throw new Error('UP_DOWN_UP_ROLLBACK');
  })).rejects.toThrow('UP_DOWN_UP_ROLLBACK');
  const { rows: [authority] } = await admin.raw(`SELECT p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner,
    has_function_privilege('sf_app', p.oid, 'EXECUTE') AS app, has_function_privilege('sf_privacy_executor', p.oid, 'EXECUTE') AS executor,
    EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public_execute
    FROM pg_proc p WHERE p.oid = 'public.confirm_shopify_privacy_export(integer,uuid,integer,text)'::regprocedure`);
  expect(authority).toEqual({ definer: true, owner: process.env.PGMIGRATION_USER, app: true, executor: false, public_execute: false });
  await expect(admin.transaction(async trx => {
    await trx('shopify_privacy_requests').where({ id }).update({ receipt_confirmed_at: new Date() });
    await migration.down(trx);
  })).rejects.toThrow(/PRIVACY_CONFIRMATION_IRREVERSIBLE/);
  expect(await read()).toEqual(before);
});

it('0297 adds one bounded helper, rolls back and forward exactly, and keeps unreviewed shared records', async () => {
  const migration = await import('../../../apps/backend/migrations/20270121120000_0297_customer_erasure_coverage');
  const executor = async (q: Knex) => (await q.raw(`SELECT prosrc, pg_get_userbyid(proowner) AS owner, proacl::text AS acl FROM pg_proc
    WHERE oid = 'public.execute_shopify_customer_redaction(uuid)'::regprocedure`)).rows[0];
  const shipped = await executor(admin);
  await expect(admin.transaction(async trx => {
    await trx('shopify_privacy_requests').whereNotNull('erasure_review_event_ids').update({ erasure_review_event_ids: null });
    await migration.down(trx);
    const certified = await executor(trx);
    expect(certified.prosrc).not.toContain('privacy_clear_customer_notes');
    expect(shipped.prosrc.replace(/\/\* CUSTOMER_COVERAGE_0297_BEGIN \*\/[\s\S]*?\/\* CUSTOMER_COVERAGE_0297_END \*\/\s*/, '')).toBe(certified.prosrc);
    expect(await trx.schema.hasColumn('shopify_privacy_requests', 'erasure_review_event_ids')).toBe(false);
    await migration.up(trx);
    expect(await executor(trx)).toEqual(shipped);
    throw new Error('UP_DOWN_UP_ROLLBACK');
  })).rejects.toThrow('UP_DOWN_UP_ROLLBACK');

  const { rows: [authority] } = await admin.raw(`SELECT p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner,
    has_function_privilege('sf_app', p.oid, 'EXECUTE') AS app, has_function_privilege('sf_privacy_executor', p.oid, 'EXECUTE') AS executor,
    EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public_execute
    FROM pg_proc p WHERE p.oid = 'public.privacy_clear_customer_notes(integer,uuid,character,integer[])'::regprocedure`);
  expect(authority).toEqual({ definer: true, owner: process.env.PGMIGRATION_USER, app: false, executor: true, public_execute: false });

  const shopId = await systemTransaction(async trx => {
    const id = await createTenantShop(trx, `privacy-0297-${crypto.randomBytes(5).toString('hex')}`);
    await setTenantContext(trx, id);
    return id;
  });
  const [{ id }] = await withTenant(shopId, trx => trx('shopify_privacy_requests').insert({ shop_id: shopId,
    shop_domain: 'clear.test.invalid', event_id: crypto.randomUUID(), topic: 'customers/redact',
    status: 'PENDING', customer_numeric_id: '42' }).returning('id'));
  const hash = (customer: string) => crypto.createHash('sha256').update(`${shopId}:${customer}`).digest('hex');
  const call = 'SELECT public.privacy_clear_customer_notes(?, ?::uuid, ?, NULL)';
  await expect(withTenant(shopId, trx => trx.raw(call, [shopId, id, hash('42')]))).rejects.toThrow(/permission denied/);
  // Even its owner is refused outside the request's own shop and customer.
  for (const [tenant, customer] of [[shopId + 1, '42'], [shopId, '43']] as Array<[number, string]>) {
    await expect(admin.transaction(async trx => {
      await trx.raw("SELECT set_config('app.current_tenant', ?, true)", [String(tenant)]);
      await trx.raw(call, [shopId, id, hash(customer)]);
    })).rejects.toThrow(/PRIVACY_CLEAR_SCOPE/);
  }
  await expect(admin.transaction(async trx => {
    await trx('shopify_privacy_requests').where({ id }).update({ erasure_review_event_ids: [1] });
    await migration.down(trx);
  })).rejects.toThrow(/PRIVACY_ERASURE_REVIEW_IRREVERSIBLE/);
});

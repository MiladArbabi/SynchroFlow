/** GH-1076 M3 shop/redact (SAFE-02-PRIVACY-1076). Run only through the canonical disposable PostgreSQL harness. */
import crypto from 'crypto';
import request from 'supertest';
import db, { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { createApp } from 'api-src/bootstrap/express';
import knexFactory from 'knex';
import { handleAppUninstalled } from 'api-src/api/shopify/handlers/handleAppUninstalled';
import { executeShopRedaction, runShopifyPrivacyRecoveryCycle, sendPrivacyEscalation } from 'api-src/api/shopify/shopifyPrivacy.service';
import { ERASURE_RETAINED_PROTECTED } from '../../../apps/backend/migrations/20261222120000_0266_shopify_customer_redaction';

jest.setTimeout(180_000);
const app = createApp();
const secret = 'privacy-m3-test-secret';
beforeAll(() => { process.env.SHOPIFY_WEBHOOK_SECRET = secret; process.env.SHOPIFY_API_SECRET ||= 'privacy-m3-api-secret'; });
const adminDb = knexFactory({ client: 'pg', pool: { min: 0, max: 3 }, connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD } });
afterAll(async () => { await adminDb.destroy(); await db.destroy(); });

type Shop = { shopId: number; domain: string; installationId: number; ownerId: number };

async function shop(): Promise<Shop> {
  const suffix = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async trx => {
    const id = await createTenantShop(trx, `privacy-m3-${suffix}`);
    await setTenantContext(trx, id);
    return id;
  });
  const domain = `privacy-m3-${suffix}.myshopify.com`;
  const [installation] = await withTenant(shopId, trx => trx('shopify_app_installations')
    .insert({ shop_id: shopId, shop_domain: domain, scopes: 'read_customers', uninstalled_at: null }).returning('id'));
  await adminDb.raw(`INSERT INTO shopify_admin_credentials (shop_id, installation_id, credential_state, credential_generation)
    VALUES (?, ?, 'ACTIVE', 1)`, [shopId, installation.id]);
  const [owner] = await withTenant(shopId, trx => trx('users').insert({ shop_id: shopId, role: 'owner',
    email: `owner-${suffix}@test.invalid`, password_hash: 'synthetic-test-only' }).returning('id'));
  await withTenant(shopId, trx => trx('shop_memberships').insert({ shop_id: shopId, user_id: owner.id, role: 'owner' }));
  return { shopId, domain, installationId: Number(installation.id), ownerId: Number(owner.id) };
}

/** Representative tenant data: identity, commerce, events, webhook payloads. */
async function seed(s: Shop, tag: string) {
  const now = new Date();
  await withTenant(s.shopId, async trx => {
    await trx('customers').insert({ shop_id: s.shopId, external_customer_id: `${tag}-c`, email: `${tag}@test.example` });
    await trx('orders').insert({ lasyncro_order_id: crypto.randomUUID(), shop_id: s.shopId, currency: 'USD',
      total_price: '1.00', subtotal_price: '1.00', total_tax: '0.00', payment_state: 'paid',
      shipping_name: `${tag} Recipient`, order_created_at: now, order_updated_at: now, created_at: now, updated_at: now });
    await trx('domain_events').insert({ shop_id: s.shopId, event_type: 'orders/create', event_time: now, event_version: 1,
      external_event_id: `${tag}-${crypto.randomUUID()}`, event_payload: { email: `${tag}@test.example` } });
  });
}

async function uninstall(s: Shop) {
  await withTenant(s.shopId, trx => handleAppUninstalled(s.shopId, trx));
}

function shopRedact(s: Shop, eventId = crypto.randomUUID()) {
  const payload = JSON.stringify({ shop_id: s.shopId, shop_domain: s.domain });
  return request(app).post('/api/v1/shopify/webhooks')
    .set('Content-Type', 'application/json')
    .set('X-Shopify-Topic', 'shop/redact')
    .set('X-Shopify-Shop-Domain', s.domain)
    .set('X-Shopify-Webhook-Id', eventId)
    .set('X-Shopify-Triggered-At', new Date().toISOString())
    .set('X-Shopify-Hmac-Sha256', crypto.createHmac('sha256', secret).update(payload).digest('base64'))
    .send(payload);
}

const receiptOf = async (s: Shop) => adminDb('shopify_privacy_requests').where({ shop_id: s.shopId, topic: 'shop/redact' })
  .orderBy('created_at', 'desc').first();

/** Every non-retained public table with shop_id rows for the tenant (superuser view, bypasses RLS). */
async function residualTables(shopId: number) {
  const { rows } = await adminDb.raw(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'shop_id' AND NOT a.attisdropped
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p')`);
  const hits: string[] = [];
  for (const { relname } of rows as Array<{ relname: string }>) {
    if (['shops', 'users', 'shopify_app_installations', 'shopify_admin_credentials', 'integrations', 'shopify_privacy_requests',
      'shopify_privacy_installation_markers', 'shopify_privacy_shop_erasures', ...ERASURE_RETAINED_PROTECTED].includes(relname)) continue;
    const { rows: [r] } = await adminDb.raw(`SELECT count(*)::int AS n FROM public.?? WHERE shop_id::text = ?`, [relname, String(shopId)]);
    if (r.n > 0) hits.push(`${relname}:${r.n}`);
  }
  return hits;
}

const tenantCount = async (shopId: number) => {
  const out: Record<string, number> = {};
  for (const t of ['customers', 'orders', 'domain_events', 'users', 'shop_memberships']) {
    out[t] = Number((await adminDb(t).where({ shop_id: shopId }).count('* as c').first())!.c);
  }
  return out;
};

describe('M3 shop/redact', () => {
  it('stays pending-escalated and erases nothing while credential authority is live', async () => {
    const a = await shop();
    await seed(a, 'live');
    const before = await tenantCount(a.shopId);
    expect((await shopRedact(a)).status).toBe(200);
    expect(await receiptOf(a)).toMatchObject({ status: 'ESCALATED', error_code: 'SHOP_AUTHORITY_NOT_FENCED', db_redacted_at: null });
    expect(await tenantCount(a.shopId)).toEqual(before);
    expect(await adminDb('shopify_privacy_shop_erasures').where({ shop_id: a.shopId }).count('* as c').first()).toMatchObject({ c: '0' });
  });

  it('erases the fenced tenant, preserves other tenants, shared accounts and minimal evidence, never COMPLETED', async () => {
    const a = await shop();
    const b = await shop();
    await seed(a, 'erase-a');
    await seed(b, 'keep-b');
    // An account homed in A that is also a member of B is shared: retained.
    const [shared] = await withTenant(a.shopId, trx => trx('users').insert({ shop_id: a.shopId, role: 'operator',
      email: `shared-${crypto.randomUUID()}@test.invalid`, password_hash: 'synthetic-test-only' }).returning('id'));
    await withTenant(a.shopId, trx => trx('shop_memberships').insert({ shop_id: a.shopId, user_id: shared.id, role: 'operator' }));
    await adminDb('shop_memberships').insert({ shop_id: b.shopId, user_id: shared.id, role: 'operator' });
    const bBefore = await tenantCount(b.shopId);

    await uninstall(a);
    expect((await shopRedact(a)).status).toBe(200);
    const receipt = await receiptOf(a);
    expect(receipt).toMatchObject({ status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING', customer_numeric_id: null });
    expect(receipt.db_redacted_at).not.toBeNull();

    // Actual post-state (superuser, RLS-independent).
    expect(await residualTables(a.shopId)).toEqual([]);
    expect(await adminDb('users').where({ id: a.ownerId }).first()).toBeUndefined();
    expect(await adminDb('shop_memberships').where({ shop_id: a.shopId }).count('* as c').first()).toMatchObject({ c: '0' });
    const operatorDeliveries: string[] = [];
    expect(await sendPrivacyEscalation(a.shopId, String(receipt.id), async delivery => {
      operatorDeliveries.push(JSON.stringify(delivery));
      return { kind: 'accepted', providerMessageId: 'mock-only' };
    }, 'founder@test.invalid')).toBe('sent');
    expect(operatorDeliveries).toHaveLength(1);
    expect(operatorDeliveries[0]).toContain(String(receipt.id));
    expect(operatorDeliveries[0]).not.toMatch(/@test\.example|Recipient|myshopify|erase-a/);
    expect(await adminDb('users').where({ id: shared.id }).first()).toBeDefined();
    expect(await adminDb('shop_memberships').where({ shop_id: b.shopId, user_id: shared.id }).first()).toBeDefined();
    expect(await tenantCount(b.shopId)).toEqual(bBefore);
    expect(await adminDb('shops').where({ id: a.shopId }).first()).toBeDefined();
    expect(await adminDb('shopify_app_installations').where({ id: a.installationId }).first()).toMatchObject({ shop_id: a.shopId });
    expect(await adminDb('shopify_privacy_erasure_sessions').count('* as c').first()).toMatchObject({ c: '0' });

    const evidence = await adminDb('shopify_privacy_shop_erasures').where({ shop_id: a.shopId }).first();
    expect(evidence).toMatchObject({ installation_id: a.installationId, installation_epoch: '0', request_id: receipt.id });
    expect(evidence.evidence.exclusive_users_deleted).toBe(1);
    expect(evidence.evidence.shared_users_retained).toBe(1);
    expect(evidence.evidence.outstanding).toEqual(expect.arrayContaining(['historical_application_logs', 'external_label_files', 'backups']));
    expect(JSON.stringify(evidence)).not.toMatch(/@|erase-a|Recipient|myshopify/);

    // Post-erasure writes to the erased period are rejected; re-delivery is idempotent.
    await expect(withTenant(a.shopId, trx => trx('customers').insert({ shop_id: a.shopId, external_customer_id: 'late', email: 'late@test.example' })))
      .rejects.toThrow(/PRIVACY_SHOP_ERASED/);
    expect((await withTenant(a.shopId, trx => trx.raw('SELECT public.execute_shopify_shop_redaction(?::uuid) AS r', [receipt.id]))).rows[0].r)
      .toBe('DB_REDACTED_EXTERNAL_PENDING');
    expect(await adminDb('shopify_privacy_shop_erasures').where({ shop_id: a.shopId }).count('* as c').first()).toMatchObject({ c: '1' });
  });

  it('rolls back completely on interruption and recovers through the durable sweep', async () => {
    const a = await shop();
    await seed(a, 'interrupt');
    await uninstall(a);
    const [row] = await withTenant(a.shopId, trx => trx('shopify_privacy_requests').insert({ shop_id: a.shopId,
      shop_domain: a.domain, event_id: crypto.randomUUID(), topic: 'shop/redact', installation_id: a.installationId,
      installation_epoch: 0, shopify_triggered_at: new Date(), payload_sha256: crypto.randomBytes(32).toString('hex'), status: 'PENDING' }).returning('id'));
    const id = String(row.id);
    const before = await tenantCount(a.shopId);

    const blocker = await adminDb.transaction();
    try {
      await blocker.raw('SELECT 1 FROM customers WHERE shop_id = ? FOR UPDATE', [a.shopId]);
      await expect(withTenant(a.shopId, async trx => {
        await trx.raw(`SET LOCAL statement_timeout = '1500ms'`);
        return trx.raw('SELECT public.execute_shopify_shop_redaction(?::uuid) AS r', [id]);
      })).rejects.toThrow(/statement timeout|canceling statement/);
    } finally { await blocker.rollback(); }

    expect(await tenantCount(a.shopId)).toEqual(before);
    expect(await adminDb('shopify_privacy_requests').where({ id }).first()).toMatchObject({ status: 'PENDING', db_redacted_at: null });
    expect(await adminDb('shopify_privacy_shop_erasures').where({ shop_id: a.shopId }).count('* as c').first()).toMatchObject({ c: '0' });
    expect(await adminDb('shopify_privacy_erasure_sessions').count('* as c').first()).toMatchObject({ c: '0' });

    await adminDb('shopify_privacy_requests').where({ id }).update({ next_attempt_at: adminDb.raw(`now() - interval '1 minute'`) });
    await runShopifyPrivacyRecoveryCycle();
    expect(await residualTables(a.shopId)).toEqual([]);
    expect(await adminDb('shopify_privacy_requests').where({ id }).first())
      .toMatchObject({ status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING' });
  });

  it('a reinstall admits newer-installation data and an old shop/redact can no longer erase', async () => {
    const a = await shop();
    await uninstall(a);
    const [row] = await withTenant(a.shopId, trx => trx('shopify_privacy_requests').insert({ shop_id: a.shopId,
      shop_domain: a.domain, event_id: crypto.randomUUID(), topic: 'shop/redact', installation_id: a.installationId,
      installation_epoch: 0, shopify_triggered_at: new Date(), payload_sha256: crypto.randomBytes(32).toString('hex'), status: 'PENDING' }).returning('id'));
    await new Promise(r => setTimeout(r, 20));
    await adminDb('shopify_app_installations').where({ id: a.installationId }).update({ uninstalled_at: null });
    await adminDb.raw(`INSERT INTO domain_events (shop_id, event_type, event_payload, event_time, event_version, external_event_id)
      VALUES (?, 'integration/sync_dispatch_requested', jsonb_build_object('installation_id', ?::integer, 'source', 'reconnect'),
        clock_timestamp(), 1, ?)`, [a.shopId, a.installationId, `m3-reinstall-${crypto.randomUUID()}`]);
    await seed(a, 'newer');
    const before = await tenantCount(a.shopId);
    await executeShopRedaction(a.shopId, String(row.id));
    expect(await adminDb('shopify_privacy_requests').where({ id: row.id }).first())
      .toMatchObject({ status: 'ESCALATED', error_code: 'PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS', db_redacted_at: null });
    expect(await tenantCount(a.shopId)).toEqual(before);
  });

  it('deletion authority is confined to the executor and the verified request', async () => {
    const a = await shop();
    const b = await shop();
    await seed(a, 'auth-a');
    await uninstall(a);
    // sf_app cannot borrow the erasure exception, even with a forged session GUC.
    await expect(withTenant(a.shopId, async trx => {
      await trx.raw(`SELECT set_config('sf.privacy_shop_erasure', ?, true)`, [String(a.shopId)]);
      return trx.raw('DELETE FROM domain_events WHERE shop_id = ?', [a.shopId]);
    })).rejects.toThrow();
    const [wrongTopic] = await withTenant(a.shopId, trx => trx('shopify_privacy_requests').insert({ shop_id: a.shopId,
      shop_domain: a.domain, event_id: crypto.randomUUID(), topic: 'customers/redact', customer_numeric_id: '1',
      installation_id: a.installationId, installation_epoch: 0, shopify_triggered_at: new Date(), payload_sha256: crypto.randomBytes(32).toString('hex'), status: 'PENDING' }).returning('id'));
    await expect(withTenant(a.shopId, trx => trx.raw('SELECT public.execute_shopify_shop_redaction(?::uuid)', [wrongTopic.id])))
      .rejects.toThrow(/NOT_AUTHORIZED/);
    const [real] = await withTenant(a.shopId, trx => trx('shopify_privacy_requests').insert({ shop_id: a.shopId,
      shop_domain: a.domain, event_id: crypto.randomUUID(), topic: 'shop/redact', installation_id: a.installationId,
      installation_epoch: 0, shopify_triggered_at: new Date(), payload_sha256: crypto.randomBytes(32).toString('hex'), status: 'PENDING' }).returning('id'));
    await expect(withTenant(b.shopId, trx => trx.raw('SELECT public.execute_shopify_shop_redaction(?::uuid)', [real.id])))
      .rejects.toThrow(/NOT_AUTHORIZED/);
    expect((await tenantCount(a.shopId)).customers).toBe(1);
    const { rows } = await adminDb.raw(`SELECT table_name FROM information_schema.role_table_grants
      WHERE grantee = 'sf_privacy_executor' AND privilege_type = 'DELETE' AND table_name = ANY(?)`,
      [['shops', 'shopify_app_installations', 'shopify_admin_credentials', 'integrations', 'shopify_privacy_requests', 'shopify_privacy_shop_erasures']]);
    expect(rows).toEqual([]);
  });
});

/** GH-1076 Attempt 19: installation identity, signed authorization anchor, erased-period recreation. Disposable harness only. */
import crypto from 'crypto';
import request from 'supertest';
import db, { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { createApp } from 'api-src/bootstrap/express';
import knexFactory from 'knex';
import { handleAppUninstalled } from 'api-src/api/shopify/handlers/handleAppUninstalled';
import { WebhookRouter } from 'api-src/api/webhooks/webhookRouter';
import { createStowTask } from 'api-src/services/wms/stow.service';
import { assertSecurityPostconditions } from '../../../apps/backend/migrations/20261222120000_0266_shopify_customer_redaction';

jest.setTimeout(180_000);
const app = createApp();
const secret = 'privacy-lifecycle-test-secret';
beforeAll(() => { process.env.SHOPIFY_WEBHOOK_SECRET = secret; process.env.SHOPIFY_API_SECRET ||= 'privacy-lifecycle-api-secret'; });
const adminDb = knexFactory({ client: 'pg', pool: { min: 0, max: 3 }, connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD } });
afterAll(async () => { await adminDb.destroy(); await db.destroy(); });

type Shop = { shopId: number; domain: string; installationId: number; ownerId: number };
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

async function shop(): Promise<Shop> {
  const suffix = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async trx => {
    const id = await createTenantShop(trx, `privacy-lc-${suffix}`);
    await setTenantContext(trx, id);
    return id;
  });
  const domain = `privacy-lc-${suffix}.myshopify.com`;
  const [installation] = await withTenant(shopId, trx => trx('shopify_app_installations')
    .insert({ shop_id: shopId, shop_domain: domain, scopes: 'read_customers', uninstalled_at: null }).returning('id'));
  await adminDb.raw(`INSERT INTO shopify_admin_credentials (shop_id, installation_id, credential_state, credential_generation)
    VALUES (?, ?, 'ACTIVE', 1)`, [shopId, installation.id]);
  const [owner] = await withTenant(shopId, trx => trx('users').insert({ shop_id: shopId, role: 'owner',
    email: `owner-${suffix}@test.invalid`, password_hash: 'synthetic-test-only' }).returning('id'));
  return { shopId, domain, installationId: Number(installation.id), ownerId: Number(owner.id) };
}
const epochOf = async (s: Shop) => (await withTenant(s.shopId, trx => trx.raw(
  'SELECT public.privacy_installation_epoch(?, ?) AS e', [s.shopId, s.installationId]))).rows[0].e;
const uninstall = (s: Shop) => withTenant(s.shopId, trx => handleAppUninstalled(s.shopId, trx));
/** OAuth install/bootstrap reinstall shape: tenant-scoped, clears uninstalled_at, commits the 'install' intent. */
async function reinstall(s: Shop) {
  await new Promise(r => setTimeout(r, 20));
  await withTenant(s.shopId, async trx => {
    await trx('shopify_app_installations').where({ id: s.installationId }).update({ uninstalled_at: null });
    await trx('domain_events').insert({ shop_id: s.shopId, event_type: 'integration/sync_dispatch_requested',
      event_payload: { installation_id: s.installationId, source: 'install' }, event_time: trx.raw('clock_timestamp()'),
      event_version: 1, external_event_id: `lc-install-${crypto.randomUUID()}` });
  });
}
async function receipt(s: Shop, fields: Record<string, unknown>) {
  const [row] = await withTenant(s.shopId, trx => trx('shopify_privacy_requests').insert({ shop_id: s.shopId,
    shop_domain: s.domain, event_id: crypto.randomUUID(), topic: 'customers/redact', customer_numeric_id: '4545',
    installation_id: s.installationId, installation_epoch: 0, shopify_triggered_at: new Date(),
    payload_sha256: crypto.randomBytes(32).toString('hex'), status: 'PENDING', ...fields }).returning('id'));
  return String(row.id);
}
const redact = async (s: Shop, id: string) => (await withTenant(s.shopId, trx => trx.raw(
  'SELECT public.execute_shopify_customer_redaction(?::uuid) AS r', [id]))).rows[0].r;
function signed(s: Shop, topic: string, payloadObj: object) {
  const payload = JSON.stringify(payloadObj);
  return { payload, req: request(app).post('/api/v1/shopify/webhooks')
    .set('Content-Type', 'application/json').set('X-Shopify-Topic', topic)
    .set('X-Shopify-Shop-Domain', s.domain).set('X-Shopify-Webhook-Id', crypto.randomUUID())
    .set('X-Shopify-Triggered-At', new Date().toISOString())
    .set('X-Shopify-Hmac-Sha256', crypto.createHmac('sha256', secret).update(payload).digest('base64'))
    .send(payload) };
}

describe('installation identity', () => {
  it('duplicate uninstalls and credential rotation never change identity; an OAuth install reinstall starts the next period', async () => {
    const s = await shop();
    await adminDb('shopify_admin_credentials').where({ installation_id: s.installationId }).update({ credential_generation: 9 });
    expect(await epochOf(s)).toBe('0');
    await uninstall(s);
    await uninstall(s); // duplicate app/uninstalled re-stamps uninstalled_at, not a new period
    expect(await adminDb('shopify_privacy_installation_markers').where({ installation_id: s.installationId })
      .count('* as c').first()).toMatchObject({ c: '1' });
    expect(await epochOf(s)).toBe('0');
    const old = await receipt(s, {});
    await reinstall(s);
    await adminDb('shopify_admin_credentials').where({ installation_id: s.installationId }).update({ credential_generation: 10 });
    expect(await epochOf(s)).toBe('1');
    expect(await redact(s, old)).toBe('ESCALATED_EPOCH_AMBIGUOUS');
    // The 'install' intent is a recognised period boundary: a request of the new period is honoured.
    expect(await redact(s, await receipt(s, { installation_epoch: 1, shopify_triggered_at: new Date(Date.now() + 1000) })))
      .toBe('DB_REDACTED_EXTERNAL_PENDING');
  });

  it('an unrecorded uninstall leaves identity unresolvable: requests stay escalated, nothing is erased', async () => {
    const s = await shop();
    await withTenant(s.shopId, trx => trx('customers').insert({ shop_id: s.shopId,
      external_customer_id: crypto.createHash('sha256').update(`${s.shopId}:4545`).digest('hex'), email: 'kept@test.example' }));
    await adminDb('shopify_app_installations').where({ id: s.installationId }).update({ uninstalled_at: new Date() });
    expect(await epochOf(s)).toBeNull();
    const id = await receipt(s, {});
    expect(await redact(s, id)).toBe('ESCALATED_EPOCH_AMBIGUOUS');
    expect(await adminDb('shopify_privacy_requests').where({ id }).first())
      .toMatchObject({ status: 'ESCALATED', error_code: 'PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS', db_redacted_at: null });
    expect(await adminDb('customers').where({ shop_id: s.shopId, email: 'kept@test.example' }).first()).toBeDefined();
  });
});

describe('authorization never rests on the unsigned X-Shopify-Triggered-At alone', () => {
  it('ingress records the digest of the HMAC-verified body', async () => {
    const s = await shop();
    const { payload, req } = signed(s, 'customers/redact', { shop_domain: s.domain, customer: { id: 777 } });
    expect((await req).status).toBe(200);
    const row = await adminDb('shopify_privacy_requests').where({ shop_id: s.shopId }).first();
    expect(row.payload_sha256).toBe(sha(payload));
  });

  it.each([
    ['no signed-body digest', { payload_sha256: null }],
    ['a forged trigger time far after receipt', { shopify_triggered_at: new Date(Date.now() + 3_600_000) }],
  ])('escalates %s without erasure', async (_label, fields) => {
    const s = await shop();
    expect(await redact(s, await receipt(s, fields))).toBe('ESCALATED_EPOCH_AMBIGUOUS');
  });

  it('a signed body already received in an earlier period cannot authorize erasure with a fresh header', async () => {
    const s = await shop();
    const digest = crypto.randomBytes(32).toString('hex');
    await receipt(s, { payload_sha256: digest, status: 'ESCALATED' });
    await uninstall(s);
    await reinstall(s);
    const replay = await receipt(s, { payload_sha256: digest, installation_epoch: 1,
      shopify_triggered_at: new Date(Date.now() + 1000) });
    expect(await redact(s, replay)).toBe('ESCALATED_EPOCH_AMBIGUOUS');
  });
});

describe('an erased period cannot be recreated', () => {
  async function erased() {
    const s = await shop();
    const other = await shop();
    await uninstall(s);
    expect((await signed(s, 'shop/redact', { shop_id: s.shopId, shop_domain: s.domain }).req).status).toBe(200);
    expect(await adminDb('shopify_privacy_requests').where({ shop_id: s.shopId, topic: 'shop/redact' }).first())
      .toMatchObject({ error_code: 'EXTERNAL_ERASURE_OUTSTANDING' });
    return { s, other };
  }

  it('refuses writes beyond customers and orders, and drops webhook, queue and replay dispatch', async () => {
    const { s, other } = await erased();
    await expect(withTenant(s.shopId, trx => trx('shop_memberships').insert({ shop_id: s.shopId, user_id: other.ownerId, role: 'operator' })))
      .rejects.toThrow(/PRIVACY_SHOP_ERASED/);
    await expect(withTenant(s.shopId, trx => trx('domain_events').insert({ shop_id: s.shopId, event_type: 'inventory/adjusted',
      event_payload: { sku: 'x' }, event_time: new Date(), event_version: 1, external_event_id: `lc-${crypto.randomUUID()}` })))
      .rejects.toThrow(/PRIVACY_SHOP_ERASED/);
    const eventId = `lc-orders-${crypto.randomUUID()}`;
    for (const fromQueue of [false, true]) {
      await WebhookRouter.dispatch({ integration: 'shopify', eventId, eventType: 'orders/create', verified: true,
        receivedAt: new Date(), rawPayload: { id: 1, email: 'replayed@test.example' }, shopId: s.shopId,
        shopDomain: s.domain, ...(fromQueue ? { __fromQueue: true as const } : {}) });
    }
    expect(await adminDb('integration_webhook_events').where({ shop_id: s.shopId }).count('* as c').first()).toMatchObject({ c: '0' });
    expect(await adminDb('domain_events').where({ shop_id: s.shopId }).whereNot('event_type', 'like', 'integration/%')
      .count('* as c').first()).toMatchObject({ c: '0' });
  });

  it('a reinstalled (newer) installation writes normally under its tenant context', async () => {
    const { s, other } = await erased();
    await reinstall(s);
    await withTenant(s.shopId, async trx => {
      await trx('shop_memberships').insert({ shop_id: s.shopId, user_id: other.ownerId, role: 'operator' });
      await trx('customers').insert({ shop_id: s.shopId, external_customer_id: 'newer-install', email: 'newer@test.example' });
      await trx('domain_events').insert({ shop_id: s.shopId, event_type: 'inventory/adjusted', event_payload: { sku: 'y' },
        event_time: new Date(), event_version: 1, external_event_id: `lc-${crypto.randomUUID()}` });
    });
    expect(await adminDb('customers').where({ shop_id: s.shopId, email: 'newer@test.example' }).first()).toBeDefined();
  });

  it.each([
    ['a missing fence on an erasable table', 'DROP TRIGGER privacy_erased_shop_write_fence ON shop_memberships'],
    ['a disabled fence', 'ALTER TABLE shop_memberships DISABLE TRIGGER privacy_erased_shop_write_fence'],
    ['a later shop_id table without the fence', 'CREATE TABLE zz_privacy_probe (id serial PRIMARY KEY, shop_id integer NOT NULL)'],
    ['an altered fence body', `CREATE OR REPLACE FUNCTION public.privacy_erased_shop_write_fence() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$ BEGIN RETURN NEW; END $$`],
  ])('the protected assertion rejects %s', async (_label, mutate) => {
    await expect(adminDb.transaction(async trx => {
      await trx.raw(mutate);
      await assertSecurityPostconditions(trx);
      throw new Error('PROBE_ROLLBACK');
    })).rejects.toThrow('PRIVACY_ERASED_WRITE_FENCE_INVALID');
  });
});

describe('Attempt 20 personal-data coverage', () => {
  it('removes the redacted customer embedded in free text of retained payloads, leaving other text and customers intact', async () => {
    const s = await shop();
    const insert = (payload: object, type = 'customers/update') => withTenant(s.shopId, trx => trx('domain_events').insert({
      shop_id: s.shopId, event_type: type, event_payload: payload, event_time: new Date(), event_version: 1,
      external_event_id: `lc-ft-${crypto.randomUUID()}` }).returning('id'));
    const [target] = await insert({ customer: { id: 4545, first_name: 'Jolanda', last_name: 'Quistgaard', phone: '+45 12 34 56 78' },
      delivery_instructions: 'Call Jolanda Quistgaard on +45 12 34 56 78, leave parcel at the blue door' });
    const [other] = await insert({ customer: { id: 9898, first_name: 'Bertil' },
      delivery_instructions: 'Ring Bertil, leave parcel at the blue door' });
    expect(await redact(s, await receipt(s, {}))).toBe('DB_REDACTED_EXTERNAL_PENDING');
    const after = await adminDb('domain_events').where({ id: target.id }).first();
    const text = JSON.stringify(after.event_payload);
    expect(text).not.toMatch(/Jolanda|Quistgaard|12 34 56 78/i);
    expect(after.event_payload.delivery_instructions).toBe('Call [redacted] [redacted] on [redacted], leave parcel at the blue door');
    expect((await adminDb('domain_events').where({ id: other.id }).first()).event_payload.delivery_instructions)
      .toBe('Ring Bertil, leave parcel at the blue door');
  });

  it('retained reconnect and label-safety records carry no customer personal-data columns', async () => {
    const { rows } = await adminDb.raw(`SELECT table_name, column_name, data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ANY(?)`,
      [['shopify_reconnect_recovery_proofs', 'shopify_uninstall_recovery_authorizations',
        'shopify_app_disconnect_attempts', 'carrier_label_legacy_orders']]);
    expect(new Set(rows.map((r: { table_name: string }) => r.table_name)).size).toBe(4);
    const flagged = [];
    for (const r of rows as Array<{ table_name: string; column_name: string; data_type: string }>) {
      const { rows: [c] } = await adminDb.raw('SELECT public.privacy_is_pii_key(?) AS pii', [r.column_name]);
      if (c.pii || ['jsonb', 'json', 'bytea'].includes(r.data_type)) flagged.push(`${r.table_name}.${r.column_name}`);
    }
    expect(flagged).toEqual([]);
  });

  it('shop erasure preserves the opaque carrier label references a provider erasure request needs', async () => {
    const s = await shop();
    const orderId = crypto.randomUUID();
    const now = new Date();
    await withTenant(s.shopId, trx => trx('orders').insert({ lasyncro_order_id: orderId, shop_id: s.shopId, currency: 'USD',
      total_price: '1.00', subtotal_price: '1.00', total_tax: '0.00', payment_state: 'paid',
      order_created_at: now, order_updated_at: now, created_at: now, updated_at: now }));
    // Follow the existing attempt state machine: intent -> calling -> uncertain (provider reference known).
    const [attempt] = await adminDb('carrier_label_purchase_attempts').insert({ shop_id: s.shopId, lasyncro_order_id: orderId,
      carrier_code: 'postnord', provider_api: 'shippo', state: 'intent', created_by: s.ownerId }).returning('id');
    await adminDb('carrier_label_purchase_attempts').where({ id: attempt.id })
      .update({ state: 'calling', calling_started_at: new Date() });
    await adminDb('carrier_label_purchase_attempts').where({ id: attempt.id })
      .update({ state: 'uncertain', provider_object_id: 'txn_lc_0001' });
    await uninstall(s);
    expect((await signed(s, 'shop/redact', { shop_id: s.shopId, shop_domain: s.domain }).req).status).toBe(200);
    const evidence = await adminDb('shopify_privacy_shop_erasures').where({ shop_id: s.shopId }).first();
    expect(evidence.evidence.external_label_references).toEqual([{ provider: 'shippo', object_id: 'txn_lc_0001' }]);
    expect(evidence.evidence.outstanding).toEqual(['historical_application_logs', 'external_label_files', 'backups']);
    expect(await adminDb('carrier_label_purchase_attempts').where({ shop_id: s.shopId }).first()).toBeUndefined();
  });

  it('shop erasure removes a stow task that is linked to its return (0294), claimed or not, and leaves another shop alone', async () => {
    const linkedStow = async (s: Shop) => {
      const [orderId, productId, variantId] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
      const now = new Date();
      return withTenant(s.shopId, async trx => {
        await trx('orders').insert({ lasyncro_order_id: orderId, shop_id: s.shopId, currency: 'USD', total_price: '1.00',
          subtotal_price: '1.00', total_tax: '0.00', payment_state: 'paid', order_created_at: now, order_updated_at: now,
          created_at: now, updated_at: now });
        await trx('products').insert({ shop_id: s.shopId, lasyncro_product_id: productId, title: 'Return fixture', status: 'active',
          product_type: 'physical' });
        await trx('variants').insert({ shop_id: s.shopId, lasyncro_product_id: productId, lasyncro_variant_id: variantId,
          sku: `ret-${s.shopId}`, title: 'Fixture', status: 'active', unit_cost: '5.00' });
        const [job] = await trx('return_jobs').insert({ shop_id: s.shopId, origin: trx.raw('(enum_range(NULL::return_job_origin_type))[1]'),
          lasyncro_order_id: orderId, status: 'in_progress', claimed_by: s.ownerId, claimed_at: now }).returning('return_job_id');
        const create = () => createStowTask(trx, { shopId: s.shopId, lasyncroVariantId: variantId, quantity: 1,
          trigger: 'return_restock', lasyncroOrderId: orderId, returnJobId: job.return_job_id });
        await create();
        const claimed = await create();
        await trx('stow_tasks').where({ stow_task_id: claimed }).update({ status: 'in_progress', claimed_by: s.ownerId, claimed_at: now });
      });
    };
    const rows = async (s: Shop) => ({
      linked: (await adminDb('stow_tasks').where({ shop_id: s.shopId }).whereNotNull('return_job_id')).length,
      stow: (await adminDb('stow_tasks').where({ shop_id: s.shopId })).length,
      returns: (await adminDb('return_jobs').where({ shop_id: s.shopId })).length,
    });
    const [s, other] = [await shop(), await shop()];
    await linkedStow(s);
    await linkedStow(other);
    expect(await rows(s)).toEqual({ linked: 2, stow: 2, returns: 1 });
    await uninstall(s);
    expect((await signed(s, 'shop/redact', { shop_id: s.shopId, shop_domain: s.domain }).req).status).toBe(200);
    expect(await adminDb('shopify_privacy_shop_erasures').where({ shop_id: s.shopId }).first()).toBeDefined();
    expect(await rows(s)).toEqual({ linked: 0, stow: 0, returns: 0 });
    expect(await rows(other)).toEqual({ linked: 2, stow: 2, returns: 1 });
  });
});

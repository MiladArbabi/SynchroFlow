/** GH-1076 M2 D03/D05 + PRIVACY-FENCE-01. Run only through the canonical disposable PostgreSQL harness. */
import crypto from 'crypto';
import request from 'supertest';
import db, { setTenantContext, systemQuery, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { createApp } from 'api-src/bootstrap/express';
import { Client } from 'pg';
import knexFactory, { type Knex } from 'knex';
import { assertSecurityPostconditions, up as up0266, down as down0266 } from '../../../apps/backend/migrations/20261222120000_0266_shopify_customer_redaction';
import { assertSecurityPostconditions as assert0220 } from '../../../apps/backend/migrations/20261021130000_0220_add_state_bound_shopify_reconnect_proof';

jest.setTimeout(120_000);
const app = createApp();
const secret = 'privacy-d03-test-secret';
beforeAll(() => { process.env.SHOPIFY_WEBHOOK_SECRET = secret; process.env.SHOPIFY_API_SECRET ||= 'privacy-d03-api-secret'; });
const adminDb = knexFactory({ client: 'pg', pool: { min: 0, max: 2 }, connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD } });
afterAll(async () => { await adminDb.destroy(); await db.destroy(); });

/** Credential row; credential_generation advances on token rotation and is NOT the D05 epoch. */
async function setGeneration(shopId: number, installationId: number, generation: number) {
  await adminDb.raw(`INSERT INTO shopify_admin_credentials (shop_id, installation_id, credential_state, credential_generation)
    VALUES (?, ?, 'ACTIVE', ?) ON CONFLICT (installation_id) DO UPDATE SET credential_generation = EXCLUDED.credential_generation`,
    [shopId, installationId, generation]);
}

async function shop() {
  const suffix = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async trx => {
    const id = await createTenantShop(trx, `privacy-d03-${suffix}`);
    await setTenantContext(trx, id);
    return id;
  });
  const domain = `privacy-d03-${suffix}.myshopify.com`;
  const [installation] = await withTenant(shopId, trx => trx('shopify_app_installations')
    .insert({ shop_id: shopId, shop_domain: domain, scopes: 'read_customers', uninstalled_at: null })
    .returning('id'));
  await setGeneration(shopId, Number(installation.id), 1);
  return { shopId, domain, installationId: Number(installation.id) };
}

function signed(domain: string, eventId: string, customerId: number) {
  const payload = JSON.stringify({ shop_domain: domain, customer: { id: customerId } });
  return request(app).post('/api/v1/shopify/webhooks')
    .set('Content-Type', 'application/json')
    .set('X-Shopify-Topic', 'customers/redact')
    .set('X-Shopify-Shop-Domain', domain)
    .set('X-Shopify-Webhook-Id', eventId)
    .set('X-Shopify-Triggered-At', new Date().toISOString())
    .set('X-Shopify-Hmac-Sha256', crypto.createHmac('sha256', secret).update(payload).digest('base64'))
    .send(payload);
}

it('anonymizes target data, preserves business truth and fences replay', async () => {
  const a = await shop();
  const b = await shop();
  const targetId = 12345;
  const otherId = 67890;
  const hash = crypto.createHash('sha256').update(`${a.shopId}:${targetId}`).digest('hex');
  const otherHash = crypto.createHash('sha256').update(`${a.shopId}:${otherId}`).digest('hex');
  const orderId = crypto.randomUUID();
  const otherOrderId = crypto.randomUUID();
  const now = new Date();
  await withTenant(a.shopId, async trx => {
    await trx('customers').insert([
      { shop_id: a.shopId, external_customer_id: hash, email: 'target@test.example', first_name: 'Target' },
      { shop_id: a.shopId, external_customer_id: otherHash, email: 'other@test.example', first_name: 'Other' },
    ]);
    await trx('orders').insert([
      { lasyncro_order_id: orderId, shop_id: a.shopId, currency: 'USD', total_price: '10.00',
        subtotal_price: '10.00', total_tax: '0.00', payment_state: 'paid', customer_hashed_id: hash,
        shipping_name: 'Target Recipient', shipping_address1: 'Target Street',
        order_created_at: now, order_updated_at: now, created_at: now, updated_at: now },
      { lasyncro_order_id: otherOrderId, shop_id: a.shopId, currency: 'USD', total_price: '20.00',
        subtotal_price: '20.00', total_tax: '0.00', payment_state: 'paid', customer_hashed_id: otherHash,
        shipping_name: 'Other Recipient', order_created_at: now, order_updated_at: now,
        created_at: now, updated_at: now },
    ]);
    await trx('external_order_identity_map').insert({ shop_id: a.shopId,
      lasyncro_order_id: orderId, platform: 'shopify', external_order_id: '987654321' });
    await trx('integration_webhook_events').insert({ shop_id: a.shopId, integration: 'shopify',
      external_event_id: crypto.randomUUID(), idempotency_key: crypto.randomUUID(),
      event_type: 'orders/create', verified: true,
      payload: { id: 987654321, total_price: '10.00', quantity: 2,
        customer: { id: targetId, email: 'target@test.example' }, shipping_address: { name: 'Target Recipient' } } });
    // Persisted Shopify Order resource shape (orders/create webhook body).
    await trx('domain_events').insert({ shop_id: a.shopId, event_type: 'orders/create', event_time: now,
      event_payload: { id: 987654321, name: '#1001', total_price: '10.00', currency: 'USD', quantity: 2,
        email: 'target@test.example', contact_email: 'target@test.example', phone: '+46701234567',
        browser_ip: '203.0.113.7', note: 'Ring Target Recipient at the side door',
        note_attributes: [{ name: 'gift_message', value: 'Happy birthday Target' }],
        client_details: { browser_ip: '203.0.113.7', user_agent: 'Mozilla/5.0' },
        customer: { id: targetId, email: 'target@test.example', first_name: 'Target', last_name: 'Recipient',
          currency: 'USD', default_address: { address1: 'Target Street 1', zip: '11122' } },
        billing_address: { name: 'Target Recipient', address1: 'Target Street 1', city: 'Stockholm' },
        shipping_address: { name: 'Target Recipient', address1: 'Target Street 1', phone: '+46701234567' },
        line_items: [{ id: 1, title: 'Shirt', sku: 'SKU-1', quantity: 2, price: '5.00',
          properties: [{ name: 'Engraving', value: 'Target Recipient' }] }],
        fulfillments: [{ id: 5, status: 'success', tracking_number: 'TARGET-TRACK',
          destination: { first_name: 'Target', address1: 'Target Street 1' } }],
        shipping_lines: [{ title: 'Standard', price: '0.00' }],
        metafields_like: { deliver_to: 'Target Recipient', free_text: 'ping target@test.example if late' } } });
    await trx('order_shipment_tracking').insert({ shop_id: a.shopId, lasyncro_order_id: orderId,
      carrier_code: 'shippo', tracking_number: 'TARGET-TRACK', label_pdf: Buffer.from('recipient label') });
  });
  await withTenant(b.shopId, trx => trx('customers').insert({ shop_id: b.shopId,
    external_customer_id: crypto.createHash('sha256').update(`${b.shopId}:${targetId}`).digest('hex'),
    email: 'tenant-b@test.example' }));

  const eventId = crypto.randomUUID();
  await signed(a.domain, eventId, targetId).expect(200);
  await signed(a.domain, eventId, targetId).expect(200);
  const receipt = await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
    .where({ shop_id: a.shopId, event_id: eventId }).first());
  // Database redaction is evidenced, but external erasure obligations remain: never COMPLETED.
  expect(receipt.status).toBe('ESCALATED');
  expect(receipt.error_code).toBe('EXTERNAL_ERASURE_OUTSTANDING');
  expect(receipt.db_redacted_at).not.toBeNull();
  expect(receipt.customer_numeric_id).toBeNull();
  expect(receipt.attempt_count).toBe(1);
  const customer = await withTenant(a.shopId, trx => trx('customers')
    .where({ shop_id: a.shopId, email: 'target@test.example' }).first());
  expect(customer).toBeUndefined();
  const order = await withTenant(a.shopId, trx => trx('orders').where({ lasyncro_order_id: orderId }).first());
  expect(order.customer_hashed_id).toBeNull();
  expect(order.shipping_name).toBeNull();
  expect(Number(order.total_price)).toBe(10);
  const other = await withTenant(a.shopId, trx => trx('customers')
    .where({ external_customer_id: otherHash }).first());
  expect(other.email).toBe('other@test.example');
  const otherOrder = await withTenant(a.shopId, trx => trx('orders')
    .where({ lasyncro_order_id: otherOrderId }).first());
  expect(otherOrder.shipping_name).toBe('Other Recipient');
  const bCustomer = await withTenant(b.shopId, trx => trx('customers').first());
  expect(bCustomer.email).toBe('tenant-b@test.example');
  const webhook = await withTenant(a.shopId, trx => trx('integration_webhook_events')
    .where({ event_type: 'orders/create' }).first());
  expect(webhook.payload.customer).toBeUndefined();
  expect(webhook.payload.total_price).toBe('10.00');
  expect(webhook.payload.quantity).toBe(2);
  const domainEvent = await withTenant(a.shopId, trx => trx('domain_events')
    .where({ event_type: 'orders/create' }).first());
  const ev = domainEvent.event_payload;
  for (const key of ['customer', 'email', 'contact_email', 'phone', 'browser_ip', 'note', 'note_attributes',
    'client_details', 'billing_address', 'shipping_address']) expect(ev[key]).toBeUndefined();
  expect(ev.line_items).toEqual([{ id: 1, title: 'Shirt', sku: 'SKU-1', quantity: 2, price: '5.00' }]);
  expect(ev.fulfillments).toEqual([{ id: 5, status: 'success' }]);
  expect(ev.metafields_like).toEqual({ free_text: 'ping [redacted] if late' });
  expect(ev).toMatchObject({ id: 987654321, name: '#1001', total_price: '10.00', currency: 'USD', quantity: 2,
    shipping_lines: [{ title: 'Standard', price: '0.00' }] });
  const serialized = JSON.stringify(ev);
  for (const pii of ['Target', 'target@', '4670123', '203.0.113', 'Mozilla', '11122']) expect(serialized).not.toContain(pii);
  // Re-invocation never repeats mutations; evidence is preserved.
  const again = await withTenant(a.shopId, trx => trx.raw(
    'SELECT public.execute_shopify_customer_redaction(?::uuid) AS r', [receipt.id]));
  expect(again.rows[0].r).toBe('DB_REDACTED_EXTERNAL_PENDING');
  const after = await withTenant(a.shopId, trx => trx('shopify_privacy_requests').where({ id: receipt.id }).first());
  expect(after.db_redacted_at).toEqual(receipt.db_redacted_at);
  expect(after.updated_at).toEqual(receipt.updated_at);
  const tracking = await withTenant(a.shopId, trx => trx('order_shipment_tracking')
    .where({ lasyncro_order_id: orderId }).first());
  expect(tracking.tracking_number).toBeNull();
  expect(tracking.label_pdf).toBeNull();

  await withTenant(a.shopId, async trx => {
    await trx('customers').insert({ shop_id: a.shopId, external_customer_id: hash,
      email: 'replayed@test.example' });
    await trx('orders').where({ lasyncro_order_id: orderId }).update({
      customer_hashed_id: hash, shipping_name: 'Replayed Recipient' });
    await trx('integration_webhook_events').insert({ shop_id: a.shopId, integration: 'shopify',
      external_event_id: crypto.randomUUID(), idempotency_key: crypto.randomUUID(),
      event_type: 'orders/create', verified: true,
      payload: { id: 987654321, customer: { id: targetId, email: 'replayed@test.example' }, total_price: '10.00' } });
  });
  expect(await withTenant(a.shopId, trx => trx('customers')
    .where({ email: 'replayed@test.example' }).count('* as count').first())).toMatchObject({ count: '0' });
  expect((await withTenant(a.shopId, trx => trx('orders')
    .where({ lasyncro_order_id: orderId }).first())).shipping_name).toBeNull();
  const replay = await withTenant(a.shopId, trx => trx('integration_webhook_events')
    .where({ event_type: 'orders/create' }).orderBy('id', 'desc').first());
  expect(replay.payload.customer).toBeUndefined();
});

it('rejects unauthorized execution and preserves normal immutable-event guards', async () => {
  const a = await shop();
  const b = await shop();
  const eventId = crypto.randomUUID();
  await signed(a.domain, eventId, 12345).expect(200);
  const receipt = await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
    .where({ event_id: eventId }).first('id'));
  await expect(withTenant(b.shopId, trx => trx.raw(
    'SELECT public.execute_shopify_customer_redaction(?::uuid)', [receipt.id])))
    .rejects.toThrow('PRIVACY_REQUEST_NOT_AUTHORIZED');
  const otherEvent = await withTenant(a.shopId, trx => trx('domain_events').insert({
    shop_id: a.shopId, event_type: 'unrelated/test', event_time: new Date(),
    event_payload: { quantity: 3 },
  }).returning('id'));
  await expect(withTenant(a.shopId, trx => trx('domain_events')
    .where({ id: otherEvent[0].id }).update({ event_payload: { quantity: 4 } })))
    .rejects.toThrow('domain_events is immutable');
  const role = await systemQuery(db.raw(`SELECT rolcanlogin, rolsuper, rolbypassrls
    FROM pg_roles WHERE rolname = 'sf_privacy_executor'`));
  expect(role.rows[0]).toEqual({ rolcanlogin: false, rolsuper: false, rolbypassrls: false });
});


const conn = (user: string | undefined, password: string | undefined) => ({
  host: process.env.PGHOST, port: Number(process.env.PGPORT),
  database: process.env.PGDATABASE, user, password });

async function tenantClient(shopId: number): Promise<Client> {
  const client = new Client(conn(process.env.PGUSER, process.env.PGPASSWORD));
  await client.connect();
  await client.query('BEGIN');
  await client.query("SELECT set_config('app.current_tenant', $1, true)", [String(shopId)]);
  return client;
}

async function redactReceipt(a: { shopId: number; domain: string; installationId: number }, customerId: number) {
  // Durable PENDING receipt without inline processing, to control timing.
  const [row] = await withTenant(a.shopId, trx => trx('shopify_privacy_requests').insert({
    shop_id: a.shopId, shop_domain: a.domain, event_id: crypto.randomUUID(),
    topic: 'customers/redact', customer_numeric_id: String(customerId),
    installation_id: a.installationId, installation_epoch: 0, shopify_triggered_at: new Date(), payload_sha256: crypto.randomBytes(32).toString('hex'), status: 'PENDING',
  }).returning('id'));
  return String(row.id);
}

it('rejects missing, invalid and inappropriate requests without changing data', async () => {
  const a = await shop();
  const hash = crypto.createHash('sha256').update(`${a.shopId}:555`).digest('hex');
  await withTenant(a.shopId, trx => trx('customers').insert({ shop_id: a.shopId,
    external_customer_id: hash, email: 'keep@test.example' }));
  const exec = (shopId: number | null, id: string) => shopId === null
    ? systemQuery(db.raw('SELECT public.execute_shopify_customer_redaction(?::uuid)', [id]))
    : withTenant(shopId, trx => trx.raw('SELECT public.execute_shopify_customer_redaction(?::uuid)', [id]));
  await expect(exec(a.shopId, crypto.randomUUID())).rejects.toThrow('PRIVACY_REQUEST_NOT_AUTHORIZED');
  const dataRequest = crypto.randomUUID();
  const [dr] = await withTenant(a.shopId, trx => trx('shopify_privacy_requests').insert({
    shop_id: a.shopId, shop_domain: a.domain, event_id: dataRequest, topic: 'customers/data_request',
    customer_numeric_id: '555', installation_id: a.installationId, status: 'PENDING' }).returning('id'));
  await expect(exec(a.shopId, String(dr.id))).rejects.toThrow('PRIVACY_REQUEST_NOT_AUTHORIZED');
  const [escalated] = await withTenant(a.shopId, trx => trx('shopify_privacy_requests').insert({
    shop_id: a.shopId, shop_domain: a.domain, event_id: crypto.randomUUID(), topic: 'customers/redact',
    customer_numeric_id: '555', installation_id: a.installationId, status: 'ESCALATED' }).returning('id'));
  await expect(exec(a.shopId, String(escalated.id))).rejects.toThrow('PRIVACY_REQUEST_NOT_PROCESSABLE');
  const [noCustomer] = await withTenant(a.shopId, trx => trx('shopify_privacy_requests').insert({
    shop_id: a.shopId, shop_domain: a.domain, event_id: crypto.randomUUID(), topic: 'customers/redact',
    customer_numeric_id: null, installation_id: a.installationId, status: 'PENDING' }).returning('id'));
  await expect(exec(a.shopId, String(noCustomer.id))).rejects.toThrow('PRIVACY_REQUEST_NOT_PROCESSABLE');
  const valid = await redactReceipt(a, 555);
  // systemQuery carries a non-tenant sentinel: no receipt is visible to it.
  await expect(exec(null, valid)).rejects.toThrow('PRIVACY_REQUEST_NOT_AUTHORIZED');
  const tenantless = new Client(conn(process.env.PGUSER, process.env.PGPASSWORD));
  await tenantless.connect();
  try {
    // Role-default session tenant is a non-tenant sentinel: receipt invisible.
    await expect(tenantless.query('SELECT public.execute_shopify_customer_redaction($1::uuid)', [valid]))
      .rejects.toThrow('PRIVACY_REQUEST_NOT_AUTHORIZED');
    await tenantless.query("SELECT set_config('app.current_tenant', '', false)");
    await expect(tenantless.query('SELECT public.execute_shopify_customer_redaction($1::uuid)', [valid]))
      .rejects.toThrow('PRIVACY_TENANT_REQUIRED');
  } finally { await tenantless.end(); }
  expect((await withTenant(a.shopId, trx => trx('shopify_privacy_requests').where({ id: valid }).first())).status)
    .toBe('PENDING');
  // Signed webhook without a resolvable customer id stays escalated.
  const payload = JSON.stringify({ shop_domain: a.domain, customer: {} });
  const unresolved = crypto.randomUUID();
  await request(app).post('/api/v1/shopify/webhooks').set('Content-Type', 'application/json')
    .set('X-Shopify-Topic', 'customers/redact').set('X-Shopify-Shop-Domain', a.domain)
    .set('X-Shopify-Webhook-Id', unresolved)
    .set('X-Shopify-Hmac-Sha256', crypto.createHmac('sha256', secret).update(payload).digest('base64'))
    .send(payload).expect(200);
  const row = await withTenant(a.shopId, trx => trx('shopify_privacy_requests').where({ event_id: unresolved }).first());
  expect(row).toMatchObject({ status: 'ESCALATED', error_code: 'CUSTOMER_ID_UNRESOLVED' });
  const kept = await withTenant(a.shopId, trx => trx('customers').where({ external_customer_id: hash }).first());
  expect(kept.email).toBe('keep@test.example');
  expect(await withTenant(a.shopId, trx => trx('shopify_redacted_customers').count('* as c').first()))
    .toMatchObject({ c: '0' });
});

it('concurrent synchronization cannot restore erased identity in either commit order', async () => {
  const a = await shop();
  const hash = crypto.createHash('sha256').update(`${a.shopId}:777`).digest('hex');
  // Order 1: sync writes first (uncommitted); redaction waits, then erases it.
  const sync = await tenantClient(a.shopId);
  await sync.query(`INSERT INTO customers (shop_id, external_customer_id, email) VALUES ($1,$2,'race1@test.example')`, [a.shopId, hash]);
  const first = await redactReceipt(a, 777);
  const redaction = withTenant(a.shopId, trx => trx.raw('SELECT public.execute_shopify_customer_redaction(?::uuid)', [first]));
  await new Promise(r => setTimeout(r, 300));
  await sync.query('COMMIT'); await sync.end();
  await redaction;
  expect(await withTenant(a.shopId, trx => trx('customers').where({ email: 'race1@test.example' }).count('* as c').first()))
    .toMatchObject({ c: '0' });

  // Order 2: redaction holds the customer lock; sync blocks, then is fenced.
  const second = await redactReceipt(a, 777);
  const redactor = await tenantClient(a.shopId);
  await redactor.query('SELECT public.execute_shopify_customer_redaction($1::uuid)', [second]);
  const late = await tenantClient(a.shopId);
  const lateWrite = late.query(`INSERT INTO customers (shop_id, external_customer_id, email) VALUES ($1,$2,'race2@test.example')`, [a.shopId, hash]);
  await new Promise(r => setTimeout(r, 300));
  await redactor.query('COMMIT'); await redactor.end();
  await lateWrite; await late.query('COMMIT'); await late.end();
  expect(await withTenant(a.shopId, trx => trx('customers').where({ email: 'race2@test.example' }).count('* as c').first()))
    .toMatchObject({ c: '0' });
  const statuses = await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
    .whereIn('id', [first, second]).pluck('status'));
  expect(statuses).toEqual(['ESCALATED', 'ESCALATED']);
});

it('sf_app cannot sanitize immutable events itself, even with the exact scrubbed value', async () => {
  const a = await shop();
  const [event] = await withTenant(a.shopId, trx => trx('domain_events').insert({
    shop_id: a.shopId, event_type: 'unrelated/test', event_time: new Date(),
    event_payload: { quantity: 3, email: 'x@test.example' } }).returning('id'));
  await expect(withTenant(a.shopId, trx => trx.raw(
    'UPDATE domain_events SET event_payload = public.privacy_scrub_jsonb(event_payload) WHERE id = ?', [event.id])))
    .rejects.toThrow('domain_events is immutable');
  await expect(withTenant(a.shopId, trx => trx('domain_events').where({ id: event.id }).delete()))
    .rejects.toThrow('domain_events is immutable');
});

describe('PRIVACY-FENCE-01 reconnect assertion', () => {
  let admin: Knex;
  beforeAll(() => { admin = knexFactory({ client: 'pg', connection: conn(process.env.PGMIGRATION_USER, process.env.PGMIGRATION_PASSWORD), pool: { min: 0, max: 1 } }); });
  afterAll(async () => { await admin.destroy(); });
  const probe = (mutate: string) => admin.transaction(async trx => {
    if (mutate) await trx.raw(mutate);
    await assertSecurityPostconditions(trx);
    throw new Error('PROBE_ROLLBACK');
  });

  it('holds on the migrated catalog', async () => {
    await expect(probe('')).rejects.toThrow('PROBE_ROLLBACK');
  });
  it.each([
    ['an unexpected domain_events trigger', `CREATE FUNCTION public.probe_noop() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RETURN NEW; END$$;
      CREATE TRIGGER zz_probe BEFORE INSERT ON domain_events FOR EACH ROW EXECUTE FUNCTION public.probe_noop()`, 'RECONNECT_INTENT_TRIGGER_INVALID'],
    ['a disabled privacy fence', 'ALTER TABLE domain_events DISABLE TRIGGER privacy_domain_event_fence', 'RECONNECT_INTENT_TRIGGER_INVALID'],
    ['a dropped privacy fence', 'DROP TRIGGER privacy_domain_event_fence ON domain_events', 'RECONNECT_INTENT_TRIGGER_INVALID'],
    ['a dropped immutable guard', 'DROP TRIGGER domain_events_no_update ON domain_events', 'RECONNECT_INTENT_TRIGGER_INVALID'],
    ['an altered fence body', `CREATE OR REPLACE FUNCTION public.privacy_event_write_fence() RETURNS trigger LANGUAGE plpgsql
      SET search_path = pg_catalog, public AS $$BEGIN RETURN NEW; END$$`, 'PRIVACY_FENCE_TRIGGER_INVALID'],
    ['a SECURITY DEFINER fence', 'ALTER FUNCTION public.privacy_event_write_fence() SECURITY DEFINER', 'PRIVACY_FENCE_TRIGGER_INVALID'],
    ['an executor table-wide UPDATE', 'GRANT UPDATE ON orders TO sf_privacy_executor', 'PRIVACY_EXECUTOR_GRANTS_INVALID'],
    ['an executor DELETE outside the erasure scope', 'GRANT DELETE ON shops TO sf_privacy_executor', 'PRIVACY_EXECUTOR_GRANTS_INVALID'],
    ['an executor login', 'ALTER ROLE sf_privacy_executor LOGIN', 'PRIVACY_EXECUTOR_ROLE_INVALID'],
    ['an executor BYPASSRLS', 'ALTER ROLE sf_privacy_executor BYPASSRLS', 'PRIVACY_EXECUTOR_ROLE_INVALID'],
    ['an executor SELECT outside the read allowlist', 'GRANT SELECT ON users TO sf_privacy_executor', 'PRIVACY_EXECUTOR_GRANTS_INVALID'],
    ['an executor column SELECT on credentials', 'GRANT SELECT (credential_generation) ON shopify_admin_credentials TO sf_privacy_executor', 'PRIVACY_EXECUTOR_GRANTS_INVALID'],
    ['public epoch-helper access', 'GRANT EXECUTE ON FUNCTION public.privacy_installation_epoch(integer,integer) TO PUBLIC', 'PRIVACY_DEFINER_HELPER_INVALID'],
    ['app access to the shared-account oracle', 'GRANT EXECUTE ON FUNCTION public.privacy_user_has_other_authority(integer) TO sf_app', 'PRIVACY_DEFINER_HELPER_INVALID'],
    ['an executor DELETE on a reconnect-protected table', 'GRANT DELETE ON shopify_admin_credentials TO sf_privacy_executor', 'PRIVACY_EXECUTOR_GRANTS_INVALID'],
    ['an executor DELETE on privacy evidence', 'GRANT DELETE ON shopify_privacy_shop_erasures TO sf_privacy_executor', 'PRIVACY_EXECUTOR_GRANTS_INVALID'],
    ['an executor SELECT beyond shop_id on an erasable table', 'GRANT SELECT (email) ON users TO sf_privacy_executor', 'PRIVACY_EXECUTOR_GRANTS_INVALID'],
    ['credential-fencing helper granted to sf_app', 'GRANT EXECUTE ON FUNCTION public.privacy_shop_credentials_fenced(integer) TO sf_app', 'PRIVACY_DEFINER_HELPER_INVALID'],
    ['credential-fencing helper granted to PUBLIC', 'GRANT EXECUTE ON FUNCTION public.privacy_shop_credentials_fenced(integer) TO PUBLIC', 'PRIVACY_DEFINER_HELPER_INVALID'],
    ['credential-fencing helper re-grantable', 'GRANT EXECUTE ON FUNCTION public.privacy_shop_credentials_fenced(integer) TO sf_privacy_executor WITH GRANT OPTION', 'PRIVACY_DEFINER_HELPER_INVALID'],
    ['erasure-session helper granted explicitly to sf_app', 'GRANT EXECUTE ON FUNCTION public.privacy_erasure_active(text) TO sf_app', 'PRIVACY_DEFINER_HELPER_INVALID'],
    ['erasure-session helper PUBLIC grant revoked', 'REVOKE EXECUTE ON FUNCTION public.privacy_erasure_active(text) FROM PUBLIC', 'PRIVACY_DEFINER_HELPER_INVALID'],
    ['erasure-session helper granted to the reconnect executor', 'GRANT EXECUTE ON FUNCTION public.privacy_erasure_active(text) TO sf_shopify_reconnect_executor', 'PRIVACY_DEFINER_HELPER_INVALID'],
    ['an altered erasure-session helper body', `CREATE OR REPLACE FUNCTION public.privacy_erasure_active(shop text) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$ SELECT true $$`, 'PRIVACY_DEFINER_HELPER_INVALID'],
    ['an altered epoch helper search path', 'ALTER FUNCTION public.privacy_installation_epoch(integer,integer) SET search_path = public', 'PRIVACY_DEFINER_HELPER_INVALID'],
    ['an epoch helper owned by the executor', 'ALTER FUNCTION public.privacy_installation_epoch(integer,integer) OWNER TO sf_privacy_executor', 'PRIVACY_DEFINER_HELPER_INVALID'],
    ['a shared-account helper made SECURITY INVOKER', 'ALTER FUNCTION public.privacy_user_has_other_authority(integer) SECURITY INVOKER', 'PRIVACY_DEFINER_HELPER_INVALID'],
    ['public executor access', 'GRANT EXECUTE ON FUNCTION public.execute_shopify_customer_redaction(uuid) TO PUBLIC', 'PRIVACY_EXECUTOR_FUNCTION_INVALID'],
  ])('rejects %s', async (_label, mutate, code) => {
    await expect(probe(mutate)).rejects.toThrow(code);
  });
});

describe('D05 installation epoch (uninstall markers, not credential generation)', () => {
  const hashOf = (shopId: number, id: number) => crypto.createHash('sha256').update(`${shopId}:${id}`).digest('hex');
  const exec = (shopId: number, id: string) => withTenant(shopId, trx => trx.raw(
    'SELECT public.execute_shopify_customer_redaction(?::uuid) AS r', [id]));
  const epochOf = async (a: { shopId: number; installationId: number }) => Number((await withTenant(a.shopId, trx =>
    trx.raw('SELECT public.privacy_installation_epoch(?, ?) AS e', [a.shopId, a.installationId]))).rows[0].e);
  async function uninstall(a: { shopId: number; installationId: number }) {
    await adminDb.raw(`UPDATE shopify_app_installations SET uninstalled_at = now() WHERE id = ?`, [a.installationId]);
    await adminDb.raw(`INSERT INTO shopify_privacy_installation_markers (shop_id, installation_id, uninstalled_at)
      SELECT shop_id, id, uninstalled_at FROM shopify_app_installations WHERE id = ?`, [a.installationId]);
  }
  /** Reinstall as the reconnect finalizer does: clears uninstalled_at and emits the reconnect sync intent. */
  async function reinstall(a: { shopId: number; installationId: number }) {
    await new Promise(r => setTimeout(r, 20));
    await adminDb.raw(`UPDATE shopify_app_installations SET uninstalled_at = NULL WHERE id = ?`, [a.installationId]);
    await adminDb.raw(`INSERT INTO domain_events (shop_id, event_type, event_payload, event_time, event_version, external_event_id)
      VALUES (?, 'integration/sync_dispatch_requested', jsonb_build_object('installation_id', ?::integer, 'source', 'reconnect'),
        clock_timestamp(), 1, ?)`, [a.shopId, a.installationId, `privacy-reinstall-${crypto.randomUUID()}`]);
  }
  async function receipt(a: { shopId: number; domain: string; installationId: number }, customer: number,
    epoch: number | null, triggeredAt: Date | null) {
    const [row] = await withTenant(a.shopId, trx => trx('shopify_privacy_requests').insert({
      shop_id: a.shopId, shop_domain: a.domain, event_id: crypto.randomUUID(), topic: 'customers/redact',
      customer_numeric_id: String(customer), installation_id: a.installationId,
      installation_epoch: epoch, shopify_triggered_at: triggeredAt, payload_sha256: crypto.randomBytes(32).toString('hex'), status: 'PENDING' }).returning('id'));
    return String(row.id);
  }
  const expectAmbiguousUntouched = async (a: { shopId: number }, id: string, hash: string, email: string) => {
    expect((await exec(a.shopId, id)).rows[0].r).toBe('ESCALATED_EPOCH_AMBIGUOUS');
    expect(await withTenant(a.shopId, trx => trx('shopify_privacy_requests').where({ id }).first()))
      .toMatchObject({ status: 'ESCALATED', error_code: 'PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS', db_redacted_at: null });
    expect((await withTenant(a.shopId, trx => trx('customers').where({ external_customer_id: hash }).first())).email).toBe(email);
  };

  it('token rotation neither invalidates a pending request nor the replay fence', async () => {
    const a = await shop();
    const hash = hashOf(a.shopId, 6161);
    const id = await receipt(a, 6161, 0, new Date());
    await setGeneration(a.shopId, a.installationId, 7); // routine refreshes
    expect((await exec(a.shopId, id)).rows[0].r).toBe('DB_REDACTED_EXTERNAL_PENDING');
    await setGeneration(a.shopId, a.installationId, 8);
    await withTenant(a.shopId, trx => trx('customers').insert({ shop_id: a.shopId,
      external_customer_id: hash, email: 'after-rotation@test.example' }));
    expect(await withTenant(a.shopId, trx => trx('customers').where({ email: 'after-rotation@test.example' })
      .count('* as c').first())).toMatchObject({ c: '0' });
    expect(await epochOf(a)).toBe(0);
  });

  it('historical epoch-less and untimed requests are escalated without erasure', async () => {
    const a = await shop();
    const hash = hashOf(a.shopId, 4242);
    await withTenant(a.shopId, trx => trx('customers').insert({ shop_id: a.shopId, external_customer_id: hash, email: 'kept@test.example' }));
    await expectAmbiguousUntouched(a, await receipt(a, 4242, null, new Date()), hash, 'kept@test.example');
    await expectAmbiguousUntouched(a, await receipt(a, 4242, 0, null), hash, 'kept@test.example');
    expect(await withTenant(a.shopId, trx => trx('shopify_redacted_customers').count('* as c').first())).toMatchObject({ c: '0' });
  });

  it('a request from before a reinstall, or delivered late across it, cannot erase newer-installation data', async () => {
    const a = await shop();
    const hash = hashOf(a.shopId, 7272);
    const beforeUninstall = new Date();
    const old = await receipt(a, 7272, 0, beforeUninstall);
    await uninstall(a);
    expect(await epochOf(a)).toBe(0); // still the same period while uninstalled
    await reinstall(a);
    expect(await epochOf(a)).toBe(1);
    await withTenant(a.shopId, trx => trx('customers').insert({ shop_id: a.shopId, external_customer_id: hash, email: 'new-install@test.example' }));
    await expectAmbiguousUntouched(a, old, hash, 'new-install@test.example');
    // Delayed delivery: received in the new period, but triggered before the reinstall.
    await expectAmbiguousUntouched(a, await receipt(a, 7272, 1, beforeUninstall), hash, 'new-install@test.example');
    // A request genuinely of the new period is honoured.
    const current = await receipt(a, 7272, 1, new Date(Date.now() + 1000));
    expect((await exec(a.shopId, current)).rows[0].r).toBe('DB_REDACTED_EXTERNAL_PENDING');
  });

  it('a redaction fences replay only within its own period; a reinstall admits new data', async () => {
    const a = await shop();
    const hash = hashOf(a.shopId, 5151);
    expect((await exec(a.shopId, await receipt(a, 5151, 0, new Date()))).rows[0].r).toBe('DB_REDACTED_EXTERNAL_PENDING');
    await uninstall(a);
    await withTenant(a.shopId, trx => trx('customers').insert({ shop_id: a.shopId, external_customer_id: hash, email: 'while-uninstalled@test.example' }));
    expect(await withTenant(a.shopId, trx => trx('customers').where({ email: 'while-uninstalled@test.example' }).count('* as c').first()))
      .toMatchObject({ c: '0' });
    await reinstall(a);
    await withTenant(a.shopId, trx => trx('customers').insert({ shop_id: a.shopId, external_customer_id: hash, email: 'new-epoch@test.example' }));
    expect((await withTenant(a.shopId, trx => trx('customers').where({ external_customer_id: hash }).first())).email)
      .toBe('new-epoch@test.example');
  });
});

it('migration 0266 runs up -> down -> up, restoring the exact 0220 contract in between', async () => {
  await expect(adminDb.transaction(async trx => {
    await down0266(trx);
    await assert0220(trx);
    await expect(trx.transaction(sp => assertSecurityPostconditions(sp))).rejects.toThrow();
    const restored = await trx.raw(`SELECT
      to_regclass('public.shopify_redacted_customers') IS NULL AS tables_gone,
      to_regprocedure('public.execute_shopify_customer_redaction(uuid)') IS NULL AS executor_gone,
      COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'schema', n.nspname,
          'table', c.relname,
          'name', t.tgname,
          'enabled', t.tgenabled::text,
          'correct_function', t.tgfoid =
            'public.privacy_completion_audit_immutable()'::regprocedure
        ) ORDER BY n.nspname, c.relname, t.tgname)
        FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE t.tgname LIKE 'privacy_%'
      ), '[]'::jsonb) AS fences,
      (SELECT prosrc FROM pg_proc WHERE oid = 'public.list_due_shopify_privacy_tenants()'::regprocedure) NOT LIKE '%customers/redact%' AS due_restored,
      NOT EXISTS (SELECT 1 FROM information_schema.column_privileges WHERE grantee = 'sf_privacy_executor') AS grants_gone,
      NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'shopify_privacy_requests' AND column_name = 'db_redacted_at') AS column_gone,
      position('PRIVACY_EXECUTOR_01' in pg_get_functiondef('public.prevent_domain_event_mutation()'::regprocedure)) = 0
        AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE position('PRIVACY_SHOP_ERASURE_BEGIN' in prosrc) > 0)
        AND NOT EXISTS (SELECT 1 FROM pg_policy WHERE polname LIKE 'privacy_erasure_%') AS guard_restored`);
    expect(restored.rows[0]).toEqual({ tables_gone: true, executor_gone: true,
      // Migration 0267 remains applied during the 0266 round-trip.
      fences: [{
        schema: 'public',
        table: 'shopify_privacy_completion_audit',
        name: 'privacy_completion_audit_immutable',
        enabled: 'O',
        correct_function: true,
      }], due_restored: true,
      grants_gone: true, column_gone: true, guard_restored: true });
    await up0266(trx);
    await assertSecurityPostconditions(trx);
    throw new Error('UP_DOWN_UP_ROLLBACK');
  })).rejects.toThrow('UP_DOWN_UP_ROLLBACK');
});

describe('PRIVACY-HELPERS-01 tenant binding', () => {
  const asApp = async <T>(tenant: string | null, fn: (c: Client) => Promise<T>) => {
    const c = new Client(conn(process.env.PGUSER, process.env.PGPASSWORD));
    await c.connect();
    try {
      await c.query('BEGIN');
      if (tenant !== null) await c.query(`SELECT set_config('app.current_tenant', $1, true)`, [tenant]);
      return await fn(c);
    } finally { await c.query('ROLLBACK').catch(() => undefined); await c.end(); }
  };
  const epoch = (c: Client, a: { shopId: number; installationId: number }) =>
    c.query('SELECT public.privacy_installation_epoch($1, $2) AS e', [a.shopId, a.installationId]).then(r => r.rows[0].e);

  it('the epoch helper answers only for an explicit matching tenant', async () => {
    const a = await shop();
    const b = await shop();
    expect(await asApp(String(a.shopId), c => epoch(c, a))).toBe('0');
    expect(await asApp(null, c => epoch(c, a))).toBeNull();          // missing (session default)
    expect(await asApp('', c => epoch(c, a))).toBeNull();            // empty
    expect(await asApp(String(b.shopId), c => epoch(c, a))).toBeNull(); // mismatched
  });

  it('the shared-account helper returns NULL for a user outside the current tenant', async () => {
    const a = await shop();
    const b = await shop();
    const [outsider] = await withTenant(b.shopId, trx => trx('users').insert({ shop_id: b.shopId, role: 'operator',
      email: `outsider-${crypto.randomUUID()}@test.invalid`, password_hash: 'synthetic-test-only' }).returning('id'));
    const [insider] = await withTenant(a.shopId, trx => trx('users').insert({ shop_id: a.shopId, role: 'operator',
      email: `insider-${crypto.randomUUID()}@test.invalid`, password_hash: 'synthetic-test-only' }).returning('id'));
    const ask = (user: number) => adminDb.transaction(async trx => {
      await trx.raw(`SELECT set_config('app.current_tenant', ?, true)`, [String(a.shopId)]);
      await trx.raw('SET LOCAL ROLE sf_privacy_executor');
      return (await trx.raw('SELECT public.privacy_user_has_other_authority(?) AS r', [user])).rows[0].r;
    });
    expect(await ask(Number(outsider.id))).toBeNull();
    expect(await ask(Number(insider.id))).toBe(false);
  });

  it('a fence without tenant context fails closed against tombstones of any period', async () => {
    const a = await shop();
    const hash = crypto.createHash('sha256').update(`${a.shopId}:9191`).digest('hex');
    const [req] = await adminDb('shopify_privacy_requests').insert({ shop_id: a.shopId, shop_domain: a.domain,
      event_id: crypto.randomUUID(), topic: 'customers/redact', customer_numeric_id: '9191',
      installation_id: a.installationId, installation_epoch: 0, shopify_triggered_at: new Date(), payload_sha256: crypto.randomBytes(32).toString('hex'), status: 'PENDING' }).returning('id');
    await adminDb('shopify_redacted_customers').insert({ shop_id: a.shopId, customer_hash: hash,
      installation_id: a.installationId, installation_epoch: 0, request_id: req.id });
    // No app.current_tenant: the epoch helper yields NULL, and the fence still matches the tombstone.
    const [row] = await adminDb('customers').insert({ shop_id: a.shopId, external_customer_id: hash,
      email: 'no-tenant@test.example', first_name: 'NoTenant' }).returning(['id', 'email', 'first_name', 'external_customer_id']);
    expect(row).toMatchObject({ email: null, first_name: null, external_customer_id: null });
  });
});

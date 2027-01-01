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
import * as m0289 from '../../../apps/backend/migrations/20270113120000_0289_privacy_erasure_session_authority';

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

const L2_TABLES = ['opening_cohort_supersession_receipts', 'opening_supplement_identity_captures',
  'opening_supplement_identity_scans'] as const;

/** One cohort receipt, one identity capture and one scan, written as the runtime role. */
async function seedOpeningEvidence(s: Shop) {
  const warehouseId = crypto.randomUUID();
  const root = `WH-${s.shopId}-ROOT`;
  const productId = crypto.randomUUID();
  const variantId = crypto.randomUUID();
  await withTenant(s.shopId, async trx => {
    await trx('warehouses').insert({ warehouse_id: warehouseId, shop_id: s.shopId, name: 'L2 privacy warehouse',
      root_location_code: root, is_default: true, active: true, external_location_id: `${s.shopId}0007` });
    await trx('warehouse_locations').insert([
      { shop_id: s.shopId, warehouse_id: warehouseId, location_code: root, type: 'warehouse',
        parent_location_code: null, active: true, zone_type: null },
      { shop_id: s.shopId, warehouse_id: warehouseId, location_code: 'P-1', type: 'bin',
        parent_location_code: root, active: true, zone_type: 'pick' },
    ]);
    await trx('products').insert({ lasyncro_product_id: productId, shop_id: s.shopId, title: 'L2 privacy product',
      status: 'active', product_type: 'physical' });
    await trx('variants').insert({ lasyncro_variant_id: variantId, lasyncro_product_id: productId, shop_id: s.shopId,
      sku: `L2P-${variantId.slice(0, 8)}`, title: 'L2 privacy variant', unit_cost: '1.00', status: 'active' });
    const [task] = await trx('inventory_recount_tasks').insert({ shop_id: s.shopId, warehouse_id: warehouseId,
      label: `CNT-${s.shopId}-P1`, scope: 'location', scope_location_code: 'P-1', purpose: 'opening_inventory',
      status: 'committed', blind: true, created_by: s.ownerId, committed_at: new Date() }).returning('recount_task_id');
    const [line] = await trx('inventory_recount_lines').insert({ shop_id: s.shopId, recount_task_id: task.recount_task_id,
      lasyncro_variant_id: variantId, location_code: 'P-1', expected_quantity: 0, counted_quantity: 1 })
      .returning('recount_line_id');
    const [unit] = await trx('inventory_units').insert({ lasyncro_unit_id: `LSU-L2P-${s.shopId}`, shop_id: s.shopId,
      lasyncro_variant_id: variantId, recount_line_id: line.recount_line_id, receive_job_line_id: null,
      receive_sequence: 1, source: 'opening_inventory_reconcile', status: 'stowed', current_location_code: 'P-1',
      reprint_count: 0, received_at: new Date() }).returning('id');
    await trx('opening_cohort_supersession_receipts').insert({ shop_id: s.shopId, receipt_id: crypto.randomUUID(),
      recount_line_id: line.recount_line_id, recount_task_id: task.recount_task_id,
      supplements_task_id: task.recount_task_id, lasyncro_variant_id: variantId, location_code: 'P-1',
      operator_id: s.ownerId, original_quantity: 2, counted_quantity: 0,
      cohort_unit_ids: [crypto.randomUUID(), crypto.randomUUID()], origin_line_ids: [line.recount_line_id],
      cohort_fingerprint: 'fingerprint', stock_version: new Date() });
    await trx('opening_supplement_identity_captures').insert({ shop_id: s.shopId, recount_line_id: line.recount_line_id,
      capture_id: crypto.randomUUID(), recount_task_id: task.recount_task_id, supplements_task_id: task.recount_task_id,
      lasyncro_variant_id: variantId, location_code: 'P-1', opened_by: s.ownerId });
    await trx('opening_supplement_identity_scans').insert({ shop_id: s.shopId, recount_line_id: line.recount_line_id,
      unit_id: unit.id, lasyncro_unit_id: `LSU-L2P-${s.shopId}`, scanned_value: `LSU-L2P-${s.shopId}`,
      scanned_by: s.ownerId });
  });
}

const openingEvidenceCounts = async (shopId: number) => {
  const out: Record<string, number> = {};
  for (const t of L2_TABLES) out[t] = Number((await adminDb(t).where({ shop_id: shopId }).count('* as c').first())!.c);
  return out;
};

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
    expect(operatorDeliveries[0]).toContain('LaSyncro privacy erasure completed');
    expect(operatorDeliveries[0]).not.toMatch(/escalated/i);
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

  it('PRIV-L2 erases opening cohort and identity-capture evidence for the redacted shop only', async () => {
    const a = await shop();
    const b = await shop();
    await seedOpeningEvidence(a);
    await seedOpeningEvidence(b);
    const one = Object.fromEntries(L2_TABLES.map(t => [t, 1]));
    expect(await openingEvidenceCounts(a.shopId)).toEqual(one);
    // Customer erasures stopped on their identity keep it for the founder, but not beyond the shop's own erasure.
    const stopped = { topic: 'customers/redact', status: 'ESCALATED', error_code: 'CUSTOMER_ID_UNRESOLVED',
      customer_email_digest: 'a'.repeat(64), requested_order_ids: ['1'] };
    for (const s of [a, b]) await adminDb('shopify_privacy_requests').insert({ ...stopped, shop_id: s.shopId,
      shop_domain: s.domain, event_id: crypto.randomUUID() });
    const stoppedOf = (s: { shopId: number }) => adminDb('shopify_privacy_requests')
      .where({ shop_id: s.shopId, topic: 'customers/redact' }).first('customer_email_digest', 'requested_order_ids');

    await uninstall(a);
    expect((await shopRedact(a)).status).toBe(200);
    const receipt = await receiptOf(a);
    expect(receipt).toMatchObject({ status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING' });
    expect(receipt.db_redacted_at).not.toBeNull();
    expect(await stoppedOf(a)).toEqual({ customer_email_digest: null, requested_order_ids: null });
    expect(await stoppedOf(b)).toEqual({ customer_email_digest: 'a'.repeat(64), requested_order_ids: ['1'] });
    expect(await residualTables(a.shopId)).toEqual([]);
    expect(await openingEvidenceCounts(a.shopId)).toEqual(Object.fromEntries(L2_TABLES.map(t => [t, 0])));

    // The other shop's evidence survives, and the runtime role still cannot delete it.
    expect(await openingEvidenceCounts(b.shopId)).toEqual(one);
    for (const table of L2_TABLES) {
      await expect(withTenant(b.shopId, trx => trx(table).where({ shop_id: b.shopId }).del()))
        .rejects.toThrow(/permission denied|IMMUTABLE/);
    }
    expect(await openingEvidenceCounts(b.shopId)).toEqual(one);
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

  it('only the executor holds privileges on erasure sessions', async () => {
    const a = await shop();
    const statements = [
      'SELECT * FROM shopify_privacy_erasure_sessions',
      `INSERT INTO shopify_privacy_erasure_sessions (txid, erasing_tenant) VALUES (txid_current(), ${a.shopId})`,
      `UPDATE shopify_privacy_erasure_sessions SET erasing_tenant = ${a.shopId}`,
      'DELETE FROM shopify_privacy_erasure_sessions',
      'TRUNCATE shopify_privacy_erasure_sessions',
    ];
    for (const sql of statements) {
      await expect(withTenant(a.shopId, trx => trx.raw(sql))).rejects.toThrow(/permission denied for table/);
    }
    await expect(withTenant(a.shopId, trx => trx.raw('SET LOCAL ROLE sf_privacy_executor'))).rejects.toThrow(/permission denied to set role/);
    expect((await withTenant(a.shopId, trx => trx.raw('SELECT public.privacy_erasure_active(?) AS active', [String(a.shopId)]))).rows)
      .toEqual([{ active: false }]);
  });

  it('the runtime role only reads redaction and erasure records, and what they protect stays protected', async () => {
    const a = await shop();
    const hash = (id: number) => crypto.createHash('sha256').update(`${a.shopId}:${id}`).digest('hex');
    const orderId = crypto.randomUUID();
    const now = new Date();
    await withTenant(a.shopId, async trx => {
      await trx('customers').insert([1, 2].map(id => ({ shop_id: a.shopId, external_customer_id: hash(id), email: `c${id}@test.example` })));
      await trx('orders').insert({ lasyncro_order_id: orderId, shop_id: a.shopId, currency: 'USD', total_price: '1.00',
        subtotal_price: '1.00', total_tax: '0.00', payment_state: 'paid', customer_hashed_id: hash(1), shipping_name: 'Recipient',
        order_created_at: now, order_updated_at: now, created_at: now, updated_at: now });
    });
    const payload = JSON.stringify({ shop_domain: a.domain, customer: { id: 1 } });
    await request(app).post('/api/v1/shopify/webhooks').set('Content-Type', 'application/json')
      .set('X-Shopify-Topic', 'customers/redact').set('X-Shopify-Shop-Domain', a.domain)
      .set('X-Shopify-Webhook-Id', crypto.randomUUID()).set('X-Shopify-Triggered-At', now.toISOString())
      .set('X-Shopify-Hmac-Sha256', crypto.createHmac('sha256', secret).update(payload).digest('base64')).send(payload).expect(200);
    const redaction = await adminDb('shopify_privacy_requests').where({ shop_id: a.shopId, topic: 'customers/redact' }).first();
    expect(redaction).toMatchObject({ error_code: 'EXTERNAL_ERASURE_OUTSTANDING', db_redacted_at: expect.any(Date) });

    const rows: Record<string, Record<string, unknown>> = {
      shopify_redacted_customers: { shop_id: a.shopId, customer_hash: hash(2), installation_id: a.installationId,
        installation_epoch: 0, request_id: redaction.id },
      shopify_redacted_order_links: { shop_id: a.shopId, lasyncro_order_id: orderId, customer_hash: hash(2), installation_id: a.installationId + 1 },
      shopify_privacy_shop_erasures: { shop_id: a.shopId, installation_id: a.installationId, installation_epoch: 0,
        request_id: redaction.id, evidence: '{}' },
    };
    const readOnly = async (expected: Record<string, number>) => {
      for (const [table, row] of Object.entries(rows)) {
        expect(await withTenant(a.shopId, trx => trx(table).select('*'))).toHaveLength(expected[table]);
        for (const write of [
          (trx: any) => trx(table).insert(row), (trx: any) => trx(table).update({ installation_id: 0 }),
          (trx: any) => trx(table).delete(), (trx: any) => trx.raw(`TRUNCATE ${table}`),
        ]) await expect(withTenant(a.shopId, write)).rejects.toThrow(`permission denied for table ${table}`);
      }
    };
    await readOnly({ shopify_redacted_customers: 1, shopify_redacted_order_links: 1, shopify_privacy_shop_erasures: 0 });

    // The fences still read them as the caller: the redacted customer and order stay blank, the other customer is untouched.
    await withTenant(a.shopId, async trx => {
      expect(await trx('customers').insert({ shop_id: a.shopId, external_customer_id: hash(1), email: 'back@test.example' }).returning('email'))
        .toEqual([{ email: null }]);
      expect(await trx('orders').where({ lasyncro_order_id: orderId }).update({ shipping_name: 'Back' }).returning('shipping_name'))
        .toEqual([{ shipping_name: null }]);
      expect(await trx('customers').where({ external_customer_id: hash(2) }).update({ first_name: 'Two' }).returning('email'))
        .toEqual([{ email: 'c2@test.example' }]);
    });

    // A verified shop erasure completes, and its own record is read-only as well.
    await uninstall(a);
    expect((await shopRedact(a)).status).toBe(200);
    expect(await receiptOf(a)).toMatchObject({ error_code: 'EXTERNAL_ERASURE_OUTSTANDING', db_redacted_at: expect.any(Date) });
    expect(await residualTables(a.shopId)).toEqual([]);
    await readOnly({ shopify_redacted_customers: 0, shopify_redacted_order_links: 0, shopify_privacy_shop_erasures: 1 });
    await expect(withTenant(a.shopId, trx => trx('customers').insert({ shop_id: a.shopId, external_customer_id: hash(2), email: 'late@test.example' })))
      .rejects.toThrow(/PRIVACY_SHOP_ERASED/);
  });

  it('0289 sets those privileges, refuses an unexpected writer, repeats safely, and DOWN keeps them', async () => {
    const tables = ['shopify_privacy_erasure_sessions', 'shopify_privacy_shop_erasures', 'shopify_redacted_customers', 'shopify_redacted_order_links'];
    const done = new Error('rollback-0289');
    await adminDb.transaction(async trx => {
      const held = async (role: string) => {
        const { rows } = await trx.raw(`SELECT t, array(SELECT p FROM unnest(ARRAY['DELETE','INSERT','SELECT','TRUNCATE','UPDATE']) p
          WHERE has_table_privilege(?, t, p)) AS privileges FROM unnest(?::text[]) t`, [role, tables]);
        return Object.fromEntries((rows as Array<{ t: string; privileges: string[] }>).map(r => [r.t, r.privileges.join()]));
      };
      const [sessions, erasures, customers, links] = tables;
      const app = { [sessions]: '', [erasures]: 'SELECT', [customers]: 'SELECT', [links]: 'SELECT' };
      const executor = { [sessions]: 'DELETE,INSERT,SELECT', [erasures]: 'INSERT,SELECT', [customers]: 'DELETE,INSERT,SELECT', [links]: 'DELETE,INSERT,SELECT' };
      const expectHeld = async () => expect([await held('sf_app'), await held('sf_privacy_executor')]).toEqual([app, executor]);
      await expectHeld();
      await trx.raw(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${tables.join(', ')} TO sf_app`);
      expect(new Set(Object.values(await held('sf_app')))).toEqual(new Set(['DELETE,INSERT,SELECT,UPDATE']));
      await m0289.up(trx);
      await expectHeld();
      await m0289.down();
      await expectHeld();
      await m0289.up(trx);
      await expectHeld();

      const role = `privacy_writer_${crypto.randomBytes(4).toString('hex')}`;
      await trx.raw(`CREATE ROLE ${role} NOLOGIN`);
      for (const change of [...tables.map(table => `GRANT INSERT ON ${table} TO ${role}`), 'GRANT sf_privacy_executor TO sf_app',
        ...tables.map(table => `REVOKE INSERT ON ${table} FROM sf_privacy_executor`)]) {
        await expect(trx.transaction(async sp => { await sp.raw(change); await m0289.up(sp); }))
          .rejects.toThrow('PRIVACY_RECORD_GRANTS_INVALID');
      }
      throw done;
    }).catch(e => { if (e !== done) throw e; });
  });
});

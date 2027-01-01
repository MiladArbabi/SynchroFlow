/** GH-1076 M1. Run only through the canonical disposable PostgreSQL harness. */
import crypto from 'crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { Client } from 'pg';
import db, { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { createApp } from 'api-src/bootstrap/express';
import { issueTestToken } from '../../unit/helpers/auth';
import { runShopifyPrivacyRecoveryCycle, sendPrivacyEscalation } from 'api-src/api/shopify/shopifyPrivacy.service';

jest.setTimeout(120_000);
const app = createApp();
const secret = 'privacy-m1-test-secret';
beforeAll(() => { process.env.SHOPIFY_WEBHOOK_SECRET = secret; process.env.SHOPIFY_API_SECRET ||= 'privacy-m1-api-secret'; });
afterAll(async () => { await db.destroy(); });

async function shop(label: string) {
  const unique = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async trx => {
    const id = await createTenantShop(trx, `privacy-${label}-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });
  const domain = `privacy-${unique}.myshopify.com`;
  await withTenant(shopId, trx => trx('shopify_app_installations').insert({
    shop_id: shopId, shop_domain: domain, scopes: 'read_customers', uninstalled_at: null,
  }));
  return { shopId, domain };
}

/** Only for state the restricted runtime role must not be able to write. */
async function asMigrationRole<T>(work: (client: Client) => Promise<T>, shopId?: number): Promise<T> {
  const client = new Client({ host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
    user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD });
  await client.connect();
  try {
    if (shopId) await client.query("SELECT set_config('app.current_tenant', $1, false)", [String(shopId)]);
    return await work(client);
  } finally { await client.end(); }
}

function signed(domain: string, eventId: string, topic: string, customerId = 12345, body?: object) {
  const payload = JSON.stringify(body ?? { shop_domain: domain, customer: { id: customerId } });
  return request(app).post('/api/v1/shopify/webhooks')
    .set('Content-Type', 'application/json')
    .set('X-Shopify-Topic', topic)
    .set('X-Shopify-Shop-Domain', domain)
    .set('X-Shopify-Webhook-Id', eventId)
    .set('X-Shopify-Hmac-Sha256', crypto.createHmac('sha256', secret).update(payload).digest('base64'))
    .send(payload);
}

describe('Shopify privacy M1 receipt', () => {
  it('persists one tenant-bound receipt for signed duplicate data requests, without claiming completion', async () => {
    const a = await shop('a');
    const b = await shop('b');
    const eventId = crypto.randomUUID();
    await signed(a.domain, eventId, 'customers/data_request').expect(200);
    await signed(a.domain, eventId, 'customers/data_request').expect(200);
    const rows = await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ shop_id: a.shopId, event_id: eventId }));
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('REVIEW_REQUIRED');
    expect(rows[0].customer_numeric_id).toBe('12345');
    expect(rows[0].attempt_count).toBe(1);
    expect(rows[0].export_encrypted).toBeNull();
    const crossTenant = await withTenant(b.shopId, trx => trx('shopify_privacy_requests')
      .where({ id: rows[0].id }));
    expect(crossTenant).toHaveLength(0);
  });

  it('delivers only a clearly incomplete review export to a current merchant owner', async () => {
    const a = await shop('owner');
    const eventId = crypto.randomUUID();
    await signed(a.domain, eventId, 'customers/data_request').expect(200);
    const receipt = await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ shop_id: a.shopId, event_id: eventId }).first('id'));
    const makeMember = async (role: 'owner' | 'admin') => {
      const [user] = await withTenant(a.shopId, trx => trx('users').insert({
        shop_id: a.shopId, email: `${role}-${crypto.randomUUID()}@test.example`,
        password_hash: 'x', first_name: role, role,
      }).returning('id'));
      const userId = Number(user.id);
      await withTenant(a.shopId, trx => trx('shop_memberships').insert({
        shop_id: a.shopId, user_id: userId, role, revoked_at: null,
      }));
      return issueTestToken({ userId, shopId: a.shopId, roles: [role] });
    };
    const owner = await makeMember('owner');
    const admin = await makeMember('admin');
    const path = `/api/v1/settings/shop/privacy-requests/${receipt.id}/review-export`;
    await request(app).get(path).expect(401);
    await request(app).get(path).set('Authorization', `Bearer ${admin}`).expect(403);
    const response = await request(app).get(path).set('Authorization', `Bearer ${owner}`).expect(200);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.headers['content-disposition']).toContain('attachment');
    const body = typeof response.body === 'object' && Object.keys(response.body).length
      ? response.body : JSON.parse(response.text);
    expect(body.complete).toBe(false);
    expect(body.requestStatus).toBe('REVIEW_REQUIRED');
    expect(body.receiptId).toBe(receipt.id);
    const downloaded = await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ id: receipt.id }).first('review_downloaded_at'));
    expect(downloaded.review_downloaded_at).not.toBeNull();
    await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ id: receipt.id }).update({ review_available_until: new Date(Date.now() - 1_000), deadline_at: new Date(Date.now() - 1_000) }));
    // Stage 1: an outstanding request never expires by time; only completion closes the download.
    await request(app).get(path).set('Authorization', `Bearer ${owner}`).expect(200);
    await asMigrationRole(client => client.query(
      "UPDATE shopify_privacy_requests SET status = 'COMPLETED' WHERE id = $1", [receipt.id]), a.shopId);
    await request(app).get(path).set('Authorization', `Bearer ${owner}`).expect(410);
  });

  it('reclaims a failed receipt on redelivery without creating a second request', async () => {
    const a = await shop('retry');
    const eventId = crypto.randomUUID();
    await signed(a.domain, eventId, 'customers/data_request').expect(200);
    await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ shop_id: a.shopId, event_id: eventId }).update({
        status: 'FAILED', error_code: 'TEST_INTERRUPTION',
        next_attempt_at: new Date(Date.now() - 1_000),
      }));
    await signed(a.domain, eventId, 'customers/data_request').expect(200);
    const rows = await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ shop_id: a.shopId, event_id: eventId }));
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('REVIEW_REQUIRED');
    expect(rows[0].attempt_count).toBe(2);
    expect(rows[0].error_code).toBeNull();
  });

  it('recovers a due failed receipt without webhook redelivery and escalates exhausted work', async () => {
    const a = await shop('worker');
    const eventId = crypto.randomUUID();
    await signed(a.domain, eventId, 'customers/data_request').expect(200);
    await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ shop_id: a.shopId, event_id: eventId }).update({
        status: 'FAILED', error_code: 'TEST_INTERRUPTION',
        next_attempt_at: new Date(Date.now() - 1_000),
      }));
    const cycle = await runShopifyPrivacyRecoveryCycle();
    expect(cycle.examined).toBeGreaterThanOrEqual(1);
    const recovered = await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ shop_id: a.shopId, event_id: eventId }).first());
    expect(recovered.status).toBe('REVIEW_REQUIRED');
    expect(recovered.attempt_count).toBe(2);
    await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ id: recovered.id }).update({
        status: 'PROCESSING', lease_expires_at: new Date(Date.now() - 1_000),
      }));
    await runShopifyPrivacyRecoveryCycle();
    const leaseRecovered = await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ id: recovered.id }).first());
    expect(leaseRecovered.status).toBe('REVIEW_REQUIRED');
    expect(leaseRecovered.attempt_count).toBe(3);
    await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ id: recovered.id }).update({
        status: 'FAILED', attempt_count: 5,
        next_attempt_at: new Date(Date.now() - 1_000),
      }));
    await runShopifyPrivacyRecoveryCycle();
    const exhausted = await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ id: recovered.id }).first());
    expect(exhausted.status).toBe('ESCALATED');
    expect(exhausted.error_code).toBe('PRIVACY_RETRY_EXHAUSTED');
    expect(exhausted.attempt_count).toBe(5);
  });

  it('keeps a data request actionable past its persisted deadline, keeping its timestamps', async () => {
    const a = await shop('deadline');
    const eventId = crypto.randomUUID();
    await signed(a.domain, eventId, 'customers/data_request').expect(200);
    const read = () => withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ shop_id: a.shopId, event_id: eventId }).first());
    const deadline = new Date(Date.now() - 1_000);
    await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ shop_id: a.shopId, event_id: eventId }).update({
        status: 'FAILED', deadline_at: deadline, next_attempt_at: new Date(Date.now() - 1_000),
      }));
    const before = await read();
    await runShopifyPrivacyRecoveryCycle();
    const row = await read();
    expect(row).toMatchObject({ id: before.id, status: 'REVIEW_REQUIRED', error_code: null,
      review_available_until: null, deadline_at: deadline, created_at: before.created_at });
    // Day 21, not the 48-hour point, tells the founder once that the request is still open.
    const early = async () => { throw new Error('founder notified before day 21'); };
    expect(await sendPrivacyEscalation(a.shopId, String(row.id), early as never, 'ops@example.test')).toBe('skipped');
    await withTenant(a.shopId, trx => trx('shopify_privacy_requests').where({ id: row.id }).update({
      created_at: new Date(Date.now() - 21 * 86_400_000 - 1_000),
      escalation_notified_at: null, escalation_notice_next_at: null, escalation_notice_lease_until: null,
    }));
    const sent: string[] = [];
    const transport = async (delivery: { title: string }) => { sent.push(delivery.title); return { kind: 'accepted' as const }; };
    const notify = () => sendPrivacyEscalation(a.shopId, String(row.id), transport as never, 'ops@example.test');
    expect([await notify(), await notify()]).toEqual(['sent', 'skipped']);
    expect(sent).toEqual(['LaSyncro privacy request overdue']);
    expect((await read()).status).toBe('REVIEW_REQUIRED');
  });

  it('creates a minimal owner notification and in-app delivery with the receipt', async () => {
    const a = await shop('notice');
    const [user] = await withTenant(a.shopId, trx => trx('users').insert({
      shop_id: a.shopId, email: `privacy-${crypto.randomUUID()}@test.example`,
      password_hash: 'x', first_name: 'owner', role: 'owner',
    }).returning('id'));
    await withTenant(a.shopId, trx => trx('shop_memberships').insert({
      shop_id: a.shopId, user_id: Number(user.id), role: 'owner', revoked_at: null,
    }));
    const eventId = crypto.randomUUID();
    await signed(a.domain, eventId, 'customers/data_request').expect(200);
    const receipt = await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ shop_id: a.shopId, event_id: eventId }).first('id'));
    const notices = await withTenant(a.shopId, trx => trx('notification_events')
      .where({ shop_id: a.shopId, user_id: Number(user.id), condition_key: 'privacy_review_required',
        source_id: receipt.id }));
    expect(notices).toHaveLength(1);
    expect(notices[0].message).not.toContain('12345');
    const deliveries = await withTenant(a.shopId, trx => trx('notification_deliveries')
      .where({ notification_event_id: notices[0].id, channel: 'in_app' }));
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].status).toBe('delivered');
  });

  it('exports linked relational, event, shipment and carrier payloads without another customer or tenant', async () => {
    const a = await shop('coverage-a');
    const b = await shop('coverage-b');
    const customerId = '12345';
    const otherCustomerId = '67890';
    const customerHash = crypto.createHash('sha256').update(`${a.shopId}:${customerId}`).digest('hex');
    const otherHash = crypto.createHash('sha256').update(`${a.shopId}:${otherCustomerId}`).digest('hex');
    const orderId = crypto.randomUUID();
    const otherOrderId = crypto.randomUUID();
    const now = new Date();
    const ownerEmail = `privacy-owner-${crypto.randomUUID()}@test.example`;
    const [ownerRow] = await withTenant(a.shopId, trx => trx('users').insert({
      shop_id: a.shopId, email: ownerEmail, password_hash: 'x', first_name: 'owner', role: 'owner',
    }).returning('id'));
    const ownerId = Number(ownerRow.id);
    await withTenant(a.shopId, trx => trx('shop_memberships').insert({
      shop_id: a.shopId, user_id: ownerId, role: 'owner', revoked_at: null,
    }));
    await withTenant(a.shopId, async trx => {
      await trx('customers').insert([
        { shop_id: a.shopId, external_customer_id: customerHash, email: 'target@test.example', first_name: 'Target', last_name: 'Recipient' },
        { shop_id: a.shopId, external_customer_id: otherHash, email: 'other@test.example', first_name: 'Other' },
      ]);
      await trx('orders').insert([
        { lasyncro_order_id: orderId, shop_id: a.shopId, currency: 'USD', total_price: '10.00',
          subtotal_price: '10.00', total_tax: '0.00', payment_state: 'paid', customer_hashed_id: customerHash,
          shipping_name: 'Target Recipient', shipping_address1: 'Target Street',
          order_created_at: now, order_updated_at: now, created_at: now, updated_at: now },
        { lasyncro_order_id: otherOrderId, shop_id: a.shopId, currency: 'USD', total_price: '20.00',
          subtotal_price: '20.00', total_tax: '0.00', payment_state: 'paid', customer_hashed_id: otherHash,
          shipping_name: 'Other Recipient', order_created_at: now, order_updated_at: now,
          created_at: now, updated_at: now },
      ]);
      await trx('orders').where({ lasyncro_order_id: orderId }).update({
        shopify_financial_status: 'partially_refunded', current_total_price: '10.00', current_subtotal_price: '10.00',
        current_total_tax: '0.00', total_received: '10.00', total_refunded: '4.00', total_outstanding: '0.00',
        financials_source_at: now });
      await trx('refund_executions').insert([[orderId, 'target-refund', '4.00'], [otherOrderId, 'other-refund', '7.00']]
        .map(([order, external, amount]) => ({ lasyncro_refund_execution_id: crypto.randomUUID(), lasyncro_order_id: order,
          platform: 'shopify', external_refund_id: external, total_refund_amount: amount, returned_amount: amount,
          pending_amount: '0.00', executed_at: now })));
      const productId = crypto.randomUUID();
      await trx('products').insert({ lasyncro_product_id: productId, shop_id: a.shopId,
        sku: 'target-purchase', title: 'Target purchase' });
      await trx('order_line_items').insert({ lasyncro_line_item_id: crypto.randomUUID(),
        lasyncro_order_id: orderId, lasyncro_product_id: productId,
        lasyncro_variant_id: crypto.randomUUID(), sku: 'target-purchase', title: 'Target purchase',
        quantity: 2, unit_price: '5.00', line_total: '10.00', created_at: now, updated_at: now });
      await trx('external_order_identity_map').insert([
        { shop_id: a.shopId, lasyncro_order_id: orderId, platform: 'shopify', external_order_id: '987654321' },
        { shop_id: a.shopId, lasyncro_order_id: otherOrderId, platform: 'shopify', external_order_id: '987654322' },
      ]);
      await trx('integration_webhook_events').insert([
        { shop_id: a.shopId, integration: 'shopify', external_event_id: crypto.randomUUID(),
          event_type: 'orders/create', idempotency_key: crypto.randomUUID(), verified: true,
          payload: { id: 987654321, customer: { id: Number(customerId), email: 'target@test.example' },
            access_token: 'do-not-export-token' } },
        { shop_id: a.shopId, integration: 'shopify', external_event_id: crypto.randomUUID(),
          event_type: 'orders/create', idempotency_key: crypto.randomUUID(), verified: true,
          payload: { id: 987654322, customer: { id: Number(otherCustomerId), email: 'other@test.example' } } },
        { shop_id: a.shopId, integration: 'shopify', external_event_id: crypto.randomUUID(),
          event_type: 'customers/update', idempotency_key: crypto.randomUUID(), verified: true,
          payload: { customer_id: Number(customerId), email: 'target-update@test.example' } },
      ]);
      await trx('domain_events').insert([
        { shop_id: a.shopId, event_type: 'orders/create', event_time: now,
          event_payload: { id: 987654321, internal_cost: 'do-not-export-cost',
            shipping_address: { name: 'Target Recipient', address1: 'Target Street' } } },
        { shop_id: a.shopId, event_type: 'orders/create', event_time: now,
          event_payload: { id: 987654322, shipping_address: { name: 'Other Recipient' } } },
      ]);
      const [tracking] = await trx('order_shipment_tracking').insert({
        shop_id: a.shopId, lasyncro_order_id: orderId, carrier_code: 'shippo',
        tracking_number: 'TARGET-TRACK', label_url: 'https://provider.test/signed?token=secret',
        label_pdf: Buffer.from('target-label-bytes'),
      }).returning('id');
      await trx('parcel_tracking_events').insert({ shop_id: a.shopId, lasyncro_order_id: orderId,
        shipment_tracking_id: tracking.id, carrier_code: 'shippo', event_type: 'announced',
        raw_status: 'announced', event_timestamp: now,
        raw_payload: { recipient: 'Target Recipient' } });
      await trx('carrier_label_purchase_attempts').insert({ shop_id: a.shopId,
        lasyncro_order_id: orderId, carrier_code: 'shippo', provider_api: 'shippo',
        state: 'intent', created_by: ownerId, outcome_detail: { recipient: 'Target Recipient' } });
      await trx('order_delivery_commitments').insert({ shop_id: a.shopId,
        lasyncro_order_id: orderId, commitment_kind: 'shipping',
        source_kind: 'rest_webhook', source_updated_at: now,
        shipping_lines: JSON.stringify([{ title: 'Target delivery' }]) });
      await trx('order_reconciliation_intents').insert({ shop_id: a.shopId,
        lasyncro_order_id: orderId, aggregate_version: 1,
        observed: { recipient: 'Target Recipient' } });
      await trx('shopify_fulfillment_writebacks').insert({ attempt_id: crypto.randomUUID(),
        shop_id: a.shopId, lasyncro_order_id: orderId, state: 'pending',
        request: { recipient: 'Target Recipient' } });
    });
    // Historical Pack evidence is append-only and guarded by its operational
    // resolution commit protocol. Seed this one persisted fixture with the
    // disposable database migration role; the export still runs as sf_app.
    const fixture = new Client({ host: process.env.PGHOST, port: Number(process.env.PGPORT),
      database: process.env.PGDATABASE, user: process.env.PGMIGRATION_USER,
      password: process.env.PGMIGRATION_PASSWORD });
    await fixture.connect();
    try {
      await fixture.query('BEGIN');
      await fixture.query("SET LOCAL session_replication_role = 'replica'");
      await fixture.query(`INSERT INTO pack_order_resolution_events
        (shop_id, operation_id, lasyncro_order_id, pick_batch_id, cycle_id,
         actor_id, outcome, payload_fingerprint, request, result)
        VALUES ($1,$2,$3,$4,$5,$6,'full',$7,$8,$9)`,
      [a.shopId, crypto.randomUUID(), orderId, crypto.randomUUID(), crypto.randomUUID(),
        ownerId, 'a'.repeat(64), JSON.stringify({ recipient: 'Target Recipient' }),
        JSON.stringify({ recipient: 'Target Recipient' })]);
      await fixture.query('COMMIT');
    } catch (error) {
      await fixture.query('ROLLBACK');
      throw error;
    } finally { await fixture.end(); }
    await withTenant(b.shopId, trx => trx('customers').insert({ shop_id: b.shopId,
      external_customer_id: crypto.createHash('sha256').update(`${b.shopId}:${customerId}`).digest('hex'),
      email: 'tenant-b@test.example' }));
    const eventId = crypto.randomUUID();
    await signed(a.domain, eventId, 'customers/data_request').expect(200);
    const receipt = await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ shop_id: a.shopId, event_id: eventId }).first('id'));
    const token = issueTestToken({ userId: ownerId, shopId: a.shopId, roles: ['owner'] });
    const response = await request(app)
      .get(`/api/v1/settings/shop/privacy-requests/${receipt.id}/review-export`)
      .set('Authorization', `Bearer ${token}`).expect(200);
    const exported = typeof response.body === 'object' && Object.keys(response.body).length
      ? response.body : JSON.parse(response.text);
    expect(exported.customers).toHaveLength(1);
    expect(exported.customers[0].email).toBe('target@test.example');
    expect(exported.orders).toHaveLength(1);
    expect(exported.orders[0].shipping_address1).toBe('Target Street');
    expect(exported.orders[0]).toMatchObject({ shopify_financial_status: 'partially_refunded', current_total_price: '10.00',
      current_subtotal_price: '10.00', current_total_tax: '0.00', total_received: '10.00', total_refunded: '4.00',
      total_outstanding: '0.00' });
    expect(exported.refunds).toEqual([expect.objectContaining({ lasyncro_order_id: orderId, total_refund_amount: '4.00',
      returned_amount: '4.00', pending_amount: '0.00' })]);
    expect(exported.lineItems).toEqual([expect.objectContaining({ title: 'Target purchase', quantity: 2 })]);
    expect(exported.webhookPayloads).toHaveLength(2);
    expect(JSON.stringify(exported.webhookPayloads)).toContain('target-update@test.example');
    expect(exported.domainEventPayloads).toHaveLength(1);
    expect(exported.domainEventPayloads[0].event_payload.shipping_address.name).toBe('Target Recipient');
    expect(exported.shipmentTracking[0].label_pdf).toBe(Buffer.from('target-label-bytes').toString('base64'));
    expect(JSON.stringify(exported)).not.toContain('do-not-export-token');
    expect(JSON.stringify(exported)).not.toContain('do-not-export-cost');
    expect(JSON.stringify(exported)).not.toContain('provider.test');
    expect(exported.carrierTrackingPayloads[0].raw_payload.recipient).toBe('Target Recipient');
    expect(exported.labelPurchaseAttempts[0].outcome_detail.recipient).toBe('Target Recipient');
    expect(exported.deliveryCommitments[0].shipping_lines[0].title).toBe('Target delivery');
    expect(exported.reconciliationIntents[0].observed.recipient).toBe('Target Recipient');
    expect(exported.fulfillmentWritebacks[0].request.recipient).toBe('Target Recipient');
    expect(exported.packResolutionEvents).toHaveLength(1);
    expect(exported.packResolutionEvents[0].request.recipient).toBe('Target Recipient');
    expect(JSON.stringify(exported)).not.toContain('other@test.example');
    expect(JSON.stringify(exported)).not.toContain('tenant-b@test.example');
    expect(exported.complete).toBe(false);
    expect(exported.databaseComplete).toBe(false);
    expect(exported.externalComplete).toBe(false);
    expect(exported.coverageGaps).toContain(
      'founder-assisted review of remaining customer/order-linked free text and JSON is required before database coverage can be certified');
    expect(exported.coverageGaps).toContain(
      'application logs from malformed order ingestion are not available through tenant-scoped storage');
  });

  // D4-C Stage 2, Milestone A: what the export holds, reports and refuses.
  async function exportCase(label: string) {
    const a = await shop(label);
    const hash = (id: string) => crypto.createHash('sha256').update(`${a.shopId}:${id}`).digest('hex');
    const [target, other] = [crypto.randomUUID(), crypto.randomUUID()];
    const now = new Date();
    const ownerId = await withTenant(a.shopId, async trx => {
      const [user] = await trx('users').insert({ shop_id: a.shopId, email: `owner-${crypto.randomUUID()}@test.example`,
        password_hash: 'x', first_name: 'owner', role: 'owner' }).returning('id');
      await trx('shop_memberships').insert({ shop_id: a.shopId, user_id: user.id, role: 'owner', revoked_at: null });
      await trx('customers').insert({ shop_id: a.shopId, external_customer_id: hash('12345'), first_name: 'Target', last_name: 'Recipient' });
      await trx('orders').insert([[target, '12345', 'Target Recipient', '+45 11 22 33 44'],
        [other, '67890', 'Other Recipient', null]].map(([order, customer, name, phone]) => ({
        lasyncro_order_id: order, shop_id: a.shopId, currency: 'USD', total_price: '10.00', subtotal_price: '10.00',
        total_tax: '0.00', payment_state: 'paid', customer_hashed_id: hash(String(customer)), shipping_name: name,
        shipping_phone: phone, order_created_at: now, order_updated_at: now, created_at: now, updated_at: now })));
      await trx('external_order_identity_map').insert([[target, '987650001', '#1001'], [other, '987650002', '#1002']]
        .map(([order, external, name]) => ({ shop_id: a.shopId, lasyncro_order_id: order, platform: 'shopify',
          external_order_id: external, external_order_name: name })));
      return Number(user.id);
    });
    const eventId = crypto.randomUUID();
    const receive = async () => {
      await signed(a.domain, eventId, 'customers/data_request').expect(200);
      return String((await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
        .where({ shop_id: a.shopId, event_id: eventId }).first('id'))).id);
    };
    const token = issueTestToken({ userId: ownerId, shopId: a.shopId, roles: ['owner'] });
    const download = (id: string) => request(app)
      .get(`/api/v1/settings/shop/privacy-requests/${id}/review-export`).set('Authorization', `Bearer ${token}`);
    const read = async () => {
      const response = await download(await receive()).expect(200);
      return JSON.parse(response.text || JSON.stringify(response.body));
    };
    const ledger = (shopId: number, integration: string, eventType: string, payload: unknown) =>
      withTenant(shopId, trx => trx('integration_webhook_events').insert({ shop_id: shopId, integration,
        external_event_id: crypto.randomUUID(), event_type: eventType, idempotency_key: crypto.randomUUID(),
        verified: true, payload: JSON.stringify(payload) }));
    return { ...a, target, other, now, ownerId, token, receive, download, read, ledger };
  }

  it('G1 keeps customer fields in real Shopify shapes and names, without exposing, unknown fields', async () => {
    const c = await exportCase('fields');
    await c.ledger(c.shopId, 'shopify', 'orders/updated', { id: 987650001, contact_email: 'contact@test.example',
      browser_ip: '192.0.2.7', client_details: { user_agent: 'Target Browser' }, token: 'do-not-export-token',
      note: 'Leave at door, or ask neighbour@test.example', note_attributes: [{ name: 'Gift', value: 'For my birthday' }],
      shipping_address: { name: 'Target Recipient', company: 'Target Company', province_code: 'DK-84' },
      line_items: [{ title: 'Ring', properties: [{ name: 'Engraving', value: 'Forever Target' }] }],
      mystery_field: { inner: 'unknown-value-not-exposed' }, 'person@key.example': 'x', empty_unknown: null });
    await c.ledger(c.shopId, 'shopify', 'fulfillments/create', { id: 5, order_id: 987650001,
      destination: { name: 'Target Recipient', address1: 'Destination Street' }, tracking_numbers: ['TRACK-LIST-1'] });
    await withTenant(c.shopId, trx => trx('domain_events').insert({ shop_id: c.shopId, event_type: 'orders/sync',
      event_time: c.now, event_payload: { id: '987650001', shippingAddress: { name: 'target  recipient', address1: 'Synced Street', provinceCode: 'DK-85' } } }));
    const exported = await c.read();
    const text = JSON.stringify(exported);
    for (const kept of ['contact@test.example', '192.0.2.7', 'Target Browser',
      'Target Company', 'DK-84', 'Destination Street', 'TRACK-LIST-1', 'Synced Street', 'DK-85', '#1001'])
      expect(text).toContain(kept);
    for (const hidden of ['Leave at door', 'For my birthday', 'Forever Target', 'neighbour@test.example', 'unknown-value-not-exposed', 'do-not-export-token', 'person@key.example', '#1002'])
      expect(text).not.toContain(hidden);
    expect(exported.review.unclassifiedFields).toEqual(expect.arrayContaining([
      'integration_webhook_events.payload.mystery_field', 'integration_webhook_events.payload.[unnamed]']));
    expect(text).not.toContain('empty_unknown');
    expect(exported.review.unclassifiedFields.join()).not.toContain('token');
    expect(exported.review.required).toBe(true);
    expect(exported.complete).toBe(false);
  });

  it('G2 exports carrier payloads for this customer only and reports a shared tracking number', async () => {
    const c = await exportCase('carrier');
    const b = await shop('carrier-b');
    const track = (order: string, tracking_number: string) => withTenant(c.shopId, trx => trx('order_shipment_tracking')
      .insert({ shop_id: c.shopId, lasyncro_order_id: order, carrier_code: 'shippo', tracking_number }).returning('id'));
    const [own] = await track(c.target, 'OWN-1');
    await track(c.target, 'OWN-2');
    await track(c.target, 'SHARED-1');
    await track(c.other, 'SHARED-1');
    await track(c.other, 'OTHER-1');
    const shippo = (number: string, city: string) => ({ event: 'track_updated',
      data: { tracking_number: number, address_to: { name: 'Target Recipient', city, zip: '8000' } } });
    await c.ledger(c.shopId, 'shippo', 'track_updated', shippo('OWN-1', 'Own City'));
    await c.ledger(c.shopId, 'sendcloud', 'parcel_status_changed', { action: 'parcel_status_changed',
      parcel: { tracking_number: 'OWN-2', name: 'Target Recipient', telephone: '+4555667788' } });
    await c.ledger(c.shopId, 'shippo', 'track_updated', shippo('OTHER-1', 'Other City'));
    await c.ledger(c.shopId, 'shippo', 'track_updated', shippo('SHARED-1', 'Shared City'));
    await c.ledger(b.shopId, 'shippo', 'track_updated', shippo('OWN-1', 'Tenant B City'));
    await withTenant(c.shopId, trx => trx('parcel_tracking_events').insert({ shop_id: c.shopId,
      lasyncro_order_id: c.target, shipment_tracking_id: own.id, carrier_code: 'shippo', event_type: 'announced',
      raw_status: 'announced', event_timestamp: c.now, raw_payload: shippo('OWN-1', 'Tracking Event City') }));
    const exported = await c.read();
    expect(exported.carrierWebhookPayloads).toHaveLength(2);
    const text = JSON.stringify(exported);
    for (const kept of ['Own City', '+4555667788', 'Tracking Event City']) expect(text).toContain(kept);
    for (const hidden of ['Other City', 'Shared City', 'Tenant B City']) expect(text).not.toContain(hidden);
    expect(exported.review.sharedTrackingNumbers).toBe(1);
    expect(exported.review.required).toBe(true);
  });

  it('G3 lists notes on this customer\'s orders without their text, which only a person may judge', async () => {
    const c = await exportCase('notes');
    const refund = crypto.randomUUID();
    await withTenant(c.shopId, async trx => {
      await trx('refund_executions').insert([[refund, c.target, 'Refund note for target'], [crypto.randomUUID(), c.other, 'Refund note for other']]
        .map(([id, order, note]) => ({ lasyncro_refund_execution_id: id, lasyncro_order_id: order, platform: 'shopify',
          external_refund_id: String(id), total_refund_amount: '1.00', returned_amount: '1.00', pending_amount: '0.00',
          executed_at: c.now, return_notes: note })));
      await trx('return_jobs').insert({ shop_id: c.shopId, origin: 'customer_return', lasyncro_order_id: c.target,
        lasyncro_refund_execution_id: refund,
        notes: 'Called +45 11223344; sister at sister@test.example or +45 99 88 77 66', decision_notes: 'Decision for target' });
      await trx('pack_decision_requests').insert({ shop_id: c.shopId, pick_batch_id: crypto.randomUUID(),
        lasyncro_order_id: c.target, lasyncro_line_item_id: crypto.randomUUID(), exception_type: 'damaged',
        question: 'replace', raised_by: c.ownerId, note: 'Pack note for target' });
    });
    const exported = await c.read();
    const text = JSON.stringify(exported);
    for (const hidden of ['Refund note for target', 'Called', 'Decision for target', 'Pack note for target', 'Refund note for other', 'sister@test.example', '99 88 77 66']) expect(text).not.toContain(hidden);
    expect(exported.notes.map((note: { source: string }) => note.source).sort()).toEqual([
      'pack_decision_requests.note', 'refund_executions.return_notes', 'return_jobs.decision_notes', 'return_jobs.notes']);
    expect(exported.review.notesToCheck).toBe(4);
  });

  it('G5 refuses an export after customer erasure instead of returning an empty one', async () => {
    const c = await exportCase('erased');
    const id = await c.receive();
    const body = JSON.stringify({ shop_domain: c.domain, customer: { id: 12345 } });
    await request(app).post('/api/v1/shopify/webhooks').set('Content-Type', 'application/json')
      .set('X-Shopify-Topic', 'customers/redact').set('X-Shopify-Shop-Domain', c.domain)
      .set('X-Shopify-Webhook-Id', crypto.randomUUID()).set('X-Shopify-Triggered-At', new Date().toISOString())
      .set('X-Shopify-Hmac-Sha256', crypto.createHmac('sha256', secret).update(body).digest('base64')).send(body).expect(200);
    const row = () => withTenant(c.shopId, trx => trx('shopify_privacy_requests').where({ id }).first());
    expect(await withTenant(c.shopId, trx => trx('shopify_redacted_customers').where({ shop_id: c.shopId }))).toHaveLength(1);
    const refused = await c.download(id).expect(410);
    expect(refused.body).toEqual({ error: 'REVIEW_EXPORT_UNAVAILABLE' });
    expect(await row()).toMatchObject({ status: 'ESCALATED', error_code: 'PRIVACY_DATA_ERASED', review_downloaded_at: null });
    // Data admitted by a later installation period is not covered by the earlier erasure.
    await withTenant(c.shopId, trx => trx('shopify_privacy_requests').where({ id })
      .update({ status: 'REVIEW_REQUIRED', error_code: null, installation_epoch: 1, customer_numeric_id: '12345' }));
    await c.download(id).expect(200);
  });

  // D4-C Stage 2, Milestone B (R5-R13).
  const rowOf = (shopId: number, id: string) => withTenant(shopId, trx => trx('shopify_privacy_requests').where({ id }).first());
  const audits = (id: string) => asMigrationRole(async client => (await client.query(
    'SELECT operator_identity, evidence FROM shopify_privacy_completion_audit WHERE request_id = $1', [id])).rows);
  const standing = (obligation: string, validUntil = "now() + interval '30 days'") => asMigrationRole(client => client.query(
    `INSERT INTO shopify_privacy_standing_coverage (obligation, result, evidence_ref, operator_identity, verified_at, valid_until)
     VALUES ($1, 'verified_absent', 'case-standing-1', 'founder-test', now() - interval '1 day', ${validUntil})`, [obligation]));
  const clearStanding = () => asMigrationRole(client => client.query('DELETE FROM shopify_privacy_standing_coverage'));
  const askFor = async (c: { shopId: number; domain: string }, body: object, eventId = crypto.randomUUID()) => {
    await signed(c.domain, eventId, 'customers/data_request', 0, { shop_domain: c.domain, ...body }).expect(200);
    return withTenant(c.shopId, trx => trx('shopify_privacy_requests').where({ shop_id: c.shopId }).orderBy('created_at', 'desc').first());
  };
  async function receiptCase(label: string) {
    const c = await exportCase(label);
    const confirm = (id: string, exportSha256: unknown, token = c.token) => request(app)
      .post(`/api/v1/settings/shop/privacy-requests/${id}/confirm-receipt`).set('Authorization', `Bearer ${token}`).send({ exportSha256 });
    const downloaded = async () => {
      const id = await c.receive();
      await c.download(id).expect(200);
      return { id, sha: String((await rowOf(c.shopId, id)).export_sha256) };
    };
    return { ...c, confirm, downloaded };
  }

  it('R5 resolves an email-only request to the one matching customer of this shop', async () => {
    const c = await exportCase('email-one');
    const b = await shop('email-one-b');
    await c.ledger(c.shopId, 'shopify', 'orders/create', { id: 987650001, email: 'Buyer@Test.example', customer: { id: 12345, email: 'buyer@test.example' } });
    await c.ledger(b.shopId, 'shopify', 'orders/create', { id: 1, email: 'buyer@test.example', customer: { id: 55555 } });
    const row = await askFor(c, { customer: { email: ' BUYER@test.example ' }, orders_requested: [987650001], data_request: { id: 9001 } });
    expect(row).toMatchObject({ status: 'REVIEW_REQUIRED', customer_numeric_id: '12345', shopify_data_request_id: '9001', error_code: null });
    expect(JSON.stringify(row).toLowerCase()).not.toContain('buyer@test.example');
    await c.download(row.id).expect(200);
  });

  it('R6 discloses nothing and escalates an absent, ambiguous, guest or conflicting identity', async () => {
    const c = await exportCase('email-none');
    await c.ledger(c.shopId, 'shopify', 'orders/create', { id: 1, email: 'two@test.example', customer: { id: 12345 } });
    await c.ledger(c.shopId, 'shopify', 'orders/create', { id: 2, email: 'two@test.example', customer: { id: 67890 } });
    await c.ledger(c.shopId, 'shopify', 'orders/create', { id: 3, email: 'guest@test.example' });
    await c.ledger(c.shopId, 'shopify', 'orders/create', { id: 4, email: 'gift@test.example', customer: { id: 12345, email: 'someone-else@test.example' } });
    for (const [body, code] of [
      [{ customer: { email: 'nobody@test.example' } }, 'CUSTOMER_ID_UNRESOLVED'],
      [{ customer: { email: 'two@test.example' } }, 'CUSTOMER_ID_AMBIGUOUS'],
      [{ customer: { email: 'guest@test.example' } }, 'CUSTOMER_ID_AMBIGUOUS'],
      [{ customer: { email: 'gift@test.example' } }, 'CUSTOMER_ID_AMBIGUOUS'],
      [{ customer: { id: 12345 }, orders_requested: [987650002] }, 'CUSTOMER_ID_AMBIGUOUS'],
      [{ customer: { id: 'broken', email: 'two@test.example' } }, 'CUSTOMER_ID_UNRESOLVED'],
    ] as Array<[object, string]>) {
      const row = await askFor(c, body);
      expect(row).toMatchObject({ status: 'ESCALATED', error_code: code, customer_numeric_id: null });
      const refused = await c.download(row.id);
      expect([404, 410]).toContain(refused.status);
    }
  });

  it('R11 keeps one obligation when Shopify repeats a data request under another event', async () => {
    const c = await exportCase('repeat');
    const body = { customer: { id: 12345 }, data_request: { id: 777 } };
    await Promise.all([askFor(c, body), askFor(c, body), askFor(c, body)]);
    expect(await withTenant(c.shopId, trx => trx('shopify_privacy_requests').where({ shop_id: c.shopId }))).toHaveLength(1);
    const other = await exportCase('repeat-b');
    expect(await askFor(other, body)).toMatchObject({ shop_id: other.shopId, status: 'REVIEW_REQUIRED' });
  });

  it('R8 a download records the file but neither completes, escalates nor ends the merchant step', async () => {
    const c = await receiptCase('download');
    const { id, sha } = await c.downloaded();
    expect(sha).toMatch(/^[0-9a-f]{64}$/);
    expect(await rowOf(c.shopId, id)).toMatchObject({ status: 'REVIEW_REQUIRED', error_code: null, receipt_confirmed_at: null });
    await runShopifyPrivacyRecoveryCycle();
    expect((await rowOf(c.shopId, id)).status).toBe('REVIEW_REQUIRED');
    // The same content keeps the same identity; changed content does not.
    const again = JSON.parse((await c.download(id).expect(200)).text);
    expect(again.exportSha256).toBe(sha);
    await withTenant(c.shopId, trx => trx('orders').where({ lasyncro_order_id: c.target }).update({ shipping_name: 'Renamed' }));
    expect(JSON.parse((await c.download(id).expect(200)).text).exportSha256).not.toBe(sha);
  });

  it('R9 refuses confirmation without a download, for another file, role or shop, and after a change', async () => {
    await clearStanding();
    const c = await receiptCase('refuse');
    const b = await receiptCase('refuse-b');
    const id = await c.receive();
    await c.confirm(id, 'a'.repeat(64)).expect(409);
    await c.download(id).expect(200);
    const sha = String((await rowOf(c.shopId, id)).export_sha256);
    await c.confirm(id, 'not-a-hash').expect(400);
    await c.confirm(id, 'a'.repeat(64)).expect(409);
    await b.confirm(id, sha).expect(404);
    const adminId = await withTenant(c.shopId, async trx => {
      const [user] = await trx('users').insert({ shop_id: c.shopId, email: `admin-${crypto.randomUUID()}@test.example`,
        password_hash: 'x', first_name: 'admin', role: 'admin' }).returning('id');
      await trx('shop_memberships').insert({ shop_id: c.shopId, user_id: user.id, role: 'admin', revoked_at: null });
      return Number(user.id);
    });
    await c.confirm(id, sha, issueTestToken({ userId: adminId, shopId: c.shopId, roles: ['admin'] })).expect(403);
    // A claimed role is not enough, for the route or for the database function.
    await expect(withTenant(c.shopId, trx => trx.raw('SELECT public.confirm_shopify_privacy_export(?, ?::uuid, ?, ?)',
      [c.shopId, id, adminId, sha]))).rejects.toThrow(/PRIVACY_CONFIRMATION_FORBIDDEN/);
    // A token issued before the owner lost the role is not enough.
    await withTenant(c.shopId, trx => trx('shop_memberships').where({ user_id: c.ownerId }).update({ role: 'admin' }));
    expect((await c.confirm(id, sha)).status).toBe(403);
    await withTenant(c.shopId, trx => trx('shop_memberships').where({ user_id: c.ownerId }).update({ role: 'owner' }));
    await withTenant(c.shopId, trx => trx('orders').where({ lasyncro_order_id: c.target }).update({ shipping_name: 'Changed since' }));
    expect((await c.confirm(id, sha).expect(409)).body.error).toBe('EXPORT_CHANGED');
    expect(await rowOf(c.shopId, id)).toMatchObject({ status: 'REVIEW_REQUIRED', export_sha256: null, receipt_confirmed_at: null });
    expect(await audits(id)).toHaveLength(0);
  });

  it('R10 completes an eligible request once under simultaneous confirmations, with evidence', async () => {
    await clearStanding();
    await standing('historical_application_logs');
    const c = await receiptCase('complete');
    const { id, sha } = await c.downloaded();
    const outcomes = await Promise.all([1, 2, 3, 4].map(() => c.confirm(id, sha)));
    expect(outcomes.map(o => [o.status, o.body.status])).toEqual(Array(4).fill([200, 'COMPLETED']));
    const evidence = await audits(id);
    expect(evidence).toHaveLength(1);
    expect(evidence[0]).toMatchObject({ operator_identity: `merchant-owner.${c.ownerId}`, evidence: {
      receipt_confirmation: { result: 'fulfilled', export_sha256: sha },
      historical_application_logs: { result: 'verified_absent', evidence_ref: 'case-standing-1' },
      external_label_files: { result: 'verified_absent' } } });
    expect(JSON.stringify(evidence)).not.toContain('12345');
    expect(await rowOf(c.shopId, id)).toMatchObject({ status: 'COMPLETED', error_code: null, customer_numeric_id: null,
      customer_email_digest: null, requested_order_ids: null, receipt_confirmed_by: c.ownerId });
    await c.download(id).expect(410);
    expect((await c.confirm(id, sha).expect(200)).body.status).toBe('COMPLETED');
  });

  it.each([
    ['LOG_COVERAGE_UNVERIFIED', false, false, []],
    ['EXPORT_REVIEW_REQUIRED', true, false, ['historical_application_logs']],
    ['LABEL_COVERAGE_UNVERIFIED', false, true, ['historical_application_logs']],
  ] as Array<[string, boolean, boolean, string[]]>)('escalates %s instead of completing', async (reason, unknown, label, covered) => {
    await clearStanding();
    for (const obligation of covered) await standing(obligation);
    // An expired record proves nothing.
    if (!covered.length) await standing('historical_application_logs', "now() - interval '1 minute'");
    const c = await receiptCase('exception');
    if (unknown) await c.ledger(c.shopId, 'shopify', 'orders/updated', { id: 987650001, mystery_field: 'x' });
    if (label) await withTenant(c.shopId, trx => trx('order_shipment_tracking').insert({ shop_id: c.shopId,
      lasyncro_order_id: c.target, carrier_code: 'shippo', tracking_number: 'L-1', label_url: 'https://provider.test/l' }));
    const { id, sha } = await c.downloaded();
    expect((await c.confirm(id, sha).expect(200)).body.status).toBe('ESCALATED');
    expect(await rowOf(c.shopId, id)).toMatchObject({ status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING',
      exception_reason: reason, receipt_confirmed_at: expect.any(Date) });
    expect(await audits(id)).toHaveLength(0);
    const sent: string[] = [];
    const transport = async (d: { body: string }) => { sent.push(d.body); return { kind: 'accepted' as const }; };
    await sendPrivacyEscalation(c.shopId, id, transport as never, 'ops@example.test');
    expect(sent[0]).toContain(reason);
  });

  it('R7 refuses confirmation after erasure and clears the identity kept for the request', async () => {
    const c = await receiptCase('erased-confirm');
    const { id, sha } = await c.downloaded();
    const unresolved = await askFor(c, { customer: { email: 'late@test.example' } });
    expect(unresolved.customer_email_digest).toMatch(/^[0-9a-f]{64}$/);
    const body = { shop_domain: c.domain, customer: { id: 12345, email: 'late@test.example' } };
    await signed(c.domain, crypto.randomUUID(), 'customers/redact', 0, body)
      .set('X-Shopify-Triggered-At', new Date().toISOString()).expect(200);
    expect((await rowOf(c.shopId, unresolved.id)).customer_email_digest).toBeNull();
    await c.confirm(id, sha).expect(410);
    expect(await rowOf(c.shopId, id)).toMatchObject({ status: 'ESCALATED', error_code: 'PRIVACY_DATA_ERASED',
      customer_numeric_id: null, receipt_confirmed_at: null });
    expect(await audits(id)).toHaveLength(0);
  });

  it('R12 reminds the owner once at 48 hours and never completes by time', async () => {
    const c = await receiptCase('remind');
    const { id } = await c.downloaded();
    const reminders = () => withTenant(c.shopId, trx => trx('notification_events').where({ shop_id: c.shopId, source_id: id }));
    await runShopifyPrivacyRecoveryCycle();
    expect(await reminders()).toHaveLength(1);
    await withTenant(c.shopId, trx => trx('shopify_privacy_requests').where({ id }).update({ deadline_at: new Date(Date.now() - 1_000) }));
    await runShopifyPrivacyRecoveryCycle();
    await runShopifyPrivacyRecoveryCycle();
    expect(await reminders()).toHaveLength(2);
    expect(await rowOf(c.shopId, id)).toMatchObject({ status: 'REVIEW_REQUIRED', escalation_notified_at: null });
  });

  it('R12 tells the founder at day 21, not before, and leaves the request with the owner', async () => {
    const c = await receiptCase('day-21');
    const { id } = await c.downloaded();
    const sent: string[] = [];
    const transport = async (d: { title: string }) => { sent.push(d.title); return { kind: 'accepted' as const }; };
    const notifyAt = async (days: number) => {
      const created = new Date(Date.now() - days * 86_400_000 - 1_000);
      await withTenant(c.shopId, trx => trx('shopify_privacy_requests').where({ id })
        .update({ created_at: created, deadline_at: new Date(created.getTime() + 2 * 86_400_000) }));
      return sendPrivacyEscalation(c.shopId, id, transport as never, 'ops@example.test');
    };
    expect(await notifyAt(20)).toBe('skipped');
    expect(await notifyAt(21)).toBe('sent');
    expect(sent).toEqual(['LaSyncro privacy request overdue']);
    expect((await rowOf(c.shopId, id)).status).toBe('REVIEW_REQUIRED');
  });

  it('R13 the runtime role cannot complete, reopen or fake a confirmation, nor call the function for another tenant', async () => {
    await clearStanding();
    await standing('historical_application_logs');
    const c = await receiptCase('direct');
    const { id, sha } = await c.downloaded();
    const write = (fields: object) => withTenant(c.shopId, trx => trx('shopify_privacy_requests').where({ id }).update(fields));
    await expect(write({ status: 'COMPLETED' })).rejects.toThrow(/PRIVACY_COMPLETION_RESTRICTED/);
    await expect(write({ receipt_confirmed_at: new Date() })).rejects.toThrow(/PRIVACY_COMPLETION_RESTRICTED/);
    await expect(withTenant(c.shopId, trx => trx('shopify_privacy_requests').insert({ shop_id: c.shopId, shop_domain: c.domain,
      event_id: crypto.randomUUID(), topic: 'customers/data_request', status: 'COMPLETED' }))).rejects.toThrow(/PRIVACY_COMPLETION_RESTRICTED/);
    await expect(withTenant(c.shopId, trx => trx('shopify_privacy_standing_coverage').select())).rejects.toThrow(/permission denied/);
    const b = await shop('direct-b');
    await expect(withTenant(b.shopId, trx => trx.raw('SELECT public.confirm_shopify_privacy_export(?, ?::uuid, ?, ?)',
      [c.shopId, id, c.ownerId, sha]))).rejects.toThrow(/PRIVACY_CONFIRMATION_SCOPE/);
    await c.confirm(id, sha).expect(200);
    await expect(write({ status: 'PENDING' })).rejects.toThrow(/PRIVACY_COMPLETION_RESTRICTED/);
    await clearStanding();
  });

  // D4-C Stage 2, Milestone C: what a customer erasure removes, keeps and hands to a person.
  const erase = async (c: { shopId: number; domain: string }, body: object = { customer: { id: 12345 } }) => {
    const eventId = crypto.randomUUID();
    await signed(c.domain, eventId, 'customers/redact', 0, { shop_domain: c.domain, ...body })
      .set('X-Shopify-Triggered-At', new Date().toISOString()).expect(200);
    return withTenant(c.shopId, trx => trx('shopify_privacy_requests').where({ shop_id: c.shopId, event_id: eventId }).first());
  };
  const track = (c: { shopId: number }, order: string, tracking_number: string) => withTenant(c.shopId, trx =>
    trx('order_shipment_tracking').insert({ shop_id: c.shopId, lasyncro_order_id: order, carrier_code: 'shippo', tracking_number }));
  const shippoEvent = (number: string, person: string) => ({ event: 'track_updated', data: { carrier: 'ups', tracking_number: number,
    address_to: { name: person, street1: `${person} Street`, city: `${person} City`, zip: '8000' },
    tracking_status: { status: 'DELIVERED', status_date: '2026-12-01T10:00:00Z', status_details: `Signed by ${person}` } } });
  const carrierRows = (shopId: number) => withTenant(shopId, trx => trx('integration_webhook_events')
    .where({ shop_id: shopId }).whereIn('integration', ['shippo', 'sendcloud']).orderBy('id'));

  it('C1 erases this customer\'s carrier payloads, keeps the event and its status, and leaves everyone else\'s', async () => {
    const c = await exportCase('erase-carrier');
    const b = await shop('erase-carrier-b');
    await track(c, c.target, 'OWN-1');
    await track(c, c.target, 'OWN-2');
    await track(c, c.other, 'OTHER-1');
    await c.ledger(c.shopId, 'shippo', 'track_updated', shippoEvent('OWN-1', 'Ownperson'));
    await c.ledger(c.shopId, 'sendcloud', 'parcel_status_changed', { action: 'parcel_status_changed', timestamp: 1700000000,
      parcel: { tracking_number: 'OWN-2', name: 'Parcel Target', telephone: '+4555667788', address: 'Parcel Road', house_number: '7',
        status: { id: 11, message: 'Delivered' } } });
    await c.ledger(c.shopId, 'shippo', 'track_updated', shippoEvent('OTHER-1', 'Otherperson'));
    await c.ledger(b.shopId, 'shippo', 'track_updated', shippoEvent('OWN-1', 'Tenantb'));
    const [before, tenantB] = [await carrierRows(c.shopId), await carrierRows(b.shopId)];
    expect(await erase(c)).toMatchObject({ status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING', exception_reason: null });
    const after = await carrierRows(c.shopId);
    expect(after[0].payload).toEqual({ event: 'track_updated',
      data: { tracking_status: { status: 'DELIVERED', status_date: '2026-12-01T10:00:00Z' } } });
    expect(after[1].payload).toEqual({ action: 'parcel_status_changed', timestamp: 1700000000, parcel: { status: { id: 11 } } });
    // Only the two payloads change: the events themselves, the other customer and the other shop are untouched.
    const bare = (rows: Array<Record<string, unknown>>) => rows.map(({ payload: _payload, ...row }) => row);
    expect(bare(after)).toEqual(bare(before));
    expect(after[2]).toEqual(before[2]);
    expect(await carrierRows(b.shopId)).toEqual(tenantB);
  });

  it('C1 leaves a carrier record shared with another customer for review, naming it without personal data', async () => {
    const c = await exportCase('erase-shared');
    await track(c, c.target, 'SHARED-1');
    await track(c, c.other, 'SHARED-1');
    await c.ledger(c.shopId, 'shippo', 'track_updated', shippoEvent('SHARED-1', 'Sharedperson'));
    const before = await carrierRows(c.shopId);
    const receipt = await erase(c);
    expect(await carrierRows(c.shopId)).toEqual(before);
    expect(receipt).toMatchObject({ status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING',
      exception_reason: 'SHARED_CARRIER_RECORD_REVIEW', erasure_review_event_ids: [before[0].id] });
    expect(receipt.db_redacted_at).not.toBeNull();
    const sent: string[] = [];
    await sendPrivacyEscalation(c.shopId, receipt.id,
      (async (d: { body: string }) => { sent.push(d.body); return { kind: 'accepted' as const }; }) as never, 'ops@example.test');
    expect(sent.join()).toContain('SHARED_CARRIER_RECORD_REVIEW');
  });

  it('C2 erases return, refund, refund-line and Pack notes on this customer\'s orders and nothing else on them', async () => {
    const c = await exportCase('erase-notes');
    const write = (order: string, who: string) => withTenant(c.shopId, async trx => {
      const [refund, product, variant, revenue] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
      await trx('products').insert({ lasyncro_product_id: product, shop_id: c.shopId, title: `Product ${order}`, status: 'active', product_type: 'physical' });
      await trx('variants').insert({ lasyncro_variant_id: variant, lasyncro_product_id: product, shop_id: c.shopId, title: 'Default',
        status: 'active', sku: `C2-${variant.slice(0, 8)}`, unit_cost: '5.00' });
      await trx('order_revenue_units').insert({ lasyncro_revenue_unit_id: revenue, lasyncro_order_id: order, lasyncro_product_id: product,
        lasyncro_variant_id: variant, sku: null, title: 'Line', quantity: 1, unit_price: '10.00', line_total: '10.00',
        fulfilled_quantity: 1, estimated_unit_cost: '5.00' });
      await trx('refund_executions').insert({ lasyncro_refund_execution_id: refund, lasyncro_order_id: order, platform: 'shopify',
        external_refund_id: refund, total_refund_amount: '10.00', returned_amount: '10.00', pending_amount: '0.00',
        executed_at: c.now, return_reason: 'other', return_notes: `Refund ${who}` });
      const [job] = await trx('return_jobs').insert({ shop_id: c.shopId, origin: 'customer_return', lasyncro_order_id: order,
        lasyncro_refund_execution_id: refund, status: 'complete', return_reason: 'other', notes: `Job ${who}`,
        return_notes: `Return ${who}`, decision_notes: `Decision ${who}` }).returning('return_job_id');
      await trx('refund_execution_line_items').insert({ lasyncro_refund_line_item_id: crypto.randomUUID(), return_job_id: job.return_job_id,
        lasyncro_refund_execution_id: refund, lasyncro_revenue_unit_id: revenue, refunded_quantity: 1, refunded_amount: '10.00',
        quantity_received: 1, item_condition: 'damaged', condition_notes: `Condition ${who}`, decision_notes: `Line ${who}` });
      await trx('pack_decision_requests').insert({ shop_id: c.shopId, pick_batch_id: crypto.randomUUID(), lasyncro_order_id: order,
        lasyncro_line_item_id: crypto.randomUUID(), exception_type: 'damaged', question: 'replace', raised_by: c.ownerId,
        status: 'approved', note: `Pack ${who}` });
      return revenue;
    });
    const [mine, theirs] = [await write(c.target, 'Targetperson'), await write(c.other, 'Otherperson')];
    const NOTES = ['notes', 'return_notes', 'decision_notes', 'condition_notes', 'note'];
    const read = (order: string, revenue: string) => withTenant(c.shopId, async trx => ({
      refunds: await trx('refund_executions').where({ lasyncro_order_id: order }),
      jobs: await trx('return_jobs').where({ lasyncro_order_id: order }),
      lines: await trx('refund_execution_line_items').where({ lasyncro_revenue_unit_id: revenue }),
      packs: await trx('pack_decision_requests').where({ lasyncro_order_id: order }),
    }));
    const [before, other] = [await read(c.target, mine), await read(c.other, theirs)];
    expect((JSON.stringify(before).match(/Targetperson/g) ?? []).length).toBe(7);
    expect(await erase(c)).toMatchObject({ error_code: 'EXTERNAL_ERASURE_OUTSTANDING' });
    const after = await read(c.target, mine);
    // Amounts, quantities, conditions, reasons, decisions and times are kept exactly; only the text is gone.
    expect(after).toEqual(Object.fromEntries(Object.entries(before).map(([table, rows]) => [table,
      rows.map((row: Record<string, unknown>) => Object.fromEntries(
        Object.entries(row).map(([key, value]) => [key, NOTES.includes(key) ? null : value])))])));
    expect(await read(c.other, theirs)).toEqual(other);
  });

  it('C3 erases for an e-mail-only request that names exactly one customer of this shop', async () => {
    const c = await exportCase('erase-email');
    await c.ledger(c.shopId, 'shopify', 'orders/create', { id: 987650001, email: 'Buyer@Test.example', customer: { id: 12345, email: 'buyer@test.example' } });
    const receipt = await erase(c, { customer: { email: ' BUYER@test.example ' }, orders_to_redact: [987650001] });
    expect(receipt).toMatchObject({ status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING',
      customer_numeric_id: null, customer_email_digest: null });
    expect(receipt.db_redacted_at).not.toBeNull();
    const orders = await withTenant(c.shopId, trx => trx('orders').where({ shop_id: c.shopId }).select('lasyncro_order_id', 'shipping_name'));
    expect(Object.fromEntries(orders.map(row => [row.lasyncro_order_id, row.shipping_name]))).toEqual({ [c.target]: null, [c.other]: 'Other Recipient' });
    expect(JSON.stringify(await withTenant(c.shopId, trx => trx('integration_webhook_events').where({ shop_id: c.shopId }))).toLowerCase())
      .not.toContain('buyer@test.example');
  });

  it('C3 erases nothing for an e-mail that is absent, shared, a guest\'s or contradicted by a listed order', async () => {
    const c = await exportCase('erase-unclear');
    await c.ledger(c.shopId, 'shopify', 'orders/create', { id: 1, email: 'two@test.example', customer: { id: 12345 } });
    await c.ledger(c.shopId, 'shopify', 'orders/create', { id: 2, email: 'two@test.example', customer: { id: 67890 } });
    await c.ledger(c.shopId, 'shopify', 'orders/create', { id: 3, email: 'guest@test.example' });
    await c.ledger(c.shopId, 'shopify', 'orders/create', { id: 987650001, email: 'one@test.example', customer: { id: 12345 } });
    const state = () => withTenant(c.shopId, async trx => [await trx('orders').where({ shop_id: c.shopId }).orderBy('lasyncro_order_id'),
      await trx('integration_webhook_events').where({ shop_id: c.shopId }).orderBy('id'),
      await trx('shopify_redacted_customers').where({ shop_id: c.shopId })]);
    const before = await state();
    for (const [body, code] of [
      [{ customer: { email: 'nobody@test.example' } }, 'CUSTOMER_ID_UNRESOLVED'],
      [{ customer: { email: 'two@test.example' } }, 'CUSTOMER_ID_AMBIGUOUS'],
      [{ customer: { email: 'guest@test.example' } }, 'CUSTOMER_ID_AMBIGUOUS'],
      [{ customer: { email: 'one@test.example' }, orders_to_redact: [987650002] }, 'CUSTOMER_ID_AMBIGUOUS'],
      [{ customer: { id: 'broken', email: 'one@test.example' } }, 'CUSTOMER_ID_UNRESOLVED'],
    ] as Array<[object, string]>) {
      const receipt = await erase(c, body);
      expect(receipt).toMatchObject({ status: 'ESCALATED', error_code: code, customer_numeric_id: null, db_redacted_at: null });
      expect(JSON.stringify(receipt)).not.toContain('@test.example');
    }
    expect(await state()).toEqual(before);
  });

  // D4-C certification blockers: other people's data in the merchant file, and founder recovery of identity exceptions.
  const PRIVATE_COMMAND = 'scripts/privacy/complete-shopify-privacy.cjs';
  function founder(shopId: number, id: string, action: string | null, evidence: object | null, env: Record<string, string> = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-founder-'));
    try {
      const args = ['--shop-id', String(shopId), '--request-id', id, '--confirm-request-id', id, '--operator', 'founder-milad'];
      if (action) args.push('--action', action);
      const [input, output] = [path.join(dir, 'evidence.json'), path.join(dir, 'withheld.json')];
      if (evidence) { fs.writeFileSync(input, JSON.stringify(evidence), { mode: 0o600 }); args.push('--evidence-file', input); }
      else args.push('--output-file', output);
      const run = spawnSync(process.execPath, [PRIVATE_COMMAND, ...args], { cwd: process.cwd(), encoding: 'utf8',
        env: { ...process.env, PRIVACY_COMPLETION_FOUNDERS: 'founder-milad', ...env } });
      const written = fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : null;
      return { status: run.status, printed: run.stdout + run.stderr, written,
        mode: written === null ? null : fs.statSync(output).mode & 0o777 };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  const ref = (result: string) => ({ result, evidence_ref: 'case-identity-1', verified_at: new Date().toISOString() });
  const identityProof = (customer_id: string) => ({ customer_id, authorization: ref('approved'), identity_verification: ref('verified') });
  const identityAudit = (shopId: number, id: string) => withTenant(shopId, trx => trx('operator_audit_log')
    .where({ shop_id: shopId, entity_id: id, action_type: 'privacy_identity_verified' }));

  it('T1 withholds a gift recipient, their label and all free text, and keeps the purchaser\'s own data', async () => {
    const c = await exportCase('gift');
    const gift = { name: 'Giftee Person', first_name: 'Giftee', last_name: 'Person', address1: 'Giftee Street', city: 'Gifteville', zip: 'ZIP-GIFT', phone: '+4599887766' };
    await withTenant(c.shopId, async trx => {
      await trx('orders').where({ lasyncro_order_id: c.target }).update({ shipping_name: gift.name, shipping_address1: gift.address1,
        shipping_city: gift.city, shipping_zip: gift.zip, shipping_phone: gift.phone });
      const [row] = await trx('order_shipment_tracking').insert({ shop_id: c.shopId, lasyncro_order_id: c.target, carrier_code: 'shippo',
        tracking_number: 'GIFT-1', label_pdf: Buffer.from('giftee-label') }).returning('id');
      await trx('parcel_tracking_events').insert({ shop_id: c.shopId, lasyncro_order_id: c.target, shipment_tracking_id: row.id,
        carrier_code: 'shippo', event_type: 'announced', raw_status: 'announced', event_timestamp: c.now, location: 'Gifteville',
        raw_payload: { recipient: 'Giftee Person', status_details: 'Signed by Giftee' } });
      await trx('return_jobs').insert({ shop_id: c.shopId, origin: 'customer_return', lasyncro_order_id: c.target, notes: 'Giftee called' });
    });
    await c.ledger(c.shopId, 'shopify', 'orders/create', { id: 987650001, email: 'buyer@test.example', phone: '+4511223344', note: 'For Giftee',
      customer: { id: 12345, email: 'buyer@test.example', first_name: 'Target', last_name: 'Recipient',
        default_address: { address1: 'Purchaser Home' }, addresses: [gift] },
      billing_address: { name: 'Target Recipient', address1: 'Purchaser Street' }, shipping_address: gift,
      fulfillments: [{ id: 5, status: 'success', destination: { address1: 'Giftee Street', city: 'Gifteville' } }] });
    await c.ledger(c.shopId, 'shippo', 'track_updated', { event: 'track_updated', data: { tracking_number: 'GIFT-1', address_to: gift,
      tracking_status: { status: 'DELIVERED', location: { city: 'Gifteville' } } } });
    await c.ledger(c.shopId, 'sendcloud', 'parcel_status_changed', { parcel: { ...gift, tracking_number: 'GIFT-1', telephone: gift.phone } });
    const id = await c.receive();
    const response = await c.download(id).expect(200);
    const exported = JSON.parse(response.text);
    const text = JSON.stringify(exported);
    for (const hidden of ['Giftee', 'Gifteville', 'ZIP-GIFT', '+4599887766', Buffer.from('giftee-label').toString('base64')]) expect(text).not.toContain(hidden);
    for (const kept of ['buyer@test.example', '+4511223344', 'Purchaser Home', 'Purchaser Street', 'GIFT-1', 'DELIVERED', '#1001', 'success']) expect(text).toContain(kept);
    expect(exported.review.required).toBe(true);
    expect(exported.review.withheld).toMatchObject({ 'orders.shipping_name': 1, 'order_shipment_tracking.label_pdf': 1, 'return_jobs.notes': 1 });

    // The same request's withheld content stays available to the founder command, in a private file, and to nobody else.
    const review = founder(c.shopId, id, 'withheld', null);
    expect(review).toMatchObject({ status: 0, mode: 0o600 });
    for (const kept of ['Giftee Street', 'Gifteville', 'Signed by Giftee', 'Giftee called', 'For Giftee']) expect(review.written).toContain(kept);
    expect(review.printed).not.toContain('Giftee');
    const refused = founder(c.shopId, id, 'withheld', null, { PRIVACY_COMPLETION_FOUNDERS: 'someone-else' });
    expect(refused).toMatchObject({ status: 1, written: null });
  }, 60_000);

  it('T2 does not take a matching first name, a missing name or another customer\'s record as the purchaser', async () => {
    const c = await exportCase('gift-near');
    await c.ledger(c.shopId, 'shopify', 'orders/create', { id: 987650001, customer: { id: 67890, email: 'stranger@test.example', first_name: 'Stranger' },
      shipping_address: { name: 'Target', address1: 'First Name Street' }, billing_address: { address1: 'Nameless Street' } });
    await c.ledger(c.shopId, 'shopify', 'fulfillments/update', { order_id: 987650001, address1: 'Rootless Street' });
    const text = JSON.stringify(await c.read());
    for (const hidden of ['First Name Street', 'Nameless Street', 'Rootless Street', 'stranger@test.example', 'Stranger']) expect(text).not.toContain(hidden);
  });

  it('F1 recovers a verified data request through delivery to completion, and leaves anything unproven stopped', async () => {
    const c = await exportCase('founder-export');
    for (const [order, customer] of [[987650001, 12345], [987650002, 67890]]) await c.ledger(c.shopId, 'shopify', 'orders/create',
      { id: order, email: 'shared@test.example', customer: { id: customer, email: 'shared@test.example' } });
    const asked = await askFor(c, { customer: { email: 'shared@test.example' }, orders_requested: [987650001], data_request: { id: 4242 } });
    expect(asked).toMatchObject({ status: 'ESCALATED', error_code: 'CUSTOMER_ID_AMBIGUOUS' });
    const id = String(asked.id);
    const refuse = async (evidence: object, code: string, env = {}) => {
      const run = founder(c.shopId, id, 'verify-identity', evidence, env);
      expect(run.status).toBe(1);
      expect(run.printed).toContain(code);
      expect(await rowOf(c.shopId, id)).toEqual(asked);
      expect(await identityAudit(c.shopId, id)).toHaveLength(0);
    };
    await refuse(identityProof('67890'), 'PRIVACY_IDENTITY_CONFLICT'); // The listed order is somebody else's.
    await refuse(identityProof('99999'), 'PRIVACY_IDENTITY_UNKNOWN');
    await refuse({ ...identityProof('12345'), identity_verification: ref('unclear') }, 'PRIVACY_COMPLETION_EVIDENCE');
    await refuse({ customer_id: '12345', identity_verification: ref('verified') }, 'PRIVACY_COMPLETION_EVIDENCE');
    await refuse(identityProof('12345'), 'PRIVACY_COMPLETION_NOT_AUTHORIZED', { PRIVACY_COMPLETION_FOUNDERS: '' });

    const verified = founder(c.shopId, id, 'verify-identity', identityProof('12345'));
    expect(verified).toMatchObject({ status: 0 });
    expect(verified.printed).not.toContain('12345');
    const [audit] = await identityAudit(c.shopId, id);
    expect(audit.metadata).toMatchObject({ operator: 'founder-milad', reason: 'CUSTOMER_ID_AMBIGUOUS', matched_by: ['orders', 'email'],
      authorization: { result: 'approved', evidence_ref: 'case-identity-1' }, identity_verification: { result: 'verified' } });
    expect(JSON.stringify(audit.metadata)).not.toMatch(/12345|shared@/);
    expect(await rowOf(c.shopId, id)).toMatchObject({ event_id: asked.event_id, shopify_data_request_id: '4242',
      payload_sha256: asked.payload_sha256, created_at: asked.created_at, customer_email_digest: asked.customer_email_digest });
    await runShopifyPrivacyRecoveryCycle();
    const response = await c.download(id).expect(200);
    const confirmed = await request(app).post(`/api/v1/settings/shop/privacy-requests/${id}/confirm-receipt`)
      .set('Authorization', `Bearer ${c.token}`).send({ exportSha256: JSON.parse(response.text).exportSha256 }).expect(200);
    expect(confirmed.body.status).toBe('ESCALATED'); // Routine completion stays off without verified coverage.
    const partial = { historical_application_logs: ref('verified_absent'), external_label_files: ref('verified_absent'), database_review: ref('fulfilled') };
    expect(founder(c.shopId, id, null, partial).status).toBe(1);
    expect(founder(c.shopId, id, null, { ...partial, full_data_export: ref('fulfilled') }).printed).toContain('PRIVACY_COMPLETION=COMPLETED');
    expect(await rowOf(c.shopId, id)).toMatchObject({ status: 'COMPLETED', customer_numeric_id: null, customer_email_digest: null, requested_order_ids: null });
    expect(await audits(id)).toHaveLength(1);
    expect(founder(c.shopId, id, 'verify-identity', identityProof('12345')).printed).toContain('PRIVACY_IDENTITY_NOT_ELIGIBLE');
  }, 90_000);

  it('F2 recovers a verified erasure to completion for that customer only, and stops one without identity evidence', async () => {
    const c = await exportCase('founder-erase');
    for (const [order, customer] of [[987650001, 12345], [987650002, 67890]]) await c.ledger(c.shopId, 'shopify', 'orders/create',
      { id: order, email: 'shared@test.example', customer: { id: customer, email: 'shared@test.example' } });
    const asked = await erase(c, { customer: { email: 'shared@test.example' }, orders_to_redact: [987650001] });
    expect(asked).toMatchObject({ status: 'ESCALATED', error_code: 'CUSTOMER_ID_AMBIGUOUS', db_redacted_at: null, requested_order_ids: ['987650001'] });
    expect(asked.customer_email_digest).toMatch(/^[0-9a-f]{64}$/);
    const unproven = await erase(c, { customer: { email: 'nobody@test.example' } });
    expect(founder(c.shopId, String(unproven.id), 'verify-identity', identityProof('12345')).printed).toContain('PRIVACY_IDENTITY_UNPROVEN');
    const id = String(asked.id);
    expect(founder(c.shopId, id, 'verify-identity', identityProof('67890')).printed).toContain('PRIVACY_IDENTITY_CONFLICT');
    // A request whose deadline passed while it was stopped must still run once it is verified.
    await withTenant(c.shopId, trx => trx('shopify_privacy_requests').where({ id }).update({ deadline_at: new Date(Date.now() - 1_000) }));
    expect(founder(c.shopId, id, 'verify-identity', identityProof('12345')).status).toBe(0);
    await runShopifyPrivacyRecoveryCycle();
    const erased = await rowOf(c.shopId, id);
    expect(erased).toMatchObject({ status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING', customer_numeric_id: null, customer_email_digest: null });
    expect(erased.db_redacted_at).not.toBeNull();
    const orders = await withTenant(c.shopId, trx => trx('orders').where({ shop_id: c.shopId }).select('lasyncro_order_id', 'shipping_name'));
    expect(Object.fromEntries(orders.map(row => [row.lasyncro_order_id, row.shipping_name]))).toEqual({ [c.target]: null, [c.other]: 'Other Recipient' });
    const proof = { historical_application_logs: ref('verified_absent'), external_label_files: ref('verified_absent'), backups: ref('expired') };
    expect(founder(c.shopId, id, null, proof).printed).toContain('PRIVACY_COMPLETION=COMPLETED');
    expect(await rowOf(c.shopId, id)).toMatchObject({ status: 'COMPLETED' });
    expect(await identityAudit(c.shopId, id)).toHaveLength(1);
    expect(await rowOf(c.shopId, String(unproven.id))).toMatchObject({ status: 'ESCALATED', error_code: 'CUSTOMER_ID_UNRESOLVED', db_redacted_at: null });
  }, 90_000);

  it('rejects invalid HMAC without persisting a receipt', async () => {
    const a = await shop('invalid');
    const eventId = crypto.randomUUID();
    await request(app).post('/api/v1/shopify/webhooks')
      .set('Content-Type', 'application/json')
      .set('X-Shopify-Topic', 'customers/redact')
      .set('X-Shopify-Shop-Domain', a.domain)
      .set('X-Shopify-Webhook-Id', eventId)
      .set('X-Shopify-Hmac-Sha256', 'invalid')
      .send({ customer: { id: 12345 } }).expect(401);
    expect(await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ shop_id: a.shopId, event_id: eventId }))).toHaveLength(0);
  });

  // customers/redact is fulfilled by M2 (shopify-privacy-d03-1076); shop/redact awaits M3.
  it.each(['shop/redact'])('keeps %s durably escalated and unfulfilled', async topic => {
    const a = await shop('redact');
    const eventId = crypto.randomUUID();
    await signed(a.domain, eventId, topic).expect(200);
    const row = await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ shop_id: a.shopId, event_id: eventId }).first());
    expect(row.status).toBe('ESCALATED');
    expect(row.export_encrypted).toBeNull();
  });
});

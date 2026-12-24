/** GH-1076 M1. Run only through the canonical disposable PostgreSQL harness. */
import crypto from 'crypto';
import request from 'supertest';
import { Client } from 'pg';
import db, { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { createApp } from 'api-src/bootstrap/express';
import { issueTestToken } from '../../unit/helpers/auth';
import { runShopifyPrivacyRecoveryCycle } from 'api-src/api/shopify/shopifyPrivacy.service';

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

function signed(domain: string, eventId: string, topic: string, customerId = 12345) {
  const payload = JSON.stringify({ shop_domain: domain, customer: { id: customerId } });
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
      .where({ id: receipt.id }).update({ review_available_until: new Date(Date.now() - 1_000) }));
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

  it('escalates a receipt past its persisted deadline', async () => {
    const a = await shop('deadline');
    const eventId = crypto.randomUUID();
    await signed(a.domain, eventId, 'customers/data_request').expect(200);
    await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ shop_id: a.shopId, event_id: eventId }).update({
        status: 'FAILED', deadline_at: new Date(Date.now() - 1_000),
        next_attempt_at: new Date(Date.now() + 60_000),
      }));
    await runShopifyPrivacyRecoveryCycle();
    const row = await withTenant(a.shopId, trx => trx('shopify_privacy_requests')
      .where({ shop_id: a.shopId, event_id: eventId }).first());
    expect(row.status).toBe('ESCALATED');
    expect(row.error_code).toBe('PRIVACY_DEADLINE_EXCEEDED');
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
        { shop_id: a.shopId, external_customer_id: customerHash, email: 'target@test.example', first_name: 'Target' },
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

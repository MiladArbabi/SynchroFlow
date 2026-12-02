/**
 * SF-PACK-B2-1-UX-CORRECTION-029 (AC4) — Shopify fulfillment of an order packed in SynchroFlow.
 *
 * AC4 CONTRACT (owner-ratified, SF-PACK-B2-1-FULFILLMENT-INTEGRITY-033 follow-up; supersedes the original
 * "Shopify fulfillment moves the order to shipped / out of Packed" expectation):
 *
 *   Shopify fulfillment confirmation is COMMERCIAL evidence, not proof that a parcel physically left the warehouse.
 *   The Packed handoff queue represents physical work remaining.
 *
 *   | Event                                                    | order_warehouse_status | Packed queue |
 *   | -------------------------------------------------------- | ---------------------- | ------------ |
 *   | Order packed                                             | packed                 | visible      |
 *   | Partially fulfilled in Shopify                           | packed                 | visible      |
 *   | Fully fulfilled in Shopify                               | packed                 | visible      |
 *   | Shopify fulfillment cancelled                            | packed                 | visible      |
 *   | Physical shipment confirmed by operator (or carrier)     | shipped                | removed      |
 *
 *   Shopify fulfillment still updates commercial fulfillment (order_fulfillment_status), keeps line-level evidence,
 *   and never double-debits inventory that was already picked.
 *
 *   W1/W2 (SF-PACK-B2-1 commercial/physical integrity): the physical handoff never writes commercial fulfillment.
 *   After a Shopify cancellation, shipping both units leaves the order commercially partially_fulfilled, writes no
 *   fulfillment history, never re-creates the cancelled Shopify fulfillment (no writeback), and raises one operator
 *   alert. A later legitimate Shopify fulfillment completes it commercially; warehouse stays shipped.
 *
 *   SEMANTIC NOTE (F2, owner-ratified): order_line_item_warehouse_status is PHYSICAL-only. Shopify fulfillment never
 *   writes it; Shopify-fulfilled quantities live in order_line_shopify_fulfillments. Lines (and the order) become
 *   'shipped' only through the physical handoff (manual ship confirmation or carrier).
 *
 * Real path, disposable DB only: picked and packed through the real WMS routes; Shopify sends HMAC-signed
 * `fulfillments/create|update` webhooks to the real webhook route; the real projection pipeline applies them; the
 * operator then confirms the physical shipment through POST /api/v1/wms/batch/:batchId/ship.
 * The carrier-handoff exit (confirmShipmentFromCarrierHandoff) is not exercised here.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { app, claim, complete, fixture, pumpEvents } from './pick-assign-sf-01.fixture';

const mockDispatchNotification = jest.fn().mockResolvedValue(undefined);
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: (...args: unknown[]) => mockDispatchNotification(...args),
}));
// Writeback (LaSyncro → Shopify) is observed at the module boundary: it must never re-create the cancelled unit.
const mockWriteback = jest.fn().mockResolvedValue('written');
jest.mock('api-src/services/wms/shopifyFulfillmentWriteback.service', () => ({
  ...jest.requireActual('api-src/services/wms/shopifyFulfillmentWriteback.service'),
  writeShopifyFulfillment: (...args: unknown[]) => mockWriteback(...args),
}));
jest.setTimeout(300_000);
// The signature middleware requires both secrets (it verifies with SHOPIFY_API_SECRET as the app secret); the
// harness sets only the app secret, so a test value is supplied and restored (same pattern as gh1262 / gh1224).
const savedWebhookSecret = process.env.SHOPIFY_WEBHOOK_SECRET;
beforeAll(() => { process.env.SHOPIFY_WEBHOOK_SECRET = savedWebhookSecret || 'ux029-test-webhook-secret'; });
afterAll(async () => {
  if (savedWebhookSecret === undefined) delete process.env.SHOPIFY_WEBHOOK_SECRET; else process.env.SHOPIFY_WEBHOOK_SECRET = savedWebhookSecret;
  await db.destroy();
});

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const record = (name: string, v: unknown) => console.log(`[UX029] ${name} ${JSON.stringify(v)}`);

async function addressedOrder(shopId: number, variant: { lasyncro_variant_id: string; lasyncro_product_id: string }, quantity: number) {
  const orderId = crypto.randomUUID();
  // 15 digits: like real Shopify ids it must survive as a JSON number (Number.MAX_SAFE_INTEGER has 16 digits).
  const externalOrderId = String(Date.now()) + String(Math.floor(Math.random() * 100)).padStart(2, '0');
  const now = new Date();
  await withTenant(shopId, async (trx) => {
    await trx('orders').insert({
      lasyncro_order_id: orderId, shop_id: shopId, payment_state: 'paid', currency: 'USD',
      total_price: '10.00', subtotal_price: '10.00', total_tax: '0.00',
      order_created_at: now, order_updated_at: now, created_at: now, updated_at: now,
      shipping_name: 'Fixture Recipient', shipping_address1: '1 Fixture St', shipping_city: 'Testville',
      shipping_zip: '90210', shipping_country_code: 'US', shipping_phone: '+15555550100',
    });
    await trx('external_order_identity_map').insert({ lasyncro_order_id: orderId, shop_id: shopId, platform: 'shopify', external_order_id: externalOrderId });
    await trx('order_line_items').insert({
      lasyncro_line_item_id: crypto.randomUUID(), lasyncro_order_id: orderId,
      lasyncro_product_id: variant.lasyncro_product_id, lasyncro_variant_id: variant.lasyncro_variant_id,
      sku: null, title: 'F line', quantity, unit_price: '10.00', line_total: (10 * quantity).toFixed(2), created_at: now, updated_at: now,
      // 033: real Shopify line identity (as orders.create writes it); the fulfillments below reference it.
      platform: 'shopify', external_line_item_id: `gid://shopify/LineItem/${externalOrderId}`,
    });
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').insert({
      lasyncro_fulfillment_id: crypto.randomUUID(), lasyncro_order_id: orderId, status: 'pending', status_updated_at: now,
    });
  });
  return { orderId, externalOrderId };
}

describe('029 AC4 — Shopify fulfillment of an order packed in SynchroFlow', () => {
  it('Shopify-only fulfillment (partial, full, cancelled) keeps the order packed and in Packed; only a physical handoff removes it; never double-debits', async () => {
    const fx = await fixture();
    const shopId = fx.shop.shopId;
    const variant = fx.variants[0];
    const { orderId, externalOrderId } = await addressedOrder(shopId, variant, 2);

    // ── pick and pack through the real routes ──
    const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken)).send({ priority_order_ids: [orderId], exclusive: true });
    expect(rel.status).toBe(201);
    const batchId = rel.body.pick_batch_id as string;
    const allocs = await withTenant(shopId, (trx) => trx('pick_reservation_allocations').where({ shop_id: shopId, pick_batch_id: batchId }).select('*'));
    const gen = (await claim(fx.C.token, batchId)).body.pick_claim_generation;
    for (const a of allocs) {
      const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(fx.C.token)).send({
        pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
        reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: Number(a.quantity),
        pick_claim_generation: gen,
      });
      expect(pick.status).toBe(201);
    }
    expect((await complete(fx.C.token, batchId, gen)).status).toBe(200);
    const barcode = (await withTenant(shopId, (trx) => trx('variants').where({ shop_id: shopId, lasyncro_variant_id: variant.lasyncro_variant_id }).first('barcode'))).barcode;
    const opened = await request(app).post(`/api/v1/wms/batch/${batchId}/pack/orders/${orderId}/open`).set(bearer(fx.A.token)).send({});
    expect(opened.status).toBe(200);
    for (let i = 0; i < 2; i++) {
      const scan = await request(app).post('/api/v1/wms/pack/scan').set(bearer(fx.A.token)).send({
        pick_batch_id: batchId, lasyncro_order_id: orderId, quantity_confirmed: 1, scanned_value: barcode,
        client_event_id: crypto.randomUUID(), pack_session_id: opened.body.pack_session.id,
      });
      expect([200, 201]).toContain(scan.status);
    }

    const ledger = () => withTenant(shopId, async (trx) => {
      const sum = await trx('inventory_movements').where({ shop_id: shopId, lasyncro_variant_id: variant.lasyncro_variant_id })
        .sum<{ q: string }>('quantity_delta as q').first();
      const removals = await trx('inventory_movements').where({ shop_id: shopId, lasyncro_variant_id: variant.lasyncro_variant_id, movement_type: 'fulfillment_removal' }).count<{ n: string }>('* as n').first();
      const restocks = await trx('inventory_movements').where({ shop_id: shopId, lasyncro_variant_id: variant.lasyncro_variant_id, triggered_by: 'shopify_fulfillment' }).where('quantity_delta', '>', 0).count<{ n: string }>('* as n').first();
      return { sum: Number(sum?.q ?? 0), fulfillmentRemovals: Number(removals?.n ?? 0), shopifyRestocks: Number(restocks?.n ?? 0) };
    });
    const before = await ledger();
    const state = async () => {
      const queue = (await request(app).get('/api/v1/wms/outbound/handoff-queue').set(bearer(fx.A.token))).body.orders
        .map((o: { lasyncro_order_id: string }) => o.lasyncro_order_id);
      return withTenant(shopId, async (trx) => {
        const now = await ledger();
        return {
          warehouse: (await trx('order_warehouse_status').where({ lasyncro_order_id: orderId }).first('status'))?.status ?? null,
          inQueue: queue.includes(orderId),
          fulfillment: (await trx('order_fulfillment_status').where({ lasyncro_order_id: orderId }).first('status'))?.status ?? null,
          lineStatuses: await trx('order_line_item_warehouse_status').where({ lasyncro_order_id: orderId }).pluck('status'),
          ledgerDelta: now.sum - before.sum,
          newFulfillmentRemovals: now.fulfillmentRemovals - before.fulfillmentRemovals,
          shopifyRestocks: now.shopifyRestocks - before.shopifyRestocks,
          history: await trx('order_fulfillment_history').where({ lasyncro_order_id: orderId }).orderBy(['event_occurred_at', 'recorded_at']).pluck('status'),
          mismatchAlerts: Number((await trx('alerts').where({ shop_id: shopId, entity_id: orderId, alert_type: 'physical_shipment_commercial_mismatch' })
            .count<{ n: string }>('* as n').first())?.n ?? 0),
        };
      });
    };

    const packed = await state();
    expect(packed).toMatchObject({ warehouse: 'packed', inQueue: true, ledgerDelta: 0 });

    // ── Shopify fulfillments (label created outside SynchroFlow) ──
    const shopDomain = (await withTenant(shopId, (trx) => trx('integrations').where({ shop_id: shopId, platform: 'shopify' }).first('platform_shop_name'))).platform_shop_name;
    // The HMAC install fixture does not write shopify_app_installations (the OAuth callback does); webhook tenant
    // resolution needs it — minimal row, same shape as catalog-lifecycle-gh1262 ensureInstallation().
    await withTenant(shopId, async (trx) => {
      if (!(await trx('shopify_app_installations').where({ shop_domain: shopDomain }).first('shop_id'))) {
        await trx('shopify_app_installations').insert({ shop_id: shopId, shop_domain: shopDomain, scopes: 'read_orders' });
      }
    });
    let seq = 0;
    const fulfillmentId = () => Number(String(Date.now()).slice(-9) + String(++seq));
    const shopifyFulfillment = async (f: { id: number; quantity: number; status?: string; topic?: string }) => {
      const lastEventId = Number((await withTenant(shopId, (trx) => trx('domain_events').where({ shop_id: shopId }).max<{ m: string }>('id as m').first()))?.m ?? 0);
      const nowIso = new Date().toISOString();
      const rawBody = JSON.stringify({
        id: f.id, order_id: Number(externalOrderId), status: f.status ?? 'success',
        created_at: nowIso, updated_at: nowIso, tracking_company: 'External Carrier', tracking_number: `EXT-029-${f.id}`,
        line_items: [{ id: Number(externalOrderId), quantity: f.quantity }],
      });
      const hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!).update(Buffer.from(rawBody, 'utf8')).digest('base64');
      const errors = jest.spyOn(console, 'error');
      const hook = await request(app).post('/api/v1/shopify/webhooks')
        .set('Content-Type', 'application/json').set('X-Shopify-Topic', f.topic ?? 'fulfillments/create')
        .set('X-Shopify-Shop-Domain', shopDomain).set('X-Shopify-Webhook-Id', crypto.randomUUID())
        .set('X-Shopify-Hmac-Sha256', hmac).send(rawBody);
      const handlerErrors = errors.mock.calls.map((c) => JSON.stringify(c)).join(' | ');
      errors.mockRestore();
      expect({ status: hook.status, body: hook.body, handlerErrors: hook.status === 200 ? '' : handlerErrors })
        .toEqual({ status: 200, body: { status: 'ok' }, handlerErrors: '' });
      await pumpEvents(shopId, lastEventId);
    };

    const f1 = fulfillmentId(); const f2 = fulfillmentId();

    await shopifyFulfillment({ id: f1, quantity: 1 });
    const partial = await state();

    await shopifyFulfillment({ id: f2, quantity: 1 });
    const full = await state();

    await shopifyFulfillment({ id: f2, quantity: 1, status: 'cancelled', topic: 'fulfillments/update' });
    const cancelled = await state();

    // ── genuine physical handoff: authorized operator confirms the shipment ──
    const ship = await request(app).post(`/api/v1/wms/batch/${batchId}/ship`).set(bearer(fx.shop.ownerToken)).send({ lasyncro_order_id: orderId });
    await new Promise((r) => setTimeout(r, 400)); // post-commit writeback scheduling settles
    const handedOff = await state();
    // ── later legitimate Shopify fulfillment of the remaining unit ──
    await shopifyFulfillment({ id: fulfillmentId(), quantity: 1 });
    const completed = await state();
    record('AC4', { packed, partial, full, cancelled, ship: { status: ship.status, body: ship.body }, handedOff, completed, writeback: mockWriteback.mock.calls.length });

    // Commercial evidence moves; physical work remains visible; no inventory effect (units were already picked).
    expect(partial).toMatchObject({ warehouse: 'packed', inQueue: true, fulfillment: 'partially_fulfilled', ledgerDelta: 0, newFulfillmentRemovals: 0 });
    expect(partial.lineStatuses).toEqual(['packed']);
    // F2: a complete Shopify fulfillment leaves the physical line packed.
    expect(full).toMatchObject({ warehouse: 'packed', inQueue: true, fulfillment: 'fulfilled', lineStatuses: ['packed'], ledgerDelta: 0, newFulfillmentRemovals: 0 });
    // Cancellation: commercial status regresses (no independent warehouse shipment exists); never restocked.
    expect(cancelled).toMatchObject({ warehouse: 'packed', inQueue: true, fulfillment: 'partially_fulfilled', lineStatuses: ['packed'], ledgerDelta: 0, newFulfillmentRemovals: 0, shopifyRestocks: 0 });
    // Only the physical handoff removes the order from Packed; it debits nothing further.
    expect(ship.status).toBe(200);
    expect(handedOff).toMatchObject({ warehouse: 'shipped', inQueue: false, lineStatuses: ['shipped'], ledgerDelta: 0, newFulfillmentRemovals: 0, shopifyRestocks: 0 });
    // W1: the physical handoff never writes commercial fulfillment or its history; the gap is surfaced once.
    expect(handedOff.fulfillment).toBe('partially_fulfilled');
    expect(handedOff.history).toEqual(cancelled.history);
    expect(handedOff.mismatchAlerts).toBe(1);
    // W2: the merchant's cancelled Shopify fulfillment is never re-created automatically.
    expect(mockWriteback).not.toHaveBeenCalled();
    // Shopify later confirms the remaining unit: commercial completes; physical state and stock unchanged.
    expect(completed).toMatchObject({ warehouse: 'shipped', inQueue: false, fulfillment: 'fulfilled', ledgerDelta: 0, newFulfillmentRemovals: 0, shopifyRestocks: 0, mismatchAlerts: 1 });
  });
});

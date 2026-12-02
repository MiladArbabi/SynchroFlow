/**
 * SF-PACK-B2-1-COMMERCIAL-PHYSICAL-INTEGRITY — owner decisions W1/W2.
 *
 *   Commercial fulfillment (order_fulfillment_status, its history, revenue fulfilled quantities) is Shopify's and is
 *   written only from Shopify ledger evidence. Physical shipment (order_warehouse_status, line/unit shipment) is the
 *   warehouse's. Neither overwrites the other; a gap between them is surfaced as one idempotent operator alert
 *   (physical_shipment_commercial_mismatch) per exact commercial state.
 *
 *   Writeback (LaSyncro → Shopify) runs only after the shipment commits, never for partial shipments or orders with a
 *   cancelled/failed Shopify fulfillment, and only with exact per-line quantities matching Shopify's open units.
 *
 * Real path, disposable DB only: real release/pick/pack/ship routes, HMAC-signed Shopify webhooks, real projection.
 * The Shopify writeback call itself is mocked at the module boundary (no network); its exact-line logic is exercised
 * against a mocked Shopify GraphQL client.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { app, claim, complete, fixture, pumpEvents } from './pick-assign-sf-01.fixture';
import { confirmShipment, confirmShipmentFromCarrierHandoff } from 'api-src/services/wms/shipConfirmation.service';
import { isOrderBeyondShipRecommendation } from 'api-src/services/orders/shipRecommendationGate';

const mockDispatchNotification = jest.fn().mockResolvedValue(undefined);
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: (...args: unknown[]) => mockDispatchNotification(...args),
}));
const mockWriteback = jest.fn().mockResolvedValue('written');
jest.mock('api-src/services/wms/shopifyFulfillmentWriteback.service', () => ({
  ...jest.requireActual('api-src/services/wms/shopifyFulfillmentWriteback.service'),
  writeShopifyFulfillment: (...args: unknown[]) => mockWriteback(...args),
}));
const mockShopifyRequest = jest.fn();
jest.mock('api-src/services/shopify/shopifyClient.service', () => ({
  ...jest.requireActual('api-src/services/shopify/shopifyClient.service'),
  createShopifyGraphQLClient: () => ({ request: (...args: unknown[]) => mockShopifyRequest(...args) }),
}));
jest.mock('api-src/services/shopify/shopifyAdminCredentialConsumer.service', () => ({
  ...jest.requireActual('api-src/services/shopify/shopifyAdminCredentialConsumer.service'),
  resolveShopifyAdminCredentialForConsumer: async () => ({ kind: 'READY', accessToken: 'test-token', shopDomain: 'test.myshopify.com' }),
}));

jest.setTimeout(600_000);
const savedWebhookSecret = process.env.SHOPIFY_WEBHOOK_SECRET;
beforeAll(() => { process.env.SHOPIFY_WEBHOOK_SECRET = savedWebhookSecret || 'sf034-test-webhook-secret'; });
beforeEach(() => { mockWriteback.mockClear(); mockShopifyRequest.mockReset(); });
afterAll(async () => {
  if (savedWebhookSecret === undefined) delete process.env.SHOPIFY_WEBHOOK_SECRET; else process.env.SHOPIFY_WEBHOOK_SECRET = savedWebhookSecret;
  await db.destroy();
});

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const record = (name: string, v: unknown) => console.log(`[SF034] ${name} ${JSON.stringify(v)}`);
/** Post-commit work (writeback scheduling) runs on the commit promise; give it time to settle. */
const settle = () => new Promise((r) => setTimeout(r, 400));
let seq = 0;
const shopifyId = () => Number(`${Date.now() % 1_000_000_000}${String(++seq).padStart(3, '0')}`);

async function shop() {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  const shopDomain = (await withTenant(shopId, (trx) => trx('integrations').where({ shop_id: shopId, platform: 'shopify' }).first('platform_shop_name'))).platform_shop_name;
  await withTenant(shopId, async (trx) => {
    if (!(await trx('shopify_app_installations').where({ shop_domain: shopDomain }).first('shop_id'))) {
      await trx('shopify_app_installations').insert({ shop_id: shopId, shop_domain: shopDomain, scopes: 'read_orders' });
    }
  });
  return { fx, shopId, shopDomain };
}
type S = Awaited<ReturnType<typeof shop>>;

async function order(s: S, lines: Array<{ v: number; q: number }>) {
  const orderId = crypto.randomUUID();
  const externalOrderId = String(shopifyId());
  const now = new Date();
  const out = lines.map((l) => ({ ...l, lineId: crypto.randomUUID(), shopifyLineId: shopifyId(), variant: s.fx.variants[l.v] }));
  await withTenant(s.shopId, async (trx) => {
    await trx('orders').insert({
      lasyncro_order_id: orderId, shop_id: s.shopId, payment_state: 'paid', currency: 'USD',
      total_price: '10.00', subtotal_price: '10.00', total_tax: '0.00',
      order_created_at: now, order_updated_at: now, created_at: now, updated_at: now,
      shipping_name: 'Fixture Recipient', shipping_address1: '1 Fixture St', shipping_city: 'Testville',
      shipping_zip: '90210', shipping_country_code: 'US', shipping_phone: '+15555550100',
    });
    await trx('external_order_identity_map').insert({ lasyncro_order_id: orderId, shop_id: s.shopId, platform: 'shopify', external_order_id: externalOrderId });
    for (const l of out) {
      await trx('order_line_items').insert({
        lasyncro_line_item_id: l.lineId, lasyncro_order_id: orderId,
        lasyncro_product_id: l.variant.lasyncro_product_id, lasyncro_variant_id: l.variant.lasyncro_variant_id,
        sku: null, title: `L${l.v}`, quantity: l.q, unit_price: '5.00', line_total: String(5 * l.q), created_at: now, updated_at: now,
        platform: 'shopify', external_line_item_id: `gid://shopify/LineItem/${l.shopifyLineId}`,
      });
      await trx('order_revenue_units').insert({
        lasyncro_revenue_unit_id: crypto.randomUUID(), lasyncro_order_id: orderId, lasyncro_product_id: l.variant.lasyncro_product_id,
        lasyncro_variant_id: l.variant.lasyncro_variant_id, sku: null, title: `L${l.v}`, quantity: l.q, fulfilled_quantity: 0,
        unit_price: '5.00', line_total: (5 * l.q).toFixed(2), estimated_unit_cost: '1.00',
      });
    }
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').insert({
      lasyncro_fulfillment_id: crypto.randomUUID(), lasyncro_order_id: orderId, status: 'pending', status_updated_at: now,
    });
  });
  return { orderId, externalOrderId, lines: out };
}
type O = Awaited<ReturnType<typeof order>>;

/** Release, pick everything, complete pick, pack everything → order_warehouse_status 'packed'. Returns the batch id. */
async function pickAndPack(s: S, o: O): Promise<string> {
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(s.fx.shop.ownerToken)).send({ priority_order_ids: [o.orderId], exclusive: true });
  expect(rel.status).toBe(201);
  const batchId = rel.body.pick_batch_id as string;
  const allocs = await withTenant(s.shopId, (trx) => trx('pick_reservation_allocations').where({ shop_id: s.shopId, pick_batch_id: batchId }).select('*'));
  const gen = (await claim(s.fx.C.token, batchId)).body.pick_claim_generation;
  for (const a of allocs) {
    const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(s.fx.C.token)).send({
      pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
      reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: Number(a.quantity),
      pick_claim_generation: gen,
    });
    expect(pick.status).toBe(201);
  }
  expect((await complete(s.fx.C.token, batchId, gen)).status).toBe(200);
  const opened = await request(app).post(`/api/v1/wms/batch/${batchId}/pack/orders/${o.orderId}/open`).set(bearer(s.fx.A.token)).send({});
  expect(opened.status).toBe(200);
  for (const l of o.lines) {
    const barcode = (await withTenant(s.shopId, (trx) => trx('variants').where({ shop_id: s.shopId, lasyncro_variant_id: l.variant.lasyncro_variant_id }).first('barcode'))).barcode;
    for (let i = 0; i < l.q; i++) {
      const scan = await request(app).post('/api/v1/wms/pack/scan').set(bearer(s.fx.A.token)).send({
        pick_batch_id: batchId, lasyncro_order_id: o.orderId, quantity_confirmed: 1, scanned_value: barcode,
        client_event_id: crypto.randomUUID(), pack_session_id: opened.body.pack_session.id,
      });
      expect([200, 201]).toContain(scan.status);
    }
  }
  return batchId;
}

async function fulfill(s: S, o: O, f: { id: number; status?: string; topic?: string; lines: Array<{ i: number; q: number }> }) {
  const lastEventId = Number((await withTenant(s.shopId, (trx) => trx('domain_events').where({ shop_id: s.shopId }).max<{ m: string }>('id as m').first()))?.m ?? 0);
  const iso = new Date().toISOString();
  const rawBody = JSON.stringify({
    id: f.id, order_id: Number(o.externalOrderId), status: f.status ?? 'success', created_at: iso, updated_at: iso,
    line_items: f.lines.map((x) => ({ id: o.lines[x.i].shopifyLineId, quantity: x.q, variant_id: null })),
  });
  const hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!).update(Buffer.from(rawBody, 'utf8')).digest('base64');
  const hook = await request(app).post('/api/v1/shopify/webhooks')
    .set('Content-Type', 'application/json').set('X-Shopify-Topic', f.topic ?? 'fulfillments/create')
    .set('X-Shopify-Shop-Domain', s.shopDomain).set('X-Shopify-Webhook-Id', crypto.randomUUID())
    .set('X-Shopify-Hmac-Sha256', hmac).send(rawBody);
  expect(hook.status).toBe(200);
  await pumpEvents(s.shopId, lastEventId);
}

const manualShip = (s: S, batchId: string, o: O, partial = false) =>
  request(app).post(`/api/v1/wms/batch/${batchId}/ship`).set(bearer(s.fx.shop.ownerToken))
    .send({ lasyncro_order_id: o.orderId, ...(partial ? { partial_shipment: true } : {}) });

async function state(s: S, o: O) {
  return withTenant(s.shopId, async (trx) => {
    const variantIds = o.lines.map((l) => l.variant.lasyncro_variant_id);
    const ledgerSum = Number((await trx('inventory_movements').where({ shop_id: s.shopId }).whereIn('lasyncro_variant_id', variantIds)
      .sum<{ q: string }>('quantity_delta as q').first())?.q ?? 0);
    return {
      warehouse: (await trx('order_warehouse_status').where({ lasyncro_order_id: o.orderId }).first('status'))?.status ?? null,
      fulfillment: (await trx('order_fulfillment_status').where({ lasyncro_order_id: o.orderId }).first('status'))?.status ?? null,
      history: await trx('order_fulfillment_history').where({ lasyncro_order_id: o.orderId }).orderBy(['event_occurred_at', 'recorded_at']).pluck('status'),
      revenue: Object.fromEntries((await trx('order_revenue_units').where({ lasyncro_order_id: o.orderId }).select('lasyncro_variant_id', 'fulfilled_quantity'))
        .map((r: any) => [r.lasyncro_variant_id, r.fulfilled_quantity])),
      ledgerSum,
      fulfillmentRemovals: Number((await trx('inventory_movements').where({ shop_id: s.shopId, movement_type: 'fulfillment_removal' }).whereIn('lasyncro_variant_id', variantIds)
        .count<{ n: string }>('* as n').first())?.n ?? 0),
      positiveShopifyMovements: Number((await trx('inventory_movements').where({ shop_id: s.shopId, triggered_by: 'shopify_fulfillment' }).whereIn('lasyncro_variant_id', variantIds)
        .where('quantity_delta', '>', 0).count<{ n: string }>('* as n').first())?.n ?? 0),
      mismatchAlerts: (await trx('alerts').where({ shop_id: s.shopId, entity_id: o.orderId, alert_type: 'physical_shipment_commercial_mismatch' })
        .select('alert_key', 'audience', 'title')),
      beyondShip: await isOrderBeyondShipRecommendation(trx, o.orderId),
    };
  });
}

describe('034 — commercial vs physical fulfillment integrity (W1/W2)', () => {
  it('carrier-confirmed shipment after Shopify partial + cancellation: commercial stays partial, no writeback, one alert; later Shopify fulfillment completes it', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 2 }]);
    await pickAndPack(s, o);
    const f1 = shopifyId(); const f2 = shopifyId();
    await fulfill(s, o, { id: f1, lines: [{ i: 0, q: 1 }] });
    await fulfill(s, o, { id: f2, lines: [{ i: 0, q: 1 }] });
    await fulfill(s, o, { id: f2, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 0, q: 1 }] });
    const before = await state(s, o);

    const results: string[] = [];
    for (let i = 0; i < 2; i++) { // repeated carrier webhook is idempotent
      results.push(await withTenant(s.shopId, (trx) => confirmShipmentFromCarrierHandoff(trx, {
        lasyncroOrderId: o.orderId, shopId: s.shopId, partialShipment: false, shippedAt: new Date(),
      })));
    }
    await settle();
    const shipped = await state(s, o);

    await fulfill(s, o, { id: shopifyId(), lines: [{ i: 0, q: 1 }] }); // merchant later fulfills the remaining unit
    const completed = await state(s, o);
    record('carrier', { before, results, shipped, completed });

    expect(before).toMatchObject({ warehouse: 'packed', fulfillment: 'partially_fulfilled' });
    expect(results).toEqual(['shipped', 'already_shipped']);
    expect(shipped).toMatchObject({ warehouse: 'shipped', fulfillment: 'partially_fulfilled', history: before.history, revenue: before.revenue,
      ledgerSum: before.ledgerSum, fulfillmentRemovals: 0, positiveShopifyMovements: 0, beyondShip: true });
    expect(mockWriteback).not.toHaveBeenCalled(); // the merchant's cancelled fulfillment is never re-created
    expect(shipped.mismatchAlerts).toHaveLength(1);
    expect(shipped.mismatchAlerts[0]).toMatchObject({ audience: 'operator', title: 'Shipped order is not fully fulfilled in Shopify' });
    expect(completed).toMatchObject({ warehouse: 'shipped', fulfillment: 'fulfilled', ledgerSum: before.ledgerSum, fulfillmentRemovals: 0, positiveShopifyMovements: 0 });
    expect(completed.revenue[o.lines[0].variant.lasyncro_variant_id]).toBe(2);
    expect(completed.mismatchAlerts).toHaveLength(1); // complete state raises nothing new
  });

  it('Shopify cancellation after a full physical shipment regresses commercial only; replays never duplicate the alert; unauthorized regression is rejected', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }, { v: 1, q: 1 }]);
    const batchId = await pickAndPack(s, o);
    const f2 = shopifyId();
    await fulfill(s, o, { id: shopifyId(), lines: [{ i: 0, q: 1 }] });
    await fulfill(s, o, { id: f2, lines: [{ i: 1, q: 1 }] });
    const fulfilled = await state(s, o);
    expect((await manualShip(s, batchId, o)).status).toBe(200);
    await settle();
    const shipped = await state(s, o);

    // Without authoritative ledger evidence the trigger refuses fulfilled → partially_fulfilled, even after shipment.
    const forged = await withTenant(s.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      return trx('order_fulfillment_status').where({ lasyncro_order_id: o.orderId }).update({ status: 'partially_fulfilled', fulfilled_at: null }).returning('status');
    });

    for (let i = 0; i < 3; i++) await fulfill(s, o, { id: f2, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 1, q: 1 }] });
    const cancelled = await state(s, o);
    record('cancel-after-ship', { fulfilled, shipped, forged, cancelled });

    expect(fulfilled).toMatchObject({ warehouse: 'packed', fulfillment: 'fulfilled' });
    expect(shipped).toMatchObject({ warehouse: 'shipped', fulfillment: 'fulfilled', history: fulfilled.history, mismatchAlerts: [] });
    expect(mockWriteback).not.toHaveBeenCalled(); // already fulfilled in Shopify: nothing to write back
    expect(forged).toEqual([{ status: 'fulfilled' }]);
    expect(cancelled).toMatchObject({ warehouse: 'shipped', fulfillment: 'partially_fulfilled', ledgerSum: fulfilled.ledgerSum,
      fulfillmentRemovals: 0, positiveShopifyMovements: 0, beyondShip: true });
    expect(cancelled.revenue).toEqual({ [o.lines[0].variant.lasyncro_variant_id]: 1, [o.lines[1].variant.lasyncro_variant_id]: 0 });
    // History: the ship wrote nothing; the Shopify regression is recorded; no false 'fulfilled' entry appears.
    // (Repeated same-status rows per projected Shopify event are the pre-existing ingestStatus semantics.)
    const added = cancelled.history.slice(fulfilled.history.length);
    expect(added[0]).toBe('partially_fulfilled');
    expect(added.every((h: string) => h === 'partially_fulfilled')).toBe(true);
    expect(cancelled.mismatchAlerts).toHaveLength(1);
  });

  it('normal full shipment with no Shopify fulfillment yet: commercial untouched, exact-line writeback after commit, echo completes without double deduction', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 2 }, { v: 1, q: 1 }]);
    const batchId = await pickAndPack(s, o);
    const packed = await state(s, o);
    expect((await manualShip(s, batchId, o)).status).toBe(200);
    await settle();
    const shipped = await state(s, o);
    // Shopify confirms (the echo of the writeback, or the merchant): commercial completes, no physical effect.
    await fulfill(s, o, { id: shopifyId(), lines: [{ i: 0, q: 2 }, { i: 1, q: 1 }] });
    const echoed = await state(s, o);
    record('normal', { packed, shipped, echoed, writeback: mockWriteback.mock.calls });

    expect(shipped).toMatchObject({ warehouse: 'shipped', fulfillment: 'pending', history: packed.history, revenue: packed.revenue,
      ledgerSum: packed.ledgerSum, mismatchAlerts: [], beyondShip: true });
    expect(mockWriteback).toHaveBeenCalledTimes(1);
    expect(mockWriteback.mock.calls[0][0]).toMatchObject({
      lasyncroOrderId: o.orderId, shopId: s.shopId, externalOrderId: o.externalOrderId,
      expectedRemaining: { [String(o.lines[0].shopifyLineId)]: 2, [String(o.lines[1].shopifyLineId)]: 1 },
    });
    expect(echoed).toMatchObject({ warehouse: 'shipped', fulfillment: 'fulfilled', ledgerSum: packed.ledgerSum, fulfillmentRemovals: 0, positiveShopifyMovements: 0, mismatchAlerts: [] });
  });

  it('partial shipment: warehouse partially_shipped, no writeback of unshipped units, commercial untouched, remains actionable', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 2 }]);
    const batchId = await pickAndPack(s, o);
    const packed = await state(s, o);
    expect((await manualShip(s, batchId, o, true)).status).toBe(200);
    await settle();
    const partial = await state(s, o);
    record('partial', { packed, partial });
    expect(partial).toMatchObject({ warehouse: 'partially_shipped', fulfillment: 'pending', history: packed.history, ledgerSum: packed.ledgerSum,
      mismatchAlerts: [], beyondShip: false });
    expect(mockWriteback).not.toHaveBeenCalled();
  });

  it('rolled-back shipment never reaches Shopify', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }]);
    await pickAndPack(s, o);
    const outcome = await withTenant(s.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await confirmShipment(trx, { lasyncroOrderId: o.orderId, shopId: s.shopId, shippedAt: new Date() });
      throw new Error('ROLLBACK_AFTER_SHIP');
    }).then(() => 'committed', (e: Error) => e.message);
    await settle();
    expect(outcome).toBe('ROLLBACK_AFTER_SHIP');
    expect(mockWriteback).not.toHaveBeenCalled();
    expect((await state(s, o)).warehouse).toBe('packed');
  });
});

describe('034 — exact-line Shopify writeback (mocked Shopify GraphQL)', () => {
  const { writeShopifyFulfillment } = jest.requireActual('api-src/services/wms/shopifyFulfillmentWriteback.service');
  // Shopify connections carry pageInfo (requested by the query); the writeback treats a missing or truncated page as
  // incomplete (independent-review H1-C), so the fake returns complete pages exactly as Shopify would.
  const fo = (id: string, status: string, items: Array<[string, number, string]>) => ({
    node: { id, status, lineItems: { pageInfo: { hasNextPage: false }, edges: items.map(([foli, remaining, line]) => ({ node: { id: foli, remainingQuantity: remaining, lineItem: { id: `gid://shopify/LineItem/${line}` } } })) } },
  });
  const orders = (...fos: any[]) => ({ data: { order: { fulfillmentOrders: { pageInfo: { hasNextPage: false }, edges: fos } } } });
  // Real tenant + order: writeback attempts are durable rows (0240). One fresh order per case.
  let ws: S;
  beforeAll(async () => { ws = await shop(); });
  const req = async (expectedRemaining: Record<string, number>) => {
    const o = await order(ws, [{ v: 0, q: 1 }]);
    return { lasyncroOrderId: o.orderId, shopId: ws.shopId, externalOrderId: o.externalOrderId, expectedRemaining };
  };

  it('sends exactly the open line quantities when Shopify matches the expectation', async () => {
    mockShopifyRequest
      .mockResolvedValueOnce(orders(fo('FO1', 'OPEN', [['FOLI1', 2, '11'], ['FOLI2', 1, '12']]), fo('FO0', 'CLOSED', [['FOLI0', 0, '11']])))
      .mockResolvedValueOnce({ data: { fulfillmentCreateV2: { fulfillment: { id: 'gid://shopify/Fulfillment/9001' }, userErrors: [] } } });
    const r = await req({ '11': 2, '12': 1 });
    await expect(writeShopifyFulfillment(r)).resolves.toBe('written');
    const attempts = await withTenant(ws.shopId, (trx) => trx('shopify_fulfillment_writebacks').where({ lasyncro_order_id: r.lasyncroOrderId }).select('state', 'shopify_fulfillment_id'));
    expect(attempts).toEqual([{ state: 'succeeded', shopify_fulfillment_id: 'gid://shopify/Fulfillment/9001' }]);
    expect(mockShopifyRequest).toHaveBeenCalledTimes(2);
    expect(mockShopifyRequest.mock.calls[1][1].variables.fulfillment.lineItemsByFulfillmentOrder).toEqual([
      { fulfillmentOrderId: 'FO1', fulfillmentOrderLineItems: [{ id: 'FOLI1', quantity: 2 }, { id: 'FOLI2', quantity: 1 }] },
    ]);
  });

  it.each([
    ['quantity differs', [fo('FO1', 'OPEN', [['FOLI1', 2, '11']])], { '11': 1 }],
    ['extra open line', [fo('FO1', 'OPEN', [['FOLI1', 1, '11'], ['FOLI2', 1, '12']])], { '11': 1 }],
    ['on-hold fulfillment order', [fo('FO1', 'OPEN', [['FOLI1', 1, '11']]), fo('FO2', 'ON_HOLD', [['FOLI2', 1, '12']])], { '11': 1, '12': 1 }],
    ['already fulfilled (retry)', [fo('FO1', 'CLOSED', [['FOLI1', 0, '11']])], { '11': 1 }],
  ])('never sends a mutation when scope is not exact: %s', async (_name, fos, expected) => {
    mockShopifyRequest.mockResolvedValueOnce(orders(...fos));
    await expect(writeShopifyFulfillment(await req(expected as Record<string, number>))).resolves.toBe('skipped_scope_mismatch');
    expect(mockShopifyRequest).toHaveBeenCalledTimes(1);
  });
});

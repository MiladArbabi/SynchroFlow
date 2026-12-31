/**
 * SF-SHIP-S5-DISPATCH-RECONCILIATION-001 — parcel dispatch evidence, handover and exact Shopify writeback.
 * Disposable test DB only. Carrier purchases are faked (Shippo seam); Shopify writeback is mocked (nothing leaves).
 *
 *   D1  G1: a carrier movement event for ONE of two packages dispatches only that package (partial, no writeback)
 *   D2  second package's event → fully dispatched; one writeback with quantities from dispatched contents
 *   D3  duplicate / concurrent handover confirmations → one departure per package, one writeback
 *   D4  ambiguous carrier tracking (same tracking number on two labels) → nothing dispatched, alert raised
 *   D5  operator handover: individual package, then bulk across orders; permission enforced
 *   D6  order-wide legacy route: refused for a multi-package order; single-package order dispatched unambiguously
 *   D7  external (merchant-entered) label: manual handover; its tracking number is sent to Shopify
 *   D8  test label: handover refused, no departure, no writeback
 *   D9  historical shipped order (no package evidence): unchanged, nothing fabricated
 *   D10 S5.3 exact quantities: Shopify already fulfilled part of a line → only the dispatched remainder is expected
 *   D11 S5.5 Problem Center: uncertain writeback listed → resolved through the existing endpoint → gone;
 *       Shopify-short shipped order listed → cleared when Shopify's fulfillment evidence arrives
 * Orders without packages (legacy order-level carrier handoff) stay covered by suites 034/035.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { getOrRotateOpenUsagePeriod } from 'api-src/api/billing/usagePeriod.service';
import { encrypt } from 'api-src/security/encryption.service';
import { shippoCarrierService } from 'api-src/services/wms/carriers/shippo.carrier.service';
import { setOrderSnapshotFetcherForTests } from 'api-src/services/shipping/deliveryCommitment.service';
import { runCarrierStallDetectionCycle } from 'api-src/services/wms/carrierStallDetection.service';
import { dispatchParcels } from 'api-src/services/wms/shipConfirmation.service';
import { getLiveActivity } from 'api-src/services/wms/liveActivity.service';
import { handleOrdersCancelled } from 'api-src/projection/handlers/orders.cancelled';
import { ingestCarrierTrackingObservation } from 'api-src/api/webhooks/ingestCarrierTrackingObservation';
import { app, claim, complete, createMember, fixture, type Fx, type Member } from './pick-assign-sf-01.fixture';
import { setCommitment, setShippingRules } from './label-intelligence-s3.fixture';

const mockDispatchNotification = jest.fn().mockResolvedValue(undefined);
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: (...args: unknown[]) => mockDispatchNotification(...args),
}));
const mockShopifyWriteback = jest.fn().mockResolvedValue('written');
jest.mock('api-src/services/wms/shopifyFulfillmentWriteback.service', () => ({
  ...jest.requireActual('api-src/services/wms/shopifyFulfillmentWriteback.service'),
  writeShopifyFulfillment: (...args: unknown[]) => mockShopifyWriteback(...args),
}));

jest.setTimeout(300_000);
const SWITCHES = ['CARRIER_LABEL_PURCHASE_ENABLED', 'PACK_MULTI_PARCEL_ENABLED'] as const;
const previous = Object.fromEntries(SWITCHES.map((k) => [k, process.env[k]]));
beforeAll(() => {
  expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
  process.env.CARRIER_LABEL_PURCHASE_ENABLED = 'true';
  process.env.PACK_MULTI_PARCEL_ENABLED = 'true';
});
afterAll(async () => {
  for (const k of SWITCHES) { if (previous[k] === undefined) delete process.env[k]; else process.env[k] = previous[k]; }
  setOrderSnapshotFetcherForTests(null);
  await db.destroy();
});

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const flush = () => new Promise((r) => setTimeout(r, 50));

let generateSpy: jest.SpyInstance;
beforeEach(() => {
  mockShopifyWriteback.mockClear();
  generateSpy = jest.spyOn(shippoCarrierService, 'generateLabel').mockImplementation(async (input: any) => {
    if (input?.onBeforePurchase) await input.onBeforePurchase({ providerRateId: `rate_${crypto.randomUUID()}` });
    const t = `TRK-${crypto.randomBytes(4).toString('hex')}`;
    return { carrierCode: 'shippo', trackingNumber: t, trackingUrl: `https://tracking.test/${t}`, labelUrl: `https://labels.test/${t}.pdf`,
      labelPdf: null, shippingCostExclVat: 5, shippingCostCurrency: 'SEK', carrierZone: null, providerCarrierAccountId: null } as any;
  });
  setOrderSnapshotFetcherForTests(async () => { throw new Error('NO_SNAPSHOT_IN_THIS_TEST'); });
});
afterEach(() => generateSpy.mockRestore());

// ── fixtures (same packing path as the S3 suite) ───────────────────────────────
type Ctx = { fx: Fx; shopId: number; batchId: string; orders: string[]; A: Member; ownerToken: string };

async function shopWithCarrier() {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  await withTenant(shopId, async (trx) => {
    const sub = { tier: 'core', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: 'cus_s5_fixture' };
    const existing = await trx('shop_subscriptions').where({ shop_id: shopId }).first('id');
    if (existing) await trx('shop_subscriptions').where({ shop_id: shopId }).update(sub);
    else await trx('shop_subscriptions').insert({ shop_id: shopId, ...sub });
    const period = await getOrRotateOpenUsagePeriod(trx, shopId);
    await trx('shop_usage_metrics').where({ id: period.id, shop_id: shopId }).update({ shipped_orders: 10 });
    await trx('shop_carrier_settings').insert({ shop_id: shopId, carrier_code: 'shippo', api_token: JSON.stringify(encrypt('shippo-fixture-s5')), is_active: true });
    await trx('shop_sender_addresses').insert({ shop_id: shopId, name: 'Sender AB', street1: '1 Lagergatan', city: 'Stockholm', state: null,
      postal_code: '11122', country_code: 'SE', phone: '+46700000001', is_default: true });
  });
  return fx;
}

async function addressedOrder(shopId: number, variant: { lasyncro_variant_id: string; lasyncro_product_id: string }, quantity: number) {
  const orderId = crypto.randomUUID();
  const now = new Date();
  await withTenant(shopId, async (trx) => {
    await trx('orders').insert({
      lasyncro_order_id: orderId, shop_id: shopId, payment_state: 'paid', currency: 'SEK', total_price: '100.00', subtotal_price: '100.00',
      total_tax: '0.00', order_created_at: now, order_updated_at: now, created_at: now, updated_at: now,
      shipping_name: 'Kund Kundsson', shipping_address1: '2 Kundvägen', shipping_city: 'Uppsala', shipping_zip: '75220',
      shipping_country_code: 'SE', shipping_phone: '+46700000002',
    });
    await trx('external_order_identity_map').insert({ lasyncro_order_id: orderId, shop_id: shopId, platform: 'shopify',
      external_order_id: String(Date.now()) + String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0') });
    await trx('order_line_items').insert({ lasyncro_line_item_id: crypto.randomUUID(), lasyncro_order_id: orderId,
      lasyncro_product_id: variant.lasyncro_product_id, lasyncro_variant_id: variant.lasyncro_variant_id, sku: null, title: 'S5 line',
      external_line_item_id: `gid://shopify/LineItem/${Math.floor(Math.random() * 1e9)}`,
      quantity, unit_price: '10.00', line_total: (10 * quantity).toFixed(2), created_at: now, updated_at: now });
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').insert({ lasyncro_fulfillment_id: crypto.randomUUID(), lasyncro_order_id: orderId, status: 'pending', status_updated_at: now });
  });
  return orderId;
}

const orderPath = (batchId: string, orderId: string) => `/api/v1/wms/batch/${batchId}/pack/orders/${orderId}`;

/** Released, picked and packed orders; `splits[i]` = units per package of order i. */
async function packedOrders(splits: number[][]): Promise<Ctx> {
  const fx = await shopWithCarrier();
  const shopId = fx.shop.shopId;
  const v = fx.variants[0];
  await withTenant(shopId, (trx) => trx('variants').where({ shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id })
    .update({ weight_g: 300, requires_shipping: true, measurement_source_updated_at: '2026-12-01T00:00:00Z' }));
  const profileId = (await request(app).post('/api/v1/wms/packaging-profiles').set(bearer(fx.shop.ownerToken))
    .send({ name: `Box ${crypto.randomBytes(2).toString('hex')}`, packaging_type: 'box', length_mm: 300, width_mm: 200, height_mm: 100, tare_weight_g: 100 }))
    .body.profile.id as string;
  await request(app).patch(`/api/v1/wms/packaging-profiles/${profileId}`).set(bearer(fx.shop.ownerToken)).send({ is_default: true });
  const orders: string[] = [];
  for (const split of splits) orders.push(await addressedOrder(shopId, v, split.reduce((a, b) => a + b, 0)));
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken)).send({ priority_order_ids: orders, exclusive: true });
  expect(rel.status).toBe(201);
  const batchId = rel.body.pick_batch_id as string;
  const allocs = await withTenant(shopId, (trx) => trx('pick_reservation_allocations').where({ shop_id: shopId, pick_batch_id: batchId }).select('*'));
  const gen = (await claim(fx.C.token, batchId)).body.pick_claim_generation;
  for (const a of allocs) {
    const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(fx.C.token)).send({
      pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
      reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: Number(a.quantity), pick_claim_generation: gen,
    });
    expect(pick.status).toBe(201);
  }
  expect((await complete(fx.C.token, batchId, gen)).status).toBe(200);
  const barcode = (await withTenant(shopId, (trx) => trx('variants').where({ shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id }).first('barcode'))).barcode;
  for (const [i, o] of orders.entries()) {
    const opened = await request(app).post(`${orderPath(batchId, o)}/open`).set(bearer(fx.A.token)).send({});
    expect(opened.status).toBe(200);
    const sessionId = opened.body.pack_session.id;
    for (const [k, units] of splits[i].entries()) {
      for (let u = 0; u < units; u++) {
        const scan = await request(app).post('/api/v1/wms/pack/scan').set(bearer(fx.A.token)).send({
          pick_batch_id: batchId, lasyncro_order_id: o, quantity_confirmed: 1, scanned_value: barcode,
          client_event_id: crypto.randomUUID(), pack_session_id: sessionId });
        expect([200, 201]).toContain(scan.status);
      }
      if (k < splits[i].length - 1) {
        const next = await request(app).post(`${orderPath(batchId, o)}/parcels/next`).set(bearer(fx.A.token))
          .send({ pack_session_id: sessionId, client_event_id: crypto.randomUUID() });
        expect(next.status).toBe(200);
      }
    }
    const st = await withTenant(shopId, (trx) => trx('order_warehouse_status').where({ lasyncro_order_id: o }).first('status'));
    expect(st.status).toBe('packed');
  }
  await setShippingRules(shopId, 'shippo', 'usps_priority');
  for (const o of orders) await setCommitment(shopId, o);
  return { fx, shopId, batchId, orders, A: fx.A, ownerToken: fx.shop.ownerToken };
}

const buyLabels = async (c: Ctx, o: string) => {
  const r = await request(app).post(`/api/v1/wms/orders/${o}/generate-label`).set(bearer(c.A.token)).send({});
  expect(r.status).toBe(200);
};
const parcelsOf = (c: Ctx, o: string) => withTenant(c.shopId, (trx) => trx('pack_parcels')
  .where({ shop_id: c.shopId, lasyncro_order_id: o }).whereNot('status', 'discarded').orderBy('sequence').select('id', 'sequence', 'status'));
/** The tracking number of the label that claims `parcelId`. */
const trackingOf = (c: Ctx, parcelId: string) => withTenant(c.shopId, async (trx) => (await trx('carrier_label_attempt_parcels as p')
  .join('carrier_label_purchase_attempts as a', 'a.id', 'p.attempt_id')
  .join('order_shipment_tracking as t', 't.id', 'a.shipment_tracking_id')
  .where({ 'p.shop_id': c.shopId, 'p.parcel_id': parcelId }).whereNull('p.released_at').first('t.tracking_number', 't.id')));
const carrierEvent = (c: Ctx, trackingNumber: string, rawStatus = 'TRANSIT', at = new Date()) =>
  withTenant(c.shopId, (trx) => ingestCarrierTrackingObservation(trx, {
    shopId: c.shopId, businessCarrierCode: 'shippo', statusNamespace: 'shippo', trackingNumber, rawStatus,
    eventTimestamp: at, location: 'Terminal', rawPayload: { s5: true } }));
const orderStatus = async (c: Ctx, o: string) => (await withTenant(c.shopId, (trx) =>
  trx('order_warehouse_status').where({ lasyncro_order_id: o }).first('status'))).status as string;
const departures = (c: Ctx, o: string) => withTenant(c.shopId, (trx) => trx('pack_parcel_departures')
  .where({ shop_id: c.shopId, lasyncro_order_id: o }).orderBy('recorded_at').select('*'));
const unitStatuses = (c: Ctx) => withTenant(c.shopId, (trx) => trx('inventory_units').where({ shop_id: c.shopId })
  .whereIn('status', ['packed', 'shipped']).select('status')).then((rows) => rows.reduce((m: Record<string, number>, r: any) => ({ ...m, [r.status]: (m[r.status] ?? 0) + 1 }), {}));
const writebacksFor = (o: string) => mockShopifyWriteback.mock.calls.filter((c) => c[0]?.lasyncroOrderId === o);

describe('S5.1/S5.2 — carrier evidence dispatches exact packages', () => {
  it('D1 G1: one package moving never dispatches its sibling; order is partially dispatched; Shopify waits', async () => {
    const c = await packedOrders([[1, 1]]);
    const o = c.orders[0];
    await buyLabels(c, o);
    const [p1, p2] = await parcelsOf(c, o);
    const t1 = await trackingOf(c, p1.id);
    expect(t1?.tracking_number).toBeTruthy();
    const before = await unitStatuses(c);

    await carrierEvent(c, t1.tracking_number);
    await flush();

    expect(await orderStatus(c, o)).toBe('partially_shipped');
    expect((await departures(c, o)).map((d: any) => [d.parcel_id, d.source, d.shipment_tracking_id])).toEqual([[p1.id, 'carrier', t1.id]]);
    expect(writebacksFor(o)).toHaveLength(0);
    // custody: no unit left 'packed' for a package that has not departed (generic counts fail closed until all depart)
    const after = await unitStatuses(c);
    expect((after.shipped ?? 0) - (before.shipped ?? 0)).toBeLessThanOrEqual(1);
    void p2;
  });
});

const handover = (c: Ctx, items: Array<{ lasyncro_order_id: string; parcel_ids: string[] }>, token = c.A.token) =>
  request(app).post('/api/v1/wms/outbound/handover').set(bearer(token)).send({ items });
const expectedOf = (o: string) => writebacksFor(o).map((call) => call[0].expectedRemaining);
const lineKey = async (c: Ctx, o: string) => (await withTenant(c.shopId, (trx) => trx('order_line_items')
  .where({ lasyncro_order_id: o }).first('external_line_item_id', 'lasyncro_line_item_id')));

describe('S5.1–S5.3 — full dispatch, idempotency, ambiguity, exact writeback', () => {
  it('D2 second package departs → fully dispatched; ONE writeback, quantities = dispatched contents, every tracking number', async () => {
    const c = await packedOrders([[2, 1]]);
    const o = c.orders[0];
    await buyLabels(c, o);
    const [p1, p2] = await parcelsOf(c, o);
    const [t1, t2] = [await trackingOf(c, p1.id), await trackingOf(c, p2.id)];
    await carrierEvent(c, t1.tracking_number);
    await flush();
    expect(writebacksFor(o)).toHaveLength(0);
    await carrierEvent(c, t2.tracking_number);
    await flush();
    expect(await orderStatus(c, o)).toBe('shipped');
    expect((await departures(c, o)).map((d: any) => d.parcel_id)).toEqual([p1.id, p2.id]);
    const line = await lineKey(c, o);
    const numeric = String(line.external_line_item_id).split('/').pop()!;
    expect(expectedOf(o)).toEqual([{ [numeric]: 3 }]);
    expect(writebacksFor(o)[0][0].trackingInfo).toEqual(expect.objectContaining({ numbers: [t1.tracking_number, t2.tracking_number] }));
    const units = await withTenant(c.shopId, (trx) => trx('inventory_units').where({ shop_id: c.shopId, status: 'packed' }).count<{ n: string }[]>('* as n'));
    expect(Number(units[0].n)).toBe(0);
    // a later duplicate carrier event changes nothing
    await carrierEvent(c, t2.tracking_number, 'DELIVERED');
    await flush();
    expect(writebacksFor(o)).toHaveLength(1);
    expect(await departures(c, o)).toHaveLength(2);
  });

  it('D3 duplicate + concurrent handover confirmations → one departure per package, one writeback', async () => {
    const c = await packedOrders([[1, 1]]);
    const o = c.orders[0];
    await buyLabels(c, o);
    const ids = (await parcelsOf(c, o)).map((p: any) => p.id);
    const results = await Promise.all([handover(c, [{ lasyncro_order_id: o, parcel_ids: ids }]),
      handover(c, [{ lasyncro_order_id: o, parcel_ids: ids }]), handover(c, [{ lasyncro_order_id: o, parcel_ids: [ids[0]] }])]);
    for (const r of results) expect(r.status).toBe(200);
    await flush();
    expect(await departures(c, o)).toHaveLength(2);
    expect(await orderStatus(c, o)).toBe('shipped');
    expect(writebacksFor(o)).toHaveLength(1);
    const queued = await withTenant(c.shopId, (trx) => trx('shopify_fulfillment_writebacks').where({ shop_id: c.shopId, lasyncro_order_id: o }).select('state'));
    expect(queued).toHaveLength(1);
  });

  it('D4 ambiguous tracking (one number on two labels) → nothing dispatched, alert + Problem Center item; handover clears it', async () => {
    const c = await packedOrders([[1, 1]]);
    const o = c.orders[0];
    await buyLabels(c, o);
    const [p1, p2] = await parcelsOf(c, o);
    const [t1, t2] = [await trackingOf(c, p1.id), await trackingOf(c, p2.id)];
    await withTenant(c.shopId, (trx) => trx('order_shipment_tracking').where({ id: t2.id }).update({ tracking_number: t1.tracking_number }));
    await carrierEvent(c, t1.tracking_number);
    await flush();
    expect(await orderStatus(c, o)).toBe('packed');
    expect(await departures(c, o)).toHaveLength(0);
    expect(writebacksFor(o)).toHaveLength(0);
    const alert = await withTenant(c.shopId, (trx) => trx('alerts').where({ shop_id: c.shopId, entity_id: o, alert_type: 'carrier_handoff_ambiguous' }).first('is_active'));
    expect(alert?.is_active).toBe(true);
    const listed = await request(app).get('/api/v1/wms/problem-center/shipping').set(bearer(c.ownerToken));
    expect({ s: listed.status, b: listed.status === 200 ? 'ok' : listed.body }).toEqual({ s: 200, b: 'ok' });
    expect(listed.body.items.filter((i: any) => i.lasyncro_order_id === o).map((i: any) => [i.kind, i.actions])).toEqual([['handover_ambiguous', ['handover']]]);

    const done = await handover(c, [{ lasyncro_order_id: o, parcel_ids: [p1.id, p2.id] }]);
    expect(done.body.results[0]).toEqual(expect.objectContaining({ ok: true, status: 'shipped' }));
    const after = await request(app).get('/api/v1/wms/problem-center/shipping').set(bearer(c.ownerToken));
    expect(after.body.items.filter((i: any) => i.lasyncro_order_id === o)).toEqual([]);
  });
});

describe('S5.2 — operator handover, legacy route, external and test labels, history', () => {
  it('D5 individual package, then bulk across orders; the queue shows per-package departure', async () => {
    const c = await packedOrders([[1, 1], [1]]);
    const [a, b] = c.orders;
    await buyLabels(c, a); await buyLabels(c, b);
    const [a1, a2] = await parcelsOf(c, a);
    const [b1] = await parcelsOf(c, b);
    const one = await handover(c, [{ lasyncro_order_id: a, parcel_ids: [a1.id] }]);
    expect(one.body.results[0]).toEqual(expect.objectContaining({ ok: true, status: 'partially_shipped', departed: [a1.id], remaining: 1 }));
    const queue = await request(app).get('/api/v1/wms/outbound/handoff-queue').set(bearer(c.A.token));
    const row = queue.body.orders.find((r: any) => r.lasyncro_order_id === a);
    expect({ status: row.dispatch_status, departed: row.parcels_departed, seq: row.parcels.map((p: any) => [p.sequence, Boolean(p.departed_at)]) })
      .toEqual({ status: 'partially_shipped', departed: 1, seq: [[1, true], [2, false]] });
    const bulk = await handover(c, [{ lasyncro_order_id: a, parcel_ids: [a2.id] }, { lasyncro_order_id: b, parcel_ids: [b1.id] }]);
    expect(bulk.body.results.map((r: any) => [r.ok, r.status])).toEqual([[true, 'shipped'], [true, 'shipped']]);
    const dep = await departures(c, a);
    expect(dep.every((d: any) => d.source === 'operator' && d.recorded_by != null)).toBe(true);
    await flush();
    expect(writebacksFor(a)).toHaveLength(1);
    expect(writebacksFor(b)).toHaveLength(1);
    const queueAfter = await request(app).get('/api/v1/wms/outbound/handoff-queue').set(bearer(c.A.token));
    expect(queueAfter.body.orders.map((r: any) => r.lasyncro_order_id)).not.toEqual(expect.arrayContaining([a]));
    // a package of another order is refused without touching anything
    const wrong = await handover(c, [{ lasyncro_order_id: a, parcel_ids: [b1.id] }]);
    expect({ s: wrong.status, e: wrong.body.results[0].error }).toEqual({ s: 409, e: 'PARCEL_NOT_DISPATCHABLE' });
  });

  it('D6 order-wide legacy route: refused for several packages; one package is dispatched unambiguously (with evidence)', async () => {
    const c = await packedOrders([[1, 1], [1]]);
    const [multi, single] = c.orders;
    const refused = await request(app).post(`/api/v1/wms/batch/${c.batchId}/ship`).set(bearer(c.A.token)).send({ lasyncro_order_id: multi });
    expect({ s: refused.status, e: refused.body.error }).toEqual({ s: 409, e: 'PARCEL_SELECTION_REQUIRED' });
    expect(await orderStatus(c, multi)).toBe('packed');
    const ok = await request(app).post(`/api/v1/wms/batch/${c.batchId}/ship`).set(bearer(c.A.token)).send({ lasyncro_order_id: single });
    expect({ s: ok.status, st: ok.body.status }).toEqual({ s: 200, st: 'shipped' });
    expect((await departures(c, single)).map((d: any) => d.source)).toEqual(['operator']);
    const again = await request(app).post(`/api/v1/wms/batch/${c.batchId}/ship`).set(bearer(c.A.token)).send({ lasyncro_order_id: single });
    expect(again.body).toEqual(expect.objectContaining({ status: 'shipped', already_shipped: true }));
  });

  it('D7 external label: manual handover; the merchant-entered tracking number and carrier reach Shopify', async () => {
    const c = await packedOrders([[1]]);
    const o = c.orders[0];
    const [p] = await parcelsOf(c, o);
    const assoc = await request(app).post(`/api/v1/wms/orders/${o}/parcels/${p.id}/external-label`).set(bearer(c.ownerToken))
      .send({ tracking_number: 'EXT-S5-1', carrier: 'PostNord', reason: 'Carrier portal', tracking_url: 'https://track.test/EXT-S5-1' });
    expect(assoc.status).toBe(201);
    const r = await handover(c, [{ lasyncro_order_id: o, parcel_ids: [p.id] }]);
    expect(r.body.results[0]).toEqual(expect.objectContaining({ ok: true, status: 'shipped' }));
    await flush();
    expect(writebacksFor(o)[0][0].trackingInfo).toEqual(expect.objectContaining({ number: 'EXT-S5-1', company: 'PostNord', url: 'https://track.test/EXT-S5-1' }));
  });

  it('D8 test label: handover refused; no departure, no status change, no writeback', async () => {
    const c = await packedOrders([[1]]);
    const o = c.orders[0];
    await buyLabels(c, o);
    const [p] = await parcelsOf(c, o);
    await withTenant(c.shopId, (trx) => trx('order_shipment_tracking').where({ lasyncro_order_id: o }).update({ test_label: true }));
    const r = await handover(c, [{ lasyncro_order_id: o, parcel_ids: [p.id] }]);
    expect({ s: r.status, e: r.body.results[0].error }).toEqual({ s: 409, e: 'TEST_LABEL_NOT_DISPATCHABLE' });
    expect(await departures(c, o)).toHaveLength(0);
    expect(await orderStatus(c, o)).toBe('packed');
    await flush();
    expect(writebacksFor(o)).toHaveLength(0);
  });

  it('D9 historical shipped order without package evidence: handover is a no-op; nothing fabricated', async () => {
    const c = await packedOrders([[1]]);
    const o = c.orders[0];
    const [p] = await parcelsOf(c, o);
    await withTenant(c.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_warehouse_status').where({ lasyncro_order_id: o }).update({ status: 'shipped', shipped_at: new Date('2026-11-01') });
    });
    const r = await handover(c, [{ lasyncro_order_id: o, parcel_ids: [p.id] }]);
    expect(r.body.results[0]).toEqual(expect.objectContaining({ ok: true, status: 'already_shipped', departed: [] }));
    expect(await departures(c, o)).toHaveLength(0);
    await flush();
    expect(writebacksFor(o)).toHaveLength(0);
  });
});

describe('S5.3/S5.5 — exact quantities and recovery', () => {
  it('D10 Shopify already fulfilled 1 of 2 → the writeback expects only the dispatched remainder (1)', async () => {
    const c = await packedOrders([[2]]);
    const o = c.orders[0];
    await buyLabels(c, o);
    const line = await lineKey(c, o);
    await withTenant(c.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_line_shopify_fulfillments').insert({ shop_id: c.shopId, lasyncro_order_id: o, shopify_fulfillment_id: `gid://shopify/Fulfillment/${Date.now()}`,
        external_line_item_id: line.external_line_item_id, lasyncro_line_item_id: line.lasyncro_line_item_id, quantity: 1, fulfillment_status: 'success',
        source_event_time: new Date(), source_domain_event_id: 1 });
    });
    const [p] = await parcelsOf(c, o);
    await handover(c, [{ lasyncro_order_id: o, parcel_ids: [p.id] }]);
    await flush();
    expect(expectedOf(o)).toEqual([{ [String(line.external_line_item_id).split('/').pop()!]: 1 }]);
  });

  it('D11 uncertain writeback → listed with reconcile/acknowledge; acknowledged via the existing endpoint → gone. Short order clears on Shopify evidence', async () => {
    const c = await packedOrders([[1]]);
    const o = c.orders[0];
    await buyLabels(c, o);
    const [p] = await parcelsOf(c, o);
    await handover(c, [{ lasyncro_order_id: o, parcel_ids: [p.id] }]);
    await flush();
    const attempt = await withTenant(c.shopId, (trx) => trx('shopify_fulfillment_writebacks').where({ shop_id: c.shopId, lasyncro_order_id: o }).first('attempt_id', 'state'));
    expect(attempt.state).toBe('queued'); // executor mocked: nothing was sent
    await withTenant(c.shopId, async (trx) => {
      await trx('shopify_fulfillment_writebacks').where({ attempt_id: attempt.attempt_id }).update({ state: 'pending' });
      await trx('shopify_fulfillment_writebacks').where({ attempt_id: attempt.attempt_id }).update({ state: 'uncertain', outcome_detail: 'timeout' });
    });
    const list = async () => (await request(app).get('/api/v1/wms/problem-center/shipping').set(bearer(c.ownerToken))).body.items
      .filter((i: any) => i.lasyncro_order_id === o).map((i: any) => [i.kind, i.actions]);
    expect(await list()).toEqual([['writeback_uncertain', ['reconcile', 'acknowledge']]]);
    const ack = await request(app).post(`/api/v1/wms/orders/${o}/shopify-writeback/${attempt.attempt_id}/resolve`).set(bearer(c.ownerToken))
      .send({ action: 'acknowledge', note: 'Checked in Shopify: not fulfilled, will fulfill there' });
    expect(ack.status).toBe(200);
    // acknowledged + still short in Shopify + a mismatch alert → "fulfill in Shopify" (no in-app resend)
    await withTenant(c.shopId, (trx) => trx('alerts').insert({ shop_id: c.shopId, alert_key: `s5-test:${o}`, source: 'shopify_fulfillment',
      alert_type: 'physical_shipment_commercial_mismatch', severity: 'warning', title: 't', message: 'm', entity_id: o, entity_type: 'order',
      is_active: true, category: 'data_trust', audience: 'operator' }));
    expect(await list()).toEqual([['shopify_not_fulfilled', []]]);
    const line = await lineKey(c, o);
    await withTenant(c.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_line_shopify_fulfillments').insert({ shop_id: c.shopId, lasyncro_order_id: o, shopify_fulfillment_id: `gid://shopify/Fulfillment/${Date.now()}`,
        external_line_item_id: line.external_line_item_id, lasyncro_line_item_id: line.lasyncro_line_item_id, quantity: 1, fulfillment_status: 'success',
        source_event_time: new Date(), source_domain_event_id: 2 });
    });
    expect(await list()).toEqual([]);
  });
});


describe('S6 — shipment monitoring lifecycle', () => {
  it('S6-M1: configurable alerts are deduplicated and automatically resolved', async () => {
    const c = await packedOrders([[1, 1]]);
    const o = c.orders[0];
    await buyLabels(c, o);

    const [p1, p2] = await parcelsOf(c, o);
    const t1 = await trackingOf(c, p1.id);
    expect(t1?.tracking_number).toBeTruthy();

    const hour = 3_600_000;
    const ago = (hours: number) => new Date(Date.now() - hours * hour);

    const collection1 = `shipment_monitoring:${p1.id}:overdue_collection`;
    const collection2 = `shipment_monitoring:${p2.id}:overdue_collection`;
    const movement = `shipment_monitoring:${p1.id}:label_without_movement`;
    const deadline = `shipment_monitoring:${p1.id}:delivery_commitment_missed`;
    const stall = `carrier_webhook:${t1.id}:carrier_stalled`;

    const activeKeys = async () => withTenant(c.shopId, async trx => {
      const rows = await trx('alerts')
        .where({ shop_id: c.shopId, entity_id: o, is_active: true })
        .whereIn('alert_key', [
          collection1, collection2, movement, deadline, stall
        ])
        .select('alert_key');
      return rows.map(r => r.alert_key).sort();
    });

    const expectAlerts = async (...keys: string[]) => {
      expect(await activeKeys()).toEqual(keys.sort());
    };

    const configure = (values: Record<string, number | null>) =>
      withTenant(c.shopId, trx => trx('shop_shipping_rules')
        .where({ shop_id: c.shopId }).update(values));

    // Synthetic timing in the disposable integration database only.
    await withTenant(c.shopId, async trx => {
      await trx.raw("SET LOCAL synchroflow.projection = 'true'");
      await trx('order_warehouse_status')
        .where({ lasyncro_order_id: o })
        .update({ packed_at: ago(120) });
    });

    // Disabled monitoring generates no inactivity alerts.
    await runCarrierStallDetectionCycle();
    await expectAlerts();

    await configure({
      collection_overdue_hours: 24,
      initial_movement_hours: 24,
      transit_stall_hours: 72
    });

    await runCarrierStallDetectionCycle();
    await expectAlerts(collection1, collection2);

    // Repeated sweep must not duplicate alerts.
    await runCarrierStallDetectionCycle();
    await expectAlerts(collection1, collection2);

    // One package handed over; sibling still waiting.
    await withTenant(c.shopId, async trx => {
      const owner = await trx('users')
        .where({ shop_id: c.shopId, role: 'owner' })
        .first('id');

      expect(owner).toBeTruthy();

      await trx.raw("SET LOCAL synchroflow.projection = 'true'");

      await dispatchParcels(trx, {
        shopId: c.shopId,
        lasyncroOrderId: o,
        parcelIds: [p1.id],
        source: 'operator',
        userId: Number(owner.id),
        departedAt: ago(96)
      });

      await trx('order_shipment_tracking')
        .where({ shop_id: c.shopId, id: t1.id })
        .update({
          latest_status: 'announced',
          latest_event_at: null,
          is_stalled: false
        });
    });

    await runCarrierStallDetectionCycle();
    await expectAlerts(collection2, movement);

    // Carrier movement resolves the initial-movement condition.
    await carrierEvent(c, t1.tracking_number, 'TRANSIT');

    await withTenant(c.shopId, async trx => {
      await trx('order_shipment_tracking')
        .where({ shop_id: c.shopId, id: t1.id })
        .update({ latest_event_at: ago(80) });

      await trx('order_delivery_commitments')
        .where({ shop_id: c.shopId, lasyncro_order_id: o })
        .update({
          min_delivery_at: null,
          max_delivery_at: ago(1)
        });
    });

    await runCarrierStallDetectionCycle();
    await expectAlerts(collection2, deadline, stall);

    const problems = await request(app)
      .get('/api/v1/wms/problem-center/shipping')
      .set(bearer(c.ownerToken));

    expect(problems.status).toBe(200);
    expect(problems.body.items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'carrier_attention',
        lasyncro_order_id: o
      })
    ]));

    // Merchant increases threshold: inactivity alert clears.
    await configure({ transit_stall_hours: 120 });
    await runCarrierStallDetectionCycle();
    await expectAlerts(collection2, deadline);

    // Disabling collection monitoring clears its existing alert.
    await configure({ collection_overdue_hours: null });
    await runCarrierStallDetectionCycle();
    await expectAlerts(deadline);

    // Confirmed delivery resolves the missed-deadline condition.
    await carrierEvent(c, t1.tracking_number, 'DELIVERED');
    await runCarrierStallDetectionCycle();
    await expectAlerts();

    expect(await orderStatus(c, o)).toBe('partially_shipped');
    expect(writebacksFor(o)).toHaveLength(0);
  });

  it('D12 a cancelled order is flagged while it waits and after it leaves; the departure is still recorded', async () => {
    const c = await packedOrders([[1], [1]]);
    const [cancelled, untouched] = c.orders;
    await buyLabels(c, cancelled); await buyLabels(c, untouched);
    await withTenant(c.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      const { external_order_id } = await trx('external_order_identity_map').where({ lasyncro_order_id: cancelled }).first('external_order_id');
      await handleOrdersCancelled({ domainEvent: { shop_id: c.shopId, event_type: 'orders/cancelled', event_payload: { id: external_order_id } },
        domain_event_id: 1, canonicalEventTime: new Date(), trx });
    });
    const flags = async () => {
      const res = await request(app).get('/api/v1/orders/outbound?state=all&period=all').set(bearer(c.ownerToken));
      expect(res.status).toBe(200);
      return Object.fromEntries(res.body.orders.map((o: any) => [o.lasyncro_order_id, [o.dispatch_status, o.order_cancelled]]));
    };
    const queue = await request(app).get('/api/v1/wms/outbound/handoff-queue').set(bearer(c.A.token));
    expect(Object.fromEntries(queue.body.orders.map((o: any) => [o.lasyncro_order_id, [o.dispatch_status, o.order_cancelled]])))
      .toEqual({ [cancelled]: ['packed', true], [untouched]: ['packed', false] });
    expect(await flags()).toEqual({ [cancelled]: ['packed', true], [untouched]: ['packed', false] });

    const [parcel] = await parcelsOf(c, cancelled);
    const left = await handover(c, [{ lasyncro_order_id: cancelled, parcel_ids: [parcel.id] }]);
    expect(left.body.results[0]).toEqual(expect.objectContaining({ ok: true, status: 'shipped' }));
    expect((await flags())[cancelled]).toEqual(['shipped', true]);
  });

  it('D13 (MAP-05 P5-B, B7) the map names the cancelled order, its batch and the parcels still here, and changes no count', async () => {
    const c = await packedOrders([[1, 1], [1], [1]]);
    const [cancelled] = c.orders;
    const read = async () => (await getLiveActivity(c.shopId));
    const before = await read();
    expect(before.cancelledAwaitingPickup).toEqual({ total: 0, orders: [] });
    await withTenant(c.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_fulfillment_status').where({ lasyncro_order_id: cancelled }).update({ status: 'cancelled' });
    });
    const [first, second] = await parcelsOf(c, cancelled);
    const parcel = (p: any) => ({ parcel_id: p.id, sequence: p.sequence });
    const after = await read();
    expect(after.packedNotShipped).toBe(before.packedNotShipped);
    expect(after.cancelledAwaitingPickup).toEqual({ total: 1, orders: [expect.objectContaining({
      lasyncro_order_id: cancelled, pick_batch_id: c.batchId, parcels: [parcel(first), parcel(second)] })] });

    await buyLabels(c, cancelled);
    expect((await handover(c, [{ lasyncro_order_id: cancelled, parcel_ids: [first.id] }])).body.results[0]).toMatchObject({ ok: true });
    expect((await read()).cancelledAwaitingPickup.orders.map((o: any) => o.parcels)).toEqual([[parcel(second)]]);
    expect((await handover(c, [{ lasyncro_order_id: cancelled, parcel_ids: [second.id] }])).body.results[0]).toMatchObject({ ok: true, status: 'shipped' });
    expect((await read()).cancelledAwaitingPickup).toEqual({ total: 0, orders: [] });
  });

  it('D14 (MAP-05 P5-B C1, B7d) a remaining cancelled parcel stays named when no whole order awaits pickup, and Outbound lists it', async () => {
    const c = await packedOrders([[1, 1], [1, 1]]);
    const [partly, whole] = c.orders;
    await withTenant(c.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_fulfillment_status').whereIn('lasyncro_order_id', c.orders).update({ status: 'cancelled' });
    });
    for (const order of c.orders) await buyLabels(c, order);
    const outbound = async (state: string) => {
      const res = await request(app).get(`/api/v1/orders/outbound?state=${state}&period=all`).set(bearer(c.ownerToken));
      expect(res.status).toBe(200);
      return res.body.orders as any[];
    };
    const ids = (rows: any[]) => rows.map((o) => o.lasyncro_order_id);
    const [gone, here] = await parcelsOf(c, partly);
    expect((await handover(c, [{ lasyncro_order_id: partly, parcel_ids: [gone.id] }])).body.results[0]).toMatchObject({ ok: true });

    // One whole order and one that has partly left: every affected order is in one of the two lists.
    const mixed = await getLiveActivity(c.shopId);
    expect(mixed).toMatchObject({ packedNotShipped: 1, cancelledPartlyDeparted: 1, cancelledAwaitingPickup: { total: 2 } });
    expect(ids(await outbound('ready_to_dispatch'))).toEqual([whole]);
    expect(ids(await outbound('partially_dispatched'))).toEqual([partly]);

    const all = (await parcelsOf(c, whole)).map((p: any) => p.id);
    expect((await handover(c, [{ lasyncro_order_id: whole, parcel_ids: all }])).body.results[0]).toMatchObject({ ok: true, status: 'shipped' });
    const live = await getLiveActivity(c.shopId);
    expect(live.packedNotShipped).toBe(0);
    expect(live.cancelledPartlyDeparted).toBe(1);
    expect(live.cancelledAwaitingPickup).toEqual({ total: 1, orders: [expect.objectContaining({
      lasyncro_order_id: partly, parcels: [{ parcel_id: here.id, sequence: here.sequence }] })] });
    const [row] = await outbound('partially_dispatched');
    expect(row).toMatchObject({ lasyncro_order_id: partly, order_cancelled: true, departed_count: 1, parcel_count: 2 });
    expect(row.parcels.filter((p: any) => !p.departed_at).map((p: any) => p.parcel_id)).toEqual([here.id]);

    expect((await handover(c, [{ lasyncro_order_id: partly, parcel_ids: [here.id] }])).body.results[0]).toMatchObject({ ok: true, status: 'shipped' });
    expect(await getLiveActivity(c.shopId)).toMatchObject({ cancelledPartlyDeparted: 0, cancelledAwaitingPickup: { total: 0, orders: [] } });
  });

  it('D15 (MAP-05) pickup counts: whole orders include cancelled ones; only partly dispatched cancellations are apart', async () => {
    const c = await packedOrders([[1, 1], [1, 1], [1], [1, 1]]);
    const [ordinary, cancelledWhole, cancelledThenGone, cancelledPartly] = c.orders;
    const read = async () => {
      const live = await getLiveActivity(c.shopId);
      return { awaiting: live.packedNotShipped, cancelled: live.cancelledAwaitingPickup.total, partly: live.cancelledPartlyDeparted };
    };
    const cancel = (order: string) => withTenant(c.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_fulfillment_status').where({ lasyncro_order_id: order }).update({ status: 'cancelled' });
    });
    const dispatchFirstParcel = async (order: string) => {
      await buyLabels(c, order);
      const [parcel] = await parcelsOf(c, order);
      expect((await handover(c, [{ lasyncro_order_id: order, parcel_ids: [parcel.id] }])).body.results[0]).toMatchObject({ ok: true });
    };
    const awaitingList = async () => (await request(app).get('/api/v1/orders/outbound?state=ready_to_dispatch&period=all')
      .set(bearer(c.ownerToken))).body.orders.map((o: any) => [o.lasyncro_order_id, o.order_cancelled]);

    // Ordinary packed orders.
    expect(await read()).toEqual({ awaiting: 4, cancelled: 0, partly: 0 });
    // A fully packed cancellation stays in awaiting pickup and is also named as cancelled: one order, both figures.
    await cancel(cancelledWhole);
    expect(await read()).toEqual({ awaiting: 4, cancelled: 1, partly: 0 });
    // A cancelled order whose only parcel departs leaves both figures.
    await cancel(cancelledThenGone);
    expect(await read()).toEqual({ awaiting: 4, cancelled: 2, partly: 0 });
    await dispatchFirstParcel(cancelledThenGone);
    expect(await read()).toEqual({ awaiting: 3, cancelled: 1, partly: 0 });
    // A partly shipped cancellation is counted only among the cancelled, never as a whole order.
    await cancel(cancelledPartly);
    await dispatchFirstParcel(cancelledPartly);
    // Mixed: ordinary + cancelled whole in awaiting pickup; the partly dispatched one apart.
    const mixed = await read();
    expect(mixed).toEqual({ awaiting: 2, cancelled: 2, partly: 1 });
    expect(await awaitingList()).toEqual(expect.arrayContaining([[ordinary, false], [cancelledWhole, true]]));
    expect(await awaitingList()).toHaveLength(mixed.awaiting);
    expect((await awaitingList()).filter(([, flag]: [string, boolean]) => flag)).toHaveLength(mixed.cancelled - mixed.partly);
  });
});

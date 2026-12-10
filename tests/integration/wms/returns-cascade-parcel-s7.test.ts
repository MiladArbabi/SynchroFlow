/**
 * SF-SHIP-S7-RETURNS-CASCADE-001 — expected returns linked to the dispatched package (D07, RC02/RC03/RC05).
 * Disposable test DB only. Carrier purchases are faked (Shippo seam); Shopify writeback is mocked.
 *
 *   RC02 a return-to-sender event on ONE package's label expects THAT package back, with that package's
 *        verified contents and nothing else — no fabricated allocation for its sibling
 *   RC03 the sibling package's own return-to-sender event creates its own independent expected return
 *   RC05 two expected packages of one order are never resolved arbitrarily by a physical scan
 *
 * The order-level fallback (no package identity) is covered by
 * tests/integration/returns/returns-expected-return-s7.test.ts.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { getOrRotateOpenUsagePeriod } from 'api-src/api/billing/usagePeriod.service';
import { encrypt } from 'api-src/security/encryption.service';
import { shippoCarrierService } from 'api-src/services/wms/carriers/shippo.carrier.service';
import { setOrderSnapshotFetcherForTests } from 'api-src/services/shipping/deliveryCommitment.service';
import { ingestCarrierTrackingObservation } from 'api-src/api/webhooks/ingestCarrierTrackingObservation';
import { resolveOrCreateReturnJobForScan } from 'api-src/services/returns/returnJobs.service';
import { app, claim, complete, fixture, type Fx, type Member } from './pick-assign-sf-01.fixture';
import { setCommitment, setShippingRules } from './label-intelligence-s3.fixture';

jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('api-src/services/wms/shopifyFulfillmentWriteback.service', () => ({
  ...jest.requireActual('api-src/services/wms/shopifyFulfillmentWriteback.service'),
  writeShopifyFulfillment: jest.fn().mockResolvedValue('written'),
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
  generateSpy = jest.spyOn(shippoCarrierService, 'generateLabel').mockImplementation(async (input: any) => {
    if (input?.onBeforePurchase) await input.onBeforePurchase({ providerRateId: `rate_${crypto.randomUUID()}` });
    const t = `TRK-${crypto.randomBytes(4).toString('hex')}`;
    return { carrierCode: 'shippo', trackingNumber: t, trackingUrl: `https://tracking.test/${t}`, labelUrl: `https://labels.test/${t}.pdf`,
      labelPdf: null, shippingCostExclVat: 5, shippingCostCurrency: 'SEK', carrierZone: null, providerCarrierAccountId: null } as any;
  });
  setOrderSnapshotFetcherForTests(async () => { throw new Error('NO_SNAPSHOT_IN_THIS_TEST'); });
});
afterEach(() => generateSpy.mockRestore());

// ── fixtures: the same packing path as the certified S3/S5 suites ─────────────
// Deliberately a local copy rather than an import from dispatch-s5.test.ts: importing a suite would
// re-run it, and extracting the helper would put a certified S5 file in this change's blast radius.
type Ctx = { fx: Fx; shopId: number; batchId: string; orders: string[]; A: Member; ownerToken: string };

async function shopWithCarrier() {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  await withTenant(shopId, async (trx) => {
    const sub = { tier: 'core', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: 'cus_s7_fixture' };
    const existing = await trx('shop_subscriptions').where({ shop_id: shopId }).first('id');
    if (existing) await trx('shop_subscriptions').where({ shop_id: shopId }).update(sub);
    else await trx('shop_subscriptions').insert({ shop_id: shopId, ...sub });
    const period = await getOrRotateOpenUsagePeriod(trx, shopId);
    await trx('shop_usage_metrics').where({ id: period.id, shop_id: shopId }).update({ shipped_orders: 10 });
    await trx('shop_carrier_settings').insert({ shop_id: shopId, carrier_code: 'shippo', api_token: JSON.stringify(encrypt('shippo-fixture-s7')), is_active: true });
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
      lasyncro_product_id: variant.lasyncro_product_id, lasyncro_variant_id: variant.lasyncro_variant_id, sku: null, title: 'S7 line',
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
  .where({ shop_id: c.shopId, lasyncro_order_id: o }).whereNot('status', 'discarded').orderBy('sequence').select('id', 'sequence', 'pick_batch_id'));
const trackingOf = (c: Ctx, parcelId: string) => withTenant(c.shopId, async (trx) => (await trx('carrier_label_attempt_parcels as p')
  .join('carrier_label_purchase_attempts as a', 'a.id', 'p.attempt_id')
  .join('order_shipment_tracking as t', 't.id', 'a.shipment_tracking_id')
  .where({ 'p.shop_id': c.shopId, 'p.parcel_id': parcelId }).whereNull('p.released_at').first('t.tracking_number', 't.id')));
const carrierEvent = (c: Ctx, trackingNumber: string, rawStatus: string, at = new Date()) =>
  withTenant(c.shopId, (trx) => ingestCarrierTrackingObservation(trx, {
    shopId: c.shopId, businessCarrierCode: 'shippo', statusNamespace: 'shippo', trackingNumber, rawStatus,
    eventTimestamp: at, location: 'Terminal', rawPayload: { s7: true } }));
const returnJobs = (c: Ctx, o: string) => withTenant(c.shopId, (trx) => trx('return_jobs')
  .where({ shop_id: c.shopId, lasyncro_order_id: o }).orderBy('created_at').select('*'));
const expectedContents = (c: Ctx, returnJobId: string) => withTenant(c.shopId, (trx) => trx('return_job_expected_contents')
  .where({ shop_id: c.shopId, return_job_id: returnJobId }).select('*'));
const seedRefund = (c: Ctx, o: string) => withTenant(c.shopId, async (trx) => {
  const id = crypto.randomUUID();
  await trx('refund_executions').insert({
    lasyncro_refund_execution_id: id, lasyncro_order_id: o, platform: 'shopify',
    external_refund_id: `s7-${crypto.randomBytes(6).toString('hex')}`, total_refund_amount: '10.00',
    executed_at: new Date(), created_at: new Date(), updated_at: new Date(),
  });
  return id;
});
const parcelContents = (c: Ctx, parcelId: string) => withTenant(c.shopId, (trx) => trx('pack_parcel_contents')
  .where({ shop_id: c.shopId, parcel_id: parcelId }).select('lasyncro_line_item_id', 'lasyncro_unit_id', 'quantity'));

describe('S7 — a returned package is expected back as itself', () => {
  it('RC02 expects the package the carrier returned, with that package verified contents and no sibling allocation', async () => {
    const c = await packedOrders([[1, 1]]);
    const o = c.orders[0];
    await buyLabels(c, o);
    const [p1, p2] = await parcelsOf(c, o);
    const t1 = await trackingOf(c, p1.id);
    expect(t1?.tracking_number).toBeTruthy();

    await carrierEvent(c, t1.tracking_number, 'RETURNED');
    await flush();

    const jobs = await returnJobs(c, o);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toEqual(expect.objectContaining({
      origin: 'undelivered_return',
      source: 'carrier_webhook',
      status: 'expected',
      expected_from_parcel_id: p1.id,
      expected_from_pick_batch_id: p1.pick_batch_id,
    }));

    // The expectation mirrors package 1's own verified contents — not the order's, not package 2's.
    const expected = await expectedContents(c, jobs[0].return_job_id);
    const actual = await parcelContents(c, p1.id);
    expect(expected).toHaveLength(actual.length);
    expect(expected.map((r: any) => [r.lasyncro_line_item_id, r.lasyncro_unit_id, r.expected_quantity]).sort())
      .toEqual(actual.map((r: any) => [r.lasyncro_line_item_id, r.lasyncro_unit_id, Number(r.quantity)]).sort());
    expect(expected.every((r: any) => r.parcel_id === p1.id)).toBe(true);
    // Nothing was recorded for the sibling package, which has not been reported returned.
    const siblingExpectations = await withTenant(c.shopId, (trx) => trx('return_job_expected_contents')
      .where({ shop_id: c.shopId, parcel_id: p2.id }).select('id'));
    expect(siblingExpectations).toEqual([]);
  });

  it('RC03 the sibling package returning creates its own independent expected return, and replays add none', async () => {
    const c = await packedOrders([[1, 1]]);
    const o = c.orders[0];
    await buyLabels(c, o);
    const [p1, p2] = await parcelsOf(c, o);
    const t1 = await trackingOf(c, p1.id);
    const t2 = await trackingOf(c, p2.id);
    expect(t2.tracking_number).not.toBe(t1.tracking_number);

    await carrierEvent(c, t1.tracking_number, 'RETURNED', new Date(Date.now() - 60_000));
    await flush();
    await carrierEvent(c, t2.tracking_number, 'RETURNED');
    await flush();

    const jobs = await returnJobs(c, o);
    expect(jobs).toHaveLength(2);
    expect(jobs.map((j: any) => j.expected_from_parcel_id).sort()).toEqual([p1.id, p2.id].sort());
    expect(jobs.every((j: any) => j.status === 'expected')).toBe(true);

    // A replayed webhook for either package adds nothing.
    await carrierEvent(c, t1.tracking_number, 'RETURNED', new Date(Date.now() - 60_000));
    await carrierEvent(c, t2.tracking_number, 'RETURNED');
    await flush();
    expect(await returnJobs(c, o)).toHaveLength(2);
  });

  it('RC02 a test booking never becomes a returned package at all', async () => {
    const c = await packedOrders([[1, 1]]);
    const o = c.orders[0];
    await buyLabels(c, o);
    const [p1] = await parcelsOf(c, o);
    const t1 = await trackingOf(c, p1.id);

    // A test booking's package never physically leaves. The certified S5 path refuses its dispatch
    // (TEST_LABEL_NOT_DISPATCHABLE) and that refusal fails the whole ingest closed, so no return is
    // prepared and no package is identified as returned. Same fixture shape as the S5 D8 case.
    await withTenant(c.shopId, (trx) => trx('order_shipment_tracking').where({ id: t1.id }).update({ test_label: true }));

    await expect(carrierEvent(c, t1.tracking_number, 'RETURNED')).rejects.toThrow(/TEST_LABEL_NOT_DISPATCHABLE/);
    await flush();

    expect(await returnJobs(c, o)).toEqual([]);
  });

  it('RC02 tracking that two packages departed under identifies neither', async () => {
    const c = await packedOrders([[1, 1]]);
    const o = c.orders[0];
    await buyLabels(c, o);
    const [p1, p2] = await parcelsOf(c, o);
    const t1 = await trackingOf(c, p1.id);

    // The S5 D4 ambiguity class seen from Returns: one tracking row carries departure evidence for two
    // packages, so it cannot say which one came back.
    await withTenant(c.shopId, (trx) => trx('pack_parcel_departures').insert({
      shop_id: c.shopId, parcel_id: p2.id, lasyncro_order_id: o, pick_batch_id: p2.pick_batch_id,
      source: 'carrier', shipment_tracking_id: t1.id, carrier_event_type: 'in_transit', departed_at: new Date(),
    }));

    await carrierEvent(c, t1.tracking_number, 'RETURNED');
    await flush();

    const jobs = await returnJobs(c, o);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].expected_from_parcel_id).toBeNull();
    expect(await expectedContents(c, jobs[0].return_job_id)).toEqual([]);
  });

  it('RC04 a refund of a multi-package order is never attributed to one returned package', async () => {
    const c = await packedOrders([[1, 1]]);
    const o = c.orders[0];
    await buyLabels(c, o);
    const [p1] = await parcelsOf(c, o);
    const t1 = await trackingOf(c, p1.id);

    // Two refunds of this order, neither provably about the package coming back.
    const refundA = await seedRefund(c, o);
    const refundB = await seedRefund(c, o);

    await carrierEvent(c, t1.tracking_number, 'RETURNED');
    await flush();

    const jobs = await returnJobs(c, o);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].expected_from_parcel_id).toBe(p1.id);
    // Records stay independent: no invented relationship to either refund.
    expect(jobs[0].lasyncro_refund_execution_id).toBeNull();
    const owners = await withTenant(c.shopId, (trx) => trx('return_jobs')
      .whereIn('lasyncro_refund_execution_id', [refundA, refundB]).select('return_job_id'));
    expect(owners).toEqual([]);
  });

  it('RC04 a single refund is not attributed by the carrier event either', async () => {
    const c = await packedOrders([[1, 1]]);
    const o = c.orders[0];
    await buyLabels(c, o);
    const [p1] = await parcelsOf(c, o);
    const t1 = await trackingOf(c, p1.id);
    await seedRefund(c, o);

    await carrierEvent(c, t1.tracking_number, 'RETURNED');
    await flush();

    const jobs = await returnJobs(c, o);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].lasyncro_refund_execution_id).toBeNull();
  });

  it('RC05 a physical scan never picks between two expected packages on its own', async () => {
    const c = await packedOrders([[1, 1]]);
    const o = c.orders[0];
    await buyLabels(c, o);
    const [p1, p2] = await parcelsOf(c, o);
    const t1 = await trackingOf(c, p1.id);
    const t2 = await trackingOf(c, p2.id);
    await carrierEvent(c, t1.tracking_number, 'RETURNED', new Date(Date.now() - 60_000));
    await carrierEvent(c, t2.tracking_number, 'RETURNED');
    await flush();

    const ambiguous = await resolveOrCreateReturnJobForScan(c.shopId, o, c.A.userId);
    expect(ambiguous.ambiguous).toBe(true);
    expect(ambiguous.returnJobId).toBeNull();
    expect((ambiguous.candidates ?? []).map((x) => x.parcelSequence).sort()).toEqual([1, 2]);
    expect((await returnJobs(c, o)).every((j: any) => j.status === 'expected' && j.claimed_by === null)).toBe(true);

    const chosen = await resolveOrCreateReturnJobForScan(c.shopId, o, c.A.userId,
      (ambiguous.candidates ?? []).find((x) => x.parcelSequence === 2)!.returnJobId);
    expect(chosen.status).toBe('in_progress');
    const after = await returnJobs(c, o);
    expect(after.find((j: any) => j.expected_from_parcel_id === p1.id).status).toBe('expected');
    expect(after.find((j: any) => j.expected_from_parcel_id === p2.id).status).toBe('in_progress');
  });
});

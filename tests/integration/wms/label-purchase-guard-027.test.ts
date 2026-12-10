/**
 * SF-PACK-B2-1-CARRIER-PURCHASE-GUARD-027 — fail-closed deployment switch for NEW paid label purchases.
 *
 * Real routes and middleware, sf_app under FORCE RLS, disposable DB only. The carrier is a deterministic fake
 * (`shippoCarrierService.generateLabel` / `.reconcileLabel` replaced); every PAID request that reaches it is counted
 * in `carrier.purchases`. Nothing reaches Shippo or Sendcloud. Fixture helpers mirror label-purchase-safety-b.test.ts.
 *
 * G1 disabled by default (unset), even with a carrier saved through Settings → Carriers and request-side hints
 * G2 bulk route disabled per order
 * G3 invalid values (TRUE, 1, yes, " true", false, "") → disabled
 * G4 explicitly enabled ("true") → exactly one purchase; afterwards, disabled → the purchased label is still reused
 * G5 disabled does not block lookup-only reconciliation of an uncertain attempt (generate route and reconcile route)
 * G6 backstop: switch turned off between eligibility and the paid request → no request, attempt failed_definitive
 * G7 deprecated direct seam generateAndPersistLabel → refused before any provider call
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { getOrRotateOpenUsagePeriod } from 'api-src/api/billing/usagePeriod.service';
import { encrypt } from 'api-src/security/encryption.service';
import { shippoCarrierService } from 'api-src/services/wms/carriers/shippo.carrier.service';
import { CarrierPurchaseError } from 'api-src/services/wms/carriers/ICarrierProvider';
import { generateAndPersistLabel } from 'api-src/services/wms/carrierLabel.service';
import { LabelPurchaseDisabledError } from 'api-src/services/wms/carriers/labelPurchaseGuard';
import { app, claim, complete, fixture } from './pick-assign-sf-01.fixture';
// S3 (SF-SHIP-S3-LABEL-INTELLIGENCE-001): purchases need a customer commitment, a merchant rule and a reliable parcel
// measurement; the purchase / reuse / reconciliation contract asserted here is unchanged.
import { makeLabelReady } from './label-intelligence-s3.fixture';

const mockDispatchNotification = jest.fn().mockResolvedValue(undefined);
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: (...args: unknown[]) => mockDispatchNotification(...args),
}));
jest.setTimeout(300_000);

const ENV = 'CARRIER_LABEL_PURCHASE_ENABLED';
const originalEnv = process.env[ENV];
const setSwitch = (v: string | undefined) => { if (v === undefined) delete process.env[ENV]; else process.env[ENV] = v; };
afterAll(async () => { setSwitch(originalEnv); await db.destroy(); });

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

type Label = { carrierCode: string; trackingNumber: string | null; trackingUrl: string | null; labelUrl: string | null;
  labelPdf: null; shippingCostExclVat: number | null; shippingCostCurrency: string | null; carrierZone: string | null;
  providerCarrierAccountId: string | null };
const label = (tracking: string): Label => ({
  carrierCode: 'shippo', trackingNumber: tracking, trackingUrl: `https://tracking.test/${tracking}`, labelUrl: `https://labels.test/${tracking}.pdf`,
  labelPdf: null, shippingCostExclVat: 5, shippingCostCurrency: 'USD', carrierZone: null, providerCarrierAccountId: null,
});
const carrier = {
  purchases: 0, reconcileCalls: 0,
  purchase: (async () => label('UNSET')) as (n: number, input: any) => Promise<Label>,
  reconcile: (async () => ({ status: 'not_found', detail: {} })) as (input: any) => Promise<any>,
};
const originalReconcile = (shippoCarrierService as any).reconcileLabel;
let generateSpy: jest.SpyInstance;
beforeEach(() => {
  setSwitch(undefined); // default for every test: unset = disabled
  carrier.purchases = 0; carrier.reconcileCalls = 0;
  generateSpy = jest.spyOn(shippoCarrierService, 'generateLabel').mockImplementation(async (input: any) => {
    if (input?.onBeforePurchase) await input.onBeforePurchase({ providerRateId: `rate_${crypto.randomUUID()}` });
    carrier.purchases += 1;
    return carrier.purchase(carrier.purchases, input) as any;
  });
  (shippoCarrierService as any).reconcileLabel = jest.fn(async (input: any) => { carrier.reconcileCalls += 1; return carrier.reconcile(input); });
});
afterEach(() => {
  generateSpy.mockRestore(); (shippoCarrierService as any).reconcileLabel = originalReconcile;
  jest.restoreAllMocks();
});

async function addressedOrder(shopId: number, variant: { lasyncro_variant_id: string; lasyncro_product_id: string }) {
  const orderId = crypto.randomUUID();
  const now = new Date();
  await withTenant(shopId, async (trx) => {
    await trx('orders').insert({
      lasyncro_order_id: orderId, shop_id: shopId, payment_state: 'paid', currency: 'USD',
      total_price: '100.00', subtotal_price: '100.00', total_tax: '0.00',
      order_created_at: now, order_updated_at: now, created_at: now, updated_at: now,
      shipping_name: 'Fixture Recipient', shipping_address1: '1 Fixture St', shipping_city: 'Testville',
      shipping_zip: '90210', shipping_country_code: 'US', shipping_phone: '+15555550100',
    });
    await trx('external_order_identity_map').insert({
      lasyncro_order_id: orderId, shop_id: shopId, platform: 'shopify',
      external_order_id: String(Date.now()) + String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0'),
    });
    await trx('order_line_items').insert({
      lasyncro_line_item_id: crypto.randomUUID(), lasyncro_order_id: orderId,
      lasyncro_product_id: variant.lasyncro_product_id, lasyncro_variant_id: variant.lasyncro_variant_id,
      sku: null, title: 'G line', quantity: 1, unit_price: '10.00', line_total: '10.00', created_at: now, updated_at: now,
    });
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').insert({
      lasyncro_fulfillment_id: crypto.randomUUID(), lasyncro_order_id: orderId, status: 'pending', status_updated_at: now,
    });
  });
  return orderId;
}

/** `count` packed, addressed orders in one shop with an active (fake) Shippo carrier and a default sender. */
async function packedOrders(count: number) {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  await withTenant(shopId, async (trx) => {
    const sub = { tier: 'core', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: 'cus_g027_fixture' };
    const existing = await trx('shop_subscriptions').where({ shop_id: shopId }).first('id');
    if (existing) await trx('shop_subscriptions').where({ shop_id: shopId }).update(sub);
    else await trx('shop_subscriptions').insert({ shop_id: shopId, ...sub });
    const period = await getOrRotateOpenUsagePeriod(trx, shopId);
    await trx('shop_usage_metrics').where({ id: period.id, shop_id: shopId }).update({ shipped_orders: 10 });
    await trx('shop_carrier_settings').insert({
      shop_id: shopId, carrier_code: 'shippo', api_token: JSON.stringify(encrypt('shippo-fixture-g027')), is_active: true,
    });
    await trx('shop_sender_addresses').insert({
      shop_id: shopId, name: 'Sender Co', street1: '1 Sender Way', city: 'Senderton', state: 'NY',
      postal_code: '10001', country_code: 'US', phone: '+15555550101', is_default: true,
    });
  });
  const orders: string[] = [];
  for (let i = 0; i < count; i++) orders.push(await addressedOrder(shopId, fx.variants[0]));
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken)).send({ priority_order_ids: orders, exclusive: true });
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
  const barcode = (await withTenant(shopId, (trx) => trx('variants').where({ shop_id: shopId, lasyncro_variant_id: fx.variants[0].lasyncro_variant_id }).first('barcode'))).barcode;
  for (const o of orders) {
    const opened = await request(app).post(`/api/v1/wms/batch/${batchId}/pack/orders/${o}/open`).set(bearer(fx.A.token)).send({});
    expect(opened.status).toBe(200);
    const scan = await request(app).post('/api/v1/wms/pack/scan').set(bearer(fx.A.token)).send({
      pick_batch_id: batchId, lasyncro_order_id: o, quantity_confirmed: 1, scanned_value: barcode,
      client_event_id: crypto.randomUUID(), pack_session_id: opened.body.pack_session.id,
    });
    expect([200, 201]).toContain(scan.status);
  }
  await makeLabelReady(shopId, fx.A.userId, orders);
  return { fx, shopId, batchId, orders };
}
type P = Awaited<ReturnType<typeof packedOrders>>;

const generate = (token: string, orderId: string, extra: Record<string, unknown> = {}, query = '') =>
  request(app).post(`/api/v1/wms/orders/${orderId}/generate-label${query}`).set(bearer(token)).send(extra);
const bulk = (token: string, ids: string[]) =>
  request(app).post('/api/v1/wms/orders/bulk-generate-label').set(bearer(token)).send({ order_ids: ids });
const status = (token: string, orderId: string) => request(app).get(`/api/v1/wms/orders/${orderId}/label-purchase`).set(bearer(token));
const reconcile = (token: string, orderId: string) => request(app).post(`/api/v1/wms/orders/${orderId}/label-purchase/reconcile`).set(bearer(token)).send({});
const attempts = (p: P, o: string) => withTenant(p.shopId, (trx) =>
  trx('carrier_label_purchase_attempts').where({ shop_id: p.shopId, lasyncro_order_id: o }).orderBy('created_at').select('id', 'state', 'outcome_detail'));
const tracking = (p: P, o: string) => withTenant(p.shopId, (trx) =>
  trx('order_shipment_tracking').where({ shop_id: p.shopId, lasyncro_order_id: o }).select('tracking_number'));
const DISABLED = 'LABEL_PURCHASE_DISABLED';

describe('SF-PACK-B2-1 GUARD-027 label purchase switch', () => {
  it('G1 — unset = disabled: 422, no carrier request, no attempt, no label; Settings → Carriers and request hints cannot enable it', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    // The merchant (owner) saves/activates the carrier through the Settings → Carriers API.
    const saved = await request(app).put('/api/v1/wms/carrier-settings').set(bearer(p.fx.shop.ownerToken))
      .send({ carrier_code: 'shippo', api_token: 'shippo-fixture-g027-settings', purchase_enabled: true, [ENV]: 'true' });
    expect(saved.status).toBeLessThan(300);
    const r = await generate(p.fx.A.token, o, { pick_batch_id: p.batchId, force: true, [ENV]: 'true' }, `?${ENV}=true`);
    expect({ status: r.status, error: r.body.error }).toEqual({ status: 422, error: DISABLED });
    expect(r.body.message).toMatch(/turned off/);
    const owner = await generate(p.fx.shop.ownerToken, o);
    expect({ status: owner.status, error: owner.body.error }).toEqual({ status: 422, error: DISABLED });
    expect({ purchases: carrier.purchases, attempts: await attempts(p, o), tracking: await tracking(p, o) })
      .toEqual({ purchases: 0, attempts: [], tracking: [] });
    const s = await status(p.fx.A.token, o);
    expect(s.status).toBe(200);
    expect(s.body.label).toMatchObject({ status: 'blocked', code: DISABLED });
    expect(process.env[ENV]).toBeUndefined(); // nothing in the request path changed the deployment setting
  });

  it('G2 — bulk route: every order refused with LABEL_PURCHASE_DISABLED; no carrier request', async () => {
    const p = await packedOrders(2);
    const r = await bulk(p.fx.A.token, p.orders);
    expect(r.status).toBe(200);
    expect(r.body.results.map((x: any) => ({ success: x.success, code: x.code }))).toEqual([
      { success: false, code: DISABLED }, { success: false, code: DISABLED }]);
    expect(carrier.purchases).toBe(0);
  });

  it('G3 — invalid or non-"true" values fail closed', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    for (const v of ['TRUE', 'True', '1', 'yes', 'on', ' true', 'true ', 'false', '']) {
      setSwitch(v);
      const r = await generate(p.fx.A.token, o, { pick_batch_id: p.batchId });
      expect({ v, status: r.status, error: r.body.error }).toEqual({ v, status: 422, error: DISABLED });
    }
    expect({ purchases: carrier.purchases, attempts: (await attempts(p, o)).length }).toEqual({ purchases: 0, attempts: 0 });
  });

  it('G4 — "true" enables exactly one purchase; disabling afterwards still reuses the purchased label', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    carrier.purchase = async () => label('TRK-G4');
    setSwitch('true');
    const r1 = await generate(p.fx.A.token, o, { pick_batch_id: p.batchId });
    expect({ status: r1.status, tracking: r1.body.trackingNumber }).toEqual({ status: 200, tracking: 'TRK-G4' });
    setSwitch(undefined);
    const r2 = await generate(p.fx.A.token, o, { pick_batch_id: p.batchId });
    expect({ status: r2.status, tracking: r2.body.trackingNumber, already: r2.body.alreadyExists }).toEqual({ status: 200, tracking: 'TRK-G4', already: true });
    expect((await status(p.fx.A.token, o)).body.label).toMatchObject({ status: 'existing', tracking_number: 'TRK-G4' });
    expect({ purchases: carrier.purchases, states: (await attempts(p, o)).map((a) => a.state) }).toEqual({ purchases: 1, states: ['purchased'] });
  });

  it('G5 — disabled never blocks lookup-only reconciliation of an uncertain attempt (both routes)', async () => {
    const p = await packedOrders(2); const [a, b] = p.orders;
    setSwitch('true');
    carrier.purchase = async () => { throw new CarrierPurchaseError('timeout after send', 'uncertain', {}); };
    expect((await generate(p.fx.A.token, a, { pick_batch_id: p.batchId })).body.state).toBe('uncertain');
    expect((await generate(p.fx.A.token, b, { pick_batch_id: p.batchId })).body.state).toBe('uncertain');
    expect(carrier.purchases).toBe(2);
    setSwitch(undefined);
    carrier.reconcile = async () => ({ status: 'found', providerObjectId: 'tx_g5', result: label(`TRK-G5-${carrier.reconcileCalls}`) });
    const viaGenerate = await generate(p.fx.A.token, a, { pick_batch_id: p.batchId });
    const viaReconcile = await reconcile(p.fx.A.token, b);
    expect([viaGenerate.status, viaReconcile.status]).toEqual([200, 200]);
    expect({ purchases: carrier.purchases, reconcileCalls: carrier.reconcileCalls }).toEqual({ purchases: 2, reconcileCalls: 2 });
    expect((await attempts(p, a)).map((x) => x.state)).toEqual(['purchased']);
    expect((await attempts(p, b)).map((x) => x.state)).toEqual(['purchased']);
  });

  it('G6 — backstop: switch turned off after eligibility → no paid request; attempt failed_definitive; purchasing re-opens when enabled', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    setSwitch('true');
    const realPreflight = shippoCarrierService.preflight.bind(shippoCarrierService);
    const pre = jest.spyOn(shippoCarrierService, 'preflight').mockImplementation((input, creds) => {
      setSwitch('false'); // flips inside eligibility, after the eligibility switch check
      return realPreflight(input, creds);
    });
    const r = await generate(p.fx.A.token, o, { pick_batch_id: p.batchId });
    expect({ status: r.status, error: r.body.error, state: r.body.state }).toEqual({ status: 422, error: DISABLED, state: 'failed_definitive' });
    expect(carrier.purchases).toBe(0);
    const [att] = await attempts(p, o);
    expect(att.state).toBe('failed_definitive');
    expect(att.outcome_detail).toMatchObject({ stage: 'guard', code: DISABLED });
    pre.mockRestore();
    setSwitch('true');
    carrier.purchase = async () => label('TRK-G6');
    const again = await generate(p.fx.A.token, o, { pick_batch_id: p.batchId });
    expect({ status: again.status, tracking: again.body.trackingNumber, purchases: carrier.purchases }).toEqual({ status: 200, tracking: 'TRK-G6', purchases: 1 });
  });

  it('G8 (029) — GET /carrier-settings reports label_purchasing_enabled from the switch only; request input cannot override it', async () => {
    const p = await packedOrders(1);
    const read = (q = '') => request(app).get(`/api/v1/wms/carrier-settings${q}`).set(bearer(p.fx.A.token)).send({ label_purchasing_enabled: true });
    const off = await read(`?label_purchasing_enabled=true&${ENV}=true`);
    expect({ status: off.status, enabled: off.body.label_purchasing_enabled, carriers: Array.isArray(off.body.carriers) }).toEqual({ status: 200, enabled: false, carriers: true });
    for (const v of ['TRUE', '1', 'yes']) { setSwitch(v); expect((await read()).body.label_purchasing_enabled).toBe(false); }
    setSwitch('true');
    expect((await read()).body.label_purchasing_enabled).toBe(true);
    expect(carrier.purchases).toBe(0);
  });

  it('G7 — deprecated direct seam generateAndPersistLabel refuses before any provider call when disabled', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    await expect(withTenant(p.shopId, (trx) => generateAndPersistLabel(trx as any, {
      shopId: p.shopId, lasyncroOrderId: o, pickBatchId: p.batchId, orderNumber: 'G7', recipientName: 'R', recipientPhone: '+15555550100',
      address1: '1 Fixture St', address2: null, city: 'Testville', recipientState: null, postalCode: '90210', countryCode: 'US',
    } as any))).rejects.toBeInstanceOf(LabelPurchaseDisabledError);
    expect(carrier.purchases).toBe(0);
  });
});

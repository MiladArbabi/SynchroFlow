/**
 * SF-PACK-B2-1-LABEL-SAFETY-IMPLEMENT-003 — Option B acceptance (contract LABEL-SAFETY-CONTRACT-002, LB1–LB11).
 *
 * Real routes and middleware, sf_app under FORCE RLS, disposable DB only. The carrier is a deterministic fake:
 * `shippoCarrierService.generateLabel` / `.reconcileLabel` are replaced per test and every PAID purchase that
 * reaches the fake is counted in `carrier.purchases`. Nothing ever reaches Shippo or Sendcloud.
 *
 * RED on the pre-0236 source (purchase inside the DB transaction, no durable attempt): LB1, LB2, LB3, LB6, LB9.
 * New capability (absent before): LB10, LB11. Preservation: LB5.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { getOrRotateOpenUsagePeriod } from 'api-src/api/billing/usagePeriod.service';
import { encrypt } from 'api-src/security/encryption.service';
import { shippoCarrierService } from 'api-src/services/wms/carriers/shippo.carrier.service';
import { sendcloudV3CarrierService } from 'api-src/services/wms/carriers/sendcloudV3.carrier.service';
import { sendcloudCarrierService } from 'api-src/services/wms/carriers/sendcloud.carrier.service';
import { app, claim, complete, fixture } from './pick-assign-sf-01.fixture';
// S3 (SF-SHIP-S3-LABEL-INTELLIGENCE-001): purchases need a customer commitment, a merchant rule and a reliable parcel
// measurement; the purchase / reuse / reconciliation contract asserted here is unchanged.
import { makeLabelReady, setShippingRules } from './label-intelligence-s3.fixture';

const mockDispatchNotification = jest.fn().mockResolvedValue(undefined);
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: (...args: unknown[]) => mockDispatchNotification(...args),
}));
jest.setTimeout(300_000);
// SF-PACK-B2-1-CARRIER-PURCHASE-GUARD-027: this suite exercises paid-purchase behaviour, so it enables the
// deployment switch (default OFF) for this file only and restores the previous value afterwards.
const GUARD_027_SWITCH = process.env.CARRIER_LABEL_PURCHASE_ENABLED;
beforeAll(() => { process.env.CARRIER_LABEL_PURCHASE_ENABLED = 'true'; });
afterAll(() => {
  if (GUARD_027_SWITCH === undefined) delete process.env.CARRIER_LABEL_PURCHASE_ENABLED;
  else process.env.CARRIER_LABEL_PURCHASE_ENABLED = GUARD_027_SWITCH;
});
afterAll(async () => { await db.destroy(); });

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

// ── deterministic fake carrier ──────────────────────────────────────────────────
type Label = { carrierCode: string; trackingNumber: string | null; trackingUrl: string | null; labelUrl: string | null;
  labelPdf: null; shippingCostExclVat: number | null; shippingCostCurrency: string | null; carrierZone: string | null;
  providerCarrierAccountId: string | null };
const label = (tracking: string, carrierCode = 'shippo'): Label => ({
  carrierCode, trackingNumber: tracking, trackingUrl: `https://tracking.test/${tracking}`, labelUrl: `https://labels.test/${tracking}.pdf`,
  labelPdf: null, shippingCostExclVat: 5, shippingCostCurrency: 'USD', carrierZone: null, providerCarrierAccountId: null,
});
const carrier = {
  purchases: 0,
  references: [] as Array<string | undefined>,
  purchase: (async () => label('UNSET')) as (n: number, input: any) => Promise<Label>,
  reconcile: (async () => ({ status: 'not_found', detail: {} })) as (input: any) => Promise<any>,
  reconcileCalls: 0,
};
const originalReconcile = (shippoCarrierService as any).reconcileLabel;
let generateSpy: jest.SpyInstance;
beforeEach(() => {
  carrier.purchases = 0; carrier.references = []; carrier.reconcileCalls = 0;
  generateSpy = jest.spyOn(shippoCarrierService, 'generateLabel').mockImplementation(async (input: any) => {
    if (input?.onBeforePurchase) await input.onBeforePurchase({ providerRateId: `rate_${crypto.randomUUID()}` });
    carrier.purchases += 1;                       // the paid request reached the carrier
    carrier.references.push(input?.purchaseReference);
    return carrier.purchase(carrier.purchases, input) as any;
  });
  (shippoCarrierService as any).reconcileLabel = jest.fn(async (input: any) => { carrier.reconcileCalls += 1; return carrier.reconcile(input); });
});
afterEach(() => {
  generateSpy.mockRestore(); (shippoCarrierService as any).reconcileLabel = originalReconcile;
  delete (shippoCarrierService as any).verifyResolutionEvidence; // own-property fakes only (CORRECTION-005)
});

// ── fixtures ────────────────────────────────────────────────────────────────────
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
      sku: null, title: 'LB line', quantity: 1, unit_price: '10.00', line_total: '10.00', created_at: now, updated_at: now,
    });
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').insert({
      lasyncro_fulfillment_id: crypto.randomUUID(), lasyncro_order_id: orderId, status: 'pending', status_updated_at: now,
    });
  });
  return orderId;
}

/** `count` packed, addressed orders in one shop with an active (fake) Shippo carrier. */
async function packedOrders(count: number) {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  await withTenant(shopId, async (trx) => {
    const sub = { tier: 'core', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: 'cus_lb_fixture' };
    const existing = await trx('shop_subscriptions').where({ shop_id: shopId }).first('id');
    if (existing) await trx('shop_subscriptions').where({ shop_id: shopId }).update(sub);
    else await trx('shop_subscriptions').insert({ shop_id: shopId, ...sub });
    const period = await getOrRotateOpenUsagePeriod(trx, shopId);
    await trx('shop_usage_metrics').where({ id: period.id, shop_id: shopId }).update({ shipped_orders: 10 });
    await trx('shop_carrier_settings').insert({
      shop_id: shopId, carrier_code: 'shippo', api_token: JSON.stringify(encrypt('shippo-fixture-lb')), is_active: true,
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
    const st = await withTenant(shopId, (trx) => trx('order_warehouse_status').where({ lasyncro_order_id: o }).first('status'));
    expect(st.status).toBe('packed');
  }
  await makeLabelReady(shopId, fx.A.userId, orders);
  return { fx, shopId, batchId, orders };
}
type P = Awaited<ReturnType<typeof packedOrders>>;

const generate = (token: string, orderId: string, batchId?: string) =>
  request(app).post(`/api/v1/wms/orders/${orderId}/generate-label`).set(bearer(token)).send(batchId ? { pick_batch_id: batchId } : {});
const bulk = (token: string, ids: string[]) =>
  request(app).post('/api/v1/wms/orders/bulk-generate-label').set(bearer(token)).send({ order_ids: ids });
const trackingRows = (p: P, o: string) => withTenant(p.shopId, (trx) =>
  trx('order_shipment_tracking').where({ shop_id: p.shopId, lasyncro_order_id: o }).orderBy('created_at').select('id', 'tracking_number', 'carrier_code'));
const attemptRows = (p: P, o: string) => withTenant(p.shopId, (trx) =>
  trx('carrier_label_purchase_attempts').where({ shop_id: p.shopId, lasyncro_order_id: o }).orderBy('created_at')
    .select('id', 'state', 'provider_api', 'provider_rate_id', 'shipment_tracking_id', 'resolved_by', 'resolution_reason'));
const view = (r: request.Response) => ({ status: r.status, error: r.body?.error, state: r.body?.state, tracking: r.body?.trackingNumber });

describe('SF-PACK-B2-1 label purchase safety (Option B)', () => {
  it('LB1 — provider purchased, then the call timed out: retry reconciles by lookup; exactly one purchase', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    carrier.purchase = async (n) => { if (n === 1) throw new Error('fetch timed out after purchase'); return label('TRK-LB1-SECOND'); };
    carrier.reconcile = async () => ({ status: 'found', providerObjectId: 'tx_lb1', result: label('TRK-LB1') });
    const r1 = await generate(p.fx.A.token, o, p.batchId);
    const r2 = await generate(p.fx.A.token, o, p.batchId);
    expect({ purchases: carrier.purchases, r2: view(r2), tracking: (await trackingRows(p, o)).map((t) => t.tracking_number) })
      .toEqual({ purchases: 1, r2: { status: 200, error: undefined, state: undefined, tracking: 'TRK-LB1' }, tracking: ['TRK-LB1'] });
    expect(view(r1)).toMatchObject({ status: 409, error: 'LABEL_RECONCILIATION_REQUIRED', state: 'uncertain' });
    expect((await attemptRows(p, o)).map((a) => a.state)).toEqual(['purchased']);
    expect(carrier.references[0]).toBe((await attemptRows(p, o))[0].id); // attempt id is the provider reference
  });

  it('LB2 — provider purchased, persistence failed: retry reconciles; one purchase, one tracking row', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    // carrier_code is varchar(32): a 40-char code makes the tracking INSERT fail AFTER the purchase.
    carrier.purchase = async (n) => (n === 1 ? label('TRK-LB2-BAD', 'x'.repeat(40)) : label('TRK-LB2-SECOND'));
    carrier.reconcile = async () => ({ status: 'found', providerObjectId: 'tx_lb2', result: label('TRK-LB2') });
    const r1 = await generate(p.fx.A.token, o, p.batchId);
    const r2 = await generate(p.fx.A.token, o, p.batchId);
    expect({ purchases: carrier.purchases, r2: view(r2), tracking: (await trackingRows(p, o)).map((t) => t.tracking_number) })
      .toEqual({ purchases: 1, r2: { status: 200, error: undefined, state: undefined, tracking: 'TRK-LB2' }, tracking: ['TRK-LB2'] });
    expect(view(r1)).toMatchObject({ status: 409, error: 'LABEL_RECONCILIATION_REQUIRED', state: 'uncertain' });
  });

  it('LB3 — crash after the intent was committed (attempt left calling): next request reconciles, never purchases', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    await withTenant(p.shopId, async (trx) => {
      const [a] = await trx('carrier_label_purchase_attempts').insert({
        shop_id: p.shopId, lasyncro_order_id: o, carrier_code: 'shippo', provider_api: 'shippo', state: 'intent', created_by: p.fx.A.userId,
      }).returning('id');
      await trx('carrier_label_purchase_attempts').where({ id: a.id }).update({
        state: 'calling', provider_rate_id: 'rate_lb3', calling_started_at: trx.raw(`now() - interval '10 minutes'`),
      });
    });
    carrier.purchase = async () => label('TRK-LB3-REPURCHASE');
    carrier.reconcile = async (input) => (input.providerRateId === 'rate_lb3'
      ? { status: 'found', providerObjectId: 'tx_lb3', result: label('TRK-LB3') } : { status: 'not_found', detail: {} });
    const r = await generate(p.fx.A.token, o, p.batchId);
    expect({ purchases: carrier.purchases, r: view(r), tracking: (await trackingRows(p, o)).map((t) => t.tracking_number) })
      .toEqual({ purchases: 0, r: { status: 200, error: undefined, state: undefined, tracking: 'TRK-LB3' }, tracking: ['TRK-LB3'] });
  });

  it('LB5 — two overlapping requests (real overlap): one attempt, one purchase, one label', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    carrier.purchase = async () => { await new Promise((r) => setTimeout(r, 1500)); return label('TRK-LB5'); };
    const [a, b] = await Promise.all([generate(p.fx.A.token, o, p.batchId), generate(p.fx.B.token, o, p.batchId)]);
    const rows = await trackingRows(p, o);
    expect({ purchases: carrier.purchases, statuses: [a.status, b.status].sort(), labels: rows.length,
      tracking: [a.body.trackingNumber, b.body.trackingNumber] })
      .toEqual({ purchases: 1, statuses: [200, 200], labels: 1, tracking: ['TRK-LB5', 'TRK-LB5'] });
  });

  it('LB6 — lookup finds nothing: manual_required; further requests are refused and never purchase', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    carrier.purchase = async () => { throw new Error('socket hang up after purchase'); };
    carrier.reconcile = async () => ({ status: 'not_found', detail: { transactionsForRate: 0 } });
    const r1 = await generate(p.fx.A.token, o, p.batchId);
    const r2 = await generate(p.fx.A.token, o, p.batchId);
    const r3 = await generate(p.fx.B.token, o, p.batchId);
    expect({ purchases: carrier.purchases, labels: (await trackingRows(p, o)).length,
      responses: [view(r1), view(r2), view(r3)].map((v) => ({ status: v.status, error: v.error, state: v.state })) })
      .toEqual({ purchases: 1, labels: 0, responses: [
        { status: 409, error: 'LABEL_RECONCILIATION_REQUIRED', state: 'uncertain' },
        { status: 409, error: 'LABEL_RECONCILIATION_REQUIRED', state: 'manual_required' },
        { status: 409, error: 'LABEL_RECONCILIATION_REQUIRED', state: 'manual_required' },
      ] });
    expect((await attemptRows(p, o)).map((a) => a.state)).toEqual(['manual_required']);
  });

  it('LB9 — bulk endpoint parity: the same uncertain → reconcile / manual contract per order', async () => {
    const p = await packedOrders(2); const [found, missing] = p.orders;
    carrier.purchase = async () => { throw new Error('timeout after purchase'); };
    carrier.reconcile = async (input) => {
      const rows = await withTenant(p.shopId, (trx) => trx('carrier_label_purchase_attempts').where({ id: input.purchaseReference }).first('lasyncro_order_id'));
      return rows?.lasyncro_order_id === found
        ? { status: 'found', providerObjectId: 'tx_lb9', result: label('TRK-LB9') } : { status: 'not_found', detail: {} };
    };
    const b1 = await bulk(p.fx.A.token, [found, missing]);
    const b2 = await bulk(p.fx.A.token, [found, missing]);
    const b3 = await bulk(p.fx.A.token, [found, missing]);
    const pick = (r: request.Response) => r.body.results.map((x: any) => ({ success: x.success, code: x.code ?? null, state: x.state ?? null, tracking: x.trackingNumber ?? null }));
    expect({ purchases: carrier.purchases, b1: pick(b1), b2: pick(b2), b3: pick(b3),
      labels: [(await trackingRows(p, found)).length, (await trackingRows(p, missing)).length] }).toEqual({
      purchases: 2,
      b1: [{ success: false, code: 'LABEL_RECONCILIATION_REQUIRED', state: 'uncertain', tracking: null },
           { success: false, code: 'LABEL_RECONCILIATION_REQUIRED', state: 'uncertain', tracking: null }],
      b2: [{ success: true, code: null, state: null, tracking: 'TRK-LB9' },
           { success: false, code: 'LABEL_RECONCILIATION_REQUIRED', state: 'manual_required', tracking: null }],
      b3: [{ success: true, code: null, state: null, tracking: 'TRK-LB9' },
           { success: false, code: 'LABEL_RECONCILIATION_REQUIRED', state: 'manual_required', tracking: null }],
      labels: [1, 0],
    });
  });

  it('LB10 — manual resolution: operator refused; owner resolves with an audit row; voided labels are never reused', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    carrier.purchase = async () => { throw new Error('timeout after purchase'); };
    carrier.reconcile = async () => ({ status: 'not_found', detail: {} });
    await generate(p.fx.A.token, o, p.batchId); await generate(p.fx.A.token, o, p.batchId);
    const [attempt] = await attemptRows(p, o);
    expect(attempt.state).toBe('manual_required');
    const resolve = (token: string, body: Record<string, unknown>, id = attempt.id) =>
      request(app).post(`/api/v1/wms/orders/${o}/label-purchase/${id}/resolve`).set(bearer(token)).send(body);
    const byOperator = await resolve(p.fx.A.token, { outcome: 'purchased', reason: 'found it', tracking_number: 'TRK-OP' });
    const noReason = await resolve(p.fx.shop.ownerToken, { outcome: 'purchased', tracking_number: 'TRK-X' });
    const byOwner = await resolve(p.fx.shop.ownerToken, { outcome: 'purchased', reason: 'Label found in the Shippo dashboard', tracking_number: 'TRK-LB10' });
    const again = await resolve(p.fx.shop.ownerToken, { outcome: 'failed_definitive', reason: 'second decision' });
    const reuse = await generate(p.fx.A.token, o, p.batchId);
    const audit = await withTenant(p.shopId, (trx) => trx('operator_audit_log')
      .where({ shop_id: p.shopId, action_type: 'label_purchase_resolution', entity_id: attempt.id }).select('operator_id', 'metadata'));
    expect({
      byOperator: byOperator.status, noReason: noReason.status, byOwner: [byOwner.status, byOwner.body.state], again: [again.status, again.body.error],
      reuse: [reuse.status, reuse.body.trackingNumber, reuse.body.alreadyExists], purchases: carrier.purchases,
      audit: audit.map((a: any) => ({ operator: a.operator_id, from: a.metadata.from_state, to: a.metadata.to_state, reason: a.metadata.reason })),
    }).toEqual({
      byOperator: 403, noReason: 400, byOwner: [200, 'purchased'], again: [409, 'LABEL_ATTEMPT_NOT_RESOLVABLE'],
      reuse: [200, 'TRK-LB10', true], purchases: 1,
      audit: [{ operator: p.fx.shop.ownerId, from: 'manual_required', to: 'purchased', reason: 'Label found in the Shippo dashboard' }],
    });
    // CORRECTION-005 (D3): voiding (which re-opens purchasing) needs carrier evidence that the adapter itself confirms.
    // A free-text reason or an arbitrary reference never authorizes a new purchase.
    let verifyAnswer: any = { status: 'not_confirmed', detail: { refundStatus: 'QUEUED' } };
    const verifySpy = jest.fn(async () => verifyAnswer);
    (shippoCarrierService as any).verifyResolutionEvidence = verifySpy;
    const voidNoEvidence = await resolve(p.fx.shop.ownerToken, { outcome: 'voided', reason: 'Refund confirmed by Shippo' });
    const voidUnconfirmed = await resolve(p.fx.shop.ownerToken, { outcome: 'voided', reason: 'Refund requested',
      evidence: { type: 'provider_refund', reference: 'rf_lb10' } });
    const blocked = await generate(p.fx.A.token, o, p.batchId);
    verifyAnswer = { status: 'confirmed', detail: { refundStatus: 'SUCCESS', transaction: 'tx_lb10' } };
    const voided = await resolve(p.fx.shop.ownerToken, { outcome: 'voided', reason: 'Refund confirmed by Shippo',
      evidence: { type: 'provider_refund', reference: 'rf_lb10' } });
    carrier.purchase = async () => label('TRK-LB10-NEW');
    const fresh = await generate(p.fx.A.token, o, p.batchId);
    const voidAudit = await withTenant(p.shopId, (trx) => trx('operator_audit_log')
      .where({ shop_id: p.shopId, action_type: 'label_purchase_resolution', entity_id: attempt.id }).select('metadata'));
    expect({
      voidNoEvidence: [voidNoEvidence.status, voidNoEvidence.body.error],
      voidUnconfirmed: [voidUnconfirmed.status, voidUnconfirmed.body.error],
      blocked: [blocked.status, blocked.body.trackingNumber, blocked.body.alreadyExists],
      voided: voided.status, fresh: [fresh.status, fresh.body.trackingNumber, fresh.body.alreadyExists], purchases: carrier.purchases,
      states: (await attemptRows(p, o)).map((a) => a.state),
      voidEvidence: voidAudit.find((r: any) => r.metadata?.to_state === 'voided')?.metadata?.evidence,
    }).toEqual({
      voidNoEvidence: [400, 'RESOLUTION_EVIDENCE_REQUIRED'], voidUnconfirmed: [409, 'LABEL_RESOLUTION_UNVERIFIED'],
      blocked: [200, 'TRK-LB10', true],
      voided: 200, fresh: [200, 'TRK-LB10-NEW', false], purchases: 2, states: ['voided', 'purchased'],
      voidEvidence: { type: 'provider_refund', reference: 'rf_lb10', verified: { status: 'confirmed', detail: { refundStatus: 'SUCCESS', transaction: 'tx_lb10' } } },
    });
    delete (shippoCarrierService as any).verifyResolutionEvidence;
  });

  it('LB11 — tenant isolation and state integrity of purchase attempts', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    carrier.purchase = async () => { throw new Error('timeout after purchase'); };
    carrier.reconcile = async () => ({ status: 'not_found', detail: {} });
    await generate(p.fx.A.token, o, p.batchId); await generate(p.fx.A.token, o, p.batchId);
    const [attempt] = await attemptRows(p, o);
    const other = await fixture();
    const crossResolve = await request(app).post(`/api/v1/wms/orders/${o}/label-purchase/${attempt.id}/resolve`)
      .set(bearer(other.shop.ownerToken)).send({ outcome: 'failed_definitive', reason: 'cross-tenant attempt' });
    const crossStatus = await request(app).get(`/api/v1/wms/orders/${o}/label-purchase`).set(bearer(other.shop.ownerToken));
    const ownStatus = await request(app).get(`/api/v1/wms/orders/${o}/label-purchase`).set(bearer(p.fx.A.token));
    const crossRows = await withTenant(other.shop.shopId, (trx) => trx('carrier_label_purchase_attempts').where({ id: attempt.id }).select('id'));
    const tryDb = async (fn: (trx: any) => Promise<unknown>) => {
      try { await withTenant(p.shopId, fn); return 'ok'; } catch (e: any) { return String(e.message).slice(0, 80); }
    };
    const del = await tryDb((trx) => trx('carrier_label_purchase_attempts').where({ id: attempt.id }).del());
    const identity = await tryDb((trx) => trx('carrier_label_purchase_attempts').where({ id: attempt.id }).update({ lasyncro_order_id: crypto.randomUUID() }));
    const skipResolution = await tryDb((trx) => trx('carrier_label_purchase_attempts').where({ id: attempt.id }).update({ state: 'failed_definitive' }));
    const second = await tryDb((trx) => trx('carrier_label_purchase_attempts').insert({
      shop_id: p.shopId, lasyncro_order_id: o, carrier_code: 'shippo', provider_api: 'shippo', state: 'intent', created_by: p.fx.A.userId,
    }));
    expect({
      crossResolve: crossResolve.status, crossStatus: [crossStatus.status, crossStatus.body.attempts], crossRows: crossRows.length,
      ownStatus: [ownStatus.status, ownStatus.body.attempts.map((a: any) => a.state)],
      del: del !== 'ok', identity: identity !== 'ok', skipResolution: skipResolution !== 'ok', second: second !== 'ok',
      state: (await attemptRows(p, o)).map((a) => a.state),
    }).toEqual({
      crossResolve: 404, crossStatus: [200, []], crossRows: 0, ownStatus: [200, ['manual_required']],
      del: true, identity: true, skipResolution: true, second: true, state: ['manual_required'],
    });
  });
});

// ── SF-PACK-B2-1-LABEL-SAFETY-CORRECTION-005 (REVIEW-004 D3–D7) ────────────────────────────────────────────
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** An order whose single attempt is left in `state` by the normal flow (timeout after purchase, then not-found lookup). */
async function attemptIn(state: 'uncertain' | 'manual_required') {
  const p = await packedOrders(1); const [o] = p.orders;
  carrier.purchase = async () => { throw new Error('timeout after purchase'); };
  carrier.reconcile = async () => ({ status: 'not_found', detail: {} });
  await generate(p.fx.A.token, o, p.batchId);
  if (state === 'manual_required') await generate(p.fx.A.token, o, p.batchId);
  const [attempt] = await attemptRows(p, o);
  expect(attempt.state).toBe(state);
  return { p, o, attempt };
}
const resolveAs = (token: string, o: string, attemptId: string, body: Record<string, unknown>) =>
  request(app).post(`/api/v1/wms/orders/${o}/label-purchase/${attemptId}/resolve`).set(bearer(token)).send(body);

describe('SF-PACK-B2-1 label purchase safety — CORRECTION-005', () => {
  it('LB13 (D3) — failed_definitive needs adapter-confirmed carrier evidence; reason-only or unverifiable evidence stays blocked', async () => {
    const { p, o, attempt } = await attemptIn('manual_required');
    const owner = p.fx.shop.ownerToken;
    const reasonOnly = await resolveAs(owner, o, attempt.id, { outcome: 'failed_definitive', reason: 'Nothing in the Shippo dashboard' });
    const badType = await resolveAs(owner, o, attempt.id, { outcome: 'failed_definitive', reason: 'checked', evidence: { type: 'screenshot', reference: 'x' } });
    // Real Shippo adapter: "no label" is not an authoritatively verifiable fact (contract §3 / U3) → unsupported, no request made.
    const unverifiable = await resolveAs(owner, o, attempt.id, { outcome: 'failed_definitive', reason: 'checked',
      evidence: { type: 'provider_no_label', reference: 'rate_or_dashboard_ref' } });
    const byAdmin403 = await resolveAs(p.fx.A.token, o, attempt.id, { outcome: 'failed_definitive', reason: 'checked',
      evidence: { type: 'provider_no_label', reference: 'x' } });
    carrier.purchase = async () => label('TRK-LB13-REPURCHASE');
    const after = await generate(p.fx.A.token, o, p.batchId);
    expect({
      reasonOnly: [reasonOnly.status, reasonOnly.body.error], badType: [badType.status, badType.body.error],
      unverifiable: [unverifiable.status, unverifiable.body.error, unverifiable.body.verification?.status],
      operator: byAdmin403.status, after: [after.status, after.body.error, after.body.state],
      purchases: carrier.purchases, states: (await attemptRows(p, o)).map((a) => a.state),
    }).toEqual({
      reasonOnly: [400, 'RESOLUTION_EVIDENCE_REQUIRED'], badType: [400, 'RESOLUTION_EVIDENCE_REQUIRED'],
      unverifiable: [409, 'LABEL_RESOLUTION_UNVERIFIED', 'unsupported'],
      operator: 403, after: [409, 'LABEL_RECONCILIATION_REQUIRED', 'manual_required'],
      purchases: 1, states: ['manual_required'],
    });
    // An adapter-confirmed failure does re-open purchasing, with the evidence recorded on the row and in the audit log.
    (shippoCarrierService as any).verifyResolutionEvidence = jest.fn(async () => ({ status: 'confirmed', detail: { providerStatus: 'ERROR' } }));
    const confirmed = await resolveAs(owner, o, attempt.id, { outcome: 'failed_definitive', reason: 'Carrier confirmed no label',
      evidence: { type: 'provider_no_label', reference: 'tx_lb13' } });
    carrier.purchase = async () => label('TRK-LB13-NEW');
    const fresh = await generate(p.fx.A.token, o, p.batchId);
    const row = await withTenant(p.shopId, (trx) => trx('carrier_label_purchase_attempts').where({ id: attempt.id }).first('resolution_evidence'));
    expect({ confirmed: confirmed.status, fresh: [fresh.status, fresh.body.trackingNumber], purchases: carrier.purchases,
      evidence: row.resolution_evidence })
      .toEqual({ confirmed: 200, fresh: [200, 'TRK-LB13-NEW'], purchases: 2,
        evidence: { type: 'provider_no_label', reference: 'tx_lb13', verified: { status: 'confirmed', detail: { providerStatus: 'ERROR' } } } });
  });

  it('LB14 (D3/D9) — database: a human failure/void needs evidence; recorded resolutions are immutable; RLS holds', async () => {
    const { p, o, attempt } = await attemptIn('manual_required');
    const tryDb = async (shopId: number, fn: (trx: any) => Promise<unknown>) => {
      try { const r = await withTenant(shopId, fn); return typeof r === 'number' ? `rows:${r}` : 'ok'; } catch (e: any) { return 'rejected'; }
    };
    const noEvidence = await tryDb(p.shopId, (trx) => trx('carrier_label_purchase_attempts').where({ id: attempt.id })
      .update({ state: 'failed_definitive', resolved_by: p.fx.shop.ownerId, resolution_reason: 'no evidence', resolved_at: trx.fn.now() }));
    // Record a valid human resolution (found label), then try to rewrite it.
    const owner = p.fx.shop.ownerToken;
    const ok = await resolveAs(owner, o, attempt.id, { outcome: 'purchased', reason: 'Label found at carrier', tracking_number: 'TRK-LB14' });
    const rewriteReason = await tryDb(p.shopId, (trx) => trx('carrier_label_purchase_attempts').where({ id: attempt.id }).update({ resolution_reason: 'rewritten' }));
    const rewriteBy = await tryDb(p.shopId, (trx) => trx('carrier_label_purchase_attempts').where({ id: attempt.id }).update({ resolved_by: p.fx.A.userId }));
    const rewriteRate = await tryDb(p.shopId, (trx) => trx('carrier_label_purchase_attempts').where({ id: attempt.id }).update({ provider_rate_id: 'rate_other' }));
    const other = await fixture();
    const crossUpdate = await tryDb(other.shop.shopId, (trx) => trx('carrier_label_purchase_attempts').where({ id: attempt.id }).update({ outcome_detail: '{}' }));
    const row = await withTenant(p.shopId, (trx) => trx('carrier_label_purchase_attempts').where({ id: attempt.id }).first());
    expect({ noEvidence, ok: ok.status, rewriteReason, rewriteBy, rewriteRate, crossUpdate,
      row: [row.state, row.resolution_reason, row.resolved_by] })
      .toEqual({ noEvidence: 'rejected', ok: 200, rewriteReason: 'rejected', rewriteBy: 'rejected', rewriteRate: 'rejected', crossUpdate: 'rows:0',
        row: ['purchased', 'Label found at carrier', p.fx.shop.ownerId] });
  });

  it('LB15 (D4) — a late negative lookup never overwrites a confirmed purchase', async () => {
    const { p, o } = await attemptIn('uncertain');
    let call = 0;
    carrier.reconcile = async () => {
      call += 1;
      if (call === 1) { await sleep(1500); return { status: 'not_found', detail: { late: true } }; }
      return { status: 'found', providerObjectId: 'tx_lb15', result: label('TRK-LB15') };
    };
    const slowNegative = generate(p.fx.A.token, o, p.batchId).then((r) => r); // supertest is lazy: start now
    await sleep(300);
    const positive = await generate(p.fx.B.token, o, p.batchId);
    const negative = await slowNegative;
    expect({ positive: view(positive), negative: view(negative), purchases: carrier.purchases,
      states: (await attemptRows(p, o)).map((a) => a.state), tracking: (await trackingRows(p, o)).map((t) => t.tracking_number) })
      .toEqual({ positive: { status: 200, error: undefined, state: undefined, tracking: 'TRK-LB15' },
        negative: { status: 200, error: undefined, state: undefined, tracking: 'TRK-LB15' },
        purchases: 1, states: ['purchased'], tracking: ['TRK-LB15'] });
  });

  it('LB16 (D4) — a label positively identified after a negative lookup is recorded without buying again', async () => {
    const { p, o } = await attemptIn('uncertain');
    let call = 0;
    carrier.reconcile = async () => {
      call += 1;
      if (call === 1) { await sleep(1500); return { status: 'found', providerObjectId: 'tx_lb16', result: label('TRK-LB16') }; }
      return { status: 'not_found', detail: {} };
    };
    const slowPositive = generate(p.fx.A.token, o, p.batchId).then((r) => r); // supertest is lazy: start now
    await sleep(300);
    const negative = await generate(p.fx.B.token, o, p.batchId);
    const positive = await slowPositive;
    const after = await generate(p.fx.A.token, o, p.batchId);
    expect({ negative: [negative.status, negative.body.state], positive: view(positive), after: view(after), purchases: carrier.purchases,
      states: (await attemptRows(p, o)).map((a) => a.state), tracking: (await trackingRows(p, o)).map((t) => t.tracking_number) })
      .toEqual({ negative: [409, 'manual_required'], positive: { status: 200, error: undefined, state: undefined, tracking: 'TRK-LB16' },
        after: { status: 200, error: undefined, state: undefined, tracking: 'TRK-LB16' },
        purchases: 1, states: ['purchased'], tracking: ['TRK-LB16'] });
  });

  it('LB17 (D4) — a purchase that returns after another request already reconciled it is not recorded twice', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    const prev = process.env.LABEL_PURCHASE_CALL_DEADLINE_MS;
    process.env.LABEL_PURCHASE_CALL_DEADLINE_MS = '500';
    try {
      carrier.purchase = async () => { await sleep(2500); return label('TRK-LB17'); };
      carrier.reconcile = async () => ({ status: 'found', providerObjectId: 'tx_lb17', result: label('TRK-LB17') });
      const slowPurchase = generate(p.fx.A.token, o, p.batchId).then((r) => r); // supertest is lazy: start now
      await sleep(1200);
      const reconciled = await generate(p.fx.B.token, o, p.batchId);
      const purchased = await slowPurchase;
      expect({ reconciled: view(reconciled), purchased: view(purchased), purchases: carrier.purchases,
        states: (await attemptRows(p, o)).map((a) => a.state), tracking: (await trackingRows(p, o)).map((t) => t.tracking_number) })
        .toEqual({ reconciled: { status: 200, error: undefined, state: undefined, tracking: 'TRK-LB17' },
          purchased: { status: 200, error: undefined, state: undefined, tracking: 'TRK-LB17' },
          purchases: 1, states: ['purchased'], tracking: ['TRK-LB17'] });
    } finally {
      if (prev === undefined) delete process.env.LABEL_PURCHASE_CALL_DEADLINE_MS; else process.env.LABEL_PURCHASE_CALL_DEADLINE_MS = prev;
    }
  });

  it('LB18 (D5) — bulk never waits for an in-flight order: immediate per-order 409 in-progress; others proceed', async () => {
    const p = await packedOrders(2); const [inFlight, free] = p.orders;
    await withTenant(p.shopId, async (trx) => {
      const [a] = await trx('carrier_label_purchase_attempts').insert({
        shop_id: p.shopId, lasyncro_order_id: inFlight, carrier_code: 'shippo', provider_api: 'shippo', state: 'intent', created_by: p.fx.A.userId,
      }).returning('id');
      await trx('carrier_label_purchase_attempts').where({ id: a.id }).update({ state: 'calling', calling_started_at: trx.fn.now() });
    });
    carrier.purchase = async () => label('TRK-LB18');
    const t0 = Date.now();
    const b = await bulk(p.fx.A.token, [inFlight, free]);
    const elapsed = Date.now() - t0;
    expect({ fast: elapsed < 5000, results: b.body.results.map((x: any) => ({ success: x.success, code: x.code ?? null, state: x.state ?? null })),
      purchases: carrier.purchases })
      .toEqual({ fast: true, results: [{ success: false, code: 'LABEL_PURCHASE_IN_PROGRESS', state: 'calling' }, { success: true, code: null, state: null }],
        purchases: 1 });
  });

  it('LB19 (D7) — missing sender, recipient phone or carrier: 422 before any attempt; single and bulk identical', async () => {
    const p = await packedOrders(3); const [noSender, noPhone, noCarrier] = p.orders;
    carrier.purchase = async () => label('TRK-LB19-MUST-NOT');
    await withTenant(p.shopId, (trx) => trx('shop_sender_addresses').where({ shop_id: p.shopId }).del());
    const s1 = await generate(p.fx.A.token, noSender, p.batchId);
    const b1 = await bulk(p.fx.A.token, [noSender]);
    await withTenant(p.shopId, (trx) => trx('shop_sender_addresses').insert({
      shop_id: p.shopId, name: 'Sender Co', street1: '1 Sender Way', city: 'Senderton', state: 'NY',
      postal_code: '10001', country_code: 'US', phone: '+15555550101', is_default: true,
    }));
    await withTenant(p.shopId, (trx) => trx('orders').where({ lasyncro_order_id: noPhone }).update({ shipping_phone: null }));
    const s2 = await generate(p.fx.A.token, noPhone, p.batchId);
    const b2 = await bulk(p.fx.A.token, [noPhone]);
    await withTenant(p.shopId, (trx) => trx('shop_carrier_settings').where({ shop_id: p.shopId }).update({ is_active: false }));
    const s3 = await generate(p.fx.A.token, noCarrier, p.batchId);
    const b3 = await bulk(p.fx.A.token, [noCarrier]);
    const attempts = (await Promise.all(p.orders.map((o) => attemptRows(p, o)))).flat().length;
    const one = (r: request.Response) => [r.status, r.body.error];
    const bulkOne = (r: request.Response) => [r.body.results[0].success, r.body.results[0].code];
    expect({ single: [one(s1), one(s2), one(s3)], bulk: [bulkOne(b1), bulkOne(b2), bulkOne(b3)], attempts, purchases: carrier.purchases,
      senderMessage: /sender address/i.test(s1.body.message ?? '') })
      .toEqual({
        single: [[422, 'LABEL_SENDER_ADDRESS_MISSING'], [422, 'LABEL_RECIPIENT_PHONE_MISSING'], [422, 'LABEL_CARRIER_NOT_CONFIGURED']],
        bulk: [[false, 'LABEL_SENDER_ADDRESS_MISSING'], [false, 'LABEL_RECIPIENT_PHONE_MISSING'], [false, 'LABEL_CARRIER_NOT_CONFIGURED']],
        attempts: 0, purchases: 0, senderMessage: true,
      });
  });

  it('LB20 (D6) — Sendcloud without a default sender: 422 before any attempt; never a silent v2 fallback', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    await withTenant(p.shopId, async (trx) => {
      await trx('shop_carrier_settings').where({ shop_id: p.shopId }).update({ is_active: false });
      await trx('shop_carrier_settings').insert({ shop_id: p.shopId, carrier_code: 'sendcloud', is_active: true,
        public_key: JSON.stringify(encrypt('sc-pub-fixture')), private_key: JSON.stringify(encrypt('sc-priv-fixture')) });
      await trx('shop_sender_addresses').where({ shop_id: p.shopId }).del();
    });
    await setShippingRules(p.shopId, 'sendcloud'); // S3: the merchant rule now names the active carrier
    const v3 = jest.spyOn(sendcloudV3CarrierService, 'generateLabel').mockImplementation(async (input: any) => {
      carrier.purchases += 1; carrier.references.push(input?.purchaseReference); return label('TRK-LB20', 'sendcloud') as any;
    });
    const v2 = jest.spyOn(sendcloudCarrierService, 'generateLabel').mockImplementation(async () => { throw new Error('v2 must never purchase'); });
    try {
      const blocked = await generate(p.fx.A.token, o, p.batchId);
      const attemptsBlocked = (await attemptRows(p, o)).length;
      await withTenant(p.shopId, (trx) => trx('shop_sender_addresses').insert({
        shop_id: p.shopId, name: 'Sender BV', street1: '1 Afzender', city: 'Amsterdam', postal_code: '1000AA', country_code: 'NL',
        phone: '+31600000001', is_default: true,
      }));
      const ok = await generate(p.fx.A.token, o, p.batchId);
      expect({ blocked: [blocked.status, blocked.body.error], attemptsBlocked, ok: [ok.status, ok.body.trackingNumber],
        v3: v3.mock.calls.length, v2: v2.mock.calls.length, api: (await attemptRows(p, o)).map((a) => a.provider_api) })
        .toEqual({ blocked: [422, 'LABEL_SENDER_ADDRESS_MISSING'], attemptsBlocked: 0, ok: [200, 'TRK-LB20'], v3: 1, v2: 0, api: ['sendcloud_v3'] });
    } finally { v3.mockRestore(); v2.mockRestore(); }
  });
});

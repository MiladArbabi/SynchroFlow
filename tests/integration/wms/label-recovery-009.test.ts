/**
 * SF-PACK-B2-1-SAFE-CUTOVER-009 — Packed Orders label recovery, shared eligibility, purchase-free reconciliation and
 * the 0237 legacy quarantine (runtime side). Workshop R1–R8 adjusted to the O2 controlled-cutover policy.
 *
 * Real routes, sf_app under FORCE RLS, disposable DB only; the carrier is the deterministic fake used by
 * label-purchase-safety-b (every PAID purchase that reaches it is counted). Legacy quarantine rows are seeded with
 * the disposable database's migration superuser (MIGRATION_DATABASE_URL, test-only), exactly as 0237 would capture
 * them; the capture itself is verified separately (scripts/verify-label-quarantine-capture-009).
 */
import crypto from 'crypto';
import request from 'supertest';
import { Client } from 'pg';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { getOrRotateOpenUsagePeriod } from 'api-src/api/billing/usagePeriod.service';
import { encrypt } from 'api-src/security/encryption.service';
import { shippoCarrierService } from 'api-src/services/wms/carriers/shippo.carrier.service';
import { app, claim, complete, fixture } from './pick-assign-sf-01.fixture';
// S3 (SF-SHIP-S3-LABEL-INTELLIGENCE-001): purchases need a customer commitment, a merchant rule and a reliable parcel
// measurement; the purchase / reuse / reconciliation contract asserted here is unchanged.
import { makeLabelReady } from './label-intelligence-s3.fixture';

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

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

/** Test-only superuser connection to THIS disposable database (refuses anything else). */
let admin: Client;
beforeAll(async () => {
  expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
  const url = new URL(process.env.MIGRATION_DATABASE_URL as string);
  expect(url.pathname.slice(1)).toBe(process.env.PGDATABASE);
  admin = new Client({ connectionString: url.toString() });
  await admin.connect();
});
afterAll(async () => { await admin?.end(); await db.destroy(); });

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

const status = (token: string, o: string) => request(app).get(`/api/v1/wms/orders/${o}/label-purchase`).set(bearer(token));
const reconcileOnly = (token: string, o: string) =>
  request(app).post(`/api/v1/wms/orders/${o}/label-purchase/reconcile`).set(bearer(token)).send({});
const attemptCount = async (p: P) => Number((await withTenant(p.shopId, (trx) => trx('carrier_label_purchase_attempts').where({ shop_id: p.shopId }).count('* as n')))[0].n);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Seed a 0237 quarantine row exactly as the capture would (test superuser; trigger bypassed for this insert only). */
async function quarantine(row: { shop_id: number; shop_domain?: string | null; platform?: string | null; external_order_id?: string | null; lasyncro_order_id?: string | null; source: string }) {
  await admin.query('BEGIN');
  try {
    await admin.query('ALTER TABLE carrier_label_legacy_orders DISABLE TRIGGER carrier_label_legacy_orders_immutable');
    await admin.query(`INSERT INTO carrier_label_legacy_orders (shop_id, shop_domain, platform, external_order_id, lasyncro_order_id, source)
      VALUES ($1, $2, $3, $4, $5, $6)`, [row.shop_id, row.shop_domain ?? null, row.platform ?? null, row.external_order_id ?? null, row.lasyncro_order_id ?? null, row.source]);
    await admin.query('ALTER TABLE carrier_label_legacy_orders ENABLE TRIGGER carrier_label_legacy_orders_immutable');
    await admin.query('COMMIT');
  } catch (e) { await admin.query('ROLLBACK'); throw e; }
}
const externalId = async (p: P, o: string) => (await withTenant(p.shopId, (trx) =>
  trx('external_order_identity_map').where({ lasyncro_order_id: o }).first('platform', 'external_order_id'))) as { platform: string; external_order_id: string };

describe('SF-PACK-B2-1-SAFE-CUTOVER-009 — label recovery and legacy quarantine', () => {
  it('R1 — status reports every state; reads never write and never call the carrier', async () => {
    const p = await packedOrders(3); const [eligible, existing, uncertain] = p.orders;
    const notPacked = await addressedOrder(p.shopId, p.fx.variants[0]); // never released or packed
    carrier.purchase = async () => label('TRK-R1');
    await generate(p.fx.A.token, existing, p.batchId);
    carrier.purchase = async () => { throw new Error('timeout after purchase'); };
    await generate(p.fx.A.token, uncertain, p.batchId);
    const before = { purchases: carrier.purchases, lookups: carrier.reconcileCalls, attempts: await attemptCount(p) };
    const reads = await Promise.all([eligible, existing, uncertain, notPacked].map((o) => status(p.fx.A.token, o)));
    const after = { purchases: carrier.purchases, lookups: carrier.reconcileCalls, attempts: await attemptCount(p) };
    expect({ reads: reads.map((r) => [r.status, r.body.label.status, r.body.can_generate]), after }).toEqual({
      reads: [[200, 'eligible', true], [200, 'existing', false], [200, 'reconciliation_required', false], [200, 'not_packed', false]],
      after: before,
    });
    expect(reads[1].body.label).toMatchObject({ tracking_number: 'TRK-R1', label_url: 'https://labels.test/TRK-R1.pdf' });
    expect(reads[2].body.label).toMatchObject({ attempt_state: 'uncertain', lookup_allowed: true });
  });

  it('R1b/R7 — a voided label is never "existing" in status or in the Packed Orders projection', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    carrier.purchase = async () => label('TRK-VOID');
    await generate(p.fx.A.token, o, p.batchId);
    const [a] = await attemptRows(p, o);
    (shippoCarrierService as any).verifyResolutionEvidence = jest.fn(async () => ({ status: 'confirmed', detail: { refundStatus: 'SUCCESS' } }));
    const v = await request(app).post(`/api/v1/wms/orders/${o}/label-purchase/${a.id}/resolve`).set(bearer(p.fx.shop.ownerToken))
      .send({ outcome: 'voided', reason: 'Refunded at carrier', evidence: { type: 'provider_refund', reference: 'rf_r7' } });
    const st = await status(p.fx.A.token, o);
    const queue = await request(app).get('/api/v1/wms/outbound/handoff-queue').set(bearer(p.fx.A.token));
    const row = (queue.body.orders ?? []).find((x: any) => x.lasyncro_order_id === o);
    expect({ void: v.status, label: st.body.label.status, queueTracking: row?.tracking_number ?? null })
      .toEqual({ void: 200, label: 'eligible', queueTracking: null });
  });

  it('R2/R3 — eligibility parity and 422 recovery after a configuration fix; second request reuses the label', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    carrier.purchase = async () => label('TRK-R3');
    await withTenant(p.shopId, (trx) => trx('shop_sender_addresses').where({ shop_id: p.shopId }).del());
    const blockedOwner = await status(p.fx.shop.ownerToken, o);
    const blockedOp = await status(p.fx.A.token, o);
    const refused = await generate(p.fx.A.token, o, p.batchId);
    await withTenant(p.shopId, (trx) => trx('shop_sender_addresses').insert({
      shop_id: p.shopId, name: 'Sender Co', street1: '1 Sender Way', city: 'Senderton', state: 'NY',
      postal_code: '10001', country_code: 'US', phone: '+15555550101', is_default: true,
    }));
    const fixed = await status(p.fx.A.token, o);
    const g1 = await generate(p.fx.A.token, o, p.batchId);
    const g2 = await generate(p.fx.A.token, o, p.batchId);
    expect({
      blocked: [blockedOp.body.label.status, blockedOp.body.label.code, blockedOp.body.label.fix_in, blockedOp.body.can_generate],
      settings: [blockedOwner.body.can_edit_carrier_settings, blockedOp.body.can_edit_carrier_settings],
      refused: [refused.status, refused.body.error], fixed: [fixed.body.label.status, fixed.body.can_generate],
      g: [g1.status, g1.body.alreadyExists, g2.status, g2.body.alreadyExists, g2.body.trackingNumber], purchases: carrier.purchases,
    }).toEqual({
      blocked: ['blocked', 'LABEL_SENDER_ADDRESS_MISSING', 'carrier_settings', false],
      settings: [true, false],
      refused: [422, 'LABEL_SENDER_ADDRESS_MISSING'], fixed: ['eligible', true],
      g: [200, false, 200, true, 'TRK-R3'], purchases: 1,
    });
  });

  it('R4 — uncertain: lookup-only endpoint reconciles, never purchases; manual_required has no lookup', async () => {
    const p = await packedOrders(2); const [found, missing] = p.orders;
    carrier.purchase = async () => { throw new Error('timeout after purchase'); };
    await generate(p.fx.A.token, found, p.batchId); await generate(p.fx.A.token, missing, p.batchId);
    const purchasesBefore = carrier.purchases;
    carrier.purchase = async () => label('TRK-R4-MUST-NOT');
    carrier.reconcile = async (input) => {
      const row = await withTenant(p.shopId, (trx) => trx('carrier_label_purchase_attempts').where({ id: input.purchaseReference }).first('lasyncro_order_id'));
      return row?.lasyncro_order_id === found ? { status: 'found', providerObjectId: 'tx_r4', result: label('TRK-R4') } : { status: 'not_found', detail: {} };
    };
    const r1 = await reconcileOnly(p.fx.A.token, found);
    const r2 = await reconcileOnly(p.fx.A.token, missing);
    const r3 = await reconcileOnly(p.fx.A.token, missing);
    const st = await status(p.fx.A.token, missing);
    expect({ r1: [r1.status, r1.body.trackingNumber], r2: [r2.status, r2.body.state], r3: [r3.status, r3.body.error, r3.body.label?.status],
      manual: [st.body.label.status, st.body.label.lookup_allowed, st.body.can_generate], newPurchases: carrier.purchases - purchasesBefore })
      .toEqual({ r1: [200, 'TRK-R4'], r2: [409, 'manual_required'], r3: [409, 'LABEL_NOTHING_TO_RECONCILE', 'reconciliation_required'],
        manual: ['reconciliation_required', false, false], newPurchases: 0 });
  });

  it('R4b — lookup-only endpoint on an ELIGIBLE order never buys; 10 concurrent lookups on one uncertain attempt → one label, zero purchases', async () => {
    const p = await packedOrders(2); const [eligible, uncertain] = p.orders;
    carrier.purchase = async () => { throw new Error('timeout after purchase'); };
    await generate(p.fx.A.token, uncertain, p.batchId);
    const purchasesBefore = carrier.purchases;
    carrier.purchase = async () => label('TRK-R4B-MUST-NOT');
    carrier.reconcile = async () => { await sleep(300); return { status: 'found', providerObjectId: 'tx_r4b', result: label('TRK-R4B') }; };
    const onEligible = await reconcileOnly(p.fx.A.token, eligible);
    const many = await Promise.all(Array.from({ length: 10 }, (_, i) => reconcileOnly(i % 2 ? p.fx.A.token : p.fx.B.token, uncertain)));
    expect({ onEligible: [onEligible.status, onEligible.body.error, onEligible.body.label?.status],
      many: [...new Set(many.map((r) => `${r.status}:${r.body.trackingNumber ?? r.body.error}`))].sort(),
      labels: (await trackingRows(p, uncertain)).length, eligibleAttempts: (await attemptRows(p, eligible)).length,
      newPurchases: carrier.purchases - purchasesBefore })
      .toEqual({ onEligible: [409, 'LABEL_NOTHING_TO_RECONCILE', 'eligible'], many: ['200:TRK-R4B'], labels: 1, eligibleAttempts: 0, newPurchases: 0 });
  });

  it('R5 — tenant isolation of status and lookup-only reconciliation', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    const other = await fixture();
    const crossStatus = await status(other.shop.ownerToken, o);
    const crossReconcile = await reconcileOnly(other.shop.ownerToken, o);
    expect({ crossStatus: [crossStatus.status, crossStatus.body.attempts, crossStatus.body.label?.status, crossStatus.body.can_generate],
      crossReconcile: crossReconcile.status, purchases: carrier.purchases })
      .toEqual({ crossStatus: [200, [], 'not_found', false], crossReconcile: 404, purchases: 0 });
  });

  it('R6 — legacy quarantine: pre-cutover order (label possibly bought before packing) is never eligible; single, bulk and reconcile buy nothing', async () => {
    const p = await packedOrders(3); const [byId, byExternal, byDomain] = p.orders;
    carrier.purchase = async () => label('TRK-R6-MUST-NOT');
    await quarantine({ shop_id: p.shopId, lasyncro_order_id: byId, source: 'orders' });
    // Re-import / Shopify replay: same Shopify order, new LaSyncro row — matched by the durable external identity.
    const ext = await externalId(p, byExternal);
    await quarantine({ shop_id: p.shopId, platform: ext.platform, external_order_id: ext.external_order_id, source: 'domain_events' });
    // Re-created shop row for the same store: captured under an old shop id, matched by the permanent shop domain.
    const domain = `lbc9-${crypto.randomBytes(4).toString('hex')}.myshopify.com`;
    await admin.query(`INSERT INTO shopify_app_installations (shop_id, shop_domain, scopes) VALUES ($1, $2, 'read_orders')`, [p.shopId, domain]);
    const extD = await externalId(p, byDomain);
    await quarantine({ shop_id: 2147480000, shop_domain: domain, platform: extD.platform, external_order_id: extD.external_order_id, source: 'identity_map' });
    const reads = await Promise.all(p.orders.map((o) => status(p.fx.shop.ownerToken, o)));
    const singles = [];
    for (const o of p.orders) singles.push(await generate(p.fx.A.token, o, p.batchId));
    const b = await bulk(p.fx.A.token, p.orders);
    const rec = await reconcileOnly(p.fx.A.token, byId);
    expect({
      reads: reads.map((r) => [r.body.label.status, r.body.label.code, r.body.can_generate]),
      singles: singles.map((r) => [r.status, r.body.error]),
      bulk: b.body.results.map((x: any) => x.code), rec: [rec.status, rec.body.error],
      purchases: carrier.purchases, attempts: await attemptCount(p),
    }).toEqual({
      reads: [0, 1, 2].map(() => ['blocked', 'LABEL_LEGACY_UNVERIFIED', false]),
      singles: [0, 1, 2].map(() => [409, 'LABEL_LEGACY_UNVERIFIED']),
      bulk: [0, 1, 2].map(() => 'LABEL_LEGACY_UNVERIFIED'), rec: [409, 'LABEL_NOTHING_TO_RECONCILE'],
      purchases: 0, attempts: 0,
    });
    // Another tenant cannot see these quarantine rows (RLS), and sf_app can never write them.
    const other = await fixture();
    const visible = await withTenant(other.shop.shopId, (trx) => trx('carrier_label_legacy_orders').count('* as n'));
    const write = await withTenant(p.shopId, (trx) => trx('carrier_label_legacy_orders').where({ lasyncro_order_id: byId }).del()).then(() => 'ok', () => 'refused');
    expect({ visibleToOther: Number(visible[0].n), write }).toEqual({ visibleToOther: 0, write: 'refused' });
  });

  it('R6b — a confirmed label on a quarantined order stays reusable (no purchase)', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    await withTenant(p.shopId, (trx) => trx('order_shipment_tracking').insert({
      shop_id: p.shopId, lasyncro_order_id: o, carrier_code: 'shippo', tracking_number: 'TRK-LEGACY', label_url: 'https://labels.test/legacy.pdf',
    }));
    await quarantine({ shop_id: p.shopId, lasyncro_order_id: o, source: 'orders' });
    carrier.purchase = async () => label('TRK-R6B-MUST-NOT');
    const st = await status(p.fx.A.token, o);
    const g = await generate(p.fx.A.token, o, p.batchId);
    expect({ st: [st.body.label.status, st.body.label.tracking_number], g: [g.status, g.body.trackingNumber, g.body.alreadyExists], purchases: carrier.purchases })
      .toEqual({ st: ['existing', 'TRK-LEGACY'], g: [200, 'TRK-LEGACY', true], purchases: 0 });
  });

  it('R6c — identity first seen before the cutover but not captured (e.g. created during a rollout) is not eligible', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    carrier.purchase = async () => label('TRK-R6C-MUST-NOT');
    await withTenant(p.shopId, (trx) => trx('external_order_identity_map').where({ lasyncro_order_id: o }).update({ created_at: trx.raw(`now() - interval '400 days'`) }));
    const st = await status(p.fx.A.token, o);
    const g = await generate(p.fx.A.token, o, p.batchId);
    // An order with no external identity has no provenance either.
    await admin.query('DELETE FROM external_order_identity_map WHERE lasyncro_order_id = $1', [o]);
    const g2 = await generate(p.fx.A.token, o, p.batchId);
    expect({ st: [st.body.label.status, st.body.label.code], g: [g.status, g.body.error], g2: [g2.status, g2.body.error], purchases: carrier.purchases })
      .toEqual({ st: ['blocked', 'LABEL_PROVENANCE_UNKNOWN'], g: [409, 'LABEL_PROVENANCE_UNKNOWN'], g2: [409, 'LABEL_PROVENANCE_UNKNOWN'], purchases: 0 });
  });

  it('R8 — concurrency: generate racing lookup-only reconciliation on an eligible order buys exactly once', async () => {
    const p = await packedOrders(1); const [o] = p.orders;
    carrier.purchase = async () => { await sleep(800); return label('TRK-R8'); };
    const [g, r1, g2, r2] = await Promise.all([generate(p.fx.A.token, o, p.batchId), reconcileOnly(p.fx.B.token, o),
      generate(p.fx.B.token, o, p.batchId), reconcileOnly(p.fx.A.token, o)]);
    expect({ purchases: carrier.purchases, labels: (await trackingRows(p, o)).length,
      generates: [g.status, g2.status].sort(), reconciles: [r1.status, r2.status].every((s) => s === 409 || s === 200) })
      .toEqual({ purchases: 1, labels: 1, generates: [200, 200], reconciles: true });
  });

  // Last: temporarily removes the cutover row (test superuser) and restores it.
  it('R9 — missing cutover fails closed: no new purchases; confirmed labels still reused; reads report it', async () => {
    const p = await packedOrders(2); const [fresh, labelled] = p.orders;
    await withTenant(p.shopId, (trx) => trx('order_shipment_tracking').insert({
      shop_id: p.shopId, lasyncro_order_id: labelled, carrier_code: 'shippo', tracking_number: 'TRK-R9', label_url: 'https://labels.test/r9.pdf',
    }));
    carrier.purchase = async () => label('TRK-R9-MUST-NOT');
    const saved = (await admin.query('SELECT * FROM carrier_label_safety_cutover WHERE id = 1')).rows[0];
    await admin.query('ALTER TABLE carrier_label_safety_cutover DISABLE TRIGGER carrier_label_safety_cutover_immutable');
    await admin.query('DELETE FROM carrier_label_safety_cutover');
    try {
      const st = await status(p.fx.A.token, fresh);
      const g = await generate(p.fx.A.token, fresh, p.batchId);
      const reuse = await generate(p.fx.A.token, labelled, p.batchId);
      expect({ st: [st.body.label.status, st.body.label.code, st.body.can_generate], g: [g.status, g.body.error],
        reuse: [reuse.status, reuse.body.trackingNumber], purchases: carrier.purchases })
        .toEqual({ st: ['blocked', 'LABEL_SAFETY_CUTOVER_MISSING', false], g: [409, 'LABEL_SAFETY_CUTOVER_MISSING'],
          reuse: [200, 'TRK-R9'], purchases: 0 });
    } finally {
      await admin.query(`INSERT INTO carrier_label_safety_cutover (id, captured_at, captured_by, orders_captured, identities_captured)
        VALUES (1, $1, $2, $3, $4)`, [saved.captured_at, saved.captured_by, saved.orders_captured, saved.identities_captured]);
      await admin.query('ALTER TABLE carrier_label_safety_cutover ENABLE TRIGGER carrier_label_safety_cutover_immutable');
    }
  });
});

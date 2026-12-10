/**
 * SF-SHIP-S3-LABEL-INTELLIGENCE-001 — label intelligence acceptance (owner rulings D1–D4).
 *
 * Real routes, middleware and services; sf_app under FORCE RLS; disposable DB only. The carrier is a deterministic
 * fake (shippoCarrierService.generateLabel / reconcileLabel replaced); every PAID purchase reaching it is counted.
 * The Shopify order snapshot used for label-time commitment refresh and the label-document download are injected
 * test seams. Nothing reaches Shopify, Shippo or Sendcloud.
 *
 *   I1  catalog sync imports Shopify weight / requiresShipping; zero → unknown; stale updates never overwrite
 *   I2  inventory_items/update applies carried measurement fields, fenced by updated_at
 *   I3  delivery commitments: REST vs snapshot fence, absent vs unknown
 *   I4  multi-parcel weight = per-package tare + verified contents (no double counting); requiresShipping=false excluded
 *   I5  missing measurement → refusal (no attempt, no provider call); actual weight then unblocks
 *   I6  two parcels → two attempts with frozen evidence; later product changes do not alter it; reuse never re-buys
 *   I7  an uncertain parcel purchase is reconciled by lookup; no fallback / second purchase
 *   I8  legacy order-level label: reused only when unambiguous; ambiguous → blocked
 *   I9  selection: unknown commitment refreshed from Shopify; pickup → no label; unmapped → refused
 *   I10 deployment switch off → no provider call, no attempt, no Shopify refresh
 *   I11 label document: first retrieval stored, reprint served from SynchroFlow
 *   I12 DB: one active label authority per parcel
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { getOrRotateOpenUsagePeriod } from 'api-src/api/billing/usagePeriod.service';
import { encrypt } from 'api-src/security/encryption.service';
import { shippoCarrierService } from 'api-src/services/wms/carriers/shippo.carrier.service';
import { CarrierPurchaseError } from 'api-src/services/wms/carriers/ICarrierProvider';
import { syncProducts } from 'api-src/services/shopify/shopifyProducts.core';
import { handleInventoryItemUpdated } from 'api-src/api/shopify/handlers/handleInventoryItemUpdated';
import { commitmentFromRestOrder, commitmentFromGraphqlSnapshot, recordDeliveryCommitment, recordDeliveryCommitmentsFromOrderPage, setOrderSnapshotFetcherForTests }
  from 'api-src/services/shipping/deliveryCommitment.service';
import { setFetchLabelDocumentForTests } from 'api-src/api/wms/shipping.controller';
import { app, claim, complete, createMember, fixture, type Fx, type Member } from './pick-assign-sf-01.fixture';
import { setCommitment, setShippingRules, S3_SERVICE_CODE } from './label-intelligence-s3.fixture';

const mockDispatchNotification = jest.fn().mockResolvedValue(undefined);
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: (...args: unknown[]) => mockDispatchNotification(...args),
}));
const mockShopifyWriteback = jest.fn().mockResolvedValue(undefined);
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

// ── deterministic fake carrier ──────────────────────────────────────────────────
const carrier = {
  purchases: 0, inputs: [] as any[], reconcileCalls: 0,
  outcome: (async (n: number) => label(`TRK${n}`)) as (n: number, input: any) => Promise<any>,
  reconcile: (async () => ({ status: 'not_found', detail: {} })) as (input: any) => Promise<any>,
};
const label = (tracking: string) => ({
  carrierCode: 'shippo', trackingNumber: tracking, trackingUrl: `https://tracking.test/${tracking}`,
  labelUrl: `https://labels.test/${tracking}.pdf`, labelPdf: null, shippingCostExclVat: 5, shippingCostCurrency: 'SEK',
  carrierZone: null, providerCarrierAccountId: null,
});
let generateSpy: jest.SpyInstance;
const originalReconcile = (shippoCarrierService as any).reconcileLabel;
let snapshotFetches = 0;
beforeEach(() => {
  carrier.purchases = 0; carrier.inputs = []; carrier.reconcileCalls = 0;
  carrier.outcome = async (n) => label(`TRK${n}-${crypto.randomBytes(3).toString('hex')}`);
  generateSpy = jest.spyOn(shippoCarrierService, 'generateLabel').mockImplementation(async (input: any) => {
    if (input?.onBeforePurchase) await input.onBeforePurchase({ providerRateId: `rate_${crypto.randomUUID()}` });
    carrier.purchases += 1;
    carrier.inputs.push(input);
    return carrier.outcome(carrier.purchases, input);
  });
  (shippoCarrierService as any).reconcileLabel = jest.fn(async (input: any) => { carrier.reconcileCalls += 1; return carrier.reconcile(input); });
  snapshotFetches = 0;
  setOrderSnapshotFetcherForTests(async () => { snapshotFetches += 1; throw new Error('NO_SNAPSHOT_IN_THIS_TEST'); });
});
afterEach(() => { generateSpy.mockRestore(); (shippoCarrierService as any).reconcileLabel = originalReconcile; });

// ── fixtures ────────────────────────────────────────────────────────────────────
type Ctx = { fx: Fx; shopId: number; batchId: string; orders: string[]; barcode: string; A: Member; owner: Member; variantId: string; profileId: string };

async function shopWithCarrier() {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  await withTenant(shopId, async (trx) => {
    const sub = { tier: 'core', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: 'cus_s3_fixture' };
    const existing = await trx('shop_subscriptions').where({ shop_id: shopId }).first('id');
    if (existing) await trx('shop_subscriptions').where({ shop_id: shopId }).update(sub);
    else await trx('shop_subscriptions').insert({ shop_id: shopId, ...sub });
    const period = await getOrRotateOpenUsagePeriod(trx, shopId);
    await trx('shop_usage_metrics').where({ id: period.id, shop_id: shopId }).update({ shipped_orders: 10 });
    await trx('shop_carrier_settings').insert({ shop_id: shopId, carrier_code: 'shippo', api_token: JSON.stringify(encrypt('shippo-fixture-s3')), is_active: true });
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
      lasyncro_product_id: variant.lasyncro_product_id, lasyncro_variant_id: variant.lasyncro_variant_id, sku: null, title: 'S3 line',
      quantity, unit_price: '10.00', line_total: (10 * quantity).toFixed(2), created_at: now, updated_at: now });
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').insert({ lasyncro_fulfillment_id: crypto.randomUUID(), lasyncro_order_id: orderId, status: 'pending', status_updated_at: now });
  });
  return orderId;
}

const orderPath = (batchId: string, orderId: string) => `/api/v1/wms/batch/${batchId}/pack/orders/${orderId}`;

/**
 * Released, picked and packed orders. `split[i]` = units per package for order i (e.g. [2, 1] → P1 holds 2, P2 holds 1).
 * Every package gets the merchant packaging profile (tare 100 g, 300×200×100 mm) while open.
 */
async function packedParcelOrders(splits: number[][], opts: { weightG?: number | null; commitments?: boolean;
  /** C02: mark the profile as the shop default and never choose packaging per package. */ useDefault?: boolean;
  /** C02: sent with every scan as first_packaging_profile_id (null = "no box" for Package 1). */ firstPackaging?: string | null;
  maxLoadG?: number } = {}): Promise<Ctx> {
  const fx = await shopWithCarrier();
  const shopId = fx.shop.shopId;
  const v = fx.variants[0];
  await withTenant(shopId, (trx) => trx('variants').where({ shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id })
    .update({ weight_g: opts.weightG === undefined ? 300 : opts.weightG, requires_shipping: true, measurement_source_updated_at: '2026-12-01T00:00:00Z' }));
  const owner = await createMember(shopId, 's3-owner', 'owner');
  const profileId = (await request(app).post('/api/v1/wms/packaging-profiles').set(bearer(fx.shop.ownerToken))
    .send({ name: `Box ${crypto.randomBytes(2).toString('hex')}`, packaging_type: 'box', length_mm: 300, width_mm: 200, height_mm: 100, tare_weight_g: 100,
      ...(opts.maxLoadG ? { max_load_g: opts.maxLoadG } : {}) })).body.profile.id as string;
  expect(profileId).toBeTruthy();
  if (opts.useDefault) {
    const d = await request(app).patch(`/api/v1/wms/packaging-profiles/${profileId}`).set(bearer(fx.shop.ownerToken)).send({ is_default: true });
    expect(d.status).toBe(200);
  }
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
    const setOpenPackaging = async () => {
      if (opts.useDefault) return; // C02: the default applies without any per-package decision
      const open = await withTenant(shopId, (trx) => trx('pack_parcels').where({ shop_id: shopId, lasyncro_order_id: o, status: 'open' }).first('id'));
      expect(open).toBeTruthy();
      const set = await request(app).patch(`${orderPath(batchId, o)}/parcels/${open.id}/packaging`).set(bearer(fx.A.token))
        .send({ pack_session_id: sessionId, packaging_profile_id: profileId });
      expect(set.status).toBe(200);
    };
    for (const [k, units] of splits[i].entries()) {
      for (let u = 0; u < units; u++) {
        const scan = await request(app).post('/api/v1/wms/pack/scan').set(bearer(fx.A.token)).send({
          pick_batch_id: batchId, lasyncro_order_id: o, quantity_confirmed: 1, scanned_value: barcode,
          client_event_id: crypto.randomUUID(), pack_session_id: sessionId,
          ...(opts.firstPackaging !== undefined ? { first_packaging_profile_id: opts.firstPackaging } : {}),
        });
        expect([200, 201]).toContain(scan.status);
        if (u === 0 && k === 0) await setOpenPackaging(); // implicit Package 1 exists only after its first scan
      }
      if (k < splits[i].length - 1) {
        const next = await request(app).post(`${orderPath(batchId, o)}/parcels/next`).set(bearer(fx.A.token))
          .send({ pack_session_id: sessionId, client_event_id: crypto.randomUUID() });
        expect(next.status).toBe(200);
        await setOpenPackaging(); // the next package is open (empty) — packaging chosen before it is filled
      }
    }
    const st = await withTenant(shopId, (trx) => trx('order_warehouse_status').where({ lasyncro_order_id: o }).first('status'));
    expect(st.status).toBe('packed');
  }
  await setShippingRules(shopId, 'shippo', 'usps_priority');
  if (opts.commitments !== false) for (const o of orders) await setCommitment(shopId, o);
  return { fx, shopId, batchId, orders, barcode, A: fx.A, owner, variantId: v.lasyncro_variant_id, profileId };
}

const generate = (c: Ctx, orderId: string) => request(app).post(`/api/v1/wms/orders/${orderId}/generate-label`).set(bearer(c.A.token)).send({});
const attempts = (c: Ctx, orderId: string) => withTenant(c.shopId, (trx) => trx('carrier_label_purchase_attempts')
  .where({ shop_id: c.shopId, lasyncro_order_id: orderId }).orderBy('created_at').select('*'));
const parcelsOf = (c: Ctx, orderId: string) => withTenant(c.shopId, (trx) => trx('pack_parcels')
  .where({ shop_id: c.shopId, lasyncro_order_id: orderId }).orderBy('sequence').select('id', 'sequence', 'status'));

// ── I1 / I2 — Shopify measurement synchronization ───────────────────────────────
describe('I1/I2 — Shopify product measurements', () => {
  const productEdge = (pid: string, vid: string, iid: string, updatedAt: string, inv: Record<string, unknown>) => ({ node: {
    id: pid, title: 'Sweater', vendor: 'V', productType: 'apparel', status: 'ACTIVE', updatedAt, totalInventory: 1, featuredImage: null,
    variants: { edges: [{ node: { id: vid, sku: `SKU-${vid.slice(-6)}`, barcode: null, image: null, title: 'M', price: '10.00',
      compareAtPrice: null, createdAt: updatedAt, updatedAt, inventoryItem: { id: iid, unitCost: { amount: '4.00' }, ...inv } } }],
    pageInfo: { hasNextPage: false, endCursor: null } },
  } });
  const variantRow = (shopId: number, vid: string) => withTenant(shopId, (trx) => trx('external_product_identity_map as m')
    .join('variants as v', 'v.lasyncro_variant_id', 'm.lasyncro_variant_id')
    .where({ 'm.shop_id': shopId, 'm.external_variant_id': vid })
    .first('v.weight_g', 'v.requires_shipping', trx.raw('v.measurement_source_updated_at::text AS src')));

  it('I1 initial + incremental catalog sync import weight; zero is unknown; stale and measurement-free payloads never overwrite', async () => {
    const fx = await fixture();
    const shopId = fx.shop.shopId;
    const n = Date.now();
    const pid = `gid://shopify/Product/${n}`; const vid = `gid://shopify/ProductVariant/${n}`; const iid = `gid://shopify/InventoryItem/${n}`;
    const sync = (updatedAt: string, inv: Record<string, unknown>) => withTenant(shopId, (trx) => syncProducts(trx, shopId, [productEdge(pid, vid, iid, updatedAt, inv)]));

    await sync('2026-12-01T10:00:00Z', { updatedAt: '2026-12-01T10:00:00Z', requiresShipping: true, measurement: { weight: { value: 1.2, unit: 'KILOGRAMS' } } });
    expect(await variantRow(shopId, vid)).toMatchObject({ weight_g: '1200.000', requires_shipping: true });

    await sync('2026-12-02T10:00:00Z', { updatedAt: '2026-12-02T10:00:00Z', requiresShipping: true, measurement: { weight: { value: 8, unit: 'OUNCES' } } });
    expect((await variantRow(shopId, vid)).weight_g).toBe('226.796');

    // A newer product revision carrying an OLDER inventory item measurement never overwrites the newer value.
    await sync('2026-12-03T10:00:00Z', { updatedAt: '2026-12-01T09:00:00Z', requiresShipping: false, measurement: { weight: { value: 9, unit: 'KILOGRAMS' } } });
    expect(await variantRow(shopId, vid)).toMatchObject({ weight_g: '226.796', requires_shipping: true });

    // REST-shaped payload (no measurement keys) leaves it untouched.
    await sync('2026-12-04T10:00:00Z', {});
    expect((await variantRow(shopId, vid)).weight_g).toBe('226.796');

    // Shopify's unset weight (0) is unknown — NULL, never "weighs nothing".
    await sync('2026-12-05T10:00:00Z', { updatedAt: '2026-12-05T10:00:00Z', requiresShipping: true, measurement: { weight: { value: 0, unit: 'GRAMS' } } });
    expect((await variantRow(shopId, vid)).weight_g).toBeNull();
  });

  it('I2 inventory_items/update applies the carried fields to the mapped variant, fenced by updated_at', async () => {
    const fx = await fixture();
    const shopId = fx.shop.shopId;
    const n = Date.now() + 1;
    const pid = `gid://shopify/Product/${n}`; const vid = `gid://shopify/ProductVariant/${n}`; const iid = `gid://shopify/InventoryItem/${n}`;
    await withTenant(shopId, (trx) => syncProducts(trx, shopId, [productEdge(pid, vid, iid, '2026-12-01T10:00:00Z',
      { updatedAt: '2026-12-01T10:00:00Z', requiresShipping: true, measurement: { weight: { value: 100, unit: 'GRAMS' } } })]));
    const domain = `s3-i2-${n}.myshopify.com`;
    await withTenant(shopId, (trx) => trx('shopify_app_installations').insert({ shop_id: shopId, shop_domain: domain, scopes: 'read_products' }));
    const deliver = (payload: Record<string, unknown>) => withTenant(shopId, (trx) => handleInventoryItemUpdated({
      integration: 'shopify', eventId: crypto.randomUUID(), eventType: 'inventory_items/update', verified: true, receivedAt: new Date(),
      rawPayload: { id: n, admin_graphql_api_id: iid, ...payload }, shopDomain: domain, shopId,
    } as any, trx));
    await deliver({ updated_at: '2026-12-02T10:00:00Z', weight_value: 2.5, weight_unit: 'lb', requires_shipping: true });
    expect((await variantRow(shopId, vid)).weight_g).toBe('1133.981');
    await deliver({ updated_at: '2026-12-01T12:00:00Z', weight_value: 9, weight_unit: 'kg' }); // older delivery
    expect((await variantRow(shopId, vid)).weight_g).toBe('1133.981');
    await deliver({ updated_at: '2026-12-03T10:00:00Z', requires_shipping: false }); // carries no weight
    expect(await variantRow(shopId, vid)).toMatchObject({ weight_g: '1133.981', requires_shipping: false });
  });
});

// ── I3 — delivery commitments ───────────────────────────────────────────────────
describe('I3 — delivery commitments', () => {
  it('I3 REST and snapshot sources are fenced; a REST payload never replaces an equally new snapshot; unknown records nothing', async () => {
    const c = await shopWithCarrier();
    const shopId = c.shop.shopId;
    const orderId = await addressedOrder(shopId, c.variants[0], 1);
    const rec = (commitment: any, sourceKind: 'rest_webhook' | 'graphql_snapshot', at: string) =>
      withTenant(shopId, (trx) => recordDeliveryCommitment(trx, { shopId, orderId, commitment, sourceKind, sourceUpdatedAt: at }));
    const row = () => withTenant(shopId, (trx) => trx('order_delivery_commitments').where({ shop_id: shopId, lasyncro_order_id: orderId }).first());

    expect(await rec(commitmentFromRestOrder({ id: 1 }), 'rest_webhook', '2026-12-01T10:00:00Z')).toBe('skipped');
    expect(await row()).toBeUndefined();

    expect(await rec(commitmentFromRestOrder({ shipping_lines: [{ title: 'PostNord', code: 'PN' }] }), 'rest_webhook', '2026-12-01T10:00:00Z')).toBe('recorded');
    const snapshot = commitmentFromGraphqlSnapshot({
      shippingLines: { edges: [{ node: { title: 'PostNord', code: 'PN' } }], pageInfo: { hasNextPage: false } },
      fulfillmentOrders: { edges: [{ node: { deliveryMethod: { methodType: 'SHIPPING', presentedName: 'PostNord Home' } } }], pageInfo: { hasNextPage: false } },
    });
    expect(await rec(snapshot, 'graphql_snapshot', '2026-12-02T10:00:00Z')).toBe('recorded');
    expect(await rec(commitmentFromRestOrder({ shipping_lines: [{ title: 'Express', code: 'EX' }] }), 'rest_webhook', '2026-12-02T10:00:00Z')).toBe('stale');
    expect(await rec(commitmentFromRestOrder({ shipping_lines: [{ title: 'Old', code: 'OLD' }] }), 'rest_webhook', '2026-12-01T00:00:00Z')).toBe('stale');
    expect(await row()).toMatchObject({ service_code: 'PN', method_type: 'SHIPPING', presented_name: 'PostNord Home', source_kind: 'graphql_snapshot' });
  });
});

// ── I4–I7 — parcel measurement and parcel-scoped purchasing ──────────────────────
describe('I4–I7 — parcel measurement and purchasing', () => {
  it('I4/I6 two packages → two purchases with their own calculated weight; evidence frozen; reuse never re-buys', async () => {
    const c = await packedParcelOrders([[2, 1]]);
    const o = c.orders[0];
    const res = await generate(c, o);
    expect(res.status).toBe(200);
    expect(carrier.purchases).toBe(2);
    // P1: tare 100 + 2 × 300 = 700 g; P2: 100 + 300 = 400 g. Dimensions from the packaging profile.
    expect(carrier.inputs.map((i) => i.parcel)).toEqual([
      { weightGrams: 700, lengthMm: 300, widthMm: 200, heightMm: 100, tareWeightGrams: 100 },
      { weightGrams: 400, lengthMm: 300, widthMm: 200, heightMm: 100, tareWeightGrams: 100 },
    ]);
    expect(carrier.inputs.every((i) => i.service?.kind === 'service' && i.service.code === 'usps_priority')).toBe(true);
    expect(res.body.labels).toHaveLength(2);
    expect(new Set(res.body.labels.map((l: any) => l.shipmentTrackingId)).size).toBe(2);

    const rows = await attempts(c, o);
    expect(rows.map((a: any) => [a.label_scope, a.state])).toEqual([['parcel', 'purchased'], ['parcel', 'purchased']]);
    expect(rows[0].measurement_snapshot).toMatchObject({ weight_g: 700, weight_basis: 'calculated', dimensions_basis: 'packaging_profile', tare_weight_g: 100 });
    expect(rows[0].selection_snapshot).toMatchObject({ decision: 'purchase', carrier_code: 'shippo', commitment: { service_code: S3_SERVICE_CODE } });

    // A later Shopify weight change never rewrites the purchase evidence, and cannot be written over it.
    await withTenant(c.shopId, (trx) => trx('variants').where({ lasyncro_variant_id: c.variantId }).update({ weight_g: 999 }));
    expect((await attempts(c, o))[0].measurement_snapshot.weight_g).toBe(700);
    const tamper = await withTenant(c.shopId, (trx) => trx('carrier_label_purchase_attempts').where({ id: rows[0].id })
      .update({ measurement_snapshot: JSON.stringify({ weight_g: 1 }) })).then(() => 'ok', (e) => String(e.message));
    expect(tamper).toMatch(/purchase evidence is immutable/);

    const again = await generate(c, o);
    expect(again.status).toBe(200);
    expect(carrier.purchases).toBe(2); // reused, never re-bought
    expect(again.body.labels.map((l: any) => l.shipmentTrackingId).sort()).toEqual(res.body.labels.map((l: any) => l.shipmentTrackingId).sort());
  });

  it('I4b requiresShipping=false contents are excluded; an actual weight takes precedence over the calculation', async () => {
    const c = await packedParcelOrders([[2]]);
    const o = c.orders[0];
    const [p1] = await parcelsOf(c, o);
    await withTenant(c.shopId, (trx) => trx('variants').where({ lasyncro_variant_id: c.variantId }).update({ requires_shipping: false }));
    expect((await generate(c, o)).status).toBe(200);
    expect(carrier.inputs[0].parcel.weightGrams).toBe(100); // tare only

    const c2 = await packedParcelOrders([[2]]);
    const [q1] = await parcelsOf(c2, c2.orders[0]);
    const m = await request(app).post(`/api/v1/wms/orders/${c2.orders[0]}/parcels/${q1.id}/measurement`).set(bearer(c2.A.token)).send({ weight_g: 1450 });
    expect(m.status).toBe(201);
    expect((await generate(c2, c2.orders[0])).status).toBe(200);
    expect(carrier.inputs[1].parcel).toEqual({ weightGrams: 1450, lengthMm: 300, widthMm: 200, heightMm: 100, tareWeightGrams: 100 });
    expect(p1).toBeTruthy();
  });

  it('I5 a missing Shopify weight refuses before any attempt; the actual package weight then unblocks it', async () => {
    const c = await packedParcelOrders([[2]], { weightG: null });
    const o = c.orders[0];
    const refused = await generate(c, o);
    expect(refused.status).toBe(422);
    expect(refused.body.error).toBe('LABEL_MEASUREMENTS_MISSING');
    expect(refused.body.detail.missing).toEqual([expect.objectContaining({ kind: 'variant_weight', lasyncro_variant_id: c.variantId })]);
    expect(carrier.purchases).toBe(0);
    expect(await attempts(c, o)).toHaveLength(0);

    const [p1] = await parcelsOf(c, o);
    expect((await request(app).post(`/api/v1/wms/orders/${o}/parcels/${p1.id}/measurement`).set(bearer(c.A.token)).send({ weight_g: 0 })).status).toBe(400);
    expect((await request(app).post(`/api/v1/wms/orders/${o}/parcels/${p1.id}/measurement`).set(bearer(c.A.token)).send({ weight_g: 820 })).status).toBe(201);
    const ok = await generate(c, o);
    expect(ok.status).toBe(200);
    expect(carrier.inputs[0].parcel.weightGrams).toBe(820);
    expect((await attempts(c, o))[0].measurement_snapshot).toMatchObject({ weight_basis: 'actual', weight_g: 820 });
  });

  it('I7 an uncertain purchase of package 2 is reconciled by lookup only; package 1 is reused; nothing is bought twice', async () => {
    const c = await packedParcelOrders([[1, 1]]);
    const o = c.orders[0];
    carrier.outcome = async (n) => {
      if (n === 2) throw new CarrierPurchaseError('[FAKE] timeout after paid request', 'uncertain');
      return label(`TRK-I7-${n}`);
    };
    const first = await generate(c, o);
    expect(first.status).toBe(409);
    expect(first.body.error).toBe('LABEL_RECONCILIATION_REQUIRED');
    expect(first.body.parcels.map((p: any) => p.http_status)).toEqual([200, 409]);
    expect(carrier.purchases).toBe(2);

    carrier.reconcile = async () => ({ status: 'found', providerObjectId: 'tx_found', result: label('TRK-I7-FOUND') });
    const second = await generate(c, o);
    expect(second.status).toBe(200);
    expect(carrier.purchases).toBe(2); // lookup, never a second purchase
    expect(carrier.reconcileCalls).toBe(1);
    expect(second.body.labels.map((l: any) => l.trackingNumber)).toEqual(['TRK-I7-1', 'TRK-I7-FOUND']);
  });
});

// ── I8 — legacy order-level labels ───────────────────────────────────────────────
describe('I8 — legacy order-level labels', () => {
  const legacyLabel = (c: Ctx, o: string) => withTenant(c.shopId, (trx) => trx('order_shipment_tracking').insert({
    shop_id: c.shopId, lasyncro_order_id: o, carrier_code: 'shippo', tracking_number: `LEGACY-${o.slice(0, 6)}`, label_url: 'https://labels.test/legacy.pdf',
  }).returning('id'));

  it('I8 one package + one pre-parcel label → reused for it; two packages → blocked for a human; nothing bought', async () => {
    const single = await packedParcelOrders([[2]]);
    const [row] = await legacyLabel(single, single.orders[0]);
    const reused = await generate(single, single.orders[0]);
    expect(reused.status).toBe(200);
    expect(reused.body.shipmentTrackingId).toBe(row.id);

    const multi = await packedParcelOrders([[1, 1]]);
    await legacyLabel(multi, multi.orders[0]);
    const blocked = await generate(multi, multi.orders[0]);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toBe('LABEL_LEGACY_ASSOCIATION_AMBIGUOUS');
    expect(carrier.purchases).toBe(0);
    expect(await attempts(multi, multi.orders[0])).toHaveLength(0);
  });
});

// ── I9 / I10 — selection and switch ──────────────────────────────────────────────
describe('I9/I10 — service selection and deployment switch', () => {
  it('I9 pickup needs no label (no purchase); an unmapped customer service is refused', async () => {
    const c = await packedParcelOrders([[2], [2], [2]]);
    const [pickup, unmapped] = c.orders;
    await setCommitment(c.shopId, pickup, { commitment_kind: 'non_shipping', method_type: 'PICK_UP', service_code: 'pickup', source_kind: 'graphql_snapshot' });
    const p = await generate(c, pickup);
    expect(p.status).toBe(200);
    expect(p.body.label_required).toBe(false);

    await setCommitment(c.shopId, unmapped, { service_code: 'EXPRESS_NOT_MAPPED', service_title: 'Express' });
    const u = await generate(c, unmapped);
    expect(u.status).toBe(422);
    expect(u.body.error).toBe('DELIVERY_SERVICE_UNMAPPED');
    expect(carrier.purchases).toBe(0);
  });

  it('I9b an order without any commitment is refreshed read-only from Shopify; a failed refresh refuses', async () => {
    const c = await packedParcelOrders([[2], [2]], { commitments: false });
    const [refreshed, failing] = c.orders;
    const failed = await generate(c, failing); // default seam throws → unavailable
    expect(failed.status).toBe(422);
    expect(failed.body.error).toBe('DELIVERY_COMMITMENT_UNKNOWN');
    expect(snapshotFetches).toBe(1);
    expect(carrier.purchases).toBe(0);

    setOrderSnapshotFetcherForTests(async () => {
      snapshotFetches += 1;
      return { updatedAt: new Date().toISOString(),
        shippingLines: { edges: [{ node: { title: 'Standard', code: S3_SERVICE_CODE, source: 'shopify' } }], pageInfo: { hasNextPage: false } },
        fulfillmentOrders: { edges: [{ node: { deliveryMethod: { methodType: 'SHIPPING', presentedName: 'Standard' } } }], pageInfo: { hasNextPage: false } } } as any;
    });
    const ok = await generate(c, refreshed);
    expect({ status: ok.status, body: ok.body }).toMatchObject({ status: 200 });
    expect(carrier.purchases).toBe(1);
    expect(carrier.inputs[0].service).toEqual({ kind: 'service', code: 'usps_priority' });
  });

  it('I10 switch off: no provider call, no attempt and no Shopify refresh', async () => {
    const c = await packedParcelOrders([[2]]);
    process.env.CARRIER_LABEL_PURCHASE_ENABLED = 'false';
    try {
      const res = await generate(c, c.orders[0]);
      expect(res.status).toBe(422);
      expect(res.body.error).toBe('LABEL_PURCHASE_DISABLED');
      expect(carrier.purchases).toBe(0);
      expect(snapshotFetches).toBe(0);
      expect(await attempts(c, c.orders[0])).toHaveLength(0);
    } finally { process.env.CARRIER_LABEL_PURCHASE_ENABLED = 'true'; }
  });
});

// ── I11 / I12 — document reprint and DB authority ────────────────────────────────
describe('I11/I12 — label document and single authority', () => {
  it('I11 the first document retrieval stores the PDF; reprints are served by SynchroFlow without the provider', async () => {
    const c = await packedParcelOrders([[2]]);
    const res = await generate(c, c.orders[0]);
    const trackingId = res.body.shipmentTrackingId as string;
    let downloads = 0;
    setFetchLabelDocumentForTests(async () => { downloads += 1; return Buffer.from('%PDF-1.4 s3 fake label\n%%EOF'); });
    const doc = (token: string) => request(app).get(`/api/v1/wms/orders/${c.orders[0]}/labels/${trackingId}/document`).set(bearer(token))
      .buffer(true).parse((r, cb) => { const chunks: Buffer[] = []; r.on('data', (d: Buffer) => chunks.push(d)); r.on('end', () => cb(null, Buffer.concat(chunks))); });
    const a = await doc(c.A.token);
    const b = await doc(c.A.token);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.headers['content-type']).toMatch(/application\/pdf/);
    expect((b.body as Buffer).toString('latin1')).toContain('%PDF-1.4 s3 fake label');
    expect(downloads).toBe(1);
    expect(carrier.purchases).toBe(1);
  });

  it('I12 the database refuses a second active label authority for the same parcel', async () => {
    const c = await packedParcelOrders([[2]]);
    expect((await generate(c, c.orders[0])).status).toBe(200);
    const [p1] = await parcelsOf(c, c.orders[0]);
    const code = await withTenant(c.shopId, async (trx) => {
      const [a] = await trx('carrier_label_purchase_attempts').insert({ shop_id: c.shopId, lasyncro_order_id: c.orders[0], carrier_code: 'shippo',
        provider_api: 'shippo', state: 'intent', created_by: c.A.userId, label_scope: 'parcel' }).returning('id');
      return trx('carrier_label_attempt_parcels').insert({ shop_id: c.shopId, attempt_id: a.id, parcel_id: p1.id, lasyncro_order_id: c.orders[0] })
        .then(() => 'inserted', (e: any) => e.code);
    });
    expect(code).toBe('23505');
  });
});

// ── I13 — attempt-4 corrections (C01 bulk commitments, C02 default packaging, C03/C04 per-package labels) ─────
describe('I13 — commitment ingestion, default packaging, per-package labels', () => {
  it('I13a bulk order-sync pages record the customer delivery commitment; unknown orders are skipped; a pickup point is never bought as home delivery', async () => {
    const c = await packedParcelOrders([[2]], { commitments: false });
    const o = c.orders[0];
    const ext = (await withTenant(c.shopId, (trx) => trx('external_order_identity_map').where({ lasyncro_order_id: o }).first('external_order_id'))).external_order_id;
    const node = (code: string, methodType: string, at: string) => ({ id: `gid://shopify/Order/${ext}`, updatedAt: at,
      shippingLines: { edges: [{ node: { title: 'Pickup', code, source: 'shopify' } }], pageInfo: { hasNextPage: false } },
      fulfillmentOrders: { edges: [{ node: { deliveryMethod: { methodType, presentedName: 'Ombud' } } }], pageInfo: { hasNextPage: false } } });
    const out = await withTenant(c.shopId, (trx) => recordDeliveryCommitmentsFromOrderPage(trx, c.shopId, [
      { node: node('PN_OMBUD', 'PICKUP_POINT', '2026-12-05T10:00:00Z') }, { node: { id: 'gid://shopify/Order/999999999999', updatedAt: '2026-12-05T10:00:00Z' } }]));
    expect(out).toEqual({ recorded: 1, stale: 0, skipped: 1 });
    const row = await withTenant(c.shopId, (trx) => trx('order_delivery_commitments').where({ lasyncro_order_id: o }).first());
    expect(row).toMatchObject({ method_type: 'PICKUP_POINT', service_code: 'PN_OMBUD', source_kind: 'graphql_snapshot' });
    const res = await generate(c, o);
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('DELIVERY_PICKUP_POINT_UNSUPPORTED');
    expect(carrier.purchases).toBe(0);
    expect(snapshotFetches).toBe(0);
    // An older page never replaces the newer commitment.
    const old = await withTenant(c.shopId, (trx) => recordDeliveryCommitmentsFromOrderPage(trx, c.shopId, [{ node: node(S3_SERVICE_CODE, 'SHIPPING', '2026-12-01T10:00:00Z') }]));
    expect(old).toEqual({ recorded: 0, stale: 1, skipped: 0 });
  });

  it('I13b the default packaging applies to every package with no per-package decision; labels need no input', async () => {
    const c = await packedParcelOrders([[2, 1]], { useDefault: true });
    const parcels = await withTenant(c.shopId, (trx) => trx('pack_parcels').where({ lasyncro_order_id: c.orders[0] }).orderBy('sequence').select('packaging_profile_id'));
    expect(parcels.map((p: any) => p.packaging_profile_id)).toEqual([c.profileId, c.profileId]);
    expect((await generate(c, c.orders[0])).status).toBe(200);
    expect(carrier.inputs.map((i) => i.parcel.weightGrams)).toEqual([700, 400]);

    // C03: the label status lists every package with its stored label (opened by id, never by carrier URL).
    const st = await request(app).get(`/api/v1/wms/orders/${c.orders[0]}/label-purchase`).set(bearer(c.A.token));
    expect(st.status).toBe(200);
    expect(st.body.parcels).toHaveLength(2);
    expect(st.body.parcels.every((p: any) => p.label.status === 'existing' && p.label.tracking_number && p.shipment_tracking_id)).toBe(true);
    expect(new Set(st.body.parcels.map((p: any) => p.shipment_tracking_id)).size).toBe(2);
    expect(carrier.purchases).toBe(2); // reading status never buys
  });

  it('I13c a contextual "no box" for Package 1 overrides the default; the label then asks only for the missing size', async () => {
    const c = await packedParcelOrders([[1]], { useDefault: true, firstPackaging: null });
    const [p1] = await withTenant(c.shopId, (trx) => trx('pack_parcels').where({ lasyncro_order_id: c.orders[0] }).select('id', 'packaging_profile_id'));
    expect(p1.packaging_profile_id).toBeNull();
    const res = await generate(c, c.orders[0]);
    expect(res.body.error ?? res.body.code).toBe('LABEL_MEASUREMENTS_MISSING');
    expect(JSON.stringify(res.body)).toMatch(/dimensions/);
    expect(carrier.purchases).toBe(0);
  });

  it('I13d packaging whose max load is exceeded is not trusted for the size; nothing is bought', async () => {
    const c = await packedParcelOrders([[2]], { useDefault: true, maxLoadG: 500 }); // 100 + 2×300 = 700 g > 500 g
    const res = await generate(c, c.orders[0]);
    expect(res.body.error ?? res.body.code).toBe('LABEL_MEASUREMENTS_MISSING');
    expect(JSON.stringify(res.body)).toMatch(/packaging_unsuitable/);
    expect(carrier.purchases).toBe(0);
  });
});

// ── SF-SHIP-S4-CARRIER-INTEROPERABILITY-001 — purchasing authority and external labels (same harness) ──────────
describe('S4 — one purchasing authority, no provider switching, external labels', () => {
  const putRules = (c: Ctx, preferred: string | null) => request(app).put('/api/v1/wms/shipping-rules').set(bearer(c.fx.shop.ownerToken)).send({
    allow_provider_rules: false, unmapped_action: 'refuse', optimize: 'cheapest', preferred_provider: preferred,
    mappings: [{ match: { code: S3_SERVICE_CODE }, action: 'service', carrier_code: 'shippo', service_code: 'usps_priority' }] });
  const addSendcloud = (c: Ctx) => withTenant(c.shopId, (trx) => trx('shop_carrier_settings').insert({ shop_id: c.shopId, carrier_code: 'sendcloud',
    public_key: JSON.stringify(encrypt('pk')), private_key: JSON.stringify(encrypt('sk')), is_active: true }));

  it('S4-I1 two active carriers without a preference → refused, nothing bought; the explicit preference then buys with it', async () => {
    const c = await packedParcelOrders([[2]]);
    await addSendcloud(c);
    const amb = await generate(c, c.orders[0]);
    expect({ status: amb.status, error: amb.body.error, fix: amb.body.fix_in }).toEqual({ status: 422, error: 'LABEL_PROVIDER_AMBIGUOUS', fix: 'carrier_settings' });
    expect(carrier.purchases).toBe(0);
    expect(await attempts(c, c.orders[0])).toHaveLength(0);

    const saved = await putRules(c, 'shippo');
    expect(saved.status).toBe(200);
    const rules = await request(app).get('/api/v1/wms/shipping-rules').set(bearer(c.fx.shop.ownerToken));
    expect(rules.body.rules.preferred_provider).toBe('shippo');
    expect(rules.body.purchasing_authority).toEqual({ decision: 'authority', carrierCode: 'shippo', basis: 'preference' });
    expect(rules.body.shopify_shipping.status).toBe('unavailable');

    const ok = await generate(c, c.orders[0]);
    expect(ok.status).toBe(200);
    expect(carrier.purchases).toBe(1);
    expect((await attempts(c, c.orders[0])).map((a: any) => a.provider_api)).toEqual(['shippo']);
  });

  it('S4-I2 a preferred provider that cannot buy (Shopify Shipping / not connected) is refused, never substituted', async () => {
    const c = await packedParcelOrders([[2], [2]]);
    expect((await putRules(c, 'shopify_shipping')).status).toBe(200);
    const a = await generate(c, c.orders[0]);
    expect({ status: a.status, error: a.body.error }).toEqual({ status: 422, error: 'LABEL_PREFERRED_PROVIDER_UNAVAILABLE' });
    expect((await putRules(c, 'sendcloud')).status).toBe(200);
    const b = await generate(c, c.orders[1]);
    expect({ status: b.status, error: b.body.error }).toEqual({ status: 422, error: 'LABEL_PREFERRED_PROVIDER_UNAVAILABLE' });
    expect(carrier.purchases).toBe(0);
    expect((await putRules(c, 'postnord')).status).toBe(400);
  });

  it('S4-I3 after an uncertain purchase a preference change never switches provider: reconciled by the original provider only', async () => {
    const c = await packedParcelOrders([[2]]);
    carrier.outcome = async () => { throw new CarrierPurchaseError('timeout', 'uncertain'); };
    const first = await generate(c, c.orders[0]);
    expect(first.status).not.toBe(200);
    expect(carrier.purchases).toBe(1);
    await addSendcloud(c);
    expect((await putRules(c, 'sendcloud')).status).toBe(200);
    carrier.reconcile = async () => ({ status: 'found', result: label('TRK-RECON'), providerObjectId: 'tx_1' });
    const again = await generate(c, c.orders[0]);
    expect(again.status).toBe(200);
    expect(again.body.trackingNumber).toBe('TRK-RECON');
    expect(carrier.reconcileCalls).toBe(1);
    expect(carrier.purchases).toBe(1);
    expect((await attempts(c, c.orders[0])).map((x: any) => [x.provider_api, x.state])).toEqual([['shippo', 'purchased']]);
  });

  it('S4-I4 unexplained Shopify fulfillment evidence blocks purchase; an associated external label is then reused, never bought', async () => {
    const c = await packedParcelOrders([[2]]);
    const o = c.orders[0];
    await withTenant(c.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_line_shopify_fulfillments').insert({ shop_id: c.shopId, lasyncro_order_id: o, shopify_fulfillment_id: 'gid://shopify/Fulfillment/9001',
        external_line_item_id: 'gid://shopify/LineItem/1', lasyncro_line_item_id: null, quantity: 2, fulfillment_status: 'success',
        source_event_time: new Date(), source_domain_event_id: 1 });
    });
    const blocked = await generate(c, o);
    expect({ status: blocked.status, error: blocked.body.error }).toEqual({ status: 409, error: 'LABEL_EXTERNAL_FULFILLMENT_EVIDENCE' });
    expect(carrier.purchases).toBe(0);
    expect(await attempts(c, o)).toHaveLength(0);

    const [parcel] = await parcelsOf(c, o);
    const path = `/api/v1/wms/orders/${o}/parcels/${parcel.id}/external-label`;
    const denied = await request(app).post(path).set(bearer(c.A.token)).send({ tracking_number: 'SS123', carrier: 'PostNord', reason: 'Shopify Shipping' });
    expect(denied.status).toBe(403);
    const assoc = await request(app).post(path).set(bearer(c.fx.shop.ownerToken))
      .send({ tracking_number: 'SS123', carrier: 'PostNord', reason: 'Bought with Shopify Shipping', label_url: 'https://shopify.test/l.pdf' });
    expect({ status: assoc.status, external: assoc.body.external, tn: assoc.body.trackingNumber }).toEqual({ status: 201, external: true, tn: 'SS123' });
    const dup = await request(app).post(path).set(bearer(c.fx.shop.ownerToken)).send({ tracking_number: 'SS999', carrier: 'PostNord', reason: 'again' });
    expect(dup.status).toBe(409);

    const reuse = await generate(c, o);
    expect({ status: reuse.status, tn: reuse.body.trackingNumber, carrier: reuse.body.carrierCode }).toEqual({ status: 200, tn: 'SS123', carrier: 'external' });
    expect(carrier.purchases).toBe(0);
    expect((await attempts(c, o)).map((x: any) => [x.provider_api, x.state, x.label_scope])).toEqual([['external', 'purchased', 'parcel']]);

    // Retrieval/print: the merchant-entered link is handed back for the client to open; the server never fetches it.
    let fetched = 0;
    setFetchLabelDocumentForTests(async () => { fetched += 1; return Buffer.from('%PDF-'); });
    const docRes = await request(app).get(`/api/v1/wms/orders/${o}/labels/${reuse.body.shipmentTrackingId}/document`).set(bearer(c.A.token));
    expect({ status: docRes.status, error: docRes.body.error, url: docRes.body.label_url, fetched })
      .toEqual({ status: 409, error: 'LABEL_DOCUMENT_EXTERNAL', url: 'https://shopify.test/l.pdf', fetched: 0 });
  });
});

// ── SF-SHIP-S4 attempt 5 — native Shopify Shipping (mocked Admin GraphQL seam; nothing reaches Shopify) ─────────
describe('S4/5 — Shopify Shipping provider', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const ss = require('api-src/services/wms/carriers/shopifyShipping.carrier.service');
  const RESULT = 'gid://shopify/ShippingLabelPurchaseResult/777';
  const FO = 'gid://shopify/FulfillmentOrder/555';
  const shopify = { mutations: 0, probes: 0, scopes: ['read_orders', 'write_orders'], fos: [{ id: FO, status: 'OPEN' }],
    mutation: (async () => ({ data: { shippingLabelPurchase: { shippingLabelPurchaseResult: { id: RESULT, status: 'PENDING_PURCHASE' }, userErrors: [] } } })) as () => Promise<any>,
    status: 'PURCHASED' };
  const nodeOf = (status: string) => ({ data: { node: { id: RESULT, status, done: status !== 'PENDING_PURCHASE', errors: [],
    shippingLabels: status === 'PURCHASED' ? [{ id: 'gid://shopify/ShippingLabel/1', trackingInfo: { number: 'SSTRK1', company: 'USPS', url: 'https://t/SSTRK1' },
      shippingDocuments: [{ documentType: 'LABEL', format: 'PDF', url: 'https://labels.test/ss.pdf' }] }] : [] } } });
  const prevSS = process.env.SHOPIFY_SHIPPING_PURCHASE_ENABLED;
  beforeAll(() => { ss.setShopifyShippingPollForTests({ intervalMs: 1, deadlineMs: 20 }); process.env.SHOPIFY_SHIPPING_PURCHASE_ENABLED = 'true'; });
  afterAll(() => { ss.setShopifyShippingGraphqlForTests(null); ss.setShopifyShippingPollForTests(null);
    if (prevSS === undefined) delete process.env.SHOPIFY_SHIPPING_PURCHASE_ENABLED; else process.env.SHOPIFY_SHIPPING_PURCHASE_ENABLED = prevSS; });
  beforeEach(() => {
    Object.assign(shopify, { mutations: 0, probes: 0, scopes: ['read_orders', 'write_orders'], fos: [{ id: FO, status: 'OPEN' }], status: 'PURCHASED',
      mutation: async () => ({ data: { shippingLabelPurchase: { shippingLabelPurchaseResult: { id: RESULT, status: 'PENDING_PURCHASE' }, userErrors: [] } } }) });
    ss.setShopifyShippingGraphqlForTests(async (_shopId: number, query: string) => {
      if (/shippingLabelPurchase\s*\(/.test(query)) { shopify.mutations += 1; return shopify.mutation(); }
      if (/currentAppInstallation/.test(query)) { shopify.probes += 1; return { data: { currentAppInstallation: { accessScopes: shopify.scopes.map((handle) => ({ handle })) },
        order: { fulfillmentOrders: { nodes: shopify.fos.map((f) => ({ ...f, deliveryMethod: { methodType: 'SHIPPING' } })) } } } }; }
      return nodeOf(shopify.status);
    });
  });
  const rulesBody = (preferred: string | null, confirmed: boolean) => ({ allow_provider_rules: false, unmapped_action: 'refuse', optimize: 'cheapest',
    preferred_provider: preferred, shopify_shipping_confirmed: confirmed, mappings: [
      { match: { code: S3_SERVICE_CODE }, action: 'service', carrier_code: 'shopify_shipping', service_code: 'usps:usps_priority' },
      { match: { code: S3_SERVICE_CODE }, action: 'service', carrier_code: 'shippo', service_code: 'usps_priority' }] });
  const setup = async (c: Ctx, preferred: string | null = null, confirmed = true) => {
    const r = await request(app).put('/api/v1/wms/shipping-rules').set(bearer(c.fx.shop.ownerToken)).send(rulesBody(preferred, confirmed));
    expect(r.status).toBe(200);
  };

  it('S5-I1 confirmed + granted + one parcel + mapped rate → bought with Shopify Shipping; result id durable; reuse never re-buys', async () => {
    const c = await packedParcelOrders([[2]]);
    await setup(c);
    const res = await generate(c, c.orders[0]);
    expect({ status: res.status, tn: res.body.trackingNumber, carrier: res.body.carrierCode }).toEqual({ status: 200, tn: 'SSTRK1', carrier: 'shopify_shipping' });
    expect({ mutations: shopify.mutations, shippo: carrier.purchases }).toEqual({ mutations: 1, shippo: 0 });
    const [a] = await attempts(c, c.orders[0]);
    expect({ api: a.provider_api, state: a.state, obj: a.provider_object_id, rate: a.provider_rate_id }).toEqual({ api: 'shopify_shipping', state: 'purchased', obj: RESULT, rate: 'usps:usps_priority' });
    const again = await generate(c, c.orders[0]);
    expect({ status: again.status, tn: again.body.trackingNumber, mutations: shopify.mutations }).toEqual({ status: 200, tn: 'SSTRK1', mutations: 1 });
  });

  it('S5-I2 a two-parcel order is routed to the configured carrier before any Shopify purchase', async () => {
    const c = await packedParcelOrders([[1, 1]]);
    await setup(c);
    const res = await generate(c, c.orders[0]);
    expect(res.status).toBe(200);
    expect({ mutations: shopify.mutations, shippo: carrier.purchases }).toEqual({ mutations: 0, shippo: 2 });
    expect((await attempts(c, c.orders[0])).map((x: any) => x.provider_api)).toEqual(['shippo', 'shippo']);
  });

  it('S5-I3 lost response without a result id → manual reconciliation; never retried, never moved to the fallback carrier', async () => {
    const c = await packedParcelOrders([[2]]);
    await setup(c);
    shopify.mutation = async () => { throw new Error('socket hang up'); };
    const first = await generate(c, c.orders[0]);
    expect(first.status).not.toBe(200);
    const again = await generate(c, c.orders[0]);
    expect(again.status).not.toBe(200);
    expect({ mutations: shopify.mutations, shippo: carrier.purchases }).toEqual({ mutations: 1, shippo: 0 });
    const rows = await attempts(c, c.orders[0]);
    expect(rows.map((x: any) => [x.provider_api, x.state, x.provider_object_id])).toEqual([['shopify_shipping', 'manual_required', null]]);
  });

  it('S5-I4 PENDING at the deadline → uncertain with the result id; a later lookup records the label without a second purchase', async () => {
    const c = await packedParcelOrders([[2]]);
    await setup(c);
    shopify.status = 'PENDING_PURCHASE';
    const first = await generate(c, c.orders[0]);
    expect(first.status).not.toBe(200);
    expect((await attempts(c, c.orders[0]))[0]).toMatchObject({ state: 'uncertain', provider_object_id: RESULT });
    shopify.status = 'PURCHASED';
    const again = await generate(c, c.orders[0]);
    expect({ status: again.status, tn: again.body.trackingNumber }).toEqual({ status: 200, tn: 'SSTRK1' });
    expect({ mutations: shopify.mutations, shippo: carrier.purchases }).toEqual({ mutations: 1, shippo: 0 });
  });

  it('S5-I5 not confirmed / scope not granted → fallback; an explicit Shopify Shipping preference is refused instead', async () => {
    const c = await packedParcelOrders([[2], [2], [2]]);
    await setup(c, null, false);
    expect((await generate(c, c.orders[0])).status).toBe(200);
    expect({ probes: shopify.probes, mutations: shopify.mutations, shippo: carrier.purchases }).toEqual({ probes: 0, mutations: 0, shippo: 1 });
    await setup(c, null, true);
    shopify.scopes = ['read_orders'];
    expect((await generate(c, c.orders[1])).status).toBe(200);
    expect({ mutations: shopify.mutations, shippo: carrier.purchases }).toEqual({ mutations: 0, shippo: 2 });
    await setup(c, 'shopify_shipping', true);
    const refused = await generate(c, c.orders[2]);
    expect({ status: refused.status, error: refused.body.error }).toEqual({ status: 422, error: 'LABEL_PREFERRED_PROVIDER_UNAVAILABLE' });
    expect({ mutations: shopify.mutations, shippo: carrier.purchases }).toEqual({ mutations: 0, shippo: 2 });
  });

  it('S5-I6 provider switch off → no Shopify call, Carrier Settings fallback; explicit preference refused; existing attempt still reconciles', async () => {
    const c = await packedParcelOrders([[2], [2], [2]]);
    await setup(c, null, true);
    shopify.status = 'PENDING_PURCHASE';
    expect((await generate(c, c.orders[2])).status).not.toBe(200); // enabled: an uncertain Shopify attempt with its result id
    expect({ mutations: shopify.mutations }).toEqual({ mutations: 1 });
    process.env.SHOPIFY_SHIPPING_PURCHASE_ENABLED = 'false';
    try {
      const probesBefore = shopify.probes;
      expect((await generate(c, c.orders[0])).status).toBe(200);
      expect({ probes: shopify.probes - probesBefore, mutations: shopify.mutations, shippo: carrier.purchases }).toEqual({ probes: 0, mutations: 1, shippo: 1 });
      await setup(c, 'shopify_shipping', true);
      const refused = await generate(c, c.orders[1]);
      expect({ status: refused.status, error: refused.body.error }).toEqual({ status: 422, error: 'LABEL_PREFERRED_PROVIDER_UNAVAILABLE' });
      shopify.status = 'PURCHASED';
      const rec = await generate(c, c.orders[2]); // the existing uncertain attempt is reconciled, never re-bought or moved
      expect({ status: rec.status, tn: rec.body.trackingNumber, mutations: shopify.mutations, shippo: carrier.purchases }).toEqual({ status: 200, tn: 'SSTRK1', mutations: 1, shippo: 1 });
    } finally { process.env.SHOPIFY_SHIPPING_PURCHASE_ENABLED = 'true'; }
  });
});

// ── SF-SHIP-S4 attempt 10 — nShift Delivery through the real orchestrator (HTTP to api.unifaun.com mocked) ──────
describe('S4/6 — nShift Delivery provider', () => {
  const NS = 'https://api.unifaun.com/rs-extapi/v1';
  const PDF = Buffer.from('%PDF-1.4 nshift').toString('base64');
  const ns = { books: 0, lookups: 0, reprints: 0, book: (async () => ({ status: 201, body: [] as any })) as (body: any) => Promise<{ status: number; body: any }>, history: [] as any[], auth: [] as string[] };
  const shipmentOf = (orderNo: string) => ({ id: '5666306', orderNo, status: 'PRINTED', consolidated: false, parcels: [{ parcelNo: 'NS123SE' }] });
  let realFetch: typeof global.fetch;
  const prevNs = { on: process.env.NSHIFT_PURCHASE_ENABLED, test: process.env.NSHIFT_TEST_SHIPMENTS };
  beforeAll(() => { process.env.NSHIFT_PURCHASE_ENABLED = 'true'; delete process.env.NSHIFT_TEST_SHIPMENTS; });
  afterAll(() => {
    if (prevNs.on === undefined) delete process.env.NSHIFT_PURCHASE_ENABLED; else process.env.NSHIFT_PURCHASE_ENABLED = prevNs.on;
    if (prevNs.test === undefined) delete process.env.NSHIFT_TEST_SHIPMENTS; else process.env.NSHIFT_TEST_SHIPMENTS = prevNs.test;
  });
  beforeEach(() => {
    Object.assign(ns, { books: 0, lookups: 0, reprints: 0, history: [], auth: [] });
    ns.book = async (body: any) => ({ status: 201, body: [{ ...shipmentOf(body.shipment.orderNo), prints: [{ type: 'pdf', data: PDF }] }] });
    realFetch = global.fetch;
    global.fetch = (async (url: any, init: any = {}) => {
      const u = String(url);
      if (!u.startsWith(NS)) return realFetch(url, init);
      ns.auth.push(init.headers?.Authorization);
      const reply = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
      if (init.method === 'POST' && u.startsWith(`${NS}/shipments?`)) { ns.books += 1; const r = await ns.book(JSON.parse(init.body)); return reply(r.status, r.body); }
      if (u.startsWith(`${NS}/shipments-history?`)) { ns.lookups += 1; return reply(200, { page: 0, totalPages: 1, shipments: ns.history }); }
      if (init.method === 'POST' && /\/shipments\/[^/]+\/prints\?/.test(u)) { ns.reprints += 1; return reply(201, [{ type: 'pdf', data: PDF }]); }
      return reply(404, {});
    }) as typeof global.fetch;
  });
  afterEach(() => { global.fetch = realFetch; });
  const connect = async (c: Ctx) => {
    const put = await request(app).put('/api/v1/wms/carrier-settings').set(bearer(c.fx.shop.ownerToken))
      .send({ carrier_code: 'nshift', public_key: 'KEYID', private_key: 'SECRET' });
    expect(put.status).toBe(200);
    const rules = await request(app).put('/api/v1/wms/shipping-rules').set(bearer(c.fx.shop.ownerToken)).send({
      allow_provider_rules: false, unmapped_action: 'refuse', optimize: 'cheapest', preferred_provider: 'nshift',
      mappings: [{ match: { code: S3_SERVICE_CODE }, action: 'service', carrier_code: 'nshift', service_code: 'P15' }] });
    expect(rules.status).toBe(200);
  };

  it('NS-I1 connected + preferred + mapped service → booked once with nShift; label stored; reuse never re-books', async () => {
    const c = await packedParcelOrders([[2]]);
    await connect(c);
    const res = await generate(c, c.orders[0]);
    expect({ status: res.status, tn: res.body.trackingNumber, carrier: res.body.carrierCode }).toEqual({ status: 200, tn: 'NS123SE', carrier: 'nshift' });
    const [a] = await attempts(c, c.orders[0]);
    expect({ api: a.provider_api, state: a.state, rate: a.provider_rate_id }).toEqual({ api: 'nshift', state: 'purchased', rate: 'P15' });
    expect({ books: ns.books, shippo: carrier.purchases, auth: ns.auth[0] }).toEqual({ books: 1, shippo: 0, auth: 'Bearer KEYID-SECRET' });
    const again = await generate(c, c.orders[0]);
    expect({ status: again.status, tn: again.body.trackingNumber, books: ns.books }).toEqual({ status: 200, tn: 'NS123SE', books: 1 });
  });

  it('NS-I2 lost response → uncertain; the next request reconciles by orderNo (history + reprint) without booking again', async () => {
    const c = await packedParcelOrders([[2]]);
    await connect(c);
    ns.book = async () => { throw new Error('socket hang up'); };
    const first = await generate(c, c.orders[0]);
    expect(first.status).not.toBe(200);
    const [a] = await attempts(c, c.orders[0]);
    expect(a.state).toBe('uncertain');
    ns.history = [shipmentOf(String(a.id))]; // orderNo = the purchase-attempt id
    const again = await generate(c, c.orders[0]);
    expect({ status: again.status, tn: again.body.trackingNumber, books: ns.books, lookups: ns.lookups >= 1, reprints: ns.reprints })
      .toEqual({ status: 200, tn: 'NS123SE', books: 1, lookups: true, reprints: 1 });
    expect((await attempts(c, c.orders[0]))[0]).toMatchObject({ state: 'purchased', provider_object_id: '5666306' });
  });

  it('NS-I3 documented 422 validation refusal → definitive failure; nothing reconciled as bought; no other carrier used', async () => {
    const c = await packedParcelOrders([[2]]);
    await connect(c);
    ns.book = async () => ({ status: 422, body: [{ message: 'Not valid postal code', type: 'error' }] });
    const res = await generate(c, c.orders[0]);
    expect(res.status).not.toBe(200);
    expect((await attempts(c, c.orders[0]))[0]).toMatchObject({ state: 'failed_definitive', provider_api: 'nshift' });
    expect({ books: ns.books, lookups: ns.lookups, shippo: carrier.purchases }).toEqual({ books: 1, lookups: 0, shippo: 0 });
  });

  it('NS-I4 provider switch off → refused before any attempt or request, never moved to Shippo; an open attempt still reconciles', async () => {
    const c = await packedParcelOrders([[2], [2]]);
    await connect(c);
    ns.book = async () => { throw new Error('socket hang up'); };
    expect((await generate(c, c.orders[1])).status).not.toBe(200); // uncertain nShift attempt while enabled
    const [open] = await attempts(c, c.orders[1]);
    process.env.NSHIFT_PURCHASE_ENABLED = 'false';
    try {
      const off = await generate(c, c.orders[0]);
      expect({ status: off.status, error: off.body.error }).toEqual({ status: 422, error: 'LABEL_PROVIDER_NOT_ACTIVATED' });
      expect({ attempts: (await attempts(c, c.orders[0])).length, books: ns.books, shippo: carrier.purchases }).toEqual({ attempts: 0, books: 1, shippo: 0 });
      ns.history = [shipmentOf(String(open.id))];
      const rec = await generate(c, c.orders[1]);
      expect({ status: rec.status, tn: rec.body.trackingNumber, books: ns.books }).toEqual({ status: 200, tn: 'NS123SE', books: 1 });
    } finally { process.env.NSHIFT_PURCHASE_ENABLED = 'true'; }
  });

  it('NS-I5 test mode: booking sent with test=true, recorded as a test booking + test label; dispatch refused (no fulfillment)', async () => {
    const c = await packedParcelOrders([[2], [2]]);
    await connect(c);
    let sentTest: unknown = 'unset';
    ns.book = async (body: any) => { sentTest = body.shipment.test; return { status: 201, body: [{ ...shipmentOf(body.shipment.orderNo), prints: [{ type: 'pdf', data: PDF }] }] }; };
    process.env.NSHIFT_TEST_SHIPMENTS = 'true';
    try { expect((await generate(c, c.orders[0])).status).toBe(200); } finally { delete process.env.NSHIFT_TEST_SHIPMENTS; }
    expect(sentTest).toBe(true);
    const [a] = await attempts(c, c.orders[0]);
    const t = await withTenant(c.shopId, (trx) => trx('order_shipment_tracking').where({ id: a.shipment_tracking_id }).first('test_label'));
    expect({ booking: a.test_booking, label: t.test_label }).toEqual({ booking: true, label: true });
    const writebacksBefore = mockShopifyWriteback.mock.calls.length;
    const ship = await request(app).post(`/api/v1/wms/batch/${c.batchId}/ship`).set(bearer(c.fx.shop.ownerToken)).send({ lasyncro_order_id: c.orders[0] });
    expect({ status: ship.status, error: ship.body.error }).toEqual({ status: 409, error: 'TEST_LABEL_NOT_DISPATCHABLE' });
    expect(mockShopifyWriteback.mock.calls.length).toBe(writebacksBefore);
    // A commercial booking (test mode off) is recorded as such.
    sentTest = 'unset';
    expect((await generate(c, c.orders[1])).status).toBe(200);
    const [b] = await attempts(c, c.orders[1]);
    expect({ sent: sentTest, booking: b.test_booking }).toEqual({ sent: undefined, booking: false });
  });
});

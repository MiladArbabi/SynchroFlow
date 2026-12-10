/**
 * SF-PACK-UX-01 — automatic Pack completion and safe shipping-label timing. RED contract only.
 *
 * Real FT2 install, release, allocation-backed exact-LSU Pick, free-scan and
 * generate-label routes (provisioning reused from pack-quantity-identity.test.ts).
 * The carrier provider adapter is the only stub: shippoCarrierService.generateLabel
 * is replaced so no network call or paid label purchase can occur.
 *
 * Held / unauthorized / authorized-partial ceilings are already proven fail-closed
 * before any Pack write by pack-gate-1086.test.ts D–G and are not duplicated here.
 */
import crypto from 'crypto';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import db, { withTenant, systemQuery, runWithTenantContext } from '@lasyncro/backend-core/db.js';
import { seedFreshInstall } from 'api-src/scripts/seed_fresh_install';
import { processDomainEvent } from 'api-src/events/processDomainEvent';
import { issueTestToken } from '../../unit/helpers/auth';
import { rebuildInventoryProjectionForVariants } from 'api-src/services/inventory/rebuildInventoryProjection';
import { encrypt } from 'api-src/security/encryption.service';
import { shippoCarrierService } from 'api-src/services/wms/carriers/shippo.carrier.service';
import { makeLabelReady } from './label-intelligence-s3.fixture';


const app = createApp();
jest.setTimeout(180000);
// SF-PACK-B2-1-CARRIER-PURCHASE-GUARD-027: this suite exercises paid-purchase behaviour, so it enables the
// deployment switch (default OFF) for this file only and restores the previous value afterwards.
const GUARD_027_SWITCH = process.env.CARRIER_LABEL_PURCHASE_ENABLED;
beforeAll(() => { process.env.CARRIER_LABEL_PURCHASE_ENABLED = 'true'; });
afterAll(() => {
  if (GUARD_027_SWITCH === undefined) delete process.env.CARRIER_LABEL_PURCHASE_ENABLED;
  else process.env.CARRIER_LABEL_PURCHASE_ENABLED = GUARD_027_SWITCH;
});

beforeAll(() => {
  process.env.SHOPIFY_API_SECRET = process.env.SHOPIFY_API_SECRET || 'test_shopify_secret';
  process.env.SHOPIFY_API_KEY = process.env.SHOPIFY_API_KEY || 'test_shopify_key';
  process.env.API_URL = process.env.API_URL || 'https://api.test';
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret';
});

// Provider-boundary stub: never reaches Shippo. Delay widens the retry window
// so concurrent retries both observe "no label yet" if the route does not serialize.
let labelSpy: jest.SpyInstance;
beforeEach(() => {
  labelSpy = jest.spyOn(shippoCarrierService, 'generateLabel').mockImplementation(async () => {
    await new Promise((r) => setTimeout(r, 300));
    return {
      carrierCode: 'shippo', trackingNumber: `TRK-${crypto.randomUUID()}`,
      trackingUrl: 'https://tracking.test/fixture', labelUrl: 'https://labels.test/fixture.pdf',
      labelPdf: null, shippingCostExclVat: 5, shippingCostCurrency: 'USD',
      carrierZone: null, providerCarrierAccountId: null,
    };
  });
});
afterEach(() => labelSpy.mockRestore());
// Release the app knex pool (same precedent as problem-bin-quarantine.test.ts) so
// Jest exits on its own without --forceExit; assertions and fixtures are unchanged.
afterAll(async () => { await db.destroy(); });

// ── provisioning (same pattern as pack-quantity-identity.test.ts) ────────────

async function pumpEvents(shopId: number, afterId = 0): Promise<number> {
  const rows = await withTenant(shopId, (trx) =>
    trx('domain_events').where({ shop_id: shopId }).andWhere('id', '>', afterId)
      .orderBy('id', 'asc').select('id'));
  for (const row of rows) await runWithTenantContext(shopId, () => processDomainEvent(row.id));
  return rows.length > 0 ? Number(rows[rows.length - 1].id) : afterId;
}

async function provisionFt2Shop() {
  const shopDomain = `packux01-${crypto.randomUUID()}-${Date.now()}.myshopify.com`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const message = `shop=${shopDomain}&timestamp=${timestamp}`;
  const hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!).update(message).digest('hex');
  const install = await request(app).get('/api/v1/integrations/shopify/install')
    .query({ shop: shopDomain, timestamp, hmac }).redirects(0);
  expect(install.status).toBe(302);
  const lookup = await systemQuery(db.raw('SELECT public.resolve_auth_user_by_email(?) AS value',
    [`shopify-install+${shopDomain}@lasyncro.internal`]));
  const ghost = lookup.rows?.[0]?.value;
  expect(ghost).toBeTruthy();
  const shopId = ghost.shop_id as number;
  const userId = ghost.id as number;
  await seedFreshInstall(shopId);
  await withTenant(shopId, (trx) => trx('integrations').insert({
    shop_id: shopId, platform: 'shopify', platform_shop_name: shopDomain,
    sync_status: 'COMPLETED', updated_at: new Date(),
  }));
  let c = 0;
  c = await pumpEvents(shopId, c); c = await pumpEvents(shopId, c); c = await pumpEvents(shopId, c);
  const token = issueTestToken({ userId, shopId });
  const confirm = await request(app).post('/api/v1/lifecycle/ft2/confirm')
    .set('Authorization', `Bearer ${token}`).send({});
  expect(confirm.status).toBe(200);
  await pumpEvents(shopId);
  return { shopId, userId, token };
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

/** One FT2 order of `units` quantity, each unit exact-LSU picked from its own bin. */
async function fixture(units: number) {
  expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
  const tenant = await provisionFt2Shop();
  const { shopId } = tenant;
  const variant = await withTenant(shopId, trx => trx('variants')
    .where({ shop_id: shopId }).orderBy('sku').first('lasyncro_variant_id', 'lasyncro_product_id'));
  const variantId = variant.lasyncro_variant_id as string;
  const locations = Array.from({ length: units }, (_, i) => `PACK-UX-${shopId}-${i}`);
  await withTenant(shopId, async trx => {
    const wh = await trx('warehouses').where({ shop_id: shopId, is_default: true })
      .first('warehouse_id', 'root_location_code');
    await trx('warehouse_locations').insert(locations.map(location_code => ({
      shop_id: shopId, warehouse_id: wh.warehouse_id, location_code, type: 'bin',
      parent_location_code: wh.root_location_code, active: true, zone_type: 'pick',
    })));
    for (const location_code of locations) {
      await trx('inventory_movements').insert({
        lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(),
        shop_id: shopId, lasyncro_variant_id: variantId, movement_type: 'manual_adjustment',
        quantity_delta: 1, location_code, reference_type: 'fixture_physical_stock',
        reference_id: crypto.randomUUID(), platform: 'wms', occurred_at: new Date(),
        triggered_by: 'pack_ux_01_fixture',
      });
    }
    await rebuildInventoryProjectionForVariants(shopId, [variantId], trx, new Date());
  });

  const orderId = crypto.randomUUID();
  const lineItemId = crypto.randomUUID();
  const now = new Date();
  await withTenant(shopId, async trx => {
    await trx('orders').insert({
      lasyncro_order_id: orderId, shop_id: shopId, payment_state: 'paid', currency: 'USD',
      total_price: '100.00', subtotal_price: '100.00', total_tax: '0.00',
      shipping_name: 'Fixture Recipient', shipping_address1: '1 Fixture St',
      shipping_city: 'Testville', shipping_zip: '90210', shipping_country_code: 'US',
      // LABEL-SAFETY-CORRECTION-005 (D7): Shippo requires a recipient phone; it is now checked before any attempt.
      shipping_phone: '+15555550100',
      order_created_at: now, order_updated_at: now, created_at: now, updated_at: now,
    });
    await trx('external_order_identity_map').insert({
      lasyncro_order_id: orderId, shop_id: shopId, platform: 'shopify',
      external_order_id: String(Date.now()) + String(Math.floor(Math.random() * 1e6)).padStart(6, '0'),
    });
    await trx('order_line_items').insert({
      lasyncro_line_item_id: lineItemId, lasyncro_order_id: orderId,
      lasyncro_product_id: variant.lasyncro_product_id, lasyncro_variant_id: variantId,
      sku: null, title: 'PACK-UX-01 fixture line', quantity: units, unit_price: '10.00',
      line_total: (10 * units).toFixed(2), created_at: now, updated_at: now,
    });
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').insert({
      lasyncro_fulfillment_id: crypto.randomUUID(), lasyncro_order_id: orderId,
      status: 'pending', status_updated_at: now,
    });
  });

  const release = await request(app).post('/api/v1/wms/batch/release').set(auth(tenant.token))
    .send({ priority_order_ids: [orderId], exclusive: true });
  expect(release.status).toBe(201);
  const batchId = release.body.pick_batch_id as string;
  const claim = await request(app).post(`/api/v1/wms/batch/${batchId}/claim`).set(auth(tenant.token)).send({});
  expect(claim.status).toBe(200);
  const allocations = await withTenant(shopId, trx => trx('pick_reservation_allocations')
    .where({ shop_id: shopId, pick_batch_id: batchId, lasyncro_line_item_id: lineItemId })
    .orderBy('location_code').select('*'));
  expect(allocations).toHaveLength(units);

  const receiveJobId = await withTenant(shopId, async trx => {
    const [s] = await trx('suppliers').insert({ shop_id: shopId, name: `PACK-UX-01 ${crypto.randomUUID()}` }).returning('id');
    const [po] = await trx('purchase_orders').insert({ shop_id: shopId, supplier_id: s.id }).returning('id');
    const [job] = await trx('receive_jobs').insert({ shop_id: shopId, po_id: po.id }).returning('receive_job_id');
    return job.receive_job_id as string;
  });
  const unitIds: string[] = [];
  for (const [i, allocation] of allocations.entries()) {
    const unitId = `LSU-${crypto.randomBytes(4).toString('hex')}`;
    await withTenant(shopId, async trx => {
      const existing = await trx('receive_job_lines')
        .where({ shop_id: shopId, receive_job_id: receiveJobId, lasyncro_variant_id: variantId })
        .first('receive_job_line_id');
      const lineId = existing?.receive_job_line_id ?? (await trx('receive_job_lines').insert({
        shop_id: shopId, receive_job_id: receiveJobId, lasyncro_variant_id: variantId, quantity_expected: 10,
      }).returning('receive_job_line_id'))[0].receive_job_line_id;
      await trx('inventory_units').insert({
        shop_id: shopId, lasyncro_unit_id: unitId, lasyncro_variant_id: variantId,
        receive_job_line_id: lineId, receive_sequence: i + 1, status: 'stowed',
        current_location_code: allocation.location_code,
      });
    });
    unitIds.push(unitId);
    const pick = await request(app).post('/api/v1/wms/pick/scan').set(auth(tenant.token)).send({
      pick_batch_id: batchId, lasyncro_line_item_id: lineItemId, lasyncro_variant_id: variantId,
      reservation_allocation_id: allocation.allocation_id, location_code: allocation.location_code,
      quantity_confirmed: 1, lasyncro_unit_id: unitId, pick_claim_generation: claim.body.pick_claim_generation,
    });
    expect(pick.status).toBe(201);
  }
  const complete = await request(app).post(`/api/v1/wms/batch/${batchId}/pick-complete`)
    .set(auth(tenant.token)).send({ pick_claim_generation: claim.body.pick_claim_generation });
  expect(complete.status).toBe(200);

  // Carrier configured so an ungated label route would actually reach the (stubbed) provider.
  await withTenant(shopId, async trx => {
    await trx('shop_carrier_settings').insert({
      shop_id: shopId, carrier_code: 'shippo',
      api_token: JSON.stringify(encrypt('shippo-fixture-pack-ux-01')), is_active: true,
    });
    await trx('shop_sender_addresses').insert({
      shop_id: shopId, name: 'Sender Co', street1: '1 Sender Way', city: 'Senderton', state: 'NY',
      postal_code: '10001', country_code: 'US', phone: '+15555550101', is_default: true,
    });
  });
  return { ...tenant, batchId, orderId, lineItemId, variantId, unitIds };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const packSessions = new Map<string, string>();
const scan = async (f: Fixture, value: string, expected?: string, packSessionId?: string) => {
  const orderId = expected ?? f.orderId;
  const res = await request(app).post('/api/v1/wms/pack/free-scan').set(auth(f.token)).send({
    scanned_value: value, ...(expected ? { expected_lasyncro_order_id: expected } : {}),
    pack_session_id: packSessionId ?? packSessions.get(`${f.batchId}:${orderId}`),
  });
  if (res.status === 200 && res.body.pack_session?.id) packSessions.set(`${f.batchId}:${res.body.lasyncro_order_id}`, res.body.pack_session.id);
  return res;
};

const generateLabel = (f: Fixture) =>
  request(app).post(`/api/v1/wms/orders/${f.orderId}/generate-label`).set(auth(f.token))
    .send({ pick_batch_id: f.batchId });

async function state(f: Fixture) {
  return withTenant(f.shopId, async trx => ({
    orderStatus: await trx('order_warehouse_status').where({ lasyncro_order_id: f.orderId })
      .first('status', 'packed_at'),
    fulfillment: await trx('order_fulfillment_status').where({ lasyncro_order_id: f.orderId }).first('status'),
    batch: await trx('pick_batches').where({ shop_id: f.shopId, pick_batch_id: f.batchId })
      .first('status', 'units_packed'),
    packRows: Number((await trx('pack_scan_log')
      .where({ shop_id: f.shopId, pick_batch_id: f.batchId, status: 'confirmed' })
      .count<{ c: string }>('* as c').first())?.c ?? 0),
    labels: Number((await trx('order_shipment_tracking')
      .where({ shop_id: f.shopId, lasyncro_order_id: f.orderId })
      .count<{ c: string }>('* as c').first())?.c ?? 0),
  }));
}

describe('SF-PACK-UX-01 automatic Pack completion', () => {
  it('1 — single-unit order becomes packed on its final LSU scan, with no LSO scan and no Ship/fulfillment', async () => {
    const f = await fixture(1);
    const res = await scan(f, f.unitIds[0]);
    expect(res.status).toBe(200);
    const after = await state(f);
    expect({
      orderComplete: res.body.order_complete, orderStatus: after.orderStatus.status,
      packedAt: after.orderStatus.packed_at !== null, fulfillment: after.fulfillment.status,
      packRows: after.packRows, unitsPacked: after.batch.units_packed, labels: after.labels,
    }).toEqual({
      orderComplete: true, orderStatus: 'packed', packedAt: true, fulfillment: 'pending',
      packRows: 1, unitsPacked: 1, labels: 0,
    });
  });

  it('2 — multi-unit order stays packing until every unit is verified, then auto-packs without LSO', async () => {
    const f = await fixture(2);
    const first = await scan(f, f.unitIds[0]);
    const mid = await state(f);
    expect({ status: first.status, orderComplete: first.body.order_complete,
      orderStatus: mid.orderStatus.status, packedAt: mid.orderStatus.packed_at })
      .toEqual({ status: 200, orderComplete: false, orderStatus: 'packing', packedAt: null });

    const last = await scan(f, f.unitIds[1], f.orderId);
    const after = await state(f);
    expect({ status: last.status, orderComplete: last.body.order_complete,
      orderStatus: after.orderStatus.status, packedAt: after.orderStatus.packed_at !== null,
      fulfillment: after.fulfillment.status, packRows: after.packRows })
      .toEqual({ status: 200, orderComplete: true, orderStatus: 'packed', packedAt: true,
        fulfillment: 'pending', packRows: 2 });
  });

  it('3 — duplicate final LSU after auto-completion refuses without quantity change or repeated completion', async () => {
    const f = await fixture(1);
    await scan(f, f.unitIds[0]);
    const completed = await state(f);
    expect(completed.orderStatus.status).toBe('packed');
    const dup = await scan(f, f.unitIds[0], f.orderId);
    const after = await state(f);
    expect(dup.status).toBeGreaterThanOrEqual(400);
    expect(dup.status).toBeLessThan(500);
    expect(after).toEqual(completed);
  });
});

describe('SF-PACK-UX-01 shipping-label timing', () => {
  it('4 — label purchase is refused before final verification and never reaches the carrier', async () => {
    const f = await fixture(2);
    await scan(f, f.unitIds[0]);
    const res = await generateLabel(f);
    const after = await state(f);
    expect({ status: res.status, providerCalls: labelSpy.mock.calls.length, labels: after.labels })
      .toEqual({ status: 409, providerCalls: 0, labels: 0 });
  });

  it('5 — concurrent label retries after final verification purchase exactly one paid label', async () => {
    const f = await fixture(1);
    // Precondition is contents verification (existing signal), so this case isolates
    // retry idempotency rather than re-failing on the auto-complete contract above.
    const verified = await scan(f, f.unitIds[0]);
    expect(verified.body.order_complete).toBe(true);
    await makeLabelReady(f.shopId, f.userId, [f.orderId]); // S3: commitment + rule + parcel measurement
    const [a, b] = await Promise.all([generateLabel(f), generateLabel(f)]);
    const after = await state(f);
    expect({ statuses: [a.status, b.status].sort(), providerCalls: labelSpy.mock.calls.length,
      labels: after.labels, fulfillment: after.fulfillment.status })
      .toEqual({ statuses: [200, 200], providerCalls: 1, labels: 1, fulfillment: 'pending' });
  });
});

// ── CORRECTION-03 / B1 — partial approval granted AFTER the Pack claim ─────────

/**
 * One batch with two orders on one variant, every physical unit an exact LSU:
 *   healthy  H — 1 unit, picked in full.
 *   affected A — 3 ordered, 2 LSUs picked, 1 reported item_missing at Pick.
 * Pack is claimed BEFORE any decision exists, so only H enters 'packing' and A
 * keeps its pre-Pack warehouse status while awaiting the owner. This is the
 * ordinary order of events: the decision request notifies the owner that the
 * packer is already waiting.
 */
async function lateApprovalFixture() {
  expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
  const tenant = await provisionFt2Shop();
  const { shopId } = tenant;
  const variant = await withTenant(shopId, trx => trx('variants')
    .where({ shop_id: shopId }).orderBy('sku').first('lasyncro_variant_id', 'lasyncro_product_id'));
  const variantId = variant.lasyncro_variant_id as string;
  const locations = Array.from({ length: 4 }, (_, i) => `PACK-UX-B1-${shopId}-${i}`);
  await withTenant(shopId, async trx => {
    const wh = await trx('warehouses').where({ shop_id: shopId, is_default: true })
      .first('warehouse_id', 'root_location_code');
    await trx('warehouse_locations').insert(locations.map(location_code => ({
      shop_id: shopId, warehouse_id: wh.warehouse_id, location_code, type: 'bin',
      parent_location_code: wh.root_location_code, active: true, zone_type: 'pick',
    })));
    for (const location_code of locations) {
      await trx('inventory_movements').insert({
        lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(),
        shop_id: shopId, lasyncro_variant_id: variantId, movement_type: 'manual_adjustment',
        quantity_delta: 1, location_code, reference_type: 'fixture_physical_stock',
        reference_id: crypto.randomUUID(), platform: 'wms', occurred_at: new Date(),
        triggered_by: 'pack_ux_01_c03_fixture',
      });
    }
    await rebuildInventoryProjectionForVariants(shopId, [variantId], trx, new Date());
  });

  const seedOrder = async (quantity: number) => {
    const orderId = crypto.randomUUID();
    const lineItemId = crypto.randomUUID();
    const now = new Date();
    await withTenant(shopId, async trx => {
      await trx('orders').insert({
        lasyncro_order_id: orderId, shop_id: shopId, payment_state: 'paid', currency: 'USD',
        total_price: '100.00', subtotal_price: '100.00', total_tax: '0.00',
        shipping_name: 'Fixture Recipient', shipping_address1: '1 Fixture St',
        shipping_city: 'Testville', shipping_zip: '90210', shipping_country_code: 'US',
        order_created_at: now, order_updated_at: now, created_at: now, updated_at: now,
      });
      await trx('external_order_identity_map').insert({
        lasyncro_order_id: orderId, shop_id: shopId, platform: 'shopify',
        external_order_id: String(Date.now()) + String(Math.floor(Math.random() * 1e6)).padStart(6, '0'),
      });
      await trx('order_line_items').insert({
        lasyncro_line_item_id: lineItemId, lasyncro_order_id: orderId,
        lasyncro_product_id: variant.lasyncro_product_id, lasyncro_variant_id: variantId,
        sku: null, title: 'PACK-UX-01 C03 fixture line', quantity, unit_price: '10.00',
        line_total: (10 * quantity).toFixed(2), created_at: now, updated_at: now,
      });
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_fulfillment_status').insert({
        lasyncro_fulfillment_id: crypto.randomUUID(), lasyncro_order_id: orderId,
        status: 'pending', status_updated_at: now,
      });
    });
    return { orderId, lineItemId };
  };
  const healthy = await seedOrder(1);
  const affected = await seedOrder(3);

  const release = await request(app).post('/api/v1/wms/batch/release').set(auth(tenant.token))
    .send({ priority_order_ids: [healthy.orderId, affected.orderId], exclusive: true });
  expect({ status: release.status, orders: release.body.order_count }).toEqual({ status: 201, orders: 2 });
  const batchId = release.body.pick_batch_id as string;
  const claim = await request(app).post(`/api/v1/wms/batch/${batchId}/claim`).set(auth(tenant.token)).send({});
  expect(claim.status).toBe(200);
  const generation = claim.body.pick_claim_generation;
  const allocations = await withTenant(shopId, trx => trx('pick_reservation_allocations')
    .where({ shop_id: shopId, pick_batch_id: batchId }).orderBy('location_code').select('*'));
  const allocsFor = (lineItemId: string) =>
    allocations.filter((a: any) => a.lasyncro_line_item_id === lineItemId);
  expect({ healthy: allocsFor(healthy.lineItemId).length, affected: allocsFor(affected.lineItemId).length })
    .toEqual({ healthy: 1, affected: 3 });

  const receiveJobId = await withTenant(shopId, async trx => {
    const [s] = await trx('suppliers').insert({ shop_id: shopId, name: `PACK-UX-01 C03 ${crypto.randomUUID()}` }).returning('id');
    const [po] = await trx('purchase_orders').insert({ shop_id: shopId, supplier_id: s.id }).returning('id');
    const [job] = await trx('receive_jobs').insert({ shop_id: shopId, po_id: po.id }).returning('receive_job_id');
    return job.receive_job_id as string;
  });
  const receiveLineId = await withTenant(shopId, async trx => (await trx('receive_job_lines').insert({
    shop_id: shopId, receive_job_id: receiveJobId, lasyncro_variant_id: variantId, quantity_expected: 10,
  }).returning('receive_job_line_id'))[0].receive_job_line_id);
  let sequence = 0;
  const pickExactUnit = async (lineItemId: string, allocation: any) => {
    const unitId = `LSU-${crypto.randomBytes(4).toString('hex')}`;
    sequence += 1;
    await withTenant(shopId, trx => trx('inventory_units').insert({
      shop_id: shopId, lasyncro_unit_id: unitId, lasyncro_variant_id: variantId,
      receive_job_line_id: receiveLineId, receive_sequence: sequence, status: 'stowed',
      current_location_code: allocation.location_code,
    }));
    const pick = await request(app).post('/api/v1/wms/pick/scan').set(auth(tenant.token)).send({
      pick_batch_id: batchId, lasyncro_line_item_id: lineItemId, lasyncro_variant_id: variantId,
      reservation_allocation_id: allocation.allocation_id, location_code: allocation.location_code,
      quantity_confirmed: 1, lasyncro_unit_id: unitId, pick_claim_generation: generation,
    });
    expect(pick.status).toBe(201);
    return unitId;
  };
  const healthyUnit = await pickExactUnit(healthy.lineItemId, allocsFor(healthy.lineItemId)[0]);
  const [aAlloc0, aAlloc1, aMissing] = allocsFor(affected.lineItemId);
  const affectedUnits = [
    await pickExactUnit(affected.lineItemId, aAlloc0),
    await pickExactUnit(affected.lineItemId, aAlloc1),
  ];
  const missing = await request(app).post(`/api/v1/wms/batch/${batchId}/exception`).set(auth(tenant.token)).send({
    lasyncro_line_item_id: affected.lineItemId, lasyncro_variant_id: variantId,
    reservation_allocation_id: aMissing.allocation_id, location_code: aMissing.location_code,
    exception_type: 'item_missing', stage: 'pick', quantity_required: 1, quantity_found: 0,
    device_event_id: crypto.randomUUID(), notes: 'SF-PACK-UX-01 C03 one unit missing',
    pick_claim_generation: generation,
  });
  expect({ status: missing.status, body: missing.body })
    .toMatchObject({ status: 201, body: { pick_exception_id: expect.any(String) } });
  const pickComplete = await request(app).post(`/api/v1/wms/batch/${batchId}/pick-complete`)
    .set(auth(tenant.token)).send({ pick_claim_generation: generation });
  expect(pickComplete.status).toBe(200);

  return { ...tenant, batchId, variantId, healthy: { ...healthy, unitId: healthyUnit },
    affected: { ...affected, unitIds: affectedUnits } };
}

async function lateApprovalState(f: Awaited<ReturnType<typeof lateApprovalFixture>>) {
  return withTenant(f.shopId, async trx => {
    const ows = await trx('order_warehouse_status')
      .whereIn('lasyncro_order_id', [f.healthy.orderId, f.affected.orderId])
      .select('lasyncro_order_id', 'status', 'packed_at');
    const fulfillment = await trx('order_fulfillment_status')
      .whereIn('lasyncro_order_id', [f.healthy.orderId, f.affected.orderId])
      .select('lasyncro_order_id', 'status');
    const byOrder = (rows: any[], id: string) => rows.find(r => r.lasyncro_order_id === id);
    return {
      healthy: { ows: byOrder(ows, f.healthy.orderId), fulfillment: byOrder(fulfillment, f.healthy.orderId)?.status },
      affected: { ows: byOrder(ows, f.affected.orderId), fulfillment: byOrder(fulfillment, f.affected.orderId)?.status },
      batch: await trx('pick_batches').where({ shop_id: f.shopId, pick_batch_id: f.batchId })
        .first('status', 'units_packed', 'pack_completed_at'),
      affectedPackScans: await trx('pack_scan_log')
        .where({ shop_id: f.shopId, pick_batch_id: f.batchId, lasyncro_order_id: f.affected.orderId })
        .orderBy('scanned_at').select('lasyncro_unit_id', 'quantity_confirmed', 'status'),
      labels: Number((await trx('order_shipment_tracking').where({ shop_id: f.shopId })
        .count<{ c: string }>('* as c').first())?.c ?? 0),
    };
  });
}

describe('SF-PACK-UX-01 CORRECTION-03 — partial approval after Pack claim', () => {
  it('6 — order approved for partial shipment after the claim auto-packs on its last eligible LSU and completes the batch', async () => {
    const f = await lateApprovalFixture();

    // Retargeted (r6 B2-S1; the batch claim is retired; DECISION-ACCESS-CORRECTION-001):
    // each order is opened on its own. H starts Pack work; A, still awaiting a
    // decision, opens as a decision-only session and is NOT moved into packing.
    const openOrder = (orderId: string) => request(app)
      .post(`/api/v1/wms/batch/${f.batchId}/pack/orders/${orderId}/open`).set(auth(f.token)).send({});
    const openH = await openOrder(f.healthy.orderId);
    const openA = await openOrder(f.affected.orderId);
    expect({ h: openH.status, a: openA.status, aDecisionOnly: openA.body.decision_only })
      .toEqual({ h: 200, a: 200, aDecisionOnly: true });
    const claimed = await lateApprovalState(f);
    expect({ h: claimed.healthy.ows.status, a: claimed.affected.ows.status })
      .toEqual({ h: 'packing', a: 'picked' });

    // Owner approves partial shipment through the authorized decision path.
    const raised = await request(app).post('/api/v1/wms/pack/decision-request').set(auth(f.token)).send({
      pick_batch_id: f.batchId, lasyncro_order_id: f.affected.orderId,
      lasyncro_line_item_id: f.affected.lineItemId, exception_type: 'item_missing', question: 'ship_partial',
      pack_session_id: openA.body.pack_session.id,
    });
    expect(raised.status).toBe(201);
    const resolved = await request(app)
      .post(`/api/v1/wms/pack/decision-request/${raised.body.request.id}/resolve`).set(auth(f.token))
      .send({ status: 'approved', partial_shipment: true, note: 'SF-PACK-UX-01 C03 ship what was picked' });
    expect({ status: resolved.status, request: resolved.body.request })
      .toMatchObject({ status: 200, request: { status: 'approved', partial_shipment: true } });

    // Healthy order packs on its own LSU; the batch stays open for A.
    const h = await scan(f as any, f.healthy.unitId, undefined, openH.body.pack_session.id);
    expect({ status: h.status, packed: h.body.order_packed, batchComplete: h.body.batch_complete })
      .toEqual({ status: 200, packed: true, batchComplete: false });

    // Every eligible A unit is scanned individually by its own LSU.
    const a1 = await scan(f as any, f.affected.unitIds[0], f.affected.orderId, openA.body.pack_session.id);
    expect({ status: a1.status, complete: a1.body.order_complete, packed: a1.body.order_packed })
      .toEqual({ status: 200, complete: false, packed: false });
    const a2 = await scan(f as any, f.affected.unitIds[1], f.affected.orderId, openA.body.pack_session.id);
    const after = await lateApprovalState(f);

    expect({
      response: { status: a2.status, complete: a2.body.order_complete, packed: a2.body.order_packed,
        batchComplete: a2.body.batch_complete },
      affected: { status: after.affected.ows.status, packedAt: after.affected.ows.packed_at !== null,
        fulfillment: after.affected.fulfillment },
      healthy: { status: after.healthy.ows.status, fulfillment: after.healthy.fulfillment },
      batch: { status: after.batch.status, completedAt: after.batch.pack_completed_at !== null,
        unitsPacked: after.batch.units_packed },
      // Exactly the two physically picked LSUs; the missing unit is never fabricated.
      affectedPackScans: after.affectedPackScans,
      labels: after.labels,
    }).toEqual({
      response: { status: 200, complete: true, packed: true, batchComplete: true },
      affected: { status: 'packed', packedAt: true, fulfillment: 'pending' },
      healthy: { status: 'packed', fulfillment: 'pending' },
      batch: { status: 'pack_complete', completedAt: true, unitsPacked: 3 },
      affectedPackScans: [
        { lasyncro_unit_id: f.affected.unitIds[0], quantity_confirmed: 1, status: 'confirmed' },
        { lasyncro_unit_id: f.affected.unitIds[1], quantity_confirmed: 1, status: 'confirmed' },
      ],
      labels: 0,
    });
  });
});

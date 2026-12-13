/**
 * SF-PACK-INTEGRATION-F10 — Pack line identity (product + variant).
 * Real FT2 install, release, allocation-backed Pick, then the two audited
 * Pack line reads:
 *   - POST /batch/:b/pack/orders/:o/open  → buildPackOrderContext
 *   - POST /pack/free-scan                → httpPackFreeScan (unit_resolved)
 * Proves: catalog product title replaces the order-line title, variant_title
 * comes from the variant record, catalog joins are tenant-scoped (another
 * tenant's product never leaks; the order-line title is the fallback), and
 * line cardinality / quantities / ids are unchanged.
 * Fresh tenants per run on a disposable DB; no shared fixtures are touched.
 */
import crypto from 'crypto';
import request from 'supertest';
import { createApp } from 'api-src/bootstrap/express';
import db, { withTenant, systemQuery, runWithTenantContext } from '@lasyncro/backend-core/db.js';
import { seedFreshInstall } from 'api-src/scripts/seed_fresh_install';
import { processDomainEvent } from 'api-src/events/processDomainEvent';
import { issueTestToken } from '../../unit/helpers/auth';
import { rebuildInventoryProjectionForVariants } from 'api-src/services/inventory/rebuildInventoryProjection';

const app = createApp();
jest.setTimeout(240000);

beforeAll(() => {
  process.env.SHOPIFY_API_SECRET = process.env.SHOPIFY_API_SECRET || 'test_shopify_secret';
  process.env.SHOPIFY_API_KEY = process.env.SHOPIFY_API_KEY || 'test_shopify_key';
  process.env.API_URL = process.env.API_URL || 'https://api.test';
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret';
});

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function pumpEvents(shopId: number, afterId = 0): Promise<number> {
  const rows = await withTenant(shopId, (trx) =>
    trx('domain_events').where({ shop_id: shopId }).andWhere('id', '>', afterId).orderBy('id', 'asc').select('id'));
  for (const row of rows) await runWithTenantContext(shopId, () => processDomainEvent(row.id));
  return rows.length > 0 ? Number(rows[rows.length - 1].id) : afterId;
}

async function provisionFt2Shop(label: string) {
  const shopDomain = `packf10-${label}-${Date.now()}.myshopify.com`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const params = { shop: shopDomain, timestamp };
  const message = Object.keys(params).sort().map((k) => `${k}=${params[k as keyof typeof params]}`).join('&');
  const hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!).update(message).digest('hex');
  const install = await request(app).get('/api/v1/integrations/shopify/install').query({ ...params, hmac }).redirects(0);
  expect(install.status).toBe(302);
  const lookup = await systemQuery(db.raw('SELECT public.resolve_auth_user_by_email(?) AS value',
    [`shopify-install+${shopDomain}@lasyncro.internal`]));
  const ghost = lookup.rows?.[0]?.value;
  const shopId = ghost.shop_id as number;
  const userId = ghost.id as number;
  await seedFreshInstall(shopId);
  await withTenant(shopId, (trx) => trx('integrations').insert({
    shop_id: shopId, platform: 'shopify', platform_shop_name: shopDomain, sync_status: 'COMPLETED', updated_at: new Date(),
  }));
  let c = 0;
  c = await pumpEvents(shopId, c); c = await pumpEvents(shopId, c); await pumpEvents(shopId, c);
  const token = issueTestToken({ userId, shopId });
  const confirm = await request(app).post('/api/v1/lifecycle/ft2/confirm').set(auth(token)).send({});
  expect(confirm.status).toBe(200);
  await pumpEvents(shopId);
  return { shopId, userId, token };
}

type Shop = Awaited<ReturnType<typeof provisionFt2Shop>>;

async function catalog(shopId: number) {
  return withTenant(shopId, (trx) => trx('variants as v')
    .join('products as p', 'p.lasyncro_product_id', 'v.lasyncro_product_id')
    .where('v.shop_id', shopId)
    .select('v.lasyncro_variant_id', 'v.lasyncro_product_id', 'v.sku', 'v.title as variant_title', 'p.title as product_title'));
}

interface LineSpec { key: string; variantId: string; productId: string; quantity: number; title: string }

async function fixture() {
  expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
  const A = await provisionFt2Shop(`a-${crypto.randomUUID().slice(0, 8)}`);
  const B = await provisionFt2Shop(`b-${crypto.randomUUID().slice(0, 8)}`);
  const catA = await catalog(A.shopId);
  const catB = await catalog(B.shopId);
  const mcs = catA.find((v) => v.sku === 'MCS-001')!;
  const wbe = catA.find((v) => v.sku === 'WBE-003')!;
  const foreignProduct = catB.find((v) => v.sku === 'CWB-002')!; // tenant B's catalog row

  // Multi-variant product: add a second, SKU-less variant under A's sweater.
  const largeId = crypto.randomUUID();
  await withTenant(A.shopId, async (trx) => {
    const template = await trx('variants').where({ lasyncro_variant_id: mcs.lasyncro_variant_id }).first();
    await trx('variants').insert({
      ...template, lasyncro_variant_id: largeId, sku: null, title: 'Large', barcode: null, lasyncro_barcode: null,
      created_at: new Date(), updated_at: new Date(),
    });
    // S8.4 D05: explicit display barcodes — a real product barcode, a nullable one (Large above) and an
    // LSU-shaped value that the vetted display rule must suppress.
    await trx('variants').where({ shop_id: A.shopId, lasyncro_variant_id: mcs.lasyncro_variant_id }).update({ barcode: '4006381333931' });
    await trx('variants').where({ shop_id: A.shopId, lasyncro_variant_id: wbe.lasyncro_variant_id }).update({ barcode: 'LSU-NOTAPRODUCT' });
  });

  const lines: LineSpec[] = [
    // Ingestion stored the variant title as the line title (the audited defect).
    { key: 'mcs_default', variantId: mcs.lasyncro_variant_id, productId: mcs.lasyncro_product_id, quantity: 2, title: 'Default Title' },
    // Same product, other variant, missing SKU.
    { key: 'mcs_large', variantId: largeId, productId: mcs.lasyncro_product_id, quantity: 1, title: 'Default Title' },
    // Second line on the same variant → shared SKU across lines.
    { key: 'mcs_shared', variantId: mcs.lasyncro_variant_id, productId: mcs.lasyncro_product_id, quantity: 1, title: 'Default Title' },
    // Product reference outside tenant A's catalog → must fall back to the line title, never B's product.
    { key: 'foreign_catalog', variantId: wbe.lasyncro_variant_id, productId: foreignProduct.lasyncro_product_id, quantity: 1, title: 'Fallback line title' },
  ];

  // Stock: one unit per bin so every allocation is quantity one and LSU-pickable.
  const perVariant = new Map<string, number>();
  for (const l of lines) perVariant.set(l.variantId, (perVariant.get(l.variantId) ?? 0) + l.quantity);
  await withTenant(A.shopId, async (trx) => {
    const wh = await trx('warehouses').where({ shop_id: A.shopId, is_default: true }).first('warehouse_id', 'root_location_code');
    let n = 0;
    for (const [variantId, qty] of perVariant) {
      for (let i = 0; i < qty; i += 1) {
        const location_code = `F10-${A.shopId}-${n += 1}`;
        await trx('warehouse_locations').insert({ shop_id: A.shopId, warehouse_id: wh.warehouse_id, location_code,
          type: 'bin', parent_location_code: wh.root_location_code, active: true, zone_type: 'pick' });
        await trx('inventory_movements').insert({
          lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(),
          shop_id: A.shopId, lasyncro_variant_id: variantId, movement_type: 'manual_adjustment', quantity_delta: 1,
          location_code, reference_type: 'fixture_physical_stock', reference_id: crypto.randomUUID(),
          platform: 'wms', occurred_at: new Date(), triggered_by: 'pack_f10_fixture',
        });
      }
    }
    await rebuildInventoryProjectionForVariants(A.shopId, [...perVariant.keys()], trx, new Date());
  });

  // Order.
  const orderId = crypto.randomUUID();
  const lineIds = Object.fromEntries(lines.map((l) => [l.key, crypto.randomUUID()])) as Record<string, string>;
  const now = new Date();
  await withTenant(A.shopId, async (trx) => {
    await trx('orders').insert({ lasyncro_order_id: orderId, shop_id: A.shopId, payment_state: 'paid', currency: 'USD',
      total_price: '50.00', subtotal_price: '50.00', total_tax: '0.00', order_created_at: now, order_updated_at: now,
      created_at: now, updated_at: now });
    await trx('external_order_identity_map').insert({ lasyncro_order_id: orderId, shop_id: A.shopId, platform: 'shopify',
      external_order_id: String(Date.now()) + String(Math.floor(Math.random() * 1e6)).padStart(6, '0') });
    for (const l of lines) {
      await trx('order_line_items').insert({ lasyncro_line_item_id: lineIds[l.key], lasyncro_order_id: orderId,
        lasyncro_product_id: l.productId, lasyncro_variant_id: l.variantId, sku: null, title: l.title,
        quantity: l.quantity, unit_price: '10.00', line_total: (10 * l.quantity).toFixed(2), created_at: now, updated_at: now });
    }
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').insert({ lasyncro_fulfillment_id: crypto.randomUUID(), lasyncro_order_id: orderId,
      status: 'pending', status_updated_at: now });
  });

  // Release → claim → pick every allocation with an exact LSU → complete.
  const release = await request(app).post('/api/v1/wms/batch/release').set(auth(A.token))
    .send({ priority_order_ids: [orderId], exclusive: true });
  expect({ status: release.status, body: release.body }).toMatchObject({ status: 201, body: { order_count: 1 } });
  const batchId = release.body.pick_batch_id as string;
  const claim = await request(app).post(`/api/v1/wms/batch/${batchId}/claim`).set(auth(A.token)).send({});
  expect(claim.status).toBe(200);
  const allocations = await withTenant(A.shopId, (trx) => trx('pick_reservation_allocations')
    .where({ shop_id: A.shopId, pick_batch_id: batchId }).orderBy('location_code').select('*'));
  expect(allocations.reduce((s, a) => s + Number(a.quantity), 0)).toBe(5);
  const receiveJobId = await withTenant(A.shopId, async (trx) => {
    const [supplier] = await trx('suppliers').insert({ shop_id: A.shopId, name: `F10 supplier ${crypto.randomUUID()}` }).returning('id');
    const [po] = await trx('purchase_orders').insert({ shop_id: A.shopId, supplier_id: supplier.id }).returning('id');
    const [job] = await trx('receive_jobs').insert({ shop_id: A.shopId, po_id: po.id }).returning('receive_job_id');
    return job.receive_job_id as string;
  });
  const unitByLine: Record<string, string> = {};
  for (const [i, a] of allocations.entries()) {
    expect(Number(a.quantity)).toBe(1);
    const unitId = `LSU-${crypto.randomBytes(4).toString('hex')}`;
    await withTenant(A.shopId, async (trx) => {
      const existing = await trx('receive_job_lines').where({ shop_id: A.shopId, receive_job_id: receiveJobId,
        lasyncro_variant_id: a.lasyncro_variant_id }).first('receive_job_line_id');
      const rjl = existing?.receive_job_line_id ?? (await trx('receive_job_lines').insert({ shop_id: A.shopId,
        receive_job_id: receiveJobId, lasyncro_variant_id: a.lasyncro_variant_id, quantity_expected: 10 })
        .returning('receive_job_line_id'))[0].receive_job_line_id;
      await trx('inventory_units').insert({ shop_id: A.shopId, lasyncro_unit_id: unitId, lasyncro_variant_id: a.lasyncro_variant_id,
        receive_job_line_id: rjl, receive_sequence: i + 1, status: 'stowed', current_location_code: a.location_code });
    });
    const pick = await request(app).post('/api/v1/wms/pick/scan').set(auth(A.token)).send({
      pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
      reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: 1,
      lasyncro_unit_id: unitId, pick_claim_generation: claim.body.pick_claim_generation,
    });
    expect({ status: pick.status, body: pick.body }).toMatchObject({ status: 201 });
    unitByLine[a.lasyncro_line_item_id] ??= unitId;
  }
  const complete = await request(app).post(`/api/v1/wms/batch/${batchId}/pick-complete`).set(auth(A.token))
    .send({ pick_claim_generation: claim.body.pick_claim_generation });
  expect(complete.status).toBe(200);
  return { A, B, batchId, orderId, lineIds, lines, unitByLine, foreignTitle: foreignProduct.product_title as string };
}

const identity = (items: any[]) => [...items]
  .sort((x, y) => String(x.lasyncro_line_item_id).localeCompare(String(y.lasyncro_line_item_id)))
  .map((l) => ({ id: l.lasyncro_line_item_id, variant: l.lasyncro_variant_id, quantity: Number(l.quantity),
    product_title: l.product_title, variant_title: l.variant_title, sku: l.sku, barcode: l.barcode }));

function expected(f: Awaited<ReturnType<typeof fixture>>) {
  const byKey: Record<string, { product_title: string; variant_title: string | null; sku: string | null; barcode: string | null }> = {
    mcs_default: { product_title: 'Merino Crew Sweater', variant_title: 'Default Title', sku: 'MCS-001', barcode: '4006381333931' },
    mcs_large: { product_title: 'Merino Crew Sweater', variant_title: 'Large', sku: null, barcode: null },
    mcs_shared: { product_title: 'Merino Crew Sweater', variant_title: 'Default Title', sku: 'MCS-001', barcode: '4006381333931' },
    foreign_catalog: { product_title: 'Fallback line title', variant_title: 'Default Title', sku: 'WBE-003', barcode: null },
  };
  return identity(f.lines.map((l) => ({ lasyncro_line_item_id: f.lineIds[l.key], lasyncro_variant_id: l.variantId,
    quantity: l.quantity, ...byKey[l.key] })));
}

let f: Awaited<ReturnType<typeof fixture>>;
let packSessionId: string | undefined;
beforeAll(async () => { f = await fixture(); });

it('open (buildPackOrderContext) — catalog product + variant identity, tenant-scoped, cardinality preserved', async () => {
  const opened = await request(app).post(`/api/v1/wms/batch/${f.batchId}/pack/orders/${f.orderId}/open`)
    .set(auth(f.A.token)).send({});
  expect(opened.status).toBe(200);
  packSessionId = opened.body.pack_session?.id;
  console.info('[PACK_F10_OPEN]', JSON.stringify(identity(opened.body.line_items)));
  expect(opened.body.line_items).toHaveLength(4);
  expect(identity(opened.body.line_items)).toEqual(expected(f));
  expect(JSON.stringify(opened.body)).not.toContain(f.foreignTitle);
  for (const l of opened.body.line_items) expect(l.packed_quantity).toBe(0);
});

it('free-scan (httpPackFreeScan) — same identity on unit_resolved; progress counts only the scanned line', async () => {
  const largeLine = f.lineIds.mcs_large;
  const unit = f.unitByLine[largeLine];
  const res = await request(app).post('/api/v1/wms/pack/free-scan').set(auth(f.A.token)).send({
    scanned_value: unit, expected_lasyncro_order_id: f.orderId, pack_session_id: packSessionId,
  });
  console.info('[PACK_F10_FREE_SCAN]', JSON.stringify({ status: res.status, type: res.body.type,
    variant: res.body.variant, lines: res.body.line_items && identity(res.body.line_items) }));
  expect({ status: res.status, type: res.body.type }).toEqual({ status: 200, type: 'unit_resolved' });
  expect(res.body.line_items).toHaveLength(4);
  expect(identity(res.body.line_items)).toEqual(expected(f));
  expect(res.body.variant).toMatchObject({ variant_title: 'Large', sku: null });
  const packed = Object.fromEntries(res.body.line_items.map((l: any) => [l.lasyncro_line_item_id, l.packed_quantity]));
  expect(packed).toEqual({ [f.lineIds.mcs_default]: 0, [largeLine]: 1, [f.lineIds.mcs_shared]: 0, [f.lineIds.foreign_catalog]: 0 });
});

it('tenant B cannot read tenant A identity through the Pack open route', async () => {
  const res = await request(app).post(`/api/v1/wms/batch/${f.batchId}/pack/orders/${f.orderId}/open`)
    .set(auth(f.B.token)).send({});
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(JSON.stringify(res.body)).not.toContain('Merino Crew Sweater');
});

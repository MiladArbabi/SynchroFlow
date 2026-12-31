/**
 * SF-PACK-B2-1-SHIPMENT-INTEGRITY-HARDENING (owner decisions F1–F4).
 *
 *   F1  A shipment moves ONLY this order's packed custody units (pick lineage / active settlement) to 'shipped'.
 *       Units of the same variant owned by other orders, stowed stock and the aggregate inventory_unit_status
 *       table are never touched.
 *   F2  order_line_item_warehouse_status is physical-only: Shopify fulfillment never marks it shipped. Picking
 *       refuses units LaSyncro already removed on Shopify evidence; cancellation returns picked units that are
 *       still physically in the warehouse.
 *   F3  Every LaSyncro-created Shopify fulfillment id is a durable echo identity (0240); uncertain outcomes block
 *       further automatic attempts and are never re-sent; database guards enforce the attempt lifecycle.
 *   F4  Shipment confirmation locks the warehouse order: concurrent manual/manual and manual/carrier
 *       confirmations produce one transition and one writeback; retries are idempotent no-ops.
 *
 * Disposable DB only. Shopify is mocked at the module boundary (writeback) and at the GraphQL client (F3).
 */
import crypto from 'crypto';
import request from 'supertest';
import knexFactory from 'knex';
import { retireResolvedAlerts } from 'api-src/services/alerts/operationalAlertLifecycle';
import { runShopifyPrivacyRecoveryCycle } from 'api-src/api/shopify/shopifyPrivacy.service';
import type { Knex } from 'knex';
import db, { withTenant, runWithTenantContext, systemQuery } from '@lasyncro/backend-core/db.js';
import { app, claim, complete, fixture, pumpEvents } from './pick-assign-sf-01.fixture';
import { confirmShipmentFromCarrierHandoff } from 'api-src/services/wms/shipConfirmation.service';
import { handleOrdersCancelled } from 'api-src/projection/handlers/orders.cancelled';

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
beforeAll(() => { process.env.SHOPIFY_WEBHOOK_SECRET = savedWebhookSecret || 'sf035-test-webhook-secret'; });
beforeEach(() => { mockWriteback.mockClear(); mockShopifyRequest.mockReset(); });
afterAll(async () => {
  if (savedWebhookSecret === undefined) delete process.env.SHOPIFY_WEBHOOK_SECRET; else process.env.SHOPIFY_WEBHOOK_SECRET = savedWebhookSecret;
  await db.destroy();
});

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const record = (name: string, v: unknown) => console.log(`[SF035] ${name} ${JSON.stringify(v)}`);
const settle = () => new Promise((r) => setTimeout(r, 400));
let seq = 0;
const shopifyId = () => Number(`${Date.now() % 1_000_000_000}${String(++seq).padStart(3, '0')}`);

/** The Shopify Location the fixture warehouse is mapped to; these fulfilments ship from it. */
const LOCATION = 7001;
async function shop() {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  const shopDomain = (await withTenant(shopId, (trx) => trx('integrations').where({ shop_id: shopId, platform: 'shopify' }).first('platform_shop_name'))).platform_shop_name;
  await withTenant(shopId, async (trx) => {
    if (!(await trx('shopify_app_installations').where({ shop_domain: shopDomain }).first('shop_id'))) {
      await trx('shopify_app_installations').insert({ shop_id: shopId, shop_domain: shopDomain, scopes: 'read_orders' });
    }
    await trx('warehouses').where({ shop_id: shopId }).update({ external_location_id: String(LOCATION) });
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

async function release(s: S, o: O) {
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(s.fx.shop.ownerToken)).send({ priority_order_ids: [o.orderId], exclusive: true });
  expect(rel.status).toBe(201);
  const batchId = rel.body.pick_batch_id as string;
  const allocs = await withTenant(s.shopId, (trx) => trx('pick_reservation_allocations').where({ shop_id: s.shopId, pick_batch_id: batchId }).select('*'));
  return { batchId, allocs };
}

async function pick(s: S, batchId: string, allocs: any[]) {
  const gen = (await claim(s.fx.C.token, batchId)).body.pick_claim_generation;
  for (const a of allocs) {
    const res = await request(app).post('/api/v1/wms/pick/scan').set(bearer(s.fx.C.token)).send({
      pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
      reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: Number(a.quantity),
      pick_claim_generation: gen,
    });
    if (res.status !== 201) throw new Error(`pick scan ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return gen as string;
}

async function pack(s: S, batchId: string, o: O, gen: string) {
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
}

async function pickAndPack(s: S, o: O) {
  const { batchId, allocs } = await release(s, o);
  const gen = await pick(s, batchId, allocs);
  await pack(s, batchId, o, gen);
  return batchId;
}

async function fulfill(s: S, o: O, f: { id: number; status?: string; topic?: string; lines: Array<{ i: number; q: number }> }) {
  const lastEventId = Number((await withTenant(s.shopId, (trx) => trx('domain_events').where({ shop_id: s.shopId }).max<{ m: string }>('id as m').first()))?.m ?? 0);
  const iso = new Date().toISOString();
  const rawBody = JSON.stringify({
    id: f.id, order_id: Number(o.externalOrderId), status: f.status ?? 'success', created_at: iso, updated_at: iso, location_id: LOCATION,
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

const manualShip = (s: S, batchId: string, o: O) =>
  request(app).post(`/api/v1/wms/batch/${batchId}/ship`).set(bearer(s.fx.shop.ownerToken)).send({ lasyncro_order_id: o.orderId });
const carrierShip = (s: S, o: O) => withTenant(s.shopId, (trx) => confirmShipmentFromCarrierHandoff(trx, {
  lasyncroOrderId: o.orderId, shopId: s.shopId, partialShipment: false, shippedAt: new Date(),
}));

const ledgerSum = (s: S, variantId: string) => withTenant(s.shopId, async (trx) =>
  Number((await trx('inventory_movements').where({ shop_id: s.shopId, lasyncro_variant_id: variantId }).sum<{ q: string }>('quantity_delta as q').first())?.q ?? 0));
const removals = (s: S, o: O) => withTenant(s.shopId, async (trx) =>
  Number((await trx('inventory_movements').where({ shop_id: s.shopId, movement_type: 'fulfillment_removal' })
    .whereIn('lasyncro_variant_id', o.lines.map((l) => l.variant.lasyncro_variant_id)).count<{ n: string }>('* as n').first())?.n ?? 0));
const lineStatuses = (s: S, o: O) => withTenant(s.shopId, async (trx) =>
  Promise.all(o.lines.map(async (l) => (await trx('order_line_item_warehouse_status').where({ lasyncro_line_item_id: l.lineId }).first('status'))?.status ?? null)));
const warehouseOf = (s: S, o: O) => withTenant(s.shopId, async (trx) =>
  (await trx('order_warehouse_status').where({ lasyncro_order_id: o.orderId }).first('status', 'status_updated_at')));

/** Receive lineage for synthetic LSUs (inventory_units.receive_job_line_id is NOT NULL). */
async function seedStowedUnits(s: S, variantId: string, locationCode: string, count: number): Promise<string[]> {
  return withTenant(s.shopId, async (trx) => {
    const [supplier] = await trx('suppliers').insert({ shop_id: s.shopId, name: `SF035 supplier ${crypto.randomUUID()}` }).returning('id');
    const [po] = await trx('purchase_orders').insert({ shop_id: s.shopId, supplier_id: supplier.id }).returning('id');
    const [job] = await trx('receive_jobs').insert({ shop_id: s.shopId, po_id: po.id }).returning('receive_job_id');
    const [line] = await trx('receive_job_lines').insert({ shop_id: s.shopId, receive_job_id: job.receive_job_id, lasyncro_variant_id: variantId, quantity_expected: count })
      .returning('receive_job_line_id');
    const ids: string[] = [];
    for (let i = 1; i <= count; i++) {
      const unitId = `LSU-${crypto.randomBytes(4).toString('hex')}`;
      await trx('inventory_units').insert({
        shop_id: s.shopId, lasyncro_unit_id: unitId, lasyncro_variant_id: variantId,
        receive_job_line_id: line.receive_job_line_id, receive_sequence: i, status: 'stowed', current_location_code: locationCode,
      });
      ids.push(unitId);
    }
    return ids;
  });
}

/** Units in an order's pick custody (lineage ∪ active settlement ∪ legacy single unit id). */
const custodyOf = (s: S, o: O) => withTenant(s.shopId, async (trx) => {
  const r = await trx.raw(`
    WITH sc AS (SELECT psl.scan_id, psl.shop_id, psl.lasyncro_unit_id FROM pick_scan_log psl
                JOIN order_line_items oli ON oli.lasyncro_line_item_id = psl.lasyncro_line_item_id
                WHERE psl.shop_id = ? AND oli.lasyncro_order_id = ? AND psl.status = 'confirmed')
    SELECT pul.lasyncro_unit_id AS u FROM sc JOIN pick_scan_unit_lineage pul ON pul.scan_id = sc.scan_id AND pul.shop_id = sc.shop_id
    UNION SELECT pus.lasyncro_unit_id FROM sc JOIN pick_scan_unit_settlement pus ON pus.scan_id = sc.scan_id AND pus.shop_id = sc.shop_id WHERE pus.released_at IS NULL
    UNION SELECT lasyncro_unit_id FROM sc WHERE lasyncro_unit_id IS NOT NULL`, [s.shopId, o.orderId]);
  return (r.rows as Array<{ u: string }>).map((x) => x.u).sort();
});
const unitStatuses = (s: S, ids: string[]) => withTenant(s.shopId, async (trx) =>
  Object.fromEntries((await trx('inventory_units').where({ shop_id: s.shopId }).whereIn('lasyncro_unit_id', ids).select('lasyncro_unit_id', 'status'))
    .map((r: any) => [r.lasyncro_unit_id, r.status])));

function cancelOrder(s: S, o: O) {
  const cancelledAt = new Date();
  return runWithTenantContext(s.shopId, () => db.transaction(async (trx: Knex.Transaction) => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx.raw(`SET LOCAL "app.current_tenant" = '${Number(s.shopId)}'`);
    await handleOrdersCancelled({
      domainEvent: { shop_id: s.shopId, event_type: 'orders/cancelled', event_payload: { id: o.externalOrderId, cancelled_at: cancelledAt.toISOString() } },
      domain_event_id: 0, canonicalEventTime: cancelledAt, trx,
    } as any);
  }));
}

describe('035 F1 — unit shipment is order-scoped', () => {
  it('two orders sharing a variant: shipping one moves only its own packed custody units; others and the aggregate table are untouched', async () => {
    const s = await shop();
    const variantId = s.fx.variants[0].lasyncro_variant_id;
    const a = await order(s, [{ v: 0, q: 2 }]); const b = await order(s, [{ v: 0, q: 2 }]);
    const ra = await release(s, a); const rb = await release(s, b);
    const locations = [...new Set([...ra.allocs, ...rb.allocs].map((x: any) => String(x.location_code)))];
    const seeded: string[] = [];
    for (const loc of locations) seeded.push(...await seedStowedUnits(s, variantId, loc, 5));
    await withTenant(s.shopId, (trx) => trx('inventory_unit_status')
      .insert(locations.map((loc) => ({ shop_id: s.shopId, lasyncro_variant_id: variantId, location_code: loc, status: 'stowed' }))).onConflict(['shop_id', 'lasyncro_variant_id', 'location_code']).ignore());
    const aggregate = () => withTenant(s.shopId, (trx) => trx('inventory_unit_status').where({ shop_id: s.shopId, lasyncro_variant_id: variantId })
      .orderBy('location_code').select('location_code', 'status', 'status_updated_at'));

    // Real LSU custody: each allocation is picked by scanning distinct stowed units at its location, then each unit
    // is packed by its label (a unit scanned at Pick is LSU-required at Pack).
    const unitsAt = await withTenant(s.shopId, (trx) => trx('inventory_units').where({ shop_id: s.shopId, lasyncro_variant_id: variantId, status: 'stowed' })
      .whereIn('lasyncro_unit_id', seeded).select('lasyncro_unit_id', 'current_location_code'));
    const used = new Set<string>();
    const take = (loc: string, n: number) => {
      const ids = unitsAt.filter((u: any) => u.current_location_code === loc && !used.has(u.lasyncro_unit_id)).slice(0, n).map((u: any) => u.lasyncro_unit_id);
      ids.forEach((id: string) => used.add(id));
      expect(ids).toHaveLength(n);
      return ids;
    };
    const pickAndPackLsu = async (o: O, r: { batchId: string; allocs: any[] }) => {
      const gen = (await claim(s.fx.C.token, r.batchId)).body.pick_claim_generation;
      const scanned: string[] = [];
      for (const al of r.allocs) {
        const ids = take(String(al.location_code), Number(al.quantity));
        const res = await request(app).post('/api/v1/wms/pick/scan').set(bearer(s.fx.C.token)).send({
          pick_batch_id: r.batchId, lasyncro_line_item_id: al.lasyncro_line_item_id, lasyncro_variant_id: al.lasyncro_variant_id,
          reservation_allocation_id: al.allocation_id, location_code: al.location_code, quantity_confirmed: Number(al.quantity),
          lasyncro_unit_ids: ids, pick_claim_generation: gen,
        });
        if (res.status !== 201) throw new Error(`pick scan ${res.status}: ${JSON.stringify(res.body)}`);
        scanned.push(...ids);
      }
      expect((await complete(s.fx.C.token, r.batchId, gen)).status).toBe(200);
      const opened = await request(app).post(`/api/v1/wms/batch/${r.batchId}/pack/orders/${o.orderId}/open`).set(bearer(s.fx.A.token)).send({});
      expect(opened.status).toBe(200);
      for (const unitId of scanned) {
        // Exact LSU packing goes through free-scan (a unit label is never a generic product barcode).
        const scan = await request(app).post('/api/v1/wms/pack/free-scan').set(bearer(s.fx.A.token)).send({
          scanned_value: unitId, expected_lasyncro_order_id: o.orderId, pack_session_id: opened.body.pack_session.id,
        });
        if (![200, 201].includes(scan.status)) throw new Error(`pack scan ${scan.status}: ${JSON.stringify(scan.body)}`);
      }
      return scanned.sort();
    };
    const scannedA = await pickAndPackLsu(a, ra);
    const scannedB = await pickAndPackLsu(b, rb);
    expect((await warehouseOf(s, a)).status).toBe('packed');
    const custodyA = await custodyOf(s, a); const custodyB = await custodyOf(s, b);
    expect(custodyA).toEqual(scannedA); expect(custodyB).toEqual(scannedB);
    const others = seeded.filter((id) => !custodyA.includes(id) && !custodyB.includes(id));
    const before = { a: await unitStatuses(s, custodyA), b: await unitStatuses(s, custodyB), others: await unitStatuses(s, others), aggregate: await aggregate(), ledger: await ledgerSum(s, variantId) };

    expect((await manualShip(s, ra.batchId, a)).status).toBe(200);
    await settle();
    const after = { a: await unitStatuses(s, custodyA), b: await unitStatuses(s, custodyB), others: await unitStatuses(s, others), aggregate: await aggregate(), ledger: await ledgerSum(s, variantId) };
    record('F1', { custodyA, custodyB, before, after });

    expect(custodyA).toHaveLength(2); expect(custodyB).toHaveLength(2);
    expect(custodyA.filter((id) => custodyB.includes(id))).toEqual([]);
    expect(Object.values(before.a)).toEqual(['packed', 'packed']);
    expect(Object.values(after.a)).toEqual(['shipped', 'shipped']);
    expect(after.b).toEqual(before.b); expect(Object.values(after.b)).toEqual(['packed', 'packed']);
    expect(after.others).toEqual(before.others);
    expect(Object.values(after.others).every((st) => st === 'stowed')).toBe(true);
    expect(after.aggregate).toEqual(before.aggregate);
    expect(after.ledger).toBe(before.ledger); // shipment never writes stock movements
  });
});

/**
 * F5 — Pick never writes the (shop, variant, location) aggregate inventory_unit_status row: it has no order or
 * unit ownership, so no Pick can prove the write affects only its own units. Custody stays unit-level.
 */
describe('035 F5 — Pick aggregate safety', () => {
  const PAST = new Date('2026-01-01T00:00:00.000Z');
  async function sharedSetup(qa: number, qb: number) {
    const s = await shop();
    const variantId = s.fx.variants[0].lasyncro_variant_id;
    const a = await order(s, [{ v: 0, q: qa }]); const b = await order(s, [{ v: 0, q: qb }]);
    const ra = await release(s, a); const rb = await release(s, b);
    const locsA = new Set(ra.allocs.map((x: any) => String(x.location_code)));
    const shared = [...new Set(rb.allocs.map((x: any) => String(x.location_code)))].filter((l) => locsA.has(l));
    expect(shared.length).toBeGreaterThan(0); // shared variant AND shared location across two orders
    const locations = [...new Set([...ra.allocs, ...rb.allocs].map((x: any) => String(x.location_code)))];
    const seeded: string[] = [];
    for (const loc of locations) seeded.push(...await seedStowedUnits(s, variantId, loc, 5));
    await withTenant(s.shopId, (trx) => trx('inventory_unit_status').insert(locations.map((loc) => ({
      shop_id: s.shopId, lasyncro_variant_id: variantId, location_code: loc, status: 'stowed', status_updated_at: PAST, created_at: PAST, updated_at: PAST,
    }))).onConflict(['shop_id', 'lasyncro_variant_id', 'location_code']).merge(['status', 'status_updated_at', 'updated_at']));
    const aggregate = () => withTenant(s.shopId, (trx) => trx('inventory_unit_status').where({ shop_id: s.shopId, lasyncro_variant_id: variantId })
      .orderBy('location_code').select('location_code', 'status', 'status_updated_at', 'updated_at'));
    const unitsAt = await withTenant(s.shopId, (trx) => trx('inventory_units').where({ shop_id: s.shopId, lasyncro_variant_id: variantId, status: 'stowed' })
      .whereIn('lasyncro_unit_id', seeded).select('lasyncro_unit_id', 'current_location_code'));
    const used = new Set<string>();
    const take = (loc: string, n: number) => {
      const ids = unitsAt.filter((u: any) => u.current_location_code === loc && !used.has(u.lasyncro_unit_id)).slice(0, n).map((u: any) => u.lasyncro_unit_id);
      ids.forEach((id: string) => used.add(id)); expect(ids).toHaveLength(n); return ids;
    };
    const scanBody = (r: { batchId: string }, al: any, ids: string[], gen: string) => ({
      pick_batch_id: r.batchId, lasyncro_line_item_id: al.lasyncro_line_item_id, lasyncro_variant_id: al.lasyncro_variant_id,
      reservation_allocation_id: al.allocation_id, location_code: al.location_code, quantity_confirmed: Number(al.quantity),
      lasyncro_unit_ids: ids, pick_claim_generation: gen,
    });
    const pickRemovals = () => withTenant(s.shopId, async (trx) =>
      trx('inventory_movements').where({ shop_id: s.shopId, lasyncro_variant_id: variantId, movement_type: 'pick_removal' })
        .select(trx.raw('count(*)::int AS n'), trx.raw('COALESCE(SUM(quantity_delta), 0)::int AS q')).first());
    return { s, variantId, a, b, ra, rb, seeded, aggregate, take, scanBody, pickRemovals };
  }

  it('shared variant + shared location + multiple orders: pick, replay, partial pick and cancellation never touch the aggregate or other orders\' units', async () => {
    const { s, variantId, a, b, ra, rb, seeded, aggregate, take, scanBody, pickRemovals } = await sharedSetup(2, 2);
    const seed = await aggregate();
    expect(seed.every((r: any) => r.status === 'stowed')).toBe(true);
    const ledger0 = await ledgerSum(s, variantId);

    // Order A: full LSU pick.
    const genA = (await claim(s.fx.C.token, ra.batchId)).body.pick_claim_generation;
    const firstBody = scanBody(ra, ra.allocs[0], take(String(ra.allocs[0].location_code), Number(ra.allocs[0].quantity)), genA);
    expect((await request(app).post('/api/v1/wms/pick/scan').set(bearer(s.fx.C.token)).send(firstBody)).status).toBe(201);
    for (const al of ra.allocs.slice(1)) {
      const res = await request(app).post('/api/v1/wms/pick/scan').set(bearer(s.fx.C.token)).send(scanBody(ra, al, take(String(al.location_code), Number(al.quantity)), genA));
      expect(res.status).toBe(201);
    }
    const custodyA = await custodyOf(s, a);
    const othersAfterA = seeded.filter((id) => !custodyA.includes(id));
    const afterPickA = { aggregate: await aggregate(), a: await unitStatuses(s, custodyA), others: await unitStatuses(s, othersAfterA), removals: await pickRemovals(), ledger: await ledgerSum(s, variantId) };
    expect(custodyA).toHaveLength(2);
    expect(afterPickA.aggregate).toEqual(seed);
    expect(Object.values(afterPickA.a)).toEqual(['picked', 'picked']);
    expect(Object.values(afterPickA.others).every((st) => st === 'stowed')).toBe(true);
    // Physical removal is exactly A's 2 units (one pick_removal per allocation); the total ledger also carries
    // reservation-release movements, so it only has to move.
    expect(afterPickA.removals).toEqual({ n: ra.allocs.length, q: -2 });
    expect(afterPickA.ledger).toBeLessThan(ledger0);

    // Idempotency: an exact replay writes nothing new anywhere.
    const replay = await request(app).post('/api/v1/wms/pick/scan').set(bearer(s.fx.C.token)).send(firstBody);
    const afterReplay = { aggregate: await aggregate(), custodyA: await custodyOf(s, a), a: await unitStatuses(s, custodyA), others: await unitStatuses(s, othersAfterA), removals: await pickRemovals(), ledger: await ledgerSum(s, variantId) };
    expect(afterReplay).toEqual({ ...afterPickA, custodyA });

    // Stowed-based location suggestion still sees the shared bin while the other order's stock sits there.
    const { suggestStowLocation } = await import('api-src/services/wms/locationSuggestion.service');
    const suggested = await withTenant(s.shopId, (trx) => suggestStowLocation(trx, { shopId: s.shopId, lasyncroVariantId: variantId }));
    expect(seed.map((r: any) => r.location_code)).toContain(suggested);

    // Order B: partial (short) pick at the shared location.
    const genB = (await claim(s.fx.C.token, rb.batchId)).body.pick_claim_generation;
    const bAl = rb.allocs[0];
    const short = await request(app).post(`/api/v1/wms/batch/${rb.batchId}/exception`).set(bearer(s.fx.C.token)).send({
      lasyncro_line_item_id: bAl.lasyncro_line_item_id, lasyncro_variant_id: bAl.lasyncro_variant_id, reservation_allocation_id: bAl.allocation_id,
      location_code: bAl.location_code, exception_type: 'short_pick', stage: 'pick', quantity_required: Number(bAl.quantity), quantity_found: 1,
      lasyncro_unit_ids: take(String(bAl.location_code), 1), device_event_id: crypto.randomUUID(), pick_claim_generation: genB,
    });
    const custodyB = await custodyOf(s, b);
    const afterShortB = { status: short.status, aggregate: await aggregate(), a: await unitStatuses(s, custodyA), custodyB };
    record('F5-pick', { replay: { status: replay.status, code: replay.body?.code }, afterPickA, afterShortB, suggested });
    expect(short.status).toBeLessThan(300);
    expect(custodyB).toHaveLength(1); // partial: 1 of 2 found
    expect(afterShortB.aggregate).toEqual(seed);
    expect(afterShortB.a).toEqual(afterPickA.a);
    expect(custodyB.filter((id) => custodyA.includes(id))).toEqual([]);

    // Cancellation of A unwinds only A's units; B's custody and the aggregate are untouched.
    await withTenant(s.shopId, (trx) => trx('shop_wms_settings')
      .insert({ shop_id: s.shopId, bootstrap_model: 'reconcile_opening_expectation_v2', problem_bin_location: String(ra.allocs[0].location_code) })
      .onConflict('shop_id').merge(['problem_bin_location']));
    const bBefore = await unitStatuses(s, custodyB);
    await cancelOrder(s, a);
    const afterCancel = { aggregate: await aggregate(), a: await unitStatuses(s, custodyA), b: await unitStatuses(s, custodyB), lines: await lineStatuses(s, a), custodyA: await custodyOf(s, a) };
    record('F5-cancel', afterCancel);
    expect(afterCancel.aggregate).toEqual(seed);
    // Unwind releases reservations and holds A's units for a return-to-stock decision (problem bin); unit
    // status is not rewritten by cancellation. A's line is cancelled; its units stay its own, never another order's.
    expect(afterCancel.a).toEqual(afterPickA.a);
    expect(afterCancel.lines).toEqual(['cancelled']);
    expect(afterCancel.b).toEqual(bBefore);
    expect(afterCancel.custodyA).toEqual(custodyA);
  });

  it('pick → pack → ship of one order across a shared bin leaves the aggregate at its pre-pick value and ships only its own units', async () => {
    const { s, variantId, a, b, ra, rb, seeded, aggregate, take, scanBody } = await sharedSetup(2, 1);
    const seed = await aggregate();
    const pickPack = async (o: O, r: { batchId: string; allocs: any[] }) => {
      const gen = (await claim(s.fx.C.token, r.batchId)).body.pick_claim_generation;
      const scanned: string[] = [];
      for (const al of r.allocs) {
        const ids = take(String(al.location_code), Number(al.quantity));
        const res = await request(app).post('/api/v1/wms/pick/scan').set(bearer(s.fx.C.token)).send(scanBody(r, al, ids, gen));
        if (res.status !== 201) throw new Error(`pick scan ${res.status}: ${JSON.stringify(res.body)}`);
        scanned.push(...ids);
      }
      expect(await aggregate()).toEqual(seed);
      expect((await complete(s.fx.C.token, r.batchId, gen)).status).toBe(200);
      const opened = await request(app).post(`/api/v1/wms/batch/${r.batchId}/pack/orders/${o.orderId}/open`).set(bearer(s.fx.A.token)).send({});
      expect(opened.status).toBe(200);
      for (const unitId of scanned) {
        const scan = await request(app).post('/api/v1/wms/pack/free-scan').set(bearer(s.fx.A.token)).send({
          scanned_value: unitId, expected_lasyncro_order_id: o.orderId, pack_session_id: opened.body.pack_session.id,
        });
        if (![200, 201].includes(scan.status)) throw new Error(`pack scan ${scan.status}: ${JSON.stringify(scan.body)}`);
      }
      return scanned.sort();
    };
    const scannedA = await pickPack(a, ra); const scannedB = await pickPack(b, rb);
    const others = seeded.filter((id) => !scannedA.includes(id) && !scannedB.includes(id));
    const ledgerBefore = await ledgerSum(s, variantId);
    expect((await manualShip(s, ra.batchId, a)).status).toBe(200);
    await settle();
    const after = { aggregate: await aggregate(), a: await unitStatuses(s, scannedA), b: await unitStatuses(s, scannedB), others: await unitStatuses(s, others), ledger: await ledgerSum(s, variantId) };
    record('F5-ship', after);
    expect(after.aggregate).toEqual(seed);
    expect(Object.values(after.a)).toEqual(['shipped', 'shipped']);
    expect(Object.values(after.b)).toEqual(['packed']);
    expect(Object.values(after.others).every((st) => st === 'stowed')).toBe(true);
    expect(after.ledger).toBe(ledgerBefore);
  });
});

describe('035 F2 — physical-only line status', () => {
  it('an unpicked line removed on Shopify evidence stays unshipped and can never be picked again', async () => {
    const s = await shop(); const o = await order(s, [{ v: 1, q: 1 }]);
    const { batchId, allocs } = await release(s, o);
    await fulfill(s, o, { id: shopifyId(), lines: [{ i: 0, q: 1 }] });
    const afterFulfill = { lines: await lineStatuses(s, o), removals: await removals(s, o), ledger: await ledgerSum(s, o.lines[0].variant.lasyncro_variant_id) };
    const gen = (await claim(s.fx.C.token, batchId)).body.pick_claim_generation;
    const a = allocs[0];
    const res = await request(app).post('/api/v1/wms/pick/scan').set(bearer(s.fx.C.token)).send({
      pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
      reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: Number(a.quantity), pick_claim_generation: gen,
    });
    const scans = await withTenant(s.shopId, (trx) => trx('pick_scan_log').where({ shop_id: s.shopId, lasyncro_line_item_id: o.lines[0].lineId, status: 'confirmed' }).count<{ n: string }>('* as n').first());
    record('F2-pick', { afterFulfill, pick: { status: res.status, body: res.body } });
    expect(afterFulfill).toMatchObject({ lines: ['awaiting_pick'], removals: 1 });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(Number(scans?.n)).toBe(0);
    expect(await ledgerSum(s, o.lines[0].variant.lasyncro_variant_id)).toBe(afterFulfill.ledger);
  });

  it('a picked line fulfilled in Shopify is still physically present: cancellation unwinds it instead of skipping it as shipped', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }]);
    const { batchId, allocs } = await release(s, o);
    await pick(s, batchId, allocs);
    await fulfill(s, o, { id: shopifyId(), lines: [{ i: 0, q: 1 }] });
    const fulfilled = { lines: await lineStatuses(s, o), removals: await removals(s, o) };
    // Unwinding picked units holds them in the problem bin for a return-to-stock decision.
    await withTenant(s.shopId, (trx) => trx('shop_wms_settings')
      .insert({ shop_id: s.shopId, bootstrap_model: 'reconcile_opening_expectation_v2', problem_bin_location: String(allocs[0].location_code) })
      .onConflict('shop_id').merge(['problem_bin_location']));
    const warn = jest.spyOn(console, 'warn');
    await cancelOrder(s, o);
    const skipped = warn.mock.calls.some((c) => String(c[0]).includes('CANCEL_UNWIND_SHIPPED_SKIPPED'));
    warn.mockRestore();
    const cancelled = { lines: await lineStatuses(s, o), removals: await removals(s, o) };
    record('F2-cancel', { fulfilled, cancelled, skipped });
    expect(fulfilled).toEqual({ lines: ['picked'], removals: 0 });
    expect(skipped).toBe(false);
    expect(cancelled.lines).toEqual(['cancelled']);
    expect(cancelled.removals).toBe(0);
  });
});

describe('035 F4 — one authoritative shipment transition', () => {
  it('concurrent manual confirmations: one transition, one writeback; retries are idempotent', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }]);
    const batchId = await pickAndPack(s, o);
    const [r1, r2] = await Promise.all([manualShip(s, batchId, o), manualShip(s, batchId, o)]);
    await settle();
    const first = await warehouseOf(s, o);
    const retry = await manualShip(s, batchId, o);
    const carrier = await carrierShip(s, o);
    await settle();
    const last = await warehouseOf(s, o);
    record('F4-manual', { r1: r1.body, r2: r2.body, retry: retry.body, carrier, writeback: mockWriteback.mock.calls.length });
    expect([r1.status, r2.status, retry.status]).toEqual([200, 200, 200]);
    expect([r1.body.already_shipped, r2.body.already_shipped].filter(Boolean)).toHaveLength(1);
    expect(retry.body).toMatchObject({ status: 'shipped', already_shipped: true });
    expect(carrier).toBe('already_shipped');
    expect(mockWriteback).toHaveBeenCalledTimes(1);
    expect(last).toEqual(first); // no second transition (status_updated_at unchanged)
    expect(first.status).toBe('shipped');
  });

  it('concurrent manual and carrier confirmations: one transition, one writeback', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }]);
    const batchId = await pickAndPack(s, o);
    const [manual, carrier] = await Promise.all([manualShip(s, batchId, o), carrierShip(s, o)]);
    await settle();
    record('F4-mixed', { manual: manual.body, carrier, writeback: mockWriteback.mock.calls.length });
    expect(manual.status).toBe(200);
    const outcomes = [manual.body.already_shipped ? 'already_shipped' : 'shipped', carrier];
    expect(outcomes.sort()).toEqual(['already_shipped', 'shipped']);
    expect(mockWriteback).toHaveBeenCalledTimes(1);
    expect((await warehouseOf(s, o)).status).toBe('shipped');
  });
});

describe('035 F3 — durable writeback identity and uncertain outcomes', () => {
  const { writeShopifyFulfillment } = jest.requireActual('api-src/services/wms/shopifyFulfillmentWriteback.service');
  // pageInfo as Shopify returns it for the requested connections (a missing/truncated page is incomplete — H1-C).
  const openFor = (o: O) => ({ data: { order: { fulfillmentOrders: { pageInfo: { hasNextPage: false }, edges: [{ node: { id: 'FO1', status: 'OPEN', lineItems: { pageInfo: { hasNextPage: false }, edges:
    o.lines.map((l, i) => ({ node: { id: `FOLI${i}`, remainingQuantity: l.q, lineItem: { id: `gid://shopify/LineItem/${l.shopifyLineId}` } } })) } } }] } } } });
  const req = (s: S, o: O) => ({ lasyncroOrderId: o.orderId, shopId: s.shopId, externalOrderId: o.externalOrderId,
    expectedRemaining: Object.fromEntries(o.lines.map((l) => [String(l.shopifyLineId), l.q])) });
  const attempts = (s: S, o: O) => withTenant(s.shopId, (trx) => trx('shopify_fulfillment_writebacks').where({ lasyncro_order_id: o.orderId })
    .orderBy('created_at').select('state', 'shopify_fulfillment_id'));
  let s: S;
  beforeAll(async () => { s = await shop(); });

  it('an uncertain fulfillmentCreate is recorded and never re-sent', async () => {
    const o = await order(s, [{ v: 0, q: 1 }]);
    mockShopifyRequest.mockResolvedValueOnce(openFor(o)).mockRejectedValueOnce(new Error('ETIMEDOUT'));
    await expect(writeShopifyFulfillment(req(s, o))).resolves.toBe('uncertain');
    const callsAfterFirst = mockShopifyRequest.mock.calls.length;
    await expect(writeShopifyFulfillment(req(s, o))).resolves.toBe('blocked_unresolved_attempt');
    expect(mockShopifyRequest.mock.calls.length).toBe(callsAfterFirst); // nothing sent, not even the query
    expect(await attempts(s, o)).toEqual([{ state: 'uncertain', shopify_fulfillment_id: null }]);
  });

  it('a definitive rejection may be retried; a success blocks any further automatic attempt', async () => {
    const o = await order(s, [{ v: 0, q: 1 }]);
    mockShopifyRequest.mockResolvedValueOnce(openFor(o))
      .mockResolvedValueOnce({ data: { fulfillmentCreateV2: { fulfillment: null, userErrors: [{ field: null, message: 'rejected' }] } } });
    await expect(writeShopifyFulfillment(req(s, o))).rejects.toThrow(/userErrors/);
    mockShopifyRequest.mockResolvedValueOnce(openFor(o))
      .mockResolvedValueOnce({ data: { fulfillmentCreateV2: { fulfillment: { id: 'gid://shopify/Fulfillment/7001' }, userErrors: [] } } });
    await expect(writeShopifyFulfillment(req(s, o))).resolves.toBe('written');
    const calls = mockShopifyRequest.mock.calls.length;
    await expect(writeShopifyFulfillment(req(s, o))).resolves.toBe('blocked_unresolved_attempt');
    expect(mockShopifyRequest.mock.calls.length).toBe(calls);
    expect(await attempts(s, o)).toEqual([
      { state: 'failed', shopify_fulfillment_id: null },
      { state: 'succeeded', shopify_fulfillment_id: 'gid://shopify/Fulfillment/7001' },
    ]);
  });

  it('every LaSyncro-created Shopify fulfillment id is recognised as an echo (no physical removal); a foreign one is not', async () => {
    const o = await order(s, [{ v: 0, q: 1 }, { v: 1, q: 1 }]);
    const ids = [shopifyId(), shopifyId()];
    await withTenant(s.shopId, async (trx) => {
      for (const id of ids) { // two durable LaSyncro writebacks (rows created through the attempt lifecycle)
        const attemptId = crypto.randomUUID();
        await trx('shopify_fulfillment_writebacks').insert({ attempt_id: attemptId, shop_id: s.shopId, lasyncro_order_id: o.orderId, state: 'pending', request: JSON.stringify({}) });
        await trx('shopify_fulfillment_writebacks').where({ attempt_id: attemptId }).update({ state: 'succeeded', shopify_fulfillment_id: `gid://shopify/Fulfillment/${id}` });
      }
    });
    await fulfill(s, o, { id: ids[1], lines: [{ i: 0, q: 1 }] }); // echo of the SECOND LaSyncro fulfillment
    const afterEcho = await removals(s, o);
    await fulfill(s, o, { id: shopifyId(), lines: [{ i: 1, q: 1 }] }); // not LaSyncro's: physical removal applies
    const afterForeign = await removals(s, o);
    const byLine = await withTenant(s.shopId, async (trx) => Promise.all(o.lines.map(async (l) =>
      Number((await trx('inventory_movements').where({ shop_id: s.shopId, movement_type: 'fulfillment_removal', reference_type: 'order_line_item', reference_id: l.lineId })
        .count<{ n: string }>('* as n').first())?.n ?? 0))));
    record('F3-echo', { afterEcho, afterForeign, byLine });
    expect(afterEcho).toBe(0);
    // The later foreign event removes only its own line; the echo-fulfilled line is never removed afterwards.
    expect(afterForeign).toBe(1);
    expect(byLine).toEqual([0, 1]);
  });

  it('database guards: tenant isolation, no delete, immutable request, legal transitions, one unresolved attempt', async () => {
    const other = await shop();
    const o = await order(s, [{ v: 0, q: 1 }]);
    const attemptId = crypto.randomUUID();
    await withTenant(s.shopId, (trx) => trx('shopify_fulfillment_writebacks').insert({ attempt_id: attemptId, shop_id: s.shopId, lasyncro_order_id: o.orderId, state: 'pending', request: JSON.stringify({ a: 1 }) }));
    const attempt = async (shopId: number, fn: (trx: any) => Promise<unknown>) => {
      try { await withTenant(shopId, fn); return 'ok'; } catch (e: any) { return String(e?.code ?? e?.message).slice(0, 80); }
    };
    const results = {
      foreignRead: await withTenant(other.shopId, async (trx) => Number((await trx('shopify_fulfillment_writebacks').where({ attempt_id: attemptId }).count<{ n: string }>('* as n').first())?.n)),
      foreignInsert: await attempt(other.shopId, (trx) => trx('shopify_fulfillment_writebacks').insert({ attempt_id: crypto.randomUUID(), shop_id: s.shopId, lasyncro_order_id: o.orderId, state: 'pending', request: '{}' })),
      insertSucceeded: await attempt(s.shopId, (trx) => trx('shopify_fulfillment_writebacks').insert({ attempt_id: crypto.randomUUID(), shop_id: s.shopId, lasyncro_order_id: o.orderId, state: 'succeeded', request: '{}', shopify_fulfillment_id: 'x' })),
      secondUnresolved: await attempt(s.shopId, (trx) => trx('shopify_fulfillment_writebacks').insert({ attempt_id: crypto.randomUUID(), shop_id: s.shopId, lasyncro_order_id: o.orderId, state: 'pending', request: '{}' })),
      del: await attempt(s.shopId, (trx) => trx('shopify_fulfillment_writebacks').where({ attempt_id: attemptId }).delete()),
      requestUpdate: await attempt(s.shopId, (trx) => trx('shopify_fulfillment_writebacks').where({ attempt_id: attemptId }).update({ request: '{"a":2}' })),
      idOnFailed: await attempt(s.shopId, (trx) => trx('shopify_fulfillment_writebacks').where({ attempt_id: attemptId }).update({ state: 'failed', shopify_fulfillment_id: 'y' })),
      toUncertain: await attempt(s.shopId, (trx) => trx('shopify_fulfillment_writebacks').where({ attempt_id: attemptId }).update({ state: 'uncertain' })),
      reopen: await attempt(s.shopId, (trx) => trx('shopify_fulfillment_writebacks').where({ attempt_id: attemptId }).update({ state: 'pending' })),
    };
    const meta = await withTenant(s.shopId, (trx) => trx.raw(`SELECT relrowsecurity, relforcerowsecurity,
      has_table_privilege('sf_app', 'shopify_fulfillment_writebacks', 'DELETE') AS can_delete
      FROM pg_class WHERE relname = 'shopify_fulfillment_writebacks'`));
    record('F3-guards', { results, meta: meta.rows[0] });
    expect(meta.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true, can_delete: false });
    expect(results.foreignRead).toBe(0);
    expect(results.foreignInsert).toBe('42501');
    expect(results.insertSucceeded).toMatch(/P0001|start pending/);
    expect(results.secondUnresolved).toBe('23505');
    expect(results.del).toBe('42501');
    expect(results.requestUpdate).toBe('42501');
    expect(results.idOnFailed).toMatch(/P0001|fulfillment id/);
    expect(results.toUncertain).toBe('ok');
    expect(results.reopen).toMatch(/P0001|terminal/);
  });
});

/**
 * Independent-review H1 (migration 0241) — durable writeback intent and evidence-based recovery.
 * Shopify is a per-order fake behind the GraphQL client mock: each test order owns its fulfillment orders, its
 * fulfillments and its mutation behaviour, so a recovery pass over the shared disposable DB never consumes another
 * order's responses. Unknown orders throw (the pass skips them; nothing is sent).
 */
describe('035 H1 — durable writeback intent and recovery', () => {
  const actual = jest.requireActual('api-src/services/wms/shopifyFulfillmentWriteback.service');
  const { confirmShipment } = jest.requireActual('api-src/services/wms/shipConfirmation.service');
  /**
   * mutation: ok | timeout (created, response lost) | reject | hang (created, the response never arrives).
   * lag: a created fulfillment is not yet visible to reads and the open quantities are not yet reduced (eventual
   *      consistency); catchUp(f) makes Shopify's reads current.
   * truncate: Shopify reports another page for fulfillmentOrders ('fos'), fulfillment-order line items ('foLines') or
   *      fulfillment line items ('fLines'); 'fullFulfillmentsPage' pads the plain fulfillments list to its 250 maximum;
   *      'noPageInfo' omits pageInfo entirely.
   */
  type Fake = {
    open: Record<string, number>; fulfillments: any[]; lagged: any[]; mutation: 'ok' | 'timeout' | 'reject' | 'hang';
    lag: boolean; truncate: null | 'fos' | 'foLines' | 'fLines' | 'fullFulfillmentsPage' | 'noPageInfo';
    sent: number; seq: number; pendingOpenReduction: boolean;
  };
  const fakes = new Map<string, Fake>(); // external order id → Shopify state

  const fake = (o: O, init: Partial<Fake> = {}) => {
    const f: Fake = {
      open: Object.fromEntries(o.lines.map((l) => [String(l.shopifyLineId), l.q])), fulfillments: [], lagged: [],
      mutation: 'ok', lag: false, truncate: null, sent: 0, seq: 0, pendingOpenReduction: false, ...init,
    };
    fakes.set(o.externalOrderId, f);
    return f;
  };
  const catchUp = (f: Fake) => {
    f.fulfillments.push(...f.lagged); f.lagged = [];
    if (f.pendingOpenReduction) { for (const k of Object.keys(f.open)) f.open[k] = 0; f.pendingOpenReduction = false; }
  };
  const page = (f: Fake, kind: 'fos' | 'foLines' | 'fLines') =>
    (f.truncate === 'noPageInfo' ? {} : { pageInfo: { hasNextPage: f.truncate === kind } });
  const foNodes = (ext: string, f: Fake) => ({ ...page(f, 'fos'), edges: [{ node: { id: `FO-${ext}`, status: 'OPEN', lineItems: { ...page(f, 'foLines'), edges:
    Object.entries(f.open).filter(([, q]) => q > 0).map(([lineId, q], i) => ({ node: { id: `FOLI-${ext}-${i}`, remainingQuantity: q, lineItem: { id: `gid://shopify/LineItem/${lineId}` } } })) } } }] });
  const visibleFulfillments = (f: Fake) => {
    const list = f.fulfillments.map((x) => ({ ...x, fulfillmentLineItems: { ...page(f, 'fLines'), edges: x.fulfillmentLineItems.edges } }));
    if (f.truncate !== 'fullFulfillmentsPage') return list;
    const old = new Date(Date.now() - 30 * 86_400_000).toISOString(); // unrelated historical fulfillments
    const pad = Array.from({ length: 250 - list.length }, (_, i) => ({ id: `gid://shopify/Fulfillment/old${i}`, status: 'CANCELLED', createdAt: old,
      fulfillmentLineItems: { pageInfo: { hasNextPage: false }, edges: [] } }));
    return [...pad, ...list];
  };
  beforeEach(() => {
    actual.resetWritebackRecoveryCursor();
    mockShopifyRequest.mockImplementation(async (query: string, opts: any) => {
      if (query.includes('fulfillmentCreateV2')) {
        const foId: string = opts?.variables?.fulfillment?.lineItemsByFulfillmentOrder?.[0]?.fulfillmentOrderId ?? '';
        const ext = foId.replace(/^FO-/, '');
        const f = fakes.get(ext);
        if (!f) throw new Error('UNKNOWN_TEST_ORDER');
        f.sent += 1;
        if (f.mutation === 'reject') return { data: { fulfillmentCreateV2: { fulfillment: null, userErrors: [{ field: null, message: 'rejected' }] } } };
        const id = `gid://shopify/Fulfillment/${ext}${++f.seq}`;
        // the fulfillment is created in Shopify even when the response is lost (timeout) or never arrives (hang)
        const created = { id, status: 'SUCCESS', createdAt: new Date().toISOString(), fulfillmentLineItems: { edges:
          Object.entries(f.open).filter(([, q]) => q > 0).map(([lineId, q]) => ({ node: { quantity: q, lineItem: { id: `gid://shopify/LineItem/${lineId}` } } })) } };
        if (f.lag) { f.lagged.push(created); f.pendingOpenReduction = true; } else {
          f.fulfillments.push(created);
          for (const k of Object.keys(f.open)) f.open[k] = 0;
        }
        if (f.mutation === 'timeout') throw new Error('ETIMEDOUT');
        if (f.mutation === 'hang') return new Promise(() => undefined);
        return { data: { fulfillmentCreateV2: { fulfillment: { id }, userErrors: [] } } };
      }
      const ext = String(opts?.variables?.orderId ?? '').split('/').pop() ?? '';
      const f = fakes.get(ext);
      if (!f) throw new Error('UNKNOWN_TEST_ORDER');
      return { data: { order: { fulfillmentOrders: foNodes(ext, f), ...(query.includes('fulfillments(first') ? { fulfillments: visibleFulfillments(f) } : {}) } } };
    });
  });

  const attemptsOf = (s: S, o: O) => withTenant(s.shopId, (trx) => trx('shopify_fulfillment_writebacks')
    .where({ lasyncro_order_id: o.orderId }).orderBy('created_at')
    .select('attempt_id', 'state', 'shopify_fulfillment_id', 'resolution_source', 'resolved_by_user_id', 'resolution_note'));
  const alertsOf = (s: S, o: O) => withTenant(s.shopId, (trx) => trx('alerts')
    .where({ shop_id: s.shopId, entity_id: o.orderId }).where('alert_type', 'like', 'shopify_writeback_%').orderBy('alert_type').pluck('alert_type'));
  const later = (ms: number) => new Date(Date.now() + ms);
  const T = actual.WRITEBACK_RECOVERY_TIMING;
  const req = (s: S, o: O) => ({ lasyncroOrderId: o.orderId, shopId: s.shopId, externalOrderId: o.externalOrderId,
    expectedRemaining: Object.fromEntries(o.lines.map((l) => [String(l.shopifyLineId), l.q])) });
  const resolve = (token: string, o: O, attemptId: string, body: Record<string, unknown>) =>
    request(app).post(`/api/v1/wms/orders/${o.orderId}/shopify-writeback/${attemptId}/resolve`).set(bearer(token)).send(body);
  /** An uncertain attempt whose fulfillment Shopify DID create (response lost). */
  async function uncertainCreated(s: S, o: O) {
    const f = fake(o, { mutation: 'timeout' });
    await expect(actual.writeShopifyFulfillment(req(s, o))).resolves.toBe('uncertain');
    return f;
  }

  it('H1-1 intent is written in the shipment transaction: concurrent confirmations queue ONE attempt; a rolled-back shipment queues none', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }]);
    const batchId = await pickAndPack(s, o);
    // rollback: the shipment transaction fails after confirmShipment → neither shipment nor intent persists
    const rolledBack = await withTenant(s.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await confirmShipment(trx, { lasyncroOrderId: o.orderId, shopId: s.shopId, shippedAt: new Date() });
      throw new Error('FORCED_ROLLBACK');
    }).then(() => 'committed', (e: Error) => e.message);
    const afterRollback = { warehouse: (await warehouseOf(s, o)).status, attempts: await attemptsOf(s, o) };
    // the post-commit executor is mocked to do nothing = the process ended before it ran
    const [r1, r2] = await Promise.all([manualShip(s, batchId, o), manualShip(s, batchId, o)]);
    await settle();
    const attempts = await attemptsOf(s, o);
    record('H1-1', { rolledBack, afterRollback, r1: r1.body, r2: r2.body, attempts, executorCalls: mockWriteback.mock.calls.length });
    expect(rolledBack).toBe('FORCED_ROLLBACK');
    expect(afterRollback).toEqual({ warehouse: 'packed', attempts: [] });
    expect((await warehouseOf(s, o)).status).toBe('shipped');
    expect(attempts.map((a: any) => a.state)).toEqual(['queued']);
    expect(mockWriteback).toHaveBeenCalledTimes(1);
    expect(mockWriteback.mock.calls[0][0]).toMatchObject({ lasyncroOrderId: o.orderId, queuedAttemptId: attempts[0].attempt_id });
  });

  it('H1-2 a queued intent whose executor never ran is executed by recovery exactly once, even by concurrent passes', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }]);
    const batchId = await pickAndPack(s, o);
    expect((await manualShip(s, batchId, o)).status).toBe(200);
    const f = fake(o);
    const early = await actual.runShopifyWritebackRecoveryCycle(later(T.queuedGraceMs - 60_000)); // within grace: untouched
    const stateEarly = (await attemptsOf(s, o)).map((a: any) => a.state);
    await Promise.all([actual.runShopifyWritebackRecoveryCycle(later(T.queuedGraceMs + 1000)), actual.runShopifyWritebackRecoveryCycle(later(T.queuedGraceMs + 1000))]);
    await actual.runShopifyWritebackRecoveryCycle(later(T.queuedGraceMs + 2000));
    const attempts = await attemptsOf(s, o);
    record('H1-2', { early, stateEarly, attempts, sent: f.sent });
    expect(stateEarly).toEqual(['queued']);
    expect(f.sent).toBe(1);
    expect(attempts.map((a: any) => a.state)).toEqual(['succeeded']);
    expect(attempts[0].shopify_fulfillment_id).toBe(`gid://shopify/Fulfillment/${o.externalOrderId}1`);
  });

  it('H1-3 a queued intent whose Shopify scope no longer matches is skipped (nothing sent) and alerted', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 2 }]);
    const batchId = await pickAndPack(s, o);
    expect((await manualShip(s, batchId, o)).status).toBe(200);
    const f = fake(o, { open: { [String(o.lines[0].shopifyLineId)]: 1 } }); // Shopify shows 1 open, LaSyncro shipped 2
    await actual.runShopifyWritebackRecoveryCycle(later(T.queuedGraceMs + 1000));
    record('H1-3', { attempts: await attemptsOf(s, o), sent: f.sent });
    expect(f.sent).toBe(0);
    expect((await attemptsOf(s, o)).map((a: any) => a.state)).toEqual(['skipped']);
    expect(await alertsOf(s, o)).toEqual(['shopify_writeback_skipped']);
  });

  it('H1-4 a stale pending attempt (process ended mid-call) becomes uncertain and alerted; it is never re-sent', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }]);
    const f = fake(o);
    const attemptId = crypto.randomUUID();
    await withTenant(s.shopId, (trx) => trx('shopify_fulfillment_writebacks').insert({
      attempt_id: attemptId, shop_id: s.shopId, lasyncro_order_id: o.orderId, state: 'pending',
      request: JSON.stringify({ expectedRemaining: req(s, o).expectedRemaining, externalOrderId: o.externalOrderId }),
    }));
    await actual.runShopifyWritebackRecoveryCycle(later(T.pendingStaleMs - 60_000));
    const beforeStale = (await attemptsOf(s, o)).map((a: any) => a.state);
    await actual.runShopifyWritebackRecoveryCycle(later(T.pendingStaleMs + 1000));
    const after = await attemptsOf(s, o);
    const direct = await actual.writeShopifyFulfillment(req(s, o));
    record('H1-4', { beforeStale, after, direct, sent: f.sent, alerts: await alertsOf(s, o) });
    expect(beforeStale).toEqual(['pending']);
    expect(after.map((a: any) => a.state)).toEqual(['uncertain']);
    expect(after[0].resolution_source).toBe('recovery');
    expect(direct).toBe('blocked_unresolved_attempt');
    expect(f.sent).toBe(0);
    expect(await alertsOf(s, o)).toEqual(expect.arrayContaining(['shopify_writeback_stale_pending']));
  });

  it('H1-5 uncertain + Shopify evidence of exactly one matching fulfillment → reconciled_created; its id is a LaSyncro echo', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }]);
    const f = await uncertainCreated(s, o);
    const outcome = await actual.reconcileUncertainWriteback(s.shopId, (await attemptsOf(s, o))[0].attempt_id);
    const attempts = await attemptsOf(s, o);
    const blocked = await actual.writeShopifyFulfillment(req(s, o));
    const createdId = Number(String(f.fulfillments[0].id).split('/').pop());
    await fulfill(s, o, { id: createdId, lines: [{ i: 0, q: 1 }] }); // Shopify's webhook for the reconciled fulfillment
    const afterEcho = await removals(s, o);
    record('H1-5', { outcome, attempts, blocked, sent: f.sent, afterEcho });
    expect(outcome).toBe('reconciled_created');
    expect(attempts).toEqual([expect.objectContaining({ state: 'reconciled_created', shopify_fulfillment_id: f.fulfillments[0].id, resolution_source: 'evidence' })]);
    expect(blocked).toBe('blocked_unresolved_attempt');
    expect(f.sent).toBe(1);
    expect(afterEcho).toBe(0); // recognised as LaSyncro's own fulfillment: no physical removal
  });

  it('H1-6 ambiguous evidence (two matching fulfillments) or too-early "nothing created" stays uncertain', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }]);
    const f = await uncertainCreated(s, o);
    f.fulfillments.push({ ...f.fulfillments[0], id: `gid://shopify/Fulfillment/${o.externalOrderId}99` });
    const attemptId = (await attemptsOf(s, o))[0].attempt_id;
    const ambiguous = await actual.reconcileUncertainWriteback(s.shopId, attemptId);
    const o2 = await order(s, [{ v: 0, q: 1 }]);
    const f2 = fake(o2, { mutation: 'timeout' });
    await expect(actual.writeShopifyFulfillment(req(s, o2))).resolves.toBe('uncertain');
    f2.fulfillments = []; f2.open = { [String(o2.lines[0].shopifyLineId)]: 1 }; // Shopify: nothing created
    const early = await actual.reconcileUncertainWriteback(s.shopId, (await attemptsOf(s, o2))[0].attempt_id, later(T.notCreatedSettleMs - 60_000));
    record('H1-6', { ambiguous, early });
    expect(ambiguous).toBe('inconclusive');
    expect(early).toBe('inconclusive');
    expect((await attemptsOf(s, o)).map((a: any) => a.state)).toEqual(['uncertain']);
    expect((await attemptsOf(s, o2)).map((a: any) => a.state)).toEqual(['uncertain']);
    expect(f.sent + f2.sent).toBe(2); // only the two original sends; reconciliation never sends
  });

  /**
   * H1-7 (contract changed by owner directive, findings closure A.4/A.5): settled evidence that nothing was created
   * no longer re-queues automatically — Shopify reads can lag a created fulfillment. The attempt stays uncertain and
   * surfaced; ONE resend happens only after an audited owner/admin authorization re-checked against the evidence.
   */
  it('H1-7 settled "nothing created" evidence awaits authorization; an authorized resend is queued once and sent after a fresh exact check', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }]);
    const f = fake(o, { mutation: 'timeout' });
    await expect(actual.writeShopifyFulfillment(req(s, o))).resolves.toBe('uncertain');
    f.fulfillments = []; f.open = { [String(o.lines[0].shopifyLineId)]: 1 }; f.mutation = 'ok'; // the lost request never landed
    const attemptId = (await attemptsOf(s, o))[0].attempt_id;
    const automatic = await actual.reconcileUncertainWriteback(s.shopId, attemptId, later(T.notCreatedSettleMs + 1000));
    const sweep = await actual.runShopifyWritebackRecoveryCycle(later(T.notCreatedSettleMs + 2000));
    const afterAutomatic = (await attemptsOf(s, o)).map((a: any) => a.state);
    const authorized = await actual.authorizeWritebackResend({
      shopId: s.shopId, lasyncroOrderId: o.orderId, attemptId, userId: s.fx.shop.ownerId,
      note: 'Checked Shopify admin: not fulfilled', now: later(T.notCreatedSettleMs + 3000),
    });
    const requeued = (await attemptsOf(s, o)).map((a: any) => a.state);
    await actual.runShopifyWritebackRecoveryCycle(later(T.notCreatedSettleMs + T.queuedGraceMs + 4000));
    await actual.runShopifyWritebackRecoveryCycle(later(T.notCreatedSettleMs + T.queuedGraceMs + 5000));
    const attempts = await attemptsOf(s, o);
    const audit = await withTenant(s.shopId, (trx) => trx('operator_audit_log')
      .where({ shop_id: s.shopId, action_type: 'shopify_writeback_authorize_resend', entity_id: attemptId }).pluck('operator_id'));
    record('H1-7', { automatic, sweep, afterAutomatic, authorized, requeued, attempts, audit, sent: f.sent, alerts: await alertsOf(s, o) });
    expect(automatic).toBe('awaiting_resend_authorization');
    expect(afterAutomatic).toEqual(['uncertain']);
    expect(f.sent).toBe(2); // the lost send + exactly one AUTHORIZED resend
    expect(await alertsOf(s, o)).toEqual(expect.arrayContaining(['shopify_writeback_resend_authorization']));
    expect(authorized).toEqual({ httpStatus: 200, body: { attempt_id: attemptId, outcome: 'reconciled_not_created' } });
    expect(requeued).toEqual(['reconciled_not_created', 'queued']);
    expect(attempts.map((a: any) => a.state)).toEqual(['reconciled_not_created', 'succeeded']);
    expect(attempts[0]).toMatchObject({ resolution_source: 'evidence', resolved_by_user_id: s.fx.shop.ownerId, resolution_note: 'Checked Shopify admin: not fulfilled' });
    expect(audit).toEqual([s.fx.shop.ownerId]);
    expect(f.fulfillments).toHaveLength(1); // one fulfillment in Shopify, never a duplicate
  });

  it('H1-8 operator acknowledgement: owner/admin only, note required, audited, terminal, blocks automatic attempts; tenant-scoped', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }]);
    const f = await uncertainCreated(s, o);
    const attemptId = (await attemptsOf(s, o))[0].attempt_id;
    const other = await shop();
    const results = {
      operator: { status: (await resolve(s.fx.A.token, o, attemptId, { action: 'acknowledge', note: 'checked' })).status },
      noNote: r2(await resolve(s.fx.shop.ownerToken, o, attemptId, { action: 'acknowledge', note: '  ' })),
      badAction: r2(await resolve(s.fx.shop.ownerToken, o, attemptId, { action: 'mark_not_created' })),
      foreign: r2(await resolve(other.fx.shop.ownerToken, o, attemptId, { action: 'acknowledge', note: 'x' })),
      owner: r2(await resolve(s.fx.shop.ownerToken, o, attemptId, { action: 'acknowledge', note: 'Fulfilled manually in Shopify admin' })),
      again: r2(await resolve(s.fx.shop.ownerToken, o, attemptId, { action: 'acknowledge', note: 'again' })),
      reconcileAfter: r2(await resolve(s.fx.shop.ownerToken, o, attemptId, { action: 'reconcile' })),
    };
    const attempts = await attemptsOf(s, o);
    const audit = await withTenant(s.shopId, (trx) => trx('operator_audit_log')
      .where({ shop_id: s.shopId, action_type: 'shopify_writeback_acknowledge', entity_id: attemptId }).select('operator_id', 'metadata'));
    const blocked = await actual.writeShopifyFulfillment(req(s, o));
    record('H1-8', { results, attempts, audit, blocked, sent: f.sent });
    expect(results).toEqual({
      operator: { status: 403 }, noNote: { status: 400, error: 'WRITEBACK_RESOLUTION_NOTE_REQUIRED' },
      badAction: { status: 400, error: 'WRITEBACK_RESOLUTION_ACTION_INVALID' },
      foreign: { status: 404, error: 'WRITEBACK_ATTEMPT_NOT_FOUND' },
      owner: { status: 200 }, again: { status: 409, error: 'WRITEBACK_ATTEMPT_NOT_UNCERTAIN' },
      reconcileAfter: { status: 409, error: 'WRITEBACK_ATTEMPT_NOT_UNCERTAIN' },
    });
    expect(attempts).toEqual([expect.objectContaining({
      state: 'acknowledged', resolution_source: 'operator', resolved_by_user_id: s.fx.shop.ownerId,
      resolution_note: 'Fulfilled manually in Shopify admin',
    })]);
    expect(audit).toHaveLength(1);
    expect(blocked).toBe('blocked_unresolved_attempt');
    expect(f.sent).toBe(1);
  });

  it('H1-9 database guards for the 0241 lifecycle', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }]);
    const id = crypto.randomUUID();
    await withTenant(s.shopId, (trx) => trx('shopify_fulfillment_writebacks').insert({ attempt_id: id, shop_id: s.shopId, lasyncro_order_id: o.orderId, state: 'queued', request: '{}' }));
    const attempt = async (fn: (trx: any) => Promise<unknown>) => {
      try { await withTenant(s.shopId, fn); return 'ok'; } catch (e: any) { return String(e?.code ?? e?.message).slice(0, 80); }
    };
    const upd = (v: Record<string, unknown>) => attempt((trx) => trx('shopify_fulfillment_writebacks').where({ attempt_id: id }).update(v));
    const results = {
      secondQueued: await attempt((trx) => trx('shopify_fulfillment_writebacks').insert({ attempt_id: crypto.randomUUID(), shop_id: s.shopId, lasyncro_order_id: o.orderId, state: 'queued', request: '{}' })),
      insertUncertain: await attempt((trx) => trx('shopify_fulfillment_writebacks').insert({ attempt_id: crypto.randomUUID(), shop_id: s.shopId, lasyncro_order_id: o.orderId, state: 'uncertain', request: '{}' })),
      queuedToSucceeded: await upd({ state: 'succeeded', shopify_fulfillment_id: 'x' }),
      queuedToUncertain: await upd({ state: 'uncertain' }),
      claim: await upd({ state: 'pending' }),
      toUncertain: await upd({ state: 'uncertain' }),
      reconcileNoEvidence: await upd({ state: 'reconciled_created', shopify_fulfillment_id: 'y', resolution_source: 'evidence' }),
      reconcileAsOperator: await upd({ state: 'reconciled_not_created', resolution_source: 'operator', resolution_evidence: '{}' }),
      ackWithoutOperator: await upd({ state: 'acknowledged', resolution_source: 'evidence', resolution_note: 'n', resolved_by_user_id: 1 }),
      ackWithoutNote: await upd({ state: 'acknowledged', resolution_source: 'operator', resolved_by_user_id: 1 }),
      notCreated: await upd({ state: 'reconciled_not_created', resolution_source: 'evidence', resolution_evidence: '{"a":1}' }),
      reopen: await upd({ state: 'pending' }),
      del: await attempt((trx) => trx('shopify_fulfillment_writebacks').where({ attempt_id: id }).delete()),
    };
    record('H1-9', results);
    expect(results).toEqual({
      secondQueued: '23505', insertUncertain: 'P0001', queuedToSucceeded: 'P0001', queuedToUncertain: 'P0001',
      claim: 'ok', toUncertain: 'ok', reconcileNoEvidence: 'P0001', reconcileAsOperator: 'P0001',
      ackWithoutOperator: 'P0001', ackWithoutNote: '23514', notCreated: 'ok', reopen: 'P0001', del: '42501',
    });
  });

  // ── Independent-review findings closure (H1-A, H1-B, H1-C) ─────────────────────────────────────────────────────

  /** A durable attempt written directly (backdated created_at / claimed_at are allowed on insert). */
  async function insertAttempt(s: S, o: O, v: { state: 'queued' | 'pending'; createdAt?: Date; claimedAt?: Date }) {
    const attemptId = crypto.randomUUID();
    await withTenant(s.shopId, (trx) => trx('shopify_fulfillment_writebacks').insert({
      attempt_id: attemptId, shop_id: s.shopId, lasyncro_order_id: o.orderId, state: v.state,
      request: JSON.stringify({ expectedRemaining: req(s, o).expectedRemaining, externalOrderId: o.externalOrderId }),
      ...(v.createdAt ? { created_at: v.createdAt } : {}), ...(v.claimedAt ? { claimed_at: v.claimedAt } : {}),
    }));
    return attemptId;
  }
  /** A fulfillment that DID land in Shopify at `at`, but Shopify's reads have not caught up yet. */
  const landedButLagging = (f: Fake, o: O, at: Date) => {
    f.lagged.push({ id: `gid://shopify/Fulfillment/${o.externalOrderId}${++f.seq}`, status: 'SUCCESS', createdAt: at.toISOString(),
      fulfillmentLineItems: { edges: o.lines.map((l) => ({ node: { quantity: l.q, lineItem: { id: `gid://shopify/LineItem/${l.shopifyLineId}` } } })) } });
    f.pendingOpenReduction = true;
  };
  const statesOf = async (s: S, o: O) => (await attemptsOf(s, o)).map((a: any) => a.state);

  it('H1-10 an intent queued longer than the settle window before its FIRST send is not "settled" by that wait; a lagging Shopify read never re-sends', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }]);
    const f = fake(o, { mutation: 'timeout', lag: true }); // the send lands in Shopify; the response is lost; reads lag
    const queuedFor = T.notCreatedSettleMs + 5 * 60_000; // e.g. the Shopify connection was down for 20 minutes
    const attemptId = await insertAttempt(s, o, { state: 'queued', createdAt: new Date(Date.now() - queuedFor) });
    await actual.runShopifyWritebackRecoveryCycle(new Date()); // first send, now: times out → uncertain
    const afterSend = await statesOf(s, o);
    // Formerly "settled" immediately (created_at was 20 min old) → reconciled_not_created → a second fulfillment.
    const immediately = await actual.reconcileUncertainWriteback(s.shopId, attemptId, new Date());
    const passes = [];
    for (const ms of [T.queuedGraceMs + 1000, T.notCreatedSettleMs + 1000, T.notCreatedSettleMs + T.queuedGraceMs + 2000]) {
      passes.push(await actual.runShopifyWritebackRecoveryCycle(later(ms)));
    }
    const whileLagging = await statesOf(s, o);
    const sentWhileLagging = f.sent;
    catchUp(f); // Shopify's reads now show the fulfillment that was created by the first send
    await actual.runShopifyWritebackRecoveryCycle(later(T.notCreatedSettleMs + 10_000));
    const final = await attemptsOf(s, o);
    record('H1-10', { afterSend, immediately, whileLagging, sentWhileLagging, final, sent: f.sent, alerts: await alertsOf(s, o) });
    expect(afterSend).toEqual(['uncertain']);
    expect(immediately).toBe('inconclusive'); // settle window counts from the send (claimed_at), not from the intent
    expect(whileLagging).toEqual(['uncertain']); // blocked, surfaced, awaiting evidence or an authorized decision
    expect(sentWhileLagging).toBe(1);
    expect(await alertsOf(s, o)).toEqual(expect.arrayContaining(['shopify_writeback_resend_authorization']));
    expect(final).toEqual([expect.objectContaining({ state: 'reconciled_created', shopify_fulfillment_id: f.fulfillments[0].id })]);
    expect(f.sent).toBe(1);
    expect(f.fulfillments).toHaveLength(1);
  });

  it('H1-11 an immediate timeout (hanging fulfillmentCreate) is bounded below pendingStaleMs, recorded uncertain by its own process and never re-sent', async () => {
    expect(T.httpTimeoutMs).toBeLessThan(T.pendingStaleMs); // production invariant (defaults)
    const saved = T.httpTimeoutMs;
    T.httpTimeoutMs = 300;
    try {
      const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }]);
      const f = fake(o, { mutation: 'hang' }); // created in Shopify, response never arrives
      const t0 = Date.now();
      const outcome = await actual.writeShopifyFulfillment(req(s, o));
      const elapsedMs = Date.now() - t0;
      const detail = await withTenant(s.shopId, (trx) => trx('shopify_fulfillment_writebacks').where({ lasyncro_order_id: o.orderId }).first('state', 'outcome_detail'));
      const blocked = await actual.writeShopifyFulfillment(req(s, o));
      for (let i = 1; i <= 3; i++) await actual.runShopifyWritebackRecoveryCycle(later(T.pendingStaleMs + i * 1000));
      const final = await attemptsOf(s, o);
      record('H1-11', { outcome, elapsedMs, detail, blocked, final, sent: f.sent });
      expect(outcome).toBe('uncertain');
      expect(elapsedMs).toBeLessThan(10_000);
      expect(detail).toMatchObject({ state: 'uncertain' });
      expect(String(detail.outcome_detail)).toMatch(/SHOPIFY_WRITEBACK_TIMEOUT/);
      expect(blocked).toBe('blocked_unresolved_attempt');
      expect(f.sent).toBe(1);
      expect(final).toEqual([expect.objectContaining({ state: 'reconciled_created', shopify_fulfillment_id: f.fulfillments[0].id })]);
      expect(f.fulfillments).toHaveLength(1);
    } finally {
      T.httpTimeoutMs = saved;
    }
  });

  it('H1-12 stale pending + lagging Shopify: passes never re-send; authorization is owner/admin-only, needs a note and settled evidence', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }]);
    const f = fake(o, { lag: true });
    const claimedAt = new Date(Date.now() - T.pendingStaleMs - 60_000); // the process died mid-call 11 minutes ago
    const attemptId = await insertAttempt(s, o, { state: 'pending', createdAt: claimedAt, claimedAt });
    landedButLagging(f, o, claimedAt); // ...but its fulfillment DID land; Shopify's reads lag
    await actual.runShopifyWritebackRecoveryCycle(new Date()); // stale → uncertain
    const afterStale = await attemptsOf(s, o);
    for (let i = 0; i < 3; i++) await actual.runShopifyWritebackRecoveryCycle(later(T.notCreatedSettleMs + i * 1000));
    const afterPasses = await statesOf(s, o);
    const http = {
      operator: r2(await resolve(s.fx.A.token, o, attemptId, { action: 'authorize_resend', note: 'x' })),
      noNote: r2(await resolve(s.fx.shop.ownerToken, o, attemptId, { action: 'authorize_resend', note: ' ' })),
      // real time: claimed 11 min ago < 15 min settle window → not proven; nothing changes
      ownerTooEarly: r2(await resolve(s.fx.shop.ownerToken, o, attemptId, { action: 'authorize_resend', note: 'looks unfulfilled' })),
    };
    const afterHttp = await statesOf(s, o);
    catchUp(f);
    await actual.runShopifyWritebackRecoveryCycle(later(T.notCreatedSettleMs + 10_000));
    const final = await attemptsOf(s, o);
    record('H1-12', { afterStale, afterPasses, http, afterHttp, final, sent: f.sent });
    expect(afterStale).toEqual([expect.objectContaining({ state: 'uncertain', resolution_source: 'recovery' })]);
    expect(afterPasses).toEqual(['uncertain']);
    expect(http).toEqual({
      operator: { status: 403, error: 'ACTION_FORBIDDEN' },
      noNote: { status: 400, error: 'WRITEBACK_RESOLUTION_NOTE_REQUIRED' },
      ownerTooEarly: { status: 409, error: 'WRITEBACK_RESEND_NOT_PROVEN' },
    });
    expect(afterHttp).toEqual(['uncertain']);
    expect(f.sent).toBe(0); // never re-sent by recovery or by a refused authorization
    expect(final).toEqual([expect.objectContaining({ state: 'reconciled_created' })]);
  });

  it('H1-13 repeated and concurrent recovery passes: one send per queued intent; uncertain attempts are never sent', async () => {
    const s = await shop();
    const o1 = await order(s, [{ v: 0, q: 1 }]); const f1 = fake(o1);
    await insertAttempt(s, o1, { state: 'queued', createdAt: new Date(Date.now() - 5 * 60_000) });
    const o2 = await order(s, [{ v: 0, q: 1 }]); const f2 = fake(o2, { mutation: 'timeout', lag: true });
    await expect(actual.writeShopifyFulfillment(req(s, o2))).resolves.toBe('uncertain');
    await Promise.all(Array.from({ length: 5 }, () => actual.runShopifyWritebackRecoveryCycle(later(T.notCreatedSettleMs + 1000))));
    for (let i = 0; i < 3; i++) await actual.runShopifyWritebackRecoveryCycle(later(T.notCreatedSettleMs + 2000 + i * 1000));
    const result = { o1: await statesOf(s, o1), o2: await statesOf(s, o2), sent1: f1.sent, sent2: f2.sent };
    record('H1-13', result);
    expect(result).toEqual({ o1: ['succeeded'], o2: ['uncertain'], sent1: 1, sent2: 1 });
    expect(f1.fulfillments).toHaveLength(1);
  });

  it('H1-14 truncated or page-less Shopify results are never evidence: nothing is sent and nothing is concluded', async () => {
    const s = await shop();
    // (a/b) direct writeback against a paginated or page-less scope → nothing sent
    const a = await order(s, [{ v: 0, q: 1 }]); const fa = fake(a, { truncate: 'fos' });
    const b = await order(s, [{ v: 0, q: 1 }]); const fb = fake(b, { truncate: 'noPageInfo' });
    const outA = await actual.writeShopifyFulfillment(req(s, a));
    const outB = await actual.writeShopifyFulfillment(req(s, b));
    // (c) queued intent whose fulfillment-order line items are paginated → skipped (terminal, nothing sent) + alerted
    const c = await order(s, [{ v: 0, q: 1 }]); const fc = fake(c, { truncate: 'foLines' });
    await insertAttempt(s, c, { state: 'queued', createdAt: new Date(Date.now() - 5 * 60_000) });
    await actual.runShopifyWritebackRecoveryCycle(new Date());
    // (d) uncertain, "nothing created" — but the plain fulfillments list is a full page (possibly truncated)
    const d = await order(s, [{ v: 0, q: 1 }]); const fd = fake(d, { mutation: 'timeout' });
    await expect(actual.writeShopifyFulfillment(req(s, d))).resolves.toBe('uncertain');
    fd.fulfillments = []; fd.open = { [String(d.lines[0].shopifyLineId)]: 1 }; fd.truncate = 'fullFulfillmentsPage';
    const dId = (await attemptsOf(s, d))[0].attempt_id;
    const outD = await actual.reconcileUncertainWriteback(s.shopId, dId, later(T.notCreatedSettleMs + 1000));
    const authD = await actual.authorizeWritebackResend({ shopId: s.shopId, lasyncroOrderId: d.orderId, attemptId: dId,
      userId: s.fx.shop.ownerId, note: 'resend', now: later(T.notCreatedSettleMs + 2000) });
    // (e) uncertain with exactly one matching fulfillment — but its line items are paginated
    const e = await order(s, [{ v: 0, q: 1 }]); const fe = fake(e, { mutation: 'timeout' });
    await expect(actual.writeShopifyFulfillment(req(s, e))).resolves.toBe('uncertain');
    fe.truncate = 'fLines';
    const outE = await actual.reconcileUncertainWriteback(s.shopId, (await attemptsOf(s, e))[0].attempt_id, later(T.notCreatedSettleMs + 1000));
    const result = {
      outA, outB, c: await statesOf(s, c), cAlerts: await alertsOf(s, c), outD, authD: authD.body, d: await statesOf(s, d),
      outE, e: await statesOf(s, e), sent: [fa.sent, fb.sent, fc.sent, fd.sent, fe.sent],
    };
    record('H1-14', result);
    expect(result).toEqual({
      outA: 'skipped_incomplete_scope', outB: 'skipped_incomplete_scope',
      c: ['skipped'], cAlerts: ['shopify_writeback_skipped_incomplete'],
      outD: 'inconclusive', authD: { error: 'WRITEBACK_RESEND_NOT_PROVEN', outcome: 'inconclusive' }, d: ['uncertain'],
      outE: 'inconclusive', e: ['uncertain'],
      sent: [0, 0, 0, 1, 1], // d and e: only their original (lost) sends
    });
    expect(authD.httpStatus).toBe(409);
  });

  it('H1-15 >500 older unresolved attempts (dead-connection queued + inconclusive uncertain) never starve a newer queued intent; the paged locator is validated', async () => {
    const s = await shop();
    const N_QUEUED = 300; const N_UNCERTAIN = 300;
    const old = new Date(Date.now() - 2 * 86_400_000);
    const orderIds = Array.from({ length: N_QUEUED + N_UNCERTAIN }, () => crypto.randomUUID());
    const queuedIds: string[] = []; const uncertainIds: string[] = [];
    await withTenant(s.shopId, async (trx) => {
      const rows = orderIds.map((id) => ({
        lasyncro_order_id: id, shop_id: s.shopId, payment_state: 'paid', currency: 'USD', total_price: '10.00', subtotal_price: '10.00',
        total_tax: '0.00', order_created_at: old, order_updated_at: old, created_at: old, updated_at: old,
        shipping_name: 'Backlog', shipping_address1: '1 Fixture St', shipping_city: 'Testville', shipping_zip: '90210',
        shipping_country_code: 'US', shipping_phone: '+15555550100',
      }));
      for (let i = 0; i < rows.length; i += 200) await trx('orders').insert(rows.slice(i, i + 200));
      const attempts = orderIds.map((orderId, i) => {
        const attemptId = crypto.randomUUID();
        (i < N_QUEUED ? queuedIds : uncertainIds).push(attemptId);
        return {
          attempt_id: attemptId, shop_id: s.shopId, lasyncro_order_id: orderId, state: i < N_QUEUED ? 'queued' : 'pending',
          // unknown to the Shopify fake → every read fails (a shop whose connection is gone)
          request: JSON.stringify({ expectedRemaining: { '1': 1 }, externalOrderId: `9${i}` }),
          created_at: old, ...(i < N_QUEUED ? {} : { claimed_at: old }),
        };
      });
      for (let i = 0; i < attempts.length; i += 200) await trx('shopify_fulfillment_writebacks').insert(attempts.slice(i, i + 200));
      await trx('shopify_fulfillment_writebacks').whereIn('attempt_id', uncertainIds).update({ state: 'uncertain', resolution_source: 'recovery' });
    });
    // The newer, perfectly eligible intent.
    const o = await order(s, [{ v: 0, q: 1 }]); const f = fake(o);
    const newId = await insertAttempt(s, o, { state: 'queued', createdAt: new Date(Date.now() - 5 * 60_000) });
    // 0241's locator (oldest 500 only) would never have reached it.
    const legacy = (await systemQuery(db.raw('SELECT attempt_id FROM public.list_unresolved_shopify_writebacks()'))).rows.map((r: any) => r.attempt_id);
    const pass1 = await actual.runShopifyWritebackRecoveryCycle(new Date());
    const afterPass1 = { states: await statesOf(s, o), sent: f.sent };
    const passes = [pass1];
    for (let i = 0; i < 4; i++) passes.push(await actual.runShopifyWritebackRecoveryCycle(new Date()));
    const uncertainAlerted = await withTenant(s.shopId, async (trx) => Number((await trx('alerts')
      .where({ shop_id: s.shopId, alert_type: 'shopify_writeback_uncertain' }).whereIn('entity_id', orderIds.slice(N_QUEUED))
      .count<{ n: string }>('* as n').first())?.n ?? 0));
    const backlogStates = await withTenant(s.shopId, async (trx) => (await trx('shopify_fulfillment_writebacks')
      .whereIn('lasyncro_order_id', orderIds).select('state').count<any[]>('* as n').groupBy('state').orderBy('state'))
      .map((r: any) => `${r.state}:${r.n}`));
    const locatorChecks = {
      badState: await systemQuery(db.raw(`SELECT * FROM public.list_unresolved_shopify_writebacks_page(ARRAY['succeeded'], NULL, NULL, 10)`)).then(() => 'ok', (e: any) => e.code),
      halfCursor: await systemQuery(db.raw(`SELECT * FROM public.list_unresolved_shopify_writebacks_page(ARRAY['queued'], now(), NULL, 10)`)).then(() => 'ok', (e: any) => e.code),
      clamped: Number((await systemQuery(db.raw(`SELECT count(*) AS n FROM public.list_unresolved_shopify_writebacks_page(ARRAY['queued','pending','uncertain'], NULL, NULL, 100000)`))).rows[0].n),
      columns: Object.keys((await systemQuery(db.raw(`SELECT * FROM public.list_unresolved_shopify_writebacks_page(ARRAY['queued'], NULL, NULL, 1)`))).rows[0] ?? {}).sort(),
    };
    record('H1-15', { legacyHasNew: legacy.includes(newId), afterPass1, passes, uncertainAlerted, backlogStates, locatorChecks });
    expect(legacy).toHaveLength(500);
    expect(legacy.includes(newId)).toBe(false); // the starvation the old locator had
    expect(afterPass1).toEqual({ states: ['succeeded'], sent: 1 }); // reached in the FIRST pass despite the backlog
    expect(pass1.examined).toBeGreaterThanOrEqual(N_QUEUED + 1 + Math.min(N_UNCERTAIN, T.uncertainReconcileBudget));
    expect(passes.map((p) => p.uncertainExamined)).toEqual(passes.map(() => T.uncertainReconcileBudget)); // bounded per pass
    expect(uncertainAlerted).toBe(N_UNCERTAIN); // the rotating cursor reached every uncertain attempt within 5 passes
    expect(backlogStates).toEqual([`queued:${N_QUEUED}`, `uncertain:${N_UNCERTAIN}`]); // nothing concluded or sent
    expect(f.sent).toBe(1);
    expect(locatorChecks).toEqual({ badState: 'P0001', halfCursor: 'P0001', clamped: 500, columns: ['attempt_id', 'created_at', 'shop_id'] });
  });
});

const r2 = (res: request.Response) => (res.body?.error ? { status: res.status, error: res.body.error } : { status: res.status });

describe('D4-C — anomaly closure needs evidence for that anomaly', () => {
  const open = async (s: S, o: O, type: string) => {
    await withTenant(s.shopId, (trx) => retireResolvedAlerts(trx, s.shopId));
    return Number((await withTenant(s.shopId, (trx) => trx('alerts')
      .where({ shop_id: s.shopId, entity_id: o.orderId, alert_type: type, is_active: true }).count<{ n: string }[]>('* as n')))[0].n);
  };

  it('closes an unmapped line only when that same fulfillment maps completely', async () => {
    const s = await shop();
    const o = await order(s, [{ v: 0, q: 1 }]);
    const id = shopifyId();
    const extra = { ...o, lines: [...o.lines, { ...o.lines[0], shopifyLineId: shopifyId() }] };
    await fulfill(s, extra, { id, lines: [{ i: 0, q: 1 }, { i: 1, q: 1 }] });
    expect(await open(s, o, 'fulfillment_line_unmapped')).toBe(1);
    await fulfill(s, o, { id: shopifyId(), lines: [{ i: 0, q: 1 }] }); // another shipment proves nothing about it
    expect(await open(s, o, 'fulfillment_line_unmapped')).toBe(1);
    await fulfill(s, o, { id, topic: 'fulfillments/update', lines: [{ i: 0, q: 1 }] });
    expect(await open(s, o, 'fulfillment_line_unmapped')).toBe(0);
  });

  it('keeps a cancellation open until per-line and stock evidence cover every unit', async () => {
    const s = await shop();
    const o = await order(s, [{ v: 0, q: 1 }]);
    const id = shopifyId();
    await fulfill(s, o, { id, lines: [{ i: 0, q: 1 }] });
    await fulfill(s, o, { id, topic: 'fulfillments/update', status: 'cancelled', lines: [{ i: 0, q: 1 }] });
    expect(await open(s, o, 'fulfillment_zero_after_cancellation')).toBe(1);
    await fulfill(s, o, { id: shopifyId(), lines: [{ i: 0, q: 1 }] });
    expect(await open(s, o, 'fulfillment_zero_after_cancellation')).toBe(0);
  });

  it('never closes on the fulfilled status alone', async () => {
    const s = await shop();
    const o = await order(s, [{ v: 0, q: 1 }]);
    await withTenant(s.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_fulfillment_status').where({ lasyncro_order_id: o.orderId }).update({ status: 'fulfilled' });
      await trx('alerts').insert({
        shop_id: s.shopId, alert_key: `d4c:${o.orderId}`, source: 'shopify_fulfillment', alert_type: 'fulfillment_backfill_partial',
        severity: 'warning', title: 't', message: 'm', entity_id: o.orderId, entity_type: 'order', is_active: true,
        category: 'data_trust', audience: 'operator',
      });
    });
    expect(await open(s, o, 'fulfillment_backfill_partial')).toBe(1);
  });
});

// Data-request automation, owner-ratified 2026-12-29: a review never expires, and only the owner's
// receipt confirmation hands a data request over.
describe('D4-C — an outstanding data request stays with the merchant', () => {
  it('a lapsed review window hands over neither a downloaded nor an untouched review', async () => {
    const s = await shop();
    const past = new Date(Date.now() - 60_000);
    const make = (downloaded: Date | null) => withTenant(s.shopId, async (trx) => (await trx('shopify_privacy_requests').insert({
      shop_id: s.shopId, shop_domain: s.shopDomain, event_id: crypto.randomUUID(), topic: 'customers/data_request',
      customer_numeric_id: '4242', status: 'REVIEW_REQUIRED', review_available_until: past, review_downloaded_at: downloaded,
      deadline_at: new Date(Date.now() + 3_600_000), installation_id: 1, installation_epoch: 0,
    }).returning('id'))[0].id as string);
    const reviewed = await make(past);
    const untouched = await make(null);
    await runShopifyPrivacyRecoveryCycle();
    const read = (id: string) => withTenant(s.shopId, (trx) => trx('shopify_privacy_requests').where({ id }).first('status', 'error_code'));
    expect(await read(reviewed)).toEqual({ status: 'REVIEW_REQUIRED', error_code: null });
    expect(await read(untouched)).toEqual({ status: 'REVIEW_REQUIRED', error_code: null });
  });
});

describe('D4-C review blockers — closure evidence', () => {
  const raise = (s: S, o: O, type: string) => withTenant(s.shopId, (trx) => trx('alerts').insert({
    shop_id: s.shopId, alert_key: `d4c:${type}:${o.orderId}`, source: 'shopify_fulfillment', alert_type: type,
    severity: 'warning', title: 't', message: 'm', entity_id: o.orderId, entity_type: 'order', is_active: true,
    category: 'data_trust', audience: 'operator',
  }));
  const open = async (s: S, o: O, type: string) => {
    await withTenant(s.shopId, (trx) => retireResolvedAlerts(trx, s.shopId));
    return (await withTenant(s.shopId, (trx) => trx('alerts')
      .where({ shop_id: s.shopId, entity_id: o.orderId, alert_type: type, is_active: true }))).length;
  };

  it('an empty line list does not reconcile an unmapped line', async () => {
    const s = await shop();
    const o = await order(s, [{ v: 0, q: 1 }]);
    const id = shopifyId();
    const extra = { ...o, lines: [...o.lines, { ...o.lines[0], shopifyLineId: shopifyId() }] };
    await fulfill(s, extra, { id, lines: [{ i: 0, q: 1 }, { i: 1, q: 1 }] });
    await fulfill(s, o, { id, topic: 'fulfillments/update', lines: [] });
    expect(await open(s, o, 'fulfillment_line_unmapped')).toBe(1);
  });

  it('removals on an order with imported history do not prove custody', async () => {
    const s = await shop();
    const o = await order(s, [{ v: 0, q: 1 }]);
    await fulfill(s, o, { id: shopifyId(), lines: [{ i: 0, q: 1 }] });
    expect(await removals(s, o)).toBe(1); // line evidence and a removal both exist
    await withTenant(s.shopId, (trx) => trx('domain_events').insert({
      shop_id: s.shopId, event_type: 'orders/fulfillment_updated', event_payload: { order_id: o.orderId, status: 'partially_fulfilled' },
      event_time: new Date(), event_version: 1, external_event_id: `${o.orderId}:partially_fulfilled:backfill`,
    }));
    await raise(s, o, 'fulfillment_backfill_partial');
    expect(await open(s, o, 'fulfillment_backfill_partial')).toBe(1);
  });
});

describe('D4-C review blockers — signed data request to evidenced completion', () => {
  it('a confirmed export hands off to the founder, who completes it with evidence', async () => {
    const s = await shop();
    const payload = JSON.stringify({ shop_domain: s.shopDomain, customer: { id: 9911 } });
    const eventId = crypto.randomUUID();
    await request(app).post('/api/v1/shopify/webhooks').set('Content-Type', 'application/json')
      .set('X-Shopify-Topic', 'customers/data_request').set('X-Shopify-Shop-Domain', s.shopDomain)
      .set('X-Shopify-Webhook-Id', eventId).set('X-Shopify-Triggered-At', new Date().toISOString())
      .set('X-Shopify-Hmac-Sha256', crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!).update(payload).digest('base64'))
      .send(payload).expect(200);
    const read = () => withTenant(s.shopId, (trx) => trx('shopify_privacy_requests').where({ event_id: eventId }).first());
    await runShopifyPrivacyRecoveryCycle();
    const { id, status } = await read();
    expect(status).toBe('REVIEW_REQUIRED');
    await request(app).get(`/api/v1/settings/shop/privacy-requests/${id}/review-export`)
      .set(bearer(s.fx.shop.ownerToken)).expect(200);
    await runShopifyPrivacyRecoveryCycle();
    const downloaded = await read();
    expect(downloaded).toMatchObject({ status: 'REVIEW_REQUIRED', error_code: null, receipt_confirmed_at: null,
      review_downloaded_at: expect.any(Date), export_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });

    const admin = knexFactory({ client: 'pg', pool: { min: 0, max: 1 }, connection: {
      host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
      user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD } });
    try {
      const done = (result: string) => ({ result, evidence_ref: 'case-d4c-1', verified_at: new Date().toISOString() });
      const complete = (evidence: object) => admin.raw(
        'SELECT public.complete_shopify_privacy_request(?, ?::uuid, ?, ?::jsonb) AS outcome',
        [s.shopId, id, 'founder-test', JSON.stringify(evidence)]);
      const evidence = { historical_application_logs: done('verified_absent'), external_label_files: done('verified_absent'),
        database_review: done('fulfilled'), full_data_export: done('fulfilled') };
      // A download alone gives the founder nothing to complete.
      await expect(complete(evidence)).rejects.toThrow(/PRIVACY_COMPLETION_NOT_ELIGIBLE/);
      const confirmed = await request(app).post(`/api/v1/settings/shop/privacy-requests/${id}/confirm-receipt`)
        .set(bearer(s.fx.shop.ownerToken)).send({ exportSha256: downloaded.export_sha256 }).expect(200);
      // No verified log coverage is recorded here, so the confirmed request is a founder exception.
      expect(confirmed.body).toEqual({ status: 'ESCALATED' });
      expect(await read()).toMatchObject({ status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING',
        exception_reason: 'LOG_COVERAGE_UNVERIFIED', receipt_confirmed_at: expect.any(Date) });
      await expect(complete({})).rejects.toThrow(/PRIVACY_COMPLETION_EVIDENCE/);
      await complete(evidence);
      expect((await read()).status).toBe('COMPLETED');
    } finally { await admin.destroy(); }
  });
});

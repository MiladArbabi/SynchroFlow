/**
 * SF-PACK-B2-1-FULFILLMENT-INTEGRITY-033 — line-accurate Shopify fulfillment (contract 031 C1–C8), acceptance suite.
 *
 * Promotes the 031 diagnostic scenarios S1–S6 and adds S7–S16. Real path: orders seeded with Shopify line GIDs
 * (order_line_items.external_line_item_id, as orders.create writes them) → optional release / pick / pack through
 * the real WMS routes → HMAC-signed `fulfillments/create|update` to POST /api/v1/shopify/webhooks → real projection
 * (pumpEvents → processDomainEvent → orders.fulfilled). Disposable database only.
 */
import { retireResolvedAlerts } from 'api-src/services/alerts/operationalAlertLifecycle';
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant, runWithTenantContext } from '@lasyncro/backend-core/db.js';
import { processDomainEvent } from 'api-src/events/processDomainEvent';
import { app, claim, complete, fixture, pumpEvents } from './pick-assign-sf-01.fixture';

const mockDispatchNotification = jest.fn().mockResolvedValue(undefined);
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: (...args: unknown[]) => mockDispatchNotification(...args),
}));
jest.setTimeout(600_000);
const savedWebhookSecret = process.env.SHOPIFY_WEBHOOK_SECRET;
beforeAll(() => { process.env.SHOPIFY_WEBHOOK_SECRET = savedWebhookSecret || 'sf033-test-webhook-secret'; });
afterAll(async () => {
  if (savedWebhookSecret === undefined) delete process.env.SHOPIFY_WEBHOOK_SECRET; else process.env.SHOPIFY_WEBHOOK_SECRET = savedWebhookSecret;
  await db.destroy();
});
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
let seq = 0;
const shopifyId = () => Number(`${Date.now() % 1_000_000_000}${String(++seq).padStart(3, '0')}`); // ≤ 12 digits, JSON-safe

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

/** An order with Shopify line GIDs; lines = [{ v: variant index, q: quantity }]. */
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

/** Release the order; pick the given line indexes (all by default); optionally complete pick and pack everything. */
async function warehouse(s: S, o: O, opts: { pick: number[] | 'all'; pack: boolean }) {
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(s.fx.shop.ownerToken)).send({ priority_order_ids: [o.orderId], exclusive: true });
  expect(rel.status).toBe(201);
  const batchId = rel.body.pick_batch_id as string;
  const allocs = await withTenant(s.shopId, (trx) => trx('pick_reservation_allocations').where({ shop_id: s.shopId, pick_batch_id: batchId }).select('*'));
  const gen = (await claim(s.fx.C.token, batchId)).body.pick_claim_generation;
  const pickIdx = opts.pick === 'all' ? o.lines.map((_l, i) => i) : opts.pick;
  for (const a of allocs) {
    const idx = o.lines.findIndex((l) => l.lineId === a.lasyncro_line_item_id);
    if (!pickIdx.includes(idx)) continue;
    const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(s.fx.C.token)).send({
      pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
      reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: Number(a.quantity),
      pick_claim_generation: gen,
    });
    expect(pick.status).toBe(201);
  }
  if (!opts.pack) return;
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

type FulfillLine = { i: number; q: number } | { raw: number; q: number };

/** One Shopify fulfillment webhook (REST Fulfillment object). */
async function fulfill(s: S, o: O, f: { id: number; status?: string; topic?: string; lines: FulfillLine[]; webhookId?: string; at?: Date }) {
  const lastEventId = Number((await withTenant(s.shopId, (trx) => trx('domain_events').where({ shop_id: s.shopId }).max<{ m: string }>('id as m').first()))?.m ?? 0);
  const iso = (f.at ?? new Date()).toISOString();
  const rawBody = JSON.stringify({
    id: f.id, order_id: Number(o.externalOrderId), status: f.status ?? 'success', created_at: iso, updated_at: iso, location_id: LOCATION,
    line_items: f.lines.map((x) => ({ id: 'raw' in x ? x.raw : o.lines[x.i].shopifyLineId, quantity: x.q, variant_id: null })),
  });
  const webhookId = f.webhookId ?? crypto.randomUUID();
  const hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!).update(Buffer.from(rawBody, 'utf8')).digest('base64');
  const hook = await request(app).post('/api/v1/shopify/webhooks')
    .set('Content-Type', 'application/json').set('X-Shopify-Topic', f.topic ?? 'fulfillments/create')
    .set('X-Shopify-Shop-Domain', s.shopDomain).set('X-Shopify-Webhook-Id', webhookId)
    .set('X-Shopify-Hmac-Sha256', hmac).send(rawBody);
  let projectionError: string | null = null;
  try { await pumpEvents(s.shopId, lastEventId); } catch (e) { projectionError = e instanceof Error ? e.message.slice(0, 160) : String(e); }
  return { webhookId, http: hook.status, projectionError };
}

/** A synthetic domain event (historical backfill or a legacy event shape), projected through the real engine. */
async function domainEvent(s: S, o: O, e: { type: string; payload: Record<string, unknown>; externalEventId: string }) {
  const lastEventId = Number((await withTenant(s.shopId, (trx) => trx('domain_events').where({ shop_id: s.shopId }).max<{ m: string }>('id as m').first()))?.m ?? 0);
  await withTenant(s.shopId, (trx) => trx('domain_events').insert({
    shop_id: s.shopId, event_type: e.type, event_payload: { order_id: o.externalOrderId, ...e.payload },
    event_time: new Date(), event_version: 1, external_event_id: e.externalEventId,
  }));
  let projectionError: string | null = null;
  try { await pumpEvents(s.shopId, lastEventId); } catch (err) { projectionError = err instanceof Error ? err.message.slice(0, 160) : String(err); }
  return { projectionError };
}

async function snapshot(s: S, o: O) {
  return withTenant(s.shopId, async (trx) => {
    const lineStatus = await Promise.all(o.lines.map(async (l) =>
      (await trx('order_line_item_warehouse_status').where({ lasyncro_line_item_id: l.lineId }).first('status'))?.status ?? null));
    const fulfillmentRow = await trx('order_fulfillment_status').where({ lasyncro_order_id: o.orderId }).first('status', 'fulfilled_at');
    const warehouse = (await trx('order_warehouse_status').where({ lasyncro_order_id: o.orderId }).first('status'))?.status ?? null;
    // Legacy first removal (reference order_line_item) + linked increments (0239 fulfillment_removal_increments).
    const removal = await Promise.all(o.lines.map(async (l) => Math.abs(Number((await trx('inventory_movements')
      .where({ shop_id: s.shopId, movement_type: 'fulfillment_removal' })
      .where((q: any) => q.where({ reference_type: 'order_line_item', reference_id: l.lineId })
        .orWhere((q2: any) => q2.where({ reference_type: 'fulfillment_removal_increment' })
          .whereIn('reference_id', trx('fulfillment_removal_increments').where({ shop_id: s.shopId, lasyncro_line_item_id: l.lineId }).select('increment_id'))))
      .sum<{ q: string }>('quantity_delta as q').first())?.q ?? 0))));
    const restock = Number((await trx('inventory_movements')
      .where({ shop_id: s.shopId }).whereIn('reference_id', o.lines.map((l) => l.lineId)).where('quantity_delta', '>', 0)
      .count<{ n: string }>('* as n').first())?.n ?? 0);
    const conflicts = (await trx('inventory_reconciliation_conflicts').where({ shop_id: s.shopId, lasyncro_order_id: o.orderId })
      .orderBy(['conflict_type', 'lasyncro_line_item_id']).select('conflict_type', 'lasyncro_line_item_id', 'quantity', 'status'))
      .map((c: any) => ({ type: c.conflict_type, line: o.lines.findIndex((l) => l.lineId === c.lasyncro_line_item_id), quantity: Number(c.quantity) }));
    const alerts = (await trx('alerts').where({ shop_id: s.shopId, source: 'shopify_fulfillment', entity_id: o.orderId }).pluck('alert_type')).sort();
    const failures = Number((await trx('domain_event_projection_failures').where({ shop_id: s.shopId }).count<{ n: string }>('* as n').first())?.n ?? 0);
    const ledger = (await trx('order_line_shopify_fulfillments').where({ shop_id: s.shopId, lasyncro_order_id: o.orderId })
      .orderBy(['shopify_fulfillment_id', 'external_line_item_id']).select('*'))
      .map((r: any) => ({ fid: r.shopify_fulfillment_id, line: o.lines.findIndex((l) => l.lineId === r.lasyncro_line_item_id), quantity: r.quantity, status: r.fulfillment_status }));
    const revenue = (await trx('order_revenue_units').where({ lasyncro_order_id: o.orderId }).select('lasyncro_variant_id', 'fulfilled_quantity'));
    return { lineStatus, fulfillment: fulfillmentRow?.status ?? null, fulfilledAt: fulfillmentRow?.fulfilled_at ?? null, warehouse, removal, restock, conflicts, alerts, failures, ledger, revenue };
  });
}
const record = (name: string, v: unknown) => console.log(`[SF033] ${name} ${JSON.stringify(v)}`);
// F2 (owner-ratified): order_line_item_warehouse_status is PHYSICAL-only. A Shopify fulfillment — partial or complete —
// never marks a line 'shipped'; Shopify-fulfilled quantities live in the ledger (snapshot.ledger / removal).
const notShipped = expect.not.stringMatching(/^shipped$/);

describe('033 — line-accurate Shopify fulfillment (031 contract S1–S6)', () => {
  it('S1 unpicked order, partial fulfillment of L0 (1 of 2) → only 1 unit of L0 removed; nothing shipped; partially_fulfilled', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 2 }, { v: 1, q: 1 }]);
    const r = await fulfill(s, o, { id: shopifyId(), lines: [{ i: 0, q: 1 }] });
    const snap = await snapshot(s, o); record('S1', { ...r, ...snap });
    expect(r.projectionError).toBeNull();
    expect(snap).toMatchObject({ lineStatus: [notShipped, notShipped], fulfillment: 'partially_fulfilled', removal: [1, 0], failures: 0 });
  });

  it('S2 partially picked (L0 picked, L1 not), fulfillment of L1 → L1 removed+shipped; L0 untouched; partially_fulfilled', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }, { v: 1, q: 1 }]);
    await warehouse(s, o, { pick: [0], pack: false });
    const r = await fulfill(s, o, { id: shopifyId(), lines: [{ i: 1, q: 1 }] });
    const snap = await snapshot(s, o); record('S2', { ...r, ...snap });
    expect(snap).toMatchObject({ lineStatus: [notShipped, notShipped], fulfillment: 'partially_fulfilled', removal: [0, 1], failures: 0 });
  });

  it('S3 packed order, fulfillment of L0 only → L0 shipped, L1 not; no removal (picked); partially_fulfilled; warehouse stays packed', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }, { v: 1, q: 1 }]);
    await warehouse(s, o, { pick: 'all', pack: true });
    const r = await fulfill(s, o, { id: shopifyId(), lines: [{ i: 0, q: 1 }] });
    const snap = await snapshot(s, o); record('S3', { ...r, ...snap });
    expect(snap).toMatchObject({ lineStatus: [notShipped, notShipped], fulfillment: 'partially_fulfilled', removal: [0, 0], warehouse: 'packed', failures: 0 });
  });

  it('S4a packed order, F1{L0} then F2{L1} → both shipped; fulfilled; no removal', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }, { v: 1, q: 1 }]);
    await warehouse(s, o, { pick: 'all', pack: true });
    await fulfill(s, o, { id: shopifyId(), lines: [{ i: 0, q: 1 }] });
    const r = await fulfill(s, o, { id: shopifyId(), lines: [{ i: 1, q: 1 }] });
    const snap = await snapshot(s, o); record('S4a', { ...r, ...snap });
    expect(snap).toMatchObject({ lineStatus: [notShipped, notShipped], fulfillment: 'fulfilled', removal: [0, 0], warehouse: 'packed', failures: 0 });
  });

  it('S4b unpicked order, one fulfillment covering every line → removal equals ordered quantity; all shipped; fulfilled', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 2 }, { v: 1, q: 1 }]);
    const r = await fulfill(s, o, { id: shopifyId(), lines: [{ i: 0, q: 2 }, { i: 1, q: 1 }] });
    const snap = await snapshot(s, o); record('S4b', { ...r, ...snap });
    expect(snap).toMatchObject({ lineStatus: [notShipped, notShipped], fulfillment: 'fulfilled', removal: [2, 1], failures: 0 });
    expect(snap.fulfilledAt).not.toBeNull();
  });

  it('S5 duplicates/overlap: same webhook twice, then fulfillments/update of the same fulfillment → counted once', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 2 }, { v: 1, q: 1 }]);
    const fid = shopifyId();
    const first = await fulfill(s, o, { id: fid, lines: [{ i: 0, q: 1 }] });
    const dup = await fulfill(s, o, { id: fid, lines: [{ i: 0, q: 1 }], webhookId: first.webhookId });
    const upd = await fulfill(s, o, { id: fid, topic: 'fulfillments/update', lines: [{ i: 0, q: 1 }] });
    const snap = await snapshot(s, o); record('S5', { http: [first.http, dup.http, upd.http], ...snap });
    expect(snap).toMatchObject({ fulfillment: 'partially_fulfilled', removal: [1, 0], failures: 0 });
    expect(snap.ledger).toEqual([{ fid: String(fid), line: 0, quantity: 1, status: 'success' }]);
  });

  it('S6 status coverage: pending / open / error / failure / cancelled fulfillment of L0 → no removal, no shipped, not "cancelled order", no projection failure', async () => {
    const s = await shop();
    const out: Record<string, any> = {};
    for (const status of ['pending', 'open', 'error', 'failure', 'cancelled']) {
      const o = await order(s, [{ v: 0, q: 1 }, { v: 1, q: 1 }]);
      const r = await fulfill(s, o, { id: shopifyId(), status, lines: [{ i: 0, q: 1 }] });
      out[status] = { projectionError: r.projectionError, ...(await snapshot(s, o)) };
    }
    record('S6', out);
    for (const status of Object.keys(out)) {
      expect(out[status]).toMatchObject({ projectionError: null, removal: [0, 0], lineStatus: [notShipped, notShipped], fulfillment: 'pending', failures: 0 });
      expect(out[status].ledger).toEqual([expect.objectContaining({ line: 0, quantity: 1, status })]);
    }
  });
});

describe('033 — additional integrity scenarios', () => {
  it('S7 out-of-order: a newer cancellation delivered before the older success → final state is cancelled; no removal; nothing shipped', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }, { v: 1, q: 1 }]);
    const fid = shopifyId();
    const t1 = new Date(Date.now() - 60_000); const t2 = new Date();
    await fulfill(s, o, { id: fid, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 0, q: 1 }, { i: 1, q: 1 }], at: t2 });
    const late = await fulfill(s, o, { id: fid, status: 'success', lines: [{ i: 0, q: 1 }, { i: 1, q: 1 }], at: t1 });
    const snap = await snapshot(s, o); record('S7', { late, ...snap });
    expect(snap).toMatchObject({ removal: [0, 0], lineStatus: [notShipped, notShipped], fulfillment: 'pending', failures: 0 });
    expect(snap.ledger.map((r: any) => r.status)).toEqual(['cancelled', 'cancelled']);
  });

  it('S7b out-of-order: an older status-only update after a newer success never reverts the success', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }]);
    const fid = shopifyId();
    await fulfill(s, o, { id: fid, status: 'success', lines: [{ i: 0, q: 1 }], at: new Date() });
    await fulfill(s, o, { id: fid, status: 'open', topic: 'fulfillments/update', lines: [{ i: 0, q: 1 }], at: new Date(Date.now() - 60_000) });
    const snap = await snapshot(s, o); record('S7b', snap);
    expect(snap).toMatchObject({ removal: [1], lineStatus: [notShipped], fulfillment: 'fulfilled', failures: 0 });
    expect(snap.ledger[0].status).toBe('success');
  });

  it('S8 multiple fulfillments of different quantities of the same line accumulate exactly (incl. equal-size removals)', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 4 }]);
    const variantId = o.lines[0].variant.lasyncro_variant_id;
    // Physical stock of the variant: ledger sum (physical movement types) vs projection, per location.
    const stock = () => withTenant(s.shopId, async (trx) => {
      const ledger = await trx('inventory_movements').where({ shop_id: s.shopId, lasyncro_variant_id: variantId })
        .whereIn('movement_type', ['opening_balance', 'inbound_purchase', 'manual_adjustment', 'location_transfer', 'fulfillment_removal'])
        .groupBy('location_code').select('location_code', trx.raw('SUM(quantity_delta)::int AS q'));
      const truth = await trx('inventory_truth').where({ shop_id: s.shopId, lasyncro_variant_id: variantId }).select('location_code', 'on_hand_quantity');
      return {
        ledger: Object.fromEntries(ledger.map((r: any) => [r.location_code, Number(r.q)])),
        truth: Object.fromEntries(truth.map((r: any) => [r.location_code, Number(r.on_hand_quantity)])),
      };
    });
    const stock0 = await stock();
    const f1 = shopifyId(); const f2 = shopifyId(); const f3 = shopifyId();
    await fulfill(s, o, { id: f1, lines: [{ i: 0, q: 1 }] });
    const a = await snapshot(s, o);
    await fulfill(s, o, { id: f2, lines: [{ i: 0, q: 1 }] }); // equal-size increment
    const b = await snapshot(s, o);
    await fulfill(s, o, { id: f3, lines: [{ i: 0, q: 2 }] });
    const c = await snapshot(s, o);
    // Replay: repeated deliveries (new webhook ids) and an out-of-order re-delivery of an older fulfillment.
    await fulfill(s, o, { id: f2, topic: 'fulfillments/update', lines: [{ i: 0, q: 1 }] });
    await fulfill(s, o, { id: f1, topic: 'fulfillments/update', lines: [{ i: 0, q: 1 }] });
    await fulfill(s, o, { id: f3, topic: 'fulfillments/update', lines: [{ i: 0, q: 2 }] });
    const d = await snapshot(s, o);
    const stock1 = await stock();
    const links = await withTenant(s.shopId, (trx) => trx('fulfillment_removal_increments as i')
      .join('inventory_movements as m', 'm.lasyncro_inventory_movement_id', 'i.lasyncro_inventory_movement_id')
      .where({ 'i.shop_id': s.shopId, 'i.lasyncro_line_item_id': o.lines[0].lineId })
      .orderBy('i.cumulative_removed_quantity')
      .select('i.lasyncro_order_id', 'i.cumulative_removed_quantity', 'm.reference_type', 'm.reference_id', 'i.increment_id', 'm.quantity_delta'));
    // The trigger must refuse fulfilled → partially_fulfilled without ledger evidence of a partial fulfillment.
    const historyBefore = await withTenant(s.shopId, (trx) => trx('order_fulfillment_history').where({ lasyncro_order_id: o.orderId, status: 'partially_fulfilled' }).count<{ n: string }>('* as n').first());
    const unauthorized = await withTenant(s.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      return trx('order_fulfillment_status').where({ lasyncro_order_id: o.orderId }).update({ status: 'partially_fulfilled', fulfilled_at: null }).returning('status');
    });
    record('S8', { a, b, c, d, stock0, stock1, links, unauthorized });
    expect(a).toMatchObject({ removal: [1], fulfillment: 'partially_fulfilled', lineStatus: [notShipped] });
    expect(b).toMatchObject({ removal: [2], fulfillment: 'partially_fulfilled', lineStatus: [notShipped] });
    expect(c).toMatchObject({ removal: [4], fulfillment: 'fulfilled', lineStatus: [notShipped], failures: 0 });
    expect(c.revenue[0].fulfilled_quantity).toBe(4);
    expect(d).toMatchObject({ removal: [4], fulfillment: 'fulfilled', restock: 0, failures: 0, conflicts: [] });
    // Linked increments: the first removal stays legacy; later ones are linked, deterministic and distinct.
    expect(links.map((l: any) => [l.cumulative_removed_quantity, l.quantity_delta, l.reference_type])).toEqual([
      [2, -1, 'fulfillment_removal_increment'], [4, -2, 'fulfillment_removal_increment'],
    ]);
    for (const l of links) { expect(l.reference_id).toBe(l.increment_id); expect(l.lasyncro_order_id).toBe(o.orderId); }
    // No double debit: exactly 4 units left the ledger and the projection, which still agree per location.
    const sum = (m: Record<string, number>) => Object.values(m).reduce((x, y) => x + y, 0);
    expect(sum(stock0.ledger) - sum(stock1.ledger)).toBe(4);
    expect(sum(stock0.truth) - sum(stock1.truth)).toBe(4);
    expect(stock1.truth).toEqual(stock1.ledger);
    expect(unauthorized).toEqual([{ status: 'fulfilled' }]);
    const historyAfter = await withTenant(s.shopId, (trx) => trx('order_fulfillment_history').where({ lasyncro_order_id: o.orderId, status: 'partially_fulfilled' }).count<{ n: string }>('* as n').first());
    expect(Number(historyAfter?.n)).toBe(Number(historyBefore?.n));
    // D4-C: the split removals (legacy first removal plus linked increments) are closure evidence.
    await withTenant(s.shopId, (trx) => trx('alerts').insert({
      shop_id: s.shopId, alert_key: `d4c:${o.orderId}`, source: 'shopify_fulfillment',
      alert_type: 'fulfillment_line_identity_missing', severity: 'warning', title: 't', message: 'm',
      entity_id: o.orderId, entity_type: 'order', is_active: true, category: 'data_trust', audience: 'operator',
    }));
    await withTenant(s.shopId, (trx) => retireResolvedAlerts(trx, s.shopId));
    expect(await withTenant(s.shopId, (trx) => trx('alerts').where({ alert_key: `d4c:${o.orderId}` }).first('is_active')))
      .toEqual({ is_active: false });
  });

  it('S9 cancellation after a complete fulfillment → no auto-restock; discrepancy per removed line; status unchanged (CD-1) and flagged', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }, { v: 1, q: 1 }]);
    const fid = shopifyId();
    await fulfill(s, o, { id: fid, lines: [{ i: 0, q: 1 }, { i: 1, q: 1 }] });
    const before = await snapshot(s, o);
    await fulfill(s, o, { id: fid, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 0, q: 1 }, { i: 1, q: 1 }] });
    // repeated cancellation notification (new webhook id) must not duplicate the discrepancy
    await fulfill(s, o, { id: fid, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 0, q: 1 }, { i: 1, q: 1 }] });
    const after = await snapshot(s, o); record('S9', { before, after });
    expect(before).toMatchObject({ removal: [1, 1], fulfillment: 'fulfilled' });
    expect(after).toMatchObject({ removal: [1, 1], restock: 0, fulfillment: 'fulfilled', lineStatus: [notShipped, notShipped], failures: 0 });
    expect(after.conflicts).toEqual([
      { type: 'fulfillment_cancelled_after_removal', line: expect.any(Number), quantity: 1 },
      { type: 'fulfillment_cancelled_after_removal', line: expect.any(Number), quantity: 1 },
    ]);
    expect(new Set(after.conflicts.map((c: any) => c.line))).toEqual(new Set([0, 1]));
    expect(after.alerts).toContain('fulfillment_zero_after_cancellation');
  });

  it('S9b cancellation of one of two fulfillments → fulfilled regresses to partially_fulfilled; no restock; demand re-opened', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }, { v: 1, q: 1 }]);
    const f2 = shopifyId();
    await fulfill(s, o, { id: shopifyId(), lines: [{ i: 0, q: 1 }] });
    await fulfill(s, o, { id: f2, lines: [{ i: 1, q: 1 }] });
    const before = await snapshot(s, o);
    await fulfill(s, o, { id: f2, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 1, q: 1 }] });
    const after = await snapshot(s, o); record('S9b', { before, after });
    expect(before).toMatchObject({ fulfillment: 'fulfilled', removal: [1, 1] });
    expect(after).toMatchObject({ fulfillment: 'partially_fulfilled', fulfilledAt: null, removal: [1, 1], restock: 0, failures: 0 });
    expect(after.conflicts).toEqual([{ type: 'fulfillment_cancelled_after_removal', line: 1, quantity: 1 }]);
    const byVariant = Object.fromEntries(after.revenue.map((r: any) => [r.lasyncro_variant_id, r.fulfilled_quantity]));
    expect(byVariant).toEqual({ [o.lines[0].variant.lasyncro_variant_id]: 1, [o.lines[1].variant.lasyncro_variant_id]: 0 });
    // History records the persisted regression (fulfilled → partially_fulfilled) once; a repeated cancellation never
    // re-records 'fulfilled' nor changes physical/discrepancy state. (A same-status partially_fulfilled row per
    // projected event is the existing ingestStatus history semantics, outside this contract.)
    const historyOf = () => withTenant(s.shopId, (trx) => trx('order_fulfillment_history').where({ lasyncro_order_id: o.orderId }).orderBy(['event_occurred_at', 'recorded_at']).pluck('status'));
    const history1 = await historyOf();
    await fulfill(s, o, { id: f2, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 1, q: 1 }] });
    const history2 = await historyOf();
    record('S9b-history', { history1, history2 });
    expect(history1.slice(-2)).toEqual(['fulfilled', 'partially_fulfilled']);
    expect(history2.slice(0, history1.length)).toEqual(history1);
    expect(history2.slice(history1.length).every((h: string) => h === 'partially_fulfilled')).toBe(true);
    expect(history2.filter((h: string) => h === 'fulfilled')).toHaveLength(1);
    expect(await snapshot(s, o)).toMatchObject({ fulfillment: 'partially_fulfilled', restock: 0, removal: [1, 1], conflicts: after.conflicts });
  });

  // S9c REVISED (owner decision W1, SF-PACK-B2-1 commercial/physical integrity): commercial fulfillment is Shopify's.
  // A ledger-backed cancellation after a warehouse-confirmed shipment regresses the COMMERCIAL status and revenue only;
  // the physical shipment, line status and stock are untouched, and the gap is surfaced once.
  it('S9c cancellation after a warehouse-confirmed shipment regresses commercial only; warehouse stays shipped; no restock; one alert', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }, { v: 1, q: 1 }]);
    await warehouse(s, o, { pick: 'all', pack: true });
    const f2 = shopifyId();
    await fulfill(s, o, { id: shopifyId(), lines: [{ i: 0, q: 1 }] });
    await fulfill(s, o, { id: f2, lines: [{ i: 1, q: 1 }] });
    await withTenant(s.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_warehouse_status').where({ lasyncro_order_id: o.orderId }).update({ status: 'shipped' });
    });
    await fulfill(s, o, { id: f2, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 1, q: 1 }] });
    // repeated cancellation notification (new webhook id): no duplicate alert, no further effect
    await fulfill(s, o, { id: f2, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 1, q: 1 }] });
    const after = await snapshot(s, o); record('S9c', after);
    expect(after).toMatchObject({ warehouse: 'shipped', fulfillment: 'partially_fulfilled', fulfilledAt: null, lineStatus: [notShipped, notShipped], removal: [0, 0], restock: 0, failures: 0 });
    expect(after.alerts.filter((a: string) => a === 'physical_shipment_commercial_mismatch')).toHaveLength(1);
    const byVariant = Object.fromEntries(after.revenue.map((r: any) => [r.lasyncro_variant_id, r.fulfilled_quantity]));
    expect(byVariant).toEqual({ [o.lines[0].variant.lasyncro_variant_id]: 1, [o.lines[1].variant.lasyncro_variant_id]: 0 });
  });

  it('S10 repeated notifications of the same fulfillment under new webhook ids → counted once', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 3 }]);
    const fid = shopifyId();
    for (let i = 0; i < 3; i++) await fulfill(s, o, { id: fid, topic: i ? 'fulfillments/update' : 'fulfillments/create', lines: [{ i: 0, q: 2 }] });
    const snap = await snapshot(s, o); record('S10', snap);
    expect(snap).toMatchObject({ removal: [2], fulfillment: 'partially_fulfilled', lineStatus: [notShipped], failures: 0 });
    expect(snap.ledger).toHaveLength(1);
  });

  it('S11 unknown Shopify line identity → recorded unmapped, flagged; no removal, no shipped, status unchanged; known lines still counted', async () => {
    const s = await shop();
    const o = await order(s, [{ v: 0, q: 1 }, { v: 1, q: 1 }]);
    const r = await fulfill(s, o, { id: shopifyId(), lines: [{ raw: shopifyId(), q: 1 }] });
    const snap = await snapshot(s, o);
    const o2 = await order(s, [{ v: 0, q: 1 }, { v: 1, q: 1 }]);
    // a line GID that belongs to ANOTHER order of the same shop is unmapped for this order
    await fulfill(s, o2, { id: shopifyId(), lines: [{ i: 0, q: 1 }, { raw: o.lines[1].shopifyLineId, q: 1 }] });
    const snap2 = await snapshot(s, o2); record('S11', { r, snap, snap2 });
    expect(snap).toMatchObject({ removal: [0, 0], lineStatus: [notShipped, notShipped], fulfillment: 'pending', failures: 0 });
    expect(snap.ledger).toEqual([expect.objectContaining({ line: -1, quantity: 1, status: 'success' })]);
    expect(snap.alerts).toEqual(['fulfillment_line_unmapped']);
    expect(snap2).toMatchObject({ removal: [1, 0], lineStatus: [notShipped, notShipped], fulfillment: 'partially_fulfilled', alerts: ['fulfillment_line_unmapped'] });
    expect((await snapshot(s, o)).removal).toEqual([0, 0]);
  });

  it('S12 overfulfilled quantity → clamped to the ordered quantity and flagged', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }]);
    await fulfill(s, o, { id: shopifyId(), lines: [{ i: 0, q: 1 }] });
    await fulfill(s, o, { id: shopifyId(), lines: [{ i: 0, q: 2 }] });
    const snap = await snapshot(s, o); record('S12', snap);
    expect(snap).toMatchObject({ removal: [1], lineStatus: [notShipped], fulfillment: 'fulfilled', failures: 0 });
    expect(snap.conflicts).toEqual([{ type: 'fulfillment_overfulfilled', line: 0, quantity: 2 }]);
  });

  it('S13 partial fulfillment of a reserved, unpicked line → flagged for reconciliation, never a projection failure', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 2 }, { v: 1, q: 1 }]);
    await warehouse(s, o, { pick: [], pack: false });
    const r = await fulfill(s, o, { id: shopifyId(), lines: [{ i: 0, q: 1 }] });
    const snap = await snapshot(s, o); record('S13', { r, ...snap });
    expect(r.projectionError).toBeNull();
    expect(snap).toMatchObject({ removal: [0, 0], fulfillment: 'partially_fulfilled', lineStatus: [notShipped, notShipped], failures: 0 });
    expect(snap.conflicts).toEqual([{ type: 'fulfillment_partial_allocation', line: 0, quantity: 1 }]);
  });

  it('S14 historical partial backfill → status + flag only, no line or inventory effect', async () => {
    const s = await shop();
    const part = await order(s, [{ v: 0, q: 2 }, { v: 1, q: 1 }]);
    const b = await domainEvent(s, part, { type: 'orders/fulfillment_updated', payload: { status: 'partially_fulfilled' }, externalEventId: `${part.externalOrderId}:partially_fulfilled:backfill` });
    const partSnap = await snapshot(s, part); record('S14', { b, partSnap });
    expect(partSnap).toMatchObject({ removal: [0, 0], lineStatus: [notShipped, notShipped], fulfillment: 'partially_fulfilled', alerts: ['fulfillment_backfill_partial'], ledger: [] });
    expect(partSnap.failures).toBe(0);
  });

  it('S15 non-backfill event without line identity → flagged; no fallback to all lines; no status change', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 1 }, { v: 1, q: 1 }]);
    const r = await domainEvent(s, o, { type: 'orders/fulfilled', payload: { id: shopifyId(), status: 'success' }, externalEventId: `sf033-noline-${crypto.randomUUID()}` });
    const snap = await snapshot(s, o); record('S15', { r, ...snap });
    expect(snap).toMatchObject({ removal: [0, 0], lineStatus: [notShipped, notShipped], fulfillment: 'pending', alerts: ['fulfillment_line_identity_missing'], failures: 0 });
  });

  it('S16 RLS and grants: ledger is tenant-isolated, projection-only, append-only, identity-immutable', async () => {
    const a = await shop(); const b = await shop();
    const oa = await order(a, [{ v: 0, q: 1 }]);
    await fulfill(a, oa, { id: shopifyId(), lines: [{ i: 0, q: 1 }] });
    const own = await withTenant(a.shopId, (trx) => trx('order_line_shopify_fulfillments').count<{ n: string }>('* as n').first());
    const foreign = await withTenant(b.shopId, (trx) => trx('order_line_shopify_fulfillments').where({ lasyncro_order_id: oa.orderId }).count<{ n: string }>('* as n').first());
    const role = await withTenant(a.shopId, (trx) => trx.raw('SELECT current_user AS u, (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass'));
    const attempt = async (shopId: number, fn: (trx: any) => Promise<unknown>) => {
      try { await withTenant(shopId, fn); return 'ok'; } catch (e: any) { return String(e?.code ?? e?.message).slice(0, 80); }
    };
    const row = { shop_id: a.shopId, lasyncro_order_id: oa.orderId, shopify_fulfillment_id: 'x', external_line_item_id: 'gid://shopify/LineItem/1', quantity: 1, fulfillment_status: 'success', source_event_time: new Date(), source_domain_event_id: 1 };
    const results = {
      crossTenantInsert: await attempt(b.shopId, async (trx) => { await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`); await trx('order_line_shopify_fulfillments').insert(row); }),
      nonProjectionInsert: await attempt(a.shopId, (trx) => trx('order_line_shopify_fulfillments').insert(row)),
      del: await attempt(a.shopId, async (trx) => { await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`); await trx('order_line_shopify_fulfillments').where({ lasyncro_order_id: oa.orderId }).delete(); }),
      identityUpdate: await attempt(a.shopId, async (trx) => { await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`); await trx('order_line_shopify_fulfillments').where({ lasyncro_order_id: oa.orderId }).update({ lasyncro_line_item_id: null }); }),
      foreignUpdate: await withTenant(b.shopId, async (trx) => { await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`); return trx('order_line_shopify_fulfillments').where({ lasyncro_order_id: oa.orderId }).update({ quantity: 99 }); }),
    };
    const meta = await withTenant(a.shopId, (trx) => trx.raw(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'order_line_shopify_fulfillments'`));
    record('S16', { own, foreign, role: role.rows[0], results, meta: meta.rows[0] });
    expect(role.rows[0]).toMatchObject({ u: 'sf_app', bypass: false });
    expect(Number(own?.n)).toBe(1);
    expect(Number(foreign?.n)).toBe(0);
    expect(meta.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    expect(results.crossTenantInsert).toBe('42501'); // RLS WITH CHECK
    expect(results.nonProjectionInsert).toMatch(/PROJECTION_WRITE_VIOLATION|P0001/);
    expect(results.del).toBe('42501'); // no DELETE grant
    expect(results.identityUpdate).toBe('42501'); // no column UPDATE grant on identity
    expect(results.foreignUpdate).toBe(0);
    const still = await withTenant(a.shopId, (trx) => trx('order_line_shopify_fulfillments').where({ lasyncro_order_id: oa.orderId }).first('quantity'));
    expect(still.quantity).toBe(1);
  }, 60000);

  it('S16b removal increments: tenant-isolated, projection-only, append-only, link-validated', async () => {
    const a = await shop(); const b = await shop();
    const oa = await order(a, [{ v: 0, q: 2 }]);
    await fulfill(a, oa, { id: shopifyId(), lines: [{ i: 0, q: 1 }] });
    await fulfill(a, oa, { id: shopifyId(), lines: [{ i: 0, q: 1 }] });
    const inc = await withTenant(a.shopId, (trx) => trx('fulfillment_removal_increments').where({ lasyncro_order_id: oa.orderId }).select('*'));
    const legacy = await withTenant(a.shopId, (trx) => trx('inventory_movements')
      .where({ shop_id: a.shopId, reference_type: 'order_line_item', reference_id: oa.lines[0].lineId, movement_type: 'fulfillment_removal' }).first('lasyncro_inventory_movement_id'));
    const foreign = await withTenant(b.shopId, (trx) => trx('fulfillment_removal_increments').where({ lasyncro_order_id: oa.orderId }).count<{ n: string }>('* as n').first());
    const attempt = async (shopId: number, fn: (trx: any) => Promise<unknown>) => {
      try { await withTenant(shopId, fn); return 'ok'; } catch (e: any) { return String(e?.code ?? e?.message).slice(0, 80); }
    };
    const proj = (fn: (trx: any) => Promise<unknown>) => async (trx: any) => { await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`); await fn(trx); };
    const forged = (shopId: number, movementId: string) => ({
      increment_id: crypto.randomUUID(), shop_id: shopId, lasyncro_order_id: oa.orderId, lasyncro_line_item_id: oa.lines[0].lineId,
      lasyncro_inventory_movement_id: movementId, cumulative_removed_quantity: 9,
    });
    const results = {
      crossTenantInsert: await attempt(b.shopId, proj((trx) => trx('fulfillment_removal_increments').insert(forged(a.shopId, legacy.lasyncro_inventory_movement_id)))),
      nonProjectionInsert: await attempt(a.shopId, (trx) => trx('fulfillment_removal_increments').insert(forged(a.shopId, legacy.lasyncro_inventory_movement_id))),
      forgedLinkToLegacyMovement: await attempt(a.shopId, proj((trx) => trx('fulfillment_removal_increments').insert(forged(a.shopId, legacy.lasyncro_inventory_movement_id)))),
      update: await attempt(a.shopId, proj((trx) => trx('fulfillment_removal_increments').where({ lasyncro_order_id: oa.orderId }).update({ cumulative_removed_quantity: 1 }))),
      del: await attempt(a.shopId, proj((trx) => trx('fulfillment_removal_increments').where({ lasyncro_order_id: oa.orderId }).delete())),
      movementUpdate: await attempt(a.shopId, proj((trx) => trx('inventory_movements').where({ lasyncro_inventory_movement_id: inc[0]?.lasyncro_inventory_movement_id ?? crypto.randomUUID() }).update({ quantity_delta: -5 }))),
    };
    const meta = await withTenant(a.shopId, (trx) => trx.raw(`SELECT relrowsecurity, relforcerowsecurity,
      has_table_privilege('sf_app', 'fulfillment_removal_increments', 'UPDATE') AS can_update,
      has_table_privilege('sf_app', 'fulfillment_removal_increments', 'DELETE') AS can_delete
      FROM pg_class WHERE relname = 'fulfillment_removal_increments'`));
    const after = await withTenant(a.shopId, (trx) => trx('fulfillment_removal_increments').where({ lasyncro_order_id: oa.orderId }).select('*'));
    record('S16b', { inc, foreign, results, meta: meta.rows[0] });
    expect(inc).toHaveLength(1);
    expect(inc[0].cumulative_removed_quantity).toBe(2);
    expect(Number(foreign?.n)).toBe(0);
    expect(meta.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true, can_update: false, can_delete: false });
    expect(results.crossTenantInsert).not.toBe('ok');
    expect(results.nonProjectionInsert).toMatch(/PROJECTION_WRITE_VIOLATION|P0001/);
    expect(results.forgedLinkToLegacyMovement).toMatch(/LINK_INVALID|P0001/);
    expect(results.update).toBe('42501');
    expect(results.del).toBe('42501');
    expect(results.movementUpdate).not.toBe('ok');
    expect(after).toEqual(inc);
    expect(await snapshot(a, oa)).toMatchObject({ removal: [2], fulfillment: 'fulfilled', failures: 0 });
  }, 60000);
});

/**
 * Independent-review M3 — reconciliation conflict identity. A conflict records the excess INCREMENT attributable to one
 * Shopify event (source_domain_event_id). Duplicate delivery of one event stays idempotent; two genuinely distinct
 * cancellations of equal quantity are two separately attributable conflicts. No inventory movement is ever added.
 */
describe('033 — M3 reconciliation conflict identity', () => {
  const conflictRows = (s: S, o: O) => withTenant(s.shopId, (trx) => trx('inventory_reconciliation_conflicts')
    .where({ shop_id: s.shopId, lasyncro_order_id: o.orderId, conflict_type: 'fulfillment_cancelled_after_removal' })
    .orderBy('created_at').select('conflict_id', 'quantity', 'source_domain_event_id', 'lasyncro_line_item_id'));
  const movementCount = (s: S, o: O) => withTenant(s.shopId, async (trx) => Number((await trx('inventory_movements')
    .where({ shop_id: s.shopId }).whereIn('lasyncro_variant_id', o.lines.map((l) => l.variant.lasyncro_variant_id))
    .count<{ n: string }>('* as n').first())?.n ?? 0));
  const tasksFor = (s: S, ids: string[]) => withTenant(s.shopId, async (trx) => Number((await trx('problem_center_tasks')
    .where({ shop_id: s.shopId }).whereIn('source_exception_id', ids).count<{ n: string }>('* as n').first())?.n ?? 0));

  it('M3a — one cancellation event delivered repeatedly (same webhook id) and replayed → exactly one conflict', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 2 }]);
    const fid = shopifyId();
    await fulfill(s, o, { id: fid, lines: [{ i: 0, q: 2 }] });
    const movementsBefore = await movementCount(s, o);
    const first = await fulfill(s, o, { id: fid, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 0, q: 2 }] });
    const dup = await fulfill(s, o, { id: fid, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 0, q: 2 }], webhookId: first.webhookId });
    const rows = await conflictRows(s, o);
    record('M3a', { first, dup, rows });
    expect([first.projectionError, dup.projectionError]).toEqual([null, null]);
    expect(rows.map((r: any) => Number(r.quantity))).toEqual([2]);
    expect(await movementCount(s, o)).toBe(movementsBefore); // no restock, no second removal
    expect(await snapshot(s, o)).toMatchObject({ removal: [2], restock: 0, failures: 0 });
  });

  it('M3b — two distinct cancellations of identical quantity → two conflicts, each attributable to its own event; a repeat adds none', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 2 }]);
    const f1 = shopifyId(); const f2 = shopifyId();
    await fulfill(s, o, { id: f1, lines: [{ i: 0, q: 1 }] });
    await fulfill(s, o, { id: f2, lines: [{ i: 0, q: 1 }] });
    const movementsBefore = await movementCount(s, o);
    await fulfill(s, o, { id: f1, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 0, q: 1 }] });
    const afterFirst = await conflictRows(s, o);
    await fulfill(s, o, { id: f2, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 0, q: 1 }] });
    const afterSecond = await conflictRows(s, o);
    // repeated notification of the unchanged state (new webhook id → new event): nothing new to attribute
    await fulfill(s, o, { id: f2, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 0, q: 1 }] });
    const afterRepeat = await conflictRows(s, o);
    record('M3b', { afterFirst, afterSecond, afterRepeat });
    expect(afterFirst.map((r: any) => Number(r.quantity))).toEqual([1]);
    expect(afterSecond.map((r: any) => Number(r.quantity))).toEqual([1, 1]);
    expect(new Set(afterSecond.map((r: any) => String(r.source_domain_event_id))).size).toBe(2);
    expect(afterSecond.every((r: any) => r.lasyncro_line_item_id === o.lines[0].lineId)).toBe(true);
    expect(afterRepeat).toEqual(afterSecond);
    // each conflict has its own Problem Center task; the total attributed (2) equals the units actually removed (2)
    expect(await tasksFor(s, afterSecond.map((r: any) => String(r.conflict_id)))).toBe(2);
    expect(await movementCount(s, o)).toBe(movementsBefore);
    expect(await snapshot(s, o)).toMatchObject({ removal: [2], restock: 0, failures: 0 });
  });
});


/**
 * M3-A (owner-ratified reconciliation contract; SF-PACK-B2-1-M3A-MIGRATION-COORDINATION-001):
 *   - a recount changes physical stock, not order ownership;
 *   - a Shopify re-fulfillment after a recount-resolved cancellation never silently consumes or claims units: it raises
 *     an attributable refulfilled_after_reconciliation discrepancy and moves no stock;
 *   - a distinct later cancellation is a distinct conflict; resolved history never suppresses a new event;
 *   - duplicate deliveries / replays / repeats of an unchanged state create nothing;
 *   - no automatic restock or removal without authoritative evidence.
 * Every Shopify event takes the real path (signed webhook → projection). The recount's outcome is written exactly as
 * commitRecount() + finalizeFulfillmentReconciliationRecount() leave it (one reconciliation_correction referencing a
 * recount line; the conflict resolved as physical_recount_corrected) — the recount UI workflow itself is not re-driven.
 */
describe('033 — M3-A reconciliation-aware fulfillment accounting', () => {
  const TYPES = ['fulfillment_cancelled_after_removal', 'refulfilled_after_reconciliation'];
  const conflicts = (s: S, o: O) => withTenant(s.shopId, (trx) => trx('inventory_reconciliation_conflicts')
    .where({ shop_id: s.shopId, lasyncro_order_id: o.orderId }).whereIn('conflict_type', TYPES)
    .orderBy([{ column: 'created_at' }, { column: 'conflict_type' }])
    .select('conflict_id', 'conflict_type', 'quantity', 'status', 'resolution_action', 'resolved_at', 'source_domain_event_id', 'shop_id'));
  const brief = (rows: any[]) => rows.map((c) => `${c.conflict_type}:${Number(c.quantity)}:${c.status}`);
  /** EVERY movement of the line's variant written after the scenario began (any type): the movements that existed at
   *  begin() (the fixture's stock) are excluded by identity, not by time. */
  const preexisting = new Map<string, string[]>();
  const begin = async (s: S, o: O) => preexisting.set(o.orderId, await withTenant(s.shopId, (trx) => trx('inventory_movements')
    .where({ shop_id: s.shopId, lasyncro_variant_id: o.lines[0].variant.lasyncro_variant_id }).pluck('lasyncro_inventory_movement_id')));
  const physical = (s: S, o: O) => withTenant(s.shopId, async (trx) => (await trx('inventory_movements')
    .where({ shop_id: s.shopId, lasyncro_variant_id: o.lines[0].variant.lasyncro_variant_id })
    .whereNotIn('lasyncro_inventory_movement_id', preexisting.get(o.orderId)!)
    .select('movement_type', 'quantity_delta')).map((m: any) => `${m.movement_type}:${Number(m.quantity_delta)}`).sort());
  const tasks = (s: S, ids: string[]) => withTenant(s.shopId, async (trx) => (await trx('problem_center_tasks')
    .where({ shop_id: s.shopId, source: 'reconciliation' }).whereIn('source_exception_id', ids)
    .select('source_exception_id', 'exception_type', 'quantity')).map((t: any) => `${t.exception_type}:${Number(t.quantity)}`).sort());

  /** The canonical end state of a committed recount that found the cancelled units physically present. */
  async function recount(s: S, o: O, conflictId: string, found: number) {
    const location = (await withTenant(s.shopId, (trx) => trx('inventory_movements')
      .where({ shop_id: s.shopId, lasyncro_variant_id: o.lines[0].variant.lasyncro_variant_id, movement_type: 'fulfillment_removal' })
      .first('location_code'))).location_code;
    await withTenant(s.shopId, async (trx) => {
      await trx('inventory_movements').insert({
        lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(), shop_id: s.shopId,
        lasyncro_variant_id: o.lines[0].variant.lasyncro_variant_id, movement_type: 'reconciliation_correction', quantity_delta: found,
        reference_type: 'recount_line', reference_id: crypto.randomUUID(), location_code: location, platform: 'wms',
        occurred_at: new Date(), operator_id: s.fx.shop.ownerId, triggered_by: 'inventory_recount',
      });
      await trx('inventory_reconciliation_conflicts').where({ shop_id: s.shopId, conflict_id: conflictId }).update({
        status: 'resolved', resolution_action: 'physical_recount_corrected', resolved_by: s.fx.shop.ownerId,
        resolution_notes: 'Resolved through complete physical reconciliation.', resolved_at: trx.fn.now(), updated_at: trx.fn.now(),
      });
    });
  }

  /** Fulfil 2 → cancel → recount (+2, resolved) → re-fulfil 2. Returns the ids and the conflict-#1 snapshot. */
  async function throughRefulfillment(s: S, o: O) {
    await begin(s, o);
    const f1 = shopifyId(); const f2 = shopifyId();
    const e1 = await fulfill(s, o, { id: f1, lines: [{ i: 0, q: 2 }] });
    const e2 = await fulfill(s, o, { id: f1, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 0, q: 2 }] });
    const [c1] = await conflicts(s, o);
    await recount(s, o, c1.conflict_id, 2);
    const resolved1 = (await conflicts(s, o))[0];
    const e4 = await fulfill(s, o, { id: f2, lines: [{ i: 0, q: 2 }] });
    return { f1, f2, errors: [e1, e2, e4].map((e) => e.projectionError), resolved1 };
  }

  it('M3-A-1 fulfil → cancel → recount → re-fulfil → cancel: ambiguity surfaced, distinct conflicts, ledger and recount consistent, resolved history preserved', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 2 }]);
    const { f2, errors, resolved1 } = await throughRefulfillment(s, o);
    const afterRefulfil = { conflicts: brief(await conflicts(s, o)), physical: await physical(s, o) };
    const e5 = await fulfill(s, o, { id: f2, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 0, q: 2 }] });
    const all = await conflicts(s, o);
    const final = { conflicts: brief(all), physical: await physical(s, o), tasks: await tasks(s, all.map((c: any) => String(c.conflict_id))) };
    record('M3-A-1', { errors, afterRefulfil, final, e5 });
    expect([...errors, e5.projectionError]).toEqual([null, null, null, null]);
    // Re-fulfilment after the recount: no stock consumed or claimed; an attributable ambiguity is raised instead.
    expect(afterRefulfil).toEqual({
      conflicts: ['fulfillment_cancelled_after_removal:2:resolved', 'refulfilled_after_reconciliation:2:open'],
      physical: ['fulfillment_removal:-2', 'reconciliation_correction:2'],
    });
    // The second, distinct cancellation is a NEW conflict (resolved #1 no longer suppresses it).
    expect(final.conflicts).toEqual([
      'fulfillment_cancelled_after_removal:2:resolved',
      'refulfilled_after_reconciliation:2:open',
      'fulfillment_cancelled_after_removal:2:open',
    ]);
    expect(new Set(all.map((c: any) => String(c.source_domain_event_id))).size).toBe(3); // each its own event
    // Ledger ↔ recount: exactly the original removal and the recount correction; nothing restocked or removed since.
    expect(final.physical).toEqual(['fulfillment_removal:-2', 'reconciliation_correction:2']);
    // Problem Center: one task per conflict, history kept.
    expect(final.tasks).toEqual([
      'fulfillment_cancelled_after_removal:2', 'fulfillment_cancelled_after_removal:2', 'refulfilled_after_reconciliation:2',
    ]);
    // The resolved conflict is preserved exactly (status, action, quantity, resolution time).
    const kept = all.find((c: any) => c.conflict_id === resolved1.conflict_id);
    expect(kept).toMatchObject({ status: 'resolved', resolution_action: 'physical_recount_corrected', quantity: resolved1.quantity });
    expect(new Date(kept.resolved_at).getTime()).toBe(new Date(resolved1.resolved_at).getTime());
  });

  it('M3-A-2 exact replay, duplicate delivery and a repeated unchanged state create no duplicate conflict', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 2 }]);
    const { f2 } = await throughRefulfillment(s, o);
    const cancel = await fulfill(s, o, { id: f2, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 0, q: 2 }] });
    const before = brief(await conflicts(s, o));
    const physicalBefore = await physical(s, o);
    // (a) same webhook id redelivered (b) a new notification of the unchanged state (c) projection replay of the event
    const dup = await fulfill(s, o, { id: f2, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 0, q: 2 }], webhookId: cancel.webhookId });
    const repeat = await fulfill(s, o, { id: f2, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 0, q: 2 }] });
    const lastEvent = Number((await withTenant(s.shopId, (trx) => trx('domain_events').where({ shop_id: s.shopId }).max<{ m: string }>('id as m').first()))?.m);
    let replayError: string | null = null;
    try { await runWithTenantContext(s.shopId, () => processDomainEvent(lastEvent)); } catch (e) { replayError = (e as Error).message; }
    // (d) one more notification of the unchanged cancelled state, after the replay
    const refulRepeat = await fulfill(s, o, { id: f2, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 0, q: 2 }] });
    const after = brief(await conflicts(s, o));
    record('M3-A-2', { before, after, dup, repeat, replayError, refulRepeat });
    expect([dup.projectionError, repeat.projectionError, refulRepeat.projectionError, replayError]).toEqual([null, null, null, null]);
    expect(after).toEqual(before);
    expect(before).toHaveLength(3);
    expect(await physical(s, o)).toEqual(physicalBefore);
  });

  it('M3-A-3 without a recount: cancel → re-fulfil → cancel gives a distinct second conflict and no reconciliation ambiguity', async () => {
    const s = await shop(); const o = await order(s, [{ v: 0, q: 2 }]);
    await begin(s, o);
    const f1 = shopifyId(); const f2 = shopifyId();
    await fulfill(s, o, { id: f1, lines: [{ i: 0, q: 2 }] });
    await fulfill(s, o, { id: f1, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 0, q: 2 }] });
    await fulfill(s, o, { id: f2, lines: [{ i: 0, q: 2 }] }); // conflict #1 still open: the removed units are re-fulfilled
    const afterRefulfil = brief(await conflicts(s, o));
    await fulfill(s, o, { id: f2, status: 'cancelled', topic: 'fulfillments/update', lines: [{ i: 0, q: 2 }] });
    const final = brief(await conflicts(s, o));
    record('M3-A-3', { afterRefulfil, final, physical: await physical(s, o) });
    expect(afterRefulfil).toEqual(['fulfillment_cancelled_after_removal:2:open']);
    expect(final).toEqual(['fulfillment_cancelled_after_removal:2:open', 'fulfillment_cancelled_after_removal:2:open']);
    expect(await physical(s, o)).toEqual(['fulfillment_removal:-2']); // never restocked, never removed twice
  });

  it('M3-A-4 two tenants in parallel, and concurrent processing of two distinct notifications of the same cancellation', async () => {
    const [sa, sb] = await Promise.all([shop(), shop()]);
    const [oa, ob] = await Promise.all([order(sa, [{ v: 0, q: 2 }]), order(sb, [{ v: 0, q: 2 }])]);
    const [ra, rb] = await Promise.all([throughRefulfillment(sa, oa), throughRefulfillment(sb, ob)]);
    // Two distinct webhook deliveries of the SAME cancellation, then both domain events projected concurrently.
    async function concurrentCancel(s: S, o: O, f2: number) {
      const lastEventId = Number((await withTenant(s.shopId, (trx) => trx('domain_events').where({ shop_id: s.shopId }).max<{ m: string }>('id as m').first()))?.m ?? 0);
      for (let i = 0; i < 2; i++) {
        const iso = new Date().toISOString();
        const rawBody = JSON.stringify({ id: f2, order_id: Number(o.externalOrderId), status: 'cancelled', created_at: iso, updated_at: iso,
          line_items: [{ id: o.lines[0].shopifyLineId, quantity: 2, variant_id: null }] });
        const hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!).update(Buffer.from(rawBody, 'utf8')).digest('base64');
        const hook = await request(app).post('/api/v1/shopify/webhooks').set('Content-Type', 'application/json')
          .set('X-Shopify-Topic', 'fulfillments/update').set('X-Shopify-Shop-Domain', s.shopDomain)
          .set('X-Shopify-Webhook-Id', crypto.randomUUID()).set('X-Shopify-Hmac-Sha256', hmac).send(rawBody);
        expect(hook.status).toBe(200);
      }
      const ids = (await withTenant(s.shopId, (trx) => trx('domain_events').where({ shop_id: s.shopId }).andWhere('id', '>', lastEventId).orderBy('id').pluck('id'))).map(Number);
      const settled = await Promise.allSettled(ids.map((id) => runWithTenantContext(s.shopId, () => processDomainEvent(id))));
      return { events: ids.length, rejected: settled.filter((r) => r.status === 'rejected').map((r: any) => String(r.reason?.message).slice(0, 120)) };
    }
    const [ca, cb] = await Promise.all([concurrentCancel(sa, oa, ra.f2), concurrentCancel(sb, ob, rb.f2)]);
    const [conflictsA, conflictsB] = [await conflicts(sa, oa), await conflicts(sb, ob)];
    // Tenant isolation: A's tenant cannot see B's conflicts, and every row carries its own shop.
    const crossVisible = await withTenant(sa.shopId, async (trx) => Number((await trx('inventory_reconciliation_conflicts')
      .where({ lasyncro_order_id: ob.orderId }).count<{ n: string }>('* as n').first())?.n ?? 0));
    record('M3-A-4', { ca, cb, a: brief(conflictsA), b: brief(conflictsB), crossVisible });
    expect([...ra.errors, ...rb.errors]).toEqual([null, null, null, null, null, null]);
    expect(ca.events).toBeGreaterThanOrEqual(2); expect(cb.events).toBeGreaterThanOrEqual(2);
    expect([ca.rejected, cb.rejected]).toEqual([[], []]);
    const expected = ['fulfillment_cancelled_after_removal:2:resolved', 'refulfilled_after_reconciliation:2:open', 'fulfillment_cancelled_after_removal:2:open'];
    expect(brief(conflictsA)).toEqual(expected); // exactly ONE new conflict per tenant despite two concurrent events
    expect(brief(conflictsB)).toEqual(expected);
    expect(conflictsA.every((c: any) => c.shop_id === sa.shopId) && conflictsB.every((c: any) => c.shop_id === sb.shopId)).toBe(true);
    expect(crossVisible).toBe(0);
    expect(await physical(sa, oa)).toEqual(['fulfillment_removal:-2', 'reconciliation_correction:2']);
    expect(await physical(sb, ob)).toEqual(['fulfillment_removal:-2', 'reconciliation_correction:2']);
  });
});

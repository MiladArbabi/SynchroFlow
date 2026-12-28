/**
 * Shared helpers for the fulfillment-triggered orders/updated contract (real PostgreSQL, disposable
 * synchroflow_test_* only). Signed deliveries use the real ingress; only the Shopify Admin GraphQL client is
 * replaced, at the provider boundary (each test file declares the jest.mock and passes the mock in).
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant, runWithTenantContext } from '@lasyncro/backend-core/db.js';
import { app, claim, complete, fixture, seedOrder, type Fx } from '../wms/pick-assign-sf-01.fixture';
import { projectDomainEvent } from 'api-src/projection/projection.engine';
import { reconcileOrderFulfillment } from 'api-src/workers/reconciliation/reconciliation.handlers';
import { persistShopifyAdminCredentials } from 'api-src/services/shopify/shopifyAdminCredential.repository';
import { SHOPIFY_REQUIRED_SCOPE_STRING } from 'api-src/services/shopify/shopifyScopes';
import {
  pendingShopifyOrderUpdateSql, recoverShopifyOrderUpdatesForShop,
} from 'api-src/services/shopify/orderUpdateReceipt.service';
import { EFFECTIVE_ORDER_DEMAND_SQL } from 'api-src/services/inventory/effectiveOrderDemand';

const usd = (amount: number, currencyCode = 'USD') => ({ shopMoney: { amount: amount.toFixed(2), currencyCode } });
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
let seq = 0;
export const numericId = () => Number(`${Date.now() % 1_000_000_000}${String(++seq).padStart(3, '0')}`);
export const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

export type Order = {
  fx: Fx; shopId: number; domain: string; orderId: string; externalOrderId: string;
  lineGid: string; lineId: string; quantity: number;
};

async function connected(fx: Fx) {
  const shopId = fx.shop.shopId;
  const domain = (await withTenant(shopId, (trx) => trx('integrations')
    .where({ shop_id: shopId, platform: 'shopify' }).first('platform_shop_name'))).platform_shop_name as string;
  await withTenant(shopId, async (trx) => {
    const live = await trx('shopify_app_installations').where({ shop_id: shopId }).whereNull('uninstalled_at').first('id');
    if (live) return;
    const [installation] = await trx('shopify_app_installations').insert({
      shop_id: shopId, shop_domain: domain, shop_gid: `gid://shopify/Shop/${shopId}`,
      scopes: SHOPIFY_REQUIRED_SCOPE_STRING, uninstalled_at: null,
    }).returning('id');
    const unique = crypto.randomBytes(5).toString('hex');
    await persistShopifyAdminCredentials(trx, Number(installation.id), shopId, {
      accessToken: `oar-access-${unique}`, refreshToken: `oar-refresh-${unique}`,
      accessExpiresAt: new Date(Date.now() + 86_400_000), refreshExpiresAt: new Date(Date.now() + 604_800_000),
      grantedScopes: SHOPIFY_REQUIRED_SCOPE_STRING,
    });
  });
  return domain;
}

/** A seeded order with Shopify line identity and revenue unit (10.00 per unit). */
export async function seed(quantity = 3, existing?: Fx): Promise<Order> {
  const fx = existing ?? await fixture();
  const domain = await connected(fx);
  const shopId = fx.shop.shopId;
  const orderId = await seedOrder(shopId, fx.variants[0], quantity);
  return withTenant(shopId, async (trx) => {
    // A caller supplying a shop also owns its stock, including empty and counted bins.
    if (!existing) {
      const root = await trx('warehouse_locations')
        .where({ shop_id: shopId, parent_location_code: null })
        .first('location_code');
      const variantId = fx.variants[0].lasyncro_variant_id;
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('inventory_truth')
        .insert({
          shop_id: shopId,
          lasyncro_variant_id: variantId,
          location_code: root.location_code,
          on_hand_quantity: 100,
          reserved_quantity: 0,
          committed_quantity: 0,
          available_quantity: 100,
          last_evaluated_at: new Date(),
        })
        .onConflict(['shop_id', 'lasyncro_variant_id', 'location_code'])
        .merge({ on_hand_quantity: 100, reserved_quantity: 0, committed_quantity: 0, available_quantity: 100 });
    }
    // seedOrder's ids exceed Number.MAX_SAFE_INTEGER; REST fulfillment and refund payloads carry numbers.
    const externalOrderId = String(numericId());
    await trx('external_order_identity_map').where({ shop_id: shopId, lasyncro_order_id: orderId })
      .update({ external_order_id: externalOrderId });
    const line = await trx('order_line_items').where({ lasyncro_order_id: orderId }).first('*');
    const lineGid = `gid://shopify/LineItem/${externalOrderId}`;
    await trx('order_line_items').where({ lasyncro_line_item_id: line.lasyncro_line_item_id })
      .update({ external_line_item_id: lineGid, platform: 'shopify' });
    await trx('order_revenue_units').insert({
      lasyncro_revenue_unit_id: crypto.randomUUID(), lasyncro_order_id: orderId, lasyncro_product_id: line.lasyncro_product_id,
      lasyncro_variant_id: line.lasyncro_variant_id, sku: null, title: 'oar line', quantity,
      fulfilled_quantity: 0, unit_price: '10.00', line_total: line.line_total, estimated_unit_cost: '1.00',
    });
    return { fx, shopId, domain, orderId, externalOrderId, lineGid, lineId: line.lasyncro_line_item_id, quantity };
  });
}

/** An order whose only Shopify line is a custom (variant-less) item: no canonical line, no revenue unit. */
export async function seedCustomOnly(): Promise<Order> {
  const fx = await fixture();
  const domain = await connected(fx);
  const shopId = fx.shop.shopId;
  const orderId = crypto.randomUUID();
  const externalOrderId = String(numericId());
  const now = new Date();
  await withTenant(shopId, async (trx) => {
    await trx('orders').insert({
      lasyncro_order_id: orderId, shop_id: shopId, payment_state: 'paid', currency: 'USD',
      total_price: '10.00', subtotal_price: '10.00', total_tax: '0.00',
      order_created_at: now, order_updated_at: now, created_at: now, updated_at: now,
    });
    await trx('external_order_identity_map').insert({
      lasyncro_order_id: orderId, shop_id: shopId, platform: 'shopify', external_order_id: externalOrderId,
    });
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').insert({
      lasyncro_fulfillment_id: crypto.randomUUID(), lasyncro_order_id: orderId, status: 'pending', status_updated_at: now,
    });
  });
  return {
    fx, shopId, domain, orderId, externalOrderId, lineId: '', quantity: 0,
    lineGid: `gid://shopify/LineItem/${externalOrderId}9`,
  };
}

export const customGid = (o: Order) => `gid://shopify/LineItem/${o.externalOrderId}9`;

async function intakeException(o: Order, usable: number) {
  await withTenant(o.shopId, (trx) => trx('order_intake_exceptions').insert({
    lasyncro_order_id: o.orderId, shop_id: o.shopId, exception_kind: 'SOURCE_NON_WMS',
    reason_code: usable ? 'PARTIALLY_MAPPED' : 'NO_USABLE_WMS_LINES', source_line_count: usable + 1,
    usable_line_count: usable, detail: JSON.stringify({ nonWmsLineCount: 1, lineReasons: { NO_VARIANT_ID: 1 } }),
  }));
}

/**
 * Intake evidence for a custom line. `specific` also records the orders/create payload naming that exact line
 * with no variant; without it only the order-level exception (no line identity) exists.
 */
export async function nonCatalogEvidence(o: Order, opts: { usable: number; specific: boolean }) {
  await intakeException(o, opts.usable);
  if (!opts.specific) return;
  await withTenant(o.shopId, (trx) => trx('domain_events').insert({
    shop_id: o.shopId, event_type: 'orders/create', event_version: 1, event_time: new Date(),
    external_event_id: `oar-create-${o.externalOrderId}`,
    event_payload: {
      id: o.externalOrderId,
      lineItems: { edges: [{ node: { id: customGid(o), quantity: 1, variant: null } }] },
    },
  }));
}

// ── Shopify state ────────────────────────────────────────────────────────────

export type Sale = {
  gid: string; action: 'ORDER' | 'RETURN' | 'UPDATE'; quantity: number; amount: number; currency?: string;
  lineType?: 'ADJUSTMENT';
};
/** `refundId`: the Refund a RefundAgreement belongs to. */
export type Agreement = { reason: 'ORDER' | 'ORDER_EDIT' | 'REFUND' | 'RETURN'; sales: Sale[]; refundId?: number };
export type Line = { gid: string; quantity: number; current?: number; unfulfilled?: number; variant?: null | { id: string } };
export type State = {
  updatedAt: string; lines: Line[]; agreements: Agreement[]; total: number; address?: Record<string, string> | null;
};

export const sold = (gid: string, quantity: number, amount = 10 * quantity): Sale => ({ gid, action: 'ORDER', quantity, amount });
export const placement = (...sales: Sale[]): Agreement => ({ reason: 'ORDER', sales });
export const priceEdit = (gid: string, amount: number): Agreement =>
  ({ reason: 'ORDER_EDIT', sales: [{ gid, action: 'UPDATE', quantity: 0, amount }] });
export const removal = (reason: Agreement['reason'], gid: string, units = 1, amount = 10 * units): Agreement =>
  ({ reason, sales: [{ gid, action: 'RETURN', quantity: -units, amount: -amount }] });

/** Never-edited Shopify state for a seeded order. */
export const asPlaced = (o: Order, updatedAt: string, unfulfilled = o.quantity): State => ({
  updatedAt, total: 10 * o.quantity,
  lines: [{ gid: o.lineGid, quantity: o.quantity, unfulfilled }],
  agreements: [placement(sold(o.lineGid, o.quantity))],
});

/** `state` plus further agreements; agreement and sale ids stay stable for the ones already present. */
export const then = (state: State, updatedAt: string, ...more: Agreement[]): State => ({
  ...state, updatedAt, agreements: [...state.agreements, ...more],
  total: state.total + more.flatMap((a) => a.sales).reduce((n, s) => n + s.amount, 0),
});

export function shopifyHas(mock: jest.Mock, o: Order, state: State) {
  const gid = `gid://shopify/Order/${o.externalOrderId}`;
  const agreements = state.agreements.map((a, i) => ({
    id: `gid://shopify/OrderAgreement/${o.externalOrderId}${i}`, reason: a.reason, happenedAt: state.updatedAt,
    ...(a.refundId ? { refund: { id: `gid://shopify/Refund/${a.refundId}` } } : {}),
    sales: { pageInfo: { hasNextPage: false }, edges: a.sales.map((s, j) => ({ node: {
      id: `gid://shopify/ProductSale/${o.externalOrderId}${i}${j}`, actionType: s.action, lineType: s.lineType ?? 'PRODUCT',
      quantity: s.quantity, ...(s.lineType ? {} : { lineItem: { id: s.gid } }),
      totalAmount: usd(s.amount, s.currency), totalTaxAmount: usd(0, s.currency),
      totalDiscountAmountBeforeTaxes: usd(0, s.currency), totalDiscountAmountAfterTaxes: usd(0, s.currency),
    } })) },
  }));
  mock.mockImplementation(async (query: string, options: any) => {
    const v = options?.variables ?? {};
    if (v.id !== gid) return { data: { order: null } };
    if (query.includes('getOrderSnapshot')) {
      return { data: { order: {
        id: gid, updatedAt: state.updatedAt, currencyCode: 'USD', shippingAddress: state.address ?? null,
        currentSubtotalPriceSet: usd(state.total), currentTotalPriceSet: usd(state.total),
        currentTotalTaxSet: usd(0), currentTotalDiscountsSet: usd(0),
        lineItems: { pageInfo: { hasNextPage: false }, edges: state.lines.map((l) => ({ node: {
          id: l.gid, title: 'oar line', sku: null, quantity: l.quantity, currentQuantity: l.current ?? l.quantity,
          unfulfilledQuantity: l.unfulfilled ?? l.current ?? l.quantity,
          ...(l.variant !== undefined ? { variant: l.variant } : {}),
        } })) },
      } } };
    }
    if (query.includes('getOrderAgreementPage')) {
      const index = v.agreementCursor === null ? 0 : Number(String(v.agreementCursor).slice(1)) + 1;
      return { data: { order: { id: gid, updatedAt: state.updatedAt, agreements: {
        edges: [{ cursor: `a${index}`, node: agreements[index] }],
        pageInfo: { hasNextPage: index < agreements.length - 1, endCursor: `a${index}` },
      } } } };
    }
    throw new Error(`unexpected Shopify query: ${query.slice(0, 40)}`);
  });
}

// ── signed ingress ───────────────────────────────────────────────────────────

export function post(o: Pick<Order, 'domain'>, topic: string, payload: unknown, webhookId: string) {
  const body = JSON.stringify(payload);
  const hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!).update(body).digest('base64');
  return request(app).post('/api/v1/shopify/webhooks')
    .set('Content-Type', 'application/json').set('x-shopify-topic', topic)
    .set('x-shopify-shop-domain', o.domain).set('x-shopify-webhook-id', webhookId)
    .set('x-shopify-hmac-sha256', hmac).send(body);
}

export async function updated(o: Order, updatedAt: string, webhookId = `oar-${crypto.randomUUID()}`) {
  const res = await post(o, 'orders/updated', {
    id: Number(o.externalOrderId), admin_graphql_api_id: `gid://shopify/Order/${o.externalOrderId}`, updated_at: updatedAt,
  }, webhookId);
  if (res.status !== 200) {
    // Recorded cause, so a failing case is attributable to a production error code.
    const errors = (await receipts(o)).map((r) => r.processing_error).filter(Boolean);
    process.stdout.write(`OAR_REJECTED [${expect.getState().currentTestName}] ${res.status} ${JSON.stringify(errors)}\n`);
  }
  return res;
}

/** Deliver a state and its orders/updated webhook; returns the HTTP status. */
export async function sync(mock: jest.Mock, o: Order, state: State) {
  shopifyHas(mock, o, state);
  return (await updated(o, state.updatedAt)).status;
}

export async function refunded(o: Order, opts: { refundId?: number; webhookId?: string; units?: number; restock?: string } = {}) {
  const refundId = opts.refundId ?? numericId();
  const units = opts.units ?? 1;
  const res = await post(o, 'refunds/create', {
    id: refundId, order_id: Number(o.externalOrderId), created_at: new Date().toISOString(),
    refund_line_items: units === 0 ? [] : [{
      quantity: units, subtotal: (10 * units).toFixed(2), restock_type: opts.restock ?? 'no_restock',
      line_item: { id: Number(o.lineGid.split('/').pop()), ...(opts.restock ? { variant_id: 424242 } : {}) },
    }],
  }, opts.webhookId ?? `oar-${crypto.randomUUID()}`);
  return { status: res.status, refundId };
}

export async function fulfilled(o: Order, quantity: number, gid = o.lineGid) {
  const iso = new Date().toISOString();
  return drain(o, async () => {
    const res = await post(o, 'fulfillments/create', {
      id: numericId(), order_id: Number(o.externalOrderId), status: 'success', created_at: iso, updated_at: iso,
      line_items: [{ id: Number(gid.split('/').pop()), quantity, variant_id: null }],
    }, `oar-${crypto.randomUUID()}`);
    if (res.status !== 200) {
      const failures = (await receipts(o, 'fulfillments/create')).map((r) => r.processing_error);
      throw new Error(`FIXTURE_FULFILLMENT_DELIVERY_FAILED ${res.status} ${JSON.stringify(failures)}`);
    }
  });
}

const lastEvent = async (shopId: number) => Number((await withTenant(shopId, (trx) =>
  trx('domain_events').where({ shop_id: shopId }).max<{ m: string }>('id as m').first()))?.m ?? 0);

/**
 * Run `action`, then every downstream consumer of what it produced: projection of each new domain event, then
 * reconciliation of every pending order intent (the runtime dispatcher's path).
 */
export async function drain(o: Order, action: () => Promise<unknown> = async () => {}) {
  const after = await lastEvent(o.shopId);
  await action();
  await consume(o, after);
}

export async function consume(o: Order, afterEventId: number) {
  const events = await withTenant(o.shopId, (trx) => trx('domain_events').where({ shop_id: o.shopId })
    .andWhere('id', '>', afterEventId).orderBy('id').select('id'));
  for (const e of events) await runWithTenantContext(o.shopId, () => projectDomainEvent(Number(e.id)));
  const intents = await withTenant(o.shopId, (trx) => trx('order_reconciliation_intents')
    .where({ shop_id: o.shopId }).orderBy('created_at').select('*'));
  for (const i of intents) {
    await runWithTenantContext(o.shopId, async () => {
      const order = await db('orders').where({ lasyncro_order_id: i.lasyncro_order_id }).first('aggregate_version');
      if (order && order.aggregate_version === i.aggregate_version) {
        await reconcileOrderFulfillment(i.lasyncro_order_id, i.aggregate_version, undefined, new Date(), o.shopId);
      }
      await db('order_reconciliation_intents').where({ reconciliation_intent_id: i.reconciliation_intent_id }).delete();
    });
  }
}
export const eventCursor = (o: Order) => lastEvent(o.shopId);

/** One recovery pass (real provider read path), `minutes` after now. */
export const recover = (o: Order, minutes = 0) =>
  recoverShopifyOrderUpdatesForShop(o.shopId, { now: new Date(Date.now() + minutes * 60_000) });

// ── observations ─────────────────────────────────────────────────────────────

export const receipts = (o: Order, eventType = 'orders/updated') => withTenant(o.shopId, (trx) =>
  trx('integration_webhook_events').where({ shop_id: o.shopId, integration: 'shopify', event_type: eventType })
    .orderBy('id').select('external_event_id', 'processing_status', 'processing_error', 'payload'))
  .then((rows: any[]) => rows.filter((r) => JSON.stringify(r.payload).includes(o.externalOrderId)));

export const statuses = async (o: Order) => (await receipts(o)).map((r) => r.processing_status);

export const intents = (o: Order, refundId: number) => withTenant(o.shopId, (trx) =>
  trx('integration_webhook_events').where({
    shop_id: o.shopId, event_type: 'refunds/reconcile', external_event_id: `system:refund:${refundId}`,
  }).select('processing_status'));

export const held = (o: Order) => withTenant(o.shopId, (trx) =>
  trx('orders as o').where({ 'o.shop_id': o.shopId, 'o.lasyncro_order_id': o.orderId })
    .first(trx.raw(`${pendingShopifyOrderUpdateSql('o')} AS held`))).then((r: any) => r.held as boolean);

export const commercial = (o: Order) => withTenant(o.shopId, async (trx) => {
  const order = await trx('orders').where({ lasyncro_order_id: o.orderId })
    .first('shopify_amendment_revision_at', 'shopify_amendment_pending', 'shipping_address1');
  return {
    lines: await trx('order_line_items').where({ lasyncro_order_id: o.orderId }).orderBy('lasyncro_line_item_id')
      .select('quantity', 'line_total', 'unit_price'),
    revision: order.shopify_amendment_revision_at
      ? new Date(order.shopify_amendment_revision_at).toISOString() : null,
    pending: order.shopify_amendment_pending,
    address: order.shipping_address1,
    applied: Number((await trx('domain_events').where({ shop_id: o.shopId, event_type: 'orders/amendment_applied' })
      .whereRaw(`event_payload->>'id' = ?`, [o.externalOrderId]).count('* as n').first() as any).n),
  };
});

export const netRevenue = (o: Order) => withTenant(o.shopId, async (trx) =>
  Number((await trx('order_revenue_units_net').where({ lasyncro_order_id: o.orderId })
    .sum({ n: 'net_revenue' }).first() as any).n ?? 0));

export const demand = (o: Order) => withTenant(o.shopId, async (trx) =>
  Number((await trx.raw(
    `SELECT COALESCE(SUM(${EFFECTIVE_ORDER_DEMAND_SQL}), 0) AS n FROM order_revenue_units oru WHERE oru.lasyncro_order_id = ?`,
    [o.orderId])).rows[0].n));

export const refundRows = (o: Order) => withTenant(o.shopId, async (trx) =>
  Number((await trx('refund_executions').where({ lasyncro_order_id: o.orderId }).count('* as n').first() as any).n));

export const shopifyAlerts = (o: Order) => withTenant(o.shopId, (trx) => trx('alerts')
  .where({ shop_id: o.shopId, entity_id: o.orderId, source: 'shopify_order_update' }).select('is_active', 'alert_type'));

/** Everything a commercial-only change must never touch. */
export const physical = (o: Order) => withTenant(o.shopId, async (trx) => ({
  truth: await trx('inventory_truth').where({ shop_id: o.shopId }).orderBy(['lasyncro_variant_id', 'location_code'])
    .select('location_code', 'on_hand_quantity', 'reserved_quantity', 'committed_quantity', 'available_quantity'),
  movements: await trx('inventory_movements').where({ shop_id: o.shopId })
    .orderBy('lasyncro_inventory_movement_id').select('movement_type', 'quantity_delta', 'location_code'),
  allocations: await trx('pick_reservation_allocations').where({ shop_id: o.shopId }).orderBy('allocation_id')
    .select('allocation_id', 'quantity'),
  batchOrders: await trx('pick_batch_orders').where({ shop_id: o.shopId }).orderBy('lasyncro_order_id')
    .select('pick_batch_id', 'lasyncro_order_id'),
  units: await trx('inventory_units').where({ shop_id: o.shopId }).orderBy('id').select('status', 'current_location_code'),
  warehouse: (await trx('order_warehouse_status').where({ lasyncro_order_id: o.orderId }).first('status'))?.status ?? null,
  lines: await trx('order_line_items').where({ lasyncro_order_id: o.orderId }).select('quantity'),
}));

// ── warehouse ────────────────────────────────────────────────────────────────

/** Release and pick the order through the real WMS routes, and open its pack session. */
export async function pickAndOpenPack(o: Order) {
  const { fx, shopId, orderId } = o;
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: [orderId], exclusive: true });
  expect(rel.status).toBe(201);
  const batchId = rel.body.pick_batch_id as string;
  expect(batchId).toEqual(expect.any(String)); // fixture precondition: the order was released
  const allocs = await withTenant(shopId, (trx) => trx('pick_reservation_allocations')
    .where({ shop_id: shopId, pick_batch_id: batchId }).select('*'));
  const gen = (await claim(fx.C.token, batchId)).body.pick_claim_generation;
  for (const a of allocs) {
    const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(fx.C.token)).send({
      pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
      reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: Number(a.quantity),
      pick_claim_generation: gen,
    });
    expect(pick.status).toBe(201);
  }
  const done = await complete(fx.C.token, batchId, gen);
  expect({ status: done.status, body: done.status === 200 ? '' : done.body }).toEqual({ status: 200, body: '' });
  const opened = await request(app).post(`/api/v1/wms/batch/${batchId}/pack/orders/${orderId}/open`)
    .set(bearer(fx.A.token)).send({});
  expect(opened.status).toBe(200);
  const barcode = (await withTenant(shopId, (trx) => trx('variants')
    .where({ shop_id: shopId, lasyncro_variant_id: fx.variants[0].lasyncro_variant_id }).first('barcode'))).barcode;
  const packOne = async () => {
    const res = await request(app).post('/api/v1/wms/pack/scan').set(bearer(fx.A.token)).send({
      pick_batch_id: batchId, lasyncro_order_id: orderId, quantity_confirmed: 1, scanned_value: barcode,
      client_event_id: crypto.randomUUID(), pack_session_id: opened.body.pack_session.id,
    });
    expect({ status: res.status < 300 ? 'ok' : res.status, body: res.status < 300 ? '' : res.body })
      .toEqual({ status: 'ok', body: '' });
  };
  const ship = async (partial: boolean) => {
    const res = await request(app).post(`/api/v1/wms/batch/${batchId}/ship`).set(bearer(fx.shop.ownerToken))
      .send({ lasyncro_order_id: orderId, partial_shipment: partial });
    expect({ status: res.status, body: res.status === 200 ? '' : res.body }).toEqual({ status: 200, body: '' });
  };
  return { batchId, packOne, ship };
}

export async function packAll(o: Order, pack: { packOne: () => Promise<void> }) {
  for (let i = 0; i < o.quantity; i++) await pack.packOne();
}

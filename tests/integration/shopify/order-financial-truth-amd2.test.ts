/**
 * AMD-2 (GH-1388) — RED evidence: an order's present value, payment status and refunds must agree with Shopify.
 * Real PostgreSQL (disposable synchroflow_test_* only). Orders start from signed ingress or the real sync writer;
 * only the Shopify Admin GraphQL client is mocked. Assertions read what the merchant reads.
 * NOT REGISTERED IN CI while it fails; it is registered with the approved correction.
 */
const mockShopify = jest.fn();
jest.mock('api-src/services/shopify/shopifyClient.service', () => ({
  ...jest.requireActual('api-src/services/shopify/shopifyClient.service'),
  createShopifyGraphQLClient: () => ({ request: (...args: unknown[]) => mockShopify(...args) }),
}));
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: jest.fn().mockResolvedValue(undefined),
}));

import crypto from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { app } from '../wms/pick-assign-sf-01.fixture';
import { syncShopifyOrders } from 'api-src/services/shopify/shopifyOrderSync.service';
import knexLib, { type Knex } from 'knex';
import * as migration0286 from '../../../apps/backend/migrations/20270110120000_0286_order_financial_truth';
import { computeRevenueMetrics } from 'api-src/workers/projections/metric-engine/revenue.metrics';
import { computeQueueMetrics } from 'api-src/workers/projections/metric-engine/queue.metrics';
import { projectRevenueDaily } from 'api-src/projections/orderRevenueDailyProjection';
import { GET_ORDERS_QUERY, GET_ORDER_LINES_QUERY } from 'api-src/services/shopify/shopify.queries';
import { recordOrderFinancials } from 'api-src/services/shopify/shopifyOrderFinancials.service';
import { runShopifyOrderFinancialRecovery } from 'api-src/services/shopify/shopifyOrderFinancialRecovery.service';
import { computeReturnsIntelligence } from 'api-src/services/returns/returnsIntelligence.service';
import {
  ago, asPlaced, commercial, demand, drain, fulfilled, netRevenue, numericId, physical, pickAndOpenPack, placement, post, priceEdit, removal, seed,
  shopifyHas, sold, then, updated, type Order, type State,
} from './order-amendment.fixture';

jest.setTimeout(240_000);
let base: Order;
beforeAll(async () => {
  process.env.SHOPIFY_WEBHOOK_SECRET ||= 'amd2-test-webhook-secret';
  process.env.SHOPIFY_API_SECRET ||= 'amd2-test-api-secret';
  base = await seed(1);
});
afterAll(async () => { await db.destroy(); });
beforeEach(() => mockShopify.mockReset());

type Status = 'PENDING' | 'AUTHORIZED' | 'PARTIALLY_PAID' | 'PAID' | 'PARTIALLY_REFUNDED' | 'REFUNDED' | 'VOIDED';
type Money = { status: Status; total: number; received: number; refunded: number };
const usd = (n: number) => ({ shopMoney: { amount: n.toFixed(2), currencyCode: 'USD' } });

/** Shopify's Admin snapshot of `state`, with the financial fields the API states for it. */
function shopifyShows(o: Order, state: State, m: Money) {
  shopifyHas(mockShopify, o, { ...state, total: m.total });
  const inner = mockShopify.getMockImplementation()!;
  mockShopify.mockImplementation(async (query: string, options: any) => {
    const res = await inner(query, options);
    if (query.includes('getOrderSnapshot') && res.data.order) {
      Object.assign(res.data.order, {
        displayFinancialStatus: m.status, totalReceivedSet: usd(m.received), totalRefundedSet: usd(m.refunded),
        netPaymentSet: usd(m.received - m.refunded),
        totalOutstandingSet: usd(m.status === 'VOIDED' ? 0 : m.total - (m.received - m.refunded)),
      });
    }
    return res;
  });
}

const orderUuid = (externalOrderId: string) => crypto.createHash('sha1')
  .update(`6ba7b810-9dad-11d1-80b4-00c04fd430c8:${base.shopId}:shopify:${externalOrderId}`)
  .digest('hex').slice(0, 32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5');
const variantNumericId = async () => {
  const row = await withTenant(base.shopId, (trx) => trx('external_product_identity_map').where({
    shop_id: base.shopId, platform: 'shopify', lasyncro_variant_id: base.fx.variants[0].lasyncro_variant_id,
  }).first('external_variant_id'));
  return Number(String(row.external_variant_id).split('/').pop());
};
async function asOrder(id: number, lineId: number, quantity: number): Promise<Order> {
  const orderId = orderUuid(String(id));
  const line = await withTenant(base.shopId, (trx) => trx('order_line_items')
    .where({ lasyncro_order_id: orderId }).first('lasyncro_line_item_id'));
  return { ...base, orderId, externalOrderId: String(id), lineGid: `gid://shopify/LineItem/${lineId}`,
    lineId: line.lasyncro_line_item_id, quantity };
}

type WebhookLine = { quantity: number; discount?: number };
/** A live orders/create delivery at 10.00 per unit. */
async function placed(paid: boolean, specs: WebhookLine[] = [{ quantity: 2 }]): Promise<Order> {
  const id = numericId();
  const variant = await variantNumericId();
  const lineIds = specs.map(() => numericId());
  const at = ago(900);
  const total = specs.reduce((n, s) => n + 10 * s.quantity - (s.discount ?? 0), 0).toFixed(2);
  await drain(base, async () => expect((await post(base, 'orders/create', {
    id, admin_graphql_api_id: `gid://shopify/Order/${id}`, currency: 'USD', total_price: total, subtotal_price: total,
    total_tax: '0.00', financial_status: paid ? 'paid' : 'pending', created_at: at, updated_at: at,
    line_items: specs.map((s, i) => ({
      id: lineIds[i], variant_id: variant, title: 'amd2 line', quantity: s.quantity, price: '10.00',
      total_discount: '0.00',
      discount_allocations: s.discount ? [{ amount: s.discount.toFixed(2), discount_application_index: 0 }] : [],
    })),
  }, `amd2-${crypto.randomUUID()}`)).status).toBe(200));
  return asOrder(id, lineIds[0], specs[0].quantity);
}

/** An order that already had `status` in Shopify when the shop's orders were synced. */
async function imported(status: Status, discount = 0): Promise<Order> {
  const id = numericId();
  const lineId = numericId();
  const variant = await variantNumericId();
  await drain(base, () => withTenant(base.shopId, (trx) => syncShopifyOrders({ trx, shopId: base.shopId, orderEdges: [{ node: {
    id: `gid://shopify/Order/${id}`, createdAt: ago(900), updatedAt: ago(600), currencyCode: 'USD',
    displayFinancialStatus: status, totalPriceSet: usd(20), subtotalPriceSet: usd(20), totalTaxSet: usd(0),
    shippingAddress: null, customer: null, lineItems: { edges: [{ node: {
      id: `gid://shopify/LineItem/${lineId}`, quantity: 2, sku: null, product: null,
      variant: { id: `gid://shopify/ProductVariant/${variant}`, sku: null }, originalUnitPriceSet: usd(10),
      discountedUnitPriceSet: usd(10), originalTotalSet: usd(20),
      ...(discount ? { discountAllocations: [{ allocatedAmountSet: usd(discount) }] } : {}),
    } }] },
  } }] })));
  return asOrder(id, lineId, 2);
}

const auth = () => ({ Authorization: `Bearer ${base.fx.shop.ownerToken}` });
/** What the order page shows. */
async function shown(o: Order) {
  const res = await request(app).get(`/api/v1/orders/${o.orderId}`)
    .set({ Authorization: `Bearer ${o.fx.shop.ownerToken}` });
  expect(res.status).toBe(200);
  const body = res.body.data ?? res.body;
  return { total: Number(body.total), payment: body.paymentState };
}
const deliver = async (o: Order, state: State, m: Money) => {
  shopifyShows(o, state, m);
  await drain(o, async () => expect((await updated(o, state.updatedAt)).status).toBe(200));
};
const placedState = (o: Order, at: string): State => ({ ...asPlaced(o, at), address: null });
const edited = (o: Order): State => {
  const s = then(placedState(o, ago(900)), ago(60), { reason: 'ORDER_EDIT', sales: [sold(o.lineGid, 1)] });
  return { ...s, lines: [{ gid: o.lineGid, quantity: 3, current: 3, unfulfilled: 3 }] };
};
const oneReturned = (o: Order, at = ago(60)): State => {
  const s = then(placedState(o, ago(900)), at, removal('REFUND', o.lineGid, 1));
  return { ...s, lines: [{ gid: o.lineGid, quantity: 2, current: 1, unfulfilled: 1 }] };
};

describe('the present total and payment status follow Shopify', () => {
  it('CONTROL a paid order that never changes agrees with Shopify', async () => {
    expect(await shown(await placed(true))).toEqual({ total: 20, payment: 'paid' });
  });

  it('CONTROL a pending order later paid in full is shown paid', async () => {
    const o = await placed(false);
    await drain(o, async () => expect((await post(o, 'orders/paid', {
      id: Number(o.externalOrderId), financial_status: 'paid', updated_at: ago(300),
    }, `amd2-${crypto.randomUUID()}`)).status).toBe(200));
    expect(await shown(o)).toEqual({ total: 20, payment: 'paid' });
  });

  it('a paid order edited upwards shows the new total, partially paid (the #1011 case)', async () => {
    const o = await placed(true);
    await deliver(o, edited(o), { status: 'PARTIALLY_PAID', total: 30, received: 20, refunded: 0 });
    expect(await demand(o)).toBe(3); // the operational edit itself applied
    expect(await shown(o)).toEqual({ total: 30, payment: 'partially_paid' });
  });

  it('a partial payment with no line change is shown partially paid', async () => {
    const o = await placed(false);
    await deliver(o, placedState(o, ago(60)), { status: 'PARTIALLY_PAID', total: 20, received: 5, refunded: 0 });
    expect(await shown(o)).toEqual({ total: 20, payment: 'partially_paid' });
  });

  it('a line refund shows the reduced total, partially refunded', async () => {
    const o = await placed(true);
    await deliver(o, oneReturned(o), { status: 'PARTIALLY_REFUNDED', total: 10, received: 20, refunded: 10 });
    expect(await shown(o)).toEqual({ total: 10, payment: 'partially_refunded' });
  });

  it('a voided authorization is shown voided, not unpaid', async () => {
    const o = await placed(false);
    await deliver(o, placedState(o, ago(60)), { status: 'VOIDED', total: 20, received: 0, refunded: 0 });
    expect(await shown(o)).toEqual({ total: 20, payment: 'voided' });
  });

  it('a refund after packing began still updates the commercial figures and nothing physical', async () => {
    const o = await seed(2);
    const pack = await pickAndOpenPack(o);
    await pack.packOne();
    const before = await physical(o);
    await deliver(o, then(asPlaced(o, ago(900)), ago(60), removal('REFUND', o.lineGid, 1)),
      { status: 'PARTIALLY_REFUNDED', total: 10, received: 20, refunded: 10 });
    expect(await physical(o)).toEqual(before);
    expect(await shown(o)).toEqual({ total: 10, payment: 'partially_refunded' });
  });

  it('a late orders/paid does not overwrite a newer refund state', async () => {
    const o = await placed(true);
    await deliver(o, oneReturned(o), { status: 'PARTIALLY_REFUNDED', total: 10, received: 20, refunded: 10 });
    await drain(o, async () => expect((await post(o, 'orders/paid', {
      id: Number(o.externalOrderId), financial_status: 'paid', updated_at: ago(800),
    }, `amd2-${crypto.randomUUID()}`)).status).toBe(200));
    expect((await shown(o)).payment).toBe('partially_refunded');
  });

  it('the order export and search show the same present values as Shopify', async () => {
    const o = await placed(true);
    await deliver(o, edited(o), { status: 'PARTIALLY_PAID', total: 30, received: 20, refunded: 0 });
    const csv = await request(app).post('/api/v1/exports/orders').set(auth()).send({ filters: {} });
    expect(csv.status).toBe(200);
    const [head, ...rows] = csv.text.trim().split('\n').map((r: string) => r.split(','));
    const row = rows.find((r: string[]) => r.some((c) => c === o.orderId || c === o.externalOrderId))!;
    const col = (name: string) => row[head.indexOf(name)];
    const search = await request(app).get('/api/v1/search').query({ q: o.externalOrderId }).set(auth());
    expect(search.status).toBe(200);
    const text = JSON.stringify(search.body);
    expect({ exportTotal: Number(col('total_price')), exportPayment: col('payment_state'),
      searchTotal: /USD (\d+\.\d\d)/.exec(text)?.[1], searchPayment: text.includes('partially_paid') })
      .toEqual({ exportTotal: 30, exportPayment: 'partially_paid', searchTotal: '30.00', searchPayment: true });
  });
});

describe('orders imported by sync keep the status Shopify states', () => {
  it.each<[Status, string]>([
    ['PAID', 'paid'], ['PARTIALLY_PAID', 'partially_paid'], ['PARTIALLY_REFUNDED', 'partially_refunded'],
    ['REFUNDED', 'refunded'], ['VOIDED', 'voided'],
  ])('%s', async (status, expected) => {
    expect((await shown(await imported(status))).payment).toBe(expected);
  });

  it.each<Status>(['REFUNDED', 'VOIDED'])('%s money is not reported as unpaid revenue at risk', async (status) => {
    const atRisk = () => withTenant(base.shopId, async (trx) =>
      (await computeRevenueMetrics(trx, String(base.shopId), new Date())).atRiskRevenue);
    const before = await atRisk();
    await imported(status);
    expect((await atRisk()) - before).toBe(0);
  });
});

describe('the refunded amount is the money Shopify refunded', () => {
  const refundedTotal = () => withTenant(base.shopId, async (trx) => Number((await trx('refund_executions as re')
    .join('orders as o', 'o.lasyncro_order_id', 're.lasyncro_order_id').where('o.shop_id', base.shopId)
    .sum({ n: 're.total_refund_amount' }).first() as any).n ?? 0));
  const refund = (o: Order, body: object, status = 'success', amount = '0.00') => drain(o, async () =>
    expect((await post(o, 'refunds/create', {
      id: numericId(), order_id: Number(o.externalOrderId), created_at: new Date().toISOString(),
      transactions: [{ id: numericId(), kind: 'refund', status, amount, currency: 'USD' }], ...body,
    }, `amd2-${crypto.randomUUID()}`)).status).toBe(200));
  const line = (o: Order, tax = '0.00') => ({
    quantity: 1, subtotal: '10.00', total_tax: tax, restock_type: 'no_restock',
    line_item: { id: Number(o.lineGid.split('/').pop()) },
  });

  it('CONTROL a line refund without tax or shipping records its amount', async () => {
    const o = await placed(true);
    const before = await refundedTotal();
    await refund(o, { refund_line_items: [line(o)] }, 'success', '10.00');
    expect((await refundedTotal()) - before).toBe(10);
    expect(await netRevenue(o)).toBe(10);
  });

  it('an amount-only refund is counted', async () => {
    const o = await placed(true);
    const before = await refundedTotal();
    await refund(o, { refund_line_items: [], order_adjustments: [{ kind: 'refund_discrepancy', amount: '-5.00' }] },
      'success', '5.00');
    expect((await refundedTotal()) - before).toBe(5);
  });

  it('refunded tax and shipping are counted, as shown under "Revenue refunded" in Returns', async () => {
    const o = await placed(true);
    const read = async () => JSON.stringify(await computeReturnsIntelligence(base.shopId as any));
    const pick = (s: string) => Number(/"total_revenue_refunded":"?(-?[\d.]+)/.exec(s)?.[1]);
    const before = pick(await read());
    await refund(o, { refund_line_items: [line(o, '2.00')], order_adjustments: [{ kind: 'shipping_refund', amount: '-5.00' }] },
      'success', '17.00');
    expect(pick(await read()) - before).toBe(17);
  });
});

describe('net revenue per order', () => {
  it('two lines of one variant count every unit once', async () => {
    const o = await placed(true, [{ quantity: 1 }, { quantity: 2 }]);
    expect({ demand: await demand(o), net: await netRevenue(o) }).toEqual({ demand: 3, net: 30 });
  });

  it('two lines of one variant count every unit once, larger line first', async () => {
    const o = await placed(true, [{ quantity: 2 }, { quantity: 1 }]);
    expect({ demand: await demand(o), net: await netRevenue(o) }).toEqual({ demand: 3, net: 30 });
  });

  it('a discounted webhook order is worth what the customer was charged', async () => {
    const o = await placed(true, [{ quantity: 2, discount: 5 }]);
    expect(await netRevenue(o)).toBe(15);
  });

  it('an update that changes nothing does not change net revenue of a discounted order', async () => {
    const o = await placed(true, [{ quantity: 2, discount: 5 }]);
    const before = await netRevenue(o);
    await deliver(o, { ...placedState(o, ago(60)), agreements: [placement(sold(o.lineGid, 2, 15))] },
      { status: 'PAID', total: 15, received: 15, refunded: 0 });
    expect(await netRevenue(o)).toBe(before);
  });

  const allLines = (o: Order) => withTenant(o.shopId, async (trx) => (await trx('order_line_items')
    .where({ lasyncro_order_id: o.orderId }).orderBy('quantity').select('external_line_item_id', 'quantity'))
    .map((l: any) => ({ gid: l.external_line_item_id as string, quantity: Number(l.quantity) })));
  /** Shopify's unchanged state for every line of `o`. */
  const unchanged = async (o: Order, unfulfilled?: number): Promise<State> => {
    const lines = await allLines(o);
    return { ...placedState(o, ago(60)), total: lines.reduce((n, l) => n + 10 * l.quantity, 0),
      lines: lines.map((l) => ({ ...l, unfulfilled: unfulfilled ?? l.quantity })),
      agreements: [placement(...lines.map((l) => sold(l.gid, l.quantity)))] };
  };

  it('ISOLATING two lines of one variant: the next order update corrects an unpicked order', async () => {
    const o = await placed(true, [{ quantity: 1 }, { quantity: 2 }]);
    await deliver(o, await unchanged(o), { status: 'PAID', total: 30, received: 30, refunded: 0 });
    expect({ demand: await demand(o), net: await netRevenue(o) }).toEqual({ demand: 3, net: 30 });
  });

  it('two lines of one variant do not block recording a price edit once the order is shipped', async () => {
    const o = await placed(true, [{ quantity: 1 }, { quantity: 2 }]);
    const lines = await allLines(o);
    for (const l of lines) await fulfilled(o, l.quantity, l.gid);
    await deliver(o, then(await unchanged(o, 0), ago(50), priceEdit(lines[0].gid, -5)),
      { status: 'PARTIALLY_REFUNDED', total: 25, received: 30, refunded: 5 });
    expect({ recorded: (await commercial(o)).applied, net: await netRevenue(o) }).toEqual({ recorded: 1, net: 25 });
  });

  it('CONTROL one line per variant: the same price edit on a shipped order is recorded', async () => {
    const o = await placed(true);
    await fulfilled(o, 2);
    await deliver(o, then(await unchanged(o, 0), ago(50), priceEdit(o.lineGid, -5)),
      { status: 'PARTIALLY_REFUNDED', total: 15, received: 20, refunded: 5 });
    expect({ recorded: (await commercial(o)).applied, net: await netRevenue(o) }).toEqual({ recorded: 1, net: 15 });
  });
});

describe('payment ordering', () => {
  /** Isolates the missing fence: the newer state is arranged directly, since no current writer can produce it. */
  it('ISOLATING an older orders/paid does not overwrite a newer stored state', async () => {
    const o = await placed(true);
    await withTenant(o.shopId, (trx) => trx('orders').where({ lasyncro_order_id: o.orderId })
      .update({ shopify_financial_status: 'partially_refunded', financials_source_at: ago(60) }));
    await drain(o, async () => expect((await post(o, 'orders/paid', {
      id: Number(o.externalOrderId), financial_status: 'paid', updated_at: ago(800),
    }, `amd2-${crypto.randomUUID()}`)).status).toBe(200));
    expect((await shown(o)).payment).toBe('partially_refunded');
  });
});

// ── the ratified rules (added with the implementation) ───────────────────────

const row = (o: Order) => withTenant(o.shopId, (trx) => trx('orders').where({ lasyncro_order_id: o.orderId }).first(
  'total_price', 'subtotal_price', 'total_tax', 'payment_state', 'shopify_financial_status', 'current_total_price',
  'total_received', 'total_refunded', 'total_outstanding', 'financials_source_at', 'shopify_amendment_revision_hash',
  'aggregate_version'));
const metrics = (shopId = base.shopId) => withTenant(shopId, (trx) => computeRevenueMetrics(trx, String(shopId), new Date()));
const write = (o: Order, node: object, at: string, shopId = o.shopId) => withTenant(shopId, (trx) =>
  recordOrderFinancials(trx, { shopId, orderId: o.orderId, source: node, sourceUpdatedAt: at }));
const node = (m: Money, over: object = {}) => ({
  currencyCode: 'USD', displayFinancialStatus: m.status, currentTotalPriceSet: usd(m.total),
  currentSubtotalPriceSet: usd(m.total), currentTotalTaxSet: usd(0), totalReceivedSet: usd(m.received),
  totalRefundedSet: usd(m.refunded), netPaymentSet: usd(m.received - m.refunded),
  totalOutstandingSet: usd(m.total - m.received + m.refunded), ...over,
});
const PAID: Money = { status: 'PAID', total: 20, received: 20, refunded: 0 };

describe('figures stay distinct and creation totals stay', () => {
  it('value, collected, refunded and outstanding are kept apart from the creation totals', async () => {
    const o = await placed(true);
    await deliver(o, edited(o), { status: 'PARTIALLY_PAID', total: 30, received: 20, refunded: 0 });
    expect(await row(o)).toMatchObject({
      total_price: '20.00', payment_state: 'paid', shopify_financial_status: 'partially_paid',
      current_total_price: '30.00', total_received: '20.00', total_refunded: '0.00', total_outstanding: '10.00',
    });
  });

  it('refreshing the figures stamps no revision and leaves every operational value alone', async () => {
    const o = await placed(false);
    const state = async () => {
      const { shopify_amendment_revision_hash, aggregate_version, payment_state } = await row(o);
      return { shopify_amendment_revision_hash, aggregate_version, payment_state, physical: await physical(o),
        demand: await demand(o), net: await netRevenue(o), applied: (await commercial(o)).applied };
    };
    const before = await state();
    expect(await write(o, node({ status: 'PARTIALLY_PAID', total: 20, received: 5, refunded: 0 }), ago(60))).toBe('recorded');
    expect(await state()).toEqual(before);
  });

  it('a payment-only order update changes no quantity, stock or revenue', async () => {
    const o = await placed(false);
    const before = { physical: await physical(o), demand: await demand(o), net: await netRevenue(o) };
    await deliver(o, placedState(o, ago(60)), { status: 'PARTIALLY_PAID', total: 20, received: 5, refunded: 0 });
    expect(await row(o)).toMatchObject({ shopify_financial_status: 'partially_paid', total_received: '5.00' });
    expect({ physical: await physical(o), demand: await demand(o), net: await netRevenue(o) }).toEqual(before);
    const changes = await withTenant(o.shopId, (trx) => trx('domain_events').where({ shop_id: o.shopId, event_type: 'orders/amendment_applied' })
      .whereRaw(`event_payload->>'id' = ?`, [o.externalOrderId]).select(trx.raw(`event_payload->'quantity_changes' AS changes`)));
    expect(changes.flatMap((e: any) => e.changes)).toEqual([]);
  });

  it('a paid order stays ready to ship after an edit or a refund changes its payment status', async () => {
    const o = await placed(true);
    const ready = () => withTenant(o.shopId, async (trx) => {
      const m = await computeQueueMetrics(trx, String(o.shopId), new Date());
      return m.queueReadyToShip;
    });
    const before = await ready();
    await write(o, node({ status: 'PARTIALLY_REFUNDED', total: 10, received: 20, refunded: 10 }), ago(60));
    expect(await ready()).toBe(before);
    await write(o, node({ status: 'PARTIALLY_PAID', total: 30, received: 20, refunded: 0 }), ago(50));
    expect(await ready()).toBe(before);
  });
});

describe('stale and inconsistent figures are refused', () => {
  it('an older snapshot changes nothing', async () => {
    const o = await placed(true);
    await write(o, node({ status: 'PARTIALLY_REFUNDED', total: 10, received: 20, refunded: 10 }), ago(60));
    const before = await row(o);
    expect(await write(o, node(PAID), ago(120))).toBe('stale');
    expect(await row(o)).toEqual(before);
  });

  it('at the same moment, a webhook without collected money does not replace a snapshot', async () => {
    const o = await placed(true);
    const at = ago(60);
    await write(o, node({ status: 'PARTIALLY_REFUNDED', total: 10, received: 20, refunded: 10 }), at);
    expect(await write(o, { financial_status: 'paid', currency: 'USD' }, at)).toBe('stale');
    expect(await write(o, { financial_status: 'paid', currency: 'USD' }, ago(10))).toBe('recorded');
    // The newer status is known; the money behind it is not, until the next snapshot.
    expect(await row(o)).toMatchObject({ shopify_financial_status: 'paid', total_received: null, current_total_price: '10.00' });
  });

  it.each<[string, object]>([
    ['another currency', { currencyCode: 'EUR' }],
    ['money in another currency', { totalReceivedSet: { shopMoney: { amount: '20.00', currencyCode: 'EUR' } } }],
    ['net payment that does not add up', { netPaymentSet: usd(19) }],
    ['more refunded than received', { totalRefundedSet: usd(21), netPaymentSet: usd(-1) }],
    ['a missing amount', { totalOutstandingSet: null }],
    ['a malformed amount', { currentTotalPriceSet: { shopMoney: { amount: 'NaN', currencyCode: 'USD' } } }],
    ['an unknown status', { displayFinancialStatus: 'SOMETHING_NEW' }],
    ['uncaptured money reported as received', { displayFinancialStatus: 'AUTHORIZED' }],
  ])('%s is refused and the last good figures stay', async (_name, over) => {
    const o = await placed(true);
    await write(o, node(PAID), ago(120));
    const before = await row(o);
    expect(await write(o, node(PAID, over), ago(60))).toBe('refused');
    expect(await row(o)).toEqual(before);
  });

  it('refused figures do not stop the operational part of the same update', async () => {
    const o = await placed(true);
    await deliver(o, edited(o), { status: 'AUTHORIZED', total: 30, received: 20, refunded: 0 });
    expect(await demand(o)).toBe(3);
    expect(await shown(o)).toEqual({ total: 20, payment: 'paid' });
  });

  it('another shop cannot write an order\'s figures', async () => {
    const o = await placed(true);
    const other = await seed(1);
    const before = await row(o);
    expect(other.shopId).not.toBe(o.shopId);
    expect(await write(o, node({ status: 'REFUNDED', total: 0, received: 20, refunded: 20 }), ago(1), other.shopId)).toBe('skipped');
    expect(await row(o)).toEqual(before);
  });
});

describe('paid revenue and outstanding payments', () => {
  it.each<[string, Money, number, number]>([
    ['fully paid', PAID, 20, 0],
    ['a deposit does not make an order paid revenue', { status: 'PARTIALLY_PAID', total: 20, received: 5, refunded: 0 }, 0, 15],
    ['unpaid', { status: 'PENDING', total: 20, received: 0, refunded: 0 }, 0, 20],
    ['authorized is not collected', { status: 'AUTHORIZED', total: 20, received: 0, refunded: 0 }, 0, 20],
    ['an amount-only refund leaves merchandise revenue as it is', { status: 'PARTIALLY_REFUNDED', total: 20, received: 20, refunded: 6 }, 20, 0],
    ['fully refunded', { status: 'REFUNDED', total: 0, received: 20, refunded: 20 }, 0, 0],
    ['voided', { status: 'VOIDED', total: 20, received: 0, refunded: 0 }, 0, 0],
  ])('%s', async (_name, m, paid, outstanding) => {
    const before = await metrics();
    const o = await placed(false);
    await write(o, node(m, m.status === 'REFUNDED' || m.status === 'PARTIALLY_REFUNDED' ? { totalOutstandingSet: usd(0) } : {}), ago(60));
    const after = await metrics();
    expect({ paid: Number((after.pendingRevenue - before.pendingRevenue).toFixed(2)),
      outstanding: Number((after.atRiskRevenue - before.atRiskRevenue).toFixed(2)) }).toEqual({ paid, outstanding });
  });

  it('a paid order edited upwards keeps its merchandise revenue, with the uncollected part owed separately', async () => {
    const before = await metrics();
    const o = await placed(true);
    await write(o, node({ status: 'PARTIALLY_PAID', total: 30, received: 20, refunded: 0 }), ago(60));
    const after = await metrics();
    // The order lines are unchanged here, so merchandise revenue stays 20 whatever was collected.
    expect({ paid: Number((after.pendingRevenue - before.pendingRevenue).toFixed(2)),
      outstanding: Number((after.atRiskRevenue - before.atRiskRevenue).toFixed(2)) }).toEqual({ paid: 20, outstanding: 10 });
  });

  it('the daily figure follows a refund, down to zero when nothing is left', async () => {
    const o = await placed(false);
    const daily = () => withTenant(o.shopId, async (trx) => {
      await projectRevenueDaily(trx, String(o.shopId), 1, new Date());
      const r = await trx('revenue_projection_daily').where({ shop_id: o.shopId })
        .sum({ revenue: 'gross_revenue', orders: 'order_count' }).first() as any;
      return { revenue: Number(r.revenue), orders: Number(r.orders) };
    });
    const before = await daily();
    await write(o, node(PAID), ago(120));
    expect(await daily()).toEqual({ revenue: before.revenue + 20, orders: before.orders + 1 });
    await write(o, node({ status: 'REFUNDED', total: 0, received: 20, refunded: 20 }, { totalOutstandingSet: usd(0) }), ago(60));
    expect(await daily()).toEqual(before);
  });

  it('a day whose only order is refunded keeps no earlier figure', async () => {
    const o = await placed(false);
    const day = '2001-02-03';
    await withTenant(o.shopId, (trx) => trx('orders').where({ lasyncro_order_id: o.orderId })
      .update({ order_created_at: `${day}T12:00:00Z` }));
    const figure = () => withTenant(o.shopId, async (trx) => {
      await projectRevenueDaily(trx, String(o.shopId), 1, new Date());
      const r = await trx('revenue_projection_daily').where({ shop_id: o.shopId, revenue_date: day }).first('gross_revenue', 'order_count');
      return { gross_revenue: Number(r.gross_revenue), order_count: Number(r.order_count) };
    });
    await write(o, node(PAID), ago(120));
    expect(await figure()).toEqual({ gross_revenue: 20, order_count: 1 });
    await write(o, node({ status: 'REFUNDED', total: 0, received: 20, refunded: 20 }, { totalOutstandingSet: usd(0) }), ago(60));
    expect(await figure()).toEqual({ gross_revenue: 0, order_count: 0 });
  });
});

describe('refund confirmation', () => {
  const refundRow = (o: Order) => withTenant(o.shopId, (trx) => trx('refund_executions')
    .where({ lasyncro_order_id: o.orderId }).first('total_refund_amount', 'returned_amount', 'pending_amount'));
  const send = (o: Order, status: string) => drain(o, async () => expect((await post(o, 'refunds/create', {
    id: numericId(), order_id: Number(o.externalOrderId), created_at: new Date().toISOString(), refund_line_items: [],
    transactions: [{ id: numericId(), kind: 'refund', status, amount: '5.00', currency: 'USD' }],
  }, `amd2-${crypto.randomUUID()}`)).status).toBe(200));

  it('a pending refund counts only once Shopify includes it in the order', async () => {
    const o = await placed(true);
    await send(o, 'pending');
    expect(await refundRow(o)).toEqual({ total_refund_amount: '0.00', returned_amount: '0.00', pending_amount: '5.00' });
    await write(o, node(PAID), ago(30));
    expect((await refundRow(o)).total_refund_amount).toBe('0.00');
    await write(o, node({ status: 'PARTIALLY_REFUNDED', total: 20, received: 20, refunded: 5 }), ago(20));
    expect(await refundRow(o)).toEqual({ total_refund_amount: '5.00', returned_amount: '5.00', pending_amount: '0.00' });
  });

  it('a failed refund returned nothing', async () => {
    const o = await placed(true);
    await send(o, 'failure');
    expect((await refundRow(o)).total_refund_amount).toBe('0.00');
  });
});

describe('discounts and same-variant lines', () => {
  it('a discount that does not divide evenly keeps every cent', async () => {
    const o = await placed(true, [{ quantity: 3, discount: 10 }]); // 20.00 over 3 units
    expect(await netRevenue(o)).toBe(20);
  });

  it('a synced order takes off order-level discounts too', async () => {
    expect(await netRevenue(await imported('PAID', 5))).toBe(15);
  });

  // Mocked answers cannot show that a field was never asked for.
  it('both queries that create orders ask Shopify for the discounts on each line', () => {
    const guard = readFileSync(path.join(process.cwd(), 'apps/backend/src/services/order-identity-guard.service.ts'), 'utf8');
    for (const query of [GET_ORDERS_QUERY, guard, GET_ORDER_LINES_QUERY]) {
      expect(query.match(/lineItems\(/g)).toHaveLength(1);
      expect(query.slice(query.indexOf('lineItems('))).toContain('discountAllocations { allocatedAmountSet { shopMoney { amount } } }');
      // Without this a longer order is stored short and nothing says so.
      expect(query.slice(query.indexOf('lineItems('))).toContain('pageInfo { hasNextPage');
    }
  });

  it('lines of one variant at different prices add up, in demand, revenue and the sale movement', async () => {
    const o = await placed(true, [{ quantity: 1, discount: 3 }, { quantity: 2 }]);
    const sale = await withTenant(o.shopId, (trx) => trx('inventory_movements as m')
      .join('order_revenue_units as u', trx.raw('u.lasyncro_revenue_unit_id::text = m.reference_id::text') as any)
      .where('u.lasyncro_order_id', o.orderId).where('m.movement_type', 'sale').pluck('m.quantity_delta'));
    expect({ demand: await demand(o), net: await netRevenue(o), sale: sale.map(Number) }).toEqual({ demand: 3, net: 27, sale: [-3] });
  });
});

describe('historical recovery', () => {
  type Detail = { refunds?: { id: number; amount: number; status?: string }[]; lines?: { gid: string; quantity: number; discount?: number }[] };
  /** Shopify's answers to the two recovery reads. */
  const shopifyAnswers = (o: Order, state: State, m: Money, d: Detail) => {
    shopifyShows(o, state, m);
    const inner = mockShopify.getMockImplementation()!;
    mockShopify.mockImplementation(async (query: string, options: any) => !query.includes('getOrderFinancialRecovery')
      ? inner(query, options)
      : { data: { order: {
        id: `gid://shopify/Order/${o.externalOrderId}`, updatedAt: state.updatedAt,
        refunds: (d.refunds ?? []).map((r) => ({ id: `gid://shopify/Refund/${r.id}`, transactions: {
          pageInfo: { hasNextPage: false },
          edges: [{ node: { kind: 'REFUND', status: r.status ?? 'SUCCESS', amountSet: usd(r.amount) } }],
        } })),
        lineItems: { pageInfo: { hasNextPage: false }, edges: (d.lines ?? [{ gid: o.lineGid, quantity: o.quantity }]).map((l) => ({ node: {
          id: l.gid, quantity: l.quantity, originalTotalSet: usd(10 * l.quantity),
          discountAllocations: l.discount ? [{ allocatedAmountSet: usd(l.discount) }] : [],
        } })) },
      } } });
  };
  const run = (o: Order, planDigest?: string) => runShopifyOrderFinancialRecovery({
    shopId: o.shopId, externalOrderIds: [o.externalOrderId], ...(planDigest ? { execute: { planDigest } } : {}) });
  /** The order as releases before AMD-2 left it. */
  const forget = (o: Order) => withTenant(o.shopId, (trx) => trx('orders').where({ lasyncro_order_id: o.orderId }).update({
    shopify_financial_status: null, current_total_price: null, current_subtotal_price: null, current_total_tax: null,
    total_received: null, total_refunded: null, total_outstanding: null, financials_source_at: null }));
  const linesOf = (o: Order) => withTenant(o.shopId, async (trx) => (await trx('order_line_items')
    .where({ lasyncro_order_id: o.orderId }).orderBy('quantity').select('external_line_item_id', 'quantity', 'line_total', 'unit_price')));

  it('dry run writes nothing; execution records the figures once and leaves everything else', async () => {
    const o = await placed(true);
    await forget(o);
    shopifyAnswers(o, placedState(o, ago(60)), { status: 'PARTIALLY_REFUNDED', total: 20, received: 20, refunded: 5 }, {});
    const before = { row: await row(o), physical: await physical(o) };
    const dry = await run(o);
    expect(dry).toMatchObject({ mode: 'dry-run', orders: [{ blockers: [], actions: [{ kind: 'set_order_figures' }] }] });
    expect(await row(o)).toEqual(before.row);

    await run(o, dry.planDigest);
    expect(await row(o)).toMatchObject({ shopify_financial_status: 'partially_refunded', total_refunded: '5.00',
      total_price: before.row.total_price, payment_state: before.row.payment_state });
    expect(await physical(o)).toEqual(before.physical);
    expect((await run(o)).alreadyClean).toEqual([o.externalOrderId]);
  });

  it('a refund gets the money it returned', async () => {
    const o = await placed(true);
    const refundId = numericId();
    await drain(o, async () => expect((await post(o, 'refunds/create', { id: refundId, order_id: Number(o.externalOrderId),
      created_at: new Date().toISOString(), refund_line_items: [] }, `amd2-${crypto.randomUUID()}`)).status).toBe(200));
    shopifyAnswers(o, placedState(o, ago(60)), { status: 'PARTIALLY_REFUNDED', total: 20, received: 20, refunded: 7 },
      { refunds: [{ id: refundId, amount: 7 }] });
    await run(o, (await run(o)).planDigest);
    const refund = await withTenant(o.shopId, (trx) => trx('refund_executions').where({ lasyncro_order_id: o.orderId }).first());
    expect(refund).toMatchObject({ total_refund_amount: '7.00', returned_amount: '7.00', pending_amount: '0.00' });
  });

  /** Two lines of one variant, one discounted, recorded as the old code did: last line only, before discounts. */
  async function damaged() {
    const o = await placed(true, [{ quantity: 1 }, { quantity: 2, discount: 4 }]);
    await withTenant(o.shopId, async (trx) => {
      await trx('order_line_items').where({ lasyncro_order_id: o.orderId, quantity: 2 }).update({ unit_price: 10, line_total: 20 });
      await trx('order_revenue_units').where({ lasyncro_order_id: o.orderId }).update({ quantity: 2, unit_price: 10, line_total: 20 });
    });
    const lines = (await linesOf(o)).map((l: any) => ({ gid: l.external_line_item_id, quantity: Number(l.quantity),
      ...(Number(l.quantity) === 2 ? { discount: 4 } : {}) }));
    const state = { ...placedState(o, ago(60)), lines };
    shopifyAnswers(o, state, { status: 'PAID', total: 26, received: 26, refunded: 0 }, { lines });
    return { o, lines };
  }

  it('an order nobody has worked on gets its lost units and discount back; stock is only reported', async () => {
    const { o } = await damaged();
    expect({ demand: await demand(o), net: await netRevenue(o) }).toEqual({ demand: 2, net: 20 });
    const movements = (await physical(o)).movements;
    const dry = await run(o);
    expect(dry.orders[0].blockers).toEqual([]);
    expect(dry.orders[0].review).toEqual([expect.stringMatching(/^SALE_MOVEMENT_COUNTED_2_OF_3:/)]);
    await run(o, dry.planDigest);
    expect({ demand: await demand(o), net: await netRevenue(o) }).toEqual({ demand: 3, net: 26 });
    expect((await physical(o)).movements).toEqual(movements);
    expect((await run(o)).alreadyClean).toEqual([o.externalOrderId]);
  });

  it('a shipped order gets its revenue back without new demand', async () => {
    const { o, lines } = await damaged();
    for (const l of lines) await fulfilled(o, l.quantity, l.gid);
    const before = { demand: await demand(o), physical: await physical(o) };
    const dry = await run(o);
    expect(dry.orders[0].blockers).toEqual([]);
    await run(o, dry.planDigest);
    expect(await netRevenue(o)).toBe(26);
    expect({ demand: await demand(o), physical: await physical(o) }).toEqual(before);
  });

  it('a change of demand after picking began is blocked for a person to decide', async () => {
    const { o } = await damaged();
    await withTenant(o.shopId, (trx) => trx('order_warehouse_status').insert({ lasyncro_order_id: o.orderId, status: 'picking' })
      .onConflict('lasyncro_order_id').merge({ status: 'picking' }));
    const before = await netRevenue(o);
    const dry = await run(o);
    expect(dry.orders[0].blockers).toEqual([expect.stringMatching(/^DEMAND_CHANGE_AFTER_WORK_STARTED:/)]);
    await expect(run(o, dry.planDigest)).rejects.toThrow('ORDER_FINANCIAL_RECOVERY_BLOCKED');
    expect(await netRevenue(o)).toBe(before);
  });

  it('execution needs named orders and the digest of an unchanged plan', async () => {
    const o = await placed(true);
    await forget(o);
    shopifyAnswers(o, placedState(o, ago(60)), PAID, {});
    const { planDigest } = await run(o);
    await expect(runShopifyOrderFinancialRecovery({ shopId: o.shopId, execute: { planDigest } }))
      .rejects.toThrow('ORDER_FINANCIAL_RECOVERY_ORDERS_REQUIRED');
    shopifyAnswers(o, placedState(o, ago(50)), { ...PAID, received: 25 }, {});
    await expect(run(o, planDigest)).rejects.toThrow('ORDER_FINANCIAL_RECOVERY_PLAN_CHANGED');
    expect((await row(o)).shopify_financial_status).toBeNull();
  });

  it('an order of another shop is not found', async () => {
    const o = await placed(true);
    const other = await seed(1);
    await expect(runShopifyOrderFinancialRecovery({ shopId: other.shopId, externalOrderIds: [o.externalOrderId] }))
      .rejects.toThrow('ORDER_FINANCIAL_RECOVERY_ORDER_NOT_FOUND');
  });
});

describe('migration 0286 (every exercise is rolled back)', () => {
  let admin: Knex;
  const SENTINEL = new Error('__rollback__');
  beforeAll(() => {
    if (!/^synchroflow_test_[A-Za-z0-9_]+$/.test(process.env.PGDATABASE ?? '')) throw new Error('not a disposable DB');
    admin = knexLib({ client: 'pg', pool: { min: 0, max: 1 }, connection: { host: process.env.PGHOST,
      port: Number(process.env.PGPORT ?? 5432), user: process.env.PGMIGRATION_USER,
      password: process.env.PGMIGRATION_PASSWORD, database: process.env.PGDATABASE } });
  });
  afterAll(async () => { await admin.destroy(); });
  const rolledBack = (body: (trx: Knex.Transaction) => Promise<void>) =>
    admin.transaction(async (trx) => { await body(trx); throw SENTINEL; }).catch((e) => { if (e !== SENTINEL) throw e; });

  const state = async (trx: Knex.Transaction) => (await trx.raw(`SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
      c.relacl::text AS acl, c.reloptions::text AS options,
      (SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull, ',' ORDER BY a.attname)
         FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns,
      (SELECT string_agg(k.conname, ',' ORDER BY k.conname) FROM pg_constraint k WHERE k.conrelid = c.oid) AS constraints,
      CASE WHEN c.relkind = 'v' THEN pg_get_viewdef(c.oid) END AS view
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'
      AND c.relname IN ('orders', 'refund_executions', 'order_revenue_units_net') ORDER BY c.relname`)).rows;

  it('down removes exactly what up adds, and up restores it', () => rolledBack(async (trx) => {
    const up = await state(trx);
    await migration0286.down(trx);
    const down = await state(trx);
    expect(down.map((r: any) => [r.relname, r.acl, r.options, r.relrowsecurity, r.relforcerowsecurity]))
      .toEqual(up.map((r: any) => [r.relname, r.acl, r.options, r.relrowsecurity, r.relforcerowsecurity]));
    expect(JSON.stringify(down)).not.toMatch(/financials_source_at|returned_amount|orders_shopify_financials_check/);
    await migration0286.up(trx);
    expect(await state(trx)).toEqual(up);
  }));

  it('existing revenue keeps its value under both view definitions', async () => {
    await placed(true, [{ quantity: 3 }]);
    await rolledBack(async (trx) => {
      const read = async () => (await trx.raw(`SELECT lasyncro_revenue_unit_id, net_quantity, net_revenue::numeric(14,2)::text AS net
        FROM order_revenue_units_net WHERE line_total = quantity * unit_price ORDER BY 1`)).rows;
      const after = await read();
      expect(after.length).toBeGreaterThan(0);
      await migration0286.down(trx);
      expect(await read()).toEqual(after);
    });
  });

  it.each<[string, object]>([
    ['more refunded than received', { total_received: 5, total_refunded: 6, total_outstanding: 0 }],
    ['an unknown status', { shopify_financial_status: 'something_new' }],
    ['collected money without refunded and outstanding', { total_received: 5, total_refunded: null, total_outstanding: null }],
    ['figures without their source time', { financials_source_at: null, shopify_financial_status: null, total_received: 1, total_refunded: 0, total_outstanding: 0 }],
  ])('the database refuses %s', async (_name, columns) => {
    const o = await placed(true);
    await expect(withTenant(o.shopId, (trx) => trx('orders').where({ lasyncro_order_id: o.orderId }).update(columns)))
      .rejects.toThrow('orders_shopify_financials_check');
  });
});

/**
 * AMD-1 (GH-1387) — one Shopify order line, one identity (`gid://shopify/LineItem/<id>`).
 * Real PostgreSQL (disposable synchroflow_test_* only). Orders start from a real numeric REST `orders/create`
 * delivery through signed ingress and projection; only the Shopify Admin GraphQL client is mocked.
 * "Stored numeric" cases set the column back to the bare number a pre-fix webhook left behind.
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
import db, { withTenant, runWithTenantContext } from '@lasyncro/backend-core/db.js';
import { projectDomainEvent } from 'api-src/projection/projection.engine';
import { CanonicalContractError } from 'api-src/services/mappers/canonicalContractError';
import { planShopifyHistoricalCanonicalRepair } from 'api-src/services/shopify/historicalCanonicalRepair.service';
import {
  ago, commercial, demand, drain, fulfilled, netRevenue, numericId, pickAndOpenPack, physical, placement,
  post, priceEdit, removal, seed, shopifyHas, sold, sync, then, type Order, type State,
} from './order-amendment.fixture';

jest.setTimeout(240_000);
let base: Order;
beforeAll(async () => {
  process.env.SHOPIFY_WEBHOOK_SECRET ||= 'amd1-test-webhook-secret';
  process.env.SHOPIFY_API_SECRET ||= 'amd1-test-api-secret';
  base = await seed(1);
});
afterAll(async () => { await db.destroy(); });
beforeEach(() => mockShopify.mockReset());

type Spec = { variant?: number; quantity: number };
const STREET = { name: 'Amd One', address1: '1 Test St', address2: null, city: 'Testville', zip: '00000', phone: null };
/** The same address as Shopify's Admin snapshot states it. */
const ADDRESS = { ...STREET, provinceCode: null, countryCode: 'US' } as unknown as Record<string, string>;
type Intake = Order & { lineIds: number[]; variantNumericIds: number[] };

const variantNumericId = (index: number) => withTenant(base.shopId, async (trx) => {
  const row = await trx('external_product_identity_map')
    .where({ shop_id: base.shopId, platform: 'shopify', lasyncro_variant_id: base.fx.variants[index].lasyncro_variant_id })
    .first('external_variant_id');
  return Number(String(row.external_variant_id).split('/').pop());
});

const orderUuid = (externalOrderId: string) => crypto.createHash('sha1')
  .update(`6ba7b810-9dad-11d1-80b4-00c04fd430c8:${base.shopId}:shopify:${externalOrderId}`)
  .digest('hex').slice(0, 32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5');

async function webhookPayload(specs: Spec[]) {
  const id = numericId();
  const lineIds = specs.map(() => numericId());
  const variantNumericIds = await Promise.all(specs.map((s) => variantNumericId(s.variant ?? 0)));
  const total = specs.reduce((n, s) => n + 10 * s.quantity, 0).toFixed(2);
  const at = ago(900);
  const payload = {
    id, admin_graphql_api_id: `gid://shopify/Order/${id}`, currency: 'USD', total_price: total,
    subtotal_price: total, total_tax: '0.00', created_at: at, updated_at: at,
    shipping_address: { ...STREET, province_code: null, country_code: 'US' },
    line_items: specs.map((s, i) => ({
      id: lineIds[i], variant_id: variantNumericIds[i], title: 'amd1 line', quantity: s.quantity, price: '10.00',
    })),
  };
  return { id, lineIds, variantNumericIds, payload };
}

/** The same order as the sync worker records it (GraphQL shape, GID identities). */
const syncPayload = (p: Awaited<ReturnType<typeof webhookPayload>>) => ({
  // The sync writer stores a numeric order ID and GID line IDs.
  id: String(p.id), currencyCode: 'USD', createdAt: p.payload.created_at, updatedAt: p.payload.updated_at,
  shippingAddress: ADDRESS,
  totalPriceSet: { shopMoney: { amount: p.payload.total_price } },
  subtotalPriceSet: { shopMoney: { amount: p.payload.subtotal_price } },
  totalTaxSet: { shopMoney: { amount: '0.00' } },
  lineItems: { edges: p.payload.line_items.map((l) => ({ node: {
    id: `gid://shopify/LineItem/${l.id}`, quantity: l.quantity, title: l.title,
    variant: { id: `gid://shopify/ProductVariant/${l.variant_id}` },
    originalUnitPriceSet: { shopMoney: { amount: l.price } },
  } })) },
});

async function ingestSync(payload: unknown) {
  const [row] = await withTenant(base.shopId, (trx) => trx('domain_events').insert({
    shop_id: base.shopId, event_type: 'orders/sync', event_version: 1, event_time: new Date(),
    external_event_id: `amd1-sync-${crypto.randomUUID()}`, event_payload: payload,
  }).returning(['id']));
  await runWithTenantContext(base.shopId, () => projectDomainEvent(Number(row.id)));
}

async function ingestWebhook(payload: unknown) {
  await drain(base, async () => {
    const res = await post(base, 'orders/create', payload, `amd1-${crypto.randomUUID()}`);
    expect(res.status).toBe(200);
  });
}

async function asOrder(p: Awaited<ReturnType<typeof webhookPayload>>): Promise<Intake> {
  const orderId = orderUuid(String(p.id));
  const line = await withTenant(base.shopId, (trx) => trx('order_line_items')
    .where({ lasyncro_order_id: orderId }).orderBy('lasyncro_line_item_id').first('lasyncro_line_item_id'));
  return {
    fx: base.fx, shopId: base.shopId, domain: base.domain, orderId, externalOrderId: String(p.id),
    lineGid: `gid://shopify/LineItem/${p.lineIds[0]}`, lineId: line.lasyncro_line_item_id,
    quantity: p.payload.line_items[0].quantity, lineIds: p.lineIds, variantNumericIds: p.variantNumericIds,
  };
}

async function webhookOrder(specs: Spec[] = [{ quantity: 3 }]): Promise<Intake> {
  const p = await webhookPayload(specs);
  await ingestWebhook(p.payload);
  return asOrder(p);
}

const gid = (id: number) => `gid://shopify/LineItem/${id}`;

const lines = (o: Order) => withTenant(o.shopId, (trx) => trx('order_line_items')
  .where({ lasyncro_order_id: o.orderId }).orderBy('external_line_item_id')
  .select('external_line_item_id', 'quantity', 'lasyncro_line_item_id'));

const identities = async (o: Order) => (await lines(o)).map((l: any) => [l.external_line_item_id, l.quantity]);

type Stored = 'gid' | 'numeric';
const store = (o: Order, form: Stored) => form === 'gid' ? Promise.resolve() : withTenant(o.shopId, async (trx) => {
  await trx.raw(
    `UPDATE order_line_items SET external_line_item_id = split_part(external_line_item_id, '/', 5)
      WHERE lasyncro_order_id = ? AND external_line_item_id LIKE 'gid://%'`, [o.orderId]);
});

/** Shopify's view of the order with `current` units on its first line after the given further agreements. */
const shopifyState = (o: Order, current: number, ...more: Parameters<typeof then>[2][]): State => {
  const placed: State = {
    updatedAt: ago(900), total: 10 * o.quantity, address: ADDRESS, agreements: [placement(sold(o.lineGid, o.quantity))],
    lines: [{ gid: o.lineGid, quantity: Math.max(o.quantity, current), current, unfulfilled: current }],
  };
  return then(placed, ago(60), ...more);
};
const added = (lineGid: string, units: number) => ({ reason: 'ORDER_EDIT' as const, sales: [sold(lineGid, units)] });

const refundRowsByLine = (o: Order) => withTenant(o.shopId, (trx) => trx('refund_execution_line_items as l')
  .join('refund_executions as e', 'e.lasyncro_refund_execution_id', 'l.lasyncro_refund_execution_id')
  .where('e.lasyncro_order_id', o.orderId).select('l.refunded_quantity', 'l.refunded_amount'))
  .then((rows: any[]) => rows.map((r) => [Number(r.refunded_quantity), Number(r.refunded_amount)]));

async function refund(o: Order, items: { lineId: number; quantity: number }[]) {
  const id = numericId();
  await drain(o, async () => {
    const res = await post(o, 'refunds/create', {
      id, order_id: Number(o.externalOrderId), created_at: new Date().toISOString(),
      refund_line_items: items.map((i) => ({
        quantity: i.quantity, subtotal: (10 * i.quantity).toFixed(2), restock_type: 'no_restock',
        line_item: { id: i.lineId },
      })),
    }, `amd1-${crypto.randomUUID()}`);
    expect(res.status).toBe(200);
  });
}

describe('intake stores one GID per Shopify line', () => {
  it('a numeric REST webhook line is stored as a GID', async () => {
    const o = await webhookOrder();
    expect(await identities(o)).toEqual([[o.lineGid, 3]]);
  });

  it('two lines of one variant stay two rows with their own IDs, for webhook and then sync', async () => {
    const p = await webhookPayload([{ quantity: 1 }, { quantity: 2 }]);
    await ingestWebhook(p.payload);
    const o = await asOrder(p);
    const expected = [[gid(p.lineIds[0]), 1], [gid(p.lineIds[1]), 2]];
    expect(await identities(o)).toEqual(expected);
    await ingestSync(syncPayload(p));
    expect(await identities(o)).toEqual(expected);
  });

  it('webhook then sync, sync then webhook, and duplicate delivery converge on the same row', async () => {
    const p = await webhookPayload([{ quantity: 3 }]);
    await ingestWebhook(p.payload);
    const o = await asOrder(p);
    const first = await lines(o);
    await ingestSync(syncPayload(p));
    await ingestWebhook(p.payload);
    expect(await lines(o)).toEqual(first);

    const q = await webhookPayload([{ quantity: 3 }]);
    await ingestSync(syncPayload(q));
    const s = await asOrder(q);
    const synced = await lines(s);
    await ingestWebhook(q.payload);
    expect(await lines(s)).toEqual(synced);
    expect(await identities(s)).toEqual([[s.lineGid, 3]]);
  });

  it('a later sync corrects a stored numeric row in place, keeping its line key and each line its own ID', async () => {
    const p = await webhookPayload([{ quantity: 1 }, { quantity: 2 }]);
    await ingestSync(syncPayload(p));
    const o = await asOrder(p);
    const before = await lines(o);
    await store(o, 'numeric');
    await ingestSync(syncPayload(p));
    expect(await lines(o)).toEqual(before);
  });
});

/** A picked order's reduction needs somewhere to put the surplus (merchant WMS setting). */
const configureProblemBin = () => withTenant(base.shopId, async (trx) => {
  const settings = await trx('shop_wms_settings').where({ shop_id: base.shopId }).first('problem_bin_location');
  if (settings?.problem_bin_location) return;
  const w = await trx('warehouses').where({ shop_id: base.shopId, is_default: true }).first('warehouse_id', 'root_location_code');
  const code = `AMD1-PB-${base.shopId}`;
  await trx('warehouse_locations').insert({ shop_id: base.shopId, warehouse_id: w.warehouse_id, location_code: code,
    type: 'bin', parent_location_code: w.root_location_code, active: true, zone_type: 'problem' });
  await trx('shop_wms_settings').where({ shop_id: base.shopId }).update({ problem_bin_location: code, updated_at: trx.fn.now() });
});

describe.each<Stored>(['gid', 'numeric'])('order changes on a stored %s row', (form) => {
  async function arranged(specs?: Spec[]) {
    const o = await webhookOrder(specs);
    await store(o, form);
    return o;
  }
  const onlyRow = async (o: Order) => (await lines(o)).map((l: any) => [l.lasyncro_line_item_id, l.quantity]);

  it('an update without line changes succeeds and alters nothing', async () => {
    const o = await arranged();
    const before = await lines(o);
    expect(await sync(mockShopify, o, shopifyState(o, 3))).toBe(200);
    expect(await lines(o)).toEqual(before);
    expect(await demand(o)).toBe(3);
  });

  it('edit up, down, remove and add again keep one row and Shopify\'s quantity', async () => {
    const o = await arranged();
    let state = shopifyState(o, 5, added(o.lineGid, 2));
    for (const [current, next] of [
      [5, state],
      [2, (state = then(state, ago(50), removal('ORDER_EDIT', o.lineGid, 3)))],
      [0, (state = then(state, ago(40), removal('ORDER_EDIT', o.lineGid, 2)))],
      [4, (state = then(state, ago(30), added(o.lineGid, 4)))],
    ] as [number, State][]) {
      const at = { ...next, lines: [{ gid: o.lineGid, quantity: 9, current, unfulfilled: current }] };
      await drain(o, async () => expect(await sync(mockShopify, o, at)).toBe(200));
      expect(await onlyRow(o)).toEqual([[o.lineId, current]]);
      expect(await demand(o)).toBe(current);
      expect(await netRevenue(o)).toBe(10 * current);
    }
  });

  it('an edit that adds a new line keeps the stored row and counts each unit once', async () => {
    const o = await arranged();
    const newGid = gid(numericId());
    const state = shopifyState(o, 3, added(newGid, 2));
    state.lines.push({ gid: newGid, quantity: 2, variant: { id: `gid://shopify/ProductVariant/${await variantNumericId(1)}` } });
    await drain(o, async () => expect(await sync(mockShopify, o, state)).toBe(200));
    expect((await lines(o)).map((l: any) => l.quantity).sort()).toEqual([2, 3]);
    expect({ demand: await demand(o), net: await netRevenue(o) }).toEqual({ demand: 5, net: 50 });
  });

  it('a price change after fulfillment is recorded without touching lines or demand', async () => {
    const o = await arranged();
    await fulfilled(o, 3);
    const before = await lines(o);
    const state = shopifyState(o, 3, priceEdit(o.lineGid, -5));
    state.lines[0].unfulfilled = 0;
    await drain(o, async () => expect(await sync(mockShopify, o, state)).toBe(200));
    expect(await lines(o)).toEqual(before);
    expect({ applied: (await commercial(o)).applied, demand: await demand(o), net: await netRevenue(o) })
      .toEqual({ applied: 1, demand: 0, net: 25 });
  });

  it('a line refund records its line and reduces net revenue once', async () => {
    const o = await arranged();
    await refund(o, [{ lineId: o.lineIds[0], quantity: 1 }]);
    expect(await refundRowsByLine(o)).toEqual([[1, 10]]);
    expect(await netRevenue(o)).toBe(20);
  });

  it('two lines of one variant in one refund record both quantities', async () => {
    const o = await arranged([{ quantity: 1 }, { quantity: 2 }]);
    await refund(o, [{ lineId: o.lineIds[0], quantity: 1 }, { lineId: o.lineIds[1], quantity: 2 }]);
    expect(await refundRowsByLine(o)).toEqual([[3, 30]]);
  });

  it('a fulfillment links to its line on first receipt', async () => {
    const o = await arranged();
    await fulfilled(o, 1);
    const ledger = await withTenant(o.shopId, (trx) => trx('order_line_shopify_fulfillments')
      .where({ lasyncro_order_id: o.orderId }).select('lasyncro_line_item_id', 'quantity'));
    expect(ledger).toEqual([{ lasyncro_line_item_id: o.lineId, quantity: 1 }]);
    expect(await demand(o)).toBe(2);
  });

  it('a reduction while picking holds custody and raises one task for the exact units', async () => {
    const o = await arranged();
    await drain(o, async () => expect((await post(o, 'orders/paid', {
      id: Number(o.externalOrderId), admin_graphql_api_id: `gid://shopify/Order/${o.externalOrderId}`,
      financial_status: 'paid', currency: 'USD', total_price: '30.00', processed_at: ago(800),
      created_at: ago(900), updated_at: ago(800),
    }, `amd1-${crypto.randomUUID()}`)).status).toBe(200));
    await configureProblemBin();
    await pickAndOpenPack(o);
    const before = await physical(o);
    await drain(o, async () => expect(await sync(mockShopify, o, shopifyState(o, 3))).toBe(200));
    expect(await physical(o)).toEqual(before);

    const reduced = shopifyState(o, 2, removal('ORDER_EDIT', o.lineGid, 1));
    expect(await sync(mockShopify, o, reduced)).toBe(200);
    const tasks = await withTenant(o.shopId, (trx) => trx('problem_center_tasks')
      .where({ shop_id: o.shopId, source_exception_id: o.lineId }).select('quantity', 'exception_type'));
    expect(tasks).toEqual([{ quantity: 1, exception_type: 'order_amended' }]);
    expect((await commercial(o)).lines).toHaveLength(1);
  });
});

describe('invalid or conflicting line identity is a contract fault, not a stall', () => {
  async function rejected(mutate: (p: any, other: Intake) => void) {
    const other = await webhookOrder();
    const p = await webhookPayload([{ quantity: 1 }, { quantity: 1, variant: 1 }]);
    mutate(p.payload, other);
    const [row] = await withTenant(base.shopId, (trx) => trx('domain_events').insert({
      shop_id: base.shopId, event_type: 'orders/create', event_version: 1, event_time: new Date(),
      external_event_id: `amd1-bad-${crypto.randomUUID()}`, event_payload: p.payload,
    }).returning(['id']));
    await expect(runWithTenantContext(base.shopId, () => projectDomainEvent(Number(row.id))))
      .rejects.toBeInstanceOf(CanonicalContractError);
    const orders = await withTenant(base.shopId, (trx) => trx('orders')
      .where({ lasyncro_order_id: orderUuid(String(p.id)) }));
    expect(orders).toEqual([]);
  }

  it('rejects a non-Shopify line ID', () => rejected((p) => { p.line_items[0].id = 'line-1'; }));
  it('rejects a missing line ID', () => rejected((p) => { delete p.line_items[0].id; }));
  it('rejects one ID on two lines', () => rejected((p) => { p.line_items[1].id = p.line_items[0].id; }));
  it('rejects an ID already held by another order', () =>
    rejected((p, other) => { p.line_items[0].id = other.lineIds[0]; }));
});

describe('historical repair inspection', () => {
  it('does not report a healthy stored-numeric order as needing line repair', async () => {
    const o = await webhookOrder();
    await store(o, 'numeric');
    const plan = await withTenant(o.shopId, (trx) => planShopifyHistoricalCanonicalRepair(trx, o.shopId));
    expect(plan.candidates.filter((c) => c.externalOrderId === o.externalOrderId && c.lineItemRepairRequired))
      .toEqual([]);
  });
});

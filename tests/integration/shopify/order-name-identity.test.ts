/**
 * Release B — merchant-facing Shopify order names.
 * The exact name Shopify states (custom prefix/suffix included) is stored on the canonical external order identity,
 * shown and searchable, kept across updates, isolated per shop, and recoverable for orders stored without it.
 * Real PostgreSQL (disposable synchroflow_test_* only). Orders start from signed ingress or the real sync writer;
 * only the Shopify Admin GraphQL client is mocked.
 */
const mockShopify = jest.fn();
jest.mock('api-src/services/shopify/shopifyClient.service', () => ({
  ...jest.requireActual('api-src/services/shopify/shopifyClient.service'),
  createShopifyGraphQLClient: () => ({ request: (...args: unknown[]) => mockShopify(...args) }),
}));
// The early-fulfilment fetch builds its client through the factory.
jest.mock('api-src/services/shopify-client.factory', () => ({
  createShopifyGraphQLClient: () => ({ request: (...args: unknown[]) => mockShopify(...args) }),
}));
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: jest.fn().mockResolvedValue(undefined),
}));

import crypto from 'crypto';
import request from 'supertest';
import knexLib, { type Knex } from 'knex';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { app } from '../wms/pick-assign-sf-01.fixture';
import { syncShopifyOrders } from 'api-src/services/shopify/shopifyOrderSync.service';
import { recoverOrderIdentityAfterCommit } from 'api-src/services/order-identity-guard.service';
import { matchOrders } from 'api-src/services/wms/scanIdentification.service';
import {
  ago, asPlaced, drain, numericId, post, seed, shopifyHas, updated, type Order,
} from './order-amendment.fixture';

jest.setTimeout(240_000);
let shopA: Order;
let shopB: Order;
let admin: Knex;
beforeAll(async () => {
  process.env.SHOPIFY_WEBHOOK_SECRET ||= 'order-name-test-webhook-secret';
  process.env.SHOPIFY_API_SECRET ||= 'order-name-test-api-secret';
  shopA = await seed(1);
  shopB = await seed(1);
  admin = knexLib({ client: 'pg', connection: {
    host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
    user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD,
  } });
});
afterAll(async () => { await admin.destroy(); await db.destroy(); });
beforeEach(() => mockShopify.mockReset());

const usd = (n: number) => ({ shopMoney: { amount: n.toFixed(2), currencyCode: 'USD' } });
const auth = (o: Order) => ({ Authorization: `Bearer ${o.fx.shop.ownerToken}` });

async function variantNumericId(shop: Order) {
  const row = await withTenant(shop.shopId, (trx) => trx('external_product_identity_map').where({
    shop_id: shop.shopId, platform: 'shopify', lasyncro_variant_id: shop.fx.variants[0].lasyncro_variant_id,
  }).first('external_variant_id'));
  return Number(String(row.external_variant_id).split('/').pop());
}

const identity = (shop: Order, externalOrderId: string | number) => withTenant(shop.shopId, (trx) =>
  trx('external_order_identity_map')
    .where({ shop_id: shop.shopId, platform: 'shopify', external_order_id: String(externalOrderId) })
    .first('lasyncro_order_id', 'external_order_name'));

/** A live orders/create delivery. */
async function placed(shop: Order, name: string | undefined) {
  const id = numericId();
  const variant = await variantNumericId(shop);
  const at = ago(900);
  await drain(shop, async () => expect((await post(shop, 'orders/create', {
    id, admin_graphql_api_id: `gid://shopify/Order/${id}`, ...(name ? { name } : {}), currency: 'USD',
    total_price: '10.00', subtotal_price: '10.00', total_tax: '0.00', financial_status: 'paid',
    created_at: at, updated_at: at,
    line_items: [{ id: numericId(), variant_id: variant, title: 'name line', quantity: 1, price: '10.00',
      total_discount: '0.00', discount_allocations: [] }],
  }, `name-${crypto.randomUUID()}`)).status).toBe(200));
  const row = await identity(shop, id);
  return { externalOrderId: String(id), orderId: String(row.lasyncro_order_id) };
}

const syncedNode = async (shop: Order, id: number, name: string | undefined) => ({
  id: `gid://shopify/Order/${id}`, ...(name ? { name } : {}), createdAt: ago(900), updatedAt: ago(600),
  currencyCode: 'USD', displayFinancialStatus: 'PAID', totalPriceSet: usd(10), subtotalPriceSet: usd(10),
  totalTaxSet: usd(0), shippingAddress: null, customer: null, lineItems: { edges: [{ node: {
    id: `gid://shopify/LineItem/${id}`, quantity: 1, sku: null, product: null,
    variant: { id: `gid://shopify/ProductVariant/${await variantNumericId(shop)}`, sku: null },
    originalUnitPriceSet: usd(10), discountedUnitPriceSet: usd(10), originalTotalSet: usd(10),
  } }] },
});
const synced = (shop: Order, node: unknown) => drain(shop, () => withTenant(shop.shopId, (trx) =>
  syncShopifyOrders({ trx, shopId: shop.shopId, orderEdges: [{ node }] })));

const detail = async (shop: Order, orderId: string) => {
  const res = await request(app).get(`/api/v1/orders/${orderId}`).set(auth(shop));
  expect(res.status).toBe(200);
  return res.body.data ?? res.body;
};
const searchOrders = async (shop: Order, q: string) => {
  const res = await request(app).get('/api/v1/search').query({ q, type: 'order' }).set(auth(shop));
  expect(res.status).toBe(200);
  return JSON.stringify(res.body);
};

/** An orders/updated whose Shopify snapshot states `name`. */
async function amended(shop: Order, order: { orderId: string; externalOrderId: string }, name: string | undefined) {
  const target = { ...shop, ...order } as Order;
  const line = await withTenant(shop.shopId, (trx) => trx('order_line_items')
    .where({ lasyncro_order_id: order.orderId }).first('external_line_item_id'));
  const at = ago(30);
  shopifyHas(mockShopify, { ...target, lineGid: line.external_line_item_id, quantity: 1 },
    { ...asPlaced({ ...target, lineGid: line.external_line_item_id, quantity: 1 }, at), address: null });
  const inner = mockShopify.getMockImplementation()!;
  mockShopify.mockImplementation(async (query: string, options: any) => {
    const res = await inner(query, options);
    if (query.includes('getOrderSnapshot') && res.data.order && name) res.data.order.name = name;
    return res;
  });
  await drain(target, async () => expect((await updated(target, at)).status).toBe(200));
}

describe('the exact Shopify order name is stored', () => {
  it('from a signed orders/create, with its custom prefix and suffix', async () => {
    const o = await placed(shopA, 'DK#1001-W');
    expect((await identity(shopA, o.externalOrderId)).external_order_name).toBe('DK#1001-W');
    expect((await detail(shopA, o.orderId)).externalOrderName).toBe('DK#1001-W');
  });

  it('never invented: an order delivered without a name has none', async () => {
    const o = await placed(shopA, undefined);
    expect((await identity(shopA, o.externalOrderId)).external_order_name).toBeNull();
    expect((await detail(shopA, o.orderId)).externalOrderName).toBeNull();
  });

  it('from the order sync, and a repeated sync fills a missing name', async () => {
    const named = numericId();
    await synced(shopA, await syncedNode(shopA, named, '#2001.SE'));
    expect((await identity(shopA, named)).external_order_name).toBe('#2001.SE');

    const late = numericId();
    await synced(shopA, await syncedNode(shopA, late, undefined));
    expect((await identity(shopA, late)).external_order_name).toBeNull();
    await synced(shopA, await syncedNode(shopA, late, '#2002.SE'));
    expect((await identity(shopA, late)).external_order_name).toBe('#2002.SE');
  });

  it('from the fetch made when a fulfilment arrives before its order', async () => {
    const id = numericId();
    const node = await syncedNode(shopA, id, 'EARLY-3001');
    // A GraphQL answer holds only the fields the query asked for.
    mockShopify.mockImplementation(async (query: string) => {
      const { name, ...rest } = node as Record<string, unknown>;
      return { data: { order: { ...rest, ...(/\bname\b/.test(query) ? { name } : {}),
        lineItems: { ...node.lineItems, pageInfo: { hasNextPage: false } } } } };
    });
    await drain(shopA, () => recoverOrderIdentityAfterCommit({ shopId: shopA.shopId, externalOrderNumericId: String(id) }));
    expect((await identity(shopA, id)).external_order_name).toBe('EARLY-3001');
  });
});

describe('the name stays the same through later updates', () => {
  it('an order update fills a missing name and never replaces a stored one', async () => {
    const o = await placed(shopA, undefined);
    await amended(shopA, o, '#4001');
    expect((await identity(shopA, o.externalOrderId)).external_order_name).toBe('#4001');
    await amended(shopA, o, undefined);
    await amended(shopA, o, '#9999');
    expect((await identity(shopA, o.externalOrderId)).external_order_name).toBe('#4001');
  });
});

describe('a merchant finds the order by its name, in their own shop only', () => {
  it('search, scan and export use the name; the same name in another shop stays separate', async () => {
    const a = await placed(shopA, '#5001-X');
    const b = await placed(shopB, '#5001-X');

    for (const q of ['#5001-X', '5001-x']) {
      const found = await searchOrders(shopA, q);
      expect(found).toContain(a.orderId);
      expect(found).toContain('"label":"#5001-X"');
      expect(found).not.toContain(b.orderId);
    }
    expect(await searchOrders(shopB, '#5001-X')).not.toContain(a.orderId);

    for (const scan of ['#5001-X', '5001-X']) {
      const matches = await withTenant(shopA.shopId, (trx) => matchOrders(trx, shopA.shopId, scan));
      expect(matches.map((m: any) => [m.lasyncro_order_id, m.external_order_name])).toEqual([[a.orderId, '#5001-X']]);
    }

    expect((await request(app).get(`/api/v1/orders/${b.orderId}`).set(auth(shopA))).status).toBe(404);

    const csv = await request(app).post('/api/v1/exports/orders').set(auth(shopA)).send({ filters: {} });
    expect(csv.status).toBe(200);
    const [head, ...rows] = csv.text.trim().split('\n').map((r: string) => r.split(','));
    const column = head.indexOf('order_number');
    expect(column).toBeGreaterThanOrEqual(0);
    const cells = rows.filter((r: string[]) => r.includes(a.orderId) || r.includes(b.orderId));
    expect(cells.map((r: string[]) => r[column])).toEqual(['#5001-X']);
  });
});

describe('orders stored before the name was kept', () => {
  it('migration 0287 recovers names from the Shopify payloads already stored, per shop', async () => {
    const webhook = await placed(shopA, '#6001');
    const imported = numericId();
    await synced(shopB, await syncedNode(shopB, imported, 'B-6002'));
    const unnamed = await placed(shopA, undefined);
    const ids = [webhook.externalOrderId, String(imported), unnamed.externalOrderId];
    await admin('external_order_identity_map').whereIn('external_order_id', ids).update({ external_order_name: null });

    const { RECOVER_ORDER_NAMES_SQL } = jest.requireActual(
      '../../../apps/backend/migrations/20270111120000_0287_shopify_order_name');
    await admin.transaction((trx) => trx.raw(RECOVER_ORDER_NAMES_SQL));

    expect((await identity(shopA, webhook.externalOrderId)).external_order_name).toBe('#6001');
    expect((await identity(shopB, imported)).external_order_name).toBe('B-6002');
    expect((await identity(shopA, unnamed.externalOrderId)).external_order_name).toBeNull();
  });
});

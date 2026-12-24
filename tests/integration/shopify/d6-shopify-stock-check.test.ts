/**
 * D6 — comparing a counted product with Shopify when its correction was not sent (R14, R22–R24), and requesting the
 * count of a review. Real PostgreSQL (disposable synchroflow_test_* only), a really converged opening cutover, the real
 * routes, ingress and projection. Only Shopify Admin GraphQL is replaced.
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
import request from 'supertest';
import db, { systemQuery, withTenant } from '@lasyncro/backend-core/db.js';
import { syncProducts } from 'api-src/services/shopify/shopifyProducts.core';
import { rebuildInventoryProjectionForVariants } from 'api-src/services/inventory/rebuildInventoryProjection';
import { claimRecountTask, closeCount, createRecountTask, recordCount } from 'api-src/services/wms/inventoryRecount.service';
import { dispatchNextRecountCorrection, RECOUNT_CORRECTION_SYNCS as SYNCS } from 'api-src/services/wms/shopifyRecountCorrectionSync.service';
import { handleAppUninstalled } from 'api-src/api/shopify/handlers/handleAppUninstalled';
import { app, createMember, pumpEvents, type Fx } from '../wms/pick-assign-sf-01.fixture';
import { makeRecoverySyncEligible, provisionLinkedShopifyIntegration } from '../wms/receive-recovery-sync-eligibility.fixture';
import { issueTestToken } from '../../unit/helpers/auth';
import { ago, drain as project, numericId, pickAndOpenPack, post, seed, type Order } from './order-amendment.fixture';

jest.setTimeout(300_000);
let shop: { shopId: number; ownerId: number; ownerToken: string };
let members: { A: any; C: any };
let locationGid: string;
beforeAll(async () => {
  if (!/^synchroflow_test_[A-Za-z0-9_]+$/.test(process.env.PGDATABASE ?? '')) throw new Error('disposable database required');
  process.env.SHOPIFY_API_SECRET ||= 'd6-test-api-secret';
  process.env.SHOPIFY_WEBHOOK_SECRET ||= process.env.SHOPIFY_API_SECRET;
  process.env.SHOPIFY_API_KEY ||= 'd6-test-api-key';
  process.env.API_URL ||= 'https://api.test';
  const domain = `d6c-${crypto.randomBytes(4).toString('hex')}.myshopify.com`;
  const params: Record<string, string> = { shop: domain, timestamp: String(Math.floor(Date.now() / 1000)) };
  const hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!)
    .update(Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('&')).digest('hex');
  expect((await request(app).get('/api/v1/integrations/shopify/install').query({ ...params, hmac }).redirects(0)).status).toBe(302);
  const ghost = (await systemQuery(db.raw('SELECT public.resolve_auth_user_by_email(?) AS value',
    [`shopify-install+${domain}@lasyncro.internal`]))).rows[0].value;
  shop = { shopId: ghost.shop_id, ownerId: ghost.id, ownerToken: issueTestToken({ userId: ghost.id, shopId: ghost.shop_id, tier: 'scale' }) };
  await provisionLinkedShopifyIntegration(shop.shopId, domain);
  for (let i = 0; i < 3; i += 1) await pumpEvents(shop.shopId);
  expect((await request(app).post('/api/v1/lifecycle/ft2/confirm').set('Authorization', `Bearer ${shop.ownerToken}`).send({})).status).toBe(200);
  await pumpEvents(shop.shopId);
  locationGid = `gid://shopify/Location/${await makeRecoverySyncEligible(shop.shopId, shop.ownerId)}`;
  members = { A: await createMember(shop.shopId, 'd6c-a'), C: await createMember(shop.shopId, 'd6c-c') };
});
afterAll(() => db.destroy());
beforeEach(() => mockShopify.mockReset());

/** Project what `action` produced and, as the projection worker does, record how far projection has come. */
async function drain(o: Order, action: () => Promise<unknown>) {
  await project(o, action);
  await withTenant(o.shopId, (trx) => trx.raw(`
    INSERT INTO projection_cursors (projection_name, last_processed_event_id)
    SELECT 'orders_projection', max(id) FROM domain_events WHERE shop_id = ?
    ON CONFLICT (projection_name) DO UPDATE SET last_processed_event_id = GREATEST(projection_cursors.last_processed_event_id, excluded.last_processed_event_id)`, [o.shopId]));
}

const T = <R>(fn: (trx: any) => Promise<R>) => withTenant(shop.shopId, fn) as Promise<R>;
type Product = { variantId: string; productId: string; bin: string; itemGid: string };
let serial = 0;

/** A product linked to Shopify, with ten units in one new pick bin, counted once. */
async function product(): Promise<Product> {
  const [product, variant, item] = [numericId(), numericId(), numericId()];
  const external = `gid://shopify/ProductVariant/${variant}`;
  const bin = `D6C-${++serial}`;
  const p = await T(async (trx) => {
    await syncProducts(trx, shop.shopId, [{ node: {
      id: `gid://shopify/Product/${product}`, title: 'D6C', status: 'ACTIVE', productType: 'Widgets', featuredImage: null,
      variants: { edges: [{ node: {
        id: external, title: 'Default Title', sku: `D6C-${variant}`, barcode: `D6C${variant}`, image: null,
        inventoryItem: { id: `gid://shopify/InventoryItem/${item}`, unitCost: { amount: '4.00' } },
      } }] },
    } }]);
    const { lasyncro_variant_id: variantId } = await trx('external_product_identity_map')
      .where({ shop_id: shop.shopId, external_variant_id: external }).first('lasyncro_variant_id');
    const { lasyncro_product_id: productId } = await trx('variants').where({ lasyncro_variant_id: variantId }).first('lasyncro_product_id');
    const root = await trx('warehouses').where({ shop_id: shop.shopId, is_default: true }).first('warehouse_id', 'root_location_code');
    await trx('warehouse_locations').insert({
      shop_id: shop.shopId, warehouse_id: root.warehouse_id, location_code: bin, type: 'bin',
      parent_location_code: root.root_location_code, active: true, zone_type: 'pick',
    });
    return { variantId, productId, bin, itemGid: `gid://shopify/InventoryItem/${item}` };
  });
  await stock(p, 10);
  await count(p, 10);
  return p;
}
const stock = (p: Product, quantity: number) => T(async (trx) => {
  await trx('inventory_movements').insert({
    lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(), shop_id: shop.shopId,
    lasyncro_variant_id: p.variantId, location_code: p.bin, movement_type: 'manual_adjustment', quantity_delta: quantity,
    reference_type: 'test_fixture', reference_id: crypto.randomUUID(), platform: 'wms', triggered_by: 'test_fixture', occurred_at: new Date(),
  });
  await rebuildInventoryProjectionForVariants(shop.shopId, [p.variantId], trx, new Date());
});
const api = (method: 'get' | 'post', path: string, token = shop.ownerToken) =>
  (request(app) as any)[method](`/api/v1/wms${path}`).set('Authorization', `Bearer ${token}`);

type Counted = { taskId: string; lineId: string };
/** Count the bin; a difference is accepted and committed through the owner's routes. */
async function count(p: Product, found: number): Promise<Counted> {
  const operation = (generation: string | null) => ({ operation_id: crypto.randomUUID(), claim_generation: generation });
  const { recount_task_id: taskId } = await T((trx) => createRecountTask(trx, {
    shopId: shop.shopId, scope: 'location', locationCode: p.bin, createdBy: shop.ownerId,
  })) as any;
  const { claim_generation: generation } = await T((trx) => claimRecountTask(trx, shop.shopId, taskId, shop.ownerId, operation(null))) as any;
  const { recount_line_id: lineId } = await T((trx) => trx('inventory_recount_lines').where({ recount_task_id: taskId }).first('recount_line_id'));
  await T((trx) => recordCount(trx, {
    shopId: shop.shopId, recountTaskId: taskId, recountLineId: lineId, countedQuantity: found, countMethod: 'bin_quantity',
    countedBy: shop.ownerId, recovery: operation(generation),
  }));
  const closed = await api('post', `/recount-tasks/${taskId}/close`).send(operation(generation));
  expect({ status: closed.status, code: closed.body.code }).toEqual({ status: 200, code: undefined });
  const { status } = await T((trx) => trx('inventory_recount_tasks').where({ recount_task_id: taskId }).first('status'));
  if (status === 'manual_review') {
    const accepted = await api('post', `/recount-tasks/${taskId}/lines/${lineId}/review`).send({ decision: 'accept', variance_reason: 'unrecorded_external_workflow' });
    expect({ status: accepted.status, code: accepted.body.code }).toEqual({ status: 200, code: undefined });
    const committed = await api('post', `/recount-tasks/${taskId}/commit`).send({});
    expect({ status: committed.status, code: committed.body.code }).toEqual({ status: 200, code: undefined });
  }
  return { taskId, lineId };
}
const order = (p: Product): Promise<Order> => seed(1, {
  shop, ...members, variants: [{ lasyncro_variant_id: p.variantId, lasyncro_product_id: p.productId }],
} as unknown as Fx);
const fulfil = (o: Order, at: string) => drain(o, async () => {
  expect((await post(o, 'fulfillments/create', {
    id: numericId(), order_id: Number(o.externalOrderId), status: 'success', created_at: at, updated_at: at,
    line_items: [{ id: Number(o.lineGid.split('/').pop()), quantity: 1, variant_id: null }],
  }, `d6c-${crypto.randomUUID()}`)).status).toBe(200);
});
const review = (o: Order): Promise<any> => T((trx) => trx('inventory_reconciliation_conflicts').where({ lasyncro_line_item_id: o.lineId }).first('*'));

/** An order fulfilled before a count and delivered after it: its units are under review. */
async function underReview(p: Product): Promise<Order> {
  const o = await order(p);
  const at = ago(0);
  const { on_hand_quantity: now } = await T((trx) => trx('inventory_truth').where({ lasyncro_variant_id: p.variantId, location_code: p.bin }).first('on_hand_quantity'));
  await count(p, Number(now));
  await fulfil(o, at);
  expect(await review(o)).toMatchObject({ status: 'open' });
  return o;
}
/** The review is settled by a count that found its unit gone; that correction is held. */
async function heldCorrection(): Promise<{ p: Product } & Counted> {
  const p = await product();
  const o = await underReview(p);
  const counted = await count(p, 9);
  expect(await review(o)).toMatchObject({ status: 'resolved' });
  return { p, ...counted };
}

const sync = (c: Counted): Promise<any> => T((trx) => trx(SYNCS).where({ recount_line_id: c.lineId }).first('*'));
const alert = (p: Product): Promise<any> => T((trx) => trx('alerts').where({ alert_key: `shopify_stock_check:${p.variantId}` }).first('*'));
const movements = (p: Product) => T((trx) => trx('inventory_movements').where({ lasyncro_variant_id: p.variantId }).orderBy('lasyncro_inventory_movement_id').select('*'));
const check = async (c: Counted, token?: string) => {
  const res = await api('post', `/recount-tasks/${c.taskId}/lines/${c.lineId}/shopify-check`, token).send({});
  return { status: res.status, body: res.body };
};
/** Shopify answers `onHand` for exactly this item and location. */
const shopifyHas = (p: Product, onHand: number, level: Record<string, unknown> = {}, tracked = true) =>
  mockShopify.mockImplementation(async (_query: string, { variables }: any) => ({ data: { inventoryItem: {
    id: variables.itemId, tracked, inventoryLevel: {
      isActive: true, location: { id: variables.locationId },
      quantities: [{ name: 'on_hand', quantity: variables.itemId === p.itemGid && variables.locationId === locationGid ? onHand : -999 }], ...level,
    } } } }));
const publish = () => dispatchNextRecountCorrection(shop.shopId, { createShopifyGraphQLClient: () => ({ request: (...args: unknown[]) => mockShopify(...args) as any }) });
const noShopifyWrite = () => expect(mockShopify.mock.calls.filter(([query]) => /\bmutation\b/.test(String(query)))).toEqual([]);

it('R14, R22: a match closes the correction for good, without writing to Shopify or changing stock', async () => {
  const c = await heldCorrection();
  expect(await sync(c)).toMatchObject({ status: 'held_no_baseline', hold_reason: 'FULFILLMENT_REVIEW', quantity_delta: -1 });
  expect(await alert(c.p)).toMatchObject({ is_active: true, entity_id: c.taskId, audience: 'owner' });
  const before = await movements(c.p);
  shopifyHas(c.p, 9);
  expect(await check(c)).toMatchObject({ status: 200, body: { status: 'matched', shopify_quantity: 9, expected_quantity: 9, adjustment: 0 } });
  expect(await sync(c)).toMatchObject({
    status: 'reconciled', reconciled_by: shop.ownerId, reconciled_shopify_quantity: 9, reconciled_expected_quantity: 9, reconciled_at: expect.any(Date),
  });
  expect(await alert(c.p)).toMatchObject({ is_active: false });
  expect(await movements(c.p)).toEqual(before);
  expect(mockShopify).toHaveBeenCalledTimes(1);
  // Never published afterwards, whoever tries.
  expect(await publish()).toEqual({ kind: 'IDLE' });
  for (const status of ['pending', 'held_no_baseline']) {
    await expect(T((trx) => trx(SYNCS).where({ recount_line_id: c.lineId }).update({ status }))).rejects.toThrow('RECOUNT_CORRECTION_SYNC_RECONCILED_IMMUTABLE');
  }
  expect(await check(c)).toMatchObject({ status: 409, body: { code: 'SHOPIFY_CHECK_NOT_NEEDED' } });
  noShopifyWrite();
});

it('R22: a difference says what to change and stays visible until a fresh check agrees', async () => {
  const c = await heldCorrection();
  shopifyHas(c.p, 11);
  expect(await check(c)).toMatchObject({ status: 200, body: { status: 'different', shopify_quantity: 11, expected_quantity: 9, adjustment: -2 } });
  expect(await sync(c)).toMatchObject({ status: 'held_no_baseline', reconciled_at: null });
  expect(await alert(c.p)).toMatchObject({ is_active: true });
  shopifyHas(c.p, 9);
  expect((await check(c)).body.status).toBe('matched');
  expect(await alert(c.p)).toMatchObject({ is_active: false });
  noShopifyWrite();
});

it('R23: no quantity is given while a review is open or an order placed before the count is unsettled', async () => {
  const c = await heldCorrection();
  const o = await underReview(c.p);
  expect((await check(c)).body).toEqual({ status: 'wait', reason: 'STOCK_REVIEW_OPEN' });
  await count(c.p, 9);
  expect(await review(o)).toMatchObject({ status: 'resolved' });

  const unsettled = await heldCorrection();
  shopifyHas(unsettled.p, 9);
  const earlier = await order(unsettled.p);
  await T((trx) => trx('orders').where({ lasyncro_order_id: earlier.orderId }).update({ order_created_at: ago(3600), created_at: ago(3600) }));
  expect((await check(unsettled)).body).toEqual({ status: 'wait', reason: 'ORDER_NOT_SETTLED' });
  expect(mockShopify).not.toHaveBeenCalled();
  // Cancelled before it was picked, that order no longer matters.
  await T(async (trx) => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').where({ lasyncro_order_id: earlier.orderId }).update({ status: 'cancelled' });
  });
  expect((await check(unsettled)).body.status).toBe('matched');
});

it('R23: another change for the product still on its way to Shopify is waited for', async () => {
  const c = await heldCorrection();
  await count(c.p, 9);
  const next = await count(c.p, 8);
  expect(await sync(next)).toMatchObject({ status: 'pending' });
  expect((await check(c)).body).toEqual({ status: 'wait', reason: 'SHOPIFY_UPDATE_PENDING' });
  expect(mockShopify).not.toHaveBeenCalled();
  // Unrelated to any review, so it is published as before; the held one is not.
  mockShopify.mockResolvedValue({ data: { inventoryAdjustQuantities: { userErrors: [], inventoryAdjustmentGroup: { id: 'gid://shopify/InventoryAdjustmentGroup/1' } } } });
  expect(await publish()).toMatchObject({ kind: 'SUCCEEDED', correctionMovementId: (await sync(next)).correction_movement_id });
  expect(await publish()).toEqual({ kind: 'IDLE' });
  shopifyHas(c.p, 8);
  expect((await check(c)).body).toMatchObject({ status: 'matched', expected_quantity: 8 });
});

it('R23: units picked but not yet fulfilled in Shopify are still part of its quantity', async () => {
  const c = await heldCorrection();
  await pickAndOpenPack(await order(c.p));
  shopifyHas(c.p, 9);
  expect((await check(c)).body).toMatchObject({ status: 'matched', shopify_quantity: 9, expected_quantity: 9 });
  const { on_hand_quantity } = await T((trx) => trx('inventory_truth').where({ lasyncro_variant_id: c.p.variantId, location_code: c.p.bin }).first('on_hand_quantity'));
  expect(Number(on_hand_quantity)).toBe(8);
});

it('gives no answer when stock changed meanwhile, Shopify failed, or the location is not the connected one', async () => {
  const c = await heldCorrection();
  const unchanged = async () => expect(await sync(c)).toMatchObject({ status: 'held_no_baseline', reconciled_at: null });
  mockShopify.mockImplementation(async (_query: string, { variables }: any) => {
    await stock(c.p, 1);
    return { data: { inventoryItem: { id: variables.itemId, tracked: true, inventoryLevel: { isActive: true, location: { id: variables.locationId }, quantities: [{ name: 'on_hand', quantity: 9 }] } } } };
  });
  expect(await check(c)).toMatchObject({ status: 409, body: { code: 'SHOPIFY_CHECK_STOCK_CHANGED' } });
  mockShopify.mockRejectedValue(new Error('token shpat_secret'));
  const failed = await check(c);
  expect(failed).toMatchObject({ status: 409, body: { code: 'SHOPIFY_CHECK_UNAVAILABLE' } });
  expect(JSON.stringify(failed)).not.toContain('shpat');
  mockShopify.mockResolvedValue({ errors: { message: 'throttled' } });
  expect((await check(c)).body.code).toBe('SHOPIFY_CHECK_UNAVAILABLE');
  for (const [level, tracked] of [[{}, false], [{ isActive: false }, true], [{ location: { id: 'gid://shopify/Location/1' } }, true]] as const) {
    shopifyHas(c.p, 10, level, tracked);
    expect((await check(c)).body.code).toBe('SHOPIFY_CHECK_NOT_STOCKED');
  }
  mockShopify.mockReset();
  const warehouse = { shop_id: shop.shopId, is_default: true };
  const mapped = await T((trx) => trx('warehouses').where(warehouse).first('external_location_id'));
  await T((trx) => trx('warehouses').where(warehouse).update({ external_location_id: '1' }));
  expect((await check(c)).body.code).toBe('SHOPIFY_CHECK_LOCATION_UNCONFIRMED');
  await T((trx) => trx('warehouses').where(warehouse).update({ external_location_id: mapped.external_location_id }));
  expect(mockShopify).not.toHaveBeenCalled();
  await unchanged();
});

it('only an owner or admin of this shop may compare', async () => {
  const c = await heldCorrection();
  shopifyHas(c.p, 9);
  expect((await check(c, members.A.token)).status).toBe(403);
  const other = await seed(1);
  expect((await check(c, other.fx.shop.ownerToken)).status).toBe(409);
  expect(mockShopify).not.toHaveBeenCalled();
  expect(await sync(c)).toMatchObject({ status: 'held_no_baseline' });
});

it('R14: a waiting correction that ends in a review is never sent, and is closed the same way', async () => {
  const p = await product();
  const o = await order(p);
  const at = ago(0);
  const c = await count(p, 9);
  expect(await sync(c)).toMatchObject({ status: 'pending' });
  expect((await check(c)).body).toMatchObject({ code: 'SHOPIFY_CHECK_NOT_NEEDED' });
  await fulfil(o, at);
  expect(await review(o)).toMatchObject({ status: 'open' });
  expect(await publish()).toMatchObject({ kind: 'INELIGIBLE' });
  await count(p, 9);
  expect(await review(o)).toMatchObject({ status: 'resolved' });
  expect(await alert(p)).toMatchObject({ is_active: true, entity_id: c.taskId });
  shopifyHas(p, 9);
  expect((await check(c)).body.status).toBe('matched');
  await T((trx) => trx(SYNCS).where({ recount_line_id: c.lineId }).first('status')).then((row: any) => expect(row.status).toBe('reconciled'));
  expect(await publish()).toEqual({ kind: 'IDLE' });
  noShopifyWrite();
});

it('R24: the merchant\'s own change in Shopify moves no LaSyncro stock', async () => {
  const c = await heldCorrection();
  const before = await movements(c.p);
  const o = await order(c.p);
  await drain(o, async () => {
    expect((await post(o, 'inventory_levels/update', {
      inventory_item_id: Number(c.p.itemGid.split('/').pop()), location_id: Number(locationGid.split('/').pop()), available: 7, updated_at: new Date().toISOString(),
    }, `d6c-${crypto.randomUUID()}`)).status).toBe(200);
  });
  expect(await movements(c.p)).toEqual(before);
});

describe('counting the bins of a review from Problem Center', () => {
  it('lists the bins and returns one count however often it is asked for', async () => {
    const p = await product();
    const o = await underReview(p);
    const { conflict_id: id } = await review(o);
    const listed = (await api('get', '/problem-center')).body.problem_tasks.find((t: any) => t.review_id === id);
    expect(listed).toMatchObject({ source: 'reconciliation', review_bins: [p.bin], review_count_task_id: null });
    expect((await api('post', `/reconciliation-reviews/${id}/count`, members.A.token).send({})).status).toBe(403);
    const first = await api('post', `/reconciliation-reviews/${id}/count`).send({});
    expect(first.status).toBe(200);
    expect((await api('post', `/reconciliation-reviews/${id}/count`).send({})).body).toEqual(first.body);
    const lines = await T((trx) => trx('inventory_recount_lines').where({ recount_task_id: first.body.recount_task_id }).select('location_code', 'lasyncro_variant_id'));
    expect(lines).toEqual([{ location_code: p.bin, lasyncro_variant_id: p.variantId }]);
  });

  it('starts one new count when the first was finished without closing the review', async () => {
    const p = await product();
    const o = await underReview(p);
    const { conflict_id: id } = await review(o);
    const ask = async () => (await api('post', `/reconciliation-reviews/${id}/count`).send({})).body;
    const first = await ask();
    await T((trx) => trx('inventory_recount_tasks').where({ recount_task_id: first.recount_task_id }).update({ status: 'cancelled' }));
    const second = await ask();
    expect(second).toEqual({ recount_task_id: expect.any(String), status: 'dispatched' });
    expect(second.recount_task_id).not.toBe(first.recount_task_id);
    expect(await ask()).toEqual(second);
    // R17: the review keeps its first count, whose investigations a later count may close.
    expect((await review(o)).recount_task_id).toBe(first.recount_task_id);
  });

  it('refuses a review that names no bin, one that does not exist, and another shop\'s', async () => {
    const p = await product();
    const o = await underReview(p);
    const { conflict_id: id } = await review(o);
    await T((trx) => trx('inventory_reconciliation_conflicts').where({ conflict_id: id }).update({ candidate_locations: '[]' }));
    expect((await api('post', `/reconciliation-reviews/${id}/count`).send({})).body).toEqual({ error: 'RECONCILIATION_COUNT_UNAVAILABLE', code: 'RECONCILIATION_COUNT_UNAVAILABLE' });
    expect((await api('post', `/reconciliation-reviews/${crypto.randomUUID()}/count`).send({})).status).toBe(404);
    const other = await seed(1);
    expect((await api('post', `/reconciliation-reviews/${id}/count`, other.fx.shop.ownerToken).send({})).status).toBe(404);
  });
});

// Last: it erases the shop the tests above used.
it('privacy erasure removes settled reviews, reconciled corrections and count evidence', async () => {
  const c = await heldCorrection();
  shopifyHas(c.p, 9);
  // The owner's review of the count offers the comparison only until it is closed.
  const offered = async () => (await api('get', `/recount-tasks/${c.taskId}/review-lines`)).body.lines
    .find((line: any) => line.recount_line_id === c.lineId).shopify_check;
  expect(await offered()).toBe(true);
  expect((await check(c)).body.status).toBe('matched');
  expect(await offered()).toBeUndefined();
  const p = await product();
  await underReview(p);
  const { recount_task_id: taskId } = await T((trx) => createRecountTask(trx, {
    shopId: shop.shopId, scope: 'location', locationCode: p.bin, createdBy: shop.ownerId,
  })) as any;
  await T((trx) => claimRecountTask(trx, shop.shopId, taskId, shop.ownerId, { operation_id: crypto.randomUUID(), claim_generation: null }));
  await T(async (trx) => {
    const line = await trx('inventory_recount_lines').where({ recount_task_id: taskId }).first('*');
    await trx('opening_supplement_identity_captures').insert({
      shop_id: shop.shopId, recount_line_id: line.recount_line_id, capture_id: crypto.randomUUID(), recount_task_id: taskId,
      supplements_task_id: null, lasyncro_variant_id: p.variantId, location_code: p.bin, opened_by: shop.ownerId,
    });
  });
  const tables = [SYNCS, 'opening_supplement_identity_captures', 'inventory_reconciliation_conflicts', 'inventory_recount_lines', 'alerts'];
  const left = () => T(async (trx) => {
    const rows: Record<string, number> = {};
    for (const table of tables) rows[table] = Number((await trx(table).where({ shop_id: shop.shopId }).count('* as c').first()).c);
    return rows;
  });
  expect(Object.values(await left()).every((n: any) => n > 0)).toBe(true);
  expect(await T((trx) => trx(SYNCS).where({ status: 'reconciled' }).first('status'))).toEqual({ status: 'reconciled' });

  const { shop_domain: domain } = await T((trx) => trx('shopify_app_installations').where({ shop_id: shop.shopId }).first('shop_domain'));
  await T((trx) => handleAppUninstalled(shop.shopId, trx));
  const payload = JSON.stringify({ shop_id: 1, shop_domain: domain });
  const res = await request(app).post('/api/v1/shopify/webhooks')
    .set('Content-Type', 'application/json').set('X-Shopify-Topic', 'shop/redact').set('X-Shopify-Shop-Domain', domain)
    .set('X-Shopify-Webhook-Id', crypto.randomUUID()).set('X-Shopify-Triggered-At', new Date().toISOString())
    .set('X-Shopify-Hmac-Sha256', crypto.createHmac('sha256', process.env.SHOPIFY_WEBHOOK_SECRET!).update(payload).digest('base64'))
    .send(payload);
  expect(res.status).toBe(200);
  expect(await T((trx) => trx('shopify_privacy_requests').where({ topic: 'shop/redact' }).first('error_code', 'db_redacted_at')))
    .toEqual({ error_code: 'EXTERNAL_ERASURE_OUTSTANDING', db_redacted_at: expect.any(Date) });
  expect(await left()).toEqual(Object.fromEntries(tables.map((table) => [table, 0])));
});

// RC04-B: AUTHORED ONLY. Run by exact path through the canonical disposable
// with-test-db harness after separate authorization. Never against development.
// All provider/credential boundaries are fake or fail closed; no live Shopify.
const mockCredential = jest.fn();
jest.mock('api-src/services/shopify/shopifyAdminCredentialConsumer.service', () => ({
  resolveShopifyAdminCredentialForConsumer: (...args: unknown[]) => mockCredential(...args),
}));
jest.mock('api-src/services/shopify/shopifyClient.service', () => ({
  createShopifyGraphQLClient: () => { throw new Error('REAL_PROVIDER_FORBIDDEN_RC04B'); },
}));
jest.mock('api-src/services/shopify/shopifyAdminCredentialRefreshProvider.service', () => ({
  refreshShopifyAdminCredential: () => { throw new Error('REAL_CREDENTIAL_PROVIDER_FORBIDDEN_RC04B'); },
}));
import crypto from 'crypto';
import type { Knex } from 'knex';
import request from 'supertest';
import db, { systemQuery, withTenant, runWithTenantContext } from '@lasyncro/backend-core/db.js';
import { createApp } from 'api-src/bootstrap/express';
import { processDomainEvent } from 'api-src/events/processDomainEvent';
import { syncProducts } from 'api-src/services/shopify/shopifyProducts.core';
import { createRecountTask, claimRecountTask, recordCount, closeCount, reviewLine, commitRecount, getReviewLines } from 'api-src/services/wms/inventoryRecount.service';
import { rebuildInventoryProjectionForVariants } from 'api-src/services/inventory/rebuildInventoryProjection';
import { dispatchNextRecountCorrection, readCorrectionPublicationBaseline, recountRequestSha256, RECOUNT_CORRECTION_SYNCS as TABLE } from 'api-src/services/wms/shopifyRecountCorrectionSync.service';
import { createFulfillmentReconciliationConflict } from 'api-src/services/wms/fulfillmentReconciliationConflict.service';
import { FulfillmentPhysicalLocationConflict } from 'api-src/services/wms/fulfillmentPhysicalRemoval.service';
import { seedOrder } from './pick-assign-sf-01.fixture';
import { issueTestToken } from '../../unit/helpers/auth';
import { makeRecoverySyncEligible, provisionLinkedShopifyIntegration } from './receive-recovery-sync-eligibility.fixture';
const app = createApp();
const EXTERNAL_BARCODE = '5012345678901';
// Existing canonical I4 fixture builds a real empty converged cutover.
// Its established finite integration budget is inherited; this suite is not executed here.
jest.setTimeout(300000);
beforeAll(() => {
  expect(String(process.env.PGDATABASE)).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
  process.env.SHOPIFY_API_SECRET = process.env.SHOPIFY_API_SECRET || 'test_shopify_secret';
  process.env.SHOPIFY_API_KEY = process.env.SHOPIFY_API_KEY || 'test_shopify_key';
  process.env.API_URL = process.env.API_URL || 'https://api.test';
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret';
});
beforeEach(() => {
  mockCredential.mockReset();
  // Canonical offline fixture credentials retain their real shop/domain binding.
  // Rotation transport remains fail-closed; injected clients handle all inventory I/O.
  mockCredential.mockImplementation((...args: unknown[]) =>
    jest.requireActual('api-src/services/shopify/shopifyAdminCredentialConsumer.service')
      .resolveShopifyAdminCredentialForConsumer(...args));
});
afterAll(async () => { await db.destroy(); });

async function pumpEvents(shopId: number, afterId = 0): Promise<number> {
  const rows = await withTenant(shopId, (trx) =>
    trx('domain_events').where({ shop_id: shopId }).andWhere('id', '>', afterId)
      .orderBy('id', 'asc').select('id'));
  for (const row of rows) {
    await runWithTenantContext(shopId, () => processDomainEvent(row.id));
  }
  return rows.length > 0 ? Number(rows[rows.length - 1].id) : afterId;
}

async function hmacInstall(shopDomain: string): Promise<{ shopId: number; userId: number }> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const params = { shop: shopDomain, timestamp };
  const message = Object.keys(params).sort()
    .map((k) => `${k}=${params[k as keyof typeof params]}`).join('&');
  const hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!).update(message).digest('hex');
  const install = await request(app)
    .get('/api/v1/integrations/shopify/install').query({ ...params, hmac }).redirects(0);
  expect(install.status).toBe(302);
  const lookup = await systemQuery(
    db.raw('SELECT public.resolve_auth_user_by_email(?) AS value',
      [`shopify-install+${shopDomain}@lasyncro.internal`]));
  const ghost = lookup.rows?.[0]?.value;
  expect(ghost).toBeTruthy();
  return { shopId: ghost.shop_id as number, userId: ghost.id as number };
}

interface Shop { shopId: number; userId: number; token: string; problemBin: string; storageBin: string }

/** SAFETY-015: every fixture shop is Shopify-linked and recovery-eligible. */
async function provisionFt2Shop(label: string, withBaseline = true): Promise<Shop> {
  const shopDomain = `rc04b-${label}-${crypto.randomBytes(3).toString('hex')}-${Date.now()}.myshopify.com`;
  const { shopId, userId } = await hmacInstall(shopDomain);
  // SAFETY-015/C6: real zero-order Shopify link (no seed_fresh_install ROOT
  // stock); physical stock arrives only through real Receive flows.
  await provisionLinkedShopifyIntegration(shopId, shopDomain);
  let c = 0;
  c = await pumpEvents(shopId, c);
  c = await pumpEvents(shopId, c);
  c = await pumpEvents(shopId, c);
  const token = issueTestToken({ userId, shopId, tier: 'scale' });
  const confirmFt2 = await request(app).post('/api/v1/lifecycle/ft2/confirm')
    .set('Authorization', `Bearer ${token}`).send({});
  expect(confirmFt2.status).toBe(200);
  await pumpEvents(shopId);

  const bin = async (zone: string) => {
    const code = `RC04B-${zone.toUpperCase()}-${shopId}-${crypto.randomBytes(3).toString('hex')}`;
    await withTenant(shopId, async (trx) => {
      const warehouse = await trx('warehouses').where({ shop_id: shopId, is_default: true })
        .first('warehouse_id', 'root_location_code');
      await trx('warehouse_locations').insert({
        shop_id: shopId, warehouse_id: warehouse.warehouse_id, location_code: code,
        parent_location_code: warehouse.root_location_code, active: true, type: 'bin', zone_type: zone,
      });
    });
    return code;
  };
  const problemBin = await bin('problem');
  const storageBin = await bin('storage');
  if (withBaseline) await makeRecoverySyncEligible(shopId, userId);
  return { shopId, userId, token, problemBin, storageBin };
}

/** The shop's one converged opening-cutover generation (its I4 baseline). */
async function convergedGenerationId(shopId: number): Promise<string> {
  const rows = await withTenant(shopId, (trx) =>
    trx('opening_inventory_cutover_executions').where({ shop_id: shopId, status: 'converged' }).pluck('generation_id'));
  expect(rows).toHaveLength(1);
  return String(rows[0]);
}

async function seedMappedVariant(shopId: number): Promise<string> {
  const nonce = crypto.randomBytes(4).toString('hex');
  const externalVariantId = `gid://shopify/ProductVariant/S45I4${nonce}`;
  await withTenant(shopId, (trx) =>
    syncProducts(trx, shopId, [{
      node: {
        id: `gid://shopify/Product/S45I4${nonce}`,
        title: `S4-5 I4 recovery fixture ${nonce}`,
        status: 'ACTIVE',
        productType: 'Widgets',
        featuredImage: null,
        variants: { edges: [{ node: {
          id: externalVariantId,
          title: 'Default Title',
          sku: `S4-5-I4-${nonce}`,
          barcode: EXTERNAL_BARCODE,
          image: null,
          inventoryItem: { id: `gid://shopify/InventoryItem/S45I4${nonce}`, unitCost: { amount: '4.00' } },
        } }] },
      },
    }]));
  const mapping = await withTenant(shopId, (trx) =>
    trx('external_product_identity_map')
      .where({ shop_id: shopId, platform: 'shopify', external_variant_id: externalVariantId })
      .first('lasyncro_variant_id'));
  expect(mapping?.lasyncro_variant_id).toBeTruthy();
  return mapping!.lasyncro_variant_id as string;
}


/** A real RC04-A count -> review -> commit creates this dispatchable intent. */
async function correction(
  quantity = 8, held: boolean | 'boundary_after_commit' | 'review' = false,
  beforeCommit: (shop: Shop, variantId: string) => Promise<unknown> = async () => {},
) {
  // 'boundary_after_commit' reproduces the real GH-1372 F6 sequence: a REAL
  // converged cutover exists, but the correction is committed while the
  // before/after marker is absent, so it is classified held_no_baseline; the
  // marker is then restored, exactly as convergence sets it.
  const sequenced = held === 'boundary_after_commit';
  const shop = await provisionFt2Shop(crypto.randomBytes(3).toString('hex'), held !== true);
  const { shopId, userId, storageBin } = shop;
  const variantId = await seedMappedVariant(shopId);
  await withTenant(shopId, async trx => {
    await trx('inventory_movements').insert({ lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(),
      shop_id: shopId, lasyncro_variant_id: variantId, location_code: storageBin, movement_type: 'manual_adjustment', quantity_delta: 10,
      reference_type: 'test_fixture', reference_id: crypto.randomUUID(), platform: 'wms', triggered_by: 'test_fixture', occurred_at: new Date() });
    await rebuildInventoryProjectionForVariants(shopId, [variantId], trx, new Date());
  });
  const count = async (n: number) => {
    const task = await withTenant(shopId, trx => createRecountTask(trx, { shopId, scope: 'location', locationCode: storageBin, createdBy: userId }));
    const claim=await withTenant(shopId, trx => claimRecountTask(trx, shopId, task.recount_task_id, userId,{operation_id:crypto.randomUUID(),claim_generation:null}));
    const line = await withTenant(shopId, trx => trx('inventory_recount_lines').where({ shop_id: shopId, recount_task_id: task.recount_task_id }).first('recount_line_id'));
    await withTenant(shopId, trx => recordCount(trx, { shopId, recountTaskId: task.recount_task_id, recountLineId: line.recount_line_id, countedQuantity: n, countMethod: 'bin_quantity', countedBy: userId, recovery:{operation_id:crypto.randomUUID(),claim_generation:claim.claim_generation} }));
    await withTenant(shopId, trx => closeCount(trx, shopId, task.recount_task_id, userId,{operation_id:crypto.randomUUID(),claim_generation:claim.claim_generation}));
    return { taskId: task.recount_task_id, lineId: String(line.recount_line_id) };
  };
  // Separate clean aggregate authority, then the actual discrepancy.
  await count(10);
  const { taskId, lineId } = await count(quantity);
  await withTenant(shopId, trx => reviewLine(trx, { shopId, recountTaskId: taskId, recountLineId: lineId, decision: 'accept', varianceReason: 'count_error', reviewedBy: userId }));
  let syncedAt: unknown = null;
  if (sequenced) {
    const settings = await withTenant(shopId, trx => trx('shop_wms_settings')
      .where({ shop_id: shopId }).first('opening_inventory_shopify_synced_at'));
    syncedAt = settings?.opening_inventory_shopify_synced_at ?? null;
    expect(syncedAt).toBeTruthy();
    await withTenant(shopId, trx => trx('shop_wms_settings')
      .where({ shop_id: shopId }).update({ opening_inventory_shopify_synced_at: null }));
  }
  await beforeCommit(shop, variantId);
  await withTenant(shopId, trx => commitRecount(trx, shopId, taskId, userId));
  if (sequenced) {
    await withTenant(shopId, trx => trx('shop_wms_settings')
      .where({ shop_id: shopId }).update({ opening_inventory_shopify_synced_at: syncedAt as Date }));
  }
  const row = await withTenant(shopId, trx => trx(TABLE).where({ shop_id: shopId, recount_line_id: lineId }).first());
  expect(row.status).toBe(held ? 'held_no_baseline' : 'pending');
  return { shop, variantId, taskId, lineId, row };
}
type Fx = Awaited<ReturnType<typeof correction>>;
const saved = (fx: Fx) => withTenant(fx.shop.shopId, trx => trx(TABLE).where({ shop_id: fx.shop.shopId, correction_movement_id: fx.row.correction_movement_id }).first());
const patch = (fx: Fx, values: Record<string, any>) => withTenant(fx.shop.shopId, trx => trx(TABLE).where({ shop_id: fx.shop.shopId, correction_movement_id: fx.row.correction_movement_id }).update(values));
const success = { data: { inventoryAdjustQuantities: { userErrors: [], inventoryAdjustmentGroup: { id: 'gid://shopify/InventoryAdjustmentGroup/RC04B' } } } };
function dispatch(fx: Fx, provider: jest.Mock) {
  return dispatchNextRecountCorrection(fx.shop.shopId, { createShopifyGraphQLClient: () => ({ request: provider }) });
}
function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
async function readyAgain(fx: Fx) {
  await withTenant(fx.shop.shopId, trx => trx(TABLE).where({ shop_id: fx.shop.shopId, recount_line_id: fx.lineId }).update({ last_attempt_at: trx.raw("now() - interval '6 minutes'") }));
}
/** Supported first-dispatch transition seeds a crash; never rewrites frozen facts. */
async function crashed(fx: Fx, hours: number, existing?: Knex.Transaction, headroomMicros = 0) {
  async function use<T>(fn:(trx:Knex.Transaction)=>PromiseLike<T>):Promise<T>{return existing?await fn(existing):await withTenant(fx.shop.shopId,async trx=>await fn(trx));}
  const mapping = await use(trx => trx('external_product_identity_map').where({ shop_id: fx.shop.shopId, lasyncro_variant_id: fx.variantId, platform: 'shopify' }).first('external_inventory_item_id'));
  const warehouse = await use(trx => trx('warehouses').where({ shop_id: fx.shop.shopId, is_default: true }).first('external_location_id'));
  const variables = { idempotencyKey: fx.row.idempotency_key, input: { reason: 'correction' as const, name: 'available' as const,
    referenceDocumentUri: fx.row.reference_document_uri, changes: [{ inventoryItemId: `gid://shopify/InventoryItem/${mapping.external_inventory_item_id}`,
      locationId: `gid://shopify/Location/${warehouse.external_location_id}`, delta: Number(fx.row.quantity_delta), changeFromQuantity: null }] } };
  await use(trx => trx(TABLE).where({ shop_id: fx.shop.shopId, recount_line_id: fx.lineId }).update({
    status: 'dispatching', request_inventory_item_gid: variables.input.changes[0].inventoryItemId, request_location_gid: variables.input.changes[0].locationId,
    request_payload_sha256: recountRequestSha256(variables), request_frozen_at: trx.raw("now() - interval '24 hours'"),
    first_dispatched_at: existing ? trx.raw("now() - make_interval(secs => ?) + (? * interval '1 microsecond')",[hours * 3600,headroomMicros]) : trx.raw('now() - make_interval(secs => ?)', [hours * 3600]), last_attempt_at: trx.raw("now() - interval '6 minutes'"),
    attempt_count: 1, lease_token: crypto.randomUUID(), lease_expires_at: trx.raw("now() - interval '1 minute'"),
  }));
  return variables;
}

/** An unpicked order for one unit, placed an hour ago: Shopify lowered its own available quantity then. */
async function placedOrder(shopId: number, variantId: string) {
  const variant = await withTenant(shopId, trx => trx('variants').where({ lasyncro_variant_id: variantId }).first('lasyncro_variant_id', 'lasyncro_product_id'));
  const orderId = await seedOrder(shopId, variant, 1);
  return withTenant(shopId, async trx => {
    await trx('orders').where({ lasyncro_order_id: orderId }).update({ order_created_at: trx.raw("now() - interval '1 hour'") });
    const line = await trx('order_line_items').where({ lasyncro_order_id: orderId }).first('*');
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_revenue_units').insert({ lasyncro_revenue_unit_id: crypto.randomUUID(), lasyncro_order_id: orderId,
      lasyncro_product_id: line.lasyncro_product_id, lasyncro_variant_id: variantId, sku: null, title: 'D6', quantity: 1,
      fulfilled_quantity: 0, unit_price: '10.00', line_total: '10.00', estimated_unit_cost: '1.00' });
    return { orderId, lineId: String(line.lasyncro_line_item_id) };
  });
}
const orderStatus = (shopId: number, orderId: string, status: string) => withTenant(shopId, async trx => {
  await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
  await trx('order_fulfillment_status').where({ lasyncro_order_id: orderId }).update({ status });
});
/** The order's fulfilment could not be deducted safely. */
async function underReview(shopId: number, variantId: string, order: { orderId: string; lineId: string }) {
  await withTenant(shopId, async trx => {
    const [event] = await trx('domain_events').insert({ shop_id: shopId, event_type: 'test/fulfillment_review', event_version: 1,
      event_time: new Date(), external_event_id: `d6-${crypto.randomUUID()}`, event_payload: { id: 1 } }).returning('id');
    await createFulfillmentReconciliationConflict(trx, { shopId, sourceDomainEventId: Number(event.id), lasyncroOrderId: order.orderId,
      occurredAt: new Date(), conflict: new FulfillmentPhysicalLocationConflict({ code: 'STOCK_COUNTED_SINCE',
        lasyncroLineItemId: order.lineId, lasyncroVariantId: variantId, quantity: 1, candidateLocations: [] }) });
  });
}

describe('D6 a count never repeats a reduction Shopify already made', () => {
  it('waits while an order placed before the count is not settled, then publishes once', async () => {
    const fx = await correction(8); const { shopId } = fx.shop; const provider: jest.Mock = jest.fn().mockResolvedValue(success);
    const order = await placedOrder(shopId, fx.variantId);
    await dispatch(fx, provider);
    expect(await saved(fx)).toMatchObject({ status: 'pending', attempt_count: 0, last_error: 'ORDER_NOT_SETTLED' });
    expect(provider).not.toHaveBeenCalled();
    await orderStatus(shopId, order.orderId, 'cancelled'); await readyAgain(fx);
    expect((await dispatch(fx, provider)).kind).toBe('SUCCEEDED');
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('is not published once that order ends in a review, even after the review is settled', async () => {
    const fx = await correction(8); const { shopId } = fx.shop; const provider: jest.Mock = jest.fn().mockResolvedValue(success);
    const order = await placedOrder(shopId, fx.variantId);
    await underReview(shopId, fx.variantId, order); await orderStatus(shopId, order.orderId, 'cancelled');
    await dispatch(fx, provider);
    expect(await saved(fx)).toMatchObject({ status: 'pending', last_error: 'FULFILLMENT_REVIEW' });
    await withTenant(shopId, trx => trx('inventory_reconciliation_conflicts').where({ lasyncro_order_id: order.orderId })
      .update({ status: 'resolved', resolution_action: 'physical_recount_verified', resolved_at: new Date() }));
    await readyAgain(fx); await dispatch(fx, provider);
    expect(provider).not.toHaveBeenCalled();
  });

  it('is held at commit while the product has an open review', async () => {
    const fx = await correction(8, 'review', async (shop, variantId) =>
      underReview(shop.shopId, variantId, await placedOrder(shop.shopId, variantId)));
    expect(fx.row).toMatchObject({ status: 'held_no_baseline', hold_reason: 'FULFILLMENT_REVIEW' });
    const provider: jest.Mock = jest.fn().mockResolvedValue(success);
    expect((await dispatch(fx, provider)).kind).toBe('IDLE'); expect(provider).not.toHaveBeenCalled();
  });

  it('waits for an order event received but not projected yet', async () => {
    const fx = await correction(8); const { shopId } = fx.shop; const provider: jest.Mock = jest.fn().mockResolvedValue(success);
    await withTenant(shopId, trx => trx('domain_events').insert({ shop_id: shopId, event_type: 'orders/create', event_version: 1,
      event_time: new Date(), external_event_id: `d6-${crypto.randomUUID()}`, event_payload: { id: 1 } }));
    await dispatch(fx, provider);
    expect(await saved(fx)).toMatchObject({ status: 'pending', last_error: 'ORDER_NOT_SETTLED' });
    expect(provider).not.toHaveBeenCalled();
  });

  it('control: units found by a count are published although an order is open', async () => {
    const fx = await correction(12); await placedOrder(fx.shop.shopId, fx.variantId);
    const provider: jest.Mock = jest.fn().mockResolvedValue(success);
    expect((await dispatch(fx, provider)).kind).toBe('SUCCEEDED');
    expect(provider.mock.calls[0][1].variables.input.changes[0].delta).toBe(2);
  });
});

describe('RC04-B PostgreSQL and fake-provider fault injection — AUTHORED NOT EXECUTED', () => {
  it.each([0, 8, 12])('committed quantity %i publishes its signed correction, once, and review reads authoritative status', async quantity => {
    const fx = await correction(quantity);
    const provider: jest.Mock = jest.fn(async () => {
      // Separate connection observes the committed dispatching state BEFORE I/O.
      expect((await saved(fx)).status).toBe('dispatching');
      return success;
    });
    expect((await dispatch(fx, provider)).kind).toBe('SUCCEEDED');
    expect((await dispatch(fx, provider)).kind).toBe('IDLE');
    expect(provider).toHaveBeenCalledTimes(1);
    expect(provider.mock.calls[0][1].variables.input.changes[0].delta).toBe(quantity - 10);
    const review = await withTenant(fx.shop.shopId, trx => getReviewLines(trx, fx.shop.shopId, fx.taskId));
    expect(review.lines.find((line: any) => line.recount_line_id === fx.lineId)).toMatchObject({ publication: { status: 'succeeded' } });
    expect(await withTenant(fx.shop.shopId, trx => trx('inventory_movements').where({ shop_id: fx.shop.shopId, reference_id: fx.lineId }))).toHaveLength(1);
  });

  it('trigger refuses frozen request, original key and first-dispatch timestamp rewrites', async () => {
    const fx = await correction(); const provider: jest.Mock = jest.fn().mockRejectedValue(new Error('lost'));
    await dispatch(fx, provider); const before = await saved(fx);
    await expect(patch(fx, { request_inventory_item_gid: 'gid://shopify/InventoryItem/other' })).rejects.toThrow(/REQUEST_FROZEN/);
    await expect(patch(fx, { idempotency_key: 'replacement-key' })).rejects.toThrow(/IDENTITY_IMMUTABLE/);
    await expect(patch(fx, { first_dispatched_at: new Date() })).rejects.toThrow(/FIRST_DISPATCH_IMMUTABLE/);
    expect((await saved(fx)).request_payload_sha256).toBe(before.request_payload_sha256);
  });

  it('timeout after provider application retries the identical frozen request and key, without a second simulated adjustment', async () => {
    const fx = await correction(); const applied = new Map<string, unknown>();
    const provider: jest.Mock = jest.fn(async (_document: string, options?: { variables?: any }) => {
      const v = options!.variables; if (!applied.has(v.idempotencyKey)) applied.set(v.idempotencyKey, v);
      if (provider.mock.calls.length === 1) throw new Error('response lost after applied');
      return success;
    });
    expect((await dispatch(fx, provider)).kind).toBe('AMBIGUOUS'); await readyAgain(fx);
    await withTenant(fx.shop.shopId, trx => trx('external_product_identity_map').where({ shop_id: fx.shop.shopId, lasyncro_variant_id: fx.variantId }).update({ external_inventory_item_id: 'changed' }));
    expect((await dispatch(fx, provider)).kind).toBe('SUCCEEDED');
    expect(provider.mock.calls[0]).toEqual(provider.mock.calls[1]); expect(applied.size).toBe(1);
  });

  it.each([{}, { data: { inventoryAdjustQuantities: { userErrors: [], inventoryAdjustmentGroup: null } } }])('unknown provider result stays ambiguous', async response => {
    const fx = await correction(); expect((await dispatch(fx, jest.fn().mockResolvedValue(response))).kind).toBe('AMBIGUOUS');
    expect((await saved(fx)).status).toBe('ambiguous');
  });

  it('confirmed provider rejection is terminal', async () => {
    const fx = await correction(); const provider: jest.Mock = jest.fn().mockResolvedValue({ data: { inventoryAdjustQuantities: { userErrors: [{ code: 'INVALID', message: 'no' }], inventoryAdjustmentGroup: null } } });
    expect((await dispatch(fx, provider)).kind).toBe('REJECTED'); expect((await dispatch(fx, provider)).kind).toBe('IDLE'); expect(provider).toHaveBeenCalledTimes(1);
  });

  it.each([2, 23, 24])('crashed dispatch at %i hours recovers or is held without a provider call', async hours => {
    const fx = await correction(); const frozen = await crashed(fx, hours); const provider: jest.Mock = jest.fn().mockResolvedValue(success);
    expect((await dispatch(fx, provider)).kind).toBe(hours < 23 ? 'SUCCEEDED' : 'IDLE');
    expect((await saved(fx)).status).toBe(hours < 23 ? 'succeeded' : 'held_expired');
    if (hours < 23) expect(provider.mock.calls[0][1].variables).toEqual(frozen);
    else expect(provider).not.toHaveBeenCalled();
  });

  it('0239 independently refuses a retry transition at or beyond 23 hours', async () => {
    const fx = await correction(); await crashed(fx, 24);
    await patch(fx, { status: 'ambiguous', lease_token: null, lease_expires_at: null });
    await expect(withTenant(fx.shop.shopId, trx => trx(TABLE).where({ shop_id: fx.shop.shopId, recount_line_id: fx.lineId }).update({
      status: 'dispatching', lease_token: crypto.randomUUID(), lease_expires_at: trx.raw("now() + interval '2 minutes'"),
    }))).rejects.toThrow(/RETRY_WINDOW_EXPIRED/);
    expect((await saved(fx)).status).toBe('ambiguous');
  });

  it('concurrent dispatchers preserve real provider overlap and send one live attempt', async () => {
    const fx = await correction(); const entered = gate<void>(); const release = gate<void>();
    const provider: jest.Mock = jest.fn(async () => { entered.resolve(); await release.promise; return success; });
    const first = dispatch(fx, provider);
    try { await entered.promise; expect((await dispatch(fx, provider)).kind).toBe('IDLE'); expect(provider).toHaveBeenCalledTimes(1); }
    finally { release.resolve(); await first; }
    expect((await saved(fx)).status).toBe('succeeded');
  });

  it('a row held by another transaction is skipped rather than dispatched', async () => {
    const fx = await correction(); const locked = gate<void>(); const release = gate<void>(); const provider: jest.Mock = jest.fn().mockResolvedValue(success);
    const owner = withTenant(fx.shop.shopId, async trx => {
      await trx(TABLE).where({ shop_id: fx.shop.shopId, recount_line_id: fx.lineId }).forUpdate().first(); locked.resolve(); await release.promise;
    });
    try { await locked.promise; expect((await dispatch(fx, provider)).kind).toBe('IDLE'); expect(provider).not.toHaveBeenCalled(); }
    finally { release.resolve(); await owner; }
  });

  it('a late provider result cannot overwrite the recovered lease owner', async () => {
    const fx = await correction(); const entered = gate<void>(); const release = gate<void>();
    const slow: jest.Mock = jest.fn(async () => { entered.resolve(); await release.promise; return success; }); const fast = jest.fn().mockResolvedValue(success);
    const first = dispatch(fx, slow);
    try {
      await entered.promise;
      await withTenant(fx.shop.shopId, trx => trx(TABLE).where({ shop_id: fx.shop.shopId, recount_line_id: fx.lineId }).update({ lease_expires_at: trx.raw("now() - interval '1 second'"), last_attempt_at: trx.raw("now() - interval '6 minutes'") }));
      expect((await dispatch(fx, fast)).kind).toBe('SUCCEEDED');
    } finally { release.resolve(); }
    expect((await first).kind).toBe('FENCED'); expect((await saved(fx)).status).toBe('succeeded');
    expect(fast.mock.calls[0][1]).toEqual(slow.mock.calls[0][1]);
  });

  it.each(['mapping', 'credential'])('%s blocker never calls the inventory provider and retains durable work', async blocker => {
    const fx = await correction(); const provider: jest.Mock = jest.fn().mockResolvedValue(success);
    if (blocker === 'mapping') await withTenant(fx.shop.shopId, trx => trx('external_product_identity_map').where({ shop_id: fx.shop.shopId, lasyncro_variant_id: fx.variantId }).update({ external_inventory_item_id: null }));
    else mockCredential.mockResolvedValue({ kind: 'REAUTH_REQUIRED' });
    expect((await dispatch(fx, provider)).kind).toBe(blocker === 'mapping' ? 'BLOCKED_MAPPING' : 'BLOCKED_CREDENTIAL');
    expect(provider).not.toHaveBeenCalled(); expect((await saved(fx)).lease_token).toBeNull();
  });

  it('held_no_baseline cannot be released by sf_app and is never dispatched', async () => {
    const fx = await correction(8, true); const provider: jest.Mock = jest.fn().mockResolvedValue(success);
    expect(fx.row.status).toBe('held_no_baseline');
    await expect(patch(fx, { status: 'pending', baseline_generation_id: crypto.randomUUID() })).rejects.toThrow(/TRANSITION_INVALID/);
    expect((await dispatch(fx, provider)).kind).toBe('IDLE'); expect(provider).not.toHaveBeenCalled();
    expect((await saved(fx)).status).toBe('held_no_baseline');
  });

  /**
   * GH-1372 F6 / D5 — the FULL before/after boundary sequence, not just the
   * held state. `opening_inventory_shopify_synced_at` is the boundary: a
   * correction committed BEFORE it is held with NO_CONVERGED_CUTOVER, and the
   * opening cutover itself publishes the bin's settled total. Once convergence
   * later arrives, the held row must NOT be released and re-published, or the
   * same physical stock reaches Shopify twice. Source inspection alone was
   * ruled insufficient for this contract; this is the runtime probe.
   */
  it('GH1372-F6-01 a pre-sync held correction is not released or published once the cutover converges', async () => {
    const fx = await correction(8, 'boundary_after_commit');
    const provider: jest.Mock = jest.fn().mockResolvedValue(success);
    expect(fx.row.status).toBe('held_no_baseline');
    expect(fx.row.hold_reason).toBe('NO_CONVERGED_CUTOVER');
    const frozen = await saved(fx);

    // The before/after boundary is now in place: marker + exactly one real
    // converged generation. That is precisely the condition a release needs.
    expect(await convergedGenerationId(fx.shop.shopId)).toBeTruthy();
    expect(await withTenant(fx.shop.shopId, (trx) =>
      readCorrectionPublicationBaseline(trx, fx.shop.shopId))).toMatchObject({ kind: 'valid' });

    // Dispatch after convergence: still idle, still held, row unchanged.
    await readyAgain(fx);
    expect((await dispatch(fx, provider)).kind).toBe('IDLE');
    expect(provider).not.toHaveBeenCalled();
    const after = await saved(fx);
    // Only the readiness probe's own bookkeeping may differ; every published
    // fact — status, hold reason, baseline, request and attempt counters — is
    // byte-identical to the pre-convergence row.
    const published = (row: Record<string, any>) => {
      const { last_attempt_at: _a, updated_at: _u, ...rest } = row;
      return rest;
    };
    expect(published(after)).toEqual(published(frozen));
    expect(after.status).toBe('held_no_baseline');
    expect(after.hold_reason).toBe('NO_CONVERGED_CUTOVER');
    expect(Number(after.attempt_count)).toBe(0);
    expect(after.baseline_generation_id).toBeNull();

    // sf_app cannot release it by hand either, with the baseline now valid.
    await expect(patch(fx, { status: 'pending' })).rejects.toThrow(/TRANSITION_INVALID/);

    // No second publication exists for this correction, by any route.
    expect(await withTenant(fx.shop.shopId, (trx) => trx(TABLE)
      .where({ shop_id: fx.shop.shopId, recount_line_id: fx.lineId })
      .whereIn('status', ['pending', 'dispatching', 'applied', 'succeeded']))).toHaveLength(0);
  });

  /** A correction committed AFTER the boundary is the publishable case: exactly one. */
  it('GH1372-F6-02 a post-sync correction publishes exactly once and is then terminal', async () => {
    const fx = await correction(8);
    const provider: jest.Mock = jest.fn().mockResolvedValue(success);
    expect(fx.row.status).toBe('pending');
    expect((await dispatch(fx, provider)).kind).toBe('SUCCEEDED');
    expect(provider).toHaveBeenCalledTimes(1);
    await readyAgain(fx);
    expect((await dispatch(fx, provider)).kind).toBe('IDLE');
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('a pending record whose recount is not committed is not publishable', async () => {
    const fx = await correction(); const provider: jest.Mock = jest.fn().mockResolvedValue(success);
    // Adverse persisted fixture: row exists but the task is not terminal.
    await withTenant(fx.shop.shopId, trx => trx('inventory_recount_tasks').where({ shop_id: fx.shop.shopId, recount_task_id: fx.taskId }).update({ status: 'manual_review', committed_at: null }));
    expect((await dispatch(fx, provider)).kind).toBe('IDLE'); expect(provider).not.toHaveBeenCalled();
    expect((await saved(fx)).attempt_count).toBe(0);
  });

  it('tenant context cannot read or claim another tenant correction', async () => {
    const fx = await correction(); const other = await provisionFt2Shop('other'); const provider: jest.Mock = jest.fn().mockResolvedValue(success);
    expect(await withTenant(other.shopId, trx => trx(TABLE).where({ correction_movement_id: fx.row.correction_movement_id }))).toHaveLength(0);
    expect((await dispatchNextRecountCorrection(other.shopId, { createShopifyGraphQLClient: () => ({ request: provider }) })).kind).toBe('IDLE');
    expect(provider).not.toHaveBeenCalled(); expect((await saved(fx)).status).toBe('pending');
  });

  it.each([1,0,-1])('C6 exact retry cutoff headroom %i microseconds is enforced by PostgreSQL',async headroom=>{
    const fx=await correction();
    await withTenant(fx.shop.shopId,async trx=>{
      await crashed(fx,23,trx,headroom);
      await trx(TABLE).where({shop_id:fx.shop.shopId,recount_line_id:fx.lineId}).update({status:'ambiguous',lease_token:null,lease_expires_at:null});
      const clock=await trx(TABLE).where({shop_id:fx.shop.shopId,recount_line_id:fx.lineId}).select(trx.raw("(extract(epoch FROM (first_dispatched_at + interval '23 hours' - now())) * 1000000)::int AS headroom"),trx.raw("first_dispatched_at + interval '23 hours' <= now() AS expired")).first();
      expect(clock).toEqual({headroom,expired:headroom<=0});
      const before=await trx(TABLE).where({shop_id:fx.shop.shopId,recount_line_id:fx.lineId}).first();
      // Savepoint preserves the outer transaction clock at exact equality and rolls back rejected transitions.
      const attempt=trx.transaction(async savepoint=>savepoint(TABLE).where({shop_id:fx.shop.shopId,recount_line_id:fx.lineId}).update({status:'dispatching',lease_token:crypto.randomUUID(),lease_expires_at:savepoint.raw("now() + interval '2 minutes'")}));
      if(headroom>0){expect(await attempt).toBe(1);expect((await trx(TABLE).where({shop_id:fx.shop.shopId,recount_line_id:fx.lineId}).first()).status).toBe('dispatching');}
      else{await expect(attempt).rejects.toThrow('RECOUNT_CORRECTION_SYNC_RETRY_WINDOW_EXPIRED');expect(await trx(TABLE).where({shop_id:fx.shop.shopId,recount_line_id:fx.lineId}).first()).toEqual(before);}
      console.log('C6_EXACT_CUTOFF',JSON.stringify({headroom,expired:clock.expired,clock:'same PostgreSQL transaction now()',role:(await trx.raw('SELECT session_user,current_user,pg_backend_pid() AS pid')).rows[0]}));
    });
  });
});

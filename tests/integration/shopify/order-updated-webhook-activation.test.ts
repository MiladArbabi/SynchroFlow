/**
 * SF-SMB-MERCHANT-STRESS-001 — orders/updated activation (R1–R4), real
 * PostgreSQL (disposable synchroflow_test_* only).
 *
 * Signed deliveries go through the real ingress: POST /api/v1/shopify/webhooks
 * → HMAC verification → shopify.webhook.router → shopifyWebhookHandler →
 * WebhookRouter (prepare / attribute / handle registered in shopify.webhook.ts)
 * → real attributeOrderUpdate (credential resolution, snapshot and agreement
 * pagination) → real handleOrderUpdated → reconcileShopifyOrderAmendment.
 *
 * Only the Shopify Admin GraphQL client is replaced, at the provider boundary.
 *
 * Contract:
 *  - the route is registered with the real handler and both hooks;
 *  - an unallocated order's amendment is applied exactly once (redelivery is a no-op)
 *    with no inventory or custody effect;
 *  - authority loss fails closed: 500 for Shopify retry, receipt failed, hold kept,
 *    no provider read, no commercial effect;
 *  - a batched order is not changed: the canonical amendment hold (changed_items)
 *    replaces the receipt hold and blocks Pack; batch, allocations and custody unchanged.
 */
const mockShopifyRequest = jest.fn();
jest.mock('api-src/services/shopify/shopifyClient.service', () => ({
  ...jest.requireActual('api-src/services/shopify/shopifyClient.service'),
  createShopifyGraphQLClient: () => ({ request: (...args: unknown[]) => mockShopifyRequest(...args) }),
}));

import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { app, claim, complete, fixture, release, scan, seedOrder, type Fx } from '../wms/pick-assign-sf-01.fixture';
import { WebhookRouter } from 'api-src/api/webhooks/webhookRouter';
import {
  prepareOrderUpdate, attributeOrderUpdate, handleOrderUpdated,
} from 'api-src/api/shopify/handlers/handleOrderUpdated';
import { persistShopifyAdminCredentials } from 'api-src/services/shopify/shopifyAdminCredential.repository';
import { SHOPIFY_REQUIRED_SCOPE_STRING } from 'api-src/services/shopify/shopifyScopes';
import { pendingShopifyOrderUpdateSql } from 'api-src/services/shopify/orderUpdateReceipt.service';
import { getOrderPackEligibility } from 'api-src/services/wms/packEligibility.service';

jest.setTimeout(180_000);
afterAll(async () => { await db.destroy(); });
beforeAll(() => {
  // Synthetic secrets for the signed ingress (same pattern as the GH-979 suite).
  process.env.SHOPIFY_WEBHOOK_SECRET ||= 'ouw-test-webhook-secret';
  process.env.SHOPIFY_API_SECRET ||= 'ouw-test-api-secret';
});
beforeEach(() => mockShopifyRequest.mockReset());

const usd = (amount: string) => ({ shopMoney: { amount, currencyCode: 'USD' } });

type Order = { fx: Fx; shopId: number; domain: string; orderId: string; externalOrderId: string; lineGid: string };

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
      accessToken: `ouw-access-${unique}`, refreshToken: `ouw-refresh-${unique}`,
      accessExpiresAt: new Date(Date.now() + 86_400_000), refreshExpiresAt: new Date(Date.now() + 604_800_000),
      grantedScopes: SHOPIFY_REQUIRED_SCOPE_STRING,
    });
  });
  return domain;
}

/** Give an existing seeded order its Shopify line identity and revenue unit. */
async function shopifyOrder(fx: Fx, domain: string, orderId: string): Promise<Order> {
  const shopId = fx.shop.shopId;
  return withTenant(shopId, async (trx) => {
    const { external_order_id: externalOrderId } = await trx('external_order_identity_map')
      .where({ shop_id: shopId, lasyncro_order_id: orderId }).first('external_order_id');
    const line = await trx('order_line_items').where({ lasyncro_order_id: orderId }).first('*');
    const lineGid = `gid://shopify/LineItem/${externalOrderId}`;
    await trx('order_line_items').where({ lasyncro_line_item_id: line.lasyncro_line_item_id })
      .update({ external_line_item_id: lineGid, platform: 'shopify' });
    await trx('order_revenue_units').insert({
      lasyncro_revenue_unit_id: crypto.randomUUID(), lasyncro_order_id: orderId, lasyncro_product_id: line.lasyncro_product_id,
      lasyncro_variant_id: line.lasyncro_variant_id, sku: null, title: 'ouw line', quantity: line.quantity,
      fulfilled_quantity: 0, unit_price: '10.00', line_total: line.line_total, estimated_unit_cost: '1.00',
    }).onConflict(['lasyncro_order_id', 'lasyncro_variant_id']).ignore();
    return { fx, shopId, domain, orderId, externalOrderId, lineGid };
  });
}

/** Shopify Admin state for one order: placed with `placed` units, edited by `added`, at `updatedAt`. */
function shopifyHas(o: Order, placed: number, added: number, updatedAt: string) {
  const gid = `gid://shopify/Order/${o.externalOrderId}`;
  const total = placed + added;
  const sale = (id: string, quantity: number) => ({ node: {
    id, actionType: quantity < 0 ? 'RETURN' : 'ORDER', lineType: 'PRODUCT', quantity, lineItem: { id: o.lineGid },
    totalAmount: usd((10 * quantity).toFixed(2)), totalTaxAmount: usd('0.00'),
    totalDiscountAmountBeforeTaxes: usd('0.00'), totalDiscountAmountAfterTaxes: usd('0.00') } });
  const agreements = [
    { id: `gid://shopify/OrderAgreement/${o.externalOrderId}1`, reason: 'ORDER', happenedAt: updatedAt,
      sales: { edges: [sale(`gid://shopify/ProductSale/${o.externalOrderId}1`, placed)], pageInfo: { hasNextPage: false } } },
    { id: `gid://shopify/OrderEditAgreement/${o.externalOrderId}2`, reason: 'ORDER_EDIT', happenedAt: updatedAt,
      sales: { edges: [sale(`gid://shopify/ProductSale/${o.externalOrderId}2`, added)], pageInfo: { hasNextPage: false } } },
  ];
  mockShopifyRequest.mockImplementation(async (query: string, options: any) => {
    const v = options?.variables ?? {};
    if (v.id !== gid) return { data: { order: null } };
    if (query.includes('getOrderSnapshot')) {
      return { data: { order: {
        id: gid, updatedAt, currencyCode: 'USD', shippingAddress: null,
        currentSubtotalPriceSet: usd((10 * total).toFixed(2)), currentTotalPriceSet: usd((10 * total).toFixed(2)),
        currentTotalTaxSet: usd('0.00'), currentTotalDiscountsSet: usd('0.00'),
        lineItems: { edges: [{ node: { id: o.lineGid, title: 'ouw line', sku: null,
          quantity: total, currentQuantity: total, unfulfilledQuantity: total } }], pageInfo: { hasNextPage: false } },
      } } };
    }
    if (query.includes('getOrderAgreementPage')) {
      const index = v.agreementCursor === null ? 0 : 1;
      return { data: { order: { id: gid, updatedAt, agreements: {
        edges: [{ cursor: `a${index}`, node: agreements[index] }],
        pageInfo: { hasNextPage: index === 0, endCursor: `a${index}` },
      } } } };
    }
    throw new Error(`unexpected Shopify query: ${query.slice(0, 40)}`);
  });
}

/** A real signed orders/updated delivery (HMAC over the raw body). */
function deliver(o: Order, updatedAt: string, webhookId = `ouw-${crypto.randomUUID()}`) {
  const body = JSON.stringify({
    id: Number(o.externalOrderId), admin_graphql_api_id: `gid://shopify/Order/${o.externalOrderId}`, updated_at: updatedAt,
  });
  const hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET!).update(body).digest('base64');
  return request(app).post('/api/v1/shopify/webhooks')
    .set('Content-Type', 'application/json').set('x-shopify-topic', 'orders/updated')
    .set('x-shopify-shop-domain', o.domain).set('x-shopify-webhook-id', webhookId)
    .set('x-shopify-hmac-sha256', hmac).send(body);
}

const receipts = (o: Order) => withTenant(o.shopId, (trx) => trx('integration_webhook_events')
  .where({ shop_id: o.shopId, integration: 'shopify', event_type: 'orders/updated' })
  .whereRaw(`payload->>'admin_graphql_api_id' = ?`, [`gid://shopify/Order/${o.externalOrderId}`])
  .orderBy('id').pluck('processing_status'));

const held = (o: Order) => withTenant(o.shopId, (trx) =>
  trx('orders as o').where({ 'o.shop_id': o.shopId, 'o.lasyncro_order_id': o.orderId })
    .first(trx.raw(`${pendingShopifyOrderUpdateSql('o')} AS held`))).then((r: any) => r.held as boolean);

const commercial = (o: Order) => withTenant(o.shopId, async (trx) => ({
  lines: await trx('order_line_items').where({ lasyncro_order_id: o.orderId }).select('quantity', 'line_total'),
  order: await trx('orders').where({ lasyncro_order_id: o.orderId })
    .first('aggregate_version', 'shopify_amendment_revision_at', 'shopify_amendment_pending'),
  applied: Number((await trx('domain_events').where({ shop_id: o.shopId, event_type: 'orders/amendment_applied' })
    .count('* as n').first() as any).n),
}));

const physical = (shopId: number) => withTenant(shopId, async (trx) => ({
  truth: await trx('inventory_truth').where({ shop_id: shopId }).orderBy(['lasyncro_variant_id', 'location_code'])
    .select('location_code', 'on_hand_quantity', 'reserved_quantity', 'committed_quantity', 'available_quantity'),
  movements: Number((await trx('inventory_movements').where({ shop_id: shopId }).count('* as n').first() as any).n),
  allocations: await trx('pick_reservation_allocations').where({ shop_id: shopId }).orderBy('allocation_id').select('*'),
  batchOrders: await trx('pick_batch_orders').where({ shop_id: shopId }).orderBy('lasyncro_order_id').select('*'),
  units: Number((await trx('inventory_units').where({ shop_id: shopId }).count('* as n').first() as any).n),
  unitStatus: Number((await trx('inventory_unit_status').where({ shop_id: shopId }).count('* as n').first() as any).n),
}));

describe('Shopify orders/updated activation', () => {
  it('registers the real handler with its prepare and attribute hooks', () => {
    const route = (WebhookRouter as any).routes.get((WebhookRouter as any).key('shopify', 'orders/updated'));
    expect(route).toBeDefined();
    expect(route.prepare).toBe(prepareOrderUpdate);
    expect(route.attribute).toBe(attributeOrderUpdate);
    expect(route.handle).toBe(handleOrderUpdated);
    expect(route.receiptOnly).toBeUndefined();
  });

  it('applies an unallocated amendment through the signed ingress exactly once, without physical effects', async () => {
    const fx = await fixture();
    const domain = await connected(fx);
    const o = await shopifyOrder(fx, domain, await seedOrder(fx.shop.shopId, fx.variants[0], 3));
    const at = new Date(Date.now() - 60_000).toISOString();
    shopifyHas(o, 3, 2, at);
    const before = await commercial(o);
    const physicalBefore = await physical(o.shopId);

    const webhookId = `ouw-${crypto.randomUUID()}`;
    const res = await deliver(o, at, webhookId);
    expect({ status: res.status, body: res.body }).toEqual({ status: 200, body: { status: 'ok' } });
    expect(mockShopifyRequest).toHaveBeenCalled();
    const after = await commercial(o);
    expect(after.lines).toEqual([{ quantity: 5, line_total: expect.stringMatching(/^50\.0+$/) }]);
    expect(after.order.aggregate_version).toBe(before.order.aggregate_version + 1);
    expect(new Date(after.order.shopify_amendment_revision_at).toISOString()).toBe(at);
    expect(after.applied).toBe(before.applied + 1);
    expect(await receipts(o)).toEqual(['processed']);
    expect(await held(o)).toBe(false);

    // Shopify redelivery of the same event: idempotent, no provider read, no second effect.
    mockShopifyRequest.mockClear();
    const again = await deliver(o, at, webhookId);
    expect(again.status).toBe(200);
    expect(mockShopifyRequest).not.toHaveBeenCalled();
    expect(await commercial(o)).toEqual(after);
    expect(await physical(o.shopId)).toEqual(physicalBefore);
  });

  it('fails closed when Shopify authority is lost: retryable 500, hold kept, no provider read or effect', async () => {
    const fx = await fixture();
    const domain = await connected(fx);
    const o = await shopifyOrder(fx, domain, await seedOrder(fx.shop.shopId, fx.variants[0], 3));
    await withTenant(o.shopId, (trx) => trx('shopify_app_installations').where({ shop_id: o.shopId })
      .update({ uninstalled_at: new Date() }));
    const at = new Date(Date.now() - 60_000).toISOString();
    shopifyHas(o, 3, 2, at);
    const before = await commercial(o);

    const res = await deliver(o, at);
    expect(res.status).toBe(500);
    expect(mockShopifyRequest).not.toHaveBeenCalled();
    expect(await receipts(o)).toEqual(['failed']);
    expect(await held(o)).toBe(true);
    expect(await commercial(o)).toEqual(before);
  });

  it('holds a batched order on the canonical amendment hold without touching batch, allocations or custody', async () => {
    const fx = await fixture();
    const domain = await connected(fx);
    const { batchId } = await release(fx);
    const orderId = (await withTenant(fx.shop.shopId, (trx) => trx('pick_batch_orders as bo')
      .join('order_line_items as l', 'l.lasyncro_order_id', 'bo.lasyncro_order_id')
      .where({ 'bo.shop_id': fx.shop.shopId, 'bo.pick_batch_id': batchId, 'l.lasyncro_variant_id': fx.variants[0].lasyncro_variant_id })
      .first('bo.lasyncro_order_id'))).lasyncro_order_id as string;
    const o = await shopifyOrder(fx, domain, orderId);
    const at = new Date(Date.now() - 60_000).toISOString();
    shopifyHas(o, 2, 1, at);
    const before = await commercial(o);
    const physicalBefore = await physical(o.shopId);

    const res = await deliver(o, at);
    expect({ status: res.status, body: res.body }).toEqual({ status: 200, body: { status: 'ok' } });
    expect(await receipts(o)).toEqual(['processed']);
    expect(await held(o)).toBe(false);                          // receipt hold resolved…

    const after = await commercial(o);
    expect(after.lines).toEqual(before.lines);                  // …the batched order is not rewritten
    expect(after.applied).toBe(before.applied);
    expect(after.order.shopify_amendment_pending).toMatchObject({
      revision: at, kind: 'changed_items',
      changes: [{ externalLineItemId: o.lineGid, previousQuantity: 2, targetQuantity: 3, delta: 1 }],
    });
    const eligibility = await withTenant(o.shopId, (trx) => getOrderPackEligibility(trx, {
      shopId: o.shopId, pickBatchId: batchId, lasyncroOrderId: orderId,
    }));
    expect(eligibility).toMatchObject({ packable: false, amendmentHold: 'changed_items' }); // …canonical hold blocks Pack
    expect(await physical(o.shopId)).toEqual(physicalBefore);
  });
  /** The batched order carrying fxvariants[0] (released with quantity 2). */
  async function batched(fx: Fx, domain: string) {
    const { batchId, allocations } = await release(fx);
    const orderId = (await withTenant(fx.shop.shopId, (trx) => trx('pick_batch_orders as bo')
      .join('order_line_items as l', 'l.lasyncro_order_id', 'bo.lasyncro_order_id')
      .where({ 'bo.shop_id': fx.shop.shopId, 'bo.pick_batch_id': batchId, 'l.lasyncro_variant_id': fx.variants[0].lasyncro_variant_id })
      .first('bo.lasyncro_order_id'))).lasyncro_order_id as string;
    return { batchId, allocations, o: await shopifyOrder(fx, domain, orderId) };
  }

  async function pickAll(fx: Fx, batchId: string, allocations: any[], units: Map<string, string[]> = new Map()) {
    const gen = (await claim(fx.A.token, batchId)).body.pick_claim_generation;
    for (const a of allocations) {
      const lsus = units.get(a.allocation_id);
      const r = lsus
        ? await request(app).post('/api/v1/wms/pick/scan').set('Authorization', `Bearer ${fx.A.token}`).send({
            pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
            reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: Number(a.quantity),
            lasyncro_unit_ids: lsus, pick_claim_generation: gen })
        : await scan(fx.A.token, batchId, a, gen);
      expect({ status: r.status, body: r.body }).toMatchObject({ status: 201 });
    }
    expect((await complete(fx.A.token, batchId, gen)).status).toBe(200);
  }

  /** Problem Bin configured as in the canonical cancellation suites (pack-recovery-certification problemBin). */
  const problemBin = (shopId: number) => withTenant(shopId, async (trx) => {
    const w = await trx('warehouses').where({ shop_id: shopId, is_default: true }).first('warehouse_id', 'root_location_code');
    const code = `OUW-PB-${crypto.randomBytes(3).toString('hex')}`;
    await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: w.warehouse_id, location_code: code, type: 'bin',
      parent_location_code: w.root_location_code, active: true, zone_type: 'problem' });
    await trx('shop_wms_settings').where({ shop_id: shopId }).update({ problem_bin_location: code, updated_at: trx.fn.now() });
  });

  /** Labelled units at each allocation of `variantId` (mirrors pack-recovery-certification labelledUnits). */
  const labelAllocations = (shopId: number, allocations: any[], variantId: string) => withTenant(shopId, async (trx) => {
    const [supplier] = await trx('suppliers').insert({ shop_id: shopId, name: `OUW ${crypto.randomUUID()}` }).returning('id');
    const [po] = await trx('purchase_orders').insert({ shop_id: shopId, supplier_id: supplier.id }).returning('id');
    const [job] = await trx('receive_jobs').insert({ shop_id: shopId, po_id: po.id }).returning('receive_job_id');
    const [line] = await trx('receive_job_lines').insert({ shop_id: shopId, receive_job_id: job.receive_job_id,
      lasyncro_variant_id: variantId, quantity_expected: 10 }).returning('receive_job_line_id');
    const units = new Map<string, string[]>();
    let seq = 0;
    for (const a of allocations.filter((x) => x.lasyncro_variant_id === variantId)) {
      const ids: string[] = [];
      for (let i = 0; i < Number(a.quantity); i++) {
        const id = `LSU-${crypto.randomBytes(4).toString('hex')}`;
        await trx('inventory_units').insert({ shop_id: shopId, lasyncro_unit_id: id, lasyncro_variant_id: variantId,
          receive_job_line_id: line.receive_job_line_id, receive_sequence: ++seq, status: 'stowed',
          current_location_code: a.location_code, label_printed_at: new Date() });
        ids.push(id);
      }
      units.set(a.allocation_id, ids);
    }
    return units;
  });

  const truthTotals = (shopId: number) => withTenant(shopId, (trx) => trx('inventory_truth').where({ shop_id: shopId })
    .sum({ onHand: 'on_hand_quantity', reserved: 'reserved_quantity' }).first())
    .then((r: any) => ({ onHand: Number(r.onHand), reserved: Number(r.reserved) }));

  it('batched decrease before pick: releases the order from the batch and its reservations exactly once', async () => {
    const fx = await fixture();
    const domain = await connected(fx);
    const { batchId, o } = await batched(fx, domain);
    const own = await withTenant(o.shopId, (trx) => trx('pick_reservation_allocations as a')
      .join('order_line_items as l', 'l.lasyncro_line_item_id', 'a.lasyncro_line_item_id')
      .where({ 'a.shop_id': o.shopId, 'l.lasyncro_order_id': o.orderId }).select('a.allocation_id', 'a.quantity'));
    const ownQty = own.reduce((n: number, a: any) => n + Number(a.quantity), 0);
    expect(ownQty).toBe(2);
    const before = await truthTotals(o.shopId);
    const at = new Date(Date.now() - 60_000).toISOString();
    shopifyHas(o, 2, -1, at);

    const webhookId = `ouw-${crypto.randomUUID()}`;
    expect((await deliver(o, at, webhookId)).status).toBe(200);
    expect(await receipts(o)).toEqual(['processed']);
    const after = await commercial(o);
    expect(after.lines).toEqual([{ quantity: 1, line_total: expect.stringMatching(/^10\.0+$/) }]);
    expect(after.order.shopify_amendment_pending).toBeNull();
    await withTenant(o.shopId, async (trx) => {
      expect(await trx('pick_batch_orders').where({ shop_id: o.shopId, pick_batch_id: batchId, lasyncro_order_id: o.orderId })
        .first()).toBeUndefined();
      expect(await trx('pick_reservation_allocations').whereIn('allocation_id', own.map((a: any) => a.allocation_id))
        .first()).toBeUndefined();
      const releases = await trx('inventory_movements').where({ shop_id: o.shopId, movement_type: 'reservation_release' })
        .whereIn('reference_id', own.map((a: any) => a.allocation_id)).select('quantity_delta');
      expect(releases.reduce((n: number, m: any) => n + Number(m.quantity_delta), 0)).toBe(-ownQty);
    });
    expect(await truthTotals(o.shopId)).toEqual({ onHand: before.onHand, reserved: before.reserved - ownQty });

    // Redelivery: no second release, no second amendment.
    const settled = await truthTotals(o.shopId);
    expect((await deliver(o, at, webhookId)).status).toBe(200);
    expect(await truthTotals(o.shopId)).toEqual(settled);
    expect(await commercial(o)).toEqual(after);
  });

  it('picked decrease: raises Problem Center recovery for the removed units and holds Pack, custody unchanged', async () => {
    const fx = await fixture();
    const domain = await connected(fx);
    const { batchId, allocations, o } = await batched(fx, domain);
    await pickAll(fx, batchId, allocations);
    await problemBin(o.shopId);
    const lineId = (await withTenant(o.shopId, (trx) => trx('order_line_items')
      .where({ lasyncro_order_id: o.orderId }).first('lasyncro_line_item_id'))).lasyncro_line_item_id as string;
    const totals = await truthTotals(o.shopId);
    const physicalBefore = await physical(o.shopId);
    const at = new Date(Date.now() - 60_000).toISOString();
    shopifyHas(o, 2, -1, at);

    const res = await deliver(o, at);
    const errors = await withTenant(o.shopId, (trx) => trx('integration_webhook_events')
      .where({ shop_id: o.shopId, event_type: 'orders/updated' }).pluck('processing_error'));
    expect({ status: res.status, errors }).toEqual({ status: 200, errors: [null] });
    expect(await receipts(o)).toEqual(['processed']);
    // problem_center_tasks has no order column: amendment tasks key on the line (source_exception_id).
    const tasks = await withTenant(o.shopId, (trx) => trx('problem_center_tasks')
      .where({ shop_id: o.shopId, source_exception_id: lineId })
      .select('problem_task_id', 'status', 'quantity', 'exception_type', 'lasyncro_variant_id'));
    expect(tasks).toEqual([expect.objectContaining({ status: 'open', quantity: 1, exception_type: 'order_amended',
      lasyncro_variant_id: fx.variants[0].lasyncro_variant_id })]);
    const after = await commercial(o);
    expect(after.lines).toEqual([{ quantity: 1, line_total: expect.stringMatching(/^10\.0+$/) }]);
    expect(after.order.shopify_amendment_pending).toMatchObject({
      revision: at, kind: 'cancelled_items', task_ids: [tasks[0].problem_task_id],
    });
    expect(await withTenant(o.shopId, (trx) => getOrderPackEligibility(trx, {
      shopId: o.shopId, pickBatchId: batchId, lasyncroOrderId: o.orderId,
    }))).toMatchObject({ packable: false, amendmentHold: 'cancelled_items' });
    // Picked stock stays in order custody until the Problem Center task is worked.
    expect(await truthTotals(o.shopId)).toEqual(totals);
    expect(await physical(o.shopId)).toEqual(physicalBefore);
  });

  it('after the first Pack scan: the established packing requirements stand', async () => {
    const fx = await fixture();
    const domain = await connected(fx);
    const { batchId, allocations, o } = await batched(fx, domain);
    const units = await labelAllocations(o.shopId, allocations, fx.variants[0].lasyncro_variant_id);
    await pickAll(fx, batchId, allocations, units);
    await problemBin(o.shopId);
    const open = await request(app).post(`/api/v1/wms/batch/${batchId}/pack/orders/${o.orderId}/open`)
      .set('Authorization', `Bearer ${fx.A.token}`).send({});
    expect(open.status).toBe(200);
    const firstUnit = [...units.values()][0][0];
    const first = await request(app).post('/api/v1/wms/pack/free-scan').set('Authorization', `Bearer ${fx.A.token}`)
      .send({ scanned_value: firstUnit, expected_lasyncro_order_id: o.orderId, pack_session_id: open.body.pack_session.id });
    expect({ status: first.status, body: first.status === 200 ? 'ok' : first.body }).toEqual({ status: 200, body: 'ok' });
    const before = await commercial(o);
    const physicalBefore = await physical(o.shopId);
    const at = new Date(Date.now() - 60_000).toISOString();
    shopifyHas(o, 2, -1, at);

    expect((await deliver(o, at)).status).toBe(200);
    expect(await receipts(o)).toEqual(['processed']);
    // Physical requirements and holds are untouched; the reduction is recorded commercially, exactly once.
    const after = await commercial(o);
    expect(after.lines).toEqual(before.lines);
    expect(after.order.shopify_amendment_pending).toEqual(before.order.shopify_amendment_pending);
    expect(after.order.aggregate_version).toBe(before.order.aggregate_version + 1);
    expect(new Date(after.order.shopify_amendment_revision_at).toISOString()).toBe(at);
    expect(after.applied).toBe(before.applied + 1);
    expect(await withTenant(o.shopId, (trx) => trx('problem_center_tasks')
      .where({ shop_id: o.shopId, exception_type: 'order_amended' }).first())).toBeUndefined();
    expect(await physical(o.shopId)).toEqual(physicalBefore);
    expect(await withTenant(o.shopId, (trx) => getOrderPackEligibility(trx, {
      shopId: o.shopId, pickBatchId: batchId, lasyncroOrderId: o.orderId,
    }))).toMatchObject({ packable: true });
  });
});

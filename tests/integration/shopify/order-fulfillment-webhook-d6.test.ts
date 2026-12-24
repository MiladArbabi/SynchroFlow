/**
 * D6 — Shopify fulfilment webhooks and stock truth in any arrival order. Real PostgreSQL (disposable
 * synchroflow_test_* only). Deliveries are signed and enter through the real ingress; events run through the real
 * projection and counts through the real recount services. Only Shopify Admin GraphQL is replaced.
 *
 * Cases titled "control:" describe behaviour that must not change.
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
import db, { withTenant, runWithTenantContext } from '@lasyncro/backend-core/db.js';
import { projectDomainEvent } from 'api-src/projection/projection.engine';
import { rebuildInventoryProjectionForVariants } from 'api-src/services/inventory/rebuildInventoryProjection';
import {
  claimRecountTask, closeCount, commitRecount, createRecountTask, recordCount, reviewLine,
} from 'api-src/services/wms/inventoryRecount.service';
import { finalizeFulfillmentReconciliationRecount } from 'api-src/services/wms/fulfillmentReconciliationConflict.service';
import { createProblemCenterTask } from 'api-src/services/wms/problemCenterTask.service';
import { processNextProjectionEventOnce } from 'api-src/workers/projection.db.worker';
import { runShopifyLineIdentityRepair } from 'api-src/services/shopify/shopifyLineIdentityRepair.service';
import { backfillFulfillmentEvent } from 'api-src/services/fulfillment/fulfillmentBackfill.service';
import { reductionMayRepeat } from 'api-src/services/wms/fulfillmentStockEvidence.service';
import { app } from '../wms/pick-assign-sf-01.fixture';
import {
  ago, asPlaced, demand, drain, eventCursor, numericId, packAll, pickAndOpenPack, post, seed, shopifyHas, type Order,
} from './order-amendment.fixture';

jest.setTimeout(300_000);
/** The Shopify Location the shop's warehouse is mapped to, and one it is not. */
const HOME = 7001;
const ELSEWHERE = 9999;
let base: Order;
beforeAll(async () => {
  if (!/^synchroflow_test_[A-Za-z0-9_]+$/.test(process.env.PGDATABASE ?? '')) throw new Error('disposable database required');
  process.env.SHOPIFY_WEBHOOK_SECRET ||= 'd6-test-webhook-secret';
  process.env.SHOPIFY_API_SECRET ||= 'd6-test-api-secret';
  base = await seed(1);
  await mapWarehouse(String(HOME));
});
afterAll(() => db.destroy());
beforeEach(() => mockShopify.mockReset());

const T = <R>(o: Pick<Order, 'shopId'>, fn: (trx: any) => Promise<R>) => withTenant(o.shopId, fn) as Promise<R>;
const owner = (o: Order) => o.fx.shop.ownerId;
const mapWarehouse = (externalLocationId: string | null) => T(base, (trx) => trx('warehouses')
  .where({ shop_id: base.shopId, is_default: true }).update({ external_location_id: externalLocationId }));

// ── stock ────────────────────────────────────────────────────────────────────

let bins = 0;
/** An order for a new product whose stock is only in new pick bins, one per quantity given, an hour old. */
async function stocked(ordered: number, ...quantities: number[]) {
  const shopId = base.shopId;
  const variantId = crypto.randomUUID();
  const productId = crypto.randomUUID();
  const codes = quantities.map(() => `D6-${++bins}`);
  await T(base, async (trx) => {
    const root = await trx('warehouses').where({ shop_id: shopId, is_default: true }).first('warehouse_id', 'root_location_code');
    await trx('products').insert({
      lasyncro_product_id: productId, shop_id: shopId, title: 'D6 product', status: 'active', product_type: 'physical',
    });
    await trx('variants').insert({
      lasyncro_variant_id: variantId, lasyncro_product_id: productId, shop_id: shopId, sku: `D6-${variantId.slice(0, 8)}`,
      title: 'D6 variant', unit_cost: '1.00', status: 'active', barcode: `D6B${variantId.slice(0, 8)}`,
    });
    if (codes.length === 0) return;
    await trx('warehouse_locations').insert(codes.map((code) => ({
      shop_id: shopId, warehouse_id: root.warehouse_id, location_code: code, type: 'bin',
      parent_location_code: root.root_location_code, active: true, zone_type: 'pick',
    })));
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('inventory_movements').insert(quantities.map((quantity, i) => ({
      lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(), shop_id: shopId,
      lasyncro_variant_id: variantId, location_code: codes[i], movement_type: 'manual_adjustment', quantity_delta: quantity,
      reference_type: 'test_fixture', reference_id: crypto.randomUUID(), platform: 'wms', triggered_by: 'test_fixture',
      occurred_at: ago(3600), created_at: ago(3600),
    })));
    await rebuildInventoryProjectionForVariants(shopId, [variantId], trx, new Date());
  });
  const o = await seed(ordered, {
    ...base.fx, variants: [{ lasyncro_variant_id: variantId, lasyncro_product_id: productId }],
  } as Order['fx']);
  // A correction is only accepted on stock an earlier clean count has already verified.
  if (codes.length > 0) await count(o, codes, quantities);
  return { ...o, variantId, codes };
}
type Stocked = Awaited<ReturnType<typeof stocked>>;

async function countTask(o: Order, taskId: string, found: number[], codes: string[]) {
  const [shopId, by] = [o.shopId, owner(o)];
  const operation = (generation: string | null) => ({ operation_id: crypto.randomUUID(), claim_generation: generation });
  const claimed: any = await T(o, (trx) => claimRecountTask(trx, shopId, taskId, by, operation(null)));
  const linesOf = (): Promise<any[]> => T(o, (trx) => trx('inventory_recount_lines')
    .where({ shop_id: shopId, recount_task_id: taskId }).select('recount_line_id', 'location_code', 'variance'));
  const lines = await linesOf();
  expect(lines.map((l) => l.location_code).sort()).toEqual([...codes].sort());
  for (const line of lines) {
    await T(o, (trx) => recordCount(trx, {
      shopId, recountTaskId: taskId, recountLineId: line.recount_line_id, countMethod: 'bin_quantity', countedBy: by,
      countedQuantity: found[codes.indexOf(line.location_code)], recovery: operation(claimed.claim_generation),
    }));
  }
  await T(o, (trx) => closeCount(trx, shopId, taskId, by, operation(claimed.claim_generation)));
  const varied = (await linesOf()).filter((l) => Number(l.variance) !== 0);
  for (const line of varied) {
    await T(o, (trx) => reviewLine(trx, {
      shopId, recountTaskId: taskId, recountLineId: line.recount_line_id, decision: 'accept',
      varianceReason: 'unrecorded_external_workflow', notes: 'D6', reviewedBy: by,
    }));
  }
  return varied.length > 0;
}
/** Commit the corrections; a refusal is reported as its recorded codes. */
const commit = (o: Order, taskId: string) => T(o, (trx) => commitRecount(trx, o.shopId, taskId, owner(o)))
  .then(() => 'committed', (error: any) => (error.lines ?? []).map((l: any) => l.code).join() || String(error));

/** Count these bins through the recount services; `hold` returns before committing the corrections. */
async function count(o: Order, codes: string[], found: number[], hold = false) {
  const task = await T(o, (trx) => createRecountTask(trx, {
    shopId: o.shopId, scope: 'locations', createdBy: owner(o), locationCodes: codes,
  }));
  const varied = await countTask(o, task.recount_task_id, found, codes);
  if (varied && !hold) expect(await commit(o, task.recount_task_id)).toBe('committed');
  return task.recount_task_id;
}

// ── Shopify deliveries ───────────────────────────────────────────────────────

const lineNumber = (o: Order) => Number(o.lineGid.split('/').pop());
const fulfilmentPayload = (o: Order, id: number, quantity: number, createdAt: string, updatedAt = createdAt, extra = {}) => ({
  id, order_id: Number(o.externalOrderId), status: 'success', created_at: createdAt, updated_at: updatedAt,
  line_items: [{ id: lineNumber(o), quantity, variant_id: null }], location_id: HOME as number | null, ...extra,
});
/** Deliver a fulfilment and process it. */
const fulfilment = (
  o: Order, topic: 'fulfillments/create' | 'fulfillments/update', payload: ReturnType<typeof fulfilmentPayload>,
) => drain(o, async () => expect((await post(o, topic, payload, `d6-${crypto.randomUUID()}`)).status).toBe(200));

/** What Shopify sends for `orders/fulfilled`: the ORDER, with its fulfilments inside. It has no `order_id`. */
const fulfilledOrder = (o: Order, fulfilmentId: number, at: string) => ({
  id: Number(o.externalOrderId), admin_graphql_api_id: `gid://shopify/Order/${o.externalOrderId}`, name: '#1001',
  created_at: ago(7200), updated_at: at, financial_status: 'paid', fulfillment_status: 'fulfilled',
  line_items: [{ id: lineNumber(o), quantity: o.quantity, variant_id: null, fulfillment_status: 'fulfilled' }],
  fulfillments: [fulfilmentPayload(o, fulfilmentId, o.quantity, at)],
});
const deliverFulfilledOrder = async (o: Order, fulfilmentId: number, at: string, webhookId = `d6-${crypto.randomUUID()}`) => {
  let status = 0;
  await drain(o, async () => { status = (await post(o, 'orders/fulfilled', fulfilledOrder(o, fulfilmentId, at), webhookId)).status; });
  return status;
};

// ── observations ─────────────────────────────────────────────────────────────

const state = async (o: Stocked) => ({
  ...await T(o, async (trx) => {
    const truth = await trx('inventory_truth').where({ shop_id: o.shopId, lasyncro_variant_id: o.variantId })
      .orderBy('location_code').select('on_hand_quantity', 'reserved_quantity');
    return {
      onHand: truth.reduce((n: number, r: any) => n + Number(r.on_hand_quantity), 0),
      reserved: truth.reduce((n: number, r: any) => n + Number(r.reserved_quantity), 0),
      status: (await trx('order_fulfillment_status').where({ lasyncro_order_id: o.orderId }).first('status')).status,
      conflicts: Number((await trx('inventory_reconciliation_conflicts')
        .where({ lasyncro_line_item_id: o.lineId }).count('* as n').first()).n),
    };
  }),
  demand: await demand(o),
});
const failedReceipts = (o: Order) => T(o, (trx) => trx('integration_webhook_events')
  .where({ shop_id: o.shopId, event_type: 'orders/fulfilled', processing_status: 'failed' })
  .whereRaw(`payload->>'id' = ?`, [o.externalOrderId]).pluck('processing_error'));
const reviews = (o: Order): Promise<string[]> => T(o, (trx) => trx('inventory_reconciliation_conflicts')
  .where({ lasyncro_line_item_id: o.lineId }).orderBy('created_at').pluck('status'));

/** What LaSyncro would let another order take. */
const offered = (o: Stocked) => T(o, (trx) => trx('inventory_truth')
  .where({ shop_id: o.shopId, lasyncro_variant_id: o.variantId }).sum({ n: 'available_quantity' }).first())
  .then((row: any) => Number(row.n ?? 0));
const removals = (o: Stocked) => T(o, (trx) => trx('inventory_movements')
  .where({ shop_id: o.shopId, lasyncro_variant_id: o.variantId, movement_type: 'fulfillment_removal' }).sum({ n: 'quantity_delta' }).first())
  .then((row: any) => Math.abs(Number(row.n ?? 0)));
/** The recount routes call this straight after a commit. */
const settle = (o: Order, taskId: string) => T(o, (trx) =>
  finalizeFulfillmentReconciliationRecount(trx, { shopId: o.shopId, recountTaskId: taskId, resolvedBy: owner(o) }));

/** The order is fulfilled in LaSyncro: nothing left to pick, whatever happened to the stock. */
const settled = { status: 'fulfilled', demand: 0 };

describe('orders/fulfilled deliveries', () => {
  it('after fulfillments/create: accepted, and changes nothing a second time', async () => {
    const o = await stocked(1, 10);
    const [id, at] = [numericId(), ago(0)];
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, id, 1, at));
    const once = await state(o);
    expect(once).toEqual({ ...settled, onHand: 9, reserved: 0, conflicts: 0 });
    const status = await deliverFulfilledOrder(o, id, at);
    expect({ status, failed: await failedReceipts(o), state: await state(o) }).toEqual({ status: 200, failed: [], state: once });
  });

  it('before fulfillments/create, and repeated: accepted, and the stock leaves once', async () => {
    const o = await stocked(1, 10);
    const [id, at, webhookId] = [numericId(), ago(0), `d6-${crypto.randomUUID()}`];
    const delivered = [await deliverFulfilledOrder(o, id, at, webhookId), await deliverFulfilledOrder(o, id, at, webhookId)];
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, id, 1, at));
    expect({ delivered, failed: await failedReceipts(o), state: await state(o) })
      .toEqual({ delivered: [200, 200], failed: [], state: { ...settled, onHand: 9, reserved: 0, conflicts: 0 } });
  });

  it('without fulfillments/create ever arriving: the fulfilment it carries is recorded, and its stock leaves once', async () => {
    const o = await stocked(1, 10);
    const [id, at] = [numericId(), ago(0)];
    expect([await deliverFulfilledOrder(o, id, at), await deliverFulfilledOrder(o, id, at)]).toEqual([200, 200]);
    expect(await state(o)).toEqual({ ...settled, onHand: 9, reserved: 0, conflicts: 0 });
  });

  it('control: a payload that identifies nothing, or a wrong signature, is still refused', async () => {
    const o = await stocked(1, 10);
    expect((await post(o, 'orders/fulfilled', { note: 'nothing' }, `d6-${crypto.randomUUID()}`)).status).not.toBe(200);
    expect((await post(o, 'fulfillments/create', { id: numericId() }, `d6-${crypto.randomUUID()}`)).status).not.toBe(200);
    const forged = await request(app).post('/api/v1/shopify/webhooks').set('Content-Type', 'application/json')
      .set('x-shopify-topic', 'orders/fulfilled').set('x-shopify-shop-domain', o.domain)
      .set('x-shopify-webhook-id', `d6-${crypto.randomUUID()}`).set('x-shopify-hmac-sha256', 'bm90LXNpZ25lZA==')
      .send(JSON.stringify(fulfilledOrder(o, numericId(), ago(0))));
    expect(forged.status).toBe(401);
    expect(await state(o)).toMatchObject({ onHand: 10, status: 'pending' });
  });

  it('a fulfilment delivery never writes the recipient to the logs', async () => {
    const o = await stocked(1, 10);
    const recipient = { email: 'd6-recipient@test.example', destination: { name: 'D6 Recipient', address1: '1 D6 Street' } };
    const spies = (['log', 'info', 'warn', 'error'] as const).map((level) => jest.spyOn(console, level).mockImplementation(() => {}));
    let written = '';
    try {
      await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, ago(0), ago(0), recipient));
      // Refused deliveries are diagnosed without their content too.
      expect((await post(o, 'fulfillments/create', { id: numericId(), ...recipient }, `d6-${crypto.randomUUID()}`)).status).not.toBe(200);
      expect((await post(o, 'fulfillments/create', { ...fulfilmentPayload(o, numericId(), 1, ago(0), ago(0), recipient), order_id: numericId() },
        `d6-${crypto.randomUUID()}`)).status).not.toBe(200);
      written = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
    } finally { spies.forEach((spy) => spy.mockRestore()); }
    expect(['d6-recipient@test.example', 'D6 Recipient', '1 D6 Street'].filter((text) => written.includes(text))).toEqual([]);
  });
});

describe('a fulfilment that arrives after the stock was counted or corrected', () => {
  it('the count found the unit gone: it is not deducted again, and is raised for review', async () => {
    const o = await stocked(1, 10);
    const at = ago(0);
    await count(o, o.codes, [9]);
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, at));
    expect(await state(o)).toEqual({ ...settled, onHand: 9, reserved: 1, conflicts: 1 });
  });

  it('the count found the unit still there: neither deducted nor assumed included, and raised for review', async () => {
    const o = await stocked(1, 10);
    const at = ago(0);
    await count(o, o.codes, [10]);
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, at));
    expect(await state(o)).toEqual({ ...settled, onHand: 10, reserved: 1, conflicts: 1 });
  });

  it('only its tracking update arrives, dated after the count: still not deducted again', async () => {
    const o = await stocked(1, 10);
    const at = ago(0);
    await count(o, o.codes, [9]);
    await fulfilment(o, 'fulfillments/update', fulfilmentPayload(o, numericId(), 1, at, new Date().toISOString()));
    expect(await state(o)).toEqual({ ...settled, onHand: 9, reserved: 1, conflicts: 1 });
  });

  it('later updates of the same fulfilment neither deduct it nor raise it again', async () => {
    const o = await stocked(1, 10);
    const [id, at] = [numericId(), ago(0)];
    await count(o, o.codes, [9]);
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, id, 1, at));
    await fulfilment(o, 'fulfillments/update', fulfilmentPayload(o, id, 1, at, new Date().toISOString()));
    expect(await state(o)).toEqual({ ...settled, onHand: 9, reserved: 1, conflicts: 1 });
  });

  it('missing units written off instead of counted: not deducted again', async () => {
    const o = await stocked(1, 10);
    const at = ago(0);
    await T(o, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('inventory_movements').insert({
        lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(), shop_id: o.shopId,
        lasyncro_variant_id: o.variantId, location_code: o.codes[0], movement_type: 'shrinkage', quantity_delta: -1,
        reference_type: 'test_fixture', reference_id: crypto.randomUUID(), platform: 'wms', triggered_by: 'test_fixture',
        occurred_at: new Date(),
      });
      await rebuildInventoryProjectionForVariants(o.shopId, [o.variantId], trx, new Date());
    });
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, at));
    expect(await state(o)).toEqual({ ...settled, onHand: 9, reserved: 1, conflicts: 1 });
  });

  it('the correction is being committed while the fulfilment is processed: not deducted again', async () => {
    const o = await stocked(1, 10);
    const at = ago(0);
    const taskId = await count(o, o.codes, [9], true);
    const cursor = await eventCursor(o);
    expect((await post(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, at), `d6-${crypto.randomUUID()}`)).status).toBe(200);
    const event = await T(o, (trx) => trx('domain_events').where({ shop_id: o.shopId }).where('id', '>', cursor).first('id'));
    let projecting!: Promise<unknown>;
    await T(o, async (trx) => {
      await commitRecount(trx, o.shopId, taskId, owner(o));
      projecting = runWithTenantContext(o.shopId, () => projectDomainEvent(Number(event.id)));
      await new Promise((resolve) => setTimeout(resolve, 1_500)); // overlap: the correction is written, not committed
    });
    await projecting;
    expect(await state(o)).toMatchObject({ onHand: 9, conflicts: 1 });
  });

  it('stock reserved for the order meanwhile: the reservation ends, the counted stock stays', async () => {
    const o = await stocked(1, 10);
    const at = ago(0);
    const release = await request(app).post('/api/v1/wms/batch/release')
      .set({ Authorization: `Bearer ${o.fx.shop.ownerToken}` }).send({ priority_order_ids: [o.orderId], exclusive: true });
    expect(release.status).toBe(201);
    expect(await state(o)).toMatchObject({ onHand: 10, reserved: 1 });
    await count(o, o.codes, [10]);
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, at));
    expect(await state(o)).toEqual({ ...settled, onHand: 10, reserved: 1, conflicts: 1 });
  });

  it('two bins could have supplied it: raised once, however often Shopify repeats it', async () => {
    const o = await stocked(1, 1, 1);
    const [id, at] = [numericId(), ago(0)];
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, id, 1, at));
    await fulfilment(o, 'fulfillments/update', fulfilmentPayload(o, id, 1, at, new Date().toISOString()));
    expect(await state(o)).toEqual({ ...settled, onHand: 2, reserved: 1, conflicts: 1 });
  });

  it('counting those bins settles it: the correction is accepted, the review closes, and later updates change nothing', async () => {
    const o = await stocked(1, 1, 1);
    const [id, at] = [numericId(), ago(0)];
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, id, 1, at));
    expect(await reviews(o)).toEqual(['open']);
    expect(await offered(o)).toBe(1); // one of the two recorded units may be gone
    await settle(o, await count(o, o.codes, [0, 1]));
    expect(await offered(o)).toBe(1);
    await fulfilment(o, 'fulfillments/update', fulfilmentPayload(o, id, 1, at, new Date().toISOString()));
    expect({ state: await state(o), reviews: await reviews(o) })
      .toEqual({ state: { ...settled, onHand: 1, reserved: 0, conflicts: 1 }, reviews: ['resolved'] });
  });

  it('control: a count before the fulfilment that found every unit does not stop its deduction', async () => {
    const o = await stocked(1, 10);
    await count(o, o.codes, [10]);
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, new Date().toISOString()));
    expect(await state(o)).toEqual({ ...settled, onHand: 9, reserved: 0, conflicts: 0 });
  });

  it('a unit went missing while the order was open, before Shopify\'s fulfilment time: reviewed, and withheld from others', async () => {
    const o = await stocked(1, 10);
    await count(o, o.codes, [9]);
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, new Date().toISOString()));
    expect(await state(o)).toEqual({ ...settled, onHand: 9, reserved: 1, conflicts: 1 });
    expect(await offered(o)).toBe(8);
    await settle(o, await count(o, o.codes, [9]));
    expect({ state: await state(o), offered: await offered(o), reviews: await reviews(o) })
      .toEqual({ state: { ...settled, onHand: 9, reserved: 0, conflicts: 1 }, offered: 9, reviews: ['resolved'] });
  });

  it('control: units missing before the order was placed do not stop its deduction', async () => {
    const earlier = await stocked(1, 10);
    await count(earlier, earlier.codes, [9]);
    const [variant] = await T(earlier, (trx) => trx('variants').where({ lasyncro_variant_id: earlier.variantId })
      .select('lasyncro_variant_id', 'lasyncro_product_id'));
    const o: Stocked = { ...await seed(1, { ...base.fx, variants: [variant] } as Order['fx']), variantId: earlier.variantId, codes: earlier.codes };
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, new Date().toISOString()));
    expect(await state(o)).toEqual({ ...settled, onHand: 8, reserved: 0, conflicts: 0 });
  });

  it('counted but not committed yet: reviewed; the later commit is not blocked by the review and does not settle it', async () => {
    const o = await stocked(1, 10);
    const at = ago(0);
    const taskId = await count(o, o.codes, [9], true);
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, at));
    expect(await state(o)).toEqual({ ...settled, onHand: 10, reserved: 1, conflicts: 1 });
    expect(await commit(o, taskId)).toBe('committed');
    await settle(o, taskId);
    expect({ state: await state(o), reviews: await reviews(o) })
      .toEqual({ state: { ...settled, onHand: 9, reserved: 1, conflicts: 1 }, reviews: ['open'] });
  });

  it('one line cannot be decided: the other line of the same fulfilment is still deducted', async () => {
    const o = await stocked(1, 1, 1);
    const sure = await stocked(1, 10);
    const second = { id: crypto.randomUUID(), number: numericId() };
    await T(o, async (trx) => {
      const line = await trx('order_line_items').where({ lasyncro_line_item_id: sure.lineId }).first('*');
      await trx('order_line_items').insert({
        ...line, lasyncro_line_item_id: second.id, lasyncro_order_id: o.orderId,
        external_line_item_id: `gid://shopify/LineItem/${second.number}`,
      });
      const unit = await trx('order_revenue_units').where({ lasyncro_order_id: sure.orderId }).first('*');
      await trx('order_revenue_units').insert({ ...unit, lasyncro_revenue_unit_id: crypto.randomUUID(), lasyncro_order_id: o.orderId });
    });
    const payload = fulfilmentPayload(o, numericId(), 1, ago(0));
    payload.line_items.unshift({ id: second.number, quantity: 1, variant_id: null });
    await fulfilment(o, 'fulfillments/create', payload);
    expect({ undecided: await state(o), decided: (await state(sure)).onHand })
      .toEqual({ undecided: { ...settled, onHand: 2, reserved: 1, conflicts: 1 }, decided: 9 });
  });

  it('two deliveries of one fulfilment processed at once: deducted once, or reviewed once', async () => {
    for (const [found, expected] of [[null, { onHand: 9, reserved: 0, conflicts: 0 }], [9, { onHand: 9, reserved: 1, conflicts: 1 }]] as const) {
      const o = await stocked(1, 10);
      const [id, at] = [numericId(), ago(0)];
      if (found !== null) await count(o, o.codes, [found]);
      const cursor = await eventCursor(o);
      for (const topic of ['fulfillments/create', 'fulfillments/update']) {
        expect((await post(o, topic, fulfilmentPayload(o, id, 1, at), `d6-${crypto.randomUUID()}`)).status).toBe(200);
      }
      const events: any[] = await T(o, (trx) => trx('domain_events').where({ shop_id: o.shopId }).where('id', '>', cursor).select('id'));
      expect(events).toHaveLength(2);
      await Promise.all(events.map((e) => runWithTenantContext(o.shopId, () => projectDomainEvent(Number(e.id)))));
      expect(await state(o)).toMatchObject(expected);
    }
  });

  it('cancelled in Shopify and fulfilled again: demand follows Shopify, stock is never deducted on doubtful evidence', async () => {
    const o = await stocked(1, 10);
    const [id, at] = [numericId(), ago(0)];
    await count(o, o.codes, [9]);
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, id, 1, at));
    await fulfilment(o, 'fulfillments/update', { ...fulfilmentPayload(o, id, 1, at, new Date().toISOString()), status: 'cancelled' });
    expect(await state(o)).toMatchObject({ onHand: 9, demand: 1 });
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, new Date().toISOString()));
    expect(await state(o)).toMatchObject({ ...settled, onHand: 9, conflicts: 2 });
    expect(await removals(o)).toBe(0);
  });

  it('LaSyncro never recorded the product anywhere: the review names no bin, and counting one through the API settles it', async () => {
    const o = await stocked(1);
    const bin = `D6-EMPTY-${++bins}`;
    await T(o, async (trx) => {
      const root = await trx('warehouses').where({ shop_id: o.shopId, is_default: true }).first('warehouse_id', 'root_location_code');
      await trx('warehouse_locations').insert({
        shop_id: o.shopId, warehouse_id: root.warehouse_id, location_code: bin, type: 'bin',
        parent_location_code: root.root_location_code, active: true, zone_type: 'pick',
      });
    });
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, ago(0)));
    expect(await state(o)).toEqual({ ...settled, onHand: 0, reserved: 0, conflicts: 1 });
    const create = (body: object) => request(app).post('/api/v1/wms/recount-tasks')
      .set({ Authorization: `Bearer ${o.fx.shop.ownerToken}` }).send(body);
    expect((await create({ scope: 'locations', location_codes: [bin], discovered_variant_ids: [o.variantId] })).status).toBe(400);
    expect((await create({ scope: 'location', location_code: bin, discovered_variant_ids: ['x'] })).status).toBe(400);
    const created = await create({ scope: 'location', location_code: bin, discovered_variant_ids: [o.variantId] });
    expect({ status: created.status, lines: created.body.task?.line_count }).toEqual({ status: 201, lines: 1 });
    await countTask(o, created.body.task.recount_task_id, [0], [bin]);
    await settle(o, created.body.task.recount_task_id);
    expect(await reviews(o)).toEqual(['resolved']);
  });

  it('only the counted investigation closes: another incident of the product still blocks its correction', async () => {
    const o = await stocked(1, 1, 1);
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, ago(0)));
    const incident = await T(o, (trx) => createProblemCenterTask(trx, {
      shopId: o.shopId, source: 'pack', sourceExceptionId: crypto.randomUUID(), lasyncroVariantId: o.variantId,
      quantity: 1, exceptionType: 'damaged',
    } as any));
    const taskId = await count(o, o.codes, [0, 1], true);
    expect(await commit(o, taskId)).toContain('RECOUNT_CUSTODY_ACTIVE_PROBLEM');
    await settle(o, taskId);
    expect(await reviews(o)).toEqual(['open']);
    const status = await T(o, (trx) => trx('problem_center_tasks').where({ problem_task_id: incident.problem_task_id }).first('status'));
    expect(status.status).toBe('open');
  });

  it('counting only one of the bins a review names does not settle it', async () => {
    const o = await stocked(1, 1, 1);
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, ago(0)));
    await settle(o, await count(o, [o.codes[0]], [1]));
    expect(await reviews(o)).toEqual(['open']);
    await settle(o, await count(o, [o.codes[1]], [0]));
    expect({ reviews: await reviews(o), state: await state(o) })
      .toEqual({ reviews: ['resolved'], state: { ...settled, onHand: 1, reserved: 0, conflicts: 1 } });
  });

  it('part of the line left before Shopify\'s opening stock was taken over: only the later part is deducted', async () => {
    const o = await stocked(2, 10);
    await T(o, (trx) => trx('shopify_opening_inventory_expectations').insert({
      shop_id: o.shopId, lasyncro_variant_id: o.variantId, external_variant_id: `d6-${o.variantId}`,
      reported_quantity: 10, expected_quantity: 10, observed_at: ago(50),
    }));
    const [early, earlier] = [numericId(), ago(100)];
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, early, 1, earlier));
    expect(await state(o)).toMatchObject({ onHand: 10, conflicts: 0, status: 'partially_fulfilled', demand: 1 });
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, new Date().toISOString()));
    // Its late tracking update does not make the early part a new departure.
    await fulfilment(o, 'fulfillments/update', fulfilmentPayload(o, early, 1, earlier, new Date().toISOString()));
    expect(await state(o)).toEqual({ ...settled, onHand: 9, reserved: 0, conflicts: 0 });
  });

  it('control: a later count of another product does not stop the deduction', async () => {
    const o = await stocked(1, 10);
    const other = await stocked(1, 10);
    const at = ago(0);
    await count(other, other.codes, [9]);
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, at));
    expect(await state(o)).toEqual({ ...settled, onHand: 9, reserved: 0, conflicts: 0 });
  });
});

describe('a fulfilment recovered by the AMD-1 repair', () => {
  /** Received while the line ID did not match, then linked by the repair; what the repair recorded is processed. */
  async function recovered(
    o: Stocked, between: () => Promise<unknown> = async () => {}, process: typeof drain = drain,
  ) {
    const at = ago(0);
    const lineId = (value: string | null) => T(o, (trx) => trx('order_line_items')
      .where({ lasyncro_line_item_id: o.lineId }).update({ external_line_item_id: value }));
    await lineId(null);
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, at));
    await lineId(o.lineGid);
    await between();
    shopifyHas(mockShopify, o, asPlaced(o, ago(0), 0));
    const scope = { shopId: o.shopId, scope: 'fulfillments' as const, externalOrderIds: [o.externalOrderId] };
    const plan = await runShopifyLineIdentityRepair(scope);
    expect(plan.orders.map((x) => x.blockers)).toEqual([[]]);
    await process(o, () => runShopifyLineIdentityRepair({ ...scope, execute: { planDigest: plan.planDigest } }));
    return state(o);
  }

  it('converges through normal event processing: stock once, demand and status with it', async () => {
    expect(await recovered(await stocked(1, 10))).toEqual({ ...settled, onHand: 9, reserved: 0, conflicts: 0 });
  });

  it('through the running projection worker, and replayed: the same result', async () => {
    const o = await stocked(1, 10);
    const steps: string[] = [];
    let repairEvent = 0;
    const worker: typeof drain = async (order, action = async () => {}) => {
      const after = await eventCursor(order);
      await action();
      const events: any[] = await T(order, (trx) => trx('domain_events').where({ shop_id: order.shopId }).where('id', '>', after)
        .orderBy('id').select('id', 'event_type', 'event_payload'));
      expect(events.map((e) => e.event_type)).toEqual(['orders/canonical_data_repaired', 'orders/fulfilled']);
      expect(Object.keys(events[1].event_payload).sort()).toEqual(['created_at', 'id', 'line_items', 'order_id', 'status', 'updated_at']);
      repairEvent = Number(events[1].id);
      // The rest of this suite projects its events directly; the worker starts where they end.
      await T(order, (trx) => trx('projection_cursors')
        .insert({ projection_name: 'orders_projection', last_processed_event_id: Number(events[0].id) - 1 })
        .onConflict('projection_name').merge());
      for (const event of events) {
        const step: any = await processNextProjectionEventOnce();
        steps.push(step.domainEventId === Number(event.id) ? step.status : `another event: ${JSON.stringify(step)}`);
      }
    };
    const once = await recovered(o, undefined, worker);
    expect(steps).toEqual(['projected', 'projected']);
    expect(once).toMatchObject({ onHand: 9, reserved: 0, conflicts: 0, status: 'fulfilled' });
    await Promise.all([1, 2].map(() => runWithTenantContext(o.shopId, () => projectDomainEvent(repairEvent))));
    expect(await state(o)).toEqual({ ...settled, onHand: 9, reserved: 0, conflicts: 0 });
    expect(await removals(o)).toBe(1);
  });

  it('counted before the repair: demand and status converge, the counted stock stays, and it is raised for review', async () => {
    const o = await stocked(1, 10);
    expect(await recovered(o, () => count(o, o.codes, [9]))).toEqual({ ...settled, onHand: 9, reserved: 1, conflicts: 1 });
  });
});

describe('fulfilment location authority', () => {
  const elsewhere = { location_id: ELSEWHERE };
  const send = (o: Order, extra = {}, quantity = o.quantity, id = numericId(), at = ago(0)) =>
    fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, id, quantity, at, at, extra));
  const touch = (o: Order, id: number, createdAt: string, extra = {}, quantity = 1) =>
    fulfilment(o, 'fulfillments/update', fulfilmentPayload(o, id, quantity, createdAt, new Date().toISOString(), extra));
  /** Released to the warehouse, so the order holds a reservation in a bin; nothing is picked. */
  const release = async (o: Order) => expect((await request(app).post('/api/v1/wms/batch/release')
    .set({ Authorization: `Bearer ${o.fx.shop.ownerToken}` }).send({ priority_order_ids: [o.orderId], exclusive: true })).status)
    .toBe(201);
  /** What the initial or a later full sync records: an order-level status, no lines and no location. */
  const backfill = (o: Order) => drain(o, () => T(o, (trx) => backfillFulfillmentEvent({
    shopId: o.shopId, orderId: o.externalOrderId, fulfillmentStatus: 'FULFILLED', eventTime: new Date(), trx,
  })));
  const observed = async (o: Stocked) => ({ ...await state(o), removed: await removals(o) });
  const untouched = { ...settled, onHand: 10, reserved: 0, conflicts: 0, removed: 0 };
  const forReview = { ...settled, onHand: 10, reserved: 1, conflicts: 1, removed: 0 };

  it('L1: fulfilled from an unrelated location: order facts follow, the reservation ends, no stock leaves', async () => {
    const o = await stocked(1, 10);
    await release(o);
    expect(await state(o)).toMatchObject({ reserved: 1 });
    await send(o, elsewhere);
    expect(await observed(o)).toEqual(untouched);
    expect(await offered(o)).toBe(10);
  });

  it('L2 control: the mapped location deducts once, however either ID is written', async () => {
    for (const [mapped, sent] of [[String(HOME), HOME], [`gid://shopify/Location/${HOME}`, HOME]] as const) {
      await mapWarehouse(mapped);
      const o = await stocked(1, 10);
      await send(o, { location_id: sent });
      expect(await observed(o)).toEqual({ ...settled, onHand: 9, reserved: 0, conflicts: 0, removed: 1 });
    }
    await mapWarehouse(String(HOME));
  });

  it.each([['elsewhere first', [ELSEWHERE, HOME]], ['mapped first', [HOME, ELSEWHERE]]] as const)(
    'L3: a split line (%s) deducts only the mapped unit, and repeats change nothing', async (_label, order) => {
      const o = await stocked(2, 10);
      const sent: Array<[number, string, number]> = [];
      for (const location of order) {
        const [id, at] = [numericId(), ago(0)];
        sent.push([id, at, location]);
        await send(o, { location_id: location }, 1, id, at);
      }
      for (const [id, at, location] of sent) await touch(o, id, at, { location_id: location });
      expect(await observed(o)).toEqual({ ...settled, onHand: 9, reserved: 0, conflicts: 0, removed: 1 });
    });

  it('L3: a released line fulfilled from elsewhere first gives up its whole reservation with the mapped unit', async () => {
    const o = await stocked(2, 10);
    await release(o);
    await send(o, elsewhere, 1);
    expect(await state(o)).toMatchObject({ onHand: 10, reserved: 2, conflicts: 0 });
    await send(o, {}, 1);
    expect(await observed(o)).toEqual({ ...settled, onHand: 9, reserved: 0, conflicts: 0, removed: 1 });
    expect(await offered(o)).toBe(9);
  });

  it('L4: orders/fulfilled recovering an unrecorded fulfilment from elsewhere deducts nothing', async () => {
    const o = await stocked(1, 10);
    const [id, at] = [numericId(), ago(0)];
    const order = { ...fulfilledOrder(o, id, at), fulfillments: [fulfilmentPayload(o, id, 1, at, at, elsewhere)] };
    await drain(o, async () => expect((await post(o, 'orders/fulfilled', order, `d6-${crypto.randomUUID()}`)).status).toBe(200));
    expect(await observed(o)).toEqual(untouched);
  });

  it('L4: a later full-sync backfill of an order fulfilled elsewhere deducts nothing', async () => {
    const o = await stocked(1, 10);
    await send(o, elsewhere);
    await backfill(o);
    expect(await observed(o)).toEqual(untouched);
  });

  it('L4: a backfill of a fulfilment never seen has no location: held for review, not deducted', async () => {
    const counted = await stocked(1, 10);
    const product = await T(counted, (trx) => trx('variants').where({ lasyncro_variant_id: counted.variantId }).first('lasyncro_product_id'));
    // Placed after the count, so nothing but the missing location can hold it back.
    const o: Stocked = { ...counted, ...await seed(1, {
      ...base.fx, variants: [{ lasyncro_variant_id: counted.variantId, lasyncro_product_id: product.lasyncro_product_id }],
    } as Order['fx']) };
    await backfill(o);
    expect(await observed(o)).toEqual(forReview);
    expect(await offered(o)).toBe(9);
  });

  it.each([
    ['no location_id', String(HOME), { location_id: null }],
    ['no mapped warehouse', null, {}],
  ] as const)('L5: %s: held for review once, and settled by counting the bin', async (_label, mapped, extra) => {
    const o = await stocked(1, 10);
    const [id, at] = [numericId(), ago(0)];
    await mapWarehouse(mapped);
    try {
      await send(o, extra, 1, id, at);
      await touch(o, id, at, extra);
      expect(await observed(o)).toEqual(forReview);
      await settle(o, await count(o, o.codes, [9]));
      expect(await reviews(o)).toEqual(['resolved']);
    } finally {
      await mapWarehouse(String(HOME));
    }
  });

  it('L5: one fulfilment reported from two locations is ambiguous: held for review', async () => {
    const o = await stocked(1, 10);
    const [id, at] = [numericId(), ago(0)];
    await send(o, { status: 'pending' }, 1, id, at);
    await touch(o, id, at, elsewhere);
    expect(await observed(o)).toEqual(forReview);
  });

  it('L5 control: an update that omits the location uses the one already reported', async () => {
    const o = await stocked(1, 10);
    const [id, at] = [numericId(), ago(0)];
    await send(o, elsewhere, 1, id, at);
    await touch(o, id, at, { location_id: null });
    expect(await observed(o)).toEqual(untouched);
  });

  it('L6 control: stock already deducted for a location no longer mapped raises no withdrawn-fulfilment review', async () => {
    const o = await stocked(1, 10);
    const [id, at] = [numericId(), ago(0)];
    await send(o, {}, 1, id, at);
    await mapWarehouse('7002');
    try {
      await touch(o, id, at);
      expect(await observed(o)).toEqual({ ...settled, onHand: 9, reserved: 0, conflicts: 0, removed: 1 });
    } finally {
      await mapWarehouse(String(HOME));
    }
  });

  it('L7: cancelling a fulfilment from elsewhere reopens its demand and leaves stock alone', async () => {
    const o = await stocked(2, 10);
    const [id, at] = [numericId(), ago(0)];
    await send(o, {}, 1);
    await send(o, elsewhere, 1, id, at);
    await touch(o, id, at, { ...elsewhere, status: 'cancelled' });
    expect(await observed(o)).toMatchObject({ status: 'partially_fulfilled', demand: 1, onHand: 9, conflicts: 0, removed: 1 });
  });

  it('L8 control: an order fulfilled elsewhere does not keep a count correction from Shopify', async () => {
    const o = await stocked(1, 10);
    await send(o, elsewhere);
    // This suite projects events directly; tell the worker's cursor they are done.
    await T(o, async (trx) => trx('projection_cursors').insert({
      projection_name: 'orders_projection',
      last_processed_event_id: (await trx('domain_events').where({ shop_id: o.shopId }).max({ id: 'id' }).first())!.id,
    }).onConflict('projection_name').merge());
    const taskId = await count(o, o.codes, [9]);
    const held = await T(o, async (trx) => {
      const line = await trx('inventory_recount_lines').where({ shop_id: o.shopId, recount_task_id: taskId }).first('recount_line_id');
      return reductionMayRepeat(trx, o.shopId, o.variantId, line.recount_line_id);
    });
    expect(held).toBeNull();
  });

  it('L9 control: fulfilled elsewhere after a local pick: the picked unit stays in custody, nothing more leaves', async () => {
    const o = await stocked(1, 10);
    await pickAndOpenPack(o);
    expect(await state(o)).toMatchObject({ onHand: 9 });
    await send(o, elsewhere);
    expect(await observed(o)).toEqual({ ...settled, onHand: 9, reserved: 0, conflicts: 0, removed: 0 });
  });
});

describe('a replayed fulfilment keeps its location authority', () => {
  it('L4: the AMD-1 repair of a fulfilment from elsewhere converges demand and leaves stock', async () => {
    const o = await stocked(1, 10);
    const at = ago(0);
    const lineId = (value: string | null) => T(o, (trx) => trx('order_line_items')
      .where({ lasyncro_line_item_id: o.lineId }).update({ external_line_item_id: value }));
    await lineId(null);
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, at, at, { location_id: ELSEWHERE }));
    await lineId(o.lineGid);
    shopifyHas(mockShopify, o, asPlaced(o, ago(0), 0));
    const scope = { shopId: o.shopId, scope: 'fulfillments' as const, externalOrderIds: [o.externalOrderId] };
    const plan = await runShopifyLineIdentityRepair(scope);
    await drain(o, () => runShopifyLineIdentityRepair({ ...scope, execute: { planDigest: plan.planDigest } }));
    expect({ ...await state(o), removed: await removals(o) }).toEqual({ ...settled, onHand: 10, reserved: 0, conflicts: 0, removed: 0 });
  });
});

describe('outbound', () => {
  it('control: Shopify reporting our own shipment before its result is recorded removes nothing more', async () => {
    const o = await stocked(1, 10);
    mockShopify.mockRejectedValue(new Error('response lost'));
    const pack = await pickAndOpenPack(o);
    await packAll(o, pack);
    await pack.ship(false);
    expect(await state(o)).toMatchObject({ onHand: 9 });
    await fulfilment(o, 'fulfillments/create', fulfilmentPayload(o, numericId(), 1, ago(0)));
    expect(await state(o)).toEqual({ ...settled, onHand: 9, reserved: 0, conflicts: 0 });
  });
});

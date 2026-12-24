/**
 * AMD-1 (GH-1387) — recovery of data the mixed line-ID format already damaged. Real PostgreSQL (disposable
 * synchroflow_test_* only). Orders, refunds, edits and picks run through the real ingress, projection and WMS
 * routes; only the Shopify Admin GraphQL client is mocked. Damage is then arranged exactly as pre-fix code left it:
 * numeric line IDs, a second row for the same line, or a refund without its line. Fulfillments without their line:
 * order-fulfillment-link-repair-amd1.test.ts.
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
import { runShopifyLineIdentityRepair, type RepairScope }
  from 'api-src/services/shopify/shopifyLineIdentityRepair.service';
import { reconcileOrderFulfillment } from 'api-src/workers/reconciliation/reconciliation.handlers';
import { projectDomainEvent } from 'api-src/projection/projection.engine';
import {
  ago, demand, drain, netRevenue, numericId, physical, pickAndOpenPack, placement, post, refunded, removal,
  seed, shopifyHas, sold, sync, then, type Order, type State,
} from './order-amendment.fixture';

jest.setTimeout(240_000);
let base: Order;
let foreign: Order;
beforeAll(async () => {
  process.env.SHOPIFY_WEBHOOK_SECRET ||= 'amd1-test-webhook-secret';
  process.env.SHOPIFY_API_SECRET ||= 'amd1-test-api-secret';
  base = await seed(1);
  foreign = await seed(3);
});
afterAll(async () => { await db.destroy(); });
beforeEach(() => mockShopify.mockReset());

const T = <R>(o: Order, fn: (trx: any) => Promise<R>) => withTenant(o.shopId, fn) as Promise<R>;
const order = (quantity = 3) => seed(quantity, base.fx);
const numeric = (o: Order) => o.lineGid.split('/').pop()!;

const placed = (o: Order, quantity = o.quantity): State => ({
  updatedAt: ago(900), total: 10 * quantity, address: null, agreements: [placement(sold(o.lineGid, quantity))],
  lines: [{ gid: o.lineGid, quantity }],
});

const makeNumeric = (o: Order) => T(o, (trx) => trx('order_line_items')
  .where({ lasyncro_line_item_id: o.lineId }).update({ external_line_item_id: numeric(o) }));

/** Order #1011's shape: an edit from 2 to 3 is recorded, but on a second row for the same Shopify line. */
async function duplicated() {
  const o = await order(2);
  const state = then(placed(o), ago(60), { reason: 'ORDER_EDIT', sales: [sold(o.lineGid, 1)] });
  state.lines = [{ gid: o.lineGid, quantity: 3 }];
  await drain(o, async () => expect(await sync(mockShopify, o, state)).toBe(200));
  const duplicateId = crypto.randomUUID();
  await T(o, async (trx) => {
    const row = await trx('order_line_items').where({ lasyncro_line_item_id: o.lineId }).first('*');
    expect(row.quantity).toBe(3);
    await trx('order_line_items').where({ lasyncro_line_item_id: o.lineId }).update({
      external_line_item_id: numeric(o), quantity: 2, line_total: '20.00', created_at: ago(900),
    });
    await trx('order_line_items').insert({ ...row, lasyncro_line_item_id: duplicateId, created_at: state.updatedAt });
  });
  return { o, state, duplicateId };
}

const lines = (o: Order) => T(o, (trx) => trx('order_line_items').where({ lasyncro_order_id: o.orderId })
  .orderBy('created_at').select('lasyncro_line_item_id', 'external_line_item_id', 'quantity', 'line_total'))
  .then((rows: any[]) => rows.map((r) => [r.lasyncro_line_item_id, r.external_line_item_id, r.quantity, Number(r.line_total)]));

const refundLines = (o: Order) => T(o, (trx) => trx('refund_executions as e')
  .leftJoin('refund_execution_line_items as l', 'l.lasyncro_refund_execution_id', 'e.lasyncro_refund_execution_id')
  .where('e.lasyncro_order_id', o.orderId).select('l.refunded_quantity', 'l.refunded_amount', 'e.total_refund_amount'))
  .then((rows: any[]) => rows.map((r) => [
    r.refunded_quantity, r.refunded_amount === null ? null : Number(r.refunded_amount), Number(r.total_refund_amount)]));

const returnJobs = (o: Order) => T(o, (trx) => trx('return_jobs').where({ lasyncro_order_id: o.orderId })
  .select('return_job_id', 'status', 'updated_at'));

const audit = (o: Order) => T(o, (trx) => trx('domain_events')
  .where({ shop_id: o.shopId, event_type: 'orders/canonical_data_repaired' })
  .whereRaw(`event_payload->>'id' = ?`, [o.externalOrderId]).orderBy('id').select('id', 'event_payload'));

const history = (o: Order) => T(o, (trx) => trx('domain_events').where({ shop_id: o.shopId })
  .whereNot('event_type', 'orders/canonical_data_repaired').orderBy('id').select('id', 'event_type', 'event_payload'));

const units = (o: Order) => T(o, (trx) => trx('order_revenue_units').where({ lasyncro_order_id: o.orderId })
  .select('lasyncro_revenue_unit_id', 'quantity', 'fulfilled_quantity', 'line_total'));

/** Everything financial or physical that a line-identity repair must leave alone. */
const truth = async (o: Order) => {
  const { lines: _lines, ...stock } = await physical(o);
  return { stock, units: await units(o), net: await netRevenue(o), refunds: await refundLines(o),
    jobs: await returnJobs(o), history: await history(o) };
};

const dryRun = (o: Order, scope: RepairScope, shopId = o.shopId) =>
  runShopifyLineIdentityRepair({ shopId, scope, externalOrderIds: [o.externalOrderId] });
const execute = (o: Order, scope: RepairScope, planDigest: string) =>
  runShopifyLineIdentityRepair({ shopId: o.shopId, scope, externalOrderIds: [o.externalOrderId], execute: { planDigest } });

async function repaired(o: Order, scope: RepairScope) {
  const plan = await dryRun(o, scope);
  expect(plan.orders.map((x) => x.blockers)).toEqual([[]]);
  return execute(o, scope, plan.planDigest);
}

/** A blocked order: the dry run says why, and executing it anyway changes nothing. */
async function refuses(o: Order, scope: RepairScope, blocker: string) {
  const before = { lines: await lines(o), truth: await truth(o) };
  const plan = await dryRun(o, scope);
  expect(plan.orders[0].blockers).toEqual([expect.stringContaining(blocker)]);
  await expect(execute(o, scope, plan.planDigest)).rejects.toThrow('LINE_IDENTITY_REPAIR_BLOCKED');
  expect({ lines: await lines(o), truth: await truth(o) }).toEqual(before);
  expect(await audit(o)).toEqual([]);
}

describe('numeric line IDs', () => {
  it('a dry run reports the change and writes nothing; execution changes only the ID and records it once', async () => {
    const o = await order();
    await makeNumeric(o);
    shopifyHas(mockShopify, o, placed(o));
    const before = { lines: await lines(o), truth: await truth(o) };

    const plan = await dryRun(o, 'lines');
    expect(plan).toMatchObject({ mode: 'dry-run', orders: [{ blockers: [],
      actions: [{ kind: 'set_line_id', lineItemId: o.lineId, from: numeric(o), to: o.lineGid }] }] });
    expect({ lines: await lines(o), truth: await truth(o) }).toEqual(before);
    expect(await audit(o)).toEqual([]);

    const result = await execute(o, 'lines', plan.planDigest);
    expect(result).toMatchObject({ mode: 'executed', repairedOrders: [o.externalOrderId] });
    expect(await lines(o)).toEqual([[o.lineId, o.lineGid, 3, before.lines[0][3]]]);
    expect(await truth(o)).toEqual(before.truth);
    expect(await audit(o)).toMatchObject([{ event_payload: { repair: 'GH-1387:lines', actions: plan.orders[0].actions } }]);

    // Replay: the old digest and a fresh plan are both no-ops.
    expect(await execute(o, 'lines', plan.planDigest)).toMatchObject({ repairedOrders: [], alreadyClean: [o.externalOrderId] });
    expect(await audit(o)).toHaveLength(1);
  });

  it('two concurrent executions of one plan repair it once', async () => {
    const o = await order();
    await makeNumeric(o);
    shopifyHas(mockShopify, o, placed(o));
    const { planDigest } = await dryRun(o, 'lines');
    const results = await Promise.all([execute(o, 'lines', planDigest), execute(o, 'lines', planDigest)]);
    expect(results.flatMap((r) => r.repairedOrders)).toEqual([o.externalOrderId]);
    expect(await audit(o)).toHaveLength(1);
  });

  it('is allowed during active picking and leaves batch, allocations, scans and stock unchanged', async () => {
    const o = await order();
    await makeNumeric(o);
    await pickAndOpenPack(o);
    const scans = () => T(o, (trx) => trx('pick_scan_log').where({ lasyncro_line_item_id: o.lineId }).orderBy('scan_id').select('*'));
    const before = { truth: await truth(o), scans: await scans() };
    expect(before.scans.length).toBeGreaterThan(0);
    shopifyHas(mockShopify, o, placed(o));
    await repaired(o, 'lines');
    expect({ truth: await truth(o), scans: await scans() }).toEqual(before);
    expect((await lines(o))[0].slice(0, 3)).toEqual([o.lineId, o.lineGid, 3]);
  });

  it('refuses a line Shopify does not have on that order', async () => {
    const o = await order();
    await T(o, (trx) => trx('order_line_items').where({ lasyncro_line_item_id: o.lineId })
      .update({ external_line_item_id: String(numericId()) }));
    shopifyHas(mockShopify, o, placed(o));
    await refuses(o, 'lines', 'LINE_NOT_IN_SHOPIFY');
  });

  it('refuses when the plan changed after the dry run, or no digest from this plan is given', async () => {
    const o = await order();
    await makeNumeric(o);
    shopifyHas(mockShopify, o, placed(o));
    await expect(execute(o, 'lines', 'not-the-plan')).rejects.toThrow('LINE_IDENTITY_REPAIR_PLAN_CHANGED');
    expect((await lines(o))[0][1]).toBe(numeric(o));
  });

  it('one blocked order rolls back every order in the same execution', async () => {
    const good = await order();
    const bad = await order();
    await makeNumeric(good);
    await makeNumeric(bad);
    const input = { shopId: good.shopId, scope: 'lines' as const, externalOrderIds: [good.externalOrderId, bad.externalOrderId] };
    const answers = new Map<string, jest.Mock>();
    for (const [o, state] of [[good, placed(good)], [bad, placed({ ...bad, lineGid: good.lineGid })]] as const) {
      const one = jest.fn();
      shopifyHas(one, o, state);
      answers.set(`gid://shopify/Order/${o.externalOrderId}`, one);
    }
    mockShopify.mockImplementation((q: string, opts: any) => answers.get(opts.variables.id)!(q, opts));
    const plan = await runShopifyLineIdentityRepair(input);
    await expect(runShopifyLineIdentityRepair({ ...input, execute: { planDigest: plan.planDigest } }))
      .rejects.toThrow('LINE_IDENTITY_REPAIR_BLOCKED');
    expect((await lines(good))[0][1]).toBe(numeric(good));
  });
});

describe('duplicated lines', () => {
  it('keeps the original row at Shopify\'s quantity and corrects demand without touching stock or revenue', async () => {
    const { o } = await duplicated();
    const before = await truth(o);
    expect({ demand: await demand(o), net: before.net }).toEqual({ demand: 5, net: 30 });

    await repaired(o, 'lines');
    expect(await lines(o)).toEqual([[o.lineId, o.lineGid, 3, 30]]);
    expect(await demand(o)).toBe(3);
    expect(await truth(o)).toEqual(before);
    const [event] = await audit(o);
    expect(event.event_payload.actions).toMatchObject([{ kind: 'merge_duplicate_line', keepLineItemId: o.lineId,
      quantity: { from: 2, to: 3 }, removed: { external_line_item_id: o.lineGid, quantity: 3 } }]);

    // Downstream consumers of the repair add no second sale, revenue unit or stock movement.
    await runWithTenantContext(o.shopId, () => projectDomainEvent(Number(event.id)));
    const { aggregate_version: version } = await T(o, (trx) => trx('orders')
      .where({ lasyncro_order_id: o.orderId }).first('aggregate_version'));
    await runWithTenantContext(o.shopId, () =>
      reconcileOrderFulfillment(o.orderId, version, undefined, new Date(), o.shopId) as Promise<any>);
    const after = await truth(o);
    expect({ stock: after.stock, units: after.units, net: after.net })
      .toEqual({ stock: before.stock, units: before.units, net: before.net });
    expect(await dryRun(o, 'lines')).toMatchObject({ orders: [{ actions: [], blockers: [] }] });
  });

  it('the repaired order accepts the next Shopify edit on its one row', async () => {
    const { o, state } = await duplicated();
    await repaired(o, 'lines');
    const next = then(state, ago(10), removal('ORDER_EDIT', o.lineGid, 1));
    next.lines = [{ gid: o.lineGid, quantity: 3, current: 2 }];
    await drain(o, async () => expect(await sync(mockShopify, o, next)).toBe(200));
    expect((await lines(o)).map((l: any) => l.slice(0, 3))).toEqual([[o.lineId, o.lineGid, 2]]);
    expect({ demand: await demand(o), net: await netRevenue(o) }).toEqual({ demand: 2, net: 20 });
  });

  /** Webhook, then sync, before the fix: the same unedited line twice. */
  async function duplicatedAtIntake() {
    const o = await order();
    await T(o, async (trx) => {
      const row = await trx('order_line_items').where({ lasyncro_line_item_id: o.lineId }).first('*');
      await trx('order_line_items').where({ lasyncro_line_item_id: o.lineId })
        .update({ external_line_item_id: numeric(o), created_at: ago(900) });
      await trx('order_line_items').insert({ ...row, lasyncro_line_item_id: crypto.randomUUID(), created_at: ago(800) });
    });
    shopifyHas(mockShopify, o, placed(o));
    return o;
  }

  it('an order that was never edited keeps its original row, revenue unit and demand', async () => {
    const o = await duplicatedAtIntake();
    const before = { truth: await truth(o), demand: await demand(o), original: (await lines(o))[0] };
    await repaired(o, 'lines');
    expect(await lines(o)).toEqual([[o.lineId, o.lineGid, 3, before.original[3]]]);
    expect({ truth: await truth(o), demand: await demand(o) }).toEqual({ truth: before.truth, demand: before.demand });
  });

  it('refuses when an unedited order\'s revenue unit already counted both rows', async () => {
    const o = await duplicatedAtIntake();
    await T(o, (trx) => trx('order_revenue_units').where({ lasyncro_order_id: o.orderId }).update({ quantity: 6 }));
    await refuses(o, 'lines', 'REVENUE_QUANTITY_MISMATCH');
  });

  it('refuses when neither row has Shopify\'s quantity', async () => {
    const { o, duplicateId } = await duplicated();
    await T(o, (trx) => trx('order_line_items').where({ lasyncro_line_item_id: duplicateId }).update({ quantity: 4 }));
    await refuses(o, 'lines', 'DUPLICATE_DIFFERS_FROM_SHOPIFY');
  });

  it('refuses when Shopify changed after the recorded amendment', async () => {
    const { o, state } = await duplicated();
    const next = then(state, ago(10), removal('ORDER_EDIT', o.lineGid, 1));
    next.lines = [{ gid: o.lineGid, quantity: 3, current: 2 }];
    shopifyHas(mockShopify, o, next);
    await refuses(o, 'lines', 'SHOPIFY_CHANGE_NOT_RECORDED');
  });

  it('refuses when the two rows are different products', async () => {
    const { o, duplicateId } = await duplicated();
    await T(o, (trx) => trx('order_line_items').where({ lasyncro_line_item_id: duplicateId })
      .update({ lasyncro_variant_id: base.fx.variants[1].lasyncro_variant_id }));
    await refuses(o, 'lines', 'DUPLICATE_VARIANT_MISMATCH');
  });

  it('refuses once the order is in a pick batch', async () => {
    const { o } = await duplicated();
    const batch = await order();
    const { batchId } = await pickAndOpenPack(batch);
    await T(o, (trx) => trx('pick_batch_orders').insert({
      shop_id: o.shopId, pick_batch_id: batchId, lasyncro_order_id: o.orderId,
    }));
    await refuses(o, 'lines', 'ORDER_IN_WAREHOUSE');
    await T(o, (trx) => trx('pick_batch_orders').where({ lasyncro_order_id: o.orderId }).delete());
  });

  it('refuses when an operational record refers to the row that would be removed', async () => {
    const { o, duplicateId } = await duplicated();
    await T(o, async (trx) => {
      await trx.raw(`SET LOCAL synchroflow.projection = 'true'`);
      await trx('order_line_shopify_fulfillments').insert({
        id: crypto.randomUUID(), shop_id: o.shopId, lasyncro_order_id: o.orderId, lasyncro_line_item_id: duplicateId,
        shopify_fulfillment_id: String(numericId()), external_line_item_id: o.lineGid, quantity: 1,
        fulfillment_status: 'cancelled', source_event_time: new Date(),
        source_domain_event_id: (await trx('domain_events').where({ shop_id: o.shopId }).max('id as id').first()).id,
      });
    });
    await refuses(o, 'lines', 'DUPLICATE_REFERENCED:order_line_shopify_fulfillments');
  });
});

describe('refunds without their lines', () => {
  /** A refund received while the stored ID did not match: execution and return job exist, the line does not. */
  async function lost(o: Order, amount = 10) {
    const refundId = numericId();
    await drain(o, async () => expect((await refunded(o, { refundId })).status).toBe(200));
    await T(o, async (trx) => {
      const e = await trx('refund_executions').where({ external_refund_id: String(refundId) }).first('*');
      await trx('refund_execution_line_items').where({ lasyncro_refund_execution_id: e.lasyncro_refund_execution_id }).delete();
      await trx('refund_executions').where({ lasyncro_refund_execution_id: e.lasyncro_refund_execution_id })
        .update({ total_refund_amount: 0 });
    });
    expect(await refundLines(o)).toEqual([[null, null, 0]]);
    return { refundId, state: (from: State) =>
      then(from, ago(30), { ...removal('REFUND', o.lineGid, 1, amount), refundId }) };
  }

  it('adds the line and total once, with no return job, restock or stock movement', async () => {
    const o = await order();
    const { state } = await lost(o);
    shopifyHas(mockShopify, o, state(placed(o)));
    const before = await truth(o);
    expect(before.net).toBe(30);

    const plan = await dryRun(o, 'refunds');
    expect(await truth(o)).toEqual(before);
    await execute(o, 'refunds', plan.planDigest);
    const after = await truth(o);
    expect({ refunds: after.refunds, net: after.net }).toEqual({ refunds: [[1, 10, 10]], net: 20 });
    expect({ stock: after.stock, units: after.units, jobs: after.jobs, history: after.history })
      .toEqual({ stock: before.stock, units: before.units, jobs: before.jobs, history: before.history });

    expect(await execute(o, 'refunds', plan.planDigest)).toMatchObject({ repairedOrders: [], alreadyClean: [o.externalOrderId] });
    // The original event replayed later still finds one line.
    const event = (await history(o)).filter((e: any) => e.event_type === 'refunds/create').pop();
    await runWithTenantContext(o.shopId, () => projectDomainEvent(Number(event.id)));
    expect(await refundLines(o)).toEqual([[1, 10, 10]]);
  });

  it('works on a stored numeric line, and leaves an amended order\'s revenue as it is', async () => {
    const o = await order();
    const { state } = await lost(o);
    const refundedState = state(then(placed(o), ago(60), { reason: 'ORDER_EDIT', sales: [sold(o.lineGid, 1)] }));
    refundedState.lines = [{ gid: o.lineGid, quantity: 4, current: 3 }];
    await drain(o, async () => expect(await sync(mockShopify, o, refundedState)).toBe(200));
    await makeNumeric(o);
    const net = await netRevenue(o);
    expect(net).toBe(30);
    await repaired(o, 'refunds');
    expect(await refundLines(o)).toEqual([[1, 10, 10]]);
    expect(await netRevenue(o)).toBe(net);
  });

  /** A second product line; one refund covers both, and only the first line's part was recorded. */
  async function halfRecorded(recordedQuantity: number) {
    const o = await order();
    const secondGid = `gid://shopify/LineItem/${numericId()}`;
    await T(o, async (trx) => {
      const variant = base.fx.variants[1].lasyncro_variant_id;
      const row = await trx('order_line_items').where({ lasyncro_line_item_id: o.lineId }).first('*');
      const unit = await trx('order_revenue_units').where({ lasyncro_order_id: o.orderId }).first('*');
      await trx('order_line_items').insert({ ...row, lasyncro_line_item_id: crypto.randomUUID(),
        lasyncro_variant_id: variant, external_line_item_id: secondGid });
      await trx('order_revenue_units').insert({ ...unit, lasyncro_revenue_unit_id: crypto.randomUUID(), lasyncro_variant_id: variant });
    });
    const refundId = numericId();
    await drain(o, async () => expect((await post(o, 'refunds/create', {
      id: refundId, order_id: Number(o.externalOrderId), created_at: new Date().toISOString(),
      refund_line_items: [[o.lineGid, 2], [secondGid, 1]].map(([id, quantity]) => ({
        quantity, subtotal: (10 * Number(quantity)).toFixed(2), restock_type: 'no_restock',
        line_item: { id: Number(String(id).split('/').pop()) } })),
    }, `amd1r-${crypto.randomUUID()}`)).status).toBe(200));
    await T(o, async (trx) => {
      const recorded = trx('refund_execution_line_items').whereIn('lasyncro_refund_execution_id',
        trx('refund_executions').where({ external_refund_id: String(refundId) }).select('lasyncro_refund_execution_id'));
      expect(await recorded.clone().where('refunded_quantity', 1).delete()).toBe(1);
      expect(await recorded.clone().update({ refunded_quantity: recordedQuantity, refunded_amount: 10 * recordedQuantity })).toBe(1);
      await trx('refund_executions').where({ external_refund_id: String(refundId) }).update({ total_refund_amount: 10 * recordedQuantity });
    });
    const state = placed(o);
    state.lines.push({ gid: secondGid, quantity: 3 });
    state.agreements = [placement(sold(o.lineGid, 3), sold(secondGid, 3))];
    shopifyHas(mockShopify, o, then(state, ago(30), { reason: 'REFUND', refundId, sales: [
      ...removal('REFUND', o.lineGid, 2).sales, ...removal('REFUND', secondGid, 1).sales] }));
    return o;
  }

  it('adds only the missing line of a partly recorded refund, and finds that order without being told', async () => {
    const o = await halfRecorded(2);
    const found = await runShopifyLineIdentityRepair({ shopId: o.shopId, scope: 'refunds' });
    expect(found.orders.map((x) => x.externalOrderId)).toContain(o.externalOrderId);
    await repaired(o, 'refunds');
    expect((await refundLines(o)).sort()).toEqual([[1, 10, 30], [2, 20, 30]]);
    const again = await runShopifyLineIdentityRepair({ shopId: o.shopId, scope: 'refunds' });
    expect(again.orders.map((x) => x.externalOrderId)).not.toContain(o.externalOrderId);
  });

  it('refuses to correct a recorded line that has another quantity', async () => {
    await refuses(await halfRecorded(1), 'refunds', 'REFUND_LINE_QUANTITY_MISMATCH');
  });

  it('refuses a refund Shopify does not confirm, by presence or by amount', async () => {
    const o = await order();
    await lost(o);
    shopifyHas(mockShopify, o, placed(o));
    await refuses(o, 'refunds', 'REFUND_NOT_CONFIRMED_BY_SHOPIFY');

    const p = await order();
    const { state } = await lost(p, 7);
    shopifyHas(mockShopify, p, state(placed(p)));
    await refuses(p, 'refunds', 'REFUND_NOT_CONFIRMED_BY_SHOPIFY');
  });

  it('refuses when an operator already recorded the returned item by hand', async () => {
    const o = await order();
    const { state } = await lost(o);
    shopifyHas(mockShopify, o, state(placed(o)));
    await T(o, async (trx) => {
      const [unit] = await trx('order_revenue_units').where({ lasyncro_order_id: o.orderId });
      const job = await trx('return_jobs').where({ lasyncro_order_id: o.orderId }).first('return_job_id');
      await trx('refund_execution_line_items').insert({
        lasyncro_refund_line_item_id: crypto.randomUUID(), lasyncro_refund_execution_id: null,
        lasyncro_revenue_unit_id: unit.lasyncro_revenue_unit_id, refunded_quantity: 1, refunded_amount: null,
        return_job_id: job.return_job_id, source: 'scan_intake_manual',
      });
    });
    await refuses(o, 'refunds', 'MANUAL_RETURN_LINE_EXISTS');
  });

  it('refuses while the refunded line is duplicated', async () => {
    const { o, state } = await duplicated();
    const refund = await lost(o);
    shopifyHas(mockShopify, o, refund.state(state));
    await refuses(o, 'refunds', 'LINE_DUPLICATED');
  });
});

describe('tenant isolation and candidate discovery', () => {
  it('another shop\'s order cannot be planned or repaired', async () => {
    await makeNumeric(foreign);
    shopifyHas(mockShopify, foreign, placed(foreign));
    await expect(dryRun(foreign, 'lines', base.shopId)).rejects.toThrow('LINE_IDENTITY_REPAIR_ORDER_NOT_FOUND');
    const mine = await runShopifyLineIdentityRepair({ shopId: foreign.shopId, scope: 'lines' });
    expect(mine.orders.map((x) => x.externalOrderId)).toEqual([foreign.externalOrderId]);
    expect((await lines(foreign))[0][1]).toBe(numeric(foreign));
  });

  it('execution needs named orders', async () => {
    await expect(runShopifyLineIdentityRepair({ shopId: base.shopId, scope: 'lines', execute: { planDigest: 'x' } }))
      .rejects.toThrow('LINE_IDENTITY_REPAIR_ORDERS_REQUIRED');
  });
});

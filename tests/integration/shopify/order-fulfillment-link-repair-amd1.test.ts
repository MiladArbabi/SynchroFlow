/**
 * AMD-1 (GH-1387) — recovery of Shopify fulfillments recorded without their order line (migration 0285). Real
 * PostgreSQL (disposable synchroflow_test_* only). Orders and fulfillments run through the real ingress and
 * projection; only Shopify Admin GraphQL is replaced, in this process and in the operator command's own process.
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
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import knexLib, { type Knex } from 'knex';
import request from 'supertest';
import db, { withTenant, runWithTenantContext } from '@lasyncro/backend-core/db.js';
import { runShopifyLineIdentityRepair } from 'api-src/services/shopify/shopifyLineIdentityRepair.service';
import { projectDomainEvent } from 'api-src/projection/projection.engine';
import { handleAppUninstalled } from 'api-src/api/shopify/handlers/handleAppUninstalled';
import * as m0285 from '../../../apps/backend/migrations/20270109120000_0285_shopify_fulfillment_link_recovery';
import {
  ago, asPlaced, consume, demand, drain, eventCursor, netRevenue, numericId, physical, pickAndOpenPack, post, refunded, removal, seed,
  shopifyHas, sync, then, sold, type Order, type State,
} from './order-amendment.fixture';
import { app } from '../wms/pick-assign-sf-01.fixture';

jest.setTimeout(300_000);
/** The Shopify Location the fixture warehouse is mapped to; these fulfilments ship from it. */
const LOCATION = 7001;
const ROOT = path.resolve(__dirname, '../../..');
let base: Order;
let foreign: Order;
let owner: Knex;
beforeAll(async () => {
  if (!/^synchroflow_test_[A-Za-z0-9_]+$/.test(process.env.PGDATABASE ?? '')) throw new Error('disposable database required');
  process.env.SHOPIFY_WEBHOOK_SECRET ||= 'amd1-test-webhook-secret';
  process.env.SHOPIFY_API_SECRET ||= 'amd1-test-api-secret';
  owner = knexLib({ client: 'pg', pool: { min: 0, max: 2 }, connection: {
    host: process.env.PGHOST, port: Number(process.env.PGPORT ?? 5432), database: process.env.PGDATABASE,
    user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD,
  } });
  base = await seed(3);
  foreign = await seed(3);
  for (const o of [base, foreign]) {
    await withTenant(o.shopId, (trx) => trx('warehouses').where({ shop_id: o.shopId }).update({ external_location_id: String(LOCATION) }));
  }
});
afterAll(async () => { await owner?.destroy(); await db.destroy(); });
beforeEach(() => mockShopify.mockReset());

const T = <R>(o: Order, fn: (trx: any) => Promise<R>) => withTenant(o.shopId, fn) as Promise<R>;
const order = (quantity = 3) => seed(quantity, base.fx);
const setLineId = (o: Order, id: string | null) => T(o, (trx) => trx('order_line_items')
  .where({ lasyncro_line_item_id: o.lineId }).update({ external_line_item_id: id }));

const fulfillment = (o: Order, id: number, status: string, quantity: number, at: string) =>
  drain(o, async () => expect((await post(o, 'fulfillments/update', {
    id, order_id: Number(o.externalOrderId), status, created_at: at, updated_at: at, location_id: LOCATION,
    line_items: [{ id: Number(o.lineGid.split('/').pop()), quantity, variant_id: null }],
  }, `amd1f-${crypto.randomUUID()}`)).status).toBe(200));

/** A fulfillment received while the stored line ID did not match: the ledger keeps it without a line. */
async function unlinked(quantity = 1, existing?: Order, at = ago(60)) {
  const o = existing ?? await order();
  const fulfillmentId = numericId();
  await setLineId(o, null);
  await fulfillment(o, fulfillmentId, 'success', quantity, at);
  await setLineId(o, o.lineGid);
  shopifyHas(mockShopify, o, asPlaced(o, ago(50), o.quantity - quantity));
  const [row] = await ledger(o);
  expect(row).toMatchObject({ lasyncro_line_item_id: null, external_line_item_id: o.lineGid, quantity });
  return { o, fulfillmentId, ledgerId: row.id as string };
}

const ledger = (o: Order): Promise<any[]> => T(o, (trx) => trx('order_line_shopify_fulfillments')
  .where({ lasyncro_order_id: o.orderId }).orderBy('id').select('*'));
const audit = (o: Order): Promise<any[]> => T(o, (trx) => trx('domain_events')
  .where({ shop_id: o.shopId, event_type: 'orders/canonical_data_repaired' })
  .whereRaw(`event_payload->>'id' = ?`, [o.externalOrderId]).orderBy('id').select('id', 'event_payload'));

/** The fulfillments the repair recorded again for the projection worker (D6). */
const reprojections = (o: Order): Promise<any[]> => T(o, (trx) => trx('domain_events')
  .where({ shop_id: o.shopId, event_type: 'orders/fulfilled' }).where('external_event_id', 'like', 'line_identity_repair:%')
  .whereRaw(`event_payload->>'order_id' = ?`, [o.externalOrderId]).orderBy('id').select('event_payload', 'event_time'));

/** Everything physical, financial or already recorded that linking must leave alone. */
const truth = async (o: Order) => ({
  stock: await physical(o), net: await netRevenue(o),
  rows: await T(o, async (trx) => ({
    lines: await trx('order_line_items').where({ lasyncro_order_id: o.orderId }).select('*'),
    units: await trx('order_revenue_units').where({ lasyncro_order_id: o.orderId }).select('*'),
    status: await trx('order_fulfillment_status').where({ lasyncro_order_id: o.orderId }).select('*'),
    refunds: await trx('refund_executions').where({ lasyncro_order_id: o.orderId }).select('*'),
    jobs: await trx('return_jobs').where({ lasyncro_order_id: o.orderId }).select('*'),
    history: await trx('domain_events').where({ shop_id: o.shopId })
      .whereNot('event_type', 'orders/canonical_data_repaired')
      .whereNot('external_event_id', 'like', 'line_identity_repair:%').orderBy('id').select('id', 'event_type', 'event_payload'),
  })),
});
const removed = (o: Order) => T(o, (trx) => trx('inventory_movements')
  .where({ shop_id: o.shopId, movement_type: 'fulfillment_removal' })).then((rows: any[]) => rows.length);

const dryRun = (o: Order, shopId = o.shopId) =>
  runShopifyLineIdentityRepair({ shopId, scope: 'fulfillments', externalOrderIds: [o.externalOrderId] });
const execute = (o: Order, planDigest: string) => runShopifyLineIdentityRepair({
  shopId: o.shopId, scope: 'fulfillments', externalOrderIds: [o.externalOrderId], execute: { planDigest },
});
async function repaired(o: Order) {
  const plan = await dryRun(o);
  expect(plan.orders.map((x) => x.blockers)).toEqual([[]]);
  return execute(o, plan.planDigest);
}
async function refuses(o: Order, blocker: string) {
  const before = { ledger: await ledger(o), truth: await truth(o) };
  const plan = await dryRun(o);
  expect(plan.orders[0].blockers).toEqual([expect.stringContaining(blocker)]);
  await expect(execute(o, plan.planDigest)).rejects.toThrow('LINE_IDENTITY_REPAIR_BLOCKED');
  expect({ ledger: await ledger(o), truth: await truth(o) }).toEqual(before);
  expect(await audit(o)).toEqual([]);
}

describe('permitted recovery', () => {
  it('a dry run writes nothing; execution sets only the link, once, and records it', async () => {
    const { o, ledgerId, fulfillmentId } = await unlinked();
    const before = { ledger: await ledger(o), truth: await truth(o) };

    const plan = await dryRun(o);
    expect(plan).toMatchObject({ mode: 'dry-run', orders: [{ blockers: [], actions: [{
      kind: 'link_fulfillment', ledgerId, lineItemId: o.lineId, shopifyFulfillmentId: String(fulfillmentId),
      externalLineItemId: o.lineGid, quantity: 1, status: 'success' }] }] });
    expect({ ledger: await ledger(o), truth: await truth(o) }).toEqual(before);
    expect(await audit(o)).toEqual([]);

    expect(await execute(o, plan.planDigest)).toMatchObject({ mode: 'executed', repairedOrders: [o.externalOrderId] });
    const [row] = await ledger(o);
    expect(await ledger(o)).toEqual([{ ...before.ledger[0], lasyncro_line_item_id: o.lineId, updated_at: row.updated_at }]);
    expect(await truth(o)).toEqual(before.truth);
    const events = await audit(o);
    expect(events).toMatchObject([{ event_payload: { repair: 'GH-1387:fulfillments', plan_digest: plan.planDigest,
      actions: plan.orders[0].actions } }]);
    const source = await T(o, (trx) => trx('domain_events').where({ id: before.ledger[0].source_domain_event_id }).first('event_time'));
    expect(await reprojections(o)).toMatchObject([{ event_time: source.event_time,
      event_payload: { id: fulfillmentId, order_id: o.externalOrderId, status: 'success', line_items: [{ quantity: 1 }] } }]);

    // Replay of the command, and the audit event's own consumer, change nothing more.
    expect(await execute(o, plan.planDigest)).toMatchObject({ repairedOrders: [], alreadyClean: [o.externalOrderId] });
    await runWithTenantContext(o.shopId, () => projectDomainEvent(Number(events[0].id)));
    expect(await ledger(o)).toEqual([row]);
    expect(await truth(o)).toEqual(before.truth);
    expect(await audit(o)).toHaveLength(1);
    expect(await reprojections(o)).toHaveLength(1);
  });

  it('two concurrent executions of one plan link it once', async () => {
    const { o } = await unlinked();
    const before = await truth(o);
    const { planDigest } = await dryRun(o);
    const results = await Promise.all([execute(o, planDigest), execute(o, planDigest)]);
    expect(results.flatMap((r) => r.repairedOrders)).toEqual([o.externalOrderId]);
    expect((await ledger(o)).map((r) => r.lasyncro_line_item_id)).toEqual([o.lineId]);
    expect(await truth(o)).toEqual(before);
    expect(await audit(o)).toHaveLength(1);
    expect(await reprojections(o)).toHaveLength(1);
  });

  it('links a line still stored with its numeric ID, and finds the order without being told', async () => {
    const { o } = await unlinked();
    await setLineId(o, o.lineGid.split('/').pop()!);
    const found = await runShopifyLineIdentityRepair({ shopId: o.shopId, scope: 'fulfillments' });
    expect(found.orders.map((x) => x.externalOrderId)).toContain(o.externalOrderId);
    await repaired(o);
    expect((await ledger(o))[0].lasyncro_line_item_id).toBe(o.lineId);
  });

  it('corrects the demand of an edited order, which is read from the ledger', async () => {
    const o = await order();
    const state: State = then(asPlaced(o, ago(300)), ago(200), { reason: 'ORDER_EDIT', sales: [sold(o.lineGid, 1)] });
    state.lines = [{ gid: o.lineGid, quantity: 4 }];
    await drain(o, async () => expect(await sync(mockShopify, o, state)).toBe(200));
    await unlinked(1, o);
    shopifyHas(mockShopify, o, state);
    const before = await truth(o);
    expect(await demand(o)).toBe(4);
    await repaired(o);
    expect(await demand(o)).toBe(3);
    expect(await truth(o)).toEqual(before);
  });
});

describe('Shopify events after recovery', () => {
  it('a cancellation reaches the linked row: demand returns, and nothing is removed or restocked', async () => {
    const { o, fulfillmentId } = await unlinked();
    await repaired(o);
    const before = await truth(o);
    await fulfillment(o, fulfillmentId, 'cancelled', 1, ago(5));
    const after = await truth(o);
    expect(await ledger(o)).toMatchObject([{ lasyncro_line_item_id: o.lineId, fulfillment_status: 'cancelled', quantity: 1 }]);
    expect({ demand: await demand(o), stock: after.stock, net: after.net })
      .toEqual({ demand: 3, stock: before.stock, net: before.net });
  });

  it('the next event of that fulfillment removes its unit exactly once; cancelling then flags it, never restocks', async () => {
    const { o, fulfillmentId } = await unlinked();
    await repaired(o);
    const start = { removals: await removed(o), net: await netRevenue(o) };
    // Stock can only explain a removal that happened after it arrived, so these events are current.
    await fulfillment(o, fulfillmentId, 'success', 1, ago(0));
    await fulfillment(o, fulfillmentId, 'success', 1, ago(0));
    expect({ removals: await removed(o), net: await netRevenue(o), demand: await demand(o), rows: (await ledger(o)).length })
      .toEqual({ removals: start.removals + 1, net: start.net, demand: 2, rows: 1 });
    expect((await truth(o)).rows.status).toMatchObject([{ status: 'partially_fulfilled' }]);
    await fulfillment(o, fulfillmentId, 'cancelled', 1, ago(0));
    expect({ removals: await removed(o), demand: await demand(o) }).toEqual({ removals: start.removals + 1, demand: 3 });
    const conflicts = await T(o, (trx) => trx('inventory_reconciliation_conflicts')
      .where({ lasyncro_line_item_id: o.lineId }).pluck('conflict_type'));
    expect(conflicts).toEqual(['fulfillment_cancelled_after_removal']);
  });
});

/**
 * Convergence without waiting for Shopify: the fulfillment's own recorded event, projected again by the existing
 * engine after the link exists. Its time is the fulfillment's, so stock is taken as of then.
 */
describe('replaying the recorded event after recovery', () => {
  const replay = (o: Order, eventId: unknown) => runWithTenantContext(o.shopId, () => projectDomainEvent(Number(eventId)));
  const sources = async (o: Order) => (await ledger(o)).map((r) => r.source_domain_event_id);
  const state = async (o: Order) => {
    const now = await truth(o);
    return {
      onHand: now.stock.truth.reduce((n: number, r: any) => n + Number(r.on_hand_quantity), 0),
      reserved: now.stock.truth.reduce((n: number, r: any) => n + Number(r.reserved_quantity), 0),
      removals: await removed(o), demand: await demand(o), net: now.net, rows: (await ledger(o)).length,
      status: now.rows.status[0]?.status, fulfilled: now.rows.units.map((u: any) => Number(u.fulfilled_quantity)),
    };
  };
  const conflicts = (o: Order) => T(o, (trx) => trx('inventory_reconciliation_conflicts')
    .where({ lasyncro_line_item_id: o.lineId }).pluck('conflict_type'));

  it('before the link it changes nothing; after it, stock, demand and status converge once, however often it runs', async () => {
    const { o } = await unlinked(1, undefined, ago(0));
    const start = await state(o);
    const [event] = await sources(o);
    await replay(o, event);
    expect(await state(o)).toEqual(start);

    await repaired(o);
    await replay(o, event);
    const converged = { ...start, onHand: start.onHand - 1, removals: start.removals + 1, demand: 2,
      status: 'partially_fulfilled', fulfilled: [1] };
    expect(await state(o)).toEqual(converged);
    await replay(o, event);
    await Promise.all([replay(o, event), replay(o, event)]);
    expect(await state(o)).toEqual(converged);
    expect(await conflicts(o)).toEqual([]);
  });

  it('two fulfillments complete the order, and Shopify repeating one later removes nothing more', async () => {
    const o = await order();
    const first = await unlinked(1, o, ago(0));
    await setLineId(o, null);
    await fulfillment(o, numericId(), 'success', 2, ago(0));
    await setLineId(o, o.lineGid);
    shopifyHas(mockShopify, o, asPlaced(o, ago(0), 0));
    const start = await state(o);
    await repaired(o);
    for (const event of await sources(o)) await replay(o, event);
    const done = await state(o);
    expect(done).toEqual({ ...start, onHand: start.onHand - 3, removals: done.removals, demand: 0, status: 'fulfilled', fulfilled: [3] });
    await fulfillment(o, first.fulfillmentId, 'success', 1, ago(0));
    expect(await state(o)).toEqual(done);
  });

  it('racing the live event of the same fulfillment removes its unit once', async () => {
    const { o, fulfillmentId } = await unlinked(1, undefined, ago(0));
    const [event] = await sources(o);
    await repaired(o);
    const start = await state(o);
    await Promise.all([replay(o, event), fulfillment(o, fulfillmentId, 'success', 1, ago(0)), replay(o, event)]);
    expect(await state(o)).toMatchObject({ onHand: start.onHand - 1, removals: start.removals + 1, demand: 2 });
  });

  it('a fulfillment cancelled meanwhile removes nothing, even when its older success event is replayed', async () => {
    const { o, fulfillmentId } = await unlinked(1, undefined, ago(2));
    const [success] = await sources(o);
    await setLineId(o, null);
    await fulfillment(o, fulfillmentId, 'cancelled', 1, ago(0));
    await setLineId(o, o.lineGid);
    shopifyHas(mockShopify, o, asPlaced(o, ago(0)));
    const start = await state(o);
    await repaired(o);
    await replay(o, (await sources(o))[0]);
    await replay(o, success);
    expect(await state(o)).toEqual(start);
    expect(await ledger(o)).toMatchObject([{ fulfillment_status: 'cancelled', lasyncro_line_item_id: o.lineId }]);
  });

  it('units the warehouse already picked are not removed again; reserved ones are released and removed once', async () => {
    const picked = await order();
    await pickAndOpenPack(picked);
    const reserved = await order();
    const release = await request(app).post('/api/v1/wms/batch/release')
      .set({ Authorization: `Bearer ${reserved.fx.shop.ownerToken}` }).send({ priority_order_ids: [reserved.orderId], exclusive: true });
    expect(release.body.pick_batch_id).toEqual(expect.any(String));
    for (const [o, taken] of [[picked, 0], [reserved, 3]] as Array<[Order, number]>) {
      await unlinked(3, o, ago(0));
      const start = await state(o);
      await repaired(o);
      for (const _ of [1, 2]) await replay(o, (await sources(o))[0]);
      const after = await state(o);
      expect(after).toEqual({ ...start, onHand: start.onHand - taken, reserved: start.reserved - taken,
        removals: start.removals + (taken ? 1 : 0), demand: 0, status: 'fulfilled', fulfilled: [3] });
      expect(await conflicts(o)).toEqual([]);
    }
  });

  it('a fulfillment older than any stock it could have come from is flagged, never guessed', async () => {
    const { o } = await unlinked(1, undefined, ago(86_400));
    const start = await state(o);
    await repaired(o);
    for (const _ of [1, 2]) await replay(o, (await sources(o))[0]);
    expect(await state(o)).toEqual({ ...start, demand: 2, status: 'partially_fulfilled', fulfilled: [1] });
    expect(await conflicts(o)).toHaveLength(1);
  });
});

describe('refusals', () => {
  it('refuses when no line, or more than one line, carries the Shopify line ID', async () => {
    const { o } = await unlinked();
    await setLineId(o, `gid://shopify/LineItem/${numericId()}`);
    await refuses(o, 'FULFILLMENT_LINE_NOT_FOUND');

    await setLineId(o, o.lineGid);
    await T(o, async (trx) => {
      const row = await trx('order_line_items').where({ lasyncro_line_item_id: o.lineId }).first('*');
      await trx('order_line_items').insert({ ...row, lasyncro_line_item_id: crypto.randomUUID(),
        external_line_item_id: o.lineGid.split('/').pop() });
    });
    await refuses(o, 'FULFILLMENT_LINE_AMBIGUOUS');
  });

  it('refuses a line Shopify does not show on the order, or more units than Shopify sold', async () => {
    const { o } = await unlinked(2);
    const state = asPlaced(o, ago(50));
    shopifyHas(mockShopify, o, { ...state, lines: [{ gid: `${o.lineGid}7`, quantity: 3 }] });
    await refuses(o, 'FULFILLMENT_LINE_NOT_IN_SHOPIFY');
    shopifyHas(mockShopify, o, { ...state, lines: [{ gid: o.lineGid, quantity: 1 }] });
    await refuses(o, 'FULFILLMENT_EXCEEDS_SHOPIFY');
  });

  it('refuses without Shopify evidence, without this plan, and for another shop', async () => {
    const { o } = await unlinked();
    await expect(execute(o, 'not-the-plan')).rejects.toThrow('LINE_IDENTITY_REPAIR_PLAN_CHANGED');
    await expect(dryRun(o, foreign.shopId)).rejects.toThrow('LINE_IDENTITY_REPAIR_ORDER_NOT_FOUND');
    mockShopify.mockResolvedValue({ data: { order: null } });
    await refuses(o, 'SHOPIFY_EVIDENCE_UNAVAILABLE');
  });
});

describe('database boundary (0285)', () => {
  type Claim = { ledgerId?: string; lineId?: string; externalOrderId?: string; repair?: string; digest?: string };
  /** The audit event the repair writes, with one part optionally wrong. */
  const authorize = async (trx: any, o: Order, ledgerId: string, claim: Claim = {}) => {
    const digest = claim.digest ?? crypto.randomBytes(32).toString('hex');
    const id = claim.externalOrderId ?? o.externalOrderId;
    const [event] = await trx('domain_events').insert({
      shop_id: o.shopId, event_type: 'orders/canonical_data_repaired', event_version: 1, event_time: new Date(),
      external_event_id: `line_identity_repair:fulfillments:${id}:${digest}`,
      event_payload: { id, repair: claim.repair ?? 'GH-1387:fulfillments', plan_digest: digest,
        actions: [{ kind: 'link_fulfillment', ledgerId: claim.ledgerId ?? ledgerId, lineItemId: claim.lineId ?? o.lineId }] },
    }).returning('id');
    return event.id;
  };
  const link = (trx: any, ledgerId: string, lineId: string, eventId: unknown) =>
    trx.raw('SELECT public.link_unmapped_shopify_fulfillment(?, ?, ?)', [ledgerId, lineId, eventId]);

  it('the runtime role cannot set a link itself, nor through the function without a matching repair record', async () => {
    const { o, ledgerId } = await unlinked();
    const other = await order();
    await expect(T(o, async (trx) => {
      await trx.raw(`SET LOCAL synchroflow.projection = 'true'`);
      await trx('order_line_shopify_fulfillments').where({ id: ledgerId }).update({ lasyncro_line_item_id: o.lineId });
    })).rejects.toThrow(/permission denied/);

    const denied = 'FULFILLMENT_LINK_NOT_AUTHORIZED';
    await expect(T(o, (trx) => link(trx, ledgerId, o.lineId, null))).rejects.toThrow(denied);
    for (const claim of [
      { ledgerId: crypto.randomUUID() }, { lineId: other.lineId }, { externalOrderId: other.externalOrderId },
      { repair: 'GH-1387:lines' }, { digest: 'short' },
    ] as Claim[]) {
      await expect(T(o, async (trx) => link(trx, ledgerId, o.lineId, await authorize(trx, o, ledgerId, claim))))
        .rejects.toThrow(denied);
    }
    // A repair record from an earlier transaction authorizes nothing later.
    const old = await T(o, (trx) => authorize(trx, o, ledgerId));
    await expect(T(o, (trx) => link(trx, ledgerId, o.lineId, old))).rejects.toThrow(denied);
    expect((await ledger(o))[0].lasyncro_line_item_id).toBeNull();
  });

  it('rejects another order\'s line, another shop\'s line or row, a wrong ID and an ambiguous line', async () => {
    const { o, ledgerId } = await unlinked();
    const attempt = (lineId: string) => T(o, async (trx) =>
      link(trx, ledgerId, lineId, await authorize(trx, o, ledgerId, { lineId })));
    const other = await order();
    await expect(attempt(other.lineId)).rejects.toThrow('FULFILLMENT_LINK_LINE_MISMATCH');
    await expect(attempt(foreign.lineId)).rejects.toThrow('FULFILLMENT_LINK_LINE_MISMATCH');
    await expect(T(foreign, async (trx) => link(trx, ledgerId, foreign.lineId, await authorize(trx, foreign, ledgerId))))
      .rejects.toThrow('FULFILLMENT_LINK_NOT_FOUND');
    await expect((db as any).transaction((trx: any) => trx.raw(`SELECT set_config('app.current_tenant', '', true)`)
      .then(() => link(trx, ledgerId, o.lineId, 1)))).rejects.toThrow('FULFILLMENT_LINK_TENANT_REQUIRED');

    await setLineId(o, `${o.lineGid}5`);
    await expect(attempt(o.lineId)).rejects.toThrow('FULFILLMENT_LINK_LINE_MISMATCH');
    await setLineId(o, o.lineGid);
    await T(o, async (trx) => {
      const row = await trx('order_line_items').where({ lasyncro_line_item_id: o.lineId }).first('*');
      await trx('order_line_items').insert({ ...row, lasyncro_line_item_id: crypto.randomUUID(),
        external_line_item_id: o.lineGid.split('/').pop() });
    });
    await expect(attempt(o.lineId)).rejects.toThrow('FULFILLMENT_LINK_LINE_MISMATCH');
    expect((await ledger(o))[0].lasyncro_line_item_id).toBeNull();
  });

  it('an existing link stays immutable for every role, and the table owner cannot skip the line checks', async () => {
    const { o, ledgerId } = await unlinked();
    const other = await order();
    const asOwner = (values: Record<string, unknown>, projection = 'true') => owner.transaction(async (trx) => {
      await trx.raw(`SELECT set_config('app.current_tenant', ?, true), set_config('synchroflow.projection', ?, true)`,
        [String(o.shopId), projection]);
      await trx('order_line_shopify_fulfillments').where({ id: ledgerId }).update(values);
    });
    await expect(asOwner({ lasyncro_line_item_id: other.lineId })).rejects.toThrow('FULFILLMENT_LINK_LINE_MISMATCH');
    await expect(asOwner({ lasyncro_line_item_id: o.lineId, quantity: 9 })).rejects.toThrow('identity is immutable');
    await expect(asOwner({ lasyncro_line_item_id: o.lineId }, '')).rejects.toThrow('PROJECTION_WRITE_VIOLATION');

    await repaired(o);
    const [linked] = await ledger(o);
    const variants = await T(o, async (trx) => {
      const row = await trx('order_line_items').where({ lasyncro_line_item_id: o.lineId }).first('*');
      const id = crypto.randomUUID();
      await trx('order_line_items').insert({ ...row, lasyncro_line_item_id: id, external_line_item_id: `${o.lineGid}4` });
      return [null, id, other.lineId];
    });
    for (const target of variants) {
      await expect(asOwner({ lasyncro_line_item_id: target })).rejects.toThrow('identity is immutable');
    }
    for (const column of ['external_line_item_id', 'shopify_fulfillment_id']) {
      await expect(asOwner({ [column]: 'x' })).rejects.toThrow('identity is immutable');
    }
    await expect(T(o, async (trx) => link(trx, ledgerId, o.lineId, await authorize(trx, o, ledgerId))))
      .rejects.toThrow('FULFILLMENT_LINK_ALREADY_SET');
    expect(await ledger(o)).toEqual([linked]);
  });

  it('a successful call leaves the projection guard closed for the caller', async () => {
    const { o, ledgerId } = await unlinked();
    await expect(T(o, async (trx) => {
      await link(trx, ledgerId, o.lineId, await authorize(trx, o, ledgerId));
      await trx('order_line_shopify_fulfillments').where({ id: ledgerId }).update({ quantity: 2 });
    })).rejects.toThrow('PROJECTION_WRITE_VIOLATION');
    expect((await ledger(o))[0].lasyncro_line_item_id).toBeNull();
  });

  it('works, and stays inside the tenant, when the table owner is an ordinary role under row security', async () => {
    const { o, ledgerId } = await unlinked();
    const done = new Error('rollback-owner');
    await owner.transaction(async (trx) => {
      const role = `amd1_owner_${crypto.randomBytes(4).toString('hex')}`;
      await trx.raw(`CREATE ROLE ${role} NOSUPERUSER NOBYPASSRLS; GRANT USAGE, CREATE ON SCHEMA public TO ${role};
        GRANT SELECT, UPDATE ON ALL TABLES IN SCHEMA public TO ${role};
        ALTER TABLE order_line_shopify_fulfillments OWNER TO ${role};
        ALTER FUNCTION public.link_unmapped_shopify_fulfillment(uuid, uuid, bigint) OWNER TO ${role};
        SET LOCAL ROLE sf_app`);
      const as = (shopId: number) => trx.raw(`SELECT set_config('app.current_tenant', ?, true)`, [String(shopId)]);
      await as(o.shopId);
      await link(trx, ledgerId, o.lineId, await authorize(trx, o, ledgerId));
      expect(await trx('order_line_shopify_fulfillments').where({ id: ledgerId }).first('lasyncro_line_item_id'))
        .toEqual({ lasyncro_line_item_id: o.lineId });
      await as(foreign.shopId);
      await expect(link(trx, ledgerId, o.lineId, 1)).rejects.toThrow('FULFILLMENT_LINK_NOT_FOUND');
      throw done;
    }).catch((e) => { if (e !== done) throw e; });
  });

  const catalog = async (trx: Knex | Knex.Transaction) => {
    const { rows: [state] } = await trx.raw(`
      SELECT (SELECT prosrc FROM pg_proc WHERE proname = 'guard_order_line_shopify_fulfillments') AS guard,
             (SELECT jsonb_build_object('definer', p.prosecdef, 'config', p.proconfig, 'acl', p.proacl::text[],
                       'ownedByTableOwner', p.proowner = c.relowner, 'owner', pg_get_userbyid(p.proowner))
                FROM pg_proc p, pg_class c
               WHERE p.proname = 'link_unmapped_shopify_fulfillment' AND c.oid = 'order_line_shopify_fulfillments'::regclass) AS link,
             has_column_privilege('sf_app', 'order_line_shopify_fulfillments', 'lasyncro_line_item_id', 'UPDATE') AS "canUpdate",
             (SELECT jsonb_agg(tgname ORDER BY tgname) FROM pg_trigger
               WHERE tgrelid = 'order_line_shopify_fulfillments'::regclass AND NOT tgisinternal) AS triggers,
             (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'order_line_shopify_fulfillments'::regclass) AS rls`);
    return state;
  };

  it('installs one owner-run function that only sf_app may call; DOWN restores the deployed guard and UP returns', async () => {
    const head = await catalog(owner);
    expect(head).toMatchObject({ canUpdate: false, rls: true, link: {
      definer: true, config: ['search_path=pg_catalog, public'], ownedByTableOwner: true } });
    expect(head.link.acl.map((x: string) => x.split('=')[0]).sort()).toEqual([head.link.owner, 'sf_app'].sort());

    const { ledgerId, o } = await unlinked();
    const source0238 = fs.readFileSync(path.join(ROOT,
      'apps/backend/migrations/20261128120000_0238_order_line_shopify_fulfillments.ts'), 'utf8');
    // Deployed before 0285: the 0238 guard with the erasure exception 0266 put first in every delete guard.
    const { rows: exceptions } = await owner.raw(`
      SELECT DISTINCT substring(prosrc FROM '/\\* PRIVACY_SHOP_ERASURE_BEGIN.*PRIVACY_SHOP_ERASURE_END \\*/') AS block
        FROM pg_proc WHERE proname <> 'guard_order_line_shopify_fulfillments' AND position('PRIVACY_SHOP_ERASURE_BEGIN' in prosrc) > 0`);
    expect(exceptions).toHaveLength(1);
    const [, body0238] = /FUNCTION guard_order_line_shopify_fulfillments\(\)[^$]*\$\$([^$]*)\$\$/.exec(source0238)!;
    const opening = `BEGIN\n${exceptions[0].block}\n      IF TG_OP = 'DELETE' THEN`;
    const deployed = body0238.replace(/BEGIN\n      IF TG_OP = 'DELETE' THEN/, () => opening);
    const done = new Error('rollback-0285');
    await owner.transaction(async (trx) => {
      await m0285.down(trx);
      const down = await catalog(trx);
      expect(down).toMatchObject({ link: null, canUpdate: false, rls: true, triggers: head.triggers });
      expect(down.guard).toBe(deployed);
      await trx.raw(`SELECT set_config('app.current_tenant', ?, true), set_config('synchroflow.projection', 'true', true)`,
        [String(o.shopId)]);
      await expect(trx.transaction((inner) => inner('order_line_shopify_fulfillments').where({ id: ledgerId })
        .update({ lasyncro_line_item_id: o.lineId }))).rejects.toThrow('identity is immutable');
      await m0285.up(trx);
      expect(await catalog(trx)).toEqual(head);
      throw done;
    }).catch((e) => { if (e !== done) throw e; });
  });
});

describe('deletion and shop erasure (0266 exception in the 0285 guard)', () => {
  it('no role can delete a fulfillment outside an erasure of its own shop', async () => {
    const { o, ledgerId } = await unlinked();
    const neighbour = await unlinked(1, await seed(3, foreign.fx));
    const before = [await ledger(o), await ledger(neighbour.o)];
    const table = 'order_line_shopify_fulfillments';

    // The runtime role has no privilege to delete here.
    await expect(T(o, async (trx) => {
      await trx.raw(`SELECT set_config('sf.privacy_shop_erasure', ?, true), set_config('synchroflow.projection', 'true', true)`, [String(o.shopId)]);
      await trx(table).where({ id: ledgerId }).delete();
    })).rejects.toThrow(/permission denied/);

    // The table owner: refused plainly, with only the setting, and inside another shop's erasure.
    const asOwner = (flag: number | null, session: number | null, work: (trx: Knex.Transaction) => Promise<unknown>) =>
      owner.transaction(async (trx) => {
        await trx.raw(`SELECT set_config('app.current_tenant', ?, true), set_config('synchroflow.projection', 'true', true),
          set_config('sf.privacy_shop_erasure', ?, true)`, [String(o.shopId), flag === null ? '' : String(flag)]);
        if (session !== null) {
          await trx.raw('INSERT INTO shopify_privacy_erasure_sessions (txid, erasing_tenant) VALUES (txid_current(), ?)', [session]);
        }
        await work(trx);
      });
    const remove = (trx: Knex.Transaction) => trx(table).where({ id: ledgerId }).delete();
    const other = foreign.shopId;
    for (const [flag, session] of [[null, null], [o.shopId, null], [other, other], [o.shopId, other], [null, o.shopId]] as const) {
      await expect(asOwner(flag, session, remove)).rejects.toThrow('rows cannot be deleted');
    }
    // Erasure admits deletion only: identity and the line checks hold even inside this shop's own erasure.
    for (const [values, refusal] of [
      [{ external_line_item_id: 'x' }, 'identity is immutable'], [{ shop_id: other }, 'identity is immutable'],
      [{ lasyncro_line_item_id: neighbour.o.lineId }, 'FULFILLMENT_LINK_LINE_MISMATCH'],
    ] as const) {
      await expect(asOwner(o.shopId, o.shopId, (trx) => trx(table).where({ id: ledgerId }).update(values))).rejects.toThrow(refusal);
    }
    // An erasure of this shop does not reach the neighbour's row, even in one statement.
    await expect(asOwner(o.shopId, o.shopId, (trx) => trx(table).whereIn('id', [ledgerId, neighbour.ledgerId]).delete()))
      .rejects.toThrow('rows cannot be deleted');
    expect([await ledger(o), await ledger(neighbour.o)]).toEqual(before);
  });

  it('a verified shop/redact erases a shop with linked and unlinked fulfillments, and only that shop', async () => {
    const first = await seed(3);
    const { o: linked } = await unlinked(1, first);
    await repaired(linked);
    await unlinked(1, await seed(3, first.fx));
    const { o: kept } = await unlinked(1, await seed(3, foreign.fx));
    const keptBefore = { ledger: await ledger(kept), truth: await truth(kept) };
    const tables = ['order_line_shopify_fulfillments', 'orders', 'products', 'variants'];
    const left = () => Promise.all(tables.map(async (table) =>
      Number((await owner(table).where({ shop_id: first.shopId }).count('* as c').first())!.c)));
    const before = await left();
    expect(before[0]).toBe(2);
    expect(before.every((n) => n > 0)).toBe(true);

    await T(first, (trx) => handleAppUninstalled(first.shopId, trx));
    const payload = JSON.stringify({ shop_id: 1, shop_domain: first.domain });
    const res = await request(app).post('/api/v1/shopify/webhooks')
      .set('Content-Type', 'application/json').set('X-Shopify-Topic', 'shop/redact').set('X-Shopify-Shop-Domain', first.domain)
      .set('X-Shopify-Webhook-Id', crypto.randomUUID()).set('X-Shopify-Triggered-At', new Date().toISOString())
      .set('X-Shopify-Hmac-Sha256', crypto.createHmac('sha256', process.env.SHOPIFY_WEBHOOK_SECRET!).update(payload).digest('base64'))
      .send(payload);
    expect(res.status).toBe(200);

    // The database erasure finished: the executor recounts every table in scope and reports any row left as RESIDUAL.
    const receipt = await owner('shopify_privacy_requests').where({ shop_id: first.shopId, topic: 'shop/redact' }).first();
    expect(receipt).toMatchObject({ error_code: 'EXTERNAL_ERASURE_OUTSTANDING', db_redacted_at: expect.any(Date) });
    expect(await left()).toEqual([0, 0, 0, 0]);
    const { evidence } = await owner('shopify_privacy_shop_erasures').where({ shop_id: first.shopId }).first();
    expect(evidence.deleted_rows.order_line_shopify_fulfillments).toBe(2);
    expect(await owner('shopify_privacy_erasure_sessions').select('*')).toEqual([]);
    expect({ ledger: await ledger(kept), truth: await truth(kept) }).toEqual(keptBefore);
  });
});

describe('the operator command, run as its own process', () => {
  let dir: string;
  beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amd1-command-')); });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  /** `npm run repair:shopify-line-identity`, with Shopify's HTTP boundary answered from a file. */
  async function command(o: Order, state: State, ...args: string[]) {
    const answers = jest.fn();
    shopifyHas(answers, o, state);
    const id = `gid://shopify/Order/${o.externalOrderId}`;
    const recorded = {
      snapshot: await answers('getOrderSnapshot', { variables: { id } }),
      agreements: await Promise.all(state.agreements.map((_, i) =>
        answers('getOrderAgreementPage', { variables: { id, agreementCursor: i ? `a${i - 1}` : null } }))),
    };
    const file = path.join(dir, `${crypto.randomUUID()}.cjs`);
    fs.writeFileSync(file, `
      const recorded = ${JSON.stringify(recorded)};
      globalThis.fetch = async (url, init) => {
        const { query, variables = {} } = JSON.parse(init.body);
        if (!/^https:\\/\\/[^/]+\\/admin\\/api\\/[^/]+\\/graphql\\.json$/.test(String(url)) || /\\bmutation\\b/.test(query)) throw new Error('UNEXPECTED_REQUEST');
        const cursor = variables.agreementCursor;
        const body = query.includes('getOrderSnapshot') ? recorded.snapshot
          : recorded.agreements[cursor == null ? 0 : Number(String(cursor).slice(1)) + 1];
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      };`);
    return new Promise<{ code: number | null; out: string; err: string; digest?: string }>((resolve, reject) => {
      const child = spawn('npm', ['run', '--silent', 'repair:shopify-line-identity', '-w', 'apps/backend', '--',
        `--shop-id=${o.shopId}`, ...args],
      { cwd: ROOT, env: { ...process.env, NODE_OPTIONS: `--require=${file}` } });
      let out = ''; let err = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { err += d; });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, out, err, digest: /^PLAN_DIGEST=([0-9a-f]{64})$/m.exec(out)?.[1] }));
    });
  }

  it('fulfillments: dry run, refused execution, execution, replay, then a cancellation', async () => {
    const { o, fulfillmentId, ledgerId } = await unlinked();
    const state = asPlaced(o, ago(50), 2);
    const before = { ledger: await ledger(o), truth: await truth(o) };
    const named = ['--scope=fulfillments', `--order-ids=${o.externalOrderId}`];

    const dry = await command(o, state, ...named);
    expect({ code: dry.code, err: dry.code ? dry.err : '' }).toEqual({ code: 0, err: '' });
    expect(dry.out).toContain('LINE_IDENTITY_REPAIR_MODE=dry-run');
    expect(dry.out).toContain(ledgerId);
    expect(dry.digest).toBeDefined();

    // Each missing or wrong authorization stops it.
    const [unconfirmed, wrongPlan, wrongShop] = await Promise.all([
      command(o, state, ...named, '--apply', `--plan=${dry.digest}`),
      command(o, state, ...named, '--apply', `--plan=${'0'.repeat(64)}`, '--confirm=GH-1387'),
      command({ ...o, shopId: foreign.shopId }, state, ...named, '--apply', `--plan=${dry.digest}`, '--confirm=GH-1387'),
    ]);
    expect([unconfirmed, wrongPlan, wrongShop].map((r) => r.code === 0)).toEqual([false, false, false]);
    expect(unconfirmed.err).toContain('LINE_IDENTITY_REPAIR_APPLY_REQUIRES');
    expect(wrongPlan.err).toContain('LINE_IDENTITY_REPAIR_PLAN_CHANGED');
    expect(wrongShop.err).toContain('LINE_IDENTITY_REPAIR_ORDER_NOT_FOUND');
    expect({ ledger: await ledger(o), truth: await truth(o) }).toEqual(before);

    // Two operators at once, then once more.
    const apply = () => command(o, state, ...named, '--apply', `--plan=${dry.digest}`, '--confirm=GH-1387');
    const both = await Promise.all([apply(), apply()]);
    expect(both.map((r) => [r.code, r.code ? r.err : ''])).toEqual([[0, ''], [0, '']]);
    const again = await apply();
    expect(again.out).toContain('LINE_IDENTITY_REPAIR_MODE=executed');
    expect(JSON.parse(again.out.slice(again.out.indexOf('{'), again.out.indexOf('\n}') + 2)))
      .toMatchObject({ repairedOrders: [], alreadyClean: [o.externalOrderId] });

    const [row] = await ledger(o);
    expect(await ledger(o)).toEqual([{ ...before.ledger[0], lasyncro_line_item_id: o.lineId, updated_at: row.updated_at }]);
    expect(await truth(o)).toEqual(before.truth);
    expect(await audit(o)).toHaveLength(1);
    for (const run of [dry, wrongPlan, ...both, again]) expect(run.out + run.err).not.toMatch(/oar-access|oar-refresh|postgres(ql)?:\/\//);

    const cursor = await eventCursor(o);
    await fulfillment(o, fulfillmentId, 'cancelled', 1, ago(5));
    await consume(o, cursor);
    expect(await ledger(o)).toMatchObject([{ id: ledgerId, lasyncro_line_item_id: o.lineId, fulfillment_status: 'cancelled' }]);
    expect((await truth(o)).stock).toEqual(before.truth.stock);
  });

  it('lines: dry run and execution', async () => {
    const o = await order();
    await setLineId(o, o.lineGid.split('/').pop()!);
    const before = await truth(o);
    const state = asPlaced(o, ago(50));
    const named = ['--scope=lines', `--order-ids=${o.externalOrderId}`];
    const dry = await command(o, state, ...named);
    expect({ code: dry.code, err: dry.code ? dry.err : '' }).toEqual({ code: 0, err: '' });
    expect(await truth(o)).toEqual(before);
    const done = await command(o, state, ...named, '--apply', `--plan=${dry.digest}`, '--confirm=GH-1387');
    expect({ code: done.code, err: done.code ? done.err : '' }).toEqual({ code: 0, err: '' });
    const after = await truth(o);
    expect(after.rows.lines).toMatchObject([{ lasyncro_line_item_id: o.lineId, external_line_item_id: o.lineGid, quantity: 3 }]);
    expect({ stock: after.stock, net: after.net, units: after.rows.units })
      .toEqual({ stock: before.stock, net: before.net, units: before.rows.units });
  });

  it('refunds: dry run and execution', async () => {
    const o = await order();
    const refundId = numericId();
    await drain(o, async () => expect((await refunded(o, { refundId })).status).toBe(200));
    const refund = () => T(o, (trx) => trx('refund_executions as e')
      .leftJoin('refund_execution_line_items as l', 'l.lasyncro_refund_execution_id', 'e.lasyncro_refund_execution_id')
      .where('e.external_refund_id', String(refundId)).select('l.refunded_quantity', 'e.total_refund_amount'))
      .then((rows: any[]) => rows.map((r) => [r.refunded_quantity, Number(r.total_refund_amount)]));
    await T(o, async (trx) => {
      const { lasyncro_refund_execution_id: id } = await trx('refund_executions')
        .where({ external_refund_id: String(refundId) }).first('lasyncro_refund_execution_id');
      await trx('refund_execution_line_items').where({ lasyncro_refund_execution_id: id }).delete();
      await trx('refund_executions').where({ lasyncro_refund_execution_id: id }).update({ total_refund_amount: 0 });
    });
    const before = await truth(o);
    const state = then(asPlaced(o, ago(300)), ago(50), { ...removal('REFUND', o.lineGid, 1), refundId });
    const named = ['--scope=refunds', `--order-ids=${o.externalOrderId}`];
    const dry = await command(o, state, ...named);
    expect({ code: dry.code, err: dry.code ? dry.err : '' }).toEqual({ code: 0, err: '' });
    expect(await refund()).toEqual([[null, 0]]);
    const done = await command(o, state, ...named, '--apply', `--plan=${dry.digest}`, '--confirm=GH-1387');
    expect({ code: done.code, err: done.code ? done.err : '' }).toEqual({ code: 0, err: '' });
    const after = await truth(o);
    expect({ refund: await refund(), net: after.net, stock: after.stock, jobs: after.rows.jobs })
      .toEqual({ refund: [[1, 10]], net: before.net - 10, stock: before.stock, jobs: before.rows.jobs });
  });
});

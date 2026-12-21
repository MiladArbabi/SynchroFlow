/**
 * Fulfillment-triggered orders/updated failures — commercial reconciliation contract, cases 1–6 and 12–28.
 * Real PostgreSQL (disposable synchroflow_test_* only); signed ingress; only the Shopify GraphQL client is mocked.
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
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { fixture } from '../wms/pick-assign-sf-01.fixture';
import {
  ago, asPlaced, commercial, consume, customGid, demand, drain, eventCursor, fulfilled, held, intents,
  netRevenue, nonCatalogEvidence, pickAndOpenPack, physical, placement, priceEdit, receipts, recover, refunded,
  refundRows, removal, seed, seedCustomOnly, shopifyAlerts, shopifyHas, sold, statuses, sync, then, updated,
  type Order, type State,
} from './order-amendment.fixture';

jest.setTimeout(240_000);
afterAll(async () => { await db.destroy(); });
beforeAll(() => {
  process.env.SHOPIFY_WEBHOOK_SECRET ||= 'oar-test-webhook-secret';
  process.env.SHOPIFY_API_SECRET ||= 'oar-test-api-secret';
});
beforeEach(() => mockShopify.mockReset());

/** Stamp an unallocated order through the real path with a 5.00 price reduction (30.00 → 25.00). */
async function stamped(o: Order): Promise<State> {
  const state = then(asPlaced(o, ago(600)), ago(600), priceEdit(o.lineGid, -5));
  await drain(o, async () => expect(await sync(mockShopify, o, state)).toBe(200));
  expect((await commercial(o)).applied).toBe(1);
  return state;
}

/** The same state once Shopify has fulfilled `units` of the line. */
const shippedOut = (o: Order, state: State, units: number): State =>
  ({ ...state, lines: [{ gid: o.lineGid, quantity: o.quantity, unfulfilled: o.quantity - units }] });

/** Refund on Shopify and deliver only refunds/create; `at` is the order's updatedAt afterwards. */
async function refundOnly(o: Order, state: State, at: string, reason: 'REFUND' | 'RETURN' = 'REFUND') {
  const after = then(state, at, removal(reason, o.lineGid));
  shopifyHas(mockShopify, o, after);
  let refundId = 0;
  await drain(o, async () => {
    const r = await refunded(o);
    expect(r.status).toBe(200);
    refundId = r.refundId;
  });
  return { state: after, refundId };
}

async function recoverAndConsume(o: Order) {
  await drain(o, () => recover(o));
}

async function expectProcessedWithoutCommercialWrites(o: Order, state: State) {
  const before = await commercial(o);
  const status = await sync(mockShopify, o, state);
  expect({ status, receipts: await statuses(o) }).toEqual({ status: 200, receipts: ['processed'] });
  expect(await commercial(o)).toEqual(before);
  expect(await held(o)).toBe(false);
}

describe('Shopify-originated fulfillment', () => {
  it('C01 full fulfillment, never edited: processed with no commercial writes', async () => {
    const o = await seed();
    await fulfilled(o, 3);
    await expectProcessedWithoutCommercialWrites(o, asPlaced(o, ago(60), 0));
  });

  it('C02 partial fulfillment: processed; remaining units stay demanded', async () => {
    const o = await seed();
    await fulfilled(o, 1);
    await expectProcessedWithoutCommercialWrites(o, asPlaced(o, ago(60), 2));
    expect(await demand(o)).toBe(2);
  });

  it('C03 custom-only order fully fulfilled (production case): processed', async () => {
    const o = await seedCustomOnly();
    await nonCatalogEvidence(o, { usable: 0, specific: true });
    await fulfilled(o, 1, o.lineGid);
    await expectProcessedWithoutCommercialWrites(o, {
      updatedAt: ago(60), total: 10,
      lines: [{ gid: o.lineGid, quantity: 1, unfulfilled: 0, variant: null }],
      agreements: [placement(sold(o.lineGid, 1))],
    });
  });

  it('C04 orders/updated before or after the fulfillment projection gives the same demand and net revenue', async () => {
    const first = await seed();
    expect(await sync(mockShopify, first, asPlaced(first, ago(120)))).toBe(200);
    await fulfilled(first, 3);
    const second = await seed(3, first.fx);
    await fulfilled(second, 3);
    expect(await sync(mockShopify, second, asPlaced(second, ago(60), 0))).toBe(200);
    expect({ demand: await demand(second), net: await netRevenue(second) })
      .toEqual({ demand: await demand(first), net: await netRevenue(first) });
  });

  it('C05 price-only edit after fulfillment: recorded; lines and demand unchanged', async () => {
    const o = await seed();
    await fulfilled(o, 3);
    const before = await commercial(o);
    const state = then(asPlaced(o, ago(60), 0), ago(60), priceEdit(o.lineGid, -5));
    expect(await sync(mockShopify, o, state)).toBe(200);
    const after = await commercial(o);
    expect({ revision: after.revision, applied: after.applied, lines: after.lines })
      .toEqual({ revision: state.updatedAt, applied: 1, lines: before.lines });
    expect({ demand: await demand(o), net: await netRevenue(o) }).toEqual({ demand: 0, net: 25 });
  });

  it('C06 partial fulfillment with a changed address: fails closed', async () => {
    const o = await seed();
    await withTenant(o.shopId, (trx) => trx('orders').where({ lasyncro_order_id: o.orderId })
      .update({ shipping_name: 'Old Name', shipping_address1: '1 Old St', shipping_city: 'Testville',
        shipping_zip: '90210', shipping_country_code: 'US' }));
    await fulfilled(o, 1);
    const before = await commercial(o);
    const status = await sync(mockShopify, o, { ...asPlaced(o, ago(60), 2), address: {
      name: 'New Name', address1: '9 New Ave', address2: '', city: 'Testville', provinceCode: '', zip: '90210',
      countryCodeV2: 'US', countryCode: 'US', phone: '',
    } });
    expect({ status, receipts: await statuses(o) }).toEqual({ status: 500, receipts: ['failed'] });
    expect(await commercial(o)).toEqual(before);
    expect(await held(o)).toBe(true);
  });
});

describe('Refunds', () => {
  it.each([
    ['C12a', 'advanced updatedAt', false],
    ['C12b', 'UNCHANGED updatedAt', true],
  ])('%s stamped order, refunds/create only (%s): net revenue reduced exactly once', async (_id, _label, same) => {
    const o = await seed();
    const state = await stamped(o);
    await refundOnly(o, state, same ? state.updatedAt : ago(60));
    await recoverAndConsume(o);
    await recoverAndConsume(o);
    expect({ net: await netRevenue(o), applied: (await commercial(o)).applied }).toEqual({ net: 15, applied: 2 });
    expect(await held(o)).toBe(false);
  });

  it('C13 never stamped: reduced once through refund rows and stays unstamped', async () => {
    const o = await seed();
    await refundOnly(o, asPlaced(o, ago(600)), ago(60));
    await recoverAndConsume(o);
    expect({ net: await netRevenue(o), revision: (await commercial(o)).revision, rows: await refundRows(o) })
      .toEqual({ net: 20, revision: null, rows: 1 });
  });

  it('C14 non-legacy shop with a restock candidate: the reconcile intent is still written', async () => {
    const o = await seed();
    const r = await refunded(o, { restock: 'return' });
    expect(r.status).toBe(200);
    expect(await intents(o, r.refundId)).toHaveLength(1);
  });

  it('C15 return-type agreement with refund: recorded once', async () => {
    const o = await seed();
    const state = await stamped(o);
    await refundOnly(o, state, ago(60), 'RETURN');
    await recoverAndConsume(o);
    await recoverAndConsume(o);
    expect({ net: await netRevenue(o), applied: (await commercial(o)).applied }).toEqual({ net: 15, applied: 2 });
  });

  it('C16 duplicate refunds/create: one intent', async () => {
    const o = await seed();
    const webhookId = `oar-${crypto.randomUUID()}`;
    const r = await refunded(o, { webhookId });
    await refunded(o, { webhookId, refundId: r.refundId });
    await refunded(o, { refundId: r.refundId });
    expect(await intents(o, r.refundId)).toHaveLength(1);
  });

  it('C19 provider failure on an intent: retried and alerted, no hold, refund rows intact', async () => {
    const o = await seed();
    const state = await stamped(o);
    const { refundId } = await refundOnly(o, state, ago(60));
    mockShopify.mockReset();
    mockShopify.mockRejectedValue(new Error('PROVIDER_DOWN'));
    const first = await recover(o);
    const second = await recover(o, 91);
    expect({ first: first.failed, second: second.failed }).toEqual({ first: 1, second: 1 });
    expect((await intents(o, refundId)).map((i: any) => i.processing_status)).not.toContain('processed');
    expect((await shopifyAlerts(o)).filter((a: any) => a.is_active).length).toBe(1);
    expect({ held: await held(o), rows: await refundRows(o) }).toEqual({ held: false, rows: 1 });
  });
});

describe('Ordering, duplicates and recovery', () => {
  it('C17 refund and orders/updated in either order: one applied event per evidence change', async () => {
    const results: unknown[] = [];
    for (const refundFirst of [true, false]) {
      const o = await seed();
      const base = await stamped(o);
      await fulfilled(o, 3);
      const at = ago(60);
      const next = then(shippedOut(o, base, 3), at, removal('REFUND', o.lineGid));
      shopifyHas(mockShopify, o, next);
      let status = 0;
      const refund = () => drain(o, () => refunded(o));
      const update = () => drain(o, async () => { status = (await updated(o, at)).status; });
      if (refundFirst) { await refund(); await recoverAndConsume(o); await update(); }
      else { await update(); await refund(); await recoverAndConsume(o); }
      results.push({ status, applied: (await commercial(o)).applied, net: await netRevenue(o) });
    }
    expect(results).toEqual([{ status: 200, applied: 2, net: 15 }, { status: 200, applied: 2, net: 15 }]);
  });

  it('C18 older or identical revision after a commercial record: no effect', async () => {
    const o = await seed();
    await fulfilled(o, 3);
    const state = then(asPlaced(o, ago(60), 0), ago(60), priceEdit(o.lineGid, -5));
    expect(await sync(mockShopify, o, state)).toBe(200);
    const recorded = await commercial(o);
    expect(await sync(mockShopify, o, state)).toBe(200);
    expect(await sync(mockShopify, o, { ...state, updatedAt: ago(3600) })).toBe(200);
    expect(await commercial(o)).toEqual(recorded);
  });

  it('C20 a previously failed orders/updated receipt recovers and its alert clears', async () => {
    const o = await seed();
    await fulfilled(o, 3);
    mockShopify.mockRejectedValue(new Error('PROVIDER_DOWN'));
    const at = ago(60);
    expect((await updated(o, at)).status).toBe(500);
    await recover(o, 61);
    expect((await shopifyAlerts(o)).filter((a: any) => a.is_active).length).toBe(1);
    shopifyHas(mockShopify, o, asPlaced(o, at, 0));
    await recover(o, 100);
    const [receipt] = await receipts(o);
    expect({ receipt: receipt.processing_status, error: receipt.processing_error?.replace(/^recovery:\S+ /, '') ?? null,
      held: await held(o) }).toEqual({ receipt: 'processed', error: null, held: false });
    expect((await shopifyAlerts(o)).filter((a: any) => a.is_active).length).toBe(0);
  });
});

describe('Safety', () => {
  it('C21 a changed amount under an unchanged sale id counts as new evidence', async () => {
    const o = await seed();
    const base = await stamped(o);
    await fulfilled(o, 3);
    const next: State = { ...shippedOut(o, base, 3), updatedAt: ago(60), total: 22,
      agreements: [base.agreements[0], priceEdit(o.lineGid, -8)] };
    expect(await sync(mockShopify, o, next)).toBe(200);
    expect({ applied: (await commercial(o)).applied, net: await netRevenue(o) }).toEqual({ applied: 2, net: 22 });
  });

  it('C22 task-based pending: task_ids and recovered_units unchanged by a commercial record', async () => {
    const o = await seed();
    await fulfilled(o, 3);
    const pending = { kind: 'cancelled_items', revision: ago(900), fingerprint: 'x',
      task_ids: [crypto.randomUUID()], recovered_units: ['LSU-OAR-1'], changes: [] };
    await withTenant(o.shopId, (trx) => trx('orders').where({ lasyncro_order_id: o.orderId })
      .update({ shopify_amendment_pending: JSON.stringify(pending) }));
    const status = await sync(mockShopify, o, then(asPlaced(o, ago(60), 0), ago(60), priceEdit(o.lineGid, -5)));
    expect({ status, pending: (await commercial(o)).pending }).toEqual({ status: 200, pending });
  });

  it('C23 held pending (changes, no tasks): the applied revision is not advanced', async () => {
    const o = await seed(2);
    const rel = await pickAndOpenPack(o);
    expect(rel.batchId).toBeDefined();
    const edited: State = { ...then(asPlaced(o, ago(120)), ago(120),
      { reason: 'ORDER_EDIT', sales: [sold(o.lineGid, 1)] }), lines: [{ gid: o.lineGid, quantity: 3 }] };
    expect(await sync(mockShopify, o, edited)).toBe(200);
    const heldState = await commercial(o);
    expect(heldState.pending).toMatchObject({ kind: 'changed_items' });
    expect(await sync(mockShopify, o, then(edited, ago(60), priceEdit(o.lineGid, -5)))).toBe(200);
    const after = await commercial(o);
    expect({ revision: after.revision, applied: after.applied, lines: after.lines })
      .toEqual({ revision: heldState.revision, applied: 0, lines: heldState.lines });
  });

  it('C24 batched order with no edit: no warehouse error', async () => {
    const o = await seed(2);
    await pickAndOpenPack(o);
    const before = await physical(o);
    await expectProcessedWithoutCommercialWrites(o, asPlaced(o, ago(60)));
    expect(await physical(o)).toEqual(before);
  });

  /** A placed custom line next to the catalog line. */
  const mixed = (o: Order, unfulfilledCustom: number, at: string): State => ({
    updatedAt: at, total: 40,
    lines: [{ gid: o.lineGid, quantity: 3 },
      { gid: customGid(o), quantity: 1, unfulfilled: unfulfilledCustom, variant: null }],
    agreements: [placement(sold(o.lineGid, 3), sold(customGid(o), 1))],
  });

  it('C25 an unfulfilled variant-less line added by an edit fails closed', async () => {
    const o = await seed();
    const before = await commercial(o);
    const state: State = { ...mixed(o, 1, ago(60)), agreements: [placement(sold(o.lineGid, 3)),
      { reason: 'ORDER_EDIT', sales: [sold(customGid(o), 1)] }] };
    expect(await sync(mockShopify, o, state)).toBe(500);
    expect(await commercial(o)).toEqual(before);
  });

  it('C25b placed custom line with only an order-level intake exception: not excluded, fails closed', async () => {
    const o = await seed();
    await nonCatalogEvidence(o, { usable: 1, specific: false });
    const before = await commercial(o);
    expect(await sync(mockShopify, o, mixed(o, 1, ago(60)))).toBe(500);
    expect(await commercial(o)).toEqual(before);
  });

  it('C25c placed custom line with evidence naming that line: excluded, order processed', async () => {
    const o = await seed();
    await nonCatalogEvidence(o, { usable: 1, specific: true });
    await expectProcessedWithoutCommercialWrites(o, mixed(o, 1, ago(60)));
  });

  it('C26 a deleted variant on a stored line is retained', async () => {
    const o = await seed();
    const state = then(asPlaced(o, ago(60)), ago(60), priceEdit(o.lineGid, -5));
    state.lines = [{ gid: o.lineGid, quantity: 3, variant: null }];
    expect(await sync(mockShopify, o, state)).toBe(200);
    expect((await commercial(o)).lines).toEqual([expect.objectContaining({ quantity: 3 })]);
    expect(await demand(o)).toBe(3);
  });

  async function refusesToStamp(o: Order) {
    const demandBefore = await demand(o);
    const before = await commercial(o);
    const status = await sync(mockShopify, o, then(asPlaced(o, ago(60), 0), ago(60), priceEdit(o.lineGid, -5)));
    expect(status).toBe(500);
    expect((await receipts(o))[0].processing_error).toContain('AMENDMENT_FULFILLMENT_RECONCILIATION_REQUIRED');
    expect(await commercial(o)).toEqual(before);
    expect(await demand(o)).toBe(demandBefore);
  }

  it('C27 historical backfill without a ledger (ledger demand above unit demand): not stamped', async () => {
    const o = await seed();
    await drain(o, () => withTenant(o.shopId, (trx) => trx('domain_events').insert({
      shop_id: o.shopId, event_type: 'orders/fulfilled', event_version: 1, event_time: new Date(),
      event_payload: { order_id: o.externalOrderId, status: 'fulfilled' },
      external_event_id: `${o.externalOrderId}:fulfilled:backfill`,
    })));
    expect(await demand(o)).toBe(0);
    await refusesToStamp(o);
  });

  it('C27b ledger demand below unit demand: not stamped (exact equality, not merely no increase)', async () => {
    const o = await seed();
    await fulfilled(o, 3);
    await withTenant(o.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_revenue_units').where({ lasyncro_order_id: o.orderId }).update({ fulfilled_quantity: 1 });
    });
    expect(await demand(o)).toBe(2);
    await refusesToStamp(o);
  });

  it('C28 an unfulfilled discounted order is still normalized', async () => {
    const o = await seed();
    const state: State = { updatedAt: ago(60), total: 24, lines: [{ gid: o.lineGid, quantity: 3 }],
      agreements: [placement(sold(o.lineGid, 3, 24))] };
    expect(await sync(mockShopify, o, state)).toBe(200);
    const [line] = (await commercial(o)).lines;
    expect([Number(line.line_total), Number(line.unit_price)]).toEqual([24, 8]);
  });

  it('R5a commercial-only reduction and refund: no inventory, reservation or custody change downstream', async () => {
    const fx = await fixture();
    const o = await seed(3, fx);
    const base = await stamped(o);
    await fulfilled(o, 1);
    await consume(o, await eventCursor(o));
    const before = await physical(o);
    const at = ago(60);
    const next = then(shippedOut(o, base, 1), at, priceEdit(o.lineGid, -5), removal('REFUND', o.lineGid));
    shopifyHas(mockShopify, o, next);
    await drain(o, () => refunded(o));
    let status = 0;
    await drain(o, async () => { status = (await updated(o, at)).status; });
    await recoverAndConsume(o);
    expect((await receipts(o)).map((r) => r.processing_error).filter(Boolean)).toEqual([]);
    expect(await physical(o)).toEqual(before);
    expect({ status, net: await netRevenue(o), demand: await demand(o) }).toEqual({ status: 200, net: 10, demand: 2 });
  });
});

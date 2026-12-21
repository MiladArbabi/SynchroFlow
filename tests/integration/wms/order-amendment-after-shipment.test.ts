/**
 * Fulfillment-triggered orders/updated failures — LaSyncro-originated pack/ship contract, cases 7–11.
 * Real PostgreSQL (disposable synchroflow_test_* only); real WMS routes and signed ingress.
 */
const mockShopify = jest.fn();
jest.mock('api-src/services/shopify/shopifyClient.service', () => ({
  ...jest.requireActual('api-src/services/shopify/shopifyClient.service'),
  createShopifyGraphQLClient: () => ({ request: (...args: unknown[]) => mockShopify(...args) }),
}));
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: jest.fn().mockResolvedValue(undefined),
}));

import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { getOrderPackEligibility } from 'api-src/services/wms/packEligibility.service';
import {
  ago, asPlaced, commercial, drain, fulfilled, held, netRevenue, packAll, physical, pickAndOpenPack, priceEdit,
  recover, refunded, removal, seed, shopifyAlerts, shopifyHas, sold, statuses, sync, then, updated,
  type Order, type State,
} from '../shopify/order-amendment.fixture';

jest.setTimeout(240_000);
afterAll(async () => { await db.destroy(); });
beforeAll(() => {
  process.env.SHOPIFY_WEBHOOK_SECRET ||= 'oar-test-webhook-secret';
  process.env.SHOPIFY_API_SECRET ||= 'oar-test-api-secret';
});
beforeEach(() => mockShopify.mockReset());

const reduction = (o: Order, at: string): State => ({
  ...then(asPlaced(o, at), at, removal('ORDER_EDIT', o.lineGid)),
  lines: [{ gid: o.lineGid, quantity: 3, current: 2 }],
});

async function packStarted() {
  const o = await seed(3);
  const pack = await pickAndOpenPack(o);
  await pack.packOne();
  return { o, pack };
}

const eligibility = (o: Order, batchId: string) => withTenant(o.shopId, (trx) =>
  getOrderPackEligibility(trx, { shopId: o.shopId, pickBatchId: batchId, lasyncroOrderId: o.orderId }));

describe('LaSyncro-originated pack and ship', () => {
  it('C07 full ship, writeback echo, then orders/updated: no physical change', async () => {
    const o = await seed(2);
    const pack = await pickAndOpenPack(o);
    await packAll(o, pack);
    await drain(o, () => pack.ship(false));
    const before = await physical(o);
    await fulfilled(o, 2);
    const status = await sync(mockShopify, o, asPlaced(o, ago(60), 0));
    expect({ status, receipts: await statuses(o) }).toEqual({ status: 200, receipts: ['processed'] });
    expect(await physical(o)).toEqual(before);
  });

  it('C08 partial shipment then refund: revenue reduced; partially_shipped and custody unchanged', async () => {
    const o = await seed(3);
    const base = then(asPlaced(o, ago(600)), ago(600), priceEdit(o.lineGid, -5));
    // Stamp before release; the amendment's own projection is consumed by the later drains.
    expect(await sync(mockShopify, o, base)).toBe(200);
    const pack = await pickAndOpenPack(o);
    await packAll(o, pack);
    await drain(o, () => pack.ship(true));
    const before = await physical(o);
    expect(before.warehouse).toBe('partially_shipped');
    shopifyHas(mockShopify, o, then(base, ago(60), removal('REFUND', o.lineGid)));
    await drain(o, () => refunded(o));
    await drain(o, () => recover(o));
    expect(await physical(o)).toEqual(before);
    expect(await netRevenue(o)).toBe(15);
  });

  it('C09 reduction after the first Pack scan: recorded; Pack completes with original requirements (R5b)', async () => {
    const { o, pack } = await packStarted();
    const physicalBefore = await physical(o);
    const state = reduction(o, ago(60));
    shopifyHas(mockShopify, o, state);
    let status = 0;
    await drain(o, async () => { status = (await updated(o, state.updatedAt)).status; });
    expect({ status, receipts: await statuses(o) }).toEqual({ status: 200, receipts: ['processed'] });
    expect(await physical(o)).toEqual(physicalBefore);
    const recorded = await commercial(o);
    expect({ applied: recorded.applied, net: await netRevenue(o), lines: recorded.lines.map((l: any) => l.quantity) })
      .toEqual({ applied: 1, net: 20, lines: [3] });
    await pack.packOne();
    await pack.packOne();
    expect((await physical(o)).warehouse).toBe('packed');
  });

  it('C10 increase after shipment: alerted, with no line or inventory write', async () => {
    const o = await seed(2);
    const pack = await pickAndOpenPack(o);
    await packAll(o, pack);
    await drain(o, () => pack.ship(false));
    const before = await physical(o);
    const lines = (await commercial(o)).lines;
    const state: State = { ...then(asPlaced(o, ago(60), 0), ago(60), { reason: 'ORDER_EDIT', sales: [sold(o.lineGid, 1)] }),
      lines: [{ gid: o.lineGid, quantity: 3, unfulfilled: 1 }] };
    expect(await sync(mockShopify, o, state)).toBe(200);
    expect(await physical(o)).toEqual(before);
    expect((await commercial(o)).lines).toEqual(lines);
    expect((await shopifyAlerts(o)).filter((a: any) => a.is_active).length).toBeGreaterThanOrEqual(1);
  });

  it('C11 failing commercial record on a Pack-started order: no hold, retryable evidence retained', async () => {
    const { o, pack } = await packStarted();
    const broken = reduction(o, ago(60));
    broken.agreements[1].sales[0].currency = 'EUR'; // makes the financial record fail
    const before = await commercial(o);
    expect(await sync(mockShopify, o, broken)).toBe(200);
    expect(await commercial(o)).toEqual(before);
    expect(await held(o)).toBe(false);
    expect(await eligibility(o, pack.batchId)).toMatchObject({ packable: true });
    const unresolved = () => withTenant(o.shopId, (trx) => trx('integration_webhook_events')
      .where({ shop_id: o.shopId }).whereIn('processing_status', ['received', 'failed'])
      .select('event_type', 'payload'))
      .then((rows: any[]) => rows.filter((r) => JSON.stringify(r.payload).includes(o.externalOrderId)));
    expect(await unresolved()).toHaveLength(1);
    // Retryable: once the provider evidence is sound, recovery records it and clears the evidence.
    shopifyHas(mockShopify, o, reduction(o, broken.updatedAt));
    await drain(o, () => recover(o, 31));
    expect(await unresolved()).toHaveLength(0);
    expect((await commercial(o)).applied).toBe(1);
  });
});

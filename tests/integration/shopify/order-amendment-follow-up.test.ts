/**
 * Durable follow-up requests: amount-only refunds, operator replay, scheduling. Real PostgreSQL (disposable);
 * only the Shopify Admin GraphQL client is replaced.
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
import db, { runWithTenantContext, systemQuery, withTenant } from '@lasyncro/backend-core/db.js';
import { replayWebhook } from 'api-src/api/webhooks/webhookReplay.controller';
import { WebhookRouter } from 'api-src/api/webhooks/webhookRouter';
import {
  runShopifyOrderUpdateRecoveryCycle, SHOPIFY_ORDER_UPDATE_RECOVERY,
} from 'api-src/services/shopify/orderUpdateReceipt.service';
import {
  ago, asPlaced, commercial, consume, drain, held, intents, numericId, priceEdit, receipts, recover, refunded, seed,
  shopifyAlerts, shopifyHas, sync, then, type Agreement, type Order, type State,
} from './order-amendment.fixture';

jest.setTimeout(240_000);
afterAll(async () => { await db.destroy(); });
beforeAll(() => {
  process.env.SHOPIFY_WEBHOOK_SECRET ||= 'oar-test-webhook-secret';
  process.env.SHOPIFY_API_SECRET ||= 'oar-test-api-secret';
});
beforeEach(() => mockShopify.mockReset());

const amountRefund = (refundId: number): Agreement => ({
  reason: 'REFUND', refundId,
  sales: [{ gid: '', action: 'RETURN', quantity: 0, amount: -5, lineType: 'ADJUSTMENT' }],
});

async function stamped(o: Order): Promise<State> {
  const state = then(asPlaced(o, ago(600)), ago(600), priceEdit(o.lineGid, -5));
  expect(await sync(mockShopify, o, state)).toBe(200);
  return state;
}

async function amountOnlyRefund(o: Order) {
  const refundId = numericId();
  await drain(o, async () => expect((await refunded(o, { refundId, units: 0 })).status).toBe(200));
  return refundId;
}

const requestStatus = async (o: Order, refundId: number) =>
  (await intents(o, refundId)).map((i: any) => i.processing_status);

const activeAlerts = async (o: Order) => (await shopifyAlerts(o)).filter((a: any) => a.is_active).length;

const recoverAndConsume = (o: Order, minutes = 0) => drain(o, () => recover(o, minutes));

describe('Amount-only refunds', () => {
  it.each([['A1 stamped', true], ['A2 never stamped', false]])(
    '%s order: stays open until Shopify shows that refund, then completes', async (_name, edited) => {
      const o = await seed();
      const before = edited ? await stamped(o) : asPlaced(o, ago(600));
      shopifyHas(mockShopify, o, before);
      const refundId = await amountOnlyRefund(o);
      await recoverAndConsume(o, 61);
      expect(await requestStatus(o, refundId)).not.toContain('processed');
      expect(await held(o)).toBe(false);
      expect(await activeAlerts(o)).toBe(1);

      shopifyHas(mockShopify, o, then(before, before.updatedAt, amountRefund(refundId)));
      await recoverAndConsume(o, 122);
      expect(await requestStatus(o, refundId)).toEqual(['processed']);
      expect(await activeAlerts(o)).toBe(0);
      expect((await commercial(o)).applied).toBe(edited ? 2 : 0);
    });

  it('A3 another refund\'s agreement is not evidence for this one', async () => {
    const o = await seed();
    const base = await stamped(o);
    const first = await amountOnlyRefund(o);
    const second = await amountOnlyRefund(o);
    shopifyHas(mockShopify, o, then(base, base.updatedAt, amountRefund(first)));
    await recoverAndConsume(o);
    expect(await requestStatus(o, second)).not.toContain('processed');

    shopifyHas(mockShopify, o, then(base, base.updatedAt, amountRefund(first), amountRefund(second)));
    await recoverAndConsume(o, 91);
    expect([await requestStatus(o, first), await requestStatus(o, second)]).toEqual([['processed'], ['processed']]);
  });
});

// ── scheduling and replay ────────────────────────────────────────────────────

async function ledgerRow(o: Order, eventType: string, status: string, ageMinutes = 120) {
  const eventId = `oar-${eventType}-${crypto.randomUUID()}`;
  await withTenant(o.shopId, (trx) => trx('integration_webhook_events').insert({
    shop_id: o.shopId, integration: 'shopify', external_event_id: eventId, event_type: eventType,
    payload: JSON.stringify({
      admin_graphql_api_id: `gid://shopify/Order/${o.externalOrderId}`, order_id: o.externalOrderId,
      updated_at: ago(ageMinutes * 60), refund_line_items: [],
    }),
    idempotency_key: `shopify:${eventId}`, processing_status: status, verified: true,
    received_at: new Date(Date.now() - ageMinutes * 60_000),
  }));
  return eventId;
}

const rowStatus = (o: Order, eventId: string) => withTenant(o.shopId, async (trx) =>
  (await trx('integration_webhook_events').where({ external_event_id: eventId }).first('processing_status'))
    .processing_status as string);

describe('Operator webhook replay', () => {
  it.each([['orders/reconcile', 'failed'], ['refunds/reconcile', 'failed'], ['refunds/reconcile', 'received']])(
    'R %s (%s): left for recovery, never ignored', async (eventType, status) => {
      const o = await seed();
      const eventId = await ledgerRow(o, eventType, status);
      const json = jest.fn();
      const res = { json, status: () => ({ json }) };
      await runWithTenantContext(o.shopId, () => replayWebhook({ params: { externalEventId: eventId } } as any, res as any));
      expect(await rowStatus(o, eventId)).toBe(status);
      expect(json).toHaveBeenCalledWith({ status: 'owned_by_recovery' });
    });
});

describe('Router dispatch of a recovery-owned row', () => {
  it('R dispatch: a failed follow-up is not reclaimed, ignored or copied as unsupported', async () => {
    const o = await seed();
    const eventId = await ledgerRow(o, 'refunds/reconcile', 'failed');
    await WebhookRouter.dispatch({
      integration: 'shopify', eventType: 'refunds/reconcile', eventId, shopId: o.shopId,
      rawPayload: {}, verified: true, receivedAt: new Date(),
    } as any);
    expect(await rowStatus(o, eventId)).toBe('failed');
  });
});

describe('Recovery scheduling', () => {
  async function heldOrders(first: Order, count: number) {
    const orders: Order[] = [];
    for (let i = 0; i < count; i++) {
      const o = await seed(3, first.fx);
      await ledgerRow(o, 'orders/updated', 'failed', 180);
      orders.push(o);
    }
    return orders;
  }

  it('S1 a full queue of failing held orders does not starve a commercial follow-up', async () => {
    const o = await seed();
    await heldOrders(o, SHOPIFY_ORDER_UPDATE_RECOVERY.ordersPerShop + 1);
    const followUp = await ledgerRow(o, 'orders/reconcile', 'failed', 10);
    shopifyHas(mockShopify, o, then(asPlaced(o, ago(60)), ago(60), priceEdit(o.lineGid, -5)));
    await recover(o);
    expect(await rowStatus(o, followUp)).toBe('processed');
  });

  it('S2 a failing follow-up does not delay a held order in the same pass', async () => {
    const o = await seed();
    const followUp = await ledgerRow(o, 'orders/reconcile', 'failed', 10);
    const [blocked] = await heldOrders(o, 1);
    shopifyHas(mockShopify, blocked, asPlaced(blocked, ago(60)));
    const out = await recover(o);
    expect({ examined: out.examined, resolved: out.resolved }).toEqual({ examined: 2, resolved: 1 });
    expect(await rowStatus(o, followUp)).toBe('failed');
  });

  it('W1 with more billed tenants than one window, every tenant is served within ceil(n / window) cycles', async () => {
    const shops = [await seed(), await seed(), await seed()];
    const rows: string[] = [];
    for (const o of shops) {
      await withTenant(o.shopId, (trx) => trx('shop_subscriptions').insert({
        shop_id: o.shopId, tier: 'starter', status: 'active', billing_interval: 'monthly',
        billing_currency: 'USD', billing_provider: 'shopify', allow_overage: true, extra_seats: 0,
      }).onConflict('shop_id').merge({ billing_provider: 'shopify' }));
      rows.push(await ledgerRow(o, 'refunds/reconcile', 'received'));
      await withTenant(o.shopId, (trx) => trx('integration_webhook_events').where({ external_event_id: rows.at(-1) })
        .update({ payload: trx.raw(`jsonb_set(payload::jsonb, '{refund_line_items}', '[{"line_item_id":"1","quantity":1}]')`) }));
    }
    const billed = (await systemQuery(db.raw('SELECT shop_id FROM public.list_shopify_billed_tenants()'))).rows.length;
    const window = SHOPIFY_ORDER_UPDATE_RECOVERY.shopsPerCycle;
    const config = SHOPIFY_ORDER_UPDATE_RECOVERY as { shopsPerCycle: number };
    config.shopsPerCycle = 1;
    try {
      for (let i = 0; i < billed; i++) await runShopifyOrderUpdateRecoveryCycle();
    } finally {
      config.shopsPerCycle = window;
    }
    expect(billed).toBeGreaterThanOrEqual(3);
    for (const [i, o] of shops.entries()) expect(await rowStatus(o, rows[i])).toBe('processed');
  });
});

describe('PLAN-ACCESS-01: added units compete for stock; the order keeps the units it had', () => {
  const setAddress = { shipping_address1: '1 Test Street', shipping_city: 'Testville', shipping_zip: '10001', shipping_country_code: 'US' };
  const address = { name: null, address1: '1 Test Street', address2: null, city: 'Testville', zip: '10001', phone: null, provinceCode: null, countryCode: 'US' };
  const stockBlocks = (o: Order) => withTenant(o.shopId, (trx) => trx('order_constraints')
    .where({ lasyncro_order_id: o.orderId, constraint_type: 'inventory', is_active: true }).pluck('block_type'));

  /** An order of 2, beside a pool order that leaves `spare` further units, and an older order waiting for 2. */
  async function edited(spare: number) {
    const o = await seed(2);
    await withTenant(o.shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_fulfillment_status').whereNot({ lasyncro_order_id: o.orderId })
        .whereIn('lasyncro_order_id', trx('orders').where({ shop_id: o.shopId }).select('lasyncro_order_id')).update({ status: 'fulfilled' });
    });
    const variant = o.fx.variants[0];
    const stock = Number((await withTenant(o.shopId, (trx) => trx('inventory_truth')
      .where({ shop_id: o.shopId, lasyncro_variant_id: variant.lasyncro_variant_id }).sum({ n: 'available_quantity' }).first()))?.n);
    expect(stock).toBeGreaterThanOrEqual(4);
    const other = await seed(stock - 2 - spare, o.fx);
    const older = await seed(2, o.fx);
    await withTenant(o.shopId, async (trx) => {
      await trx('orders').whereIn('lasyncro_order_id', [o.orderId, other.orderId, older.orderId]).update(setAddress);
      await trx('orders').where({ lasyncro_order_id: older.orderId }).update({ order_created_at: new Date(Date.now() - 36_000_000) });
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('order_constraints').insert({
        constraint_id: crypto.randomUUID(), lasyncro_order_id: older.orderId, constraint_type: 'inventory', block_type: 'oversell',
        target_id: variant.lasyncro_variant_id, is_active: true, started_at: new Date(), created_at: new Date(), write_source: 'edit_fixture',
      });
    });
    const placed = asPlaced(o, ago(600));
    const state: State = {
      ...then(placed, ago(600), { reason: 'ORDER_EDIT', sales: [{ gid: o.lineGid, action: 'ORDER', quantity: 1, amount: 10 }] }),
      lines: [{ gid: o.lineGid, quantity: 3, unfulfilled: 3 }], address,
    };
    const last = await withTenant(o.shopId, (trx) => trx('domain_events').where({ shop_id: o.shopId }).max({ id: 'id' }).first());
    expect(await sync(mockShopify, o, state)).toBe(200);
    const line = await withTenant(o.shopId, (trx) => trx('order_line_items').where({ lasyncro_order_id: o.orderId }).first('quantity'));
    expect(Number(line.quantity)).toBe(3); // fixture proof: the edit was applied
    return { o, last: Number(last?.id ?? 0) };
  }

  it('waits for stock at once when the added unit is needed by a pool order', async () => {
    const { o, last } = await edited(0);
    expect(await stockBlocks(o)).toEqual(['oversell']);
    await consume(o, last);
    expect(await stockBlocks(o)).toEqual(['oversell']);
  });

  it('stays in the pool when the added unit is free, although an older order waits for more', async () => {
    const { o, last } = await edited(1);
    expect(await stockBlocks(o)).toEqual([]);
    await consume(o, last);
    expect(await stockBlocks(o)).toEqual([]);
  });
});

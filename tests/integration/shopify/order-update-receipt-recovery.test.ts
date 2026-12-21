/**
 * SF-SMB-MERCHANT-STRESS-001 — automatic recovery of failed Shopify
 * orders/updated receipts (real PostgreSQL, disposable synchroflow_test_* only).
 *
 * A failed orders/updated receipt holds its order out of Pick and Pack
 * (pendingShopifyOrderUpdateSql). Before this contract nothing resolved it once
 * Shopify stopped redelivering, so the hold never cleared.
 *
 * Contract:
 *  - recovery re-reads a fresh Shopify snapshot and re-runs the real
 *    handleOrderUpdated → reconcileShopifyOrderAmendment under the order lock;
 *  - a receipt is resolved only when the successfully applied snapshot covers
 *    it (payload updated_at <= snapshot updatedAt); newer receipts stay unresolved;
 *  - any failure leaves every receipt and the hold untouched; age never resolves;
 *  - receipts still inside Shopify's own retry grace are left to redelivery;
 *  - unresolved receipts past the alert threshold raise one operator alert,
 *    deactivated when the receipt is later resolved;
 *  - tenants are discovered through the existing list_shopify_billed_tenants().
 *
 * Only the provider read (attribute) is replaced, at the Shopify boundary.
 */
import crypto from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import db, { systemQuery, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { WebhookLedgerService } from '@lasyncro/backend-core/services/webhook-ledger.service.js';
import { persistShopifyAdminCredentials } from 'api-src/services/shopify/shopifyAdminCredential.repository';
import { SHOPIFY_REQUIRED_SCOPE_STRING } from 'api-src/services/shopify/shopifyScopes';
import { amendmentFingerprint } from 'api-src/services/shopify/shopifyOrderAmendment.service';
import {
  pendingShopifyOrderUpdateSql,
  recoverShopifyOrderUpdatesForShop,
  runShopifyOrderUpdateRecoveryCycle,
  SHOPIFY_ORDER_UPDATE_RECOVERY,
} from 'api-src/services/shopify/orderUpdateReceipt.service';
import { fixture, release, seedOrder } from '../wms/pick-assign-sf-01.fixture';
import { getOrderPackEligibility } from 'api-src/services/wms/packEligibility.service';

jest.setTimeout(120_000);
afterAll(async () => { await db.destroy(); });

const NOW = new Date('2026-12-07T12:00:00.000Z');
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);
const T = (m: number) => minutesAgo(m).toISOString(); // Shopify updated_at, m minutes before NOW
const OLD = SHOPIFY_ORDER_UPDATE_RECOVERY.graceMs / 60_000 + 1; // minutes: past the retry grace
const RETRY = SHOPIFY_ORDER_UPDATE_RECOVERY.retryIntervalMs;
const later = (ms: number) => new Date(NOW.getTime() + ms);

async function shop() {
  expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
  const unique = crypto.randomBytes(5).toString('hex');
  const shopId = await systemTransaction((trx) => createTenantShop(trx, `oux-${unique}`));
  return connect(shopId, `oux-${unique}.myshopify.com`);
}

/** Live Shopify installation with an ACTIVE Admin credential. */
async function connect(shopId: number, shopDomain: string) {
  const unique = crypto.randomBytes(5).toString('hex');
  const installationId = await withTenant(shopId, async (trx) => {
    const [installation] = await trx('shopify_app_installations').insert({
      shop_id: shopId, shop_domain: shopDomain, shop_gid: `gid://shopify/Shop/${shopId}`,
      scopes: SHOPIFY_REQUIRED_SCOPE_STRING, uninstalled_at: null,
    }).returning('id');
    await persistShopifyAdminCredentials(trx, Number(installation.id), shopId, {
      accessToken: `oux-access-${unique}`, refreshToken: `oux-refresh-${unique}`,
      accessExpiresAt: new Date(Date.now() + 86_400_000), refreshExpiresAt: new Date(Date.now() + 604_800_000),
      grantedScopes: SHOPIFY_REQUIRED_SCOPE_STRING,
    });
    return Number(installation.id);
  });
  return { shopId, shopDomain, installationId };
}
type Shop = Awaited<ReturnType<typeof shop>>;

function snapshotAt(externalOrderId: string, updatedAt: string) {
  return {
    id: `gid://shopify/Order/${externalOrderId}`,
    updatedAt,
    currencyCode: 'USD',
    lineItems: { edges: [], pageInfo: { hasNextPage: false } },
  };
}

/** An order whose committed amendment revision already equals `revisionAt`. */
async function order(s: Shop, revisionAt: string) {
  const orderId = crypto.randomUUID();
  const externalOrderId = String(Date.now()) + String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
  await withTenant(s.shopId, async (trx) => {
    await trx('orders').insert({
      lasyncro_order_id: orderId, shop_id: s.shopId, payment_state: 'paid', currency: 'USD',
      total_price: '10.00', subtotal_price: '10.00', total_tax: '0.00',
      order_created_at: NOW, order_updated_at: NOW, created_at: NOW, updated_at: NOW,
    });
    await trx('external_order_identity_map').insert({
      lasyncro_order_id: orderId, shop_id: s.shopId, platform: 'shopify', external_order_id: externalOrderId,
    });
  });
  const o = { s, orderId, externalOrderId };
  await fence(o, revisionAt);
  return o;
}
type O = Awaited<ReturnType<typeof order>>;

/** Commit `revisionAt` as the order's applied Shopify revision (reconcile answers 'duplicate' for it). */
const fence = (o: { s: Shop; orderId: string; externalOrderId: string }, revisionAt: string) =>
  withTenant(o.s.shopId, (trx) => trx('orders').where({ shop_id: o.s.shopId, lasyncro_order_id: o.orderId }).update({
    shopify_amendment_revision_at: revisionAt,
    shopify_amendment_revision_hash: amendmentFingerprint(snapshotAt(o.externalOrderId, revisionAt), []),
  }));

/** One orders/updated receipt through the production ledger writer, then failed by it. */
async function receipt(o: O, updatedAt: string, receivedMinutesAgo: number, status: 'failed' | 'received' = 'failed') {
  const eventId = crypto.randomUUID();
  await withTenant(o.s.shopId, async (trx) => {
    await WebhookLedgerService.recordReceived({
      shopId: o.s.shopId, integration: 'shopify', externalEventId: eventId, eventType: 'orders/updated',
      payload: { admin_graphql_api_id: `gid://shopify/Order/${o.externalOrderId}`, updated_at: updatedAt },
      idempotencyKey: `shopify:${eventId}`,
    }, trx);
    if (status === 'failed') await WebhookLedgerService.markFailed({ shopId: o.s.shopId, integration: 'shopify', externalEventId: eventId }, 'SOURCE_UNAVAILABLE', trx);
    await trx('integration_webhook_events').where({ shop_id: o.s.shopId, external_event_id: eventId })
      .update({ received_at: minutesAgo(receivedMinutesAgo) });
  });
  return eventId;
}

const statusOf = (o: O, eventId: string) => withTenant(o.s.shopId, (trx) =>
  trx('integration_webhook_events').where({ shop_id: o.s.shopId, external_event_id: eventId }).first('processing_status'))
  .then((r: any) => r.processing_status as string);

const held = (o: O) => withTenant(o.s.shopId, (trx) =>
  trx('orders as o').where({ 'o.shop_id': o.s.shopId, 'o.lasyncro_order_id': o.orderId })
    .first(trx.raw(`${pendingShopifyOrderUpdateSql('o')} AS held`)))
  .then((r: any) => r.held as boolean);

const effects = (o: O) => withTenant(o.s.shopId, async (trx) => ({
  order: await trx('orders').where({ shop_id: o.s.shopId, lasyncro_order_id: o.orderId })
    .first('aggregate_version', 'shopify_amendment_revision_at', 'shopify_amendment_pending'),
  events: Number((await trx('domain_events').where({ shop_id: o.s.shopId }).count('* as n').first() as any).n),
  intents: Number((await trx('order_reconciliation_intents').where({ shop_id: o.s.shopId }).count('* as n').first() as any).n),
  lines: await trx('order_line_items').where({ lasyncro_order_id: o.orderId }).select('*'),
}));

const alerts = (o: O) => withTenant(o.s.shopId, (trx) =>
  trx('alerts').where({ shop_id: o.s.shopId, entity_id: o.orderId, alert_type: 'shopify_order_update_unresolved' })
    .select('is_active', 'resolved_at'));

/** Provider-boundary stand-in for attributeOrderUpdate: a fresh snapshot at `updatedAt`. */
function provider(o: O, updatedAt: () => string) {
  const calls: any[] = [];
  const attribute = async (envelope: any) => {
    calls.push(envelope);
    return { snapshot: snapshotAt(o.externalOrderId, updatedAt()), agreements: [],
      installationId: o.s.installationId, shopDomain: o.s.shopDomain };
  };
  return { attribute, calls };
}

describe('Shopify orders/updated failed-receipt recovery', () => {
  it('resolves only receipts the applied snapshot covers, exactly once, and preserves newer ones', async () => {
    const s = await shop();
    const o = await order(s, T(20));
    const r1 = await receipt(o, T(40), OLD + 30);
    const r2 = await receipt(o, T(20), OLD + 20);
    const r3 = await receipt(o, T(5), OLD);          // newer than the snapshot Shopify returns
    expect(await held(o)).toBe(true);
    const before = await effects(o);

    let revision = T(20);
    const p = provider(o, () => revision);
    const [a, b] = await Promise.all([
      recoverShopifyOrderUpdatesForShop(s.shopId, { now: NOW, attribute: p.attribute }),
      recoverShopifyOrderUpdatesForShop(s.shopId, { now: NOW, attribute: p.attribute }),
    ]);
    expect(a.resolved + b.resolved).toBe(2);
    expect(p.calls).toHaveLength(1);                    // the durable claim admits one runtime per order
    // The provider is asked for a snapshot at least as new as the oldest unresolved receipt.
    expect(p.calls[0]).toMatchObject({
      shopId: s.shopId, shopDomain: s.shopDomain, eventType: 'orders/updated',
      rawPayload: { admin_graphql_api_id: `gid://shopify/Order/${o.externalOrderId}`, updated_at: T(40) },
    });

    expect([await statusOf(o, r1), await statusOf(o, r2), await statusOf(o, r3)])
      .toEqual(['processed', 'processed', 'failed']);
    expect(await held(o)).toBe(true);                   // r3 still unresolved: the hold stays
    expect(await effects(o)).toEqual(before);           // reconcile fenced the applied revision: no second effect

    // Later Shopify state reflected in the order: r3 is now covered and the hold clears.
    revision = T(2);
    await fence(o, T(2));
    const after = await effects(o);
    expect(await recoverShopifyOrderUpdatesForShop(s.shopId, { now: later(RETRY - 1), attribute: p.attribute }))
      .toMatchObject({ examined: 0 });                  // r3 was just attempted: not before the retry interval
    const c = await recoverShopifyOrderUpdatesForShop(s.shopId, { now: later(RETRY), attribute: p.attribute });
    expect(c.resolved).toBe(1);
    expect(await statusOf(o, r3)).toBe('processed');
    expect(await held(o)).toBe(false);
    expect(await effects(o)).toEqual(after);

    // Nothing left: no further provider reads.
    const calls = p.calls.length;
    expect(await recoverShopifyOrderUpdatesForShop(s.shopId, { now: later(3 * RETRY), attribute: p.attribute }))
      .toMatchObject({ examined: 0, resolved: 0 });
    expect(p.calls.length).toBe(calls);
  });

  it('keeps receipts and the hold on provider failure, alerts once past the threshold, and clears the alert on recovery', async () => {
    const s = await shop();
    const o = await order(s, T(10));
    const ageMinutes = SHOPIFY_ORDER_UPDATE_RECOVERY.alertAfterMs / 60_000 + 1;
    const r = await receipt(o, T(10), ageMinutes);
    const before = await effects(o);

    const failing = async () => { throw new Error('SHOPIFY_ORDER_UPDATE_STALE_SNAPSHOT'); };
    for (let i = 0; i < 3; i++) {
      const out = await recoverShopifyOrderUpdatesForShop(s.shopId, { now: later(i * RETRY), attribute: failing });
      expect(out).toMatchObject({ resolved: 0, failed: 1 });
      expect(await recoverShopifyOrderUpdatesForShop(s.shopId, { now: later(i * RETRY + 60_000), attribute: failing }))
        .toMatchObject({ examined: 0 });                // bounded: one attempt per retry interval
    }
    expect(await statusOf(o, r)).toBe('failed');
    expect(await held(o)).toBe(true);
    expect(await effects(o)).toEqual(before);
    expect(await alerts(o)).toEqual([{ is_active: true, resolved_at: null }]);

    const p = provider(o, () => T(10));
    expect((await recoverShopifyOrderUpdatesForShop(s.shopId, { now: later(3 * RETRY), attribute: p.attribute })).resolved).toBe(1);
    expect(await held(o)).toBe(false);
    expect(await alerts(o)).toEqual([expect.objectContaining({ is_active: false, resolved_at: expect.any(Date) })]);
  });

  it('never resolves when Shopify authority is lost, however old the receipt', async () => {
    const s = await shop();
    const o = await order(s, T(10));
    const r = await receipt(o, T(10), 60 * 24 * 30);
    await withTenant(s.shopId, (trx) => trx('shopify_app_installations').where({ id: s.installationId })
      .update({ uninstalled_at: NOW }));

    const p = provider(o, () => T(10));
    const out = await recoverShopifyOrderUpdatesForShop(s.shopId, { now: NOW, attribute: p.attribute });
    expect(out).toMatchObject({ resolved: 0, failed: 1 });
    expect(await statusOf(o, r)).toBe('failed');
    expect(await held(o)).toBe(true);
  });

  it('leaves receipts inside the redelivery grace to Shopify', async () => {
    const s = await shop();
    const o = await order(s, T(10));
    const failedNow = await receipt(o, T(10), 0);
    const inFlight = await receipt(o, T(10), 0, 'received');
    const p = provider(o, () => T(10));
    expect(await recoverShopifyOrderUpdatesForShop(s.shopId, { now: NOW, attribute: p.attribute }))
      .toMatchObject({ examined: 0 });
    expect(p.calls).toHaveLength(0);
    expect([await statusOf(o, failedNow), await statusOf(o, inFlight)]).toEqual(['failed', 'received']);
  });

  it('runs from the existing worker scheduling over list_shopify_billed_tenants()', async () => {
    const s = await shop();
    await withTenant(s.shopId, (trx) => trx('shop_subscriptions').insert({
      shop_id: s.shopId, tier: 'starter', status: 'active', billing_interval: 'monthly',
      billing_currency: 'USD', billing_provider: 'shopify', allow_overage: true, extra_seats: 0,
    }));
    const o = await order(s, T(10));
    const r = await receipt(o, T(10), OLD);
    const p = provider(o, () => T(10));
    // One cycle serves a bounded, rotating window of billed tenants; the database may hold more than one
    // window, so this tenant is owed a pass within ceil(billed / window) cycles.
    const billed = (await systemQuery(db.raw('SELECT shop_id FROM public.list_shopify_billed_tenants()'))).rows.length;
    let resolved = 0;
    for (let i = 0; i < Math.ceil(billed / SHOPIFY_ORDER_UPDATE_RECOVERY.shopsPerCycle); i++) {
      resolved += (await runShopifyOrderUpdateRecoveryCycle({ now: NOW, attribute: p.attribute })).resolved;
    }
    expect(resolved).toBeGreaterThanOrEqual(1);
    expect(await statusOf(o, r)).toBe('processed');

    const bootstrap = readFileSync(join(__dirname, '../../../apps/backend/src/bootstrap/workers.ts'), 'utf8');
    expect(bootstrap).toContain("import('../workers/shopifyOrderUpdateRecovery.worker.js')");
  });
  it('a permanently failing order cannot starve other orders of the same tenant', async () => {
    const s = await shop();
    const poison: O[] = [];
    for (let i = 0; i < SHOPIFY_ORDER_UPDATE_RECOVERY.ordersPerShop; i++) {
      const o = await order(s, T(10));
      // A committed revision equal to the snapshot's but with different content: reconcile refuses (REVISION_CONFLICT).
      await withTenant(s.shopId, (trx) => trx('orders').where({ lasyncro_order_id: o.orderId })
        .update({ shopify_amendment_revision_hash: amendmentFingerprint({ ...snapshotAt(o.externalOrderId, T(10)), currencyCode: 'EUR' }, []) }));
      await receipt(o, T(10), OLD + 100 - i);           // oldest receipts in the tenant
      poison.push(o);
    }
    const good = await order(s, T(10));
    const r = await receipt(good, T(10), OLD);
    const byOrder = new Map([...poison, good].map((o) => [`gid://shopify/Order/${o.externalOrderId}`, o]));
    const attribute = async (envelope: any) => {
      const o = byOrder.get(envelope.rawPayload.admin_graphql_api_id)!;
      return { snapshot: snapshotAt(o.externalOrderId, T(10)), agreements: [],
        installationId: s.installationId, shopDomain: s.shopDomain };
    };

    const first = await recoverShopifyOrderUpdatesForShop(s.shopId, { now: NOW, attribute });
    expect(first).toMatchObject({ examined: SHOPIFY_ORDER_UPDATE_RECOVERY.ordersPerShop, failed: SHOPIFY_ORDER_UPDATE_RECOVERY.ordersPerShop });
    const second = await recoverShopifyOrderUpdatesForShop(s.shopId, { now: later(60_000), attribute });
    expect(second).toMatchObject({ examined: 1, resolved: 1 });
    expect(await statusOf(good, r)).toBe('processed');
    for (const o of poison) expect(await held(o)).toBe(true);   // still held, never released by age
  });

  it('a provider failure ends the tenant pass, and the next pass starts with the order not yet tried', async () => {
    const s = await shop();
    const a = await order(s, T(10));
    const b = await order(s, T(10));
    await receipt(a, T(10), OLD + 10);
    const rb = await receipt(b, T(10), OLD);
    const seen: string[] = [];
    const throttled = async (envelope: any) => {
      seen.push(envelope.rawPayload.admin_graphql_api_id);
      throw new Error('SHOPIFY_ORDER_SNAPSHOT_INCOMPLETE:PROVIDER_ERRORS');
    };
    expect(await recoverShopifyOrderUpdatesForShop(s.shopId, { now: NOW, attribute: throttled }))
      .toMatchObject({ examined: 1, failed: 1 });
    expect(seen).toEqual([`gid://shopify/Order/${a.externalOrderId}`]);

    const p = provider(b, () => T(10));
    expect(await recoverShopifyOrderUpdatesForShop(s.shopId, { now: later(60_000), attribute: p.attribute }))
      .toMatchObject({ examined: 1, resolved: 1 });
    expect(await statusOf(b, rb)).toBe('processed');
  });

  it('applies a real Shopify amendment through recovery exactly once, without inventory or custody effects', async () => {
    const fx = await fixture();
    const shopId = fx.shop.shopId;
    const v = fx.variants[0];
    const shopDomain = (await withTenant(shopId, (trx) => trx('integrations')
      .where({ shop_id: shopId, platform: 'shopify' }).first('platform_shop_name'))).platform_shop_name as string;
    const s = await connect(shopId, shopDomain);
    const orderId = await seedOrder(shopId, v, 3);
    const externalOrderId = (await withTenant(shopId, (trx) => trx('external_order_identity_map')
      .where({ shop_id: shopId, lasyncro_order_id: orderId }).first('external_order_id'))).external_order_id as string;
    const lineGid = `gid://shopify/LineItem/${externalOrderId}`;
    await withTenant(shopId, async (trx) => {
      await trx('order_line_items').where({ lasyncro_order_id: orderId })
        .update({ external_line_item_id: lineGid, platform: 'shopify', line_total: '30.00' });
      await trx('order_revenue_units').insert({
        lasyncro_revenue_unit_id: crypto.randomUUID(), lasyncro_order_id: orderId, lasyncro_product_id: v.lasyncro_product_id,
        lasyncro_variant_id: v.lasyncro_variant_id, sku: null, title: 'oux line', quantity: 3, fulfilled_quantity: 0,
        unit_price: '10.00', line_total: '30.00', estimated_unit_cost: '1.00',
      });
    });
    const o: O = { s, orderId, externalOrderId };
    const r1 = await receipt(o, T(30), OLD + 20);

    // Shopify: placed with 3, edited +2 (merchant added two units); snapshot at T(20).
    const usd = (amount: string) => ({ shopMoney: { amount, currencyCode: 'USD' } });
    const sale = (id: string, quantity: number, amount: string) => ({ node: {
      id, actionType: 'ORDER', lineType: 'PRODUCT', quantity, lineItem: { id: lineGid },
      totalAmount: usd(amount), totalTaxAmount: usd('0.00'),
      totalDiscountAmountBeforeTaxes: usd('0.00'), totalDiscountAmountAfterTaxes: usd('0.00') } });
    const agreements = [
      { id: 'gid://shopify/OrderAgreement/1', reason: 'ORDER', happenedAt: T(60),
        sales: { edges: [sale('gid://shopify/ProductSale/1', 3, '30.00')], pageInfo: { hasNextPage: false } } },
      { id: 'gid://shopify/OrderEditAgreement/2', reason: 'ORDER_EDIT', happenedAt: T(20),
        sales: { edges: [sale('gid://shopify/ProductSale/2', 2, '20.00')], pageInfo: { hasNextPage: false } } },
    ];
    const snapshot = {
      id: `gid://shopify/Order/${externalOrderId}`, updatedAt: T(20), currencyCode: 'USD', shippingAddress: null,
      currentSubtotalPriceSet: usd('50.00'), currentTotalPriceSet: usd('50.00'),
      currentTotalTaxSet: usd('0.00'), currentTotalDiscountsSet: usd('0.00'),
      lineItems: { edges: [{ node: { id: lineGid, title: 'oux line', quantity: 5, currentQuantity: 5, sku: null } }],
        pageInfo: { hasNextPage: false } },
    };
    const calls: any[] = [];
    const attribute = async (envelope: any) => {
      calls.push(envelope);
      return { snapshot, agreements, installationId: s.installationId, shopDomain };
    };

    const physical = () => withTenant(shopId, async (trx) => ({
      truth: await trx('inventory_truth').where({ shop_id: shopId }).orderBy(['lasyncro_variant_id', 'location_code'])
        .select('location_code', 'on_hand_quantity', 'reserved_quantity', 'committed_quantity', 'available_quantity'),
      movements: Number((await trx('inventory_movements').where({ shop_id: shopId }).count('* as n').first() as any).n),
      allocations: await trx('pick_reservation_allocations').where({ shop_id: shopId }).select('*'),
      units: Number((await trx('inventory_units').where({ shop_id: shopId }).count('* as n').first() as any).n),
      unitStatus: Number((await trx('inventory_unit_status').where({ shop_id: shopId }).count('* as n').first() as any).n),
    }));
    const commercial = () => withTenant(shopId, async (trx) => ({
      lines: await trx('order_line_items').where({ lasyncro_order_id: orderId }).select('quantity', 'line_total'),
      order: await trx('orders').where({ lasyncro_order_id: orderId })
        .first('aggregate_version', 'shopify_amendment_revision_at', 'shopify_amendment_pending'),
      applied: Number((await trx('domain_events').where({ shop_id: shopId, event_type: 'orders/amendment_applied' })
        .count('* as n').first() as any).n),
      intents: Number((await trx('order_reconciliation_intents').where({ shop_id: shopId, lasyncro_order_id: orderId })
        .count('* as n').first() as any).n),
    }));

    const physicalBefore = await physical();
    const before = await commercial();
    expect(await held(o)).toBe(true);

    const [x, y] = await Promise.all([
      recoverShopifyOrderUpdatesForShop(shopId, { now: NOW, attribute }),
      recoverShopifyOrderUpdatesForShop(shopId, { now: NOW, attribute }),
    ]);
    expect(x.resolved + y.resolved).toBe(1);
    expect(calls).toHaveLength(1);
    const applied = await commercial();
    expect(applied.lines).toEqual([{ quantity: 5, line_total: expect.stringMatching(/^50\.0+$/) }]);
    expect(applied.order.aggregate_version).toBe(before.order.aggregate_version + 1);
    expect(new Date(applied.order.shopify_amendment_revision_at).toISOString()).toBe(T(20));
    expect(applied.order.shopify_amendment_pending).toBeNull();
    expect({ applied: applied.applied, intents: applied.intents })
      .toEqual({ applied: before.applied + 1, intents: before.intents + 1 });
    expect(await statusOf(o, r1)).toBe('processed');
    expect(await held(o)).toBe(false);

    // A late, older failure re-drives recovery against the same Shopify revision: no second effect.
    const r2 = await receipt(o, T(25), OLD);
    expect((await recoverShopifyOrderUpdatesForShop(shopId, { now: later(RETRY), attribute })).resolved).toBe(1);
    expect(await statusOf(o, r2)).toBe('processed');
    expect(await commercial()).toEqual(applied);
    expect(await physical()).toEqual(physicalBefore);   // amendment of an unallocated order: no inventory or custody effect
  });
  it('recovers a batched order onto the canonical amendment hold without touching batch, allocations or custody', async () => {
    const fx = await fixture();
    const shopId = fx.shop.shopId;
    const shopDomain = (await withTenant(shopId, (trx) => trx('integrations')
      .where({ shop_id: shopId, platform: 'shopify' }).first('platform_shop_name'))).platform_shop_name as string;
    const s = await connect(shopId, shopDomain);
    const { batchId } = await release(fx);
    const orderId = (await withTenant(shopId, (trx) => trx('pick_batch_orders as bo')
      .join('order_line_items as l', 'l.lasyncro_order_id', 'bo.lasyncro_order_id')
      .where({ 'bo.shop_id': shopId, 'bo.pick_batch_id': batchId, 'l.lasyncro_variant_id': fx.variants[0].lasyncro_variant_id })
      .first('bo.lasyncro_order_id'))).lasyncro_order_id as string;
    const externalOrderId = (await withTenant(shopId, (trx) => trx('external_order_identity_map')
      .where({ shop_id: shopId, lasyncro_order_id: orderId }).first('external_order_id'))).external_order_id as string;
    const lineGid = `gid://shopify/LineItem/${externalOrderId}`;
    await withTenant(shopId, (trx) => trx('order_line_items').where({ lasyncro_order_id: orderId })
      .update({ external_line_item_id: lineGid, platform: 'shopify' }));
    const o: O = { s, orderId, externalOrderId };
    const r = await receipt(o, T(20), OLD);             // failed delivery; Shopify has stopped retrying

    // Shopify: placed with 2, edited +1, snapshot at T(20).
    const usd = (amount: string) => ({ shopMoney: { amount, currencyCode: 'USD' } });
    const sale = (id: string, quantity: number) => ({ node: {
      id, actionType: 'ORDER', lineType: 'PRODUCT', quantity, lineItem: { id: lineGid },
      totalAmount: usd((10 * quantity).toFixed(2)), totalTaxAmount: usd('0.00') } });
    const agreements = [
      { id: 'gid://shopify/OrderAgreement/1', reason: 'ORDER', happenedAt: T(60),
        sales: { edges: [sale('gid://shopify/ProductSale/1', 2)], pageInfo: { hasNextPage: false } } },
      { id: 'gid://shopify/OrderEditAgreement/2', reason: 'ORDER_EDIT', happenedAt: T(20),
        sales: { edges: [sale('gid://shopify/ProductSale/2', 1)], pageInfo: { hasNextPage: false } } },
    ];
    const snapshot = {
      id: `gid://shopify/Order/${externalOrderId}`, updatedAt: T(20), currencyCode: 'USD', shippingAddress: null,
      currentSubtotalPriceSet: usd('30.00'), currentTotalPriceSet: usd('30.00'),
      currentTotalTaxSet: usd('0.00'), currentTotalDiscountsSet: usd('0.00'),
      lineItems: { edges: [{ node: { id: lineGid, quantity: 3, currentQuantity: 3, unfulfilledQuantity: 3 } }],
        pageInfo: { hasNextPage: false } },
    };
    const attribute = async () => ({ snapshot, agreements, installationId: s.installationId, shopDomain });

    const physical = () => withTenant(shopId, async (trx) => ({
      truth: await trx('inventory_truth').where({ shop_id: shopId }).orderBy(['lasyncro_variant_id', 'location_code'])
        .select('location_code', 'on_hand_quantity', 'reserved_quantity', 'committed_quantity', 'available_quantity'),
      movements: Number((await trx('inventory_movements').where({ shop_id: shopId }).count('* as n').first() as any).n),
      allocations: await trx('pick_reservation_allocations').where({ shop_id: shopId }).orderBy('allocation_id').select('*'),
      batchOrders: await trx('pick_batch_orders').where({ shop_id: shopId }).orderBy('lasyncro_order_id').select('*'),
      units: Number((await trx('inventory_units').where({ shop_id: shopId }).count('* as n').first() as any).n),
    }));
    const lines = () => withTenant(shopId, (trx) => trx('order_line_items').where({ lasyncro_order_id: orderId })
      .select('quantity', 'line_total'));
    const physicalBefore = await physical();
    const linesBefore = await lines();
    expect(await held(o)).toBe(true);

    expect(await recoverShopifyOrderUpdatesForShop(shopId, { now: NOW, attribute })).toMatchObject({ resolved: 1 });
    expect(await statusOf(o, r)).toBe('processed');
    expect(await held(o)).toBe(false);                  // receipt hold resolved…
    expect(await lines()).toEqual(linesBefore);         // …the batched order is not rewritten…
    const pending = (await withTenant(shopId, (trx) => trx('orders').where({ lasyncro_order_id: orderId })
      .first('shopify_amendment_pending'))).shopify_amendment_pending;
    expect(pending).toMatchObject({ revision: T(20), kind: 'changed_items',
      changes: [{ externalLineItemId: lineGid, previousQuantity: 2, targetQuantity: 3, delta: 1 }] });
    expect(await withTenant(shopId, (trx) => getOrderPackEligibility(trx, {
      shopId, pickBatchId: batchId, lasyncroOrderId: orderId,
    }))).toMatchObject({ packable: false, amendmentHold: 'changed_items' }); // …the canonical hold blocks Pack
    expect(await physical()).toEqual(physicalBefore);
  });
});

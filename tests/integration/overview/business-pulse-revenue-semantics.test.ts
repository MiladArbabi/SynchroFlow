// tests/integration/overview/business-pulse-revenue-semantics.test.ts
//
// OV-DATA-03 — RED-first financial semantics for Overview Business Pulse.
//
// Uses the canonical disposable synchroflow_test_* backend-integration harness.
// These assertions exercise real Postgres date/RLS/view/upsert behavior rather
// than mocking SQL semantics in JS.

import crypto from 'crypto';

import { getOverviewPulse } from 'api-src/services/overview-ft2/overviewPulse.resolver';
import { projectRevenueDaily } from 'api-src/projections/orderRevenueDailyProjection';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';

type SeedRevenueOrderInput = {
  shopId: number;
  orderCreatedAt: Date;
  revenueUnitCreatedAt?: Date;
  paymentState?: 'paid' | 'unpaid';
  quantity?: number;
  unitPrice?: string;
  isAtRisk?: boolean;
};

async function createShop(timezone = 'UTC'): Promise<number> {
  const unique = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `ov-data-03-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });

  await withTenant(shopId, (trx) =>
    trx('shops')
      .where({ id: shopId })
      .update({ timezone })
  );

  return shopId;
}

async function seedRevenueOrder({
  shopId,
  orderCreatedAt,
  revenueUnitCreatedAt = orderCreatedAt,
  paymentState = 'paid',
  quantity = 1,
  unitPrice = '100.00',
  isAtRisk = false,
}: SeedRevenueOrderInput): Promise<{ orderId: string; revenueUnitId: string }> {
  const orderId = crypto.randomUUID();
  const productId = crypto.randomUUID();
  const variantId = crypto.randomUUID();
  const revenueUnitId = crypto.randomUUID();
  const unique = crypto.randomBytes(6).toString('hex');
  const lineTotal = (quantity * Number(unitPrice)).toFixed(2);

  await withTenant(shopId, async (trx) => {
    await trx('products').insert({
      lasyncro_product_id: productId,
      shop_id: shopId,
      sku: `ov-data-03-product-${unique}`,
      title: `OV-DATA-03 product ${unique}`,
      status: 'active',
      product_type: 'physical',
    });

    await trx('variants').insert({
      lasyncro_variant_id: variantId,
      lasyncro_product_id: productId,
      shop_id: shopId,
      sku: `ov-data-03-variant-${unique}`,
      title: `OV-DATA-03 variant ${unique}`,
      unit_cost: '10.00',
      status: 'active',
    });

    await trx('orders').insert({
      lasyncro_order_id: orderId,
      shop_id: shopId,
      payment_state: paymentState,
      currency: 'USD',
      total_price: lineTotal,
      subtotal_price: lineTotal,
      total_tax: '0.00',
      order_created_at: orderCreatedAt,
      order_updated_at: orderCreatedAt,
      created_at: orderCreatedAt,
      updated_at: orderCreatedAt,
    });

    await trx('order_revenue_units').insert({
      lasyncro_revenue_unit_id: revenueUnitId,
      lasyncro_order_id: orderId,
      lasyncro_product_id: productId,
      lasyncro_variant_id: variantId,
      sku: `ov-data-03-variant-${unique}`,
      title: `OV-DATA-03 revenue unit ${unique}`,
      quantity,
      unit_price: unitPrice,
      line_total: lineTotal,
      estimated_unit_cost: '10.00',
      created_at: revenueUnitCreatedAt,
      updated_at: revenueUnitCreatedAt,
    });

    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_risk_snapshot').insert({
      lasyncro_order_id: orderId,
      aggregate_version: 1,
      shop_id: shopId,
      is_inventory_blocked: false,
      is_customer_blocked: false,
      is_operational_blocked: false,
      is_at_risk: isAtRisk,
      inventory_blocked_revenue: '0.00',
      order_health_score: 0,
      aging_risk_component: 0,
      sla_risk_component: 0,
      inventory_risk_component: 0,
      customer_risk_component: 0,
      operational_risk_component: 0,
      evaluated_at: revenueUnitCreatedAt,
    });
  });

  return { orderId, revenueUnitId };
}

async function refundRevenueUnit(shopId: number, revenueUnitId: string, quantity: number): Promise<void> {
  await withTenant(shopId, (trx) =>
    trx('refund_execution_line_items').insert({
      lasyncro_refund_line_item_id: crypto.randomUUID(),
      lasyncro_revenue_unit_id: revenueUnitId,
      refunded_quantity: quantity,
      refunded_amount: null,
      source: 'refund_webhook',
    })
  );
}

async function runProjection(shopId: number, eventAnchor = new Date('2026-09-01T12:00:00.000Z')): Promise<void> {
  await withTenant(shopId, (trx) =>
    projectRevenueDaily(trx, String(shopId), 1, eventAnchor)
  );
}

async function revenueRows(shopId: number) {
  return withTenant(shopId, (trx) =>
    trx('revenue_projection_daily')
      .where({ shop_id: shopId })
      .orderBy('revenue_date', 'asc')
      .select('revenue_date', 'gross_revenue', 'order_count', 'at_risk_revenue')
  );
}

async function seedRevenueProjectionRows(
  shopId: number,
  rows: { revenueDate: string; grossRevenue: string }[]
): Promise<void> {
  await withTenant(shopId, (trx) =>
    trx('revenue_projection_daily').insert(
      rows.map((row) => ({
        shop_id: shopId,
        revenue_date: row.revenueDate,
        gross_revenue: row.grossRevenue,
        order_count: '1',
        at_risk_revenue: '0.00',
        evaluated_at: new Date('2026-03-10T12:00:00.000Z'),
      }))
    )
  );
}

describe('OV-DATA-03 revenue_projection_daily semantics', () => {
  it('revenue view isolates tenants without an explicit shop filter', async () => {
    const shopA = await createShop();
    const shopB = await createShop();
    const day = new Date('2026-09-01T10:00:00.000Z');

    const a = await seedRevenueOrder({
      shopId: shopA, orderCreatedAt: day,
    });

    const b = await seedRevenueOrder({
      shopId: shopB, orderCreatedAt: day,
    });

    for (const [shopId, own, foreign] of [
      [shopA, a, b],
      [shopB, b, a],
    ] as const) {
      const rows = await withTenant(shopId, trx =>
        trx('order_revenue_units_net')
          .whereIn('lasyncro_order_id', [
            own.orderId, foreign.orderId,
          ])
          .pluck('lasyncro_order_id')
      );

      expect(rows).toEqual([own.orderId]);
    }
  });

  it('OV-REV-01 counts only paid orders', async () => {
    const shopId = await createShop('UTC');
    const day = new Date('2026-09-01T10:00:00.000Z');

    await seedRevenueOrder({ shopId, orderCreatedAt: day, paymentState: 'paid', unitPrice: '100.00' });
    await seedRevenueOrder({ shopId, orderCreatedAt: day, paymentState: 'unpaid', unitPrice: '70.00' });

    await runProjection(shopId);

    const rows = await revenueRows(shopId);
    expect(rows).toEqual([
      expect.objectContaining({
        revenue_date: '2026-09-01',
        gross_revenue: '100.00',
        order_count: '1',
      }),
    ]);
  });

  it('OV-REV-02/03 buckets by merchant-local orders.order_created_at, not revenue-unit created_at', async () => {
    const shopId = await createShop('America/New_York');

    await seedRevenueOrder({
      shopId,
      orderCreatedAt: new Date('2026-03-10T03:30:00.000Z'),
      revenueUnitCreatedAt: new Date('2026-03-10T12:00:00.000Z'),
      paymentState: 'paid',
      unitPrice: '120.00',
    });

    await runProjection(shopId);

    const rows = await revenueRows(shopId);
    expect(rows).toEqual([
      expect.objectContaining({
        revenue_date: '2026-03-09',
        gross_revenue: '120.00',
        order_count: '1',
      }),
    ]);
  });

  it('OV-REV-04 uses order_revenue_units_net.net_revenue, net of recorded refunds', async () => {
    const shopId = await createShop('UTC');
    const { revenueUnitId } = await seedRevenueOrder({
      shopId,
      orderCreatedAt: new Date('2026-09-01T10:00:00.000Z'),
      paymentState: 'paid',
      quantity: 2,
      unitPrice: '50.00',
    });
    await refundRevenueUnit(shopId, revenueUnitId, 1);

    await runProjection(shopId);

    const rows = await revenueRows(shopId);
    expect(rows).toEqual([
      expect.objectContaining({
        revenue_date: '2026-09-01',
        gross_revenue: '50.00',
        order_count: '1',
      }),
    ]);
  });

  it('OV-REV-05 recomputation refreshes existing aggregate values on conflict', async () => {
    const shopId = await createShop('UTC');
    const day = new Date('2026-09-01T10:00:00.000Z');

    await seedRevenueOrder({
      shopId,
      orderCreatedAt: day,
      paymentState: 'paid',
      unitPrice: '100.00',
      isAtRisk: true,
    });
    await runProjection(shopId, new Date('2026-09-01T12:00:00.000Z'));

    await seedRevenueOrder({
      shopId,
      orderCreatedAt: day,
      paymentState: 'paid',
      unitPrice: '75.00',
      isAtRisk: true,
    });
    await runProjection(shopId, new Date('2026-09-01T13:00:00.000Z'));

    const rows = await revenueRows(shopId);
    expect(rows).toEqual([
      expect.objectContaining({
        revenue_date: '2026-09-01',
        gross_revenue: '175.00',
        order_count: '2',
        at_risk_revenue: '175.00',
      }),
    ]);
  });

  it('OV-REV-06 selects today/yesterday from the merchant-local calendar date', async () => {
    const shopId = await createShop('America/New_York');

    // P6-B C3: Overview adds up the sales; stored daily rows, here deliberately wrong, are not read.
    for (const [day, unitPrice] of [['2026-03-08', '90.00'], ['2026-03-09', '250.00'], ['2026-03-10', '999.00']]) {
      await seedRevenueOrder({ shopId, orderCreatedAt: new Date(`${day}T16:00:00.000Z`), unitPrice });
    }
    await seedRevenueProjectionRows(shopId, [{ revenueDate: '2026-03-09', grossRevenue: '1.00' }]);

    const pulse = await getOverviewPulse(shopId, new Date('2026-03-10T03:30:00.000Z'));

    expect(pulse.revenueToday).toBe(250);
    expect(pulse.revenueDeltaVsYesterday).toBe(160);
  });

  // P6-B C4. An amended order keeps its net revenue in six decimals, in the event that recorded the amendment.
  async function seedAmendedOrder(shopId: number, at: string, netRevenue: string): Promise<void> {
    const orderCreatedAt = new Date(at), hash = crypto.randomBytes(32).toString('hex');
    const { orderId, revenueUnitId } = await seedRevenueOrder({ shopId, orderCreatedAt, unitPrice: '10.00' });
    await withTenant(shopId, async (trx) => {
      const { variantId } = await trx('order_revenue_units').where({ lasyncro_revenue_unit_id: revenueUnitId }).first('lasyncro_variant_id as variantId');
      await trx('orders').where({ lasyncro_order_id: orderId }).update({ shopify_amendment_revision_at: orderCreatedAt, shopify_amendment_revision_hash: hash });
      await trx('domain_events').insert({ shop_id: shopId, event_type: 'orders/amendment_applied', event_version: 1, event_time: orderCreatedAt,
        external_event_id: `system:shopify:${hash}:amendment`, event_payload: { id: orderId, variant_financials: [{ variantId, netQuantity: 1, netRevenue }] } });
    });
  }
  const NOW = new Date('2026-09-02T12:00:00.000Z'), TODAY = '2026-09-02T10:00:00.000Z', YESTERDAY = '2026-09-01T10:00:00.000Z';
  const shown = async (shopId: number) => { const p = await getOverviewPulse(shopId, NOW); return [p.revenueToday, p.revenueDeltaVsYesterday]; };
  const daily = async (shopId: number) => { await runProjection(shopId); return (await revenueRows(shopId)).map((r) => [r.revenue_date, r.gross_revenue, r.order_count, r.at_risk_revenue]); };

  it.each([
    ['one sale a day', ['10.004000'], ['9.996000'], [10, 0], ['10.00', '10.00']],
    ['sales that are rounded only after they are added up', ['5.002000', '5.002000'], ['3.335000', '3.335000', '3.335000'], [10, -0.01], ['10.01', '10.00']],
    ['a difference that floating point does not give exactly', ['19.900000'], ['19.800000'], [19.9, 0.1], ['19.80', '19.90']],
  ])('OV-REV-07 a day is rounded to two decimals, and the difference is of those amounts: %s', async (_name, today, yesterday, overview, stored) => {
    const shopId = await createShop('UTC');
    for (const amount of today) await seedAmendedOrder(shopId, TODAY, amount);
    for (const amount of yesterday) await seedAmendedOrder(shopId, YESTERDAY, amount);
    expect(await shown(shopId)).toEqual(overview);
    expect((await daily(shopId)).map((row) => row[1])).toEqual(stored);
  });

  it.each([
    ['still at risk', [true, true, true], '40.00'],
    ['no longer at risk', [true, true, false], '0.00'],
    ['at risk since the last one', [false, false, true], '40.00'],
  ])('OV-REV-08 a sale counts once, whatever the number of risk snapshots: %s', async (_name, risks, atRisk) => {
    const shopId = await createShop('UTC');
    const { orderId } = await seedRevenueOrder({ shopId, orderCreatedAt: new Date(TODAY), unitPrice: '40.00', isAtRisk: risks[0] });
    await withTenant(shopId, async (trx) => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      const first = await trx('order_risk_snapshot').where({ lasyncro_order_id: orderId }).first();
      for (const [i, is_at_risk] of risks.slice(1).entries()) await trx('order_risk_snapshot').insert({ ...first, aggregate_version: i + 2, is_at_risk });
    });
    expect(await shown(shopId)).toEqual([40, 40]);
    expect(await daily(shopId)).toEqual([['2026-09-02', '40.00', '1', atRisk]]);
  });
});

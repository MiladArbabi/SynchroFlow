/**
 * AMD-2 (GH-1388) — operator recovery for orders recorded before their financial figures were kept.
 *
 * Per order, from Shopify's present answer:
 *   figures   present value, collected, refunded and outstanding money, through the one financial writer.
 *   refunds   the money each refund returned.
 *   lines     an unamended order's line price after discounts, and one revenue unit per variant for all its lines.
 *             (An amended order already takes its revenue from Shopify's recorded evidence.)
 *
 * Dry run is the default. Execution needs named orders and the digest of a dry run, re-plans under the order lock
 * and rolls back every order if one is blocked or the plan changed. Never written here: inventory movements,
 * reservations, batches, scans, fulfilments, return jobs, creation totals, payment_state. A sale movement that
 * counted too few units is reported for a stock count, because movements are immutable.
 */
import { createHash } from 'crypto';
import type { Knex } from 'knex';
import { withTenant } from '@lasyncro/backend-core/db.js';

import { shopifyLineItemGid } from '../mappers/shopifyLineItemId.js';
import { enqueueShopSnapshotJob } from '../shop-snapshot/enqueueShopSnapshotJob.js';
import { refundMoney, updateRefundTotal } from './refundLineRecord.js';
import { GET_ORDER_FINANCIAL_RECOVERY_QUERY } from './shopify.queries.js';
import { resolveShopifyAdminCredentialForConsumer } from './shopifyAdminCredentialConsumer.service.js';
import { lockShopifyAdminCredentialRotation } from './shopifyAdminCredential.repository.js';
import { createShopifyGraphQLClient } from './shopifyClient.service.js';
import { assertActiveExecutionAuthority } from './shopifyIntegrationStatus.service.js';
import { compareOrderFinancials, FINANCIAL_COLUMNS, recordOrderFinancials } from './shopifyOrderFinancials.service.js';
import { collectShopifyOrderSnapshot } from './shopifyPagination.service.js';
import { lockShopifyUninstallHoldGuard } from './shopifyUninstallVerification.repository.js';

type UnitValues = { quantity: number; fulfilledQuantity: number; unitPrice: string; lineTotal: string };
export type FinancialRecoveryAction =
  | { kind: 'set_order_figures'; sourceUpdatedAt: string; to: Record<string, string | null> }
  | { kind: 'set_refund_amount'; refundExecutionId: string; externalRefundId: string; from: string;
      returned: string; pending: string }
  | { kind: 'set_line_price'; lineItemId: string; from: { unitPrice: string; lineTotal: string };
      to: { unitPrice: string; lineTotal: string } }
  | { kind: 'set_revenue_unit'; revenueUnitId: string; from: UnitValues; to: UnitValues; demandChange: number };

export type OrderFinancialRecoveryPlan = {
  externalOrderId: string;
  actions: FinancialRecoveryAction[];
  /** Any blocker stops execution. */
  blockers: string[];
  /** For a person to look at; nothing is written for them. */
  review: string[];
};

type Target = { externalOrderId: string; orderId: string };
type Evidence = { snapshot: any; detail: any } | { error: string };

/** Error codes only: provider and database messages may carry request detail. */
const code = (cause: unknown) =>
  /^[A-Z][A-Z0-9_]+(?::[A-Z0-9_]+)?/.exec(cause instanceof Error ? cause.message : '')?.[0] ?? 'UNKNOWN';
const money = (value: unknown) => Number(value).toFixed(2);

export async function runShopifyOrderFinancialRecovery(input: {
  shopId: number;
  /** Numeric Shopify order IDs. A dry run without them covers the oldest `limit` orders that need a look. */
  externalOrderIds?: string[];
  limit?: number;
  execute?: { planDigest: string };
}) {
  const { shopId, execute } = input;
  if (execute && !input.externalOrderIds?.length) throw new Error('ORDER_FINANCIAL_RECOVERY_ORDERS_REQUIRED');

  const { targets, remaining } = await withTenant(shopId, (trx) =>
    findTargets(trx, shopId, input.externalOrderIds, input.limit ?? 100)) as { targets: Target[]; remaining: number };

  // Shopify is read before any lock is taken.
  const { credential, evidence } = targets.length === 0
    ? { credential: null, evidence: new Map<string, Evidence>() }
    : await readShopify(shopId, targets);

  return await withTenant(shopId, async (trx) => {
    if (execute) {
      if (credential) {
        await lockShopifyAdminCredentialRotation(trx, shopId);
        await lockShopifyUninstallHoldGuard(trx, shopId);
        await assertActiveExecutionAuthority(trx, shopId, credential);
      }
      await trx('orders').where({ shop_id: shopId }).whereIn('lasyncro_order_id', targets.map((t) => t.orderId))
        .orderBy('lasyncro_order_id').forUpdate().select('lasyncro_order_id');
    }

    const orders: OrderFinancialRecoveryPlan[] = [];
    for (const target of targets) orders.push(await planOrder(trx, shopId, target, evidence.get(target.orderId)));

    const planDigest = createHash('sha256').update(JSON.stringify({
      shopId, orders: orders.map(({ externalOrderId, actions }) => ({ externalOrderId, actions })),
    })).digest('hex');
    const result = {
      mode: execute ? 'executed' as const : 'dry-run' as const, shopId, planDigest, orders, remaining,
      recoveredOrders: [] as string[],
      alreadyClean: orders.filter((o) => !o.actions.length && !o.blockers.length).map((o) => o.externalOrderId),
    };
    if (!execute) return result;

    const blocked = orders.filter((o) => o.blockers.length);
    if (blocked.length) {
      throw new Error(`ORDER_FINANCIAL_RECOVERY_BLOCKED:${blocked
        .map((o) => `${o.externalOrderId}=${o.blockers.join(',')}`).join(';')}`);
    }
    const work = orders.filter((o) => o.actions.length);
    if (work.length && execute.planDigest !== planDigest) throw new Error('ORDER_FINANCIAL_RECOVERY_PLAN_CHANGED');

    for (const order of work) {
      const target = targets.find((t) => t.externalOrderId === order.externalOrderId)!;
      const { snapshot } = evidence.get(target.orderId) as { snapshot: any };
      await executeOrder(trx, shopId, target, snapshot, order.actions, planDigest);
      result.recoveredOrders.push(order.externalOrderId);
    }
    if (work.length) await enqueueShopSnapshotJob(trx, shopId);
    return result;
  }) as {
    mode: 'dry-run' | 'executed'; shopId: number; planDigest: string; orders: OrderFinancialRecoveryPlan[];
    remaining: number; recoveredOrders: string[]; alreadyClean: string[];
  };
}

async function findTargets(trx: Knex.Transaction, shopId: number, wanted: string[] | undefined, limit: number) {
  const query = trx('external_order_identity_map as m')
    .join('orders as o', 'o.lasyncro_order_id', 'm.lasyncro_order_id')
    .where({ 'm.shop_id': shopId, 'o.shop_id': shopId, 'm.platform': 'shopify' });

  if (!wanted) {
    // Cheap and local; the per-order plan decides.
    query.whereRaw(`(o.total_received IS NULL
      OR EXISTS (SELECT 1 FROM refund_executions r
        WHERE r.lasyncro_order_id = o.lasyncro_order_id AND r.platform = 'shopify' AND r.returned_amount IS NULL)
      OR (o.shopify_amendment_revision_hash IS NULL AND EXISTS (
        SELECT 1 FROM order_revenue_units u WHERE u.lasyncro_order_id = o.lasyncro_order_id
          AND u.quantity <> (SELECT SUM(l.quantity) FROM order_line_items l
            WHERE l.lasyncro_order_id = u.lasyncro_order_id AND l.lasyncro_variant_id = u.lasyncro_variant_id))))`);
  }
  const ids = wanted && [...new Set(wanted)].sort();
  if (ids) query.whereIn('m.external_order_id', ids);

  const rows = await query.orderBy(['o.order_created_at', 'o.lasyncro_order_id'])
    .select('m.external_order_id', 'm.lasyncro_order_id');
  const all = rows.map((r: any) => ({ externalOrderId: String(r.external_order_id), orderId: String(r.lasyncro_order_id) }));
  const missing = ids?.find((id) => !all.some((t) => t.externalOrderId === id));
  if (missing) throw new Error(`ORDER_FINANCIAL_RECOVERY_ORDER_NOT_FOUND:${missing}`);
  const targets = ids ? all : all.slice(0, limit);
  return { targets, remaining: all.length - targets.length };
}

async function readShopify(shopId: number, targets: Target[]) {
  const credential = await resolveShopifyAdminCredentialForConsumer({ shopId, now: new Date() });
  if (credential.kind !== 'READY') throw new Error('ORDER_FINANCIAL_RECOVERY_SHOPIFY_UNAVAILABLE');
  const client = createShopifyGraphQLClient({
    shopId, platformShopName: credential.shopDomain, accessToken: credential.accessToken,
  });

  const evidence = new Map<string, Evidence>();
  for (const { externalOrderId, orderId } of targets) {
    const id = `gid://shopify/Order/${externalOrderId}`;
    try {
      const snapshot = await collectShopifyOrderSnapshot({ client, orderId: id });
      const response = await client.request(GET_ORDER_FINANCIAL_RECOVERY_QUERY, { variables: { id } });
      const detail = response.data?.order;
      if (response.errors || snapshot.id !== id || detail?.id !== id) throw new Error('SHOPIFY_ORDER_IDENTITY_MISMATCH');
      if (detail.updatedAt !== snapshot.updatedAt) throw new Error('SHOPIFY_ORDER_CHANGED_WHILE_READING');
      if (detail.refunds.length >= 50 || detail.lineItems.pageInfo.hasNextPage
        || detail.refunds.some((r: any) => r.transactions.pageInfo.hasNextPage)) {
        throw new Error('SHOPIFY_ORDER_TOO_LARGE');
      }
      evidence.set(orderId, { snapshot, detail });
    } catch (cause) {
      evidence.set(orderId, { error: code(cause) });
    }
  }
  return { credential, evidence };
}

async function planOrder(
  trx: Knex.Transaction, shopId: number, target: Target, evidence: Evidence | undefined
): Promise<OrderFinancialRecoveryPlan> {
  const plan: OrderFinancialRecoveryPlan = {
    externalOrderId: target.externalOrderId, actions: [], blockers: [], review: [],
  };
  if (!evidence || 'error' in evidence) {
    plan.blockers.push(`SHOPIFY_EVIDENCE_UNAVAILABLE:${evidence?.error ?? 'UNKNOWN'}`);
    return plan;
  }
  const { snapshot, detail } = evidence;
  const order = await trx('orders').where({ shop_id: shopId, lasyncro_order_id: target.orderId })
    .first(...FINANCIAL_COLUMNS, 'shopify_amendment_revision_hash', 'shopify_amendment_pending');

  const figures = compareOrderFinancials(order, snapshot, snapshot.updatedAt);
  if (figures.outcome === 'refused') plan.blockers.push(`FIGURES_REFUSED:${figures.reason}`);
  else if (figures.outcome === 'skipped') plan.blockers.push('FIGURES_MISSING');
  else if (figures.outcome === 'stale') plan.blockers.push('STORED_FIGURES_NEWER');
  else if (figures.outcome === 'recorded' && 'next' in figures) {
    plan.actions.push({ kind: 'set_order_figures', sourceUpdatedAt: snapshot.updatedAt, to: figures.next });
  }

  await planRefunds(trx, target, order.currency, detail, plan);
  if (order.shopify_amendment_pending) plan.review.push('AMENDMENT_PENDING');
  else if (!order.shopify_amendment_revision_hash) await planLines(trx, shopId, target, order.currency, detail, plan);
  return plan;
}

async function planRefunds(
  trx: Knex.Transaction, target: Target, currency: string, detail: any, plan: OrderFinancialRecoveryPlan
) {
  const inShopify = new Map<string, any>(detail.refunds.map((r: any) => [String(r.id).split('/').pop(), r]));
  const recorded = await trx('refund_executions')
    .where({ lasyncro_order_id: target.orderId, platform: 'shopify' }).orderBy('external_refund_id')
    .select('lasyncro_refund_execution_id', 'external_refund_id', 'total_refund_amount', 'returned_amount', 'pending_amount');

  for (const row of recorded) {
    const id = String(row.external_refund_id).split('/').pop()!;
    const refund = inShopify.get(id);
    inShopify.delete(id);
    if (!refund) { plan.blockers.push(`REFUND_NOT_IN_SHOPIFY:${id}`); continue; }
    const amounts = refundMoney(refund.transactions.edges.map(({ node }: any) => ({
      kind: node.kind, status: node.status,
      amount: node.amountSet.shopMoney.amount, currency: node.amountSet.shopMoney.currencyCode,
    })), currency);
    if (!amounts) { plan.blockers.push(`REFUND_AMOUNT_INVALID:${id}`); continue; }
    if (row.returned_amount !== null && money(row.returned_amount) === amounts.returned_amount
      && money(row.pending_amount) === amounts.pending_amount
      && money(row.total_refund_amount) === amounts.returned_amount) continue;
    plan.actions.push({
      kind: 'set_refund_amount', refundExecutionId: row.lasyncro_refund_execution_id, externalRefundId: id,
      from: money(row.total_refund_amount), returned: amounts.returned_amount, pending: amounts.pending_amount,
    });
  }
  // Recording a missing refund is the refund backfill's work, not this command's.
  for (const id of inShopify.keys()) plan.review.push(`REFUND_NOT_RECORDED:${id}`);
}

async function planLines(
  trx: Knex.Transaction, shopId: number, target: Target, currency: string, detail: any, plan: OrderFinancialRecoveryPlan
) {
  const inShopify = new Map<string, any>(detail.lineItems.edges.map(({ node }: any) => [node.id, node]));
  const lines = await trx('order_line_items as l').where({ 'l.lasyncro_order_id': target.orderId })
    .orderBy('l.lasyncro_line_item_id')
    .select('l.lasyncro_line_item_id', 'l.lasyncro_variant_id', 'l.external_line_item_id', 'l.quantity', 'l.unit_price',
      'l.line_total', trx.raw(`GREATEST(l.quantity - COALESCE((SELECT SUM(f.quantity) FROM order_line_shopify_fulfillments f
        WHERE f.lasyncro_line_item_id = l.lasyncro_line_item_id AND f.fulfillment_status = 'success'), 0), 0)::int AS open`));

  const byVariant = new Map<string, { quantity: number; total: number; open: number }>();
  for (const line of lines) {
    const id = shopifyLineItemGid(line.external_line_item_id);
    const node = id && inShopify.get(id);
    if (!node) { plan.blockers.push(`LINE_NOT_IN_SHOPIFY:${line.lasyncro_line_item_id}`); return; }
    if (node.quantity !== line.quantity) { plan.blockers.push(`LINE_QUANTITY_DIFFERS:${id}`); return; }
    const amounts = [node.originalTotalSet, ...node.discountAllocations.map((d: any) => d.allocatedAmountSet)]
      .map((set: any) => set?.shopMoney);
    if (amounts.some((m) => m?.currencyCode !== currency || !(Number(m.amount) >= 0))) {
      plan.blockers.push(`LINE_PRICE_INVALID:${id}`); return;
    }
    const [original, ...discounts] = amounts.map((m) => Number(m.amount));
    const lineTotal = money(Math.max(original - discounts.reduce((a, b) => a + b, 0), 0));
    const to = { unitPrice: line.quantity > 0 ? money(Number(lineTotal) / line.quantity) : money(line.unit_price), lineTotal };
    const from = { unitPrice: money(line.unit_price), lineTotal: money(line.line_total) };
    if (from.unitPrice !== to.unitPrice || from.lineTotal !== to.lineTotal) {
      plan.actions.push({ kind: 'set_line_price', lineItemId: line.lasyncro_line_item_id, from, to });
    }
    const sum = byVariant.get(line.lasyncro_variant_id) ?? { quantity: 0, total: 0, open: 0 };
    byVariant.set(line.lasyncro_variant_id, {
      quantity: sum.quantity + line.quantity, total: sum.total + Number(lineTotal), open: sum.open + line.open,
    });
  }

  const units = await trx('order_revenue_units').where({ lasyncro_order_id: target.orderId }).orderBy('lasyncro_revenue_unit_id')
    .select('lasyncro_revenue_unit_id', 'lasyncro_variant_id', 'quantity', 'fulfilled_quantity', 'unit_price', 'line_total');
  for (const unit of units) {
    const sum = byVariant.get(unit.lasyncro_variant_id);
    const id = unit.lasyncro_revenue_unit_id;
    if (!sum) { plan.blockers.push(`REVENUE_UNIT_WITHOUT_LINE:${id}`); continue; }
    const from: UnitValues = { quantity: unit.quantity, fulfilledQuantity: unit.fulfilled_quantity,
      unitPrice: money(unit.unit_price), lineTotal: money(unit.line_total) };
    const quantityChanges = sum.quantity !== unit.quantity;
    const to: UnitValues = {
      quantity: sum.quantity,
      // What is still to ship must be what the lines say; otherwise only a person can tell what left the shelf.
      fulfilledQuantity: quantityChanges ? sum.quantity - sum.open : unit.fulfilled_quantity,
      unitPrice: sum.quantity > 0 ? money(sum.total / sum.quantity) : from.unitPrice, lineTotal: money(sum.total),
    };
    if (JSON.stringify(from) === JSON.stringify(to)) continue;

    const demandChange = (to.quantity - to.fulfilledQuantity) - (from.quantity - from.fulfilledQuantity);
    if (to.fulfilledQuantity < from.fulfilledQuantity) { plan.blockers.push(`FULFILLED_QUANTITY_CONFLICT:${id}`); continue; }
    if (demandChange !== 0 && await workHasStarted(trx, shopId, target.orderId)) {
      plan.blockers.push(`DEMAND_CHANGE_AFTER_WORK_STARTED:${id}`);
      continue;
    }
    plan.actions.push({ kind: 'set_revenue_unit', revenueUnitId: id, from, to, demandChange });
    if (quantityChanges) plan.review.push(`SALE_MOVEMENT_COUNTED_${unit.quantity}_OF_${sum.quantity}:${id}`);
  }
}

async function workHasStarted(trx: Knex.Transaction, shopId: number, orderId: string): Promise<boolean> {
  const batch = await trx('pick_batch_orders').where({ shop_id: shopId, lasyncro_order_id: orderId }).first('pick_batch_id');
  const warehouse = await trx('order_warehouse_status').where({ lasyncro_order_id: orderId }).first('status');
  const status = await trx('order_fulfillment_status').where({ lasyncro_order_id: orderId }).first('status');
  return Boolean(batch) || Boolean(warehouse && warehouse.status !== 'awaiting_pick')
    || ['fulfilled', 'partially_fulfilled', 'cancelled'].includes(status?.status);
}

async function executeOrder(
  trx: Knex.Transaction, shopId: number, target: Target, snapshot: any, actions: FinancialRecoveryAction[], planDigest: string
) {
  const expectOne = (rows: number) => { if (rows !== 1) throw new Error('ORDER_FINANCIAL_RECOVERY_WRITE_FAILED'); };
  for (const action of actions) {
    if (action.kind === 'set_refund_amount') {
      expectOne(await trx('refund_executions')
        .where({ lasyncro_refund_execution_id: action.refundExecutionId, lasyncro_order_id: target.orderId })
        .update({ returned_amount: action.returned, pending_amount: action.pending }));
      await updateRefundTotal(trx, action.refundExecutionId);
    } else if (action.kind === 'set_line_price') {
      expectOne(await trx('order_line_items')
        .where({ lasyncro_line_item_id: action.lineItemId, lasyncro_order_id: target.orderId })
        .update({ unit_price: action.to.unitPrice, line_total: action.to.lineTotal, updated_at: trx.fn.now() }));
    } else if (action.kind === 'set_revenue_unit') {
      expectOne(await trx('order_revenue_units')
        .where({ lasyncro_revenue_unit_id: action.revenueUnitId, lasyncro_order_id: target.orderId })
        .update({
          quantity: action.to.quantity, fulfilled_quantity: action.to.fulfilledQuantity,
          unit_price: action.to.unitPrice, line_total: action.to.lineTotal, updated_at: trx.fn.now(),
        }));
    }
  }
  // Last, so that refunds confirmed above are already counted when pending refunds are settled.
  if (actions.some((a) => a.kind === 'set_order_figures')) {
    const outcome = await recordOrderFinancials(trx, {
      shopId, orderId: target.orderId, source: snapshot, sourceUpdatedAt: snapshot.updatedAt,
    });
    if (outcome !== 'recorded') throw new Error('ORDER_FINANCIAL_RECOVERY_WRITE_FAILED');
  }
  // The existing worker derives reservations, constraints and margin from the corrected units.
  if (actions.some((a) => a.kind === 'set_revenue_unit')) {
    const [order] = await trx('orders').where({ shop_id: shopId, lasyncro_order_id: target.orderId })
      .update({ aggregate_version: trx.raw('aggregate_version + 1') }).returning('aggregate_version');
    await trx('order_reconciliation_intents').insert({
      shop_id: shopId, lasyncro_order_id: target.orderId, aggregate_version: order.aggregate_version,
      observed: JSON.stringify({ source: 'recovery/order_financials', planDigest }), created_at: trx.fn.now(),
    });
  }
}

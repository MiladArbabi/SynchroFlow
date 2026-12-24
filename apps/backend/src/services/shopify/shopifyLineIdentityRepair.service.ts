/**
 * AMD-1 (GH-1387) — operator repair for orders damaged while Shopify line IDs were stored in two formats.
 *
 * Three separate scopes, each with its own dry run:
 *   lines         a numeric ID becomes the GID in place; a second row for the same line is merged into the original.
 *   refunds       a recorded refund gets the lines (and total) it lost.
 *   fulfillments  a recorded Shopify fulfillment without a line gets its one matching line (migration 0285), and its
 *                 own event is recorded again so that the projection worker derives status, fulfilled quantities and
 *                 stock under the one removal rule (D6): what may already have been counted is reviewed, not deducted.
 *
 * Dry run is the default. Execution needs named orders and the digest of a dry run, re-plans under the order lock
 * (the lock batch release and amendments take), and rolls back every order if one is blocked or the plan changed.
 * Never written here: inventory movements, reservations, batches, scans, revenue units, return jobs. Recorded events
 * are only added, never changed.
 */
import { createHash } from 'crypto';
import type { Knex } from 'knex';
import { withTenant } from '@lasyncro/backend-core/db.js';

import { shopifyLineItemGid, storedLineItemIdForms } from '../mappers/shopifyLineItemId.js';
import { resolveShopifyAdminCredentialForConsumer } from './shopifyAdminCredentialConsumer.service.js';
import { lockShopifyAdminCredentialRotation } from './shopifyAdminCredential.repository.js';
import { createShopifyGraphQLClient } from './shopifyClient.service.js';
import { assertActiveExecutionAuthority } from './shopifyIntegrationStatus.service.js';
import {
  hasNewCommercialEvidence, nonCatalogLineIds, recordedAmendmentEvidence,
} from './shopifyOrderAmendmentEvidence.service.js';
import { planShopifyAmendmentFinancials, planShopifyOrderAmendment } from './shopifyOrderAmendmentPlan.service.js';
import { collectShopifyOrderAgreements, collectShopifyOrderSnapshot } from './shopifyPagination.service.js';
import { lockShopifyUninstallHoldGuard } from './shopifyUninstallVerification.repository.js';
import { refundedByRevenueUnit, refundLineId, updateRefundTotal } from './refundLineRecord.js';

export type RepairScope = 'lines' | 'refunds' | 'fulfillments';

type LineValues = { quantity: number; unit_price: string; line_total: string };
type LineRow = LineValues & {
  lasyncro_line_item_id: string; lasyncro_variant_id: string | null; external_line_item_id: string; created_at: Date;
};

export type RepairAction =
  | { kind: 'set_line_id'; lineItemId: string; from: string; to: string }
  | {
    kind: 'merge_duplicate_line'; externalLineItemId: string; keepLineItemId: string; keepExternalId: string;
    quantity: { from: number; to: number }; lineTotal: { from: string; to: string };
    unitPrice: { from: string; to: string };
    removed: LineValues & { lasyncro_line_item_id: string; external_line_item_id: string };
  }
  | {
    kind: 'add_refund_line'; refundExecutionId: string; externalRefundId: string; revenueUnitId: string;
    quantity: number; amount: number;
  }
  | {
    kind: 'link_fulfillment'; ledgerId: string; lineItemId: string; shopifyFulfillmentId: string;
    externalLineItemId: string; quantity: number; status: string;
  };

export type OrderRepairPlan = {
  externalOrderId: string;
  actions: RepairAction[];
  /** Any blocker stops execution. */
  blockers: string[];
};

export type RepairResult = {
  mode: 'dry-run' | 'executed';
  shopId: number;
  scope: RepairScope;
  planDigest: string;
  orders: OrderRepairPlan[];
  repairedOrders: string[];
  alreadyClean: string[];
};

type Evidence = { snapshot: any; agreements: any[] } | { error: string };
type Target = { externalOrderId: string; orderId: string };

/** Error codes only: provider and database messages may carry request detail. */
const code = (cause: unknown) =>
  /^[A-Z][A-Z0-9_]+(?::[A-Z0-9_]+)?/.exec(cause instanceof Error ? cause.message : '')?.[0] ?? 'UNKNOWN';

const cents = (value: unknown) => Number(value).toFixed(2);

export async function runShopifyLineIdentityRepair(input: {
  shopId: number;
  scope: RepairScope;
  /** Numeric Shopify order IDs. A dry run without them covers every candidate order of the shop. */
  externalOrderIds?: string[];
  execute?: { planDigest: string };
}): Promise<RepairResult> {
  const { shopId, scope, execute } = input;
  if (execute && !input.externalOrderIds?.length) throw new Error('LINE_IDENTITY_REPAIR_ORDERS_REQUIRED');

  const targets = await withTenant(shopId, async (trx) => findOrders(
    trx, shopId, input.externalOrderIds ?? await candidateOrders(trx, shopId, scope)
  )) as Target[];

  // Shopify is read before any lock is taken.
  const { credential, evidence } = targets.length === 0
    ? { credential: null, evidence: new Map<string, Evidence>() }
    : await readShopify(shopId, targets);

  return withTenant(shopId, async (trx) => {
    if (execute) {
      if (credential) {
        await lockShopifyAdminCredentialRotation(trx, shopId);
        await lockShopifyUninstallHoldGuard(trx, shopId);
        await assertActiveExecutionAuthority(trx, shopId, credential);
      }
      await trx('orders').where({ shop_id: shopId }).whereIn('lasyncro_order_id', targets.map((t) => t.orderId))
        .orderBy('lasyncro_order_id').forUpdate().select('lasyncro_order_id');
    }

    const orders: OrderRepairPlan[] = [];
    for (const target of targets) orders.push(await planOrder(trx, shopId, scope, target, evidence.get(target.orderId)));

    const planDigest = createHash('sha256').update(JSON.stringify({
      shopId, scope, orders: orders.map(({ externalOrderId, actions }) => ({ externalOrderId, actions })),
    })).digest('hex');
    const result = {
      shopId, scope, planDigest, orders, repairedOrders: [] as string[],
      alreadyClean: orders.filter((o) => !o.actions.length && !o.blockers.length).map((o) => o.externalOrderId),
    };
    if (!execute) return { mode: 'dry-run' as const, ...result };

    const blocked = orders.filter((o) => o.blockers.length);
    if (blocked.length) {
      throw new Error(`LINE_IDENTITY_REPAIR_BLOCKED:${blocked
        .map((o) => `${o.externalOrderId}=${o.blockers.join(',')}`).join(';')}`);
    }
    const work = orders.filter((o) => o.actions.length);
    if (work.length && execute.planDigest !== planDigest) throw new Error('LINE_IDENTITY_REPAIR_PLAN_CHANGED');

    for (const order of work) {
      const target = targets.find((t) => t.externalOrderId === order.externalOrderId)!;
      await executeOrder(trx, shopId, scope, target, order.actions, planDigest);
      result.repairedOrders.push(order.externalOrderId);
    }
    return { mode: 'executed' as const, ...result };
  }) as Promise<RepairResult>;
}

async function findOrders(trx: Knex.Transaction, shopId: number, externalOrderIds: string[]): Promise<Target[]> {
  const wanted = [...new Set(externalOrderIds)].sort();
  const rows = await trx('external_order_identity_map as m')
    .join('orders as o', 'o.lasyncro_order_id', 'm.lasyncro_order_id')
    .where({ 'm.shop_id': shopId, 'o.shop_id': shopId, 'm.platform': 'shopify' })
    .whereIn('m.external_order_id', wanted)
    .select('m.external_order_id', 'm.lasyncro_order_id');
  const byId = new Map(rows.map((r: any) => [String(r.external_order_id), String(r.lasyncro_order_id)]));

  return wanted.map((externalOrderId) => {
    const orderId = byId.get(externalOrderId);
    if (!orderId) throw new Error(`LINE_IDENTITY_REPAIR_ORDER_NOT_FOUND:${externalOrderId}`);
    return { externalOrderId, orderId };
  });
}

/** Orders whose stored rows show the damage. Cheap and local; the per-order plan decides. */
async function candidateOrders(trx: Knex.Transaction, shopId: number, scope: RepairScope): Promise<string[]> {
  const orders = trx('external_order_identity_map as m')
    .where({ 'm.shop_id': shopId, 'm.platform': 'shopify' })
    .distinct<{ external_order_id: string }[]>('m.external_order_id');

  if (scope === 'lines') {
    orders.join('order_line_items as l', 'l.lasyncro_order_id', 'm.lasyncro_order_id')
      .where('l.platform', 'shopify').whereRaw(`l.external_line_item_id ~ '^[1-9][0-9]*$'`);
  } else if (scope === 'fulfillments') {
    orders.join('order_line_shopify_fulfillments as f', 'f.lasyncro_order_id', 'm.lasyncro_order_id')
      .where('f.shop_id', shopId).whereNull('f.lasyncro_line_item_id');
  } else {
    orders.join('refund_executions as e', 'e.lasyncro_order_id', 'm.lasyncro_order_id').where('e.platform', 'shopify');
  }
  const ids = (await orders).map((r) => String(r.external_order_id));
  if (scope !== 'refunds') return ids;

  // A refund is a candidate only when its own event names a line it did not record.
  const damaged: string[] = [];
  for (const target of await findOrders(trx, shopId, ids)) {
    if ((await readRefunds(trx, shopId, target)).some((r) => r.conflict || r.missing.length || r.mismatch)) {
      damaged.push(target.externalOrderId);
    }
  }
  return damaged;
}

async function readShopify(shopId: number, targets: Target[]) {
  const credential = await resolveShopifyAdminCredentialForConsumer({ shopId, now: new Date() });
  if (credential.kind !== 'READY') throw new Error('LINE_IDENTITY_REPAIR_SHOPIFY_UNAVAILABLE');
  const client = createShopifyGraphQLClient({
    shopId, platformShopName: credential.shopDomain, accessToken: credential.accessToken,
  });

  const evidence = new Map<string, Evidence>();
  for (const { externalOrderId, orderId } of targets) {
    const id = `gid://shopify/Order/${externalOrderId}`;
    try {
      const snapshot = await collectShopifyOrderSnapshot({ client, orderId: id });
      if (snapshot.id !== id) throw new Error('SHOPIFY_ORDER_IDENTITY_MISMATCH');
      evidence.set(orderId, {
        snapshot,
        agreements: await collectShopifyOrderAgreements({ client, orderId: id, expectedUpdatedAt: snapshot.updatedAt }),
      });
    } catch (cause) {
      evidence.set(orderId, { error: code(cause) });
    }
  }
  return { credential, evidence };
}

async function planOrder(
  trx: Knex.Transaction, shopId: number, scope: RepairScope, target: Target, evidence: Evidence | undefined
): Promise<OrderRepairPlan> {
  const plan: OrderRepairPlan = { externalOrderId: target.externalOrderId, actions: [], blockers: [] };
  if (!evidence || 'error' in evidence) {
    plan.blockers.push(`SHOPIFY_EVIDENCE_UNAVAILABLE:${evidence?.error ?? 'UNKNOWN'}`);
    return plan;
  }
  if (scope === 'lines') return planLines(trx, shopId, target, evidence, plan);
  if (scope === 'refunds') return planRefunds(trx, shopId, target, evidence, plan);
  return planFulfillments(trx, shopId, target, evidence, plan);
}

// ── lines ────────────────────────────────────────────────────────────────────

async function planLines(
  trx: Knex.Transaction, shopId: number, target: Target, { snapshot, agreements }: { snapshot: any; agreements: any[] },
  plan: OrderRepairPlan
): Promise<OrderRepairPlan> {
  const rows: LineRow[] = await trx('order_line_items')
    .where({ lasyncro_order_id: target.orderId, platform: 'shopify' }).whereNotNull('external_line_item_id')
    .orderBy(['created_at', 'lasyncro_line_item_id'])
    .select('lasyncro_line_item_id', 'lasyncro_variant_id', 'external_line_item_id', 'quantity', 'unit_price',
      'line_total', 'created_at');

  const byLine = new Map<string, LineRow[]>();
  for (const row of rows) {
    const gid = shopifyLineItemGid(row.external_line_item_id);
    if (!gid) { plan.blockers.push(`INVALID_LINE_ID:${row.lasyncro_line_item_id}`); continue; }
    byLine.set(gid, [...(byLine.get(gid) ?? []), row]);
  }

  const inShopify = new Map<string, any>([
    ...agreements.flatMap((a) => a.sales.edges).map((e: any) => [e.node.lineItem?.id, null] as [string, any]),
    ...snapshot.lineItems.edges.map((e: any) => [e.node.id, e.node] as [string, any]),
  ]);

  for (const [gid, group] of byLine) {
    if (group.length === 1 && group[0].external_line_item_id === gid) continue;

    if (!inShopify.has(gid)) { plan.blockers.push(`LINE_NOT_IN_SHOPIFY:${gid}`); continue; }
    if (group.length > 2) { plan.blockers.push(`LINE_IDENTITY_AMBIGUOUS:${gid}`); continue; }

    const shopifyVariant = inShopify.get(gid)?.variant?.id;
    const mapped = shopifyVariant && await trx('external_product_identity_map')
      .where({ shop_id: shopId, platform: 'shopify', external_variant_id: shopifyVariant }).first('lasyncro_variant_id');
    if (mapped && group.some((row) => row.lasyncro_variant_id !== mapped.lasyncro_variant_id)) {
      plan.blockers.push(`LINE_VARIANT_MISMATCH:${gid}`);
      continue;
    }

    if (group.length === 1) {
      plan.actions.push({
        kind: 'set_line_id', lineItemId: group[0].lasyncro_line_item_id, from: group[0].external_line_item_id, to: gid,
      });
      continue;
    }

    const merged = await planMerge(trx, shopId, target, { snapshot, agreements }, gid, group as [LineRow, LineRow], rows);
    if (typeof merged === 'string') plan.blockers.push(merged);
    else plan.actions.push(merged);
  }
  return plan;
}

/** The original row survives with the values Shopify confirms; anything not proven returns a blocker. */
async function planMerge(
  trx: Knex.Transaction, shopId: number, target: Target, { snapshot, agreements }: { snapshot: any; agreements: any[] },
  gid: string, [original, duplicate]: [LineRow, LineRow], rows: LineRow[]
): Promise<RepairAction | string> {
  if (new Date(original.created_at).getTime() === new Date(duplicate.created_at).getTime()) {
    return `DUPLICATE_ORIGIN_UNCLEAR:${gid}`;
  }
  if (original.lasyncro_variant_id !== duplicate.lasyncro_variant_id) return `DUPLICATE_VARIANT_MISMATCH:${gid}`;

  const order = await trx('orders').where({ shop_id: shopId, lasyncro_order_id: target.orderId })
    .first('currency', 'shopify_amendment_pending', 'shopify_amendment_revision_hash');
  const warehouse = await trx('order_warehouse_status').where({ lasyncro_order_id: target.orderId }).first('status');
  const batch = await trx('pick_batch_orders').where({ shop_id: shopId, lasyncro_order_id: target.orderId }).first('pick_batch_id');
  if (batch || (warehouse && warehouse.status !== 'awaiting_pick')) return `ORDER_IN_WAREHOUSE:${gid}`;

  const references = await operationalReferences(trx, duplicate.lasyncro_line_item_id);
  if (references.length) return `DUPLICATE_REFERENCED:${references.join('+')}`;

  if (order.shopify_amendment_pending) return `AMENDMENT_PENDING:${gid}`;
  if (order.currency !== snapshot.currencyCode) return `CURRENCY_MISMATCH:${gid}`;
  const stamped = Boolean(order.shopify_amendment_revision_hash);
  if (hasNewCommercialEvidence({
    stamped, snapshot, agreements,
    recorded: await recordedAmendmentEvidence(trx, shopId, order.shopify_amendment_revision_hash),
  })) return `SHOPIFY_CHANGE_NOT_RECORDED:${gid}`;

  // What the order's own rows would need to match Shopify, with the original standing for the pair.
  let shopifyQuantity: number;
  let shopifyTotal: string;
  try {
    const kept = rows.filter((row) => row !== duplicate);
    const { changes } = planShopifyOrderAmendment({
      snapshot, agreements,
      storedLines: kept.map((row) => ({ externalLineItemId: row.external_line_item_id, quantity: Number(row.quantity) })),
      excludedLineIds: [...await nonCatalogLineIds(trx, {
        shopId, externalOrderId: target.externalOrderId, snapshot, agreements,
        storedIds: new Set(kept.map((row) => shopifyLineItemGid(row.external_line_item_id)!)),
      })],
    });
    if (changes.some((change) => change.externalLineItemId !== gid)) return `ORDER_DIFFERS_FROM_SHOPIFY:${gid}`;
    shopifyQuantity = changes[0]?.targetQuantity ?? Number(original.quantity);

    const financial = planShopifyAmendmentFinancials({ currency: snapshot.currencyCode, agreements })
      .find((line) => line.externalLineItemId === gid)!;
    shopifyTotal = cents(Number(financial.originalRevenue) + Number(financial.amendmentAdjustment));
  } catch (cause) {
    return `SHOPIFY_EVIDENCE_UNUSABLE:${code(cause)}`;
  }

  const source = [original, duplicate]
    .find((row) => Number(row.quantity) === shopifyQuantity && cents(row.line_total) === shopifyTotal)
    // Identical rows at Shopify's quantity: intake may store another amount basis (tax), but nothing would change.
    ?? ([original, duplicate].every((row) => Number(row.quantity) === shopifyQuantity)
      && original.line_total === duplicate.line_total ? original : undefined);
  if (!source) return `DUPLICATE_DIFFERS_FROM_SHOPIFY:${gid}`;

  if (!stamped) {
    // Demand still comes from the revenue unit here, so it must already equal the merged lines.
    const units = await trx('order_revenue_units')
      .where({ lasyncro_order_id: target.orderId, lasyncro_variant_id: original.lasyncro_variant_id }).first('quantity');
    const committed = rows
      .filter((row) => row !== duplicate && row.lasyncro_variant_id === original.lasyncro_variant_id)
      .reduce((n, row) => n + (row === original ? shopifyQuantity : Number(row.quantity)), 0);
    if (Number(units?.quantity) !== committed) return `REVENUE_QUANTITY_MISMATCH:${gid}`;
  }

  return {
    kind: 'merge_duplicate_line', externalLineItemId: gid,
    keepLineItemId: original.lasyncro_line_item_id, keepExternalId: original.external_line_item_id,
    quantity: { from: Number(original.quantity), to: shopifyQuantity },
    lineTotal: { from: original.line_total, to: source.line_total },
    unitPrice: { from: original.unit_price, to: source.unit_price },
    removed: {
      lasyncro_line_item_id: duplicate.lasyncro_line_item_id, external_line_item_id: duplicate.external_line_item_id,
      quantity: Number(duplicate.quantity), unit_price: duplicate.unit_price, line_total: duplicate.line_total,
    },
  };
}

/**
 * Every table holding this line, read from the catalog so a table added later is covered too: most of these
 * foreign keys cascade, and some columns have no foreign key at all.
 */
async function operationalReferences(trx: Knex.Transaction, lineItemId: string): Promise<string[]> {
  const { rows: columns } = await trx.raw(`
    SELECT c.relname AS table_name, a.attname AS column_name,
           has_table_privilege(c.oid, 'SELECT') AS readable
      FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE c.relkind IN ('r', 'p') AND c.relnamespace = 'public'::regnamespace AND c.relname <> 'order_line_items'
       AND (a.attname = 'lasyncro_line_item_id'
         OR (c.relname = 'problem_center_tasks' AND a.attname = 'source_exception_id')
         OR EXISTS (
           SELECT 1 FROM pg_constraint k, unnest(k.conkey, k.confkey) AS pair(own, target)
             JOIN pg_attribute t ON t.attrelid = 'order_line_items'::regclass AND t.attnum = pair.target
            WHERE k.contype = 'f' AND k.conrelid = c.oid AND k.confrelid = 'order_line_items'::regclass
              AND pair.own = a.attnum AND t.attname = 'lasyncro_line_item_id'))
     ORDER BY 1, 2`);

  const found = new Set<string>();
  for (const { table_name: table, column_name: column, readable } of columns) {
    if (!readable || await trx(table).whereRaw('??::text = ?', [column, lineItemId]).first(trx.raw('1 AS hit'))) {
      found.add(table);
    }
  }
  return [...found];
}

// ── refunds ──────────────────────────────────────────────────────────────────

type RefundState = {
  refundExecutionId: string; externalRefundId: string; items: any[];
  /** Two stored events for one refund disagree. */
  conflict: boolean;
  missing: { revenueUnitId: string; quantity: number; amount: number }[];
  /** A recorded line has another quantity than the refund's own event. */
  mismatch: boolean;
};

/** Each recorded refund against the event it came from; the event is what the projection should have written. */
async function readRefunds(trx: Knex.Transaction, shopId: number, target: Target): Promise<RefundState[]> {
  const executions = await trx('refund_executions')
    .where({ lasyncro_order_id: target.orderId, platform: 'shopify' }).orderBy('external_refund_id')
    .select('lasyncro_refund_execution_id', 'external_refund_id');

  const states: RefundState[] = [];
  for (const execution of executions) {
    const events = await trx('domain_events').where({ shop_id: shopId, event_type: 'refunds/create' })
      .whereRaw(`event_payload->>'id' = ? AND event_payload->>'order_id' = ?`,
        [execution.external_refund_id, target.externalOrderId])
      .orderBy('id').select('event_payload');
    const payloads = events.map((e: any) => (Array.isArray(e.event_payload?.refund_line_items) ? e.event_payload.refund_line_items : []));
    const summary = (items: any[]) => JSON.stringify([...refundedByLine(items)].sort());
    const items = payloads[0] ?? [];

    const recorded = new Map((await trx('refund_execution_line_items')
      .where({ lasyncro_refund_execution_id: execution.lasyncro_refund_execution_id })
      .select('lasyncro_revenue_unit_id', 'refunded_quantity'))
      .map((row: any) => [row.lasyncro_revenue_unit_id, Number(row.refunded_quantity)]));
    const expected = await refundedByRevenueUnit(trx, target.orderId, items);

    states.push({
      refundExecutionId: execution.lasyncro_refund_execution_id, externalRefundId: String(execution.external_refund_id), items,
      conflict: payloads.some((other: any[]) => summary(other) !== summary(items)),
      missing: [...expected].filter(([unit]) => !recorded.has(unit))
        .map(([revenueUnitId, { quantity, amount }]) => ({ revenueUnitId, quantity, amount })),
      mismatch: [...expected].some(([unit, { quantity }]) => recorded.has(unit) && recorded.get(unit) !== quantity),
    });
  }
  return states;
}

/** Quantity and amount per Shopify line; an unreadable line ID keeps its own key so it can never match. */
function refundedByLine(items: any[]): Map<string, string> {
  const totals = new Map<string, { quantity: number; amount: number }>();
  for (const item of items) {
    const raw = item?.line_item?.id ?? item?.line_item_id;
    const id = shopifyLineItemGid(raw) ?? `invalid:${raw}`;
    const total = totals.get(id) ?? { quantity: 0, amount: 0 };
    totals.set(id, { quantity: total.quantity + Number(item?.quantity), amount: total.amount + Number(item?.subtotal) });
  }
  return new Map([...totals].map(([id, t]) => [id, `${t.quantity}@${cents(t.amount)}`]));
}

async function planRefunds(
  trx: Knex.Transaction, shopId: number, target: Target, { agreements }: { agreements: any[] }, plan: OrderRepairPlan
): Promise<OrderRepairPlan> {
  const added = new Map<string, number>();

  for (const refund of await readRefunds(trx, shopId, target)) {
    const block = (reason: string) => { plan.blockers.push(`${reason}:${refund.externalRefundId}`); };
    if (refund.conflict) { block('REFUND_EVENTS_CONFLICT'); continue; }
    if (refund.mismatch) { block('REFUND_LINE_QUANTITY_MISMATCH'); continue; }
    if (!refund.missing.length) continue;

    const gids = refund.items.map((item) => shopifyLineItemGid(item?.line_item?.id ?? item?.line_item_id));
    const stored = await trx('order_line_items').where({ lasyncro_order_id: target.orderId, platform: 'shopify' })
      .whereIn('external_line_item_id', gids.flatMap((id) => (id ? storedLineItemIdForms(id) : [])))
      .pluck('external_line_item_id');
    if (new Set(stored.map(shopifyLineItemGid)).size !== stored.length) { block('LINE_DUPLICATED'); continue; }

    if (!confirmedByShopify(refund, agreements)) { block('REFUND_NOT_CONFIRMED_BY_SHOPIFY'); continue; }

    const unitIds = refund.missing.map((line) => line.revenueUnitId);
    const manual = await trx('refund_execution_line_items').whereIn('lasyncro_revenue_unit_id', unitIds)
      .whereNull('lasyncro_refund_execution_id').first('lasyncro_refund_line_item_id');
    if (manual) { block('MANUAL_RETURN_LINE_EXISTS'); continue; }

    for (const line of refund.missing) {
      const { rows: [limit] } = await trx.raw(`
        SELECT GREATEST(ru.quantity, (SELECT COALESCE(SUM(l.quantity), 0) FROM order_line_items l
                 WHERE l.lasyncro_order_id = ru.lasyncro_order_id AND l.lasyncro_variant_id = ru.lasyncro_variant_id))
               - (SELECT COALESCE(SUM(r.refunded_quantity), 0) FROM refund_execution_line_items r
                 WHERE r.lasyncro_revenue_unit_id = ru.lasyncro_revenue_unit_id) AS refundable
          FROM order_revenue_units ru WHERE ru.lasyncro_revenue_unit_id = ?`, [line.revenueUnitId]);
      const total = (added.get(line.revenueUnitId) ?? 0) + line.quantity;
      added.set(line.revenueUnitId, total);
      if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0 || total > Number(limit.refundable)) {
        block('REFUND_EXCEEDS_ORDERED');
        break;
      }
      plan.actions.push({
        kind: 'add_refund_line', refundExecutionId: refund.refundExecutionId, externalRefundId: refund.externalRefundId, ...line,
      });
    }
  }
  return plan;
}

/** Shopify's own agreement for this refund returns exactly these lines, units and amounts (tax in or out). */
function confirmedByShopify(refund: RefundState, agreements: any[]): boolean {
  const sales = agreements
    .filter((a) => a.reason === 'REFUND' && a.refund?.id === `gid://shopify/Refund/${refund.externalRefundId}`)
    .flatMap((a) => a.sales.edges).map((e: any) => e.node)
    .filter((sale: any) => sale.lineType === 'PRODUCT' && sale.actionType === 'RETURN');
  const amount = (money: any) => Number(money?.shopMoney?.amount);
  const shown = (withTax: boolean) => refundedByLine(sales.map((sale: any) => ({
    line_item_id: sale.lineItem?.id, quantity: Math.abs(sale.quantity),
    subtotal: Math.abs(amount(sale.totalAmount) - (withTax ? 0 : amount(sale.totalTaxAmount))),
  })));
  const claimed = refundedByLine(refund.items);
  return [shown(false), shown(true)].some((lines) =>
    lines.size === claimed.size && [...claimed].every(([id, value]) => lines.get(id) === value));
}

// ── fulfillments ─────────────────────────────────────────────────────────────

/** The stored row and its one matching line, both confirmed by Shopify; the database checks the match again. */
async function planFulfillments(
  trx: Knex.Transaction, shopId: number, target: Target, { snapshot }: { snapshot: any }, plan: OrderRepairPlan
): Promise<OrderRepairPlan> {
  const recorded = await trx('order_line_shopify_fulfillments')
    .where({ shop_id: shopId, lasyncro_order_id: target.orderId }).orderBy('id')
    .select('id', 'lasyncro_line_item_id', 'shopify_fulfillment_id', 'external_line_item_id', 'quantity', 'fulfillment_status');
  const sold = new Map<string, number>(snapshot.lineItems.edges.map((e: any) => [e.node.id, Number(e.node.quantity)]));

  for (const row of recorded.filter((r: any) => r.lasyncro_line_item_id === null)) {
    const block = (reason: string) => { plan.blockers.push(`${reason}:${row.id}`); };
    const gid = shopifyLineItemGid(row.external_line_item_id);
    const matches: string[] = gid ? await trx('order_line_items')
      .where({ lasyncro_order_id: target.orderId, platform: 'shopify' })
      .whereIn('external_line_item_id', storedLineItemIdForms(gid)).pluck('lasyncro_line_item_id') : [];
    if (matches.length !== 1) { block(matches.length ? 'FULFILLMENT_LINE_AMBIGUOUS' : 'FULFILLMENT_LINE_NOT_FOUND'); continue; }

    const quantity = sold.get(gid!);
    if (quantity === undefined) { block('FULFILLMENT_LINE_NOT_IN_SHOPIFY'); continue; }
    const fulfilled = recorded
      .filter((r: any) => r.fulfillment_status === 'success' && shopifyLineItemGid(r.external_line_item_id) === gid)
      .reduce((n: number, r: any) => n + Number(r.quantity), 0);
    if (fulfilled > quantity) { block('FULFILLMENT_EXCEEDS_SHOPIFY'); continue; }

    plan.actions.push({
      kind: 'link_fulfillment', ledgerId: row.id, lineItemId: matches[0], shopifyFulfillmentId: row.shopify_fulfillment_id,
      externalLineItemId: row.external_line_item_id, quantity: Number(row.quantity), status: row.fulfillment_status,
    });
  }
  return plan;
}

// ── execution ────────────────────────────────────────────────────────────────

const netRevenue = async (trx: Knex.Transaction, orderId: string) => JSON.stringify(
  await trx('order_revenue_units_net').where({ lasyncro_order_id: orderId }).orderBy('lasyncro_revenue_unit_id')
    .select('lasyncro_revenue_unit_id', 'net_quantity', 'net_revenue'));

/** Caller holds the order lock and has just planned these actions in the same transaction. */
/**
 * A linked fulfillment changes nothing by itself. Its latest event is recorded once more, in the link's transaction and
 * at its own time, and the existing worker projects it. A withdrawn fulfillment never took stock, so it needs none.
 */
async function reprojectLinkedFulfillments(
  trx: Knex.Transaction, shopId: number, externalOrderId: string, planDigest: string, ledgerIds: string[]
): Promise<void> {
  if (ledgerIds.length === 0) return;
  const rows = await trx('order_line_shopify_fulfillments as f')
    .join('domain_events as e', 'e.id', 'f.source_domain_event_id')
    .where({ 'f.shop_id': shopId, 'f.fulfillment_status': 'success' })
    .whereIn('f.id', ledgerIds)
    .orderBy(['f.source_event_time', 'f.source_domain_event_id'])
    .select('f.shopify_fulfillment_id', 'e.event_time', 'e.event_version', 'e.event_payload');
  const seen = new Set<string>();
  for (const row of rows) {
    const fulfillmentId = String(row.shopify_fulfillment_id);
    if (seen.has(fulfillmentId)) continue;
    seen.add(fulfillmentId);
    // Only what the projection reads: the recipient is not copied.
    const { id, status, created_at, updated_at, line_items } = row.event_payload;
    await trx('domain_events').insert({
      shop_id: shopId, event_type: 'orders/fulfilled', event_version: row.event_version, event_time: row.event_time,
      external_event_id: `line_identity_repair:fulfillment:${fulfillmentId}:${planDigest}`,
      event_payload: {
        id, order_id: externalOrderId, status, created_at, updated_at,
        line_items: (Array.isArray(line_items) ? line_items : []).map((line: any) => ({ id: line.id, quantity: line.quantity })),
      },
    });
  }
}

async function executeOrder(
  trx: Knex.Transaction, shopId: number, scope: RepairScope, { orderId, externalOrderId }: Target,
  actions: RepairAction[], planDigest: string
): Promise<void> {
  const expectOne = (count: number, action: RepairAction) => {
    if (count !== 1) throw new Error(`LINE_IDENTITY_REPAIR_WRITE_CONFLICT:${action.kind}`);
  };
  const before = await netRevenue(trx, orderId);
  const order = await trx('orders').where({ shop_id: shopId, lasyncro_order_id: orderId })
    .first('shopify_amendment_revision_hash');

  // Audit record, first because 0285 links a fulfillment only on its evidence. Its projection handler changes no
  // data; it only re-evaluates the order's derived state.
  const [audit] = await trx('domain_events').insert({
    shop_id: shopId, event_type: 'orders/canonical_data_repaired', event_version: 1, event_time: new Date(),
    external_event_id: `line_identity_repair:${scope}:${externalOrderId}:${planDigest}`,
    event_payload: { id: externalOrderId, repair: `GH-1387:${scope}`, plan_digest: planDigest, actions },
  }).returning('id');

  for (const action of actions) {
    if (action.kind === 'link_fulfillment') {
      await trx.raw('SELECT public.link_unmapped_shopify_fulfillment(?, ?, ?)', [action.ledgerId, action.lineItemId, audit.id]);
    } else if (action.kind === 'set_line_id') {
      expectOne(await trx('order_line_items')
        .where({ lasyncro_order_id: orderId, lasyncro_line_item_id: action.lineItemId, external_line_item_id: action.from })
        .update({ external_line_item_id: action.to, updated_at: trx.fn.now() }), action);
    } else if (action.kind === 'merge_duplicate_line') {
      expectOne(await trx('order_line_items').where({ lasyncro_order_id: orderId, ...action.removed }).delete(), action);
      expectOne(await trx('order_line_items')
        .where({
          lasyncro_order_id: orderId, lasyncro_line_item_id: action.keepLineItemId,
          external_line_item_id: action.keepExternalId, quantity: action.quantity.from,
        })
        .update({
          external_line_item_id: action.externalLineItemId, quantity: action.quantity.to,
          line_total: action.lineTotal.to, unit_price: action.unitPrice.to, updated_at: trx.fn.now(),
        }), action);
    } else {
      // No conflict clause: a row appearing here means the plan is wrong, and everything rolls back.
      await trx('refund_execution_line_items').insert({
        lasyncro_refund_line_item_id: refundLineId(action.refundExecutionId, action.revenueUnitId),
        lasyncro_refund_execution_id: action.refundExecutionId, lasyncro_revenue_unit_id: action.revenueUnitId,
        refunded_quantity: action.quantity, refunded_amount: action.amount,
      });
      await updateRefundTotal(trx, action.refundExecutionId);
    }
  }

  await reprojectLinkedFulfillments(trx, shopId, externalOrderId, planDigest,
    actions.flatMap((action) => action.kind === 'link_fulfillment' ? [action.ledgerId] : []));

  // Only a refund repair may move revenue, and an amended order's revenue already includes its refunds.
  if ((scope !== 'refunds' || order.shopify_amendment_revision_hash) && await netRevenue(trx, orderId) !== before) {
    throw new Error('LINE_IDENTITY_REPAIR_REVENUE_CHANGED');
  }

  // Derived margin and constraint state is versioned; an ID alone changes neither.
  if (actions.some((action) => action.kind !== 'set_line_id')) {
    await trx('orders').where({ shop_id: shopId, lasyncro_order_id: orderId })
      .update({ aggregate_version: trx.raw('aggregate_version + 1'), updated_at: trx.fn.now() });
  }
}

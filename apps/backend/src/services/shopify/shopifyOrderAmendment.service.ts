import { releaseUnpickedAmendedOrder, raiseProblemTask }
  from '../wms/cancellationUnwind.service.js';

import { createHash } from 'crypto';
import { shopifyLineItemGid } from '../mappers/shopifyLineItemId.js';
import { materializeAmendmentRevenueVariants }
  from '../../workers/reconciliation/revenue-units.writer.js';

import type { Knex } from 'knex';
import { enterPoolOrWait, readPoolPlace } from '../wms/blockedOrderRecovery.service.js';
import {
  planShopifyOrderAmendment,
  planShopifyAmendmentFinancials,
}
  from './shopifyOrderAmendmentPlan.service.js';
import {
  hasNewCommercialEvidence,
  nonCatalogLineIds,
  onlyAddsRefundEvidence,
  recordedAmendmentEvidence,
} from './shopifyOrderAmendmentEvidence.service.js';

type AmendmentPlan =
  ReturnType<typeof planShopifyOrderAmendment>;

function byId(a: any, b: any): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Canonical fingerprint excludes pagination cursors
 * and connection ordering, but retains source evidence.
 */
export function amendmentFingerprint(
  snapshot: any,
  agreements: any[]
): string {
  // S3-1: delivery-commitment fields (shippingLines, fulfillmentOrders) are not commercial amendment evidence;
  // they are excluded so the fingerprint stays identical to the pre-S3 revision contract. AMD-2: so is the money
  // collected and owed, which changes without an amendment and is not in the revisions already recorded.
  const {
    lineItems, shippingLines: _shippingLines, fulfillmentOrders: _fulfillmentOrders,
    totalReceivedSet: _received, totalRefundedSet: _refunded, netPaymentSet: _net, totalOutstandingSet: _outstanding,
    ...header
  } = snapshot;

  const normalized = {
    ...header,
    lines: lineItems.edges.map((e: any) => e.node).sort(byId),
    // `refund` (RefundAgreement identity) only proves a refund request's coverage; leaving it out keeps the
    // fingerprint identical to revisions already recorded.
    agreements: agreements.map(({ sales, refund: _refund, ...agreement }) => ({
      ...agreement,
      sales: sales.edges.map((e: any) => e.node).sort(byId),
    })).sort(byId),
  };

  const json = JSON.stringify(normalized, (_key, value) => {
    if (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value)
    ) {
      return Object.fromEntries(
        Object.keys(value).sort().map(key => [key, value[key]])
      );
    }
    return value;
  });

  return createHash('sha256').update(json).digest('hex');
}

/**
 * Caller supplies a tenant-scoped transaction.
 * Acquire the order anchor BEFORE batch/custody locks.
 * Record the source revision only after successful application.
 */
export async function reconcileShopifyOrderAmendment({
  trx,
  shopId,
  snapshot,
  agreements,
  apply,
}: {
  trx: Knex.Transaction;
  shopId: number;
  snapshot: any;
  agreements: any[];
  apply: (input: {
    trx: Knex.Transaction;
    shopId: number;
    orderId: string;
    snapshot: any;
    agreements: any[];
    plan: AmendmentPlan;
    financials: ReturnType<typeof planShopifyAmendmentFinancials>;
    firstRevision: boolean;
    pickedRecovery?: boolean;
  }) => Promise<void>;
}) {
  const match = /^gid:\/\/shopify\/Order\/([1-9]\d*)$/
    .exec(String(snapshot?.id));

  const revision = snapshot?.updatedAt;

  if (
    !match ||
    typeof revision !== 'string' ||
    !Number.isFinite(Date.parse(revision))
  ) {
    throw new Error('SHOPIFY_AMENDMENT_INVALID_SOURCE');
  }

  if (
    snapshot.lineItems?.pageInfo?.hasNextPage !== false ||
    !Array.isArray(snapshot.lineItems?.edges) ||
    !Array.isArray(agreements) ||
    agreements.some(a =>
      a.sales?.pageInfo?.hasNextPage !== false ||
      !Array.isArray(a.sales?.edges)
    )
  ) {
    throw new Error('SHOPIFY_AMENDMENT_INCOMPLETE_SOURCE');
  }

  const identity = await trx('external_order_identity_map')
    .where({
      shop_id: shopId,
      platform: 'shopify',
      external_order_id: match[1],
    })
    .first('lasyncro_order_id');

  if (!identity) {
    throw new Error('SHOPIFY_AMENDMENT_ORDER_UNRESOLVED');
  }

  const orderId = identity.lasyncro_order_id;

  const order = await trx('orders')
    .where({ shop_id: shopId, lasyncro_order_id: orderId })
    .forUpdate()
    .first(
      'shopify_amendment_pending',
      'shopify_amendment_revision_hash',
      'currency',
      trx.raw(`
        CASE
          WHEN shopify_amendment_revision_at IS NULL THEN NULL
          WHEN shopify_amendment_revision_at > ?::timestamptz THEN -1
          WHEN shopify_amendment_revision_at = ?::timestamptz THEN 0
          ELSE 1
        END AS revision_order
      `, [revision, revision])
    );

  if (!order) {
    throw new Error('SHOPIFY_AMENDMENT_ORDER_UNRESOLVED');
  }

  const warehouseState = await trx('order_warehouse_status')
    .where({ lasyncro_order_id: orderId })
    .first('status', 'packed_at', 'shipped_at');

  const fingerprint = amendmentFingerprint(snapshot, agreements);

  const source: Source = {
    trx, shopId, orderId, externalOrderId: match[1], revision, fingerprint, snapshot, agreements, order,
  };

  // Owner-ratified cutoff: once the first Pack scan commits (or the order is packed or shipped),
  // amendments never change physical requirements; only the commercial record may follow.
  const shipped = Boolean(
    warehouseState?.packed_at ||
    warehouseState?.shipped_at ||
    ['packed', 'shipped'].includes(warehouseState?.status ?? '')
  );

  const committedPackScan = shipped ? null : await trx('pack_scan_log')
    .where({
      shop_id: shopId,
      lasyncro_order_id: orderId,
      status: 'confirmed',
    })
    .first('scan_id');

  if (shipped || committedPackScan) {
    return recordAfterCutoff(source, shipped ? 'completed' : 'pack_started');
  }

  const settled = await checkRevision(source);
  if (settled) return { status: settled };

  if (order.currency !== snapshot.currencyCode) {
    throw new Error('AMENDMENT_ORDER_CURRENCY_CONFLICT');
  }

  const currentTotals = readCurrentOrderTotals(snapshot);

  const { stored, excluded, plan } = await planAmendment(source);
  const place = await readPoolPlace(trx, shopId, orderId);

  const membership = await trx('pick_batch_orders')
    .where({ shop_id: shopId, lasyncro_order_id: orderId })
    .first('pick_batch_id');

  let active = Boolean(membership ||
    (warehouseState && warehouseState.status !== 'awaiting_pick'));

  // Where today's physical application is impossible (allocated or fulfilled), an unchanged set of catalog
  // quantities is a commercial matter only. A changed address with units still to ship is not.
  const pending = order.shopify_amendment_pending;
  if (plan.changes.length === 0 && (!pending || pending.task_ids)) {
    const fulfilled = await hasFulfillmentEvidence(trx, shopId, orderId);
    const restricted = active || fulfilled || excluded.size > 0;
    if (restricted && !(await addressChangeNeedsShipping(source))) {
      if (!(await isNewEvidence(source))) return { status: 'no_amendment' as const, plan };
      if (active || fulfilled) {
        await recordCommercial(source, plan, excluded);
        return { status: 'recorded' as const, plan };
      }
    }
  }

  if (membership && plan.changes.some(c => c.delta < 0)) {
    const released = await releaseUnpickedAmendedOrder(
      trx, shopId, orderId
    );
    if (released) active = false;
  }

  const recoveryTaskIds = active && plan.changes.some(c => c.delta < 0)
    ? await preparePickedAmendmentRecovery(trx, shopId, orderId, plan, stored)
    : null;

  if (active && recoveryTaskIds === null && plan.changes.length > 0) {
    await trx('orders')
      .where({ shop_id: shopId, lasyncro_order_id: orderId })
      .update({
        shopify_amendment_pending: JSON.stringify({
          revision,
          fingerprint,
          kind: plan.changes.some(c => c.delta < 0)
            ? 'cancelled_items'
            : 'changed_items',
          changes: plan.changes,
        }),
      });

    return { status: 'held' as const, plan };
  }

  const financials = planShopifyAmendmentFinancials({
    currency: snapshot.currencyCode,
    agreements,
  });

  await apply({
    trx,
    shopId,
    orderId,
    snapshot,
    agreements,
    plan,
    financials: financials.filter(f => !excluded.has(f.externalLineItemId)),
    firstRevision: order.revision_order === null,
    pickedRecovery: recoveryTaskIds !== null,
  });

  await recordRevision(source, {
    plan,
    financials,
    excluded,
    currentTotals,
    pendingPatch: {
      shopify_amendment_pending: recoveryTaskIds?.length
        ? JSON.stringify({
          revision, fingerprint, kind: 'cancelled_items',
          task_ids: recoveryTaskIds, changes: plan.changes,
        })
        : null,
    },
    materialize: stored,
  });
  // Added units compete for stock like any other order; units it already had keep their place.
  await enterPoolOrWait(trx, shopId, orderId, place);

  return { status: 'applied' as const, plan };
}

/** A stored line's identity; rows written before AMD-1 may still hold the bare number. */
const storedLineId = (line: { external_line_item_id: string }) =>
  shopifyLineItemGid(line.external_line_item_id) ?? line.external_line_item_id;

type Source = {
  trx: Knex.Transaction;
  shopId: number;
  orderId: string;
  externalOrderId: string;
  revision: string;
  fingerprint: string;
  snapshot: any;
  agreements: any[];
  order: any;
};

const recordedFor = (source: Source) => recordedAmendmentEvidence(
  source.trx, source.shopId, source.order.shopify_amendment_revision_hash
);

/** Stale, duplicate and conflicting-revision fences; returns undefined when this source may proceed. */
async function checkRevision(source: Source): Promise<'stale' | 'duplicate' | undefined> {
  const { order, revision, fingerprint, snapshot, agreements } = source;
  const additive = async () =>
    onlyAddsRefundEvidence(await recordedFor(source), snapshot, agreements);

  const pending = order.shopify_amendment_pending;
  if (pending) {
    const incomingTime = Date.parse(revision);
    const pendingTime = Date.parse(pending.revision);

    if (incomingTime < pendingTime) return 'stale';

    if (incomingTime === pendingTime &&
        pending.fingerprint !== fingerprint &&
        !(pending.task_ids && await additive())) {
      throw new Error('SHOPIFY_AMENDMENT_REVISION_CONFLICT');
    }
  }

  if (order.revision_order === -1) return 'stale';

  if (order.revision_order === 0) {
    if (order.shopify_amendment_revision_hash === fingerprint) return 'duplicate';
    if (!(await additive())) throw new Error('SHOPIFY_AMENDMENT_REVISION_CONFLICT');
  }

  return undefined;
}

async function planAmendment(source: Source) {
  const { trx, shopId, orderId, externalOrderId, snapshot, agreements } = source;

  const stored: { external_line_item_id: string; quantity: number }[] =
    await trx('order_line_items')
      .where({ lasyncro_order_id: orderId })
      .select('external_line_item_id', 'quantity');

  const excluded = await nonCatalogLineIds(trx, {
    shopId, externalOrderId, snapshot, agreements,
    storedIds: new Set(stored.map(storedLineId)),
  });

  const plan = planShopifyOrderAmendment({
    snapshot,
    agreements,
    excludedLineIds: [...excluded],
    storedLines: stored.map(line => ({
      externalLineItemId: line.external_line_item_id,
      quantity: Number(line.quantity),
    })),
  });

  return { stored, excluded, plan };
}

const isNewEvidence = async (source: Source) => hasNewCommercialEvidence({
  stamped: Boolean(source.order.shopify_amendment_revision_hash),
  recorded: await recordedFor(source),
  snapshot: source.snapshot,
  agreements: source.agreements,
});

async function hasFulfillmentEvidence(
  trx: Knex.Transaction, shopId: number, orderId: string
): Promise<boolean> {
  const status = await trx('order_fulfillment_status')
    .where({ lasyncro_order_id: orderId })
    .first('status');

  if (['fulfilled', 'partially_fulfilled', 'cancelled'].includes(status?.status)) return true;

  const fulfilled = await trx('order_revenue_units')
    .where({ lasyncro_order_id: orderId })
    .where('fulfilled_quantity', '>', 0)
    .first('lasyncro_revenue_unit_id');

  if (fulfilled) return true;

  return Boolean(await trx('order_line_shopify_fulfillments')
    .where({ shop_id: shopId, lasyncro_order_id: orderId })
    .first('id'));
}

/**
 * Recording a first revision moves demand from revenue units to line commitments minus fulfillment ledger.
 * The two must agree exactly, per variant, or nothing is recorded.
 */
async function demandUnchangedByStamping(source: Source): Promise<boolean> {
  if (source.order.shopify_amendment_revision_hash) return true;

  const result = await source.trx.raw(`
    WITH committed AS (
      SELECT l.lasyncro_variant_id AS variant_id,
             SUM(GREATEST(l.quantity - COALESCE((
               SELECT SUM(f.quantity) FROM order_line_shopify_fulfillments f
               WHERE f.lasyncro_line_item_id = l.lasyncro_line_item_id
                 AND f.lasyncro_order_id = l.lasyncro_order_id
                 AND f.fulfillment_status = 'success'
             ), 0), 0)) AS demand
      FROM order_line_items l
      WHERE l.lasyncro_order_id = ?
      GROUP BY l.lasyncro_variant_id
    ), units AS (
      SELECT lasyncro_variant_id AS variant_id,
             SUM(GREATEST(quantity - fulfilled_quantity, 0)) AS demand
      FROM order_revenue_units
      WHERE lasyncro_order_id = ?
      GROUP BY lasyncro_variant_id
    )
    SELECT 1 FROM committed FULL JOIN units USING (variant_id)
    WHERE COALESCE(committed.demand, 0) <> COALESCE(units.demand, 0)
    LIMIT 1
  `, [source.orderId, source.orderId]);

  return result.rows.length === 0;
}

/**
 * Commercial record only: revision, immutable evidence and reconciliation intent. Lines, address, pending
 * amendment, batch, reservations, custody and inventory are never written here.
 */
async function recordCommercial(source: Source, plan: AmendmentPlan, excluded: Set<string>) {
  if (!(await demandUnchangedByStamping(source))) {
    throw new Error('AMENDMENT_FULFILLMENT_RECONCILIATION_REQUIRED');
  }
  if (source.order.currency !== source.snapshot.currencyCode) {
    throw new Error('AMENDMENT_ORDER_CURRENCY_CONFLICT');
  }

  await recordRevision(source, {
    plan,
    excluded,
    financials: planShopifyAmendmentFinancials({
      currency: source.snapshot.currencyCode,
      agreements: source.agreements,
    }),
    currentTotals: readCurrentOrderTotals(source.snapshot),
    pendingPatch: {},
    materialize: null,
  });
}

/**
 * After the cutoff the physical outcome is already decided. The commercial record runs in a savepoint, so a
 * failure can never fail the delivery or hold Pack; the caller receives it as `commercial: 'failed'`.
 */
async function recordAfterCutoff(source: Source, status: 'completed' | 'pack_started') {
  let increase = false;
  let error: string | null = null;
  let commercial: 'recorded' | 'current' | 'deferred' = 'current';

  try {
    await source.trx.transaction(async savepoint => {
      const scoped = { ...source, trx: savepoint };
      const pending = scoped.order.shopify_amendment_pending;
      if (pending && !pending.task_ids) { commercial = 'deferred'; return; }

      const settled = await checkRevision(scoped);
      if (settled) { commercial = settled === 'duplicate' ? 'current' : 'deferred'; return; }

      const { plan, excluded } = await planAmendment(scoped);
      if (plan.changes.some(c => c.delta > 0)) { increase = true; commercial = 'deferred'; return; }

      if (!(await isNewEvidence(scoped))) return;
      await recordCommercial(scoped, plan, excluded);
      commercial = 'recorded';
    });
  } catch (cause) {
    error = cause instanceof Error ? cause.message : 'unknown';
    commercial = 'deferred';
  }

  return {
    status,
    commercial: commercial as 'recorded' | 'current' | 'deferred',
    orderId: source.orderId,
    externalOrderId: source.externalOrderId,
    revision: source.revision,
    increase,
    error,
  };
}

/** Commit one applied revision: order stamp, reconciliation intent and immutable evidence. */
async function recordRevision(
  source: Source,
  {
    plan, financials, excluded, currentTotals, pendingPatch, materialize,
  }: {
    plan: AmendmentPlan;
    financials: ReturnType<typeof planShopifyAmendmentFinancials>;
    excluded: Set<string>;
    currentTotals: ReturnType<typeof readCurrentOrderTotals>;
    pendingPatch: { shopify_amendment_pending?: string | null };
    /** Lines stored before a physical application; null for a commercial record. */
    materialize: { external_line_item_id: string }[] | null;
  }
): Promise<void> {
  const { trx, shopId, orderId, externalOrderId, revision, fingerprint, snapshot, agreements } = source;

  const [updated] = await trx('orders')
    .where({ shop_id: shopId, lasyncro_order_id: orderId })
    .update({
      aggregate_version: trx.raw('aggregate_version + 1'),
      order_updated_at: trx.raw(
        'GREATEST(order_updated_at, ?::timestamptz)',
        [revision]
      ),
      shopify_amendment_revision_at: revision,
      ...pendingPatch,
      shopify_amendment_revision_hash: fingerprint,
    })
    .returning('aggregate_version');

  if (!updated) {
    throw new Error('SHOPIFY_AMENDMENT_REVISION_WRITE_FAILED');
  }

  await trx('order_reconciliation_intents').insert({
    shop_id: shopId,
    lasyncro_order_id: orderId,
    aggregate_version: updated.aggregate_version,
    observed: JSON.stringify({
      observedAt: revision,
      source: 'orders/amendment_applied',
    }),
    created_at: revision,
  });

  if (materialize) {
    const previousLineIds = new Set(materialize.map(storedLineId));

    const placementLineIds = new Set<string>(
      agreements
        .filter(a => a.reason === 'ORDER')
        .flatMap(a => a.sales.edges)
        .map(e => e.node.lineItem?.id)
        .filter(Boolean)
    );

    await materializeAmendmentRevenueVariants(trx, {
      shopId,
      orderId,
      revision,
      newLineIds: new Set(
        plan.changes
          .filter(change =>
            change.targetQuantity > 0 &&
            !previousLineIds.has(change.externalLineItemId) &&
            !placementLineIds.has(change.externalLineItemId)
          )
          .map(change => change.externalLineItemId)
      ),
    });
  }

  // Resolve the successfully applied lines to canonical variants.
  // Never publish financial evidence without its canonical identity.
  const canonicalLines = await trx('order_line_items')
    .where({ lasyncro_order_id: orderId })
    .select(
      'external_line_item_id',
      'lasyncro_variant_id',
      'quantity'
    );

  const sourceLines = new Map<string, any>(
    snapshot.lineItems.edges.map((edge: any) => [
      edge.node.id, edge.node
    ])
  );

  const canonicalById = new Map(
    canonicalLines.map(line => [
      storedLineId(line), line
    ])
  );

  const variantTotals = new Map<string, {
    quantity: number;
    revenue: bigint;
  }>();

  for (const financial of financials) {
    if (excluded.has(financial.externalLineItemId)) continue;

    const line = canonicalById.get(financial.externalLineItemId);
    const source = sourceLines.get(financial.externalLineItemId);

    if (!line?.lasyncro_variant_id) {
      throw new Error('AMENDMENT_FINANCIAL_IDENTITY_UNRESOLVED');
    }

    // Missing source lines are allowed only for explicitly
    // removed, retained historical canonical lines.
    const quantity = source
      ? source.currentQuantity
      : Number(line.quantity) === 0 ? 0 : null;

    if (
      quantity === null ||
      !Number.isSafeInteger(quantity) ||
      quantity < 0 ||
      quantity > Number(line.quantity)
    ) {
      throw new Error('AMENDMENT_FINANCIAL_QUANTITY_INVALID');
    }

    const totals = variantTotals.get(line.lasyncro_variant_id)
      ?? { quantity: 0, revenue: 0n };

    totals.quantity += quantity;
    totals.revenue += BigInt(
      financial.effectiveRevenue.replace('.', '')
    );

    variantTotals.set(line.lasyncro_variant_id, totals);
  }

  const revenueUnits = await trx('order_revenue_units')
    .where({ lasyncro_order_id: orderId })
    .pluck('lasyncro_variant_id');

  const revenueVariants = new Set(revenueUnits);

  if (
    revenueVariants.size !== variantTotals.size ||
    [...variantTotals.keys()].some(id => !revenueVariants.has(id))
  ) {
    throw new Error('AMENDMENT_REVENUE_VARIANT_COVERAGE_MISMATCH');
  }

  const variantFinancials = [...variantTotals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([variantId, total]) => {
      const absolute =
        total.revenue < 0n ? -total.revenue : total.revenue;

      return {
        variantId,
        netQuantity: total.quantity,
        netRevenue:
          `${total.revenue < 0n ? '-' : ''}${absolute / 1000000n}.` +
          String(absolute % 1000000n).padStart(6, '0'),
      };
    });

  // Immutable evidence committed with the successful application.
  // Never retain customer addresses or contact information here.
  await trx('domain_events').insert({
    shop_id: shopId,
    event_type: 'orders/amendment_applied',
    event_version: 1,
    event_time: revision,
    external_event_id: `system:shopify:${fingerprint}:amendment`,
    event_payload: {
      id: externalOrderId,
      source_updated_at: revision,
      revision_hash: fingerprint,
      current_totals: currentTotals,
      currency: snapshot.currencyCode,
      quantity_changes: plan.changes,
      financials,
      variant_financials: variantFinancials,
      agreements: agreements.map(a => ({
        id: a.id,
        reason: a.reason,
        happenedAt: a.happenedAt,
        sales: a.sales.edges.map((e: any) => ({
          id: e.node.id,
          actionType: e.node.actionType,
          lineType: e.node.lineType,
          quantity: e.node.quantity,
          lineItemId: e.node.lineItem?.id ?? null,
          totalAmount: e.node.totalAmount,
          totalTaxAmount: e.node.totalTaxAmount,
          totalDiscountAmountBeforeTaxes:
            e.node.totalDiscountAmountBeforeTaxes,
          totalDiscountAmountAfterTaxes:
            e.node.totalDiscountAmountAfterTaxes,
        })),
      })),
    },
  });
}

/**
 * Scope a reduced, fully picked order without detaching it from its batch.
 * The order anchor is held by reconciliation; the batch lock serializes the
 * first Pack scan. Each physical reduction gets one ordinary Problem Center
 * task, whose completed Stow task later releases the Pack hold.
 */
async function preparePickedAmendmentRecovery(
  trx: Knex.Transaction,
  shopId: number,
  orderId: string,
  plan: AmendmentPlan,
  stored: { external_line_item_id: string; quantity: number }[]
): Promise<string[] | null> {
  if (!plan.changes.length || plan.changes.some(c => c.delta >= 0)) return null;
  const membership = await trx('pick_batch_orders')
    .where({ shop_id: shopId, lasyncro_order_id: orderId })
    .first('pick_batch_id');
  if (!membership) return null;
  const batch = await trx('pick_batches')
    .where({ shop_id: shopId, pick_batch_id: membership.pick_batch_id })
    .forUpdate().first('status');
  const state = await trx('order_warehouse_status')
    .where({ lasyncro_order_id: orderId }).forUpdate().first('status');
  if (!batch || !['pick_complete', 'packing'].includes(batch.status) ||
      !state || !['picked', 'packing'].includes(state.status)) return null;
  const firstPackScan = await trx('pack_scan_log')
    .where({ shop_id: shopId, lasyncro_order_id: orderId, status: 'confirmed' })
    .first('scan_id');
  if (firstPackScan) return null;

  const lines = await trx('order_line_items')
    .where({ lasyncro_order_id: orderId })
    .orderBy('lasyncro_line_item_id')
    .select('lasyncro_line_item_id', 'lasyncro_variant_id', 'external_line_item_id', 'quantity');
  if (lines.length !== stored.length ||
      plan.changes.every(c => c.targetQuantity === 0) && lines.length === plan.changes.length) {
    return null;
  }
  const exceptions = await trx('pick_exceptions')
    .where({ shop_id: shopId, pick_batch_id: membership.pick_batch_id })
    .whereIn('lasyncro_line_item_id', lines.map(l => l.lasyncro_line_item_id))
    .first('pick_exception_id');
  if (exceptions) return null;
  const picked = await trx('pick_scan_log')
    .where({ shop_id: shopId, pick_batch_id: membership.pick_batch_id, status: 'confirmed' })
    .whereIn('lasyncro_line_item_id', lines.map(l => l.lasyncro_line_item_id))
    .groupBy('lasyncro_line_item_id')
    .select<{ lasyncro_line_item_id: string; quantity: string | number }[]>(
      'lasyncro_line_item_id',
      trx.raw('SUM(quantity_confirmed) AS quantity')
    );
  const pickedByLine = new Map(picked.map(row => [String(row.lasyncro_line_item_id), Number(row.quantity)]));
  if (lines.some(line => pickedByLine.get(String(line.lasyncro_line_item_id)) !== Number(line.quantity))) return null;

  const changes = new Map(plan.changes.map(c => [c.externalLineItemId, c]));
  if (lines.every(line => (changes.get(storedLineId(line))?.targetQuantity ?? Number(line.quantity)) === 0)) return null;
  const taskIds: string[] = [];
  for (const line of lines) {
    const change = changes.get(storedLineId(line));
    if (!change) continue;
    if (Number(line.quantity) !== change.previousQuantity) throw new Error('AMENDMENT_LINE_REVISION_CONFLICT');
    taskIds.push(await raiseProblemTask(trx, {
      shopId, lasyncroOrderId: orderId,
      lasyncroLineItemId: String(line.lasyncro_line_item_id),
      lasyncroVariantId: String(line.lasyncro_variant_id),
      quantity: -change.delta,
    }));
  }
  return taskIds;
}

/**
 * Apply commercial line changes before warehouse allocation.
 * Caller holds the canonical order lock.
 * No reservations, custody or physical inventory movements.
 */
export async function applyUnallocatedAmendmentLines({
  trx,
  shopId,
  orderId,
  snapshot,
  plan,
  financials,
  pickedRecovery = false,
}: {
  trx: Knex.Transaction;
  shopId: number;
  orderId: string;
  snapshot: any;
  plan: AmendmentPlan;
  financials: ReturnType<typeof planShopifyAmendmentFinancials>;
  pickedRecovery?: boolean;
}) {
  const membership = await trx('pick_batch_orders')
    .where({ shop_id: shopId, lasyncro_order_id: orderId })
    .first('pick_batch_id');

  const warehouse = await trx('order_warehouse_status')
    .where({ lasyncro_order_id: orderId })
    .first('status');

  if (pickedRecovery
    ? (!membership || !warehouse || !['picked', 'packing'].includes(warehouse.status))
    : (membership || (warehouse && warehouse.status !== 'awaiting_pick'))
  ) {
    throw new Error('AMENDMENT_WAREHOUSE_RECONCILIATION_REQUIRED');
  }

  const fulfillment = await trx('order_fulfillment_status')
    .where({ lasyncro_order_id: orderId })
    .first('status');

  const fulfilled = await trx('order_revenue_units')
    .where({ lasyncro_order_id: orderId })
    .where('fulfilled_quantity', '>', 0)
    .first('lasyncro_revenue_unit_id');

  const fulfillmentEvidence = await trx('order_line_shopify_fulfillments')
    .where({ shop_id: shopId, lasyncro_order_id: orderId })
    .first('id');

  if (
    fulfilled ||
    fulfillmentEvidence ||
    ['fulfilled', 'partially_fulfilled', 'cancelled']
      .includes(fulfillment?.status)
  ) {
    throw new Error('AMENDMENT_FULFILLMENT_RECONCILIATION_REQUIRED');
  }

  await reconcileUnallocatedShippingAddress(
    trx, shopId, orderId, snapshot
  );

  const stored = await trx('order_line_items')
    .where({ lasyncro_order_id: orderId });

  const existing = new Map(
    stored.map(line => [storedLineId(line), line])
  );

  const source = new Map<string, any>(
    snapshot.lineItems.edges.map((e: any) => [
      e.node.id, e.node
    ])
  );

  const changes = new Map(
    plan.changes.map(change => [
      change.externalLineItemId, change.targetQuantity
    ])
  );

  const externalOrderId = snapshot.id.split('/').pop();

  for (const financial of financials) {
    const id = financial.externalLineItemId;
    const old = existing.get(id);
    const line = source.get(id);
    const quantity = changes.get(id) ?? Number(old?.quantity);

    if (!Number.isSafeInteger(quantity) || quantity < 0) {
      throw new Error('AMENDMENT_LINE_QUANTITY_INVALID');
    }

    // Gross merchandise commitment, before separate refunds.
    const gross = BigInt(
      financial.originalRevenue.replace('.', '')
    ) + BigInt(
      financial.amendmentAdjustment.replace('.', '')
    );

    if (gross < 0n || (quantity === 0 && gross !== 0n)) {
      throw new Error('AMENDMENT_LINE_AMOUNT_INVALID');
    }

    const total = (
      `${gross / 1000000n}.` +
      String(gross % 1000000n).padStart(6, '0')
    );

    const attributes = {
      quantity,
      line_total: total,
      unit_price: quantity > 0
        ? trx.raw('?::numeric / ?', [total, quantity])
        : old?.unit_price ?? 0,
      updated_at: snapshot.updatedAt,
    };

    let variant: any = null;

    if (line?.variant?.id) {
      variant = await trx('external_product_identity_map as ep')
        .join(
          'variants as v',
          'v.lasyncro_variant_id',
          'ep.lasyncro_variant_id'
        )
        .where({
          'ep.shop_id': shopId,
          'ep.platform': 'shopify',
          'ep.external_variant_id': line.variant.id,
        })
        .first(
          'v.lasyncro_variant_id',
          'v.lasyncro_product_id',
          'v.title',
          'v.sku'
        );
    }

    if (old) {
      if (
        line?.variant?.id &&
        (!variant ||
          variant.lasyncro_variant_id !== old.lasyncro_variant_id)
      ) {
        throw new Error('AMENDMENT_LINE_VARIANT_CONFLICT');
      }

      await trx('order_line_items')
        .where({
          lasyncro_order_id: orderId,
          lasyncro_line_item_id: old.lasyncro_line_item_id,
        })
        .update(attributes);

      continue;
    }

    if (!variant) {
      throw new Error('AMENDMENT_NEW_LINE_VARIANT_UNRESOLVED');
    }

    const canonicalId = createHash('sha1')
      .update(
        `6ba7b810-9dad-11d1-80b4-00c04fd430c8:` +
        `${shopId}:shopify:${externalOrderId}:line:${id}`
      )
      .digest('hex')
      .slice(0, 32)
      .replace(
        /^(.{8})(.{4})(.{4})(.{4})(.{12})$/,
        '$1-$2-$3-$4-$5'
      );

    await trx('order_line_items').insert({
      lasyncro_line_item_id: canonicalId,
      lasyncro_order_id: orderId,
      lasyncro_product_id: variant.lasyncro_product_id,
      lasyncro_variant_id: variant.lasyncro_variant_id,
      title: variant.title ?? line?.title ?? '',
      sku: line?.sku ?? variant.sku ?? null,
      platform: 'shopify',
      external_line_item_id: id,
      created_at: snapshot.updatedAt,
      ...attributes,
    });
  }
}


function readCurrentOrderTotals(snapshot: any) {
  function money(field: string): string {
    const value = snapshot[field]?.shopMoney;

    if (
      !value ||
      value.currencyCode !== snapshot.currencyCode ||
      typeof value.amount !== 'string' ||
      !/^\d+(?:\.\d{1,6})?$/.test(value.amount)
    ) {
      throw new Error(`AMENDMENT_ORDER_TOTAL_INVALID:${field}`);
    }

    return value.amount;
  }

  return {
    currency: snapshot.currencyCode,
    subtotal: money('currentSubtotalPriceSet'),
    total: money('currentTotalPriceSet'),
    tax: money('currentTotalTaxSet'),
    discounts: money('currentTotalDiscountsSet'),
  };
}


function readShippingAddress(snapshot: any): Record<string, string | null> {
  const fields = {
    shipping_name: 'name',
    shipping_address1: 'address1',
    shipping_address2: 'address2',
    shipping_city: 'city',
    shipping_zip: 'zip',
    shipping_phone: 'phone',
    shipping_province: 'provinceCode',
    shipping_country_code: 'countryCode',
  };

  const address = snapshot.shippingAddress;

  if (address === undefined) {
    throw new Error('AMENDMENT_ADDRESS_INCOMPLETE');
  }

  const attributes: Record<string, string | null> = {};

  for (const [column, field] of Object.entries(fields)) {
    const value = address === null ? null : address[field];

    if (value !== null && typeof value !== 'string') {
      throw new Error('AMENDMENT_ADDRESS_FIELD_INCOMPLETE');
    }

    attributes[column] = value;
  }

  return attributes;
}

/** A Shopify address that differs, unless the merchant's own correction is authoritative. */
async function addressDiffers(
  trx: Knex.Transaction, order: any, attributes: Record<string, string | null>
): Promise<boolean> {
  const changed = Object.entries(attributes).some(
    ([column, value]) => order[column] !== value
  );

  if (!changed) return false;

  // Preserve the existing merchant correction authority.
  const correction = await trx('order_fulfillment_history')
    .where({
      lasyncro_order_id: order.lasyncro_order_id,
      status: 'address_corrected',
    })
    .first('status');

  return !correction;
}

/** A changed address on an order that still has units to ship may not be treated as commercial only. */
async function addressChangeNeedsShipping(source: Source): Promise<boolean> {
  const { trx, shopId, orderId, snapshot } = source;
  const order = await trx('orders')
    .where({ shop_id: shopId, lasyncro_order_id: orderId })
    .first();

  if (!(await addressDiffers(trx, order, readShippingAddress(snapshot)))) return false;

  const fulfillment = await trx('order_fulfillment_status')
    .where({ lasyncro_order_id: orderId })
    .first('status');

  return !['fulfilled', 'cancelled'].includes(fulfillment?.status);
}


async function reconcileUnallocatedShippingAddress(
  trx: Knex.Transaction,
  shopId: number,
  orderId: string,
  snapshot: any
): Promise<void> {
  const attributes = readShippingAddress(snapshot);

  const order = await trx('orders')
    .where({ shop_id: shopId, lasyncro_order_id: orderId })
    .first();

  if (!order) throw new Error('AMENDMENT_ORDER_UNRESOLVED');

  if (!(await addressDiffers(trx, order, attributes))) return;

  // Never silently invalidate existing shipping preparation.
  const tracking = await trx('order_shipment_tracking')
    .where({ shop_id: shopId, lasyncro_order_id: orderId })
    .first();

  if (tracking) {
    throw new Error('AMENDMENT_SHIPPING_RECONCILIATION_REQUIRED');
  }

  await trx('orders')
    .where({ shop_id: shopId, lasyncro_order_id: orderId })
    .update(attributes);
}

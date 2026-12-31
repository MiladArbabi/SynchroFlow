import type { Knex } from 'knex';
import { createHash } from 'crypto';

import { createProblemCenterTask }
  from '../wms/problemCenterTask.service.js';
import { shopifyLineItemGid, storedLineItemIdForms } from '../mappers/shopifyLineItemId.js';

/**
 * SHOPIFY PER-LINE FULFILLMENT LEDGER (SF-PACK-B2-1-FULFILLMENT-INTEGRITY, contract 031 C1-C6)
 * ---------------------------------------------------------------------------------------------
 * Writes and reads order_line_shopify_fulfillments (migration 0238).
 *
 * C1 identity: line_items[].id → order_line_items.external_line_item_id = 'gid://shopify/LineItem/<id>' within the
 *    SAME order and platform 'shopify' (the refunds.create rule). Unmapped ids are recorded with a NULL line and never
 *    fall back to "all lines".
 * C2 ordering: a row is replaced only by a strictly newer (source_event_time, source_domain_event_id).
 * C3 effective: per line, the sum of quantities whose CURRENT status is 'success'.
 * C6 statuses: every documented Shopify fulfillment status is accepted; only 'success' counts.
 *
 * Every write runs on the caller's projection transaction (RLS tenant + synchroflow.projection already set).
 */

export type LedgerFulfillmentStatus =
  | 'pending'
  | 'open'
  | 'success'
  | 'cancelled'
  | 'error'
  | 'failure';

/**
 * Shopify REST Fulfillment.status values plus the internal normalized statuses the projector has historically
 * accepted ("HYBRID" input). 'partially_fulfilled' is an order-level state, never a fulfillment state: it is not
 * mapped here, so a line-level event carrying it is flagged instead of guessed.
 */
const LEDGER_STATUS_MAP: Record<string, LedgerFulfillmentStatus> = {
  success: 'success',
  fulfilled: 'success',
  pending: 'pending',
  open: 'open',
  processing: 'open',
  cancelled: 'cancelled',
  error: 'error',
  failure: 'failure',
  failed: 'failure',
};

export function toLedgerStatus(
  raw: unknown
): LedgerFulfillmentStatus | null {
  if (typeof raw !== 'string') return null;
  return LEDGER_STATUS_MAP[raw.trim().toLowerCase()] ?? null;
}

export function toShopifyLineGid(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const value = String(raw).trim();
  if (!value) return null;
  return value.startsWith('gid://') ? value : `gid://shopify/LineItem/${value}`;
}

export interface LedgerUpsertInput {
  shopId: number;
  lasyncroOrderId: string;
  shopifyFulfillmentId: string;
  status: LedgerFulfillmentStatus;
  lineItems: unknown[];
  sourceEventTime: Date;
  sourceDomainEventId: number;
}

export interface LedgerUpsertResult {
  /** Shopify line GIDs in this payload that do not belong to this order. */
  unmapped: Array<{ externalLineItemId: string; quantity: number }>;
  /** Malformed entries (missing id, non-integer or negative quantity). */
  invalid: number;
}

export async function upsertShopifyFulfillmentLedger(
  trx: Knex.Transaction,
  input: LedgerUpsertInput
): Promise<LedgerUpsertResult> {
  const {
    shopId,
    lasyncroOrderId,
    shopifyFulfillmentId,
    status,
    lineItems,
    sourceEventTime,
    sourceDomainEventId,
  } = input;

  // A fulfillment may list the same line twice; one ledger row per line holds their sum.
  const quantityByGid = new Map<string, number>();
  let invalid = 0;

  for (const item of lineItems) {
    const gid = toShopifyLineGid((item as any)?.id);
    const quantity = Number((item as any)?.quantity);

    if (!gid || !Number.isInteger(quantity) || quantity < 0) {
      invalid += 1;
      continue;
    }

    quantityByGid.set(gid, (quantityByGid.get(gid) ?? 0) + quantity);
  }

  const gids = Array.from(quantityByGid.keys());

  const orderLines: Array<{ lasyncro_line_item_id: string; external_line_item_id: string }> =
    gids.length === 0
      ? []
      : await trx('order_line_items')
          .where({ lasyncro_order_id: lasyncroOrderId, platform: 'shopify' })
          .whereIn('external_line_item_id', gids.flatMap(storedLineItemIdForms))
          .select('lasyncro_line_item_id', 'external_line_item_id');

  // An exact GID row outranks a numeric one for the same line.
  const lineByGid = new Map(
    [...orderLines]
      .sort((a, b) => Number(a.external_line_item_id.startsWith('gid://')) - Number(b.external_line_item_id.startsWith('gid://')))
      .map((row) => [
        shopifyLineItemGid(row.external_line_item_id) ?? String(row.external_line_item_id),
        String(row.lasyncro_line_item_id),
      ])
  );

  const unmapped: LedgerUpsertResult['unmapped'] = [];

  for (const [gid, quantity] of quantityByGid) {
    const lasyncroLineItemId = lineByGid.get(gid) ?? null;

    if (!lasyncroLineItemId) {
      unmapped.push({ externalLineItemId: gid, quantity });
    }

    await trx.raw(
      `
      INSERT INTO order_line_shopify_fulfillments (
        shop_id, lasyncro_order_id, shopify_fulfillment_id, external_line_item_id, lasyncro_line_item_id,
        quantity, fulfillment_status, source_event_time, source_domain_event_id
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (shop_id, shopify_fulfillment_id, external_line_item_id)
      DO UPDATE SET
        quantity = EXCLUDED.quantity,
        fulfillment_status = EXCLUDED.fulfillment_status,
        source_event_time = EXCLUDED.source_event_time,
        source_domain_event_id = EXCLUDED.source_domain_event_id
      WHERE (EXCLUDED.source_event_time, EXCLUDED.source_domain_event_id)
          > (order_line_shopify_fulfillments.source_event_time, order_line_shopify_fulfillments.source_domain_event_id)
      `,
      [
        shopId,
        lasyncroOrderId,
        shopifyFulfillmentId,
        gid,
        lasyncroLineItemId,
        quantity,
        status,
        sourceEventTime,
        sourceDomainEventId,
      ]
    );
  }

  /**
   * Fulfillment status is fulfillment-wide. A newer observation of the same fulfillment that omits a line already
   * recorded (e.g. a status-only update) still moves that line's status, never its quantity.
   */
  await trx('order_line_shopify_fulfillments')
    .where({ shop_id: shopId, shopify_fulfillment_id: shopifyFulfillmentId })
    .modify((query) => {
      if (gids.length > 0) query.whereNotIn('external_line_item_id', gids);
    })
    .whereRaw(
      '(?::timestamptz, ?::bigint) > (source_event_time, source_domain_event_id)',
      [sourceEventTime, sourceDomainEventId]
    )
    .update({
      fulfillment_status: status,
      source_event_time: sourceEventTime,
      source_domain_event_id: sourceDomainEventId,
    });

  return { unmapped, invalid };
}

export interface LineFulfillmentState {
  lasyncroLineItemId: string;
  lasyncroVariantId: string | null;
  orderedQuantity: number;
  /** C3 raw sum over current 'success' rows (may exceed ordered). */
  rawEffective: number;
  /** C3 clamped to [0, ordered]. */
  effective: number;
  /** Any ledger row exists for this line (any status). */
  hasLedgerEvidence: boolean;
}

export async function readLineFulfillmentStates(
  trx: Knex.Transaction,
  shopId: number,
  lasyncroOrderId: string
): Promise<LineFulfillmentState[]> {
  const rows = await trx('order_line_items as l')
    .leftJoin('order_line_shopify_fulfillments as f', function joinLedger() {
      this.on('f.lasyncro_line_item_id', '=', 'l.lasyncro_line_item_id')
        .andOn('f.shop_id', '=', trx.raw('?', [shopId]));
    })
    .where('l.lasyncro_order_id', lasyncroOrderId)
    .groupBy('l.lasyncro_line_item_id', 'l.lasyncro_variant_id', 'l.quantity')
    .orderBy('l.lasyncro_line_item_id')
    .select(
      'l.lasyncro_line_item_id',
      'l.lasyncro_variant_id',
      'l.quantity',
      trx.raw(`COALESCE(SUM(f.quantity) FILTER (WHERE f.fulfillment_status = 'success'), 0) AS raw_effective`),
      trx.raw('COUNT(f.id) AS ledger_rows')
    );

  return rows.map((row: any) => {
    const orderedQuantity = Number(row.quantity);
    const rawEffective = Number(row.raw_effective);
    return {
      lasyncroLineItemId: String(row.lasyncro_line_item_id),
      lasyncroVariantId: row.lasyncro_variant_id ? String(row.lasyncro_variant_id) : null,
      orderedQuantity,
      rawEffective,
      effective: Math.max(0, Math.min(rawEffective, orderedQuantity)),
      hasLedgerEvidence: Number(row.ledger_rows) > 0,
    };
  });
}

export type FulfillmentDiscrepancyType =
  | 'fulfillment_overfulfilled'
  | 'fulfillment_cancelled_after_removal'
  | 'fulfillment_partial_allocation'
  | 'refulfilled_after_reconciliation';

const DISCREPANCY_COPY: Record<FulfillmentDiscrepancyType, { title: string; message: string }> = {
  fulfillment_overfulfilled: {
    title: 'Shopify fulfilled more than was ordered',
    message:
      'Shopify reports more fulfilled units for this order line than were ordered. LaSyncro counted only the ordered quantity; review the excess.',
  },
  fulfillment_cancelled_after_removal: {
    title: 'Fulfillment cancelled after stock was removed',
    message:
      'A Shopify fulfillment was cancelled after LaSyncro removed its stock. Stock was not restored automatically; verify the physical units.',
  },
  fulfillment_partial_allocation: {
    title: 'Partial fulfillment needs a stock review',
    message:
      'Shopify fulfilled part of a reserved order line. LaSyncro did not guess which reserved units left the warehouse; verify the physical units.',
  },
  refulfilled_after_reconciliation: {
    title: 'Re-fulfilled after a stock recount',
    message:
      'Shopify fulfilled order-line units again after a recount had reconciled their earlier removal. A recount changes stock, not order ownership, so LaSyncro did not remove or claim any units; verify which physical units left the warehouse.',
  },
};

/**
 * Records a per-line fulfillment discrepancy for human reconciliation (C5): a conflict row, its Problem Center task
 * and an operator alert, on the caller's transaction. Never writes inventory.
 *
 * Conflict identity (independent-review M3): `quantity` is the line's CUMULATIVE excess as of this event. Each conflict
 * records only the INCREMENT this event attributes — cumulative excess minus what earlier conflicts of the same
 * (line, type) already cover, whatever their status — and carries this event's source_domain_event_id:
 *   - the same event delivered or replayed again → the 0181 (event, line, type) identity returns its conflict;
 *   - a repeated notification of an unchanged state (new event, same cumulative excess) → increment 0, no conflict;
 *   - two distinct cancellations of equal quantity → two conflicts, each attributable to its own event.
 * (Formerly an open conflict of equal type and quantity was reused across events, which silently merged distinct
 * cancellations.)
 *
 * M3-A (owner-ratified): `quantity` alone is a CURRENT amount, which can fall and rise again (cancel → re-fulfil →
 * cancel), so comparing it with a cumulative `covered` let resolved history swallow a genuinely new event. When the
 * caller passes `eventTotal` — a MONOTONE total of the events this type attributes (e.g. every unit Shopify ever
 * withdrew for the line) — the increment is min(quantity, eventTotal − covered): new events always count, an
 * unchanged repeat never does, and attribution never exceeds the current physical discrepancy. Without `eventTotal`
 * the original cumulative rule applies unchanged.
 */
export async function recordFulfillmentDiscrepancy(
  trx: Knex.Transaction,
  input: {
    shopId: number;
    sourceDomainEventId: number;
    lasyncroOrderId: string;
    lasyncroLineItemId: string;
    lasyncroVariantId: string;
    type: FulfillmentDiscrepancyType;
    quantity: number;
    /** M3-A: monotone event total for this (line, type); see above. */
    eventTotal?: number;
    occurredAt: Date;
    candidateLocations: Array<{ location_code: string; on_hand_quantity: number }>;
  }
): Promise<{ conflictId: string | null; created: boolean }> {
  const {
    shopId,
    sourceDomainEventId,
    lasyncroOrderId,
    lasyncroLineItemId,
    lasyncroVariantId,
    type,
    quantity,
    eventTotal,
    occurredAt,
    candidateLocations,
  } = input;

  // Same event again (duplicate delivery / projection replay): its own conflict, unchanged.
  const sameEvent = await trx('inventory_reconciliation_conflicts')
    .where({
      shop_id: shopId,
      source_domain_event_id: sourceDomainEventId,
      lasyncro_line_item_id: lasyncroLineItemId,
      conflict_type: type,
    })
    .first('conflict_id');

  if (sameEvent) {
    return { conflictId: String(sameEvent.conflict_id), created: false };
  }

  const prior = await trx('inventory_reconciliation_conflicts')
    .where({ shop_id: shopId, lasyncro_line_item_id: lasyncroLineItemId, conflict_type: type })
    .orderBy('created_at', 'desc')
    .select('conflict_id', 'quantity');
  const covered = prior.reduce((sum: number, row: any) => sum + Number(row.quantity), 0);
  const increment = eventTotal === undefined
    ? quantity - covered
    : Math.min(quantity, eventTotal - covered);

  if (increment <= 0) {
    // Nothing new to attribute: a repeated notification of an already-recorded state.
    if (prior.length === 0) {
      if (eventTotal !== undefined) return { conflictId: null, created: false }; // no new event behind it
      throw new Error('FULFILLMENT_DISCREPANCY_QUANTITY_INVALID');
    }
    return { conflictId: String(prior[0].conflict_id), created: false };
  }

  const inserted = await trx('inventory_reconciliation_conflicts')
    .insert({
      shop_id: shopId,
      conflict_type: type,
      source_platform: 'shopify',
      source_domain_event_id: sourceDomainEventId,
      lasyncro_order_id: lasyncroOrderId,
      lasyncro_line_item_id: lasyncroLineItemId,
      lasyncro_variant_id: lasyncroVariantId,
      external_location_id: null,
      warehouse_id: null,
      quantity: increment,
      occurred_at: occurredAt,
      candidate_locations: JSON.stringify(candidateLocations),
      status: 'open',
      created_at: occurredAt,
      updated_at: occurredAt,
    })
    .onConflict()
    .ignore()
    .returning(['conflict_id']);

  let conflictId: string | null = inserted[0]?.conflict_id ?? null;
  const created = Boolean(conflictId);

  if (!conflictId) {
    const existing = await trx('inventory_reconciliation_conflicts')
      .where({
        shop_id: shopId,
        source_domain_event_id: sourceDomainEventId,
        lasyncro_line_item_id: lasyncroLineItemId,
        conflict_type: type,
      })
      .first('conflict_id');
    conflictId = existing?.conflict_id ?? null;
  }

  if (!conflictId) {
    throw new Error('FULFILLMENT_DISCREPANCY_CREATE_FAILED');
  }

  await createProblemCenterTask(trx, {
    shopId,
    source: 'reconciliation',
    sourceExceptionId: conflictId,
    lasyncroVariantId,
    quantity: increment,
    exceptionType: type,
    notes: `Shopify fulfillment event ${sourceDomainEventId} requires fulfillment reconciliation (${type}).`,
  });

  const copy = DISCREPANCY_COPY[type];

  await trx('alerts')
    .insert({
      shop_id: shopId,
      alert_key: `reconciliation:${conflictId}:inventory_reconciliation_conflict`,
      source: 'reconciliation',
      alert_type: 'inventory_reconciliation_conflict',
      severity: 'warning',
      title: copy.title,
      message: copy.message,
      entity_id: conflictId,
      entity_type: 'inventory_reconciliation_conflict',
      revenue_impact: null,
      is_active: true,
      category: 'data_trust',
      audience: 'operator',
      created_at: occurredAt,
      updated_at: occurredAt,
    })
    .onConflict(['shop_id', 'alert_key'])
    .ignore();

  return { conflictId, created };
}

const DEFAULT_ANOMALY_COPY = {
  title: 'Shopify fulfillment needs review',
  message:
    'LaSyncro received Shopify fulfillment evidence it could not apply to exact order lines. Stock and line status were left unchanged.',
};

const ANOMALY_COPY: Partial<Record<string, { title: string; message: string }>> = {
  physical_shipment_commercial_mismatch: {
    title: 'Shipped order is not fully fulfilled in Shopify',
    message:
      'This order was physically shipped from the warehouse, but Shopify does not record every unit as fulfilled ' +
      '(for example a fulfillment was cancelled in Shopify). LaSyncro did not change Shopify, stock or the shipment. ' +
      'Review the order in Shopify and fulfill or correct the remaining units there.',
  },
};

/**
 * Commercial/physical mismatch (SF-PACK-B2-1 W1/W2): the order is physically shipped (order_warehouse_status
 * 'shipped') while Shopify's per-line ledger fulfills less than the ordered quantity. Commercial truth stays
 * Shopify's; this only surfaces the gap. Keyed by the exact per-line commercial state, so replays and repeated
 * notifications of the same state never duplicate the alert, while a new mismatch state alerts again.
 * Returns true when a mismatch exists (whether or not the alert row was new).
 */
export async function flagPhysicalCommercialMismatch(
  trx: Knex.Transaction,
  input: { shopId: number; lasyncroOrderId: string; occurredAt: Date; trigger: string }
): Promise<boolean> {
  const lines = (await readLineFulfillmentStates(trx, input.shopId, input.lasyncroOrderId))
    .filter((line) => line.orderedQuantity > 0)
    .sort((a, b) => a.lasyncroLineItemId.localeCompare(b.lasyncroLineItemId));
  const short = lines.filter((line) => line.effective < line.orderedQuantity);
  if (short.length === 0) return false;

  const state = lines.map((line) => `${line.lasyncroLineItemId}:${line.effective}/${line.orderedQuantity}`).join('|');
  const sourceKey = createHash('sha256').update(state).digest('hex').slice(0, 32);

  await flagFulfillmentEvidenceAnomaly(trx, {
    shopId: input.shopId,
    lasyncroOrderId: input.lasyncroOrderId,
    reason: 'physical_shipment_commercial_mismatch',
    sourceKey,
    occurredAt: input.occurredAt,
    detail: {
      trigger: input.trigger,
      lines: short.map((line) => ({
        lasyncroLineItemId: line.lasyncroLineItemId,
        commerciallyFulfilled: line.effective,
        ordered: line.orderedQuantity,
      })),
    },
  });
  return true;
}

/**
 * Order-level fulfillment evidence anomaly with no single order line to attach to (unmapped Shopify line ids,
 * missing line identity, partial backfill, zero-fulfilled state the contract cannot yet express). Surfaced as one
 * idempotent operator alert per (order, reason, source key); never changes inventory or status.
 */
export async function flagFulfillmentEvidenceAnomaly(
  trx: Knex.Transaction,
  input: {
    shopId: number;
    lasyncroOrderId: string;
    reason:
      | 'fulfillment_line_unmapped'
      | 'fulfillment_line_identity_missing'
      | 'fulfillment_backfill_partial'
      | 'fulfillment_zero_after_cancellation'
      | 'fulfillment_status_unsupported'
      | 'physical_shipment_commercial_mismatch';
    sourceKey: string;
    occurredAt: Date;
    detail: Record<string, unknown>;
  }
): Promise<void> {
  const { shopId, lasyncroOrderId, reason, sourceKey, occurredAt, detail } = input;

  console.warn('[FULFILLMENT_EVIDENCE_ANOMALY]', { shopId, lasyncroOrderId, reason, sourceKey, ...detail });

  const copy = ANOMALY_COPY[reason] ?? DEFAULT_ANOMALY_COPY;

  await trx('alerts')
    .insert({
      shop_id: shopId,
      alert_key: `shopify_fulfillment:${lasyncroOrderId}:${reason}:${sourceKey}`.slice(0, 255),
      source: 'shopify_fulfillment',
      alert_type: reason,
      severity: 'warning',
      title: copy.title,
      message: copy.message,
      entity_id: lasyncroOrderId,
      entity_type: 'order',
      revenue_impact: null,
      is_active: true,
      category: 'data_trust',
      audience: 'operator',
      created_at: occurredAt,
      updated_at: occurredAt,
    })
    .onConflict(['shop_id', 'alert_key'])
    // Replays stay no-ops; a state that was resolved and has returned reopens.
    .merge({ is_active: true, resolved_at: null, created_at: occurredAt, updated_at: occurredAt })
    .whereNotNull('alerts.resolved_at');
}

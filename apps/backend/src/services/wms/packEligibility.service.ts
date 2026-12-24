import { pendingShopifyOrderUpdateSql } from '../shopify/orderUpdateReceipt.service.js';
// apps/backend/src/services/wms/packEligibility.service.ts
import { Knex } from 'knex';

/**
 * PACK ELIGIBILITY SERVICE (GH-1086 / PACK-GATE-01)
 * -------------------------------------------------
 * The single authority on whether an order that is already inside warehouse
 * execution may be packed, and for how much.
 *
 * DOMAIN CONTRACT
 * ---------------
 * A Pick problem is a Problem Center / warehouse-execution concern. It never
 * returns an order to Order Pool, never populates Blocked Orders, and never
 * detaches the order from pick_batch_orders. Batch membership stays
 * authoritative for the whole life of the batch.
 *
 * Problem Center operational actions (re_stow, discard, write_off, quarantine,
 * find_replacement) resolve physical custody of the missing units. They do NOT
 * authorize shipment, and neither does pick_exceptions.resolved = true. That is
 * why this service never reads pick_exceptions: settling custody of a missing
 * unit does not conjure the unit into the parcel.
 *
 * Two independent inputs decide eligibility:
 *
 *   1. PHYSICAL EVIDENCE — for a line Pick reported short (a pick_exceptions
 *      row of type item_missing / short_pick), the confirmed pick_scan_log
 *      quantity for that line in this batch is the ceiling. A short_pick
 *      writes a confirmed scan for exactly the quantity found
 *      (recordShortPickPhysicalOutcome), so partial physical truth is already
 *      represented there; item_missing writes none.
 *
 *      The exception row is the deficit SIGNAL; `resolved` is deliberately
 *      never read, because settling custody of a missing unit does not put
 *      the unit in the parcel. A line Pick never reported short carries no
 *      deficit.
 *
 *   2. COMMERCIAL AUTHORIZATION — pack_decision_requests. Shipping an order
 *      short of what the customer bought is a commercial decision owned by the
 *      owner/admin, never by the warehouse floor. Each short line needs its own
 *      approval (GH-1234); a hold on any line holds the order.
 *
 * The packable ceiling per line is therefore min(ordered, physically picked).
 * Missing quantity is never fabricated into Pack evidence, and closure never
 * demands a scan for a unit that does not exist.
 *
 * IDENTITY EVIDENCE (SF-PACK-LSU-ENFORCEMENT-01, UQ-01 Option D)
 * --------------------------------------------------------------
 * HOW the packable quantity must be verified follows physical identity
 * evidence from this batch/line's Pick custody — never the mere existence of
 * an inventory_units row:
 *   - a unit LSU-scanned at Pick (pick_scan_unit_lineage) is LSU-required;
 *   - a unit settled by count at Pick (active pick_scan_unit_settlement) whose
 *     label was physically acknowledged (label_printed_at) is LSU-required;
 *   - a settled unit with no label evidence, and product-only Pick quantity,
 *     is generic-eligible (verified product barcode + quantity, UQ-07).
 * An exact Pack scan of a generic-eligible settled LSU is accepted and draws
 * on the generic allowance, so the LSU-required units always remain the ones
 * that must be scanned individually.
 */

export type PackEligibilityStatus =
  /** Every line has full physical evidence. Ordinary executable Pack work. */
  | 'full_pack'
  /** Deficit exists and an owner/admin approved shipping every short line partial. */
  | 'approved_partial'
  /** Deficit exists and an owner/admin decided to hold it. Not packable. */
  | 'held'
  /** Deficit exists and at least one short line has no owner/admin approval yet. */
  | 'authorization_required';

export interface PackEligibilityLine {
  lasyncroLineItemId: string;
  lasyncroVariantId: string;
  orderedQuantity: number;
  /** Confirmed pick_scan_log quantity for this line in this batch. */
  pickedQuantity: number;
  /** Confirmed pack_scan_log quantity for this line in this batch. */
  packedQuantity: number;
  /**
   * How much Pack may confirm for this line. Zero whenever the order is not
   * authorized at all, so a non-authorized order has no packable surface.
   */
  packableQuantity: number;
  /** Ordered quantity that has no physical evidence behind it. */
  deficitQuantity: number;
  /** Option D: Pick-custody units of this line that require an individual LSU scan at Pack. */
  lsuRequiredQuantity: number;
  /** LSU-required units already individually verified at Pack. */
  lsuVerifiedQuantity: number;
  /** LSU-required units still outstanding (bounded by the packable ceiling). */
  lsuOutstandingQuantity: number;
  /** Quantity confirmed generically (product barcode or manual fallback). */
  genericPackedQuantity: number;
  /**
   * Quantity that may still be confirmed WITHOUT an individual LSU scan:
   * the generic allowance minus generic confirmations and exact scans of
   * generic-eligible settled units.
   */
  genericRemainingQuantity: number;
}

export interface OrderPackEligibility {
  lasyncroOrderId: string;
  status: PackEligibilityStatus;
  amendmentHold?: string;
  /** True for full_pack and approved_partial only. */
  packable: boolean;
  /** True when any line lacks full physical evidence. */
  hasDeficit: boolean;
  /** True when every line has already met its packable ceiling. */
  packEvidenceComplete: boolean;
  lines: PackEligibilityLine[];
}

export interface BatchScope {
  shopId: number;
  pickBatchId: string;
}

/** Thrown when a Pack mutation is attempted on a non-authorized order. */
export const PACK_ORDER_NOT_AUTHORIZED = 'PACK_ORDER_NOT_AUTHORIZED';
/** Thrown when a Pack scan would exceed the physical Pick evidence. */
export const PACK_QUANTITY_EXCEEDS_PICK_EVIDENCE = 'PACK_QUANTITY_EXCEEDS_PICK_EVIDENCE';

interface EvidenceRow {
  amendment_hold: string | null;
  lasyncro_order_id: string;
  lasyncro_line_item_id: string;
  lasyncro_variant_id: string;
  ordered_quantity: string | number;
  picked_quantity: string | number;
  packed_quantity: string | number;
  has_fulfillment_exception: boolean;
  already_packed: boolean;
  pack_exception_epoch: string | null;
  lsu_required_quantity: string | number;
  lsu_verified_quantity: string | number;
  exact_other_quantity: string | number;
  generic_packed_quantity: string | number;
}

interface DecisionRow {
  lasyncro_order_id: string;
  lasyncro_line_item_id: string;
  status: string;
  partial_shipment: boolean | null;
}

/**
 * Per-line physical evidence for every order in the batch, anchored on
 * pick_batch_orders so an order with no scan rows at all still appears.
 * Tenant scoping is explicit on every table; the caller must additionally hold
 * SET LOCAL "app.current_tenant".
 */
async function loadBatchEvidence(
  trx: Knex.Transaction,
  scope: BatchScope
): Promise<EvidenceRow[]> {
  // Migration 0246 supplies durable replacement custody for every Pack read.
  const acquisitionCustody = `
      UNION ALL
      SELECT a.lasyncro_line_item_id, au.lasyncro_unit_id, au.exact_scanned AS exact_at_pick
      FROM pack_replacement_acquisition_units au
      JOIN pack_replacement_acquisitions a
        ON a.shop_id = au.shop_id AND a.operation_id = au.operation_id
      WHERE a.shop_id = ? AND a.pick_batch_id = ?`;
  const result = await trx.raw(
    `
    WITH custody AS (
      -- Pick custody of this batch: exact LSU scans (lineage) and active
      -- quantity settlements. Released settlements are no longer custody.
      SELECT psl.lasyncro_line_item_id, pul.lasyncro_unit_id, TRUE AS exact_at_pick
      FROM pick_scan_unit_lineage pul
      JOIN pick_scan_log psl ON psl.scan_id = pul.scan_id AND psl.shop_id = pul.shop_id
      WHERE psl.shop_id = ? AND psl.pick_batch_id = ? AND psl.status = 'confirmed'
      UNION ALL
      SELECT psl.lasyncro_line_item_id, pus.lasyncro_unit_id, FALSE AS exact_at_pick
      FROM pick_scan_unit_settlement pus
      JOIN pick_scan_log psl ON psl.scan_id = pus.scan_id AND psl.shop_id = pus.shop_id
      WHERE psl.shop_id = ? AND psl.pick_batch_id = ? AND psl.status = 'confirmed'
        AND pus.released_at IS NULL
      ${acquisitionCustody}
    ),
    required AS (
      -- UQ-01 Option D: LSU-required = scanned at Pick, or settled with an
      -- acknowledged physical label. Never inferred from row existence.
      SELECT DISTINCT c.lasyncro_line_item_id, c.lasyncro_unit_id
      FROM custody c
      LEFT JOIN inventory_units iu
        ON iu.shop_id = ? AND iu.lasyncro_unit_id = c.lasyncro_unit_id
      WHERE (c.exact_at_pick OR iu.label_printed_at IS NOT NULL)
        AND NOT EXISTS (
          SELECT 1
          FROM order_line_items recovered_line
          JOIN orders recovered_order
            ON recovered_order.lasyncro_order_id =
               recovered_line.lasyncro_order_id
          WHERE recovered_line.lasyncro_line_item_id =
                c.lasyncro_line_item_id
            AND recovered_order.shopify_amendment_pending
                ->'recovered_units' @> jsonb_build_array(
                  jsonb_build_object(
                    'line_id', c.lasyncro_line_item_id,
                    'unit_id', c.lasyncro_unit_id
                  )
                )
        )
    )
    SELECT
      pbo.lasyncro_order_id,
      oli.lasyncro_line_item_id,
      oli.lasyncro_variant_id,
      oli.quantity AS ordered_quantity,
      CASE WHEN EXISTS (
        SELECT 1 FROM pack_scan_log committed_pack
        WHERE committed_pack.shop_id = pbo.shop_id
          AND committed_pack.lasyncro_order_id = pbo.lasyncro_order_id
          AND committed_pack.status = 'confirmed'
      ) THEN NULL
      WHEN ${pendingShopifyOrderUpdateSql('amendment_order')}
        THEN 'changed_items'
      WHEN jsonb_typeof(amendment_order.shopify_amendment_pending->'task_ids') = 'array'
        AND jsonb_array_length(amendment_order.shopify_amendment_pending->'task_ids') > 0
        AND NOT EXISTS (
          SELECT 1
          FROM jsonb_array_elements_text(amendment_order.shopify_amendment_pending->'task_ids') AS task_id(id)
          LEFT JOIN problem_center_tasks pct
            ON pct.shop_id = pbo.shop_id AND pct.problem_task_id = task_id.id::uuid
          LEFT JOIN stow_tasks st
            ON st.shop_id = pbo.shop_id AND st.source_task_id = pct.problem_task_id
              AND st.trigger = 'order_cancelled_mid_pick'
          WHERE pct.status IS DISTINCT FROM 'resolved'
            OR st.status IS DISTINCT FROM 'completed'
        ) THEN NULL
      ELSE amendment_order.shopify_amendment_pending->>'kind' END
        AS amendment_hold,
      to_jsonb(ows)->>'pack_verification_epoch' AS pack_exception_epoch,
      COALESCE(ows.status IN ('packed', 'shipped', 'partially_shipped'), FALSE) AS already_packed,
      COALESCE(pick.qty, 0) AS picked_quantity,
      COALESCE(pack.qty, 0) AS packed_quantity,
      COALESCE(pack.generic_qty, 0) AS generic_packed_quantity,
      COALESCE(pack.exact_required, 0) AS lsu_verified_quantity,
      COALESCE(pack.exact_other, 0) AS exact_other_quantity,
      (SELECT COUNT(*) FROM required r
        WHERE r.lasyncro_line_item_id = oli.lasyncro_line_item_id)::int AS lsu_required_quantity,
      EXISTS (
        SELECT 1
        FROM pick_exceptions pe
        WHERE pe.shop_id = pbo.shop_id
          AND pe.pick_batch_id = pbo.pick_batch_id
          AND pe.lasyncro_line_item_id = oli.lasyncro_line_item_id
          AND pe.exception_type IN ('item_missing', 'short_pick')
      ) AS has_fulfillment_exception
    FROM pick_batch_orders pbo
    JOIN orders amendment_order
      ON amendment_order.lasyncro_order_id = pbo.lasyncro_order_id
      AND amendment_order.shop_id = pbo.shop_id
    JOIN order_line_items oli
      ON oli.lasyncro_order_id = pbo.lasyncro_order_id
    LEFT JOIN order_warehouse_status ows ON ows.lasyncro_order_id = pbo.lasyncro_order_id
    LEFT JOIN LATERAL (
      SELECT SUM(psl.quantity_confirmed)::int AS qty
      FROM pick_scan_log psl
      WHERE psl.shop_id = pbo.shop_id
        AND psl.pick_batch_id = pbo.pick_batch_id
        AND psl.lasyncro_line_item_id = oli.lasyncro_line_item_id
        AND psl.status = 'confirmed'
    ) pick ON TRUE
    LEFT JOIN LATERAL (
      SELECT
        SUM(pkl.quantity_confirmed)::int AS qty,
        SUM(pkl.quantity_confirmed) FILTER (WHERE pkl.lasyncro_unit_id IS NULL)::int AS generic_qty,
        COUNT(*) FILTER (WHERE pkl.lasyncro_unit_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM required r
          WHERE r.lasyncro_line_item_id = pkl.lasyncro_line_item_id
            AND r.lasyncro_unit_id = pkl.lasyncro_unit_id))::int AS exact_required,
        COUNT(*) FILTER (WHERE pkl.lasyncro_unit_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM required r
          WHERE r.lasyncro_line_item_id = pkl.lasyncro_line_item_id
            AND r.lasyncro_unit_id = pkl.lasyncro_unit_id))::int AS exact_other
      FROM pack_scan_log pkl
      WHERE pkl.shop_id = pbo.shop_id
        AND pkl.pick_batch_id = pbo.pick_batch_id
        AND pkl.lasyncro_line_item_id = oli.lasyncro_line_item_id
        AND pkl.status = 'confirmed'
        AND (to_jsonb(pkl)->>'verification_epoch') IS NOT DISTINCT FROM (to_jsonb(ows)->>'pack_verification_epoch')
    ) pack ON TRUE
    WHERE pbo.shop_id = ?
      AND pbo.pick_batch_id = ?
    `,
    [
      scope.shopId, scope.pickBatchId,
      scope.shopId, scope.pickBatchId,
      scope.shopId, scope.pickBatchId,
      scope.shopId,
      scope.shopId, scope.pickBatchId,
    ]
  );

  return result.rows as EvidenceRow[];
}

async function loadBatchDecisions(
  trx: Knex.Transaction,
  scope: BatchScope
): Promise<DecisionRow[]> {
  return trx('pack_decision_requests')
    .where({ shop_id: scope.shopId, pick_batch_id: scope.pickBatchId })
    .select('lasyncro_order_id', 'lasyncro_line_item_id', 'status', 'partial_shipment');
}

/**
 * Commercial authorization for one order.
 *
 * Fail-closed precedence: an explicit hold outranks an approval, so a
 * contradictory pair of decisions can never open the shipment path. A rejected
 * decision means "hold this order" — it does NOT mean requeue, and nothing here
 * or downstream may detach it from its batch.
 *
 * GH-1234: an approval covers only the line it names, so every short line needs
 * its own. Approval of another line, short or healthy, authorizes nothing here.
 * An order that is already packed is not re-judged: it was authorized under the
 * rule in force at the time, and its contents can no longer change.
 */
function classifyDecisions(
  decisions: DecisionRow[],
  shortLineIds: string[],
  alreadyPacked: boolean
): PackEligibilityStatus {
  const held = decisions.some(
    (d) =>
      d.status === 'rejected' ||
      (d.status === 'approved' && d.partial_shipment !== true)
  );
  if (held) return 'held';

  const approvedLines = new Set(
    decisions
      .filter((d) => d.status === 'approved' && d.partial_shipment === true)
      .map((d) => d.lasyncro_line_item_id)
  );
  const authorized = alreadyPacked
    ? approvedLines.size > 0
    : shortLineIds.every((lineId) => approvedLines.has(lineId));
  if (authorized) return 'approved_partial';

  return 'authorization_required';
}

interface ResolvedCycleRow {
  lasyncro_order_id: string;
  cycle_id: string;
  outcome: 'full' | 'partial';
  result: any;
}

/**
 * One additional batch-level query, only for exception-cycle orders.
 * Ordinary Pack orders retain their existing query path.
 */
async function loadResolvedCycles(
  trx: Knex.Transaction,
  scope: BatchScope,
  evidence: EvidenceRow[]
): Promise<ResolvedCycleRow[]> {

  const orderIds = [...new Set(
    evidence
      .filter(row => row.pack_exception_epoch != null)
      .map(row => row.lasyncro_order_id)
  )];

  if (!orderIds.length) return [];

  return trx('pack_order_resolution_events as e')
    .where({
      'e.shop_id': scope.shopId,
      'e.pick_batch_id': scope.pickBatchId
    })
    .whereIn('e.lasyncro_order_id', orderIds)
    .whereRaw(`NOT EXISTS (
      SELECT 1 FROM pack_decision_requests d
      WHERE d.shop_id = e.shop_id
        AND d.pick_batch_id = e.pick_batch_id
        AND d.lasyncro_order_id = e.lasyncro_order_id
        AND (
          d.status = 'pending'
          OR (
            d.exception_cycle_id = e.cycle_id
            AND (
              d.status <> 'approved'
              OR d.resolution_evidence->>'operation_id'
                 IS DISTINCT FROM e.operation_id::text
            )
          )
        )
    )`)
    .select(
      'e.lasyncro_order_id',
      'e.cycle_id',
      'e.outcome',
      'e.result'
    );
}

/**
 * Interpret authoritative physical resolution evidence.
 * Never grant additional quantity from a closure boolean.
 */
function projectResolvedCycle(
  evidence: EvidenceRow[],
  history: ResolvedCycleRow[]
) {
  if (!evidence.length) return null;

  // Fresh verification: the current epoch must be the resumption epoch
  // minted by exactly one committed resolution of this order.
  const epoch = evidence[0].pack_exception_epoch;
  const current = history.filter(r =>
    r.result?.resumptionEpoch != null &&
    r.result.resumptionEpoch === epoch
  );
  if (current.length !== 1) return null;
  const resolution = current[0];

  if (evidence.some(row =>
    row.pack_exception_epoch !== resolution.result.resumptionEpoch
  )) return null;

  const result = resolution.result;

  if (
    !result ||
    !['full', 'partial'].includes(resolution.outcome) ||
    result.outcome !== resolution.outcome ||
    result.cycleId !== resolution.cycle_id ||
    result.orderId !== resolution.lasyncro_order_id ||
    !Array.isArray(result.targets) ||
    !Array.isArray(result.outboundDispositions) ||
    result.targets.length !== evidence.length
  ) return null;

  const damaged = new Map<string, number>();
  const units = new Set<string>();

  // Written-off units accumulate across every committed cycle of the order;
  // a later cycle must never resurrect an earlier write-off.
  for (const prior of history) {
    if (
      prior.lasyncro_order_id !== resolution.lasyncro_order_id ||
      !Array.isArray(prior.result?.outboundDispositions)
    ) return null;
  }

  for (const [disposition, cycleId] of history.flatMap(prior =>
    (prior.result.outboundDispositions as any[]).map(d =>
      [d, prior.cycle_id] as const))) {
    if (
      !disposition ||
      disposition.custody_basis !== 'outbound' ||
      disposition.cycle_id !== cycleId ||
      disposition.order_id !== resolution.lasyncro_order_id ||
      !['usable', 'damaged'].includes(disposition.disposition) ||
      typeof disposition.lasyncro_unit_id !== 'string' ||
      !disposition.lasyncro_unit_id ||
      units.has(disposition.lasyncro_unit_id) ||
      !evidence.some(row =>
        row.lasyncro_line_item_id === disposition.line_item_id &&
        row.lasyncro_variant_id === disposition.variant_id
      )
    ) return null;

    units.add(disposition.lasyncro_unit_id);

    if (disposition.disposition === 'damaged') {
      damaged.set(
        disposition.line_item_id,
        (damaged.get(disposition.line_item_id) ?? 0) + 1
      );
    }
  }

  // Acquired replacement/located units accumulate across committed cycles.
  const acquired = new Map<string, number>();
  for (const prior of history) {
    const list = prior.result?.acquisitions ?? [];
    if (!Array.isArray(list)) return null;
    for (const a of list) {
      const q = Number(a?.quantity);
      if (!Number.isSafeInteger(q) || q <= 0 || a.cycleId !== prior.cycle_id) return null;
      acquired.set(a.lineId, (acquired.get(a.lineId) ?? 0) + q);
    }
  }

  const targets = new Map<string, {
    quantity: number;
    lsuRequired: number;
  }>();

  for (const row of evidence) {
    const matches = result.targets.filter(
      (t: any) => t.lineId === row.lasyncro_line_item_id
    );

    if (matches.length !== 1) return null;

    const target = matches[0];
    const ordered = Number(row.ordered_quantity);
    const picked = Number(row.picked_quantity);
    const required = Number(row.lsu_required_quantity);
    const writtenOff = damaged.get(row.lasyncro_line_item_id) ?? 0;
    const gained = acquired.get(row.lasyncro_line_item_id) ?? 0;

    if (
      ![ordered, picked, required, target.approvedTarget,
        target.remainingDeficit].every(Number.isSafeInteger) ||
      ordered <= 0 ||
      picked < 0 ||
      picked > ordered ||
      required < writtenOff ||
      required > picked + gained ||
      (target.acquiredQuantity ?? 0) !== gained ||
      target.approvedTarget !== picked + gained - writtenOff ||
      target.approvedTarget < 0 ||
      target.approvedTarget > ordered ||
      target.remainingDeficit !== ordered - target.approvedTarget ||
      (resolution.outcome === 'full' &&
       target.approvedTarget !== ordered)
    ) return null;

    targets.set(row.lasyncro_line_item_id, {
      quantity: target.approvedTarget,
      lsuRequired: required - writtenOff
    });
  }

  if (![...targets.values()].some(t => t.quantity > 0)) {
    return null;
  }

  if (
    resolution.outcome === 'partial' &&
    !evidence.some(row =>
      targets.get(row.lasyncro_line_item_id)!.quantity <
      Number(row.ordered_quantity)
    )
  ) return null;

  return {
    status: resolution.outcome === 'full'
      ? 'full_pack' as const
      : 'approved_partial' as const,
    targets
  };
}

function buildOrderEligibility(
  lasyncroOrderId: string,
  evidence: EvidenceRow[],
  decisions: DecisionRow[],
  history: ResolvedCycleRow[] = []
): OrderPackEligibility {
  const restored = projectResolvedCycle(evidence, history);
  const rawLines = evidence.map((row) => {
    const orderedQuantity = Number(row.ordered_quantity);
    const pickedQuantity = Number(row.picked_quantity);
    const packedQuantity = Number(row.packed_quantity);

    /**
     * A fulfillment deficit is a RECORDED Pick outcome, not merely an absence
     * of scan rows. Only a line that Pick actually reported short
     * (item_missing / short_pick) is measured against its physical evidence.
     *
     * This distinction matters: not every batch reaches Pack through
     * unit-level pick scanning, and treating "no pick_scan_log row" as
     * "units are missing" would hold back orders the warehouse never reported
     * a problem for. Absence of a report means Pick found no shortfall.
     *
     * Where a shortfall WAS reported, physical evidence becomes the ceiling —
     * capped by the ordered quantity, so an over-pick never authorises
     * shipping more than the customer bought.
     */
    const restoredLine = restored?.targets.get(
      row.lasyncro_line_item_id
    );

    const physicallyAvailable = restoredLine
      ? restoredLine.quantity
      : row.has_fulfillment_exception
        ? Math.min(orderedQuantity, pickedQuantity)
        : orderedQuantity;

    return {
      lasyncroLineItemId: row.lasyncro_line_item_id,
      lasyncroVariantId: row.lasyncro_variant_id,
      orderedQuantity,
      pickedQuantity,
      packedQuantity,
      physicallyAvailable,
      deficitQuantity: orderedQuantity - physicallyAvailable,
      lsuRequired: restoredLine?.lsuRequired ??
        Number(row.lsu_required_quantity),
      lsuVerified: Number(row.lsu_verified_quantity),
      exactOther: Number(row.exact_other_quantity),
      genericPacked: Number(row.generic_packed_quantity),
    };
  });

  const shortLineIds = rawLines
    .filter((l) => l.deficitQuantity > 0)
    .map((l) => l.lasyncroLineItemId);
  const hasDeficit = shortLineIds.length > 0;

  // Until atomic, custody-backed resolution is integrated, EVERY new-cycle order stays blocked.
  // Legacy approval booleans cannot authorize it, even when Pick quantity appears complete.
  const exceptionCycleBlocked = evidence.some(row => row.pack_exception_epoch != null);
  const amendmentHold = evidence.find(
    row => row.amendment_hold
  )?.amendment_hold;

  const status: PackEligibilityStatus = amendmentHold
    ? 'held'
    : exceptionCycleBlocked
    ? restored?.status ?? 'authorization_required'
    : hasDeficit
      ? classifyDecisions(decisions, shortLineIds, evidence.some(row => row.already_packed))
      : 'full_pack';

  const packable = status === 'full_pack' || status === 'approved_partial';

  const lines: PackEligibilityLine[] = rawLines.map((l) => {
    // A non-authorized order exposes no packable surface at all.
    const packableQuantity = packable ? l.physicallyAvailable : 0;
    // Only as many LSU-required units as the line may actually ship are owed.
    const lsuTarget = Math.min(l.lsuRequired, packableQuantity);
    const genericAllowance = Math.max(0, packableQuantity - l.lsuRequired);
    return {
      lasyncroLineItemId: l.lasyncroLineItemId,
      lasyncroVariantId: l.lasyncroVariantId,
      orderedQuantity: l.orderedQuantity,
      pickedQuantity: l.pickedQuantity,
      packedQuantity: l.packedQuantity,
      packableQuantity,
      deficitQuantity: l.deficitQuantity,
      lsuRequiredQuantity: l.lsuRequired,
      lsuVerifiedQuantity: l.lsuVerified,
      lsuOutstandingQuantity: Math.max(0, lsuTarget - l.lsuVerified),
      genericPackedQuantity: l.genericPacked,
      genericRemainingQuantity: Math.max(0, genericAllowance - l.genericPacked - l.exactOther),
    };
  });

  return {
    lasyncroOrderId,
    status,
    ...(amendmentHold ? { amendmentHold } : {}),
    packable,
    hasDeficit,
    // Closure never waits on a unit that does not physically exist, and never
    // closes while an LSU-required unit is still unverified (Option D).
    packEvidenceComplete:
      packable && lines.every(
        (l) => l.packedQuantity >= l.packableQuantity && l.lsuOutstandingQuantity === 0
      ),
    lines,
  };
}

/**
 * Eligibility for every order in the batch, keyed by lasyncro_order_id.
 * One pair of queries for the whole batch — callers iterating a batch must use
 * this rather than calling the single-order variant in a loop.
 */
export async function getBatchPackEligibility(
  trx: Knex.Transaction,
  scope: BatchScope
): Promise<Map<string, OrderPackEligibility>> {
  const [evidence, decisions] = await Promise.all([
    loadBatchEvidence(trx, scope),
    loadBatchDecisions(trx, scope),
  ]);

  const resolutions = await loadResolvedCycles(
    trx, scope, evidence
  );

  const byOrder = new Map<string, EvidenceRow[]>();
  for (const row of evidence) {
    const bucket = byOrder.get(row.lasyncro_order_id) ?? [];
    bucket.push(row);
    byOrder.set(row.lasyncro_order_id, bucket);
  }

  const result = new Map<string, OrderPackEligibility>();
  for (const [orderId, rows] of byOrder) {
    result.set(
      orderId,
      buildOrderEligibility(
        orderId,
        rows,
        decisions.filter((d) => d.lasyncro_order_id === orderId),
        resolutions.filter(r => r.lasyncro_order_id === orderId)
      )
    );
  }
  return result;
}

/**
 * Eligibility for a single order in a batch.
 * Returns null when the order is not a member of the batch, or has no lines.
 */
export async function getOrderPackEligibility(
  trx: Knex.Transaction,
  scope: BatchScope & { lasyncroOrderId: string }
): Promise<OrderPackEligibility | null> {
  const eligibility = await getBatchPackEligibility(trx, scope);
  return eligibility.get(scope.lasyncroOrderId) ?? null;
}

/**
 * Mutation-boundary guard. Throws before any Pack write when the order is not
 * commercially authorized, or when the requested quantity exceeds the physical
 * Pick evidence for that line.
 *
 * Every Pack entry path (direct scan, unit free-scan, invoice close) funnels
 * through this so a direct API call cannot evade the gate.
 */
export async function assertOrderPackEligible(
  trx: Knex.Transaction,
  scope: BatchScope & {
    lasyncroOrderId: string;
    lasyncroLineItemId?: string;
    quantityConfirmed?: number;
  }
): Promise<OrderPackEligibility> {
  const eligibility = await getOrderPackEligibility(trx, scope);

  if (!eligibility) {
    throw new Error(`${PACK_ORDER_NOT_AUTHORIZED}:not_in_batch`);
  }

  if (!eligibility.packable) {
    throw new Error(`${PACK_ORDER_NOT_AUTHORIZED}:${eligibility.amendmentHold ?? eligibility.status}`);
  }

  if (scope.lasyncroLineItemId && typeof scope.quantityConfirmed === 'number') {
    const line = eligibility.lines.find(
      (l) => l.lasyncroLineItemId === scope.lasyncroLineItemId
    );

    if (!line) {
      throw new Error(`${PACK_ORDER_NOT_AUTHORIZED}:line_not_in_order`);
    }

    const remaining = line.packableQuantity - line.packedQuantity;
    if (scope.quantityConfirmed > remaining) {
      throw new Error(
        `${PACK_QUANTITY_EXCEEDS_PICK_EVIDENCE}:` +
          `requested=${scope.quantityConfirmed},available=${remaining},` +
          `picked=${line.pickedQuantity},ordered=${line.orderedQuantity}`
      );
    }
  }

  return eligibility;
}

/** True when the order may not be packed and still carries a deficit. */
export function isHeldForFulfillmentDeficit(
  eligibility: OrderPackEligibility
): boolean {
  return eligibility.hasDeficit && !eligibility.packable;
}

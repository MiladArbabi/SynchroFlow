import { buildOpeningInventoryPhysicalTarget, resolveOpeningInventoryParticipatingWarehouse } from './openingInventoryPhysicalTarget.service.js';
import { assertRecountClaimGeneration, recountRecoveryFailure, executeRecountOperation, recountOperationRequest, recountFinishAcknowledgement, type RecountOperationIdentity } from './recountOperationRecovery.service.js';
import { lockLocationHierarchy } from '../inventory/locationHierarchy.service.js';
import { assertRecountLocationsEligible } from '../inventory/locationLifecycleEligibility.service.js';
import { Knex } from 'knex';
import type { PhoneContext } from '@lasyncro/backend-core/services/phone-session.service.js';
import { releaseTaskDevice, taskDeviceRefusal } from '../phone/taskDeviceLock.service.js';
import { v5 as uuidv5 } from 'uuid';
import { writeAuditLog } from '../audit/operatorAudit.service.js';
import { assertAssigneeHasSeat, assertMayStartWork } from '../billing/workSeat.service.js';
import { isActionAllowed } from '../permissions/permissionCache.service.js';
import { enqueueShopSnapshotJob } from '../shop-snapshot/enqueueShopSnapshotJob.js';
import { issueReconciledUnits, resolveUnitBarcode } from './inventoryUnit.service.js';
import {
  RecountRefusal,
  assessWindow,
  classifyRepresentation,
  custodyBlocker,
  decideReview,
  dispositionOf,
  hasCompetingCorrection,
  isUnresolvedLine,
  readCustodyEvidence,
  readPhysicalWindow,
  readRepresentationEvidence,
  requiresDisposition,
  wherePhysicalMovement,
  type LineFacts,
} from './recountCorrectionEligibility.service.js';
import {
  readCorrectionPublicationBaseline,
  registerRecountCorrectionIntent,
} from './shopifyRecountCorrectionSync.service.js';
import {
  RECOUNT_NAMESPACE, applyUnitSettlement, hasOpenStockReview, ownReviewEscalations, planReviewedCount, whereScannable,
  type CountSettlement,
} from './reviewedCountSettlement.service.js';
import { awaitsShopifyCheck } from './fulfillmentStockEvidence.service.js';
import { exchangePickedUnitPresentAtBin } from './pickLocationTruth.service.js';

/**
 * INVENTORY RECOUNT SERVICE (INV-PHYSICAL-COUNT-13 / INV-RECON-WRITER-14)
 * ------------------------------------------------------------------------
 * Records what an operator physically saw on a shelf, and turns approved
 * variances into ledger corrections.
 *
 * TWO INVARIANTS THIS FILE OWNS:
 *
 * 1. BLIND — expected_quantity is NEVER returned to an operator while
 *    task.blind is true. getOperatorLines() strips it. Enforced here rather
 *    than in the UI: a client that receives the value can leak it through
 *    behaviour (Receive auto-confirms at expected — that must not be copied).
 *
 * 2. DEFERRED CORRECTION (INV-PC-01) — recordCount() writes NO stock. Only
 *    commit() writes inventory_movements, and only for lines an owner has
 *    accepted. Same rule already governing pick, stow, and receive exceptions:
 *    the resolution action drives the movement, not the report.
 *
 * Idempotency mirrors stow.service.ts: movement ids are uuidv5-derived from the
 * recount line id, with onConflict(device_event_id).ignore(), so a retried
 * commit cannot double-correct.
 */
export interface RecountLineInput {
  lasyncro_variant_id: string;
  location_code: string;
}

/**
 * SF-PROBLEM-BIN-B-S1 — RECOUNT PROTECTION
 * ----------------------------------------
 * Stock in a Problem Bin or quarantine zone is exact-LSU custody: every unit
 * there is owned by an open Problem Center incident (0226 Receive-held, 0231
 * Problem Bin quarantine). An ordinary recount correction is variant-grain and
 * would change that stock without touching the units or their incidents, so
 * the next resolution would debit stock that no longer matches custody.
 *
 * Broad scopes (full, variant_set) silently skip these zones; suggested
 * already counts only pick/storage. Naming one explicitly (location,
 * locations) is refused with RECOUNT_LOCATION_PROTECTED. commitRecount and
 * reviewLine('accept') refuse lines created before this guard existed — the
 * owner escalates them to Problem Center, which removes them from commit
 * (RECOUNT-EXCEPTIONS-80). Missing quarantined units are investigated in
 * Problem Center, never corrected here.
 */
export const RECOUNT_PROTECTED_ZONE_TYPES = ['problem', 'quarantine'] as const;
export const RECOUNT_LOCATION_PROTECTED = 'RECOUNT_LOCATION_PROTECTED';

/** Location codes (of those given) in a protected zone, sorted. Active or not:
 * deactivating a Problem Bin does not release the custody it holds. */
export async function findProtectedRecountLocations(
  trx: Knex.Transaction,
  shopId: number,
  locationCodes: readonly string[]
): Promise<string[]> {
  if (locationCodes.length === 0) return [];
  const rows: string[] = await trx('warehouse_locations')
    .where({ shop_id: shopId })
    .whereIn('location_code', [...new Set(locationCodes)])
    .whereIn('zone_type', RECOUNT_PROTECTED_ZONE_TYPES as unknown as string[])
    .orderBy('location_code', 'asc')
    .pluck('location_code');
  return rows;
}

/**
 * Atomically increments recount_label_sequence. Mirrors the prob_label pattern
 * at wms.controller.ts:3950 — UPDATE ... RETURNING so concurrent creates cannot
 * collide on the shop_id+label unique constraint.
 */
async function nextRecountLabel(
  trx: Knex.Transaction,
  shopId: number
): Promise<string> {
  const result = await trx.raw(
    `UPDATE shop_wms_settings
     SET recount_label_sequence = recount_label_sequence + 1, updated_at = NOW()
     WHERE shop_id = ?
     RETURNING recount_label_sequence`,
    [shopId]
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error(
      `[RECOUNT_CREATE] shop_wms_settings row missing for shop ${shopId} — cannot allocate label`
    );
  }
  return `CNT-${shopId}-${String(row.recount_label_sequence).padStart(4, '0')}`;
}

/**
 * Suggested scope: the reason counting drops from hours to minutes. Rather than
 * asking the operator to count everything, select only what the ledger has
 * reason to distrust:
 *   - unlocated sale debt at the warehouse root (INV-SALE-LOCATION-19)
 *   - negative on_hand (phantom stock, PROJ-004)
 *   - stock held with no movement in 60 days
 * Returns bin-grain rows; root rows are excluded because there is no shelf to
 * walk to.
 */
/**
 * RECOUNT-CTA-33c: the suspect CTE, shared by the creation path and the
 * preview. Three criteria are OR-ed; a bin can match more than one.
 *   negative_on_hand  on_hand < 0            — a recorded contradiction
 *   unlocated_sale    sale with no pick      — stock left without a movement
 *   dormant           no movement in 60 days — nothing has confirmed it
 * reason ranks by severity (1 = worst) so a bin reports ONE answer to
 * "why should I walk there", not a list. Root location and non-sellable
 * zones are excluded per RECOUNT-SELLABLE-30.
 */
function suspectCte(shopId: number): string {
  return `WITH root AS (
      SELECT warehouse_id, root_location_code FROM warehouses
      WHERE warehouse_id = ? AND shop_id = ?
    ),
      suspect AS (
      SELECT it.lasyncro_variant_id, it.location_code,
              it.on_hand_quantity,
              wl.position_x, wl.position_y,
              lane.position_y AS lane_y, lane.position_x AS lane_x,
              CASE
                WHEN it.on_hand_quantity < 0 THEN 'negative_on_hand'
                WHEN it.lasyncro_variant_id IN (
                  SELECT DISTINCT lasyncro_variant_id FROM inventory_movements
                  WHERE shop_id = ${shopId} AND triggered_by = 'reconciliation_unlocated'
                ) THEN 'unlocated_sale'
                ELSE 'dormant'
              END AS reason,
              CASE
                WHEN it.on_hand_quantity < 0 THEN 1
                WHEN it.lasyncro_variant_id IN (
                  SELECT DISTINCT lasyncro_variant_id FROM inventory_movements
                  WHERE shop_id = ${shopId} AND triggered_by = 'reconciliation_unlocated'
                ) THEN 2
                ELSE 3
              END AS reason_rank
      FROM inventory_truth it
      JOIN warehouse_locations wl
        ON wl.shop_id = it.shop_id
        AND wl.location_code = it.location_code
      LEFT JOIN warehouse_locations lane
        ON lane.shop_id = wl.shop_id
        AND lane.location_code = wl.parent_location_code
      WHERE it.shop_id = ?
        AND it.location_code <> (SELECT root_location_code FROM root)
        AND wl.zone_type IN ('pick', 'storage')
        AND wl.active = true
        AND wl.warehouse_id = (SELECT warehouse_id FROM root)
        AND it.on_hand_quantity <> 0
        AND (
          it.on_hand_quantity < 0
          OR it.lasyncro_variant_id IN (
            SELECT DISTINCT lasyncro_variant_id FROM inventory_movements
            WHERE shop_id = ? AND triggered_by = 'reconciliation_unlocated'
          )
          OR (NOT EXISTS (
            SELECT 1 FROM inventory_movements m
            WHERE m.shop_id = it.shop_id
              AND m.lasyncro_variant_id = it.lasyncro_variant_id
              AND m.location_code = it.location_code
              AND m.occurred_at > NOW() - INTERVAL '60 days'
          ))
        )
    )`;
}

/**
 * Walk order: lane, then bin within lane (RECOUNT-WALKORDER-27b).
 */
const SUSPECT_WALK_ORDER = `ORDER BY COALESCE(lane_y, 9999) ASC,
              COALESCE(lane_x, 9999) ASC,
              COALESCE(position_x, 9999) ASC,
              COALESCE(position_y, 9999) ASC,
              location_code ASC`;

/**
 * Creation path. Returns one row PER LINE (variant x location).
 * Contract unchanged by RECOUNT-CTA-33c: still exactly
 * lasyncro_variant_id + location_code, same order. The consumer at the
 * inventory_recount_lines insert maps field-by-field, but this is the
 * write path that terminates in a reconciliation_correction — its output
 * is deliberately not widened.
 */
export async function selectSuggestedLines(
  trx: Knex.Transaction,
  shopId: number,
  warehouseId: string
): Promise<RecountLineInput[]> {
  const rows = await trx.raw(
    `${suspectCte(shopId)}
    SELECT lasyncro_variant_id, location_code FROM suspect
    ${SUSPECT_WALK_ORDER}`,
    [warehouseId, shopId, shopId, shopId]
  );
  return rows.rows;
}

export interface SuspectBinPreview {
  location_code: string;
  reason: 'negative_on_hand' | 'unlocated_sale' | 'dormant';
  variant_count: number;
  units: number;
  position_x: number | null;
  position_y: number | null;
}

/**
 * Preview path. Returns one row PER BIN, not per line — a bin holding four
 * suspect variants is one map marker and one report row, but four recount
 * lines. Read-only: creates nothing, writes nothing.
 * reason is the most severe matched (MIN of reason_rank).
 *
 * RECOUNT-PREVIEW-NOTENANT-123: callers must supply a tenant-framed
 * transaction. The query reads FORCE-RLS inventory/warehouse tables and must
 * never run against the shared Knex pool without SET LOCAL tenant context.
 */
export async function previewSuggestedBins(
  trx: Knex.Transaction,
  shopId: number,
  warehouseId: string
): Promise<SuspectBinPreview[]> {
  const rows = await trx.raw(
    `${suspectCte(shopId)}
    SELECT location_code,
           (ARRAY_AGG(reason ORDER BY reason_rank ASC))[1] AS reason,
           COUNT(*)::integer AS variant_count,
           COALESCE(SUM(on_hand_quantity), 0)::integer AS units,
           MIN(position_x) AS position_x,
           MIN(position_y) AS position_y,
           MIN(COALESCE(lane_y, 9999)) AS ord_lane_y,
           MIN(COALESCE(lane_x, 9999)) AS ord_lane_x,
           MIN(COALESCE(position_x, 9999)) AS ord_x,
           MIN(COALESCE(position_y, 9999)) AS ord_y
    FROM suspect
    GROUP BY location_code
    ORDER BY ord_lane_y ASC, ord_lane_x ASC, ord_x ASC, ord_y ASC, location_code ASC`,
    [warehouseId, shopId, shopId, shopId]
  );
  return rows.rows.map((r: any) => ({
    location_code: r.location_code,
    reason: r.reason,
    variant_count: Number(r.variant_count),
    units: Number(r.units),
    position_x: r.position_x === null ? null : Number(r.position_x),
    position_y: r.position_y === null ? null : Number(r.position_y),
  }));
}

/**
 * RECOUNT-WAREHOUSE-31 — resolve the shop's default warehouse.
 * Mirrors floor-planning.controller.ts:687. Throws rather than picking one
 * arbitrarily: a recount against the wrong warehouse produces variance on
 * every line, so a loud failure is far cheaper than a silent mismatch.
 */
export async function resolveDefaultWarehouseId(
  trx: Knex.Transaction,
  shopId: number
): Promise<string> {
  const row = await trx('warehouses')
    .where({ shop_id: shopId, is_default: true, active: true })
    .select('warehouse_id')
    .first();

    if (!row?.warehouse_id) {
    /**
     * Message wording is load-bearing: recountErrorStatus() maps
     * `.includes('requires')` to 400. Without that token this returns 500 —
     * a client error reported as a server fault.
     */
    throw new Error(
      '[RECOUNT_CREATE] No default warehouse for this shop — this request requires an explicit warehouse_id'
    );
  }

  return row.warehouse_id;
}

export async function createRecountTask(
  trx: Knex.Transaction,
  params: {
    shopId: number;
    warehouseId?: string;
    scope: 'full' | 'location' | 'locations' | 'variant_set' | 'suggested';
    createdBy: number;
    assignedTo?: number | null;
    locationCode?: string;
    locationCodes?: string[];
    variantIds?: string[];
    /**
     * GH-1372 C5 — owner-ratified bounded zero-baseline recovery. Variants an
     * operator physically found at `locationCode` while the ledger carries no
     * stock there. Each becomes one measured line with `expected_quantity = 0`,
     * so the existing commit path proves the correction instead of inventing a
     * no-PO intake. Refused unless the bin is verifiably empty of this variant,
     * carries no labelled footprint and no competing custody: labelled or
     * uncertain stock goes to exact-unit investigation / Problem Center.
     */
    discoveredVariantIds?: string[];
    notes?: string;
  }
): Promise<{ recount_task_id: string; label: string; line_count: number }> {
  const { shopId, scope, createdBy } = params;
  await lockLocationHierarchy(trx, shopId);
  // RECOUNT-WAREHOUSE-31: resolve before anything else — a label allocated
  // against an unresolvable warehouse burns a sequence number for nothing.
  const warehouseId =
    params.warehouseId ?? (await resolveDefaultWarehouseId(trx, shopId));
  const label = await nextRecountLabel(trx, shopId);

  let lines: RecountLineInput[];
  if (scope === 'suggested') {
    lines = await selectSuggestedLines(trx, shopId, warehouseId);
  } else {
    // SF-PROBLEM-BIN-B-S1: an explicitly named protected location is refused,
    // never silently dropped — the caller asked for exactly that bin.
    const explicitCodes =
      scope === 'location' && params.locationCode ? [params.locationCode]
        : scope === 'locations' ? (params.locationCodes ?? [])
        : [];
    const protectedCodes = await findProtectedRecountLocations(trx, shopId, explicitCodes);
    if (protectedCodes.length > 0) {
      throw new Error(
        `[RECOUNT_CREATE] ${RECOUNT_LOCATION_PROTECTED}: ${protectedCodes.join(', ')} ` +
        'is a Problem Bin or quarantine location. Its units are held by Problem Center incidents; ' +
        'investigate or resolve them in Problem Center instead of recounting.'
      );
    }

    const q = trx('inventory_truth')
      .where({ shop_id: shopId })
      .whereNot('on_hand_quantity', 0)
      // Broad scopes skip protected zones (and explicit scopes are already
      // proven clean above).
      .whereNotExists(function () {
        this.select(trx.raw('1'))
          .from('warehouse_locations as pwl')
          .whereRaw('pwl.shop_id = inventory_truth.shop_id')
          .whereRaw('pwl.location_code = inventory_truth.location_code')
          .whereIn('pwl.zone_type', RECOUNT_PROTECTED_ZONE_TYPES as unknown as string[]);
      });
    if (scope === 'full' || scope === 'variant_set') {
      // Scope broad candidates before validation. Retain inactive locations in
      // this warehouse so the eligibility assertion still refuses them.
      q.whereExists(function () {
        this.select(trx.raw('1')).from('warehouse_locations as wl')
          .whereRaw('wl.shop_id = inventory_truth.shop_id')
          .whereRaw('wl.location_code = inventory_truth.location_code')
          .where('wl.warehouse_id', warehouseId);
      });
    }
    if (scope === 'location') {
      if (!params.locationCode) {
        throw new Error('[RECOUNT_CREATE] scope=location requires locationCode');
      }
      q.where({ location_code: params.locationCode });
    }

    if (scope === 'locations') {
      if (!params.locationCodes?.length) {
        throw new Error(
          '[RECOUNT_CREATE] scope=locations requires locationCodes'
        );
      }

      const warehouseLocations = await trx('warehouse_locations')
        .where({
          shop_id: shopId,
          warehouse_id: warehouseId,
        })
        .whereIn('location_code', params.locationCodes)
        .pluck('location_code');

      if (warehouseLocations.length !== params.locationCodes.length) {
        throw new Error(
          '[RECOUNT_CREATE] scope=locations requires every locationCode to belong to the selected warehouse'
        );
      }

      q.whereIn('location_code', params.locationCodes);
    }

    if (scope === 'variant_set') {
      if (!params.variantIds?.length) {
        throw new Error('[RECOUNT_CREATE] scope=variant_set requires variantIds');
      }
      q.whereIn('lasyncro_variant_id', params.variantIds);
    }
    lines = await q.select('lasyncro_variant_id', 'location_code');

    if (scope === 'locations') {
      const resolvedCodes = new Set(lines.map((line) => line.location_code));
      const unresolvedCode = params.locationCodes?.find(
        (locationCode) => !resolvedCodes.has(locationCode)
      );

      if (unresolvedCode) {
        throw new Error(
          '[RECOUNT_CREATE] scope=locations requires inventory lines for every selected location'
        );
      }
    }
  }

  // GH-1372 C5: append bounded zero-baseline lines before the empty-task guard,
  // so a bin whose only finding is unrecorded stock is still countable.
  const discovered = [...new Set(params.discoveredVariantIds ?? [])];
  if (discovered.length > 0) {
    if (scope !== 'location' || !params.locationCode) {
      throw new Error(
        '[RECOUNT_CREATE] discoveredVariantIds requires scope=location with locationCode'
      );
    }
    const discoveredLocation = params.locationCode;
    const known = await trx('variants')
      .where({ shop_id: shopId })
      .whereIn('lasyncro_variant_id', discovered)
      .pluck('lasyncro_variant_id');
    if (known.length !== discovered.length) {
      throw new Error(
        '[RECOUNT_CREATE] RECOUNT_DISCOVERED_VARIANT_UNKNOWN: every discovered variant must belong to this shop'
      );
    }
    for (const variantId of discovered) {
      if (lines.some((line) =>
        String(line.lasyncro_variant_id) === variantId &&
        String(line.location_code) === discoveredLocation
      )) {
        continue; // already counted by the ledger-derived scope
      }
      const truthHere: any = await trx('inventory_truth')
        .where({ shop_id: shopId, lasyncro_variant_id: variantId,
          location_code: discoveredLocation })
        .first('on_hand_quantity', 'reserved_quantity', 'committed_quantity');
      if (Number(truthHere?.on_hand_quantity ?? 0) !== 0) {
        throw new Error(
          '[RECOUNT_CREATE] RECOUNT_DISCOVERED_VARIANT_NOT_ZERO: this variant already has stock at the bin; recount it through the ordinary scope'
        );
      }
      if (
        Number(truthHere?.reserved_quantity ?? 0) !== 0 ||
        Number(truthHere?.committed_quantity ?? 0) !== 0
      ) {
        throw new Error(
          '[RECOUNT_CREATE] RECOUNT_DISCOVERED_VARIANT_CUSTODY: stock at this bin is reserved or committed; resolve custody first'
        );
      }
      const unitHere = await trx('inventory_units')
        .where({ shop_id: shopId, lasyncro_variant_id: variantId,
          current_location_code: discoveredLocation })
        .first('id');
      if (unitHere) {
        throw new Error(
          '[RECOUNT_CREATE] RECOUNT_DISCOVERED_VARIANT_LABELLED: labelled units are already recorded at this bin; use exact-unit investigation'
        );
      }
      const custody = custodyBlocker(await readCustodyEvidence(
        trx, shopId,
        { lasyncro_variant_id: variantId, location_code: discoveredLocation },
        [],
        // GH-1372 Step 1: custody proven to be other stock (different bin,
        // receive lineage, authorized placement) is not competing custody here.
        { excludeProvenElsewhere: true }
      ));
      if (custody) {
        throw new Error(
          `[RECOUNT_CREATE] RECOUNT_DISCOVERED_VARIANT_CUSTODY: ${custody}`
        );
      }
      lines.push({ lasyncro_variant_id: variantId, location_code: discoveredLocation });
    }
  }

  if (lines.length === 0) {
    throw new Error(
      `[RECOUNT_CREATE] No lines match scope=${scope} — refusing to create an empty task`
    );
  }

  await assertRecountLocationsEligible(trx, shopId, lines.map(line => line.location_code), warehouseId);

  const [task] = await trx('inventory_recount_tasks')
    .insert({
      shop_id: shopId,
      warehouse_id: warehouseId,
      label,
      scope,
      /**
       * Always 'dispatched'. Assignment is expressed by assigned_to, not by a
       * separate status: assigned_to set = only that operator may claim,
       * assigned_to null = first claim wins. One status, two dispatch modes.
       */
      status: 'dispatched',
      // RECOUNT-BLIND-BYPASS-71: counting is structurally blind.
      blind: true,
      assigned_to: params.assignedTo ?? null,
      created_by: createdBy,
      notes: params.notes ?? null,
    })
    .returning(['recount_task_id']);

  /**
   * expected_quantity is snapshotted HERE and never re-read. A sale landing
   * mid-count would otherwise shift the variance, and the operator would be
   * blamed for the system's own movement.
   */
  const truth = await trx('inventory_truth')
    .where({ shop_id: shopId })
    .select('lasyncro_variant_id', 'location_code', 'on_hand_quantity');
  const truthMap = new Map(
    truth.map((t: any) => [`${t.lasyncro_variant_id}:${t.location_code}`, t.on_hand_quantity])
  );

  await trx('inventory_recount_lines').insert(
    lines.map((l) => ({
      recount_task_id: task.recount_task_id,
      shop_id: shopId,
      lasyncro_variant_id: l.lasyncro_variant_id,
      location_code: l.location_code,
      expected_quantity:
        truthMap.get(`${l.lasyncro_variant_id}:${l.location_code}`) ?? 0,
    }))
  );

  console.info('[RECOUNT_TASK_CREATED]', {
    shopId, label, scope, lineCount: lines.length, assignedTo: params.assignedTo ?? null,
  });
  return { recount_task_id: task.recount_task_id, label, line_count: lines.length };
}


export type OpeningInventoryProgressState =
  | 'not_started'
  | 'in_progress'
  | 'needs_review'
  | 'complete';

export interface OpeningInventoryBinProgress {
  recount_task_id: string;
  location_code: string;
  status: string;
  progress_state: OpeningInventoryProgressState;
  assigned_to: number | null;
  claimed_by: number | null;
}

export interface OpeningInventoryProgress {
  warehouse_id: string;
  total_bins: number;
  complete_bins: number;
  in_progress_bins: number;
  needs_review_bins: number;
  not_started_bins: number;
  remaining_bins: number;
  progress_pct: number;
  all_bins_settled: boolean;
  bins: OpeningInventoryBinProgress[];
}

function openingInventoryProgressState(
  status: string
): OpeningInventoryProgressState {
  if (status === 'committed') return 'complete';

  if (status === 'manual_review' || status === 'cancelled') {
    return 'needs_review';
  }

  if (status === 'claimed' || status === 'counting') {
    return 'in_progress';
  }

  return 'not_started';
}

export async function getOpeningInventoryProgress(
  trx: Knex.Transaction,
  shopId: number,
  warehouseId: string
): Promise<OpeningInventoryProgress> {
  const rows = await trx('inventory_recount_tasks')
    .where({
      shop_id: shopId,
      warehouse_id: warehouseId,
      purpose: 'opening_inventory',
    })
    .select(
      'recount_task_id',
      'scope_location_code',
      'status',
      'assigned_to',
      'claimed_by'
    )
    .orderBy('scope_location_code', 'asc');

  const bins: OpeningInventoryBinProgress[] = rows.map((row: any) => ({
    recount_task_id: String(row.recount_task_id),
    location_code: String(row.scope_location_code),
    status: String(row.status),
    progress_state: openingInventoryProgressState(String(row.status)),
    assigned_to:
      row.assigned_to === null || row.assigned_to === undefined
        ? null
        : Number(row.assigned_to),
    claimed_by:
      row.claimed_by === null || row.claimed_by === undefined
        ? null
        : Number(row.claimed_by),
  }));

  const completeBins = bins.filter(
    (bin) => bin.progress_state === 'complete'
  ).length;

  const inProgressBins = bins.filter(
    (bin) => bin.progress_state === 'in_progress'
  ).length;

  const needsReviewBins = bins.filter(
    (bin) => bin.progress_state === 'needs_review'
  ).length;

  const notStartedBins = bins.filter(
    (bin) => bin.progress_state === 'not_started'
  ).length;

  const totalBins = bins.length;

  return {
    warehouse_id: warehouseId,
    total_bins: totalBins,
    complete_bins: completeBins,
    in_progress_bins: inProgressBins,
    needs_review_bins: needsReviewBins,
    not_started_bins: notStartedBins,
    remaining_bins: totalBins - completeBins,
    progress_pct:
      totalBins === 0
        ? 0
        : Math.floor((completeBins * 100) / totalBins),
    all_bins_settled: totalBins > 0 && completeBins === totalBins,
    bins,
  };
}


export type ShopOpeningInventoryState =
  | 'not_required'
  | 'not_started'
  | 'counting'
  | 'needs_bin_review'
  | 'ready_for_cutover'
  | 'review_required'
  | 'comparison_unavailable';

export interface ShopOpeningInventoryDifference {
  lasyncro_variant_id: string;
  expected_quantity: number;
  observed_quantity: number;
  delta: number;
}

export interface ShopOpeningInventoryBinProgress {
  recount_task_id: string;
  warehouse_id: string;
  location_code: string;
  status: string;
  progress_state: OpeningInventoryProgressState;
  assigned_to: number | null;
  claimed_by: number | null;
}

export interface ShopOpeningInventoryProgress {
  bootstrap_model:
    | 'legacy_opening_balance_v1'
    | 'reconcile_opening_expectation_v2';
  reconciliation_required: boolean;
  started_at: Date | null;
  state: ShopOpeningInventoryState;
  total_bins: number;
  complete_bins: number;
  in_progress_bins: number;
  needs_review_bins: number;
  not_started_bins: number;
  remaining_bins: number;
  progress_pct: number;
  all_bins_settled: boolean;
  difference_count: number;
  differences: ShopOpeningInventoryDifference[];
  bins: ShopOpeningInventoryBinProgress[];
  /** GH-1372 C3: active stock bins of the cohort warehouse with no opening task. */
  uncounted_locations: string[];
}

/**
 * Shop-wide opening reconciliation authority.
 *
 * Important distinction:
 *
 *   all_bins_settled
 *     = every frozen physical observation task is committed
 *
 *   ready_for_cutover
 *     = every task is committed AND mapped-location snapshot on_hand matches
 *       current physical truth; publication still requires a fresh comparison
 *
 * A mismatch never mutates physical truth here.
 */
export async function getShopOpeningInventoryProgress(
  dbOrTrx: Knex | Knex.Transaction,
  shopId: number
): Promise<ShopOpeningInventoryProgress> {
  const settings = await dbOrTrx('shop_wms_settings')
    .where({ shop_id: shopId })
    .select(
      'bootstrap_model',
      'opening_inventory_reconciliation_started_at'
    )
    .first();

  if (!settings) {
    throw new Error(
      `[OPENING_RECOUNT_SHOP_PROGRESS] shop_wms_settings missing for shop ${shopId}`
    );
  }

  const bootstrapModel = String(settings.bootstrap_model);

  if (
    bootstrapModel !== 'legacy_opening_balance_v1' &&
    bootstrapModel !== 'reconcile_opening_expectation_v2'
  ) {
    throw new Error(
      `[OPENING_RECOUNT_SHOP_PROGRESS] Unsupported bootstrap_model: ${JSON.stringify(
        settings.bootstrap_model
      )}`
    );
  }

  if (bootstrapModel === 'legacy_opening_balance_v1') {
    return {
      bootstrap_model: 'legacy_opening_balance_v1',
      reconciliation_required: false,
      started_at: null,
      state: 'not_required',
      total_bins: 0,
      complete_bins: 0,
      in_progress_bins: 0,
      needs_review_bins: 0,
      not_started_bins: 0,
      remaining_bins: 0,
      progress_pct: 100,
      all_bins_settled: true,
      difference_count: 0,
      differences: [],
      bins: [],
      uncounted_locations: [],
    };
  }

  const allRows = await dbOrTrx('inventory_recount_tasks')
    .where({
      shop_id: shopId,
      purpose: 'opening_inventory',
    })
    .select(
      'recount_task_id',
      'warehouse_id',
      'scope_location_code',
      'status',
      'assigned_to',
      'claimed_by',
      'supplements_task_id'
    )
    .orderBy([
      { column: 'warehouse_id', order: 'asc' },
      { column: 'scope_location_code', order: 'asc' },
    ]);

  // GH-1372 C1/D3: a bin's state is the tip of its supplement chain. A settled
  // task that has been supplemented no longer speaks for the bin.
  const supplemented = new Set(
    allRows
      .filter((row: any) => row.supplements_task_id)
      .map((row: any) => String(row.supplements_task_id))
  );
  const rows = allRows.filter(
    (row: any) => !supplemented.has(String(row.recount_task_id))
  );

  // GH-1372 C3: every active stock bin of the cohort warehouse must have an
  // opening task. An unmapped-at-start bin is never implicitly zero.
  const cohortWarehouseIds = [
    ...new Set(rows.map((row: any) => String(row.warehouse_id))),
  ];
  const tasked = new Set(
    rows.map((row: any) => `${row.warehouse_id}\u0000${row.scope_location_code}`)
  );
  const uncountedLocations: string[] =
    cohortWarehouseIds.length === 0
      ? []
      : (
          await dbOrTrx('warehouse_locations')
            .where({ shop_id: shopId, type: 'bin', active: true })
            .whereIn('warehouse_id', cohortWarehouseIds)
            .whereIn('zone_type', ['pick', 'storage'])
            .orderBy('location_code', 'asc')
            .select('warehouse_id', 'location_code')
        )
          .filter(
            (loc: any) =>
              !tasked.has(`${loc.warehouse_id}\u0000${loc.location_code}`)
          )
          .map((loc: any) => String(loc.location_code));

  const bins: ShopOpeningInventoryBinProgress[] = rows.map(
    (row: any) => ({
      recount_task_id: String(row.recount_task_id),
      warehouse_id: String(row.warehouse_id),
      location_code: String(row.scope_location_code),
      status: String(row.status),
      progress_state: openingInventoryProgressState(
        String(row.status)
      ),
      assigned_to:
        row.assigned_to === null ||
        row.assigned_to === undefined
          ? null
          : Number(row.assigned_to),
      claimed_by:
        row.claimed_by === null ||
        row.claimed_by === undefined
          ? null
          : Number(row.claimed_by),
    })
  );

  const totalBins = bins.length;

  const completeBins = bins.filter(
    (bin) => bin.progress_state === 'complete'
  ).length;

  const inProgressBins = bins.filter(
    (bin) => bin.progress_state === 'in_progress'
  ).length;

  const needsReviewBins = bins.filter(
    (bin) => bin.progress_state === 'needs_review'
  ).length;

  const notStartedBins = bins.filter(
    (bin) => bin.progress_state === 'not_started'
  ).length;

  const allBinsSettled =
    totalBins > 0 &&
    completeBins === totalBins &&
    uncountedLocations.length === 0;

  let differences: ShopOpeningInventoryDifference[] = [];
  let comparisonAvailable = true;

  if (allBinsSettled) {
    // Historical sellable expectations are immutable provenance, not this
    // mapped-location on_hand comparison. Physical truth remains independent.
    const snapshot = await dbOrTrx('opening_inventory_shopify_snapshots')
      .where({ shop_id: shopId, status: 'complete' }).first('snapshot_id');
    if (snapshot) {
      const scope = await resolveOpeningInventoryParticipatingWarehouse(dbOrTrx as Knex.Transaction, shopId);
      const target = await buildOpeningInventoryPhysicalTarget(dbOrTrx as Knex.Transaction, shopId, scope.warehouseId);
      const snapshotLines = await dbOrTrx('opening_inventory_shopify_snapshot_lines')
        .where({ shop_id: shopId, snapshot_id: scope.snapshotId });
      differences = target.flatMap(row => {
        const matches = snapshotLines.filter((line: any) => String(line.lasyncro_variant_id) === row.lasyncroVariantId);
        const line = matches[0];
        const usable = matches.length === 1 && line.inventory_level_present === true &&
          line.inventory_level_active === true && line.tracked === true && Number.isSafeInteger(line.on_hand_quantity);
        if (!usable) { comparisonAvailable = false; return []; }
        const expected = Number(line.on_hand_quantity);
        return [{ lasyncro_variant_id: row.lasyncroVariantId, expected_quantity: expected,
          observed_quantity: row.targetQuantity, delta: row.targetQuantity - expected }];
      }).filter(row => row.delta !== 0);
    } else {
      comparisonAvailable = false;
    }
  }

  let state: ShopOpeningInventoryState;

  if (totalBins === 0) {
    state = 'not_started';
  } else if (needsReviewBins > 0) {
    state = 'needs_bin_review';
  } else if (!allBinsSettled) {
    state = 'counting';
  } else if (!comparisonAvailable) {
    state = 'comparison_unavailable';
  } else if (differences.length > 0) {
    state = 'review_required';
  } else {
    state = 'ready_for_cutover';
  }

  return {
    bootstrap_model: 'reconcile_opening_expectation_v2',
    reconciliation_required: true,
    started_at:
      settings.opening_inventory_reconciliation_started_at ??
      null,
    state,
    total_bins: totalBins,
    complete_bins: completeBins,
    in_progress_bins: inProgressBins,
    needs_review_bins: needsReviewBins,
    not_started_bins: notStartedBins,
    remaining_bins: totalBins - completeBins,
    progress_pct:
      totalBins === 0
        ? 0
        : Math.floor((completeBins * 100) / totalBins),
    all_bins_settled: allBinsSettled,
    difference_count: differences.length,
    differences,
    bins,
    uncounted_locations: uncountedLocations,
  };
}

export type OpeningInventoryStartGate =
  | { kind: 'replay'; progress: ShopOpeningInventoryProgress }
  | { kind: 'fresh' };

/**
 * Opening Inventory start gate (GH-1179).
 *
 * Takes the shop_wms_settings row lock for the caller's transaction. That
 * lock serializes shop-wide start against itself and against the warehouse
 * Shopify Location mapping PATCH.
 *
 * An already-started shop replays its frozen cohort and is never re-started.
 */
export async function lockOpeningInventoryStart(
  trx: Knex.Transaction,
  shopId: number
): Promise<OpeningInventoryStartGate> {
  await lockLocationHierarchy(trx, shopId);
  const settings = await trx('shop_wms_settings')
    .where({ shop_id: shopId })
    .select(
      'bootstrap_model',
      'opening_inventory_reconciliation_started_at'
    )
    .forUpdate()
    .first();

  if (!settings) {
    throw new Error(
      `[OPENING_RECOUNT_SHOP_START] shop_wms_settings missing for shop ${shopId}`
    );
  }

  if (
    settings.bootstrap_model !==
    'reconcile_opening_expectation_v2'
  ) {
    throw new Error(
      `[OPENING_RECOUNT_SHOP_START] bootstrap_model must be reconcile_opening_expectation_v2, got ${JSON.stringify(
        settings.bootstrap_model
      )}`
    );
  }

  const existingTask = await trx(
    'inventory_recount_tasks'
  )
    .where({
      shop_id: shopId,
      purpose: 'opening_inventory',
    })
    .first('recount_task_id');

  if (existingTask) {
    if (
      !settings.opening_inventory_reconciliation_started_at
    ) {
      throw new Error(
        '[OPENING_RECOUNT_SHOP_START] Existing opening tasks have no shop-wide snapshot anchor'
      );
    }

    return {
      kind: 'replay',
      progress: await getShopOpeningInventoryProgress(trx, shopId),
    };
  }

  if (
    settings.opening_inventory_reconciliation_started_at
  ) {
    throw new Error(
      '[OPENING_RECOUNT_SHOP_START] Snapshot anchor exists but opening tasks are missing'
    );
  }

  return { kind: 'fresh' };
}

export interface OpeningInventoryStartScope {
  warehouseId: string;
  externalLocationId: string;
  bins: Array<{ warehouse_id: string; location_code: string }>;
}

/**
 * Resolve the scope a shop-wide Opening Inventory start would freeze: the
 * validated assignee, and every ACTIVE STOCK location backed by bin +
 * pick/storage semantics.
 *
 * GH-1179: the cohort must belong to exactly one participating warehouse,
 * explicitly mapped to a Shopify Location. There is no default/first Shopify
 * Location fallback. Read-only; the caller owns the transaction.
 */
export async function resolveOpeningInventoryStartScope(
  trx: Knex.Transaction,
  params: {
    shopId: number;
    assignedTo?: number | null;
  }
): Promise<OpeningInventoryStartScope> {
  const { shopId } = params;

  // #1164: the initial shop-wide reconciliation may be explicitly dispatched
  // to an operator. Validate the target using the same active-membership +
  // configurable recount-count permission contract used by recount ownership.
  //
  // Callers resolve scope only after the existing-cohort replay: a repeated
  // start request may read the frozen cohort, but must never reassign it.
  if (params.assignedTo !== undefined && params.assignedTo !== null) {
    const membership = await trx('shop_memberships')
      .where({
        shop_id: shopId,
        user_id: params.assignedTo,
      })
      .whereNull('revoked_at')
      .select('role')
      .first();

    if (!membership) {
      throw new Error(
        '[OPENING_RECOUNT_SHOP_ASSIGNEE] Target is not an active member of this shop'
      );
    }

    await assertAssigneeHasSeat(trx, shopId, params.assignedTo);
    const targetCanCount = await isActionAllowed(
      shopId,
      'wms:recount:count',
      membership.role
    );

    if (!targetCanCount) {
      throw new Error(
        '[OPENING_RECOUNT_SHOP_ASSIGNEE] Target does not have recount counting permission'
      );
    }
  }

  const bins = await trx(
    'warehouse_locations as wl'
  )
    .join('warehouses as w', function () {
      this.on(
        'w.warehouse_id',
        '=',
        'wl.warehouse_id'
      ).andOn(
        'w.shop_id',
        '=',
        'wl.shop_id'
      );
    })
    .where({
      'wl.shop_id': shopId,
      'wl.type': 'bin',
      'wl.active': true,
      'w.active': true,
    })
    .whereIn('wl.zone_type', ['pick', 'storage'])
    .select(
      'wl.warehouse_id',
      'wl.location_code',
      'w.external_location_id'
    )
    .orderBy([
      { column: 'wl.warehouse_id', order: 'asc' },
      { column: 'wl.location_code', order: 'asc' },
    ]);

  if (bins.length === 0) {
    throw new Error(
      '[OPENING_RECOUNT_SHOP_START] Initial inventory reconciliation requires at least one active stock location'
    );
  }

  const participatingWarehouseIds = new Set(
    bins.map((bin: any) => String(bin.warehouse_id))
  );

  if (participatingWarehouseIds.size > 1) {
    throw new Error(
      '[OPENING_RECOUNT_SHOP_START] Opening inventory supports exactly one participating warehouse'
    );
  }

  const externalLocationId = String(bins[0].external_location_id ?? '').trim();

  if (!externalLocationId) {
    throw new Error(
      '[OPENING_RECOUNT_SHOP_START] Shopify Location mapping is required for the participating warehouse before opening inventory can start'
    );
  }

  return {
    warehouseId: String(bins[0].warehouse_id),
    externalLocationId,
    bins: bins.map((bin: any) => ({
      warehouse_id: String(bin.warehouse_id),
      location_code: String(bin.location_code),
    })),
  };
}

/**
 * Freeze the initial physical reconciliation cohort: one dispatched
 * opening_inventory task per scope bin, plus the shop-wide started_at anchor.
 * Later warehouses/stock locations never change this denominator.
 *
 * Only the Shopify-snapshot start orchestrator calls this, inside the same
 * transaction that completes the location-scoped Shopify snapshot.
 */
export async function createOpeningInventoryCohort(
  trx: Knex.Transaction,
  params: {
    shopId: number;
    createdBy: number;
    assignedTo?: number | null;
    bins: Array<{ warehouse_id: string; location_code: string }>;
  }
): Promise<ShopOpeningInventoryProgress> {
  const { shopId, createdBy, bins } = params;
  await lockLocationHierarchy(trx, shopId);
  for (const bin of bins) await assertRecountLocationsEligible(trx, shopId, [bin.location_code], bin.warehouse_id);
  const startedAt = new Date();

  for (const bin of bins) {
    const label = await nextRecountLabel(trx, shopId);

    await trx('inventory_recount_tasks').insert({
      shop_id: shopId,
      warehouse_id: bin.warehouse_id,
      label,
      scope: 'location',
      purpose: 'opening_inventory',
      scope_location_code: bin.location_code,
      status: 'dispatched',
      blind: true,
      assigned_to: params.assignedTo ?? null,
      created_by: createdBy,
      notes:
        `Initial inventory reconciliation: ${bin.location_code}`,
    });
  }

  await trx('shop_wms_settings')
    .where({ shop_id: shopId })
    .update({
      opening_inventory_reconciliation_started_at:
        startedAt,
      updated_at: trx.fn.now(),
    });

  console.info('[OPENING_RECOUNT_SHOP_STARTED]', {
    shopId,
    binCount: bins.length,
    createdBy,
  });

  return getShopOpeningInventoryProgress(trx, shopId);
}

export const OPENING_SUPPLEMENT_FORBIDDEN = 'OPENING_SUPPLEMENT_FORBIDDEN';
export const OPENING_SUPPLEMENT_LOCATION = 'OPENING_SUPPLEMENT_LOCATION';
export const OPENING_SUPPLEMENT_NOT_STARTED = 'OPENING_SUPPLEMENT_NOT_STARTED';
export const OPENING_SUPPLEMENT_SYNC_IN_PROGRESS = 'OPENING_SUPPLEMENT_SYNC_IN_PROGRESS';
export const OPENING_SUPPLEMENT_AFTER_SYNC = 'OPENING_SUPPLEMENT_AFTER_SYNC';

export class OpeningSupplementRefusal extends Error {
  constructor(public readonly code: string, message: string, public readonly statusCode = 409) {
    super(`[${code}] ${message}`);
    this.name = 'OpeningSupplementRefusal';
  }
}

export interface OpeningInventorySupplement {
  recount_task_id: string;
  supplements_task_id: string | null;
  location_code: string;
  replayed: boolean;
  /**
   * Authoritative ownership of the (new or replayed) open task, so a caller can
   * surface a conflict instead of guessing. Replay never changes ownership.
   */
  status: string;
  assigned_to: number | null;
  claimed_by: number | null;
}

/**
 * GH-1372 C1/C2/C4/D1 — correct the opening count before the initial Shopify
 * sync without resetting onboarding or touching settled records.
 *
 *   settled bin          → a new opening task linked to the chain tip (C1);
 *                          settlement records physical TOTALS against it.
 *   mapped, no task yet  → a new opening task with no predecessor (C2).
 *   open task for bin    → that task (replay; the open-bin index makes this
 *                          exact under concurrency).
 *
 * Owner/admin only (D1). Refused while a cutover execution exists for the latest
 * frozen generation (C4: executing/verifying/blocked → in progress; converged
 * or the sync marker → after sync; recovery after sync uses Reconcile
 * Inventory). Lock order matches commitRecount: hierarchy → opening cutover →
 * settings. Records opening_inventory_scope_revised_at so an unexecuted frozen
 * generation is regenerated from a fresh comparison.
 */
export async function createOpeningInventorySupplement(
  trx: Knex.Transaction,
  params: {
    shopId: number;
    locationCode: string;
    requestedBy: number;
    assignedTo?: number | null;
  }
): Promise<OpeningInventorySupplement> {
  const { shopId, requestedBy } = params;
  const locationCode = String(params.locationCode ?? '').trim();

  await lockLocationHierarchy(trx, shopId);
  await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?), ?)', ['opening_inventory_cutover', shopId]);

  const membership = await trx('shop_memberships')
    .where({ shop_id: shopId, user_id: requestedBy })
    .whereNull('revoked_at')
    .first('role');
  if (!membership || !['owner', 'admin'].includes(String(membership.role))) {
    throw new OpeningSupplementRefusal(
      OPENING_SUPPLEMENT_FORBIDDEN,
      'Only an owner or admin can correct the opening count',
      403
    );
  }

  const settings = await trx('shop_wms_settings')
    .where({ shop_id: shopId })
    .forUpdate()
    .first('bootstrap_model', 'opening_inventory_reconciliation_started_at', 'opening_inventory_shopify_synced_at');
  if (
    !settings ||
    settings.bootstrap_model !== 'reconcile_opening_expectation_v2' ||
    !settings.opening_inventory_reconciliation_started_at
  ) {
    throw new OpeningSupplementRefusal(OPENING_SUPPLEMENT_NOT_STARTED, 'The opening count has not started');
  }
  if (settings.opening_inventory_shopify_synced_at) {
    throw new OpeningSupplementRefusal(
      OPENING_SUPPLEMENT_AFTER_SYNC,
      'Opening inventory is already synced with Shopify. Use Reconcile Inventory to correct stock.'
    );
  }

  const latestGeneration = await trx('opening_inventory_cutover_generations')
    .where({ shop_id: shopId, status: 'frozen' })
    .orderBy('generation_sequence', 'desc')
    .first('generation_id');
  if (latestGeneration) {
    const execution = await trx('opening_inventory_cutover_executions')
      .where({ shop_id: shopId, generation_id: latestGeneration.generation_id })
      .first('status');
    const status = execution ? String(execution.status) : null;
    if (status === 'converged') {
      throw new OpeningSupplementRefusal(
        OPENING_SUPPLEMENT_AFTER_SYNC,
        'Opening inventory is already synced with Shopify. Use Reconcile Inventory to correct stock.'
      );
    }
    if (status !== null && status !== 'requires_regeneration') {
      throw new OpeningSupplementRefusal(
        OPENING_SUPPLEMENT_SYNC_IN_PROGRESS,
        'The opening inventory sync is in progress. Wait for it to finish or be resolved before correcting counts.'
      );
    }
  }

  const cohortWarehouseIds: string[] = (
    await trx('inventory_recount_tasks')
      .where({ shop_id: shopId, purpose: 'opening_inventory' })
      .distinct('warehouse_id')
      .pluck('warehouse_id')
  ).map(String);
  if (cohortWarehouseIds.length !== 1) {
    throw new OpeningSupplementRefusal(OPENING_SUPPLEMENT_NOT_STARTED, 'The opening count has no single participating warehouse');
  }
  const warehouseId = cohortWarehouseIds[0];

  const location = locationCode
    ? await trx('warehouse_locations')
        .where({
          shop_id: shopId,
          warehouse_id: warehouseId,
          location_code: locationCode,
          type: 'bin',
          active: true,
        })
        .whereIn('zone_type', ['pick', 'storage'])
        .first('location_code')
    : undefined;
  if (!location) {
    throw new OpeningSupplementRefusal(
      OPENING_SUPPLEMENT_LOCATION,
      'Choose an active stock location in the opening count warehouse',
      404
    );
  }
  await assertRecountLocationsEligible(trx, shopId, [locationCode], warehouseId);

  const binTasks = await trx('inventory_recount_tasks')
    .where({
      shop_id: shopId,
      warehouse_id: warehouseId,
      purpose: 'opening_inventory',
      scope_location_code: locationCode,
    })
    .forUpdate()
    .select('recount_task_id', 'status', 'supplements_task_id', 'assigned_to', 'claimed_by');

  const open = binTasks.find((task: any) => task.status !== 'committed');
  if (open) {
    return {
      recount_task_id: String(open.recount_task_id),
      supplements_task_id: open.supplements_task_id ? String(open.supplements_task_id) : null,
      location_code: locationCode,
      replayed: true,
      status: String(open.status),
      assigned_to: open.assigned_to === null || open.assigned_to === undefined ? null : Number(open.assigned_to),
      claimed_by: open.claimed_by === null || open.claimed_by === undefined ? null : Number(open.claimed_by),
    };
  }

  const supplementedIds = new Set(
    binTasks.filter((task: any) => task.supplements_task_id).map((task: any) => String(task.supplements_task_id))
  );
  const tip = binTasks.find((task: any) => !supplementedIds.has(String(task.recount_task_id)));
  const supplementsTaskId = tip ? String(tip.recount_task_id) : null;

  if (params.assignedTo !== undefined && params.assignedTo !== null) {
    const assignee = await trx('shop_memberships')
      .where({ shop_id: shopId, user_id: params.assignedTo })
      .whereNull('revoked_at')
      .first('role');
    if (!assignee || !(await isActionAllowed(shopId, 'wms:recount:count', assignee.role))) {
      throw new OpeningSupplementRefusal(
        'OPENING_SUPPLEMENT_ASSIGNEE_INVALID',
        'The assignee cannot count inventory',
        422
      );
    }
  }

  await assertMayStartWork(trx, shopId, requestedBy);
  if (params.assignedTo != null) await assertAssigneeHasSeat(trx, shopId, params.assignedTo);
  const label = await nextRecountLabel(trx, shopId);
  const [created] = await trx('inventory_recount_tasks')
    .insert({
      shop_id: shopId,
      warehouse_id: warehouseId,
      label,
      scope: 'location',
      purpose: 'opening_inventory',
      scope_location_code: locationCode,
      supplements_task_id: supplementsTaskId,
      status: 'dispatched',
      blind: true,
      assigned_to: params.assignedTo ?? null,
      created_by: requestedBy,
      notes: supplementsTaskId
        ? `Opening count correction: ${locationCode}`
        : `Initial inventory reconciliation (added location): ${locationCode}`,
    })
    .returning('recount_task_id');
  const recountTaskId = String((created as any).recount_task_id ?? created);

  await trx('shop_wms_settings')
    .where({ shop_id: shopId })
    .update({ opening_inventory_scope_revised_at: trx.fn.now(), updated_at: trx.fn.now() });

  await writeAuditLog(trx, {
    shopId,
    operatorId: requestedBy,
    actionType: 'opening_inventory_supplement',
    entityType: 'recount_task',
    entityId: recountTaskId,
    metadata: { locationCode, supplementsTaskId },
  });

  console.info('[OPENING_RECOUNT_SUPPLEMENT_CREATED]', {
    shopId,
    recountTaskId,
    locationCode,
    supplementsTaskId,
  });

  return {
    recount_task_id: recountTaskId,
    supplements_task_id: supplementsTaskId,
    location_code: locationCode,
    replayed: false,
    status: 'dispatched',
    assigned_to: params.assignedTo ?? null,
    claimed_by: null,
  };
}

export async function startOpeningInventoryReconciliation(
  trx: Knex.Transaction,
  params: {
    shopId: number;
    warehouseId?: string;
    createdBy: number;
    assignedTo?: number | null;
  }
): Promise<OpeningInventoryProgress> {
  const { shopId, createdBy } = params;

  await lockLocationHierarchy(trx, shopId);
  const settings = await trx('shop_wms_settings')
    .where({ shop_id: shopId })
    .select(
      'bootstrap_model',
      'opening_inventory_reconciliation_started_at'
    )
    .forUpdate()
    .first();

  if (!settings) {
    throw new Error(
      `[OPENING_RECOUNT_START] shop_wms_settings missing for shop ${shopId}`
    );
  }

  if (settings.bootstrap_model !== 'reconcile_opening_expectation_v2') {
    throw new Error(
      `[OPENING_RECOUNT_START] bootstrap_model must be reconcile_opening_expectation_v2, got ${JSON.stringify(
        settings.bootstrap_model
      )}`
    );
  }

  const warehouseId =
    params.warehouseId ?? (await resolveDefaultWarehouseId(trx, shopId));

  const warehouse = await trx('warehouses')
    .where({
      shop_id: shopId,
      warehouse_id: warehouseId,
      active: true,
    })
    .select('warehouse_id')
    .first();

  if (!warehouse) {
    throw new Error(
      `[OPENING_RECOUNT_START] Warehouse not found or inactive: ${warehouseId}`
    );
  }

  const existingTask = await trx('inventory_recount_tasks')
    .where({
      shop_id: shopId,
      warehouse_id: warehouseId,
      purpose: 'opening_inventory',
    })
    .first('recount_task_id');

  if (existingTask) {
    return getOpeningInventoryProgress(trx, shopId, warehouseId);
  }

  /**
   * Once the shop-wide initial cohort is frozen, this legacy
   * warehouse-level entry point may read an existing warehouse task set
   * but must never add a newly-created warehouse/bin to that cohort.
   */
  if (
    settings.opening_inventory_reconciliation_started_at
  ) {
    throw new Error(
      '[OPENING_RECOUNT_START] Shop-wide opening reconciliation cohort already frozen'
    );
  }

  const bins = await trx('warehouse_locations')
    .where({
      shop_id: shopId,
      warehouse_id: warehouseId,
      type: 'bin',
      active: true,
    })
    .whereIn('zone_type', ['pick', 'storage'])
    .select('location_code')
    .orderBy('location_code', 'asc');

  if (bins.length === 0) {
    throw new Error(
      '[OPENING_RECOUNT_START] Initial inventory reconciliation requires at least one active stock location'
    );
  }

  for (const bin of bins) {
    const locationCode = String(bin.location_code);
    const label = await nextRecountLabel(trx, shopId);

    await trx('inventory_recount_tasks').insert({
      shop_id: shopId,
      warehouse_id: warehouseId,
      label,
      scope: 'location',
      purpose: 'opening_inventory',
      scope_location_code: locationCode,
      status: 'dispatched',
      blind: true,
      assigned_to: params.assignedTo ?? null,
      created_by: createdBy,
      notes: `Initial inventory reconciliation: ${locationCode}`,
    });
  }

  console.info('[OPENING_RECOUNT_STARTED]', {
    shopId,
    warehouseId,
    binCount: bins.length,
    createdBy,
  });

  return getOpeningInventoryProgress(trx, shopId, warehouseId);
}

// ─── L2.8 opening count catalogue ───────────────────────────────────────────

/** Only physical products are countable opening lines (U1.1). */
const OPENING_COUNTABLE_PRODUCT_TYPE = 'physical';
export const OPENING_VARIANT_NOT_COUNTABLE = 'OPENING_VARIANT_NOT_COUNTABLE';

/**
 * U1.2: why Shopify cannot take this variant's count at the mapped Location.
 * Guidance only: counting is never blocked, and cutover generation remains
 * the enforcement point for positive counts (U1.3).
 */
export type OpeningCatalogueInventoryWarning =
  | 'not_stocked_at_location'
  | 'not_tracked'
  | 'inactive_at_location';

/** Blind-safe identity: never a quantity, expectation or cost (OC-09). */
export interface OpeningCatalogueItem {
  lasyncro_variant_id: string;
  product_title: string | null;
  variant_title: string | null;
  sku: string | null;
  barcode: string | null;
  image_url: string | null;
  product_status: string | null;
  inventory_warning: OpeningCatalogueInventoryWarning | null;
}

/** U1.1: an existing inconsistent record, surfaced and never countable. */
export interface OpeningCatalogueException {
  lasyncro_variant_id: string;
  product_title: string | null;
  variant_title: string | null;
  sku: string | null;
  image_url: string | null;
  reason: 'non_physical_has_stock' | 'non_physical_counted';
}

export interface OpeningCatalogue {
  items: OpeningCatalogueItem[];
  has_more: boolean;
  exceptions: OpeningCatalogueException[];
}

function openingCatalogueWarning(
  hasSnapshot: boolean,
  row: { inventory_level_present: boolean | null; tracked: boolean | null; inventory_level_active: boolean | null }
): OpeningCatalogueInventoryWarning | null {
  if (!hasSnapshot) return null;
  if (row.inventory_level_present !== true) return 'not_stocked_at_location';
  if (row.tracked === false) return 'not_tracked';
  if (row.inventory_level_active === false) return 'inactive_at_location';
  return null;
}

/**
 * L2.8 (OC-01/02/10, U1.1, U1.2, U2): the countable catalogue for the claimant
 * of an opening task. Same task gates as addOpeningInventoryRecountLine, so a
 * listed item is always accepted by it. An empty query lists every physical
 * variant; any non-empty query matches title, variant, SKU or barcode.
 * Archived and draft products stay listed with their status. Read only.
 */
export async function listOpeningInventoryCountCatalogue(
  trx: Knex.Transaction,
  params: {
    shopId: number;
    recountTaskId: string;
    actorId: number;
    query: string;
    limit: number;
    offset: number;
  }
): Promise<OpeningCatalogue> {
  const { shopId, recountTaskId, actorId, limit, offset } = params;

  const task = await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .first('purpose', 'status', 'claimed_by', 'warehouse_id');

  if (!task) {
    throw new Error(`[OPENING_RECOUNT_CATALOGUE] Task not found: ${recountTaskId}`);
  }
  if (task.purpose !== 'opening_inventory') {
    throw new Error('[OPENING_RECOUNT_CATALOGUE] Task is not an opening_inventory task');
  }
  if (!['claimed', 'counting'].includes(task.status)) {
    throw new Error(`[OPENING_RECOUNT_CATALOGUE] Task not countable in status: ${task.status}`);
  }
  if (task.claimed_by !== actorId) {
    throw new Error('[OPENING_RECOUNT_CATALOGUE] Task owned by a different operator');
  }

  const snapshot = await trx('opening_inventory_shopify_snapshots')
    .where({ shop_id: shopId, status: 'complete' })
    .first('snapshot_id');

  const query = params.query.trim();
  const like = `%${query.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;

  const rows = await trx('variants as v')
    .join('products as p', function joinProduct() {
      this.on('p.lasyncro_product_id', '=', 'v.lasyncro_product_id')
        .andOn('p.shop_id', '=', 'v.shop_id');
    })
    .leftJoin('opening_inventory_shopify_snapshot_lines as sl', function joinSnapshot() {
      this.on('sl.shop_id', '=', 'v.shop_id')
        .andOn('sl.lasyncro_variant_id', '=', 'v.lasyncro_variant_id')
        .andOn('sl.snapshot_id', '=', trx.raw('?', [snapshot?.snapshot_id ?? null]));
    })
    .where('v.shop_id', shopId)
    .where('p.product_type', OPENING_COUNTABLE_PRODUCT_TYPE)
    .modify((builder) => {
      if (!query) return;
      builder.where(function matches() {
        this.whereILike('p.title', like)
          .orWhereILike('v.title', like)
          .orWhereILike('v.sku', like)
          .orWhereILike('v.barcode', like)
          .orWhereILike('v.lasyncro_barcode', like);
      });
    })
    .select(
      'v.lasyncro_variant_id',
      'p.title as product_title',
      'v.title as variant_title',
      'v.sku',
      'v.barcode',
      'v.lasyncro_barcode',
      'v.image_url',
      'p.status as product_status',
      'sl.inventory_level_present',
      'sl.tracked',
      'sl.inventory_level_active'
    )
    .orderBy([
      { column: 'p.title', order: 'asc' },
      { column: 'v.title', order: 'asc' },
      { column: 'v.lasyncro_variant_id', order: 'asc' },
    ])
    .limit(limit + 1)
    .offset(offset);

  const items: OpeningCatalogueItem[] = rows.slice(0, limit).map((row: any) => ({
    lasyncro_variant_id: String(row.lasyncro_variant_id),
    product_title: row.product_title ?? null,
    variant_title: row.variant_title ?? null,
    sku: row.sku ?? null,
    barcode: row.barcode ?? row.lasyncro_barcode ?? null,
    image_url: row.image_url ?? null,
    product_status: row.product_status ?? null,
    inventory_warning: openingCatalogueWarning(Boolean(snapshot), row),
  }));

  // U1.1: non-physical variants that already hold warehouse stock, or a
  // positive opening count, are inconsistent records. They are surfaced for
  // owner resolution and never offered as countable; cutover generation keeps
  // rejecting them until resolved.
  const exceptionRows = await trx.raw(
    `SELECT v.lasyncro_variant_id, p.title AS product_title, v.title AS variant_title,
            v.sku, v.image_url,
            CASE WHEN EXISTS (
              SELECT 1 FROM inventory_truth it
              JOIN warehouse_locations wl
                ON wl.shop_id = it.shop_id AND wl.location_code = it.location_code
              WHERE it.shop_id = v.shop_id
                AND it.lasyncro_variant_id = v.lasyncro_variant_id
                AND wl.warehouse_id = ?
                AND it.on_hand_quantity <> 0
            ) THEN 'non_physical_has_stock' ELSE 'non_physical_counted' END AS reason
     FROM variants v
     JOIN products p
       ON p.lasyncro_product_id = v.lasyncro_product_id AND p.shop_id = v.shop_id
     WHERE v.shop_id = ?
       AND p.product_type IS DISTINCT FROM ?
       AND (
         EXISTS (
           SELECT 1 FROM inventory_truth it
           JOIN warehouse_locations wl
             ON wl.shop_id = it.shop_id AND wl.location_code = it.location_code
           WHERE it.shop_id = v.shop_id
             AND it.lasyncro_variant_id = v.lasyncro_variant_id
             AND wl.warehouse_id = ?
             AND it.on_hand_quantity <> 0
         )
         OR EXISTS (
           SELECT 1 FROM inventory_recount_lines l
           JOIN inventory_recount_tasks t
             ON t.shop_id = l.shop_id AND t.recount_task_id = l.recount_task_id
           WHERE l.shop_id = v.shop_id
             AND l.lasyncro_variant_id = v.lasyncro_variant_id
             AND t.purpose = 'opening_inventory'
             AND l.counted_quantity > 0
         )
       )
     ORDER BY p.title ASC, v.title ASC, v.lasyncro_variant_id ASC`,
    [task.warehouse_id, shopId, OPENING_COUNTABLE_PRODUCT_TYPE, task.warehouse_id]
  );

  return {
    items,
    has_more: rows.length > limit,
    exceptions: exceptionRows.rows.map((row: any) => ({
      lasyncro_variant_id: String(row.lasyncro_variant_id),
      product_title: row.product_title ?? null,
      variant_title: row.variant_title ?? null,
      sku: row.sku ?? null,
      image_url: row.image_url ?? null,
      reason: row.reason,
    })),
  };
}

export async function addOpeningInventoryRecountLine(
  trx: Knex.Transaction,
  params: {
    shopId: number;
    recountTaskId: string;
    lasyncroVariantId: string;
    addedBy: number;
  }
): Promise<{
  recount_line_id: string;
  lasyncro_variant_id: string;
  location_code: string;
  expected_quantity: number;
}> {
  const {
    shopId,
    recountTaskId,
    lasyncroVariantId,
    addedBy,
  } = params;

  await lockLocationHierarchy(trx, shopId);
  const task = await trx('inventory_recount_tasks')
    .where({
      shop_id: shopId,
      recount_task_id: recountTaskId,
    })
    .select(
      'purpose',
      'status',
      'claimed_by',
      'scope_location_code'
    )
    .forUpdate()
    .first();

  if (!task) {
    throw new Error(
      `[OPENING_RECOUNT_LINE] Task not found: ${recountTaskId}`
    );
  }

  if (task.purpose !== 'opening_inventory') {
    throw new Error(
      '[OPENING_RECOUNT_LINE] Task is not an opening_inventory task'
    );
  }

  if (!['claimed', 'counting'].includes(task.status)) {
    throw new Error(
      `[OPENING_RECOUNT_LINE] Task not countable in status: ${task.status}`
    );
  }

  if (task.claimed_by !== addedBy) {
    throw new Error(
      '[OPENING_RECOUNT_LINE] Task owned by a different operator'
    );
  }

  const locationCode = String(task.scope_location_code ?? '').trim();

  if (!locationCode) {
    throw new Error(
      '[OPENING_RECOUNT_LINE] Opening inventory task has no physical location anchor'
    );
  }

  const variant = await trx('variants as v')
    .join('products as p', function joinProduct() {
      this.on('p.lasyncro_product_id', '=', 'v.lasyncro_product_id')
        .andOn('p.shop_id', '=', 'v.shop_id');
    })
    .where({
      'v.shop_id': shopId,
      'v.lasyncro_variant_id': lasyncroVariantId,
    })
    .select('v.lasyncro_variant_id', 'p.product_type')
    .first();

  if (!variant) {
    throw new Error(
      `[OPENING_RECOUNT_LINE] Variant not found: ${lasyncroVariantId}`
    );
  }

  const existing = await trx('inventory_recount_lines')
    .where({
      shop_id: shopId,
      recount_task_id: recountTaskId,
      lasyncro_variant_id: lasyncroVariantId,
      location_code: locationCode,
    })
    .whereNull('recount_of_line_id')
    .select(
      'recount_line_id',
      'lasyncro_variant_id',
      'location_code',
      'expected_quantity'
    )
    .first();

  if (existing) {
    // OC-02: rediscovery resolves to the effective (latest corrected) observation.
    let effective = existing;
    for (;;) {
      const successor = await trx('inventory_recount_lines')
        .where({ shop_id: shopId, recount_task_id: recountTaskId, recount_of_line_id: effective.recount_line_id })
        .select('recount_line_id', 'lasyncro_variant_id', 'location_code', 'expected_quantity')
        .first();
      if (!successor) break;
      effective = successor;
    }
    return {
      recount_line_id: String(effective.recount_line_id),
      lasyncro_variant_id: String(effective.lasyncro_variant_id),
      location_code: String(effective.location_code),
      expected_quantity: Number(effective.expected_quantity),
    };
  }

  // L2.8 U1.1: a non-physical product (e.g. a gift card) is never a new
  // countable line. Checked after rediscovery so an existing observation is
  // preserved and replay stays idempotent (U1.3, OC-08).
  if (variant.product_type !== OPENING_COUNTABLE_PRODUCT_TYPE) {
    throw new Error(
      `[OPENING_RECOUNT_LINE] ${OPENING_VARIANT_NOT_COUNTABLE}: variant ${lasyncroVariantId} is not a physical product`
    );
  }

  const [created] = await trx('inventory_recount_lines')
    .insert({
      recount_task_id: recountTaskId,
      shop_id: shopId,
      lasyncro_variant_id: lasyncroVariantId,
      location_code: locationCode,
      expected_quantity: 0,
    })
    .returning([
      'recount_line_id',
      'lasyncro_variant_id',
      'location_code',
      'expected_quantity',
    ]);

  console.info('[OPENING_RECOUNT_LINE_ADDED]', {
    shopId,
    recountTaskId,
    recountLineId: created.recount_line_id,
    lasyncroVariantId,
    locationCode,
    addedBy,
  });

  return {
    recount_line_id: String(created.recount_line_id),
    lasyncro_variant_id: String(created.lasyncro_variant_id),
    location_code: String(created.location_code),
    expected_quantity: Number(created.expected_quantity),
  };
}

/**
 * SF-L2.8 QTY-03: remove an accidentally selected opening product before any
 * observation exists. Only a never-counted, never-skipped, never-corrected,
 * finding-free, zero-expectation opening line on a countable task owned by the
 * caller is removable. A recorded count is never discarded here: corrections
 * stay on the immutable recordCount lineage. Replay of a completed removal is
 * idempotent (the line is already absent on the same task).
 */
export async function removeOpeningInventoryRecountLine(
  trx: Knex.Transaction,
  params: { shopId: number; recountTaskId: string; recountLineId: string; removedBy: number; claimGeneration: unknown }
): Promise<{ recount_line_id: string; removed: true }> {
  const { shopId, recountTaskId, recountLineId, removedBy } = params;
  const refuse = (reason: string): never => {
    throw new Error(`[OPENING_RECOUNT_LINE_REMOVE] ${reason}`);
  };

  await lockLocationHierarchy(trx, shopId);
  const task = await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .select('purpose', 'status', 'claimed_by', 'claim_generation')
    .forUpdate()
    .first();

  if (!task) refuse(`Task not found: ${recountTaskId}`);
  if (task.purpose !== 'opening_inventory') refuse('Task is not an opening_inventory task');
  if (!['claimed', 'counting'].includes(task.status)) refuse(`Task not countable in status: ${task.status}`);
  if (task.claimed_by !== removedBy) refuse('Task owned by a different operator');
  assertRecountClaimGeneration(task, params.claimGeneration);

  const scope = { shop_id: shopId, recount_task_id: recountTaskId };
  const line = await trx('inventory_recount_lines')
    .where({ ...scope, recount_line_id: recountLineId })
    .forUpdate()
    .first();

  if (!line) return { recount_line_id: recountLineId, removed: true };

  if (line.counted_at || line.counted_quantity !== null || line.skipped_at || line.skip_reason) {
    refuse('OPENING_LINE_NOT_REMOVABLE: Line already has a recorded observation');
  }
  if (line.recount_of_line_id || Number(line.expected_quantity) !== 0) {
    refuse('OPENING_LINE_NOT_REMOVABLE: Line is not a removable selection');
  }
  if (await trx('inventory_recount_lines').where({ ...scope, recount_of_line_id: recountLineId }).first('recount_line_id')) {
    refuse('OPENING_LINE_NOT_REMOVABLE: Line has a correction');
  }
  if (await trx('inventory_recount_findings').where({ ...scope, recount_line_id: recountLineId }).first('recount_line_id')) {
    refuse('OPENING_LINE_NOT_REMOVABLE: Line has findings');
  }

  await trx('inventory_recount_lines').where({ ...scope, recount_line_id: recountLineId }).del();

  console.info('[OPENING_RECOUNT_LINE_REMOVED]', { shopId, recountTaskId, recountLineId, removedBy });
  return { recount_line_id: recountLineId, removed: true };
}

export interface CompleteOpeningInventoryBinResult {
  status: 'committed' | 'manual_review';
  movements: number;
  units: number;
  unresolved: number;
  skipped: number;
  contested: number;
  findings: number;
  preexisting_canonical_signals: number;
  /**
   * Previously settled variants with no explicit observation (zero included).
   * Present only when a supplemental correction was refused for omission;
   * nothing is written and the task stays open so the merchant can resolve it.
   */
  omitted_variant_ids?: string[];
}

/**
 * Canonical settlement boundary for one initial-inventory bin.
 *
 * The operator's count remains immutable observation evidence. A clean bin
 * establishes BOTH sides of physical truth atomically:
 *
 *   inventory_movements -> economic/location quantity
 *   inventory_units     -> exact LSU identities
 *
 * Shopify opening expectation is deliberately absent from this function.
 * Warehouse-wide expectation comparison happens only after the initial bin
 * snapshot has been fully worked.
 */
type SupplementSettlementInput = {
  shopId: number;
  recountTaskId: string;
  locationCode: string;
  userId: number;
  supplementsTaskId: string;
  activeLines: any[];
  allLineIds: readonly string[];
};

type OpeningCohortMember = {
  id: string;
  lasyncro_unit_id: string;
  recount_line_id: string;
};

/**
 * GH-1372 D2 — owner-ratified whole-cohort supersession proof.
 *
 * A downward supplemental total cannot name which physical LSU is absent: the
 * opening count stores a numeric total and a scan tally, never the identities
 * scanned. Choosing `onHand - counted` unit IDs by age or table order is
 * prohibited. The only authorized downward path is whole-cohort supersession,
 * and only while the ENTIRE current unit set for this (variant, bin) is
 * provably system-unbound. Anything labelled, issued, mixed or uncertain is
 * refused here and routed to exact-unit identity capture / investigation.
 *
 * Returns the cohort when proven, or a refusal code naming the first failed
 * predicate. Rows are locked in `id` order so concurrent settlements serialize.
 */
async function proveSystemUnboundOpeningCohort(
  trx: Knex.Transaction,
  shopId: number,
  variantId: string,
  locationCode: string,
  onHand: number
): Promise<{ cohort: OpeningCohortMember[] } | { refusal: string; cohort?: OpeningCohortMember[] }> {
  const units = await trx('inventory_units')
    .where({
      shop_id: shopId,
      lasyncro_variant_id: variantId,
      current_location_code: locationCode,
    })
    .orderBy('id', 'asc')
    .forUpdate()
    .select(
      'id',
      'lasyncro_unit_id',
      'status',
      'source',
      'recount_line_id',
      'receive_job_line_id',
      'identity_unverified',
      'label_printed_at',
      'reprint_count',
      'held_placed_at',
      'quarantined_from_location',
      'quarantined_from_status'
    );

  if (units.length === 0 || units.length !== onHand) {
    return { refusal: 'OPENING_SUPPLEMENT_COHORT_INCOMPLETE' };
  }

  for (const unit of units) {
    if (
      unit.status !== 'stowed' ||
      String(unit.source) !== 'opening_inventory_reconcile' ||
      unit.recount_line_id === null ||
      unit.receive_job_line_id !== null ||
      unit.identity_unverified !== false ||
      unit.held_placed_at !== null ||
      unit.quarantined_from_location !== null ||
      unit.quarantined_from_status !== null
    ) {
      return { refusal: 'OPENING_SUPPLEMENT_COHORT_MIXED' };
    }
  }

  const unitIds = units.map((unit: any) => String(unit.id));

  const labelled = await trx('unit_label_issuances')
    .where({ shop_id: shopId })
    .whereIn('unit_id', unitIds)
    .first('unit_id');

  // Every member must trace to a settled opening line of THIS bin and variant,
  // and no member may carry individual movement, pick or Problem Bin lineage.
  const originLineIds = [
    ...new Set(units.map((unit: any) => String(unit.recount_line_id))),
  ];

  const originLines = await trx('inventory_recount_lines as l')
    .join('inventory_recount_tasks as t', function joinTask(this: any) {
      this.on('t.recount_task_id', 'l.recount_task_id').andOn('t.shop_id', 'l.shop_id');
    })
    .where({ 'l.shop_id': shopId })
    .whereIn('l.recount_line_id', originLineIds)
    .select('l.recount_line_id', 'l.lasyncro_variant_id', 'l.location_code',
      'l.counted_quantity', 't.purpose', 't.status');

  if (originLines.length !== originLineIds.length) {
    return { refusal: 'OPENING_SUPPLEMENT_COHORT_ORIGIN_UNKNOWN' };
  }

  for (const line of originLines) {
    if (
      line.purpose !== 'opening_inventory' ||
      line.status !== 'committed' ||
      String(line.lasyncro_variant_id) !== variantId ||
      String(line.location_code) !== locationCode
    ) {
      return { refusal: 'OPENING_SUPPLEMENT_COHORT_ORIGIN_FOREIGN' };
    }
  }

  const individualLineage = await trx('inventory_movements')
    .where({ shop_id: shopId, reference_type: 'inventory_unit' })
    .whereIn('reference_id', unitIds)
    .first('lasyncro_inventory_movement_id');

  if (individualLineage) {
    return { refusal: 'OPENING_SUPPLEMENT_COHORT_UNIT_HISTORY' };
  }

  const pickLineage = await trx('pick_scan_unit_lineage')
    .where({ shop_id: shopId })
    .whereIn('lasyncro_unit_id', units.map((unit: any) => String(unit.lasyncro_unit_id)))
    .first('lasyncro_unit_id');

  if (pickLineage) {
    return { refusal: 'OPENING_SUPPLEMENT_COHORT_UNIT_HISTORY' };
  }

  // The bin ledger must equal the cohort: an unexplained aggregate remainder
  // means the cohort is not the whole physical story.
  const ledgerTotal: any = await wherePhysicalMovement(
    trx('inventory_movements').where({
      shop_id: shopId,
      lasyncro_variant_id: variantId,
      location_code: locationCode,
    })
  )
    .sum({ quantity: 'quantity_delta' })
    .first();

  if (Number(ledgerTotal?.quantity ?? 0) !== onHand) {
    return { refusal: 'OPENING_SUPPLEMENT_COHORT_LEDGER_MISMATCH' };
  }

  const cohort = units.map((unit: any) => ({
    id: String(unit.id),
    lasyncro_unit_id: String(unit.lasyncro_unit_id),
    recount_line_id: String(unit.recount_line_id),
  }));

  // Label verdict LAST: it is the only refusal a sealed scan can resolve, so
  // every other proof must already have passed.
  if (labelled || units.some((unit: any) =>
    unit.label_printed_at !== null || Number(unit.reprint_count ?? 0) !== 0)) {
    return { refusal: 'OPENING_SUPPLEMENT_COHORT_LABEL_ISSUED', cohort };
  }

  return { cohort };
}

type OpeningCaptureActor = { shopId: number; recountLineId: string; claimGeneration: string };

/**
 * Identity capture is claimant work on an open correction line: same locks as
 * settlement, then line, then task. A replaced line is never captured.
 * D6: also on an ordinary count, while the product has an open stock review.
 * GH-1392: unit labels are scanned on the computer only (phones are refused these routes), so it may not while a
 * phone has the count.
 */
async function lockOpeningCaptureLine(
  trx: Knex.Transaction,
  { shopId, recountLineId, claimGeneration }: OpeningCaptureActor,
  actorId: number
) {
  const refuse = (code: string, message: string, status = 409): never => {
    throw new OpeningSupplementRefusal(code, message, status);
  };

  await lockLocationHierarchy(trx, shopId);
  await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?), ?)', ['opening_inventory_cutover', shopId]);

  const line = await trx('inventory_recount_lines')
    .where({ shop_id: shopId, recount_line_id: recountLineId })
    .select('recount_task_id', 'lasyncro_variant_id', 'location_code', 'counted_quantity')
    .forUpdate()
    .first();
  if (!line) refuse('OPENING_SCAN_CAPTURE_REQUIRED', 'recount line not found', 404);

  const task = await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: line.recount_task_id })
    .select('purpose', 'status', 'supplements_task_id', 'claimed_by', 'claim_generation')
    .forUpdate()
    .first();
  const underReview = task?.purpose === 'cycle_count' && await hasOpenStockReview(trx, shopId, line.lasyncro_variant_id);
  if (!underReview && !(task?.purpose === 'opening_inventory' && task.supplements_task_id)) {
    refuse('OPENING_SCAN_CAPTURE_REQUIRED', 'not an opening count correction or a count under review');
  }
  if (!['claimed', 'counting'].includes(task.status)) {
    refuse('OPENING_SCAN_TASK_CLOSED', 'this correction is not being counted');
  }
  if (task.claimed_by !== actorId) {
    refuse('OPENING_SCAN_NOT_CLAIMANT', 'this count is owned by a different operator', 403);
  }
  if (String(task.claim_generation) !== String(claimGeneration)) {
    refuse('OPENING_SCAN_STALE_CLAIM', 'count ownership changed');
  }
  const device = await taskDeviceRefusal(trx, { shopId, taskType: 'count', taskId: line.recount_task_id, userId: actorId });
  if (device) refuse(device, 'this count is being done on a phone');
  if (await trx('inventory_recount_lines')
    .where({ shop_id: shopId, recount_of_line_id: recountLineId }).first('recount_line_id')) {
    refuse('OPENING_SCAN_LINE_REPLACED', 'this count was corrected');
  }

  return { line, task };
}

async function openOpeningCapture(
  trx: Knex.Transaction, shopId: number, recountLineId: string, actorId: number,
  line: any, task: any
): Promise<void> {
  await trx('opening_supplement_identity_captures')
    .insert({
      shop_id: shopId,
      recount_line_id: recountLineId,
      capture_id: uuidv5(`${shopId}:${recountLineId}:capture`, RECOUNT_NAMESPACE),
      recount_task_id: line.recount_task_id,
      supplements_task_id: task.supplements_task_id,
      lasyncro_variant_id: line.lasyncro_variant_id,
      location_code: line.location_code,
      opened_by: actorId,
    })
    .onConflict(['shop_id', 'recount_line_id'])
    .ignore();
}

export async function recordOpeningSupplementUnitScan(
  trx: Knex.Transaction,
  params: OpeningCaptureActor & { scannedValue: string; scannedBy: number }
): Promise<{ scanned_units: number }> {
  const { shopId, recountLineId, scannedValue, scannedBy } = params;

  if (!String(scannedValue).startsWith('LSU-')) {
    throw new OpeningSupplementRefusal('OPENING_SCAN_NOT_A_UNIT', 'scanned value is not a unit barcode', 422);
  }

  const { line, task } = await lockOpeningCaptureLine(trx, params, scannedBy);

  if (await trx('opening_supplement_identity_captures')
    .where({ shop_id: shopId, recount_line_id: recountLineId }).whereNotNull('sealed_at').first('recount_line_id')) {
    throw new OpeningSupplementRefusal('OPENING_SCAN_CAPTURE_SEALED', 'scanning was already finished');
  }
  let unit = await resolveUnitBarcode(trx, shopId, String(scannedValue));
  if (!unit) {
    throw new OpeningSupplementRefusal('OPENING_SCAN_UNRESOLVED', 'no unit for scanned barcode', 404);
  }
  // D6: recorded as picked by an earlier quantity pick, but it is here, so an unverified one left instead.
  if (!task.supplements_task_id && unit.status === 'picked' && await exchangePickedUnitPresentAtBin(trx, {
    shopId, lasyncroVariantId: String(line.lasyncro_variant_id), locationCode: line.location_code,
    unitId: unit.lasyncro_unit_id, operatorId: scannedBy, recountLineId,
  })) unit = (await resolveUnitBarcode(trx, shopId, String(scannedValue)))!;
  if (String(unit.lasyncro_variant_id) !== String(line.lasyncro_variant_id)
    || unit.current_location_code !== line.location_code) {
    throw new OpeningSupplementRefusal('OPENING_SCAN_UNIT_NOT_AT_BIN', 'that unit is not this product at this bin');
  }

  await openOpeningCapture(trx, shopId, recountLineId, scannedBy, line, task);

  await trx('opening_supplement_identity_scans')
    .insert({
      shop_id: shopId,
      recount_line_id: recountLineId,
      unit_id: unit.id,
      lasyncro_unit_id: unit.lasyncro_unit_id,
      scanned_value: String(scannedValue),
      scanned_by: scannedBy,
    })
    .onConflict(['shop_id', 'recount_line_id', 'unit_id'])
    .ignore();

  const count = await trx('opening_supplement_identity_scans')
    .where({ shop_id: shopId, recount_line_id: recountLineId })
    .count<{ count: string }>('* as count')
    .first();

  return { scanned_units: Number(count?.count ?? 0) };
}

export async function sealOpeningSupplementIdentityCapture(
  trx: Knex.Transaction,
  params: OpeningCaptureActor & { declaredBy: number }
): Promise<{ scanned_units: number }> {
  const { shopId, recountLineId, declaredBy } = params;

  const { line, task } = await lockOpeningCaptureLine(trx, params, declaredBy);
  const counted = line.counted_quantity === null ? null : Number(line.counted_quantity);

  // A counted zero has nothing to scan: the declaration itself opens the capture. Under review, neither does stock
  // without labels.
  const underReview = !task.supplements_task_id;
  if (counted === 0 || (underReview && counted !== null)) {
    await openOpeningCapture(trx, shopId, recountLineId, declaredBy, line, task);
  }

  const capture = await trx('opening_supplement_identity_captures')
    .where({ shop_id: shopId, recount_line_id: recountLineId })
    .forUpdate()
    .first();

  if (!capture) {
    throw new OpeningSupplementRefusal('OPENING_SCAN_CAPTURE_REQUIRED', 'no identity capture for this line');
  }

  const scans = await trx('opening_supplement_identity_scans')
    .where({ shop_id: shopId, recount_line_id: recountLineId })
    .select('unit_id');
  const distinctScannedCount = new Set(scans.map((scan) => scan.unit_id)).size;

  if (capture.sealed_at) return { scanned_units: distinctScannedCount };

  // Refused before sealing, so a short or extra scan stays correctable.
  // Under review some counted items may carry no label; the settlement decides what the scan proves.
  if (underReview ? counted === null || distinctScannedCount > counted : distinctScannedCount !== counted) {
    throw new OpeningSupplementRefusal(
      'OPENING_SCAN_COUNT_MISMATCH', 'the units scanned do not match the counted quantity');
  }

  // Freeze every physically present, custody-clean unit at this bin for this
  // variant — not merely the scanned ones. Label issuance is EXPECTED here
  // (it is what makes exhaustive scan capture necessary), so label_printed_at
  // and reprint_count are NOT exclusion predicates. Custody predicates
  // (held, quarantined, unverified identity) stay mandatory: a unit in
  // someone's custody is not merely unscanned and must not sit in the frozen
  // set whose absence would otherwise authorize its retirement.
  const eligibleUnits = await trx('inventory_units')
    .where({
      shop_id: shopId,
      lasyncro_variant_id: capture.lasyncro_variant_id,
      current_location_code: capture.location_code,
      status: 'stowed',
      ...(underReview ? {} : { source: 'opening_inventory_reconcile', identity_unverified: false }),
    })
    .whereNull('held_placed_at')
    .whereNull('quarantined_from_location')
    .whereNull('quarantined_from_status')
    .select('id', 'recount_line_id', 'receive_job_line_id');

  const frozenUnitIds = eligibleUnits.map((unit) => String(unit.id));
  const frozenFingerprint = uuidv5([...frozenUnitIds].sort().join('|'), RECOUNT_NAMESPACE);

  // Origin line IDs are this line plus this variant/bin's lines on every task
  // the correction supplements. The DB retirement guard requires the retiring
  // unit's recount_line_id to appear here.
  // The whole correction chain: a unit keeps the line that created it, which
  // may be several corrections back.
  const earlier = await trx.raw(
    `WITH RECURSIVE chain AS (
       SELECT supplements_task_id AS task_id FROM inventory_recount_tasks
        WHERE shop_id = ? AND recount_task_id = ?
       UNION
       SELECT t.supplements_task_id FROM inventory_recount_tasks t
         JOIN chain c ON t.recount_task_id = c.task_id
        WHERE t.shop_id = ?
     )
     SELECT l.recount_line_id FROM inventory_recount_lines l
       JOIN chain c ON l.recount_task_id = c.task_id
      WHERE l.shop_id = ? AND l.lasyncro_variant_id = ? AND l.location_code = ?`,
    [shopId, capture.recount_task_id, shopId, shopId, capture.lasyncro_variant_id, capture.location_code]
  );
  const originLineIds = [...new Set([
    recountLineId, ...earlier.rows.map((row: any) => String(row.recount_line_id)),
    ...(underReview ? eligibleUnits.map((unit) => String(unit.recount_line_id ?? unit.receive_job_line_id)) : []),
  ])];

  await trx('opening_supplement_identity_captures')
    .where({ shop_id: shopId, recount_line_id: recountLineId })
    .update({
      sealed_at: new Date(),
      declared_by: declaredBy,
      frozen_unit_ids: frozenUnitIds,
      frozen_fingerprint: frozenFingerprint,
      origin_line_ids: originLineIds,
    });

  return { scanned_units: distinctScannedCount };
}

/**
 * GH-1372 C1 settlement. Every measured line is a physical total:
 *   delta = counted - current truth at this bin
 *   delta = 0  no inventory leg at all; the count still supersedes the approval
 *   delta > 0  one `+delta` movement and `delta` newly issued opening LSUs
 *   delta < 0  whole-cohort supersession against one immutable receipt, then
 *              re-issuance of the measured total (none when it is zero)
 * Uncounted variants are untouched. Originals stay immutable. Replay is exact:
 * every write is keyed by this supplemental line.
 */
/** Variants with non-zero settled truth, or stowed units, at one bin. */
async function readSettledBinVariantIds(
  trx: Knex.Transaction,
  shopId: number,
  locationCode: string
): Promise<string[]> {
  const truth = await trx('inventory_truth')
    .where({ shop_id: shopId, location_code: locationCode })
    .whereNot('on_hand_quantity', 0)
    .pluck('lasyncro_variant_id');
  const units = await trx('inventory_units')
    .where({ shop_id: shopId, current_location_code: locationCode, status: 'stowed' })
    .distinct('lasyncro_variant_id')
    .pluck('lasyncro_variant_id');
  return [...new Set([...truth, ...units].map(String))].sort();
}

async function hasNonOpeningFootprint(
  trx: Knex.Transaction, shopId: number, variantId: string
): Promise<boolean> {
  const scope = { shop_id: shopId, lasyncro_variant_id: variantId };
  // Stock no opening unit accounts for (staging or other aggregate quantity).
  const unaccounted = await trx('inventory_truth as t')
    .where({ 't.shop_id': shopId, 't.lasyncro_variant_id': variantId })
    .whereRaw(`t.on_hand_quantity > (
      SELECT COUNT(*) FROM inventory_units u
       WHERE u.shop_id = t.shop_id AND u.lasyncro_variant_id = t.lasyncro_variant_id
         AND u.current_location_code = t.location_code
         AND u.status = 'stowed' AND u.recount_line_id IS NOT NULL)`)
    .first('t.location_code');
  if (unaccounted) return true;
  return Boolean(
    await trx('receive_job_lines').where(scope).where('quantity_accepted', '>', 0).first('receive_job_line_id')
    || await trx('inventory_units').where(scope).whereNull('recount_line_id').first('id')
    || await trx('inventory_movements').where({ ...scope, reference_type: 'inventory_unit' })
      .first('lasyncro_inventory_movement_id')
  );
}

async function settleOpeningSupplement(
  trx: Knex.Transaction,
  input: SupplementSettlementInput
): Promise<CompleteOpeningInventoryBinResult> {
  const { shopId, recountTaskId, locationCode, userId, supplementsTaskId,
    activeLines, allLineIds } = input;

  const settings = await trx('shop_wms_settings')
    .where({ shop_id: shopId })
    .first('opening_inventory_shopify_synced_at');
  const latest = await trx('opening_inventory_cutover_generations')
    .where({ shop_id: shopId, status: 'frozen' })
    .orderBy('generation_sequence', 'desc')
    .first('generation_id');
  const execution = latest
    ? await trx('opening_inventory_cutover_executions')
        .where({ shop_id: shopId, generation_id: latest.generation_id })
        .first('status')
    : null;

  if (settings?.opening_inventory_shopify_synced_at || execution?.status === 'converged') {
    throw new OpeningSupplementRefusal(
      OPENING_SUPPLEMENT_AFTER_SYNC,
      'Opening inventory is already synced with Shopify. Use Reconcile Inventory to correct stock.'
    );
  }

  if (execution && execution.status !== 'requires_regeneration') {
    throw new OpeningSupplementRefusal(
      OPENING_SUPPLEMENT_SYNC_IN_PROGRESS,
      'The opening inventory sync is in progress.'
    );
  }

type Plan = {
  line: any;
  recountLineId: string;
  variantId: string;
  counted: number;
  onHand: number;
  delta: number;
  stockVersion: Date;
  cohort: OpeningCohortMember[];
  /** GH-1372 D2 exact-unit scan-capture: units absent from the sealed scan. */
  missingUnitIds?: string[] | null;
  isExactUnitCapture?: boolean;
};

  const plans: Plan[] = [];

  // Every previously settled variant at this bin must carry an explicit
  // observation (a quantity or an explicit zero). Settled quantities are
  // reference values, never implicit observations, and an omitted variant is
  // never silently kept or removed. Nothing is written; the task stays open.
  const settledVariantIds = await readSettledBinVariantIds(trx, shopId, locationCode);
  const observedVariantIds = new Set(
    activeLines
      .filter((line: any) => line.counted_quantity !== null)
      .map((line: any) => String(line.lasyncro_variant_id))
  );
  const omittedVariantIds = settledVariantIds.filter((id) => !observedVariantIds.has(id));
  if (omittedVariantIds.length > 0) {
    console.info('[OPENING_SUPPLEMENT_OMITTED_VARIANTS]', {
      shopId, recountTaskId, locationCode, omitted: omittedVariantIds.length,
    });
    return {
      status: 'manual_review',
      movements: 0,
      units: 0,
      unresolved: 0,
      skipped: 0,
      contested: 0,
      findings: 0,
      preexisting_canonical_signals: 0,
      omitted_variant_ids: omittedVariantIds,
    };
  }

  // PROOF PASS — nothing is written until every line is proven. A single
  // unprovable line leaves the whole bin unchanged and under manual review.
  for (const line of activeLines) {
    if (line.counted_quantity === null) {
      return openingSupplementManualReview(trx, {
        shopId, recountTaskId, locationCode, supplementsTaskId, userId,
        reason: 'OPENING_SUPPLEMENT_LINE_UNRESOLVED',
      });
    }

    const counted = Number(line.counted_quantity);
    if (!Number.isSafeInteger(counted) || counted < 0) {
      throw new Error(
        `[OPENING_SUPPLEMENT_COMPLETE] Invalid counted quantity on line ${line.recount_line_id}: ${line.counted_quantity}`
      );
    }

    const variantId = String(line.lasyncro_variant_id);
    const truth = await trx('inventory_truth')
      .where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: locationCode })
      .forUpdate()
      .first('on_hand_quantity', 'updated_at');
    const onHand = Number(truth?.on_hand_quantity ?? 0);
    const delta = counted - onHand;

    const evidence = await readRepresentationEvidence(trx, shopId, line, allLineIds);
    const representation = classifyRepresentation(evidence);
    // A destination bin with no on-hand and no unit located here is certain
    // regardless of where else this variant is labelled: a redistribution into
    // a previously empty bin is a plain increase here (the other bin's own
    // settlement carries its own cohort proof).
    // An increase is only that certain while the variant's other footprint is
    // opening-count lineage: received or staged stock could be these same items.
    const emptyAggregate =
      evidence.onHand === 0 &&
      evidence.unitsHere.length === 0 &&
      (delta === 0 || (delta > 0 && !(await hasNonOpeningFootprint(trx, shopId, variantId))));

    if (
      representation.code &&
      representation.class !== 'exact_labelled' &&
      !emptyAggregate
    ) {
      throw new OpeningSupplementRefusal(
        'OPENING_SUPPLEMENT_REPRESENTATION_UNCERTAIN',
        'Inventory representation needs investigation before completing this count.'
      );
    }

    const custody = custodyBlocker(
      // GH-1372 Step 1: an authorized Problem Bin placement of other stock does
      // not block this bin's opening settlement. Held stock stays unavailable
      // and uncredited regardless (pickableLocationCondition, 0226).
      await readCustodyEvidence(trx, shopId, line, allLineIds, {
        excludeProvenElsewhere: true,
      })
    );
    if (custody) {
      throw new OpeningSupplementRefusal(
        custody,
        'Active stock custody must be resolved before completing this count.'
      );
    }

    let cohort: OpeningCohortMember[] = [];
    let exactUnitMissing: string[] | null = null;
    let isExactUnitCapture = false;

    if (delta < 0) {
      // D2: downward settlement needs the ratified whole-cohort proof. A
      // labelled, issued, mixed or uncertain cohort is never retired here.
      const proof = await proveSystemUnboundOpeningCohort(
        trx, shopId, variantId, locationCode, onHand
      );
      if ('refusal' in proof) {
        // Only the label-issued refusal can be resolved by an exhaustive
        // sealed scan capture; every other refusal routes to investigation.
        if (proof.refusal !== 'OPENING_SUPPLEMENT_COHORT_LABEL_ISSUED') {
          console.info('[OPENING_SUPPLEMENT_EXACT_UNIT_INVESTIGATION_REQUIRED]', {
            shopId, recountTaskId, locationCode, variantId,
            onHand, counted, refusal: proof.refusal,
          });
          return openingSupplementManualReview(trx, {
            shopId, recountTaskId, locationCode, supplementsTaskId, userId,
            reason: proof.refusal,
            investigation: {
              recountLineId: String(line.recount_line_id),
              variantId,
              shortfall: onHand - counted,
            },
          });
        }

        // GH-1372 D2 exact-unit scan-capture path: a SEALED capture for this
        // line authorizes retiring exactly the units absent from the scan.
        const capture = await trx('opening_supplement_identity_captures')
          .where({ shop_id: shopId, recount_line_id: line.recount_line_id })
          .whereNotNull('sealed_at')
          .first();
        if (!capture) {
          return openingSupplementManualReview(trx, {
            shopId, recountTaskId, locationCode, supplementsTaskId, userId,
            reason: proof.refusal,
            investigation: {
              recountLineId: String(line.recount_line_id),
              variantId,
              shortfall: onHand - counted,
            },
          });
        }

        const frozen = new Set(((capture.frozen_unit_ids ?? []) as unknown[]).map(String));
        const scannedRows = await trx('opening_supplement_identity_scans')
          .where({ shop_id: shopId, recount_line_id: line.recount_line_id })
          .pluck('unit_id');
        const scanned = new Set(scannedRows.map(String));

        // The scanned set must match the counted total: one scan per counted
        // unit, no more, no less.
        if (scanned.size !== counted) {
          return openingSupplementManualReview(trx, {
            shopId, recountTaskId, locationCode, supplementsTaskId, userId,
            reason: 'OPENING_SUPPLEMENT_SCAN_COUNT_MISMATCH',
            investigation: {
              recountLineId: String(line.recount_line_id),
              variantId,
              shortfall: onHand - counted,
            },
          });
        }

        // The sealed set must still BE the cohort at this bin, and the scan a
        // subset of it, so exactly `onHand - counted` identities are absent.
        const current = new Set((proof.cohort ?? []).map((member) => member.id));
        if (current.size !== frozen.size
          || [...frozen].some((id) => !current.has(id))
          || [...scanned].some((id) => !current.has(id))) {
          return openingSupplementManualReview(trx, {
            shopId, recountTaskId, locationCode, supplementsTaskId, userId,
            reason: 'OPENING_SUPPLEMENT_COHORT_CHANGED',
            investigation: {
              recountLineId: String(line.recount_line_id),
              variantId,
              shortfall: onHand - counted,
            },
          });
        }

        exactUnitMissing = [...frozen].filter((id) => !scanned.has(id));
        isExactUnitCapture = true;
      } else {
        cohort = proof.cohort;
      }
    }

    plans.push({
      line,
      recountLineId: String(line.recount_line_id),
      variantId,
      counted,
      onHand,
      delta,
      stockVersion: truth?.updated_at ? new Date(truth.updated_at) : new Date(0),
      cohort,
      missingUnitIds: exactUnitMissing,
      isExactUnitCapture,
    });
  }

  // WRITE PASS — proven lines only.
  const settledAt = new Date();
  const affectedVariantIds = new Set<string>();
  let movements = 0;
  let units = 0;

  const writeMovement = async (
    plan: Plan,
    suffix: string,
    quantityDelta: number
  ) => {
    // `opening_inventory_reconcile` is constrained to a positive delta
    // (inventory_movement_sign_check). The cohort debit is a signed physical
    // correction, the same canonical class as a recount correction.
    const movementType = quantityDelta < 0
      ? 'reconciliation_correction'
      : 'opening_inventory_reconcile';
    const movementId = uuidv5(`${plan.recountLineId}:${suffix}`, RECOUNT_NAMESPACE);
    const deviceEventId = uuidv5(`${plan.recountLineId}:device:${suffix}`, RECOUNT_NAMESPACE);
    await trx('inventory_movements')
      .insert({
        lasyncro_inventory_movement_id: movementId,
        device_event_id: deviceEventId,
        shop_id: shopId,
        lasyncro_variant_id: plan.variantId,
        // Both classes stay inside the canonical physical on-hand projection
        // (recountCorrectionEligibility.wherePhysicalMovement).
        movement_type: movementType,
        quantity_delta: quantityDelta,
        reference_type: 'recount_line',
        reference_id: plan.recountLineId,
        location_code: locationCode,
        platform: 'wms',
        occurred_at: settledAt,
        operator_id: userId,
        triggered_by: 'inventory_recount',
      })
      .onConflict(['device_event_id'])
      .ignore();
    affectedVariantIds.add(plan.variantId);
    movements += 1;
    return movementId;
  };

  for (const plan of plans) {
    if (plan.delta === 0) {
      continue;
    }

    if (plan.delta > 0) {
      const movementId = await writeMovement(
        plan, 'opening_supplement_increase', plan.delta
      );
      await trx('inventory_recount_lines')
        .where({ shop_id: shopId, recount_line_id: plan.recountLineId })
        .update({ inventory_movement_id: movementId, updated_at: trx.fn.now() });
      const issued = await issueReconciledUnits(trx, {
        shopId,
        recountLineId: plan.recountLineId,
        lasyncroVariantId: plan.variantId,
        quantity: plan.delta,
        currentLocationCode: locationCode,
        canonicalizedAt: settledAt,
      });
      units += issued.length;
      continue;
    }

    // delta < 0 — downward settlement.
    if (plan.isExactUnitCapture) {
      // GH-1372 D2 exact-unit scan-capture: retire exactly the units absent
      // from the sealed scan. The DB trigger re-proves custody, seal presence,
      // frozen-set membership, scan absence and origin lineage.
      const retired = await trx('inventory_units')
        .where({ shop_id: shopId })
        .whereIn('id', plan.missingUnitIds ?? [])
        .where('status', 'stowed')
        .update({
          status: 'opening_scan_retired',
          current_location_code: null,
          updated_at: settledAt,
        });
      if (retired !== (plan.missingUnitIds ?? []).length) {
        throw new Error(
          `[OPENING_SUPPLEMENT_COMPLETE] Exact-unit capture retired ${retired} of ${(plan.missingUnitIds ?? []).length} absent units for line ${plan.recountLineId}`
        );
      }
      await writeMovement(plan, 'opening_scan_debit', plan.delta);
      await trx('inventory_recount_lines')
        .where({ shop_id: shopId, recount_line_id: plan.recountLineId })
        .update({ inventory_movement_id: uuidv5(`${plan.recountLineId}:opening_scan_debit`, RECOUNT_NAMESPACE), updated_at: trx.fn.now() });
      continue;
    }

    // delta < 0 — whole-cohort supersession, append-only, receipt first.
    const receiptId = uuidv5(
      `${plan.recountLineId}:opening_cohort_supersession`, RECOUNT_NAMESPACE
    );
    const cohortUnitIds = plan.cohort.map((member) => member.id);
    const originLineIds = [
      ...new Set(plan.cohort.map((member) => member.recount_line_id)),
    ];
    const fingerprint = uuidv5(
      plan.cohort.map((member) => member.lasyncro_unit_id).sort().join('|'),
      RECOUNT_NAMESPACE
    );

    await trx('opening_cohort_supersession_receipts')
      .insert({
        shop_id: shopId,
        receipt_id: receiptId,
        recount_line_id: plan.recountLineId,
        recount_task_id: recountTaskId,
        supplements_task_id: supplementsTaskId,
        lasyncro_variant_id: plan.variantId,
        location_code: locationCode,
        operator_id: userId,
        original_quantity: plan.onHand,
        counted_quantity: plan.counted,
        cohort_unit_ids: cohortUnitIds,
        origin_line_ids: originLineIds,
        cohort_fingerprint: fingerprint,
        stock_version: plan.stockVersion,
      })
      .onConflict(['shop_id', 'recount_line_id'])
      .ignore();

    const superseded = await trx('inventory_units')
      .where({ shop_id: shopId })
      .whereIn('id', cohortUnitIds)
      .where('status', 'stowed')
      .update({
        status: 'opening_superseded',
        current_location_code: null,
        updated_at: settledAt,
      });

    if (superseded !== cohortUnitIds.length) {
      throw new Error(
        `[OPENING_SUPPLEMENT_COMPLETE] Cohort supersession wrote ${superseded} of ${cohortUnitIds.length} units for line ${plan.recountLineId}`
      );
    }

    await writeMovement(
      plan, 'opening_cohort_debit', -plan.onHand
    );

    if (plan.counted > 0) {
      const movementId = await writeMovement(
        plan, 'opening_supplement_reissue', plan.counted
      );
      await trx('inventory_recount_lines')
        .where({ shop_id: shopId, recount_line_id: plan.recountLineId })
        .update({ inventory_movement_id: movementId, updated_at: trx.fn.now() });
      const issued = await issueReconciledUnits(trx, {
        shopId,
        recountLineId: plan.recountLineId,
        lasyncroVariantId: plan.variantId,
        quantity: plan.counted,
        currentLocationCode: locationCode,
        canonicalizedAt: settledAt,
      });
      units += issued.length;
    }
  }

  if (affectedVariantIds.size > 0) {
    const { rebuildInventoryProjectionForVariants } = await import(
      '../inventory/rebuildInventoryProjection.js'
    );
    await rebuildInventoryProjectionForVariants(
      shopId, [...affectedVariantIds], trx, settledAt
    );
    await enqueueShopSnapshotJob(trx, shopId);
  }

  await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .update({
      status: 'committed',
      counted_at: settledAt,
      committed_at: settledAt,
      updated_at: settledAt,
    });

  // GH-1372: every line is now proven, so the identity questions this
  // correction raised are answered. Nothing else is touched: no stock, hold,
  // or incident from another count or source.
  await trx('problem_center_tasks')
    .where({ shop_id: shopId, source: 'count', exception_type: 'opening_cohort_identity' })
    .whereIn('source_exception_id', allLineIds)
    .whereIn('status', ['open', 'investigating'])
    .update({
      status: 'resolved',
      resolution_action: 'opening_correction_settled',
      resolved_by: userId,
      resolved_at: settledAt,
      updated_at: settledAt,
    });

  await writeAuditLog(trx, {
    shopId,
    operatorId: userId,
    actionType: 'recount_commit',
    entityType: 'recount_task',
    entityId: recountTaskId,
    metadata: {
      purpose: 'opening_inventory',
      locationCode,
      supplementsTaskId,
      movements,
      units,
      supersededCohorts: plans.filter((plan) => plan.delta < 0).length,
    },
  });

  console.info('[OPENING_SUPPLEMENT_BIN_COMMITTED]', {
    shopId, recountTaskId, locationCode, movements, units,
  });

  return {
    status: 'committed',
    movements,
    units,
    unresolved: 0,
    skipped: 0,
    contested: 0,
    findings: 0,
    preexisting_canonical_signals: 0,
  };
}

/**
 * GH-1372 D2 fallback — exact-unit identity capture / authorized investigation.
 * The bin stays unapproved, nothing physical moves, and the refusal reason is
 * durable so the merchant sees why the count needs investigation.
 */
async function openingSupplementManualReview(
  trx: Knex.Transaction,
  params: {
    shopId: number;
    recountTaskId: string;
    locationCode: string;
    supplementsTaskId: string;
    userId: number;
    reason: string;
    /**
     * Present when a DOWNWARD settlement was refused: the stock is physically
     * missing and its identity is unresolved, which is exactly the authorized
     * investigation fallback rather than a mere review.
     */
    investigation?: {
      recountLineId: string;
      variantId: string;
      shortfall: number;
    };
  }
): Promise<CompleteOpeningInventoryBinResult> {
  const { shopId, recountTaskId, locationCode, supplementsTaskId, userId, reason } = params;
  let problemTaskId: string | null = null;

  await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .update({
      status: 'manual_review',
      counted_at: trx.fn.now(),
      committed_at: null,
      updated_at: trx.fn.now(),
    });

  // GH-1372 D2 fallback: route the unresolved identity to Problem Center so the
  // shortfall is visible and owned, instead of sitting in a log. The task is
  // keyed by this supplemental line, so a replay reuses it rather than opening
  // a second investigation. A shop with no Problem Bin configured still fails
  // closed above: the refusal never depends on this routing succeeding.
  if (params.investigation && params.investigation.shortfall > 0) {
    const { recountLineId, variantId, shortfall } = params.investigation;
    const existing = await trx('problem_center_tasks')
      .where({ shop_id: shopId, source: 'count', source_exception_id: recountLineId })
      .first('problem_task_id');
    if (existing) {
      problemTaskId = String(existing.problem_task_id);
    } else {
      const settings = await trx('shop_wms_settings')
        .where({ shop_id: shopId })
        .first('problem_bin_location');
      if (settings?.problem_bin_location) {
        const seq = await trx.raw(
          `UPDATE shop_wms_settings
             SET prob_label_sequence = prob_label_sequence + 1, updated_at = NOW()
           WHERE shop_id = ?
           RETURNING prob_label_sequence`,
          [shopId]
        );
        const label = `PROB-${shopId}-${String(
          seq.rows[0]?.prob_label_sequence ?? 0
        ).padStart(4, '0')}`;
        const [created] = await trx('problem_center_tasks')
          .insert({
            shop_id: shopId,
            status: 'open',
            source: 'count',
            source_exception_id: recountLineId,
            lasyncro_variant_id: variantId,
            quantity: shortfall,
            exception_type: 'opening_cohort_identity',
            problem_bin_location: settings.problem_bin_location,
            notes:
              `${label} opening count correction at ${locationCode}: ${shortfall} unit(s) ` +
              `unaccounted for and their exact identity is unresolved (${reason}). ` +
              'Scan the remaining labelled units at this bin, or resolve identity by ' +
              'authorized investigation, before the opening count can be corrected.',
          })
          .returning('problem_task_id');
        problemTaskId = String((created as any)?.problem_task_id ?? created);
      }
    }
  }

  await writeAuditLog(trx, {
    shopId,
    operatorId: userId,
    actionType: 'opening_inventory_supplement',
    entityType: 'recount_task',
    entityId: recountTaskId,
    metadata: {
      purpose: 'opening_inventory',
      locationCode,
      supplementsTaskId,
      reason,
      ...(problemTaskId ? { problemTaskId } : {}),
      ...(params.investigation ? { shortfall: params.investigation.shortfall } : {}),
    },
  });

  console.info('[OPENING_SUPPLEMENT_REVIEW_REQUIRED]', {
    shopId, recountTaskId, locationCode, reason, problemTaskId,
  });

  return {
    status: 'manual_review',
    movements: 0,
    units: 0,
    unresolved: 0,
    skipped: 0,
    contested: 0,
    findings: 0,
    preexisting_canonical_signals: 0,
  };
}

export async function completeOpeningInventoryBin(
  trx: Knex.Transaction,
  shopId: number,
  recountTaskId: string,
  userId: number,
  claimGeneration: unknown
): Promise<CompleteOpeningInventoryBinResult> {
  await lockLocationHierarchy(trx, shopId);
  await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?), ?)', ['opening_inventory_cutover', shopId]);
  const task = await trx('inventory_recount_tasks')
    .where({
      shop_id: shopId,
      recount_task_id: recountTaskId,
    })
    .select(
      'purpose',
      'status',
      'claimed_by',
      'scope_location_code',
      'supplements_task_id',
      'claim_generation'
    )
    .forUpdate()
    .first();

  if (!task) {
    throw new Error(
      `[OPENING_RECOUNT_COMPLETE] Task not found: ${recountTaskId}`
    );
  }

  if (task.purpose !== 'opening_inventory') {
    throw new Error(
      '[OPENING_RECOUNT_COMPLETE] Task is not an opening_inventory task'
    );
  }

  if (task.claimed_by !== userId) {
    throw new Error(
      '[OPENING_RECOUNT_COMPLETE] Task owned by a different operator'
    );
  }
  assertRecountClaimGeneration(task, claimGeneration);

  const allLines = await trx('inventory_recount_lines')
    .where({
      shop_id: shopId,
      recount_task_id: recountTaskId,
    })
    .select(
      'recount_line_id',
      'recount_of_line_id',
      'lasyncro_variant_id',
      'location_code',
      'counted_quantity',
      'skip_reason',
      'window_delta',
      'count_method',
      'scan_count'
    );

  const allLineIds = allLines.map((line: any) =>
    String(line.recount_line_id)
  );

  if (task.status === 'committed') {
    let movements = 0;
    let units = 0;

    if (allLineIds.length > 0) {
      const movementCount = await trx('inventory_movements')
        .where({
          shop_id: shopId,
          movement_type: 'opening_inventory_reconcile',
          reference_type: 'recount_line',
        })
        .whereIn('reference_id', allLineIds)
        .count<{ count: string }>('* as count')
        .first();

      const unitCount = await trx('inventory_units')
        .where({ shop_id: shopId })
        .whereIn('recount_line_id', allLineIds)
        .count<{ count: string }>('* as count')
        .first();

      movements = Number(movementCount?.count ?? 0);
      units = Number(unitCount?.count ?? 0);
    }

    return {
      status: 'committed',
      movements,
      units,
      unresolved: 0,
      skipped: 0,
      contested: 0,
      findings: 0,
      preexisting_canonical_signals: 0,
    };
  }

  // A locked committed task is durable replay evidence. Current eligibility
  // gates new settlement only; tenant, purpose and claimant checks still apply.
  await assertRecountLocationsEligible(trx, shopId, [String(task.scope_location_code ?? '')]);

  if (!['claimed', 'counting'].includes(task.status)) {
    throw new Error(
      `[OPENING_RECOUNT_COMPLETE] Task not completable in status: ${task.status}`
    );
  }

  const locationCode = String(task.scope_location_code ?? '').trim();

  if (!locationCode) {
    throw new Error(
      '[OPENING_RECOUNT_COMPLETE] Opening inventory task has no physical location anchor'
    );
  }

  const supersededIds = new Set(
    allLines
      .filter((line: any) => line.recount_of_line_id !== null)
      .map((line: any) => String(line.recount_of_line_id))
  );

  const activeLines = allLines.filter(
    (line: any) => !supersededIds.has(String(line.recount_line_id))
  );

  for (const line of activeLines) {
    if (String(line.location_code) !== locationCode) {
      throw new Error(
        `[OPENING_RECOUNT_COMPLETE] Recount line ${line.recount_line_id} is anchored to ${line.location_code}, not task bin ${locationCode}`
      );
    }
  }

  const unresolved = activeLines.filter(
    (line: any) =>
      line.counted_quantity === null &&
      line.skip_reason === null
  ).length;

  if (unresolved > 0) {
    throw new Error(
      `[OPENING_RECOUNT_COMPLETE] ${unresolved} line(s) not yet resolved`
    );
  }

  const skipped = activeLines.filter(
    (line: any) => line.skip_reason !== null
  ).length;

  const contested = activeLines.filter(
    (line: any) =>
      line.window_delta !== null &&
      Number(line.window_delta) !== 0
  ).length;

  const acknowledged = task.supplements_task_id
    ? (await trx('operator_audit_log')
        .where({ shop_id: shopId, entity_type: 'recount_task', entity_id: recountTaskId,
          action_type: 'opening_inventory_supplement' })
        .pluck('metadata'))
      .flatMap((m: any) => (typeof m === 'string' ? JSON.parse(m) : m)?.acknowledgedFindingIds ?? [])
    : [];

  const findingCount = await trx('inventory_recount_findings')
    .where({
      shop_id: shopId,
      recount_task_id: recountTaskId,
    })
    .whereNotIn('recount_finding_id', acknowledged)
    .count<{ count: string }>('* as count')
    .first();

  const findings = Number(findingCount?.count ?? 0);

  // GH-1372 C1/C4: a supplemental opening measurement is a TOTAL, not an
  // increment. Settlement writes only the delta against current physical truth
  // at this bin, leaves every original line, movement and LSU immutable, and
  // never settles across an in-flight or converged cutover.
  if (task.supplements_task_id && skipped === 0 && contested === 0 && findings === 0) {
    return settleOpeningSupplement(trx, {
      shopId,
      recountTaskId,
      locationCode,
      userId,
      supplementsTaskId: String(task.supplements_task_id),
      activeLines,
      allLineIds,
    });
  }

  const activeVariantIds = [
    ...new Set(
      activeLines.map((line: any) =>
        String(line.lasyncro_variant_id)
      )
    ),
  ];

  let preexistingCanonicalSignals = 0;

  if (activeVariantIds.length > 0) {
    const existingTruth = await trx('inventory_truth')
      .where({
        shop_id: shopId,
        location_code: locationCode,
      })
      .whereIn('lasyncro_variant_id', activeVariantIds)
      .whereNot('on_hand_quantity', 0)
      .select('lasyncro_variant_id');

    const existingUnitCount = await trx('inventory_units')
      .where({
        shop_id: shopId,
        current_location_code: locationCode,
      })
      .whereIn('lasyncro_variant_id', activeVariantIds)
      .count<{ count: string }>('* as count')
      .first();

    preexistingCanonicalSignals =
      existingTruth.length +
      Number(existingUnitCount?.count ?? 0);
  }

  if (
    skipped > 0 ||
    contested > 0 ||
    findings > 0 ||
    preexistingCanonicalSignals > 0
  ) {
    await trx('inventory_recount_tasks')
      .where({
        shop_id: shopId,
        recount_task_id: recountTaskId,
      })
      .update({
        status: 'manual_review',
        counted_at: trx.fn.now(),
        committed_at: null,
        updated_at: trx.fn.now(),
      });

    console.info('[OPENING_RECOUNT_REVIEW_REQUIRED]', {
      shopId,
      recountTaskId,
      locationCode,
      skipped,
      contested,
      findings,
      preexistingCanonicalSignals,
    });

    return {
      status: 'manual_review',
      movements: 0,
      units: 0,
      unresolved: 0,
      skipped,
      contested,
      findings,
      preexisting_canonical_signals: preexistingCanonicalSignals,
    };
  }

  const settledAt = new Date();
  const affectedVariantIds = new Set<string>();

  let movements = 0;
  let units = 0;

  for (const line of activeLines) {
    const quantity = Number(line.counted_quantity ?? 0);

    if (!Number.isSafeInteger(quantity) || quantity < 0) {
      throw new Error(
        `[OPENING_RECOUNT_COMPLETE] Invalid counted quantity on line ${line.recount_line_id}: ${line.counted_quantity}`
      );
    }

    if (quantity === 0) {
      continue;
    }

    const recountLineId = String(line.recount_line_id);
    const lasyncroVariantId = String(line.lasyncro_variant_id);

    const movementId = uuidv5(
      `${recountLineId}:opening_inventory_reconcile`,
      RECOUNT_NAMESPACE
    );

    const deviceEventId = uuidv5(
      `${recountLineId}:device:opening_inventory_reconcile`,
      RECOUNT_NAMESPACE
    );

    await trx('inventory_movements')
      .insert({
        lasyncro_inventory_movement_id: movementId,
        device_event_id: deviceEventId,
        shop_id: shopId,
        lasyncro_variant_id: lasyncroVariantId,
        movement_type: 'opening_inventory_reconcile',
        quantity_delta: quantity,
        reference_type: 'recount_line',
        reference_id: recountLineId,
        location_code: locationCode,
        platform: 'wms',
        occurred_at: settledAt,
        operator_id: userId,
        triggered_by: 'inventory_recount',
      })
      .onConflict(['device_event_id'])
      .ignore();

    await trx('inventory_recount_lines')
      .where({
        shop_id: shopId,
        recount_line_id: recountLineId,
      })
      .update({
        inventory_movement_id: movementId,
        updated_at: trx.fn.now(),
      });

    const issued = await issueReconciledUnits(trx, {
      shopId,
      recountLineId,
      lasyncroVariantId,
      quantity,
      currentLocationCode: locationCode,
      canonicalizedAt: settledAt,
    });

    affectedVariantIds.add(lasyncroVariantId);
    movements += 1;
    units += issued.length;
  }

  if (affectedVariantIds.size > 0) {
    const { rebuildInventoryProjectionForVariants } = await import(
      '../inventory/rebuildInventoryProjection.js'
    );

    await rebuildInventoryProjectionForVariants(
      shopId,
      [...affectedVariantIds],
      trx,
      settledAt
    );
  }

  await enqueueShopSnapshotJob(trx, shopId);

  await trx('inventory_recount_tasks')
    .where({
      shop_id: shopId,
      recount_task_id: recountTaskId,
    })
    .update({
      status: 'committed',
      counted_at: settledAt,
      committed_at: settledAt,
      updated_at: settledAt,
    });

  await writeAuditLog(trx, {
    shopId,
    operatorId: userId,
    actionType: 'recount_commit',
    entityType: 'recount_task',
    entityId: recountTaskId,
    metadata: {
      purpose: 'opening_inventory',
      locationCode,
      movements,
      units,
    },
  });

  console.info('[OPENING_RECOUNT_BIN_COMMITTED]', {
    shopId,
    recountTaskId,
    locationCode,
    movements,
    units,
  });

  return {
    status: 'committed',
    movements,
    units,
    unresolved: 0,
    skipped: 0,
    contested: 0,
    findings: 0,
    preexisting_canonical_signals: 0,
  };
}

/**
 * Claim ladder mirrors stow.service.ts:113-118 — every rejection is an explicit
 * throw, never a silent return. Re-claim by the SAME operator is idempotent;
 * claim by a different operator is an error.
 */
async function claimRecountTaskMutation(
  trx: Knex.Transaction,
  shopId: number,
  recountTaskId: string,
  userId: number
): Promise<void> {
  const task = await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .select('status', 'claimed_by', 'assigned_to')
    .forUpdate()
    .first();

  if (!task) throw new Error(`[RECOUNT_CLAIM] Task not found: ${recountTaskId}`);
  if (task.claimed_by === userId && task.status === 'claimed') return;
  if (task.claimed_by !== null) throw new Error('[RECOUNT_CLAIM] Task already claimed');
  if (task.status !== 'dispatched') {
    throw new Error(`[RECOUNT_CLAIM] Task not claimable: ${task.status}`);
  }
  if (task.assigned_to !== null && task.assigned_to !== userId) {
    throw new Error('[RECOUNT_CLAIM] Task assigned to a different operator');
  }
  await assertMayStartWork(trx, shopId, userId);

  await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .update({
      status: 'claimed',
      claimed_by: userId,
      claimed_at: trx.fn.now(),
      // RECOUNT-CLAIM-ABANDONED-131: a fresh, opaque generation id per claim —
      // see migration 0163. Isolates browser-local provisional state so a
      // future reassignment's new claimant never inherits stale local scans.
      claim_generation: trx.raw('gen_random_uuid()'),
      updated_at: trx.fn.now(),
    });

  console.info('[RECOUNT_TASK_CLAIMED]', { recountTaskId, userId, shopId });
}

export interface ReassignRecountTaskResult {
  recount_task_id: string;
  status: string;
  previous_claimed_by: number | null;
  new_claimed_by: number;
  previous_claim_generation: string | null;
  new_claim_generation: string;
  claimed_at: Date;
}

/**
 * RECOUNT-CLAIM-ABANDONED-131: explicit owner/admin recovery for an abandoned
 * active claim (claimed/counting only — see the status guard below).
 *
 * This is deliberately ONE atomic ownership transfer, not a release-then-claim
 * two-step: a two-step version would create a window where the task is
 * unclaimed and any operator could grab it before the intended target does.
 *
 * Caller authorization (only an owner/admin may call this at all) is enforced
 * by the wms:recount:reassign route permission, not here — this function's
 * own job is validating the TARGET, which route-level requireAction cannot
 * express (it only ever checks the requesting user).
 */
export async function reassignRecountTask(
  trx: Knex.Transaction,
  shopId: number,
  recountTaskId: string,
  actingUserId: number,
  targetUserId: number
): Promise<ReassignRecountTaskResult> {
  // Same row-lock boundary as claim/count/skip/close/finding — see
  // recordCount's comment for why: without this lock, a concurrent count
  // could read the pre-reassignment claimed_by and commit after this
  // transaction, violating "once reassignment commits, no later write by the
  // old claimant can commit."
  const task = await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .select('recount_task_id', 'status', 'claimed_by', 'claim_generation')
    .forUpdate()
    .first();

  if (!task) throw new Error(`[RECOUNT_REASSIGN] Task not found: ${recountTaskId}`);
  if (!['claimed', 'counting'].includes(task.status)) {
    throw new Error(`[RECOUNT_REASSIGN] Task not reassignable in status: ${task.status}`);
  }

  // Target must be an active member of THIS shop — same predicate already
  // used by GET /operators/team and every other active-membership check in
  // this codebase (shop_memberships.revoked_at IS NULL). Deliberately not a
  // new activity flag.
  const membership = await trx('shop_memberships')
    .where({ shop_id: shopId, user_id: targetUserId })
    .whereNull('revoked_at')
    .select('role')
    .first();

  if (!membership) {
    throw new Error('[RECOUNT_REASSIGN] Target is not an active member of this shop');
  }

  // Target must actually be permitted to count — reuses the same
  // shop-configurable permission check requireAction uses for the requesting
  // user (isActionAllowed), applied here to the TARGET's role instead. No
  // parallel permission model.
  const targetCanCount = await isActionAllowed(shopId, 'wms:recount:count', membership.role);
  if (!targetCanCount) {
    throw new Error('[RECOUNT_REASSIGN] Target does not have recount counting permission');
  }
  await assertAssigneeHasSeat(trx, shopId, targetUserId);

  const [updated] = await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .update({
      claimed_by: targetUserId,
      assigned_to: targetUserId,
      claimed_at: trx.fn.now(),
      claim_generation: trx.raw('gen_random_uuid()'),
      updated_at: trx.fn.now(),
      // status, lines, findings intentionally untouched — see file header
      // guard above and requirement 6.
    })
    .returning(['status', 'claimed_at', 'claim_generation']);
  // GH-1392: a phone working for the previous claim stops here.
  await releaseTaskDevice(trx, { shopId, taskType: 'count', taskId: task.recount_task_id }, 'owner_changed');

  await writeAuditLog(trx, {
    shopId,
    operatorId: actingUserId,
    actionType: 'recount_reassign',
    entityType: 'recount_task',
    entityId: recountTaskId,
    metadata: {
      previous_claimant: task.claimed_by,
      new_claimant: targetUserId,
      previous_claim_generation: task.claim_generation,
      new_claim_generation: updated.claim_generation,
    },
  });

  console.info('[RECOUNT_TASK_REASSIGNED]', {
    recountTaskId, shopId, actingUserId,
    previousClaimant: task.claimed_by, newClaimant: targetUserId,
  });

  return {
    recount_task_id: recountTaskId,
    status: updated.status,
    previous_claimed_by: task.claimed_by,
    new_claimed_by: targetUserId,
    previous_claim_generation: task.claim_generation,
    new_claim_generation: updated.claim_generation,
    claimed_at: updated.claimed_at,
  };
}

async function readCaptureProgress(trx: Knex.Transaction, shopId: number, observed: any[]) {
  const scannedByLine = new Map<string, number>((await trx('opening_supplement_identity_scans')
    .where({ shop_id: shopId })
    .whereIn('recount_line_id', observed.map((line) => line.recount_line_id))
    .groupBy('recount_line_id')
    .select('recount_line_id')
    .count('* as count')).map((row: any) => [String(row.recount_line_id), Number(row.count)]));
  const sealedLines = new Set<string>((await trx('opening_supplement_identity_captures')
    .where({ shop_id: shopId })
    .whereIn('recount_line_id', observed.map((line) => line.recount_line_id))
    .whereNotNull('sealed_at')
    .pluck('recount_line_id')).map(String));
  return { scannedByLine, sealedLines };
}

/**
 * D6: a count of a product under stock review asks for its labelled and received units to be scanned. Decided for the
 * product, never for the bin, so it says nothing about what is recorded here.
 */
async function withIdentityScan(trx: Knex.Transaction, shopId: number, observed: any[]): Promise<any[]> {
  const variantIds = [...new Set(observed.map((line) => String(line.lasyncro_variant_id)))];
  const scannable = new Set<string>((await trx('inventory_units as u')
    .where({ 'u.shop_id': shopId, 'u.status': 'stowed' }).whereIn('u.lasyncro_variant_id', variantIds)
    .modify(whereScannable, trx).distinct('u.lasyncro_variant_id').pluck('u.lasyncro_variant_id')).map(String));
  for (const id of [...scannable]) if (!await hasOpenStockReview(trx, shopId, id)) scannable.delete(id);
  if (scannable.size === 0) return observed;
  const { scannedByLine, sealedLines } = await readCaptureProgress(trx, shopId, observed);
  return observed.map((line) => !scannable.has(String(line.lasyncro_variant_id)) ? line : {
    ...line,
    capture_required: true,
    scanned_units: scannedByLine.get(String(line.recount_line_id)) ?? 0,
    identity_sealed: sealedLines.has(String(line.recount_line_id)),
  });
}

/**
 * BLIND ENFORCEMENT. expected_quantity is stripped before the payload leaves
 * the server. Do not add it back for "convenience" — see file header.
 */
export async function getOperatorLines(
  trx: Knex.Transaction,
  shopId: number,
  recountTaskId: string
): Promise<any[]> {
  const task = await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .select('recount_task_id', 'purpose', 'status', 'scope_location_code', 'supplements_task_id')
    .first();
  if (!task) throw new Error(`[RECOUNT_LINES] Task not found: ${recountTaskId}`);

  // RECOUNT-COUNTZERO-34: skip fields are safe on a blind task — they carry
  // no information about expected_quantity.
  const cols = ['recount_line_id', 'lasyncro_variant_id', 'location_code',
                'counted_quantity', 'count_method', 'scan_count', 'counted_at', 'recount_of_line_id',
                'skip_reason', 'skipped_at'];
  // RECOUNT-BLIND-BYPASS-71: never expose system quantity during operator counting.

    /**
   * RECOUNT-WALKORDER-27: the operator walks THIS order, so it matters more
   * than the scope query's. Same coordinate sort as the pick path
   * (wms.controller.ts:232) — one set of muscle memory across both workflows.
   * Lexicographic location_code put A-10 before A-2 once a lane exceeded
   * nine bins.
   */
  const observed: any[] = await trx('inventory_recount_lines as l')
    .leftJoin('variants as v', 'v.lasyncro_variant_id', 'l.lasyncro_variant_id')
    .leftJoin('products as p', 'p.lasyncro_product_id', 'v.lasyncro_product_id')
    .leftJoin('warehouse_locations as wl', function () {
      this.on('wl.shop_id', '=', 'l.shop_id')
        .andOn('wl.location_code', '=', 'l.location_code');
    })
    .leftJoin('warehouse_locations as lane', function () {
      this.on('lane.shop_id', '=', 'wl.shop_id')
        .andOn('lane.location_code', '=', 'wl.parent_location_code');
    })
    .where({ 'l.shop_id': shopId, 'l.recount_task_id': recountTaskId })
    // OC-02: every purpose returns effective (active-leaf) observations only.
    .whereNotExists(
      trx('inventory_recount_lines as successor')
        .select('successor.recount_line_id')
        .whereRaw('successor.shop_id = l.shop_id')
        .whereRaw('successor.recount_task_id = l.recount_task_id')
        .whereRaw('successor.recount_of_line_id = l.recount_line_id')
    )
    .select(
      ...cols.map((c) => `l.${c}`),
      'v.title as variant_title',
      'v.sku',
      'v.image_url',
      'p.title as product_title',
      ...(task.purpose === 'opening_inventory' ? [trx.raw(`(? AND l.counted_at IS NULL AND l.counted_quantity IS NULL
        AND l.skipped_at IS NULL AND l.skip_reason IS NULL AND l.recount_of_line_id IS NULL
        AND l.expected_quantity = 0 AND NOT EXISTS (SELECT 1 FROM inventory_recount_findings f
          WHERE f.shop_id = l.shop_id AND f.recount_task_id = l.recount_task_id
            AND f.recount_line_id = l.recount_line_id)) AS removal_eligible`, [['claimed', 'counting'].includes(String(task.status))])] : []),
    )
    .orderByRaw(`
      COALESCE(lane.position_y, 9999) ASC,
      COALESCE(lane.position_x, 9999) ASC,
      COALESCE(wl.position_x, 9999) ASC,
      COALESCE(wl.position_y, 9999) ASC,
      l.location_code ASC
    `);

  // Correction of a settled bin: expose the authoritative previously settled
  // variant/bin quantities as REFERENCE values. A reference is never a stored
  // or verified observation: no line is written, and completion still requires
  // an explicit quantity (zero included) for every referenced variant.
  const isOpenCorrection =
    task.purpose === 'opening_inventory' &&
    task.supplements_task_id &&
    task.scope_location_code &&
    ['dispatched', 'claimed', 'counting'].includes(String(task.status));
  if (task.purpose === 'cycle_count' && ['claimed', 'counting'].includes(String(task.status))) {
    return withIdentityScan(trx, shopId, observed);
  }
  if (!isOpenCorrection) return observed;

  const locationCode = String(task.scope_location_code);
  const settled = await trx('inventory_truth as t')
    .leftJoin('variants as v', 'v.lasyncro_variant_id', 't.lasyncro_variant_id')
    .leftJoin('products as p', 'p.lasyncro_product_id', 'v.lasyncro_product_id')
    .where({ 't.shop_id': shopId, 't.location_code': locationCode })
    .whereNot('t.on_hand_quantity', 0)
    .select(
      't.lasyncro_variant_id',
      't.on_hand_quantity',
      'v.title as variant_title',
      'v.sku',
      'v.image_url',
      'p.title as product_title'
    );
  const settledByVariant = new Map<string, any>(
    settled.map((row: any) => [String(row.lasyncro_variant_id), row])
  );
  // A projection row is an authoritative current reference, including zero.
  // An absent row is not a zero observation: an initial counted zero need not
  // create a projection row, and old observations may no longer be current.
  // Only inspect zero rows for already selected lines; do not populate the bin
  // with every historical zero-stock variant.
  const observedVariantIds = observed.map((line) => String(line.lasyncro_variant_id));
  const zeroReferences = observedVariantIds.length
    ? await trx('inventory_truth')
        .where({ shop_id: shopId, location_code: locationCode, on_hand_quantity: 0 })
        .whereIn('lasyncro_variant_id', observedVariantIds)
        .pluck('lasyncro_variant_id')
    : [];
  const zeroReferenceVariants = new Set(zeroReferences.map(String));
  // Identity step: which variants at this bin carry labels, and how far the
  // capture of each saved line has got, so a reload resumes where it stopped.
  const labelledVariants = new Set<string>((await trx('inventory_units as u')
    .where({ 'u.shop_id': shopId, 'u.current_location_code': locationCode, 'u.status': 'stowed' })
    .where((q) => q.whereNotNull('u.label_printed_at').orWhere('u.reprint_count', '>', 0)
      .orWhereExists(function issued() {
        this.select(trx.raw('1')).from('unit_label_issuances as i')
          .whereRaw('i.shop_id = u.shop_id').whereRaw('i.unit_id = u.id');
      }))
    .distinct('u.lasyncro_variant_id')
    .pluck('u.lasyncro_variant_id')).map(String));
  const { scannedByLine, sealedLines } = await readCaptureProgress(trx, shopId, observed);
  const rows = observed.map((line) => ({
    ...line,
    capture_required: labelledVariants.has(String(line.lasyncro_variant_id)),
    scanned_units: scannedByLine.get(String(line.recount_line_id)) ?? 0,
    identity_sealed: sealedLines.has(String(line.recount_line_id)),
    is_reference: false,
    reference_quantity: settledByVariant.has(String(line.lasyncro_variant_id))
      ? Number(settledByVariant.get(String(line.lasyncro_variant_id)).on_hand_quantity)
      : zeroReferenceVariants.has(String(line.lasyncro_variant_id)) ? 0 : null,
  }));
  const observedVariants = new Set(observedVariantIds);
  const references = [...settledByVariant.values()]
    .filter((row) => !observedVariants.has(String(row.lasyncro_variant_id)))
    .sort((a, b) => String(a.product_title ?? '').localeCompare(String(b.product_title ?? '')))
    .map((row) => ({
      recount_line_id: null,
      lasyncro_variant_id: String(row.lasyncro_variant_id),
      location_code: locationCode,
      counted_quantity: Number(row.on_hand_quantity),
      count_method: 'bin_quantity',
      scan_count: null,
      counted_at: null,
      recount_of_line_id: null,
      skip_reason: null,
      skipped_at: null,
      variant_title: row.variant_title,
      sku: row.sku,
      image_url: row.image_url,
      product_title: row.product_title,
      is_reference: true,
      reference_quantity: Number(row.on_hand_quantity),
    }));
  return [...rows, ...references];
}

/**
 * Records what the operator saw. WRITES NO STOCK — see invariant 2.
 * variance is stored rather than computed on read so a committed line keeps the
 * variance it was approved against.
 */
async function recordCountMutation(
  trx: Knex.Transaction,
  params: {
    shopId: number;
    recountTaskId: string;
    recountLineId: string;
    countedQuantity: number;
    countMethod: 'unit_scan' | 'bin_quantity';
    scanCount?: number;
    countedBy: number;
  }
): Promise<{ variance: number; windowDelta: number; contested: boolean }> {
  const { shopId, recountTaskId, recountLineId, countedQuantity, countedBy } = params;
  if (!Number.isInteger(countedQuantity) || countedQuantity < 0) {
    throw new Error(`[RECOUNT_COUNT] Counted quantity must be a non-negative integer, got ${countedQuantity}`);
  }

  // RECOUNT-CLAIM-ABANDONED-131: locked so a concurrent reassignment cannot
  // commit claimed_by=B between this read and this transaction's commit —
  // same row-lock boundary claimRecountTask already uses.
  const task = await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .select('status', 'claimed_by')
    .forUpdate()
    .first();
  if (!task) throw new Error(`[RECOUNT_COUNT] Task not found: ${recountTaskId}`);
  if (task.claimed_by !== countedBy) {
    throw new Error('[RECOUNT_COUNT] Task owned by a different operator');
  }
  if (!['claimed', 'counting'].includes(task.status)) {
    throw new Error(`[RECOUNT_COUNT] Task not countable in status: ${task.status}`);
  }

  const line = await trx('inventory_recount_lines')
    .where({ shop_id: shopId, recount_line_id: recountLineId, recount_task_id: recountTaskId })
    .select(
      'expected_quantity',
      'lasyncro_variant_id',
      'location_code',
      'window_from',
      'created_at',
      'counted_at',
      'skip_reason'
    )
    .forUpdate()
    .first();
  if (!line) throw new Error(`[RECOUNT_COUNT] Line not found: ${recountLineId}`);

  // RECOUNT-RECOUNT-OVERWRITE-74: normal counting is write-once.
  // Corrections must use an explicit recount/review path, never overwrite history.
  if (line.counted_at || line.skip_reason) {
    throw new Error('[RECOUNT_COUNT] Line already resolved');
  }

  /**
   * RECOUNT-FRESH-37: expected_quantity was snapshotted at task creation and
   * is never re-read. Anything that moved this bin since then — a pick, a
   * sale, a stow — would otherwise surface as variance and be written to the
   * ledger by commitRecount as shrinkage, debiting units a second time.
   *
   * window_from falls back to created_at for lines predating 0159. It is a
   * separate column because reviewLine('recount') opens the replacement
   * line's window at the ORIGINAL line's creation, not the replacement's.
   *
   * quantity_delta is PRE-SIGNED at the ledger layer
   * (rebuildInventoryProjection.ts:113), so a plain SUM is correct — no CASE
   * on movement_type.
   */
  const windowFrom: Date = line.window_from ?? line.created_at;
  // RC04-A I1 (F23): only PHYSICAL activity can explain a shelf difference.
  // Reservations, economic sales and bookkeeping compensators move no units.
  // Row count, not the sum, decides contest: offsetting legs still contest.
  const physicalWindow = await readPhysicalWindow(
    trx, shopId, line.lasyncro_variant_id, line.location_code, windowFrom
  );
  const windowDelta = physicalWindow.delta;

  const expectedAtCount = Number(line.expected_quantity) + windowDelta;
  const variance = countedQuantity - expectedAtCount;

  await trx('inventory_recount_lines')
    .where({ shop_id: shopId, recount_line_id: recountLineId })
    .update({
      counted_quantity: countedQuantity,
      variance,
      // RECOUNT-FRESH-37: frozen at count time, not recomputed on read. A value
      // that shifts on every page load cannot be the basis for authorising a
      // ledger write. 0 means "checked, nothing moved"; NULL means never checked.
      window_delta: windowDelta,
      window_from: windowFrom,
      window_computed_at: trx.fn.now(),
      count_method: params.countMethod,
      scan_count: params.scanCount ?? null,
      counted_by: countedBy,
      counted_at: trx.fn.now(),
      // RECOUNT-COUNTZERO-34: counting a previously-skipped line clears the skip.
      // Left set, it would force manual_review forever on a line that was resolved.
      skip_reason: null,
      skipped_by: null,
      skipped_at: null,
      updated_at: trx.fn.now(),
    });

  if (task.status === 'claimed') {
    await trx('inventory_recount_tasks')
      .where({ shop_id: shopId, recount_task_id: recountTaskId })
      .update({ status: 'counting', updated_at: trx.fn.now() });
  }

  /**
   * RECOUNT-FRESH-37: a non-zero window means the bin moved under the
   * operator. The count is not wrong, but it is not unambiguous either —
   * closeCount routes any contested line to manual_review.
   *
   * RECOUNT-BLIND-39: the caller must not put variance on the operator
   * response. expected = counted - variance is one subtraction, and blind
   * counting is server-enforced everywhere else on this surface.
   */
  return { variance, windowDelta, contested: physicalWindow.movements > 0 };
}

/**
 * RC04-A — current facts for one line, re-derived from persisted columns.
 * The physical window is recomputed over [window_from, window_computed_at];
 * a stored delta from the previous semantics that disagrees is never clean.
 */
async function lineFacts(
  trx: Knex.Transaction,
  shopId: number,
  line: any,
  superseded: ReadonlySet<string>,
  escalated: ReadonlySet<string>,
): Promise<LineFacts & { windowState: string; physical: { delta: number; movements: number } | null }> {
  const counted = line.counted_quantity !== null && line.counted_quantity !== undefined;
  const windowFrom = line.window_from ?? line.created_at;
  const physical = counted && windowFrom
    ? await readPhysicalWindow(trx, shopId, line.lasyncro_variant_id, line.location_code, windowFrom, line.window_computed_at ?? line.counted_at)
    : null;
  const window = assessWindow({ counted, storedWindowDelta: line.window_delta ?? null, physical });
  return {
    counted,
    skipped: line.skip_reason !== null && line.skip_reason !== undefined && !counted,
    variance: Number(line.variance ?? 0),
    countedQuantity: counted ? Number(line.counted_quantity) : null,
    contested: window.contested,
    varianceReason: line.variance_reason ?? null,
    escalated: escalated.has(String(line.recount_line_id)),
    superseded: superseded.has(String(line.recount_line_id)),
    windowState: window.state,
    physical,
  };
}

/** OD2, extended by D6: a line RC04 refuses may still be settled while its product has an open stock review. */
async function correctionAuthority(
  trx: Knex.Transaction, shopId: number, line: any
): Promise<{ class: string; code: string | null; settlement?: CountSettlement }> {
  const representation = classifyRepresentation(await readRepresentationEvidence(trx, shopId, line));
  if (!representation.code) return representation;
  const planned = await planReviewedCount(trx, shopId, line, representation.code);
  return 'code' in planned
    ? { class: representation.class, code: planned.code }
    : { class: representation.class, code: null, settlement: planned.settlement };
}

async function taskLineSets(trx: Knex.Transaction, shopId: number, recountTaskId: string) {
  const superseded = new Set<string>((await trx('inventory_recount_lines')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .whereNotNull('recount_of_line_id')
    .pluck('recount_of_line_id')).map(String));
  const lineIds: string[] = (await trx('inventory_recount_lines')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .pluck('recount_line_id')).map(String);
  const escalations = lineIds.length === 0 ? [] : await trx('problem_center_tasks')
    .where({ shop_id: shopId, source: 'count' })
    .whereIn('source_exception_id', lineIds)
    .select('source_exception_id', 'problem_task_id', 'status');
  const escalated = new Set<string>(escalations.map((e: any) => String(e.source_exception_id)));
  return { superseded, escalated, escalations, lineIds };
}

/**
 * RECOUNT-COUNTZERO-34: record that a line could not be counted.
 * Deliberately never writes counted_quantity or variance — commitRecount
 * filters on counted_quantity NOT NULL, so a skipped line can never become
 * a reconciliation_correction.
 */
async function skipLineMutation(
  trx: Knex.Transaction,
  params: {
    shopId: number;
    recountTaskId: string;
    recountLineId: string;
    skipReason: 'bin_inaccessible' | 'stock_in_motion' | 'bin_not_found' | 'other';
    notes?: string;
    skippedBy: number;
  }
): Promise<void> {
  const { shopId, recountTaskId, recountLineId, skipReason, skippedBy } = params;

  if (skipReason === 'other' && !params.notes?.trim()) {
    throw new Error('[RECOUNT_SKIP] skip_reason "other" requires notes — an unexplained skip is not actionable');
  }

  // RECOUNT-CLAIM-ABANDONED-131: same row-lock boundary as claim/count/close.
  const task = await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .select('status', 'claimed_by')
    .forUpdate()
    .first();
  if (!task) throw new Error(`[RECOUNT_SKIP] Task not found: ${recountTaskId}`);
  if (task.claimed_by !== skippedBy) {
    throw new Error('[RECOUNT_SKIP] Task owned by a different operator');
  }
  if (!['claimed', 'counting'].includes(task.status)) {
    throw new Error(`[RECOUNT_SKIP] Task not countable in status: ${task.status}`);
  }

  const line = await trx('inventory_recount_lines')
    .where({ shop_id: shopId, recount_line_id: recountLineId, recount_task_id: recountTaskId })
    .select('recount_line_id', 'counted_at', 'skip_reason')
    .forUpdate()
    .first();
  if (!line) throw new Error(`[RECOUNT_SKIP] Line not found: ${recountLineId}`);

  // RECOUNT-RECOUNT-OVERWRITE-74: resolution is write-once.
  if (line.counted_at || line.skip_reason) {
    throw new Error('[RECOUNT_SKIP] Line already resolved');
  }

  await trx('inventory_recount_lines')
    .where({ shop_id: shopId, recount_line_id: recountLineId })
    .update({
      skip_reason: skipReason,
      skipped_by: skippedBy,
      skipped_at: trx.fn.now(),
      notes: params.notes ?? null,
      updated_at: trx.fn.now(),
    });

  if (task.status === 'claimed') {
    await trx('inventory_recount_tasks')
      .where({ shop_id: shopId, recount_task_id: recountTaskId })
      .update({ status: 'counting', updated_at: trx.fn.now() });
  }
}

/**
 * Operator finishes counting. Still writes no stock.
 *
 * A task where every line counted exactly as expected commits immediately with
 * no owner step — forcing review on a clean count would make the tool feel like
 * bureaucracy, and there is nothing to decide. Any non-zero variance sends the
 * whole task to manual_review.
 *
 * NOTE: 'manual_review' here is recount_task_status, NOT the orders-domain
 * constraint_type of the same name. It must never feed queue_manual_review on
 * the orders operational snapshot.
 */
/**
 * GH-1372: an opening count correction settles only through
 * completeOpeningInventoryBin. The ordinary close and commit write variances
 * against expectation, so they would mark the bin done around those proofs.
 */
function refuseOpeningCorrection(task: { supplements_task_id?: unknown }): void {
  if (task.supplements_task_id) {
    throw new RecountRefusal('OPENING_CORRECTION_SETTLEMENT_REQUIRED',
      'an opening count correction can only be completed from the counting session', []);
  }
}

async function closeCountMutation(
  trx: Knex.Transaction,
  shopId: number,
  recountTaskId: string,
  userId: number
): Promise<{ status: 'committed' | 'manual_review'; unresolved: number; skipped: number; variances: number; contested: number }> {
  const task = await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .select('status', 'claimed_by', 'supplements_task_id')
    .forUpdate()
    .first();
  if (!task) throw new Error(`[RECOUNT_CLOSE] Task not found: ${recountTaskId}`);
  refuseOpeningCorrection(task);
  if (task.claimed_by !== userId) {
    throw new Error('[RECOUNT_CLOSE] Task owned by a different operator');
  }
  if (task.status !== 'counting') {
    throw new Error(`[RECOUNT_CLOSE] Task not closable in status: ${task.status}`);
  }

  const lines = await trx('inventory_recount_lines')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .select('recount_line_id', 'lasyncro_variant_id', 'location_code', 'counted_quantity', 'variance',
      'skip_reason', 'window_delta', 'window_from', 'window_computed_at', 'counted_at', 'created_at');

  // Historical and escalated observations are terminal evidence. Only current,
  // non-escalated lines can hold this counting pass open or return it to review.
  const sets = await taskLineSets(trx, shopId, recountTaskId);
  const facts: LineFacts[] = [];
  for (const line of lines) {
    const fact = await lineFacts(trx, shopId, line, sets.superseded, sets.escalated);
    if (!fact.superseded && !fact.escalated) facts.push(fact);
  }
  const unresolved = facts.filter(isUnresolvedLine).length;
  if (unresolved > 0) {
    throw new Error(`[RECOUNT_CLOSE] ${unresolved} line(s) not yet resolved — count or skip them before closing`);
  }
  const skipped = facts.filter((f) => f.skipped).length;
  const variances = facts.filter((f) => f.variance !== 0).length;
  const contested = facts.filter((f) => f.contested).length;
  // WHY: any skip means the sweep was incomplete. The owner must see the
  // obstruction before this becomes a correction, even if every counted line matched.
  const next =
    variances === 0 && skipped === 0 && contested === 0 ? 'committed' : 'manual_review';

  await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .update({
      status: next,
      counted_at: trx.fn.now(),
      committed_at: next === 'committed' ? trx.fn.now() : null,
      updated_at: trx.fn.now(),
    });

  console.info('[RECOUNT_CLOSED]', { recountTaskId, shopId, userId, unresolved, skipped, variances, contested, next });
  return { status: next, unresolved, skipped, variances, contested };
}

/**
 * Owner decision on one variance line (INV-PC-01: the resolution action drives
 * the movement, not the report).
 *
 *   accept   — variance_reason recorded; corrected at commit()
 *   recount  — a fresh line is created for the same variant/location with
 *              recount_of_line_id set, and the task returns to counting. The
 *              original line is preserved: most first-count variances are
 *              miscounts, and overwriting would destroy that evidence.
 *   escalate — problem_center_tasks row with source 'count'; NOT corrected
 */
export async function reviewLine(
  trx: Knex.Transaction,
  params: {
    shopId: number;
    recountTaskId: string;
    recountLineId: string;
    decision: 'accept' | 'recount' | 'escalate';
    varianceReason?: 'unrecorded_external_workflow' | 'shrinkage' | 'damage'
                   | 'misplaced_stock' | 'count_error' | 'unknown';
    notes?: string;
    reviewedBy: number;
  }
): Promise<{ replayed: boolean; problem_task_id?: string }> {
  const { shopId, recountTaskId, recountLineId, decision, reviewedBy } = params;

  await lockLocationHierarchy(trx, shopId);
  const task = await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .select('status', 'supplements_task_id')
    .forUpdate()
    .first();
  if (!task) throw new Error(`[RECOUNT_REVIEW] Task not found: ${recountTaskId}`);
  if (task.status !== 'manual_review') {
    throw new Error(`[RECOUNT_REVIEW] Task not in review, status: ${task.status}`);
  }

  const line = await trx('inventory_recount_lines')
    .where({ shop_id: shopId, recount_line_id: recountLineId, recount_task_id: recountTaskId })
    // RECOUNT-FRESH-37: window_from/created_at feed the replacement line's
    // window origin in the 'recount' branch below. Omitting them makes that
    // insert write NULL and silently reopens the count window.
    .select('recount_line_id', 'recount_task_id', 'recount_of_line_id', 'lasyncro_variant_id', 'location_code',
      'expected_quantity', 'counted_quantity', 'variance', 'variance_reason', 'skip_reason', 'count_method', 'scan_count', 'window_delta', 'window_from',
      'window_computed_at', 'counted_at', 'created_at')
    .forUpdate()
    .first();
  if (!line) throw new Error(`[RECOUNT_REVIEW] Line not found: ${recountLineId}`);

  // RC04-A I2: every review decision serializes on the task row lock above,
  // so an existence check is a sufficient one-escalation-per-line authority.
  const sets = await taskLineSets(trx, shopId, recountTaskId);
  const facts = await lineFacts(trx, shopId, line, sets.superseded, sets.escalated);

  // GH-1372: a correction line carries no expectation, so the variance rules do
  // not describe it. Its one way out of review is to be counted again.
  const correction = Boolean(task.supplements_task_id);
  if (correction && decision !== 'recount') refuseOpeningCorrection(task);

  if (decision === 'escalate' && facts.escalated) {
    const existing = sets.escalations.find((e: any) => String(e.source_exception_id) === recountLineId);
    return { replayed: true, problem_task_id: String(existing.problem_task_id) };
  }
  if (decision === 'accept' && !params.varianceReason) {
    throw new Error('[RECOUNT_REVIEW] accept requires a varianceReason — an unexplained correction is not auditable');
  }

  const decided = !correction
    ? decideReview(facts, decision)
    : facts.superseded
      ? { ok: false as const, code: 'RECOUNT_LINE_SUPERSEDED' }
      : { ok: true as const };
  if (!decided.ok) {
    throw new RecountRefusal(decided.code, `line ${recountLineId} cannot take decision ${decision}`,
      [{ recount_line_id: recountLineId, code: decided.code }]);
  }

  let problemTaskId: string | undefined;

  if (decision === 'accept') {
    if (!facts.skipped) {
      // SF-PROBLEM-BIN-B-S1: an accepted variance becomes a correction at commit.
      if ((await findProtectedRecountLocations(trx, shopId, [line.location_code])).length > 0) {
        throw new Error(
          `[RECOUNT_REVIEW] ${RECOUNT_LOCATION_PROTECTED}: ${line.location_code} is a Problem Bin or quarantine location ` +
          'and cannot take a recount correction. Escalate this line to Problem Center instead.'
        );
      }
      // OD2 (advisory here, authoritative at commit under locks).
      const representation = await correctionAuthority(trx, shopId, line);
      if (representation.code) {
        throw new RecountRefusal(representation.code, `line ${recountLineId} is ${representation.class}`,
          [{ recount_line_id: recountLineId, code: representation.code }]);
      }
    }
    // Skipped lines: an explicit, reasoned acknowledgement. No quantity, never a correction.
    await trx('inventory_recount_lines')
      .where({ shop_id: shopId, recount_line_id: recountLineId })
      .update({ variance_reason: params.varianceReason, notes: params.notes ?? null, updated_at: trx.fn.now() });
  }

  if (decision === 'recount') {
    /**
     * RECOUNT-FRESH-37: expected_quantity is copied from the original line, so
     * the replacement's window must open where that snapshot was taken — not
     * at the replacement's own created_at. Otherwise every movement between
     * the original count and the owner's review falls outside the window and
     * silently becomes shrinkage on the recount.
     */
    await trx('inventory_recount_lines').insert({
      recount_task_id: recountTaskId,
      shop_id: shopId,
      lasyncro_variant_id: line.lasyncro_variant_id,
      location_code: line.location_code,
      expected_quantity: line.expected_quantity,
      // A correction settles against current stock, so its window opens now;
      // inheriting it would keep a contested count contested forever.
      window_from: correction ? null : line.window_from ?? line.created_at,
      recount_of_line_id: recountLineId,
    });
    if (correction) {
      // GH-1372: findings shown with this review are acknowledged, not resolved.
      // The records stay; they only stop holding this physical confirmation.
      await writeAuditLog(trx, {
        shopId,
        operatorId: reviewedBy,
        actionType: 'opening_inventory_supplement',
        entityType: 'recount_task',
        entityId: recountTaskId,
        metadata: {
          reviewDecision: 'count_again',
          recountLineId,
          acknowledgedFindingIds: (await trx('inventory_recount_findings')
            .where({ shop_id: shopId, recount_task_id: recountTaskId })
            .pluck('recount_finding_id')).map(String),
        },
      });
    }
    await trx('inventory_recount_tasks')
      .where({ shop_id: shopId, recount_task_id: recountTaskId })
      .update({
        status: 'counting',
        // A new review counting pass invalidates delayed operator requests.
        // Opening Inventory retains its existing recovery contract.
        claim_generation: trx.raw("CASE WHEN purpose = 'opening_inventory' THEN claim_generation ELSE gen_random_uuid() END"),
        updated_at: trx.fn.now(),
      });
  }

  if (decision === 'escalate') {
    const quantity = (decided as { escalateQuantity: number }).escalateQuantity;
    const seq = await trx.raw(
      `UPDATE shop_wms_settings
       SET prob_label_sequence = prob_label_sequence + 1, updated_at = NOW()
       WHERE shop_id = ?
       RETURNING prob_label_sequence, problem_bin_location`,
      [shopId]
    );
    const seqRow = seq.rows[0];
    if (!seqRow?.problem_bin_location) throw new Error('PROBLEM_BIN_NOT_CONFIGURED');
    const kind = Number(line.variance) !== 0 ? 'recount variance' : 'contested recount';
    const [created] = await trx('problem_center_tasks').insert({
      shop_id: shopId,
      status: 'open',
      source: 'count',
      source_exception_id: recountLineId,
      lasyncro_variant_id: line.lasyncro_variant_id,
      quantity,
      exception_type: 'recount_variance',
      problem_bin_location: seqRow.problem_bin_location,
      notes: `PROB-${shopId}-${String(seqRow.prob_label_sequence).padStart(4, '0')} ${kind} at ${line.location_code}: expected ${line.expected_quantity}, counted ${line.counted_quantity}`,
    }).returning('problem_task_id');
    problemTaskId = String(created?.problem_task_id ?? created);
    await trx('inventory_recount_lines')
      .where({ shop_id: shopId, recount_line_id: recountLineId })
      .update({ variance_reason: 'unknown', updated_at: trx.fn.now() });
  }

  await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .update({ reviewed_by: reviewedBy, updated_at: trx.fn.now() });

  console.info('[RECOUNT_LINE_REVIEWED]', { recountTaskId, recountLineId, decision, reviewedBy, shopId });
  return { replayed: false, ...(problemTaskId ? { problem_task_id: problemTaskId } : {}) };
}

/**
 * RC04-A I2 — privileged review read (route requires wms:recount:review).
 * Never reachable by the blind operator surface.
 */
export async function getReviewLines(
  trx: Knex.Transaction,
  shopId: number,
  recountTaskId: string,
): Promise<{ task: any; lines: any[]; findings?: any[] }> {
  const task = await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .first('recount_task_id', 'status', 'purpose', 'scope', 'counted_at', 'committed_at', 'reviewed_by',
      'supplements_task_id');
  if (!task) throw new Error(`[RECOUNT_REVIEW_READ] Task not found: ${recountTaskId}`);

  const sets = await taskLineSets(trx, shopId, recountTaskId);
  const rows = await trx('inventory_recount_lines as l')
    .leftJoin('variants as v', 'v.lasyncro_variant_id', 'l.lasyncro_variant_id')
    .leftJoin('products as p', 'p.lasyncro_product_id', 'v.lasyncro_product_id')
    .where({ 'l.shop_id': shopId, 'l.recount_task_id': recountTaskId })
    .orderBy('l.location_code').orderBy('l.created_at').orderBy('l.recount_line_id')
    .select('l.*', 'v.title as variant_title', 'v.sku', 'v.image_url', 'p.title as product_title');
  const syncs = await trx('shopify_recount_correction_syncs')
    .where({ shop_id: shopId })
    .whereIn('recount_line_id', sets.lineIds.length ? sets.lineIds : ['00000000-0000-0000-0000-000000000000'])
    .select('*');

  const lines: Record<string, unknown>[] = [];
  for (const row of rows) {
    const facts = await lineFacts(trx, shopId, row, sets.superseded, sets.escalated);
    const escalation = sets.escalations.find((e: any) => String(e.source_exception_id) === String(row.recount_line_id));
    const correcting = facts.counted && facts.variance !== 0 && !facts.superseded && !facts.escalated;
    const representation = correcting ? await correctionAuthority(trx, shopId, row) : null;
    const sync = syncs.find((s: any) => String(s.recount_line_id) === String(row.recount_line_id));
    lines.push({
      recount_line_id: row.recount_line_id,
      lasyncro_variant_id: row.lasyncro_variant_id,
      location_code: row.location_code,
      product_title: row.product_title,
      variant_title: row.variant_title,
      sku: row.sku,
      image_url: row.image_url,
      expected_quantity: Number(row.expected_quantity),
      window_delta: row.window_delta === null ? null : Number(row.window_delta),
      expected_at_count: row.window_delta === null ? null : Number(row.expected_quantity) + Number(row.window_delta),
      counted_quantity: facts.countedQuantity,
      variance: facts.counted ? facts.variance : null,
      count_method: row.count_method,
      contested: facts.contested,
      window_state: facts.windowState,
      window_movement_count: facts.physical?.movements ?? null,
      skip_reason: row.skip_reason,
      variance_reason: row.variance_reason,
      notes: row.notes,
      recount_of_line_id: row.recount_of_line_id,
      superseded: facts.superseded,
      requires_disposition: requiresDisposition(facts),
      disposition: dispositionOf(facts),
      escalation: escalation ? { problem_task_id: escalation.problem_task_id, status: escalation.status } : null,
      representation: representation ? { class: representation.class, code: representation.code } : null,
      correction_movement_id: row.inventory_movement_id ?? null,
      publication: sync ? { status: sync.status, hold_reason: sync.hold_reason } : null,
      ...(sync && await awaitsShopifyCheck(trx, shopId, sync) ? { shopify_check: true } : {}),
    });
  }
  const { supplements_task_id: supplementsTaskId, ...summary } = task;
  const findings = supplementsTaskId
    ? await trx('inventory_recount_findings as f')
      .leftJoin('variants as v', 'v.lasyncro_variant_id', 'f.lasyncro_variant_id')
      .leftJoin('products as p', 'p.lasyncro_product_id', 'v.lasyncro_product_id')
      .where({ 'f.shop_id': shopId, 'f.recount_task_id': recountTaskId })
      .orderBy('f.reported_at').orderBy('f.recount_finding_id')
      .select('f.recount_finding_id', 'f.finding_type', 'f.quantity', 'f.notes',
        'p.title as product_title', 'v.title as variant_title', 'v.sku')
    : undefined;

  return {
    task: { ...summary, opening_correction: Boolean(supplementsTaskId) },
    lines,
    ...(findings ? { findings } : {}),
  };
}

/**
 * THE CORRECTION WRITER (INV-RECON-WRITER-14).
 *
 * Writes one reconciliation_correction per accepted non-zero variance, in a
 * single transaction. Movement ids are uuidv5-derived from the recount line id,
 * so a retried commit conflicts on device_event_id and does nothing rather than
 * double-correcting. Superseded lines (those with a newer recount) are skipped.
 *
 * inventory_truth is NOT written here: the movement is the truth, and
 * rebuildInventoryProjectionForVariants derives the projection from it
 * (INV-LEDGER-BYPASS-16 — every truth write needs a movement that reproduces it).
 *
 * RC04-A I3: all-or-nothing. Every discrepancy needs an explicit disposition;
 * representation, protected workflow custody and competing corrections are
 * re-proved under the canonical lock order (hierarchy 1305 → opening cutover →
 * task → lines → stow_tasks → units → truth → variants NOWAIT). Each correction
 * and its Shopify publication intent commit together. A committed task replays.
 */
export async function commitRecount(
  trx: Knex.Transaction,
  shopId: number,
  recountTaskId: string,
  userId: number
): Promise<{ corrections: number; units: number; replayed?: boolean; publication?: { pending: number; held: number } }> {
  await lockLocationHierarchy(trx, shopId);
  await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?), ?)', ['opening_inventory_cutover', shopId]);
  const task = await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .select('status', 'supplements_task_id')
    .forUpdate()
    .first();
  if (!task) throw new Error(`[RECOUNT_COMMIT] Task not found: ${recountTaskId}`);
  if (task.status === 'committed') {
    // Authoritative replay after a lost response: report what was written.
    const written = await trx('inventory_recount_lines')
      .where({ shop_id: shopId, recount_task_id: recountTaskId })
      .whereNotNull('inventory_movement_id')
      .select('variance');
    return {
      corrections: written.length,
      units: written.reduce((sum: number, l: any) => sum + Math.abs(Number(l.variance)), 0),
      replayed: true,
    };
  }
  refuseOpeningCorrection(task);
  if (task.status !== 'manual_review') {
    throw new Error(`[RECOUNT_COMMIT] Task not committable in status: ${task.status}`);
  }

  const allLines = await trx('inventory_recount_lines')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .orderBy('recount_line_id')
    .forUpdate()
    .select('*');
  await assertRecountLocationsEligible(trx, shopId, allLines.map((l: any) => l.location_code));

  const sets = await taskLineSets(trx, shopId, recountTaskId);
  const refusals: { recount_line_id: string; code: string }[] = [];
  const pending: any[] = [];
  for (const line of allLines) {
    const facts = await lineFacts(trx, shopId, line, sets.superseded, sets.escalated);
    if (isUnresolvedLine(facts)) {
      refusals.push({ recount_line_id: line.recount_line_id, code: 'RECOUNT_REVIEW_INCOMPLETE' });
      continue;
    }
    if (!requiresDisposition(facts)) continue;
    const disposition = dispositionOf(facts);
    if (!disposition) {
      refusals.push({ recount_line_id: line.recount_line_id, code: 'RECOUNT_REVIEW_INCOMPLETE' });
      continue;
    }
    if (disposition !== 'accepted' || facts.variance === 0) continue;
    // Accepted before RC04 while contested, or contested since: never corrected.
    if (facts.contested) {
      refusals.push({ recount_line_id: line.recount_line_id, code: 'RECOUNT_COUNT_CONTESTED' });
      continue;
    }
    pending.push(line);
  }
  if (refusals.some((r) => r.code === 'RECOUNT_REVIEW_INCOMPLETE')) {
    throw new RecountRefusal('RECOUNT_REVIEW_INCOMPLETE', 'every discrepancy needs a decision before commit', refusals);
  }

  // SF-PROBLEM-BIN-B-S1: tasks created before the creation guard (or accepted
  // before the review guard) must not write corrections into protected
  // custody. Refuse the whole commit — nothing partial — before any write.
  const protectedCodes = await findProtectedRecountLocations(
    trx, shopId, pending.map((l: any) => l.location_code)
  );
  if (protectedCodes.length > 0) {
    throw new Error(
      `[RECOUNT_COMMIT] ${RECOUNT_LOCATION_PROTECTED}: lines at ${protectedCodes.join(', ')} ` +
      'are in a Problem Bin or quarantine location and cannot write recount corrections. ' +
      'Escalate those lines to Problem Center, then commit again.'
    );
  }

  const variantIds = [...new Set(pending.map((l: any) => String(l.lasyncro_variant_id)))].sort();
  const pendingCodes = [...new Set(pending.map((l: any) => String(l.location_code)))].sort();
  if (variantIds.length > 0) {
    // Canonical order after the task/line locks (Free Stow / Stow precedent).
    await trx('stow_tasks').where({ shop_id: shopId }).whereIn('lasyncro_variant_id', variantIds)
      .whereIn('status', ['pending', 'in_progress']).orderBy('created_at').orderBy('stow_task_id')
      .forUpdate().select('stow_task_id');
    await trx('inventory_units').where({ shop_id: shopId }).whereIn('lasyncro_variant_id', variantIds)
      .whereIn('current_location_code', pendingCodes).orderBy('id').forUpdate().select('id');
    await trx('inventory_truth').where({ shop_id: shopId }).whereIn('lasyncro_variant_id', variantIds)
      .whereIn('location_code', pendingCodes).orderBy('location_code').orderBy('lasyncro_variant_id')
      .forUpdate().select('location_code');
    try {
      // Insertion fence last and never waited on: labelled-unit writers hold
      // KEY SHARE on the variant; absence predicates are re-read below.
      await trx('variants').where({ shop_id: shopId }).whereIn('lasyncro_variant_id', variantIds)
        .orderBy('lasyncro_variant_id').forUpdate().noWait().select('lasyncro_variant_id');
    } catch {
      throw new RecountRefusal('RECOUNT_CUSTODY_BUSY', 'stock for these lines is being changed right now');
    }
  }

  const settlements = new Map<string, CountSettlement>();
  for (const line of pending) {
    if (await hasCompetingCorrection(trx, shopId, { ...line, window_from: line.window_from ?? line.created_at })) {
      refusals.push({ recount_line_id: line.recount_line_id, code: 'RECOUNT_COMPETING_CORRECTION' });
      continue;
    }
    const authority = await correctionAuthority(trx, shopId, line);
    if (authority.code) {
      refusals.push({ recount_line_id: line.recount_line_id, code: authority.code });
      continue;
    }
    if (authority.settlement) settlements.set(String(line.recount_line_id), authority.settlement);
    // An investigation this review's own count raised is about this same difference.
    const own = await ownReviewEscalations(trx, shopId, line.lasyncro_variant_id, line.location_code);
    const custody = custodyBlocker(await readCustodyEvidence(trx, shopId, line, [...sets.lineIds, ...own]));
    if (custody) {
      refusals.push({ recount_line_id: line.recount_line_id, code: custody });
      continue;
    }
  }
  if (refusals.length > 0) {
    throw new RecountRefusal('RECOUNT_COMMIT_REFUSED', 'some lines cannot be corrected directly', refusals);
  }

  const baseline = await readCorrectionPublicationBaseline(trx, shopId);
  const now = new Date();
  let units = 0;
  const publication = { pending: 0, held: 0 };

  for (const line of pending) {
    const movementId = uuidv5(`${line.recount_line_id}:reconciliation_correction`, RECOUNT_NAMESPACE);
    await trx('inventory_movements')
      .insert({
        lasyncro_inventory_movement_id: movementId,
        device_event_id: uuidv5(`${line.recount_line_id}:device:correction`, RECOUNT_NAMESPACE),
        shop_id: shopId,
        lasyncro_variant_id: line.lasyncro_variant_id,
        movement_type: 'reconciliation_correction',
        quantity_delta: Number(line.variance),
        reference_type: 'recount_line',
        reference_id: line.recount_line_id,
        location_code: line.location_code,
        platform: 'wms',
        occurred_at: now,
        operator_id: userId,
        triggered_by: 'inventory_recount',
      })
      .onConflict(['device_event_id'])
      .ignore();

    await trx('inventory_recount_lines')
      .where({ shop_id: shopId, recount_line_id: line.recount_line_id })
      .update({ inventory_movement_id: movementId, updated_at: trx.fn.now() });
    const settlement = settlements.get(String(line.recount_line_id));
    if (settlement) await applyUnitSettlement(trx, shopId, line, settlement, userId, now);

    // OD1: durable publication intent in the SAME transaction as the correction.
    const status = await registerRecountCorrectionIntent(trx, {
      shopId,
      correctionMovementId: movementId,
      recountLineId: line.recount_line_id,
      variantId: line.lasyncro_variant_id,
      locationCode: line.location_code,
      quantityDelta: Number(line.variance),
      baseline,
    });
    publication[status === 'pending' ? 'pending' : 'held'] += 1;

    units += Math.abs(Number(line.variance));
  }

  const { rebuildInventoryProjectionForVariants } = await import(
    '../inventory/rebuildInventoryProjection.js'
  );
  if (variantIds.length > 0) {
    await rebuildInventoryProjectionForVariants(shopId, variantIds as string[], trx, now);
  }
  await enqueueShopSnapshotJob(trx, shopId);

  await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .update({ status: 'committed', committed_at: trx.fn.now(), reviewed_by: userId, updated_at: trx.fn.now() });

  await writeAuditLog(trx, {
    shopId,
    operatorId: userId,
    actionType: 'recount_commit',
    entityType: 'recount_task',
    entityId: recountTaskId,
    metadata: { corrections: pending.length, units, publication },
  });

  console.info('[RECOUNT_COMMITTED]', { recountTaskId, shopId, userId, corrections: pending.length, units, publication });
  return { corrections: pending.length, units, publication };
}

/**
 * RECOUNT-LIST-28 — task discovery.
 *
 * VISIBILITY: owner/admin see every task. An operator sees only what they can
 * act on: unassigned tasks (first claim wins), tasks assigned to them, and
 * tasks they already claimed. Surfacing another operator's assigned task would
 * advertise a claim that claimRecountTask() is guaranteed to reject
 * (assigned_to !== userId).
 *
 * VARIANCE COUNT IS PRIVILEGED. On a blind task, "3 variances" tells the
 * counting operator their numbers disagreed with the system — the expected
 * quantity leaked through an aggregate instead of a field. Owner/admin only.
 *
 * Terminal tasks (committed, cancelled) are excluded by default so the list
 * does not grow without bound; pass statuses explicitly to include them.
 */
const ACTIVE_RECOUNT_STATUSES = [
  'draft',
  'dispatched',
  'claimed',
  'counting',
  'manual_review',
] as const;

export async function listRecountTasks(
  trx: Knex.Transaction,
  params: {
    shopId: number;
    userId: number;
    privileged: boolean;
    statuses?: string[];
  }
): Promise<Array<Record<string, unknown>>> {
  const { shopId, userId, privileged } = params;
  const statuses = params.statuses?.length
    ? params.statuses
    : [...ACTIVE_RECOUNT_STATUSES];

  const q = trx('inventory_recount_tasks as t')
    .where({ 't.shop_id': shopId })
    .whereIn('t.status', statuses)
    .select(
      't.recount_task_id',
      't.label',
      't.status',
      't.scope',
      't.blind',
      't.assigned_to',
      't.claimed_by',
      't.created_at',
      't.claimed_at',
      // RECOUNT-CLAIM-ABANDONED-131: exposed so the frontend can scope
      // browser-local provisional state to this specific claim instance.
      't.claim_generation',
      // #1164: lets the counting session branch on opening_inventory and
      // anchor a zero-line task to its frozen bin. Carries no quantity.
      't.purpose',
      't.scope_location_code',
      trx.raw(
        `(SELECT COUNT(*)::int FROM inventory_recount_lines l
          WHERE l.shop_id = t.shop_id AND l.recount_task_id = t.recount_task_id
         ) AS line_count`
      ),
      trx.raw(
        `(SELECT COUNT(*)::int FROM inventory_recount_lines l
          WHERE l.shop_id = t.shop_id AND l.recount_task_id = t.recount_task_id
            AND l.counted_at IS NOT NULL
        ) AS counted_count`
      )
    )
    .orderBy('t.created_at', 'desc');

  if (privileged) {
    q.select(
      trx.raw(
        `(SELECT COUNT(*)::int FROM inventory_recount_lines l
          WHERE l.shop_id = t.shop_id AND l.recount_task_id = t.recount_task_id
            AND l.variance IS NOT NULL AND l.variance <> 0
        ) AS variance_count`
      )
    );
  } else {
    // Keep completed ordinary counts outcome-neutral for operators.
    // Preserve Opening Inventory visibility.
    q.where(function () {
      this.whereNotIn('t.status', ['committed', 'manual_review'])
        .orWhere('t.purpose', 'opening_inventory');
    });

    q.where(function () {
      this.where('t.claimed_by', userId).orWhere(function () {
        this.whereNull('t.claimed_by').andWhere(function () {
          this.whereNull('t.assigned_to').orWhere('t.assigned_to', userId);
        });
      });
    });
  }

  return q;
}

export type RecountFindingType =
  | 'unexpected_item'
  | 'product_defect'
  | 'packaging_defect';

export interface RecountFindingInput {
  clientEventId: string;
  recountLineId?: string | null;
  lasyncroVariantId: string;
  locationCode: string;
  findingType: RecountFindingType;
  quantity: number;
  notes?: string;
}

/**
 * RECOUNT-EXCEPTIONS-80
 *
 * Persist a physical observation without changing inventory truth.
 * Findings are evidence only; correction remains downstream of review/commit.
 */
async function createRecountFindingMutation(
  trx: Knex.Transaction,
  params: {
    shopId: number;
    recountTaskId: string;
    reportedBy: number;
    finding: RecountFindingInput;
  }
): Promise<Record<string, unknown>> {
  const { shopId, recountTaskId, reportedBy, finding } = params;
  const normalizedNotes = finding.notes?.trim() || null;

  const existingByEvent = await trx('inventory_recount_findings')
    .where({
      shop_id: shopId,
      client_event_id: finding.clientEventId,
    })
    .select(
      'recount_finding_id',
      'recount_task_id',
      'recount_line_id',
      'lasyncro_variant_id',
      'location_code',
      'finding_type',
      'quantity',
      'notes',
      'reported_by',
      'reported_at'
    )
    .first();

  if (existingByEvent) {
    const samePayload =
      existingByEvent.recount_task_id === recountTaskId &&
      (existingByEvent.recount_line_id ?? null) === (finding.recountLineId ?? null) &&
      existingByEvent.lasyncro_variant_id === finding.lasyncroVariantId &&
      existingByEvent.location_code === finding.locationCode &&
      existingByEvent.finding_type === finding.findingType &&
      Number(existingByEvent.quantity) === finding.quantity &&
      (existingByEvent.notes ?? null) === normalizedNotes &&
      existingByEvent.reported_by === reportedBy;

    if (!samePayload) {
      throw new Error(
        '[RECOUNT_FINDING] client_event_id already used for a different finding'
      );
    }

    console.info('[RECOUNT_FINDING_REPLAYED]', {
      recountTaskId,
      recountFindingId: existingByEvent.recount_finding_id,
      clientEventId: finding.clientEventId,
      shopId,
      reportedBy,
    });

    return existingByEvent;
  }

  if (!Number.isSafeInteger(finding.quantity) || finding.quantity <= 0) {
    throw new Error('[RECOUNT_FINDING] quantity must be a positive whole number');
  }

  // RECOUNT-CLAIM-ABANDONED-131: findings enforce claimed_by exactly like
  // recordCount/skipLine, so they share the same reassignment race and the
  // same row-lock fix.
  const task = await trx('inventory_recount_tasks')
    .where({
      shop_id: shopId,
      recount_task_id: recountTaskId,
    })
    .select('status', 'claimed_by')
    .forUpdate()
    .first();

  if (!task) {
    throw new Error(`[RECOUNT_FINDING] Task not found: ${recountTaskId}`);
  }

  if (!['claimed', 'counting'].includes(task.status)) {
    throw new Error(
      `[RECOUNT_FINDING] Task not countable, status: ${task.status}`
    );
  }

  if (task.claimed_by !== reportedBy) {
    throw new Error('[RECOUNT_FINDING] Task claimed by different operator');
  }

  const variant = await trx('variants')
    .where({
      shop_id: shopId,
      lasyncro_variant_id: finding.lasyncroVariantId,
    })
    .select('lasyncro_variant_id')
    .first();

  if (!variant) {
    throw new Error(
      `[RECOUNT_FINDING] Variant not found: ${finding.lasyncroVariantId}`
    );
  }

  const taskLocation = await trx('inventory_recount_lines')
    .where({
      shop_id: shopId,
      recount_task_id: recountTaskId,
      location_code: finding.locationCode,
    })
    .select('recount_line_id')
    .first();

  if (!taskLocation) {
    throw new Error(
      '[RECOUNT_FINDING] location_code must be part of the recount task'
    );
  }

  if (finding.findingType === 'unexpected_item') {
    if (finding.recountLineId) {
      throw new Error(
        '[RECOUNT_FINDING] unexpected_item recount_line_id must be omitted'
      );
    }
  } else {
    if (!finding.recountLineId) {
      throw new Error(
        '[RECOUNT_FINDING] defect finding requires a recount line'
      );
    }

    const line = await trx('inventory_recount_lines')
      .where({
        shop_id: shopId,
        recount_task_id: recountTaskId,
        recount_line_id: finding.recountLineId,
      })
      .select(
        'lasyncro_variant_id',
        'location_code'
      )
      .first();

    if (!line) {
      throw new Error(
        `[RECOUNT_FINDING] Recount line not found: ${finding.recountLineId}`
      );
    }

    if (await trx('inventory_recount_lines')
      .where({
        shop_id: shopId,
        recount_task_id: recountTaskId,
        recount_of_line_id: finding.recountLineId,
      }).first('recount_line_id')) {
      recountRecoveryFailure('RECOUNT_LINE_SUPERSEDED');
    }

    if (
      line.lasyncro_variant_id !== finding.lasyncroVariantId ||
      line.location_code !== finding.locationCode
    ) {
      throw new Error(
        '[RECOUNT_FINDING] defect finding variant and location must be identical to its recount line'
      );
    }
  }

  const inserted = await trx('inventory_recount_findings')
    .insert({
      recount_task_id: recountTaskId,
      recount_line_id: finding.recountLineId ?? null,
      shop_id: shopId,
      client_event_id: finding.clientEventId,
      lasyncro_variant_id: finding.lasyncroVariantId,
      location_code: finding.locationCode,
      finding_type: finding.findingType,
      quantity: finding.quantity,
      notes: normalizedNotes,
      reported_by: reportedBy,
    })
    .onConflict(
      trx.raw(
        '(shop_id, client_event_id) WHERE client_event_id IS NOT NULL'
      )
    )
    .ignore()
    .returning([
      'recount_finding_id',
      'recount_task_id',
      'recount_line_id',
      'lasyncro_variant_id',
      'location_code',
      'finding_type',
      'quantity',
      'notes',
      'reported_by',
      'reported_at',
    ]);

  let created = inserted[0];

  if (!created) {
    created = await trx('inventory_recount_findings')
      .where({
        shop_id: shopId,
        client_event_id: finding.clientEventId,
      })
      .select(
        'recount_finding_id',
        'recount_task_id',
        'recount_line_id',
        'lasyncro_variant_id',
        'location_code',
        'finding_type',
        'quantity',
        'notes',
        'reported_by',
        'reported_at'
      )
      .first();

    if (!created) {
      throw new Error(
        '[RECOUNT_FINDING] idempotent replay could not load persisted finding'
      );
    }

    const samePayload =
      created.recount_task_id === recountTaskId &&
      (created.recount_line_id ?? null) === (finding.recountLineId ?? null) &&
      created.lasyncro_variant_id === finding.lasyncroVariantId &&
      created.location_code === finding.locationCode &&
      created.finding_type === finding.findingType &&
      Number(created.quantity) === finding.quantity &&
      (created.notes ?? null) === normalizedNotes &&
      created.reported_by === reportedBy;

    if (!samePayload) {
      throw new Error(
        '[RECOUNT_FINDING] client_event_id already used for a different finding'
      );
    }

    console.info('[RECOUNT_FINDING_REPLAYED]', {
      recountTaskId,
      recountFindingId: created.recount_finding_id,
      clientEventId: finding.clientEventId,
      shopId,
      reportedBy,
    });

    return created;
  }

  console.info('[RECOUNT_FINDING_RECORDED]', {
    recountTaskId,
    recountFindingId: created.recount_finding_id,
    findingType: created.finding_type,
    shopId,
    reportedBy,
  });

  return created;
}

export async function listRecountFindings(
  trx: Knex.Transaction,
  shopId: number,
  recountTaskId: string
): Promise<Array<Record<string, unknown>>> {
  const task = await trx('inventory_recount_tasks')
    .where({
      shop_id: shopId,
      recount_task_id: recountTaskId,
    })
    .select('recount_task_id')
    .first();

  if (!task) {
    throw new Error(`[RECOUNT_FINDING] Task not found: ${recountTaskId}`);
  }

  return trx('inventory_recount_findings')
    .where({
      shop_id: shopId,
      recount_task_id: recountTaskId,
    })
    .select(
      'recount_finding_id',
      'recount_task_id',
      'recount_line_id',
      'lasyncro_variant_id',
      'location_code',
      'finding_type',
      'quantity',
      'notes',
      'reported_by',
      'reported_at'
    )
    .orderBy('reported_at', 'asc');
}


// Opening Inventory deliberately retains the existing caller/identity contract. It does not run on phones (GH-1392).
async function isOpeningRecount(trx: Knex.Transaction, shopId: number, taskId: string, phone?: PhoneContext): Promise<boolean> {
  const task = await trx('inventory_recount_tasks').where({ shop_id: shopId, recount_task_id: taskId }).first('purpose');
  const opening = task?.purpose === 'opening_inventory';
  if (opening && phone) recountRecoveryFailure('PHONE_TASK_UNSUPPORTED');
  return opening;
}

export async function claimRecountTask(trx: Knex.Transaction, shopId: number, taskId: string, actorId: number, identity?: RecountOperationIdentity, phone?: PhoneContext) {
  if (await isOpeningRecount(trx, shopId, taskId, phone)) return claimRecountTaskMutation(trx, shopId, taskId, actorId);
  const req = recountOperationRequest(taskId, 'claim', identity, {});
  const outcome = await executeRecountOperation(trx, shopId, actorId, req, async () => {
    await claimRecountTaskMutation(trx, shopId, taskId, actorId);
    const task = await trx('inventory_recount_tasks').where({ shop_id: shopId, recount_task_id: taskId }).first('claim_generation');
    return { recount_task_id: taskId, status: 'claimed' as const, claim_generation: task.claim_generation as string };
  });
  return { ...outcome.result, replayed: outcome.replayed };
}

export async function recordCount(trx: Knex.Transaction, params: Parameters<typeof recordCountMutation>[1] & { recovery?: RecountOperationIdentity; correction?: true; phone?: PhoneContext }) {
  // OC-02: opening saved-count corrections share the ordinary correction path
  // (hierarchy -> task lock, claimant/generation validation, immutable lineage,
  // exact receipt replay). Settlement status is enforced inside that path.
  const req = recountOperationRequest(params.recountTaskId, 'count', params.recovery, {
    line_id: params.recountLineId, counted_quantity: params.countedQuantity,
    count_method: params.countMethod, scan_count: params.scanCount ?? null,
    ...(params.correction ? { correction: true } : {}),
  });
  const outcome = await executeRecountOperation(trx, params.shopId, params.countedBy, req, async () => {
    if (await trx('opening_supplement_identity_captures')
      .where({ shop_id: params.shopId, recount_line_id: params.recountLineId })
      .whereNotNull('sealed_at').first('recount_line_id')) {
      throw new OpeningSupplementRefusal(
        'OPENING_COUNT_SEALED', 'this count cannot change after its unit scan was finished');
    }

    if (params.correction) {
      const scope = {
        shop_id: params.shopId,
        recount_task_id: params.recountTaskId,
      };

      const original = await trx('inventory_recount_lines')
        .where({ ...scope, recount_line_id: params.recountLineId })
        .forUpdate().first();

      if (!original?.counted_at || original.skip_reason)
        recountRecoveryFailure('RECOUNT_CORRECTION_NOT_ALLOWED');

      const sets = await taskLineSets(
        trx, params.shopId, params.recountTaskId
      );

      if (sets.superseded.has(params.recountLineId) ||
          sets.escalated.has(params.recountLineId))
        recountRecoveryFailure('RECOUNT_CORRECTION_NOT_ALLOWED');

      const finding = await trx('inventory_recount_findings')
        .where({ ...scope, recount_line_id: params.recountLineId })
        .first();

      if (finding)
        recountRecoveryFailure('RECOUNT_CORRECTION_HAS_FINDINGS');

      const [replacement] = await trx('inventory_recount_lines')
        .insert({
          ...scope,
          lasyncro_variant_id: original.lasyncro_variant_id,
          location_code: original.location_code,
          expected_quantity: original.expected_quantity,
          window_from: original.window_from ?? original.created_at,
          recount_of_line_id: params.recountLineId,
        })
        .returning('recount_line_id');

      await recordCountMutation(trx, {
        ...params,
        recountLineId: replacement.recount_line_id,
      });

      return {
        recount_line_id: params.recountLineId,
        replacement_line_id: replacement.recount_line_id as string,
        recorded: true as const,
      };
    }

    await recordCountMutation(trx, params);
    return { recount_line_id: params.recountLineId, recorded: true as const };
  }, params.phone);
  return outcome.result;
}

export async function skipLine(trx: Knex.Transaction, params: Parameters<typeof skipLineMutation>[1] & { recovery?: RecountOperationIdentity; phone?: PhoneContext }) {
  if (await isOpeningRecount(trx, params.shopId, params.recountTaskId, params.phone)) return skipLineMutation(trx, params);
  const req = recountOperationRequest(params.recountTaskId, 'skip', params.recovery, {
    line_id: params.recountLineId, skip_reason: params.skipReason, notes: params.notes ?? null,
  });
  const outcome = await executeRecountOperation(trx, params.shopId, params.skippedBy, req, async () => {
    await skipLineMutation(trx, params);
    return { recount_line_id: params.recountLineId, skip_reason: params.skipReason };
  }, params.phone);
  return outcome.result;
}

export async function closeCount(trx: Knex.Transaction, shopId: number, taskId: string, actorId: number, identity?: RecountOperationIdentity, phone?: PhoneContext) {
  if (await isOpeningRecount(trx, shopId, taskId, phone)) return { ...await closeCountMutation(trx, shopId, taskId, actorId), replayed: false };
  const req = recountOperationRequest(taskId, 'finish', identity, {});
  // Transaction-local details remain available to settlement/audit, never receipts.
  let details: Pick<Awaited<ReturnType<typeof closeCountMutation>>, 'status' | 'unresolved' | 'skipped' | 'contested'> | undefined;
  const outcome = await executeRecountOperation(trx, shopId, actorId, req, async () => {
    const result = await closeCountMutation(trx, shopId, taskId, actorId);
    details = { status: result.status, unresolved: result.unresolved, skipped: result.skipped, contested: result.contested };
    return recountFinishAcknowledgement();
  }, phone);
  if (outcome.replayed) return { acknowledgement: outcome.result, replayed: true as const };
  return { ...details!, acknowledgement: outcome.result, replayed: false as const };
}

export async function createRecountFinding(trx: Knex.Transaction, params: Parameters<typeof createRecountFindingMutation>[1] & { recovery?: RecountOperationIdentity; phone?: PhoneContext }) {
  if (await isOpeningRecount(trx, params.shopId, params.recountTaskId, params.phone)) return createRecountFindingMutation(trx, params);
  const f = params.finding;
  const req = recountOperationRequest(params.recountTaskId, 'finding', params.recovery, {
    line_id: f.recountLineId ?? null, client_event_id: f.clientEventId,
    lasyncro_variant_id: f.lasyncroVariantId, location_code: f.locationCode,
    finding_type: f.findingType, quantity: f.quantity, notes: f.notes ?? null,
  });
  const outcome = await executeRecountOperation(trx, params.shopId, params.reportedBy, req, () => createRecountFindingMutation(trx, params), params.phone);
  return outcome.result;
}

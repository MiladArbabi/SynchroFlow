import { buildOpeningInventoryPhysicalTarget, resolveOpeningInventoryParticipatingWarehouse } from './openingInventoryPhysicalTarget.service.js';
import { recountRecoveryFailure, executeRecountOperation, recountOperationRequest, recountFinishAcknowledgement, type RecountOperationIdentity } from './recountOperationRecovery.service.js';
import { lockLocationHierarchy } from '../inventory/locationHierarchy.service.js';
import { assertRecountLocationsEligible } from '../inventory/locationLifecycleEligibility.service.js';
import { Knex } from 'knex';
import { v5 as uuidv5 } from 'uuid';
import { writeAuditLog } from '../audit/operatorAudit.service.js';
import { isActionAllowed } from '../permissions/permissionCache.service.js';
import { enqueueShopSnapshotJob } from '../shop-snapshot/enqueueShopSnapshotJob.js';
import { issueReconciledUnits } from './inventoryUnit.service.js';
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
  type LineFacts,
} from './recountCorrectionEligibility.service.js';
import {
  readCorrectionPublicationBaseline,
  registerRecountCorrectionIntent,
} from './shopifyRecountCorrectionSync.service.js';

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
const RECOUNT_NAMESPACE = '7f3c9d21-5b84-4a17-9e62-8d0f1a4b6c35'; // fixed constant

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
    };
  }

  const rows = await dbOrTrx('inventory_recount_tasks')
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
      'claimed_by'
    )
    .orderBy([
      { column: 'warehouse_id', order: 'asc' },
      { column: 'scope_location_code', order: 'asc' },
    ]);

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
    totalBins > 0 && completeBins === totalBins;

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

  const variant = await trx('variants')
    .where({
      shop_id: shopId,
      lasyncro_variant_id: lasyncroVariantId,
    })
    .select('lasyncro_variant_id')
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


export interface CompleteOpeningInventoryBinResult {
  status: 'committed' | 'manual_review';
  movements: number;
  units: number;
  unresolved: number;
  skipped: number;
  contested: number;
  findings: number;
  preexisting_canonical_signals: number;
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
export async function completeOpeningInventoryBin(
  trx: Knex.Transaction,
  shopId: number,
  recountTaskId: string,
  userId: number
): Promise<CompleteOpeningInventoryBinResult> {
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
      'window_delta'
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

  const findingCount = await trx('inventory_recount_findings')
    .where({
      shop_id: shopId,
      recount_task_id: recountTaskId,
    })
    .count<{ count: string }>('* as count')
    .first();

  const findings = Number(findingCount?.count ?? 0);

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
    .select('status', 'claimed_by', 'claim_generation')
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
    .select('recount_task_id', 'purpose')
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
  return trx('inventory_recount_lines as l')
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
    )
    .orderByRaw(`
      COALESCE(lane.position_y, 9999) ASC,
      COALESCE(lane.position_x, 9999) ASC,
      COALESCE(wl.position_x, 9999) ASC,
      COALESCE(wl.position_y, 9999) ASC,
      l.location_code ASC
    `);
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
async function closeCountMutation(
  trx: Knex.Transaction,
  shopId: number,
  recountTaskId: string,
  userId: number
): Promise<{ status: 'committed' | 'manual_review'; unresolved: number; skipped: number; variances: number; contested: number }> {
  const task = await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .select('status', 'claimed_by')
    .forUpdate()
    .first();
  if (!task) throw new Error(`[RECOUNT_CLOSE] Task not found: ${recountTaskId}`);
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
    .select('status')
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
    .select('recount_line_id', 'lasyncro_variant_id', 'location_code', 'expected_quantity', 'counted_quantity',
      'variance', 'variance_reason', 'skip_reason', 'count_method', 'scan_count', 'window_delta', 'window_from',
      'window_computed_at', 'counted_at', 'created_at')
    .forUpdate()
    .first();
  if (!line) throw new Error(`[RECOUNT_REVIEW] Line not found: ${recountLineId}`);

  // RC04-A I2: every review decision serializes on the task row lock above,
  // so an existence check is a sufficient one-escalation-per-line authority.
  const sets = await taskLineSets(trx, shopId, recountTaskId);
  const facts = await lineFacts(trx, shopId, line, sets.superseded, sets.escalated);

  if (decision === 'escalate' && facts.escalated) {
    const existing = sets.escalations.find((e: any) => String(e.source_exception_id) === recountLineId);
    return { replayed: true, problem_task_id: String(existing.problem_task_id) };
  }
  if (decision === 'accept' && !params.varianceReason) {
    throw new Error('[RECOUNT_REVIEW] accept requires a varianceReason — an unexplained correction is not auditable');
  }

  const decided = decideReview(facts, decision);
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
      const representation = classifyRepresentation(await readRepresentationEvidence(trx, shopId, line));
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
      window_from: line.window_from ?? line.created_at,
      recount_of_line_id: recountLineId,
    });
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
): Promise<{ task: any; lines: any[] }> {
  const task = await trx('inventory_recount_tasks')
    .where({ shop_id: shopId, recount_task_id: recountTaskId })
    .first('recount_task_id', 'status', 'purpose', 'scope', 'counted_at', 'committed_at', 'reviewed_by');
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
    .select('recount_line_id', 'status', 'hold_reason');

  const lines: Record<string, unknown>[] = [];
  for (const row of rows) {
    const facts = await lineFacts(trx, shopId, row, sets.superseded, sets.escalated);
    const escalation = sets.escalations.find((e: any) => String(e.source_exception_id) === String(row.recount_line_id));
    const correcting = facts.counted && facts.variance !== 0 && !facts.superseded && !facts.escalated;
    const representation = correcting ? classifyRepresentation(await readRepresentationEvidence(trx, shopId, row)) : null;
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
    });
  }
  return { task, lines };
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
    .select('status')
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

  for (const line of pending) {
    if (await hasCompetingCorrection(trx, shopId, { ...line, window_from: line.window_from ?? line.created_at })) {
      refusals.push({ recount_line_id: line.recount_line_id, code: 'RECOUNT_COMPETING_CORRECTION' });
      continue;
    }
    const representation = classifyRepresentation(await readRepresentationEvidence(trx, shopId, line));
    if (representation.code) {
      refusals.push({ recount_line_id: line.recount_line_id, code: representation.code });
      continue;
    }
    const custody = custodyBlocker(await readCustodyEvidence(trx, shopId, line, sets.lineIds));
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


// Opening Inventory deliberately retains the existing caller/identity contract.
async function isOpeningRecount(trx: Knex.Transaction, shopId: number, taskId: string): Promise<boolean> {
  const task = await trx('inventory_recount_tasks').where({ shop_id: shopId, recount_task_id: taskId }).first('purpose');
  return task?.purpose === 'opening_inventory';
}

export async function claimRecountTask(trx: Knex.Transaction, shopId: number, taskId: string, actorId: number, identity?: RecountOperationIdentity) {
  if (await isOpeningRecount(trx, shopId, taskId)) return claimRecountTaskMutation(trx, shopId, taskId, actorId);
  const req = recountOperationRequest(taskId, 'claim', identity, {});
  const outcome = await executeRecountOperation(trx, shopId, actorId, req, async () => {
    await claimRecountTaskMutation(trx, shopId, taskId, actorId);
    const task = await trx('inventory_recount_tasks').where({ shop_id: shopId, recount_task_id: taskId }).first('claim_generation');
    return { recount_task_id: taskId, status: 'claimed' as const, claim_generation: task.claim_generation as string };
  });
  return { ...outcome.result, replayed: outcome.replayed };
}

export async function recordCount(trx: Knex.Transaction, params: Parameters<typeof recordCountMutation>[1] & { recovery?: RecountOperationIdentity; correction?: true }) {
  // OC-02: opening saved-count corrections share the ordinary correction path
  // (hierarchy -> task lock, claimant/generation validation, immutable lineage,
  // exact receipt replay). Settlement status is enforced inside that path.
  const req = recountOperationRequest(params.recountTaskId, 'count', params.recovery, {
    line_id: params.recountLineId, counted_quantity: params.countedQuantity,
    count_method: params.countMethod, scan_count: params.scanCount ?? null,
    ...(params.correction ? { correction: true } : {}),
  });
  const outcome = await executeRecountOperation(trx, params.shopId, params.countedBy, req, async () => {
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
  });
  return outcome.result;
}

export async function skipLine(trx: Knex.Transaction, params: Parameters<typeof skipLineMutation>[1] & { recovery?: RecountOperationIdentity }) {
  if (await isOpeningRecount(trx, params.shopId, params.recountTaskId)) return skipLineMutation(trx, params);
  const req = recountOperationRequest(params.recountTaskId, 'skip', params.recovery, {
    line_id: params.recountLineId, skip_reason: params.skipReason, notes: params.notes ?? null,
  });
  const outcome = await executeRecountOperation(trx, params.shopId, params.skippedBy, req, async () => {
    await skipLineMutation(trx, params);
    return { recount_line_id: params.recountLineId, skip_reason: params.skipReason };
  });
  return outcome.result;
}

export async function closeCount(trx: Knex.Transaction, shopId: number, taskId: string, actorId: number, identity?: RecountOperationIdentity) {
  if (await isOpeningRecount(trx, shopId, taskId)) return { ...await closeCountMutation(trx, shopId, taskId, actorId), replayed: false };
  const req = recountOperationRequest(taskId, 'finish', identity, {});
  // Transaction-local details remain available to settlement/audit, never receipts.
  let details: Pick<Awaited<ReturnType<typeof closeCountMutation>>, 'status' | 'unresolved' | 'skipped' | 'contested'> | undefined;
  const outcome = await executeRecountOperation(trx, shopId, actorId, req, async () => {
    const result = await closeCountMutation(trx, shopId, taskId, actorId);
    details = { status: result.status, unresolved: result.unresolved, skipped: result.skipped, contested: result.contested };
    return recountFinishAcknowledgement();
  });
  if (outcome.replayed) return { acknowledgement: outcome.result, replayed: true as const };
  return { ...details!, acknowledgement: outcome.result, replayed: false as const };
}

export async function createRecountFinding(trx: Knex.Transaction, params: Parameters<typeof createRecountFindingMutation>[1] & { recovery?: RecountOperationIdentity }) {
  if (await isOpeningRecount(trx, params.shopId, params.recountTaskId)) return createRecountFindingMutation(trx, params);
  const f = params.finding;
  const req = recountOperationRequest(params.recountTaskId, 'finding', params.recovery, {
    line_id: f.recountLineId ?? null, client_event_id: f.clientEventId,
    lasyncro_variant_id: f.lasyncroVariantId, location_code: f.locationCode,
    finding_type: f.findingType, quantity: f.quantity, notes: f.notes ?? null,
  });
  const outcome = await executeRecountOperation(trx, params.shopId, params.reportedBy, req, () => createRecountFindingMutation(trx, params));
  return outcome.result;
}

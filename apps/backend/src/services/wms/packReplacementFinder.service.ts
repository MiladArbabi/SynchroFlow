import type { Knex } from 'knex';

import { resolveBarcode } from './barcodeResolution.service.js';
import { isRootLocation, PICK_DESTINATION_SQL, pickDestinationProblem } from './pickLocationTruth.service.js';
import { discoverPackReplacementCandidates } from './packReplacement.service.js';
import { packExceptionError } from './packExceptionEvidence.service.js';
import { orderReference } from '../orders/orderReference.js';

/**
 * SF-S8-FIND-REPLACEMENT-001 — canonical Replacement Finder support.
 *
 * Owner clarification (S8.1C, narrowed): Find Replacement always serves an
 * EXISTING Pick/Pack order exception. There is no purpose selector, no
 * destination selector, no stock transfer and no generic deduction here.
 * Acquisition itself remains acquirePackReplacement()'s — this module only
 *   - verifies the scanned identity against the affected order line (RC01),
 *   - projects a TASK-SCOPED operational floor for the map (B3),
 *   - derives the one eligible set the map and the list share (RC03),
 *   - resolves a global Free Scan into real open exception contexts (B2).
 *
 * B3 boundary: the task floor is warehouse GEOMETRY only, served under
 * warehouse.operations (Core+) exactly as GH-1222 already classifies
 * /floor-planning/grid. It never carries stock, occupancy or inspection
 * payloads, so it cannot stand in for the Growth+ Inventory Live Map.
 */

// ── RC01 — exact variant identification ──────────────────────────────────────

export type VariantVerification =
  | { ok: true; exact_unit: string | null }
  | { ok: false; reason: 'unresolved' | 'wrong_variant' };

/**
 * The Finder is same-variant only (packReplacement's substitution_allowed is
 * permanently false). A scan that resolves to any other variant is refused
 * here rather than silently widened.
 */
export function verifyScannedVariant(
  resolved: { lasyncro_variant_id: string; resolution_method: string; lasyncro_unit_id?: string } | null,
  lineVariantId: string,
): VariantVerification {
  if (!resolved) return { ok: false, reason: 'unresolved' };
  if (resolved.lasyncro_variant_id !== lineVariantId) return { ok: false, reason: 'wrong_variant' };
  return {
    ok: true,
    exact_unit: resolved.resolution_method === 'unit_barcode' ? resolved.lasyncro_unit_id ?? null : null,
  };
}

// ── B3 — task-scoped operational floor ───────────────────────────────────────

export interface TaskFloorZone {
  location_code: string;
  type: string;
  parent_location_code: string | null;
  barcode: string | null;
  active: boolean;
  children_count: number;
  position_x: number | null;
  position_y: number | null;
  width: number | null;
  depth: number | null;
  orientation: number;
  rack_levels: number | null;
  zone_type: string | null;
  dock_face: string | null;
  last_printed_at: string | null;
  warehouse_name: string | null;
}

/**
 * Allow-list projection: every field IsometricCanvas needs for geometry, and
 * nothing else. Written as an explicit construction (never a spread of the
 * row) so a later column addition cannot leak stock through this surface.
 */
export function projectTaskFloor(rows: readonly Record<string, any>[]): TaskFloorZone[] {
  return rows.map(r => ({
    location_code: String(r.location_code),
    type: String(r.type),
    parent_location_code: r.parent_location_code ?? null,
    barcode: r.barcode ?? null,
    active: r.active === true,
    children_count: Number(r.children_count ?? 0),
    position_x: r.position_x == null ? null : Number(r.position_x),
    position_y: r.position_y == null ? null : Number(r.position_y),
    width: r.width == null ? null : Number(r.width),
    depth: r.depth == null ? null : Number(r.depth),
    orientation: Number(r.orientation ?? 0),
    rack_levels: r.rack_levels == null ? null : Number(r.rack_levels),
    zone_type: r.zone_type ?? null,
    dock_face: r.dock_face ?? null,
    last_printed_at: r.last_printed_at == null ? null : String(r.last_printed_at),
    warehouse_name: r.warehouse_name ?? null,
  }));
}

/** Task floor read. Geometry columns only — the projection is the contract. */
export async function readTaskFloor(trx: Knex.Transaction, shopId: number): Promise<TaskFloorZone[]> {
  const rows = await trx('warehouse_locations as wl')
    .where({ 'wl.shop_id': shopId })
    .leftJoin('warehouses as w', function () {
      this.on('w.root_location_code', 'wl.location_code').andOn('w.shop_id', trx.raw('?', [shopId]));
    })
    .orderBy('wl.location_code', 'asc')
    .select(
      'wl.location_code', 'wl.type', 'wl.parent_location_code', 'wl.barcode', 'wl.active',
      'wl.position_x', 'wl.position_y', 'wl.width', 'wl.depth', 'wl.orientation',
      'wl.rack_levels', 'wl.zone_type', 'wl.dock_face', 'wl.last_printed_at',
      'w.name as warehouse_name',
      trx.raw(
        `(SELECT COUNT(*) FROM warehouse_locations c
           WHERE c.shop_id = ? AND c.parent_location_code = wl.location_code)::integer AS children_count`,
        [shopId],
      ),
    );
  return projectTaskFloor(rows);
}

// ── RC03 — the single eligible set ───────────────────────────────────────────

export interface EligibleSet {
  /** Every discovered location, in discovery order — the map highlights these. */
  codes: string[];
  /** The subset the operator may actually take from. */
  acquirable: string[];
}

/**
 * Map highlight and availability list are derived from ONE set, so a location
 * can never be selectable on one panel and absent from the other.
 */
export function eligibleHighlight(
  candidates: readonly { location_code: string | null; acquirable: boolean }[],
  located: readonly { location_code: string | null; acquirable: boolean }[],
): EligibleSet {
  const codes: string[] = [];
  const acquirable = new Set<string>();
  for (const row of [...candidates, ...located]) {
    const code = row.location_code;
    if (!code) continue;
    if (!codes.includes(code)) codes.push(code);
    if (row.acquirable) acquirable.add(code);
  }
  return { codes, acquirable: codes.filter(c => acquirable.has(c)) };
}

// ── Variant stock, independent of any order exception ───────────────────────

export interface VariantStockRow {
  location_code: string;
  warehouse_id: string | null;
  zone_type: string | null;
  location_type: string;
  location_barcode: string | null;
  available_quantity: number;
  unavailable_quantity: number;
  on_hand_quantity: number;
  reserved_quantity: number;
  acquirable: boolean;
  ineligible_reason: string | null;
  identity: { verification: string; exact_lsu_required: boolean };
}

/**
 * Pure projection of truth rows into the shared Finder row shape. `acquirable`
 * states only whether the LOCATION is a legitimate pick source — it never
 * implies authority to take anything. Authority is the order exception's, and
 * acquirePackReplacement re-checks it under lock.
 */
export function projectVariantStock(
  rows: readonly Record<string, any>[],
  shopId: number,
  labelled: readonly Record<string, any>[] = [],
): VariantStockRow[] {
  const identityAt = (code: string) => {
    const u = labelled.find(l => l.current_location_code === code);
    const exact = Number(u?.labelled ?? 0) > 0;
    return { verification: exact ? 'scan_each_lsu' : 'scan_product_barcode', exact_lsu_required: exact };
  };
  return rows.map(r => {
    const root = isRootLocation(shopId, r.location_code);
    const problem = root ? null : pickDestinationProblem(r);
    const onHand = Number(r.on_hand_quantity ?? 0);
    const available = Number(r.available_quantity ?? 0);
    return {
      location_code: String(r.location_code),
      warehouse_id: r.warehouse_id ?? null,
      zone_type: r.zone_type ?? null,
      location_type: String(r.type),
      location_barcode: r.barcode ?? null,
      available_quantity: available,
      // Everything physically present but not free to take (reserved or committed).
      unavailable_quantity: Math.max(0, onHand - available),
      on_hand_quantity: onHand,
      reserved_quantity: Number(r.reserved_quantity ?? 0),
      acquirable: !root && !problem,
      ineligible_reason: root ? 'unstowed_root_stock_requires_stow' : problem,
      identity: identityAt(String(r.location_code)),
    };
  });
}

/**
 * All physical stock for one variant, with its locations. Deliberately NOT
 * scoped to an order exception: the global Finder answers "where is this
 * item?" even when nothing is outstanding. Read-only.
 */
export async function readVariantStock(
  trx: Knex.Transaction, shopId: number, variantId: string,
): Promise<VariantStockRow[]> {
  const rows = await trx('inventory_truth as it')
    .join('warehouse_locations as wl', function () {
      this.on('wl.location_code', '=', 'it.location_code').andOn('wl.shop_id', '=', 'it.shop_id');
    })
    .where({ 'it.shop_id': shopId, 'it.lasyncro_variant_id': variantId })
    .where('it.on_hand_quantity', '>', 0)
    .where(function () {
      this.whereRaw(PICK_DESTINATION_SQL).orWhere('wl.type', 'warehouse');
    })
    .orderBy([{ column: 'it.available_quantity', order: 'desc' }, { column: 'it.location_code' }])
    .select(
      'it.location_code', 'it.available_quantity', 'it.on_hand_quantity', 'it.reserved_quantity',
      'wl.type', 'wl.zone_type', 'wl.active', 'wl.warehouse_id', 'wl.parent_location_code', 'wl.barcode',
    );

  const codes = rows.map(r => r.location_code);
  const labelled = codes.length
    ? await trx('inventory_units')
        .where({ shop_id: shopId, lasyncro_variant_id: variantId, status: 'stowed' })
        .whereIn('current_location_code', codes)
        .whereNull('held_placed_at')
        .groupBy('current_location_code')
        .select('current_location_code',
          trx.raw('COUNT(*) FILTER (WHERE label_printed_at IS NOT NULL)::int AS labelled'))
    : [];

  return projectVariantStock(rows, shopId, labelled);
}

// ── B2 — global Free Scan resolves to an existing exception context ──────────

export interface ReplacementContext {
  batch_id: string;
  order_id: string;
  line_id: string;
  cycle_id: string;
  order_name: string | null;
  exception_type: string;
  outstanding: number;
}

const ACTIVE_BATCH = ['pick_complete', 'packing'];

/**
 * Pure eligibility: only a pending decision request, on an active batch, with
 * work still outstanding, for exactly the scanned variant, is a context the
 * operator may enter. Nothing here authorizes a write — acquirePackReplacement
 * re-validates every one of these facts under lock.
 */
export function selectReplacementContexts(
  rows: readonly Record<string, any>[],
  variantId: string,
): ReplacementContext[] {
  return rows
    .filter(r =>
      r.lasyncro_variant_id === variantId &&
      r.status === 'pending' &&
      ACTIVE_BATCH.includes(String(r.batch_status)) &&
      Number(r.outstanding) > 0)
    .map(r => ({
      batch_id: String(r.pick_batch_id),
      order_id: String(r.lasyncro_order_id),
      line_id: String(r.lasyncro_line_item_id),
      cycle_id: String(r.exception_cycle_id),
      order_name: r.order_name ?? null,
      exception_type: String(r.exception_type),
      outstanding: Number(r.outstanding),
    }));
}

/**
 * Read-only global discovery: scan → variant → the operator's open exception
 * contexts for it. Tenant-scoped; the caller holds Problem Center authority.
 *
 * `outstanding` is NOT re-derived here. Each candidate context is measured by
 * the certified engine (discoverPackReplacementCandidates), so the picker can
 * never advertise work that the acquisition writer would then refuse.
 */
export async function discoverReplacementContexts(
  trx: Knex.Transaction, shopId: number, scan: string,
) {
  const value = scan.trim();
  if (!value) throw packExceptionError('PACK_REPLACEMENT_SCAN_REQUIRED');

  const resolved = await resolveBarcode(trx, shopId, value);
  if (!resolved) {
    return {
      scan: value, product: null, exact_unit: null as string | null,
      contexts: [] as ReplacementContext[], stock: [] as VariantStockRow[],
      floor: [] as TaskFloorZone[], eligible: { codes: [], acquirable: [] } as EligibleSet,
      reason: 'unresolved' as const,
    };
  }
  const variantId = resolved.lasyncro_variant_id;

  const variant = await trx('variants').where({ shop_id: shopId, lasyncro_variant_id: variantId })
    .first('title', 'sku', 'barcode', 'image_url');
  const product = {
    variant_id: variantId, title: variant?.title ?? null, sku: variant?.sku ?? null,
    barcode: variant?.barcode ?? null, image_url: variant?.image_url ?? null,
  };
  const exactUnit = resolved.resolution_method === 'unit_barcode' ? resolved.lasyncro_unit_id ?? null : null;

  // Candidate contexts: a pending decision request on an active batch whose
  // affected line is exactly the scanned variant.
  const rows = await trx('pack_decision_requests as dr')
    .join('pick_batches as pb', function () {
      this.on('pb.pick_batch_id', 'dr.pick_batch_id').andOn('pb.shop_id', 'dr.shop_id');
    })
    .join('order_line_items as oli', function () {
      this.on('oli.lasyncro_line_item_id', 'dr.lasyncro_line_item_id')
        .andOn('oli.lasyncro_order_id', 'dr.lasyncro_order_id');
    })
    .join('orders as o', function () {
      this.on('o.lasyncro_order_id', 'dr.lasyncro_order_id').andOn('o.shop_id', 'dr.shop_id');
    })
    // The merchant-facing order number lives on the identity map, not on
    // orders — same leftJoin the Pack cycle projection uses.
    .leftJoin('external_order_identity_map as eim', 'eim.lasyncro_order_id', 'dr.lasyncro_order_id')
    .where({ 'dr.shop_id': shopId, 'dr.status': 'pending' })
    .where('oli.lasyncro_variant_id', variantId)
    .orderBy(['dr.lasyncro_order_id', 'dr.lasyncro_line_item_id'])
    .select(
      'dr.pick_batch_id', 'dr.lasyncro_order_id', 'dr.lasyncro_line_item_id',
      'dr.exception_cycle_id', 'dr.status', 'dr.exception_type',
      'oli.lasyncro_variant_id', 'pb.status as batch_status',
      'eim.external_order_id', 'eim.external_order_name',
    );

  // Authoritative outstanding, per context, from the certified read-only engine.
  const measured: Record<string, any>[] = [];
  for (const r of rows) {
    let outstanding = 0;
    try {
      const d = await discoverPackReplacementCandidates(trx, {
        shopId,
        batchId: String(r.pick_batch_id),
        orderId: String(r.lasyncro_order_id),
        lineId: String(r.lasyncro_line_item_id),
      });
      // A cycle that has moved on is not this context any more.
      if (d.exception_cycle_id !== r.exception_cycle_id) continue;
      outstanding = Number(d.outstanding_quantity);
    } catch {
      continue; // scope no longer valid — never surfaced as actionable
    }
    measured.push({
      ...r,
      outstanding,
      order_name: orderReference(r.external_order_name, r.external_order_id, String(r.lasyncro_order_id)),
    });
  }

  const contexts = selectReplacementContexts(measured, variantId);

  // Discovery is independent of the exception list: the stock and its map are
  // returned even with zero outstanding exceptions. Only Take item is gated,
  // and that lives behind the order exception's own acquisition authority.
  const stock = await readVariantStock(trx, shopId, variantId);
  const floor = await readTaskFloor(trx, shopId);
  const eligible = eligibleHighlight(stock, []);

  return {
    scan: value, product, exact_unit: exactUnit, contexts, stock, floor, eligible,
    reason: contexts.length
      ? ('ok' as const)
      : stock.length ? ('no_open_exception' as const) : ('no_stock' as const),
  };
}

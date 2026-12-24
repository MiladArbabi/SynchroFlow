// apps/backend/src/services/wms/packCycleProjection.service.ts
import type { Knex } from 'knex';

/**
 * SF-PACK-PROBLEM-CENTER-UNIFICATION-001 (S1) — read-only Problem Center
 * projection of outstanding Pack exception cycles.
 *
 * One entry per ACTIVE cycle: the order's pending pack_decision_requests whose
 * exception_cycle_id is the order's current pack_verification_epoch (the same
 * definition the certified ownership guard uses). Every field is read from
 * persisted rows; nothing here decides eligibility — Resolve / Confirm and the
 * Replacement Finder re-prove scope and authority under their own locks.
 *
 * Identity contract:
 *  - exception_cycle_id            canonical queue identity
 *  - claimed_problem_task_ids      problem_center_tasks whose source Pick
 *                                  exception belongs to the cycle (matched the
 *                                  way packAtomicResolution matches them)
 *  - lines[].source_exception_ids  the cycle's sources per affected line
 *  - outbound_registrations[].lasyncro_line_item_id  from the registration receipt
 *  - lines[].defect_units          the exact LSUs reported defective (evidence rows)
 *  - lines[].replacement_required  Σ open source deficit (defect = 1 unit,
 *                                  missing = required − found), as packReplacement
 *  - lines[].replacement_acquired  Σ committed acquisitions for this cycle + line
 *
 * Takes no locks and writes nothing. Caller supplies the tenant transaction.
 */

const DEFECT_TYPES = ['product_defect', 'packaging_defect'];

export interface PackCycleProjectionLine {
  lasyncro_line_item_id: string;
  exception_type: string;
  product_title: string | null;
  variant_title: string | null;
  sku: string | null;
  quantity: number;
  source_exception_ids: string[];
  problem_task_ids: string[];
  defect_units: string[];
  replacement_required: number;
  replacement_acquired: number;
}

export interface PackCycleProjection {
  lasyncro_order_id: string;
  external_order_id: string | null;
  external_order_name: string | null;
  pick_batch_id: string;
  exception_cycle_id: string;
  raised_at: string;
  cancelled: boolean;
  claimed_problem_task_ids: string[];
  outbound_registrations: { registration_id: string; lasyncro_unit_id: string; problem_bin_location: string; lasyncro_line_item_id: string | null }[];
  recount_candidates: { source_exception_id: string; recount_line_id: string; recount_task_id: string; location_code: string; variance: number; counted_at: string }[];
  lines: PackCycleProjectionLine[];
}

const sourceDeficit = (s: { exception_type: string; quantity_required: unknown; quantity_found: unknown }) =>
  DEFECT_TYPES.includes(s.exception_type) ? 1 : Math.max(0, Number(s.quantity_required) - Number(s.quantity_found));

export async function readPackCycleProjection(trx: Knex.Transaction, shopId: number): Promise<PackCycleProjection[]> {
  const packRows = await trx('pack_decision_requests as pdr')
    .join('order_warehouse_status as ows', 'ows.lasyncro_order_id', 'pdr.lasyncro_order_id')
    .leftJoin('external_order_identity_map as eim', 'eim.lasyncro_order_id', 'pdr.lasyncro_order_id')
    .leftJoin('order_line_items as oli', 'oli.lasyncro_line_item_id', 'pdr.lasyncro_line_item_id')
    // Catalog identity, tenant-scoped: the authoritative product name and SKU.
    .leftJoin('variants as v', function joinVariant() {
      this.on('v.lasyncro_variant_id', '=', 'oli.lasyncro_variant_id').andOn('v.shop_id', '=', 'pdr.shop_id');
    })
    .leftJoin('products as p', function joinProduct() {
      this.on('p.lasyncro_product_id', '=', 'v.lasyncro_product_id').andOn('p.shop_id', '=', 'pdr.shop_id');
    })
    .where({ 'pdr.shop_id': shopId, 'pdr.status': 'pending' })
    .whereNotNull('pdr.exception_cycle_id')
    .whereRaw('ows.pack_verification_epoch = pdr.exception_cycle_id')
    .orderBy('pdr.raised_at', 'asc')
    .select('pdr.lasyncro_order_id', 'pdr.pick_batch_id', 'pdr.exception_cycle_id', 'pdr.lasyncro_line_item_id',
      'pdr.exception_type', 'pdr.source_exception_ids', 'pdr.raised_at', 'ows.status as warehouse_status',
      'eim.external_order_id', 'eim.external_order_name',
      // Catalog product title first; the order line's own title only when the catalog has none.
      trx.raw('COALESCE(p.title, oli.title) AS product_title'),
      'v.title as variant_title',
      trx.raw('COALESCE(v.sku, oli.sku) AS sku'),
      'oli.quantity');

  const cycles: PackCycleProjection[] = [];
  for (const r of packRows) {
    let c = cycles.find((x) => x.exception_cycle_id === r.exception_cycle_id);
    if (!c) {
      c = { lasyncro_order_id: r.lasyncro_order_id, external_order_id: r.external_order_id ?? null, external_order_name: r.external_order_name ?? null,
        pick_batch_id: r.pick_batch_id, exception_cycle_id: r.exception_cycle_id, raised_at: r.raised_at,
        cancelled: r.warehouse_status === 'cancelled', claimed_problem_task_ids: [], outbound_registrations: [],
        recount_candidates: [], lines: [] };
      cycles.push(c);
    }
    let line = c.lines.find((l) => l.lasyncro_line_item_id === r.lasyncro_line_item_id);
    if (!line) {
      line = { lasyncro_line_item_id: r.lasyncro_line_item_id, exception_type: r.exception_type,
        product_title: r.product_title ?? null, variant_title: r.variant_title ?? null, sku: r.sku ?? null,
        quantity: Number(r.quantity ?? 0), source_exception_ids: [], problem_task_ids: [], defect_units: [],
        replacement_required: 0, replacement_acquired: 0 };
      c.lines.push(line);
    }
    for (const id of (r.source_exception_ids ?? []) as string[]) {
      if (!line.source_exception_ids.includes(id)) line.source_exception_ids.push(id);
    }
  }

  for (const cycle of cycles) {
    const sources = cycle.lines.flatMap((l) => l.source_exception_ids);
    const lineOf = (sourceId: string) => cycle.lines.find((l) => l.source_exception_ids.includes(sourceId));

    if (sources.length > 0) {
      // Claimed tasks: matched exactly as packAtomicResolution locks them.
      const tasks = await trx('problem_center_tasks')
        .where({ shop_id: shopId })
        .whereIn('source', ['pick', 'pack'])
        .andWhere((q) => q.whereIn('source_pick_exception_id', sources).orWhereIn('source_exception_id', sources))
        .orderBy('problem_task_id')
        .select('problem_task_id', 'source_pick_exception_id', 'source_exception_id');
      for (const t of tasks) {
        cycle.claimed_problem_task_ids.push(t.problem_task_id);
        const l = lineOf(t.source_pick_exception_id ?? t.source_exception_id);
        if (l && !l.problem_task_ids.includes(t.problem_task_id)) l.problem_task_ids.push(t.problem_task_id);
      }

      const open = await trx('pick_exceptions')
        .where({ shop_id: shopId, resolved: false })
        .whereIn('pick_exception_id', sources)
        .select('pick_exception_id', 'exception_type', 'quantity_required', 'quantity_found');
      for (const s of open) {
        const l = lineOf(s.pick_exception_id);
        if (l) l.replacement_required += sourceDeficit(s);
      }

      const defects = await trx('pack_defect_unit_evidence')
        .where({ shop_id: shopId, cycle_id: cycle.exception_cycle_id })
        .whereIn('source_exception_id', sources)
        .orderBy('lasyncro_unit_id')
        .select('source_exception_id', 'lasyncro_unit_id');
      for (const d of defects) {
        const l = lineOf(d.source_exception_id);
        if (l && !l.defect_units.includes(d.lasyncro_unit_id)) l.defect_units.push(d.lasyncro_unit_id);
      }
    }

    const acquired = await trx('pack_replacement_acquisitions')
      .where({ shop_id: shopId, lasyncro_order_id: cycle.lasyncro_order_id, cycle_id: cycle.exception_cycle_id })
      .groupBy('lasyncro_line_item_id')
      .select('lasyncro_line_item_id', trx.raw('COALESCE(SUM(quantity), 0)::int AS quantity'));
    for (const a of acquired) {
      const l = cycle.lines.find((x) => x.lasyncro_line_item_id === a.lasyncro_line_item_id);
      if (l) l.replacement_acquired = Number(a.quantity);
    }

    // Existing recovery endpoints need persisted identities, never client guesses.
    cycle.outbound_registrations = await trx('problem_bin_registration_operations as r')
      .where({ 'r.shop_id': shopId })
      .whereRaw("r.result->>'custody_basis' = 'outbound'")
      .whereRaw("r.result->>'order_id' = ?", [cycle.lasyncro_order_id])
      .whereRaw("r.result->>'exception_cycle_id' = ?", [cycle.exception_cycle_id])
      .whereNotExists(trx('problem_bin_registration_resolutions as z').select(trx.raw('1'))
        .whereRaw('z.shop_id = r.shop_id AND z.registration_id = r.operation_id'))
      .orderBy('r.operation_id')
      .select('r.operation_id as registration_id', 'r.lasyncro_unit_id',
        trx.raw("r.result->>'problem_bin_location' as problem_bin_location"),
        trx.raw("r.result->>'line_item_id' as lasyncro_line_item_id"));

    cycle.recount_candidates = sources.length === 0 ? [] : await trx('pick_exceptions as pe')
      .join('pick_reservation_allocations as a', function () {
        this.on('a.shop_id', 'pe.shop_id').andOn('a.allocation_id', 'pe.reservation_allocation_id');
      })
      .join('inventory_recount_lines as l', function () {
        this.on('l.shop_id', 'a.shop_id').andOn('l.lasyncro_variant_id', 'a.lasyncro_variant_id').andOn('l.location_code', 'a.location_code');
      })
      .join('inventory_recount_tasks as t', function () {
        this.on('t.shop_id', 'l.shop_id').andOn('t.recount_task_id', 'l.recount_task_id');
      })
      .where({ 'pe.shop_id': shopId, 'pe.resolved': false, 'l.variance_reason': 'shrinkage' })
      .whereIn('pe.pick_exception_id', sources).whereIn('t.status', ['manual_review', 'committed'])
      .whereNotNull('t.reviewed_by').whereNotNull('l.counted_at')
      .whereRaw('l.counted_at >= pe.raised_at')
      .select('pe.pick_exception_id as source_exception_id', 'l.recount_line_id', 'l.recount_task_id',
        'l.location_code', 'l.variance', 'l.counted_at');
  }
  return cycles;
}

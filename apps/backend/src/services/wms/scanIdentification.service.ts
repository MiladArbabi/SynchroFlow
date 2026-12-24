// apps/backend/src/services/wms/scanIdentification.service.ts
//
// SF-INTEGRATION-SCAN-INFO-UNIFICATION — the ONE barcode identification
// capability behind GET /wms/scan-info and POST /wms/scan/resolve.
//
// - Read only: every function takes the caller's (readOnly) transaction and
//   only SELECTs. No inventory, unit, task or workflow writes.
// - Tenant scoped: every query is constrained by shop_id.
// - No sensitive financial fields (no unit_cost, margin or valuation).
// - Each namespace is matched by exactly one function here. The legacy
//   resolver keeps its historical precedence by choosing from these matches;
//   it never re-implements a lookup.
import type { Knex } from 'knex';
import type { Request } from 'express';
import { isActionAllowed } from '../permissions/permissionCache.service.js';
import { resolveUnitBarcode } from './inventoryUnit.service.js';
import { getOrderPackEligibility } from './packEligibility.service.js';
import { presentTotal } from '../shopify/shopifyOrderFinancials.service.js';

export type StockState = 'positive' | 'confirmed_zero' | 'unknown' | 'inconsistent';
export interface StockRow { location_code: string; quantity: number; state: StockState }
export interface Stock { state: StockState; quantity: number | null; locations: StockRow[] }
export interface ScanProduct {
  variant_id: string; product_name: string | null; variant: string | null;
  image_url: string | null; sku: string | null; barcode: string | null;
}
export type ScanUnitAction =
  | { type: 'stow'; task_id: string }
  | { type: 'pack'; batch_id: string; order_id: string };
export interface ScanUnitIdentity { identity: string; status: string; location_code: string | null }
export interface ScanUnitDetail extends ScanUnitIdentity {
  receive: { receive_job_id: string; status: string } | null;
  order: { lasyncro_order_id: string; external_order_id: string | null; external_order_name: string | null; pick_batch_id: string } | null;
}
export interface ScanOrderMatch {
  lasyncro_order_id: string; external_order_id: string | null; external_order_name: string | null;
  via: 'invoice' | 'external_order'; wms_barcode: string | null;
}
export type ScanMatch =
  | ({ kind: 'product' } & ScanProduct & { stock: Stock })
  | ({ kind: 'lsu' } & ScanProduct & { lsu: ScanUnitIdentity | ScanUnitDetail; action?: ScanUnitAction | null })
  | { kind: 'location'; location_code: string; contents: Array<ScanProduct & { stock: Stock }> }
  | ({ kind: 'order' } & ScanOrderMatch & { fulfillment_status: string | null });
export interface ScanIdentification { status: 'found' | 'ambiguous' | 'not_found'; matches: ScanMatch[] }

// Explicit projection only. No paid resolver, representative unit or inventory writer.
export function scanProducts(trx: Knex.Transaction, shopId: number) {
  return trx('variants as v').join('products as p', function () {
    this.on('p.lasyncro_product_id', '=', 'v.lasyncro_product_id').andOn('p.shop_id', '=', 'v.shop_id');
  }).where({ 'v.shop_id': shopId, 'p.shop_id': shopId }).select(
    'v.lasyncro_variant_id as variant_id', 'p.title as product_name', 'v.title as variant',
    'v.image_url', 'v.sku', trx.raw('COALESCE(v.barcode, v.lasyncro_barcode) AS barcode'),
  );
}

export async function ledgerStock(trx: Knex.Transaction, shopId: number, variantId: string, locationCode?: string): Promise<Stock> {
  const query = trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: variantId });
  if (locationCode !== undefined) query.where({ location_code: locationCode });
  const rows = await query.select('location_code', 'on_hand_quantity').orderBy('location_code');
  const locations: StockRow[] = [];
  for (const row of rows) {
    const quantity = Number(row.on_hand_quantity);
    let state: StockState = !Number.isSafeInteger(quantity) || quantity < 0 ? 'inconsistent' : quantity > 0 ? 'positive' : 'unknown';
    if (quantity === 0) {
      // Rebuild can synthesize zero without physical evidence. Confirm zero only
      // against the physical ledger predicates used by rebuildInventoryProjection.
      // This is a private certainty check, never movement-history disclosure.
      const evidence = await trx('inventory_movements')
        .where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: row.location_code })
        .where(function () {
          this.whereIn('movement_type', ['inbound_purchase', 'refund_return', 'manual_adjustment',
            'opening_balance', 'opening_inventory_reconcile', 'location_transfer',
            'pick_removal', 'fulfillment_removal', 'damage', 'shrinkage'])
            .orWhere(function () { this.where({ movement_type: 'sale', triggered_by: 'pick_scan' }); })
            .orWhere(function () {
              this.where('movement_type', 'reconciliation_correction')
                .whereRaw("COALESCE(reference_type, '') <> 'canonical_repair'")
                .whereRaw("NOT (COALESCE(triggered_by, '') = 'inv_sale_backfill_01' AND reference_type = 'inventory_movement')");
            });
        }).count('* as count').sum('quantity_delta as quantity').first();
      if (Number(evidence?.count) > 0) state = Number(evidence?.quantity) === 0 ? 'confirmed_zero' : 'inconsistent';
    }
    locations.push({ location_code: row.location_code, quantity, state });
  }
  const state: StockState = locations.some(r => r.state === 'inconsistent') ? 'inconsistent'
    : locations.length === 0 || locations.some(r => r.state === 'unknown') ? 'unknown'
      : locations.some(r => r.quantity > 0) ? 'positive' : 'confirmed_zero';
  return { state, quantity: state === 'unknown' ? null : locations.reduce((sum, r) => sum + r.quantity, 0), locations };
}

/**
 * Product namespaces, kept separate so the legacy resolver can apply its
 * historical precedence (external identity map, then LaSyncro print job)
 * while Scan Info enumerates every namespace.
 */
export async function matchProductNamespaces(trx: Knex.Transaction, shopId: number, scan: string) {
  const [externalMap, printJob, catalog] = await Promise.all([
    trx('external_product_identity_map').where({ shop_id: shopId })
      .where(function () { this.where('barcode', scan).orWhere('external_sku', scan); })
      .whereNotNull('lasyncro_variant_id').distinct('lasyncro_variant_id').orderBy('lasyncro_variant_id'),
    trx('barcode_print_jobs').where({ shop_id: shopId, barcode_value: scan })
      .whereNot('label_type', 'invoice').whereNotNull('lasyncro_variant_id')
      .distinct('lasyncro_variant_id').orderBy('lasyncro_variant_id'),
    trx('variants').where({ shop_id: shopId })
      .where(function () { this.where('barcode', scan).orWhere('sku', scan).orWhere('lasyncro_barcode', scan); })
      .distinct('lasyncro_variant_id').orderBy('lasyncro_variant_id'),
  ]);
  const ids = (rows: Array<{ lasyncro_variant_id: string }>) => rows.map(r => r.lasyncro_variant_id);
  return { externalMap: ids(externalMap), printJob: ids(printJob), catalog: ids(catalog) };
}

/** Shopify's default names start with '#', which a merchant may or may not type. */
const orderNameForms = (scan: string) => [scan, scan.startsWith('#') ? scan.slice(1) : `#${scan}`];

/** Invoice (LSO wms_barcode), external order id and order name namespaces. */
export async function matchOrders(trx: Knex.Transaction, shopId: number, scan: string): Promise<ScanOrderMatch[]> {
  const base = () => trx('orders as o')
    .leftJoin('external_order_identity_map as eim', function () {
      this.on('eim.lasyncro_order_id', '=', 'o.lasyncro_order_id').andOn('eim.shop_id', '=', 'o.shop_id');
    })
    .where('o.shop_id', shopId)
    .select('o.lasyncro_order_id', 'eim.external_order_id', 'eim.external_order_name', 'o.wms_barcode')
    .orderBy('o.lasyncro_order_id');
  const [invoice, external] = await Promise.all([
    base().where('o.wms_barcode', scan),
    base().where(function () {
      this.where('eim.external_order_id', scan).orWhereIn('eim.external_order_name', orderNameForms(scan));
    }),
  ]);
  const seen = new Set<string>();
  const out: ScanOrderMatch[] = [];
  for (const [via, rows] of [['invoice', invoice], ['external_order', external]] as const) {
    for (const r of rows) {
      if (seen.has(r.lasyncro_order_id)) continue;
      seen.add(r.lasyncro_order_id);
      out.push({ lasyncro_order_id: r.lasyncro_order_id, external_order_id: r.external_order_id ?? null, external_order_name: r.external_order_name ?? null, via, wms_barcode: r.wms_barcode ?? null });
    }
  }
  return out;
}

/** Location code or barcode, enumerated so ambiguous locations coexist with other candidates. */
export async function matchLocations(trx: Knex.Transaction, shopId: number, scan: string): Promise<string[]> {
  const rows = await trx('warehouse_locations').where({ shop_id: shopId })
    .where(function () { this.where('location_code', scan).orWhere('barcode', scan); })
    .select('location_code').orderBy('location_code');
  return rows.map((r: { location_code: string }) => r.location_code);
}

type UnitRow = NonNullable<Awaited<ReturnType<typeof resolveUnitBarcode>>>;

/**
 * Exact physical-unit detail: identity, status, recorded location, Receive
 * custody and the single associated order. When `user` is given, the one
 * workflow action the user is authorized for is computed (never executed).
 */
export async function describeUnit(
  trx: Knex.Transaction, shopId: number, unit: UnitRow, user?: NonNullable<Request['user']>,
): Promise<ScanUnitDetail & { action: ScanUnitAction | null }> {
  const roles = user?.roles ?? [];
  const userId = Number(user?.userId);
  const allowed = async (action: string) => {
    if (!user) return false;
    for (const role of roles) if (await isActionAllowed(shopId, action, role)) return true;
    return false;
  };
  let action: ScanUnitAction | null = null;
  let receive: { receive_job_id: string; status: string; inspection_complete: boolean } | null = null;
  let order: ScanUnitDetail['order'] = null;

  if (unit.receive_job_line_id && ['received', 'held'].includes(unit.status)) {
    receive = await trx('receive_job_lines as rjl')
      .join('receive_jobs as rj', function () {
        this.on('rj.receive_job_id', '=', 'rjl.receive_job_id').andOn('rj.shop_id', '=', 'rjl.shop_id');
      })
      .where({ 'rjl.shop_id': shopId, 'rjl.receive_job_line_id': unit.receive_job_line_id,
        'rjl.lasyncro_variant_id': unit.lasyncro_variant_id })
      .first('rj.receive_job_id', 'rj.status', 'rjl.inspection_complete') ?? null;

    if (user && unit.status === 'received' && receive?.inspection_complete && Number.isSafeInteger(userId) && userId > 0) {
      const tasks = await trx('stow_tasks')
        .where({ shop_id: shopId, receive_job_line_id: unit.receive_job_line_id,
          lasyncro_variant_id: unit.lasyncro_variant_id, trigger: 'inbound_stock' })
        .whereIn('status', ['pending', 'in_progress'])
        .whereRaw('quantity > quantity_placed + quantity_excepted')
        .select('stow_task_id', 'status', 'assigned_operator_id', 'claimed_by').limit(2);
      const task = tasks.length === 1 ? tasks[0] : null;
      const owned = task?.status === 'in_progress' && Number(task.claimed_by) === userId;
      const claimable = task?.status === 'pending' && task.claimed_by == null &&
        (task.assigned_operator_id == null || Number(task.assigned_operator_id) === userId);
      if (task && (owned || (claimable && await allowed('wms:stow:claim'))) && await allowed('wms:stow:confirm')) {
        action = { type: 'stow', task_id: task.stow_task_id };
      }
    }
  }

  if (['picked', 'packed', 'shipped'].includes(unit.status)) {
    const pickCustody = (table: 'pick_scan_unit_lineage' | 'pick_scan_unit_settlement') => trx(`${table} as u`)
      .join('pick_scan_log as psl', function () {
        this.on('psl.scan_id', '=', 'u.scan_id').andOn('psl.shop_id', '=', 'u.shop_id');
      })
      .where({ 'u.shop_id': shopId, 'u.lasyncro_unit_id': unit.lasyncro_unit_id,
        'psl.lasyncro_variant_id': unit.lasyncro_variant_id, 'psl.status': 'confirmed' })
      .distinct('psl.lasyncro_line_item_id', 'psl.pick_batch_id').limit(2);
    const [exact, settled, replacements] = await Promise.all([
      pickCustody('pick_scan_unit_lineage'),
      pickCustody('pick_scan_unit_settlement').whereNull('u.released_at'),
      trx('pack_replacement_acquisition_units as au')
          .join('pack_replacement_acquisitions as a', function () {
            this.on('a.shop_id', '=', 'au.shop_id').andOn('a.operation_id', '=', 'au.operation_id');
          })
          .where({ 'au.shop_id': shopId, 'au.lasyncro_unit_id': unit.lasyncro_unit_id,
            'a.lasyncro_variant_id': unit.lasyncro_variant_id })
          .distinct('a.lasyncro_line_item_id', 'a.pick_batch_id').limit(2),
    ]);
    const custody = new Map([...exact, ...settled, ...replacements].map((row) =>
      [JSON.stringify([row.pick_batch_id, row.lasyncro_line_item_id]), row]));
    if (custody.size === 1) {
      const [link] = custody.values();
      const context = await trx('order_line_items as oli')
        .join('orders as o', 'o.lasyncro_order_id', 'oli.lasyncro_order_id')
        .join('pick_batch_orders as pbo', function () {
          this.on('pbo.lasyncro_order_id', '=', 'o.lasyncro_order_id').andOn('pbo.shop_id', '=', 'o.shop_id');
        })
        .join('pick_batches as pb', function () {
          this.on('pb.pick_batch_id', '=', 'pbo.pick_batch_id').andOn('pb.shop_id', '=', 'pbo.shop_id');
        })
        .leftJoin('external_order_identity_map as eim', function () {
          this.on('eim.lasyncro_order_id', '=', 'o.lasyncro_order_id').andOn('eim.shop_id', '=', 'o.shop_id');
        })
        .leftJoin('order_warehouse_status as ows', 'ows.lasyncro_order_id', 'o.lasyncro_order_id')
        .leftJoin('order_fulfillment_status as ofs', 'ofs.lasyncro_order_id', 'o.lasyncro_order_id')
        .where({ 'o.shop_id': shopId, 'oli.lasyncro_line_item_id': link.lasyncro_line_item_id,
          'oli.lasyncro_variant_id': unit.lasyncro_variant_id, 'pb.pick_batch_id': link.pick_batch_id })
        .first('o.lasyncro_order_id', 'eim.external_order_id', 'eim.external_order_name', 'pb.pick_batch_id', 'pb.status as batch_status',
          'pb.packed_by', 'ows.status as warehouse_status', 'ofs.status as fulfillment_status');

      if (context) {
        const { lasyncro_order_id, external_order_id, pick_batch_id } = context;
        order = { lasyncro_order_id, external_order_id: external_order_id ?? null, external_order_name: context.external_order_name ?? null, pick_batch_id };
        if (user && unit.status === 'picked' && userId > 0 && ['pick_complete', 'packing'].includes(context.batch_status) &&
            ['picked', 'packing'].includes(context.warehouse_status) && context.fulfillment_status !== 'cancelled' &&
            await allowed('wms:pack:scan')) {
          const sessions = trx('pack_order_sessions').where({ shop_id: shopId, pick_batch_id });
          const [active, hasOrderSessions, eligibility] = await Promise.all([
            sessions.clone().where({ lasyncro_order_id, status: 'active' }).first('operator_id'),
            sessions.clone().first('id'),
            getOrderPackEligibility(trx, { shopId, pickBatchId: pick_batch_id, lasyncroOrderId: lasyncro_order_id }),
          ]);
          const holder = active?.operator_id ?? (!hasOrderSessions && context.batch_status === 'packing' ? context.packed_by : null);
          const line = eligibility?.lines.find((entry) => entry.lasyncroLineItemId === link.lasyncro_line_item_id);
          if ((holder == null || Number(holder) === userId) && eligibility?.packable &&
              line && line.packedQuantity < line.packableQuantity) {
            action = { type: 'pack', batch_id: pick_batch_id, order_id: lasyncro_order_id };
          }
        }
      }
    }
  }

  return {
    identity: unit.lasyncro_unit_id, status: unit.status, location_code: unit.current_location_code,
    receive: receive && { receive_job_id: receive.receive_job_id, status: receive.status },
    order, action,
  };
}

export { resolveUnitBarcode as findUnit };

/**
 * Legacy POST /scan/resolve matching (mobile contract), byte-for-byte HEAD
 * semantics: first external identity row (even with a null variant); print
 * jobs (any label type) only when no identity row exists; invoice requires an
 * external identity; external order id resolves from the identity map alone.
 */
export async function legacyProductVariant(trx: Knex.Transaction, shopId: number, scan: string): Promise<string | undefined> {
  const variantIdentity = await trx('external_product_identity_map')
    .where({ shop_id: shopId })
    .where(function () { this.where('barcode', scan).orWhere('external_sku', scan); })
    .first();
  const printJobMatch = !variantIdentity
    ? await trx('barcode_print_jobs').where({ shop_id: shopId, barcode_value: scan }).first()
    : null;
  return variantIdentity?.lasyncro_variant_id ?? printJobMatch?.lasyncro_variant_id;
}
export function legacyInvoiceOrder(trx: Knex.Transaction, shopId: number, scan: string) {
  return trx('orders as o')
    .join('external_order_identity_map as eim', 'eim.lasyncro_order_id', 'o.lasyncro_order_id')
    .where({ 'o.shop_id': shopId, 'o.wms_barcode': scan })
    .select('o.lasyncro_order_id', 'eim.external_order_id', 'eim.external_order_name', 'o.wms_barcode', trx.raw(`${presentTotal()} AS total_price`), 'o.currency', 'o.order_created_at')
    .first();
}
export async function legacyExternalOrder(trx: Knex.Transaction, shopId: number, scan: string) {
  const byId = await trx('external_order_identity_map').where({ shop_id: shopId, external_order_id: scan }).first();
  if (byId) return byId;
  // A name is not guaranteed unique; resolve it only when exactly one order carries it.
  const byName = await trx('external_order_identity_map').where({ shop_id: shopId })
    .whereIn('external_order_name', orderNameForms(scan)).limit(2);
  return byName.length === 1 ? byName[0] : undefined;
}

/**
 * Enumerate every entity the identifier denotes. With `actionsFor` (Quick
 * Scan opt-in) LSU matches carry custody context and the one authorized
 * workflow action; without it (Scan Info) only exact physical identity.
 */
export async function identifyScan(
  trx: Knex.Transaction, shopId: number, scan: string,
  opts: { actionsFor?: NonNullable<Request['user']>; custody?: boolean } = {},
): Promise<ScanIdentification> {
  const [ns, unit, locationCodes, orders] = await Promise.all([
    matchProductNamespaces(trx, shopId, scan),
    resolveUnitBarcode(trx, shopId, scan),
    matchLocations(trx, shopId, scan),
    matchOrders(trx, shopId, scan),
  ]);
  const variantIds = [...new Set([...ns.catalog, ...ns.externalMap, ...ns.printJob])].sort();
  const matches: ScanMatch[] = [];
  if (variantIds.length) {
    const variants: ScanProduct[] = await scanProducts(trx, shopId).whereIn('v.lasyncro_variant_id', variantIds).orderBy('v.lasyncro_variant_id');
    for (const v of variants) matches.push({ kind: 'product', ...v, stock: await ledgerStock(trx, shopId, v.variant_id) });
  }
  if (unit) {
    const v: ScanProduct | undefined = await scanProducts(trx, shopId).where('v.lasyncro_variant_id', unit.lasyncro_variant_id).first();
    if (v) {
      // One LSU presentation for both entry points: identity, status, location,
      // Receive custody and associated order. Only the Quick Scan opt-in
      // (actionsFor) computes the single authorized workflow action.
      // Custody identifiers (receive job, order, pick batch) are operational
      // context: only callers holding warehouse.operations receive them. The
      // Quick Scan opt-in is route-gated by that capability; Scan Info passes
      // the authoritative capability decision. Fail closed when absent.
      const showCustody = opts.custody === true || opts.actionsFor != null;
      const { action, ...detail } = await describeUnit(trx, shopId, unit, opts.actionsFor);
      const lsu = showCustody ? detail : { ...detail, receive: null, order: null };
      matches.push(opts.actionsFor ? { kind: 'lsu', ...v, lsu, action } : { kind: 'lsu', ...v, lsu });
    }
  }
  for (const location_code of locationCodes) {
    const contents: Array<ScanProduct & { stock: Stock }> = [];
    // Units can record a product at this location without a quantity
    // projection. Include that identity with UNKNOWN quantity, never count
    // unit identities as additional stock or infer its physical quantity.
    const variantsAtLocation: ScanProduct[] = await scanProducts(trx, shopId).where(function () {
      this.whereIn('v.lasyncro_variant_id', trx('inventory_truth')
        .where({ shop_id: shopId, location_code }).select('lasyncro_variant_id'))
        .orWhereIn('v.lasyncro_variant_id', trx('inventory_units')
          .where({ shop_id: shopId, current_location_code: location_code }).select('lasyncro_variant_id'));
    }).orderBy('v.lasyncro_variant_id');
    for (const v of variantsAtLocation) contents.push({ ...v, stock: await ledgerStock(trx, shopId, v.variant_id, location_code) });
    matches.push({ kind: 'location', location_code, contents });
  }
  for (const order of orders) {
    // order_fulfillment_status has no shop_id column; scope it explicitly through its order.
    const status = await trx('order_fulfillment_status as ofs')
      .join('orders as o', 'o.lasyncro_order_id', 'ofs.lasyncro_order_id')
      .where({ 'o.shop_id': shopId, 'ofs.lasyncro_order_id': order.lasyncro_order_id })
      .first('ofs.status');
    matches.push({ kind: 'order', ...order, fulfillment_status: status?.status ?? null });
  }
  return { status: matches.length > 1 ? 'ambiguous' : matches.length ? 'found' : 'not_found', matches };
}

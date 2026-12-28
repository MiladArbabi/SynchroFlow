import { assertScanActOperationOpen } from '../inventory/scanActTerminalNoncommitment.service.js';
import { createHash } from 'node:crypto';
import type { Knex } from 'knex';
import { v5 as uuidv5 } from 'uuid';
import { lockStowDestinationHierarchy, assertStowDestinationEligible } from './stowDestinationEligibility.service.js';
import { resolveLocationIdentity } from './locationIdentity.service.js';
import { assertStowLocationCapacity, isLocationCapacityEnforced } from './stowLocationCapacity.service.js';
import { writeAuditLog } from '../audit/operatorAudit.service.js';
import { assertMayStartWork } from '../billing/workSeat.service.js';
import { enqueueShopSnapshotJob } from '../shop-snapshot/enqueueShopSnapshotJob.js';

export interface ExactFreeStowBody {
  operation_id: string; source_scan: string; destination_scan: string;
  lasyncro_unit_id: string; custody_version: string;
}
const NS = '836651a6-368a-4cce-9702-ba82af76ad5b';
export function refuse(code: string, statusCode = 409): never {
  throw Object.assign(new Error(code), { errorCode: code, statusCode });
}
// Only registration source readers admit storage leaves. Free Stow's public
// readers and every destination lookup keep their existing pick-only policy.
type SourcePurpose = 'free_stow' | 'problem_bin_registration';
async function location(trx: Knex.Transaction, shopId: number, scan: string, purpose: SourcePurpose = 'free_stow') {
  const loc = await resolveLocationIdentity(trx, shopId, scan);
  if (!loc?.active || !loc.warehouse_id || !(loc.type === 'warehouse' || (loc.type === 'bin' && (loc.zone_type === 'pick' || (purpose === 'problem_bin_registration' && loc.zone_type === 'storage'))))) refuse('FREE_STOW_LOCATION_INELIGIBLE');
  if (purpose === 'problem_bin_registration' && loc.type === 'bin' && loc.zone_type === 'storage') {
    await assertStowDestinationEligible(trx, shopId, loc.location_code);
  }
  const warehouse = await trx('warehouses').where({ shop_id: shopId, warehouse_id: loc.warehouse_id, active: true }).forShare().first();
  if (!warehouse) refuse('FREE_STOW_WAREHOUSE_UNRESOLVED');
  let node = loc;
  const seen = new Set<string>();
  while (node) {
    if (seen.has(node.location_code) || !node.active || node.warehouse_id !== loc.warehouse_id ||
        (node.zone_type && !['pick', 'storage'].includes(node.zone_type) && node.type !== 'warehouse')) refuse('FREE_STOW_HIERARCHY_INELIGIBLE');
    seen.add(node.location_code);
    if (!node.parent_location_code) {
      if (node.location_code !== warehouse.root_location_code || node.type !== 'warehouse') refuse('FREE_STOW_WAREHOUSE_UNRESOLVED');
      break;
    }
    node = await trx('warehouse_locations').where({ shop_id: shopId, location_code: node.parent_location_code }).first();
    if (!node) refuse('FREE_STOW_HIERARCHY_INELIGIBLE');
  }
  return loc;
}
/** Caller owns tenant, projection GUC and READ COMMITTED transaction.
 * Hierarchy → Stow tasks → unit → sorted truth. Preview is never authority. */
export async function inspectFreeStow(trx: Knex.Transaction, shopId: number,
  sourceScan: string, destinationScan?: string, lsu?: string, custodyVersion?: string) {
  return inspectExactSource(trx, shopId, sourceScan, destinationScan, lsu, custodyVersion, 'free_stow');
}
export async function inspectProblemBinRegistrationSource(trx: Knex.Transaction, shopId: number,
  sourceScan: string, lsu: string, custodyVersion?: string) {
  return inspectExactSource(trx, shopId, sourceScan, undefined, lsu, custodyVersion, 'problem_bin_registration');
}
async function inspectExactSource(trx: Knex.Transaction, shopId: number,
  sourceScan: string, destinationScan: string | undefined, lsu: string | undefined,
  custodyVersion: string | undefined, purpose: SourcePurpose) {
  await lockStowDestinationHierarchy(trx, shopId);
  const source = await location(trx, shopId, sourceScan, purpose);
  if (!destinationScan && !lsu) return { source_location: source.location_code as string };
  const destination = destinationScan ? await location(trx, shopId, destinationScan) : undefined;
  if (destination) {
    if (destination.type !== 'bin' || destination.warehouse_id !== source.warehouse_id || destination.location_code === source.location_code) refuse('FREE_STOW_DESTINATION_INELIGIBLE');
    await assertStowDestinationEligible(trx, shopId, destination.location_code);
  }
  const codes = destination ? [source.location_code, destination.location_code] : [source.location_code];
  if (!lsu) return { source_location: source.location_code as string, destination_location: destination?.location_code as string | undefined };
  const productAlias = await trx('variants').where({ shop_id: shopId }).where(q => q.where('sku', lsu).orWhere('barcode', lsu).orWhere('lasyncro_barcode', lsu)).first('lasyncro_variant_id');
  const externalAlias = await trx('external_product_identity_map').where({ shop_id: shopId }).where(q => q.where('barcode', lsu).orWhere('external_sku', lsu)).first('lasyncro_variant_id');
  const printAlias = await trx('barcode_print_jobs').where({ shop_id: shopId, barcode_value: lsu }).first('lasyncro_variant_id');
  const locationAlias = await resolveLocationIdentity(trx, shopId, lsu);
  if (productAlias || externalAlias || printAlias || locationAlias) refuse('FREE_STOW_IDENTITY_AMBIGUOUS');
  const peek = await trx('inventory_units').where({ shop_id: shopId, lasyncro_unit_id: lsu }).first('receive_job_line_id');
  if (!peek) refuse('FREE_STOW_UNIT_NOT_FOUND', 404);
  const tasks = await trx('stow_tasks').where({ shop_id: shopId }).whereIn('lasyncro_variant_id',
    trx('inventory_units').where({ shop_id: shopId, lasyncro_unit_id: lsu }).select('lasyncro_variant_id'))
    .whereIn('status', ['pending', 'in_progress']).orderBy('stow_task_id').forUpdate().select('stow_task_id', 'trigger', 'receive_job_line_id');
  const unit = await trx('inventory_units').where({ shop_id: shopId, lasyncro_unit_id: lsu }).forUpdate().first('*', trx.raw('updated_at::text AS custody_version'));
  if (!unit || unit.receive_job_line_id !== peek.receive_job_line_id || unit.identity_unverified !== false || unit.held_placed_at != null || unit.quarantined_from_location != null) refuse('FREE_STOW_CUSTODY_INELIGIBLE');
  // Protect outstanding task-owned stock, not already placed siblings.
  const blocksExactStow = (task: {
    trigger: string;
    receive_job_line_id: string | null;
  }) =>
    purpose === 'problem_bin_registration'
      ? unit.status !== 'stowed' || task.trigger !== 'inbound_stock'
      : task.trigger !== 'inbound_stock' ||
    !task.receive_job_line_id ||
    (unit.status !== 'stowed' &&
      task.receive_job_line_id === unit.receive_job_line_id);

  if (tasks.some(blocksExactStow)) refuse('FREE_STOW_ASSIGNED_STOW_REQUIRED');

  const version = unit.custody_version as string;
  if (custodyVersion && version !== custodyVersion) refuse('FREE_STOW_CUSTODY_CHANGED');
  if (unit.status === 'received' && unit.current_location_code === null && source.type === 'warehouse') {
    const closed = await trx('receive_job_lines as l').join('receive_jobs as j', function () {
      this.on('j.receive_job_id', 'l.receive_job_id').andOn('j.shop_id', 'l.shop_id');
    }).where({ 'l.shop_id': shopId, 'l.receive_job_line_id': unit.receive_job_line_id, 'j.status': 'closed' }).first('j.receive_job_id');
    if (!closed) refuse('FREE_STOW_RECEIVE_NOT_CLOSED');
  } else if (unit.status !== 'stowed' || unit.current_location_code !== source.location_code) refuse('FREE_STOW_SOURCE_CUSTODY_UNPROVEN');
  const incident = await trx('problem_center_tasks').where({ shop_id: shopId, lasyncro_unit_id: lsu }).whereIn('status', ['open', 'investigating']).first();
  const settlement = await trx('pick_scan_unit_settlement').where({ shop_id: shopId, lasyncro_unit_id: lsu }).whereNull('released_at').first();
  if (incident || settlement) refuse('FREE_STOW_PROTECTED_CUSTODY');
  const recount = await trx('inventory_recount_lines as l').join('inventory_recount_tasks as t', 't.recount_task_id', 'l.recount_task_id')
    .where({ 't.shop_id': shopId, 'l.lasyncro_variant_id': unit.lasyncro_variant_id }).whereIn('l.location_code', codes)
    .whereIn('t.status', ['dispatched', 'claimed', 'counting', 'manual_review']).first();
  if (recount) refuse('FREE_STOW_UNDER_RECOUNT');
  const rows = await trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: unit.lasyncro_variant_id })
    .whereIn('location_code', codes).orderBy('location_code').forUpdate().select('*');
  const stock = rows.find(r => r.location_code === source.location_code);
  for (const row of rows) {
    const v = [row.on_hand_quantity, row.available_quantity, row.reserved_quantity, row.committed_quantity].map(Number);
    if (v.some(n => !Number.isSafeInteger(n) || n < 0) || v[1] !== Math.max(0, v[0] - v[2])) refuse('FREE_STOW_STOCK_INCONSISTENT');
    if (purpose === 'free_stow' && v[2] > v[0])
      refuse('FREE_STOW_STOCK_INCONSISTENT');
    if (v[3] !== 0 || (purpose !== 'free_stow' && v[2] !== 0))
      refuse('FREE_STOW_STOCK_RESERVED');
  }
  if (!stock || Number(stock.on_hand_quantity) < 1) refuse('FREE_STOW_SOURCE_STOCK_MISSING');
  if (Number(stock.available_quantity) < 1)
    refuse('FREE_STOW_STOCK_RESERVED');
  // Match the canonical physical-ledger projection (economic sale and repair
  // compensators are deliberately excluded). A missing row is not zero proof.
  for (const code of codes) {
    const evidence = await trx('inventory_movements').where({ shop_id: shopId, lasyncro_variant_id: unit.lasyncro_variant_id, location_code: code })
      .where(q => q.whereIn('movement_type', ['inbound_purchase', 'refund_return', 'manual_adjustment', 'opening_balance', 'opening_inventory_reconcile', 'location_transfer', 'pick_removal', 'fulfillment_removal', 'damage', 'shrinkage'])
        .orWhere({ movement_type: 'sale', triggered_by: 'pick_scan' })
        .orWhere(qb => qb.where('movement_type', 'reconciliation_correction').whereRaw("COALESCE(reference_type, '') <> 'canonical_repair'")
          .whereRaw("NOT (COALESCE(triggered_by, '') = 'inv_sale_backfill_01' AND reference_type = 'inventory_movement')")))
      .sum({ quantity: 'quantity_delta' }).first();
    const projected = rows.find(r => r.location_code === code);
    if (Number(evidence?.quantity ?? 0) !== Number(projected?.on_hand_quantity ?? 0)) refuse('FREE_STOW_STOCK_INCONSISTENT');
  }
  // The early task query cannot lock an absent row. Fence canonical task
  // insertion after all unit/truth waits, then use a fresh snapshot. NOWAIT
  // preserves the existing writer lock order without introducing a cycle.
  const variantFence = await trx('variants').where({ shop_id: shopId, lasyncro_variant_id: unit.lasyncro_variant_id })
    .forUpdate().noWait().first('lasyncro_variant_id');
  if (!variantFence) refuse('FREE_STOW_IDENTITY_CHANGED');
  const currentTasks = await trx('stow_tasks')
    .where({ shop_id: shopId, lasyncro_variant_id: unit.lasyncro_variant_id })
    .whereIn('status', ['pending', 'in_progress'])
    .select('stow_task_id', 'trigger', 'receive_job_line_id');
  if (currentTasks.some(blocksExactStow)) refuse('FREE_STOW_ASSIGNED_STOW_REQUIRED');
  if (destination) {
    const negativeOccupancy = await trx('inventory_truth').where({ shop_id: shopId, location_code: destination.location_code }).where('on_hand_quantity', '<', 0).first();
    if (negativeOccupancy) refuse('FREE_STOW_STOCK_INCONSISTENT');
    await assertStowLocationCapacity(trx, { shopId, locationCode: destination.location_code, incomingQuantity: 1, enforced: await isLocationCapacityEnforced(trx, shopId) });
  }
  const product = await trx('variants as v').join('products as p', function () {
    this.on('p.lasyncro_product_id', 'v.lasyncro_product_id').andOn('p.shop_id', 'v.shop_id');
  }).where({ 'v.shop_id': shopId, 'v.lasyncro_variant_id': unit.lasyncro_variant_id })
    .first('p.title as product_title', 'v.title as variant_title', 'v.image_url', 'v.sku');
  return { ...product, source_location: source.location_code as string, destination_location: destination?.location_code as string | undefined,
    lasyncro_unit_id: lsu, variant_id: unit.lasyncro_variant_id as string, custody_version: version };
}
async function moveExactFreeStow(trx: Knex.Transaction, shopId: number, actorId: number, body: ExactFreeStowBody) {
  await lockStowDestinationHierarchy(trx, shopId);
  await assertScanActOperationOpen(trx,shopId,actorId,'free-stow',body.operation_id);
  const prior = await trx('free_stow_operations').where({ shop_id: shopId, operation_id: body.operation_id }).first();
  if (prior) {
    if (prior.operator_id !== actorId || Object.keys(body).some(k => prior.request[k] !== body[k as keyof FreeStowBody])) refuse('FREE_STOW_REPLAY_CONFLICT');
    return prior.result;
  }
  await assertMayStartWork(trx, shopId, actorId);
  const checked = await inspectFreeStow(trx, shopId, body.source_scan, body.destination_scan, body.lasyncro_unit_id, body.custody_version);
  if (!checked.destination_location || !checked.variant_id) refuse('FREE_STOW_INVALID_REQUEST', 400);
  const now = new Date();
  const where = { shop_id: shopId, lasyncro_variant_id: checked.variant_id };
  const debit = await trx('inventory_truth').where({ ...where, location_code: checked.source_location }).where('committed_quantity', 0)
    .whereRaw('on_hand_quantity - reserved_quantity >= 1')
    .where('on_hand_quantity', '>=', 1).where('available_quantity', '>=', 1).update({ on_hand_quantity: trx.raw('on_hand_quantity - 1'), available_quantity: trx.raw('available_quantity - 1'), updated_at: now, last_evaluated_at: now });
  if (debit !== 1) refuse('FREE_STOW_SOURCE_CHANGED');
  await trx('inventory_truth').insert({ ...where, location_code: checked.destination_location, on_hand_quantity: 1, available_quantity: 1, reserved_quantity: 0, committed_quantity: 0, last_evaluated_at: now })
    .onConflict(['shop_id', 'lasyncro_variant_id', 'location_code']).merge({ on_hand_quantity: trx.raw('inventory_truth.on_hand_quantity + 1'), available_quantity: trx.raw('inventory_truth.available_quantity + 1'), updated_at: now, last_evaluated_at: now });
  for (const [leg, loc, delta] of [['debit', checked.source_location, -1], ['credit', checked.destination_location, 1]] as const) {
    await trx('inventory_movements').insert({ lasyncro_inventory_movement_id: uuidv5(`${shopId}:${body.operation_id}:${leg}`, NS), device_event_id: uuidv5(`${shopId}:${body.operation_id}:${leg}:device`, NS), ...where,
      movement_type: 'location_transfer', quantity_delta: delta, location_code: loc, reference_type: 'free_stow', reference_id: body.operation_id, platform: 'wms', triggered_by: 'stow', operator_id: actorId, occurred_at: now });
  }
  await trx('inventory_units').where({ shop_id: shopId, lasyncro_unit_id: body.lasyncro_unit_id }).update({ status: 'stowed', current_location_code: checked.destination_location, updated_at: trx.raw("GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')") });
  const result = { ...checked, context: 'free_stow', quantity: 1, operation_id: body.operation_id };
  await trx('free_stow_operations').insert({ shop_id: shopId, operation_id: body.operation_id, operator_id: actorId, request: body, result });
  await writeAuditLog(trx, { shopId, operatorId: actorId, actionType: 'stow_confirm', entityType: 'inventory_unit', entityId: body.lasyncro_unit_id, metadata: result });
  await enqueueShopSnapshotJob(trx, shopId);
  return result;
}

// QB1-QB4: quantity is a separate strict intent, never a representative LSU.
export interface QuantityFreeStowBody {
  operation_id: string; mode: 'quantity'; representation: 'aggregate_counted' | 'whole_cohort';
  source_scan: string; destination_scan: string; product_scan: string; variant_id: string;
  quantity: number; custody_version: string;
}
export type FreeStowBody = ExactFreeStowBody | QuantityFreeStowBody;
export const FREE_STOW_INT_MAX = 2147483647;
export const FREE_STOW_REQUEST_BYTES = 8192;
export const FREE_STOW_RECEIPT_BYTES = 16384;
// Every whole-cohort receipt contains a JSON array of UUIDs: >=39 bytes/member.
const MAX_RECEIPT_MEMBERS = Math.floor(FREE_STOW_RECEIPT_BYTES / 39);
const byteSize = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const scanText = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 255 && v === v.trim() && !/[\u0000-\u001f\u007f]/.test(v);
export function parseFreeStowBody(value: unknown): FreeStowBody | null {
  if (!value || typeof value !== 'object' || Array.isArray(value) || byteSize(value) > FREE_STOW_REQUEST_BYTES) return null;
  const b = value as any;
  if (!uuid.test(b.operation_id) || !scanText(b.source_scan) || !scanText(b.destination_scan) || !scanText(b.custody_version)) return null;
  const keys = Object.keys(b).sort().join(',');
  if (b.mode === undefined) return keys === 'custody_version,destination_scan,lasyncro_unit_id,operation_id,source_scan'
    && typeof b.lasyncro_unit_id === 'string' && /^LSU-[A-Za-z0-9-]{1,16}$/.test(b.lasyncro_unit_id) ? b : null;
  return keys === 'custody_version,destination_scan,mode,operation_id,product_scan,quantity,representation,source_scan,variant_id'
    && b.mode === 'quantity' && ['aggregate_counted', 'whole_cohort'].includes(b.representation) && uuid.test(b.variant_id)
    && scanText(b.product_scan) && !/^(LSU|LSO)-/.test(b.product_scan) && /^[0-9a-f]{64}$/.test(b.custody_version)
    && Number.isInteger(b.quantity) && b.quantity > 0 && b.quantity <= FREE_STOW_INT_MAX ? b : null;
}
export function freeStowRecordedOutcome(shopId: number, actorId: number, request: any, result: any) {
  const receipt = { status: 'recorded', operation_identity: request.operation_id, shop_id: shopId, operator_id: actorId, request, result };
  if (request.mode === 'quantity' && byteSize(receipt) > FREE_STOW_RECEIPT_BYTES) refuse('FREE_STOW_RECEIPT_TOO_LARGE', 413);
  return receipt;
}
function physical(trx: Knex.Transaction, shopId: number, variantId: string, code: string) {
  return trx('inventory_movements').where({ 'inventory_movements.shop_id': shopId, 'inventory_movements.lasyncro_variant_id': variantId, 'inventory_movements.location_code': code }).where(q =>
    q.whereIn('movement_type', ['inbound_purchase', 'refund_return', 'manual_adjustment', 'opening_balance', 'opening_inventory_reconcile', 'location_transfer', 'pick_removal', 'fulfillment_removal', 'damage', 'shrinkage'])
      .orWhere({ movement_type: 'sale', triggered_by: 'pick_scan' })
      .orWhere(qb => qb.where('movement_type', 'reconciliation_correction').whereRaw("COALESCE(reference_type, '') <> 'canonical_repair'")
        .whereRaw("NOT (COALESCE(triggered_by, '') = 'inv_sale_backfill_01' AND reference_type = 'inventory_movement')")));
}
export async function productIdentity(trx: Knex.Transaction, shopId: number, scan: string) {
  if (!scanText(scan) || /^(LSU|LSO)-/.test(scan)) refuse('FREE_STOW_PRODUCT_INVALID', 400);
  const settings = await trx('shop_wms_settings').where({ shop_id: shopId }).first('legacy_barcode_fallback_enabled');
  const reserved = scan.startsWith('LSP-');
  if (!reserved && settings?.legacy_barcode_fallback_enabled === false) refuse('FREE_STOW_LEGACY_SCAN_DISABLED');
  // All product namespaces are enumerated before choosing; no .first/FIFO LSU.
  const matches = await trx('variants').where({ shop_id: shopId }).where(q => {
    q.where('lasyncro_barcode', scan).orWhere('barcode', scan).orWhere('sku', scan)
      .orWhereIn('lasyncro_variant_id', trx('external_product_identity_map').where({ shop_id: shopId }).where(m => m.where('barcode', scan).orWhere('external_sku', scan)).select('lasyncro_variant_id'));
  }).select('lasyncro_variant_id', 'lasyncro_barcode');
  const ids = [...new Set(matches.map((m: any) => m.lasyncro_variant_id as string))];
  if (ids.length !== 1 || (reserved && !matches.some(m => m.lasyncro_barcode === scan))) refuse(ids.length ? 'FREE_STOW_IDENTITY_AMBIGUOUS' : 'FREE_STOW_PRODUCT_NOT_FOUND', ids.length ? 409 : 404);
  if (await resolveLocationIdentity(trx, shopId, scan) || await trx('inventory_units').where({ shop_id: shopId, lasyncro_unit_id: scan }).first('id')) refuse('FREE_STOW_IDENTITY_AMBIGUOUS');
  const printed = await trx('barcode_print_jobs').where({ shop_id: shopId, barcode_value: scan }).select('label_type', 'lasyncro_variant_id');
  if (printed.some(p => p.label_type === 'invoice' || p.lasyncro_variant_id !== ids[0])) refuse('FREE_STOW_IDENTITY_AMBIGUOUS');
  return ids[0];
}
export async function quantityRestrictions(trx: Knex.Transaction, shopId: number, variantId: string, codes: string[]) {
  const tasks = await trx('stow_tasks').where({ shop_id: shopId, lasyncro_variant_id: variantId })
    .whereIn('status', ['pending', 'in_progress']).orderBy('created_at').orderBy('stow_task_id').forUpdate().select('stow_task_id');
  if (tasks.length) refuse('FREE_STOW_ASSIGNED_STOW_REQUIRED');
  if (await trx('problem_center_tasks').where({ shop_id: shopId, lasyncro_variant_id: variantId }).whereIn('status', ['open', 'investigating']).first()) refuse('FREE_STOW_PROTECTED_CUSTODY');
  const recount = await trx('inventory_recount_lines as l').join('inventory_recount_tasks as t', function () {
    this.on('t.recount_task_id', 'l.recount_task_id').andOn('t.shop_id', 'l.shop_id');
  }).where({ 't.shop_id': shopId, 'l.lasyncro_variant_id': variantId }).whereIn('l.location_code', codes)
    .whereIn('t.status', ['draft', 'dispatched', 'claimed', 'counting', 'manual_review']).first();
  if (recount) refuse('FREE_STOW_UNDER_RECOUNT');
}
/** Positive physical count authority, not an inference from an empty LSU query. */
async function aggregateProof(trx: Knex.Transaction, shopId: number, variantId: string, code: string, onHand: number) {
  const anchor: any = await trx('inventory_recount_lines as l').join('inventory_recount_tasks as t', function () {
    this.on('t.recount_task_id', 'l.recount_task_id').andOn('t.shop_id', 'l.shop_id');
  }).where({ 'l.shop_id': shopId, 'l.lasyncro_variant_id': variantId, 'l.location_code': code, 't.purpose': 'cycle_count', 't.status': 'committed' })
    .whereNotNull('l.counted_at').orderBy('t.committed_at', 'desc').orderBy('l.counted_at', 'desc')
    .first('l.*', 't.committed_at', 't.reviewed_by', trx.raw("GREATEST(t.committed_at, l.counted_at, (SELECT GREATEST(m.created_at, m.occurred_at) FROM inventory_movements m WHERE m.shop_id = l.shop_id AND m.lasyncro_inventory_movement_id = l.inventory_movement_id))::text AS committed_version"), trx.raw('l.window_from::text AS window_version'));
  if (!anchor || anchor.count_method !== 'bin_quantity' || anchor.skip_reason != null || anchor.window_delta == null || Number(anchor.window_delta) !== 0
    || !anchor.window_from || !anchor.committed_at || anchor.variance == null || !Number.isInteger(Number(anchor.counted_quantity))
    || Number(anchor.counted_quantity) < 0 || (anchor.scan_count != null && Number(anchor.scan_count) !== 0)) refuse('FREE_STOW_AGGREGATE_COUNT_UNPROVEN');
  if (await trx('inventory_recount_lines').where({ shop_id: shopId, recount_of_line_id: anchor.recount_line_id }).first()) refuse('FREE_STOW_COUNT_SUPERSEDED');
  if (await trx('problem_center_tasks').where({ shop_id: shopId, source_exception_id: anchor.recount_line_id }).first()) refuse('FREE_STOW_COUNT_ESCALATED');
  if (Number(anchor.counted_quantity) !== Number(anchor.expected_quantity) + Number(anchor.variance)) refuse('FREE_STOW_COUNT_INCONSISTENT');
  if (Number(anchor.variance) !== 0) {
    const correction = await trx('inventory_movements').where({ shop_id: shopId, lasyncro_inventory_movement_id: anchor.inventory_movement_id,
      lasyncro_variant_id: variantId, location_code: code, movement_type: 'reconciliation_correction', reference_type: 'recount_line',
      reference_id: anchor.recount_line_id, triggered_by: 'inventory_recount', quantity_delta: Number(anchor.variance) }).first();
    if (!anchor.variance_reason || !anchor.reviewed_by || !correction) refuse('FREE_STOW_COUNT_REVIEW_UNPROVEN');
  }
  const during = physical(trx, shopId, variantId, code).whereRaw('GREATEST(created_at, occurred_at) >= ?', [anchor.window_version])
    .whereRaw('GREATEST(created_at, occurred_at) <= ?', [anchor.committed_version]);
  if (anchor.inventory_movement_id) during.whereNot('lasyncro_inventory_movement_id', anchor.inventory_movement_id);
  if (await during.first()) refuse('FREE_STOW_COUNT_WINDOW_CONFLICT');
  const after = physical(trx, shopId, variantId, code).whereRaw('GREATEST(created_at, occurred_at) > ?', [anchor.committed_version]);
  // Every later physical leg must be bound to the exact immutable aggregate
  // receipt and its recorded leg ID/sign/quantity/location. No history arrays.
  const invalid = await after.clone().whereNotExists(function () {
    this.select(trx.raw('1')).from('free_stow_operations as r').whereRaw('r.shop_id = inventory_movements.shop_id')
      .whereRaw('r.operation_id = inventory_movements.reference_id')
      .whereRaw("r.request->>'mode' = 'quantity' AND r.request->>'representation' = 'aggregate_counted'")
      .whereRaw("r.result->>'variant_id' = inventory_movements.lasyncro_variant_id::text")
      .whereRaw("inventory_movements.reference_type = 'free_stow' AND inventory_movements.movement_type = 'location_transfer'")
      .whereRaw(`((r.result->>'debit_movement_id' = inventory_movements.lasyncro_inventory_movement_id::text
        AND r.result->>'source_location' = inventory_movements.location_code AND inventory_movements.quantity_delta = -(r.request->>'quantity')::bigint)
        OR (r.result->>'credit_movement_id' = inventory_movements.lasyncro_inventory_movement_id::text
        AND r.result->>'destination_location' = inventory_movements.location_code AND inventory_movements.quantity_delta = (r.request->>'quantity')::bigint))`);
  }).whereNotExists(function () {
    this.select(trx.raw('1')).from('problem_bin_aggregate_registration_legs as r')
      .whereRaw('r.shop_id=inventory_movements.shop_id AND r.movement_id=inventory_movements.lasyncro_inventory_movement_id');
  }).first();
  if (invalid) refuse('FREE_STOW_AGGREGATE_HISTORY_UNPROVEN');
  const delta: any = await after.clone().sum({ quantity: 'quantity_delta' }).first();
  if (Number(anchor.counted_quantity) + Number(delta?.quantity ?? 0) !== onHand) refuse('FREE_STOW_COUNT_STOCK_CHANGED');
  const origins = await after.clone().join('free_stow_operations as r', function () {
    this.on('r.operation_id', 'inventory_movements.reference_id').andOn('r.shop_id', 'inventory_movements.shop_id');
  }).distinct(trx.raw("r.result->>'count_anchor' AS anchor"));
  const registrations = await after.clone().join('problem_bin_aggregate_registration_legs as r', function () {
    this.on('r.movement_id', 'inventory_movements.lasyncro_inventory_movement_id').andOn('r.shop_id', 'inventory_movements.shop_id');
  }).distinct('r.count_anchor');
  const ids = [...new Set([...origins.map((r: any) => r.anchor as string), ...registrations.map((r: any) => r.count_anchor as string)])];
  if (ids.length > 1 || ids.some(id => !uuid.test(id)) || (Number(anchor.counted_quantity) > 0 && ids.some(id => id !== anchor.recount_line_id))) refuse('FREE_STOW_AGGREGATE_PROVENANCE_MIXED');
  const origin = ids[0] ?? anchor.recount_line_id as string;
  if (onHand > 0 && origin !== anchor.recount_line_id) {
    const positive = await trx('inventory_recount_lines as l').join('inventory_recount_tasks as t', function () {
      this.on('t.recount_task_id', 'l.recount_task_id').andOn('t.shop_id', 'l.shop_id');
    }).where({ 'l.shop_id': shopId, 'l.recount_line_id': origin, 'l.lasyncro_variant_id': variantId,
      'l.count_method': 'bin_quantity', 't.purpose': 'cycle_count', 't.status': 'committed' }).where('l.counted_quantity', '>', 0).first();
    if (!positive) refuse('FREE_STOW_AGGREGATE_COUNT_UNPROVEN');
  }
  return { local: anchor.recount_line_id as string, origin };
}
async function memberProof(trx: Knex.Transaction, shopId: number, variantId: string, members: any[], purpose: SourcePurpose) {
  if (members.some(u => u.identity_unverified !== false || u.held_placed_at != null || u.quarantined_from_location != null || u.label_printed_at != null || Number(u.reprint_count) !== 0)) refuse('FREE_STOW_COHORT_LABEL_OR_CUSTODY_REQUIRED');
  const ids = members.map(u => u.lasyncro_unit_id), uuids = members.map(u => u.id);
  if (await trx('inventory_movements').where({ shop_id: shopId, lasyncro_variant_id: variantId, reference_type: 'inventory_unit' }).whereIn('reference_id', uuids).first()
    || await trx('pick_scan_unit_lineage').where({ shop_id: shopId }).whereIn('lasyncro_unit_id', ids).first()
    || await trx('pick_scan_unit_settlement').where({ shop_id: shopId }).whereIn('lasyncro_unit_id', ids).first()
    || await trx('problem_bin_custody_events').where({ shop_id: shopId }).whereIn('lasyncro_unit_id', ids).first()
    || await trx('free_stow_operations').where({ shop_id: shopId }).whereRaw("request->>'lasyncro_unit_id' = ANY(?::text[])", [ids]).first()) refuse('FREE_STOW_COHORT_INDIVIDUAL_SCAN_REQUIRED');
  for (const u of members) {
    if (u.receive_job_line_id) {
      const origin = await trx('receive_job_lines as l').join('receive_jobs as j', function () {
        this.on('j.receive_job_id', 'l.receive_job_id').andOn('j.shop_id', 'l.shop_id');
      }).where({ 'l.shop_id': shopId, 'l.receive_job_line_id': u.receive_job_line_id, 'l.lasyncro_variant_id': variantId, 'j.status': 'closed' }).first();
      if (!origin) refuse('FREE_STOW_RECEIVE_NOT_CLOSED');
    } else if (u.recount_line_id) {
      const origin = await trx('inventory_recount_lines as l').join('inventory_recount_tasks as t', function () {
        this.on('t.recount_task_id', 'l.recount_task_id').andOn('t.shop_id', 'l.shop_id');
      }).where({ 'l.shop_id': shopId, 'l.recount_line_id': u.recount_line_id, 'l.lasyncro_variant_id': variantId, 't.status': 'committed' }).where('l.counted_quantity', '>', 0)
        .where(q => {
          q.where('t.purpose', 'opening_inventory');
          // D6: a count that settled a stock review replaced the opening records. Problem Bin registration keeps its own rule.
          if (purpose === 'free_stow') q.orWhereExists(trx('opening_cohort_supersession_receipts as r').select(trx.raw('1'))
            .whereRaw('r.shop_id = l.shop_id AND r.recount_line_id = l.recount_line_id'));
        }).first();
      if (!origin) refuse('FREE_STOW_COHORT_ORIGIN_UNPROVEN');
    } else refuse('FREE_STOW_COHORT_ORIGIN_UNPROVEN');
  }
}
/** Additional custody locations participate only in ordered truth locking.
 * Existing Free Stow callers keep their source/destination proof and fingerprint. */
export async function inspectFreeStowQuantity(trx: Knex.Transaction, shopId: number, sourceScan: string, destinationScan: string | undefined, productScan: string, actorId: number, custodyTruthLocations: readonly string[] = []) {
  return inspectQuantitySource(trx, shopId, sourceScan, destinationScan, productScan, actorId, custodyTruthLocations, 'free_stow');
}
export async function inspectProblemBinRegistrationQuantity(trx: Knex.Transaction, shopId: number,
  sourceScan: string, productScan: string, actorId: number, custodyTruthLocations: readonly string[] = []) {
  return inspectQuantitySource(trx, shopId, sourceScan, undefined, productScan, actorId, custodyTruthLocations, 'problem_bin_registration');
}
async function inspectQuantitySource(trx: Knex.Transaction, shopId: number, sourceScan: string,
  destinationScan: string | undefined, productScan: string, actorId: number,
  custodyTruthLocations: readonly string[], purpose: SourcePurpose) {
  await lockStowDestinationHierarchy(trx, shopId);
  const source = await location(trx, shopId, sourceScan, purpose), destination = destinationScan ? await location(trx, shopId, destinationScan) : undefined;
  if (destination) {
    if (destination.type !== 'bin' || source.warehouse_id !== destination.warehouse_id || source.location_code === destination.location_code) refuse('FREE_STOW_DESTINATION_INELIGIBLE');
    await assertStowDestinationEligible(trx, shopId, destination.location_code);
  }
  const variantId = await productIdentity(trx, shopId, productScan);
  let variant = await trx('variants').where({ shop_id: shopId, lasyncro_variant_id: variantId }).first();
  if (!variant) refuse('FREE_STOW_IDENTITY_CHANGED');
  const codes = destination ? [source.location_code as string, destination.location_code as string] : [source.location_code as string];
  await quantityRestrictions(trx, shopId, variantId, codes);
  const sourceQuery = () => trx('inventory_units').where({ shop_id: shopId, lasyncro_variant_id: variantId }).where(q => {
    q.where('current_location_code', codes[0]);
    if (source.type === 'warehouse') q.orWhere(b => b.whereNull('current_location_code').where('status', 'received'));
  });
  const members = await sourceQuery().orderBy('id').limit(MAX_RECEIPT_MEMBERS + 1).forUpdate().select('*', trx.raw('updated_at::text AS version'));
  if (members.length > MAX_RECEIPT_MEMBERS) refuse('FREE_STOW_RECEIPT_TOO_LARGE', 413);
  const truth = await trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: variantId }).whereIn('location_code', [...new Set([...codes, ...custodyTruthLocations])]).orderBy('location_code').forUpdate().select('*', trx.raw('updated_at::text AS version'));
  // Take the existing FK parent fence only AFTER canonical task/unit/truth
  // locks, and NEVER wait on it. Pick/reservation writers can already hold a
  // parent KEY SHARE; waiting here could invert their truth -> ledger FK order.
  // A busy parent is a controlled refusal, not a retry. All absence/membership
  // predicates are re-read once this insertion fence has actually been acquired.
  variant = await trx('variants').where({ shop_id: shopId, lasyncro_variant_id: variantId }).forUpdate().noWait().first();
  if (!variant || await productIdentity(trx, shopId, productScan) !== variantId) refuse('FREE_STOW_IDENTITY_CHANGED');
  // Destination-less Stow activation uses the same parent fence. Re-read
  // task absence after member/truth waits, as for exact admission above.
  if (await trx('stow_tasks').where({ shop_id: shopId, lasyncro_variant_id: variantId })
    .whereIn('status', ['pending', 'in_progress']).first('stow_task_id')) refuse('FREE_STOW_ASSIGNED_STOW_REQUIRED');
  const sourceRow = truth.find(r => r.location_code === codes[0]), destinationRow = truth.find(r => r.location_code === codes[1]);
  const h = Number(sourceRow?.on_hand_quantity), d = Number(destinationRow?.on_hand_quantity ?? 0);
  if (!sourceRow || !Number.isInteger(h) || h <= 0) refuse('FREE_STOW_SOURCE_STOCK_MISSING');
  for (const r of truth) {
    const values = [r.on_hand_quantity, r.available_quantity, r.reserved_quantity, r.committed_quantity].map(Number);
    if (values.some(n => !Number.isInteger(n) || n < 0 || n > FREE_STOW_INT_MAX) || values[1] !== values[0] - values[2]) refuse('FREE_STOW_STOCK_INCONSISTENT');
    if (values[3] || (purpose !== 'free_stow' && values[2]))
      refuse('FREE_STOW_STOCK_RESERVED');
  }
  const ledger: string[] = [];
  for (const code of codes) {
    const p: any = await physical(trx, shopId, variantId, code).sum({ quantity: 'quantity_delta' }).first();
    const all: any = await trx('inventory_movements').where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: code }).count({ entries: '*' }).first();
    const reservation: any = await trx('inventory_movements').where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: code }).whereIn('movement_type', ['reservation_hold', 'reservation_release']).sum({ quantity: 'quantity_delta' }).first();
    if (Number(p?.quantity ?? 0) !== (code === codes[0] ? h : d) || Number(reservation?.quantity ?? 0) !==
      (purpose === 'free_stow'
        ? Number(truth.find(r => r.location_code === code)?.reserved_quantity ?? 0)
        : 0)) refuse('FREE_STOW_STOCK_INCONSISTENT');
    ledger.push(String(all.entries));
  }
  let representation: QuantityFreeStowBody['representation'], countAnchor: string | undefined, proof: unknown;
  if (members.length === 0) {
    if (source.type !== 'bin' || await trx('inventory_units').where({ shop_id: shopId, lasyncro_variant_id: variantId }).first()
      || await trx('receive_job_lines').where({ shop_id: shopId, lasyncro_variant_id: variantId }).where('quantity_accepted', '>', 0).first()
      || await trx('inventory_movements').where({ shop_id: shopId, lasyncro_variant_id: variantId, reference_type: 'inventory_unit' }).first()
      || await trx('inventory_recount_lines as l').join('inventory_recount_tasks as t', 't.recount_task_id', 'l.recount_task_id').where({ 'l.shop_id': shopId, 'l.lasyncro_variant_id': variantId, 't.purpose': 'opening_inventory' }).where('l.counted_quantity', '>', 0).first()) refuse('FREE_STOW_AGGREGATE_IDENTITY_UNPROVEN');
    const a = await aggregateProof(trx, shopId, variantId, codes[0], h), b = destination ? await aggregateProof(trx, shopId, variantId, codes[1], d) : undefined;
    if (d > 0 && a.origin !== b?.origin) refuse('FREE_STOW_AGGREGATE_PROVENANCE_MIXED');
    representation = 'aggregate_counted'; countAnchor = a.origin; proof = [a, b];
  } else {
    if (members.length !== h || !scanText(variant.barcode) || members.some(u => source.type === 'warehouse' ? u.status !== 'received' || u.current_location_code !== null : u.status !== 'stowed')) refuse('FREE_STOW_COHORT_CARDINALITY_OR_LABEL_REQUIRED');
    await memberProof(trx, shopId, variantId, members, purpose);
    if (destination) {
      const destUnits = await trx('inventory_units').where({ shop_id: shopId, lasyncro_variant_id: variantId, current_location_code: codes[1] }).select('id', 'status', 'identity_unverified', 'held_placed_at');
      if (destUnits.length !== d || destUnits.some(u => u.status !== 'stowed' || u.identity_unverified !== false || u.held_placed_at != null)) refuse('FREE_STOW_DESTINATION_MIXED');
    }
    const current = await sourceQuery().orderBy('id').select('id');
    if (JSON.stringify(current.map(u => u.id)) !== JSON.stringify(members.map(u => u.id))) refuse('FREE_STOW_COHORT_CHANGED');
    representation = 'whole_cohort'; proof = members.map(u => [u.id, u.lasyncro_unit_id, u.version, u.receive_job_line_id, u.recount_line_id]);
  }
  // Source fingerprint stays stable across destination selection; commit still
  // checks the existing complete destination-bound fingerprint under its locks.
  const sourceCustodyVersion = createHash('sha256').update(JSON.stringify([variantId, codes[0], source.warehouse_id, representation,
    representation === 'aggregate_counted' ? (proof as unknown[])[0] : proof, ledger[0], [sourceRow.location_code, sourceRow.version, sourceRow.on_hand_quantity]])).digest('hex');
  const available = purpose === 'free_stow'
    ? Number(sourceRow.available_quantity)
    : h;

  if (available < 1 ||
      (representation === 'whole_cohort' && available < h))
    refuse('FREE_STOW_STOCK_RESERVED');

  let max = available, enforced = false, custodyVersion = sourceCustodyVersion;
  if (destination) {
    const occupancy: any = await trx('inventory_truth').where({ shop_id: shopId, location_code: codes[1] }).sum({ total: 'on_hand_quantity' }).first();
    if (await trx('inventory_truth').where({ shop_id: shopId, location_code: codes[1] }).where('on_hand_quantity', '<', 0).first()) refuse('FREE_STOW_STOCK_INCONSISTENT');
    enforced = await isLocationCapacityEnforced(trx, shopId);
    const remaining = enforced && destination.max_capacity != null ? Number(destination.max_capacity) - Number(occupancy.total ?? 0) : FREE_STOW_INT_MAX;
    max = Math.min(available, FREE_STOW_INT_MAX - d, remaining);
    if (!Number.isSafeInteger(max) || max < 1 || (representation === 'whole_cohort' && max < h)) refuse('LOCATION_CAPACITY_EXCEEDED');
    await assertStowLocationCapacity(trx, { shopId, locationCode: codes[1], incomingQuantity: representation === 'whole_cohort' ? h : 1, enforced });
    custodyVersion = createHash('sha256').update(JSON.stringify([variantId, codes, source.warehouse_id, representation, proof, ledger, truth.map(r => [r.location_code, r.version, r.on_hand_quantity]), enforced, destination.max_capacity, String(occupancy.total)])).digest('hex');
  }
  const product = await trx('products').where({ shop_id: shopId, lasyncro_product_id: variant.lasyncro_product_id }).first('title');
  const snapshot = { source_location: codes[0], destination_location: codes[1], variant_id: variantId, representation, quantity_max: max, source_custody_version: sourceCustodyVersion,
    ...(representation === 'whole_cohort' ? { quantity_required: h } : {}), custody_version: custodyVersion,
    product_title: product?.title, variant_title: variant.title, image_url: variant.image_url, sku: variant.sku,
    members, countAnchor, before: [h, d], enforced };
  if (destination && representation === 'whole_cohort') {
    // Fixed-width placeholder only for byte sizing; nothing is persisted or
    // submitted before the operator explicitly confirms an immutable intent.
    const sizing: QuantityFreeStowBody = { operation_id: '00000000-0000-4000-8000-000000000000', mode: 'quantity', representation,
      source_scan: codes[0], destination_scan: codes[1], product_scan: productScan, variant_id: variantId, quantity: h, custody_version: custodyVersion };
    freeStowRecordedOutcome(shopId, actorId, sizing, quantityResult(snapshot, sizing, shopId));
  }
  return snapshot;
}
export async function moveFreeStow(trx: Knex.Transaction, shopId: number, actorId: number, body: FreeStowBody) {
  if (!('mode' in body)) return moveExactFreeStow(trx, shopId, actorId, body);
  if (!parseFreeStowBody(body)) refuse('FREE_STOW_INVALID_REQUEST', 400);
  await lockStowDestinationHierarchy(trx, shopId);
  await assertScanActOperationOpen(trx,shopId,actorId,'free-stow',body.operation_id);
  const prior = await trx('free_stow_operations').where({ shop_id: shopId, operation_id: body.operation_id }).first();
  if (prior) {
    if (prior.operator_id !== actorId || Object.keys(prior.request).length !== Object.keys(body).length || Object.keys(body).some(k => prior.request[k] !== (body as any)[k])) refuse('FREE_STOW_REPLAY_CONFLICT');
    freeStowRecordedOutcome(shopId, actorId, body, prior.result); return prior.result;
  }
  await assertMayStartWork(trx, shopId, actorId);
  const c = await inspectFreeStowQuantity(trx, shopId, body.source_scan, body.destination_scan, body.product_scan, actorId);
  if (c.source_location !== body.source_scan || c.destination_location !== body.destination_scan || c.variant_id !== body.variant_id || c.representation !== body.representation || c.custody_version !== body.custody_version) refuse('FREE_STOW_CUSTODY_CHANGED');
  if (body.quantity > c.quantity_max || (c.representation === 'whole_cohort' && body.quantity !== c.quantity_required)) refuse('FREE_STOW_QUANTITY_INELIGIBLE');
  const q = body.quantity, now = new Date();
  const result = quantityResult(c, body, shopId);
  const debitId = result.debit_movement_id, creditId = result.credit_movement_id;
  freeStowRecordedOutcome(shopId, actorId, body, result); // actual complete GET bytes, before any write
  await assertStowLocationCapacity(trx, { shopId, locationCode: c.destination_location, incomingQuantity: q, enforced: c.enforced });
  const where = { shop_id: shopId, lasyncro_variant_id: body.variant_id };
  if (await trx('inventory_truth').where({ ...where, location_code: c.source_location }).where('committed_quantity', 0)
    .whereRaw('on_hand_quantity - reserved_quantity >= ?', [q])
    .where('on_hand_quantity', '>=', q).where('available_quantity', '>=', q)
    .update({ on_hand_quantity: trx.raw('on_hand_quantity - ?', [q]), available_quantity: trx.raw('available_quantity - ?', [q]), updated_at: now, last_evaluated_at: now }) !== 1) refuse('FREE_STOW_SOURCE_CHANGED');
  await trx('inventory_truth').insert({ ...where, location_code: c.destination_location, on_hand_quantity: q, available_quantity: q, reserved_quantity: 0, committed_quantity: 0, last_evaluated_at: now })
    .onConflict(['shop_id', 'lasyncro_variant_id', 'location_code']).merge({ on_hand_quantity: trx.raw('inventory_truth.on_hand_quantity + ?', [q]), available_quantity: trx.raw('inventory_truth.available_quantity + ?', [q]), updated_at: now, last_evaluated_at: now });
  for (const [leg, id, code, delta] of [['debit', debitId, c.source_location, -q], ['credit', creditId, c.destination_location, q]] as const) await trx('inventory_movements').insert({
    ...where, lasyncro_inventory_movement_id: id, device_event_id: uuidv5(`${shopId}:${body.operation_id}:${leg}:device`, NS), movement_type: 'location_transfer', quantity_delta: delta,
    location_code: code, reference_type: 'free_stow', reference_id: body.operation_id, platform: 'wms', triggered_by: 'stow', operator_id: actorId, occurred_at: trx.raw('clock_timestamp()') });
  if (c.representation === 'whole_cohort') {
    const moved = await trx('inventory_units').where({ shop_id: shopId, lasyncro_variant_id: body.variant_id }).whereIn('id', c.members.map(u => u.id))
      .update({ status: 'stowed', current_location_code: c.destination_location, updated_at: trx.raw("GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')") });
    if (moved !== q) refuse('FREE_STOW_COHORT_CHANGED');
    for (const member of c.members) await writeAuditLog(trx, { shopId, operatorId: actorId, actionType: 'stow_confirm', entityType: 'inventory_unit', entityId: member.lasyncro_unit_id, metadata: { operation_id: body.operation_id, verification: result.verification } });
  } else await writeAuditLog(trx, { shopId, operatorId: actorId, actionType: 'stow_confirm', entityType: 'variant', entityId: body.variant_id, metadata: result });
  await trx('free_stow_operations').insert({ shop_id: shopId, operation_id: body.operation_id, operator_id: actorId, request: body, result });
  await enqueueShopSnapshotJob(trx, shopId); return result;
}

function quantityResult(c: { representation: QuantityFreeStowBody['representation']; source_location: string; destination_location: string; variant_id: string; custody_version: string; members: any[]; countAnchor?: string; before: number[] }, body: QuantityFreeStowBody, shopId: number) {
  const debitId = uuidv5(`${shopId}:${body.operation_id}:debit`, NS), creditId = uuidv5(`${shopId}:${body.operation_id}:credit`, NS);
  const result = { context: 'free_stow', operation_id: body.operation_id, mode: body.mode, representation: body.representation,
    source_location: c.source_location, destination_location: c.destination_location, variant_id: c.variant_id, quantity: body.quantity,
    custody_version: c.custody_version, verification: c.representation === 'aggregate_counted' ? 'aggregate_count' : 'whole_cohort_count',
    scanned_unit_ids: [], ...(c.representation === 'whole_cohort' ? { member_ids: c.members.map(u => u.id) } : { count_anchor: c.countAnchor }),
    before: c.before, after: [c.before[0] - body.quantity, c.before[1] + body.quantity], debit_movement_id: debitId, credit_movement_id: creditId };
  return result;
}

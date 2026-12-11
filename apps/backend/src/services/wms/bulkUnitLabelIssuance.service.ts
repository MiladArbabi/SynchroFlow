import type { Knex } from 'knex';
import { identifyScan } from './scanIdentification.service.js';
import { generateUnitLabelsForUnits } from './unitLabelPdf.service.js';
import { markUnitLabelPrinted } from './inventoryUnit.service.js';
import { lockReceiveJob } from './receiveWorkflowLock.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export class UnitLabelIssuanceError extends Error {
  constructor(public readonly code: string, public readonly status = 409) { super(code); }
}
const refuse = (code: string, status = 409): never => { throw new UnitLabelIssuanceError(code, status); };

export interface IssueUnitLabelsInput {
  shopId: number; operatorId: number; operationId: string;
  variantId?: string; scan?: string; locationCode: string; quantity: number;
}

/** Issued identities, including pending physical attachment. No session state. */
export async function readUnitLabelIssuance(trx: Knex.Transaction, shopId: number, operationId: string) {
  if (!UUID.test(operationId)) refuse('UNIT_LABEL_OPERATION_INVALID', 400);
  return trx('unit_label_issuances as i')
    .join('inventory_units as u', function () { this.on('u.id', '=', 'i.unit_id').andOn('u.shop_id', '=', 'i.shop_id'); })
    .where({ 'i.shop_id': shopId, 'i.operation_id': operationId })
    .orderBy('u.lasyncro_unit_id')
    .select('i.operator_id', 'i.variant_id', 'i.scan_value', 'i.location_code', 'i.requested_quantity', 'i.stock_version',
      'i.acknowledged_at', 'u.lasyncro_unit_id');
}

export async function listPendingUnitLabelIssuances(trx: Knex.Transaction, shopId: number, operatorId: number) {
  return trx('unit_label_issuances').where({ shop_id: shopId, operator_id: operatorId })
    .whereNull('acknowledged_at').groupBy('operation_id', 'variant_id', 'location_code')
    .orderBy('operation_id').select('operation_id', 'variant_id', 'location_code')
    .count({ pending_count: '*' });
}

/** Read-only physical coverage for one verified variant and location. */
export async function readUnitLabelStock(trx: Knex.Transaction, shopId: number, variantId: string, locationCode: string) {
  if (!UUID.test(variantId) || !locationCode || locationCode.length > 255) refuse('UNIT_LABEL_REQUEST_INVALID', 400);
  const [truth, units, awaiting] = await Promise.all([
    trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: locationCode })
      .first('on_hand_quantity'),
    trx('inventory_units').where({ shop_id: shopId, lasyncro_variant_id: variantId,
      current_location_code: locationCode, status: 'stowed' })
      .count({ identified_count: '*' })
      .count({ physically_labeled_count: trx.raw('CASE WHEN label_printed_at IS NOT NULL THEN 1 END') }).first(),
    trx('unit_label_issuances as i').join('inventory_units as u', function () {
      this.on('u.id', '=', 'i.unit_id').andOn('u.shop_id', '=', 'i.shop_id');
    }).where({ 'i.shop_id': shopId, 'i.variant_id': variantId,
      'u.current_location_code': locationCode, 'u.status': 'stowed' })
      .count({ issued_count: '*' })
      .count({ count: trx.raw(
        'CASE WHEN i.acknowledged_at IS NULL AND i.location_code = u.current_location_code THEN 1 END'
      ) }).first(),
  ]);
  return { total_stock: Number(truth?.on_hand_quantity ?? 0),
    physically_labeled: Number(units?.physically_labeled_count ?? 0),
    identified_units: Number(units?.identified_count ?? 0),
    issued_units: Number(awaiting?.issued_count ?? 0),
    awaiting_attachment: Number(awaiting?.count ?? 0) };
}

export async function listUnitLabelHistory(trx: Knex.Transaction, shopId: number, filters: {
  query?: string; stage?: 'awaiting_attachment' | 'partially_attached' | 'attached';
  operatorId?: number; from?: string; to?: string; page: number; variantId?: string;
}) {
  const { query, stage, operatorId, from, to, page, variantId } = filters;
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000 ||
      (operatorId !== undefined && (!Number.isSafeInteger(operatorId) || operatorId < 1)) ||
      (variantId && !UUID.test(variantId)) || (query && query.length > 255)) refuse('UNIT_LABEL_HISTORY_FILTER_INVALID', 400);
  const resolved = query ? await identifyScan(trx, shopId, query) : null;
  const variantIds = (resolved?.matches ?? []).flatMap(m => m.kind === 'product' ? [m.variant_id] : []);
  const base = () => {
    const q = trx('unit_label_issuances as i')
      .join('inventory_units as iu', function () { this.on('iu.id', '=', 'i.unit_id').andOn('iu.shop_id', '=', 'i.shop_id'); })
      .leftJoin('variants as v', function () { this.on('v.lasyncro_variant_id', '=', 'i.variant_id').andOn('v.shop_id', '=', 'i.shop_id'); })
      .leftJoin('products as p', function () { this.on('p.lasyncro_product_id', '=', 'v.lasyncro_product_id').andOn('p.shop_id', '=', 'v.shop_id'); })
      .leftJoin('users as actor', function () { this.on('actor.id', '=', 'i.operator_id').andOn('actor.shop_id', '=', 'i.shop_id'); })
      .where({ 'i.shop_id': shopId });
    if (variantId) q.andWhere('i.variant_id', variantId);
    if (operatorId) q.andWhere('i.operator_id', operatorId);
    if (from) q.andWhere('i.issued_at', '>=', from);
    if (to) q.andWhere('i.issued_at', '<', to);
    if (query) q.andWhere(b => b.whereExists(
      trx('unit_label_issuances as matched_i')
        .join('inventory_units as matched_u', function () {
          this.on('matched_u.id', '=', 'matched_i.unit_id')
            .andOn('matched_u.shop_id', '=', 'matched_i.shop_id');
        })
        .whereRaw('matched_i.shop_id = i.shop_id')
        .whereRaw('matched_i.operation_id = i.operation_id')
        .whereILike('matched_u.lasyncro_unit_id', `%${query}%`)
        .select(trx.raw('1'))
    )
      .orWhereILike('i.scan_value', `%${query}%`).orWhereILike('p.title', `%${query}%`)
      .orWhereILike('v.title', `%${query}%`).orWhereILike('v.sku', `%${query}%`)
      .orWhereILike('v.barcode', `%${query}%`).orWhereILike('v.lasyncro_barcode', `%${query}%`)
      .orWhereIn('i.variant_id', variantIds));
    return q.groupBy('i.operation_id', 'i.operator_id', 'i.variant_id', 'i.location_code', 'i.requested_quantity',
      'actor.first_name', 'actor.last_name', 'actor.email', 'p.title', 'v.title');
  };
  const grouped = base().select('i.operation_id', 'i.operator_id', 'i.variant_id', 'i.location_code', 'i.requested_quantity',
    'actor.first_name', 'actor.last_name', 'actor.email', 'p.title as product_name', 'v.title as variant_name')
    .min({ issued_at: 'i.issued_at' }).max({ last_attachment_at: 'i.acknowledged_at' })
    .count({ issued_count: '*' }).count({ attached_count: trx.raw('CASE WHEN i.acknowledged_at IS NOT NULL THEN 1 END') });
  const staged = trx.from(grouped.as('history'));
  if (stage === 'awaiting_attachment') staged.where('attached_count', 0);
  if (stage === 'partially_attached') staged.where('attached_count', '>', 0).whereRaw('attached_count < issued_count');
  if (stage === 'attached') staged.whereRaw('attached_count = issued_count');
  const [total, operators] = await Promise.all([
    staged.clone().count({ count: '*' }).first(),
    trx('unit_label_issuances as i').leftJoin('users as u', function () {
      this.on('u.id', '=', 'i.operator_id').andOn('u.shop_id', '=', 'i.shop_id');
    }).where({ 'i.shop_id': shopId }).distinct('i.operator_id', 'u.first_name', 'u.last_name', 'u.email').orderBy('i.operator_id'),
  ]);
  const rows = await staged.orderBy('issued_at', 'desc').orderBy('operation_id', 'desc').limit(5).offset((page - 1) * 5);
  return { total: Number(total?.count ?? 0), page, page_size: 5,
    operators: operators.map((o: any) => ({ id: o.operator_id, name: [o.first_name, o.last_name].filter(Boolean).join(' ').trim() || o.email || null })),
    items: rows.map((r: any) => ({
    operation_id: r.operation_id, operator_id: r.operator_id,
    operator_name: [r.first_name, r.last_name].filter(Boolean).join(' ').trim() || r.email || null,
    product_name: r.product_name ?? null, variant_name: r.variant_name === 'Default Title' ? null : r.variant_name ?? null,
    variant_id: r.variant_id, location_code: r.location_code, quantity: Number(r.requested_quantity),
    issued_at: r.issued_at, last_attachment_at: r.last_attachment_at,
    attached_count: Number(r.attached_count), issued_count: Number(r.issued_count),
    lifecycle_stage: 'stored_inventory' as const,
    stage: Number(r.attached_count) === 0 ? 'awaiting_attachment'
      : Number(r.attached_count) === Number(r.issued_count) ? 'attached' : 'partially_attached',
  })) };
}

export async function issueUnitLabels(trx: Knex.Transaction, input: IssueUnitLabelsInput) {
  const { shopId, operatorId, operationId, variantId, scan, locationCode, quantity } = input;
  if (typeof operationId !== 'string' || !UUID.test(operationId) ||
      (variantId !== undefined && (typeof variantId !== 'string' || !UUID.test(variantId))) ||
      (scan !== undefined && typeof scan !== 'string') || (!variantId && !scan))
    refuse('UNIT_LABEL_REQUEST_INVALID', 400);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 500) refuse('UNIT_LABEL_QUANTITY_INVALID', 400);
  if (typeof locationCode !== 'string' || !locationCode || locationCode.length > 255 || locationCode.trim() !== locationCode)
    refuse('UNIT_LABEL_LOCATION_INVALID', 400);
  if (scan && (scan.length > 255 || scan.trim() !== scan || /[\u0000-\u001f\u007f]/.test(scan))) refuse('UNIT_LABEL_SCAN_INVALID', 400);
  // Only identical retries share an operation. This advisory lock has per-operation scope.
  await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [`unit-label:${shopId}:${operationId}`]);
  const prior = await readUnitLabelIssuance(trx, shopId, operationId);
  if (prior.length) {
    if (prior.length !== quantity || prior.some((r: any) => r.operator_id !== operatorId ||
        (variantId && r.variant_id !== variantId) || (r.scan_value ?? null) !== (scan ?? null) ||
        r.location_code !== locationCode || Number(r.requested_quantity) !== quantity)) refuse('UNIT_LABEL_RETRY_CONFLICT');
    return prior;
  }
  let resolved = variantId;
  if (scan) {
    const identity = await identifyScan(trx, shopId, scan);
    const match = identity.matches[0];
    if (identity.status !== 'found' || !match || match.kind !== 'product')
      throw new UnitLabelIssuanceError('UNIT_LABEL_SCAN_AMBIGUOUS');
    resolved = match.variant_id;
    if (variantId && variantId !== resolved) refuse('UNIT_LABEL_VARIANT_MISMATCH');
  }
  if (!resolved || !UUID.test(resolved)) refuse('UNIT_LABEL_VARIANT_INVALID', 400);
  const location = await trx('warehouse_locations').where({ shop_id: shopId, location_code: locationCode, active: true }).first('type');
  if (!location || !['bin', 'warehouse'].includes(location.type)) refuse('UNIT_LABEL_LOCATION_INELIGIBLE');
  // A short row-lock window chooses identities. The same lock order is used by Pick and Free Stow.
  const units = await trx('inventory_units').where({ shop_id: shopId, lasyncro_variant_id: resolved,
      status: 'stowed', current_location_code: locationCode, identity_unverified: false })
    .whereNull('label_printed_at').whereNull('held_placed_at').whereNull('quarantined_from_location')
    .orderBy('id').forUpdate().select('id', 'lasyncro_unit_id');
  // Read claims after the unit locks: a concurrent issuer may have committed while we waited.
  const claimed = units.length ? await trx('unit_label_issuances').where({ shop_id: shopId })
    .whereIn('unit_id', units.map((u: any) => u.id)).pluck('unit_id') : [];
  const free = units.filter((u: any) => !claimed.includes(u.id));
  if (free.length < quantity) refuse('UNIT_LABEL_ELIGIBLE_QUANTITY_CHANGED');
  // NOWAIT prevents a truth->unit writer from deadlocking with this unit->truth path.
  let truth: any;
  try {
    truth = await trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: resolved, location_code: locationCode })
      .forUpdate().noWait().first('on_hand_quantity', 'available_quantity', 'reserved_quantity', 'committed_quantity', 'updated_at');
  } catch (error) {
    if ((error as { code?: string })?.code === '55P03') refuse('UNIT_LABEL_STOCK_BUSY');
    throw error;
  }
  if (!truth || Number(truth.reserved_quantity) !== 0 || Number(truth.committed_quantity) !== 0 ||
      Number(truth.on_hand_quantity) < units.length || Number(truth.available_quantity) < quantity || !truth.updated_at)
    refuse('UNIT_LABEL_STOCK_INELIGIBLE');
  const chosen = free.slice(0, quantity);
  await trx('unit_label_issuances').insert(chosen.map((u: any) => ({
    shop_id: shopId, unit_id: u.id, operation_id: operationId, operator_id: operatorId,
    variant_id: resolved, scan_value: scan ?? null, location_code: locationCode,
    requested_quantity: quantity, stock_version: truth.updated_at,
  })));
  return readUnitLabelIssuance(trx, shopId, operationId);
}

export async function renderIssuedUnitLabels(trx: Knex.Transaction, shopId: number, operatorId: number, operationId: string) {
  const rows = await readUnitLabelIssuance(trx, shopId, operationId);
  if (!rows.length) refuse('UNIT_LABEL_ISSUANCE_NOT_FOUND', 404);
  if (rows.some((r: any) => r.operator_id !== operatorId)) refuse('UNIT_LABEL_ISSUANCE_FORBIDDEN', 403);
  const ids = rows.filter((r: any) => r.acknowledged_at == null).map((r: any) => r.lasyncro_unit_id as string);
  if (!ids.length) refuse('UNIT_LABEL_ALREADY_ACKNOWLEDGED');
  const units = await trx('inventory_units')
    .where({ shop_id: shopId })
    .whereIn('lasyncro_unit_id', ids)
    .orderBy('id').forUpdate().select('*');

  if (units.length !== ids.length || units.some(u =>
      u.status !== 'stowed' ||
      u.current_location_code !== rows[0].location_code ||
      u.lasyncro_variant_id !== rows[0].variant_id ||
      u.identity_unverified !== false ||
      u.held_placed_at != null ||
      u.quarantined_from_location != null ||
      u.label_printed_at != null))
    refuse('UNIT_LABEL_CUSTODY_CHANGED');

  let truth: any;
  try {
    truth = await trx('inventory_truth').where({
      shop_id: shopId,
      lasyncro_variant_id: rows[0].variant_id,
      location_code: rows[0].location_code,
    }).forUpdate().noWait()
      .first('updated_at', 'reserved_quantity', 'committed_quantity');
  } catch (error) {
    if ((error as { code?: string })?.code === '55P03')
      refuse('UNIT_LABEL_STOCK_BUSY');
    throw error;
  }

  if (!truth || Number(truth.reserved_quantity) !== 0 ||
      Number(truth.committed_quantity) !== 0 ||
      new Date(truth.updated_at).getTime() !==
        new Date(rows[0].stock_version).getTime())
    refuse('UNIT_LABEL_STOCK_CHANGED');

  return generateUnitLabelsForUnits(trx, shopId, ids);
}

/** The operator attests that one exact printed LSU was physically attached. */
export async function acknowledgeIssuedUnitLabel(
  trx: Knex.Transaction, shopId: number, operatorId: number, operationId: string, unitId: string,
) {
  if (!UUID.test(operationId) || !unitId.startsWith('LSU-')) refuse('UNIT_LABEL_REQUEST_INVALID', 400);
  // L1 locks Receive parent before the unit. Follow that order when applicable.
  const peek = await trx('unit_label_issuances as i')
    .join('inventory_units as u', function () { this.on('u.id', '=', 'i.unit_id').andOn('u.shop_id', '=', 'i.shop_id'); })
    .leftJoin('receive_job_lines as l', function () { this.on('l.receive_job_line_id', '=', 'u.receive_job_line_id').andOn('l.shop_id', '=', 'u.shop_id'); })
    .where({ 'i.shop_id': shopId, 'i.operation_id': operationId, 'u.lasyncro_unit_id': unitId })
    .first('l.receive_job_id');
  if (!peek) refuse('UNIT_LABEL_ISSUANCE_NOT_FOUND', 404);
  if (peek.receive_job_id) await lockReceiveJob(trx, shopId, peek.receive_job_id);
  const row = await trx('unit_label_issuances as i')
    .join('inventory_units as u', function () { this.on('u.id', '=', 'i.unit_id').andOn('u.shop_id', '=', 'i.shop_id'); })
    .where({ 'i.shop_id': shopId, 'i.operation_id': operationId, 'u.lasyncro_unit_id': unitId })
    .forUpdate().first('i.unit_id', 'i.operator_id', 'i.variant_id', 'i.location_code',
      'i.stock_version', 'i.acknowledged_at', 'u.status', 'u.current_location_code', 'u.identity_unverified',
      'u.label_printed_at', 'u.held_placed_at', 'u.quarantined_from_location', 'u.lasyncro_variant_id');
  if (!row) refuse('UNIT_LABEL_ISSUANCE_NOT_FOUND', 404);
  if (row.operator_id !== operatorId) refuse('UNIT_LABEL_ISSUANCE_FORBIDDEN', 403);
  if (row.acknowledged_at) return { lasyncro_unit_id: unitId, acknowledged: true, replayed: true };
  if (row.status !== 'stowed' || row.current_location_code !== row.location_code ||
      row.lasyncro_variant_id !== row.variant_id || row.identity_unverified !== false ||
      row.label_printed_at || row.held_placed_at || row.quarantined_from_location)
    refuse('UNIT_LABEL_CUSTODY_CHANGED');
  let truth: any;
  try {
    truth = await trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: row.variant_id,
      location_code: row.location_code }).forUpdate().noWait()
      .first('on_hand_quantity', 'reserved_quantity', 'committed_quantity', 'updated_at');
  } catch (error) {
    if ((error as { code?: string })?.code === '55P03') refuse('UNIT_LABEL_STOCK_BUSY');
    throw error;
  }
  if (!truth || Number(truth.reserved_quantity) !== 0 || Number(truth.committed_quantity) !== 0 ||
      new Date(truth.updated_at).getTime() !== new Date(row.stock_version).getTime()) refuse('UNIT_LABEL_STOCK_CHANGED');
  await markUnitLabelPrinted(trx, shopId, unitId);
  await trx('unit_label_issuances').where({ shop_id: shopId, unit_id: row.unit_id }).whereNull('acknowledged_at')
    .update({ acknowledged_at: new Date() });
  return { lasyncro_unit_id: unitId, acknowledged: true, replayed: false };
}

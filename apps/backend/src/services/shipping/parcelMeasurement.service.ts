import type { Knex } from 'knex';

/**
 * SF-SHIP-S3-LABEL-INTELLIGENCE-001 (S3-3) — reliable parcel measurements (owner ruling D1).
 * ---------------------------------------------------------------------------------------
 * Weight:  an actual measured weight (latest pack_parcel_measurements row) takes precedence. Otherwise it is
 *          calculated: the parcel's packaging tare + Σ(quantity × Shopify variant weight) over the parcel's
 *          verified contents in the CURRENT verification epoch (each confirmed scan is allocated to exactly one
 *          parcel, so no unit is counted twice). Items Shopify marks requiresShipping=false are excluded; an
 *          unknown requiresShipping counts as shippable. Any missing input → no weight (never a default).
 * Dims:    actual measured dimensions, else the parcel's packaging profile dimensions, else missing.
 * The returned snapshot is what a purchase attempt freezes as its evidence.
 */

export type ParcelMeasurementSnapshot = {
  parcel_id: string;
  parcel_sequence: number;
  weight_g: number;
  weight_basis: 'actual' | 'calculated';
  length_mm: number; width_mm: number; height_mm: number;
  dimensions_basis: 'actual' | 'packaging_profile';
  packaging_profile_id: string | null;
  tare_weight_g: number | null;
  actual_measurement_id: string | null;
  verification_epoch: string | null;
  contents: Array<{ lasyncro_variant_id: string; sku: string | null; quantity: number; unit_weight_g: number | null;
    requires_shipping: boolean | null; measurement_source_updated_at: string | null }>;
  computed_at: string;
};

export type MissingMeasurement =
  | { kind: 'packaging_tare' } | { kind: 'dimensions' }
  /** C02: the contents weigh more than the packaging's stated maximum load — its size cannot be trusted. */
  | { kind: 'packaging_unsuitable'; max_load_g: number; weight_g: number }
  | { kind: 'variant_weight'; lasyncro_variant_id: string; sku: string | null; title: string | null };

export type ParcelMeasurementResult =
  | { status: 'ready'; snapshot: ParcelMeasurementSnapshot }
  | { status: 'missing'; parcel_id: string; parcel_sequence: number; missing: MissingMeasurement[] }
  | { status: 'not_measurable'; parcel_id: string; reason: 'parcel_not_closed' | 'parcel_not_found' | 'parcel_empty' };

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export async function computeParcelMeasurement(trx: Knex.Transaction, shopId: number, parcelId: string): Promise<ParcelMeasurementResult> {
  const parcel = await trx('pack_parcels').where({ id: parcelId, shop_id: shopId })
    .first('id', 'sequence', 'status', 'lasyncro_order_id', 'pick_batch_id', 'packaging_profile_id');
  if (!parcel) return { status: 'not_measurable', parcel_id: parcelId, reason: 'parcel_not_found' };
  if (parcel.status !== 'closed') return { status: 'not_measurable', parcel_id: parcelId, reason: 'parcel_not_closed' };

  const ows = await trx('order_warehouse_status as ows').where({ 'ows.lasyncro_order_id': parcel.lasyncro_order_id })
    .first(trx.raw("to_jsonb(ows)->>'pack_verification_epoch' AS epoch"));
  const epoch: string | null = ows?.epoch ?? null;
  const contents = await trx('pack_parcel_contents as c')
    .join('pack_scan_log as s', 's.scan_id', 'c.scan_id')
    .leftJoin('variants as v', function joinVariant() {
      this.on('v.lasyncro_variant_id', '=', 's.lasyncro_variant_id').andOn('v.shop_id', '=', 'c.shop_id');
    })
    .where({ 'c.shop_id': shopId, 'c.parcel_id': parcelId })
    .whereRaw('c.verification_epoch::text IS NOT DISTINCT FROM ?::text', [epoch])
    .select('s.lasyncro_variant_id', 'c.quantity', 'v.sku', 'v.title', 'v.weight_g', 'v.requires_shipping',
      trx.raw('v.measurement_source_updated_at::text AS measurement_source_updated_at'));
  if (contents.length === 0) return { status: 'not_measurable', parcel_id: parcelId, reason: 'parcel_empty' };

  const actual = await trx('pack_parcel_measurements').where({ shop_id: shopId, parcel_id: parcelId })
    .orderBy('measured_at', 'desc').first('id', 'weight_g', 'length_mm', 'width_mm', 'height_mm');
  // Latest actual values per field: weight and dimensions may be recorded separately.
  const actualWeight = await trx('pack_parcel_measurements').where({ shop_id: shopId, parcel_id: parcelId })
    .whereNotNull('weight_g').orderBy('measured_at', 'desc').first('id', 'weight_g');
  const actualDims = await trx('pack_parcel_measurements').where({ shop_id: shopId, parcel_id: parcelId })
    .whereNotNull('length_mm').orderBy('measured_at', 'desc').first('id', 'length_mm', 'width_mm', 'height_mm');
  const profile = parcel.packaging_profile_id
    ? await trx('packaging_profiles').where({ id: parcel.packaging_profile_id, shop_id: shopId })
      .first('id', 'length_mm', 'width_mm', 'height_mm', 'tare_weight_g', 'max_load_g')
    : null;

  // Aggregate by variant (one line can arrive as several scans).
  const byVariant = new Map<string, ParcelMeasurementSnapshot['contents'][number] & { title: string | null }>();
  for (const r of contents) {
    const cur = byVariant.get(r.lasyncro_variant_id);
    if (cur) { cur.quantity += Number(r.quantity); continue; }
    byVariant.set(r.lasyncro_variant_id, {
      lasyncro_variant_id: r.lasyncro_variant_id, sku: r.sku ?? null, title: r.title ?? null, quantity: Number(r.quantity),
      unit_weight_g: num(r.weight_g), requires_shipping: r.requires_shipping ?? null,
      measurement_source_updated_at: r.measurement_source_updated_at ?? null,
    });
  }
  const lines = [...byVariant.values()];
  const missing: MissingMeasurement[] = [];

  let weight: number | null = null;
  let weightBasis: ParcelMeasurementSnapshot['weight_basis'] = 'actual';
  if (actualWeight) {
    weight = Number(actualWeight.weight_g);
  } else {
    weightBasis = 'calculated';
    const tare = num(profile?.tare_weight_g);
    if (tare === null) missing.push({ kind: 'packaging_tare' });
    let sum = 0;
    for (const l of lines) {
      if (l.requires_shipping === false) continue;
      if (l.unit_weight_g === null) {
        missing.push({ kind: 'variant_weight', lasyncro_variant_id: l.lasyncro_variant_id, sku: l.sku, title: l.title });
      } else {
        sum += l.unit_weight_g * l.quantity;
      }
    }
    if (tare !== null && !missing.some((m) => m.kind === 'variant_weight')) weight = Math.round((tare + sum) * 1000) / 1000;
    if (weight !== null && weight <= 0) { weight = null; missing.push({ kind: 'packaging_tare' }); }
  }

  let dims: { l: number; w: number; h: number } | null = null;
  let dimsBasis: ParcelMeasurementSnapshot['dimensions_basis'] = 'actual';
  if (actualDims) dims = { l: Number(actualDims.length_mm), w: Number(actualDims.width_mm), h: Number(actualDims.height_mm) };
  else if (profile?.length_mm != null) {
    dims = { l: Number(profile.length_mm), w: Number(profile.width_mm), h: Number(profile.height_mm) };
    dimsBasis = 'packaging_profile';
  } else missing.push({ kind: 'dimensions' });
  // C02 suitability (reliable data only): packaging sized for less than the package weighs is not used for size.
  const maxLoad = num(profile?.max_load_g);
  if (dimsBasis === 'packaging_profile' && dims && maxLoad !== null && weight !== null && weight > maxLoad) {
    dims = null;
    missing.push({ kind: 'packaging_unsuitable', max_load_g: maxLoad, weight_g: weight });
  }

  if (missing.length > 0 || weight === null || dims === null) {
    return { status: 'missing', parcel_id: parcelId, parcel_sequence: Number(parcel.sequence), missing };
  }
  return {
    status: 'ready',
    snapshot: {
      parcel_id: parcelId, parcel_sequence: Number(parcel.sequence),
      weight_g: weight, weight_basis: weightBasis,
      length_mm: dims.l, width_mm: dims.w, height_mm: dims.h, dimensions_basis: dimsBasis,
      packaging_profile_id: profile?.id ?? null, tare_weight_g: num(profile?.tare_weight_g),
      actual_measurement_id: actual?.id ?? null, verification_epoch: epoch,
      contents: lines.map(({ title: _t, ...l }) => l),
      computed_at: new Date().toISOString(),
    },
  };
}

export class ParcelMeasurementError extends Error {
  constructor(readonly code: 'PARCEL_MEASUREMENT_INVALID' | 'PARCEL_NOT_FOUND' | 'PARCEL_NOT_MEASURABLE', message: string) {
    super(message); this.name = 'ParcelMeasurementError';
  }
}

/**
 * Record an actual measurement (append-only, audited). Weight in grams and/or all three dimensions in mm.
 * Allowed for an open or closed parcel of this order; a discarded parcel is refused.
 */
export async function recordParcelMeasurement(trx: Knex.Transaction, p: {
  shopId: number; userId: number; orderId: string; parcelId: string;
  weight_g?: unknown; length_mm?: unknown; width_mm?: unknown; height_mm?: unknown;
}) {
  const posInt = (v: unknown, max: number) => (v === undefined || v === null || v === '' ? null
    : Number.isFinite(Number(v)) && Number(v) > 0 && Number(v) <= max ? Number(v) : NaN);
  const weight = posInt(p.weight_g, 1_000_000_000);
  const l = posInt(p.length_mm, 10_000); const w = posInt(p.width_mm, 10_000); const h = posInt(p.height_mm, 10_000);
  const dims = [l, w, h];
  if ([weight, ...dims].some((v) => Number.isNaN(v))) throw new ParcelMeasurementError('PARCEL_MEASUREMENT_INVALID', 'Measurements must be positive numbers (grams, millimetres).');
  const dimsGiven = dims.filter((v) => v !== null).length;
  if (dimsGiven !== 0 && dimsGiven !== 3) throw new ParcelMeasurementError('PARCEL_MEASUREMENT_INVALID', 'Give all three dimensions or none.');
  if (weight === null && dimsGiven === 0) throw new ParcelMeasurementError('PARCEL_MEASUREMENT_INVALID', 'Give a weight, dimensions or both.');
  if (dims.some((v) => v !== null && !Number.isInteger(v))) throw new ParcelMeasurementError('PARCEL_MEASUREMENT_INVALID', 'Dimensions are whole millimetres.');

  const parcel = await trx('pack_parcels').where({ id: p.parcelId, shop_id: p.shopId, lasyncro_order_id: p.orderId })
    .first('id', 'status', 'sequence', 'pick_batch_id');
  if (!parcel) throw new ParcelMeasurementError('PARCEL_NOT_FOUND', 'Parcel not found for this order.');
  if (parcel.status === 'discarded') throw new ParcelMeasurementError('PARCEL_NOT_MEASURABLE', 'This parcel was discarded.');
  const [row] = await trx('pack_parcel_measurements').insert({
    shop_id: p.shopId, parcel_id: parcel.id, lasyncro_order_id: p.orderId, pick_batch_id: parcel.pick_batch_id,
    weight_g: weight, length_mm: l, width_mm: w, height_mm: h, measured_by: p.userId,
  }).returning(['id', 'weight_g', 'length_mm', 'width_mm', 'height_mm', 'measured_at']);
  await trx('operator_audit_log').insert({
    shop_id: p.shopId, operator_id: p.userId, action_type: 'pack_parcel_measurement', entity_type: 'pack_parcel', entity_id: parcel.id,
    metadata: JSON.stringify({ lasyncro_order_id: p.orderId, sequence: Number(parcel.sequence), measurement_id: row.id,
      weight_g: weight, length_mm: l, width_mm: w, height_mm: h }),
    occurred_at: trx.fn.now(),
  });
  return { measurement: row };
}

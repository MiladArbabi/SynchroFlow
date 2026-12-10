/**
 * SF-SHIP-S3-LABEL-INTELLIGENCE-001 — shared fixture: make packed parcel orders label-ready under the S3 contract
 * (customer delivery commitment, merchant rule, reliable parcel measurement). Used by the S3 suite and by the
 * pre-S3 label-safety suites, whose purchase/reuse/reconciliation assertions are unchanged.
 * Disposable DB only (callers assert PGDATABASE).
 */
import { withTenant } from '@lasyncro/backend-core/db.js';

export const S3_SERVICE_CODE = 'S3_STD';

export async function setShippingRules(shopId: number, carrierCode: string, providerServiceCode = 'usps_priority', extra: Record<string, unknown> = {}) {
  await withTenant(shopId, async (trx) => {
    const values = {
      allow_provider_rules: false, unmapped_action: 'refuse', optimize: 'cheapest',
      mappings: JSON.stringify([{ match: { code: S3_SERVICE_CODE }, action: 'service', carrier_code: carrierCode, service_code: providerServiceCode }]),
      ...extra,
    };
    const existing = await trx('shop_shipping_rules').where({ shop_id: shopId }).first('shop_id');
    if (existing) await trx('shop_shipping_rules').where({ shop_id: shopId }).update(values);
    else await trx('shop_shipping_rules').insert({ shop_id: shopId, ...values });
  });
}

export async function setCommitment(shopId: number, orderId: string, over: Record<string, unknown> = {}) {
  await withTenant(shopId, (trx) => trx('order_delivery_commitments').insert({
    shop_id: shopId, lasyncro_order_id: orderId, commitment_kind: 'shipping', method_type: 'SHIPPING',
    service_code: S3_SERVICE_CODE, service_title: 'Standard', service_source: 'shopify', shipping_lines: '[]',
    source_kind: 'rest_webhook', source_updated_at: new Date().toISOString(), ...over,
  }).onConflict(['shop_id', 'lasyncro_order_id']).merge([...new Set(['commitment_kind', 'method_type', 'service_code', 'service_title',
    'service_source', 'shipping_lines', 'source_kind', 'source_updated_at', ...Object.keys(over).filter((k) => k !== 'shop_id' && k !== 'lasyncro_order_id')])]));
}

export async function measureParcels(shopId: number, userId: number, orderId: string, m = { weight_g: 500, length_mm: 200, width_mm: 150, height_mm: 100 }) {
  await withTenant(shopId, async (trx) => {
    const parcels = await trx('pack_parcels').where({ shop_id: shopId, lasyncro_order_id: orderId }).whereNot('status', 'discarded')
      .select('id', 'pick_batch_id');
    for (const p of parcels) {
      await trx('pack_parcel_measurements').insert({ shop_id: shopId, parcel_id: p.id, lasyncro_order_id: orderId,
        pick_batch_id: p.pick_batch_id, measured_by: userId, ...m });
    }
  });
}

/** Commitment + rule + actual measurement for every parcel of the given orders. */
export async function makeLabelReady(shopId: number, userId: number, orderIds: string[], carrierCode = 'shippo') {
  await setShippingRules(shopId, carrierCode);
  for (const o of orderIds) {
    await setCommitment(shopId, o);
    await measureParcels(shopId, userId, o);
  }
}

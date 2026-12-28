import type { Knex } from 'knex';
import { evaluateStockProtectionForShop } from '../inventory/stockProtectionMonitoring.js';
import { lowStockAlertKey } from './lowStockAlertAction.js';

const HISTORICAL_REPLENISHMENT_ALERT_TYPES = [
  'low_stock_reorder',
  'stockout_risk',
  'reorder_warning',
] as const;

type StockProtectionSeverity = 'critical' | 'warning' | 'info';

type StockProtectionEvaluation = Awaited<ReturnType<typeof evaluateStockProtectionForShop>>[number];
type ActiveStockProtectionTreatment = Extract<
  StockProtectionEvaluation['treatment'],
  'reorder_now' | 'finish_reorder' | 'receive_inbound' | 'complete_setup'
>;

const ACTIVE_STOCK_PROTECTION_TREATMENTS: ReadonlySet<ActiveStockProtectionTreatment> = new Set([
  'reorder_now',
  'finish_reorder',
  'receive_inbound',
  'complete_setup',
]);

function severityForUrgency(reorderUrgency: StockProtectionEvaluation['reorder_urgency']): StockProtectionSeverity {
  if (reorderUrgency === 'critical') return 'critical';
  if (reorderUrgency === 'warning' || reorderUrgency === 'planning_data_required') return 'warning';
  return 'info';
}

function isActiveTreatment(treatment: StockProtectionEvaluation['treatment'] | string): boolean {
  return ACTIVE_STOCK_PROTECTION_TREATMENTS.has(treatment as ActiveStockProtectionTreatment);
}

function titleForEvaluation(evaluation: StockProtectionEvaluation): string {
  switch (evaluation.treatment) {
    case 'reorder_now':
      return 'Reorder needed';
    case 'finish_reorder':
      return 'Reorder started, not finished';
    case 'receive_inbound':
      return 'Incoming stock ready to receive';
    case 'complete_setup':
      return 'Reorder details missing';
    default:
      return 'No reorder needed';
  }
}

function messageForEvaluation(evaluation: StockProtectionEvaluation): string {
  switch (evaluation.treatment) {
    case 'reorder_now':
      return 'This product needs reordering to protect future orders.';
    case 'finish_reorder':
      return 'A reorder for this product has been started but not finished.';
    case 'receive_inbound':
      return 'Incoming stock for this product is ready to receive.';
    case 'complete_setup':
      return 'This product is missing details needed to recommend a reorder.';
    default:
      return 'This product no longer needs a reorder action.';
  }
}

async function resolveCanonicalRows(
  trx: Knex.Transaction,
  shopId: number,
  variantIds?: string[],
): Promise<number> {
  const query = trx('alerts')
    .where({
      shop_id: shopId,
      alert_type: 'stock_protection',
      entity_type: 'variant',
      is_active: true,
    })
    .update({
      is_active: false,
      resolved_at: trx.fn.now(),
      updated_at: trx.fn.now(),
    });

  if (variantIds !== undefined) {
    if (variantIds.length === 0) return 0;
    query.whereIn('entity_id', variantIds);
  }

  return query;
}

async function resolveHistoricalRows(trx: Knex.Transaction, shopId: number): Promise<number> {
  return trx('alerts')
    .where({ shop_id: shopId, is_active: true })
    .whereIn('alert_type', HISTORICAL_REPLENISHMENT_ALERT_TYPES)
    // INV-02: the aggregator owns this row and closes it itself.
    .whereNot({ alert_key: lowStockAlertKey(shopId) })
    .update({
      is_active: false,
      resolved_at: trx.fn.now(),
      updated_at: trx.fn.now(),
    });
}

export async function syncStockProtectionAlertsForShop(
  trx: Knex.Transaction,
  shopId: number,
  variantIds?: string[],
): Promise<void> {
  if (variantIds !== undefined && variantIds.length === 0) {
    return;
  }

  const evaluations = await evaluateStockProtectionForShop(trx, shopId, variantIds);
  const evaluatedVariantIds = evaluations.map((evaluation) => evaluation.lasyncro_variant_id);

  for (const evaluation of evaluations) {
    const variantId = evaluation.lasyncro_variant_id;
    const active = isActiveTreatment(evaluation.treatment);

    await trx('alerts')
      .insert({
        shop_id: shopId,
        alert_key: `stock_protection:${variantId}`,
        source: 'stock_protection',
        alert_type: 'stock_protection',
        severity: severityForUrgency(evaluation.reorder_urgency),
        title: titleForEvaluation(evaluation),
        message: messageForEvaluation(evaluation),
        entity_type: 'variant',
        entity_id: variantId,
        treatment: evaluation.treatment,
        is_active: active,
        resolved_at: active ? null : trx.fn.now(),
        category: 'stock_reorder',
        audience: 'all',
        updated_at: trx.fn.now(),
      })
      .onConflict(['shop_id', 'alert_key'])
      .merge({
        source: 'stock_protection',
        alert_type: 'stock_protection',
        severity: severityForUrgency(evaluation.reorder_urgency),
        title: titleForEvaluation(evaluation),
        message: messageForEvaluation(evaluation),
        entity_type: 'variant',
        entity_id: variantId,
        treatment: evaluation.treatment,
        is_active: active,
        resolved_at: active ? null : trx.fn.now(),
        dismissed_at: active ? null : trx.raw('"alerts"."dismissed_at"'),
        category: 'stock_reorder',
        audience: 'all',
        updated_at: trx.fn.now(),
      });
  }

  const staleQuery = trx('alerts')
    .where({
      shop_id: shopId,
      alert_type: 'stock_protection',
      entity_type: 'variant',
      is_active: true,
    })
    .update({
      is_active: false,
      resolved_at: trx.fn.now(),
      updated_at: trx.fn.now(),
    });

  if (variantIds !== undefined) {
    staleQuery.whereIn('entity_id', variantIds);
  }
  if (evaluatedVariantIds.length > 0) {
    staleQuery.whereNotIn('entity_id', evaluatedVariantIds);
  }
  if (evaluatedVariantIds.length > 0 || variantIds === undefined) {
    await staleQuery;
  } else {
    await resolveCanonicalRows(trx, shopId, variantIds);
  }

  if (variantIds === undefined) {
    await resolveHistoricalRows(trx, shopId);
  }
}

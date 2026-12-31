import type { Knex } from 'knex';
import {
  EFFECTIVE_ORDER_DEMAND_SQL, getUnreleasedDemandByVariant, unreleasedDemand, waitingOrderNeeds,
} from './effectiveOrderDemand.js';
import { releaseCapacityTotals, readReleaseCapacity, sumReleaseCapacityByVariant } from './releaseCapacity.service.js';
import { orderPoolRankingSql, ordersForPool, releasableOrder } from '../orders/orderPoolEligibility.js';
import { pendingDeliveryQuantitySql } from '../purchasing/purchasingEvidence.js';
import { requireProblemCenterAccess } from '../permissions/problemCenterAccess.service.js';
import { RECOUNT_PROTECTED_ZONE_TYPES } from '../wms/inventoryRecount.service.js';
import { computeVariantPlanning, type DemandVelocity } from '../demand/demandIntelligence.service.js';
import { RELIABLE_INBOUND_PO_STATUSES } from './purchaseOrderStatusGroups.js';
import { readUncountedItems } from './openingCountState.js';
import { resolveStockNextStep, type StockNextStep, type StockRecordStep } from './stockNextStep.js';

/**
 * INV-01: the stock figures behind a shortage (INV-EXCEPTION-01 contract,
 * section 2). Read-only. Problem Bin stock, drafts and planned orders are kept
 * apart from what is available and from what is on the way, so nothing covers
 * the same need twice.
 */

export type StockViewer = {
  userId: number | null;
  /** Owner or admin. Operators never receive PO, draft or order details. */
  canPurchase: boolean;
  /** Planned orders belong to purchasing.sourcing (Growth and up). */
  canPlan: boolean;
  /** Days left and suggestions belong to demand.forecasting (Growth and up), for owners and admins. */
  canForecast?: boolean;
};

export type StockDelivery = {
  stage: 'arrived' | 'on_the_way';
  quantity: number;
  /** Calendar date (YYYY-MM-DD) of the whole PO, or null. */
  expectedDate: string | null;
  partReceived: boolean;
  poId?: string;
  poNumber?: string | null;
};

export type StockSupply = {
  available: number;
  /** The opening count has not reached this item: `available` and `short` are not known yet. */
  uncounted?: true;
  belowZero: Array<{ locationCode: string; quantity: number }>;
  needed: number;
  short: number;
  arrived: number;
  onTheWay: number;
  deliveries: StockDelivery[];
  /** Found units already on their way back to a shelf. */
  toPutAway: number;
  /** Absent without Problem Center access. */
  problemBin?: { quantity: number; unverified: boolean; taskId: string | null };
  draft?: number;
  planned?: number;
  toOrder?: number;
};

/** What the forecast says about one item. A value it does not know is null, never 0. */
export type StockForecast = {
  urgency: DemandVelocity['reorder_urgency'];
  daysLeft: number | null;
  soldPerDay: number | null;
  confidence: DemandVelocity['demand_confidence'];
  leadTimeDays: number | null;
  suggested: number | null;
  coverageDays: number | null;
};

const forecastOf = (row: DemandVelocity): StockForecast => ({
  urgency: row.reorder_urgency, daysLeft: row.days_of_stock_remaining,
  soldPerDay: row.velocity_per_day > 0 ? row.velocity_per_day : null, confidence: row.demand_confidence,
  leadTimeDays: row.supplier_lead_time_days, suggested: row.suggested_reorder_qty, coverageDays: row.target_coverage_days,
});

export type StockPosition = {
  supply: StockSupply;
  /** Absent without demand.forecasting, and for an item that was never stocked or sold. */
  forecast?: StockForecast;
  stockRecord: StockRecordStep | null;
  nextStep: StockNextStep;
};

/** The fixed low-stock rule, as in Items: active, with recorded stock, 3 or fewer available. */
export const LOW_STOCK_MAX = 3;

/** Part-received POs still have stock to come, so they count as on the way. */
const ON_THE_WAY_STATUSES = ['ordered', 'confirmed', 'in_production', 'partially_received'];
const ARRIVED_STATUS = 'shipped';

/** Cases about units somebody set aside. Missing-unit and count cases hold nothing. */
const HELD_STOCK_CASES = ['order_cancelled', 'order_amended', 'repackaging_required', 'quarantined_unit', 'wrong_item'];

/**
 * B1: what is already bought but left out of the forecast's suggestion. Arrived
 * stock counts whatever its date; the rest only when it comes inside the period
 * the suggestion covers, as the forecast treats its own inbound.
 */
const notInSuggestion = (inbound: PoLine[], coverageDays: number | null) => inbound
  .filter((l) => !(RELIABLE_INBOUND_PO_STATUSES as readonly string[]).includes(l.status))
  .filter((l) => l.status === ARRIVED_STATUS || l.days_out === null || coverageDays === null || Number(l.days_out) <= coverageDays)
  .reduce((sum, l) => sum + Number(l.quantity), 0);

/** Units that orders ahead of this one in the Order Pool still need. */
async function readNeedAhead(
  trx: Knex.Transaction, shopId: number, orderId: string, variantIds: string[],
): Promise<Map<string, number>> {
  const settings = await trx('shop_operational_settings').where({ shop_id: shopId }).first('fulfillment_sla_hours');
  const ranked = ordersForPool(trx, shopId).select(
    'o.lasyncro_order_id',
    trx.raw(`ROW_NUMBER() OVER (ORDER BY ${orderPoolRankingSql(settings?.fulfillment_sla_hours)}) AS place`),
  );
  const rows = await trx.with('pool', ranked)
    .from('pool')
    .join('order_revenue_units as oru', 'oru.lasyncro_order_id', 'pool.lasyncro_order_id')
    .whereIn('oru.lasyncro_variant_id', variantIds)
    .whereRaw('pool.place < (SELECT place FROM pool WHERE lasyncro_order_id = ?)', [orderId])
    .groupBy('oru.lasyncro_variant_id')
    .select('oru.lasyncro_variant_id as variant_id', trx.raw(`COALESCE(SUM(${EFFECTIVE_ORDER_DEMAND_SQL}), 0) AS needed`));
  return new Map(rows.map((r: { variant_id: string; needed: string }) => [r.variant_id, Number(r.needed)]));
}

type PoLine = {
  variant_id: string; po_id: string; po_number: string | null; status: string; expected: string | null; days_out: number | null; quantity: string | number;
};

/** One row per PO and item: arrived, on the way or draft. */
function readPoLines(trx: Knex.Transaction, shopId: number, variantIds?: string[]) {
  const draftQty = 'GREATEST(poli.quantity_ordered - poli.quantity_received, 0)';
  const quantity = `SUM(CASE WHEN po.status = 'draft' THEN ${draftQty} ELSE ${pendingDeliveryQuantitySql()} END)`;
  return trx('purchase_order_line_items as poli')
    .join('purchase_orders as po', 'po.id', 'poli.po_id')
    .where('po.shop_id', shopId)
    .modify(q => { if (variantIds) q.whereIn('poli.lasyncro_variant_id', variantIds); })
    .whereIn('po.status', ['draft', ARRIVED_STATUS, ...ON_THE_WAY_STATUSES])
    .groupBy('poli.lasyncro_variant_id', 'po.id', 'po.po_number', 'po.status', 'po.expected_delivery_date', 'po.created_at')
    .havingRaw(`${quantity} > 0`)
    // to_char keeps the calendar date; a JS Date would shift it by time zone.
    .orderByRaw(`(po.status = '${ARRIVED_STATUS}') DESC, po.expected_delivery_date ASC NULLS LAST, po.created_at ASC, po.id ASC`)
    .select('poli.lasyncro_variant_id as variant_id', 'po.id as po_id', 'po.po_number', 'po.status',
      trx.raw(`to_char(po.expected_delivery_date, 'YYYY-MM-DD') AS expected`),
      trx.raw('po.expected_delivery_date - CURRENT_DATE AS days_out'), trx.raw(`${quantity} AS quantity`));
}

type HeldStock = { quantity: number; unverified: boolean; taskId: string | null; toPutAway: number };

/**
 * Stock physically held in a Problem Bin with an open case. A unit is counted
 * once however many records mention it, and only when its presence is proven.
 */
async function readProblemBin(trx: Knex.Transaction, shopId: number, variantIds: string[]): Promise<Map<string, HeldStock>> {
  const tasks = await trx('problem_center_tasks as t')
    .leftJoin('inventory_units as u', function () {
      this.on('u.shop_id', 't.shop_id').andOn('u.lasyncro_unit_id', 't.lasyncro_unit_id');
    })
    .where('t.shop_id', shopId)
    .whereIn('t.lasyncro_variant_id', variantIds)
    .whereIn('t.status', ['open', 'investigating'])
    .orderBy('t.created_at').orderBy('t.problem_task_id')
    .select('t.problem_task_id as task_id', 't.lasyncro_variant_id as variant_id', 't.lasyncro_unit_id as unit_id', 't.exception_type',
      trx.raw('t.source::text AS source'),
      trx.raw(`EXISTS (SELECT 1 FROM stow_tasks st WHERE st.shop_id = t.shop_id AND st.source_task_id = t.problem_task_id
        AND st.trigger = 'receive_recovery' AND st.status::text IN ('pending', 'in_progress')) AS stowing`),
      trx.raw(`(
        EXISTS (SELECT 1 FROM problem_bin_physical_presence p WHERE p.shop_id = t.shop_id
          AND p.lasyncro_unit_id = t.lasyncro_unit_id AND p.collected_at IS NULL)
        OR (NOT EXISTS (SELECT 1 FROM problem_bin_physical_presence p WHERE p.shop_id = t.shop_id AND p.lasyncro_unit_id = t.lasyncro_unit_id)
          AND (EXISTS (SELECT 1 FROM problem_bin_custody_events e WHERE e.shop_id = t.shop_id AND e.problem_task_id = t.problem_task_id
              AND e.lasyncro_unit_id = t.lasyncro_unit_id AND e.problem_bin_location = u.current_location_code)
            OR EXISTS (SELECT 1 FROM receive_held_custody_events r WHERE r.shop_id = t.shop_id AND r.problem_task_id = t.problem_task_id
              AND r.lasyncro_unit_id = t.lasyncro_unit_id AND r.location_code = u.current_location_code)))
      ) AS present`));

  const registrations = await trx('problem_bin_registration_operations as r')
    .leftJoin('problem_bin_registration_balances as b', function () {
      this.on('b.shop_id', 'r.shop_id').andOn('b.registration_id', 'r.operation_id');
    })
    .where('r.shop_id', shopId)
    .whereRaw(`r.result->>'variant_id' = ANY(?)`, [variantIds])
    .whereNotExists(trx('problem_bin_registration_resolutions as x').select(trx.raw('1'))
      .whereRaw('x.shop_id = r.shop_id AND x.registration_id = r.operation_id AND r.lasyncro_unit_id IS NOT NULL'))
    .select('r.lasyncro_unit_id as unit_id', 'b.remaining_quantity', trx.raw(`r.result->>'variant_id' AS variant_id`),
      trx.raw(`(SELECT array_agg(m.lasyncro_unit_id::text) FROM problem_bin_registration_members m
        WHERE m.shop_id = r.shop_id AND m.registration_id = r.operation_id) AS members`));

  const held = new Map<string, { units: Set<string>; lots: number; unverified: boolean; taskId: string | null; stowing: Set<string> }>();
  const of = (variantId: string) => {
    if (!held.has(variantId)) held.set(variantId, { units: new Set(), lots: 0, unverified: false, taskId: null, stowing: new Set() });
    return held.get(variantId)!;
  };
  const provenTask = new Set<string>();
  for (const t of tasks) {
    const entry = of(t.variant_id);
    if (t.stowing) { entry.stowing.add(t.unit_id ?? t.task_id); continue; }
    if (t.unit_id && t.present) {
      entry.units.add(t.unit_id);
      if (!provenTask.has(t.variant_id)) { entry.taskId = t.task_id; provenTask.add(t.variant_id); }
    } else if (t.source !== 'reconciliation' && HELD_STOCK_CASES.includes(t.exception_type)) {
      entry.unverified = true;
      entry.taskId ??= t.task_id;
    }
  }
  for (const r of registrations) {
    const entry = of(r.variant_id);
    if (r.unit_id) entry.units.add(r.unit_id);
    else if (Number(r.remaining_quantity ?? 0) > 0) {
      if (r.members?.length) for (const unit of r.members) entry.units.add(unit);
      else entry.lots += Number(r.remaining_quantity);
    }
  }
  return new Map([...held].map(([variantId, h]) => {
    for (const unit of h.stowing) h.units.delete(unit);
    return [variantId, { quantity: h.units.size + h.lots, unverified: h.unverified, taskId: h.taskId, toPutAway: h.stowing.size }];
  }));
}

/** The count to open, or whether this item has recorded stock that can be counted. */
async function readStockRecords(
  trx: Knex.Transaction, shopId: number, variantIds: string[], viewer: StockViewer, belowZero: Set<string>, uncounted: Set<string>,
): Promise<Map<string, StockRecordStep>> {
  const steps = new Map<string, StockRecordStep>();
  const counts = await openCounts(trx, shopId, variantIds)
    .orderBy('t.created_at').orderBy('t.recount_task_id')
    .distinct('l.lasyncro_variant_id as variant_id', 't.recount_task_id', 't.created_at', 't.assigned_to', 't.claimed_by',
      trx.raw('t.status::text AS status'));
  for (const count of counts) {
    const review = count.status === 'manual_review';
    const owner = count.status === 'dispatched' ? count.assigned_to : count.claimed_by;
    // Someone else's count cannot be opened by an operator, nor reviewed.
    if (!viewer.canPurchase && (review || (owner !== null && owner !== viewer.userId))) continue;
    const current = steps.get(count.variant_id);
    if (current && !(current.type === 'review_count' && !review)) continue;
    steps.set(count.variant_id, {
      type: review ? 'review_count' : 'open_count', countTaskId: count.recount_task_id, warning: belowZero.has(count.variant_id),
    });
  }
  if (!viewer.canPurchase) return steps;

  // Same eligibility as a variant_set count: recorded stock in the default warehouse, outside Problem Bins.
  const countable = await trx('inventory_truth as it')
    .join('warehouse_locations as wl', function () {
      this.on('wl.shop_id', 'it.shop_id').andOn('wl.location_code', 'it.location_code');
    })
    .join('warehouses as w', 'w.warehouse_id', 'wl.warehouse_id')
    .where({ 'it.shop_id': shopId, 'w.shop_id': shopId, 'w.is_default': true, 'wl.active': true })
    .whereIn('it.lasyncro_variant_id', variantIds)
    .whereNot('it.on_hand_quantity', 0)
    .where((q) => { q.whereNull('wl.zone_type').orWhereNotIn('wl.zone_type', [...RECOUNT_PROTECTED_ZONE_TYPES]); })
    .distinct('it.lasyncro_variant_id as variant_id');
  for (const { variant_id } of countable) {
    if (!steps.has(variant_id)) steps.set(variant_id, { type: 'count', warning: belowZero.has(variant_id) });
  }
  // Nothing recorded: the opening count finds it; afterwards a found item is counted in the bin the merchant names.
  for (const variantId of variantIds) {
    if (!steps.has(variantId)) steps.set(variantId, { type: uncounted.has(variantId) ? 'opening_count' : 'count_in_bin', warning: false });
  }
  return steps;
}

export async function readStockPositions(
  trx: Knex.Transaction,
  input: {
    shopId: number;
    /** Absent when the item is opened from Items, a purchase order or an alert. */
    orderId?: string;
    variantIds: string[]; orderNeed: Map<string, number>; viewer: StockViewer;
    /** Already calculated for the whole shop; otherwise read for these items. */
    planning?: DemandVelocity[];
  },
): Promise<Map<string, StockPosition>> {
  const { shopId, orderId, variantIds, orderNeed, viewer } = input;
  if (variantIds.length === 0) return new Map();

  const available = sumReleaseCapacityByVariant(await readReleaseCapacity(trx, { shopId, variantIds, lock: 'none' }));
  const needed = await getUnreleasedDemandByVariant(trx, shopId, variantIds);
  // Only matters where stock covers every waiting order: does something else hold one back?
  const covered = variantIds.filter(id => (needed.get(id) ?? 0) > 0 && (available.get(id) ?? 0) >= (needed.get(id) ?? 0));
  const heldBack = new Set<string>(await unreleasedDemand(trx, shopId, covered)
    .whereRaw(`(${EFFECTIVE_ORDER_DEMAND_SQL}) > 0`).whereRaw('? IS NOT TRUE', [releasableOrder(trx, shopId)])
    .distinct().pluck('oru.lasyncro_variant_id'));
  const ahead = orderId ? await readNeedAhead(trx, shopId, orderId, variantIds) : new Map<string, number>();
  const stocked = new Set<string>(orderId ? [] : await trx('inventory_truth as it')
    .join('variants as v', function () { this.on('v.shop_id', 'it.shop_id').andOn('v.lasyncro_variant_id', 'it.lasyncro_variant_id'); })
    .where({ 'it.shop_id': shopId, 'v.status': 'active' }).whereIn('it.lasyncro_variant_id', variantIds).pluck('it.lasyncro_variant_id'));
  const poLines: PoLine[] = await readPoLines(trx, shopId, variantIds);
  const negatives = await trx('inventory_truth').where({ shop_id: shopId }).whereIn('lasyncro_variant_id', variantIds)
    .where('on_hand_quantity', '<', 0).orderBy('location_code')
    .select('lasyncro_variant_id as variant_id', 'location_code', 'on_hand_quantity');
  const queued: Array<{ variant_id: string; quantity: string | number }> = viewer.canPlan && viewer.canPurchase
    ? await trx('reorder_requests').where({ shop_id: shopId, status: 'pending' }).whereIn('lasyncro_variant_id', variantIds)
      .groupBy('lasyncro_variant_id').select('lasyncro_variant_id as variant_id').sum({ quantity: 'qty_requested' })
    : [];

  let binVisible = viewer.userId !== null;
  if (viewer.userId !== null) {
    try { await requireProblemCenterAccess(trx, shopId, viewer.userId, false, false); }
    catch (error) {
      if ((error as { errorCode?: string }).errorCode !== 'PROBLEM_CENTER_ACCESS_FORBIDDEN') throw error;
      binVisible = false;
    }
  }
  const bins = await readProblemBin(trx, shopId, variantIds);
  const uncounted = await readUncountedItems(trx, shopId, variantIds);
  const records = await readStockRecords(trx, shopId, variantIds, viewer,
    new Set(negatives.map((n: { variant_id: string }) => n.variant_id)), uncounted);

  const planning = viewer.canForecast ? input.planning ?? await computeVariantPlanning(trx, shopId, variantIds) : [];
  const forecasts = new Map(planning.map((row) => [row.lasyncro_variant_id, row]));

  const linesByVariant = new Map<string, PoLine[]>();
  for (const line of poLines) {
    const group = linesByVariant.get(line.variant_id) ?? [];
    group.push(line);
    linesByVariant.set(line.variant_id, group);
  }
  const plannedByVariant = new Map(queued.map(q => [q.variant_id, Number(q.quantity)]));
  return new Map(variantIds.map((variantId) => {
    const lines = linesByVariant.get(variantId) ?? [];
    const drafts = lines.filter((l) => l.status === 'draft');
    const inbound = lines.filter((l) => l.status !== 'draft');
    const total = (rows: PoLine[]) => rows.reduce((sum, l) => sum + Number(l.quantity), 0);
    const arrivedLines = inbound.filter((l) => l.status === ARRIVED_STATUS);
    const comingLines = inbound.filter((l) => l.status !== ARRIVED_STATUS);

    const inStock = available.get(variantId) ?? 0;
    const need = needed.get(variantId) ?? 0;
    const short = Math.max(0, need - inStock);
    const arrived = total(arrivedLines);
    const onTheWay = total(comingLines);
    const draft = total(drafts);
    const planned = plannedByVariant.get(variantId) ?? 0;
    const toOrder = Math.max(0, short - arrived - onTheWay - draft - planned);
    const bin = bins.get(variantId) ?? { quantity: 0, unverified: false, taskId: null, toPutAway: 0 };
    const problemBin = binVisible ? { quantity: bin.quantity, unverified: bin.unverified, taskId: bin.taskId } : null;
    const stockRecord = records.get(variantId) ?? null;
    const needAhead = ahead.get(variantId) ?? 0;
    const forecast = forecasts.get(variantId);

    const supply: StockSupply = {
      available: inStock,
      ...(uncounted.has(variantId) ? { uncounted: true as const } : {}),
      belowZero: negatives.filter((n: { variant_id: string }) => n.variant_id === variantId)
        .map((n: { location_code: string; on_hand_quantity: number }) => ({ locationCode: n.location_code, quantity: Number(n.on_hand_quantity) })),
      needed: need, short, arrived, onTheWay, toPutAway: bin.toPutAway,
      deliveries: inbound.map((l) => ({
        stage: l.status === ARRIVED_STATUS ? 'arrived' : 'on_the_way',
        quantity: Number(l.quantity), expectedDate: l.expected, partReceived: l.status === 'partially_received',
        ...(viewer.canPurchase ? { poId: String(l.po_id), poNumber: l.po_number } : {}),
      })),
      ...(problemBin ? { problemBin } : {}),
      ...(viewer.canPurchase ? { draft, ...(uncounted.has(variantId) ? {} : { toOrder }) } : {}),
      ...(viewer.canPurchase && viewer.canPlan ? { planned } : {}),
    };
    const nextStep = resolveStockNextStep({
      short, arrived, arrivedPoId: arrivedLines[0] ? String(arrivedLines[0].po_id) : null,
      onTheWay, onTheWayPoId: comingLines[0] ? String(comingLines[0].po_id) : null,
      draft, draftPoId: drafts[0] ? String(drafts[0].po_id) : null, planned, toOrder,
      uncounted: uncounted.has(variantId), problemBin, stockRecord, canPurchase: viewer.canPurchase,
      ...(!orderId && need === 0 ? { idle: stocked.has(variantId) && inStock <= LOW_STOCK_MAX ? 'low' as const : 'enough' as const } : {}),
      // Inside an order the question is that order, not what to buy ahead.
      ...(!orderId && forecast?.reorder_signal && forecast.suggested_reorder_qty ? {
        suggested: forecast.suggested_reorder_qty, notInSuggestion: notInSuggestion(inbound, forecast.target_coverage_days),
      } : {}),
      ordersReady: !heldBack.has(variantId),
      olderOrdersFirst: needAhead > 0 && inStock < needAhead + (orderNeed.get(variantId) ?? 0),
    });
    return [variantId, { supply, ...(forecast ? { forecast: forecastOf(forecast) } : {}), stockRecord, nextStep }];
  }));
}

function openCounts(trx: Knex.Transaction, shopId: number, variantIds?: string[]) {
  return trx('inventory_recount_lines as l')
    .join('inventory_recount_tasks as t', 't.recount_task_id', 'l.recount_task_id')
    .where('t.shop_id', shopId)
    .modify(q => { if (variantIds) q.whereIn('l.lasyncro_variant_id', variantIds); })
    .whereRaw(`t.status::text IN ('dispatched', 'claimed', 'counting', 'manual_review')`);
}

export const STOCK_VIEWS = ['all', 'needs', 'incoming', 'low', 'reorder'] as const;
export type StockView = typeof STOCK_VIEWS[number];

const URGENCIES = ['critical', 'warning', 'planning_data_required', 'healthy', 'no_velocity'] as const;

/** Each filter is a condition on the `item` rows below. `plan` filters need demand.forecasting, the others purchasing.sourcing. */
const urgencyIs = (urgency: typeof URGENCIES[number]) => ({ plan: 'forecast', where: `urgency = ${URGENCIES.indexOf(urgency)}` } as const);
const STOCK_FILTERS = {
  critical: urgencyIs('critical'),
  soon: urgencyIs('warning'),
  data_missing: urgencyIs('planning_data_required'),
  healthy: urgencyIs('healthy'),
  no_sales: urgencyIs('no_velocity'),
  no_supplier: { plan: 'sourcing', where: 'NOT supplier' },
  no_history: { plan: 'sourcing', where: 'NOT history' },
  not_started: { plan: 'sourcing', where: 'planned = 0 AND draft = 0 AND inbound = 0' },
  planned: { plan: 'sourcing', where: 'planned > 0' },
  draft: { plan: 'sourcing', where: 'draft > 0' },
  ordered: { plan: 'sourcing', where: 'inbound > 0' },
} as const;
export type StockFilter = keyof typeof STOCK_FILTERS;
export const isStockFilter = (value: string): value is StockFilter => Object.prototype.hasOwnProperty.call(STOCK_FILTERS, value);

/**
 * The Sourcing order of work: no supplier, to buy, being bought, on the way,
 * buy ahead. Oldest waiting order first; for buying ahead, most urgent first.
 */
const TO_BUY = 'GREATEST(needed - available - inbound, 0)';
const WORK = `CASE
  WHEN ${TO_BUY} > planned + draft THEN CASE WHEN supplier THEN 1 ELSE 0 END
  WHEN planned + draft > 0 THEN 2
  WHEN needed > available AND inbound > 0 THEN 3
  WHEN urgency <= 1 THEN CASE WHEN supplier THEN 4 ELSE 0 END
  ELSE 5 END`;
const BY_NAME = 'product_title, variant_title, variant_id';
const STOCK_SORTS = {
  name: { plan: null, by: BY_NAME },
  oldest: { plan: 'sourcing', by: 'oldest NULLS LAST, variant_id' },
  short: { plan: 'sourcing', by: `${TO_BUY} DESC, variant_id` },
  soonest: { plan: 'forecast', by: 'days_left NULLS LAST, variant_id' },
  priority: { plan: 'forecast', by: `${WORK}, CASE WHEN ${WORK} < 4 THEN oldest END NULLS LAST,
    CASE WHEN ${WORK} = 4 THEN urgency END, CASE WHEN ${WORK} = 4 THEN days_left END NULLS LAST, variant_id` },
} as const;
export type StockSort = keyof typeof STOCK_SORTS;
export const isStockSort = (value: string): value is StockSort => Object.prototype.hasOwnProperty.call(STOCK_SORTS, value);

type StockListRow = {
  variant_id: string;
  product_title: string | null;
  variant_title: string | null;
  sku: string | null;
  image_url: string | null;
  recorded: boolean;
  supplier: boolean;
};

/** One fact about one item. What a source does not say keeps its neutral value. */
const FACT = {
  product_title: 'NULL::text', variant_title: 'NULL::text', sku: 'NULL::text', image_url: 'NULL::text', listed: 'false',
  recorded: 'false', attention: 'false', incoming: 'false', available: '0::numeric', needed: '0::numeric',
  oldest: 'NULL::timestamptz', inbound: '0::numeric', draft: '0::numeric', planned: '0::numeric',
  supplier: 'false', history: 'false', urgency: 'NULL::int', days_left: 'NULL::int',
};

/** Who can supply an item: bought from an active supplier before, or one is preferred for it. Same as the item panel lists. */
function supplierFacts(trx: Knex.Transaction, shopId: number, fact: (source: Knex.QueryBuilder, id: string, values: Partial<typeof FACT>) => Knex.QueryBuilder) {
  const preferred = (scope: string) => trx('supplier_product_preferences as spp').join('suppliers as s', 's.id', 'spp.supplier_id')
    .where({ 'spp.shop_id': shopId, 's.active': true, 'spp.scope_type': scope, 'v.shop_id': shopId });
  const variants = 'variants as v';
  return [
    fact(trx('purchase_order_line_items as poli').join('purchase_orders as po', 'po.id', 'poli.po_id')
      .leftJoin('suppliers as s', 's.id', 'po.supplier_id').where('po.shop_id', shopId),
    'poli.lasyncro_variant_id', { history: 'true', supplier: 'COALESCE(s.active, false)' }),
    fact(preferred('variant').joinRaw('JOIN variants v ON v.lasyncro_variant_id::text = spp.scope_id'), 'v.lasyncro_variant_id', { supplier: 'true' }),
    fact(preferred('product').joinRaw('JOIN variants v ON v.lasyncro_product_id::text = spp.scope_id'), 'v.lasyncro_variant_id', { supplier: 'true' }),
    fact(preferred('product_type').join('products as p', 'p.product_type', 'spp.scope_id').where('p.shop_id', shopId)
      .join(variants, 'v.lasyncro_product_id', 'p.lasyncro_product_id'), 'v.lasyncro_variant_id', { supplier: 'true' }),
    fact(trx('reorder_requests').where({ shop_id: shopId, status: 'pending' }), 'lasyncro_variant_id', { planned: 'qty_requested' }),
  ];
}

/**
 * Count and page the same filtered set. Only selected variants need detailed evidence.
 * Every fact is a row in one set grouped by item. Joining the per-item totals
 * instead lets a low row estimate turn into a comparison of every item with every total.
 *
 * Views, filters and sorts a plan does not have are left out, never refused:
 * Reorder soon becomes Low.
 */
export async function readStockPage(trx: Knex.Transaction, input: {
  shopId: number; viewer: StockViewer; view: StockView; search: string; page: number; limit: number;
  filters?: StockFilter[]; sort?: StockSort;
}) {
  const { shopId, viewer, search, limit } = input;
  const canPlan = viewer.canPlan && viewer.canPurchase;
  const canForecast = Boolean(viewer.canForecast);
  const allowed = (plan: 'forecast' | 'sourcing' | null) => plan === null || (plan === 'forecast' ? canForecast : canPlan);
  const view: StockView = input.view === 'reorder' && !canForecast ? 'low' : input.view;
  const filters = (input.filters ?? []).filter((key) => allowed(STOCK_FILTERS[key].plan));
  const wanted = input.sort ?? (view === 'reorder' ? 'priority' : 'name');
  const sort: StockSort = allowed(STOCK_SORTS[wanted].plan) ? wanted : 'name';
  // The forecast is calculated in memory for the whole shop, so only when it is asked for.
  const planning = view === 'reorder' || STOCK_SORTS[sort].plan === 'forecast' || filters.some((key) => STOCK_FILTERS[key].plan === 'forecast')
    ? await computeVariantPlanning(trx, shopId) : undefined;

  const columns = Object.keys(FACT) as Array<keyof typeof FACT>;
  const fact = (source: Knex.QueryBuilder, id: string, values: Partial<typeof FACT>) =>
    source.select(trx.raw(`${id} AS variant_id, ${columns.map((c) => `${values[c] ?? FACT[c]} AS ${c}`).join(', ')}`));
  const listed = fact(trx('variants as v')
    .join('products as p', function () {
      this.on('p.lasyncro_product_id', 'v.lasyncro_product_id').andOn('p.shop_id', 'v.shop_id');
    })
    .where({ 'v.shop_id': shopId, 'v.status': 'active', 'p.product_type': 'physical' }),
  'v.lasyncro_variant_id', { product_title: 'p.title', variant_title: 'v.title', sku: 'v.sku', image_url: 'v.image_url', listed: 'true' });
  if (search) {
    listed.whereRaw(`strpos(lower(concat_ws(' ', p.title, v.title, v.sku)), lower(?)) > 0`, [search]);
  }
  const coming = ON_THE_WAY_STATUSES.map((status) => `'${status}'`).join(', ');
  const facts = listed.unionAll([
    fact(trx('inventory_truth').where({ shop_id: shopId }), 'lasyncro_variant_id', { recorded: 'true', attention: 'on_hand_quantity < 0' }),
    fact(trx.from(releaseCapacityTotals(trx, shopId).as('capacity')), 'capacity.lasyncro_variant_id', { available: 'capacity.available' }),
    fact(waitingOrderNeeds(trx, shopId), 'variant_id', { needed: 'needed', oldest: 'created_at' }),
    fact(trx.from(readPoLines(trx, shopId).clearOrder().as('delivery')), 'variant_id', {
      incoming: `status IN (${coming})`,
      inbound: `CASE WHEN status <> 'draft' THEN quantity ELSE 0 END`, draft: `CASE WHEN status = 'draft' THEN quantity ELSE 0 END`,
    }),
    fact(openCounts(trx, shopId), 'l.lasyncro_variant_id', { attention: 'true' }),
    ...(canPlan ? supplierFacts(trx, shopId, fact) : []),
    ...(planning ? [fact(trx.from('plan'), 'plan.id', { urgency: 'plan.urgency', days_left: 'plan.days' })] : []),
  ], true);
  const item = trx.from(facts.as('fact')).groupBy('variant_id').havingRaw('bool_or(listed)')
    .select(trx.raw(`variant_id, max(product_title) AS product_title, max(variant_title) AS variant_title, max(sku) AS sku,
      max(image_url) AS image_url, bool_or(recorded) AS recorded, bool_or(incoming) AS incoming, bool_or(attention) AS attention,
      SUM(available) AS available, SUM(needed) AS needed, min(oldest) AS oldest, SUM(inbound) AS inbound, SUM(draft) AS draft,
      SUM(planned) AS planned, bool_or(supplier) AS supplier, bool_or(history) AS history, max(urgency) AS urgency, max(days_left) AS days_left`));
  const stock = trx.from('item').modify((q) => { for (const key of filters) q.whereRaw(STOCK_FILTERS[key].where); })
    .select('item.*', trx.raw(`recorded AND available <= ? AS low, needed > available OR attention AS needs,
      COALESCE(urgency <= 1, false) AS reorder`, [LOW_STOCK_MAX]));
  const totals = trx.from('stock').select(trx.raw(`(SELECT count(*) FROM item) AS items, count(*) AS total_all, count(*) FILTER (WHERE needs) AS total_needs,
    count(*) FILTER (WHERE incoming) AS total_incoming, count(*) FILTER (WHERE low) AS total_low, count(*) FILTER (WHERE reorder) AS total_reorder`));
  // A page past the end shows the last page.
  const found: Array<Omit<StockListRow, 'variant_id'> & { variant_id: string | null; items: string } & Record<`total_${StockView}`, string>> =
    await trx.with('plan', trx.raw('SELECT * FROM jsonb_to_recordset(?::jsonb) AS plan(id uuid, urgency int, days int)', [
      JSON.stringify((planning ?? []).map((row) => ({
        id: row.lasyncro_variant_id, urgency: URGENCIES.indexOf(row.reorder_urgency), days: row.days_of_stock_remaining,
      })))])).with('item', item).with('stock', stock).with('totals', totals).from('totals')
      .joinRaw(`LEFT JOIN LATERAL (
        SELECT stock.*, ROW_NUMBER() OVER (ORDER BY ${STOCK_SORTS[sort].by}) AS place FROM stock ${view === 'all' ? '' : `WHERE ${view}`}
        ORDER BY ${STOCK_SORTS[sort].by} LIMIT ? OFFSET (LEAST(?::bigint, GREATEST(1, CEIL(totals.total_${view}::numeric / ?)::bigint)) - 1) * ?
      ) AS page ON true`, [limit, input.page, limit, limit])
      .orderBy('place')
      .select('totals.*', 'page.variant_id', 'page.product_title', 'page.variant_title', 'page.sku', 'page.image_url', 'page.recorded', 'page.supplier');
  const [first] = found;
  const byView = {
    all: Number(first.total_all), needs: Number(first.total_needs), incoming: Number(first.total_incoming), low: Number(first.total_low),
    // Unknown unless the forecast was calculated for the whole shop.
    ...(planning ? { reorder: Number(first.total_reorder) } : {}),
  };
  const page = Math.min(input.page, Math.max(1, Math.ceil((byView[view] ?? 0) / limit)));
  const items = found.filter((row): row is typeof row & StockListRow => row.variant_id !== null);
  const positions = await readStockPositions(trx, {
    shopId, viewer, variantIds: items.map(row => row.variant_id), orderNeed: new Map(), planning,
  });
  return {
    view, filters, sort, counts: byView, total: Number(first.items), page, limit,
    rows: items.map(row => ({
      variantId: row.variant_id, recorded: row.recorded,
      identity: { productTitle: row.product_title, variantTitle: row.variant_title, sku: row.sku, imageUrl: row.image_url },
      ...(canPlan ? { hasSupplier: row.supplier } : {}),
      ...positions.get(row.variant_id)!,
    })),
  };
}

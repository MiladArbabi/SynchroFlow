import type { Request, Response } from 'express';
import db from '@lasyncro/backend-core/db.js';
import { dispatchParcels, DispatchError } from '../../services/wms/shipConfirmation.service.js';
import { readLineFulfillmentStates } from '../../services/fulfillment/shopifyFulfillmentLedger.service.js';
import { isActionAllowed } from '../../services/permissions/permissionCache.service.js';
import { presentTotal } from '../../services/shopify/shopifyOrderFinancials.service.js';
import { ORDER_CANCELLED_SQL } from '../../services/wms/outboundPopulations.js';
import { retireResolvedAlerts } from '../../services/alerts/operationalAlertLifecycle.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_HANDOVER_ORDERS = 100;

/**
 * GET /api/v1/wms/outbound/handoff-queue
 *
 * Packed orders remain here until a carrier webhook or manual handoff
 * converts warehouse truth from packed to shipped.
 */
export async function httpGetPackedHandoffQueue(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const orders = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      // SAFE-CUTOVER-009 (D3/D9): a label voided by an owner/admin (refunded/cancelled) is never the current label.
      const latestTracking = trx('order_shipment_tracking')
        .whereNotExists(function voidedLabel() {
          this.select(trx.raw('1')).from('carrier_label_purchase_attempts as a')
            .whereRaw('a.shipment_tracking_id = order_shipment_tracking.id').andWhere('a.state', 'voided');
        })
        .distinctOn('lasyncro_order_id')
        .orderBy('lasyncro_order_id')
        .orderBy('created_at', 'desc')
        .select(
          'lasyncro_order_id',
          'carrier_code',
          'tracking_number',
          'latest_status'
        )
        .as('ost');

      const rows = await trx('order_warehouse_status as ows')
        .join('orders as o', 'o.lasyncro_order_id', 'ows.lasyncro_order_id')
        .leftJoin(
          'external_order_identity_map as eim',
          'eim.lasyncro_order_id',
          'o.lasyncro_order_id'
        )
        .leftJoin(latestTracking, 'ost.lasyncro_order_id', 'o.lasyncro_order_id')
        .where('o.shop_id', shopId)
        // S5.4: partially dispatched orders stay here until every package has been handed over.
        .whereIn('ows.status', ['packed', 'partially_shipped'])
        .orderBy('ows.packed_at', 'asc')
        .select(
          'o.lasyncro_order_id',
          'ows.status as dispatch_status',
          trx.raw(`${ORDER_CANCELLED_SQL} AS order_cancelled`),
          'eim.external_order_id', 'eim.external_order_name',
          'ows.pick_batch_id',
          'ows.packed_at',
          trx.raw(`${presentTotal()} AS total_price`),
          'o.currency',
          'ost.carrier_code',
          'ost.tracking_number',
          'ost.latest_status'
        );

      // S5.4: every closed package with its departure evidence (null = not yet handed over).
      const ids = rows.map((r: any) => r.lasyncro_order_id);
      const parcels = ids.length === 0 ? [] : await trx('pack_parcels as p')
        .leftJoin('pack_parcel_departures as d', function joinDeparture() {
          this.on('d.parcel_id', '=', 'p.id').andOn('d.shop_id', '=', 'p.shop_id');
        })
        .where({ 'p.shop_id': shopId, 'p.status': 'closed' })
        .whereIn('p.lasyncro_order_id', ids)
        .orderBy('p.sequence', 'asc')
        .select('p.lasyncro_order_id', 'p.id as parcel_id', 'p.sequence', 'd.departed_at', 'd.source as departure_source');
      return rows.map((r: any) => {
        const own = parcels.filter((p: any) => p.lasyncro_order_id === r.lasyncro_order_id)
          .map(({ lasyncro_order_id: _o, ...p }: any) => p);
        return { ...r, parcels: own, parcels_departed: own.filter((p: any) => p.departed_at).length };
      });
    });

    return res.status(200).json({ orders, total: orders.length });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[WMS_HANDOFF_QUEUE_FETCH_FAILED]', { shopId, error: message });
    return res.status(500).json({ error: 'Failed to fetch carrier handoff queue' });
  }
}

/**
 * POST /api/v1/wms/outbound/handover — SF-SHIP-S5 (D1): authorized manual confirmation that packages were physically
 * handed to the carrier. One package, several packages of one order, or a bulk handover across orders.
 * Body: { items: [{ lasyncro_order_id, parcel_ids: string[] }] }. Each order is its own transaction through the ONE
 * canonical dispatch service (idempotent per package; test labels refused; Shopify waits for the last package).
 */
export async function httpConfirmParcelHandover(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  const userId = Number(req.user?.userId);
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });
  const items = Array.isArray(req.body?.items) ? req.body.items : null;
  const valid = items && items.length > 0 && items.length <= MAX_HANDOVER_ORDERS && items.every((i: any) =>
    typeof i?.lasyncro_order_id === 'string' && UUID.test(i.lasyncro_order_id)
    && Array.isArray(i.parcel_ids) && i.parcel_ids.length > 0 && i.parcel_ids.every((p: unknown) => typeof p === 'string' && UUID.test(p)));
  if (!valid) {
    return res.status(400).json({ error: 'HANDOVER_INVALID',
      message: `Send 1–${MAX_HANDOVER_ORDERS} orders, each with the packages handed to the carrier.` });
  }
  const results: Array<Record<string, any> & { ok: boolean; error?: string }> = [];
  for (const item of items) {
    try {
      const out = await db.transaction(async (trx) => {
        await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
        await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
        return dispatchParcels(trx, { shopId, lasyncroOrderId: item.lasyncro_order_id, parcelIds: item.parcel_ids,
          source: 'operator', userId, departedAt: new Date() });
      });
      console.info('[WMS_PARCEL_HANDOVER]', { shopId, userId, lasyncroOrderId: item.lasyncro_order_id, ...out });
      results.push({ lasyncro_order_id: item.lasyncro_order_id, ok: true, status: out.status, departed: out.departed,
        already_departed: out.alreadyDeparted, remaining: out.remaining });
    } catch (err) {
      const code = err instanceof DispatchError ? err.code : 'HANDOVER_FAILED';
      if (code === 'HANDOVER_FAILED') console.error('[WMS_PARCEL_HANDOVER_FAILED]', { shopId, lasyncroOrderId: item.lasyncro_order_id, error: (err as Error).message });
      results.push({ lasyncro_order_id: item.lasyncro_order_id, ok: false, error: code, message: HANDOVER_MESSAGES[code] });
    }
  }
  const failed = results.filter((r) => !r.ok).length;
  return res.status(failed === results.length && results.length === 1 ? (results[0].error === 'HANDOVER_FAILED' ? 500 : 409) : 200)
    .json({ results, failed });
}

const HANDOVER_MESSAGES: Record<string, string> = {
  ORDER_NOT_DISPATCHABLE: 'This order is not packed, so it cannot be handed over.',
  PARCEL_NOT_DISPATCHABLE: 'A package is not a closed package of this order. Refresh and try again.',
  TEST_LABEL_NOT_DISPATCHABLE: 'This order has a carrier TEST label. Test labels cannot be shipped — void it and use a commercial label.',
  HANDOVER_FAILED: 'The handover could not be recorded. Nothing was changed; try again.',
};


const NOT_FULFILLED_ALERTS = ['physical_shipment_commercial_mismatch', 'shopify_writeback_skipped', 'shopify_writeback_skipped_incomplete'];
const SHIPPING_PROBLEM_LIMIT = 100;

/**
 * GET /api/v1/wms/problem-center/shipping — SF-SHIP-S5.5. Shipping problems DERIVED from current state, so each
 * appears once per order and disappears by itself when its condition is gone:
 *   writeback_uncertain  — a Shopify fulfillment attempt with an unknown outcome (resolved through the existing
 *                          POST /orders/:id/shopify-writeback/:attemptId/resolve: reconcile | acknowledge);
 *   shopify_not_fulfilled — physically shipped, Shopify still short, nothing in flight (fixed in Shopify; clears when
 *                          Shopify's fulfillment evidence arrives);
 *   handover_ambiguous   — a carrier pickup that could not be tied to one package while packages are still waiting
 *                          (resolved by confirming the handover in Packed orders).
 * Read-only.
 */
export async function httpGetShippingProblems(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });
  const roles: string[] = Array.isArray(req.user?.roles) ? req.user!.roles : [];
  try {
    let canResolve = false;
    for (const role of roles) if (await isActionAllowed(shopId, 'wms:writeback:resolve', role)) { canResolve = true; break; }
    const items = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      // D4-B: the carrier rows below are built from alerts; drop the resolved ones first.
      await retireResolvedAlerts(trx, shopId);
      const orderNo = (col: string) => ['external_order_id', 'external_order_name'].map((field) =>
        trx.raw(`(SELECT eim.${field} FROM external_order_identity_map eim
        WHERE eim.lasyncro_order_id = ${col} ORDER BY eim.id LIMIT 1) AS ${field}`));
      const out: Array<Record<string, unknown>> = [];

      const uncertain = await trx('shopify_fulfillment_writebacks as w')
        .where({ 'w.shop_id': shopId, 'w.state': 'uncertain' })
        .orderBy('w.created_at', 'asc').limit(SHIPPING_PROBLEM_LIMIT)
        .select('w.attempt_id', 'w.lasyncro_order_id', 'w.created_at', ...orderNo('w.lasyncro_order_id'));
      // D4-C: the sweep found no fulfillment and waits for one authorized resend (the existing audited action).
      const awaiting = new Set<string>((await trx('alerts')
        .where({ shop_id: shopId, is_active: true, alert_type: 'shopify_writeback_resend_authorization' })
        .select('alert_key')).map((a: { alert_key: string }) => a.alert_key.split(':')[1]));
      for (const u of uncertain) {
        out.push({ kind: 'writeback_uncertain', lasyncro_order_id: u.lasyncro_order_id, external_order_id: u.external_order_id, external_order_name: u.external_order_name,
          attempt_id: u.attempt_id, since: u.created_at,
          title: 'Shopify fulfillment outcome unknown',
          message: 'SynchroFlow told Shopify this order shipped but got no definite answer, so it will not send it again. '
            + 'Check Shopify now, or acknowledge after confirming the order in Shopify.',
          actions: canResolve ? [...(awaiting.has(String(u.attempt_id)) ? ['authorize_resend'] : []), 'reconcile', 'acknowledge'] : [] });
      }

      const flagged = await trx('alerts as a')
        .joinRaw('JOIN order_warehouse_status AS ows ON ows.lasyncro_order_id::text = a.entity_id')
        .where({ 'a.shop_id': shopId, 'a.is_active': true, 'a.entity_type': 'order', 'ows.status': 'shipped' })
        .whereIn('a.alert_type', NOT_FULFILLED_ALERTS)
        .whereNotExists(function inFlight() {
          this.select(trx.raw('1')).from('shopify_fulfillment_writebacks as w')
            .whereRaw('w.shop_id = a.shop_id AND w.lasyncro_order_id::text = a.entity_id::text')
            .whereIn('w.state', ['queued', 'pending', 'uncertain']);
        })
        .groupBy('a.entity_id')
        .orderByRaw('min(a.created_at) asc').limit(SHIPPING_PROBLEM_LIMIT)
        .select('a.entity_id as lasyncro_order_id', trx.raw('min(a.created_at) AS since'));
      for (const f of flagged) {
        const lines = await readLineFulfillmentStates(trx, shopId, String(f.lasyncro_order_id));
        if (!lines.some((l) => l.orderedQuantity > 0 && l.effective < l.orderedQuantity)) continue; // fixed in Shopify
        const ext = await trx('external_order_identity_map').where({ lasyncro_order_id: f.lasyncro_order_id }).first('external_order_id', 'external_order_name');
        out.push({ kind: 'shopify_not_fulfilled', lasyncro_order_id: f.lasyncro_order_id, external_order_id: ext?.external_order_id ?? null,
          external_order_name: ext?.external_order_name ?? null,
          since: f.since, title: 'Shipped, but not fulfilled in Shopify',
          message: 'Every package left the warehouse, but Shopify does not show the order as fully fulfilled and SynchroFlow '
            + 'could not match Shopify\'s open quantities exactly, so it sent nothing. Fulfill or correct the order in Shopify.',
          actions: [] });
      }

      const ambiguous = await trx('alerts as a')
        .joinRaw('JOIN order_warehouse_status AS ows ON ows.lasyncro_order_id::text = a.entity_id')
        .where({ 'a.shop_id': shopId, 'a.is_active': true, 'a.alert_type': 'carrier_handoff_ambiguous' })
        .whereIn('ows.status', ['packed', 'partially_shipped'])
        .groupBy('a.entity_id')
        .orderByRaw('min(a.created_at) asc').limit(SHIPPING_PROBLEM_LIMIT)
        .select('a.entity_id as lasyncro_order_id', trx.raw('min(a.created_at) AS since'), trx.raw('max(a.message) AS message'));
      for (const a of ambiguous) {
        const ext = await trx('external_order_identity_map').where({ lasyncro_order_id: a.lasyncro_order_id }).first('external_order_id', 'external_order_name');
        out.push({ kind: 'handover_ambiguous', lasyncro_order_id: a.lasyncro_order_id, external_order_id: ext?.external_order_id ?? null,
          external_order_name: ext?.external_order_name ?? null,
          since: a.since, title: 'Carrier pickup not matched to a package', message: a.message, actions: ['handover'] });
      }
      // S6: group existing shipment alerts per order.
      const shipmentMessages: Record<string, string> = {
        overdue_collection:
          'Packages are awaiting carrier collection. Check the handover.',
        label_without_movement:
          'No carrier movement has been reported after handover. Check tracking.',
        delivery_commitment_missed:
          'The delivery deadline has passed without confirmed delivery.',
        carrier_stalled:
          'The carrier reported a problem or shipment updates have stopped.',
        carrier_unknown_status:
          'A carrier update could not be interpreted. Check tracking.',
        carrier_return:
          'The carrier reports a return to sender.',
      };

      const shipmentProblems = await trx('alerts as a')
        .joinRaw('JOIN orders AS o ON o.lasyncro_order_id::text = a.entity_id AND o.shop_id = a.shop_id')
        .where({
          'a.shop_id': shopId,
          'a.is_active': true,
          'a.entity_type': 'order',
        })
        .whereIn('a.alert_type', Object.keys(shipmentMessages))
        .groupBy('o.lasyncro_order_id')
        .orderByRaw('min(a.created_at) asc')
        .limit(SHIPPING_PROBLEM_LIMIT)
        .select(
          'o.lasyncro_order_id',
          ...orderNo('o.lasyncro_order_id'),
          trx.raw('min(a.created_at) AS since'),
          trx.raw('array_agg(DISTINCT a.alert_type) AS alert_types'),
          trx.raw('array_agg(DISTINCT a.alert_key) AS alert_keys'),
          trx.raw("bool_or(a.severity = 'critical') AS critical")
        );

      for (const problem of shipmentProblems) {
        const types: string[] = problem.alert_types;
        const alertKeys: string[] = problem.alert_keys;
        const actions: string[] = [];

        if (types.includes('overdue_collection')) {
          actions.push('handover');
        }

        if (types.some(type => type !== 'overdue_collection')) {
          actions.push('outbound');
        }

        out.push({
          kind: 'carrier_attention',
          lasyncro_order_id: problem.lasyncro_order_id,
          external_order_id: problem.external_order_id,
          external_order_name: problem.external_order_name,
          since: problem.since,
          title: 'Shipment needs attention',
          message: types.map(type => shipmentMessages[type]).join(' '),
          exception_keys: alertKeys,
          parcel_ids: [...new Set(alertKeys.map(key => /^shipment_monitoring:([0-9a-f-]{36}):/.exec(key)?.[1]).filter(Boolean))],
          severity: problem.critical ? 'error' : 'warning',
          actions,
        });
      }

      return out;
    });
    return res.status(200).json({ items, can_resolve: canResolve });
  } catch (error) {
    console.error('[WMS_SHIPPING_PROBLEMS_FETCH_FAILED]', { shopId, error: (error as Error).message });
    return res.status(500).json({ error: 'Failed to load shipping problems' });
  }
}

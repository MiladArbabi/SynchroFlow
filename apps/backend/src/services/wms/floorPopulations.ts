/**
 * MAP-05 P5-B S1 — the floor work behind the Overview map's figures and behind the lists they open.
 * One definition each, so a figure and its list cannot drift apart. Orders that wait for or left with
 * a carrier are in outboundPopulations.ts.
 */
import type { Knex } from 'knex';
import { STOW_TASK_OPEN_STATUSES } from '@lasyncro/shared';
import { AWAITING_HANDOVER_SQL, ORDER_CANCELLED_SQL } from './outboundPopulations.js';

/**
 * Stow work that can be done: open tasks, without legacy inbound tasks that have no receipt line. Those can never be
 * claimed, assigned, located or confirmed (STOW-LEGACY-LINEAGE-01), so they are neither offered nor counted.
 */
export function whereStowOffered(query: Knex.QueryBuilder, alias = 'stow_tasks'): Knex.QueryBuilder {
  return query
    .whereIn(`${alias}.status`, STOW_TASK_OPEN_STATUSES as readonly string[])
    .where((qb) => qb.whereNot(`${alias}.trigger`, 'inbound_stock').orWhereNotNull(`${alias}.receive_job_line_id`));
}

/** Units of a task still to place: what is placed has a location, what is excepted belongs to Problem Center. */
export const STOW_REMAINING_SQL = 'GREATEST(0, quantity - quantity_placed - quantity_excepted)';

/**
 * Units picked and still to pack, for batches that wait for packing and batches in packing. Per line no more than was
 * ordered (the packable ceiling of packEligibility). Scans of an order that a cancellation took out of the batch do not
 * count: Problem Center and then stow own those units.
 */
export async function readPackObligations(trx: Knex.Transaction, shopId: number): Promise<{ awaiting: number; packing: number }> {
  const { rows } = await trx.raw(`
    SELECT line.status, SUM(GREATEST(0, LEAST(line.picked, line.ordered) - line.packed))::int AS units
    FROM (
      SELECT pb.status::text AS status, oli.quantity AS ordered,
        (SELECT COALESCE(SUM(psl.quantity_confirmed), 0) FROM pick_scan_log psl
          WHERE psl.shop_id = pb.shop_id AND psl.pick_batch_id = pb.pick_batch_id
            AND psl.lasyncro_line_item_id = oli.lasyncro_line_item_id AND psl.status = 'confirmed') AS picked,
        (SELECT COALESCE(SUM(pkl.quantity_confirmed), 0) FROM pack_scan_log pkl
          WHERE pkl.shop_id = pb.shop_id AND pkl.pick_batch_id = pb.pick_batch_id
            AND pkl.lasyncro_line_item_id = oli.lasyncro_line_item_id AND pkl.status = 'confirmed'
            AND (to_jsonb(pkl)->>'verification_epoch') IS NOT DISTINCT FROM (to_jsonb(ows)->>'pack_verification_epoch')) AS packed
      FROM pick_batches pb
      JOIN pick_batch_orders pbo ON pbo.pick_batch_id = pb.pick_batch_id AND pbo.shop_id = pb.shop_id
      JOIN order_line_items oli ON oli.lasyncro_order_id = pbo.lasyncro_order_id
      LEFT JOIN order_warehouse_status ows ON ows.lasyncro_order_id = pbo.lasyncro_order_id
      WHERE pb.shop_id = ? AND pb.status IN ('pick_complete', 'packing')
        AND COALESCE(ows.status::text, '') NOT IN ('packed', 'shipped', 'partially_shipped', 'cancelled')
    ) line
    GROUP BY line.status`, [shopId]);
  const units = (status: string) => Number(rows.find((r: { status: string }) => r.status === status)?.units ?? 0);
  return { awaiting: units('pick_complete'), packing: units('packing') };
}

export interface CancelledAwaitingPickup {
  /** Every affected order; `orders` holds the first ones only. */
  total: number;
  orders: Array<{
    lasyncro_order_id: string;
    external_order_id: string | null;
    external_order_name: string | null;
    pick_batch_id: string | null;
    /** Recorded parcels that have not departed. Empty when the order has no parcel records. */
    parcels: Array<{ parcel_id: string; sequence: number }>;
  }>;
}

const CANCELLED_LISTED = 20;

/**
 * CV-1, CV-2 — commercially cancelled orders of which something packed is still here: the whole order, or after a partial
 * departure the closed parcels that have not left. Only recorded membership; nothing says where a parcel stands.
 */
export async function readCancelledAwaitingPickup(trx: Knex.Transaction, shopId: number): Promise<{
  cancelledAwaitingPickup: CancelledAwaitingPickup;
  /** How many of the total have partly left: Outbound lists those as partially dispatched, the others as awaiting handover. */
  cancelledPartlyDeparted: number;
}> {
  const { rows } = await trx.raw(`
    WITH waiting AS (
      SELECT p.lasyncro_order_id, json_agg(json_build_object('parcel_id', p.id, 'sequence', p.sequence) ORDER BY p.sequence) AS parcels
      FROM pack_parcels p
      WHERE p.shop_id = :shopId AND p.status = 'closed'
        AND NOT EXISTS (SELECT 1 FROM pack_parcel_departures d WHERE d.shop_id = p.shop_id AND d.parcel_id = p.id)
      GROUP BY p.lasyncro_order_id
    )
    SELECT o.lasyncro_order_id, pbo.pick_batch_id, COALESCE(w.parcels, '[]'::json) AS parcels,
      eim.external_order_id, eim.external_order_name, COUNT(*) OVER ()::int AS total,
      COUNT(*) FILTER (WHERE ows.status = 'partially_shipped') OVER ()::int AS partly
    FROM order_warehouse_status ows
    JOIN orders o ON o.lasyncro_order_id = ows.lasyncro_order_id
    LEFT JOIN waiting w ON w.lasyncro_order_id = o.lasyncro_order_id
    LEFT JOIN pick_batch_orders pbo ON pbo.lasyncro_order_id = o.lasyncro_order_id AND pbo.shop_id = o.shop_id
    LEFT JOIN LATERAL (
      SELECT m.external_order_id, m.external_order_name FROM external_order_identity_map m
      WHERE m.lasyncro_order_id = o.lasyncro_order_id ORDER BY m.id LIMIT 1
    ) eim ON TRUE
    WHERE o.shop_id = :shopId
      AND ((${AWAITING_HANDOVER_SQL}) OR (ows.status = 'partially_shipped' AND w.parcels IS NOT NULL))
      AND ${ORDER_CANCELLED_SQL}
    ORDER BY ows.packed_at, o.lasyncro_order_id
    LIMIT ${CANCELLED_LISTED}`, { shopId });
  return {
    cancelledAwaitingPickup: {
      total: Number(rows[0]?.total ?? 0),
      orders: rows.map(({ total: _total, partly: _partly, ...order }: CancelledAwaitingPickup['orders'][number] & { total: number; partly: number }) => order),
    },
    cancelledPartlyDeparted: Number(rows[0]?.partly ?? 0),
  };
}

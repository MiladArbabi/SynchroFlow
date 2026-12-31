import type { ShopPeriod } from '../shop/shopClock.service.js';

/**
 * MAP-05 P3 — the order populations behind the Overview map's outbound stations and behind the
 * Outbound destinations they open. One definition, so a count and its list cannot drift apart.
 *
 * Warehouse dispatch truth only. A commercial cancellation changes neither what has physically
 * left (`shipped_at`) nor a parcel that still stands packed (`status`); once the floor work has
 * unwound an order (warehouse status 'cancelled'), Problem Center owns what is left of it.
 *
 * Aliases: ows = order_warehouse_status.
 */

/**
 * Departed within a period of the shop clock (readShopPeriod): two moments, `end` excluded. Bindings: [start, end]. Without a period
 * the timezone cannot be read, and null is unknown.
 */
export const departedWithin = (period: ShopPeriod | null): { sql: string; bindings: Date[] } => (period
  ? { sql: 'ows.shipped_at >= ? AND ows.shipped_at < ?', bindings: [period.start, period.end] }
  : { sql: 'NULL::boolean', bindings: [] });

/** Packed and still waiting to be handed to the carrier. */
export const AWAITING_HANDOVER_SQL =
  "ows.status = 'packed' AND ows.packed_at IS NOT NULL AND ows.shipped_at IS NULL";

/**
 * Commercially cancelled, whatever the parcel has physically done. A warning beside the warehouse
 * status, never a reason to refuse the record of a departure. Aliases: o = orders.
 */
export const ORDER_CANCELLED_SQL = `EXISTS (SELECT 1 FROM order_fulfillment_status ofs
  WHERE ofs.lasyncro_order_id = o.lasyncro_order_id AND ofs.status = 'cancelled')`;

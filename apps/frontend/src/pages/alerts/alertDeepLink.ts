import { canonicalWarehouseBrowserDestination } from '../../runtime/warehouseBrowserRoutes';
// apps/frontend/src/pages/alerts/alertDeepLink.ts
//
// OPS-CONSOLE-01 — canonical alert deep-link resolver.
//
// Extracted verbatim from TopnavbarContent.tsx, where the map only lived
// because the alerts bell popover rendered there. The bell UI is gone; the
// routing is not. This is the smallest neutral home for it: it sits beside
// useAlerts.ts, the alert data seam, and depends on nothing but the Alert type
// so any surface can consume it without importing a layout.
//
// alert_type is always underscore-delimited (set by all producers).
// alert_key is colon-delimited and was the source of the original mismatch.
// Entity-aware: appends entity_id where the destination UI can consume it.

import type { Alert } from './useAlerts';

export const ALERT_ROUTE_MAP: Record<string, { route: string; label: string }> = {
  wms_pick_exception:      { route: '/warehouse/problem-center', label: 'Problem Center' },
  wms_pack_exception:      { route: '/warehouse/problem-center', label: 'Problem Center' },
  wms_stow_pending:        { route: '/warehouse/operations', label: 'Warehouse' },
  wms_stow_exception:      { route: '/warehouse/problem-center', label: 'Problem Center' },
  wms_batch_ready_to_pack: { route: '/warehouse/operations', label: 'Warehouse' },
  wms_batch_ready_to_ship: { route: '/warehouse/operations', label: 'Warehouse' },
  wms_batch_released:      { route: '/warehouse/operations', label: 'Warehouse' },
  wms_receive_arrived:     { route: '/warehouse/operations', label: 'Warehouse' },
  wms_receive_exception:   { route: '/warehouse/problem-center', label: 'Problem Center' },
  inventory_reconciliation_conflict: { route: '/warehouse/problem-center', label: 'Problem Center' },
  // D4-C: order obligations. The console opens the order itself; other surfaces land on Outbound with it open.
  shopify_order_change_after_cutoff:     { route: '/orders/outbound', label: 'Orders' },
  shopify_order_update_unresolved:       { route: '/orders/outbound', label: 'Orders' },
  fulfillment_line_unmapped:             { route: '/orders/outbound', label: 'Orders' },
  fulfillment_line_identity_missing:     { route: '/orders/outbound', label: 'Orders' },
  fulfillment_backfill_partial:          { route: '/orders/outbound', label: 'Orders' },
  fulfillment_zero_after_cancellation:   { route: '/orders/outbound', label: 'Orders' },
  fulfillment_status_unsupported:        { route: '/orders/outbound', label: 'Orders' },
  // D6: opens the finished count whose correction must be compared with Shopify.
  shopify_stock_check: { route: '/warehouse/operations', label: 'Check Shopify quantity' },
  // SF-SHIP-S5.5: shipping recovery lives in Problem Center (Shipping section).
  shopify_writeback_uncertain:          { route: '/warehouse/problem-center', label: 'Problem Center' },
  shopify_writeback_stale_pending:      { route: '/warehouse/problem-center', label: 'Problem Center' },
  shopify_writeback_skipped:            { route: '/warehouse/problem-center', label: 'Problem Center' },
  shopify_writeback_skipped_incomplete: { route: '/warehouse/problem-center', label: 'Problem Center' },
  shopify_writeback_resend_authorization: { route: '/warehouse/problem-center', label: 'Problem Center' },
  physical_shipment_commercial_mismatch: { route: '/warehouse/problem-center', label: 'Problem Center' },
  carrier_handoff_ambiguous:            { route: '/warehouse/problem-center', label: 'Problem Center' },
  overdue_collection: { route: '/warehouse/problem-center', label: 'Problem Center' },
  label_without_movement: { route: '/warehouse/problem-center', label: 'Problem Center' },
  delivery_commitment_missed: { route: '/warehouse/problem-center', label: 'Problem Center' },
  carrier_stalled: { route: '/warehouse/problem-center', label: 'Problem Center' },
  carrier_unknown_status: { route: '/warehouse/problem-center', label: 'Problem Center' },
  carrier_return: { route: '/warehouse/problem-center', label: 'Problem Center' },
  // INV-04B: a short item opens in Stock, where every plan can act on it.
  stockout_risk:           { route: '/inventory', label: 'Open item' },
  // Nothing creates this alert yet (DF-03); it belongs beside stockout_risk.
  reorder_warning:         { route: '/inventory', label: 'Open item' },
  revenue_at_risk:         { route: '/overview',      label: 'Overview' },
  operational:             { route: '/orders',         label: 'Orders' },
  sla_breach:              { route: '/orders/flow?urgency=sla_breach', label: 'Orders' },
  missing_cogs:            { route: '/inventory/items?filter=missing-cost', label: 'Items' },
  billing_usage_threshold: { route: '/settings/billing', label: 'Billing' },

  // ── OPS-CONSOLE-02: three previously unmapped families ────────────────────
  // These had no destination, so the Ops Console rendered them as dead ends.
  // Routes and labels are NOT invented here: they are the existing repository
  // truth from apps/backend/src/services/overview-ft2/overviewMorningBrief
  // .resolver.ts (ACTION_LABEL_MAP + DEEP_LINK_MAP), which already ships these
  // exact label/route pairs for the morning brief. Labels here are
  // job-to-be-done rather than destination names, matching that resolver.
  //
  // `inventory` is the SHOP-LEVEL aggregate (entity_type='shop',
  // entity_id=null): it does not name the affected variant or order, so it must
  // NOT be routed to one item. It lands on the constrained-order list,
  // where the merchant picks the actual order. The item itself remains the
  // job of the existing per-order inventory treatment, which has the constraint
  // context this alert lacks.
  // Label is 'Resolve stockouts', not 'Review stock': the destination is the
  // resolution queue (Blocked Orders -> Out of Stock), not a stock report.
  // Reviewing levels in Catalog cannot identify WHICH products blocked these
  // orders, so the CTA names the job the destination actually performs.
  inventory:               { route: '/orders/flow?constraint=inventory', label: 'Resolve stockouts' },
  customer:                { route: '/overview?resolution=address',       label: 'Fix addresses' },
  // INV-03: used when the server sent no destination. Stock is on every plan.
  // Shop-level low-stock summary from the AL-01 aggregator. Kept SEPARATE from
  // stockout_risk (per-variant, order-triggered) and from `inventory`
  // (order-blocking): three different operational states. Not merged.
  low_stock_reorder:       { route: '/inventory?view=low',                 label: 'See low stock' },
};

/**
 * STOCK-PROTECT-03 Slice 3B: a backend-derived `alert.action` ALWAYS takes
 * precedence over the static ALERT_ROUTE_MAP below — this is how
 * alert_type='stock_protection' rows resolve to a real destination without
 * this file ever re-deriving treatment or inventing a route. There is
 * deliberately no 'stock_protection' entry in ALERT_ROUTE_MAP: a
 * stock_protection row with `action: null` (no capable destination right
 * now — complete_setup, commercial denial, resolved, or an unresolved
 * treatment) falls through to `ALERT_ROUTE_MAP[alert.alert_type]`, finds
 * nothing, and correctly returns null. Do not add one.
 */
export function shippingProblemKind(alertType: string): string | null {
  return alertType === 'carrier_handoff_ambiguous' ? 'handover_ambiguous'
    : ['overdue_collection', 'label_without_movement', 'delivery_commitment_missed',
      'carrier_stalled', 'carrier_unknown_status', 'carrier_return'].includes(alertType)
      ? 'carrier_attention'
      : alertType === 'shopify_writeback_uncertain' ? 'writeback_uncertain'
      : ['shopify_writeback_skipped',
        'shopify_writeback_skipped_incomplete',
        'physical_shipment_commercial_mismatch'].includes(alertType)
        ? 'shopify_not_fulfilled' : null;
}

/** INV-02: the item an alert link opens, for surfaces that show the item panel in place. */
export function itemPanelVariantId(route: string): string | null {
  const url = new URL(route, 'https://local.test');
  return ['/inventory', '/inventory/items'].includes(url.pathname) && [...url.searchParams.keys()].join() === 'variant' ? url.searchParams.get('variant') : null;
}

export function alertDeepLink(alert: Alert): { route: string; label: string } | null {
  const shippingKind = shippingProblemKind(alert.alert_type);
  if (alert.action && (!shippingKind || !alert.action.route.startsWith('/warehouse/problem-center') && !alert.action.route.startsWith('/problem-center'))) {
    return { route: canonicalWarehouseBrowserDestination(alert.action.route), label: alert.action.label };
  }
  if (shippingKind && alert.entity_type === 'order' && alert.entity_id) {
    const destination = new URL(alert.action?.route ?? '/warehouse/problem-center', 'https://local.test');
    const params = destination.searchParams;
    params.set('shippingKind', shippingKind);
    params.set('orderId', alert.entity_id);
    params.set('exceptionKey', alert.alert_key);
    const parcelId = /^shipment_monitoring:([0-9a-f-]{36}):/.exec(alert.alert_key)?.[1];
    if (parcelId) params.set('parcelId', parcelId);
    return { route: `${canonicalWarehouseBrowserDestination(destination.pathname)}?${params}`, label: alert.action?.label ?? 'Problem Center' };
  }
  if (alert.action) return { route: canonicalWarehouseBrowserDestination(alert.action.route), label: alert.action.label };
  if (alert.itemAction) return alert.itemAction;
  const base = ALERT_ROUTE_MAP[alert.alert_type];
  if (!base) return null;
  if (alert.entity_id && alert.entity_type === 'variant' && alert.alert_type === 'low_stock_reorder') {
    return { route: `/inventory?variant=${encodeURIComponent(alert.entity_id)}`, label: 'Open item' };
  }
  if (alert.entity_id && alert.entity_type === 'variant' &&
    (alert.alert_type === 'stockout_risk' || alert.alert_type === 'reorder_warning')) {
    return { route: `${base.route}?variant=${encodeURIComponent(alert.entity_id)}`, label: base.label };
  }
  if (alert.alert_type === 'shopify_stock_check' && alert.entity_id) {
    return { route: `${base.route}?reviewCountId=${encodeURIComponent(alert.entity_id)}`, label: base.label };
  }
  if (alert.entity_id && alert.entity_type === 'order' && base.route === '/orders/outbound') {
    return { route: `${base.route}?orderId=${encodeURIComponent(alert.entity_id)}`, label: base.label };
  }
  return base;
}

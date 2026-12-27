/* eslint-disable @typescript-eslint/no-unused-vars */
// apps/frontend/src/hooks/usePlanEntitlement.ts
//
// Plan Entitlement Hook (MON-06)
// ------------------------------
// Single interface for all tier-gated UI decisions.
//
// Sourced from EntitlementsContext — zero additional network calls.
//
// Usage:
//   const { tier, can, mustUpgradeTo } = usePlanEntitlement();
//   if (can('orders.sla_bands')) { ... }
//   const target = mustUpgradeTo('wms.pick_batches'); // 'core' | null
//
// CHANGE POLICY:
//   Add new features to PLAN_FEATURES below — never gate inline with raw tier strings.
//   Feature keys follow the pattern '<module>.<feature>'.

import { useEntitlements } from '../contexts/EntitlementsContext';
import { Tier, TIERS } from '../config/tiers';

// --- Feature registry ---
// Maps every gated feature to its minimum required tier.
// Evaluated cumulatively: 'growth' includes 'core' includes 'starter'.
const PLAN_FEATURES = {
  // Orders
  'orders.sla_bands':          'core',
  'orders.aging_orders':       'core',
  'orders.quick_actions':      'growth',
  'orders.bulk_review':        'growth',
  'orders.pick_list':          'growth',
  'orders.advanced_filters':   'growth',

  // Products
  'products.operator_summary': 'core',
  'products.problem_center':   'core',
  'products.top_returned':     'growth',

  // Cash Flow
  'cashflow.revenue_buckets':      'core',
  'cashflow.constraint_breakdown': 'growth',

  // Customers
  'customers.ltv':             'growth',
  'customers.segmentation':    'growth',

  // Demand
  'demand.forecasting':        'growth',

  // Returns
  'returns.analysis':          'growth',
  // 'returns.lot_attribution': 'growth', // PHASE 2 — exact batch return rate via lasyncro_lot_id (A-014)

  // Finances
  'finances.overview':         'growth',

  // Exports
  'exports.column_selection':  'growth',

  // WMS
  // ISS-G1: WMS pipeline is free on Starter, gated only by the
  // shippedOrderCap volume cap (see product-structure.md PLG decision,
  // 2026-07-14) — not a tier wall. Backend routes correctly use
  // requireTier('starter') on these same actions; these flags were
  // still gating the frontend UI at 'core', locking the entire WMS
  // module for Starter shops despite backend access being allowed.
  'wms.pick_batches':          'starter',
  'wms.pack':                  'starter',
  'wms.stow':                  'starter',
  'wms.problem_center':        'starter',
  'wms.receive':               'starter',   // inbound receive flow — lot tracking builds on this
  'wms.recount':               'starter',   // PLAN-ACCESS-01: counts are on every plan, as on the server
  // Returns
  // 'returns.lot_attribution': 'growth', // PHASE 2 — batch-level return attribution via lot tracking (A-014)

  'problem-center.analytics':  'growth', // Cross-module problem intelligence + trend reporting
  // Alerts
  'alerts.inbox':              'core',
  'alerts.rules':              'growth',
} as const satisfies Record<string, Tier>;

export type PlanFeature = keyof typeof PLAN_FEATURES;

const TIER_ORDER: Record<Tier, number> = {
  starter: 0,
  core:    1,
  growth:  2,
  scale:   3,
};

export function usePlanEntitlement() {
  const { tier, hasResolved } = useEntitlements();

  /**
   * Returns true if the current tier meets the minimum required for this feature.
   */
  function can(feature: PlanFeature): boolean {
    const required = PLAN_FEATURES[feature];
    return TIER_ORDER[tier] >= TIER_ORDER[required];
  }

  /**
   * Returns the minimum tier needed to unlock this feature, or null if already unlocked.
   * Use to drive upgrade prompt CTAs.
   */
  function mustUpgradeTo(feature: PlanFeature): Tier | null {
    const required = PLAN_FEATURES[feature];
    if (TIER_ORDER[tier] >= TIER_ORDER[required]) return null;
    return required;
  }

  return {
    tier,
    can,
    mustUpgradeTo,
    /** False until the entitlements snapshot resolves (tier defaults to starter until then). */
    hasResolved,
  };
}

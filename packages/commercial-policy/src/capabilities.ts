// @lasyncro/commercial-policy — canonical ACTIVE capability registry.
//
// Exactly the ratified active capabilities (COMMERCIAL-ACCESS-ARCH-01 P0-A1).
// Each CapabilityId resolves to EXACTLY ONE non-contradictory AccessRequirement.
// No `openDecision` — every active capability's policy is a closed decision.
//
// Disabled / legacy product areas (Finances / Cash Flow, Customers surface)
// are NOT here — see catalog.ts.

import type { AccessRequirement } from './access.js';

export type CapabilityId =
  | 'overview.core'
  | 'overview.live_map'
  | 'inventory.core'
  | 'inventory.live_map'
  | 'alerts.inbox'
  | 'orders.core'
  | 'orders.live_map'
  | 'warehouse.free_scan'
  | 'warehouse.operations'
  | 'returns.intake'
  | 'returns.core'
  | 'returns.analysis'
  | 'warehouse.analytics'
  | 'exports.core'
  | 'demand.forecasting'
  | 'warehouse.floor_map'
  | 'warehouse.floor_planning'
  | 'warehouse.floor_advanced'
  | 'warehouse.live_map'
  | 'warehouse.problem_center'
  | 'purchasing.core'
  | 'purchasing.sourcing'
  | 'alerts.rules'
  | 'exports.column_selection';

export const CAPABILITY_REQUIREMENTS: Readonly<Record<CapabilityId, AccessRequirement>> = Object.freeze({
  'overview.core':            { moduleId: 'overview' },
  'overview.live_map':        { moduleId: 'overview', minimumTier: 'growth' },
  'inventory.core':           { moduleId: 'products' },
  'inventory.live_map':       { moduleId: 'products', minimumTier: 'growth' },
  'alerts.inbox':             { moduleId: 'alerts' },
  'orders.core':              { moduleId: 'order-nexus' },
  'orders.live_map':          { moduleId: 'order-nexus', minimumTier: 'growth' },
  'warehouse.free_scan':      { moduleId: 'products' },
  // PLAN-ACCESS-01 B2: every plan. Basic's 50 orders are enforced at release, never here.
  'warehouse.operations':     { moduleId: 'wms' },
  // PLAN-ACCESS-01 B3: every plan processes returns and buys, receives and stows stock.
  // The returns overview and settings start at Core; sourcing and supplier performance at Growth.
  'returns.intake':           { moduleId: 'returns' },
  'returns.core':             { moduleId: 'returns', minimumTier: 'core' },
  'returns.analysis':         { moduleId: 'returns', minimumTier: 'growth', feature: 'returns.analysis' },
  'warehouse.analytics':      { moduleId: 'wms', minimumTier: 'core' },
  'exports.core':             { minimumTier: 'core' },
  'demand.forecasting':       { moduleId: 'demand', minimumTier: 'growth', feature: 'demand.forecasting' },
  // PLAN-ACCESS-01: every plan draws and edits its floor one location at a time and sees bin stock.
  // Multiply, group edits and bin history start at Core; live work and workload indicators at Growth.
  'warehouse.floor_map':      { moduleId: 'overview' },
  'warehouse.floor_planning': { moduleId: 'floor-planning' },
  'warehouse.floor_advanced': { moduleId: 'floor-planning', minimumTier: 'core' },
  'warehouse.live_map':       { moduleId: 'floor-planning', minimumTier: 'growth' },
  'warehouse.problem_center': { moduleId: 'problem-center', minimumTier: 'growth' },
  'purchasing.core':          { moduleId: 'suppliers-portal' },
  'purchasing.sourcing':      { moduleId: 'suppliers-portal', minimumTier: 'growth' },
  'alerts.rules':             { moduleId: 'alerts', minimumTier: 'growth', feature: 'alerts.rules' },
  'exports.column_selection':  { minimumTier: 'growth', feature: 'exports.column_selection' },
  // specter.full_capture RETIRED by COMMERCIAL-REMODEL-ALIGN-01 — Specter is a
  // DEPRECATED product area (catalog.ts) and a deprecated area must not carry an
  // active paid capability. Its implementation is deliberately not deleted.
});

export const CAPABILITY_IDS: readonly CapabilityId[] = Object.freeze(
  Object.keys(CAPABILITY_REQUIREMENTS) as CapabilityId[],
);
/** Alias — every canonical CapabilityId is currently active. */
export const ACTIVE_CAPABILITY_IDS = CAPABILITY_IDS;

export function isCapabilityId(value: unknown): value is CapabilityId {
  return typeof value === 'string' && value in CAPABILITY_REQUIREMENTS;
}

export function requirementForCapability(id: CapabilityId): AccessRequirement {
  return CAPABILITY_REQUIREMENTS[id];
}

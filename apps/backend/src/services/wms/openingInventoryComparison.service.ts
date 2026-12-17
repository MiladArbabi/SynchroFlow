import crypto from 'crypto';
import type { SnapshotLine } from './shopifyOpeningInventorySnapshot.service.js';
import type { OpeningInventoryPhysicalTargetRow } from './openingInventoryPhysicalTarget.service.js';

export interface OpeningInventoryComparisonLine {
  lasyncro_variant_id: string;
  current_shopify_quantity: number;
  physical_quantity: number;
  proposed_adjustment: number;
}

/**
 * L2.8 U1.3: a Shopify inventory CONFIGURATION incompatibility at the mapped
 * Location, distinct from a provider/connectivity failure. Same vocabulary as
 * the opening count catalogue warnings. Counts are never altered; approval
 * stays blocked until the merchant fixes the setup in Shopify and refreshes.
 */
export type OpeningInventorySetupIssue = 'not_stocked_at_location' | 'inactive_at_location' | 'not_tracked';

export interface OpeningInventorySetupAffected {
  lasyncro_variant_id: string;
  issue: OpeningInventorySetupIssue;
}

export class OpeningInventorySetupError extends Error {
  readonly affected: OpeningInventorySetupAffected[];

  constructor(affected: OpeningInventorySetupAffected[]) {
    super(`[OPENING_CUTOVER_INVENTORY_SETUP] ${affected.length} counted product(s) are not configured for inventory at the mapped Shopify Location`);
    this.name = 'OpeningInventorySetupError';
    this.affected = [...affected].sort((a, b) => a.lasyncro_variant_id.localeCompare(b.lasyncro_variant_id));
  }
}

/** Explicit configuration evidence only; unknown (null) flags are never a setup issue. */
export function openingInventorySetupIssue(line: {
  inventory_level_present?: boolean | null;
  inventory_level_active?: boolean | null;
  tracked?: boolean | null;
} | undefined | null): OpeningInventorySetupIssue | null {
  if (!line || line.inventory_level_present === false) return 'not_stocked_at_location';
  if (line.inventory_level_present !== true) return null;
  if (line.inventory_level_active === false) return 'inactive_at_location';
  if (line.tracked === false) return 'not_tracked';
  return null;
}

/** Read-only approval evidence. Missing/ineligible quantities never become zero. */
export function buildOpeningInventoryComparison(input: {
  shopId: number;
  snapshotId: string;
  locationGid: string;
  shopGid: string;
  identityFingerprint: string;
  target: OpeningInventoryPhysicalTargetRow[];
  lines: SnapshotLine[];
}) {
  // Configuration incompatibilities are reported together, for every affected
  // product, before any other evidence failure (which stays a provider error).
  const setup = input.target.flatMap(row => {
    const matches = input.lines.filter(line => line.lasyncro_variant_id === row.lasyncroVariantId);
    if (matches.length > 1) return [];
    const issue = openingInventorySetupIssue(matches[0]);
    return issue ? [{ lasyncro_variant_id: row.lasyncroVariantId, issue }] : [];
  });
  if (setup.length > 0) throw new OpeningInventorySetupError(setup);

  const lines = input.target.map(row => {
    const matches = input.lines.filter(line => line.lasyncro_variant_id === row.lasyncroVariantId);
    const line = matches[0];
    if (matches.length !== 1 || !line?.inventory_level_present || !line.inventory_level_active ||
        !line.tracked || !Number.isSafeInteger(line.on_hand_quantity) ||
        !Number.isSafeInteger(row.targetQuantity) || row.targetQuantity < 0) {
      throw new Error('[OPENING_CUTOVER_SHOPIFY] Current mapped-location inventory comparison is unavailable');
    }
    return {
      lasyncro_variant_id: row.lasyncroVariantId,
      current_shopify_quantity: line.on_hand_quantity as number,
      physical_quantity: row.targetQuantity,
      proposed_adjustment: row.targetQuantity - (line.on_hand_quantity as number),
    };
  }).sort((a, b) => a.lasyncro_variant_id.localeCompare(b.lasyncro_variant_id));
  // Bind consent to scope, identities, physical targets and the complete relevant
  // provider evidence. No timestamp: an unchanged quantity may reuse its review.
  const evidence = { version: 'opening-comparison-v1', shopId: input.shopId,
    snapshotId: input.snapshotId, locationGid: input.locationGid, shopGid: input.shopGid,
    identityFingerprint: input.identityFingerprint, lines,
    provider: [...input.lines].sort((a, b) => a.shopify_inventory_item_id.localeCompare(b.shopify_inventory_item_id)),
  };
  return { status: 'ready' as const, resume: false, location_id: input.locationGid, lines,
    token: crypto.createHash('sha256').update(JSON.stringify(evidence)).digest('hex') };
}

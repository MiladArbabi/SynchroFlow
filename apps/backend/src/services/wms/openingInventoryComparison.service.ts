import crypto from 'crypto';
import type { SnapshotLine } from './shopifyOpeningInventorySnapshot.service.js';
import type { OpeningInventoryPhysicalTargetRow } from './openingInventoryPhysicalTarget.service.js';

export interface OpeningInventoryComparisonLine {
  lasyncro_variant_id: string;
  current_shopify_quantity: number;
  physical_quantity: number;
  proposed_adjustment: number;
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

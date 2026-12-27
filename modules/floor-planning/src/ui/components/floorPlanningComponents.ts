import { WarehouseLocationType } from '@lasyncro/shared/ui';

export const FLOOR_PLANNING_COMPONENT_GROUPS = [
  'STRUCTURE',
  'FULFILLMENT',
  'EXCEPTIONS',
  'OTHER',
] as const;

export type FloorPlanningComponentGroup = typeof FLOOR_PLANNING_COMPONENT_GROUPS[number];

export interface FloorPlanningComponentDefinition {
  id: string;
  label: string;
  group: FloorPlanningComponentGroup;
  type: WarehouseLocationType;
  zone_type: string;
  defaultW: number;
  defaultD: number;
  defaultRackLevels: number | null;
  codePrefix: string;
  description?: string;
}

// Creation defaults only: stations have no rack levels, storage starts with one.
// Existing zones always keep the semantic role carried
// by their persisted type and zone_type; location_code is never role metadata.
export const FLOOR_PLANNING_COMPONENTS = [
  { id: 'pick', label: 'Stock location', group: 'STRUCTURE', type: 'bin', zone_type: 'pick', defaultW: 1.0, defaultD: 0.5, defaultRackLevels: 1, codePrefix: 'PICK', description: 'Store & pick products' },
  { id: 'aisle', label: 'Aisle', group: 'STRUCTURE', type: 'lane', zone_type: 'pick', defaultW: 4.4, defaultD: 1.0, defaultRackLevels: null, codePrefix: 'AISLE', description: 'Optional grouping' },
  { id: 'pack', label: 'Pack', group: 'FULFILLMENT', type: 'bin', zone_type: 'pack', defaultW: 2.0, defaultD: 1.5, defaultRackLevels: null, codePrefix: 'PACK', description: 'Pack orders' },
  { id: 'receive', label: 'Receive', group: 'FULFILLMENT', type: 'bin', zone_type: 'receive', defaultW: 2.0, defaultD: 1.5, defaultRackLevels: null, codePrefix: 'RECEIVE', description: 'Incoming deliveries' },
  { id: 'ship', label: 'Ship', group: 'FULFILLMENT', type: 'bin', zone_type: 'ship', defaultW: 2.0, defaultD: 1.5, defaultRackLevels: null, codePrefix: 'SHIP', description: 'Parcels ready to leave' },
  // Semantic floor component only; operational WMS problem-bin designation is a separate workflow.
  { id: 'problem-area', label: 'Problem Bin', group: 'EXCEPTIONS', type: 'bin', zone_type: 'problem', defaultW: 1.0, defaultD: 1.0, defaultRackLevels: null, codePrefix: 'PROBLEM', description: 'Items needing attention' },
  { id: 'returns', label: 'Returns', group: 'EXCEPTIONS', type: 'bin', zone_type: 'returns', defaultW: 1.5, defaultD: 1.0, defaultRackLevels: null, codePrefix: 'RETURNS', description: 'Process returned items' },
  { id: 'quarantine', label: 'Quarantine', group: 'EXCEPTIONS', type: 'bin', zone_type: 'quarantine', defaultW: 1.0, defaultD: 1.0, defaultRackLevels: 1, codePrefix: 'QUARANTINE', description: 'Isolated stock' },
  { id: 'materials', label: 'Materials', group: 'OTHER', type: 'bin', zone_type: 'kitting', defaultW: 2.0, defaultD: 1.0, defaultRackLevels: 1, codePrefix: 'MATERIALS', description: 'Packing/kitting supplies' },
] as const satisfies readonly FloorPlanningComponentDefinition[];

export type ComponentGuidance = {
  /** What setup needs: at least one, only in some cases, or none. */
  status: 'Required' | 'Conditional' | 'Optional';
  definition: string;
  helpArticle: string;
};

/** MAP-02 11.11: what each component is for. A Problem Bin on the floor does not switch problem-bin tasks on (#1217). */
export const COMPONENT_GUIDANCE: Record<typeof FLOOR_PLANNING_COMPONENTS[number]['id'], ComponentGuidance> = {
  pick: { status: 'Required', definition: 'A rack, shelf or bin where you keep products. Setup needs at least one.', helpArticle: 'warehouse/understand-warehouse-locations' },
  aisle: { status: 'Optional', definition: 'Groups racks that stand together.', helpArticle: 'warehouse/understand-warehouse-locations' },
  pack: { status: 'Optional', definition: 'Where you pack orders.', helpArticle: 'packing/pack-orders-with-scans' },
  receive: { status: 'Optional', definition: 'Where deliveries arrive.', helpArticle: 'receiving/understand-the-receiving-workflow' },
  ship: { status: 'Optional', definition: 'Where packed orders wait for pickup.', helpArticle: 'packing/confirm-carrier-handoff-and-track-orders' },
  'problem-area': { status: 'Conditional', definition: 'A place for items with a problem. Needed when you set items aside while receiving.', helpArticle: 'problem-center/resolve-warehouse-exceptions' },
  returns: { status: 'Optional', definition: 'Where you check returned items.', helpArticle: 'returns/process-returns-in-warehouse' },
  quarantine: { status: 'Optional', definition: 'Keeps stock apart so it is not picked.', helpArticle: 'warehouse/understand-warehouse-locations' },
  materials: { status: 'Optional', definition: 'Where you keep boxes, tape and labels.', helpArticle: 'warehouse/use-floor-planning' },
};

export const helpArticleUrl = (article: string) => `https://www.lasyncro.com/help/${article}`;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function nextFloorPlanningLocationCode(
  codePrefix: string,
  zones: readonly Pick<{ location_code: string }, 'location_code'>[],
): string {
  const prefix = codePrefix.toUpperCase();
  const matchingCode = new RegExp(`^${escapeRegExp(prefix)}-(\\d+)$`, 'i');
  const usedSuffixes = new Set<number>();

  for (const zone of zones) {
    const match = matchingCode.exec(zone.location_code);
    if (!match) continue;
    const suffix = Number(match[1]);
    if (Number.isSafeInteger(suffix) && suffix > 0) usedSuffixes.add(suffix);
  }

  let suffix = 1;
  while (usedSuffixes.has(suffix)) suffix += 1;

  return `${prefix}-${String(suffix).padStart(2, '0')}`;
}

// Mirrors the server (floor-planning.controller.ts, sequentialCodes).
const MAX_SEQUENCE_NUMBER = 999_999_999;

/** MAP-02 02.4 — codes for copies: above the highest existing number, never in a gap. */
export function sequentialLocationCodes(existingCodes: readonly string[]): (prefix: string) => string {
  const used = new Set(existingCodes.map(code => code.toUpperCase()));
  const highest = new Map<string, number>();
  for (const code of used) {
    const match = /^(.+)-(\d+)$/.exec(code);
    const suffix = Number(match?.[2]);
    if (match && suffix <= MAX_SEQUENCE_NUMBER) highest.set(match[1], Math.max(highest.get(match[1]) ?? 0, suffix));
  }
  return prefix => {
    let suffix = highest.get(prefix) ?? 0;
    let code: string;
    do {
      suffix += 1;
      code = `${prefix}-${String(suffix).padStart(2, '0')}`;
    } while (used.has(code));
    highest.set(prefix, suffix);
    used.add(code);
    return code;
  };
}

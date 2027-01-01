// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 3 — MI-D10 / MI-D12.
//
// Compact, ephemeral hover previews for the Floor Planning map. A preview is a
// glance: full address, on-hand / available, and at most three product names
// (matching products first while a product search is active). It never
// carries a table — the persistent, searchable, interactive selection is the
// Location rail, so the selected location gets no preview at all.
import {
  aggregateRackStock,
  formatLocationAddress,
  rackLevelIndex,
  productDisplayName,
  normalizeProductQuery,
  variantMatchesProductQuery,
} from '@lasyncro/shared';
import type { LocationPulse, LocationStockDetail, WarehouseZone } from '@lasyncro/shared/ui';

const PREVIEW_LIMIT = 3;

/** Quantities read the same on every map; `partial` marks a sum that leaves out locations without a record. */
const units = (n: number, partial = false) => `${n} ${n === 1 ? 'unit' : 'units'}${partial ? ' recorded' : ''}`;

export function floorPlanningHoverPulses(
  zones: readonly WarehouseZone[],
  inspection: Readonly<Record<string, LocationStockDetail>> | undefined,
  options: { selectedCode: string | null; query: string | null },
): Record<string, LocationPulse> {
  const pulses: Record<string, LocationPulse> = {};
  if (!inspection) return pulses;
  const query = normalizeProductQuery(options.query);
  // MI-D16/D18 (Package 4): a rack with addressable levels previews its
  // aggregate (own record + each level once); each level previews itself.
  const levelIndex = rackLevelIndex(zones);
  // MAP-PERF-03: one index for every address on the floor.
  const byCode = new Map(zones.map((zone) => [zone.location_code, zone]));
  // An aisle or area previews what is recorded in the locations inside it, each once.
  for (const zone of zones) {
    if ((zone.type !== 'lane' && zone.type !== 'shelf') || zone.position_x == null || zone.position_y == null || zone.location_code === options.selectedCode) continue;
    const sum = aggregateRackStock(zone.location_code, zones, inspection);
    const count = sum.recordedCodes.length + sum.unknownCodes.length - 1, unknown = sum.unknownCodes.filter((code) => code !== zone.location_code).length;
    pulses[zone.location_code] = { title: formatLocationAddress(zone.location_code, byCode), rows: [
      { label: 'Locations', value: count ? `${count}${unknown ? ` · ${unknown} without a stock record` : ''}` : 'None assigned' },
      ...(sum.on_hand_quantity != null ? [{ label: 'On hand', value: units(sum.on_hand_quantity, unknown > 0) }, { label: 'Available', value: units(sum.available_quantity!, unknown > 0) }]
        : count ? [{ label: 'Stock', value: 'No stock record' }] : []),
    ] };
  }
  const targets: Array<{ code: string; levelRow?: string }> = [];
  for (const zone of zones) {
    if (zone.type !== 'bin' || zone.position_x == null || zone.position_y == null) continue;
    targets.push({ code: zone.location_code });
    for (const level of levelIndex.get(zone.location_code) ?? []) {
      targets.push({ code: level.code, levelRow: `${level.level} of ${zone.rack_levels}` });
    }
  }
  for (const { code, levelRow } of targets) {
    if (code === options.selectedCode) continue;
    const title = formatLocationAddress(code, byCode);
    const levels = levelIndex.get(code);
    const levelRows = levelRow ? [{ label: 'Shelf', value: levelRow }] : [];
    if (levels?.length) {
      const agg = aggregateRackStock(code, zones, inspection);
      const levelSummary = `${levels.length} tracked${agg.unknownCodes.length ? ` · ${agg.unknownCodes.length} without a stock record` : ''}`;
      pulses[code] = agg.on_hand_quantity == null
        ? { title, rows: [{ label: 'Stock', value: 'No stock record' }, { label: 'Shelves', value: levelSummary }] }
        : { title, rows: [
          { label: 'On hand', value: units(agg.on_hand_quantity, agg.unknownCodes.length > 0) },
          { label: 'Available', value: units(agg.available_quantity!, agg.unknownCodes.length > 0) },
          { label: 'Shelves', value: levelSummary },
        ] };
      continue;
    }
    const detail = inspection[code];
    if (!detail) {
      pulses[code] = { title, rows: [...levelRows, { label: 'Stock', value: 'No stock record' }] };
      continue;
    }
    const ordered = query
      ? [...detail.variants].sort((a, b) =>
        Number(variantMatchesProductQuery(b, query)) - Number(variantMatchesProductQuery(a, query)))
      : detail.variants;
    pulses[code] = {
      title,
      rows: [
        ...levelRows,
        { label: 'On hand', value: units(detail.on_hand_quantity) },
        { label: 'Available', value: units(detail.available_quantity) },
      ],
      preview: ordered.slice(0, PREVIEW_LIMIT).map((variant) => ({
        label: productDisplayName(variant),
        value: units(variant.on_hand_quantity),
        tone: variant.on_hand_quantity < 0 || variant.available_quantity < 0 ? 'critical' as const : 'muted' as const,
      })),
      previewRemainder: Math.max(0, detail.variants.length - PREVIEW_LIMIT),
    };
  }
  return pulses;
}

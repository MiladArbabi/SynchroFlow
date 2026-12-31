import type { LocationPulse, LocationStockDetail, LocationStockVariant, WarehouseZone } from '@lasyncro/shared/ui';
import { locationProductMatches, mapSearchLocationCodes, normalizeProductQuery, productDisplayName, productStockLabel, rackLevelIndex, variantMatchesProductQuery } from '@lasyncro/shared';
import { parentInventoryInspection } from '../floor-planning/parentInventoryInspection';

export type StockQuality = 'Phantom' | 'Physically empty' | 'Fully reserved' | 'Confirmed';
export function stockQuality(detail: LocationStockDetail): StockQuality {
  if (detail.on_hand_quantity < 0 || detail.available_quantity < 0 || detail.variants.some(v => v.on_hand_quantity < 0 || v.available_quantity < 0)) return 'Phantom';
  if (detail.on_hand_quantity === 0) return 'Physically empty';
  if (detail.on_hand_quantity > 0 && detail.available_quantity === 0 && detail.reserved_quantity > 0) return 'Fully reserved';
  return 'Confirmed';
}
const units = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'unit' : 'units'}`;
// MI-D09 — shared naming: product + variant, the actual SKU explicitly labelled.
const variantName = (v: LocationStockVariant) => productStockLabel(v);
const variantCounts = (v: LocationStockVariant) => `${v.on_hand_quantity} · ${v.available_quantity} · ${v.reserved_quantity}`;
const counts = (d: Pick<LocationStockDetail, 'on_hand_quantity' | 'available_quantity' | 'reserved_quantity'>) =>
  `${d.on_hand_quantity.toLocaleString()} on hand · ${d.available_quantity.toLocaleString()} available · ${d.reserved_quantity.toLocaleString()} reserved`;
const stockValues = (d: Pick<LocationStockDetail, 'on_hand_quantity' | 'available_quantity' | 'reserved_quantity'>): [number, number, number] =>
  [d.on_hand_quantity, d.available_quantity, d.reserved_quantity];
const stockColumns = ['Product', 'On hand', 'Available', 'Reserved'] as const;

/** Signed exact-location records are the only stock source; absence is unknown. */
export function projectOverviewStock(zones: readonly WarehouseZone[], inspection: Readonly<Record<string, LocationStockDetail>> | undefined, selectedCode: string | null, stale: boolean, productQuery: string | null = null, uncounted: ReadonlySet<string> = new Set(), loading = false) {
  // "Not counted" only where the opening count says so; a missing record alone does not prove it.
  const absent = (code: string) => uncounted.has(code) ? 'Not counted' : 'No stock record';
  // MI-D08 closure — the Stock search filters the pinned location's item list
  // (never its totals, which stay the location's truth) and orders hover
  // previews matches-first.
  const query = normalizeProductQuery(productQuery);
  const isMatch = (v: LocationStockVariant) => query != null && variantMatchesProductQuery(v, query);
  // UX-C14: when the search matches here, the matching variants are shown ONCE
  // as the pinned card's match list (local quantities), not repeated as rows.
  const contents = (variants: readonly LocationStockVariant[]) => {
    const matching = variants.filter(isMatch);
    if (query && matching.length) {
      return { shown: [] as LocationStockVariant[], note: [{label: 'Search', value: `${matching.length} of ${variants.length} items match`, tone: 'muted' as const}] };
    }
    if (!query || matching.length === 0 || matching.length === variants.length) {
      return { shown: variants, note: query && variants.length ? [{label: 'Search', value: matching.length ? `${matching.length} of ${variants.length} items match` : 'No items here match', tone: 'muted' as const}] : [] };
    }
    return { shown: matching, note: [{label: 'Search', value: `${matching.length} of ${variants.length} items match`, tone: 'muted' as const}] };
  };
  const pulses: Record<string, LocationPulse> = {};
  const presentation: Record<string, {state: 'neutral' | 'critical'; primaryBadge: {label: string} | null}> = {};
  const inspectable = new Set<string>();
  const zoneByCode = new Map(zones.map(z => [z.location_code, z]));
  // Package 4 (MI-D16): placed bins plus addressable levels of placed racks.
  const mapScope = new Set(mapSearchLocationCodes(zones));
  const levels = rackLevelIndex(zones);
  for (const [code, detail] of Object.entries(inspection ?? {})) {
    const zone = zoneByCode.get(code);
    if (!zone || zone.type !== 'bin' || !mapScope.has(code)) continue;
    const quality = stockQuality(detail);
    inspectable.add(code);
    presentation[code] = {state: quality === 'Phantom' ? 'critical' : 'neutral', primaryBadge: quality === 'Confirmed' ? null : {label: quality === 'Phantom' ? 'Stock discrepancy' : quality === 'Physically empty' ? '0 units' : quality}};
    pulses[code] = {
      title: zone.zone_type ? `${code} · ${zone.zone_type.toUpperCase()}` : code,
      matches: selectedCode === code && query ? locationProductMatches(detail.variants, query) : undefined,
      qualification: stale ? 'Last loaded' : undefined,
      preview: [...detail.variants].sort((a, b) => (Number(isMatch(b)) - Number(isMatch(a))) || (Number(b.on_hand_quantity < 0 || b.available_quantity < 0) - Number(a.on_hand_quantity < 0 || a.available_quantity < 0))).slice(0, 3).map(v => ({label: productDisplayName(v), value: units(v.on_hand_quantity), tone: v.on_hand_quantity < 0 || v.available_quantity < 0 ? 'critical' : 'muted'})),
      previewRemainder: Math.max(0, detail.variants.length - 3),
      table: selectedCode === code ? {
        columns: stockColumns,
        rows: [{label: 'Total', summary: true, values: stockValues(detail), tone: quality === 'Phantom' ? 'critical' as const : 'muted' as const}, ...contents(detail.variants).shown.map(v => ({
          label: variantName(v), variantId: v.lasyncro_variant_id, values: stockValues(v),
          tone: v.on_hand_quantity < 0 || v.available_quantity < 0 ? 'critical' as const : 'muted' as const,
        }))],
      } : undefined,
      rows: [
        {label: 'On hand', value: units(detail.on_hand_quantity)},
        {label: 'Available', value: units(detail.available_quantity)},
        ...(selectedCode === code ? [
          {label: 'Reserved', value: units(detail.reserved_quantity)},
          ...(quality === 'Confirmed' || quality === 'Physically empty' ? [] : [quality === 'Phantom' ? {label: 'Stock discrepancy', value: 'Recorded below zero', tone: 'critical' as const} : {label: 'Condition', value: quality, tone: 'muted' as const}]),
          ...contents(detail.variants).note,
          ...(contents(detail.variants).shown.length ? [{label: 'Product', value: 'On hand · Available · Reserved', tone: 'muted' as const}] : []),
          ...contents(detail.variants).shown.map(v => ({label: variantName(v), value: variantCounts(v), tone: v.on_hand_quantity < 0 || v.available_quantity < 0 ? 'critical' as const : 'muted' as const})),
        ] : [{label: 'Items', value: String(detail.variants.length)}]),
      ],
    };
  }
  for (const zone of zones) {
    if (zone.position_x == null || zone.position_y == null) continue;
    if (zone.type !== 'shelf' && zone.type !== 'lane' && !(zone.type === 'bin' && zones.some(child => child.parent_location_code === zone.location_code))) continue;
    const recorded = parentInventoryInspection(zone.location_code, zones, inspection);
    // An aisle is a way between locations, and a rack whose levels have codes of their own is only their frame: without a
    // stock record of its own neither is one more unknown location.
    const passage = (zone.type === 'lane' || levels.has(zone.location_code)) && !inspection?.[zone.location_code];
    // The location itself first, then what is recorded, then what is unknown; each in the order people read codes.
    const aggregate = { ...recorded, locations: recorded.locations.filter(row => !(passage && row.direct)).sort((a, b) =>
      Number(b.direct) - Number(a.direct) || Number(b.detail != null) - Number(a.detail != null) || a.code.localeCompare(b.code, undefined, { numeric: true })) };
    inspectable.add(zone.location_code);
    const unknownLocations = recorded.unknownLocations - (passage ? 1 : 0);
    if (aggregate.locations.length === 0) {
      pulses[zone.location_code] = { title: zone.location_code, qualification: zone.type === 'lane' ? 'Aisle' : 'Rack', rows: [{label: 'Locations', value: 'None assigned'}] };
      continue;
    }
    const phantom = aggregate.locations.some(row => row.detail && stockQuality(row.detail) === 'Phantom');
    presentation[zone.location_code] = {state: phantom ? 'critical' : 'neutral', primaryBadge: phantom ? {label: 'Stock discrepancy'} : null};
    pulses[zone.location_code] = {
      title: zone.location_code,
      matches: selectedCode === zone.location_code && query ? locationProductMatches(aggregate.total.variants, query) : undefined,
      qualification: stale ? 'Last loaded' : undefined,
      table: selectedCode === zone.location_code ? {
        columns: stockColumns,
        rows: [
          {label: unknownLocations ? 'Recorded sum (partial)' : 'Total', summary: true, values: aggregate.locations.every(row => !row.detail) ? [null, null, null] as [null, null, null] : stockValues(aggregate.total),
            missing: aggregate.locations.every(row => uncounted.has(row.code)) ? 'Not counted' : 'No stock record'},
          ...aggregate.locations.map(row => ({
            label: row.code,
            isLocation: true,
            values: row.detail ? stockValues(row.detail) : [null, null, null] as [null, null, null],
            missing: absent(row.code),
            tone: row.detail && stockQuality(row.detail) === 'Phantom' ? 'critical' as const : 'muted' as const,
          })),
          ...contents(aggregate.total.variants).shown.map(v => ({
            label: variantName(v), variantId: v.lasyncro_variant_id, values: stockValues(v),
            tone: v.on_hand_quantity < 0 || v.available_quantity < 0 ? 'critical' as const : 'muted' as const,
          })),
        ],
      } : undefined,
      rows: [
        {label: unknownLocations ? 'Recorded sum (partial)' : 'Total', value: aggregate.locations.every(row => !row.detail) ? (aggregate.locations.every(row => uncounted.has(row.code)) ? 'Not counted' : 'No stock record') : counts(aggregate.total)},
        ...(unknownLocations ? [{label: 'No stock record', value: `${unknownLocations} ${unknownLocations === 1 ? 'location' : 'locations'}`}] : []),
        ...(selectedCode === zone.location_code ? [
          ...aggregate.locations.map(row => ({
            label: row.code,
            value: row.detail ? counts(row.detail) : absent(row.code),
            tone: row.detail && stockQuality(row.detail) === 'Phantom'
              ? 'critical' as const : 'muted' as const,
          })),
          ...aggregate.locations.flatMap(row =>
            (row.detail?.variants ?? [])
              .filter(v => v.on_hand_quantity < 0 || v.available_quantity < 0)
              .map(v => ({
                label: `${row.code} · ${variantName(v)}`,
                value: counts(v),
                tone: 'critical' as const,
              }))
          ),
          ...contents(aggregate.total.variants).note,
          ...contents(aggregate.total.variants).shown.map(v => ({
            label: variantName(v),
            value: counts(v),
            tone: v.on_hand_quantity < 0 || v.available_quantity < 0
              ? 'critical' as const : 'muted' as const,
          })),
        ] : []),
      ],
    };
  }
  // Unknown stock is an answer too: the location can still be inspected, and nothing is claimed about its quantity.
  for (const zone of zones) {
    const code = zone.location_code;
    if (zone.type !== 'bin' || !mapScope.has(code) || pulses[code]) continue;
    inspectable.add(code);
    pulses[code] = {
      title: zone.zone_type ? `${code} · ${zone.zone_type.toUpperCase()}` : code,
      qualification: stale && inspection !== undefined ? 'Last loaded' : undefined,
      rows: [{label: 'Stock', value: inspection === undefined ? (loading ? 'Loading…' : 'Unavailable') : absent(code)}],
    };
  }
  const unrecorded = inspection === undefined
    ? null
    : zones.filter(zone =>
        zone.type === 'bin' &&
        zone.position_x != null &&
        zone.position_y != null &&
        inspection[zone.location_code] == null &&
        !levels.has(zone.location_code) &&
        !zones.some(parent =>
          parent.location_code === zone.parent_location_code &&
          (parent.type === 'bin' || parent.type === 'shelf')
        )
      );
  const unknownStandaloneLocations = unrecorded?.length ?? null;
  const uncountedStandaloneLocations = unrecorded?.filter(zone => uncounted.has(zone.location_code)).length ?? 0;

  return {pulses, presentation, inspectable, unknownStandaloneLocations, uncountedStandaloneLocations};
}

// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 4 — MI-D16 / MI-D18.
// Hover previews: a rack with addressable levels reports its aggregate
// (own record + each level once), with unknown levels stated, and each level
// gets its own exact-identity preview. Racks without levels are unchanged.
import { floorPlanningHoverPulses } from '../../../../modules/floor-planning/src/ui/pages/floorPlanningStockPulses';

const zone = (location_code: string, extra: Record<string, unknown> = {}) => ({
  location_code, type: 'bin', parent_location_code: null, barcode: null, active: true, children_count: 0,
  position_x: 1, position_y: 1, width: 1, depth: 1, orientation: 0, rack_levels: null, rack_level: null,
  zone_type: 'storage', last_printed_at: null, warehouse_name: null, ...extra,
}) as any;
const ZONES = [
  zone('RACK', { rack_levels: 3 }),
  zone('RACK-L1', { parent_location_code: 'RACK', rack_level: 1, position_x: null, position_y: null }),
  zone('RACK-L2', { parent_location_code: 'RACK', rack_level: 2, position_x: null, position_y: null }),
  zone('FLAT', { position_x: 4 }),
];
const variant = (name: string, on_hand_quantity: number) => ({
  lasyncro_variant_id: name, sku: name, product_title: name, variant_title: null,
  on_hand_quantity, available_quantity: on_hand_quantity, reserved_quantity: 0,
});
const detail = (...variants: ReturnType<typeof variant>[]) => ({
  on_hand_quantity: variants.reduce((s, v) => s + v.on_hand_quantity, 0),
  available_quantity: variants.reduce((s, v) => s + v.available_quantity, 0),
  reserved_quantity: 0, variants,
});
const row = (pulse: any, label: string) => pulse.rows.find((r: any) => r.label === label)?.value;

it('a rack with addressable levels aggregates its own and level records once, naming unknown levels', () => {
  const pulses = floorPlanningHoverPulses(ZONES, { RACK: detail(variant('A', 2)), 'RACK-L1': detail(variant('B', 5)) } as any,
    { selectedCode: null, query: null });
  expect(row(pulses.RACK, 'On hand')).toBe('7 units recorded');
  expect(row(pulses.RACK, 'Available')).toBe('7 units recorded');
  expect(row(pulses.RACK, 'Shelves')).toBe('2 tracked · 1 without a stock record');
});

it('each addressable level gets its own exact preview', () => {
  const pulses = floorPlanningHoverPulses(ZONES, { 'RACK-L1': detail(variant('B', 5)) } as any, { selectedCode: null, query: null });
  expect(row(pulses['RACK-L1'], 'On hand')).toBe('5 units');
  expect(row(pulses['RACK-L1'], 'Shelf')).toBe('1 of 3');
  expect(row(pulses['RACK-L2'], 'Stock')).toBe('No stock record');
});

it('with no record anywhere, the rack aggregate stays unknown (not zero)', () => {
  const pulses = floorPlanningHoverPulses(ZONES, { FLAT: detail(variant('C', 1)) } as any, { selectedCode: null, query: null });
  expect(row(pulses.RACK, 'Stock')).toBe('No stock record');
  expect(row(pulses.RACK, 'On hand')).toBeUndefined();
});

it('racks without addressable levels keep the existing preview unchanged', () => {
  const pulses = floorPlanningHoverPulses(ZONES, { FLAT: detail(variant('C', 1)) } as any, { selectedCode: null, query: null });
  expect(pulses.FLAT.rows).toEqual([{ label: 'On hand', value: '1 unit' }, { label: 'Available', value: '1 unit' }]);
});

it('parity: the shared rack aggregate equals the Overview parent inspection total', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { parentInventoryInspection } = require('../../../../apps/frontend/src/pages/floor-planning/parentInventoryInspection');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { aggregateRackStock } = require('@lasyncro/shared');
  const inspection = { RACK: detail(variant('A', 2)), 'RACK-L1': detail(variant('B', -1)), 'RACK-L2': detail(variant('C', 4)) } as any;
  const overview = parentInventoryInspection('RACK', ZONES, inspection);
  const shared = aggregateRackStock('RACK', ZONES, inspection);
  expect(shared.on_hand_quantity).toBe(overview.total.on_hand_quantity);
  expect(shared.available_quantity).toBe(overview.total.available_quantity);
  expect(shared.unknownCodes.length).toBe(overview.unknownLocations);
});

it('Overview Stock: an addressable level with a record is an inspectable map target; the rack keeps its aggregate', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { projectOverviewStock } = require('../../../../apps/frontend/src/pages/overview/overviewMapStock');
  const inspection = { RACK: detail(variant('A', 2)), 'RACK-L1': detail(variant('B', 5)) } as any;
  const stock = projectOverviewStock(ZONES, inspection, null, false);
  expect(stock.inspectable.has('RACK-L1')).toBe(true);
  expect(stock.inspectable.has('RACK')).toBe(true);
});

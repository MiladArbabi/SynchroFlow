import { fireEvent, render, screen, within } from '@testing-library/react';
import FloorPlanningModuleFT2 from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import type { WarehouseZone, LocationStockDetail } from '@lasyncro/shared/ui';

jest.mock('jsbarcode', () => ({ __esModule: true, default: jest.fn() }));

const zone = (location_code: string, overrides: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: null, barcode: null, active: true,
  children_count: 0, position_x: 1, position_y: 1, width: 1, depth: 1,
  orientation: 0, rack_levels: 1, zone_type: 'pick', last_printed_at: null,
  warehouse_name: null, ...overrides,
});
const bins = [zone('EMPTY'), zone('LOW', { position_x: 3 }), zone('FULL', { position_x: 5 })];
const occupancy = { LOW: { on_hand_quantity: 2, variants: [] }, FULL: { on_hand_quantity: 20, variants: [] } };
const detail = (on_hand_quantity: number): LocationStockDetail => ({ on_hand_quantity, available_quantity: 0, reserved_quantity: 0, variants: [] });
const inspection = { EMPTY: detail(0), LOW: detail(2), FULL: detail(20) };
const props = { data: { zones: bins, product_barcodes: [] }, gridLocations: bins,
  isLoading: false, isError: false, onRefresh: jest.fn() };

// MAP-02 10.6: names are not permanent, so a location is found by its code.
const onMap = (code: string) => document.querySelector(`[data-location-code="${code}"]`);

it('counts empty and populated bins using explicit canonical knowledge', () => {
  render(<FloorPlanningModuleFT2 {...props} gridOccupancy={occupancy} inventoryInspection={inspection} />);
  expect(screen.getByText('1 out of stock')).toBeVisible();
  expect(screen.getByText('1 low on stock')).toBeVisible();
});

it('distinguishes unavailable responses, absent canonical records and explicit zero', () => {
  const { rerender } = render(<FloorPlanningModuleFT2 {...props} />);
  expect(screen.getByText('Occupancy unavailable')).toBeVisible();
  expect(screen.queryByText(/\d+ out of stock/)).not.toBeInTheDocument();
  fireEvent.click(onMap('EMPTY')!);
  expect(screen.getAllByText('Unavailable').length).toBeGreaterThan(0);
  expect(screen.queryByText('Nothing stored here right now.')).not.toBeInTheDocument();
  rerender(<FloorPlanningModuleFT2 {...props} gridOccupancy={{}} />);
  expect(screen.getByText('0 out of stock')).toBeVisible();
  expect(screen.getByText('3 without a stock record')).toBeVisible();
  expect(screen.getAllByText('Unavailable').length).toBeGreaterThan(0);
  rerender(<FloorPlanningModuleFT2 {...props} gridOccupancy={{}} inventoryInspection={{ EMPTY: detail(0) }} />);
  expect(screen.getByText('1 out of stock')).toBeVisible();
  expect(screen.getByText('2 without a stock record')).toBeVisible();
  expect(screen.getByText('Nothing stored here right now.')).toBeVisible();
});

it('counts actual lanes rather than the parents of bins', () => {
  const zones = [zone('AISLE', { type: 'lane' }), zone('RACK'),
    zone('CHILD', { parent_location_code: 'RACK', position_x: null, position_y: null })];
  render(<FloorPlanningModuleFT2 {...props} data={{ zones, product_barcodes: [] }} gridLocations={zones} gridOccupancy={{}} />);
  expect(screen.getByText('2 bins across 1 aisle · Verified stock count unavailable')).toBeVisible();
});

it('keeps rack and shelf child identities off the floor while warning about genuine unplaced objects', () => {
  const zones = [zone('RACK'), zone('SHELF', { type: 'shelf' }),
    zone('CHILD', { parent_location_code: 'RACK', position_x: null, position_y: null }),
    zone('LEGACY', { parent_location_code: 'SHELF', position_x: 7 }),
    zone('UNPLACED', { position_x: null, position_y: null }),
    zone('ORPHAN', { parent_location_code: 'MISSING', position_y: null })];
  render(<FloorPlanningModuleFT2 {...props} data={{ zones, product_barcodes: [] }} gridLocations={zones} />);
  expect(screen.getByText('2 locations not placed on the floor')).toBeVisible();
  expect(onMap('LEGACY')).not.toBeInTheDocument();
  expect(onMap('RACK')!).toBeInTheDocument();
});

it('counts lanes even when bins have no parent links', () => {
  const zones = [zone('AISLE-1', { type: 'lane' }), zone('AISLE-2', { type: 'lane' }), ...bins];
  render(<FloorPlanningModuleFT2 {...props} data={{ zones, product_barcodes: [] }} gridLocations={zones} gridOccupancy={{}} />);
  expect(screen.getByText('3 bins across 2 aisles · Verified stock count unavailable')).toBeVisible();
});

function topFill(container: HTMLElement, code: string) {
  // MAP-01 draws names in their own layer, so the location is found by its code.
  return container.querySelector(`[data-location-code="${code}"] [data-face="top"]`)?.getAttribute('fill');
}

it('keeps negative and unknown locations distinct from empty on the map, in the overlay and Inspector', () => {
  const zones = [...bins, zone('NEGATIVE', { position_x: 7 }), zone('UNKNOWN', { position_x: 9 })];
  const canonical = { ...inspection, NEGATIVE: detail(-2) };
  const { container } = render(<FloorPlanningModuleFT2 {...props} data={{ zones, product_barcodes: [] }}
    gridLocations={zones} gridOccupancy={occupancy} inventoryInspection={canonical}
    stockByLocation={{ LOW: 'stocked', FULL: 'stocked', EMPTY: 'empty', NEGATIVE: 'below' }} />);
  const bay = (code: string) => container.querySelector(`[data-location-code="${code}"] [data-bay]`)!.getAttribute('data-bay');
  // VC01: the shelf stays open in every state; what is not confirmed is hatched.
  const hatched = (code: string) => container.querySelector(`[data-location-code="${code}"] [data-unconfirmed]`) !== null;
  expect(['EMPTY', 'NEGATIVE', 'UNKNOWN'].map(bay)).toEqual(['empty', 'below', 'unknown']);
  expect(screen.getByText('1 out of stock')).toBeVisible();
  expect(screen.getByText('1 without a stock record')).toBeVisible();
  expect(['EMPTY', 'NEGATIVE', 'UNKNOWN'].map(hatched)).toEqual([false, true, true]);
  fireEvent.click(document.querySelector('[data-location-code="NEGATIVE"]')!);
  expect(screen.getAllByText('-2 units')[0]).toBeVisible();
  expect(screen.getByText('Stock discrepancy', { selector: '[role="status"]' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Empty bins' }));
  expect(['EMPTY', 'NEGATIVE', 'UNKNOWN'].map(hatched)).toEqual([false, true, true]);
  fireEvent.click(document.querySelector('[data-location-code="UNKNOWN"]')!);
  expect(screen.getAllByText('No stock record').length).toBeGreaterThan(0);
  expect(screen.queryByText('Nothing stored here right now.')).not.toBeInTheDocument();
});

it('preserves positive Inspector quantities and never colours a location by its quantity', () => {
  const { container, rerender } = render(<FloorPlanningModuleFT2 {...props} gridOccupancy={occupancy} />);
  const positiveFill = topFill(container, 'LOW');
  rerender(<FloorPlanningModuleFT2 {...props} gridOccupancy={occupancy} inventoryInspection={inspection} />);
  expect(topFill(container, 'LOW')).toBe(positiveFill);
  expect(topFill(container, 'FULL')).toBe(positiveFill);
  fireEvent.click(onMap('LOW')!);
  expect(screen.getByText('2 units')).toBeVisible();
});


it('S4 explains stock levels, the fixed low-stock threshold and whole-warehouse summary scope', () => {
  render(<FloorPlanningModuleFT2 {...props} gridOccupancy={occupancy} inventoryInspection={inspection} />);
  expect(screen.getByRole('button', { name: 'Stock levels' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Low stock · 1–3 units' })).toBeVisible();
  // UX-C11 (ratified): one short line each; essential semantics kept.
  // VC18: the legend of the map explains the symbols; no sentence repeats it.
  expect(screen.queryByText(/Picking bin: stock/)).not.toBeInTheDocument();
  expect(screen.getByText('Counts include filtered and unplaced locations.')).toBeVisible();
  expect(screen.queryByText(/nested addresses are not separate floor objects/)).not.toBeInTheDocument();
  expect(screen.queryByText('Below 50%')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Low stock · 1–3 units' }));
  expect(screen.getByText('Not a forecast.')).toBeVisible();
});


it('S4 correction: positive legacy occupancy cannot confirm a zero stocked-bin count without canonical records', () => {
  const { container, rerender } = render(<FloorPlanningModuleFT2 {...props} gridOccupancy={occupancy} />);
  expect(screen.getByText('3 bins across 0 aisles · Verified stock count unavailable')).toBeVisible();
  expect(screen.queryByText(/across .* · 0 bins with stock/)).not.toBeInTheDocument();
  const legacyFill = topFill(container, 'LOW');
  expect(onMap('LOW')!).toBeInTheDocument();
  rerender(<FloorPlanningModuleFT2 {...props} gridOccupancy={occupancy} inventoryInspection={inspection} />);
  expect(screen.getByText('3 bins across 0 aisles · 2 bins with stock')).toBeVisible();
  expect(topFill(container, 'LOW')).toBe(legacyFill);
  fireEvent.click(onMap('LOW')!);
  expect(screen.getByText('2 units')).toBeVisible();
});

it('S4 correction: partial canonical knowledge is unavailable, while complete canonical zero confirms zero stocked bins', () => {
  const { rerender } = render(<FloorPlanningModuleFT2 {...props} gridOccupancy={{}} inventoryInspection={{ EMPTY: detail(0) }} />);
  expect(screen.getByText('3 bins across 0 aisles · Verified stock count unavailable')).toBeVisible();
  expect(screen.getByText('2 without a stock record')).toBeVisible();
  rerender(<FloorPlanningModuleFT2 {...props} gridOccupancy={{}} inventoryInspection={{ EMPTY: detail(0), LOW: detail(0), FULL: detail(0) }} />);
  expect(screen.getByText('3 bins across 0 aisles · 0 bins with stock')).toBeVisible();
});


function expectFloorFact(label: string, value: string) {
  const rail = within(screen.getByRole('complementary', { name: 'Floor summary' }));
  expect(within(rail.getByText(label).parentElement!).getByText(value)).toBeVisible();
}

it('S4 summary counts require complete canonical bin knowledge, including when some stock is known', () => {
  const { rerender } = render(<FloorPlanningModuleFT2 {...props} inventoryInspection={{ EMPTY: detail(0) }} />);
  expectFloorFact('Bins with stock', 'Unavailable');
  expectFloorFact('Low on stock', 'Unavailable');
  rerender(<FloorPlanningModuleFT2 {...props} inventoryInspection={{ LOW: detail(2) }} />);
  expectFloorFact('Bins with stock', 'Unavailable');
  expectFloorFact('Low on stock', 'Unavailable');
  rerender(<FloorPlanningModuleFT2 {...props} inventoryInspection={{ EMPTY: detail(0), LOW: detail(0), FULL: detail(0) }} />);
  expectFloorFact('Bins with stock', '0');
  expectFloorFact('Low on stock', '0');
  expect(screen.getByText('3 bins across 0 aisles · 0 bins with stock')).toBeVisible();
});

it('S4 counts only actual bins across the headline and rail, preserving signed stock and whole-warehouse scope', () => {
  const zones = [...bins, zone('NEGATIVE', { position_x: 7 }), zone('PACK', { type: 'shelf', zone_type: 'pack' })];
  const canonical = { ...inspection, NEGATIVE: detail(-2), PACK: detail(2), UNRELATED: detail(20) };
  render(<FloorPlanningModuleFT2 {...props} data={{ zones, product_barcodes: [] }} gridLocations={zones}
    gridOccupancy={occupancy} inventoryInspection={canonical} />);
  expect(screen.getByText('4 bins across 0 aisles · 2 bins with stock')).toBeVisible();
  expectFloorFact('Bins with stock', '2');
  expectFloorFact('Low on stock', '1');
  expect(screen.getByText('1 out of stock')).toBeVisible();
  expect(screen.getByText('1 low on stock')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Empty bins' }));
  expectFloorFact('Bins with stock', '2');
  expectFloorFact('Low on stock', '1');
  fireEvent.click(document.querySelector('[data-location-code="NEGATIVE"]')!);
  expect(screen.getAllByText('-2 units')[0]).toBeVisible();
});

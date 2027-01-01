/** MAP-01 C5/C7: an aisle is inspected in the existing side panel, from the records of the locations inside it. */
import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { WarehouseZone } from '@lasyncro/shared/ui';
import FloorPlanningModuleFT2 from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import { floorPlanningHoverPulses } from '../../../../modules/floor-planning/src/ui/pages/floorPlanningStockPulses';

jest.mock('jsbarcode', () => ({ __esModule: true, default: jest.fn() }));

const zone = (location_code: string, type: WarehouseZone['type'], parent: string | null, x: number): WarehouseZone => ({
  location_code, type, parent_location_code: parent, barcode: null, active: true, children_count: 0, position_x: x, position_y: 1,
  width: 1, depth: 1, orientation: 0, rack_levels: 1, zone_type: 'pick', last_printed_at: null, warehouse_name: null } as WarehouseZone);
const zones = [zone('AISLE-01', 'lane', null, 1), zone('PICK-01', 'bin', 'AISLE-01', 3), zone('PICK-02', 'bin', 'AISLE-01', 5), zone('AISLE-02', 'lane', null, 7)];
const inventoryInspection = { 'PICK-01': { on_hand_quantity: 9, available_quantity: 7, reserved_quantity: 2, variants: [] } };

it('selecting an aisle lists its locations with their stock, and keeps unknown apart from zero', () => {
  const { container } = render(<FloorPlanningModuleFT2 {...({ data: { zones, product_barcodes: [] }, gridLocations: zones, gridOccupancy: {}, inventoryInspection, isLoading: false, isError: false, onRefresh: jest.fn() } as any)} />);
  fireEvent.click(container.querySelector('[data-location-code="AISLE-01"] polygon')!);
  const rail = within(screen.getByRole('complementary', { name: 'Location AISLE-01' }));
  for (const [label, value] of [['On hand', '9 units recorded'], ['Available', '7 units recorded'], ['Reserved', '2 units recorded'], ['Locations', '2 · 1 without a stock record']]) expect(rail.getByText(label).parentElement).toHaveTextContent(value);
  const list = within(rail.getByRole('list', { name: 'Locations inside' }));
  expect(list.getByText('PICK-01').closest('li')).toHaveTextContent('9');
  expect(list.getByText('PICK-02').closest('li')).toHaveTextContent('No stock record');
  expect(container.querySelector('[data-testid="isometric-pulse-card"]')).toBeNull();
});
it('previews every aisle on hover, also one without locations', () => {
  const pulses = floorPlanningHoverPulses(zones, inventoryInspection, { selectedCode: null, query: null });
  expect(pulses['AISLE-01'].rows).toEqual([{ label: 'Locations', value: '2 · 1 without a stock record' }, { label: 'On hand', value: '9 units recorded' }, { label: 'Available', value: '7 units recorded' }]);
  expect(pulses['AISLE-02'].rows).toEqual([{ label: 'Locations', value: 'None assigned' }]);
});

describe('MAP-01 F02–F04: the panel of a location', () => {
  const variant = (id: string, n: number) => ({ lasyncro_variant_id: id, product_title: `Product ${id}`, variant_title: 'Default Title', sku: id, barcode: null, lasyncro_barcode: null, on_hand_quantity: n, available_quantity: n, reserved_quantity: 0 });
  const show = (over: object, code: string) => {
    const view = render(<FloorPlanningModuleFT2 {...({ data: { zones, product_barcodes: [] }, gridLocations: zones, gridOccupancy: {}, inventoryInspection, isLoading: false, isError: false, onRefresh: jest.fn(), ...over } as any)} />);
    fireEvent.click(view.container.querySelector(`[data-location-code="${code}"] polygon`)!);
    return within(screen.getByRole('complementary', { name: `Location ${code}` }));
  };
  it('lists every product inside an aisle once, with its units summed', () => {
    const stock = (...variants: ReturnType<typeof variant>[]) => ({ on_hand_quantity: 5, available_quantity: 5, reserved_quantity: 0, variants });
    const rail = show({ inventoryInspection: { 'PICK-01': stock(variant('v1', 3), variant('v2', 2)), 'PICK-02': stock(variant('v1', 4)) } }, 'AISLE-01');
    const rows = within(rail.getByRole('list', { name: 'Contents' })).getAllByRole('listitem');
    expect(rows.map(r => r.textContent)).toEqual([expect.stringMatching(/v1.*7$/), expect.stringMatching(/v2.*2$/)]);
  });
  it('names the work at a location, opens its existing screen, and shows its outline and legend on the map', () => {
    const onOpenWork = jest.fn(), work = { state: 'action', label: 'Opening count due', action: { label: 'Open count →', to: '/warehouse/operations?countTaskId=t' } };
    const rail = show({ workStateByLocation: { 'PICK-02': 'action' }, workByLocation: { 'PICK-02': work }, mapLegend: [{ mark: 'action', label: 'Action required' }], onOpenWork }, 'PICK-02');
    expect(rail.getByRole('group', { name: 'Work at this location' })).toHaveTextContent('Opening count due');
    fireEvent.click(rail.getByRole('button', { name: 'Open count →' }));
    expect(onOpenWork).toHaveBeenCalledWith('/warehouse/operations?countTaskId=t');
    expect(document.querySelector('[data-work="PICK-02"]')).toHaveAttribute('data-work-state', 'action');
    expect(within(screen.getByRole('list', { name: 'Map legend' })).getByText('Action required')).toBeInTheDocument();
  });
});

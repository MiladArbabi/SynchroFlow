/** Release D slice 3, M2: an inactive location is on no isometric map: Overview, Floor Planning, and the work screens alike. */
import { render, screen } from '@testing-library/react';
import { IsometricCanvas, type WarehouseZone } from '@lasyncro/shared/ui';

const zone = (location_code: string, x: number | null, over: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: 'FLOOR', barcode: null, active: true, children_count: 0, position_x: x, position_y: x == null ? null : 3, width: 1, depth: 1,
  orientation: 0, rack_levels: 3, zone_type: 'pick', last_printed_at: null, warehouse_name: null, ...over } as WarehouseZone);
const floor = zone('FLOOR', 0, { type: 'warehouse', parent_location_code: null, position_y: 0, width: 16, depth: 14, rack_levels: null, zone_type: null });
const codes = (c: HTMLElement) => [...c.querySelectorAll('[data-location-code]')].map((e) => e.getAttribute('data-location-code'));

it('is not drawn, not named and not counted as unplaced', () => {
  const { container } = render(<IsometricCanvas zones={[floor, zone('ON', 3), zone('OFF', 6, { active: false }), zone('LOOSE', null, { active: false })]}
    stockByLocation={{ OFF: 'stocked' }} selectedLocationCode="OFF" />);
  expect(codes(container)).toContain('ON');
  expect(codes(container)).not.toContain('OFF');
  expect(container.querySelector('svg')).not.toHaveTextContent('OFF');
  expect(screen.queryByText(/not placed on the floor/)).not.toBeInTheDocument();
});

it('an inactive shelf keeps no address on its rack, and the rack itself stays', () => {
  const shelf = (n: number, active: boolean) => zone(`R-L${n}`, null, { parent_location_code: 'R', rack_level: n, rack_levels: null, active });
  const { container } = render(<IsometricCanvas zones={[floor, zone('R', 3), shelf(1, true), shelf(2, false)]} stockByLocation={{ 'R-L1': 'stocked', 'R-L2': 'stocked' }} />);
  expect([...container.querySelectorAll('[data-stock-bin]')].map((e) => e.getAttribute('data-stock-bin'))).toEqual(['R-L1']);
  expect(codes(container)).toContain('R');
});

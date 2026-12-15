// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C12 / C14 / C15 / C17 — Floor Planning
// uses the same shared search field and exact-variant inspection as Overview.
// The selected-location rail is the one anchored match list.
import { fireEvent, render, screen, within } from '@testing-library/react';
import FloorPlanningModuleFT2 from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import type { WarehouseZone } from '@lasyncro/shared/ui';

jest.mock('jsbarcode', () => ({ __esModule: true, default: jest.fn() }));

const zone = (location_code: string, overrides: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: 'ROOT', barcode: null, active: true,
  children_count: 0, position_x: 1, position_y: 1, width: 1, depth: 1,
  orientation: 0, rack_levels: 1, zone_type: 'pick', last_printed_at: null, warehouse_name: null, ...overrides,
});
const zones = [zone('ROOT', { type: 'warehouse', parent_location_code: null, position_x: null, position_y: null }),
  zone('BIN-A', { position_x: 2 }), zone('BIN-B', { position_x: 5 })];
const mug = { lasyncro_variant_id: 'v-mug', product_title: 'Blue Mug', variant_title: 'Large', sku: 'MUG-L',
  barcode: null, lasyncro_barcode: null, on_hand_quantity: 3, available_quantity: 1, reserved_quantity: 2 };
const inventoryInspection = { 'BIN-A': { on_hand_quantity: 3, available_quantity: 1, reserved_quantity: 2, variants: [mug] } };
const base = { data: { zones, product_barcodes: [] }, gridLocations: zones, inventoryInspection,
  isLoading: false, isError: false, onRefresh: jest.fn(), gridOccupancy: {} };
const box = () => screen.getByRole('combobox', { name: 'Find product' });
const type = (v: string) => { fireEvent.focus(box()); fireEvent.change(box(), { target: { value: v } }); };

it('C12: suggestions after 2+ characters; choosing inspects the exact variant and keeps the query', () => {
  const onInspectProduct = jest.fn();
  const { container } = render(<FloorPlanningModuleFT2 {...base} onInspectProduct={onInspectProduct} />);
  type('mug');
  const option = screen.getByRole('option');
  expect(option).toHaveTextContent('Blue Mug');
  expect(option).toHaveTextContent('Large · SKU MUG-L · 1 location · 3 on hand');
  fireEvent.mouseDown(option);
  expect(onInspectProduct).toHaveBeenCalledWith('v-mug');
  expect(box()).toHaveValue('mug');
  expect(container.querySelector('[data-search-highlight="BIN-A"]')).not.toBeNull();
});

it('C14/C15: the rail match rows show thumbnail, variant/SKU and local quantity, and inspect the variant', () => {
  const onInspectProduct = jest.fn();
  render(<FloorPlanningModuleFT2 {...base} onInspectProduct={onInspectProduct} productThumbnails={{ 'v-mug': 'https://cdn.example/mug.png' }}
    inspectLocationRequest={{ code: 'BIN-A', seq: 1 }} />);
  type('mug');
  fireEvent.keyDown(box(), { key: 'Escape' });
  const rail = screen.getByRole('complementary', { name: 'Location BIN-A' });
  const row = within(within(rail).getByRole('list', { name: 'Contents' })).getByRole('button', { name: /Blue Mug/ });
  expect(row).toHaveTextContent('Blue Mug · Large');
  expect(row).toHaveTextContent('SKU MUG-L');
  expect(row).toHaveTextContent('3');
  expect(row.querySelector('img')).toHaveAttribute('src', 'https://cdn.example/mug.png');
  fireEvent.click(row);
  expect(onInspectProduct).toHaveBeenCalledWith('v-mug');
  // C17 — the origin search and selection remain.
  expect(box()).toHaveValue('mug');
  expect(screen.getByRole('complementary', { name: 'Location BIN-A' })).toBeInTheDocument();
});

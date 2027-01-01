// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 3 — MI-D08 / MI-D09 / MI-D10 / MI-D12.
// Floor Planning contextual product search: name, SKU or barcode highlights
// matching locations (own marker channel) and filters the selected location's
// contents. The product-location deep link (variantFocusBins) uses the same
// channel. Hover previews are compact; the rail is the persistent selection.
import { fireEvent, render, screen, within } from '@testing-library/react';
import FloorPlanningModuleFT2 from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import { floorPlanningHoverPulses } from '../../../../modules/floor-planning/src/ui/pages/floorPlanningStockPulses';
import type { WarehouseZone } from '@lasyncro/shared/ui';

jest.mock('jsbarcode', () => ({ __esModule: true, default: jest.fn() }));

const zone = (location_code: string, overrides: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: 'ROOT', barcode: null, active: true,
  children_count: 0, position_x: 1, position_y: 1, width: 1, depth: 1,
  orientation: 0, rack_levels: 1, zone_type: 'pick', last_printed_at: null,
  warehouse_name: null, ...overrides,
});
const zones = [
  zone('ROOT', { type: 'warehouse', parent_location_code: null, position_x: null, position_y: null }),
  zone('BIN-A', { position_x: 2 }), zone('BIN-B', { position_x: 5 }), zone('BIN-C', { position_x: 8 }),
];
const mug = { lasyncro_variant_id: 'v-mug', product_title: 'Blue Mug', variant_title: 'Large', sku: 'MUG-L',
  barcode: '0123456789012', lasyncro_barcode: 'LSP-000042', on_hand_quantity: 3, available_quantity: 1, reserved_quantity: 2 };
const tea = { lasyncro_variant_id: 'v-tea', product_title: 'Teapot', variant_title: 'Default Title', sku: null,
  barcode: null, lasyncro_barcode: null, on_hand_quantity: 5, available_quantity: 5, reserved_quantity: 0 };
const inventoryInspection = {
  'BIN-A': { on_hand_quantity: 8, available_quantity: 6, reserved_quantity: 2, variants: [mug, tea] },
  'BIN-B': { on_hand_quantity: 5, available_quantity: 5, reserved_quantity: 0, variants: [tea] },
};
const props = { data: { zones, product_barcodes: [] }, gridLocations: zones, inventoryInspection,
  isLoading: false, isError: false, onRefresh: jest.fn(), gridOccupancy: {} };

const markers = (c: HTMLElement) => Array.from(c.querySelectorAll('[data-search-match]')).map((m) => m.getAttribute('data-search-match')).sort();
const search = (value: string) => fireEvent.change(screen.getByRole('combobox', { name: 'Find product' }), { target: { value } });
const rail = (code: string) => screen.getByRole('complementary', { name: `Location ${code}` });

describe('MI-D08 — contextual product search on the map', () => {
  it.each([['name', 'blue mug'], ['variant', 'large'], ['SKU', 'MUG-L'], ['barcode', '0123456789012']])(
    'by %s highlights exactly the locations holding it', (_l, q) => {
      const { container } = render(<FloorPlanningModuleFT2 {...props} />);
      search(q);
      expect(markers(container)).toEqual(['BIN-A']);
      expect(screen.getByRole('status', { name: 'Product search result' })).toHaveTextContent('1 location with stock · 1 location unknown');
    });

  it('zero matches is stated, not silent', () => {
    const { container } = render(<FloorPlanningModuleFT2 {...props} />);
    search('kettle');
    expect(markers(container)).toEqual([]);
    expect(screen.getByRole('status', { name: 'Product search result' })).toHaveTextContent('No location holds a matching product');
  });

  it('clearing the search removes every marker', () => {
    const { container } = render(<FloorPlanningModuleFT2 {...props} />);
    search('teapot');
    expect(markers(container)).toEqual(['BIN-A', 'BIN-B']);
    fireEvent.click(screen.getByRole('button', { name: 'Clear product search' }));
    expect(markers(container)).toEqual([]);
  });

  it('filters the selected location contents to matching products, with Show all', () => {
    render(<FloorPlanningModuleFT2 {...props} inspectLocationRequest={{ code: 'BIN-A', seq: 1 }} />);
    search('mug');
    const contents = within(rail('BIN-A')).getByRole('list', { name: 'Contents' });
    expect(within(contents).getAllByRole('listitem')).toHaveLength(1);
    expect(rail('BIN-A')).toHaveTextContent('1 of 2 items match');
    fireEvent.click(within(rail('BIN-A')).getByRole('button', { name: 'Show all items' }));
    expect(within(contents).getAllByRole('listitem')).toHaveLength(2);
  });

  it('restores the product-location deep link through the same match channel, dismissible', () => {
    const { container } = render(<FloorPlanningModuleFT2 {...props} variantFocusBins={['BIN-B', 'BIN-C']} />);
    expect(markers(container)).toEqual(['BIN-B', 'BIN-C']);
    expect(screen.getByRole('status', { name: 'Product search result' }))
      .toHaveTextContent('2 locations with available stock for the linked product · reserved, zero and negative records are not included — search the product to see them');
    fireEvent.click(screen.getByRole('button', { name: 'Clear product search' }));
    expect(markers(container)).toEqual([]);
  });
});

describe('MI-D08 closure — truthful result semantics', () => {
  it('a zero record is not marked as stock; reserved and negative are distinguished', () => {
    const zero = { ...mug, on_hand_quantity: 0, available_quantity: 0, reserved_quantity: 0 };
    const neg = { ...mug, on_hand_quantity: -1, available_quantity: -1, reserved_quantity: 0 };
    const res = { ...mug, on_hand_quantity: 2, available_quantity: 0, reserved_quantity: 2 };
    const { container } = render(<FloorPlanningModuleFT2 {...props} inventoryInspection={{
      'BIN-A': { on_hand_quantity: 0, available_quantity: 0, reserved_quantity: 0, variants: [zero] },
      'BIN-B': { on_hand_quantity: -1, available_quantity: -1, reserved_quantity: 0, variants: [neg] },
      'BIN-C': { on_hand_quantity: 2, available_quantity: 0, reserved_quantity: 2, variants: [res] },
    }} />);
    search('mug');
    expect(markers(container)).toEqual(['BIN-B', 'BIN-C']);
    expect(screen.getByRole('status', { name: 'Product search result' }))
      .toHaveTextContent('1 fully reserved · 1 negative (discrepancy) · 1 recorded at zero, not marked');
  });
});

describe('MI-D09 — rail names products meaningfully', () => {
  it('shows product · variant and the actual SKU; never a variant title as SKU', () => {
    render(<FloorPlanningModuleFT2 {...props} inspectLocationRequest={{ code: 'BIN-A', seq: 1 }} />);
    const items = within(within(rail('BIN-A')).getByRole('list', { name: 'Contents' })).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Blue Mug · Large');
    expect(items[0]).toHaveTextContent('SKU MUG-L');
    expect(items[1]).toHaveTextContent('Teapot');
    expect(items[1]).not.toHaveTextContent('SKU');
    expect(items[1]).not.toHaveTextContent('Default Title');
  });

  it('keeps reserved stock visible next to on-hand quantity', () => {
    render(<FloorPlanningModuleFT2 {...props} inspectLocationRequest={{ code: 'BIN-A', seq: 1 }} />);
    const items = within(within(rail('BIN-A')).getByRole('list', { name: 'Contents' })).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('2 reserved');
  });
});

describe('MI-D10 / MI-D12 — compact, ephemeral hover previews', () => {
  const pulses = (selected: string | null, query: string | null = null) =>
    floorPlanningHoverPulses(zones, inventoryInspection, { selectedCode: selected, query });

  it('are compact: address title, quantities and at most three product names; no table', () => {
    const p = pulses(null)['BIN-A'];
    expect(p.title).toBe('BIN-A');
    expect(p.table).toBeUndefined();
    expect(p.preview!.length).toBeLessThanOrEqual(3);
    expect(p.preview!.map((r) => r.label)).toEqual(['Blue Mug · Large', 'Teapot']);
    expect(p.rows).toEqual([{ label: 'On hand', value: '8 units' }, { label: 'Available', value: '6 units' }]);
  });
  it('put matching products first while searching', () => {
    expect(pulses(null, 'teapot')['BIN-A'].preview![0].label).toBe('Teapot');
  });
  it('omit the selected location: the persistent rail owns it', () => {
    expect(pulses('BIN-A')['BIN-A']).toBeUndefined();
    expect(pulses('BIN-A')['BIN-B']).toBeDefined();
  });
  it('say unknown when a placed bin has no stock record (absence is not zero)', () => {
    expect(pulses(null)['BIN-C'].rows).toEqual([{ label: 'Stock', value: 'No stock record' }]);
  });
  it('without stock data, no previews at all', () => {
    expect(floorPlanningHoverPulses(zones, undefined, { selectedCode: null, query: null })).toEqual({});
  });
});

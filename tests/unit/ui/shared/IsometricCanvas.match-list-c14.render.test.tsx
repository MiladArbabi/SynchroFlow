// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C14 — one anchored match list on the
// pinned location card: vertically stacked, thumbnail where available, product,
// variant/SKU and local quantity; activating an item inspects that variant.
import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { IsometricCanvas, type WarehouseZone } from '@lasyncro/shared/ui';

const zone = (location_code: string, x: number): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: null, barcode: null, active: true, children_count: 0,
  position_x: x, position_y: 1, width: 1, depth: 0.5, orientation: 0, rack_levels: 1, zone_type: 'storage',
  last_printed_at: null, warehouse_name: null,
});
const PULSES = {
  'A-1': { title: 'A-1', rows: [{ label: 'On hand', value: '8 units' }], matches: [
    { variantId: 'v1', title: 'Blue Mug', detail: 'Large · SKU MUG-L', quantity: '5 on hand · 5 available', critical: false },
    { variantId: 'v2', title: 'Blue Mug', detail: 'Small · SKU MUG-S', quantity: '-1 on hand · -1 available', critical: true },
  ] },
};
const pin = () => fireEvent.keyDown(screen.getByRole('button', { name: 'Inspect location A-1' }), { key: 'Enter' });
const renderCanvas = (onInspectProduct = jest.fn()) => {
  render(<IsometricCanvas zones={[zone('A-1', 1)]} enableHoverFocus inspectableLocationCodes={new Set(['A-1'])}
    locationPulseByCode={PULSES} onSelect={jest.fn()}
    onInspectProduct={onInspectProduct} productThumbnails={{ v1: 'https://cdn.example/mug-l.png' }} />);
  pin();
  return onInspectProduct;
};

it('renders the matches once, stacked, on the pinned card', () => {
  renderCanvas();
  const list = within(screen.getByTestId('isometric-pulse-card')).getByRole('list', { name: 'Matching products' });
  const items = within(list).getAllByRole('button');
  expect(items.map((b) => b.textContent)).toEqual([
    expect.stringContaining('Blue Mug'), expect.stringContaining('Blue Mug'),
  ]);
  expect(items[0]).toHaveTextContent('Large · SKU MUG-L');
  expect(items[0]).toHaveTextContent('5 on hand · 5 available');
  expect(items[0].querySelector('img')).toHaveAttribute('src', 'https://cdn.example/mug-l.png');
  expect(items[1].querySelector('img')).toBeNull();
  expect(items[1]).toHaveAttribute('data-tone', 'critical');
  expect(screen.getAllByRole('list', { name: 'Matching products' })).toHaveLength(1);
});

it('activating a match inspects that exact variant', () => {
  const onInspect = renderCanvas();
  fireEvent.click(screen.getByRole('button', { name: /Small · SKU MUG-S/ }));
  expect(onInspect).toHaveBeenCalledWith('v2');
});

it('without an inspect handler the list is read-only', () => {
  render(<IsometricCanvas zones={[zone('A-1', 1)]} enableHoverFocus inspectableLocationCodes={new Set(['A-1'])}
    locationPulseByCode={PULSES} onSelect={jest.fn()} />);
  pin();
  const list = screen.getByRole('list', { name: 'Matching products' });
  expect(within(list).queryAllByRole('button')).toHaveLength(0);
  expect(within(list).getAllByRole('listitem')).toHaveLength(2);
});

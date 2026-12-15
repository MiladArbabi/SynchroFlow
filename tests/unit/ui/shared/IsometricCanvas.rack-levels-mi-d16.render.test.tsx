// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 4 — MI-D13 / MI-D16.
// Addressable rack levels render as individually selectable slices of their
// host rack; decorative levels stay purely visual. Selection and search
// highlight the exact level; the host rack keeps its own identity.
import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { IsometricCanvas, type WarehouseZone } from '@lasyncro/shared/ui';

const zone = (location_code: string, extra: Partial<WarehouseZone> & { rack_level?: number | null } = {}): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: null, barcode: null, active: true,
  children_count: 0, position_x: 1, position_y: 1, width: 1, depth: 1, orientation: 0,
  rack_levels: 1, zone_type: 'storage', last_printed_at: null, warehouse_name: null, ...extra,
} as WarehouseZone);
const ZONES = [
  zone('RACK', { rack_levels: 4 }),
  zone('RACK-L1', { parent_location_code: 'RACK', rack_level: 1, position_x: null, position_y: null }),
  zone('RACK-L3', { parent_location_code: 'RACK', rack_level: 3, position_x: null, position_y: null }),
  zone('DECOR', { rack_levels: 3, position_x: 5 }),
];

const levelSlices = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('[data-rack-level-code]')).map((n) => [
    n.getAttribute('data-rack-level-code'), n.getAttribute('data-rack-level'),
  ]);

it('renders addressable levels as exact-code slices; decorative levels carry no identity', () => {
  const { container } = render(<IsometricCanvas zones={ZONES} />);
  expect(levelSlices(container).sort()).toEqual([['RACK-L1', '1'], ['RACK-L3', '3']]);
  // Decorative rack (DECOR) and unclaimed levels of RACK (2, 4) render as before.
  const decorLabel = Array.from(container.querySelectorAll('text')).find((t) => t.textContent === 'DECOR');
  expect(decorLabel?.closest('g')?.querySelector('[data-rack-level-code]')).toBeNull();
  // Level children are not separate floor objects (no duplicate box label).
  expect(Array.from(container.querySelectorAll('text')).some((t) => t.textContent === 'RACK-L1')).toBe(false);
});

it('flat warehouses and racks without addressable levels render no level targets', () => {
  const { container } = render(<IsometricCanvas zones={[zone('A', { rack_levels: 3 }), zone('B', { rack_levels: null, position_x: 4 })]} />);
  expect(container.querySelectorAll('[data-rack-level-code]')).toHaveLength(0);
});

it('clicking a level selects that exact level identity, not the host rack', () => {
  const onSelect = jest.fn();
  const onZoneClick = jest.fn();
  const { container } = render(<IsometricCanvas zones={ZONES} onSelect={onSelect} onZoneClick={onZoneClick} enableHoverFocus />);
  const slice = container.querySelector('[data-rack-level-code="RACK-L3"]')!;
  expect(slice.getAttribute('aria-label')).toBe('Inspect level 3 · RACK-L3');
  fireEvent.click(slice);
  expect(onZoneClick).toHaveBeenCalledWith('RACK-L3');
  expect(onZoneClick).not.toHaveBeenCalledWith('RACK');
  expect(onSelect).toHaveBeenLastCalledWith('RACK-L3');
});

it('keyboard activation of a level selects the exact level', () => {
  const onSelect = jest.fn();
  const { container } = render(<IsometricCanvas zones={ZONES} onSelect={onSelect} enableHoverFocus />);
  const slice = container.querySelector('[data-rack-level-code="RACK-L1"]')!;
  expect(slice.getAttribute('tabindex')).toBe('0');
  fireEvent.keyDown(slice, { key: 'Enter' });
  expect(onSelect).toHaveBeenLastCalledWith('RACK-L1');
});

it('a selected level is outlined on its own slice; the host rack is not shown as selected', () => {
  const { container } = render(<IsometricCanvas zones={ZONES} selectedLocationCode="RACK-L3" />);
  const slice = container.querySelector('[data-rack-level-code="RACK-L3"]')!;
  expect(slice.getAttribute('data-level-selected')).toBe('true');
  expect(container.querySelector('[data-rack-level-code="RACK-L1"]')!.getAttribute('data-level-selected')).toBeNull();
  const host = Array.from(container.querySelectorAll('text')).find((t) => t.textContent === 'RACK')!.closest('g')!;
  // The host's own dashed selection outline is reserved for selecting the rack itself.
  expect(host.querySelector(':scope > polygon[stroke-dasharray="4 2"]')).toBeNull();
});

it('search matches on a level mark the exact slice and keep the host visible (not dimmed)', () => {
  const { container } = render(<IsometricCanvas zones={ZONES} searchMatchCodes={new Set(['RACK-L1'])} />);
  expect(container.querySelector('[data-rack-level-code="RACK-L1"]')!.getAttribute('data-level-search-match')).toBe('true');
  expect(container.querySelector('[data-rack-level-code="RACK-L3"]')!.getAttribute('data-level-search-match')).toBeNull();
  const marker = container.querySelector('[data-search-match]');
  expect(marker?.getAttribute('data-search-match')).toBe('RACK-L1');
  const host = Array.from(container.querySelectorAll('text')).find((t) => t.textContent === 'RACK')!.closest('g')!;
  expect(host.getAttribute('opacity')).toBe('1');
  const decor = Array.from(container.querySelectorAll('text')).find((t) => t.textContent === 'DECOR')!.closest('g')!;
  expect(decor.getAttribute('opacity')).not.toBe('1');
});

it('Phase A: a destination on a level marks that exact slice with the destination tone; the rack is not the destination', () => {
  const { container } = render(<IsometricCanvas zones={ZONES} destinationHighlight={{ locationCode: 'RACK-L3', tone: 'confirmed' }} />);
  expect(container.querySelector('[data-rack-level-code="RACK-L3"]')!.getAttribute('data-level-destination')).toBe('confirmed');
  expect(container.querySelector('[data-rack-level-code="RACK-L1"]')!.getAttribute('data-level-destination')).toBeNull();
  const host = Array.from(container.querySelectorAll('text')).find((t) => t.textContent === 'RACK')!.closest('g')!;
  expect(host.querySelector(':scope > [data-destination-tone]')).toBeNull();
});

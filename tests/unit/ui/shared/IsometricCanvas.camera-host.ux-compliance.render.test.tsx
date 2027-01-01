/**
 * UX-COMPLIANCE-02 — below `lg` a host draws the camera controls in its toolbar, so they never cover a bin.
 * Without a host they stay over the map, as on desktop.
 */
import { render, screen } from '@testing-library/react';
import { IsometricCanvas, type WarehouseZone } from '@lasyncro/shared/ui';

const zones: WarehouseZone[] = [{ location_code: 'A-1', type: 'bin', parent_location_code: null, barcode: null, active: true,
  children_count: 0, position_x: 1, position_y: 1, width: 1, depth: 1, orientation: 0, rack_levels: 3, zone_type: 'storage',
  last_printed_at: null, warehouse_name: null }];
const names = ['Zoom in', 'Zoom out', 'Reset view'];

it('draws the camera controls over the map by default', () => {
  const view = render(<IsometricCanvas zones={zones} />);
  for (const name of names) expect(view.container.contains(screen.getByRole('button', { name }))).toBe(true);
});

it('draws every camera control in the host toolbar, and none over the map', () => {
  const host = document.body.appendChild(document.createElement('div'));
  const view = render(<IsometricCanvas zones={zones} cameraHost={host} />);
  for (const name of names) expect(host.contains(screen.getByRole('button', { name }))).toBe(true);
  expect(view.container.querySelector('[data-map-camera]')).toBeNull();
  view.unmount();
  expect(host.childElementCount).toBe(0);
  host.remove();
});

// tests/unit/ui/shared/IsometricCanvas.occupancy-knowledge.render.test.tsx
//
// MAP-05 R5 — the map never turns a quantity into a share of a capacity. It
// used to assume 10 units per rack level, which nobody records (V03, W2.10).
// Replaces the earlier contract for the occupancy scale (known, unknown and
// empty tiers), which had no caller left. Recorded stock is shown by
// `stockByLocation`; missing stock stays unknown there.

import React from 'react';
import { render } from '@testing-library/react';
import { IsometricCanvas, type WarehouseZone } from '@lasyncro/shared/ui';

function makeZone(overrides: Partial<WarehouseZone> = {}): WarehouseZone {
  return {
    location_code: 'KNOWN-1',
    type: 'bin',
    parent_location_code: null,
    barcode: null,
    active: true,
    children_count: 0,
    position_x: 1,
    position_y: 1,
    width: 1,
    depth: 0.5,
    orientation: 0,
    rack_levels: 1,
    zone_type: 'storage',
    last_printed_at: null,
    warehouse_name: null,
    ...overrides,
  };
}

function topFaceFill(container: HTMLElement, locationCode: string): string | null {
  const boxGroup = container.querySelector(`[data-location-code="${locationCode}"]`);
  if (!boxGroup) throw new Error(`No enclosing <g> found for ${locationCode}`);
  const polygon = boxGroup.querySelector('[data-face="top"]');
  if (!polygon) throw new Error(`No top-face polygon found for ${locationCode}`);
  return polygon.getAttribute('fill');
}

const draw = (props: object, rack_levels = 1) => {
  const { container, unmount } = render(<IsometricCanvas zones={[makeZone({ rack_levels })]} {...props} />);
  const drawn = { fill: topFaceFill(container, 'KNOWN-1'), text: container.textContent };
  unmount();
  return drawn;
};

describe('IsometricCanvas — no assumed capacity', () => {
  it.each([[0, 1], [5, 1], [10, 1], [40, 3]])('%i units on %i shelves are not drawn as a share of anything', (on_hand_quantity, shelves) => {
    expect(draw({ occupancy: { 'KNOWN-1': { on_hand_quantity } } }, shelves)).toEqual(draw({}, shelves));
  });

  it('missing stock is not drawn as empty', () => {
    expect(draw({ occupancy: {} })).toEqual(draw({}));
  });

  it('there is no legend of percentages', () => {
    expect(draw({ overlay: 'occupancy', showLegend: true }).text).not.toMatch(/%|Hot/);
  });
});

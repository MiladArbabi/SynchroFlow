/** UX-COMPLIANCE-02 corrections: a phone scrolls Floor planning as one page around a map tall enough to work. */
import React from 'react';
import { render, screen } from '@testing-library/react';
import FloorPlanningModuleFT2 from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import type { WarehouseZone } from '@lasyncro/shared/ui';
import { boundsAbove, styleAtWidth } from '../_support/styleAtWidth';

jest.mock('jsbarcode', () => ({ __esModule: true, default: jest.fn() }));

const bin: WarehouseZone = { location_code: 'PICK-01', type: 'bin', parent_location_code: null, barcode: null, active: true,
  children_count: 0, position_x: 1, position_y: 1, width: 1, depth: 1, orientation: 0, rack_levels: 1, zone_type: 'pick',
  last_printed_at: null, warehouse_name: null };
const show = () => render(<FloorPlanningModuleFT2 data={{ zones: [bin], product_barcodes: [] }} gridLocations={[bin]}
  isLoading={false} isError={false} onRefresh={jest.fn()} />);
const canvasBox = () => document.querySelector('[data-floor-map-canvas]')!;

it.each([375, 390])('at %ipx the map and the floor summary grow with the page', width => {
  show();
  const rail = screen.getByRole('complementary', { name: 'Floor summary' });
  expect(boundsAbove(canvasBox(), width)).toEqual([]);
  expect(boundsAbove(screen.getByRole('button', { name: 'Locations & labels' }), width)).toEqual([]);
  expect(boundsAbove(rail.querySelector('p')!, width)).toEqual([]);
  // Room for the counts at the top and the camera buttons at the bottom without one covering the other.
  expect(parseInt(styleAtWidth(canvasBox(), width).height, 10)).toBeGreaterThanOrEqual(360);
});

it('a wide screen keeps the map bounded to the window', () => {
  show();
  expect(boundsAbove(canvasBox(), 1280)).toContain('full height');
  expect(styleAtWidth(canvasBox(), 1280).height).toBe('auto');
});

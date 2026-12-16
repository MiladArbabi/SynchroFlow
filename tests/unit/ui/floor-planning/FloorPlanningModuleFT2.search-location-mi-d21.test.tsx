// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 1 — MI-D21.
// A Global Search Location result opens the EXISTING Floor Planning spatial
// inspection for that exact location: the same selection a click produces.
import { render, screen, fireEvent, within } from '@testing-library/react';
import FloorPlanningModuleFT2 from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import type { WarehouseZone } from '@lasyncro/shared/ui';

jest.mock('jsbarcode', () => ({ __esModule: true, default: jest.fn() }));

const zone = (location_code: string, overrides: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: null, barcode: null, active: true,
  children_count: 0, position_x: 1, position_y: 1, width: 1, depth: 1,
  orientation: 0, rack_levels: 1, zone_type: 'pick', last_printed_at: null,
  warehouse_name: null, ...overrides,
});
const bins = [zone('A-01'), zone('A-02', { position_x: 3 })];
const props = { data: { zones: bins, product_barcodes: [] }, gridLocations: bins,
  isLoading: false, isError: false, onRefresh: jest.fn(), gridOccupancy: {} };

it('selects and inspects the requested location, and re-selects on each new request', () => {
  const onBinSelect = jest.fn();
  const { rerender } = render(
    <FloorPlanningModuleFT2 {...props} onBinSelect={onBinSelect} inspectLocationRequest={{ code: 'A-02', seq: 1 }} />,
  );
  expect(screen.getByRole('complementary', { name: 'Location A-02' })).toBeInTheDocument();
  expect(onBinSelect).toHaveBeenLastCalledWith('A-02');

  rerender(<FloorPlanningModuleFT2 {...props} onBinSelect={onBinSelect} inspectLocationRequest={{ code: 'A-01', seq: 2 }} />);
  expect(screen.getByRole('complementary', { name: 'Location A-01' })).toBeInTheDocument();
});

it('ignores a requested code that is not a known location (no invented selection)', () => {
  render(<FloorPlanningModuleFT2 {...props} inspectLocationRequest={{ code: 'NOPE', seq: 1 }} />);
  expect(screen.queryByRole('complementary', { name: /^Location / })).not.toBeInTheDocument();
});


it('MI-D21: resolves a pending location request after data loads', () => {
  const onBinSelect = jest.fn();
  const request = { code: 'A-02', seq: 1 };

  const { rerender } = render(
    <FloorPlanningModuleFT2
      {...props}
      data={{ ...props.data, zones: [] }}
      gridLocations={[]}
      onBinSelect={onBinSelect}
      inspectLocationRequest={request}
    />,
  );

  expect(onBinSelect).not.toHaveBeenCalled();

  rerender(
    <FloorPlanningModuleFT2
      {...props}
      onBinSelect={onBinSelect}
      inspectLocationRequest={request}
    />,
  );

  expect(screen.getByRole('complementary', {
    name: 'Location A-02'
  })).toBeInTheDocument();

  expect(onBinSelect).toHaveBeenCalledTimes(1);

  rerender(
    <FloorPlanningModuleFT2
      {...props}
      gridLocations={[...bins]}
      onBinSelect={onBinSelect}
      inspectLocationRequest={request}
    />,
  );

  expect(onBinSelect).toHaveBeenCalledTimes(1);
});

it('MI-D21: reveals a searched bin hidden by zone and layer filters', () => {
  const { rerender } = render(
    <FloorPlanningModuleFT2 {...props} />,
  );

  fireEvent.click(screen.getByText('All zones', { exact: true }));

  const menu = screen.getByRole('menu');
  const pick = within(menu).getByRole('menuitem', { name: /pick/i });
  const binLayer = within(menu).getByRole('menuitem', { name: /^Bins$/ });
  const floorLayer = within(menu).getByRole('menuitem', {
    name: /Floor & grid/i
  });

  fireEvent.click(pick);
  fireEvent.click(binLayer);
  fireEvent.click(floorLayer);

  expect(within(pick).getByRole('checkbox')).not.toBeChecked();
  expect(within(binLayer).getByRole('checkbox')).not.toBeChecked();

  rerender(
    <FloorPlanningModuleFT2
      {...props}
      inspectLocationRequest={{ code: 'A-02', seq: 1 }}
    />,
  );

  expect(within(pick).getByRole('checkbox')).toBeChecked();
  expect(within(binLayer).getByRole('checkbox')).toBeChecked();
  expect(within(floorLayer).getByRole('checkbox')).not.toBeChecked();
});

// Package 4 closure — a Global Search handoff to an addressable rack level
// selects that exact level (rail + level slice), never its host rack.
it('MI-D17/D21: a searched rack level opens the exact level, not its rack', () => {
  const rack = zone('RACK', { rack_levels: 3, zone_type: 'storage' });
  const level = { ...zone('RACK-L2', { parent_location_code: 'RACK', position_x: null, position_y: null, zone_type: 'storage' }), rack_level: 2 } as WarehouseZone;
  const zones = [rack, level];
  const onBinSelect = jest.fn();
  const { container } = render(
    <FloorPlanningModuleFT2 {...props} data={{ zones, product_barcodes: [] }} gridLocations={zones}
      onBinSelect={onBinSelect} inspectLocationRequest={{ code: 'RACK-L2', seq: 1 }} />,
  );
  expect(screen.getByRole('complementary', { name: 'Location RACK-L2' })).toBeInTheDocument();
  expect(onBinSelect).toHaveBeenLastCalledWith('RACK-L2');
  expect(container.querySelector('[data-rack-level-code="RACK-L2"]')?.getAttribute('data-level-selected')).toBe('true');
  expect(screen.queryByRole('complementary', { name: 'Location RACK' })).not.toBeInTheDocument();
});

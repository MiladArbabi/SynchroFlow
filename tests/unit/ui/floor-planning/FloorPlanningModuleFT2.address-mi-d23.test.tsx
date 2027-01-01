// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 2 — MI-D23 / MI-D26.
// Inspection names the full hierarchical address (shared formatter). Release D
// (CA-1): the address is what is scanned, so no short code or override is shown.
// Compact map labels keep the short location code.
import { render, screen } from '@testing-library/react';
import FloorPlanningModuleFT2 from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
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
  zone('A-01', { type: 'lane', position_x: 4 }),
  zone('PICK-02', { parent_location_code: 'A-01', position_x: 6 }),
  zone('B-02', { parent_location_code: 'PICK-02', position_x: null, position_y: null }),
  zone('FLAT-1', { position_x: 9 }),
  zone('OVR-1', { position_x: 11, parent_location_code: 'A-01', barcode: 'LEGACY-9' }),
];
const props = { data: { zones, product_barcodes: [] }, gridLocations: zones,
  isLoading: false, isError: false, onRefresh: jest.fn(), gridOccupancy: {} };

const rail = (code: string) => screen.getByRole('complementary', { name: `Location ${code}` });

it('names a hierarchical location by its full address, which is what is scanned', () => {
  render(<FloorPlanningModuleFT2 {...props} inspectLocationRequest={{ code: 'B-02', seq: 1 }} />);
  expect(rail('B-02')).toHaveTextContent('A-01-PICK-02-B-02');
  expect(rail('B-02')).not.toHaveTextContent('Scan or type this address.');
  expect(rail('B-02')).not.toHaveTextContent('Scan B-02');
});

it('a barcode override is an older label only and is not offered for scanning', () => {
  render(<FloorPlanningModuleFT2 {...props} inspectLocationRequest={{ code: 'OVR-1', seq: 1 }} />);
  expect(rail('OVR-1')).toHaveTextContent('A-01-OVR-1');
  expect(rail('OVR-1')).not.toHaveTextContent('LEGACY-9');
});

it('a flat location reads the same way', () => {
  render(<FloorPlanningModuleFT2 {...props} inspectLocationRequest={{ code: 'FLAT-1', seq: 1 }} />);
  expect(rail('FLAT-1')).toHaveTextContent('FLAT-1');
  expect(rail('FLAT-1')).not.toHaveTextContent('Scan or type this address.');
});

it('compact map labels keep the short location code', () => {
  // VC15: a pick location is named on the map while it is selected.
  const { container } = render(<FloorPlanningModuleFT2 {...props} inspectLocationRequest={{ code: 'PICK-02', seq: 1 }} />);
  const labels = Array.from(container.querySelectorAll('text')).map((t) => t.textContent);
  expect(labels).toContain('PICK-02');
  expect(labels).not.toContain('A-01-PICK-02');
});

// Package 2 closure — the print preview shows what the PDF prints: the full
// address and nothing else. Release D slice 2 retires the SCAN line; the barcode
// symbol encodes the address, not the code or override.
it('print preview captions match the printed label: the address alone; flat unchanged', async () => {
  const { fireEvent } = await import('@testing-library/react');
  render(<FloorPlanningModuleFT2 {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Locations & labels' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select all shown locations' }));
  fireEvent.click(screen.getByRole('button', { name: /^Preview/ }));
  const preview = await screen.findByTestId('print-label-B-02');
  expect(preview.textContent).toBe('A-01-PICK-02-B-02');
  expect(screen.getByTestId('print-label-OVR-1').textContent).not.toMatch(/SCAN|LEGACY-9/);
  expect(screen.getByTestId('print-label-FLAT-1').textContent).toBe('FLAT-1');
});

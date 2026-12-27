// PLAN-ACCESS-01 A2 — Basic edits one location at a time; the group tools are absent, never failing halfway.
import { fireEvent, render, screen } from '@testing-library/react';
import type { WarehouseZone } from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import { CanvasEditor } from '../../../../modules/floor-planning/src/ui/components/CanvasEditor';

const zone = (code: string, overrides: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code: code, type: 'bin', parent_location_code: 'ROOT', barcode: null, active: true, children_count: 0,
  position_x: 1, position_y: 1, width: 2, depth: 1, orientation: 0, rack_levels: 1, zone_type: 'pick',
  last_printed_at: null, warehouse_name: null, ...overrides,
});
const zones = [
  zone('ROOT', { type: 'warehouse', parent_location_code: null, zone_type: null, position_x: 0, position_y: 0, width: 20, depth: 15 }),
  zone('PICK-01'), zone('PICK-02', { position_x: 6 }),
];
beforeEach(() => {
  jest.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 1200, height: 800, top: 0, right: 1200, bottom: 800, left: 0, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect);
});
afterEach(() => jest.restoreAllMocks());

const on = (code: string) => document.querySelector(`[data-zone-code="${code}"]`)!;
const click = (code: string, init = {}) => { fireEvent.mouseDown(on(code), { button: 0, ...init }); fireEvent.mouseUp(window, init); };
function open(advancedEditing: boolean) {
  const calls = { onUpdateZone: jest.fn().mockResolvedValue(undefined), onDeleteZone: jest.fn().mockResolvedValue(undefined), onCreateZone: jest.fn(), onPrintBarcode: jest.fn(), onSelectionChange: jest.fn() };
  const group = advancedEditing ? { onDuplicateZones: jest.fn(), onDeleteZones: jest.fn(), onUpdateZonePositions: jest.fn() } : {};
  render(<CanvasEditor zones={zones} advancedEditing={advancedEditing} {...calls} {...group} />);
  return calls;
}

it('Basic keeps every single-location tool and does not show Multiply or Marquee', () => {
  open(false);
  expect(screen.queryByRole('button', { name: 'Marquee mode' })).toBeNull();
  click('PICK-01');
  for (const name of ['Print label', 'Delete location', 'Remove from floor']) expect(screen.getByRole('button', { name })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /multiply/i })).toBeNull();
});

it('Shift-click on Basic moves the selection instead of building a group', () => {
  const { onSelectionChange } = open(false);
  click('PICK-01');
  click('PICK-02', { shiftKey: true });
  expect(screen.queryByTestId('bulk-selection-panel')).toBeNull();
  expect(onSelectionChange).toHaveBeenLastCalledWith(['PICK-02']);
  expect(screen.getByRole('button', { name: 'Delete location' })).toBeTruthy();
});

it('the Multiply shortcut does nothing on Basic', () => {
  open(false);
  click('PICK-01');
  fireEvent.keyDown(on('PICK-01'), { key: 'd', ctrlKey: true });
  expect(document.querySelector('[data-multiply-ghost]')).toBeNull();
});

it('Core keeps Marquee, Multiply and the group panel', () => {
  open(true);
  expect(screen.getByRole('button', { name: 'Marquee mode' })).toBeTruthy();
  click('PICK-01');
  expect(screen.getByRole('button', { name: /multiply/i })).toBeTruthy();
  click('PICK-02', { shiftKey: true });
  expect(screen.getByTestId('bulk-selection-panel')).toBeTruthy();
});

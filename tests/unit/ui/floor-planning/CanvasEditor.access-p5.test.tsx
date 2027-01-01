// MAP-05 Package 5: access space in the 2D editor (P5-1 to P5-7). Contract: overview-isometric-map-decision-contract.md.
import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { WarehouseZone } from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import { CanvasEditor } from '../../../../modules/floor-planning/src/ui/components/CanvasEditor';

const zone = (code: string, x: number, y: number, extra: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code: code, type: 'bin', parent_location_code: 'ROOT', barcode: null, active: true, children_count: 0,
  position_x: x, position_y: y, width: 2, depth: 1, orientation: 0, rack_levels: 1, zone_type: 'pick', last_printed_at: null, warehouse_name: null, ...extra });
const root = zone('ROOT', 0, 0, { type: 'warehouse', parent_location_code: null, zone_type: null, rack_levels: null, width: 20, depth: 15 });
beforeEach(() => {
  localStorage.clear();
  jest.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 1200, height: 800, top: 0, right: 1200, bottom: 800, left: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
  const unstyled = window.getComputedStyle(document.createElement('div'));
  jest.spyOn(window, 'getComputedStyle').mockReturnValue(unstyled);
});
afterEach(() => jest.restoreAllMocks());

function open(initial: WarehouseZone[], selected: string) {
  const save = jest.fn();
  function Editor() {
    const [zones, setZones] = useState([root, ...initial]);
    return <CanvasEditor zones={zones} initialSelection={selected} onDuplicateZones={jest.fn()} onDeleteZone={jest.fn()} onDeleteZones={jest.fn()} onUpdateZonePositions={jest.fn()}
      onUpdateZone={async (code: string, patch: object) => { save(code, patch); setZones(all => all.map(item => item.location_code === code ? { ...item, ...patch } as WarehouseZone : item)); }} />;
  }
  render(<Editor />);
  return save;
}
const settle = () => act(async () => { await Promise.resolve(); });
const type = async (label: string, value: string) => { const field = screen.getByLabelText(label); fireEvent.change(field, { target: { value } }); fireEvent.blur(field); await settle(); };
const access = () => Array.from(document.querySelectorAll('[data-testid="floor-plan-viewport"] [data-access]'));
const warnings = () => Array.from(document.querySelectorAll('[data-access-warning]')).map(e => e.textContent);

it('R1, R3: a rack starts as Not set, without a size, a front or a drawing', () => {
  open([zone('R', 5, 5)], 'R');
  for (const label of ['Access space in front', 'Access space behind']) { expect(screen.getByLabelText(label)).toHaveValue(''); expect(screen.getByLabelText(label)).toHaveAttribute('placeholder', 'Not set'); }
  expect(screen.queryByLabelText('Front of the rack')).toBeNull();
  expect(access()).toEqual([]);
});

it('R2, R4: a size is saved alone, drawn on the front, turned with the front, and cleared by emptying the field', async () => {
  const save = open([zone('R', 5, 5)], 'R');
  await type('Access space in front', '1.25');
  expect(save.mock.calls).toEqual([['R', { access_front_m: 1.25 }]]);
  expect(access()).toHaveLength(1);
  const box = () => (access()[0].querySelector('[data-access-surface]')!.getAttribute('d') ?? '').match(/-?[\d.]+/g)!.map(Number);
  const top = Math.min(...box().filter((_, i) => i % 2));
  fireEvent.change(screen.getByLabelText('Front of the rack'), { target: { value: 'south' } }); await settle();
  expect(save).toHaveBeenLastCalledWith('R', { orientation: 180 });
  expect(Math.min(...box().filter((_, i) => i % 2))).toBeGreaterThan(top);
  await type('Access space in front', '');
  expect(save).toHaveBeenLastCalledWith('R', { access_front_m: null });
  expect(access()).toEqual([]);
});

it('R2: a wrong size is explained and not sent', async () => {
  const save = open([zone('R', 5, 5)], 'R');
  await type('Access space behind', '0');
  expect(screen.getByText(/Enter 0.001/)).toBeInTheDocument();
  expect(save).not.toHaveBeenCalled();
});

it('R8: a blocked size is saved and warns; a free one does not', async () => {
  const save = open([zone('R', 5, 5, { orientation: 180 }), zone('B', 5, 6.8)], 'R');
  await type('Access space in front', '1.2');
  expect(save).toHaveBeenCalledWith('R', { access_front_m: 1.2 });
  expect(warnings()).toEqual(['In front: 0.8 m free of 1.2 m. B is in the way.']);
  await type('Access space in front', '0.8');
  expect(warnings()).toEqual([]);
  await type('Access space behind', '6');
  expect(warnings()).toEqual(['Behind: 5 m free of 6 m. The floor ends there.']);
});

it('R8, C2: a neighbour a few centimetres into it warns, and both saves go through', async () => {
  const save = open([zone('R', 5, 5, { orientation: 180 }), zone('B', 6.97, 5.5)], 'R');
  await type('Access space in front', '1.2');
  expect(save.mock.calls).toEqual([['R', { access_front_m: 1.2 }]]);
  expect(warnings()).toEqual(['In front: 0 m free of 1.2 m. B is in the way.']);
  expect(document.querySelector('[data-layout-issue]')).toBeNull(); // placement still accepts it
});

describe('R21, C2: the Tab key goes through the panel in the order one reads it', () => {
  const aisle = zone('AISLE-01', 1, 9, { type: 'lane', zone_type: null, rack_levels: null, width: 8 });
  const path = async (rack: WarehouseZone) => {
    const user = userEvent.setup();
    render(<CanvasEditor zones={[root, aisle, rack]} initialSelection="R" advancedEditing onUpdateLayoutGroup={jest.fn()} onDuplicateZones={jest.fn()} onDeleteZone={jest.fn()}
      onUpdateZonePositions={jest.fn()} onUpdateZone={jest.fn()} onPrintBarcode={jest.fn()} />);
    await user.click(screen.getByLabelText('Width'));
    const names: string[] = [];
    for (let i = 0; i < 16; i += 1) {
      const at = document.activeElement!;
      names.push(at.getAttribute('aria-label') ?? at.textContent ?? '');
      if (names[i] === 'Delete location') break;
      await user.tab();
    }
    return names;
  };
  const before = ['Width', 'Depth', 'Position X', 'Position Y', 'Access space in front', 'Access space behind'];
  const actions = ['Print label', 'Deactivate', 'Remove from floor', 'Delete location'];

  it('with advanced editing: Moves with comes after Shelves and before the actions', async () => {
    expect(await path(zone('R', 5, 5))).toEqual([...before, 'Number of shelves', 'Moves with', 'Multiply', ...actions]);
  });
  it('with a size set, the side of the front follows the sizes', async () => {
    expect(await path(zone('R', 5, 5, { access_front_m: 1 }))).toEqual([...before, 'Front of the rack', 'Number of shelves', 'Moves with', 'Multiply', ...actions]);
  });
});

it('R8, R9: a rack moves into the access space of another without a refusal', async () => {
  const save = open([zone('R', 5, 5, { orientation: 180, access_front_m: 3 }), zone('B', 12, 5)], 'B');
  await type('Position X', '5'); await type('Position Y', '6.5');
  expect(save.mock.calls.map(call => call[0])).toEqual(expect.arrayContaining(['B']));
  expect(document.querySelector('[data-layout-issue]')).toBeNull();
});

it('R5: Rotate saves the turned footprint and front together', async () => {
  const save = open([zone('R', 5, 5, { orientation: 90, access_rear_m: 1 })], 'R');
  fireEvent.click(screen.getByRole('button', { name: 'Rotate 90°' })); await settle();
  expect(save.mock.calls).toEqual([['R', { position_x: 5.5, position_y: 4.5, width: 1, depth: 2, orientation: 180 }]]);
});

it('R6: the copies are shown with the same access space', async () => {
  open([zone('R', 5, 5, { access_front_m: 1 })], 'R');
  fireEvent.click(screen.getByTitle('Multiply location')); await settle();
  expect(document.querySelectorAll('[data-multiply-ghost]').length).toBeGreaterThan(0);
  expect(document.querySelectorAll('[data-multiply-access] [data-access]').length).toBeGreaterThan(0);
});

it.each([['a station', { zone_type: 'pack' }], ['an aisle', { type: 'lane' }]])('R12: %s has no fields for it', (_name, extra) => {
  open([zone('S', 5, 5, extra as Partial<WarehouseZone>)], 'S');
  expect(screen.queryByTestId('access-space')).toBeNull();
});

it('R8: Layout health names a rack whose access space is not free', () => {
  open([zone('R', 5, 5, { orientation: 180, access_front_m: 1.2 }), zone('B', 5, 6.8)], '');
  expect(screen.getByText('Layout health: 1 to check')).toBeInTheDocument();
  expect(screen.getByText('Access space of R is not free')).toBeInTheDocument();
});

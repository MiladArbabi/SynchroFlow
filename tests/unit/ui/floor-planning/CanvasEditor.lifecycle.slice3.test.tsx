/** Release D slice 3: an inactive location is off the plan but within reach, and nothing inside a location changes unasked (M2, M6, M7, M8). */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { WarehouseZone } from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import { CanvasEditor } from '../../../../modules/floor-planning/src/ui/components/CanvasEditor';

const zone = (location_code: string, overrides: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: 'ROOT', barcode: null, active: true, children_count: 0, position_x: 3, position_y: 2, width: 2, depth: 1,
  orientation: 0, rack_levels: 1, zone_type: 'pick', last_printed_at: null, warehouse_name: null, ...overrides,
});
const root = zone('ROOT', { type: 'warehouse', parent_location_code: null, zone_type: null, position_x: 0, position_y: 0, width: 12, depth: 8 });
const aisle = zone('A1', { type: 'lane', rack_levels: null, position_x: 1, position_y: 5, width: 3, depth: 1 });
const other = zone('A2', { type: 'lane', rack_levels: null, position_x: 6, position_y: 5, width: 3, depth: 1 });
const rack = zone('R1', { parent_location_code: 'A1', rack_levels: 2 });
const shelf = zone('R1-L1', { parent_location_code: 'R1', rack_level: 1, position_x: null, position_y: null });
const off = zone('OFF', { active: false });

function open(zones: WarehouseZone[], { advanced = true } = {}) {
  const calls = { onUpdateZone: jest.fn().mockResolvedValue(undefined), onSetZonesActive: jest.fn().mockResolvedValue(undefined),
    onDeleteZone: jest.fn().mockResolvedValue(undefined), onDeleteZones: jest.fn().mockResolvedValue({ success: true, deleted: 1 }) };
  const { container } = render(<CanvasEditor zones={[root, ...zones]} advancedEditing={advanced} onUpdateZone={calls.onUpdateZone} onDeleteZone={calls.onDeleteZone}
    onSetZonesActive={advanced ? calls.onSetZonesActive : undefined} onDeleteZones={advanced ? calls.onDeleteZones : undefined} />);
  const select = (code: string, more = false) => {
    fireEvent.mouseDown(container.querySelector(`[data-zone-code="${code}"]`)!, { clientX: 200, clientY: 150, shiftKey: more });
    fireEvent.mouseUp(window);
  };
  return { ...calls, container, select };
}
const press = (name: RegExp | string, within_: HTMLElement = document.body) => act(async () => { fireEvent.click(within(within_).getByRole('button', { name })); });
const inactive = () => screen.getByRole('region', { name: 'Inactive locations' });

let rect: jest.SpyInstance;
beforeEach(() => { rect = jest.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 1200, height: 800, top: 0, right: 1200, bottom: 800, left: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect); });
afterEach(() => rect.mockRestore());

describe('M2, M8: off the plan, within reach', () => {
  it('is not drawn, not an overlap, not outside and not waiting for a place', () => {
    const { container } = open([rack, aisle, off, zone('FAR', { active: false, position_x: 40 }), zone('LOOSE', { active: false, position_x: null, position_y: null })]);
    expect([...container.querySelectorAll('[data-zone-code]')].map((e) => e.getAttribute('data-zone-code')).sort()).toEqual(['A1', 'R1', 'ROOT']);
    expect(screen.getByText('Layout health: All good')).toBeInTheDocument();
    expect(screen.queryByText(/^Unpositioned/)).not.toBeInTheDocument();
  });
  it('can be activated from the palette, one or all, parents first', async () => {
    const { onUpdateZone, onSetZonesActive } = open([{ ...shelf, active: false }, { ...rack, active: false }, { ...aisle, active: false }]);
    expect(inactive()).toHaveTextContent('Inactive · 3');
    expect(within(inactive()).getAllByRole('button', { name: /^Activate [AR]/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['Activate A1', 'Activate R1', 'Activate R1-L1']);
    expect(within(inactive()).getByRole('button', { name: 'Activate R1' })).toBeDisabled();
    await press('Activate A1', inactive());
    expect(onUpdateZone).toHaveBeenCalledWith('A1', { active: true });
    await press('Activate all', inactive());
    expect(onSetZonesActive).toHaveBeenCalledWith(['A1', 'R1', 'R1-L1'], true);
  });
  it('offers no "Activate all" on Basic, and no list when everything is active', () => {
    open([off, zone('OFF-2', { active: false })], { advanced: false });
    expect(within(inactive()).queryByRole('button', { name: 'Activate all' })).not.toBeInTheDocument();
  });
  it('shows no list when everything is active', () => {
    open([rack]);
    expect(screen.queryByRole('region', { name: 'Inactive locations' })).not.toBeInTheDocument();
  });
  it('shows why an activation was refused', async () => {
    const { onUpdateZone } = open([off]);
    onUpdateZone.mockRejectedValue({ response: { status: 409, data: { error: 'LOCATION_LIFECYCLE_BLOCKED: inventory' } } });
    await press('Activate OFF', inactive());
    expect(screen.getByRole('alert')).toHaveTextContent(/still in use/);
  });
});

describe('M6: what is inside is named before anything changes', () => {
  it('one location with nothing active inside needs no question', async () => {
    const { select, onUpdateZone } = open([rack, { ...shelf, active: false }]);
    select('R1');
    await press('Deactivate');
    expect(onUpdateZone).toHaveBeenCalledWith('R1', { active: false });
  });
  it('Core deactivates the parent and everything inside together, after seeing the list', async () => {
    const { select, onUpdateZone, onSetZonesActive } = open([aisle, rack, shelf, other]);
    select('A1');
    await press('Deactivate');
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('R1, R1-L1');
    expect(onSetZonesActive).not.toHaveBeenCalled();
    await press('Deactivate all 3', dialog);
    expect(onSetZonesActive).toHaveBeenCalledWith(['A1', 'R1', 'R1-L1'], false);
    expect(onUpdateZone).not.toHaveBeenCalled();
  });
  it('Basic sees the list and what to do first, and nothing changes', async () => {
    const { select, onUpdateZone } = open([aisle, rack], { advanced: false });
    select('A1');
    await press('Deactivate');
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(/R1/);
    expect(within(dialog).queryByRole('button', { name: /^Deactivate/ })).not.toBeInTheDocument();
    expect(onUpdateZone).not.toHaveBeenCalled();
  });
  it('deactivates a whole selection together', async () => {
    const { select, onSetZonesActive } = open([rack, zone('R2', { position_x: 7 })]);
    select('R1'); select('R2', true);
    await press('Deactivate selected');
    expect(onSetZonesActive).toHaveBeenCalledWith(['R1', 'R2'], false);
  });
});

describe('M7: removing a parent asks what happens to the locations inside', () => {
  it('needs a choice, and moves them where the merchant says', async () => {
    const { select, onDeleteZones, onDeleteZone } = open([aisle, other, rack, shelf]);
    select('A1');
    await press('Delete location');
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('R1, R1-L1');
    expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Locations inside'), { target: { value: 'move:A2' } });
    await press('Delete', dialog);
    expect(onDeleteZones).toHaveBeenCalledWith(['A1'], 'A2');
    expect(onDeleteZone).not.toHaveBeenCalled();
  });
  it('removes them too, only when that was chosen', async () => {
    const { select, onDeleteZones } = open([aisle, rack, shelf]);
    select('A1');
    await press('Delete location');
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Locations inside'), { target: { value: 'remove' } });
    await press('Delete', dialog);
    expect(onDeleteZones).toHaveBeenCalledWith(['A1', 'R1', 'R1-L1'], undefined);
  });
  it('Basic is told to remove them first', async () => {
    const { select, onDeleteZone } = open([aisle, rack], { advanced: false });
    select('A1');
    await press('Delete location');
    expect(within(screen.getByRole('dialog')).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(onDeleteZone).not.toHaveBeenCalled();
  });
});

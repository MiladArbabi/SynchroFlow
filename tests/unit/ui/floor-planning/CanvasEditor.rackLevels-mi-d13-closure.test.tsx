// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 4 closure — merchant configuration.
// Optional addressable level assignment in the existing 2D editor inspector.
// Reuses location creation (onCreateZone), the shared child-code suggestion
// and the label print authority. Decorative, unassigned and addressable
// levels are distinguished; nothing is created optimistically.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { WarehouseZone } from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import { CanvasEditor } from '../../../../modules/floor-planning/src/ui/components/CanvasEditor';

const zone = (overrides: Partial<WarehouseZone> & { rack_level?: number | null } = {}): WarehouseZone => ({
  location_code: 'BIN-01', type: 'bin', parent_location_code: 'ROOT-01', barcode: null, active: true,
  children_count: 0, position_x: 3, position_y: 2, width: 2, depth: 2, orientation: 0, rack_levels: 1,
  zone_type: 'storage', last_printed_at: null, warehouse_name: null, ...overrides,
} as WarehouseZone);
const warehouse = zone({ location_code: 'ROOT-01', type: 'warehouse', parent_location_code: null,
  zone_type: null, position_x: 0, position_y: 0, width: 10, depth: 5 });
const rack = zone({ location_code: 'RACK-A', rack_levels: 3 });
const level2 = zone({ location_code: 'RACK-A-B-01', parent_location_code: 'RACK-A', rack_level: 2,
  barcode: null, position_x: null, position_y: null, width: null, depth: null, rack_levels: null });
const flat = zone({ location_code: 'FLAT-1', rack_levels: null });

beforeEach(() => {
  jest.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 1000, height: 500, top: 0, right: 1000, bottom: 500, left: 0, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect);
});
afterEach(() => jest.restoreAllMocks());

function select(container: HTMLElement, code: string) {
  fireEvent.mouseDown(container.querySelector(`[data-zone-code="${code}"]`)!, { clientX: 200, clientY: 150 });
  fireEvent.mouseUp(window);
}
const section = () => screen.getByRole('region', { name: 'Shelves' });
const rowState = (n: number) => section().querySelector(`[data-rack-level-row="${n}"]`)?.getAttribute('data-state');

it('a rack without assigned levels is shown as decorative; every level is unassigned', () => {
  const { container } = render(<CanvasEditor zones={[warehouse, rack]} allowRackLevelAssignment onCreateZone={jest.fn()} />);
  select(container, 'RACK-A');
  expect(within(section()).getByText('Stock is tracked for the whole rack.')).toBeVisible();
  expect([3, 2, 1].map(rowState)).toEqual(['unassigned', 'unassigned', 'unassigned']);
  expect(within(section()).getAllByRole('button', { name: /^Track shelf \d$/ })).toHaveLength(3);
});

it('a flat bin (no rack levels) shows no level configuration', () => {
  const { container } = render(<CanvasEditor zones={[warehouse, flat]} allowRackLevelAssignment onCreateZone={jest.fn()} />);
  select(container, 'FLAT-1');
  expect(screen.queryByRole('region', { name: 'Shelves' })).not.toBeInTheDocument();
});

it('assigns a level through existing location creation, with the shared suggestion and no optimistic row', async () => {
  const create = jest.fn().mockResolvedValue(undefined);
  const { container } = render(<CanvasEditor zones={[warehouse, rack]} allowRackLevelAssignment onCreateZone={create} />);
  select(container, 'RACK-A');
  fireEvent.click(within(section()).getByRole('button', { name: 'Track shelf 2' }));
  const code = within(section()).getByLabelText(/^Shelf 2 location code/) as HTMLInputElement;
  expect(code.value).toBe('RACK-A-B-01');
  expect(create).not.toHaveBeenCalled();
  fireEvent.click(within(section()).getByRole('button', { name: 'Create shelf location' }));
  await waitFor(() => expect(create).toHaveBeenCalledWith({ location_code: 'RACK-A-B-01', type: 'bin',
    zone_type: 'storage', parent_location_code: 'RACK-A', rack_level: 2 }));
  await waitFor(() => expect(within(section()).queryByLabelText(/^Shelf 2 location code/)).not.toBeInTheDocument());
  expect(rowState(2)).toBe('unassigned');
});

it('shows addressable levels with their exact code and label printing; others stay unassigned', async () => {
  const print = jest.fn().mockResolvedValue(new Blob());
  const { container } = render(<CanvasEditor zones={[warehouse, rack, level2]} allowRackLevelAssignment onCreateZone={jest.fn()} onPrintBarcode={print} />);
  select(container, 'RACK-A');
  expect(within(section()).getByText('1 of 3 shelves tracked. Other stock stays with the rack.')).toBeVisible();
  expect([3, 2, 1].map(rowState)).toEqual(['unassigned', 'addressable', 'unassigned']);
  const row = section().querySelector('[data-rack-level-row="2"]') as HTMLElement;
  expect(within(row).getByText('RACK-A-B-01')).toBeVisible();
  fireEvent.click(within(row).getByRole('button', { name: 'Print label for RACK-A-B-01' }));
  await waitFor(() => expect(print).toHaveBeenCalledWith('RACK-A-B-01'));
  // The level is not listed a second time as a generic position.
  expect(screen.queryByRole('region', { name: 'Shelf and bin positions' })).not.toBeInTheDocument();
});

it('without the assignment capability levels are visible but read-only', () => {
  const { container } = render(<CanvasEditor zones={[warehouse, rack, level2]} onCreateZone={jest.fn()} />);
  select(container, 'RACK-A');
  expect(rowState(2)).toBe('addressable');
  expect(within(section()).queryByRole('button', { name: /^Track shelf/ })).not.toBeInTheDocument();
});

it('explains a level conflict from the server without guessing', async () => {
  const create = jest.fn().mockRejectedValue({ response: { status: 409, data: { error: 'LOCATION_RACK_LEVEL_CONFLICT' } } });
  const { container } = render(<CanvasEditor zones={[warehouse, rack]} allowRackLevelAssignment onCreateZone={create} />);
  select(container, 'RACK-A');
  fireEvent.click(within(section()).getByRole('button', { name: 'Track shelf 1' }));
  fireEvent.click(within(section()).getByRole('button', { name: 'Create shelf location' }));
  expect(await within(section()).findByRole('alert')).toHaveTextContent('This shelf already has a location. Refresh the layout and choose another shelf.');
});

it('reducing the shelves below a tracked shelf explains why it was refused', async () => {
  const update = jest.fn().mockRejectedValue({ response: { status: 409, data: { error: 'LOCATION_RACK_LEVEL_IN_USE' } } });
  const { container } = render(<CanvasEditor zones={[warehouse, rack, level2]} allowRackLevelAssignment onCreateZone={jest.fn()} onUpdateZone={update} />);
  select(container, 'RACK-A');
  const levels = screen.getByLabelText('Number of shelves');
  fireEvent.change(levels, { target: { value: '1' } });
  fireEvent.keyDown(levels, { key: 'Enter' });
  await waitFor(() => expect(update).toHaveBeenCalledWith('RACK-A', { rack_levels: 1 }));
  expect(await screen.findByText(/Some of these shelves are tracked\. Remove or move their stock and locations first\./)).toBeVisible();
});

// ── SF-UX-ISOMETRIC-MAP-INTEGRITY-001 final acceptance B — storage only ──────
describe('B: rack-level assignment is offered only for genuine storage locations', () => {
  it.each(['pack', 'receive', 'ship', 'returns', 'problem'])('a %s station offers no level configuration', (zoneType) => {
    const station = zone({ location_code: 'STATION-1', zone_type: zoneType, rack_levels: 1 });
    const { container } = render(<CanvasEditor zones={[warehouse, station]} allowRackLevelAssignment onCreateZone={jest.fn()} />);
    select(container, 'STATION-1');
    expect(screen.queryByRole('region', { name: 'Shelves' })).not.toBeInTheDocument();
  });

  it.each(['storage', 'pick', 'quarantine', 'kitting'])('a %s rack still offers "Track shelf"', (zoneType) => {
    const storageRack = zone({ location_code: 'RACK-S', zone_type: zoneType, rack_levels: 2 });
    const { container } = render(<CanvasEditor zones={[warehouse, storageRack]} allowRackLevelAssignment onCreateZone={jest.fn()} />);
    select(container, 'RACK-S');
    expect(within(section()).getAllByRole('button', { name: /^Track shelf \d$/ })).toHaveLength(2);
  });

  it('an existing valid level on a station is preserved and shown, but no new assignment is offered', () => {
    const station = zone({ location_code: 'PACK-R', zone_type: 'pack', rack_levels: 2 });
    const existing = zone({ location_code: 'PACK-R-L1', parent_location_code: 'PACK-R', zone_type: 'pack', rack_level: 1,
      position_x: null, position_y: null, width: null, depth: null, rack_levels: null });
    const { container } = render(<CanvasEditor zones={[warehouse, station, existing]} allowRackLevelAssignment onCreateZone={jest.fn()} />);
    select(container, 'PACK-R');
    expect(rowState(1)).toBe('addressable');
    expect(within(section()).getByText('PACK-R-L1')).toBeVisible();
    expect(within(section()).queryAllByRole('button', { name: /^Track shelf \d$/ })).toHaveLength(0);
  });
});

describe('MAP-02 11.7: stations show no invented levels', () => {
  it.each(['pack', 'receive', 'ship', 'returns', 'problem'])('a %s station without recorded shelves has no shelf field and no shelf mark', (zoneType) => {
    const station = zone({ location_code: 'STATION-2', zone_type: zoneType, rack_levels: null });
    const { container } = render(<CanvasEditor zones={[warehouse, station]} allowRackLevelAssignment onCreateZone={jest.fn()} />);
    select(container, 'STATION-2');
    expect(screen.getByLabelText('Width')).toBeInTheDocument();
    expect(screen.queryByLabelText('Number of shelves')).not.toBeInTheDocument();
    expect(screen.queryByText(/^L\d+$/)).not.toBeInTheDocument();
    expect(container.querySelector('[data-zone-code="STATION-2"]')).not.toHaveAccessibleName(/shel(f|ves)/);
  });

  // MAP-02 C3: a saved number alone is irrelevant on a station; it matters, and stays editable, while a shelf is tracked.
  it('a station with a tracked shelf keeps its number visible; a saved number alone is hidden and never changed', () => {
    const update = jest.fn(), tracked = zone({ location_code: 'PACK-9-A', parent_location_code: 'PACK-9', zone_type: 'pack', rack_level: 1,
      position_x: null, position_y: null, width: null, depth: null, rack_levels: null });
    const { container } = render(<CanvasEditor zones={[warehouse, zone({ location_code: 'PACK-9', zone_type: 'pack', rack_levels: 2 }), tracked,
      zone({ location_code: 'PACK-8', zone_type: 'pack', rack_levels: 2, position_x: 8 })]} onUpdateZone={update} />);
    select(container, 'PACK-9');
    expect((screen.getByLabelText('Number of shelves') as HTMLInputElement).value).toBe('2');
    select(container, 'PACK-8');
    expect(screen.queryByLabelText('Number of shelves')).not.toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it.each(['pick', 'storage', 'quarantine', 'kitting'])('a %s rack keeps its number of shelves', (zoneType) => {
    const { container } = render(<CanvasEditor zones={[warehouse, zone({ location_code: 'RACK-9', zone_type: zoneType, rack_levels: null })]} onUpdateZone={jest.fn()} />);
    select(container, 'RACK-9');
    expect(screen.getByLabelText('Number of shelves')).toBeInTheDocument();
  });
});

describe('the shelf count is never lost without a word', () => {
  const open = (onUpdateZone = jest.fn().mockResolvedValue(undefined)) => {
    const view = render(<CanvasEditor zones={[rack]} warehouseRoot={warehouse} allZones={[warehouse, rack, level2]} onUpdateZone={onUpdateZone} />);
    select(view.container, 'RACK-A');
    return { view, onUpdateZone };
  };
  const field = () => screen.getByRole('spinbutton', { name: 'Number of shelves' });
  const type = (value: string) => fireEvent.change(field(), { target: { value } });
  const close = () => fireEvent.click(screen.getByRole('button', { name: /close/i }));

  it('offers Save and Revert only while changed; Revert sends nothing', () => {
    const { onUpdateZone } = open();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    type('4');
    fireEvent.click(screen.getByRole('button', { name: 'Revert shelves' }));
    expect(field()).toHaveValue(3);
    expect(onUpdateZone).not.toHaveBeenCalled();
  });
  it('Save uses the existing save, and says Saved only once it succeeded', async () => {
    const { onUpdateZone } = open();
    type('4');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.queryByText('Saved')).toBeNull();
    expect(onUpdateZone).toHaveBeenCalledWith('RACK-A', { rack_levels: 4 });
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });
  it('closing the inspector saves a valid number', () => {
    const { onUpdateZone } = open();
    type('5'); close();
    expect(onUpdateZone).toHaveBeenCalledWith('RACK-A', { rack_levels: 5 });
  });
  it('closing the inspector with an invalid number saves nothing and says so', () => {
    const { onUpdateZone } = open();
    type('99'); close();
    expect(onUpdateZone).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('RACK-A: the shelf count was not saved.');
  });
  it('a refusal after the inspector closed is reported', async () => {
    open(jest.fn().mockRejectedValue(new Error('occupied')));
    type('1'); close();
    await waitFor(() => expect(document.body.textContent).toContain('The change was not saved.'));
  });
});

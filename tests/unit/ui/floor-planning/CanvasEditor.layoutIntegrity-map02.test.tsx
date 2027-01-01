// MAP-02 Package 1 (M05, M06, M07) — layout integrity in the 2D editor.
// Overlap means more than 0.05 m in both directions. Edges may touch, aisles and
// shelf areas may hold locations, and an address inside a rack is not a floor object.
import fs from 'fs';
import path from 'path';
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import FloorPlanningModuleFT2, { type WarehouseZone } from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import { worsenedOverlapCodes } from '../../../../modules/floor-planning/src/ui/components/floorSpace';
import { worsenedOverlaps } from '../../../../apps/backend/src/api/floor-planning/geometry.validation';
import { CanvasEditor } from '../../../../modules/floor-planning/src/ui/components/CanvasEditor';

const zone = (code: string, overrides: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code: code, type: 'bin', parent_location_code: 'ROOT', barcode: null, active: true, children_count: 0,
  position_x: 1, position_y: 1, width: 2, depth: 2, orientation: 0, rack_levels: null, zone_type: 'pick',
  last_printed_at: null, warehouse_name: null, ...overrides,
});
const root = zone('ROOT', { type: 'warehouse', parent_location_code: null, zone_type: null,
  position_x: 0, position_y: 0, width: 20, depth: 15 });

type Box = { x: number; y: number; w: number; d: number };
type Created = { position_x: number; position_y: number; width: number; depth: number };
const boxOf = (p: Created): Box => ({ x: p.position_x, y: p.position_y, w: p.width, d: p.depth });
const overlaps = (a: Box, b: Box) =>
  Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.05 + 1e-9
  && Math.min(a.y + a.d, b.y + b.d) - Math.max(a.y, b.y) > 0.05 + 1e-9;
const insideRoot = (b: Box) => b.x >= 0 && b.y >= 0 && b.x + b.w <= 20 + 1e-9 && b.y + b.d <= 15 + 1e-9;

beforeEach(() => {
  jest.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 1200, height: 800, top: 0, right: 1200, bottom: 800, left: 0, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect);
});
afterEach(() => jest.restoreAllMocks());

// Found by role and label attribute: a getByRole name search computes the accessible
// name of every element on the canvas, which made ten Adds take almost the whole limit.
async function add(label: string) {
  fireEvent.click(document.querySelector(`[role="button"][aria-label="Add ${label}"]`)!);
  const placement = document.querySelector<HTMLElement>('[role="region"][aria-label="Component placement"]')!;
  await act(async () => { fireEvent.keyDown(within(placement).getByLabelText('Location code'), { key: 'Enter' }); });
}
/** Like the app: a created location comes back in the zones after it is saved. */
function SavingEditor({ onCreate }: { onCreate: jest.Mock }) {
  const [zones, setZones] = useState<WarehouseZone[]>([root]);
  return <CanvasEditor zones={zones} onCreateZone={async payload => {
    await onCreate(payload);
    setZones(current => [...current, zone(payload.location_code, payload as Partial<WarehouseZone>)]);
  }} />;
}
/** The health entry of a pair is one control that names both locations. */
const pairEntries = (a: string, b: string) => screen.queryAllByRole('button')
  .filter(entry => { const name = entry.getAttribute('aria-label') ?? entry.textContent ?? ''; return name.includes(a) && name.includes(b); });

describe('05.7 layout health reports real overlaps', () => {
  const at = (x: number, y = 1, extra: Partial<WarehouseZone> = {}) => zone('B-02', { position_x: x, position_y: y, ...extra });
  const a = zone('A-01'); // 1..3 x 1..3

  it.each<[string, WarehouseZone[]]>([
    ['0.051 m in both directions', [a, at(2.949, 2.949)]],
    ['a location inside another', [a, at(1.5, 1.5, { width: 1, depth: 1 })]],
    ['a location without a saved size (1 x 0.8 m)', [a, at(0.1, 1, { width: null, depth: null })]],
    ['two aisles', [zone('A-01', { type: 'lane' }), at(2, 1, { type: 'lane' })]],
  ])('reports %s once, and never "All good"', (_name, zones) => {
    render(<CanvasEditor zones={[root, ...zones]} />);
    expect(pairEntries('A-01', 'B-02')).toHaveLength(1);
    expect(screen.queryByText(/All good/)).not.toBeInTheDocument();
  });

  it.each<[string, WarehouseZone[]]>([
    ['touching edges', [a, at(3)]],
    // CA-12 supersedes "an inactive location takes space".
    ['an inactive location', [a, at(2, 1, { active: false })]],
    ['exactly 0.05 m', [a, at(2.95, 2.95)]],
    ['0.049 m', [a, at(2.951, 2.951)]],
    ['a deep overlap in one direction only', [a, at(1.5, 3)]],
    ['a location partly across an aisle edge', [zone('A-01', { type: 'lane' }), at(2)]],
    ['a location on a shelf area', [zone('A-01', { type: 'shelf' }), at(1.5, 1.5, { width: 1, depth: 1 })]],
    ['an address inside a rack', [a, at(1, 1, { parent_location_code: 'A-01' })]],
  ])('accepts %s', (_name, zones) => {
    render(<CanvasEditor zones={[root, ...zones]} />);
    expect(pairEntries('A-01', 'B-02')).toHaveLength(0);
    expect(screen.getByText(/All good/)).toBeInTheDocument();
  });

  it('lists each of several pairs, and a click selects both locations of that pair', () => {
    render(<CanvasEditor zones={[root, a, at(2), zone('C-03', { position_x: 10 }), zone('D-04', { position_x: 11 })]} />);
    expect(pairEntries('A-01', 'B-02')).toHaveLength(1);
    expect(pairEntries('C-03', 'D-04')).toHaveLength(1);
    expect(pairEntries('A-01', 'C-03')).toHaveLength(0);
    fireEvent.click(pairEntries('C-03', 'D-04')[0]);
    expect(screen.getByTestId('bulk-selection-panel')).toHaveTextContent('2 selected');
    for (const [code, selected] of [['A-01', false], ['B-02', false], ['C-03', true], ['D-04', true]] as const) {
      expect([code, document.querySelector(`[data-zone-code="${code}"] rect[stroke="var(--accent)"]`) != null]).toEqual([code, selected]);
    }
  });

  it('reports a location outside the floor', () => {
    render(<CanvasEditor zones={[root, zone('OUT-01', { position_x: 19 })]} />);
    expect(screen.queryByText(/All good/)).not.toBeInTheDocument();
  });
});

describe('05.1 to 05.3 Add and Place use free space', () => {
  // Popups measure themselves on every redraw. jsdom has no layout, so the answer never
  // changes, but finding it walks every style rule again. Answer once.
  beforeEach(() => {
    const unstyled = window.getComputedStyle(document.createElement('div'));
    jest.spyOn(window, 'getComputedStyle').mockReturnValue(unstyled);
  });

  it.each(['Stock location', 'Pack', 'Ship'])('ten times %s gives ten separate locations inside the floor', async label => {
    const create = jest.fn().mockResolvedValue(undefined);
    render(<SavingEditor onCreate={create} />);
    for (let i = 0; i < 10; i++) await add(label);
    expect(create).toHaveBeenCalledTimes(10);
    const boxes = create.mock.calls.map(([payload]) => boxOf(payload));
    expect(boxes.filter(box => !insideRoot(box))).toEqual([]);
    const clashes = boxes.flatMap((box, i) => boxes.slice(i + 1).map((other, j) => [i, i + 1 + j, overlaps(box, other)] as const)).filter(([, , hit]) => hit);
    expect(clashes).toEqual([]);
  });

  it('moves to the nearest free space beside what is already there', async () => {
    const create = jest.fn().mockResolvedValue(undefined);
    render(<SavingEditor onCreate={create} />);
    await add('Pack');
    await add('Pack');
    const [first, second] = create.mock.calls.map(([payload]) => boxOf(payload));
    expect(overlaps(first, second)).toBe(false);
    // One bench depth is the shortest way out; one snap step of tolerance.
    expect(Math.hypot(second.x - first.x, second.y - first.y)).toBeLessThanOrEqual(1.5 + 0.1 + 1e-9);
  });

  it('Place puts an unplaced location in free space', async () => {
    const update = jest.fn().mockResolvedValue(undefined);
    const create = jest.fn().mockResolvedValue(undefined);
    const { unmount } = render(<CanvasEditor zones={[root]} onCreateZone={create} />);
    await add('Stock location');
    const taken = create.mock.calls[0][0] as Created; // where a new location lands by default
    unmount();
    render(<CanvasEditor zones={[root, zone('TAKEN', { position_x: taken.position_x, position_y: taken.position_y }),
      zone('LOOSE', { position_x: null, position_y: null, width: 1, depth: 1 })]} onUpdateZone={update} />);
    await act(async () => { fireEvent.click(screen.getByTitle('Click to place on canvas')); });
    expect(update).toHaveBeenCalledTimes(1);
    const placed: Box = { x: update.mock.calls[0][1].position_x, y: update.mock.calls[0][1].position_y, w: 1, d: 1 };
    expect(overlaps(placed, { x: taken.position_x, y: taken.position_y, w: 2, d: 2 })).toBe(false);
    expect(insideRoot(placed)).toBe(true);
  });

  it('says so and saves nothing when there is no room', async () => {
    const create = jest.fn().mockResolvedValue(undefined);
    render(<CanvasEditor zones={[root, zone('FULL', { position_x: 0, position_y: 0, width: 20, depth: 15 })]} onCreateZone={create} />);
    await add('Pack');
    expect(create).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/Pack/);
  });

  it('05.8g: explains a refusal by the server in words, with the location that is in the way', async () => {
    const create = jest.fn().mockRejectedValue({ response: { status: 422, data: { error: 'LOCATION_OVERLAP',
      message: 'Locations must not overlap.', location_codes: ['PACK-09'] } } });
    render(<CanvasEditor zones={[root]} onCreateZone={create} />);
    await add('Pack');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Locations must not overlap.');
    expect(alert).toHaveTextContent('PACK-09');
    expect(alert).not.toHaveTextContent('LOCATION_OVERLAP');
  });
});

describe('group duplicates stay inside the floor', () => {
  const at = (code: string, x: number, y: number, extra: Partial<WarehouseZone> = {}) => zone(code, { position_x: x, position_y: y, ...extra });
  async function duplicate(zones: WarehouseZone[], selected: string[]) {
    const onDuplicateZones = jest.fn().mockResolvedValue({ success: true, created: [] });
    const { container } = render(<CanvasEditor zones={[root, ...zones]} onDuplicateZones={onDuplicateZones} />);
    selected.forEach((code, index) => {
      fireEvent.mouseDown(container.querySelector(`[data-zone-code="${code}"]`)!, { shiftKey: index > 0 });
      fireEvent.mouseUp(window);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Multiply selected' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Create \d+ cop(y|ies)$/ })); });
    return onDuplicateZones;
  }

  it.each<[string, WarehouseZone[]]>([
    ['at the right edge', [at('A-01', 18, 1), at('B-02', 18, 3)]],
    ['at the bottom edge', [at('A-01', 1, 13), at('B-02', 3, 13)]],
    ['with an aisle that reaches the edge first', [at('A-01', 1, 1), at('AISLE-01', 14, 1, { type: 'lane', width: 5, depth: 1 })]],
    ['that fits only against the far edge', [at('A-01', 0.3, 0, { width: 9.8, depth: 7 }), at('B-02', 0.3, 7, { width: 9.8, depth: 8 })]],
  ])('a selection %s gets a place the server accepts', async (_name, zones) => {
    const onDuplicateZones = await duplicate(zones, zones.map(z => z.location_code));
    expect(onDuplicateZones).toHaveBeenCalledTimes(1);
    const { offset } = onDuplicateZones.mock.calls[0][0];
    const box = (z: WarehouseZone, dx = 0, dy = 0): Box => ({ x: z.position_x! + dx, y: z.position_y! + dy, w: z.width!, d: z.depth! });
    const copies = zones.map(z => ({ type: z.type, box: box(z, offset.x, offset.y) }));
    expect(copies.filter(copy => !insideRoot(copy.box))).toEqual([]);
    const bins = zones.filter(z => z.type === 'bin');
    expect(copies.filter(copy => copy.type === 'bin' && bins.some(z => overlaps(copy.box, box(z))))).toEqual([]);
  });

  it('finds free space that is not straight or diagonal from the selection', async () => {
    // Only the bottom right corner (18..20 x 11..15) is free.
    const onDuplicateZones = await duplicate([at('A-01', 0, 0), at('B-02', 0, 2),
      at('FULL-1', 2, 0, { width: 16, depth: 15 }), at('FULL-2', 0, 4, { width: 2, depth: 11 }),
      at('FULL-3', 18, 0, { width: 2, depth: 11 })], ['A-01', 'B-02']);
    expect(onDuplicateZones).toHaveBeenCalledWith({ location_codes: ['A-01', 'B-02'], offset: { x: 18, y: 11 } });
  });

  it('says so and sends nothing when the copies do not fit on the floor', async () => {
    const onDuplicateZones = await duplicate([at('A-01', 0, 0, { width: 11, depth: 8 }), at('B-02', 0, 8, { width: 11, depth: 7 })], ['A-01', 'B-02']);
    expect(onDuplicateZones).not.toHaveBeenCalled();
    expect(screen.getByText(/No free space for a copy of this selection/)).toBeInTheDocument();
  });
});

describe('M06 and M07 merchant names', () => {
  it('the zone filter says Materials and Problem Bin', () => {
    render(<FloorPlanningModuleFT2 data={{ zones: [root, zone('A-01')], product_barcodes: [] }} isLoading={false} isError={false} onRefresh={jest.fn()} />);
    fireEvent.click(screen.getByText('All zones', { exact: true }));
    const menu = within(screen.getByRole('menu'));
    expect(menu.getByRole('menuitem', { name: /Materials/ })).toBeInTheDocument();
    expect(menu.getByRole('menuitem', { name: /Problem Bin/ })).toBeInTheDocument();
    expect(menu.queryByRole('menuitem', { name: /Kitting|Problem area/i })).not.toBeInTheDocument();
  });

  it('Floor Planning Help uses the same names', () => {
    const help = fs.readFileSync(path.resolve(__dirname, '../../../../apps/marketing/content/help/warehouse/use-floor-planning.mdx'), 'utf8');
    expect(help).not.toMatch(/kitting|problem areas?/i);
    expect(help).toMatch(/materials/i);
    expect(help).toMatch(/problem bin/i);
  });
});

describe('11.8 new defaults leave existing locations alone', () => {
  it('keeps the saved size and levels of existing locations, and saves nothing', async () => {
    const update = jest.fn().mockResolvedValue(undefined);
    const { container } = render(<CanvasEditor onUpdateZone={update} zones={[root,
      zone('SHIP-01', { zone_type: 'ship', width: 4, depth: 3, rack_levels: 1 }),
      zone('PICK-01', { position_x: 8, width: 1, depth: 0.5, rack_levels: 3 })]} />);
    for (const [code, width, levels] of [['SHIP-01', '4', null], ['PICK-01', '1', '3']] as const) {
      fireEvent.mouseDown(container.querySelector(`[data-zone-code="${code}"]`)!);
      fireEvent.mouseUp(window);
      await waitFor(() => expect(screen.getByLabelText('Width')).toHaveValue(width));
      // C3: a station keeps its saved number without showing it.
      if (levels) expect(String((screen.getByLabelText('Number of shelves') as HTMLInputElement).value)).toBe(levels);
      else expect(screen.queryByLabelText('Number of shelves')).not.toBeInTheDocument();
    }
    expect(update).not.toHaveBeenCalled();
  });
});

describe('05.8 the editor and the server apply the same rule', () => {
  it('agrees on every move and resize around another location', () => {
    const other = zone('OTHER', { position_x: 5, position_y: 5 }); // 5..7 x 5..7
    const steps = [2.9, 3, 3.049, 3.05, 3.051, 4, 5.5, 6.949, 6.95, 6.951, 7];
    let refused = 0;
    for (const from of [zone('MOVED'), zone('MOVED', { position_x: 6, position_y: 6 })]) {
      for (const x of steps) for (const y of steps) for (const size of [null, 0.5, 2]) {
        const to = { ...from, position_x: x, position_y: y, width: size, depth: size };
        const server = worsenedOverlaps([{ before: from, after: to }], [other]).filter(code => code !== 'MOVED');
        expect([x, y, size, worsenedOverlapCodes(from, to, [other])]).toEqual([x, y, size, server]);
        refused += server.length;
      }
    }
    expect(refused).toBeGreaterThan(0);
  });
});

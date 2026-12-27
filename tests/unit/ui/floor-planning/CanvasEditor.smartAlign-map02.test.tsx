// MAP-02 Package 5 correction — align and distribute on rows, columns and linked aisle groups (03.4a to 03.4f).
import { useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { WarehouseZone } from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import { CanvasEditor } from '../../../../modules/floor-planning/src/ui/components/CanvasEditor';

const zone = (code: string, x: number, y: number, extra: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code: code, type: 'bin', parent_location_code: 'ROOT', barcode: null, active: true, children_count: 0,
  position_x: x, position_y: y, width: 2, depth: 1.5, orientation: 0, rack_levels: 1, zone_type: 'pick',
  last_printed_at: null, warehouse_name: null, ...extra,
});
const root = zone('ROOT', 0, 0, { type: 'warehouse', parent_location_code: null, zone_type: null, rack_levels: null, width: 20, depth: 15 });

beforeEach(() => {
  jest.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 1200, height: 800, top: 0, right: 1200, bottom: 800, left: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
});
afterEach(() => { jest.restoreAllMocks(); });

const shape = (code: string) => document.querySelector(`[data-zone-code="${code}"]`) as SVGGElement;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
function open(initial: WarehouseZone[], selected = initial.map(item => item.location_code), fail = false) {
  const onUpdateZone = jest.fn(), onUpdateZonePositions = jest.fn();
  let saved = [root, ...initial];
  function Editor() {
    const [zones, setZones] = useState(saved);
    return <CanvasEditor zones={zones} initialSelection={selected[0]} onUpdateZone={async (code, patch) => { onUpdateZone(code, patch); }}
      onUpdateZonePositions={async positions => {
        onUpdateZonePositions(positions);
        if (fail) throw new Error('offline');
        saved = saved.map(item => ({ ...item, ...positions.find(p => p.location_code === item.location_code) }));
        setZones(saved);
      }} />;
  }
  render(<Editor />);
  for (const code of selected.slice(1)) { fireEvent.mouseDown(shape(code), { shiftKey: true }); fireEvent.mouseUp(window); }
  const at = (code: string) => { const z = saved.find(item => item.location_code === code)!; return [Number(z.position_x), Number(z.position_y)]; };
  return { at, all: () => initial.map(item => [item.location_code, ...at(item.location_code)]), onUpdateZonePositions, saved: () => saved,
    saves: () => onUpdateZone.mock.calls.length + onUpdateZonePositions.mock.calls.length };
}
const button = (name: string) => within(screen.getByTestId('bulk-selection-panel')).getByRole('button', { name });
const choose = async (name: string) => { fireEvent.click(button(name)); await settle(); };
/** Unavailable, says why on hover and when pressed, and changes nothing. */
async function expectRefused(editor: ReturnType<typeof open>, name: string, why: RegExp) {
  const before = editor.all();
  expect(button(name)).toHaveAttribute('aria-disabled', 'true');
  expect(button(name).title).toMatch(why);
  await choose(name);
  expect(editor.saves()).toBe(0);
  expect(editor.all()).toEqual(before);
  expect(screen.getByRole('alert')).toHaveTextContent(why);
}

describe('four Pack stations, two by two', () => {
  const packs = () => [zone('PACK-01', 11.5, 4.1), zone('PACK-02', 13.7, 4.2), zone('PACK-03', 11.6, 6), zone('PACK-04', 13.8, 6.1)];
  it.each([
    ['Align left', [[11.5, 4.1], [13.7, 4.2], [11.5, 6], [13.7, 6.1]]],
    ['Align right', [[11.6, 4.1], [13.8, 4.2], [11.6, 6], [13.8, 6.1]]],
    ['Align top', [[11.5, 4.1], [13.7, 4.1], [11.6, 6], [13.8, 6]]],
    ['Align bottom', [[11.5, 4.2], [13.7, 4.2], [11.6, 6.1], [13.8, 6.1]]],
  ])('%s keeps the two by two arrangement, in one save', async (name, expected) => {
    const editor = open(packs());
    await choose(name);
    expect(editor.all().map(([, x, y]) => [x, y])).toEqual(expected);
    expect(editor.onUpdateZonePositions).toHaveBeenCalledTimes(1);
  });
  it('gives the same result in any order of selection', async () => {
    const editor = open(packs(), ['PACK-04', 'PACK-01', 'PACK-03', 'PACK-02']);
    await choose('Align left');
    expect(editor.all().map(([, x]) => x)).toEqual([11.5, 13.7, 11.5, 13.7]);
  });
  it.each(['Distribute horizontally', 'Distribute vertically'])('%s needs three in a line and says so', async name => {
    await expectRefused(open(packs()), name, /three or more/i);
  });
  it('a refused save puts every station back', async () => {
    const editor = open(packs(), undefined, true);
    const drawn = () => packs().map(item => shape(item.location_code).getAttribute('transform'));
    const before = drawn();
    await choose('Align left');
    expect(editor.saves()).toBe(1);
    expect(drawn()).toEqual(before);
  });
});

describe('four Problem Bins, one column', () => {
  const bins = () => [zone('PROBLEM-01', 5.6, 0.5, { width: 1, depth: 0.9 }), zone('PROBLEM-02', 5.6, 3.05, { width: 1, depth: 1 }),
    zone('PROBLEM-03', 5.6, 5.6, { width: 1, depth: 1 }), zone('PROBLEM-04', 5.9, 8.35, { width: 1, depth: 1 })];
  it('Align left uses the outer edge; the order and the rows stay', async () => {
    const editor = open(bins());
    await choose('Align left');
    expect(editor.all().map(([, x, y]) => [x, y])).toEqual([[5.6, 0.5], [5.6, 3.05], [5.6, 5.6], [5.6, 8.35]]);
  });
  it('Distribute vertically makes the space between real edges equal', async () => {
    const editor = open(bins());
    await choose('Distribute vertically');
    expect(editor.all().map(([, , y]) => y)).toEqual([0.5, 3.05, 5.7, 8.35]);
  });
  it.each(['Align top', 'Align bottom'])('%s would stack them: it points to left and right', async name => {
    await expectRefused(open(bins()), name, /overlap.*Align left or Align right/i);
  });
  it('Distribute horizontally is not offered for a column', async () => {
    await expectRefused(open(bins()), 'Distribute horizontally', /Distribute vertically/i);
  });
});

describe('four aisles with sixteen stock locations', () => {
  const X = [0.7, 0.75, 0.7, 0.8], Y = [0.5, 3.1, 5.6, 8.4];
  const aisles = (linked: boolean) => X.flatMap((x, row) => [
    zone(`AISLE-0${row + 1}`, x, Y[row], { type: 'lane', zone_type: null, width: 4.4, depth: 1 }),
    ...[0, 1, 2, 3].map(i => zone(`PICK-${row * 4 + i + 1}`, Number((x + 0.1 + i * 1.1).toFixed(3)), Y[row] + 0.2, { width: 1, depth: 0.5, parent_location_code: linked ? `AISLE-0${row + 1}` : 'ROOT' })),
  ]);
  const inside = (editor: ReturnType<typeof open>) => [0, 1, 2, 3].flatMap(row => [1, 2, 3, 4].map(i => {
    const aisle = editor.at(`AISLE-0${row + 1}`), pick = editor.at(`PICK-${row * 4 + i}`);
    return [Number((pick[0] - aisle[0]).toFixed(3)), Number((pick[1] - aisle[1]).toFixed(3))];
  }));

  it.each([['all twenty selected', undefined], ['only the aisles selected', ['AISLE-01', 'AISLE-02', 'AISLE-03', 'AISLE-04']]] as const)(
    'linked aisles move as whole groups, %s', async (_, selected) => {
      const editor = open(aisles(true), selected && [...selected]);
      const before = inside(editor), links = editor.saved().map(item => item.parent_location_code);
      await choose('Align left');
      expect([1, 2, 3, 4].map(row => editor.at(`AISLE-0${row}`)[0])).toEqual([0.7, 0.7, 0.7, 0.7]);
      expect(inside(editor)).toEqual(before);
      expect(editor.saved().map(item => item.parent_location_code)).toEqual(links);
      expect(editor.onUpdateZonePositions).toHaveBeenCalledTimes(1);
    });
  it('Distribute vertically spaces whole aisles', async () => {
    const editor = open(aisles(true));
    const before = inside(editor);
    await choose('Distribute vertically');
    const y = [1, 2, 3, 4].map(row => editor.at(`AISLE-0${row}`)[1]);
    const gaps = y.slice(1).map((value, i) => value - y[i]);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(0.0021);
    expect(inside(editor)).toEqual(before);
  });
  it.each(['Align left', 'Align top', 'Distribute vertically'])('%s never guesses that a location belongs to the aisle around it', async name => {
    await expectRefused(open(aisles(false)), name, /not linked/i);
  });
  it('one linked aisle with its locations is one group', async () => {
    await expectRefused(open(aisles(true), ['AISLE-01', 'PICK-1', 'PICK-2', 'PICK-3', 'PICK-4']), 'Align left', /one group/i);
  });
  it('only the sixteen locations keep their rows and columns', async () => {
    const editor = open(aisles(false), Array.from({ length: 16 }, (_, i) => `PICK-${i + 1}`));
    await choose('Align left');
    expect([1, 5, 9, 13].map(i => editor.at(`PICK-${i}`)[0])).toEqual([0.8, 0.8, 0.8, 0.8]);
    expect([2, 6, 10, 14].map(i => editor.at(`PICK-${i}`)[0])).toEqual([1.9, 1.9, 1.9, 1.9]);
  });
});

describe('selections without one clear answer', () => {
  it('staggered locations are not rearranged', async () => {
    await expectRefused(open([zone('A', 1, 1), zone('B', 3.5, 1), zone('C', 2.2, 4), zone('D', 4.7, 4)]), 'Align left', /not clear/i);
  });
  it('names a location outside the selection that is in the way', async () => {
    const zones = [zone('A', 1, 1), zone('B', 6, 4), zone('WALL', 1, 4)];
    await expectRefused(open(zones, ['A', 'B']), 'Align left', /WALL.*overlap/i);
  });
  it('distributes a three by two arrangement row by row', async () => {
    const editor = open([zone('A', 1, 1), zone('B', 4.5, 1), zone('C', 9, 1), zone('D', 1, 5), zone('E', 5.4, 5), zone('F', 9, 5)]);
    await choose('Distribute horizontally');
    expect(editor.all().map(([, x]) => x)).toEqual([1, 5, 9, 1, 5, 9]);
  });
  it('does not distribute without room between the outer two', async () => {
    await expectRefused(open([zone('A', 1, 1), zone('B', 2.2, 4), zone('C', 3.4, 7)]), 'Distribute horizontally', /not enough room/i);
  });
});

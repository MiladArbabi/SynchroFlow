// MAP-05 Package 2 — contextual selection, linked movement, drag precision and exact spacing in the 2D editor.
// Requirement IDs (P2-…) are in the milestone ledger, "Release D: MAP-05 Package 2".
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { WarehouseZone } from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import { CanvasEditor } from '../../../../modules/floor-planning/src/ui/components/CanvasEditor';

const zone = (code: string, x: number, y: number, extra: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code: code, type: 'bin', parent_location_code: 'ROOT', barcode: null, active: true, children_count: 0,
  position_x: x, position_y: y, width: 1, depth: 0.5, orientation: 0, rack_levels: 1, zone_type: 'pick',
  last_printed_at: null, warehouse_name: null, ...extra,
});
const root = zone('ROOT', 0, 0, { type: 'warehouse', parent_location_code: null, zone_type: null, rack_levels: null, width: 20, depth: 15 });
const lane = (code: string, x: number, y: number) => zone(code, x, y, { type: 'lane', width: 4.4, depth: 1, rack_levels: null });
const pack = (code: string, x: number, y: number) => zone(code, x, y, { zone_type: 'pack', width: 2, depth: 1.5, rack_levels: null });

beforeEach(() => {
  localStorage.clear();
  jest.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 1200, height: 800, top: 0, right: 1200, bottom: 800, left: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

const shape = (code: string) => document.querySelector(`[data-zone-code="${code}"]`) as SVGGElement;
const scale = () => Number(shape('ROOT').querySelector('rect')!.getAttribute('width')) / 20;
const numbers = (text: string | null) => (text ?? '').match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number);
const drawn = (code: string) => numbers(shape(code).getAttribute('transform')).slice(0, 2).map(v => Math.round(v / scale() * 1000) / 1000);
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const isSelected = (code: string) => shape(code).getAttribute('aria-pressed') === 'true';

function open(initial: WarehouseZone[], selected: string[] = [], options: { fail?: boolean; basic?: boolean } = {}) {
  const grouped: Array<[string[], string, string | undefined]> = [];
  const saves: Array<Array<{ location_code: string; position_x?: number | null; position_y?: number | null }>> = [];
  let saved = [root, ...initial];
  let show: (zones: WarehouseZone[]) => void;
  function Editor() {
    const [zones, setZones] = useState(saved);
    show = setZones;
    const store = async (list: typeof saves[number]) => {
      saves.push(list);
      if (options.fail) throw new Error('offline');
      saved = saved.map(item => ({ ...item, ...list.find(p => p.location_code === item.location_code) }));
      setZones(saved);
    };
    return <CanvasEditor zones={zones} initialSelection={selected[0]} advancedEditing={!options.basic}
      onUpdateZone={(code, patch) => store([{ location_code: code, ...patch }])} onUpdateZonePositions={options.basic ? undefined : store}
      onUpdateLayoutGroup={options.basic ? undefined : async (codes, state, aisle) => {
        grouped.push([codes, state, aisle]);
        if (options.fail) throw new Error('offline');
        saved = saved.map(item => codes.includes(item.location_code) ? { ...item, layout_group_code: state === 'grouped' ? aisle! : state === 'independent' ? item.location_code : null } : item);
        setZones(saved);
      }} />;
  }
  render(<Editor />);
  for (const code of selected.slice(1)) { fireEvent.mouseDown(shape(code), { shiftKey: true }); fireEvent.mouseUp(window); }
  const at = (code: string) => { const z = saved.find(item => item.location_code === code)!; return [Number(z.position_x), Number(z.position_y)]; };
  /** The layout answer after someone changed a group. */
  const regroup = (code: string, group: string | null) => act(() => { saved = saved.map(item => item.location_code === code ? { ...item, layout_group_code: group } : item); show(saved); });
  return { saves, at, grouped, regroup };
}
async function drag(code: string, dx: number, dy: number, release = true) {
  fireEvent.mouseDown(shape(code), { clientX: 400, clientY: 300 });
  for (const part of [0.25, 0.5, 0.75, 1]) fireEvent.mouseMove(window, { clientX: 400 + dx * scale() * part, clientY: 300 + dy * scale() * part });
  if (release) { fireEvent.mouseUp(window); await settle(); }
}
function marquee() {
  const canvas = screen.getByTestId('floor-planning-canvas');
  fireEvent.mouseDown(canvas, { clientX: 1, clientY: 1 });
  fireEvent.mouseMove(window, { clientX: 1199, clientY: 799 });
  fireEvent.mouseUp(window);
}
const setting = (name: string, on: boolean) => {
  fireEvent.click(screen.getByRole('button', { name: 'Grid and snapping' }));
  const box = screen.getByLabelText(name) as HTMLInputElement;
  if (box.checked !== on) fireEvent.click(box);
  fireEvent.keyDown(box, { key: 'Escape' });
};
const linked = () => [lane('AISLE-01', 2, 3), zone('R-1', 2.2, 2.4, { parent_location_code: 'AISLE-01' }), zone('R-2', 3.5, 2.4, { parent_location_code: 'AISLE-01' }), zone('NEAR', 5, 2.4), pack('PACK-01', 12, 9)];

describe('P2-1 filter after a marquee', () => {
  const filter = () => screen.queryByRole('group', { name: 'Filter selection' });
  const chips = () => within(filter()!).getAllByRole('button').map(item => item.textContent);
  it('lists All and only the caught types with counts, changes only the selection, and All brings everything back', async () => {
    const editor = open(linked());
    marquee();
    expect(chips()).toEqual(['All 5', 'Aisle 1', 'Pack 1', 'Stock location 3']);
    fireEvent.click(within(filter()!).getByRole('button', { name: 'Stock location 3' }));
    expect(['AISLE-01', 'R-1', 'R-2', 'NEAR', 'PACK-01'].map(isSelected)).toEqual([false, true, true, true, false]);
    // One left: the inspector of that location, and the way back is still there.
    fireEvent.click(within(filter()!).getByRole('button', { name: 'Pack 1' }));
    expect(isSelected('PACK-01')).toBe(true);
    fireEvent.click(within(filter()!).getByRole('button', { name: 'All 5' }));
    expect(['AISLE-01', 'R-1', 'R-2', 'NEAR', 'PACK-01'].every(isSelected)).toBe(true);
    expect(editor.saves).toHaveLength(0);
  });
  it('is not there for one type, nor after another selection', () => {
    open([zone('A', 2, 2), zone('B', 5, 5)]);
    marquee();
    expect(isSelected('A') && isSelected('B')).toBe(true);
    expect(filter()).toBeNull();
  });
  it('leaves when something else is selected', () => {
    open(linked());
    marquee();
    fireEvent.click(within(filter()!).getByRole('button', { name: 'Pack 1' }));
    fireEvent.mouseDown(shape('NEAR')); fireEvent.mouseUp(window);
    expect(filter()).toBeNull();
  });
});

describe('P2-2 an aisle moves with its linked racks', () => {
  it.each([['the aisle alone', ['AISLE-01']], ['the aisle and one of its racks', ['AISLE-01', 'R-1']]])('dragging %s moves each location once, in one save', async (_, selected) => {
    const editor = open(linked(), selected);
    await drag('AISLE-01', 1, 4);
    expect(['AISLE-01', 'R-1', 'R-2', 'NEAR'].map(editor.at)).toEqual([[3, 7], [3.2, 6.4], [4.5, 6.4], [5, 2.4]]);
    expect(editor.saves).toHaveLength(1);
    expect(editor.saves[0].map(item => Object.keys(item).sort())).toEqual(Array(3).fill(['location_code', 'position_x', 'position_y']));
    expect(isSelected('R-2')).toBe(false); // it moved along; it was not selected
  });
  it('arrow keys keep the distances too, and stop where a linked rack would hit another', async () => {
    const editor = open(linked(), ['AISLE-01']);
    shape('AISLE-01').focus();
    fireEvent.keyDown(shape('AISLE-01'), { key: 'ArrowRight', shiftKey: true });
    fireEvent.mouseDown(document.body); fireEvent.mouseUp(window); await settle();
    expect(['AISLE-01', 'R-1', 'R-2'].map(editor.at)).toEqual([[2.5, 3], [2.7, 2.4], [4, 2.4]]);
    expect(editor.saves).toHaveLength(1);
  });
  it('a linked rack still moves on its own', async () => {
    const editor = open(linked());
    await drag('R-1', 0, 5.5);
    expect(['AISLE-01', 'R-1', 'R-2'].map(editor.at)).toEqual([[2, 3], [2.2, 7.9], [3.5, 2.4]]);
  });
  it('a failed save and Escape put every location back', async () => {
    const editor = open(linked(), ['AISLE-01'], { fail: true });
    await drag('AISLE-01', 1, 4);
    expect(['AISLE-01', 'R-1', 'R-2'].map(drawn)).toEqual([[2, 3], [2.2, 2.4], [3.5, 2.4]]);
    await drag('AISLE-01', 1, 4, false);
    expect(drawn('R-1')).toEqual([3.2, 6.4]);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(['AISLE-01', 'R-1', 'R-2'].map(drawn)).toEqual([[2, 3], [2.2, 2.4], [3.5, 2.4]]);
    expect(editor.saves).toHaveLength(1);
  });
  it('without group editing in the plan, an aisle moves alone as before', async () => {
    const editor = open(linked(), [], { basic: true });
    await drag('AISLE-01', 1, 4);
    expect(['AISLE-01', 'R-1'].map(editor.at)).toEqual([[3, 7], [2.2, 2.4]]);
  });
});

describe('P2-3 staggered stations and explained buttons', () => {
  const staggered = () => [pack('P-1', 3, 3), pack('P-2', 5.6, 3.9), pack('P-3', 3.9, 5.8), pack('P-4', 6.4, 6.9)];
  const all = ['P-1', 'P-2', 'P-3', 'P-4'];
  it.each([['Align top', [[3, 3], [5.6, 3], [3.9, 5.8], [6.4, 5.8]]], ['Align bottom', [[3, 3.9], [5.6, 3.9], [3.9, 6.9], [6.4, 6.9]]],
    ['Align left', [[3, 3], [5.6, 3.9], [3, 5.8], [5.6, 6.9]]]])('%s keeps two rows and two columns', async (name, expected) => {
    const editor = open(staggered(), all);
    fireEvent.click(screen.getByRole('button', { name })); await settle();
    expect(all.map(editor.at)).toEqual(expected);
    expect(editor.saves).toHaveLength(1);
  });
  it('with two selected, Distribute can be reached and says why it is unavailable', async () => {
    const editor = open([zone('A', 2, 2), zone('B', 5, 5)], ['A', 'B']);
    const button = screen.getByRole('button', { name: 'Distribute horizontally' });
    expect(button).not.toBeDisabled();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.focus(button);
    expect(screen.getByTestId('arrange-reason')).toHaveTextContent(/three or more/i);
    fireEvent.blur(button);
    expect(screen.queryByTestId('arrange-reason')).toBeNull();
    fireEvent.mouseEnter(button);
    expect(screen.getByTestId('arrange-reason')).toHaveTextContent(/three or more/i);
    fireEvent.click(button); await settle();
    expect(screen.getByRole('alert')).toHaveTextContent(/three or more/i);
    expect(editor.saves).toHaveLength(0);
  });
});

describe('P2-4 exact space between', () => {
  const field = (name: 'Horizontal gap' | 'Vertical gap') => screen.getByRole('textbox', { name: new RegExp(name) }) as HTMLInputElement;
  const row = () => [zone('A', 2, 2), zone('B', 4, 2), zone('C', 6.5, 2)];
  it('shows the measured gap between edges, "Mixed" for different ones, and nothing for a direction without a gap', () => {
    open([zone('A', 2, 2), zone('B', 3.25, 2)], ['A', 'B']);
    expect(field('Horizontal gap')).toHaveValue('0.25');
    expect(field('Vertical gap')).toBeDisabled();
  });
  it('previews while typing, saves once on Enter and keeps the first in place', async () => {
    const editor = open(row(), ['A', 'B', 'C']);
    expect(field('Horizontal gap')).toHaveValue('');
    expect(field('Horizontal gap')).toHaveAttribute('placeholder', 'Mixed');
    field('Horizontal gap').focus();
    fireEvent.change(field('Horizontal gap'), { target: { value: '0.35' } });
    expect(['A', 'B', 'C'].map(drawn)).toEqual([[2, 2], [3.35, 2], [4.7, 2]]);
    expect(editor.saves).toHaveLength(0);
    fireEvent.keyDown(field('Horizontal gap'), { key: 'Enter' }); await settle();
    expect(['A', 'B', 'C'].map(editor.at)).toEqual([[2, 2], [3.35, 2], [4.7, 2]]);
    expect(editor.saves).toHaveLength(1);
    expect(field('Horizontal gap')).toHaveValue('0.35');
    fireEvent.blur(field('Horizontal gap')); await settle();
    expect(editor.saves).toHaveLength(1);
  });
  it('arrow keys change it by a centimetre, with Shift by ten; Escape puts everything back and keeps the selection', async () => {
    const editor = open([zone('A', 2, 2), zone('B', 4, 2)], ['A', 'B']);
    field('Horizontal gap').focus();
    fireEvent.keyDown(field('Horizontal gap'), { key: 'ArrowUp' });
    fireEvent.keyDown(field('Horizontal gap'), { key: 'ArrowUp', shiftKey: true });
    expect(field('Horizontal gap')).toHaveValue('1.11');
    expect(drawn('B')).toEqual([4.11, 2]);
    fireEvent.keyDown(field('Horizontal gap'), { key: 'Escape' }); await settle();
    expect(drawn('B')).toEqual([4, 2]);
    expect(isSelected('A') && isSelected('B')).toBe(true);
    expect(editor.saves).toHaveLength(0);
  });
  it('spaces whole aisles with their racks', async () => {
    const editor = open([...linked().slice(0, 3), lane('AISLE-02', 3, 8), zone('S-1', 3.2, 7.4, { parent_location_code: 'AISLE-02' })], ['AISLE-01', 'AISLE-02']);
    expect(field('Vertical gap')).toHaveValue('3.4');
    fireEvent.change(field('Vertical gap'), { target: { value: '1' } });
    fireEvent.keyDown(field('Vertical gap'), { key: 'Enter' }); await settle();
    expect(['AISLE-01', 'R-1', 'AISLE-02', 'S-1'].map(editor.at)).toEqual([[2, 3], [2.2, 2.4], [3, 5.6], [3.2, 5]]);
    expect(editor.saves).toHaveLength(1);
  });
  it.each([['-1', /0 or more/i], ['abc', /0 or more/i], ['30', /floor/i], ['2.2', /WALL.*overlap/i]])('refuses %s, says why and saves nothing', async (value, why) => {
    const editor = open([zone('A', 2, 2), zone('B', 4, 2), zone('WALL', 5.4, 2)], ['A', 'B']);
    fireEvent.change(field('Horizontal gap'), { target: { value } });
    expect(field('Horizontal gap')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByTestId('gap-error')).toHaveTextContent(why);
    expect(drawn('B')).toEqual([4, 2]);
    fireEvent.keyDown(field('Horizontal gap'), { key: 'Enter' }); await settle();
    expect(editor.saves).toHaveLength(0);
  });
  it('a failed save puts the locations back', async () => {
    open(row(), ['A', 'B', 'C'], { fail: true });
    fireEvent.change(field('Horizontal gap'), { target: { value: '0.35' } });
    fireEvent.keyDown(field('Horizontal gap'), { key: 'Enter' }); await settle();
    expect(['A', 'B', 'C'].map(drawn)).toEqual([[2, 2], [4, 2], [6.5, 2]]);
  });
});

describe('P2-5 dragging goes where the pointer goes', () => {
  const cluster = () => [0, 1, 2].flatMap(r => [0, 1, 2].map(c => zone(`C-${r}${c}`, 4 + c, 4 + r * 0.5)));
  it('a drop in the middle of other locations goes back to the start, marked while it is held, and never lands elsewhere', async () => {
    const editor = open([...cluster(), zone('M', 12, 9)]);
    await drag('M', -7, -4.3, false);
    expect(drawn('M')).toEqual([5, 4.7]);
    expect(document.querySelector('[data-drop-blocked="M"]')).not.toBeNull();
    fireEvent.mouseUp(window); await settle();
    expect(drawn('M')).toEqual([12, 9]);
    expect(document.querySelector('[data-drop-blocked]')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(/no room/i);
    expect(editor.saves).toHaveLength(0);
  });
  it('a location stops at the edge of the floor', async () => {
    const editor = open([zone('M', 12, 9)]);
    await drag('M', 9.5, 0);
    expect(editor.at('M')).toEqual([19, 9]);
  });
  it('grid and object snapping off: exactly where it was dropped, to a centimetre', async () => {
    const editor = open([zone('M', 12, 9), zone('N', 3, 3)]);
    setting('Snap to grid', false); setting('Snap to objects', false);
    await drag('M', -1.23, 0.44);
    expect(editor.at('M')).toEqual([10.77, 9.44]);
  });
  it('a group can be moved past another location, as a single one can', async () => {
    const editor = open([zone('A', 2, 2), zone('B', 2, 3), zone('WALL', 5, 2)], ['A', 'B']);
    await drag('A', 6, 0);
    expect(['A', 'B'].map(editor.at)).toEqual([[8, 2], [8, 3]]);
  });
  it('scrolling the plan during a drag keeps the location under the pointer', async () => {
    open([zone('M', 12, 9)]);
    fireEvent.mouseDown(shape('M'), { clientX: 400, clientY: 300 });
    fireEvent.mouseMove(window, { clientX: 410, clientY: 300 });
    const canvas = screen.getByTestId('floor-planning-canvas'), group = () => numbers(shape('M').parentElement!.getAttribute('transform'));
    const before = group()[1];
    fireEvent.wheel(canvas, { deltaY: 125 });
    const scrolled = group()[1] - before;
    expect(scrolled).not.toBe(0);
    fireEvent.mouseMove(window, { clientX: 411, clientY: 300 });
    expect(drawn('M')[1]).toBeCloseTo(9 - scrolled / scale(), 0);
  });
});

// Slice 2, S2-3: ratified by the owner on 2026-12-29. 6 px is 0.125 m at the fitted zoom of these tests.
describe('S2-3 a drop is moved by the small snap distance at most', () => {
  const free = () => { setting('Snap to grid', false); setting('Snap to objects', false); };
  it('clearly on top of another location: marked, and back to the start instead of beside it', async () => {
    const editor = open([zone('M', 12, 9), zone('N', 5, 5)]);
    free();
    await drag('M', -6.4, -4, false); // 0.6 m into N
    expect(drawn('M')).toEqual([5.6, 5]);
    expect(document.querySelector('[data-drop-blocked="M"]')).not.toBeNull();
    fireEvent.mouseUp(window); await settle();
    expect(drawn('M')).toEqual([12, 9]);
    expect(screen.getByRole('alert')).toHaveTextContent(/no room/i);
    expect(editor.saves).toHaveLength(0);
  });
  it('a few pixels into another location: it stands exactly against it', async () => {
    const editor = open([zone('M', 12, 9), zone('N', 5, 5)]);
    free();
    await drag('M', -6.1, -4); // 0.1 m into N
    expect(editor.at('M')).toEqual([6, 5]);
    expect(editor.saves).toHaveLength(1);
  });
  it('a group passes over one location and stands against the next', async () => {
    const editor = open([zone('A', 2, 2), zone('B', 2, 3), zone('OVER', 5, 2), zone('NEXT', 10, 2)], ['A', 'B']);
    free();
    await drag('A', 7.1, 0);
    expect(['A', 'B'].map(editor.at)).toEqual([[9, 2], [9, 3]]);
    expect(editor.saves).toHaveLength(1);
  });
  it('a group dropped on top of another location goes back as a whole', async () => {
    const editor = open(linked(), ['AISLE-01', 'R-1']);
    free();
    await drag('AISLE-01', 2, 0); // R-2 lands 0.5 m into NEAR
    expect(['AISLE-01', 'R-1', 'R-2'].map(drawn)).toEqual([[2, 3], [2.2, 2.4], [3.5, 2.4]]);
    expect(screen.getByRole('alert')).toHaveTextContent(/All 3 went back/);
    expect(editor.saves).toHaveLength(0);
  });
  it('a coarse grid cannot pull it into another location: it stops against it', async () => {
    const editor = open([zone('M', 12, 9), zone('N', 5.3, 5)]);
    setting('Snap to objects', false);
    fireEvent.click(screen.getByRole('button', { name: 'Grid and snapping' }));
    const spacing = screen.getByLabelText('Grid spacing');
    fireEvent.change(spacing, { target: { value: '1' } });
    fireEvent.keyDown(spacing, { key: 'Escape' });
    await drag('M', -5.6, -4); // free at 6.4; the grid would put it at 6, 0.3 m into N
    expect(editor.at('M')).toEqual([6.3, 5]);
  });
});

describe('S3-5 grouping in the Selection panel', () => {
  const control = () => screen.queryByRole('combobox', { name: 'Moves with' }) as HTMLSelectElement;
  const choose = async (value: string) => { fireEvent.change(control(), { target: { value } }); await settle(); };
  const options = () => [...control().options].map(item => item.textContent);
  const two = () => [...linked(), lane('AISLE-02', 2, 9), zone('S-1', 8, 9)];
  it('one rack: shows what it moves with, lists the aisles, and saves the choice', async () => {
    const editor = open(two(), ['NEAR']);
    expect(options()).toEqual(['On its own', 'AISLE-01', 'AISLE-02']);
    expect(control().selectedOptions[0].textContent).toBe('On its own');
    await choose('AISLE-02');
    expect(editor.grouped).toEqual([[['NEAR'], 'grouped', 'AISLE-02']]);
    expect(control()).toHaveValue('AISLE-02');
    expect(editor.saves).toHaveLength(0);
  });
  it('several racks at once, also next to an aisle; different groups read "Mixed"', async () => {
    const editor = open(two(), ['R-1', 'NEAR', 'AISLE-02']);
    expect(control().selectedOptions[0].textContent).toBe('Mixed');
    await choose('AISLE-02');
    expect(editor.grouped).toEqual([[['R-1', 'NEAR'], 'grouped', 'AISLE-02']]);
    expect(control()).toHaveValue('AISLE-02');
  });
  it('a rack leaves its operational aisle, and going back restores the inherited state', async () => {
    const editor = open(two(), ['R-1']);
    expect(control()).toHaveValue('AISLE-01');
    await choose('');
    await choose('AISLE-01');
    expect(editor.grouped).toEqual([[['R-1'], 'independent', undefined], [['R-1'], 'inherited', undefined]]);
  });
  it('the group decides what moves: once, with the chosen aisle only', async () => {
    const editor = open([lane('AISLE-01', 2, 3), lane('AISLE-02', 2, 9), zone('R-1', 2.2, 2.4, { parent_location_code: 'AISLE-01', layout_group_code: 'AISLE-02' }),
      zone('R-2', 3.5, 2.4, { parent_location_code: 'AISLE-01', layout_group_code: 'R-2' }), zone('R-3', 9, 9, { layout_group_code: 'AISLE-02' })]);
    await drag('AISLE-01', 1, 1);
    expect(['AISLE-01', 'R-1', 'R-2', 'R-3', 'AISLE-02'].map(editor.at)).toEqual([[3, 4], [2.2, 2.4], [3.5, 2.4], [9, 9], [2, 9]]);
    fireEvent.mouseDown(shape('R-3'), { shiftKey: true }); fireEvent.mouseUp(window);
    fireEvent.mouseDown(shape('AISLE-02'), { shiftKey: true }); fireEvent.mouseUp(window);
    await drag('AISLE-02', 5, 2);
    expect(['R-1', 'R-3', 'AISLE-02'].map(editor.at)).toEqual([[7.2, 4.4], [14, 11], [7, 11]]);
    expect(editor.saves).toHaveLength(2);
    // Still one of the group, but selected by itself it moves by itself.
    fireEvent.click(screen.getByTitle('Deselect all'));
    await drag('R-3', 0, 1);
    expect(['R-3', 'R-1', 'AISLE-02'].map(editor.at)).toEqual([[14, 12], [7.2, 4.4], [7, 11]]);
  });
  it('an aisle says how many locations move with it, and marks them on the plan', () => {
    open(two(), ['AISLE-01']);
    expect(screen.getByTestId('group-size')).toHaveTextContent('2 locations move with this aisle');
    expect([...document.querySelectorAll('[data-moves-along]')].map(item => item.getAttribute('data-moves-along'))).toEqual(['R-1', 'R-2']);
  });
  it('a failed save keeps the old group and says so', async () => {
    open(two(), ['NEAR'], { fail: true });
    await choose('AISLE-02');
    expect(control()).toHaveValue('');
    expect(screen.getByRole('alert')).toHaveTextContent(/group/i);
  });
  it('a shelf position is never grouped by itself: its rack is', async () => {
    const editor = open([...two(), zone('LEVEL', 5, 12, { parent_location_code: 'NEAR', rack_level: 1 })], ['LEVEL']);
    expect(isSelected('NEAR')).toBe(true);
    await choose('AISLE-02');
    expect(editor.grouped).toEqual([[['NEAR'], 'grouped', 'AISLE-02']]);
  });
  it('is not offered in the basic plan', () => { open(two(), ['NEAR'], { basic: true }); expect(control()).toBeNull(); });
  it('is not offered when there is no aisle', () => { open([zone('A', 2, 2)], ['A']); expect(control()).toBeNull(); });
});

describe('C1-B2 a changed group is used at once, with the same selection', () => {
  const layout = (group: string | null) => [lane('AISLE-01', 2, 3), lane('AISLE-02', 2, 9), zone('X', 10, 6, { layout_group_code: group }), zone('Y', 14, 7.5)];
  const all = ['AISLE-01', 'AISLE-02', 'X'];
  const panel = () => ({
    gaps: ['Horizontal gap (m)', 'Vertical gap (m)'].map(name => { const field = screen.getByLabelText(name) as HTMLInputElement; return [field.value, field.placeholder, field.disabled, field.title]; }),
    buttons: within(screen.getByTestId('bulk-selection-panel')).getAllByRole('button').map(item => [item.getAttribute('aria-label') ?? item.textContent, item.getAttribute('aria-disabled'), item.title]),
  });
  it('grouping, reassigning and ungrouping give the alignment and gaps of a freshly opened editor', () => {
    const steps = ['AISLE-01', 'AISLE-02', 'X', null];
    const fresh = steps.map(group => { open(layout(group), all); const seen = panel(); cleanup(); return seen; });
    const editor = open(layout(null), all), first = panel();
    const live = steps.map(group => { editor.regroup('X', group); return panel(); });
    expect(live).toEqual(fresh);
    expect(live[0]).not.toEqual(first);
    expect(live[0]).not.toEqual(live[1]);
    expect(all.every(isSelected)).toBe(true);
  });
  it('from the panel itself: joining the selected aisle leaves one piece, leaving it brings the gap back', async () => {
    open(layout(null), ['X', 'AISLE-02']);
    const before = panel(), choose = async (value: string) => { fireEvent.change(screen.getByRole('combobox', { name: 'Moves with' }), { target: { value } }); await settle(); };
    await choose('AISLE-02');
    expect(panel().gaps.every(field => field[2])).toBe(true);
    await choose('');
    expect(panel()).toEqual(before);
  });
  it('the number of locations that move with a selected aisle follows', () => {
    const editor = open(linked(), ['AISLE-01']), size = () => screen.getByTestId('group-size').textContent;
    expect(size()).toMatch(/^2 locations/);
    editor.regroup('NEAR', 'AISLE-01'); expect(size()).toMatch(/^3 locations/);
    editor.regroup('R-1', 'R-1'); editor.regroup('R-2', 'R-2'); expect(size()).toMatch(/^1 location /);
  });
});

describe('C1-B3 the panel stays off what is being moved', () => {
  const region = () => screen.getByRole('region', { name: 'Edit context' });
  const view = () => shape('ROOT').parentElement!.getAttribute('transform');
  let reads = 0;
  beforeEach(() => { reads = 0; jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const panel = this.getAttribute('role') === 'region'; if (panel) reads++;
    return { width: panel ? 288 : 0, height: panel ? 340 : 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  }); });
  const move = (x: number) => fireEvent.mouseMove(window, { clientX: 400 + x * scale(), clientY: 300 });
  it('changes side while a location is dragged under it, once each way, without ending the drag or moving the map', async () => {
    const editor = open([zone('M', 9, 3)], ['M']), panel = region(), map = view(), sides: string[] = [];
    fireEvent.mouseDown(shape('M'), { clientX: 400, clientY: 300 });
    for (const x of [2, 4, 8, 9, 8.9, 9, 8.5, 7, 4, 0, -4, -7, -8, -7.9, -8, -4, 0, 8]) { move(x); const side = region().dataset.side!; if (sides[sides.length - 1] !== side) sides.push(side); }
    expect(sides).toEqual(['right', 'left', 'right', 'left']);
    expect(region()).toBe(panel);
    expect(view()).toBe(map);
    expect(editor.saves).toHaveLength(0);
    fireEvent.mouseUp(window); await settle();
    expect(editor.saves).toHaveLength(1);
    expect(editor.at('M')).toEqual([17, 3]);
    expect(region().dataset.side).toBe('left');
  });
  it('changes side during a gap preview; the field keeps focus and its text, and Escape saves nothing', () => {
    const editor = open([zone('A', 8, 3), zone('B', 10, 3)], ['A', 'B']), map = view();
    const field = screen.getByLabelText('Horizontal gap (m)') as HTMLInputElement;
    act(() => field.focus());
    expect(region().dataset.side).toBe('right');
    fireEvent.change(field, { target: { value: '8.5' } });
    expect(drawn('B')).toEqual([17.5, 3]);
    expect(region().dataset.side).toBe('left');
    expect(document.activeElement).toBe(field);
    expect(field).toHaveValue('8.5');
    expect(view()).toBe(map);
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(drawn('B')).toEqual([10, 3]);
    expect(editor.saves).toHaveLength(0);
  });
  it('makes room for the racks that move along with a dragged aisle', () => {
    open([lane('AISLE-01', 6, 3), zone('R', 13, 3, { layout_group_code: 'AISLE-01' })], ['AISLE-01']);
    fireEvent.mouseDown(shape('AISLE-01'), { clientX: 400, clientY: 300 });
    move(2); move(5);
    expect(region().dataset.side).toBe('left');
    fireEvent.keyDown(window, { key: 'Escape' });
  });
  it('stays where it is when neither side is free', () => {
    open([zone('L', 1, 2), zone('R', 17, 2)], ['L', 'R']);
    expect(region().dataset.side).toBe('right');
  });
  it('is not measured again while a location is dragged or the pointer only hovers', () => {
    open([zone('M', 9, 3)], ['M']);
    reads = 0; move(1); move(2); expect(reads).toBe(0);
    fireEvent.mouseDown(shape('M'), { clientX: 400, clientY: 300 });
    reads = 0; // the press selects
    for (let i = 1; i <= 10; i++) move(i * 0.5);
    expect(reads).toBe(0);
    expect(region().dataset.side).toBe('right');
    move(9);
    expect(region().dataset.side).toBe('left');
    fireEvent.mouseUp(window);
  });
});

describe('P2-6 the panel', () => {
  it('no space is kept for it while nothing is selected: the floor stands in the middle', () => {
    open([zone('M', 12, 9)]);
    const [x] = numbers(shape('ROOT').parentElement!.getAttribute('transform'));
    expect(x + 20 * scale() / 2).toBeCloseTo(600, 0);
  });
});

// MAP-02 Package 5 — precision (M03) and input (M01) in the 2D editor.
// Contract: overview-isometric-map-decision-contract.md, "MAP-02 Package 5".
// Tests named "protects" guard behaviour that exists today; all others describe what is missing.
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { WarehouseZone } from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import { CanvasEditor } from '../../../../modules/floor-planning/src/ui/components/CanvasEditor';

const FLOOR = { width: 20, depth: 15 };
const zone = (code: string, x: number, y: number, extra: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code: code, type: 'bin', parent_location_code: 'ROOT', barcode: null, active: true, children_count: 0,
  position_x: x, position_y: y, width: 2, depth: 1, orientation: 0, rack_levels: 1, zone_type: 'pick',
  last_printed_at: null, warehouse_name: null, ...extra,
});
const root = zone('ROOT', 0, 0, { type: 'warehouse', parent_location_code: null, zone_type: null, rack_levels: null, ...FLOOR });

type Patch = Partial<Pick<WarehouseZone, 'position_x' | 'position_y' | 'width' | 'depth' | 'dock_face' | 'orientation'>>;
type Positions = { location_code: string; position_x: number | null; position_y: number | null }[];
type Box = { x: number; y: number; w: number; d: number };
const mm = (metres: number) => Math.round(metres * 1000) / 1000;

beforeEach(() => {
  localStorage.clear();
  jest.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 1200, height: 800, top: 0, right: 1200, bottom: 800, left: 0, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect);
  const unstyled = window.getComputedStyle(document.createElement('div'));
  jest.spyOn(window, 'getComputedStyle').mockReturnValue(unstyled);
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

/** Like the page: a save comes back as the new state of the locations. */
function open(initial: WarehouseZone[], selected: string[] = []) {
  const onUpdateZone = jest.fn(), onUpdateZonePositions = jest.fn(), onDeleteZone = jest.fn().mockResolvedValue(undefined);
  const onDeleteZones = jest.fn().mockResolvedValue(undefined), onDuplicateZones = jest.fn();
  let saved = [root, ...initial];
  function Editor() {
    const [zones, setZones] = useState(saved);
    const apply = (change: (item: WarehouseZone) => WarehouseZone) => { saved = saved.map(change); setZones(saved); };
    return <CanvasEditor zones={zones} initialSelection={selected[0]} onDuplicateZones={onDuplicateZones}
      onDeleteZone={onDeleteZone} onDeleteZones={onDeleteZones}
      onUpdateZone={async (code: string, patch: Patch) => { onUpdateZone(code, patch); apply(item => item.location_code === code ? { ...item, ...patch } as WarehouseZone : item); }}
      onUpdateZonePositions={async (positions: Positions) => { onUpdateZonePositions(positions); apply(item => ({ ...item, ...positions.find(p => p.location_code === item.location_code) })); }} />;
  }
  render(<Editor />);
  for (const code of selected.slice(1)) { fireEvent.mouseDown(shape(code), { shiftKey: true }); fireEvent.mouseUp(window); }
  const boxOf = (code: string): Box => { const z = saved.find(item => item.location_code === code)!; return { x: Number(z.position_x), y: Number(z.position_y), w: Number(z.width), d: Number(z.depth) }; };
  return { onUpdateZone, onUpdateZonePositions, onDeleteZone, onDeleteZones, onDuplicateZones, boxOf, saves: () => onUpdateZone.mock.calls.length + onUpdateZonePositions.mock.calls.length };
}

const shape = (code: string) => document.querySelector(`[data-zone-code="${code}"]`) as SVGGElement;
const numbers = (text: string | null) => (text ?? '').match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number);
const pixelsPerMetre = () => Number(shape('ROOT').querySelector('rect')!.getAttribute('width')) / FLOOR.width;
const drawnAt = (code: string) => { const [x, y] = numbers(shape(code).getAttribute('transform')); return { x: mm(x / pixelsPerMetre()), y: mm(y / pixelsPerMetre()) }; };
const isSelected = (code: string) => shape(code).getAttribute('aria-pressed') === 'true';
const canvas = () => screen.getByTestId('floor-planning-canvas');
const settle = () => act(async () => { await Promise.resolve(); });

/** Moves a location by a distance in metres, in one pointer gesture. */
async function drag(code: string, dx: number, dy: number, release = true) {
  const k = pixelsPerMetre();
  fireEvent.mouseDown(shape(code), { clientX: 400, clientY: 300 });
  fireEvent.mouseMove(window, { clientX: 400 + dx * k, clientY: 300 + dy * k });
  if (release) { fireEvent.mouseUp(window); await settle(); }
}
const press = (target: Element, key: string, extra: object = {}) => fireEvent.keyDown(target, { key, ...extra });

/** The four settings, by the names of the contract. They may stand in the toolbar or behind one button about the grid. */
function setting(name: string): HTMLInputElement {
  if (!screen.queryByLabelText(name)) {
    const opener = [...document.querySelectorAll('button')].find(button => /grid/i.test(`${button.getAttribute('aria-label')} ${button.textContent}`));
    if (opener) fireEvent.click(opener);
  }
  return screen.getByLabelText(name) as HTMLInputElement;
}
function turn(name: 'Show grid' | 'Snap to grid' | 'Snap to objects', on: boolean) {
  const control = setting(name);
  if (control.checked !== on) fireEvent.click(control);
  expect(setting(name).checked).toBe(on);
}
function space(metres: string) {
  const control = setting('Grid spacing');
  if (control.tagName === 'SELECT') fireEvent.change(control, { target: { value: metres } });
  else { fireEvent.mouseDown(control); fireEvent.click(screen.getByRole('option', { name: new RegExp(`^${metres.replace('.', '\\.')}\\s*m$`) })); }
}
/** Distance between the lines that are drawn, in pixels, finest first. */
const gridLines = () => [...document.querySelectorAll('[data-plan-grid]')].map(pattern => Number(pattern.getAttribute('width'))).sort((a, b) => a - b);

describe('03.2 four independent grid and snapping settings', () => {
  it('offers them with the defaults of today', () => {
    open([zone('PICK-01', 1, 1)]);
    expect([setting('Show grid').checked, setting('Snap to grid').checked, setting('Snap to objects').checked]).toEqual([true, true, true]);
    expect(parseFloat(setting('Grid spacing').value || setting('Grid spacing').textContent!)).toBe(0.1);
  });

  it('03.2a: a setting changes no other setting, moves nothing and saves nothing', () => {
    const editor = open([zone('PICK-01', 1.25, 1.33)]);
    turn('Show grid', false);
    expect([setting('Snap to grid').checked, setting('Snap to objects').checked]).toEqual([true, true]);
    turn('Snap to grid', false);
    expect([setting('Show grid').checked, setting('Snap to objects').checked]).toEqual([false, true]);
    space('1');
    turn('Snap to objects', false);
    expect([setting('Show grid').checked, setting('Snap to grid').checked]).toEqual([false, false]);
    expect(drawnAt('PICK-01')).toEqual({ x: 1.25, y: 1.33 });
    expect(editor.saves()).toBe(0);
  });

  it.each([['0.25', 2.25], ['0.5', 2.5], ['1', 2]])('snaps to a spacing of %s m', async (spacing, x) => {
    const editor = open([zone('PICK-01', 1, 1)]);
    space(spacing);
    await drag('PICK-01', 1.3, 0);
    expect(editor.boxOf('PICK-01')).toMatchObject({ x, y: 1 });
  });

  it('03.2b: a hidden grid still snaps', async () => {
    const editor = open([zone('PICK-01', 1, 1)]);
    space('0.5'); turn('Show grid', false);
    expect(gridLines()).toEqual([]);
    await drag('PICK-01', 1.3, 0);
    expect(editor.boxOf('PICK-01').x).toBe(2.5);
  });

  it('03.2b and 03.2d: a visible grid does not snap when snapping is off, and movement is free to 0.01 m', async () => {
    const editor = open([zone('PICK-01', 1, 1)]);
    turn('Snap to grid', false); turn('Snap to objects', false);
    expect(gridLines().length).toBeGreaterThan(0);
    await drag('PICK-01', 1.33, 0.47);
    expect(editor.boxOf('PICK-01').x).toBeCloseTo(2.33, 2);
    expect(editor.boxOf('PICK-01').y).toBeCloseTo(1.47, 2);
  });

  it('03.2c: within 6 px an object wins over the grid', async () => {
    const editor = open([zone('PICK-01', 1, 1), zone('PICK-02', 4.3, 8)]);
    space('1');
    await drag('PICK-01', 3.25, 0);
    expect(editor.boxOf('PICK-01').x).toBeCloseTo(4.3, 3);
  });

  it('with object snapping off, only the grid counts', async () => {
    const editor = open([zone('PICK-01', 1, 1), zone('PICK-02', 4.34, 8)]);
    turn('Snap to objects', false);
    await drag('PICK-01', 3.3, 0);
    expect(editor.boxOf('PICK-01').x).toBeCloseTo(4.3, 3);
  });

  it('03.2d: without snapping, other locations and the floor edge still stop a location', async () => {
    const editor = open([zone('PICK-01', 1, 1), zone('PICK-02', 5, 1)]);
    turn('Snap to grid', false); turn('Snap to objects', false);
    await drag('PICK-01', 3.33, 0);
    expect(editor.boxOf('PICK-01').x + 2).toBeLessThanOrEqual(5.05);
    await drag('PICK-02', 0, -4);
    expect(editor.boxOf('PICK-02').y).toBeGreaterThanOrEqual(0);
  });

  it('03.2e: a group snaps as one and keeps its distances', async () => {
    const editor = open([zone('PICK-01', 1, 1), zone('PICK-02', 3.25, 4)], ['PICK-01', 'PICK-02']);
    space('1');
    await drag('PICK-01', 1.3, 0);
    const [a, b] = [editor.boxOf('PICK-01'), editor.boxOf('PICK-02')];
    expect(mm(b.x - a.x)).toBe(2.25);
    expect(a.x).toBe(2);
    expect(editor.onUpdateZonePositions).toHaveBeenCalledTimes(1);
  });

  it('03.3: lines are never closer than 8 px at any zoom, and the spacing itself stays', () => {
    open([zone('PICK-01', 1, 1)]);
    space('0.25');
    const zoomLabel = () => Number(screen.getByText(/^\d+%$/).textContent!.replace('%', ''));
    let finest = Infinity;
    for (const [label, end] of [['−', 30], ['+', 300]] as const) {
      for (let i = 0; i < 30 && zoomLabel() !== end; i++) {
        fireEvent.click(screen.getByText(label, { exact: true }));
        expect(gridLines()[0]).toBeGreaterThanOrEqual(8);
        finest = Math.min(finest, gridLines()[0] / pixelsPerMetre());
      }
    }
    expect(finest).toBeCloseTo(0.25, 3);
    expect(parseFloat(setting('Grid spacing').value || setting('Grid spacing').textContent!)).toBe(0.25);
  });

  it('protects P5: the first view keeps one line per metre', () => {
    open([zone('PICK-01', 1, 1)]);
    expect(gridLines()[0] / pixelsPerMetre()).toBeCloseTo(1, 3);
  });
});

const panel = () => within(screen.getByTestId('bulk-selection-panel'));

describe('03.4 align and distribute', () => {
  const three = () => [zone('PICK-01', 1.25, 1), zone('PICK-02', 4, 3.33, { width: 1 }), zone('PICK-03', 9, 7, { width: 3, depth: 2 })];
  const codes = ['PICK-01', 'PICK-02', 'PICK-03'];

  it.each([
    ['Align left', (b: Box) => b.x, 1.25], ['Align right', (b: Box) => b.x + b.w, 12],
    ['Align top', (b: Box) => b.y, 1], ['Align bottom', (b: Box) => b.y + b.d, 9],
  ] as const)('%s uses the outer edge of the selection, in one save', async (name, edge, expected) => {
    const editor = open(three(), codes);
    fireEvent.click(panel().getByRole('button', { name }));
    await settle();
    expect(codes.map(code => mm(edge(editor.boxOf(code))))).toEqual([expected, expected, expected]);
    expect(editor.onUpdateZonePositions).toHaveBeenCalledTimes(1);
    expect(editor.onUpdateZone).not.toHaveBeenCalled();
    expect(codes.every(isSelected)).toBe(true);
  });

  it('refuses an alignment that would overlap: nothing moves, and it says why', async () => {
    const editor = open([zone('PICK-01', 1, 1), zone('PICK-02', 6, 1.5)], ['PICK-01', 'PICK-02']);
    fireEvent.click(panel().getByRole('button', { name: 'Align left' }));
    await settle();
    expect(editor.saves()).toBe(0);
    expect([drawnAt('PICK-01').x, drawnAt('PICK-02').x]).toEqual([1, 6]);
    expect(screen.getByRole('alert')).toHaveTextContent(/overlap/i);
  });

  it.each([['Distribute horizontally', 'x', 'w'], ['Distribute vertically', 'y', 'd']] as const)('%s makes the gaps equal and keeps the outer two', async (name, start, size) => {
    const editor = open([...three(), zone('PICK-04', 14.1, 12.2)], [...codes, 'PICK-04']);
    const outer = () => [editor.boxOf('PICK-01'), editor.boxOf('PICK-04')], before = outer();
    fireEvent.click(panel().getByRole('button', { name }));
    await settle();
    const row = [...codes, 'PICK-04'].map(editor.boxOf);
    const gaps = row.slice(1).map((box, i) => box[start] - row[i][start] - row[i][size]);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(0.002);
    expect(outer()).toEqual(before);
    expect(editor.onUpdateZonePositions).toHaveBeenCalledTimes(1);
  });

  it('needs three locations to distribute and two to align', () => {
    open(three(), codes.slice(0, 2));
    expect(panel().getByRole('button', { name: 'Align left' })).toBeEnabled();
    const distribute = panel().queryByRole('button', { name: 'Distribute horizontally' });
    // MAP-05 P2-3b and 03.4e: unavailable, but reachable, so that focus and press can explain it.
    expect(distribute).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('03.5 and 03.6 rotate one location', () => {
  const rotate = async () => { fireEvent.click(screen.getByRole('button', { name: /^Rotate/ })); await settle(); };

  it('swaps width and depth around the centre in one save, and leaves the stored rotation value alone', async () => {
    const editor = open([zone('PICK-01', 4, 4, { orientation: 0 })], ['PICK-01']);
    await rotate();
    expect(editor.boxOf('PICK-01')).toEqual({ x: 4.5, y: 3.5, w: 1, d: 2 });
    expect(editor.saves()).toBe(1);
    expect(editor.onUpdateZone.mock.calls[0][1].orientation ?? 0).toBe(0);
  });

  it('turns a set dock direction by a quarter, and four turns restore everything', async () => {
    const editor = open([zone('SHIP-01', 4.05, 4.1, { zone_type: 'ship', rack_levels: null, dock_face: 'north', width: 2.5, depth: 1.2 })], ['SHIP-01']);
    const before = editor.boxOf('SHIP-01');
    await rotate();
    expect(['east', 'west']).toContain(editor.onUpdateZone.mock.calls[0][1].dock_face);
    await rotate(); await rotate(); await rotate();
    const after = editor.boxOf('SHIP-01');
    for (const key of ['x', 'y', 'w', 'd'] as const) expect(Math.abs(after[key] - before[key])).toBeLessThanOrEqual(0.001);
    expect(editor.onUpdateZone.mock.calls[3][1].dock_face).toBe('north');
  });

  it.each([null, 'none'] as const)('keeps a dock direction of %s', async (dock_face) => {
    const editor = open([zone('SHIP-01', 4, 4, { zone_type: 'ship', rack_levels: null, dock_face })], ['SHIP-01']);
    await rotate();
    expect(editor.saves()).toBe(1);
    expect(editor.onUpdateZone.mock.calls[0][1].dock_face ?? dock_face).toBe(dock_face);
  });

  it('refuses a rotation that would overlap a neighbour, and says why', async () => {
    const editor = open([zone('PICK-01', 4, 4), zone('PICK-02', 4, 5)], ['PICK-01']);
    await rotate();
    expect(editor.saves()).toBe(0);
    expect(drawnAt('PICK-01')).toEqual({ x: 4, y: 4 });
    expect(screen.getByRole('alert')).toHaveTextContent(/overlap/i);
  });
});

describe('01.2 and 03.2f arrow keys', () => {
  /** Lets a quick series end, however the editor groups it. */
  const pause = async () => { await act(async () => { jest.advanceTimersByTime(3000); await Promise.resolve(); }); };
  beforeEach(() => { jest.useFakeTimers(); });

  it('a quick series moves the plan at once and makes one save', async () => {
    const editor = open([zone('PICK-01', 1, 1)], ['PICK-01']);
    for (let i = 0; i < 3; i++) press(shape('PICK-01'), 'ArrowRight');
    press(shape('PICK-01'), 'ArrowDown');
    expect(drawnAt('PICK-01')).toEqual({ x: 1.3, y: 1.1 });
    await pause();
    expect(editor.saves()).toBe(1);
    expect(editor.boxOf('PICK-01')).toMatchObject({ x: 1.3, y: 1.1 });
  });

  it('Shift moves by one metre', async () => {
    const editor = open([zone('PICK-01', 1.25, 1)], ['PICK-01']);
    press(shape('PICK-01'), 'ArrowRight', { shiftKey: true });
    await pause();
    expect(editor.boxOf('PICK-01')).toMatchObject({ x: 2.25, y: 1 });
  });

  it('moves a group in one save with exact distances', async () => {
    const editor = open([zone('PICK-01', 1, 1), zone('PICK-02', 3.25, 4.07)], ['PICK-01', 'PICK-02']);
    press(shape('PICK-02'), 'ArrowDown');
    await pause();
    expect(editor.onUpdateZonePositions).toHaveBeenCalledTimes(1);
    expect([editor.boxOf('PICK-01').y, editor.boxOf('PICK-02').y]).toEqual([1.1, 4.17]);
  });

  it('uses the grid spacing, also when snapping is off', async () => {
    const editor = open([zone('PICK-01', 1, 1)], ['PICK-01']);
    space('0.5'); turn('Snap to grid', false);
    press(shape('PICK-01'), 'ArrowRight');
    await pause();
    expect(editor.boxOf('PICK-01').x).toBe(1.5);
  });

  it('stops at a neighbour and at the edge of the floor, and still moves where there is room', async () => {
    const editor = open([zone('PICK-01', 0, 1), zone('PICK-02', 2, 1)], ['PICK-01']);
    for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowDown']) press(shape('PICK-01'), key);
    await pause();
    expect(editor.boxOf('PICK-01')).toMatchObject({ x: 0, y: 1.1 });
  });

  it('protects 01.3: arrow keys and Delete in a field of the inspector leave the location alone', async () => {
    const editor = open([zone('PICK-01', 1, 1)], ['PICK-01']);
    const field = within(screen.getByRole('region', { name: 'Edit context' })).getAllByRole('textbox')[0];
    field.focus();
    for (const key of ['ArrowRight', 'ArrowUp', 'Delete', 'd']) press(field, key, key === 'd' ? { metaKey: true } : {});
    await pause();
    expect(editor.saves()).toBe(0);
    expect(drawnAt('PICK-01')).toEqual({ x: 1, y: 1 });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(/^Multiply PICK-01$/)).toBeNull();
  });
});

describe('M01 keyboard, pointer and focus', () => {
  it('01.1: Escape during a drag restores the start and saves nothing; the next one clears the selection', async () => {
    const editor = open([zone('PICK-01', 1, 1)], ['PICK-01']);
    await drag('PICK-01', 3, 2, false);
    expect(drawnAt('PICK-01')).toEqual({ x: 4, y: 3 });
    press(shape('PICK-01'), 'Escape');
    expect(drawnAt('PICK-01')).toEqual({ x: 1, y: 1 });
    fireEvent.mouseUp(window); await settle();
    expect(editor.saves()).toBe(0);
    expect(isSelected('PICK-01')).toBe(true);
    press(shape('PICK-01'), 'Escape');
    expect(isSelected('PICK-01')).toBe(false);
  });

  it.each([[['PICK-01']], [['PICK-01', 'PICK-02']]])('01.4 and 01.9: Delete on %s only opens the confirmation, with Cancel in focus', async (selected) => {
    const editor = open([zone('PICK-01', 1, 1), zone('PICK-02', 5, 5)], selected);
    press(shape('PICK-01'), 'Delete');
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(/^Delete/);
    await waitFor(() => expect(document.activeElement).toHaveTextContent('Cancel'));
    expect(editor.onDeleteZone).not.toHaveBeenCalled();
    expect(editor.onDeleteZones).not.toHaveBeenCalled();
  });

  it('01.5: in Pointer mode a drag on empty floor selects, and a click there clears', () => {
    open([zone('PICK-01', 1, 1), zone('PICK-02', 5, 1), zone('PICK-03', 15, 12)]);
    const k = pixelsPerMetre(), [left, top] = numbers(screen.getByTestId('floor-plan-viewport').getAttribute('transform'));
    const at = (x: number, y: number) => ({ clientX: left + x * k, clientY: top + y * k });
    fireEvent.mouseDown(canvas(), at(0.5, 0.5));
    fireEvent.mouseMove(window, at(8, 3));
    fireEvent.mouseUp(window, at(8, 3));
    expect(['PICK-01', 'PICK-02', 'PICK-03'].map(isSelected)).toEqual([true, true, false]);
    fireEvent.mouseDown(canvas(), at(10, 10)); fireEvent.mouseUp(window, at(10, 10));
    expect(['PICK-01', 'PICK-02'].map(isSelected)).toEqual([false, false]);
  });

  it.each(['ctrlKey', 'metaKey'])('01.6: %s and wheel zoom around the point under the pointer', (modifier) => {
    open([zone('PICK-01', 1, 1)]);
    const pointer = { x: 700, y: 250 };
    const under = () => { const [x, y] = numbers(screen.getByTestId('floor-plan-viewport').getAttribute('transform')), k = pixelsPerMetre(); return { x: (pointer.x - x) / k, y: (pointer.y - y) / k }; };
    const before = under(), scale = pixelsPerMetre();
    fireEvent.wheel(canvas(), { deltaY: -100, clientX: pointer.x, clientY: pointer.y, [modifier]: true });
    expect(pixelsPerMetre()).toBeGreaterThan(scale);
    expect(Math.abs(under().x - before.x) * pixelsPerMetre()).toBeLessThanOrEqual(1);
    expect(Math.abs(under().y - before.y) * pixelsPerMetre()).toBeLessThanOrEqual(1);
  });

  it.each(['−', '+', 'Reset'])('01.7: the toolbar control "%s" works by keyboard', (label) => {
    open([zone('PICK-01', 1, 1)]);
    const control = screen.getByText(label, { exact: true }).closest('button, [role="button"]') as HTMLElement | null;
    expect(control).not.toBeNull();
    expect(control!.tabIndex).toBe(0);
  });

  it('01.8: Enter selects the location in focus, and Enter again goes to its inspector', async () => {
    open([zone('PICK-01', 1, 1)]);
    press(shape('PICK-01'), 'Enter');
    expect(isSelected('PICK-01')).toBe(true);
    press(shape('PICK-01'), 'Enter');
    await waitFor(() => expect(screen.getByRole('region', { name: 'Edit context' })).toContainElement(document.activeElement as HTMLElement));
  });

  it.each(['ctrlKey', 'metaKey'])('01.11: %s and D open Multiply for the selection and create nothing', (modifier) => {
    const editor = open([zone('PICK-01', 1, 1)], ['PICK-01']);
    press(shape('PICK-01'), 'd', { [modifier]: true });
    expect(screen.getByText('Multiply PICK-01')).toBeInTheDocument();
    expect(editor.onDuplicateZones).not.toHaveBeenCalled();
  });
});

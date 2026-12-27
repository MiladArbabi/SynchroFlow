// MAP-02 Package 5 — focus, layered Escape, rollback and exact steps in the 2D editor (01.12, 01.13, 03.2 to 03.6).
// Completes CanvasEditor.precision-map02, whose RED run had no case for these.
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { WarehouseZone } from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import { CanvasEditor } from '../../../../modules/floor-planning/src/ui/components/CanvasEditor';

const zone = (code: string, x: number, y: number, extra: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code: code, type: 'bin', parent_location_code: 'ROOT', barcode: null, active: true, children_count: 0,
  position_x: x, position_y: y, width: 2, depth: 1, orientation: 0, rack_levels: 1, zone_type: 'pick',
  last_printed_at: null, warehouse_name: null, ...extra,
});
const root = zone('ROOT', 0, 0, { type: 'warehouse', parent_location_code: null, zone_type: null, rack_levels: null, width: 20, depth: 15 });

beforeEach(() => {
  jest.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 1200, height: 800, top: 0, right: 1200, bottom: 800, left: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

let refresh: (change: (zones: WarehouseZone[]) => WarehouseZone[]) => void;
function open(initial: WarehouseZone[], selected: string[] = [], save: () => Promise<void> = async () => {}) {
  const onUpdateZone = jest.fn(), onUpdateZonePositions = jest.fn();
  let saved = [root, ...initial];
  function Editor() {
    const [zones, setZones] = useState(saved);
    const apply = (change: (item: WarehouseZone) => WarehouseZone | null) => { saved = saved.flatMap(item => change(item) ?? []); setZones(saved); };
    refresh = change => { saved = change(saved); setZones(saved); };
    return <CanvasEditor zones={zones} initialSelection={selected[0]} onDuplicateZones={jest.fn()}
      onDeleteZone={async code => apply(item => item.location_code === code ? null : item)}
      onDeleteZones={async codes => { apply(item => codes.includes(item.location_code) ? null : item); return { success: true, deleted: codes.length }; }}
      onUpdateZone={async (code, patch) => { onUpdateZone(code, patch); await save(); apply(item => item.location_code === code ? { ...item, ...patch } as WarehouseZone : item); }}
      onUpdateZonePositions={async positions => { onUpdateZonePositions(positions); await save(); apply(item => ({ ...item, ...positions.find(p => p.location_code === item.location_code) })); }} />;
  }
  render(<Editor />);
  for (const code of selected.slice(1)) { fireEvent.mouseDown(shape(code), { shiftKey: true }); fireEvent.mouseUp(window); }
  const at = (code: string) => { const z = saved.find(item => item.location_code === code)!; return [Number(z.position_x), Number(z.position_y), Number(z.width), Number(z.depth)]; };
  return { onUpdateZone, onUpdateZonePositions, at, saves: () => onUpdateZone.mock.calls.length + onUpdateZonePositions.mock.calls.length };
}
const shape = (code: string) => document.querySelector(`[data-zone-code="${code}"]`) as SVGGElement;
const isSelected = (code: string) => shape(code).getAttribute('aria-pressed') === 'true';
const scale = () => Number(shape('ROOT').querySelector('rect')!.getAttribute('width')) / 20;
const drawnX = (code: string) => Number(/-?[\d.]+/.exec(shape(code).getAttribute('transform')!)![0]) / scale();
const press = (target: Element, key: string, extra: object = {}) => fireEvent.keyDown(target, { key, ...extra });
const focused = (code: string) => act(() => { shape(code).focus(); });
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const gridButton = () => screen.getByRole('button', { name: 'Grid and snapping' });

describe('01.12 and 01.13 focus and Escape', () => {
  it('Escape closes the grid settings only, and gives focus back to their button', async () => {
    open([zone('PICK-01', 1, 1)], ['PICK-01']);
    act(() => gridButton().focus());
    fireEvent.click(gridButton());
    press(screen.getByRole('dialog', { name: 'Grid and snapping' }), 'Escape');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(isSelected('PICK-01')).toBe(true);
    expect(document.activeElement).toBe(gridButton());
  });

  it('Escape closes Multiply first and returns to its location; the next one clears the selection', async () => {
    open([zone('PICK-01', 1, 1)], ['PICK-01']);
    focused('PICK-01');
    press(shape('PICK-01'), 'd', { metaKey: true });
    expect(screen.getByText('Multiply PICK-01')).toBeInTheDocument();
    press(document.body, 'Escape');
    await settle();
    expect(screen.queryByText('Multiply PICK-01')).toBeNull();
    expect(isSelected('PICK-01')).toBe(true);
    expect(document.activeElement).toBe(shape('PICK-01'));
    press(shape('PICK-01'), 'Escape');
    await settle();
    expect(isSelected('PICK-01')).toBe(false);
    expect(document.activeElement).toBe(shape('PICK-01'));
  });

  it('Cancel in the delete confirmation returns to the location', async () => {
    open([zone('PICK-01', 1, 1)], ['PICK-01']);
    focused('PICK-01');
    press(shape('PICK-01'), 'Delete');
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(shape('PICK-01')));
    expect(isSelected('PICK-01')).toBe(true);
  });

  it.each([[['PICK-01']], [['PICK-01', 'PICK-02']]])('after deleting %s focus goes to the plan', async selected => {
    open([zone('PICK-01', 1, 1), zone('PICK-02', 6, 6)], selected);
    focused('PICK-01');
    press(shape('PICK-01'), 'Delete');
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(shape('PICK-01')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('floor-planning-canvas')));
  });

  it('a refresh keeps focus and an unsaved field', async () => {
    open([zone('PICK-01', 1, 1), zone('PICK-02', 6, 6)], ['PICK-01']);
    const width = screen.getByRole('textbox', { name: 'Width' });
    act(() => width.focus());
    fireEvent.change(width, { target: { value: '2.4' } });
    act(() => refresh(zones => zones.map(item => ({ ...item, children_count: 1, ...(item.location_code === 'PICK-02' ? { position_x: 8 } : {}) }))));
    expect(document.activeElement).toBe(width);
    expect(width).toHaveValue('2.4');
  });

  it('arrow keys and Delete on a button of the toolbar do nothing to the selection', async () => {
    const editor = open([zone('PICK-01', 1, 1)], ['PICK-01']);
    for (const key of ['ArrowRight', 'Delete']) press(screen.getByRole('button', { name: 'Zoom in' }), key);
    await settle();
    expect(drawnX('PICK-01')).toBeCloseTo(1, 6);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(editor.saves()).toBe(0);
  });
});

describe('03 exact steps, one save, and rollback', () => {
  it('a click with a small tremor never moves a location, also with a wide grid', async () => {
    const editor = open([zone('PICK-01', 1.37, 1)]);
    fireEvent.mouseDown(shape('PICK-01'), { clientX: 400, clientY: 300 });
    fireEvent.mouseMove(window, { clientX: 401, clientY: 301 });
    fireEvent.mouseUp(window);
    await settle();
    expect(isSelected('PICK-01')).toBe(true);
    expect(drawnX('PICK-01')).toBeCloseTo(1.37, 6);
    expect(editor.saves()).toBe(0);
  });

  it('a group snaps its outer edge to another location', async () => {
    const editor = open([zone('PICK-01', 1, 1), zone('PICK-02', 1.35, 4), zone('PICK-03', 9.33, 9)], ['PICK-01', 'PICK-02']);
    fireEvent.mouseDown(shape('PICK-01'), { clientX: 400, clientY: 300 });
    fireEvent.mouseMove(window, { clientX: 400 + 8.28 * scale(), clientY: 300 });
    fireEvent.mouseUp(window);
    await settle();
    expect([editor.at('PICK-01')[0], editor.at('PICK-02')[0]]).toEqual([9.33, 9.68]);
  });

  it('a refused series of arrow keys goes back to where it started and says why', async () => {
    const editor = open([zone('PICK-01', 1, 1), zone('PICK-02', 6, 6)], ['PICK-01', 'PICK-02'], () => Promise.reject(new Error('refused')));
    press(shape('PICK-01'), 'ArrowRight'); press(shape('PICK-01'), 'ArrowRight');
    expect(drawnX('PICK-01')).toBeCloseTo(1.2, 6);
    fireEvent.mouseDown(document.body); // a press elsewhere saves at once
    await settle();
    expect(editor.onUpdateZonePositions).toHaveBeenCalledTimes(1);
    expect([drawnX('PICK-01'), drawnX('PICK-02')]).toEqual([expect.closeTo(1, 6), expect.closeTo(6, 6)]);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('a large step never jumps over a narrow neighbour and stops against it', async () => {
    const editor = open([zone('PICK-01', 1, 1), zone('PICK-02', 3.25, 1, { width: 0.5 })], ['PICK-01']);
    press(shape('PICK-01'), 'ArrowRight', { shiftKey: true });
    fireEvent.mouseDown(document.body);
    await settle();
    expect(editor.at('PICK-01')[0]).toBe(1.25);
  });

  it('distributes by the space between real edges, not by centres', async () => {
    const editor = open([zone('PICK-01', 0, 1), zone('PICK-02', 3, 3, { width: 4 }), zone('PICK-03', 12, 5, { width: 1 })], ['PICK-01', 'PICK-02', 'PICK-03']);
    fireEvent.click(screen.getByRole('button', { name: 'Distribute horizontally' }));
    await settle();
    expect(editor.at('PICK-02')[0]).toBe(5); // gaps of 3 m on both sides
  });

  it('four turns of an odd millimetre size end exactly where they began', async () => {
    const editor = open([zone('PICK-01', 4.005, 4.11, { width: 2.501, depth: 1.2 })], ['PICK-01']);
    for (let i = 0; i < 4; i++) { fireEvent.click(screen.getByRole('button', { name: /^Rotate/ })); await settle(); }
    expect(editor.saves()).toBe(4);
    expect(editor.at('PICK-01')).toEqual([4.005, 4.11, 2.501, 1.2]);
  });

  it('refuses a turn that would leave the floor', async () => {
    const editor = open([zone('PICK-01', 8, 0, { width: 4 })], ['PICK-01']);
    fireEvent.click(screen.getByRole('button', { name: /^Rotate/ }));
    await settle();
    expect(editor.saves()).toBe(0);
    expect(screen.getByRole('alert')).toHaveTextContent(/outside the floor/);
  });
});

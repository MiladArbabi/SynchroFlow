// MAP-02 Package 5, final corrections: messages that leave by themselves (13.1 to 13.5) and adaptive names in the 2D plan (13.6 to 13.12).
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { WarehouseZone } from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import { CanvasEditor } from '../../../../modules/floor-planning/src/ui/components/CanvasEditor';

const zone = (code: string, x: number, y: number, w = 1, d = 0.5, extra: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code: code, type: 'bin', parent_location_code: 'ROOT', barcode: null, active: true, children_count: 0,
  position_x: x, position_y: y, width: w, depth: d, orientation: 0, rack_levels: 3, zone_type: 'pick',
  last_printed_at: null, warehouse_name: null, ...extra,
});
const lane = (code: string, x: number, y: number, w: number, d: number) => zone(code, x, y, w, d, { type: 'lane', zone_type: null, rack_levels: null });
const root = zone('ROOT', 0, 0, 20, 15, { type: 'warehouse', parent_location_code: null, zone_type: null, rack_levels: null });

beforeEach(() => {
  jest.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 1200, height: 800, top: 0, right: 1200, bottom: 800, left: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

const shape = (code: string) => document.querySelector(`[data-zone-code="${code}"]`) as SVGGElement;
const select = (...codes: string[]) => codes.forEach((code, i) => { fireEvent.mouseDown(shape(code), { shiftKey: i > 0 }); fireEvent.mouseUp(window); });
const align = (name: string) => fireEvent.click(within(screen.getByTestId('bulk-selection-panel')).getByRole('button', { name }));
const wait = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });

describe('messages about a refused action', () => {
  const start = () => {
    jest.useFakeTimers();
    render(<CanvasEditor zones={[root, zone('BIN-1', 5, 1), zone('BIN-2', 5, 4), zone('BIN-3', 5, 7)]} onUpdateZone={jest.fn()} onUpdateZonePositions={jest.fn()} />);
    select('BIN-1', 'BIN-2', 'BIN-3');
    align('Align top');
  };
  const alert = () => screen.queryByRole('alert');
  const close = () => within(screen.getByRole('alert')).getByRole('button', { name: 'Dismiss message' });

  it('13.1: leaves after 8 seconds, not before', () => {
    start();
    wait(7900);
    expect(alert()).toHaveTextContent(/one above the other/);
    wait(200);
    expect(alert()).toBeNull();
  });
  it('13.2: can be dismissed, also by keyboard, and keeps the selection and a place for focus', () => {
    start();
    act(() => close().focus());
    fireEvent.click(close());
    expect(alert()).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(shape('BIN-1')).toHaveAttribute('aria-pressed', 'true');
  });
  it('13.3: waits while the pointer is on it, then goes on with the time that was left', () => {
    start();
    wait(6000);
    fireEvent.mouseEnter(alert()!);
    wait(20000);
    expect(alert()).not.toBeNull();
    fireEvent.mouseLeave(alert()!);
    wait(1900);
    expect(alert()).not.toBeNull();
    wait(200);
    expect(alert()).toBeNull();
  });
  it('13.3: waits while its button has focus, also when the pointer leaves', () => {
    start();
    fireEvent.mouseEnter(alert()!);
    act(() => close().focus());
    fireEvent.mouseLeave(alert()!);
    wait(20000);
    expect(alert()).not.toBeNull();
    act(() => close().blur());
    wait(8100);
    expect(alert()).toBeNull();
  });
  it.each([['another', 'Distribute horizontally', /Use Distribute vertically/], ['the same', 'Align top', /one above the other/]])('13.4: %s error starts the 8 seconds again', (_, name, text) => {
    start();
    wait(6000);
    align(name);
    wait(6000);
    expect(alert()).toHaveTextContent(text);
    wait(2100);
    expect(alert()).toBeNull();
  });
  it('13.5: a layout warning and a wrong field value stay', () => {
    jest.useFakeTimers();
    render(<CanvasEditor zones={[root, zone('BIN-1', 5, 1), zone('BIN-2', 5.2, 1)]} onUpdateZone={jest.fn()} />);
    const health = () => screen.getByRole('button', { name: /Layout health/ }).textContent;
    const before = health();
    expect(before).toMatch(/1 to check/);
    wait(60000);
    expect(health()).toBe(before);
    fireEvent.click(screen.getByRole('button', { name: 'Floor settings' }));
    const width = screen.getByRole('textbox', { name: 'Floor width' });
    fireEvent.change(width, { target: { value: '3' } });
    fireEvent.blur(width);
    const warnings = screen.getAllByRole('alert').length;
    wait(60000);
    expect(screen.getAllByRole('alert')).toHaveLength(warnings);
  });
});

type Box = { x: number; y: number; w: number; h: number };
const numbers = (value: string | null) => (value ?? '').match(/-?[\d.]+/g)!.map(Number);
const nameOf = (code: string) => [...document.querySelectorAll<SVGTextElement>('[data-floor-plan-name], svg text')].find(text => text.textContent === code) ?? null;
const sizeOf = (code: string) => Number(nameOf(code)!.getAttribute('font-size'));
const isTurned = (code: string) => /rotate/.test(nameOf(code)!.getAttribute('transform') ?? '');
const rectOf = (code: string): Box => { const [x, y] = numbers(shape(code).getAttribute('transform')), body = shape(code).querySelector('rect')!; return { x, y, w: Number(body.getAttribute('width')), h: Number(body.getAttribute('height')) }; };
function nameBox(code: string): Box | null {
  const text = nameOf(code);
  if (!text) return null;
  const [gx, gy] = numbers(text.closest('g[transform^="translate"]')!.getAttribute('transform')), size = sizeOf(code), w = code.length * size * 0.61;
  const x = gx + Number(text.getAttribute('x')), y = gy + Number(text.getAttribute('y'));
  return isTurned(code) ? { x: x - size / 2, y: y - w / 2, w: size, h: w } : { x: text.getAttribute('text-anchor') === 'start' ? x : x - w / 2, y: y - size / 2, w, h: size };
}
const meet = (a: Box, b: Box) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5;
const inside = (a: Box, b: Box) => a.x >= b.x - 0.5 && a.y >= b.y - 0.5 && a.x + a.w <= b.x + b.w + 0.5 && a.y + a.h <= b.y + b.h + 0.5;
/** No name on another name, on another location, across the edge of an aisle or over the edge of the floor. */
function collisions(zones: WarehouseZone[]) {
  const found: string[] = [], shown = zones.flatMap(z => { const box = nameBox(z.location_code); return box ? [{ z, box }] : []; }), floor = rectOf('ROOT');
  shown.forEach(({ z, box }, i) => {
    for (const other of shown.slice(i + 1)) if (meet(box, other.box)) found.push(`${z.location_code} on name ${other.z.location_code}`);
    for (const other of zones) {
      if (other === z) continue;
      const rect = rectOf(other.location_code);
      if (meet(box, rect) && !(other.type === 'lane' && inside(box, rect))) found.push(`${z.location_code} on ${other.location_code}`);
    }
    if (!inside(box, floor)) found.push(`${z.location_code} over the floor edge`);
  });
  return found;
}
const show = (zones: WarehouseZone[], props = {}) => render(<CanvasEditor zones={[root, ...zones]} {...props} />);
const named = (zones: WarehouseZone[]) => zones.filter(z => nameOf(z.location_code)).map(z => z.location_code);
const codes = (zones: WarehouseZone[]) => zones.map(z => z.location_code);

/** The owner's floor: four aisles of four racks, with a Problem Bin at each end. */
const dense = () => [0.5, 3.1, 5.6, 8.4].flatMap((y, row) => [
  lane(`AISLE-0${row + 1}`, 0.7, y, 4.4, 1),
  ...[0, 1, 2, 3].map(i => zone(`PICK-${String(row * 4 + i + 1).padStart(2, '0')}`, Number((0.8 + i * 1.1).toFixed(2)), y + 0.2)),
  zone(`PROBLEM-0${row + 1}`, 5.6, y, 1, 1, { zone_type: 'problem', rack_levels: 1 }),
]);
/** The same racks turned by a quarter: aisles run from top to bottom. */
const turned = () => [0.7, 3.8, 6.9].flatMap((x, col) => [
  lane(`AISLE-0${col + 1}`, x, 1, 1, 4.4),
  ...[0, 1, 2, 3].map(i => zone(`PICK-${String(col * 4 + i + 1).padStart(2, '0')}`, x + 0.2, Number((1.1 + i * 1.1).toFixed(2)), 0.5, 1)),
]);

describe('names in the 2D plan', () => {
  it('13.6: each kind has its own range, and uses the largest size where there is room', () => {
    const zones = [lane('AISLE-01', 1, 2, 5, 1), zone('PICK-01', 9, 2, 3, 2), zone('PROBLEM-01', 14, 2, 4, 3, { zone_type: 'problem' }),
      ...['pack', 'receive', 'ship', 'returns', 'quarantine', 'kitting'].map((zone_type, i) => zone(`ST-0${i}`, 1 + (i % 3) * 6, 6 + Math.floor(i / 3) * 4, 4, 3, { zone_type, rack_levels: 1 }))];
    show(zones);
    expect(sizeOf('AISLE-01')).toBe(13);
    expect([sizeOf('PICK-01'), sizeOf('PROBLEM-01')]).toEqual([12, 12]);
    expect([0, 1, 2, 3, 4, 5].map(i => sizeOf(`ST-0${i}`))).toEqual([14, 14, 14, 14, 14, 14]);
    expect(collisions(zones)).toEqual([]);
  });
  it('13.7: an aisle is named horizontally beside its group, never inside it', () => {
    for (const zones of [dense(), turned()]) {
      const view = show(zones);
      for (const code of codes(zones).filter(c => c.startsWith('AISLE'))) {
        expect([code, isTurned(code), meet(nameBox(code)!, rectOf(code))]).toEqual([code, false, false]);
        expect(sizeOf(code)).toBeGreaterThanOrEqual(12);
      }
      view.unmount();
    }
  });
  it('13.8: dense racks all have a name, the names of one aisle stand on one line in one size', () => {
    const zones = dense();
    show(zones);
    expect(named(zones)).toEqual(codes(zones));
    expect(collisions(zones)).toEqual([]);
    for (const row of [0, 1, 2, 3]) {
      const picks = zones.slice(row * 6 + 1, row * 6 + 5).map(z => z.location_code);
      expect(new Set(picks.map(code => `${sizeOf(code)} ${nameBox(code)!.y.toFixed(1)}`)).size).toBe(1);
      expect(sizeOf(picks[0])).toBeGreaterThanOrEqual(10);
    }
  });
  it.each([800, 760, 720, 680])('13.8: where there is room, the names of one aisle stay in one line, size and direction on a canvas %s px high', height => {
    jest.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 1200, height, top: 0, right: 1200, bottom: height, left: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    const zones = dense();
    show(zones);
    expect(collisions(zones)).toEqual([]);
    for (const row of [0, 1, 2, 3]) {
      const picks = codes(zones.slice(row * 6 + 1, row * 6 + 5));
      expect(picks.filter(code => !nameOf(code))).toEqual([]);
      expect([...new Set(picks.map(code => { const box = nameBox(code)!; return `${sizeOf(code)} ${isTurned(code)} ${(box.y + box.h / 2).toFixed(1)}`; }))]).toHaveLength(1);
    }
  });
  it('13.8: turned racks all have a name', () => {
    const zones = turned();
    show(zones);
    expect(named(zones)).toEqual(codes(zones));
    expect(collisions(zones)).toEqual([]);
  });
  it('13.9: racks too narrow for horizontal names get vertical names beside them, with the complete code', () => {
    const zones = [lane('AISLE-01', 2, 5, 4.3, 0.9), ...Array.from({ length: 8 }, (_, i) => zone(`PICK-LONG-${i + 10}`, Number((2.1 + i * 0.52).toFixed(2)), 5.2, 0.48, 0.5))];
    show(zones);
    expect(named(zones)).toEqual(codes(zones));
    expect(zones.slice(1).every(z => isTurned(z.location_code))).toBe(true);
    expect(collisions(zones)).toEqual([]);
  });
  it.each([['four aisles', dense], ['turned aisles', turned]] as const)('13.10: %s: no collision at any zoom, and hidden names stay available', (_, make) => {
    const zones = make(), onUpdateZone = jest.fn(), onUpdateZonePositions = jest.fn();
    show(zones, { onUpdateZone, onUpdateZonePositions });
    const seen = new Set<number>();
    for (const [name, times] of [['Zoom out', 5], ['Zoom in', 14]] as const) {
      for (let i = 0; i < times; i++) {
        fireEvent.click(screen.getByRole('button', { name }));
        expect(collisions(zones)).toEqual([]);
        seen.add(named(zones).length);
        for (const z of zones) expect(shape(z.location_code)).toHaveAttribute('aria-label', expect.stringContaining(z.location_code));
      }
    }
    expect(seen.size).toBeGreaterThan(1);
    expect(named(zones)).toEqual(codes(zones));
    expect(onUpdateZone).not.toHaveBeenCalled();
    expect(onUpdateZonePositions).not.toHaveBeenCalled();
  });
  it.each(['selection', 'pointing', 'keyboard focus'])('13.11: a name without room appears on %s, at a readable size', how => {
    const zones = Array.from({ length: 49 }, (_, i) => zone(`STORE-LONG-${i + 10}`, 2 + (i % 7) * 0.42, 4 + Math.floor(i / 7) * 0.42, 0.4, 0.4));
    show(zones);
    const hidden = zones[24].location_code;
    expect(nameOf(hidden)).toBeNull();
    if (how === 'selection') select(hidden); else if (how === 'pointing') fireEvent.mouseEnter(shape(hidden)); else fireEvent.focus(shape(hidden));
    expect(sizeOf(hidden)).toBe(12);
  });
});

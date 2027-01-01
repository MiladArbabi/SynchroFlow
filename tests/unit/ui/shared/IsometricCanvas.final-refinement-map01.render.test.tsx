/** MAP-01 final refinement — stations, docks, search highlights, exact levels, names on a crowded floor and card position. */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { IsometricCanvas, type WarehouseZone } from '@lasyncro/shared/ui';
import FloorPlanningModuleFT2 from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';

jest.mock('jsbarcode', () => ({ __esModule: true, default: jest.fn() }));

const zone = (location_code: string, x: number | null, y: number | null, over: Partial<WarehouseZone> & { rack_level?: number } = {}): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: null, barcode: null, active: true, children_count: 0,
  position_x: x, position_y: y, width: 1, depth: 1, orientation: 0, rack_levels: 1, zone_type: 'storage',
  last_printed_at: null, warehouse_name: null, ...over } as WarehouseZone);
const level = (host: string, n: number) => zone(`${host}-L${n}`, null, null, { parent_location_code: host, rack_level: n, rack_levels: null });
const floor = zone('FLOOR', 0, 0, { type: 'warehouse', width: 12, depth: 12, rack_levels: null, zone_type: null });
const rack = (code: string, x: number, y: number, levels = [1, 2, 3, 4]) => [zone(code, x, y, { rack_levels: 4 }), ...levels.map(n => level(code, n))];
const cards = (zones: WarehouseZone[]) => Object.fromEntries(zones.filter(z => z.type === 'bin').map(z => [z.location_code, { title: `Card ${z.location_code}`, subtitle: 's', rows: [{ label: 'Available', value: '1' }] }]));

type Pt = [number, number];
const numbers = (s: string | null) => (s ?? '').match(/-?\d+(\.\d+)?/g)!.map(Number);
const pairs = (s: string | null): Pt[] => numbers(s).reduce<Pt[]>((out, n, i, all) => (i % 2 ? out : [...out, [n, all[i + 1]]]), []);
const box = (c: HTMLElement, code: string) => c.querySelector(`[data-location-code="${code}"]`)!;
const centre = (points: Pt[]): Pt => [points.reduce((s, p) => s + p[0], 0) / points.length, points.reduce((s, p) => s + p[1], 0) / points.length];
const distance = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mirror = (c: HTMLElement) => fireEvent.click(c.querySelector('[title="Switch to mirrored view"]')!);
const settle = () => act(() => { jest.advanceTimersByTime(200); });
const names = (c: HTMLElement) => Array.from(c.querySelectorAll('[data-map-labels] text[font-family]')).map(t => t.textContent);

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe.each([['standard', false], ['mirrored', true]] as const)('%s view: stations and docks', (_name, mirrored) => {
  const draw = (zones: WarehouseZone[]) => { const r = render(<IsometricCanvas zones={[floor, ...zones]} />); if (mirrored) mirror(r.container); return r.container; };

  it.each(['north', 'south', 'east', 'west'] as const)('V2: a dock opening to the %s has a port; goods go in at Receive and out at Ship', (dock_face) => {
    const c = draw([zone('IN', 2, 2, { zone_type: 'receive', width: 3, depth: 3, dock_face }), zone('OUT', 7, 7, { zone_type: 'ship', width: 3, depth: 3, dock_face })]);
    for (const [code, inward] of [['IN', true], ['OUT', false]] as const) {
      expect(box(c, code).querySelector(`[data-dock-port="${dock_face}"]`)).not.toBeNull();
      const [tip, ...rest] = pairs(box(c, code).querySelector('[data-dock-arrow]')!.getAttribute('d'));
      const tail = centre(rest.slice(-2)), outline = pairs(box(c, code).querySelector('[data-face="top"]')!.getAttribute('points'));
      // The middle of the closed side is the inside of the building.
      const inside = centre(outline.slice(-2));
      expect(distance(tip, inside) < distance(tail, inside)).toBe(inward);
    }
  });

  it('V2, F01: a merchant who chose no opening gets no port, and still the direction of goods', () => {
    const c = draw([zone('IN', 0, 5, { zone_type: 'receive', dock_face: 'none' })]);
    expect(c.querySelector('[data-dock-port]')).toBeNull();
    expect(c.querySelector('[data-dock-arrow]')).toHaveAttribute('data-dock-arrow', 'in');
  });

  it('V1, V3: a packing bench is open underneath with a screen on it; a returns bench has neither screen nor arrow', () => {
    const c = draw([zone('PACK', 2, 2, { zone_type: 'pack', width: 2 }), zone('BACK', 6, 6, { zone_type: 'returns', width: 2 })]);
    expect(box(c, 'PACK').querySelector('[data-part="screen"]')).not.toBeNull();
    expect(box(c, 'PACK').querySelector('[data-part="lower-shelf"]')).toBeNull();
    expect(box(c, 'BACK').querySelector('[data-part="screen"],[data-dock-arrow],[data-part="mark"]')).toBeNull();
    // Geometry refinements: the rear rack of sheets on packing; two supply bins on returns, and neither is stock.
    expect(box(c, 'PACK').querySelectorAll('[data-sheet]').length).toBeGreaterThanOrEqual(12);
    expect([...box(c, 'BACK').querySelectorAll('[data-supply-bin]')].map(e => e.getAttribute('data-supply-bin'))).toEqual(['mailers', 'tools']);
    for (const item of ['mailer', 'scissors', 'tape']) expect(box(c, 'BACK').querySelector(`[data-supply="${item}"]`)).not.toBeNull();
    expect(box(c, 'BACK').querySelector('[data-stock-bin],[data-sheet]')).toBeNull();
  });
});

it('V4: a problem bin and a quarantine area are different objects, by recorded type and never by name', () => {
  const { container: c } = render(<IsometricCanvas zones={[zone('QUARANTINE-1', 1, 1, { zone_type: 'problem' }), zone('PROBLEM-1', 5, 5, { zone_type: 'quarantine' }), zone('PROBLEM-BIN', 8, 1)]} />);
  expect(['QUARANTINE-1', 'PROBLEM-1', 'PROBLEM-BIN'].map(code => box(c, code).getAttribute('data-structure'))).toEqual(['container', 'cage', 'bin']);
});

describe('V8, V9: search results', () => {
  const zones = [floor, ...rack('R', 2, 2), ...rack('S', 6, 2), zone('T', 9, 9)];
  const marks = (c: HTMLElement) => Array.from(c.querySelectorAll('[data-search-match]'));

  it('every matching level of one rack is marked, each on its own extent', () => {
    const { container: c } = render(<IsometricCanvas zones={zones} searchMatchCodes={new Set(['R-L1', 'R-L3', 'T'])} />);
    expect(marks(c).map(m => m.getAttribute('data-search-match')).sort()).toEqual(['R-L1', 'R-L3', 'T']);
    const height = (code: string) => { const ys = marks(c).filter(m => m.getAttribute('data-search-match') === code).flatMap(m => Array.from(m.querySelectorAll('[data-level-ring] polygon')).flatMap(p => p.getAttribute('points')!.trim().split(/\s+/).map(q => Number(q.split(',')[1])))); expect(ys.length).toBeGreaterThan(0); return [Math.min(...ys), Math.max(...ys)]; };
    expect(height('R-L3')[1]).toBeLessThan(height('R-L1')[1]);
    expect(names(c)).toEqual(expect.arrayContaining(['R', 'T']));
  });

  it('stock kept on the rack itself marks the whole rack and no level', () => {
    const { container: c } = render(<IsometricCanvas zones={zones} searchMatchCodes={new Set(['R'])} />);
    expect(c.querySelector('[data-level-search-match]')).toBeNull();
    const ys = (nodes: Element[]) => nodes.flatMap(n => pairs(n.getAttribute('points') ?? n.getAttribute('d')).map(p => p[1]));
    // VISUAL-SEMANTICS-01: the brackets alone mark a result; they reach the foot of the whole rack.
    const rackYs = ys(Array.from(box(c, 'R').querySelectorAll('polygon')));
    const mark = ys(Array.from(c.querySelectorAll('[data-search-match="R"] path')));
    expect(Math.abs(Math.max(...mark) - Math.max(...rackYs))).toBeLessThan(6);
  });

  it('a match is drawn differently from a warning, a selection and a destination, and has no floating pin', () => {
    const { container: c } = render(<IsometricCanvas zones={zones} searchMatchCodes={new Set(['T'])} operationalStateByLocation={{ T: 'warning' }} />);
    expect(c.querySelector('[data-search-match] circle')).toBeNull();
    const strokes = Array.from(c.querySelectorAll('[data-search-match] [stroke]')).map(n => n.getAttribute('stroke'));
    expect(strokes.length).toBeGreaterThan(0);
    for (const colour of ['var(--warning-ink)', 'var(--accent)', 'var(--good-ink)', 'var(--critical-ink)']) expect(strokes).not.toContain(colour);
    expect(c.querySelector('[data-status-outline="T"]')!.getAttribute('stroke')).toBe('var(--warning-ink)');
  });

  it('names of storage that did not match give way; stations keep theirs; hover still names anything', () => {
    const { container: c } = render(<IsometricCanvas zones={[...zones, zone('PACK', 2, 9, { zone_type: 'pack' })]} enableHoverFocus searchMatchCodes={new Set(['R-L1'])} />);
    expect(names(c)).toEqual(expect.arrayContaining(['R', 'PACK']));
    expect(names(c)).not.toContain('S');
    fireEvent.mouseEnter(box(c, 'S').parentElement!);
    expect(names(c)).toContain('S');
  });
});

describe('V10, V11, F1: exact levels can be read and chosen', () => {
  const zones = [floor, ...rack('R', 2, 2), ...rack('S', 6, 2)];
  const draw = (over: Partial<React.ComponentProps<typeof IsometricCanvas>> = {}) => {
    const onSelect = jest.fn();
    return { onSelect, ...render(<IsometricCanvas zones={zones} enableHoverFocus locationPulseByCode={cards(zones)} onSelect={onSelect} {...over} />) };
  };
  const chips = (c: HTMLElement) => Array.from(c.querySelectorAll('[data-level-chip]'));

  it('pointing at one level shows that level, and at the rack surface the rack', () => {
    const v = draw();
    fireEvent.mouseEnter(box(v.container, 'R').parentElement!);
    settle();
    expect(v.getByTestId('isometric-pulse-card')).toHaveTextContent('Card R');
    fireEvent.mouseOver(v.container.querySelector('[data-rack-level-code="R-L2"] polygon')!);
    expect(v.getByTestId('isometric-pulse-card')).toHaveTextContent('Card R-L2');
    fireEvent.mouseOver(box(v.container, 'R').querySelector('[data-face="top"]')!);
    expect(v.getByTestId('isometric-pulse-card').textContent).not.toContain('Card R-L');
  });

  it('a rack in focus offers a large enough target for every level, also the top one', () => {
    const v = draw();
    expect(chips(v.container)).toHaveLength(0);
    fireEvent.mouseEnter(box(v.container, 'R').parentElement!);
    settle();
    expect(chips(v.container).map(n => n.getAttribute('data-level-chip'))).toEqual(['R-L1', 'R-L2', 'R-L3', 'R-L4']);
    for (const chip of chips(v.container)) {
      const r = chip.querySelector('rect')!;
      expect(Number(r.getAttribute('width'))).toBeGreaterThanOrEqual(22);
      expect(Number(r.getAttribute('height'))).toBeGreaterThanOrEqual(14);
      expect(chip.closest('[aria-hidden="true"]')).not.toBeNull();
    }
    fireEvent.click(chips(v.container)[3].querySelector('rect')!);
    expect(v.onSelect).toHaveBeenCalledWith('R-L4');
  });

  it('a work screen, which has no inspection, gets no level chooser and no card', () => {
    const v = draw({ enableHoverFocus: false, destinationHighlight: { locationCode: 'R-L2', tone: 'confirmed' } });
    fireEvent.mouseEnter(box(v.container, 'R').parentElement!);
    settle();
    expect(chips(v.container)).toHaveLength(0);
    expect(v.queryByTestId('isometric-pulse-card')).toBeNull();
  });

  it('a selection whose details live beside the map is still dimmed around, and put away with Escape', () => {
    const v = draw({ selectedLocationCode: 'R', locationPulseByCode: {} });
    expect(box(v.container, 'S').getAttribute('opacity')).toBe('0.4'); // P6-A: contrast alone shows a selection; 0.55 before.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(v.onSelect).toHaveBeenLastCalledWith(null);
  });

  it('Escape in a text field belongs to the field', () => {
    const v = draw({ selectedLocationCode: 'R' });
    const field = document.body.appendChild(document.createElement('input'));
    fireEvent.keyDown(field, { key: 'Escape', bubbles: true });
    expect(v.onSelect).not.toHaveBeenCalled();
    field.remove();
  });
});

it('F2: a faded view of one level leaves the clicks of a nearer, unfaded rack alone', () => {
  const zones = [floor, ...rack('BACK', 4, 4), zone('LOW', 5.2, 5.2)];
  const { container: c } = render(<IsometricCanvas zones={zones} enableHoverFocus selectedLocationCode="BACK-L1" />);
  const reach = c.querySelector('[data-target-reach="BACK"]')!;
  // The shelf itself: the same four points that the selection outline had before P6-A removed it.
  const levelYs = pairs(c.querySelectorAll('[data-rack-level-code="BACK-L1"] > polygon')[3].getAttribute('points')).map(p => p[1]);
  const ys = Array.from(reach.querySelectorAll('polygon')).flatMap(p => pairs(p.getAttribute('points')).map(q => q[1]));
  expect(Math.min(...ys)).toBeGreaterThanOrEqual(Math.min(...levelYs) - 16);
});

it('F3: a name revealed on hover never covers a problem', () => {
  const crowd = Array.from({ length: 36 }, (_, i) => zone(`AISLE-LONG-${100 + i}`, i % 6, Math.floor(i / 6)));
  const problems = Object.fromEntries(crowd.map(z => [z.location_code, 2]));
  const { container: c } = render(<IsometricCanvas zones={crowd} enableHoverFocus problemByLocation={problems} />);
  const hidden = crowd.map(z => z.location_code).find(code => !names(c).includes(code))!;
  fireEvent.mouseEnter(box(c, hidden).parentElement!);
  const order = Array.from(c.querySelectorAll('[data-map-labels] *'));
  const name = order.findIndex(n => n.tagName === 'text' && n.textContent === hidden);
  expect(name).toBeGreaterThan(-1);
  const firstProblem = order.findIndex(n => /open problems? at/.test(n.getAttribute('aria-label') ?? ''));
  expect(name).toBeLessThan(firstProblem);
});

it.each([['R-L4', /^Inspect level 4/], ['R', /^Inspect location R$/]])('F4: a screen reader learns that %s is the destination', (locationCode, name) => {
  const v = render(<IsometricCanvas zones={[floor, ...rack('R', 2, 2)]} enableHoverFocus destinationHighlight={{ locationCode, tone: 'suggested' }} />);
  expect(v.getByRole('button', { name }).getAttribute('aria-description')).toMatch(/destination/i);
  expect(v.container.querySelectorAll('[aria-description]')).toHaveLength(1);
});

describe('V11: the card keeps clear of what matters', () => {
  const W = 1000, H = 600, observer = global.ResizeObserver;
  beforeAll(() => {
    global.ResizeObserver = class { constructor(private readonly report: ResizeObserverCallback) {}
      observe() { this.report([{ contentRect: { width: W, height: H } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
      unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  });
  afterAll(() => { global.ResizeObserver = observer; });
  const zones = [floor, zone('MID', 5, 5, { rack_levels: 4 }), zone('EAST', 8, 2.5, { rack_levels: 4 }), zone('EAST-2', 9, 1.5, { rack_levels: 4 })];
  const screenBox = (c: HTMLElement, code: string) => {
    const [ox, oy] = numbers(c.querySelector('svg > g')!.getAttribute('transform'));
    const all = Array.from(box(c, code).querySelectorAll('polygon')).flatMap(p => pairs(p.getAttribute('points')));
    return { l: Math.min(...all.map(p => p[0])) + ox, r: Math.max(...all.map(p => p[0])) + ox, t: Math.min(...all.map(p => p[1])) + oy, b: Math.max(...all.map(p => p[1])) + oy };
  };
  const overlaps = (c: HTMLElement, code: string) => {
    const s = getComputedStyle(c.querySelector('[data-testid="isometric-pulse-card"]')!), left = parseFloat(s.left), top = parseFloat(s.top), b = screenBox(c, code);
    return left < b.r && left + 228 > b.l && top < b.b && top + 60 > b.t;
  };

  it.each([['standard', false], ['mirrored', true]] as const)('%s view: it covers neither the selection nor a problem beside it', (_n, mirrored) => {
    const { container: c } = render(<IsometricCanvas zones={zones} enableHoverFocus locationPulseByCode={cards(zones)} problemByLocation={{ EAST: 1, 'EAST-2': 1 }} />);
    if (mirrored) mirror(c);
    fireEvent.click(box(c, 'MID'));
    for (const code of ['MID', 'EAST', 'EAST-2']) expect([code, overlaps(c, code)]).toEqual([code, false]);
  });
});

it('V12: on Floor Planning a search adds its result inside a strip of fixed height, never a new row above the map', () => {
  const zones = [floor, zone('BIN-A', 2, 2), zone('BIN-B', 5, 5)];
  const mug = { lasyncro_variant_id: 'v', product_title: 'Blue Mug', variant_title: 'Large', sku: 'MUG', barcode: null, lasyncro_barcode: null, on_hand_quantity: 3, available_quantity: 1, reserved_quantity: 2 };
  const props = { data: { zones, product_barcodes: [] }, gridLocations: zones, gridOccupancy: {}, isLoading: false, isError: false, onRefresh: jest.fn(),
    inventoryInspection: { 'BIN-A': { on_hand_quantity: 3, available_quantity: 1, reserved_quantity: 2, variants: [mug] } } };
  const v = render(<FloorPlanningModuleFT2 {...(props as unknown as React.ComponentProps<typeof FloorPlanningModuleFT2>)} />);
  const strip = v.container.querySelector('[data-map-strip]')!, rows = () => [strip.parentElement!.children.length, v.getByRole('region', { name: 'Floor map' }).children.length];
  const before = rows(), height = getComputedStyle(strip).height;
  expect(height).toMatch(/^\d+px$/);
  fireEvent.change(v.container.querySelector('input')!, { target: { value: 'mug' } });
  expect(strip.contains(v.getByRole('status', { name: 'Product search result' }))).toBe(true);
  expect(rows()).toEqual(before);
  expect(getComputedStyle(strip).height).toBe(height);
});

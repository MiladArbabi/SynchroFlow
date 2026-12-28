/**
 * MAP-01 — operational digital twin: the behaviour the shared map must keep in BOTH projections.
 * Positions are read from the drawn shapes, so "what is in front" and "what a click reaches" are tested as the
 * browser paints them, not as the source orders them.
 */
import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { IsometricCanvas, type WarehouseZone } from '@lasyncro/shared/ui';
import { PhoneTaskVisual } from '../../../../apps/frontend/src/phone/PhoneTaskVisual';

const zone = (location_code: string, x: number | null, y: number | null, over: Partial<WarehouseZone> & { rack_level?: number } = {}): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: null, barcode: null, active: true, children_count: 0,
  position_x: x, position_y: y, width: 1, depth: 1, orientation: 0, rack_levels: 1, zone_type: 'storage',
  last_printed_at: null, warehouse_name: null, ...over } as WarehouseZone);
const level = (host: string, n: number) => zone(`${host}-L${n}`, null, null, { parent_location_code: host, rack_level: n, rack_levels: null });
const floor = (w = 12, d = 12) => zone('FLOOR', 0, 0, { type: 'warehouse', width: w, depth: d, rack_levels: null, zone_type: null });

type Pt = [number, number];
const pointsOf = (p: Element): Pt[] => (p.getAttribute('points') ?? '').trim().split(/\s+/).map(q => q.split(',').map(Number) as Pt);
const inside = ([x, y]: Pt, poly: Pt[]) => poly.reduce((hit, [xi, yi], i) => {
  const [xj, yj] = poly[(i + poly.length - 1) % poly.length];
  return (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi ? !hit : hit;
}, false);
const scene = (c: HTMLElement) => c.querySelector('svg > g')!;
const box = (c: HTMLElement, code: string) => (c.querySelector(`[data-location-code="${code}"]`)
  ?? Array.from(c.querySelectorAll('text')).find(t => t.textContent === code)?.closest('g'))!;
/** The top-most shape a pointer meets at a point: last painted, not transparent to the pointer. */
function hit(c: HTMLElement, at: Pt): Element | undefined {
  return Array.from(scene(c).querySelectorAll('polygon')).filter(p => p.getAttribute('fill') !== 'none'
    && !p.closest('[style*="pointer-events: none"]') && inside(at, pointsOf(p))).pop();
}
const project = (x: number, y: number, z: number, mirrored: boolean, zoom = 0.9): Pt =>
  [(mirrored ? y - x : x - y) * 30 * zoom, ((x + y) * 15 - z * 36) * zoom];
const mirror = (c: HTMLElement) => fireEvent.click(c.querySelector('[title="Switch to mirrored view"]')!);
const texts = (c: HTMLElement) => Array.from(scene(c).querySelectorAll('text'));
const painted = (c: HTMLElement) => Array.from(scene(c).querySelectorAll('*'));
const lastStructure = (c: HTMLElement) => Math.max(...Array.from(c.querySelectorAll('[data-location-code] polygon')).map(p => painted(c).indexOf(p)));
const faded = (c: HTMLElement) => Array.from(c.querySelectorAll('[data-obstructing="true"]')).map(n => n.getAttribute('data-location-code')).sort();

const VIEWS = [['standard', false], ['mirrored', true]] as const;

describe.each(VIEWS)('%s projection: what is in front, and what a click reaches', (_name, mirrored) => {
  const draw = (el: React.ReactElement) => { const r = render(el); if (mirrored) mirror(r.container); return r; };

  it('objects stand on the floor: a click on a bench selects it, not the floor', () => {
    const onZoneClick = jest.fn();
    const { container } = draw(<IsometricCanvas zones={[zone('PACK-1', 8, 5, { zone_type: 'pack' }), floor()]} onZoneClick={onZoneClick} enableHoverFocus />);
    fireEvent.click(hit(container, project(8.5, 5.5, 0.5, mirrored))!);
    expect(onZoneClick).toHaveBeenCalledWith('PACK-1');
  });

  it('a long rack nearer the viewer is painted over the one behind it, whatever their corners add up to', () => {
    const { container } = draw(<IsometricCanvas zones={[floor(), zone('NEAR', 0, 2, { width: 8, rack_levels: 4 }), zone('FAR', 5, 0, { rack_levels: 4 })]} />);
    const order = painted(container);
    expect(order.indexOf(box(container, 'FAR'))).toBeLessThan(order.indexOf(box(container, 'NEAR')));
  });

  const covered = [floor(), zone('BACK', 4, 4, { rack_levels: 4 }), level('BACK', 1), level('BACK', 4),
    zone('FRONT', 5.2, 5.2, { rack_levels: 4 }), zone('SIDE', 4, 9, { rack_levels: 4 })];

  it('fades only what covers the exact target level, and restores it when the target clears', () => {
    const at = (code: string | null) => <IsometricCanvas zones={covered} enableHoverFocus selectedLocationCode={code} />;
    const { container, rerender } = draw(at(null));
    expect(faded(container)).toEqual([]);
    rerender(at('BACK-L1'));
    expect(faded(container)).toEqual(['FRONT']);
    expect(Number(box(container, 'FRONT').getAttribute('opacity'))).toBeLessThan(0.3);
    expect(box(container, 'BACK').getAttribute('opacity')).toBe('1');
    rerender(at('SIDE'));
    expect(faded(container)).toEqual([]);
    rerender(at(null));
    expect(faded(container)).toEqual([]);
    expect(box(container, 'FRONT').getAttribute('opacity')).toBe('1');
  });

  it('a level that is only partly covered also gets a clear view; an uncovered one changes nothing', () => {
    const zones = [floor(), zone('BACK', 4, 4, { rack_levels: 4 }), level('BACK', 1), level('BACK', 4), zone('FRONT', 5.6, 4.7, { rack_levels: 2 })];
    const { container, rerender } = draw(<IsometricCanvas zones={zones} destinationHighlight={{ locationCode: 'BACK-L1', tone: 'suggested' }} />);
    expect(faded(container)).toEqual(['FRONT']);
    rerender(<IsometricCanvas zones={zones} destinationHighlight={{ locationCode: 'BACK-L4', tone: 'suggested' }} />);
    expect(faded(container)).toEqual([]);
  });

  it('a covered target is reachable by pointer; the faded rack still answers beside it', () => {
    const onZoneClick = jest.fn();
    const { container } = draw(<IsometricCanvas zones={covered} selectedLocationCode="BACK" onZoneClick={onZoneClick} enableHoverFocus />);
    fireEvent.click(hit(container, project(4.5, 5, 0.25, mirrored))!);
    expect(onZoneClick).toHaveBeenLastCalledWith('BACK-L1');
    fireEvent.click(hit(container, project(5.7, 6.2, 0.2, mirrored))!);
    expect(onZoneClick).toHaveBeenLastCalledWith('FRONT');
  });
});

describe('exact level and destination identity', () => {
  const zones = [zone('RACK', 2, 2, { rack_levels: 4 }), level('RACK', 1), level('RACK', 3), zone('FRONT', 3.2, 3.2, { rack_levels: 4 })];
  const filled = (c: HTMLElement, code: string, colour: string) => Array.from(c.querySelectorAll(`[data-rack-level-code="${code}"] polygon`))
    .filter(p => p.getAttribute('fill') === colour && Number(p.getAttribute('fill-opacity')) > 0);

  it('selection fills and outlines that exact level only', () => {
    const { container } = render(<IsometricCanvas zones={zones} selectedLocationCode="RACK-L3" />);
    expect(filled(container, 'RACK-L3', 'var(--accent)').length).toBeGreaterThan(0);
    expect(container.querySelector('[data-rack-level-code="RACK-L3"] polygon[stroke="var(--accent)"]')).not.toBeNull();
    expect(filled(container, 'RACK-L1', 'var(--accent)')).toHaveLength(0);
  });

  it.each([['confirmed', 'var(--good-ink)'], ['suggested', 'var(--accent)'], ['active', 'var(--warning-ink)']] as const)(
    'a %s destination fills that exact level in its own colour', (tone, colour) => {
      const { container } = render(<IsometricCanvas zones={zones} destinationHighlight={{ locationCode: 'RACK-L3', tone }} />);
      expect(filled(container, 'RACK-L3', colour).length).toBeGreaterThan(0);
      expect(filled(container, 'RACK-L1', colour)).toHaveLength(0);
    });

  it('the target is named in full above every structure, once, and the name goes when the target clears', () => {
    const { container, rerender } = render(<IsometricCanvas zones={zones} destinationHighlight={{ locationCode: 'RACK-L3', tone: 'confirmed' }} />);
    const name = texts(container).filter(t => t.textContent === 'RACK-L3');
    expect(name).toHaveLength(1);
    expect(painted(container).indexOf(name[0])).toBeGreaterThan(lastStructure(container));
    rerender(<IsometricCanvas zones={zones} destinationHighlight={null} />);
    expect(texts(container).some(t => t.textContent === 'RACK-L3')).toBe(false);
  });
});

describe('operational truth stays visible and is never invented', () => {
  const rack = [zone('BACK', 4, 4, { rack_levels: 4 }), zone('FRONT', 5.2, 5.2, { rack_levels: 4 })];

  it('a rack that fades for a target keeps its problem badge and status outline at full strength', () => {
    const { container } = render(<IsometricCanvas zones={rack} selectedLocationCode="BACK" operationalStateByLocation={{ FRONT: 'critical' }}
      operationalPresentationByLocation={{ FRONT: { state: 'critical', primaryBadge: { label: '2 problems', count: 2 } } }} />);
    expect(faded(container)).toEqual(['FRONT']);
    const badge = container.querySelector('[aria-label="2 problems at FRONT"]')!;
    expect(badge.closest('[data-obstructing]')).toBeNull();
    const outline = container.querySelector('[data-status-outline="FRONT"]')!;
    expect(outline.getAttribute('stroke')).toBe('var(--critical-ink)');
    expect(outline.closest('[data-obstructing]')).toBeNull();
  });

  it('operator, stow, problem, dock and pack markers are painted above every structure', () => {
    const zones = [zone('PACK-1', 1, 1, { zone_type: 'pack' }), zone('DOCK-1', 1, 4, { zone_type: 'receive' }), zone('STOW-1', 4, 1), zone('OPS-1', 6, 1),
      zone('FRONT', 7.2, 7.2, { rack_levels: 4 })];
    const { container } = render(<IsometricCanvas zones={zones} packQueueCount={7} receiveAtDock={{ 'DOCK-1': 5 }} stowPending={{ 'STOW-1': 9 }}
      problemByLocation={{ 'STOW-1': 3 }} liveActivity={{ 'OPS-1': { operatorCount: 2, hasActivePick: true, status: 'picking' } as never }} />);
    for (const mark of ['7', '5', '9', '! 3', '2 ops']) {
      const text = texts(container).find(t => t.textContent === mark)!;
      expect(painted(container).indexOf(text)).toBeGreaterThan(lastStructure(container));
    }
  });

  it('stock colouring reaches the whole open rack, and unknown stock is not drawn as empty', () => {
    const draw = (props: object) => { const r = render(<IsometricCanvas zones={[rack[0]]} {...props} />); const html = box(r.container, 'BACK').innerHTML; r.unmount(); return html; };
    const plain = draw({}), full = draw({ occupancy: { BACK: { on_hand_quantity: 40 } } }), empty = draw({ occupancy: {} });
    expect((full.match(/--zone-quarantine/g) ?? []).length).toBeGreaterThanOrEqual(5);
    expect(empty).not.toBe(plain);
    expect(draw({ occupancy: {}, knownOccupancyLocationCodes: new Set() })).toBe(plain);
  });

  it('an open rack draws the same structure whatever the stock is: shelves never show or deny inventory', () => {
    const draw = (n: number) => { const r = render(<IsometricCanvas zones={rack} occupancy={{ BACK: { on_hand_quantity: n } }} occupancyPresentation="neutral" />);
      const html = scene(r.container).innerHTML; r.unmount(); return html; };
    expect(draw(0)).toBe(draw(40));
  });

  it('an inactive location keeps its dashed outline, its fade and its name', () => {
    const { container } = render(<IsometricCanvas zones={[zone('OLD', 1, 1, { active: false, rack_levels: 3 })]} />);
    expect(box(container, 'OLD').getAttribute('opacity')).toBe('0.4');
    expect(box(container, 'OLD').querySelector('polygon[stroke-dasharray="3 2"]')).not.toBeNull();
    expect(texts(container).some(t => t.textContent === 'OLD')).toBe(true);
  });
});

describe('labels are sized for the screen and adapt to density', () => {
  const dense = Array.from({ length: 144 }, (_, i) => zone(`A-${i + 10}`, (i % 12) * 1.1, Math.floor(i / 12) * 1.1, { rack_levels: 3 }));
  const problems = Object.fromEntries(dense.filter((_, i) => i % 5 === 0).map(z => [z.location_code, { state: 'critical' as const, primaryBadge: { label: '3 open problems', count: 3 } }]));

  it.each([0.35, 0.6, 0.9, 2.5])('no map text is smaller than 8 px or larger than 16 px at zoom %s', zoom => {
    const { container } = render(<IsometricCanvas zones={dense.slice(0, 6)} autoFit={false} initialZoom={zoom} stowPending={{ 'A-10': 4 }} problemByLocation={{ 'A-12': 2 }}
      stations={[{ id: 'pool', label: 'Order Pool', side: 'inbound', count: 3, rank: 1 }]} selectedLocationCode="A-11" />);
    const sizes = texts(container).map(t => Number(t.getAttribute('font-size')));
    expect(sizes.length).toBeGreaterThan(3);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(8);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(16);
  });

  it('uses the theme typeface; monospace is for location codes only', () => {
    const { container } = render(<IsometricCanvas zones={dense.slice(0, 3)} stowPending={{ 'A-10': 4 }} problemByLocation={{ 'A-11': 2 }}
      stations={[{ id: 'pool', label: 'Order Pool', side: 'inbound', count: 3, rank: 1 }]} />);
    const own = texts(container).filter(t => t.getAttribute('font-family')).map(t => t.textContent);
    expect(own.sort()).toEqual(['A-10', 'A-11', 'A-12']);
  });

  it('a crowded floor drops names that would overlap, never a problem', () => {
    const { container } = render(<IsometricCanvas zones={dense} autoFit={false} initialZoom={0.5} operationalPresentationByLocation={problems} selectedLocationCode="A-75" />);
    const names = texts(container).filter(t => /^A-\d+$/.test(t.textContent ?? '')).map(t => {
      const size = Number(t.getAttribute('font-size')), w = t.textContent!.length * size * 0.5;
      return { x: Number(t.getAttribute('x')), y: Number(t.getAttribute('y')), w, h: size * 0.8 };
    });
    expect(names.length).toBeGreaterThan(10);
    const clash = names.some((a, i) => names.some((b, j) => i < j && Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2));
    expect(clash).toBe(false);
    for (const code of Object.keys(problems)) expect(container.querySelector(`[aria-label="3 open problems at ${code}"]`)).not.toBeNull();
    expect(texts(container).some(t => t.textContent === 'A-75')).toBe(true);
  });

  it('zooming in brings the names back and keeps the selection', () => {
    const { container } = render(<IsometricCanvas zones={dense} autoFit={false} initialZoom={0.4} selectedLocationCode="A-75" />);
    const count = () => texts(container).filter(t => /^A-\d+$/.test(t.textContent ?? '')).length;
    const before = count();
    const plus = Array.from(container.querySelectorAll('button')).find(d => d.textContent === '+')!;
    for (let i = 0; i < 10; i += 1) fireEvent.click(plus);
    expect(count()).toBeGreaterThan(before);
    expect(texts(container).some(t => t.textContent === 'A-75')).toBe(true);
  });
});

describe('phone: the worker sees the target, close up, through the same map', () => {
  const W = 340, H = 220, observer = global.ResizeObserver;
  beforeAll(() => {
    global.ResizeObserver = class { constructor(private readonly report: ResizeObserverCallback) {}
      observe() { this.report([{ contentRect: { width: W, height: H } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
      unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  });
  afterAll(() => { global.ResizeObserver = observer; });
  const zones = [floor(40, 25), zone('A-1', 2, 2, { rack_levels: 3 }), zone('C-12', 36, 21, { rack_levels: 4 }), level('C-12', 2)];

  it.each(['A-1', 'C-12', 'C-12-L2'])('%s is drawn wide enough to recognise, with its full name inside the screen', code => {
    const { container } = render(<PhoneTaskVisual show="location" code={code} zones={zones} accepted={false} />);
    const [ox, oy] = scene(container).getAttribute('transform')!.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number);
    const pts = Array.from(box(container, code.replace(/-L\d$/, '')).querySelectorAll('polygon')).flatMap(pointsOf);
    const xs = pts.map(p => p[0] + ox), ys = pts.map(p => p[1] + oy);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThanOrEqual(60);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0); expect(Math.max(...xs)).toBeLessThanOrEqual(W);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(0); expect(Math.max(...ys)).toBeLessThanOrEqual(H);
    const name = texts(container).find(t => t.textContent === code)!;
    const y = Number(name.getAttribute('y')) + oy, x = Number(name.getAttribute('x')) + ox;
    expect(y).toBeGreaterThan(8); expect(y).toBeLessThan(H - 8);
    expect(x).toBeGreaterThan(20); expect(x).toBeLessThan(W - 20);
  });
});

describe.each(VIEWS)('%s projection: review corrections R1–R3', (_name, mirrored) => {
  const draw = (el: React.ReactElement) => { const r = render(el); if (mirrored) mirror(r.container); return r; };
  const rack = [floor(), zone('BACK', 4, 4, { rack_levels: 4 }), level('BACK', 1), level('BACK', 4)];
  const onSurface = project(4.5, 4.95, 1.6, mirrored), onTopLevel = project(4.5, 5, 1.55, mirrored);
  const front = zone('FRONT', 5.2, 5.2, { rack_levels: 4 });

  it.each([
    ['a marked top level', rack, 'BACK-L4'],
    ['a partly covered rack', [...rack, front], 'BACK'],
    ['a partly covered marked level', [...rack, front], 'BACK-L4'],
  ])('R1: the rack surface answers for the rack, the face for the level: %s', (_case, zones, selected) => {
    const onZoneClick = jest.fn();
    const at = () => draw(<IsometricCanvas zones={zones} selectedLocationCode={selected} onZoneClick={onZoneClick} enableHoverFocus />);
    const surface = at();
    fireEvent.click(hit(surface.container, onSurface)!);
    expect(onZoneClick.mock.calls).toEqual([['BACK']]);
    surface.unmount();
    onZoneClick.mockClear();
    fireEvent.click(hit(at().container, onTopLevel)!);
    expect(onZoneClick.mock.calls).toEqual([['BACK-L4']]);
  });

  const crowd = [floor(), ...Array.from({ length: 36 }, (_, i) => zone(`AISLE-LONG-${100 + i}`, i % 6, Math.floor(i / 6)))];
  const nameOf = (c: HTMLElement, code: string) => texts(c).find(t => t.textContent === code);
  const placeOf = (t: Element) => ['x', 'y', 'font-size'].map(a => t.getAttribute(a));

  it('R2: hovering never moves or resizes a name, and still reveals one that had no room', () => {
    const { container } = draw(<IsometricCanvas zones={crowd} enableHoverFocus />);
    const codes = crowd.slice(1).map(z => z.location_code);
    const shown = codes.filter(c => nameOf(container, c));
    const dropped = codes.filter(c => !nameOf(container, c));
    expect(shown.length).toBeGreaterThan(0);
    expect(dropped.length).toBeGreaterThan(0);
    const moved = shown.filter(code => {
      const before = placeOf(nameOf(container, code)!);
      fireEvent.mouseEnter(nameOf(container, code)!.parentElement!);
      const after = placeOf(nameOf(container, code)!);
      fireEvent.mouseLeave(nameOf(container, code)!.parentElement!);
      return after.join() !== before.join();
    });
    expect(moved).toEqual([]);
    fireEvent.mouseEnter(container.querySelector(`[data-location-code="${dropped[0]}"]`)!);
    expect(nameOf(container, dropped[0])).toBeTruthy();
  });

  it('R3: a location with a named control has no second spoken name; one without keeps its text', () => {
    const spoken = (c: HTMLElement) => texts(c).filter(t => !t.closest('[aria-hidden="true"]')).map(t => t.textContent);
    const view = draw(<IsometricCanvas zones={rack} enableHoverFocus destinationHighlight={{ locationCode: 'BACK-L4', tone: 'suggested' }} />);
    expect(view.getAllByRole('button', { name: 'Inspect location BACK' })).toHaveLength(1);
    expect(view.getAllByRole('button', { name: 'Inspect level 4 · BACK' + '-L4' })).toHaveLength(1);
    expect(spoken(view.container).filter(t => /BACK|^L\d$/.test(t ?? ''))).toEqual([]);
    view.unmount();
    expect(spoken(draw(<IsometricCanvas zones={rack} />).container)).toContain('BACK');
  });
});

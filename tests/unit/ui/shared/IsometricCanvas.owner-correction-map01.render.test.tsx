/** MAP-01 owner acceptance corrections C1–C9: what the owner's own floor shows, not only a prepared one. */
import React from 'react';
import { act, fireEvent, render, within } from '@testing-library/react';
import { IsometricCanvas, type SyntheticStation, type WarehouseZone } from '@lasyncro/shared/ui';

const zone = (location_code: string, x: number | null, y: number | null, over: Partial<WarehouseZone> & { rack_level?: number } = {}): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: null, barcode: null, active: true, children_count: 0,
  position_x: x, position_y: y, width: 1, depth: 1, orientation: 0, rack_levels: 1, zone_type: 'storage',
  last_printed_at: null, warehouse_name: null, ...over } as WarehouseZone);
const level = (host: string, n: number) => zone(`${host}-L${n}`, null, null, { parent_location_code: host, rack_level: n, rack_levels: null });
const floor = zone('FLOOR', 0, 0, { type: 'warehouse', width: 14, depth: 14, rack_levels: null, zone_type: null });
const box = (c: HTMLElement, code: string) => c.querySelector(`[data-location-code="${code}"]`)!;
const names = (c: HTMLElement) => Array.from(c.querySelectorAll('[data-map-labels] text[font-family]')).map(t => t.textContent);
const numbers = (s: string | null) => (s ?? '').match(/-?\d+(\.\d+)?/g)!.map(Number);
const middle = (points: string | null) => { const n = numbers(points), half = n.length / 2; return [0, 1].map(k => n.filter((_, i) => i % 2 === k).reduce((a, b) => a + b, 0) / half); };

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('C1: a station is drawn by its purpose, whatever number of levels it was given', () => {
  it('draws a packing table with the default two levels as a table with a screen', () => {
    const { container: c } = render(<IsometricCanvas zones={[floor, zone('PACK-01', 3, 3, { zone_type: 'pack', rack_levels: 2, width: 2, depth: 1.5 })]} />);
    expect(box(c, 'PACK-01')).toHaveAttribute('data-structure', 'bench');
    expect(box(c, 'PACK-01').querySelectorAll('[data-part="screen"]')).toHaveLength(1);
    expect(box(c, 'PACK-01').querySelector('[data-part="lower-shelf"]')).toBeNull();
  });
  it('keeps every level of a station that has its own location code', () => {
    const onSelect = jest.fn();
    const { container: c } = render(<IsometricCanvas zones={[floor, zone('PACK-01', 3, 3, { zone_type: 'pack', rack_levels: 2 }), level('PACK-01', 1), level('PACK-01', 2)]} onSelect={onSelect} enableHoverFocus />);
    fireEvent.click(c.querySelector('[data-rack-level-code="PACK-01-L1"] polygon')!);
    expect(onSelect).toHaveBeenLastCalledWith('PACK-01-L1');
  });
  it('still draws storage with several levels as a rack', () => {
    const { container: c } = render(<IsometricCanvas zones={[floor, zone('PICK-01', 3, 3, { zone_type: 'pick', rack_levels: 3 })]} />);
    expect(box(c, 'PICK-01')).toHaveAttribute('data-structure', 'rack');
  });
});

describe('C2: goods in and goods out are recognizable without a recorded opening', () => {
  // Both stand in a corner, where the nearest wall is not certain.
  const corner = [zone('IN', 0, 0, { zone_type: 'receive', width: 3, depth: 3 }), zone('OUT', 11, 11, { zone_type: 'ship', width: 3, depth: 3 }), zone('MID', 7, 7)];
  it.each([false, true])('points into the building at Receive and out of it at Ship, and invents no port (mirrored: %s)', (mirrored) => {
    const { container: c } = render(<IsometricCanvas zones={[floor, ...corner]} />);
    if (mirrored) fireEvent.click(c.querySelector('[title="Switch to mirrored view"]')!);
    const inside = middle(box(c, 'MID').querySelector('[data-face="top"]')!.getAttribute('points'));
    for (const [code, way] of [['IN', 'in'], ['OUT', 'out']]) {
      expect(box(c, code).querySelector('[data-dock-port]')).toBeNull();
      const arrow = box(c, code).querySelector('[data-dock-arrow]')!;
      expect(arrow).toHaveAttribute('data-dock-arrow', way);
      const d = numbers(arrow.getAttribute('d')), tip = [d[0], d[1]], tail = middle(d.slice(6, 10).join(' '));
      const away = (p: number[]) => Math.hypot(p[0] - inside[0], p[1] - inside[1]);
      expect(away(tip) < away(tail)).toBe(way === 'in');
    }
  });
  it('draws no port where the merchant recorded that there is none', () => {
    const { container: c } = render(<IsometricCanvas zones={[floor, zone('IN', 0, 5, { zone_type: 'receive', width: 3, depth: 3, dock_face: 'none' }), corner[1]]} />);
    expect(box(c, 'IN').querySelector('[data-dock-port]')).toBeNull();
  });
});

describe('C3: unrelated racks are muted solids, and only what hides a result steps back', () => {
  const racks = [zone('BACK', 3, 3, { rack_levels: 3 }), zone('FRONT', 4, 4, { rack_levels: 4 }), zone('ASIDE', 10, 3, { rack_levels: 3 })];
  it('during a search', () => {
    const { container: c } = render(<IsometricCanvas zones={[floor, ...racks]} searchMatchCodes={new Set(['BACK'])} />);
    expect(box(c, 'FRONT')).toHaveAttribute('data-obstructing', 'true');
    expect(box(c, 'ASIDE')).not.toHaveAttribute('data-obstructing');
    expect(box(c, 'ASIDE').parentElement!.querySelector('[data-dim-backing]')).not.toBeNull();
    expect(box(c, 'FRONT').parentElement!.querySelector('[data-dim-backing]')).toBeNull();
    expect(Number(box(c, 'ASIDE').getAttribute('opacity'))).toBeGreaterThanOrEqual(0.45);
  });
});

describe('C4: equivalent locations are named alike', () => {
  const picks = Array.from({ length: 16 }, (_, i) => zone(`PICK-${String(i + 1).padStart(2, '0')}`, 2 + (i % 4) * 1.1, 1 + Math.floor(i / 4) * 2.2, { zone_type: 'pick', width: 1, depth: 0.5, rack_levels: 3 }));
  it.each([0.42, 0.55, 0.9])('names all sixteen pick racks at zoom %s, in one size', (initialZoom) => {
    const { container: c } = render(<IsometricCanvas zones={[floor, ...picks]} initialZoom={initialZoom} autoFit={false} />);
    expect(names(c).filter(n => n?.startsWith('PICK-')).sort()).toEqual(picks.map(p => p.location_code));
    const sizes = new Set(Array.from(c.querySelectorAll('[data-map-labels] text')).filter(t => t.textContent?.startsWith('PICK-')).map(t => t.getAttribute('font-size')));
    expect(sizes.size).toBe(1);
  });
});

describe('C5: every aisle the page allows can be inspected', () => {
  it('gives each aisle the same hover, keyboard and selection', () => {
    const aisles = [1, 2, 3, 4].map(n => zone(`AISLE-0${n}`, 1, n * 3 - 2, { type: n === 1 ? 'shelf' : 'lane', width: 6, depth: 1.5, rack_levels: null, zone_type: 'pick' }));
    const onSelect = jest.fn();
    const cards = Object.fromEntries(aisles.map(a => [a.location_code, { title: `Card ${a.location_code}`, rows: [{ label: 'Locations', value: '4' }] }]));
    const draw = () => render(<IsometricCanvas zones={[floor, ...aisles]} enableHoverFocus inspectableLocationCodes={new Set(aisles.map(a => a.location_code))} locationPulseByCode={cards} onSelect={onSelect} />);
    for (const { location_code: code } of aisles) {
      const { container: c, getByRole, unmount } = draw();
      const target = getByRole('button', { name: `Inspect location ${code}` });
      fireEvent.mouseEnter(target);
      act(() => { jest.advanceTimersByTime(200); });
      expect(c.querySelector('[data-testid="isometric-pulse-card"]')).toHaveTextContent(`Card ${code}`);
      fireEvent.mouseLeave(target);
      fireEvent.click(box(c, code).querySelector('polygon')!);
      expect(onSelect).toHaveBeenLastCalledWith(code);
      unmount();
    }
  });
});

describe('C6 and C7: hover is a glance, selection is the full record', () => {
  const card = { title: 'BIN-1 · PICK', qualification: 'Verified stock quantities', rows: [{ label: 'On hand', value: '12 units' }, { label: 'Available', value: '9 units' }],
    table: { columns: ['Product', 'On hand', 'Available', 'Reserved'] as const, rows: [
      { label: 'Total', values: [12, 9, 3] as const, summary: true }, { label: 'Camp Mug', values: [12, 9, 3] as const }] } };
  it('shows the totals first and the products as rows of their own', () => {
    const { container: c, getByRole, getByTestId } = render(<IsometricCanvas zones={[floor, zone('BIN-1', 3, 3)]} enableHoverFocus locationPulseByCode={{ 'BIN-1': card }} />);
    fireEvent.click(box(c, 'BIN-1'));
    const totals = getByRole('group', { name: 'Total' });
    for (const [name, value] of [['On hand', '12'], ['Available', '9'], ['Reserved', '3']]) expect(within(totals).getByText(name).parentElement).toHaveTextContent(value);
    const table = within(getByTestId('isometric-pulse-card')).getByRole('table');
    expect(within(table).queryByText('Total')).toBeNull();
    expect(within(table).getByRole('rowheader', { name: 'Camp Mug' })).toBeInTheDocument();
  });
  it('never turns a missing total into zero', () => {
    const { container: c, getByRole } = render(<IsometricCanvas zones={[floor, zone('BIN-1', 3, 3)]} enableHoverFocus
      locationPulseByCode={{ 'BIN-1': { ...card, table: { ...card.table, rows: [{ label: 'Total', values: [null, null, null], summary: true }] } } }} />);
    fireEvent.click(box(c, 'BIN-1'));
    expect(getByRole('group', { name: 'Total' })).toHaveTextContent(/No stock record.*No stock record.*No stock record/);
  });
});

describe('C9: search precision', () => {
  const rack = [zone('R1', 5, 5, { rack_levels: 4 }), level('R1', 1), level('R1', 2)];
  const marks = (c: HTMLElement) => Array.from(c.querySelectorAll('[data-search-match]')).map(m => m.getAttribute('data-search-match')).sort();
  it('marks the parent for parent stock and the exact level for level stock; clearing restores the map', () => {
    const draw = (codes?: string[]) => <IsometricCanvas zones={[floor, ...rack]} enableHoverFocus selectedLocationCode={null} searchMatchCodes={codes && new Set(codes)} />;
    const r = render(draw()), before = r.container.innerHTML;
    r.rerender(draw(['R1'])); expect(marks(r.container)).toEqual(['R1']);
    expect(r.container.querySelector('[data-level-search-match]')).toBeNull();
    r.rerender(draw(['R1-L1', 'R1-L2'])); expect(marks(r.container)).toEqual(['R1-L1', 'R1-L2']);
    expect(r.container.querySelectorAll('[data-level-search-match="true"]')).toHaveLength(2);
    r.rerender(draw()); expect(r.container.innerHTML).toBe(before);
  });
});

describe('C8: the card of an order block covers neither goods in nor the block itself', () => {
  const W = 760, H = 420, observer = global.ResizeObserver;
  beforeAll(() => {
    global.ResizeObserver = class { constructor(private readonly report: ResizeObserverCallback) {}
      observe() { this.report([{ contentRect: { width: W, height: H } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
      unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  });
  afterAll(() => { global.ResizeObserver = observer; });
  it('uses the free floor instead', () => {
    // Goods in stands right beside the block of blocked orders.
    const zones = [floor, zone('IN', 9, 0, { zone_type: 'receive', width: 5, depth: 5 }), zone('PICK-1', 1, 11, { zone_type: 'pick' })];
    const stations: SyntheticStation[] = [{ id: 'blocked', label: 'Blocked', side: 'inbound', count: 3, footprint: { tw: 1.5, td: 0.75 }, deepLink: '/orders/flow' } as SyntheticStation];
    const { container: c, getByTestId } = render(<IsometricCanvas zones={zones} stations={stations} operationalStateByStation={{ blocked: 'critical' }} enableHoverFocus autoFit disablePan
      stationPulseById={{ blocked: { title: 'BLOCKED', rows: [{ label: 'Orders', value: '3' }, { label: 'State', value: 'Needs attention' }] } }} />);
    fireEvent.click(c.querySelector('[data-station="blocked"] polygon')!);
    const card = getComputedStyle(getByTestId('isometric-pulse-card')), left = parseFloat(card.left), top = parseFloat(card.top), width = parseFloat(card.width);
    const [dx, dy] = numbers(c.querySelector('svg > g')!.getAttribute('transform'));
    for (const target of [box(c, 'IN'), c.querySelector('[data-station="blocked"]')!]) {
      const xy = Array.from(target.querySelectorAll('polygon')).flatMap(p => numbers(p.getAttribute('points')));
      const xs = xy.filter((_, i) => i % 2 === 0).map(x => x + dx), ys = xy.filter((_, i) => i % 2 === 1).map(y => y + dy);
      const clear = left >= Math.max(...xs) || left + width <= Math.min(...xs) || top >= Math.max(...ys) || top + 80 <= Math.min(...ys);
      expect(clear).toBe(true);
    }
  });
});

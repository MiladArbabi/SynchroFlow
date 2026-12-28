/** MAP-01 final owner refinement F01–F06: dock direction, inventory states and legend, stock card, exact levels, labels. */
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { IsometricCanvas, type LocationPulse, type WarehouseZone } from '@lasyncro/shared/ui';

const zone = (location_code: string, x: number | null, y: number | null, over: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: null, barcode: null, active: true, children_count: 0,
  position_x: x, position_y: y, width: 1, depth: 1, orientation: 0, rack_levels: 1, zone_type: 'storage',
  last_printed_at: null, warehouse_name: null, ...over } as WarehouseZone);
const level = (host: string, n: number) => zone(`${host}-L${n}`, null, null, { parent_location_code: host, rack_level: n, rack_levels: null });
const floor = zone('FLOOR', 0, 0, { type: 'warehouse', width: 14, depth: 14, rack_levels: null, zone_type: null });
const box = (c: HTMLElement, code: string) => c.querySelector(`[data-location-code="${code}"]`)!;
const names = (c: HTMLElement) => Array.from(c.querySelectorAll('[data-map-labels] text')).map(t => t.textContent);
const camera = (c: HTMLElement) => c.querySelector('svg > g[transform]')!.getAttribute('transform');

const canvas = { w: 900, h: 600 }, RealObserver = global.ResizeObserver;
beforeEach(() => {
  jest.useFakeTimers(); localStorage.clear(); canvas.w = 900; canvas.h = 600;
  global.ResizeObserver = class { constructor(private cb: ResizeObserverCallback) {}
    observe() { this.cb([{ contentRect: { width: canvas.w, height: canvas.h } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
    unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ x: 0, y: 0, left: 0, top: 0, right: canvas.w, bottom: canvas.h, width: canvas.w, height: canvas.h, toJSON: () => '' }));
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); global.ResizeObserver = RealObserver; });

describe('F01: Receive and Ship say which way goods move, whatever opening is recorded', () => {
  it.each([false, true])('keeps the direction and draws no opening where the merchant chose None (mirrored: %s)', (mirrored) => {
    const { container: c } = render(<IsometricCanvas zones={[floor, zone('IN', 6, 0, { zone_type: 'receive', width: 4, depth: 2, dock_face: 'none' }), zone('OUT', 0, 11, { zone_type: 'ship', width: 4, depth: 2, dock_face: 'none' }), zone('MID', 7, 7)]} />);
    if (mirrored) fireEvent.click(c.querySelector('[title="Switch to mirrored view"]')!);
    expect(box(c, 'IN').querySelector('[data-dock-arrow]')).toHaveAttribute('data-dock-arrow', 'in');
    expect(box(c, 'OUT').querySelector('[data-dock-arrow]')).toHaveAttribute('data-dock-arrow', 'out');
    expect(c.querySelector('[data-dock-port]')).toBeNull();
  });
});

const LEGEND = [{ mark: 'action', label: 'Action required' }, { mark: 'progress', label: 'In progress' }, { mark: 'attention', label: 'Needs attention' }] as const;
// The five F02 marks are replaced by VISUAL-SEMANTICS-01: see IsometricCanvas.visual-semantics-map01.
describe('F02: one legend', () => {
  const states = { C: 'action', D: 'progress', E: 'attention' } as const;
  const floorWith = () => [floor, ...['A', 'B', 'C', 'D', 'E', 'UNKNOWN'].map((code, i) => zone(code, 1 + i * 2, 6))];
  it('shows the legend by default, hides it without moving the map, and remembers the choice', () => {
    const view = render(<IsometricCanvas zones={floorWith()} workStateByLocation={states} legend={LEGEND} />), c = view.container, before = camera(c);
    const toggle = screen.getByRole('button', { name: 'Legend' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(screen.getByRole('list', { name: 'Map legend' })).getAllByRole('listitem').map(i => i.textContent)).toEqual(LEGEND.map(l => l.label));
    fireEvent.click(toggle);
    expect(screen.queryByRole('list', { name: 'Map legend' })).toBeNull();
    expect(camera(c)).toBe(before);
    view.unmount();
    render(<IsometricCanvas zones={floorWith()} workStateByLocation={states} legend={LEGEND} />);
    expect(screen.getByRole('button', { name: 'Legend' })).toHaveAttribute('aria-expanded', 'false');
  });
  it('adds no legend to a map that did not ask for one', () => {
    render(<IsometricCanvas zones={floorWith()} />);
    expect(screen.queryByRole('button', { name: 'Legend' })).toBeNull();
  });
});

const stocked = (count: number): LocationPulse => ({ title: 'A-1', rows: [], table: { columns: ['Product', 'On hand', 'Available', 'Reserved'], rows: [
  { label: 'Total', summary: true, values: [count, count, 0] }, ...Array.from({ length: count }, (_, i) => ({ label: `Item ${i + 1}`, variantId: `v${i + 1}`, values: [1, 1, 0] as [number, number, number] }))] } });
const open = (pulse: LocationPulse, over: Partial<React.ComponentProps<typeof IsometricCanvas>> = {}) => {
  const view = render(<IsometricCanvas zones={[floor, zone('A-1', 6, 6)]} enableHoverFocus inspectableLocationCodes={new Set(['A-1'])} locationPulseByCode={{ 'A-1': pulse }} onSelect={jest.fn()} {...over} />);
  fireEvent.keyDown(screen.getByRole('button', { name: 'Inspect location A-1' }), { key: 'Enter' });
  return { ...view, card: screen.getByTestId('isometric-pulse-card') };
};
describe('F03: the stock card shows every product it has room for', () => {
  const products = (card: HTMLElement) => within(card).getAllByRole('rowheader').filter(r => /^Item/.test(r.textContent ?? ''));
  it('lists every product when they fit, without a remainder action', () => {
    const { card } = open(stocked(10), { onViewAllProducts: jest.fn() });
    expect(products(card)).toHaveLength(10);
    expect(within(card).queryByRole('button', { name: /View all products/ })).toBeNull();
  });
  it('shows complete rows, the count and one way to the full list when they do not fit', () => {
    const onViewAllProducts = jest.fn(), { card } = open(stocked(60), { onViewAllProducts }), shown = products(card).length;
    expect(shown).toBeGreaterThan(8); expect(shown).toBeLessThan(60);
    expect(card).toHaveTextContent(`${shown} of 60 products`);
    fireEvent.click(within(card).getByRole('button', { name: /View all products/ }));
    expect(onViewAllProducts).toHaveBeenCalledWith('A-1');
  });
  it('keeps every row reachable by scrolling where there is no full list to open', () => {
    const { card } = open(stocked(60));
    expect(products(card)).toHaveLength(60);
    expect(card.querySelector('[data-card-rows]')).toHaveAttribute('tabindex', '0');
  });
  it('carries no imagery, and a product opens its own inspection', () => {
    const onInspectProduct = jest.fn(), { card } = open({ ...stocked(2), matches: [{ variantId: 'm', title: 'Mug', quantity: '1 on hand · 1 available', critical: false }] }, { onInspectProduct });
    expect(card.querySelector('img')).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'Item 2' }));
    expect(onInspectProduct).toHaveBeenCalledWith('v2');
  });
});

describe('F05: an exact level is not mistaken for its rack', () => {
  it('rings and numbers each matching level, and brackets a rack that holds the stock itself', () => {
    const { container: c } = render(<IsometricCanvas zones={[floor, zone('RACK', 3, 3, { rack_levels: 4 }), ...[1, 2, 3, 4].map(n => level('RACK', n)), zone('PLAIN', 9, 9, { rack_levels: 4 })]}
      enableHoverFocus searchMatchCodes={new Set(['RACK-L2', 'RACK-L4', 'PLAIN'])} />);
    expect(Array.from(c.querySelectorAll('[data-level-ring]')).map(e => e.getAttribute('data-level-ring'))).toEqual(['RACK-L2', 'RACK-L4']);
    expect(Array.from(c.querySelectorAll('[data-level-number]')).map(e => e.textContent).sort()).toEqual(['L2', 'L4']);
    expect(c.querySelector('[data-search-match="PLAIN"] [data-level-ring]')).toBeNull();
    expect(box(c, 'PLAIN').querySelector('[data-rack-level-code]')).toBeNull();
  });
});

describe('F06: names and tags stay readable', () => {
  it('keeps the tag of a location at the top edge inside the map', () => {
    canvas.w = 700; canvas.h = 230;
    const { container: c } = render(<IsometricCanvas zones={[zone('PICK-01', 0, 0, { rack_levels: 3 }), zone('FAR', 9, 9)]} enableHoverFocus autoFit fitPadding={0.94} selectedLocationCode="PICK-01" onSelect={jest.fn()} />);
    act(() => { jest.advanceTimersByTime(500); });
    const y = Number(/translate\([-\d.]+,([-\d.]+)\)/.exec(camera(c)!)![1]);
    const tag = Array.from(c.querySelectorAll('[data-map-labels] rect[rx="6"]'))[0];
    expect(Number(tag.getAttribute('y')) + y).toBeGreaterThanOrEqual(0);
  });
  it('keeps the name of every rack beside a warning', () => {
    const racks = [0, 1, 2, 3].map(i => zone(`PICK-0${i + 1}`, 3 + i * 1.2, 3, { depth: 0.5, rack_levels: 3, zone_type: 'pick' }));
    const alert = { state: 'critical' as const, primaryBadge: { label: 'Phantom stock' }, reason: '', workLines: [], impactLines: [] };
    const { container: c } = render(<IsometricCanvas zones={[floor, ...racks]} operationalStateByLocation={{ 'PICK-02': 'critical', 'PICK-03': 'critical' }} operationalPresentationByLocation={{ 'PICK-02': alert, 'PICK-03': alert }} />);
    expect(names(c)).toEqual(expect.arrayContaining(['PICK-01', 'PICK-02', 'PICK-03', 'PICK-04']));
    expect(c.querySelectorAll('g[role="img"][aria-label^="Phantom stock"]')).toHaveLength(2);
  });
});

/** MAP-01 VISUAL-SEMANTICS-01: what is inside a location says what is recorded, its outline says what needs doing. */
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { IsometricCanvas, type WarehouseZone } from '@lasyncro/shared/ui';

const zone = (location_code: string, x: number | null, y: number | null, over: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: null, barcode: null, active: true, children_count: 0,
  position_x: x, position_y: y, width: 1, depth: 0.6, orientation: 0, rack_levels: 3, zone_type: 'pick',
  last_printed_at: null, warehouse_name: null, ...over } as WarehouseZone);
const level = (host: string, n: number) => zone(`${host}-L${n}`, null, null, { parent_location_code: host, rack_level: n, rack_levels: null });
const floor = zone('FLOOR', 0, 0, { type: 'warehouse', width: 16, depth: 14, rack_levels: null, zone_type: null });
const box = (c: HTMLElement, code: string) => c.querySelector(`[data-location-code="${code}"]`)!;
const attrs = (c: Element, name: string) => Array.from(c.querySelectorAll(`[${name}]`)).map(e => e.getAttribute(name));
const camera = (c: HTMLElement) => c.querySelector('svg > g[transform]')!.getAttribute('transform');
type Props = Partial<React.ComponentProps<typeof IsometricCanvas>>;
const show = (zones: WarehouseZone[], props: Props = {}) => render(<IsometricCanvas zones={[floor, ...zones]} enableHoverFocus {...props} />);

describe('VS01–VS03, VS07: stock is drawn at its exact address', () => {
  it.each([false, true])('one bin for a stocked address, an open shelf for zero, a closed one for unknown and below zero (mirrored: %s)', (mirrored) => {
    const { container: c } = show(['A', 'B', 'C', 'D'].map((code, i) => zone(code, 1 + i * 3, 5)), { stockByLocation: { A: 'stocked', B: 'empty', D: 'below' } });
    if (mirrored) fireEvent.click(c.querySelector('[title="Switch to mirrored view"]')!);
    expect(attrs(c, 'data-stock-bin')).toEqual(['A']);
    expect(Object.fromEntries(['A', 'B', 'C', 'D'].map(code => [code, attrs(box(c, code), 'data-bay')]))).toEqual({ A: ['stocked'], B: ['empty'], C: ['unknown'], D: ['below'] });
    // VC01: the rack itself never changes. Only a shelf whose content is not confirmed is hatched.
    const hatched = (code: string) => box(c, code).querySelectorAll('[data-unconfirmed]').length;
    expect(['B', 'C', 'D'].map(hatched)).toEqual([0, 3, 3]);
  });
  it('VC01: draws the same open rack for every state as in Layout', () => {
    const levels = [1, 2, 3].map(n => level('R', n));
    const shape = (props: Props) => Array.from(box(show([zone('R', 5, 5), ...levels, zone('P', 9, 5), zone('BIN', 5, 9, { rack_levels: 1 })], props).container, 'R').querySelectorAll('[data-rack-level] > polygon:not([data-unconfirmed])')).map(e => e.getAttribute('points'));
    const layout = shape({});
    expect(layout.length).toBeGreaterThan(10);
    for (const state of ['stocked', 'empty', 'below'] as const) expect(shape({ stockByLocation: { 'R-L1': state, 'R-L2': state, 'R-L3': state } })).toEqual(layout);
    expect(shape({ stockByLocation: {} })).toEqual(layout);
  });
  const ends = (e: Element) => e.getAttribute('points')!.trim().split(/\s+/).map(q => q.split(',').map(Number));
  const span = (e: Element, axis: 0 | 1) => { const at = Array.from(e.querySelectorAll('polygon')).flatMap(ends).map(q => q[axis]); return [Math.min(...at), Math.max(...at)]; };
  it.each([false, true])('VC14: one open-front bin for stock, low in a rack that is one address, inside its own footprint and never above it (mirrored: %s)', (mirrored) => {
    const { container: c } = show([zone('PLAIN', 5, 5), zone('NEXT', 6.1, 5), zone('BIN', 9, 9, { rack_levels: 1 })], { stockByLocation: { PLAIN: 'stocked', NEXT: 'stocked', BIN: 'stocked' } });
    if (mirrored) fireEvent.click(c.querySelector('[title="Switch to mirrored view"]')!);
    expect(attrs(c, 'data-stock-bin').sort()).toEqual(['BIN', 'NEXT', 'PLAIN']);
    for (const code of ['PLAIN', 'NEXT', 'BIN']) {
      const bin = c.querySelector(`[data-stock-bin="${code}"]`)!, shelf = bin.closest('[data-bay]')!, side = (name: string) => ends(bin.querySelector(`[data-bin-side="${name}"]`)!).map(q => q[1]);
      // The bottom compartment is the first level drawn.
      expect(shelf).toBe(box(c, code).querySelector('[data-bay]'));
      const own = span(shelf, 0), at = span(bin, 0);
      expect(at[0]).toBeGreaterThan(own[0]); expect(at[1]).toBeLessThan(own[1]);
      expect(span(bin, 1)[0]).toBeGreaterThan(span(shelf, 1)[0]);
      // A closed cardboard carton: a front and a lid, without an open back.
      expect(side('front')).toHaveLength(4);
      expect(side('lid')).toHaveLength(4);
      expect(bin.querySelector('[data-bin-side="back"]')).toBeNull();
      expect(bin.querySelector('text')).toBeNull();
      expect(box(c, code).querySelectorAll('[data-unconfirmed]')).toHaveLength(0);
    }
  });
  it('draws each addressable level by its own record, and a level without a code never as a place of its own', () => {
    const { container: c } = show([zone('R', 3, 3), ...[1, 2, 3].map(n => level('R', n)), zone('PLAIN', 9, 9)], { stockByLocation: { 'R-L1': 'stocked', 'R-L2': 'empty', PLAIN: 'stocked' } });
    expect(attrs(box(c, 'R'), 'data-bay')).toEqual(['stocked', 'empty', 'unknown']);
    expect(attrs(c, 'data-stock-bin').sort()).toEqual(['PLAIN', 'R-L1']);
    expect(attrs(box(c, 'PLAIN'), 'data-bay')).toEqual(['stocked']);
  });
  it.each([false, true])('VC14: stock recorded on a rack with coded levels is a sign on its frame, never a bin on one of the levels (mirrored: %s)', (mirrored) => {
    const levels = [1, 2, 3].map(n => level('R', n));
    for (const stock of [{}, { 'R-L1': 'empty' }, { 'R-L1': 'empty', 'R-L2': 'below', 'R-L3': 'stocked' }] as const) {
      const { container: c } = show([zone('R', 5, 5), ...levels], { stockByLocation: { R: 'stocked', ...stock } });
      if (mirrored) fireEvent.click(c.querySelector('[title="Switch to mirrored view"]')!);
      expect(attrs(c, 'data-stock-bin')).toEqual('R-L3' in stock ? ['R-L3'] : []);
      const sign = c.querySelector('[data-rack-stock="R"]')!;
      expect(sign.closest('[data-rack-level]')).toBeNull();
      expect(box(c, 'R').contains(sign)).toBe(true);
      const own = span(box(c, 'R').querySelector('[data-rack-level="3"]')!, 0), at = span(sign, 0);
      expect(at[0]).toBeGreaterThanOrEqual(own[0]); expect(at[1]).toBeLessThanOrEqual(own[1]);
      cleanup();
    }
    const { container: none } = show([zone('R', 5, 5), ...levels, zone('PLAIN', 9, 9)], { stockByLocation: { R: 'empty', 'R-L1': 'stocked', PLAIN: 'stocked' } });
    expect(none.querySelector('[data-rack-stock]')).toBeNull();
  });
  it.each([false, true])('VC07: names every rack at the same place on its own top shelf (mirrored: %s)', (mirrored) => {
    const { container: c } = show([zone('P-01', 2, 5), zone('P-02', 6, 5), zone('P-03', 10, 5)], { stockByLocation: { 'P-01': 'stocked', 'P-02': 'empty' } });
    if (mirrored) fireEvent.click(c.querySelector('[title="Switch to mirrored view"]')!);
    for (const code of ['P-01', 'P-02', 'P-03']) {
      const ends = box(c, code).querySelector('[data-face="top"]')!.getAttribute('points')!.trim().split(/\s+/).map(q => q.split(',').map(Number));
      const name = Array.from(c.querySelectorAll('[data-map-labels] text')).find(t => t.textContent === code)!;
      for (const [axis, attr] of [[0, 'x'], [1, 'y']] as const) expect(Number(name.getAttribute(attr))).toBeCloseTo(ends.reduce((sum, q) => sum + q[axis], 0) / 4, 0);
    }
  });
  it('VC09: a rack is three uprights and its shelves, without a wall', () => {
    const { container: c } = show([zone('R', 5, 5)]);
    expect(box(c, 'R').querySelector('[data-uprights]')!.getAttribute('d')!.match(/M/g)).toHaveLength(3);
    expect(box(c, 'R').innerHTML).not.toContain('--map-recess');
  });
  it('shows a stocked station with one bin too', () => {
    const { container: c } = show([zone('IN', 2, 2, { zone_type: 'receive', width: 3, depth: 2, rack_levels: 1 })], { stockByLocation: { IN: 'stocked' } });
    expect(attrs(c, 'data-stock-bin')).toEqual(['IN']);
    expect(box(c, 'IN').querySelector('[data-dock-arrow="in"]')).not.toBeNull();
  });
  it('says nothing about stock where it was not given: Layout, and every execution screen', () => {
    const { container: c } = show([zone('A', 3, 3), zone('OFF', 6, 6, { active: false })]);
    expect(c.querySelector('[data-stock-bin],[data-bay]')).toBeNull();
    const off = show([zone('OFF', 6, 6, { active: false })], { stockByLocation: { OFF: 'stocked' } }).container;
    expect(off.querySelector('[data-stock-bin],[data-bay]')).toBeNull();
  });
});

describe('VS04, VS06: work colours the shelf itself, and nothing floats above the map', () => {
  const zones = [zone('A', 2, 6), zone('B', 5, 6), zone('C', 8, 6), zone('D', 11, 6), zone('R', 3, 10), ...[1, 2, 3].map(n => level('R', n))];
  const work = { A: 'action', B: 'progress', C: 'attention', 'R-L2': 'action' } as const;
  const outline = (c: HTMLElement, code: string) => c.querySelector(`[data-work="${code}"]`)!;
  const points = (e: Element) => e.getAttribute('points')!.trim().split(/\s+/);
  it('writes a waiting quantity without a second outline that the legend does not explain', () => {
    const { container: c } = show(zones, { workStateByLocation: work, operationalStateByLocation: { D: 'active' }, operationalPresentationByLocation: { D: { state: 'active', primaryBadge: { label: '4 to stow', count: 4 } } } });
    expect(c.querySelector('[data-map-labels]')).toHaveTextContent('4 to stow');
    expect(c.querySelector('[data-status-outline="D"]')).toBeNull();
    expect(box(c, 'D').querySelector('[stroke="var(--space-azure)"], [stroke="var(--accent)"]')).toBeNull();
  });
  it.each([false, true])('VC16: work of a rack is a mark on the ground around it, work of a level stays on its shelf (mirrored: %s)', (mirrored) => {
    const { container: c } = show([...zones, zone('IN', 11, 10, { zone_type: 'receive', width: 3, depth: 2, rack_levels: 1 })], { workStateByLocation: { ...work, R: 'attention', IN: 'action' } });
    if (mirrored) fireEvent.click(c.querySelector('[title="Switch to mirrored view"]')!);
    expect(attrs(c, 'data-work').sort()).toEqual(['A', 'B', 'C', 'IN', 'R', 'R-L2']);
    for (const mark of Array.from(c.querySelectorAll('[data-work]'))) { expect(mark).not.toHaveAttribute('stroke-dasharray'); expect(mark).not.toHaveAttribute('style', expect.stringContaining('animation')); }
    for (const code of ['A', 'B', 'C', 'R']) {
      const mark = outline(c, code), rack = box(c, code);
      expect(mark).toHaveAttribute('data-work-place', 'ground');
      expect(points(mark)).toHaveLength(4);
      // Drawn before every standing object, so it covers no rack, and nothing of the rack itself is coloured.
      expect(mark.closest('[data-location-code]')).toBeNull();
      expect(mark.compareDocumentPosition(box(c, 'A')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(rack.innerHTML).not.toContain(`data-work="${code}"`);
    }
    expect(outline(c, 'R-L2').closest('[data-rack-level]')).toHaveAttribute('data-rack-level', '2');
    expect(outline(c, 'IN').closest('[data-location-code]')).toBe(box(c, 'IN'));
    for (const attr of ['fill', 'fill-opacity', 'stroke-width']) expect(new Set(['A', 'B', 'C'].map(k => outline(c, k).getAttribute(attr))).size).toBe(3);
    expect(c.querySelector('[data-map-labels] [role="img"]')).toBeNull();
  });
  it('VC16: a rack and its top level both show what they need, and neighbours in a row keep apart', () => {
    const rack = [zone('R', 3, 10), ...[1, 2, 3].map(n => level('R', n))];
    expect(attrs(show(rack, { workStateByLocation: { R: 'attention', 'R-L3': 'progress' } }).container, 'data-work').sort()).toEqual(['R', 'R-L3']);
    cleanup();
    const { container: c } = show([zone('P-1', 2, 5), zone('P-2', 3.1, 5)], { workStateByLocation: { 'P-1': 'action', 'P-2': 'attention' } });
    const [a, b] = ['P-1', 'P-2'].map(code => points(outline(c, code)).map(q => q.split(',').map(Number)));
    // Along the row (x to the right and down on the screen) the first ends before the second begins.
    const along = (q: number[]) => q[0] / 30 + q[1] / 15;
    expect(Math.max(...a.map(along))).toBeLessThanOrEqual(Math.min(...b.map(along)));
  });
  it('VC16: only work that is new pulses, a set number of times, and not with reduced motion', () => {
    const { container: c } = show(zones, { livePulses: true, workStateByLocation: work, newWorkCodes: new Set(['A', 'R-L2']) });
    const pulsing = (e: HTMLElement) => Array.from(e.querySelectorAll('[data-work-new]')).map(m => m.getAttribute('data-work')).sort();
    expect(pulsing(c)).toEqual(['A', 'R-L2']);
    expect((outline(c, 'A') as SVGElement).style.animation).toMatch(/ 2$| 2 /);
    expect(c.querySelector('[repeatCount="indefinite"]')).toBeNull();
    expect((outline(c, 'B') as SVGElement).style.animation).toBe('');
    cleanup();
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })) as unknown as typeof window.matchMedia;
    try { expect(pulsing(show(zones, { livePulses: true, workStateByLocation: work, newWorkCodes: new Set(['A']) }).container)).toEqual([]); } finally { window.matchMedia = original; }
  });
  it('tells stock and work to a screen reader on the location and on the level', () => {
    show(zones, { workStateByLocation: work, stockByLocation: { A: 'stocked', B: 'empty', C: 'below' } });
    expect(screen.getByRole('button', { name: 'Inspect location A' })).toHaveAttribute('aria-description', 'Stock recorded. Action required');
    expect(screen.getByRole('button', { name: 'Inspect location B' })).toHaveAttribute('aria-description', '0 units. In progress');
    expect(screen.getByRole('button', { name: 'Inspect location C' })).toHaveAttribute('aria-description', 'Stock discrepancy, recorded below zero. Needs attention');
    expect(screen.getByRole('button', { name: 'Inspect location D' })).toHaveAttribute('aria-description', 'No stock record');
    expect(screen.getByRole('button', { name: 'Inspect level 2 · R-L2' })).toHaveAttribute('aria-description', 'No stock record. Action required');
  });
  it('VC09, VC11: what stands behind an open rack stays visible, so nothing is drawn over the rack in front', () => {
    const { container: c } = show([zone('BACK', 5, 5), zone('FRONT', 5.2, 5.8, { rack_levels: 6 })], { workStateByLocation: { BACK: 'attention' } });
    expect(c.querySelectorAll('[data-work="BACK"]')).toHaveLength(1);
    expect(c.querySelector('[data-map-labels] [data-work]')).toBeNull();
  });
  it('a search marks its results above the work outlines, without a colour that means work', () => {
    const { container: c } = show(zones, { workStateByLocation: work, stockByLocation: { A: 'stocked', D: 'stocked' }, searchMatchCodes: new Set(['A', 'D']) });
    expect(attrs(c, 'data-search-match').sort()).toEqual(['A', 'D']);
    expect(c.querySelector('[data-search-highlight]')).toBeNull();
    for (const mark of Array.from(c.querySelectorAll('[data-search-match]'))) expect(mark.innerHTML).not.toContain('warning');
    // P6-A C1 supersedes the faded problem: a search fades the shelf and other work, never the red mark.
    expect(Number(outline(c, 'B').parentElement!.getAttribute('opacity'))).toBeLessThan(1);
    expect(outline(c, 'C').parentElement!.getAttribute('opacity')).toBe('1');
    expect(Number(box(c, 'C').getAttribute('opacity'))).toBeLessThan(1);
    expect(box(c, 'A').getAttribute('opacity')).toBe('1');
  });
  // P6-A supersedes the ink edge of VC10: contrast shows the selection. The tag, the missing box and the work are unchanged.
  it('VC10, P6-A: a selection is its name tag and the rest stepping back, without any outline, and leaves the work in place', () => {
    const { container: c } = show(zones, { workStateByLocation: work, selectedLocationCode: 'A', onSelect: jest.fn() });
    expect(c.querySelectorAll('[data-selection], polygon[stroke-dasharray]')).toHaveLength(0);
    expect([box(c, 'A').getAttribute('opacity'), box(c, 'D').getAttribute('opacity')]).toEqual(['1', '0.4']);
    expect(c.querySelector('[data-map-labels]')).toHaveTextContent('A');
    expect(outline(c, 'A')).not.toBeNull();
  });
});

describe('VS05: a legend of work only', () => {
  const all: Props['legend'] = [{ mark: 'action', label: 'Action required' }, { mark: 'progress', label: 'In progress' }, { mark: 'attention', label: 'Needs attention' }];
  it('explains each highlight with the same drawing', () => {
    show([zone('A', 3, 3), zone('B', 6, 3), zone('C', 9, 3)], { legend: all, workStateByLocation: { A: 'action', B: 'progress', C: 'attention' } });
    const items = within(screen.getByRole('list', { name: 'Map legend' })).getAllByRole('listitem');
    expect(items.map(i => i.textContent)).toEqual(['Action required', 'In progress', 'Needs attention']);
    expect(new Set(items.map(i => i.querySelector('svg')!.innerHTML)).size).toBe(3);
  });
  it('VC12: lists only what is on the map now, and disappears when that is nothing', () => {
    show([zone('A', 3, 3)], { legend: all, workStateByLocation: { A: 'attention' } });
    expect(within(screen.getByRole('list', { name: 'Map legend' })).getAllByRole('listitem').map(i => i.textContent)).toEqual(['Needs attention']);
    cleanup(); show([zone('A', 3, 3)], { legend: all, workStateByLocation: {} });
    expect(screen.queryByRole('button', { name: 'Legend' })).toBeNull();
  });
  it('VC18: explains stock with the symbols of the map, and only those that are on it', () => {
    const legend = [{ mark: 'stocked', label: 'Stock recorded' }, { mark: 'empty', label: '0 units' }, { mark: 'unknown', label: 'Stock unconfirmed' }, { mark: 'below', label: 'Stock discrepancy' }] as const;
    const items = () => within(screen.getByRole('list', { name: 'Map legend' })).getAllByRole('listitem');
    const zones = [zone('A', 2, 6), zone('B', 5, 6), zone('C', 8, 6), zone('D', 11, 6)];
    show(zones, { legend, stockByLocation: { A: 'stocked', B: 'empty', C: 'below' } });
    expect(items().map(i => i.textContent)).toEqual(['Stock recorded', '0 units', 'Stock unconfirmed', 'Stock discrepancy']);
    expect(items().map(i => [i.querySelector('[data-stock-bin]') !== null, i.querySelector('[data-unconfirmed]') !== null])).toEqual([[true, false], [false, false], [false, true], [false, true]]);
    fireEvent.click(screen.getByRole('button', { name: 'Legend' }));
    expect(screen.queryByRole('list', { name: 'Map legend' })).toBeNull();
    localStorage.clear(); cleanup();
    show(zones.slice(0, 2), { legend, stockByLocation: { A: 'stocked', B: 'stocked' } });
    expect(items().map(i => i.textContent)).toEqual(['Stock recorded']);
    cleanup(); show(zones, { legend });
    expect(screen.queryByRole('button', { name: 'Legend' })).toBeNull();
  });
});

describe('VS06: blocked orders have no place in the warehouse', () => {
  const blocked = { id: 'blocked', label: 'Blocked', side: 'inbound' as const, rank: 2, count: 3, placement: 'corner' as const };
  const props: Props = { stations: [blocked], operationalPresentationByStation: { blocked: { state: 'critical', primaryBadge: { label: '3 blocked orders' } } }, stationPulseById: { blocked: { title: 'BLOCKED', rows: [{ label: 'Orders', value: '3 blocked orders' }] } } };
  it('is a notice in the corner that opens its inspection, never an object on the floor', () => {
    const onStationSelect = jest.fn(), plain = show([zone('A', 3, 3)]).container, { container: c } = show([zone('A', 3, 3)], { ...props, onStationSelect });
    expect(c.querySelector('[data-station]')).toBeNull();
    expect(camera(c)).toBe(camera(plain));
    fireEvent.click(screen.getByRole('button', { name: '3 blocked orders' }));
    expect(onStationSelect).toHaveBeenCalledWith('blocked');
    expect(screen.getByTestId('isometric-pulse-card')).toHaveTextContent('3 blocked orders');
  });
  it('is absent when nothing is blocked', () => {
    show([zone('A', 3, 3)], { ...props, stations: [{ ...blocked, count: 0 }] });
    expect(screen.queryByRole('button', { name: /blocked/ })).toBeNull();
  });
});

describe('VC15: pick locations are named when it helps', () => {
  // As in the enlarged development layout: small racks close together on a large floor.
  const big = zone('BIG', 0, 0, { type: 'warehouse', width: 22, depth: 20, rack_levels: null, zone_type: null });
  const picks = Array.from({ length: 8 }, (_, i) => zone(`PICK-0${i + 1}`, 0.8 + (i % 4) * 1.1, i < 4 ? 0.7 : 3.3, { depth: 0.5 }));
  const others = [zone('AISLE-01', 0.7, 1.6, { type: 'lane', width: 4.4, rack_levels: null }), zone('STOR-1', 14, 4, { zone_type: 'storage' }), zone('PACK-01', 9, 9, { zone_type: 'pack', width: 2, depth: 1 })];
  const view = (props: Props = {}) => render(<IsometricCanvas zones={[big, ...picks, ...others]} enableHoverFocus {...props} />).container;
  const names = (c: HTMLElement) => Array.from(c.querySelectorAll('[data-map-labels] text')).map(t => t.textContent!).filter(t => /-\d/.test(t)).sort();
  const zoomIn = (c: HTMLElement, times: number) => { for (let i = 0; i < times; i++) fireEvent.click(Array.from(c.querySelectorAll('button')).find(d => d.textContent === '+')!); };
  const rest = ['AISLE-01', 'PACK-01', 'STOR-1'];
  it('leaves them out at warehouse scale and keeps every other name', () => { expect(names(view())).toEqual(rest); });
  it('names the one under the pointer or with the keyboard focus, and the selected one', () => {
    const c = view({ inspectableLocationCodes: new Set(picks.map(p => p.location_code)) });
    fireEvent.mouseEnter(box(c, 'PICK-03'));
    expect(names(c)).toEqual([...rest, 'PICK-03'].sort());
    fireEvent.mouseLeave(box(c, 'PICK-03'));
    expect(names(c)).toEqual(rest);
    fireEvent.focus(screen.getByRole('button', { name: 'Inspect location PICK-06' }));
    expect(names(c)).toEqual([...rest, 'PICK-06'].sort());
    cleanup();
    expect(names(view({ selectedLocationCode: 'PICK-02' }))).toEqual([...rest, 'PICK-02'].sort());
  });
  it('names the results of a search only', () => {
    expect(names(view({ searchMatchCodes: new Set(['PICK-01', 'PICK-07']) })).filter(n => n.startsWith('PICK'))).toEqual(['PICK-01', 'PICK-07']);
  });
  it('names them all once there is room, and never one over another', () => {
    const c = view();
    zoomIn(c, 12);
    expect(names(c).filter(n => n.startsWith('PICK'))).toHaveLength(8);
    const at = Array.from(c.querySelectorAll('[data-map-labels] text')).map(t => ({ x: Number(t.getAttribute('x')), y: Number(t.getAttribute('y')), h: Number(t.getAttribute('font-size')), w: t.textContent!.length * Number(t.getAttribute('font-size')) * 0.61 }));
    at.forEach((a, i) => at.slice(i + 1).forEach(b => expect(Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2).toBe(false)));
  });
  it('leaves execution maps as they were', () => {
    const plain = render(<IsometricCanvas zones={[big, ...picks, ...others]} />).container;
    expect(names(plain).some(n => n.startsWith('PICK'))).toBe(true);
    cleanup();
    // The replacement finder can be inspected too, and has no destination until a location is chosen.
    expect(names(view({ destinationHighlight: null })).some(n => n.startsWith('PICK'))).toBe(true);
    cleanup();
    expect(names(view({ destinationHighlight: { locationCode: 'PICK-04', tone: 'active' } }))).toContain('PICK-04');
  });
});

describe('VC17: names stand in free space on an inspection map', () => {
  const corners = (e: Element) => e.getAttribute('points')!.trim().split(/\s+/).map(p => p.split(',').map(Number));
  const inside = (x: number, y: number, poly: number[][]) => poly.reduce((hit, [ax, ay], i) => {
    const [bx, by] = poly[(i + 1) % poly.length];
    return (ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax ? !hit : hit;
  }, false);
  const nameOf = (c: HTMLElement, code: string) => Array.from(c.querySelectorAll('[data-map-labels] text')).find(t => t.textContent === code);
  /** Neighbours whose top surface, or work mark, lies under the name of `code`. */
  const covered = (c: HTMLElement, code: string) => {
    const text = nameOf(c, code)!, size = Number(text.getAttribute('font-size')), half = (code.length * size * 0.61) / 2, x = Number(text.getAttribute('x')), y = Number(text.getAttribute('y'));
    const under = [...Array.from(c.querySelectorAll('[data-location-code] [data-face="top"]')).filter(e => ![box(c, code), box(c, 'FLOOR')].includes(e.closest('[data-location-code]')!)), ...Array.from(c.querySelectorAll('[data-work-place="ground"]'))];
    return under.filter(e => [-1, -0.5, 0, 0.5, 1].some(u => inside(x + u * half, y, corners(e)))).length;
  };
  const tables = [zone('PACK-01', 4, 4, { zone_type: 'pack', width: 2, depth: 1.4, rack_levels: 1 }), zone('PACK-02', 6.6, 4, { zone_type: 'pack', width: 2, depth: 1.4, rack_levels: 1 }),
    zone('PACK-03', 4, 5.7, { zone_type: 'pack', width: 2, depth: 1.4, rack_levels: 1 }), zone('PACK-04', 6.6, 5.7, { zone_type: 'pack', width: 2, depth: 1.4, rack_levels: 1 })];
  it.each([false, true])('keeps a name off the neighbours and the work marks, or leaves it out (mirrored: %s)', (mirrored) => {
    const { container: c } = show([...tables, zone('S-1', 4, 8), zone('S-2', 5.3, 8)], { workStateByLocation: { 'S-1': 'action', 'S-2': 'attention' } });
    if (mirrored) fireEvent.click(c.querySelector('[title="Switch to mirrored view"]')!);
    const named = tables.map(t => t.location_code).filter(code => nameOf(c, code));
    expect(named.length).toBeGreaterThan(1);
    for (const code of named) expect([code, covered(c, code)]).toEqual([code, 0]);
  });
  it('still names every location that is pointed at, chosen or found', () => {
    const { container: c } = show(tables, { searchMatchCodes: new Set(['PACK-01', 'PACK-04']) });
    for (const code of ['PACK-01', 'PACK-04']) expect(nameOf(c, code)).toBeTruthy();
    cleanup();
    for (const { location_code: code } of tables) {
      const { container } = show(tables, {});
      fireEvent.mouseEnter(box(container, code).parentElement!);
      expect(nameOf(container, code)).toBeTruthy();
      cleanup();
    }
  });
});

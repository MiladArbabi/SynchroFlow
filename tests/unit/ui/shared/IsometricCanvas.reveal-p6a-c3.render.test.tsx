/** MAP-05 P6-A, C3. An exact level is drawn on a rack and on a shelf alike (P6-6), and what a search shows again never moves the camera (P6-4). */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { IsometricCanvas } from '../../../../modules/shared/src/ui';

type Props = React.ComponentProps<typeof IsometricCanvas>;
type Zone = Props['zones'][number];
const zone = (code: string, x: number | null, y: number | null, extra: Record<string, unknown> = {}) => ({
  location_code: code, type: 'bin', parent_location_code: 'FLOOR', barcode: null, active: true, children_count: 0, position_x: x, position_y: y,
  width: 1.5, depth: 1, orientation: 0, rack_levels: 3, rack_level: null, zone_type: 'pick', last_printed_at: null, warehouse_name: 'Main', ...extra,
}) as unknown as Zone;
const floor = zone('FLOOR', 0, 0, { type: 'warehouse', parent_location_code: null, width: 10, depth: 10, rack_levels: null, zone_type: null });
const level = (host: string, n: number, extra = {}) => zone(`${host}-L${n}`, null, null, { parent_location_code: host, rack_level: n, rack_levels: null, ...extra });
const shelf = zone('SHELF', 6, 6, { type: 'shelf' });
const box = (c: HTMLElement, code: string) => c.querySelector(`[data-location-code="${code}"]`);
const slice = (c: HTMLElement, code: string) => c.querySelector(`[data-rack-level-code="${code}"]`);

describe('C3: an exact level is drawn on its parent, whatever kind of storage that is', () => {
  it.each([['bin', zone('HOST', 4, 4)], ['shelf', zone('HOST', 4, 4, { type: 'shelf' })]])('a %s shows each level, and the chosen one by contrast', (_kind, host) => {
    const { container: c } = render(<IsometricCanvas enableHoverFocus selectedLocationCode="HOST-L2" zones={[floor, zone('A', 1, 1), host, level('HOST', 1), level('HOST', 2)]} />);
    expect(slice(c, 'HOST-L2')).toHaveAttribute('data-level-selected', 'true');
    expect(slice(c, 'HOST-L2')).not.toHaveAttribute('opacity');
    expect(slice(c, 'HOST-L1')).toHaveAttribute('opacity', '0.4');
    expect(box(c, 'HOST')).toHaveAttribute('opacity', '1');
    expect(box(c, 'A')).toHaveAttribute('opacity', '0.4');
  });
  it('a level on a shelf answers a press and carries its own red mark', () => {
    const onSelect = jest.fn();
    const { container: c } = render(<IsometricCanvas enableHoverFocus onSelect={onSelect} selectedLocationCode="A" workStateByLocation={{ 'SHELF-L1': 'attention' }} zones={[floor, zone('A', 1, 1), shelf, level('SHELF', 1), level('SHELF', 2)]} />);
    const marks = c.querySelectorAll('[data-work="SHELF-L1"]');
    expect(marks.length).toBeGreaterThan(0);
    for (let at: Element | null = marks[0]; at && at !== c; at = at.parentElement) expect(Number(at.getAttribute('opacity') ?? 1)).toBe(1);
    fireEvent.click(slice(c, 'SHELF-L2')!);
    expect(onSelect).toHaveBeenLastCalledWith('SHELF-L2');
  });
  it('stays with the floor layer, and needs no other', () => {
    const zones = [floor, zone('A', 1, 1), shelf, level('SHELF', 1)];
    const { container: c, rerender } = render(<IsometricCanvas zones={zones} showBins={false} />);
    expect(slice(c, 'SHELF-L1')).toBeInTheDocument();
    expect(box(c, 'A')).toBeNull();
    rerender(<IsometricCanvas zones={zones} showFloor={false} />);
    expect(slice(c, 'SHELF-L1')).toBeNull();
    expect(box(c, 'A')).toBeInTheDocument();
  });
  it('a shelf without a level in use is floor space as before', () => {
    const { container: c } = render(<IsometricCanvas zones={[floor, shelf, level('SHELF', 1, { active: false })]} selectedLocationCode="SHELF-L1" />);
    expect(slice(c, 'SHELF-L1')).toBeNull();
    expect(box(c, 'SHELF')).toHaveAttribute('data-structure', 'area');
  });
});

describe('C3: the camera does not follow what a filter hides or a search shows', () => {
  let observers: { element?: Element; callback: ResizeObserverCallback }[];
  const original = globalThis.ResizeObserver;
  beforeEach(() => {
    observers = [];
    globalThis.ResizeObserver = class { element?: Element; constructor(public callback: ResizeObserverCallback) { observers.push(this); } observe(e: Element) { this.element = e; } unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  });
  afterEach(() => { globalThis.ResizeObserver = original; });
  // TALL stands in the far corner and reaches above the floor, so it decides the fitted view.
  const zones = [floor, zone('A', 7, 7), zone('TALL', 0, 0, { rack_levels: 14 }), level('TALL', 2), zone('SHELF', 0, 8, { type: 'shelf', rack_levels: 12 }), level('SHELF', 2)];
  const station = { id: 'pool', label: 'Pool', side: 'inbound', count: 2, rank: 0 } as NonNullable<Props['stations']>[number];
  const mount = (first: Partial<Props>, layout = zones) => {
    const base = { zones: layout, enableHoverFocus: true, constrainedNavigation: true, autoFit: true, fitPhysicalFloorFirst: true, fitPadding: 0.94, stations: [station], reservedStations: [station] };
    const view = render(<IsometricCanvas {...base} {...first} />), c = view.container;
    act(() => observers.filter(o => o.element?.tagName.toLowerCase() === 'svg').forEach(o => o.callback([{ contentRect: { width: 1000, height: 500 } } as ResizeObserverEntry], {} as ResizeObserver)));
    // Position from the group; zoom from the size of A, which every case keeps in view.
    const camera = () => [c.querySelector('svg[width="100%"] g')!.getAttribute('transform'), box(c, 'A')!.querySelector('polygon')!.getAttribute('points')];
    return { camera, c, show: (next: Partial<Props>) => view.rerender(<IsometricCanvas {...base} {...next} />) };
  };
  const only = (...codes: string[]) => ({ filteredCodes: new Set(codes) });
  const cases: [string, Partial<Props>, Partial<Props>][] = [
    ['a filtered rack', only('FLOOR', 'A'), { ...only('FLOOR', 'A', 'TALL', 'TALL-L2'), selectedLocationCode: 'TALL-L2' }],
    ['a hidden floor layer', { showFloor: false }, { showFloor: true, selectedLocationCode: 'SHELF-L2' }],
  ];
  it.each(cases)('keeps the fitted view when a search shows %s', (_name, hidden, shown) => {
    const { camera, show } = mount(hidden), before = camera();
    show(shown);
    expect(camera()).toEqual(before);
  });
  it.each(cases)('keeps zoom and position chosen by hand when a search shows %s', (_name, hidden, shown) => {
    const { camera, show, c } = mount(hidden), fitted = camera();
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' })); fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    fireEvent.wheel(c.querySelector('svg[width="100%"]')!, { deltaX: 60, deltaY: 30 });
    const before = camera(); expect(before).not.toEqual(fitted);
    show(shown);
    expect(camera()).toEqual(before);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' })); expect(camera()).not.toEqual(before);
    fireEvent.click(screen.getByRole('button', { name: 'Reset view' })); expect(camera()).toEqual(fitted);
  });
  it('keeps the view on a layout without a drawn floor', () => {
    const { camera, show } = mount(only('A'), zones.slice(1)), before = camera();
    show(only('A', 'TALL', 'SHELF'));
    expect(camera()).toEqual(before);
  });
  it('still fits a layout that really changes', () => {
    const { camera, show } = mount({}), before = camera();
    show({ zones: [{ ...floor, width: 20 } as Zone, ...zones.slice(1)] });
    expect(camera()).not.toEqual(before);
  });
});

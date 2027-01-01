/**
 * MAP-05 N1/N4 — the first view is the fitted one from the first frame, so Reset returns exactly to it. The canvas
 * used to draw an unfitted default until its first ResizeObserver report.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { IsometricCanvas, type WarehouseZone } from '@lasyncro/shared/ui';

const zone = (location_code: string, over: Partial<WarehouseZone> = {}): WarehouseZone => ({ location_code, type: 'bin',
  parent_location_code: null, barcode: null, active: true, children_count: 0, position_x: 1, position_y: 1, width: 1, depth: 1,
  orientation: 0, rack_levels: 3, zone_type: 'storage', last_printed_at: null, warehouse_name: null, ...over });
const zones = [zone('ROOT', { type: 'warehouse', position_x: 0, position_y: 0, width: 8, depth: 6, rack_levels: null, zone_type: null }),
  zone('A-1'), zone('B-2', { position_x: 6, position_y: 4 })];
const W = 342, H = 420;

const browserObserver = global.ResizeObserver;
let report: () => void = () => {};
beforeAll(() => {
  global.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) { report = () => callback([{ contentRect: { width: W, height: H } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
    observe() {} unobserve() {} disconnect() {}
  } as unknown as typeof ResizeObserver;
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => W });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => H });
});
afterAll(() => {
  global.ResizeObserver = browserObserver;
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
});

it('draws the fitted view before any size report, and Reset leaves it unchanged', () => {
  const view = render(<IsometricCanvas zones={zones} constrainedNavigation />);
  const camera = () => view.container.querySelector('svg > g')!.getAttribute('transform') + view.container.querySelector('svg > g')!.innerHTML;
  const first = camera();
  fireEvent.click(screen.getByRole('button', { name: 'Reset view' }));
  expect(camera()).toBe(first);
  act(() => report());
  expect(camera()).toBe(first);
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  expect(camera()).not.toBe(first);
  fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
  expect(camera()).toBe(first);
  fireEvent.click(screen.getByRole('button', { name: 'Reset view' }));
  expect(camera()).toBe(first);
});

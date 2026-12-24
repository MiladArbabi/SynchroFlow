/**
 * GH-1392 M3.3a — `minDestinationWidth`: on a small screen a big floor would shrink the highlighted bin to a few pixels.
 * The same map is then centred on that bin at a readable width. Absent, or wide enough already, nothing changes.
 */
import { render } from '@testing-library/react';
import { IsometricCanvas, type WarehouseZone } from '@lasyncro/shared/ui';

const zone = (location_code: string, over: Partial<WarehouseZone> = {}): WarehouseZone => ({ location_code, type: 'bin',
  parent_location_code: null, barcode: null, active: true, children_count: 0, position_x: 1, position_y: 1, width: 1, depth: 1,
  orientation: 0, rack_levels: 3, zone_type: 'storage', last_printed_at: null, warehouse_name: null, ...over });
const floor = (width: number, depth: number, bin: Partial<WarehouseZone> = {}) => [
  zone('ROOT', { type: 'warehouse', position_x: 0, position_y: 0, width, depth, rack_levels: null, zone_type: null }),
  zone('A-1'), zone('C-12', { position_x: width - 3, position_y: depth - 3, ...bin })];
const W = 328, H = 145;

const browserObserver = global.ResizeObserver;
beforeAll(() => {
  global.ResizeObserver = class {
    constructor(private readonly report: ResizeObserverCallback) {}
    observe() { this.report([{ contentRect: { width: W, height: H } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
    unobserve() {} disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterAll(() => { global.ResizeObserver = browserObserver; });

const map = (zones: WarehouseZone[], code: string | null, min?: number) => (
  <IsometricCanvas zones={zones} showLegend={false} showControls={false} disablePan autoFit fitPadding={0.95}
    destinationHighlight={code ? { locationCode: code, tone: 'suggested' } : null} minDestinationWidth={min} />);
/** Where a bin is on the screen, from its drawn shape. */
function onScreen(container: HTMLElement, code: string) {
  const group = Array.from(container.querySelectorAll('text')).find(t => t.textContent === code)!.closest('g')!;
  const [ox, oy] = container.querySelector('svg > g')!.getAttribute('transform')!.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number);
  const points = Array.from(group.querySelectorAll('polygon')).flatMap(p => p.getAttribute('points')!.trim().split(/\s+/).map(q => q.split(',').map(Number)));
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  return { width: Math.max(...xs) - Math.min(...xs), x: (Math.max(...xs) + Math.min(...xs)) / 2 + ox, y: (Math.max(...ys) + Math.min(...ys)) / 2 + oy };
}

it('without it, and when the bin is wide enough, the map is exactly the same', () => {
  const { container, rerender } = render(map(floor(40, 25), 'C-12'));
  const before = container.innerHTML;
  expect(onScreen(container, 'A-1').width).toBeLessThan(24);
  rerender(map(floor(40, 25), 'C-12', 1));
  expect(container.innerHTML).toBe(before);
  rerender(map(floor(40, 25), null, 24));
  const none = container.innerHTML;
  rerender(map(floor(40, 25), null));
  expect(container.innerHTML).toBe(none);
});

it('a bin too small to see is centred at the asked width, and follows the next bin', () => {
  const { container, rerender } = render(map(floor(40, 25), 'C-12', 24));
  for (const code of ['C-12', 'A-1']) {
    rerender(map(floor(40, 25), code, 24));
    const bin = onScreen(container, code);
    expect(bin.width).toBeGreaterThanOrEqual(23);
    expect(bin.width).toBeLessThan(40);
    expect(bin.x).toBeGreaterThan(W * 0.35); expect(bin.x).toBeLessThan(W * 0.65);
    expect(bin.y).toBeGreaterThan(H * 0.25); expect(bin.y).toBeLessThan(H * 0.75);
  }
});

it('a level of a rack is shown on its rack (A10)', () => {
  const level = zone('C-12-2', { parent_location_code: 'C-12', position_x: null, position_y: null, rack_level: 2, rack_levels: null });
  const { container } = render(map([...floor(40, 25), level], 'C-12-2', 24));
  expect(onScreen(container, 'C-12').width).toBeGreaterThanOrEqual(23);
});

it('a bin that is not on the map leaves the whole floor in view', () => {
  const { container, rerender } = render(map(floor(40, 25), 'GONE'));
  const before = container.innerHTML;
  rerender(map(floor(40, 25), 'GONE', 24));
  expect(container.innerHTML).toBe(before);
});

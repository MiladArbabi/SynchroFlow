// MAP-02 Package 5 — constrained navigation of the isometric Floor Planning map.
// Contract: overview-isometric-map-decision-contract.md, "MAP-02 Package 5", N1 to N4.
// Mounted through the module, because the other maps share the canvas and keep their own framing.
// Tests named "protects" guard behaviour that exists today; all others describe what is missing.
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { WarehouseZone } from '@lasyncro/shared/ui';
import FloorPlanningModuleFT2 from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';

jest.mock('jsbarcode', () => ({ __esModule: true, default: jest.fn() }));

const CANVAS = { w: 1000, h: 600 };
const zone = (location_code: string, extra: Partial<WarehouseZone>): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: 'ROOT', barcode: null, active: true, children_count: 0, position_x: 1, position_y: 1,
  width: 2, depth: 1, orientation: 0, rack_levels: 3, zone_type: 'pick', last_printed_at: null, warehouse_name: null, ...extra } as WarehouseZone);
/** Sizes in metres: a stockroom, an ordinary warehouse, a long hall and a large hall. */
const FLOORS: [string, number, number][] = [['stockroom', 6, 5], ['warehouse', 22, 20], ['long hall', 80, 12], ['large hall', 120, 80]];

let observers: { element?: Element; callback: ResizeObserverCallback }[];
let originalObserver: typeof ResizeObserver;
beforeEach(() => {
  observers = [];
  jest.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
    width: CANVAS.w, height: CANVAS.h, left: 0, top: 0, right: CANVAS.w, bottom: CANVAS.h, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect);
  originalObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    element?: Element;
    constructor(public callback: ResizeObserverCallback) { observers.push(this); }
    observe(element: Element) { this.element = element; }
    unobserve() {}
    disconnect() { this.element = undefined; }
  } as unknown as typeof ResizeObserver;
});
afterEach(() => { globalThis.ResizeObserver = originalObserver; jest.restoreAllMocks(); });

function show(width: number, depth: number) {
  const zones = [zone('ROOT', { type: 'warehouse', parent_location_code: null, zone_type: null, rack_levels: null, position_x: 0, position_y: 0, width, depth }), zone('PICK-01', {})];
  const { container } = render(<FloorPlanningModuleFT2 {...({ data: { zones, product_barcodes: [] }, gridLocations: zones, gridOccupancy: {},
    isLoading: false, isError: false, onRefresh: jest.fn() } as unknown as React.ComponentProps<typeof FloorPlanningModuleFT2>)} />);
  act(() => observers.filter(o => o.element?.tagName.toLowerCase() === 'svg').forEach(o =>
    o.callback([{ contentRect: { width: CANVAS.w, height: CANVAS.h } } as ResizeObserverEntry], {} as ResizeObserver)));
  const svg = container.querySelector('svg[width="100%"]') as SVGSVGElement;
  /** Where the floor stands on the canvas, in pixels. */
  const floor = () => {
    const [tx, ty] = svg.querySelector('g')!.getAttribute('transform')!.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number);
    const points = svg.querySelector('polygon')!.getAttribute('points')!.trim().split(/\s+/).map(p => p.split(',').map(Number));
    const xs = points.map(p => p[0] + tx), ys = points.map(p => p[1] + ty);
    const box = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
    return { ...box, span: box.right - box.left, height: box.bottom - box.top };
  };
  const drag = (dx: number, dy: number) => {
    fireEvent.mouseDown(svg, { clientX: 500, clientY: 300 });
    fireEvent.mouseMove(window, { clientX: 500 + dx, clientY: 300 + dy });
    fireEvent.mouseUp(window);
  };
  return { container, svg, floor, drag };
}
const click = (label: '+' | '−' | 'Reset', times = 1) => { for (let i = 0; i < times; i++) fireEvent.click(screen.getByText(label, { exact: true })); };
const FAR = 100000;
const DIRECTIONS = [[FAR, 0], [-FAR, 0], [0, FAR], [0, -FAR]] as const;

describe('N1 the first view', () => {
  // The largest zoom is reached on a stockroom, so filling the canvas is required from an ordinary warehouse upward.
  it.each(FLOORS.slice(1))('shows a %s (%s by %s m) as large as the canvas allows', (_name, width, depth) => {
    const { floor } = show(width, depth);
    expect(Math.max(floor().span / CANVAS.w, floor().height / CANVAS.h)).toBeGreaterThanOrEqual(0.88);
  });

  it.each(FLOORS)('protects: a %s (%s by %s m) is whole and centred from side to side', (_name, width, depth) => {
    const view = show(width, depth).floor();
    expect(Math.min(view.left, view.top)).toBeGreaterThanOrEqual(-0.01);
    expect(view.right).toBeLessThanOrEqual(CANVAS.w + 0.01);
    expect(view.bottom).toBeLessThanOrEqual(CANVAS.h + 0.01);
    expect(Math.abs(view.left - (CANVAS.w - view.right))).toBeLessThan(CANVAS.w * 0.02);
  });
});

describe('N2 bounded panning', () => {
  it.each(FLOORS)('in the first view of a %s (%s by %s m) the floor stays whole, however far it is dragged', (_name, width, depth) => {
    const { floor, drag } = show(width, depth);
    for (const [dx, dy] of DIRECTIONS) {
      drag(dx, dy);
      expect(Math.min(floor().left, floor().top)).toBeGreaterThanOrEqual(-0.01);
      expect(floor().right).toBeLessThanOrEqual(CANVAS.w + 0.01);
      expect(floor().bottom).toBeLessThanOrEqual(CANVAS.h + 0.01);
    }
  });

  it.each(['drag', 'wheel'] as const)('closer in, the middle of the canvas always shows floor area (%s)', (gesture) => {
    const { svg, floor, drag } = show(22, 20);
    click('+', 6);
    for (const [dx, dy] of DIRECTIONS) {
      if (gesture === 'drag') drag(dx, dy); else fireEvent.wheel(svg, { deltaX: -dx, deltaY: -dy });
      const view = floor();
      expect(view.left).toBeLessThanOrEqual(CANVAS.w / 2 + 0.01); expect(view.right).toBeGreaterThanOrEqual(CANVAS.w / 2 - 0.01);
      expect(view.top).toBeLessThanOrEqual(CANVAS.h / 2 + 0.01); expect(view.bottom).toBeGreaterThanOrEqual(CANVAS.h / 2 - 0.01);
    }
  });

  it('closer in, the middle of the canvas stays on the floor itself, not only inside its bounding box', () => {
    const { svg, drag } = show(22, 20);
    click('+', 6);
    for (const [dx, dy] of [...DIRECTIONS, [FAR, FAR], [-FAR, FAR]] as const) {
      drag(dx, dy);
      const [tx, ty] = svg.querySelector('g')!.getAttribute('transform')!.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number);
      const corners = svg.querySelector('polygon')!.getAttribute('points')!.trim().split(/\s+/).map(p => p.split(',').map(Number)).map(([x, y]) => [x + tx, y + ty]);
      const sides = corners.map(([x, y], i) => { const [nx, ny] = corners[(i + 1) % corners.length]; return ((nx - x) * (CANVAS.h / 2 - y) - (ny - y) * (CANVAS.w / 2 - x)) / Math.hypot(nx - x, ny - y); });
      expect(Math.min(...sides) >= -0.5 || Math.max(...sides) <= 0.5).toBe(true);
    }
  });

  it('protects: closer in, the map still moves by exactly the dragged distance', () => {
    const { floor, drag } = show(22, 20);
    click('+', 4);
    const before = floor();
    drag(60, -40);
    expect(floor().left).toBeCloseTo(before.left + 60, 3);
    expect(floor().top).toBeCloseTo(before.top - 40, 3);
  });
});

describe('N3 meaningful zoom', () => {
  it.each(FLOORS)('zooming out of a %s (%s by %s m) ends at the first view', (_name, width, depth) => {
    const { floor } = show(width, depth);
    const first = floor().span;
    click('−', 5);
    expect(floor().span).toBeCloseTo(first, 1);
    click('+', 2); click('−', 20);
    expect(floor().span).toBeCloseTo(first, 1);
  });

  it.each(FLOORS.slice(1))('one step feels the same on a %s (%s by %s m): at most one and a half times closer', (_name, width, depth) => {
    const { floor } = show(width, depth);
    const before = floor().span;
    click('+');
    expect(floor().span / before).toBeGreaterThan(1.05);
    expect(floor().span / before).toBeLessThanOrEqual(1.5);
  });

  it.each(FLOORS)('protects: the closest view of a %s (%s by %s m) shows a two-metre rack at a readable size, and no closer', (_name, width, depth) => {
    const { floor } = show(width, depth);
    click('+', 60);
    const rack = (floor().span / (width + depth)) * 3; // a rack of 2 by 1 m spans three of the floor's width + depth
    expect(rack).toBeGreaterThanOrEqual(120);
    expect(rack).toBeLessThanOrEqual(CANVAS.w / 2);
  });
});

describe('N4 reset to the first view', () => {
  it.each(FLOORS)('protects: Reset returns exactly to the first view of a %s (%s by %s m)', (_name, width, depth) => {
    const { floor, drag } = show(width, depth);
    const first = floor();
    click('+', 3); drag(230, -170); click('Reset');
    const after = floor();
    for (const key of ['left', 'right', 'top', 'bottom'] as const) expect(after[key]).toBeCloseTo(first[key], 3);
  });

  it.each(['+', '−', 'Reset'])('the control "%s" works by keyboard and has a name', (label) => {
    show(22, 20);
    const control = screen.getByText(label, { exact: true }).closest('button, [role="button"]') as HTMLElement | null;
    expect(control).not.toBeNull();
    expect(control!.tabIndex).toBe(0);
    expect(control).toHaveAccessibleName(/zoom in|zoom out|reset/i);
  });

  it('protects 04.2: selecting a location leaves the camera still, also after moving the map', () => {
    const { container, floor, drag } = show(22, 20);
    click('+', 3); drag(40, 30);
    const before = floor();
    fireEvent.click(container.querySelector('[data-location-code="PICK-01"] polygon')!);
    expect(floor()).toEqual(before);
  });
});

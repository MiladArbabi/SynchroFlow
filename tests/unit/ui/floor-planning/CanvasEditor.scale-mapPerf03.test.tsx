// MAP-PERF-03: the 2D editor stays responsive on a large floor. These count work, not time, so they hold on any machine:
// names and addresses cost about the same per location at 120 and 500, and a gesture redraws only what it changes.
import { Profiler } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { WarehouseZone } from '../../../../modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2';
import { CanvasEditor } from '../../../../modules/floor-planning/src/ui/components/CanvasEditor';
import { planNames } from '../../../../modules/floor-planning/src/ui/components/PlanShapes';
import { floorPlanningHoverPulses } from '../../../../modules/floor-planning/src/ui/pages/floorPlanningStockPulses';

let mockDrawn: string[] = [];
jest.mock('../../../../modules/floor-planning/src/ui/components/PlanShapes', () => {
  const actual = jest.requireActual('../../../../modules/floor-planning/src/ui/components/PlanShapes');
  return { ...actual, PlanShape: (props: { zone: { location_code?: string }; flow?: string }) => {
    // On the plan a shape knows the direction of goods; the small samples in the legend and the palette do not.
    if (props.zone.location_code && props.flow) mockDrawn.push(props.zone.location_code);
    return actual.PlanShape(props);
  } };
});

const zone = (code: string, x: number, y: number, extra: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code: code, type: 'bin', parent_location_code: 'ROOT', barcode: null, active: true, children_count: 0,
  position_x: x, position_y: y, width: 1.5, depth: 0.9, orientation: 0, rack_levels: 4, zone_type: 'pick',
  last_printed_at: null, warehouse_name: null, ...extra,
});
/** The generated floor of MAP-PERF-02 and MAP-PERF-03. */
function floor(count: number): WarehouseZone[] {
  const columns = Math.ceil(Math.sqrt(count * 1.5));
  return [
    zone('ROOT', 0, 0, { type: 'warehouse', parent_location_code: null, zone_type: null, rack_levels: null, width: columns * 2 + 2, depth: Math.ceil(count / columns) * 2.4 + 2 }),
    ...Array.from({ length: count }, (_, i) => zone(`PICK-${String(i + 1).padStart(2, '0')}`, 1 + (i % columns) * 2, Number((1 + Math.floor(i / columns) * 2.4).toFixed(1)))),
  ];
}
/** 500 / 120 is 4.2; comparing every location with every other one gives about 17. */
const NEAR_LINEAR = 6;

beforeEach(() => {
  mockDrawn = [];
  jest.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 1200, height: 800, top: 0, right: 1200, bottom: 800, left: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
});
afterEach(() => { jest.restoreAllMocks(); });

describe('work per location does not grow with the floor', () => {
  it('places the names of 500 racks with about the same work per rack as 120', () => {
    const reads = (count: number) => {
      let total = 0;
      const items = floor(count).slice(1).map(item => {
        const at = { x: Number(item.position_x) * 25, y: Number(item.position_y) * 25, w: 37.5, h: 22.5 };
        return { zone: item, flow: 'south' as const, rect: { get x() { total += 1; return at.x; }, y: at.y, w: at.w, h: at.h } };
      });
      const names = planNames({ items, floor: { x: 0, y: 0, w: 5000, h: 5000 }, metre: 25, selected: new Set(), tagAbove: () => true });
      expect(names.size).toBeGreaterThan(0);
      return total;
    };
    expect(reads(500) / reads(120)).toBeLessThan(NEAR_LINEAR);
  });

  it('writes the addresses of 500 locations without reading the whole floor for each', () => {
    const reads = (count: number) => {
      let total = 0;
      const zones = floor(count).map(item => { const code = item.location_code; return Object.defineProperty({ ...item }, 'location_code', { enumerable: true, get: () => { total += 1; return code; } }); });
      const pulses = floorPlanningHoverPulses(zones, {}, { selectedCode: null, query: null });
      expect(pulses['PICK-07']?.title).toBe('PICK-07');
      return total;
    };
    expect(reads(500) / reads(120)).toBeLessThan(NEAR_LINEAR);
  });
});

describe.each([120, 500])('a gesture on a floor of %i racks', (count) => {
  const shape = (code: string) => document.querySelector(`[data-zone-code="${code}"]`) as SVGGElement;
  let commits = 0;
  function start() {
    render(<Profiler id="editor" onRender={() => { commits += 1; }}><CanvasEditor zones={floor(count)} onUpdateZone={jest.fn()} onUpdateZonePositions={jest.fn()} /></Profiler>);
    expect(new Set(mockDrawn).size).toBe(count + 1);
  }
  const reset = () => { commits = 0; mockDrawn = []; };

  it('pans in one render and redraws no location', () => {
    start();
    fireEvent.click(screen.getByRole('button', { name: 'Pan mode' }));
    fireEvent.mouseDown(screen.getByTestId('floor-planning-canvas'), { clientX: 600, clientY: 400 });
    const before = screen.getByTestId('floor-plan-viewport').getAttribute('transform');
    reset();
    fireEvent.mouseMove(window, { clientX: 580, clientY: 390 });
    expect(screen.getByTestId('floor-plan-viewport').getAttribute('transform')).not.toBe(before);
    expect(mockDrawn).toEqual([]);
    expect(commits).toBe(1);
    fireEvent.mouseUp(window);
  });

  it('selects and drags one location and redraws only that one', () => {
    start();
    reset();
    fireEvent.mouseDown(shape('PICK-07'), { clientX: 300, clientY: 100 });
    expect(shape('PICK-07')).toHaveAttribute('aria-pressed', 'true');
    expect(mockDrawn.filter(code => code !== 'PICK-07')).toEqual([]);
    const before = shape('PICK-07').getAttribute('transform');
    reset();
    fireEvent.mouseMove(window, { clientX: 300, clientY: 112 });
    expect(shape('PICK-07').getAttribute('transform')).not.toBe(before);
    // A neighbour may lose or regain the room for its name; the rest of the floor stays as it is.
    expect(new Set(mockDrawn).size).toBeLessThanOrEqual(5);
    fireEvent.mouseUp(window);
  });
});

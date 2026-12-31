// MAP-05 Package 5: access space and work on the shared isometric map (P5-4, P5-5, P5-8 to P5-11, P5-13 to P5-16).
// Shown as Overview shows it (`livePulses`), unless a test says otherwise.
import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { IsometricCanvas, type WarehouseZone } from '@lasyncro/shared/ui';

const zone = (location_code: string, x: number, y: number, over: Partial<WarehouseZone> = {}): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: null, barcode: null, active: true, children_count: 0, position_x: x, position_y: y, width: 2, depth: 1,
  orientation: 0, rack_levels: 3, zone_type: 'pick', last_printed_at: null, warehouse_name: null, ...over } as WarehouseZone);
const floor = zone('FLOOR', 0, 0, { type: 'warehouse', width: 16, depth: 14, rack_levels: null, zone_type: null });
type Props = Partial<React.ComponentProps<typeof IsometricCanvas>>;
const show = (zones: WarehouseZone[], props: Props = {}) => render(<IsometricCanvas zones={[floor, ...zones]} enableHoverFocus contextualNames livePulses {...props} />).container;
const access = (c: Element) => Array.from(c.querySelectorAll('[data-access]'));
const pulses = (c: Element) => Array.from(c.querySelectorAll('[data-edge-pulse]'));
const N = zone('N', 5, 3, { orientation: 180, access_front_m: 1.5 }), S = zone('S', 5, 6, { orientation: 0, access_front_m: 1.5 });
const reduced = (body: () => void) => {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  try { body(); } finally { window.matchMedia = original; }
};

it('R1: a map without access space draws none', () => { expect(access(show([zone('A', 5, 5)]))).toEqual([]); });

it.each([false, true])('R4, R7: facing racks have one neutral, still area between them, under the racks and without clicks (mirrored: %s)', (mirrored) => {
  const c = show([N, S]);
  if (mirrored) fireEvent.click(c.querySelector('[title="Switch to mirrored view"]')!);
  const [area, ...more] = access(c);
  expect(more).toEqual([]);
  expect(area).toHaveAttribute('data-access', 'N S');
  expect(area).not.toHaveAttribute('data-work-state');
  expect(pulses(c)).toEqual([]);
  expect((area as SVGElement).style.pointerEvents).toBe('none');
  expect(area.compareDocumentPosition(c.querySelector('[data-location-code="N"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  // The area reaches exactly from the front foot of one rack to that of the other.
  const y = (e: Element) => (e.getAttribute('d') ?? '').match(/-?[\d.]+/g)!.map(Number).filter((_, i) => i % 2 === 1);
  const outline = y(area.querySelector('[data-access-surface]')!);
  expect(Math.max(...outline) - Math.min(...outline)).toBeGreaterThan(0);
});

it('R11: an inactive rack shows none', () => { expect(access(show([{ ...N, active: false }]))).toEqual([]); });

it('R14: work of a rack with access space is there instead of on the ground, with one pulse; red goes before yellow', () => {
  const c = show([N, S, zone('P', 11, 5)], { workStateByLocation: { N: 'action', S: 'attention', P: 'action' } });
  expect(Array.from(c.querySelectorAll('[data-work-place="ground"]')).map(e => e.getAttribute('data-work'))).toEqual(['P']);
  expect(access(c).map(e => [e.getAttribute('data-access'), e.getAttribute('data-work-state')])).toEqual(expect.arrayContaining([['S', 'attention']]));
  const red = access(c).find(e => e.getAttribute('data-work-state') === 'attention')!;
  expect(red.querySelector('[stroke="var(--critical-ink)"]')).not.toBeNull();
  expect(red.querySelectorAll('[data-edge-pulse]')).toHaveLength(1);
  // The middle is almost clear and the edge is strong.
  expect(Number(red.querySelector('[data-access-surface]')!.getAttribute('fill-opacity'))).toBeLessThanOrEqual(0.06);
});

it('R14: a level keeps its own mark, and the access space of its rack carries the only pulse', () => {
  const c = show([S, zone('S-L2', 0, 0, { position_x: null, position_y: null, parent_location_code: 'S', rack_level: 2, rack_levels: null })], { workStateByLocation: { 'S-L2': 'attention' } });
  expect(c.querySelectorAll('[data-work="S-L2"]')).toHaveLength(1);
  expect(access(c)[0]).toHaveAttribute('data-work-state', 'attention');
  expect(pulses(c)).toHaveLength(1);
});

it('R14: yellow and red pulse at the edge only; work in progress, normal and unknown do not', () => {
  const c = show([zone('A', 2, 3), zone('B', 6, 3), zone('C', 10, 3), zone('D', 2, 8, { zone_type: 'receive', rack_levels: 1 })],
    { workStateByLocation: { A: 'action', B: 'progress', D: 'attention' }, stockByLocation: { C: 'empty' } });
  expect(pulses(c).map(e => e.getAttribute('data-edge-pulse')).sort()).toEqual(['A', 'D']);
  for (const edge of pulses(c)) { expect(edge).toHaveAttribute('fill', 'none'); expect((edge as SVGElement).style.animation).toMatch(/infinite/); }
  for (const mark of Array.from(c.querySelectorAll('[data-work]'))) expect((mark as SVGElement).style.animation).toBe('');
});

it('R14: new work has its own short pulse and not a second one at the same time', () => {
  const c = show([zone('A', 2, 3), S], { workStateByLocation: { A: 'action', S: 'action' }, newWorkCodes: new Set(['A', 'S']) });
  expect(pulses(c)).toEqual([]);
  expect(c.querySelectorAll('[data-work-new]')).toHaveLength(2);
  expect(c.innerHTML).not.toMatch(/@keyframes[^}]*\{\s*50%\s*\{\s*opacity/); // the surface never flashes
});

it('R14: reduced motion stops every pulse and keeps the colours', () => reduced(() => {
  const c = show([zone('A', 2, 3), S], { workStateByLocation: { A: 'action', S: 'attention' } });
  expect(pulses(c)).toEqual([]);
  expect(c.querySelector('[data-work="A"]')).toHaveAttribute('data-work-state', 'action');
  expect(access(c)[0]).toHaveAttribute('data-work-state', 'attention');
}));

describe('P5-13: one line where outlines meet', () => {
  const aisle = zone('AISLE', 4, 4, { type: 'lane', zone_type: null, rack_levels: null, width: 4, depth: 2 });
  const line = (c: Element, code = 'AISLE') => c.querySelector(`[data-location-code="${code}"] [data-face="top"]`)!;
  const quiet = (c: Element) => line(c).getAttribute('data-area-line') === 'quiet';
  const R = zone('R', 5, 4, { parent_location_code: 'AISLE' });

  it('an aisle has a quiet line, and a clear one while it or a location in it is inspected', () => {
    expect(quiet(show([aisle, R]))).toBe(true);
    expect(quiet(show([aisle, R], { selectedLocationCode: 'AISLE', inspectableLocationCodes: new Set(['AISLE', 'R']) }))).toBe(false);
    expect(quiet(show([aisle, R], { selectedLocationCode: 'R' }))).toBe(false);
    expect(quiet(show([aisle, R, zone('Z', 11, 9)], { selectedLocationCode: 'Z' }))).toBe(true);
    const c = show([aisle, R]);
    fireEvent.mouseEnter(c.querySelector('[data-location-code="R"]')!.parentElement!);
    fireEvent.mouseEnter(c.querySelector('[data-location-code="R"]')!);
    expect(quiet(c)).toBe(false);
  });

  it('maps that name every location keep their aisle lines', () => {
    expect(line(show([aisle, R], { contextualNames: false, livePulses: false }))).not.toHaveAttribute('data-area-line');
  });

  it('neutral access space has no second line along its rack or along an aisle', () => {
    const points = (c: Element) => (c.querySelector('[data-access-line]')?.getAttribute('d') ?? '').match(/M/g)?.length ?? 0;
    expect(points(show([S]))).toBe(3); // four sides, without the foot of the rack
    // This aisle is exactly the access space: its own line is enough.
    expect(points(show([S, zone('WALK', 5, 4.5, { type: 'lane', zone_type: null, rack_levels: null, width: 2, depth: 1.5 })]))).toBe(0);
  });
});

describe('P5-14: work behind a rack stays visible', () => {
  const still = (c: Element) => Array.from(c.querySelectorAll('[data-work-fallback]')).map(e => e.getAttribute('data-work-fallback'));
  const behind = zone('H', 5, 6, { orientation: 0, access_front_m: 0.8 }), before = zone('V', 5, 3, { orientation: 180, access_front_m: 1.5 });

  it.each([false, true])('a still line on the rack, only when its access space is hidden (mirrored: %s)', (mirrored) => {
    const c = show([behind, zone('V', 11, 9, { orientation: 180, access_front_m: 1.5 })], { workStateByLocation: { H: 'attention', V: 'action' } });
    if (mirrored) fireEvent.click(c.querySelector('[title="Switch to mirrored view"]')!);
    expect(still(c)).toEqual(['H']);
    const mark = c.querySelector('[data-work-fallback="H"]') as SVGElement;
    expect(mark).toHaveAttribute('stroke', 'var(--critical-ink)');
    expect(mark).toHaveAttribute('fill', 'none');
    expect(mark.style.animation).toBe('');
    expect(mark.style.pointerEvents).toBe('none');
    expect(pulses(c)).toHaveLength(2);
  });

  // No limit to reach: as soon as anything may cover a part of the area, the line is there.
  it.each([
    ['a deep area behind its own rack', [zone('H', 5, 6, { orientation: 0, access_front_m: 1.2 })], ['H']],
    ['the same with more shelves', [zone('H', 5, 6, { orientation: 0, access_front_m: 1.2, rack_levels: 5 })], ['H']],
    ['behind a rack of one shelf', [zone('H', 5, 6, { orientation: 0, access_front_m: 0.8, rack_levels: 1 })], ['H']],
    ['a clear front and a small area behind', [zone('H', 5, 6, { orientation: 180, access_front_m: 1.5, access_rear_m: 0.1 })], ['H']],
    ['only a corner covered by another rack', [zone('H', 5, 3, { orientation: 180, access_front_m: 1.5 }), zone('W', 7.2, 5.6)], ['H']],
    ['the screen of a packing table in front', [zone('H', 5, 3, { orientation: 180, access_front_m: 1.5 }), zone('W', 6, 6.3, { zone_type: 'pack', rack_levels: null })], ['H']],
    ['all of it in sight', [zone('H', 5, 3, { orientation: 180, access_front_m: 1.5 })], []],
    ['all of it in sight: an inactive rack in front is not on the map', [zone('H', 5, 3, { orientation: 180, access_front_m: 1.5 }), zone('W', 5, 5, { active: false })], []],
    ['all of it in sight, in a row of racks', [zone('L', 3, 3), zone('H', 5, 3, { orientation: 180, access_front_m: 1.5 }), zone('W', 7, 3)], []],
    ['all of it in sight, with something far in front', [zone('H', 5, 3, { orientation: 180, access_front_m: 1.5 }), zone('W', 5, 8.5)], []],
  ])('R19: %s', (_name, zones, expected) => {
    for (const mirrored of [false, true]) {
      const { container: c, unmount } = render(<IsometricCanvas zones={[floor, ...zones]} enableHoverFocus contextualNames livePulses
        workStateByLocation={{ H: 'attention' }} stockByLocation={{ H: 'stocked' }} />);
      if (mirrored) fireEvent.click(c.querySelector('[title="Switch to mirrored view"]')!);
      expect([mirrored, still(c)]).toEqual([mirrored, expected]);
      unmount();
    }
  });

  it('R19: a rack whose floor is shared with more urgent work keeps its own colour as a line', () => {
    // Nothing stands in front of either; the two areas share a strip of floor.
    const racks = [zone('N', 5, 3, { orientation: 180, access_front_m: 1.5 }), zone('B', 2.4, 4, { width: 1, depth: 2, orientation: 90, access_front_m: 2.2 })];
    const lines = (N: 'attention' | 'action' | 'progress', B: 'attention' | 'action' | 'progress') => Array.from(show(racks, { workStateByLocation: { N, B } }).querySelectorAll('[data-work-fallback]'))
      .map(e => [e.getAttribute('data-work-fallback'), e.getAttribute('stroke')]);
    expect(lines('action', 'action')).toEqual([]);
    expect(lines('action', 'attention')).toEqual([['N', 'var(--warning-ink)']]);
    expect(lines('attention', 'action')).toEqual([['B', 'var(--warning-ink)']]);
  });

  it('also when the next row hides it; not for neutral racks or racks without access space', () => {
    expect(still(show([before, zone('W', 5, 4.6, { rack_levels: 5 }), zone('Q', 11, 3)], { workStateByLocation: { V: 'action', W: 'action', Q: 'attention' } }))).toEqual(['V']);
    expect(still(show([behind]))).toEqual([]);
  });

  it('not when a level of the rack already shows the work', () => {
    const c = show([behind, zone('H-L2', 0, 0, { position_x: null, position_y: null, parent_location_code: 'H', rack_level: 2, rack_levels: null })], { workStateByLocation: { 'H-L2': 'attention' } });
    expect(still(c)).toEqual([]);
  });
});

it('P5-15: without `livePulses` work keeps its colours and nothing moves', () => {
  const c = show([zone('A', 2, 3), S], { livePulses: undefined, workStateByLocation: { A: 'action', S: 'attention' }, newWorkCodes: new Set(['A']) });
  expect(pulses(c)).toEqual([]);
  expect(c.querySelectorAll('[data-work-new]')).toHaveLength(0);
  expect(c.innerHTML).not.toContain('@keyframes map-edge-pulse');
  expect(c.querySelector('[data-work="A"]')).toHaveAttribute('data-work-state', 'action');
  expect(access(c)[0]).toHaveAttribute('data-work-state', 'attention');
});

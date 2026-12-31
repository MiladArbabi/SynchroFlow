// MAP-05 Package 5: access space of racks. Contract: overview-isometric-map-decision-contract.md, P5-1 to P5-7.
import { accessAreas, accessRegions, accessWarnings, floorOverlap, nearestFreePosition, uncertainAccess } from '../../../modules/shared/src/index';
import { rotateQuarter } from '../../../modules/floor-planning/src/ui/components/precision';

const rack = (location_code: string, position_x: number, position_y: number, extra: object = {}) => ({
  location_code, type: 'bin', zone_type: 'pick', active: true, rack_level: null, position_x, position_y, width: 2, depth: 1,
  orientation: 0, access_front_m: null as number | null, access_rear_m: null as number | null, ...extra });
const floor = { x: 0, y: 0, width: 20, depth: 15 };
const area = (regions: ReturnType<typeof accessRegions>, state?: string) => regions.filter(r => r.state === state)
  .reduce((sum, r) => sum + r.loops.reduce((n, loop) => n + loop.reduce((a, [x, y], i) => { const [p, q] = loop[(i + 1) % loop.length]; return a + (x * q - p * y) / 2; }, 0), 0), 0);

it.each([
  [0, { x: 5, y: 4, w: 2, d: 1 }, { x: 5, y: 6, w: 2, d: 0.5 }],
  [90, { x: 7, y: 5, w: 1, d: 1 }, { x: 4.5, y: 5, w: 0.5, d: 1 }],
  [180, { x: 5, y: 6, w: 2, d: 1 }, { x: 5, y: 4.5, w: 2, d: 0.5 }],
  [270, { x: 4, y: 5, w: 1, d: 1 }, { x: 7, y: 5, w: 0.5, d: 1 }],
])('R4: with the front at %s degrees, front and rear lie on the right sides', (orientation, front, rear) => {
  const areas = accessAreas([rack('R', 5, 5, { orientation, access_front_m: 1, access_rear_m: 0.5 })], floor);
  expect(areas).toEqual([{ code: 'R', side: 'front', rect: front }, { code: 'R', side: 'rear', rect: rear }]);
});

it('R3, R11, R12: nothing without a set size, for inactive or unplaced racks, stations, aisles or shelf positions', () => {
  const set = { access_front_m: 1, access_rear_m: 1 };
  expect(accessAreas([rack('A', 5, 5), rack('B', 5, 5, { ...set, active: false }), rack('C', 5, 5, { ...set, position_x: null }), rack('D', 5, 5, { ...set, zone_type: 'pack' }),
    rack('E', 5, 5, { ...set, type: 'lane' }), rack('F', 5, 5, { ...set, rack_level: 2 })], floor)).toEqual([]);
});

it('text values of the database count as numbers, and the floor cuts access space off', () => {
  expect(accessAreas([rack('R', 5, 0.4, { access_front_m: '1.000', orientation: 0 })], floor)).toEqual([{ code: 'R', side: 'front', rect: { x: 5, y: 0, w: 2, d: 0.4 } }]);
  expect(accessAreas([rack('R', 5, 0, { access_front_m: 1 })], floor)).toEqual([]);
});

it('R7: facing racks share one area; the overlap counts once', () => {
  const areas = accessAreas([rack('N', 5, 2, { orientation: 180, access_front_m: 1.5 }), rack('S', 5, 5, { orientation: 0, access_front_m: 1.5 })], floor);
  const regions = accessRegions(areas);
  expect(regions).toHaveLength(1);
  expect(regions[0].loops).toHaveLength(1);
  expect(regions[0].loops[0]).toHaveLength(4);
  expect(area(regions)).toBeCloseTo(4, 6); // 2 m wide, 2 m between them
});

it('R14: in a shared area an open problem goes before waiting work, and no part is covered twice', () => {
  const areas = accessAreas([rack('N', 5, 2, { orientation: 180, access_front_m: 1.5 }), rack('S', 6, 5, { orientation: 0, access_front_m: 1.5 })], floor);
  const regions = accessRegions(areas, code => ({ N: 'action', S: 'attention' } as const)[code]);
  expect(area(regions, 'attention')).toBeCloseTo(3, 6);
  expect(area(regions, 'action')).toBeCloseTo(3 - 1, 6); // 1 m wide, 1 m deep is shared
  expect(area(accessRegions(areas))).toBeCloseTo(5, 6);
  expect(regions.map(r => r.codes)).toEqual([['S'], ['N']]);
});

it('R8: warns with what is in the way and how much is free, also at the edge of the floor', () => {
  const r = rack('R', 5, 5, { orientation: 180, access_front_m: 1.2, access_rear_m: 6 });
  const aisle = rack('AISLE', 4, 6, { type: 'lane', width: 6 }), off = rack('OFF', 5, 6.1, { active: false }), level = rack('L', 5, 6.1, { rack_level: 1 });
  expect(accessWarnings(r, [r, rack('B', 6, 6.8), aisle, off, level], floor)).toEqual([
    { side: 'front', wanted: 1.2, free: 0.8, blockedBy: ['B'], edge: false },
    { side: 'rear', wanted: 6, free: 5, blockedBy: [], edge: true },
  ]);
  expect(accessWarnings(rack('R', 5, 5), [rack('B', 5, 6)], floor)).toEqual([]);
  expect(accessWarnings({ ...r, access_front_m: 0.8, access_rear_m: null }, [rack('B', 6, 6.8)], floor)).toEqual([]);
  // A neighbour in the same row, or one that only touches the corner, is not in the way.
  expect(accessWarnings({ ...r, access_rear_m: null }, [rack('B', 7, 6.2), rack('C', 7, 5)], floor)).toEqual([]);
});

it('R8, C2: the tolerance for placing locations does not hide what stands in access space', () => {
  const r = rack('R', 5, 5, { orientation: 180, access_front_m: 1.2 });
  const beside = (x: number, y = 5.5) => accessWarnings(r, [r, rack('B', x, y)], floor);
  // 30 mm and 1 mm into the area, at either end. Placement calls the first one free, a warning does not.
  expect(floorOverlap({ x: 5, y: 5, w: 2, d: 1 }, { x: 6.97, y: 5.5, w: 2, d: 1 })).toBe(0);
  for (const x of [6.97, 6.999, 3.03, 3.001]) expect(beside(x)).toEqual([{ side: 'front', wanted: 1.2, free: 0, blockedBy: ['B'], edge: false }]);
  expect(beside(6.97, 6.5)).toEqual([{ side: 'front', wanted: 1.2, free: 0.5, blockedBy: ['B'], edge: false }]);
  // Touching is free, also when the sizes do not add up exactly in the computer.
  for (const x of [7, 3]) expect(beside(x)).toEqual([]);
  const third = rack('T', 0.1 + 0.2, 5, { orientation: 180, access_front_m: 1.2, width: 0.3 });
  expect(accessWarnings(third, [third, rack('B', 0.6, 5.5)], floor)).toEqual([]);
  // The other direction: 1 mm too close is too close, and a neighbour in the row that ends level with the rack is not in the way.
  expect(accessWarnings(r, [r, rack('B', 5, 7.199)], floor)).toMatchObject([{ free: 1.199 }]);
  expect(accessWarnings(r, [r, rack('B', 5, 7.2), rack('C', 6.97, 5)], floor)).toEqual([]);
  const east = rack('E', 5, 5, { orientation: 90, access_front_m: 1 });
  expect(accessWarnings(east, [east, rack('B', 7.4, 5.97)], floor)).toMatchObject([{ side: 'front', free: 0.4, blockedBy: ['B'] }]);
});

it('R19: uncertain as soon as anything may cover a part of the area, or more urgent work has a part of its floor', () => {
  const area = (code: string, x: number, y: number, w = 2, d = 1) => ({ code, side: 'front' as const, rect: { x, y, w, d } });
  const object = (x: number, y: number, w: number, d: number, height: number) => ({ rect: { x, y, w, d }, height });
  const uncertain = (areas: Parameters<typeof uncertainAccess>[0], standing: Parameters<typeof uncertainAccess>[1], states = {}) =>
    [...uncertainAccess(areas, standing, 1.2, code => (states as Record<string, 'attention' | 'action' | 'progress'>)[code])].sort();
  const a = area('A', 2, 2);
  expect(uncertain([a], [], { A: 'action' })).toEqual([]);
  expect(uncertain([a], [object(3, 4, 2, 1, 1)], { A: 'action' })).toEqual(['A']); // its top is drawn over the area
  expect(uncertain([a], [object(3, 4, 2, 1, 0.5)], { A: 'action' })).toEqual([]); // too low
  expect(uncertain([a], [object(2, 1, 2, 1, 2), object(4, 2, 2, 1, 0.0001)], { A: 'action' })).toEqual([]); // behind it and touching; beside it and touching
  expect(uncertain([a], [object(3, 4, 2, 1, 1)])).toEqual([]); // no work
  // Shared floor: only the less urgent one, and only when they share floor.
  const b = area('B', 3, 2.5);
  expect(uncertain([a, b], [], { A: 'action', B: 'attention' })).toEqual(['A']);
  expect(uncertain([a, b], [], { A: 'progress', B: 'action' })).toEqual(['A']);
  expect(uncertain([a, b], [], { A: 'action', B: 'action' })).toEqual([]);
  expect(uncertain([a, b], [], { A: 'action' })).toEqual([]);
  expect(uncertain([a, area('B', 4, 2)], [], { A: 'action', B: 'attention' })).toEqual([]);

  // Never too few, on random floors: wherever one point of the area is covered, it is uncertain.
  let seed = 11; const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647, between = (from: number, to: number) => from + random() * (to - from);
  let clear = 0, covered = 0;
  for (let run = 0; run < 400; run += 1) {
    const { rect: r } = area('A', 3, 3, between(0.3, 3), between(0.3, 3)), o = object(between(0, 8), between(0, 8), between(0.3, 3), between(0.3, 2), between(0, 2.5));
    let seen = true;
    for (let i = 0; i <= 30 && seen; i += 1) for (let j = 0; j <= 30; j += 1) {
      const x = r.x + r.w * i / 30, y = r.y + r.d * j / 30;
      if (Math.max(o.rect.x - x, o.rect.y - y, 0) < Math.min(o.rect.x + o.rect.w - x, o.rect.y + o.rect.d - y, 1.2 * o.height)) { seen = false; break; }
    }
    if (seen) clear += 1; else { covered += 1; expect(uncertain([{ code: 'A', side: 'front', rect: r }], [o], { A: 'action' })).toEqual(['A']); }
  }
  expect(Math.min(clear, covered)).toBeGreaterThan(50);
});

it('R9: placement never sees access space', () => {
  const plain = rack('R', 5, 5), open = rack('R', 5, 5, { access_front_m: 3, access_rear_m: 3 });
  const at = (standing: ReturnType<typeof rack>) => nearestFreePosition({ type: 'bin', w: 2, d: 1 }, { x: 5, y: 5 }, [standing], floor);
  expect(at(open)).toEqual(at(plain));
  expect(floorOverlap({ x: 5, y: 6, w: 2, d: 1 }, { x: 5, y: 5, w: 2, d: 1 })).toBe(0);
});

it('R5: Rotate turns the front only with access space, and four turns restore everything', () => {
  const start = rack('R', 5, 5, { orientation: 270, access_front_m: 1 }) as never as Parameters<typeof rotateQuarter>[0];
  expect(rotateQuarter(start)).toMatchObject({ orientation: 0 });
  let turned = start;
  for (let i = 0; i < 4; i += 1) turned = { ...turned, ...rotateQuarter(turned) } as typeof start;
  expect(turned).toEqual(start);
  expect(rotateQuarter(rack('R', 5, 5, { orientation: 90 }) as never)).not.toHaveProperty('orientation');
});

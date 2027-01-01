// Release D slice 3: one placement calculation, used by the editor and the server (M3, M8; CA-12).
import * as shared from '../../../modules/shared/src/contracts/floor-space';
import * as editor from '../../../modules/floor-planning/src/ui/components/floorSpace';

const { nearestFreePosition, returnPlacements } = shared;
const bin = (location_code: string, position_x: number | null, position_y: number | null, extra: object = {}) =>
  ({ location_code, type: 'bin' as const, parent_type: 'lane', position_x, position_y, width: 2, depth: 1, active: true, ...extra });
const floor = { x: 0, y: 0, width: 10, depth: 6 };

it('the editor uses the shared calculation, not a copy', () => {
  expect(editor.nearestFreePosition).toBe(nearestFreePosition);
  expect(editor.floorOverlap).toBe(shared.floorOverlap);
});

it('the closest place does not depend on the order of the locations', () => {
  const standing = [bin('A', 4, 2), bin('B', 2, 2), bin('C', 4, 3), bin('D', 6, 2), bin('E', 4, 1), bin('F', 3, 0)];
  const wanted = { type: 'bin' as const, w: 2, d: 1 };
  const first = nearestFreePosition(wanted, { x: 4, y: 2 }, standing, floor);
  for (let turn = 1; turn < standing.length; turn += 1) {
    expect(nearestFreePosition(wanted, { x: 4, y: 2 }, [...standing.slice(turn), ...standing.slice(0, turn)], floor)).toEqual(first);
  }
  expect(nearestFreePosition(wanted, { x: 4, y: 2 }, [...standing].reverse(), floor)).toEqual(first);
});

it.each([
  ['its own place', [bin('B', 6, 2)], floor, { result: 'restored' }],
  ['its own place when only an edge is shared (0.05 m)', [bin('B', 3.95, 2)], floor, { result: 'restored' }],
  ['the closest place when 0.051 m is shared', [bin('B', 3.949, 2.949), bin('C', 3.949, 1.5)], floor, { result: 'relocated' }],
  ['its own place across an aisle', [bin('B', 1, 1, { type: 'lane', width: 8, depth: 4 })], floor, { result: 'restored' }],
  ['a place inside a smaller floor', [], { ...floor, width: 3 }, { result: 'relocated', position_x: 1, position_y: 2 }],
  ['no place when the floor is too small for it', [], { ...floor, width: 1.5 }, { result: 'unplaced' }],
  ['its own place when the floor has no size', [], null, { result: 'restored' }],
])('gives back %s', (_name, standing, on, expected) => {
  expect(returnPlacements([bin('R', 2, 2)], standing as never, on)[0]).toMatchObject({ location_code: 'R', ...expected });
});

it('ignores inactive neighbours, and leaves nested positions to their rack', () => {
  expect(returnPlacements([bin('R', 2, 2)], [bin('B', 2, 2, { active: false }), bin('S', 2, 2, { parent_type: 'bin' })], floor)).toEqual([{ location_code: 'R', result: 'restored' }]);
  expect(returnPlacements([bin('S', null, null, { parent_type: 'bin' })], [], floor)).toEqual([{ location_code: 'S', result: 'with_parent' }]);
});

// Certification correction M3: a place that the overlap rule accepts (0.05 m may be shared) is a candidate too.
const turned = { width: 1, depth: 2 };
it.each([
  ['0.05 m into its neighbour; of two equally close places, the larger coordinate', [2, 2], {}, floor, { result: 'relocated', position_x: 2, position_y: 2.95 }],
  ['the same for a turned location, along its own short side', [2, 2], turned, floor, { result: 'relocated', position_x: 2.95, position_y: 2 }],
  ['the last place that fits', [0, 0], {}, { x: 0, y: 0, width: 2, depth: 1.95 }, { result: 'relocated', position_x: 0, position_y: 0.95 }],
  ['no place when 1 mm is missing', [0, 0], {}, { x: 0, y: 0, width: 2, depth: 1.949 }, { result: 'unplaced' }],
  ['no place on a full floor', [0, 0], {}, { x: 0, y: 0, width: 2, depth: 1 }, { result: 'unplaced' }],
  ['the last place on a floor that does not start at zero', [3, 4], {}, { x: 3, y: 4, width: 2, depth: 1.95 }, { result: 'relocated', position_x: 3, position_y: 4.95 }],
])('gives back %s', (_name, [x, y], size, on, expected) => {
  const [placement] = returnPlacements([bin('R', x, y, size)], [bin('B', x, y, size)], on);
  expect(placement).toEqual({ location_code: 'R', ...expected });
});

it.each([2, 2.0004, 2.0005, 2.0006, 1.9995, 0.1 + 0.2, 1.005])('stops exactly at the limit next to a location at %s m', (edge) => {
  const standing = bin('B', 4, edge), wanted = { type: 'bin', w: 2, d: 1 };
  const place = nearestFreePosition(wanted, { x: 4, y: edge }, [standing], { x: 0, y: 0, width: 6, depth: 9 })!;
  const shares = (y: number) => shared.floorOverlap({ x: place.x, y, w: 2, d: 1 }, shared.zoneRect(standing));
  expect(place.x).toBe(4);
  expect(shares(place.y)).toBe(0);
  expect(shares(shared.toMillimetre(place.y + (place.y > edge ? -0.001 : 0.001)))).toBeGreaterThan(0);
});

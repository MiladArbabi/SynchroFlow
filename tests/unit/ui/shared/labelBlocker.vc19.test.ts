/** MAP-01 VC19: keeping names clear of the map does not get slower with every pair of locations. */
import { labelBlocker, type MapObstacle } from '../../../../modules/shared/src/ui/warehouseGeometry';

const square = (x: number, y: number, r: number): Array<[number, number]> => [[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r]];
it('reads the outline of a distant object once for all names together', () => {
  let reads = 0;
  const count = 200, obstacles = Array.from({ length: count }, (_, i): MapObstacle => ({ owner: `R${i}`, order: i, get corners() { reads++; return square(i * 100, 0, 10); } }));
  const blocked = obstacles.map((_, i) => labelBlocker(`R${i}`, obstacles, 40)(i * 100, 30, { w: 20, h: 10 }));
  expect(blocked).toEqual(Array(count).fill(false));
  expect(reads).toBeLessThanOrEqual(count * 10);
});
it('still tells what lies under a name: in front, behind an open object, and not behind its own top', () => {
  const obstacles: MapObstacle[] = [{ owner: 'BACK', order: 0, corners: square(0, 0, 10) }, { owner: 'OWN', order: 1, corners: square(5, 0, 10), cover: square(5, 0, 10) }, { owner: 'FRONT', order: 2, corners: square(12, 0, 4) }];
  const own = labelBlocker('OWN', obstacles, 100), size = { w: 4, h: 4 };
  expect([own(0, 0, size), own(12, 0, size), own(-8, 0, size), own(60, 0, size)]).toEqual([false, true, true, false]);
});

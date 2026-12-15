// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 4 — shared rack-level contract.
// MI-D13 decorative vs addressable, MI-D16 search scope, MI-D18 aggregation.
import {
  aggregateRackStock,
  mapSearchLocationCodes,
  rackLevelHostOf,
  rackLevelIndex,
} from '../../../modules/shared/src/contracts/rack-levels';

const zone = (location_code: string, extra: Record<string, unknown> = {}) => ({
  location_code, type: 'bin', parent_location_code: 'ROOT', rack_levels: null as number | null,
  rack_level: null as number | null, position_x: 1 as number | null, position_y: 1 as number | null, active: true, ...extra,
});
const ZONES = [
  zone('ROOT', { type: 'warehouse', parent_location_code: null, position_x: null, position_y: null }),
  zone('RACK', { rack_levels: 4 }),
  zone('RACK-L1', { parent_location_code: 'RACK', rack_level: 1, position_x: null, position_y: null }),
  zone('RACK-L3', { parent_location_code: 'RACK', rack_level: 3, position_x: null, position_y: null }),
  zone('RACK-B-01', { parent_location_code: 'RACK', position_x: null, position_y: null }),
  zone('DECOR', { rack_levels: 3 }),
  zone('FLAT'),
  zone('UNPLACED', { rack_levels: 2, position_x: null, position_y: null }),
  zone('UNPLACED-L1', { parent_location_code: 'UNPLACED', rack_level: 1, position_x: null, position_y: null }),
  // Stale data the DB now rejects; the UI never invents a position for it.
  zone('STALE-L9', { parent_location_code: 'RACK', rack_level: 9, position_x: null, position_y: null }),
];
const record = (on_hand_quantity: number, available_quantity = on_hand_quantity, reserved_quantity = 0) =>
  ({ on_hand_quantity, available_quantity, reserved_quantity, variants: [] });

describe('rackLevelIndex — MI-D13', () => {
  it('indexes only valid addressable levels, ordered by level; decorative racks have none', () => {
    const index = rackLevelIndex(ZONES);
    expect(index.get('RACK')).toEqual([
      { code: 'RACK-L1', level: 1, hostCode: 'RACK' },
      { code: 'RACK-L3', level: 3, hostCode: 'RACK' },
    ]);
    expect(index.has('DECOR')).toBe(false);
    expect(index.has('FLAT')).toBe(false);
  });

  it('never treats an unlevelled nested child or an out-of-bounds level as a level', () => {
    const codes = [...rackLevelIndex(ZONES).values()].flat().map((l) => l.code);
    expect(codes).not.toContain('RACK-B-01');
    expect(codes).not.toContain('STALE-L9');
  });

  it('resolves the host rack of a level code, and nothing else', () => {
    expect(rackLevelHostOf('RACK-L3', ZONES)).toBe('RACK');
    expect(rackLevelHostOf('RACK', ZONES)).toBeNull();
    expect(rackLevelHostOf('RACK-B-01', ZONES)).toBeNull();
  });
});

describe('mapSearchLocationCodes — MI-D16', () => {
  it('includes placed bins and the addressable levels of placed racks only', () => {
    const codes = mapSearchLocationCodes(ZONES);
    expect(codes.sort()).toEqual(['DECOR', 'FLAT', 'RACK', 'RACK-L1', 'RACK-L3'].sort());
  });
});

describe('aggregateRackStock — MI-D18', () => {
  const LEVELLED = ZONES.filter((z) => z.location_code !== 'STALE-L9' && z.location_code !== 'RACK-B-01');

  it('sums the parent record and each level record exactly once', () => {
    const agg = aggregateRackStock('RACK', LEVELLED, {
      RACK: record(2), 'RACK-L1': record(5, 3, 2), 'RACK-L3': record(4),
    });
    expect(agg).toMatchObject({ on_hand_quantity: 11, available_quantity: 9, reserved_quantity: 2, unknownCodes: [], complete: true });
    expect(agg.recordedCodes.sort()).toEqual(['RACK', 'RACK-L1', 'RACK-L3']);
  });

  it('counts every descendant once (same rule as the Overview parent total), even if listed twice', () => {
    const agg = aggregateRackStock('RACK', [...ZONES, ZONES[2]], {
      RACK: record(1), 'RACK-L1': record(1), 'RACK-L3': record(1), 'RACK-B-01': record(10), 'STALE-L9': record(100), FLAT: record(1000),
    });
    expect(agg.on_hand_quantity).toBe(113);
    expect(agg.recordedCodes.filter((c) => c === 'RACK-L1')).toHaveLength(1);
  });

  it('keeps unknown semantics: missing records are reported, never counted as zero', () => {
    const agg = aggregateRackStock('RACK', LEVELLED, { 'RACK-L1': record(5) });
    expect(agg).toMatchObject({ on_hand_quantity: 5, complete: false });
    expect(agg.unknownCodes.sort()).toEqual(['RACK', 'RACK-L3']);
    const none = aggregateRackStock('RACK', LEVELLED, {});
    expect(none).toMatchObject({ on_hand_quantity: null, available_quantity: null, reserved_quantity: null, complete: false });
  });

  it('preserves negative discrepancies instead of netting them away silently', () => {
    const agg = aggregateRackStock('RACK', LEVELLED, { RACK: record(0), 'RACK-L1': record(-2, -2), 'RACK-L3': record(3) });
    expect(agg).toMatchObject({ on_hand_quantity: 1, negativeCodes: ['RACK-L1'] });
  });

  it('a rack without addressable levels or children aggregates only itself', () => {
    expect(aggregateRackStock('DECOR', ZONES, { DECOR: record(4) })).toMatchObject({
      on_hand_quantity: 4, recordedCodes: ['DECOR'], unknownCodes: [], complete: true,
    });
  });
});

describe('isLocationOnMap — Phase A inherited spatial context', () => {
  it('a placed bin or an addressable level of a placed rack is on the map; nothing else', async () => {
    const { isLocationOnMap } = await import('../../../modules/shared/src/contracts/rack-levels');
    expect(isLocationOnMap('RACK', ZONES)).toBe(true);
    expect(isLocationOnMap('RACK-L3', ZONES)).toBe(true);
    expect(isLocationOnMap('UNPLACED-L1', ZONES)).toBe(false);
    expect(isLocationOnMap('RACK-B-01', ZONES)).toBe(false);
    expect(isLocationOnMap('STALE-L9', ZONES)).toBe(false);
    expect(isLocationOnMap('NOPE', ZONES)).toBe(false);
    expect(isLocationOnMap(null, ZONES)).toBe(false);
  });
});

// Final acceptance B — the shared storage predicate.
import { rackLevelAssignmentOffered } from '../../../modules/shared/src/contracts/rack-levels';
describe('rackLevelAssignmentOffered', () => {
  it('bins and shelves with levels, excluding pack/receive/ship/returns/problem stations', () => {
    const z = (type: string, zone_type: string | null, rack_levels: number | null = 3) => ({ type, zone_type, rack_levels } as never);
    expect(rackLevelAssignmentOffered(z('bin', 'storage'))).toBe(true);
    expect(rackLevelAssignmentOffered(z('shelf', 'pick'))).toBe(true);
    expect(rackLevelAssignmentOffered(z('bin', null))).toBe(true);
    for (const station of ['pack', 'receive', 'ship', 'returns', 'problem']) expect(rackLevelAssignmentOffered(z('bin', station))).toBe(false);
    expect(rackLevelAssignmentOffered(z('lane', 'storage'))).toBe(false);
    expect(rackLevelAssignmentOffered(z('bin', 'storage', null))).toBe(false);
  });
});

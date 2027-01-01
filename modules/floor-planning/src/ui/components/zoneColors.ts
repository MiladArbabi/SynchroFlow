// Zone colours, apart from the editor so that a map without editing does not load it.

// Setup and Map share the same live semantic tokens; only face opacity differs.
export function zoneRGBA(type: string, alpha: number): string {
  return `rgba(var(--zone-${type}, 100,116,139),${alpha})`;
}

export const ZONE_COLORS: Record<string, string> = {
  lane:       zoneRGBA('lane', 0.12),
  warehouse:  zoneRGBA('warehouse', 0.08),
  shelf:      zoneRGBA('shelf', 0.10),
  pick:       zoneRGBA('pick', 0.22),
  pack:       zoneRGBA('pack', 0.25),
  receive:    zoneRGBA('receive', 0.22),
  ship:       zoneRGBA('ship', 0.22),
  returns:    zoneRGBA('returns', 0.25),
  problem:    zoneRGBA('problem', 0.30),
  quarantine: zoneRGBA('quarantine', 0.35),
  kitting:    zoneRGBA('kitting', 0.25),
  storage:    zoneRGBA('storage', 0.18),
};

export const ZONE_STROKE: Record<string, string> = {
  lane:       zoneRGBA('lane', 0.50),
  warehouse:  zoneRGBA('warehouse', 0.35),
  shelf:      zoneRGBA('shelf', 0.45),
  pick:       zoneRGBA('pick', 0.85),
  pack:       zoneRGBA('pack', 0.85),
  receive:    zoneRGBA('receive', 0.85),
  ship:       zoneRGBA('ship', 0.85),
  returns:    zoneRGBA('returns', 0.85),
  problem:    zoneRGBA('problem', 1.00),
  quarantine: zoneRGBA('quarantine', 1.00),
  kitting:    zoneRGBA('kitting', 0.85),
  storage:    zoneRGBA('storage', 0.60),
};

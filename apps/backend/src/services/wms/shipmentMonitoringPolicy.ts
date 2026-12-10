// SF-SHIP-S6 — Merchant-controlled shipment monitoring.

export function isValidTransitStallHours(
  value: unknown
): boolean {
  return value === null || (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 8760
  );
}

export function isTransitStallDue(input: {
  thresholdHours: number | null | undefined;
  status: string | null;
  eventAt: Date | string | null;
  hasCoverage: boolean;
  nowMs: number;
}): boolean {
  const hours = input.thresholdHours;

  if (
    hours == null ||
    !isValidTransitStallHours(hours) ||
    !input.hasCoverage ||
    !input.eventAt ||
    !['in_transit', 'out_for_delivery'].includes(
      input.status ?? ''
    )
  ) {
    return false;
  }

  const eventMs = input.eventAt instanceof Date
    ? input.eventAt.getTime()
    : Date.parse(input.eventAt);

  return Number.isFinite(eventMs) &&
    input.nowMs - eventMs >= hours * 3_600_000;
}

import {
  isTransitStallDue,
  isValidTransitStallHours,
} from '../../../../apps/backend/src/services/wms/shipmentMonitoringPolicy.js';

describe('S6 merchant shipment monitoring', () => {
  const nowMs = Date.parse('2026-12-09T12:00:00Z');

  const shipment = {
    status: 'in_transit',
    eventAt: '2026-12-05T12:00:00Z',
    hasCoverage: true,
    nowMs,
  };

  it('disables inactivity monitoring by default', () => {
    expect(isTransitStallDue({
      ...shipment, thresholdHours: null
    })).toBe(false);
  });

  it('respects merchant-specific thresholds', () => {
    expect(isTransitStallDue({
      ...shipment, thresholdHours: 72
    })).toBe(true);

    expect(isTransitStallDue({
      ...shipment, thresholdHours: 120
    })).toBe(false);
  });

  it('does not infer stalls without tracking coverage', () => {
    expect(isTransitStallDue({
      ...shipment,
      thresholdHours: 24,
      hasCoverage: false
    })).toBe(false);
  });

  it.each([
    'announced', 'delivered', 'returned',
    'exception', 'unknown'
  ])('does not infer transit inactivity for %s', status => {
    expect(isTransitStallDue({
      ...shipment, status, thresholdHours: 24
    })).toBe(false);
  });

  it('validates merchant threshold values', () => {
    expect(isValidTransitStallHours(null)).toBe(true);
    expect(isValidTransitStallHours(120)).toBe(true);

    for (const value of [-1, 0, 1.5, '72', true, 8761]) {
      expect(isValidTransitStallHours(value)).toBe(false);
    }
  });
});

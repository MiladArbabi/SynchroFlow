// tests/unit/ui/pages/orders/useOrdersFt2Adapter.test.ts
//
// Canonical FT2 Orders adapter: a pure pipe from the backend snapshot to the
// FT2 UI window — no inference, no computation, `undefined → null` only,
// deterministic. Assertions follow the current snapshot contract
// (orders / refunds / revenue / operationalControl / obligations); the retired
// context/totals/outcome shape is no longer produced (SF-CI-EFFICIENCY-002).

import { mapOrdersFt2Props } from 'pages/orders/useOrdersFt2Adapter';

const decision = null as any;

describe('FT2 Orders Adapter — observability only', () => {
  it('maps a full backend snapshot without inference or derivation', () => {
    const operationalControl = { status: 'ok' } as any;
    const obligations = { totalBlockedValue: 400, coverage: { status: 'sufficient' } } as any;
    const snapshot = {
      orders: { total: 75, fulfilled: 60, unfulfilled: 15, constrained: 3 },
      refunds: { returnedRevenue: 120, returnedUnits: 4, affectedOrders: 2 },
      revenue: { totalSales: 12500, earned: 9800, pending: 2300, blocked: 400 },
      operationalControl,
      obligations,
    } as any;

    const props = mapOrdersFt2Props(snapshot, decision) as any;

    expect(props.orders).toEqual({ total: 75, fulfilled: 60, unfulfilled: 15, constrained: 3 });
    expect(props.returns).toEqual({ returnedRevenue: 120, returnedUnits: 4, affectedOrders: 2 });
    expect(props.revenue).toEqual({ totalSales: 12500, earned: 9800, pending: 2300, blocked: 400 });
    // Strict passthrough: the backend objects are not rebuilt or reinterpreted.
    expect(props.operationalControl).toBe(operationalControl);
    expect(props.obligations).toBe(obligations);
    expect(props.decision).toBe(decision);
    // Page-owned slots are never populated by the adapter.
    expect(props.context).toBeNull();
    expect(props.timeseries).toBeNull();
    expect(props.distribution).toBeNull();
  });

  it('preserves nulls exactly and does not infer values', () => {
    const snapshot = {
      orders: { total: null, fulfilled: null, unfulfilled: null, constrained: null },
      refunds: { returnedRevenue: null, returnedUnits: null, affectedOrders: null },
      revenue: { totalSales: null, earned: null, pending: null, blocked: null },
    } as any;

    const props = mapOrdersFt2Props(snapshot, decision) as any;

    expect(Object.values(props.orders).every((v) => v === null)).toBe(true);
    expect(Object.values(props.returns).every((v) => v === null)).toBe(true);
    expect(Object.values(props.revenue).every((v) => v === null)).toBe(true);
  });

  it('normalizes undefined fields to null and remains shape-stable', () => {
    const props = mapOrdersFt2Props({} as any, decision) as any;

    expect(props.orders).toEqual({ total: null, fulfilled: null, unfulfilled: null, constrained: null });
    expect(props.returns).toEqual({ returnedRevenue: null, returnedUnits: null, affectedOrders: null });
    expect(props.revenue).toEqual({ totalSales: null, earned: null, pending: null, blocked: null });
    expect(props.operationalControl).toBeNull();
    expect(props.obligations).toBeNull();
  });

  it('is deterministic for the same input', () => {
    const snapshot = { orders: { total: 5 }, revenue: { pending: 10 } } as any;
    expect(mapOrdersFt2Props(snapshot, decision)).toEqual(mapOrdersFt2Props(snapshot, decision));
  });

  it('does not expose legacy or intelligence fields', () => {
    const props = mapOrdersFt2Props({} as any, decision) as any;

    expect(props.marginSummary).toBeUndefined();
    expect(props.lossDrivers).toBeUndefined();
    expect(props.patterns).toBeUndefined();
    expect(props.timeSignal).toBeUndefined();
  });
});

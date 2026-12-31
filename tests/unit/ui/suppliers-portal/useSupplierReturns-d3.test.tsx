/** Release D, D3: the plan decides what the Suppliers workspace may ask for. */
import { renderHook } from '@testing-library/react';
import { useSupplierPerformance } from 'pages/suppliers-portal/useSupplierPerformance';

const mockDecide = jest.fn();
let mockResolved = true;
jest.mock('runtime/commercialContext', () => ({
  useCommercialAccess: () => ({ decide: mockDecide, isResolved: mockResolved }),
}));
const mockCorrelation = jest.fn();
jest.mock('pages/returns/useReturnsCorrelation', () => ({
  useReturnsCorrelation: (enabled: boolean) => mockCorrelation(enabled),
}));

const allow = { allowed: true, reason: 'ALLOWED' };
const deny = { allowed: false, reason: 'TIER_TOO_LOW', requiredTier: 'growth' };
beforeEach(() => {
  mockResolved = true;
  mockCorrelation.mockReturnValue({ data: { data: [], suppliers: [] }, isLoading: false, isError: false });
});

it('asks for no return data when returns analysis is denied', () => {
  mockDecide.mockReturnValue(deny);
  const { result } = renderHook(() => useSupplierPerformance());
  expect(mockCorrelation).toHaveBeenLastCalledWith(false);
  expect(result.current.supplierReturns).toEqual({ status: 'locked', message: 'Return rates are included in the Growth plan.' });
  expect(result.current.deliveryLock).toBe('Delivery performance is included in the Growth plan.');
});

it('decides delivery performance and returns analysis separately', () => {
  mockDecide.mockImplementation((id: string) => (id === 'returns.analysis' ? allow : deny));
  const { result } = renderHook(() => useSupplierPerformance());
  expect(mockCorrelation).toHaveBeenLastCalledWith(true);
  expect(result.current.supplierReturns).toEqual({ status: 'ready', batches: [], suppliers: [] });
  expect(result.current.deliveryLock).toBe('Delivery performance is included in the Growth plan.');
});

it('claims neither locked nor unknown before the plan has resolved', () => {
  mockResolved = false;
  mockDecide.mockReturnValue(deny);
  const { result } = renderHook(() => useSupplierPerformance());
  expect(mockCorrelation).toHaveBeenLastCalledWith(false);
  expect(result.current).toEqual({ deliveryLock: undefined, deliveryPending: true, supplierReturns: { status: 'loading' } });
});

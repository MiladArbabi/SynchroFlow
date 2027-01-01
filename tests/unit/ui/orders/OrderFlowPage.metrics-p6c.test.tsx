/** MAP-05 P6-C C5: one metric grid, each total once. */
import React from 'react';
import { screen } from '@testing-library/react';
import { renderWithProviders } from 'test-utils';
import OrderFlowPage from 'pages/ft2-pages/OrderFlowPage';

const mockRelease = jest.fn();
const mockConstrainedParams = jest.fn();
let mockBlockedRows: object[] = [];
const mockMutation = () => ({ mutate: jest.fn(), mutateAsync: jest.fn(), isPending: false, isError: false });
const mockOrder = { lasyncro_order_id: 'order-1', external_order_id: '1001', external_order_name: '#1001', order_created_at: '2026-12-01T00:00:00.000Z',
  currency: 'USD', total_price: '10.00', line_item_count: 1, unit_count: 1, is_priority_flagged: false, status: 'pending' };

jest.mock('pages/orders/useConstrainedOrders', () => ({
  getAgeLabel: () => '', getBlockerReason: () => '', getConstraintLabel: () => '',
  useConstrainedOrders: (params: { limit?: number }) => { mockConstrainedParams(params); return { data: { data: mockBlockedRows }, isLoading: false, isError: false }; },
}));
jest.mock('pages/wms/useOrderPool', () => ({
  useOrderPool: () => ({ data: { orders: [mockOrder], eligible_order_count: 1, max_batch_line_items: 50 }, isLoading: false, isError: false }),
  useReleaseBatch: () => ({ mutateAsync: mockRelease, isPending: false, isError: false }),
  useSetPriority: () => mockMutation(), useBulkSetPriority: () => mockMutation(),
}));
jest.mock('pages/wms/usePickBatches', () => ({ usePickBatches: () => ({ data: { batches: [] }, isLoading: false, isError: false }), useCancelBatch: () => mockMutation() }));
jest.mock('pages/wms/useWmsOperators', () => ({ useWmsOperators: () => ({ data: { operators: [] } }) }));
jest.mock('pages/wms/useWmsAnalytics', () => ({ useLiveCapacity: () => ({ data: undefined }) }));
jest.mock('hooks/useSpotlight', () => ({ useSpotlight: () => ({ isDismissed: true, isLoading: false, dismiss: jest.fn() }) }));
jest.mock('@lasyncro/shared/ui', () => ({
  ...jest.requireActual('../../../../modules/shared/src/ui'), EntityDetailModal: () => null, SpotlightCoachMark: () => null,
  MetricGrid: jest.requireActual('../../../../modules/shared/src/ui/MetricGrid').MetricGrid }));
jest.mock('pages/orders/OrderDetailModalBody', () => ({ OrderDetailModalBody: () => null }));
jest.mock('pages/ft2-pages/BatchDetailModalBody', () => ({ BatchDetailModalBody: () => null }));


it('P6C-C5-1: the totals are in one metric grid and are not repeated', () => {
  const { container } = renderWithProviders(<OrderFlowPage />);
  expect(container.querySelectorAll('dl')).toHaveLength(1);
  expect(Array.from(container.querySelectorAll('dt'), (node) => node.textContent))
    .toEqual(['Blocked', 'Held revenue', 'Ready to release', 'Releasable revenue', 'Active batches', 'Fulfilled']);
  expect(screen.queryByText(/in order pool ·/)).toBeNull();
  expect(screen.queryByText(/\d+ ready ·/)).toBeNull();
  expect(screen.queryByText(/Fulfillment · \d+ active/)).toBeNull();
  expect(screen.getAllByText('Fulfilled')).toHaveLength(1);
  // UX-UNIFICATION-01: the one-count strip repeated the Blocked total.
  expect(screen.queryByText('Blocked · unbatched')).toBeNull();
});

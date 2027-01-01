/** MAP-05 P6-C C2: saved dismissal through the Order Flow coach steps. */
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
jest.mock('pages/wms/usePickBatches', () => ({ usePickBatches: () => ({ data: { batches: mockBatches }, isLoading: false, isError: false }), useCancelBatch: () => mockMutation() }));
jest.mock('pages/wms/useWmsOperators', () => ({ useWmsOperators: () => ({ data: { operators: [] } }) }));
jest.mock('pages/wms/useWmsAnalytics', () => ({ useLiveCapacity: () => ({ data: undefined }) }));
const mockGet = jest.fn();
let mockBatches: object[] = [];
jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: (...args: unknown[]) => mockGet(...args), post: jest.fn(async () => ({ data: {} })) } }));
jest.mock('@lasyncro/shared/ui', () => ({
  ...jest.requireActual('../../../../modules/shared/src/ui'), EntityDetailModal: () => null, SpotlightCoachMark: ({ title, isDismissed }: { title: string; isDismissed: boolean }) => (isDismissed ? null : <p data-testid="coach">{title}</p>),
  MetricGrid: jest.requireActual('../../../../modules/shared/src/ui/MetricGrid').MetricGrid }));
jest.mock('pages/orders/OrderDetailModalBody', () => ({ OrderDetailModalBody: () => null }));
jest.mock('pages/ft2-pages/BatchDetailModalBody', () => ({ BatchDetailModalBody: () => null }));

const batch = { pick_batch_id: 'abcdef12', status: 'pending', order_count: 1, total_line_items: 1, total_units: 1, created_at: '2026-12-01T00:00:00.000Z', assigned_to: null };
const flags = (data: object) => mockGet.mockImplementation(async (url: string) => ({ data: url.includes('onboarding-flags') ? data : {} }));
beforeEach(() => { mockBatches = []; });

it('P6C-C2-2: after the first step is dismissed it stays away, and the next step shows alone', async () => {
  flags({ 'spotlight:dismissed:order_flow_wave': true });
  const first = renderWithProviders(<OrderFlowPage />);
  await screen.findByTestId('pool-row-order-1');
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.queryByTestId('coach')).toBeNull();
  first.unmount();
  mockBatches = [batch];
  renderWithProviders(<OrderFlowPage />);
  expect(await screen.findByTestId('coach')).toHaveTextContent('Your wave is on the floor');
  expect(screen.getAllByTestId('coach')).toHaveLength(1);
});

it('P6C-C2-2: a new shop sees the first step only', async () => {
  flags({});
  renderWithProviders(<OrderFlowPage />);
  expect(await screen.findByTestId('coach')).toHaveTextContent('Select orders to release');
  expect(screen.getAllByTestId('coach')).toHaveLength(1);
});

/** PLAN-ACCESS-01 B2 — Order Flow says which orders did not start because no free orders are left. */
import React from 'react';
import { fireEvent, screen, within } from '@testing-library/react';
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
  ...jest.requireActual('../../../../modules/shared/src/ui'), EntityDetailModal: () => null, SpotlightCoachMark: () => null, MetricGrid: () => null }));
jest.mock('pages/orders/OrderDetailModalBody', () => ({ OrderDetailModalBody: () => null }));
jest.mock('pages/ft2-pages/BatchDetailModalBody', () => ({ BatchDetailModalBody: () => null }));

const result = (over: object) => ({ pick_batch_id: null, order_count: 0, total_line_items: 0, total_units: 0, skipped_orders: [], newly_blocked_orders: [],
  order_limit: { limit: 50, remaining: 0, not_started_count: 0 }, ...over });
async function releaseAll() {
  renderWithProviders(<OrderFlowPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Release all 1' }));
}

it('Release all: says how many orders did not start, not that the pool changed', async () => {
  mockRelease.mockResolvedValue(result({ order_limit: { limit: 50, remaining: 0, not_started_count: 3 } }));
  await releaseAll();
  expect(await screen.findByText('3 orders not started. No free orders left this month.')).toBeInTheDocument();
  expect(screen.queryByText(/release pool may have changed/)).toBeNull();
});

it('named orders are listed once, with the reason', async () => {
  mockRelease.mockResolvedValue(result({
    skipped_orders: [{ order_id: 'order-1', external_order_id: '1001', external_order_name: '#1001', reason: 'order_limit', label: 'Not started. No free orders left this month.' }],
    order_limit: { limit: 50, remaining: 0, not_started_count: 1 },
  }));
  await releaseAll();
  expect(await screen.findByText(/#1001 · Not started\. No free orders left this month\./)).toBeInTheDocument();
  expect(screen.queryByText(/^1 order not started/)).toBeNull();
});

it('a plan without a limit shows no limit message', async () => {
  mockRelease.mockResolvedValue(result({ pick_batch_id: 'abcdef12-batch', order_count: 1, order_limit: null }));
  await releaseAll();
  expect(await screen.findByText('1 order released')).toBeInTheDocument();
  expect(screen.queryByText(/not started/)).toBeNull();
});

it('a pool row names one SKU and one unit in the singular, under its own headings', async () => {
  renderWithProviders(<OrderFlowPage />);
  const row = await screen.findByTestId('pool-row-order-1');
  expect(row).toHaveTextContent('1 SKU');
  expect(row).toHaveTextContent('1 unit');
  expect(row).not.toHaveTextContent(/1 SKUs|1 units/);
  // Headings and rows share one column template at every width.
  expect(getComputedStyle(screen.getByTestId('pool-head')).gridTemplateColumns).toBe(getComputedStyle(row).gridTemplateColumns);
});

// MAP-05 P3: the map opens Order Flow on the list it counted.
describe('station destinations', () => {
  const blocked = (order_id: string) => ({ order_id, constraint_type: 'inventory', block_type: null, other_blocker_types: [], external_order_id: order_id,
    external_order_name: `#${order_id}`, order_created_at: '2026-12-01T00:00:00.000Z', revenue: 10, currency: 'USD', recommended_action: null });
  afterEach(() => { mockBlockedRows = []; });

  it.each(['blocked', 'pool'])('?lane=%s opens that lane', async (lane) => {
    mockBlockedRows = [blocked('2001')];
    renderWithProviders(<OrderFlowPage />, { routerProps: { initialEntries: [`/orders/flow?lane=${lane}`] } });
    const lanes = await screen.findByRole('group', { name: 'Order Flow lanes' });
    expect(within(lanes).getByRole('button', { pressed: true })).toHaveTextContent(lane === 'blocked' ? 'Blocked' : 'Order Pool');
  });

  it('asks for as many blocked rows as the map and counts each order once', async () => {
    mockBlockedRows = [blocked('2001'), blocked('2001'), blocked('2002')];
    renderWithProviders(<OrderFlowPage />);
    // Two orders from three rows.
    expect(await screen.findByText(/^\s*·\s*2$/)).toBeInTheDocument();
    expect(mockConstrainedParams).toHaveBeenCalledWith(expect.objectContaining({ limit: 100 }));
  });
});

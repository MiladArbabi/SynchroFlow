/** PLAN-ACCESS-01 B2 — Order Flow says which orders did not start because no free orders are left. */
import React from 'react';
import { fireEvent, screen } from '@testing-library/react';
import { renderWithProviders } from 'test-utils';
import OrderFlowPage from 'pages/ft2-pages/OrderFlowPage';

const mockRelease = jest.fn();
const mockMutation = () => ({ mutate: jest.fn(), mutateAsync: jest.fn(), isPending: false, isError: false });
const mockOrder = { lasyncro_order_id: 'order-1', external_order_id: '1001', external_order_name: '#1001', order_created_at: '2026-12-01T00:00:00.000Z',
  currency: 'USD', total_price: '10.00', line_item_count: 1, unit_count: 1, is_priority_flagged: false, status: 'pending' };

jest.mock('pages/orders/useConstrainedOrders', () => ({
  getAgeLabel: () => '', getBlockerReason: () => '', getConstraintLabel: () => '',
  useConstrainedOrders: () => ({ data: { data: [] }, isLoading: false, isError: false }),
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
jest.mock('@lasyncro/shared/ui', () => ({ EntityDetailModal: () => null, SpotlightCoachMark: () => null }));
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

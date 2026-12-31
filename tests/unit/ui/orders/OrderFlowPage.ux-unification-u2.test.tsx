/** UX-UNIFICATION-01 U2: Order Flow keeps room for the pool and never invents a figure. */
import '@testing-library/jest-dom';
import React from 'react';
import { fireEvent, screen } from '@testing-library/react';
import { renderWithProviders } from 'test-utils';
import OrderFlowPage from 'pages/ft2-pages/OrderFlowPage';

type Q = { data?: unknown; isLoading: boolean; isError: boolean };
let mockBlocked: Q;
let mockPool: Q;
let mockBatches: Q;
const mockMutation = () => ({ mutate: jest.fn(), mutateAsync: jest.fn(), isPending: false, isError: false });
const ok = (data: unknown): Q => ({ data, isLoading: false, isError: false });
const failed: Q = { data: undefined, isLoading: false, isError: true };
const order = (n: number) => ({ lasyncro_order_id: `order-${n}`, external_order_id: `${1000 + n}`, external_order_name: `#${1000 + n}`,
  order_created_at: '2026-12-01T00:00:00.000Z', currency: 'USD', total_price: '10.00', line_item_count: 1, unit_count: 1,
  is_priority_flagged: false, is_shipping_sla_breached: false, status: 'pending' });
const pool = (count: number) => ok({ orders: Array.from({ length: count }, (_, i) => order(i + 1)), eligible_order_count: count, max_batch_line_items: 50 });
const batch = { pick_batch_id: 'abcdef1234', status: 'pending', released_at: '2026-12-01T00:00:00.000Z', total_line_items: 1, total_units: 1 };
const blockedRow = { order_id: 'b-1', external_order_id: '2001', constraint_type: 'inventory', revenue: '5.00', age_since_creation_seconds: 1 };

jest.mock('pages/orders/useConstrainedOrders', () => ({
  getAgeLabel: () => '', getBlockerReason: () => '', getConstraintLabel: () => 'Out of stock',
  useConstrainedOrders: () => mockBlocked,
}));
jest.mock('pages/wms/useOrderPool', () => ({
  useOrderPool: () => mockPool,
  useReleaseBatch: () => ({ mutateAsync: jest.fn(), isPending: false, isError: false }),
  useSetPriority: () => mockMutation(), useBulkSetPriority: () => mockMutation(),
}));
jest.mock('pages/wms/usePickBatches', () => ({ usePickBatches: () => mockBatches, useCancelBatch: () => mockMutation() }));
jest.mock('pages/wms/useWmsOperators', () => ({ useWmsOperators: () => ({ data: { operators: [] } }) }));
jest.mock('pages/wms/useWmsAnalytics', () => ({ useLiveCapacity: () => ({ data: undefined }) }));
jest.mock('hooks/useSpotlight', () => ({ useSpotlight: () => ({ isDismissed: true, isLoading: false, dismiss: jest.fn() }) }));
jest.mock('@lasyncro/shared/ui', () => ({ ...jest.requireActual('../../../../modules/shared/src/ui'), EntityDetailModal: () => null, SpotlightCoachMark: () => null }));
jest.mock('pages/orders/OrderDetailModalBody', () => ({ OrderDetailModalBody: () => null }));
jest.mock('pages/ft2-pages/BatchDetailModalBody', () => ({ BatchDetailModalBody: () => null }));

const render = (url = '/orders/flow') => renderWithProviders(<OrderFlowPage />, { routerProps: { initialEntries: [url] } });
const figure = (label: string) => screen.getByText(label, { selector: 'dt' }).parentElement!.querySelector('dd')!.textContent;

beforeEach(() => { mockBlocked = ok({ data: [] }); mockPool = pool(3); mockBatches = ok({ batches: [] }); });

it('a failed read shows a dash, never zero, and keeps its panel', () => {
  mockBlocked = failed; mockPool = failed; mockBatches = failed;
  render();
  for (const label of ['Blocked', 'Held revenue', 'Ready to release', 'Releasable revenue', 'Active batches', 'Fulfilled']) expect(figure(label)).toBe('—');
  expect(screen.getByText('Couldn’t load blocked orders.')).toBeInTheDocument();
  expect(screen.getByText('Couldn’t load batches.')).toBeInTheDocument();
  expect(screen.getByText('Couldn’t load the order pool.')).toBeInTheDocument();
});

it('confirmed empty side panels give their room to the pool', () => {
  render();
  expect(screen.queryByText('Blocked orders')).toBeNull();
  expect(screen.queryByText('Fulfillment')).toBeNull();
  expect(screen.queryByRole('group', { name: 'Order Flow lanes' })).toBeNull();
});

it('a panel with work stays', () => {
  mockBlocked = ok({ data: [blockedRow] }); mockBatches = ok({ batches: [batch] });
  render();
  expect(screen.getByText('Blocked orders')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /cancel batch abcdef12/i }).tagName).toBe('BUTTON');
});

it('a link to an empty Blocked lane says there are none', () => {
  render('/orders/flow?constraint=inventory');
  expect(screen.getByText('No blocked orders.')).toBeInTheDocument();
  expect(screen.queryByText(/blocked by a constraint/i)).toBeNull();
});

it('a page that no longer exists shows the last one', () => {
  mockPool = pool(12);
  const view = render();
  fireEvent.click(screen.getByRole('button', { name: 'Next →' }));
  expect(screen.getByTestId('pool-row-order-11')).toBeInTheDocument();
  mockPool = pool(3);
  view.rerender(<OrderFlowPage />);
  expect(screen.getByTestId('pool-row-order-1')).toBeInTheDocument();
});

it('filters that match nothing say so and can be cleared', () => {
  render();
  fireEvent.click(screen.getByRole('button', { name: 'SLA breached' }));
  expect(screen.getByText('No orders match these filters.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  expect(screen.getByTestId('pool-row-order-1')).toBeInTheDocument();
});

it('the urgency link is a chip that can be removed', () => {
  render('/orders/flow?urgency=sla_breach');
  fireEvent.click(screen.getByRole('button', { name: /remove sla breached link filter/i }));
  expect(screen.getByTestId('pool-row-order-1')).toBeInTheDocument();
});

it('each row checkbox is named for its order', () => {
  render();
  expect(screen.getByRole('checkbox', { name: 'Select order #1001' })).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: 'Select all orders' })).toBeInTheDocument();
});

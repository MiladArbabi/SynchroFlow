/** MAP-05 P6-C C1: constraint links open Blocked. */
import React from 'react';
import { fireEvent, screen, within } from '@testing-library/react';
import { useNavigate } from 'react-router-dom';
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

const blocked = (order_id: string) => ({ order_id, constraint_type: 'inventory', block_type: null, other_blocker_types: [], external_order_id: order_id,
  external_order_name: `#${order_id}`, order_created_at: '2026-12-01T00:00:00.000Z', revenue: 10, currency: 'USD', recommended_action: null });
const pressed = () => within(screen.getByRole('group', { name: 'Order Flow lanes' })).getByRole('button', { pressed: true });
afterEach(() => { mockBlockedRows = []; });

let go: (to: string) => void;
function Page() { go = useNavigate(); return <OrderFlowPage />; }
const at = (url: string) => renderWithProviders(<Page />, { routerProps: { initialEntries: [url] } });

it('P6C-C1-1: a constraint-only link opens Blocked', async () => {
  mockBlockedRows = [blocked('2001')];
  at('/orders/flow?constraint=inventory');
  await screen.findByRole('group', { name: 'Order Flow lanes' });
  expect(pressed()).toHaveTextContent('Blocked');
});

it('P6C-C1-1: the destination is kept until the data arrives', () => {
  const view = at('/orders/flow?constraint=inventory');
  mockBlockedRows = [blocked('2001')];
  view.rerender(<Page />);
  expect(pressed()).toHaveTextContent('Blocked');
});

it('P6C-C1-2: a URL change on the same page moves the lane, and a manual switch is kept', () => {
  mockBlockedRows = [blocked('2001')];
  const view = at('/orders/flow');
  expect(pressed()).toHaveTextContent('Order Pool');
  React.act(() => go('/orders/flow?constraint=inventory'));
  expect(pressed()).toHaveTextContent('Blocked');
  fireEvent.click(screen.getByRole('button', { name: 'Order Pool' }));
  view.rerender(<Page />);
  expect(pressed()).toHaveTextContent('Order Pool');
});

it.each(['/orders/flow?constraint=nonsense', '/orders/flow?constraint=inventory&lane=pool'])('P6C-C1-3: %s stays on Order Pool', (url) => {
  mockBlockedRows = [blocked('2001')];
  at(url);
  expect(pressed()).toHaveTextContent('Order Pool');
});

it('P6C-C1-3: with no blocked work there is no Blocked lane', () => {
  at('/orders/flow?constraint=inventory');
  // UX-UNIFICATION-01: only the pool has work, so there is no lane switcher.
  expect(screen.queryByRole('group', { name: 'Order Flow lanes' })).toBeNull();
  expect(screen.getByText('No blocked orders.')).toBeInTheDocument();
});

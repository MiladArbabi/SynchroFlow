/** UX-COMPLIANCE-02 corrections: a phone reads Order Flow as one page, and a full blocked read is never a total. */
import '@testing-library/jest-dom';
import React from 'react';
import { screen } from '@testing-library/react';
import { renderWithProviders } from 'test-utils';
import OrderFlowPage from 'pages/ft2-pages/OrderFlowPage';
import { boundsAbove } from '../_support/styleAtWidth';

type Q = { data?: unknown; isLoading: boolean; isError: boolean };
let mockBlocked: Q;
let mockBatches: Q;
const mockMutation = () => ({ mutate: jest.fn(), mutateAsync: jest.fn(), isPending: false, isError: false });
const ok = (data: unknown): Q => ({ data, isLoading: false, isError: false });
const order = (n: number) => ({ lasyncro_order_id: `order-${n}`, external_order_id: `${1000 + n}`, external_order_name: `#${1000 + n}`,
  order_created_at: '2026-12-01T00:00:00.000Z', currency: 'USD', total_price: '10.00', line_item_count: 1, unit_count: 1,
  is_priority_flagged: false, is_shipping_sla_breached: false, status: 'pending' });
const batch = { pick_batch_id: 'abcdef1234', status: 'pending', released_at: '2026-12-01T00:00:00.000Z', total_line_items: 1, total_units: 1 };
const blocked = (count: number, extra: Record<string, unknown> = {}) => ok({ data: Array.from({ length: count }, (_, i) => ({
  order_id: `b-${i}`, external_order_id: `${2000 + i}`, constraint_type: 'inventory', revenue: '5.00', age_since_creation_seconds: 1, ...extra })) });

jest.mock('pages/orders/useConstrainedOrders', () => ({
  getAgeLabel: () => '', getBlockerReason: () => '', getConstraintLabel: () => 'Out of stock', getSecondaryBlockers: () => null,
  getSlaProximity: () => 'ok', getConstraintSeverity: () => 'critical',
  useConstrainedOrders: () => mockBlocked,
}));
jest.mock('pages/wms/useOrderPool', () => ({
  useOrderPool: () => ({ data: { orders: [order(1), order(2)], eligible_order_count: 2, max_batch_line_items: 50 }, isLoading: false, isError: false }),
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

const render = () => renderWithProviders(<OrderFlowPage />, { routerProps: { initialEntries: ['/orders/flow'] } });
const figure = (label: string) => screen.getByText(label, { selector: 'dt' }).parentElement!.querySelector('dd')!.textContent;

beforeEach(() => { mockBlocked = blocked(1); mockBatches = ok({ batches: [batch] }); });

it.each([375, 390])('at %ipx the order, blocked and batch lists grow with the page', width => {
  render();
  expect(boundsAbove(screen.getByTestId('pool-row-order-1'), width)).toEqual([]);
  expect(boundsAbove(screen.getByText('Out of stock · 1'), width)).toEqual([]);
  expect(boundsAbove(screen.getByRole('button', { name: /cancel batch abcdef12/i }), width)).toEqual([]);
});

it('a wide screen keeps its bounded board with scrolling lists', () => {
  render();
  expect(boundsAbove(screen.getByTestId('pool-row-order-1'), 1280)).toEqual(expect.arrayContaining(['scrolls', 'full height']));
});

it('a full read of blocked orders gives minimums, never totals', () => {
  mockBlocked = blocked(100);
  render();
  expect(figure('Blocked')).toBe('100+');
  expect(figure('Held revenue')).toBe('$500.00+');
  expect(screen.getByText('Out of stock · 100+')).toBeInTheDocument();
  expect(screen.getByText('Not all blocked orders are loaded. These counts are minimums.')).toBeInTheDocument();
});

it('a short read gives exact figures', () => {
  mockBlocked = blocked(99);
  render();
  expect(figure('Blocked')).toBe('99');
  expect(figure('Held revenue')).toBe('$495.00');
  expect(screen.queryByText(/These counts are minimums/)).toBeNull();
});

it('a full read with nothing to show claims neither a figure nor an empty list', () => {
  mockBlocked = blocked(100, { constraint_type: 'operational', block_type: 'returned_undelivered' });
  render();
  expect(figure('Blocked')).toBe('—');
  expect(figure('Held revenue')).toBe('—');
  expect(screen.getByText('Blocked orders')).toBeInTheDocument();
  expect(screen.getByText('Not all blocked orders are loaded.')).toBeInTheDocument();
});

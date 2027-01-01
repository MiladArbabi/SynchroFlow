// INV-01 — shortage figures and actions on the order (T9, T10, T12, wording).
import React, { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import { OrderDetailModalBody } from 'pages/orders/OrderDetailModalBody';
import { stockLines, type StockFacts } from 'pages/orders/StockShortage';
import { needsDeliveryCheck, onTheWayLine } from 'pages/orders/stockDeliveryCopy';
import { axiosInstance } from 'api/axiosConfig';

const mockNavigate = jest.fn();
const mockUseOrderDecision = jest.fn();
const mockUseOrderDetail = jest.fn();
const mockExecute = jest.fn(); // stable: the footer is memoised on it
jest.mock('react-router-dom', () => ({ ...jest.requireActual('react-router-dom'), useNavigate: () => mockNavigate }));
jest.mock('pages/orders/useOrderDecision', () => ({
  useOrderDecision: () => mockUseOrderDecision(),
  useExecuteOrderDecision: () => ({ mutate: mockExecute, isPending: false, isSuccess: false, isError: false, error: null }),
}));
jest.mock('pages/orders/useOrderDetail', () => ({ useOrderDetail: () => mockUseOrderDetail() }));
jest.mock('pages/orders/usePickExceptionsForOrder', () => ({
  usePickExceptionsForOrder: () => ({ data: { exceptions: [] } }), useResolvePickException: () => ({}),
}));
jest.mock('pages/problem-center/usePackDecisions', () => ({ useOrderPackDecisions: () => ({ data: { requests: [] }, isLoading: false }) }));
jest.mock('pages/orders/useShippingAddress', () => ({ useUpdateShippingAddress: () => ({ mutate: jest.fn(), isPending: false }) }));
jest.mock('hooks/useCurrency', () => ({ useCurrency: () => ({ format: (v: unknown) => String(v) }) }));

const supply = {
  available: 0, belowZero: [], needed: 8, short: 8, arrived: 0, onTheWay: 0, deliveries: [], toPutAway: 0,
  problemBin: { quantity: 0, unverified: false, taskId: null }, draft: 0, toOrder: 8,
};
function item(over: { supply?: object; nextStep?: object; stockRecord?: object | null }) {
  return {
    variantId: 'v1',
    identity: { productTitle: 'Wool sweater', variantTitle: 'M', sku: 'SW-M-01', imageUrl: null },
    blockerEvidence: { orderRemainingQty: 6, pickableAvailableQty: 0, shortageQty: 6 },
    purchasingEvidence: { variantOpenDemandQty: 8, committedInboundQty: 0, pendingQueueQty: 0, draftPoQty: 0, supplierOptionCount: 0 },
    treatments: [{ type: 'find_supplier', rank: 1, quantity: 8, reason: '', automationLevel: 'assist', action: { type: 'open_sourcing', variantId: 'v1', orderId: 'order-1' } }],
    supply: { ...supply, ...over.supply },
    stockRecord: over.stockRecord === undefined ? { type: 'count', warning: false } : over.stockRecord,
    nextStep: { main: { type: 'order', quantity: 8 }, order: null, stillShort: 0, waiting: null, ...over.nextStep },
  };
}
const noop = () => {};
function Host() {
  const [footer, setFooter] = useState<ReactNode>(null);
  const ready = useCallback((node: ReactNode) => setFooter(node), []);
  return (
    <QueryClientProvider client={new QueryClient()}><MemoryRouter>
      <OrderDetailModalBody orderId="order-1" onTitleReady={noop} onSubtitleReady={noop} onNavigateToOrder={noop} onFooterReady={ready} onClose={noop} />
      <div data-testid="footer">{footer}</div>
    </MemoryRouter></QueryClientProvider>
  );
}
function show(over: Parameters<typeof item>[0] = {}) {
  mockUseOrderDecision.mockReturnValue({
    data: { decision: null, constraints: [{ constraint_type: 'inventory', block_type: 'oversell', target_id: 'v1', target_status: null, started_at: '2026-09-02T12:00:00Z' }] },
    isLoading: false, isError: false, error: null,
  });
  mockUseOrderDetail.mockReturnValue({ data: { lineItems: [], shipping: {}, paymentState: 'paid', timeline: [], fulfillment: { status: 'pending' }, inventoryAssist: { generatedAt: 'x', items: [item(over)] } }, isLoading: false });
  render(<Host />);
  return within(screen.getByTestId('footer'));
}
beforeEach(() => jest.clearAllMocks());

describe('INV-01 — order shortage', () => {
  it('T10: Order N opens the filled PO form and never Sourcing', () => {
    const footer = show();
    fireEvent.click(footer.getByRole('button', { name: 'Order 8' }));
    const url = new URL(mockNavigate.mock.calls[0][0], 'https://x.test');
    expect(url.pathname).toBe('/suppliers-portal');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      action: 'create-po', variantId: 'v1', description: 'Wool sweater, M', sku: 'SW-M-01', qty: '8',
    });
  });

  it.each([
    [{ type: 'receive', poId: 'po1' }, 'Receive', '/suppliers-portal?action=receive&poId=po1'],
    [{ type: 'open_draft', poId: 'po2' }, 'Open draft', '/suppliers-portal?po=po2'],
    [{ type: 'check_problem_bin', taskId: 't1' }, 'Check Problem Bin', '/warehouse/problem-center?taskId=t1'],
    [{ type: 'open_count', countTaskId: 'c1', warning: false }, 'Open count', '/warehouse/operations?countTaskId=c1'],
    [{ type: 'review_count', countTaskId: 'c1', warning: false }, 'Review count', '/warehouse/operations?reviewCountId=c1'],
  ])('%j opens the exact record, with Order still possible', (main, label, to) => {
    const footer = show({ nextStep: { main, order: { quantity: 5 }, stillShort: 5 } });
    fireEvent.click(footer.getByRole('button', { name: label }));
    expect(mockNavigate).toHaveBeenCalledWith(to);
    expect(footer.getByRole('button', { name: 'Order 5' })).toBeEnabled();
    expect(footer.getByText('Still short 5')).toBeInTheDocument();
  });

  it('T12: Count starts one count of this item only and opens it', async () => {
    const post = jest.spyOn(axiosInstance, 'post').mockResolvedValue({ data: { task: { recount_task_id: 'c9' } } });
    const footer = show();
    const count = footer.getByRole('button', { name: 'Count' });
    fireEvent.click(count);
    fireEvent.click(count);
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/warehouse/operations?countTaskId=c9'));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/api/v1/wms/recount-tasks', { scope: 'variant_set', variant_ids: ['v1'] });
    post.mockRestore();
  });

  it('T12: a refused count says so and stays on the order', async () => {
    const post = jest.spyOn(axiosInstance, 'post').mockRejectedValue(new Error('[RECOUNT_CREATE] No lines'));
    fireEvent.click(show().getByRole('button', { name: 'Count' }));
    expect(await screen.findByText(/count could not be started/i)).toBeInTheDocument();
    expect(screen.queryByText(/RECOUNT_CREATE/)).toBeNull();
    expect(mockNavigate).not.toHaveBeenCalled();
    post.mockRestore();
  });

  it('keeps Problem Bin, on the way and draft stock apart, in plain words', () => {
    show({ supply: {
      onTheWay: 2, deliveries: [{ stage: 'on_the_way', quantity: 2, expectedDate: '2099-01-03', partReceived: false }],
      problemBin: { quantity: 3, unverified: false, taskId: 't' }, draft: 4, belowZero: [{ locationCode: 'A-03', quantity: -2 }],
    } });
    const row = screen.getByTestId('inv-assist-item-v1');
    for (const text of ['3 in Problem Bin, may be usable', '2 expected 3 Jan 2099', '4 in draft, not ordered yet', 'Below zero: -2 in A-03']) {
      expect(within(row).getByText(text)).toBeInTheDocument();
    }
  });

  it('does not show the internal word for a shortage', () => {
    show({});
    expect(screen.queryByText(/oversell|oversold/i)).toBeNull();
  });

  it('T8: an order behind older ones is not told to recheck', () => {
    const footer = show({ supply: { available: 9, short: 0, toOrder: 0 }, nextStep: { main: null, waiting: 'older_orders_first' } });
    expect(screen.getByText('Older orders come first')).toBeInTheDocument();
    expect(screen.getByText('Not enough stock')).toBeInTheDocument();
    expect(screen.queryByText(/recheck/i)).toBeNull();
    expect(footer.queryByRole('button', { name: /order \d|source/i })).toBeNull();
  });
});

describe('INV-01 T9 — delivery dates', () => {
  const today = new Date(2027, 0, 3, 23, 30);
  const d = (expectedDate: string | null, quantity = 10, partReceived = false) => ({ stage: 'on_the_way' as const, quantity, expectedDate, partReceived });
  it.each([
    ['none', [d(null)], '10 on the way, no date', true],
    ['future', [d('2027-01-09')], '10 expected 9 Jan', false],
    ['today', [d('2027-01-03')], '10 expected 3 Jan', false],
    ['overdue', [d('2027-01-02')], '10 expected 2 Jan, overdue', true],
    ['next year', [d('2028-01-02')], '10 expected 2 Jan 2028', false],
    ['several', [d('2027-01-05', 4), d('2027-02-01', 6)], '4 expected 5 Jan, +1 more', false],
    ['part-received, date passed', [d('2027-01-01', 5, true)], '5 still to come, date not updated', true],
  ])('%s', (_name, deliveries, line, check) => {
    expect(onTheWayLine(deliveries, today)).toBe(line);
    expect(needsDeliveryCheck(deliveries[0], today)).toBe(check);
  });
  it('arrived stock is not described as on the way', () => {
    expect(onTheWayLine([{ ...d('2027-01-05'), stage: 'arrived' }], today)).toBeNull();
  });
});

it.each([
  ['ready_to_release', 'Ready to release'],
  ['stock_covers_orders', 'Stock available'],
  ['waiting_for_stock', 'Waiting for stock'],
  [null, undefined],
])('stock status %s reads %s', (waiting, line) => {
  expect(stockLines(item({ nextStep: { waiting } }) as unknown as StockFacts)[0]).toBe(line);
});

describe('Release D, D6 — stock is not counted yet', () => {
  it('says so instead of 0, puts Count first and keeps Order', () => {
    const record = { type: 'opening_count', warning: false };
    const footer = show({ supply: { uncounted: true }, stockRecord: record,
      nextStep: { main: record, order: { quantity: null }, stillShort: null } });
    expect(screen.getByTestId('inv-assist-available-v1')).toHaveTextContent('Not counted yet');
    expect(screen.queryByTestId('inv-assist-short-v1')).toBeNull();
    expect(screen.queryByText('Out of Stock')).toBeNull();
    expect(footer.getAllByRole('button').map((b) => b.textContent)).toEqual(['Count', 'Order']);
    fireEvent.click(footer.getByRole('button', { name: 'Count' }));
    expect(mockNavigate).toHaveBeenCalledWith('/warehouse/operations');
    fireEvent.click(footer.getByRole('button', { name: 'Order' }));
    expect(mockNavigate).toHaveBeenLastCalledWith(expect.stringContaining('action=create-po'));
    expect(mockNavigate).toHaveBeenLastCalledWith(expect.not.stringContaining('qty='));
  });

  it('a counted zero still says 0 and out of stock', () => {
    show();
    expect(screen.getByTestId('inv-assist-available-v1')).toHaveTextContent('0');
    expect(screen.queryByText('Not counted yet')).toBeNull();
    expect(screen.getByText('Out of Stock')).toBeVisible();
  });
});

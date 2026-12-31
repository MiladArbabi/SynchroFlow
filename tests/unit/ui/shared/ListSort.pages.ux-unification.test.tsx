/** @jest-environment jsdom */
// Inbound and Returns sort their whole list with the Order Pool header.
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { axiosInstance } from 'api/axiosConfig';
import OrdersInboundPage from 'pages/ft2-pages/OrdersInboundPage';
import ReturnsOverviewPage from 'pages/ft2-pages/ReturnsOverviewPage';

jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn(), post: jest.fn() } }));
jest.mock('hooks/useConfig', () => () => ({ state: { isOpsConsoleOpen: false } }));
jest.mock('runtime/commercialContext', () => ({ useCommercialAccess: () => ({ decide: () => ({ allowed: false, reason: 'TIER_TOO_LOW' }) }) }));
jest.mock('components/CommercialGate', () => ({ CommercialGate: () => null }));
jest.mock('pages/returns/ReturnScanDialog', () => () => null);
jest.mock('pages/returns/useReturnsCorrelation', () => ({ useReturnsCorrelation: () => ({ data: undefined }) }));
const variant = (id: string, refunds: number, lost: number) => ({ lasyncro_variant_id: id, variant_title: id, sku: null, total_refunds: refunds,
  total_units_returned: 1, total_units_refunded: 1, revenue_leakage: lost, margin_leakage: null, refund_rate_pct: 1, restock_rate_pct: null });
jest.mock('pages/finances/useReturns', () => ({ useReturns: () => ({ isLoading: false, data: {
  summary: { total_refunds: 11, total_return_jobs: 0, orphaned_count: 0, resolved_count: 0, total_refunded_amount: 0, revenue_refunded: 0, margin_lost: 0, restocked_count: 0 }, orphaned_jobs: [], by_variant: [variant('Low', 9, 1), variant('High', 2, 50)] } }) }));

const order = (a: string, b: string) => expect(screen.getByText(a).compareDocumentPosition(screen.getByText(b)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

it('Returns starts on revenue lost and re-sorts on a heading', () => {
  render(<MemoryRouter><ReturnsOverviewPage /></MemoryRouter>);
  expect(screen.getByRole('button', { name: /^Revenue Lost/ })).toHaveTextContent('↓');
  order('High', 'Low');
  fireEvent.click(screen.getByRole('button', { name: /^Refunds/ }));
  order('High', 'Low');
  fireEvent.click(screen.getByRole('button', { name: /^Refunds/ }));
  order('Low', 'High');
});

it('Inbound sorts every purchase order by the chosen column', async () => {
  const po = (id: string, supplier: string, units: string) => ({ id, supplier_name: supplier, status: 'sent', expected_delivery_date: null,
    line_items_count: '1', total_units_ordered: units, total_units_received: '0', total_cost_cents: '0', unlinked_lines_count: '0' });
  jest.mocked(axiosInstance.get).mockImplementation(async (url: string) => ({ data: url.endsWith('purchase-orders')
    ? { purchase_orders: [po('a1', 'Zeta', '10'), po('b2', 'Acme', '2')] } : {} }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><OrdersInboundPage /></MemoryRouter></QueryClientProvider>);
  await screen.findByText('Zeta');
  order('Zeta', 'Acme');
  fireEvent.click(screen.getByRole('button', { name: /^Units/ }));
  order('Acme', 'Zeta');
});

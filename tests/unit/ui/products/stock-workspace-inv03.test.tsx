import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axiosInstance } from 'api/axiosConfig';
import StockWorkspace from 'pages/products/StockWorkspace';

jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn() } }));
// The inventory Pulse has its own read; these cases queue list responses only.
jest.mock('pages/products/useProductsOperatorSummary', () => ({ useProductsOperatorSummary: () => ({ data: { inventoryState: {}, sellability: {} } }) }));
jest.mock('pages/ft2-pages/VariantDetailModalHost', () => ({ VariantDetailModalHost: () => null }));

const get = jest.mocked(axiosInstance.get);
beforeEach(() => get.mockReset());
const empty = { rows: [], counts: { all: 0, needs: 0, incoming: 0, low: 0 }, total: 0, page: 1, limit: 50 };

function show(url = '/inventory?view=all') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[url]}>
    <StockWorkspace />
  </MemoryRouter></QueryClientProvider>);
}

it('T24 distinguishes first use from a clear view and an unsuccessful search', async () => {
  get.mockResolvedValueOnce({ data: empty });
  show();
  expect(await screen.findByText('No items yet.')).toBeVisible();
  get.mockResolvedValueOnce({ data: { ...empty, total: 1, counts: { ...empty.counts, all: 1 } } });
  fireEvent.click(screen.getByRole('button', { name: /Needs action/ }));
  expect(await screen.findByText('Nothing needs attention.')).toBeVisible();
  get.mockResolvedValueOnce({ data: { ...empty, total: 1 } });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'blue' } });
  expect(await screen.findByText('No matching items.')).toBeVisible();
});

it('T24 shows loading, recovers from a read failure and never offers an order on incomplete facts', async () => {
  get.mockRejectedValueOnce(new Error('offline'));
  show();
  expect(screen.getByRole('status')).toHaveTextContent('Loading stock');
  expect(await screen.findByRole('alert')).toHaveTextContent('Stock could not be loaded.');
  get.mockResolvedValueOnce({ data: { ...empty, total: 1, counts: { ...empty.counts, all: 1 },
    rows: [{ variantId: 'v', identity: { productTitle: 'Coat' }, supply: { available: 2, needed: null } }] } });
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(/Needed Unavailable/)).toBeVisible();
  expect(screen.queryByRole('button', { name: /Order/ })).toBeNull();
});

it('D6 an item the opening count has not reached is not shown as 0', async () => {
  const record = { type: 'opening_count', warning: false };
  const supply = { available: 0, uncounted: true, belowZero: [], needed: 5, short: 5, arrived: 0, onTheWay: 0, deliveries: [], toPutAway: 0 };
  get.mockResolvedValueOnce({ data: { ...empty, total: 1, counts: { ...empty.counts, all: 1 }, rows: [{ variantId: 'v', recorded: false,
    identity: { productTitle: 'Coat', variantTitle: null, sku: null, imageUrl: null }, supply, stockRecord: record,
    nextStep: { main: record, order: { quantity: null }, stillShort: null, waiting: null } }] } });
  show();
  expect(await screen.findByText('Not counted yet · Needed 5')).toBeVisible();
  expect(screen.queryByText(/short|Available 0/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Next step: Count' })).toBeVisible();
});

it('UX-U3 keeps the earlier rows while a search loads, marked and with their actions off', async () => {
  get.mockResolvedValueOnce({ data: { ...empty, total: 1, counts: { ...empty.counts, all: 1 },
    rows: [{ variantId: 'v', identity: { productTitle: 'Coat' }, supply: { available: 2, needed: 1 } }] } });
  show();
  expect(await screen.findByRole('button', { name: 'Coat' })).toBeEnabled();
  get.mockReturnValueOnce(new Promise(() => undefined));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'blue' } });
  expect(await screen.findByText('Showing earlier results while loading…')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Coat' })).toBeDisabled();
});

it('column headings ask the server for the order, and only where it has one', async () => {
  get.mockResolvedValue({ data: empty });
  show();
  await screen.findByText('No items yet.');
  // Without a purchasing plan the server has no order by quantity.
  expect(screen.queryByRole('button', { name: /^Stock/ })).toBeNull();
  expect(screen.getByRole('button', { name: /^Item/ })).toHaveTextContent('Item↑');
});

it('an item cell is the two-line Items cell: name with its SKU beneath, both readable', async () => {
  const name = 'A very long product name that must stay readable in full';
  get.mockResolvedValue({ data: { ...empty, total: 1, counts: { ...empty.counts, all: 1 }, rows: [{ variantId: 'v1', identity: { productTitle: name, variantTitle: null, sku: 'SKU-1' } }] } });
  show();
  const cell = await screen.findByRole('button', { name: new RegExp(name) });
  expect(cell).toHaveTextContent('SKU-1');
});

import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axiosInstance } from 'api/axiosConfig';
import StockWorkspace from 'pages/products/StockWorkspace';

jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn() } }));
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
  expect(await screen.findByText(/Unknown/)).toBeVisible();
  expect(screen.queryByRole('button', { name: /Order/ })).toBeNull();
});

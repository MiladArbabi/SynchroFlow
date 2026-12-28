import React from 'react';
import { fireEvent, screen, within } from '@testing-library/react';
import { renderWithProviders } from 'test-utils';
import ProductsFT2Page from 'pages/ft2-pages/ProductsFT2Page';

jest.mock('pages/ft2-pages/ProductsCatalogPage', () => ({ __esModule: true, default: () => null }));
jest.mock('contexts/AuthContext', () => ({
  AuthContext: require('react').createContext(null),
  useAuth: () => ({ user: { id: 'test-user' } }),
}));
jest.mock('runtime/commercialContext', () => ({
  useCommercialAccess: () => ({ isResolved: true, decide: () => ({ allowed: true, reason: 'ALLOWED' }) }),
}));
jest.mock('components/ExportDrawer', () => ({ ExportDrawer: () => null }));
jest.mock('api/axiosConfig', () => ({
  axiosInstance: { get: jest.fn(async () => ({ data: { rows: [], counts: { needs: 0 }, total: 0 } })) },
}));

function showStock() {
  return renderWithProviders(<ProductsFT2Page />, { routerProps: { initialEntries: ['/'] } });
}

import { axiosInstance } from 'api/axiosConfig';

const mockSummary = jest.fn();
jest.mock('pages/products/useProductsOperatorSummary', () => ({
  useProductsOperatorSummary: () => mockSummary(),
}));

const ready = { data: { inventoryState: { onHandUnits: 4, availableUnits: 4, reservedUnits: 0, noValidPickLocationCount: 0 } } };
beforeEach(() => mockSummary.mockReturnValue(ready));

it('loading totals leave Stock mounted without invented quantities', async () => {
  mockSummary.mockReturnValue({ isLoading: true });
  showStock();
  fireEvent.click(screen.getByRole('button', { name: 'Totals' }));
  expect(within(screen.getByRole('region', { name: 'Totals' })).getByRole('status').textContent).toBe('Loading totals…');
  expect(await screen.findByText('No items yet.')).toBeVisible();
  expect(within(screen.getByRole('region', { name: 'Totals' })).queryByText('0')).toBeNull();
});

it('a failed summary can be retried without losing the list', async () => {
  const refetch = jest.fn();
  mockSummary.mockReturnValue({ isError: true, refetch });
  showStock();
  fireEvent.click(screen.getByRole('button', { name: 'Totals' }));
  const panel = within(screen.getByRole('region', { name: 'Totals' }));
  expect(panel.getByRole('alert')).toHaveTextContent('Totals could not be loaded');
  expect(panel.queryByText('0')).toBeNull();
  fireEvent.click(panel.getByRole('button', { name: 'Try again' }));
  expect(refetch).toHaveBeenCalledTimes(1);
  expect(await screen.findByText('No items yet.')).toBeVisible();
});

it.each(['loading', 'error'])('list %s leaves independent totals usable', async (status) => {
  const request = jest.mocked(axiosInstance.get);
  if (status === 'loading') request.mockImplementationOnce(() => new Promise(() => {}));
  else request.mockRejectedValueOnce(new Error('Stock unavailable'));
  showStock();
  if (status === 'loading') expect(screen.getByText('Loading stock…')).toBeVisible();
  else expect(await screen.findByText(/Stock could not be loaded/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Totals' }));
  expect(screen.getByText('On hand').parentElement).toHaveTextContent('4');
  if (status === 'error') {
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No items yet.')).toBeVisible();
  }
});

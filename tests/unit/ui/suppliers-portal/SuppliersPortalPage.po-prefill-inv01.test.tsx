// INV-01 T10 — Order opens the filled PO form, also when plan access resolves
// after the page loads. Real page and real module; only the network is replaced.
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import SuppliersPortalPage from 'pages/ft2-pages/SuppliersPortalPage';
import { axiosInstance } from 'api/axiosConfig';

let mockResolved = false;
let mockResolve: () => void = () => {};
jest.mock('runtime/commercialContext', () => ({
  useCommercialAccess: () => {
    const [isResolved, set] = jest.requireActual('react').useState(mockResolved);
    mockResolve = () => set(true);
    return { isResolved, decide: () => ({ allowed: true }) };
  },
}));
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 7, role: 'owner' } }) }));
jest.mock('pages/suppliers-portal/useSuppliersPortal', () => ({
  useSuppliersPortal: () => ({ data: { purchase_orders: [], suppliers: [], never_ordered: [], never_ordered_count: 0 }, isLoading: false, isError: false, refetch: jest.fn() }),
}));
jest.mock('hooks/useSpotlight', () => ({ useSpotlight: () => ({ isDismissed: true, dismiss: jest.fn() }) }));
jest.mock('components/ModuleTabBar', () => ({ ModuleTabBar: () => null }));

const originalAdapter = axiosInstance.defaults.adapter;
beforeAll(() => { axiosInstance.defaults.adapter = async (config) => ({ data: {}, status: 200, statusText: 'OK', headers: {}, config }); });
afterAll(() => { axiosInstance.defaults.adapter = originalAdapter; });

it.each([['already known', true], ['resolved late', false]])('T10: item and quantity are filled when plan access is %s', async (_name, resolved) => {
  mockResolved = resolved;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/?action=create-po&variantId=v1&description=Wool+sweater%2C+M&sku=SW-M-01&qty=8']}>
        <SuppliersPortalPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
  await act(async () => { mockResolve(); });
  expect(await screen.findByText('Wool sweater, M')).toBeInTheDocument();
  expect(screen.getByDisplayValue('8')).toBeInTheDocument();
});

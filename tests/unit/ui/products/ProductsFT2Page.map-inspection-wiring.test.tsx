import React from 'react';
import { fireEvent, screen, waitFor } from '@testing-library/react';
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
const mockPost = jest.fn();
jest.mock('api/axiosConfig', () => ({
  axiosInstance: { post: (...args: unknown[]) => mockPost(...args), get: jest.fn(async () => ({ data: { rows: [], counts: { needs: 0 }, total: 0 } })) },
}));

function showStock() {
  return renderWithProviders(<ProductsFT2Page />, { routerProps: { initialEntries: ['/'] } });
}

const mockFloorPlanning = jest.fn();
const mockGridOccupancy = jest.fn();
const mockCanvas = jest.fn();
jest.mock('pages/floor-planning/useFloorPlanning', () => ({ useFloorPlanning: () => mockFloorPlanning() }));
jest.mock('pages/floor-planning/useWarehouseGrid', () => ({ useWarehouseGridOccupancy: () => mockGridOccupancy() }));
jest.mock('@lasyncro/shared/ui', () => ({
  ...jest.requireActual('../../../../modules/shared/src/ui'),
  IsometricCanvas: () => mockCanvas() }));

it('Stock leaves dashboard map acquisition and inspection to Overview', async () => {
  showStock();
  await screen.findByText('No items yet.');
  expect(mockCanvas).not.toHaveBeenCalled();
  expect(mockFloorPlanning).not.toHaveBeenCalled();
  expect(mockGridOccupancy).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: /Edit floor map/ })).toBeNull();
});

it('Stock offers only the products report and hands its CSV to the download link', async () => {
  const { container } = showStock();
  await screen.findByText('No items yet.');
  fireEvent.click(screen.getByRole('button', { name: 'Export' }));
  expect(screen.getByText('Inventory Valuation')).toBeVisible();
  expect(screen.queryByText('All Orders')).toBeNull();
  const download = container.querySelector('svg.lucide-download');
  expect(download).not.toBeNull();

  const create = jest.fn(() => 'blob:products');
  const revoke = jest.fn();
  const previous = { createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL };
  Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  mockPost.mockResolvedValueOnce({ data: 'sku,quantity' });
  try {
    fireEvent.click(download!);
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(mockPost).toHaveBeenCalledWith('/api/v1/exports/products', {}, { responseType: 'blob' });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ type: 'text/csv' }));
    expect(click.mock.contexts[0]).toMatchObject({ href: 'blob:products', download: expect.stringMatching(/^lasyncro-products-.*\.csv$/) });
    expect(revoke).toHaveBeenCalledWith('blob:products');
  } finally {
    click.mockRestore();
    Object.assign(URL, previous);
  }
});

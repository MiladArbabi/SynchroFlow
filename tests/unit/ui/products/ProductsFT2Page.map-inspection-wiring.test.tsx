import React from 'react';
import { screen } from '@testing-library/react';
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
  ...jest.requireActual('../../../../modules/shared/src/ui/Pulse'),
  ...jest.requireActual('../../../../modules/shared/src/ui/ListPagination'),
  ...jest.requireActual('../../../../modules/shared/src/ui/ListSearchField'),
  ...jest.requireActual('../../../../modules/shared/src/ui/ListSort'),
  ...jest.requireActual('../../../../modules/shared/src/ui/FilterChipGroup'),
  ...jest.requireActual('../../../../modules/shared/src/ui/InlineNotice'),
  ...jest.requireActual('../../../../modules/shared/src/ui/MetricGrid'),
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

it('Stock offers no export of its own', async () => {
  showStock();
  await screen.findByText('No items yet.');
  expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
});

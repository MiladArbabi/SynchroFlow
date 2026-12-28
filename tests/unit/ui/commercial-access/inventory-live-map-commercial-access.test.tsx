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
  useCommercialAccess: () => ({
    isResolved: true, decide: (id: string) => ({ allowed: id === 'inventory.live_map' ? mockMapAllowed : id === 'inventory.core' || mockTier === 'growth' || mockTier === 'scale' }),
  }),
}));
jest.mock('components/ExportDrawer', () => ({ ExportDrawer: () => null }));
jest.mock('api/axiosConfig', () => ({
  axiosInstance: { get: jest.fn(async () => ({ data: { rows: [], counts: { needs: 0 }, total: 0 } })) },
}));

let mockMapAllowed = false;
let mockTier: 'starter' | 'core' | 'growth' | 'scale' = 'starter';
const mockFloor = jest.fn();
const mockOccupancy = jest.fn();
jest.mock('pages/floor-planning/useFloorPlanning', () => ({ useFloorPlanning: () => mockFloor() }));
jest.mock('pages/floor-planning/useWarehouseGrid', () => ({ useWarehouseGridOccupancy: () => mockOccupancy() }));
jest.mock('@lasyncro/shared/ui', () => ({
  ...jest.requireActual('../../../../modules/shared/src/ui'),
  IsometricCanvas: () => <div data-testid="live-map" /> }));
jest.mock('pages/products/useProductsOperatorSummary', () => ({
  useProductsOperatorSummary: () => ({ data: { inventoryState: { onHandUnits: 5 } } }),
}));

it.each(['starter', 'core', 'growth', 'scale'])('Stock on %s keeps totals independent of map rights', async (tier) => {
  mockTier = tier as typeof mockTier;
  for (const allowed of [true, false]) {
    mockMapAllowed = allowed;
    const { unmount } = renderWithProviders(<ProductsFT2Page />, { routerProps: { initialEntries: ['/'] } });
    await screen.findByText('No items yet.');
    fireEvent.click(screen.getByRole('button', { name: 'Totals' }));
    expect(within(screen.getByRole('region', { name: 'Totals' })).getByText('5')).toBeVisible();
    expect(screen.queryByTestId('live-map')).toBeNull();
    expect(mockFloor).not.toHaveBeenCalled();
    expect(mockOccupancy).not.toHaveBeenCalled();
    unmount();
  }
});

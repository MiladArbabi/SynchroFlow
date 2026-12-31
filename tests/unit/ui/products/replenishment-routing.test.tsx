// GH-1208 — exercise actual FT2 route authority and nested Inventory router.
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { LifecycleRouteHost } from '../../../../apps/frontend/src/lifecycle/LifecycleRouteHost';
import { ConfigProvider } from 'contexts/ConfigContext';

jest.mock('lifecycle/ShopLifecycleContext', () => ({
  useShopLifecycle: () => ({ phase: 'FT2_READY', readiness: {}, isBooting: false }),
}));
jest.mock('components/EmptyStates/EmptyDashboardState', () => ({ EmptyDashboardState: () => null }));
jest.mock('activation/SyncAnimationPage', () => ({ __esModule: true, default: () => null }));
jest.mock('pages/authentication/ConnectStorePage', () => ({ __esModule: true, default: () => null }));
jest.mock('pages/products/StockWorkspace', () => ({ __esModule: true, default: () => <div data-testid="stock-page" /> }));
jest.mock('pages/ft2-pages/SuppliersPortalPage', () => ({ __esModule: true, default: () => <div data-testid="purchasing-page" /> }));
jest.mock('@lasyncro/shared/ui', () => ({ IsometricCanvas: () => null, EntityDetailModal: () => null }));
jest.mock('contexts/EntitlementsContext', () => ({ useEntitlements: () => ({ displayCurrency: 'USD', locale: 'en-US', tier: 'growth' }) }));
jest.mock('hooks/useExchangeRates', () => ({ useExchangeRates: () => ({ rates: {} }) }));
jest.mock('components/ModuleTabBar', () => ({ ModuleTabBar: () => null }));
jest.mock('components/CommercialGate', () => ({ CommercialGate: ({ children }: any) => <>{children}</> }));
jest.mock('components/ExportDrawer', () => ({ ExportDrawer: () => null }));
jest.mock('pages/ft2-pages/ProductsCatalogPage', () => ({ __esModule: true,
  ...jest.requireActual('../../../../modules/shared/src/ui/ListPagination'),
  ...jest.requireActual('../../../../modules/shared/src/ui/ListSearchField'),
  ...jest.requireActual('../../../../modules/shared/src/ui/ListSort'),
  ...jest.requireActual('../../../../modules/shared/src/ui/FilterChipGroup'),
  ...jest.requireActual('../../../../modules/shared/src/ui/InlineNotice'),
   default: () => null }));
jest.mock('pages/products/useProductsOperatorSummary', () => ({ useProductsOperatorSummary: () => ({ isSuccess: true, data: {} }) }));
jest.mock('runtime/commercialContext', () => ({ useCommercialAccess: () => ({ isResolved: true, decide: (id: string) => ({ allowed: id !== 'demand.forecasting' || mockForecast }) }) }));

let mockForecast = true;

function LocationProbe() {
  const { pathname, search, hash } = useLocation();
  return <div data-testid="location">{pathname}{search}{hash}</div>;
}

function renderRoute(entry: string) {
  return render(<ConfigProvider><MemoryRouter initialEntries={[entry]}>
    <LifecycleRouteHost /><LocationProbe />
  </MemoryRouter></ConfigProvider>);
}

// INV-04B T27: the actual route host. Every parameter case is in stock-buying-inv04b.
describe('retired buying addresses in the FT2 route host', () => {
  it.each([
    [true, '/inventory/replenishment?filter=critical#planning', '/inventory?filter=critical&view=reorder#planning'],
    [false, '/inventory/replenishment?filter=critical#planning', '/inventory?view=low#planning'],
    [true, '/demand?filter=critical&search=merino&page=2#planning', '/inventory?filter=critical&search=merino&page=2&view=reorder#planning'],
    [true, '/demand', '/inventory?view=reorder'],
    [false, '/demand/forecast?search=merino', '/inventory?search=merino&view=low'],
    [false, '/suppliers-portal/sourcing', '/inventory?view=needs'],
    [true, '/suppliers-portal/sourcing?variantId=v1&orderId=o1', '/inventory?orderId=o1&variant=v1'],
    [true, '/inventory/intelligence#x', '/inventory#x'],
  ])('forecast %s: %s opens %s', async (forecast, from, to) => {
    mockForecast = forecast;
    renderRoute(from);
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe(to));
    expect(await screen.findByTestId('stock-page')).toBeInTheDocument();
    expect(screen.queryByTestId('purchasing-page')).toBeNull();
  });
});

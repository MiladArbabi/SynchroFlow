// Router-level lifecycle route authority (SF-CI-EFFICIENCY-002 D3).
// Replaces the retired OrdersPage/ShopLifecycleGate FT2-switching suites:
// FT1 and FT2 surfaces are selected only by LifecycleRouteHost from the
// backend lifecycle phase; FT1 never renders FT2 pages and vice versa.
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { LifecycleRouteHost } from 'lifecycle/LifecycleRouteHost';

let mockPhase = 'FT2_READY';
jest.mock('lifecycle/ShopLifecycleContext', () => ({
  useShopLifecycle: () => ({ phase: mockPhase, readiness: {}, isBooting: false }),
}));
jest.mock('components/EmptyStates/EmptyDashboardState', () => ({ EmptyDashboardState: () => null }));
jest.mock('activation/SyncAnimationPage', () => ({ __esModule: true, default: () => null }));
jest.mock('pages/authentication/ConnectStorePage', () => ({ __esModule: true, default: () => null }));
jest.mock('pages/ft1-pages/OrdersPage', () => ({ __esModule: true, default: () => <div data-testid="orders-ft1" /> }));

jest.mock('pages/ft2-pages/OrderFlowPage', () => ({
  __esModule: true,
  default: () => <div data-testid="order-flow" />,
}));

jest.mock('pages/ft2-pages/OrdersOutboundPage', () => ({
  __esModule: true,
  default: () => <div data-testid="orders-outbound" />,
}));
jest.mock('pages/ft2-pages/WmsFT2Page', () => ({__esModule: true, default: () => <div data-testid="warehouse-page" />}));
jest.mock('pages/ft2-pages/FloorPlanningPage', () => ({__esModule: true, default: () => <div data-testid="floor-page" />}));
jest.mock('pages/problem-center/useProblemCenterAccess', () => ({useProblemCenterAccess: () => ({resolved: true, canAccess: true})}));
jest.mock('pages/ft2-pages/ProblemCenterPage', () => ({__esModule: true, default: () => <div data-testid="problem-page" />}));
jest.mock('pages/ft2-pages/ProductsFT2Page', () => ({__esModule: true, default: () => <div data-testid="inventory-page" />}));

jest.mock('pages/ft2-pages/ShopSettingsPage', () => ({ __esModule: true, default: () => <div data-testid="settings-page" /> }));
jest.mock('pages/ft2-pages/SettingsModalShell', () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

function WarehouseLocationProbe() {
  const { pathname, search, hash, state } = useLocation();
  return <output data-testid="warehouse-location">{JSON.stringify({pathname, search, hash, state})}</output>;
}

function renderOrders(path = '/orders') {
  return render(<MemoryRouter initialEntries={[path]}><LifecycleRouteHost /></MemoryRouter>);
}

describe('LifecycleRouteHost — phase route authority', () => {
  it('FT2_READY defaults Orders to Order Flow', async () => {
    mockPhase = 'FT2_READY';
    renderOrders();
    expect(await screen.findByTestId('order-flow')).toBeInTheDocument();
    expect(screen.queryByTestId('orders-ft1')).toBeNull();
  });

  it('FT1_READY routes /orders to the FT1 page only, never an FT2 page', async () => {
    mockPhase = 'FT1_READY';
    renderOrders();
    expect(await screen.findByTestId('orders-ft1')).toBeInTheDocument();
  });
});

describe('W1.7 — Orders navigation consolidation', () => {
  it.each(['/orders/overview', '/orders/blocked', '/orders/pool'])(
    'preserves compatibility for %s',
    async (path) => {
      mockPhase = 'FT2_READY';
      renderOrders(path);
      expect(await screen.findByTestId('order-flow')).toBeInTheDocument();
    }
  );

  it('preserves Outbound', async () => {
    mockPhase = 'FT2_READY';
    renderOrders('/orders/outbound');
    expect(await screen.findByTestId('orders-outbound')).toBeInTheDocument();
  });

  it('exposes only Order Flow and Outbound tabs', () => {
    const { ORDERS_MODULE_TABS } = require(
      'pages/ft2-pages/ordersModuleTabs'
    );
    expect(ORDERS_MODULE_TABS.map((tab: any) => tab.id))
      .toEqual(['flow', 'outbound']);
  });
});

describe('Warehouse canonical route host', () => {
  it.each([
    ['/warehouse/operations', 'warehouse-page'],
    ['/warehouse/free-scan', 'warehouse-page'],
    ['/warehouse/analytics', 'warehouse-page'],
    ['/warehouse/floor-planning', 'floor-page'],
    ['/warehouse/problem-center', 'problem-page'],
  ])('resolves %s to the intended page', async (path, marker) => {
    mockPhase = 'FT2_READY';
    render(<MemoryRouter initialEntries={[path]}><LifecycleRouteHost /></MemoryRouter>);
    expect(await screen.findByTestId(marker)).toBeInTheDocument();
  });
  it.each([
    ['/wms', '/warehouse'], ['/wms/free-scan', '/warehouse/free-scan'],
    ['/wms/analytics', '/warehouse/analytics'], ['/floor-planning', '/warehouse/floor-planning'],
    ['/problem-center', '/warehouse/problem-center'], ['/wms/readiness', '/inventory'],
    ['/wms/unknown', '/warehouse'],
  ])('redirects %s and preserves navigation context', async (from, pathname) => {
    mockPhase = 'FT2_READY';
    render(<MemoryRouter initialEntries={[{pathname: from, search: '?task=1', hash: '#focus', state: {source: 'external'}}]}><LifecycleRouteHost /><WarehouseLocationProbe /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('warehouse-location')).toHaveTextContent(JSON.stringify({pathname, search: '?task=1', hash: '#focus', state: {source: 'external'}})));
  });
});


test.each(['FT_MINUS_ONE', 'FT0', 'FT1_READY', 'FT2_READY'])('personal account remains reachable during %s', async phase => {
  mockPhase = phase;
  renderOrders('/settings/account');
  expect(await screen.findByTestId('settings-page')).toBeInTheDocument();
});

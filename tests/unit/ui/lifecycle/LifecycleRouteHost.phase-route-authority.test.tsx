// Router-level lifecycle route authority (SF-CI-EFFICIENCY-002 D3).
// Replaces the retired OrdersPage/ShopLifecycleGate FT2-switching suites:
// FT1 and FT2 surfaces are selected only by LifecycleRouteHost from the
// backend lifecycle phase; FT1 never renders FT2 pages and vice versa.
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LifecycleRouteHost } from 'lifecycle/LifecycleRouteHost';

let mockPhase = 'FT2_READY';
jest.mock('lifecycle/ShopLifecycleContext', () => ({
  useShopLifecycle: () => ({ phase: mockPhase, readiness: {}, isBooting: false }),
}));
jest.mock('components/EmptyStates/EmptyDashboardState', () => ({ EmptyDashboardState: () => null }));
jest.mock('activation/SyncAnimationPage', () => ({ __esModule: true, default: () => null }));
jest.mock('pages/authentication/ConnectStorePage', () => ({ __esModule: true, default: () => null }));
jest.mock('pages/ft1-pages/OrdersPage', () => ({ __esModule: true, default: () => <div data-testid="orders-ft1" /> }));
jest.mock('pages/ft2-pages/OrdersFT2Page', () => ({ __esModule: true, default: () => <div data-testid="orders-ft2" /> }));

function renderOrders() {
  return render(<MemoryRouter initialEntries={['/orders']}><LifecycleRouteHost /></MemoryRouter>);
}

describe('LifecycleRouteHost — phase route authority', () => {
  it('FT2_READY routes /orders to the FT2 page only', async () => {
    mockPhase = 'FT2_READY';
    renderOrders();
    expect(await screen.findByTestId('orders-ft2')).toBeInTheDocument();
    expect(screen.queryByTestId('orders-ft1')).toBeNull();
  });

  it('FT1_READY routes /orders to the FT1 page only, never an FT2 page', async () => {
    mockPhase = 'FT1_READY';
    renderOrders();
    expect(await screen.findByTestId('orders-ft1')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('orders-ft2')).toBeNull());
  });
});

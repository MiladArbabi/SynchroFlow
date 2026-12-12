/**
 * FT1 UI Contract Tests — Order-Nexus
 * ----------------------------------
 * These tests enforce the semantic meaning of FT1 diagnostics.
 *
 * They intentionally assert COPY, not just structure, to prevent:
 * - Overconfident language
 * - Semantic drift
 * - FT2 logic leaking into FT1
 *
 * If these tests fail after a copy change, the copy is wrong.
 */

// tests/unit/ui/order-nexus/OrdersModule.ft1-scenarios.test.tsx
import { render, screen } from '@testing-library/react';
// The package default export is the ModuleEntry registration; the FT1 surface
// is the named OrdersModule export consumed by pages/ft1-pages/OrdersPage.
import {
  OrdersModule,
  useOrdersFt1Scenario,
} from '@lasyncro/order-nexus';

jest.mock('@lasyncro/order-nexus', () => {
  const actual = jest.requireActual('@lasyncro/order-nexus');
  return {
    __esModule: true,
    ...actual,
    useOrdersFt1Scenario: jest.fn(),
  };
});

describe('OrdersModule – FT1 scenario composition (diagnostic)', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('renders NO_ORDERS diagnostic surface', () => {
    (useOrdersFt1Scenario as jest.Mock).mockReturnValue('NO_ORDERS');

    render(
      <OrdersModule
        ordersIngested={0}
        hasNegativeMarginOrder={false}
        missingCostCount={0}
      />
    );

    expect(screen.getByTestId('orders-ft1-no-orders')).toBeInTheDocument();
    expect(
      screen.getByText(/We haven’t recorded any orders for this store/i)
    ).toBeInTheDocument();
  });

  it('renders LOSS diagnostic surface', () => {
    (useOrdersFt1Scenario as jest.Mock).mockReturnValue('LOSS');

    render(
      <OrdersModule
        ordersIngested={5}
        hasNegativeMarginOrder={true}
        missingCostCount={0}
      />
    );

    expect(screen.getByTestId('orders-ft1-loss')).toBeInTheDocument();
    expect(
      screen.getByText(/One or more orders appear to be losing money based on current cost and revenue data./i)
    ).toBeInTheDocument();
  });

  it('renders UNCERTAIN diagnostic surface', () => {
    (useOrdersFt1Scenario as jest.Mock).mockReturnValue('UNCERTAIN');

    render(
      <OrdersModule
        ordersIngested={5}
        hasNegativeMarginOrder={false}
        missingCostCount={2}
      />
    );

    expect(screen.getByTestId('orders-ft1-uncertain')).toBeInTheDocument();
    expect(
      screen.getByText(/profitability cannot be determined yet/i)
    ).toBeInTheDocument();
  });

  it('renders HEALTHY diagnostic surface', () => {
    (useOrdersFt1Scenario as jest.Mock).mockReturnValue('HEALTHY');

    render(
      <OrdersModule
        ordersIngested={10}
        hasNegativeMarginOrder={false}
        missingCostCount={0}
      />
    );

    expect(screen.getByTestId('orders-ft1-healthy')).toBeInTheDocument();
    expect(
      screen.getByText(/No negative margins were detected in the available order data./i)
    ).toBeInTheDocument();
  });
});

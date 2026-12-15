// SF-UX-MAP-CONSOLIDATION-001
// Spatial inspection ownership transferred to Overview.
// Replacement coverage:
// - OverviewFT2Page.stock-inspection.test.tsx
// - overviewMapStock.test.ts
// - OverviewFT2Page.mapInspection.test.tsx
// Inventory retains its own export and map-removal contracts.

import React from 'react';
import { render, screen } from '@testing-library/react';

const mockNavigate = jest.fn();
const mockCanvas = jest.fn();

jest.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  Routes: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  Route: ({ path, element }: { path: string; element: React.ReactNode }) =>
    path === '/' ? <>{element}</> : null,
  Navigate: () => null,
}));

// The module only leases the primary slot; render mapContent so the real
// page-built canvas element mounts.
jest.mock('@lasyncro/products', () => ({
  ProductsModuleFT2: (props: Record<string, unknown>) => (
    <div data-testid="products-module-ft2">{props.mapContent as React.ReactNode}</div>
  ),
}), { virtual: true });

jest.mock('@lasyncro/shared/ui', () => ({
  __esModule: true,
  IsometricCanvas: (props: Record<string, unknown>) => {
    mockCanvas(props);
    return null;
  },
}));

jest.mock('components/ModuleTabBar', () => ({ ModuleTabBar: () => null }));
jest.mock('components/CommercialGate', () => ({
  CommercialGate: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
const mockExportDrawer = jest.fn((_props: Record<string, unknown>) => null);
jest.mock('components/ExportDrawer', () => ({ ExportDrawer: (props: Record<string, unknown>) => mockExportDrawer(props) }));
jest.mock('pages/ft2-pages/ProductsCatalogPage', () => ({ __esModule: true, default: () => null }));
jest.mock('pages/ft2-pages/ProductsCostsPage', () => ({ __esModule: true, default: () => null }));
jest.mock('pages/ft2-pages/ProductsWmsReadinessPage', () => ({ __esModule: true, default: () => null }));

jest.mock('contexts/EntitlementsContext', () => ({
  useEntitlements: () => ({ displayCurrency: 'USD', locale: 'en-US', tier: 'growth', hasResolved: true }),
}));
jest.mock('hooks/useExchangeRates', () => ({ useExchangeRates: () => ({ rates: {} }) }));

jest.mock('runtime/commercialContext', () => ({
  __esModule: true,
  useCommercialAccess: () => ({
    context: { tier: 'growth', modules: new Set<string>(), flags: new Set<string>() },
    isResolved: true,
    decide: () => ({ allowed: true, reason: 'ALLOWED' }),
  }),
}));

jest.mock('pages/products/useProductsFt2Snapshot', () => ({
  useProductsFt2Snapshot: () => ({ isSuccess: true, data: {} }),
}));
jest.mock('pages/products/useProductsFt2Adapter', () => ({
  mapProductsFt2Props: () => ({
    context: {
      period: { from: '2026-08-01', to: '2026-08-31' },
      productsObserved: 10,
      variantsObserved: 12,
      productsWithSkuCount: 12,
      productsWithoutSkuCount: 0,
      statusCounts: null,
    },
    dataFreshness: null,
    outcome: null,
    operationalCounts: null,
  }),
}));
jest.mock('pages/products/useProductsOperatorSummary', () => ({
  useProductsOperatorSummary: () => ({
    isSuccess: true,
    data: { sellability: { sellable: 5, blocked: 0, blockedReasons: {} } },
  }),
}));

import ProductsFT2Page from 'pages/ft2-pages/ProductsFT2Page';



const mockFloorPlanning = jest.fn();
const mockGridOccupancy = jest.fn();

jest.mock('pages/floor-planning/useFloorPlanning', () => ({
  useFloorPlanning: (...args: unknown[]) => mockFloorPlanning(...args),
}));

jest.mock('pages/floor-planning/useWarehouseGrid', () => ({
  useWarehouseGridOccupancy: (...args: unknown[]) => mockGridOccupancy(...args),
}));

beforeEach(() => {
  jest.clearAllMocks();
});

describe('Inventory after Overview map consolidation', () => {
  it('does not render a redundant canvas or acquire map-only data', () => {
    render(<ProductsFT2Page />);

    expect(mockCanvas).not.toHaveBeenCalled();
    expect(mockFloorPlanning).not.toHaveBeenCalled();
    expect(mockGridOccupancy).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', {
      name: 'Edit floor map →',
    })).toBeNull();
  });

  it('keeps the Inventory ExportDrawer scoped to the products report', () => {
    render(<ProductsFT2Page />);

    expect(mockExportDrawer).toHaveBeenCalled();

    const calls = mockExportDrawer.mock.calls;
    expect(calls[calls.length - 1][0].reportIds).toEqual(['products']);
  });
});

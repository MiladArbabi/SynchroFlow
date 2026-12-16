// tests/unit/ui/commercial-access/inventory-live-map-commercial-access.test.tsx
//
// INV-UX-01 Slice 2B — Inventory live-map commercial access
// =========================================================
// Behavioral (jsdom) proof for the /inventory Intelligence map surface.
//
// Proves AUTHORITY, not a claim about the current canonical policy: each
// scenario constructs a deliberate disagreement between the legacy tier and a
// mocked canonical inventory.live_map AccessDecision, then asserts the
// canonical decision wins. Mirrors
// tests/unit/ui/commercial-access/overview-live-map-commercial-access.test.tsx.
//
// The decision source is mocked at its public boundary (runtime/
// commercialContext's useCommercialAccess) rather than re-implementing
// commercial policy locally.

import React from 'react';
import { render, screen } from '@testing-library/react';

const mockNavigate = jest.fn();
const mockUseFloorPlanning = jest.fn();
const mockUseWarehouseGridOccupancy = jest.fn();

// Exposes what the production page cannot otherwise be observed through:
// whether mapContent was supplied, and whether the authoritative operator
// facts still reached the module while the map was denied.
const mockProductsModuleFT2 = jest.fn((props: Record<string, unknown>) => (
  <div>
    <div data-testid="operator-summary-prop">
      {props.operatorSummary ? 'present' : 'missing'}
    </div>
    <div data-testid="inventory-state-suppressed-prop">
      {String(props.suppressInventoryState)}
    </div>
    <div data-testid="map-content">{(props.mapContent as React.ReactNode) ?? null}</div>
  </div>
));

jest.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  Routes: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  // Only the "/" Intelligence child is exercised here. Rendering every child
  // route would defeat the point of the boundary under test.
  Route: ({ path, element }: { path: string; element: React.ReactNode }) =>
    path === '/' ? <>{element}</> : null,
  Navigate: () => null,
}));

jest.mock('../../../../modules/products/src/ui/pages/ProductsModuleFT2', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => mockProductsModuleFT2(props),
}));

jest.mock('@lasyncro/shared/ui', () => ({
  IsometricCanvas: () => <div data-testid="live-map" />,
}));

jest.mock('components/ModuleTabBar', () => ({
  ModuleTabBar: () => null,
}));

// The inventory.core parent gate is a separate contract; this file is about
// inventory.live_map only, so the gate is transparent here.
jest.mock('components/CommercialGate', () => ({
  CommercialGate: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock('components/ExportDrawer', () => ({
  ExportDrawer: () => null,
}));

jest.mock('pages/ft2-pages/ProductsCatalogPage', () => ({ __esModule: true, default: () => null }));
jest.mock('pages/ft2-pages/ProductsCostsPage', () => ({ __esModule: true, default: () => null }));
jest.mock('pages/ft2-pages/ProductsWmsReadinessPage', () => ({ __esModule: true, default: () => null }));

// Legacy tier source — set per test, deliberately disagreeing with the mocked
// canonical decision below.
let mockTier: 'starter' | 'core' | 'growth' | 'scale' = 'growth';
jest.mock('contexts/EntitlementsContext', () => ({
  useEntitlements: () => ({
    displayCurrency: 'USD',
    locale: 'en-US',
    tier: mockTier,
    hasResolved: true,
  }),
}));

jest.mock('hooks/useExchangeRates', () => ({
  useExchangeRates: () => ({ rates: {} }),
}));

// Controlled canonical decision — set per test, mocked at the shared adapter's
// public boundary, never re-deriving tier/module/feature policy locally.
let mockDecide: (capabilityId: string) => {
  allowed: boolean;
  reason: string;
  requiredTier?: string;
};
jest.mock('runtime/commercialContext', () => ({
  __esModule: true,
  useCommercialAccess: () => ({
    context: { tier: mockTier, modules: new Set<string>(), flags: new Set<string>() },
    isResolved: true,
    decide: (capabilityId: string) => mockDecide(capabilityId),
  }),
}));

// The enabled argument is captured at this boundary so the test can prove
// floor-geometry and occupancy ACQUISITION are gated by the same canonical
// decision — not merely that the rendered map slot is hidden.
jest.mock('pages/floor-planning/useFloorPlanning', () => ({
  useFloorPlanning: (enabled?: boolean) => mockUseFloorPlanning(enabled),
}));

jest.mock('pages/floor-planning/useWarehouseGrid', () => ({
  useWarehouseGridOccupancy: (enabled?: boolean) => mockUseWarehouseGridOccupancy(enabled),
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

const ALLOW = { allowed: true, reason: 'ALLOWED' as const };
const DENY_TIER_TOO_LOW = (requiredTier: string) => ({
  allowed: false, reason: 'TIER_TOO_LOW' as const, requiredTier,
});

/** hasPlacedFloor === true — a zone carrying real geometry. */
const PLACED_FLOOR = {
  data: {
    zones: [
      {
        location_code: 'A-1',
        type: 'bin',
        active: true,
        position_x: 1,
        position_y: 1,
        zone_type: 'pick',
      },
    ],
  },
  isLoading: false,
  isError: false,
  refetch: jest.fn(),
};

beforeEach(() => {
  jest.clearAllMocks();
  mockUseFloorPlanning.mockReturnValue(PLACED_FLOOR);
  mockUseWarehouseGridOccupancy.mockReturnValue({
    data: { occupancy: {} },
    isLoading: false,
    isError: false,
  });
});

// ===========================================================================
// INVLM-A — canonical DENY (the Core shape): teaser wins, no map acquisition
// ===========================================================================

describe('Inventory — consolidated dashboard map ownership', () => {
  it.each(['starter', 'core', 'growth', 'scale'] as const)(
    'preserves inventory intelligence without map acquisition at %s',
    (tier) => {
      mockTier = tier;

      for (const decision of [ALLOW, DENY_TIER_TOO_LOW('growth')]) {
        mockDecide = () => decision;
        const { unmount } = render(<ProductsFT2Page />);

        expect(screen.getByTestId('map-content')).toBeEmptyDOMElement();
        expect(screen.getByTestId('operator-summary-prop')).toHaveTextContent('present');
        expect(screen.getByTestId('inventory-state-suppressed-prop')).toHaveTextContent('false');
        expect(screen.queryByTestId('live-map')).not.toBeInTheDocument();

        expect(mockUseFloorPlanning).not.toHaveBeenCalled();
        expect(mockUseWarehouseGridOccupancy).not.toHaveBeenCalled();

        unmount();
      }
    }
  );
});

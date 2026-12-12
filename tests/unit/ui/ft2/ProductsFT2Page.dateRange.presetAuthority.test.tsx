// tests/unit/ui/ft2/ProductsFT2Page.dateRange.presetAuthority.test.tsx

import React from 'react';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { renderWithProviders } from 'test-utils';
import ProductsFT2Page from 'pages/ft2-pages/ProductsFT2Page';

// SF-CI-EFFICIENCY-002 F: full-shape entitlements (useCommercialAccess reads snapshot/hasResolved).
jest.mock('contexts/EntitlementsContext', () => ({ useEntitlements: () => require('../__fixtures__/shellStubs').entitlements({ tier: 'growth' }) }));

// ─────────────────────────────────────────────
// Global spy (explicit, no jest hoisting traps)
// ─────────────────────────────────────────────
beforeEach(() => {
  (globalThis as any).__productsSnapshotSpy = jest.fn();
});

afterEach(() => {
  delete (globalThis as any).__productsSnapshotSpy;
});

// ─────────────────────────────────────────────
// Auth mock (FT2 requires auth boundary)
// ─────────────────────────────────────────────
jest.mock('contexts/AuthContext', () => ({
  // ProductsFT2Page reads role via useContext(AuthContext); null fails closed.
  AuthContext: require('react').createContext(null),
  useAuth: () => ({
    user: { id: 'test-user' },
    isAuthenticated: true,
    logout: jest.fn(),
  }),
}));

// ─────────────────────────────────────────────
// Snapshot hook mock — authority inspection point
// ─────────────────────────────────────────────
jest.mock('pages/products/useProductsFt2Snapshot', () => ({
  useProductsFt2Snapshot: (range: any) => {
    (globalThis as any).__productsSnapshotSpy(range);

    return {
      isSuccess: true,
      data: {
        context: {
          period: {
            from: 'BACKEND_FROM',
            to: 'BACKEND_TO',
          },
          productsObserved: 10,
        },
        outcome: { status: 'positive' },
        trend: { direction: 'up' },
        signals: {
          catalog: 'ok',
          skuCoverage: 'ok',
          variantComplexity: 'simple',
        },
      },
    };
  },
}));

// ─────────────────────────────────────────────
// Test
// ─────────────────────────────────────────────

// SF-CI-EFFICIENCY-002 A7: live range contract, independent of any range UI.
// The page owns a semantic preset range and passes it unchanged to its data
// queries; concrete dates are never synthesised on the client.
jest.mock('pages/products/useProductsOperatorSummary', () => ({
  useProductsOperatorSummary: (range: any) => {
    (globalThis as any).__productsOperatorSpy?.(range);
    return { isSuccess: true, data: undefined };
  },
}));

describe('ProductsFT2Page — live data-query range contract', () => {
  it('passes the semantic past_30_days preset (no concrete dates) to snapshot and operator queries', () => {
    (globalThis as any).__productsOperatorSpy = jest.fn();
    renderWithProviders(<ProductsFT2Page />);
    const snap = (globalThis as any).__productsSnapshotSpy.mock.calls;
    const op = (globalThis as any).__productsOperatorSpy.mock.calls;
    expect(snap.length).toBeGreaterThan(0);
    expect(op.length).toBeGreaterThan(0);
    for (const [range] of [...snap, ...op]) {
      expect(range).toEqual(expect.objectContaining({ preset: 'past_30_days', from: null, to: null }));
    }
    delete (globalThis as any).__productsOperatorSpy;
  });
});

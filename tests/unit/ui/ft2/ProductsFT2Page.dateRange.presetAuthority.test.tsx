// tests/unit/ui/ft2/ProductsFT2Page.dateRange.presetAuthority.test.tsx

import React from 'react';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { renderWithProviders } from 'test-utils';
import ProductsFT2Page from 'pages/ft2-pages/ProductsFT2Page';

// SF-CI-EFFICIENCY-002 F: full-shape entitlements (useCommercialAccess reads snapshot/hasResolved).
jest.mock('contexts/EntitlementsContext', () => ({ useEntitlements: () => require('../__fixtures__/shellStubs').entitlements({ tier: 'growth' }) }));

jest.mock('contexts/AuthContext', () => ({
  AuthContext: require('react').createContext(null),
  useAuth: () => ({ user: { id: 'test-user' }, isAuthenticated: true, logout: jest.fn() }),
}));
jest.mock('pages/ft2-pages/ProductsCatalogPage', () => ({ __esModule: true, default: () => null }));
jest.mock('pages/products/useProductsOperatorSummary', () => ({
  useProductsOperatorSummary: (range: unknown) => {
    mockSummary(range);
    return { isLoading: true };
  },
}));
jest.mock('api/axiosConfig', () => ({
  axiosInstance: { get: jest.fn(async () => ({ data: { rows: [], counts: { needs: 0 } } })) },
}));
const mockSummary = jest.fn();

it('Stock totals send the semantic preset without synthesizing dates', async () => {
  renderWithProviders(<ProductsFT2Page />, { routerProps: { initialEntries: ['/'] } });
  await userEvent.click(await screen.findByRole('button', { name: 'Totals' }));
  expect(mockSummary).toHaveBeenCalledWith({ preset: 'past_30_days', from: null, to: null });
});

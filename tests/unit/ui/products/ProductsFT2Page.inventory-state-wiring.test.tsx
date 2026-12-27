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
  useCommercialAccess: () => ({ isResolved: true, decide: () => ({ allowed: true, reason: 'ALLOWED' }) }),
}));
jest.mock('components/ExportDrawer', () => ({ ExportDrawer: () => null }));
jest.mock('api/axiosConfig', () => ({
  axiosInstance: { get: jest.fn(async () => ({ data: { rows: [], counts: { needs: 0 }, total: 0 } })) },
}));

function showStock() {
  return renderWithProviders(<ProductsFT2Page />, { routerProps: { initialEntries: ['/'] } });
}

// The operator summary owns shop totals. The separate inventory-state-read-model
// integration suite distinguishes no recorded truth from explicit zero.
const mockSummary = jest.fn();
jest.mock('pages/products/useProductsOperatorSummary', () => ({
  useProductsOperatorSummary: () => ({ data: mockSummary() }),
}));

const state = { onHandUnits: 30, availableUnits: 21, reservedUnits: 9, noValidPickLocationCount: 3 };
const sellability = { blockedReasons: { noInventory: 4, phantom: 2 } };

function totals(data: object) {
  mockSummary.mockReturnValue(data);
  showStock();
  fireEvent.click(screen.getByRole('button', { name: 'Totals' }));
  return within(screen.getByRole('region', { name: 'Totals' }));
}

it('maps the four inventory figures and both blocked reasons independently', () => {
  const panel = totals({ inventoryState: state, sellability });
  for (const [label, expected] of [
    ['On hand', '30'], ['Available', '21'], ['Reserved', '9'],
    ['Items without a pick location', '3'], ['Items not received', '4'], ['Items below zero', '2'],
  ]) {
    expect(panel.getByText(label).parentElement).toHaveTextContent(expected);
  }
});

it('a missing read model gives an unavailable state, never fabricated zeros', () => {
  const panel = totals({ sellability });
  expect(panel.getByRole('alert')).toHaveTextContent('Totals could not be loaded');
  expect(panel.queryByText('0')).toBeNull();
});

it('null figures stay unknown and explicit zero stays visible', () => {
  const panel = totals({ inventoryState: { ...state, onHandUnits: null, reservedUnits: 0 }, sellability });
  expect(panel.getByText('On hand').parentElement).toHaveTextContent('Unknown');
  expect(panel.getByText('Reserved').parentElement).toHaveTextContent('0');
});

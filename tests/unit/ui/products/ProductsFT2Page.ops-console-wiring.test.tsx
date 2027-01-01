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

import { ConfigProvider } from 'contexts/ConfigContext';
import useConfig from 'hooks/useConfig';

const mockSummary = jest.fn();
jest.mock('pages/products/useProductsOperatorSummary', () => ({
  useProductsOperatorSummary: () => ({ data: mockSummary() }),
}));

function SetConsole() {
  const { dispatch } = useConfig();
  return <>
    <button onClick={() => dispatch({ type: 'SET_OPS_CONSOLE', payload: true })}>open console</button>
    <button onClick={() => dispatch({ type: 'SET_OPS_CONSOLE', payload: false })}>close console</button>
  </>;
}

it.each([[4, '4'], [undefined, 'Unavailable']] as const)('the inventory Pulse withdraws for the Ops Console and returns (not received: %s)', (noInventory, expected) => {
  mockSummary.mockReturnValue({ inventoryState: { onHandUnits: 9 }, sellability: { blockedReasons: { noInventory } } });
  renderWithProviders(<ConfigProvider><SetConsole /><ProductsFT2Page /></ConfigProvider>);
  const list = screen.getByRole('region', { name: 'Stock items' });
  fireEvent.click(screen.getByText('open console'));
  expect(screen.queryByRole('region', { name: 'Inventory state' })).toBeNull();
  expect(screen.getByRole('region', { name: 'Stock items' })).toBe(list);
  fireEvent.click(screen.getByText('close console'));
  expect(screen.getByText('Items not received').parentElement).toHaveTextContent(expected);
  expect(within(list).queryByRole('button', { name: /console/i })).toBeNull();
});

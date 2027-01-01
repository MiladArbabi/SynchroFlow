// MAP-05 G7 — the warehouse display is always dark, so its map is too, whatever theme the browser has.
import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mockGet = jest.fn();
jest.mock('axios', () => {
  const actual = jest.requireActual('axios');
  return { __esModule: true, ...actual, default: { ...actual.default, create: () => ({ get: (...args: unknown[]) => mockGet(...args), post: jest.fn() }) } };
});
jest.mock('@lasyncro/shared/ui', () => ({ IsometricCanvas: () => <div data-testid="map" /> }));

import WmsDisplayPage from '../../../../apps/frontend/src/pages/display/WmsDisplayPage';

it.each(['light', 'dark'])('draws the map in the dark scheme when the browser uses %s', async (scheme) => {
  document.documentElement.setAttribute('data-color-scheme', scheme);
  mockGet.mockResolvedValue({ data: { zones: [{ location_code: 'PICK-01', type: 'bin', position_x: 1, position_y: 1 }] } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { unmount } = render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/warehouse/analytics/display?token=t']}><WmsDisplayPage /></MemoryRouter></QueryClientProvider>);
  const map = await screen.findByTestId('map');
  const scope = map.closest('[data-color-scheme]');
  expect(scope).not.toBe(document.documentElement);
  expect(scope).toHaveAttribute('data-color-scheme', 'dark');
  // The browser's own theme is left alone.
  expect(document.documentElement).toHaveAttribute('data-color-scheme', scheme);
  unmount();
  document.documentElement.removeAttribute('data-color-scheme');
});

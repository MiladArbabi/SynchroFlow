//tests/unit/ui/lifecycle/LifecycleProvider.ft2-hard-refresh.test.tsx
//
// Hard-refresh guarantee under backend lifecycle authority:
// an FT2 shop restores directly to FT2_READY from /api/v1/lifecycle,
// never from browser storage and without passing FT0 or FT1.

import React from 'react';
import { render, waitFor } from '@testing-library/react';

import { LifecycleProvider } from 'lifecycle/LifecycleProvider';
import { ShopLifecycleContext } from 'lifecycle/ShopLifecycleContext';

jest.mock('contexts/integration', () => ({
  useIntegration: () => ({
    bootResolved: true,
    existence: 'EXISTS',
    hasIntegration: true,
    syncStatus: 'COMPLETED',
    refresh: jest.fn(),
  }),
}));

jest.mock('contexts/AuthContext', () => ({
  useAuth: () => ({ user: { shop_id: 1 }, isLoading: false }),
}));

jest.mock('lifecycle/useOnboardingReadiness', () => ({
  useOnboardingReadiness: () => ({ data: { ft1: { isComplete: true } } }),
}));

jest.mock('api/axiosConfig', () => ({
  axiosInstance: {
    get: jest.fn((url: string) => {
      if (url === '/api/v1/lifecycle') return Promise.resolve({ data: { phase: 'FT2_READY' } });
      return Promise.resolve({ data: {} });
    }),
  },
}));

describe('LifecycleProvider — FT2 hard refresh restore', () => {
  afterEach(() => localStorage.clear());

  it('restores directly to FT2_READY from backend lifecycle without passing FT0 or FT1', async () => {
    const observed: string[] = [];

    function Probe() {
      const ctx = React.useContext(ShopLifecycleContext);
      if (observed[observed.length - 1] !== ctx.phase) observed.push(ctx.phase);
      return null;
    }

    render(
      <LifecycleProvider>
        <Probe />
      </LifecycleProvider>
    );

    await waitFor(() => expect(observed[observed.length - 1]).toBe('FT2_READY'));
    expect(observed).not.toContain('FT0_PREPARING');
    expect(observed).not.toContain('FT1_READY');
  });
});

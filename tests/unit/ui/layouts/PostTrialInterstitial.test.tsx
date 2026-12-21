import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

let mockRole = 'owner';
let mockShopId: number | null = 11;
let mockTrialExpiry: {
  transitionId: string;
  expiredAt: string;
} | null;

jest.mock('contexts/AuthContext', () => ({
  useAuth: () => ({ user: { role: mockRole } }),
}));

jest.mock('contexts/EntitlementsContext', () => ({
  useEntitlements: () => ({
    shopId: mockShopId,
    trialExpiry: mockTrialExpiry,
  }),
}));

import PostTrialInterstitial from 'components/PostTrialInterstitial';

function LocationProbe() {
  const location = useLocation();
  return (
    <div data-testid="location-probe">
      {JSON.stringify({
        pathname: location.pathname,
        background: location.state?.backgroundLocation?.pathname ?? null,
      })}
    </div>
  );
}

function tree(show = true) {
  return (
    <MemoryRouter initialEntries={['/overview']}>
      <PostTrialInterstitial show={show} />
      <LocationProbe />
    </MemoryRouter>
  );
}

function locationState() {
  return JSON.parse(screen.getByTestId('location-probe').textContent ?? '{}');
}

beforeEach(() => {
  localStorage.clear();
  mockRole = 'owner';
  mockShopId = 11;
  mockTrialExpiry = {
    transitionId: '101',
    expiredAt: new Date(Date.now() - 86400000).toISOString(),
  };
});

afterEach(() => {
  localStorage.clear();
});

describe('F4-R03 authoritative expiry feedback', () => {
  it('opens when authoritative expiry arrives asynchronously', () => {
    const view = render(tree(false));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    view.rerender(tree(true));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('requires workspace and transition identity', () => {
    mockTrialExpiry = null;
    const view = render(tree());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    mockTrialExpiry = {
      transitionId: '101',
      expiredAt: new Date().toISOString(),
    };
    mockShopId = null;
    view.rerender(tree());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('dismisses without navigation and persists across remounts', () => {
    const view = render(tree());

    fireEvent.click(screen.getByTestId('post-trial-dismiss'));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(locationState().pathname).toBe('/overview');

    view.unmount();
    render(tree());

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('does not transfer dismissal between workspaces or transitions', () => {
    const view = render(tree());
    fireEvent.click(screen.getByTestId('post-trial-dismiss'));

    mockShopId = 22;
    view.rerender(tree());
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    mockShopId = 11;
    view.rerender(tree());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    mockTrialExpiry = {
      transitionId: '102',
      expiredAt: new Date().toISOString(),
    };
    view.rerender(tree());
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('preserves owner Billing Settings navigation', () => {
    render(tree());
    fireEvent.click(screen.getByTestId('post-trial-view-plans'));

    expect(locationState()).toEqual({
      pathname: '/settings/billing',
      background: '/overview',
    });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('provides Admin feedback without a billing action', () => {
    mockRole = 'admin';
    render(tree());

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByTestId('post-trial-view-plans'))
      .not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('post-trial-dismiss'));
    expect(locationState().pathname).toBe('/overview');
  });

  it('withdraws feedback when expiry authority is withdrawn', () => {
    const view = render(tree());
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    mockTrialExpiry = null;
    view.rerender(tree(false));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

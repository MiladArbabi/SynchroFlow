import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

type Tier = 'starter' | 'core' | 'growth' | 'scale';

let mockTier: Tier = 'growth';
let mockRole: 'owner' | 'admin' | 'operator' = 'owner';
let mockTrialEndsAt: string | null = null;
let mockEntitlementsLoading = false;
let mockCommercialResolved = true;
let mockSubscriptionStatus: string | null = 'trialing';
let mockBillingProvider: 'stripe' | 'shopify' | null = 'shopify';
let mockEntitlementsResolved = true;
let mockEntitlementsError: string | null = null;

jest.mock('runtime/useResolvedNavigation', () => ({
  useResolvedNavigation: () => ({ groups: [] }),
}));

jest.mock('runtime/useModuleHealth', () => ({
  useModuleHealth: () => new Map(),
}));

jest.mock('pages/alerts/useAlerts', () => ({
  useAlerts: () => ({ data: undefined }),
}));

jest.mock('contexts/AuthContext', () => ({
  useAuth: () => ({
    user: {
      role: mockRole,
      first_name: 'Milad',
      last_name: '',
      email: 'contact@lasyncro.com',
    },
    logout: jest.fn(),
  }),
}));

jest.mock('runtime/commercialContext', () => ({
  useCommercialAccess: () => ({
    context: {
      tier: mockTier,
      modules: new Set<string>(),
      flags: new Set<string>(),
    },
    isResolved: mockCommercialResolved,
    decide: jest.fn(),
  }),
}));

jest.mock('contexts/EntitlementsContext', () => ({
  useEntitlements: () => ({
    subscriptionStatus: mockSubscriptionStatus,
    trialEndsAt: mockTrialEndsAt,
    isLoading: mockEntitlementsLoading,
    billingProvider: mockBillingProvider,
    hasResolved: mockEntitlementsResolved,
    error: mockEntitlementsError,
  }),
}));

jest.mock('api/axiosConfig', () => ({
  axiosInstance: { post: jest.fn() },
}));

jest.mock('ui-component/third-party/SimpleBar', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="module-scroll">{children}</div>
  ),
}));

jest.mock('components/UpgradePrompt', () => ({
  UpgradePrompt: () => null,
}));

jest.mock('components/ThemeToggle', () => ({
  ThemeToggle: () => <div data-testid="theme-toggle" />,
}));

import SidenavContent from 'layouts/AppLayout/SidenavContent';

// SF-CI-EFFICIENCY-002 F: shared shell-child stubs (see __fixtures__/shellStubs).
jest.mock('components/ShopifyConnectionBadge/ShopifyConnectionBadge', () => require('../__fixtures__/shellStubs').shopifyConnectionBadge);

function LocationProbe() {
  const location = useLocation();
  const state = location.state as
    | { backgroundLocation?: { pathname?: string } }
    | null;

  return (
    <div data-testid="location-probe">
      {JSON.stringify({
        pathname: location.pathname,
        backgroundPathname: state?.backgroundLocation?.pathname ?? null,
      })}
    </div>
  );
}

function renderSidenav(
  sidenavState: 'EXPANDED' | 'COMPACT' = 'EXPANDED',
) {
  return render(
    <MemoryRouter initialEntries={['/overview']}>
      <SidenavContent
        brandName="LaSyncro"
        routes={[]}
        sidenavState={sidenavState}
        isConnected
        isFt2Ready
      />
      <LocationProbe />
    </MemoryRouter>,
  );
}

function billingCard(): HTMLElement {
  return screen.getByTestId('sidenav-billing-card');
}

function locationState() {
  return JSON.parse(
    screen.getByTestId('location-probe').textContent ?? '{}',
  );
}

function setRemainingDays(days: number) {
  mockTrialEndsAt = new Date(Date.now() + days * 86400000).toISOString();
}

beforeEach(() => {
  mockTier = 'growth';
  mockRole = 'owner';
  mockCommercialResolved = true;
  mockSubscriptionStatus = 'trialing';
  mockBillingProvider = 'shopify';
  mockEntitlementsResolved = true;
  mockEntitlementsError = null;
  mockEntitlementsLoading = false;
  setRemainingDays(10);
});

describe('F4-R02 state-aware commercial card', () => {
  it.each([
    [14, 'neutral'],
    [8, 'neutral'],
    [7, 'awareness'],
    [4, 'awareness'],
    [3, 'warning'],
    [2, 'warning'],
    [1, 'urgent'],
    [0.25, 'urgent'],
  ])('classifies %s remaining days as %s', (days, urgency) => {
    setRemainingDays(days);
    renderSidenav();

    expect(billingCard()).toHaveAttribute('data-billing-state', 'trial');
    expect(screen.getByTestId('sidenav-billing-description'))
      .toHaveAttribute('data-trial-urgency', urgency);
  });

  it.each([null, 'invalid', '2000-01-01T00:00:00Z'])(
    'does not present a valid countdown for deadline %s',
    (deadline) => {
      mockTrialEndsAt = deadline;
      renderSidenav();

      expect(screen.queryByTestId('sidenav-billing-card')).toBeNull();
    },
  );

  it('distinguishes Basic from billing recovery', () => {
    mockTier = 'starter';
    mockSubscriptionStatus = 'active';
    renderSidenav();

    expect(billingCard()).toHaveAttribute('data-billing-state', 'basic');
  });

  it.each([
    ['core', 'stripe'],
    ['growth', 'shopify'],
    ['scale', 'shopify'],
  ] as const)('recognizes active paid %s through %s', (tier, provider) => {
    mockTier = tier;
    mockSubscriptionStatus = 'active';
    mockBillingProvider = provider;
    renderSidenav();

    expect(billingCard()).toHaveAttribute('data-billing-state', 'paid');
  });

  it('distinguishes unresolved paid provider from active paid billing', () => {
    mockSubscriptionStatus = 'active';
    mockBillingProvider = null;
    renderSidenav();

    expect(billingCard()).toHaveAttribute('data-billing-state', 'recovery');
  });

  it.each(['past_due', 'unpaid', 'canceled'])(
    'recognizes paid subscription recovery for %s',
    (status) => {
      mockTier = 'core';
      mockSubscriptionStatus = status;
      renderSidenav();

      expect(billingCard()).toHaveAttribute('data-billing-state', 'recovery');
    },
  );

  it.each(['trial', 'basic', 'paid', 'recovery'])(
    'preserves owner billing navigation for %s',
    (state) => {
      if (state !== 'trial') mockSubscriptionStatus = 'active';
      if (state === 'basic') mockTier = 'starter';
      if (state === 'recovery') mockSubscriptionStatus = 'past_due';

      renderSidenav();
      expect(billingCard()).toHaveAttribute('data-billing-state', state);
      fireEvent.click(billingCard());

      expect(locationState()).toEqual({
        pathname: '/settings/billing',
        backgroundPathname: '/overview',
      });
    },
  );

  it('shows Admin trial information without billing navigation', () => {
    mockRole = 'admin';
    setRemainingDays(3);
    renderSidenav();

    const card = billingCard();
    expect(card).toHaveAttribute('role', 'group');
    expect(card).not.toHaveAttribute('tabindex');
    expect(card.tagName).toBe('DIV');
    expect(card).not.toHaveClass('MuiButtonBase-root');
    expect(screen.getByTestId('sidenav-billing-description'))
      .toHaveAttribute('data-trial-urgency', 'warning');

    fireEvent.click(card);
    fireEvent.keyDown(card, { key: 'Enter' });
    fireEvent.keyUp(card, { key: 'Enter' });

    expect(locationState().pathname).toBe('/overview');
  });

  it('does not expose the commercial card to operators', () => {
    mockRole = 'operator';
    renderSidenav();

    expect(screen.queryByTestId('sidenav-billing-card')).not.toBeInTheDocument();
  });

  it.each([
    'commercial-unresolved',
    'entitlements-unresolved',
    'error',
    'loading',
    'missing-status',
    'compact',
  ])('suppresses the card for %s', (condition) => {
    if (condition === 'commercial-unresolved') mockCommercialResolved = false;
    if (condition === 'entitlements-unresolved') mockEntitlementsResolved = false;
    if (condition === 'error') mockEntitlementsError = 'unavailable';
    if (condition === 'loading') mockEntitlementsLoading = true;
    if (condition === 'missing-status') mockSubscriptionStatus = null;

    renderSidenav(condition === 'compact' ? 'COMPACT' : 'EXPANDED');

    expect(screen.queryByTestId('sidenav-billing-card')).not.toBeInTheDocument();
  });

  it('preserves placement outside module scrolling and before footer controls', () => {
    renderSidenav();

    const card = billingCard();
    const scroll = screen.getByTestId('module-scroll');
    const theme = screen.getByTestId('theme-toggle');

    expect(scroll).not.toContainElement(card);
    expect(Boolean(
      card.compareDocumentPosition(theme) & Node.DOCUMENT_POSITION_FOLLOWING,
    )).toBe(true);
  });
});

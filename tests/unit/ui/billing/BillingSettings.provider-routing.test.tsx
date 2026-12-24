import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { advanceSessionGeneration } from 'utils/authStore';
import BillingSettings, { __billingSettingsTestHooks } from 'pages/account-settings/BillingSettings';

const mockPost = jest.fn();
let mockEligibility: { eligible: boolean; error?: string } | undefined;
let mockActorId = 1;
let mockShopId = 1;
let mockRole = 'owner';
let mockCanManage = true;
let mockBillingProvider: 'stripe' | 'shopify' | null = null;
let mockUsage = {
  tier: 'core',
  ingested_orders: 0,
  shipped_orders: 1500,
  processed_orders: 1500,
  included_allowance: 2000,
  remaining_included: 500,
  usage_percent: 75,
  overage_units: 0,
  overage_rate_cents: 8,
  estimated_overage_cents: 0,
  period_starts_at: '2026-09-01T00:00:00Z',
  period_ends_at: '2026-10-01T00:00:00Z',
};

jest.mock('contexts/EntitlementsContext', () => ({
  useEntitlements: () => ({
    tier: 'starter',
    billingCurrency: 'USD',
  }),
}));

jest.mock('contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: mockActorId, shop_id: mockShopId, role: mockRole } }),
}));

jest.mock('hooks/useBillingUsage', () => ({
  useBillingUsage: () => ({ data: mockUsage }),
}));

jest.mock('api/axiosConfig', () => ({
  axiosInstance: {
    get: jest.fn((url: string) =>
      Promise.resolve({
        data: url.endsWith('/subscription')
          ? {
              tier: 'starter',
              status: 'active',
              billing_interval: 'monthly',
              current_period_start: mockBillingProvider === 'stripe' ? '2026-09-01T00:00:00Z' : null,
              current_period_end: '2026-10-01T00:00:00Z',
              billing_provider: mockBillingProvider,
              can_manage_billing: mockCanManage,
              billing_eligibility: mockEligibility,
              manage_billing_url: mockBillingProvider === 'shopify'
                ? 'https://admin.shopify.com/store/test/charges/lasyncro/pricing_plans'
                : null,
            }
          : {},
      })
    ),
    post: (...args: unknown[]) => mockPost(...args),
  },
}));

describe('BillingSettings provider routing', () => {
  beforeEach(() => {
    mockPost.mockReset().mockResolvedValue({ data: { url: 'https://admin.shopify.com/store/test/charges/lasyncro/pricing_plans' } });
    mockRole = 'owner';
    mockActorId = 1; mockShopId = 1;
    mockEligibility = { eligible: true };
    window.history.replaceState({}, '', '/settings/billing');
    mockCanManage = true;
    __billingSettingsTestHooks.navigateSameTab = jest.fn();
    mockBillingProvider = 'shopify';
    mockUsage = {
      tier: 'core',
      ingested_orders: 0,
      shipped_orders: 1500,
      processed_orders: 1500,
      included_allowance: 2000,
      remaining_included: 500,
      usage_percent: 75,
      overage_units: 0,
      overage_rate_cents: 8,
      estimated_overage_cents: 0,
      period_starts_at: '2026-09-01T00:00:00Z',
      period_ends_at: '2026-10-01T00:00:00Z',
    };
  });

  it.each([
    ['SHOPIFY_CONNECTION_REQUIRED', /Connect or reconnect Shopify/i],
    ['BILLING_OWNERSHIP_MISMATCH', /Billing ownership.*support/i],
    ['BILLING_PROVIDER_UNRESOLVED', /Billing ownership.*support/i],
    ['SHOPIFY_BILLING_CONFIGURATION_UNAVAILABLE', /Unable to open Shopify billing/i],
    ['SHOPIFY_BILLING_UNAVAILABLE', /Unable to open Shopify billing/i],
  ])('eligibility refusal %s shows guidance without purchase controls or requests', async (error, guidance) => {
    mockEligibility = { eligible: false, error: error as string };
    render(<BillingSettings />);
    expect(await screen.findByText(guidance as RegExp)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Upgrade|Downgrade|Manage billing|Set up billing/i })).not.toBeInTheDocument();
    if (error === 'SHOPIFY_CONNECTION_REQUIRED') expect(screen.getByRole('link', { name: /Connect Shopify/i })).toHaveAttribute('href', '/settings/connections');
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('missing eligibility fails closed even for an authorized owner', async () => {
    mockEligibility = undefined;
    render(<BillingSettings />);
    expect(await screen.findByText(/Billing eligibility.*confirmed/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Upgrade|Downgrade|Manage billing/i })).not.toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('owner plan changes use only the protected Shopify destination, never the GET URL', async () => {
    mockBillingProvider = 'shopify';
    render(<BillingSettings />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Upgrade to Core' }))[0]);
    await waitFor(() => expect(__billingSettingsTestHooks.navigateSameTab).toHaveBeenCalledWith('https://admin.shopify.com/store/test/charges/lasyncro/pricing_plans'));
    expect(mockPost.mock.calls).toEqual([['/api/v1/billing/manage']]);
  });

  it.each(['SHOPIFY_CONNECTION_REQUIRED', 'BILLING_OWNERSHIP_MISMATCH', 'BILLING_PROVIDER_UNRESOLVED', 'SHOPIFY_BILLING_CONFIGURATION_UNAVAILABLE', 'BILLING_OWNER_REQUIRED', 'ACTION_FORBIDDEN'])('management refusal %s invalidates obsolete eligibility', async error => {
    mockPost.mockRejectedValue({ response: { data: { error } } });
    render(<BillingSettings />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Upgrade to Core' }))[0]);
    await waitFor(() => expect(screen.queryByRole('button', { name: /Upgrade|Downgrade|Manage billing/i })).not.toBeInTheDocument());
    expect(mockPost.mock.calls).toEqual([['/api/v1/billing/manage']]);
    expect(__billingSettingsTestHooks.navigateSameTab).not.toHaveBeenCalled();
  });

  it('transient failure preserves eligibility and permits a fresh authorized retry', async () => {
    mockPost.mockRejectedValueOnce(new Error('Network unavailable'));
    render(<BillingSettings />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Upgrade to Core' }))[0]);
    expect(await screen.findByText(/Unable to open Shopify billing/i)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Upgrade to Core' })[0]);
    await waitFor(() => expect(__billingSettingsTestHooks.navigateSameTab).toHaveBeenCalledTimes(1));
    expect(mockPost.mock.calls).toEqual([['/api/v1/billing/manage'], ['/api/v1/billing/manage']]);
  });

  it('admin receives contact-owner guidance and no management or reconciliation controls', async () => {
    mockRole = 'admin';
    window.history.replaceState({}, '', '/settings/billing?billing_entry=required&plan_handle=scale');
    render(<BillingSettings />);
    expect(await screen.findByText(/Contact your.*owner/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Upgrade|Downgrade|Manage billing|Set up billing/i })).not.toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();
    expect(__billingSettingsTestHooks.navigateSameTab).not.toHaveBeenCalled();
    window.history.replaceState({}, '', '/settings/billing');
  });

  it('operator and unresolved billing authority cannot initiate management', async () => {
    mockRole = 'operator';
    const view = render(<BillingSettings />);
    expect(await screen.findByText(/Contact your.*owner/i)).toBeInTheDocument();
    view.unmount();
    mockRole = 'owner'; mockCanManage = false;
    render(<BillingSettings />);
    expect(await screen.findByText(/Contact your.*owner/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Upgrade|Manage billing/i })).not.toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('rejects non-Shopify destinations even if returned by the API', async () => {
    mockPost.mockResolvedValue({ data: { url: 'https://checkout.stripe.com/c/pay/test' } });
    render(<BillingSettings />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Upgrade to Core' }))[0]);
    expect(await screen.findByText(/Unable to open Shopify billing/i)).toBeInTheDocument();
    expect(__billingSettingsTestHooks.navigateSameTab).not.toHaveBeenCalled();
  });

  it('management uses the protected route rather than the stored GET destination', async () => {
    mockBillingProvider = 'stripe';
    render(<BillingSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manage billing' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/api/v1/billing/manage'));
    expect(mockPost.mock.calls).toHaveLength(1);
  });

  it('ignores a management response after owner authority changes', async () => {
    let finish!: (value: unknown) => void;
    mockPost.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const view = render(<BillingSettings />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Upgrade to Core' }))[0]);
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/api/v1/billing/manage'));
    mockRole = 'admin'; view.rerender(<BillingSettings />);
    expect(await screen.findByText(/Contact your.*owner/i)).toBeInTheDocument();
    await act(async () => finish({ data: { url: 'https://admin.shopify.com/store/test/charges/lasyncro/pricing_plans' } }));
    expect(__billingSettingsTestHooks.navigateSameTab).not.toHaveBeenCalled();
  });

  it('shows canonical processed-order usage and says additional orders are not currently charged below 100%', async () => {
    mockBillingProvider = 'stripe';
    render(<BillingSettings />);

    expect(await screen.findByText(/1,500/i)).toBeInTheDocument();
    expect(screen.getByText(/500 included processed orders remaining/i)).toBeInTheDocument();
    expect(screen.getByText('Additional processed orders are counted, but not currently charged.')).toBeInTheDocument();
    expect(screen.queryByText(/overage|automatic ·/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Processing continues normally/i)).toBeInTheDocument();
  });

  it('shows additional units without an estimated charge above 100%', async () => {
    mockBillingProvider = 'stripe';
    mockUsage = {
      ...mockUsage,
      shipped_orders: 2050,
      processed_orders: 2050,
      remaining_included: 0,
      usage_percent: 100,
      overage_units: 50,
      estimated_overage_cents: 400,
    };

    render(<BillingSettings />);

    expect(await screen.findByText(/Additional: 50/i)).toBeInTheDocument();
    expect(screen.getByText('Additional processed orders are counted, but not currently charged.')).toBeInTheDocument();
    expect(screen.queryByText(/Estimated overage|\$4\.00/i)).not.toBeInTheDocument();
  });
});


describe('billing context changes and eligibility loading', () => {
  const { axiosInstance } = require('api/axiosConfig');
  const originalGet = axiosInstance.get.getMockImplementation();
  beforeEach(() => {
    mockRole = 'owner'; mockActorId = 1; mockShopId = 1; mockCanManage = true;
    mockEligibility = { eligible: true }; mockBillingProvider = 'shopify';
    mockPost.mockReset().mockResolvedValue({ data: { url: 'https://admin.shopify.com/store/test/charges/lasyncro/pricing_plans' } });
    __billingSettingsTestHooks.navigateSameTab = jest.fn();
    axiosInstance.get.mockImplementation(originalGet);
    window.history.replaceState({}, '', '/settings/billing');
  });
  afterEach(() => { axiosInstance.get.mockImplementation(originalGet); });

  it('shows no purchase controls while authoritative eligibility is loading', async () => {
    let finish!: (value: unknown) => void;
    axiosInstance.get.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    render(<BillingSettings />);
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Upgrade|Downgrade|Manage billing/i })).not.toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();
    await act(async () => finish({ data: { can_manage_billing: true, billing_eligibility: { eligible: false, error: 'SHOPIFY_CONNECTION_REQUIRED' } } }));
    expect(await screen.findByRole('link', { name: /Connect Shopify/i })).toBeInTheDocument();
  });

  const changeContext = (context: string) => {
    if (context === 'tenant') mockShopId = 2;
    if (context === 'actor') mockActorId = 2;
    if (context === 'session') advanceSessionGeneration();
  };
  for (const entry of ['management', 'required-entry']) {
    for (const outcome of ['success', 'refusal']) {
      it.each(['tenant', 'actor', 'session'])(`${entry} ${outcome} cannot affect the active context after %s changes`, async context => {
        let finish!: (value: unknown) => void;
        let fail!: (error: unknown) => void;
        mockPost.mockImplementationOnce(() => new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
        if (entry === 'required-entry') {
          window.history.replaceState({}, '', '/settings/billing?billing_entry=required');
          axiosInstance.get.mockImplementationOnce(() => Promise.resolve({ data: {
            tier: 'starter', status: 'canceled', billing_provider: 'shopify', can_manage_billing: true, billing_eligibility: { eligible: true },
          } }));
        }
        const view = render(<BillingSettings />);
        if (entry === 'management') fireEvent.click((await screen.findAllByRole('button', { name: 'Upgrade to Core' }))[0]);
        await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/api/v1/billing/manage'));
        changeContext(context); view.rerender(<BillingSettings />);
        await screen.findByRole('button', { name: 'Manage billing' });
        await act(async () => {
          if (outcome === 'success') finish({ data: { url: 'https://admin.shopify.com/store/test/charges/lasyncro/pricing_plans' } });
          else fail({ response: { data: { error: 'SHOPIFY_CONNECTION_REQUIRED' } } });
        });
        expect(__billingSettingsTestHooks.navigateSameTab).not.toHaveBeenCalled();
        expect(screen.queryByRole('link', { name: /Connect Shopify/i })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Manage billing' })).toBeEnabled();
        expect(mockPost).toHaveBeenCalledTimes(1);
      });
    }
  }
  it.each(['tenant', 'actor', 'session'])('obsolete eligibility responses cannot replace the active %s context', async context => {
    let finish!: (value: unknown) => void;
    axiosInstance.get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const view = render(<BillingSettings />);
    changeContext(context); view.rerender(<BillingSettings />);
    await screen.findByRole('button', { name: 'Manage billing' });
    await act(async () => finish({ data: { can_manage_billing: true, billing_eligibility: { eligible: false, error: 'SHOPIFY_CONNECTION_REQUIRED' } } }));
    expect(screen.queryByRole('link', { name: /Connect Shopify/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Manage billing' })).toBeEnabled();
  });
});

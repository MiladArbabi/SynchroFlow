// PLAN-ACCESS-01 B6 — Billing Overview and Plans, from the server's account standing.
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import BillingSettings, { __billingSettingsTestHooks } from 'pages/account-settings/BillingSettings';

const mockPost = jest.fn();
let mockRole = 'owner';
let mockSub: Record<string, unknown>;
let mockUsage: Record<string, unknown> | undefined;
let mockUsageOptions: { enabled?: boolean } | undefined;

jest.mock('contexts/EntitlementsContext', () => ({ useEntitlements: () => ({ tier: 'growth', refresh: jest.fn() }) }));
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, shop_id: 1, role: mockRole } }) }));
jest.mock('hooks/useBillingUsage', () => ({
  useBillingUsage: (options: { enabled?: boolean }) => { mockUsageOptions = options; return { data: options?.enabled === false ? undefined : mockUsage }; },
}));
jest.mock('api/axiosConfig', () => ({
  axiosInstance: { get: jest.fn(() => Promise.resolve({ data: mockSub })), post: (...args: unknown[]) => mockPost(...args) },
}));

const sub = (tier: string, status: string, standing: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  tier, status, billing_interval: 'monthly', billing_provider: 'shopify', trial_ends_at: null, canceled_at: null,
  current_period_start: '2026-12-14T12:00:00Z', current_period_end: '2027-01-14T12:00:00Z',
  can_manage_billing: mockRole === 'owner', billing_eligibility: mockRole === 'owner' ? { eligible: true } : { eligible: false, error: 'BILLING_OWNER_REQUIRED' },
  standing: { plan_tier: tier, effective_tier: tier, access_ends_at: null, ...standing }, ...extra,
});
const usage = (tier: string, processed: number, allowance: number, extra: Record<string, unknown> = {}) => ({
  tier, processed_orders: processed, included_allowance: allowance, remaining_included: Math.max(0, allowance - processed),
  overage_units: Math.max(0, processed - allowance), overage_rate_cents: 8, estimated_overage_cents: 999, overage_charged: true,
  order_admission: null, team: { current: 2, limit: 3 }, ...extra,
});
const basicUsage = (used: number) => usage('starter', 1, 50, {
  order_admission: { limit: 50, used, remaining: 50 - used, resets_at: '2027-01-01T00:00:00.000Z' }, team: { current: 0, limit: 0 } });
const basic = () => sub('starter', 'active', { state: 'basic' }, { current_period_start: null, current_period_end: null });
const show = async () => { render(<BillingSettings />); await screen.findByRole('tab', { name: 'Overview' }); };
const card = (name: string) => screen.getByRole('region', { name });

beforeEach(() => {
  mockRole = 'owner';
  mockPost.mockReset().mockResolvedValue({ data: { url: 'https://admin.shopify.com/store/test/charges/lasyncro/pricing_plans' } });
  __billingSettingsTestHooks.navigateSameTab = jest.fn();
  window.history.replaceState({}, '', '/settings/billing');
});

it('opens on Overview; the plan cards are only on Plans', async () => {
  mockSub = sub('core', 'active', { state: 'active' }); mockUsage = usage('core', 1240, 2000);
  await show();
  expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.queryByText('Current plan')).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Plans' }));
  expect(screen.getByText('Current plan')).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Dates' })).toBeNull();
  for (const [name, price, orders] of [['Basic', 'Free', '50'], ['Core', '$99', '2,000'], ['Growth', '$249', '7,500'], ['Scale', '$599', '20,000']]) {
    expect(card(name)).toHaveTextContent(price);
    expect(card(name)).toHaveTextContent(orders);
  }
  expect(card('Basic')).toHaveTextContent(/floor plan/i);
  expect(within(card('Basic')).queryByRole('button')).toBeNull();
});

it('active: period, renewal, allowance and team; no upgrade is pushed', async () => {
  mockSub = sub('core', 'active', { state: 'active' }); mockUsage = usage('core', 1240, 2000);
  await show();
  expect(card('Your plan')).toHaveTextContent('Active');
  expect(card('Dates')).toHaveTextContent('Jan 14, 2027');
  expect(card('Usage this period')).toHaveTextContent('1,240 of 2,000');
  expect(card('Usage this period')).toHaveTextContent('2 of 3, plus the owner');
  expect(card('Charges')).toHaveTextContent('$99');
  expect(screen.queryByRole('button', { name: /See (Core|Growth|Scale)/ })).toBeNull();
});

it('additional orders show their rate, never an estimated total', async () => {
  mockSub = sub('core', 'active', { state: 'active' }); mockUsage = usage('core', 2140, 2000);
  await show();
  expect(card('Charges')).toHaveTextContent(/140 additional orders\s*\$0\.08 each/);
  expect(card('Charges')).toHaveTextContent('Additional processed orders are charged at $0.08 each.');
  expect(document.body.textContent).not.toMatch(/9\.99|Estimated/);
});

it('Basic shows the orders it started, the places left and the UTC reset date, not packed orders', async () => {
  mockSub = basic(); mockUsage = basicUsage(12);
  await show();
  const box = card('Usage this month');
  expect(box).toHaveTextContent('12 of 50');
  expect(box).toHaveTextContent(/Orders left\s*38/);
  expect(card('Dates')).toHaveTextContent(/Orders reset\s*Jan 1, 2027/);
  expect(card('Charges')).toHaveTextContent('Free');
  expect(screen.queryByRole('button', { name: 'See Core' })).toBeNull();
});

it.each([[44, false], [45, true], [49, true]])('Basic with %i orders started suggests Core: %s', async (used, suggested) => {
  mockSub = basic(); mockUsage = basicUsage(used);
  await show();
  expect(screen.queryByRole('button', { name: 'See Core' }) !== null).toBe(suggested);
});

it('Basic with no orders left says open work continues, and leads to Plans', async () => {
  mockSub = basic(); mockUsage = basicUsage(50);
  await show();
  expect(screen.getByText(/You have used your 50 free orders\. Finish open orders as usual\. You can start new orders on Jan 1, 2027, or now with Core\./)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'See Core' }));
  fireEvent.click(screen.getByRole('button', { name: 'Upgrade to Core' }));
  await waitFor(() => expect(__billingSettingsTestHooks.navigateSameTab).toHaveBeenCalled());
  expect(mockPost.mock.calls).toEqual([['/api/v1/billing/manage']]);
});

it('trial: exact end, what follows, and no charge', async () => {
  mockSub = sub('growth', 'trialing', { state: 'trial', access_ends_at: '2027-01-04T14:20:00Z' }, { trial_ends_at: '2027-01-04T14:20:00Z', current_period_start: null, current_period_end: null });
  mockUsage = usage('growth', 412, 7500);
  await show();
  expect(card('Dates')).toHaveTextContent(/Trial ends\s*Jan 4, 2027, \d+:\d\d/);
  expect(card('Your plan')).toHaveTextContent(/free Basic plan with 50 orders a month.*not charged unless you choose a plan/i);
  expect(card('Charges')).toHaveTextContent('No charge');
  fireEvent.click(screen.getByRole('button', { name: 'Choose a plan' }));
  expect(screen.getByRole('button', { name: 'Choose Growth' })).toBeInTheDocument();
  expect(screen.queryByText('Current plan')).toBeNull();
});

it('an ended trial reads as Basic before any worker has run', async () => {
  mockSub = sub('growth', 'trialing', { state: 'ended', effective_tier: 'starter', access_ends_at: '2026-12-20T10:00:00Z' }, { trial_ends_at: '2026-12-20T10:00:00Z' });
  mockUsage = basicUsage(0);
  await show();
  expect(card('Your plan')).toHaveTextContent(/^Basic/);
  expect(card('Dates')).toHaveTextContent(/Trial ended\s*Dec 20, 2026/);
});

it('cancelled: the plan is kept until its end and nothing renews', async () => {
  mockSub = sub('core', 'canceled', { state: 'ending', access_ends_at: '2027-01-14T12:00:00Z' }); mockUsage = usage('core', 980, 2000);
  await show();
  expect(card('Your plan')).toHaveTextContent('Cancelled');
  expect(card('Dates')).toHaveTextContent(/Plan ends\s*Jan 14, 2027/);
  expect(document.body.textContent).not.toMatch(/renew/i);
});

it('payment problem: one alert, one recovery action through Shopify, access date kept', async () => {
  mockSub = sub('growth', 'past_due', { state: 'payment_problem', access_ends_at: '2027-01-14T12:00:00Z' }); mockUsage = usage('growth', 3310, 7500);
  await show();
  expect(screen.getByRole('alert')).toHaveTextContent(/stay on Growth/);
  expect(card('Dates')).toHaveTextContent(/Access until\s*Jan 14, 2027/);
  fireEvent.click(screen.getByRole('button', { name: 'Fix payment' }));
  await waitFor(() => expect(mockPost.mock.calls).toEqual([['/api/v1/billing/manage']]));
});

it('a renewal that is not confirmed yet is not shown as a future renewal', async () => {
  mockSub = sub('core', 'active', { state: 'active' }, { current_period_end: '2020-01-01T00:00:00Z' }); mockUsage = usage('core', 10, 2000);
  await show();
  expect(card('Your plan')).toHaveTextContent(/access has not changed/i);
  expect(card('Dates')).not.toHaveTextContent(/Renews/);
});

it('a renewal that is not confirmed yet: new additional orders are not charged, and earlier ones are not called free', async () => {
  const end = '2020-01-15T12:00:00Z';
  mockSub = sub('core', 'active', { state: 'active' }, { current_period_end: end });
  mockUsage = usage('core', 2010, 2000, { overage_charged: false, overage_paused_since: end });
  await show();
  expect(card('Charges')).toHaveTextContent('No additional order charges while renewal is unconfirmed.');
  expect(card('Charges')).toHaveTextContent(/10 additional orders\s*Not confirmed/);
  expect(card('Charges')).not.toHaveTextContent(/are charged at|\$0\.08|not added to your bill/);
});

it.each([
  ['SHOPIFY_CONNECTION_REQUIRED', 'shopify', true],
  ['BILLING_OWNERSHIP_MISMATCH', 'stripe', false],
] as const)('%s keeps the last confirmed plan visible without purchase actions', async (error, provider, reconnect) => {
  mockSub = sub('core', 'active', { state: 'active' }, { billing_provider: provider, billing_eligibility: { eligible: false, error } }); mockUsage = usage('core', 1240, 2000);
  await show();
  expect(card('Your plan')).toHaveTextContent('Core');
  expect(card('Usage this period')).toHaveTextContent('1,240 of 2,000');
  expect(screen.queryByRole('link', { name: 'Connect Shopify' }) !== null).toBe(reconnect);
  fireEvent.click(screen.getByRole('tab', { name: 'Plans' }));
  expect(screen.queryByRole('button', { name: /Upgrade|Downgrade|Choose|Manage/ })).toBeNull();
  expect(mockPost).not.toHaveBeenCalled();
});

it.each(['SHOPIFY_CONNECTION_REQUIRED', 'BILLING_OWNERSHIP_MISMATCH'])('a paying legacy Stripe shop is told to contact support, never to reconnect (%s)', async (error) => {
  mockSub = sub('scale', 'active', { state: 'active' }, { billing_provider: 'stripe', billing_eligibility: { eligible: false, error } }); mockUsage = usage('scale', 10, 20000);
  await show();
  expect(screen.getByText(/billed through Stripe, and it continues\. Contact support/)).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Connect Shopify' })).toBeNull();
});

it('a legacy Stripe or yearly plan shows no invented price', async () => {
  mockSub = sub('core', 'active', { state: 'active' }, { billing_provider: 'stripe', billing_interval: 'annual', billing_eligibility: { eligible: false, error: 'BILLING_OWNERSHIP_MISMATCH' } });
  mockUsage = usage('core', 1240, 2000, { overage_charged: false }); // The server never charges a Stripe-billed shop for them.
  await show();
  expect(card('Charges')).toHaveTextContent('Billed yearly');
  expect(card('Charges')).not.toHaveTextContent('$');
});

it('an admin reads everything and can change nothing', async () => {
  mockRole = 'admin';
  mockSub = sub('core', 'past_due', { state: 'payment_problem', access_ends_at: '2027-01-14T12:00:00Z' }); mockUsage = usage('core', 1240, 2000);
  await show();
  expect(mockUsageOptions?.enabled).toBe(true);
  expect(card('Usage this period')).toHaveTextContent('1,240 of 2,000');
  expect(screen.getByText(/Contact your shop owner/)).toBeInTheDocument();
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  fireEvent.click(screen.getByRole('tab', { name: 'Plans' }));
  expect(screen.queryAllByRole('button')).toHaveLength(0);
});

// apps/frontend/src/pages/account-settings/BillingSettings.tsx
//
// BILLING (PLAN-ACCESS-01 B6)
// ---------------------------
// Two views. Overview: standing, dates, usage and charges. Plans: the four plans.
// The owner acts, always through Shopify; an admin reads.
//
// Data:
//   GET  /api/v1/billing/subscription → subscription and account standing
//   GET  /api/v1/billing/usage        → allowance, Basic's places, team (non-fatal)
//   POST /api/v1/billing/manage       → Shopify's plan page, the only way out

import { useEffect, useRef, useState, type FC, type ReactNode } from 'react';
import { Box, Typography, Button, Alert, CircularProgress } from '@mui/material';
import { ActionButton, InlineNotice } from '@lasyncro/shared/ui';
import { TIER_ORDER, resolveAccountStanding, standardLimits } from '@lasyncro/commercial-policy';
import { axiosInstance } from '../../api/axiosConfig';
import type { Tier } from '../../config/tiers';
import { PEGGED_DISPLAY_PRICES, formatDisplayPrice } from '../../config/pricingDisplay';
import { useEntitlements } from '../../contexts/EntitlementsContext';
import { useAuth } from '../../contexts/AuthContext';
import { useBillingUsage } from '../../hooks/useBillingUsage';
import { getSessionGeneration } from '../../utils/authStore';

function billingFailure(error: unknown): { message: string; connectionRequired: boolean } {
  const code = (error as { response?: { data?: { error?: string } } })?.response?.data?.error;
  if (code === 'BILLING_OWNER_REQUIRED' || code === 'ACTION_FORBIDDEN' || code === 'NO_ROLE_ASSIGNED') {
    return { message: 'Contact your shop owner to manage the subscription.', connectionRequired: false };
  }
  if (code === 'SHOPIFY_CONNECTION_REQUIRED') {
    return { message: 'Connect or reconnect Shopify before managing your subscription.', connectionRequired: true };
  }
  if (code === 'BILLING_OWNERSHIP_MISMATCH' || code === 'BILLING_PROVIDER_UNRESOLVED') {
    return { message: 'Billing ownership could not be confirmed. Please contact support.', connectionRequired: false };
  }
  return { message: 'Unable to open Shopify billing. Please try again or contact support.', connectionRequired: false };
}

const PLANS: readonly Tier[] = ['starter', 'core', 'growth', 'scale'];
const PLAN_NAMES: Record<Tier, string> = { starter: 'Basic', core: 'Core', growth: 'Growth', scale: 'Scale' };
const PLAN_ADDS: Record<Tier, string> = {
  starter: 'Purchase orders, receiving, floor plan, picking, packing, shipping, returns and counts',
  core: 'Everything in Basic, plus Multiply, group floor editing, returns overview, analytics and exports',
  growth: 'Everything in Core, plus supplier sourcing, demand forecasting and live maps',
  scale: 'Everything in Growth, for higher volume',
};
const PLAN_SEATS: Record<Tier, string> = {
  starter: 'Owner only',
  core: '3 non-owner seats',
  growth: '10 non-owner seats',
  scale: '25 non-owner seats',
};
/** Core is suggested on Basic from this many places left. */
const FEW_PLACES = 5;

type StandingState = 'basic' | 'trial' | 'active' | 'payment_problem' | 'ending' | 'ended';
interface Standing { state: StandingState; effective_tier: Tier; access_ends_at: string | null }

interface SubscriptionData {
  tier: string;
  status: string;
  billing_interval: string | null;
  trial_ends_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  billing_provider?: 'stripe' | 'shopify' | null;
  can_manage_billing?: boolean;
  billing_eligibility?: { eligible: boolean; error?: string };
  standing?: Standing;
}

export const __billingSettingsTestHooks = {
  navigateSameTab: (url: string) => window.location.assign(url),
};

const count = (n: number) => n.toLocaleString('en-US');
const planPrice = (tier: Tier) => (tier === 'starter' ? 'Free' : formatDisplayPrice(PEGGED_DISPLAY_PRICES[tier].USD.monthly, 'USD'));
const day = (value: string, options: Intl.DateTimeFormatOptions = {}) =>
  new Date(value).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', ...options });
const minute = (value: string) => day(value, { hour: 'numeric', minute: '2-digit' });
/** Basic counts by UTC month, so its reset is a UTC date everywhere. */
const utcDay = (value: string) => day(value, { timeZone: 'UTC' });

/** The server decides. During a rolling release an older API has no standing yet; the shared rule then gives the same answer. */
function standingOf(sub: SubscriptionData): Standing {
  if (sub.standing) return sub.standing;
  const s = resolveAccountStanding({
    tier: sub.tier, status: sub.status, billingProvider: sub.billing_provider, trialEndsAt: sub.trial_ends_at, currentPeriodEnd: sub.current_period_end,
  }, new Date());
  return { state: s.state, effective_tier: s.effectiveTier, access_ends_at: s.accessEndsAt?.toISOString() ?? null };
}

// ── Building blocks ─────────────────────────────────────────

type Row = readonly [label: string, value: string];

function Card({ title, heading = true, children }: { title: string; heading?: boolean; children: ReactNode }) {
  return (
    <Box component="section" aria-label={title} sx={{ display: 'flex', flexDirection: 'column', minWidth: 0, p: 2, bgcolor: 'var(--surface)', border: '1px solid var(--rule)', borderRadius: '12px', fontSize: 13, lineHeight: 1.45, color: 'var(--ink)' }}>
      {heading && <Typography component="h2" sx={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>{title}</Typography>}
      {children}
    </Box>
  );
}

function Rows({ rows }: { rows: readonly Row[] }) {
  return (
    <Box component="dl" sx={{ m: 0, mt: 1.5, display: 'grid', gap: 1 }}>
      {rows.map(([label, value]) => (
        <Box key={label} sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 1.5 }}>
          <Box component="dt" sx={{ color: 'var(--ink-3)' }}>{label}</Box>{' '}
          <Box component="dd" sx={{ m: 0, textAlign: 'right', fontWeight: 500 }}>{value}</Box>
        </Box>
      ))}
    </Box>
  );
}

const Muted = ({ children }: { children: ReactNode }) => (
  <Typography sx={{ mt: 1, fontSize: 12, color: 'var(--ink-3)' }}>{children}</Typography>
);

const CHIP = {
  neutral: ['var(--ink-2)', 'var(--bg-2)', 'var(--rule-2)'],
  good: ['var(--good-ink)', 'var(--good-ghost)', 'var(--good-border)'],
  warning: ['var(--warning-text)', 'var(--warning-ghost)', 'var(--warning-border)'],
  error: ['var(--critical-text)', 'var(--critical-ghost)', 'var(--critical-border)'],
} as const;

function StandingChip({ tone, children }: { tone: keyof typeof CHIP; children: ReactNode }) {
  const [color, bgcolor, borderColor] = CHIP[tone];
  return (
    <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, px: 1.25, py: '3px', fontSize: 12, fontWeight: 600, color, bgcolor, border: '1px solid', borderColor, borderRadius: '100px',
      '&::before': { content: '""', width: 6, height: 6, borderRadius: '50%', bgcolor: 'currentColor' } }}>
      {children}
    </Box>
  );
}

function UsageBar({ label, used, limit }: { label: string; used: number; limit: number }) {
  const text = `${count(used)} of ${count(limit)}`;
  return (
    <>
      <Rows rows={[[label, text]]} />
      <Box role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.min(used, limit)} aria-valuetext={text}
        sx={{ mt: 1, height: 8, borderRadius: '100px', bgcolor: 'var(--bg-3)', overflow: 'hidden' }}>
        <Box sx={{ height: '100%', width: `${Math.min(100, (used / limit) * 100)}%`, borderRadius: '100px', bgcolor: used >= limit ? 'var(--warning-ink)' : 'var(--good-ink)' }} />
      </Box>
    </>
  );
}

// ── What each standing says ─────────────────────────────────

interface Summary { chip: readonly [keyof typeof CHIP, string]; lead?: string; dates: Row[]; charge: Row }

function summarize(sub: SubscriptionData, standing: Standing, resetsAt: string | null): Summary {
  const { state, effective_tier: tier, access_ends_at: endsAt } = standing;
  const name = PLAN_NAMES[tier];
  const { current_period_start: start, current_period_end: end } = sub;
  const period: Row[] = start && end ? [['Period', `${day(start, { year: undefined })} to ${day(end, { year: undefined })}`]] : [];
  const yearly = sub.billing_interval != null && sub.billing_interval !== 'monthly';
  const billed: Row = ['Billed', yearly ? 'Yearly' : 'Monthly'];
  // Only a monthly Shopify plan has the listed price; older subscriptions may not.
  const charge: Row = [`${name} plan`, yearly ? 'Billed yearly' : sub.billing_provider === 'shopify' ? `${planPrice(tier)} per month` : 'As agreed'];
  const resets: Row[] = resetsAt ? [['Orders reset', utcDay(resetsAt)]] : [];

  switch (state) {
    case 'basic':
      return { chip: ['neutral', 'Free plan'], lead: '50 orders a month, with no extra charges.', dates: [...resets, ['Plan ends', 'No end date']], charge: ['Basic plan', 'Free'] };
    case 'ended':
      return {
        chip: ['neutral', 'Free plan'],
        lead: '50 orders a month, with no extra charges. Your team can finish the work it has started.',
        dates: [...(endsAt ? [[sub.status === 'trialing' ? 'Trial ended' : 'Plan ended', day(endsAt)] as const] : []), ...resets], charge: ['Basic plan', 'Free'],
      };
    case 'trial':
      return {
        chip: ['warning', 'Trial'],
        lead: 'After your trial, your shop moves to the free Basic plan with 50 orders a month. You are not charged unless you choose a plan.',
        dates: [['Trial ends', endsAt ? minute(endsAt) : 'Not confirmed'], ['Then', 'Basic, free']], charge: ['Trial', 'No charge'],
      };
    case 'payment_problem':
      return { chip: ['error', 'Payment problem'], dates: [...period, ...(endsAt ? [['Access until', day(endsAt)] as const] : []), billed], charge: [`${name} plan`, 'Payment due'] };
    case 'ending':
      return {
        chip: ['warning', 'Cancelled'],
        lead: `You keep ${name} until the end date. Then your shop moves to Basic, with 50 orders a month. Your stock, floor plan and history are kept.`,
        dates: [...period, ['Plan ends', endsAt ? day(endsAt) : 'Not confirmed'], ['Next charge', 'None']], charge,
      };
    default:
      return end && new Date(end) <= new Date()
        ? { chip: ['warning', 'Not confirmed'], lead: 'We are waiting for confirmation of your latest payment period. Your access has not changed.', dates: [['Last period ended', day(end)], billed], charge }
        : { chip: ['good', 'Active'], lead: 'Your plan continues automatically.', dates: [...period, ...(end ? [['Renews', day(end)] as const] : []), billed], charge };
  }
}

function teamText({ current, limit }: { current: number; limit: number }): string {
  if (limit === 0) return current === 0 ? 'Owner only' : `Owner, ${count(current)} finishing work`;
  return `${count(current)} of ${count(limit)}, plus the owner`;
}

// ── Page ────────────────────────────────────────────────────

const BillingSettings: FC = () => {
  const { user } = useAuth();
  return <BillingSettingsContent key={`${user?.shop_id}:${user?.id}:${user?.role}:${getSessionGeneration()}`} />;
};

const BillingSettingsContent: FC = () => {
  const { refresh: refreshEntitlements } = useEntitlements();
  const { user } = useAuth();
  const [sub, setSub]                   = useState<SubscriptionData | null>(null);
  const [loading, setLoading]           = useState(true);
  const [error, setError]               = useState<string | null>(null);
  const [view, setView]                 = useState<'overview' | 'plans'>('overview');
  const [openingPortal, setOpPortal]    = useState(false);
  const billingEntryRedirectedRef       = useRef(false);
  const isOwner = user?.role === 'owner';
  // E3: an admin reads Billing; only the owner acts.
  const canRead = isOwner || user?.role === 'admin';
  const canManage = isOwner && sub?.can_manage_billing === true && sub.billing_eligibility?.eligible === true;
  const [connectionRequired, setConnectionRequired] = useState(false);
  const mounted = useRef(true);
  const generation = getSessionGeneration();
  const current = () => mounted.current && generation === getSessionGeneration();
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const handleBillingFailure = (err: unknown) => {
    const code = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
    const definitive = code && [
      'SHOPIFY_CONNECTION_REQUIRED', 'BILLING_OWNERSHIP_MISMATCH', 'BILLING_PROVIDER_UNRESOLVED',
      'SHOPIFY_BILLING_CONFIGURATION_UNAVAILABLE', 'BILLING_OWNER_REQUIRED', 'ACTION_FORBIDDEN', 'NO_ROLE_ASSIGNED',
    ].includes(code);
    if (definitive) {
      // Only a fresh authoritative projection may restore purchase controls.
      setSub(previous => previous ? { ...previous, billing_eligibility: { eligible: false, error: code } } : previous);
    }
    const failure = billingFailure(err);
    setConnectionRequired(failure.connectionRequired);
    setError(failure.message);
  };

  const openShopifyBilling = async () => {
    if (!canManage || openingPortal) return;
    setOpPortal(true);
    setError(null);
    setConnectionRequired(false);
    try {
      const { data } = await axiosInstance.post('/api/v1/billing/manage');
      if (!current()) return;
      const url = new URL(data.url);
      if (url.protocol !== 'https:' || url.hostname !== 'admin.shopify.com' || url.port || url.username || url.password
        || !/^\/store\/[a-z0-9][a-z0-9-]*\/charges\/[a-z0-9][a-z0-9-]*\/pricing_plans$/i.test(url.pathname)
        || url.search || url.hash) throw new Error('Invalid billing destination');
      __billingSettingsTestHooks.navigateSameTab(url.toString());
    } catch (err) {
      if (!current()) return;
      handleBillingFailure(err);
    } finally {
      if (current()) setOpPortal(false);
    }
  };
  // Read after a purchase has been reconciled, so the first numbers are the new plan's.
  const { data: usage } = useBillingUsage({ enabled: canRead && !loading });

  useEffect(() => {
    let cancelled = false;
    if (!canRead) { setLoading(false); return; }

    const cleanBillingEntryParam = () => {
      const params = new URLSearchParams(window.location.search);
      params.delete('billing_entry');
      const search = params.toString();
      window.history.replaceState(
        {},
        '',
        `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`,
      );
    };

    const loadSubscription = async (commit: boolean): Promise<SubscriptionData> => {
      const r = await axiosInstance.get('/api/v1/billing/subscription');
      if (commit && !cancelled && current()) {
        setSub(r.data);
      }
      return r.data;
    };

    const handleRequiredBillingEntry = async (subscription: SubscriptionData, required: boolean) => {
      if (!required || cancelled || !current()) return;

      if (
        subscription.billing_provider !== 'shopify' ||
        subscription.tier !== 'starter' ||
        subscription.status !== 'canceled'
      ) {
        cleanBillingEntryParam();
        return;
      }

      if (subscription.can_manage_billing !== true || subscription.billing_eligibility?.eligible !== true || billingEntryRedirectedRef.current) return;
      billingEntryRedirectedRef.current = true;
      cleanBillingEntryParam();
      // The protected endpoint rechecks authority and connection; never trust a GET URL.
      const { data } = await axiosInstance.post('/api/v1/billing/manage');
      if (cancelled || !current()) return;
      const url = new URL(data.url);
      if (url.protocol !== 'https:' || url.hostname !== 'admin.shopify.com' || url.port || url.username || url.password
        || !/^\/store\/[a-z0-9][a-z0-9-]*\/charges\/[a-z0-9][a-z0-9-]*\/pricing_plans$/i.test(url.pathname)
        || url.search || url.hash) throw new Error('Invalid billing destination');
      __billingSettingsTestHooks.navigateSameTab(url.toString());
    };

    const reconcileShopifyReturn = async (planHandle: string) => {
      await axiosInstance.post('/api/v1/billing/shopify/reconcile', {
        expected_plan_handle: planHandle,
      });
      if (cancelled || !current()) return;
      await refreshEntitlements();
      if (cancelled || !current()) return;

      const params = new URLSearchParams(window.location.search);
      params.delete('plan_handle');
      const search = params.toString();
      window.history.replaceState(
        {},
        '',
        `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`,
      );
    };

    const loadBilling = async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const planHandle = isOwner ? params.get('plan_handle') : null;
        const billingEntryRequired = isOwner && params.get('billing_entry') === 'required';
        if (planHandle) {
          await reconcileShopifyReturn(planHandle);
        }
        const subscription = await loadSubscription(true);
        await handleRequiredBillingEntry(subscription, billingEntryRequired);
      } catch (error) {
        if (!cancelled && current()) {
          handleBillingFailure(error);
        }
      } finally {
        if (!cancelled && current()) {
          setLoading(false);
        }
      }
    };

    void loadBilling();

    return () => {
      cancelled = true;
    };
  }, [refreshEntitlements, isOwner, canRead]);

  const handlePortal = openShopifyBilling;

  if (loading) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', pt: 4 }}>
        <CircularProgress size={24} />
      </Box>
    );
  }
  if (!canRead) {
    return <Box sx={{ p: 2.5 }}><Alert severity="info">Contact your shop owner to manage the subscription.</Alert></Box>;
  }
  if (!sub) {
    return <Box sx={{ p: 2.5 }}><Alert severity="error">{error ?? 'Unable to load billing information. Please try again.'}</Alert></Box>;
  }

  const standing = standingOf(sub);
  const tier = standing.effective_tier;
  const admission = tier === 'starter' ? usage?.order_admission ?? null : null;
  const { chip, lead, dates, charge } = summarize(sub, standing, admission?.resets_at ?? null);
  const showPlans = () => setView('plans');
  const act = (tone: 'primary' | 'secondary', label: string, onClick: () => void) => canManage && (
    <ActionButton tone={tone} size="adaptive" disabled={openingPortal} onClick={onClick}>{openingPortal && onClick === handlePortal ? 'Opening…' : label}</ActionButton>
  );
  // A Shopify reconnect replaces a Stripe subscription, so Billing must not send a paying shop there.
  const legacyStripe = sub.billing_provider === 'stripe' && ['active', 'payment_problem', 'ending'].includes(standing.state);
  // Why the owner cannot act now. The last confirmed plan stays visible: access has not changed.
  const refusal = !isOwner || sub.can_manage_billing !== true
    ? null
    : canManage ? null : legacyStripe
      ? { message: `Your ${PLAN_NAMES[tier]} plan is an older subscription billed through Stripe, and it continues. Contact support to change it, and before you reconnect Shopify.`, connectionRequired: false }
      : sub.billing_eligibility?.error
      ? billingFailure({ response: { data: { error: sub.billing_eligibility.error } } })
      : { message: 'Billing eligibility could not be confirmed. Please try again or contact support.', connectionRequired: false };
  const readOnly = !isOwner || sub.can_manage_billing !== true;
  const additional = usage && tier !== 'starter' ? usage.overage_units : 0;
  const additionalRate = usage?.overage_charged && usage.overage_rate_cents != null ? `$${(usage.overage_rate_cents / 100).toFixed(2)} each` : null;

  const pausedSince = usage?.overage_paused_since ?? null;

  const overview = (
    <>
      <Card title="Your plan" heading={false}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px 16px' }}>
          <Box sx={{ flex: '1 1 220px', minWidth: 0 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1.25 }}>
              <Typography component="span" sx={{ fontSize: 24, fontWeight: 500, lineHeight: 1.15, color: 'var(--ink)' }}>{PLAN_NAMES[tier]}</Typography>
              <StandingChip tone={chip[0]}>{chip[1]}</StandingChip>
            </Box>
            {lead && <Typography sx={{ mt: 0.5, fontSize: 13, color: 'var(--ink-2)', maxWidth: '70ch' }}>{lead}</Typography>}
          </Box>
          {standing.state === 'trial' ? act('primary', 'Choose a plan', showPlans)
            : tier === 'starter' ? act('secondary', 'Compare plans', showPlans)
              : standing.state !== 'payment_problem' && act('secondary', 'Manage billing', handlePortal)}
        </Box>
        {standing.state === 'payment_problem' && (
          <InlineNotice tone="error" spacing={{ mt: 1.5 }} action={act('primary', 'Fix payment', handlePortal)}>
            {`Your last payment could not be confirmed. Fix it to stay on ${PLAN_NAMES[tier]}.`}
          </InlineNotice>
        )}
        {admission?.remaining === 0 && (
          <InlineNotice tone="warning" spacing={{ mt: 1.5 }} action={act('primary', 'See Core', showPlans)}>
            {`You have used your ${admission.limit} free orders. Finish open orders as usual. You can start new orders on ${utcDay(admission.resets_at)}, or now with Core.`}
          </InlineNotice>
        )}
      </Card>

      <Box sx={{ display: 'grid', gap: 1.5, gridTemplateColumns: '1fr', '@container (min-width: 760px)': { gridTemplateColumns: 'repeat(3, 1fr)' } }}>
        <Card title="Dates"><Rows rows={dates} /></Card>
        {usage && (
          <Card title={admission ? 'Usage this month' : 'Usage this period'}>
            {admission ? (
              <>
                <UsageBar label="Orders started" used={admission.used} limit={admission.limit} />
                <Rows rows={[['Orders left', count(admission.remaining)], ...(usage.team ? [['Team', teamText(usage.team)] as const] : [])]} />
              </>
            ) : (
              <>
                {usage.included_allowance > 0 && <UsageBar label="Processed orders" used={usage.processed_orders} limit={usage.included_allowance} />}
                {usage.team && <Rows rows={[['Team', teamText(usage.team)]]} />}
              </>
            )}
          </Card>
        )}
        <Card title="Charges">
          <Rows rows={[charge, ...(additional > 0 ? [[`${count(additional)} additional orders`, additionalRate ?? (pausedSince ? 'Not confirmed' : 'Not charged')] as const] : [])]} />
          {tier !== 'starter' && standing.state !== 'trial' && (
            <>
              <Muted>{additionalRate ? `Additional processed orders are charged at ${additionalRate}.`
                : pausedSince ? 'No additional order charges while renewal is unconfirmed.'
                : 'Additional orders are counted, but not charged.'}</Muted>
              {charge[1].startsWith('$') && <Muted>Your Shopify bill shows the actual charge.</Muted>}
            </>
          )}
        </Card>
      </Box>

      {admission && admission.remaining > 0 && admission.remaining <= FEW_PLACES && canManage && (
        <InlineNotice tone="info" action={act('secondary', 'See Core', showPlans)}>
          {`${admission.remaining} free ${admission.remaining === 1 ? 'order' : 'orders'} left this month. Core includes ${count(standardLimits('core').shippedOrderCap)} orders for ${planPrice('core')} per month.`}
        </InlineNotice>
      )}
    </>
  );

  // During a trial no plan is chosen yet, so none is "current" and none is a downgrade.
  const planAction = (id: Tier) => (standing.state === 'trial' ? 'Choose' : TIER_ORDER[id] > TIER_ORDER[tier] ? 'Upgrade to' : 'Downgrade to');
  const plans = (
    <>
      <Box sx={{ display: 'grid', gap: 1.5, gridTemplateColumns: '1fr', '@container (min-width: 480px)': { gridTemplateColumns: '1fr 1fr' }, '@container (min-width: 760px)': { gridTemplateColumns: 'repeat(4, 1fr)' } }}>
        {PLANS.map((id) => (
          <Card key={id} title={PLAN_NAMES[id]}>
            <Typography sx={{ mt: 0.5, fontSize: 22, fontWeight: 500, color: 'var(--ink)' }}>
              {planPrice(id)}{id !== 'starter' && <Box component="small" sx={{ fontSize: 12, color: 'var(--ink-3)' }}> per month</Box>}
            </Typography>
            <Rows rows={[['Orders per month', count(standardLimits(id).shippedOrderCap)], ['Team', PLAN_SEATS[id]], ['History', `${standardLimits(id).historyDays} days`]]} />
            <Typography sx={{ mt: 1.5, flex: 1, fontSize: 13, color: 'var(--ink-2)' }}>{PLAN_ADDS[id]}</Typography>
            {id === tier && standing.state !== 'trial' ? (
              <Box sx={{ mt: 1.5, height: 36, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 600, color: 'var(--ink-3)' }}>Current plan</Box>
            ) : id !== 'starter' && canManage && (
              <Box sx={{ mt: 1.5, display: 'flex' }}>
                <ActionButton tone="secondary" size="adaptive" grow disabled={openingPortal} onClick={handlePortal}>{`${planAction(id)} ${PLAN_NAMES[id]}`}</ActionButton>
              </Box>
            )}
          </Card>
        ))}
      </Box>
      <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>
        Plan selection and cancellation are managed through Shopify.
      </Typography>
    </>
  );

  return (
    <Box sx={{ bgcolor: 'var(--bg)', minHeight: '100%', containerType: 'inline-size' }}>
      <Box sx={{ p: 2.5, display: 'flex', flexDirection: 'column', gap: 1.5, '@container (max-width: 480px)': { p: 1.5 } }}>
        <Box component="header">
          <Typography component="h1" sx={{ fontSize: 22, fontWeight: 500, lineHeight: 1.2, color: 'var(--ink)' }}>Billing</Typography>
          <Typography sx={{ mt: 0.25, fontSize: 12, color: 'var(--ink-3)' }}>Your plan, usage and payments</Typography>
        </Box>
        <Box role="tablist" aria-label="Billing details" sx={{ display: 'flex', gap: 0.5, borderBottom: '1px solid var(--rule)' }}>
          {([['overview', 'Overview'], ['plans', 'Plans']] as const).map(([id, label]) => (
            <Button key={id} role="tab" id={`billing-${id}-tab`} aria-selected={view === id} aria-controls="billing-panel" onClick={() => setView(id)}
              sx={{ minHeight: 36, borderRadius: '6px 6px 0 0', textTransform: 'none', fontSize: 12, color: view === id ? 'var(--ink)' : 'var(--ink-3)', borderBottom: '2px solid', borderBottomColor: view === id ? 'var(--accent)' : 'transparent', '@media (pointer: coarse)': { minHeight: 44 } }}>
              {label}
            </Button>
          ))}
        </Box>
        {error && !refusal && <InlineNotice tone="error" onDismiss={() => setError(null)}>{error}</InlineNotice>}
        {refusal && (
          <InlineNotice tone="warning" action={refusal.connectionRequired && <Button component="a" href="/settings/connections" size="small" sx={{ textTransform: 'none' }}>Connect Shopify</Button>}>
            {refusal.message}
          </InlineNotice>
        )}
        {readOnly && <InlineNotice tone="info">Contact your shop owner to change the plan or payment.</InlineNotice>}
        <Box id="billing-panel" role="tabpanel" aria-labelledby={`billing-${view}-tab`} sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          {view === 'plans' ? plans : overview}
        </Box>
      </Box>
    </Box>
  );
};
export default BillingSettings;

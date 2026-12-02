import { getSessionGeneration } from '../../utils/authStore';
/* eslint-disable @typescript-eslint/no-unused-vars */
// apps/frontend/src/pages/account-settings/BillingSettings.tsx
//
// BILLING SETTINGS (UX-02)
// -------------------------
// Shows current plan, usage meters, 3 account-status states, and
// a recommended-upgrade sidebar.
//
// Data:
//   GET  /api/v1/billing/subscription → SubscriptionData
//   GET  /api/v1/billing/usage        → UsageData (non-fatal)
//   POST /api/v1/billing/checkout     → Stripe/Shopify checkout redirect
//   POST /api/v1/billing/portal       → Stripe customer portal redirect

import { TIER_ORDER } from '@lasyncro/commercial-policy';
import React, { useEffect, useRef, useState } from 'react';
import {
  Box, Typography, Button, Alert, CircularProgress, Divider,
} from '@mui/material';
import { useTheme, alpha } from '@mui/material/styles';
import { ExternalLink, Check, Users } from 'lucide-react';
import { axiosInstance } from '../../api/axiosConfig';
import type { Tier } from '../../config/tiers';
import {
  PEGGED_DISPLAY_PRICES, formatDisplayPrice, annualSavings, type BillingCurrency,
} from '../../config/pricingDisplay';
import { useEntitlements } from '../../contexts/EntitlementsContext';
import { useCapStatus } from '../../hooks/useCapStatus';
import { useAuth } from '../../contexts/AuthContext';
import { useBillingUsage, type BillingUsageData } from '../../hooks/useBillingUsage';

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

// ─────────────────────────────────────────────
// Static plan metadata (aligns with design system)
// ─────────────────────────────────────────────

const PLAN_FEATURES: Record<string, string[]> = {
  starter: [
    'Real-time inventory',
    'Stock alerts',
    '1 location',
    '30-day history',
  ],
  core: [
    'Everything in Starter',
    'Processed-order allowance with automatic overage',
    '3 non-owner seats',
    '1 location',
    '90-day history',
    'Receive / stow / pick / pack / ship',
    'Barcode scanning',
  ],
  growth: [
    'Everything in Core',
    'Higher processed-order allowance with automatic overage',
    '10 non-owner seats',
    '3 locations',
    '365-day history',
    'Demand forecasting',
    'Floor planning',
  ],
  scale: [
    'Everything in Growth',
    'Highest self-service processed-order allowance',
    '25 non-owner seats',
    '10 locations',
    '730-day history',
  ],
};

const PLAN_BLURBS: Record<string, string> = {
  starter: 'Inventory visibility for shops getting operational control.',
  core: 'Run structured warehouse execution with barcode workflows.',
  growth: 'More capacity and operational intelligence for growing teams.',
  scale: 'High-capacity warehouse operations for higher-volume teams.',
};

const PLAN_SEATS: Record<string, string> = {
  starter: 'Owner only',
  core: '3 non-owner seats',
  growth: '10 non-owner seats',
  scale: '25 non-owner seats',
};

const NEXT_TIER: Partial<Record<string, string>> = {
  starter: 'core',
  core: 'growth',
  growth: 'scale',
};

const UPGRADE_TIERS = ['core', 'growth', 'scale'] as const;

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

interface SubscriptionData {
  tier: string;
  status: string;
  billing_interval: string | null;
  trial_ends_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  canceled_at: string | null;
  // SHB-03/04: provider + backend-composed Shopify Managed Pricing URL
  billing_provider?: 'stripe' | 'shopify' | null;
  manage_billing_url?: string | null;
  can_manage_billing?: boolean;
  billing_eligibility?: { eligible: boolean; error?: string };
}

type UsageData = BillingUsageData;

export const __billingSettingsTestHooks = {
  navigateSameTab: (url: string) => window.location.assign(url),
};

// ─────────────────────────────────────────────
// Date helpers
// ─────────────────────────────────────────────

function daysUntil(dateStr: string): number {
  return Math.max(0, Math.ceil((new Date(dateStr).getTime() - Date.now()) / (1000 * 60 * 60 * 24)));
}

function fmtDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}

function fmtShortDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

// ─────────────────────────────────────────────
// Status chip  (active · trialing · past due)
// ─────────────────────────────────────────────

function StatusChip({
  label, color, dot = false,
}: { label: string; color: 'success' | 'warning' | 'error'; dot?: boolean }) {
  const theme = useTheme();
  const main = theme.palette[color].main;
  return (
    <Box sx={{
      display: 'inline-flex', alignItems: 'center', gap: 0.75,
      fontSize: '10px', fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase',
      color: main,
      background: alpha(main, 0.1),
      border: '0.5px solid var(--rule)',
      borderRadius: '100px', px: 1.25, py: 0.5,
    }}>
      {dot && <Box sx={{ width: 6, height: 6, borderRadius: '50%', background: main, flexShrink: 0 }} />}
      {label}
    </Box>
  );
}

// ─────────────────────────────────────────────
// Usage meter
// ─────────────────────────────────────────────

function UsageMeter({
  label, used, cap, unit,
}: { label: string; used: number; cap: number; unit: string }) {
  const theme = useTheme();
  const infinite = cap === Infinity || cap <= 0;
  const { pct, level } = useCapStatus(used, cap, [0.75, 0.9]);

  let fill: string, note: string, noteColor: string;
  if (level === 'blocked') {
    fill = theme.palette.error.main; note = 'Limit reached'; noteColor = theme.palette.error.main;
  } else if (level === 'urgent') {
    fill = theme.palette.error.main; note = 'Almost at limit'; noteColor = theme.palette.error.main;
  } else if (level === 'warn') {
    fill = theme.palette.warning.main; note = 'Approaching limit'; noteColor = theme.palette.warning.main;
  } else {
    fill = theme.palette.success.main; note = 'On track'; noteColor = theme.palette.text.secondary;
  }

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', mb: 1 }}>
        <Typography sx={{ fontSize: 13, fontWeight: 500, color: 'text.secondary' }}>{label}</Typography>
        <Typography sx={{ fontSize: 13, fontWeight: 600, color: 'text.primary' }}>
          {used.toLocaleString('en-US')}{' '}
          <Box component="span" sx={{ fontWeight: 400, color: 'text.secondary' }}>
            / {infinite ? '∞' : cap.toLocaleString('en-US')} {unit}
          </Box>
        </Typography>
      </Box>
      <Box sx={{ height: 8, borderRadius: '100px', background: 'var(--bg)', overflow: 'hidden' }}>
        {!infinite && (
          <Box sx={{
            height: '100%', width: `${pct}%`,
            borderRadius: '100px', background: fill, transition: 'width 0.4s ease',
          }} />
        )}
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mt: 0.875 }}>
        <Typography sx={{ fontSize: 11, fontWeight: 600, color: noteColor }}>{note}</Typography>
        {!infinite && (
          <Typography sx={{ fontSize: 11, fontWeight: 300, color: 'text.disabled' }}>
            · {pct}% used
          </Typography>
        )}
      </Box>
    </Box>
  );
}

// ─────────────────────────────────────────────
// Annual savings callout (inside usage panel)
// ─────────────────────────────────────────────

function AnnualSavingsCallout({
  currency, tierId, onSwitch,
}: { currency: BillingCurrency; tierId: Exclude<Tier, 'starter'>; onSwitch: () => void }) {
  const theme = useTheme();
  const savings = annualSavings(tierId, currency);
  if (!savings) return null;

  return (
    <Box sx={{
      display: 'flex', alignItems: 'center', gap: 1.5, mt: 3, px: 2, py: 1.75,
      background: alpha(theme.palette.primary.main, 0.08),
      border: '0.5px solid var(--rule)',
      borderRadius: '10px',
    }}>
      {/* Dollar-sign icon (inline SVG — no extra dep) */}
      <Box
        component="svg" width={18} height={18} viewBox="0 0 24 24"
        fill="none" stroke={theme.palette.primary.main}
        strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round"
        sx={{ flexShrink: 0 }}
      >
        <path d="M12 2v20M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6" />
      </Box>
      <Box sx={{ flex: 1 }}>
        <Typography sx={{ fontSize: 12.5, fontWeight: 600, color: 'text.primary' }}>
          Switch to annual and save {formatDisplayPrice(savings, currency)}/year
        </Typography>
        <Typography sx={{ fontSize: 11.5, fontWeight: 300, color: 'text.secondary', mt: 0.125 }}>
          Same plan, ~20% off — billed once a year.
        </Typography>
      </Box>
      <Typography
        onClick={onSwitch}
        sx={{ fontSize: 12, fontWeight: 600, color: 'primary.main', cursor: 'pointer', flexShrink: 0 }}
      >
        Switch
      </Typography>
    </Box>
  );
}

// ─────────────────────────────────────────────
// Recommended upgrade card (right sidebar)
// ─────────────────────────────────────────────

function RecommendedUpgrade({
  tierId, currency, billingInterval, onUpgrade, upgrading,
}: {
  tierId: string;
  currency: BillingCurrency;
  billingInterval: 'monthly' | 'annual';
  onUpgrade: (id: string) => void;
  upgrading: string | null;
}) {
  const theme = useTheme();
  if (!(tierId in PEGGED_DISPLAY_PRICES)) return null;

  const tierKey = tierId as keyof typeof PEGGED_DISPLAY_PRICES;
  const isAnnual = billingInterval === 'annual';
  const monthly = PEGGED_DISPLAY_PRICES[tierKey][currency].monthly;
  const annual  = PEGGED_DISPLAY_PRICES[tierKey][currency].annual / 12;
  const displayPrice = formatDisplayPrice(isAnnual ? annual : monthly, currency);
  const tierLabel = tierId.charAt(0).toUpperCase() + tierId.slice(1);
  const isFeatured = tierId === 'growth';

  return (
    <Box sx={{ px: 3, py: 3, background: 'var(--bg)' }}>
      <Typography sx={{
        fontSize: 11, fontWeight: 600, letterSpacing: '0.1em', textTransform: 'uppercase',
        color: 'text.secondary', mb: 1.5,
      }}>
        Recommended upgrade
      </Typography>

      <Box sx={{
        background: 'var(--surface)',
        border: '0.5px solid var(--rule)',
        borderRadius: '12px', p: 2.25,
      }}>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1 }}>
          <Typography sx={{ fontSize: 14, fontWeight: 600, color: 'text.primary' }}>{tierLabel}</Typography>
          {isFeatured && (
            <Box component="span" sx={{
              fontSize: '9px', fontWeight: 600, letterSpacing: '0.07em', textTransform: 'uppercase',
              color: 'primary.main',
              background: alpha(theme.palette.primary.main, 0.08),
              border: '0.5px solid var(--rule)',
              borderRadius: '100px', px: 1, py: 0.375, whiteSpace: 'nowrap',
            }}>
              Most popular
            </Box>
          )}
        </Box>

        <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 0.375, mb: 2 }}>
          <Typography sx={{
            fontSize: 30, fontWeight: 400, lineHeight: 1, letterSpacing: '-0.02em', color: 'text.primary',
          }}>
            {displayPrice}
          </Typography>
          <Typography sx={{ fontSize: 12, fontWeight: 500, color: 'text.secondary' }}>/mo</Typography>
        </Box>

        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.125, mb: 2 }}>
          {(PLAN_FEATURES[tierId] ?? []).map((f) => (
            <Box key={f} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
              <Box
                component="svg" width={13} height={13} viewBox="0 0 24 24"
                fill="none" stroke={theme.palette.primary.main}
                strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round"
                sx={{ flexShrink: 0, mt: '2px' }}
              >
                <path d="M20 6L9 17l-5-5" />
              </Box>
              <Typography sx={{ fontSize: 12.5, fontWeight: 300, lineHeight: 1.35, color: 'text.secondary' }}>
                {f}
              </Typography>
            </Box>
          ))}
        </Box>

        <Button
          fullWidth variant="contained"
          disabled={upgrading !== null}
          onClick={() => onUpgrade(tierId)}
          endIcon={upgrading === tierId ? <CircularProgress size={12} color="inherit" /> : undefined}
          sx={{
            height: 40, borderRadius: '8px', fontWeight: 600, fontSize: 13,
            bgcolor: 'var(--accent)', color: 'var(--accent-ink)',
            '&:hover': { bgcolor: 'var(--accent)', opacity: 0.88 },
          }}
        >
          {upgrading === tierId ? 'Redirecting…' : `Upgrade to ${tierLabel}`}
        </Button>

        <Typography sx={{ textAlign: 'center', mt: 1.25, fontSize: 11.5, fontWeight: 300, color: 'text.secondary' }}>
          {PLAN_SEATS[tierId]}
        </Typography>
      </Box>
    </Box>
  );
}

// ─────────────────────────────────────────────
// Tier card (plan selector grid)
// ─────────────────────────────────────────────

function TierCard({
  tierId, currency, billingInterval, currentTier, onUpgrade, upgrading,
}: {
  tierId: Tier;
  currency: BillingCurrency;
  billingInterval: 'monthly' | 'annual';
  currentTier: Tier;
  onUpgrade: (id: string) => void;
  upgrading: string | null;
}) {
  const theme = useTheme();
  const isCurrent = tierId === currentTier;
  const action = TIER_ORDER[tierId] > TIER_ORDER[currentTier] ? 'Upgrade' : 'Downgrade';
  const isFeatured = tierId === 'growth';
  const isAnnual   = billingInterval === 'annual';
  const tierLabel  = tierId.charAt(0).toUpperCase() + tierId.slice(1);
  const hasPricing = tierId in PEGGED_DISPLAY_PRICES;
  const tierKey    = tierId as keyof typeof PEGGED_DISPLAY_PRICES;

  const priceDisplay = hasPricing
    ? formatDisplayPrice(
        isAnnual
          ? PEGGED_DISPLAY_PRICES[tierKey][currency].annual / 12
          : PEGGED_DISPLAY_PRICES[tierKey][currency].monthly,
        currency,
      )
    : 'Free';

  const annualSaveAmt: number | null = hasPricing && isAnnual
    ? annualSavings(tierId as Exclude<Tier, 'starter'>, currency)
    : null;

  const cardBg     = isFeatured ? alpha(theme.palette.primary.main, 0.06) : 'var(--surface)';

  return (
    <Box sx={{
      position: 'relative', display: 'flex', flexDirection: 'column',
      background: cardBg, border: '0.5px solid var(--rule)',
      borderRadius: '12px', p: '22px 20px', flex: 1, minWidth: 0,
    }}>
      {/* "Most popular" badge */}
      {isFeatured && !isCurrent && (
        <Box sx={{
          position: 'absolute', top: -10, left: 20,
          fontSize: '10px', fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase',
          color: 'var(--accent-ink)', background: 'var(--accent)',
          px: 1.25, py: 0.5, borderRadius: '100px', whiteSpace: 'nowrap',
        }}>
          Most popular
        </Box>
      )}

      <Typography sx={{ fontSize: 14, fontWeight: 600, letterSpacing: '0.01em', color: 'text.primary' }}>
        {tierLabel}
      </Typography>
      <Typography sx={{ fontSize: 12, fontWeight: 300, lineHeight: 1.5, color: 'text.secondary', mt: 0.875, minHeight: 54 }}>
        {PLAN_BLURBS[tierId] ?? ''}
      </Typography>

      {/* Price */}
      <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 0.375, mt: 0.75 }}>
        <Typography sx={{
          fontSize: 38, fontWeight: 400, lineHeight: 1, letterSpacing: '-0.02em', color: 'text.primary',
        }}>
          {priceDisplay}
        </Typography>
        {hasPricing && (
          <Typography sx={{ fontSize: 13, fontWeight: 500, color: 'text.secondary' }}>/mo</Typography>
        )}
      </Box>

      {/* Annual save badge or spacer */}
      <Box sx={{ height: 18, mt: 0.625 }}>
        {annualSaveAmt != null && (
          <Box component="span" sx={{
            fontSize: '11px', fontWeight: 600, color: 'primary.main',
            background: alpha(theme.palette.primary.main, 0.08),
            px: 1, py: 0.375, borderRadius: '100px',
          }}>
            Save {formatDisplayPrice(annualSaveAmt, currency)}/yr
          </Box>
        )}
      </Box>

      {/* Seats */}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.875, mt: 2 }}>
        <Users size={14} color={theme.palette.text.disabled} />
        <Typography sx={{ fontSize: 12, fontWeight: 500, color: 'text.secondary' }}>
          {PLAN_SEATS[tierId]}
        </Typography>
      </Box>

      {/* CTA */}
      <Box sx={{ mt: 2 }}>
        {isCurrent ? (
          <Box sx={{
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 0.875, height: 40,
            border: '0.5px solid var(--rule)',
            background: alpha(theme.palette.success.main, 0.08),
            borderRadius: '8px',
          }}>
            <Check size={14} color={theme.palette.success.main} strokeWidth={2} />
            <Typography sx={{ fontSize: 13, fontWeight: 600, color: 'success.main' }}>Current plan</Typography>
          </Box>
        ) : (
          <Button
            fullWidth
            variant={isFeatured ? 'contained' : 'outlined'}
            size="small"
            disabled={upgrading !== null}
            onClick={() => onUpgrade(tierId)}
            endIcon={upgrading === tierId ? <CircularProgress size={12} color="inherit" /> : undefined}
            sx={{
              height: 40, borderRadius: '8px', fontWeight: 600, fontSize: 13,
              ...(isFeatured
                ? { bgcolor: 'var(--accent)', color: 'var(--accent-ink)', '&:hover': { bgcolor: 'var(--accent)', opacity: 0.88 } }
                : { borderColor: 'var(--rule)', color: 'text.primary', '&:hover': { borderColor: 'text.disabled' } }),
            }}
          >
            {upgrading === tierId ? 'Redirecting…' : `${action} to ${tierLabel}`}
          </Button>
        )}
      </Box>

      {/* Feature list */}
      <Box sx={{ borderTop: `1px solid ${'var(--rule)'}`, mt: 2.25, pt: 1.875, display: 'flex', flexDirection: 'column', gap: 1.25 }}>
        {(PLAN_FEATURES[tierId] ?? []).map((f) => (
          <Box key={f} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
            <Box
              component="svg" width={14} height={14} viewBox="0 0 24 24"
              fill="none" stroke={theme.palette.primary.main}
              strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round"
              sx={{ flexShrink: 0, mt: '2px' }}
            >
              <path d="M20 6L9 17l-5-5" />
            </Box>
            <Typography sx={{ fontSize: 12.5, fontWeight: 300, lineHeight: 1.35, color: 'text.secondary' }}>
              {f}
            </Typography>
          </Box>
        ))}
      </Box>
    </Box>
  );
}

// ─────────────────────────────────────────────
// Plan header  (3 status states)
// ─────────────────────────────────────────────

function PlanHeader({
  sub, currentTier, onPortal, openingPortal, onUpgrade, manageLabel, manageDisabled,
}: {
  sub: SubscriptionData;
  currentTier: string;
  onPortal: () => void;
  openingPortal: boolean;
  onUpgrade: (tierId: string) => void;
  manageLabel?: string;
  manageDisabled?: boolean;
}) {
  const theme = useTheme();
  const tierLabel   = currentTier.charAt(0).toUpperCase() + currentTier.slice(1);
  const isTrialing  = sub.status === 'trialing';
  const isPastDue   = sub.status === 'past_due';
  const billingLine = sub.billing_interval && sub.current_period_end
    ? `Billed ${sub.billing_interval} · renews ${fmtDate(sub.current_period_end)}`
    : null;

  const daysLeft = isTrialing && sub.trial_ends_at ? daysUntil(sub.trial_ends_at) : 0;

  return (
    <Box sx={{ border: '0.5px solid var(--rule)', borderRadius: '16px', overflow: 'hidden' }}>
      {/* Plan name row */}
      <Box sx={{
        display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between',
        gap: 2.5, px: 3.5, py: 3,
        borderBottom: (isTrialing || isPastDue) ? `1px solid ${'var(--rule)'}` : 'none',
      }}>
        <Box>
          <Typography sx={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'text.secondary' }}>
            Your plan
          </Typography>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.375, mt: 0.875 }}>
            <Typography sx={{
              fontSize: 26, fontWeight: 400, color: 'text.primary',
            }}>
              {tierLabel}
            </Typography>
            {isPastDue ? (
              <StatusChip label="Past due" color="error" />
            ) : isTrialing ? (
              <StatusChip label="Trialing" color="warning" />
            ) : (
              <StatusChip label="Active" color="success" dot />
            )}
          </Box>
          {billingLine && !isTrialing && !isPastDue && (
            <Typography sx={{ fontSize: 13, fontWeight: 300, color: 'text.secondary', mt: 1 }}>
              {billingLine}
            </Typography>
          )}
        </Box>

        <Button
          size="small" variant="outlined"
          startIcon={<ExternalLink size={14} />}
          disabled={openingPortal || manageDisabled}
          onClick={onPortal}
          sx={{
            flexShrink: 0, height: 40, borderRadius: '8px', fontWeight: 600, fontSize: 13,
            borderColor: 'divider', color: 'text.secondary',
            '&:hover': { borderColor: 'text.disabled' },
          }}
        >
          {openingPortal ? 'Opening…' : manageLabel ?? 'Manage billing'}
        </Button>
      </Box>

      {/* Trialing alert */}
      {isTrialing && sub.trial_ends_at && (
        <Box sx={{ px: 3.5, py: 2.5 }}>
          <Box sx={{
            p: '14px 16px',
            background: alpha(theme.palette.warning.main, 0.08),
            border: '0.5px solid var(--rule)',
            borderRadius: '10px',
          }}>
            <Typography sx={{
              fontSize: 22, color: 'text.primary',
            }}>
              {daysLeft} {daysLeft === 1 ? 'day' : 'days'} left
            </Typography>
            <Typography sx={{ fontSize: 12, fontWeight: 300, lineHeight: 1.45, color: 'text.secondary', mt: 0.375 }}>
              on your {tierLabel} trial. Choose a paid plan to keep warehouse execution, forecasting, and operational planning.
            </Typography>
            <Button
              variant="contained" size="small" onClick={() => onUpgrade(currentTier)} disabled={openingPortal}
              sx={{
                mt: 1.5, height: 34, borderRadius: '8px', fontWeight: 600, fontSize: 12,
                bgcolor: 'var(--accent)', color: 'var(--accent-ink)', '&:hover': { bgcolor: 'var(--accent)', opacity: 0.88 },
              }}
            >
              Add payment method
            </Button>
          </Box>
        </Box>
      )}

      {/* Past due alert */}
      {isPastDue && (
        <Box sx={{ px: 3.5, py: 2.5 }}>
          <Box sx={{
            display: 'flex', alignItems: 'flex-start', gap: 1, p: '14px 16px',
            background: alpha(theme.palette.error.main, 0.08),
            border: '0.5px solid var(--rule)',
            borderRadius: '10px',
          }}>
            {/* Warning triangle SVG */}
            <Box
              component="svg" width={16} height={16} viewBox="0 0 24 24"
              fill="none" stroke={theme.palette.error.main}
              strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"
              sx={{ flexShrink: 0, mt: '1px' }}
            >
              <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0zM12 9v4M12 17h.01" />
            </Box>
            <Box sx={{ flex: 1 }}>
              <Typography sx={{ fontSize: 12.5, fontWeight: 300, lineHeight: 1.5, color: 'text.secondary' }}>
                Payment failed. Update your card to avoid losing access.
              </Typography>
              <Button
                variant="contained" size="small" onClick={onPortal} disabled={openingPortal}
                sx={{
                  mt: 1.5, height: 34, borderRadius: '8px', fontWeight: 600, fontSize: 12,
                  bgcolor: 'error.main', color: theme.palette.common.white, '&:hover': { bgcolor: alpha(theme.palette.error.main, 0.9) },
                }}
              >
                Update payment
              </Button>
            </Box>
          </Box>
        </Box>
      )}
    </Box>
  );
}

// ─────────────────────────────────────────────
// Billing interval toggle
// ─────────────────────────────────────────────

function BillingToggle({
  value, onChange,
}: { value: 'monthly' | 'annual'; onChange: (v: 'monthly' | 'annual') => void }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
      <Typography sx={{ fontSize: 13, fontWeight: 500, color: 'text.primary' }}>Billing</Typography>
      <Box sx={{
        display: 'flex',
        background: 'var(--bg)',
        border: '0.5px solid var(--rule)',
        borderRadius: '10px', p: '3px',
      }}>
        {(['monthly', 'annual'] as const).map((iv) => (
          <Box
            key={iv}
            onClick={() => onChange(iv)}
            sx={{
              px: 2, py: 0.875, borderRadius: '7px', cursor: 'pointer',
              fontSize: 12.5, fontWeight: 600,
              color: value === iv ? 'text.primary' : 'text.secondary',
              background: value === iv ? 'var(--surface)' : 'transparent',
              transition: 'all 0.12s',
            }}
          >
            {iv.charAt(0).toUpperCase() + iv.slice(1)}
          </Box>
        ))}
      </Box>
      {value === 'annual' && (
        <Typography sx={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.03em', color: 'primary.main' }}>
          Save ~20% billed annually
        </Typography>
      )}
    </Box>
  );
}

// ─────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────

const BillingSettings: React.FC = () => {
  const { user } = useAuth();
  return <BillingSettingsContent key={`${user?.shop_id}:${user?.id}:${user?.role}:${getSessionGeneration()}`} />;
};

const BillingSettingsContent: React.FC = () => {
  const { tier: currentTier, refresh: refreshEntitlements } = useEntitlements();
  const { user } = useAuth();
  const currency: BillingCurrency = 'USD';

  const [sub, setSub]                   = useState<SubscriptionData | null>(null);
  const [loading, setLoading]           = useState(true);
  const [error, setError]               = useState<string | null>(null);
  const billingInterval = 'monthly' as const;
  const [upgrading, setUpgrading]       = useState<string | null>(null);
  const [openingPortal, setOpPortal]    = useState(false);
  const planCardsRef                    = useRef<HTMLDivElement>(null);
  const billingEntryRedirectedRef       = useRef(false);
  const isOwner = user?.role === 'owner';
  const canSeeBillingUsage = isOwner;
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
  const { data: usage } = useBillingUsage({ enabled: canSeeBillingUsage });

  useEffect(() => {
    let cancelled = false;
    if (!isOwner) { setLoading(false); return; }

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
        const planHandle = params.get('plan_handle');
        const billingEntryRequired = params.get('billing_entry') === 'required';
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
  }, [refreshEntitlements, isOwner]);

  const handleUpgrade = async (tierId: string) => {
    if (!canManage) return;
    setUpgrading(tierId);
    await openShopifyBilling();
    if (current()) setUpgrading(null);
  };
  const handlePortal = openShopifyBilling;


  if (loading) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', pt: 4 }}>
        <CircularProgress size={24} />
      </Box>
    );
  }

  const tier       = currentTier ?? 'starter';
  const nextTierId = NEXT_TIER[tier];
  // SHB-03/04: Shopify-billed shops manage plans exclusively on Shopify's
  // hosted Managed Pricing page — all Stripe CTAs retarget or hide.
  const canOpenManageBilling = canManage && !openingPortal;

  if (isOwner && !sub) {
    return <Box sx={{ p: 2.5 }}><Alert severity="error">{error ?? 'Unable to load billing information. Please try again.'}</Alert></Box>;
  }
  if (!isOwner || sub?.can_manage_billing !== true) {
    return <Box sx={{ p: 2.5 }}><Alert severity="info">Contact your shop owner to manage the subscription.</Alert></Box>;
  }

  if (!canManage) {
    const eligibilityError = sub?.billing_eligibility?.error;
    const failure = eligibilityError
      ? billingFailure({ response: { data: { error: eligibilityError } } })
      : { message: 'Billing eligibility could not be confirmed. Please try again or contact support.', connectionRequired: false };
    return <Box sx={{ p: 2.5 }}>
      <Alert severity="info">{failure.message}</Alert>
      {failure.connectionRequired && <Button component="a" href="/settings/connections">Connect Shopify</Button>}
    </Box>;
  }

  const periodLabel = usage?.period_starts_at && usage.period_ends_at
    ? `${fmtShortDate(usage.period_starts_at)} – ${fmtShortDate(usage.period_ends_at)}, ${new Date(usage.period_ends_at).getFullYear()}`
    : null;

  return (
    // ISS-SCALE2: BillingSettings was the only settings tab not using
    // SettingsPageWrapper, so it rendered flush against the shell's
    // edges with no padding. Not using the wrapper directly since its
    // maxWidth: 640 would break the 3-column tier grid and 2-column
    // usage panel — matching only its p: 2.5 edge padding instead.
    <Box sx={{ bgcolor: 'var(--bg)', minHeight: '100%', p: 2.5 }}>
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      {error && (
        <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>
      )}

      {connectionRequired && <Button component="a" href="/settings/connections">Connect Shopify</Button>}

      {/* Plan header — status-aware */}
      {sub && (
        <PlanHeader
          sub={sub}
          currentTier={tier}
          onPortal={handlePortal}
          openingPortal={openingPortal}
          onUpgrade={handleUpgrade}
          manageLabel="Manage billing"
          manageDisabled={!canOpenManageBilling}
        />
      )}

      {/* Two-column: usage meters + recommended upgrade */}
      {canSeeBillingUsage && usage && (
        <Box sx={{
          border: '0.5px solid var(--rule)',
          borderRadius: '16px', overflow: 'hidden',
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', md: '1.55fr 1fr' },
        }}>
          {/* Left: usage */}
          <Box sx={{ px: 3.5, py: 3, borderRight: { md: `1px solid ${'var(--rule)'}` }, borderBottom: { xs: `1px solid ${'var(--rule)'}`, md: 'none' } }}>
            <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', mb: 2.5 }}>
              <Typography sx={{ fontSize: 14, fontWeight: 600, color: 'text.primary' }}>
                Usage this period
              </Typography>
              {periodLabel && (
                <Typography sx={{ fontSize: 12.5, fontWeight: 300, color: 'text.secondary' }}>
                  {periodLabel}
                </Typography>
              )}
            </Box>

            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
              {usage.included_allowance > 0 && (
                <UsageMeter
                  label="Processed orders"
                  used={usage.processed_orders}
                  cap={usage.included_allowance}
                  unit="orders"
                />
              )}
              {usage.included_allowance > 0 && (
                <Box sx={{ display: 'grid', gap: 1.25 }}>
                  <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
                    {usage.remaining_included.toLocaleString('en-US')} included processed orders remaining before overage.
                  </Typography>
                  <Divider />
                  <Typography sx={{ fontSize: 13, fontWeight: 600, color: 'text.primary' }}>
                    Overage billing
                  </Typography>
                  <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
                    Automatic
                    {usage.overage_rate_cents != null
                      ? ` · ${formatCents(usage.overage_rate_cents)} per additional processed order`
                      : ''}
                  </Typography>
                  <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
                    Processing continues normally after your included allowance is used.
                  </Typography>
                  {usage.overage_units > 0 && (
                    <Box sx={{ display: 'grid', gap: 0.5, mt: 0.5 }}>
                      <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
                        Total processed: {usage.processed_orders.toLocaleString('en-US')}
                      </Typography>
                      <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
                        Included: {usage.included_allowance.toLocaleString('en-US')}
                      </Typography>
                      <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
                        Additional: {usage.overage_units.toLocaleString('en-US')}
                      </Typography>
                      <Typography sx={{ fontSize: 12, fontWeight: 600, color: 'text.primary' }}>
                        Estimated overage: {formatCents(usage.estimated_overage_cents)}
                      </Typography>
                    </Box>
                  )}
                </Box>
              )}
            </Box>

            {/* SHB-03/04: interval switching is Stripe-only; Shopify intervals are set on the hosted pricing page */}
          </Box>

          {/* Right: recommended upgrade */}
          {nextTierId && (
            <RecommendedUpgrade
              tierId={nextTierId}
              currency={currency}
              billingInterval={billingInterval}
              onUpgrade={handleUpgrade}
              upgrading={upgrading}
            />
          )}
        </Box>
      )}

      <Divider />

      {/* Billing toggle + plan cards */}
      <Box ref={planCardsRef}>
        {/* SHB-03/04: monthly/annual selection happens on Shopify's hosted page for App Store merchants */}

        <Box sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, 1fr)' },
          // ISS-SCALE4: 'start' let each card size to its own content;
          // Scale's feature list is legitimately one line shorter than
          // Core/Growth after the ISS-SCALE1 copy fix, making it look
          // broken/incomplete next to the other two. 'stretch' matches
          // all three cards to the tallest, which TierCard's
          // flexDirection:'column' + flex:1 already supports.
          gap: 1.75, alignItems: 'stretch',
        }}>
          {UPGRADE_TIERS.map((tierId) => (
            <TierCard
              key={tierId}
              tierId={tierId}
              currency={currency}
              billingInterval={billingInterval}
              currentTier={tier}
              onUpgrade={handleUpgrade}
              upgrading={upgrading}
            />
          ))}
        </Box>
      </Box>

      <Typography sx={{ fontSize: 11.5, color: 'text.secondary', textAlign: 'center', pb: 1 }}>
        Plan selection and cancellation are managed through Shopify.
      </Typography>
    </Box>
    </Box>
  );
};
export default BillingSettings;

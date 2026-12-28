// @lasyncro/commercial-policy — account standing (PLAN-ACCESS-01 B1).
//
// The one rule that turns a stored subscription into effective access. Pure: the
// caller supplies the row and the clock. The expiry workers record an ended plan
// up to hours later; access must not wait for them, so the same rule as their
// discovery functions (list_trialing_tenants, list_expired_shopify_grace_tenants)
// is applied on every read.
//
// Only a CONFIRMED end removes access. A renewal or provider answer that is still
// missing never does (owner-ratified E1).

import type { Tier } from './tiers.js';
import { isValidTier } from './tiers.js';

export type AccountStandingState =
  | 'basic'           // the free plan
  | 'trial'
  | 'active'
  | 'payment_problem' // access kept
  | 'ending'          // cancelled, access kept until accessEndsAt
  | 'ended';          // a paid plan or trial whose confirmed end has passed

export interface SubscriptionFacts {
  tier: string | null | undefined;
  status: string | null | undefined;
  billingProvider: string | null | undefined;
  trialEndsAt: Date | string | null | undefined;
  currentPeriodEnd: Date | string | null | undefined;
}

export interface AccountStanding {
  state: AccountStandingState;
  /** The stored plan. Never use it to decide access. */
  planTier: Tier;
  /** The plan that decides access now. */
  effectiveTier: Tier;
  /** The confirmed end of access, when there is one. Access stops at this instant. */
  accessEndsAt: Date | null;
}

function toDate(value: Date | string | null | undefined): Date | null {
  if (value == null) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function describe(facts: SubscriptionFacts): { state: AccountStandingState; accessEndsAt: Date | null } {
  switch (facts.status) {
    case 'trialing':
      return { state: 'trial', accessEndsAt: toDate(facts.trialEndsAt) };
    case 'canceled':
      return { state: 'ending', accessEndsAt: toDate(facts.currentPeriodEnd) };
    case 'past_due':
    case 'unpaid':
      // Stripe reports the end of an unpaid subscription itself; its period end is the unpaid period's.
      return {
        state: 'payment_problem',
        accessEndsAt: facts.status === 'past_due' && facts.billingProvider === 'shopify' ? toDate(facts.currentPeriodEnd) : null,
      };
    default:
      // A period end in the past is an unconfirmed renewal here, not an end of access.
      return { state: 'active', accessEndsAt: null };
  }
}

/** Missing rows and unknown plans fail closed to Basic. */
export function resolveAccountStanding(facts: SubscriptionFacts | null | undefined, now: Date): AccountStanding {
  const planTier: Tier = isValidTier(facts?.tier) ? facts!.tier as Tier : 'starter';
  if (!facts || planTier === 'starter') {
    return { state: 'basic', planTier: 'starter', effectiveTier: 'starter', accessEndsAt: null };
  }
  const { state, accessEndsAt } = describe(facts);
  if (accessEndsAt && now.getTime() >= accessEndsAt.getTime()) {
    return { state: 'ended', planTier, effectiveTier: 'starter', accessEndsAt };
  }
  return { state, planTier, effectiveTier: planTier, accessEndsAt };
}

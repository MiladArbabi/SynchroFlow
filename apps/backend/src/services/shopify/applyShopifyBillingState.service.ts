// apps/backend/src/services/shopify/applyShopifyBillingState.service.ts
//
// Shopify Billing State Application (SHB-01, SHB-08)
// -----------------------------------------------------
// Applies the canonical Shopify App Pricing state resolved from Partner API
// activeSubscription. Redirect reconciliation, scheduled durability sweeps,
// and legacy/secondary webhook paths all route through this boundary rather
// than writing shop_subscriptions or entitlements directly.
//
// Single source of truth for "given a shop, make shop_subscriptions and
// entitlements match Shopify's live billing state right now." Both
// callers own their own logging/analytics — this function only mutates
// state and returns the resolved ShopifyBillingState for that purpose.

import type { Knex } from 'knex';
import { getTierConfig, Tier } from '@lasyncro/backend-core/config/tiers.js';
import { modulesForTier, flagsForTier } from '@lasyncro/commercial-policy';
import { EntitlementsService } from '@lasyncro/backend-core/services/entitlements.service.js';
import { EntitlementRevocationService } from '../entitlement-revocation.service.js';
import { fetchShopifyBillingState, ShopifyBillingState } from './shopifyBillingReconciliation.service.js';
import { lockShopSubscriptionTransition, transitionShopSubscription } from '../billing/subscriptionTransition.service.js';
import { rotatePaidUsagePeriod } from '../../api/billing/usagePeriod.service.js';
import { withTenant } from '@lasyncro/backend-core/db.js';
import { lockShopifyAdminCredentialRotation } from './shopifyAdminCredential.repository.js';
import { lockShopifyUninstallHoldGuard } from './shopifyUninstallVerification.repository.js';
import { evaluateTrialRestoration, hasTrialRestorationCandidate } from './shopifyTrialInterruption.service.js';

/** Local commercial facts read BEFORE a provider observation, revalidated under lock afterwards. */
export interface LocalCommercialSnapshot {
  billingProvider: string | null;
  tier: string;
  status: string;
  trialEndsAt: number | null;
  currentPeriodStart: number | null;
  currentPeriodEnd: number | null;
}

/** A provider observation taken outside any lifecycle lock, with the local state it was taken against. */
export interface ObservedShopifyBilling {
  state: ShopifyBillingState;
  local: LocalCommercialSnapshot | null;
}

/** Local authority moved after the provider observation: the observation must be retaken. */
export class ShopifyBillingObservationStaleError extends Error {
  constructor(readonly shopId: number) {
    super('SHOPIFY_BILLING_OBSERVATION_STALE');
    this.name = 'ShopifyBillingObservationStaleError';
  }
}

export interface ApplyShopifyBillingStateOptions {
  /** Observation taken before the lifecycle locks (remote I/O stays outside them). */
  observed?: ObservedShopifyBilling;
  /**
   * The caller already holds, in this transaction and in this order: credential rotation, then the
   * tenant/uninstall-hold guard, then the commercial transition lock.
   */
  lifecycleLocked?: boolean;
}

const ms = (value: Date | string | null | undefined): number | null =>
  value == null ? null : new Date(value).getTime();

function snapshotOf(row: Record<string, any> | undefined): LocalCommercialSnapshot | null {
  return row ? {
    billingProvider: row.billing_provider,
    tier: row.tier, status: row.status, trialEndsAt: ms(row.trial_ends_at),
    currentPeriodStart: ms(row.current_period_start), currentPeriodEnd: ms(row.current_period_end),
  } : null;
}

/**
 * Take the provider observation OUTSIDE any lifecycle lock, after recording the local state it is
 * being taken against. A provider failure throws; it is never converted into a no-plan observation.
 */
export async function observeShopifyBilling(shopId: number): Promise<ObservedShopifyBilling> {
  const local = await withTenant(shopId, async (trx) => snapshotOf(await trx('shop_subscriptions')
    .where({ shop_id: shopId })
    .first('tier', 'status', 'billing_provider', 'trial_ends_at', 'current_period_start', 'current_period_end')));
  return { state: await fetchShopifyBillingState(shopId), local };
}

export async function applyShopifyBillingState(
  shopId: number,
  trx: Knex.Transaction,
  options: ApplyShopifyBillingStateOptions = {}
): Promise<ShopifyBillingState> {
  // Snapshot before remote I/O, including on sweep and webhook paths.
  const readLocal = () => trx('shop_subscriptions')
    .where({ shop_id: shopId })
    .first(
      'tier',
      'status',
      'billing_provider',
      'trial_ends_at',
      'current_period_start',
      'current_period_end'
    );
  let priorRow = await readLocal();
  let billingState = options.observed?.state ?? await fetchShopifyBillingState(shopId);

  // The expiry worker can finish while a paid purchase is in flight.
  // Rebase only that exact transition, never a competing provider decision.
  if (!options.observed && priorRow?.status === 'trialing' && billingState.planHandle &&
      billingState.tier !== 'starter') {
    await lockShopSubscriptionTransition(trx, shopId);
    const locked = await readLocal();
    if (locked?.tier === 'starter' && locked.status === 'active' && locked.billing_provider === 'shopify' &&
        locked.trial_ends_at == null && priorRow.billing_provider === 'shopify') {
      priorRow = locked;
    }
  }

  // A provider observation taken before the locks is only usable if no relevant local commercial
  // fact moved since. The caller holds the commercial lock here, so this reread is authoritative.
  if (options.observed) {
    const was = options.observed.local;
    const now = snapshotOf(priorRow);
    // OAuth deliberately stamps Shopify before this call. Preserve the
    // observed ownership for grace decisions across that provider switch.
    if (now && was && options.lifecycleLocked) now.billingProvider = was.billingProvider;
    if (JSON.stringify(was) !== JSON.stringify(now)) throw new ShopifyBillingObservationStaleError(shopId);
  }

  // F4 A2 — restore an interrupted Growth trial (never restart/extend it). Only an affirmative
  // "no paid subscription" observation qualifies; a provider failure already threw above.
  // Lifecycle locks precede the commercial lock; ordinary reconciliations never take them.
  const restorationCandidateNow = new Date();
  if (
    billingState.planHandle == null && !billingState.isEntitled &&
    await hasTrialRestorationCandidate(trx, shopId, restorationCandidateNow)
  ) {
    if (!options.lifecycleLocked) {
      await lockShopifyAdminCredentialRotation(trx, shopId);
      await lockShopifyUninstallHoldGuard(trx, shopId);
    }
    // The application timestamp is captured only after every lifecycle lock
    // and the authoritative commercial lock are held.
    await lockShopSubscriptionTransition(trx, shopId);
    const restorationApplicationNow = new Date();
    // Erasure interlock + hold + epoch + provenance are read under the locks held here; the
    // commercial transition below re-checks tier/status/provider/deadline under its own lock.
    const decision = await evaluateTrialRestoration(trx, shopId, restorationApplicationNow);
    if (decision.eligible) {
      const restored = await transitionShopSubscription(
        {
          shopId,
          to: { tier: 'growth', status: 'trialing', billingProvider: 'shopify' },
          expectedCurrent: {
            tier: 'starter', status: 'canceled', billingProvider: 'shopify', trialEndsAt: decision.deadline,
          },
          source: 'shopify_billing_reconciliation',
          reason: 'shopify_trial_interruption_restored',
          actorType: 'shopify',
          actingProvider: 'shopify',
          metadata: { trial_restoration: { source_transition_id: decision.sourceTransitionId } },
        },
        trx
      );
      if (restored.applied) {
        const rows = [
          ...[...modulesForTier('growth')].map((moduleKey) => ({
            shop_id: shopId, module_key: moduleKey, flag_key: null as string | null,
            source: 'shopify_trial_restoration:growth',
          })),
          ...[...flagsForTier('growth')].map((flagKey) => ({
            shop_id: shopId, module_key: flagKey.split('.')[0], flag_key: flagKey,
            source: 'shopify_trial_restoration:growth',
          })),
        ];
        await EntitlementsService.applyFromCommercialGrant(trx, rows);
        console.log('[shopify][billing_state_applied] restored interrupted Growth trial', {
          shopId, trialEndsAt: decision.deadline,
        });
      }
      return billingState;
    }
  }

  // GH-1132 — a null Partner commercial plan must not revoke a still-valid
  // local, app-granted Shopify Growth onboarding trial. Provider fact
  // (billingState, normalized starter/canceled/planHandle=null when Partner
  // reports no activeSubscription — see
  // normalizePartnerActiveSubscriptionToBillingState) and effective
  // onboarding access are intentionally distinct during this trial: a null
  // Partner subscription is the EXPECTED state for a merchant who has not
  // yet purchased a real Shopify App Pricing plan, not evidence the trial
  // should be revoked. This guard runs on every caller of this function
  // (OAuth callback, webhooks, the periodic reconciliation sweep) since it
  // sits at the single canonical entry point.
  const now = new Date();
  const hasValidLocalTrial =
    billingState.planHandle == null &&
    priorRow?.billing_provider === 'shopify' &&
    priorRow?.status === 'trialing' &&
    priorRow?.trial_ends_at != null &&
    new Date(priorRow.trial_ends_at) > now;

  if (hasValidLocalTrial) {
    console.log('[shopify][billing_state_applied] preserved valid local trial', {
      shopId,
      trialEndsAt: priorRow!.trial_ends_at,
    });
    return billingState;
  }

  // A null subscription can accompany a payment interruption. Keep the
  // purchased plan through its known end, including a scheduled cancellation.
  // Without a known end, the explicit empty answer is itself the confirmed end;
  // a failed or incomplete answer never reaches this point.
  const wasShopify = (options.observed ? options.observed.local?.billingProvider : priorRow?.billing_provider) === 'shopify';
  if (!billingState.planHandle && wasShopify && priorRow &&
      priorRow.tier !== 'starter' && priorRow.status !== 'trialing' &&
      priorRow.current_period_end && new Date(priorRow.current_period_end) > now) {
    billingState = {
      ...billingState,
      tier: priorRow.tier,
      status: priorRow.status === 'canceled' ? 'canceled' : 'past_due',
      isEntitled: true,
      currentPeriodStart: priorRow.current_period_start,
      currentPeriodEnd: priorRow.current_period_end,
    };
  }

  // FI-001: an older paid-cycle observation must not rewind
  // subscription boundaries or trigger an outdated commercial transition.
  if (
    wasShopify &&
    billingState.isEntitled &&
    billingState.currentPeriodStart &&
    priorRow.current_period_start &&
    new Date(priorRow.current_period_start).getTime() >
      billingState.currentPeriodStart.getTime()
  ) {
    console.warn('[shopify][billing_state_applied] stale cycle ignored', {
      shopId,
      observedCycleStart: billingState.currentPeriodStart,
      storedCycleStart: priorRow.current_period_start,
    });
    return billingState;
  }

  const tier = billingState.tier;
  const tierModules = [...modulesForTier(tier)];
  const tierFlags = [...flagsForTier(tier)];

  // 1. Upsert subscription record — billing_provider explicitly stamped (SHB-02)
  //
  // BILL-ENTITLEMENT-01: tier, status and billing_provider are all
  // entitlement-authoritative and now route through the canonical transition
  // service. Unlike the Stripe handler, billing_provider WAS in this upsert's
  // merge list and is therefore always asserted here — a shop reconciled
  // against Shopify's live billing state is, by definition, Shopify-billed.
  // current_period_end remains an accompanying non-authoritative field.
  // Partner API omission is not evidence that an already-known billing boundary
  // disappeared, so a null provider value must not erase the stored boundary.
  //
  // No externalEventId/idempotencyKey: this function is called by redirect
  // reconciliation, the periodic reconciliation sweep, and legacy/secondary
  // webhook paths, and its own signature carries no provider event id. The
  // sweep must stay free to record every genuine state change it observes, so
  // no key is invented here.
  const transition = await transitionShopSubscription(
    {
      shopId,
      to: { tier, status: billingState.status, billingProvider: 'shopify' },
      fields: {
        ...(billingState.currentPeriodStart === null
          ? {}
          : { current_period_start: billingState.currentPeriodStart }),
        ...(billingState.currentPeriodEnd === null
          ? {}
          : { current_period_end: billingState.currentPeriodEnd }),
        // GH-1132 — this line only runs once the local-trial-preservation
        // check above has already decided NOT to preserve a trial (real
        // Shopify plan superseding it, or the trial itself has expired).
        // Either way a previously-set trial_ends_at must not survive as a
        // stale future date once we're writing real provider-derived state.
        ...(priorRow?.trial_ends_at != null ? { trial_ends_at: null } : {}),
        // A Shopify trial has no paid cycle; an earlier plan's cycle must not stand in for one.
        ...(billingState.trialEndsAt ? { current_period_start: null, current_period_end: null } : {}),
      },
      // Revalidate the observed boundaries under the canonical
      // subscription-transition lock. A concurrent reconciliation
      // must not overwrite a more recently committed cycle.
      expectedCurrent: priorRow ? {
        tier: priorRow.tier,
        status: priorRow.status,
        billingProvider: priorRow.billing_provider,
        trialEndsAt: priorRow.trial_ends_at,
        currentPeriodStart: priorRow.current_period_start,
        currentPeriodEnd: priorRow.current_period_end,
      } : { exists: false },
      source: 'shopify_billing_reconciliation',
      reason: 'shopify_billing_state_applied',
      actorType: 'shopify',
      actingProvider: 'shopify',
      // P0-B3: the provider facts that decided this tier. planHandle is the
      // authoritative key; name/price/interval are cross-check context. All are
      // provider configuration identifiers, not secrets.
      metadata: {
        shopify_plan_handle: billingState.planHandle,
        shopify_subscription_id: billingState.shopifySubscriptionId,
        shopify_display_name: billingState.shopifySubscriptionName,
        shopify_price_amount: billingState.price?.amount ?? null,
        shopify_price_currency: billingState.price?.currencyCode ?? null,
        shopify_interval: billingState.interval,
        shopify_is_entitled: billingState.isEntitled,
      },
    },
    trx
  );
  if (!transition.preconditionMatched || transition.duplicate) return billingState;

  // FI-001: same transaction as the authoritative subscription transition.
  // Never infer a paid cycle from the calendar or missing provider facts.
  if (
    billingState.planHandle &&
    !billingState.trialEndsAt &&
    tier !== 'starter' &&
    billingState.currentPeriodStart
  ) {
    await rotatePaidUsagePeriod(
      trx,
      shopId,
      billingState.currentPeriodStart,
      tier
    );
  }

  // 2. Re-seed entitlements from tier constants (additive only)
  const moduleRows = tierModules.map((moduleKey) => ({
    shop_id: shopId,
    module_key: moduleKey,
    flag_key: null as string | null,
    source: `shopify_billing:${tier}`,
  }));

  const flagRows = tierFlags.map((flagKey) => ({
    shop_id: shopId,
    module_key: flagKey.split('.')[0],
    flag_key: flagKey,
    source: `shopify_billing:${tier}`,
  }));

  if (transition.applied) await EntitlementsService.applyFromCommercialGrant(trx, [...moduleRows, ...flagRows]);

  // 3. Revoke modules/flags the prior tier granted that the new tier does not.
  // Covers both real tier downgrades AND SHB-13 forced-starter on cancellation.
  const lockedPriorTier = transition.from?.tier as Tier | undefined;
  if (lockedPriorTier && lockedPriorTier !== tier) {
    const priorModules = [...modulesForTier(lockedPriorTier)];
    const priorFlags = [...flagsForTier(lockedPriorTier)];
    const newModuleSet = new Set(tierModules);
    const newFlagSet = new Set(tierFlags);
    const modulesToRevoke = priorModules.filter((m) => !newModuleSet.has(m));
    const flagsToRevoke = priorFlags.filter((f) => !newFlagSet.has(f));

    if (modulesToRevoke.length > 0 || flagsToRevoke.length > 0) {
      await EntitlementRevocationService.revokeEntitlements({
        shopId,
        scope: {
          modules: modulesToRevoke as string[],
          flags: flagsToRevoke as string[],
        },
        reason: `shopify_billing_change:${lockedPriorTier}->${tier}:${billingState.status}`,
        planOnly: true,
      }, trx);
      console.log('[shopify][billing_state_applied] entitlements revoked', {
        shopId,
        priorTier: lockedPriorTier,
        newTier: tier,
        shopifyStatus: billingState.status,
        modulesToRevoke,
        flagsToRevoke,
      });
    }
  }

  return billingState;
}

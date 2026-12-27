// apps/backend/src/services/trial-expiry.service.ts
//
// Trial Expiry Service (MON-07)
// ------------------------------
// Runs on a schedule. Finds shops whose Growth trial has expired
// and downgrades them to Starter.
//
// Downgrade sequence (atomic per shop):
//   1. Update shop_subscriptions: tier → 'starter', status → 'active'
//   2. Revoke Growth-only entitlements via EntitlementRevocationService
//   3. Seed Starter entitlements via EntitlementsService
//
// HARD RULES:
//   - Per-shop failures are isolated — never crash the cycle
//   - Idempotent: re-running on an already-downgraded shop is a no-op
//   - No direct entitlement deletes — revocation via valid_until only

import db, {
  runWithTenantContext,
  systemQuery,
  withTenant,
} from '@lasyncro/backend-core/db.js';
import { getTierConfig } from '@lasyncro/backend-core/config/tiers.js';
import { modulesForTier, flagsForTier } from '@lasyncro/commercial-policy';
import { EntitlementRevocationService } from './entitlement-revocation.service.js';
import { EntitlementsService } from '@lasyncro/backend-core/services/entitlements.service.js';
import { lockTrialAuthority, planTrialReminder, resolveTrialOwner, trialLifecycleEligible } from './trialReminder.service.js';
import { createNotificationOccurrenceInTransaction } from './notifications/notificationOccurrence.service.js';
import { planNotificationDeliveriesInTransaction } from './notifications/notificationDeliveryPlanner.service.js';
import { applyShopifyBillingState, observeShopifyBilling } from './shopify/applyShopifyBillingState.service.js';
import { captureEvent } from '../utils/analytics.js';
import { transitionShopSubscription } from './billing/subscriptionTransition.service.js';

/**
 * F1: a purchase whose return and webhook were both missed must not be expired.
 * Shopify is asked before the end is recorded. Returns true when the shop has a
 * paid plan, which is then applied. A failed answer throws: the caller retries on
 * the next cycle, and nothing is recorded or announced. Access does not wait for
 * this; it already ended at the exact time (resolveAccountStanding).
 */
async function convertPurchasedTrial(shopId: number): Promise<boolean> {
  const askShopify = await withTenant(shopId, async (trx) => {
    const subscription = await trx('shop_subscriptions').where({ shop_id: shopId }).first('billing_provider');
    // Without a live installation there is no Shopify subscription to ask about.
    return subscription?.billing_provider === 'shopify' &&
      !!await trx('shopify_app_installations').where({ shop_id: shopId }).whereNull('uninstalled_at').first('id');
  });
  if (!askShopify) return false;

  const observed = await observeShopifyBilling(shopId);
  if (!observed.state.planHandle || observed.state.tier === 'starter') return false;
  await withTenant(shopId, (trx) => applyShopifyBillingState(shopId, trx, { observed }));
  return true;
}

/**
 * Downgrade a single shop from Growth trial to Starter.
 * Called when trial_ends_at < NOW() and status = 'trialing'.
 *
 * GH-1226: `trialEndsAt` is the exact value discovered by
 * list_trialing_tenants(). Discovery is advisory only — the candidate is
 * re-validated by transitionShopSubscription() after its per-shop lock.
 * Returns true only when this call actually applied the downgrade.
 */
async function downgradeTrialShop(shopId: number, trialEndsAt: Date): Promise<boolean> {
  const starterModules = [...modulesForTier('starter')];
  const growthModules = [...modulesForTier('growth')];
  const starterModuleSet = new Set(starterModules);
  const starterFlagSet = flagsForTier('starter');

  // Canonical commercial-policy decides what Growth loses on Starter.
  const modulesToRevoke = growthModules.filter((m) => !starterModuleSet.has(m));
  const flagsToRevoke = [...flagsForTier('growth')].filter(
    (f) => !starterFlagSet.has(f)
  );

  const applied = await withTenant(shopId, async (trx) => {
    // 1. Downgrade subscription record — BILL-ENTITLEMENT-01
    //
    // tier + status are entitlement-authoritative and route through the
    // canonical transition service. starter + 'active' semantics are preserved
    // verbatim (this path deliberately differs from the Stripe/Shopify cancel
    // paths, which record 'canceled'); trial_ends_at stays an accompanying
    // non-authoritative field.
    //
    // GH-1226: eligibility is decided by the transition service AFTER its
    // per-shop lock and authoritative reread, never by a read taken here. A
    // stale read let a Shopify purchase that committed while expiry waited on
    // the lock be downgraded anyway. expectedCurrent carries the discovered
    // candidate; billingProvider is deliberately omitted (non-Shopify Growth
    // trials expire through this worker too). A mismatch — already
    // downgraded, purchased, extended, or no subscription row — is a no-op
    // that writes nothing, which keeps the re-run idempotent.
    const transition = await transitionShopSubscription(
      {
        shopId,
        to: { tier: 'starter', status: 'active' },
        fields: { trial_ends_at: null },
        expectedCurrent: {
          tier: 'growth',
          status: 'trialing',
          trialEndsAt,
        },
        source: 'trial_expiry_worker',
        reason: 'trial_expired',
        actorType: 'worker',
        actorId: 'trial-expiry',
      },
      trx
    );

    // Candidate lost ownership — no expiry side effect of any kind.
    if (!transition.preconditionMatched || !transition.applied) return false;

    // 2. Revoke Growth-only entitlements
    if (modulesToRevoke.length > 0 || flagsToRevoke.length > 0) {
      await EntitlementRevocationService.revokeEntitlements({
        shopId,
        scope: {
          modules: modulesToRevoke as string[],
          flags: flagsToRevoke as string[],
        },
        reason: 'trial_expired',
        planOnly: true,
      }, trx);
    }

    // 3. Seed Starter entitlements (additive, idempotent)
    const starterRows = starterModules.map((moduleKey) => ({
      shop_id: shopId,
      module_key: moduleKey,
      flag_key: null as string | null,
      source: 'trial_expiry:downgrade_to_starter',
    }));

    await EntitlementsService.applyFromCommercialGrant(trx, starterRows);
    return transition.transitionId;
  });

  if (!applied) return false;

console.log('[trial-expiry] shop downgraded to starter', { shopId });

  /**
   * PH-03: trial_expired — fires after successful downgrade.
   * Fire-and-forget — never block the expiry cycle.
   */
  captureEvent({
    shopId,
    event: 'trial_expired',
    properties: {
      downgraded_to: 'starter',
    },
  });

  // Persist the expiry notice through the normal preference-aware delivery path.
  try {
    await withTenant(shopId, async (trx) => {
      await lockTrialAuthority(trx, shopId);
      if (!await trialLifecycleEligible(trx, shopId)) return;
      const subscription = await trx('shop_subscriptions').where({ shop_id: shopId }).first('tier', 'status');
      if (subscription?.tier !== 'starter' || subscription?.status !== 'active') return;
      const owner = await resolveTrialOwner(trx, shopId);
      if (!owner) return;
      const occurrence = await createNotificationOccurrenceInTransaction(trx, {
        shopId, userId: owner.userId, conditionKey: 'trial_reminder', sourceType: 'trial_expiry', sourceId: applied,
        occurrenceKey: `trial-expired:${trialEndsAt.toISOString()}`, sourceFingerprint: trialEndsAt.toISOString(),
        title: 'Your Growth trial has ended', message: 'Your shop is now on the free Basic plan.',
        context: { trial_ends_at: trialEndsAt.toISOString() },
      });
      if (occurrence.status === 'created') await planNotificationDeliveriesInTransaction(trx, occurrence.notification, { verifiedEmailAvailable: true });
    });
  } catch (err) {
    console.error('[trial-expiry] expiry notification failed (non-fatal)', { shopId, err });
  }

  return true;
}

/** Plan each eligible opportunity atomically under lifecycle and commercial authority. */
async function sendTrialReminders(): Promise<void> {
  const tenantResult = await systemQuery(db.raw('SELECT * FROM public.list_trialing_tenants()'));
  for (const row of tenantResult.rows as Array<{ shop_id: number; trial_ends_at: Date }>) {
    try {
      await runWithTenantContext(row.shop_id, () => withTenant(row.shop_id, trx =>
        planTrialReminder(trx, row.shop_id, new Date(row.trial_ends_at))));
    } catch (err) {
      console.error('[trial-expiry] reminder planning failed (isolated)', { shopId: row.shop_id, err });
    }
  }
}

/**
 * Main cycle — called by the worker on each poll interval.
 */
export async function runTrialExpiryCycle(): Promise<void> {
  // --- Expire trials ---
  const tenantResult = await systemQuery(
    db.raw('SELECT * FROM public.list_trialing_tenants()')
  );
  const expiredShops: Array<{ shop_id: number; trial_ends_at: Date }> = tenantResult.rows.filter(
    (row: { trial_ends_at: Date }) => new Date(row.trial_ends_at) < new Date()
  );

  for (const row of expiredShops) {
    try {
      await runWithTenantContext(row.shop_id, async () => {
        if (await convertPurchasedTrial(row.shop_id)) return;
        await downgradeTrialShop(row.shop_id, new Date(row.trial_ends_at));
      });
    } catch (err) {
      console.error('[trial-expiry] downgrade failed (isolated)', {
        shopId: row.shop_id,
        err: err instanceof Error ? err.message : err,
      });
    }
  }

  // --- Send reminders ---
  try {
    await sendTrialReminders();
  } catch (err) {
    console.error('[trial-expiry] reminder cycle failed (non-fatal)', {
      err: err instanceof Error ? err.message : err,
    });
  }
}

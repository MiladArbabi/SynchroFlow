// apps/backend/src/api/shopify/handlers/handleAppUninstalled.ts
//
// Handles: app/uninstalled (SHB-08)
//
// Responsibility:
//   1. Atomically hard-fence credential authority and clear ACCESS shadows.
//   2. DB-only safety-net downgrade check — does NOT call the live
//      Shopify API, since the access token is typically already revoked
//      by Shopify at/near uninstall time. Uses whatever current_period_end
//      is already stored from the last time the token was valid.
//      - If the shop was Shopify-billed, not already Starter, and its
//        stored grace period has already lapsed (or was never set):
//        downgrade immediately.
//      - If still within a stored grace period: keep the plan and record
//        the cancellation, so access ends at the stored period end and the
//        shopify-uninstall-grace worker, which reads only canceled and
//        past_due shops, can record that end from DB state.
//   3. app_subscriptions/update may ALSO fire around uninstall and
//      attempt a live reconciliation via applyShopifyBillingState — if
//      the token is already dead by then, that call fails and retries
//      exhaust uselessly against a permanently revoked token. Known,
//      accepted limitation: uninstalled_at is set independently here,
//      and the grace worker still catches the eventual downgrade.
//
// HARD RULES:
//   - Idempotent — safe to run more than once
//   - shopId resolved upstream by WebhookRouter (SHB-16 fix) — trusted here

import type { Knex } from 'knex';
import { ShopifyAppService } from '@lasyncro/backend-core/services/shopify-app.service.js';
import { forceDowngradeShopToStarter } from '../../../services/shopify/forceDowngradeToStarter.service.js';
import { lockShopSubscriptionTransition, transitionShopSubscription } from '../../../services/billing/subscriptionTransition.service.js';

/**
 * GH-979 C owner disconnect: the exact authority Shopify confirmed uninstalled.
 * The webhook passes no pin and keeps its tenant-wide GH-1068 semantics.
 */
export interface AppUninstalledPin {
  installationId: number;
  shopDomain: string;
  /** null pins an installation that has no canonical credential row (legacy bootstrap). */
  credentialGeneration: string | null;
}

/** Returns false only for a pinned call whose authority has moved: nothing is fenced. */
export async function handleAppUninstalled(
  shopId: number,
  trx: Knex.Transaction,
  pin?: AppUninstalledPin,
): Promise<boolean> {
  const now = new Date();

  // GH-1076 D05: installations transitioning active -> uninstalled in this fence. Only real
  // transitions are recorded, so a duplicate webhook never inflates the installation epoch.
  const transitioning = (await trx('shopify_app_installations')
    .where({ shop_id: shopId }).whereNull('uninstalled_at')
    .modify(q => { if (pin) q.where({ id: pin.installationId, shop_domain: pin.shopDomain }); })
    .select('id')).map((row: { id: number | string }) => Number(row.id));

  // 1. Join the webhook transaction/savepoint; do not open an independent transaction.
  if (pin) {
    // Same T2 authority lock as the canonical fence (re-entrant), held through it.
    await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?), ?)',
      ['shopify_admin_credential_rotation', shopId]);
    const current = await trx('shopify_app_installations as installation')
      .leftJoin('shopify_admin_credentials as credential', function joinCredential() {
        this.on('credential.installation_id', '=', 'installation.id')
          .andOn('credential.shop_id', '=', 'installation.shop_id');
      })
      .where('installation.shop_id', shopId)
      .andWhere('installation.id', pin.installationId)
      .andWhere('installation.shop_domain', pin.shopDomain)
      .whereNull('installation.uninstalled_at')
      .first('credential.credential_generation');
    // Never fence a newer installation epoch or credential generation.
    const generation = current?.credential_generation == null ? null : String(current.credential_generation);
    if (!current || generation !== pin.credentialGeneration) return false;
    // shop_domain is globally unique: this fences exactly the pinned installation.
    await ShopifyAppService.hardFenceAppUninstalled(shopId, trx, now, pin.shopDomain);
  } else {
    await ShopifyAppService.hardFenceAppUninstalled(shopId, trx, now);
  }

  if (transitioning.length > 0) {
    const fenced = await trx('shopify_app_installations')
      .where({ shop_id: shopId }).whereIn('id', transitioning).whereNotNull('uninstalled_at')
      .select('id', 'uninstalled_at');
    if (fenced.length > 0) {
      await trx('shopify_privacy_installation_markers').insert(fenced.map(row => ({
        shop_id: shopId, installation_id: row.id, uninstalled_at: row.uninstalled_at,
      }))).onConflict(['installation_id', 'uninstalled_at']).ignore();
    }
  }

  // 2. DB-only safety-net downgrade check
  await lockShopSubscriptionTransition(trx, shopId);
  const subRow = await trx('shop_subscriptions')
    .where({ shop_id: shopId })
    .first('tier', 'status', 'current_period_end', 'billing_provider');

  if (subRow && subRow.billing_provider === 'shopify' && subRow.tier !== 'starter') {
    const periodEnd = subRow.current_period_end as Date | null;
    const stillInGrace = subRow.status !== 'trialing' && periodEnd !== null && new Date(periodEnd).getTime() > now.getTime();

    if (stillInGrace) {
      console.log('[shopify][app_uninstalled] grace period active, deferring to sweep worker', {
        shopId,
        currentPeriodEnd: periodEnd,
      });
      if (subRow.status !== 'canceled') {
        await transitionShopSubscription({
          shopId,
          to: { tier: subRow.tier, status: 'canceled' },
          source: 'shopify_app_uninstalled',
          reason: 'app_uninstalled_paid_until_period_end',
          actorType: 'shopify',
          actingProvider: 'shopify',
        }, trx);
      }
    } else {
      // F4 A2: this verified uninstall fence is the only producer of the trial-interruption binding.
      await forceDowngradeShopToStarter(shopId, trx, 'app_uninstalled_no_grace_remaining',
        { trialInterruption: { installationIds: transitioning } });
    }
  }

  console.log('[shopify][app_uninstalled] complete', { shopId, uninstalledAt: now });
  return true;
}

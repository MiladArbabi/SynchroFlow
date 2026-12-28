// apps/backend/src/api/entitlements/entitlements.controller.ts
import { Request, Response } from 'express';
import db from '@lasyncro/backend-core/db.js';
import { EntitlementsService } from '@lasyncro/backend-core/services/entitlements.service.js';
import { resolveShopContextForUser } from '@lasyncro/backend-core/services/shop-resolution.service.js';

/**
 * GET /api/v1/entitlements/me
 *
 * Returns modules + flags the current user is entitled to.
 */
export const getMyEntitlements = async (req: Request, res: Response) => {
  try {
    // 1. Must be authenticated
    if (!req.user || req.user.userId == null) { // Changed from !req.user.userId to req.user.userId == null
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const userId = req.user.userId;

    // 2. Load entitlements
    const entitlements = await EntitlementsService.getForUser(userId);
    
    // 3. No entitlements found → empty safe payload
    if (!entitlements) {
      return res.json({
        shopId: null,
        modules: [],
        flags: [],
        tier: 'starter',
      });
    }

    // --- DEV-ONLY SMART ASSERTION ---
    if (process.env.NODE_ENV !== 'production') {
      const modules = Array.isArray(entitlements.modules) ? entitlements.modules : [];

      if (!modules.includes('order-nexus')) {
        console.warn('[entitlements][DEV] Expected module missing', {
          userId,
          shopId: entitlements.shopId,
          missingModule: 'order-nexus',
          resolvedModules: modules
        });
      }
    }

    // 4. Return normalized snapshot — includes tier for frontend gating (MON-03)
    //    One read decides tier, modules and standing, so they cannot disagree at an expiry.
    const { tier, standing } = entitlements;
    const shopContext = await resolveShopContextForUser(userId);

    // Trial expiry — sourced from shop_subscriptions.trial_ends_at
    // Null if shop has an active paid subscription or no subscription row.
    const subscription = await db('shop_subscriptions as s')
      .where('s.shop_id', entitlements.shopId)
      .select(
        's.trial_ends_at',
        's.tier',
        's.status',
        's.billing_currency',
        's.billing_provider',
        db.raw(`(
          SELECT row_to_json(t)
          FROM (
            SELECT id::text AS id, source, from_tier, from_status,
                   to_tier, to_status, to_billing_provider, occurred_at
            FROM shop_subscription_transitions
            WHERE shop_id = s.shop_id
            ORDER BY id DESC
            LIMIT 1
          ) AS t
        ) AS latest_transition`)
      )
      .first();

    const transition = subscription?.latest_transition;
    const expiryTime = transition
      ? new Date(transition.occurred_at).getTime()
      : NaN;
    const expiryAge = Date.now() - expiryTime;

    const trialExpiry =
      tier === 'starter' &&
      subscription?.tier === 'starter' &&
      subscription.status === 'active' &&
      transition?.source === 'trial_expiry_worker' &&
      transition.from_tier === 'growth' &&
      transition.from_status === 'trialing' &&
      transition.to_tier === 'starter' &&
      transition.to_status === 'active' &&
      transition.to_billing_provider === subscription.billing_provider &&
      expiryAge >= 0 &&
      expiryAge < 7 * 86400000
        ? {
            transitionId: String(transition.id),
            expiredAt: new Date(expiryTime).toISOString(),
          }
        : null;
    const trialEndsAt =
      standing.state === 'trial' && subscription?.status === 'trialing' && subscription?.trial_ends_at
        ? new Date(subscription.trial_ends_at).toISOString()
        : null;
    return res.json({
      shopId: entitlements.shopId ?? null,
      modules: Array.isArray(entitlements.modules) ? entitlements.modules :[],
      flags: Array.isArray(entitlements.flags) ? entitlements.flags : [],
      tier,
      trialEndsAt,
      trialExpiry,
      // PLAN-ACCESS-01: why access is what it is, and its confirmed end.
      accountStanding: {
        state: standing.state,
        planTier: standing.planTier,
        accessEndsAt: standing.accessEndsAt?.toISOString() ?? null,
      },
      // Billing setup truth: raw canonical shop_subscriptions lifecycle state.
      // Do not derive this from trialEndsAt or tier on the frontend.
      subscriptionStatus: subscription?.status ?? null,
      displayCurrency: shopContext?.displayCurrency ?? 'USD',
      locale: shopContext?.locale ?? 'en-US',
      billingCurrency: subscription?.billing_currency ?? 'USD',
      // SHB-03/04: 'stripe' | 'shopify' — global billing-surface branch signal.
      // Unresolved provider stays null; never fabricate 'stripe'.
      billingProvider: subscription?.billing_provider ?? null,
    });
  } catch (error) {
    console.error('Error fetching entitlements:', error);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
};
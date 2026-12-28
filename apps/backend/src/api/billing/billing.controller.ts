// apps/backend/src/api/billing/billing.controller.ts
//
// Billing Controller (MON-08)
// ----------------------------
// Stripe Checkout session creation, Customer Portal, and plan management.
//
// Self-service billing:
//   - New purchases are USD monthly only for Core, Growth, and Scale
//   - Existing legacy annual / GBP / EUR Stripe prices remain recognizable
//   - Price IDs are read from env vars — never hardcoded
//
// Env vars required:
//   STRIPE_SECRET_KEY
//   STRIPE_PRICE_CORE_MONTHLY, STRIPE_PRICE_CORE_ANNUAL
//   STRIPE_PRICE_GROWTH_MONTHLY, STRIPE_PRICE_GROWTH_ANNUAL
//   STRIPE_PRICE_SCALE_MONTHLY, STRIPE_PRICE_SCALE_ANNUAL
//   FRONTEND_URL (for redirect URLs)
//
// HARD RULES:
//   - shopId MUST be embedded in Stripe metadata on every checkout
//   - Stripe webhook handler reads metadata.shopId to route events
//   - Never grant entitlements here — that is the webhook handler's job

import { readAccountStanding } from '@lasyncro/backend-core/services/account-standing.service.js';
import { readOrderAdmission } from '../../services/wms/orderAdmission.service.js';
import { resolveSeatCapacity } from '../../services/billing/seat-capacity.service.js';
import { activeOverageCutoff, BILLING_OVERAGE_REFUSALS } from '../../services/billing/overageChargeWindow.js';
import { countRecordedBasicOrders, isWithinPaidCycle } from '../../services/billing/packOrderMetering.service.js';
import { Request, Response } from 'express';
import Stripe from 'stripe';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { isValidTier, Tier } from '@lasyncro/backend-core/config/tiers.js';
import {
  PLAN_PROCESSED_ORDER_OVERAGE_CENTS,
  standardLimits,
} from '@lasyncro/commercial-policy';
import { 
  getSelfServeStripePriceId,
  getSeatPriceId, 
  SeatTier, 
  BillingCurrency 
} from '@lasyncro/backend-core/config/pricing.config.js';
import { getOrRotateOpenUsagePeriod } from './usagePeriod.service.js';
import { applyShopifyBillingState } from '../../services/shopify/applyShopifyBillingState.service.js';
import { isShopifyPartnerBillingError } from '../../services/shopify/shopifyBillingReconciliation.service.js';
import { classifyShopifyConnection } from '../../services/shopify/shopifyConnectionState.service.js';
import { isActionAllowed } from '../../services/permissions/permissionCache.service.js';

/** Merchant navigation is read-only and never selects or migrates a provider. */
async function canManageBilling(req: Request): Promise<boolean> {
  const { shopId, userId, actorType, roles } = req.user ?? {};
  return !!shopId && !!userId && actorType === 'shop_user' && !!roles?.includes('owner')
    && await isActionAllowed(shopId, 'billing:write', 'owner');
}

/** One canonical read-only decision for projection and fresh management. */
async function resolveBillingDestination(shopId: number): Promise<{ url: string } | { error: string }> {
  return withTenant(shopId, async trx => {
    const connection = await classifyShopifyConnection(trx, shopId);
    if (!connection.connected) return { error: 'SHOPIFY_CONNECTION_REQUIRED' };
    const subscription = await trx('shop_subscriptions').where({ shop_id: shopId }).first('billing_provider');
    if (subscription?.billing_provider === 'stripe') return { error: 'BILLING_OWNERSHIP_MISMATCH' };
    if (subscription?.billing_provider !== 'shopify') return { error: 'BILLING_PROVIDER_UNRESOLVED' };
    const domain = connection.shopDomain;
    const appHandle = process.env.SHOPIFY_APP_HANDLE?.trim();
    if (!domain || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(domain)
      || !appHandle || !/^[a-z0-9][a-z0-9-]*$/i.test(appHandle)) {
      return { error: 'SHOPIFY_BILLING_CONFIGURATION_UNAVAILABLE' };
    }
    const storeHandle = domain.slice(0, -'.myshopify.com'.length).toLowerCase();
    return { url: `https://admin.shopify.com/store/${storeHandle}/charges/${appHandle}/pricing_plans` };
  }, { readOnly: true, isolationLevel: 'repeatable read' });
}

async function projectBillingEligibility(req: Request) {
  const authorized = await canManageBilling(req);
  if (!authorized) return {
    can_manage_billing: false,
    billing_eligibility: { eligible: false, error: 'BILLING_OWNER_REQUIRED' },
  };
  try {
    const result = await resolveBillingDestination(req.user!.shopId!);
    return {
      can_manage_billing: true,
      billing_eligibility: 'url' in result ? { eligible: true } : { eligible: false, error: result.error },
    };
  } catch {
    // A read failure never manufactures commercial eligibility or a destination.
    return {
      can_manage_billing: true,
      billing_eligibility: { eligible: false, error: 'SHOPIFY_BILLING_UNAVAILABLE' },
    };
  }
}

export async function manageShopifyBilling(req: Request, res: Response) {
  try {
    if (!await canManageBilling(req)) return res.status(403).json({ error: 'BILLING_OWNER_REQUIRED' });
    const shopId = req.user!.shopId!;
    const result = await resolveBillingDestination(shopId);
    res.setHeader('Cache-Control', 'no-store');
    return 'url' in result ? res.json(result) : res.status(409).json(result);
  } catch {
    return res.status(503).json({ error: 'SHOPIFY_BILLING_UNAVAILABLE' });
  }
}

function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error('[billing] STRIPE_SECRET_KEY not set');
  return new Stripe(key, { apiVersion: '2026-06-24.dahlia' });
};

/**
 * POST /api/v1/billing/checkout
 *
 * Creates a Stripe Checkout session for a self-service paid tier.
 * New purchases are USD monthly only.
 *
 * Body: { tier: 'core' | 'growth' | 'scale', interval?: 'monthly' }
 */
export async function createCheckoutSession(req: Request, res: Response) {
  const shopId = req.user!.shopId!;
  const { tier, interval = 'monthly' } = req.body;

  if (!isValidTier(tier) || tier === 'starter') {
    return res.status(400).json({
      error: 'INVALID_TIER',
      allowed: ['core', 'growth', 'scale'],
    });
  }

  if (interval !== 'monthly') {
    return res.status(400).json({
      error: 'INVALID_INTERVAL',
      allowed: ['monthly'],
    });
  }

  try {
    const frontendUrl = process.env.FRONTEND_URL ?? 'http://localhost:5173';

    const subRow = await db('shop_subscriptions')
      .where({ shop_id: shopId })
      .first(
        'stripe_customer_id',
        'billing_currency',
        'billing_provider',
      );

    if (subRow?.billing_provider === 'shopify') {
      return res.status(403).json({ error: 'APP_STORE_MERCHANT' });
    }

    if (subRow?.billing_provider !== 'stripe') {
      return res.status(409).json({ error: 'BILLING_PROVIDER_UNRESOLVED' });
    }

    const stripe = getStripe();

    const billingCurrency =
      (subRow?.billing_currency ?? 'USD') as BillingCurrency;

    if (billingCurrency !== 'USD') {
      return res.status(409).json({
        error: 'SELF_SERVE_USD_ONLY',
        currency: billingCurrency,
      });
    }

    const priceId = getSelfServeStripePriceId(
      tier as Exclude<Tier, 'starter'>,
    );

    let customerId: string | undefined =
      subRow?.stripe_customer_id ?? undefined;

    if (!customerId) {
      const shop = await db('shops')
        .where({ id: shopId })
        .first('name');

      const customer = await stripe.customers.create({
        name: shop?.name ?? `Shop ${shopId}`,
        metadata: { shopId: String(shopId) },
      });

      customerId = customer.id;
    }

    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      mode: 'subscription',
      line_items: [{ price: priceId, quantity: 1 }],
      subscription_data: {
        metadata: {
          shopId: String(shopId),
          tier,
          billing_interval: 'monthly',
        },
      },
      success_url: `${frontendUrl}/settings/billing?success=1&tier=${tier}`,
      cancel_url: `${frontendUrl}/settings/billing?canceled=1`,
      metadata: {
        shopId: String(shopId),
        tier,
        billing_interval: 'monthly',
      },
    });

    console.log('[billing] checkout session created', {
      shopId,
      tier,
      interval: 'monthly',
      sessionId: session.id,
    });

    return res.json({ url: session.url });
  } catch (err: any) {
    console.error('[billing] createCheckoutSession failed', {
      shopId,
      err: err.message,
    });

    return res.status(500).json({
      error: 'CHECKOUT_SESSION_FAILED',
    });
  }
}

/**
 * POST /api/v1/billing/setup-payment-method
 *
 * Creates a Stripe Checkout session in 'setup' mode — saves a card
 * without creating a subscription or charge.
 *
 * This is a Stripe billing primitive retained for provider-specific payment
 * setup. MON-REM-01B retired the Starter pay-per-order commercial model, so
 * this endpoint must not be described as enabling Starter overage.
 */
export async function createSetupSession(req: Request, res: Response) {
  const shopId = req.user!.shopId!;

  try {
    const frontendUrl = process.env.FRONTEND_URL ?? 'http://localhost:5173';

    const subRow = await db('shop_subscriptions')
      .where({ shop_id: shopId })
      .first('stripe_customer_id', 'billing_provider');

    if (subRow?.billing_provider === 'shopify') {
      return res.status(403).json({ error: 'APP_STORE_MERCHANT' });
    }

    if (subRow?.billing_provider !== 'stripe') {
      return res.status(409).json({ error: 'BILLING_PROVIDER_UNRESOLVED' });
    }

    const stripe = getStripe();

    let customerId: string | undefined = subRow?.stripe_customer_id ?? undefined;

    if (!customerId) {
      const shop = await db('shops').where({ id: shopId }).first('name');
      const customer = await stripe.customers.create({
        name: shop?.name ?? `Shop ${shopId}`,
        metadata: { shopId: String(shopId) },
      });
      customerId = customer.id;
    }

    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      mode: 'setup',
      payment_method_types: ['card'],
      success_url: `${frontendUrl}/settings/billing?ppo=1`,
      cancel_url: `${frontendUrl}/settings/billing?ppo_canceled=1`,
      metadata: {
        shopId: String(shopId),
        purpose: 'pay_per_order_setup',
      },
    });

    console.log('[billing] setup session created', { shopId, sessionId: session.id });

    return res.json({ url: session.url });
  } catch (err: any) {
    console.error('[billing] createSetupSession failed', { shopId, err: err.message });
    return res.status(500).json({ error: 'SETUP_SESSION_FAILED' });
  }
}

/**
 * POST /api/v1/billing/add-seats
 *
 * Adds N extra seats to the shop's existing Stripe subscription as a
 * new subscription item (AUD-C16). Requires an active paid subscription.
 * Under the current commercial model, Core and Growth may add valid purchased
 * extra seats; Starter and Scale use their finite included seat capacities.
 *
 * Body: { quantity: number } — total extra seats desired (not delta).
 * Stripe subscriptionItems.create is called once if no seat item exists
 * yet; subsequent calls should update quantity via a future PATCH
 * (not built in this pass — MVP only supports initial add).
 */
export async function addSeats(req: Request, res: Response) {
  const shopId = req.user!.shopId!;
  const { quantity } = req.body;

  if (!Number.isInteger(quantity) || quantity < 1) {
    return res.status(400).json({ error: 'INVALID_QUANTITY' });
  }

  try {
    const subRow = await db('shop_subscriptions')
      .where({ shop_id: shopId })
      .first('tier', 'stripe_subscription_id', 'billing_currency', 'billing_provider', 'extra_seats');

    if (subRow?.billing_provider === 'shopify') {
      return res.status(403).json({ error: 'APP_STORE_MERCHANT' });
    }

    if (subRow?.billing_provider !== 'stripe') {
      return res.status(409).json({ error: 'BILLING_PROVIDER_UNRESOLVED' });
    }

    if (subRow?.tier !== 'core' && subRow?.tier !== 'growth') {
      return res.status(400).json({ error: 'SEATS_NOT_APPLICABLE_FOR_TIER' });
    }

    if (!subRow?.stripe_subscription_id) {
      return res.status(400).json({ error: 'NO_ACTIVE_SUBSCRIPTION' });
    }

    const stripe = getStripe();
    const billingCurrency = (subRow.billing_currency ?? 'USD') as BillingCurrency;
    const priceId = getSeatPriceId(subRow.tier as SeatTier, billingCurrency);

    const subscriptionItem = await stripe.subscriptionItems.create({
      subscription: subRow.stripe_subscription_id,
      price: priceId,
      quantity,
    });

    console.log('[billing] seat item added', { shopId, quantity, itemId: subscriptionItem.id });

    return res.json({ success: true, subscriptionItemId: subscriptionItem.id, quantity });
  } catch (err: any) {
    console.error('[billing] addSeats failed', { shopId, err: err.message });
    return res.status(500).json({ error: 'ADD_SEATS_FAILED' });
  }
}

/**
 * POST /api/v1/billing/portal
 *
 * Creates a Stripe Customer Portal session.
 * Allows shop owner to manage subscription, update payment, cancel.
 */
export async function createPortalSession(req: Request, res: Response) {
  const shopId = req.user!.shopId!;

  try {
    const subRow = await db('shop_subscriptions')
      .where({ shop_id: shopId })
      .first('stripe_customer_id', 'billing_provider');

    if (subRow?.billing_provider === 'shopify') {
      return res.status(403).json({ error: 'APP_STORE_MERCHANT' });
    }

    if (subRow?.billing_provider !== 'stripe') {
      return res.status(409).json({ error: 'BILLING_PROVIDER_UNRESOLVED' });
    }

    if (!subRow?.stripe_customer_id) {
      return res.status(404).json({ error: 'NO_STRIPE_CUSTOMER' });
    }

    const stripe = getStripe();
    const frontendUrl = process.env.FRONTEND_URL ?? 'http://localhost:5173';

    const session = await stripe.billingPortal.sessions.create({
      customer: subRow.stripe_customer_id,
      return_url: `${frontendUrl}/settings/billing`,
    });

    console.log('[billing] portal session created', { shopId });

    return res.json({ url: session.url });
  } catch (err: any) {
    console.error('[billing] createPortalSession failed', { shopId, err: err.message });
    return res.status(500).json({ error: 'PORTAL_SESSION_FAILED' });
  }
}

/**
 * POST /api/v1/billing/shopify/reconcile
 *
 * Reconciles Shopify App Pricing return flows against Partner API truth.
 * The request plan handle is diagnostic only; provider state decides access.
 */
export async function reconcileShopifyBilling(req: Request, res: Response) {
  const shopId = req.user!.shopId!;
  const expectedPlanHandle =
    typeof req.body?.expected_plan_handle === 'string'
      ? req.body.expected_plan_handle
      : typeof req.body?.plan_handle === 'string'
        ? req.body.plan_handle
        : null;

  try {
    const state = await withTenant(shopId, (trx) => applyShopifyBillingState(shopId, trx));

    return res.json({
      tier: state.tier,
      status: state.status,
      billing_provider: 'shopify',
      expected_plan_handle: expectedPlanHandle,
      authoritative_plan_handle: state.planHandle,
      plan_handle_mismatch:
        typeof expectedPlanHandle === 'string' && expectedPlanHandle !== state.planHandle,
    });
  } catch (err: any) {
    console.error('[billing] reconcileShopifyBilling failed', {
      shopId,
      code: err?.code,
      err: err?.message,
    });

    if (isShopifyPartnerBillingError(err)) {
      return res.status(err.statusCode).json({ error: err.code });
    }

    return res.status(500).json({ error: 'SHOPIFY_BILLING_RECONCILE_FAILED' });
  }
}

/**
 * GET /api/v1/billing/usage
 * Returns current period order usage vs cap for the authenticated shop.
 */
export async function getUsage(req: Request, res: Response) {
  const shopId = req.user!.shopId!;
  try {
    // ISS-RLS1 fix: this bare db() call previously ran with no tenant
    // context, so RLS silently returned zero rows for the shop's own
    // data. withTenant() sets SET LOCAL app.current_tenant for this
    // transaction only, matching RLS_blueprint.md §3.
    const { usage, subscription, basicOrders, tier, admission, seats, overageCharged, cycleEnded, eligibleUnits } = await withTenant(shopId, async (trx) => {
      // Reads also rotate stale Starter periods so an idle shop sees a
      // fresh monthly allowance before its next order or shipment.
      const usage = await getOrRotateOpenUsagePeriod(trx, shopId);
      const subscription = await trx('shop_subscriptions')
        .where({ shop_id: shopId })
        .first('current_period_start', 'current_period_end', 'billing_provider', trx.raw('clock_timestamp() AS read_at'));
      // Orders started on Basic are recorded but never use a paid allowance.
      const basicOrders = usage ? await countRecordedBasicOrders(trx, shopId, usage.period_starts_at) : 0;
      // The plan in force, not the stored one: an ended trial is Basic at once.
      const { effectiveTier: tier, state } = await readAccountStanding(trx, shopId);
      const admission = tier === 'starter' ? await readOrderAdmission(trx, shopId) : null;
      const seats = await resolveSeatCapacity(trx, shopId);
      const readAt = new Date(subscription?.read_at ?? Date.now());
      const paidShopify = PLAN_PROCESSED_ORDER_OVERAGE_CENTS[tier] != null
        && subscription?.billing_provider === 'shopify' && (state === 'active' || state === 'ending')
        && !!subscription.current_period_start && !!subscription.current_period_end;
      const cycleEnded = paidShopify && readAt >= new Date(subscription.current_period_end);
      const cutoff = paidShopify && isWithinPaidCycle(subscription, readAt) ? activeOverageCutoff(readAt) : null;

      // The allowance includes earlier orders. Only events recorded under this
      // activation can contribute to the estimate, even within the same cycle.
      let eligibleUnits = 0;
      if (cutoff && usage && Number(usage.shipped_orders) > standardLimits(tier).shippedOrderCap) {
        const result = await trx.raw(
          `SELECT COALESCE(SUM((event.event_payload->>'overage_units')::integer), 0) AS units
             FROM domain_events AS event
             JOIN domain_event_outbox AS outbox ON outbox.domain_event_id = event.id
            WHERE event.shop_id = ? AND event.event_type = 'billing/overage'
              AND event.event_payload->>'billing_provider' = 'shopify'
              AND event.event_payload->>'usage_period_id' = ?
              AND event.event_payload->>'tier' = ?
              AND event.event_payload->>'cycle_starts_at' = ?
              AND event.event_payload->>'charge_starts_at' = ?
              AND event.event_time >= ? AND event.event_time <= ?
              AND event.event_time < (event.event_payload->>'cycle_ends_at')::timestamptz
              AND (outbox.published_at IS NOT NULL OR (event.event_payload->>'cycle_ends_at')::timestamptz > ?)
              AND NOT (COALESCE(outbox.last_error, '') = ANY(?))`,
          [shopId, String(usage.id), tier, new Date(subscription.current_period_start).toISOString(),
            cutoff, cutoff, readAt, readAt, [...BILLING_OVERAGE_REFUSALS]],
        );
        eligibleUnits = Number(result.rows[0].units);
      }
      return { usage, subscription, basicOrders, tier, admission, seats, overageCharged: !!cutoff, cycleEnded, eligibleUnits };
    });

    const processedOrders = Number(usage?.shipped_orders ?? 0);
    const includedAllowance = standardLimits(tier).shippedOrderCap;
    const allowanceUsed = tier === 'starter' ? processedOrders : Math.max(0, processedOrders - basicOrders);
    const remainingIncluded = Math.max(0, includedAllowance - allowanceUsed);
    // Basic has no additional orders: its limit applies when an order is started.
    const overageUnits = tier === 'starter' ? 0 : Math.max(0, allowanceUsed - includedAllowance);
    const overageRateCents = PLAN_PROCESSED_ORDER_OVERAGE_CENTS[tier];
    const estimatedOverageCents = Math.min(overageUnits, eligibleUnits) * (overageRateCents ?? 0);
    const usagePercent =
      includedAllowance > 0
        ? Math.min(100, Math.floor((allowanceUsed / includedAllowance) * 100))
        : 0;

    return res.json({
      ingested_orders: usage?.ingested_orders ?? 0,
      shipped_orders: processedOrders,
      processed_orders: processedOrders,
      tier,
      included_allowance: includedAllowance,
      remaining_included: remainingIncluded,
      usage_percent: usagePercent,
      overage_units: overageUnits,
      overage_rate_cents: overageRateCents,
      estimated_overage_cents: estimatedOverageCents,
      overage_charged: overageCharged,
      // The renewal is not confirmed yet: nothing packed since this time is charged.
      overage_paused_since: cycleEnded ? subscription.current_period_end : null,
      period_starts_at: usage?.period_starts_at ?? null,
      period_ends_at: admission ? admission.resetsAt : subscription?.current_period_end ?? null,
      // PLAN-ACCESS-01 B6: Basic's 50 orders are counted when they start, not when they are packed.
      order_admission: admission && admission.limit != null ? {
        limit: admission.limit,
        used: admission.limit - admission.remaining,
        remaining: admission.remaining,
        resets_at: admission.resetsAt,
      } : null,
      team: { current: seats.current, limit: seats.limit },
    });
  } catch (err: any) {
    console.error('[billing] getUsage failed', { shopId, err: err.message });
    return res.status(500).json({ error: 'Failed to fetch usage' });
  }
}

/**
 * GET /api/v1/billing/subscription
 *
 * Returns current subscription state for the authenticated shop.
 * Used by frontend billing settings page.
 */
export async function getSubscription(req: Request, res: Response) {
  const shopId = req.user!.shopId!;

  try {
    const { row, standing } = await withTenant(shopId, async (trx) => ({
      row: await trx('shop_subscriptions')
      .where({ shop_id: shopId })
      .first(
        'tier',
        'status',
        'billing_interval',
        'trial_ends_at',
        'current_period_start',
        'current_period_end',
        'canceled_at',
        // SHB-03/04: provider drives frontend billing-surface branching
        'billing_provider'
      ),
      // PLAN-ACCESS-01 B6: Billing shows the same standing that decides access.
      standing: await readAccountStanding(trx, shopId).then((s) => ({
        state: s.state,
        plan_tier: s.planTier,
        effective_tier: s.effectiveTier,
        access_ends_at: s.accessEndsAt?.toISOString() ?? null,
      })),
    }));
    res.setHeader('Cache-Control', 'no-store');
    if (!row) {
      return res.json({
        tier: 'starter',
        status: 'active',
        billing_interval: 'monthly',
        trial_ends_at: null,
        current_period_start: null,
        current_period_end: null,
        canceled_at: null,
        billing_provider: null,
        manage_billing_url: null,
        standing,
        ...await projectBillingEligibility(req),
      });
    }

    // Read access never exposes a subscription-changing destination.
    // Every navigation obtains fresh owner authority through POST /manage.
    return res.json({ ...row, manage_billing_url: null, standing, ...await projectBillingEligibility(req) });
  } catch (err: any) {
    console.error('[billing] getSubscription failed', { shopId, err: err.message });
    return res.status(500).json({ error: 'SUBSCRIPTION_FETCH_FAILED' });
  }
}

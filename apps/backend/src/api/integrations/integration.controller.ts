/**
 * OAuth Migration Note (Dec 2025)
 * -------------------------------
 * This controller is being migrated from session-based OAuth
 * to stateless, DB-backed OAuth using `integration_oauth_states`.
 *
 * Current status:
 * - initiateOAuth: ✅ stateless + DB-backed
 * - handleOAuthCallback: ⏳ pending DB-backed validation
 *
 * DO NOT reintroduce sessions.
 * All OAuth state must be resolved via database lookups.
 */

// apps/backend/src/api/integrations/integration.controller.ts
import { Request, Response } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcrypt';

import db, {
  setTenantContext,
  systemQuery,
  systemTransaction,
  withTenant,
} from '@lasyncro/backend-core/db.js';
import { issueAuthTokens } from '../../api/auth/token.service.js';
import { requireAuthStrict } from '@lasyncro/backend-core/middleware/requireAuthStrict.js';

import { EntitlementsService } from '@lasyncro/backend-core/services/entitlements.service.js';
import { requireShopContextForUser } from '@lasyncro/backend-core/services/shop-resolution.service.js';
import {
  ensurePlaceholderUser,
  ensurePostErasureBaseline,
  isPostErasureUnclaimed,
  resolvePlaceholderShop,
  runPostErasureBaseline,
} from '../../services/shopify/shopifyPostErasureReinstall.service.js';
import { registerWebhooksForShop } from '../../services/shopify/shopifyWebhook.service.js';
import {
  acquireShopifyOnlineIdentity,
  authenticateShopifyFounder,
  type FounderDecision,
  type ShopifyOnlineIdentity,
} from '../../services/shopify/shopifyFounderAuthentication.service.js';
import {
  bindingCookieName, bindingCookieOptions, browserBindingMatches,
  createShopifySessionHandoff, handoffCookieName, handoffCookieOptions, newBrowserBinding,
} from '../../services/shopify/shopifySessionHandoff.service.js';
import { modulesForTier, flagsForTier } from '@lasyncro/commercial-policy';
import { audit } from '../../utils/audit.js';
import { rateLimit } from '../../utils/rateLimit.js';
import { isActionAllowed } from '../../services/permissions/permissionCache.service.js';
import { connection } from '../../queue.js';
import {
  recordShopifySyncDispatchIntent,
  readShopifyRecoveryRequestOutstanding,
  requestShopifyManualRecovery,
} from '../../services/shopify/shopifyIntegrationStatus.service.js';
import { readShopifyConnection } from '../../services/shopify/shopifyConnectionState.service.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { lockShopSubscriptionTransition, transitionShopSubscription } from '../../services/billing/subscriptionTransition.service.js';
import {
  applyShopifyBillingState,
  observeShopifyBilling,
  ShopifyBillingObservationStaleError,
} from '../../services/shopify/applyShopifyBillingState.service.js';
import {
  SHOPIFY_REQUIRED_SCOPE_STRING,
} from '../../services/shopify/shopifyScopes.js';
import {
  acquireShopifyOAuthCredentials,
  ShopifyOAuthAcquisitionError,
  type ShopifyOAuthAcquisition,
} from '../../services/shopify/shopifyOAuthAcquisition.service.js';
import { lockShopifyAdminCredentialRotation, persistShopifyAdminCredentials } from '../../services/shopify/shopifyAdminCredential.repository.js';
import { assertShopifyReconnectExecutorReady } from '../../services/shopify/shopifyReconnectExecutor.db.js';
import {
  prepareShopifyAdminCredentialReconnect,
  finalizeShopifyAdminCredentialReconnect,
  settleShopifyAdminCredentialReconnect,
  type ShopifyAdminCredentialReconnectPrepared,
} from '../../services/shopify/shopifyAdminCredentialLifecycle.service.js';
import {
  hasOutstandingShopErasure,
  issueShopifyOAuthStateWithRecoveryBinding,
  lockShopifyUninstallHoldGuard,
  settleShopifyUninstallRecovery,
} from '../../services/shopify/shopifyUninstallVerification.repository.js';

/**
 * SHOP-REVIEW-OAUTH-REGRESSION-162 (Slice 162C) — recognise the two
 * scope-contract failures thrown by `normalizeAndValidateShopifyGrantedScopes`
 * (shopifyScopes.ts, owned by Slice 162A) so the callback can fail closed with a
 * distinct 403 + SECURITY audit instead of a generic token-exchange 502. Reads
 * only the internal Error message — never a provider payload.
 */
const classifyScopeFailure = (
  err: unknown
): { reason: string; missing: string[] } | null => {
  if (!(err instanceof Error)) return null;
  if (err.message === 'SHOPIFY_GRANTED_SCOPES_MISSING') {
    return { reason: 'no_granted_scopes', missing: [] };
  }
  const prefix = 'SHOPIFY_REQUIRED_SCOPES_MISSING:';
  if (err.message.startsWith(prefix)) {
    const missing = err.message
      .slice(prefix.length)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return { reason: 'required_scopes_missing', missing };
  }
  return null;
};

/**
 * Normalizes shop domain to the correct format for Shopify OAuth
 */
export const normalizeShopDomain = (shopInput: string): string => {
  let shop = shopInput.trim();
  
  // Remove protocol if present
  shop = shop.replace(/^https?:\/\//, '');
  
  // Remove path if present (like /admin)
  shop = shop.replace(/\/.*$/, '');
  
  // Ensure it has .myshopify.com suffix
  if (!shop.includes('.myshopify.com')) {
    shop = `${shop}.myshopify.com`;
  }
  
  return shop;
};

// SCOPE-01: scopes here MUST exactly match [access_scopes] in shopify.app.toml.
// Shopify grants only the intersection of the two lists — a mismatch silently
// breaks whatever feature depends on the missing scope. Last audited 2026-07-24:
// write_inventory -> stow cascade sync. NOTE: refund data (shopifyRefundBackfill.service.ts)
// is covered by read_orders — there is no separate "read_refunds" scope in Shopify's
// system. Do not re-add it; Shopify's app deploy validation will reject it outright.

export const initiateOAuth = async (req: Request, res: Response) => {
  const { platform, shop } = req.query as { platform?: string; shop?: string };
  let userId: number;

  try {
    ({ userId } = requireAuthStrict(req));
  } catch {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  if (!platform) {
    return res.status(400).json({ error: 'Missing required query param: platform' });
  }

  if (platform === 'shopify' && !shop) {
    return res.status(400).json({ error: 'Missing required query param: shop' });
  }
  // --- Generate CSRF state ---
  const state = crypto.randomBytes(16).toString('hex');
  // --- Normalize shop domain (Shopify only) ---
  const shopDomain = platform === 'shopify'
    ? normalizeShopDomain(shop!)
    : null;

 // BILL-19 / OAUTH-RECONNECT-01: this endpoint is reachable by any authenticated
  // user with a freeform `shop` param. Shopify App Store review requirement 2.3.1
  // prohibits initiating installs via manual myshopify.com entry — fresh Shopify
  // installs MUST originate from handleShopifyInstall (App-Store-owned surface).
  // This endpoint may ONLY be used today to reconnect a shop the requesting user
  // already owns/belongs to. Non-Shopify platforms (future: WooCommerce, Amazon,
  // NetSuite, Etsy) are intentionally exempt — this restriction is Shopify-specific.
  //
  // FUTURE (multi-Shopify-store consolidation, not yet built): when a merchant can
  // connect a SECOND, independent Shopify store from within laSyncro, this "must
  // already own an installation for this exact shop_domain" check will need to
  // change to something like "this shop_domain isn't already owned by a DIFFERENT
  // user" — otherwise this endpoint will incorrectly reject legitimate new-store
  // connections. Revisit this block first when building that feature. New-store
  // connections through this path still won't satisfy 2.3.1 on their own — that
  // will need its own App-Store-style safeguard (e.g. confirming installation via
  // Shopify's install redirect rather than a typed domain), not just an ownership
  // check.
  
  if (platform === 'shopify') {
    const shopId = req.user?.shopId;
    if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

    // GH-979 C: only an owner may reconnect while an uninstall is unverified;
    // only an owner's OAuth state binds ORDER_UNPROVEN receipts (at issuance).
    const connectionState = await readShopifyConnection(shopId);
    if (connectionState.state === 'UNINSTALL_VERIFICATION_UNRESOLVED') {
      const context = await requireShopContextForUser(userId);
      if (context.shopId !== shopId || context.role !== 'owner') {
        return res.status(403).json({ error: 'OWNER_REQUIRED' });
      }
    }

    const ownedInstallation = await withTenant(shopId, (trx) =>
      trx('shopify_app_installations')
        .join('shop_memberships', 'shop_memberships.shop_id', 'shopify_app_installations.shop_id')
        .where('shop_memberships.user_id', userId)
        .andWhere('shopify_app_installations.shop_domain', shopDomain)
        .first('shopify_app_installations.shop_id')
    );

    if (!ownedInstallation) {
      console.warn('[OAUTH_RECONNECT_DENIED]', { userId, shopDomain });
      return res.status(403).json({
        error: 'This endpoint only supports reconnecting an existing Shopify installation.',
      });
    }
  }

  // --- Hard expiry (10 minutes) ---
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

  // --- Opportunistic cleanup of expired OAuth states (defensive) ---
  await systemQuery(
    db('integration_oauth_states')
      .where('expires_at', '<', new Date())
      .andWhere({ user_id: userId, platform })
      .delete()
  );

  // --- Persist OAuth intent (stateless) ---
  if (platform === 'shopify') {
    const shopId = req.user?.shopId;
    if (!shopId) return res.status(401).json({ error: 'Unauthorized' });
    if (!shopDomain) return res.status(400).json({ error: 'Invalid shop domain' });
    // One statement snapshot chooses eligible receipts and inserts the durable
    // state. A receipt committed after that snapshot cannot bind to this state;
    // transaction commit makes the state and bindings visible atomically.
    await systemTransaction(async trx => {
      await setTenantContext(trx, shopId);
      await issueShopifyOAuthStateWithRecoveryBinding(trx, {
        shopId, userId, state, shopDomain, expiresAt,
      });
    });
  } else {
    await systemQuery(db('integration_oauth_states').insert({
      user_id: userId,
      platform,
      state,
      shop_domain: shopDomain,
      expires_at: expiresAt,
      install_source: null,
    }));
  }

  const redirectUri = `${process.env.API_URL}/api/v1/integrations/oauth/callback/${platform}`;

  let authorizationUrl = '';

  if (platform === 'shopify') {
    const shopifyApiKey = process.env.SHOPIFY_API_KEY;
    if (!shopifyApiKey) {
      return res.status(500).json({ error: 'Shopify API key missing' });
    }

    authorizationUrl =
      `https://${shopDomain}/admin/oauth/authorize` +
      `?client_id=${shopifyApiKey}` +
      `&scope=${encodeURIComponent(SHOPIFY_REQUIRED_SCOPE_STRING)}` +
      `&redirect_uri=${encodeURIComponent(redirectUri)}` +
      `&state=${state}`;
  } else {
    return res.status(400).json({ error: 'Unsupported platform' });
  }

  return res.status(200).json({ authorizationUrl });
};

// --- NEW HELPER FUNCTION (from our plan) ---
/**
 * Maps technical Shopify error codes to user-friendly messages.
 */
// SF-L2-OAUTH-RECOVERY-001: presentation only; never grants authority.
type ShopifyRecoveryFlow = 'install' | 'reconnect' | 'launch';

function redirectShopifyRecovery(
  res: Response,
  reason: string,
  flow: ShopifyRecoveryFlow,
) {
  const url = new URL('/login', process.env.FRONTEND_URL!);
  url.searchParams.set('connect', 'error');
  url.searchParams.set('reason', reason);
  url.searchParams.set('flow', flow);
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  return res.redirect(url.toString());
}

function shopifyRecoveryResponse(
  req: Request,
  res: Response,
  reason: string,
  flow: ShopifyRecoveryFlow,
  status: number,
  body: { error: string; retryable?: boolean } | string,
) {
  const browser = req.get('accept')?.split(',').some(
    value => value.split(';')[0].trim().toLowerCase() === 'text/html',
  ) && req.accepts('html');

  return browser
    ? redirectShopifyRecovery(res, reason, flow)
    : typeof body === 'string'
      ? res.status(status).send(body)
      : res.status(status).json(body);
}

/** C2.1: the previous period's erasure must finish before this shop can be activated again. */
const shopifyErasureHoldResponse = (req: Request, res: Response, flow: ShopifyRecoveryFlow) =>
  shopifyRecoveryResponse(req, res, 'erasure_in_progress', flow, 409,
    { error: 'SHOPIFY_ERASURE_IN_PROGRESS', retryable: true });

export const getHumanReadableError = (shopifyError: string, description: string): string => {
  const errorMap: Record<string, string> = {
    'access_denied': 'Authorization was canceled. Please try again and approve the installation.',
    'invalid_scope': 'The app requires additional permissions. Please contact support.',
    'shopify_plan_required': 'Your Shopify store needs an active paid plan to install this app.',
    'trial_store': 'This app cannot be installed on trial stores. Please upgrade your Shopify plan.',
    'suspended_store': 'Your Shopify store is currently suspended. Please resolve any billing issues.',
    'app_installation_failed': 'App installation failed. Please try again or contact Shopify support.',
    'invalid_request': 'The installation request was invalid. Please try again.',
    'unsupported_grant_type': 'Authentication configuration error. Please contact support.',
    'unauthorized_client': 'This app is not authorized to connect. Please contact support.',
    'invalid_shop': 'The store URL appears to be invalid. Please check and try again.',
    'shop_not_found': 'The store was not found. Please check the store name and try again.',
    'feature_disabled': 'This feature is not available for your store. Please contact Shopify support.',
  };
  
  return errorMap[shopifyError] || description || 'An unknown error occurred during installation.';
};

/**
 * SF-L2-SHOPIFY-LAUNCH-IDENTITY-001 — online (per-user) authorization.
 * The state is bound to no LaSyncro user: Shopify's signed associated_user
 * decides identity after the callback.
 */
async function issueShopifyOnlineAuthorization(
  res: Response,
  shopDomain: string,
  purpose: 'online_install' | 'online_launch',
): Promise<string> {
  const shopifyApiKey = process.env.SHOPIFY_API_KEY;
  if (!shopifyApiKey) throw new Error('SHOPIFY_API_KEY_MISSING');
  const state = crypto.randomBytes(16).toString('hex');
  const binding = newBrowserBinding();
  await systemQuery(db('integration_oauth_states')
    .whereNull('user_id').andWhere({ platform: 'shopify', shop_domain: shopDomain })
    .andWhere('expires_at', '<', new Date()).delete());
  await systemQuery(db('integration_oauth_states').insert({
    user_id: null,
    platform: 'shopify',
    state,
    shop_domain: shopDomain,
    install_source: 'app_store',
    purpose,
    // SF-L2-SHOPIFY-SESSION-HANDOFF-001 (SH-09): bound to this browser by its own cookie.
    browser_binding_hash: binding.hash,
    expires_at: new Date(Date.now() + 10 * 60 * 1000),
  }));
  res.cookie(bindingCookieName(state), binding.value, bindingCookieOptions());
  const redirectUri = `${process.env.API_URL}/api/v1/integrations/oauth/callback/shopify`;
  return `https://${shopDomain}/admin/oauth/authorize`
    + `?client_id=${shopifyApiKey}`
    + `&scope=${encodeURIComponent(SHOPIFY_REQUIRED_SCOPE_STRING)}`
    + `&redirect_uri=${encodeURIComponent(redirectUri)}`
    + `&state=${state}`
    + '&grant_options[]=per-user';
}

/** Online callback: verify the founder, then issue a session capped at verified_until. */
async function completeShopifyFounderAuthentication(
  req: Request,
  res: Response,
  input: { shopDomain: string; code: string; purpose: 'online_install' | 'online_launch' },
) {
  const deny = (reason: string, metadata: Record<string, unknown> = {}) => {
    audit({ level: 'SECURITY', event: 'shopify_founder_authentication_denied',
      metadata: { reason, purpose: input.purpose, ...metadata } });
    const guidance = reason === 'FOUNDER_LINKAGE_REQUIRED' ? '&reason=owner_linkage'
      : ['BROWSER_BINDING_MISMATCH', 'ONLINE_IDENTITY_UNVERIFIABLE'].includes(reason)
        ? '&reason=relaunch' : '';
    return res.redirect(`${process.env.FRONTEND_URL}/login?connect=access_denied${guidance}`);
  };

  let identity: ShopifyOnlineIdentity;
  try {
    identity = await acquireShopifyOnlineIdentity(input.shopDomain, input.code);
  } catch {
    return deny('ONLINE_IDENTITY_UNVERIFIABLE');
  }

  let decision: FounderDecision;
  try {
    decision = await authenticateShopifyFounder({
      shopDomain: input.shopDomain, purpose: input.purpose, user: identity.user,
    });
  } catch {
    console.error('[OAuth] Founder authentication failed', { message: 'Shopify founder authentication failed' });
    return shopifyRecoveryResponse(
      req, res, 'relaunch',
      input.purpose === 'online_launch' ? 'launch' : 'install',
      500, { error: 'Failed to verify Shopify founder' },
    );
  }
  if (decision.kind === 'DENIED') {
    return deny(decision.reason, { shopId: decision.shopId, shopifyUserId: identity.user.id });
  }

  try {
    const context = await requireShopContextForUser(decision.userId);
    if (context.shopId !== decision.shopId || context.role !== 'owner') {
      return deny('FOUNDER_MEMBERSHIP_INACTIVE', { shopId: decision.shopId, shopifyUserId: identity.user.id });
    }
    // SF-L2-SHOPIFY-SESSION-HANDOFF-001: no tokens here. A single-use handoff is
    // exchanged by the browser (same origin) and only then are tokens minted.
    const handoff = await createShopifySessionHandoff({
      shopId: decision.shopId, userId: decision.userId, verifiedUntil: identity.verifiedUntil,
    });

    // GH-1132 — billing entry reflects effective LOCAL post-reconciliation
    // state; only 'canceled' (no plan, no valid trial) goes to hosted pricing.
    const subscription = await withTenant(decision.shopId, (trx) =>
      trx('shop_subscriptions').where({ shop_id: decision.shopId }).first('status'));
    const requiresBillingEntry = subscription?.status === 'canceled';

    audit({ level: 'INFO', event: 'shopify_founder_authenticated', userId: decision.userId,
      shopId: decision.shopId, metadata: { purpose: input.purpose } });

    res.cookie(handoffCookieName(handoff.handoffId), handoff.value, handoffCookieOptions(handoff.maxAgeMs));
    // The non-secret correlation id selects this tab's cookie; it never authorizes alone.
    const redirectParams = new URLSearchParams({ connect: 'app_store', handoff: handoff.handoffId });
    if (requiresBillingEntry) redirectParams.set('billing_entry', 'required');
    const redirectPath = requiresBillingEntry ? '/settings/billing' : '/';
    return res.redirect(`${process.env.FRONTEND_URL}${redirectPath}?${redirectParams.toString()}`);
  } catch {
    console.error('[OAuth] Founder session issuance failed', { message: 'Shopify founder session issuance failed' });
    return shopifyRecoveryResponse(
      req, res, 'relaunch',
      input.purpose === 'online_launch' ? 'launch' : 'install',
      500, { error: 'Failed to issue Shopify founder session' },
    );
  }
}

export const handleOAuthCallback = async (req: Request, res: Response) => {
  const { platform } = req.params as { platform: string };

 const ip =
   req.headers['x-forwarded-for']?.toString() ||
   req.socket.remoteAddress ||
   'unknown';

 const allowed = rateLimit(
   `oauth:${platform}:${ip}`,
    20,              // generous
    60_000
 );

 if (!allowed) {
   return res.status(429).json({
     error: 'OAUTH_RATE_LIMITED',
   });
 }

  const { code, state, shop, error, error_description } = req.query as {
    code: string;
    state: string;
    shop: string;
    error?: string;
    error_description?: string;
  };

  // Shopify's signed callback is a separate trust boundary from OAuth state.
  // Inspect the wire query as well as Express's parsed values: coercing arrays,
  // objects, or first/last duplicate values would make the signature ambiguous.
  if (platform === 'shopify') {
    const raw = new URLSearchParams(req.originalUrl.split('?')[1] ?? '');
    const seen = new Set<string>();
    const critical = new Set(['code', 'state', 'shop', 'hmac', 'timestamp',
      'error', 'error_description', 'host']);
    for (const [key, value] of raw) {
      const root = key.split('[')[0];
      if (seen.has(key) || (critical.has(root) && key !== root)
        || typeof req.query[key] !== 'string' || req.query[key] !== value) {
        return res.status(400).json({ error: 'Ambiguous OAuth callback parameters' });
      }
      seen.add(key);
    }
    if (Object.keys(req.query).length !== seen.size
      || !state?.trim() || !shop || !raw.get('hmac') || !raw.get('timestamp')
      || (error !== undefined && !error.trim())
      || (error && code !== undefined)
      || (!error && !code?.trim())
      || (error_description !== undefined && !error)) {
      return res.status(400).json({ error: 'Invalid OAuth callback parameters' });
    }

    const hmac = raw.get('hmac')!;
    const timestamp = raw.get('timestamp')!;
    if (hmac.length !== 64 || !/^[a-fA-F0-9]{64}$/.test(hmac)
      || timestamp !== timestamp.trim() || !/^\d+$/.test(timestamp) || !Number.isSafeInteger(Number(timestamp))
      || Number(timestamp) <= 0) {
      return res.status(400).json({ error: 'Malformed OAuth callback signature parameters' });
    }
    // One DNS label, no scheme, port, path, extra suffix, or embedded authority.
    if (shop !== shop.trim()
      || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/i.test(shop)) {
      return res.status(400).json({ error: 'Invalid Shopify shop hostname' });
    }
    const secret = process.env.SHOPIFY_API_SECRET;
    if (!secret) {
      return res.status(500).json({ error: 'Shopify OAuth is not configured' });
    }
    // Reuse the install endpoint's decoded, sorted key=value canonicalization.
    const message = [...raw.entries()].filter(([key]) => key !== 'hmac')
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, value]) => `${key}=${value}`).join('&');
    const expected = crypto.createHmac('sha256', secret).update(message).digest();
    if (!crypto.timingSafeEqual(Buffer.from(hmac, 'hex'), expected)) {
      audit({ level: 'SECURITY', event: 'shopify_callback_hmac_invalid' });
      return res.status(401).json({ error: 'Invalid OAuth callback signature' });
    }
  }

  console.log('🔵 Starting OAuth callback for platform:', platform);

  // --- 1. Handle OAuth Failure (Sad Path) ---
  if (error && platform !== 'shopify') {
    console.log('❌ OAuth error detected:', error);
    const userFriendlyError = getHumanReadableError(error, error_description || '');
    const redirectUrl = new URL(`${process.env.FRONTEND_URL}/`);
    redirectUrl.searchParams.append('connect', 'error');
    redirectUrl.searchParams.append('message', userFriendlyError);
    return res.redirect(redirectUrl.toString());
  }

  // --- STEP 2.2.1: DB-backed OAuth state validation (NO token exchange yet) ---
  let oauthContext: {
      userId: number;
      shopDomain: string | null;
      installSource: 'app_store' | 'reconnect' | null;
      purpose: 'offline' | 'online_install' | 'online_launch';
      browserBound: boolean;
    };

  try {
    oauthContext = await systemTransaction(async trx => {
      const row = await trx('integration_oauth_states')
        .where({
          platform,
          state,
        })
        .forUpdate()
        .first();

      if (!row) {
        console.warn('[OAuth] Invalid or replayed state', {
          platform,
          stateHash: crypto.createHash('sha256').update(state).digest('hex'),
        });
        throw new Error('OAUTH_STATE_NOT_FOUND');
      }

      if (platform === 'shopify' && (
        typeof row.shop_domain !== 'string'
        || row.shop_domain.toLowerCase() !== shop.toLowerCase()
      )) {
        throw new Error('OAUTH_SHOP_MISMATCH');
      }

      if (row.expires_at < new Date()) {
        console.warn('[OAuth] Expired OAuth state', {
          platform,
          stateHash: crypto.createHash('sha256').update(state).digest('hex'),
          expiresAt: row.expires_at,
        });

        await trx('integration_oauth_states')
          .where({ id: row.id })
          .delete();

        throw new Error('OAUTH_STATE_EXPIRED');
      }

      // SH-09: an online state completes only in the browser that started it. A foreign
      // browser (login CSRF) neither burns the state nor proceeds.
      const purpose = (row.purpose ?? 'offline') as 'offline' | 'online_install' | 'online_launch';
      if (purpose !== 'offline'
        && !browserBindingMatches(req.cookies?.[bindingCookieName(state)], row.browser_binding_hash)) {
        return { userId: row.user_id, shopDomain: row.shop_domain, installSource: null, purpose, browserBound: false };
      }

      // Only authenticated, shop-bound success callbacks burn the locked state.
      // A signed denial safely redirects without invalidating a pending install.
      if (!error) {
        await trx('integration_oauth_states')
          .where({ id: row.id })
          .delete();
      }

      return {
        userId: row.user_id,
        shopDomain: row.shop_domain,
        installSource: (row.install_source ?? null) as 'app_store' | 'reconnect' | null,
        purpose,
        browserBound: true,
      };
    });
  } catch (err: any) {
    const reason =
      err.message === 'OAUTH_STATE_NOT_FOUND'
        ? 'Invalid or reused OAuth state'
        : err.message === 'OAUTH_STATE_EXPIRED'
        ? 'Expired OAuth state'
        : err.message === 'OAUTH_SHOP_MISMATCH'
        ? 'OAuth shop does not match authorization state'
        : 'OAuth state validation failed';

    audit({
      level: 'SECURITY',
      event: 'oauth_state_rejected',
      metadata: { platform, reason },
    });

    return res.status(403).json({ error: reason });
  }

  const recoveryFlow: ShopifyRecoveryFlow =
    oauthContext.installSource === 'reconnect' ? 'reconnect'
      : oauthContext.purpose === 'online_launch' ? 'launch'
      : 'install';

  if (error) {
    return redirectShopifyRecovery(
      res,
      !oauthContext.browserBound ? 'relaunch'
        : error === 'access_denied' ? 'authorization_cancelled'
        : error === 'invalid_scope' ? 'permissions_required'
        : 'connection_failed',
      recoveryFlow,
    );
  }

    console.info('[OAuth] State validated — starting token exchange', {
    platform,
    userId: oauthContext.userId,
    shopDomain: oauthContext.shopDomain,
  });

  if (!code) {
    return res.status(400).json({ error: 'Missing OAuth authorization code' });
  }

  if (platform !== 'shopify') {
    return res.status(400).json({ error: 'Unsupported platform' });
  }

  // SF-L2-SHOPIFY-LAUNCH-IDENTITY-001: an online state authenticates a person;
  // it never acquires, replaces or refreshes the offline credential.
  if (oauthContext.purpose !== 'offline') {
    res.clearCookie(bindingCookieName(state), { ...bindingCookieOptions(), maxAge: undefined });
    if (!oauthContext.browserBound) {
      audit({ level: 'SECURITY', event: 'shopify_founder_authentication_denied',
        metadata: { reason: 'BROWSER_BINDING_MISMATCH', purpose: oauthContext.purpose } });
      return res.redirect(`${process.env.FRONTEND_URL}/login?connect=access_denied&reason=relaunch`);
    }
    return completeShopifyFounderAuthentication(req, res, {
      shopDomain: oauthContext.shopDomain!, code, purpose: oauthContext.purpose,
    });
  }

  // Resolve only the consumed state's user membership before any Shopify acquisition.
  let shopId: number;
  let reconnect: ShopifyAdminCredentialReconnectPrepared | undefined;
  try {
    let shopContext: Awaited<ReturnType<typeof requireShopContextForUser>> | null = null;
    try {
      shopContext = await requireShopContextForUser(oauthContext.userId);
      shopId = shopContext.shopId;
    } catch (err) {
      // F1: after shop erasure the App Store state binds a placeholder with no membership.
      const placeholderShopId = oauthContext.installSource === 'app_store'
        ? await resolvePlaceholderShop(oauthContext.userId, oauthContext.shopDomain!)
        : null;
      if (!placeholderShopId) throw err;
      shopId = placeholderShopId;
    }
    // Reconnect intent does not preserve a permission revoked after initiation.
    // App Store completion has no pre-existing browser JWT and retains its flow.
    if (oauthContext.installSource === 'reconnect') {
      const role = shopContext!.role;
      const allowed = await withTenant(shopId, () =>
        isActionAllowed(shopId, 'integrations:write', role, { freshDb: true }));
      if (!allowed) {
        return res.status(403).json({ error: 'ACTION_FORBIDDEN', action: 'integrations:write' });
      }
    }
    const preparation = await prepareShopifyAdminCredentialReconnect({
      shopId, shopDomain: oauthContext.shopDomain!, now: new Date(),
      appStoreOffline: oauthContext.installSource === 'app_store',
    });
    if (preparation.kind === 'APP_STORE_ACTIVE_INSTALLATION') {
      return shopifyRecoveryResponse(req, res, 'relaunch', 'launch', 409, { error: 'SHOPIFY_LAUNCH_REQUIRES_IDENTITY' });
    }
    if (preparation.kind === 'ERASURE_OUTSTANDING') return shopifyErasureHoldResponse(req, res, recoveryFlow);
    if (preparation.kind === 'REFRESH_IN_PROGRESS' || preparation.kind === 'RETRYABLE') {
      return shopifyRecoveryResponse(req, res, 'connection_in_progress', recoveryFlow, 409, { error: 'SHOPIFY_RECONNECT_IN_PROGRESS', retryable: true });
    }
    if (preparation.kind === 'RECONNECT_PREPARED') {
      reconnect = preparation;
      try {
        await assertShopifyReconnectExecutorReady();
      } catch {
        // No acquisition has started: release only this prepared owner's lease.
        await settleShopifyAdminCredentialReconnect({
          ...reconnect, outcome: { kind: 'DEFINITIVE_NO_ISSUANCE' },
        });
        throw new Error('SHOPIFY_RECONNECT_EXECUTOR_REJECTED');
      }
    }
  } catch (err) {
    console.error('[OAuth] Credential preparation failed', { message: 'Shopify credential preparation failed' });
    return shopifyRecoveryResponse(req, res, 'connection_failed', recoveryFlow, 500, { error: 'Failed to prepare Shopify integration' });
  }

  let acquisition: ShopifyOAuthAcquisition;

  // Preparation has committed: no tenant transaction is held over acquisition/GID HTTP.
  try {
    acquisition = await acquireShopifyOAuthCredentials(oauthContext.shopDomain!, code);
  } catch (err) {
    if (reconnect) {
      try {
        await settleShopifyAdminCredentialReconnect({ ...reconnect, outcome: {
          kind: err instanceof ShopifyOAuthAcquisitionError
            ? err.issuance : 'POSSIBLY_ISSUED',
        } });
      } catch (cleanupError) {
        console.error('[OAuth] Reconnect cleanup failed', { message: 'Shopify reconnect cleanup failed' });
        return shopifyRecoveryResponse(req, res, 'outcome_unconfirmed', recoveryFlow, 500, { error: 'Failed to settle Shopify integration' });
      }
    }
    // OBS-162B-2: an incomplete Shopify grant is a permissions problem, not a
    // token-endpoint failure — fail closed with a distinct 403 + SECURITY audit.
    const scopeFailure = classifyScopeFailure(err);
    if (scopeFailure) {
      audit({
        level: 'SECURITY',
        event: 'oauth_scopes_insufficient',
        userId: oauthContext.userId,
        metadata: {
          platform,
          reason: scopeFailure.reason,
          ...(scopeFailure.missing.length > 0
            ? { missing: scopeFailure.missing }
            : {}),
        },
      });
      return shopifyRecoveryResponse(
        req, res, 'permissions_required', recoveryFlow, 403,
        { error: 'Shopify did not grant all required permissions' },
      );
    }

    if (err instanceof ShopifyOAuthAcquisitionError && err.kind === 'SHOP_IDENTITY_FAILURE') {
      console.warn('[OAuth] Failed to fetch Shopify currency/identity/GID', err.diagnostics);
      return shopifyRecoveryResponse(req, res, recoveryFlow === 'reconnect' ? 'outcome_unconfirmed' : 'connection_failed', recoveryFlow, 502, { error: 'Failed to verify Shopify shop identity' });
    }

    console.error('[OAuth] Token exchange failed',
      err instanceof ShopifyOAuthAcquisitionError
        ? err.diagnostics : { message: 'Shopify OAuth acquisition failed' });
    return shopifyRecoveryResponse(req, res, recoveryFlow === 'reconnect' ? 'outcome_unconfirmed' : 'connection_failed', recoveryFlow, 502, { error: 'Failed to exchange OAuth token' });
  }

  const shopBaseCurrency = acquisition.shopIdentity.currencyCode ?? 'USD';
  const shopTimezone = acquisition.shopIdentity.ianaTimezone;
  const shopRealName = acquisition.shopIdentity.name;
  const shopGid = acquisition.shopIdentity.gid;
  const shopifyGrantedScopes = acquisition.grantedScopes;

  // --- Step 2.2.2.b: Persist integration atomically ---
  let reconnectFinalized = false;
  try {
    let result: { integration: { id: number }; shopId: number };
    if (reconnect) {
      const recoveryStateHash = crypto.createHash('sha256').update(state).digest('hex');
      const completion = await finalizeShopifyAdminCredentialReconnect({
        ...reconnect, credentials: acquisition, recoveryStateHash,
      });
      if (completion.kind === 'STALE_RESULT') {
        return shopifyRecoveryResponse(req, res, 'outcome_unconfirmed', recoveryFlow, 409, { error: 'SHOPIFY_RECONNECT_STALE', retryable: true });
      }
      if (completion.kind !== 'RECONNECTED') throw new Error('SHOPIFY_RECONNECT_EXECUTOR_REJECTED');
      result = { integration: completion.integration, shopId };
      reconnectFinalized = true;
      // Best effort only: the proof (if any) committed with the credentials, so
      // a crash or failure here is recovered by the uninstall-verification worker.
      try {
        await settleShopifyUninstallRecovery(shopId);
      } catch {
        console.error('[OAuth] Uninstall recovery deferred to worker', { shopId });
      }
    } else {
      // First install and legacy bootstrap preserve GREEN-2 persistence/generation zero.
      result = await withTenant(shopId, async trx => {
        // C2.1: this path also clears uninstalled_at, so it serializes with erasure too.
        await lockShopifyAdminCredentialRotation(trx, shopId);
        await lockShopifyUninstallHoldGuard(trx, shopId);
        if (await hasOutstandingShopErasure(trx, shopId, oauthContext.shopDomain!)) {
          throw new Error('SHOPIFY_ERASURE_OUTSTANDING');
        }

        // Persist shop base currency captured from Shopify at OAuth time.
        await trx('shops')
          .where({ id: shopId })
          .update({ base_currency: shopBaseCurrency });

        // SRC-05a: timezone is a SEPARATE statement because it carries a guard
        // the currency write must not inherit. Folding both into one update with
        // a trailing .where(timezone_source) would skip the currency refresh
        // entirely for any shop that had set its own timezone.
        // Only overwrite when Shopify supplied a zone AND the merchant hasn't
        // chosen one — a re-install must never clobber a deliberate choice.
        if (shopTimezone) {
          await trx('shops')
            .where({ id: shopId, timezone_source: 'shopify' })
            .update({ timezone: shopTimezone });
        }

        const [integration] = await trx('integrations')
          .insert({
            shop_id: shopId,
            platform,
            platform_shop_name: oauthContext.shopDomain,
            updated_at: new Date(),
          })
          .onConflict(['shop_id', 'platform'])
          .merge({
            updated_at: new Date(),
          })
          .returning('*');

        // GH-1076 D05: before a reinstall clears uninstalled_at, make the ending
        // installation period durable (idempotent; normally written by app/uninstalled).
        const ending = await trx('shopify_app_installations')
          .where({ shop_id: shopId, shop_domain: oauthContext.shopDomain })
          .whereNotNull('uninstalled_at')
          .first('id', 'uninstalled_at');
        if (ending) {
          // Only when this uninstalled period has no marker yet (a duplicate app/uninstalled
          // re-stamps uninstalled_at but is not a new period).
          await trx.raw(`INSERT INTO shopify_privacy_installation_markers (shop_id, installation_id, uninstalled_at)
            SELECT :shopId, :installationId, :uninstalledAt
            WHERE NOT EXISTS (SELECT 1 FROM shopify_privacy_installation_markers m
              WHERE m.installation_id = :installationId AND m.uninstalled_at > COALESCE(
                (SELECT max(e.event_time) FROM domain_events e
                  WHERE e.shop_id = :shopId AND e.event_type = 'integration/sync_dispatch_requested'
                    AND e.event_payload->>'installation_id' = CAST(:installationId AS text)
                    AND e.event_payload->>'source' IN ('reconnect', 'install')), CAST('-infinity' AS timestamptz)))
            ON CONFLICT (installation_id, uninstalled_at) DO NOTHING`,
          { shopId, installationId: ending.id, uninstalledAt: ending.uninstalled_at });
        }

        // Stable installation identity and lifecycle metadata; credentials persist separately.
        const [installation] = await trx('shopify_app_installations')
          .insert({
            shop_id: shopId,
            shop_domain: oauthContext.shopDomain,
            shop_gid: shopGid,
            scopes: shopifyGrantedScopes,
            installed_at: new Date(),
            uninstalled_at: null,
          })
          .onConflict(['shop_domain'])
          .merge({
            scopes: shopifyGrantedScopes,
            shop_gid: shopGid,
            // SHB-08a: reinstall must clear uninstalled_at — otherwise
            // manualSync.controller.ts's `uninstalled_at IS NULL` sync gate
            // permanently blocks any shop that ever uninstalled once,
            // even after a legitimate reinstall.
            uninstalled_at: null,
            updated_at: new Date(),
          })
          .returning('id');

        await persistShopifyAdminCredentials(trx, installation.id, shopId, acquisition);

        // GH-1068 T3-B: the durable sync intent commits with the integration.
        await recordShopifySyncDispatchIntent(trx, {
          shopId, integrationId: Number(integration.id), installationId: Number(installation.id),
        });

        return {
          integration,
          shopId,
        };
      });
    }

    // F1 S3: an erased shop gets its baseline as soon as the new period exists.
    if (oauthContext.installSource === 'app_store') {
      await runPostErasureBaseline({
        shopId: result.shopId, shopDomain: oauthContext.shopDomain!, timezone: shopTimezone,
      });
    }

    // --- Post-commit side effects ---
    await EntitlementsService.grantDefaultFreeTierForShop(result.shopId);
    // Store name is presentation only; preserve the authentication email.
    if (shopRealName) {
      try {
        await withTenant(result.shopId, trx => trx('shops').where({ id: result.shopId }).update({ name: shopRealName }));
      } catch {
        console.warn('[OAuth] Shopify store name update failed', { shopId: result.shopId });
      }
    }

    /**
     * SYNC DISPATCH (GH-1068 T3-B)
     * ----------------------------
     * The durable integration/sync_dispatch_requested intent has already
     * committed: inside the 0216 reconnect finalizer, or inside the first-install
     * persistence transaction above. The domain-event outbox dispatcher alone
     * publishes it to sync_jobs with broker confirmation. No post-commit step
     * here, including a failure below, can lose or duplicate that intent.
     */

    /**
     * DOMAIN EVENT EMISSION — SYNC REQUESTED (OBSERVABILITY)
     * ------------------------------------------------------
     * Lifecycle visibility only; it does not dispatch sync.
     */
    await withTenant(result.shopId, async trx => {
      /**
       * TENANT CONTEXT (REQUIRED)
       * -------------------------
       * Must be set before domain_events INSERT so the auto_create_domain_event_outbox
       * trigger can pass the outbox RLS policy check (subquery scoped to current_tenant).
       * Without this, the trigger fires as sf_app with tenant=0 → RLS violation.
       */
      const externalEventId = `internal:integration/sync_requested:${result.integration.id}:${Date.now()}`;
      const traceId = `sync:${result.integration.id}:${Date.now()}`;

      const [event] = await trx('domain_events')
        .insert({
          shop_id: result.shopId,
          event_type: 'integration/sync_requested',
          event_payload: {
            integration_id: result.integration.id,
            trace_id: traceId,
          },
          event_time: trx.fn.now(),
          event_version: 1,
          external_event_id: externalEventId,
        })
        .returning(['id']);

      /**
       * OUTBOX OWNERSHIP (DB-ENFORCED)
       * --------------------------------
       * domain_event_outbox row is created automatically
       * via AFTER INSERT trigger on domain_events.
       *
       * Manual inserts are forbidden.
       * Guarantees exactly one outbox row per event.
       */
    });

    /**
     * COMMERCIAL RECONCILIATION — BILL-ENTITLEMENT-01 / P0-B3
     * ------------------------------------------------------
     * A Shopify install/reconnect must not complete merely by stamping
     * billing_provider='shopify'.
     *
     * Production proved the gap: a reviewer tenant sat at scale/active/stripe,
     * a reconnect migrated ownership to Shopify, and tier/status were left
     * untouched — while the live Shopify billing query for that same shop
     * reported NO active subscription (canonically starter/canceled). 23 paid
     * entitlement grants stayed open, and the JWT this callback handed back
     * still carried tier=scale.
     *
     * This block therefore runs BEFORE issueAuthTokens() below, so the session
     * is minted from reconciled commercial state rather than pre-reconnect
     * state, and so a reconciliation failure can still fail the whole callback
     * closed (the outer catch returns 500 and no token is ever issued).
     *
     * ORDERING INSIDE THE TRANSACTION — both steps, one transaction:
     *   1. the deliberate provider takeover. This is the ONLY path allowed to
     *      set allowProviderSwitch, and it must come first because
     *      applyShopifyBillingState's own transition declares
     *      actingProvider:'shopify' with NO switch — on a still-Stripe-owned
     *      tenant the ownership gate would refuse it.
     *   2. authoritative Shopify commercial state, applied through the EXISTING
     *      canonical service. No second Shopify tier mapper, no display-name
     *      authority, no reconciliation logic duplicated here.
     *
     * Sharing one tenant-scoped transaction is what makes this safe: if the
     * live billing fetch or the mapping fails, the takeover rolls back with it
     * rather than leaving a tenant marked Shopify-owned but never reconciled.
     */
    let shopifyBillingState: Awaited<ReturnType<typeof applyShopifyBillingState>> | null = null;

    if (
      oauthContext.installSource === 'app_store' ||
      oauthContext.installSource === 'reconnect'
    ) {
      /**
       * F4 A2 LOCK ORDER: credential rotation -> tenant/uninstall-hold guard -> erasure interlock
       * -> commercial transition lock. The provider observation is taken BEFORE any of them (no
       * remote I/O under lifecycle locks), then revalidated against local authority under the
       * locks; if local commercial state moved meanwhile the attempt rolls back (provider stamp
       * included) and the observation is retaken.
       */
      const MAX_OBSERVATION_ATTEMPTS = 3;
      for (let attempt = 1; shopifyBillingState === null; attempt += 1) {
        const observed = await observeShopifyBilling(result.shopId);
        try {
      shopifyBillingState = await withTenant(result.shopId, async (trx) => {
        await lockShopifyAdminCredentialRotation(trx, result.shopId);
        await lockShopifyUninstallHoldGuard(trx, result.shopId);
        // Erasure interlock: an erasure holds the rotation lock for its duration, so the guards
        // above already wait it out; restoration itself re-reads erasure state under them.
        await lockShopSubscriptionTransition(trx, result.shopId);
        const existing = await trx('shop_subscriptions')
          .where({ shop_id: result.shopId })
          .first('shop_id');

        if (existing) {
          /**
           * BILL-19 / P0-B3: the explicit, merchant-initiated provider
           * migration. A reconnect must never silently reset an App Store
           * merchant's billing_provider away from 'shopify', and an App Store
           * install/reconnect is the deliberate event that makes a tenant
           * Shopify-owned. No ordinary recurring provider event sets this flag.
           *
           * It no-ops when the tenant is already Shopify-owned: the canonical
           * transition service writes no ledger row when no authoritative
           * dimension changes.
           */
          await transitionShopSubscription(
            {
              shopId: result.shopId,
              to: { billingProvider: 'shopify' },
              source: 'shopify_oauth_callback',
              reason: `billing_provider_stamp:${oauthContext.installSource}`,
              actorType: 'shopify',
              actingProvider: 'shopify',
              allowProviderSwitch: true,
            },
            trx
          );
        }

        /**
         * Authoritative Shopify commercial truth. Also covers the shop with no
         * subscription row at all — the canonical service treats a missing row
         * as first-provider creation, which is exactly right for a tenant whose
         * ownership this callback has just established.
         */
        return applyShopifyBillingState(result.shopId, trx, { observed, lifecycleLocked: true });
      });
        } catch (error) {
          if (error instanceof ShopifyBillingObservationStaleError && attempt < MAX_OBSERVATION_ATTEMPTS) continue;
          throw error;
        }
      }
    }

    // 🔒 Security invariants
    if (!oauthContext.userId) {
      throw new Error('OAUTH_INVARIANT_VIOLATION: missing userId');
    }

    if (platform === 'shopify' && !oauthContext.shopDomain) {
      throw new Error('OAUTH_INVARIANT_VIOLATION: missing shop domain');
    }

    try {
      await registerWebhooksForShop(result.shopId, { trigger: 'oauth' });
    } catch (webhookErr) {
      // Retain only known credential-state messages; unexpected errors may carry secrets.
      const message = webhookErr instanceof Error &&
        /^SHOPIFY_CREDENTIAL_(REFRESH_IN_PROGRESS|RETRYABLE|PROVIDER_REJECTED|REAUTH_REQUIRED)$/.test(webhookErr.message)
        ? webhookErr.message
        : 'Shopify post-OAuth webhook registration failed';
      console.warn('[SHOPIFY_POST_OAUTH_WEBHOOK_REGISTRATION_FAILED_NON_FATAL]', {
        shopId: result.shopId,
        error: message,
      });
    }

    console.info('[OAuth] Integration created successfully', {
      integrationId: result.integration.id,
      shopId: result.shopId,
    });

    audit({
      level: 'INFO',
      event: 'oauth_completed',
      userId: oauthContext.userId,
      shopId: result.shopId,
      metadata: {
        platform,
        integrationId: result.integration.id,
      },
    });

    // SF-L2-SHOPIFY-LAUNCH-IDENTITY-001: the offline grant proves the shop
    // authorized the app, not who is at the keyboard. It never issues a
    // session. App Store entry continues to the online per-user grant; an
    // authenticated reconnect returns to the caller's existing session.
    if (oauthContext.installSource === 'app_store') {
      const authorizationUrl = await issueShopifyOnlineAuthorization(res, oauthContext.shopDomain!, 'online_install');
      return res.redirect(authorizationUrl);
    }
    return res.redirect(`${process.env.FRONTEND_URL}/?connect=success`);
  } catch (err) {
    if (reconnect && !reconnectFinalized) {
      // Issuance already happened. Cleanup must never restore predecessor ACTIVE.
      try {
        await settleShopifyAdminCredentialReconnect({ ...reconnect, outcome: { kind: 'POSSIBLY_ISSUED' } });
      } catch (cleanupError) {
        console.error('[OAuth] Reconnect cleanup failed', { message: 'Shopify reconnect cleanup failed' });
      }
    }
    console.error('[OAuth] Integration persistence failed', { message: 'Shopify integration persistence failed' });
    return shopifyRecoveryResponse(req, res, 'outcome_unconfirmed', recoveryFlow, 500, { error: 'Failed to finalize integration' });
  }
}

/**
 * GET /api/v1/integrations/shopify/install
 *
 * Unauthenticated App Store install entry point.
 * Shopify hits this URL (set as App URL in Partner Dashboard) when a merchant
 * installs from the App Store listing.
 *
 * Flow:
 *   1. Validate Shopify HMAC + timestamp (replay protection)
 *   2. Resolve or create shop + owner user
 *      - Serialize by canonical shop domain before resolving ownership
 *      - Reinstall: find existing owner via shopify_app_installations
 *      - Pending install: validate and reuse the original ghost owner
 *      - New install: create ghost shop + user, then set tenant context
 *   3. Seed integration_oauth_states with install_source: 'app_store'
 *   4. Redirect directly to Shopify OAuth (no frontend step)
 *
 * HARD RULES:
 *   - No auth middleware on this route
 *   - HMAC validation is mandatory — reject any unsigned request
 *   - Ghost user email is @lasyncro.internal and is password-login-disabled
 *   - billing_provider: 'shopify' is stamped at birth on new installs
 * 
 * OAUTH-SCOPES-01 / SHOPIFY-LOCATION-SCOPE-01 (2026-08-13)
 * ---------------------------------------------------------
 * App Store install and authenticated reconnect both consume
 * SHOPIFY_REQUIRED_SCOPE_STRING from shopifyScopes.ts.
 *
 * Do not introduce an independently maintained scope list here.
 * shopify.app.toml must represent the same required capability contract.
 *
 * The OAuth callback persists Shopify's normalized effective grant set rather
 * than a hard-coded requested-scope approximation. `read_locations` is a core
 * capability required for human-readable Shopify Location metadata used by
 * warehouse-location mapping.
 */
export const handleShopifyInstall = async (req: Request, res: Response) => {
  const query = req.query as Record<string, string>;
  const { shop, hmac, timestamp } = query;

  if (!shop || !hmac || !timestamp) {
    return res.status(400).send('Missing required install parameters');
  }

  const secret = process.env.SHOPIFY_API_SECRET;
  if (!secret) {
    console.error('[shopify-install] SHOPIFY_API_SECRET not set');
    return shopifyRecoveryResponse(
      req, res, 'configuration_unavailable', 'install',
      500, 'Server configuration error',
    );
  }

  // HMAC validation — exclude hmac param, sort remaining, digest with app secret
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(query)) {
    if (k !== 'hmac') params[k] = v;
  }
  const message = Object.keys(params)
    .sort()
    .map(k => `${k}=${params[k]}`)
    .join('&');

  const expectedHmac = crypto
    .createHmac('sha256', secret)
    .update(message)
    .digest('hex');

  let hmacValid = false;
  try {
    hmacValid = crypto.timingSafeEqual(
      Buffer.from(hmac),
      Buffer.from(expectedHmac)
    );
  } catch {
    hmacValid = false;
  }

  if (!hmacValid) {
    audit({ level: 'SECURITY', event: 'shopify_install_hmac_invalid', metadata: { shop } });
    return res.status(401).send('Invalid request signature');
  }

  // Replay protection — 5-minute timestamp window
  const ts = parseInt(timestamp, 10);
  if (isNaN(ts) || Math.abs(Date.now() / 1000 - ts) > 300) {
    return shopifyRecoveryResponse(
      req, res, 'installation_expired', 'install',
      401, 'Request timestamp expired',
    );
  }

  const shopifyApiKey = process.env.SHOPIFY_API_KEY;
  if (!shopifyApiKey) {
    return shopifyRecoveryResponse(
      req, res, 'configuration_unavailable', 'install',
      500, 'Server configuration error',
    );
  }

  const shopDomain = normalizeShopDomain(shop.toLowerCase());
  const ghostEmail = `shopify-install+${shopDomain}@lasyncro.internal`;
  let userId: number;
  // SF-L2-SHOPIFY-LAUNCH-IDENTITY-001: an Admin launch on an installation with
  // a locally active installation needs only the online identity grant.
  let onlineLaunch = false;
  let erasureOutstanding = false;

  try {
    userId = await systemTransaction(async (trx) => {
      // A waiter must see the preceding install's commit after acquiring the
      // lock. All ownership lookups and provisioning use this same transaction.
      await trx.raw('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?), hashtext(?))', [
        'shopify_app_store_install', shopDomain,
      ]);

      // Completed installation takes precedence, including uninstalled shops
      // and owners whose ghost profile has already been backfilled.
      const reinstallLookup = await trx.raw(
        'SELECT shop_id FROM public.resolve_shopify_reinstall_shop(?)',
        [shopDomain]
      );
      const existing = reinstallLookup.rows?.[0];

      if (existing) {
        const shopId = Number(existing.shop_id);
        await setTenantContext(trx, shopId);

        if (await hasOutstandingShopErasure(trx, shopId, shopDomain)) {
          erasureOutstanding = true;
          return 0; // Nothing is provisioned and no OAuth state is issued.
        }

        // F1 S1: an erased shop has no owner to resume. Bind the grant to an inert
        // placeholder; ownership is created only after founder verification.
        if (await isPostErasureUnclaimed(trx, shopId)) {
          const placeholderId = await ensurePlaceholderUser(trx, shopId, shopDomain);
          const active = await trx('shopify_app_installations')
            .where({ shop_id: shopId, shop_domain: shopDomain })
            .whereNull('uninstalled_at')
            .first('id');
          if (active) {
            // The offline grant already completed: repair S3 and continue to identity.
            await ensurePostErasureBaseline(trx, { shopId, shopDomain });
            onlineLaunch = true;
          }
          return placeholderId;
        }

        const owners = await trx('shop_memberships')
          .where({ shop_id: shopId, role: 'owner' })
          .select('user_id')
          .limit(2);

        if (owners.length !== 1) {
          throw new Error('SHOPIFY_INSTALL_OWNER_AMBIGUOUS');
        }

        await trx('shop_wms_settings')
          // GH-1145-A1: reinstall of an EXISTING shop. onConflict().ignore()
          // never overwrites its bootstrap_model; this value only lands if the
          // row was never provisioned, and an existing shop is classified
          // like every other pre-migration tenant.
          .insert({ shop_id: shopId, bootstrap_model: 'legacy_opening_balance_v1' })
          .onConflict('shop_id')
          .ignore();

        const activeInstallation = await trx('shopify_app_installations as i')
          .where({ 'i.shop_id': shopId, 'i.shop_domain': shopDomain })
          .whereNull('i.uninstalled_at')
          .first('i.id');
        onlineLaunch = !!activeInstallation;

        console.info('[shopify-install] Reinstall detected', {
          shopDomain,
          shopId,
          userId: owners[0].user_id,
          onlineLaunch,
        });
        return Number(owners[0].user_id);
      }

      // Use the existing pre-tenant SECURITY DEFINER facility on the locked
      // connection. Project only identity fields; never return its password hash.
      const pendingLookup = await trx.raw(`
        SELECT candidate.value->>'id' AS user_id,
               candidate.value->>'shop_id' AS shop_id,
               candidate.value->>'email' AS email,
               candidate.value->>'entry_channel' AS entry_channel
        FROM (SELECT public.resolve_auth_user_by_email(?) AS value) AS candidate
        WHERE candidate.value IS NOT NULL
      `, [ghostEmail]);
      const pending = pendingLookup.rows?.[0];

      if (pending) {
        const shopId = Number(pending.shop_id);
        const pendingUserId = Number(pending.user_id);
        if (!Number.isInteger(shopId) || shopId <= 0
          || !Number.isInteger(pendingUserId) || pendingUserId <= 0
          || pending.email !== ghostEmail
          || pending.entry_channel !== 'shopify_app_store') {
          throw new Error('SHOPIFY_INSTALL_PENDING_IDENTITY_INVALID');
        }

        await setTenantContext(trx, shopId);
        // The signed domain's deterministic email is only a discovery key.
        // Recovery also requires the tenant root, matching App Store user,
        // and an unambiguous owner membership under tenant RLS.
        const owner = await trx('users as u')
          .join('shops as s', 's.id', 'u.shop_id')
          .where({
            'u.id': pendingUserId,
            'u.shop_id': shopId,
            'u.email': ghostEmail,
            'u.entry_channel': 'shopify_app_store',
          })
          .first('u.id');
        const owners = await trx('shop_memberships')
          .where({ shop_id: shopId, role: 'owner' })
          .select('user_id')
          .limit(2);
        const installation = await trx('shopify_app_installations')
          .where({ shop_id: shopId })
          .first('id');

        if (!owner || owners.length !== 1
          || Number(owners[0].user_id) !== pendingUserId || installation) {
          throw new Error('SHOPIFY_INSTALL_PENDING_OWNERSHIP_CONFLICT');
        }

        // Recovery is read-only: retain the original provisioning and profile.
        return pendingUserId;
      }

      // New install — create the tenant root, then adopt it on the same
      // restricted transaction before any tenant-owned write.
       const shopId = await createTenantShop(trx, shopDomain);
       await setTenantContext(trx, shopId);

       const rootLocationCode = `WH-${shopId}-ROOT`;

       const [warehouse] = await trx('warehouses')
         .insert({
           shop_id: shopId,
           name: 'Main warehouse',
           root_location_code: rootLocationCode,
           is_default: true,
           active: true,
         })
         .returning(['warehouse_id']);

       if (!warehouse?.warehouse_id) {
         throw new Error('WAREHOUSE_BOOTSTRAP_FAILED');
       }

       await trx('warehouse_locations').insert({
         shop_id: shopId,
         warehouse_id: warehouse.warehouse_id,
         location_code: rootLocationCode,
         type: 'warehouse',
         parent_location_code: null,
         active: true,
       });

       console.info('[shopify-install] Warehouse bootstrapped', {
         shopDomain,
         shopId,
         warehouseId: warehouse.warehouse_id,
         rootLocationCode,
       });

        // ISSUE-12: shop_wms_settings was never provisioned at install time —
        // every shop hit "No WMS settings found" on first batch release.
        // All columns except shop_id have NOT NULL defaults (confirmed via
        // information_schema), so this minimal insert is safe.
        // GH-1145-A1: bootstrap_model has no default (migration 0193) — a
        // genuinely new install is reconcile_opening_expectation_v2.
        await trx('shop_wms_settings')
          .insert({ shop_id: shopId, bootstrap_model: 'reconcile_opening_expectation_v2' })
          .onConflict('shop_id')
          .ignore();

        // Ghost user — password-login-disabled via random irreversible hash
        const ghostPasswordHash = await bcrypt.hash(
          crypto.randomBytes(32).toString('hex'),
          10
        );

        const [ghostUser] = await trx('users')
          .insert({
            shop_id: shopId,
            email: ghostEmail,
            password_hash: ghostPasswordHash,
            first_name: '',
            last_name: '',
            entry_channel: 'shopify_app_store',
          })
          .returning('*');

        await trx('shop_memberships').insert({
          shop_id: shopId,
          user_id: ghostUser.id,
          role: 'owner',
        });

        const { LifecycleProjectionService } = await import(
          '../../services/lifecycle-projection.service.js'
        );
        await LifecycleProjectionService.projectForMembership(
          { shopId, userId: ghostUser.id },
          trx
        );

        // billing_provider: 'shopify' stamped at birth — never routes to Stripe
        //
        // GH-1132 — a genuinely fresh Shopify App Store install automatically
        // receives an app-granted 14-day Growth onboarding trial. This is NOT
        // a fabricated Shopify subscription: billing_provider is still
        // 'shopify' (never Stripe), but the tier/status/trial window are
        // granted locally, independent of whether the merchant has purchased
        // a real Shopify App Pricing plan yet. If a real plan becomes active
        // during the trial, applyShopifyBillingState supersedes it and clears
        // trial_ends_at (see applyShopifyBillingState.service.ts).
        //
        // BILL-ENTITLEMENT-01: creation establishes all three entitlement-
        // authoritative dimensions, so it routes through the canonical
        // transition service and is recorded as a creation transition with
        // NULL from_* values.
        await transitionShopSubscription(
          {
            shopId,
            to: { tier: 'growth', status: 'trialing', billingProvider: 'shopify' },
            fields: {
              billing_interval: 'monthly',
              billing_currency: 'USD',
              trial_ends_at: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
            },
            source: 'shopify_app_store_install',
            reason: 'app_store_install_growth_trial',
            actorType: 'shopify',
            // P0-B3: creation — the shop has no prior row, so this is
            // first-provider initialization, never a switch.
            actingProvider: 'shopify',
          },
          trx
        );

        await trx('shop_usage_metrics').insert({
          shop_id: shopId,
          tier_at_period_start: 'growth',
          period_starts_at: new Date(),
          period_ends_at: null,
        });

        await trx('shop_operational_settings')
          .insert({
            shop_id: shopId,
            fulfillment_sla_hours: 24,
            monthly_overhead_amount: 0,
            starting_cash_balance: 0,
          })
          .onConflict('shop_id')
          .ignore();

        // GH-1132 — seed canonical Growth entitlements to match the Growth
        // trial granted above, not Starter.
        const moduleRows = [...modulesForTier('growth')].map((moduleKey) => ({
          shop_id: shopId,
          module_key: moduleKey,
          flag_key: null as string | null,
          source: 'shopify_app_store_install:growth',
        }));
        const flagRows = [...flagsForTier('growth')].map((flagKey) => ({
          shop_id: shopId,
          module_key: flagKey.split('.')[0],
          flag_key: flagKey,
          source: 'shopify_app_store_install:growth',
        }));
        await EntitlementsService.applyFromCommercialGrant(trx, [...moduleRows, ...flagRows]);

        console.info('[shopify-install] Ghost shop + user created', {
          shopId,
          userId: ghostUser.id,
          shopDomain,
        });

      return Number(ghostUser.id);
    });
  } catch {
    // Database errors may include failed-row data; do not log credential material.
    console.error('[shopify-install] Failed to resolve/create user', { shopDomain });
    return shopifyRecoveryResponse(
      req, res, 'connection_failed', 'install',
      500, 'Installation error — please try again',
    );
  }

  if (erasureOutstanding) return shopifyErasureHoldResponse(req, res, 'install');

  if (onlineLaunch) {
    try {
      const authorizationUrl = await issueShopifyOnlineAuthorization(res, shopDomain, 'online_launch');
      audit({ level: 'INFO', event: 'shopify_launch_initiated', metadata: { shopDomain } });
      return res.redirect(authorizationUrl);
    } catch {
      console.error('[shopify-install] Failed to seed online launch state', { shopDomain });
      return shopifyRecoveryResponse(
      req, res, 'connection_failed', 'install',
      500, 'Installation error — please try again',
    );
    }
  }

  // Seed OAuth state with install_source: 'app_store'
  const state = crypto.randomBytes(16).toString('hex');
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

  try {
    await systemQuery(
      db('integration_oauth_states')
        .where('expires_at', '<', new Date())
        .andWhere({ user_id: userId, platform: 'shopify' })
        .delete()
    );

    await systemQuery(
      db('integration_oauth_states').insert({
        user_id: userId,
        platform: 'shopify',
        state,
        shop_domain: shopDomain,
        install_source: 'app_store',
        expires_at: expiresAt,
      })
    );
  } catch {
    console.error('[shopify-install] Failed to seed OAuth state', { shopDomain, userId });
    return shopifyRecoveryResponse(
      req, res, 'connection_failed', 'install',
      500, 'Installation error — please try again',
    );
  }

  // Redirect directly to Shopify OAuth — no frontend step for App Store installs

  const redirectUri = `${process.env.API_URL}/api/v1/integrations/oauth/callback/shopify`;

  const authorizationUrl =
    `https://${shopDomain}/admin/oauth/authorize` +
    `?client_id=${shopifyApiKey}` +
    `&scope=${encodeURIComponent(SHOPIFY_REQUIRED_SCOPE_STRING)}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&state=${state}`;

  audit({
    level: 'INFO',
    event: 'shopify_install_initiated',
    userId,
    metadata: { shopDomain, install_source: 'app_store' },
  });

  return res.redirect(authorizationUrl);
};

/**
 * Endpoint for the "Pizza Tracker"
 * Fetches the current sync status for the user's Shopify integration.
 */
export const getSyncStatus = async (req: Request, res: Response) => {
  try {
    const { userId } = requireAuthStrict(req);

    let shopId: number;
    try {
      ({ shopId } = await requireShopContextForUser(userId));
    } catch {
      return res.status(200).json({
        integrationId: null,
        status: 'NOT_FOUND',
        connectionState: 'NOT_INSTALLED',
        shopDomain: null,
        recoveryRequestOutstanding: null,
        lastSyncedAt: null,
        progress: { current: 0, total: 0, percentage: 0 },
        lastError: null,
      });
    }

    // GH-1101 is the sole connection authority. Read it independently of the
    // historical integration row so installation-only tenants remain visible.
    const connection = await readShopifyConnection(shopId);

    // Find the primary Shopify integration for this shop
    // In the future, we might support multiple, but for MVP, we take the first.
    const integration = await withTenant(shopId, (trx) =>
      trx('integrations')
        .where({ shop_id: shopId, platform: 'shopify' })
        .first(
          'id',
          'platform_shop_name',
          'sync_status',
          'sync_progress_current',
          'sync_progress_total',
          'sync_last_error',
          'updated_at'
        )
    );

    if (!integration) {
      return res.status(200).json({
        integrationId: null,
        status: 'NOT_FOUND',
        ...(connection.state === 'UNINSTALLED' && { connectionStatus: 'UNINSTALLED' }),
        connectionState: connection.state,
        shopDomain: connection.shopDomain,
        recoveryRequestOutstanding: false,
        lastSyncedAt: null,
        progress: { current: 0, total: 0, percentage: 0 },
        lastError: null,
      });
    }

    // GH-1101: precise canonical connection (pure read) and freshness from the
    // latest authoritative integration-scoped completion fact. No fact → null;
    // integrations.updated_at is never a sync time.
    const lastCompletion = await withTenant(shopId, (trx) =>
      trx('domain_events')
        .where({ shop_id: shopId, event_type: 'integration/sync_completed' })
        .whereRaw("event_payload->>'integration_id' = ?", [String(integration.id)])
        .max('event_time as last_synced_at')
        .first());

    let recoveryRequestOutstanding: boolean | null = null;
    try {
      recoveryRequestOutstanding = await readShopifyRecoveryRequestOutstanding({
        shopId,
        integrationId: Number(integration.id),
        status: integration.sync_status,
      });
    } catch (error) {
      console.error('[integration.controller] Recovery request state unavailable', {
        shopId,
        integrationId: integration.id,
        message: error instanceof Error ? error.message : 'unknown',
      });
    }

    // Calculate percentage
    let percentage = 0;
    if (integration.sync_progress_total > 0) {
      percentage = Math.round(
        (integration.sync_progress_current / integration.sync_progress_total) * 100
      );
    } else if (integration.sync_status === 'COMPLETED') {
      percentage = 100;
    }

    // Fetch real entity counts for sync animation counters.
    // These are cheap COUNT queries — no joins, PK-indexed by shop_id.
    const [orderCount, variantCount, customerCount, productCount, recentProducts] =
      await withTenant(shopId, (trx) => Promise.all([
        trx('orders').where({ shop_id: shopId }).count('* as count').first(),
        trx('variants').where({ shop_id: shopId }).count('* as count').first(),
        trx('customers').where({ shop_id: shopId }).count('* as count').first(),
        trx('products').where({ shop_id: shopId }).count('* as count').first(),
        // Deduplicate products updated by both products/create and products/update.
        trx('products')
          .where({ shop_id: shopId })
          .select('title', 'status', 'updated_at')
          .orderBy('updated_at', 'desc')
          .limit(10)
          .then((rows) => {
            const seen = new Set<string>();
            return rows
              .filter((r) => {
                if (seen.has(r.title)) return false;
                seen.add(r.title);
                return true;
              })
              .slice(0, 5);
          }),
      ]));
    res.json({
      integrationId: integration.id,
      status: integration.sync_status,
      ...(connection.state === 'UNINSTALLED' && { connectionStatus: 'UNINSTALLED' }),
      connectionState: connection.state,
      shopDomain: connection.shopDomain,
      recoveryRequestOutstanding,
      lastSyncedAt: lastCompletion?.last_synced_at ?? null,
      progress: {
        current: integration.sync_progress_current,
        total: integration.sync_progress_total,
        percentage,
      },
      counts: {
        orders:    Number((orderCount as any)?.count ?? 0),
        variants:  Number((variantCount as any)?.count ?? 0),
        customers: Number((customerCount as any)?.count ?? 0),
        products:  Number((productCount as any)?.count ?? 0),
      },
      recentProducts,
      lastError: integration.sync_last_error,
    });
  } catch (error) {
    console.error('[integration.controller] Error in getSyncStatus:', error);
    res.status(500).json({ error: 'Failed to fetch sync status.' });
  }
};

/**
 * Endpoint for the "Pre-flight Check"
 * Checks if all necessary services (DB, Queue, Env) are ready.
 */
export const preFlightCheck = async (req: Request, res: Response) => {
  const issues: string[] = [];
  let dbReady = false;
  let queueReady = false;

  // 1. Check DB Connection
  try {
    await systemQuery(db.raw('SELECT 1'));
    dbReady = true;
  } catch (error) {
    console.error('[preFlightCheck] DB connection failed:', (error as Error).message);
    issues.push('Database connection error.');
  }

  // 2. Check Queue Connection
  if (!connection) {
    console.warn('RabbitMQ connection not initialized; skipping queue operations');
    queueReady = false;
  } else {
    queueReady = typeof connection.isConnected === 'function' ? connection.isConnected() : false;
  }

  // 3. Check ENV Vars
  if (!process.env.SHOPIFY_API_KEY || !process.env.SHOPIFY_API_SECRET) {
    issues.push('Server configuration incomplete.');
  }

  const isReady = dbReady && queueReady && issues.length === 0;

  if (isReady) {
    return res.status(200).json({ ready: true, issues: [] });
  } else {
    // 503 Service Unavailable is the correct status code for a temporary failure
    return res.status(503).json({ ready: false, issues });
  }
};

/** Positive safe integer from a route/body identifier, else undefined. */
export function parsePositiveIntegrationId(raw: unknown): number | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

/**
 * GH-1101 — durable manual recovery response, shared by POST /sync/:id and the
 * legacy POST /manual-initial-sync alias. Never runs sync inline and never
 * exposes internal errors.
 */
export async function respondWithManualRecovery(
  res: Response,
  shopId: number,
  integrationId: number,
) {
  try {
    const result = await requestShopifyManualRecovery({ shopId, integrationId });
    if (result.kind === 'ACCEPTED') {
      return res.status(202).json({
        status: 'SYNC_RECOVERY_REQUESTED',
        shopId,
        integrationId,
        intentDomainEventId: result.intentDomainEventId,
      });
    }
    return res.status(result.code === 'INTEGRATION_NOT_FOUND' ? 404 : 409).json({
      error: result.code,
      integrationId,
    });
  } catch (error) {
    console.error('[integration.controller] Manual recovery request failed', {
      shopId,
      integrationId,
      message: error instanceof Error ? error.message : 'unknown',
    });
    return res.status(500).json({ error: 'Failed to request sync.' });
  }
}

export const triggerManualSync = async (req: Request, res: Response) => {
  try {
    const { userId, shopId: authenticatedShopId } = requireAuthStrict(req);

    let shopId: number;
    try {
      ({ shopId } = await requireShopContextForUser(userId));
    } catch {
      return res.status(403).json({ error: 'User shop not found.' });
    }

    if (shopId !== authenticatedShopId) {
      return res.status(403).json({ error: 'Shop context mismatch.' });
    }

    const integrationId = parsePositiveIntegrationId(req.params.integrationId);
    if (integrationId === undefined) {
      return res.status(400).json({ error: 'INVALID_INTEGRATION_ID' });
    }

    // GH-1101: a durable recovery request, never an inert event or inline sync.
    return respondWithManualRecovery(res, shopId, integrationId);
  } catch (error) {
    console.error('[integration.controller] Error triggering manual sync:', error);
    return res.status(500).json({ error: 'Failed to trigger sync.' });
  }
};

/**
 * POST /api/v1/integrations/sync-notify
 * --------------------------------------
 * Merchant requests email notification when sync completes.
 * - Custom email → saves to sync_notify_email + sends acknowledgement
 * - No custom email → registered email used for completion only (no acknowledgement)
 */
export const requestSyncNotification = async (req: Request, res: Response) => {
  try {
    const { userId } = requireAuthStrict(req);
    const { notifyEmail } = req.body as { notifyEmail?: string };
    const customEmail = notifyEmail?.trim() || null;

    const { shopId } = await requireShopContextForUser(userId);
    const user = await withTenant(shopId, (trx) =>
      trx('users')
        .where({ id: userId, shop_id: shopId })
        .first('email', 'first_name')
    );

    if (!user?.email) {
      return res.status(400).json({ error: 'User email not found' });
    }

    if (customEmail) {
      // Store for FT0 completion handler
      await withTenant(shopId, (trx) =>
        trx('integrations')
          .where({ shop_id: shopId })
          .update({ sync_notify_email: customEmail })
      );

      // Send acknowledgement to custom email immediately
      const { sendSyncAcknowledgementEmail } = await import(
        '../../services/email/email.service.js'
      );
      sendSyncAcknowledgementEmail({
        toEmail: customEmail,
        firstName: user.first_name ?? '',
      }).catch((err) => {
        console.error('[SYNC_NOTIFY] acknowledgement email failed', { userId, err });
      });
    }

    console.info('[SYNC_NOTIFY] queued', { userId, customEmail: customEmail ?? 'registered' });
    return res.status(200).json({ ok: true });

  } catch (err) {
    console.error('[SYNC_NOTIFY] failed', err);
    return res.status(500).json({ error: 'Failed to queue notification' });
  }
};

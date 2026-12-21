import bcrypt from 'bcrypt';
import crypto from 'crypto';
import type { Knex } from 'knex';
import { setTenantContext, systemTransaction } from '@lasyncro/backend-core/db.js';
import { EntitlementsService } from '@lasyncro/backend-core/services/entitlements.service.js';
import { modulesForTier, flagsForTier } from '@lasyncro/commercial-policy';
import { transitionShopSubscription } from '../billing/subscriptionTransition.service.js';

/**
 * SF-L2-CONNECTION-PRIVACY-UX-001 F1 — reinstall after shop erasure.
 *
 * Erasure removes every membership and sole-shop user but keeps the shop,
 * installation, credential and integration rows. A fresh workspace is rebuilt in
 * stages, each idempotent; no incomplete stage grants any authority:
 *   S1 an inert placeholder user (no membership), only to bind the OAuth state;
 *   S2 the existing reconnect finalizer, which starts a new installation period;
 *   S3 the non-personal baseline, one transaction;
 *   S4 owner membership + founder binding, only after founder verification.
 * Nothing erased is read back, and no trial is granted (L2.9).
 *
 * Callers pass a transaction already bound to the shop's tenant.
 */

export const shopifyGhostEmail = (shopDomain: string) => `shopify-install+${shopDomain}@lasyncro.internal`;
export const isShopifyGhostEmail = (email: unknown): boolean =>
  typeof email === 'string' && /^shopify-install\+.+@lasyncro\.internal$/i.test(email.trim());

const flags = async (trx: Knex.Transaction, shopId: number) => {
  const result = await trx.raw(`
    SELECT EXISTS (SELECT 1 FROM shopify_privacy_shop_erasures WHERE shop_id = :shopId) AS erased,
           EXISTS (SELECT 1 FROM shop_memberships WHERE shop_id = :shopId) AS has_members,
           EXISTS (SELECT 1 FROM warehouses WHERE shop_id = :shopId AND is_default)
             AND EXISTS (SELECT 1 FROM shop_wms_settings WHERE shop_id = :shopId) AS has_baseline
  `, { shopId });
  return result.rows?.[0] as { erased: boolean; has_members: boolean; has_baseline: boolean } | undefined;
};

/** Erased, and nobody (not even a revoked member) has been attached since. */
export async function isPostErasureUnclaimed(trx: Knex.Transaction, shopId: number): Promise<boolean> {
  const state = await flags(trx, shopId);
  return state?.erased === true && state.has_members === false;
}

/** True only for an erased shop whose baseline has not been rebuilt yet. */
export async function isPostErasureBaselinePending(trx: Knex.Transaction, shopId: number): Promise<boolean> {
  const state = await flags(trx, shopId);
  return state?.erased === true && state.has_baseline === false;
}

/** S1: create or reuse the inert placeholder. Fails closed on any other account at that address. */
export async function ensurePlaceholderUser(
  trx: Knex.Transaction, shopId: number, shopDomain: string,
): Promise<number> {
  const email = shopifyGhostEmail(shopDomain);
  const existing = await trx('users').where({ shop_id: shopId, email })
    .first('id', 'shopify_exclusive_provenance');
  if (existing) {
    if (existing.shopify_exclusive_provenance !== true) throw new Error('SHOPIFY_PLACEHOLDER_PROVENANCE_INVALID');
    return Number(existing.id);
  }
  // A collision with an account retained in another tenant fails on the unique email.
  const [user] = await trx('users')
    .insert({
      shop_id: shopId,
      email,
      password_hash: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10),
      first_name: '',
      last_name: '',
      entry_channel: 'shopify_app_store',
    })
    .returning('id');
  return Number(user.id);
}

/**
 * The offline callback's shop for a membershipless state user. Returns null unless
 * the state user is exactly the placeholder of the erased shop named by the state.
 */
export async function resolvePlaceholderShop(userId: number, shopDomain: string): Promise<number | null> {
  return systemTransaction(async trx => {
    const lookup = await trx.raw('SELECT shop_id FROM public.resolve_shopify_reinstall_shop(?)', [shopDomain]);
    const shopId = Number(lookup.rows?.[0]?.shop_id);
    if (!Number.isSafeInteger(shopId) || shopId <= 0) return null;
    await setTenantContext(trx, shopId);
    const user = await trx('users')
      .where({ id: userId, shop_id: shopId, email: shopifyGhostEmail(shopDomain),
        shopify_exclusive_provenance: true })
      .first('id');
    return user && await isPostErasureUnclaimed(trx, shopId) ? shopId : null;
  });
}

/**
 * S3: rebuild the non-personal baseline. Atomic with the caller's transaction,
 * which must hold the per-domain install lock. Requires an active installation,
 * so the erased-period write fences have already been lifted by a new period.
 */
export async function ensurePostErasureBaseline(
  trx: Knex.Transaction,
  input: { shopId: number; shopDomain: string; timezone?: string | null },
): Promise<void> {
  const { shopId, shopDomain, timezone } = input;
  // Self-enforced eligibility: only an erased shop that nobody has been attached to since.
  const state = await flags(trx, shopId);
  if (state?.erased !== true || state.has_members) throw new Error('POST_ERASURE_BASELINE_NOT_ELIGIBLE');
  if (state.has_baseline) return;
  const installation = await trx('shopify_app_installations')
    .where({ shop_id: shopId, shop_domain: shopDomain }).whereNull('uninstalled_at').first('id');
  if (!installation) throw new Error('SHOPIFY_REPROVISION_REQUIRES_ACTIVE_INSTALLATION');

  // This bootstrap creates the one initial warehouse and nothing else. Any warehouse or
  // location already present is partial or foreign state: fail closed rather than add a
  // second warehouse beyond the starter location limit (the starter plan allows one location).
  const existing = async (table: 'warehouses' | 'warehouse_locations') =>
    Number((await trx(table).where({ shop_id: shopId }).count({ n: '*' }).first())?.n ?? 0);
  const warehouseCount = await existing('warehouses');
  const locationCount = await existing('warehouse_locations');
  if (warehouseCount > 0 || locationCount > 0) throw new Error('POST_ERASURE_BASELINE_INCONSISTENT');

  // Retained shop row: drop the previous merchant's presentation choices.
  await trx('shops').where({ id: shopId }).update({
    name: shopDomain,
    timezone_source: 'shopify',
    timezone: timezone ?? trx.raw('DEFAULT'),
  });

  const rootLocationCode = `WH-${shopId}-ROOT`;
  const [warehouse] = await trx('warehouses')
    .insert({ shop_id: shopId, name: 'Main warehouse', root_location_code: rootLocationCode,
      is_default: true, active: true })
    .returning(['warehouse_id']);
  if (!warehouse?.warehouse_id) throw new Error('WAREHOUSE_BOOTSTRAP_FAILED');
  await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: warehouse.warehouse_id,
    location_code: rootLocationCode, type: 'warehouse', parent_location_code: null, active: true });
  await trx('shop_wms_settings')
    .insert({ shop_id: shopId, bootstrap_model: 'reconcile_opening_expectation_v2' })
    .onConflict('shop_id').ignore();
  await trx('shop_operational_settings')
    .insert({ shop_id: shopId, fulfillment_sla_hours: 24, monthly_overhead_amount: 0, starting_cash_balance: 0 })
    .onConflict('shop_id').ignore();

  // No trial. Billing reconciliation later applies whatever Shopify actually reports.
  if (!await trx('shop_subscriptions').where({ shop_id: shopId }).first('shop_id')) {
    await transitionShopSubscription({
      shopId,
      to: { tier: 'starter', status: 'canceled', billingProvider: 'shopify' },
      fields: { billing_interval: 'monthly', billing_currency: 'USD' },
      source: 'shopify_post_erasure_reinstall',
      reason: 'post_erasure_reinstall_without_trial',
      actorType: 'shopify',
      actingProvider: 'shopify',
    }, trx);
  }
  await trx('shop_usage_metrics').insert({ shop_id: shopId, tier_at_period_start: 'starter',
    period_starts_at: new Date(), period_ends_at: null });
  const source = 'shopify_post_erasure_reinstall:starter';
  await EntitlementsService.applyFromCommercialGrant(trx, [
    ...[...modulesForTier('starter')].map(key => ({ shop_id: shopId, module_key: key, flag_key: null, source })),
    ...[...flagsForTier('starter')].map(key => ({ shop_id: shopId, module_key: key.split('.')[0], flag_key: key, source })),
  ]);
}

/** S3 after the offline grant, serialized with install provisioning. */
export async function runPostErasureBaseline(
  input: { shopId: number; shopDomain: string; timezone?: string | null },
): Promise<void> {
  await systemTransaction(async trx => {
    await trx.raw('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?), hashtext(?))',
      ['shopify_app_store_install', input.shopDomain]);
    await setTenantContext(trx, input.shopId);
    if (await isPostErasureUnclaimed(trx, input.shopId)) await ensurePostErasureBaseline(trx, input);
  });
}

/**
 * S4: owner membership for a founder the caller has ALREADY verified. The caller
 * binds the founder identity in the same transaction.
 */
export async function claimPostErasureOwnership(
  trx: Knex.Transaction, shopId: number, shopDomain: string,
): Promise<void> {
  if (!await isPostErasureUnclaimed(trx, shopId)) return;
  await ensurePostErasureBaseline(trx, { shopId, shopDomain });
  const userId = await ensurePlaceholderUser(trx, shopId, shopDomain);
  await trx('shop_memberships').insert({ shop_id: shopId, user_id: userId, role: 'owner' });
  const { LifecycleProjectionService } = await import('../lifecycle-projection.service.js');
  await LifecycleProjectionService.projectForMembership({ shopId, userId }, trx);
}

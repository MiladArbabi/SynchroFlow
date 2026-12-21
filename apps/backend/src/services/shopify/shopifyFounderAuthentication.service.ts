import axios from 'axios';
import type { Knex } from 'knex';
import { setTenantContext, systemTransaction } from '@lasyncro/backend-core/db.js';
import { ShopifyOAuthAcquisitionError } from './shopifyOAuthAcquisition.service.js';
import { claimPostErasureOwnership } from './shopifyPostErasureReinstall.service.js';

/**
 * SF-L2-SHOPIFY-LAUNCH-IDENTITY-001 — online founder authentication.
 *
 * The online (per-user) grant proves WHO authorized a Shopify launch. It never
 * replaces, refreshes or touches the shop's offline background credential.
 * The online access token is discarded here; only the verified identity and
 * its validity window leave this module. The only account or membership this
 * creates is the owner of an erased shop, for an already verified founder (F1).
 */

export interface ShopifyAssociatedUser {
  id: number;
  accountOwner: boolean;
  collaborator: boolean;
  emailVerified: boolean;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
}

export interface ShopifyOnlineIdentity {
  user: ShopifyAssociatedUser;
  verifiedUntil: Date;
}

/** Exchange an online authorization code for the identity it proves. */
export async function acquireShopifyOnlineIdentity(
  shopDomain: string,
  code: string,
): Promise<ShopifyOnlineIdentity> {
  let data: any;
  try {
    const response = await axios.post(
      `https://${shopDomain}/admin/oauth/access_token`,
      { client_id: process.env.SHOPIFY_API_KEY, client_secret: process.env.SHOPIFY_API_SECRET, code },
      { timeout: 10_000 },
    );
    data = response.data;
  } catch {
    throw new ShopifyOAuthAcquisitionError('TOKEN_EXCHANGE_FAILURE',
      { message: 'Shopify online grant failed' }, 'DEFINITIVE_NO_ISSUANCE');
  }
  const u = data?.associated_user;
  const expiresIn = Number(data?.expires_in);
  if (
    // The online token itself is never read, stored or used: identity only.
    !u || typeof u !== 'object'
    || !Number.isSafeInteger(u.id) || u.id <= 0
    || typeof u.account_owner !== 'boolean'
    || typeof u.collaborator !== 'boolean'
    || typeof u.email_verified !== 'boolean'
    || !Number.isFinite(expiresIn) || expiresIn <= 0
  ) {
    throw new ShopifyOAuthAcquisitionError('TOKEN_EXCHANGE_FAILURE',
      { message: 'Shopify online grant omitted a verifiable associated user' }, 'DEFINITIVE_NO_ISSUANCE');
  }
  const value = (input: unknown) => typeof input === 'string' && input.trim() && input.trim().length <= 255 ? input.trim() : null;
  const email = value(u.email);
  return {
    user: { id: u.id, accountOwner: u.account_owner, collaborator: u.collaborator, emailVerified: u.email_verified,
      firstName: value(u.first_name), lastName: value(u.last_name),
      email: u.email_verified && email && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null },
    verifiedUntil: new Date(Date.now() + expiresIn * 1000),
  };
}

export type FounderDecision =
  | { kind: 'AUTHENTICATED'; shopId: number; userId: number }
  | { kind: 'DENIED'; reason: FounderDenialReason; shopId?: number };

export type FounderDenialReason =
  | 'SHOP_NOT_INSTALLED'
  | 'NOT_VERIFIED_ACCOUNT_OWNER'
  | 'FOUNDER_MISMATCH'
  | 'FOUNDER_MEMBERSHIP_INACTIVE'
  | 'OWNER_AMBIGUOUS'
  | 'FOUNDER_LINKAGE_REQUIRED';

/**
 * Authenticate the founding owner, or bind a verified Shopify account owner to
 * the founding owner exactly once. Serialized with App Store install
 * provisioning by the same per-domain advisory lock.
 */
export async function authenticateShopifyFounder(input: {
  shopDomain: string;
  purpose: 'online_install' | 'online_launch';
  user: ShopifyAssociatedUser;
}): Promise<FounderDecision> {
  const { shopDomain, purpose, user } = input;
  return systemTransaction(async (trx: Knex.Transaction) => {
    await trx.raw('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?), hashtext(?))',
      ['shopify_app_store_install', shopDomain]);

    const lookup = await trx.raw('SELECT shop_id FROM public.resolve_shopify_reinstall_shop(?)', [shopDomain]);
    const shopId = Number(lookup.rows?.[0]?.shop_id);
    if (!Number.isSafeInteger(shopId) || shopId <= 0) return { kind: 'DENIED', reason: 'SHOP_NOT_INSTALLED' };
    await setTenantContext(trx, shopId);

    const installation = await trx('shopify_app_installations')
      .where({ shop_id: shopId, shop_domain: shopDomain })
      .whereNull('uninstalled_at')
      .first('id');
    if (!installation) return { kind: 'DENIED', reason: 'SHOP_NOT_INSTALLED', shopId };

    if (!user.accountOwner || user.collaborator || !user.emailVerified) {
      return { kind: 'DENIED', reason: 'NOT_VERIFIED_ACCOUNT_OWNER', shopId };
    }

    // F1 S4: membership and binding commit together, or neither does.
    await claimPostErasureOwnership(trx, shopId, shopDomain);

    const updatePresentation = async (founderId: number) => {
      const updates: Record<string, string> = {};
      if (user.firstName) updates.display_first_name = user.firstName;
      if (user.lastName) updates.display_last_name = user.lastName;
      if (user.email) updates.display_email = user.email;
      if (Object.keys(updates).length) await trx('shop_founder_identity')
        .where({ shop_id: shopId, founder_user_id: founderId, shopify_user_id: user.id }).update(updates);
    };

    const existing = await trx('shop_founder_identity').where({ shop_id: shopId }).forUpdate().first();
    if (existing) {
      if (String(existing.shopify_user_id) !== String(user.id)) {
        return { kind: 'DENIED', reason: 'FOUNDER_MISMATCH', shopId };
      }
      const active = await trx('shop_memberships')
        .where({ shop_id: shopId, user_id: existing.founder_user_id, role: 'owner' })
        .whereNull('revoked_at').first('id');
      if (!active) return { kind: 'DENIED', reason: 'FOUNDER_MEMBERSHIP_INACTIVE', shopId };
      await updatePresentation(Number(existing.founder_user_id));
      return { kind: 'AUTHENTICATED', shopId, userId: Number(existing.founder_user_id) };
    }

    // First binding: exactly one active owner, and only the App Store founding
    // lineage may be bound from Shopify evidence alone. A directly registered
    // owner may be a different person than the Shopify account owner.
    const owners = await trx('shop_memberships')
      .where({ shop_id: shopId, role: 'owner' }).whereNull('revoked_at')
      .forUpdate().select('user_id');
    if (owners.length !== 1) return { kind: 'DENIED', reason: 'OWNER_AMBIGUOUS', shopId };
    const founderUserId = Number(owners[0].user_id);
    // Bind only an account demonstrably reachable through Shopify alone (a ghost owner
    // whose password was never set). Row lock serializes against password recovery.
    // Anything else needs support-verified linkage; entry_channel alone proves nothing.
    const founder = await trx('users').where({ id: founderUserId, shop_id: shopId })
      .forUpdate().first('shopify_exclusive_provenance');
    if (founder?.shopify_exclusive_provenance !== true) {
      return { kind: 'DENIED', reason: 'FOUNDER_LINKAGE_REQUIRED', shopId };
    }

    await trx('shop_founder_identity').insert({
      shop_id: shopId,
      founder_user_id: founderUserId,
      shopify_user_id: user.id,
      claim_source: purpose === 'online_install' ? 'install' : 'legacy_claim',
    }).onConflict('shop_id').ignore();
    const bound = await trx('shop_founder_identity').where({ shop_id: shopId }).first();
    if (!bound || Number(bound.founder_user_id) !== founderUserId
      || String(bound.shopify_user_id) !== String(user.id)) {
      return { kind: 'DENIED', reason: 'FOUNDER_MISMATCH', shopId };
    }
    await updatePresentation(founderUserId);
    return { kind: 'AUTHENTICATED', shopId, userId: founderUserId };
  });
}

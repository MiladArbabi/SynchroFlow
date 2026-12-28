// apps/backend/src/services/shop-resolution.service.ts

/**
 * Shop Resolution Service
 * =======================
 *
 * Authoritative resolver for shop context.
 *
 * This service is the ONLY place allowed to:
 * - Resolve shop_id for a user
 * - Resolve shop role for a user
 * - Enforce membership invariants
 *
 * ❌ Controllers MUST NOT:
 *   - Read users.shop_id
 *   - Query shop_memberships directly
 *   - Infer roles or ownership
 *
 * ✅ All shop context flows through this file.
 */

import type { Knex } from 'knex';
import { withTenant } from '../db.js'
import { readAccountStanding } from './account-standing.service.js';
import { resolveActiveShopMemberships } from './pre-tenant.service.js';

/**
 * Canonical resolved shop context.
 */
export interface ResolvedShopContext {
  shopId: number;
  role: 'owner' | 'admin' | 'operator' | 'viewer';
  /**
   * CURRENCY LAYER 2 — User display preference from shop_memberships.
   * Defaults to 'USD' / 'en-US' until user updates in settings.
   * Never used for DB storage — display only.
   */
  displayCurrency: string;
  locale: string;
}

/**
 * Resolve the ACTIVE shop membership for a user.
 *
 * Rules:
 * - userId must be valid
 * - exactly ONE active membership must exist
 * - revoked memberships are ignored
 *
 * @param userId authenticated user id (HARD invariant)
 * @returns ResolvedShopContext | null
 */
export async function resolveShopContextForUser(
  userId: number
): Promise<ResolvedShopContext | null> {
  // ─────────────────────────────────────────────────────────────
  // 🔒 Hard invariants
  // ─────────────────────────────────────────────────────────────
  if (!Number.isInteger(userId)) {
    throw new Error(
      'SHOP_RESOLUTION_INVARIANT_VIOLATION: invalid userId'
    );
  }

  // ─────────────────────────────────────────────────────────────
  // 🔍 Resolve active membership
  // ─────────────────────────────────────────────────────────────
  // Authentication starts before a tenant is known. The resolver is a narrow
  // SECURITY DEFINER function that returns membership metadata only; the
  // runtime role never receives cross-tenant table visibility.
  const memberships = await resolveActiveShopMemberships(userId);

  if (memberships.length === 0) {
    return null;
  }

  if (memberships.length > 1) {
    // 🚨 This is a SYSTEM INVARIANT BREACH
    // The system currently does NOT support multi-shop sessions
    throw new Error(
      'SHOP_RESOLUTION_INVARIANT_VIOLATION: multiple active shop memberships'
    );
  }

  return memberships[0];
}

/**
 * Resolve shop_id ONLY.
 *
 * Use when:
 * - Role is irrelevant
 * - You only need a shop boundary
 *
 * @returns shopId | null
 */
export async function resolveShopIdForUser(
  userId: number
): Promise<number | null> {
  const ctx = await resolveShopContextForUser(userId);
  return ctx ? ctx.shopId : null;
}

/**
 * STRICT shop resolution.
 *
 * Use for endpoints that MUST have shop context.
 *
 * Example:
 * - dashboard
 * - analytics
 * - integrations
 *
 * @throws if shop context cannot be resolved
 */
export async function requireShopContextForUser(
  userId: number
): Promise<ResolvedShopContext> {
  const ctx = await resolveShopContextForUser(userId);

  if (!ctx) {
    throw new Error(
      'SHOP_CONTEXT_REQUIRED: user has no active shop membership'
    );
  }

  return ctx;
}

/**
 * STRICT shop_id-only variant.
 *
 * Convenience wrapper for legacy call sites.
 */
export async function requireShopIdForUser(
  userId: number
): Promise<number> {
  const ctx = await requireShopContextForUser(userId);
  return ctx.shopId;
}

/**
 * SF-L2-SHOPIFY-LAUNCH-IDENTITY-001 — tenant-scoped session cutoff.
 * Sessions for (shopId, userId) issued before the returned instant are void.
 * One primary-key lookup under tenant RLS; null when no cutoff exists.
 */
export async function resolveSessionCutoff(shopId: number, userId: number): Promise<Date | null> {
  const row = await withTenant(shopId, (trx) =>
    trx('auth_session_cutoffs')
      .where({ shop_id: shopId, user_id: userId })
      .first('sessions_valid_after'));
  return row ? new Date(row.sessions_valid_after) : null;
}

/**
 * Resolve the effective tier for a shop: the stored plan until its confirmed end,
 * then 'starter' (PLAN-ACCESS-01, readAccountStanding).
 *
 * Falls back to 'starter' if no subscription row exists.
 *
 * Used by:
 *   - token.service.ts (JWT tier claim, MON-03)
 *   - require-entitlement middleware (MON-03)
 */
export async function resolveTierForShop(
  shopId: number,
  transaction?: Knex.Transaction
): Promise<string> {
  const read = (trx: Knex.Transaction) => readAccountStanding(trx, shopId);
  const standing = transaction
    ? await read(transaction)
    : await withTenant(shopId, read);

  if (!standing.hasSubscription) {
    console.warn('[shop-resolution] no subscription row for shop, defaulting to starter', { shopId });
    return 'starter';
  }

  return standing.effectiveTier;
}

/**
 * FUTURE EXTENSION (DOCUMENTED, NOT IMPLEMENTED)
 * ----------------------------------------------
 *
 * Planned:
 * - resolveAllShopsForUser(userId)
 * - enforceShopRole(userId, shopId, minimumRole)
 * - switchActiveShop(userId, shopId)
 *
 * DO NOT add ad-hoc logic elsewhere.
 */

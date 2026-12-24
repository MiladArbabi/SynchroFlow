// apps/backend/src/api/auth/token.service.ts

/**
 * Auth Token Issuance Service
 * ==========================
 *
 * This file is the SINGLE authority for issuing authentication tokens
 * in LaSyncro.
 *
 * 🔒 Contract-bound to:
 *   - Auth & Permissions Contract v1
 *   - auth.middleware identity enforcement
 *   - frontend single-flight refresh semantics
 *
 * Any change here MUST be reflected in:
 *   - auth middleware tests
 *   - refresh token handling
 *   - Auth contract versioning
 *
 * Violating identity invariants here can cause:
 *   - user identity loss
 *   - forced re-registration bugs
 *   - cross-session corruption
 */

import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import type { Knex } from 'knex';
import { withTenant } from '@lasyncro/backend-core/db.js';
import { resolveTierForShop } from '@lasyncro/backend-core/services/shop-resolution.service.js';
import { PHONE_ACTOR_TYPE } from '@lasyncro/backend-core/services/phone-session.service.js';
import bcrypt from 'bcrypt';

console.log('[AUTH][ENV_CHECK]', {
  JWT_SECRET: !!process.env.JWT_SECRET,
  JWT_REFRESH_SECRET: !!process.env.JWT_REFRESH_SECRET,
  NODE_ENV: process.env.NODE_ENV,
});

/**
 * Hash refresh tokens before persistence.
 * Raw refresh tokens are NEVER stored.
 */
const hashRefreshToken = (token: string): string =>
  crypto.createHash('sha256').update(token).digest('hex');

/**
 * Parameters required to issue auth tokens.
 * This shape is LOCKED by Auth Contract v1.
 */
export interface IssueAuthTokensParams {
  // 🔒 HARD INVARIANT
  userId: number;

  /**
   * REQUIRED for all persisted tokens.
   * DB enforces NOT NULL → contract must match persistence layer.
   */
  shopId: number;
  actorType?: 'shop_user' | 'system_service' | 'support_admin';
  authProvider?: 'password' | 'shopify' | 'sso' | 'service';

  shopRoles?: string[];
  scopes?: string[];

  // Defaults to 1 if omitted
  tokenVersion?: number;
  sessionId?: string;
  transaction?: Knex.Transaction;
  /**
   * SF-L2-SHOPIFY-LAUNCH-IDENTITY-001: required for authProvider 'shopify'.
   * Access and refresh validity never extend past it.
   */
  verifiedUntil?: Date;
  /**
   * GH-1392: tokens for the phone session named by sessionId. They end with it, and carry claims the
   * computer refresh and any code without phone support refuse.
   */
  phone?: { generation: number; endsAt: Date };
}

/** The one password check, shared by sign-in and the phone identity check. */
export const passwordMatches = (password: string, passwordHash: string): Promise<boolean> =>
  bcrypt.compare(password, passwordHash);

// ─────────────────────────────────────────────────────────────
// 🔌 Persistence boundary (TESTABLE SEAM)
// ─────────────────────────────────────────────────────────────
export async function persistRefreshToken(record: {
  user_id: number;
  /**
   * MUST always be present.
   * Mirrors DB invariant: refresh_tokens.shop_id NOT NULL
   */
  shop_id: number;
  session_id: string;
  token_version?: number;
  token_hash: string;
  expires_at: Date;
  auth_provider?: string | null;
  verified_until?: Date | null;
}, transaction?: Knex.Transaction): Promise<{ id: number }[]> {
  if (transaction) return transaction('refresh_tokens').insert(record).returning('id');
  return withTenant(record.shop_id, (trx) =>
    trx('refresh_tokens')
      .insert(record)
      .returning('id')
  );
}

/**
 * Issue a new access token + refresh token pair.
 *
 * Guarantees:
 * - Canonical identity claims are ALWAYS present
 * - session_id is unique per issuance
 * - refresh tokens are bound to session + token_version
 * - refresh tokens are persistently stored before returning
 *
 * @throws AUTH_INVARIANT_VIOLATION on any identity or persistence failure
 */

// ─────────────────────────────────────────────────────────────
// 🔌 Persistence dependencies (overrideable for tests)
// ─────────────────────────────────────────────────────────────
export const tokenPersistence = {
  persistRefreshToken,
};

/** Every session mutation for this tenant/user takes this lock first. */
export async function lockAuthUser(transaction: Knex.Transaction, shopId: number, userId: number) {
  const user = await transaction('users').where({ id: userId, shop_id: shopId }).forUpdate().first('id');
  if (!user) throw new Error('AUTH_INVARIANT_VIOLATION: user does not exist');
}

export async function issueAuthTokens(
  params: IssueAuthTokensParams
): Promise<{ accessToken: string; refreshToken: string }> {
  const {
    userId,
    shopId,
    actorType,
    authProvider,
    shopRoles = [],
    scopes = [],
    tokenVersion = 1,
  } = params;

  // ─────────────────────────────────────────────────────────────
  // 🔒 Identity invariants (HARD FAILURES)
  // ─────────────────────────────────────────────────────────────

  if (!Number.isInteger(userId)) {
    throw new Error('AUTH_INVARIANT_VIOLATION: invalid userId');
  }

  /**
   * 🔒 CRITICAL: Persistence invariant
   * DB requires shop_id NOT NULL for ALL tokens.
   * No token may be issued without tenant ownership.
   */
  if (!Number.isInteger(shopId)) {
    throw new Error('AUTH_INVARIANT_VIOLATION: shopId required for token persistence');
  }

  if (!actorType) {
    throw new Error('AUTH_INVARIANT_VIOLATION: missing actorType');
  }

  if (actorType === 'shop_user' && !Number.isInteger(shopId)) {
    throw new Error('AUTH_INVARIANT_VIOLATION: shop_user missing shopId');
  }

  // ─────────────────────────────────────────────────────────────
  // 🔐 Secrets validation
  // ─────────────────────────────────────────────────────────────

  const jwtSecret = process.env.JWT_SECRET;
  const jwtRefreshSecret = process.env.JWT_REFRESH_SECRET || jwtSecret;

  if (!jwtSecret || !jwtRefreshSecret) {
    throw new Error('AUTH_INVARIANT_VIOLATION: JWT secrets are not set');
  }

  // ─────────────────────────────────────────────────────────────
  // 🔒 User existence invariant
  // ─────────────────────────────────────────────────────────────

  const readUser = (trx: Knex.Transaction) =>
    trx('users')
      .where({ id: userId, shop_id: shopId })
      .first('id', 'email', 'first_name');
  const userExists = params.transaction
    ? await readUser(params.transaction) : await withTenant(shopId, readUser);

  if (!userExists) {
    throw new Error('AUTH_INVARIANT_VIOLATION: user does not exist');
  }

  // ─────────────────────────────────────────────────────────────
  // 🔐 Session anchor
  // ─────────────────────────────────────────────────────────────

  const sessionId = params.sessionId ?? crypto.randomUUID();

  // Shopify-originated sessions are capped at the verified identity window.
  const ACCESS_TTL_SECONDS = 15 * 60;
  const REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60;
  let verifiedUntil: Date | null = null;
  if (authProvider === 'shopify') {
    const until = params.verifiedUntil;
    if (!(until instanceof Date) || !Number.isFinite(until.getTime())) {
      throw new Error('AUTH_INVARIANT_VIOLATION: shopify session requires verifiedUntil');
    }
    if (until.getTime() <= Date.now() + 1000) {
      throw new Error('AUTH_INVARIANT_VIOLATION: shopify verification expired');
    }
    verifiedUntil = until;
  }
  const limits = [verifiedUntil, params.phone?.endsAt].filter((limit): limit is Date => !!limit);
  const remainingSeconds = limits.length
    ? Math.floor((Math.min(...limits.map(limit => limit.getTime())) - Date.now()) / 1000) : null;
  if (params.phone && (!params.sessionId || remainingSeconds! < 1)) {
    throw new Error('AUTH_INVARIANT_VIOLATION: phone session is over');
  }
  const accessTtl = remainingSeconds === null ? ACCESS_TTL_SECONDS : Math.min(ACCESS_TTL_SECONDS, remainingSeconds);
  const refreshTtl = remainingSeconds === null ? REFRESH_TTL_SECONDS : Math.min(REFRESH_TTL_SECONDS, remainingSeconds);

  const readFounderPresentation = (trx: Knex.Transaction) => trx('shop_founder_identity')
    .where({ shop_id: shopId, founder_user_id: userId })
    .first('display_first_name', 'display_last_name', 'display_email');
  const founderPresentation = authProvider === 'shopify'
    ? (params.transaction ? await readFounderPresentation(params.transaction) : await withTenant(shopId, readFounderPresentation))
    : null;

  // Resolve subscription tier for JWT claim (MON-03)
  // Falls back to 'starter' — never blocks token issuance
  const tier = await resolveTierForShop(shopId, params.transaction);

  // ─────────────────────────────────────────────────────────────
  // 🔐 Access Token (JWT)
  // ─────────────────────────────────────────────────────────────
  // Short-lived, identity-rich, strictly validated by middleware

  const accessToken = jwt.sign(
    {
      iss: 'auth.lasyncro.com',
      aud: 'api.lasyncro.com',

      actor_type: params.phone ? PHONE_ACTOR_TYPE : actorType,
      ...(params.phone ? { phone_generation: params.phone.generation } : {}),
      user_id: userId,
      shop_id: shopId,

      email: userExists.email,
      first_name: userExists.first_name ?? null,
      ...(founderPresentation ? { display_first_name: founderPresentation.display_first_name ?? null,
        display_last_name: founderPresentation.display_last_name ?? null,
        display_email: founderPresentation.display_email ?? '' } : {}),

      shop_roles: shopRoles,
      tier,
      scopes,

      session_id: sessionId,
      token_version: tokenVersion,
      auth_provider: authProvider,
      ...(verifiedUntil ? { verified_until: Math.floor(verifiedUntil.getTime() / 1000) } : {}),
    },
    jwtSecret,
    {
      expiresIn: accessTtl,
    }
  );

  // ─────────────────────────────────────────────────────────────
  // 🔁 Refresh Token (Opaque to clients)
  // ─────────────────────────────────────────────────────────────
  // Used ONLY by Auth service. Bound to session + token_version.

  const refreshToken = jwt.sign(
    {
      user_id: userId,
      shop_id: shopId,
      jti: crypto.randomUUID(),
      ...(params.phone ? { phone_session_id: sessionId } : { session_id: sessionId }),
      token_version: tokenVersion,
    },
    jwtRefreshSecret,
    {
      expiresIn: refreshTtl,
    }
  );

  // ─────────────────────────────────────────────────────────────
  // 💾 Persist refresh token (server-side truth)
  // ─────────────────────────────────────────────────────────────

  const tokenHash = hashRefreshToken(refreshToken);

  let inserted: { id: number }[];

    try {
      inserted = await tokenPersistence.persistRefreshToken({
        user_id: userId,
        shop_id: shopId,
        session_id: sessionId,
        token_version: tokenVersion,
        token_hash: tokenHash,
        expires_at: new Date(Date.now() + refreshTtl * 1000),
        // Always attested: a NULL provider marks pre-cutover runtime code (fenced in DB).
        auth_provider: authProvider ?? 'password',
        verified_until: verifiedUntil,
      }, params.transaction);
    } catch {
      throw new Error('AUTH_INVARIANT_VIOLATION: refresh token not persisted');
    }

    if (!inserted.length) {
      throw new Error('AUTH_INVARIANT_VIOLATION: refresh token not persisted');
    }


  // ─────────────────────────────────────────────────────────────
  // ✅ Success
  // ─────────────────────────────────────────────────────────────

  return {
    accessToken,
    refreshToken,
  };
}

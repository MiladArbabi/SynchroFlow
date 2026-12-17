/**
 * SF-L2-SHOPIFY-SESSION-HANDOFF-001 — browser-bound Shopify session handoff.
 *
 * The verified founder callback never carries a session. It leaves a short-lived,
 * single-use, HttpOnly handoff cookie scoped to the exchange endpoint; the browser
 * exchanges it once (same origin) and only then are tokens minted. Every online
 * OAuth state is also bound to the browser that started it by its own cookie.
 */
import crypto from 'crypto';
import type { CookieOptions } from 'express';
import { systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';

const HANDOFF_COOKIE_PREFIX = 'shopifyHandoff_';
const HANDOFF_ID_SHAPE = /^[0-9a-f]{32}$/;
export const SHOPIFY_HANDOFF_PATH = '/api/v1/auth/shopify/handoff';
const BINDING_PATH = '/api/v1/integrations/oauth/callback';
const BINDING_TTL_MS = 10 * 60 * 1000;
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
const secure = () => process.env.NODE_ENV === 'production';

export function handoffTtlSeconds(): number {
  const configured = Number(process.env.SHOPIFY_HANDOFF_TTL_SECONDS);
  return Number.isInteger(configured) && configured > 0 && configured <= 120 ? configured : 60;
}

/** One cookie per state, so concurrent launches bind independently. */
export function bindingCookieName(state: string): string {
  return `sf_oauth_bind_${sha256(state).slice(0, 16)}`;
}

export function bindingCookieOptions(): CookieOptions {
  // Lax: Shopify returns the browser to the callback by a cross-site top-level GET.
  return { httpOnly: true, secure: secure(), sameSite: 'lax', path: BINDING_PATH, maxAge: BINDING_TTL_MS };
}

/** Returns the raw cookie value and the hash persisted on the state row. */
export function newBrowserBinding(): { value: string; hash: string } {
  const value = crypto.randomBytes(32).toString('base64url');
  return { value, hash: sha256(value) };
}

export function browserBindingMatches(cookieValue: unknown, storedHash: unknown): boolean {
  if (typeof cookieValue !== 'string' || !TOKEN_SHAPE.test(cookieValue)) return false;
  if (typeof storedHash !== 'string' || storedHash.length !== 64) return false;
  return crypto.timingSafeEqual(Buffer.from(sha256(cookieValue)), Buffer.from(storedHash));
}

/** Non-secret correlation id → its own cookie, so concurrent handoffs never collide. */
export function isHandoffId(value: unknown): value is string {
  return typeof value === 'string' && HANDOFF_ID_SHAPE.test(value);
}
export function handoffCookieName(handoffId: string): string {
  return `${HANDOFF_COOKIE_PREFIX}${handoffId}`;
}

export function handoffCookieOptions(maxAgeMs: number): CookieOptions {
  return { httpOnly: true, secure: secure(), sameSite: 'strict', path: SHOPIFY_HANDOFF_PATH, maxAge: maxAgeMs };
}

export function clearedHandoffCookieOptions(): CookieOptions {
  const { maxAge: _maxAge, ...rest } = handoffCookieOptions(0);
  return rest;
}

/** Persists a hashed handoff for a verified founder; returns the raw cookie value. */
export async function createShopifySessionHandoff(input: {
  shopId: number; userId: number; verifiedUntil: Date;
}): Promise<{ handoffId: string; value: string; maxAgeMs: number }> {
  const handoffId = crypto.randomBytes(16).toString('hex');
  const value = crypto.randomBytes(32).toString('base64url');
  const ttlMs = Math.min(handoffTtlSeconds() * 1000, input.verifiedUntil.getTime() - Date.now());
  if (ttlMs <= 0) throw new Error('SHOPIFY_HANDOFF_VERIFICATION_EXPIRED');
  await withTenant(input.shopId, trx => trx('shopify_session_handoffs').insert({
    shop_id: input.shopId, user_id: input.userId, handoff_id: handoffId, token_hash: sha256(value),
    verified_until: input.verifiedUntil, expires_at: new Date(Date.now() + ttlMs),
  }));
  return { handoffId, value, maxAgeMs: ttlMs };
}

/**
 * Atomically claims one unexpired, unconsumed handoff whose correlation id AND secret
 * both match; null when absent, used, expired or mismatched.
 */
export async function consumeShopifySessionHandoff(handoffId: unknown, cookieValue: unknown): Promise<{
  shopId: number; userId: number; verifiedUntil: Date;
} | null> {
  if (!isHandoffId(handoffId) || typeof cookieValue !== 'string' || !TOKEN_SHAPE.test(cookieValue)) return null;
  const result = await systemTransaction(trx => trx.raw(
    'SELECT shop_id, user_id, verified_until FROM public.consume_shopify_session_handoff(?, ?)',
    [handoffId, sha256(cookieValue)]));
  const row = result.rows?.[0];
  if (!row) return null;
  return { shopId: Number(row.shop_id), userId: Number(row.user_id), verifiedUntil: new Date(row.verified_until) };
}

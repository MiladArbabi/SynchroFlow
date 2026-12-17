/**
 * SF-L2-SHOPIFY-WEBHOOK-RELIABILITY-001 (WR-06 / WR-D02) — controlled, durable
 * webhook-registration recovery on a dedicated per-shop recovery table, driven by the existing outbox dispatcher loop.
 *
 * Termination is enforced in SQL (migration 0271): one row and one open recovery per shop, lease-token ownership, budget consumed at claim,
 * exponential backoff with a throttle floor, a total budget of 8 attempts, and an
 * immediate stop on permanent failure or disconnection. Exhausted or permanent
 * outcomes are recorded as UNRESOLVED and escalated; a recurring sync trigger never
 * re-opens them.
 */
import db, { systemQuery } from '@lasyncro/backend-core/db.js';
import { audit } from '../../utils/audit.js';
import { failureSummary, registerShopifyWebhooks, type WebhookRegistrationResult } from './shopifyWebhooks.core.js';
import { resolveShopifyAdminCredentialForConsumer } from './shopifyAdminCredentialConsumer.service.js';

export type WebhookRecoveryTrigger = 'oauth' | 'sync' | 'operator';
export type WebhookRecoveryRequestOutcome =
  | 'ENQUEUED' | 'ALREADY_OPEN' | 'HELD_UNRESOLVED' | 'RECORDED_UNRESOLVED';

/** Actionable escalation for an unresolved registration (operational alerting key). */
export function escalateUnresolvedWebhookRegistration(shopId: number, reason: string) {
  const action = /^DISCONNECTED/.test(reason) ? 'MERCHANT_REAUTHORIZATION_REQUIRED' : 'OPERATOR_REVIEW_REQUIRED';
  console.error('[SHOPIFY_WEBHOOK_REGISTRATION_UNRESOLVED]', { shopId, reason, action });
  audit({ level: 'SECURITY', event: 'shopify_webhook_registration_unresolved', shopId, metadata: { reason, action } });
}

export async function requestWebhookRegistrationRecovery(
  shopId: number, trigger: WebhookRecoveryTrigger, unresolvedReason: string | null = null,
): Promise<WebhookRecoveryRequestOutcome> {
  const result = await systemQuery(db.raw(
    'SELECT public.request_shopify_webhook_registration_recovery(?, ?, ?) AS outcome',
    [shopId, trigger, unresolvedReason]));
  const outcome = result.rows?.[0]?.outcome as WebhookRecoveryRequestOutcome;
  if (outcome === 'RECORDED_UNRESOLVED') escalateUnresolvedWebhookRegistration(shopId, unresolvedReason ?? 'UNKNOWN');
  return outcome;
}

export async function noteWebhookRegistrationSuccess(shopId: number): Promise<void> {
  await systemQuery(db.raw('SELECT public.note_shopify_webhook_registration_success(?)', [shopId]));
}

/** Any permanent failure makes the whole outcome permanent; otherwise it is retryable. */
export type WebhookRecoveryDispatchResult =
  | { kind: 'IDLE' }
  | { kind: 'RESOLVED' | 'RETRY_SCHEDULED' | 'UNRESOLVED' | 'LEASE_LOST'; shopId: number; attempt: number };

export interface WebhookRecoveryDependencies {
  resolveCredential: typeof resolveShopifyAdminCredentialForConsumer;
  register: typeof registerShopifyWebhooks;
}
const defaults: WebhookRecoveryDependencies = {
  resolveCredential: resolveShopifyAdminCredentialForConsumer,
  register: registerShopifyWebhooks,
};

/** One recovery iteration: claim → credential → reconcile → resolve / record. Never syncs. */
export async function dispatchShopifyWebhookRegistrationRecoveryOnce(
  deps: WebhookRecoveryDependencies = defaults,
): Promise<WebhookRecoveryDispatchResult> {
  const claimed = await systemQuery(db.raw('SELECT * FROM public.claim_shopify_webhook_registration_recovery()'));
  const claimedRows: any[] = claimed.rows ?? [];
  const exhausted = claimedRows.filter((r) => r.outcome === 'EXHAUSTED');
  // Budget consumed by claims that never reported (expired leases): closed in SQL, escalated here.
  for (const r of exhausted) escalateUnresolvedWebhookRegistration(Number(r.shop_id), 'RETRY_BUDGET_EXHAUSTED:LEASE_EXPIRED');
  if (exhausted.length) return { kind: 'UNRESOLVED', shopId: Number(exhausted[0].shop_id), attempt: Number(exhausted[0].attempt_count) };
  const row = claimedRows[0];
  if (!row) return { kind: 'IDLE' };
  const shopId = Number(row.shop_id);
  const attempt = Number(row.attempt_count);
  const leaseToken = String(row.lease_token);

  const recordFailure = async (reason: string, retryable: boolean, throttled: boolean) => {
    const recorded = await systemQuery(db.raw(
      'SELECT public.record_shopify_webhook_registration_recovery_failure(?, ?::uuid, ?, ?, ?) AS outcome',
      [shopId, leaseToken, reason, retryable, throttled]));
    const raw = recorded.rows?.[0]?.outcome;
    const outcome = raw === 'UNRESOLVED' ? 'UNRESOLVED' : raw === 'LEASE_LOST' ? 'LEASE_LOST' : 'RETRY_SCHEDULED';
    if (outcome === 'UNRESOLVED') escalateUnresolvedWebhookRegistration(shopId, reason);
    if (outcome === 'LEASE_LOST') console.warn('[SHOPIFY_WEBHOOK_RECOVERY_LEASE_LOST]', { shopId, attempt });
    return { kind: outcome, shopId, attempt } as const;
  };

  let credential;
  try {
    credential = await deps.resolveCredential({ shopId, now: new Date() });
  } catch {
    return recordFailure('CREDENTIAL_UNAVAILABLE', true, false);
  }
  if (credential.kind !== 'READY') {
    // Disconnection stops recovery; transient credential states back off.
    const disconnected = credential.kind === 'REAUTH_REQUIRED' || credential.kind === 'PROVIDER_REJECTED';
    return recordFailure(`${disconnected ? 'DISCONNECTED' : 'CREDENTIAL'}:${credential.kind}`, !disconnected, false);
  }

  let result: WebhookRegistrationResult;
  try {
    result = await deps.register(credential.shopDomain, credential.accessToken);
  } catch {
    return recordFailure('REGISTRATION_FAILED', false, false);
  }
  if (result.complete) {
    const resolved = await systemQuery(db.raw(
      'SELECT public.resolve_shopify_webhook_registration_recovery(?, ?::uuid) AS ok', [shopId, leaseToken]));
    if (resolved.rows?.[0]?.ok !== true) {
      console.warn('[SHOPIFY_WEBHOOK_RECOVERY_LEASE_LOST]', { shopId, attempt });
      return { kind: 'LEASE_LOST', shopId, attempt };
    }
    console.info('[SHOPIFY_WEBHOOK_REGISTRATION_RECOVERED]', { shopId, attempt });
    return { kind: 'RESOLVED', shopId, attempt };
  }
  const summary = failureSummary(result);
  return recordFailure(summary.reason, summary.retryable, summary.throttled);
}

import { failureSummary, registerShopifyWebhooks } from './shopifyWebhooks.core.js';
import { resolveShopifyAdminCredentialForConsumer } from './shopifyAdminCredentialConsumer.service.js';
import {
  noteWebhookRegistrationSuccess, requestWebhookRegistrationRecovery,
  type WebhookRecoveryTrigger,
} from './shopifyWebhookRegistrationRecovery.service.js';

/**
 * SHOPIFY WEBHOOK REGISTRATION SERVICE — SF-L2-SHOPIFY-WEBHOOK-RELIABILITY-001
 * --------------------------------------------------------------------------
 * Reconciles the shop's subscriptions and reports the outcome truthfully (WR-05):
 * an incomplete registration rejects with SHOPIFY_WEBHOOK_REGISTRATION_INCOMPLETE.
 * Retryable failures hand off to durable recovery (WR-06); permanent ones are
 * recorded as unresolved and escalated. Callers (OAuth, sync) keep treating the
 * rejection as non-fatal, so their success semantics are unchanged.
 */
const RETRYABLE_CREDENTIAL = new Set(['REFRESH_IN_PROGRESS', 'RETRYABLE']);

async function safely(step: () => Promise<unknown>, shopId: number) {
  try { await step(); } catch {
    console.error('[SHOPIFY_WEBHOOK_RECOVERY_REQUEST_FAILED]', { shopId });
  }
}

export const registerWebhooksForShop = async (
  shopId: number,
  options: { trigger?: WebhookRecoveryTrigger } = {},
) => {
  const trigger = options.trigger ?? 'sync';
  const credential = await resolveShopifyAdminCredentialForConsumer({ shopId, now: new Date() });
  if (credential.kind !== 'READY') {
    await safely(() => requestWebhookRegistrationRecovery(shopId, trigger,
      RETRYABLE_CREDENTIAL.has(credential.kind) ? null : `DISCONNECTED:${credential.kind}`), shopId);
    throw new Error(`SHOPIFY_CREDENTIAL_${credential.kind}`);
  }

  const result = await registerShopifyWebhooks(credential.shopDomain, credential.accessToken);
  if (result.complete) {
    await safely(() => noteWebhookRegistrationSuccess(shopId), shopId);
    console.info('[SHOPIFY_WEBHOOKS_REGISTERED]', { shopId });
    return result;
  }

  const summary = failureSummary(result);
  // Operational signal kept from the pre-WR service; callers still treat this as non-fatal.
  console.error('[SHOPIFY_WEBHOOK_REGISTRATION_FAILED_NON_FATAL]', {
    shopId, error: `SHOPIFY_WEBHOOK_REGISTRATION_INCOMPLETE:${summary.reason}`, retryable: summary.retryable,
  });
  await safely(() => requestWebhookRegistrationRecovery(shopId, trigger,
    summary.retryable ? null : `PERMANENT:${summary.reason}`), shopId);
  throw new Error('SHOPIFY_WEBHOOK_REGISTRATION_INCOMPLETE');
};

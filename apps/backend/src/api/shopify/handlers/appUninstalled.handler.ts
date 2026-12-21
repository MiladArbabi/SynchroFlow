// apps/backend/src/api/shopify/handlers/appUninstalled.handler.ts
//
// Handler: app/uninstalled
//
// RESPONSIBILITIES:
// - Persist the durable verification intent for an authenticated receipt
//
// CONTRACT:
// - Called only AFTER ledger write + idempotency check
// - Throws on failure
// - Does NOT perform transport concerns
//
import type { Knex } from 'knex';
import { WebhookEnvelope } from '../../../api/webhooks/types.js';
import { lockShopifyUninstallHoldGuard, recordShopifyUninstallVerification } from '../../../services/shopify/shopifyUninstallVerification.repository.js';

export async function onShopifyAppUninstalled(
  envelope: WebhookEnvelope,
  trx: Knex.Transaction,
  rotationLockAcquired?: unknown,
): Promise<void> {
  // SHB-16: envelope.shopId is now populated by WebhookRouter after
  // shopDomain resolution — trusted here rather than re-deriving.
  if (!envelope.shopId) {
    throw new Error('[shopify][app_uninstalled] shopId required');
  }
  if (!envelope.verified || !envelope.shopDomain) {
    throw new Error('SHOPIFY_UNINSTALL_VERIFIED_IDENTITY_REQUIRED');
  }
  let ordered = rotationLockAcquired;
  if (typeof ordered !== 'boolean') {
    // Queue/replay reaches the generic router; never wait for T2 after
    // acquiring the tenant row. A failed try remains ORDER_UNPROVEN.
    const result = await trx.raw('SELECT pg_try_advisory_xact_lock(hashtext(?), ?) AS acquired',
      ['shopify_admin_credential_rotation', envelope.shopId]);
    ordered = result.rows?.[0]?.acquired === true;
    await lockShopifyUninstallHoldGuard(trx, envelope.shopId);
  }
  await recordShopifyUninstallVerification(trx, {
    shopId: envelope.shopId,
    eventId: envelope.eventId,
    shopDomain: envelope.shopDomain,
    rotationLockAcquired: ordered as boolean,
  });
}

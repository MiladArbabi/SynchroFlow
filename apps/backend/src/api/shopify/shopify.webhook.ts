// Replace with that
// apps/backend/src/api/shopify/shopify.webhook.ts
//
// Shopify Webhook → Transport Intent Adapter
//
// HARD RULES:
// - Transport ledger is authoritative
// - Idempotency enforced via integration_webhook_events
// - Domain mutation happens ONLY after ledger write
// - No verification, no lifecycle logic
// - Ledger schema is NOT extended

import { ShopifyWebhookAdapter } from '../../api/webhooks/adapters/shopify.adapter.js';
import { WebhookRouter } from '../../api/webhooks/webhookRouter.js';
import { Request, Response } from 'express';
import { onShopifyAppUninstalled } from './handlers/appUninstalled.handler.js';
import { handleOrderCreated } from './handlers/handleOrderCreated.js';
import { handleOrderFulfillment } from './handlers/handleOrderFulfillment.js';
import type { WebhookEnvelope } from '../webhooks/types.js';
import { recoverOrderIdentityAfterCommit } from '../../services/order-identity-guard.service.js';
import { handleOrderPaid } from './handlers/handleOrderPaid.js';
import { handleOrderCancelled } from './handlers/handleOrderCancelled.js';
import { prepareOrderUpdate, attributeOrderUpdate, handleOrderUpdated } from './handlers/handleOrderUpdated.js';
import { handleRefundCreated } from './handlers/handleRefundCreated.js';
import { handleInventoryLevelUpdate } from './handlers/handleInventoryLevelUpdate.js';
import { handleInventoryItemUpdated } from './handlers/handleInventoryItemUpdated.js';
import { handleProductCreated } from './handlers/handleProductCreated.js';
import { handleProductUpdated } from './handlers/handleProductUpdated.js';
import { handleProductDeleted } from './handlers/handleProductDeleted.js';
import { handleAppSubscriptionUpdate } from './handlers/handleAppSubscriptionUpdate.js';
import { dispatchShopifyUninstallIngress } from './shopifyUninstallIngress.js';
import { shopifyPrivacyWebhookHandler } from './shopifyPrivacy.service.js';

/**
 * Shopify Webhook Route Registration
 * ---------------------------------
 * This file is the ONLY place where Shopify webhook
 * eventTypes are bound to handlers.
 *
 * Rules:
 * - No wildcards
 * - No branching
 * - One event → one handler
 * - Unsupported events are ignored by design
 */

console.log('[SHOPIFY WEBHOOK REGISTRATION FILE LOADED]');

async function recoverFulfillmentIdentityAfterFailure(
  envelope: WebhookEnvelope,
  error: unknown
): Promise<void> {
  if (!(error instanceof Error) || error.message !== 'ORDER_IDENTITY_RECOVERY_REQUIRED') return;

  const shopId = envelope.shopId;
  const payload = envelope.rawPayload;
  // orders/fulfilled carries the order itself; the fulfillment topics name it.
  const orderId = !payload || typeof payload !== 'object' ? undefined
    : 'order_id' in payload ? payload.order_id
      : envelope.eventType === 'orders/fulfilled' && 'id' in payload ? payload.id : undefined;
  const text = typeof orderId === 'string' ? orderId
    : typeof orderId === 'number' && Number.isSafeInteger(orderId) && orderId > 0 ? String(orderId) : '';
  const match = /^(?:gid:\/\/shopify\/Order\/)?([1-9][0-9]*)$/.exec(text);
  if (typeof shopId !== 'number' || !Number.isSafeInteger(shopId) || shopId <= 0 || !match) {
    throw new Error('ORDER_IDENTITY_RECOVERY_RETRYABLE');
  }
  await recoverOrderIdentityAfterCommit({ shopId, externalOrderNumericId: match[1] });
}


// App lifecycle
WebhookRouter.register({
  integration: 'shopify',
  eventType: 'app/uninstalled',
  handle: onShopifyAppUninstalled,
  // GH-979 C: receipt and durable verification intent commit together; the
  // Shopify-only worker performs all provider I/O after acknowledgement.
  receiptOnly: true,
});

// Billing (SHB-01, SHB-07) — Managed Pricing plan approvals/changes/cancellations
WebhookRouter.register({
  integration: 'shopify',
  eventType: 'app_subscriptions/update',
  handle: handleAppSubscriptionUpdate,
});

// Order Creations
WebhookRouter.register({
  integration: 'shopify',
  eventType: 'orders/create',
  handle: handleOrderCreated,
});

// Redundant with the fulfillments/* topics: ingests only a fulfillment they have not delivered (D6).
WebhookRouter.register({
  integration: 'shopify',
  eventType: 'orders/fulfilled',
  handle: handleOrderFulfillment,
  afterFailure: recoverFulfillmentIdentityAfterFailure,
});

// Order Paid
WebhookRouter.register({
  integration: 'shopify',
  eventType: 'orders/paid',
  handle: handleOrderPaid,
});

// Order Cancelled (INV-BLOCK-10a) — commercial cancellation ingress.
// Physical unwind of picked stock is INV-BLOCK-10b, not this handler.
WebhookRouter.register({
  integration: 'shopify',
  eventType: 'orders/cancelled',
  handle: handleOrderCancelled,
});

// Order amendments (SF-SMB-MERCHANT-STRESS-001). prepare records the receipt
// (which holds Pick/Pack) and locks the order; attribute reads a fresh Shopify
// snapshot outside the transaction; handle reconciles under the revision fence.
// Unresolved receipts are recovered by shopifyOrderUpdateRecovery.worker.
WebhookRouter.register({
  integration: 'shopify',
  eventType: 'orders/updated',
  prepare: prepareOrderUpdate,
  attribute: attributeOrderUpdate,
  handle: handleOrderUpdated,
});

// Fulfillment lifecycle (execution truth)
WebhookRouter.register({
  integration: 'shopify',
  eventType: 'fulfillments/create',
  handle: handleOrderFulfillment,
  afterFailure: recoverFulfillmentIdentityAfterFailure,
});

WebhookRouter.register({
  integration: 'shopify',
  eventType: 'fulfillments/update',
  handle: handleOrderFulfillment,
  afterFailure: recoverFulfillmentIdentityAfterFailure,
});

// Refunds (authoritative revenue regression)
WebhookRouter.register({
  integration: 'shopify',
  eventType: 'refunds/create',
  handle: handleRefundCreated,
});

/**
 * Inventory Synchronization
 * -------------------------
 * Real-time mirror of Shopify inventory levels.
 * Handler implementation intentionally separate.
 */

WebhookRouter.register({
  integration: 'shopify',
  eventType: 'inventory_levels/update',
  handle: handleInventoryLevelUpdate,
});

/**
 * INVENTORY ITEM METADATA UPDATE
 * -------------------------------
 * Shopify emits this when SKU metadata changes
 * (cost, weight, tracking flags, etc).
 *
 * Quantity changes are handled by inventory_levels/update.
 *
 * We intentionally do NOT reuse the quantity handler.
 * This preserves semantic correctness.
 */
WebhookRouter.register({
  integration: 'shopify',
  eventType: 'inventory_items/update',
  // S3-3: applies Shopify measurement metadata (weight, requires_shipping), fenced by updated_at.
  handle: handleInventoryItemUpdated,
});

// Catalog sync — new and updated Shopify products ingested automatically
WebhookRouter.register({
  integration: 'shopify',
  eventType: 'products/create',
  handle: handleProductCreated,
});

WebhookRouter.register({
  integration: 'shopify',
  eventType: 'products/update',
  handle: handleProductUpdated,
});

// GH-1262 A2.2: commercial soft-delete of mapped product parents.
WebhookRouter.register({
  integration: 'shopify',
  eventType: 'products/delete',
  handle: handleProductDeleted,
});

export async function shopifyWebhookHandler(
  req: Request,
  res: Response
) {
  const topic = req.headers['x-shopify-topic'];
  if (typeof topic === 'string' && ['customers/data_request', 'customers/redact', 'shop/redact'].includes(topic)) {
    return shopifyPrivacyWebhookHandler(req, res);
  }
  const envelope = ShopifyWebhookAdapter.toEnvelope(req);
  try {
    if (envelope.eventType === 'app/uninstalled') {
      await dispatchShopifyUninstallIngress(envelope);
    } else {
      await WebhookRouter.dispatch(envelope);
    }
    return res.status(200).json({ status: 'ok' });
  } catch (err: any) {
    /**
     * HANDLER FAILURE → 500 (CRITICAL)
     * ---------------------------------
     * Returning 500 signals Shopify to retry delivery.
     * Never return 200 on handler failure — Shopify will
     * not retry and the event is permanently lost.
     */
    console.error('[SHOPIFY_WEBHOOK_HANDLER_FAILED]', {
      error: err?.message,
    });
    return res.status(500).json({ status: 'error' });
  }
}

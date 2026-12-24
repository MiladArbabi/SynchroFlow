// apps/backend/src/api/shopify/handlers/handleOrderFulfillment.ts
import type { Knex } from 'knex';
import { WebhookEnvelope } from '../../../api/webhooks/types.js';
import db from '@lasyncro/backend-core/db.js';
import { ensureOrderIdentityExists }
  from '../../../services/order-identity-guard.service.js';

type ShopifyFulfillmentPayload = {
  id: string | number;
  order_id: string | number;
  status?: string | null;
  fulfillment_status?: string | null;
  updated_at?: string;
  created_at?: string;
};

type ShopifyFulfilledOrderPayload = { id: string | number; fulfillments: unknown[] };

/** Identifiers and shape only: fulfillment payloads carry the recipient and must never reach a log. */
function describePayload(payload: unknown) {
  const p = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
  return {
    fulfillmentId: p.id ?? null, orderId: p.order_id ?? null, status: p.fulfillment_status ?? p.status ?? null,
    lineCount: Array.isArray(p.line_items) ? p.line_items.length : null,
    hasCreatedAt: Boolean(p.created_at), hasUpdatedAt: Boolean(p.updated_at),
  };
}

/** `orders/fulfilled` carries the order itself, with its fulfillments inside. */
function isShopifyFulfilledOrder(payload: unknown): payload is ShopifyFulfilledOrderPayload {
  if (typeof payload !== 'object' || payload === null || 'order_id' in payload) return false;
  const { id, fulfillments } = payload as Record<string, unknown>;
  return /^(gid:\/\/shopify\/Order\/)?[1-9][0-9]*$/.test(String(id ?? '')) && Array.isArray(fulfillments);
}

function isShopifyFulfillmentPayload(
  payload: unknown
): payload is ShopifyFulfillmentPayload {
  return (
    typeof payload === 'object' &&
    payload !== null &&
    'id' in payload &&
    'order_id' in payload
  );
}

// ISS-RLS2: trx REQUIRED — see handleOrderCreated.ts header comment.
export async function handleOrderFulfillment(
  envelope: WebhookEnvelope,
  trx: Knex.Transaction
): Promise<void> {

  if (envelope.eventType === 'orders/fulfilled' && isShopifyFulfilledOrder(envelope.rawPayload)) {
    return handleFulfilledOrder(envelope, envelope.rawPayload, trx);
  }

  const rawPayload = envelope.rawPayload;

  /**
   * INGESTION TRACE
   * ----------------
   * Emits entry signal for webhook ingestion pipeline.
   * Enables operational debugging and replay tracing.
   */
  console.log('[ORDER_FULFILLMENT_HANDLER_ENTRY]', {
    shopDomain: envelope.shopDomain,
    eventId: envelope.eventId,
    hasPayload: !!envelope.rawPayload,
  });

  if (!isShopifyFulfillmentPayload(rawPayload)) {
    console.error('[FULFILLMENT_INGESTION_REJECTED][INVALID_PAYLOAD]', {
      receivedKeys: rawPayload ? Object.keys(rawPayload as any) : null
    });
    throw new Error('FULFILLMENT_INVALID_PAYLOAD');
  }

  const shopDomain = envelope.shopDomain;
  if (!shopDomain) {
    console.error('[FULFILLMENT_INGESTION_REJECTED][MISSING_SHOP_DOMAIN]');
    throw new Error('FULFILLMENT_MISSING_SHOP_DOMAIN');
  }

  const installation = await trx('shopify_app_installations')
    .where({ shop_domain: shopDomain })
    .select('shop_id')
    .first();

  if (!installation) {
    console.error('[FULFILLMENT_INGESTION_REJECTED][INSTALLATION_NOT_FOUND]', {
      shopDomain
    });
    throw new Error('FULFILLMENT_INSTALLATION_NOT_FOUND');
  }

  const shopId = installation.shop_id;

  /**
   * INGESTION EVENT-TIME ENFORCEMENT
   */
  const eventTime =
    (rawPayload as any).updated_at ??
    (rawPayload as any).created_at ??
    null;

  if (!eventTime) {
    throw new Error(
      '[EVENT_TIME_VIOLATION] Fulfillment missing event_time at ingestion'
    );
  }

  /**
   * INGESTION IDENTITY ENFORCEMENT
   */
  if (!envelope.eventId) {
    throw new Error(
      '[INGESTION_IDENTITY_VIOLATION] Missing external eventId'
    );
  }

  /**
   * FULFILLMENT IDENTITY GUARD
   * --------------------------
   * Fulfillment must never enter canonical layer
   * before baseline order exists.
   *
   * If identity missing:
   * - Fetch order via Shopify GraphQL
   * - Emit orders/sync
   *
   * Deterministic and replay-safe.
   */
  const externalOrderId = String(rawPayload.order_id);

  await ensureOrderIdentityExists(
    shopId,
    externalOrderId,
    trx
  );

  let domainEventId: number;
  /**
   * DOMAIN EVENT PAYLOAD NORMALIZATION (ID ONLY)
   * --------------------------------------------
   * DB constraint enforces:
   *   event_payload.id MUST NOT be gid://
   *
   * This is the ONLY enforced invariant.
   */
  const normalizedPayload = { ...(envelope.rawPayload as any) };

  /**
   * FULFILLMENT STATUS RESOLUTION (CRITICAL)
   * ----------------------------------------
   * Shopify provides:
   * - status → execution result ("success")
   * - fulfillment_status → order-level fulfillment state
   *
   * RULE:
   * - Prefer fulfillment_status if present
   * - Fallback to status ONLY if missing
   *
   * This ensures:
   * - correct semantic mapping
   * - stable downstream projection
   */
  const resolvedStatus =
    normalizedPayload.fulfillment_status ??
    normalizedPayload.status;

  if (!resolvedStatus) {
    console.error('[FULFILLMENT_STATUS_MISSING_INGESTION]', {
      eventId: envelope.eventId,
      ...describePayload(normalizedPayload),
    });

    throw new Error('[FULFILLMENT_STATUS_MISSING]');
  }

  /**
   * Normalize into single canonical field
   */
  normalizedPayload.status = resolvedStatus;

  /**
   * PAYLOAD SCHEMA ENFORCEMENT (MINIMAL CONTRACT)
   * ---------------------------------------------
   * Ensures required fields exist before entering domain_events.
   *
   * Prevents:
   * - invalid projection assumptions
   * - replay-time failures
   */
  if (!normalizedPayload.order_id) {
    console.error('[FULFILLMENT_SCHEMA_VIOLATION][MISSING_ORDER_ID]', {
      eventId: envelope.eventId,
      ...describePayload(normalizedPayload),
    });

    throw new Error('[FULFILLMENT_SCHEMA_INVALID]');
  }

  if (!normalizedPayload.id) {
    console.error('[FULFILLMENT_SCHEMA_VIOLATION][MISSING_FULFILLMENT_ID]', {
      eventId: envelope.eventId,
      ...describePayload(normalizedPayload),
    });

    throw new Error('[FULFILLMENT_SCHEMA_INVALID]');
  }

  if (
    typeof normalizedPayload.id === 'string' &&
    normalizedPayload.id.startsWith('gid://')
  ) {
    normalizedPayload.id = normalizedPayload.id.split('/').pop();
  }

  await trx.raw('SAVEPOINT order_fulfilled_domain_event');
  try {
    const result = await trx('domain_events')
      .insert({
        shop_id: shopId,
        /**
         * DOMAIN EVENT TYPE ALIGNMENT
         * ---------------------------
         * Must match projection handler:
         *   handleOrdersFulfilled → 'orders/fulfilled'
         *
         * Mismatch breaks rebuild determinism.
         */
        event_type: 'orders/fulfilled',
        event_payload: normalizedPayload,
        event_time: new Date(eventTime),
        event_version: 1,
        /**
         * EXTERNAL EVENT ID NORMALIZATION (CRITICAL)
         * ------------------------------------------
         * DB constraint: external_event_id must NOT contain gid://
         *
         * Shopify sends GIDs → must normalize before persistence
         * to prevent hard DB failures and ingestion loss.
         */
        external_event_id: (() => {
          let id = String(envelope.eventId);

          if (id.startsWith('gid://')) {
            id = id.split('/').pop()!;
          }

          return id;
        })(),
      })
      .returning('id');

    domainEventId = result[0].id ?? result[0];
    await trx.raw('RELEASE SAVEPOINT order_fulfilled_domain_event');
    
  } catch (error: any) {
    await trx.raw('ROLLBACK TO SAVEPOINT order_fulfilled_domain_event');
    await trx.raw('RELEASE SAVEPOINT order_fulfilled_domain_event');

    /**
     * DUPLICATE DELIVERY HANDLING
     * ---------------------------
     * Unique constraint:
     * (shop_id, external_event_id)
     */
    if (error?.code === '23505') {

      console.warn('[DOMAIN_EVENT_DUPLICATE]', {
        shopId,
        externalEventId: envelope.eventId,
        eventType: 'orders/fulfilled',
      });

      return; // Do NOT enqueue duplicate
    }

    throw error;
  }
}

/**
 * D6 — `orders/fulfilled` is the redundant topic: `fulfillments/create` and `fulfillments/update` report every
 * fulfillment, and all three are registered and repaired as one required set. It says nothing about stock or status
 * by itself, so nothing is derived from the order. Only a fulfillment in it that LaSyncro has not recorded is
 * ingested, exactly as its own topic would have been: recording it twice changes nothing.
 */
async function handleFulfilledOrder(
  envelope: WebhookEnvelope,
  order: ShopifyFulfilledOrderPayload,
  trx: Knex.Transaction
): Promise<void> {
  const orderId = String(order.id).split('/').pop()!;
  const idOf = (fulfillment: any) => String(fulfillment?.id ?? '').split('/').pop()!;
  const fulfillments = order.fulfillments.filter((f) => idOf(f)) as Array<Record<string, unknown>>;
  const recorded = new Set((fulfillments.length === 0 || !envelope.shopId ? [] : await trx('order_line_shopify_fulfillments')
    .where({ shop_id: envelope.shopId }).whereIn('shopify_fulfillment_id', fulfillments.map(idOf))
    .distinct().pluck('shopify_fulfillment_id')).map(String));
  const missing = fulfillments.filter((fulfillment) => !recorded.has(idOf(fulfillment)));

  console.log('[ORDER_FULFILLED_RECEIVED]', {
    eventId: envelope.eventId, shopDomain: envelope.shopDomain, orderId,
    fulfillmentCount: fulfillments.length, notRecordedYet: missing.map(idOf),
  });

  for (const fulfillment of missing) {
    await handleOrderFulfillment({
      ...envelope,
      eventType: 'fulfillments/create',
      eventId: `orders_fulfilled:${idOf(fulfillment)}:${fulfillment.updated_at ?? fulfillment.created_at ?? ''}`,
      rawPayload: { ...fulfillment, order_id: orderId },
    }, trx);
  }
}

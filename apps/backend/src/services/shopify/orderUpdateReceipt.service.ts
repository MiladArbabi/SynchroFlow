import { lockShopifyAdminCredentialRotation } from './shopifyAdminCredential.repository.js';
import { lockShopifyUninstallHoldGuard } from './shopifyUninstallVerification.repository.js';
import type { Knex } from 'knex';
import db, { systemQuery, withTenant } from '@lasyncro/backend-core/db.js';
import {
  FOLLOW_UP_EVENT_TYPES,
  REFUND_RECONCILE_EVENT,
  isCommercialRecordSettled,
  refundEvidenceCovers,
  resolveUnstampedRefunds,
  unresolvedAlert,
} from './shopifyOrderFollowUp.service.js';

const PENDING_ORDER_UPDATE_SQL = `
    FROM external_order_identity_map eim
    JOIN integration_webhook_events e
      ON e.shop_id = eim.shop_id
      AND e.payload->>'admin_graphql_api_id' =
          'gid://shopify/Order/' || eim.external_order_id
    WHERE eim.platform = 'shopify'
      AND e.integration = 'shopify'
      AND e.event_type = 'orders/updated'
      AND e.verified = true
      AND e.processing_status IN ('received', 'failed')`;

export function pendingShopifyOrderUpdateSql(
  alias: 'o' | 'amendment_order'
): string {
  return `EXISTS (
    SELECT 1 ${PENDING_ORDER_UPDATE_SQL}
      AND eim.shop_id = ${alias}.shop_id
      AND eim.lasyncro_order_id = ${alias}.lasyncro_order_id
  )`;
}

/** The same rule for a whole shop, bound to one shop ID: read the receipts once, not once per order. */
export const PENDING_SHOPIFY_ORDER_IDS_SQL =
  `SELECT eim.lasyncro_order_id ${PENDING_ORDER_UPDATE_SQL} AND eim.shop_id = ?`;

/**
 * SF-SMB-MERCHANT-STRESS-001 — automatic recovery of unresolved orders/updated
 * receipts.
 *
 * A failed receipt holds its order (above) and, once Shopify stops
 * redelivering, nothing else resolves it. Recovery re-reads a fresh Shopify
 * snapshot and re-runs the shipped orders/updated route (prepare → handle)
 * under the same receipt-then-order lock order as the webhook router, so
 * reconcileShopifyOrderAmendment's revision fence keeps every effect exactly
 * once.
 *
 * A receipt is resolved only when the snapshot that was successfully applied
 * covers it (payload updated_at <= snapshot updatedAt). Newer receipts stay
 * unresolved. Any failure rolls back and leaves receipts and the hold intact;
 * age never resolves anything — it only raises an operator alert.
 */
export const SHOPIFY_ORDER_UPDATE_RECOVERY = {
  /** A failed receipt younger than this is left to Shopify's own redelivery. */
  graceMs: 10 * 60_000,
  /** A 'received' receipt older than this was abandoned mid-processing. */
  receivedStaleMs: 15 * 60_000,
  /** Unresolved receipts older than this raise one operator alert each. */
  alertAfterMs: 60 * 60_000,
  /**
   * Minimum interval between recovery attempts for one order, across every
   * runtime instance (durable claim on the receipt rows, see claimOrder).
   */
  retryIntervalMs: 30 * 60_000,
  /** Orders recovered per tenant per cycle (bounds provider reads per cycle). */
  ordersPerShop: 5,
  /** Tenants visited per cycle. */
  shopsPerCycle: 50,
} as const;

type Attribute = (envelope: any) => Promise<unknown>;

export type OrderUpdateRecoveryResult = {
  examined: number;
  resolved: number;
  failed: number;
  alerted: number;
};

const ORDER_GID = /^gid:\/\/shopify\/Order\/[1-9]\d*$/;

function unresolvedCandidates(trx: any, shopId: number, now: Date) {
  const failedBefore = new Date(now.getTime() - SHOPIFY_ORDER_UPDATE_RECOVERY.graceMs);
  const receivedBefore = new Date(now.getTime() - SHOPIFY_ORDER_UPDATE_RECOVERY.receivedStaleMs);
  return trx('integration_webhook_events')
    .where({ shop_id: shopId, integration: 'shopify', verified: true })
    .where((q: any) => q
      // Shopify's own redelivery gets the grace window for its receipts.
      .where((u: any) => u.where('event_type', 'orders/updated').where((s: any) => s
        .where((f: any) => f.where('processing_status', 'failed').where('received_at', '<=', failedBefore))
        .orWhere((r: any) => r.where('processing_status', 'received').where('received_at', '<=', receivedBefore))))
      // Our own follow-up requests have no other processor: due immediately, and they never hold an order.
      .orWhere((o: any) => o.whereIn('event_type', [...FOLLOW_UP_EVENT_TYPES])
        .whereIn('processing_status', ['failed', 'received'])));
}

/**
 * Durable recovery attempt stamp, kept in the receipt's own processing_error
 * (no schema change): 'recovery:<ISO time> <reason>'. Shopify redelivery
 * (recordReceived / markFailed) overwrites it, which is correct — a fresh
 * provider attempt happened.
 */
const LAST_ATTEMPT_SQL = `(CASE WHEN processing_error ~ '^recovery:[^ ]+ '
  THEN substring(processing_error from '^recovery:([^ ]+) ')::timestamptz END)`;
const stamp = (now: Date, reason: string) => `recovery:${now.toISOString()} ${reason}`.slice(0, 500);

function due(q: any, now: Date) {
  const retryBefore = new Date(now.getTime() - SHOPIFY_ORDER_UPDATE_RECOVERY.retryIntervalMs);
  return q.whereRaw(`(${LAST_ATTEMPT_SQL} IS NULL OR ${LAST_ATTEMPT_SQL} <= ?)`, [retryBefore]);
}

/**
 * Claim one order's due receipts. The eligibility predicate is evaluated on the
 * updated rows themselves, so under concurrent runtimes PostgreSQL re-checks it
 * after the row lock and only one instance claims the order per interval.
 */
async function claimOrder(shopId: number, orderGid: string, now: Date): Promise<number[]> {
  return withTenant(shopId, async (trx) => {
    const rows = await due(unresolvedCandidates(trx, shopId, now), now)
      .whereRaw(`payload->>'admin_graphql_api_id' = ?`, [orderGid])
      .update({ processing_error: stamp(now, 'claimed') })
      .returning('id');
    return rows.map((r: { id: number }) => r.id);
  });
}

const alertKey = (receiptId: number) => `shopify_order_update:${receiptId}`;

/** Resolve receipts' alerts together with the receipts. */
const clearAlerts = (trx: Knex.Transaction, shopId: number, ids: number[], now: Date) => trx('alerts')
  .where({ shop_id: shopId, is_active: true })
  .whereIn('alert_key', ids.map(alertKey))
  .update({ is_active: false, resolved_at: now, updated_at: now });

async function raiseUnresolvedAlerts(
  shopId: number,
  orderGid: string,
  now: Date
): Promise<number> {
  const alertBefore = new Date(now.getTime() - SHOPIFY_ORDER_UPDATE_RECOVERY.alertAfterMs);
  return withTenant(shopId, async (trx) => {
    const stale = await unresolvedCandidates(trx, shopId, now)
      .whereRaw(`payload->>'admin_graphql_api_id' = ?`, [orderGid])
      .where('received_at', '<=', alertBefore)
      .select('id', 'event_type');
    if (stale.length === 0) return 0;
    const identity = await trx('external_order_identity_map')
      .where({ shop_id: shopId, platform: 'shopify', external_order_id: orderGid.split('/').pop() })
      .first('lasyncro_order_id');
    const inserted = await trx('alerts')
      .insert(stale.map((row: { id: number; event_type: string }) => ({
        shop_id: shopId,
        alert_key: alertKey(row.id),
        source: 'shopify_order_update',
        severity: 'warning',
        ...unresolvedAlert(row.event_type),
        entity_id: identity?.lasyncro_order_id ?? null,
        entity_type: 'order',
        revenue_impact: null,
        is_active: true,
        category: 'data_trust',
        audience: 'operator',
        created_at: now,
        updated_at: now,
      })))
      .onConflict(['shop_id', 'alert_key'])
      .ignore()
      .returning('id');
    return inserted.length;
  });
}

export async function recoverShopifyOrderUpdatesForShop(
  shopId: number,
  options: { now?: Date; attribute?: Attribute } = {}
): Promise<OrderUpdateRecoveryResult> {
  const now = options.now ?? new Date();
  const result: OrderUpdateRecoveryResult = { examined: 0, resolved: 0, failed: 0, alerted: 0 };
  // Lazy: the route modules import WMS services that import this module.
  const route = await import('../../api/shopify/handlers/handleOrderUpdated.js');
  const attribute: Attribute = options.attribute ?? route.attributeOrderUpdate;

  const located = await withTenant(shopId, async (trx) => {
    // Held orders and commercial follow-ups are queued separately, each least recently attempted first, so an
    // order that keeps failing moves behind every other due one. Follow-ups always get the first slot, then
    // held orders: neither kind can starve the other.
    const queue = async (holdsOrder: boolean): Promise<Array<{ order_gid: string }>> =>
      due(unresolvedCandidates(trx, shopId, now), now)
        .select(trx.raw(`payload->>'admin_graphql_api_id' AS order_gid`))
        .groupByRaw(`payload->>'admin_graphql_api_id'`)
        .havingRaw(`bool_or(event_type = 'orders/updated') = ?`, [holdsOrder])
        .orderByRaw(`MAX(${LAST_ATTEMPT_SQL}) ASC NULLS FIRST, MIN(received_at) ASC`)
        .limit(SHOPIFY_ORDER_UPDATE_RECOVERY.ordersPerShop);
    const held = await queue(true);
    const [reserved, ...followUps] = await queue(false);
    const orders = [...(reserved ? [reserved] : []), ...held, ...followUps]
      .slice(0, SHOPIFY_ORDER_UPDATE_RECOVERY.ordersPerShop);
    const installation = await trx('shopify_app_installations')
      .where({ shop_id: shopId })
      .whereNull('uninstalled_at')
      .first('shop_domain');
    return {
      orders, reservedGid: reserved?.order_gid, shopDomain: installation?.shop_domain as string | undefined,
    };
  });

  for (const { order_gid: orderGid } of located.orders) {
    if (typeof orderGid !== 'string' || !ORDER_GID.test(orderGid)) continue;
    const claimed = await claimOrder(shopId, orderGid, now);
    if (claimed.length === 0) continue; // another runtime holds this order's attempt
    result.examined += 1;
    let stopShop = false;

    try {
      if (!located.shopDomain) {
        stopShop = true;
        throw new Error('SHOPIFY_ORDER_UPDATE_AUTHORITY_UNAVAILABLE');
      }

      // Refunded units on an order never stamped are already owned by its refund rows: no provider read.
      const settleUnstamped = (agreements?: any[]) => withTenant(shopId, async (trx) => {
        const ids = await resolveUnstampedRefunds(trx, shopId, orderGid, claimed, agreements);
        if (ids?.length) await clearAlerts(trx, shopId, ids, now);
        return ids;
      });
      const withoutRead = await settleUnstamped();
      if (withoutRead) {
        result.resolved += withoutRead.length;
        continue;
      }

      // Ask Shopify for a snapshot at least as new as the oldest unresolved receipt.
      const pendingRows = await withTenant(shopId, (trx) => unresolvedCandidates(trx, shopId, now)
        .whereRaw(`payload->>'admin_graphql_api_id' = ?`, [orderGid])
        .select('event_type', trx.raw(`payload->>'updated_at' AS updated_at`)))
        .then((rows) => rows as Array<{ event_type: string; updated_at: string | null }>);
      // A refund request states no revision: Shopify need not advance updatedAt for a refund.
      const floor = pendingRows
        .map((r) => r.updated_at)
        .filter((v): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v)))
        .sort((a, b) => Date.parse(a) - Date.parse(b))[0]
        ?? (pendingRows.every((r) => r.event_type === REFUND_RECONCILE_EVENT) ? new Date(0).toISOString() : undefined);
      if (!floor) throw new Error('SHOPIFY_ORDER_UPDATE_INVALID_IDENTITY');

      const envelope = {
        integration: 'shopify',
        eventType: 'orders/updated',
        eventId: `recovery:${orderGid}`,
        shopId,
        shopDomain: located.shopDomain,
        verified: true,
        receivedAt: now,
        rawPayload: { admin_graphql_api_id: orderGid, updated_at: floor },
      };

      // Provider read happens outside any transaction, as in the webhook router.
      // Any provider failure (including throttling) ends this tenant's reads
      // for the cycle; the order retries after retryIntervalMs. The reserved follow-up slot is the exception,
      // so a follow-up that cannot be read never delays held orders.
      stopShop = orderGid !== located.reservedGid;
      const source = await attribute(envelope) as { snapshot?: { updatedAt?: string } } | undefined;
      stopShop = false;
      const appliedAt = Date.parse(String(source?.snapshot?.updatedAt));
      if (!Number.isFinite(appliedAt)) throw new Error('SHOPIFY_ORDER_UPDATE_SOURCE_UNAVAILABLE');

      // An amount-only refund on a never-stamped order only needed the read: nothing to reconcile.
      const afterRead = await settleUnstamped((source as any).agreements);
      result.resolved += afterRead?.length ?? 0;

      if (!afterRead) result.resolved += await withTenant(shopId, async (trx) => {
        await lockShopifyAdminCredentialRotation(trx, shopId);
        await lockShopifyUninstallHoldGuard(trx, shopId);
        // Receipt locks precede the order after the shared authority guards.

        const receipts = await unresolvedCandidates(trx, shopId, now)
          .whereRaw(`payload->>'admin_graphql_api_id' = ?`, [orderGid])
          .orderBy('id')
          .forUpdate()
          .select('id', 'event_type', trx.raw(`payload->>'updated_at' AS updated_at`));
        if (receipts.length === 0) return 0; // resolved concurrently

        await route.prepareOrderUpdate(envelope as any, trx);
        const outcome = await route.applyOrderUpdate(envelope as any, trx, source);
        const settled = isCommercialRecordSettled(outcome);
        const refundsSeen = settled && receipts.some((r: { event_type: string }) => r.event_type === REFUND_RECONCILE_EVENT)
          && await refundEvidenceCovers(trx, shopId, orderGid, (source as any).agreements);

        const covered = receipts
          .filter((r: { event_type: string; updated_at: string | null }) => {
            if (r.event_type === REFUND_RECONCILE_EVENT) return refundsSeen;
            if (r.event_type !== 'orders/updated' && !settled) return false;
            return Number.isFinite(Date.parse(String(r.updated_at))) && Date.parse(String(r.updated_at)) <= appliedAt;
          })
          .map((r: { id: number }) => r.id);
        if (covered.length === 0) return 0;

        await trx('integration_webhook_events')
          .where({ shop_id: shopId })
          .whereIn('id', covered)
          .update({ processing_status: 'processed', processing_error: null });
        await clearAlerts(trx, shopId, covered, now);
        return covered.length;
      });

      // Follow-ups this pass could not settle wait the normal retry interval.
      await withTenant(shopId, (trx) => trx('integration_webhook_events')
        .where({ shop_id: shopId })
        .whereIn('id', claimed)
        .whereIn('event_type', [...FOLLOW_UP_EVENT_TYPES])
        .whereIn('processing_status', ['failed', 'received'])
        .update({ processing_error: stamp(now, 'evidence pending') }));
    } catch (error) {
      result.failed += 1;
      const reason = error instanceof Error ? error.message : 'unknown';
      await withTenant(shopId, (trx) => trx('integration_webhook_events')
        .where({ shop_id: shopId })
        .whereIn('id', claimed)
        .whereIn('processing_status', ['failed', 'received'])
        .update({ processing_error: stamp(now, reason) }))
        .catch(() => undefined); // the claim stamp already defers the retry
      console.warn('[SHOPIFY_ORDER_UPDATE_RECOVERY_DEFERRED]', { shopId, error: reason });
    }

    try {
      result.alerted += await raiseUnresolvedAlerts(shopId, orderGid, now);
    } catch (error) {
      console.error('[SHOPIFY_ORDER_UPDATE_RECOVERY_ALERT_FAILED]', {
        shopId,
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
    if (stopShop) break;
  }

  return result;
}

let shopCursor = 0;

/**
 * One cross-tenant pass over tenants with a live Shopify installation, through
 * the existing list_shopify_billed_tenants() locator. Errors in one tenant never
 * stop the pass.
 */
export async function runShopifyOrderUpdateRecoveryCycle(
  options: { now?: Date; attribute?: Attribute; shouldStop?: () => boolean } = {}
): Promise<OrderUpdateRecoveryResult> {
  const located = await systemQuery(db.raw('SELECT shop_id FROM public.list_shopify_billed_tenants()'));
  const total: OrderUpdateRecoveryResult = { examined: 0, resolved: 0, failed: 0, alerted: 0 };
  const all = (located.rows as Array<{ shop_id: number }>)
    .map((r) => Number(r.shop_id))
    .filter((id) => Number.isInteger(id) && id > 0)
    .sort((a, b) => a - b);
  // Rotating window: the per-cycle bound never starves tenants beyond it.
  const start = all.findIndex((id) => id > shopCursor);
  const ordered = start <= 0 ? all : [...all.slice(start), ...all.slice(0, start)];
  const shops = ordered.slice(0, SHOPIFY_ORDER_UPDATE_RECOVERY.shopsPerCycle);
  shopCursor = shops.length < all.length ? shops[shops.length - 1] : 0;

  for (const shopId of shops) {
    if (options.shouldStop?.()) break;
    try {
      const r = await recoverShopifyOrderUpdatesForShop(shopId, options);
      total.examined += r.examined;
      total.resolved += r.resolved;
      total.failed += r.failed;
      total.alerted += r.alerted;
    } catch (error) {
      console.error('[SHOPIFY_ORDER_UPDATE_RECOVERY_SHOP_FAILED]', {
        shopId,
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
  }
  return total;
}

// apps/backend/src/api/alerts/alerts.controller.ts

import { Request, Response } from 'express';
import db from '@lasyncro/backend-core/db.js';
import { resolveTier } from '../../middleware/require-entitlement.middleware.js';
import { standardContextForTier } from '@lasyncro/commercial-policy';
import { resolveCommercialActionContext } from '../../services/alerts/resolveCommercialActionContext.js';
import { resolveAlertAction, type AlertAction, type AlertActionInput } from '../../services/alerts/alertActionResolver.js';
import { foundationalLowStock, lowStockAlertAction } from '../../services/alerts/lowStockAlertAction.js';
import { isActionAllowed } from '../../services/permissions/permissionCache.service.js';
import { retireResolvedAlerts } from '../../services/alerts/operationalAlertLifecycle.js';

/** Owner-ratified financial visibility: fails closed; same per-role check as requireAction. */
async function canReadSensitiveFinances(req: Request): Promise<boolean> {
  const shopId = req.user?.shopId;
  const roles = req.user?.roles;
  if (!shopId || !Array.isArray(roles) || roles.length === 0) return false;
  for (const role of roles) {
    if (await isActionAllowed(shopId, 'finances:sensitive:read', role)) return true;
  }
  return false;
}

/** Stock reorder alerts store revenue_impact = unit_cost x suggested qty (purchase spend). */
function isCostDerivedImpact(alert: { category?: unknown; alert_type?: unknown }): boolean {
  return alert.category === 'stock_reorder' || alert.alert_type === 'stockout_risk';
}

/**
 * ALERTS CONTROLLER
 * -----------------
 * Endpoints:
 *   GET  /api/v1/alerts                  — ranked inbox, tab-aware
 *   POST /api/v1/alerts/:id/acknowledge  — operator marks seen (stays in Inbox, muted)
 *   POST /api/v1/alerts/:id/snooze       — park until { until: ISO } timestamp
 *   POST /api/v1/alerts/:id/resolve      — owner/admin manual resolve
 *   POST /api/v1/alerts/:id/dismiss      — DEPRECATED 410; use acknowledge
 *
 * Tab → query mapping:
 *   inbox    (default) : is_active=true AND (snoozed_until IS NULL OR snoozed_until <= now())
 *   snoozed            : is_active=true AND snoozed_until > now()
 *   resolved           : resolved_at IS NOT NULL
 */

const ALERT_SELECT = [
  'id', 'alert_key', 'source', 'alert_type', 'severity',
  'title', 'message', 'entity_id', 'entity_type', 'revenue_impact',
  'category', 'audience',
  'is_active', 'dismissed_at', 'resolved_at',
  'acknowledged_at', 'acknowledged_by', 'snoozed_until',
  'escalated_at', 'rule_id',
  'treatment',
  'created_at', 'updated_at',
] as const;

/**
 * STOCK-PROTECT-03 Slice 3A: attaches the derived `action` field for
 * alert_type='stock_protection' rows via the shared, pure
 * alertActionResolver. Every other alert_type gets action=null — their
 * routing stays owned by the frontend's existing ALERT_ROUTE_MAP fallback
 * until a later slice migrates them too. `commercialContext` is resolved
 * ONCE per request (below), never per row.
 */
function withStockProtectionAction<T extends AlertActionInput>(
  alert: T,
  commercialContext: ReturnType<typeof resolveCommercialActionContext>,
): T & { action: AlertAction | { route: string; label: string } | null } {
  if (alert.alert_type !== 'stock_protection') {
    // INV-01: stock alerts get a destination this shop's plan can open.
    return { ...alert, action: lowStockAlertAction(alert, commercialContext) };
  }
  return { ...alert, action: resolveAlertAction(alert, commercialContext) };
}

// ─── GET /api/v1/alerts ────────────────────────────────────────────────────

export const httpGetAlerts = async (req: Request, res: Response) => {
  try {
    const shopId = req.user?.shopId;
    if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

    const status = (req.query.status as string) ?? 'inbox';
    const limit  = Math.min(50, Math.max(1, parseInt(req.query.limit as string) || 50));
    const alertType = req.query.alert_type as string | undefined;
    // STOCK-PROTECT-03 Slice 3A: resolved ONCE per request, not per row.
    const commercialContext = resolveCommercialActionContext(standardContextForTier(resolveTier(req)));
    const { alerts, capped, lowStock } = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      // D4-B: the inbox shows outstanding work, whichever path resolved the rest.
      await retireResolvedAlerts(trx, shopId);
      const q = trx('alerts')
        .where({ shop_id: shopId })
        .modify((qb) => {
          if (alertType) qb.where({ alert_type: alertType });
        })
        .orderByRaw(`
          CASE severity
            WHEN 'critical' THEN 1
            WHEN 'warning'  THEN 2
            WHEN 'info'     THEN 3
            ELSE 4
          END,
          revenue_impact DESC NULLS LAST,
          created_at DESC
        `)
        .limit(limit)
        .select(...ALERT_SELECT);

      // Tab-aware filtering — mirrors ModuleTabBar tabs
      if (status === 'snoozed') {
        q.where({ is_active: true })
         .whereNotNull('snoozed_until')
         .whereRaw('snoozed_until > now()');
      } else if (status === 'resolved') {
        q.whereNotNull('resolved_at');
      } else {
        // inbox: active, not currently snoozed
        q.where({ is_active: true })
         .whereRaw('(snoozed_until IS NULL OR snoozed_until <= now())');
      }

      /**
       * AUDIENCE FILTER
       * ---------------
       * Operators only see warehouse_floor alerts — they have no lever
       * to pull on revenue, margin, stock, or supplier intelligence.
       * owner/admin see all audiences.
       * Enforced server-side — not bypassable via client filters.
       */
      const rolesRaw = req.user?.roles ?? [];
      const roles    = Array.isArray(rolesRaw) ? rolesRaw : [rolesRaw];
      const isOperator = !roles.includes('owner') && !roles.includes('admin');
      if (isOperator) {
        q.where(function () {
          this.where({ audience: 'operator' }).orWhere({ audience: 'all' });
        });
      }

      const rows = await q;
      // D4: read the limit before later filtering can shrink the page.
      return { alerts: rows, capped: rows.length >= limit, lowStock: await foundationalLowStock(trx, shopId, rows, commercialContext) };
    });

    const costVisible = await canReadSensitiveFinances(req);
    const data = alerts
      // INV-02: below Growth, an item in the shop's low-stock alert is not listed twice.
      .filter((alert) => alert.alert_type !== 'stock_protection' || lowStock.get(alert.entity_id) !== null)
      .map((alert) => (costVisible || !isCostDerivedImpact(alert) ? alert : { ...alert, revenue_impact: null }))
      .map((alert) => withStockProtectionAction(alert, commercialContext))
      // INV-02: below Growth, a low item's alert opens the item.
      .map((alert) => ({ ...alert, ...(alert.alert_type === 'stock_protection' ? lowStock.get(alert.entity_id) ?? undefined : undefined) }));

    return res.status(200).json({
      data,
      meta: { total: data.length, status, capped },
    });

  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[ALERTS_FETCH_FAILED]', { error: message });
    return res.status(500).json({ error: `Failed to fetch alerts: ${message}` });
  }
};

// ─── POST /api/v1/alerts/:id/acknowledge ──────────────────────────────────

export const httpAcknowledgeAlert = async (req: Request, res: Response) => {
  try {
    const shopId = req.user?.shopId;
    const userId = req.user?.userId;
    if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

    const { alertId } = req.params;

    let notFound = false;

    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const updated = await trx('alerts')
        .where({ id: alertId, shop_id: shopId })
        .whereNull('acknowledged_at')
        .update({
          acknowledged_at: trx.fn.now(),
          acknowledged_by: userId ?? null,
          updated_at:      trx.fn.now(),
        });

      if (updated === 0) {
        const exists = await trx('alerts')
          .where({ id: alertId, shop_id: shopId })
          .first('id');
        if (!exists) notFound = true;
      }
    });

    if (notFound) return res.status(404).json({ error: 'Alert not found' });
    return res.status(200).json({ message: 'Alert acknowledged' });

  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[ALERT_ACKNOWLEDGE_FAILED]', { error: message });
    return res.status(500).json({ error: `Failed to acknowledge alert: ${message}` });
  }
};

// ─── POST /api/v1/alerts/:id/snooze ───────────────────────────────────────

export const httpSnoozeAlert = async (req: Request, res: Response) => {
  try {
    const shopId = req.user?.shopId;
    if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

    const { alertId } = req.params;
    const { until } = req.body as { until?: string };

    if (!until || isNaN(Date.parse(until))) {
      return res.status(400).json({ error: '`until` must be a valid ISO timestamp' });
    }

    const snoozeUntil = new Date(until);
    if (snoozeUntil <= new Date()) {
      return res.status(400).json({ error: '`until` must be in the future' });
    }

    let notFound = false;

    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const updated = await trx('alerts')
        .where({ id: alertId, shop_id: shopId })
        .update({
          snoozed_until: snoozeUntil,
          updated_at:    trx.fn.now(),
        });

      if (updated === 0) notFound = true;
    });

    if (notFound) return res.status(404).json({ error: 'Alert not found' });
    return res.status(200).json({ message: 'Alert snoozed', until });

  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[ALERT_SNOOZE_FAILED]', { error: message });
    return res.status(500).json({ error: `Failed to snooze alert: ${message}` });
  }
};

// ─── POST /api/v1/alerts/:id/resolve ──────────────────────────────────────

export const httpResolveAlert = async (req: Request, res: Response) => {
  try {
    const shopId  = req.user?.shopId;
    const roles   = req.user?.roles ?? [];
    if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

    // Manual resolve is owner/admin only — operators use acknowledge
    const canResolve = roles.includes('owner') || roles.includes('admin');
    if (!canResolve) {
      return res.status(403).json({ error: 'Only owners and admins can manually resolve alerts' });
    }

    const { alertId } = req.params;

    let notFound = false;

    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const updated = await trx('alerts')
        .where({ id: alertId, shop_id: shopId })
        .update({
          resolved_at: trx.fn.now(),
          is_active:   false,
          updated_at:  trx.fn.now(),
        });

      if (updated === 0) notFound = true;
    });

    if (notFound) return res.status(404).json({ error: 'Alert not found' });
    return res.status(200).json({ message: 'Alert resolved' });

  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[ALERT_RESOLVE_FAILED]', { error: message });
    return res.status(500).json({ error: `Failed to resolve alert: ${message}` });
  }
};

// ─── POST /api/v1/alerts/:id/dismiss — DEPRECATED ─────────────────────────

/**
 * DEPRECATED — B-05 / KI-2
 * -------------------------
 * dismiss set is_active=false but the aggregator re-upserted is_active=true
 * on every snapshot cycle, making dismissed alerts silently reappear.
 * Replaced by acknowledge (operator) + auto-resolve (system) + resolve (owner).
 * Returns 410 Gone to surface the deprecation clearly on any stale callers.
 */
export const httpDismissAlert = async (_req: Request, res: Response) => {
  return res.status(410).json({
    error: 'dismiss is retired — use POST /:id/acknowledge or /:id/resolve',
  });
};
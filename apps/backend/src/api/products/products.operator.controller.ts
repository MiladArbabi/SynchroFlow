// apps/backend/src/api/products/products.operator.controller.ts
import { Request, Response } from 'express';
import { getProductsOperatorSummary } from '../../services/products-operator/ProductsOperatorSummary.provider.js';
import { isActionAllowed } from '../../services/permissions/permissionCache.service.js';
import {
  FT2DateRangePreset,
  resolveFt2PeriodFromPreset,
  getFt2Period,
} from '@lasyncro/backend-core/utils/ft2Period.js';
import { isValidTier } from '@lasyncro/backend-core/config/tiers.js';
import { tierDataWindowSince } from '@lasyncro/backend-core/utils/tierDataWindow.js';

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

/**
 * GET /api/v1/modules/products/operator-summary
 * ----------------------------------------------
 * Purpose-built operator surface for Products module.
 *
 * Returns actionable operator data — sellability, dead weight,
 * catalog drift, and top returned variants.
 *
 * DESIGN CONTRACT:
 * - No FTEP constraints — direct operator surface
 * - Authenticated + shop-scoped
 * - Period-aware via FT2 date range
 * - Read-only — never mutates
 */
export async function getProductsOperatorSummaryHandler(
  req: Request,
  res: Response
): Promise<void> {
  try {
    const shopId = req.user?.shopId;
    if (!shopId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    // P0-A3-4: the commercial gate moved OUT of this controller and onto the
    // route, as requireCapability('inventory.core'). The private tier check that
    // lived here bypassed the shared capability engine and answered a
    // non-canonical denial body; denial is now the canonical
    // COMMERCIAL_ACCESS_DENIED contract emitted by the shared middleware.
    //
    // `tier` is still resolved below, but ONLY as business logic for the history
    // window — never as an access decision.
    const rawTier = req.user?.tier;
    const tier = isValidTier(rawTier) ? rawTier : 'starter';

    const preset = req.query.preset as FT2DateRangePreset | undefined;
    const period = preset
      ? preset === 'custom'
        ? resolveFt2PeriodFromPreset({
            preset: 'custom',
            from: String(req.query.from),
            to: String(req.query.to),
          })
        : resolveFt2PeriodFromPreset({ preset })
      : getFt2Period();

    const windowSince = tierDataWindowSince(tier);
    const clampedPeriod = windowSince && new Date(period.from) < windowSince
      ? { from: windowSince.toISOString(), to: period.to }
      : period;
    const summary = await getProductsOperatorSummary({ shopId, period: clampedPeriod });

    // Owner-ratified: margin-at-risk and cost coverage are owner/admin only.
    // Dead capital and inventory value are unit_cost x available_quantity valuations.
    res.status(200).json((await canReadSensitiveFinances(req)) ? summary : {
      ...summary,
      finances: null,
      demand: summary.demand ? { ...summary.demand, dead_capital_value: null, total_inventory_value: null } : summary.demand,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[PRODUCTS_OPERATOR_SUMMARY_FAILED]', { error: message });
    res.status(500).json({ error: message });
  }
}

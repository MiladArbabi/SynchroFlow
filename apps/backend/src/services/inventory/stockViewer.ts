import type { Request } from 'express';
import { standardContextForTier } from '@lasyncro/commercial-policy';
import { resolveTier } from '../../middleware/require-entitlement.middleware.js';
import { resolveCommercialActionContext } from '../alerts/resolveCommercialActionContext.js';
import type { StockViewer } from './stockSupply.service.js';

/** Who is looking: decides which stock fields and actions the server returns. */
export function stockViewerOf(req: Request): StockViewer {
  const canPurchase = (req.user?.roles ?? []).some((role) => role === 'owner' || role === 'admin');
  const plan = resolveCommercialActionContext(standardContextForTier(resolveTier(req)));
  return {
    userId: req.user?.userId ?? null,
    canPurchase,
    canPlan: plan.sourcingAllowed,
    canForecast: canPurchase && plan.stockProtectionAllowed,
  };
}

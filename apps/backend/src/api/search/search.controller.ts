import { Request, Response } from 'express';
import db from '@lasyncro/backend-core/db.js';
import { resolveCapabilityDecision } from '../../middleware/require-entitlement.middleware.js';
import { isActionAllowed } from '../../services/permissions/permissionCache.service.js';
import { LifecycleService } from '../../services/lifecycle.service.js';
import { searchOperationalEntities, SEARCH_CATEGORIES, type SearchCategory } from './search.service.js';

/**
 * MI-D21 / MI-D27 — Location results open Floor Planning spatial inspection,
 * so discovery uses exactly that destination's gates: FT2 lifecycle,
 * warehouse.floor_planning capability and floor-planning:read. Evaluated only
 * when the request can return locations.
 */
async function canDiscoverLocations(req: Request): Promise<boolean> {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  const roles = req.user?.roles ?? [];
  if (!shopId || !userId || roles.length === 0) return false;

  let actionAllowed = false;
  for (const role of roles) {
    if (await isActionAllowed(shopId, 'floor-planning:read', role)) { actionAllowed = true; break; }
  }
  if (!actionAllowed) return false;
  if (await LifecycleService.resolveForUser(userId) !== 'FT2') return false;
  const { decision } = await resolveCapabilityDecision(req, 'warehouse.floor_planning');
  return decision.allowed;
}

export async function httpGlobalSearch(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const q = String(req.query.q ?? '').trim();
  if (q.length < 2) return res.status(200).json({ results: [] });

  // Extends the existing `type` contract; any other value keeps the
  // historical "All" behaviour.
  const requested = String(req.query.type ?? '');
  const category = (SEARCH_CATEGORIES as readonly string[]).includes(requested)
    ? requested as SearchCategory
    : undefined;

  try {
    const locations = (!category || category === 'location') && await canDiscoverLocations(req);
    if (category === 'location' && !locations) {
      return res.status(403).json({ error: 'LOCATION_SEARCH_FORBIDDEN' });
    }

    const results = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return searchOperationalEntities(trx, shopId, q, category, { locations });
    });

    return res.status(200).json({ results });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[GLOBAL_SEARCH_FAILED]', { shopId, q, error: message });
    return res.status(500).json({ error: 'Failed to search' });
  }
}

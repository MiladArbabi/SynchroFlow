import type { Request, Response } from 'express';
import { withTenant } from '@lasyncro/backend-core/db.js';
import { identifyScan } from '../../services/wms/scanIdentification.service.js';
import { resolveCapabilityDecision } from '../../middleware/require-entitlement.middleware.js';

/**
 * Dedicated Scan Info: tenant-scoped, read-only, same safe fields at every tier.
 * Thin adapter over the shared identification service. Never computes or
 * returns workflow actions.
 */
export async function httpGetScanInfo(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId || !req.user?.userId) return res.status(401).json({ error: 'Unauthorized' });
  // A phone signed in for one task looks nothing else up.
  if (req.user.phone?.scope.type === 'task') return res.status(403).json({ error: 'PHONE_ROUTE_FORBIDDEN' });
  const scan = typeof req.query.scan === 'string' ? req.query.scan.trim() : '';
  if (!scan || scan.length > 255 || /[\u0000-\u001f\u007f]/.test(scan)) {
    return res.status(400).json({ error: 'SCAN_INFO_INVALID_IDENTIFIER' });
  }
  res.setHeader('Cache-Control', 'no-store');
  try {
    // LSU custody identifiers follow the authoritative (DB, not JWT) warehouse.operations decision.
    const { decision } = await resolveCapabilityDecision(req, 'warehouse.operations');
    const result = await withTenant(shopId, trx => identifyScan(trx, shopId, scan, { custody: decision.allowed === true }),
      { readOnly: true, isolationLevel: 'repeatable read' });
    return res.json(result);
  } catch {
    return res.status(500).json({ error: 'SCAN_INFO_LOOKUP_FAILED' });
  }
}

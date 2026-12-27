// apps/backend/src/api/returns/returns.routes.ts
import { Router } from 'express';
import { httpGetReturns } from './returns.controller.js';
import { httpGetReturnsCorrelation } from './returns.correlation.controller.js';
import { httpGetReturnsSettings, httpPatchReturnsSettings } from './returns.settings.controller.js';
import {
  httpListReturnJobs,
  httpCreateReturnJob,
  httpProcessReturnLine,
  httpCompleteReturnJob,
  httpListItemsAwaitingDecision,
  httpSetOwnerDecision,
  httpGetReturnJob,
  httpAddManualReturnLine,
  httpScanReturn,
} from './returnJobs.controller.js';
import { authenticateToken } from '@lasyncro/backend-core/middleware/auth.middleware.js';
import { requireFt2 } from '../../middleware/require-ft2.middleware.js';
import { requireWorkSeat, returnInPath } from '../../middleware/require-work-seat.middleware.js';
import { requireAction } from '../../middleware/require-action.middleware.js';
import { requireCapability } from '../../middleware/require-entitlement.middleware.js';

const router = Router();

// ── Intelligence (existing) ───────────────────────────────────────────────────

router.get('/',
  authenticateToken, requireFt2, requireCapability('returns.core'), requireAction('returns:read'),
  httpGetReturns
);

router.get('/correlation',
  authenticateToken, requireFt2, requireCapability('returns.analysis'), requireAction('returns:read'),
  httpGetReturnsCorrelation
);

// ── Settings — aging thresholds (owner/admin) ─────────────────────────────────

router.get('/settings',
  authenticateToken, requireFt2, requireCapability('returns.core'), requireAction('returns:read'),
  httpGetReturnsSettings
);

router.patch('/settings',
  authenticateToken, requireFt2, requireCapability('returns.core'), requireAction('returns:decision:write'),
  httpPatchReturnsSettings
);

// ── Return Jobs — operator workflow (mobile + web) ────────────────────────────

// This operation can both create and claim a return. Preserve both permissions.
router.post('/scan',
  authenticateToken, requireFt2, requireCapability('returns.intake'),
  requireAction('returns:job:create'), requireAction('returns:job:process'),
  httpScanReturn
);

router.get('/jobs',
  authenticateToken, requireFt2, requireCapability('returns.intake'), requireAction('returns:read'),
  httpListReturnJobs
);

router.post('/jobs',
  authenticateToken, requireFt2, requireCapability('returns.intake'), requireAction('returns:job:create'),
  httpCreateReturnJob
);

router.get('/jobs/:id',
  authenticateToken, requireFt2, requireCapability('returns.intake'), requireAction('returns:read'),
  httpGetReturnJob
);

router.post('/jobs/:id/lines',
  authenticateToken, requireFt2, requireCapability('returns.intake'), requireAction('returns:job:process'),
  requireWorkSeat(returnInPath),
  httpAddManualReturnLine
);

router.patch('/jobs/:id/lines/:lineId',
  authenticateToken, requireFt2, requireCapability('returns.intake'), requireAction('returns:job:process'),
  requireWorkSeat(returnInPath),
  httpProcessReturnLine
);

router.post('/jobs/:id/complete',
  authenticateToken, requireFt2, requireCapability('returns.intake'), requireAction('returns:job:complete'),
  requireWorkSeat(returnInPath),
  httpCompleteReturnJob
);

// ── Owner decision surface (web — ReturnsItemsPage) ───────────────────────────

router.get('/items',
  authenticateToken, requireFt2, requireCapability('returns.intake'), requireAction('returns:read'),
  httpListItemsAwaitingDecision
);

router.patch('/items/:id/decision',
  authenticateToken, requireFt2, requireCapability('returns.intake'), requireAction('returns:decision:write'),
  httpSetOwnerDecision
);

export default router;
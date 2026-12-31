// apps/backend/src/api/floor-planning/floor-planning.routes.ts
import { Router } from 'express';
import { authenticateToken } from '@lasyncro/backend-core/middleware/auth.middleware.js';
import { requireFt2 } from '../../middleware/require-ft2.middleware.js';
import { requireCapability } from '../../middleware/require-entitlement.middleware.js';
import { requireAction } from '../../middleware/require-action.middleware.js';
import { 
  httpGetLayout, 
  httpUpdateProductBarcode, 
  httpGetGrid, 
  httpGetBinOccupancy,
  httpGetBinLog,
  httpGetBinStats,
  httpGetVariantBins,
  httpCreateZone,
  httpDuplicateZones,
  httpDeleteZone,
  httpDeleteZones,
  httpSetZonesActive,
  httpUpdateZone,
  httpUpdateZonePositions,
  httpUpdateLayoutGroup,
  httpPrintBarcode,
  httpBatchPrintBarcodes,
  httpLabelFormatCompatibility,
  httpPrintProductBarcode,
  httpBatchPrintProductBarcodes
} from './floor-planning.controller.js';

/**
 * FLOOR PLANNING ROUTES
 * ----------------------
 * Every route requires FT2 lifecycle, a canonical commercial capability and a
 * role action. Operators do not manage floor layout.
 *
 * PLAN-ACCESS-01 (owner-ratified 2026-12-26) — four capabilities, no private tier checks:
 *   warehouse.floor_map       every plan  GET /grid: geometry only, also for operators
 *   warehouse.floor_planning  every plan  draw and edit one location, labels, bin stock
 *   warehouse.floor_advanced  Core+       Multiply, group move and delete, bin history
 *   warehouse.live_map        Growth+     pick and reorder indicators per bin
 *
 * REV-HARD-01: the `barcode` column exists but is an optional merchant
 * override, not a printability precondition — labels render from location_code.
 */
const router = Router();

router.get(
  '/layout',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_planning'),
  requireAction('floor-planning:read'),
  httpGetLayout
);

router.patch(
  '/products/:lasyncroVariantId/barcode',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_planning'),
  requireAction('floor-planning:write'),
  httpUpdateProductBarcode
);

router.post(
  '/zones',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_planning'),
  requireAction('floor-planning:write'),
  httpCreateZone
);

router.post(
  '/zones/duplicate',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_advanced'),
  requireAction('floor-planning:write'),
  httpDuplicateZones
);

router.delete(
  '/zones',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_advanced'),
  requireAction('floor-planning:write'),
  httpDeleteZones
);

router.patch(
  '/zones/positions',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_advanced'),
  requireAction('floor-planning:write'),
  httpUpdateZonePositions
);

router.patch(
  '/zones/layout-group',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_advanced'),
  requireAction('floor-planning:write'),
  httpUpdateLayoutGroup
);

router.patch(
  '/zones/active',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_advanced'),
  requireAction('floor-planning:write'),
  httpSetZonesActive
);

router.patch(
  '/zones/:locationCode',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_planning'),
  requireAction('floor-planning:write'),
  httpUpdateZone
);

router.delete(
  '/zones/:locationCode',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_planning'),
  requireAction('floor-planning:write'),
  httpDeleteZone
);

// GH-1222: read-only warehouse geometry is shared infrastructure (WMS pick map, recount bin
// classification, the read-only map of a Basic shop), so operators keep it with wms:read.
// It carries no stock and no work, and grants no Floor Planning management access.
router.get(
  '/grid',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_map'),
  requireAction('wms:read'),
  httpGetGrid
);

router.get(
  '/grid/occupancy',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_planning'),
  requireAction('floor-planning:read'),
  httpGetBinOccupancy
);

router.get(
  '/bin/:locationCode/log',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_advanced'),
  requireAction('floor-planning:read'),
  httpGetBinLog
);

router.get(
  '/bin/:locationCode/stats',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.live_map'),
  requireAction('floor-planning:read'),
  httpGetBinStats
);

router.get(
  '/variant/:variantId/bins',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_planning'),
  requireAction('floor-planning:read'),
  httpGetVariantBins
);

router.post(
  '/zones/:locationCode/print',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_planning'),
  requireAction('floor-planning:write'),
  httpPrintBarcode
);

// MI-D24 — label-format compatibility for the print preview guard.
router.post(
  '/zones/print-compatibility',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_planning'),
  requireAction('floor-planning:write'),
  httpLabelFormatCompatibility
);

router.post(
  '/zones/print-batch',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_planning'),
  requireAction('floor-planning:write'),
  httpBatchPrintBarcodes
);

// SHOP-REV-01g: product label print. Mirrors /zones/:locationCode/print —
// same capability, same floor-planning:write action. Label printing is
// never metered (R-BILL1), and product barcodes are as fundamental to the
// WMS pipeline as location labels: without them the scan-based
// pick/pack/receive flow has nothing to scan.
router.post(
  '/products/:lasyncroVariantId/print',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_planning'),
  requireAction('floor-planning:write'),
  httpPrintProductBarcode
);

router.post(
  '/products/print-batch',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.floor_planning'),
  requireAction('floor-planning:write'),
  httpBatchPrintProductBarcodes
);

export default router;
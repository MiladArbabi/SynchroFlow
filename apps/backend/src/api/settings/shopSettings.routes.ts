// apps/backend/src/api/settings/shopSettings.routes.ts
import { Router } from 'express';
import { authenticateToken } from '@lasyncro/backend-core/middleware/auth.middleware.js';
import { requireAction } from '../../middleware/require-action.middleware.js';
import { requireCapability } from '../../middleware/require-entitlement.middleware.js';
import {
  httpGetShopTimezone,
  httpPatchShopTimezone,
  httpGetWarehouseShopifyLocations,
  httpPatchWarehouseShopifyLocation,
  httpGetFulfillmentSla,
  httpPatchFulfillmentSla,
  httpGetCarrierCutoff,
  httpPatchCarrierCutoff,
  httpGetPickRecoveryThresholds,
  httpPatchPickRecoveryThreshold,
} from './shopSettings.controller.js';

import { listPrivacyRequests, downloadPrivacyReviewExport, confirmPrivacyExportReceipt, retryPrivacyRequest } from '../shopify/shopifyPrivacy.service.js';

const router = Router();
router.get('/privacy-requests', authenticateToken, listPrivacyRequests);
router.get('/privacy-requests/:id/review-export', authenticateToken, downloadPrivacyReviewExport);
router.post('/privacy-requests/:id/confirm-receipt', authenticateToken, confirmPrivacyExportReceipt);
router.post('/privacy-requests/:id/retry', authenticateToken, retryPrivacyRequest);

/**
 * SF-PICK-ASSIGN-01 — per-warehouse Pick recovery threshold (owner/admin,
 * wms:settings:write is LOCKED). Independent of the idle-alert threshold.
 */
router.get(
  '/warehouses/pick-recovery',
  authenticateToken,
  requireAction('wms:settings:write'),
  httpGetPickRecoveryThresholds
);
router.patch(
  '/warehouses/:warehouseId/pick-recovery',
  authenticateToken,
  requireAction('wms:settings:write'),
  httpPatchPickRecoveryThreshold
);

/**
 * GET /api/v1/settings/shop/timezone
 * SRC-05a — the shop's timezone, who set it, and whether it is configured, missing or invalid.
 * ?options=1&device=<zone> adds the names to choose from and the device's own by its current name.
 */
router.get(
  '/timezone',
  authenticateToken,
  requireAction('wms:settings:write'),
  httpGetShopTimezone
);

/**
 * PATCH /api/v1/settings/shop/timezone
 * Sets the timezone and marks it merchant-chosen, so OAuth re-installs stop
 * overwriting it.
 */
router.patch(
  '/timezone',
  authenticateToken,
  requireAction('wms:settings:write'),
  httpPatchShopTimezone
);


/**
 * INV-SHOPIFY-LOCATION-10
 * Read available Shopify Locations and current warehouse mappings.
 */
router.get(
  '/warehouse-shopify-locations',
  authenticateToken,
  requireAction('wms:settings:write'),
  httpGetWarehouseShopifyLocations
);

/**
 * Persist or clear one warehouse → Shopify Location mapping.
 */
router.patch(
  '/warehouses/:warehouseId/shopify-location',
  authenticateToken,
  requireAction('wms:settings:write'),
  httpPatchWarehouseShopifyLocation
);

/**
 * GET /api/v1/settings/shop/fulfillment-sla
 * Fulfillment SLA is a general operational setting (not a Growth-tier
 * intelligence feature) — deliberately tier-independent, same convention as
 * /timezone above. See also the growth-gated duplicate at
 * /api/v1/modules/cashflow/settings, which still separately owns this same
 * column for the (currently hidden) Cash Flow UI.
 */
router.get(
  '/fulfillment-sla',
  authenticateToken,
  requireAction('wms:settings:write'),
  httpGetFulfillmentSla
);

/**
 * PATCH /api/v1/settings/shop/fulfillment-sla
 */
router.patch(
  '/fulfillment-sla',
  authenticateToken,
  requireAction('wms:settings:write'),
  httpPatchFulfillmentSla
);

/**
 * GET/PATCH /api/v1/settings/shop/carrier-cutoff — MAP-05 P6-B
 * The one daily carrier cutoff. Owner/admin, from Core: the plan that shows it
 * (warehouse.analytics). The countdown on Overview is Growth and has its own gate.
 */
router.get(
  '/carrier-cutoff',
  authenticateToken,
  requireCapability('warehouse.analytics'),
  requireAction('wms:settings:write'),
  httpGetCarrierCutoff
);
router.patch(
  '/carrier-cutoff',
  authenticateToken,
  requireCapability('warehouse.analytics'),
  requireAction('wms:settings:write'),
  httpPatchCarrierCutoff
);

export default router;

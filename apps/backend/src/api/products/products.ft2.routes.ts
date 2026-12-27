// apps/backend/src/api/products/products.ft2.routes.ts
import { Router } from 'express';
import { getProductsFt2 } from './products.ft2.controller.js';
import { getProductsOperatorSummaryHandler } from './products.operator.controller.js';
import { authenticateToken } from '@lasyncro/backend-core/middleware/auth.middleware.js';
import { requireFt2 } from '../../middleware/require-ft2.middleware.js';
import { requireCapability } from '../../middleware/require-entitlement.middleware.js';
import { requireAction } from '../../middleware/require-action.middleware.js';
import { httpPatchVariantCost, httpGetVariantCosts, httpBulkUpdateVariantCosts } from './products.cost.controller.js';
import { getProductsWmsReadinessHandler } from './products.wms-readiness.controller.js';
import { getProductsCatalogHandler } from './products.catalog.controller.js';
import { httpGetItemStock, httpGetStockPage } from './products.item-stock.controller.js';

const router = Router();

/**
 * FT2 system observability snapshot.
 * Final path: GET /api/v1/modules/products/ft2
 */
router.get('/ft2', authenticateToken, requireFt2, requireCapability('inventory.core'), getProductsFt2);

/**
 * Operator summary — purpose-built actionable surface.
 * No FTEP constraints. Direct operator facts.
 * Final path: GET /api/v1/modules/products/operator-summary
 */
router.get(
  '/operator-summary',
  authenticateToken,
  requireCapability('inventory.core'),
  getProductsOperatorSummaryHandler
);

/**
 * WMS Readiness — warehouse operability signals.
 * All tiers — pickability is a core WMS-Lite feature.
 * Final path: GET /api/v1/modules/products/wms-readiness
 */
// P0-A3-4 WMS EXCEPTION: readiness is warehouse EXECUTION, not Inventory
// intelligence. It resolves `warehouse.operations` (Starter+), NOT
// `inventory.core` (Core+), so a Starter shop with canonical WMS access keeps it.
router.get(
  '/wms-readiness',
  authenticateToken,
  requireCapability('warehouse.operations'),
  getProductsWmsReadinessHandler
);

/**
 * Catalog list — per-variant list with image_url, titles, sku, stock.
 * Used by ProductsCatalogPage image grid.
 * Final path: GET /api/v1/modules/products/catalog
 */
router.get(
  '/items',
  authenticateToken,
  requireCapability('inventory.core'),
  getProductsCatalogHandler
);

router.get('/stock', authenticateToken, requireCapability('inventory.core'), httpGetStockPage);

/**
 * INV-02 — one item's stock figures and next step, for the item panel.
 * Final path: GET /api/v1/modules/products/items/:variantId/stock
 */
router.get(
  '/items/:variantId/stock',
  authenticateToken,
  requireCapability('inventory.core'),
  httpGetItemStock
);

router.get(
  '/catalog',
  authenticateToken,
  requireCapability('inventory.core'),
  getProductsCatalogHandler
);

/**
 * Variant cost entry — updates unit_cost and backfills unfulfilled order revenue units.
 * Resolves missing_cogs alert when all variants for a shop have cost data.
 * Final path: PATCH /api/v1/modules/products/variants/:variantId/cost
 */
router.patch(
  '/variants/:variantId/cost',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireAction('products:cost:write'),
  httpPatchVariantCost
);

/**
 * Variant cost list — returns all variants with unit_cost for COGS entry UI.
 * Missing cost variants sorted first.
 * Final path: GET /api/v1/modules/products/variants/costs
 */
router.get(
  '/variants/costs',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireAction('finances:sensitive:read'),
  httpGetVariantCosts
);

/**
 * Bulk variant cost upload — accepts parsed CSV rows, updates unit_cost + backfills revenue units.
 * Final path: POST /api/v1/modules/products/variants/costs/bulk
 */
router.post(
  '/variants/costs/bulk',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireAction('products:cost:write'),
  httpBulkUpdateVariantCosts
);

export default router;

import { assertLocationLifecycleEligible, assertProspectiveParentStowEligible, LocationLifecycleEligibilityError } from '../../services/inventory/locationLifecycleEligibility.service.js';
// apps/backend/src/api/floor-planning/floor-planning.controller.ts
import { Request, Response } from 'express';
import type { Knex } from 'knex';
import {
  GeometryValidationError, validateGeometry, translatedCoordinates,
  WarehouseBoundaryError, componentsNewlyExcluded, warehouseBounds, worsenedOverlaps, worsensBoundary,
  type BoundaryLocation, type FloorChange, type WarehouseBounds,
} from './geometry.validation.js';
import db from '@lasyncro/backend-core/db.js';
import { formatLocationAddress, locationLabelState, RACK_LEVEL_EXCLUDED_ZONE_TYPES, accessSpaceOffered, type AddressableLocation, type ReturnPlacement } from '@lasyncro/shared';
import { lockLocationHierarchy, validateLocationHierarchy, locationIntegrityError } from '../../services/inventory/locationHierarchy.service.js';
import { assertCanonicalAddressesAvailable, loadLocationAddresses } from '../../services/inventory/locationAddress.service.js';
import { LocationFamilyError, loadLocationFamily, locationsInside, setLocationsActive } from '../../services/inventory/locationLifecycle.service.js';
import { generateLocationLabels, LabelSelectionStaleError } from '../../services/wms/locationLabels.service.js';
import { 
  assessWarehouseLabelFormats,
  LabelFormatIncompatibleError,
  SINGLE_LABEL_FORMAT,
  WarehouseLabelZone
} from '../../services/wms/warehouseLabelPdf.service.js';
import {
  generateProductLabelPdf,
  generateProductLabelSheetPdf,
  ProductLabelVariant
} from '../../services/wms/productLabelPdf.service.js';
import { ensureVariantBarcode } from '../../services/wms/productBarcode.service.js';

/**
 * FLOOR PLANNING CONTROLLERS
 * ---------------------------
 * All queries are tenant-scoped via req.user.shopId + RLS current_tenant.
 *
 * warehouse_locations table exists (migration 0048).
 * variants table used for product barcode lookup.
 *
 * REV-HARD-01: barcode column present; nullable by design (override only).
 * FEAT-002: Join products table for product_title on variants query.
 */

const DOCK_FACES = ['north', 'south', 'east', 'west', 'none'] as const;
type DockFace = typeof DOCK_FACES[number];

const isDockFace = (value: unknown): value is DockFace =>
  typeof value === 'string' && (DOCK_FACES as readonly string[]).includes(value);

const isDockZoneType = (value: unknown): boolean =>
  value === 'ship' || value === 'receive';

export async function httpGetLayout(req: Request, res: Response) {
  const shopId = req.user?.shopId;

  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      // Check whether the warehouses table exists in this environment.
      // Production schema predates migration 0048's warehouses table creation —
      // the join crashes with 'relation does not exist' on prod, returning 500.
      // Fall back to null for warehouse_name when the table is absent.
      const warehousesExist = await trx.raw(`
        SELECT EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'warehouses'
        ) as exists
      `);
      const hasWarehousesTable = warehousesExist.rows[0]?.exists === true;

      const zonesQuery = trx('warehouse_locations')
        .where({ 'warehouse_locations.shop_id': shopId })
        .orderBy('warehouse_locations.location_code', 'asc')
        .select(
          'warehouse_locations.location_code',
          'warehouse_locations.type',
          'warehouse_locations.parent_location_code',
          'warehouse_locations.active',
          trx.raw(
            `(SELECT COUNT(*) FROM warehouse_locations wl2 WHERE wl2.shop_id = ? AND wl2.parent_location_code = warehouse_locations.location_code)::integer as children_count`,
            [shopId]
          ),
          'warehouse_locations.barcode',
          'warehouse_locations.position_x',
          'warehouse_locations.position_y',
          'warehouse_locations.width',
          'warehouse_locations.depth',
          'warehouse_locations.orientation',
          'warehouse_locations.rack_levels',
          'warehouse_locations.rack_level',
          'warehouse_locations.layout_group_code',
          'warehouse_locations.zone_type',
          'warehouse_locations.dock_face',
          'warehouse_locations.access_front_m',
          'warehouse_locations.access_rear_m',
          'warehouse_locations.last_printed_at',
          'warehouse_locations.label_address',
        );

      if (hasWarehousesTable) {
        // Join warehouses to resolve editable name for root warehouse node.
        // warehouse_name is non-null only on type='warehouse' rows; null on all others.
        zonesQuery
          .leftJoin('warehouses as w', function () {
            this.on('w.root_location_code', 'warehouse_locations.location_code')
                .andOn('w.shop_id', trx.raw('?', [shopId]));
          })
          .select('w.name as warehouse_name');
      } else {
        // warehouses table absent in this environment — return null for warehouse_name.
        zonesQuery.select(trx.raw('null as warehouse_name'));
      }

      const zones: Array<AddressableLocation & { label_address: string | null; last_printed_at: Date | null; label_state?: string }> = await zonesQuery;
      const byCode = new Map(zones.map((zone) => [zone.location_code, zone]));
      for (const zone of zones) zone.label_state = locationLabelState(zone, formatLocationAddress(zone.location_code, byCode));

      const productBarcodes = await trx('variants as v')
        .leftJoin('external_product_identity_map as ep', function () {
          this.on('ep.lasyncro_variant_id', 'v.lasyncro_variant_id')
              .andOn('ep.shop_id', trx.raw('?', [shopId]));
        })
        .where('v.shop_id', shopId)
        .orderBy('v.created_at', 'desc')
        .leftJoin('products as p', function () {
          this.on('p.lasyncro_product_id', 'v.lasyncro_product_id')
              .andOn('p.shop_id', trx.raw('?', [shopId]));
        })
        .select(
          'v.lasyncro_variant_id',
          'v.sku',
          'p.title as product_title',
          trx.raw(`null as variant_title`),
          'ep.barcode',
          'v.lasyncro_barcode'
        );

      return { zones, product_barcodes: productBarcodes };
    });

    return res.json(result);
  } catch (err) {
    console.error('[floor-planning] httpGetLayout failed', err);
    return res.status(500).json({ error: 'Failed to fetch floor planning layout' });
  }
}

// ISSUE-003 fix: Allows owner/admin to correct a wrong or missing barcode on a variant.
// Updates external_product_identity_map — the authoritative physical scan resolution table.
// Safe: keyed on (shop_id, lasyncro_variant_id) — one row per variant per shop.
export async function httpUpdateProductBarcode(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const lasyncroVariantId = req.params.lasyncroVariantId as string;
  const { barcode } = req.body;

  if (!barcode || typeof barcode !== 'string' || barcode.trim() === '') {
    return res.status(400).json({ error: 'barcode is required and must be a non-empty string' });
  }

  try {
    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const updated = await trx('external_product_identity_map')
        .where({ lasyncro_variant_id: lasyncroVariantId, shop_id: shopId })
        .update({ barcode: barcode.trim() });

      if (updated === 0) {
        throw new Error('Variant not found in identity map');
      }
    });

    console.info('[floor-planning] barcode updated', { shopId, lasyncroVariantId, barcode });
    return res.json({ success: true });
  } catch (err: any) {
    if (err.message === 'Variant not found in identity map') {
      return res.status(404).json({ error: err.message });
    }
    console.error('[floor-planning] httpUpdateProductBarcode failed', err);
    return res.status(500).json({ error: 'Failed to update barcode' });
  }
}

/**
 * POST /api/v1/floor-planning/products/:lasyncroVariantId/print
 * ---------------------------------------------------------------
 * SHOP-REV-01g — the endpoint whose absence produced Shopify review
 * citation 2.1.1 (ref 102766). Mints the LSP- identity on demand if the
 * variant has none, then renders a scannable thermal label.
 *
 * Mint-on-demand mirrors ensureOrderWmsBarcode (SHOP-REV-01f): the
 * merchant never has to trigger generation as a separate step, and a
 * reprint returns the same barcode because the value is persisted, not
 * derived.
 *
 * variants is FORCE ROW LEVEL SECURITY (migration 0027) — every read and
 * write here must run inside the SET LOCAL tenant context or the policy
 * returns zero rows.
 */
export async function httpPrintProductBarcode(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const lasyncroVariantId = req.params.lasyncroVariantId as string;

  try {
    const variant = await db.transaction<ProductLabelVariant | null>(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const barcode = await ensureVariantBarcode(trx, shopId, lasyncroVariantId);
      if (!barcode) return null;

      const row = await trx('variants as v')
        .leftJoin('products as p', function () {
          this.on('p.lasyncro_product_id', 'v.lasyncro_product_id')
              .andOn('p.shop_id', trx.raw('?', [shopId]));
        })
        .where({ 'v.lasyncro_variant_id': lasyncroVariantId, 'v.shop_id': shopId })
        .select(
          'v.lasyncro_variant_id',
          'v.lasyncro_barcode',
          'v.sku',
          'p.title as product_title',
          'v.title as variant_title'
        )
        .first();

      return row ?? null;
    });

    if (!variant) return res.status(404).json({ error: 'Variant not found' });

    const pdfBuffer = await generateProductLabelPdf(variant);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${variant.lasyncro_barcode}.pdf"`);
    return res.send(pdfBuffer);
  } catch (err) {
    console.error('[floor-planning] httpPrintProductBarcode failed', err);
    return res.status(500).json({ error: 'Failed to generate product label' });
  }
}

/**
 * GET /api/v1/floor-planning/grid
 * --------------------------------
 * Returns all warehouse_locations for the current shop, shaped for
 * WarehouseGrid consumption. Includes all types (warehouse/lane/shelf/bin)
 * so the grid can derive aisle groupings client-side.
 *
 * Bin occupancy is a separate endpoint (GET /grid/occupancy) to allow
 * the grid to render layout immediately while occupancy loads lazily.
 */
export async function httpGetGrid(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const locations = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return trx('warehouse_locations')
        .where({ shop_id: shopId })
        .orderBy('location_code', 'asc')
        .select(
          'location_code',
          'type',
          'parent_location_code',
          // GH-1392: a phone only draws the map, so it does not get the codes that prove a bin was scanned.
          ...(req.user?.phone ? [] : ['barcode']),
          'active',
          'position_x',
          'position_y',
          'width',
          'depth',
          'orientation',
          'rack_levels',
          'rack_level',
          'zone_type',
          'dock_face',
          'access_front_m',
          'access_rear_m',
          'last_printed_at'
        );
    });

    return res.json({ locations });
  } catch (err) {
    console.error('[floor-planning] httpGetGrid failed', err);
    return res.status(500).json({ error: 'Failed to fetch grid layout' });
  }
}

/**
 * GET /api/v1/floor-planning/grid/occupancy
 * ------------------------------------------
 * Returns per-bin stock data from inventory_truth, joined to variants
 * for SKU/title context. Keyed by location_code for O(1) lookup in
 * WarehouseGrid occupancy prop.
 *
 * Loaded lazily after grid layout renders — keeps initial paint fast.
 *
 * Response shape:
 *   occupancy: Record<location_code, BinOccupancy> — LEGACY, positive-only
 *     BinOccupancy.on_hand_quantity — total units across all variants in bin
 *     BinOccupancy.variants[]       — per-variant breakdown
 *   inventoryInspection: Record<location_code, LocationStockDetail> — additive
 *     Every canonical inventory_truth row (positive, zero AND negative
 *     on_hand), with on_hand / available / reserved each summed from its own
 *     column; on_hand stays signed. A location absent here has no canonical
 *     truth record — it is not zero.
 *
 * Both projections come from ONE inventory_truth rowset. The legacy
 * `occupancy` keeps only on_hand > 0 rows so Overview / Floor Planning never
 * receive zero or signed rows through it.
 */
export async function httpGetBinOccupancy(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const rows = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      // Canonical rowset — deliberately NOT filtered by on_hand > 0. Metadata
      // joins are LEFT so a physical row never disappears for missing SKU/titles.
      return trx('inventory_truth as it')
        .where('it.shop_id', shopId)
        .leftJoin('variants as v', 'v.lasyncro_variant_id', 'it.lasyncro_variant_id')
        .leftJoin('products as p', function () {
          this.on('p.lasyncro_product_id', 'v.lasyncro_product_id')
              .andOn('p.shop_id', trx.raw('?', [shopId]));
        })
        .select(
          'it.location_code',
          'it.lasyncro_variant_id',
          'it.on_hand_quantity',
          'it.available_quantity',
          'it.reserved_quantity',
          'v.sku',
          'v.title as variant_title',
          // MI-D08 — product barcodes for contextual map search (inspection only).
          'v.barcode',
          'v.lasyncro_barcode',
          'p.title as product_title'
        )
        .orderBy('it.location_code', 'asc');
    });

    // Group into Record<location_code, BinOccupancy>
    const occupancy: Record<string, {
      on_hand_quantity: number;
      variants: { lasyncro_variant_id: string; sku: string | null; product_title: string | null; on_hand_quantity: number }[];
    }> = {};

    // Additive inspection projection — every canonical row, signed.
    const inventoryInspection: Record<string, {
      on_hand_quantity: number;
      available_quantity: number;
      reserved_quantity: number;
      variants: {
        lasyncro_variant_id: string;
        sku: string | null;
        product_title: string | null;
        variant_title: string | null;
        barcode: string | null;
        lasyncro_barcode: string | null;
        on_hand_quantity: number;
        available_quantity: number;
        reserved_quantity: number;
      }[];
    }> = {};

    for (const row of rows) {
      const onHand = Number(row.on_hand_quantity);
      const available = Number(row.available_quantity);
      const reserved = Number(row.reserved_quantity);

      if (!inventoryInspection[row.location_code]) {
        inventoryInspection[row.location_code] = {
          on_hand_quantity: 0,
          available_quantity: 0,
          reserved_quantity: 0,
          variants: [],
        };
      }
      const inspection = inventoryInspection[row.location_code];
      inspection.on_hand_quantity += onHand;
      inspection.available_quantity += available;
      inspection.reserved_quantity += reserved;
      inspection.variants.push({
        lasyncro_variant_id: row.lasyncro_variant_id,
        sku: row.sku ?? null,
        product_title: row.product_title ?? null,
        variant_title: row.variant_title ?? null,
        barcode: row.barcode ?? null,
        lasyncro_barcode: row.lasyncro_barcode ?? null,
        on_hand_quantity: onHand,
        available_quantity: available,
        reserved_quantity: reserved,
      });

      // Legacy projection — unchanged positive-only contract.
      if (!(row.on_hand_quantity > 0)) continue;
      if (!occupancy[row.location_code]) {
        occupancy[row.location_code] = { on_hand_quantity: 0, variants: [] };
      }
      occupancy[row.location_code].on_hand_quantity += row.on_hand_quantity;
      occupancy[row.location_code].variants.push({
        lasyncro_variant_id: row.lasyncro_variant_id,
        sku: row.sku ?? null,
        product_title: row.product_title ?? null,
        on_hand_quantity: row.on_hand_quantity,
      });
    }

    return res.json({ occupancy, inventoryInspection });
  } catch (err) {
    console.error('[floor-planning] httpGetBinOccupancy failed', err);
    return res.status(500).json({ error: 'Failed to fetch bin occupancy' });
  }
}

/**
 * GET /api/v1/floor-planning/bin/:locationCode/log
 * -------------------------------------------------
 * Returns a merged activity timeline for a specific bin location.
 * Sources:
 *   - inventory_movements — all stock deltas at this location
 *   - pick_scan_log       — all pick scans at this location (with operator)
 *
 * Merged and sorted by occurred_at DESC, last 50 events.
 *
 * operator_id/triggered_by are nullable — populated by traceability sprint
 * writers update. NULL = pre-traceability or system-driven movement.
 *
 * TRACEABILITY SPRINT: wire operator_id into writers listed in 0107 migration.
 */
export async function httpGetBinLog(req: Request, res: Response) {
  const shopId       = req.user?.shopId;
  const locationCode = req.params.locationCode;

  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });
  if (!locationCode) return res.status(400).json({ error: 'locationCode required' });

  try {
    const events = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      // Stock movements at this bin
      const movements = await trx('inventory_movements as im')
        .where({ 'im.shop_id': shopId, 'im.location_code': locationCode })
        .leftJoin('variants as v', 'v.lasyncro_variant_id', 'im.lasyncro_variant_id')
        .leftJoin('users as u', 'u.id', 'im.operator_id')
        .orderBy('im.occurred_at', 'desc')
        .limit(50)
        .select(
          'im.lasyncro_inventory_movement_id as id',
          'im.movement_type',
          'im.quantity_delta',
          'im.occurred_at as event_at',
          'im.triggered_by',
          'im.reference_type',
          'im.reference_id',
          'v.sku',
          trx.raw(`u.first_name || ' ' || u.last_name as operator_name`),
          trx.raw(`'movement' as event_source`)
        );

      // Pick scans at this bin
      const picks = await trx('pick_scan_log as psl')
        .where({ 'psl.shop_id': shopId, 'psl.location_code': locationCode })
        .leftJoin('variants as v', 'v.lasyncro_variant_id', 'psl.lasyncro_variant_id')
        .leftJoin('users as u', 'u.id', 'psl.scanned_by')
        .orderBy('psl.scanned_at', 'desc')
        .limit(50)
        .select(
          'psl.scan_id as id',
          trx.raw(`'pick_scan' as movement_type`),
          trx.raw(`-psl.quantity_confirmed as quantity_delta`),
          'psl.scanned_at as event_at',
          trx.raw(`'pick_scan' as triggered_by`),
          trx.raw(`'pick_batch' as reference_type`),
          'psl.pick_batch_id as reference_id',
          'v.sku',
          trx.raw(`u.first_name || ' ' || u.last_name as operator_name`),
          trx.raw(`'pick_scan' as event_source`)
        );

      // Merge + sort by event_at DESC, cap at 50
      return [...movements, ...picks]
        .sort((a, b) => new Date(b.event_at).getTime() - new Date(a.event_at).getTime())
        .slice(0, 50);
    });

    return res.json({ location_code: locationCode, events });
  } catch (err) {
    console.error('[floor-planning] httpGetBinLog failed', err);
    return res.status(500).json({ error: 'Failed to fetch bin log' });
  }
}

/**
 * GET /api/v1/floor-planning/bin/:locationCode/stats
 * ---------------------------------------------------
 * Returns pick activity stats for a bin:
 *   picks_7d     — confirmed pick scans at this location in last 7 days
 *   last_pick_at — timestamp of most recent pick scan
 *   last_pick_by — operator name of most recent pick
 *
 * Source: pick_scan_log (immutable, tenant-scoped).
 * Used by: bin detail panel (picks 7D, last pick fields).
 *
 * TRACEABILITY SPRINT: extend with stow_tasks for last stow signal.
 */
export async function httpGetBinStats(req: Request, res: Response) {
  const shopId       = req.user?.shopId;
  const locationCode = req.params.locationCode;

  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });
  if (!locationCode) return res.status(400).json({ error: 'locationCode required' });

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const since7d  = new Date(Date.now() - 7  * 24 * 60 * 60 * 1000);
      const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

      const [picks7d, lastPick, reorderSignals] = await Promise.all([
        trx('pick_scan_log')
          .where({ shop_id: shopId, location_code: locationCode, status: 'confirmed' })
          .where('scanned_at', '>=', since7d)
          .count('scan_id as count')
          .first(),

        trx('pick_scan_log as psl')
          .where({ 'psl.shop_id': shopId, 'psl.location_code': locationCode })
          .leftJoin('users as u', 'u.id', 'psl.scanned_by')
          .orderBy('psl.scanned_at', 'desc')
          .first()
          .select(
            'psl.scanned_at as last_pick_at',
            trx.raw(`TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) as last_pick_by`)
          ),

        /**
         * Reorder signal per variant at this bin:
         * days_of_stock = available_quantity / velocity_per_day (30d)
         * velocity_per_day = units_sold_30d / 30
         * Null if no sales velocity.
         */
        trx('inventory_truth as it')
          .where({ 'it.shop_id': shopId, 'it.location_code': locationCode })
          .where('it.available_quantity', '>', 0)
          .leftJoin(
            // shop_id must use trx.raw binding — Knex subqueries don't inherit SET LOCAL RLS context
              trx('order_revenue_units as oru')
                .where('oru.created_at', '>=', since30d)
                .groupBy('oru.lasyncro_variant_id')
                .select(
                  'oru.lasyncro_variant_id',
                  trx.raw('SUM(oru.quantity) as units_sold_30d')
                )
                .as('vel'),
            'vel.lasyncro_variant_id',
            'it.lasyncro_variant_id'
          )
          .select(
            'it.lasyncro_variant_id',
            'it.available_quantity',
            trx.raw('COALESCE(vel.units_sold_30d, 0) as units_sold_30d'),
            trx.raw(`
              CASE
                WHEN COALESCE(vel.units_sold_30d, 0) > 0
                THEN ROUND(it.available_quantity / (COALESCE(vel.units_sold_30d, 0)::float / 30))
                ELSE NULL
              END as days_of_stock
            `)
          ),
      ]);

      // Aggregate reorder signal: take the minimum days_of_stock across all variants in this bin
      const minDaysOfStock = reorderSignals
        .map((r: any) => r.days_of_stock !== null ? Number(r.days_of_stock) : null)
        .filter((d: number | null) => d !== null)
        .reduce((min: number | null, d: number) => min === null || d < min ? d : min, null);

      return {
        picks_7d:        Number(picks7d?.count ?? 0),
        last_pick_at:    lastPick?.last_pick_at ?? null,
        last_pick_by:    lastPick?.last_pick_by || null,
        reorder_in_days: minDaysOfStock,
      };
    });

    return res.json({ location_code: locationCode, ...result });
  } catch (err) {
    console.error('[floor-planning] httpGetBinStats failed', err);
    return res.status(500).json({ error: 'Failed to fetch bin stats' });
  }
}

/**
 * GET /api/v1/floor-planning/variant/:variantId/bins
 * ---------------------------------------------------
 * Returns location_codes where this variant has stock.
 * Used by: alert deep-links, future product detail page.
 * Source: inventory_truth (available_quantity > 0).
 */
export async function httpGetVariantBins(req: Request, res: Response) {
  const shopId    = req.user?.shopId;
  const variantId = req.params.variantId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const rows = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return trx('inventory_truth')
        .where({ shop_id: shopId, lasyncro_variant_id: variantId })
        .where('available_quantity', '>', 0)
        .orderBy('location_code', 'asc')
        .select('location_code', 'available_quantity');
    });
    return res.json({ variant_id: variantId, bins: rows });
  } catch (err) {
    console.error('[floor-planning] httpGetVariantBins failed', err);
    return res.status(500).json({ error: 'Failed to fetch variant bins' });
  }
}

/** P5-1: a size is refused for what cannot have access space; clearing it always works. */
function assertAccessSpaceOffered(sizes: unknown[], zone: Parameters<typeof accessSpaceOffered>[0], parentType: string | null | undefined): void {
  if (sizes.some((value) => value !== undefined && value !== null) && !accessSpaceOffered(zone, parentType)) {
    throw new GeometryValidationError('Only storage racks can have access space');
  }
}

/**
 * POST /api/v1/floor-planning/zones
 * ----------------------------------
 * Creates a new warehouse location (aisle/lane/bin/shelf).
 * location_code must be unique per shop.
 * parent_location_code must exist if provided.
 *
 * Body: { location_code, type, parent_location_code?, barcode?, zone_type? }
 * Geometry: { position_x?, position_y?, width?, depth?, orientation?, rack_levels? }
 */
export async function httpCreateZone(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const {
    location_code, 
    type, 
    parent_location_code, 
    barcode, 
    position_x, 
    position_y, 
    width, 
    depth, 
    orientation, 
    rack_levels, 
    rack_level,
    zone_type,
    dock_face,
    access_front_m,
    access_rear_m
    } = req.body;

  if (!location_code || typeof location_code !== 'string' || !location_code.trim()) {
    return res.status(400).json({ error: 'location_code is required' });
  }
  if (!['warehouse', 'lane', 'shelf', 'bin'].includes(type)) {
    return res.status(400).json({ error: 'type must be warehouse | lane | shelf| bin' });
  }

  if (dock_face !== undefined && dock_face !== null && !isDockFace(dock_face)) {
    return res.status(400).json({
      error: 'dock_face must be north | south | east | west | none | null',
    });
  }

  const effectiveZoneType = zone_type ?? 'storage';

  if (dock_face !== undefined && dock_face !== null && !isDockZoneType(effectiveZoneType)) {
    return res.status(400).json({
      error: 'dock_face requires zone_type ship or receive',
    });
  }


  try {
    validateGeometry(req.body);
    const warehouseId = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      await lockLocationHierarchy(trx, shopId);

      let resolvedWarehouseId: string;

      if (parent_location_code) {
        const normalizedParentCode = parent_location_code.trim().toUpperCase();

        const parent = await trx('warehouse_locations')
          .where({
            shop_id: shopId,
            location_code: normalizedParentCode,
          })
          .select('warehouse_id')
          .first();

        if (!parent?.warehouse_id) {
          throw new Error(`Parent location not found: ${parent_location_code}`);
        }

        // Child ownership is inherited from its physical parent.
        resolvedWarehouseId = parent.warehouse_id;
      } else {
        const defaultWarehouse = await trx('warehouses')
          .where({
            shop_id: shopId,
            is_default: true,
            active: true,
          })
          .select('warehouse_id')
          .first();

        if (!defaultWarehouse?.warehouse_id) {
          throw new Error('Default warehouse not found');
        }

        // Root-level zones remain attached to the current default warehouse
        // until the warehouse selector supplies explicit context.
        resolvedWarehouseId = defaultWarehouse.warehouse_id;
      }

      await validateLocationHierarchy(trx, {
        shopId, warehouseId: resolvedWarehouseId,
        locationCode: location_code.trim().toUpperCase(),
        parentCode: parent_location_code?.trim().toUpperCase() ?? null,
        barcode: barcode?.trim() ?? null,
      });

      assertAccessSpaceOffered([access_front_m, access_rear_m], { type, zone_type: effectiveZoneType, rack_level },
        await parentTypeOf(trx, shopId, parent_location_code?.trim().toUpperCase() ?? null));
      await assertLocationLifecycleEligible(trx, shopId, [location_code.trim().toUpperCase()], false);
      await assertProspectiveParentStowEligible(trx, shopId, parent_location_code?.trim().toUpperCase() ?? null);

      // S2B: a new floor object must be inside the warehouse boundary.
      if (type !== 'warehouse') {
        const bounds = await readWarehouseBounds(trx, shopId, resolvedWarehouseId);
        const normalizedCode = location_code.trim().toUpperCase();
        const candidate: BoundaryLocation = {
          location_code: normalizedCode, type,
          position_x: position_x ?? null, position_y: position_y ?? null,
          width: width ?? null, depth: depth ?? null,
          parent_type: await parentTypeOf(trx, shopId, parent_location_code?.trim().toUpperCase() ?? null),
        };
        if (worsensBoundary(null, candidate, bounds)) {
          throw new WarehouseBoundaryError('LOCATION_OUTSIDE_WAREHOUSE_BOUNDARY', [normalizedCode]);
        }
        await assertNoWorseOverlap(trx, shopId, resolvedWarehouseId, [{ before: null, after: candidate }]);
      }

      await trx('warehouse_locations').insert({
        shop_id: shopId,
        warehouse_id: resolvedWarehouseId,
        location_code: location_code.trim().toUpperCase(),
        type,
        parent_location_code: parent_location_code?.trim().toUpperCase() ?? null,
        barcode: barcode?.trim() ?? null,
        active: true,
        position_x: position_x ?? null,
        position_y: position_y ?? null,
        width: width ?? null,
        depth: depth ?? null,
        orientation: orientation ?? 0,
        rack_levels: rack_levels ?? null,
        rack_level: rack_level ?? null,
        zone_type: effectiveZoneType,
        // ZONE-SHAPE-01c-ii: a dock created without explicit direction defaults
        // to 'none' (solid, honest, merchant-changeable) rather than NULL/Auto.
        // Auto silently renders solid when geometry is ambiguous, which reads as
        // a settled choice the merchant never made. Non-dock zones must stay
        // NULL — the 0150 check constraint rejects any face on other types.
        dock_face: isDockZoneType(effectiveZoneType)
          ? (dock_face ?? 'none')
          : null,
        access_front_m: access_front_m ?? null,
        access_rear_m: access_rear_m ?? null,
      });
      await assertCanonicalAddressesAvailable(trx, shopId, [location_code.trim().toUpperCase()]);

      return resolvedWarehouseId;
    });

    console.info('[floor-planning] zone created', {
      shopId,
      warehouseId,
      locationCode: location_code.trim().toUpperCase(),
      type,
    });
    return res.status(201).json({ success: true, location_code: location_code.trim().toUpperCase() });
  } catch (err: any) {
    if (err instanceof LocationLifecycleEligibilityError) return res.status(409).json({ error: err.message });
    if (err instanceof GeometryValidationError) return res.status(400).json({ error: err.message });
    if (err instanceof WarehouseBoundaryError) return res.status(422).json(err.body());
    const integrityError = locationIntegrityError(err);
    if (integrityError) return res.status(409).json({ error: integrityError });
    if (err.code === '23505') {
      return res.status(409).json({ error: `Location code already exists: ${location_code}` });
    }
    
    if (err.message?.includes('Parent location not found')) {
      return res.status(400).json({ error: err.message });
    }

    if (err.message === 'Default warehouse not found') {
      return res.status(409).json({ error: 'WAREHOUSE_NOT_CONFIGURED' });
    }

    console.error('[floor-planning] httpCreateZone failed', {
      shopId,
      locationCode: location_code,
      error: err instanceof Error ? err.message : err,
    });
    return res.status(500).json({ error: 'Failed to create zone' });
  }
}


type BulkActionError = Error & { statusCode?: number };

function bulkActionError(message: string, statusCode: number): BulkActionError {
  const err = new Error(message) as BulkActionError;
  err.statusCode = statusCode;
  return err;
}

function componentCodePrefix(type: string, zoneType: string | null): string | null {
  if (type === 'lane' && zoneType === 'pick') return 'AISLE';
  if (type !== 'bin') return null;

  switch (zoneType) {
    case 'pick': return 'PICK';
    case 'pack': return 'PACK';
    case 'receive': return 'RECEIVE';
    case 'ship': return 'SHIP';
    case 'problem': return 'PROBLEM';
    case 'returns': return 'RETURNS';
    case 'quarantine': return 'QUARANTINE';
    case 'kitting': return 'MATERIALS';
    default: return null;
  }
}

/** Numbers above this are not a sequence the merchant counts in; they are only kept free. */
const MAX_SEQUENCE_NUMBER = 999_999_999;

/** MAP-02 02.4 — hands out codes above the highest existing number and never fills a gap. */
function sequentialCodes(existingCodes: readonly string[]): (prefix: string) => string {
  const used = new Set(existingCodes.map((code) => code.toUpperCase()));
  const highest = new Map<string, number>();
  for (const code of used) {
    const match = /^(.+)-(\d+)$/.exec(code);
    const suffix = Number(match?.[2]);
    if (match && suffix <= MAX_SEQUENCE_NUMBER) {
      highest.set(match[1], Math.max(highest.get(match[1]) ?? 0, suffix));
    }
  }
  return (prefix) => {
    let suffix = highest.get(prefix) ?? 0;
    let code: string;
    do {
      suffix += 1;
      code = `${prefix}-${String(suffix).padStart(2, '0')}`;
    } while (used.has(code));
    highest.set(prefix, suffix);
    used.add(code);
    return code;
  };
}

type CopyOffset = { x: number; y: number };

const MAX_NEW_LOCATIONS = 100;

const isCopyOffset = (value: unknown): value is CopyOffset => {
  const offset = value as CopyOffset | null;
  return typeof offset === 'object' && offset !== null
    && typeof offset.x === 'number' && Number.isFinite(offset.x)
    && typeof offset.y === 'number' && Number.isFinite(offset.y);
};

/**
 * POST /api/v1/floor-planning/zones/duplicate
 *
 * MAP-02 M02 — atomically creates one or many copies of a selected set. Each
 * offset translates the whole set once: `offset` for one copy, `offsets` for up
 * to 100 new locations. `created` follows request order: offset by offset, then
 * source by source. Codes are derived from persisted semantic type/zone_type,
 * never source code; `location_code` names the only copy of one location.
 */
export async function httpDuplicateZones(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const locationCodes = req.body?.location_codes;
  const { offset, offsets, location_code: requestedCode } = req.body ?? {};

  if (!Array.isArray(locationCodes) || locationCodes.length === 0) {
    return res.status(400).json({ error: 'location_codes must be a non-empty array' });
  }

  const normalizedCodes: string[] = [];
  const seen = new Set<string>();

  for (const value of locationCodes) {
    if (typeof value !== 'string' || value.trim().length === 0) {
      return res.status(400).json({ error: 'Invalid location_code' });
    }

    const code = value.trim();
    if (seen.has(code)) {
      return res.status(400).json({ error: 'Duplicate location_code in request' });
    }

    seen.add(code);
    normalizedCodes.push(code);
  }

  if (offset !== undefined && offsets !== undefined) {
    return res.status(400).json({ error: 'Send either offset or offsets, not both' });
  }
  if (offsets !== undefined && (!Array.isArray(offsets) || offsets.length === 0)) {
    return res.status(400).json({ error: 'offsets must be a non-empty array' });
  }
  const copyOffsets: unknown[] = offsets ?? [offset];
  if (normalizedCodes.length * copyOffsets.length > MAX_NEW_LOCATIONS) {
    return res.status(400).json({ error: `Create at most ${MAX_NEW_LOCATIONS} new locations at a time` });
  }
  if (!copyOffsets.every(isCopyOffset)) {
    return res.status(400).json({ error: 'offset.x and offset.y must be finite numbers' });
  }

  if (requestedCode !== undefined && (typeof requestedCode !== 'string' || !requestedCode.trim())) {
    return res.status(400).json({ error: 'Invalid location_code' });
  }
  if (requestedCode !== undefined && (normalizedCodes.length > 1 || copyOffsets.length > 1)) {
    return res.status(400).json({ error: 'location_code can only name a single copy of one location' });
  }
  const newCode: string | null = requestedCode?.trim().toUpperCase() ?? null;

  try {
    const created = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      await lockLocationHierarchy(trx, shopId);

      const sources = await trx('warehouse_locations')
        .where({ shop_id: shopId })
        .whereIn('location_code', normalizedCodes)
        .select(
          'location_code',
          'warehouse_id',
          'type',
          'parent_location_code',
          'active',
          'position_x',
          'position_y',
          'width',
          'depth',
          'orientation',
          'rack_levels',
          'zone_type',
          'dock_face',
          'access_front_m',
          'access_rear_m',
          'layout_group_code',
        )
        .forUpdate();

      if (sources.length !== normalizedCodes.length) {
        throw bulkActionError('Zone not found', 404);
      }

      if (sources.some((row: { type: string }) => row.type === 'warehouse')) {
        throw bulkActionError('Warehouse root cannot be duplicated', 400);
      }

      const sourceByCode = new Map<string, (typeof sources)[number]>(
        sources.map((row) => [row.location_code, row] as const),
      );

      const allCodes = await trx('warehouse_locations')
        .where({ shop_id: shopId })
        .select('location_code');

      const existingCodes: string[] = allCodes.map((row: { location_code: string }) => row.location_code);
      if (newCode && existingCodes.some((code) => code.toUpperCase() === newCode)) {
        throw bulkActionError(`Location code already exists: ${newCode}`, 409);
      }
      const nextCode = sequentialCodes(existingCodes);

      const now = new Date();

      // S2B: evaluate every translated copy before any insert, so every
      // affected source is reported and nothing is written on rejection.
      const sourceParentTypes = new Map<string, string | null>(
        (await boundaryLocationQuery(trx, shopId).whereIn('l.location_code', normalizedCodes))
          .map((row: BoundaryLocation) => [row.location_code, row.parent_type ?? null] as const),
      );
      const boundsByWarehouse = new Map<string, WarehouseBounds | null>();
      const outside = new Set<string>();
      const copiesByWarehouse = new Map<string, FloorChange[]>();
      const copies: Array<{ copyIndex: number; source: (typeof sources)[number]; coordinates: Record<string, unknown> }> = [];
      for (const [copyIndex, copyOffset] of copyOffsets.entries()) {
        for (const sourceCode of normalizedCodes) {
          const source = sourceByCode.get(sourceCode)!;
          let coordinates: Record<string, unknown>;
          try {
            coordinates = translatedCoordinates(source, copyOffset);
          } catch (err) {
            if (err instanceof GeometryValidationError) {
              throw new GeometryValidationError(`${sourceCode}: ${err.message}`);
            }
            throw err;
          }
          if (!boundsByWarehouse.has(source.warehouse_id)) {
            boundsByWarehouse.set(source.warehouse_id, await readWarehouseBounds(trx, shopId, source.warehouse_id));
          }
          const copy: BoundaryLocation = { ...source, ...coordinates, parent_type: sourceParentTypes.get(sourceCode) ?? null };
          if (worsensBoundary(null, copy, boundsByWarehouse.get(source.warehouse_id) ?? null)) outside.add(sourceCode);
          addFloorChange(copiesByWarehouse, source.warehouse_id, { before: null, after: copy });
          copies.push({ copyIndex, source, coordinates });
        }
      }
      if (outside.size > 0) throw new WarehouseBoundaryError('LOCATION_OUTSIDE_WAREHOUSE_BOUNDARY', [...outside]);
      for (const [warehouseId, changes] of copiesByWarehouse) await assertNoWorseOverlap(trx, shopId, warehouseId, changes);

      // Every code is known before any parent is set: a parent may be selected after its children.
      const newCodes = copyOffsets.map(() => new Map<string, string>());
      for (const { copyIndex, source } of copies) {
        const prefix = componentCodePrefix(source.type, source.zone_type);
        if (!newCode && !prefix) {
          throw bulkActionError(
            `Unsupported component role for duplication: ${source.location_code}`,
            400,
          );
        }
        newCodes[copyIndex].set(source.location_code, newCode ?? nextCode(prefix!));
      }

      const rows = copies.map(({ copyIndex, source, coordinates }) => {
        const codes = newCodes[copyIndex];
        return {
          shop_id: shopId,
          warehouse_id: source.warehouse_id,
          location_code: codes.get(source.location_code)!,
          type: source.type,
          // A parent copied along is replaced by its copy in the same group; any other parent is kept.
          parent_location_code: codes.get(source.parent_location_code) ?? source.parent_location_code,
          // The same for what it moves with; one that stands on its own does so under its new code.
          layout_group_code: codes.get(source.layout_group_code) ?? source.layout_group_code,
          barcode: null,
          active: source.active,
          ...coordinates,
          width: source.width,
          depth: source.depth,
          orientation: source.orientation,
          // 11.9: stations have no levels; one recorded on an older station is not passed on.
          rack_levels: source.type === 'bin' && RACK_LEVEL_EXCLUDED_ZONE_TYPES.has(source.zone_type ?? '')
            ? null : source.rack_levels,
          zone_type: source.zone_type,
          dock_face: source.dock_face,
          access_front_m: source.access_front_m,
          access_rear_m: source.access_rear_m,
          created_at: now,
          updated_at: now,
        };
      });

      await assertLocationLifecycleEligible(trx, shopId, rows.map((row) => row.location_code), false);
      const created = new Set(rows.map((row) => row.location_code));
      for (const parentCode of new Set(rows.map((row) => row.parent_location_code))) {
        // A new parent has no work yet, and its code was just proven to have no history.
        if (!created.has(parentCode)) await assertProspectiveParentStowEligible(trx, shopId, parentCode);
      }

      // Parents and aisles first: a location is only valid under a parent, and in a group, that exists.
      let remaining = rows;
      while (remaining.length > 0) {
        const waiting = new Set(remaining.map((row) => row.location_code));
        const ready = remaining.filter((row) => !waiting.has(row.parent_location_code)
          && (row.layout_group_code === row.location_code || !waiting.has(row.layout_group_code)));
        if (ready.length === 0) throw bulkActionError('Invalid location hierarchy', 409);
        for (const row of ready) {
          await validateLocationHierarchy(trx, {
            shopId, warehouseId: row.warehouse_id, locationCode: row.location_code,
            parentCode: row.parent_location_code, barcode: null,
          });
        }
        await trx('warehouse_locations').insert(ready);
        remaining = remaining.filter((row) => !ready.includes(row));
      }
      await assertCanonicalAddressesAvailable(trx, shopId, [...created]);

      return rows.map((row, index) => ({
        source_location_code: copies[index].source.location_code as string,
        location_code: row.location_code,
      }));
    });

    return res.status(201).json({
      success: true,
      created,
    });
  } catch (err: unknown) {
    if (err instanceof GeometryValidationError) return res.status(400).json({ error: err.message });
    if (err instanceof WarehouseBoundaryError) return res.status(422).json(err.body());
    const integrityError = locationIntegrityError(err);
    if (integrityError) return res.status(409).json({ error: integrityError });
    const statusCode =
      err instanceof Error
        ? (err as BulkActionError).statusCode
        : undefined;

    if (statusCode) {
      return res.status(statusCode).json({
        error: err instanceof Error ? err.message : 'Bulk duplicate failed',
      });
    }

    console.error('[floor-planning] httpDuplicateZones failed', err);
    return res.status(500).json({ error: 'Failed to duplicate zones' });
  }
}

/**
 * DELETE /api/v1/floor-planning/zones
 *
 * Atomically deletes a selected set after validating the complete set.
 */
export async function httpDeleteZones(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const locationCodes = req.body?.location_codes;

  if (!Array.isArray(locationCodes) || locationCodes.length === 0) {
    return res.status(400).json({ error: 'location_codes must be a non-empty array' });
  }

  const moveChildrenTo = req.body?.move_children_to;
  if (moveChildrenTo !== undefined && (typeof moveChildrenTo !== 'string' || !moveChildrenTo.trim())) {
    return res.status(400).json({ error: 'move_children_to must be a location code' });
  }

  const normalizedCodes: string[] = [];
  const seen = new Set<string>();

  for (const value of locationCodes) {
    if (typeof value !== 'string' || value.trim().length === 0) {
      return res.status(400).json({ error: 'Invalid location_code' });
    }

    const code = value.trim();
    if (seen.has(code)) {
      return res.status(400).json({ error: 'Duplicate location_code in request' });
    }

    seen.add(code);
    normalizedCodes.push(code);
  }

  try {
    const deleted = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      await lockLocationHierarchy(trx, shopId);

      const locations = await trx('warehouse_locations')
        .where({ shop_id: shopId })
        .whereIn('location_code', normalizedCodes)
        .select('location_code', 'type', 'parent_location_code')
        .forUpdate();

      if (locations.length !== normalizedCodes.length) {
        throw bulkActionError('Zone not found', 404);
      }

      if (locations.some((row: { type: string }) => row.type === 'warehouse')) {
        throw bulkActionError(
          'Cannot delete the warehouse root. Manage warehouses in Settings › Warehouse.',
          409,
        );
      }

      await assertLocationLifecycleEligible(trx, shopId, normalizedCodes, false);

      const stocked = await trx('inventory_truth')
        .where({ shop_id: shopId })
        .whereIn('location_code', normalizedCodes)
        .where('on_hand_quantity', '>', 0)
        .first();

      if (stocked) {
        throw bulkActionError(
          'Cannot delete a location with stock. Move or adjust inventory first.',
          409,
        );
      }

      // M7: what is inside is moved, or named in the request too. It never goes along unasked.
      const family = await loadLocationFamily(trx, shopId);
      const inside = locationsInside(family, normalizedCodes);
      if (inside.length > 0) {
        if (moveChildrenTo === undefined) throw new LocationFamilyError('LOCATION_HAS_CHILDREN', inside);
        const children = inside.filter((code) => seen.has(family.get(code)!.parent_location_code ?? ''));
        await moveLocationsInto(trx, shopId, children, moveChildrenTo.trim(), normalizedCodes);
      }

      // Delete deepest selected descendants first so the existing
      // parent_location_code ON DELETE RESTRICT contract remains intact.
      const remaining = new Map(
        locations.map((row: {
          location_code: string;
          parent_location_code: string | null;
        }) => [row.location_code, row]),
      );

      let deletedCount = 0;

      while (remaining.size > 0) {
        const leaves = [...remaining.values()].filter(
          (candidate) =>
            ![...remaining.values()].some(
              (other) => other.parent_location_code === candidate.location_code,
            ),
        );

        if (leaves.length === 0) {
          throw bulkActionError('Invalid location hierarchy', 409);
        }

        const leafCodes = leaves.map((row) => row.location_code);

        const count = await trx('warehouse_locations')
          .where({ shop_id: shopId })
          .whereIn('location_code', leafCodes)
          .delete();

        if (count !== leafCodes.length) {
          throw bulkActionError('Zone not found', 404);
        }

        deletedCount += count;
        for (const code of leafCodes) remaining.delete(code);
      }

      return deletedCount;
    });

    return res.json({
      success: true,
      deleted,
    });
  } catch (err: unknown) {
    if (err instanceof LocationFamilyError) return res.status(409).json(err.body());
    if (err instanceof LocationLifecycleEligibilityError) return res.status(409).json({ error: err.message });
    if (err instanceof WarehouseBoundaryError) return res.status(422).json(err.body());
    const integrityError = locationIntegrityError(err);
    if (integrityError) return res.status(409).json({ error: integrityError });
    const statusCode =
      err instanceof Error
        ? (err as BulkActionError).statusCode
        : undefined;

    if (statusCode) {
      return res.status(statusCode).json({
        error: err instanceof Error ? err.message : 'Bulk delete failed',
      });
    }

    console.error('[floor-planning] httpDeleteZones failed', err);
    return res.status(500).json({ error: 'Failed to delete zones' });
  }
}

/** Same checks as changing the parent of each location by hand. The caller has checked stock and open work. */
async function moveLocationsInto(trx: Knex.Transaction, shopId: number, codes: string[], target: string, leaving: string[]): Promise<void> {
  const parent = await trx('warehouse_locations').where({ shop_id: shopId, location_code: target }).first('location_code', 'type');
  if (!parent) throw bulkActionError('Zone not found', 404);
  if (leaving.includes(target)) throw bulkActionError('Choose a parent that is not being deleted.', 409);
  await assertProspectiveParentStowEligible(trx, shopId, target);
  const rows: Array<BoundaryLocation & { warehouse_id: string; barcode: string | null }> = await boundaryLocationQuery(trx, shopId)
    .whereIn('l.location_code', codes).select('l.barcode').orderBy('l.location_code');
  const changes = new Map<string, FloorChange[]>();
  for (const before of rows) {
    await validateLocationHierarchy(trx, { shopId, warehouseId: before.warehouse_id, locationCode: before.location_code, parentCode: target, barcode: before.barcode });
    const after = { ...before, parent_type: parent.type };
    if (worsensBoundary(before, after, await readWarehouseBounds(trx, shopId, before.warehouse_id))) {
      throw new WarehouseBoundaryError('LOCATION_OUTSIDE_WAREHOUSE_BOUNDARY', [before.location_code]);
    }
    addFloorChange(changes, before.warehouse_id, { before, after });
  }
  for (const [warehouseId, moved] of changes) await assertNoWorseOverlap(trx, shopId, warehouseId, moved);
  for (const code of codes) {
    await trx('warehouse_locations').where({ shop_id: shopId, location_code: code }).update({ parent_location_code: target, updated_at: new Date() });
  }
  await assertCanonicalAddressesAvailable(trx, shopId, codes);
}

/**
 * PATCH /api/v1/floor-planning/zones/active
 *
 * Activates or deactivates several locations, all or none. Everything that has to
 * change along must be named: the answer to an incomplete request lists what is missing.
 */
export async function httpSetZonesActive(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });
  const { location_codes: codes, active } = req.body ?? {};
  if (!Array.isArray(codes) || codes.length === 0 || codes.some((code) => typeof code !== 'string' || !code)) {
    return res.status(400).json({ error: 'location_codes must be a non-empty array of codes' });
  }
  if (new Set(codes).size !== codes.length) return res.status(400).json({ error: 'Duplicate location_code in request' });
  if (typeof active !== 'boolean') return res.status(400).json({ error: 'active must be true or false' });

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      await lockLocationHierarchy(trx, shopId);
      const rows = await trx('warehouse_locations').where({ shop_id: shopId }).whereIn('location_code', codes).select('type').forUpdate();
      if (rows.length !== codes.length) throw bulkActionError('Zone not found', 404);
      if (rows.some((row: { type: string }) => row.type === 'warehouse')) throw bulkActionError('The warehouse floor cannot be activated or deactivated here', 400);
      return setLocationsActive(trx, shopId, codes, active, (warehouseId) => readWarehouseBounds(trx, shopId, warehouseId));
    });
    return res.json({ success: true, ...result });
  } catch (err: unknown) {
    if (err instanceof LocationFamilyError) return res.status(409).json(err.body());
    if (err instanceof LocationLifecycleEligibilityError) return res.status(409).json({ error: err.message });
    if (err instanceof WarehouseBoundaryError) return res.status(422).json(err.body());
    const integrityError = locationIntegrityError(err);
    if (integrityError) return res.status(409).json({ error: integrityError });
    const statusCode = err instanceof Error ? (err as BulkActionError).statusCode : undefined;
    if (statusCode) return res.status(statusCode).json({ error: (err as Error).message });
    console.error('[floor-planning] httpSetZonesActive failed', err);
    return res.status(500).json({ error: 'Failed to change these locations' });
  }
}

const LAYOUT_GROUP_STATES = ['inherited', 'grouped', 'independent'];

/**
 * PATCH /api/v1/floor-planning/zones/layout-group
 * -------------------------------------------------
 * What racks and stations move with on the floor plan (migration 0298). Changes no identity, parent, stock or
 * work, so a location in use is not refused. All or nothing.
 *
 * Body: { location_codes: string[]; state: 'inherited' | 'grouped' | 'independent'; aisle_code?: string }
 */
export async function httpUpdateLayoutGroup(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const { location_codes: requested, state, aisle_code: aisle } = req.body ?? {};
  if (!Array.isArray(requested) || requested.length === 0 || requested.some((code) => typeof code !== 'string' || !code.trim())) {
    return res.status(400).json({ error: 'location_codes must be a non-empty array of codes' });
  }
  const codes: string[] = requested.map((code: string) => code.trim());
  if (new Set(codes).size !== codes.length) return res.status(400).json({ error: 'Duplicate location_code in request' });
  if (!LAYOUT_GROUP_STATES.includes(state)) return res.status(400).json({ error: 'state must be inherited | grouped | independent' });
  if (state === 'grouped' ? typeof aisle !== 'string' || !aisle.trim() : aisle != null) {
    return res.status(400).json({ error: 'aisle_code is required for grouped, and only then' });
  }

  try {
    const updated = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      await lockLocationHierarchy(trx, shopId);
      const rows = await trx('warehouse_locations').where({ shop_id: shopId }).whereIn('location_code', codes)
        .select('location_code', 'type').forUpdate();
      if (rows.length !== codes.length) throw bulkActionError('Zone not found', 404);
      if (rows.some((row: { type: string }) => row.type !== 'bin' && row.type !== 'shelf')) {
        throw bulkActionError('Only racks and stations can be part of an aisle group', 400);
      }
      // The database accepts only an aisle of the same shop and warehouse.
      return trx('warehouse_locations').where({ shop_id: shopId }).whereIn('location_code', codes).update({
        layout_group_code: state === 'grouped' ? aisle.trim() : state === 'independent' ? trx.ref('location_code') : null,
        updated_at: new Date(),
      });
    });
    return res.json({ success: true, updated });
  } catch (err: unknown) {
    const integrityError = locationIntegrityError(err);
    if (integrityError) return res.status(409).json({ error: integrityError });
    const statusCode = err instanceof Error ? (err as BulkActionError).statusCode : undefined;
    if (statusCode) return res.status(statusCode).json({ error: (err as Error).message });
    console.error('[floor-planning] httpUpdateLayoutGroup failed', err);
    return res.status(500).json({ error: 'Failed to update layout group' });
  }
}

/**
 * PATCH /api/v1/floor-planning/zones/positions
 * -------------------------------------------------
 * Atomically updates the canvas position of multiple tenant-owned locations.
 *
 * Body:
 * {
 *   positions: Array<{
 *     location_code: string;
 *     position_x: number;
 *     position_y: number;
 *   }>
 * }
 *
 * Contract:
 * - all requested locations must belong to the authenticated shop;
 * - warehouse/root locations cannot be moved through this operation;
 * - duplicate / malformed entries are rejected before mutation;
 * - all updates commit together or roll back together.
 */

export async function httpUpdateZonePositions(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const positions = req.body?.positions;

  if (!Array.isArray(positions) || positions.length === 0) {
    return res.status(400).json({
      error: 'positions must be a non-empty array',
    });
  }

  const seen = new Set<string>();

  for (const item of positions) {
    if (!item || typeof item !== 'object') {
      return res.status(400).json({ error: 'Invalid position entry' });
    }

    const locationCode = item.location_code;
    const positionX = item.position_x;
    const positionY = item.position_y;

    if (
      typeof locationCode !== 'string'
      || locationCode.trim().length === 0
      || positionX === undefined
      || positionY === undefined
    ) {
      return res.status(400).json({ error: 'Invalid position entry' });
    }

    try {
      validateGeometry({ position_x: positionX, position_y: positionY });
    } catch (err) {
      if (err instanceof GeometryValidationError) return res.status(400).json({ error: `${locationCode}: ${err.message}` });
      throw err;
    }

    const normalizedCode = locationCode.trim();

    if (seen.has(normalizedCode)) {
      return res.status(400).json({
        error: 'Duplicate location_code in positions',
      });
    }

    seen.add(normalizedCode);
  }

  try {
    const updatedCount = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      // S2B: same lock as every other geometry write, so the root boundary
      // cannot change while this batch is evaluated.
      await lockLocationHierarchy(trx, shopId);

      const requestedCodes = positions.map(
        (item: { location_code: string }) => item.location_code.trim(),
      );

      // Lock the complete requested set before mutation. Tenant scoping is
      // explicit even with RLS so a foreign location is indistinguishable
      // from a missing one.
      const existing = await trx('warehouse_locations')
        .where({ shop_id: shopId })
        .whereIn('location_code', requestedCodes)
        .select('location_code', 'type')
        .forUpdate();

      if (existing.length !== requestedCodes.length) {
        const err = new Error('Zone not found');
        (err as Error & { statusCode?: number }).statusCode = 404;
        throw err;
      }

      if (existing.some((row: { type: string }) => row.type === 'warehouse')) {
        const err = new Error('Warehouse root cannot be moved');
        (err as Error & { statusCode?: number }).statusCode = 400;
        throw err;
      }

      // S2B: evaluate the complete batch before any update; reject atomically
      // with every location whose move would worsen its boundary overflow.
      const currentRows: Array<BoundaryLocation & { warehouse_id: string | null }> =
        await boundaryLocationQuery(trx, shopId).whereIn('l.location_code', requestedCodes);
      const currentByCode = new Map(currentRows.map((row) => [row.location_code, row] as const));
      const boundsByWarehouse = new Map<string, WarehouseBounds | null>();
      const outside: string[] = [];
      const movesByWarehouse = new Map<string, FloorChange[]>();
      for (const item of positions as Array<{ location_code: string; position_x: number | null; position_y: number | null }>) {
        const before = currentByCode.get(item.location_code.trim());
        if (!before?.warehouse_id) continue;
        if (!boundsByWarehouse.has(before.warehouse_id)) {
          boundsByWarehouse.set(before.warehouse_id, await readWarehouseBounds(trx, shopId, before.warehouse_id));
        }
        const after = { ...before, position_x: item.position_x, position_y: item.position_y };
        if (worsensBoundary(before, after, boundsByWarehouse.get(before.warehouse_id) ?? null)) {
          outside.push(before.location_code);
        }
        addFloorChange(movesByWarehouse, before.warehouse_id, { before, after });
      }
      if (outside.length > 0) throw new WarehouseBoundaryError('LOCATION_OUTSIDE_WAREHOUSE_BOUNDARY', outside);
      for (const [warehouseId, moves] of movesByWarehouse) await assertNoWorseOverlap(trx, shopId, warehouseId, moves);

      const now = new Date();

      for (const item of positions as Array<{
        location_code: string;
        position_x: number | null;
        position_y: number | null;
      }>) {
        const locationCode = item.location_code.trim();

        const count = await trx('warehouse_locations')
          .where({
            shop_id: shopId,
            location_code: locationCode,
          })
          .update({
            position_x: item.position_x,
            position_y: item.position_y,
            updated_at: now,
          });

        if (count !== 1) {
          const err = new Error('Zone not found');
          (err as Error & { statusCode?: number }).statusCode = 404;
          throw err;
        }
      }

      return positions.length;
    });

    return res.json({
      success: true,
      updated: updatedCount,
    });
  } catch (err: unknown) {
    if (err instanceof WarehouseBoundaryError) return res.status(422).json(err.body());
    const statusCode =
      err instanceof Error
        ? (err as Error & { statusCode?: number }).statusCode
        : undefined;

    if (statusCode === 404) {
      return res.status(404).json({ error: 'Zone not found' });
    }

    if (statusCode === 400) {
      return res.status(400).json({
        error: err instanceof Error
          ? err.message
          : 'Invalid position update',
      });
    }

    console.error('[floor-planning] httpUpdateZonePositions failed', err);
    return res.status(500).json({
      error: 'Failed to update zone positions',
    });
  }
}

/**
 * FP-SPATIAL-S2B — boundary data access. Callers hold lockLocationHierarchy,
 * which every Floor Planning geometry write takes first, so a root boundary
 * and the components evaluated against it cannot change concurrently.
 */
async function readWarehouseBounds(
  trx: Knex.Transaction,
  shopId: number,
  warehouseId: string | null | undefined,
): Promise<WarehouseBounds | null> {
  const warehouse = warehouseId ? await trx('warehouses')
    .where({ shop_id: shopId, warehouse_id: warehouseId })
    .first('root_location_code') : null;
  const root = warehouse?.root_location_code ? await trx('warehouse_locations')
    .where({ shop_id: shopId, warehouse_id: warehouseId, location_code: warehouse.root_location_code })
    .first('location_code', 'type', 'parent_location_code', 'position_x', 'position_y', 'width', 'depth') : null;
  if (!root || root.type !== 'warehouse' || root.parent_location_code !== null) {
    throw new WarehouseBoundaryError('WAREHOUSE_BOUNDARY_ROOT_INVALID', warehouse?.root_location_code ? [warehouse.root_location_code] : []);
  }
  return warehouseBounds(root);
}

/** Locations with their explicit parent's type (nested-address identity). */
function boundaryLocationQuery(trx: Knex.Transaction, shopId: number) {
  return trx('warehouse_locations as l')
    .leftJoin('warehouse_locations as p', function joinParent() {
      this.on('p.shop_id', '=', 'l.shop_id').andOn('p.location_code', '=', 'l.parent_location_code');
    })
    .where('l.shop_id', shopId)
    .select('l.location_code', 'l.type', 'l.active', 'l.warehouse_id', 'l.position_x', 'l.position_y',
      'l.width', 'l.depth', 'p.type as parent_type');
}

function addFloorChange(byWarehouse: Map<string, FloorChange[]>, warehouseId: string, change: FloorChange): void {
  byWarehouse.set(warehouseId, [...(byWarehouse.get(warehouseId) ?? []), change]);
}

/**
 * MAP-02 05.8 — refuse a write that creates or enlarges an overlap. Runs after
 * the boundary check and before any write, under lockLocationHierarchy, so two
 * writers for the same space are judged one after the other.
 */
async function assertNoWorseOverlap(
  trx: Knex.Transaction,
  shopId: number,
  warehouseId: string,
  changes: FloorChange[],
): Promise<void> {
  if (!changes.some(({ after }) => after.type === 'bin' && after.position_x != null && after.position_y != null)) return;
  const changedCodes = new Set(changes.filter(({ before }) => before).map(({ after }) => after.location_code));
  const placed: BoundaryLocation[] = await boundaryLocationQuery(trx, shopId)
    .where({ 'l.warehouse_id': warehouseId, 'l.type': 'bin', 'l.active': true })
    .whereNotNull('l.position_x').whereNotNull('l.position_y');
  const overlapping = worsenedOverlaps(changes, placed.filter(row => !changedCodes.has(row.location_code)));
  if (overlapping.length > 0) throw new WarehouseBoundaryError('LOCATION_OVERLAP', overlapping);
}

async function parentTypeOf(trx: Knex.Transaction, shopId: number, parentCode: string | null): Promise<string | null> {
  if (!parentCode) return null;
  const parent = await trx('warehouse_locations')
    .where({ shop_id: shopId, location_code: parentCode })
    .first('type');
  return parent?.type ?? null;
}

/**
 * PATCH /api/v1/floor-planning/zones/:locationCode
 * -------------------------------------------------
 * Updates a zone's active status, barcode, or parent.
 * location_code itself is immutable (it's the PK).
 *
 * Body: { active?, barcode?, parent_location_code?, zone_type? }
 * Geometry: { position_x?, position_y?, width?, depth?, orientation?, rack_levels? }
 */
export async function httpUpdateZone(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const locationCode = req.params.locationCode;
  if (typeof locationCode !== 'string') return res.status(400).json({ error: 'locationCode is required' });
  const { 
    active, 
    barcode, 
    parent_location_code, 
    position_x, 
    position_y, 
    width, 
    depth, 
    orientation, 
    rack_levels, 
    rack_level,
    zone_type,
    dock_face,
    access_front_m,
    access_rear_m
  } = req.body;

  if (dock_face !== undefined && dock_face !== null && !isDockFace(dock_face)) {
    return res.status(400).json({
      error: 'dock_face must be north | south | east | west | none | null',
    });
  }


  try {
    const placements = await db.transaction<ReturnPlacement[] | null>(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      await lockLocationHierarchy(trx, shopId);

    const current = await trx('warehouse_locations')
      .where({ shop_id: shopId, location_code: locationCode })
      .select('location_code', 'active', 'zone_type', 'type', 'warehouse_id', 'parent_location_code', 'barcode', 'position_x', 'position_y', 'width', 'depth', 'rack_level')
      .forUpdate()
      .first();

    if (!current) throw new Error('Zone not found');
    validateGeometry(req.body, current);
    if (active !== undefined && typeof active !== 'boolean') throw new GeometryValidationError('active must be true or false');
    const identityChanged =
      (barcode !== undefined && (barcode?.trim() ?? null) !== current.barcode) ||
      (parent_location_code !== undefined && (parent_location_code?.trim() ?? null) !== current.parent_location_code) ||
      (zone_type !== undefined && (zone_type ?? null) !== current.zone_type) ||
      // Package 4 closure: repositioning a level is gated by the same stock,
      // reservation, unit, stow and count dependencies as other identity edits.
      (rack_level !== undefined && (rack_level ?? null) !== (current.rack_level ?? null));
    if (identityChanged) await assertLocationLifecycleEligible(trx, shopId, [locationCode]);

    if (parent_location_code !== undefined || barcode !== undefined) {
      await validateLocationHierarchy(trx, {
        shopId, warehouseId: current.warehouse_id, locationCode,
        parentCode: parent_location_code !== undefined
          ? parent_location_code?.trim() ?? null : current.parent_location_code,
        barcode: barcode !== undefined ? barcode?.trim() ?? null : current.barcode,
      });
    }

    if (parent_location_code !== undefined && (parent_location_code?.trim() ?? null) !== current.parent_location_code) {
      await assertProspectiveParentStowEligible(trx, shopId, parent_location_code?.trim() ?? null);
    }


    const geometryChanged = [position_x, position_y, width, depth].some((value) => value !== undefined);
    const nextGeometry = {
      position_x: position_x !== undefined ? position_x : current.position_x,
      position_y: position_y !== undefined ? position_y : current.position_y,
      width: width !== undefined ? width : current.width,
      depth: depth !== undefined ? depth : current.depth,
    };

    if (current.type === 'warehouse' && geometryChanged) {
      // Validate the configured identity even when editing a noncanonical
      // warehouse-type row. Only the configured root defines the boundary.
      const bounds = await readWarehouseBounds(trx, shopId, current.warehouse_id);
      const warehouse = await trx('warehouses')
        .where({ shop_id: shopId, warehouse_id: current.warehouse_id }).first('root_location_code');
      if (warehouse.root_location_code === current.location_code) {
        const childQuery = boundaryLocationQuery(trx, shopId)
          .whereNot('l.type', 'warehouse')
          .where('l.active', true) // An inactive location is checked when it returns (M8).
          .whereNotNull('l.position_x')
          .whereNotNull('l.position_y');
        childQuery.where('l.warehouse_id', current.warehouse_id);
        const children: BoundaryLocation[] = await childQuery;
        const excluded = componentsNewlyExcluded(bounds, warehouseBounds(nextGeometry), children);
        if (excluded.length > 0) throw new WarehouseBoundaryError('WAREHOUSE_BOUNDARY_EXCLUDES_COMPONENTS', excluded);
      }
    } else if (current.type !== 'warehouse' && (geometryChanged || parent_location_code !== undefined)) {
      // S2B: a component edit may not move its footprint further outside the
      // boundary. Legacy out-of-bounds rows stay editable and correctable.
      const bounds = await readWarehouseBounds(trx, shopId, current.warehouse_id);
      const nextParent = parent_location_code !== undefined
        ? parent_location_code?.trim() ?? null : current.parent_location_code;
      const before: BoundaryLocation = { ...current, parent_type: await parentTypeOf(trx, shopId, current.parent_location_code) };
      const after: BoundaryLocation = { ...current, ...nextGeometry, parent_type: await parentTypeOf(trx, shopId, nextParent) };
      if (worsensBoundary(before, after, bounds)) {
        throw new WarehouseBoundaryError('LOCATION_OUTSIDE_WAREHOUSE_BOUNDARY', [locationCode]);
      }
      await assertNoWorseOverlap(trx, shopId, current.warehouse_id, [{ before, after }]);
    }

    const nextZoneType =
      zone_type !== undefined ? zone_type : current.zone_type;

    if (
      dock_face !== undefined &&
      dock_face !== null &&
      !isDockZoneType(nextZoneType)
    ) {
      throw new Error('dock_face requires zone_type ship or receive');
    }

    const updates: Record<string, unknown> = { updated_at: new Date() };
      if (barcode !== undefined)              updates.barcode = barcode?.trim() ?? null;
      if (parent_location_code !== undefined) updates.parent_location_code = parent_location_code?.trim() ?? null;
      if (position_x !== undefined)           updates.position_x = position_x ?? null;
      if (position_y !== undefined)           updates.position_y = position_y ?? null;
      if (width !== undefined)                updates.width = width ?? null;
      if (depth !== undefined)                updates.depth = depth ?? null;
      if (orientation !== undefined)          updates.orientation = orientation ?? 0;
      if (rack_levels !== undefined)          updates.rack_levels = rack_levels ?? null;
      if (rack_level !== undefined)           updates.rack_level = rack_level ?? null;
      if (zone_type !== undefined)            updates.zone_type = zone_type ?? null;

      // ZONE-SHAPE-01b: leaving a dock zone clears stale physical dock intent.
      // Otherwise explicit null restores Auto and explicit faces persist merchant truth.
      if (zone_type !== undefined && !isDockZoneType(nextZoneType)) {
        updates.dock_face = null;
      } else if (dock_face !== undefined) {
        updates.dock_face = dock_face;
      }

      // P5-1: only storage racks have access space. A rack that becomes a station or a shelf position loses it.
      const nextKind = { type: current.type, zone_type: nextZoneType, rack_level: rack_level !== undefined ? rack_level : current.rack_level };
      const accessParent = await parentTypeOf(trx, shopId, (updates.parent_location_code !== undefined ? updates.parent_location_code : current.parent_location_code) as string | null);
      assertAccessSpaceOffered([access_front_m, access_rear_m], nextKind, accessParent);
      if (!accessSpaceOffered(nextKind, accessParent)) {
        updates.access_front_m = null;
        updates.access_rear_m = null;
      } else {
        if (access_front_m !== undefined) updates.access_front_m = access_front_m;
        if (access_rear_m !== undefined) updates.access_rear_m = access_rear_m;
      }

      const updated = await trx('warehouse_locations')
        .where({ shop_id: shopId, location_code: locationCode })
        .update(updates);

      if (updated === 0) throw new Error('Zone not found');
      const readdressed = (parent_location_code !== undefined && updates.parent_location_code !== current.parent_location_code)
        || (barcode !== undefined && updates.barcode !== current.barcode);
      if (readdressed) await assertCanonicalAddressesAvailable(trx, shopId, [locationCode]);
      if (active === undefined) return null;
      return (await setLocationsActive(trx, shopId, [locationCode], active, (warehouseId) => readWarehouseBounds(trx, shopId, warehouseId))).placements;
    });

    return res.json({ success: true, ...(placements ? { placements } : {}) });
  } catch (err: any) {
    if (err instanceof LocationFamilyError) return res.status(409).json(err.body());
    if (err instanceof LocationLifecycleEligibilityError) return res.status(409).json({ error: err.message });
    if (err instanceof GeometryValidationError) return res.status(400).json({ error: err.message });
    const integrityError = locationIntegrityError(err);
    if (integrityError) return res.status(409).json({ error: integrityError });
    if (err.message === 'Zone not found') return res.status(404).json({ error: err.message });
    if (err.message === 'dock_face requires zone_type ship or receive') {
      return res.status(400).json({ error: err.message });
    }
    if (err instanceof WarehouseBoundaryError) return res.status(422).json(err.body());
    if (err.code === '23505') return res.status(409).json({ error: 'Barcode already assigned to another location' });
    console.error('[floor-planning] httpUpdateZone failed', err);
    return res.status(500).json({ error: 'Failed to update zone' });
  }
}

/**
 * DELETE /api/v1/floor-planning/zones/:locationCode
 * --------------------------------------------------
 * Deletes a zone. Blocked if zone is a warehouse root (type = 'warehouse')
 * or has inventory. Children deletion is blocked by ON DELETE RESTRICT — parent must be
 * emptied before removal. Root lifecycle belongs to Settings › Warehouse (ISS-236).
 */
export async function httpDeleteZone(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const locationCode = req.params.locationCode;

  try {
    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      await lockLocationHierarchy(trx, shopId);
      // Block delete of warehouse root — lifecycle belongs to Settings › Warehouse (ISS-236)
      const location = await trx('warehouse_locations')
        .where({ shop_id: shopId, location_code: locationCode })
        .select('type')
        .first();
      if (!location) throw new Error('Zone not found');
      if (location.type === 'warehouse') {
        throw new Error('Cannot delete the warehouse root. Manage warehouses in Settings › Warehouse.');
      }
      await assertLocationLifecycleEligible(trx, shopId, [String(locationCode)], false);
      // Block delete if bin has stock
      const stock = await trx('inventory_truth')
        .where({ shop_id: shopId, location_code: locationCode })
        .where('on_hand_quantity', '>', 0)
        .first();

      if (stock) {
        throw new Error('Cannot delete a location with stock. Move or adjust inventory first.');
      }

      const inside = locationsInside(await loadLocationFamily(trx, shopId), [String(locationCode)]);
      if (inside.length > 0) throw new LocationFamilyError('LOCATION_HAS_CHILDREN', inside);

      const deleted = await trx('warehouse_locations')
        .where({ shop_id: shopId, location_code: locationCode })
        .delete();

      if (deleted === 0) throw new Error('Zone not found');
    });

    console.info('[floor-planning] zone deleted', { shopId, locationCode });
    return res.json({ success: true });
  } catch (err: any) {
    if (err instanceof LocationFamilyError) return res.status(409).json(err.body());
    if (err instanceof LocationLifecycleEligibilityError) return res.status(409).json({ error: err.message });
    if (err.message === 'Zone not found') return res.status(404).json({ error: err.message });
    if (err.message?.includes('Cannot delete')) return res.status(409).json({ error: err.message });
    console.error('[floor-planning] httpDeleteZone failed', err);
    return res.status(500).json({ error: 'Failed to delete zone' });
  }
}

/** What a refused label request answers. Nothing was recorded. */
async function labelRefusal(res: Response, err: unknown, shopId: number, codes: string[]) {
  if (err instanceof LabelSelectionStaleError) {
    return res.status(409).json({
      error: 'Some of these locations moved, became inactive or were removed. No label was generated.',
      code: err.code,
      locations: err.locations,
    });
  }
  if (err instanceof LabelFormatIncompatibleError) {
    const formats = err.formatId === SINGLE_LABEL_FORMAT ? undefined
      : await assessWarehouseLabelFormats(await loadPrintableZones(shopId, codes));
    return labelIncompatible(res, err, formats);
  }
  const integrityError = locationIntegrityError(err);
  if (integrityError) return res.status(409).json({ error: integrityError });
  console.error('[floor-planning] label generation failed', err);
  return res.status(500).json({ error: 'Failed to generate labels' });
}

/**
 * POST /api/v1/floor-planning/zones/:locationCode/print
 * One location's label (an aisle: its placard). `address` is the one the person saw.
 */
export async function httpPrintBarcode(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });
  const locationCode = String(req.params.locationCode);
  const { address } = (req.body ?? {}) as { address?: unknown };
  if (address !== undefined && typeof address !== 'string') return res.status(400).json({ error: 'address must be text' });
  try {
    const pdf = await generateLocationLabels(shopId, { codes: [locationCode], formatId: SINGLE_LABEL_FORMAT,
      shown: address === undefined ? undefined : { [locationCode]: address } });
    if (!pdf) return res.status(404).json({ error: 'Zone not found' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${locationCode}.pdf"`);
    return res.send(pdf);
  } catch (err) {
    return labelRefusal(res, err, shopId, [locationCode]).catch((error) => {
      console.error('[floor-planning] httpPrintBarcode failed', error);
      return res.status(500).json({ error: 'Failed to generate label' });
    });
  }
}

/**
 * Active printable location zones for a selection, with the shared address
 * attached. For the MI-D24 compatibility check, which writes nothing.
 */
async function loadPrintableZones(shopId: number, locationCodes: string[]): Promise<WarehouseLabelZone[]> {
  return db.transaction<WarehouseLabelZone[]>(async (trx) => {
    await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
    // Every active location is printable. The override plays no part: a label
    // prints and encodes the address (Release D, CA-1).
    const rows = await trx('warehouse_locations')
      .where({ shop_id: shopId })
      .whereIn('location_code', locationCodes)
      .andWhere({ active: true })
      .orderBy('location_code')
      .select('location_code', 'type', 'zone_type');
    const addresses = await loadLocationAddresses(trx, shopId, rows.map((r: WarehouseLabelZone) => r.location_code));
    return rows.map((r: WarehouseLabelZone) => ({ ...r, address: addresses.get(r.location_code) ?? null }));
  });
}

function labelIncompatible(res: Response, err: LabelFormatIncompatibleError, formats?: Record<string, string[]>) {
  return res.status(422).json({
    error: 'Some labels cannot show their full address on this format.',
    code: err.code,
    formatId: err.formatId,
    incompatible: err.incompatible,
    ...(formats ? { compatibleFormats: Object.keys(formats).filter((id) => id !== SINGLE_LABEL_FORMAT && formats[id].length === 0) } : {}),
  });
}

/**
 * POST /api/v1/floor-planning/zones/print-compatibility
 * MI-D24 — which selected labels each format can print with the full address,
 * decided by the same planners the PDF generator uses.
 */
export async function httpLabelFormatCompatibility(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });
  const { locationCodes } = req.body as { locationCodes?: string[] };
  if (!Array.isArray(locationCodes) || locationCodes.length === 0) {
    return res.status(400).json({ error: 'locationCodes required' });
  }
  try {
    const zones = await loadPrintableZones(shopId, locationCodes);
    const formats = await assessWarehouseLabelFormats(zones);
    // The single label is a choice for one location only (Release D, slice 4).
    if (locationCodes.length !== 1) delete formats[SINGLE_LABEL_FORMAT];
    return res.json({ formats });
  } catch (err) {
    console.error('[floor-planning] httpLabelFormatCompatibility failed', err);
    return res.status(500).json({ error: 'Failed to check label formats' });
  }
}

/**
 * POST /api/v1/floor-planning/zones/print-batch
 * Labels for a selection, all or none. `addresses` holds, per location code, the address the person saw.
 */
export async function httpBatchPrintBarcodes(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });
  const { locationCodes, formatId, addresses } = req.body as { locationCodes?: string[]; formatId?: string; addresses?: Record<string, string> };
  if (!Array.isArray(locationCodes) || locationCodes.length === 0) {
    return res.status(400).json({ error: 'locationCodes required' });
  }
  if (addresses !== undefined && (addresses === null || typeof addresses !== 'object' || Array.isArray(addresses))) {
    return res.status(400).json({ error: 'addresses must be an object' });
  }
  if (formatId === SINGLE_LABEL_FORMAT) return res.status(400).json({ error: 'formatId must be a sheet format' });
  const codes = locationCodes.map(String);
  try {
    const pdf = await generateLocationLabels(shopId, { codes, formatId: formatId ?? 'avery-5160', shown: addresses });
    if (!pdf) return res.status(404).json({ error: 'No printable zones in selection' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="warehouse-labels.pdf"');
    return res.send(pdf);
  } catch (err) {
    return labelRefusal(res, err, shopId, codes).catch((error) => {
      console.error('[floor-planning] httpBatchPrintBarcodes failed', error);
      return res.status(500).json({ error: 'Failed to generate label sheet' });
    });
  }
}

/**
 * POST /api/v1/floor-planning/products/print-batch
 * -------------------------------------------------
 * SHOP-REV-01m. Re-fetches variants by id rather than trusting client
 * payload — same principle as httpBatchPrintBarcodes.
 *
 * Mints LSP- for any selected variant that lacks one, so a merchant can
 * select 200 unlabelled products and get 200 labels in one action rather
 * than printing each to trigger its mint.
 * 
 * The mint loop is sequential per variant, reusing ensureVariantBarcode's
 * savepoint path rather than a bulk UPDATE. At catalog scale (50k SKUs) this
 * is the obvious optimisation target — measure before changing it.
 */
export async function httpBatchPrintProductBarcodes(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const { lasyncroVariantIds, formatId } = req.body as { lasyncroVariantIds?: string[]; formatId?: string };
  if (!Array.isArray(lasyncroVariantIds) || lasyncroVariantIds.length === 0) {
    return res.status(400).json({ error: 'lasyncroVariantIds required' });
  }

  try {
    const variants = await db.transaction<ProductLabelVariant[]>(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      for (const id of lasyncroVariantIds) {
        await ensureVariantBarcode(trx, shopId, id);
      }

      const rows = await trx('variants as v')
        .leftJoin('products as p', function () {
          this.on('p.lasyncro_product_id', 'v.lasyncro_product_id')
              .andOn('p.shop_id', trx.raw('?', [shopId]));
        })
        .where('v.shop_id', shopId)
        .whereIn('v.lasyncro_variant_id', lasyncroVariantIds)
        .whereNotNull('v.lasyncro_barcode')
        .orderBy('v.sku')
        .select('v.lasyncro_variant_id', 'v.lasyncro_barcode', 'v.sku', 'p.title as product_title', 'v.title as variant_title');
      return rows as ProductLabelVariant[];
    });

    if (!variants.length) return res.status(404).json({ error: 'No printable products in selection' });

    const pdfBuffer = await generateProductLabelSheetPdf(variants, formatId ?? 'thermal-50x25');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="product-labels.pdf"');
    return res.send(pdfBuffer);
  } catch (err) {
    console.error('[floor-planning] httpBatchPrintProductBarcodes failed', err);
    return res.status(500).json({ error: 'Failed to generate product label sheet' });
  }
}
import type { Request, Response } from 'express';
import type { Knex } from 'knex';
import { withTenant } from '@lasyncro/backend-core/db.js';

type StockState = 'positive' | 'confirmed_zero' | 'unknown' | 'inconsistent';
interface StockRow { location_code: string; quantity: number; state: StockState }
interface Stock { state: StockState; quantity: number | null; locations: StockRow[] }
interface Product {
  variant_id: string; product_name: string | null; variant: string | null;
  image_url: string | null; sku: string | null; barcode: string | null;
}

// Explicit projection only. No paid resolver, representative unit or inventory writer.
function products(trx: Knex.Transaction, shopId: number) {
  return trx('variants as v').join('products as p', function () {
    this.on('p.lasyncro_product_id', '=', 'v.lasyncro_product_id').andOn('p.shop_id', '=', 'v.shop_id');
  }).where({ 'v.shop_id': shopId, 'p.shop_id': shopId }).select(
    'v.lasyncro_variant_id as variant_id', 'p.title as product_name', 'v.title as variant',
    'v.image_url', 'v.sku', trx.raw('COALESCE(v.barcode, v.lasyncro_barcode) AS barcode'),
  );
}

async function stock(trx: Knex.Transaction, shopId: number, variantId: string, locationCode?: string): Promise<Stock> {
  const query = trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: variantId });
  if (locationCode !== undefined) query.where({ location_code: locationCode });
  const rows = await query.select('location_code', 'on_hand_quantity').orderBy('location_code');
  const locations: StockRow[] = [];
  for (const row of rows) {
    const quantity = Number(row.on_hand_quantity);
    let state: StockState = !Number.isSafeInteger(quantity) || quantity < 0 ? 'inconsistent' : quantity > 0 ? 'positive' : 'unknown';
    if (quantity === 0) {
      // Rebuild can synthesize zero without physical evidence. Confirm zero only
      // against the physical ledger predicates used by rebuildInventoryProjection.
      // This is a private certainty check, never movement-history disclosure.
      const evidence = await trx('inventory_movements')
        .where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: row.location_code })
        .where(function () {
          this.whereIn('movement_type', ['inbound_purchase', 'refund_return', 'manual_adjustment',
            'opening_balance', 'opening_inventory_reconcile', 'location_transfer',
            'pick_removal', 'fulfillment_removal', 'damage', 'shrinkage'])
            .orWhere(function () { this.where({ movement_type: 'sale', triggered_by: 'pick_scan' }); })
            .orWhere(function () {
              this.where('movement_type', 'reconciliation_correction')
                .whereRaw("COALESCE(reference_type, '') <> 'canonical_repair'")
                .whereRaw("NOT (COALESCE(triggered_by, '') = 'inv_sale_backfill_01' AND reference_type = 'inventory_movement')");
            });
        }).count('* as count').sum('quantity_delta as quantity').first();
      if (Number(evidence?.count) > 0) state = Number(evidence?.quantity) === 0 ? 'confirmed_zero' : 'inconsistent';
    }
    locations.push({ location_code: row.location_code, quantity, state });
  }
  const state: StockState = locations.some(r => r.state === 'inconsistent') ? 'inconsistent'
    : locations.length === 0 || locations.some(r => r.state === 'unknown') ? 'unknown'
      : locations.some(r => r.quantity > 0) ? 'positive' : 'confirmed_zero';
  return { state, quantity: state === 'unknown' ? null : locations.reduce((sum, r) => sum + r.quantity, 0), locations };
}

/** Dedicated Scan Info: tenant-scoped, read-only, same safe fields at every tier. */
export async function httpGetScanInfo(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId || !req.user?.userId) return res.status(401).json({ error: 'Unauthorized' });
  const scan = typeof req.query.scan === 'string' ? req.query.scan.trim() : '';
  if (!scan || scan.length > 255 || /[\u0000-\u001f\u007f]/.test(scan)) {
    return res.status(400).json({ error: 'SCAN_INFO_INVALID_IDENTIFIER' });
  }
  res.setHeader('Cache-Control', 'no-store');
  try {
    const matches = await withTenant(shopId, async trx => {
      // Collect ALL namespaces; equality in one namespace must not hide another.
      const variants: Product[] = await products(trx, shopId).where(function () {
        this.where('v.barcode', scan).orWhere('v.sku', scan).orWhere('v.lasyncro_barcode', scan)
          .orWhereIn('v.lasyncro_variant_id', trx('external_product_identity_map').where({ shop_id: shopId })
            .where(function () { this.where('barcode', scan).orWhere('external_sku', scan); }).select('lasyncro_variant_id'))
          .orWhereIn('v.lasyncro_variant_id', trx('barcode_print_jobs').where({ shop_id: shopId, barcode_value: scan })
            .whereNot('label_type', 'invoice').select('lasyncro_variant_id'));
      }).orderBy('v.lasyncro_variant_id');
      const units = await trx('inventory_units').where({ shop_id: shopId, lasyncro_unit_id: scan })
        .select('lasyncro_variant_id', 'lasyncro_unit_id', 'status', 'current_location_code');
      // Canonical locationIdentity exact code/override semantics, enumerated so
      // ambiguous locations can coexist with product and LSU candidates.
      const locations = await trx('warehouse_locations').where({ shop_id: shopId })
        .where(function () { this.where('location_code', scan).orWhere('barcode', scan); })
        .select('location_code').orderBy('location_code');
      const result: unknown[] = [];
      for (const v of variants) result.push({ kind: 'product', ...v, stock: await stock(trx, shopId, v.variant_id) });
      for (const unit of units) {
        const v: Product | undefined = await products(trx, shopId).where('v.lasyncro_variant_id', unit.lasyncro_variant_id).first();
        if (v) result.push({ kind: 'lsu', ...v, lsu: {
          identity: unit.lasyncro_unit_id, status: unit.status, location_code: unit.current_location_code,
        } });
      }
      for (const location of locations) {
        const contents: Array<Product & { stock: Stock }> = [];
        // Units can record a product at this location without a quantity
        // projection. Include that identity with UNKNOWN quantity, never count
        // unit identities as additional stock or infer its physical quantity.
        const variantsAtLocation: Product[] = await products(trx, shopId).where(function () {
          this.whereIn('v.lasyncro_variant_id', trx('inventory_truth')
            .where({ shop_id: shopId, location_code: location.location_code }).select('lasyncro_variant_id'))
            .orWhereIn('v.lasyncro_variant_id', trx('inventory_units')
              .where({ shop_id: shopId, current_location_code: location.location_code }).select('lasyncro_variant_id'));
        }).orderBy('v.lasyncro_variant_id');
        for (const v of variantsAtLocation) contents.push({ ...v, stock: await stock(trx, shopId, v.variant_id, location.location_code) });
        result.push({ kind: 'location', location_code: location.location_code, contents });
      }
      return result;
    }, { readOnly: true, isolationLevel: 'repeatable read' });
    return res.json({ status: matches.length > 1 ? 'ambiguous' : matches.length ? 'found' : 'not_found', matches });
  } catch {
    return res.status(500).json({ error: 'SCAN_INFO_LOOKUP_FAILED' });
  }
}

// apps/frontend/src/pages/products/useProductsOperatorSummary.ts
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { axiosInstance } from 'api/axiosConfig';
import type { FT2DateRange } from '@lasyncro/ui-ft2';

/**
 * ProductsOperatorSummary
 * -----------------------
 * Authoritative operator summary shape for Products.
 * Maps directly to backend ProductsOperatorSummary contract.
 */
export type ProductsOperatorSummary = {
  period: { from: string; to: string };

  sellability: {
    sellable: number | null;
    blocked: number | null;
    blockedReasons: {
      noSku: number | null;
      noInventory: number | null;
      zeroStock: number | null;
      phantom: number | null;
    };
  };

  deadWeight: {
    noSalesCount: number | null;
  };

  drift: {
    addedThisPeriod: number | null;
  };

  topReturned: Array<{
    variantTitle: string | null;
    sku: string | null;
    unitsReturned: number;
    unitsRefunded: number;
    revenueLeakage: number;
    refundRatePct: number;
  }>;

  // Products missing product code — grouped by product name
  noSkuProducts: Array<{
    productTitle: string | null;
    variants: Array<{ variantTitle: string | null }>;
  }>;
  // Products with SKU but never received into warehouse inventory
  noInventoryProducts: Array<{
    productTitle: string | null;
    variants: Array<{ variantTitle: string | null; sku: string | null }>;
  }>;
  // null = growth tier not enabled or no velocity data yet
  demand: {
    critical_reorder_count: number;
    warning_reorder_count: number;
    stockout_count: number;
    total_inventory_value: number | null;
    dead_capital_value: number | null;
    avg_days_of_stock: number | null;
    reorder_now: Array<{
      lasyncro_variant_id: string;
      sku: string | null;
      title: string | null;
      product_title: string | null;
      days_of_stock_remaining: number | null;
      estimated_stockout_date: string | null;
      velocity_per_day: number;
      suggested_reorder_qty: number | null;
    }>;
  } | null;
  // null = no open POs or suppliers module not yet used
  inbound: {
    open_po_count: number;
    total_units_expected: number;
    total_committed_value_cents: number | null;
    overdue_pos: Array<{
      po_short_ref: string;
      supplier_name: string;
      status: string;
      expected_delivery_date: string | null;
      overdue_days: number | null;
      total_units_ordered: number;
      total_units_received: number;
      covers_stocked_out_skus: string[];
    }>;
    pending_pos: Array<{
      po_short_ref: string;
      supplier_name: string;
      status: string;
      expected_delivery_date: string | null;
      overdue_days: number | null;
      total_units_ordered: number;
      total_units_received: number;
      covers_stocked_out_skus: string[];
    }>;
  } | null;
  // null = warehouse not yet configured
  warehouse: {
    total_pick_bins: number;
    stocked_pick_bins: number;
    pick_zone_occupancy_pct: number | null;
    variants_with_stock_no_bin: number;
  } | null;
  // null = no stocked-out variants with known cost, or query failed
  finances: {
    total_margin_at_risk_per_week: number;
    active_sellers_no_cost: number;
    stocked_out_margin_variants: Array<{
      lasyncro_variant_id: string;
      sku: string | null;
      avg_sale_price: number;
      unit_cost: number;
      margin_per_unit: number;
      margin_pct: number;
      units_sold_30d: number;
      margin_lost_per_week: number;
    }>;
  } | null;
  // Canonical whole-shop Inventory state snapshot (not period-scoped).
  // null = read model unavailable; absent = older backend.
  inventoryState?: {
    onHandUnits: number;
    availableUnits: number;
    reservedUnits: number;
    noValidPickLocationCount: number;
    /** At least one canonical inventory_truth row exists for the shop */
    hasInventoryTruth: boolean;
  } | null;
};

/**
 * useProductsOperatorSummary
 * --------------------------
 * Fetches operator summary for Products module.
 *
 * Rules:
 * - Page-owned period
 * - Read-only
 * - Deterministic refetch on range change
 */
export function useProductsOperatorSummary(range: FT2DateRange) {
  return useQuery<ProductsOperatorSummary>({
    queryKey: [
      'products', 'operator-summary',
      range.preset,
      range.from,
      range.to,
    ],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data } = await axiosInstance.get(
        '/api/v1/modules/products/operator-summary',
        {
          params: range.preset === 'custom'
            ? { preset: 'custom', from: range.from, to: range.to }
            : { preset: range.preset },
        }
      );
      return data;
    },
  });
}
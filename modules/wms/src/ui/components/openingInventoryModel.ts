// Types and copy of the opening count, shared by its card and its window.
// Moved unchanged from OpeningInventoryCutoverCard (OPS-UX-01).

/**
 * JSON wire shape of the backend's ShopOpeningInventoryProgress
 * (apps/backend/src/services/wms/inventoryRecount.service.ts). Dates arrive
 * as ISO strings.
 */
export type OpeningInventoryReconciliationState =
  | 'not_required'
  | 'not_started'
  | 'counting'
  | 'needs_bin_review'
  | 'ready_for_cutover'
  | 'review_required'
  | 'comparison_unavailable';

export interface OpeningInventoryDifference {
  lasyncro_variant_id: string;
  expected_quantity: number;
  observed_quantity: number;
  delta: number;
}

export interface OpeningInventoryBinProgress {
  recount_task_id: string;
  warehouse_id: string;
  location_code: string;
  status: string;
  progress_state: 'not_started' | 'in_progress' | 'needs_review' | 'complete';
  /** Served by the progress endpoint; L2.8 continuation mirrors the claim rule with it. */
  assigned_to?: number | null;
  claimed_by: number | null;
}

export interface OpeningInventoryProgress {
  bootstrap_model: 'legacy_opening_balance_v1' | 'reconcile_opening_expectation_v2';
  reconciliation_required: boolean;
  started_at: string | null;
  state: OpeningInventoryReconciliationState;
  total_bins: number;
  complete_bins: number;
  in_progress_bins: number;
  needs_review_bins: number;
  not_started_bins: number;
  remaining_bins: number;
  progress_pct: number;
  all_bins_settled: boolean;
  /**
   * GH-1372 C3: active stock bins of the cohort warehouse with no settled
   * opening task. While any exists the sync is refused, because publishing
   * would silently claim those bins hold nothing.
   */
  uncounted_locations?: string[];
  difference_count: number;
  differences: OpeningInventoryDifference[];
  bins: OpeningInventoryBinProgress[];
}

/** L2.8 U1.3: an identified configuration incompatibility (identity only). */
export interface OpeningInventorySetupAffectedProduct {
  lasyncro_variant_id: string;
  issue: 'not_stocked_at_location' | 'inactive_at_location' | 'not_tracked';
  product_title: string | null;
  variant_title: string | null;
  sku: string | null;
}

export const SETUP_ISSUE_COPY: Record<OpeningInventorySetupAffectedProduct['issue'], string> = {
  not_stocked_at_location: 'Not stocked at this Shopify location',
  inactive_at_location: 'Inactive at this Shopify location',
  not_tracked: 'Inventory tracking is off in Shopify',
};

/** L2.8 U1.3 (owner-ratified copy): configuration, never connectivity. */
export const OPENING_INVENTORY_SETUP_TITLE = 'Inventory setup needs attention';
export const OPENING_INVENTORY_SETUP_MESSAGE =
  'Some counted products are not configured for inventory tracking at this Shopify location. Review the affected products before syncing your stock.';

/** JSON wire shape of the backend's OpeningInventoryCutoverView. */
export type OpeningInventoryCutoverStatus = 'prepared' | 'executing' | 'failed' | 'complete';

export interface OpeningInventoryCutoverView {
  comparison?: {
    status: 'ready' | 'unavailable'; token: string | null; resume: boolean; location_id?: string;
    /** Classified cause when status is 'unavailable' (never raw provider text). */
    reason?: string;
    /** L2.8 U1.3: products whose Shopify inventory setup blocks the sync. */
    affected?: OpeningInventorySetupAffectedProduct[];
    lines: { display_name?: string; lasyncro_variant_id: string; current_shopify_quantity: number; physical_quantity: number; proposed_adjustment: number }[];
  };
  progress: OpeningInventoryProgress;
  cutover: {
    status: OpeningInventoryCutoverStatus;
    /** Persisted merchant acceptance (physical_truth_accepted_at IS NOT NULL). */
    physical_truth_accepted: boolean;
    /** Merchant-safe classification; the raw persisted error is never sent. */
    error_code: string | null;
    error_message: string | null;
    completed_at: string | null;
  } | null;
  shopify_synced_at: string | null;
}

/**
 * OPS-UX-01 — where the opening count sits in the Operations workspace, or null
 * when it is not work: not required, or already synced.
 */
export function openingInventoryColumn(view: OpeningInventoryCutoverView | null): 'attention' | 'progress' | 'ready' | null {
  if (!view || view.progress.state === 'not_required') return null;
  const { progress, cutover } = view;
  if (cutover?.status === 'complete' || view.shopify_synced_at) return null;
  if (cutover?.status === 'failed' || cutover?.status === 'executing') return 'attention';
  if (progress.state === 'not_started') return 'ready';
  if (progress.state !== 'counting' || progress.needs_review_bins > 0 || (progress.uncounted_locations ?? []).length > 0) return 'attention';
  return 'progress';
}

export const OPENING_INVENTORY_ACCEPT_PHRASE = 'Update Shopify to match my physical count';

/** GH-1341: say why Shopify quantities could not be read and what to do next. */
export function comparisonUnavailableMessage(reason?: string): string {
  switch (reason) {
    case 'OPENING_CUTOVER_INVENTORY_SETUP':
      return OPENING_INVENTORY_SETUP_MESSAGE;
    case 'OPENING_CUTOVER_FORBIDDEN':
      return 'Only an owner or admin can view current Shopify quantities. Ask one of them to review and approve the sync.';
    case 'OPENING_CUTOVER_LOCATION':
      return "We couldn't read the Shopify location linked to this warehouse. Check the Shopify location in Settings → Warehouse, then refresh.";
    case 'OPENING_CUTOVER_IDENTITY':
    case 'OPENING_CUTOVER_PREFLIGHT':
      return "Some counted products aren't linked to a tracked Shopify product at this location. Check that inventory tracking is on for them in Shopify, then refresh.";
    case 'OPENING_CUTOVER_SHOPIFY':
      return "We couldn't reach Shopify to read current quantities. Check your Shopify connection in Settings → Connections, then refresh.";
    default:
      return "We couldn't load current Shopify quantities. Refresh to try again. If this keeps happening, check your Shopify connection in Settings → Connections.";
  }
}

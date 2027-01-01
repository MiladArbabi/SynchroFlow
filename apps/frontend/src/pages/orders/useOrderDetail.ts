// apps/frontend/src/pages/orders/useOrderDetail.ts
//
// Fetches enriched single-order detail for the Order Detail page (ORD-12).
// Endpoint: GET /api/v1/orders/:id
// Enabled only when orderId is non-null — safe to mount unconditionally.

import { useQuery } from '@tanstack/react-query';
import { axiosInstance } from 'api/axiosConfig';

export interface OrderLineItem {
  id: string;
  sku: string | null;
  title: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  image_url: string | null;
}

export interface OrderFulfillment {
  status: string;
  inventory_block_type: string | null;
  customer_block_type: string | null;
  operational_block_type: string | null;
  fulfilled_at: string | null;
  status_updated_at: string;
  is_priority_flagged: boolean;
}

export interface OrderTimelineEvent {
  id: string;
  status: string;
  event_occurred_at: string;
}

export interface OrderTracking {
  tracking_number: string | null;
  tracking_url: string | null;
  carrier_code: string | null;
}

export interface OrderShipping {
  name: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  zip: string | null;
  phone: string | null;
  province: string | null;
  countryCode: string | null;
}

export interface OrderAddressAssist {
  source: 'historical_fulfilled_orders';
  candidate: {
    address1: string;
    address2: string | null;
    city: string;
    zip: string;
    province: string | null;
    countryCode: string;
  };
  usageCount: number;
  lastUsedAt: string;
}

/**
 * INV-TREAT-01 — INVENTORY TREATMENT ASSIST.
 * Present only for ACTIVE inventory/oversell blockers. Read-only evidence plus
 * one ranked recommendation per blocked variant: rank=1 is BEST, the array is
 * ordered ascending, and treatments[0] is the primary recommendation. `action`
 * is navigation only — never a decision execution.
 */
export type InventoryTreatmentType =
  | 'wait_for_inbound'
  | 'continue_purchasing'
  | 'source_remaining'
  | 'find_supplier'
  | 'investigate_inventory'
  | 'wait_for_stock';

export interface InventoryTreatment {
  type: InventoryTreatmentType;
  rank: number;
  quantity: number | null;
  reason: string;
  automationLevel: 'inform' | 'assist';
  action: {
    type: 'open_sourcing';
    variantId: string;
    orderId: string;
  } | null;
}

export interface InventoryAssistItem {
  variantId: string;
  identity: {
    productTitle: string | null;
    variantTitle: string | null;
    sku: string | null;
    imageUrl: string | null;
  };
  /** THIS order's demand against canonical pickable stock. */
  blockerEvidence: {
    orderRemainingQty: number;
    pickableAvailableQty: number;
    shortageQty: number;
  };
  /**
   * Variant-wide purchasing truth. committedInboundQty is future supply and is
   * never part of pickableAvailableQty; pendingQueueQty and draftPoQty are
   * workflow and are never supply at all.
   */
  purchasingEvidence: {
    variantOpenDemandQty: number;
    committedInboundQty: number;
    pendingQueueQty: number;
    draftPoQty: number;
    supplierOptionCount: number;
  } | null;
  treatments: InventoryTreatment[];
  /** INV-01: shared stock figures and the next step, decided by the server. */
  supply?: StockSupply;
  stockRecord?: StockRecordStep | null;
  nextStep?: StockNextStep;
}

export interface StockDelivery {
  stage: 'arrived' | 'on_the_way';
  quantity: number;
  /** YYYY-MM-DD, or null when the purchase order has no date. */
  expectedDate: string | null;
  partReceived: boolean;
  poId?: string;
  poNumber?: string | null;
}

/** Fields a role or plan may not see are absent. */
export interface StockSupply {
  available: number;
  /** The opening count has not reached this item: available and short are not known yet. */
  uncounted?: true;
  belowZero: Array<{ locationCode: string; quantity: number }>;
  needed: number;
  short: number;
  arrived: number;
  onTheWay: number;
  deliveries: StockDelivery[];
  toPutAway: number;
  problemBin?: { quantity: number; unverified: boolean; taskId: string | null };
  draft?: number;
  planned?: number;
  toOrder?: number;
}

export type StockRecordStep =
  | { type: 'open_count' | 'review_count'; countTaskId: string; warning: boolean }
  | { type: 'count'; warning: boolean }
  /** INV-02: no recorded stock; the merchant says where the item was found. */
  | { type: 'count_in_bin'; warning: boolean }
  /** Stock is unknown until the opening count reaches the item. */
  | { type: 'opening_count'; warning: boolean };

export type StockMainStep =
  | { type: 'receive' | 'open_draft' | 'on_the_way'; poId: string | null }
  | { type: 'check_problem_bin'; taskId: string | null }
  | { type: 'open_plan' }
  /** null: low, but no order says how many. */
  | { type: 'order'; quantity: number | null }
  | StockRecordStep;

export interface StockNextStep {
  main: StockMainStep | null;
  order: { quantity: number | null } | null;
  stillShort: number | null;
  waiting: 'older_orders_first' | 'waiting_for_stock' | 'stock_covers_orders' | 'ready_to_release' | null;
}

export interface OrderInventoryAssist {
  generatedAt: string;
  items: InventoryAssistItem[];
}

export interface SlaTreatment {
  assessedAt: string;
  sla: { state: 'normal' | 'approaching' | 'breached' | null; applicable: boolean; ageSincePaidSeconds: number | null; fulfillmentSlaHours: number; evidenceVersion: number | null };
  cpt: { state: 'not_configured' | 'before_cutoff' | 'cutoff_reached' | 'unknown'; localTime: string | null; timezone: string | null; hoursRemaining: number | null };
  execution: { batchId: string | null; batchStatus: string | null; assessment: 'waiting_for_pick' | 'picking_active' | 'picking_stalled' | 'waiting_for_pack' | 'packing_active' | 'packing_stalled' | 'warehouse_complete' | null; stageStartedAt: string | null; lastActivityAt: string | null; idleThresholdMinutes: number | null; evidenceIssue: string | null };
  activeBlockerRefs: Array<{ constraint_id: string; constraint_type: string; block_type: string | null; target_id: string | null }>;
  attentionReasons: string[];
  assistance: { kind: 'navigate'; label: string; href: string } | { kind: 'existing_blocker' } | null;
}

export interface OrderDetail {
  slaTreatment?: SlaTreatment;
  id: string;
  externalOrderId: string | null;
  externalOrderName?: string | null;
  total: number;
  /**
   * SUBTOTAL/TAX (VO-11, 2026-07-01)
   * ---------------------------------
   * No `shippingCost` field — deliberately omitted, see GH-1032.
   * Do not derive one client-side either (total - subtotal - tax) —
   * same unreliability applies regardless of which layer computes it.
   */
  subtotal: number;
  tax: number;
  currency: string;
  paymentState: string;
  createdAt: string;
  lineItems: OrderLineItem[];
  fulfillment: OrderFulfillment | null;
  // Real warehouse pipeline stage (order_warehouse_status_type):
  // awaiting_pick | picking | picked | packing | packed | shipped |
  // partially_shipped | cancelled. Null = order not yet released to a
  // pick batch — a real, valid state, not missing data.
  warehouseStatus: string | null;
  timeline: OrderTimelineEvent[];
  tracking: OrderTracking | null;
  /**
   * SHIPPING IDENTITY (VO-01, 2026-07-01)
   * --------------------------------------
   * Source of customer identity/address for the Order Detail modal's
   * customer card. Intentionally NOT the `customers` table — Shopify's
   * Protected Customer Data scope means customers.email/first_name are
   * almost always blank in practice (confirmed live: 0/2 populated).
   * `name` here is the shipping recipient name, not a verified customer
   * identity — display it as such, don't imply it's an account name.
   */
  shipping: OrderShipping;
  addressAssist: OrderAddressAssist | null;
  inventoryAssist: OrderInventoryAssist | null;
}

export function useOrderDetail(orderId: string | null) {
  return useQuery<OrderDetail>({
    queryKey: ['order-detail', orderId],
    queryFn: async () => {
      const { data } = await axiosInstance.get(`/api/v1/orders/${orderId}`);
      return data;
    },
    // Only fetch when an orderId is provided
    enabled: !!orderId,
    // FIX (2026-07-04): see useOrderDecision.ts — same staleTime=0 +
    // refetchOnWindowFocus flicker, same fix.
    staleTime: 30_000,
    refetchInterval: orderId ? 30_000 : false,
  });
}
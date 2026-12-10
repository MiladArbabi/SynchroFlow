// apps/backend/src/services/wms/carriers/ICarrierProvider.ts
//
// WM-38 — Carrier Provider Interface
// ------------------------------------
// All carrier implementations must satisfy this contract.
// Nothing outside the carriers/ directory talks to a specific
// carrier directly — only to this interface.
//
// Adding a new carrier: create a new file implementing ICarrierProvider,
// register it in carrierLabel.service.ts resolveProvider().

export interface SenderAddress {
  name: string;
  street1: string;
  street2: string | null;
  city: string;
  state: string | null;
  postalCode: string;
  countryCode: string;
  phone: string;
  email: string
}

export interface GenerateLabelInput {
  shopId: number;
  lasyncroOrderId: string;
  pickBatchId: string | null;
  recipientName: string;
  recipientPhone: string | null;
  recipientState: string | null;
  address1: string;
  address2: string | null;
  city: string;
  postalCode: string;
  countryCode: string;
  /** @deprecated order-level weight of the pre-S3 contract; charge-capable paths use `parcel`. Never defaulted. */
  weightGrams?: number;
  /**
   * S3-3: the reliable measurement of the ONE parcel this purchase is for (actual or calculated from Shopify
   * product weights + packaging tare; dimensions actual or from the packaging profile). Required for a purchase:
   * a provider refuses definitively (before any paid request) when it is absent. Never defaulted.
   */
  /** Attempt 11: a provider TEST booking (recorded on the attempt at intent; never dispatchable). */
  testBooking?: boolean;
  parcel?: { weightGrams: number; lengthMm: number; widthMm: number; heightMm: number;
    /** The EMPTY packaging's weight (packaging profile tare), when known. `weightGrams` is always the total. */
    tareWeightGrams?: number | null };
  /** S3-4: the selected service. `provider_rules` = the merchant's authorized provider-side shipping rules. */
  service?: { kind: 'service'; code: string } | { kind: 'provider_rules' };
  /** S3-4: optimization applied ONLY among rates of the selected service. */
  optimize?: 'cheapest' | 'fastest';
  orderNumber: string;
  senderAddress: SenderAddress | null;
  /**
   * SF-PACK-B2-1-LABEL-SAFETY (0236): the durable purchase-attempt id. Providers send it as their
   * client reference (Shippo transaction `metadata`, Sendcloud v3 `external_reference_id`) so an
   * uncertain outcome can be reconciled by lookup instead of by repurchase.
   */
  purchaseReference?: string;
  /**
   * Called once, immediately BEFORE the paid purchase request is sent, with the provider identifier
   * the purchase will use (Shippo: the selected rate id). If it rejects, the provider must not purchase.
   */
  onBeforePurchase?: (ref: { providerRateId: string }) => Promise<void>;
  /** S4/5 (Shopify Shipping): the one open fulfillment order this label is for. */
  shopifyFulfillmentOrderId?: string | null;
  /**
   * S4/5: called as soon as an asynchronous provider returns its purchase-result id, BEFORE polling, so a later lookup
   * can find it. If it rejects, the provider classifies the outcome as uncertain + manual.
   */
  onProviderObject?: (ref: { providerObjectId: string }) => Promise<void>;
}

/**
 * Classified purchase failure. `definitive` = the provider certainly did not purchase a label
 * (failure strictly before the paid request, or a documented pre-purchase refusal); `uncertain` =
 * a label may exist. Any other thrown error is treated as `uncertain` by the orchestrator (fail closed).
 */
export class CarrierPurchaseError extends Error {
  constructor(
    message: string,
    readonly outcome: 'definitive' | 'uncertain',
    readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'CarrierPurchaseError';
  }
}

export interface ReconcileLabelInput {
  /** S4/5: required by providers whose lookup runs through the shop's own platform credential (Shopify Shipping). */
  shopId?: number;
  purchaseReference: string;
  providerRateId: string | null;
  providerObjectId: string | null;
  attemptCreatedAt: Date;
}

/**
 * Result of a lookup-only reconciliation. `not_found` never means "not purchased": the orchestrator
 * maps it to manual reconciliation, never to an automatic repurchase.
 */
export type CarrierReconcileResult =
  | { status: 'found'; result: GenerateLabelResult; providerObjectId: string | null }
  | { status: 'pending'; detail: Record<string, unknown> }
  | { status: 'not_found'; detail: Record<string, unknown> };

/**
 * CORRECTION-005 (D7): provider-specific prerequisites checked BEFORE a purchase attempt is created.
 * A non-null result is refused with HTTP 422 and no attempt row, no provider request.
 */
export interface PurchasePreflightRefusal {
  code: 'LABEL_SENDER_ADDRESS_MISSING' | 'LABEL_RECIPIENT_PHONE_MISSING' | 'LABEL_CARRIER_CREDENTIALS_MISSING' | 'LABEL_CARRIER_AGREEMENT_UNCONFIRMED';
  message: string;
}

/**
 * CORRECTION-005 (D3): carrier evidence offered for a human resolution that would re-open purchasing.
 *   provider_refund       — the carrier refunded the label bought for this attempt
 *   provider_cancellation — the carrier cancelled the shipment created for this attempt
 *   provider_no_label     — the carrier authoritatively states that no label was bought for this attempt
 */
export type ResolutionEvidenceKind = 'provider_refund' | 'provider_cancellation' | 'provider_no_label';
export const RESOLUTION_EVIDENCE_KINDS: readonly ResolutionEvidenceKind[] = ['provider_refund', 'provider_cancellation', 'provider_no_label'];

export interface ResolutionEvidenceInput {
  kind: ResolutionEvidenceKind;
  /** Provider object the human found (refund id, shipment id, transaction id). */
  reference: string;
  attemptId: string;
  providerRateId: string | null;
  providerObjectId: string | null;
  /** Tracking number already recorded for this attempt's label, if any. */
  trackingNumber: string | null;
}

/**
 * Only `confirmed` authorizes the resolution. `not_confirmed` and `unsupported` (no documented, verified provider
 * signal for this kind) keep the attempt blocked. A lookup failure throws and also keeps it blocked.
 */
export type ResolutionEvidenceResult =
  | { status: 'confirmed'; detail: Record<string, unknown> }
  | { status: 'not_confirmed'; detail: Record<string, unknown> }
  | { status: 'unsupported'; detail: Record<string, unknown> };

export interface GenerateLabelResult {
  carrierCode: string;
  trackingNumber: string | null;
  trackingUrl: string | null;
  labelUrl: string | null;
  labelPdf: Buffer | null;
  shippingCostExclVat: number | null;
  shippingCostCurrency: string | null;
  carrierZone: string | null;
  providerCarrierAccountId?: string | null;
}

export interface CarrierTrackingObservationInput {
  trackingNumber: string;
  /**
   * Provider-native carrier token required by providers whose tracking
   * endpoint is carrier-scoped (Shippo). Not required by Sendcloud.
   */
  providerCarrierCode?: string | null;
}

export interface ProviderTrackingResult {
  rawStatus: string;
  /**
   * Null only when the provider genuinely supplies no per-event timestamp.
   * Callers must never fabricate chronology with receipt time.
   */
  eventTimestamp: Date | null;
  location: string | null;
  rawPayload: unknown;
}

export interface CarrierCredentials {
  publicKey: string | null;
  privateKey: string | null;
  apiToken: string | null;
  /** S4: explicit merchant choice of whose agreement a booking is charged under (Shipmondo). Absent = not chosen. */
  bookingAgreement?: 'provider' | 'own' | null;
}

/** S3-4 provider capabilities used by selection (no I/O). */
export interface CarrierCapabilities {
  /** The provider applies the merchant's own provider-side shipping rules. */
  providerRules: boolean;
  /** The provider accepts an explicit service. */
  serviceSelection: boolean;
  /** One purchase can cover several parcels (multi-piece). No current adapter does. */
  multiPiece: boolean;
}

export interface ICarrierProvider {
  readonly carrierCode: string;
  readonly capabilities?: CarrierCapabilities;
  /** Provider API recorded on purchase attempts (0236). */
  /** Whether NEW bookings of this provider are test bookings in this environment (decided once, at intent). */
  testMode?(): boolean;
  readonly providerApi: 'shippo' | 'sendcloud_v3' | 'sendcloud_v2' | 'shipmondo' | 'shopify_shipping' | 'nshift';
  generateLabel(
    input: GenerateLabelInput,
    credentials: CarrierCredentials
  ): Promise<GenerateLabelResult>;
  /** Lookup-only reconciliation of an earlier purchase attempt. Never purchases. */
  reconcileLabel?(
    input: ReconcileLabelInput,
    credentials: CarrierCredentials
  ): Promise<CarrierReconcileResult>;
  /** D7: prerequisites checked before any attempt is created. Null = ready. */
  preflight?(input: GenerateLabelInput, credentials: CarrierCredentials): PurchasePreflightRefusal | null;
  /** D3: read-only verification of human-offered carrier evidence. Never purchases, refunds or cancels. */
  verifyResolutionEvidence?(input: ResolutionEvidenceInput, credentials: CarrierCredentials): Promise<ResolutionEvidenceResult>;
}

export interface ICarrierTrackingProvider {
  readonly carrierCode: string;
  getTracking(
    input: CarrierTrackingObservationInput,
    credentials: CarrierCredentials
  ): Promise<ProviderTrackingResult>;
}

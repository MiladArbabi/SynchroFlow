// apps/backend/src/services/wms/carriers/sendcloudV3.carrier.service.ts
//
// SF-PACK-B2-1-LABEL-SAFETY (R1) — Sendcloud Shipping API v3 label purchase.
// ----------------------------------------------------------------------------
// New Sendcloud label purchases use v3 (v2 POST /parcels is in maintenance mode, closed to new users).
// Like-for-like with the former v2 `apply_shipping_rules` behaviour:
//   POST https://panel.sendcloud.sc/api/v3/shipments/announce-with-shipping-rules
//   (ship_with optional — the merchant's Sendcloud shipping rules / defaults pick the method)
// Idempotence: `external_reference_id` = our purchase-attempt id. Documented: "Using the same reference
// more than once will result in a 409 HTTP status code and the associated object being returned."
// Reconciliation (lookup only): GET /api/v3/shipments?external_reference_id=<attempt id>.
//
// v3 requires a from_address (v2 inferred the sender from the Sendcloud account); the shop's default
// sender address (shop_sender_addresses) is used, as for Shippo. Missing → refused before any request.
//
// Outcome classification (fail closed; provider verification of these responses is an open item):
//   201 with an announced parcel and a label document → purchased
//   201 with ANNOUNCEMENT_FAILED / errors              → manual reconciliation (shipment exists, reference spent)
//   409                                                 → the existing shipment for this reference
//   400 / other / timeout / network                     → uncertain (no documented guarantee nothing was created)

import type {
  ICarrierProvider,
  GenerateLabelInput,
  GenerateLabelResult,
  CarrierCredentials,
  ReconcileLabelInput,
  CarrierReconcileResult,
  PurchasePreflightRefusal,
  ResolutionEvidenceInput,
  ResolutionEvidenceResult,
} from './ICarrierProvider.js';
import { CarrierPurchaseError } from './ICarrierProvider.js';

export const SENDCLOUD_V3_API_BASE = 'https://panel.sendcloud.sc/api/v3';

const authHeader = (c: CarrierCredentials) => 'Basic ' + Buffer.from(`${c.publicKey}:${c.privateKey}`).toString('base64');

type V3Shipment = {
  id?: string;
  parcels?: Array<{ id?: number | string; status?: { code?: string }; tracking_number?: string | null; tracking_url?: string | null;
    documents?: Array<{ type?: string; link?: string }> }>;
  carrier?: { name?: string | null } | null;
  errors?: unknown[];
};

/** Interpret one v3 shipment object: a confirmed label, or a shipment that needs a human. */
function interpret(shipment: V3Shipment | undefined, carrierCode: string):
  | { kind: 'label'; result: GenerateLabelResult; shipmentId: string | null }
  | { kind: 'not_confirmed'; detail: Record<string, unknown> } {
  const parcel = shipment?.parcels?.[0];
  const label = parcel?.documents?.find((d) => d?.type === 'label')?.link ?? null;
  const failed = (shipment?.errors?.length ?? 0) > 0 || parcel?.status?.code === 'ANNOUNCEMENT_FAILED';
  if (!shipment || !parcel || failed || !label) {
    return { kind: 'not_confirmed', detail: {
      shipmentId: shipment?.id ?? null, parcelStatus: parcel?.status?.code ?? null,
      errorCount: shipment?.errors?.length ?? 0, hasLabel: !!label,
    } };
  }
  return {
    kind: 'label',
    shipmentId: shipment.id ?? null,
    result: {
      carrierCode, trackingNumber: parcel.tracking_number ?? null, trackingUrl: parcel.tracking_url ?? null,
      labelUrl: label, labelPdf: null, shippingCostExclVat: null, shippingCostCurrency: null,
      carrierZone: shipment.carrier?.name ?? null,
    },
  };
}

export class SendcloudV3CarrierService implements ICarrierProvider {
  readonly carrierCode = 'sendcloud';
  readonly providerApi = 'sendcloud_v3' as const;
  /**
   * S3-4: Sendcloud applies the merchant's own shipping rules (announce-with-shipping-rules) and accepts an
   * explicit shipping option (ship_with). The ship_with / dimensions request shape is an unverified provider
   * item until Sendcloud sandbox certification.
   */
  readonly capabilities = { providerRules: true, serviceSelection: true, multiPiece: false };

  /**
   * CORRECTION-005 (D6/D7): v3 needs the shop's default sender address (v2 took it from the Sendcloud account).
   * Refused before any attempt is created; there is deliberately no fallback to v2 (R1).
   */
  preflight(input: GenerateLabelInput, credentials: CarrierCredentials): PurchasePreflightRefusal | null {
    if (!credentials.publicKey || !credentials.privateKey) {
      return { code: 'LABEL_CARRIER_CREDENTIALS_MISSING', message: 'The Sendcloud public/private keys are missing. Add them in Settings → Carriers before buying labels.' };
    }
    if (!input.senderAddress) {
      return { code: 'LABEL_SENDER_ADDRESS_MISSING', message: 'No default sender address is configured. Sendcloud labels now need one — add it in Settings → Carriers before buying labels.' };
    }
    return null;
  }

  /**
   * CORRECTION-005 (D3): no evidence kind is verifiable yet. The v3 cancel/refund status values and whether a
   * 400/422 or ANNOUNCEMENT_FAILED shipment was charged are unverified provider items (CONTRACT-002 §10 P1), so a
   * human resolution that would re-open purchasing stays blocked. Recording a found label (purchased) is unaffected.
   */
  async verifyResolutionEvidence(input: ResolutionEvidenceInput, _credentials: CarrierCredentials): Promise<ResolutionEvidenceResult> {
    return { status: 'unsupported', detail: { kind: input.kind } };
  }

  async generateLabel(input: GenerateLabelInput, credentials: CarrierCredentials): Promise<GenerateLabelResult> {
    if (!credentials.publicKey || !credentials.privateKey) {
      throw new CarrierPurchaseError('[SENDCLOUD_V3] Missing public/private key credentials', 'definitive');
    }
    if (!input.senderAddress) {
      throw new CarrierPurchaseError('[SENDCLOUD_V3] No sender address configured for this shop — add one in Settings → Carriers before generating Sendcloud labels', 'definitive');
    }
    if (!input.purchaseReference) {
      throw new CarrierPurchaseError('[SENDCLOUD_V3] Purchase reference required', 'definitive');
    }
    // S3-3 / S3-4: the parcel's reliable measurement and a selected service (or authorized provider rules).
    const parcel = input.parcel;
    if (!parcel || !(parcel.weightGrams > 0) || !(parcel.lengthMm > 0) || !(parcel.widthMm > 0) || !(parcel.heightMm > 0)) {
      throw new CarrierPurchaseError('[SENDCLOUD_V3] Parcel weight and dimensions are required; none are assumed', 'definitive', { stage: 'preflight' });
    }
    if (!input.service) {
      throw new CarrierPurchaseError('[SENDCLOUD_V3] A selected service or authorized shipping rules are required', 'definitive', { stage: 'preflight' });
    }
    const s = input.senderAddress;
    const body = {
      external_reference_id: input.purchaseReference,
      order_number: input.orderNumber,
      to_address: {
        name: input.recipientName, address_line_1: input.address1, ...(input.address2 ? { address_line_2: input.address2 } : {}),
        postal_code: input.postalCode, city: input.city, country_code: input.countryCode,
        ...(input.recipientPhone ? { phone_number: input.recipientPhone } : {}),
      },
      from_address: {
        name: s.name, address_line_1: s.street1, ...(s.street2 ? { address_line_2: s.street2 } : {}),
        postal_code: s.postalCode, city: s.city, country_code: s.countryCode,
        ...(s.phone ? { phone_number: s.phone } : {}), ...(s.email ? { email: s.email } : {}),
      },
      parcels: [{
        weight: { value: (parcel.weightGrams / 1000).toFixed(3), unit: 'kg' },
        dimensions: { length: (parcel.lengthMm / 10).toFixed(1), width: (parcel.widthMm / 10).toFixed(1), height: (parcel.heightMm / 10).toFixed(1), unit: 'cm' },
      }],
      // Explicit service; omitted → the merchant's authorized Sendcloud shipping rules decide.
      ...(input.service.kind === 'service'
        ? { ship_with: { type: 'shipping_option_code', properties: { shipping_option_code: input.service.code } } }
        : {}),
    };

    let res: Response;
    try {
      res = await fetch(`${SENDCLOUD_V3_API_BASE}/shipments/announce-with-shipping-rules`, {
        method: 'POST', headers: { Authorization: authHeader(credentials), 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
      });
    } catch (err) {
      throw new CarrierPurchaseError(`[SENDCLOUD_V3] Purchase outcome unknown: ${(err as Error)?.message ?? String(err)}`, 'uncertain', { stage: 'announce' });
    }
    if (res.status === 201 || res.status === 409) {
      const json: any = await res.json().catch(() => null);
      const shipment: V3Shipment | undefined = json?.data ?? json ?? undefined;
      const outcome = interpret(shipment, this.carrierCode);
      if (outcome.kind === 'label') return outcome.result;
      // A shipment exists but no confirmed label: its reference is spent; a human decides (contract §3).
      throw new CarrierPurchaseError('[SENDCLOUD_V3] Shipment created without a confirmed label', 'uncertain',
        { stage: 'announce', httpStatus: res.status, manual: true, ...outcome.detail });
    }
    const text = await res.text().catch(() => '');
    throw new CarrierPurchaseError(`[SENDCLOUD_V3] Purchase response HTTP ${res.status}`, 'uncertain',
      { stage: 'announce', httpStatus: res.status, body: text.slice(0, 500) });
  }

  /** Lookup-only by external_reference_id. Never purchases. */
  async reconcileLabel(input: ReconcileLabelInput, credentials: CarrierCredentials): Promise<CarrierReconcileResult> {
    if (!credentials.publicKey || !credentials.privateKey) throw new Error('[SENDCLOUD_V3] Missing public/private key credentials');
    const res = await fetch(`${SENDCLOUD_V3_API_BASE}/shipments?external_reference_id=${encodeURIComponent(input.purchaseReference)}`, {
      method: 'GET', headers: { Authorization: authHeader(credentials) }, signal: AbortSignal.timeout(10000),
    });
    if (res.status === 404) return { status: 'not_found', detail: { api: 'v3', httpStatus: 404 } };
    if (!res.ok) throw new Error(`[SENDCLOUD_V3] Reconciliation lookup HTTP ${res.status}`);
    const json: any = await res.json();
    const shipments: V3Shipment[] = Array.isArray(json?.data) ? json.data : [];
    if (shipments.length === 0) return { status: 'not_found', detail: { api: 'v3' } };
    const outcome = interpret(shipments[0], this.carrierCode);
    if (outcome.kind === 'label') return { status: 'found', result: outcome.result, providerObjectId: outcome.shipmentId };
    // A shipment exists for our reference without a confirmed label → never "not purchased".
    return { status: 'not_found', detail: { api: 'v3', shipmentExists: true, ...outcome.detail } };
  }
}

export const sendcloudV3CarrierService = new SendcloudV3CarrierService();

// apps/backend/src/services/wms/carriers/shipmondo.carrier.service.ts
//
// SF-SHIP-S4-CARRIER-INTEROPERABILITY-001 — Shipmondo label purchase (Nordic coverage).
// -------------------------------------------------------------------------------------
// Contract: Shipmondo public API v3 OpenAPI (https://app.shipmondo.com/api/public/v3/openapi.json, read 2026-12-09).
//   Auth         HTTP Basic: API user (stored as public_key) : API key (stored as private_key).
//   Purchase     POST /shipments — required own_agreement, product_code, service_codes, parcels[]; parties sender +
//                receiver; `reference` (our purchase-attempt id); `label_format` → labels[].base64 in the response.
//                Parcels: weight in grams, length/width/height in whole cm.
//   Service      product_code = the merchant-mapped service (Shipmondo has no merchant-side shipping rules API).
//   Pickup point service_point_id is documented; no current delivery-commitment source carries a verified id, so the
//                selection layer still refuses pickup-point orders (no home-delivery substitution).
//   Lookup       GET /shipments?reference=<attempt id> (documented filter). Lookup only; never purchases.
// Not documented: idempotent replay of `reference`. A repeated POST could create a second shipment, so every outcome
// other than a confirmed label or a pre-request refusal is `uncertain` and goes to lookup-only reconciliation.
// `own_agreement` decides who charges for the booking. It is never defaulted: the merchant chooses it explicitly in
// Carrier Settings (shop_carrier_settings.booking_agreement: 'provider' = Shipmondo's agreement, 'own' = the
// merchant's own carrier agreement). Not chosen → refused before any attempt or request (no unauthorized charge).

import type {
  ICarrierProvider, GenerateLabelInput, GenerateLabelResult, CarrierCredentials, ReconcileLabelInput,
  CarrierReconcileResult, PurchasePreflightRefusal, ResolutionEvidenceInput, ResolutionEvidenceResult,
} from './ICarrierProvider.js';
import { CarrierPurchaseError } from './ICarrierProvider.js';

export const SHIPMONDO_API_BASE = process.env.SHIPMONDO_API_BASE ?? 'https://app.shipmondo.com/api/public/v3';

const authHeader = (c: CarrierCredentials) => 'Basic ' + Buffer.from(`${c.publicKey}:${c.privateKey}`).toString('base64');
const cm = (mm: number) => Math.max(1, Math.ceil(mm / 10));

type ShipmondoShipment = {
  id?: number; pkg_no?: string | null; carrier_code?: string | null; price?: string | null; reference?: string | null;
  labels?: Array<{ base64?: string; file_format?: string }>;
};

function interpret(s: ShipmondoShipment | null | undefined, carrierCode: string, label: Buffer | null):
  | { kind: 'label'; result: GenerateLabelResult; shipmentId: string | null }
  | { kind: 'not_confirmed'; detail: Record<string, unknown> } {
  if (!s || s.id == null || !s.pkg_no || !label) {
    return { kind: 'not_confirmed', detail: { shipmentId: s?.id ?? null, hasPkgNo: !!s?.pkg_no, hasLabel: !!label } };
  }
  return {
    kind: 'label', shipmentId: String(s.id),
    result: {
      carrierCode, trackingNumber: s.pkg_no, trackingUrl: null, labelUrl: null, labelPdf: label,
      // `price` is documented as INCLUDING VAT; it is never recorded as an excl.-VAT cost.
      shippingCostExclVat: null, shippingCostCurrency: null, carrierZone: s.carrier_code ?? null,
    },
  };
}

const pdfOf = (s: ShipmondoShipment | null | undefined): Buffer | null => {
  const l = s?.labels?.find((x) => x?.file_format === 'pdf' && typeof x.base64 === 'string' && x.base64.length > 0);
  return l ? Buffer.from(l.base64!, 'base64') : null;
};

export class ShipmondoCarrierService implements ICarrierProvider {
  readonly carrierCode = 'shipmondo';
  readonly providerApi = 'shipmondo' as const;
  readonly capabilities = { providerRules: false, serviceSelection: true, multiPiece: false };

  preflight(input: GenerateLabelInput, credentials: CarrierCredentials): PurchasePreflightRefusal | null {
    if (!credentials.publicKey || !credentials.privateKey) {
      return { code: 'LABEL_CARRIER_CREDENTIALS_MISSING', message: 'The Shipmondo API user and API key are missing. Add them in Settings → Carriers before buying labels.' };
    }
    if (!input.senderAddress) {
      return { code: 'LABEL_SENDER_ADDRESS_MISSING', message: 'No default sender address is configured. Shipmondo labels need one — add it in Settings → Carriers before buying labels.' };
    }
    if (credentials.bookingAgreement !== 'provider' && credentials.bookingAgreement !== 'own') {
      return { code: 'LABEL_CARRIER_AGREEMENT_UNCONFIRMED', message: 'Choose which agreement Shipmondo labels are booked and charged under (Shipmondo’s or your own carrier agreement) in Settings → Carriers. No label is bought until then.' };
    }
    return null;
  }

  /** No refund/cancellation signal of Shipmondo is verified: a resolution that would re-open purchasing stays blocked. */
  async verifyResolutionEvidence(input: ResolutionEvidenceInput, _c: CarrierCredentials): Promise<ResolutionEvidenceResult> {
    return { status: 'unsupported', detail: { kind: input.kind } };
  }

  async generateLabel(input: GenerateLabelInput, credentials: CarrierCredentials): Promise<GenerateLabelResult> {
    const refusal = this.preflight(input, credentials);
    if (refusal) throw new CarrierPurchaseError(`[SHIPMONDO] ${refusal.message}`, 'definitive', { stage: 'preflight' });
    if (!input.purchaseReference) throw new CarrierPurchaseError('[SHIPMONDO] Purchase reference required', 'definitive', { stage: 'preflight' });
    const parcel = input.parcel;
    if (!parcel || !(parcel.weightGrams > 0) || !(parcel.lengthMm > 0) || !(parcel.widthMm > 0) || !(parcel.heightMm > 0)) {
      throw new CarrierPurchaseError('[SHIPMONDO] Parcel weight and dimensions are required; none are assumed', 'definitive', { stage: 'preflight' });
    }
    if (input.service?.kind !== 'service') {
      // Shipmondo has no merchant-side shipping rules: a mapped product code is required.
      throw new CarrierPurchaseError('[SHIPMONDO] A mapped Shipmondo product code is required', 'definitive', { stage: 'preflight' });
    }
    const s = input.senderAddress!;
    const body = {
      own_agreement: credentials.bookingAgreement === 'own',
      product_code: input.service.code,
      service_codes: '',
      reference: input.purchaseReference,
      additional_reference: input.orderNumber,
      label_format: 'a4_pdf',
      parties: [
        { type: 'sender', name: s.name, address1: s.street1, ...(s.street2 ? { address2: s.street2 } : {}), postal_code: s.postalCode,
          city: s.city, country_code: s.countryCode, ...(s.email ? { email: s.email } : {}), ...(s.phone ? { phone: s.phone } : {}) },
        { type: 'receiver', name: input.recipientName, address1: input.address1, ...(input.address2 ? { address2: input.address2 } : {}),
          postal_code: input.postalCode, city: input.city, country_code: input.countryCode,
          ...(input.recipientState ? { state: input.recipientState } : {}), ...(input.recipientPhone ? { phone: input.recipientPhone } : {}) },
      ],
      parcels: [{ quantity: 1, weight: Math.ceil(parcel.weightGrams), length: cm(parcel.lengthMm), width: cm(parcel.widthMm), height: cm(parcel.heightMm) }],
    };
    await input.onBeforePurchase?.({ providerRateId: input.service.code });
    let res: Response;
    try {
      res = await fetch(`${SHIPMONDO_API_BASE}/shipments`, {
        method: 'POST', headers: { Authorization: authHeader(credentials), 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
      });
    } catch (err) {
      throw new CarrierPurchaseError(`[SHIPMONDO] Purchase outcome unknown: ${(err as Error)?.message ?? String(err)}`, 'uncertain', { stage: 'create' });
    }
    if (res.status === 401) {
      // Authentication refused: the request was not accepted, so no shipment can exist.
      throw new CarrierPurchaseError('[SHIPMONDO] Credentials were refused (HTTP 401)', 'definitive', { stage: 'create', httpStatus: 401 });
    }
    if (res.status === 200 || res.status === 201) {
      const json: ShipmondoShipment | null = await res.json().catch(() => null);
      const out = interpret(json, this.carrierCode, pdfOf(json));
      if (out.kind === 'label') return out.result;
      throw new CarrierPurchaseError('[SHIPMONDO] Shipment response without a confirmed label', 'uncertain',
        { stage: 'create', httpStatus: res.status, manual: json?.id != null, ...out.detail });
    }
    const text = await res.text().catch(() => '');
    // 422 and others: no documented guarantee that nothing was booked → uncertain (lookup by reference).
    throw new CarrierPurchaseError(`[SHIPMONDO] Purchase response HTTP ${res.status}`, 'uncertain',
      { stage: 'create', httpStatus: res.status, body: text.slice(0, 500) });
  }

  /** Lookup-only by `reference`; the label document is read from GET /shipments/{id}/labels. Never purchases. */
  async reconcileLabel(input: ReconcileLabelInput, credentials: CarrierCredentials): Promise<CarrierReconcileResult> {
    if (!credentials.publicKey || !credentials.privateKey) throw new Error('[SHIPMONDO] Missing API user/key credentials');
    const headers = { Authorization: authHeader(credentials) };
    const res = await fetch(`${SHIPMONDO_API_BASE}/shipments?reference=${encodeURIComponent(input.purchaseReference)}`,
      { method: 'GET', headers, signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`[SHIPMONDO] Reconciliation lookup HTTP ${res.status}`);
    const list: ShipmondoShipment[] = await res.json().then((j: any) => (Array.isArray(j) ? j : []));
    const mine = list.filter((x) => x?.reference === input.purchaseReference);
    if (mine.length === 0) return { status: 'not_found', detail: { api: 'shipmondo' } };
    // Several shipments for one reference = a duplicate booking: never pick one automatically.
    if (mine.length > 1) return { status: 'not_found', detail: { api: 'shipmondo', shipmentExists: true, duplicates: mine.map((x) => x.id) } };
    const shipment = mine[0];
    const lr = await fetch(`${SHIPMONDO_API_BASE}/shipments/${encodeURIComponent(String(shipment.id))}/labels?label_format=a4_pdf`,
      { method: 'GET', headers, signal: AbortSignal.timeout(10000) });
    const labels = lr.ok ? await lr.json().catch(() => null) : null;
    const out = interpret(shipment, this.carrierCode, pdfOf({ labels: Array.isArray(labels) ? labels : [] }));
    if (out.kind === 'label') return { status: 'found', result: out.result, providerObjectId: out.shipmentId };
    return { status: 'not_found', detail: { api: 'shipmondo', shipmentExists: true, ...out.detail } };
  }
}

export const shipmondoCarrierService = new ShipmondoCarrierService();

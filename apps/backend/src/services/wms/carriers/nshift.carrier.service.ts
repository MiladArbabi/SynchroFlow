// apps/backend/src/services/wms/carriers/nshift.carrier.service.ts
//
// SF-SHIP-S4-CARRIER-INTEROPERABILITY-001 — nShift Delivery (formerly Unifaun) label purchase.
// ---------------------------------------------------------------------------------------------
// Contract: nShift Delivery REST API, RAML 0.8 (https://api.unifaun.com/rs-extapi/v1/documentation/root-resource-v1.raml
// and CreatingShipments.md, read 2026-12-09).
//   Auth      Custom Bearer token "Bearer <API key id>-<API key secret>" (stored as public_key / private_key).
//   Purchase  POST /shipments?returnFile=true — body { printConfig, shipment }. shipment requires sender, receiver,
//             service, parcels. Documents are returned inline (prints[].data, base64). Requires the
//             "REST API Print" licence.
//             422 is documented as "no shipment will be created … a list of validation errors will be returned".
//   Service   service.id = the merchant-mapped nShift service code (e.g. "P15"). The merchant's carrier customer
//             numbers ("partners") live in the nShift account; no rules API is used.
//   Lookup    GET /shipments-history?page=0&searchField=orderNo&searchValue=<attempt reference> ("REST API Shipment
//             History" licence). orderNo is "searchable … saved in shipment history … not printed", so it carries our
//             purchase-attempt reference. Documents for a found shipment: POST /shipments/{id}/prints?returnFile=true.
//   Test      shipment.test = true "prints out TEST on label and disables EDI forwarding" (NSHIFT_TEST_SHIPMENTS=true).
// Not documented: idempotent replay of orderNo, the history index delay, and parcel dimension units. Therefore:
// every outcome other than a confirmed label or a documented refusal is `uncertain` (lookup-only reconciliation,
// never re-booked); `not_found` is not proof of absence (the framework turns it into manual review); dimensions
// are not sent (weight in kg as in the documented example).

import type {
  ICarrierProvider, GenerateLabelInput, GenerateLabelResult, CarrierCredentials, ReconcileLabelInput,
  CarrierReconcileResult, PurchasePreflightRefusal, ResolutionEvidenceInput, ResolutionEvidenceResult,
} from './ICarrierProvider.js';
import { CarrierPurchaseError } from './ICarrierProvider.js';

export const NSHIFT_API_BASE = process.env.NSHIFT_API_BASE ?? 'https://api.unifaun.com/rs-extapi/v1';
const PRINT_CONFIG = { target1Media: 'laser-a4', target1Type: 'pdf' };

const authHeader = (c: CarrierCredentials) => `Bearer ${c.publicKey}-${c.privateKey}`;

type NShiftPrint = { id?: string; type?: string; data?: string | null; href?: string };
type NShiftShipment = {
  id?: string | number; orderNo?: string | null; status?: string | null; shipmentNo?: string | null; consolidated?: boolean;
  parcels?: Array<{ parcelNo?: string | null }>; prints?: NShiftPrint[] | null;
};

const pdfOf = (prints: NShiftPrint[] | null | undefined): Buffer | null => {
  const p = (prints ?? []).find((x) => x?.type === 'pdf' && typeof x.data === 'string' && x.data.length > 0);
  return p ? Buffer.from(p.data!, 'base64') : null;
};

function interpret(s: NShiftShipment | null | undefined, carrierCode: string, label: Buffer | null):
  | { kind: 'label'; result: GenerateLabelResult; shipmentId: string }
  | { kind: 'not_confirmed'; detail: Record<string, unknown> } {
  const tracking = s?.parcels?.[0]?.parcelNo ?? s?.shipmentNo ?? null;
  if (!s || s.id == null || s.consolidated === true || !tracking || !label) {
    return { kind: 'not_confirmed', detail: { shipmentId: s?.id ?? null, consolidated: s?.consolidated === true, hasTracking: !!tracking, hasLabel: !!label } };
  }
  return {
    kind: 'label', shipmentId: String(s.id),
    // No price is returned by POST /shipments: the cost is never inferred.
    result: { carrierCode, trackingNumber: tracking, trackingUrl: null, labelUrl: null, labelPdf: label,
      shippingCostExclVat: null, shippingCostCurrency: null, carrierZone: null },
  };
}

export class NShiftCarrierService implements ICarrierProvider {
  readonly carrierCode = 'nshift';
  readonly providerApi = 'nshift' as const;
  readonly capabilities = { providerRules: false, serviceSelection: true, multiPiece: false };

  /** NSHIFT_TEST_SHIPMENTS=true → new bookings are test bookings (recorded on the attempt; never dispatchable). */
  testMode(): boolean { return process.env.NSHIFT_TEST_SHIPMENTS === 'true'; }

  preflight(input: GenerateLabelInput, credentials: CarrierCredentials): PurchasePreflightRefusal | null {
    if (!credentials.publicKey || !credentials.privateKey) {
      return { code: 'LABEL_CARRIER_CREDENTIALS_MISSING', message: 'The nShift API key id and secret are missing. Add them in Settings → Carriers before buying labels.' };
    }
    if (!input.senderAddress) {
      return { code: 'LABEL_SENDER_ADDRESS_MISSING', message: 'No default sender address is configured. nShift labels need one — add it in Settings → Carriers before buying labels.' };
    }
    return null;
  }

  /** No refund/cancellation evidence of nShift is verified here: a resolution that would re-open purchasing stays blocked. */
  async verifyResolutionEvidence(input: ResolutionEvidenceInput, _c: CarrierCredentials): Promise<ResolutionEvidenceResult> {
    return { status: 'unsupported', detail: { kind: input.kind } };
  }

  async generateLabel(input: GenerateLabelInput, credentials: CarrierCredentials): Promise<GenerateLabelResult> {
    const refuse = (msg: string) => new CarrierPurchaseError(`[NSHIFT] ${msg}`, 'definitive', { stage: 'preflight' });
    const refusal = this.preflight(input, credentials);
    if (refusal) throw refuse(refusal.message);
    if (!input.purchaseReference) throw refuse('Purchase reference required');
    const parcel = input.parcel;
    if (!parcel || !(parcel.weightGrams > 0)) throw refuse('Parcel weight is required; none is assumed');
    if (input.service?.kind !== 'service' || !input.service.code) throw refuse('A mapped nShift service code is required');

    const s = input.senderAddress!;
    const shipment: Record<string, unknown> = {
      orderNo: input.purchaseReference,
      senderReference: input.orderNumber,
      service: { id: input.service.code },
      sender: { name: s.name, address1: s.street1, ...(s.street2 ? { address2: s.street2 } : {}), zipcode: s.postalCode, city: s.city,
        country: s.countryCode, ...(s.state ? { state: s.state } : {}), ...(s.phone ? { phone: s.phone } : {}), ...(s.email ? { email: s.email } : {}) },
      receiver: { name: input.recipientName, address1: input.address1, ...(input.address2 ? { address2: input.address2 } : {}),
        zipcode: input.postalCode, city: input.city, country: input.countryCode,
        ...(input.recipientState ? { state: input.recipientState } : {}), ...(input.recipientPhone ? { phone: input.recipientPhone } : {}) },
      parcels: [{ copies: 1, weight: Number((parcel.weightGrams / 1000).toFixed(3)) }],
      // The attempt's recorded test/commercial decision — never re-read from the environment at request time.
      ...(input.testBooking === true ? { test: true } : {}),
    };
    await input.onBeforePurchase?.({ providerRateId: input.service.code });

    let res: Response;
    try {
      res = await fetch(`${NSHIFT_API_BASE}/shipments?returnFile=true`, {
        method: 'POST', headers: { Authorization: authHeader(credentials), 'Content-Type': 'application/json' },
        body: JSON.stringify({ printConfig: PRINT_CONFIG, shipment }), signal: AbortSignal.timeout(20000),
      });
    } catch (err) {
      throw new CarrierPurchaseError(`[NSHIFT] Purchase outcome unknown: ${(err as Error)?.message ?? String(err)}`, 'uncertain', { stage: 'create' });
    }
    // Documented refusals: 422 = validation errors, "no shipment will be created"; 400 = missing/illegal arguments;
    // 401/403 = token refused / not permitted. The request was not accepted, so nothing was booked.
    if ([400, 401, 403, 422].includes(res.status)) {
      const text = await res.text().catch(() => '');
      throw new CarrierPurchaseError(`[NSHIFT] Purchase refused (HTTP ${res.status})`, 'definitive', { stage: 'create', httpStatus: res.status, body: text.slice(0, 500) });
    }
    if (res.status === 201 || res.status === 200) {
      const json = await res.json().catch(() => null);
      const list: NShiftShipment[] = Array.isArray(json) ? json : [];
      const out = list.length === 1 ? interpret(list[0], this.carrierCode, pdfOf(list[0].prints)) : null;
      if (out?.kind === 'label') return out.result;
      throw new CarrierPurchaseError('[NSHIFT] Shipment response without a confirmed label', 'uncertain',
        { stage: 'create', httpStatus: res.status, manual: true, shipments: list.length, ...(out?.kind === 'not_confirmed' ? out.detail : {}) });
    }
    const text = await res.text().catch(() => '');
    throw new CarrierPurchaseError(`[NSHIFT] Purchase response HTTP ${res.status}`, 'uncertain', { stage: 'create', httpStatus: res.status, body: text.slice(0, 500) });
  }

  /** Lookup-only by orderNo (= our attempt reference) in shipment history; documents are re-created, never re-booked. */
  async reconcileLabel(input: ReconcileLabelInput, credentials: CarrierCredentials): Promise<CarrierReconcileResult> {
    if (!credentials.publicKey || !credentials.privateKey) throw new Error('[NSHIFT] Missing API key credentials');
    const headers = { Authorization: authHeader(credentials) };
    const q = `page=0&searchField=orderNo&searchValue=${encodeURIComponent(input.purchaseReference)}`;
    const res = await fetch(`${NSHIFT_API_BASE}/shipments-history?${q}`, { method: 'GET', headers, signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`[NSHIFT] Reconciliation lookup HTTP ${res.status}`);
    const body: any = await res.json().catch(() => null);
    const all: NShiftShipment[] = Array.isArray(body?.shipments) ? body.shipments : [];
    const mine = all.filter((x) => x?.orderNo === input.purchaseReference);
    const live = mine.filter((x) => String(x?.status ?? '').toUpperCase() !== 'CANCELLED');
    if (live.length === 0) return { status: 'not_found', detail: { api: 'nshift', cancelled: mine.length - live.length } };
    // Several shipments for one reference = a duplicate booking: never pick one automatically.
    if (live.length > 1) return { status: 'not_found', detail: { api: 'nshift', shipmentExists: true, duplicates: live.map((x) => x.id) } };
    const shipment = live[0];
    const pr = await fetch(`${NSHIFT_API_BASE}/shipments/${encodeURIComponent(String(shipment.id))}/prints?returnFile=true`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(PRINT_CONFIG), signal: AbortSignal.timeout(15000),
    });
    const prints: NShiftPrint[] = pr.ok ? await pr.json().then((j: any) => (Array.isArray(j) ? j : j?.prints ?? [])).catch(() => []) : [];
    const out = interpret(shipment, this.carrierCode, pdfOf(prints));
    if (out.kind === 'label') return { status: 'found', result: out.result, providerObjectId: out.shipmentId };
    return { status: 'not_found', detail: { api: 'nshift', shipmentExists: true, ...out.detail } };
  }
}

export const nshiftCarrierService = new NShiftCarrierService();

// apps/backend/src/services/wms/carriers/shippo.carrier.service.ts
//
// Shippo Carrier Provider — implements ICarrierProvider using Shippo's
// REST API. Single API-token auth (Authorization: ShippoToken <token>),
// unlike Sendcloud's public/private key pair.
//
// Label generation flow:
//   POST /shipments  (address_from, address_to, parcel) → rates[]
//   → select cheapest rate (naive default — WM-44-style smart routing
//     is future scope, not built here)
//   POST /transactions { rate: <rate_id> } → label_url, tracking_number
//
// Credentials: merchant's own Shippo account token. Decrypted by
// carrierLabel.service.ts before this method is called.

import type {
  ICarrierProvider,
  GenerateLabelInput,
  GenerateLabelResult,
  CarrierCredentials,
  CarrierTrackingObservationInput,
  ProviderTrackingResult,
  ICarrierTrackingProvider,
  ReconcileLabelInput,
  CarrierReconcileResult,
  PurchasePreflightRefusal,
  ResolutionEvidenceInput,
  ResolutionEvidenceResult,
} from './ICarrierProvider.js';
import { CarrierPurchaseError } from './ICarrierProvider.js';

const SHIPPO_API_BASE = 'https://api.goshippo.com';

/**
 * SF-PACK-B2-1-LABEL-SAFETY: the Shippo API version is pinned only when explicitly configured
 * (SHIPPO_API_VERSION, YYYY-MM-DD). Unset keeps today's behaviour (the account default version);
 * the value to pin is an open provider-verification item, so none is assumed here.
 */
function shippoHeaders(authHeader: string): Record<string, string> {
  const headers: Record<string, string> = { Authorization: authHeader, 'Content-Type': 'application/json' };
  const version = process.env.SHIPPO_API_VERSION;
  if (version && /^\d{4}-\d{2}-\d{2}$/.test(version)) headers['Shippo-API-Version'] = version;
  return headers;
}
const definitive = (message: string, detail: Record<string, unknown> = {}) => new CarrierPurchaseError(message, 'definitive', detail);
const uncertain = (message: string, detail: Record<string, unknown> = {}) => new CarrierPurchaseError(message, 'uncertain', detail);

// LaSyncro's own sender address is required for every shipment — this
// needs to come from shop_operational_settings or similar, not
// hardcoded. Flagging as an open input rather than guessing at the
// right source table.
interface ShippoSenderAddress {
  name: string;
  street1: string;
  city: string;
  state: string;
  zip: string;
  country: string;
  phone: string;
}

export class ShippoCarrierService implements ICarrierProvider, ICarrierTrackingProvider {
  readonly carrierCode = 'shippo';
  readonly providerApi = 'shippo' as const;
  /** S3-4: Shippo has no merchant-side shipping rules; a service is always named explicitly. */
  readonly capabilities = { providerRules: false, serviceSelection: true, multiPiece: false };

  async generateLabel(
  input: GenerateLabelInput,
  credentials: CarrierCredentials
): Promise<GenerateLabelResult> {
  // Everything up to the paid POST /transactions is pre-purchase: failures are definitive (no label bought).
  if (!credentials.apiToken) {
    throw definitive('[SHIPPO] Missing API token credential');
  }
  if (!input.senderAddress) {
    throw definitive('[SHIPPO] No sender address configured for this shop — add one in Settings → Carriers before generating Shippo labels');
  }
  // S3-3 / S3-4: a purchase needs the parcel's reliable measurement and an explicitly selected service.
  const parcel = input.parcel;
  if (!parcel || !(parcel.weightGrams > 0) || !(parcel.lengthMm > 0) || !(parcel.widthMm > 0) || !(parcel.heightMm > 0)) {
    throw definitive('[SHIPPO] Parcel weight and dimensions are required; none are assumed', { stage: 'preflight' });
  }
  const service = input.service;
  if (!service || service.kind !== 'service') {
    throw definitive('[SHIPPO] A selected service is required (Shippo applies no shipping rules of its own)', { stage: 'preflight' });
  }

  if (!input.recipientPhone) {
    throw definitive('[SHIPPO] Recipient phone number is required to purchase a label — this order is missing shipping_phone');
  }

  const authHeader = `ShippoToken ${credentials.apiToken}`;
  const sender = input.senderAddress;

  const shipmentBody = {
    address_from: {
      name: sender.name,
      street1: sender.street1,
      street2: sender.street2 ?? '',
      city: sender.city,
      state: sender.state ?? '',
      zip: sender.postalCode,
      country: sender.countryCode,
      phone: sender.phone,
      email: sender.email,
    },
    address_to: {
      name: input.recipientName,
      street1: input.address1,
      street2: input.address2 ?? '',
      city: input.city,
      state: input.recipientState ?? '',
      zip: input.postalCode,
      country: input.countryCode,
      phone: input.recipientPhone,
    },
    // S3-3: the parcel's reliable measurement only — never a default (no 10×10×10 cm / 1 kg fallback).
    parcels: [{
      length: (parcel.lengthMm / 10).toFixed(1), width: (parcel.widthMm / 10).toFixed(1), height: (parcel.heightMm / 10).toFixed(1),
      distance_unit: 'cm',
      weight: (parcel.weightGrams / 1000).toFixed(3),
      mass_unit: 'kg',
    }],
    async: false,
  };

    // Creating a shipment and listing rates is free; any failure here is definitive (nothing was bought).
    let shipJson: any;
    try {
      const shipRes = await fetch(`${SHIPPO_API_BASE}/shipments/`, {
        method: 'POST',
        headers: shippoHeaders(authHeader),
        body: JSON.stringify(shipmentBody),
        signal: AbortSignal.timeout(10000),
      });
      if (!shipRes.ok) {
        const text = await shipRes.text().catch(() => 'no body');
        throw definitive(`[SHIPPO] HTTP ${shipRes.status}: ${text}`, { stage: 'shipment', httpStatus: shipRes.status });
      }
      shipJson = await shipRes.json();
    } catch (err) {
      if (err instanceof CarrierPurchaseError) throw err;
      throw definitive(`[SHIPPO] Shipment request failed before any purchase: ${(err as Error)?.message ?? String(err)}`, { stage: 'shipment' });
    }
    const rates: any[] = shipJson?.rates ?? [];
    if (rates.length === 0) {
      throw definitive('[SHIPPO] No rates returned for shipment', { stage: 'shipment' });
    }

    // SF-PACK-B2-1-LABEL-SAFETY (R3): exactly ONE rate per purchase attempt. The former automatic
    // next-rate loop could buy a second label when a failed-looking response had in fact charged.
    // S3-4: only rates of the selected service are eligible; optimization never leaves that service.
    const eligible = rates.filter((r) => r?.servicelevel?.token === service.code);
    if (eligible.length === 0) {
      throw definitive(`[SHIPPO] No rate offered for the selected service ${service.code}`, {
        stage: 'shipment', service: service.code, offered: rates.map((r) => r?.servicelevel?.token ?? null).slice(0, 20),
      });
    }
    const days = (r: any) => (Number.isFinite(Number(r?.estimated_days)) ? Number(r.estimated_days) : Number.POSITIVE_INFINITY);
    const cheapest = [...eligible].sort((a, b) => (input.optimize === 'fastest' ? days(a) - days(b) : 0)
      || Number(a.amount) - Number(b.amount))[0];
    if (input.onBeforePurchase) {
      try { await input.onBeforePurchase({ providerRateId: String(cheapest.object_id) }); }
      catch (err) { throw definitive(`[SHIPPO] Purchase not attempted: ${(err as Error)?.message ?? String(err)}`, { stage: 'record_rate' }); }
    }

    // From here on a label may exist: every non-SUCCESS outcome is UNCERTAIN (fail closed).
    let tx: any;
    try {
      const txRes = await fetch(`${SHIPPO_API_BASE}/transactions/`, {
        method: 'POST',
        headers: shippoHeaders(authHeader),
        body: JSON.stringify({
          rate: cheapest.object_id, label_file_type: 'PDF', async: false,
          ...(input.purchaseReference ? { metadata: input.purchaseReference } : {}),
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!txRes.ok) {
        const text = await txRes.text().catch(() => 'no body');
        throw uncertain(`[SHIPPO] Purchase response HTTP ${txRes.status}: ${text}`, { stage: 'transaction', httpStatus: txRes.status, rate: cheapest.object_id });
      }
      tx = await txRes.json();
    } catch (err) {
      if (err instanceof CarrierPurchaseError) throw err;
      throw uncertain(`[SHIPPO] Purchase outcome unknown: ${(err as Error)?.message ?? String(err)}`, { stage: 'transaction', rate: cheapest.object_id });
    }
    if (tx?.status !== 'SUCCESS') {
      throw uncertain(`[SHIPPO] Purchase not confirmed (status ${tx?.status ?? 'missing'})`, {
        stage: 'transaction', providerStatus: tx?.status ?? null, transactionId: tx?.object_id ?? null, rate: cheapest.object_id,
        messages: tx?.messages ?? null,
      });
    }

    console.info('[SHIPPO_LABEL_GENERATED]', {
      orderNumber: input.orderNumber,
      trackingNumber: tx.tracking_number,
      hasLabelUrl: !!tx.label_url,
    });

    return {
      carrierCode: this.carrierCode,
      trackingNumber: tx.tracking_number ?? null,
      trackingUrl: tx.tracking_url_provider ?? null,
      labelUrl: tx.label_url ?? null,
      labelPdf: null,
      shippingCostExclVat: cheapest.amount != null ? Number(cheapest.amount) : null,
      shippingCostCurrency: cheapest.currency ?? null,
      carrierZone: cheapest.provider ?? null,
      providerCarrierAccountId: cheapest.carrier_account ?? null,
    };
  }

  /**
   * Lookup-only reconciliation (never purchases). Finds the transaction for the attempt's recorded rate
   * (GET /transactions/?rate=) and, when metadata is present, requires it to match the attempt id.
   * Lookup failures throw (the attempt stays uncertain); an empty result is `not_found`, which the
   * orchestrator turns into manual reconciliation — never into "not purchased".
   */
  async reconcileLabel(input: ReconcileLabelInput, credentials: CarrierCredentials): Promise<CarrierReconcileResult> {
    if (!credentials.apiToken) throw new Error('[SHIPPO] Missing API token credential');
    if (!input.providerRateId) {
      // Without the recorded rate there is no documented lookup key (no metadata filter exists).
      return { status: 'not_found', detail: { reason: 'no_recorded_rate' } };
    }
    const url = `${SHIPPO_API_BASE}/transactions/?rate=${encodeURIComponent(input.providerRateId)}&results=100`;
    const res = await fetch(url, { method: 'GET', headers: shippoHeaders(`ShippoToken ${credentials.apiToken}`), signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`[SHIPPO] Reconciliation lookup HTTP ${res.status}`);
    const body: any = await res.json();
    const all: any[] = Array.isArray(body?.results) ? body.results : [];
    const mine = all.filter((t) => t?.metadata == null || t.metadata === '' || t.metadata === input.purchaseReference);
    const success = mine.find((t) => t?.status === 'SUCCESS' || t?.object_status === 'SUCCESS');
    if (success) {
      return {
        status: 'found',
        providerObjectId: success.object_id ?? null,
        result: {
          carrierCode: this.carrierCode,
          trackingNumber: success.tracking_number ?? null,
          trackingUrl: success.tracking_url_provider ?? null,
          labelUrl: success.label_url ?? null,
          labelPdf: null,
          shippingCostExclVat: null,
          shippingCostCurrency: null,
          carrierZone: null,
          providerCarrierAccountId: null,
        },
      };
    }
    const pending = mine.find((t) => ['WAITING', 'QUEUED'].includes(t?.status ?? t?.object_status));
    if (pending) return { status: 'pending', detail: { providerStatus: pending.status ?? pending.object_status, transactionId: pending.object_id ?? null } };
    return { status: 'not_found', detail: { transactionsForRate: all.length, statuses: mine.map((t) => t?.status ?? t?.object_status ?? null) } };
  }

  /** CORRECTION-005 (D7): everything Shippo needs before a purchase attempt may be created. */
  preflight(input: GenerateLabelInput, credentials: CarrierCredentials): PurchasePreflightRefusal | null {
    if (!credentials.apiToken) {
      return { code: 'LABEL_CARRIER_CREDENTIALS_MISSING', message: 'The Shippo API token is missing. Add it in Settings → Carriers before buying labels.' };
    }
    if (!input.senderAddress) {
      return { code: 'LABEL_SENDER_ADDRESS_MISSING', message: 'No default sender address is configured. Add one in Settings → Carriers before buying labels.' };
    }
    if (!input.recipientPhone) {
      return { code: 'LABEL_RECIPIENT_PHONE_MISSING', message: 'The order has no recipient phone number, which this carrier requires. Add it to the order before buying a label.' };
    }
    return null;
  }

  /**
   * CORRECTION-005 (D3) — read-only verification of human-offered evidence (GET only; never refunds or buys).
   * provider_refund: GET /refunds/{id} must be status SUCCESS, and its transaction must belong to this attempt —
   * the recorded transaction id, or GET /transactions/{id} whose rate is the attempt's recorded rate or whose tracking
   * number is the label recorded for this order; a transaction tagged with another attempt's metadata never matches.
   * provider_no_label / provider_cancellation: Shippo offers no documented authoritative signal (contract §3: an
   * ERROR transaction is not documented as "not charged"; U3 unverified) → unsupported.
   */
  async verifyResolutionEvidence(input: ResolutionEvidenceInput, credentials: CarrierCredentials): Promise<ResolutionEvidenceResult> {
    if (input.kind !== 'provider_refund') return { status: 'unsupported', detail: { kind: input.kind } };
    if (!credentials.apiToken) throw new Error('[SHIPPO] Missing API token credential');
    const headers = shippoHeaders(`ShippoToken ${credentials.apiToken}`);
    const refundRes = await fetch(`${SHIPPO_API_BASE}/refunds/${encodeURIComponent(input.reference)}`, { method: 'GET', headers, signal: AbortSignal.timeout(10000) });
    if (refundRes.status === 404) return { status: 'not_confirmed', detail: { reason: 'refund_not_found' } };
    if (!refundRes.ok) throw new Error(`[SHIPPO] Refund lookup HTTP ${refundRes.status}`);
    const refund: any = await refundRes.json();
    const refundStatus = refund?.status ?? refund?.object_status ?? null;
    const transactionId = typeof refund?.transaction === 'string' ? refund.transaction : refund?.transaction?.object_id ?? null;
    if (refundStatus !== 'SUCCESS' || !transactionId) {
      return { status: 'not_confirmed', detail: { refundId: refund?.object_id ?? input.reference, refundStatus, transaction: transactionId } };
    }
    const base = { refundId: refund?.object_id ?? input.reference, refundStatus, transaction: transactionId };
    if (input.providerObjectId && transactionId === input.providerObjectId) return { status: 'confirmed', detail: { ...base, matchedBy: 'object_id' } };
    const txRes = await fetch(`${SHIPPO_API_BASE}/transactions/${encodeURIComponent(transactionId)}`, { method: 'GET', headers, signal: AbortSignal.timeout(10000) });
    if (txRes.status === 404) return { status: 'not_confirmed', detail: { ...base, reason: 'transaction_not_found' } };
    if (!txRes.ok) throw new Error(`[SHIPPO] Transaction lookup HTTP ${txRes.status}`);
    const tx: any = await txRes.json();
    if (tx?.metadata != null && tx.metadata !== '' && tx.metadata !== input.attemptId) {
      return { status: 'not_confirmed', detail: { ...base, reason: 'transaction_belongs_to_other_attempt' } };
    }
    const rate = typeof tx?.rate === 'string' ? tx.rate : tx?.rate?.object_id ?? null;
    if (input.providerRateId && rate === input.providerRateId) return { status: 'confirmed', detail: { ...base, matchedBy: 'rate' } };
    if (input.trackingNumber && tx?.tracking_number === input.trackingNumber) return { status: 'confirmed', detail: { ...base, matchedBy: 'tracking_number' } };
    return { status: 'not_confirmed', detail: { ...base, reason: 'transaction_not_for_this_attempt' } };
  }

  async getTracking(
    input: CarrierTrackingObservationInput,
    credentials: CarrierCredentials
  ): Promise<ProviderTrackingResult> {
    if (!credentials.apiToken) {
      throw new Error('[SHIPPO] Missing API token credential');
    }

    if (!input.providerCarrierCode) {
      throw new Error(
        '[SHIPPO] providerCarrierCode is required for tracking reads'
      );
    }

    if (!input.trackingNumber) {
      throw new Error(
        '[SHIPPO] trackingNumber is required for tracking reads'
      );
    }

    const authHeader = `ShippoToken ${credentials.apiToken}`;

    const url =
      `${SHIPPO_API_BASE}/tracks/` +
      `${encodeURIComponent(input.providerCarrierCode)}/` +
      `${encodeURIComponent(input.trackingNumber)}`;

    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => 'no body');
      throw new Error(
        `[SHIPPO] Tracking HTTP ${res.status}: ${body}`
      );
    }

    const json: any = await res.json();
    const status = json?.tracking_status;

    if (!status?.status) {
      throw new Error(
        '[SHIPPO] Tracking response missing tracking_status.status'
      );
    }

    if (!status?.status_date) {
      throw new Error(
        '[SHIPPO] Tracking response missing tracking_status.status_date'
      );
    }

    const eventTimestamp = new Date(status.status_date);

    if (Number.isNaN(eventTimestamp.getTime())) {
      throw new Error(
        '[SHIPPO] Tracking response has invalid status_date'
      );
    }

    const location = status.location
      ? [
          status.location.city,
          status.location.state,
          status.location.country,
        ]
          .filter(Boolean)
          .join(', ') || null
      : null;

    return {
      rawStatus: status.status,
      eventTimestamp,
      location,
      rawPayload: json,
    };
  }

  /**
   * #1114 STEP 5C — resolves a Shippo carrier_account id (captured at label
   * purchase time as GenerateLabelResult.providerCarrierAccountId, from
   * rate.carrier_account) to the canonical Shippo carrier token (e.g.
   * 'usps') that GET /tracks/{carrier}/{trackingNumber} requires. Reads
   * ONLY the response's `carrier` field — never carrier_zone, rate.provider,
   * the tracking number, the account id, or any display-text field, all of
   * which are free-text and not guaranteed to match Shippo's canonical
   * carrier tokens.
   *
   * Shippo-specific by design: not part of ICarrierProvider or
   * ICarrierTrackingProvider — Sendcloud has no equivalent concept, and this
   * is not a general provider-capability registry (#1112 territory).
   */
  async resolveCarrierCodeFromAccount(
    providerCarrierAccountId: string,
    credentials: CarrierCredentials
  ): Promise<string> {
    if (!credentials.apiToken) {
      throw new Error('[SHIPPO] Missing API token credential');
    }
    if (!providerCarrierAccountId) {
      throw new Error('[SHIPPO] providerCarrierAccountId is required to resolve a canonical carrier token');
    }

    const authHeader = `ShippoToken ${credentials.apiToken}`;
    const url = `${SHIPPO_API_BASE}/carrier_accounts/${encodeURIComponent(providerCarrierAccountId)}`;

    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => 'no body');
      throw new Error(`[SHIPPO] Carrier account lookup HTTP ${res.status}: ${body}`);
    }

    const json: any = await res.json();
    const carrier = json?.carrier;

    if (typeof carrier !== 'string' || carrier.length === 0) {
      throw new Error('[SHIPPO] Carrier account response missing a non-empty carrier field');
    }

    return carrier;
  }
}

export const shippoCarrierService = new ShippoCarrierService();

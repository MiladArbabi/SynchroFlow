// apps/backend/src/services/wms/carriers/shopifyShipping.carrier.service.ts
//
// SF-SHIP-S4-CARRIER-INTEROPERABILITY-001 (attempt 5) — native Shopify Shipping label purchase.
// ---------------------------------------------------------------------------------------------
// Documented contract (shopify.dev, read 2026-12-09): shippingLabelPurchase (Admin API ≥ 2026-07; this client pins
// 2026-10), scopes write_orders + write_merchant_managed_fulfillment_orders, the store has accepted the Shopify
// Shipping terms. One label for one fulfillment order per call. Asynchronous: the mutation returns a
// ShippingLabelPurchaseResult { id, status } (PENDING_PURCHASE → PURCHASED | PURCHASE_FAILED), read with node(id).
// No idempotency key and no documented way to find a purchase without its result id.
//
// Safety mapping onto the S0236 attempt state machine:
//   userErrors without a result      → definitive (Shopify did not start a purchase)
//   result id received                → persisted on the attempt (onProviderObject) BEFORE polling
//   PURCHASED with a label            → purchased
//   PURCHASE_FAILED                   → definitive
//   still pending at the deadline     → uncertain; reconciled later by node(id) lookup only
//   transport error / no result id / top-level GraphQL errors / persist failure → uncertain + manual (never retried)
// The label is bought with notifyCustomer=false and creates no SynchroFlow fulfillment; whether Shopify creates a
// fulfillment itself is not documented and is left to controlled runtime verification.

import type {
  ICarrierProvider, GenerateLabelInput, GenerateLabelResult, CarrierCredentials, ReconcileLabelInput,
  CarrierReconcileResult, PurchasePreflightRefusal, ResolutionEvidenceInput, ResolutionEvidenceResult,
} from './ICarrierProvider.js';
import { CarrierPurchaseError } from './ICarrierProvider.js';

export const SHOPIFY_SHIPPING_API_VERSION = '2026-10';
export const SHOPIFY_SHIPPING_CARRIER_CODE = 'shopify_shipping';

export type ShopifyGraphql = (shopId: number, query: string, variables: Record<string, unknown>, apiVersion: string) =>
  Promise<{ data?: any; errors?: unknown }>;

let graphqlOverride: ShopifyGraphql | null = null;
/** Test seam: deterministic Admin GraphQL (never used in production code paths). */
export function setShopifyShippingGraphqlForTests(fn: ShopifyGraphql | null) { graphqlOverride = fn; }
let poll = { intervalMs: 1000, deadlineMs: 20_000 };
export function setShopifyShippingPollForTests(p: { intervalMs: number; deadlineMs: number } | null) {
  poll = p ?? { intervalMs: 1000, deadlineMs: 20_000 };
}

async function defaultGraphql(shopId: number, query: string, variables: Record<string, unknown>, apiVersion: string) {
  const { resolveShopifyAdminCredentialForConsumer } = await import('../../shopify/shopifyAdminCredentialConsumer.service.js');
  const { createShopifyGraphQLClient } = await import('../../shopify/shopifyClient.service.js');
  const credential = await resolveShopifyAdminCredentialForConsumer({ shopId, now: new Date() });
  if (credential.kind !== 'READY') throw new Error('SHOPIFY_SHIPPING_AUTHORITY_UNAVAILABLE');
  const client = createShopifyGraphQLClient({ shopId, platformShopName: credential.shopDomain, accessToken: credential.accessToken, apiVersion });
  const res: any = await client.request(query, { variables, signal: AbortSignal.timeout(15_000) } as any);
  return { data: res?.data, errors: res?.errors };
}
const gql: ShopifyGraphql = (...a) => (graphqlOverride ?? defaultGraphql)(...a);

/** Merchant mapping "carrierCode:serviceCode" → Shopify preferredRateSelection. */
export function parseRateSelection(code: string | null | undefined): { carrierCode: string; serviceCode: string } | null {
  const m = /^([^:\s]+):(\S.*)$/.exec(String(code ?? '').trim());
  return m ? { carrierCode: m[1], serviceCode: m[2].trim() } : null;
}

const PURCHASE_MUTATION = `mutation ShippingLabelPurchase($input: ShippingLabelPurchaseInput!) {
  shippingLabelPurchase(shippingLabelPurchase: $input) { shippingLabelPurchaseResult { id status } userErrors { field code message } } }`;
const RESULT_QUERY = `query ShippingLabelPurchaseResult($id: ID!) { node(id: $id) { ... on ShippingLabelPurchaseResult {
  id status done errors { code message }
  shippingLabels { id trackingInfo { number company url } shippingDocuments { documentType format url } } } } }`;
const PROBE_QUERY = `query ShopifyShippingProbe($order: ID!) {
  currentAppInstallation { accessScopes { handle } }
  order(id: $order) { fulfillmentOrders(first: 10) { nodes { id status deliveryMethod { methodType } } } } }`;

export type ShopifyShippingProbe = { scopeGranted: boolean; fulfillmentOrderId: string | null; openFulfillmentOrders: number };
type ResultNode = { id?: string; status?: string; errors?: Array<{ code?: string; message?: string }>;
  shippingLabels?: Array<{ id?: string; trackingInfo?: { number?: string; company?: string; url?: string } | null;
    shippingDocuments?: Array<{ documentType?: string; format?: string; url?: string }> }> };

function labelOf(node: ResultNode): GenerateLabelResult | null {
  const l = node.shippingLabels?.[0];
  const docs = l?.shippingDocuments ?? [];
  const doc = docs.find((d) => /label/i.test(d.documentType ?? '') && /pdf/i.test(d.format ?? '')) ?? docs.find((d) => !!d.url) ?? null;
  if (!l || !doc?.url) return null;
  return { carrierCode: SHOPIFY_SHIPPING_CARRIER_CODE, trackingNumber: l.trackingInfo?.number ?? null, trackingUrl: l.trackingInfo?.url ?? null,
    labelUrl: doc.url, labelPdf: null, shippingCostExclVat: null, shippingCostCurrency: null, carrierZone: l.trackingInfo?.company ?? null };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class ShopifyShippingCarrierService implements ICarrierProvider {
  readonly carrierCode = SHOPIFY_SHIPPING_CARRIER_CODE;
  readonly providerApi = 'shopify_shipping' as const;
  readonly capabilities = { providerRules: false, serviceSelection: true, multiPiece: false };

  /** Read-only eligibility probe: the granted write_orders scope and the single OPEN shipping fulfillment order. */
  /** Read-only: the scopes this shop has actually granted (reflects optional grants and revocations). */
  async grantedScopes(shopId: number): Promise<string[]> {
    const res = await gql(shopId, 'query { currentAppInstallation { accessScopes { handle } } }', {}, SHOPIFY_SHIPPING_API_VERSION);
    return (res?.data?.currentAppInstallation?.accessScopes ?? []).map((s: any) => s?.handle).filter(Boolean);
  }

  async probe(shopId: number, orderGid: string): Promise<ShopifyShippingProbe> {
    const res = await gql(shopId, PROBE_QUERY, { order: orderGid }, SHOPIFY_SHIPPING_API_VERSION);
    if (!res?.data) throw new Error('SHOPIFY_SHIPPING_PROBE_FAILED');
    const scopes = (res.data.currentAppInstallation?.accessScopes ?? []).map((s: any) => s?.handle);
    const open = (res.data.order?.fulfillmentOrders?.nodes ?? [])
      .filter((f: any) => f?.status === 'OPEN' && (f?.deliveryMethod?.methodType ?? 'SHIPPING') === 'SHIPPING');
    return { scopeGranted: scopes.includes('write_orders'), fulfillmentOrderId: open.length === 1 ? String(open[0].id) : null, openFulfillmentOrders: open.length };
  }

  /** Origin is the Shopify location; SynchroFlow's sender address is not used. Eligibility is decided before this. */
  preflight(_input: GenerateLabelInput, _c: CarrierCredentials): PurchasePreflightRefusal | null { return null; }

  async verifyResolutionEvidence(input: ResolutionEvidenceInput, _c: CarrierCredentials): Promise<ResolutionEvidenceResult> {
    return { status: 'unsupported', detail: { kind: input.kind } };
  }

  private async readResult(shopId: number, id: string): Promise<ResultNode | null> {
    const res = await gql(shopId, RESULT_QUERY, { id }, SHOPIFY_SHIPPING_API_VERSION);
    return (res?.data?.node as ResultNode) ?? null;
  }

  async generateLabel(input: GenerateLabelInput, _c: CarrierCredentials): Promise<GenerateLabelResult> {
    const refuse = (msg: string) => new CarrierPurchaseError(`[SHOPIFY_SHIPPING] ${msg}`, 'definitive', { stage: 'preflight' });
    const rate = input.service?.kind === 'service' ? parseRateSelection(input.service.code) : null;
    const p = input.parcel;
    if (!input.shopifyFulfillmentOrderId) throw refuse('A single open Shopify fulfillment order is required');
    if (!p || !(p.weightGrams > 0) || !(p.lengthMm > 0) || !(p.widthMm > 0) || !(p.heightMm > 0)) throw refuse('Parcel weight and dimensions are required; none are assumed');
    if (!rate) throw refuse('A mapped Shopify Shipping rate (carrierCode:serviceCode) is required');
    // Shopify: customPackage.weight = the EMPTY package; totalWeight = items + package. Never assumed.
    const tare = p.tareWeightGrams;
    if (typeof tare !== 'number' || !(tare >= 0) || !(tare < p.weightGrams)) throw refuse('The empty packaging weight (packaging profile tare) is required; none is assumed');

    const variables = { input: {
      fulfillmentOrderId: input.shopifyFulfillmentOrderId,
      shippingDatetime: new Date(Date.now() + 10 * 60_000).toISOString(),
      notifyCustomer: false,
      preferredRateSelection: rate,
      totalWeight: { value: Number((p.weightGrams / 1000).toFixed(3)), unit: 'KILOGRAMS' },
      packageInfo: { customPackage: { type: 'BOX', weight: { value: Number((tare / 1000).toFixed(3)), unit: 'KILOGRAMS' },
        dimensions: { length: p.lengthMm / 10, width: p.widthMm / 10, height: p.heightMm / 10, unit: 'CENTIMETERS' } } },
    } };
    await input.onBeforePurchase?.({ providerRateId: input.service!.kind === 'service' ? input.service!.code : '' });

    let res: { data?: any; errors?: unknown };
    try {
      res = await gql(input.shopId, PURCHASE_MUTATION, variables, SHOPIFY_SHIPPING_API_VERSION);
    } catch (err) {
      throw new CarrierPurchaseError(`[SHOPIFY_SHIPPING] Purchase response lost: ${(err as Error)?.message ?? String(err)}`, 'uncertain',
        { stage: 'purchase', manual: true, providerObjectId: null, reason: 'NO_RESULT_ID' });
    }
    const payload = res?.data?.shippingLabelPurchase;
    const resultId: string | null = payload?.shippingLabelPurchaseResult?.id ?? null;
    const userErrors: Array<{ code?: string; message?: string }> = payload?.userErrors ?? [];
    if (!resultId) {
      if (payload && userErrors.length > 0) {
        throw new CarrierPurchaseError(`[SHOPIFY_SHIPPING] Refused: ${userErrors.map((e) => e.code ?? e.message).join(', ')}`, 'definitive',
          { stage: 'purchase', providerObjectId: null, userErrors: userErrors.map((e) => ({ code: e.code ?? null, message: e.message ?? null })) });
      }
      throw new CarrierPurchaseError('[SHOPIFY_SHIPPING] No purchase result id in the response', 'uncertain',
        { stage: 'purchase', manual: true, providerObjectId: null, reason: 'NO_RESULT_ID' });
    }
    try {
      await input.onProviderObject?.({ providerObjectId: resultId });
    } catch (err) {
      throw new CarrierPurchaseError(`[SHOPIFY_SHIPPING] Result id could not be recorded: ${(err as Error)?.message ?? String(err)}`, 'uncertain',
        { stage: 'persist_result_id', manual: true, providerObjectId: resultId });
    }

    const until = Date.now() + poll.deadlineMs;
    let node: ResultNode | null = null;
    for (;;) {
      try { node = await this.readResult(input.shopId, resultId); } catch { node = null; }
      if (node?.status && node.status !== 'PENDING_PURCHASE') break;
      if (Date.now() >= until) break;
      await sleep(poll.intervalMs);
    }
    if (node?.status === 'PURCHASED') {
      const label = labelOf(node);
      if (label) return label;
      throw new CarrierPurchaseError('[SHOPIFY_SHIPPING] Purchased without a label document', 'uncertain',
        { stage: 'poll', manual: true, providerObjectId: resultId });
    }
    if (node?.status === 'PURCHASE_FAILED') {
      throw new CarrierPurchaseError('[SHOPIFY_SHIPPING] Purchase failed', 'definitive',
        { stage: 'poll', providerObjectId: resultId, errors: (node.errors ?? []).map((e) => ({ code: e.code ?? null, message: e.message ?? null })) });
    }
    throw new CarrierPurchaseError('[SHOPIFY_SHIPPING] Purchase still pending', 'uncertain', { stage: 'poll', providerObjectId: resultId });
  }

  /** Lookup-only by the persisted result id. Without it nothing can be looked up (manual). Never purchases. */
  async reconcileLabel(input: ReconcileLabelInput, _c: CarrierCredentials): Promise<CarrierReconcileResult> {
    if (!input.providerObjectId || input.shopId == null) return { status: 'not_found', detail: { api: 'shopify_shipping', reason: 'NO_RESULT_ID' } };
    const node = await this.readResult(input.shopId, input.providerObjectId);
    if (!node) throw new Error('[SHOPIFY_SHIPPING] Purchase result lookup returned nothing');
    if (node.status === 'PENDING_PURCHASE') return { status: 'pending', detail: { api: 'shopify_shipping' } };
    if (node.status === 'PURCHASED') {
      const label = labelOf(node);
      if (label) return { status: 'found', result: label, providerObjectId: input.providerObjectId };
      return { status: 'not_found', detail: { api: 'shopify_shipping', status: 'PURCHASED', hasLabel: false } };
    }
    return { status: 'not_found', detail: { api: 'shopify_shipping', status: node.status ?? null } };
  }
}

export const shopifyShippingCarrierService = new ShopifyShippingCarrierService();

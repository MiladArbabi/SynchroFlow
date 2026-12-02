// apps/backend/src/services/wms/carrierLabel.service.ts
//
// WM-38 — Carrier Label Orchestrator
// ------------------------------------
// Single entry point for label generation across all carrier providers.
//
// SF-PACK-B2-1-LABEL-SAFETY (Option B, contract LABEL-SAFETY-CONTRACT-002):
// a paid label purchase is an external, non-idempotent side effect. Every purchase is now a durable
// attempt (carrier_label_purchase_attempts, migration 0236):
//
//   T1 (short tx)  lock order → Pack gate / label reuse → open-attempt check → insert intent → calling → COMMIT
//   carrier call   OUTSIDE any DB transaction, with the attempt id as the provider reference
//   T2 (short tx)  persist order_shipment_tracking + attempt purchased
//
// Unknown outcomes fail closed: an open attempt (intent/calling/uncertain/manual_required) is reconciled
// by LOOKUP, never superseded by a new purchase. "Not found" by lookup never means "not purchased": it
// becomes manual_required, resolved only by an owner/admin with an audit row.
//
// Callers: wms.controller.ts POST /orders/:orderId/generate-label and /orders/bulk-generate-label
// (both via purchaseOrReconcileLabel), plus the attempt status/resolution routes.
// Consumed by: shopifyFulfillmentWriteback (trackingInfo), Outbound module tracking column (WEB-PACK-02)

import { Knex } from 'knex';
import db from '@lasyncro/backend-core/db.js';
import { sendcloudCarrierService } from './carriers/sendcloud.carrier.service.js';
import { sendcloudV3CarrierService } from './carriers/sendcloudV3.carrier.service.js';
import type {
  ICarrierProvider, GenerateLabelInput, GenerateLabelResult, CarrierCredentials, ResolutionEvidenceKind, ResolutionEvidenceResult,
} from './carriers/ICarrierProvider.js';
import { CarrierPurchaseError, RESOLUTION_EVIDENCE_KINDS } from './carriers/ICarrierProvider.js';
import { shippoCarrierService } from './carriers/shippo.carrier.service.js';
import { isLabelPurchaseEnabled, assertLabelPurchaseEnabled, LABEL_PURCHASE_DISABLED, LABEL_PURCHASE_DISABLED_MESSAGE, LabelPurchaseDisabledError } from './carriers/labelPurchaseGuard.js';
import { resolveCarrierCredentials } from './carriers/carrierCredentials.service.js';

/** Providers for NEW purchases (R1: Sendcloud v3). */
const PROVIDERS: Record<string, ICarrierProvider> = {
  sendcloud: sendcloudV3CarrierService,
  shippo: shippoCarrierService,
};
/** Providers for lookup-only reconciliation, by the API an attempt was made with. */
const RECONCILERS: Record<string, ICarrierProvider> = {
  shippo: shippoCarrierService,
  sendcloud_v3: sendcloudV3CarrierService,
  sendcloud_v2: sendcloudCarrierService,
};

function resolveProvider(carrierCode: string): ICarrierProvider {
  const provider = PROVIDERS[carrierCode];
  if (!provider) throw new Error(`[CARRIER_LABEL] Unknown carrier: ${carrierCode}`);
  return provider;
}

export interface GenerateAndPersistLabelInput {
  shopId: number;
  lasyncroOrderId: string;
  pickBatchId: string | null;
  orderNumber: string;
  recipientName: string;
  recipientPhone: string | null;
  recipientState: string | null;
  address1: string;
  address2: string | null;
  city: string;
  postalCode: string;
  countryCode: string;
  weightGrams?: number;
}

export interface GenerateAndPersistLabelResult extends GenerateLabelResult {
  shipmentTrackingId: string;
}

/**
 * SF-PACK-UX-01 — paid-label Pack gate.
 * ------------------------------------
 *   1. pg_advisory_xact_lock on (shop, order): serializes the purchase-decision step for one order.
 *   2. The order must be Pack-closed (packed, shipped or partially_shipped) before ANY label is returned
 *      (D-1): an unpacked order is refused even when a tracking row already exists.
 *   3. An already persisted label is then returned for reuse.
 *   4. Otherwise a new purchase requires exactly `packed`.
 * Since 0236 the lock covers only the short decision transaction (T1); exclusivity across the external
 * call is held by the attempt row and its partial unique index.
 */
export const LABEL_ORDER_NOT_PACKED = 'LABEL_ORDER_NOT_PACKED';
export const LABEL_PURCHASE_IN_PROGRESS = 'LABEL_PURCHASE_IN_PROGRESS';
export const LABEL_RECONCILIATION_REQUIRED = 'LABEL_RECONCILIATION_REQUIRED';
export const LABEL_PURCHASE_FAILED = 'LABEL_PURCHASE_FAILED';
/** Pack-closed states in which an already purchased label may be reused (OD-1). */
const LABEL_REUSABLE_STATUSES = ['packed', 'shipped', 'partially_shipped'];

export type LabelPurchaseGate =
  | { kind: 'existing'; row: Record<string, any> }
  | { kind: 'not_packed'; warehouseStatus: string | null }
  | { kind: 'purchasable' };

export async function acquireLabelPurchaseGate(
  trx: Knex.Transaction,
  shopId: number,
  lasyncroOrderId: string
): Promise<LabelPurchaseGate> {
  await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?), hashtext(?))', [
    'wms.carrier_label_purchase',
    `${shopId}:${lasyncroOrderId}`,
  ]);
  return readLabelPurchaseGate(trx, shopId, lasyncroOrderId);
}

/** The gate's decision without the lock — for read-only status (never used to authorize a purchase). */
async function readLabelPurchaseGate(trx: Knex.Transaction, shopId: number, lasyncroOrderId: string): Promise<LabelPurchaseGate> {

  // SF-PACK-B2-1-ORDER-SESSION IMPL-C1 (D-1, OD-1): the authoritative Pack
  // state is checked BEFORE any existing label is returned. An order that is
  // not packed (or later) never yields a printable label, even when a tracking
  // row already exists; a new purchase additionally requires exactly `packed`.
  const ows = await trx('order_warehouse_status')
    .where({ lasyncro_order_id: lasyncroOrderId })
    .first('status');
  const status: string | null = ows?.status ?? null;
  if (!status || !LABEL_REUSABLE_STATUSES.includes(status)) {
    return { kind: 'not_packed', warehouseStatus: status };
  }

  // A label an owner/admin recorded as voided (refunded/cancelled at the carrier) is never reused.
  const existing = await trx('order_shipment_tracking as ost')
    .where({ 'ost.shop_id': shopId, 'ost.lasyncro_order_id': lasyncroOrderId })
    .whereNotExists(function voidedLabel() {
      this.select(trx.raw('1')).from('carrier_label_purchase_attempts as a')
        .whereRaw('a.shipment_tracking_id = ost.id').andWhere('a.shop_id', shopId).andWhere('a.state', 'voided');
    })
    .orderBy('ost.created_at', 'desc')
    .first('ost.*');
  if (existing) return { kind: 'existing', row: existing };

  if (status !== 'packed') {
    return { kind: 'not_packed', warehouseStatus: status };
  }
  return { kind: 'purchasable' };
}

// ── purchase context (DB reads only) ───────────────────────────────────────────

interface PurchaseContext {
  carrierCode: string;
  provider: ICarrierProvider;
  credentials: CarrierCredentials;
  labelInput: GenerateLabelInput;
}

async function readSenderAddress(trx: Knex.Transaction, shopId: number) {
  const row = await trx('shop_sender_addresses').where({ shop_id: shopId, is_default: true }).first();
  return row
    ? {
        name: row.name, street1: row.street1, street2: row.street2 ?? null, city: row.city, state: row.state ?? null,
        postalCode: row.postal_code, countryCode: row.country_code, phone: row.phone, email: row.email ?? null,
      }
    : null;
}

async function buildPurchaseContext(trx: Knex.Transaction, input: GenerateAndPersistLabelInput): Promise<PurchaseContext> {
  const settings = await trx('shop_carrier_settings').where({ shop_id: input.shopId, is_active: true }).first();
  if (!settings) {
    throw new CarrierPurchaseError('[CARRIER_LABEL] No active carrier configured for shop', 'definitive');
  }
  const credentials = await resolveCarrierCredentials(trx, input.shopId, settings.carrier_code);
  const senderAddress = await readSenderAddress(trx, input.shopId);
  return {
    carrierCode: settings.carrier_code,
    provider: resolveProvider(settings.carrier_code),
    credentials: { publicKey: credentials.publicKey, privateKey: credentials.privateKey, apiToken: credentials.apiToken },
    labelInput: {
      shopId: input.shopId, lasyncroOrderId: input.lasyncroOrderId, pickBatchId: input.pickBatchId,
      orderNumber: input.orderNumber, recipientName: input.recipientName, address1: input.address1,
      address2: input.address2, city: input.city, postalCode: input.postalCode, recipientState: input.recipientState,
      countryCode: input.countryCode, weightGrams: input.weightGrams, senderAddress, recipientPhone: input.recipientPhone,
    },
  };
}

/**
 * #1114 STEP 5C — best-effort canonical carrier token resolution for Shippo. The label has ALREADY been
 * purchased: a failure here can never turn a successful purchase into a failed one. Runs outside any
 * DB transaction. Never logs credentials.
 */
async function resolveProviderCarrierCode(result: GenerateLabelResult, credentials: CarrierCredentials, ctx: { shopId: number; lasyncroOrderId: string }) {
  if (result.carrierCode !== 'shippo' || result.providerCarrierAccountId == null) return null;
  try {
    return await shippoCarrierService.resolveCarrierCodeFromAccount(result.providerCarrierAccountId, credentials);
  } catch (err) {
    console.warn('[SHIPPO_CARRIER_ACCOUNT_RESOLUTION_FAILED]', {
      shopId: ctx.shopId, lasyncroOrderId: ctx.lasyncroOrderId, providerCarrierAccountId: result.providerCarrierAccountId,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

async function insertTrackingRow(
  trx: Knex.Transaction,
  p: { shopId: number; lasyncroOrderId: string; pickBatchId: string | null; result: GenerateLabelResult; providerCarrierCode: string | null },
): Promise<string> {
  const [row] = await trx('order_shipment_tracking')
    .insert({
      shop_id:                  p.shopId,
      lasyncro_order_id:        p.lasyncroOrderId,
      pick_batch_id:            p.pickBatchId ?? null,
      carrier_code:             p.result.carrierCode,
      tracking_number:          p.result.trackingNumber,
      tracking_url:             p.result.trackingUrl,
      label_url:                p.result.labelUrl,
      label_pdf:                p.result.labelPdf ?? null,
      shipping_cost_excl_vat:   p.result.shippingCostExclVat ?? null,
      shipping_cost_currency:   p.result.shippingCostCurrency ?? null,
      carrier_zone:             p.result.carrierZone ?? null,
      provider_carrier_account_id: p.result.providerCarrierAccountId ?? null,
      provider_carrier_code:    p.providerCarrierCode,
    })
    .returning('id');
  console.info('[CARRIER_LABEL_PERSISTED]', {
    lasyncroOrderId: p.lasyncroOrderId, shopId: p.shopId, carrierCode: p.result.carrierCode,
    trackingNumber: p.result.trackingNumber, shipmentTrackingId: row.id,
  });
  return row.id;
}

/**
 * @deprecated Compatibility seam (purchase + persist inside the CALLER's transaction, no attempt record).
 * Endpoints use purchaseOrReconcileLabel; this remains only for existing direct callers/tests of the
 * #1114 metadata persistence path and must not be used for new purchase flows.
 */
export async function generateAndPersistLabel(
  trx: Knex.Transaction,
  input: GenerateAndPersistLabelInput
): Promise<GenerateAndPersistLabelResult> {
  assertLabelPurchaseEnabled(); // GUARD-027 backstop: before any context build or provider request
  const ctx = await buildPurchaseContext(trx, input);
  const result = await ctx.provider.generateLabel(ctx.labelInput, ctx.credentials);
  const providerCarrierCode = await resolveProviderCarrierCode(result, ctx.credentials, input);
  const shipmentTrackingId = await insertTrackingRow(trx, {
    shopId: input.shopId, lasyncroOrderId: input.lasyncroOrderId, pickBatchId: input.pickBatchId, result, providerCarrierCode,
  });
  return { ...result, shipmentTrackingId };
}

// ── purchase attempts (0236) ───────────────────────────────────────────────────

const OPEN_STATES = ['intent', 'calling', 'uncertain', 'manual_required', 'purchased'];
/** An intent/calling attempt older than this is treated as interrupted (crash) and reconciled. */
const callDeadlineMs = () => Number(process.env.LABEL_PURCHASE_CALL_DEADLINE_MS ?? 60_000);
/** How long a concurrent request waits for an in-flight attempt before answering 409 in-progress. */
const inProgressWaitMs = () => Number(process.env.LABEL_PURCHASE_IN_PROGRESS_WAIT_MS ?? 25_000);

export interface LabelPurchaseResponse { httpStatus: number; body: Record<string, unknown> }

const tenantTx = <T>(shopId: number, fn: (trx: Knex.Transaction) => Promise<T>) =>
  db.transaction(async (trx) => {
    await trx.raw(`SELECT set_config('app.current_tenant', ?, true)`, [String(shopId)]);
    return fn(trx);
  });
const lockOrder = (trx: Knex.Transaction, shopId: number, orderId: string) =>
  trx.raw('SELECT pg_advisory_xact_lock(hashtext(?), hashtext(?))', ['wms.carrier_label_purchase', `${shopId}:${orderId}`]);

const reuseBody = (row: Record<string, any>, extra: Record<string, unknown> = {}) => ({
  shipmentTrackingId: row.id, carrierCode: row.carrier_code, trackingNumber: row.tracking_number,
  trackingUrl: row.tracking_url, labelUrl: row.label_url, alreadyExists: true, ...extra,
});
const reconciliationRequired = (attempt: Record<string, any>, state: string, message: string): LabelPurchaseResponse => ({
  httpStatus: 409, body: { error: LABEL_RECONCILIATION_REQUIRED, attempt_id: attempt.id, state, message },
});
const redact = (detail: Record<string, unknown>) => JSON.stringify(detail ?? {}).slice(0, 4000);

/**
 * CORRECTION-005 (D4): compare-and-set state change. Each step only applies while the attempt is still in the
 * expected state, so a stale outcome (e.g. a late negative lookup) can never overwrite a newer one (a confirmed
 * purchase). Returns false when the attempt had already moved on; callers then answer from an authoritative reread.
 */
async function transitionAttempt(
  shopId: number, attemptId: string, from: string[], chain: string[], detail?: Record<string, unknown>,
): Promise<boolean> {
  return tenantTx(shopId, async (trx) => {
    let expected = from;
    for (const state of chain) {
      const n = await trx('carrier_label_purchase_attempts').where({ id: attemptId, shop_id: shopId }).whereIn('state', expected)
        .update({ state, ...(detail ? { outcome_detail: redact(detail) } : {}) });
      if (n === 0) return false;
      expected = [state];
    }
    return true;
  });
}

/** CORRECTION-005 (D4): answer from the attempt's CURRENT state after it moved on underneath this request. */
async function answerFromCurrent(shopId: number, attemptId: string): Promise<LabelPurchaseResponse> {
  return tenantTx(shopId, async (trx) => {
    const current = await trx('carrier_label_purchase_attempts').where({ id: attemptId, shop_id: shopId }).first();
    if (current?.state === 'purchased') {
      const row = await trx('order_shipment_tracking').where({ id: current.shipment_tracking_id, shop_id: shopId }).first();
      return { httpStatus: 200, body: reuseBody(row ?? {}) };
    }
    if (current?.state === 'manual_required') {
      return reconciliationRequired(current, 'manual_required',
        'This order has an unresolved label purchase. An owner or admin must reconcile it before another label can be bought.');
    }
    return reconciliationRequired(current ?? { id: attemptId }, current?.state ?? 'unknown',
      'The label purchase changed while this request ran. Check again — no new label is bought.');
  });
}

type PersistOutcome = { row: Record<string, any> } | { conflict: string };

/**
 * T2: record a label known to exist at the carrier, under the order lock, from an authoritative reread.
 * Already purchased → the recorded label is returned (never a second tracking row). An open attempt
 * (intent/calling/uncertain/manual_required) is recorded as purchased — a positively identified label always
 * closes the attempt and never re-opens purchasing. Terminal failed_definitive/voided rows are not rewritten.
 */
async function persistPurchased(
  attempt: { id: string; shop_id: number; lasyncro_order_id: string; pick_batch_id: string | null },
  result: GenerateLabelResult, providerCarrierCode: string | null, providerObjectId: string | null,
): Promise<PersistOutcome> {
  return tenantTx(attempt.shop_id, async (trx) => {
    await lockOrder(trx, attempt.shop_id, attempt.lasyncro_order_id);
    const current = await trx('carrier_label_purchase_attempts').where({ id: attempt.id, shop_id: attempt.shop_id }).forUpdate().first();
    if (current?.state === 'purchased') {
      return { row: await trx('order_shipment_tracking').where({ id: current.shipment_tracking_id, shop_id: attempt.shop_id }).first() };
    }
    if (!current || !['intent', 'calling', 'uncertain', 'manual_required'].includes(current.state)) {
      console.error('[CARRIER_LABEL_FOUND_FOR_CLOSED_ATTEMPT]', { shopId: attempt.shop_id, attemptId: attempt.id, state: current?.state ?? null });
      return { conflict: current?.state ?? 'missing' };
    }
    const id = await insertTrackingRow(trx, {
      shopId: attempt.shop_id, lasyncroOrderId: attempt.lasyncro_order_id, pickBatchId: attempt.pick_batch_id,
      result, providerCarrierCode,
    });
    await trx('carrier_label_purchase_attempts').where({ id: attempt.id, shop_id: attempt.shop_id, state: current.state })
      .update({ state: 'purchased', shipment_tracking_id: id,
        ...(providerObjectId && !current.provider_object_id ? { provider_object_id: providerObjectId } : {}) });
    return { row: await trx('order_shipment_tracking').where({ id, shop_id: attempt.shop_id }).first() };
  });
}

const closedAttempt = (attempt: Record<string, any>, state: string): LabelPurchaseResponse =>
  reconciliationRequired(attempt, state,
    'A label was found at the carrier for a purchase attempt that is already closed. An owner or admin must review it — no new label is bought.');

async function readCredentials(shopId: number, carrierCode: string): Promise<CarrierCredentials> {
  return tenantTx(shopId, async (trx) => {
    const c = await resolveCarrierCredentials(trx, shopId, carrierCode);
    return { publicKey: c.publicKey, privateKey: c.privateKey, apiToken: c.apiToken };
  });
}

/** Lookup-only reconciliation of an open attempt. Never purchases. State changes are compare-and-set (D4). */
async function reconcileAttempt(attempt: Record<string, any>): Promise<LabelPurchaseResponse> {
  const shopId = attempt.shop_id as number;
  if (attempt.state === 'intent' || attempt.state === 'calling') {
    const moved = await transitionAttempt(shopId, attempt.id, [attempt.state], ['uncertain'], { ...(attempt.outcome_detail ?? {}), interrupted: true });
    if (!moved) return answerFromCurrent(shopId, attempt.id);
    attempt = { ...attempt, state: 'uncertain' };
  }
  const reconciler = RECONCILERS[attempt.provider_api];
  if (!reconciler?.reconcileLabel) {
    const moved = await transitionAttempt(shopId, attempt.id, ['uncertain'], ['manual_required'], { reason: 'no_reconciler', providerApi: attempt.provider_api });
    if (!moved) return answerFromCurrent(shopId, attempt.id);
    return reconciliationRequired(attempt, 'manual_required', 'The carrier outcome cannot be looked up. An owner or admin must reconcile this label.');
  }
  let lookup;
  try {
    const credentials = await readCredentials(shopId, attempt.carrier_code);
    lookup = await reconciler.reconcileLabel({
      purchaseReference: attempt.id, providerRateId: attempt.provider_rate_id ?? null,
      providerObjectId: attempt.provider_object_id ?? null, attemptCreatedAt: new Date(attempt.created_at),
    }, credentials);
  } catch (err) {
    console.warn('[CARRIER_LABEL_RECONCILE_LOOKUP_FAILED]', { shopId, attemptId: attempt.id, error: err instanceof Error ? err.message : String(err) });
    return reconciliationRequired(attempt, 'uncertain', 'The carrier outcome is still unknown; the lookup failed. Try again later — no new label is bought.');
  }
  if (lookup.status === 'found') {
    const credentials = await readCredentials(shopId, attempt.carrier_code).catch(() => null);
    const providerCarrierCode = credentials
      ? await resolveProviderCarrierCode(lookup.result, credentials, { shopId, lasyncroOrderId: attempt.lasyncro_order_id }) : null;
    try {
      const out = await persistPurchased(attempt as any, lookup.result, providerCarrierCode, lookup.providerObjectId);
      if ('conflict' in out) return closedAttempt(attempt, out.conflict);
      return { httpStatus: 200, body: reuseBody(out.row, { alreadyExists: false, reconciled: true }) };
    } catch (err) {
      console.error('[CARRIER_LABEL_RECONCILE_PERSIST_FAILED]', { shopId, attemptId: attempt.id, error: err instanceof Error ? err.message : String(err) });
      return reconciliationRequired(attempt, 'uncertain', 'The label was found at the carrier but could not be recorded yet. Try again — no new label is bought.');
    }
  }
  if (lookup.status === 'pending') {
    return reconciliationRequired(attempt, 'uncertain', 'The carrier is still processing this label. Check again shortly — no new label is bought.');
  }
  // A negative lookup only escalates an attempt that is STILL uncertain; it never overwrites a recorded purchase.
  const moved = await transitionAttempt(shopId, attempt.id, ['uncertain'], ['manual_required'], lookup.detail);
  if (!moved) return answerFromCurrent(shopId, attempt.id);
  return reconciliationRequired(attempt, 'manual_required',
    'The carrier lookup found no confirmed label for this purchase attempt. An owner or admin must reconcile it before another label can be bought.');
}

// ── shared label eligibility (SF-PACK-B2-1-SAFE-CUTOVER-009) ──────────────────────

/** Contract marker checked by scripts/ci/label-safety-guard.js before any migration or deploy. */
export const LABEL_SAFETY_CONTRACT = 'SF-PACK-B2-1-LABEL-SAFETY-009';
export const LABEL_SAFETY_CUTOVER_MISSING = 'LABEL_SAFETY_CUTOVER_MISSING';
export const LABEL_LEGACY_UNVERIFIED = 'LABEL_LEGACY_UNVERIFIED';
export const LABEL_PROVENANCE_UNKNOWN = 'LABEL_PROVENANCE_UNKNOWN';

export type LabelFixIn = 'carrier_settings' | 'order' | 'none';
export type LabelEligibility =
  | { status: 'not_found' }
  | { status: 'not_packed'; warehouseStatus: string | null }
  | { status: 'existing'; row: Record<string, any> }
  | { status: 'in_progress'; attempt: Record<string, any> }
  | { status: 'reconciliation_required'; attempt: Record<string, any> }
  | { status: 'blocked'; code: string; message: string; fixIn: LabelFixIn; httpStatus: number }
  | { status: 'eligible'; ctx: PurchaseContext };

const FIX_IN_BY_CODE: Record<string, LabelFixIn> = {
  LABEL_SENDER_ADDRESS_MISSING: 'carrier_settings', LABEL_CARRIER_CREDENTIALS_MISSING: 'carrier_settings',
  LABEL_CARRIER_NOT_CONFIGURED: 'carrier_settings', LABEL_RECIPIENT_PHONE_MISSING: 'order', LABEL_ADDRESS_INCOMPLETE: 'order',
};

/**
 * Legacy provenance (0237, controlled cutover). A NEW purchase requires positive evidence that no pre-safety
 * process could ever have bought a label for this order:
 *   - the cutover capture exists (absent → nothing is new; fail closed);
 *   - the order has an external identity first seen (server DEFAULT now()) at/after the cutover;
 *   - no quarantine row matches its lasyncro id, its (platform, external id) or its shop domain's identity
 *     (RLS limits rows to this tenant and its permanent Shopify domain).
 */
async function legacyProvenanceRefusal(trx: Knex.Transaction, shopId: number, orderId: string): Promise<LabelEligibility | null> {
  const blocked = (code: string, message: string): LabelEligibility => ({ status: 'blocked', code, message, fixIn: 'none', httpStatus: 409 });
  const present = await trx.raw(`SELECT to_regclass('public.carrier_label_safety_cutover') IS NOT NULL AS ok`);
  const cutover = present.rows[0]?.ok ? await trx('carrier_label_safety_cutover').where({ id: 1 }).first('captured_at') : null;
  if (!cutover?.captured_at) {
    return blocked(LABEL_SAFETY_CUTOVER_MISSING,
      'New label purchases are paused until the label-safety cutover is complete. Existing labels can still be reused.');
  }
  const identity = await trx('external_order_identity_map').where({ shop_id: shopId, lasyncro_order_id: orderId })
    .first('platform', 'external_order_id', 'created_at');
  if (!identity || new Date(identity.created_at).getTime() < new Date(cutover.captured_at).getTime()) {
    return blocked(LABEL_PROVENANCE_UNKNOWN,
      'This order\'s label history cannot be established, so no label can be bought for it here. Buy it in the carrier\'s own tool.');
  }
  const legacy = await trx('carrier_label_legacy_orders')
    .where((q) => q.where({ lasyncro_order_id: orderId })
      .orWhere({ platform: identity.platform, external_order_id: identity.external_order_id }))
    .first('id');
  if (legacy) {
    return blocked(LABEL_LEGACY_UNVERIFIED,
      'This order existed before the label-safety update and may already have a label at the carrier. No label can be bought for it here — check the carrier\'s own tool.');
  }
  return null;
}

/**
 * The single label-eligibility decision. `lock: true` (purchase route) takes the per-order advisory lock and is
 * the only authority for buying; `lock: false` (status read) is advisory and never purchases or calls a carrier.
 * Order: Pack gate → confirmed label reuse → open attempt → legacy provenance → address → carrier prerequisites.
 */
export async function evaluateLabelEligibility(
  trx: Knex.Transaction, shopId: number, orderId: string, opts: { lock: boolean; pickBatchId?: string | null },
): Promise<LabelEligibility> {
  const gate = opts.lock ? await acquireLabelPurchaseGate(trx, shopId, orderId) : await readLabelPurchaseGate(trx, shopId, orderId);
  const order = await trx('orders as o')
    .leftJoin('external_order_identity_map as eim', 'eim.lasyncro_order_id', 'o.lasyncro_order_id')
    .where({ 'o.lasyncro_order_id': orderId, 'o.shop_id': shopId })
    .select('eim.external_order_id', 'o.shipping_name', 'o.shipping_address1', 'o.shipping_address2', 'o.shipping_city',
      'o.shipping_province', 'o.shipping_zip', 'o.shipping_phone', 'o.shipping_country_code')
    .first();
  if (!order) return { status: 'not_found' };
  if (gate.kind === 'not_packed') return { status: 'not_packed', warehouseStatus: gate.warehouseStatus };
  if (gate.kind === 'existing') return { status: 'existing', row: gate.row };

  const open = await trx('carrier_label_purchase_attempts')
    .where({ shop_id: shopId, lasyncro_order_id: orderId }).whereIn('state', OPEN_STATES)
    .orderBy('created_at', 'desc').first();
  if (open) {
    if (open.state === 'purchased') {
      const row = await trx('order_shipment_tracking').where({ id: open.shipment_tracking_id, shop_id: shopId }).first();
      return { status: 'existing', row: row ?? {} };
    }
    if (open.state === 'manual_required') return { status: 'reconciliation_required', attempt: open };
    const startedAt = new Date(open.calling_started_at ?? open.created_at).getTime();
    if ((open.state === 'intent' || open.state === 'calling') && Date.now() - startedAt < callDeadlineMs()) {
      return { status: 'in_progress', attempt: open };
    }
    return { status: 'reconciliation_required', attempt: open };
  }

  // GUARD-027: a NEW purchase needs the deployment-level switch. Checked after label reuse and open-attempt handling
  // (both purchase-free) and before any attempt row, carrier context or provider request. Fail closed.
  if (!isLabelPurchaseEnabled()) {
    return { status: 'blocked', code: LABEL_PURCHASE_DISABLED, message: LABEL_PURCHASE_DISABLED_MESSAGE, fixIn: 'none', httpStatus: 422 };
  }

  const legacy = await legacyProvenanceRefusal(trx, shopId, orderId);
  if (legacy) return legacy;

  if (!order.shipping_name || !order.shipping_address1 || !order.shipping_city || !order.shipping_zip || !order.shipping_country_code) {
    return { status: 'blocked', code: 'LABEL_ADDRESS_INCOMPLETE', fixIn: 'order', httpStatus: 422,
      message: 'The order shipping address is incomplete (name, street, city, postal code and country are required). Fix it on the order before buying a label.' };
  }
  let ctx: PurchaseContext;
  try {
    ctx = await buildPurchaseContext(trx, {
      shopId, lasyncroOrderId: orderId, pickBatchId: opts.pickBatchId ?? null, orderNumber: String(order.external_order_id ?? orderId),
      recipientName: order.shipping_name, recipientPhone: order.shipping_phone ?? null, address1: order.shipping_address1,
      address2: order.shipping_address2 ?? null, city: order.shipping_city, recipientState: order.shipping_province ?? null,
      postalCode: order.shipping_zip, countryCode: order.shipping_country_code,
    });
  } catch (err) {
    console.warn('[CARRIER_LABEL_NOT_CONFIGURED]', { shopId, orderId, error: err instanceof Error ? err.message : String(err) });
    return { status: 'blocked', code: 'LABEL_CARRIER_NOT_CONFIGURED', fixIn: 'carrier_settings', httpStatus: 422,
      message: 'No active carrier is configured for this shop. Set one up in Settings → Carriers before buying labels.' };
  }
  const refusal = ctx.provider.preflight?.(ctx.labelInput, ctx.credentials) ?? null;
  if (refusal) return { status: 'blocked', code: refusal.code, message: refusal.message, fixIn: FIX_IN_BY_CODE[refusal.code] ?? 'none', httpStatus: 422 };
  return { status: 'eligible', ctx };
}

/** Serializable status for the UI (no credentials, no purchase context). */
export function labelStatusSummary(e: LabelEligibility): Record<string, unknown> {
  switch (e.status) {
    case 'existing': return { status: 'existing', tracking_number: e.row.tracking_number ?? null,
      tracking_url: e.row.tracking_url ?? null, label_url: e.row.label_url ?? null, carrier_code: e.row.carrier_code ?? null };
    case 'not_packed': return { status: 'not_packed', warehouse_status: e.warehouseStatus };
    case 'in_progress': return { status: 'in_progress', attempt_id: e.attempt.id, attempt_state: e.attempt.state };
    case 'reconciliation_required': return { status: 'reconciliation_required', attempt_id: e.attempt.id,
      attempt_state: e.attempt.state, lookup_allowed: e.attempt.state !== 'manual_required' };
    case 'blocked': return { status: 'blocked', code: e.code, message: e.message, fix_in: e.fixIn };
    case 'eligible': return { status: 'eligible' };
    case 'not_found': return { status: 'not_found' };
  }
}

/**
 * Purchase-free reconciliation (POST …/label-purchase/reconcile). Carrier LOOKUPS only, via reconcileAttempt;
 * it may persist a positively identified label (purchased) or escalate to manual_required, both compare-and-set.
 * It has no path to executePurchase: no open uncertain/interrupted attempt → it answers with the current status.
 */
export async function reconcileLabelPurchaseOnly(shopId: number, orderId: string): Promise<LabelPurchaseResponse> {
  const read = await tenantTx(shopId, async (trx) => {
    const e = await evaluateLabelEligibility(trx, shopId, orderId, { lock: false });
    return e;
  });
  if (read.status === 'not_found') return { httpStatus: 404, body: { error: 'Order not found' } };
  if (read.status === 'reconciliation_required' && read.attempt.state !== 'manual_required') {
    return reconcileAttempt(read.attempt);
  }
  if (read.status === 'existing') return { httpStatus: 200, body: reuseBody(read.row) };
  return { httpStatus: 409, body: { error: 'LABEL_NOTHING_TO_RECONCILE', label: labelStatusSummary(read),
    message: 'There is no unconfirmed label purchase to check for this order. No label was bought.' } };
}

/**
 * Single entry point for both label routes. Never buys a second label for an order: an open attempt is
 * waited for (in flight) or reconciled by lookup (uncertain / interrupted); manual_required blocks.
 */
export async function purchaseOrReconcileLabel(p: {
  shopId: number; orderId: string; userId: number; pickBatchId: string | null;
  /** D5: how long to wait for an in-flight attempt. Bulk passes 0 (answer 409 in-progress immediately). */
  waitMs?: number;
}): Promise<LabelPurchaseResponse> {
  const { shopId, orderId } = p;
  const waitUntil = Date.now() + Math.max(0, p.waitMs ?? inProgressWaitMs());
  for (;;) {
    type Step =
      | { done: LabelPurchaseResponse }
      | { wait: Record<string, any> }
      | { reconcile: Record<string, any> }
      | { purchase: { attempt: Record<string, any>; ctx: PurchaseContext } };
    const step: Step = await tenantTx(shopId, async (trx): Promise<Step> => {
      // Authoritative: the shared eligibility check, re-run under the order lock on every purchase request.
      const e = await evaluateLabelEligibility(trx, shopId, orderId, { lock: true, pickBatchId: p.pickBatchId });
      switch (e.status) {
        case 'not_found': return { done: { httpStatus: 404, body: { error: 'Order not found' } } };
        case 'not_packed': return { done: { httpStatus: 409, body: {
          error: LABEL_ORDER_NOT_PACKED,
          message: 'Shipping labels can be purchased only after Pack has verified every item.',
          warehouse_status: e.warehouseStatus,
        } } };
        case 'existing': return { done: { httpStatus: 200, body: reuseBody(e.row) } };
        case 'in_progress': return { wait: e.attempt };
        case 'reconciliation_required':
          if (e.attempt.state === 'manual_required') {
            return { done: reconciliationRequired(e.attempt, 'manual_required',
              'This order has an unresolved label purchase. An owner or admin must reconcile it before another label can be bought.') };
          }
          return { reconcile: e.attempt };
        case 'blocked': return { done: { httpStatus: e.httpStatus, body: { error: e.code, message: e.message } } };
        case 'eligible': {
          const [attempt] = await trx('carrier_label_purchase_attempts').insert({
            shop_id: shopId, lasyncro_order_id: orderId, pick_batch_id: p.pickBatchId ?? null,
            carrier_code: e.ctx.carrierCode, provider_api: e.ctx.provider.providerApi, state: 'intent', created_by: p.userId,
          }).returning('*');
          const [calling] = await trx('carrier_label_purchase_attempts').where({ id: attempt.id, shop_id: shopId })
            .update({ state: 'calling', calling_started_at: trx.fn.now() }).returning('*');
          return { purchase: { attempt: calling, ctx: e.ctx } };
        }
      }
    });

    if ('done' in step) return step.done;
    if ('wait' in step) {
      if (Date.now() < waitUntil) { await new Promise((r) => setTimeout(r, 250)); continue; }
      return { httpStatus: 409, body: { error: LABEL_PURCHASE_IN_PROGRESS, attempt_id: step.wait.id, state: step.wait.state,
        message: 'A label purchase for this order is already in progress. Check again shortly — no second label is bought.' } };
    }
    if ('reconcile' in step) return reconcileAttempt(step.reconcile);
    return executePurchase(step.purchase.attempt, step.purchase.ctx);
  }
}

/** The external purchase, outside any DB transaction, then T2. */
async function executePurchase(attempt: Record<string, any>, ctx: PurchaseContext): Promise<LabelPurchaseResponse> {
  const shopId = attempt.shop_id as number;
  let result: GenerateLabelResult;
  // GUARD-027 backstop: re-checked immediately before the paid request. Nothing has been sent to the carrier,
  // so the attempt is definitively failed (no label can exist) and purchasing stays possible once enabled.
  if (!isLabelPurchaseEnabled()) {
    const err = new LabelPurchaseDisabledError();
    if (!(await transitionAttempt(shopId, attempt.id, ['calling'], ['failed_definitive'], { stage: 'guard', code: err.code, message: err.message }))) {
      return answerFromCurrent(shopId, attempt.id);
    }
    return { httpStatus: 422, body: { error: LABEL_PURCHASE_DISABLED, attempt_id: attempt.id, state: 'failed_definitive', message: err.message } };
  }
  try {
    result = await ctx.provider.generateLabel({
      ...ctx.labelInput,
      purchaseReference: attempt.id,
      onBeforePurchase: async ({ providerRateId }) => {
        await tenantTx(shopId, (trx) => trx('carrier_label_purchase_attempts').where({ id: attempt.id, shop_id: shopId })
          .update({ provider_rate_id: providerRateId }));
      },
    }, ctx.credentials);
  } catch (err) {
    const classified = err instanceof CarrierPurchaseError ? err : null;
    const detail = { message: err instanceof Error ? err.message : String(err), ...(classified?.detail ?? {}) };
    try {
      if (classified?.outcome === 'definitive') {
        if (!(await transitionAttempt(shopId, attempt.id, ['calling'], ['failed_definitive'], detail))) return answerFromCurrent(shopId, attempt.id);
        return { httpStatus: 502, body: { error: LABEL_PURCHASE_FAILED, attempt_id: attempt.id, state: 'failed_definitive', message: detail.message } };
      }
      const manual = classified?.detail?.manual === true;
      const moved = await transitionAttempt(shopId, attempt.id, ['calling'], manual ? ['uncertain', 'manual_required'] : ['uncertain'], detail);
      if (!moved) return answerFromCurrent(shopId, attempt.id);
      return reconciliationRequired(attempt, manual ? 'manual_required' : 'uncertain', manual
        ? 'The carrier created a shipment without a confirmed label. An owner or admin must reconcile it.'
        : 'The carrier outcome is unknown. It will be reconciled by lookup — no new label is bought.');
    } catch (stateErr) {
      // The attempt stays `calling`; after the deadline it is treated as interrupted and reconciled.
      console.error('[CARRIER_LABEL_ATTEMPT_STATE_WRITE_FAILED]', { shopId, attemptId: attempt.id, error: stateErr instanceof Error ? stateErr.message : String(stateErr) });
      return reconciliationRequired(attempt, 'calling', 'The carrier outcome could not be recorded. It will be reconciled — no new label is bought.');
    }
  }
  const providerCarrierCode = await resolveProviderCarrierCode(result, ctx.credentials, { shopId, lasyncroOrderId: attempt.lasyncro_order_id });
  try {
    const out = await persistPurchased(attempt as any, result, providerCarrierCode, null);
    if ('conflict' in out) return closedAttempt(attempt, out.conflict);
    // If a concurrent reconciliation already recorded this label, `out.row` is that same row — never a second one.
    return { httpStatus: 200, body: reuseBody(out.row, { alreadyExists: false }) };
  } catch (err) {
    console.error('[CARRIER_LABEL_PERSIST_AFTER_PURCHASE_FAILED]', { shopId, attemptId: attempt.id, error: err instanceof Error ? err.message : String(err) });
    try {
      if (!(await transitionAttempt(shopId, attempt.id, ['calling'], ['uncertain'], { stage: 'persist', message: err instanceof Error ? err.message : String(err) }))) {
        return answerFromCurrent(shopId, attempt.id);
      }
    } catch { /* stays calling → reconciled after the deadline */ }
    return reconciliationRequired(attempt, 'uncertain', 'The label was purchased but could not be recorded. It will be reconciled by lookup — no new label is bought.');
  }
}

// ── status and owner/admin resolution ─────────────────────────────────────────

export async function getLabelPurchaseStatus(shopId: number, orderId: string) {
  return tenantTx(shopId, async (trx) => {
    const attempts = await trx('carrier_label_purchase_attempts').where({ shop_id: shopId, lasyncro_order_id: orderId })
      .orderBy('created_at', 'desc')
      .select('id', 'state', 'carrier_code', 'provider_api', 'shipment_tracking_id', 'created_at', 'updated_at',
        'resolved_by', 'resolution_reason', 'resolved_at', 'resolution_evidence', 'voided_by', 'void_reason', 'void_evidence', 'voided_at');
    const label = labelStatusSummary(await evaluateLabelEligibility(trx, shopId, orderId, { lock: false }));
    return { lasyncro_order_id: orderId, attempts, label };
  });
}

export type LabelResolutionOutcome = 'purchased' | 'failed_definitive' | 'voided';
export const LABEL_RESOLUTION_UNVERIFIED = 'LABEL_RESOLUTION_UNVERIFIED';

/**
 * Owner/admin manual resolution (locked action wms:label:reconcile), audited in operator_audit_log.
 *
 * CORRECTION-005 (D3): only outcomes that re-open purchasing need carrier proof, and that proof is verified by the
 * provider adapter itself (read-only), never taken on the resolver's word:
 *   - purchased          (from manual_required): records the label found at the carrier; never re-opens purchasing.
 *   - failed_definitive  (from manual_required): needs `provider_no_label` evidence the adapter confirms.
 *   - voided             (from manual_required or purchased): needs `provider_refund` / `provider_cancellation`
 *                        evidence the adapter confirms.
 * Unsupported, unconfirmed or failed verification → 409 LABEL_RESOLUTION_UNVERIFIED; the attempt stays blocked.
 * A free-text reason or an unverified reference never authorizes a new purchase.
 */
export async function resolveLabelPurchaseAttempt(p: {
  shopId: number; orderId: string; attemptId: string; userId: number; outcome: LabelResolutionOutcome; reason: string;
  trackingNumber?: string | null; trackingUrl?: string | null; labelUrl?: string | null;
  evidence?: { type?: unknown; reference?: unknown } | null;
}): Promise<LabelPurchaseResponse> {
  const reason = typeof p.reason === 'string' ? p.reason.trim() : '';
  if (!['purchased', 'failed_definitive', 'voided'].includes(p.outcome) || reason.length < 3) {
    return { httpStatus: 400, body: { error: 'INVALID_RESOLUTION', message: 'outcome must be purchased, failed_definitive or voided, with a reason.' } };
  }
  if (p.outcome === 'purchased' && !p.trackingNumber && !p.labelUrl) {
    return { httpStatus: 400, body: { error: 'INVALID_RESOLUTION', message: 'A purchased resolution needs the tracking number or label URL found at the carrier.' } };
  }

  // Authoritative pre-read: state gate first (unchanged 409), then evidence, then provider verification outside any tx.
  const pre = await tenantTx(p.shopId, async (trx) => {
    const attempt = await trx('carrier_label_purchase_attempts')
      .where({ id: p.attemptId, shop_id: p.shopId, lasyncro_order_id: p.orderId }).first();
    const tracking = attempt?.shipment_tracking_id
      ? await trx('order_shipment_tracking').where({ id: attempt.shipment_tracking_id, shop_id: p.shopId }).first('tracking_number') : null;
    return { attempt, trackingNumber: (tracking?.tracking_number as string | null) ?? null };
  });
  const attempt = pre.attempt;
  if (!attempt) return { httpStatus: 404, body: { error: 'Label purchase attempt not found' } };
  const notResolvable = (state: string): LabelPurchaseResponse => ({ httpStatus: 409, body: { error: 'LABEL_ATTEMPT_NOT_RESOLVABLE', attempt_id: attempt.id, state,
    message: 'Only a manual_required attempt (or a purchased label being voided) can be resolved.' } });
  const allowed = attempt.state === 'manual_required' || (attempt.state === 'purchased' && p.outcome === 'voided');
  if (!allowed) return notResolvable(attempt.state);

  let evidenceRecord: Record<string, unknown>;
  if (p.outcome === 'purchased') {
    evidenceRecord = { type: 'carrier_label', tracking_number: p.trackingNumber ?? null, label_url: p.labelUrl ?? null };
  } else {
    const type = p.evidence?.type;
    const reference = typeof p.evidence?.reference === 'string' ? p.evidence.reference.trim() : '';
    const kinds: readonly string[] = p.outcome === 'failed_definitive' ? ['provider_no_label'] : ['provider_refund', 'provider_cancellation'];
    if (typeof type !== 'string' || !RESOLUTION_EVIDENCE_KINDS.includes(type as ResolutionEvidenceKind) || !kinds.includes(type)
        || reference.length < 3 || reference.length > 200) {
      return { httpStatus: 400, body: { error: 'RESOLUTION_EVIDENCE_REQUIRED', allowed_evidence: kinds,
        message: `A ${p.outcome} resolution needs carrier evidence: evidence.type one of ${kinds.join(', ')} and evidence.reference (the carrier's id for it). A reason alone never allows a new label purchase.` } };
    }
    const verifier = RECONCILERS[attempt.provider_api];
    let verified: ResolutionEvidenceResult;
    if (!verifier?.verifyResolutionEvidence) {
      verified = { status: 'unsupported', detail: { kind: type, providerApi: attempt.provider_api } };
    } else {
      try {
        const credentials = await readCredentials(p.shopId, attempt.carrier_code);
        verified = await verifier.verifyResolutionEvidence({
          kind: type as ResolutionEvidenceKind, reference, attemptId: attempt.id, providerRateId: attempt.provider_rate_id ?? null,
          providerObjectId: attempt.provider_object_id ?? null, trackingNumber: pre.trackingNumber,
        }, credentials);
      } catch (err) {
        console.warn('[CARRIER_LABEL_RESOLUTION_VERIFY_FAILED]', { shopId: p.shopId, attemptId: attempt.id, error: err instanceof Error ? err.message : String(err) });
        return { httpStatus: 409, body: { error: LABEL_RESOLUTION_UNVERIFIED, attempt_id: attempt.id, state: attempt.state,
          verification: { status: 'lookup_failed' },
          message: 'The carrier could not be asked to confirm this evidence. Try again later — the attempt stays blocked.' } };
      }
    }
    if (verified.status !== 'confirmed') {
      return { httpStatus: 409, body: { error: LABEL_RESOLUTION_UNVERIFIED, attempt_id: attempt.id, state: attempt.state,
        verification: { status: verified.status, detail: verified.detail },
        message: verified.status === 'unsupported'
          ? 'This carrier evidence cannot be verified automatically for this carrier yet. The attempt stays blocked; record the label if one exists.'
          : 'The carrier did not confirm this evidence for this purchase attempt. The attempt stays blocked.' } };
    }
    evidenceRecord = { type, reference, verified: { status: verified.status, detail: verified.detail } };
  }

  return tenantTx(p.shopId, async (trx) => {
    await lockOrder(trx, p.shopId, p.orderId);
    const current = await trx('carrier_label_purchase_attempts')
      .where({ id: p.attemptId, shop_id: p.shopId, lasyncro_order_id: p.orderId }).forUpdate().first();
    if (!current) return { httpStatus: 404, body: { error: 'Label purchase attempt not found' } };
    // The verified evidence was for the state read above; any concurrent change requires a fresh decision.
    if (current.state !== attempt.state) return notResolvable(current.state);
    let shipmentTrackingId: string | null = current.shipment_tracking_id ?? null;
    const evidenceJson = JSON.stringify(evidenceRecord);
    const update: Record<string, unknown> = { state: p.outcome };
    if (current.state === 'manual_required') {
      Object.assign(update, { resolved_by: p.userId, resolution_reason: reason, resolved_at: trx.fn.now(), resolution_evidence: evidenceJson });
    }
    if (p.outcome === 'voided') {
      Object.assign(update, { voided_by: p.userId, void_reason: reason, void_evidence: evidenceJson, voided_at: trx.fn.now() });
    }
    if (p.outcome === 'purchased') {
      shipmentTrackingId = await insertTrackingRow(trx, {
        shopId: p.shopId, lasyncroOrderId: p.orderId, pickBatchId: current.pick_batch_id,
        result: { carrierCode: current.carrier_code, trackingNumber: p.trackingNumber ?? null, trackingUrl: p.trackingUrl ?? null,
          labelUrl: p.labelUrl ?? null, labelPdf: null, shippingCostExclVat: null, shippingCostCurrency: null, carrierZone: null },
        providerCarrierCode: null,
      });
      update.shipment_tracking_id = shipmentTrackingId;
    }
    await trx('carrier_label_purchase_attempts').where({ id: current.id, shop_id: p.shopId, state: current.state }).update(update);
    // Fail closed: a resolution never commits without its audit row.
    await trx('operator_audit_log').insert({
      shop_id: p.shopId, operator_id: p.userId, action_type: 'label_purchase_resolution',
      entity_type: 'carrier_label_purchase_attempt', entity_id: current.id,
      metadata: JSON.stringify({ order_id: p.orderId, from_state: current.state, to_state: p.outcome, reason,
        shipment_tracking_id: shipmentTrackingId, tracking_number: p.trackingNumber ?? null, evidence: evidenceRecord }),
      occurred_at: trx.fn.now(),
    });
    return { httpStatus: 200, body: { attempt_id: current.id, from_state: current.state, state: p.outcome, shipment_tracking_id: shipmentTrackingId } };
  });
}

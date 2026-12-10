import type { Knex } from 'knex';
import { anchorPackOrders, enterPackBatchPhase } from './packOrderAnchor.service.js';
import { assertPackSessionWrite, PackSessionError, recordPackSessionActivity } from './packOrderSession.service.js';
import { chooseGenericReverificationTarget } from './packParcelReverification.js';

/**
 * SF-SHIP-OPERATIONS-S1-001 — parcel infrastructure (ship_operations_decision_contract.md §S1, rulings F1–F4).
 * ---------------------------------------------------------------------------------------------------------
 * Durable parcel identity per (shop, order, batch), independent of the Pack session generation, so resume
 * and takeover keep the exact active parcel.
 *
 *   allocateScanToParcel   called by confirmPackScan right after its single pack_scan_log insert, in the SAME
 *                          transaction, under the order anchor → batch lock → session fence prefix it already
 *                          holds. Package 1 opens implicitly. A rollback of the scan rolls the allocation back.
 *   openNextParcel         "New package": closes the nonempty open parcel and opens the next one atomically.
 *                          Idempotent per client_event_id. Refused unless the deployment switch is on, because
 *                          label purchase, dispatch and Shopify fulfillment are still order-level (S3/S5).
 *   finalizeOrderParcels   called by closeOrderPackIfComplete after the packing → packed transition (F1): the
 *                          open parcel's contents become final. This is LOGICAL closure only: it never records
 *                          physical sealing, label readiness or dispatch.
 *   readOrderParcels       additive resume/progress view (current verification epoch only).
 *   setOpenParcelPackaging S2 (D03A): record or clear the merchant packaging profile of the OPEN parcel only,
 *                          under the same lock prefix and session fence. Optional; never defaulted or inferred.
 *
 * Legacy (F2): an order that already has committed Pack evidence but no parcel finishes under the legacy
 * contract. No retrospective assignment and no backfill.
 *
 * No inventory, custody, metering, label, dispatch or Shopify effect is ever written here.
 */

export const PACK_MULTI_PARCEL_ENV = 'PACK_MULTI_PARCEL_ENABLED';

/**
 * Deployment switch, never a merchant setting. Only the exact string "true" enables multi-parcel Pack.
 * Read on every call. Leave OFF until parcel-aware label purchase and dispatch are certified.
 */
export function isMultiParcelEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[PACK_MULTI_PARCEL_ENV] === 'true';
}

export type PackParcelErrorCode =
  | 'PACK_MULTI_PARCEL_UNAVAILABLE'
  | 'PACK_PARCEL_EMPTY'
  | 'PACK_PARCEL_LEGACY_ORDER'
  | 'PACK_PARCEL_ORDER_NOT_OPEN'
  | 'PACK_PARCEL_STATE_INVALID'
  | 'PACK_PARCEL_EVENT_INVALID'
  | 'PACK_PARCEL_REVERIFICATION_AMBIGUOUS'
  | 'PACK_PARCEL_NOT_OPEN'
  | 'PACKAGING_PROFILE_UNAVAILABLE';

const PARCEL_MESSAGES: Record<PackParcelErrorCode, string> = {
  PACK_MULTI_PARCEL_UNAVAILABLE: 'Packing an order into more than one package is not available yet. Pack this order into one package.',
  PACK_PARCEL_EMPTY: 'Scan at least one item into the current package before starting a new one.',
  PACK_PARCEL_LEGACY_ORDER: 'This order was started before packages were tracked. Finish it as one package.',
  PACK_PARCEL_ORDER_NOT_OPEN: 'This order is no longer being packed.',
  PACK_PARCEL_STATE_INVALID: 'The package state of this order changed. Reopen the order and try again.',
  PACK_PARCEL_EVENT_INVALID: 'The request identifier is invalid.',
  PACK_PARCEL_REVERIFICATION_AMBIGUOUS: 'These items were already split across packages, so the package this scan belongs to cannot be '
    + 'confirmed. The scan was not recorded. Ask a manager to resolve this order in Problem Center.',
  PACK_PARCEL_NOT_OPEN: 'This package is already closed. Packaging can only be changed on the open package.',
  PACKAGING_PROFILE_UNAVAILABLE: 'This packaging is not available. Choose another or leave it unset.',
};

export class PackParcelError extends Error {
  readonly statusCode: number;
  constructor(readonly code: PackParcelErrorCode) {
    super(PARCEL_MESSAGES[code]);
    this.name = 'PackParcelError';
    this.statusCode = code === 'PACK_PARCEL_EVENT_INVALID' ? 400 : 409;
  }
}

export interface ParcelRef { id: string; sequence: number; status: string; closure_basis: string | null }

export interface ParcelReadiness {
  /** All parcels logically closed after automatic contents verification (F1). */
  contents_final: boolean;
  /** Never inferred from contents verification. S1 records no physical sealing evidence. */
  physical_closure_confirmed: false;
  /** Dispatch readiness is derived later (S2/S3/S5); S1 never reports a parcel ready. */
  dispatch_ready: false;
  blockers: string[];
}

export interface OrderParcelView {
  mode: 'parcel' | 'legacy';
  active_parcel: { id: string; sequence: number } | null;
  parcels: Array<ParcelRef & {
    /** S2: merchant packaging profile recorded on this parcel; null when none was chosen (never defaulted). */
    packaging_profile_id: string | null;
    lines: Array<{ lasyncro_line_item_id: string; quantity: number; exact_units: string[] }>;
  }>;
  readiness: ParcelReadiness | null;
  /** S2: deployment switch state, so the client offers "New package" only when the server would accept it. */
  multi_parcel_enabled: boolean;
}

interface Scope { shopId: number; batchId: string; orderId: string }

const PACKED_OR_LATER = ['packed', 'shipped', 'partially_shipped'];
const WRITABLE_BATCH_STATUSES = ['pick_complete', 'packing'];
const EVENT_ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

const toRef = (p: any): ParcelRef => ({
  id: p.id, sequence: Number(p.sequence), status: p.status, closure_basis: p.closure_basis ?? null,
});

/**
 * S3 C02 — packaging a new package starts with: the operator's explicit choice for Package 1 (made before its first
 * scan; null = "No packaging") when it is an active profile of this shop, else the shop's default profile, else none.
 * An unknown / inactive / foreign id never fails the scan: it falls back to the default.
 */
async function initialPackaging(trx: Knex.Transaction, shopId: number, chosen: unknown): Promise<string | null> {
  if (chosen === null) return null;
  if (typeof chosen === 'string' && /^[0-9a-f-]{36}$/i.test(chosen)) {
    const ok = await trx('packaging_profiles').where({ shop_id: shopId, id: chosen, active: true }).first('id');
    if (ok) return ok.id;
  }
  const def = await trx('packaging_profiles').where({ shop_id: shopId, active: true, is_default: true }).first('id');
  return def?.id ?? null;
}

async function lockOpenParcel(trx: Knex.Transaction, s: Scope) {
  return trx('pack_parcels')
    .where({ shop_id: s.shopId, lasyncro_order_id: s.orderId, pick_batch_id: s.batchId, status: 'open' })
    .forUpdate()
    .first('id', 'sequence', 'status', 'closure_basis');
}

async function hasParcels(trx: Knex.Transaction, s: Scope): Promise<boolean> {
  return !!(await trx('pack_parcels')
    .where({ shop_id: s.shopId, lasyncro_order_id: s.orderId, pick_batch_id: s.batchId })
    .first('id'));
}

async function committedScanExists(trx: Knex.Transaction, s: Scope, exceptScanId?: string): Promise<boolean> {
  return !!(await trx('pack_scan_log')
    .where({ shop_id: s.shopId, lasyncro_order_id: s.orderId, pick_batch_id: s.batchId, status: 'confirmed' })
    .modify((q) => { if (exceptScanId) q.whereNot('scan_id', exceptScanId); })
    .first('scan_id'));
}

/**
 * Allocate one just-inserted confirmed scan to a parcel. Caller: confirmPackScan, inside its transaction,
 * after the order anchor, the batch lock and the session fence. Returns null for a legacy order (F2).
 */
export async function allocateScanToParcel(
  trx: Knex.Transaction,
  input: Scope & {
    sessionId: string; userId: number; scanId: string; lineItemId: string;
    unitId: string | null; quantity: number; verificationEpoch: string | null; reverifiedUnit: boolean;
    firstPackagingProfileId?: unknown;
  }
): Promise<ParcelRef | null> {
  const scope: Scope = { shopId: input.shopId, batchId: input.batchId, orderId: input.orderId };
  let target: ParcelRef | null = null;

  // An exact unit re-verified under a new epoch is physically already in a parcel: it stays there.
  if (input.reverifiedUnit && input.unitId) {
    const prior = await trx('pack_parcel_contents as c')
      .join('pack_parcels as p', 'p.id', 'c.parcel_id')
      .where({
        'c.shop_id': input.shopId, 'c.pick_batch_id': input.batchId, 'c.lasyncro_order_id': input.orderId,
        'c.lasyncro_unit_id': input.unitId,
      })
      .orderBy('c.allocated_at', 'desc')
      .first('p.id', 'p.sequence', 'p.status', 'p.closure_basis');
    if (prior) target = toRef(prior);
  }

  // A generic count re-verified under a new epoch stays where earlier counts provably are, or fails closed.
  if (!target && !input.unitId) {
    const line = { shop_id: input.shopId, pick_batch_id: input.batchId, lasyncro_order_id: input.orderId,
      lasyncro_line_item_id: input.lineItemId };
    const prior = await trx('pack_parcel_contents').where(line).whereNull('lasyncro_unit_id')
      .whereRaw('verification_epoch::text IS DISTINCT FROM ?::text', [input.verificationEpoch])
      .select('verification_epoch', 'parcel_id', 'quantity');
    if (prior.length > 0) {
      const current = await trx('pack_parcel_contents').where(line).whereNull('lasyncro_unit_id')
        .whereRaw('verification_epoch::text IS NOT DISTINCT FROM ?::text', [input.verificationEpoch])
        .sum<{ q: string | null }[]>('quantity as q');
      const decision = chooseGenericReverificationTarget({
        prior: prior.map((p: any) => ({ epoch: p.verification_epoch ?? null, parcelId: p.parcel_id, quantity: Number(p.quantity) })),
        currentQuantity: Number(current[0]?.q ?? 0),
        scanQuantity: input.quantity,
      });
      if (decision.kind === 'ambiguous') throw new PackParcelError('PACK_PARCEL_REVERIFICATION_AMBIGUOUS');
      if (decision.kind === 'parcel') {
        const held = await trx('pack_parcels').where({ id: decision.parcelId, shop_id: input.shopId })
          .first('id', 'sequence', 'status', 'closure_basis');
        if (!held) throw new PackParcelError('PACK_PARCEL_STATE_INVALID');
        target = toRef(held);
      }
    }
  }

  if (!target) {
    const open = await lockOpenParcel(trx, scope);
    if (open) {
      target = toRef(open);
    } else if (await hasParcels(trx, scope)) {
      // Parcels exist but none is open: only possible after completion, which refuses further scans.
      throw new PackParcelError('PACK_PARCEL_STATE_INVALID');
    } else if (await committedScanExists(trx, scope, input.scanId)) {
      return null; // F2: in-progress legacy order — no retrospective parcel history.
    } else {
      const [created] = await trx('pack_parcels').insert({
        shop_id: input.shopId, pick_batch_id: input.batchId, lasyncro_order_id: input.orderId,
        sequence: 1, opened_session_id: input.sessionId, opened_by: input.userId,
        packaging_profile_id: await initialPackaging(trx, input.shopId, input.firstPackagingProfileId),
      }).returning(['id', 'sequence', 'status', 'closure_basis']);
      target = toRef(created);
    }
  }

  await trx('pack_parcel_contents').insert({
    scan_id: input.scanId,
    shop_id: input.shopId,
    parcel_id: target.id,
    pick_batch_id: input.batchId,
    lasyncro_order_id: input.orderId,
    lasyncro_line_item_id: input.lineItemId,
    lasyncro_unit_id: input.unitId,
    quantity: input.quantity,
    verification_epoch: input.verificationEpoch,
    allocated_by: input.userId,
  });
  return target;
}

/**
 * F1 — automatic logical closure at contents completion. Called once, inside closeOrderPackIfComplete,
 * after the packing → packed transition; rolls back with it. An open parcel that received nothing is
 * discarded rather than presented as a package.
 */
export async function finalizeOrderParcels(trx: Knex.Transaction, scope: Scope): Promise<void> {
  const open = await lockOpenParcel(trx, scope);
  if (!open) return;
  const used = await trx('pack_parcel_contents').where({ shop_id: scope.shopId, parcel_id: open.id }).first('scan_id');
  await trx('pack_parcels').where({ id: open.id, shop_id: scope.shopId, status: 'open' }).update(used
    ? { status: 'closed', closure_basis: 'contents_verified', closed_at: trx.fn.now() }
    : { status: 'discarded', closure_basis: 'empty_at_completion', closed_at: trx.fn.now() });
}

export function evaluateParcelReadiness(view: Pick<OrderParcelView, 'mode' | 'parcels'>, orderPacked: boolean): ParcelReadiness | null {
  if (view.mode === 'legacy') return null;
  const contentsFinal = orderPacked && view.parcels.length > 0 && view.parcels.every((p) => p.status !== 'open');
  return {
    contents_final: contentsFinal,
    physical_closure_confirmed: false,
    dispatch_ready: false,
    blockers: [...(contentsFinal ? [] : ['contents_incomplete']), 'physical_closure_unconfirmed'],
  };
}

/** Read-only parcel view of one order in one batch (current verification epoch). */
export async function readOrderParcels(trx: Knex.Transaction, scope: Scope): Promise<OrderParcelView> {
  const rows = await trx('pack_parcels')
    .where({ shop_id: scope.shopId, lasyncro_order_id: scope.orderId, pick_batch_id: scope.batchId })
    .orderBy('sequence', 'asc')
    .select('id', 'sequence', 'status', 'closure_basis', 'packaging_profile_id');
  const ows = await trx('order_warehouse_status as ows')
    .where({ 'ows.lasyncro_order_id': scope.orderId })
    .first('ows.status', trx.raw("to_jsonb(ows)->>'pack_verification_epoch' AS epoch"));
  const orderPacked = !!ows && PACKED_OR_LATER.includes(ows.status);
  if (rows.length === 0 && await committedScanExists(trx, scope)) {
    return { mode: 'legacy', active_parcel: null, parcels: [], readiness: null, multi_parcel_enabled: isMultiParcelEnabled() };
  }
  const contents = rows.length === 0 ? [] : await trx('pack_parcel_contents')
    .where({ shop_id: scope.shopId, lasyncro_order_id: scope.orderId, pick_batch_id: scope.batchId })
    .whereRaw('verification_epoch::text IS NOT DISTINCT FROM ?::text', [ows?.epoch ?? null])
    .orderBy('allocated_at', 'asc')
    .select('parcel_id', 'lasyncro_line_item_id', 'lasyncro_unit_id', 'quantity');
  const parcels = rows.map((p: any) => {
    const lines = new Map<string, { lasyncro_line_item_id: string; quantity: number; exact_units: string[] }>();
    for (const c of contents.filter((x: any) => x.parcel_id === p.id)) {
      const line = lines.get(c.lasyncro_line_item_id)
        ?? { lasyncro_line_item_id: c.lasyncro_line_item_id, quantity: 0, exact_units: [] as string[] };
      line.quantity += Number(c.quantity);
      if (c.lasyncro_unit_id) line.exact_units.push(c.lasyncro_unit_id);
      lines.set(c.lasyncro_line_item_id, line);
    }
    return { ...toRef(p), packaging_profile_id: p.packaging_profile_id ?? null, lines: [...lines.values()].sort((a, b) => a.lasyncro_line_item_id.localeCompare(b.lasyncro_line_item_id)) };
  });
  const open = parcels.find((p) => p.status === 'open');
  const view: OrderParcelView = {
    mode: 'parcel',
    active_parcel: open ? { id: open.id, sequence: open.sequence } : null,
    parcels,
    readiness: null,
    multi_parcel_enabled: isMultiParcelEnabled(),
  };
  view.readiness = evaluateParcelReadiness(view, orderPacked);
  return view;
}

/**
 * "New package" — close the nonempty open parcel and open the next, atomically.
 * Lock order (PLO-1/PLO-2): order anchor → pick_batches → session fence → parcel rows.
 */
export async function openNextParcel(
  trx: Knex.Transaction,
  input: Scope & { userId: number; sessionId: unknown; clientEventId?: unknown }
): Promise<{ active_parcel: ParcelRef; closed_parcel: ParcelRef | null; idempotent: boolean; parcels: OrderParcelView }> {
  if (!isMultiParcelEnabled()) throw new PackParcelError('PACK_MULTI_PARCEL_UNAVAILABLE');
  const eventId = input.clientEventId;
  if (eventId !== undefined && eventId !== null && (typeof eventId !== 'string' || !EVENT_ID_RE.test(eventId))) {
    throw new PackParcelError('PACK_PARCEL_EVENT_INVALID');
  }
  const scope: Scope = { shopId: input.shopId, batchId: input.batchId, orderId: input.orderId };

  if (!(await anchorPackOrders(trx, input.shopId, [input.orderId]))) throw new PackSessionError('PACK_ORDER_NOT_IN_BATCH');
  enterPackBatchPhase(trx);
  const batch = await trx('pick_batches').where({ pick_batch_id: input.batchId, shop_id: input.shopId })
    .forUpdate().first('status');
  if (!batch) throw new PackSessionError('PACK_ORDER_NOT_IN_BATCH');
  const session = await assertPackSessionWrite(trx, {
    shopId: input.shopId, batchId: input.batchId, orderId: input.orderId, userId: input.userId, sessionId: input.sessionId,
  });

  if (typeof eventId === 'string') {
    const replay = await trx('pack_parcels')
      .where({ shop_id: input.shopId, lasyncro_order_id: input.orderId, pick_batch_id: input.batchId, open_event_id: eventId })
      .first('id', 'sequence', 'status', 'closure_basis');
    if (replay) {
      const closed = await trx('pack_parcels')
        .where({ shop_id: input.shopId, lasyncro_order_id: input.orderId, pick_batch_id: input.batchId, sequence: Number(replay.sequence) - 1 })
        .first('id', 'sequence', 'status', 'closure_basis');
      return { active_parcel: toRef(replay), closed_parcel: closed ? toRef(closed) : null, idempotent: true, parcels: await readOrderParcels(trx, scope) };
    }
  }

  if (!WRITABLE_BATCH_STATUSES.includes(batch.status)) throw new PackParcelError('PACK_PARCEL_ORDER_NOT_OPEN');
  const ows = await trx('order_warehouse_status').where({ lasyncro_order_id: input.orderId }).first('status');
  if (!ows || PACKED_OR_LATER.includes(ows.status)) throw new PackParcelError('PACK_PARCEL_ORDER_NOT_OPEN');

  const open = await lockOpenParcel(trx, scope);
  if (!open) {
    if (await hasParcels(trx, scope)) throw new PackParcelError('PACK_PARCEL_STATE_INVALID');
    if (await committedScanExists(trx, scope)) throw new PackParcelError('PACK_PARCEL_LEGACY_ORDER');
    throw new PackParcelError('PACK_PARCEL_EMPTY'); // implicit Package 1 has no contents yet
  }
  const used = await trx('pack_parcel_contents').where({ shop_id: input.shopId, parcel_id: open.id }).first('scan_id');
  if (!used) throw new PackParcelError('PACK_PARCEL_EMPTY');

  const [closed] = await trx('pack_parcels').where({ id: open.id, shop_id: input.shopId, status: 'open' })
    .update({ status: 'closed', closure_basis: 'next_parcel', closed_by: input.userId, closed_at: trx.fn.now() })
    .returning(['id', 'sequence', 'status', 'closure_basis']);
  const [next] = await trx('pack_parcels').insert({
    shop_id: input.shopId, pick_batch_id: input.batchId, lasyncro_order_id: input.orderId,
    sequence: Number(open.sequence) + 1, opened_session_id: session.id, opened_by: input.userId,
    packaging_profile_id: await initialPackaging(trx, input.shopId, undefined),
    open_event_id: typeof eventId === 'string' ? eventId : null,
  }).returning(['id', 'sequence', 'status', 'closure_basis']);

  // Fail-closed provenance in the same transaction.
  await trx('operator_audit_log').insert({
    shop_id: input.shopId, operator_id: input.userId, action_type: 'pack_parcel_next',
    entity_type: 'pack_parcel', entity_id: next.id,
    metadata: JSON.stringify({
      lasyncro_order_id: input.orderId, pick_batch_id: input.batchId, pack_session_id: session.id,
      closed_parcel_id: closed.id, closed_sequence: Number(closed.sequence), opened_sequence: Number(next.sequence),
      client_event_id: typeof eventId === 'string' ? eventId : null,
    }),
    occurred_at: trx.fn.now(),
  });
  await recordPackSessionActivity(trx, { shopId: input.shopId, sessionId: session.id });
  return { active_parcel: toRef(next), closed_parcel: toRef(closed), idempotent: false, parcels: await readOrderParcels(trx, scope) };
}

/**
 * S2 (D03A) — record or clear the merchant packaging profile of the OPEN parcel.
 * Same lock prefix and session fence as openNextParcel (PLO-1/PLO-2). A closed or discarded parcel is never
 * changed (the 0254 trigger also refuses it). Not gated by the multi-parcel switch: a single package may carry
 * its packaging too. Nothing is inferred: null clears the choice.
 */
export async function setOpenParcelPackaging(
  trx: Knex.Transaction,
  input: Scope & { userId: number; sessionId: unknown; parcelId: unknown; profileId: unknown }
): Promise<{ parcel_id: string; packaging_profile_id: string | null; parcels: OrderParcelView }> {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (typeof input.parcelId !== 'string' || !uuid.test(input.parcelId)) throw new PackParcelError('PACK_PARCEL_EVENT_INVALID');
  if (input.profileId !== null && (typeof input.profileId !== 'string' || !uuid.test(input.profileId))) {
    throw new PackParcelError('PACK_PARCEL_EVENT_INVALID');
  }
  const scope: Scope = { shopId: input.shopId, batchId: input.batchId, orderId: input.orderId };

  if (!(await anchorPackOrders(trx, input.shopId, [input.orderId]))) throw new PackSessionError('PACK_ORDER_NOT_IN_BATCH');
  enterPackBatchPhase(trx);
  const batch = await trx('pick_batches').where({ pick_batch_id: input.batchId, shop_id: input.shopId })
    .forUpdate().first('status');
  if (!batch) throw new PackSessionError('PACK_ORDER_NOT_IN_BATCH');
  const session = await assertPackSessionWrite(trx, {
    shopId: input.shopId, batchId: input.batchId, orderId: input.orderId, userId: input.userId, sessionId: input.sessionId,
  });
  if (!WRITABLE_BATCH_STATUSES.includes(batch.status)) throw new PackParcelError('PACK_PARCEL_ORDER_NOT_OPEN');

  const open = await lockOpenParcel(trx, scope);
  if (!open || open.id !== input.parcelId) throw new PackParcelError('PACK_PARCEL_NOT_OPEN');
  if (typeof input.profileId === 'string') {
    const profile = await trx('packaging_profiles')
      .where({ id: input.profileId, shop_id: input.shopId, active: true }).first('id');
    if (!profile) throw new PackParcelError('PACKAGING_PROFILE_UNAVAILABLE');
  }
  await trx('pack_parcels').where({ id: open.id, shop_id: input.shopId, status: 'open' })
    .update({ packaging_profile_id: input.profileId });
  await trx('operator_audit_log').insert({
    shop_id: input.shopId, operator_id: input.userId, action_type: 'pack_parcel_packaging',
    entity_type: 'pack_parcel', entity_id: open.id,
    metadata: JSON.stringify({
      lasyncro_order_id: input.orderId, pick_batch_id: input.batchId, pack_session_id: session.id,
      sequence: Number(open.sequence), packaging_profile_id: input.profileId,
    }),
    occurred_at: trx.fn.now(),
  });
  await recordPackSessionActivity(trx, { shopId: input.shopId, sessionId: session.id });
  return { parcel_id: open.id, packaging_profile_id: input.profileId as string | null, parcels: await readOrderParcels(trx, scope) };
}

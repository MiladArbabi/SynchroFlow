// apps/backend/src/services/wms/packOrderSession.service.ts
import type { Knex } from 'knex';
import { assertAssigneeHasSeat, assertMayStartWork, continuesOrders } from '../billing/workSeat.service.js';
import { anchorPackOrders, assertPackOrdersAnchored, enterPackBatchPhase } from './packOrderAnchor.service.js';
import { isActionAllowed } from '../permissions/permissionCache.service.js';
import { dispatchNotification } from '../notifications/notificationDispatch.service.js';
import { WMS_PUSH_DESTINATION } from '../notifications/notificationDestinations.js';
import { getOrderPackEligibility } from './packEligibility.service.js';
import { resolvePickRecoveryThresholdMinutes } from './pickAssignment.service.js';
import { readOrderReference } from '../orders/orderReference.js';

/**
 * SF-PACK-B2-1-ORDER-SESSION — order-scoped Pack sessions (decision contract r5 §L2.11).
 * --------------------------------------------------------------------------------------
 * Single owner of every Pack ownership transition and of the write fence that
 * every consequential Pack write must pass. Persistence: pack_order_sessions
 * (migration 0235), one row per session GENERATION of one order.
 *
 *   start / resume       atomic per-order acquisition (B2-S1, B2-S2, B2-S4); never a takeover
 *   takeover             expected-session fenced; idle threshold or a named authorization
 *                        on the current generation; new generation (B2-S3). There is NO
 *                        direct owner/admin bypass (C3 owner ruling on OD-4).
 *   authorize            owner/admin names ONE eligible operator (possibly themselves) who
 *                        may take over early; authorization alone never transfers (OD-2)
 *   custody ack          the new operator confirms physical custody (B2-S9, OD-5)
 *   release              the holder ends their own session; order stays packing (B2-S10)
 *   close                for closeOrderPackIfComplete, in ITS transaction (B2-S12)
 *   fence                assertPackSessionWrite — absent / foreign / superseded tokens and
 *                        pending custody fail closed with no side effect (B2-S11, OD-6)
 *   legacy conversion    a pre-r5 `packed_by` batch converts lazily on first touch (B2-S13)
 *
 * Ownership operations never write Pack evidence, inventory, units, lineage,
 * settlement or commercial usage. Start is the only operation that moves an
 * order's warehouse status (picked → packing, this order only).
 *
 * LOCK ORDER (shared with confirmPackScan / closeOrderPackIfComplete / B1):
 *   orders FOR UPDATE (sorted) → pick_batches → pack_order_sessions
 *     → order_warehouse_status → (B1: order_fulfillment_status read → shop advisory
 *     → shop_usage_metrics)
 * Session, scan and invoice-job inserts implicitly take orders FOR KEY SHARE
 * through foreign keys. Explicit anchors must precede the batch lock to match
 * Pick/cancellation. Nested callers reuse anchors; they never add late locks.
 * Fence callers must already hold the batch lock.
 *
 * Audit rows are written in the caller's transaction and fail closed (direct
 * insert, not the error-swallowing writeAuditLog). Notifications are returned
 * as intents and dispatched by the caller only after commit.
 *
 * Caller must hold a transaction with `app.current_tenant` set.
 */

export const PACK_SESSION_HELD_MESSAGE = 'Another operator is currently packing this order.';
export const PACK_ORDER_ALREADY_PACKED_MESSAGE = 'Order already packed.';

export type PackSessionErrorCode =
  | 'PACK_SESSION_REQUIRED'
  | 'PACK_SESSION_SUPERSEDED'
  | 'PACK_SESSION_HELD_BY_OTHER'
  | 'PACK_SESSION_NOT_IDLE'
  | 'PACK_CUSTODY_ACK_REQUIRED'
  | 'PACK_CUSTODY_ACK_NOT_REQUIRED'
  | 'PACK_ORDER_NOT_STARTABLE'
  | 'PACK_ORDER_ALREADY_PACKED'
  | 'PACK_ORDER_NOT_IN_BATCH'
  | 'PACK_BATCH_NOT_FOUND'
  | 'PACK_TAKEOVER_REASON_REQUIRED'
  | 'INVALID_PACK_ASSIGNEE'
  | 'PACK_ACTION_FORBIDDEN'
  | 'order_not_pack_authorized';

const STATUS_BY_CODE: Record<PackSessionErrorCode, number> = {
  PACK_SESSION_REQUIRED: 409,
  PACK_SESSION_SUPERSEDED: 409,
  PACK_SESSION_HELD_BY_OTHER: 409,
  PACK_SESSION_NOT_IDLE: 409,
  PACK_CUSTODY_ACK_REQUIRED: 409,
  PACK_CUSTODY_ACK_NOT_REQUIRED: 409,
  PACK_ORDER_NOT_STARTABLE: 409,
  PACK_ORDER_ALREADY_PACKED: 409,
  PACK_ORDER_NOT_IN_BATCH: 404,
  PACK_BATCH_NOT_FOUND: 404,
  PACK_TAKEOVER_REASON_REQUIRED: 400,
  INVALID_PACK_ASSIGNEE: 400,
  PACK_ACTION_FORBIDDEN: 403,
  order_not_pack_authorized: 409,
};

const DEFAULT_MESSAGE: Record<PackSessionErrorCode, string> = {
  PACK_SESSION_REQUIRED: 'Start or resume this order before packing it.',
  PACK_SESSION_SUPERSEDED: 'This Pack session is no longer current for this order.',
  PACK_SESSION_HELD_BY_OTHER: PACK_SESSION_HELD_MESSAGE,
  PACK_SESSION_NOT_IDLE: 'This order is still being packed and is not idle long enough to take over.',
  PACK_CUSTODY_ACK_REQUIRED: 'Confirm you have this order\'s items before continuing.',
  PACK_CUSTODY_ACK_NOT_REQUIRED: 'No custody confirmation is pending for this order.',
  PACK_ORDER_NOT_STARTABLE: 'This order cannot be packed in its current state.',
  PACK_ORDER_ALREADY_PACKED: PACK_ORDER_ALREADY_PACKED_MESSAGE,
  PACK_ORDER_NOT_IN_BATCH: 'This order is not part of this Pack batch.',
  PACK_BATCH_NOT_FOUND: 'Pack batch not found.',
  PACK_TAKEOVER_REASON_REQUIRED: 'A reason is required to authorize an early takeover.',
  INVALID_PACK_ASSIGNEE: 'INVALID_PACK_ASSIGNEE',
  PACK_ACTION_FORBIDDEN: 'You are not allowed to perform this Pack action.',
  order_not_pack_authorized:
    'This order has an unresolved fulfillment deficit and is not authorized for Pack. Resolve the pack decision in Problem Center.',
};

export class PackSessionError extends Error {
  readonly statusCode: number;
  constructor(
    readonly code: PackSessionErrorCode,
    message?: string,
    readonly details: Record<string, unknown> = {}
  ) {
    super(message ?? DEFAULT_MESSAGE[code]);
    this.name = 'PackSessionError';
    this.statusCode = STATUS_BY_CODE[code];
  }
}

export interface PackSession {
  id: string;
  shop_id: number;
  pick_batch_id: string;
  lasyncro_order_id: string;
  generation: number;
  operator_id: number;
  status: 'active' | 'closed' | 'superseded' | 'released';
  origin: 'start' | 'takeover' | 'legacy_conversion';
  predecessor_id: string | null;
  started_at: Date;
  last_activity_at: Date;
  ended_at: Date | null;
  end_reason: string | null;
  custody_ack_required: boolean;
  custody_acked_at: Date | null;
  takeover_authorized_operator_id: number | null;
  takeover_authorized_by: number | null;
  takeover_authorized_at: Date | null;
}
type LockedSession = PackSession & { idle_minutes: number };

/** The wire view of a session (no authorization internals beyond the named operator). */
export interface PackSessionView {
  id: string;
  generation: number;
  operator_id: number;
  status: PackSession['status'];
  origin: PackSession['origin'];
  custody_ack_required: boolean;
  pick_batch_id: string;
  lasyncro_order_id: string;
  takeover_authorized_operator_id: number | null;
}
export const toPackSessionView = (s: PackSession): PackSessionView => ({
  id: s.id,
  generation: Number(s.generation),
  operator_id: s.operator_id,
  status: s.status,
  origin: s.origin,
  custody_ack_required: s.custody_ack_required,
  pick_batch_id: s.pick_batch_id,
  lasyncro_order_id: s.lasyncro_order_id,
  takeover_authorized_operator_id: s.takeover_authorized_operator_id,
});

export interface PackSessionNotificationIntent {
  userId: number;
  title: string;
  body: string;
  batchId: string;
  orderId: string;
}

/** Post-commit only. Failures are logged, never thrown. */
export function dispatchPackSessionNotifications(shopId: number, intents: PackSessionNotificationIntent[]): void {
  for (const intent of intents) {
    void dispatchNotification({
      shopId,
      targetUserIds: [intent.userId],
      payload: { title: intent.title, body: intent.body, url: WMS_PUSH_DESTINATION.packBatch(intent.batchId), data: { batchId: intent.batchId, orderId: intent.orderId } },
    }).catch((err: unknown) =>
      console.error('[PACK_SESSION_NOTIFICATION_FAILED]', { shopId, orderId: intent.orderId, error: (err as Error)?.message }));
  }
}

const PACKED_OR_LATER = ['packed', 'shipped', 'partially_shipped'];
const STARTABLE_ORDER_STATUSES = ['picked', 'packing'];
const STARTABLE_BATCH_STATUSES = ['pick_complete', 'packing'];
const REASON_MIN_LENGTH = 3;
const short = (id: string) => id.slice(0, 8).toUpperCase();

// ── eligibility ─────────────────────────────────────────────────────────────

async function activeMemberRole(trx: Knex.Transaction, shopId: number, userId: unknown): Promise<string | null> {
  const id = Number(userId);
  if (userId == null || !Number.isInteger(id) || id <= 0) return null;
  const membership = await trx('shop_memberships')
    .where({ shop_id: shopId, user_id: id })
    .whereNull('revoked_at')
    .first('role');
  return membership?.role ?? null;
}

/** Active member of THIS shop whose role may scan Pack work. */
export async function assertPackOperatorEligible(
  trx: Knex.Transaction,
  shopId: number,
  userId: unknown,
  code: 'INVALID_PACK_ASSIGNEE' | 'PACK_ACTION_FORBIDDEN' = 'INVALID_PACK_ASSIGNEE'
): Promise<number> {
  const role = await activeMemberRole(trx, shopId, userId);
  if (!role || !(await isActionAllowed(shopId, 'wms:pack:scan', role))) throw new PackSessionError(code);
  return Number(userId);
}

/** Owner/admin Pack assignment authority (wms:pack:assign, LOCKED). */
async function hasPackAssignAuthority(trx: Knex.Transaction, shopId: number, userId: number): Promise<boolean> {
  const role = await activeMemberRole(trx, shopId, userId);
  return !!role && (await isActionAllowed(shopId, 'wms:pack:assign', role));
}

// ── locking ─────────────────────────────────────────────────────────────────

async function writeAudit(
  trx: Knex.Transaction,
  input: { shopId: number; operatorId: number | null; actionType: string; sessionId: string; metadata: Record<string, unknown> }
): Promise<void> {
  // Fail-closed: an ownership change never commits without its audit row.
  await trx('operator_audit_log').insert({
    shop_id: input.shopId,
    operator_id: input.operatorId,
    action_type: input.actionType,
    entity_type: 'pack_order_session',
    entity_id: input.sessionId,
    metadata: JSON.stringify(input.metadata),
    occurred_at: trx.fn.now(),
  });
}

async function lockActiveSession(
  trx: Knex.Transaction,
  shopId: number,
  orderId: string
): Promise<LockedSession | null> {
  const row = await trx('pack_order_sessions')
    .where({ shop_id: shopId, lasyncro_order_id: orderId, status: 'active' })
    .forUpdate()
    .first('*', trx.raw(`EXTRACT(EPOCH FROM (now() - last_activity_at)) / 60.0 AS idle_minutes`));
  if (!row) return null;
  return { ...row, generation: Number(row.generation), idle_minutes: Number(row.idle_minutes) };
}

async function latestSession(trx: Knex.Transaction, shopId: number, orderId: string): Promise<PackSession | null> {
  const row = await trx('pack_order_sessions')
    .where({ shop_id: shopId, lasyncro_order_id: orderId })
    .orderBy('generation', 'desc')
    .first('*');
  return row ? { ...row, generation: Number(row.generation) } : null;
}

type LockedBatch = {
  status: string;
  packed_by: number | null;
  pack_claimed_at: Date | null;
  pack_last_activity_at: Date | null;
};

/** Prepare the complete potential conversion scope before any batch lock. */
export async function preparePackOrderScope(
  trx: Knex.Transaction,
  input: { shopId: number; batchId: string; orderId?: string }
): Promise<void> {
  const batch = await trx('pick_batches').where({ shop_id: input.shopId, pick_batch_id: input.batchId })
    .first('status', 'packed_by');
  let ids = input.orderId ? [input.orderId] : [];
  if (batch?.status === 'packing' && batch.packed_by !== null) {
    const existing = await trx('pack_order_sessions')
      .where({ shop_id: input.shopId, pick_batch_id: input.batchId }).first('id');
    if (!existing) ids = ids.concat(await trx('pick_batch_orders')
      .where({ shop_id: input.shopId, pick_batch_id: input.batchId }).pluck('lasyncro_order_id'));
  }
  if (!(await anchorPackOrders(trx, input.shopId, ids))) throw new PackSessionError('PACK_ORDER_NOT_IN_BATCH');
}

/**
 * Canonical scope lock: order anchors, batch FOR UPDATE, membership, lazy legacy conversion,
 * then the order's active session FOR UPDATE. Under RLS another tenant's batch
 * is simply absent.
 */
async function lockOrderScope(
  trx: Knex.Transaction,
  input: { shopId: number; batchId: string; orderId: string; missingBatch: 'PACK_BATCH_NOT_FOUND' | 'PACK_ORDER_NOT_IN_BATCH' }
): Promise<{ batch: LockedBatch; active: LockedSession | null }> {
  const { shopId, batchId, orderId } = input;
  // Preserve the missing-batch answer before checking an unknown order.
  const visible = await trx('pick_batches').where({ pick_batch_id: batchId, shop_id: shopId }).first('pick_batch_id');
  if (!visible) throw new PackSessionError(input.missingBatch);
  await preparePackOrderScope(trx, input);
  enterPackBatchPhase(trx);
  const batch: LockedBatch | undefined = await trx('pick_batches')
    .where({ pick_batch_id: batchId, shop_id: shopId })
    .forUpdate()
    .first('status', 'packed_by', 'pack_claimed_at', 'pack_last_activity_at');
  if (!batch) throw new PackSessionError(input.missingBatch);

  const member = await trx('pick_batch_orders')
    .where({ pick_batch_id: batchId, shop_id: shopId, lasyncro_order_id: orderId })
    .first('lasyncro_order_id');
  if (!member) throw new PackSessionError('PACK_ORDER_NOT_IN_BATCH');

  await convertLegacyBatchIfNeeded(trx, shopId, batchId, batch);
  return { batch, active: await lockActiveSession(trx, shopId, orderId) };
}

/**
 * B2-S13 — a batch claimed under the pre-r5 contract (status `packing`,
 * packed_by set) with NO session rows yet: every member order that is still
 * picked/packing becomes an active generation-1 session of the existing
 * packer, with the batch's server-recorded activity. Runs under the batch
 * lock, once per batch, and never touches evidence, units or usage.
 */
async function convertLegacyBatchIfNeeded(
  trx: Knex.Transaction,
  shopId: number,
  batchId: string,
  batch: LockedBatch
): Promise<void> {
  if (batch.status !== 'packing' || batch.packed_by === null) return;
  const existing = await trx('pack_order_sessions').where({ shop_id: shopId, pick_batch_id: batchId }).first('id');
  if (existing) return;

  // Re-read ALL membership under the batch lock, including non-startable rows.
  // A newly added member must abort, never acquire a late anchor under the batch.
  const members: string[] = await trx('pick_batch_orders')
    .where({ shop_id: shopId, pick_batch_id: batchId }).pluck('lasyncro_order_id');
  assertPackOrdersAnchored(trx, shopId, members);
  const orders: string[] = await trx('pick_batch_orders as pbo')
    .join('order_warehouse_status as ows', 'ows.lasyncro_order_id', 'pbo.lasyncro_order_id')
    .where({ 'pbo.pick_batch_id': batchId, 'pbo.shop_id': shopId })
    .whereIn('ows.status', STARTABLE_ORDER_STATUSES)
    .whereNotExists(trx('order_fulfillment_status as ofs')
      .whereRaw('ofs.lasyncro_order_id = pbo.lasyncro_order_id').where('ofs.status', 'cancelled')
      .whereNotExists(trx('pack_scan_log as psl')
        .whereRaw('psl.lasyncro_order_id = pbo.lasyncro_order_id')
        .whereRaw('psl.shop_id = pbo.shop_id').where('psl.status', 'confirmed')))
    .orderBy('pbo.lasyncro_order_id', 'asc')
    .pluck('pbo.lasyncro_order_id');
  if (orders.length === 0) return;

  const activityAt = batch.pack_last_activity_at ?? batch.pack_claimed_at ?? null;
  const startedAt = batch.pack_claimed_at ?? activityAt ?? null;
  for (const orderId of orders) {
    const [row] = await trx('pack_order_sessions')
      .insert({
        shop_id: shopId,
        pick_batch_id: batchId,
        lasyncro_order_id: orderId,
        generation: 1,
        operator_id: batch.packed_by,
        status: 'active',
        origin: 'legacy_conversion',
        started_at: startedAt ?? trx.fn.now(),
        last_activity_at: activityAt ?? trx.fn.now(),
        custody_ack_required: false,
      })
      .returning(['id']);
    await writeAudit(trx, {
      shopId, operatorId: batch.packed_by, actionType: 'pack_session_legacy_conversion', sessionId: row.id,
      metadata: { lasyncro_order_id: orderId, pick_batch_id: batchId, packed_by: batch.packed_by, generation: 1 },
    });
  }
  console.info('[PACK_SESSION_LEGACY_CONVERTED]', { shopId, pick_batch_id: batchId, orders: orders.length });
}

/**
 * Standalone, idempotent B2-S13 conversion under the batch lock. IMPL-C routes
 * call it in its own committed transaction before an ownership operation, so a
 * refused start (which rolls back its own transaction) still leaves the legacy
 * batch converted. Returns false when the batch is not visible in this tenant.
 */
export async function convertLegacyPackBatch(
  trx: Knex.Transaction,
  input: { shopId: number; batchId: string }
): Promise<boolean> {
  await preparePackOrderScope(trx, input);
  enterPackBatchPhase(trx);
  const batch: LockedBatch | undefined = await trx('pick_batches')
    .where({ pick_batch_id: input.batchId, shop_id: input.shopId })
    .forUpdate()
    .first('status', 'packed_by', 'pack_claimed_at', 'pack_last_activity_at');
  if (!batch) return false;
  await convertLegacyBatchIfNeeded(trx, input.shopId, input.batchId, batch);
  return true;
}

async function heldByOther(
  trx: Knex.Transaction,
  shopId: number,
  batchId: string,
  active: LockedSession,
  userId: number
): Promise<PackSessionError> {
  const threshold = await resolvePickRecoveryThresholdMinutes(trx, shopId, batchId);
  const idle = Math.floor(active.idle_minutes);
  return new PackSessionError('PACK_SESSION_HELD_BY_OTHER', PACK_SESSION_HELD_MESSAGE, {
    holder_operator_id: active.operator_id,
    idle_minutes: idle,
    threshold_minutes: threshold,
    takeover_eligible: active.idle_minutes >= threshold || active.takeover_authorized_operator_id === userId,
  });
}

/**
 * SF-PACK-B2-1-DECISION-ACCESS-CORRECTION-001 — eligibility states that may hold
 * a DECISION-ONLY session. A Pick-deficit order awaiting (authorization_required)
 * or refused (held) an owner decision must be reachable through the order
 * session, because the decision request itself is session-fenced (B2-S11).
 * Opening is NOT Pack authorization: every Pack write keeps its eligibility gate
 * (assertOrderPackEligible, LSO closure, label gate), so a decision-only session
 * can raise a decision but cannot confirm, close, meter or label.
 */
const DECISION_ONLY_ELIGIBILITY = ['authorization_required', 'held'];

/**
 * Order lifecycle gate shared by start / takeover: packed answers "already packed".
 * Returns whether the order is Pack-workable now (`packable`) or may only be held
 * for decision handling (`packable: false`). Any other state is refused.
 */
async function assertOrderStartable(
  trx: Knex.Transaction,
  input: { shopId: number; batchId: string; orderId: string; batch: LockedBatch }
): Promise<{ packable: boolean }> {
  const ows = await trx('order_warehouse_status').where({ lasyncro_order_id: input.orderId }).first('status');
  if (ows && PACKED_OR_LATER.includes(ows.status)) throw new PackSessionError('PACK_ORDER_ALREADY_PACKED');
  const fulfillment = await trx('order_fulfillment_status').where({ lasyncro_order_id: input.orderId }).first('status');
  const firstPackScan = fulfillment?.status === 'cancelled'
    ? await trx('pack_scan_log').where({ shop_id: input.shopId, lasyncro_order_id: input.orderId, status: 'confirmed' }).first('scan_id')
    : null;
  if (!ows || !STARTABLE_ORDER_STATUSES.includes(ows.status) || (fulfillment?.status === 'cancelled' && !firstPackScan)
    || !STARTABLE_BATCH_STATUSES.includes(input.batch.status)) {
    throw new PackSessionError('PACK_ORDER_NOT_STARTABLE', undefined, {
      order_status: ows?.status ?? null, batch_status: input.batch.status, fulfillment_status: fulfillment?.status ?? null,
    });
  }
  const eligibility = await getOrderPackEligibility(trx, {
    shopId: input.shopId, pickBatchId: input.batchId, lasyncroOrderId: input.orderId,
  });
  if (eligibility?.packable) return { packable: true };
  if (eligibility && DECISION_ONLY_ELIGIBILITY.includes(eligibility.status)) return { packable: false };
  throw new PackSessionError('order_not_pack_authorized', undefined, { eligibility_status: eligibility?.status ?? 'not_in_batch' });
}

/**
 * The Pack-work side of a start: this order picked → packing, the batch
 * pick_complete → packing, and the order's WM-34 invoice print job. Runs only
 * for a Pack-workable order, under the caller's batch lock, and is idempotent
 * (conditional updates, insert-or-ignore), so a decision-only session that later
 * becomes workable gets exactly what a normal start would have written.
 */
interface PackWorkChanges { orderActivated: boolean; batchActivated: boolean; invoiceJobCreated: boolean }

async function beginOrderPackWork(
  trx: Knex.Transaction,
  input: { shopId: number; batchId: string; orderId: string; userId: number }
): Promise<PackWorkChanges> {
  const { shopId, batchId, orderId, userId } = input;
  const now = new Date();
  // This order only; siblings are never moved (B2-S1).
  const orderMoved = await trx('order_warehouse_status')
    .where({ lasyncro_order_id: orderId })
    .where('status', 'picked')
    .update({ status: 'packing', status_updated_at: now, updated_at: now });

  const batchMoved = await trx('pick_batches')
    .where({ pick_batch_id: batchId, shop_id: shopId, status: 'pick_complete' })
    .update({
      status: 'packing',
      packed_by: trx.raw('COALESCE(packed_by, ?)', [userId]),
      pack_claimed_at: trx.raw('COALESCE(pack_claimed_at, now())'),
      pack_last_activity_at: trx.fn.now(),
      updated_at: now,
    });

  // WM-34 invoice print job, now order-scoped (the batch claim used to create one per order).
  let invoiceJobCreated = false;
  const orderRow = await trx('orders').where({ lasyncro_order_id: orderId, shop_id: shopId }).first('wms_barcode');
  if (orderRow?.wms_barcode) {
    const inserted = await trx('barcode_print_jobs')
      .insert({
        shop_id: shopId, lasyncro_order_id: orderId, lasyncro_variant_id: null, quantity: 1,
        barcode_value: orderRow.wms_barcode, label_type: 'invoice', status: 'pending', created_by: userId,
      })
      .onConflict(trx.raw(`(shop_id, lasyncro_order_id) WHERE label_type = 'invoice'`))
      .ignore()
      .returning(['print_job_id']);
    invoiceJobCreated = Array.isArray(inserted) && inserted.length > 0;
  }
  return { orderActivated: orderMoved > 0, batchActivated: batchMoved > 0, invoiceJobCreated };
}

/**
 * Contract r7 DO-5 / DO-6 — Pack-work activation for an order whose session is
 * current and whose Pack write has passed every refusal check. Transaction-bound
 * (the caller's) and idempotent: an already active order changes nothing and
 * writes no audit; a real activation writes exactly one `pack_work_activated`
 * audit row. A later failure in the caller's transaction rolls it all back.
 * Never meters and never touches session generation or ownership.
 *
 * Caller MUST hold the pick_batches row lock and have passed the session fence
 * and the order's Pack eligibility gate (it is not an authorization check).
 */
export async function activateOrderPackWork(
  trx: Knex.Transaction,
  input: { shopId: number; batchId: string; orderId: string; userId: number; sessionId: string; trigger: 'pack_write' | 'resume' }
): Promise<PackWorkChanges> {
  const changes = await beginOrderPackWork(trx, input);
  if (changes.orderActivated || changes.batchActivated || changes.invoiceJobCreated) {
    await writeAudit(trx, {
      shopId: input.shopId, operatorId: input.userId, actionType: 'pack_work_activated', sessionId: input.sessionId,
      metadata: { lasyncro_order_id: input.orderId, pick_batch_id: input.batchId, trigger: input.trigger, ...changes },
    });
    console.info('[PACK_WORK_ACTIVATED]', { shopId: input.shopId, lasyncro_order_id: input.orderId, trigger: input.trigger, ...changes });
  }
  return changes;
}

// ── A. start / resume ───────────────────────────────────────────────────────

export interface StartPackOrderResult {
  session: PackSession;
  resumed: boolean;
  /**
   * DECISION-ACCESS-CORRECTION-001: true when the order is not Pack-authorized
   * (authorization_required / held). The session can raise a Pack decision;
   * every Pack write stays refused by its own eligibility gate.
   */
  decisionOnly: boolean;
  notifications: PackSessionNotificationIntent[];
}

export async function startPackOrderSession(
  trx: Knex.Transaction,
  input: { shopId: number; batchId: string; orderId: string; userId: number }
): Promise<StartPackOrderResult> {
  const { shopId, batchId, orderId, userId } = input;
  await assertPackOperatorEligible(trx, shopId, userId, 'PACK_ACTION_FORBIDDEN');
  const { batch, active } = await lockOrderScope(trx, { shopId, batchId, orderId, missingBatch: 'PACK_BATCH_NOT_FOUND' });
  const { packable } = await assertOrderStartable(trx, { shopId, batchId, orderId, batch });

  if (active) {
    if (active.operator_id === userId) {
      // Resume never rotates (B2-S4). A decision-only session whose order has
      // since been authorized (approved partial) begins its Pack work here,
      // idempotently; a still-unauthorized order stays decision-only.
      if (packable) {
        await activateOrderPackWork(trx, { shopId, batchId, orderId, userId, sessionId: active.id, trigger: 'resume' });
      }
      return { session: active, resumed: true, decisionOnly: !packable, notifications: [] };
    }
    throw await heldByOther(trx, shopId, batchId, active, userId);
  }
  // B4: packing continues the member's own pick.
  await assertMayStartWork(trx, shopId, userId, continuesOrders([orderId]));

  const previous = await latestSession(trx, shopId, orderId);
  const custodyAckRequired = !!previous && previous.operator_id !== userId;
  let created: PackSession;
  try {
    [created] = await trx('pack_order_sessions')
      .insert({
        shop_id: shopId,
        pick_batch_id: batchId,
        lasyncro_order_id: orderId,
        generation: (previous?.generation ?? 0) + 1,
        operator_id: userId,
        status: 'active',
        origin: 'start',
        predecessor_id: previous?.id ?? null,
        custody_ack_required: custodyAckRequired,
      })
      .returning('*');
  } catch (err: any) {
    // Defensive only: the batch lock serializes starts, so this cannot normally race.
    if (err?.code === '23505') throw new PackSessionError('PACK_SESSION_HELD_BY_OTHER', PACK_SESSION_HELD_MESSAGE);
    throw err;
  }

  // A decision-only session writes nothing beyond the session and its audit:
  // no status move, no batch transition, no invoice job (it is not Pack work).
  if (packable) await beginOrderPackWork(trx, { shopId, batchId, orderId, userId });

  await writeAudit(trx, {
    shopId, operatorId: userId, actionType: 'pack_session_start', sessionId: created.id,
    metadata: {
      lasyncro_order_id: orderId, pick_batch_id: batchId, generation: Number(created.generation),
      predecessor_id: previous?.id ?? null, previous_operator_id: previous?.operator_id ?? null,
      custody_ack_required: custodyAckRequired, decision_only: !packable,
    },
  });
  console.info('[PACK_SESSION_STARTED]', { shopId, pick_batch_id: batchId, lasyncro_order_id: orderId, userId, generation: created.generation, decisionOnly: !packable });
  return { session: { ...created, generation: Number(created.generation) }, resumed: false, decisionOnly: !packable, notifications: [] };
}

// ── B. takeover ─────────────────────────────────────────────────────────────

export interface TakeoverPackOrderResult {
  session: PackSession;
  /** true when this call was a retry of an already-completed takeover (or the caller already holds it). */
  idempotent: boolean;
  basis: 'idle' | 'authorization' | null;
  notifications: PackSessionNotificationIntent[];
}

export async function takeOverPackOrderSession(
  trx: Knex.Transaction,
  input: { shopId: number; batchId: string; orderId: string; userId: number; expectedSessionId: unknown; reason?: unknown }
): Promise<TakeoverPackOrderResult> {
  const { shopId, batchId, orderId, userId } = input;
  await assertPackOperatorEligible(trx, shopId, userId, 'PACK_ACTION_FORBIDDEN');
  if (typeof input.expectedSessionId !== 'string' || !input.expectedSessionId) {
    throw new PackSessionError('PACK_SESSION_REQUIRED', 'expected_session_id is required to take over.');
  }
  const expected = input.expectedSessionId;
  const { batch, active } = await lockOrderScope(trx, { shopId, batchId, orderId, missingBatch: 'PACK_ORDER_NOT_IN_BATCH' });

  if (!active) {
    await assertOrderStartable(trx, { shopId, batchId, orderId, batch }); // packed → ALREADY_PACKED, cancelled → NOT_STARTABLE
    throw new PackSessionError('PACK_SESSION_SUPERSEDED', 'This session is no longer active; start the order instead.', { current_session_id: null });
  }
  if (active.id !== expected) {
    // Network retry of a takeover this caller already completed: answer with the same generation.
    if (active.operator_id === userId && active.predecessor_id === expected && active.origin === 'takeover') {
      return { session: active, idempotent: true, basis: null, notifications: [] };
    }
    throw new PackSessionError('PACK_SESSION_SUPERSEDED', undefined, { current_generation: active.generation });
  }
  if (active.operator_id === userId) return { session: active, idempotent: true, basis: null, notifications: [] };
  await assertOrderStartable(trx, { shopId, batchId, orderId, batch });
  await assertMayStartWork(trx, shopId, userId);

  // C3 (owner ruling on OD-4): exactly two bases — server-recorded idleness, or a
  // named authorization on THIS generation. Owner/admin have no direct bypass;
  // to pack themselves they authorize themselves first (two audited actions).
  const threshold = await resolvePickRecoveryThresholdMinutes(trx, shopId, batchId);
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  let basis: TakeoverPackOrderResult['basis'];
  if (active.idle_minutes >= threshold) basis = 'idle';
  else if (active.takeover_authorized_operator_id === userId) basis = 'authorization';
  else {
    throw new PackSessionError('PACK_SESSION_NOT_IDLE', undefined, {
      idle_minutes: Math.floor(active.idle_minutes), threshold_minutes: threshold,
    });
  }

  const ended = await trx('pack_order_sessions')
    .where({ id: active.id, shop_id: shopId, status: 'active' })
    .update({ status: 'superseded', ended_at: trx.fn.now(), end_reason: 'taken_over' });
  if (ended !== 1) throw new PackSessionError('PACK_SESSION_SUPERSEDED');

  const [created] = await trx('pack_order_sessions')
    .insert({
      shop_id: shopId,
      pick_batch_id: batchId,
      lasyncro_order_id: orderId,
      generation: active.generation + 1,
      operator_id: userId,
      status: 'active',
      origin: 'takeover',
      predecessor_id: active.id,
      custody_ack_required: true, // OD-5: unfinished work changes operator
      takeover_reason: reason || null,
    })
    .returning('*');

  await writeAudit(trx, {
    shopId, operatorId: userId, actionType: 'pack_session_takeover', sessionId: created.id,
    metadata: {
      lasyncro_order_id: orderId, pick_batch_id: batchId, basis,
      previous_session_id: active.id, previous_operator_id: active.operator_id, previous_generation: active.generation,
      generation: Number(created.generation), idle_minutes: Math.floor(active.idle_minutes), threshold_minutes: threshold,
      authorized_by: basis === 'authorization' ? active.takeover_authorized_by : null, reason: reason || null,
    },
  });
  console.info('[PACK_SESSION_TAKEN_OVER]', { shopId, lasyncro_order_id: orderId, from: active.operator_id, to: userId, basis });
  return {
    session: { ...created, generation: Number(created.generation) },
    idempotent: false,
    basis,
    notifications: [{
      userId: active.operator_id, batchId, orderId,
      title: 'Pack order taken over',
      body: `Order ${await readOrderReference(trx, shopId, orderId)} is now packed by another operator. Hand the items over; your verified scans are kept.`,
    }],
  };
}

// ── supervisor authorization (OD-2) ─────────────────────────────────────────

export async function authorizePackOrderTakeover(
  trx: Knex.Transaction,
  input: {
    shopId: number; batchId: string; orderId: string; actingUserId: number;
    authorizedOperatorId: number | null; expectedSessionId: unknown; reason?: unknown;
  }
): Promise<{ session: PackSession; notifications: PackSessionNotificationIntent[] }> {
  const { shopId, batchId, orderId, actingUserId } = input;
  if (!(await hasPackAssignAuthority(trx, shopId, actingUserId))) throw new PackSessionError('PACK_ACTION_FORBIDDEN');
  const assignee = input.authorizedOperatorId === null
    ? null
    : await assertPackOperatorEligible(trx, shopId, input.authorizedOperatorId, 'INVALID_PACK_ASSIGNEE');
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (assignee !== null && reason.length < REASON_MIN_LENGTH) throw new PackSessionError('PACK_TAKEOVER_REASON_REQUIRED');
  if (typeof input.expectedSessionId !== 'string' || !input.expectedSessionId) throw new PackSessionError('PACK_SESSION_REQUIRED');

  const { active } = await lockOrderScope(trx, { shopId, batchId, orderId, missingBatch: 'PACK_ORDER_NOT_IN_BATCH' });
  if (!active || active.id !== input.expectedSessionId) {
    throw new PackSessionError('PACK_SESSION_SUPERSEDED', undefined, { current_generation: active?.generation ?? null });
  }
  if (assignee !== null && assignee === active.operator_id) throw new PackSessionError('INVALID_PACK_ASSIGNEE');
  if (assignee !== null) await assertAssigneeHasSeat(trx, shopId, assignee);

  const [updated] = await trx('pack_order_sessions')
    .where({ id: active.id, shop_id: shopId, status: 'active' })
    .update(assignee === null
      ? { takeover_authorized_operator_id: null, takeover_authorized_by: null, takeover_authorized_at: null }
      : { takeover_authorized_operator_id: assignee, takeover_authorized_by: actingUserId, takeover_authorized_at: trx.fn.now() })
    .returning('*');
  if (!updated) throw new PackSessionError('PACK_SESSION_SUPERSEDED');

  await writeAudit(trx, {
    shopId, operatorId: actingUserId,
    actionType: assignee === null ? 'pack_takeover_authorization_cleared' : 'pack_takeover_authorized',
    sessionId: active.id,
    metadata: {
      lasyncro_order_id: orderId, pick_batch_id: batchId, generation: active.generation, holder_operator_id: active.operator_id,
      previous_authorized_operator_id: active.takeover_authorized_operator_id, authorized_operator_id: assignee, reason: reason || null,
    },
  });
  return {
    session: { ...updated, generation: Number(updated.generation) },
    notifications: assignee === null ? [] : [{
      userId: assignee, batchId, orderId,
      title: 'Pack order ready to take over',
      body: `You may take over order ${await readOrderReference(trx, shopId, orderId)}. Confirm you have its items when you start.`,
    }],
  };
}

// ── C. custody acknowledgement ──────────────────────────────────────────────

export async function acknowledgePackOrderCustody(
  trx: Knex.Transaction,
  input: { shopId: number; batchId: string; orderId: string; userId: number; sessionId: unknown }
): Promise<{ session: PackSession }> {
  const { shopId, batchId, orderId, userId } = input;
  if (typeof input.sessionId !== 'string' || !input.sessionId) throw new PackSessionError('PACK_SESSION_REQUIRED');
  const { active } = await lockOrderScope(trx, { shopId, batchId, orderId, missingBatch: 'PACK_ORDER_NOT_IN_BATCH' });
  if (!active || active.id !== input.sessionId || active.operator_id !== userId) throw new PackSessionError('PACK_SESSION_SUPERSEDED');
  if (!active.custody_ack_required) throw new PackSessionError('PACK_CUSTODY_ACK_NOT_REQUIRED');

  const [updated] = await trx('pack_order_sessions')
    .where({ id: active.id, shop_id: shopId, status: 'active', operator_id: userId, custody_ack_required: true })
    .update({ custody_ack_required: false, custody_acked_at: trx.fn.now(), last_activity_at: trx.fn.now() })
    .returning('*');
  if (!updated) throw new PackSessionError('PACK_SESSION_SUPERSEDED');
  await writeAudit(trx, {
    shopId, operatorId: userId, actionType: 'pack_custody_ack', sessionId: active.id,
    metadata: { lasyncro_order_id: orderId, pick_batch_id: batchId, generation: active.generation, predecessor_id: active.predecessor_id },
  });
  return { session: { ...updated, generation: Number(updated.generation) } };
}

// ── D. release ──────────────────────────────────────────────────────────────

export async function releasePackOrderSession(
  trx: Knex.Transaction,
  input: { shopId: number; batchId: string; orderId: string; userId: number; sessionId: unknown }
): Promise<{ released: boolean; already_released: boolean }> {
  const { shopId, batchId, orderId, userId } = input;
  if (typeof input.sessionId !== 'string' || !input.sessionId) throw new PackSessionError('PACK_SESSION_REQUIRED');
  const sessionId = input.sessionId;
  const { active } = await lockOrderScope(trx, { shopId, batchId, orderId, missingBatch: 'PACK_ORDER_NOT_IN_BATCH' });

  if (!active || active.id !== sessionId) {
    // Idempotent retry: this caller's own session was already released. No write; never revives the token.
    const own = await trx('pack_order_sessions')
      .where({ id: sessionId, shop_id: shopId, lasyncro_order_id: orderId, operator_id: userId, status: 'released' })
      .first('id');
    if (own) return { released: false, already_released: true };
    throw new PackSessionError('PACK_SESSION_SUPERSEDED');
  }
  if (active.operator_id !== userId) throw new PackSessionError('PACK_SESSION_SUPERSEDED');

  const ended = await trx('pack_order_sessions')
    .where({ id: active.id, shop_id: shopId, status: 'active', operator_id: userId })
    .update({ status: 'released', ended_at: trx.fn.now(), end_reason: 'released' });
  if (ended !== 1) throw new PackSessionError('PACK_SESSION_SUPERSEDED');
  await writeAudit(trx, {
    shopId, operatorId: userId, actionType: 'pack_session_release', sessionId: active.id,
    metadata: { lasyncro_order_id: orderId, pick_batch_id: batchId, generation: active.generation, custody_ack_pending: active.custody_ack_required },
  });
  return { released: true, already_released: false };
}

// ── E. close (for closeOrderPackIfComplete; IMPL-C wires it) ────────────────

/**
 * Ends the order's active session as `closed` / `packed` in the CALLER'S
 * transaction, immediately after the caller's authoritative packing → packed
 * transition and under the caller's batch lock. Never meters, never changes
 * order status. Returns the closed session id, or null when none was active
 * (e.g. a pre-r5 path); the caller's rollback undoes it with everything else.
 */
export async function closePackOrderSession(
  trx: Knex.Transaction,
  input: { shopId: number; batchId: string; orderId: string }
): Promise<string | null> {
  const [closed] = await trx('pack_order_sessions')
    .where({ shop_id: input.shopId, pick_batch_id: input.batchId, lasyncro_order_id: input.orderId, status: 'active' })
    .update({ status: 'closed', ended_at: trx.fn.now(), end_reason: 'packed', last_activity_at: trx.fn.now() })
    .returning(['id', 'operator_id', 'generation']);
  if (!closed) return null;
  await writeAudit(trx, {
    shopId: input.shopId, operatorId: closed.operator_id, actionType: 'pack_session_close', sessionId: closed.id,
    metadata: { lasyncro_order_id: input.orderId, pick_batch_id: input.batchId, generation: Number(closed.generation) },
  });
  return closed.id;
}

// ── F. fence ────────────────────────────────────────────────────────────────

/**
 * The write fence for every consequential Pack write. The caller MUST already
 * hold the pick_batches row lock (confirmPackScan / closure / exception paths
 * do), so the order of locks stays batch → session. Pure check: no write, no
 * side effect on refusal. Call recordPackSessionActivity only after the
 * caller's write has been accepted.
 */
export async function assertPackSessionWrite(
  trx: Knex.Transaction,
  input: { shopId: number; batchId: string; orderId: string; userId: number; sessionId: unknown }
): Promise<PackSession> {
  if (typeof input.sessionId !== 'string' || !input.sessionId) throw new PackSessionError('PACK_SESSION_REQUIRED');
  const member = await trx('pick_batch_orders')
    .where({ pick_batch_id: input.batchId, shop_id: input.shopId, lasyncro_order_id: input.orderId })
    .first('lasyncro_order_id');
  if (!member) throw new PackSessionError('PACK_ORDER_NOT_IN_BATCH');
  const active = await lockActiveSession(trx, input.shopId, input.orderId);
  if (!active || active.id !== input.sessionId || active.operator_id !== input.userId || active.pick_batch_id !== input.batchId) {
    throw new PackSessionError('PACK_SESSION_SUPERSEDED', undefined, { current_generation: active?.generation ?? null });
  }
  if (active.custody_ack_required) throw new PackSessionError('PACK_CUSTODY_ACK_REQUIRED');
  return active;
}

/** B2-S5 — server-recorded activity after an ACCEPTED consequential write. */
export async function recordPackSessionActivity(
  trx: Knex.Transaction,
  input: { shopId: number; sessionId: string }
): Promise<void> {
  await trx('pack_order_sessions')
    .where({ id: input.sessionId, shop_id: input.shopId, status: 'active' })
    .update({ last_activity_at: trx.fn.now() });
}

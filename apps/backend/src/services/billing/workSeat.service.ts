// apps/backend/src/services/billing/workSeat.service.ts

/**
 * PLAN-ACCESS-01 B4 — WORK SEATS (owner decision N2)
 * --------------------------------------------------
 * A plan includes a number of members besides the owner. When a shop has more,
 * nobody loses membership, role or work in hand: the members without a seat
 * finish what they started, and its next steps, and start nothing new.
 *
 * Who has a seat: the owner always; then the members the owner chose; then the
 * longest-standing members, up to the allowance.
 *
 * Every place where work gets a worker calls assertMayStartWork() or
 * assertAssigneeHasSeat() in the transaction that writes it. They hold the
 * subscription row (FOR SHARE) until that transaction ends, so a plan change or
 * a new choice of seats happens entirely before or entirely after the start.
 */
import type { Response } from 'express';
import type { Knex } from 'knex';
import { resolveSeatCapacity, type SeatCapacity } from './seat-capacity.service.js';

const MESSAGES = {
  WORK_SEAT_REQUIRED: 'You need a work seat to start new work. You can finish work already started.',
  ASSIGNEE_SEAT_REQUIRED: 'This person has no seat on the current plan, so they cannot be given new work.',
  SEAT_LIMIT_REACHED: 'That is more people than the plan has seats for.',
  INVALID_SEAT_MEMBER: 'Seats can only be given to current members of this shop, not to the owner.',
  INVALID_SEAT_SELECTION: 'Send the list of members who should have a seat.',
} as const;
const STATUS: Record<keyof typeof MESSAGES, number> = {
  WORK_SEAT_REQUIRED: 403, ASSIGNEE_SEAT_REQUIRED: 409, SEAT_LIMIT_REACHED: 409, INVALID_SEAT_MEMBER: 400, INVALID_SEAT_SELECTION: 400,
};

export class WorkSeatError extends Error {
  readonly statusCode: number;
  constructor(readonly code: keyof typeof MESSAGES, readonly details: Record<string, unknown> = {}) {
    super(MESSAGES[code]);
    this.name = 'WorkSeatError';
    this.statusCode = STATUS[code];
  }
}

/** Answers a seat refusal and returns true; leaves every other error to the caller. Screens show `error`, so it is the sentence; `code` identifies the refusal. */
export function respondWorkSeatError(res: Response, error: unknown): boolean {
  if (!(error instanceof WorkSeatError)) return false;
  res.status(error.statusCode).json({ error: error.message, code: error.code, message: error.message, ...error.details });
  return true;
}

export interface WorkSeats { capacity: SeatCapacity; holders: ReadonlySet<number> }

/** The members, besides the owner, who have a seat now. */
export async function readWorkSeats(
  trx: Knex.Transaction, shopId: number, options: { lock?: 'share' | 'update' } = {},
): Promise<WorkSeats> {
  const capacity = await resolveSeatCapacity(trx, shopId, { lockSubscription: options.lock });
  const holders = await trx('shop_memberships')
    .where({ shop_id: shopId })
    .whereNull('revoked_at')
    .whereNot('role', 'owner')
    .orderByRaw('(seat_selected_at IS NULL), created_at, id')
    .limit(capacity.limit)
    .pluck('user_id');
  return { capacity, holders: new Set(holders.map(Number)) };
}

async function hasSeat(trx: Knex.Transaction, shopId: number, userId: number): Promise<boolean> {
  const { holders } = await readWorkSeats(trx, shopId, { lock: 'share' });
  if (holders.has(userId)) return true;
  return !!await trx('shop_memberships').where({ shop_id: shopId, user_id: userId, role: 'owner' }).whereNull('revoked_at').first('id');
}

/** Work this member started, which the thing they want to do now continues. */
export type EarlierWork = (trx: Knex.Transaction, shopId: number, userId: number) => Promise<boolean>;

export async function assertMayStartWork(
  trx: Knex.Transaction, shopId: number, userId: number, continues?: EarlierWork,
): Promise<void> {
  if (await hasSeat(trx, shopId, userId)) return;
  if (continues && await continues(trx, shopId, userId)) return;
  throw new WorkSeatError('WORK_SEAT_REQUIRED');
}

export async function assertAssigneeHasSeat(trx: Knex.Transaction, shopId: number, userId: number): Promise<void> {
  if (!await hasSeat(trx, shopId, userId)) throw new WorkSeatError('ASSIGNEE_SEAT_REQUIRED');
}

// ── What continues earlier work ─────────────────────────────────────────────
// Each looks only at who started the work. Starting needed a seat, so an answer
// of "yes" always leads back to a moment when this member had one.

/** Every one of these orders was picked or packed by this member. */
export const continuesOrders = (orderIds: readonly string[]): EarlierWork => async (trx, shopId, userId) => {
  const wanted = [...new Set(orderIds.map((id) => id.toLowerCase()))];
  if (wanted.length === 0) return false;
  const picked = trx('pick_batch_orders as pbo').join('pick_batches as pb', 'pb.pick_batch_id', 'pbo.pick_batch_id')
    .where({ 'pb.shop_id': shopId, 'pb.picked_by': userId }).whereNot('pb.status', 'cancelled').whereIn('pbo.lasyncro_order_id', wanted).select('pbo.lasyncro_order_id');
  const own = await trx('pack_order_sessions').where({ shop_id: shopId, operator_id: userId })
    .whereIn('lasyncro_order_id', wanted).select('lasyncro_order_id').union(picked);
  return own.length === wanted.length;
};

export const continuesReturn = (returnJobId: string): EarlierWork => async (trx, shopId, userId) =>
  !!await trx('return_jobs').where({ shop_id: shopId, return_job_id: returnJobId, claimed_by: userId }).first('return_job_id');

/** The task is in this member's hands, or puts away what they received, picked or took back as a return. */
export const continuesStow = (stowTaskId: string): EarlierWork => async (trx, shopId, userId) => {
  const { rows } = await trx.raw(`
    SELECT 1
      FROM stow_tasks st
     WHERE st.shop_id = :shopId AND st.stow_task_id = :stowTaskId
       AND (st.claimed_by = :userId
         OR EXISTS (SELECT 1 FROM receive_job_lines l JOIN receive_jobs j ON j.receive_job_id = l.receive_job_id AND j.shop_id = l.shop_id
                     WHERE l.shop_id = st.shop_id AND l.receive_job_line_id = st.receive_job_line_id
                       AND j.assigned_operator_id = :userId AND j.started_at IS NOT NULL)
         OR EXISTS (SELECT 1 FROM pick_batches b WHERE b.shop_id = st.shop_id AND b.pick_batch_id = st.pick_batch_id AND b.picked_by = :userId)
         OR (st.trigger = 'return_restock' AND EXISTS (SELECT 1 FROM return_jobs r
              WHERE r.shop_id = st.shop_id AND r.return_job_id = st.return_job_id AND r.claimed_by = :userId)))`,
  { shopId, stowTaskId, userId });
  return rows.length > 0;
};

// ── The owner's choice ──────────────────────────────────────────────────────

/** Replaces the choice as a whole. Free seats beyond it still go to the longest-standing members. */
export async function chooseWorkSeats(trx: Knex.Transaction, shopId: number, userIds: unknown): Promise<WorkSeats> {
  if (!Array.isArray(userIds) || !userIds.every((id) => Number.isSafeInteger(id) && id > 0) || new Set(userIds).size !== userIds.length) {
    throw new WorkSeatError('INVALID_SEAT_SELECTION');
  }
  const { limit } = await resolveSeatCapacity(trx, shopId, { lockSubscription: 'update' });
  if (userIds.length > limit) throw new WorkSeatError('SEAT_LIMIT_REACHED', { limit });
  const members = () => trx('shop_memberships').where({ shop_id: shopId }).whereNull('revoked_at').whereNot('role', 'owner');
  const chosen = await members().whereIn('user_id', userIds).orderBy('id').forUpdate().pluck('user_id');
  if (chosen.length !== userIds.length) throw new WorkSeatError('INVALID_SEAT_MEMBER');
  await members().whereNotNull('seat_selected_at').whereNotIn('user_id', userIds).update({ seat_selected_at: null });
  await members().whereNull('seat_selected_at').whereIn('user_id', userIds).update({ seat_selected_at: trx.fn.now() });
  return readWorkSeats(trx, shopId);
}

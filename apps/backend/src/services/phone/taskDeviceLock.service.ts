/**
 * GH-1392 S2.2 — which device may work on a Pick or Count.
 *
 * A computer is in charge until a phone explicitly activates the task. While a phone holds it, only that phone can
 * write; a computer must take it back first. A hold never moves, settles or reassigns work: it ends when the task is
 * finished, cancelled, taken back, or given to someone else, and never by itself, not even when the phone goes idle.
 *
 * Every check runs in the caller's transaction, after it locked the task row. That one lock orders activation, take
 * back and writes from both devices. Lock order: task -> worker (key share) -> phone session -> refresh tokens.
 * Phone session changes lock worker -> session -> tokens and never a task, so the two cannot deadlock.
 *
 * A released hold is not given back to the same phone session (except after finishing), so an activation request that
 * was delayed until after a take back cannot undo it. Starting the phone again with a new code can.
 */
import type { Request, Response } from 'express';
import type { Knex } from 'knex';
import { withTenant } from '@lasyncro/backend-core/db.js';
import {
  PHONE_POLICY, phoneSessionEnded, readPhoneSession, type PhoneContext, type PhoneScope,
} from '@lasyncro/backend-core/services/phone-session.service.js';
import { writeAuditLog } from '../audit/operatorAudit.service.js';
import { isActionAllowed } from '../permissions/permissionCache.service.js';
import { endSession, PhoneFailure } from './phoneSession.service.js';

const TASKS = {
  pick: { table: 'pick_batches', id: 'pick_batch_id', worker: 'picked_by', generation: 'pick_claim_generation',
    open: ['picking'], entity: 'pick_batch', work: 'wms:pick:scan', manage: 'wms:pick:assign' },
  count: { table: 'inventory_recount_tasks', id: 'recount_task_id', worker: 'claimed_by', generation: 'claim_generation',
    open: ['claimed', 'counting'], entity: 'recount_task', work: 'wms:recount:count', manage: 'wms:recount:reassign' },
} as const;
export type DeviceTaskType = keyof typeof TASKS;
export interface DeviceTask { shopId: number; taskType: DeviceTaskType; taskId: string }
type Actor = { shopId: number; userId: number; roles: string[] };
type Refusal = 'TASK_ON_PHONE' | 'PHONE_TASK_NOT_ACTIVE' | 'PHONE_SESSION_ENDED';
export const TASK_DEVICE_STATUS: Record<Refusal, number> = {
  TASK_ON_PHONE: 409, PHONE_TASK_NOT_ACTIVE: 409, PHONE_SESSION_ENDED: 401,
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const covers = (scope: PhoneScope, taskType: string, taskId: string) =>
  scope.type === 'all' || (scope.taskType === taskType && scope.taskId.toLowerCase() === taskId.toLowerCase());
/** PostgreSQL accepts several spellings of one UUID, so the stored ID is compared with its canonical form. */
const locks = (trx: Knex.Transaction, t: DeviceTask) => trx('task_device_locks')
  .where({ shop_id: t.shopId, task_type: t.taskType }).whereRaw('task_id = (?::uuid)::text', [t.taskId]);
const activeLock = (trx: Knex.Transaction, t: DeviceTask) => locks(trx, t).whereNull('released_at')
  .first('phone_session_id', 'activated_at');

/** Extends the idle limit for real work, and fails if the session has ended or run out by now. */
async function touchSession(trx: Knex.Transaction, shopId: number, userId: number, sessionId: string): Promise<boolean> {
  await trx('users').where({ id: userId }).forKeyShare().first('id');
  return 1 === await trx('phone_sessions').where({ shop_id: shopId, id: sessionId, user_id: userId, ended_at: null })
    .whereRaw('ends_at > clock_timestamp() AND last_activity_at > clock_timestamp() - make_interval(secs => ?)', [PHONE_POLICY.idleSeconds])
    .update({ last_activity_at: trx.raw('clock_timestamp()') });
}

/**
 * The fence for every Pick and Count write; the caller holds the task row lock. No phone means a computer.
 * Returns why this device may not write, or null.
 */
export async function taskDeviceRefusal(trx: Knex.Transaction, task: DeviceTask & { userId: number }, phone?: PhoneContext): Promise<Refusal | null> {
  const held = await activeLock(trx, task);
  if (!phone) return held ? 'TASK_ON_PHONE' : null;
  if (held?.phone_session_id !== phone.sessionId) return 'PHONE_TASK_NOT_ACTIVE';
  return await touchSession(trx, task.shopId, task.userId, phone.sessionId) ? null : 'PHONE_SESSION_ENDED';
}

/** Ends whatever hold the task has. The caller holds the task row lock. */
export const releaseTaskDevice = async (trx: Knex.Transaction, task: DeviceTask, reason: string): Promise<boolean> =>
  0 < await locks(trx, task).whereNull('released_at').update({ released_at: trx.raw('clock_timestamp()'), release_reason: reason });

/** After the write that finished the task: the hold ends, and with it a session that was only for this task. */
export async function finishOnPhone(trx: Knex.Transaction, task: DeviceTask & { userId: number }, phone?: PhoneContext): Promise<void> {
  if (!phone) return;
  await releaseTaskDevice(trx, task, 'completed');
  if (phone.scope.type === 'task') await endSession(trx, { id: phone.sessionId, shop_id: task.shopId, user_id: task.userId }, 'task_completed');
}

/**
 * After the task was cancelled because nothing is left in it: the hold ends, and with it a session that was only for this
 * task. Locks worker, then session, like every other session change. The caller holds the task row lock.
 */
export async function cancelOnPhone(trx: Knex.Transaction, task: DeviceTask): Promise<void> {
  const held = await activeLock(trx, task);
  if (!held) return;
  await releaseTaskDevice(trx, task, 'task_cancelled');
  const s = await readPhoneSession(trx, task.shopId, held.phone_session_id);
  if (s?.scope !== 'task') return;
  await trx('users').where({ id: s.user_id }).forKeyShare().first('id');
  await endSession(trx, s, 'task_cancelled');
}

/** Answers 403 and returns true when a one-task phone session asks for a different task. */
export function refusedOtherTask(req: Request, res: Response, taskType: DeviceTaskType, taskId: unknown): boolean {
  if (!req.user?.phone || covers(req.user.phone.scope, taskType, String(taskId))) return false;
  res.status(403).json({ error: 'PHONE_ROUTE_FORBIDDEN' });
  return true;
}

function deviceTask(shopId: number, taskType: unknown, taskId: unknown): DeviceTask {
  if (taskType !== 'pick' && taskType !== 'count') throw new PhoneFailure(409, 'PHONE_TASK_UNSUPPORTED');
  if (typeof taskId !== 'string' || !UUID.test(taskId)) throw new PhoneFailure(404, 'PHONE_TASK_NOT_FOUND');
  return { shopId, taskType, taskId: taskId.toLowerCase() };
}
async function readTask(trx: Knex.Transaction, t: DeviceTask, lock: boolean) {
  const kind = TASKS[t.taskType];
  const query = trx(kind.table).where({ shop_id: t.shopId, [kind.id]: t.taskId });
  const row = await (lock ? query.forUpdate() : query).first('*');
  if (!row) throw new PhoneFailure(404, 'PHONE_TASK_NOT_FOUND');
  return { status: row.status as string, worker: row[kind.worker] as number | null, generation: row[kind.generation] as string | null,
    opening: row.purpose === 'opening_inventory' };
}
const allowed = async (actor: Actor, action: string) =>
  (await Promise.all(actor.roles.map(role => isActionAllowed(actor.shopId, action, role)))).includes(true);

/** The phone's explicit, atomic request to take over its worker's own task. Repeating it is harmless. */
export async function activatePhoneTask(actor: Actor, phone: PhoneContext, taskType: unknown, taskId: unknown) {
  const { shopId, userId } = actor;
  const task = deviceTask(shopId, taskType, taskId);
  const kind = TASKS[task.taskType];
  if (!covers(phone.scope, task.taskType, task.taskId)) throw new PhoneFailure(403, 'PHONE_ROUTE_FORBIDDEN');
  if (!(await allowed(actor, kind.work))) throw new PhoneFailure(403, 'ACTION_FORBIDDEN');
  return withTenant(shopId, async trx => {
    const current = await readTask(trx, task, true);
    if (current.opening) throw new PhoneFailure(409, 'PHONE_TASK_UNSUPPORTED');
    if (current.worker !== userId || !current.generation || !(kind.open as readonly string[]).includes(current.status)) {
      throw new PhoneFailure(409, 'PHONE_TASK_NOT_YOURS');
    }
    let held = await activeLock(trx, task);
    if (held && held.phone_session_id !== phone.sessionId) throw new PhoneFailure(409, 'PHONE_TASK_ON_OTHER_PHONE');
    if (!held && await locks(trx, task).where({ phone_session_id: phone.sessionId }).whereNot({ release_reason: 'completed' }).first('id')) {
      throw new PhoneFailure(409, 'PHONE_TASK_MOVED');
    }
    if (!(await touchSession(trx, shopId, userId, phone.sessionId))) throw new PhoneFailure(401, 'PHONE_SESSION_ENDED');
    if (!held) {
      [held] = await trx('task_device_locks').insert({ shop_id: shopId, task_type: task.taskType, task_id: task.taskId,
        phone_session_id: phone.sessionId }).returning(['phone_session_id', 'activated_at']);
      await writeAuditLog(trx, { shopId, operatorId: userId, actionType: 'phone_task_activated', entityType: kind.entity,
        entityId: task.taskId, metadata: { phone_session_id: phone.sessionId } });
    }
    return { taskType: task.taskType, taskId: task.taskId, activatedAt: held!.activated_at as Date, claimGeneration: current.generation };
  });
}

/** The worker, or someone who may already reassign this kind of task. */
async function assertMayManage(actor: Actor, task: DeviceTask, worker: number | null) {
  if (worker !== actor.userId && !(await allowed(actor, TASKS[task.taskType].manage))) throw new PhoneFailure(403, 'ACTION_FORBIDDEN');
}

/** Continue on a computer. Waits for a phone write already in progress, which is kept; later ones are refused. */
export async function takeBackTask(actor: Actor, taskType: unknown, taskId: unknown): Promise<{ taken: boolean }> {
  const { shopId, userId } = actor;
  const task = deviceTask(shopId, taskType, taskId);
  return withTenant(shopId, async trx => {
    await assertMayManage(actor, task, (await readTask(trx, task, true)).worker);
    const held = await activeLock(trx, task);
    if (!held) return { taken: false };
    await releaseTaskDevice(trx, task, 'taken_back');
    await writeAuditLog(trx, { shopId, operatorId: userId, actionType: 'phone_task_taken_back', entityType: TASKS[task.taskType].entity,
      entityId: task.taskId, metadata: { phone_session_id: held.phone_session_id } });
    return { taken: true };
  });
}

/** Whether a phone holds the task, who is on it, whether that phone is still signed in, and when it was last active. */
export async function describeTaskDevice(actor: Actor, taskType: unknown, taskId: unknown) {
  const task = deviceTask(actor.shopId, taskType, taskId);
  return withTenant(actor.shopId, async trx => {
    await assertMayManage(actor, task, (await readTask(trx, task, false)).worker);
    const held = await activeLock(trx, task);
    const s = held && await readPhoneSession(trx, actor.shopId, held.phone_session_id);
    if (!s) return { onPhone: false as const };
    const worker = await trx('users').where({ id: s.user_id }).first('first_name');
    return { onPhone: true as const, activatedAt: held.activated_at as Date, lastActiveAt: s.last_activity_at, signedIn: !phoneSessionEnded(s, s.now),
      worker: { id: s.user_id, firstName: (worker?.first_name ?? null) as string | null } };
  });
}

import type { Knex } from 'knex';
import type { PhoneContext } from '@lasyncro/backend-core/services/phone-session.service.js';
import { lockLocationHierarchy } from '../inventory/locationHierarchy.service.js';
import {
  assertScanActOperationOpen,
  assertScanActRecoveryRequest,
  recordScanActNoncommitment,
} from '../inventory/scanActTerminalNoncommitment.service.js';
import { isActionAllowed } from '../permissions/permissionCache.service.js';
import { finishOnPhone, TASK_DEVICE_STATUS, taskDeviceRefusal } from '../phone/taskDeviceLock.service.js';

export type RecountOperationAction = 'claim' | 'count' | 'skip' | 'finding' | 'finish';
export interface RecountOperationIdentity {
  operation_id?: unknown;
  claim_generation?: unknown;
}
export interface RecountOperationRequest {
  operation_id: string;
  task_id: string;
  action: RecountOperationAction;
  claim_generation: string | null;
  payload: Record<string, unknown>;
}
/** Invariant across ordinary finish dispositions, including historical receipt reads. */
export function recountFinishAcknowledgement() {
  return { finished: true as const };
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function recountRecoveryFailure(code: string, statusCode = 409): never {
  throw Object.assign(new Error(code), { errorCode: code, statusCode });
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !uuid.test(value)) recountRecoveryFailure('RECOUNT_OPERATION_IDENTITY_REQUIRED');
  return value.toLowerCase();
}
function exactKeys(value: Record<string, unknown>, keys: string[]) {
  if (Object.keys(value).some(k => !keys.includes(k))) recountRecoveryFailure('RECOUNT_INVALID_RECOVERY_REQUEST', 400);
}
/** Canonical request shared by the original service entry points and resolution. */
export function recountOperationRequest(
  taskId: string, action: RecountOperationAction,
  identity: RecountOperationIdentity | undefined, payload: Record<string, unknown>,
): RecountOperationRequest {
  const operation_id = id(identity?.operation_id);
  const generation = identity?.claim_generation;
  const claim_generation = action === 'claim' && generation === null ? null : id(generation);
  const normalized = { ...payload };
  for (const key of ['line_id', 'client_event_id', 'lasyncro_variant_id']) {
    if (normalized[key] !== undefined && normalized[key] !== null) normalized[key] = id(normalized[key]);
  }
  if (action === 'claim' || action === 'finish') exactKeys(normalized, []);
  if (action === 'count') {
    exactKeys(normalized, ['line_id', 'counted_quantity', 'count_method', 'scan_count', 'correction']);
    if ('correction' in normalized && normalized.correction !== true)
      recountRecoveryFailure('RECOUNT_INVALID_RECOVERY_REQUEST', 400);
    id(normalized.line_id);
    if (!Number.isSafeInteger(normalized.counted_quantity) || Number(normalized.counted_quantity) < 0 ||
        !['unit_scan', 'bin_quantity'].includes(String(normalized.count_method)) ||
        (normalized.scan_count != null && (!Number.isSafeInteger(normalized.scan_count) || Number(normalized.scan_count) < 0))) {
      recountRecoveryFailure('RECOUNT_INVALID_RECOVERY_REQUEST', 400);
    }
    normalized.scan_count ??= null;
  }
  if (action === 'skip') {
    exactKeys(normalized, ['line_id', 'skip_reason', 'notes']);
    id(normalized.line_id);
    if (!['bin_inaccessible', 'stock_in_motion', 'bin_not_found', 'other'].includes(String(normalized.skip_reason)) ||
        (normalized.notes != null && typeof normalized.notes !== 'string') ||
        (normalized.skip_reason === 'other' && !(normalized.notes as string)?.trim())) {
      recountRecoveryFailure('RECOUNT_INVALID_RECOVERY_REQUEST', 400);
    }
    normalized.notes ??= null;
  }
  if (action === 'finding') {
    exactKeys(normalized, ['line_id', 'client_event_id', 'lasyncro_variant_id', 'location_code', 'finding_type', 'quantity', 'notes']);
    id(normalized.client_event_id); id(normalized.lasyncro_variant_id);
    if (typeof normalized.location_code !== 'string' || !normalized.location_code ||
        !['unexpected_item', 'product_defect', 'packaging_defect'].includes(String(normalized.finding_type)) ||
        !Number.isSafeInteger(normalized.quantity) || Number(normalized.quantity) <= 0 ||
        (normalized.notes != null && typeof normalized.notes !== 'string') ||
        (normalized.finding_type === 'unexpected_item' ? normalized.line_id != null : normalized.line_id == null)) {
      recountRecoveryFailure('RECOUNT_INVALID_RECOVERY_REQUEST', 400);
    }
    normalized.line_id ??= null;
    normalized.notes = (normalized.notes as string | null)?.trim() || null;
  }
  return { operation_id, task_id: id(taskId), action, claim_generation, payload: normalized };
}
export function parseRecountRecoveryRequest(body: unknown): RecountOperationRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) recountRecoveryFailure('RECOUNT_INVALID_RECOVERY_REQUEST', 400);
  const b = body as Record<string, unknown>;
  exactKeys(b, ['operation_id', 'task_id', 'action', 'claim_generation', 'payload']);
  if (!['claim', 'count', 'skip', 'finding', 'finish'].includes(String(b.action)) ||
      !b.payload || typeof b.payload !== 'object' || Array.isArray(b.payload)) recountRecoveryFailure('RECOUNT_INVALID_RECOVERY_REQUEST', 400);
  return recountOperationRequest(String(b.task_id), b.action as RecountOperationAction, b, b.payload as Record<string, unknown>);
}

async function membership(trx: Knex.Transaction, shopId: number, actorId: number, lock: boolean) {
  const q = trx('shop_memberships').where({ shop_id: shopId, user_id: actorId }).whereNull('revoked_at');
  if (lock) q.forShare();
  const member = await q.first('role');
  if (!member || !['owner', 'admin', 'operator'].includes(member.role)) recountRecoveryFailure('RECOUNT_RECOVERY_FORBIDDEN', 403);
  return member;
}
const scope = (shopId: number, actorId: number, operationId: string) => ({ shop_id: shopId, operator_id: actorId, operation_id: operationId });
async function evidence(trx: Knex.Transaction, shopId: number, actorId: number, operationId: string) {
  const identity = scope(shopId, actorId, operationId);
  const receipt = await trx('recount_operation_receipts').where(identity).first('request', 'result');
  if (receipt) return {
    status: 'recorded' as const,
    request: receipt.request,
    // Project old receipt shapes without rewriting immutable evidence.
    result: receipt.request.action === 'finish' ? recountFinishAcknowledgement() : receipt.result,
  };
  const closed = await trx('scan_act_terminal_noncommitments').where({ ...identity, operation_kind: 'recount' }).first('request');
  return closed ? { status: 'not_committed' as const, request: closed.request } : undefined;
}
/** GET callers use SET TRANSACTION READ ONLY; no locks, writes or inferred closure. */
export async function readRecountOperationOutcome(trx: Knex.Transaction, shopId: number, actorId: number, taskId: string, operationId: string) {
  await membership(trx, shopId, actorId, false);
  const found = await evidence(trx, shopId, actorId, id(operationId));
  if (!found || found.request.task_id !== id(taskId)) return { status: 'unresolved', operation_identity: id(operationId) };
  return { ...found, operation_identity: id(operationId), shop_id: shopId, operator_id: actorId };
}
/** Hierarchy -> task row -> membership -> evidence -> existing line/business locks. */
async function lockTask(trx: Knex.Transaction, shopId: number, taskId: string, action: RecountOperationAction) {
  await lockLocationHierarchy(trx, shopId);
  const task = await trx('inventory_recount_tasks').where({ shop_id: shopId, recount_task_id: taskId }).forUpdate().first('*');
  if (!task || (task.purpose === 'opening_inventory' && action !== 'count')) recountRecoveryFailure('RECOUNT_RECOVERY_TASK_NOT_FOUND', 404);
  return task;
}
export function assertRecountClaimGeneration(task: { claim_generation: string | null }, generation: unknown): void {
  if ((task.claim_generation ?? null) !== id(generation)) recountRecoveryFailure('RECOUNT_STALE_CLAIM_GENERATION');
}
function assertCurrent(task: any, actorId: number, req: RecountOperationRequest) {
  if (req.action === 'claim' && req.claim_generation === null) {
    if ((task.claim_generation ?? null) !== null) recountRecoveryFailure('RECOUNT_STALE_CLAIM_GENERATION');
  } else assertRecountClaimGeneration(task, req.claim_generation);
  if (req.action === 'claim') {
    if (task.status !== 'dispatched' || task.claimed_by !== null || (task.assigned_to !== null && task.assigned_to !== actorId)) {
      recountRecoveryFailure('RECOUNT_TASK_NOT_CLAIMABLE');
    }
  } else if (task.claimed_by !== actorId || !['claimed', 'counting'].includes(task.status)) {
    recountRecoveryFailure('RECOUNT_OWNERSHIP_CHANGED');
  }
}
async function validateTarget(trx: Knex.Transaction, shopId: number, req: RecountOperationRequest) {
  if (req.payload.line_id) {
    const line = await trx('inventory_recount_lines').where({ shop_id: shopId, recount_task_id: req.task_id, recount_line_id: req.payload.line_id }).first('recount_line_id');
    if (!line) recountRecoveryFailure('RECOUNT_RECOVERY_LINE_NOT_FOUND', 404);
  }
  if (req.action === 'finding') {
    const location = await trx('inventory_recount_lines').where({ shop_id: shopId, recount_task_id: req.task_id, location_code: req.payload.location_code }).first('recount_line_id');
    const variant = await trx('variants').where({ shop_id: shopId, lasyncro_variant_id: req.payload.lasyncro_variant_id }).first('lasyncro_variant_id');
    if (!location || !variant) recountRecoveryFailure('RECOUNT_INVALID_RECOVERY_REQUEST', 400);
    if (req.payload.line_id) {
      const line = await trx('inventory_recount_lines').where({ shop_id: shopId, recount_task_id: req.task_id, recount_line_id: req.payload.line_id }).first('lasyncro_variant_id', 'location_code');
      if (line.lasyncro_variant_id !== req.payload.lasyncro_variant_id || line.location_code !== req.payload.location_code) recountRecoveryFailure('RECOUNT_INVALID_RECOVERY_REQUEST', 400);
    }
  }
}
/** phone is the phone the request came from (GH-1392); omitted for a computer. */
export async function executeRecountOperation<T extends object>(
  trx: Knex.Transaction, shopId: number, actorId: number, req: RecountOperationRequest,
  mutate: () => Promise<T>, phone?: PhoneContext,
): Promise<{ result: T; replayed: boolean }> {
  const task = await lockTask(trx, shopId, req.task_id, req.action);
  const member = await membership(trx, shopId, actorId, true);
  const action = req.action === 'claim' ? 'wms:recount:claim' : 'wms:recount:count';
  if (!await isActionAllowed(shopId, action, member.role, { freshDb: true })) recountRecoveryFailure('RECOUNT_ACTION_FORBIDDEN', 403);
  const prior = await evidence(trx, shopId, actorId, req.operation_id);
  if (prior) {
    assertScanActRecoveryRequest(prior.request, req);
    if (prior.status === 'recorded') return { result: prior.result as T, replayed: true };
  }
  await assertScanActOperationOpen(trx, shopId, actorId, 'recount', req.operation_id);
  assertCurrent(task, actorId, req);
  // Claiming comes before any device can be in charge. A repeat of a recorded operation was already answered above.
  const device = { shopId, taskType: 'count', taskId: req.task_id, userId: actorId } as const;
  const refusal = req.action === 'claim' ? null : await taskDeviceRefusal(trx, device, phone);
  if (refusal) recountRecoveryFailure(refusal, TASK_DEVICE_STATUS[refusal]);
  await validateTarget(trx, shopId, req);
  if (task.purpose === 'opening_inventory' && await trx('inventory_recount_lines')
    .where({ shop_id: shopId, recount_task_id: req.task_id, recount_of_line_id: req.payload.line_id })
    .first('recount_line_id')) {
    recountRecoveryFailure('RECOUNT_LINE_SUPERSEDED');
  }
  const result = await mutate();
  await trx('recount_operation_receipts').insert({ ...scope(shopId, actorId, req.operation_id), recount_task_id: req.task_id, request: JSON.stringify(req), result: JSON.stringify(result) });
  if (req.action === 'finish') await finishOnPhone(trx, device, phone);
  return { result, replayed: false };
}
/** Recovery authorizes only own evidence/closure, never the original business mutation. */
export async function resolveRecountOperation(trx: Knex.Transaction, shopId: number, actorId: number, req: RecountOperationRequest) {
  const task = await lockTask(trx, shopId, req.task_id, req.action);
  await membership(trx, shopId, actorId, true);
  const prior = await evidence(trx, shopId, actorId, req.operation_id);
  if (prior) {
    assertScanActRecoveryRequest(prior.request, req);
    return { ...prior, operation_identity: req.operation_id, shop_id: shopId, operator_id: actorId };
  }
  assertCurrent(task, actorId, req);
  await validateTarget(trx, shopId, req);
  await recordScanActNoncommitment(trx, shopId, actorId, 'recount', req.operation_id, req);
  return { status: 'not_committed' as const, operation_identity: req.operation_id, shop_id: shopId, operator_id: actorId, request: req };
}

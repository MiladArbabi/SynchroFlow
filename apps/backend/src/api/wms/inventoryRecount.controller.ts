import { parseRecountRecoveryRequest, readRecountOperationOutcome, resolveRecountOperation } from '../../services/wms/recountOperationRecovery.service.js';
// apps/backend/src/api/wms/inventoryRecount.controller.ts
import { Request, Response } from 'express';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { getErrorMessage } from '@lasyncro/backend-core';
import { writeAuditLog } from '../../services/audit/operatorAudit.service.js';
import { assertAssigneeHasSeat, assertMayStartWork, respondWorkSeatError } from '../../services/billing/workSeat.service.js';
import { refusedOtherTask } from '../../services/phone/taskDeviceLock.service.js';
import {
  createRecountTask,
  claimRecountTask,
  reassignRecountTask,
  getOperatorLines,
  recordCount,
  closeCount,
  reviewLine,
  commitRecount,
  listRecountTasks,
  skipLine,
  createRecountFinding,
  listRecountFindings,
  previewSuggestedBins,
  resolveDefaultWarehouseId,
  addOpeningInventoryRecountLine,
  removeOpeningInventoryRecountLine,
  listOpeningInventoryCountCatalogue,
  completeOpeningInventoryBin,
  recordOpeningSupplementUnitScan,
  sealOpeningSupplementIdentityCapture,
  type RecountFindingType,
} from '../../services/wms/inventoryRecount.service.js';
import {
  finalizeFulfillmentReconciliationRecount,
  requestFulfillmentReconciliationRecount,
} from '../../services/wms/fulfillmentReconciliationConflict.service.js';
import { getReviewLines } from '../../services/wms/inventoryRecount.service.js';
import { loadUniqueLocationScans } from '../../services/inventory/locationAddress.service.js';
import { checkShopifyStock } from '../../services/wms/shopifyStockCheck.service.js';
import { RecountRefusal } from '../../services/wms/recountCorrectionEligibility.service.js';

/**
 * Inventory recount HTTP boundary.
 *
 * Counting never mutates stock. Only commitRecount() may write correction
 * movements after owner/admin review. Blind expected quantities remain enforced
 * by inventoryRecount.service.ts rather than trusting the client.
 */
// RECOUNT-CLOSE-HTTP-47: 'not yet resolved' is the current wording of the
// unresolved-lines rejection in closeCount(); it replaced 'not yet counted'
// under RECOUNT-COUNTZERO-34, when skip became a valid resolution. Both
// spellings are kept so older callers/messages still map to 409. If this
// message is ever reworded again, update this list in the same change --
// an unmatched business-state rejection silently degrades to HTTP 500.
function recountErrorStatus(message: string): number {
  if (message.toLowerCase().includes('not found')) return 404;

  // L2.8 U1.1: a non-physical product is refused as an opening line.
  if (message.includes('OPENING_VARIANT_NOT_COUNTABLE')) return 409;
  // SF-L2.8 QTY-03: a recorded/corrected/escalated line is never removable.
  if (message.includes('OPENING_LINE_NOT_REMOVABLE')) return 409;

  if (
    message.includes('requires') ||
    message.includes('must be') ||
    message.includes('No lines match') ||
    // RECOUNT-CLAIM-ABANDONED-131: bad reassignment target — a validation
    // failure on caller-supplied input, not a task-state conflict.
    message.includes('not an active member') ||
    message.includes('does not have recount counting permission')
  ) {
    return 400;
  }

  if (
    message === 'PROBLEM_BIN_NOT_CONFIGURED' ||
    // SF-PROBLEM-BIN-B-S1: protected Problem Bin / quarantine custody.
    message.includes('RECOUNT_LOCATION_PROTECTED') ||
    message.includes('RECOUNT_LOCATION_INELIGIBLE') ||
    message.includes('RECOUNT_DISCOVERED_VARIANT_') ||
    message.includes('already claimed') ||
    message.includes('already resolved') ||
    message.includes('client_event_id already used') ||
    message.includes('not claimable') ||
    message.includes('different operator') ||
    message.includes('not countable') ||
    message.includes('not closable') ||
    message.includes('not yet counted') || message.includes('not yet resolved') ||
    message.includes('not in review') ||
    message.includes('not committable') ||
    // RECOUNT-CLAIM-ABANDONED-131
    message.includes('not reassignable') ||
    // #1164: opening-lines / opening-complete business rejections.
    message.includes('not an opening_inventory task') ||
    message.includes('not completable')
  ) {
    return 409;
  }

  return 500;
}

/**
 * RECOUNT-CLAIM-ABANDONED-131: a stable, machine-readable code for the one
 * case a stale open session needs to distinguish from every other 409 —
 * "this task's ownership changed out from under you" — without the frontend
 * substring-matching English error prose. Once a session is actively inside
 * a claimed/counting task, "owned by a different operator" can only mean a
 * reassignment happened (claim itself requires status='dispatched' and
 * claimed_by=null, so it can never produce this message for an
 * already-claimed task) — see inventoryRecount.service.ts's claim/count/
 * skip/close/finding gates.
 */
function recountErrorCode(message: string): string | undefined {
  if (message.includes('OPENING_VARIANT_NOT_COUNTABLE')) return 'OPENING_VARIANT_NOT_COUNTABLE';
  if (message.includes('OPENING_LINE_NOT_REMOVABLE')) return 'OPENING_LINE_NOT_REMOVABLE';
  if (message.includes('different operator')) return 'RECOUNT_OWNERSHIP_CHANGED';
  if (message.includes('RECOUNT_LOCATION_PROTECTED')) return 'RECOUNT_LOCATION_PROTECTED';
  if (message.includes('RECOUNT_LOCATION_INELIGIBLE')) return 'RECOUNT_LOCATION_INELIGIBLE';
  // INV-02: a found item that cannot be counted in this bin; the custody reason, when there is one, is the clearer code.
  const discovered = /RECOUNT_CUSTODY_[A-Z_]+/.exec(message)?.[0] ?? /RECOUNT_DISCOVERED_VARIANT_[A-Z_]+/.exec(message)?.[0];
  if (message.includes('RECOUNT_DISCOVERED_VARIANT_') && discovered) return discovered;
  // RC04-A (F12/F14): stable codes so clients never parse engineering prose.
  if (message === 'PROBLEM_BIN_NOT_CONFIGURED') return 'PROBLEM_BIN_NOT_CONFIGURED';
  if (message.includes('already resolved')) return 'RECOUNT_LINE_ALREADY_RESOLVED';
  if (message.includes('already claimed') || message.includes('not claimable')) return 'RECOUNT_TASK_NOT_CLAIMABLE';
  if (message.includes('not countable')) return 'RECOUNT_TASK_NOT_COUNTABLE';
  if (message.includes('not closable')) return 'RECOUNT_TASK_NOT_CLOSABLE';
  if (message.includes('not yet resolved') || message.includes('not yet counted')) return 'RECOUNT_LINES_UNRESOLVED';
  if (message.includes('not in review')) return 'RECOUNT_TASK_NOT_IN_REVIEW';
  if (message.includes('not committable')) return 'RECOUNT_TASK_NOT_COMMITTABLE';
  if (message.includes('requires a varianceReason') || message.includes('variance_reason is required')) return 'RECOUNT_REASON_REQUIRED';
  if (message.includes('not found')) return 'RECOUNT_NOT_FOUND';
  return undefined;
}

function respondRecountError(
  res: Response,
  operation: string,
  error: unknown,
) {
  if (respondWorkSeatError(res, error)) return res;
  if (error && typeof error === 'object' && 'errorCode' in error && 'statusCode' in error) {
    return res.status(Number(error.statusCode)).json({ error: error.errorCode, code: error.errorCode });
  }
  // GH-1372: opening correction refusals carry their own code and status.
  if (error instanceof Error && error.name === 'OpeningSupplementRefusal') {
    const { code, statusCode, message } = error as Error & { code: string; statusCode: number };
    console.warn(`[RECOUNT_${operation}_REFUSED]`, { code });
    return res.status(statusCode).json({ error: message.replace(`[${code}] `, ''), code });
  }
  // RC04-A: typed refusals carry their own code and per-line detail.
  if (error instanceof RecountRefusal) {
    console.warn(`[RECOUNT_${operation}_REFUSED]`, { code: error.code, lines: error.lines });
    return res.status(409).json({
      error: error.message,
      code: error.code,
      ...(error.lines.length ? { lines: error.lines } : {}),
    });
  }
  const message = getErrorMessage(error);
  const status = recountErrorStatus(message);
  const code = status !== 500 ? recountErrorCode(message) : undefined;

  console.error(`[RECOUNT_${operation}_FAILED]`, { error: message });

  return res.status(status).json({
    error: status === 500
      ? `Inventory recount ${operation.toLowerCase()} failed: ${message}`
      : message,
    ...(code ? { code } : {}),
  });
}

export const httpCreateRecountTask = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const {
    warehouse_id,
    scope,
    assigned_to,
    location_code,
    location_codes,
    variant_ids,
    discovered_variant_ids,
    blind,
    notes,
  } = req.body ?? {};

  /**
   * RECOUNT-WAREHOUSE-31: optional. No WMS surface fetches warehouses, and
   * almost every laSyncro shop runs one — requiring it would mean building a
   * listing endpoint purely so the UI can look up a value it never chooses
   * between. Omitted resolves to warehouses.is_default (same fallback as
   * floor-planning.controller.ts:687). Multi-warehouse shops pass it
   * explicitly; a shop with no default gets a named 400, never a guess — a
   * count run against the wrong warehouse varies every line.
   */
  if (warehouse_id !== undefined && typeof warehouse_id !== 'string') {
    return res.status(400).json({ error: 'warehouse_id must be a string' });
  }

  const scopes = ['full', 'location', 'locations', 'variant_set', 'suggested'];
  if (!scopes.includes(scope)) {
    return res.status(400).json({
      error: 'scope must be full, location, locations, variant_set, or suggested',
    });
  }

  if (scope === 'location' && !location_code) {
    return res.status(400).json({
      error: 'location_code is required when scope=location',
    });
  }

  let normalizedLocationCodes: string[] | undefined;

  if (scope === 'locations') {
    if (!Array.isArray(location_codes) || location_codes.length === 0) {
      return res.status(400).json({
        error: 'location_codes must be a non-empty array when scope=locations',
      });
    }

    if (
      !location_codes.every(
        (code: unknown) => typeof code === 'string' && code.trim().length > 0
      )
    ) {
      return res.status(400).json({
        error: 'location_codes must contain only non-empty strings when scope=locations',
      });
    }

    normalizedLocationCodes = location_codes.map((code: string) => code.trim());

    if (new Set(normalizedLocationCodes).size !== normalizedLocationCodes.length) {
      return res.status(400).json({
        error: 'location_codes must contain unique values when scope=locations',
      });
    }
  }

  if (
    scope === 'variant_set' &&
    (!Array.isArray(variant_ids) || variant_ids.length === 0)
  ) {
    return res.status(400).json({
      error: 'variant_ids must be a non-empty array when scope=variant_set',
    });
  }

  // D6: products to count in this bin although LaSyncro records none there, e.g. for a review that names no bin.
  if (
    discovered_variant_ids !== undefined &&
    (scope !== 'location' || !Array.isArray(discovered_variant_ids) || discovered_variant_ids.length === 0
      || !discovered_variant_ids.every((id: unknown) => typeof id === 'string'
        && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)))
  ) {
    return res.status(400).json({
      error: 'discovered_variant_ids must be a non-empty array of variant IDs, with scope=location',
    });
  }

  if (
    assigned_to !== undefined &&
    assigned_to !== null &&
    (!Number.isInteger(assigned_to) || assigned_to <= 0)
  ) {
    return res.status(400).json({
      error: 'assigned_to must be a positive integer or null',
    });
  }

  if (blind !== undefined && typeof blind !== 'boolean') {
    return res.status(400).json({ error: 'blind must be a boolean' });
  }
  if (blind === false) {
    return res.status(400).json({
      error: 'blind=false is not supported; recount tasks are always blind during counting',
    });
  }

  try {
    const task = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      await assertMayStartWork(trx, shopId, userId);
      if (assigned_to != null) await assertAssigneeHasSeat(trx, shopId, assigned_to);
      const created = await createRecountTask(trx, {
        shopId,
        warehouseId: warehouse_id,
        scope,
        createdBy: userId,
        assignedTo: assigned_to ?? null,
        locationCode: location_code,
        locationCodes: normalizedLocationCodes,
        variantIds: variant_ids,
        discoveredVariantIds: discovered_variant_ids,
        notes,
      });

      await writeAuditLog(trx, {
        shopId,
        operatorId: userId,
        actionType: 'recount_create',
        entityType: 'recount_task',
        entityId: created.recount_task_id,
        metadata: {
          label: created.label,
          scope,
          line_count: created.line_count,
          assigned_to: assigned_to ?? null,
        },
      });

      return created;
    });

    return res.status(201).json({ task });
  } catch (error) {
    return respondRecountError(res, 'CREATE', error);
  }
};

export const httpClaimRecountTask = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const recountTaskId = String(req.params.taskId ?? '');
  if (!recountTaskId) {
    return res.status(400).json({ error: 'taskId is required' });
  }

  if (refusedOtherTask(req, res, 'count', recountTaskId)) return;

  try {
    const claimed = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const claimed = await claimRecountTask(trx, shopId, recountTaskId, userId, req.body, req.user?.phone);
      if (claimed && claimed.replayed) return claimed;

      await writeAuditLog(trx, {
        shopId,
        operatorId: userId,
        actionType: 'recount_claim',
        entityType: 'recount_task',
        entityId: recountTaskId,
        metadata: { claimed_by: userId },
      });
      return claimed;
    });

    return res.status(200).json({
      recount_task_id: recountTaskId,
      status: 'claimed',
      ...(claimed ?? {}),
    });
  } catch (error) {
    return respondRecountError(res, 'CLAIM', error);
  }
};

/**
 * RECOUNT-CLAIM-ABANDONED-131: owner/admin-only explicit recovery for an
 * abandoned claimed/counting task. requireAction('wms:recount:reassign')
 * (wms.routes.ts) already proves the ACTING caller is owner/admin before this
 * handler runs; reassignRecountTask (service) validates the TARGET.
 */
export const httpReassignRecountTask = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  /**
   * RECOUNT-CLAIM-ABANDONED-131: explicit, independent owner/admin guard —
   * NOT a substitute for requireAction('wms:recount:reassign') (wms.routes.ts),
   * an ADDITIONAL one. requireAction resolves through the shop-configurable
   * permission map (isActionAllowed / shop_role_permissions), which a shop
   * could misconfigure to grant 'operator' this action; this check reads the
   * trusted JWT shop_roles claim directly and cannot be overridden by shop
   * config, mirroring httpListRecountTasks's `privileged` computation (same
   * file) for the same reason: variance/ownership visibility must not be
   * gateable by a client-influenced permission row.
   */
  const roles: string[] = req.user?.roles ?? [];
  const isOwnerOrAdmin = roles.includes('owner') || roles.includes('admin');
  if (!isOwnerOrAdmin) {
    return res.status(403).json({ error: 'ACTION_FORBIDDEN', action: 'wms:recount:reassign' });
  }

  const recountTaskId = String(req.params.taskId ?? '');
  if (!recountTaskId) {
    return res.status(400).json({ error: 'taskId is required' });
  }

  const targetUserId = Number(req.body?.target_user_id);
  if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
    return res.status(400).json({ error: 'target_user_id is required' });
  }

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return reassignRecountTask(trx, shopId, recountTaskId, userId, targetUserId);
    });

    return res.status(200).json({ task: result });
  } catch (error) {
    return respondRecountError(res, 'REASSIGN', error);
  }
};

export const httpPreviewSuggestedBins = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const requestedWarehouseId = String(
    req.query.warehouse_id ?? ''
  ).trim();

  try {
    const bins = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const warehouseId =
        requestedWarehouseId ||
        await resolveDefaultWarehouseId(trx, shopId);

      return previewSuggestedBins(trx, shopId, warehouseId);
    });

    return res.status(200).json({ bins });
  } catch (error) {
    return respondRecountError(res, 'READ', error);
  }
};

export const httpGetRecountLines = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const recountTaskId = String(req.params.taskId ?? '');
  if (!recountTaskId) {
    return res.status(400).json({ error: 'taskId is required' });
  }

  if (refusedOtherTask(req, res, 'count', recountTaskId)) return;

  try {
    const lines = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      const found = await getOperatorLines(trx, shopId, recountTaskId);
      if (!req.user?.phone) return found;
      // Release D: a phone may not look locations up, so its lines say which
      // scans confirm the bin. A value two locations share is left out.
      const scans = await loadUniqueLocationScans(trx, shopId, found.map((line) => line.location_code));
      return found.map((line) => ({ ...line, location_scans: scans.get(line.location_code) ?? [] }));
    });

    return res.status(200).json({ lines });
  } catch (error) {
    return respondRecountError(res, 'READ', error);
  }
};

export const httpRecordRecountLine = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const recountTaskId = String(req.params.taskId ?? '');
  const recountLineId = String(req.params.lineId ?? '');
  const { counted_quantity, count_method, scan_count, correction } = req.body ?? {};

  if (correction !== undefined && correction !== true)
    return res.status(400).json({ error: 'Invalid correction instruction' });

  if (!recountTaskId || !recountLineId) {
    return res.status(400).json({ error: 'taskId and lineId are required' });
  }

  if (!Number.isInteger(counted_quantity) || counted_quantity < 0) {
    return res.status(400).json({
      error: 'counted_quantity must be a non-negative integer',
    });
  }

  if (!['unit_scan', 'bin_quantity'].includes(count_method)) {
    return res.status(400).json({
      error: 'count_method must be unit_scan or bin_quantity',
    });
  }

  if (
    scan_count !== undefined &&
    scan_count !== null &&
    (!Number.isInteger(scan_count) || scan_count < 0)
  ) {
    return res.status(400).json({
      error: 'scan_count must be a non-negative integer',
    });
  }

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      return recordCount(trx, {
        shopId,
        recountTaskId,
        recountLineId,
        countedQuantity: counted_quantity,
        countMethod: count_method,
        scanCount: scan_count,
        correction,
        countedBy: userId,
        recovery: req.body,
        phone: req.user?.phone,
      });
    });

    /**
     * RECOUNT-BLIND-39: `...result` spread recordCount's variance onto the
     * operator response, and expected = counted - variance. Blind counting is
     * server-enforced everywhere else on this surface (getOperatorLines
     * withholds expected_quantity; see the list-route note on not letting an
     * operator request variance by asking for it). Acknowledge the write only.
     */
    return res.status(200).json({
      recount_line_id: recountLineId,
      ...('replacement_line_id' in result
        ? { replacement_line_id: result.replacement_line_id }
        : {}),
      recorded: true,
    });
  } catch (error) {
    return respondRecountError(res, 'COUNT', error);
  }
};

const SKIP_REASONS = ['bin_inaccessible', 'stock_in_motion', 'bin_not_found', 'other'];

/**
 * RECOUNT-COUNTZERO-34: resolve a line the operator could not count.
 * Mirrors httpRecordRecountLine's tenant and error handling exactly — skip is
 * the same operator, same session, same permission (wms:recount:count).
 */
export const httpSkipRecountLine = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });
  const recountTaskId = String(req.params.taskId ?? '');
  const recountLineId = String(req.params.lineId ?? '');
  const { skip_reason, notes } = req.body ?? {};

  if (!recountTaskId || !recountLineId) {
    return res.status(400).json({ error: 'taskId and lineId are required' });
  }
  if (!SKIP_REASONS.includes(skip_reason)) {
    return res.status(400).json({ error: `skip_reason must be one of: ${SKIP_REASONS.join(', ')}` });
  }
  if (notes !== undefined && notes !== null && typeof notes !== 'string') {
    return res.status(400).json({ error: 'notes must be a string' });
  }

  try {
    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return skipLine(trx, {
        shopId, recountTaskId, recountLineId,
        skipReason: skip_reason, notes, skippedBy: userId, recovery: req.body, phone: req.user?.phone,
      });
    });
    return res.status(200).json({ recount_line_id: recountLineId, skip_reason });
  } catch (error) {
    return respondRecountError(res, 'SKIP', error);
  }
};

export const httpCloseRecountTask = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const recountTaskId = String(req.params.taskId ?? '');
  if (!recountTaskId) {
    return res.status(400).json({ error: 'taskId is required' });
  }

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const closed = await closeCount(trx, shopId, recountTaskId, userId, req.body, req.user?.phone);
      // A receipt replay carries no transaction-local disposition details.
      if (!('status' in closed)) return closed.acknowledgement;
      if (closed.replayed) return 'acknowledgement' in closed ? closed.acknowledgement : closed;

      const auditResult = 'acknowledgement' in closed
        ? { status: closed.status, unresolved: closed.unresolved, skipped: closed.skipped, contested: closed.contested, replayed: closed.replayed }
        : closed;
      if (auditResult.status === 'committed') {
        await finalizeFulfillmentReconciliationRecount(
          trx,
          {
            shopId,
            recountTaskId,
            resolvedBy: userId,
          }
        );
      }

      await writeAuditLog(trx, {
        shopId,
        operatorId: userId,
        actionType: 'recount_close',
        entityType: 'recount_task',
        entityId: recountTaskId,
        metadata: auditResult,
      });

      return 'acknowledgement' in closed ? closed.acknowledgement : closed;
    });

    return res.status(200).json(result);
  } catch (error) {
    return respondRecountError(res, 'CLOSE', error);
  }
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * #1164: opening_inventory discovery. The task owns the physical location
 * (frozen scope_location_code) and the server owns expected_quantity, never returned, so
 * only the variant is read from the body — any client location_code has no
 * authority. Purpose, claimant, tenant variant and retry reuse are enforced
 * by addOpeningInventoryRecountLine.
 */
export const httpAddOpeningInventoryLine = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const recountTaskId = String(req.params.taskId ?? '');
  const { lasyncro_variant_id } = req.body ?? {};

  if (!recountTaskId) {
    return res.status(400).json({ error: 'taskId is required' });
  }

  if (typeof lasyncro_variant_id !== 'string' || !UUID_PATTERN.test(lasyncro_variant_id)) {
    return res.status(400).json({ error: 'lasyncro_variant_id must be a valid UUID' });
  }

  try {
    const line = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      return addOpeningInventoryRecountLine(trx, {
        shopId,
        recountTaskId,
        lasyncroVariantId: lasyncro_variant_id,
        addedBy: userId,
      });
    });

    /**
     * RECOUNT-BLIND-39 applied to discovery: rediscovery can return a
     * bootstrapped line whose expected_quantity is non-zero. Return identity
     * only; the stored expectation stays internal for settlement/comparison.
     */
    return res.status(200).json({
      line: {
        recount_line_id: line.recount_line_id,
        lasyncro_variant_id: line.lasyncro_variant_id,
        location_code: line.location_code,
      },
    });
  } catch (error) {
    return respondRecountError(res, 'OPENING_LINE', error);
  }
};

/**
 * SF-L2.8 QTY-03: remove an unsaved opening selection. Same count RBAC as
 * opening-lines; purpose, countable status, claimant ownership and
 * "never recorded" are enforced in the service under the task lock.
 */
export const httpRemoveOpeningInventoryLine = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const recountTaskId = String(req.params.taskId ?? '');
  const recountLineId = String(req.params.lineId ?? '');
  if (!recountTaskId || !UUID_PATTERN.test(recountLineId)) {
    return res.status(400).json({ error: 'lineId must be a valid UUID' });
  }

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return removeOpeningInventoryRecountLine(trx, { shopId, recountTaskId, recountLineId, removedBy: userId, claimGeneration: req.body?.claim_generation });
    });
    return res.status(200).json(result);
  } catch (error) {
    return respondRecountError(res, 'OPENING_LINE_REMOVE', error);
  }
};

const OPENING_CATALOGUE_DEFAULT_LIMIT = 100;
const OPENING_CATALOGUE_MAX_LIMIT = 200;
const OPENING_CATALOGUE_MAX_QUERY = 200;

/**
 * L2.8: countable catalogue for the claimant of an opening task (OC-01/02/10,
 * U1.1, U1.2, U2). Browsable with no query; any query length matches. Blind:
 * identity, product status and a Shopify-compatibility warning only.
 */
export const httpGetOpeningInventoryCatalogue = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const recountTaskId = String(req.params.taskId ?? '');
  if (!UUID_PATTERN.test(recountTaskId)) {
    return res.status(400).json({ error: 'taskId must be a valid UUID' });
  }

  const rawQuery = req.query.q;
  if (rawQuery !== undefined && typeof rawQuery !== 'string') {
    return res.status(400).json({ error: 'q must be a string' });
  }
  const query = (rawQuery ?? '').slice(0, OPENING_CATALOGUE_MAX_QUERY);

  const limit = req.query.limit === undefined ? OPENING_CATALOGUE_DEFAULT_LIMIT : Number(req.query.limit);
  const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
  if (!Number.isInteger(limit) || limit < 1 || limit > OPENING_CATALOGUE_MAX_LIMIT) {
    return res.status(400).json({ error: `limit must be an integer from 1 to ${OPENING_CATALOGUE_MAX_LIMIT}` });
  }
  if (!Number.isInteger(offset) || offset < 0) {
    return res.status(400).json({ error: 'offset must be a non-negative integer' });
  }

  try {
    const catalogue = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return listOpeningInventoryCountCatalogue(trx, {
        shopId,
        recountTaskId,
        actorId: userId,
        query,
        limit,
        offset,
      });
    });
    return res.status(200).json(catalogue);
  } catch (error) {
    return respondRecountError(res, 'OPENING_CATALOGUE', error);
  }
};

/**
 * GH-1372: identity capture for a labelled opening correction. Same count RBAC
 * as opening-complete; claimant, claim generation and task status are enforced
 * in the service under its locks.
 */
async function handleOpeningIdentity(req: Request, res: Response, step: 'scan' | 'seal') {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const recountTaskId = String(req.params.taskId ?? '');
  const recountLineId = String(req.params.lineId ?? '');
  const { claim_generation, scanned_value } = req.body ?? {};
  if (!UUID_PATTERN.test(recountTaskId) || !UUID_PATTERN.test(recountLineId)
    || typeof claim_generation !== 'string' || !UUID_PATTERN.test(claim_generation)) {
    return res.status(400).json({ error: 'taskId, lineId and claim_generation must be valid UUIDs' });
  }
  if (step === 'scan' && (typeof scanned_value !== 'string' || !scanned_value || scanned_value.length > 255)) {
    return res.status(400).json({ error: 'scanned_value is required' });
  }

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      const line = await trx('inventory_recount_lines')
        .where({ shop_id: shopId, recount_line_id: recountLineId, recount_task_id: recountTaskId })
        .first('recount_line_id');
      if (!line) return null;
      const actor = { shopId, recountLineId, claimGeneration: claim_generation };
      return step === 'scan'
        ? recordOpeningSupplementUnitScan(trx, { ...actor, scannedValue: scanned_value, scannedBy: userId })
        : sealOpeningSupplementIdentityCapture(trx, { ...actor, declaredBy: userId });
    });
    if (!result) return res.status(404).json({ error: 'Recount line not found' });
    return res.status(200).json(result);
  } catch (error) {
    return respondRecountError(res, 'OPENING_IDENTITY', error);
  }
}

export const httpRecordOpeningIdentityScan = (req: Request, res: Response) =>
  handleOpeningIdentity(req, res, 'scan');
export const httpSealOpeningIdentityCapture = (req: Request, res: Response) =>
  handleOpeningIdentity(req, res, 'seal');

/**
 * #1164: opening_inventory bin settlement — the physical-truth boundary for
 * initial inventory. Generic /close and /commit are unchanged; settlement
 * and committed-bin replay live in completeOpeningInventoryBin.
 */
export const httpCompleteOpeningInventoryBin = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const recountTaskId = String(req.params.taskId ?? '');
  if (!recountTaskId) {
    return res.status(400).json({ error: 'taskId is required' });
  }

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      return completeOpeningInventoryBin(trx, shopId, recountTaskId, userId, req.body?.claim_generation);
    });

    return res.status(200).json(result);
  } catch (error) {
    return respondRecountError(res, 'OPENING_COMPLETE', error);
  }
};

export const httpReviewRecountLine = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const recountTaskId = String(req.params.taskId ?? '');
  const recountLineId = String(req.params.lineId ?? '');
  const { decision, variance_reason, notes } = req.body ?? {};

  if (!recountTaskId || !recountLineId) {
    return res.status(400).json({ error: 'taskId and lineId are required' });
  }

  if (!['accept', 'recount', 'escalate'].includes(decision)) {
    return res.status(400).json({
      error: 'decision must be accept, recount, or escalate',
    });
  }

  const reasons = [
    'unrecorded_external_workflow',
    'shrinkage',
    'damage',
    'misplaced_stock',
    'count_error',
    'unknown',
  ];

  if (
    variance_reason !== undefined &&
    variance_reason !== null &&
    !reasons.includes(variance_reason)
  ) {
    return res.status(400).json({ error: 'variance_reason is invalid' });
  }

  if (decision === 'accept' && !variance_reason) {
    return res.status(400).json({
      error: 'variance_reason is required when decision=accept',
    });
  }

  try {
    const reviewed = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const outcome = await reviewLine(trx, {
        shopId,
        recountTaskId,
        recountLineId,
        decision,
        varianceReason: variance_reason,
        notes,
        reviewedBy: userId,
      });

      // RC04-A: an idempotent escalation replay records nothing new.
      if (!outcome.replayed) {
        await writeAuditLog(trx, {
          shopId,
          operatorId: userId,
          actionType: 'recount_line_review',
          entityType: 'recount_line',
          entityId: recountLineId,
          metadata: {
            recount_task_id: recountTaskId,
            decision,
            variance_reason: variance_reason ?? null,
          },
        });
      }
      return outcome;
    });

    return res.status(200).json({
      recount_line_id: recountLineId,
      reviewed: true,
      replayed: reviewed.replayed,
      ...(reviewed.problem_task_id ? { problem_task_id: reviewed.problem_task_id } : {}),
    });
  } catch (error) {
    return respondRecountError(res, 'REVIEW', error);
  }
};

export const httpCommitRecountTask = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const recountTaskId = String(req.params.taskId ?? '');
  if (!recountTaskId) {
    return res.status(400).json({ error: 'taskId is required' });
  }

  try {
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const committed = await commitRecount(
        trx,
        shopId,
        recountTaskId,
        userId
      );

      // RC04-A: a replay of an already-committed task wrote nothing new.
      if (!committed.replayed) {
        await finalizeFulfillmentReconciliationRecount(
          trx,
          {
            shopId,
            recountTaskId,
            resolvedBy: userId,
          }
        );
      }

      return committed;
    });

    return res.status(200).json(result);
  } catch (error) {
    return respondRecountError(res, 'COMMIT', error);
  }
};

/**
 * RC04-A — GET /api/v1/wms/recount-tasks/:taskId/review-lines
 * Owner/admin review data (route: requireAction('wms:recount:review')).
 * The operator line read (httpGetRecountLines) stays blind.
 */
export const httpGetRecountReviewLines = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });
  const recountTaskId = String(req.params.taskId ?? '');
  if (!recountTaskId) return res.status(400).json({ error: 'taskId is required' });
  try {
    const review = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return getReviewLines(trx, shopId, recountTaskId);
    });
    return res.status(200).json(review);
  } catch (error) {
    return respondRecountError(res, 'REVIEW_READ', error);
  }
};

/**
 * D6 — POST /api/v1/wms/reconciliation-reviews/:conflictId/count
 * The count of the bins a stock review names. Repeating it returns the same count.
 */
export const httpCountReconciliationReview = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });
  const conflictId = String(req.params.conflictId ?? '');
  if (!UUID_PATTERN.test(conflictId)) return res.status(400).json({ error: 'conflictId must be a valid UUID' });
  try {
    const count = await withTenant(shopId, async (trx) => {
      const { recountTaskId } = await requestFulfillmentReconciliationRecount(trx, { shopId, conflictId, requestedBy: userId });
      return trx('inventory_recount_tasks').where({ shop_id: shopId, recount_task_id: recountTaskId }).first('recount_task_id', 'status');
    });
    return res.status(200).json(count);
  } catch (error) {
    if (getErrorMessage(error).startsWith('[FULFILLMENT_RECONCILIATION_RECOUNT]')) {
      const missing = getErrorMessage(error).includes('not found');
      const code = missing ? 'RECONCILIATION_REVIEW_NOT_FOUND' : 'RECONCILIATION_COUNT_UNAVAILABLE';
      return res.status(missing ? 404 : 409).json({ error: code, code });
    }
    return respondRecountError(res, 'REVIEW_COUNT', error);
  }
};

/**
 * D6 — POST /api/v1/wms/recount-tasks/:taskId/lines/:lineId/shopify-check
 * Compares a correction that was not sent with Shopify's quantity now. Never writes to Shopify.
 */
export const httpCheckRecountShopifyQuantity = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });
  const recountTaskId = String(req.params.taskId ?? '');
  const recountLineId = String(req.params.lineId ?? '');
  if (!UUID_PATTERN.test(recountTaskId) || !UUID_PATTERN.test(recountLineId)) {
    return res.status(400).json({ error: 'taskId and lineId must be valid UUIDs' });
  }
  try {
    return res.status(200).json(await checkShopifyStock({ shopId, recountTaskId, recountLineId, userId }));
  } catch (error) {
    return respondRecountError(res, 'SHOPIFY_CHECK', error);
  }
};

/**
 * GET /api/v1/wms/recount-tasks?status=claimed,counting
 *
 * Privilege is derived from the JWT's shop_roles, not from a client flag —
 * an operator must not be able to request variance data by asking for it.
 */
export async function httpListRecountTasks(req: Request, res: Response) {
  try {
    const shopId = req.user?.shopId;
    const userId = req.user?.userId;
    const roles: string[] = req.user?.roles ?? [];

    if (!shopId || !userId) {
      return res.status(401).json({ error: 'UNAUTHENTICATED' });
    }

    // GH-1392: a phone gets the worker's view whatever the role, without opening inventory, and a one-task phone
    // only its own task.
    const phone = req.user?.phone;
    const privileged = !phone && (roles.includes('owner') || roles.includes('admin'));

    const statusParam = String(req.query.status ?? '').trim();
    const statuses = statusParam
      ? statusParam.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;

    const tasks = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      const listed = await listRecountTasks(trx, { shopId, userId, privileged, statuses });
      if (!phone) return listed;
      const { scope } = phone;
      return listed.filter((task) => task.purpose !== 'opening_inventory' &&
        (scope.type === 'all' || (scope.taskType === 'count' && scope.taskId.toLowerCase() === task.recount_task_id)));
    });

    return res.status(200).json({ tasks });
  } catch (error) {
    return respondRecountError(res, 'LIST', error);
  }
}

const RECOUNT_FINDING_TYPES: RecountFindingType[] = [
  'unexpected_item',
  'product_defect',
  'packaging_defect',
];

export async function httpCreateRecountFinding(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;

  if (!shopId || !userId) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const recountTaskId = String(req.params.taskId ?? '');
  const {
    client_event_id,
    recount_line_id,
    lasyncro_variant_id,
    location_code,
    finding_type,
    quantity,
    notes,
  } = req.body ?? {};

  if (!recountTaskId) {
    return res.status(400).json({ error: 'taskId is required' });
  }

  if (
    typeof lasyncro_variant_id !== 'string' ||
    !lasyncro_variant_id ||
    typeof location_code !== 'string' ||
    !location_code ||
    !RECOUNT_FINDING_TYPES.includes(finding_type)
  ) {
    return res.status(400).json({
      error:
        'lasyncro_variant_id, location_code, and a valid finding_type are required',
    });
  }

  if (
    typeof client_event_id !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      client_event_id
    )
  ) {
    return res.status(400).json({
      error: 'client_event_id must be a valid UUID',
    });
  }

  if (!Number.isSafeInteger(quantity) || quantity <= 0) {
    return res.status(400).json({
      error: 'quantity must be a positive whole number',
    });
  }

  if (
    recount_line_id !== undefined &&
    recount_line_id !== null &&
    typeof recount_line_id !== 'string'
  ) {
    return res.status(400).json({
      error: 'recount_line_id must be a string when provided',
    });
  }

  if (notes !== undefined && notes !== null && typeof notes !== 'string') {
    return res.status(400).json({
      error: 'notes must be a string when provided',
    });
  }

  try {
    const finding = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      return createRecountFinding(trx, {
        shopId,
        recountTaskId,
        reportedBy: userId,
        recovery: req.body,
        phone: req.user?.phone,
        finding: {
          clientEventId: client_event_id,
          recountLineId: recount_line_id ?? null,
          lasyncroVariantId: lasyncro_variant_id,
          locationCode: location_code,
          findingType: finding_type,
          quantity,
          notes,
        },
      });
    });

    return res.status(201).json({ finding });
  } catch (error) {
    return respondRecountError(res, 'FINDING', error);
  }
}

export async function httpListRecountFindings(req: Request, res: Response) {
  const shopId = req.user?.shopId;

  if (!shopId) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const recountTaskId = String(req.params.taskId ?? '');

  if (!recountTaskId) {
    return res.status(400).json({ error: 'taskId is required' });
  }

  try {
    const findings = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      return listRecountFindings(trx, shopId, recountTaskId);
    });

    return res.status(200).json({ findings });
  } catch (error) {
    return respondRecountError(res, 'FINDING_LIST', error);
  }
}


/** Own-operation recovery keeps authentication and active membership but grants
 * no counting authority. GET is explicitly read-only; POST only closes identity. */
export async function httpRecountOperationOutcome(req: Request, res: Response) {
  const shopId = req.user?.shopId, actorId = req.user?.userId;
  if (!shopId || !actorId) return res.status(401).json({ error: 'Unauthorized' });
  if (refusedOtherTask(req, res, 'count', req.params.taskId)) return;
  res.setHeader('Cache-Control', 'no-store');
  try {
    const outcome = await db.transaction(async trx => {
      await trx.raw('SET TRANSACTION READ ONLY');
      await trx.raw("SELECT set_config('app.current_tenant', ?, true)", [String(shopId)]);
      return readRecountOperationOutcome(trx, shopId, actorId, String(req.params.taskId), String(req.params.operationId));
    });
    return res.json(outcome);
  } catch (error) { return respondRecountError(res, 'RECOVERY', error); }
}

export async function httpResolveRecountOperation(req: Request, res: Response) {
  const shopId = req.user?.shopId, actorId = req.user?.userId;
  if (!shopId || !actorId) return res.status(401).json({ error: 'Unauthorized' });
  if (refusedOtherTask(req, res, 'count', req.params.taskId)) return;
  res.setHeader('Cache-Control', 'no-store');
  try {
    const body = parseRecountRecoveryRequest(req.body);
    if (body.task_id !== String(req.params.taskId).toLowerCase() || body.operation_id !== String(req.params.operationId).toLowerCase()) {
      return res.status(400).json({ error: 'RECOUNT_INVALID_RECOVERY_REQUEST' });
    }
    const outcome = await withTenant(shopId, trx => resolveRecountOperation(trx, shopId, actorId, body));
    return res.json(outcome);
  } catch (error) { return respondRecountError(res, 'RECOVERY', error); }
}

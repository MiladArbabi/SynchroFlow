// apps/backend/src/api/wms/openingInventoryCutover.controller.ts
import { Request, Response } from 'express';
import { withTenant } from '@lasyncro/backend-core/db.js';
import { respondWorkSeatError } from '../../services/billing/workSeat.service.js';
import { startShopOpeningInventory } from '../../services/wms/shopifyOpeningInventorySnapshot.service.js';
import {
  createOpeningInventorySupplement,
  OpeningSupplementRefusal,
} from '../../services/wms/inventoryRecount.service.js';
import {
  classifyOpeningInventoryCutoverError,
  getOpeningInventoryCutoverView,
  type OpeningInventoryCutoverErrorCode,
} from '../../services/wms/openingInventoryCutover.service.js';
import { createOpeningInventoryCutoverGeneration, getOpeningInventoryPublicationPreview } from '../../services/wms/openingInventoryCutoverGeneration.service.js';
import { advanceOpeningInventoryCutoverExecution } from '../../services/wms/openingInventoryCutoverExecution.service.js';

/**
 * Opening inventory cutover HTTP boundary (4b-2b GRILL-03).
 *
 * Thin by design. GH-1179 E06: approval creates (or replays / regenerates)
 * the immutable Slice-D generation, which owns owner/admin membership,
 * readiness, explicit physical-truth acceptance and the absolute on_hand CAS
 * requests; the Slice-E orchestrator then advances it (execution, ambiguity
 * recovery, convergence and the completion marker). The legacy delta cutover
 * is no longer reachable from this route. This controller only:
 *   - takes shop/user identity exclusively from req.user;
 *   - validates explicit publication consent and the reviewed comparison token;
 *   - maps the service's public error classification to HTTP status.
 * Any other body field (shop/user/role/delta/location/variants) is ignored.
 * GH-1156 adds the thin start bridge; #1164 gives it exactly one client input,
 * the explicit assigned_to operator. Identity, scope and economics remain
 * server-authoritative there too.
 */

const CUTOVER_ERROR_STATUS: Record<OpeningInventoryCutoverErrorCode, number> = {
  OPENING_CUTOVER_FORBIDDEN: 403,
  OPENING_CUTOVER_NOT_READY: 409,
  OPENING_CUTOVER_ACCEPTANCE_REQUIRED: 409,
  OPENING_CUTOVER_PREFLIGHT: 409,
  OPENING_CUTOVER_LOCATION: 409,
  OPENING_CUTOVER_IDENTITY: 409,
  OPENING_CUTOVER_INVENTORY_SETUP: 409,
  OPENING_CUTOVER_SHOPIFY: 502,
  OPENING_CUTOVER_EXECUTE: 502,
  OPENING_CUTOVER_INTERNAL: 500,
};

async function respondCutoverError(
  res: Response,
  operation: 'READ' | 'APPROVE',
  error: unknown,
  shopId?: number
) {
  const message = error instanceof Error ? error.message : String(error);

  // Shared pure classifier: only a leading stable prefix is authoritative,
  // and raw provider/runtime text never reaches the response body.
  const publicError = classifyOpeningInventoryCutoverError(error);

  console.error(`[OPENING_CUTOVER_${operation}_FAILED]`, { error: message });

  if (operation === 'READ') {
    return res.status(500).json({
      code: 'OPENING_CUTOVER_INTERNAL',
      error: 'Opening inventory progress could not be loaded',
    });
  }

  return res.status(CUTOVER_ERROR_STATUS[publicError.code]).json({
    code: publicError.code,
    error: publicError.message,
    ...(publicError.affected && shopId ? { affected: await describeSetupAffected(shopId, publicError.affected) } : {}),
  });
}

/**
 * L2.8 U1.3: name each affected product for the merchant. Identity only, read
 * under the caller's tenant; never a quantity.
 */
async function describeSetupAffected(
  shopId: number,
  affected: NonNullable<ReturnType<typeof classifyOpeningInventoryCutoverError>['affected']>
) {
  const rows = await withTenant(shopId, (trx) =>
    trx('variants as v')
      .join('products as p', function joinProduct() {
        this.on('p.lasyncro_product_id', '=', 'v.lasyncro_product_id').andOn('p.shop_id', '=', 'v.shop_id');
      })
      .where('v.shop_id', shopId)
      .whereIn('v.lasyncro_variant_id', affected.map((row) => row.lasyncro_variant_id))
      .select('v.lasyncro_variant_id', 'p.title as product_title', 'v.title as variant_title', 'v.sku')
  );
  const byId = new Map(rows.map((row: any) => [String(row.lasyncro_variant_id), row]));
  return affected.map((row) => {
    const identity: any = byId.get(row.lasyncro_variant_id);
    return {
      lasyncro_variant_id: row.lasyncro_variant_id,
      issue: row.issue,
      product_title: identity?.product_title ?? null,
      variant_title: identity?.variant_title ?? null,
      sku: identity?.sku ?? null,
    };
  });
}

export const httpGetOpeningInventoryProgress = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const view = await getOpeningInventoryCutoverView(Number(shopId));
    if (view.progress.all_bins_settled && !view.shopify_synced_at && view.cutover?.status !== 'complete') {
      try {
        const comparison = await getOpeningInventoryPublicationPreview(Number(shopId), Number(userId));
        const differences = comparison.lines.filter(line => line.proposed_adjustment !== 0).map(line => ({
          lasyncro_variant_id: line.lasyncro_variant_id, expected_quantity: line.current_shopify_quantity,
          observed_quantity: line.physical_quantity, delta: line.proposed_adjustment,
        }));
        return res.json({ ...view, comparison, progress: { ...view.progress,
          state: differences.length ? 'review_required' : 'ready_for_cutover', differences, difference_count: differences.length } });
      } catch (comparisonError) {
        // Missing/forbidden/provider evidence is never a zero-valued comparison.
        // Only the stable classified code is exposed so the UI can state the cause.
        const classified = classifyOpeningInventoryCutoverError(comparisonError);
        const affected = classified.affected
          ? await describeSetupAffected(Number(shopId), classified.affected)
          : undefined;
        return res.json({ ...view, comparison: { status: 'unavailable', reason: classified.code, token: null, resume: false, lines: [],
          ...(affected ? { affected } : {}) } });
      }
    }
    return res.json(view);
  } catch (error) {
    return respondCutoverError(res, 'READ', error);
  }
};

/**
 * GH-1156: merchant bridge from `not_started` to the canonical shop-wide
 * opening start. startShopOpeningInventory() owns the v2 bootstrap check, the
 * frozen bin cohort, the snapshot anchor and replay (an already-started shop
 * returns its existing progress, never reassigned). GH-1179: it also owns its
 * transactions, because counting may only begin after a complete Shopify
 * on_hand snapshot of the mapped Location is read outside any transaction.
 *
 * #1164: the only client input is `assigned_to`, a required positive integer
 * user id naming the operator the cohort is dispatched to; the service
 * validates it against active shop membership and recount-count permission.
 * Shop and creator identity come from req.user; warehouse, bins, cohort and
 * quantities are never client input, and any other body field is ignored.
 *
 * Service rejections are classified only by their leading prefix —
 * [OPENING_RECOUNT_SHOP_ASSIGNEE] (400), [OPENING_RECOUNT_SHOP_START] (409),
 * [OPENING_START_IN_PROGRESS] (409) and [OPENING_START_SHOPIFY_FAILED] (502) —
 * and raw service/provider text never reaches the response body.
 */
const OPENING_START_INVALID_REQUEST_MESSAGE =
  'Choose an operator before starting the opening count.';
const OPENING_START_INVALID_ASSIGNEE_MESSAGE =
  'The selected operator cannot perform inventory counts.';
const OPENING_START_REJECTED_MESSAGE =
  'The opening count could not be started. Check that your warehouse has active bins, then try again.';
const OPENING_START_INTERNAL_MESSAGE =
  'The opening count could not be started. Try again.';
const OPENING_START_IN_PROGRESS_MESSAGE =
  'Opening inventory is already preparing. Try again shortly.';
const OPENING_START_SHOPIFY_FAILED_MESSAGE =
  'Shopify inventory could not be read for your warehouse location. Try again.';

export const httpStartOpeningInventoryReconciliation = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const body = (req.body ?? {}) as Record<string, unknown>;
  const assignedTo = body.assigned_to;

  // #1164: initial Opening Inventory is explicitly dispatched to one
  // concrete operator. Unlike ordinary recount creation, first-claim
  // assignment is not valid for this one-time reconciliation program.
  if (
    typeof assignedTo !== 'number' ||
    !Number.isInteger(assignedTo) ||
    assignedTo <= 0
  ) {
    return res.status(400).json({
      code: 'OPENING_START_INVALID_REQUEST',
      error: OPENING_START_INVALID_REQUEST_MESSAGE,
    });
  }

  try {
    const progress = await startShopOpeningInventory({
      shopId: Number(shopId),
      createdBy: Number(userId),
      assignedTo,
    });
    return res.json(progress);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (respondWorkSeatError(res, error)) return res;
    console.error('[OPENING_START_FAILED]', { error: message });

    if (message.startsWith('[OPENING_RECOUNT_SHOP_ASSIGNEE]')) {
      return res.status(400).json({
        code: 'OPENING_START_INVALID_ASSIGNEE',
        error: OPENING_START_INVALID_ASSIGNEE_MESSAGE,
      });
    }

    if (message.startsWith('[OPENING_RECOUNT_SHOP_START]')) {
      return res.status(409).json({
        code: 'OPENING_START_REJECTED',
        error: OPENING_START_REJECTED_MESSAGE,
      });
    }

    if (message.startsWith('[OPENING_START_IN_PROGRESS]')) {
      return res.status(409).json({
        code: 'OPENING_START_IN_PROGRESS',
        error: OPENING_START_IN_PROGRESS_MESSAGE,
      });
    }

    if (message.startsWith('[OPENING_START_SHOPIFY_FAILED]')) {
      return res.status(502).json({
        code: 'OPENING_START_SHOPIFY_FAILED',
        error: OPENING_START_SHOPIFY_FAILED_MESSAGE,
      });
    }

    return res.status(500).json({
      code: 'OPENING_START_INTERNAL',
      error: OPENING_START_INTERNAL_MESSAGE,
    });
  }
};

/**
 * GH-1372 C1/C2 — merchant "Correct opening count" bridge.
 *
 * Thin by design, exactly like the start bridge. The service authority owns
 * owner/admin authorization (D1), the pre-sync boundary, the in-flight and
 * converged refusals (C4), tenancy, the one-open-task-per-bin fence and replay.
 * The only client inputs are the bin to correct and the operator it is
 * dispatched to; shop and requester identity come from req.user, and the
 * supplemented original, lineage and quantities are never client input.
 *
 * Refusals surface as the service's stable code plus merchant-readable text.
 * Raw service text never reaches the response body.
 */
const OPENING_SUPPLEMENT_MESSAGES: Record<string, string> = {
  OPENING_SUPPLEMENT_FORBIDDEN:
    'Only an owner or admin can start an opening count correction.',
  OPENING_SUPPLEMENT_ASSIGNEE_INVALID:
    'The selected operator cannot count inventory. Choose someone who can.',
  OPENING_SUPPLEMENT_LOCATION:
    'That bin is not an active stock location in your warehouse.',
  OPENING_SUPPLEMENT_NOT_STARTED:
    'The opening count has not started yet. Start it before correcting a bin.',
  OPENING_SUPPLEMENT_SYNC_IN_PROGRESS:
    'The opening inventory sync is in progress. Wait for it to finish, then correct the bin.',
  OPENING_SUPPLEMENT_AFTER_SYNC:
    'Opening inventory is already synced with Shopify. Use Reconcile Inventory to correct stock.',
};

const OPENING_SUPPLEMENT_INVALID_LOCATION_MESSAGE =
  'Choose the bin to correct.';
const OPENING_SUPPLEMENT_INVALID_ASSIGNEE_MESSAGE =
  'Choose an operator to carry out the correction count.';
const OPENING_SUPPLEMENT_INTERNAL_MESSAGE =
  'The opening count correction could not be started. Try again.';

export const httpCreateOpeningInventorySupplement = async (
  req: Request,
  res: Response
) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const body = (req.body ?? {}) as Record<string, unknown>;
  const locationCode =
    typeof body.location_code === 'string' ? body.location_code.trim() : '';
  const assignedTo = body.assigned_to;

  if (!locationCode) {
    return res.status(400).json({
      code: 'OPENING_SUPPLEMENT_INVALID_REQUEST',
      error: OPENING_SUPPLEMENT_INVALID_LOCATION_MESSAGE,
    });
  }

  // Like the initial cohort, a correction count is dispatched to one concrete
  // operator: first-claim assignment is not valid for this program.
  if (
    typeof assignedTo !== 'number' ||
    !Number.isInteger(assignedTo) ||
    assignedTo <= 0
  ) {
    return res.status(400).json({
      code: 'OPENING_SUPPLEMENT_INVALID_ASSIGNEE',
      error: OPENING_SUPPLEMENT_INVALID_ASSIGNEE_MESSAGE,
    });
  }

  try {
    const supplement = await withTenant(Number(shopId), (trx) =>
      createOpeningInventorySupplement(trx, {
        shopId: Number(shopId),
        locationCode,
        requestedBy: Number(userId),
        assignedTo,
      })
    );
    return res.json(supplement);
  } catch (error) {
    if (respondWorkSeatError(res, error)) return res;
    if (error instanceof OpeningSupplementRefusal) {
      console.info('[OPENING_SUPPLEMENT_REFUSED]', {
        shopId: Number(shopId),
        locationCode,
        code: error.code,
      });
      return res.status(error.statusCode).json({
        code: error.code,
        error:
          OPENING_SUPPLEMENT_MESSAGES[error.code] ??
          OPENING_SUPPLEMENT_INTERNAL_MESSAGE,
      });
    }

    const message = error instanceof Error ? error.message : String(error);
    console.error('[OPENING_SUPPLEMENT_FAILED]', { error: message });
    return res.status(500).json({
      code: 'OPENING_SUPPLEMENT_INTERNAL',
      error: OPENING_SUPPLEMENT_INTERNAL_MESSAGE,
    });
  }
};

export const httpApproveOpeningInventoryCutover = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const body = (req.body ?? {}) as Record<string, unknown>;

  if (
    Object.prototype.hasOwnProperty.call(body, 'accept_physical_truth') &&
    typeof body.accept_physical_truth !== 'boolean'
  ) {
    return res.status(400).json({
      code: 'OPENING_CUTOVER_INVALID_REQUEST',
      error: 'accept_physical_truth must be a boolean when provided',
    });
  }

  if (body.accept_physical_truth !== true) {
    return res.status(409).json({ code: 'OPENING_CUTOVER_ACCEPTANCE_REQUIRED', error: 'Explicit publication approval is required' });
  }
  if (body.comparison_token !== undefined && typeof body.comparison_token !== 'string') {
    return res.status(400).json({ code: 'OPENING_CUTOVER_INVALID_REQUEST', error: 'comparison_token must be a string' });
  }

  try {
    const generation = await createOpeningInventoryCutoverGeneration({
      shopId: Number(shopId),
      actingUserId: Number(userId),
      acceptPhysicalTruth: true,
      requireComparison: true,
      comparisonToken: typeof body.comparison_token === 'string' ? body.comparison_token : undefined,
    });

    // Advances only THIS generation. Drift discovered here ends this request
    // (requires_regeneration); a fresh N+1 needs a new approval request.
    await advanceOpeningInventoryCutoverExecution({
      shopId: Number(shopId),
      generationId: String(generation.generation_id),
    });

    // Durable outcomes (complete / executing / failed) are a compatible
    // cutover snapshot, never an error.
    const view = await getOpeningInventoryCutoverView(Number(shopId));
    return res.json(view.cutover);
  } catch (error) {
    return respondCutoverError(res, 'APPROVE', error, Number(req.user?.shopId));
  }
};

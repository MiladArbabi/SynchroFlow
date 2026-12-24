// apps/backend/src/services/wms/shopifyRecountCorrectionSync.service.ts
import crypto from 'crypto';
import type { Knex } from 'knex';
import { withTenant } from '@lasyncro/backend-core/db.js';
import { resolveShopifyAdminCredentialForConsumer } from '../shopify/shopifyAdminCredentialConsumer.service.js';
import { correctionIsUnderReview, reductionMayRepeat } from './fulfillmentStockEvidence.service.js';
import { RECOVERY_INVENTORY_ADJUST_MUTATION, requestSha256, type RecoveryShopifyClient } from './shopifyRecoveryInventorySync.service.js';

/**
 * SF-SCAN-ACT-01 RC04-A — durable Shopify publication INTENT for committed
 * recount corrections (OD1). RC04-B dispatch follows the canonical I4
 * frozen-request, lease, credential and bounded-recovery contract. The separate
 * supervised worker always runs (bootstrap/workers.ts).
 *
 * Classification happens inside commitRecount's transaction while it holds the
 * opening-cutover advisory lock:
 *   pending          completion marker + exactly one converged execution and
 *                    the correction's warehouse is that baseline's warehouse.
 *                    Once the marker is set, cutover preflight only replays
 *                    (openingInventoryCutoverGeneration.service.ts), so no later
 *                    freeze can include this correction.
 *   held_no_baseline anything else. Inclusion in a future freeze cannot be
 *                    proven, so the row is never published or skipped
 *                    automatically (RC04-A clarification 2). It stays visible.
 *                    D6: also a correction that may be about a fulfillment under
 *                    review (FULFILLMENT_REVIEW), which Shopify already counted.
 *
 * D6: a pending REDUCTION waits while an order placed before the count is not
 * settled, and is not published at all once such an order ends in a review.
 */

export const RECOUNT_CORRECTION_SYNCS = 'shopify_recount_correction_syncs';

export type CorrectionPublicationBaseline =
  | { kind: 'valid'; generationId: string; warehouseId: string }
  | { kind: 'held'; holdReason: 'NO_CONVERGED_CUTOVER' | 'MARKER_WITHOUT_CONVERGED_GENERATION' };

export function recountCorrectionSyncIdentity(shopId: number, correctionMovementId: string) {
  return {
    idempotencyKey: `lasyncro:recount-correction:${shopId}:${correctionMovementId}`,
    referenceDocumentUri: `gid://lasyncro/RecountCorrection/shop-${shopId}-movement-${correctionMovementId}`,
  };
}

/** Caller holds the opening-cutover advisory lock (commitRecount does). */
export async function readCorrectionPublicationBaseline(
  trx: Knex.Transaction,
  shopId: number,
): Promise<CorrectionPublicationBaseline> {
  const settings = await trx('shop_wms_settings')
    .where({ shop_id: shopId })
    .first('opening_inventory_shopify_synced_at');
  if (!settings?.opening_inventory_shopify_synced_at) {
    return { kind: 'held', holdReason: 'NO_CONVERGED_CUTOVER' };
  }
  const converged = await trx('opening_inventory_cutover_executions as e')
    .join('opening_inventory_cutover_generations as g', function joinGeneration() {
      this.on('g.generation_id', '=', 'e.generation_id').andOn('g.shop_id', '=', 'e.shop_id');
    })
    .where({ 'e.shop_id': shopId, 'e.status': 'converged' })
    .select('g.generation_id', 'g.warehouse_id');
  if (converged.length !== 1) {
    return { kind: 'held', holdReason: 'MARKER_WITHOUT_CONVERGED_GENERATION' };
  }
  return { kind: 'valid', generationId: String(converged[0].generation_id), warehouseId: String(converged[0].warehouse_id) };
}

export async function registerRecountCorrectionIntent(
  trx: Knex.Transaction,
  input: {
    shopId: number;
    correctionMovementId: string;
    recountLineId: string;
    variantId: string;
    locationCode: string;
    quantityDelta: number;
    baseline: CorrectionPublicationBaseline;
  },
): Promise<'pending' | 'held_no_baseline'> {
  if (!Number.isInteger(input.quantityDelta) || input.quantityDelta === 0) {
    throw new Error('RECOUNT_CORRECTION_SYNC_DELTA_INVALID');
  }
  let status: 'pending' | 'held_no_baseline' = 'held_no_baseline';
  let holdReason: string | null = input.baseline.kind === 'held' ? input.baseline.holdReason : null;
  let baselineGenerationId: string | null = null;
  if (input.baseline.kind === 'valid') {
    const location = await trx('warehouse_locations')
      .where({ shop_id: input.shopId, location_code: input.locationCode })
      .first('warehouse_id');
    if (await correctionIsUnderReview(trx, input.shopId, input.variantId, input.recountLineId)) {
      holdReason = 'FULFILLMENT_REVIEW';
    } else if (location && String(location.warehouse_id) === input.baseline.warehouseId) {
      status = 'pending';
      baselineGenerationId = input.baseline.generationId;
    } else {
      holdReason = 'WAREHOUSE_NOT_IN_BASELINE';
    }
  }
  const identity = recountCorrectionSyncIdentity(input.shopId, input.correctionMovementId);
  // Plain insert: a duplicate identity aborts the commit instead of hiding.
  await trx(RECOUNT_CORRECTION_SYNCS).insert({
    shop_id: input.shopId,
    correction_movement_id: input.correctionMovementId,
    recount_line_id: input.recountLineId,
    lasyncro_variant_id: input.variantId,
    location_code: input.locationCode,
    quantity_delta: input.quantityDelta,
    idempotency_key: identity.idempotencyKey,
    reference_document_uri: identity.referenceDocumentUri,
    status,
    hold_reason: holdReason,
    baseline_generation_id: baselineGenerationId,
  });
  return status;
}

// RC04-B — I4 dispatch contract, adapted to immutable signed recount deltas.

const LEASE_SECONDS = 120;
const RETRY_CUTOFF_HOURS = 23;
const MAX_DISPATCHES_PER_SHOP_RUN = 25;

export interface ShopifyRecountCorrectionSyncDeps {
  createShopifyGraphQLClient?: (args: { accessToken: string; platformShopName: string; shopId: number }) => RecoveryShopifyClient;
}

/** A durable intent alone never permits publishing an uncommitted recount. */
function whereCommittedCorrection(query: Knex.QueryBuilder, trx: Knex.Transaction): void {
  query.whereExists(function () {
    this.select(trx.raw('1')).from('inventory_recount_lines as l')
      .join('inventory_recount_tasks as t', function () {
        this.on('t.recount_task_id', 'l.recount_task_id').andOn('t.shop_id', 'l.shop_id');
      })
      .join('inventory_movements as m', function () {
        this.on('m.lasyncro_inventory_movement_id', 'l.inventory_movement_id').andOn('m.shop_id', 'l.shop_id');
      })
      .whereRaw(`l.shop_id = ${RECOUNT_CORRECTION_SYNCS}.shop_id`)
      .whereRaw(`l.recount_line_id = ${RECOUNT_CORRECTION_SYNCS}.recount_line_id`)
      .whereRaw(`l.inventory_movement_id = ${RECOUNT_CORRECTION_SYNCS}.correction_movement_id`)
      .whereRaw(`l.lasyncro_variant_id = ${RECOUNT_CORRECTION_SYNCS}.lasyncro_variant_id AND l.location_code = ${RECOUNT_CORRECTION_SYNCS}.location_code`)
      .where('t.status', 'committed').whereNotNull('t.reviewed_by')
      .whereNotNull('l.counted_quantity').whereNull('l.skip_reason').whereNotNull('l.variance_reason')
      .whereRaw(`l.variance = ${RECOUNT_CORRECTION_SYNCS}.quantity_delta`)
      .where('m.movement_type', 'reconciliation_correction').where('m.reference_type', 'recount_line')
      .where('m.triggered_by', 'inventory_recount')
      .whereRaw(`m.reference_id = l.recount_line_id AND m.quantity_delta = ${RECOUNT_CORRECTION_SYNCS}.quantity_delta`)
      .whereRaw(`m.lasyncro_variant_id = l.lasyncro_variant_id AND m.location_code = l.location_code`);
  });
}

/** Reuse RC04-A baseline eligibility, without the I3-only recovery capture leg. */
async function publicationBlocker(trx: Knex.Transaction, shopId: number, row: any): Promise<string | null> {
  const baseline = await readCorrectionPublicationBaseline(trx, shopId);
  if (baseline.kind !== 'valid' || baseline.generationId !== String(row.baseline_generation_id)) return 'PUBLICATION_BASELINE_INELIGIBLE';
  const location = await trx('warehouse_locations').where({ shop_id: shopId, location_code: row.location_code }).first('warehouse_id');
  if (!location || String(location.warehouse_id) !== baseline.warehouseId) return 'PUBLICATION_BASELINE_INELIGIBLE';
  // A dispatch already in doubt may have reached Shopify; only its own identical request can settle that.
  if (Number(row.quantity_delta) >= 0 || row.first_dispatched_at) return null;
  return reductionMayRepeat(trx, shopId, row.lasyncro_variant_id, row.recount_line_id);
}

interface FrozenRequest {
  idempotencyKey: string;
  input: {
    reason: 'correction';
    name: 'available';
    referenceDocumentUri: string;
    changes: Array<{
      inventoryItemId: string;
      locationId: string;
      delta: number;
      changeFromQuantity: null;
    }>;
  };
}

function buildRequest(row: any): FrozenRequest {
  return {
    idempotencyKey: String(row.idempotency_key),
    input: {
      reason: 'correction',
      name: 'available',
      referenceDocumentUri: String(row.reference_document_uri),
      changes: [
        {
          inventoryItemId: String(row.request_inventory_item_gid),
          locationId: String(row.request_location_gid),
          delta: Number(row.quantity_delta),
          changeFromQuantity: null,
        },
      ],
    },
  };
}

export function recountRequestSha256(request: FrozenRequest): string {
  // I4's serializer/hash is shared unchanged; signed delta is the recount-specific field.
  return requestSha256(request as Parameters<typeof requestSha256>[0]);
}

function errorText(_error: unknown): string {
  // Do not persist transport exceptions that could contain credential material.
  return 'PROVIDER_REQUEST_FAILED';
}

type Claim = { token: string; row: any };

export type RecountDispatchOutcome =
  | { kind: 'IDLE' }
  | { kind: 'BLOCKED_MAPPING' | 'BLOCKED_CREDENTIAL' | 'CREDENTIAL_RETRY' | 'FENCED' | 'INELIGIBLE'; correctionMovementId: string }
  | { kind: 'SUCCEEDED' | 'REJECTED' | 'AMBIGUOUS'; correctionMovementId: string };

/** Lease housekeeping + one fenced claim; freezes the request on first use. */
async function claimNext(shopId: number): Promise<Claim | { blocked: string } | { ineligible: string } | null> {
  return withTenant(shopId, async (trx) => {
    await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?), ?)', ['opening_inventory_cutover', shopId]);
    // A crashed dispatch may have reached Shopify: never assume it did not.
    await trx(RECOUNT_CORRECTION_SYNCS)
      .where({ shop_id: shopId, status: 'dispatching' })
      .where('lease_expires_at', '<=', trx.fn.now())
      .update({ status: 'ambiguous', lease_token: null, lease_expires_at: null, last_error: 'LEASE_EXPIRED_DURING_DISPATCH' });
    await trx(RECOUNT_CORRECTION_SYNCS)
      .where({ shop_id: shopId })
      .whereNot('status', 'dispatching')
      .where('lease_expires_at', '<=', trx.fn.now())
      .update({ lease_token: null, lease_expires_at: null });
    await trx(RECOUNT_CORRECTION_SYNCS)
      .where({ shop_id: shopId, status: 'ambiguous' })
      .whereNull('lease_token')
      .whereRaw(`first_dispatched_at + interval '${RETRY_CUTOFF_HOURS} hours' <= now()`)
      .update({ status: 'held_expired', hold_reason: 'RETRY_WINDOW_EXPIRED' });

    const selection = trx(RECOUNT_CORRECTION_SYNCS)
      .where({ shop_id: shopId })
      .whereIn('status', ['pending', 'blocked_mapping', 'blocked_credential', 'ambiguous'])
      .whereNull('lease_token')
      .where((ready) => {
        ready
          .whereNull('last_attempt_at')
          .orWhereRaw(
            `last_attempt_at <= now() - make_interval(secs => LEAST(300, 5 * power(2, LEAST(attempt_count, 6))::integer))`
          );
      })
      // Never-tried first, then the longest waiting: a blocked correction must not hold back the others.
      .orderByRaw('last_attempt_at ASC NULLS FIRST, created_at ASC')
      .forUpdate()
      .skipLocked();
    whereCommittedCorrection(selection, trx);
    const row = await selection.first();
    if (!row) return null;
    const blocker = await publicationBlocker(trx, shopId, row);
    if (blocker) {
      await trx(RECOUNT_CORRECTION_SYNCS).where({ shop_id: shopId, correction_movement_id: row.correction_movement_id })
        .update({ last_attempt_at: trx.fn.now(), last_error: blocker });
      return { ineligible: String(row.correction_movement_id) };
    }

    const token = crypto.randomUUID();
    const patch: Record<string, unknown> = {
      lease_token: token,
      lease_expires_at: trx.raw(`now() + interval '${LEASE_SECONDS} seconds'`),
    };

    if (!row.request_payload_sha256) {
      const identity = await trx('external_product_identity_map')
        .where({ shop_id: shopId, lasyncro_variant_id: row.lasyncro_variant_id, platform: 'shopify' })
        .first('external_inventory_item_id');
      const location = await trx('warehouse_locations as wl')
        .join('warehouses as w', function joinWarehouse() {
          this.on('w.warehouse_id', '=', 'wl.warehouse_id').andOn('w.shop_id', '=', 'wl.shop_id');
        })
        .where({ 'wl.shop_id': shopId, 'wl.location_code': row.location_code })
        .first('w.external_location_id');

      if (!identity?.external_inventory_item_id || !location?.external_location_id) {
        await trx(RECOUNT_CORRECTION_SYNCS)
          .where({ shop_id: shopId, correction_movement_id: row.correction_movement_id })
          .update({
            status: 'blocked_mapping',
            last_attempt_at: trx.fn.now(),
            last_error: !identity?.external_inventory_item_id ? 'INVENTORY_ITEM_MAPPING_MISSING' : 'LOCATION_MAPPING_MISSING',
          });
        return { blocked: String(row.correction_movement_id) };
      }

      const frozen = {
        ...row,
        request_inventory_item_gid: `gid://shopify/InventoryItem/${identity.external_inventory_item_id}`,
        request_location_gid: `gid://shopify/Location/${location.external_location_id}`,
      };
      patch.request_inventory_item_gid = frozen.request_inventory_item_gid;
      patch.request_location_gid = frozen.request_location_gid;
      patch.request_payload_sha256 = recountRequestSha256(buildRequest(frozen));
      patch.request_frozen_at = trx.fn.now();
    }

    if (row.status === 'blocked_mapping' || row.status === 'blocked_credential') {
      patch.status = 'pending';
    }

    const [claimed] = await trx(RECOUNT_CORRECTION_SYNCS)
      .where({ shop_id: shopId, correction_movement_id: row.correction_movement_id })
      .update(patch)
      .returning('*');

    return { token, row: claimed };
  });
}

async function fencedUpdate(
  shopId: number,
  claim: Claim,
  patch: (trx: Knex.Transaction) => Record<string, unknown>,
  extra?: (query: Knex.QueryBuilder, trx: Knex.Transaction) => void,
  revalidateEligibility = false
): Promise<any | undefined> {
  return withTenant(shopId, async (trx) => {
    if (revalidateEligibility) {
      // Same order as claim and RC04-A commit: cutover lock before sync row.
      await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?), ?)', ['opening_inventory_cutover', shopId]);
      if (await publicationBlocker(trx, shopId, claim.row)) return undefined;
    }
    const query = trx(RECOUNT_CORRECTION_SYNCS)
      .where({ shop_id: shopId, correction_movement_id: claim.row.correction_movement_id, lease_token: claim.token });
    extra?.(query, trx);
    const [row] = await query.update(patch(trx)).returning('*');
    return row;
  });
}

export async function dispatchNextRecountCorrection(
  shopId: number,
  deps: ShopifyRecountCorrectionSyncDeps = {}
): Promise<RecountDispatchOutcome> {
  const claimed = await claimNext(shopId);
  if (!claimed) return { kind: 'IDLE' };
  if ('blocked' in claimed) return { kind: 'BLOCKED_MAPPING', correctionMovementId: claimed.blocked };
  if ('ineligible' in claimed) return { kind: 'INELIGIBLE', correctionMovementId: claimed.ineligible };

  const correctionMovementId = String(claimed.row.correction_movement_id);
  const request = buildRequest(claimed.row);
  if (recountRequestSha256(request) !== claimed.row.request_payload_sha256) {
    throw new Error('[RECOUNT_CORRECTION_SYNC] frozen request integrity check failed');
  }

  // Credential I/O outside any transaction; failure never calls Shopify.
  let credential;
  try {
    credential = await resolveShopifyAdminCredentialForConsumer({ shopId, now: new Date() });
  } catch {
    const recorded = await fencedUpdate(shopId, claimed, (trx) => ({
      last_attempt_at: trx.fn.now(), last_error: 'CREDENTIAL_UNAVAILABLE', lease_token: null, lease_expires_at: null,
    }));
    return { kind: recorded ? 'CREDENTIAL_RETRY' : 'FENCED', correctionMovementId };
  }
  if (credential.kind !== 'READY') {
    const terminal = credential.kind === 'REAUTH_REQUIRED' || credential.kind === 'PROVIDER_REJECTED';
    const recorded = await fencedUpdate(shopId, claimed, (trx) => ({
      ...(terminal && claimed.row.status === 'pending' ? { status: 'blocked_credential' } : {}),
      last_attempt_at: trx.fn.now(),
      last_error: `CREDENTIAL_${credential.kind}`,
      lease_token: null,
      lease_expires_at: null,
    }));
    return { kind: recorded ? (terminal ? 'BLOCKED_CREDENTIAL' : 'CREDENTIAL_RETRY') : 'FENCED', correctionMovementId };
  }

  // Durable dispatch identity BEFORE provider I/O. 0239 enforces the 23-hour
  // cutoff; the committed correction and baseline are re-proved here.
  const dispatching = await fencedUpdate(
    shopId,
    claimed,
    (trx) => ({
      status: 'dispatching',
      first_dispatched_at: trx.raw('COALESCE(first_dispatched_at, now())'),
      attempt_count: trx.raw('attempt_count + 1'),
      last_attempt_at: trx.fn.now(),
      lease_expires_at: trx.raw(`now() + interval '${LEASE_SECONDS} seconds'`),
    }),
    (query, trx) => {
      // The cutover lock may have waited: use wall time, not transaction-start now().
      query.whereIn('status', ['pending', 'ambiguous']).where('lease_expires_at', '>', trx.raw('clock_timestamp()'))
        .where((q) => q.whereNull('first_dispatched_at')
          .orWhereRaw(`first_dispatched_at + interval '${RETRY_CUTOFF_HOURS} hours' > clock_timestamp()`));
      whereCommittedCorrection(query, trx);
    },
    true
  );
  if (!dispatching) return { kind: 'FENCED', correctionMovementId };

  let response: any;
  try {
    const createClient =
      deps.createShopifyGraphQLClient ??
      ((await import('../shopify/shopifyClient.service.js')).createShopifyGraphQLClient as unknown as NonNullable<
        ShopifyRecountCorrectionSyncDeps['createShopifyGraphQLClient']
      >);
    const client = createClient({
      accessToken: credential.accessToken,
      platformShopName: credential.shopDomain,
      shopId,
    });
    response = await client.request(RECOVERY_INVENTORY_ADJUST_MUTATION, {
      variables: request,
    });
  } catch (error) {
    const recorded = await fencedUpdate(shopId, claimed, () => ({
      status: 'ambiguous',
      last_error: errorText(error),
      lease_token: null,
      lease_expires_at: null,
    }));
    console.warn('[RECOUNT_CORRECTION_SYNC_AMBIGUOUS]', { shopId, correctionMovementId });
    return { kind: recorded ? 'AMBIGUOUS' : 'FENCED', correctionMovementId };
  }

  const payload = response?.data?.inventoryAdjustQuantities;
  const userErrors = !response?.errors?.length && Array.isArray(payload?.userErrors) ? payload.userErrors : null;
  const groupId = payload?.inventoryAdjustmentGroup?.id;

  if (userErrors && userErrors.length > 0) {
    const recorded = await fencedUpdate(shopId, claimed, () => ({
      status: 'rejected',
      last_error: JSON.stringify(userErrors).slice(0, 500),
      lease_token: null,
      lease_expires_at: null,
    }));
    console.error('[RECOUNT_CORRECTION_SYNC_REJECTED]', { shopId, correctionMovementId });
    return { kind: recorded ? 'REJECTED' : 'FENCED', correctionMovementId };
  }

  if (userErrors && typeof groupId === 'string' && groupId.length > 0) {
    const recorded = await fencedUpdate(shopId, claimed, () => ({
      status: 'succeeded',
      provider_adjustment_group_gid: groupId,
      last_error: null,
      lease_token: null,
      lease_expires_at: null,
    }));
    console.info('[RECOUNT_CORRECTION_SYNC_SUCCEEDED]', { shopId, correctionMovementId });
    // Fenced out: a reclaimer owns the row and retries the identical key.
    return { kind: recorded ? 'SUCCEEDED' : 'FENCED', correctionMovementId };
  }

  const recorded = await fencedUpdate(shopId, claimed, () => ({
    status: 'ambiguous',
    last_error: 'UNRECOGNISED_PROVIDER_RESPONSE',
    lease_token: null,
    lease_expires_at: null,
  }));
  return { kind: recorded ? 'AMBIGUOUS' : 'FENCED', correctionMovementId };
}

export async function runShopifyRecountCorrectionSyncForShop(
  shopId: number,
  deps: ShopifyRecountCorrectionSyncDeps = {}
): Promise<RecountDispatchOutcome[]> {
  const outcomes: RecountDispatchOutcome[] = [];
  for (let i = 0; i < MAX_DISPATCHES_PER_SHOP_RUN; i += 1) {
    const outcome = await dispatchNextRecountCorrection(shopId, deps);
    if (outcome.kind === 'IDLE') break;
    outcomes.push(outcome);
  }
  return outcomes;
}

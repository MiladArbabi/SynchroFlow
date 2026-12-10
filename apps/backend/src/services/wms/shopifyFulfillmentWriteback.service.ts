// apps/backend/src/services/wms/shopifyFulfillmentWriteback.service.ts
import { randomUUID } from 'crypto';
import type { Knex } from 'knex';
import db, { systemQuery, withTenant } from '@lasyncro/backend-core/db.js';
import { resolveShopifyAdminCredentialForConsumer } from '../shopify/shopifyAdminCredentialConsumer.service.js';
import { createShopifyGraphQLClient } from '../shopify/shopifyClient.service.js';

/**
 * SHOPIFY FULFILLMENT WRITEBACK (WM-20) — exact-line, post-commit (SF-PACK-B2-1 W2)
 * ---------------------------------------------------------------------------------
 * Tells Shopify that units LaSyncro physically shipped have left the warehouse. Planned by
 * shipConfirmation.service.ts (which decides WHETHER writeback is allowed) and executed only AFTER the shipment
 * transaction commits — never inside a database transaction, so a rolled-back shipment can never produce a
 * Shopify fulfillment and a slow Shopify call never holds row locks.
 *
 * Exact-line scope: the request carries, per Shopify line item, the quantity LaSyncro expects to still be
 * unfulfilled (ordered − Shopify-fulfilled per the 033 ledger). The mutation is sent only when Shopify's open
 * fulfillment-order line items match that expectation EXACTLY (same lines, same remaining quantities, only
 * OPEN / IN_PROGRESS fulfillment orders). Anything else — on-hold or scheduled fulfillment orders, extra lines,
 * different quantities — is skipped and surfaced; LaSyncro never fulfills units it cannot prove it shipped.
 *
 * Durable lifecycle (0240 + 0241 H1):
 *   queued    written by the shipment transaction itself (enqueueShopifyWriteback): intent is durable exactly when
 *             the shipment is. Nothing has been sent; the recovery sweep re-executes a queued attempt whose
 *             post-commit executor never ran (process exit).
 *   pending   claimed (committed) immediately before the mutation. A pending attempt whose process ended is moved to
 *             uncertain by the sweep — never re-sent.
 *   succeeded / failed / uncertain / skipped — the executor's outcome.
 *   uncertain is resolved ONLY by complete Shopify evidence that the fulfillment exists (reconciled_created, automatic),
 *             by an explicit audited owner/admin acknowledgement, or by an explicit audited owner/admin resend
 *             authorization re-checked against complete, settled evidence (reconciled_not_created — the only path that
 *             opens a NEW attempt). An eventually consistent "nothing there" never re-sends on its own (H1-A).
 * Every Shopify call is bounded (httpTimeoutMs < pendingStaleMs); a timed-out mutation is uncertain, never retried.
 * Truncated Shopify pages are never evidence (H1-C). The sweep walks every queued/pending attempt (0242, H1-B).
 * At most one queued/pending/uncertain attempt per order (partial unique index); succeeded, reconciled_created and
 * acknowledged block every further automatic attempt. Every LaSyncro-created id (succeeded / reconciled_created) is an
 * echo identity for the projector.
 *
 * Failure contract: throws on missing credentials or Shopify userErrors; returns 'uncertain' when the outcome is
 * unknown. The caller surfaces both; the committed physical shipment is never affected.
 */
export interface ShopifyTrackingInfo {
  number: string;
  url?: string;
  company?: string;
  /** S5: every package's tracking number when an order left in several packages (Shopify FulfillmentTrackingInput). */
  numbers?: string[];
  urls?: string[];
}

export interface ShopifyWritebackRequest {
  lasyncroOrderId: string;
  shopId: number;
  externalOrderId: string;
  /** Numeric Shopify line item id → quantity expected to still be open in Shopify. Only entries > 0. */
  expectedRemaining: Record<string, number>;
  trackingInfo?: ShopifyTrackingInfo;
  /** H1: execute this durable queued attempt (written by the shipment transaction) instead of opening a new one. */
  queuedAttemptId?: string;
}

export type ShopifyWritebackOutcome =
  | 'written'
  | 'skipped_scope_mismatch'
  | 'skipped_incomplete_scope'
  | 'skipped_nothing_open'
  | 'blocked_unresolved_attempt'
  | 'uncertain';

const WRITABLE_FULFILLMENT_ORDER_STATUSES = new Set(['OPEN', 'IN_PROGRESS']);
const CLOSED_FULFILLMENT_ORDER_STATUSES = new Set(['CLOSED', 'CANCELLED']);

/** States that block opening another automatic attempt for the order. */
const BLOCKING_ATTEMPT_STATES = ['queued', 'pending', 'uncertain', 'succeeded', 'reconciled_created', 'acknowledged'];
/** States whose Shopify fulfillment id LaSyncro created (echo identities). */
export const LASYNCRO_CREATED_ATTEMPT_STATES = ['succeeded', 'reconciled_created'];

/** Recovery timing (ms). Exported for tests and the worker. */
export const WRITEBACK_RECOVERY_TIMING = {
  /** A queued attempt older than this lost its post-commit executor and is re-executed by the sweep. */
  queuedGraceMs: 2 * 60_000,
  /** A queued attempt still not executed after this raises an operator alert. */
  queuedAlertMs: 30 * 60_000,
  /** A pending attempt claimed longer ago than this belongs to an ended process: moved to uncertain. */
  pendingStaleMs: 10 * 60_000,
  /**
   * Minimum time since the attempt was CLAIMED (the send boundary; created_at only for legacy rows without claimed_at)
   * before Shopify evidence that nothing was created may even be offered for an authorized resend. H1-A: measuring
   * from created_at let an intent queued longer than this be judged "settled" immediately after its first send.
   */
  notCreatedSettleMs: 15 * 60_000,
  /** Clock skew tolerated when matching Shopify fulfillment createdAt to the attempt. */
  createdAtSkewMs: 5 * 60_000,
  /**
   * Bound on every Shopify call made by writeback and recovery. Must stay well below pendingStaleMs so a live process
   * always records its own outcome (uncertain on timeout) before the sweep could consider its attempt orphaned.
   */
  httpTimeoutMs: 60_000,
  /** Uncertain attempts reconciled per recovery pass (each costs one Shopify read); the cursor rotates across passes. */
  uncertainReconcileBudget: 100,
  /** Locator page size (the 0242 function clamps to 1..500). */
  locatorPageSize: 500,
};

/** Shopify GraphQL page sizes (Shopify's maximum `first` is 250). */
const PAGE = { fulfillmentOrders: 50, lineItems: 250, fulfillments: 250 } as const;

export class ShopifyWritebackTimeoutError extends Error {
  constructor(ms: number) {
    super(`SHOPIFY_WRITEBACK_TIMEOUT after ${ms}ms`);
    this.name = 'ShopifyWritebackTimeoutError';
  }
}

/**
 * Bounded Shopify request. On timeout the caller gets ShopifyWritebackTimeoutError; the underlying request is not
 * assumed to have failed (a mutation may still land), which is why a mutation timeout is always recorded as uncertain.
 */
async function requestWithTimeout(client: { request: (q: string, o?: any) => Promise<any> }, query: string, opts: any): Promise<any> {
  const ms = WRITEBACK_RECOVERY_TIMING.httpTimeoutMs;
  const call = client.request(query, opts);
  call.catch(() => undefined); // a late rejection after the timeout must not become an unhandled rejection
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      call,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new ShopifyWritebackTimeoutError(ms)), ms); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** gid://shopify/LineItem/123 | "123" → "123" */
export function shopifyNumericId(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const tail = String(raw).split('/').pop() ?? '';
  return /^\d+$/.test(tail) ? tail : null;
}

async function shopifyClientFor(shopId: number) {
  const credential = await resolveShopifyAdminCredentialForConsumer({ shopId, now: new Date() });
  if (credential.kind !== 'READY') {
    throw new Error(`SHOPIFY_CREDENTIAL_${credential.kind}`);
  }
  return createShopifyGraphQLClient({
    accessToken: credential.accessToken,
    platformShopName: credential.shopDomain,
    shopId,
  });
}

interface OpenScope {
  actualRemaining: Record<string, number>;
  writable: Array<{ fulfillmentOrderId: string; fulfillmentOrderLineItems: Array<{ id: string; quantity: number }> }>;
  blocked: boolean;
  /** H1-C: Shopify returned a truncated page (or no pageInfo): the scope is NOT known completely. */
  incomplete: boolean;
}

/** A connection is complete only when Shopify explicitly says there is no next page. Missing pageInfo fails closed. */
function connectionComplete(connection: any): boolean {
  return connection?.pageInfo?.hasNextPage === false;
}

/** Reads order.fulfillmentOrders (a connection). Missing connection → incomplete. */
function readFulfillmentOrders(order: any): { nodes: any[]; complete: boolean } {
  const connection = order?.fulfillmentOrders;
  if (!connection || !Array.isArray(connection.edges)) return { nodes: [], complete: false };
  return { nodes: connection.edges.map((e: any) => e.node), complete: connectionComplete(connection) };
}

function readOpenScope(fulfillmentOrders: any[], fulfillmentOrdersComplete = true): OpenScope {
  const actualRemaining: Record<string, number> = {};
  const writable: OpenScope['writable'] = [];
  let blocked = false;
  let incomplete = !fulfillmentOrdersComplete;

  for (const fo of fulfillmentOrders) {
    if (!connectionComplete(fo?.lineItems)) incomplete = true;
    const items = (fo?.lineItems?.edges ?? [])
      .map((e: any) => e.node)
      .filter((item: any) => Number(item?.remainingQuantity ?? 0) > 0);
    if (items.length === 0 || CLOSED_FULFILLMENT_ORDER_STATUSES.has(fo.status)) continue;
    if (!WRITABLE_FULFILLMENT_ORDER_STATUSES.has(fo.status)) {
      blocked = true; // ON_HOLD / SCHEDULED / INCOMPLETE with open units: never fulfilled by LaSyncro
      continue;
    }
    for (const item of items) {
      const lineId = shopifyNumericId(item?.lineItem?.id);
      if (!lineId) { blocked = true; continue; }
      actualRemaining[lineId] = (actualRemaining[lineId] ?? 0) + Number(item.remainingQuantity);
    }
    writable.push({
      fulfillmentOrderId: fo.id,
      fulfillmentOrderLineItems: items.map((item: any) => ({ id: item.id, quantity: Number(item.remainingQuantity) })),
    });
  }
  return { actualRemaining, writable, blocked, incomplete };
}

function sameQuantities(expected: Record<string, number>, actual: Record<string, number>): boolean {
  const expectedKeys = Object.keys(expected).filter((k) => expected[k] > 0).sort();
  const actualKeys = Object.keys(actual).filter((k) => actual[k] > 0).sort();
  return expectedKeys.length === actualKeys.length
    && expectedKeys.every((k, i) => k === actualKeys[i] && expected[k] === actual[k]);
}

const FULFILLMENT_ORDERS_SELECTION = `fulfillmentOrders(first: ${PAGE.fulfillmentOrders}) {
      pageInfo { hasNextPage }
      edges {
        node {
          id
          status
          lineItems(first: ${PAGE.lineItems}) {
            pageInfo { hasNextPage }
            edges { node { id remainingQuantity lineItem { id } } }
          }
        }
      }
    }`;

const FULFILLMENT_ORDERS_QUERY = `query ($orderId: ID!) {
  order(id: $orderId) {
    ${FULFILLMENT_ORDERS_SELECTION}
  }
}`;

export async function writeShopifyFulfillment(
  params: ShopifyWritebackRequest
): Promise<ShopifyWritebackOutcome> {
  const { lasyncroOrderId, shopId, externalOrderId, expectedRemaining, queuedAttemptId } = params;

  if (queuedAttemptId) {
    // Only a still-queued attempt is executed: a repeated or concurrent executor finds it claimed and stops here.
    if (!(await isQueued(shopId, queuedAttemptId))) {
      console.warn('[WMS_WRITEBACK_QUEUED_ALREADY_HANDLED]', { lasyncroOrderId, shopId, attemptId: queuedAttemptId });
      return 'blocked_unresolved_attempt';
    }
  } else if (await hasBlockingAttempt(shopId, lasyncroOrderId)) {
    console.warn('[WMS_WRITEBACK_BLOCKED_UNRESOLVED_ATTEMPT]', { lasyncroOrderId, shopId });
    return 'blocked_unresolved_attempt';
  }

  const client = await shopifyClientFor(shopId);

  // Read-only scope check (bounded). A timeout or error here throws before anything is claimed or sent: a queued
  // attempt simply stays queued for the next pass.
  const foResponse: any = await requestWithTimeout(client, FULFILLMENT_ORDERS_QUERY, {
    variables: { orderId: `gid://shopify/Order/${externalOrderId}` },
  });

  const fos = readFulfillmentOrders(foResponse?.data?.order);
  const { actualRemaining, writable, blocked, incomplete } = readOpenScope(fos.nodes, fos.complete);

  if (incomplete) {
    // H1-C: a truncated or missing scope is never treated as an exact match (nor as "nothing open"). Nothing is sent.
    console.warn('[WMS_WRITEBACK_SKIPPED_INCOMPLETE_SCOPE]', { lasyncroOrderId, shopId, hasOrder: Boolean(foResponse?.data?.order) });
    if (queuedAttemptId) {
      await skipQueued(shopId, lasyncroOrderId, queuedAttemptId,
        JSON.stringify({ reason: 'incomplete_scope', hasOrder: Boolean(foResponse?.data?.order) }));
    }
    return 'skipped_incomplete_scope';
  }

  const expectedKeys = Object.keys(expectedRemaining).filter((k) => expectedRemaining[k] > 0);
  const actualKeys = Object.keys(actualRemaining);

  if (expectedKeys.length === 0 && actualKeys.length === 0 && !blocked) {
    console.info('[WMS_WRITEBACK] Nothing open in Shopify', { lasyncroOrderId, shopId });
    if (queuedAttemptId) await skipQueued(shopId, lasyncroOrderId, queuedAttemptId, 'nothing open in Shopify');
    return 'skipped_nothing_open';
  }

  if (blocked || !sameQuantities(expectedRemaining, actualRemaining)) {
    console.warn('[WMS_WRITEBACK_SKIPPED_SCOPE_MISMATCH]', {
      lasyncroOrderId, shopId, expectedRemaining, actualRemaining, blocked,
    });
    if (queuedAttemptId) {
      await skipQueued(shopId, lasyncroOrderId, queuedAttemptId,
        JSON.stringify({ reason: 'scope_mismatch', expectedRemaining, actualRemaining, blocked }));
    }
    return 'skipped_scope_mismatch';
  }

  const fulfillmentInput = {
    lineItemsByFulfillmentOrder: writable,
    ...(params.trackingInfo && {
      trackingInfo: {
        ...(params.trackingInfo.numbers && params.trackingInfo.numbers.length > 1
          ? { numbers: params.trackingInfo.numbers, urls: params.trackingInfo.urls ?? [] }
          : { number: params.trackingInfo.number, url: params.trackingInfo.url ?? null }),
        company: params.trackingInfo.company ?? null,
      },
    }),
  };

  // Durable, committed BEFORE anything is sent. A concurrent or later attempt for the order is refused here.
  const attemptId = queuedAttemptId
    ? await claimQueued(shopId, lasyncroOrderId, queuedAttemptId)
    : await openAttempt(shopId, lasyncroOrderId, { expectedRemaining, externalOrderId, fulfillment: fulfillmentInput });
  if (!attemptId) {
    console.warn('[WMS_WRITEBACK_BLOCKED_UNRESOLVED_ATTEMPT]', { lasyncroOrderId, shopId });
    return 'blocked_unresolved_attempt';
  }

  let fulfillmentResponse: any;
  try {
    // Bounded: a timeout (or any transport error) is an UNKNOWN outcome → uncertain, never retried blindly.
    fulfillmentResponse = await requestWithTimeout(client,
      `mutation ($fulfillment: FulfillmentV2Input!) {
        fulfillmentCreateV2(fulfillment: $fulfillment) {
          fulfillment { id }
          userErrors { field message }
        }
      }`,
      { variables: { fulfillment: fulfillmentInput } }
    );
  } catch (err) {
    // The request may or may not have reached Shopify: never assume either way, never re-send.
    await resolveAttempt(shopId, lasyncroOrderId, attemptId, 'uncertain', null, (err as Error).message);
    console.error('[WMS_WRITEBACK_UNCERTAIN]', { lasyncroOrderId, shopId, attemptId, error: (err as Error).message });
    return 'uncertain';
  }

  const userErrors = fulfillmentResponse?.data?.fulfillmentCreateV2?.userErrors;
  if (userErrors?.length > 0) {
    await resolveAttempt(shopId, lasyncroOrderId, attemptId, 'failed', null, JSON.stringify(userErrors));
    throw new Error(`[WMS_WRITEBACK] Shopify fulfillmentCreateV2 userErrors: ${JSON.stringify(userErrors)}`);
  }

  const shopifyFulfillmentId = fulfillmentResponse?.data?.fulfillmentCreateV2?.fulfillment?.id ?? null;
  if (!shopifyFulfillmentId) {
    await resolveAttempt(shopId, lasyncroOrderId, attemptId, 'uncertain', null, 'response without fulfillment id');
    console.error('[WMS_WRITEBACK_UNCERTAIN]', { lasyncroOrderId, shopId, attemptId, error: 'no fulfillment id' });
    return 'uncertain';
  }

  await resolveAttempt(shopId, lasyncroOrderId, attemptId, 'succeeded', String(shopifyFulfillmentId), null);

  // Legacy single echo slot, kept for existing readers; the attempts table holds every id.
  await withTenant(shopId, async (trx) => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_warehouse_status')
      .where({ lasyncro_order_id: lasyncroOrderId })
      .whereNull('shopify_fulfillment_id')
      .update({ shopify_fulfillment_id: shopifyFulfillmentId });
  });

  console.info('[WMS_WRITEBACK_COMPLETE]', { lasyncroOrderId, shopId, shopifyFulfillmentId });
  return 'written';
}

/**
 * H1: records the writeback intent on the caller's (shipment) transaction. Returns the queued attempt id, or null
 * when the order already has an unresolved attempt or a LaSyncro-created / acknowledged fulfillment (no new intent).
 * The caller must hold the order row lock (shipment confirmation does).
 */
export async function enqueueShopifyWriteback(
  trx: Knex.Transaction,
  request: Omit<ShopifyWritebackRequest, 'queuedAttemptId'>
): Promise<string | null> {
  const blocking = await trx('shopify_fulfillment_writebacks')
    .where({ shop_id: request.shopId, lasyncro_order_id: request.lasyncroOrderId })
    .whereIn('state', BLOCKING_ATTEMPT_STATES)
    .first('attempt_id');
  if (blocking) return null;

  const attemptId = randomUUID();
  const inserted = await trx.raw(
    `INSERT INTO shopify_fulfillment_writebacks (attempt_id, shop_id, lasyncro_order_id, state, request)
     VALUES (?, ?, ?, 'queued', ?::jsonb)
     ON CONFLICT (shop_id, lasyncro_order_id) WHERE state IN ('queued', 'pending', 'uncertain') DO NOTHING
     RETURNING attempt_id`,
    [attemptId, request.shopId, request.lasyncroOrderId, JSON.stringify({
      expectedRemaining: request.expectedRemaining,
      externalOrderId: request.externalOrderId,
      trackingInfo: request.trackingInfo ?? null,
    })]
  );
  return inserted.rows.length === 1 ? attemptId : null;
}

async function hasBlockingAttempt(shopId: number, lasyncroOrderId: string): Promise<boolean> {
  return withTenant(shopId, async (trx) => Boolean(
    await trx('shopify_fulfillment_writebacks')
      .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId })
      .whereIn('state', BLOCKING_ATTEMPT_STATES)
      .first('attempt_id')
  ));
}

async function isQueued(shopId: number, attemptId: string): Promise<boolean> {
  return withTenant(shopId, async (trx) => Boolean(
    await trx('shopify_fulfillment_writebacks').where({ shop_id: shopId, attempt_id: attemptId, state: 'queued' }).first('attempt_id')
  ));
}

/** Locks the order row so opening and resolving attempts for one order are strictly serialized. */
async function lockOrder(trx: any, shopId: number, lasyncroOrderId: string): Promise<void> {
  await trx('orders').where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId }).forUpdate().first('lasyncro_order_id');
}

/** Commits a pending attempt; null when a blocking attempt already exists. */
async function openAttempt(shopId: number, lasyncroOrderId: string, request: unknown): Promise<string | null> {
  const attemptId = randomUUID();
  return withTenant(shopId, async (trx) => {
    await lockOrder(trx, shopId, lasyncroOrderId);
    const blocking = await trx('shopify_fulfillment_writebacks')
      .where({ shop_id: shopId, lasyncro_order_id: lasyncroOrderId })
      .whereIn('state', BLOCKING_ATTEMPT_STATES)
      .first('attempt_id');
    if (blocking) return null;
    // claimed_at = the send boundary for a direct attempt (H1-A settle window); a queued attempt gets it on claim.
    const inserted = await trx.raw(
      `INSERT INTO shopify_fulfillment_writebacks (attempt_id, shop_id, lasyncro_order_id, state, request, claimed_at)
       VALUES (?, ?, ?, 'pending', ?::jsonb, now())
       ON CONFLICT (shop_id, lasyncro_order_id) WHERE state IN ('queued', 'pending', 'uncertain') DO NOTHING
       RETURNING attempt_id`,
      [attemptId, shopId, lasyncroOrderId, JSON.stringify(request)]
    );
    return inserted.rows.length === 1 ? attemptId : null;
  });
}

/** queued → pending (committed). Null when another executor already claimed or skipped it. */
async function claimQueued(shopId: number, lasyncroOrderId: string, attemptId: string): Promise<string | null> {
  return withTenant(shopId, async (trx) => {
    await lockOrder(trx, shopId, lasyncroOrderId);
    const n = await trx('shopify_fulfillment_writebacks')
      .where({ shop_id: shopId, attempt_id: attemptId, state: 'queued' })
      .update({ state: 'pending' });
    return n === 1 ? attemptId : null;
  });
}

async function skipQueued(shopId: number, lasyncroOrderId: string, attemptId: string, detail: string): Promise<void> {
  await withTenant(shopId, async (trx) => {
    await lockOrder(trx, shopId, lasyncroOrderId);
    await trx('shopify_fulfillment_writebacks')
      .where({ shop_id: shopId, attempt_id: attemptId, state: 'queued' })
      .update({ state: 'skipped', outcome_detail: detail.slice(0, 2000) });
  });
}

async function resolveAttempt(
  shopId: number,
  lasyncroOrderId: string,
  attemptId: string,
  state: 'succeeded' | 'failed' | 'uncertain',
  shopifyFulfillmentId: string | null,
  detail: string | null
): Promise<void> {
  await withTenant(shopId, async (trx) => {
    await lockOrder(trx, shopId, lasyncroOrderId);
    const n = await trx('shopify_fulfillment_writebacks')
      .where({ shop_id: shopId, attempt_id: attemptId, state: 'pending' })
      .update({ state, shopify_fulfillment_id: shopifyFulfillmentId, outcome_detail: detail?.slice(0, 2000) ?? null });
    if (n === 1 && state === 'uncertain') {
      await raiseWritebackAlert(trx, shopId, lasyncroOrderId, attemptId, 'uncertain');
    }
  });
}

// ── alerts ──────────────────────────────────────────────────────────────────

type WritebackAlertReason =
  | 'uncertain' | 'stale_pending' | 'queued_stalled' | 'skipped' | 'skipped_incomplete' | 'resend_authorization';

const WRITEBACK_ALERT_COPY: Record<WritebackAlertReason, { title: string; message: string }> = {
  uncertain: {
    title: 'Shopify fulfillment outcome unknown',
    message:
      'LaSyncro sent a fulfillment to Shopify for a shipped order but did not receive a definitive answer. It will not ' +
      'send it again. LaSyncro checks Shopify automatically; if Shopify cannot confirm the outcome, review the order in ' +
      'Shopify and acknowledge the attempt.',
  },
  stale_pending: {
    title: 'Shopify fulfillment interrupted',
    message:
      'LaSyncro was interrupted while telling Shopify about a shipped order, so the outcome is unknown. It will not send ' +
      'it again. LaSyncro checks Shopify automatically; if Shopify cannot confirm the outcome, review the order in Shopify.',
  },
  queued_stalled: {
    title: 'Shopify fulfillment not sent yet',
    message:
      'A shipped order has not been reported to Shopify yet (for example the Shopify connection is unavailable). ' +
      'LaSyncro keeps retrying; nothing has been sent. Check the Shopify connection.',
  },
  skipped: {
    title: 'Shopify fulfillment not sent',
    message:
      'Shopify\'s open quantities for a shipped order did not match what LaSyncro shipped, so nothing was sent. ' +
      'Review the order in Shopify and fulfill or correct it there.',
  },
  skipped_incomplete: {
    title: 'Shopify fulfillment not sent',
    message:
      'Shopify did not return the complete open quantities for a shipped order (or the order was not found), so ' +
      'LaSyncro could not prove an exact match and sent nothing. Review the order in Shopify and fulfill it there.',
  },
  resend_authorization: {
    title: 'Shopify fulfillment may need to be sent again',
    message:
      'Shopify shows no fulfillment for a shipped order whose earlier send had an unknown outcome. Because Shopify can ' +
      'show new fulfillments with a delay, LaSyncro will not send again on its own. Check the order in Shopify: if it ' +
      'is really not fulfilled, an owner or admin can authorize one resend; otherwise acknowledge the attempt.',
  },
};

async function raiseWritebackAlert(
  trx: Knex.Transaction,
  shopId: number,
  lasyncroOrderId: string,
  attemptId: string,
  reason: WritebackAlertReason
): Promise<void> {
  const copy = WRITEBACK_ALERT_COPY[reason];
  const now = new Date();
  await trx('alerts')
    .insert({
      shop_id: shopId,
      alert_key: `shopify_writeback:${attemptId}:${reason}`,
      source: 'shopify_fulfillment',
      alert_type: `shopify_writeback_${reason}`,
      severity: 'warning',
      title: copy.title,
      message: copy.message,
      entity_id: lasyncroOrderId,
      entity_type: 'order',
      revenue_impact: null,
      is_active: true,
      category: 'data_trust',
      audience: 'operator',
      created_at: now,
      updated_at: now,
    })
    .onConflict(['shop_id', 'alert_key'])
    .ignore();
}

// ── evidence-based resolution of uncertain attempts ─────────────────────────

export type WritebackReconcileOutcome =
  | 'reconciled_created'
  | 'reconciled_not_created'
  | 'awaiting_resend_authorization'
  | 'inconclusive'
  | 'not_uncertain';

interface AttemptRow {
  attempt_id: string;
  shop_id: number;
  lasyncro_order_id: string;
  state: string;
  request: any;
  created_at: Date;
  claimed_at: Date | null;
}

async function readAttempt(shopId: number, attemptId: string): Promise<AttemptRow | null> {
  return withTenant(shopId, async (trx) => (await trx('shopify_fulfillment_writebacks')
    .where({ shop_id: shopId, attempt_id: attemptId })
    .first('attempt_id', 'shop_id', 'lasyncro_order_id', 'state', 'request', 'created_at', 'claimed_at')) ?? null);
}

async function externalOrderIdFor(shopId: number, attempt: AttemptRow): Promise<string | null> {
  const fromRequest = attempt.request?.externalOrderId;
  if (fromRequest) return String(fromRequest);
  return withTenant(shopId, async (trx) => {
    const row = await trx('external_order_identity_map')
      .where({ shop_id: shopId, lasyncro_order_id: attempt.lasyncro_order_id })
      .first('external_order_id');
    return row?.external_order_id ? String(row.external_order_id) : null;
  });
}

/** The attempt's send boundary: claimed_at (queued → pending, or a direct insert); created_at only for legacy rows. */
export function attemptSendBoundary(attempt: { created_at: Date | string; claimed_at: Date | string | null }): Date {
  return new Date(attempt.claimed_at ?? attempt.created_at);
}

const EVIDENCE_QUERY = `query ($orderId: ID!) {
  order(id: $orderId) {
    fulfillments(first: ${PAGE.fulfillments}) {
      id
      status
      createdAt
      fulfillmentLineItems(first: ${PAGE.lineItems}) {
        pageInfo { hasNextPage }
        edges { node { quantity lineItem { id } } }
      }
    }
    ${FULFILLMENT_ORDERS_SELECTION}
  }
}`;

const INACTIVE_FULFILLMENT_STATUSES = new Set(['CANCELLED', 'ERROR', 'FAILURE']);

interface ResendAuthorization {
  userId: number;
  note: string;
}

/**
 * Resolves an uncertain attempt from authoritative Shopify evidence only (bounded read-only query; never a mutation).
 *
 * Every conclusion requires COMPLETE evidence (H1-C): Order.fulfillments is a plain list, so a full page (== the
 * requested maximum) is treated as possibly truncated; every connection must report pageInfo.hasNextPage === false;
 * a missing order, a timeout or any read error is inconclusive.
 *
 *   reconciled_created            exactly ONE active fulfillment created at/after the attempt (with skew), not already
 *                                 attributed to another LaSyncro attempt, whose per-line quantities equal the attempt's
 *                                 expectation. Automatic: it only records what exists and never sends anything.
 *   awaiting_resend_authorization complete evidence shows NO fulfillment since the attempt, the open quantities still
 *                                 equal the expectation exactly, and at least notCreatedSettleMs passed since the SEND
 *                                 boundary (claimed_at). H1-A: because Shopify reads can lag a created fulfillment, this
 *                                 is never acted on automatically; the attempt stays uncertain (blocking) and surfaced.
 *   reconciled_not_created        the same evidence, re-read under an explicit owner/admin authorization (user + note,
 *                                 audited in the same transaction). Only then is ONE replacement intent queued; it is
 *                                 sent only after its own fresh exact-scope check.
 *   inconclusive                  anything else; the attempt stays uncertain and surfaced.
 */
export async function reconcileUncertainWriteback(
  shopId: number,
  attemptId: string,
  now: Date = new Date(),
  authorization?: ResendAuthorization
): Promise<WritebackReconcileOutcome> {
  const attempt = await readAttempt(shopId, attemptId);
  if (!attempt || attempt.state !== 'uncertain') return 'not_uncertain';

  const expected: Record<string, number> = attempt.request?.expectedRemaining ?? {};
  if (Object.keys(expected).length === 0) return 'inconclusive';
  const externalOrderId = await externalOrderIdFor(shopId, attempt);
  if (!externalOrderId) return 'inconclusive';

  let order: any;
  try {
    const client = await shopifyClientFor(shopId);
    const response: any = await requestWithTimeout(client, EVIDENCE_QUERY, {
      variables: { orderId: `gid://shopify/Order/${externalOrderId}` },
    });
    order = response?.data?.order;
  } catch (err) {
    console.warn('[WMS_WRITEBACK_RECONCILE_READ_FAILED]', { shopId, attemptId, error: (err as Error).message });
    return 'inconclusive'; // no authoritative answer: never a conclusion, never a send
  }
  if (!order || !Array.isArray(order.fulfillments)) return 'inconclusive';

  const fulfillments = order.fulfillments as any[];
  const fos = readFulfillmentOrders(order);
  const scope = readOpenScope(fos.nodes, fos.complete);
  const fulfillmentsComplete = fulfillments.length < PAGE.fulfillments
    && fulfillments.every((f) => connectionComplete(f?.fulfillmentLineItems));
  const complete = fulfillmentsComplete && !scope.incomplete;

  const attemptAt = new Date(attempt.created_at).getTime() - WRITEBACK_RECOVERY_TIMING.createdAtSkewMs;
  const known = new Set(await withTenant(shopId, async (trx) => (await trx('shopify_fulfillment_writebacks')
    .where({ shop_id: shopId })
    .whereIn('state', LASYNCRO_CREATED_ATTEMPT_STATES)
    .pluck('shopify_fulfillment_id')).map((id: unknown) => String(id))));

  const recent = fulfillments.filter((f) => new Date(f?.createdAt).getTime() >= attemptAt);
  const candidates = recent.filter((f) => {
    if (!f?.id || known.has(String(f.id)) || INACTIVE_FULFILLMENT_STATUSES.has(String(f.status))) return false;
    const byLine: Record<string, number> = {};
    for (const edge of f?.fulfillmentLineItems?.edges ?? []) {
      const lineId = shopifyNumericId(edge?.node?.lineItem?.id);
      if (!lineId) return false;
      byLine[lineId] = (byLine[lineId] ?? 0) + Number(edge.node.quantity);
    }
    return sameQuantities(expected, byLine);
  });

  const sendBoundary = attemptSendBoundary(attempt);
  const evidence = {
    observedAt: now.toISOString(),
    sendBoundary: sendBoundary.toISOString(),
    complete,
    fulfillmentsReturned: fulfillments.length,
    recentFulfillments: recent.map((f) => ({ id: f?.id ?? null, status: f?.status ?? null, createdAt: f?.createdAt ?? null })),
    candidateIds: candidates.map((f) => String(f.id)),
    openRemaining: scope.actualRemaining,
    openBlocked: scope.blocked,
  };

  if (!complete) {
    console.warn('[WMS_WRITEBACK_RECONCILE_INCOMPLETE_EVIDENCE]', { shopId, attemptId, evidence });
    return 'inconclusive';
  }

  if (candidates.length === 1) {
    const fulfillmentId = String(candidates[0].id);
    const applied = await withTenant(shopId, async (trx) => {
      await lockOrder(trx, shopId, attempt.lasyncro_order_id);
      return trx('shopify_fulfillment_writebacks')
        .where({ shop_id: shopId, attempt_id: attemptId, state: 'uncertain' })
        .update({
          state: 'reconciled_created', shopify_fulfillment_id: fulfillmentId, resolution_source: 'evidence',
          resolution_evidence: JSON.stringify(evidence),
        });
    });
    console.info('[WMS_WRITEBACK_RECONCILED_CREATED]', { shopId, attemptId, fulfillmentId, applied });
    return applied === 1 ? 'reconciled_created' : 'not_uncertain';
  }

  const settled = now.getTime() - sendBoundary.getTime() >= WRITEBACK_RECOVERY_TIMING.notCreatedSettleMs;
  const nothingCreated = candidates.length === 0 && recent.length === 0 && settled && !scope.blocked
    && sameQuantities(expected, scope.actualRemaining);

  if (!nothingCreated) {
    console.warn('[WMS_WRITEBACK_RECONCILE_INCONCLUSIVE]', { shopId, attemptId, evidence });
    return 'inconclusive';
  }

  if (!authorization) {
    // H1-A: an eventually consistent "nothing there" never creates a replacement fulfillment on its own.
    await withTenant(shopId, (trx) =>
      raiseWritebackAlert(trx, shopId, attempt.lasyncro_order_id, attemptId, 'resend_authorization'));
    console.warn('[WMS_WRITEBACK_RESEND_AWAITS_AUTHORIZATION]', { shopId, attemptId, evidence });
    return 'awaiting_resend_authorization';
  }

  const applied = await withTenant(shopId, async (trx) => {
    await lockOrder(trx, shopId, attempt.lasyncro_order_id);
    const n = await trx('shopify_fulfillment_writebacks')
      .where({ shop_id: shopId, attempt_id: attemptId, state: 'uncertain' })
      .update({
        state: 'reconciled_not_created', resolution_source: 'evidence',
        resolution_evidence: JSON.stringify({ ...evidence, authorizedBy: authorization.userId }),
        resolved_by_user_id: authorization.userId, resolution_note: authorization.note.slice(0, 2000),
      });
    if (n !== 1) return 0;
    await trx('operator_audit_log').insert({
      shop_id: shopId,
      operator_id: authorization.userId,
      action_type: 'shopify_writeback_authorize_resend',
      entity_type: 'shopify_fulfillment_writeback',
      entity_id: attemptId,
      metadata: JSON.stringify({ lasyncro_order_id: attempt.lasyncro_order_id, note: authorization.note.slice(0, 2000), evidence }),
      occurred_at: trx.fn.now(),
    });
    // ONE replacement intent; it is sent only after its own fresh exact-scope check.
    await enqueueShopifyWriteback(trx, {
      lasyncroOrderId: attempt.lasyncro_order_id,
      shopId,
      externalOrderId,
      expectedRemaining: expected,
      trackingInfo: attempt.request?.trackingInfo ?? undefined,
    });
    return 1;
  });
  console.info('[WMS_WRITEBACK_RECONCILED_NOT_CREATED]', { shopId, attemptId, applied, authorizedBy: authorization.userId });
  return applied === 1 ? 'reconciled_not_created' : 'not_uncertain';
}

/**
 * Explicit owner/admin authorization of ONE resend for an uncertain attempt (H1-A). Complete, settled Shopify evidence
 * is re-read at authorization time; without it nothing changes (409 with the evidence outcome). Audited, attributed.
 */
export async function authorizeWritebackResend(input: {
  shopId: number;
  lasyncroOrderId: string;
  attemptId: string;
  userId: number;
  note: string;
  now?: Date;
}): Promise<{ httpStatus: number; body: Record<string, unknown> }> {
  const note = typeof input.note === 'string' ? input.note.trim() : '';
  if (!note) return { httpStatus: 400, body: { error: 'WRITEBACK_RESOLUTION_NOTE_REQUIRED' } };
  const row = await withTenant(input.shopId, (trx) => trx('shopify_fulfillment_writebacks')
    .where({ shop_id: input.shopId, attempt_id: input.attemptId, lasyncro_order_id: input.lasyncroOrderId })
    .first('state'));
  if (!row) return { httpStatus: 404, body: { error: 'WRITEBACK_ATTEMPT_NOT_FOUND' } };
  if (row.state !== 'uncertain') return { httpStatus: 409, body: { error: 'WRITEBACK_ATTEMPT_NOT_UNCERTAIN', state: row.state } };
  const outcome = await reconcileUncertainWriteback(input.shopId, input.attemptId, input.now ?? new Date(), {
    userId: input.userId, note,
  });
  if (outcome === 'reconciled_not_created') {
    return { httpStatus: 200, body: { attempt_id: input.attemptId, outcome } };
  }
  if (outcome === 'reconciled_created') {
    return { httpStatus: 200, body: { attempt_id: input.attemptId, outcome } }; // Shopify shows it exists: no resend
  }
  return { httpStatus: 409, body: { error: 'WRITEBACK_RESEND_NOT_PROVEN', outcome } };
}

/**
 * Explicit owner/admin resolution of an uncertain attempt: the operator takes responsibility in Shopify. The attempt
 * becomes 'acknowledged' (never re-sent, blocks further automatic attempts) with the operator and note recorded, and
 * an operator_audit_log row is written in the same transaction (fail-closed).
 */
export async function acknowledgeUncertainWriteback(input: {
  shopId: number;
  lasyncroOrderId: string;
  attemptId: string;
  userId: number;
  note: string;
}): Promise<{ httpStatus: number; body: Record<string, unknown> }> {
  const note = typeof input.note === 'string' ? input.note.trim() : '';
  if (!note) return { httpStatus: 400, body: { error: 'WRITEBACK_RESOLUTION_NOTE_REQUIRED' } };

  return withTenant(input.shopId, async (trx) => {
    await lockOrder(trx, input.shopId, input.lasyncroOrderId);
    const row = await trx('shopify_fulfillment_writebacks')
      .where({ shop_id: input.shopId, attempt_id: input.attemptId, lasyncro_order_id: input.lasyncroOrderId })
      .first('state');
    if (!row) return { httpStatus: 404, body: { error: 'WRITEBACK_ATTEMPT_NOT_FOUND' } };
    if (row.state !== 'uncertain') {
      return { httpStatus: 409, body: { error: 'WRITEBACK_ATTEMPT_NOT_UNCERTAIN', state: row.state } };
    }
    await trx('shopify_fulfillment_writebacks')
      .where({ shop_id: input.shopId, attempt_id: input.attemptId, state: 'uncertain' })
      .update({
        state: 'acknowledged', resolution_source: 'operator', resolved_by_user_id: input.userId,
        resolution_note: note.slice(0, 2000),
      });
    await trx('operator_audit_log').insert({
      shop_id: input.shopId,
      operator_id: input.userId,
      action_type: 'shopify_writeback_acknowledge',
      entity_type: 'shopify_fulfillment_writeback',
      entity_id: input.attemptId,
      metadata: JSON.stringify({ lasyncro_order_id: input.lasyncroOrderId, note: note.slice(0, 2000) }),
      occurred_at: trx.fn.now(),
    });
    return { httpStatus: 200, body: { attempt_id: input.attemptId, state: 'acknowledged' } };
  });
}

// ── recovery sweep ──────────────────────────────────────────────────────────

export interface WritebackRecoveryResult {
  executed: number;
  staleToUncertain: number;
  reconciled: number;
  awaitingAuthorization: number;
  alerted: number;
  /** Unresolved attempts examined this pass (all queued/pending + the uncertain budget). */
  examined: number;
  /** Uncertain attempts examined this pass (≤ uncertainReconcileBudget). */
  uncertainExamined: number;
}

/**
 * created_key: created_at as fixed-width UTC text with microseconds (YYYY-MM-DDTHH:MI:SS.USZ). A JS Date would drop
 * microseconds, and rows written by one statement share created_at exactly, so a truncated cursor could re-read the
 * same page forever. The fixed-width text sorts exactly like the timestamp and round-trips through ::timestamptz.
 */
interface LocatorRow { attempt_id: string; shop_id: number; created_key: string }
interface LocatorCursor { createdKey: string; attemptId: string }

/** One keyset page from the 0242 SECURITY DEFINER locator (discovery columns only). */
async function locatePage(states: string[], after: LocatorCursor | null): Promise<LocatorRow[]> {
  const located = await systemQuery(db.raw(
    `SELECT attempt_id, shop_id,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_key
       FROM public.list_unresolved_shopify_writebacks_page(?::text[], ?::timestamptz, ?::uuid, ?::int)`,
    [states, after?.createdKey ?? null, after?.attemptId ?? null, WRITEBACK_RECOVERY_TIMING.locatorPageSize]
  ));
  return located.rows as LocatorRow[];
}

/**
 * Rotating cursor for uncertain attempts (per process). Each pass resumes where the previous pass's budget ended and
 * wraps around, so every uncertain attempt is revisited however many there are. Correctness never depends on it:
 * every transition is a conditional update under the order lock, so concurrent or overlapping passes are safe.
 */
let uncertainCursor: LocatorCursor | null = null;

/** Test hook: reset the rotating uncertain cursor. */
export function resetWritebackRecoveryCursor(): void {
  uncertainCursor = null;
}

/**
 * One recovery pass, cross-tenant through the 0242 paged locator; each row is re-read and changed under its own tenant.
 *   1. queued + pending — the COMPLETE set, page by page (H1-B: old unresolved rows can no longer hide newer ones):
 *        queued older than the grace period → executed (nothing was ever sent; the claim is atomic)
 *        pending claimed longer ago than the stale threshold → uncertain + alert (never re-sent)
 *   2. uncertain — up to uncertainReconcileBudget attempts from the rotating cursor:
 *        Shopify evidence reconciliation (never sends); otherwise alert (idempotent per attempt and reason)
 * Errors on one attempt never stop the pass.
 */
export async function runShopifyWritebackRecoveryCycle(now: Date = new Date()): Promise<WritebackRecoveryResult> {
  const result: WritebackRecoveryResult = {
    executed: 0, staleToUncertain: 0, reconciled: 0, awaitingAuthorization: 0, alerted: 0, examined: 0, uncertainExamined: 0,
  };

  // 1. queued + pending: walk everything.
  let cursor: LocatorCursor | null = null;
  for (;;) {
    const page = await locatePage(['queued', 'pending'], cursor);
    for (const locator of page) {
      result.examined += 1;
      await recoverOne(locator, now, result);
    }
    if (page.length < WRITEBACK_RECOVERY_TIMING.locatorPageSize) break;
    const last = page[page.length - 1];
    cursor = { createdKey: last.created_key, attemptId: last.attempt_id };
  }

  // 2. uncertain: bounded per pass, rotating; each attempt at most once per pass.
  let budget = WRITEBACK_RECOVERY_TIMING.uncertainReconcileBudget;
  const startedAt = uncertainCursor; // null: this pass starts at the beginning
  let wrapped = startedAt === null;
  outer: while (budget > 0) {
    const page = await locatePage(['uncertain'], uncertainCursor);
    if (page.length === 0) {
      uncertainCursor = null;
      if (wrapped) break; // the whole set was visited this pass
      wrapped = true; // end reached: wrap around once, up to where this pass started
      continue;
    }
    for (const locator of page) {
      if (budget <= 0) break outer;
      if (wrapped && startedAt && !cursorBefore(locator, startedAt)) { uncertainCursor = startedAt; break outer; }
      result.examined += 1;
      result.uncertainExamined += 1;
      budget -= 1;
      await recoverOne(locator, now, result);
      uncertainCursor = { createdKey: locator.created_key, attemptId: locator.attempt_id };
    }
  }

  return result;
}

/** (created_at, attempt_id) of `row` sorts strictly before `cursor`, matching the 0242 keyset order. */
function cursorBefore(row: LocatorRow, cursor: LocatorCursor): boolean {
  // uuid order in PostgreSQL is bytewise, i.e. the order of the lowercase hex text.
  return row.created_key < cursor.createdKey
    || (row.created_key === cursor.createdKey && row.attempt_id.toLowerCase() < cursor.attemptId.toLowerCase());
}

async function recoverOne(locator: LocatorRow, now: Date, result: WritebackRecoveryResult): Promise<void> {
  try {
    const attempt = await readAttempt(locator.shop_id, locator.attempt_id);
    if (!attempt) return;
    const age = now.getTime() - new Date(attempt.created_at).getTime();

    if (attempt.state === 'queued') {
      if (age >= WRITEBACK_RECOVERY_TIMING.queuedAlertMs) {
        await withTenant(attempt.shop_id, (trx) =>
          raiseWritebackAlert(trx, attempt.shop_id, attempt.lasyncro_order_id, attempt.attempt_id, 'queued_stalled'));
        result.alerted += 1;
      }
      if (age < WRITEBACK_RECOVERY_TIMING.queuedGraceMs) return;
      const outcome = await writeShopifyFulfillment({
        lasyncroOrderId: attempt.lasyncro_order_id,
        shopId: attempt.shop_id,
        externalOrderId: String(attempt.request?.externalOrderId ?? ''),
        expectedRemaining: attempt.request?.expectedRemaining ?? {},
        trackingInfo: attempt.request?.trackingInfo ?? undefined,
        queuedAttemptId: attempt.attempt_id,
      });
      result.executed += 1;
      if (outcome === 'skipped_scope_mismatch' || outcome === 'skipped_incomplete_scope') {
        await withTenant(attempt.shop_id, (trx) => raiseWritebackAlert(trx, attempt.shop_id, attempt.lasyncro_order_id,
          attempt.attempt_id, outcome === 'skipped_scope_mismatch' ? 'skipped' : 'skipped_incomplete'));
      }
      return;
    }

    if (attempt.state === 'pending') {
      const claimedAt = attemptSendBoundary(attempt).getTime();
      if (now.getTime() - claimedAt < WRITEBACK_RECOVERY_TIMING.pendingStaleMs) return;
      const moved = await withTenant(attempt.shop_id, async (trx) => {
        await lockOrder(trx, attempt.shop_id, attempt.lasyncro_order_id);
        const n = await trx('shopify_fulfillment_writebacks')
          .where({ shop_id: attempt.shop_id, attempt_id: attempt.attempt_id, state: 'pending' })
          .update({
            state: 'uncertain', resolution_source: 'recovery',
            outcome_detail: 'stale pending: the sending process ended before an outcome was recorded',
          });
        if (n === 1) await raiseWritebackAlert(trx, attempt.shop_id, attempt.lasyncro_order_id, attempt.attempt_id, 'stale_pending');
        return n;
      });
      result.staleToUncertain += moved;
      return;
    }

    if (attempt.state === 'uncertain') {
      const outcome = await reconcileUncertainWriteback(attempt.shop_id, attempt.attempt_id, now);
      if (outcome === 'reconciled_created') {
        result.reconciled += 1;
      } else if (outcome === 'awaiting_resend_authorization') {
        result.awaitingAuthorization += 1; // alerted inside (resend_authorization)
      } else if (outcome === 'inconclusive') {
        await withTenant(attempt.shop_id, (trx) =>
          raiseWritebackAlert(trx, attempt.shop_id, attempt.lasyncro_order_id, attempt.attempt_id, 'uncertain'));
        result.alerted += 1;
      }
    }
  } catch (err) {
    console.error('[WMS_WRITEBACK_RECOVERY_ERROR]', {
      shopId: locator.shop_id, attemptId: locator.attempt_id, error: (err as Error).message,
    });
  }
}

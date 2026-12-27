import crypto from 'crypto';
import type { Request, Response } from 'express';
import db, { systemQuery, withTenant } from '@lasyncro/backend-core/db.js';
import { ShopifyWebhookAdapter } from '../webhooks/adapters/shopify.adapter.js';
import { createNotificationOccurrenceInTransaction } from '../../services/notifications/notificationOccurrence.service.js';
import { createNotificationDeliveryTransport } from '../../services/notifications/notificationDeliveryTransport.service.js';
import { lockShopifyAdminCredentialRotation } from '../../services/shopify/shopifyAdminCredential.repository.js';
import {
  lockShopifyUninstallHoldGuard, rearmExhaustedShopifyUninstallVerification,
} from '../../services/shopify/shopifyUninstallVerification.repository.js';
import type { DeliveryTransport } from '../../services/notifications/notificationDeliveryExecution.service.js';

const TOPICS = new Set(['customers/data_request', 'customers/redact', 'shop/redact']);
const TABLE = 'shopify_privacy_requests';
const MAX_ATTEMPTS = 5;

function numericCustomerId(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const customer = (payload as { customer?: unknown }).customer;
  if (!customer || typeof customer !== 'object') return null;
  const value = (customer as { id?: unknown }).id;
  const raw = typeof value === 'string' ? value : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : '';
  const match = /^(?:gid:\/\/shopify\/Customer\/)?([1-9][0-9]*)$/.exec(raw);
  return match?.[1] ?? null;
}

function triggeredAt(req: Request): Date | null {
  const raw = req.headers['x-shopify-triggered-at'];
  const value = typeof raw === 'string' ? new Date(raw) : null;
  return value && Number.isFinite(value.getTime()) ? value : null;
}

function signedBodyDigest(req: Request): string | null {
  const raw = (req as unknown as { rawBody?: unknown }).rawBody;
  return Buffer.isBuffer(raw) ? crypto.createHash('sha256').update(raw).digest('hex') : null;
}

// Review exports contain only customer/order personal fields. In particular,
// internal costs, credentials and arbitrary operational JSON keys never cross
// the owner download boundary even when stored on a matched order event.
const EXPORT_JSON_KEYS = new Set([
  'id', 'customer', 'customer_id', 'hashedId', 'email', 'first_name', 'last_name',
  'name', 'recipient', 'phone', 'shipping_address', 'billing_address',
  'address1', 'address2', 'city', 'zip', 'province', 'country', 'country_code',
  'shipping_lines', 'title', 'tracking_number', 'location',
]);
function personalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(personalJson);
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.entries(value).filter(([key]) => EXPORT_JSON_KEYS.has(key))
      .map(([key, item]) => [key, personalJson(item)]));
  return value;
}

/** Called only behind shopify.verify.middleware's raw-body HMAC check. */
export async function shopifyPrivacyWebhookHandler(req: Request, res: Response): Promise<Response> {
  let envelope;
  try { envelope = ShopifyWebhookAdapter.toEnvelope(req); }
  catch { return res.status(400).json({ error: 'INVALID_PRIVACY_WEBHOOK' }); }
  if (!TOPICS.has(envelope.eventType) || !envelope.shopDomain) {
    return res.status(400).json({ error: 'INVALID_PRIVACY_WEBHOOK' });
  }
  try {
    const lookup = await systemQuery(db.raw('SELECT shop_id FROM public.resolve_shopify_reinstall_shop(?)', [envelope.shopDomain]));
    const shopId = Number(lookup.rows?.[0]?.shop_id);
    if (!Number.isSafeInteger(shopId) || shopId <= 0) throw new Error('PRIVACY_SHOP_UNRESOLVED');
    const customerId = numericCustomerId(envelope.rawPayload);
    const receiptId = await withTenant(shopId, async trx => {
      const installation = await trx('shopify_app_installations as i')
        .leftJoin('shopify_admin_credentials as c', function joinCredential() {
          this.on('c.installation_id', '=', 'i.id').andOn('c.shop_id', '=', 'i.shop_id');
        })
        .where('i.shop_id', shopId).andWhere('i.shop_domain', envelope.shopDomain)
        .first('i.id', 'c.credential_generation');
      if (!installation) throw new Error('PRIVACY_INSTALLATION_UNRESOLVED');
      await trx(TABLE).insert({
        shop_id: shopId, shop_domain: envelope.shopDomain,
        event_id: envelope.eventId, topic: envelope.eventType,
        customer_numeric_id: customerId,
        installation_id: installation.id,
        credential_generation: installation.credential_generation ?? null,
        // D05: period snapshot at ingress plus Shopify's own trigger time; a request
        // without either is never allowed to erase (privacy_request_in_current_epoch).
        installation_epoch: trx.raw('public.privacy_installation_epoch(?, ?)', [shopId, installation.id]),
        shopify_triggered_at: triggeredAt(req),
        // Signed anchor: the raw body verified by shopify.verify.middleware's HMAC check.
        payload_sha256: signedBodyDigest(req),
        // shop/redact proceeds to the M3 executor gates; a customer topic without a
        // resolvable customer id can never authorize work.
        status: envelope.eventType === 'shop/redact' || customerId ? 'PENDING' : 'ESCALATED',
        error_code: !customerId && envelope.eventType !== 'shop/redact' ? 'CUSTOMER_ID_UNRESOLVED' : null,
      }).onConflict(['shop_id', 'topic', 'event_id']).ignore();
      const receipt = await trx(TABLE).where({ shop_id: shopId, topic: envelope.eventType, event_id: envelope.eventId }).first('id');
      if (!receipt) throw new Error('PRIVACY_RECEIPT_MISSING');
      return String(receipt.id);
    });
    if (envelope.eventType === 'customers/data_request' && customerId) {
      await prepareCustomerReviewExport(shopId, receiptId);
    } else if (envelope.eventType === 'customers/redact' && customerId) {
      await executeCustomerRedaction(shopId, receiptId);
    } else if (envelope.eventType === 'shop/redact') {
      await executeShopRedaction(shopId, receiptId);
    }
    // Receipt is durable. No privacy outcome is reported as complete here.
    return res.status(200).json({ status: 'received' });
  } catch (error) {
    console.error('[SHOPIFY_PRIVACY_RECEIPT_FAILED]', { kind: 'PERSISTENCE_OR_PROCESSING_FAILURE' });
    return res.status(500).json({ status: 'retry' });
  }
}

/** Lease one due request of `topic`; escalates at the deadline or retry boundary. */
async function claimRequest(shopId: number, receiptId: string, topic: string): Promise<number | false> {
  return withTenant(shopId, async trx => {
    const row = await trx(TABLE).where({ id: receiptId, shop_id: shopId,
      topic }).forUpdate().first();
    if (!row || row.status === 'COMPLETED' || row.status === 'ESCALATED') return false;
    if (new Date(row.deadline_at).getTime() <= Date.now() || Number(row.attempt_count) >= MAX_ATTEMPTS) {
      await trx(TABLE).where({ id: receiptId, shop_id: shopId }).update({
        status: 'ESCALATED', lease_expires_at: null,
        error_code: new Date(row.deadline_at).getTime() <= Date.now()
          ? 'PRIVACY_DEADLINE_EXCEEDED' : 'PRIVACY_RETRY_EXHAUSTED', updated_at: new Date(),
      });
      return false;
    }
    if (row.status === 'REVIEW_REQUIRED' && row.review_available_until
      && new Date(row.review_available_until).getTime() <= Date.now()) {
      await trx(TABLE).where({ id: receiptId, shop_id: shopId }).update({
        status: 'ESCALATED', error_code: 'REVIEW_WINDOW_EXPIRED', updated_at: new Date(),
      });
      return false;
    }
    if (row.status === 'REVIEW_REQUIRED' && row.review_available_until
      && new Date(row.review_available_until).getTime() > Date.now()) return false;
    if (row.status === 'PROCESSING' && row.lease_expires_at && new Date(row.lease_expires_at).getTime() > Date.now()) return false;
    if (row.status === 'FAILED' && new Date(row.next_attempt_at).getTime() > Date.now()) return false;
    await trx(TABLE).where({ id: receiptId, shop_id: shopId }).update({
      status: 'PROCESSING', attempt_count: Number(row.attempt_count) + 1,
      lease_expires_at: new Date(Date.now() + 5 * 60_000), error_code: null,
      updated_at: new Date(),
    });
    return Number(row.attempt_count) + 1;
  });
}

/** Retryable tenant-scoped preparation; successful preparation remains review-required. */
export async function prepareCustomerReviewExport(shopId: number, receiptId: string): Promise<void> {
  const claimed = await claimRequest(shopId, receiptId, 'customers/data_request');
  if (!claimed) return;
  try {
    await withTenant(shopId, async trx => {
      const row = await trx(TABLE).where({ id: receiptId, shop_id: shopId,
        topic: 'customers/data_request', status: 'PROCESSING', attempt_count: claimed }).forUpdate().first();
      if (!row || !row.customer_numeric_id) throw new Error('PRIVACY_CUSTOMER_ID_UNRESOLVED');
      const customerHash = crypto.createHash('sha256')
        .update(`${shopId}:${row.customer_numeric_id}`).digest('hex');
      // Prove the relational subset is readable as the restricted role. The
      // request remains REVIEW_REQUIRED until the complete data inventory is certified.
      await trx('customers').where({ shop_id: shopId, external_customer_id: customerHash }).count('* as count').first();
      await trx('orders').where({ shop_id: shopId, customer_hashed_id: customerHash }).count('* as count').first();
      await trx(TABLE).where({ id: receiptId, shop_id: shopId, status: 'PROCESSING', attempt_count: claimed }).update({
        status: 'REVIEW_REQUIRED', lease_expires_at: null,
        review_available_until: new Date(Date.now() + 24 * 60 * 60_000), updated_at: new Date(),
      });
      const owners = await trx('shop_memberships')
        .where({ shop_id: shopId, role: 'owner' }).whereNull('revoked_at').select('user_id');
      for (const owner of owners) {
        const notice = await createNotificationOccurrenceInTransaction(trx, {
          shopId, userId: Number(owner.user_id), conditionKey: 'privacy_review_required',
          sourceType: 'shopify_privacy_request', sourceId: receiptId,
          occurrenceKey: `privacy-review:${receiptId}`,
          sourceFingerprint: receiptId,
          title: 'Privacy request needs review',
          message: 'A Shopify customer data request needs your review in Settings.',
          context: { requestId: receiptId },
          actionOverride: {
            route: `/settings/connections?connection=shopify&tab=privacy&request=${encodeURIComponent(receiptId)}`,
            label: 'Review privacy request',
          },
        });
        if (notice.status === 'created') {
          const deliveredAt = new Date();
          await trx('notification_deliveries').insert({
            notification_event_id: notice.notification.id, channel: 'in_app',
            status: 'delivered', attempt_count: 0, next_attempt_at: null,
            sent_at: deliveredAt, delivered_at: deliveredAt,
            created_at: deliveredAt, updated_at: deliveredAt,
          });
        }
      }
    });
  } catch (error) {
    await withTenant(shopId, async trx => {
      await trx(TABLE).where({ id: receiptId, shop_id: shopId, status: 'PROCESSING', attempt_count: claimed }).update({
        status: claimed >= MAX_ATTEMPTS ? 'ESCALATED' : 'FAILED', lease_expires_at: null,
        next_attempt_at: new Date(Date.now() + Math.min(5 * 60_000 * 2 ** (claimed - 1), 60 * 60_000)),
        error_code: claimed >= MAX_ATTEMPTS ? 'PRIVACY_RETRY_EXHAUSTED' : 'EXPORT_PREPARATION_FAILED',
        updated_at: new Date(),
      });
    });
    throw error;
  }
}

async function recordAttemptFailure(shopId: number, receiptId: string, claimed: number, code: string): Promise<void> {
  await withTenant(shopId, async trx => {
    await trx(TABLE).where({ id: receiptId, shop_id: shopId, status: 'PROCESSING', attempt_count: claimed }).update({
      status: claimed >= MAX_ATTEMPTS ? 'ESCALATED' : 'FAILED', lease_expires_at: null,
      next_attempt_at: new Date(Date.now() + Math.min(5 * 60_000 * 2 ** (claimed - 1), 60 * 60_000)),
      error_code: claimed >= MAX_ATTEMPTS ? 'PRIVACY_RETRY_EXHAUSTED' : code,
      updated_at: new Date(),
    });
  });
}

/**
 * D03 customer redaction. Scope is derived inside the bounded executor
 * function from this durable receipt only; sf_app holds no direct authority.
 */
export async function executeCustomerRedaction(shopId: number, receiptId: string): Promise<void> {
  const claimed = await claimRequest(shopId, receiptId, 'customers/redact');
  if (!claimed) return;
  try {
    await withTenant(shopId, trx => trx.raw(
      'SELECT public.execute_shopify_customer_redaction(?::uuid) AS outcome', [receiptId]));
  } catch (error) {
    await recordAttemptFailure(shopId, receiptId, claimed, 'REDACTION_FAILED');
    throw error;
  }
}

/**
 * C2.2: an identical shop/redact from an earlier period needs a 48-hour-old verified uninstall
 * (migration 0281). Local settlement trails Shopify by minutes, so a genuine request can arrive
 * just before that; wait for it. An earlier copy is not deferred: the gate escalates it.
 */
async function deferRepeatedShopRedaction(shopId: number, receiptId: string): Promise<boolean> {
  return withTenant(shopId, async trx => {
    const result = await trx.raw(`
      UPDATE shopify_privacy_requests r
      SET status = 'PENDING', error_code = 'PRIVACY_REDACTION_WINDOW_PENDING',
          next_attempt_at = ending.uninstalled_at + interval '48 hours', updated_at = now()
      FROM (SELECT installation_id, max(uninstalled_at) AS uninstalled_at
            FROM shopify_privacy_installation_markers WHERE shop_id = :shopId GROUP BY installation_id) ending
      WHERE r.id = :receiptId AND r.shop_id = :shopId AND r.topic = 'shop/redact'
        AND r.status IN ('PENDING', 'FAILED') AND ending.installation_id = r.installation_id
        AND r.installation_epoch = public.privacy_installation_epoch(r.shop_id, r.installation_id)
        AND EXISTS (SELECT 1 FROM shopify_app_installations i
          WHERE i.id = r.installation_id AND i.shop_id = r.shop_id AND i.uninstalled_at IS NOT NULL)
        AND ending.uninstalled_at < r.created_at
        AND ending.uninstalled_at > now() - interval '48 hours'
        AND ending.uninstalled_at <= now() - interval '47 hours'
        AND EXISTS (SELECT 1 FROM shopify_privacy_requests o
          WHERE o.shop_id = r.shop_id AND o.topic = r.topic AND o.payload_sha256 = r.payload_sha256
            AND o.installation_epoch < r.installation_epoch)
      RETURNING r.id`, { shopId, receiptId });
    return result.rows.length > 0;
  });
}

const ERASURE_LOCK_ATTEMPTS = 5;

/**
 * Serialize an erasure with every installation transition before the executor re-reads
 * authority: T2, then the tenant row (the canonical order), then the exclusive erasure lock.
 * lock_timeout stays below PostgreSQL's 1s deadlock_timeout, so this transaction always yields,
 * holding nothing, to a writer that is already inside the tenant.
 */
async function eraseShopSerialized(shopId: number, receiptId: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await withTenant(shopId, async trx => {
        await trx.raw("SET LOCAL lock_timeout = '750ms'");
        await lockShopifyAdminCredentialRotation(trx, shopId);
        await lockShopifyUninstallHoldGuard(trx, shopId);
        await trx.raw("SELECT pg_advisory_xact_lock(hashtextextended('privacy_shop_erasure:' || ?::text, 1076))", [shopId]);
        await trx.raw('SET LOCAL lock_timeout = DEFAULT');
        const result = await trx.raw('SELECT public.execute_shopify_shop_redaction(?::uuid) AS outcome', [receiptId]);
        if (result.rows?.[0]?.outcome === 'ESCALATED_NOT_FENCED') {
          await rearmExhaustedShopifyUninstallVerification(trx, shopId);
        }
      });
      return;
    } catch (error) {
      if ((error as { code?: string })?.code !== '55P03' || attempt >= ERASURE_LOCK_ATTEMPTS) throw error;
    }
  }
}

/**
 * D04 shop erasure. The bounded executor checks shop identity, the request's installation
 * period and fenced authority before any deletion; success stays non-final (ESCALATED /
 * EXTERNAL_ERASURE_OUTSTANDING) while external obligations remain.
 */
export async function executeShopRedaction(shopId: number, receiptId: string): Promise<void> {
  if (await deferRepeatedShopRedaction(shopId, receiptId)) return;
  const claimed = await claimRequest(shopId, receiptId, 'shop/redact');
  if (!claimed) return;
  try {
    await eraseShopSerialized(shopId, receiptId);
  } catch (error) {
    await recordAttemptFailure(shopId, receiptId, claimed, 'SHOP_ERASURE_FAILED');
    throw error;
  }
}

/** Durable operator notice, independent of merchant users erased by shop/redact.
 * Resend receives only a request UUID, topic and non-identifying status code.
 * Its delivery ID, stable per request and outcome, is also its provider idempotency key on retry.
 */
export function isPrivacyEscalationRecipient(recipient: string | undefined): recipient is string {
  return !!recipient && /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(recipient);
}

export async function sendPrivacyEscalation(shopId: number, receiptId: string,
  transport: DeliveryTransport = createNotificationDeliveryTransport(),
  recipient: string | undefined = process.env.PRIVACY_ESCALATION_EMAIL): Promise<'sent' | 'failed' | 'skipped'> {
  const claim = await withTenant(shopId, async trx => {
    const row = await trx(TABLE).where({ id: receiptId, shop_id: shopId }).forUpdate().first();
    const now = Date.now();
    if (!row || row.status !== 'ESCALATED' || row.escalation_notified_at
      || (row.escalation_notice_next_at && new Date(row.escalation_notice_next_at).getTime() > now)
      || (row.escalation_notice_lease_until && new Date(row.escalation_notice_lease_until).getTime() > now)) return null;
    const attempt = Number(row.escalation_notice_attempts) + 1;
    await trx(TABLE).where({ id: receiptId, shop_id: shopId }).update({
      escalation_notice_attempts: attempt,
      escalation_notice_lease_until: new Date(now + 60_000),
      escalation_notice_error: null,
    });
    const rawCode = String(row.error_code ?? 'PRIVACY_ESCALATED');
    // A finished database erasure is not an escalation; only its follow-up is due.
    const erased = (row.error_code === 'EXTERNAL_ERASURE_OUTSTANDING' && !!row.db_redacted_at)
      || row.error_code === 'ERASURE_ALREADY_RECORDED';
    return { attempt, erased, topic: String(row.topic),
      code: /^[A-Z][A-Z0-9_]{0,80}$/.test(rawCode) ? rawCode : 'PRIVACY_ESCALATED' };
  });
  if (!claim) return 'skipped';
  let outcome: Awaited<ReturnType<DeliveryTransport>>;
  if (!isPrivacyEscalationRecipient(recipient)) {
    outcome = { kind: 'terminal_failure', error: 'PRIVACY_ESCALATION_RECIPIENT_MISSING', terminalReason: 'configuration' };
  } else {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    try {
      outcome = await transport({ deliveryId: `${receiptId}:${claim.code}`, notificationEventId: receiptId,
        shopId, userId: 0, channel: 'email', recipient,
        title: claim.erased ? 'LaSyncro privacy erasure completed' : 'LaSyncro privacy request escalated',
        body: `Privacy request ${receiptId}; topic ${claim.topic}; code ${claim.code}. ${!claim.erased
          ? 'Review the restricted privacy case record.'
          : claim.code === 'ERASURE_ALREADY_RECORDED'
            ? 'This period was already erased. No action is needed; it closes with the original request.'
            : 'The database erasure succeeded. Complete the follow-up checks in the restricted case record.'}`,
        action: null }, { signal: controller.signal, deadlineAt: Date.now() + 20_000 });
    } catch {
      outcome = { kind: 'retryable_failure', error: 'PRIVACY_ESCALATION_TRANSPORT_FAILED' };
    } finally { clearTimeout(timeout); }
  }
  await withTenant(shopId, trx => trx(TABLE)
    .where({ id: receiptId, shop_id: shopId, status: 'ESCALATED', escalation_notice_attempts: claim.attempt })
    .update(outcome.kind === 'accepted'
      ? { escalation_notified_at: new Date(), escalation_notice_lease_until: null,
        escalation_notice_next_at: null, escalation_notice_error: null }
      : { escalation_notice_lease_until: null,
        escalation_notice_next_at: new Date(Date.now() + Math.min(5 * 60_000 * 2 ** Math.min(claim.attempt - 1, 4), 60 * 60_000)),
        escalation_notice_error: outcome.error }));
  if (outcome.kind !== 'accepted') {
    console.error('[SHOPIFY_PRIVACY_ESCALATION_NOTICE_FAILED]', { requestId: receiptId, code: outcome.error });
    return 'failed';
  }
  return 'sent';
}

/** Durable sweep: only tenant identifiers cross the privileged discovery boundary. */
export async function runShopifyPrivacyRecoveryCycle(): Promise<{ examined: number; failed: number }> {
  const result = await systemQuery(db.raw('SELECT shop_id FROM public.list_due_shopify_privacy_tenants()'));
  let examined = 0;
  let failed = 0;
  for (const tenant of result.rows as Array<{ shop_id: number }>) {
    const shopId = Number(tenant.shop_id);
    try {
      const ids = await withTenant(shopId, trx => trx(TABLE)
        .where({ shop_id: shopId })
        .whereIn('topic', ['customers/data_request', 'customers/redact', 'shop/redact'])
        .whereIn('status', ['PENDING', 'FAILED', 'PROCESSING', 'REVIEW_REQUIRED'])
        .where(q => q.where('deadline_at', '<=', new Date())
          .orWhere(q2 => q2.whereIn('status', ['PENDING', 'FAILED']).where('next_attempt_at', '<=', new Date()))
          .orWhere(q2 => q2.where('status', 'PROCESSING').where('lease_expires_at', '<=', new Date()))
          .orWhere(q2 => q2.where('status', 'REVIEW_REQUIRED').where('review_available_until', '<=', new Date())))
        .orderBy('created_at').limit(100).select('id', 'topic'));
      for (const row of ids) {
        examined++;
        try {
          if (row.topic === 'customers/redact') await executeCustomerRedaction(shopId, String(row.id));
          else if (row.topic === 'shop/redact') await executeShopRedaction(shopId, String(row.id));
          else await prepareCustomerReviewExport(shopId, String(row.id));
        }
        catch { failed++; }
      }
      const escalations = await withTenant(shopId, trx => trx(TABLE)
        .where({ shop_id: shopId, status: 'ESCALATED' }).whereNull('escalation_notified_at')
        .where(q => q.whereNull('escalation_notice_next_at').orWhere('escalation_notice_next_at', '<=', new Date()))
        .where(q => q.whereNull('escalation_notice_lease_until').orWhere('escalation_notice_lease_until', '<=', new Date()))
        .orderBy('created_at').limit(100).select('id'));
      for (const row of escalations) {
        examined++;
        try { if (await sendPrivacyEscalation(shopId, String(row.id)) === 'failed') failed++; }
        catch { failed++; console.error('[SHOPIFY_PRIVACY_ESCALATION_NOTICE_FAILED]', { requestId: String(row.id), code: 'PERSISTENCE_FAILURE' }); }
      }
    } catch (error) {
      failed++;
      console.error('[SHOPIFY_PRIVACY_RECOVERY_TENANT_FAILED]', { shopId });
    }
  }
  return { examined, failed };
}

function owner(req: Request): boolean {
  return req.user?.actorType === 'shop_user' && !!req.user.shopId
    && Array.isArray(req.user.roles) && req.user.roles.includes('owner');
}

export async function retryPrivacyRequest(req: Request, res: Response): Promise<Response> {
  if (!owner(req)) return res.status(403).json({ error: 'OWNER_REQUIRED' });
  const shopId = req.user!.shopId!;
  const requestId = typeof req.params.id === 'string' ? req.params.id : '';
  if (!/^[0-9a-f-]{36}$/i.test(requestId)) return res.status(400).json({ error: 'INVALID_REQUEST_ID' });
  try {
    await prepareCustomerReviewExport(shopId, requestId);
    const row = await withTenant(shopId, trx => trx(TABLE)
      .where({ id: requestId, shop_id: shopId }).first('status', 'error_code'));
    return row ? res.status(202).json({ status: row.status, errorCode: row.error_code })
      : res.status(404).json({ error: 'NOT_FOUND' });
  } catch {
    return res.status(503).json({ error: 'RETRY_PENDING' });
  }
}

export async function listPrivacyRequests(req: Request, res: Response): Promise<Response> {
  if (!owner(req)) return res.status(403).json({ error: 'OWNER_REQUIRED' });
  const rows = await withTenant(req.user!.shopId!, trx => trx(TABLE)
    .where({ shop_id: req.user!.shopId! })
    .orderBy('created_at', 'desc')
    .select('id', 'topic', 'status', 'attempt_count', 'error_code',
      'review_available_until', 'review_downloaded_at', 'created_at', 'updated_at'));
  return res.json({ requests: rows });
}

/** Owner-only review export of tenant-scoped customer and linked order stores.
 * It is deliberately not a completed Shopify data-request response while
 * application logs and provider-hosted labels remain unverified.
 */
export async function downloadPrivacyReviewExport(req: Request, res: Response): Promise<Response> {
  if (!owner(req)) return res.status(403).json({ error: 'OWNER_REQUIRED' });
  const shopId = req.user!.shopId!;
  const requestId = typeof req.params.id === 'string' ? req.params.id : '';
  if (!/^[0-9a-f-]{36}$/i.test(requestId)) return res.status(400).json({ error: 'INVALID_REQUEST_ID' });
  const result = await withTenant(shopId, async trx => {
    const receipt = await trx(TABLE).where({ id: requestId, shop_id: shopId, topic: 'customers/data_request' })
      .first('id', 'status', 'customer_numeric_id', 'review_available_until');
    if (!receipt || !receipt.customer_numeric_id) return null;
    if (!receipt.review_available_until || new Date(receipt.review_available_until).getTime() <= Date.now())
      return { expired: true as const };
    const customerHash = crypto.createHash('sha256')
      .update(`${shopId}:${receipt.customer_numeric_id}`).digest('hex');
    const customers = await trx('customers').where({ shop_id: shopId, external_customer_id: customerHash })
      .select('email', 'first_name', 'last_name', 'created_at', 'updated_at');
    const orders = await trx('orders').where({ shop_id: shopId, customer_hashed_id: customerHash })
      .select('lasyncro_order_id', 'currency', 'total_price', 'payment_state',
        'shipping_name', 'shipping_address1', 'shipping_address2', 'shipping_city',
        'shipping_zip', 'shipping_phone', 'shipping_province', 'shipping_country_code',
        'order_created_at', 'order_updated_at',
        // Shopify's present figures for the same order (AMD-2).
        'shopify_financial_status', 'current_total_price', 'current_subtotal_price', 'current_total_tax',
        'total_received', 'total_refunded', 'total_outstanding', 'financials_source_at');
    const orderIds = orders.map(row => String(row.lasyncro_order_id));
    const lineItems = orderIds.length ? await trx('order_line_items')
      .whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'title', 'quantity', 'unit_price', 'line_total') : [];
    const refunds = orderIds.length ? await trx('refund_executions')
      .whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'total_refund_amount', 'returned_amount', 'pending_amount', 'executed_at') : [];
    const orderIdentities = orderIds.length ? await trx('external_order_identity_map')
      .where({ shop_id: shopId, platform: 'shopify' }).whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'external_order_id') : [];
    const externalOrderForms = orderIdentities.flatMap(row => {
      const id = String(row.external_order_id);
      return [id, `gid://shopify/Order/${id}`];
    });
    const customerIds = [receipt.customer_numeric_id, `gid://shopify/Customer/${receipt.customer_numeric_id}`];
    // Every JSON predicate is bound to this customer or to an order already
    // selected by orders.customer_hashed_id under the same tenant RLS context.
    const webhookPayloads = await trx('integration_webhook_events')
      .where({ shop_id: shopId, integration: 'shopify' })
      .whereRaw(`(
        payload #>> '{customer,id}' = ANY(?::text[])
        OR payload->>'customer_id' = ANY(?::text[])
        OR payload #>> '{customer,hashedId}' = ?
        OR payload->>'order_id' = ANY(?::text[])
        OR payload #>> '{order,id}' = ANY(?::text[])
        OR (event_type LIKE 'orders/%' AND payload->>'id' = ANY(?::text[]))
      )`, [customerIds, customerIds, customerHash, externalOrderForms, externalOrderForms, externalOrderForms])
      .select('event_type', 'payload');
    const domainEventPayloads = await trx('domain_events')
      .where({ shop_id: shopId })
      .whereRaw(`(
        event_payload #>> '{customer,id}' = ANY(?::text[])
        OR event_payload->>'customer_id' = ANY(?::text[])
        OR event_payload #>> '{customer,hashedId}' = ?
        OR event_payload->>'order_id' = ANY(?::text[])
        OR event_payload #>> '{order,id}' = ANY(?::text[])
        OR ((event_type LIKE 'orders/%' OR event_type LIKE 'orders.%')
          AND event_payload->>'id' = ANY(?::text[]))
      )`, [customerIds, customerIds, customerHash, externalOrderForms, externalOrderForms, externalOrderForms])
      .select('event_type', 'event_time', 'event_payload');
    const shipmentTracking = orderIds.length ? await trx('order_shipment_tracking')
      .where({ shop_id: shopId }).whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'carrier_code', 'tracking_number', 'tracking_url', 'label_url', 'label_pdf') : [];
    const shipmentTrackingExport = shipmentTracking.map(row => ({
      ...row,
      label_url: row.label_url ? '[provider URL withheld]' : null,
      tracking_url: row.tracking_url ? '[provider URL withheld]' : null,
      label_pdf: row.label_pdf ? Buffer.from(row.label_pdf).toString('base64') : null,
      label_pdf_encoding: row.label_pdf ? 'base64' : null,
    }));
    const carrierTrackingPayloads = orderIds.length ? await trx('parcel_tracking_events')
      .where({ shop_id: shopId }).whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'event_type', 'event_timestamp', 'location', 'raw_payload') : [];
    const labelPurchaseAttempts = orderIds.length ? await trx('carrier_label_purchase_attempts')
      .where({ shop_id: shopId }).whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'provider_api', 'outcome_detail', 'resolution_evidence', 'void_evidence') : [];
    const deliveryCommitments = orderIds.length ? await trx('order_delivery_commitments')
      .where({ shop_id: shopId }).whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'presented_name', 'shipping_lines') : [];
    const reconciliationIntents = orderIds.length ? await trx('order_reconciliation_intents')
      .where({ shop_id: shopId }).whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'observed') : [];
    const fulfillmentWritebacks = orderIds.length ? await trx('shopify_fulfillment_writebacks')
      .where({ shop_id: shopId }).whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'request', 'outcome_detail') : [];
    const packResolutionEvents = orderIds.length ? await trx('pack_order_resolution_events')
      .where({ shop_id: shopId }).whereIn('lasyncro_order_id', orderIds)
      .select('operation_id', 'lasyncro_order_id', 'outcome', 'request', 'result', 'recorded_at') : [];
    await trx(TABLE).where({ id: requestId, shop_id: shopId }).update({ review_downloaded_at: new Date() });
    return { receiptId: receipt.id, requestStatus: receipt.status,
      databaseComplete: false, externalComplete: false, complete: false,
      customerId: receipt.customer_numeric_id,
      coverage: [
        'customers', 'orders', 'order_line_items', 'refund_executions', 'external_order_identity_map',
        'integration_webhook_events', 'domain_events', 'order_shipment_tracking',
        'parcel_tracking_events', 'carrier_label_purchase_attempts', 'order_delivery_commitments',
        'order_reconciliation_intents', 'shopify_fulfillment_writebacks', 'pack_order_resolution_events',
      ],
      coverageGaps: [
        'founder-assisted review of remaining customer/order-linked free text and JSON is required before database coverage can be certified',
        'application logs from malformed order ingestion are not available through tenant-scoped storage',
        'provider-hosted label files referenced by label_url are not stored in this database',
      ],
      customers, orders, lineItems, refunds, orderIdentities,
      webhookPayloads: webhookPayloads.map(row => ({ ...row, payload: personalJson(row.payload) })),
      domainEventPayloads: domainEventPayloads.map(row => ({ ...row, event_payload: personalJson(row.event_payload) })),
      shipmentTracking: shipmentTrackingExport,
      carrierTrackingPayloads: carrierTrackingPayloads.map(row => ({ ...row, raw_payload: personalJson(row.raw_payload) })),
      labelPurchaseAttempts: labelPurchaseAttempts.map(row => ({ ...row,
        outcome_detail: personalJson(row.outcome_detail),
        resolution_evidence: personalJson(row.resolution_evidence), void_evidence: personalJson(row.void_evidence) })),
      deliveryCommitments: deliveryCommitments.map(row => ({ ...row, shipping_lines: personalJson(row.shipping_lines) })),
      reconciliationIntents: reconciliationIntents.map(row => ({ ...row, observed: personalJson(row.observed) })),
      fulfillmentWritebacks: fulfillmentWritebacks.map(row => ({ ...row,
        request: personalJson(row.request), outcome_detail: personalJson(row.outcome_detail) })),
      packResolutionEvents: packResolutionEvents.map(row => ({ ...row,
        request: personalJson(row.request), result: personalJson(row.result) })) };
  });
  if (!result) return res.status(404).json({ error: 'NOT_FOUND' });
  if ('expired' in result) return res.status(410).json({ error: 'REVIEW_EXPORT_EXPIRED' });
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="privacy-review-${requestId}.json"`);
  // Event and operational JSON can carry signed provider links or credentials.
  // These are access capabilities, not customer export data.
  const sensitiveKey = /^(?:label_?url|tracking_?url|api_?key|access_?token|refresh_?token|authorization|password|secret)$/i;
  return res.status(200).send(JSON.stringify(result, (key, value) =>
    sensitiveKey.test(key) && value != null ? '[withheld]' : value));
}

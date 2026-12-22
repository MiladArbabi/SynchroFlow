import type { Knex } from 'knex';
import db, { systemQuery, withTenant } from '@lasyncro/backend-core/db.js';
import { handleAppUninstalled } from '../../api/shopify/handlers/handleAppUninstalled.js';

export const SHOPIFY_UNINSTALL_VERIFICATIONS = 'shopify_uninstall_verifications';
export const SHOPIFY_UNINSTALL_BLOCKING_STATUSES = ['PENDING', 'PROCESSING', 'UNRESOLVED'] as const;
const MAX_ATTEMPTS = 5;

export interface ShopifyUninstallVerificationClaim {
  id: string;
  shopId: number;
  claimToken: string;
}

const ROTATION_LOCK_NAMESPACE = 'shopify_admin_credential_rotation';

/** Serialize a tenant's receipt and local apply commits without changing authority. */
export async function lockShopifyUninstallHoldGuard(trx: Knex.Transaction, shopId: number): Promise<void> {
  const row = await trx.raw('SELECT id FROM public.shops WHERE id = ? FOR NO KEY UPDATE', [shopId]);
  if (row.rows.length !== 1) throw new Error('SHOPIFY_HOLD_GUARD_TENANT_REQUIRED');
}


/**
 * Issue one reconnect OAuth state and, for an owner only, bind the
 * ORDER_UNPROVEN receipts visible to the same PostgreSQL statement snapshot.
 * The caller must already have set the tenant context on trx. A later
 * concurrent receipt cannot enter eligible. Returns the number bound.
 */
export async function issueShopifyOAuthStateWithRecoveryBinding(
  trx: Knex.Transaction,
  input: {
    shopId: number; userId: number; state: string;
    shopDomain: string; expiresAt: Date;
  },
): Promise<number> {
  const result = await trx.raw(`
    SELECT * FROM public.issue_shopify_oauth_state_with_recovery(
      ?::integer, ?::integer, ?::text, ?::text, ?::timestamptz
    )
  `, [input.shopId, input.userId, input.state, input.shopDomain, input.expiresAt]);
  const row = result.rows?.[0];
  if (!row || !/^[a-f0-9]{64}$/.test(String(row.oauth_state_hash))) {
    throw new Error('SHOPIFY_OAUTH_ISSUANCE_INVALID');
  }
  return Number(row.authorized_count);
}

export async function recordShopifyUninstallVerification(
  trx: Knex.Transaction,
  input: { shopId: number; eventId: string; shopDomain: string; rotationLockAcquired: boolean },
): Promise<void> {
  const event = await trx('integration_webhook_events')
    .where({ shop_id: input.shopId, integration: 'shopify', external_event_id: input.eventId,
      event_type: 'app/uninstalled', verified: true })
    .first('id');
  if (!event) throw new Error('SHOPIFY_UNINSTALL_VERIFIED_RECEIPT_REQUIRED');

  if (!input.rotationLockAcquired) {
    await trx(SHOPIFY_UNINSTALL_VERIFICATIONS).insert({
      shop_id: input.shopId,
      webhook_event_id: event.id,
      external_event_id: input.eventId,
      observed_installation_id: null,
      observed_credential_generation: null,
      reconnect_event_watermark_id: null,
      shop_domain: input.shopDomain,
      status: 'UNRESOLVED',
      outcome_code: 'ORDER_UNPROVEN',
    }).onConflict('webhook_event_id').ignore();
    return;
  }

  // READ COMMITTED obtains a new statement snapshot after the canonical lock.
  const authority = await trx('shopify_app_installations as installation')
    .leftJoin('shopify_admin_credentials as credential', function joinCredential() {
      this.on('credential.installation_id', '=', 'installation.id')
        .andOn('credential.shop_id', '=', 'installation.shop_id');
    })
    .where('installation.shop_id', input.shopId)
    .whereNull('installation.uninstalled_at')
    .orderBy('installation.id', 'desc')
    .first('installation.id', 'credential.credential_generation');

  let reconnectWatermark = '0';
  if (authority) {
    const integration = await trx('integrations')
      .where({ shop_id: input.shopId, platform: 'shopify' }).first('id');
    if (!integration) throw new Error('SHOPIFY_UNINSTALL_INTEGRATION_REQUIRED');
    const watermark = await trx('domain_events')
      .where({ shop_id: input.shopId, event_type: 'integration/sync_dispatch_requested' })
      .whereRaw("event_payload->>'source' = 'reconnect'")
      .whereRaw("event_payload->>'integration_id' = ?", [String(integration.id)])
      .whereRaw("event_payload->>'installation_id' = ?", [String(authority.id)])
      .whereRaw("event_payload->>'generation' ~ '^[0-9]+$'")
      .max<{ max: string | null }>('id as max').first();
    reconnectWatermark = watermark?.max == null ? '0' : String(watermark.max);
  }

  const inserted = await trx(SHOPIFY_UNINSTALL_VERIFICATIONS).insert({
    shop_id: input.shopId,
    webhook_event_id: event.id,
    external_event_id: input.eventId,
    observed_installation_id: authority?.id ?? null,
    observed_credential_generation: authority?.credential_generation ?? null,
    reconnect_event_watermark_id: authority ? reconnectWatermark : null,
    shop_domain: input.shopDomain,
    status: authority ? 'PENDING' : 'ALREADY_UNINSTALLED',
    outcome_code: authority ? null : 'NO_ACTIVE_AUTHORITY',
    resolved_at: authority ? null : trx.fn.now(),
  }).onConflict('webhook_event_id').ignore().returning('status');
  // The ledger follows the PERSISTED verification, never this attempt's
  // reading: only a terminal ALREADY_UNINSTALLED receipt is processed here.
  const persisted = inserted[0]?.status ?? (await trx(SHOPIFY_UNINSTALL_VERIFICATIONS)
    .where({ shop_id: input.shopId, webhook_event_id: event.id }).first('status'))?.status;
  if (persisted === 'ALREADY_UNINSTALLED') {
    await trx('integration_webhook_events')
      .where({ id: event.id, shop_id: input.shopId, integration: 'shopify', external_event_id: input.eventId })
      .update({ processing_status: 'processed', processing_error: null });
  }
}

export async function claimShopifyUninstallVerification(): Promise<ShopifyUninstallVerificationClaim | null> {
  const claimed = await systemQuery(db.raw('SELECT * FROM public.claim_shopify_uninstall_verification()'));
  const row = claimed.rows?.[0];
  return row ? { id: String(row.id), shopId: Number(row.shop_id), claimToken: String(row.claim_token) } : null;
}

export interface ShopifyUninstallVerificationAuthority {
  id: string;
  shopId: number;
  claimToken: string;
  externalEventId: string;
  installationId: number;
  generation: string | null;
  shopDomain: string;
  attemptCount: number;
}

export function readOwnedShopifyUninstallVerification(
  claim: ShopifyUninstallVerificationClaim,
): Promise<ShopifyUninstallVerificationAuthority | null> {
  return withTenant(claim.shopId, async trx => {
    const row = await trx(SHOPIFY_UNINSTALL_VERIFICATIONS)
      .where({ id: claim.id, shop_id: claim.shopId, claim_token: claim.claimToken, status: 'PROCESSING' })
      .whereRaw('lease_expires_at > pg_catalog.now()')
      .first('external_event_id', 'observed_installation_id', 'observed_credential_generation',
        'shop_domain', 'attempt_count');
    if (!row || row.observed_installation_id === null) return null;
    return {
      id: claim.id, shopId: claim.shopId, claimToken: claim.claimToken,
      externalEventId: row.external_event_id,
      installationId: Number(row.observed_installation_id),
      generation: row.observed_credential_generation == null ? null : String(row.observed_credential_generation),
      shopDomain: row.shop_domain,
      attemptCount: Number(row.attempt_count),
    };
  });
}

/**
 * The current installation period: its Shopify shop and when its authority was
 * last established (first install, or a later install/reconnect dispatch).
 */
export async function readShopifyInstallationPeriod(
  trx: Knex.Transaction,
  shopId: number,
  installationId: number,
): Promise<{ shopGid: string; startedAt: Date } | null> {
  const installation = await trx('shopify_app_installations')
    .where({ id: installationId, shop_id: shopId }).whereNull('uninstalled_at')
    .first('shop_gid', 'installed_at');
  if (!installation) return null;
  const authorized = await trx('domain_events')
    .where({ shop_id: shopId, event_type: 'integration/sync_dispatch_requested' })
    .whereRaw("event_payload->>'installation_id' = ?", [String(installationId)])
    .whereRaw("event_payload->>'source' IN ('install', 'reconnect')")
    .max<{ max: Date | null }>('event_time as max').first();
  return {
    shopGid: String(installation.shop_gid),
    startedAt: new Date(Math.max(new Date(installation.installed_at).getTime(),
      authorized?.max ? new Date(authorized.max).getTime() : 0)),
  };
}

export async function hasUnresolvedShopifyUninstallVerification(
  trx: Knex.Transaction,
  shopId: number,
  installationId: number,
): Promise<boolean> {
  const row = await trx(SHOPIFY_UNINSTALL_VERIFICATIONS)
    .where({ shop_id: shopId })
    .where(function relevantAuthority() {
      this.where({ observed_installation_id: installationId }).orWhereNull('observed_installation_id');
    })
    .whereIn('status', SHOPIFY_UNINSTALL_BLOCKING_STATUSES)
    .first('id');
  return !!row;
}

export async function readUnresolvedShopifyUninstallVerification(
  trx: Knex.Transaction,
  shopId: number,
): Promise<{ status: 'PENDING' | 'PROCESSING' | 'UNRESOLVED'; shopDomain: string } | null> {
  const row = await trx(SHOPIFY_UNINSTALL_VERIFICATIONS)
    .where({ shop_id: shopId }).whereIn('status', SHOPIFY_UNINSTALL_BLOCKING_STATUSES)
    .orderBy('created_at', 'desc').first('status', 'shop_domain');
  return row ? { status: row.status, shopDomain: row.shop_domain } : null;
}

export type ShopifyUninstallVerificationSettlement =
  | 'CURRENT_AUTHORITY_VERIFIED' | 'SUPERSEDED' | 'ALREADY_UNINSTALLED' | 'UNRESOLVED';

export async function settleShopifyUninstallVerification(
  authority: ShopifyUninstallVerificationAuthority,
  status: ShopifyUninstallVerificationSettlement,
  outcomeCode: string,
  /** Partner-recorded uninstall; required to settle ALREADY_UNINSTALLED by fencing. */
  uninstalledAt?: Date,
): Promise<boolean> {
  return withTenant(authority.shopId, async trx => {
    await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?), ?)', [ROTATION_LOCK_NAMESPACE, authority.shopId]);
    await lockShopifyUninstallHoldGuard(trx, authority.shopId);
    let finalStatus = status;
    let finalOutcome = outcomeCode;
    if (status === 'CURRENT_AUTHORITY_VERIFIED') {
      const current = await trx('shopify_admin_credentials')
        .where({ shop_id: authority.shopId, installation_id: authority.installationId })
        .first('credential_generation');
      // A moved generation alone is never recovery: stay blocking until the
      // proof-backed recovery path or a fresh verification resolves it.
      if (!current || String(current.credential_generation) !== authority.generation) {
        finalStatus = 'UNRESOLVED';
        finalOutcome = 'AUTHORITY_CHANGED';
      }
    }
    if (status === 'ALREADY_UNINSTALLED') {
      // Claim ownership is proven before anything is fenced: a stale worker settles nothing.
      const owned = await trx(SHOPIFY_UNINSTALL_VERIFICATIONS)
        .where({ id: authority.id, shop_id: authority.shopId, claim_token: authority.claimToken, status: 'PROCESSING' })
        .whereRaw('lease_expires_at > pg_catalog.now()')
        .forUpdate().first('id');
      if (!owned) return false;
      const period = await readShopifyInstallationPeriod(trx, authority.shopId, authority.installationId);
      const fenced = !!period && !!uninstalledAt && uninstalledAt > period.startedAt
        && await handleAppUninstalled(authority.shopId, trx, { installationId: authority.installationId,
          shopDomain: authority.shopDomain, credentialGeneration: authority.generation });
      if (!fenced) {
        finalStatus = 'UNRESOLVED';
        finalOutcome = 'AUTHORITY_CHANGED';
      } else {
        // Requeue privacy requests previously blocked solely by the missing
        // uninstall fence. The privacy executor independently revalidates
        // the original receipt's epoch and authority before any erasure. Only a
        // request received after the confirmed uninstall can belong to it. The
        // operator notice re-opens so the final outcome is reported too.
        await trx('shopify_privacy_requests')
          .where({
            shop_id: authority.shopId,
            shop_domain: authority.shopDomain,
            installation_id: authority.installationId,
            topic: 'shop/redact',
            status: 'ESCALATED',
            error_code: 'SHOP_AUTHORITY_NOT_FENCED',
          })
          .whereRaw(
            'installation_epoch = public.privacy_installation_epoch(?, ?)',
            [authority.shopId, authority.installationId],
          )
          .whereNull('db_redacted_at')
          .where('created_at', '>', uninstalledAt!)
          .where('deadline_at', '>', trx.fn.now())
          .where('attempt_count', '<', 5)
          .update({
            status: 'PENDING',
            error_code: null,
            lease_expires_at: null,
            next_attempt_at: trx.fn.now(),
            escalation_notified_at: null,
            escalation_notice_attempts: 0,
            escalation_notice_next_at: null,
            escalation_notice_lease_until: null,
            escalation_notice_error: null,
            updated_at: trx.fn.now(),
          });

        // Other receipts pinned to the same ended authority describe the same uninstall.
        const duplicates = await trx(SHOPIFY_UNINSTALL_VERIFICATIONS)
          .where({ shop_id: authority.shopId, observed_installation_id: authority.installationId,
            observed_credential_generation: authority.generation })
          .whereNot({ id: authority.id })
          .whereIn('status', SHOPIFY_UNINSTALL_BLOCKING_STATUSES)
          .update({ status: finalStatus, outcome_code: finalOutcome, claim_token: null, lease_expires_at: null,
            resolved_at: trx.fn.now(), updated_at: trx.fn.now() })
          .returning('webhook_event_id');
        await trx('integration_webhook_events')
          .where({ shop_id: authority.shopId, integration: 'shopify' })
          .whereIn('id', duplicates.map(row => row.webhook_event_id))
          .update({ processing_status: 'processed', processing_error: null });
      }
    }
    const resolved = finalStatus !== 'UNRESOLVED';
    const updated = await trx(SHOPIFY_UNINSTALL_VERIFICATIONS)
      .where({ id: authority.id, shop_id: authority.shopId, claim_token: authority.claimToken, status: 'PROCESSING' })
      .update({
        status: finalStatus,
        outcome_code: finalOutcome,
        claim_token: null,
        lease_expires_at: null,
        next_attempt_at: resolved || authority.attemptCount >= MAX_ATTEMPTS
          ? trx.fn.now() : trx.raw("pg_catalog.now() + interval '5 minutes'"),
        resolved_at: resolved ? trx.fn.now() : null,
        updated_at: trx.fn.now(),
      });
    if (updated !== 1) return false;
    if (finalStatus === 'CURRENT_AUTHORITY_VERIFIED'
      && !await hasUnresolvedShopifyUninstallVerification(trx, authority.shopId, authority.installationId)) {
      // A started cycle may have stopped at the hold. A new durable intent both
      // enables the dispatcher and fences the interrupted worker's old intent.
      const integration = await trx('integrations').where({ shop_id: authority.shopId,
        platform: 'shopify', platform_shop_name: authority.shopDomain })
        .whereIn('sync_status', ['SYNCING_PRODUCTS', 'SYNCING_ORDERS']).first('id');
      if (integration) {
        const latest = await trx('domain_events').where({ shop_id: authority.shopId,
          event_type: 'integration/sync_dispatch_requested' })
          .whereRaw("event_payload->>'integration_id' = ?", [String(integration.id)])
          .orderBy('id', 'desc').first('id', 'event_payload');
        const started = latest && await trx('domain_events').where({ shop_id: authority.shopId,
          external_event_id: `internal:integration/sync_cycle_started:${latest.id}` }).first('id');
        if (latest && started && Number(latest.event_payload?.installation_id) === authority.installationId) {
          await trx('integrations').where({ id: integration.id, shop_id: authority.shopId })
            .update({ sync_status: 'FAILED', sync_last_error: 'SHOPIFY_UNINSTALL_HOLD_INTERRUPTED' });
          await trx('domain_events').insert({ shop_id: authority.shopId,
            event_type: 'integration/sync_dispatch_requested',
            event_payload: { integration_id: integration.id, installation_id: authority.installationId, source: 'recovery' },
            event_time: trx.fn.now(), event_version: 1,
            external_event_id: `internal:integration/sync_dispatch_requested:hold:${authority.id}` });
        }
      }
    }
    if (resolved) {
      await trx('integration_webhook_events')
        .where({ shop_id: authority.shopId, integration: 'shopify', external_event_id: authority.externalEventId })
        .update({ processing_status: 'processed', processing_error: null });
    }
    return true;
  });
}

/**
 * A shop/redact blocked by an unsettled uninstall is new evidence that the uninstall was real:
 * give an exhausted check another bounded round. ORDER_UNPROVEN keeps its proof-only recovery.
 */
export async function rearmExhaustedShopifyUninstallVerification(trx: Knex.Transaction, shopId: number): Promise<void> {
  await trx(SHOPIFY_UNINSTALL_VERIFICATIONS)
    .where({ shop_id: shopId, status: 'UNRESOLVED' }).where('attempt_count', '>=', MAX_ATTEMPTS)
    .whereNotNull('observed_installation_id').whereRaw("outcome_code IS DISTINCT FROM 'ORDER_UNPROVEN'")
    .update({ attempt_count: 0, next_attempt_at: trx.fn.now(), updated_at: trx.fn.now() });
}

/**
 * C2.1: true while this uninstalled installation still owes a current-period erasure. Activation
 * must wait: it is released only by recorded erasure (of this request, or of exactly its
 * period) or a request that carries no current authority, never by elapsed time.
 */
export async function hasOutstandingShopErasure(
  trx: Knex.Transaction, shopId: number, shopDomain: string,
): Promise<boolean> {
  const row = await trx('shopify_privacy_requests as request')
    .join('shopify_app_installations as installation', function sameInstallation() {
      this.on('installation.id', '=', 'request.installation_id').andOn('installation.shop_id', '=', 'request.shop_id');
    })
    .where({ 'request.shop_id': shopId, 'request.topic': 'shop/redact', 'installation.shop_domain': shopDomain })
    .whereNotNull('installation.uninstalled_at').whereNull('request.db_redacted_at')
    .whereRaw('request.installation_epoch = public.privacy_installation_epoch(request.shop_id, request.installation_id)')
    .whereNotExists(q => q.select(trx.raw('1')).from('shopify_privacy_shop_erasures as erased')
      .whereRaw(`erased.shop_id = request.shop_id AND erased.installation_id = request.installation_id
        AND erased.installation_epoch = request.installation_epoch`))
    .where(q => q.whereIn('request.status', ['PENDING', 'PROCESSING', 'FAILED'])
      .orWhere(failed => failed.where('request.status', 'ESCALATED').whereIn('request.error_code',
        ['SHOP_ERASURE_RESIDUAL', 'PRIVACY_RETRY_EXHAUSTED', 'PRIVACY_DEADLINE_EXCEEDED'])))
    .first('request.id');
  return !!row;
}

export async function nextShopifyUninstallRecoveryShop(): Promise<number | null> {
  const result = await systemQuery(db.raw('SELECT * FROM public.next_shopify_uninstall_recovery_shop()'));
  return result.rows?.[0] ? Number(result.rows[0].shop_id) : null;
}

// Shared verbatim with public.next_shopify_uninstall_recovery_shop() in
// migration 0220 (contract-tested identical), so discovery and settlement admit
// exactly the same rows. Ordered receipts need a later exact reconnect;
// ORDER_UNPROVEN receipts need the committed proof for their bound owner OAuth
// state. Both need current live ACTIVE authority.
const RECOVERY_ELIGIBILITY = `
        verification.status IN ('PENDING', 'PROCESSING', 'UNRESOLVED')
        AND EXISTS (
          SELECT 1
          FROM public.integrations AS integration
          JOIN public.shopify_app_installations AS installation
            ON installation.shop_id = integration.shop_id
           AND installation.shop_domain = integration.platform_shop_name
           AND installation.uninstalled_at IS NULL
          JOIN public.shopify_admin_credentials AS credential
            ON credential.shop_id = installation.shop_id
           AND credential.installation_id = installation.id
           AND credential.credential_state = 'ACTIVE'
          JOIN public.domain_events AS event
            ON event.shop_id = installation.shop_id
           AND event.event_type = 'integration/sync_dispatch_requested'
           AND event.event_payload->>'source' = 'reconnect'
           AND event.event_payload->>'integration_id' = integration.id::text
           AND event.event_payload->>'installation_id' = installation.id::text
           AND CASE WHEN event.event_payload->>'generation' ~ '^[0-9]{1,18}$'
                    THEN (event.event_payload->>'generation')::bigint END
               <= credential.credential_generation
          WHERE integration.shop_id = verification.shop_id
            AND integration.platform = 'shopify'
            AND integration.platform_shop_name = verification.shop_domain
            AND (
              (verification.outcome_code IS DISTINCT FROM 'ORDER_UNPROVEN'
                AND verification.observed_installation_id = installation.id
                AND verification.reconnect_event_watermark_id IS NOT NULL
                AND event.id > verification.reconnect_event_watermark_id)
              OR (verification.outcome_code = 'ORDER_UNPROVEN'
                AND EXISTS (
                  SELECT 1
                  FROM public.shopify_uninstall_recovery_authorizations AS recovery_auth
                  JOIN public.shopify_reconnect_recovery_proofs AS proof
                    ON proof.shop_id = recovery_auth.shop_id
                   AND proof.oauth_state_hash = recovery_auth.oauth_state_hash
                  WHERE recovery_auth.shop_id = verification.shop_id
                    AND recovery_auth.verification_id = verification.id
                    AND proof.integration_id = integration.id
                    AND proof.installation_id = installation.id
                    AND proof.credential_generation::text = event.event_payload->>'generation'))
            )
        )
`;

/**
 * Tenant-scoped, idempotent recovery settlement for a discovered shop (worker)
 * or right after a reconnect commits (OAuth callback). Under the canonical T2
 * rotation lock the eligibility is re-read from committed state and settled by
 * one conditional statement: a concurrent fence, reinstall or stale worker can
 * neither be overwritten nor restore a superseded row. Only superseded receipts
 * are marked processed in the ledger.
 */
export async function settleShopifyUninstallRecovery(shopId: number): Promise<number> {
  return withTenant(shopId, async trx => {
    await trx.raw('SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(?), ?)',
      [ROTATION_LOCK_NAMESPACE, shopId]);
    await lockShopifyUninstallHoldGuard(trx, shopId);
    const result = await trx.raw(`
      WITH eligible AS MATERIALIZED (
        SELECT verification.id
        FROM public.shopify_uninstall_verifications AS verification
        WHERE verification.shop_id = ?
          AND ${RECOVERY_ELIGIBILITY}
        FOR UPDATE OF verification
      ), superseded AS (
        UPDATE public.shopify_uninstall_verifications AS target
        SET status = 'SUPERSEDED', outcome_code = 'LATER_RECONNECT_VERIFIED',
            claim_token = NULL, lease_expires_at = NULL, owner_recovery_state_hash = NULL,
            resolved_at = pg_catalog.now(), updated_at = pg_catalog.now()
        FROM eligible
        WHERE target.id = eligible.id
          AND target.shop_id = ?
          AND target.status IN ('PENDING', 'PROCESSING', 'UNRESOLVED')
        RETURNING target.webhook_event_id
      ), processed AS (
        UPDATE public.integration_webhook_events AS ledger
        SET processing_status = 'processed', processing_error = NULL
        FROM superseded
        WHERE ledger.id = superseded.webhook_event_id
          AND ledger.shop_id = ?
          AND ledger.integration = 'shopify'
        RETURNING ledger.id
      )
      SELECT (SELECT count(*)::integer FROM superseded) AS superseded
    `, [shopId, shopId, shopId]);
    return Number(result.rows?.[0]?.superseded ?? 0);
  });
}

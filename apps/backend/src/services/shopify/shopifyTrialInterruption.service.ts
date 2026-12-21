// apps/backend/src/services/shopify/shopifyTrialInterruption.service.ts
//
// F4 A2 (F4-D01) — interrupted Shopify Growth trial: binding capture + restoration decision.
// ------------------------------------------------------------------------------------------
// A verified uninstall of a Growth/trialing/shopify tenant records, on the SAME commercial
// transition that downgrades it, a narrow versioned binding:
//
//   metadata.trial_interruption = { version: 1, installation_id, installation_epoch, trial_ends_at }
//
// The binding is SUPPORTING authority only. It never grants entitlement by itself; it lets the
// canonical reinstall reconciliation decide, under lock, that the interrupted trial may resume
// with its ORIGINAL deadline. Every other metadata key stays diagnostic-only. Erasure deletes
// the ledger rows that carry it. Nothing here restarts, extends or reconstructs a deadline.
//
// Lock ordering (callers): credential rotation -> tenant/uninstall-hold guard -> erasure
// interlock -> commercial transition lock (91002). This module acquires none of the lifecycle
// locks itself; capture takes only the commercial lock (always last) and evaluation is read-only.

import type { Knex } from 'knex';
import { lockShopSubscriptionTransition } from '../billing/subscriptionTransition.service.js';
import {
  hasOutstandingShopErasure,
  hasUnresolvedShopifyUninstallVerification,
} from './shopifyUninstallVerification.repository.js';

export const TRIAL_INTERRUPTION_SOURCE = 'shopify_force_downgrade';
export const TRIAL_INTERRUPTION_REASON = 'app_uninstalled_no_grace_remaining';

export interface TrialInterruptionBinding {
  version: 1;
  installation_id: number;
  installation_epoch: number;
  trial_ends_at: string;
}

/** Strict parse: any deviation (type, version, non-canonical timestamp) yields null. */
export function parseTrialInterruption(metadata: unknown): TrialInterruptionBinding | null {
  let value = metadata;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  const raw = (value as { trial_interruption?: unknown } | null)?.trial_interruption as
    Record<string, unknown> | undefined;
  if (!raw || typeof raw !== 'object') return null;
  if (raw.version !== 1) return null;
  const { installation_id: id, installation_epoch: epoch, trial_ends_at: deadline } = raw;
  if (!Number.isSafeInteger(id) || (id as number) <= 0) return null;
  if (!Number.isSafeInteger(epoch) || (epoch as number) < 0) return null;
  if (typeof deadline !== 'string') return null;
  const parsed = new Date(deadline);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== deadline) return null;
  return { version: 1, installation_id: id as number, installation_epoch: epoch as number, trial_ends_at: deadline };
}

/**
 * Capture, under the commercial lock and an authoritative reread, the binding for the
 * Growth/trialing/shopify trial about to be interrupted by a verified uninstall. Null (no
 * binding, downgrade unaffected) when the locked state does not qualify, the deadline is not
 * future, or the uninstalled installation cannot be identified unambiguously.
 */
export async function captureTrialInterruptionBinding(
  trx: Knex.Transaction,
  shopId: number,
  installationIds: number[],
  now: Date,
): Promise<TrialInterruptionBinding | null> {
  if (installationIds.length !== 1) return null;
  await lockShopSubscriptionTransition(trx, shopId);
  const row = await trx('shop_subscriptions').where({ shop_id: shopId })
    .first('tier', 'status', 'billing_provider', 'trial_ends_at').forUpdate();
  if (!row || row.tier !== 'growth' || row.status !== 'trialing' || row.billing_provider !== 'shopify') return null;
  if (row.trial_ends_at == null || new Date(row.trial_ends_at).getTime() <= now.getTime()) return null;
  const installationId = installationIds[0];
  const result = await trx.raw('SELECT public.privacy_installation_epoch(?, ?) AS epoch', [shopId, installationId]);
  const epoch = result.rows?.[0]?.epoch;
  if (epoch === null || epoch === undefined || !Number.isSafeInteger(Number(epoch))) return null;
  return {
    version: 1,
    installation_id: installationId,
    installation_epoch: Number(epoch),
    trial_ends_at: new Date(row.trial_ends_at).toISOString(),
  };
}

/** Cheap non-locking screen so ordinary reconciliations never take lifecycle locks. */
export async function hasTrialRestorationCandidate(
  trx: Knex.Transaction, shopId: number, now: Date,
): Promise<boolean> {
  const row = await trx('shop_subscriptions').where({ shop_id: shopId })
    .first('tier', 'status', 'billing_provider', 'trial_ends_at');
  return !!row && row.tier === 'starter' && row.status === 'canceled' && row.billing_provider === 'shopify'
    && row.trial_ends_at != null && new Date(row.trial_ends_at).getTime() > now.getTime();
}

export type TrialRestorationDecision =
  | { eligible: true; deadline: Date; sourceTransitionId: string }
  | { eligible: false; reason: string };

/**
 * Authoritative decision. The caller MUST already hold the lifecycle locks (rotation and the
 * uninstall-hold guard) and the commercial lock; this only reads. It does not judge the
 * provider observation: the caller admits only an affirmative no-paid-plan observation.
 */
export async function evaluateTrialRestoration(
  trx: Knex.Transaction, shopId: number, now: Date,
): Promise<TrialRestorationDecision> {
  const no = (reason: string): TrialRestorationDecision => ({ eligible: false, reason });
  const row = await trx('shop_subscriptions').where({ shop_id: shopId })
    .first('tier', 'status', 'billing_provider', 'trial_ends_at');
  if (!row || row.tier !== 'starter' || row.status !== 'canceled' || row.billing_provider !== 'shopify') {
    return no('current_state_not_interrupted');
  }
  if (row.trial_ends_at == null) return no('no_retained_deadline');
  const retained = new Date(row.trial_ends_at);
  if (retained.getTime() <= now.getTime()) return no('deadline_not_future');

  // Only the LATEST commercial transition may carry the authority: any later unrelated
  // transition (paid, cancellation, expiry) defeats an older binding.
  const latest = await trx('shop_subscription_transitions').where({ shop_id: shopId })
    .orderBy('id', 'desc').first('id', 'source', 'reason', 'from_tier', 'from_status',
      'from_billing_provider', 'to_tier', 'to_status', 'to_billing_provider', 'metadata');
  if (!latest) return no('no_transition');
  if (latest.source !== TRIAL_INTERRUPTION_SOURCE || latest.reason !== TRIAL_INTERRUPTION_REASON
    || latest.from_tier !== 'growth' || latest.from_status !== 'trialing' || latest.from_billing_provider !== 'shopify'
    || latest.to_tier !== 'starter' || latest.to_status !== 'canceled' || latest.to_billing_provider !== 'shopify') {
    return no('latest_transition_not_trial_uninstall');
  }
  const binding = parseTrialInterruption(latest.metadata);
  if (!binding) return no('binding_missing_or_malformed');
  if (new Date(binding.trial_ends_at).getTime() !== retained.getTime()) return no('deadline_mismatch');

  const installation = await trx('shopify_app_installations')
    .where({ shop_id: shopId, id: binding.installation_id })
    .first('id', 'shop_domain', 'uninstalled_at');
  if (!installation || installation.uninstalled_at !== null) return no('installation_not_active');
  // Epoch advances by one when an uninstalled period is superseded by the reinstall.
  const epoch = await trx.raw('SELECT public.privacy_installation_epoch(?, ?) AS epoch', [shopId, installation.id]);
  const current = epoch.rows?.[0]?.epoch;
  if (current === null || current === undefined || Number(current) !== binding.installation_epoch + 1) {
    return no('epoch_not_successor');
  }
  if (await hasUnresolvedShopifyUninstallVerification(trx, shopId, Number(installation.id))) return no('uninstall_hold');
  if (await hasOutstandingShopErasure(trx, shopId, installation.shop_domain)) return no('erasure_outstanding');
  const erased = await trx('shopify_privacy_shop_erasures').where({ shop_id: shopId }).first('shop_id');
  if (erased) return no('post_erasure');
  return { eligible: true, deadline: retained, sourceTransitionId: String(latest.id) };
}

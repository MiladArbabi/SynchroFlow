import type { Knex } from 'knex';
import { lockShopifyAdminCredentialRotation } from './shopify/shopifyAdminCredential.repository.js';
import { hasOutstandingShopErasure, readUnresolvedShopifyUninstallVerification, lockShopifyUninstallHoldGuard } from './shopify/shopifyUninstallVerification.repository.js';
import { lockShopSubscriptionTransition } from './billing/subscriptionTransition.service.js';
import { createNotificationOccurrenceInTransaction } from './notifications/notificationOccurrence.service.js';
import { planNotificationDeliveriesInTransaction } from './notifications/notificationDeliveryPlanner.service.js';

const DAY = 86400000;
export type TrialOwner = { userId: number; email: string; firstName: string };

// Erasure takes the same rotation and tenant locks before its erasure interlock.
export async function lockTrialAuthority(trx: Knex.Transaction, shopId: number): Promise<void> {
  await lockShopifyAdminCredentialRotation(trx, shopId);
  await lockShopifyUninstallHoldGuard(trx, shopId);
  await trx.raw("SELECT pg_advisory_xact_lock_shared(hashtextextended('privacy_shop_erasure:' || ?::text, 1076))", [shopId]);
  await lockShopSubscriptionTransition(trx, shopId);
}

export async function resolveTrialOwner(trx: Knex.Transaction, shopId: number): Promise<TrialOwner | null> {
  const owners = await trx('shop_memberships as m').join('users as u', function () {
    this.on('u.id', 'm.user_id').andOn('u.shop_id', 'm.shop_id');
  }).where({ 'm.shop_id': shopId, 'm.role': 'owner' }).whereNull('m.revoked_at')
    .select('u.id', 'u.email', 'u.email_verified_at', 'u.first_name', 'u.shopify_exclusive_provenance');
  if (owners.length !== 1) return null;
  const user = owners[0];
  const founder = await trx('shop_founder_identity').where({ shop_id: shopId }).first('founder_user_id', 'display_email', 'display_first_name');
  if (founder && Number(founder.founder_user_id) !== Number(user.id)) return null;
  const email = founder ? founder.display_email : (!user.shopify_exclusive_provenance && user.email_verified_at ? user.email : null);
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || /@lasyncro\.internal$/i.test(email.trim())) return null;
  return { userId: Number(user.id), email: email.trim(), firstName: founder?.display_first_name || user.first_name || 'there' };
}

export async function trialLifecycleEligible(trx: Knex.Transaction, shopId: number): Promise<boolean> {
  const erased = await trx.raw('SELECT public.privacy_shop_erased(?) AS erased', [shopId]);
  if (erased.rows[0]?.erased || await readUnresolvedShopifyUninstallVerification(trx, shopId)) return false;
  const installation = await trx('shopify_app_installations').where({ shop_id: shopId }).orderBy('id', 'desc').first('uninstalled_at', 'shop_domain');
  if (!installation && await trx('shop_founder_identity').where({ shop_id: shopId }).first('founder_user_id')) return false;
  if (installation && (installation.uninstalled_at || await hasOutstandingShopErasure(trx, shopId, installation.shop_domain))) return false;
  return true;
}

export function trialWindow(deadline: Date, now: Date): 7 | 3 | 1 | null {
  const remaining = deadline.getTime() - now.getTime();
  for (const days of [7, 3, 1] as const) if (remaining > (days - 1) * DAY && remaining <= days * DAY) return days;
  return null;
}

export async function planTrialReminder(trx: Knex.Transaction, shopId: number, discoveredDeadline: Date): Promise<void> {
  // Discovery is advisory; the window and all authority are checked again under lock.
  if (!trialWindow(discoveredDeadline, new Date())) return;
  await lockTrialAuthority(trx, shopId);
  const now = new Date();
  const subscription = await trx('shop_subscriptions').where({ shop_id: shopId }).first('tier', 'status', 'trial_ends_at');
  if (!subscription || subscription.tier !== 'growth' || subscription.status !== 'trialing' || !subscription.trial_ends_at || new Date(subscription.trial_ends_at).getTime() !== discoveredDeadline.getTime()) return;
  const days = trialWindow(discoveredDeadline, now);
  if (!days || !await trialLifecycleEligible(trx, shopId)) return;
  await trx('notification_trial_milestones').insert({ shop_id: shopId, trial_deadline: discoveredDeadline, milestone_days: days }).onConflict(['shop_id', 'trial_deadline', 'milestone_days']).ignore();
  const milestone = await trx('notification_trial_milestones').where({ shop_id: shopId, trial_deadline: discoveredDeadline, milestone_days: days }).forUpdate().first('id', 'outcome');
  if (!milestone) return;
  const owner = await resolveTrialOwner(trx, shopId);
  if (!owner) return;

  // Reuse the original occurrence for independently eligible channels.
  // Never recreate an occurrence after a planned recipient is deleted.
  const existing = await trx('notification_events')
    .where({ shop_id: shopId, trial_milestone_id: milestone.id })
    .first('user_id');
  if (existing && Number(existing.user_id) !== owner.userId) return;
  if (!existing && milestone.outcome !== 'recorded') return;
  const result = await createNotificationOccurrenceInTransaction(trx, {
    shopId, userId: owner.userId, conditionKey: 'trial_reminder', sourceType: 'trial', sourceId: String(milestone.id), trialMilestoneId: String(milestone.id),
    occurrenceKey: `trial-reminder:${milestone.id}`, sourceFingerprint: `${discoveredDeadline.toISOString()}:${days}`,
    title: 'Your Growth trial is ending', message: `Your Growth trial ends in ${days} ${days === 1 ? 'day' : 'days'}.`,
    context: { trial_ends_at: discoveredDeadline.toISOString(), days_left: days },
  });
  if (result.status !== 'created' && result.status !== 'duplicate') return;
  await planNotificationDeliveriesInTransaction(trx, result.notification, { verifiedEmailAvailable: true });
  const email = await trx('notification_deliveries').where({ notification_event_id: result.notification.id, channel: 'email' }).first('id');
  if (email) {
    await trx('notification_trial_milestones')
      .where({ id: milestone.id, outcome: 'recorded' })
      .update({ outcome: 'pending', updated_at: trx.fn.now() });
  }
}

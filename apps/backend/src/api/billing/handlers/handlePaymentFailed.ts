import type { Knex } from 'knex';
import { WebhookEnvelope } from '../../webhooks/types.js';
import { captureEvent } from '../../../utils/analytics.js';
import { handleSubscriptionUpsert } from './handleSubscriptionUpsert.js';
import { requireStripeSubscriptionAuthority } from '../../../services/billing/stripeSubscriptionAuthority.service.js';

export async function handlePaymentFailed(
  envelope: WebhookEnvelope,
  trx: Knex.Transaction,
  attribution?: unknown
): Promise<void> {
  const authority = requireStripeSubscriptionAuthority(envelope, attribution);
  if (authority.ignored || !authority.expectedCurrent.stripeSubscriptionId) return;
  await handleSubscriptionUpsert(envelope, trx, authority);
  captureEvent({ shopId: authority.shopId, event: 'payment_failed', properties: {} });
}

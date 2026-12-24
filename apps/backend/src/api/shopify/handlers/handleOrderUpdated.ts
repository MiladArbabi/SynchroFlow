import { hasUnresolvedShopifyUninstallVerification, lockShopifyUninstallHoldGuard } from '../../../services/shopify/shopifyUninstallVerification.repository.js';
import type { Knex } from 'knex';
import type { WebhookEnvelope } from '../../webhooks/types.js';

import {
  resolveShopifyAdminCredentialForConsumer,
} from '../../../services/shopify/shopifyAdminCredentialConsumer.service.js';

import {
  lockShopifyAdminCredentialRotation,
} from '../../../services/shopify/shopifyAdminCredential.repository.js';

import {
  createShopifyGraphQLClient,
} from '../../../services/shopify/shopifyClient.service.js';

import {
  collectShopifyOrderSnapshot,
  collectShopifyOrderAgreements,
} from '../../../services/shopify/shopifyPagination.service.js';

import {
  commitmentFromGraphqlSnapshot,
  recordDeliveryCommitment,
} from '../../../services/shipping/deliveryCommitment.service.js';
import {
  reconcileShopifyOrderAmendment,
  applyUnallocatedAmendmentLines,
} from '../../../services/shopify/shopifyOrderAmendment.service.js';
import { recordOrderFinancials } from '../../../services/shopify/shopifyOrderFinancials.service.js';
import { recordShopifyOrderName } from '../../../services/orders/orderReference.js';
import { enqueueShopSnapshotJob } from '../../../services/shop-snapshot/enqueueShopSnapshotJob.js';
import {
  recordAfterCutoffFollowUp,
} from '../../../services/shopify/shopifyOrderFollowUp.service.js';

export async function prepareOrderUpdate(
  envelope: WebhookEnvelope,
  trx: Knex.Transaction
): Promise<void> {
  const shopId = envelope.shopId;
  const raw = envelope.rawPayload as any;
  const match = /^gid:\/\/shopify\/Order\/([1-9]\d*)$/
    .exec(String(raw?.admin_graphql_api_id ?? ''));

  if (!shopId || !match) {
    throw new Error('SHOPIFY_ORDER_UPDATE_INVALID_IDENTITY');
  }

  const identity = await trx('external_order_identity_map')
    .where({
      shop_id: shopId,
      platform: 'shopify',
      external_order_id: match[1],
    })
    .first('lasyncro_order_id');

  if (identity) {
    await trx('orders')
      .where({
        shop_id: shopId,
        lasyncro_order_id: identity.lasyncro_order_id,
      })
      .forUpdate()
      .first('lasyncro_order_id');
  }
}

export async function attributeOrderUpdate(
  envelope: WebhookEnvelope
) {
  const shopId = envelope.shopId;
  const raw = envelope.rawPayload as any;
  const orderId = raw?.admin_graphql_api_id;

  if (
    typeof shopId !== 'number' ||
    !Number.isSafeInteger(shopId) ||
    shopId <= 0 ||
    typeof orderId !== 'string' ||
    !/^gid:\/\/shopify\/Order\/[1-9]\d*$/.test(orderId)
  ) {
    throw new Error('SHOPIFY_ORDER_UPDATE_INVALID_IDENTITY');
  }

  const credential =
    await resolveShopifyAdminCredentialForConsumer({
      shopId,
      now: new Date(),
    });

  if (
    credential.kind !== 'READY' ||
    credential.shopDomain !== envelope.shopDomain
  ) {
    throw new Error('SHOPIFY_ORDER_UPDATE_AUTHORITY_UNAVAILABLE');
  }

  const client = createShopifyGraphQLClient({
    shopId,
    platformShopName: credential.shopDomain,
    accessToken: credential.accessToken,
  });

  const snapshot = await collectShopifyOrderSnapshot({
    client,
    orderId,
  });

  if (
    !Number.isFinite(Date.parse(raw.updated_at)) ||
    Date.parse(snapshot.updatedAt) < Date.parse(raw.updated_at)
  ) {
    throw new Error('SHOPIFY_ORDER_UPDATE_STALE_SNAPSHOT');
  }

  const agreements = await collectShopifyOrderAgreements({
    client,
    orderId,
    expectedUpdatedAt: snapshot.updatedAt,
  });

  return {
    snapshot,
    agreements,
    installationId: credential.installationId,
    shopDomain: credential.shopDomain,
  };
}

export async function handleOrderUpdated(
  envelope: WebhookEnvelope,
  trx: Knex.Transaction,
  attribution?: unknown
): Promise<void> {
  await applyOrderUpdate(envelope, trx, attribution);
}

/** The orders/updated application with its reconcile outcome, for recovery to settle follow-ups by. */
export async function applyOrderUpdate(
  envelope: WebhookEnvelope,
  trx: Knex.Transaction,
  attribution?: unknown
) {
  const shopId = envelope.shopId;

  const source = attribution as
    Awaited<ReturnType<typeof attributeOrderUpdate>> | undefined;

  if (!shopId || !source) {
    throw new Error('SHOPIFY_ORDER_UPDATE_SOURCE_UNAVAILABLE');
  }

  await lockShopifyAdminCredentialRotation(trx, shopId);
  await lockShopifyUninstallHoldGuard(trx, shopId);
  if (await hasUnresolvedShopifyUninstallVerification(trx, shopId, source.installationId)) {
    throw new Error('SHOPIFY_UNINSTALL_VERIFICATION_UNRESOLVED');
  }

  const installation = await trx('shopify_app_installations as i')
    .join('shopify_admin_credentials as c', function () {
      this.on('c.installation_id', '=', 'i.id')
        .andOn('c.shop_id', '=', 'i.shop_id');
    })
    .where({
      'i.id': source.installationId,
      'i.shop_id': shopId,
      'i.shop_domain': source.shopDomain,
      'c.credential_state': 'ACTIVE',
    })
    .whereNull('i.uninstalled_at')
    .first('i.id');

  if (!installation) {
    throw new Error('SHOPIFY_ORDER_UPDATE_AUTHORITY_LOST');
  }

  const outcome = await reconcileShopifyOrderAmendment({
    trx,
    shopId,
    snapshot: source.snapshot,
    agreements: source.agreements,
    apply: applyUnallocatedAmendmentLines,
  });
  // S3-1: the authoritative snapshot also maintains the customer-selected delivery commitment (fenced by
  // the snapshot's updatedAt; a snapshot that did not carry the fields records nothing).
  if ('commercial' in outcome) {
    await recordAfterCutoffFollowUp(trx, shopId, outcome);
  }
  const match = /^gid:\/\/shopify\/Order\/([1-9]\d*)$/.exec(String(source.snapshot?.id ?? ''));
  const identity = match ? await trx('external_order_identity_map')
    .where({ shop_id: shopId, platform: 'shopify', external_order_id: match[1] })
    .first('lasyncro_order_id') : null;
  if (identity) {
    await recordShopifyOrderName(trx, { shopId, externalOrderId: match![1], name: source.snapshot.name });
    await recordDeliveryCommitment(trx, {
      shopId, orderId: identity.lasyncro_order_id, commitment: commitmentFromGraphqlSnapshot(source.snapshot),
      sourceKind: 'graphql_snapshot', sourceUpdatedAt: source.snapshot.updatedAt,
    });
    // AMD-2: every accepted update refreshes the present figures, whatever became of the amendment.
    const financials = await recordOrderFinancials(trx, {
      shopId, orderId: identity.lasyncro_order_id, source: source.snapshot, sourceUpdatedAt: source.snapshot.updatedAt,
    });
    if (financials === 'recorded') await enqueueShopSnapshotJob(trx, shopId);
  }
  return outcome;
}

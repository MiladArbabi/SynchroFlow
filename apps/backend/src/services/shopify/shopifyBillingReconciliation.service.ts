import type { Tier } from '@lasyncro/backend-core/config/tiers.js';
import { withTenant } from '@lasyncro/backend-core/db.js';
import {
  resolveShopifyPlanHandle,
  type ShopifyRecurringPrice,
} from './shopifyCommercialResolver.service.js';

const PARTNER_API_VERSION = '2026-07';
const SHOP_GID_PATTERN = /^gid:\/\/shopify\/Shop\/\d+$/;
const APP_GID_PATTERN = /^gid:\/\/shopify\/App\/\d+$/;

export interface ShopifyBillingState {
  tier: Tier;
  status: string; // mapped DB status
  isEntitled: boolean; // true only when active or inside a paid grace period
  trialEndsAt?: Date | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  shopifySubscriptionId: string | null;
  shopifySubscriptionName: string | null;
  /** Authoritative provider fact that decided the tier. */
  planHandle: string | null;
  /** Provider recurring pricing facts, for commercial cross-check/provenance. */
  price: ShopifyRecurringPrice | null;
  interval: string | null;
  /** Units Shopify has metered in the current cycle. Absent when it does not report them. */
  meteredUnits?: number;
}

class ShopifyPartnerBillingError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly statusCode = 502,
  ) {
    super(message);
  }
}

function starterCanceledState(): ShopifyBillingState {
  return {
    tier: 'starter',
    status: 'canceled',
    isEntitled: false,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    shopifySubscriptionId: null,
    shopifySubscriptionName: null,
    planHandle: null,
    price: null,
    interval: null,
  };
}

function requiredEnv(name: 'SHOPIFY_PARTNER_ORG_ID' | 'SHOPIFY_PARTNER_API_ACCESS_TOKEN' | 'SHOPIFY_APP_GID'): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new ShopifyPartnerBillingError(
      `[shopify_billing_reconciliation] missing ${name}`,
      'SHOPIFY_PARTNER_CONFIG_MISSING',
      500,
    );
  }
  return value;
}

async function resolveShopGid(shopId: number): Promise<string> {
  const row = await withTenant(shopId, (trx) =>
    trx('shopify_app_installations')
      .where({ shop_id: shopId })
      .whereNull('uninstalled_at')
      .orderBy('installed_at', 'desc')
      .first('shop_gid'),
  );

  const shopGid = typeof row?.shop_gid === 'string' ? row.shop_gid.trim() : '';
  if (!SHOP_GID_PATTERN.test(shopGid)) {
    throw new ShopifyPartnerBillingError(
      '[shopify_billing_reconciliation] missing or invalid shop_gid',
      'SHOPIFY_SHOP_GID_INVALID',
      409,
    );
  }
  return shopGid;
}

function extractPartnerItems(activeSubscription: any): any[] {
  if (Array.isArray(activeSubscription?.items)) {
    return activeSubscription.items;
  }

  if (Array.isArray(activeSubscription?.lineItems)) {
    return activeSubscription.lineItems
      .map((lineItem: any) => lineItem?.plan?.pricingDetails)
      .filter(Boolean);
  }

  return [];
}

function readCommercialHandle(item: any): string | null {
  const handle = typeof item?.handle === 'string' ? item.handle : item?.planHandle;
  if (typeof handle !== 'string' || handle.trim().length === 0) {
    return null;
  }
  return handle.trim().toLowerCase();
}

function readPrice(item: any): ShopifyRecurringPrice | null {
  const rawPrice = item?.price;
  if (!rawPrice) {
    return null;
  }

  return {
    amount: rawPrice.amount ?? null,
    currencyCode: rawPrice.currencyCode ?? rawPrice.currency ?? null,
  };
}

/** Shopify documents `usage` for tiered prices only; a missing figure means unknown, not zero. */
function readMeteredUnits(items: any[]): number | null {
  const quantities = items
    .filter((item) => item?.usage?.quantity != null)
    .map((item) => Number(item.usage.quantity));
  if (quantities.length === 0 || quantities.some((quantity) => !Number.isFinite(quantity))) return null;
  return quantities.reduce((sum, quantity) => sum + quantity, 0);
}

function readCurrentPeriodStart(activeSubscription: any): Date | null {
  const value = activeSubscription?.currentBillingCycle?.startTime ?? null;
  if (value === null) return null;

  const start = new Date(value);
  if (!Number.isFinite(start.getTime())) {
    throw new ShopifyPartnerBillingError(
      '[shopify_billing_reconciliation] invalid billing cycle start',
      'SHOPIFY_PARTNER_CYCLE_INVALID',
      409
    );
  }
  return start;
}

function readCurrentPeriodEnd(activeSubscription: any): Date | null {
  const value =
    activeSubscription?.currentBillingCycle?.endTime ??
    activeSubscription?.currentPeriodEnd ??
    null;

  if (value == null) return null;
  const end = new Date(value);
  if (!Number.isFinite(end.getTime())) {
    throw new ShopifyPartnerBillingError('Invalid Partner cycle end', 'SHOPIFY_PARTNER_CYCLE_INVALID', 409);
  }
  return end;
}

export function normalizePartnerActiveSubscriptionToBillingState(
  activeSubscription: unknown,
): ShopifyBillingState {
  if (!activeSubscription) {
    return starterCanceledState();
  }

  const subscription = activeSubscription as any;
  const items = extractPartnerItems(subscription);
  const meteredUnits = readMeteredUnits(items);
  const trialEndsAt = subscription.trialEndsAt == null ? null : new Date(subscription.trialEndsAt);
  const currentPeriodStart = readCurrentPeriodStart(subscription);
  const currentPeriodEnd = readCurrentPeriodEnd(subscription);
  if ((trialEndsAt && !Number.isFinite(trialEndsAt.getTime())) ||
      (currentPeriodStart && currentPeriodEnd && currentPeriodStart >= currentPeriodEnd) ||
      (subscription.cancelAtEndOfCycle != null && typeof subscription.cancelAtEndOfCycle !== 'boolean')) {
    throw new ShopifyPartnerBillingError('Invalid Partner lifecycle', 'SHOPIFY_PARTNER_CYCLE_INVALID', 409);
  }
  for (const item of items) {
    const planHandle = readCommercialHandle(item);
    if (!planHandle) {
      continue;
    }

    try {
      const tier = resolveShopifyPlanHandle(planHandle);
      return {
        tier,
        // A Shopify trial becomes a paid plan by itself, so its end is not an end of access.
        // It has no billing cycle yet, and without one nothing is charged (packOrderMetering).
        status: subscription.cancelAtEndOfCycle ? 'canceled' : 'active',
        isEntitled: true,
        trialEndsAt,
        currentPeriodStart,
        currentPeriodEnd,
        shopifySubscriptionId: subscription?.legacySubscriptionId ?? subscription?.id ?? null,
        shopifySubscriptionName: item?.description ?? subscription?.name ?? null,
        planHandle,
        price: readPrice(item),
        interval: subscription?.billingPeriod ?? item?.interval ?? null,
        ...(meteredUnits === null ? {} : { meteredUnits }),
      };
    } catch {
      // Usage handles such as shipped-order are not commercial tier handles.
    }
  }

  throw new ShopifyPartnerBillingError(
    '[shopify_billing_reconciliation] no recognized Partner API commercial plan handle',
    'SHOPIFY_PARTNER_PLAN_UNRESOLVED',
    409,
  );
}

export function isShopifyPartnerBillingError(err: unknown): err is ShopifyPartnerBillingError {
  return err instanceof ShopifyPartnerBillingError;
}

/**
 * Fetch and normalize a shop's live Shopify Managed Pricing state.
 * Provider truth comes from the Partner API activeSubscription query using the
 * stored shop_gid. Missing subscriptions fall back to starter / canceled.
 */
export async function fetchShopifyBillingState(shopId: number): Promise<ShopifyBillingState> {
  const orgId = requiredEnv('SHOPIFY_PARTNER_ORG_ID');
  const token = requiredEnv('SHOPIFY_PARTNER_API_ACCESS_TOKEN');
  const appId = requiredEnv('SHOPIFY_APP_GID');
  if (!APP_GID_PATTERN.test(appId)) {
    throw new ShopifyPartnerBillingError(
      '[shopify_billing_reconciliation] invalid SHOPIFY_APP_GID',
      'SHOPIFY_PARTNER_CONFIG_INVALID',
      500,
    );
  }

  const shopIdGid = await resolveShopGid(shopId);
  const response = await fetch(`https://partners.shopify.com/${orgId}/api/${PARTNER_API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: {
      'X-Shopify-Access-Token': token,
      'Content-Type': 'application/json',
    },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({
      query: `
        query ShopifyPartnerActiveSubscription($appId: ID!, $shopId: ID!) {
          activeSubscription(appId: $appId, shopId: $shopId) {
            shop { id }
            billingPeriod
            cancelAtEndOfCycle
            trialEndsAt
            currentBillingCycle { startTime endTime }
            items {
              handle
              description
              price {
                __typename
                active
                currency
                ... on FlatRatePrice {
                  amount
                }
                ... on TieredPrice {
                  tiersMode
                  tiers {
                    upTo
                    amountPerUnit
                    amount
                  }
                }
              }
              usage {
                quantity
                cost {
                  amount
                  currencyCode
                }
              }
            }
            legacySubscriptionId
          }
        }
      `,
      variables: { appId, shopId: shopIdGid },
    }),
  });

  if (!response.ok) {
    throw new ShopifyPartnerBillingError(
      `[shopify_billing_reconciliation] Partner API request failed: ${response.status}`,
      'SHOPIFY_PARTNER_API_FAILED',
    );
  }

  const json = await response.json();
  if (Array.isArray(json?.errors) && json.errors.length > 0) {
    throw new ShopifyPartnerBillingError(
      '[shopify_billing_reconciliation] Partner API returned GraphQL errors',
      'SHOPIFY_PARTNER_API_FAILED',
    );
  }

  if (!json?.data || !Object.prototype.hasOwnProperty.call(json.data, 'activeSubscription')) {
    throw new ShopifyPartnerBillingError('Missing Partner subscription result', 'SHOPIFY_PARTNER_API_FAILED');
  }
  const activeSubscription = json.data.activeSubscription;
  const returnedShopGid = activeSubscription?.shop?.id;
  if (activeSubscription !== null && returnedShopGid !== shopIdGid) {
    throw new ShopifyPartnerBillingError(
      '[shopify_billing_reconciliation] Partner API shop mismatch',
      'SHOPIFY_PARTNER_SHOP_MISMATCH',
      409,
    );
  }

  return normalizePartnerActiveSubscriptionToBillingState(activeSubscription);
}

const RELATIONSHIP_EVENTS = [
  'RELATIONSHIP_INSTALLED',
  'RELATIONSHIP_UNINSTALLED',
] as const;

const PARTNER_EVENT_RANGE_MS = 365 * 86_400_000;

/**
 * Read bounded Partner relationship history.
 * Incomplete, conflicting or malformed evidence is non-authoritative.
 */
export async function fetchShopifyUninstallOccurredAt(input: {
  shopGid: string; shopDomain: string; since: Date;
}): Promise<Date | null> {
  const orgId = requiredEnv('SHOPIFY_PARTNER_ORG_ID');
  const token = requiredEnv('SHOPIFY_PARTNER_API_ACCESS_TOKEN');
  const appId = requiredEnv('SHOPIFY_APP_GID');

  if (!APP_GID_PATTERN.test(appId)
    || !SHOP_GID_PATTERN.test(input.shopGid)) return null;

  const until = new Date();
  const untilMs = until.getTime();
  // Partner API refuses ranges over 365 days. Narrowing an older period keeps its newest
  // event, which alone decides; anything older than the window simply yields no evidence.
  const sinceMs = Math.max(input.since.getTime(), untilMs - PARTNER_EVENT_RANGE_MS);

  if (!Number.isFinite(sinceMs)
    || sinceMs >= untilMs) return null;

  let after: string | null = null;
  const seen = new Set<string>();
  const cursors = new Set<string>();
  let latestAt = -Infinity;
  let latestTypes: string[] = [];

  for (let page = 0; page < 10; page++) {
    const response = await fetch(
      `https://partners.shopify.com/${orgId}/api/${PARTNER_API_VERSION}/graphql.json`,
      {
        method: 'POST',
        headers: {
          'X-Shopify-Access-Token': token,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({
          query: `
            query ShopifyPartnerRelationship(
              $filter: EventFilterInput!, $after: String
            ) {
              events(
                filter: $filter,
                orderBy: OCCURRED_AT_DESC,
                first: 100,
                after: $after
              ) {
                pageInfo { hasNextPage endCursor }
                edges {
                  node {
                    id
                    eventType
                    occurredAt
                    shop { id }
                    subject {
                      ... on AppReference { id }
                    }
                  }
                }
              }
            }
          `,
          variables: {
            filter: {
              subjectType: 'APP',
              subjectId: appId,
              shopId: input.shopGid,
              eventTypes: RELATIONSHIP_EVENTS,
              occurredAtMin: new Date(sinceMs).toISOString(),
              occurredAtMax: until.toISOString(),
            },
            after,
          },
        }),
      },
    );

    if (!response.ok) return null;
    const json: any = await response.json();
    const events = json?.data?.events;

    if (json?.errors?.length
      || !Array.isArray(events?.edges)
      || typeof events?.pageInfo?.hasNextPage !== 'boolean') return null;

    for (const edge of events.edges) {
      const node = edge?.node;
      const at = Date.parse(node?.occurredAt);

      if (typeof node?.id !== 'string'
        || !node.id
        || seen.has(node.id)
        || node.shop?.id !== input.shopGid
        || node.subject?.id !== appId
        || !RELATIONSHIP_EVENTS.includes(node.eventType)
        || !Number.isFinite(at)
        || at < sinceMs
        || at > untilMs) return null;

      seen.add(node.id);

      if (at > latestAt) {
        latestAt = at;
        latestTypes = [node.eventType];
      } else if (at === latestAt) {
        latestTypes.push(node.eventType);
      }
    }

    if (!events.pageInfo.hasNextPage) {
      return latestTypes.length === 1
        && latestTypes[0] === 'RELATIONSHIP_UNINSTALLED'
        && latestAt > sinceMs
        ? new Date(latestAt) : null;
    }

    const cursor = events.pageInfo.endCursor;
    if (typeof cursor !== 'string'
      || !cursor
      || cursors.has(cursor)) return null;

    cursors.add(cursor);
    after = cursor;
  }

  return null;
}

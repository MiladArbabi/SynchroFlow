/**
 * SHOPIFY WEBHOOK CORE — SF-L2-SHOPIFY-WEBHOOK-RELIABILITY-001 (GH-1102)
 * ----------------------------------------------------------------------
 * Reconciles this app's shop-specific webhook subscriptions against the required
 * set instead of blindly creating them:
 *   - WR-01 read the shop's existing subscriptions (all pages) first;
 *   - WR-02 create missing, repair outdated (address / format), collapse duplicates;
 *   - WR-03 never create app-owned (shopify.app.toml) or compliance topics per shop;
 *     remove shop-specific copies of app-owned topics only after the operator has
 *     confirmed the app-owned replacement is active (WR-D01); unknown legacy topics
 *     are preserved;
 *   - WR-04 use the canonical Admin API version;
 *   - WR-05 return a truthful result; WR-06 retry transient failures (bounded).
 *
 * The Admin API lists only this app's shop-specific subscriptions, so everything
 * listed is LaSyncro-owned. Durable cross-run recovery lives in
 * shopifyWebhookRegistrationRecovery.service.ts.
 */
import { SHOPIFY_ADMIN_API_VERSION } from './shopifyApiVersion.js';

export const REQUIRED_SHOP_WEBHOOK_TOPICS = [
  // Orders
  'ORDERS_CREATE',
  'ORDERS_PAID',
  'ORDERS_FULFILLED',
  // INV-BLOCK-10a: cancellation ingress.
  'ORDERS_CANCELLED',
  // Fulfillment lifecycle
  'FULFILLMENTS_CREATE',
  'FULFILLMENTS_UPDATE',
  // Financials
  'REFUNDS_CREATE',
  // Inventory
  'INVENTORY_LEVELS_UPDATE',
  'INVENTORY_ITEMS_UPDATE',
  // Catalog (products/delete is app-owned in shopify.app.toml — GH-1262 A2.2 B2)
  'PRODUCTS_CREATE',
  'PRODUCTS_UPDATE',
  // App lifecycle
  'APP_UNINSTALLED',
  // Billing — Managed Pricing (SHB-07)
  'APP_SUBSCRIPTIONS_UPDATE',
] as const;

/** Topics owned by shopify.app.toml for every installation (never registered per shop). */
export const APP_OWNED_WEBHOOK_TOPICS = ['PRODUCTS_DELETE', 'ORDERS_UPDATED'] as const;

const MAX_ATTEMPTS_PER_OPERATION = 3;
const BACKOFF_BASE_MS = 100;
const THROTTLE_BACKOFF_MS = 500;
const PAGE_SIZE = 100;

export type WebhookRegistrationFailure = {
  topic: string;
  operation: 'list' | 'create' | 'update' | 'delete';
  retryable: boolean;
  throttled: boolean;
  reason: string;
};

export type WebhookRegistrationResult = {
  complete: boolean;
  failures: WebhookRegistrationFailure[];
  created: string[];
  updated: string[];
  deleted: string[];
};

type Subscription = { id: string; topic: string; uri: string | null; format: string | null };

class AdminCallError extends Error {
  constructor(readonly retryable: boolean, readonly throttled: boolean, reason: string) { super(reason); }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** WR-D01: app-owned topics the operator confirmed active (GraphQL or REST style names). */
function confirmedAppOwnedTopics(): Set<string> {
  return new Set(String(process.env.SHOPIFY_APP_OWNED_WEBHOOKS_CONFIRMED ?? '')
    .split(',').map((t) => t.trim().toUpperCase().replace('/', '_')).filter(Boolean));
}

async function adminGraphql(shopDomain: string, accessToken: string, query: string,
  variables: Record<string, unknown>): Promise<any> {
  let response: Response;
  try {
    response = await fetch(`https://${shopDomain}/admin/api/${SHOPIFY_ADMIN_API_VERSION}/graphql.json`, {
      method: 'POST',
      headers: { 'X-Shopify-Access-Token': accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
  } catch {
    throw new AdminCallError(true, false, 'NETWORK_ERROR');
  }
  if (response.status === 429) throw new AdminCallError(true, true, 'HTTP_429');
  if (response.status >= 500) throw new AdminCallError(true, false, `HTTP_${response.status}`);
  if (!response.ok) throw new AdminCallError(false, false, `HTTP_${response.status}`);
  let json: any;
  try { json = await response.json(); } catch { throw new AdminCallError(true, false, 'INVALID_JSON'); }
  const errors: any[] = Array.isArray(json?.errors) ? json.errors : [];
  if (errors.some((e) => e?.extensions?.code === 'THROTTLED')) throw new AdminCallError(true, true, 'THROTTLED');
  if (errors.length > 0 || !json?.data) throw new AdminCallError(false, false, 'GRAPHQL_ERROR');
  return json.data;
}

/** One Admin operation with bounded, throttle-aware retry of transient failures. */
async function withRetry<T>(call: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call();
    } catch (error) {
      const e = error instanceof AdminCallError ? error : new AdminCallError(false, false, 'UNEXPECTED');
      if (!e.retryable || attempt >= MAX_ATTEMPTS_PER_OPERATION) throw e;
      await sleep((e.throttled ? THROTTLE_BACKOFF_MS : BACKOFF_BASE_MS) * 2 ** (attempt - 1));
    }
  }
}

function userErrorsOf(payload: any): string | null {
  const errors: any[] = Array.isArray(payload?.userErrors) ? payload.userErrors : [];
  return errors.length ? 'USER_ERROR' : null;
}

const LIST_QUERY = `
  query LaSyncroWebhookSubscriptions($first: Int!, $after: String) {
    webhookSubscriptions(first: $first, after: $after) {
      nodes { id topic uri format }
      pageInfo { hasNextPage endCursor }
    }
  }`;
const CREATE_MUTATION = `
  mutation LaSyncroWebhookCreate($subscriptionTopic: WebhookSubscriptionTopic!, $webhookSubscription: WebhookSubscriptionInput!) {
    webhookSubscriptionCreate(topic: $subscriptionTopic, webhookSubscription: $webhookSubscription) {
      webhookSubscription { id }
      userErrors { field message }
    }
  }`;
const UPDATE_MUTATION = `
  mutation LaSyncroWebhookUpdate($id: ID!, $webhookSubscription: WebhookSubscriptionInput!) {
    webhookSubscriptionUpdate(id: $id, webhookSubscription: $webhookSubscription) {
      webhookSubscription { id }
      userErrors { field message }
    }
  }`;
const DELETE_MUTATION = `
  mutation LaSyncroWebhookDelete($id: ID!) {
    webhookSubscriptionDelete(id: $id) {
      deletedWebhookSubscriptionId
      userErrors { field message }
    }
  }`;

async function listSubscriptions(shopDomain: string, accessToken: string): Promise<Subscription[]> {
  const all: Subscription[] = [];
  let after: string | null = null;
  for (let page = 0; page < 50; page += 1) {
    const data = await withRetry(() => adminGraphql(shopDomain, accessToken, LIST_QUERY, { first: PAGE_SIZE, after }));
    const connection = data?.webhookSubscriptions;
    const nodes: any[] = Array.isArray(connection?.nodes) ? connection.nodes : [];
    for (const n of nodes) {
      if (typeof n?.id === 'string' && typeof n?.topic === 'string') {
        all.push({ id: n.id, topic: n.topic, uri: typeof n.uri === 'string' ? n.uri : null,
          format: typeof n.format === 'string' ? n.format : null });
      }
    }
    if (!connection?.pageInfo?.hasNextPage) return all;
    after = connection.pageInfo.endCursor ?? null;
    if (!after) return all;
  }
  throw new AdminCallError(false, false, 'PAGINATION_LIMIT');
}

export async function registerShopifyWebhooks(
  shopDomain: string,
  accessToken: string,
): Promise<WebhookRegistrationResult> {
  if (!process.env.APP_BASE_URL) {
    console.error('[SHOPIFY_WEBHOOK_REGISTRATION_FATAL] APP_BASE_URL is not set — webhooks will not be registered');
    throw new Error('[SHOPIFY_WEBHOOK_REGISTRATION_FATAL] APP_BASE_URL missing');
  }
  const desiredUri = `${process.env.APP_BASE_URL}/api/v1/shopify/webhooks`;
  const result: WebhookRegistrationResult = { complete: true, failures: [], created: [], updated: [], deleted: [] };
  const fail = (topic: string, operation: WebhookRegistrationFailure['operation'], error: unknown) => {
    const e = error instanceof AdminCallError ? error : new AdminCallError(false, false, 'UNEXPECTED');
    result.complete = false;
    result.failures.push({ topic, operation, retryable: e.retryable, throttled: e.throttled, reason: e.message });
  };
  const mutate = async (topic: string, operation: 'create' | 'update' | 'delete',
    query: string, variables: Record<string, unknown>, field: string) => {
    try {
      const data = await withRetry(() => adminGraphql(shopDomain, accessToken, query, variables));
      const userError = userErrorsOf(data?.[field]);
      if (userError) throw new AdminCallError(false, false, userError);
      (operation === 'create' ? result.created : operation === 'update' ? result.updated : result.deleted).push(topic);
      return true;
    } catch (error) {
      fail(topic, operation, error);
      return false;
    }
  };

  let existing: Subscription[];
  try {
    existing = await listSubscriptions(shopDomain, accessToken);
  } catch (error) {
    fail('*', 'list', error);
    return result;
  }

  const byTopic = new Map<string, Subscription[]>();
  for (const sub of existing) byTopic.set(sub.topic, [...(byTopic.get(sub.topic) ?? []), sub]);
  const isCorrect = (s: Subscription) => s.uri === desiredUri && (s.format ?? 'JSON') === 'JSON';
  const input = { uri: desiredUri, format: 'JSON' };

  for (const topic of REQUIRED_SHOP_WEBHOOK_TOPICS) {
    const subs = byTopic.get(topic) ?? [];
    const keep = subs.find(isCorrect);
    if (keep) {
      for (const extra of subs.filter((s) => s !== keep)) {
        await mutate(topic, 'delete', DELETE_MUTATION, { id: extra.id }, 'webhookSubscriptionDelete');
      }
    } else if (subs.length > 0) {
      const [first, ...rest] = subs;
      if (await mutate(topic, 'update', UPDATE_MUTATION, { id: first.id, webhookSubscription: input }, 'webhookSubscriptionUpdate')) {
        for (const extra of rest) {
          await mutate(topic, 'delete', DELETE_MUTATION, { id: extra.id }, 'webhookSubscriptionDelete');
        }
      }
    } else {
      await mutate(topic, 'create', CREATE_MUTATION, { subscriptionTopic: topic, webhookSubscription: input }, 'webhookSubscriptionCreate');
    }
  }

  // WR-D01: a shop-specific copy of an app-owned topic is removed only once the
  // operator has confirmed the app-owned subscription is active; otherwise kept.
  const confirmed = confirmedAppOwnedTopics();
  for (const topic of APP_OWNED_WEBHOOK_TOPICS) {
    if (!confirmed.has(topic)) continue;
    for (const sub of byTopic.get(topic) ?? []) {
      await mutate(topic, 'delete', DELETE_MUTATION, { id: sub.id }, 'webhookSubscriptionDelete');
    }
  }

  if (result.complete) {
    console.info('[SHOPIFY_WEBHOOK_RECONCILED]', { created: result.created, updated: result.updated, deleted: result.deleted });
  } else {
    console.error('[SHOPIFY_WEBHOOK_RECONCILIATION_INCOMPLETE]', {
      failures: result.failures.map(({ topic, operation, retryable, reason }) => ({ topic, operation, retryable, reason })),
    });
  }
  return result;
}

/** WR-D02: any permanent failure makes the outcome permanent; throttling is carried for backoff. */
export function failureSummary(result: WebhookRegistrationResult) {
  const permanent = result.failures.find((f) => !f.retryable);
  const representative = permanent ?? result.failures[0];
  return {
    retryable: !permanent,
    throttled: result.failures.some((f) => f.throttled),
    reason: representative
      ? `${representative.operation}:${representative.topic}:${representative.reason}` : 'UNKNOWN',
  };
}

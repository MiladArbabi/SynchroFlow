/**
 * GH-1262 A2.2 B2 — Shopify webhook subscription ownership.
 *
 * products/delete must reach EXISTING installations, not only shops that run
 * OAuth again. It is therefore an app-specific subscription declared in
 * shopify.app.toml (applied by Shopify to every installation of the released
 * app version) and must never also be registered per shop through
 * webhookSubscriptionCreate, which would double-subscribe the topic.
 *
 * Pinned here:
 *   - the TOML declares exactly one app-specific products/delete subscription,
 *     on the same verified ingress the shop-specific topics use;
 *   - SF-SMB-MERCHANT-STRESS-001: orders/updated is app-owned on the same basis
 *     (reaches existing connected stores) and is never registered per shop;
 *   - no other app-specific topic is declared;
 *   - compliance subscriptions, webhook api_version and the required scopes
 *     (including read_products) are unchanged;
 *   - imperative registration excludes PRODUCTS_DELETE and keeps every other
 *     shop-specific topic, in order.
 *
 * DB-free and provider-free: fetch is replaced for the registration call and
 * every request is asserted to target only the synthetic shop domain.
 *
 * No TOML parser is a repository dependency, so a strict parser for the TOML
 * subset this file uses (tables, arrays of tables, strings, booleans, string
 * arrays, comments) is used. It fails closed on anything outside that subset.
 */
import fs from 'fs';
import path from 'path';
import { registerShopifyWebhooks } from 'api-src/services/shopify/shopifyWebhooks.core';
import { SHOPIFY_REQUIRED_SCOPE_STRING, SHOPIFY_OPTIONAL_SCOPES } from 'api-src/services/shopify/shopifyScopes';
import { registerWebhooksForShop } from 'api-src/services/shopify/shopifyWebhook.service';

// SF-L2-SHOPIFY-WEBHOOK-RELIABILITY-001: the shop-level service resolves a READY credential.
jest.mock('api-src/services/shopify/shopifyAdminCredentialConsumer.service', () => ({
  resolveShopifyAdminCredentialForConsumer: jest.fn(async () => ({
    kind: 'READY', shopDomain: 'wr-service.myshopify.com', accessToken: 'wr-service-token',
  })),
}));

// WR-D02: recovery is requested through the durable outbox (DB); observed here, not executed.
jest.mock('api-src/services/shopify/shopifyWebhookRegistrationRecovery.service', () => ({
  requestWebhookRegistrationRecovery: jest.fn(async () => 'ENQUEUED'),
  noteWebhookRegistrationSuccess: jest.fn(async () => undefined),
}));
import * as recovery from 'api-src/services/shopify/shopifyWebhookRegistrationRecovery.service';

const REPO = path.resolve(__dirname, '..', '..');
const TOML_PATH = path.join(REPO, 'shopify.app.toml');
const VERIFIED_INGRESS = '/api/v1/shopify/webhooks';

// Shop-specific topics registered through webhookSubscriptionCreate, in order.
const EXPECTED_SHOP_SPECIFIC_TOPICS = [
  'ORDERS_CREATE',
  'ORDERS_PAID',
  'ORDERS_FULFILLED',
  'ORDERS_CANCELLED',
  'FULFILLMENTS_CREATE',
  'FULFILLMENTS_UPDATE',
  'REFUNDS_CREATE',
  'INVENTORY_LEVELS_UPDATE',
  'INVENTORY_ITEMS_UPDATE',
  'PRODUCTS_CREATE',
  'PRODUCTS_UPDATE',
  'APP_UNINSTALLED',
  'APP_SUBSCRIPTIONS_UPDATE',
];

// ── strict TOML-subset parser (fail closed) ─────────────────────────────────

type TomlScalar = string | boolean;
type TomlTable = { [key: string]: TomlScalar | TomlScalar[] | TomlTable | TomlTable[] };

function unsupported(lineNo: number, detail: string): never {
  throw new Error(`TOML_SUBSET_UNSUPPORTED line ${lineNo}: ${detail}`);
}

/** Removes a # comment outside double-quoted strings; escapes are unsupported. */
function stripComment(line: string, lineNo: number): string {
  let inString = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\') unsupported(lineNo, 'escape sequences');
    if (ch === "'") unsupported(lineNo, 'literal strings');
    if (ch === '"') inString = !inString;
    if (ch === '#' && !inString) return line.slice(0, i);
  }
  if (inString) unsupported(lineNo, 'unterminated string');
  return line;
}

/** Splits on commas outside strings. */
function splitTopLevel(inner: string): string[] {
  const parts: string[] = [];
  let inString = false;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === '"') inString = !inString;
    if (inner[i] === ',' && !inString) {
      parts.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(inner.slice(start));
  return parts.map((p) => p.trim());
}

function parseScalar(raw: string, lineNo: number): TomlScalar {
  const text = raw.trim();
  if (text === 'true') return true;
  if (text === 'false') return false;
  const str = /^"([^"]*)"$/.exec(text);
  if (str) return str[1];
  return unsupported(lineNo, `value ${text}`);
}

function parseValue(raw: string, lineNo: number): TomlScalar | TomlScalar[] {
  const text = raw.trim();
  if (!text.startsWith('[')) return parseScalar(text, lineNo);
  if (!text.endsWith(']')) unsupported(lineNo, 'unterminated array');
  const parts = splitTopLevel(text.slice(1, -1));
  // A single trailing comma (or an empty array) leaves one empty final part.
  if (parts[parts.length - 1] === '') parts.pop();
  return parts.map((part) => {
    if (part === '') unsupported(lineNo, 'empty array element');
    if (part.startsWith('[')) unsupported(lineNo, 'nested arrays');
    return parseScalar(part, lineNo);
  });
}

function bracketDepth(text: string): number {
  let depth = 0;
  let inString = false;
  for (const ch of text) {
    if (ch === '"') inString = !inString;
    if (inString) continue;
    if (ch === '[') depth++;
    if (ch === ']') depth--;
  }
  return depth;
}

function tableAt(root: TomlTable, keys: string[], lineNo: number): TomlTable {
  let table = root;
  for (const key of keys) {
    const next = table[key];
    if (next === undefined) {
      const created: TomlTable = {};
      table[key] = created;
      table = created;
    } else if (Array.isArray(next) && next.length > 0 && typeof next[0] === 'object') {
      table = next[next.length - 1] as TomlTable;
    } else if (typeof next === 'object' && !Array.isArray(next)) {
      table = next as TomlTable;
    } else {
      unsupported(lineNo, `key ${key} is not a table`);
    }
  }
  return table;
}

function parseTomlSubset(source: string): TomlTable {
  const root: TomlTable = {};
  let current = root;
  const lines = source.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const line = stripComment(lines[i], lineNo).trim();
    if (line === '') continue;

    const arrayTable = /^\[\[([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)\]\]$/.exec(line);
    if (arrayTable) {
      const keys = arrayTable[1].split('.');
      const parent = tableAt(root, keys.slice(0, -1), lineNo);
      const last = keys[keys.length - 1];
      const existing = parent[last];
      if (existing !== undefined && !Array.isArray(existing)) unsupported(lineNo, `${last} redefined`);
      const list = (existing ?? []) as TomlTable[];
      const entry: TomlTable = {};
      list.push(entry);
      parent[last] = list;
      current = entry;
      continue;
    }

    const table = /^\[([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)\]$/.exec(line);
    if (table) {
      current = tableAt(root, table[1].split('.'), lineNo);
      continue;
    }

    const pair = /^([A-Za-z0-9_]+)\s*=\s*(.+)$/.exec(line);
    if (!pair) unsupported(lineNo, lines[i]);
    let raw = pair![2];
    while (bracketDepth(raw) > 0) {
      i++;
      if (i >= lines.length) unsupported(lineNo, 'unterminated multi-line array');
      raw += ' ' + stripComment(lines[i], i + 1).trim();
    }
    if (bracketDepth(raw) !== 0) unsupported(lineNo, 'unbalanced brackets');
    if (pair![1] in current) unsupported(lineNo, `duplicate key ${pair![1]}`);
    current[pair![1]] = parseValue(raw, lineNo);
  }
  return root;
}

const config = parseTomlSubset(fs.readFileSync(TOML_PATH, 'utf8'));
const webhooks = config.webhooks as TomlTable;
const subscriptions = (webhooks?.subscriptions ?? []) as TomlTable[];

// ── app-specific ownership ──────────────────────────────────────────────────

describe('GH-1262 B2 — shopify.app.toml owns products/delete for every installation', () => {
  it('declares exactly one app-specific products/delete subscription, on the verified ingress', () => {
    const deleteSubscriptions = subscriptions.filter(
      (s) => Array.isArray(s.topics) && (s.topics as TomlScalar[]).includes('products/delete'));
    expect(deleteSubscriptions).toEqual([{ topics: ['products/delete'], uri: VERIFIED_INGRESS }]);
  });

  it('declares exactly one app-specific orders/updated subscription, on the verified ingress', () => {
    const updateSubscriptions = subscriptions.filter(
      (s) => Array.isArray(s.topics) && (s.topics as TomlScalar[]).includes('orders/updated'));
    expect(updateSubscriptions).toEqual([{ topics: ['orders/updated'], uri: VERIFIED_INGRESS }]);
  });

  it('declares no other app-specific topic (no app-owned product create/update)', () => {
    const appTopics = subscriptions.flatMap((s) => (Array.isArray(s.topics) ? (s.topics as TomlScalar[]) : []));
    expect(appTopics).toEqual(['products/delete', 'orders/updated']);
  });

  it('keeps the compliance subscription and webhook api_version unchanged', () => {
    expect(webhooks.api_version).toBe('2026-04');
    const compliance = subscriptions.filter((s) => s.compliance_topics !== undefined);
    expect(compliance).toEqual([{
      uri: VERIFIED_INGRESS,
      compliance_topics: ['customers/data_request', 'customers/redact', 'shop/redact'],
    }]);
    expect(subscriptions).toHaveLength(3);
  });

  it('keeps the required scopes, including read_products; write_orders is optional only (SF-SHIP-S4)', () => {
    const scopes = (config.access_scopes as TomlTable).scopes as string;
    expect(scopes).toBe(SHOPIFY_REQUIRED_SCOPE_STRING);
    expect(scopes.split(',')).not.toContain('write_orders');
    expect((config.access_scopes as TomlTable).optional_scopes).toEqual([...SHOPIFY_OPTIONAL_SCOPES]);
    expect(scopes.split(',')).toContain('read_products');
  });
});

// ── shop-specific registration ──────────────────────────────────────────────

/**
 * SF-L2-SHOPIFY-WEBHOOK-RELIABILITY-001 (GH-1102) — registration reconciles the shop's
 * own subscriptions against the required set. The Admin API returns only this app's
 * shop-specific subscriptions; app-owned (shopify.app.toml) and compliance subscriptions
 * are never visible there and must never be created per shop.
 *
 * In-memory Shopify Admin store. Arguments are read from GraphQL variables or inline
 * literals, so the implementation may use either form.
 */
type Sub = { id: string; topic: string; uri: string; format: 'JSON' | 'XML' };
type Fault = { topic?: string; op: 'create' | 'update' | 'delete' | 'list'; kind: 'http503' | 'http429' | 'network' | 'userError'; times: number };

function deepStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) deepStrings(v, out);
  return out;
}

function fakeShopifyAdmin(shopDomain: string, initial: Array<Omit<Sub, 'id'>> = [], faults: Fault[] = []) {
  let seq = 1000;
  const subs: Sub[] = initial.map(s => ({ ...s, id: `gid://shopify/WebhookSubscription/${++seq}` }));
  const calls: Array<{ url: string; op: string; topic?: string }> = [];
  const attempts: Record<string, number> = {};
  const fault = (op: Fault['op'], topic?: string) => {
    const f = faults.find(x => x.op === op && (x.topic === undefined || x.topic === topic) && x.times > 0);
    if (f) f.times -= 1;
    return f?.kind;
  };
  const reply = (body: unknown, status = 200) => ({
    ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body),
  } as unknown as Response);

  const fetchImpl = (async (input: unknown, init?: { body?: unknown }) => {
    const url = String(input);
    expect(new URL(url).hostname).toBe(shopDomain);
    const payload = JSON.parse(String(init?.body ?? '{}'));
    const query = String(payload.query ?? '');
    const strings = [...deepStrings(payload.variables ?? {}), query];
    const inline = (re: RegExp) => re.exec(query)?.[1];
    const topic = inline(/topic:\s*([A-Z_]+)/) ?? strings.find(v => /^[A-Z][A-Z_]+$/.test(v) && v !== 'JSON' && v !== 'XML');
    const uri = inline(/(?:uri|callbackUrl):\s*"([^"]+)"/) ?? strings.find(v => /^https?:\/\//.test(v));
    const id = inline(/id:\s*"(gid:\/\/shopify\/WebhookSubscription\/\d+)"/)
      ?? strings.map(v => /gid:\/\/shopify\/WebhookSubscription\/\d+/.exec(v)?.[0]).find(Boolean);
    const op = /webhookSubscriptionCreate/.test(query) ? 'create'
      : /webhookSubscriptionUpdate/.test(query) ? 'update'
      : /webhookSubscriptionDelete/.test(query) ? 'delete'
      : /webhookSubscriptions\b/.test(query) ? 'list' : 'other';
    calls.push({ url, op, topic });
    const key = `${op}:${topic ?? id ?? ''}`;
    attempts[key] = (attempts[key] ?? 0) + 1;
    const f = fault(op as Fault['op'], op === 'create' ? topic : subs.find(s => s.id === id)?.topic);
    if (f === 'network') throw new TypeError('fetch failed');
    if (f === 'http503') return reply({ errors: 'Service Unavailable' }, 503);
    if (f === 'http429') return reply({ errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }] }, 429);
    const userErrors = f === 'userError' ? [{ field: ['webhookSubscription', 'uri'], message: 'Address is invalid' }] : [];
    if (op === 'list') {
      const nodes = subs.map(s => ({ id: s.id, topic: s.topic, uri: s.uri, format: s.format,
        endpoint: { __typename: 'WebhookHttpEndpoint', callbackUrl: s.uri } }));
      return reply({ data: { webhookSubscriptions: { nodes, edges: nodes.map(node => ({ node, cursor: node.id })),
        pageInfo: { hasNextPage: false, endCursor: null } } } });
    }
    if (op === 'create') {
      if (userErrors.length) return reply({ data: { webhookSubscriptionCreate: { webhookSubscription: null, userErrors } } });
      const sub: Sub = { id: `gid://shopify/WebhookSubscription/${++seq}`, topic: topic!, uri: uri!, format: 'JSON' };
      subs.push(sub);
      return reply({ data: { webhookSubscriptionCreate: { webhookSubscription: { id: sub.id }, userErrors: [] } } });
    }
    if (op === 'update') {
      const sub = subs.find(s => s.id === id);
      if (userErrors.length || !sub) return reply({ data: { webhookSubscriptionUpdate: { webhookSubscription: null,
        userErrors: userErrors.length ? userErrors : [{ field: ['id'], message: 'not found' }] } } });
      if (uri) sub.uri = uri;
      sub.format = 'JSON';
      return reply({ data: { webhookSubscriptionUpdate: { webhookSubscription: { id: sub.id }, userErrors: [] } } });
    }
    if (op === 'delete') {
      const at = subs.findIndex(s => s.id === id);
      if (userErrors.length || at < 0) return reply({ data: { webhookSubscriptionDelete: { deletedWebhookSubscriptionId: null,
        userErrors: userErrors.length ? userErrors : [{ field: ['id'], message: 'not found' }] } } });
      subs.splice(at, 1);
      return reply({ data: { webhookSubscriptionDelete: { deletedWebhookSubscriptionId: id, userErrors: [] } } });
    }
    return reply({ errors: [{ message: `unsupported operation in fake: ${query.slice(0, 60)}` }] }, 400);
  }) as typeof fetch;

  return { fetchImpl, subs, calls, attempts,
    mutations: () => calls.filter(c => c.op === 'create' || c.op === 'update' || c.op === 'delete') };
}

describe('SF-L2-SHOPIFY-WEBHOOK-RELIABILITY-001 — subscription reconciliation (GH-1102)', () => {
  const SHOP_DOMAIN = 'wr-reconcile.myshopify.com';
  const APP_BASE_URL = 'https://wr-reconcile.invalid';
  const INGRESS = `${APP_BASE_URL}${VERIFIED_INGRESS}`;
  const realFetch = globalThis.fetch;
  const savedBaseUrl = process.env.APP_BASE_URL;
  const correct = (topic: string) => ({ topic, uri: INGRESS, format: 'JSON' as const });
  const byTopic = (subs: Sub[]) => subs.reduce<Record<string, Sub[]>>((m, s) => ((m[s.topic] ??= []).push(s), m), {});

  const savedConfirmed = process.env.SHOPIFY_APP_OWNED_WEBHOOKS_CONFIRMED;
  beforeEach(() => { process.env.APP_BASE_URL = APP_BASE_URL; delete process.env.SHOPIFY_APP_OWNED_WEBHOOKS_CONFIRMED; jest.clearAllMocks(); });
  afterEach(() => {
    globalThis.fetch = realFetch;
    if (savedConfirmed === undefined) delete process.env.SHOPIFY_APP_OWNED_WEBHOOKS_CONFIRMED;
    else process.env.SHOPIFY_APP_OWNED_WEBHOOKS_CONFIRMED = savedConfirmed;
    if (savedBaseUrl === undefined) delete process.env.APP_BASE_URL;
    else process.env.APP_BASE_URL = savedBaseUrl;
  });

  async function run(initial: Array<Omit<Sub, 'id'>> = [], faults: Fault[] = []) {
    const fake = fakeShopifyAdmin(SHOP_DOMAIN, initial, faults);
    globalThis.fetch = fake.fetchImpl;
    let result: any; let error: unknown = null;
    try { result = await registerShopifyWebhooks(SHOP_DOMAIN, 'wr-test-token'); } catch (e) { error = e; }
    return { ...fake, result, error };
  }
  function expectExactlyRequired(subs: Sub[]) {
    const grouped = byTopic(subs);
    for (const topic of EXPECTED_SHOP_SPECIFIC_TOPICS) {
      expect({ topic, subs: (grouped[topic] ?? []).map(s => ({ uri: s.uri, format: s.format })) })
        .toEqual({ topic, subs: [{ uri: INGRESS, format: 'JSON' }] });
    }
  }

  // ── guards ────────────────────────────────────────────────────────────────
  it('WR-03 guard: a fresh shop ends with exactly the 13 shop-specific topics on the verified ingress, nothing app-owned or compliance', async () => {
    const r = await run();
    expect(r.error).toBeNull();
    expectExactlyRequired(r.subs);
    const created = r.subs.map(s => s.topic);
    for (const appOwned of ['PRODUCTS_DELETE', 'ORDERS_UPDATED', 'CUSTOMERS_DATA_REQUEST', 'CUSTOMERS_REDACT', 'SHOP_REDACT']) {
      expect(created).not.toContain(appOwned);
    }
  });

  it('WR-03 guard: only the shop domain is called, on the verified ingress', async () => {
    const r = await run();
    expect(new Set(r.calls.map(c => new URL(c.url).hostname))).toEqual(new Set([SHOP_DOMAIN]));
    expect(new Set(r.subs.map(s => s.uri))).toEqual(new Set([INGRESS]));
  });

  // ── expected failures ─────────────────────────────────────────────────────
  it('WR-04: every Admin call uses the canonical API version declared in shopify.app.toml, never 2024-01', async () => {
    const r = await run();
    expect(r.calls.length).toBeGreaterThan(0);
    for (const c of r.calls) expect(new URL(c.url).pathname).toBe(`/admin/api/${webhooks.api_version}/graphql.json`);
  });

  it('WR-01: existing subscriptions are read first, and an already-correct shop needs no mutation', async () => {
    const r = await run(EXPECTED_SHOP_SPECIFIC_TOPICS.map(correct));
    expect(r.calls[0]?.op).toBe('list');
    expect(r.mutations()).toEqual([]);
    expectExactlyRequired(r.subs);
    expect(r.result).toMatchObject({ complete: true, failures: [] });
  });

  it('WR-02: a missing topic is created without touching correct ones', async () => {
    const present = EXPECTED_SHOP_SPECIFIC_TOPICS.filter(t => t !== 'ORDERS_CANCELLED').map(correct);
    const r = await run(present);
    expect(r.mutations()).toEqual([expect.objectContaining({ op: 'create', topic: 'ORDERS_CANCELLED' })]);
    expectExactlyRequired(r.subs);
  });

  it('WR-02: an outdated LaSyncro subscription (old address or XML) is repaired, not duplicated', async () => {
    const initial = EXPECTED_SHOP_SPECIFIC_TOPICS.map(correct);
    initial[0] = { topic: 'ORDERS_CREATE', uri: 'https://old-host.invalid/api/v1/shopify/webhooks', format: 'JSON' };
    initial[1] = { topic: 'ORDERS_PAID', uri: INGRESS, format: 'XML' };
    const r = await run(initial);
    expectExactlyRequired(r.subs);
  });

  it('WR-02: duplicate subscriptions for one topic collapse to exactly one', async () => {
    const r = await run([...EXPECTED_SHOP_SPECIFIC_TOPICS.map(correct), correct('PRODUCTS_UPDATE'), correct('APP_UNINSTALLED')]);
    expectExactlyRequired(r.subs);
  });

  it('WR-02/WR-03: a shop-specific copy of an app-owned topic (products/delete, orders/updated) is removed as a duplicate', async () => {
    // WR-D01: removal only after the operator confirms the app-owned replacements are active.
    process.env.SHOPIFY_APP_OWNED_WEBHOOKS_CONFIRMED = 'products/delete,orders/updated';
    const r = await run([...EXPECTED_SHOP_SPECIFIC_TOPICS.map(correct), correct('PRODUCTS_DELETE'), correct('ORDERS_UPDATED')]);
    expect(r.subs.map(s => s.topic)).not.toContain('PRODUCTS_DELETE');
    expect(r.subs.map(s => s.topic)).not.toContain('ORDERS_UPDATED');
    expectExactlyRequired(r.subs);
  });

  it('WR-D01 guard: without confirmed app-owned replacements, shop-specific app-owned copies are preserved', async () => {
    const r = await run([...EXPECTED_SHOP_SPECIFIC_TOPICS.map(correct), correct('PRODUCTS_DELETE'), correct('ORDERS_UPDATED')]);
    expect(r.mutations()).toEqual([]);
    expect(r.subs.map(s => s.topic)).toEqual(expect.arrayContaining(['PRODUCTS_DELETE', 'ORDERS_UPDATED']));
    expect(r.result).toMatchObject({ complete: true });
  });

  it('WR-D01 guard: only the confirmed app-owned topic is removed', async () => {
    process.env.SHOPIFY_APP_OWNED_WEBHOOKS_CONFIRMED = 'products/delete';
    const r = await run([...EXPECTED_SHOP_SPECIFIC_TOPICS.map(correct), correct('PRODUCTS_DELETE'), correct('ORDERS_UPDATED')]);
    expect(r.subs.map(s => s.topic)).not.toContain('PRODUCTS_DELETE');
    expect(r.subs.map(s => s.topic)).toContain('ORDERS_UPDATED');
  });

  it('WR-D01 guard: unknown legacy topics are preserved untouched', async () => {
    const legacy = { topic: 'CUSTOMERS_CREATE', uri: 'https://legacy.invalid/hook', format: 'JSON' as const };
    process.env.SHOPIFY_APP_OWNED_WEBHOOKS_CONFIRMED = 'products/delete,orders/updated';
    const r = await run([...EXPECTED_SHOP_SPECIFIC_TOPICS.map(correct), legacy]);
    expect(r.mutations()).toEqual([]);
    expect(r.subs).toContainEqual(expect.objectContaining(legacy));
  });

  it('WR-05: a rejected topic is reported truthfully as an incomplete, non-retryable failure', async () => {
    const r = await run([], [{ op: 'create', topic: 'REFUNDS_CREATE', kind: 'userError', times: 99 }]);
    expect(r.error).toBeNull();
    expect(r.result).toMatchObject({ complete: false,
      failures: [expect.objectContaining({ topic: 'REFUNDS_CREATE', retryable: false })] });
    expect(r.attempts['create:REFUNDS_CREATE']).toBe(1);
  });

  it.each(['http503', 'http429', 'network'] as const)('WR-06: a transient %s on create is retried and the topic is registered', async (kind) => {
    const r = await run([], [{ op: 'create', topic: 'INVENTORY_LEVELS_UPDATE', kind, times: 1 }]);
    expect(r.error).toBeNull();
    expectExactlyRequired(r.subs);
    expect(r.result).toMatchObject({ complete: true, failures: [] });
  });

  it('WR-05/WR-06: a persistently retryable failure is bounded and reported as retryable', async () => {
    const r = await run([], [{ op: 'create', topic: 'FULFILLMENTS_UPDATE', kind: 'http503', times: 99 }]);
    expect(r.error).toBeNull();
    expect(r.result).toMatchObject({ complete: false,
      failures: [expect.objectContaining({ topic: 'FULFILLMENTS_UPDATE', retryable: true })] });
    expect(r.attempts['create:FULFILLMENTS_UPDATE']).toBeGreaterThan(1);
    expect(r.attempts['create:FULFILLMENTS_UPDATE']).toBeLessThanOrEqual(5);
  });

  it('WR-05: the shop-level service rejects an incomplete registration instead of reporting success', async () => {
    const info = jest.spyOn(console, 'info').mockImplementation(() => {});
    const fake = fakeShopifyAdmin('wr-service.myshopify.com', [], [{ op: 'create', topic: 'REFUNDS_CREATE', kind: 'userError', times: 99 }]);
    globalThis.fetch = fake.fetchImpl;
    try {
      await expect(registerWebhooksForShop(4242)).rejects.toThrow(/SHOPIFY_WEBHOOK_REGISTRATION_INCOMPLETE/);
      expect(info.mock.calls.map(c => String(c[0]))).not.toContain('[SHOPIFY_WEBHOOKS_REGISTERED]');
      // WR-D02: a permanent rejection is recorded as unresolved (escalated), never silently retried.
      expect(recovery.requestWebhookRegistrationRecovery).toHaveBeenCalledWith(4242, 'sync', expect.stringMatching(/^PERMANENT:/));
      expect(recovery.noteWebhookRegistrationSuccess).not.toHaveBeenCalled();
    } finally { info.mockRestore(); }
  });

  it('WR-D02: a retryable incomplete registration enqueues bounded recovery (no unresolved reason)', async () => {
    const fake = fakeShopifyAdmin('wr-service.myshopify.com', [], [{ op: 'create', topic: 'FULFILLMENTS_UPDATE', kind: 'http503', times: 99 }]);
    globalThis.fetch = fake.fetchImpl;
    await expect(registerWebhooksForShop(4243, { trigger: 'oauth' })).rejects.toThrow(/SHOPIFY_WEBHOOK_REGISTRATION_INCOMPLETE/);
    expect(recovery.requestWebhookRegistrationRecovery).toHaveBeenCalledWith(4243, 'oauth', null);
  });

  it('WR-05 guard: the shop-level service resolves when every required topic is registered', async () => {
    const fake = fakeShopifyAdmin('wr-service.myshopify.com');
    globalThis.fetch = fake.fetchImpl;
    await expect(registerWebhooksForShop(4242)).resolves.not.toThrow();
    expect(recovery.noteWebhookRegistrationSuccess).toHaveBeenCalledWith(4242);
    expect(recovery.requestWebhookRegistrationRecovery).not.toHaveBeenCalled();
  });
});

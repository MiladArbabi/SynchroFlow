// tests/integration/webhooks/webhook-redelivery-gh1224.test.ts
//
// GH-1224 / TIER-09 — failed webhook redelivery must be retryable.
//
// Real disposable PostgreSQL, real WebhookRouter, real WebhookLedgerService,
// real integration_webhook_events (forced RLS). Only the route handler is a
// bounded test handler registered through WebhookRouter.register().
//
// Ratified contract:
//   no row          → claim received → execute
//   existing failed → atomically reclaim failed → received → execute
//   received / processed / ignored → do NOT execute
//   success → processed (HTTP 200); failure → failed + processing_error
//   (HTTP 500), still retryable by a later provider redelivery.
//   Requests already concurrent against ONE failed event: exactly one may
//   invoke the handler during that wave, even when that owner FAILS. Only a
//   delivery arriving after the wave settled may retry again.

import crypto from 'crypto';
import request from 'supertest';
import knexFactory, { type Knex } from 'knex';

import db, {
  setTenantContext,
  systemQuery,
  systemTransaction,
  withTenant,
} from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { createApp } from 'api-src/bootstrap/express';
import { WebhookRouter } from 'api-src/api/webhooks/webhookRouter';
import type { WebhookEnvelope } from 'api-src/api/webhooks/types';
import { WebhookLedgerService } from '@lasyncro/backend-core/services/webhook-ledger.service.js';

jest.setTimeout(120000);

const TEST_INTEGRATION = 'gh1224-test';
const TEST_EVENT_TYPE = 'gh1224/probe';

type TestHandler = (envelope: WebhookEnvelope, trx: Knex.Transaction) => Promise<void>;

// Single registered route; each test swaps the bounded behaviour behind it.
let currentHandler: TestHandler = async () => {
  throw new Error('GH1224_NO_TEST_HANDLER_INSTALLED');
};
let handlerCalls = 0;

function installHandler(fn: TestHandler) {
  handlerCalls = 0;
  currentHandler = fn;
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`GH1224_TIMEOUT: ${label} (${ms}ms)`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function createShop(label: string): Promise<{ shopId: number; unique: string }> {
  const unique = crypto.randomBytes(6).toString('hex');
  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `gh1224-${label}-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });
  return { shopId, unique };
}

function envelopeFor(shopId: number, eventId: string): WebhookEnvelope {
  // Fresh object per delivery: dispatch() mutates the envelope it receives.
  return {
    integration: TEST_INTEGRATION,
    eventId,
    eventType: TEST_EVENT_TYPE,
    verified: true,
    receivedAt: new Date(),
    shopId,
    rawPayload: { gh1224: true, eventId },
  };
}

async function ledgerRows(shopId: number, integration: string, eventId: string) {
  return withTenant(shopId, (trx) =>
    trx('integration_webhook_events')
      .where({ integration, external_event_id: eventId })
      .select('id', 'shop_id', 'processing_status', 'processing_error'),
  );
}

async function seedLedgerRow(
  shopId: number,
  eventId: string,
  status: 'received' | 'ignored' | 'failed',
  processingError: string | null,
) {
  await withTenant(shopId, (trx) =>
    trx('integration_webhook_events').insert({
      shop_id: shopId,
      integration: TEST_INTEGRATION,
      external_event_id: eventId,
      event_type: TEST_EVENT_TYPE,
      payload: { gh1224: true, eventId, seeded: status },
      idempotency_key: `${TEST_INTEGRATION}:${eventId}`,
      processing_status: status,
      verified: true,
      processing_error: processingError,
    }),
  );
}

async function settle(promise: Promise<unknown>) {
  try {
    await promise;
    return { ok: true as const };
  } catch (err: any) {
    return { ok: false as const, message: String(err?.message ?? err) };
  }
}

beforeAll(() => {
  WebhookRouter.register({
    integration: TEST_INTEGRATION,
    eventType: TEST_EVENT_TYPE,
    handle: async (envelope, trx) => {
      handlerCalls += 1;
      await currentHandler(envelope, trx);
    },
  });
});

describe('GH-1224 — direct WebhookRouter ledger admission', () => {
  it('R1 FIRST SUCCESS: a first-seen event runs the handler once and is processed', async () => {
    const { shopId, unique } = await createShop('r1');
    const eventId = `gh1224-r1-${unique}`;
    installHandler(async () => {});

    await WebhookRouter.dispatch(envelopeFor(shopId, eventId));

    expect(handlerCalls).toBe(1);
    const rows = await ledgerRows(shopId, TEST_INTEGRATION, eventId);
    expect(rows).toHaveLength(1);
    expect(rows[0].shop_id).toBe(shopId);
    expect(rows[0].processing_status).toBe('processed');
    expect(rows[0].processing_error).toBeNull();
  });

  it('R2 PROCESSED REPLAY IS TERMINAL: replaying a processed event does not rerun the handler', async () => {
    const { shopId, unique } = await createShop('r2');
    const eventId = `gh1224-r2-${unique}`;
    installHandler(async () => {});

    await WebhookRouter.dispatch(envelopeFor(shopId, eventId));
    expect(handlerCalls).toBe(1);

    await expect(WebhookRouter.dispatch(envelopeFor(shopId, eventId))).resolves.toBeUndefined();

    expect(handlerCalls).toBe(1);
    const rows = await ledgerRows(shopId, TEST_INTEGRATION, eventId);
    expect(rows).toHaveLength(1);
    expect(rows[0].processing_status).toBe('processed');
  });

  it('R3 IGNORED REPLAY IS TERMINAL: an ignored ledger row does not run the handler', async () => {
    const { shopId, unique } = await createShop('r3');
    const eventId = `gh1224-r3-${unique}`;
    await seedLedgerRow(shopId, eventId, 'ignored', 'unsupported_event');
    installHandler(async () => {});

    await settle(WebhookRouter.dispatch(envelopeFor(shopId, eventId)));

    expect(handlerCalls).toBe(0);
    const rows = await ledgerRows(shopId, TEST_INTEGRATION, eventId);
    expect(rows).toHaveLength(1);
    expect(rows[0].processing_status).toBe('ignored');
  });

  it('R4 RECEIVED REPLAY DOES NOT CREATE SECOND OWNER: an in-flight received row does not run the handler', async () => {
    const { shopId, unique } = await createShop('r4');
    const eventId = `gh1224-r4-${unique}`;
    await seedLedgerRow(shopId, eventId, 'received', null);
    installHandler(async () => {});

    await settle(WebhookRouter.dispatch(envelopeFor(shopId, eventId)));

    expect(handlerCalls).toBe(0);
    const rows = await ledgerRows(shopId, TEST_INTEGRATION, eventId);
    expect(rows).toHaveLength(1);
    expect(rows[0].processing_status).toBe('received');
  });

  it('R5 FIRST HANDLER FAILURE PERSISTS RETRYABLE EVIDENCE: failed + error persisted, handler effects rolled back', async () => {
    const { shopId, unique } = await createShop('r5');
    const eventId = `gh1224-r5-${unique}`;
    const sideEffectEventId = `${eventId}-handler-side-effect`;

    installHandler(async (envelope, trx) => {
      // Transaction-local handler effect that the SAVEPOINT must roll back.
      await trx('integration_webhook_events').insert({
        shop_id: envelope.shopId,
        integration: TEST_INTEGRATION,
        external_event_id: sideEffectEventId,
        event_type: TEST_EVENT_TYPE,
        payload: { gh1224: 'handler-side-effect' },
        idempotency_key: `${TEST_INTEGRATION}:${sideEffectEventId}`,
        processing_status: 'processed',
        verified: true,
      });
      throw new Error('GH1224_TRANSIENT_FAILURE');
    });

    await expect(WebhookRouter.dispatch(envelopeFor(shopId, eventId))).rejects.toThrow(
      'GH1224_TRANSIENT_FAILURE',
    );

    expect(handlerCalls).toBe(1);
    const rows = await ledgerRows(shopId, TEST_INTEGRATION, eventId);
    expect(rows).toHaveLength(1);
    expect(rows[0].processing_status).toBe('failed');
    expect(rows[0].processing_error).toContain('GH1224_TRANSIENT_FAILURE');

    const sideEffectRows = await ledgerRows(shopId, TEST_INTEGRATION, sideEffectEventId);
    expect(sideEffectRows).toHaveLength(0);
  });

  it('R6 FAILED EVENT REDELIVERY MUST RERUN: same event after a failure is reclaimed and processed', async () => {
    const { shopId, unique } = await createShop('r6');
    const eventId = `gh1224-r6-${unique}`;

    let failNext = true;
    installHandler(async () => {
      if (failNext) {
        failNext = false;
        throw new Error('GH1224_TRANSIENT_FAILURE');
      }
    });

    await expect(WebhookRouter.dispatch(envelopeFor(shopId, eventId))).rejects.toThrow(
      'GH1224_TRANSIENT_FAILURE',
    );
    expect(handlerCalls).toBe(1);
    expect((await ledgerRows(shopId, TEST_INTEGRATION, eventId))[0].processing_status).toBe('failed');

    await expect(WebhookRouter.dispatch(envelopeFor(shopId, eventId))).resolves.toBeUndefined();

    expect(handlerCalls).toBe(2);
    const rows = await ledgerRows(shopId, TEST_INTEGRATION, eventId);
    expect(rows).toHaveLength(1);
    expect(rows[0].processing_status).toBe('processed');
    expect(rows[0].processing_error).toBeNull();
  });

  it('R7 REPEATED FAILURE REMAINS RETRYABLE: fail, fail, succeed on the same event', async () => {
    const { shopId, unique } = await createShop('r7');
    const eventId = `gh1224-r7-${unique}`;

    const outcomes = ['GH1224_TRANSIENT_FAILURE_ATTEMPT_1', 'GH1224_TRANSIENT_FAILURE_ATTEMPT_2', null];
    installHandler(async () => {
      const outcome = outcomes[handlerCalls - 1];
      if (outcome) throw new Error(outcome);
    });

    // Attempt 1 — fails.
    await expect(WebhookRouter.dispatch(envelopeFor(shopId, eventId))).rejects.toThrow(
      'GH1224_TRANSIENT_FAILURE_ATTEMPT_1',
    );
    expect(handlerCalls).toBe(1);
    expect((await ledgerRows(shopId, TEST_INTEGRATION, eventId))[0].processing_status).toBe('failed');

    // Attempt 2 — handler must run again and fail again.
    const attempt2 = await settle(WebhookRouter.dispatch(envelopeFor(shopId, eventId)));
    expect(handlerCalls).toBe(2);
    expect(attempt2).toEqual({ ok: false, message: 'GH1224_TRANSIENT_FAILURE_ATTEMPT_2' });
    let rows = await ledgerRows(shopId, TEST_INTEGRATION, eventId);
    expect(rows).toHaveLength(1);
    expect(rows[0].processing_status).toBe('failed');
    expect(rows[0].processing_error).toContain('GH1224_TRANSIENT_FAILURE_ATTEMPT_2');

    // Attempt 3 — handler succeeds.
    await expect(WebhookRouter.dispatch(envelopeFor(shopId, eventId))).resolves.toBeUndefined();
    expect(handlerCalls).toBe(3);
    rows = await ledgerRows(shopId, TEST_INTEGRATION, eventId);
    expect(rows).toHaveLength(1);
    expect(rows[0].processing_status).toBe('processed');
  });

  it('R8 CONCURRENT FAILED REDELIVERY HAS ONE OWNER: a waiter must not reclaim after the owner fails; a later delivery may', async () => {
    const { shopId, unique } = await createShop('r8');
    const eventId = `gh1224-r8-${unique}`;
    await seedLedgerRow(shopId, eventId, 'failed', 'GH1224_SEEDED_PRIOR_FAILURE');

    const ownerEntered = deferred<number>();
    const releaseOwner = deferred<void>();
    let phase: 'wave' | 'later' = 'wave';

    installHandler(async (_envelope, trx) => {
      if (phase === 'later') return; // redelivery C succeeds
      if (handlerCalls === 1) {
        // Owner A: report its backend pid, block until released, then FAIL.
        const pidResult = await trx.raw('SELECT pg_backend_pid() AS pid');
        ownerEntered.resolve(Number(pidResult.rows[0].pid));
        await releaseOwner.promise;
        throw new Error('GH1224_CONCURRENT_OWNER_FAILURE');
      }
      // Any second invocation inside the concurrent wave is a second owner.
      // It succeeds so that the violation is visible as a processed ledger.
    });

    let aPromise: Promise<void> | null = null;
    let bPromise: Promise<void> | null = null;
    try {
      // 1–3. Start A; it must claim the retry and enter (and block in) the handler.
      aPromise = WebhookRouter.dispatch(envelopeFor(shopId, eventId));
      const aSettledEarly = settle(aPromise).then((outcome) => ({ kind: 'A_SETTLED' as const, outcome }));
      const first = await withTimeout(
        Promise.race([
          ownerEntered.promise.then((pid) => ({ kind: 'ENTERED' as const, pid })),
          aSettledEarly,
        ]),
        10000,
        'redelivery A did not enter the handler',
      );
      if (first.kind !== 'ENTERED') {
        throw new Error(
          `GH1224_R8_A_DID_NOT_CLAIM_FAILED_EVENT: redelivery A settled without invoking the handler ` +
            `(handlerCalls=${handlerCalls}, outcome=${JSON.stringify(first.outcome)})`,
        );
      }
      const ownerPid = first.pid;
      expect(handlerCalls).toBe(1);

      // 4–5. Start B while A is still in flight and prove B is a concurrent
      // dispatch: it is either blocked by A's session or has already settled
      // without running the handler — both observed BEFORE A is released.
      bPromise = WebhookRouter.dispatch(envelopeFor(shopId, eventId));
      let bSettled = false;
      const bTracked = settle(bPromise).then((outcome) => {
        bSettled = true;
        return outcome;
      });

      const overlapDeadline = Date.now() + 10000;
      let bOverlap: 'BLOCKED_BY_OWNER' | 'SETTLED_WHILE_OWNER_IN_FLIGHT' | null = null;
      while (!bOverlap) {
        if (bSettled) {
          bOverlap = 'SETTLED_WHILE_OWNER_IN_FLIGHT';
          break;
        }
        const blocked = await systemQuery(
          db.raw(
            `SELECT a.pid FROM pg_stat_activity a
              WHERE a.pid <> ? AND ? = ANY(pg_blocking_pids(a.pid))
              LIMIT 1`,
            [ownerPid, ownerPid],
          ),
        );
        if (blocked.rows.length > 0) {
          bOverlap = 'BLOCKED_BY_OWNER';
          break;
        }
        if (Date.now() > overlapDeadline) {
          throw new Error('GH1224_TIMEOUT: redelivery B neither blocked on owner A nor settled (10000ms)');
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      // While A is still in flight, B must not have run the handler.
      expect(handlerCalls).toBe(1);

      // 6–7. Release A so that it FAILS, then await both.
      releaseOwner.resolve();
      const [aOutcome] = await withTimeout(
        Promise.all([settle(aPromise), bTracked]),
        20000,
        'concurrent redeliveries A/B did not settle after owner release',
      );

      expect(aOutcome).toEqual({ ok: false, message: 'GH1224_CONCURRENT_OWNER_FAILURE' });
      // Exactly one owner across the A+B wave, even though A failed.
      expect(handlerCalls).toBe(1);
      let rows = await ledgerRows(shopId, TEST_INTEGRATION, eventId);
      expect(rows).toHaveLength(1);
      expect(rows[0].processing_status).toBe('failed');
      expect(rows[0].processing_error).toContain('GH1224_CONCURRENT_OWNER_FAILURE');

      // Later redelivery C, after the wave settled, may reclaim and succeed.
      phase = 'later';
      await expect(WebhookRouter.dispatch(envelopeFor(shopId, eventId))).resolves.toBeUndefined();
      expect(handlerCalls).toBe(2);
      rows = await ledgerRows(shopId, TEST_INTEGRATION, eventId);
      expect(rows).toHaveLength(1);
      expect(rows[0].processing_status).toBe('processed');
      expect(bOverlap).not.toBeNull();
    } finally {
      // Never leave a parked transaction behind on failure paths.
      releaseOwner.resolve();
      await Promise.allSettled([aPromise, bPromise].filter(Boolean) as Promise<void>[]);
    }
  });
});

describe('GH-1224 — real Shopify HTTP redelivery (POST /api/v1/shopify/webhooks)', () => {
  const app = createApp();
  const savedSecrets: Record<string, string | undefined> = {};
  const WEBHOOK_SECRET = 'gh1224-test-webhook-secret';
  const API_SECRET = 'gh1224-test-api-secret';

  beforeAll(() => {
    savedSecrets.SHOPIFY_WEBHOOK_SECRET = process.env.SHOPIFY_WEBHOOK_SECRET;
    savedSecrets.SHOPIFY_API_SECRET = process.env.SHOPIFY_API_SECRET;
    process.env.SHOPIFY_WEBHOOK_SECRET = WEBHOOK_SECRET;
    process.env.SHOPIFY_API_SECRET = API_SECRET;
  });

  afterAll(() => {
    for (const [key, value] of Object.entries(savedSecrets)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('R9 HTTP 500 → same-id retry → 200 reruns the handler once, then stays terminal', async () => {
    const { shopId, unique } = await createShop('r9');
    const shopDomain = `gh1224-r9-${unique}.myshopify.com`;
    await withTenant(shopId, (trx) =>
      trx('shopify_app_installations').insert({
        shop_id: shopId,
        shop_domain: shopDomain,
        scopes: 'read_products',
      }),
    );

    // Overwrite the production (shopify, products/update) registration that
    // createApp() loaded with the bounded test handler.
    let calls = 0;
    WebhookRouter.register({
      integration: 'shopify',
      eventType: 'products/update',
      handle: async () => {
        calls += 1;
        if (calls === 1) throw new Error('GH1224_SHOPIFY_TRANSIENT_FAILURE');
        // calls === 2 succeeds; calls === 3 would be an unsafe extra execution.
      },
    });

    const webhookId = `gh1224-http-${unique}`;
    const rawBody = JSON.stringify({
      id: 1224000 + crypto.randomInt(1, 999),
      title: 'GH-1224 redelivery probe',
      updated_at: '2026-10-07T00:00:00Z',
    });
    const hmac = crypto.createHmac('sha256', API_SECRET).update(Buffer.from(rawBody, 'utf8')).digest('base64');

    const deliver = () =>
      request(app)
        .post('/api/v1/shopify/webhooks')
        .set('Content-Type', 'application/json')
        .set('X-Shopify-Topic', 'products/update')
        .set('X-Shopify-Shop-Domain', shopDomain)
        .set('X-Shopify-Webhook-Id', webhookId)
        .set('X-Shopify-Hmac-Sha256', hmac)
        .send(rawBody);

    // Request 1 — handler fails → 500, ledger failed.
    const res1 = await deliver();
    expect(res1.status).toBe(500);
    expect(calls).toBe(1);
    let rows = await ledgerRows(shopId, 'shopify', webhookId);
    expect(rows).toHaveLength(1);
    expect(rows[0].shop_id).toBe(shopId);
    expect(rows[0].processing_status).toBe('failed');

    // Request 2 — same id, same signed body: must actually recover.
    const res2 = await deliver();
    const afterRequest2 = { status: res2.status, calls, rows: await ledgerRows(shopId, 'shopify', webhookId) };
    expect(afterRequest2.status).toBe(200);
    expect(afterRequest2.calls).toBe(2);
    expect(afterRequest2.rows).toHaveLength(1);
    expect(afterRequest2.rows[0].processing_status).toBe('processed');

    // Request 3 — processed is terminal.
    const res3 = await deliver();
    expect(res3.status).toBe(200);
    expect(calls).toBe(2);
    rows = await ledgerRows(shopId, 'shopify', webhookId);
    expect(rows).toHaveLength(1);
    expect(rows[0].processing_status).toBe('processed');
  });
});

/**
 * SF-L2-SHOPIFY-WEBHOOK-RELIABILITY-001 (GH-1225) — ledger identity and every status
 * mutation are scoped to (shop, integration, external event id). GH-1224 R1–R9 above
 * remain the idempotency / concurrency / failed-event recovery guards.
 */
describe('GH-1225 — ledger identity scoped to shop, integration and event id', () => {
  const OTHER_INTEGRATION = 'gh1225-other';

  async function seedRow(shopId: number, integration: string, eventId: string,
    status: 'received' | 'processed' | 'ignored' | 'failed', processingError: string | null = null) {
    await withTenant(shopId, (trx) => trx('integration_webhook_events').insert({
      shop_id: shopId, integration, external_event_id: eventId, event_type: TEST_EVENT_TYPE,
      payload: { gh1225: true, eventId }, idempotency_key: `${integration}:${eventId}`,
      processing_status: status, verified: true, processing_error: processingError,
    }));
  }

  it('WR-07: the same event id delivered for two shops is admitted and processed for each shop', async () => {
    const a = await createShop('wr07-a');
    const b = await createShop('wr07-b');
    const eventId = `gh1225-cross-shop-${a.unique}`;
    installHandler(async () => {});

    await WebhookRouter.dispatch(envelopeFor(a.shopId, eventId));
    await WebhookRouter.dispatch(envelopeFor(b.shopId, eventId));

    expect(handlerCalls).toBe(2);
    expect(await ledgerRows(a.shopId, TEST_INTEGRATION, eventId)).toEqual([
      expect.objectContaining({ shop_id: a.shopId, processing_status: 'processed' })]);
    expect(await ledgerRows(b.shopId, TEST_INTEGRATION, eventId)).toEqual([
      expect.objectContaining({ shop_id: b.shopId, processing_status: 'processed' })]);
  });

  it('WR-07/WR-08: concurrent first deliveries of one event id for two shops each get exactly one owner', async () => {
    const a = await createShop('wr08-a');
    const b = await createShop('wr08-b');
    const eventId = `gh1225-concurrent-${a.unique}`;
    installHandler(async () => {});

    const results = await Promise.all([
      settle(WebhookRouter.dispatch(envelopeFor(a.shopId, eventId))),
      settle(WebhookRouter.dispatch(envelopeFor(b.shopId, eventId))),
    ]);

    expect(results.every(r => r.ok)).toBe(true);
    expect(handlerCalls).toBe(2);
    for (const shop of [a, b]) {
      expect(await ledgerRows(shop.shopId, TEST_INTEGRATION, eventId)).toEqual([
        expect.objectContaining({ shop_id: shop.shopId, processing_status: 'processed' })]);
    }
  });

  it('WR-07: marking an event processed never touches another integration\'s row with the same event id', async () => {
    const { shopId, unique } = await createShop('wr07-int-ok');
    const eventId = `gh1225-cross-integration-ok-${unique}`;
    await seedRow(shopId, OTHER_INTEGRATION, eventId, 'failed', 'other integration failure');
    installHandler(async () => {});

    await WebhookRouter.dispatch(envelopeFor(shopId, eventId));

    expect(await ledgerRows(shopId, TEST_INTEGRATION, eventId)).toEqual([
      expect.objectContaining({ processing_status: 'processed' })]);
    expect(await ledgerRows(shopId, OTHER_INTEGRATION, eventId)).toEqual([
      expect.objectContaining({ shop_id: shopId, processing_status: 'failed', processing_error: 'other integration failure' })]);
  });

  it('WR-07: marking an event failed never touches another integration\'s row with the same event id', async () => {
    const { shopId, unique } = await createShop('wr07-int-fail');
    const eventId = `gh1225-cross-integration-fail-${unique}`;
    await seedRow(shopId, OTHER_INTEGRATION, eventId, 'processed');
    installHandler(async () => { throw new Error('gh1225 handler failure'); });

    await settle(WebhookRouter.dispatch(envelopeFor(shopId, eventId)));

    expect(await ledgerRows(shopId, TEST_INTEGRATION, eventId)).toEqual([
      expect.objectContaining({ processing_status: 'failed' })]);
    expect(await ledgerRows(shopId, OTHER_INTEGRATION, eventId)).toEqual([
      expect.objectContaining({ shop_id: shopId, processing_status: 'processed', processing_error: null })]);
  });

  it('WR-07: status mutations take the full (shop, integration, event id) scope and never rewrite shop_id', async () => {
    const { shopId, unique } = await createShop('wr07-api');
    const eventId = `gh1225-api-${unique}`;
    await seedRow(shopId, TEST_INTEGRATION, eventId, 'received');
    await seedRow(shopId, OTHER_INTEGRATION, eventId, 'received');

    await withTenant(shopId, async (trx) => {
      await (WebhookLedgerService.markProcessed as any)(
        { shopId, integration: TEST_INTEGRATION, externalEventId: eventId }, trx);
      await (WebhookLedgerService.markFailed as any)(
        { shopId, integration: OTHER_INTEGRATION, externalEventId: eventId }, 'scoped failure', trx);
    });

    expect(await ledgerRows(shopId, TEST_INTEGRATION, eventId)).toEqual([
      expect.objectContaining({ shop_id: shopId, processing_status: 'processed' })]);
    expect(await ledgerRows(shopId, OTHER_INTEGRATION, eventId)).toEqual([
      expect.objectContaining({ shop_id: shopId, processing_status: 'failed', processing_error: 'scoped failure' })]);
  });

  it('WR-09: a pre-deploy (event-id-only conflict) insert never silently drops another shop\'s event', async () => {
    const a = await createShop('wr09-a');
    const b = await createShop('wr09-b');
    const eventId = `gh1225-rolling-${a.unique}`;
    await seedRow(a.shopId, TEST_INTEGRATION, eventId, 'processed');

    const legacyInsert = withTenant(b.shopId, (trx) => trx('integration_webhook_events')
      .insert({ shop_id: b.shopId, integration: TEST_INTEGRATION, external_event_id: eventId,
        event_type: TEST_EVENT_TYPE, payload: { gh1225: true }, idempotency_key: `${TEST_INTEGRATION}:${eventId}`,
        processing_status: 'received', verified: true })
      .onConflict(['integration', 'external_event_id']).ignore().returning(['id']));
    const outcome = await settle(legacyInsert.then(rows => {
      if (!rows || rows.length === 0) throw new Error('SILENTLY_DROPPED');
    }));

    // Either the old shape records shop B's event, or it fails loudly (retryable 500);
    // silently treating it as a duplicate of shop A's event is never acceptable.
    expect(outcome.ok ? 'recorded' : outcome.message).not.toBe('SILENTLY_DROPPED');
    expect(await ledgerRows(a.shopId, TEST_INTEGRATION, eventId)).toEqual([
      expect.objectContaining({ shop_id: a.shopId, processing_status: 'processed' })]);
  });
});

/**
 * SF-L2-SHOPIFY-WEBHOOK-RELIABILITY-001 (WR-D02): controlled webhook-registration
 * recovery on a dedicated per-shop state table (RLS, privacy fence) driven by the
 * existing dispatcher loop. It covers one open job per shop, atomic lease-token
 * claims, the bounded total budget consumed at claim (expired leases included),
 * exponential backoff with a throttle floor, an immediate stop on permanent failure
 * or disconnection, and no silent budget reset by the recurring sync trigger.
 * Provider calls are injected; the SQL functions and rows are real.
 */
describe('WR-D02: bounded, deduplicated webhook-registration recovery', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const recovery = require('api-src/services/shopify/shopifyWebhookRegistrationRecovery.service');
  type Outcome = 'complete' | 'retryable' | 'throttled' | 'permanent' | 'disconnected' | 'hang';
  const behaviour = new Map<number, Outcome>();
  let registerCalls = 0;
  let releaseHang: (() => void) | undefined;

  const deps = {
    resolveCredential: async ({ shopId }: { shopId: number }) => (behaviour.get(shopId) === 'disconnected'
      ? { kind: 'REAUTH_REQUIRED' }
      : { kind: 'READY', shopDomain: `wrd02-${shopId}.myshopify.com`, accessToken: 'synthetic' }) as any,
    register: async (shopDomain: string) => {
      registerCalls += 1;
      const outcome = behaviour.get(Number(/wrd02-(\d+)/.exec(shopDomain)?.[1])) ?? 'complete';
      if (outcome === 'hang') await new Promise<void>((resolve) => { releaseHang = resolve; });
      if (outcome === 'complete' || outcome === 'hang') return { complete: true, failures: [], created: [], updated: [], deleted: [] };
      return { complete: false, created: [], updated: [], deleted: [], failures: [{
        topic: 'ORDERS_CREATE', operation: 'create', retryable: outcome !== 'permanent',
        throttled: outcome === 'throttled', reason: outcome.toUpperCase() }] };
    },
  };

  const state = async (shopId: number) => withTenant(shopId, (trx) =>
    trx('shopify_webhook_registration_recoveries').where({ shop_id: shopId }).first());
  const request = async (shopId: number, trigger: string, reason: string | null = null) =>
    (await systemQuery(db.raw('SELECT public.request_shopify_webhook_registration_recovery(?, ?, ?) AS r',
      [shopId, trigger, reason]))).rows[0].r as string;

  // Time travel only: the app role has SELECT only on the recovery table, so the
  // disposable migration role (same guard as gh1101-manual-recovery) moves the clocks.
  let admin: Knex | undefined;
  beforeAll(() => {
    const database = String(process.env.PGDATABASE || '');
    if (process.env.SYNCHROFLOW_DISPOSABLE_TEST_DB !== '1' || !/^synchroflow_test_[A-Za-z0-9_]+$/.test(database)
      || !process.env.PGMIGRATION_USER || process.env.PGMIGRATION_USER === 'sf_app') {
      throw new Error('WRD02_REFUSING_UNSAFE_DB');
    }
    admin = knexFactory({ client: 'pg', pool: { min: 0, max: 1 }, connection: {
      host: process.env.PGHOST, port: Number(process.env.PGPORT), database,
      user: process.env.PGMIGRATION_USER, password: String(process.env.PGMIGRATION_PASSWORD || '') } });
  });
  afterAll(async () => { await admin?.destroy(); });
  const age = async (shopId: number, seconds: number) => {
    const updated = await admin!.raw(`UPDATE public.shopify_webhook_registration_recoveries
      SET next_attempt_at = next_attempt_at - make_interval(secs => ?),
          lease_until = lease_until - make_interval(secs => ?) WHERE shop_id = ?`, [seconds, seconds, shopId]);
    expect(updated.rowCount).toBe(1);
  };
  /** Dispatch until this shop's job is claimed (stray jobs of other shops resolve) or nothing is claimable. */
  async function dispatchFor(shopId: number) {
    for (let i = 0; i < 25; i++) {
      const r = await recovery.dispatchShopifyWebhookRegistrationRecoveryOnce(deps);
      if (r.kind === 'IDLE' || r.shopId === shopId) return r;
    }
    throw new Error('WRD02_DISPATCH_DID_NOT_REACH_SHOP');
  }
  let spies: jest.SpyInstance[] = [];
  beforeEach(() => {
    spies = (['info', 'warn', 'error'] as const).map(m => jest.spyOn(console, m).mockImplementation(() => {}));
    registerCalls = 0;
  });
  afterEach(() => spies.forEach(s => s.mockRestore()));

  it('deduplicates: one row and one open recovery per shop', async () => {
    const { shopId } = await createShop('wrd02-dedupe');
    behaviour.set(shopId, 'complete');
    expect(await request(shopId, 'sync')).toBe('ENQUEUED');
    expect(await request(shopId, 'oauth')).toBe('ALREADY_OPEN');
    expect(await request(shopId, 'operator')).toBe('ALREADY_OPEN');
    expect(await state(shopId)).toMatchObject({ status: 'OPEN', attempt_count: 0, trigger: 'sync' });
    expect(await dispatchFor(shopId)).toMatchObject({ kind: 'RESOLVED', shopId, attempt: 1 });
    expect(await state(shopId)).toMatchObject({ status: 'RESOLVED', last_error: null, lease_token: null });
    expect(registerCalls).toBe(1);
  });

  it('is bounded: retryable failures back off and stop as UNRESOLVED after 8 attempts; sync cannot reset it', async () => {
    const { shopId } = await createShop('wrd02-budget');
    behaviour.set(shopId, 'retryable');
    expect(await request(shopId, 'sync')).toBe('ENQUEUED');
    const outcomes: string[] = [];
    for (let attempt = 1; attempt <= 8; attempt++) {
      outcomes.push((await dispatchFor(shopId)).kind);
      if (attempt < 8) expect((await dispatchFor(shopId)).kind).toBe('IDLE'); // backoff
      await age(shopId, 3601);
    }
    expect(outcomes).toEqual([...Array(7).fill('RETRY_SCHEDULED'), 'UNRESOLVED']);
    expect(registerCalls).toBe(8);
    const s = await state(shopId);
    expect(s).toMatchObject({ status: 'UNRESOLVED', attempt_count: 8, lease_token: null });
    expect(s.last_error).toMatch(/^UNRESOLVED:RETRY_BUDGET_EXHAUSTED:/);
    expect((await dispatchFor(shopId)).kind).toBe('IDLE');
    expect(await request(shopId, 'sync')).toBe('HELD_UNRESOLVED');
    expect(await state(shopId)).toMatchObject({ status: 'UNRESOLVED', attempt_count: 8 });
    // An explicit merchant/operator action may open one new, bounded attempt cycle.
    expect(await request(shopId, 'operator')).toBe('ENQUEUED');
    behaviour.set(shopId, 'complete');
    expect(await dispatchFor(shopId)).toMatchObject({ kind: 'RESOLVED', attempt: 1 });
  });

  it('expired leases consume budget: abandoned claims cannot produce unlimited attempts', async () => {
    const { shopId } = await createShop('wrd02-lease-budget');
    await request(shopId, 'sync');
    // Simulate 8 workers that claim and die without reporting.
    for (let i = 1; i <= 8; i++) {
      const claimed = (await systemQuery(db.raw('SELECT * FROM public.claim_shopify_webhook_registration_recovery()'))).rows;
      expect(claimed.filter((r: any) => r.shop_id === shopId)).toEqual([
        expect.objectContaining({ outcome: 'CLAIMED', attempt_count: i })]);
      await age(shopId, 301);
    }
    expect(await state(shopId)).toMatchObject({ status: 'OPEN', attempt_count: 8 });
    const r = await dispatchFor(shopId);
    expect(r).toMatchObject({ kind: 'UNRESOLVED', shopId, attempt: 8 });
    expect(registerCalls).toBe(0);
    const s = await state(shopId);
    expect(s).toMatchObject({ status: 'UNRESOLVED', attempt_count: 8, lease_token: null });
    expect(s.last_error).toMatch(/^UNRESOLVED:RETRY_BUDGET_EXHAUSTED:LEASE_EXPIRED:/);
    expect(await request(shopId, 'sync')).toBe('HELD_UNRESOLVED');
  });

  it('single owner: concurrent claims get one lease, and a stale owner cannot record after re-claim', async () => {
    const { shopId } = await createShop('wrd02-owner');
    await request(shopId, 'sync');
    const claim = () => systemQuery(db.raw('SELECT * FROM public.claim_shopify_webhook_registration_recovery()'))
      .then((x: any) => x.rows.filter((r: any) => r.shop_id === shopId));
    const parallel = (await Promise.all([claim(), claim(), claim()])).flat();
    expect(parallel).toHaveLength(1);
    const stale = parallel[0].lease_token;
    expect(await claim()).toEqual([]); // live lease: no second owner
    await age(shopId, 301); // lease expires
    const [fresh] = await claim();
    expect(fresh).toMatchObject({ outcome: 'CLAIMED', attempt_count: 2 });
    const rec = (token: string) => systemQuery(db.raw(
      'SELECT public.record_shopify_webhook_registration_recovery_failure(?, ?::uuid, ?, true, false) AS o',
      [shopId, token, 'X'])).then((x: any) => x.rows[0].o);
    const resolve = (token: string) => systemQuery(db.raw(
      'SELECT public.resolve_shopify_webhook_registration_recovery(?, ?::uuid) AS ok', [shopId, token]))
      .then((x: any) => x.rows[0].ok);
    expect(await rec(stale)).toBe('LEASE_LOST');
    expect(await resolve(stale)).toBe(false);
    expect(await state(shopId)).toMatchObject({ status: 'OPEN', attempt_count: 2, lease_token: fresh.lease_token });
    expect(await resolve(fresh.lease_token)).toBe(true);
    expect(await state(shopId)).toMatchObject({ status: 'RESOLVED', lease_token: null });
  });

  it('a slow in-flight owner blocks other workers until it reports', async () => {
    const { shopId } = await createShop('wrd02-inflight');
    behaviour.set(shopId, 'hang');
    await request(shopId, 'sync');
    const first = recovery.dispatchShopifyWebhookRegistrationRecoveryOnce(deps);
    for (let i = 0; i < 50 && !releaseHang; i++) await new Promise(r => setTimeout(r, 10));
    expect(releaseHang).toBeDefined();
    expect((await dispatchFor(shopId)).kind).toBe('IDLE');
    releaseHang!();
    expect(await first).toMatchObject({ kind: 'RESOLVED', shopId });
    expect(registerCalls).toBe(1);
  });

  it('honours provider throttling with a 300s floor over the exponential backoff', async () => {
    const { shopId } = await createShop('wrd02-throttle');
    behaviour.set(shopId, 'throttled');
    await request(shopId, 'sync');
    expect((await dispatchFor(shopId)).kind).toBe('RETRY_SCHEDULED');
    expect((await state(shopId)).last_error).toMatch(/^THROTTLED:/);
    await age(shopId, 130); // past the 120s exponential step, inside the throttle floor
    expect((await dispatchFor(shopId)).kind).toBe('IDLE');
    await age(shopId, 180);
    behaviour.set(shopId, 'complete');
    expect((await dispatchFor(shopId)).kind).toBe('RESOLVED');
  });

  it.each([
    ['permanent', /^UNRESOLVED:PERMANENT:create:ORDERS_CREATE:PERMANENT/],
    ['disconnected', /^UNRESOLVED:PERMANENT:DISCONNECTED:REAUTH_REQUIRED/],
  ] as const)('stops immediately on a %s failure and escalates', async (kind, pattern) => {
    const { shopId } = await createShop(`wrd02-${kind}`);
    behaviour.set(shopId, kind);
    await request(shopId, 'sync');
    expect((await dispatchFor(shopId)).kind).toBe('UNRESOLVED');
    const s = await state(shopId);
    expect(s).toMatchObject({ status: 'UNRESOLVED', attempt_count: 1 });
    expect(s.last_error).toMatch(pattern);
    expect(registerCalls).toBe(kind === 'disconnected' ? 0 : 1);
    expect((console.error as jest.Mock).mock.calls.some(c => c[0] === '[SHOPIFY_WEBHOOK_REGISTRATION_UNRESOLVED]'
      && c[1]?.shopId === shopId
      && c[1]?.action === (kind === 'disconnected' ? 'MERCHANT_REAUTHORIZATION_REQUIRED' : 'OPERATOR_REVIEW_REQUIRED'))).toBe(true);
    expect(await request(shopId, 'sync')).toBe('HELD_UNRESOLVED');
  });

  it('records an unresolved outcome directly; a later complete registration closes it and re-admits sync', async () => {
    const { shopId } = await createShop('wrd02-close');
    expect(await request(shopId, 'oauth', 'PERMANENT:create:ORDERS_CREATE:rejected')).toBe('RECORDED_UNRESOLVED');
    expect(await state(shopId)).toMatchObject({ status: 'UNRESOLVED' });
    expect(await request(shopId, 'sync')).toBe('HELD_UNRESOLVED');
    await recovery.noteWebhookRegistrationSuccess(shopId);
    const s = await state(shopId);
    expect(s.status).toBe('RESOLVED');
    expect(s.last_error).toMatch(/^RESOLVED_AFTER_UNRESOLVED:/);
    expect(await request(shopId, 'sync')).toBe('ENQUEUED');
    behaviour.set(shopId, 'complete');
    expect((await dispatchFor(shopId)).kind).toBe('RESOLVED');
  });

  it('uses no domain-event outbox rows, is tenant-isolated, and is not writable by the app role', async () => {
    const a = await createShop('wrd02-iso-a');
    const b = await createShop('wrd02-iso-b');
    await request(a.shopId, 'sync');
    expect(await withTenant(a.shopId, (trx) => trx('domain_events')
      .where({ shop_id: a.shopId }).where('event_type', 'like', '%webhook_registration%'))).toEqual([]);
    expect(await withTenant(b.shopId, (trx) => trx('shopify_webhook_registration_recoveries')
      .where({ shop_id: a.shopId }))).toEqual([]);
    const write = await settle(withTenant(a.shopId, (trx) => trx('shopify_webhook_registration_recoveries')
      .where({ shop_id: a.shopId }).update({ attempt_count: 0 })));
    expect(write.ok).toBe(false);
    behaviour.set(a.shopId, 'complete');
    expect((await dispatchFor(a.shopId)).kind).toBe('RESOLVED');
  });
});

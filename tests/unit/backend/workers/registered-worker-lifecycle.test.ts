function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

const inactive = [
  'workers/product-ingestion.worker', 'workers/wms.batch.auto-release.worker',
  'workers/shopifyRecoveryInventorySync.worker', 'workers/shopifyProductReconciliation.worker',
  'workers/wms.pick-recovery.worker',
  'workers/projections/shopSnapshotJob.dispatcher', 'workers/stockProtectionReconciliation.worker',
  'workers/wms.idle.alert.worker', 'workers/reviewer-activity-refresh.worker',
  'workers/trial-expiry.worker', 'workers/shopifyUninstallGrace.worker',
  'workers/shopifyUninstallVerification.worker',
  'workers/shopifyBillingReconciliation.worker', 'workers/margin-snapshot-integrity.worker',
  'workers/carrier-stall-detection.worker', 'workers/carrier-tracking-reconciliation.worker',
  'workers/morning-brief.worker', 'workers/exchange-rate.worker',
  'workers/notification-delivery.worker',
  'services/notifications/notificationDeliveryTransport.service',
  'workers/reconciliation/reconciliation.consumer', 'execution/execution.registry',
  'execution/handlers/proceed_fulfillment.handler', 'execution/handlers/resolve_operational_block.handler',
  'execution/handlers/resolve_inventory_block.handler', 'execution/handlers/resolve_customer_block.handler',
  'workers/execution.worker', 'workers/execution.dispatcher.worker', 'workers/commands.consumer',
];

describe('registered worker lifecycle', () => {
  const startA = jest.fn();
  const startB = jest.fn();
  const stopA = jest.fn();
  const stopB = jest.fn();
  const startShopify = jest.fn();
  const stopShopify = jest.fn();
  const startGeneric = jest.fn();
  const startRecovery = jest.fn();
  const stopRecovery = jest.fn();
  const startBilling = jest.fn();
  const stopBilling = jest.fn();
  const originalWorkerRuntime = process.env.WORKER_RUNTIME;
  beforeEach(() => {
    jest.resetModules();
    jest.resetAllMocks();
    delete process.env.WORKER_RUNTIME;
    jest.doMock('api-src/workers/domain-event-outbox.dispatcher', () => ({
      startShopifySyncIntentDispatcher: startShopify,
      stopShopifySyncIntentDispatcher: stopShopify,
      startDomainEventOutboxDispatcher: startGeneric,
      startShopifyWebhookRecoveryDispatcher: startRecovery,
      stopShopifyWebhookRecoveryDispatcher: stopRecovery,
      startBillingOverageDispatcher: startBilling,
      stopBillingOverageDispatcher: stopBilling,
    }));
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const module of inactive) jest.doMock(`api-src/${module}`, () => ({}));
    // Bootstrap ownership tests must not start real recovery loops or DB pools.
    jest.doMock('api-src/workers/shopifyPrivacyRecovery.worker', () => ({
      startShopifyPrivacyRecoveryWorker: jest.fn(),
      stopShopifyPrivacyRecoveryWorker: jest.fn(),
    }));
    jest.doMock('api-src/workers/shopifyOrderUpdateRecovery.worker', () => ({
      startShopifyOrderUpdateRecoveryWorker: jest.fn(),
      stopShopifyOrderUpdateRecoveryWorker: jest.fn(),
    }));
    jest.doMock('api-src/workers/shopify-writeback-recovery.worker', () => ({
      startShopifyWritebackRecoveryWorker: jest.fn(),
      stopShopifyWritebackRecoveryWorker: jest.fn(),
    }));
    jest.doMock('api-src/workers/shopifyRecountCorrectionSync.worker', () => ({}));
    jest.doMock('api-src/worker', () => ({ startWorker: startA, stopWorker: stopA }));
    jest.doMock('api-src/sync.worker', () => ({ startSyncWorker: startB, stopSyncWorker: stopB }));
  });
  afterEach(() => {
    if (originalWorkerRuntime === undefined) delete process.env.WORKER_RUNTIME;
    else process.env.WORKER_RUNTIME = originalWorkerRuntime;
    jest.restoreAllMocks();
  });

  it.each([
    ['development', 'true', undefined, false],
    ['development', 'true', 'true', false],
    ['development', undefined, undefined, true],
    ['development', 'false', undefined, true],
    ['production', 'true', undefined, true],
    ['test', 'true', undefined, true],
    [undefined, 'true', undefined, true],
  ])('billing startup respects development-only opt-out: %s/%s/%s', async (nodeEnv, optOut, runtime, expected) => {
    const saved = { NODE_ENV: process.env.NODE_ENV, LOCAL_DISABLE_BILLING_RECONCILIATION: process.env.LOCAL_DISABLE_BILLING_RECONCILIATION, WORKER_RUNTIME: process.env.WORKER_RUNTIME };
    const startBilling = jest.fn();
    const stopBilling = jest.fn();
    try {
      for (const [key, value] of Object.entries({NODE_ENV: nodeEnv, LOCAL_DISABLE_BILLING_RECONCILIATION: optOut, WORKER_RUNTIME: runtime})) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      jest.doMock('api-src/workers/shopifyBillingReconciliation.worker', () => ({ startShopifyBillingReconciliationWorker: startBilling, stopShopifyBillingReconciliationWorker: stopBilling }));
      const workers = await import('api-src/bootstrap/workers');
      await workers.startWorkers();
      await workers.stopWorkers();
      expect(startBilling).toHaveBeenCalledTimes(expected ? 1 : 0);
      expect(stopBilling).toHaveBeenCalledTimes(expected ? 1 : 0);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  it.each([undefined, 'false', 'TRUE', 'true'])('recount dispatch registration is owned regardless of retired flag (%s)', async (value) => {
    const saved = process.env.SHOPIFY_RECOUNT_CORRECTION_SYNC_ENABLED;
    const start = jest.fn(); const stop = jest.fn();
    try {
      if (value === undefined) delete process.env.SHOPIFY_RECOUNT_CORRECTION_SYNC_ENABLED;
      else process.env.SHOPIFY_RECOUNT_CORRECTION_SYNC_ENABLED = value;
      jest.doMock('api-src/workers/shopifyRecountCorrectionSync.worker', () => ({
        startShopifyRecountCorrectionSyncWorker: start, stopShopifyRecountCorrectionSyncWorker: stop,
      }));
      const workers = await import('api-src/bootstrap/workers');
      await workers.startWorkers(); await workers.stopWorkers();
      expect(start).toHaveBeenCalledTimes(1);
      expect(stop).toHaveBeenCalledTimes(1);
    } finally {
      if (saved === undefined) delete process.env.SHOPIFY_RECOUNT_CORRECTION_SYNC_ENABLED;
      else process.env.SHOPIFY_RECOUNT_CORRECTION_SYNC_ENABLED = saved;
    }
  });

  it('owns exactly one Shopify-only app loop and waits for its drain', async () => {
    const workers = await import('api-src/bootstrap/workers');
    await Promise.all([workers.startWorkers(), workers.startWorkers()]);
    expect(startShopify).toHaveBeenCalledTimes(1);
    expect(startGeneric).not.toHaveBeenCalled();
    const gate = deferred();
    stopShopify.mockReturnValue(gate.promise);
    let drained = false;
    const stopping = workers.stopWorkers().then(() => { drained = true; });
    await Promise.resolve();
    await Promise.resolve();
    expect(stopShopify).toHaveBeenCalledTimes(1);
    expect(drained).toBe(false);
    gate.resolve();
    await stopping;
    expect(drained).toBe(true);
  });

  it('leaves Shopify dispatch to worker-entry when WORKER_RUNTIME=true', async () => {
    process.env.WORKER_RUNTIME = 'true';
    const workers = await import('api-src/bootstrap/workers');
    await workers.startWorkers();
    await workers.stopWorkers();
    expect(startShopify).not.toHaveBeenCalled();
    expect(stopShopify).not.toHaveBeenCalled();
    expect(startGeneric).not.toHaveBeenCalled();
  });

  it('webhook recovery: the HTTP runtime starts its loop once and waits for its drain', async () => {
    const workers = await import('api-src/bootstrap/workers');
    await Promise.all([workers.startWorkers(), workers.startWorkers()]);
    expect(startRecovery).toHaveBeenCalledTimes(1);
    const gate = deferred();
    stopRecovery.mockReturnValue(gate.promise);
    let drained = false;
    const stopping = workers.stopWorkers().then(() => { drained = true; });
    await Promise.resolve();
    await Promise.resolve();
    expect(stopRecovery).toHaveBeenCalledTimes(1);
    expect(drained).toBe(false);
    gate.resolve();
    await stopping;
    expect(drained).toBe(true);
  });

  it('webhook recovery: the HTTP bootstrap does not start it when WORKER_RUNTIME=true', async () => {
    process.env.WORKER_RUNTIME = 'true';
    const workers = await import('api-src/bootstrap/workers');
    await workers.startWorkers();
    await workers.stopWorkers();
    expect(startRecovery).not.toHaveBeenCalled();
    expect(stopRecovery).not.toHaveBeenCalled();
  });

  it('D4 R1: the HTTP runtime starts one billing-only loop and waits for its drain', async () => {
    const workers = await import('api-src/bootstrap/workers');
    await Promise.all([workers.startWorkers(), workers.startWorkers()]);
    expect(startBilling).toHaveBeenCalledTimes(1);
    expect(startGeneric).not.toHaveBeenCalled();
    const gate = deferred();
    stopBilling.mockReturnValue(gate.promise);
    let drained = false;
    const stopping = workers.stopWorkers().then(() => { drained = true; });
    await Promise.resolve();
    await Promise.resolve();
    expect(stopBilling).toHaveBeenCalledTimes(1);
    expect(drained).toBe(false);
    gate.resolve();
    await stopping;
    expect(drained).toBe(true);
  });

  it('D4 R1 control: WORKER_RUNTIME=true adds no second billing loop', async () => {
    process.env.WORKER_RUNTIME = 'true';
    const workers = await import('api-src/bootstrap/workers');
    await workers.startWorkers();
    await workers.stopWorkers();
    expect(startBilling).not.toHaveBeenCalled();
    expect(startGeneric).not.toHaveBeenCalled();
  });

  it('concurrent stops share one operation and invoke each callback once', async () => {
    const workers = await import('api-src/bootstrap/workers');
    await workers.startWorkers();
    const gate = deferred();
    stopA.mockReturnValue(gate.promise);
    const a = workers.stopWorkers();
    const b = workers.stopWorkers();
    gate.resolve();
    await Promise.all([a, b]);
    expect(a).toBe(b);
    expect(stopA).toHaveBeenCalledTimes(1);
    expect(stopB).toHaveBeenCalledTimes(1);
  });
  it('requests B while A remains deferred', async () => {
    const workers = await import('api-src/bootstrap/workers');
    await workers.startWorkers();
    const gate = deferred();
    stopA.mockReturnValue(gate.promise);
    const stopped = workers.stopWorkers();
    await Promise.resolve();
    await Promise.resolve();
    const callsBeforeRelease = stopB.mock.calls.length;
    gate.resolve();
    await stopped;
    expect(callsBeforeRelease).toBe(1);
  });
  it('surfaces rejection after requesting other stops', async () => {
    const workers = await import('api-src/bootstrap/workers');
    await workers.startWorkers();
    stopA.mockRejectedValue(new Error('stop A failed'));
    await expect(workers.stopWorkers()).rejects.toThrow();
    expect(stopB).toHaveBeenCalledTimes(1);
  });
  it('stop before startup and repeated stop are safe', async () => {
    const workers = await import('api-src/bootstrap/workers');
    await workers.stopWorkers();
    await workers.stopWorkers();
    expect(stopA).not.toHaveBeenCalled();
    expect(stopB).not.toHaveBeenCalled();
  });
  it('stop while the first lazy import is pending prevents a late start', async () => {
    const workers = await import('api-src/bootstrap/workers');
    const starting = workers.startWorkers();
    await workers.stopWorkers();
    await starting;
    expect(startA).not.toHaveBeenCalled();
    expect(startB).not.toHaveBeenCalled();
  });
  it('owns a partially failed awaited start and already-started workers', async () => {
    const stopProduct = jest.fn();
    jest.doMock('api-src/workers/product-ingestion.worker', () => ({
      startProductIngestionWorker: jest.fn().mockRejectedValue(new Error('partially attached')),
      stopProductIngestionWorker: stopProduct,
    }));
    const workers = await import('api-src/bootstrap/workers');
    await workers.startWorkers();
    await workers.stopWorkers();
    expect(stopA).toHaveBeenCalledTimes(1);
    expect(stopB).toHaveBeenCalledTimes(1);
    expect(stopProduct).toHaveBeenCalledTimes(1);
  });
  it('composes notification delivery transport once and owns its awaited stop', async () => {
    const transport = jest.fn();
    const createTransport = jest.fn(() => transport);
    const startNotification = jest.fn();
    const stopNotification = jest.fn();

    jest.doMock(
      'api-src/workers/notification-delivery.worker',
      () => ({
        startNotificationDeliveryWorker: startNotification,
        stopNotificationDeliveryWorker: stopNotification,
      }),
    );

    jest.doMock(
      'api-src/services/notifications/notificationDeliveryTransport.service',
      () => ({
        createNotificationDeliveryTransport: createTransport,
      }),
    );

    const workers = await import('api-src/bootstrap/workers');

    await workers.startWorkers();

    expect(createTransport).toHaveBeenCalledTimes(1);
    expect(startNotification).toHaveBeenCalledTimes(1);
    expect(startNotification).toHaveBeenCalledWith(transport);

    const gate = deferred();
    stopNotification.mockReturnValue(gate.promise);

    let settled = false;
    const stopping = workers.stopWorkers().then(() => {
      settled = true;
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(stopNotification).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    gate.resolve();
    await stopping;

    expect(settled).toBe(true);
  });

  it('owns and drains the Shopify uninstall verification worker', async () => {
    const startVerification = jest.fn();
    const stopVerification = jest.fn();
    jest.doMock('api-src/workers/shopifyUninstallVerification.worker', () => ({
      startShopifyUninstallVerificationWorker: startVerification,
      stopShopifyUninstallVerificationWorker: stopVerification,
    }));
    const workers = await import('api-src/bootstrap/workers');
    await workers.startWorkers();
    expect(startVerification).toHaveBeenCalledTimes(1);
    const gate = deferred();
    stopVerification.mockReturnValue(gate.promise);
    let drained = false;
    const stopping = workers.stopWorkers().then(() => { drained = true; });
    await Promise.resolve();
    await Promise.resolve();
    expect(stopVerification).toHaveBeenCalledTimes(1);
    expect(drained).toBe(false);
    gate.resolve();
    await stopping;
    expect(drained).toBe(true);
  });

  it('waits for an owned finite start and blocks later starts during shutdown', async () => {
    const gate = deferred();
    const entered = deferred();
    const stopProduct = jest.fn();
    const lateStart = jest.fn();
    jest.doMock('api-src/workers/product-ingestion.worker', () => ({
      startProductIngestionWorker: () => { entered.resolve(); return gate.promise; },
      stopProductIngestionWorker: stopProduct,
    }));
    jest.doMock('api-src/workers/wms.batch.auto-release.worker', () => ({ startWmsBatchAutoReleaseWorker: lateStart }));
    const workers = await import('api-src/bootstrap/workers');
    const starting = workers.startWorkers();
    await entered.promise;
    let settled = false;
    const stopped = workers.stopWorkers().then(() => { settled = true; });
    await Promise.resolve();
    await Promise.resolve();
    const prematurelySettled = settled;
    gate.resolve();
    await Promise.all([starting, stopped]);
    expect(prematurelySettled).toBe(false);
    expect(stopProduct).toHaveBeenCalledTimes(1);
    expect(lateStart).not.toHaveBeenCalled();
  });

  it('owns and awaits the existing projection owner without duplicate supervisor startup', async () => {
    const projectionGate = deferred();
    const startProjection = jest.fn();
    jest.doMock('api-src/workers/projectionWorkerSupervisor', () => ({
      startProjectionWorkerSupervisor: startProjection,
    }));

    const realOwner = jest.requireActual('api-src/worker') as {
      startWorker: () => unknown;
      stopWorker?: () => Promise<void>;
    };
    expect(typeof realOwner.startWorker).toBe('function');
    expect(typeof realOwner.stopWorker).toBe('function');

    stopA.mockReturnValue(projectionGate.promise);

    const workers = await import('api-src/bootstrap/workers');
    await workers.startWorkers();

    expect(startA).toHaveBeenCalledTimes(1);
    expect(startProjection).not.toHaveBeenCalled();

    let settled = false;
    const stopping = workers.stopWorkers().then(() => { settled = true; });
    await Promise.resolve();
    await Promise.resolve();

    expect(stopA).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    projectionGate.resolve();
    await stopping;
    expect(settled).toBe(true);
  });

  it('starts sync and product consumers once and awaits both registered drains', async () => {
    const syncGate = deferred();
    const productGate = deferred();
    const startProduct = jest.fn();
    const stopProduct = jest.fn(() => productGate.promise);
    stopB.mockReturnValue(syncGate.promise);
    jest.doMock('api-src/workers/product-ingestion.worker', () => ({
      startProductIngestionWorker: startProduct,
      stopProductIngestionWorker: stopProduct,
    }));

    const workers = await import('api-src/bootstrap/workers');
    await workers.startWorkers();
    expect(startB).toHaveBeenCalledTimes(1);
    expect(startProduct).toHaveBeenCalledTimes(1);

    let settled = false;
    const stopping = workers.stopWorkers().then(() => { settled = true; });
    await Promise.resolve();
    await Promise.resolve();
    expect(stopB).toHaveBeenCalledTimes(1);
    expect(stopProduct).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    syncGate.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    productGate.resolve();
    await stopping;
    expect(settled).toBe(true);
  });
});

describe('GH-1262 D1 — real Shopify loop during deferred bootstrap', () => {
  const query = jest.fn();
  const originalWorkerRuntime = process.env.WORKER_RUNTIME;

  beforeEach(() => {
    jest.resetModules();
    jest.resetAllMocks();
    jest.useFakeTimers();
    delete process.env.WORKER_RUNTIME;
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const module of inactive) jest.doMock(`api-src/${module}`, () => ({}));
    // Bootstrap ownership tests must not start real recovery loops or DB pools.
    jest.doMock('api-src/workers/shopifyPrivacyRecovery.worker', () => ({
      startShopifyPrivacyRecoveryWorker: jest.fn(),
      stopShopifyPrivacyRecoveryWorker: jest.fn(),
    }));
    jest.doMock('api-src/workers/shopifyOrderUpdateRecovery.worker', () => ({
      startShopifyOrderUpdateRecoveryWorker: jest.fn(),
      stopShopifyOrderUpdateRecoveryWorker: jest.fn(),
    }));
    jest.doMock('api-src/workers/shopify-writeback-recovery.worker', () => ({
      startShopifyWritebackRecoveryWorker: jest.fn(),
      stopShopifyWritebackRecoveryWorker: jest.fn(),
    }));
    jest.doMock('api-src/worker', () => ({}));
    jest.doMock('api-src/sync.worker', () => ({}));
    jest.doMock('api-src/workers/domain-event-outbox.dispatcher', () =>
      jest.requireActual('api-src/workers/domain-event-outbox.dispatcher'));
    jest.doMock('@lasyncro/backend-core/db.js', () => ({
      __esModule: true,
      default: { raw: (sql: string) => ({ sql }) },
      systemQuery: (statement: { sql: string }) => query(statement),
    }));
    jest.doMock('api-src/api/billing/stripe.meter.service', () => ({
      deliverStripeOverageEvent: jest.fn(),
    }));
    jest.doMock('api-src/api/billing/shopify.events.service', () => ({
      deliverShopifyOverageEvent: jest.fn(),
    }));
    jest.doMock('api-src/queue', () => ({
      getQueueChannel: () => { throw new Error('UNEXPECTED_PUBLISH_FOR_IDLE_INTENT'); },
    }));
    query.mockResolvedValue({ rows: [] });
  });

  afterEach(async () => {
    const dispatcher = await import('api-src/workers/domain-event-outbox.dispatcher');
    await dispatcher.stopShopifySyncIntentDispatcher();
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
    jest.restoreAllMocks();
    if (originalWorkerRuntime === undefined) delete process.env.WORKER_RUNTIME;
    else process.env.WORKER_RUNTIME = originalWorkerRuntime;
  });

  const RECOVERY_CLAIM = 'SELECT * FROM public.claim_shopify_webhook_registration_recovery()';

  it('webhook recovery: claims one at a time and survives a failed cycle', async () => {
    const dispatcher = await import('api-src/workers/domain-event-outbox.dispatcher');
    query.mockRejectedValueOnce(new Error('database unavailable'));
    dispatcher.startShopifyWebhookRecoveryDispatcher();
    dispatcher.startShopifyWebhookRecoveryDispatcher();
    await jest.advanceTimersByTimeAsync(29_999);
    expect(query).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(query).toHaveBeenCalledTimes(1);
    const inFlight = deferred();
    query.mockImplementationOnce(() => inFlight.promise.then(() => ({ rows: [] })));
    await jest.advanceTimersByTimeAsync(30_000);
    expect(query).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(90_000);
    expect(query).toHaveBeenCalledTimes(2);
    inFlight.resolve();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(query).toHaveBeenCalledTimes(3);
    await dispatcher.stopShopifyWebhookRecoveryDispatcher();
  });

  describe('D4 billing loop', () => {
    const saved = process.env.BILLING_OVERAGE_CHARGE_START_AT;
    const observe = jest.fn();
    let start: string;
    const cycle = { start: '', end: '' };
    let queue: any[];
    let failing: string[];
    const row = (id: number, charge_starts_at: string | null, provider = 'shopify') => ({
      outbox_id: id, domain_event_id: id, shop_id: 1, retry_count: 0,
      event_time: new Date().toISOString(), first_attempt_at: new Date().toISOString(),
      event_payload: { billing_provider: provider, overage_units: 1, idempotency_key: `k${id}`, tier: 'core',
        shop_gid: 'gid://shopify/Shop/1', stripe_customer_id: 'cus_d4', charge_starts_at,
        cycle_starts_at: cycle.start, cycle_ends_at: cycle.end },
    });
    const calls = (name: string) => query.mock.calls.map(([statement]) => statement.sql as string).filter((sql) => sql.includes(name));
    beforeEach(() => {
      start = new Date(Date.now() - 60_000).toISOString();
      cycle.start = new Date(Date.now() - 86_400_000).toISOString();
      cycle.end = new Date(Date.now() + 86_400_000).toISOString();
      process.env.BILLING_OVERAGE_CHARGE_START_AT = start;
      queue = []; failing = [];
      observe.mockImplementation(async () => ({ tier: 'core', status: 'active', isEntitled: true, planHandle: 'core', trialEndsAt: null,
        currentPeriodStart: new Date(cycle.start), currentPeriodEnd: new Date(cycle.end) }));
      jest.doMock('api-src/services/shopify/shopifyBillingReconciliation.service', () => ({ fetchShopifyBillingState: observe }));
      jest.doMock('@lasyncro/backend-core/db.js', () => ({
        __esModule: true,
        default: { raw: (sql: string) => ({ sql }) },
        systemQuery: (statement: { sql: string }) => query(statement),
        withTenant: async (_shopId: number, run: (trx: unknown) => unknown) =>
          run({ raw: async () => ({ rows: [{ last_error: null, attempted_units: 1 }] }) }),
      }));
      query.mockImplementation(async (statement: { sql: string }) => {
        const broken = failing.findIndex((name) => statement.sql.includes(name));
        if (broken >= 0) { failing.splice(broken, 1); throw new Error('database unavailable'); }
        return { rows: statement.sql.includes('claim_billing_overage_outbox') ? queue.splice(0, 1) : [] };
      });
    });
    afterEach(async () => {
      const dispatcher = await import('api-src/workers/domain-event-outbox.dispatcher') as Record<string, any>;
      await dispatcher.stopBillingOverageDispatcher?.();
      if (saved === undefined) delete process.env.BILLING_OVERAGE_CHARGE_START_AT;
      else process.env.BILLING_OVERAGE_CHARGE_START_AT = saved;
    });
    const run = async () => {
      const dispatcher = await import('api-src/workers/domain-event-outbox.dispatcher') as Record<string, any>;
      expect(typeof dispatcher.startBillingOverageDispatcher).toBe('function');
      dispatcher.startBillingOverageDispatcher();
      await jest.advanceTimersByTimeAsync(499);
      return {
        dispatcher,
        stripe: (await import('api-src/api/billing/stripe.meter.service')).deliverStripeOverageEvent as jest.Mock,
        shopify: (await import('api-src/api/billing/shopify.events.service')).deliverShopifyOverageEvent as jest.Mock,
      };
    };

    it('R1/R9: claims billing only, and refused rows do not delay a valid one', async () => {
      queue = [row(1, null), row(2, null), row(3, null), row(4, start)];
      const { shopify } = await run();
      expect(shopify).toHaveBeenCalledTimes(1);
      expect(shopify).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: 'k4' }));
      expect(query.mock.calls.every(([statement]) => statement.sql.includes('billing_overage_outbox'))).toBe(true);
    });

    it('sends Shopify charges only: a Stripe event is refused, never delivered', async () => {
      queue = [row(1, start, 'stripe'), row(2, start)];
      const { shopify, stripe } = await run();
      expect(stripe).not.toHaveBeenCalled();
      expect(shopify).toHaveBeenCalledTimes(1);
      expect(JSON.stringify((console.error as jest.Mock).mock.calls)).toContain('BILLING_OVERAGE_STRIPE_DELIVERY_DISABLED');
    });

    it('a delivery that Shopify accepted but the database did not record is retried with the same key', async () => {
      queue = [row(1, start)];
      failing = ['mark_billing_overage_outbox_published'];
      const { shopify } = await run();
      expect(calls('record_billing_overage_outbox_failure')).toHaveLength(1);
      expect(JSON.stringify((console.error as jest.Mock).mock.calls)).toContain('BILLING_OVERAGE_ACCEPTED_NOT_RECORDED');
      queue = [{ ...row(1, start), retry_count: 1 }];
      await jest.advanceTimersByTimeAsync(60_000);
      expect(shopify.mock.calls.map(([input]) => input.idempotencyKey)).toEqual(['k1', 'k1']);
      expect(calls('mark_billing_overage_outbox_published')).toHaveLength(2);
    });

    it('survives a database that can record neither the result nor the failure', async () => {
      queue = [row(1, start)];
      failing = ['mark_billing_overage_outbox_published', 'record_billing_overage_outbox_failure'];
      const { shopify } = await run();
      queue = [row(2, start)];
      await jest.advanceTimersByTimeAsync(60_000);
      expect(shopify.mock.calls.map(([input]) => input.idempotencyKey)).toEqual(['k1', 'k2']);
    });

    it('stop waits for the active delivery and claims nothing more', async () => {
      const gate = deferred();
      queue = [row(1, start), row(2, start)];
      const shopifyModule = await import('api-src/api/billing/shopify.events.service');
      (shopifyModule.deliverShopifyOverageEvent as jest.Mock).mockImplementationOnce(() => gate.promise);
      const { dispatcher, shopify } = await run();
      let drained = false;
      const stopping = dispatcher.stopBillingOverageDispatcher().then(() => { drained = true; });
      await jest.advanceTimersByTimeAsync(0);
      expect(drained).toBe(false);
      gate.resolve();
      await stopping;
      expect(shopify).toHaveBeenCalledTimes(1);
      expect(calls('mark_billing_overage_outbox_published')).toHaveLength(1);
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  it('webhook recovery: never dispatches generic outbox or billing events', async () => {
    const dispatcher = await import('api-src/workers/domain-event-outbox.dispatcher');
    const stripe = await import('api-src/api/billing/stripe.meter.service');
    const shopify = await import('api-src/api/billing/shopify.events.service');
    dispatcher.startShopifyWebhookRecoveryDispatcher();
    await jest.advanceTimersByTimeAsync(90_000);
    expect(query.mock.calls.map(([statement]) => statement.sql)).toEqual(Array(3).fill(RECOVERY_CLAIM));
    expect(stripe.deliverStripeOverageEvent).not.toHaveBeenCalled();
    expect(shopify.deliverShopifyOverageEvent).not.toHaveBeenCalled();
    await dispatcher.stopShopifyWebhookRecoveryDispatcher();
  });

  it('webhook recovery: stop waits for the active cycle and leaves no timer', async () => {
    const dispatcher = await import('api-src/workers/domain-event-outbox.dispatcher');
    const inFlight = deferred();
    query.mockImplementationOnce(() => inFlight.promise.then(() => ({ rows: [] })));
    dispatcher.startShopifyWebhookRecoveryDispatcher();
    await jest.advanceTimersByTimeAsync(30_000);
    let drained = false;
    const stopping = dispatcher.stopShopifyWebhookRecoveryDispatcher().then(() => { drained = true; });
    await jest.advanceTimersByTimeAsync(0);
    expect(drained).toBe(false);
    inFlight.resolve();
    await stopping;
    await jest.advanceTimersByTimeAsync(60_000);
    expect(query).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('initiates zero new claims after stop while product initialization is deferred', async () => {
    const entered = deferred();
    const initialization = deferred();
    const stopProduct = jest.fn();
    jest.doMock('api-src/workers/product-ingestion.worker', () => ({
      startProductIngestionWorker: () => { entered.resolve(); return initialization.promise; },
      stopProductIngestionWorker: stopProduct,
    }));
    const workers = await import('api-src/bootstrap/workers');
    const starting = workers.startWorkers();
    await entered.promise;
    await jest.advanceTimersByTimeAsync(0);
    expect(query).toHaveBeenCalledTimes(1);
    const claimsBeforeStop = query.mock.calls.length;
    const stopping = workers.stopWorkers();
    expect(workers.stopWorkers()).toBe(stopping);
    expect(workers.startWorkers()).toBe(starting);
    try {
      await jest.advanceTimersByTimeAsync(1000);
      const newClaimsWhileStopping = query.mock.calls.length - claimsBeforeStop;
      expect(newClaimsWhileStopping).toBe(0);
      expect(query.mock.calls.every(([statement]) =>
        statement.sql === 'SELECT * FROM public.claim_shopify_sync_dispatch_outbox()')).toBe(true);
    } finally {
      initialization.resolve();
      await Promise.all([starting, stopping]);
    }
    expect(stopProduct).toHaveBeenCalledTimes(1);
    await workers.stopWorkers();
    await jest.advanceTimersByTimeAsync(1000);
    expect(query).toHaveBeenCalledTimes(claimsBeforeStop);
  });

  it('retains a stop hook registered after shutdown was requested', async () => {
    const entered = deferred();
    const initialization = deferred();
    const stopExchange = jest.fn();
    jest.doMock('api-src/workers/exchange-rate.worker', () => ({
      startExchangeRateWorker: () => { entered.resolve(); return initialization.promise; },
      stopExchangeRateWorker: stopExchange,
    }));
    const workers = await import('api-src/bootstrap/workers');
    const starting = workers.startWorkers();
    await entered.promise;
    await jest.advanceTimersByTimeAsync(0);
    const claimsBeforeStop = query.mock.calls.length;
    const stopping = workers.stopWorkers();
    try {
      expect(stopExchange).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1000);
      expect(query).toHaveBeenCalledTimes(claimsBeforeStop);
    } finally {
      initialization.resolve();
      await Promise.all([starting, stopping]);
    }
    expect(stopExchange).toHaveBeenCalledTimes(1);
  });

  it('awaits the original in-flight claim after pending bootstrap has finished', async () => {
    const entered = deferred();
    const initialization = deferred();
    const claim = deferred();
    query.mockImplementation(() => claim.promise.then(() => ({ rows: [] })));
    jest.doMock('api-src/workers/product-ingestion.worker', () => ({
      startProductIngestionWorker: () => { entered.resolve(); return initialization.promise; },
      stopProductIngestionWorker: jest.fn(),
    }));
    const workers = await import('api-src/bootstrap/workers');
    const starting = workers.startWorkers();
    await entered.promise;
    await jest.advanceTimersByTimeAsync(0);
    expect(query).toHaveBeenCalledTimes(1);
    let drained = false;
    const stopping = workers.stopWorkers().then(() => { drained = true; });
    try {
      initialization.resolve();
      await starting;
      await jest.advanceTimersByTimeAsync(1000);
      expect(drained).toBe(false);
      expect(query).toHaveBeenCalledTimes(1);
    } finally {
      initialization.resolve();
      claim.resolve();
      await Promise.all([starting, stopping]);
    }
    expect(drained).toBe(true);
    await jest.advanceTimersByTimeAsync(1000);
    expect(query).toHaveBeenCalledTimes(1);
  });
});

// RC04-B: DB-free boundary tests in the exact ratified unit-test allowlist.
// The dispatcher itself, I4 mutation and hash are REAL. Only Knex execution,
// credentials and provider transport are replaced. This model does not prove
// PostgreSQL locks, RLS, triggers or real concurrency: those cases are authored
// separately in shopify-recount-correction-dispatch-rc04.test.ts.
function recountBoundary() {
  const state = {
    now: Date.parse('2026-11-28T12:00:00Z'), activeTransactions: 0, committed: true,
    queries: [] as Array<{ table: string; method: string; args: any[] }>,
    rows: {} as Record<string, any[]>,
  };
  const sync = 'shopify_recount_correction_syncs';
  state.rows[sync] = [{ shop_id: 41, correction_movement_id: 'movement-1', recount_line_id: 'line-1',
    lasyncro_variant_id: 'variant-1', location_code: 'A-1', quantity_delta: -2,
    idempotency_key: 'lasyncro:recount-correction:41:movement-1', reference_document_uri: 'gid://lasyncro/RecountCorrection/shop-41-movement-movement-1',
    status: 'pending', baseline_generation_id: 'generation-1', created_at: new Date(state.now - 1000),
    attempt_count: 0, last_attempt_at: null, first_dispatched_at: null, lease_token: null, lease_expires_at: null,
    request_payload_sha256: null, request_inventory_item_gid: null, request_location_gid: null }];
  state.rows.inventory_recount_lines = [{ shop_id: 41, recount_line_id: 'line-1', counted_at: new Date(state.now - 1000) }];
  state.rows.shop_wms_settings = [{ shop_id: 41, opening_inventory_shopify_synced_at: new Date(state.now - 10000) }];
  state.rows.opening_inventory_cutover_executions = [{ shop_id: 41, status: 'converged', generation_id: 'generation-1', warehouse_id: 'warehouse-1' }];
  state.rows.external_product_identity_map = [{ shop_id: 41, lasyncro_variant_id: 'variant-1', platform: 'shopify', external_inventory_item_id: '1001' }];
  state.rows.warehouse_locations = [{ shop_id: 41, location_code: 'A-1', warehouse_id: 'warehouse-1', external_location_id: '2001' }];
  const raw = (sql: string, bindings?: unknown[]) => ({ sql, bindings });
  const key = (column: string) => column.split('.').pop()!;
  const value = (v: any) => ['now()', 'clock_timestamp()'].includes(v?.sql) ? state.now : v instanceof Date ? v.getTime() : v;
  class Query {
    predicates: Array<{ or: boolean; fn: (row: any) => boolean }> = [];
    patch: any = null;
    constructor(readonly table = '') {}
    record(method: string, args: any[]) { state.queries.push({ table: this.table, method, args }); }
    add(fn: (r: any) => boolean, or = false) { this.predicates.push({ fn, or }); return this; }
    matches(row: any) { return this.predicates.reduce((result, p, i) => i === 0 ? p.fn(row) : p.or ? result || p.fn(row) : result && p.fn(row), true); }
    where(...args: any[]): this {
      this.record('where', args);
      if (typeof args[0] === 'function') { const group = new Query(); args[0].call(group, group); return this.add(r => group.matches(r)); }
      if (typeof args[0] === 'object') return this.add(r => Object.entries(args[0]).every(([k,v]) => r[key(k)] === v));
      const [column, op, rhs] = args.length === 2 ? [args[0], '=', args[1]] : args;
      return this.add(r => { const a = value(r[key(column)]), b = value(rhs); if (a == null) return false;
        return op === '=' ? a === b : op === '<' ? a < b : op === '<=' ? a <= b : op === '>' ? a > b : op === '>=' ? a >= b : a !== b; });
    }
    andWhere(...args: any[]) { return this.where(...args); }
    whereNot(column: string, v: any) { return this.add(r => r[key(column)] !== v); }
    whereNull(column: string) { return this.add(r => r[key(column)] == null); }
    whereNotNull(column: string) { return this.add(r => r[key(column)] != null); }
    whereIn(column: string, values: any[]) { return this.add(r => values.includes(r[key(column)])); }
    rawPredicate(sql: string) { return (r: any) => {
      if (sql.includes('first_dispatched_at')) {
        const deadline = value(r.first_dispatched_at) + 23 * 3600000;
        return r.first_dispatched_at != null && (sql.includes('<=') ? deadline <= state.now : deadline > state.now);
      }
      if (sql.includes('last_attempt_at')) return r.last_attempt_at == null || value(r.last_attempt_at) <= state.now - Math.min(300, 5 * 2 ** Math.min(r.attempt_count, 6)) * 1000;
      return true; // correlated SQL is structurally recorded; DB proof is deferred.
    }; }
    whereRaw(sql: string, ...args: any[]) { this.record('whereRaw', [sql, ...args]); return this.add(this.rawPredicate(sql)); }
    orWhereRaw(sql: string) { this.record('orWhereRaw', [sql]); return this.add(this.rawPredicate(sql), true); }
    whereExists(fn: Function) { this.record('whereExists', []); const sub = new Query(); fn.call(sub, sub); return this.add(() => state.committed); }
    select(...args: any[]) { this.record('select', args); return this; }
    from(table: string) { this.record('from', [table]); return this; }
    join(...args: any[]) { this.record('join', args); return this; }
    orderBy(..._args: any[]) { return this; }
    orderByRaw(sql: string) { this.record('orderByRaw', [sql]); return this; }
    // Used by the D6 publication guard, which runs for real; its joined tables are empty here.
    orWhere(column: string, op: string, v: any) { this.record('orWhere', [column, op, v]); return this; }
    whereLike(column: string, pattern: string) { const prefix = pattern.replace(/%$/, ''); return this.add(r => String(r[key(column)]).startsWith(prefix)); }
    leftJoin(...args: any[]) { this.record('leftJoin', args); return this; }
    groupBy(...args: any[]) { this.record('groupBy', args); return this; }
    havingRaw(sql: string, bindings?: unknown[]) { this.record('havingRaw', [sql, bindings]); return this; }
    forUpdate() { this.record('forUpdate', []); return this; }
    skipLocked() { this.record('skipLocked', []); return this; }
    update(patch: any) { this.patch = patch; return this; }
    returning(..._args: any[]) { return this; }
    async first(..._args: any[]) { return (await this.execute())[0]; }
    async execute() {
      const table = this.table.split(' as ')[0];
      const rows = (state.rows[table] ?? []).filter(r => this.matches(r));
      if (this.patch) for (const row of rows) for (const [k,v] of Object.entries(this.patch)) {
        const expr = (v as any)?.sql as string | undefined;
        row[k] = expr?.includes('COALESCE(first_dispatched_at') ? row.first_dispatched_at ?? new Date(state.now)
          : expr?.includes('attempt_count + 1') ? row.attempt_count + 1
          : expr?.includes('interval') ? new Date(state.now + 120000)
          : expr === 'now()' ? new Date(state.now) : v;
      }
      return rows.map(r => ({ ...r }));
    }
    then(resolve: any, reject: any) { return this.execute().then(resolve, reject); }
  }
  const trx: any = (table: string) => new Query(table);
  trx.raw = raw; trx.fn = { now: () => raw('now()') };
  const withTenant = jest.fn(async (_shop: number, fn: Function) => {
    state.activeTransactions++;
    try { return await fn(trx); } finally { state.activeTransactions--; }
  });
  return { state, trx, withTenant, row: state.rows[sync][0] };
}

describe('RC04-B real dispatcher with mocked persistence and provider boundaries', () => {
  let boundary: ReturnType<typeof recountBoundary>;
  let service: typeof import('api-src/services/wms/shopifyRecountCorrectionSync.service');
  let credential: jest.Mock;
  let provider: jest.Mock;
  let createClient: jest.Mock;
  const success = () => ({ data: { inventoryAdjustQuantities: { userErrors: [], inventoryAdjustmentGroup: { id: 'gid://shopify/InventoryAdjustmentGroup/1' } } } });
  beforeEach(() => {
    jest.resetModules(); boundary = recountBoundary();
    jest.dontMock('api-src/services/wms/shopifyRecountCorrectionSync.service');
    jest.dontMock('api-src/services/wms/shopifyRecoveryInventorySync.service');
    credential = jest.fn().mockResolvedValue({ kind: 'READY', accessToken: 'test-only', shopDomain: 'rc04.example', installationId: 1, generation: 'g1' });
    provider = jest.fn(async () => {
      expect(boundary.state.activeTransactions).toBe(0);
      expect(boundary.row.status).toBe('dispatching');
      expect(boundary.row.request_payload_sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(boundary.row.first_dispatched_at).not.toBeNull();
      return success();
    });
    createClient = jest.fn(() => ({ request: provider }));
    jest.doMock('@lasyncro/backend-core/db.js', () => ({ __esModule: true, default: {}, withTenant: boundary.withTenant }));
    jest.doMock('api-src/services/shopify/shopifyAdminCredentialConsumer.service', () => ({ resolveShopifyAdminCredentialForConsumer: credential }));
    jest.doMock('api-src/services/shopify/shopifyClient.service', () => ({ createShopifyGraphQLClient: () => { throw new Error('REAL_TRANSPORT_FORBIDDEN'); } }));
    service = require('api-src/services/wms/shopifyRecountCorrectionSync.service');
  });
  const dispatch = () => service.dispatchNextRecountCorrection(41, { createShopifyGraphQLClient: createClient });

  it.each([-2, 3])('dispatches signed delta %i after durable dispatching, then duplicate delivery is idle', async delta => {
    boundary.row.quantity_delta = delta;
    const result = await dispatch();
    expect(result).toMatchObject({ kind: 'SUCCEEDED', correctionMovementId: 'movement-1' });
    const variables = provider.mock.calls[0][1].variables;
    expect(variables).toEqual({ idempotencyKey: boundary.row.idempotency_key, input: { reason: 'correction', name: 'available', referenceDocumentUri: boundary.row.reference_document_uri,
      changes: [{ inventoryItemId: 'gid://shopify/InventoryItem/1001', locationId: 'gid://shopify/Location/2001', delta, changeFromQuantity: null }] } });
    expect((await dispatch()).kind).toBe('IDLE'); expect(provider).toHaveBeenCalledTimes(1);
  });
  it.each(['held_no_baseline', 'held_expired', 'succeeded', 'rejected'])('never dispatches %s', async status => {
    boundary.row.status = status; expect((await dispatch()).kind).toBe('IDLE'); expect(provider).not.toHaveBeenCalled(); expect(credential).not.toHaveBeenCalled();
  });
  it('never dispatches an uncommitted correction', async () => {
    boundary.state.committed = false; expect((await dispatch()).kind).toBe('IDLE'); expect(provider).not.toHaveBeenCalled();
  });
  it('uses the committed correction guard and row claim locks', async () => {
    await dispatch();
    expect(boundary.state.queries.some(q => q.method === 'whereExists')).toBe(true);
    expect(boundary.state.queries.some(q => q.method === 'forUpdate')).toBe(true);
    expect(boundary.state.queries.some(q => q.method === 'skipLocked')).toBe(true);
    expect(JSON.stringify(boundary.state.queries)).toContain('committed');
    expect(JSON.stringify(boundary.state.queries)).toContain('clock_timestamp()');
  });
  it('missing or changed baseline refuses provider work', async () => {
    boundary.state.rows.shop_wms_settings[0].opening_inventory_shopify_synced_at = null;
    expect((await dispatch()).kind).toBe('INELIGIBLE'); expect(provider).not.toHaveBeenCalled(); expect(boundary.row.status).toBe('pending');
  });
  it('missing mapping blocks, then can recover without changing identity', async () => {
    const key = boundary.row.idempotency_key;
    boundary.state.rows.external_product_identity_map[0].external_inventory_item_id = null;
    expect((await dispatch()).kind).toBe('BLOCKED_MAPPING'); expect(provider).not.toHaveBeenCalled();
    boundary.state.rows.external_product_identity_map[0].external_inventory_item_id = '1001'; boundary.state.now += 6000;
    expect((await dispatch()).kind).toBe('SUCCEEDED'); expect(boundary.row.idempotency_key).toBe(key);
  });
  it.each(['REAUTH_REQUIRED', 'PROVIDER_REJECTED', 'REFRESH_IN_PROGRESS', 'RETRYABLE'])('credential %s never invokes inventory provider', async kind => {
    credential.mockResolvedValue({ kind });
    const outcome = await dispatch();
    expect(outcome.kind).toBe(['REAUTH_REQUIRED', 'PROVIDER_REJECTED'].includes(kind) ? 'BLOCKED_CREDENTIAL' : 'CREDENTIAL_RETRY');
    expect(provider).not.toHaveBeenCalled(); expect(boundary.row.lease_token).toBeNull(); expect(boundary.row.first_dispatched_at).toBeNull();
  });
  it('a mapping from another platform cannot supply Shopify inventory identity', async () => {
    boundary.state.rows.external_product_identity_map[0].platform = 'other';
    expect((await dispatch()).kind).toBe('BLOCKED_MAPPING'); expect(provider).not.toHaveBeenCalled();
  });
  it('an active pending lease and immediate ambiguous backoff both suppress duplicates', async () => {
    boundary.row.lease_token = 'active'; boundary.row.lease_expires_at = new Date(boundary.state.now + 120000);
    expect((await dispatch()).kind).toBe('IDLE'); expect(provider).not.toHaveBeenCalled();
    boundary.row.lease_token = null; boundary.row.lease_expires_at = null;
    provider.mockRejectedValueOnce(new Error('lost')); expect((await dispatch()).kind).toBe('AMBIGUOUS');
    expect((await dispatch()).kind).toBe('IDLE'); expect(provider).toHaveBeenCalledTimes(1);
  });
  it('a blocked credential on an ambiguous request preserves its recovery state', async () => {
    provider.mockRejectedValueOnce(new Error('lost')); await dispatch(); boundary.state.now += 11000;
    credential.mockResolvedValueOnce({ kind: 'REAUTH_REQUIRED' });
    expect((await dispatch()).kind).toBe('BLOCKED_CREDENTIAL'); expect(boundary.row.status).toBe('ambiguous'); expect(provider).toHaveBeenCalledTimes(1);
  });
  it('baseline drift during credential resolution fences the dispatch', async () => {
    credential.mockImplementation(async () => { boundary.state.rows.opening_inventory_cutover_executions[0].generation_id = 'changed'; return { kind: 'READY', accessToken: 'test', shopDomain: 'test.example' }; });
    expect((await dispatch()).kind).toBe('FENCED'); expect(provider).not.toHaveBeenCalled();
  });
  it('credential throw releases the lease without an inventory attempt', async () => {
    credential.mockRejectedValue(new Error('credential transport failed'));
    expect((await dispatch()).kind).toBe('CREDENTIAL_RETRY'); expect(provider).not.toHaveBeenCalled(); expect(boundary.row.lease_token).toBeNull();
  });
  it('confirmed userErrors reject terminally', async () => {
    provider.mockResolvedValue({ data: { inventoryAdjustQuantities: { userErrors: [{ code: 'INVALID', message: 'Rejected' }], inventoryAdjustmentGroup: null } } });
    expect((await dispatch()).kind).toBe('REJECTED'); expect((await dispatch()).kind).toBe('IDLE'); expect(provider).toHaveBeenCalledTimes(1);
  });
  it.each([{}, { data: { inventoryAdjustQuantities: { userErrors: [], inventoryAdjustmentGroup: null } } }, { errors: [{ message: 'unknown' }] }])('unknown response remains ambiguous', async response => {
    provider.mockResolvedValue(response); expect((await dispatch()).kind).toBe('AMBIGUOUS'); expect(boundary.row.status).toBe('ambiguous');
  });
  it('a thrown provider request retries only the original frozen request and key', async () => {
    provider.mockRejectedValueOnce(new Error('lost response')).mockResolvedValue(success());
    expect((await dispatch()).kind).toBe('AMBIGUOUS');
    const frozen = boundary.row.request_payload_sha256, first = boundary.row.first_dispatched_at;
    boundary.state.rows.external_product_identity_map[0].external_inventory_item_id = 'CHANGED';
    boundary.state.rows.warehouse_locations[0].external_location_id = 'CHANGED'; boundary.state.now += 11000;
    expect((await dispatch()).kind).toBe('SUCCEEDED');
    expect(provider.mock.calls[1]).toEqual(provider.mock.calls[0]); expect(boundary.row.request_payload_sha256).toBe(frozen); expect(boundary.row.first_dispatched_at).toEqual(first);
  });
  it('a client factory throw remains ambiguous after dispatch identity is durable', async () => {
    createClient.mockImplementation(() => { throw new Error('factory failed'); });
    expect((await dispatch()).kind).toBe('AMBIGUOUS'); expect(boundary.row.status).toBe('ambiguous');
  });
  it('frozen request tampering is refused before provider invocation', async () => {
    provider.mockRejectedValueOnce(new Error('lost response')); await dispatch(); boundary.state.now += 11000;
    boundary.row.request_inventory_item_gid = 'gid://shopify/InventoryItem/TAMPERED';
    await expect(dispatch()).rejects.toThrow(/integrity/i); expect(provider).toHaveBeenCalledTimes(1);
  });
  it.each([-1, 0, 1])('retry cutoff at 23 hours %+i ms', async offset => {
    provider.mockRejectedValueOnce(new Error('lost response')).mockResolvedValue(success()); await dispatch();
    boundary.state.now += 23 * 3600000 + offset;
    const result = await dispatch();
    expect(result.kind).toBe(offset < 0 ? 'SUCCEEDED' : 'IDLE');
    expect(boundary.row.status).toBe(offset < 0 ? 'succeeded' : 'held_expired'); expect(provider).toHaveBeenCalledTimes(offset < 0 ? 2 : 1);
  });
  it('expired dispatch lease recovers as ambiguous and retries the identical request', async () => {
    await dispatch(); const original = provider.mock.calls[0];
    boundary.row.status = 'dispatching'; boundary.row.lease_token = 'crashed'; boundary.row.lease_expires_at = new Date(boundary.state.now - 1); boundary.state.now += 11000;
    expect((await dispatch()).kind).toBe('SUCCEEDED'); expect(provider.mock.calls[1]).toEqual(original);
  });
  it('lease lost during credential lookup fences out provider invocation', async () => {
    credential.mockImplementation(async () => { boundary.row.lease_token = 'new-owner'; return { kind: 'READY', accessToken: 'test', shopDomain: 'test.example' }; });
    expect((await dispatch()).kind).toBe('FENCED'); expect(provider).not.toHaveBeenCalled();
  });
  it('cutoff crossed during credential lookup fences before provider invocation', async () => {
    provider.mockRejectedValueOnce(new Error('lost')); await dispatch(); boundary.state.now += 11000;
    credential.mockImplementation(async () => { boundary.state.now = new Date(boundary.row.first_dispatched_at).getTime() + 23 * 3600000; return { kind: 'READY', accessToken: 'test', shopDomain: 'test.example' }; });
    expect((await dispatch()).kind).toBe('FENCED'); expect(provider).toHaveBeenCalledTimes(1);
  });
  it('a late result cannot overwrite a newer lease', async () => {
    provider.mockImplementation(async () => { boundary.row.lease_token = 'new-owner'; return success(); });
    expect((await dispatch()).kind).toBe('FENCED'); expect(boundary.row.status).toBe('dispatching');
  });
});

describe('RC04-B actual worker activation with mocked discovery and per-shop work', () => {
  let worker: typeof import('api-src/workers/shopifyRecountCorrectionSync.worker');
  let run: jest.Mock; let raw: jest.Mock; let discovery: jest.Mock;
  const saved = process.env.SHOPIFY_RECOUNT_CORRECTION_SYNC_ENABLED;
  beforeEach(() => {
    jest.resetModules(); jest.useFakeTimers(); jest.dontMock('api-src/workers/shopifyRecountCorrectionSync.worker');
    run = jest.fn().mockResolvedValue([]); raw = jest.fn().mockReturnValue({ rows: [{ shop_id: 41 }, { shop_id: 42 }] }); discovery = jest.fn(q => q);
    jest.doMock('@lasyncro/backend-core/db.js', () => ({ __esModule: true, default: { raw }, systemQuery: discovery }));
    jest.doMock('api-src/services/wms/shopifyRecountCorrectionSync.service', () => ({ runShopifyRecountCorrectionSyncForShop: run }));
    worker = require('api-src/workers/shopifyRecountCorrectionSync.worker');
  });
  afterEach(async () => {
    if (worker) await worker.stopShopifyRecountCorrectionSyncWorker(); jest.useRealTimers();
    if (saved === undefined) delete process.env.SHOPIFY_RECOUNT_CORRECTION_SYNC_ENABLED; else process.env.SHOPIFY_RECOUNT_CORRECTION_SYNC_ENABLED = saved;
  });
  it('discovers durable correction intents without a rollout flag', async () => {
    delete process.env.SHOPIFY_RECOUNT_CORRECTION_SYNC_ENABLED;
    await worker.runShopifyRecountCorrectionSyncCycle();
    expect(raw).toHaveBeenCalledWith('SELECT shop_id FROM public.list_shopify_recount_correction_sync_tenants()');
    expect(run.mock.calls.map(c => c[0])).toEqual([41, 42]);
  });
  it('cycle uses only 0239 discovery and per-tenant dispatch', async () => {
    await worker.runShopifyRecountCorrectionSyncCycle();
    expect(raw).toHaveBeenCalledWith('SELECT shop_id FROM public.list_shopify_recount_correction_sync_tenants()');
    expect(run.mock.calls.map(c => c[0])).toEqual([41, 42]);
  });
  it('stop waits for in-flight work; overlapping cycles do not duplicate it', async () => {
    const gate = deferred(); run.mockReturnValueOnce(gate.promise);
    await worker.startShopifyRecountCorrectionSyncWorker();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    await worker.runShopifyRecountCorrectionSyncCycle(); expect(discovery).toHaveBeenCalledTimes(1);
    let stopped = false; const stopping = worker.stopShopifyRecountCorrectionSyncWorker().then(() => { stopped = true; });
    await Promise.resolve(); expect(stopped).toBe(false); gate.resolve(); await stopping;
    expect(run).toHaveBeenCalledTimes(1); expect(stopped).toBe(true);
    await jest.advanceTimersByTimeAsync(60000); expect(discovery).toHaveBeenCalledTimes(1);
  });
});


describe('recovery startup cancellation', () => {
  it.each([
    [
      'Order Update',
      'api-src/workers/shopifyOrderUpdateRecovery.worker',
      'api-src/services/shopify/orderUpdateReceipt.service',
      'runShopifyOrderUpdateRecoveryCycle',
      'startShopifyOrderUpdateRecoveryWorker',
      'stopShopifyOrderUpdateRecoveryWorker',
      300000,
    ],
    [
      'Writeback',
      'api-src/workers/shopify-writeback-recovery.worker',
      'api-src/services/wms/shopifyFulfillmentWriteback.service',
      'runShopifyWritebackRecoveryCycle',
      'startShopifyWritebackRecoveryWorker',
      'stopShopifyWritebackRecoveryWorker',
      120000,
    ],
  ] as const)(
    '%s cannot install a polling interval after shutdown',
    async (_, workerPath, servicePath, cycleName, startName, stopName, interval) => {
      jest.resetModules();

      const gate = deferred();
      const runCycle = jest.fn(async () => {
        await gate.promise;
        return {};
      });

      jest.doMock(servicePath, () => ({
        [cycleName]: runCycle,
      }));

      const worker = jest.requireActual(workerPath);
      const timerSpy = jest.spyOn(global, 'setInterval');

      try {
        const starting = worker[startName]();

        expect(runCycle).toHaveBeenCalledTimes(1);

        const stopping = worker[stopName]();

        gate.resolve();

        await Promise.all([starting, stopping]);

        expect(timerSpy).not.toHaveBeenCalledWith(
          expect.any(Function), interval
        );

        // A subsequent legitimate start must still install its polling loop.
        await worker[startName]();
        expect(timerSpy).toHaveBeenCalledWith(
          expect.any(Function), interval
        );
        await worker[stopName]();
      } finally {
        gate.resolve();
        try {
          await worker[stopName]();
        } finally {
          timerSpy.mockRestore();
          jest.dontMock(servicePath);
          jest.resetModules();
        }
      }
    }
  );
});

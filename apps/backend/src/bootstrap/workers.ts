// apps/backend/src/bootstrap/workers.ts
// Lazily start/stop background workers — keep this isolated so server boot is cleaner.
//
// Minimal, backward-compatible update: keep startWorkers/stopWorkers API.
// Stop functions are accumulated and invoked in sequence on shutdown.

let started = false;
let workerStopFns: Array<() => Promise<void> | void> = [];
let workerStartPromise: Promise<void> | null = null;
let workerStopPromise: Promise<void> | null = null;
let workerStartInFlight = false;
let stopRequested = false;
let stopShopifySyncDispatcher: (() => Promise<void>) | null = null;

/**
 * startWorkers
 * - idempotent
 * - each worker may optionally export a stop function which we push into workerStopFns
 */
// RUNTIME-BOOT-03: worker starts were fire-and-forget, so a rejection was
// unowned — Node 20 exited the process (v270 outage) and, once contained by
// RUNTIME-BOOT-02, arrived unattributed. Promise.resolve().then() also traps
// synchronous throws from starts that are not async.
function superviseWorker(name: string, start: () => unknown): void {
  void Promise.resolve()
    .then(() => {
      if (stopRequested) return;
      return start();
    })
    .catch((err) => {
      console.error(`[WORKER_FAULT] ${name}`, err);
    });
}

async function startWorkersInternal(): Promise<void> {
  // worker-entry owns the combined outbox loop. HTTP app processes must own
  // only Shopify delivery, webhook-registration recovery and billing overage
  // delivery, leaving historical generic rows untouched. Billing sends nothing
  // without BILLING_OVERAGE_CHARGE_START_AT and refuses events recorded before it.
  if (process.env.WORKER_RUNTIME !== 'true') {
    const dispatcher = await import('../workers/domain-event-outbox.dispatcher.js');
    if (stopRequested) return;
    // The same drain is owned by both immediate shutdown fencing and the
    // registered stop inventory, even if other worker startup is still pending.
    let drain: Promise<void> | null = null;
    stopShopifySyncDispatcher = () => {
      if (!drain) {
        drain = Promise.all([
          dispatcher.stopShopifySyncIntentDispatcher(),
          dispatcher.stopShopifyWebhookRecoveryDispatcher(),
          dispatcher.stopBillingOverageDispatcher(),
        ]).then(() => undefined);
      }
      return drain;
    };
    workerStopFns.push(stopShopifySyncDispatcher);
    superviseWorker('shopify-sync-dispatch', () => dispatcher.startShopifySyncIntentDispatcher());
    superviseWorker('shopify-webhook-recovery', () => dispatcher.startShopifyWebhookRecoveryDispatcher());
    superviseWorker('billing-overage-dispatch', () => dispatcher.startBillingOverageDispatcher());
  }

  // start api worker
  try {
    const w = await import('../worker.js');
    if (stopRequested) return;
    if (typeof w.startWorker === 'function') {
      superviseWorker('api-domain-events', () => w.startWorker());
      if ((w as any).stopWorker && typeof (w as any).stopWorker === 'function') {
        workerStopFns.push(async () => await (w as any).stopWorker());
      }
      console.log('[bootstrap/workers] API worker started');
    }
  } catch (err) {
    console.warn('[bootstrap/workers] Failed to start API worker (ignored in dev):', err && (err as Error).message ? (err as Error).message : err);
  }

  // start sync worker
  try {
    const s = await import('../sync.worker.js');
    if (stopRequested) return;
    if (typeof s.startSyncWorker === 'function') {
      superviseWorker('sync', () => s.startSyncWorker());
      if ((s as any).stopSyncWorker && typeof (s as any).stopSyncWorker === 'function') {
        workerStopFns.push(async () => await (s as any).stopSyncWorker());
      }
      console.log('[bootstrap/workers] Sync worker started');
    }
  } catch (err) {
    console.warn('[bootstrap/workers] Failed to start Sync worker (ignored in dev):', err && (err as Error).message ? (err as Error).message : err);
  }

  // start Product ingestion worker (FT0)
  try {
    const product = await import('../workers/product-ingestion.worker.js');
    if (stopRequested) return;
    if (typeof product.startProductIngestionWorker === 'function') {
      if (typeof product.stopProductIngestionWorker === 'function') {
        workerStopFns.push(async () => await product.stopProductIngestionWorker());
      }
      await Promise.resolve(product.startProductIngestionWorker());
      if (stopRequested) return;
      console.log('[bootstrap/workers] Product ingestion worker started');

      /**
       * RECONCILIATION CONSUMER
       * -----------------------
       * Consumes fulfillment.reconciliation queue and executes
       * analytical snapshot materialization.
       *
       * Without this worker:
       * - reconciliation queue accumulates
       * - snapshot tables remain empty
       * - Orders UI shows zeros.
       */
      try {
        const reconciliation = await import('../workers/reconciliation/reconciliation.consumer.js');

        /**
         * DISABLED — RECONCILIATION CONSUMER (CRITICAL)
         * ---------------------------------------------
         * Reconciliation MUST execute synchronously inside:
         * processDomainEvent → projection → reconciliation
         *
         * Async consumer causes:
         * - race with projection
         * - AGE_PROJECTION_NOT_MATERIALIZED
         * - non-deterministic rebuilds
         *
         * This is permanently disabled.
         */
        if (stopRequested) return;
        if (typeof reconciliation.startReconciliationConsumer === 'function') {
          console.warn('[RECONCILIATION_CONSUMER_DISABLED]');
          // DO NOT START
        }

        /**
         * EXECUTION WORKER
         * ----------------
         * Consumes execution.jobs.v1 queue and executes decisions.
         *
         * Guarantees:
         * - decision → action pipeline
         * - lifecycle tracking
         * - durable execution via queue
         *
         * Without this worker:
         * - execution queue accumulates
         * - decisions remain unexecuted
         */
        try {
          /**
           * EXECUTION HANDLER REGISTRATION (CRITICAL)
           * -----------------------------------------
           * Must run BEFORE execution worker starts.
           *
           * Guarantees:
           * - All action_types resolve to handlers
           * - Prevents runtime execution failure
           */
          const { registerExecutionHandler, listExecutionHandlers } =
            await import('../execution/execution.registry.js');

          const {
            proceedFulfillmentHandler
          } = await import('../execution/handlers/proceed_fulfillment.handler.js');

          registerExecutionHandler('proceed_fulfillment', proceedFulfillmentHandler);

          const {
            resolveOperationalBlockHandler
          } = await import('../execution/handlers/resolve_operational_block.handler.js');

          registerExecutionHandler('resolve_operational_block', resolveOperationalBlockHandler);

          const {
            resolveInventoryBlockHandler
          } = await import('../execution/handlers/resolve_inventory_block.handler.js');

          registerExecutionHandler('resolve_inventory_block', resolveInventoryBlockHandler);

          const {
            resolveCustomerBlockHandler
          } = await import('../execution/handlers/resolve_customer_block.handler.js');

          registerExecutionHandler('resolve_customer_block', resolveCustomerBlockHandler);

          /**
           * STARTUP VISIBILITY (CRITICAL)
           */
          console.info('[EXECUTION_HANDLERS_REGISTERED]', {
            handlers: listExecutionHandlers()
          });

          /**
           * HANDLER COVERAGE VALIDATION (CRITICAL)
           * --------------------------------------
           * Ensures all emitted action_types are registered.
           *
           * Prevents:
           * - silent production failures
           * - missing handler regressions
           */
          const REQUIRED_ACTIONS = [
            'proceed_fulfillment',
            'resolve_operational_block',
            'resolve_inventory_block',
            'resolve_customer_block'
          ];

          const registered = listExecutionHandlers();

          const missing = REQUIRED_ACTIONS.filter(a => !registered.includes(a));

          if (missing.length > 0) {
            console.error('[EXECUTION_HANDLER_COVERAGE_GAP]', {
              missing,
              registered
            });

            throw new Error('[FATAL] Missing execution handlers');
          }

          const execution = await import('../workers/execution.worker.js');
          const dispatcher = await import('../workers/execution.dispatcher.worker.js');

          if (stopRequested) return;
          if (typeof execution.startExecutionWorker === 'function') {
            if (typeof execution.stopExecutionWorker === 'function') {
              workerStopFns.push(async () => {
                await execution.stopExecutionWorker();
              });
            }
            superviseWorker('execution', () => execution.startExecutionWorker());

            console.log('[bootstrap/workers] Execution worker started');
          }

          /**
           * EXECUTION DISPATCHER (CRITICAL BRIDGE)
           * --------------------------------------
           * Connects DB → RabbitMQ
           *
           * Must start AFTER execution worker is ready.
           */
          if (stopRequested) return;
          if (typeof dispatcher.startExecutionDispatcher === 'function') {
            if (typeof dispatcher.stopExecutionDispatcher === 'function') {
              workerStopFns.push(async () => {
                await dispatcher.stopExecutionDispatcher();
              });
            }
            // WORKER-CRASH-01: this start was the one worker missed by
            // RUNTIME-BOOT-03. Unsupervised, its rejection was unowned and
            // Node 20 exited the runtime — the dispatcher's own per-row
            // catch never got to report. Contained now like every other
            // worker; faults degrade to [WORKER_FAULT], not an outage.
            superviseWorker('execution-dispatcher', () => dispatcher.startExecutionDispatcher());
            console.log('[bootstrap/workers] Execution dispatcher started');
          }

          /**
           * COMMANDS CONSUMER (THREAD A, 2026-06-30)
           * -----------------------------------------
           * dispatchCommand() (command.bus.ts) has always been
           * write-only — this is the consumer that finally reads
           * pending RECONCILIATION_RUN commands and turns them into
           * real Decision rows via generateDecisions().
           */
          const commandsConsumer = await import('../workers/commands.consumer.js');

          if (stopRequested) return;
          if (typeof commandsConsumer.startCommandsConsumer === 'function') {
            commandsConsumer.startCommandsConsumer();
            console.log('[bootstrap/workers] Commands consumer started');

            if (typeof commandsConsumer.stopCommandsConsumer === 'function') {
              workerStopFns.push(async () => await commandsConsumer.stopCommandsConsumer());
            }
          }
        } catch (err) {
          console.warn(
            '[bootstrap/workers] Execution worker not available:',
            err && (err as Error).message ? (err as Error).message : err
          );
        }

      } catch (err) {
        console.warn(
          '[bootstrap/workers] Reconciliation consumer not available:',
          err && (err as Error).message ? (err as Error).message : err
        );
      }
    }
  } catch (err) {
    console.warn(
      '[bootstrap/workers] Product ingestion worker not available (skipping):',
      err && (err as Error).message ? (err as Error).message : err
    );
  }

  // start WMS batch auto-release worker
  try {
    const wmsAutoRelease = await import('../workers/wms.batch.auto-release.worker.js');
    if (stopRequested) return;
    if (typeof wmsAutoRelease.startWmsBatchAutoReleaseWorker === 'function') {
      // Fire-and-forget — polling loop runs indefinitely, must not block bootstrap
      superviseWorker('wms-batch-auto-release', () => wmsAutoRelease.startWmsBatchAutoReleaseWorker());

      if (typeof wmsAutoRelease.stopWmsBatchAutoReleaseWorker === 'function') {
        workerStopFns.push(async () => await wmsAutoRelease.stopWmsBatchAutoReleaseWorker());
      }
      console.log('[bootstrap/workers] WMS batch auto-release worker started');
    }
  } catch (err) {
    console.warn(
      '[bootstrap/workers] WMS auto-release worker not available:',
      err && (err as Error).message ? (err as Error).message : err
    );
  }

  // start shop operational snapshot dispatcher
  // Triggers computeShopOperationalSnapshot per shop after reconciliation.
  // Without this: orders_operational_control_snapshot stays empty → Orders/Overview show zeros.
  try {
    const snapshotDispatcher = await import('../workers/projections/shopSnapshotJob.dispatcher.js');
    if (stopRequested) return;
    if (typeof snapshotDispatcher.startShopSnapshotJobDispatcher === 'function') {
      await Promise.resolve(snapshotDispatcher.startShopSnapshotJobDispatcher()).then(() => {
        console.log('[bootstrap/workers] Shop snapshot dispatcher started');
      }).catch((err) => {
        console.error('[bootstrap/workers] Shop snapshot dispatcher threw during start:', err);
      });
      if (typeof snapshotDispatcher.stopShopSnapshotJobDispatcher === 'function') {
        workerStopFns.push(async () => await snapshotDispatcher.stopShopSnapshotJobDispatcher());
      }
    }
  } catch (err) {
    console.error(
      '[bootstrap/workers] Shop snapshot dispatcher FAILED TO START:',
      err
    );
  }

  // start Stock Protection reconciliation worker
  try {
    const stockProtectionReconciliation = await import('../workers/stockProtectionReconciliation.worker.js');
    if (stopRequested) return;
    if (typeof stockProtectionReconciliation.startStockProtectionReconciliationWorker === 'function') {
      superviseWorker(
        'stock-protection-reconciliation',
        () => stockProtectionReconciliation.startStockProtectionReconciliationWorker()
      );
      if (typeof stockProtectionReconciliation.stopStockProtectionReconciliationWorker === 'function') {
        workerStopFns.push(async () => await stockProtectionReconciliation.stopStockProtectionReconciliationWorker());
      }
      console.log('[bootstrap/workers] Stock Protection reconciliation worker started');
    }
  } catch (err) {
    console.warn(
      '[bootstrap/workers] Stock Protection reconciliation worker not available:',
      err && (err as Error).message ? (err as Error).message : err
    );
  }

  // start S4-5 I4 Shopify recovery inventory sync worker (default OFF:
  // SHOPIFY_RECOVERY_INVENTORY_SYNC_ENABLED must be exactly 'true')
  try {
    const recoveryInventorySync = await import('../workers/shopifyRecoveryInventorySync.worker.js');
    if (stopRequested) return;
    if (!recoveryInventorySync.isShopifyRecoveryInventorySyncEnabled()) {
      console.log('[bootstrap/workers] Shopify recovery inventory sync worker disabled');
    } else if (typeof recoveryInventorySync.startShopifyRecoveryInventorySyncWorker === 'function') {
      superviseWorker(
        'shopify-recovery-inventory-sync',
        () => recoveryInventorySync.startShopifyRecoveryInventorySyncWorker()
      );
      if (typeof recoveryInventorySync.stopShopifyRecoveryInventorySyncWorker === 'function') {
        workerStopFns.push(async () => await recoveryInventorySync.stopShopifyRecoveryInventorySyncWorker());
      }
      console.log('[bootstrap/workers] Shopify recovery inventory sync worker started');
    }
  } catch (err) {
    console.warn(
      '[bootstrap/workers] Shopify recovery inventory sync worker not available:',
      err && (err as Error).message ? (err as Error).message : err
    );
  }

  // Start RC04-B Shopify recount correction sync worker. Tenant baseline and
  // durable intent guards decide which corrections may be published.
  try {
    const recountCorrectionSync = await import('../workers/shopifyRecountCorrectionSync.worker.js');
    if (stopRequested) return;
    if (typeof recountCorrectionSync.startShopifyRecountCorrectionSyncWorker === 'function') {
      superviseWorker(
        'shopify-recount-correction-sync',
        () => recountCorrectionSync.startShopifyRecountCorrectionSyncWorker()
      );
      if (typeof recountCorrectionSync.stopShopifyRecountCorrectionSyncWorker === 'function') {
        workerStopFns.push(async () => await recountCorrectionSync.stopShopifyRecountCorrectionSyncWorker());
      }
      console.log('[bootstrap/workers] Shopify recount correction sync worker started');
    }
  } catch (err) {
    console.warn(
      '[bootstrap/workers] Shopify recount correction sync worker not available:',
      err && (err as Error).message ? (err as Error).message : err
    );
  }

  // start Shopify product reconciliation worker (GH-1262 A2.2 B1)
  try {
    const productReconciliation = await import('../workers/shopifyProductReconciliation.worker.js');
    if (stopRequested) return;
    if (typeof productReconciliation.startShopifyProductReconciliationWorker === 'function') {
      superviseWorker(
        'shopify-product-reconciliation',
        () => productReconciliation.startShopifyProductReconciliationWorker()
      );
      if (typeof productReconciliation.stopShopifyProductReconciliationWorker === 'function') {
        workerStopFns.push(async () => await productReconciliation.stopShopifyProductReconciliationWorker());
      }
      console.log('[bootstrap/workers] Shopify product reconciliation worker started');
    }
  } catch (err) {
    console.warn(
      '[bootstrap/workers] Shopify product reconciliation worker not available:',
      err && (err as Error).message ? (err as Error).message : err
    );
  }

  // start WMS idle alert worker
  try {
    const wmsIdleAlert = await import('../workers/wms.idle.alert.worker.js');
    if (stopRequested) return;
    if (typeof wmsIdleAlert.startWmsIdleAlertWorker === 'function') {
      superviseWorker('wms-idle-alert', () => wmsIdleAlert.startWmsIdleAlertWorker());
      if (typeof wmsIdleAlert.stopWmsIdleAlertWorker === 'function') {
        workerStopFns.push(async () => wmsIdleAlert.stopWmsIdleAlertWorker());
      }
      console.log('[bootstrap/workers] WMS idle alert worker started');
    }
  } catch (err) {
    console.warn(
      '[bootstrap/workers] WMS idle alert worker not available:',
      err && (err as Error).message ? (err as Error).message : err
    );
  }

  // SF-PICK-ASSIGN-01 — Pick assignment expiry (independent of idle alerts).
  try {
    const wmsPickRecovery = await import('../workers/wms.pick-recovery.worker.js');
    if (stopRequested) return;
    if (typeof wmsPickRecovery.startWmsPickRecoveryWorker === 'function') {
      superviseWorker('wms-pick-recovery', () => wmsPickRecovery.startWmsPickRecoveryWorker());
      if (typeof wmsPickRecovery.stopWmsPickRecoveryWorker === 'function') {
        workerStopFns.push(async () => wmsPickRecovery.stopWmsPickRecoveryWorker());
      }
      console.log('[bootstrap/workers] WMS pick recovery worker started');
    }
  } catch (err) {
    console.warn(
      '[bootstrap/workers] WMS pick recovery worker not available:',
      err && (err as Error).message ? (err as Error).message : err
    );
  }

  // OV-153: optional Shopify-review tenant freshness. The worker is inert
  // unless explicitly enabled and independently verifies seed ownership.
  try {
    const reviewerActivity = await import('../workers/reviewer-activity-refresh.worker.js');
    if (stopRequested) return;
    if (typeof reviewerActivity.startReviewerActivityRefreshWorker === 'function') {
      superviseWorker('reviewer-activity-refresh', () => reviewerActivity.startReviewerActivityRefreshWorker());
      if (typeof reviewerActivity.stopReviewerActivityRefreshWorker === 'function') {
        workerStopFns.push(async () => reviewerActivity.stopReviewerActivityRefreshWorker());
      }
      console.log('[bootstrap/workers] Reviewer activity refresh worker registered');
    }
  } catch (err) {
    console.warn(
      '[bootstrap/workers] Reviewer activity refresh worker not available:',
      err && (err as Error).message ? (err as Error).message : err
    );
  }

  // start trial expiry worker (MON-07)
  try {
    const trialExpiry = await import('../workers/trial-expiry.worker.js');
    if (stopRequested) return;
    if (typeof trialExpiry.startTrialExpiryWorker === 'function') {
      superviseWorker('trial-expiry', () => trialExpiry.startTrialExpiryWorker());
      if (typeof trialExpiry.stopTrialExpiryWorker === 'function') {
        workerStopFns.push(async () => trialExpiry.stopTrialExpiryWorker());
      }
      
      console.log('[bootstrap/workers] Trial expiry worker started');
    }
  } catch (err) {
    console.warn(
      '[bootstrap/workers] Trial expiry worker not available:',
      err && (err as Error).message ? (err as Error).message : err
    );
  }
  // start Shopify uninstall grace-period worker (SHB-08)
  try {
    const privacy = await import('../workers/shopifyPrivacyRecovery.worker.js');
    if (stopRequested) return;
    superviseWorker('shopify-privacy-recovery', () => privacy.startShopifyPrivacyRecoveryWorker());
    workerStopFns.push(() => privacy.stopShopifyPrivacyRecoveryWorker());
  } catch (err) {
    console.warn('[bootstrap/workers] Shopify privacy recovery worker not available:',
      err && (err as Error).message ? (err as Error).message : err);
  }

  try {
    const uninstallVerification = await import('../workers/shopifyUninstallVerification.worker.js');
    if (stopRequested) return;
    if (typeof uninstallVerification.startShopifyUninstallVerificationWorker === 'function') {
      superviseWorker('shopify-uninstall-verification',
        () => uninstallVerification.startShopifyUninstallVerificationWorker());
      if (typeof uninstallVerification.stopShopifyUninstallVerificationWorker === 'function') {
        workerStopFns.push(async () => uninstallVerification.stopShopifyUninstallVerificationWorker());
      }
      console.log('[bootstrap/workers] Shopify uninstall verification worker started');
    }
  } catch (err) {
    console.warn('[bootstrap/workers] Shopify uninstall verification worker not available:',
      err && (err as Error).message ? (err as Error).message : err);
  }

  try {
    const shopifyGrace = await import('../workers/shopifyUninstallGrace.worker.js');
    if (stopRequested) return;
    if (typeof shopifyGrace.startShopifyUninstallGraceWorker === 'function') {
      superviseWorker('shopify-uninstall-grace', () => shopifyGrace.startShopifyUninstallGraceWorker());
      if (typeof shopifyGrace.stopShopifyUninstallGraceWorker === 'function') {
        workerStopFns.push(async () => shopifyGrace.stopShopifyUninstallGraceWorker());
      }
      console.log('[bootstrap/workers] Shopify uninstall grace worker started');
    }
  } catch (err) {
    console.warn(
      '[bootstrap/workers] Shopify uninstall grace worker not available:',
      err && (err as Error).message ? (err as Error).message : err
    );
  }
  // Explicit local acceptance opt-out; production and all defaults stay enabled.
  if (process.env.NODE_ENV !== 'development' || process.env.LOCAL_DISABLE_BILLING_RECONCILIATION !== 'true') {
  // start Shopify billing reconciliation worker (BILL-20) — fallback for
  // missed app_subscriptions/update webhook deliveries
  try {
    const shopifyBillingReconciliation = await import('../workers/shopifyBillingReconciliation.worker.js');
    if (stopRequested) return;
    if (typeof shopifyBillingReconciliation.startShopifyBillingReconciliationWorker === 'function') {
      superviseWorker('shopify-billing-reconciliation', () => shopifyBillingReconciliation.startShopifyBillingReconciliationWorker());
      if (typeof shopifyBillingReconciliation.stopShopifyBillingReconciliationWorker === 'function') {
        workerStopFns.push(async () => shopifyBillingReconciliation.stopShopifyBillingReconciliationWorker());
      }
      console.log('[bootstrap/workers] Shopify billing reconciliation worker started');
    }
  } catch (err) {
    console.warn(
      '[bootstrap/workers] Shopify billing reconciliation worker not available:',
      err && (err as Error).message ? (err as Error).message : err
    );
  }
  }
  // start margin snapshot integrity worker (FIN-02 hardening — read-only drift detector)
  try {
    const marginIntegrity = await import('../workers/margin-snapshot-integrity.worker.js');
    if (stopRequested) return;
    if (typeof marginIntegrity.startMarginSnapshotIntegrityWorker === 'function') {
      superviseWorker('margin-snapshot-integrity', () => marginIntegrity.startMarginSnapshotIntegrityWorker());
      if (typeof marginIntegrity.stopMarginSnapshotIntegrityWorker === 'function') {
        workerStopFns.push(async () => marginIntegrity.stopMarginSnapshotIntegrityWorker());
      }
      console.log('[bootstrap/workers] Margin snapshot integrity worker started');
    }
  } catch (err) {
    console.warn(
      '[bootstrap/workers] Margin snapshot integrity worker not available:',
      err && (err as Error).message ? (err as Error).message : err
    );
  }

  // start carrier stall detection worker (WM-40 hardening)
  try {
    const carrierStall = await import('../workers/carrier-stall-detection.worker.js');
    if (stopRequested) return;
    if (typeof carrierStall.startCarrierStallDetectionWorker === 'function') {
      superviseWorker('carrier-stall-detection', () => carrierStall.startCarrierStallDetectionWorker());
      if (typeof carrierStall.stopCarrierStallDetectionWorker === 'function') {
        workerStopFns.push(async () => carrierStall.stopCarrierStallDetectionWorker());
      }
      console.log('[bootstrap/workers] Carrier stall detection worker started');
    }
  } catch (err) {
    console.warn(
      '[bootstrap/workers] Carrier stall detection worker not available:',
      err && (err as Error).message ? (err as Error).message : err
    );
  }

  // start Shopify writeback recovery worker (SF-PACK-B2-1 H1, migration 0241)
  try {
    const writebackRecovery = await import('../workers/shopify-writeback-recovery.worker.js');
    if (stopRequested) return;
    superviseWorker('shopify-writeback-recovery', () => writebackRecovery.startShopifyWritebackRecoveryWorker());
    workerStopFns.push(async () => writebackRecovery.stopShopifyWritebackRecoveryWorker());
    console.log('[bootstrap/workers] Shopify writeback recovery worker started');
  } catch (err) {
    console.warn(
      '[bootstrap/workers] Shopify writeback recovery worker not available:',
      err && (err as Error).message ? (err as Error).message : err
    );
  }
  
  // start Shopify orders/updated receipt recovery worker (SF-SMB-MERCHANT-STRESS-001)
  try {
    const orderUpdateRecovery = await import('../workers/shopifyOrderUpdateRecovery.worker.js');
    if (stopRequested) return;
    superviseWorker('shopify-order-update-recovery', () => orderUpdateRecovery.startShopifyOrderUpdateRecoveryWorker());
    workerStopFns.push(async () => orderUpdateRecovery.stopShopifyOrderUpdateRecoveryWorker());
    console.log('[bootstrap/workers] Shopify order update recovery worker started');
  } catch (err) {
    console.warn(
      '[bootstrap/workers] Shopify order update recovery worker not available:',
      err && (err as Error).message ? (err as Error).message : err
    );
  }

  // start #1114 carrier tracking reconciliation worker (fallback/self-healing
  // path for the same canonical carrier-truth pipeline webhooks feed —
  // webhooks remain primary, this repairs truth when one was missed)
  try {
    const carrierTrackingReconciliation = await import('../workers/carrier-tracking-reconciliation.worker.js');
    if (stopRequested) return;
    if (typeof carrierTrackingReconciliation.startCarrierTrackingReconciliationWorker === 'function') {
      superviseWorker(
        'carrier-tracking-reconciliation',
        () => carrierTrackingReconciliation.startCarrierTrackingReconciliationWorker()
      );
      if (typeof carrierTrackingReconciliation.stopCarrierTrackingReconciliationWorker === 'function') {
        workerStopFns.push(async () => carrierTrackingReconciliation.stopCarrierTrackingReconciliationWorker());
      }
      console.log('[bootstrap/workers] Carrier tracking reconciliation worker started');
    }
  } catch (err) {
    console.warn(
      '[bootstrap/workers] Carrier tracking reconciliation worker not available:',
      err && (err as Error).message ? (err as Error).message : err
    );
  }

  // start morning brief worker (OVR-02)
  try {
    const morningBrief = await import('../workers/morning-brief.worker.js');
    if (stopRequested) return;
    if (typeof morningBrief.startMorningBriefWorker === 'function') {
      superviseWorker('morning-brief', () => morningBrief.startMorningBriefWorker());
      if (typeof morningBrief.stopMorningBriefWorker === 'function') {
        workerStopFns.push(async () => morningBrief.stopMorningBriefWorker());
      }
      console.log('[bootstrap/workers] Morning brief worker started');
    }
  } catch (err) {
    console.warn(
      '[bootstrap/workers] Morning brief worker not available:',
      err && (err as Error).message ? (err as Error).message : err
    );
  }

  // GH-1147: durable notification delivery.
  // Compose one real transport for this registered worker lifecycle.
  // Construction performs no provider request; delivery remains claim-driven.
  try {
    const [notificationDelivery, notificationTransport] =
      await Promise.all([
        import('../workers/notification-delivery.worker.js'),
        import(
          '../services/notifications/notificationDeliveryTransport.service.js'
        ),
      ]);

    if (stopRequested) return;

    if (
      typeof notificationDelivery.startNotificationDeliveryWorker
        === 'function'
      && typeof notificationTransport.createNotificationDeliveryTransport
        === 'function'
    ) {
      const transport =
        notificationTransport.createNotificationDeliveryTransport();

      if (
        typeof notificationDelivery.stopNotificationDeliveryWorker
          === 'function'
      ) {
        workerStopFns.push(async () => {
          await notificationDelivery.stopNotificationDeliveryWorker();
        });
      }

      notificationDelivery.startNotificationDeliveryWorker(transport);

      console.log(
        '[bootstrap/workers] Notification delivery worker started'
      );
    }
  } catch (err) {
    console.warn(
      '[bootstrap/workers] Notification delivery worker not available:',
      err && (err as Error).message
        ? (err as Error).message
        : err
    );
  }

// start exchange rate worker — fetches daily FX rates for display-only currency conversion
  try {
    const exchangeRate = await import('../workers/exchange-rate.worker.js');
    if (stopRequested) return;
    if (typeof exchangeRate.startExchangeRateWorker === 'function') {
      await exchangeRate.startExchangeRateWorker();
      if (typeof exchangeRate.stopExchangeRateWorker === 'function') {
        workerStopFns.push(async () => exchangeRate.stopExchangeRateWorker());
      }
      console.info('[bootstrap/workers] Exchange rate worker started');
    }
  } catch (err) {
    console.warn(
      '[bootstrap/workers] Exchange rate worker not available:',
      err && (err as Error).message ? (err as Error).message : err
    );
  }
}


export function startWorkers(): Promise<void> {
  if (started) {
    return workerStartPromise ?? Promise.resolve();
  }

  started = true;
  stopRequested = false;
  workerStartInFlight = true;

  workerStartPromise = startWorkersInternal().finally(() => {
    workerStartInFlight = false;
  });

  return workerStartPromise;
}

export function stopWorkers(): Promise<void> {
  if (workerStopPromise) {
    return workerStopPromise;
  }

  if (!started && !workerStartPromise && workerStopFns.length === 0) {
    return Promise.resolve();
  }

  stopRequested = true;
  if (stopShopifySyncDispatcher) {
    // Fence new claims synchronously, before awaiting an unrelated finite
    // start. Keep a rejection handled now and propagate it via its registered
    // hook below, where the original drain promise remains awaited.
    void stopShopifySyncDispatcher().catch(() => undefined);
  }
  const activeStart = workerStartInFlight
    ? workerStartPromise
    : null;

  const operation = (async (): Promise<void> => {
    const failures: unknown[] = [];

    // A finite start already in progress remains lifecycle-owned.
    // stopRequested prevents that start from launching later workers.
    if (activeStart) {
      const [startResult] = await Promise.allSettled([activeStart]);
      if (startResult.status === 'rejected') {
        failures.push(startResult.reason);
      }
    }

    // Snapshot only after startup has reached a quiescent point so stop hooks
    // registered by an in-flight start are included.
    const stopFns = workerStopFns;
    workerStopFns = [];

    // Invoke every stop before awaiting any individual completion.
    const stopResults = await Promise.allSettled(
      stopFns.map((fn) => Promise.resolve().then(fn))
    );

    for (const result of stopResults) {
      if (result.status === 'rejected') {
        failures.push(result.reason);
      }
    }

    if (failures.length > 0) {
      const firstFailure = failures[0];
      throw firstFailure instanceof Error
        ? firstFailure
        : new Error(String(firstFailure));
    }

    console.log('[bootstrap/workers] Workers stopped');
  })();

  workerStopPromise = operation.finally(() => {
    workerStopPromise = null;
    workerStartPromise = null;
    workerStartInFlight = false;
    workerStopFns = [];
    stopShopifySyncDispatcher = null;
    stopRequested = false;
    started = false;
  });

  return workerStopPromise;
}

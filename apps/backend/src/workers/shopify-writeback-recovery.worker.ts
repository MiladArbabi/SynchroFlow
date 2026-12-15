// apps/backend/src/workers/shopify-writeback-recovery.worker.ts
import { runShopifyWritebackRecoveryCycle } from '../services/wms/shopifyFulfillmentWriteback.service.js';

/**
 * SF-PACK-B2-1 H1 — periodic recovery of Shopify writeback attempts (migration 0241): re-executes queued intents whose
 * post-commit executor never ran, moves orphaned pending attempts to uncertain (never re-sent), reconciles uncertain
 * attempts from Shopify evidence and alerts on anything still unresolved. Same posture as the carrier stall worker.
 */
const POLL_INTERVAL_MS = 120_000;

let intervalHandle: NodeJS.Timeout | null = null;
let running = false;
let startupGeneration = 0;

async function cycle(): Promise<void> {
  if (running) return; // never overlap two passes in one process
  running = true;
  try {
    const result = await runShopifyWritebackRecoveryCycle();
    if (result.executed || result.staleToUncertain || result.reconciled || result.alerted) {
      console.info('[SHOPIFY_WRITEBACK_RECOVERY_CYCLE]', result);
    }
  } catch (err) {
    console.error('[SHOPIFY_WRITEBACK_RECOVERY_WORKER_ERROR]', { error: (err as Error).message });
  } finally {
    running = false;
  }
}

export async function startShopifyWritebackRecoveryWorker(): Promise<void> {
  if (intervalHandle) return;
  const generation = startupGeneration;
  console.info('[SHOPIFY_WRITEBACK_RECOVERY_WORKER_STARTED]', { poll_interval_ms: POLL_INTERVAL_MS });
  await cycle();
  // Shutdown invalidates any startup still awaiting its initial cycle.
  if (generation !== startupGeneration || intervalHandle) return;
  intervalHandle = setInterval(() => { void cycle(); }, POLL_INTERVAL_MS);
}

export async function stopShopifyWritebackRecoveryWorker(): Promise<void> {
  startupGeneration += 1;
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
}

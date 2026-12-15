// apps/backend/src/workers/shopifyOrderUpdateRecovery.worker.ts
import { runShopifyOrderUpdateRecoveryCycle } from '../services/shopify/orderUpdateReceipt.service.js';

/**
 * SF-SMB-MERCHANT-STRESS-001 — periodic recovery of unresolved Shopify
 * orders/updated receipts (orderUpdateReceipt.service). Each pass re-applies a
 * fresh Shopify snapshot through the shipped route and resolves only receipts
 * it covers; failures keep the order hold and alert past the threshold. Same
 * posture as the Shopify writeback recovery worker.
 */
const POLL_INTERVAL_MS = 5 * 60_000;

let intervalHandle: NodeJS.Timeout | null = null;
let running = false;
let startupGeneration = 0;
let stopRequested = false;

async function cycle(): Promise<void> {
  if (running) return; // never overlap two passes in one process
  running = true;
  try {
    const result = await runShopifyOrderUpdateRecoveryCycle({ shouldStop: () => stopRequested });
    if (result.examined || result.alerted) {
      console.info('[SHOPIFY_ORDER_UPDATE_RECOVERY_CYCLE]', result);
    }
  } catch (err) {
    console.error('[SHOPIFY_ORDER_UPDATE_RECOVERY_WORKER_ERROR]', { error: (err as Error).message });
  } finally {
    running = false;
  }
}

export async function startShopifyOrderUpdateRecoveryWorker(): Promise<void> {
  if (intervalHandle) return;
  const generation = startupGeneration;
  stopRequested = false;
  console.info('[SHOPIFY_ORDER_UPDATE_RECOVERY_WORKER_STARTED]', { poll_interval_ms: POLL_INTERVAL_MS });
  await cycle();
  // Shutdown invalidates any startup still awaiting its initial cycle.
  if (generation !== startupGeneration || intervalHandle) return;
  intervalHandle = setInterval(() => { void cycle(); }, POLL_INTERVAL_MS);
}

export async function stopShopifyOrderUpdateRecoveryWorker(): Promise<void> {
  startupGeneration += 1;
  stopRequested = true;
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
}

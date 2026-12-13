import { runShopifyPrivacyRecoveryCycle } from '../api/shopify/shopifyPrivacy.service.js';

const POLL_INTERVAL_MS = 60_000;
let timer: NodeJS.Timeout | null = null;
let running = false;
let stopped = false;

async function cycle(): Promise<void> {
  if (running || stopped) return;
  running = true;
  try {
    const result = await runShopifyPrivacyRecoveryCycle();
    if (result.examined || result.failed) console.info('[SHOPIFY_PRIVACY_RECOVERY_CYCLE]', result);
  } catch {
    console.error('[SHOPIFY_PRIVACY_RECOVERY_WORKER_FAILED]');
  } finally {
    running = false;
  }
}

export async function startShopifyPrivacyRecoveryWorker(): Promise<void> {
  if (timer) return;
  stopped = false;
  await cycle();
  if (!stopped) timer = setInterval(() => { void cycle(); }, POLL_INTERVAL_MS);
}

export function stopShopifyPrivacyRecoveryWorker(): void {
  stopped = true;
  if (timer) clearInterval(timer);
  timer = null;
}

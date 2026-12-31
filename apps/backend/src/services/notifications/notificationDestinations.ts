/**
 * D4-A — where a warehouse push opens in the web app. Canonical browser routes
 * (apps/frontend/src/runtime/warehouseBrowserRoutes.ts); the service worker
 * opens them as they are. Each only shows work: claiming, taking over and
 * deciding stay explicit actions on the page.
 */
const OPERATIONS = '/warehouse/operations';

export const WMS_PUSH_DESTINATION = {
  operations: OPERATIONS,
  problemCenter: '/warehouse/problem-center',
  pickBatch: (batchId: string) => `${OPERATIONS}?batchId=${encodeURIComponent(batchId)}&warehouseFocus=pick`,
  packBatch: (batchId: string) => `${OPERATIONS}?packBatchId=${encodeURIComponent(batchId)}`,
} as const;

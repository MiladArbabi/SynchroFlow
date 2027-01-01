// D4-A (B5) — warehouse push destinations follow the service-worker contract:
// the worker opens `payload.url`, so each producer must name a canonical web
// workspace there. The real producers run; only the dispatcher is replaced.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const mockDispatch = jest.fn().mockResolvedValue(undefined);
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: (...args: unknown[]) => mockDispatch(...args),
}));
// The producers' modules import the database at load; each case passes its own transaction.
jest.mock('@lasyncro/backend-core/db.js', () => ({ __esModule: true, default: {}, withTenant: jest.fn() }));

import {
  dispatchBatchReadyToShipNotification,
  fireBatchReadyToPackAlert,
  firePickExceptionAlert,
  fireReceiveArrivedAlert,
} from 'api-src/services/wms/wmsAlerts.service';
import { dispatchPackSessionNotifications } from 'api-src/services/wms/packOrderSession.service';
import { dispatchPackCommitEffects } from 'api-src/services/wms/packScan.service';
import { canonicalWarehouseBrowserDestination } from '../../apps/frontend/src/runtime/warehouseBrowserRoutes';

const BATCH = '11111111-2222-3333-4444-555555555555';
const trx = { raw: jest.fn().mockResolvedValue(undefined) } as any;

/** What the shipped worker does when a push carrying `payload` is clicked. */
async function clickedUrl(payload: Record<string, unknown>): Promise<string> {
  const handlers: Record<string, (event: any) => void> = {};
  const shown: any[] = [];
  const navigated: string[] = [];
  const clients = {
    claim: jest.fn(),
    matchAll: async () => [{ focus: jest.fn(), navigate: (url: string) => navigated.push(url) }],
    openWindow: jest.fn(),
  };
  const self = {
    addEventListener: (type: string, handler: (event: any) => void) => { handlers[type] = handler; },
    skipWaiting: jest.fn(),
    clients,
    registration: { showNotification: async (_title: string, options: any) => { shown.push(options); } },
  };
  vm.runInNewContext(
    fs.readFileSync(path.join(process.cwd(), 'apps/frontend/public/sw.js'), 'utf8'),
    { self, clients },
  );

  let pending: Promise<unknown> = Promise.resolve();
  const waitUntil = (work: Promise<unknown>) => { pending = work; };
  // The wire shape: the dispatcher serializes the payload it is given.
  handlers.push({ data: { json: () => JSON.parse(JSON.stringify(payload)) }, waitUntil });
  await pending;
  handlers.notificationclick({ notification: { data: shown[0].data, close: jest.fn() }, waitUntil });
  await pending;
  return navigated[0];
}

beforeEach(() => mockDispatch.mockClear());

const cases: Array<[string, () => unknown, string]> = [
  ['pick exception', () => firePickExceptionAlert(trx, { shopId: 1, batchId: BATCH, stage: 'pick', exceptionType: 'damaged' }),
    '/warehouse/problem-center'],
  ['batch ready to pack', () => fireBatchReadyToPackAlert(trx, { shopId: 1, batchId: BATCH, isActive: true }),
    `/warehouse/operations?packBatchId=${BATCH}`],
  ['batch ready to ship', () => dispatchBatchReadyToShipNotification(1, BATCH), '/warehouse/operations'],
  ['shipment arrived', () => fireReceiveArrivedAlert(trx, { shopId: 1, poId: BATCH, supplierName: 'Acme' }),
    '/warehouse/operations'],
  ['pack session hand-over', () => dispatchPackSessionNotifications(1, [{ userId: 2, title: 't', body: 'b', batchId: BATCH, orderId: BATCH }]),
    `/warehouse/operations?packBatchId=${BATCH}`],
  ['billing usage', () => dispatchPackCommitEffects(1, {
    readyToShipBatchIds: [],
    billingNotifications: [{ title: 't', body: 'b', route: '/settings/billing' } as any],
  }), '/settings/billing'],
];

describe('D4-A warehouse push destinations', () => {
  it.each(cases)('%s opens its canonical workspace', async (_name, produce, destination) => {
    await produce();
    expect(mockDispatch).toHaveBeenCalledTimes(1);

    const url = await clickedUrl(mockDispatch.mock.calls[0][0].payload);

    expect(url).toBe(destination);
    // Already canonical: no legacy redirect between the click and the workspace.
    expect(canonicalWarehouseBrowserDestination(url)).toBe(url);
  });
});

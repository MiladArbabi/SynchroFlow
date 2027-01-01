// tests/integration/shopify/shop-timezone-ingestion-p6b-c2.test.ts
//
// MAP-05 P6-B C2, T1: what Shopify says at install, reconnect and reinstall, and what a merchant chose. Real callback, real database;
// only the Shopify network boundary, Redis and the queue are stood in for.
jest.mock('axios', () => {
  const post = jest.fn();
  const get = jest.fn();
  const inst: Record<string, unknown> = {
    post, get, request: jest.fn(),
    interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } },
    defaults: { headers: { common: {} } },
  };
  const callable = jest.fn();
  Object.assign(callable, inst, {
    create: jest.fn(() => inst),
    isAxiosError: (p: unknown) =>
      !!(p && typeof p === 'object' && (p as { isAxiosError?: unknown }).isAxiosError === true),
  });
  return { __esModule: true, default: callable };
});

jest.mock('@lasyncro/backend-core/services/redis.client.js', () => ({
  getRedisClient: () => ({ get: async () => null, set: async () => 'OK', del: async () => 1 }),
}));

// The queue and the sync orchestrator are doubled so the real sync consumer can be driven.
const mockChannel = { consume: jest.fn(async () => ({ consumerTag: 'f1' })), ack: jest.fn(),
  nack: jest.fn(), cancel: jest.fn(async () => undefined), sendToQueue: jest.fn(async () => true) };
jest.mock('api-src/queue', () => ({
  ...jest.requireActual('api-src/queue'), getQueueChannel: () => mockChannel }));
jest.mock('api-src/services/shopify-sync-orchestrator.service', () => ({
  performSmartSync: jest.fn(async () => undefined) }));

import { admin, erase, fencedUninstall, installedWorkspace, journey, provided, useShopifyHarness, type Workspace } from './reinstall-harness';

jest.setTimeout(120_000);
useShopifyHarness();
afterEach(() => { provided.ianaTimezone = 'UTC'; });

const zone = (w: Workspace) => admin('shops').where({ id: w.shopId }).first('timezone', 'timezone_source');
const says = async (value: unknown, w: Workspace) => { provided.ianaTimezone = value; expect((await journey(w.domain, w.who)).session).not.toBeNull(); return zone(w); };

describe('install', () => {
  it.each([
    ['a timezone', 'Europe/Stockholm', 'Europe/Stockholm'],
    ['an older name', 'Asia/Calcutta', 'Asia/Kolkata'],
    ['real UTC', 'Etc/UTC', 'UTC'],
    ['nothing', null, null],
    ['an abbreviation', 'CET', null],
    ['an offset', '+02:00', null],
    ['an unknown name', 'Mars/Base', null],
  ])('%s', async (_name, value, expected) => {
    provided.ianaTimezone = value;
    expect(await zone(await installedWorkspace())).toEqual({ timezone: expected, timezone_source: 'shopify' });
  });
});
describe('coming back', () => {
  it('reconnect fills in what was missing, follows Shopify, and keeps the last known when Shopify gives nothing usable', async () => {
    provided.ianaTimezone = null;
    const w = await installedWorkspace();
    await fencedUninstall(w);
    expect(await says('Asia/Calcutta', w)).toEqual({ timezone: 'Asia/Kolkata', timezone_source: 'shopify' });
    await fencedUninstall(w);
    expect(await says('+02:00', w)).toEqual({ timezone: 'Asia/Kolkata', timezone_source: 'shopify' });
  });
  it('never replaces what the merchant chose', async () => {
    const w = await installedWorkspace();
    await admin('shops').where({ id: w.shopId }).update({ timezone: 'America/New_York', timezone_source: 'manual' });
    await fencedUninstall(w);
    expect(await says('Europe/Stockholm', w)).toEqual({ timezone: 'America/New_York', timezone_source: 'manual' });
  });
  it.each([['Europe/Kiev', 'Europe/Kyiv'], ['Mars/Base', null]])('after an erasure the earlier choice is gone and %p gives %p', async (value, expected) => {
    const w = await installedWorkspace();
    await admin('shops').where({ id: w.shopId }).update({ timezone: 'Asia/Tehran', timezone_source: 'manual' });
    await erase(w);
    expect(await says(value, w)).toEqual({ timezone: expected, timezone_source: 'shopify' });
  });
});

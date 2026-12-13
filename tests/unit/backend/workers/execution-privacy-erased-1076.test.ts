/** Erased-shop messages are terminal for the execution consumer. */
const mockChannel = {
  consume: jest.fn().mockResolvedValue({ consumerTag: 'privacy-execution-consumer' }),
  cancel: jest.fn().mockResolvedValue(undefined), addSetup: jest.fn(),
  ack: jest.fn(), sendToQueue: jest.fn(() => Promise.resolve(true)),
};
const query: any = { where: jest.fn(), first: jest.fn(), update: jest.fn() };
query.where.mockImplementation(() => query);
query.first.mockResolvedValue({ status: 'pending' });
query.update.mockResolvedValue(1);
const mockDb: any = jest.fn(() => query);
mockDb.fn = { now: () => new Date('2026-12-13T00:00:00Z') };
jest.mock('@lasyncro/backend-core/db.js', () => ({ __esModule: true, default: mockDb,
  withTenant: jest.fn(async (_shopId, callback) => callback(mockDb)) }));
jest.mock('api-src/queue', () => ({ getQueueChannel: jest.fn(() => mockChannel) }));
jest.mock('api-src/execution/execution.guard', () => ({ validateExecution: jest.fn(async () => {
  throw new Error('PRIVACY_SHOP_ERASED');
}) }));
jest.mock('api-src/execution/execution.registry', () => ({ getExecutionHandler: jest.fn(() => jest.fn()) }));
jest.mock('api-src/domain/decision/decision.repository', () => ({ DecisionRepository: {
  markStarted: jest.fn(async () => {}), markFailure: jest.fn(async () => {}),
  markSuccess: jest.fn(async () => {}),
} }));

const { startExecutionWorker, stopExecutionWorker } = require('api-src/workers/execution.worker');
const { getExecutionHandler } = require('api-src/execution/execution.registry');

it('ACKs an erased-shop execution once without enqueueing a retry or invoking the handler', async () => {
  jest.clearAllMocks();
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  const info = jest.spyOn(console, 'info').mockImplementation(() => {});
  try {
    startExecutionWorker();
    const callback = mockChannel.consume.mock.calls[0][1];
    const msg = { content: Buffer.from(JSON.stringify({ decision_id: 'erased-shop-decision',
      entity_id: 'erased-shop-order', shop_id: 94001, aggregate_version: 1,
      action_type: 'proceed_fulfillment', payload: {}, execution_mode: 'automated' })),
      properties: { headers: { 'x-retry-count': 2 } } };
    callback(msg);
    await stopExecutionWorker();
    expect(mockChannel.ack).toHaveBeenCalledTimes(1);
    expect(mockChannel.ack).toHaveBeenCalledWith(msg);
    expect(mockChannel.sendToQueue).not.toHaveBeenCalled();
    expect(msg.properties.headers['x-retry-count']).toBe(2);
    expect((getExecutionHandler as jest.Mock).mock.results[0].value).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith('[EXECUTION_SOFT_BLOCK]',
      expect.objectContaining({ reason: 'PRIVACY_SHOP_ERASED' }));
  } finally { warn.mockRestore(); error.mockRestore(); info.mockRestore(); }
});

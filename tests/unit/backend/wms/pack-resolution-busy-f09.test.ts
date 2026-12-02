/**
 * SF-PACK-INTEGRATION-F09-001 — HTTP classification of Pack atomic resolution errors.
 * Executes the real httpResolvePackExceptionCycle with the resolve command mocked (no database).
 * Lock behaviour, rollback and accounting under real contention are certified in
 * work/sf-pack-cycle-guard-a01 (55P03 NOWAIT, no partial settlement, retry succeeds).
 */
const mockExecute = jest.fn();
jest.mock('@lasyncro/backend-core/db.js', () => ({ __esModule: true, default: {}, withTenant: jest.fn(),
  systemQuery: jest.fn(), systemTransaction: jest.fn(), setTenantContext: jest.fn(), runWithTenantContext: jest.fn() }));
jest.mock('../../../../apps/backend/src/services/wms/packOrderResolutionCommand.service', () => ({
  ...jest.requireActual('../../../../apps/backend/src/services/wms/packOrderResolutionCommand.service'),
  executePackResolveCommand: (...a: unknown[]) => mockExecute(...a),
}));

let httpResolvePackExceptionCycle: (req: any, res: any) => Promise<unknown>;
beforeAll(() => {
  process.env.SHOPIFY_API_KEY ??= 'ci-shopify-key';
  process.env.SHOPIFY_API_SECRET ??= 'ci-shopify-secret';
  process.env.SHOPIFY_API_VERSION ??= '2025-04';
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  ({ httpResolvePackExceptionCycle } = require('../../../../apps/backend/src/api/wms/wms.controller'));
});
beforeEach(() => { mockExecute.mockReset(); jest.spyOn(console, 'warn').mockImplementation(() => {}); });

const ID = '11111111-1111-4111-8111-111111111111';
const body = { batch_id: ID, cycle_id: ID, operation_id: ID, confirm: true };
async function call(error: unknown) {
  mockExecute.mockRejectedValueOnce(error);
  let status = 200; let json: any;
  const res: any = { status(c: number) { status = c; return res; }, json(b: unknown) { json = b; return res; } };
  await httpResolvePackExceptionCycle({ user: { shopId: 1, userId: 2 }, params: { orderId: ID }, body } as any, res);
  return { status, json };
}
const pg = (code: string, message = 'x') => Object.assign(new Error(message), { code });

it('55P03 lock_not_available → 409 PACK_RESOLUTION_BUSY (retryable), once, without a second command', async () => {
  expect(await call(pg('55P03', 'could not obtain lock on row in relation "order_warehouse_status"')))
    .toEqual({ status: 409, json: { error: 'PACK_RESOLUTION_BUSY', code: 'PACK_RESOLUTION_BUSY', retryable: true } });
  expect(mockExecute).toHaveBeenCalledTimes(1);
});

it.each([
  ['domain refusal (P0001 message code)', pg('P0001', 'PACK_RESOLUTION_REPLAY_CONFLICT'), 409, { error: 'PACK_RESOLUTION_REPLAY_CONFLICT' }],
  ['service refusal code', Object.assign(new Error('x'), { code: 'PACK_EXCEPTION_ORDER_NOT_ACTIVE' }), 409, { error: 'PACK_EXCEPTION_ORDER_NOT_ACTIVE' }],
  ['authority refusal', Object.assign(new Error('x'), { code: 'PROBLEM_CENTER_ACCESS_FORBIDDEN' }), 403, { error: 'PROBLEM_CENTER_ACCESS_FORBIDDEN' }],
  ['management refusal', Object.assign(new Error('x'), { code: 'PICK_RESIDUAL_MANAGEMENT_REQUIRED' }), 403, { error: 'PICK_RESIDUAL_MANAGEMENT_REQUIRED' }],
  ['deadlock 40P01 (not in F-09 scope)', pg('40P01'), 500, { error: 'PACK_RESOLUTION_FAILED' }],
  ['serialization 40001 (not in F-09 scope)', pg('40001'), 500, { error: 'PACK_RESOLUTION_FAILED' }],
  ['unique violation 23505', pg('23505'), 500, { error: 'PACK_RESOLUTION_FAILED' }],
  ['unexpected application error', new Error('boom'), 500, { error: 'PACK_RESOLUTION_FAILED' }],
])('%s keeps its existing classification', async (_n, error, status, json) => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  expect(await call(error)).toEqual({ status, json });
});

it('the handler change is confined to the resolve handler: other Pack recovery handlers do not map 55P03', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const src: string = require('fs').readFileSync(require('path').join(__dirname,
    '../../../../apps/backend/src/api/wms/wms.controller.ts'), 'utf8');
  expect(src.match(/PACK_RESOLUTION_BUSY/g)).toHaveLength(2);
  const recoveryError = src.slice(src.indexOf('const packRecoveryError'), src.indexOf('/** SF-PACK-CANCELLATION-CLOSURE-001'));
  expect(recoveryError).not.toContain('55P03');
});

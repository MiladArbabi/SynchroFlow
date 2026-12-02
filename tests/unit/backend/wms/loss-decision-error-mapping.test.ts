import { lossDecisionErrorResponse } from '../../../../apps/backend/src/api/wms/lossDecisionError';
import * as migration from '../../../../apps/backend/migrations/20261208120000_0250_problem_center_loss_authority';

const guardError = { code: 'P0001', message: 'PROBLEM_CENTER_LOSS_MANAGEMENT_REQUIRED', constraint: 'problem_center_loss_management_required' };
const mockTransaction = jest.fn();
jest.mock('@lasyncro/backend-core/db.js', () => ({ __esModule: true, default: { transaction: (...args: unknown[]) => mockTransaction(...args) }, withTenant: jest.fn(), systemQuery: jest.fn(), systemTransaction: jest.fn(), setTenantContext: jest.fn(), runWithTenantContext: jest.fn() }));

it('only the exact database loss guard becomes a definitive ACTION_FORBIDDEN', () => {
  expect(lossDecisionErrorResponse(guardError)).toEqual({ error: 'ACTION_FORBIDDEN', code: 'ACTION_FORBIDDEN', action: 'wms:problem:resolve' });
  expect(lossDecisionErrorResponse({ ...guardError, message: 'insert into receipts (...) - PROBLEM_CENTER_LOSS_MANAGEMENT_REQUIRED' })).toEqual(lossDecisionErrorResponse(guardError));
  for (const e of [null, {}, { ...guardError, code: '42501' }, { ...guardError, code: '55P03' },
    { ...guardError, constraint: undefined }, { ...guardError, constraint: 'other' },
    { ...guardError, message: 'PROBLEM_CENTER_ACCESS_FORBIDDEN' }, { ...guardError, message: `${guardError.message}: other` }, { ...guardError, message: `prefix${guardError.message}` }]) {
    expect(lossDecisionErrorResponse(e)).toBeNull();
  }
});

function response() {
  const res: any = { status: jest.fn(() => res), json: jest.fn(() => res), set: jest.fn(() => res) };
  return res;
}

it('all three transaction boundaries map SQL loss refusal after rollback, with contention kept uncertain', async () => {
  process.env.SHOPIFY_API_KEY ??= 'ci-shopify-key';
  process.env.SHOPIFY_API_SECRET ??= 'ci-shopify-secret';
  process.env.SHOPIFY_API_VERSION ??= '2025-04';
  // Load only after configuring the environment; no database collaborator runs.
  const { respond } = require('../../../../apps/backend/src/api/wms/problemBinTransaction');
  const { httpResolveProblemTask, httpWriteOffProblemBinUnit } = require('../../../../apps/backend/src/api/wms/wms.controller');
  const req: any = { user: { shopId: 7, userId: 11 }, params: { taskId: '00000000-0000-4000-8000-000000000001' },
    body: { resolution_action: 'discard', device_event_id: '00000000-0000-4000-8000-000000000002',
      problem_bin_scan: 'PB', lasyncro_unit_id: 'LSU-one', write_off_reason: 'damaged' } };
  for (const invoke of [(res: any) => respond(req, res, jest.fn()),
    (res: any) => httpResolveProblemTask(req, res), (res: any) => httpWriteOffProblemBinUnit(req, res)]) {
    for (const error of [guardError, { ...guardError, message: 'insert into receipts (...) - PROBLEM_CENTER_LOSS_MANAGEMENT_REQUIRED' }, { code: '55P03', message: 'lock unavailable' }]) {
      let rolledBack = false;
      mockTransaction.mockImplementationOnce(async () => { rolledBack = true; throw error; });
      const res = response();
      res.json.mockImplementation(() => { expect(rolledBack).toBe(true); return res; });
      await invoke(res);
      expect(res.status).toHaveBeenCalledWith(error.code === 'P0001' ? 403 : 409);
      const body = res.json.mock.calls[0][0];
      if (error.code === 'P0001') expect(body).toEqual(lossDecisionErrorResponse(guardError));
      else expect(body.code).not.toBe('ACTION_FORBIDDEN');
    }
  }
});

it('0250 adds exactly four prospective guards; DOWN removes only its own objects', async () => {
  const raw = jest.fn().mockResolvedValue(undefined);
  await migration.up({ raw } as any);
  const sql: string = raw.mock.calls[0][0];
  expect(sql.match(/CREATE TRIGGER aa_loss_management_guard/g)).toHaveLength(4);
  expect(sql).not.toMatch(/ALTER TABLE|UPDATE public\.|DELETE FROM|INSERT INTO|SECURITY DEFINER/);
  expect(sql).toContain('FOR SHARE NOWAIT');
  raw.mockClear();
  await migration.down({ raw } as any);
  expect(raw.mock.calls[0][0].match(/DROP TRIGGER aa_loss_management_guard/g)).toHaveLength(4);
  expect(raw.mock.calls[0][0]).not.toMatch(/CASCADE|DELETE|UPDATE|DROP TABLE/);
});
